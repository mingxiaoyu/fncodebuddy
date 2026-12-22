'use strict';
// 代理集成测试：用真实 codebuddy 安装目录起 proxy.js，验证鉴权/注入/同源/SSE。
// 用法：node scripts/test-proxy.js <codebuddy 的 bin/codebuddy 路径>
const { spawn, execSync } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const bin = process.argv[2];
if (!bin) { console.error('usage: node scripts/test-proxy.js <path/to/bin/codebuddy>'); process.exit(2); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fncb-'));
const win = process.platform === 'win32';
const sock = win ? `\\\\.\\pipe\\fncb-test-${process.pid}` : path.join(tmp, 'app.sock');
const port = 18800 + Math.floor(Math.random() * 100);
const logFile = path.join(tmp, 'proxy.log');
const ws = path.join(tmp, 'ws');
fs.mkdirSync(ws);

const proc = spawn(process.execPath, [path.join(__dirname, '..', 'app', 'gateway', 'proxy.js')], {
  cwd: ws,
  env: {
    ...process.env,
    HOME: tmp, USERPROFILE: tmp,
    GW_SOCK: sock, CB_PORT: String(port), CB_BIN: bin,
    GW_PW_FILE: path.join(tmp, 'gateway.pw'), CB_LOG: logFile,
    CB_STOP_GRACE_MS: '5000',
  },
  stdio: 'ignore',
});

let failed = 0;
function check(name, ok, extra = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
  if (!ok) failed += 1;
}

function req(pathname, headers = {}, opts = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ socketPath: sock, path: pathname, method: opts.method || 'GET', headers: { host: 'nas.local:5666', ...headers } }, (res) => {
      if (opts.stream) return resolve({ res, r });
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    r.on('error', reject);
    r.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const admin = { 'x-trim-isadmin': 'true', 'x-trim-userid': '1000', 'x-trim-username': 'admin' };
const apiHdr = { ...admin, 'x-codebuddy-request': '1' };

function cleanup() {
  try {
    if (win) execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: 'ignore' });
    else { proc.kill('SIGTERM'); }
  } catch { /* ignore */ }
}

