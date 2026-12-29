#!/usr/bin/env node
'use strict';
// fnOS 统一网关（Unix Socket）<-> codebuddy --serve（回环 TCP）的薄代理，兼任子进程 supervisor。
// 零依赖。所有配置来自环境变量，见下方 cfg。

const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const cfg = {
  sock: need('GW_SOCK'),
  port: Number(need('CB_PORT')),
  bin: need('CB_BIN'),
  pwFile: need('GW_PW_FILE'),
  prefix: process.env.CB_BASE_PATH || '/app/codebuddy',
  perm: process.env.CB_PERM || 'acceptEdits',
  retentionDays: Number(process.env.CB_RETENTION_DAYS || 90),
  addDirs: (process.env.CB_ADD_DIRS || '').split(':').filter(Boolean),
  logFile: process.env.CB_LOG || '',
  crashFile: process.env.CB_CRASH_LOG || '',
  stopGraceMs: Number(process.env.CB_STOP_GRACE_MS || 20000),
  nodeBin: process.env.CB_NODE_BIN || '',
  nodeShimDir: process.env.CB_NODE_SHIM_DIR || '',
  // 测试用：不拉起子进程，只代理到已存在的上游
  noSpawn: process.env.CB_NO_SPAWN === '1',
  // 额外允许的浏览器 Origin（正常不需要；用于自定义域名反代且网关把 Host 改成 localhost 的场景）
  allowedOrigins: new Set(
    (process.env.CB_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  ),
};

function need(k) {
  const v = process.env[k];
  if (!v) {
    console.error(`missing env ${k}`);
    process.exit(2);
  }
  return v;
}

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  if (cfg.logFile) {
    try { fs.appendFileSync(cfg.logFile, line); } catch { /* ignore */ }
  } else {
    process.stderr.write(line);
  }
}

// ---------- 密码（只有本进程与子进程知道） ----------
function loadPassword() {
  try {
    const p = fs.readFileSync(cfg.pwFile, 'utf8').trim();
    if (/^[A-Za-z0-9._~+/=-]{32,256}$/.test(p)) return p;
  } catch { /* 不存在则生成 */ }
  const p = crypto.randomBytes(24).toString('hex');
  fs.mkdirSync(path.dirname(cfg.pwFile), { recursive: true });
  fs.writeFileSync(cfg.pwFile, p, { mode: 0o600 });
  return p;
}
const password = loadPassword();

// ---------- 子进程 supervisor ----------
let child = null;
let stopping = false;
let upstreamReady = false;
let failStreak = 0;
let backoffMs = 1000;

function childArgs() {
  const settings = {
    autoUpdates: false,
    // 沙箱会固定 PATH 为 /usr/bin:/bin:/usr/sbin:/sbin，内置 node 不在其中，导致 shell 里 `node: not found`。
    // 默认关闭（权限仍由 --permission-mode 控制）；需沙箱时设 CB_SANDBOX=1 并自行保证 node 在沙箱 PATH 内。
    sandbox: { enabled: process.env.CB_SANDBOX === '1' },
  };
  if (cfg.retentionDays > 0) settings.cleanupPeriodDays = cfg.retentionDays;
  const args = [
    cfg.bin,
    '--serve', '--host', '127.0.0.1', '--port', String(cfg.port),
    '--base-path', cfg.prefix,
    '--auth', 'password',
    '--agent', 'cli',
    '--permission-mode', cfg.perm,
    '--settings', JSON.stringify(settings),
  ];
  if (cfg.addDirs.length) args.push('--add-dir', ...cfg.addDirs);
  return args;
}

