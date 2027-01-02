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
const settle = async (rounds = 3) => { for (let i = 0; i < rounds; i++) await tick(); };
function fakeStyle() {
  const style = {};
  Object.defineProperty(style, 'cssText', {
    enumerable: false,
    get() { return Object.entries(style).map(([key, value]) => `${key}:${value}`).join(';'); },
    set(text) {
      for (const key of Object.keys(style)) delete style[key];
      for (const part of String(text).split(';')) {
        const index = part.indexOf(':');
        if (index <= 0) continue;
        style[part.slice(0, index).trim()] = part.slice(index + 1).trim();
      }
    },
  });
  return style;
}
function fakeElement(tag) {
  return {
    tagName: String(tag).toUpperCase(),
    style: fakeStyle(), attributes: {}, children: [], listeners: {},
    textContent: '', className: '', src: '', value: '', parentNode: null,
    disabled: false, hidden: false, offsetWidth: 0, offsetHeight: 0,
    pointerCaptured: new Set(),
    setAttribute(key, value) { this.attributes[key] = String(value); },
    getAttribute(key) { return key in this.attributes ? this.attributes[key] : null; },
    removeAttribute(key) { delete this.attributes[key]; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    replaceChildren(...nodes) {
      for (const child of this.children) child.parentNode = null;
      this.children = [];
      for (const node of nodes) { node.parentNode = this; this.children.push(node); }
    },
    contains(node) {
      for (let current = node; current; current = current.parentNode) if (current === this) return true;
      return false;
    },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { if (this.listeners[type]) this.listeners[type] = this.listeners[type].filter(item => item !== fn); },
    click() {
      if (this.disabled) return;
      for (const fn of [...(this.listeners.click || [])]) fn({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} });
    },
    setPointerCapture(pointerId) { this.pointerCaptured.add(pointerId); },
    releasePointerCapture(pointerId) { this.pointerCaptured.delete(pointerId); },
    hasPointerCapture(pointerId) { return this.pointerCaptured.has(pointerId); },
    select() { this.selected = true; },
    focus() { this.focused = true; },
    remove() {
      if (!this.parentNode) return;
      const index = this.parentNode.children.indexOf(this);
      if (index >= 0) this.parentNode.children.splice(index, 1);
      this.parentNode = null;
    },
  };
}
function findByAttribute(root, name) {
  for (const child of root.children || []) {
    if (child.attributes && name in child.attributes) return child;
    const found = findByAttribute(child, name);
    if (found) return found;
  }
  return null;
}
function findByAttributeValue(root, name, value) {
  for (const child of root.children || []) {
    if (child.attributes && child.attributes[name] === value) return child;
    const found = findByAttributeValue(child, name, value);
    if (found) return found;
  }
  return null;
}
function fire(element, type, event = {}) {
  for (const fn of [...(element.listeners[type] || [])]) {
    fn({ type, target: element, preventDefault() {}, stopPropagation() {}, ...event });
  }
}
function dispatch(target, type, props = {}) {
  const event = new Event(type);
  for (const [key, value] of Object.entries(props)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
}
function findButton(root, text) {
  if (root.textContent === text) return root;
  for (const child of root.children || []) {
    const found = findButton(child, text);
    if (found) return found;
  }
  return null;
}
function textOf(root) {
  return (root.textContent || '') + (root.children || []).map(textOf).join('');
}
async function browser(uid, stores, options = {}) {
  let trusted = uid;
  let imported = false;
  let notice;
  let streamSignal;
  let unregisters = 0;
  const deleted = [];
  const network = [];
  const copied = [];
  const opened = [];
  let statusAuthenticated = false;
  const hostCalls = [];
  let parent = null;
  const authRequests = [];
  const trimCalls = [];
  let authSupported = options.authUnsupported !== true;
  let authPutError = options.authPutError || null;
  let exitFailOnce = Boolean(options.exitFail);
  let authPopup = null;
  let authPopupState = null;
  let authDirs = options.authDirs
    ? options.authDirs.map(dir => ({ path: dir.path, removable: Boolean(dir.removable) }))
    : [
      { path: `/data/users/${uid}/workspace`, removable: false },
      { path: `/vol1/${uid}/docs`, removable: true },
    ];
  const defaultSdkAuthorize = async path => {
    const key = path.replace(/\/+$/, '') || '/';
    if (!authDirs.some(dir => (dir.path.replace(/\/+$/, '') || '/') === key)) authDirs.push({ path: key, removable: true });
    return { code: 0, msg: '', data: true };
  };
  let sdkAuthorize = defaultSdkAuthorize;
  class FakeTrimApp {
    constructor(config) { trimCalls.push({ type: 'construct', config }); }
    get isWeb() { return Boolean(options.standaloneAuth); }
    get isStandaloneWeb() { return Boolean(options.standaloneAuth); }
    async ready() {}
    async authorizeUserFile(path) {
      trimCalls.push({ type: 'authorizeUserFile', path });
      return sdkAuthorize(path);
    }
    async buildAppAuthUrl(method, params) {
      trimCalls.push({ type: 'buildAppAuthUrl', method, params });
      const query = new URLSearchParams({
        method,
        appName: params.appName,
        path: params.path,
        redirect_uri: params.redirectUri,
        state: params.state,
      });
      return 'http://nas.local/app-auth/authorize-user-file?' + query.toString();
    }
    parseAppAuthCallback() {
      return { status: 'success', method: 'authorizeUserFile', appName: 'codebuddy', state: 'test', path: [] };
    }
  }
  const windowListeners = {};
  const target = {
    addEventListener(type, fn) { (windowListeners[type] ||= new Set()).add(fn); },
    removeEventListener(type, fn) { if (windowListeners[type]) windowListeners[type].delete(fn); },
    dispatchEvent(event) { for (const fn of [...(windowListeners[event.type] || [])]) fn(event); },
  };
  if (options.hostBridge) {
    const hostOrigin = 'http://nas.local';
    parent = {
      postMessage(message, targetOrigin) {
        if (message && message.penpal === 'syn') {
          assert.equal(targetOrigin, '*');
          setImmediate(() => target.dispatchEvent({
            type: 'message', source: parent, origin: hostOrigin,
            data: { penpal: 'synAck', id: 'host-1', appName: 'codebuddy', methodNames: ['close', 'setExitPageTips', 'setTitle'], data: { config: { theme: 'dark', language: 'zh-CN' } } },
          }));
        } else if (message && message.penpal === 'ack') {
          assert.equal(message.methodNames.length, 3);
          assert.equal(message.config.postmateVersion, '0.1.6');
          assert.equal(targetOrigin, hostOrigin);
          hostCalls.push({ method: 'ack' });
        } else if (message && message.penpal === 'call') {
          assert.equal(targetOrigin, hostOrigin);
          hostCalls.push({ method: message.methodName, args: message.args });
          setImmediate(() => target.dispatchEvent({
            type: 'message', source: parent, origin: hostOrigin,
            data: { penpal: 'reply', id: message.id, resolution: 'fulfilled', returnValue: null },
          }));
        }
      },
    };
  }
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
  const body = fakeElement('body');
  body.replaceChildren = (...nodes) => {
    for (const child of body.children) child.parentNode = null;
    body.children = [];
    for (const node of nodes) if (node && typeof node === 'object') body.appendChild(node);
    notice = nodes.map(node => node && node.textContent || '').join('');
  };
  const viewportTarget = new EventTarget();
  const context = {
    URL, URLSearchParams, Request, Response, Headers, AbortController, ReadableStream, Event, DOMException,
    setTimeout, clearTimeout, setInterval, clearInterval,
    innerWidth: 1024, innerHeight: 768,
    visualViewport: viewportTarget,
    indexedDB: {
      deleteDatabase(name) { assert.equal(name, 'mcp-ui-cache'); const req = {}; setImmediate(() => req.onsuccess()); return req; },
      open(name) { return name; },
    },
    localStorage: stores[0], sessionStorage: stores[1], XMLHttpRequest: XHR, WebSocket: WS, EventSource: WS,
    location: { href: 'http://nas.local' + prefix + '/?session=old#path', origin: 'http://nas.local', pathname: prefix + '/', reload() { context.reloaded = true; } },
    history: { replaceState(...args) { context.cleanedURL = args[2]; } },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    open(url, targetName, features) {
      if (features === undefined) opened.push([url, targetName]);
      else opened.push([url, targetName, features]);
      const popup = { closed: false, close() { this.closed = true; } };
      if (typeof url === 'string' && url.includes('/app-auth/authorize-user-file')) {
        const parsed = new URL(url);
        authPopupState = parsed.searchParams.get('state');
        authPopup = popup;
      }
      return popup;
    },
    document: {
      currentScript: { src: 'http://nas.local' + prefix + '/__fnos/user-bootstrap.js', dataset: { entry: '/assets/fixture.js', qr: '/assets/browser-test.js' } },
      visibilityState: 'visible', addEventListener: docTarget.addEventListener.bind(docTarget),
      removeEventListener: docTarget.removeEventListener.bind(docTarget),
      createElement: fakeElement,
      createElementNS(namespace, tag) { return fakeElement(tag); },
      querySelector() { return null; },
      execCommand() { return false; },
      body,
    },
    navigator: {
      userAgent: options.mobile
        ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
        : 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      maxTouchPoints: options.mobile ? 5 : 0,
      clipboard: { async writeText(text) { copied.push(text); } },
      serviceWorker: {
        controller: null,
        async getRegistrations() { return [{ scope: 'http://nas.local' + prefix + '/', async unregister() { unregisters++; } }, { scope: 'http://nas.local/other/', async unregister() { throw Error('unrelated registration'); } }]; },
        async register() { return 'unrelated'; },
      },
    },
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
      if (request.url.endsWith('/__fnos/authorizations')) {
        const expected = request.headers.get('X-CodeBuddy-User');
        if (expected !== trusted) return new Response(JSON.stringify({ error: '身份失效' }), { status: 409 });
        if (request.method === 'GET') {
          authRequests.push({ method: 'GET', cache: request.cache, user: expected });
          if (!authSupported) return new Response('{}', { status: 503 });
          return new Response(JSON.stringify({ dirs: authDirs }), { status: 200 });
        }
        if (request.method === 'PUT') {
          assert.equal(request.headers.get('Content-Type'), 'application/json');
          const body = await request.json();
          authRequests.push({ method: 'PUT', body, cache: request.cache, user: expected });
          if (authPutError) return new Response(JSON.stringify({ error: authPutError }), { status: 502 });
          assert.ok(body && Array.isArray(body.dirs));
          const desired = new Set(body.dirs.map(value => String(value).replace(/\/+$/, '') || '/'));
          authDirs = authDirs.filter(dir => !dir.removable || desired.has(dir.path.replace(/\/+$/, '') || '/'));
          return new Response(JSON.stringify({ dirs: authDirs }), { status: 200 });
        }
        return new Response('{}', { status: 405 });
      }
      if (/\/null-(204|205|304)$/.test(request.url)) {
        const empty = new Response(null, { status: Number(request.url.slice(-3)) });
        // Edge may expose a non-null body stream on null-body statuses; wrapping it in a
        // new Response must not throw.
        Object.defineProperty(empty, 'body', { value: new ReadableStream({ start(stream) { stream.close(); } }) });
        return empty;
      }
      if (request.url.endsWith('/__fnos/stop-user')) {
        assert.equal(request.method, 'POST');
        assert.equal(request.headers.get('X-CodeBuddy-User'), trusted);
        if (exitFailOnce) {
          exitFailOnce = false;
          return new Response('{}', { status: 500 });
        }
        return new Response(JSON.stringify({ stopped: true }), { status: 200 });
      }
      if (request.url.endsWith('/api/v1/auth/account/login')) {
        assert.equal(request.method, 'POST');
        return new Response(JSON.stringify({ success: true, authUrl: 'https://example.test/wechat-login?state=abc' }));
      }
      if (request.url.endsWith('/api/v1/auth/account/status')) {
        return new Response(JSON.stringify({ authenticated: statusAuthenticated }));
      }
      // A business 403 from the upstream CodeBuddy instance (e.g. listing an unauthorized
      // directory) must NOT tear down the page the way a gateway identity rejection does.
      if (request.url.endsWith('/api/v1/fs/list')) {
        return new Response(JSON.stringify({ error: 'Forbidden: directory not authorized' }), { status: 403, headers: { 'content-type': 'application/json' } });
      }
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
    async __testImportQR(url) {
      assert.equal(url, 'http://nas.local' + prefix + '/assets/browser-test.js');
      return {
        default: {
          async toDataURL(text) { return 'data:image/png;base64,' + Buffer.from(text).toString('base64'); },
        },
      };
    },
    async __testImportTrim(url) {
      assert.equal(url, 'http://nas.local' + prefix + '/__fnos/trim-web-app.js');
      trimCalls.push({ type: 'import', url });
      return { TrimApp: FakeTrimApp };
    },
  };
  context.window = context;
  context.parent = parent || undefined;
  vm.createContext(context);
  const testSource = source
    .replace('await import(moduleURL.href)', 'await globalThis.__testImport(moduleURL.href)')
    .replace('import(qrURL.href)', 'globalThis.__testImportQR(qrURL.href)')
    .replace('import(trimURL.href)', 'globalThis.__testImportTrim(trimURL.href)');
  vm.runInContext(testSource, context);
  await tick();
  if (options.hostBridge) { await tick(); await tick(); }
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
  const helper = findByAttribute(body, 'data-fncb-login-helper');
  if (options.mobile) {
    assert.equal(helper, null);
    const loginResponse = await context.fetch('/api/v1/auth/account/login', { method: 'POST', body: '{}' });
    assert.deepEqual(await loginResponse.json(), { success: true, authUrl: 'https://example.test/wechat-login?state=abc' });
    const blockedPopup = context.open('https://example.test/wechat-login?state=abc', '_blank');
    assert.equal(blockedPopup, null);
    assert.deepEqual(opened, [], 'mobile suppresses upstream login popup');
    await tick();
    const panel = findByAttribute(body, 'data-fncb-login-helper');
    assert.ok(panel, 'mobile login helper appears automatically');
    assert.equal(panel.style.display, 'flex');
    assert.ok(panel.children.some(child => child.children.some(grand => grand.textContent === 'https://example.test/wechat-login?state=abc')));
    const qr = panel.children.flatMap(child => child.children.flatMap(grand => grand.children))[0];
    assert.match(qr.src, /^data:image\/png;base64,/);
    assert.equal(qr.style.display, 'block');
    const copyButton = findButton(panel, '复制登录链接');
    assert.ok(copyButton);
    copyButton.click();
    await tick();
    assert.deepEqual(copied, ['https://example.test/wechat-login?state=abc']);
    assert.equal(findButton(panel, '已复制').textContent, '已复制');
    statusAuthenticated = true;
    await context.fetch('/api/v1/auth/account/status');
    await tick();
    assert.equal(panel.style.display, 'none');
    statusAuthenticated = false;
    const otherPopup = context.open('https://example.test/docs', '_blank');
    assert.ok(otherPopup, 'non-login popups still work on mobile');
    assert.deepEqual(opened, [['https://example.test/docs', '_blank']]);
  } else {
    await context.fetch('/api/v1/auth/account/login', { method: 'POST', body: '{}' });
    const popup = context.open('https://example.test/wechat-login?state=abc', '_blank');
    assert.ok(popup, 'desktop leaves popup untouched');
    assert.deepEqual(opened, [['https://example.test/wechat-login?state=abc', '_blank']]);
    await tick();
    assert.equal(findByAttribute(body, 'data-fncb-login-helper'), null, 'desktop leaves upstream login untouched');
  }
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
  const root = findByAttribute(body, 'data-fncb-menu-root');
  assert.ok(root, 'floating menu injected after app import');
  const trigger = findByAttribute(body, 'data-fncb-menu-trigger');
  const menu = findByAttribute(body, 'data-fncb-menu');
  const authDialog = findByAttribute(body, 'data-fncb-auth-dialog');
  const exitDialog = findByAttribute(body, 'data-fncb-exit-dialog');
  const closedView = findByAttribute(body, 'data-fncb-closed-view');
  assert.equal(findByAttribute(body, 'data-fncb-close-trigger'), null, 'old close strip removed');
  assert.equal(findByAttribute(body, 'data-fncb-close-dialog'), null, 'old close dialog removed');
  assert.equal(textOf(body).includes('仅关闭界面'), false, 'old close UI text removed');
  assert.equal(trigger.tagName, 'BUTTON');
  assert.equal(trigger.getAttribute('type'), 'button');
  assert.equal(trigger.getAttribute('aria-haspopup'), 'menu');
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(trigger.getAttribute('aria-label'), '打开 WorkBuddy 菜单');
  assert.equal(trigger.getAttribute('title'), 'WorkBuddy 菜单');
  assert.match(root.style.cssText, /width:44px;height:44px/);
  assert.match(trigger.style.cssText, /border-radius:50%/);
  assert.equal(menu.getAttribute('role'), 'menu');
  assert.equal(menu.hidden, true);
  assert.equal(menu.style.display, 'none');
  const authItem = findByAttributeValue(menu, 'data-fncb-menu-item', 'auth');
  const exitItem = findByAttributeValue(menu, 'data-fncb-menu-item', 'exit');
  assert.ok(authItem); assert.equal(textOf(authItem), '文件授权');
  assert.ok(exitItem); assert.equal(textOf(exitItem), '彻底退出');
  assert.equal(authDialog.getAttribute('role'), 'dialog');
  assert.equal(authDialog.getAttribute('aria-modal'), 'true');
  assert.equal(authDialog.style.display, 'none');
  assert.equal(exitDialog.getAttribute('role'), 'dialog');
  assert.equal(exitDialog.getAttribute('aria-modal'), 'true');
  assert.equal(exitDialog.style.display, 'none');
  assert.equal(closedView.style.display, 'none');
  assert.equal(root.style.transform, 'translate3d(972px,246px,0)');
  assert.equal(root.getAttribute('data-side'), 'right');
  assert.equal(root.style.position, 'fixed');
  const tapFab = () => {
    fire(trigger, 'pointerdown', { button: 0, pointerId: 41, clientX: 500, clientY: 500 });
    fire(trigger, 'pointerup', {});
  };
  const showMenu = () => {
    assert.equal(menu.style.display, 'none');
    tapFab();
    assert.equal(menu.style.display, 'flex');
    assert.equal(menu.hidden, false);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  };
  if (options.hostBridge) {
    const titleCall = hostCalls.find(call => call.method === 'setTitle');
    assert.ok(titleCall, 'fnOS host title set on init');
    assert.equal(titleCall.args[0], 'WorkBuddy Code CLI');
    const tips = hostCalls.find(call => call.method === 'setExitPageTips' && call.args && call.args[0]);
    assert.equal(tips, undefined, 'fnOS native close does not show an exit confirmation');
  }
  if (options.menuFlow) {
    // Tap toggles menu
    tapFab();
    assert.equal(menu.style.display, 'flex');
    assert.equal(menu.hidden, false);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(menu.style.right, 'calc(100% + 8px)');
    assert.equal(menu.style.left, 'auto');
    tapFab();
    assert.equal(menu.style.display, 'none');
    assert.equal(menu.hidden, true);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');

    // Outside pointerdown and Escape close menu
    showMenu();
    dispatch(docTarget, 'pointerdown', { target: body });
    assert.equal(menu.style.display, 'none');
    showMenu();
    dispatch(docTarget, 'keydown', { key: 'Escape' });
    assert.equal(menu.style.display, 'none');

    // Drag threshold, capture, menu close while dragging, left snap
    fire(trigger, 'pointerdown', { button: 0, pointerId: 7, clientX: 1000, clientY: 250 });
    assert.equal(trigger.hasPointerCapture(7), true);
    fire(trigger, 'pointermove', { clientX: 999, clientY: 250 });
    assert.equal(root.style.transform, 'translate3d(972px,246px,0)');
    fire(trigger, 'pointerup', {});
    assert.equal(trigger.hasPointerCapture(7), false);
    assert.equal(menu.style.display, 'flex', 'movement below threshold is a tap');
    fire(trigger, 'pointerdown', { button: 0, pointerId: 8, clientX: 1000, clientY: 250 });
    fire(trigger, 'pointermove', { clientX: 990, clientY: 250 });
    assert.equal(menu.style.display, 'none', 'drag closes menu');
    fire(trigger, 'pointermove', { clientX: 300, clientY: 400 });
    assert.equal(root.style.transform, 'translate3d(272px,396px,0)');
    assert.equal(root.getAttribute('data-side'), 'left');
    fire(trigger, 'pointerup', {});
    assert.equal(trigger.hasPointerCapture(8), false);
    assert.equal(root.style.transform, 'translate3d(8px,396px,0)');
    assert.equal(root.getAttribute('data-side'), 'left');
    assert.equal(menu.style.display, 'none');

    // Left side menu expands right; centered vertically
    tapFab();
    assert.equal(menu.style.display, 'flex');
    assert.equal(menu.style.left, 'calc(100% + 8px)');
    assert.equal(menu.style.right, 'auto');
    assert.equal(menu.style.top, '50%');
    assert.equal(menu.style.transform, 'translateY(-50%)');
    assert.equal(menu.className, '');
    tapFab();

    // Top edge flips menu to top:0
    fire(trigger, 'pointerdown', { button: 0, pointerId: 9, clientX: 20, clientY: 400 });
    fire(trigger, 'pointermove', { clientX: 20, clientY: 30 });
    fire(trigger, 'pointerup', {});
    assert.equal(root.style.transform, 'translate3d(8px,26px,0)');
    menu.offsetHeight = 120;
    tapFab();
    assert.equal(menu.className, 'top');
    assert.equal(menu.style.top, '0');
    assert.equal(menu.style.transform, 'none');
    tapFab();

    // Bottom edge flips menu to bottom:0 and clamps inside viewport
    fire(trigger, 'pointerdown', { button: 0, pointerId: 10, clientX: 20, clientY: 30 });
    fire(trigger, 'pointermove', { clientX: 20, clientY: 760 });
    fire(trigger, 'pointerup', {});
    assert.equal(root.style.transform, 'translate3d(8px,716px,0)');
    tapFab();
    assert.equal(menu.className, 'bottom');
    assert.equal(menu.style.top, 'auto');
    assert.equal(menu.style.bottom, '0');
    assert.equal(menu.style.transform, 'none');
    tapFab();

    // Viewport resize and visualViewport resize re-clamp current position
    context.innerWidth = 400; context.innerHeight = 300;
    dispatch(target, 'resize');
    assert.equal(root.style.transform, 'translate3d(8px,248px,0)');
    context.innerWidth = 1024; context.innerHeight = 768;
    dispatch(target, 'resize');
    assert.equal(root.style.transform, 'translate3d(8px,248px,0)');
    context.innerWidth = 200; context.innerHeight = 200;
    dispatch(viewportTarget, 'resize');
    assert.equal(root.style.transform, 'translate3d(8px,148px,0)');
    context.innerWidth = 1024; context.innerHeight = 768;
    dispatch(target, 'resize');
    assert.equal(root.style.transform, 'translate3d(8px,148px,0)');

    // Auth dialog open/close and focus
    showMenu();
    authItem.click();
    assert.equal(menu.style.display, 'none');
    assert.equal(authDialog.style.display, 'flex');
    assert.equal(authDialog.getAttribute('aria-hidden'), 'false');
    await settle();
    assert.equal(findByAttribute(authDialog, 'data-fncb-auth-error').textContent, '');
    dispatch(docTarget, 'keydown', { key: 'Escape' });
    assert.equal(authDialog.style.display, 'none');
    assert.equal(authDialog.getAttribute('aria-hidden'), 'true');
    assert.equal(trigger.focused, true);
    showMenu();
    authItem.click();
    await settle();
    fire(authDialog, 'click', { target: authDialog });
    assert.equal(authDialog.style.display, 'none');

    // Exit dialog cancel / Esc / overlay
    const exitCancel = findByAttribute(exitDialog, 'data-fncb-exit-cancel');
    const exitConfirm = findByAttribute(exitDialog, 'data-fncb-exit-confirm');
    const exitError = findByAttribute(exitDialog, 'data-fncb-exit-error');
    const openExit = () => { showMenu(); exitItem.click(); };
    openExit();
    assert.equal(exitDialog.style.display, 'flex');
    assert.equal(exitDialog.getAttribute('aria-hidden'), 'false');
    assert.equal(exitCancel.focused, true);
    assert.equal(exitConfirm.textContent, '彻底退出并停止实例');
    assert.equal(exitConfirm.disabled, false);
    assert.equal(exitCancel.disabled, false);
    exitCancel.click();
    assert.equal(exitDialog.style.display, 'none');
    assert.equal(exitDialog.getAttribute('aria-hidden'), 'true');
    assert.equal(trigger.focused, true);
    openExit();
    dispatch(docTarget, 'keydown', { key: 'Escape' });
    assert.equal(exitDialog.style.display, 'none');
    openExit();
    fire(exitDialog, 'click', { target: exitDialog });
    assert.equal(exitDialog.style.display, 'none');

    const stopRequests = () => network.filter(request => request.url.endsWith('/__fnos/stop-user'));
    const closeCalls = () => hostCalls.filter(call => call.method === 'close').length;

    if (options.exitFail) {
      openExit();
      const before = stopRequests().length;
      exitConfirm.click();
      assert.equal(exitConfirm.disabled, true);
      assert.equal(exitCancel.disabled, true);
      assert.equal(exitConfirm.textContent, '正在退出…');
      dispatch(docTarget, 'keydown', { key: 'Escape' });
      assert.equal(exitDialog.style.display, 'flex', 'Esc ignored while stopping');
      fire(exitDialog, 'click', { target: exitDialog });
      assert.equal(exitDialog.style.display, 'flex', 'overlay ignored while stopping');
      await settle();
      assert.equal(stopRequests().length, before + 1);
      assert.equal(exitError.textContent, '退出失败，请稍后重试。');
      assert.equal(exitConfirm.disabled, false);
      assert.equal(exitCancel.disabled, false);
      assert.equal(exitConfirm.textContent, '彻底退出并停止实例');
      assert.equal(exitDialog.style.display, 'flex');
      assert.equal(closedView.style.display, 'none');
      assert.notEqual(root.style.display, 'none');
      assert.equal(await (await context.fetch(prefix + '/api/v1/jobs')).text(), 'ok');
      exitCancel.click();
      assert.equal(exitDialog.style.display, 'none');
      assert.equal(exitError.textContent, '');
    }

    openExit();
    const beforeStop = stopRequests().length;
    const beforeClose = closeCalls();
    exitConfirm.click();
    assert.equal(exitConfirm.disabled, true);
    assert.equal(exitConfirm.textContent, '正在退出…');
    await settle();
    assert.equal(stopRequests().length, beforeStop + 1);
    const stopRequest = stopRequests().at(-1);
    assert.equal(stopRequest.method, 'POST');
    assert.equal(stopRequest.headers.get('X-CodeBuddy-User'), uid);
    assert.equal(exitDialog.style.display, 'none');
    assert.equal(root.hidden, true);
    assert.equal(root.style.display, 'none');
    assert.equal(closedView.style.display, 'flex');
    assert.equal(closedView.getAttribute('aria-hidden'), 'false');
    const reopen = findByAttribute(closedView, 'data-fncb-closed-reopen');
    assert.equal(reopen.textContent, '重新打开');
    assert.equal(reopen.focused, true);
    assert.match(textOf(closedView), /已停止当前用户的实例/);
    assert.match(textOf(closedView), /下次打开 WorkBuddy 时会重新启动。/);
    if (options.hostBridge) {
      await tick();
      assert.equal(closeCalls(), beforeClose + 1, 'stop action closes host page after stop succeeds');
      const clearTips = hostCalls.map(call => call.method).lastIndexOf('setExitPageTips');
      const closeCall = hostCalls.map(call => call.method).lastIndexOf('close');
      assert.ok(clearTips >= 0 && clearTips < closeCall, 'exit tips cleared before host close');
      assert.equal(hostCalls[clearTips].args.length, 0);
    }
    await assert.rejects(context.fetch(prefix + '/api/v1/jobs'), /stopped/);
    assert.equal(stopRequests().length, beforeStop + 1, 'stopped UI does not restart or re-request');
    assert.equal([...stores[0].values.keys()].some(key => /close|stop/i.test(key)), false, 'no remembered close preference');
    reopen.click();
    assert.equal(context.reloaded, true);
    return;
  }
  if (options.authFlow) {
    const input = findByAttributeValue(authDialog, 'aria-label', '目录路径');
    const addBtn = findByAttribute(authDialog, 'data-fncb-auth-add');
    const cancelBtn = findByAttribute(authDialog, 'data-fncb-auth-cancel');
    const saveBtn = findByAttribute(authDialog, 'data-fncb-auth-save');
    const errorEl = findByAttribute(authDialog, 'data-fncb-auth-error');
    const listEl = findByAttribute(authDialog, 'data-fncb-auth-list');
    assert.equal(input.getAttribute('placeholder'), '输入目录绝对路径，例如 /vol1/1000/docs');
    assert.equal(addBtn.textContent, '添加');
    assert.equal(cancelBtn.textContent, '取消');
    assert.equal(saveBtn.textContent, '保存授权');
    const openAuth = async () => {
      assert.equal(authDialog.style.display, 'none');
      showMenu();
      authItem.click();
      assert.equal(menu.style.display, 'none');
      assert.equal(authDialog.style.display, 'flex');
      assert.equal(authDialog.getAttribute('aria-hidden'), 'false');
      assert.equal(input.focused, true);
      await settle();
    };
    await openAuth();
    assert.equal(authRequests.length, 1);
    assert.deepEqual(authRequests[0], { method: 'GET', cache: 'no-store', user: uid });

    if (options.authFlow === 'unsupported') {
      assert.equal(errorEl.textContent, '暂不支持文件授权');
      assert.equal(listEl.children.length, 0);
      assert.equal(addBtn.disabled, true);
      assert.equal(saveBtn.disabled, true);
      assert.equal(cancelBtn.disabled, false);
      cancelBtn.click();
      assert.equal(authDialog.style.display, 'none');
    } else if (options.authFlow === 'standalone' || options.authFlow === 'standaloneCancel') {
      assert.equal(listEl.children.length, 2);
      assert.equal(addBtn.disabled, false);
      assert.equal(saveBtn.disabled, true);
      const popupStart = opened.length;
      const firstPath = `/vol1/${uid}/shared`;
      input.value = firstPath;
      addBtn.click();
      assert.equal(addBtn.textContent, '授权中…');
      assert.equal(addBtn.disabled, true);
      assert.equal(cancelBtn.disabled, true);
      assert.equal(input.disabled, true);
      await settle();
      const buildCall = trimCalls.find(call => call.type === 'buildAppAuthUrl');
      assert.ok(buildCall, 'standalone flow requests system auth URL');
      assert.equal(buildCall.method, 'authorizeUserFile');
      assert.equal(buildCall.params.appName, 'codebuddy');
      assert.equal(buildCall.params.path, firstPath);
      assert.equal(buildCall.params.redirectUri, prefix + '/__fnos/auth-callback.html');
      assert.equal(buildCall.params.state, authPopupState);
      assert.match(authPopupState, /^[0-9a-f]{32}$/);
      assert.equal(opened.length, popupStart + 1);
      const authOpen = opened.at(-1);
      assert.equal(authOpen[1], '_blank');
      assert.equal(authOpen[2], 'width=750,height=630');
      const openedURL = new URL(authOpen[0]);
      assert.equal(openedURL.pathname, '/app-auth/authorize-user-file');
      assert.equal(openedURL.searchParams.get('method'), 'authorizeUserFile');
      assert.equal(openedURL.searchParams.get('appName'), 'codebuddy');
      assert.equal(openedURL.searchParams.get('path'), firstPath);
      assert.equal(openedURL.searchParams.get('state'), authPopupState);
      assert.equal(openedURL.searchParams.get('redirect_uri'), prefix + '/__fnos/auth-callback.html');
      // Wrong state is ignored
      dispatch(target, 'message', {
        origin: 'http://nas.local',
        data: { type: 'fncb-auth-callback', status: 'success', method: 'authorizeUserFile', appName: 'codebuddy', state: 'wrong' },
      });
      assert.equal(addBtn.textContent, '授权中…');
      assert.equal(listEl.children.length, 2);
      if (options.authFlow === 'standaloneCancel') {
        // Explicit cancel callback keeps list unchanged
        dispatch(target, 'message', {
          origin: 'http://nas.local',
          data: { type: 'fncb-auth-callback', status: 'cancel', error: 'access_denied', method: 'authorizeUserFile', appName: 'codebuddy', state: authPopupState },
        });
        await settle();
        assert.equal(errorEl.textContent, '未完成系统授权。');
        assert.equal(addBtn.textContent, '添加');
        assert.equal(addBtn.disabled, false);
        assert.equal(cancelBtn.disabled, false);
        assert.equal(input.disabled, false);
        assert.equal(listEl.children.length, 2);
        // Popup closed without callback falls back to GET verification
        const secondPath = `/vol1/${uid}/shared2`;
        input.value = secondPath;
        addBtn.click();
        await settle();
        assert.equal(opened.length, popupStart + 2);
        authPopup.closed = true;
        dispatch(target, 'focus', {});
        await new Promise(resolve => setTimeout(resolve, 220));
        await settle();
        assert.equal(errorEl.textContent, '未完成系统授权。');
        assert.equal(addBtn.textContent, '添加');
        assert.equal(listEl.children.length, 2);
        assert.equal(authDirs.some(dir => dir.path === secondPath), false);
        assert.equal(authRequests.length, 2, 'initial GET plus popup-close verification GET');
      } else {
        authDirs.push({ path: firstPath, removable: true });
        dispatch(target, 'message', {
          origin: 'http://nas.local',
          data: { type: 'fncb-auth-callback', status: 'success', method: 'authorizeUserFile', appName: 'codebuddy', state: authPopupState },
        });
        await settle();
        assert.equal(authRequests.length, 2);
        assert.equal(authRequests[1].method, 'GET');
        assert.equal(listEl.children.length, 3);
        assert.equal(listEl.children[2].children[0].textContent, firstPath);
        assert.ok(findByAttribute(listEl.children[2], 'data-fncb-auth-remove'));
        assert.equal(input.value, '');
        assert.equal(errorEl.textContent, '');
        assert.equal(addBtn.textContent, '添加');
        assert.equal(addBtn.disabled, false);
        assert.equal(saveBtn.disabled, true);
        cancelBtn.click();
      }
    } else {
      assert.equal(input.focused, true);
      assert.equal(saveBtn.disabled, true, 'save disabled without changes');
      assert.equal(addBtn.disabled, false);
      assert.equal(listEl.children.length, 2);
      const row0 = listEl.children[0];
      const row1 = listEl.children[1];
      assert.equal(row0.children[0].textContent, `/data/users/${uid}/workspace`);
      assert.equal(row0.children[1].textContent, '默认');
      assert.equal(findByAttribute(row0, 'data-fncb-auth-remove'), null, 'default dir is not removable');
      assert.equal(row1.children[0].textContent, `/vol1/${uid}/docs`);
      const removeDocs = findByAttribute(row1, 'data-fncb-auth-remove');
      assert.equal(removeDocs.textContent, '移除');

      // Frontend validation
      addBtn.click();
      assert.equal(errorEl.textContent, '请输入目录路径。');
      input.value = 'vol1/x';
      addBtn.click();
      assert.equal(errorEl.textContent, '请输入以 / 开头的绝对路径。');
      input.value = '/vol1/../etc';
      addBtn.click();
      assert.equal(errorEl.textContent, '路径不能包含 ..');
      input.value = `/vol1/${uid}/docs/`;
      addBtn.click();
      assert.equal(errorEl.textContent, '该目录已在授权列表中。');
      assert.equal(authRequests.length, 1);

      // Add via SDK user gesture and refresh from GET
      input.value = `/vol1/${uid}/photos/`;
      fire(input, 'keydown', { key: 'Enter' });
      assert.equal(addBtn.disabled, true);
      assert.equal(addBtn.textContent, '授权中…');
      assert.equal(input.disabled, true);
      assert.equal(cancelBtn.disabled, true);
      assert.equal(saveBtn.disabled, true);
      await settle();
      assert.equal(trimCalls.find(call => call.type === 'construct').config.appName, 'codebuddy');
      assert.equal(trimCalls.filter(call => call.type === 'authorizeUserFile').length, 1);
      assert.equal(trimCalls.find(call => call.type === 'authorizeUserFile').path, `/vol1/${uid}/photos`);
      assert.equal(authRequests.length, 2);
      assert.equal(authRequests[1].method, 'GET');
      assert.equal(listEl.children.length, 3);
      assert.equal(listEl.children[2].children[0].textContent, `/vol1/${uid}/photos`);
      assert.ok(findByAttribute(listEl.children[2], 'data-fncb-auth-remove'));
      assert.equal(input.value, '');
      assert.equal(errorEl.textContent, '');
      assert.equal(addBtn.textContent, '添加');
      assert.equal(addBtn.disabled, false);
      assert.equal(input.disabled, false);
      assert.equal(cancelBtn.disabled, false);
      assert.equal(saveBtn.disabled, true);
      assert.equal(input.focused, true);

      // SDK cancel / failure responses
      const originalSdkAuthorize = sdkAuthorize;
      sdkAuthorize = async () => ({ code: 1, msg: 'user cancel' });
      input.value = `/vol1/${uid}/denied`;
      addBtn.click();
      await settle();
      assert.equal(errorEl.textContent, '未完成系统授权。');
      assert.equal(listEl.children.length, 3);
      assert.equal(addBtn.disabled, false);
      assert.equal(addBtn.textContent, '添加');
      assert.equal(input.value, `/vol1/${uid}/denied`);
      sdkAuthorize = async () => ({ code: 1, msg: 'backend down' });
      input.value = `/vol1/${uid}/failed`;
      addBtn.click();
      await settle();
      assert.equal(errorEl.textContent, '授权失败，请稍后重试。');
      sdkAuthorize = async () => ({ code: 1, msg: '' });
      input.value = `/vol1/${uid}/false`;
      addBtn.click();
      await settle();
      assert.equal(errorEl.textContent, '未完成系统授权。');
      sdkAuthorize = originalSdkAuthorize;

      // Remove + cancel discards pending changes
      let removeButton = findByAttribute(listEl.children[1], 'data-fncb-auth-remove');
      removeButton.click();
      assert.equal(listEl.children.length, 2);
      assert.equal(listEl.children[1].children[0].textContent, `/vol1/${uid}/photos`);
      assert.equal(saveBtn.disabled, false, 'save enabled after removal');
      assert.equal(errorEl.textContent, '');
      cancelBtn.click();
      assert.equal(authDialog.style.display, 'none');
      assert.equal(authDialog.getAttribute('aria-hidden'), 'true');
      assert.equal(cancelBtn.disabled, false);
      assert.equal(trigger.focused, true);

      // Reopen restores saved list
      await openAuth();
      assert.equal(authRequests.length, 3);
      assert.equal(listEl.children.length, 3);
      assert.equal(listEl.children[0].children[0].textContent, `/data/users/${uid}/workspace`);
      assert.equal(listEl.children[1].children[0].textContent, `/vol1/${uid}/docs`);
      assert.equal(listEl.children[2].children[0].textContent, `/vol1/${uid}/photos`);
      assert.equal(saveBtn.disabled, true);

      // Remove + save
      removeButton = findByAttribute(listEl.children[1], 'data-fncb-auth-remove');
      removeButton.click();
      assert.equal(listEl.children.length, 2);
      assert.equal(saveBtn.disabled, false);
      saveBtn.click();
      assert.equal(saveBtn.disabled, true);
      assert.equal(saveBtn.textContent, '保存中…');
      assert.equal(cancelBtn.disabled, true);
      assert.equal(addBtn.disabled, true);
      assert.equal(input.disabled, true);
      dispatch(docTarget, 'keydown', { key: 'Escape' });
      assert.equal(authDialog.style.display, 'flex', 'Esc ignored while saving');
      fire(authDialog, 'click', { target: authDialog });
      assert.equal(authDialog.style.display, 'flex', 'overlay ignored while saving');
      await settle();
      const putRequest = authRequests.find(request => request.method === 'PUT');
      assert.ok(putRequest, 'save sends PUT');
      assert.deepEqual(putRequest.body, { dirs: [`/vol1/${uid}/photos`] });
      assert.equal(putRequest.user, uid);
      assert.equal(putRequest.cache, 'no-store');
      if (options.authPutError) {
        assert.equal(errorEl.textContent, options.authPutError);
        assert.equal(authDialog.style.display, 'flex');
        assert.equal(saveBtn.textContent, '保存授权');
        assert.equal(saveBtn.disabled, false, 'still dirty after save failure');
        assert.equal(cancelBtn.disabled, false);
        assert.equal(addBtn.disabled, false);
        assert.equal(input.disabled, false);
        assert.equal(authDirs.some(dir => dir.path === `/vol1/${uid}/docs`), true, 'backend state unchanged');
        cancelBtn.click();
        assert.equal(authDialog.style.display, 'none');
        await openAuth();
        assert.equal(listEl.children.length, 3, 'failed save did not alter saved state');
        assert.equal(listEl.children[1].children[0].textContent, `/vol1/${uid}/docs`);
        cancelBtn.click();
      } else {
        assert.equal(authDialog.style.display, 'none');
        assert.equal(authDialog.getAttribute('aria-hidden'), 'true');
        assert.equal(authDirs.some(dir => dir.path === `/vol1/${uid}/docs`), false);
        assert.equal(authDirs.some(dir => dir.path === `/vol1/${uid}/photos`), true);
        const toast = findByAttributeValue(body, 'role', 'status');
        assert.ok(toast, 'toast element exists');
        assert.equal(toast.textContent, '文件授权已保存');
        assert.equal(toast.style.display, 'block');
        await openAuth();
        assert.equal(listEl.children.length, 2);
        assert.equal(listEl.children[0].children[0].textContent, `/data/users/${uid}/workspace`);
        assert.equal(listEl.children[1].children[0].textContent, `/vol1/${uid}/photos`);
        assert.equal(saveBtn.disabled, true);
        dispatch(docTarget, 'keydown', { key: 'Escape' });
        assert.equal(authDialog.style.display, 'none');
        assert.equal(trigger.focused, true);
      }
    }
  }
  // A business 403 (no gateway marker) must surface as a normal error, not a full teardown.
  {
    const business = await context.fetch(prefix + '/api/v1/fs/list');
    assert.equal(business.status, 403);
    assert.equal((await business.json()).error, 'Forbidden: directory not authorized');
    assert.equal(notice, undefined, 'business 403 must not replace the page');
    assert.equal(context.cleanedURL, undefined, 'business 403 must not clear the URL');
    // The page is still alive: a subsequent successful request works normally.
    assert.equal(await (await context.fetch(prefix + '/api/v1/jobs')).text(), 'ok');
  }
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
      fs.writeFileSync(path.join(assets, 'browser-test.js'), 'getSymbolTotalCodewords();getBestVersionForData();export default Q();');
      const auth = 'h=(0,m.Cv)();w.password&&(h.Authorization=`Bearer ${w.password}`);';
      for (const name of ['codebuddy-headless.js', 'codebuddy-lite-wb.mjs', 'codebuddy.js']) fs.writeFileSync(path.join(tmp, 'dist', name), '"User-Agent":"CodeBuddy-BrowserPreview/1.0";' + auth.repeat(5));
      fs.writeFileSync(path.join(tmp, 'dist/web-ui/index.html'), '<script type="module" crossorigin src="/assets/index-test.js"></script><link rel="modulepreload" href="/assets/x.js">');
    };
    prepare();
    let result = spawnSync(process.execPath, [path.join(__dirname, 'patch-webui.js'), tmp], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const html = fs.readFileSync(path.join(tmp, 'dist/web-ui/index.html'), 'utf8');
    assert.equal(html, '<script src="/__fnos/user-bootstrap.js" data-entry="/assets/index-test.js" data-qr="/assets/browser-test.js"></script>');
    prepare(); fs.rmSync(path.join(assets, 'browser-test.js'));
    result = spawnSync(process.execPath, [path.join(__dirname, 'patch-webui.js'), tmp], { encoding: 'utf8' });
    assert.notEqual(result.status, 0); assert.match(result.stderr, /Expected exactly one upstream QR encoder asset/);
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
  await browser('1002', stores, { mobile: true });
  await browser('1003', [new Storage(), new Storage()], { menuFlow: true });
  await browser('1004', [new Storage(), new Storage()], { menuFlow: true, hostBridge: true });
  await browser('1005', [new Storage(), new Storage()], { menuFlow: true, exitFail: true });
  await browser('1006', [new Storage(), new Storage()], { authFlow: 'main' });
  await browser('1007', [new Storage(), new Storage()], { authFlow: 'main', authPutError: '移除授权失败，请稍后重试。' });
  await browser('1008', [new Storage(), new Storage()], { authFlow: 'unsupported', authUnsupported: true });
  await browser('1009', [new Storage(), new Storage()], { authFlow: 'standalone', standaloneAuth: true });
  await browser('1010', [new Storage(), new Storage()], { authFlow: 'standaloneCancel', standaloneAuth: true });
  assert.equal(stores[0].getItem('fncb:preference:1000:codebuddy-locale'), 'en');
  buildPatch();
  const audit = process.argv.indexOf('--audit');
  if (audit !== -1) auditUpstream(process.argv[audit + 1]);
  console.log('PASS browser: identity-before-import gate, two-UID preference separation, memory-only secrets/sessions/paths, fetch/XHR/WS expected UID, focus switch closes SSE/WS, SW/cache cleanup, injected menu/auth/exit UI, and IndexedDB build guard');
})().catch(error => { console.error(error); process.exitCode = 1; });