(async () => {
  let ready = false;
  for (let i = 0; i < 90; i++) {
    try {
      const h = await req('/__fnos/health');
      if (h.status === 200) { ready = true; break; }
    } catch { /* not listening yet */ }
    await sleep(1000);
  }
  check('proxy 启动且上游就绪 (/__fnos/health 200)', ready);
  if (!ready) {
    console.log(fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(-2000) : '(no log)');
    cleanup(); process.exit(1);
  }

  let r = await req('/app/codebuddy/');
  check('无管理员头 -> 403', r.status === 403, `got ${r.status}`);

  r = await req('/app/codebuddy/', { ...admin, 'x-trim-isadmin': 'false' });
  check('非管理员 -> 403', r.status === 403, `got ${r.status}`);

  r = await req('/app/codebuddy/', admin);
  check('管理员加载首页 -> 200 text/html', r.status === 200 && /html/.test(r.headers['content-type'] || ''), `got ${r.status}`);
  check('响应无 X-Frame-Options', !('x-frame-options' in r.headers));

  const assetMatch = r.body.match(/(?:src|href)="([^"]*\/assets\/[^"]+\.js)"/);
  check('首页资源路径带网关前缀', !!assetMatch && assetMatch[1].startsWith('/app/codebuddy/assets/'), assetMatch ? assetMatch[1] : '未找到资源');
  if (assetMatch) {
    const assetPath = assetMatch[1];
    r = await req(assetPath, admin);
    check('管理员加载静态资源 -> 200', r.status === 200 && /javascript/.test(r.headers['content-type'] || ''), `got ${r.status} ${assetPath}`);
    r = await req(assetPath, { ...admin, origin: 'http://nas.local:5666' });
    check('网关 Host 不带端口 + 带端口 Origin -> 静态资源 200', r.status === 200, `got ${r.status} ${assetPath}`);
    r = await req(assetPath);
    check('无管理员头加载静态资源 -> 403', r.status === 403, `got ${r.status}`);
  }

  r = await req('/app/codebuddy/api/v1/jobs', apiHdr);
  check('API 经代理注入 Bearer -> 200', r.status === 200, `got ${r.status} ${r.body.slice(0, 60)}`);

  r = await req('/app/codebuddy/api/v1/jobs', { ...apiHdr, authorization: 'Bearer wrong' });
  check('客户端伪造的 Authorization 被覆盖 -> 200', r.status === 200, `got ${r.status}`);

  r = await req('/app/codebuddy/api/v1/jobs', { ...apiHdr, origin: 'https://evil.example' });
  check('跨站 Origin -> 403', r.status === 403, `got ${r.status}`);

  r = await req('/app/codebuddy/api/v1/jobs', { ...apiHdr, origin: 'http://nas.local:5666' });
  check('同源 Origin -> 200', r.status === 200, `got ${r.status}`);

  // fnOS 网关切掉 Host 端口（同源页面仍带 Origin 端口）
  r = await req('/app/codebuddy/api/v1/jobs', { ...apiHdr, host: 'nas.local', origin: 'http://nas.local:5666' });
  check('网关 Host 无端口 + 同主机 Origin -> 200', r.status === 200, `got ${r.status}`);

  r = await req('/app/codebuddy/api/v1/jobs', { ...apiHdr, host: 'nas.local:5666', origin: 'http://nas.local:9999' });
  check('同主机不同端口 Origin -> 403', r.status === 403, `got ${r.status}`);

  r = await req('/app/codebuddy/api/v1/jobs', { ...apiHdr, host: 'nas.local', origin: 'http://evil.example' });
  check('不同主机 Origin（网关 Host 无端口）-> 403', r.status === 403, `got ${r.status}`);

  // FN Connect 外网访问：网关把 Host 改成 localhost，Origin 仍是 https://<fnid>.fnos.net
  const fnc = { ...apiHdr, host: 'localhost', origin: 'https://demo.fnos.net', 'sec-fetch-site': 'same-origin' };
  r = await req('/app/codebuddy/api/v1/jobs', fnc);
  check('FN Connect Host=localhost + 同源 Origin + Sec-Fetch-Site=same-origin -> 200', r.status === 200, `got ${r.status}`);
  r = await req('/app/codebuddy/api/v1/jobs', { ...fnc, 'sec-fetch-site': 'cross-site' });
  check('FN Connect 跨站 Sec-Fetch-Site -> 403', r.status === 403, `got ${r.status}`);
  const { 'sec-fetch-site': _omit, ...fncNoFetch } = fnc;
  r = await req('/app/codebuddy/api/v1/jobs', fncNoFetch);
  check('FN Connect Host=localhost 且无 Sec-Fetch-Site -> 403', r.status === 403, `got ${r.status}`);
  if (assetMatch) {
    r = await req(assetMatch[1], { ...admin, host: 'localhost', origin: 'https://demo.fnos.net', 'sec-fetch-site': 'same-origin' });
    check('FN Connect 加载静态资源 -> 200', r.status === 200, `got ${r.status} ${assetMatch[1]}`);
  }

  // SSE：先收到首块数据，且连接保持打开（不被缓冲、不被代理超时关闭）
  const { res, r: sreq } = await req('/app/codebuddy/api/v1/jobs/events', { ...apiHdr, accept: 'text/event-stream' }, { stream: true });
  let first = '';
  const gotFirst = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 8000);
    res.once('data', (c) => { first = c.toString(); clearTimeout(t); resolve(true); });
  });
  check('SSE 首块即时到达', res.statusCode === 200 && gotFirst, `status ${res.statusCode} first=${JSON.stringify(first.slice(0, 50))}`);
  let closed = false;
  res.on('close', () => { closed = true; });
  await sleep(4000);
  check('SSE 连接保持打开', !closed);
  sreq.destroy();

  console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
  cleanup();
  await sleep(500);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); cleanup(); process.exit(1); });