function childEnv() {
  const env = {
    ...process.env,
    CODEBUDDY_FORCE_HEADLESS_BUNDLE: '1',
    CODEBUDDY_SESSION_KIND: 'daemon',
    CODEBUDDY_GATEWAY_AUTH: 'password',
    CODEBUDDY_GATEWAY_PASSWORD: password,
    DISABLE_AUTOUPDATER: '1',
  };
  if (cfg.retentionDays <= 0) env.CODEBUDDY_SESSION_HISTORY_CLEANUP = '0';
  if (cfg.nodeBin) env.CODEBUDDY_NODE_BIN = cfg.nodeBin;
  // 不依赖 fnOS 全局 PATH：把内置 node 目录（及私有 shim）注入子进程，供 #!/usr/bin/env node、MCP/npx 使用
  const nodeDirs = [cfg.nodeShimDir, cfg.nodeBin ? path.dirname(cfg.nodeBin) : ''].filter(Boolean);
  if (nodeDirs.length) {
    env.PATH = `${nodeDirs.join(path.delimiter)}${path.delimiter}${env.PATH || ''}`;
    // CodeBuddy 执行 shell 命令时会先加载 shell snapshot（可能重置 PATH 为 rc 文件里的值），
    // 再按 CODEBUDDY_SHELL_PREPEND_PATH 在前面补 PATH。同时设置此项，避免 snapshot/rc 覆盖掉内置 node。
    const prevPrepend = (env.CODEBUDDY_SHELL_PREPEND_PATH || '').split(path.delimiter).filter(Boolean);
    env.CODEBUDDY_SHELL_PREPEND_PATH = [...new Set([...nodeDirs, ...prevPrepend])].join(path.delimiter);
  }
  for (const k of ['GW_SOCK', 'GW_PW_FILE']) delete env[k];
  return env;
}

function startChild() {
  if (cfg.noSpawn || stopping) return;
  const out = cfg.logFile ? fs.openSync(cfg.logFile, 'a') : 'inherit';
  const startedAt = Date.now();
  upstreamReady = false;
  child = spawn(process.execPath, childArgs(), {
    env: childEnv(),
    stdio: ['ignore', out, out],
  });
  log(`codebuddy started pid=${child.pid}`);
  child.on('error', (e) => log(`spawn error: ${e.message}`));
  child.on('exit', (code, sig) => {
    child = null;
    upstreamReady = false;
    if (stopping) return;
    const lived = Date.now() - startedAt;
    log(`codebuddy exited code=${code} signal=${sig} lived=${lived}ms`);
    if (lived > 60000) { failStreak = 0; backoffMs = 1000; } else failStreak += 1;
    if (failStreak >= 5) {
      const msg = `codebuddy crashed ${failStreak} times in a row, giving up`;
      log(msg);
      if (cfg.crashFile) try { fs.writeFileSync(cfg.crashFile, `${new Date().toISOString()} ${msg}\n`); } catch { /* ignore */ }
      shutdown(1);
      return;
    }
    const wait = backoffMs;
    backoffMs = Math.min(backoffMs * 2, 30000);
    log(`restart in ${wait}ms`);
    setTimeout(startChild, wait);
  });
}

function probeUpstream() {
  const req = http.get({ host: '127.0.0.1', port: cfg.port, path: `${cfg.prefix}/`, timeout: 3000 }, (res) => {
    upstreamReady = res.statusCode < 500;
    res.resume();
  });
  req.on('error', () => { upstreamReady = false; });
  req.on('timeout', () => req.destroy());
}
setInterval(probeUpstream, 2000).unref();

// ---------- 代理 ----------
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });

function isAdmin(req) {
  return req.headers['x-trim-isadmin'] === 'true';
}

