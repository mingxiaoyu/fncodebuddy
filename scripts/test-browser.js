'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { DOMException } = globalThis;
const source = fs.readFileSync(path.join(__dirname, '../app/gateway/user-bootstrap.js'), 'utf8');
const prefix = '/app/codebuddy';
class Storage {
  constructor() { this.values = new Map(); }
  get length() { return this.values.size; }
  key(i) { return [...this.values.keys()][i] ?? null; }
  getItem(k) { return this.values.get(String(k)) ?? null; }
  setItem(k, v) { this.values.set(String(k), String(v)); }
  removeItem(k) { this.values.delete(String(k)); }
}
const tick = async () => { for (let i = 0; i < 15; i++) await new Promise(resolve => setImmediate(resolve)); };
async function browser(uid, stores) {
  let trusted = uid;
  let imported = false;
  let notice;
  let streamSignal;
  let unregisters = 0;
  const deleted = [];
  const network = [];
  const target = new EventTarget();
  const docTarget = new EventTarget();
  class XHR extends EventTarget {
    open(method, url) { this.method = method; this.url = url; this.headers = {}; }
    setRequestHeader(key, value) { this.headers[key] = value; }
    send(body) { this.sent = true; this.body = body; }
    abort() { this.aborted = true; }
  }
  class WS extends EventTarget {
    constructor(url) { super(); this.url = String(url); }
    send(data) { this.data = data; }
    close() { this.closed = true; this.dispatchEvent(new Event('close')); }
  }
  const context = {
    URL, URLSearchParams, Request, Response, Headers, AbortController, ReadableStream, Event, DOMException,
    indexedDB: {
      deleteDatabase(name) { assert.equal(name, 'mcp-ui-cache'); const req = {}; setImmediate(() => req.onsuccess()); return req; },
      open(name) { return name; },
    },
    localStorage: stores[0], sessionStorage: stores[1], XMLHttpRequest: XHR, WebSocket: WS, EventSource: WS,
    location: { href: 'http://nas.local' + prefix + '/?session=old#path', origin: 'http://nas.local', pathname: prefix + '/', reload() { throw Error('unexpected reload'); } },
    history: { replaceState(...args) { context.cleanedURL = args[2]; } },
    addEventListener: target.addEventListener.bind(target),
    document: {
      currentScript: { src: 'http://nas.local' + prefix + '/__fnos/user-bootstrap.js', dataset: { entry: '/assets/fixture.js' } },
      visibilityState: 'visible', addEventListener: docTarget.addEventListener.bind(docTarget),
      createElement() { return { setAttribute() {}, style: {} }; },
      body: { replaceChildren(element) { notice = element.textContent; } },
    },
    navigator: { serviceWorker: {
      controller: null,
      async getRegistrations() { return [{ scope: 'http://nas.local' + prefix + '/', async unregister() { unregisters++; } }, { scope: 'http://nas.local/other/', async unregister() { throw Error('unrelated registration'); } }]; },
      async register() { return 'unrelated'; },
    } },
    caches: { async keys() { return ['workbox']; }, async open() { return {
      async keys() { return [{ url: 'http://nas.local' + prefix + '/api/private' }, { url: 'http://nas.local/other/public' }, { url: 'http://nas.local/api/other-app' }]; },
      async delete(request) { deleted.push(request.url); },
    }; } },
    async fetch(input, options = {}) {
      // Chromium/Edge fail POST/PUT fetches carrying a Request body stream with
      // ERR_ALPN_NEGOTIATION_FAILED; the bootstrap must pass a plain URL + body.
      if ((input instanceof Request && input.body) || options.body instanceof ReadableStream) {
        throw new TypeError('Failed to fetch');
      }
      const request = input instanceof Request ? new Request(input, options) : new Request(new URL(input, context.location.href), options);
      network.push(request);
      if (request.url.endsWith('/__fnos/user')) {
        const expected = request.headers.get('X-CodeBuddy-User');
        return new Response(JSON.stringify({ uid: trusted, username: 'test' }), { status: expected && expected !== trusted ? 409 : 200 });
      }
      if (request.url.endsWith('/__fnos/ws-token')) {
        const expected = request.headers.get('X-CodeBuddy-User');
        if (expected && expected !== trusted) return new Response('{}', { status: 409 });
        return new Response(JSON.stringify({ token: 'a'.repeat(64) }), { status: 200 });
      }
      if (/\/null-(204|205|304)$/.test(request.url)) return new Response(null, { status: Number(request.url.slice(-3)) });
      if (request.url.endsWith('/events')) {
        streamSignal = request.signal;
        return new Response(new ReadableStream({ start(stream) {
          stream.enqueue(new TextEncoder().encode('data: user\n\n'));
          request.signal.addEventListener('abort', () => stream.error(Error('aborted')), { once: true });
        } }));
      }
      return new Response('ok');
    },
    async __testImport(url) {
      assert.equal(context.localStorage.getItem('codebuddy.workers.passwords'), null);
      assert.equal(context.sessionStorage.getItem('agent-session-map'), null);
      assert.equal(unregisters, 1);
      assert.deepEqual(deleted, ['http://nas.local' + prefix + '/api/private']);
      assert.equal(url, 'http://nas.local' + prefix + '/assets/fixture.js');
      imported = true;
    },
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(source.replace('await import(moduleURL.href)', 'await globalThis.__testImport(moduleURL.href)'), context);
  await tick();
  assert.ok(imported, notice);
  assert.equal(stores[0].getItem('codebuddy.workers.passwords'), null);
  assert.equal(stores[1].getItem('agent-session-map'), null);
  assert.throws(() => context.indexedDB.open('mcp-ui-cache'), /disabled/);
  assert.equal(context.indexedDB.open('unrelated'), 'unrelated');
  context.localStorage.setItem('codebuddy.workers.passwords', 'secret');
  context.localStorage.setItem('codebuddy.sessions', '/private/path');
  context.localStorage.extraSensitive = 'memory-only';
  context.sessionStorage.setItem('agent-session-map', 'session');
  context.localStorage.setItem('codebuddy-locale', 'en');
  assert.equal(stores[0].getItem('fncb:preference:' + uid + ':codebuddy-locale'), 'en');
  assert.ok([...stores[0].values.values()].every(v => !/secret|private|memory-only/.test(v)));
  assert.equal(context.localStorage.extraSensitive, 'memory-only');
  assert.ok(Object.keys(context.localStorage).includes('extraSensitive'));
  const response = await context.fetch('/api/v1/jobs', { headers: { 'X-CodeBuddy-User': 'spoof' } });
  assert.equal(await response.text(), 'ok');
  const api = network.find(request => request.url.endsWith('/api/v1/jobs'));
  assert.equal(api.url, 'http://nas.local' + prefix + '/api/v1/jobs');
  assert.equal(api.headers.get('X-CodeBuddy-User'), uid);
  assert.equal(api.cache, 'no-store');
  const posted = await context.fetch('/api/v1/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CodeBuddy-User': 'spoof' },
    body: '{"job":"a"}',
  });
  assert.equal(await posted.text(), 'ok');
  const post = network.find(request => request.url.endsWith('/api/v1/jobs') && request.method === 'POST');
  assert.equal(post.headers.get('X-CodeBuddy-User'), uid);
  assert.equal(post.headers.get('Content-Type'), 'application/json');
  assert.equal(await post.text(), '{"job":"a"}');
  const sentRequest = new Request('http://nas.local' + prefix + '/api/v1/jobs', {
    method: 'PUT',
    headers: { 'Content-Type': 'text/plain' },
    body: 'request-body',
  });
  const putResponse = await context.fetch(sentRequest);
  assert.equal(await putResponse.text(), 'ok');
  const put = network.find(request => request.url.endsWith('/api/v1/jobs') && request.method === 'PUT');
  assert.equal(put.headers.get('X-CodeBuddy-User'), uid);
  assert.equal(put.headers.get('Content-Type'), 'text/plain');
  assert.equal(await put.text(), 'request-body');
  for (const status of [204, 205, 304]) {
    const empty = await context.fetch(prefix + '/null-' + status);
    assert.equal(empty.status, status); assert.equal(empty.body, null);
  }
  const xhr = new context.XMLHttpRequest();
  xhr.open('POST', '/api/v1/jobs'); xhr.setRequestHeader('X-CodeBuddy-User', 'spoof'); xhr.send('body');
  await tick();
  assert.equal(xhr.headers['X-CodeBuddy-User'], uid); assert.ok(xhr.sent);
  const ws = new context.WebSocket('ws://nas.local/api/v1/ws?__fnos_uid=spoof');
  assert.equal(new URL(ws.url).searchParams.get('__fnos_uid'), uid);
  assert.match(new URL(ws.url).searchParams.get('__fnos_ws_token'), /^[0-9a-f]{64}$/);
  assert.equal(new URL(ws.url).pathname, prefix + '/api/v1/ws');
  const eventSource = new context.EventSource('http://nas.local/api/v1/events');
  assert.equal(new URL(eventSource.url).searchParams.get('__fnos_uid'), uid);
  assert.equal(new URL(eventSource.url).pathname, prefix + '/api/v1/events');
  const stream = await context.fetch(prefix + '/events');
  const reader = stream.body.getReader(); await reader.read();
  await assert.rejects(context.navigator.serviceWorker.register(prefix + '/sw.js'), /disabled/);
  trusted = uid === '1000' ? '1001' : '1000';
  target.dispatchEvent(new Event('focus')); await tick();
  assert.ok(notice.includes('刷新')); assert.ok(ws.closed); assert.ok(eventSource.closed); assert.ok(streamSignal.aborted);
  assert.equal(context.localStorage.getItem('codebuddy.workers.passwords'), null);
  assert.equal(context.sessionStorage.getItem('agent-session-map'), null);
  assert.equal(context.cleanedURL, prefix + '/');
  assert.throws(() => ws.send('old'), /Identity changed/);
  await assert.rejects(context.fetch(prefix + '/api/v1/jobs'), /Identity changed/);
  await assert.rejects(reader.read());
}
function buildPatch() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fncb-browser-'));
  try {
    const assets = path.join(tmp, 'dist/web-ui/assets'); fs.mkdirSync(assets, { recursive: true });
    const prepare = () => {
      fs.writeFileSync(path.join(assets, 'index-test.js'), 'indexedDB.open(name);const db=`mcp-ui-cache`;console.warn(`[McpUi] IndexedDB unavailable, using memory cache only:`);');
      fs.writeFileSync(path.join(assets, 'use-i18n-test.js'), 'if([`zh`,`en`,`system`].includes(a))return a}}catch{}return`system`');
      const auth = 'h=(0,m.Cv)();w.password&&(h.Authorization=`Bearer ${w.password}`);';
      for (const name of ['codebuddy-headless.js', 'codebuddy-lite-wb.mjs', 'codebuddy.js']) fs.writeFileSync(path.join(tmp, 'dist', name), '"User-Agent":"CodeBuddy-BrowserPreview/1.0";' + auth.repeat(5));
      fs.writeFileSync(path.join(tmp, 'dist/web-ui/index.html'), '<script type="module" crossorigin src="/assets/index-test.js"></script><link rel="modulepreload" href="/assets/x.js">');
    };
    prepare();
    let result = spawnSync(process.execPath, [path.join(__dirname, 'patch-webui.js'), tmp], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const html = fs.readFileSync(path.join(tmp, 'dist/web-ui/index.html'), 'utf8');
    assert.equal(html, '<script src="/__fnos/user-bootstrap.js" data-entry="/assets/index-test.js"></script>');
    prepare(); fs.writeFileSync(path.join(assets, 'new-storage.js'), 'indexedDB.open("private")');
    result = spawnSync(process.execPath, [path.join(__dirname, 'patch-webui.js'), tmp], { encoding: 'utf8' });
    assert.notEqual(result.status, 0); assert.match(result.stderr, /IndexedDB usage requires isolation review/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
function auditUpstream(pkg) {
  const web = path.join(pkg, 'dist/web-ui');
  const assets = path.join(web, 'assets');
  const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
  assert.equal([...html.matchAll(/<script[^>]*type="module"/g)].length, 1);
  const names = fs.readdirSync(assets).filter(name => name.endsWith('.js'));
  let consumers = 0;
  for (const name of names) {
    const bundle = fs.readFileSync(path.join(assets, name), 'utf8');
    const operations = [...bundle.matchAll(/\bindexedDB\s*(?:\.\s*(?:open|deleteDatabase)|\[)/g)];
    if (operations.length) {
      assert.match(name, /^index-/); assert.equal(operations.length, 1);
      assert.ok(bundle.includes('`mcp-ui-cache`'));
      assert.ok(bundle.includes('[McpUi] IndexedDB unavailable, using memory cache only:'));
      consumers++;
    }
  }
  assert.equal(consumers, 1);
  const worker = names.find(name => name.startsWith('worker-store-'));
  assert.match(fs.readFileSync(path.join(assets, worker), 'utf8'), /codebuddy\.workers\.passwords/);
  const main = names.find(name => name.startsWith('main-stage-store-'));
  assert.match(fs.readFileSync(path.join(assets, main), 'utf8'), /sessionStorage/);
  assert.match(fs.readFileSync(path.join(web, 'sw.js'), 'utf8'), /precacheAndRoute/);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'fncb-real-patch-'));
  try {
    fs.mkdirSync(path.join(temporary, 'dist/web-ui'), { recursive: true });
    fs.cpSync(assets, path.join(temporary, 'dist/web-ui/assets'), { recursive: true });
    fs.copyFileSync(path.join(web, 'index.html'), path.join(temporary, 'dist/web-ui/index.html'));
    for (const name of ['codebuddy-headless.js', 'codebuddy-lite-wb.mjs', 'codebuddy.js']) fs.copyFileSync(path.join(pkg, 'dist', name), path.join(temporary, 'dist', name));
    const result = spawnSync(process.execPath, [path.join(__dirname, 'patch-webui.js'), temporary, '--identity-only'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const headless = fs.readFileSync(path.join(pkg, 'dist/codebuddy-headless.js'), 'utf8');
    const rewrite = headless.match(/return eu=eu\.replace\((\/\\b\(src\|href\)[\s\S]*?)\)\}function buildGatewayBasePathBootstrap/);
    assert.ok(rewrite, 'Known upstream base-path HTML rewriter');
    const applyRewrite = vm.runInNewContext('(html,prefix)=>html.replace(' + rewrite[1].replace(/\bel\b/g, 'prefix') + ')');
    const patchedHTML = fs.readFileSync(path.join(temporary, 'dist/web-ui/index.html'), 'utf8');
    const rewritten = applyRewrite(patchedHTML, prefix);
    assert.ok(rewritten.includes('src="' + prefix + '/__fnos/user-bootstrap.js"'));
    assert.ok(!rewritten.includes('type="module"'));
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
  console.log(`PASS upstream audit: ${names.length} JS assets; worker password localStorage, sessionStorage maps, SW HTML precache confirmed; sole IndexedDB consumer is MCP UI text/blob resource cache with memory fallback`);
}
function serveBrowser() {
  const http = require('node:http');
  let uid = '1000';
  const server = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/__test/switch') { uid = uid === '1000' ? '1001' : '1000'; return res.end(uid); }
    if (req.url === '/__test/stop') { res.end('stopped'); return server.close(); }
    if (req.url === prefix + '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end('<body><div id="state">booting</div><script src="' + prefix + '/__fnos/user-bootstrap.js" data-entry="/assets/fixture.js"></script></body>');
    }
    if (req.url === prefix + '/__fnos/user-bootstrap.js') { res.setHeader('Content-Type', 'text/javascript; charset=utf-8'); return res.end(source); }
    if (req.url === prefix + '/assets/fixture.js') {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      return res.end('localStorage.setItem("codebuddy.workers.passwords","memory-secret");sessionStorage.setItem("agent-session-map","memory-session");localStorage.setItem("codebuddy-locale","en");document.getElementById("state").textContent="ready";window.smokeFetch=()=>fetch("/api/v1/jobs").then(r=>r.json());');
    }
    if (req.url === prefix + '/__fnos/user' || req.url === prefix + '/api/v1/jobs') {
      res.setHeader('Content-Type', 'application/json');
      if (req.headers['x-codebuddy-user'] && req.headers['x-codebuddy-user'] !== uid) { res.writeHead(409); return res.end('{}'); }
      return res.end(JSON.stringify({ uid, username: 'fixture' }));
    }
    res.writeHead(404); res.end();
  });
  server.listen(18995, '127.0.0.1', () => console.log('Browser fixture http://127.0.0.1:18995/app/codebuddy/'));
}
if (process.argv.includes('--serve')) serveBrowser();
else (async () => {
  const stores = [new Storage(), new Storage()];
  stores[0].setItem('codebuddy.workers.passwords', 'legacy-secret'); stores[1].setItem('agent-session-map', 'legacy-session');
  stores[0].setItem('unrelated', 'preserved');
  await browser('1000', stores);
  assert.equal(stores[0].getItem('unrelated'), 'preserved');
  await browser('1001', stores);
  assert.equal(stores[0].getItem('fncb:preference:1000:codebuddy-locale'), 'en');
  buildPatch();
  const audit = process.argv.indexOf('--audit');
  if (audit !== -1) auditUpstream(process.argv[audit + 1]);
  console.log('PASS browser: identity-before-import gate, two-UID preference separation, memory-only secrets/sessions/paths, fetch/XHR/WS expected UID, focus switch closes SSE/WS, SW/cache cleanup and IndexedDB build guard');
})().catch(error => { console.error(error); process.exitCode = 1; });