// 浏览器带 Origin 时必须与请求的 Host 同源，防跨站请求借用 NAS 登录态（CSRF / 跨站 WebSocket）。
// 注意：fnOS 统一网关转发时会丢掉 Host 的端口（例如 Host=192.168.3.184，Origin=http://192.168.3.184:5666），
// 也会丢弃 Sec-Fetch-*；因此 Host 无端口时只按主机名比对（写接口另有 X-CodeBuddy-Request 自定义头防跨站）。
// 经 FN Connect（xxx.fnos.net）访问时，网关转发给应用的 Host 固定为 localhost，而浏览器 Origin 是外网域名。
// 经飞牛 App 内置 WebView/反代访问时，页面 Origin 是浏览器实际地址（如 https://<fnid>.app.5ddd.com:<port>），
// 而网关会把 Host 改写为局域网 IP 或 localhost；Host 与 Origin 天然不一致。
// 此时优先用浏览器不可伪造的 Sec-Fetch-Site 判断：same-origin 放行，cross-site / same-site 一律拒绝；
// 显式配置的 CB_ALLOWED_ORIGINS 也放行。
// 注意：Chrome 的 WebSocket 握手可能不发送 Sec-Fetch-*（只有 Origin），
// 因此 WS 升级额外放行 https 的 fnOS 官方域名（fnos.net / 5ddd.com）或 CB_ALLOWED_ORIGINS 配置的来源。
function isFnConnectOrigin(o) {
  if (o.protocol !== 'https:') return false;
  const h = o.hostname.toLowerCase();
  return h === 'fnos.net' || h.endsWith('.fnos.net')
    || h === '5ddd.com' || h.endsWith('.5ddd.com');
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  let o;
  try {
    o = new URL(origin);
  } catch {
    return false;
  }
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  // 浏览器明确声明跨站/同站不同源的请求一律拒绝，优先级高于 Host/Origin 比对。
  if (site === 'cross-site' || site === 'same-site') return false;
  // 浏览器声明同源时，Host 可能已被网关/反代改写成回环或局域网地址，不再比较 Host/端口。
  if (site === 'same-origin') return true;
  const rawHost = req.headers.host || '';
  try {
    const h = new URL(`http://${rawHost}`);
    const host = h.hostname.toLowerCase();
    if (host !== o.hostname.toLowerCase()) {
      // 网关/App 代理改写了 Host，但浏览器 Origin 是页面实际地址（飞牛 App 套壳、自定义域名反代等）。
      if (cfg.allowedOrigins.has(o.origin.toLowerCase())) return true;
      if (String(req.headers.upgrade || '').toLowerCase() === 'websocket') {
        return isFnConnectOrigin(o);
      }
      return false;
    }
    if (!h.port) return true;
    const originPort = o.port || (o.protocol === 'https:' ? '443' : '80');
    return originPort === h.port;
  } catch {
    return false;
  }
}

function upstreamHeaders(req, upgrade) {
  const h = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const lk = k.toLowerCase();
    if (lk.startsWith('x-trim-') || lk === 'authorization' || lk === 'cookie') continue;
    if (!upgrade && HOP.has(lk)) continue;
    h[k] = v;
  }
  h.host = `127.0.0.1:${cfg.port}`;
  if (h.origin) h.origin = `http://127.0.0.1:${cfg.port}`;
  h.authorization = `Bearer ${password}`;
  return h;
}

function stripFrameBlockers(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    if (lk === 'x-frame-options') continue;
    if (lk === 'content-security-policy' && typeof v === 'string') {
      const cleaned = v.split(';').map((s) => s.trim()).filter((s) => s && !/^frame-ancestors\b/i.test(s)).join('; ');
      if (cleaned) out[k] = cleaned;
      continue;
    }
    out[k] = v;
  }
  return out;
}

function deny(res, code, msg) {
  if (!res.headersSent) res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(msg);
}

const server = http.createServer((req, res) => {
  if (req.url === '/__fnos/health' || req.url === `${cfg.prefix}/__fnos/health`) {
    res.writeHead(upstreamReady ? 200 : 503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: upstreamReady }));
    return;
  }
  if (!isAdmin(req)) {
    log(`deny 403 non-admin method=${req.method} url=${req.url} isadmin=${req.headers['x-trim-isadmin'] || ''}`);
    return deny(res, 403, 'CodeBuddy 仅管理员可用');
  }
  if (!sameOrigin(req)) {
    log(`deny 403 origin method=${req.method} url=${req.url} host=${req.headers.host || ''} origin=${req.headers.origin || ''} sec-fetch-site=${req.headers['sec-fetch-site'] || ''}`);
    return deny(res, 403, 'cross-origin request rejected');
  }
  if (!upstreamReady && !child && !cfg.noSpawn) return deny(res, 503, 'CodeBuddy 正在重启，请稍后刷新');

  const up = http.request({
    host: '127.0.0.1', port: cfg.port, method: req.method, path: req.url,
    headers: upstreamHeaders(req, false), agent,
  }, (ur) => {
    res.writeHead(ur.statusCode, stripFrameBlockers(ur.headers));
    ur.pipe(res);
    ur.on('error', () => res.destroy());
  });
  up.on('error', (e) => deny(res, 502, `upstream error: ${e.code || e.message}`));
  res.on('close', () => up.destroy());
  req.pipe(up);
});

// CodeBuddy 的 PTY WebSocket 在 upgrade 阶段按 /api/v1/... 匹配，不会像 HTTP 路由那样处理 --base-path 前缀；
// 升级请求转发前去掉网关前缀（bus 等路径同时兼容带/不带前缀）。
function upstreamUpgradePath(url) {
  const p = cfg.prefix;
  if (!p) return url;
  if (url === p) return '/';
  if (!url.startsWith(`${p}/`) && !url.startsWith(`${p}?`)) return url;
  const rest = url.slice(p.length);
  return rest.startsWith('?') ? `/${rest}` : rest;
}

server.on('upgrade', (req, socket, head) => {
  const reject = (code, msg, reason) => {
    log(`deny ${code} upgrade reason=${reason} url=${req.url} host=${req.headers.host || ''} origin=${req.headers.origin || ''} sec-fetch-site=${req.headers['sec-fetch-site'] || ''} referer=${req.headers.referer || ''}`);
    socket.end(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };
  if (!isAdmin(req)) return reject(403, 'Forbidden', 'non-admin');
  if (!sameOrigin(req)) return reject(403, 'Forbidden', 'origin');
  const up = net.connect(cfg.port, '127.0.0.1');
  let tunneled = false;
  up.on('connect', () => {
    tunneled = true;
    const h = upstreamHeaders(req, true);
    let raw = `${req.method} ${upstreamUpgradePath(req.url)} HTTP/1.1\r\n`;
    for (const [k, v] of Object.entries(h)) raw += `${k}: ${Array.isArray(v) ? v.join(', ') : v}\r\n`;
    up.write(`${raw}\r\n`);
    if (head && head.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  up.on('error', () => {
    if (tunneled) socket.destroy();
    else reject(502, 'Bad Gateway');
  });
  socket.on('error', () => up.destroy());
  socket.on('close', () => up.destroy());
  up.on('close', () => socket.destroy());
});

// 长连接（SSE）不能被代理层超时切断
server.requestTimeout = 0;
server.headersTimeout = 0;
server.keepAliveTimeout = 65000;
server.timeout = 0;
server.on('connection', (s) => s.setKeepAlive(true, 30000));

function listen() {
  if (!cfg.sock.startsWith('\\\\')) {
    try { fs.unlinkSync(cfg.sock); } catch { /* ignore */ }
  }
  server.listen(cfg.sock, () => {
    if (!cfg.sock.startsWith('\\\\')) { try { fs.chmodSync(cfg.sock, 0o660); } catch { /* ignore */ } }
    log(`gateway proxy listening on ${cfg.sock} -> 127.0.0.1:${cfg.port}`);
    startChild();
  });
}

// ---------- 退出 ----------
// 退出流程：
// - 立即关闭 HTTP/WS 服务（停止接收新连接），但不等待 server.close() 回调：
//   SSE/WebSocket 长连接可能一直不断，等回调会卡住退出。
// - 先给 codebuddy 子进程发 SIGTERM 让其优雅落盘，超过 stopGraceMs 再 SIGKILL；
//   子进程退出后立即清理 socket 并退出。
// - forceTimer 是最终兜底：即使收尾迟迟未完成也强制退出，
//   避免被上层 `cmd/main stop` 超时 SIGKILL 后把子进程遗留成孤儿。
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  const sock = cfg.sock;
  const finish = () => {
    if (!sock.startsWith('\\\\')) { try { fs.unlinkSync(sock); } catch { /* ignore */ } }
    process.exit(code || 0);
  };
  // 关闭 HTTP/WS 服务（停止接收新连接）。即使长连接未断，也在下方 forceTimer 超时后强制退出，
  // 不再依赖 close() 的回调，避免被 SSE 长连接卡住。
  try { server.close(); } catch { /* ignore */ }
  // 兜底：无论子进程退出与否、server 是否关干净，最终都必须退出，避免残留 proxy。
  const forceTimer = setTimeout(finish, cfg.stopGraceMs + 2000);

  const stopChild = () => {
    if (!child) return;
    const t = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, cfg.stopGraceMs);
    child.once('exit', () => clearTimeout(t));
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
  };

  if (child) {
    // 等子进程优雅退出后再收尾；若超时(forceTimer)则强制退出。
    child.once('exit', () => { clearTimeout(forceTimer); finish(); });
    stopChild();
  } else {
    // 没有子进程，立即收尾。
    clearTimeout(forceTimer);
    finish();
  }
}
process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
process.on('uncaughtException', (e) => { log(`uncaught: ${e.stack || e}`); });

listen();
