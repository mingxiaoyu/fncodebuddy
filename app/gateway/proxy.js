#!/usr/bin/env node
'use strict';

const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const cfg = {
  prefix: process.env.CB_BASE_PATH || '/app/codebuddy',
  allowedOrigins: new Set((process.env.CB_ALLOWED_ORIGINS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)),
};
const bootstrap = fs.readFileSync(path.join(__dirname, 'user-bootstrap.js'));
const pending = new Map();
const sockets = new Set();
// Single-use WebSocket tokens minted by the token endpoint. The fnOS gateway (and
// the App's embedded WebView proxy) rewrites Host/Origin on WebSocket upgrades, so
// same-origin cannot be proven from those headers; a token obtained over an already
// authenticated, same-origin HTTP request proves the caller owns the session instead.
// Tokens are short-lived, single-use, bound to the requesting UID, and kept in memory.
const WS_TOKEN_TTL_MS = 5 * 60 * 1000;
const WS_TOKEN_MAX = 512;
const wsTokens = new Map(); // token -> { uid, expires }
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
let sequence = 0;
let listener;
let stopping = false;

function unavailable() { return { ok: false, status: 503, error: 'CodeBuddy temporarily unavailable' }; }
function ipc(op, uid) {
  return new Promise(resolve => {
    if (stopping || !process.connected || !process.send) return resolve(unavailable());
    const id = `proxy-${++sequence}`;
    const timer = setTimeout(() => { pending.delete(id); resolve(unavailable()); }, 120000);
    pending.set(id, { resolve, timer });
    process.send({ id, op, ...(uid ? { uid } : {}) }, error => {
      if (error && pending.has(id)) {
        clearTimeout(timer); pending.delete(id); resolve(unavailable());
      }
    });
  });
}
process.on('message', (message, socket) => {
  if (!message || !pending.has(message.id)) { if (socket) socket.destroy(); return; }
  const entry = pending.get(message.id);
  clearTimeout(entry.timer); pending.delete(message.id);
  if (!message.ok && socket) socket.destroy();
  entry.resolve({ ...message, ...(message.ok && socket ? { socket } : {}) });
});
process.on('disconnect', () => {
  for (const entry of pending.values()) { clearTimeout(entry.timer); entry.resolve(unavailable()); }
  pending.clear();
  shutdown();
});

function rawValues(req, name) {
  const values = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i].toLowerCase() === name) values.push(req.rawHeaders[i + 1]);
  }
  return values;
}
function trustedUid(req) {
  const values = rawValues(req, 'x-trim-userid');
  return values.length === 1 && /^[1-9][0-9]*$/.test(values[0]) ? values[0] : null;
}
function requestPath(req) {
  // Do not normalize dot segments into a route authorized under another prefix.
  if (!req.url.startsWith('/') || req.url.startsWith('//') || /[\\\r\n]/.test(req.url)) return null;
  const pathname = req.url.split('?')[0];
  if (pathname !== cfg.prefix && !pathname.startsWith(`${cfg.prefix}/`)) return null;
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  if (decoded.includes('\\') || decoded.split('/').some(part => part === '.' || part === '..')) return null;
  return pathname;
}
function expectedMatches(req, uid) {
  const headers = rawValues(req, 'x-codebuddy-user');
  if (headers.length > 1 || (headers.length === 1 && headers[0] !== uid)) return false;
  const values = new URL(req.url, 'http://localhost').searchParams.getAll('__fnos_uid');
  if (values.length > 1 || (values.length === 1 && values[0] !== uid)) return false;
  return true;
}
async function ensure(uid, connect = false) {
  const result = await ipc(connect ? 'connect' : 'ensure', uid);
  if (!result.ok) return { ok: false, status: result.status === 403 ? 403 : 503, error: result.status === 403 ? 'User access denied' : 'CodeBuddy temporarily unavailable' };
  const instance = result.instance;
  if (!instance || !Number.isInteger(instance.port) || instance.port < 1 || instance.port > 65535
      || typeof instance.password !== 'string' || !instance.password || /[\r\n]/.test(instance.password)
      || result.user?.uid !== uid || typeof result.user.username !== 'string'
      || (connect && (!(result.socket instanceof net.Socket) || result.socket.destroyed))) {
    if (result.socket) result.socket.destroy();
    return unavailable();
  }
  if (connect) { track(result.socket); result.socket.on('error', () => {}); }
  return result;
}

function issueWsToken(uid) {
  const now = Date.now();
  for (const [token, entry] of wsTokens) if (entry.expires <= now) wsTokens.delete(token);
  if (wsTokens.size >= WS_TOKEN_MAX) {
    let oldest = null;
    for (const [token, entry] of wsTokens) if (!oldest || entry.expires < oldest.entry.expires) oldest = { token, entry };
    wsTokens.delete(oldest.token);
  }
  const token = crypto.randomBytes(32).toString('hex');
  wsTokens.set(token, { uid, expires: now + WS_TOKEN_TTL_MS });
  return token;
}
function consumeWsToken(token) {
  const entry = wsTokens.get(token);
  if (!entry) return null;
  wsTokens.delete(token);
  return entry.expires > Date.now() ? entry.uid : null;
}
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  let o;
  try { o = new URL(origin); } catch { return false; }
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (site === 'cross-site' || site === 'same-site') return false;
  if (site === 'same-origin') return true;
  try {
      const h = new URL(`http://${req.headers.host || ''}`);
      if (h.hostname.toLowerCase() !== o.hostname.toLowerCase()) {
        return cfg.allowedOrigins.has(o.origin.toLowerCase());
      }
    if (!h.port) return true;
    return (o.port || (o.protocol === 'https:' ? '443' : '80')) === h.port;
  } catch { return false; }
}
function upstreamHeaders(req, upgrade, instance) {
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    const k = key.toLowerCase();
    if (k.startsWith('x-trim-') || k === 'authorization' || k === 'cookie' || k === 'x-codebuddy-user') continue;
    if (!upgrade && HOP.has(k)) continue;
    headers[key] = value;
  }
  headers.host = `127.0.0.1:${instance.port}`;
  if (headers.origin) headers.origin = `http://127.0.0.1:${instance.port}`;
  headers.authorization = `Bearer ${instance.password}`;
  return headers;
}
function stripFrameBlockers(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers)) {
    const k = key.toLowerCase();
    if (k === 'x-frame-options' || k === 'set-cookie') continue;
    if (k === 'content-security-policy' && typeof value === 'string') {
      const cleaned = value.split(';').map(s => s.trim()).filter(s => s && !/^frame-ancestors\b/i.test(s)).join('; ');
      if (cleaned) out[key] = cleaned;
      continue;
    }
    out[key] = value;
  }
  out['cache-control'] = 'no-store';
  return out;
}
function deny(res, code, message) {
  if (res.headersSent) return res.destroy();
  res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(message);
}
function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}
const server = http.createServer((req, res) => {
  handle(req, res).catch(() => deny(res, 503, 'CodeBuddy temporarily unavailable'));
});
async function handle(req, res) {
  if (req.url === '/__fnos/health' || req.url === `${cfg.prefix}/__fnos/health`) {
    const status = await ipc('status');
    const ready = status.ok === true && status.ready === true;
    return json(res, ready ? 200 : 503, { ready });
  }
  const pathname = requestPath(req);
  if (!pathname) return deny(res, 404, 'Not found');
  const uid = trustedUid(req);
  if (!uid) return deny(res, 403, 'Valid gateway identity required');
  if (!sameOrigin(req)) return deny(res, 403, 'cross-origin request rejected');
  if (!expectedMatches(req, uid)) return deny(res, 409, 'User changed; refresh this page');
  if (pathname === `${cfg.prefix}/__fnos/ws-token`) {
    return json(res, 200, { token: issueWsToken(uid) });
  }
  if (pathname === `${cfg.prefix}/__fnos/stop-user`) {
    if (req.method !== 'POST') return deny(res, 405, 'Method not allowed');
    if (rawValues(req, 'x-codebuddy-user').length !== 1) return deny(res, 409, 'Refresh this page to confirm identity');
    const result = await ipc('stop-user', uid);
    if (!result.ok) return deny(res, result.status === 403 ? 403 : 503, result.status === 403 ? 'User access denied' : 'CodeBuddy temporarily unavailable');
    return json(res, 200, { stopped: true });
  }
  const businessPath = decodeURIComponent(pathname).replace(/\/{2,}/g, '/');
  const query = new URL(req.url, 'http://localhost').searchParams;
  const eventStream = req.method === 'GET' && /(?:^|,)\s*text\/event-stream(?:\s*;|\s*,|\s*$)/i.test(req.headers.accept || '')
    && query.getAll('__fnos_uid').length === 1;
  if ((businessPath === `${cfg.prefix}/api` || businessPath.startsWith(`${cfg.prefix}/api/`))
      && rawValues(req, 'x-codebuddy-user').length !== 1 && !eventStream) return deny(res, 409, 'Refresh this page to confirm identity');
  if (pathname === `${cfg.prefix}/__fnos/user-bootstrap.js`) {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(bootstrap);
  }
  if (pathname === `${cfg.prefix}/sw.js` || pathname === `${cfg.prefix}/notification-sw.js`) {
    // Existing registrations must receive an update instead of retaining their cached HTML forever.
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'service-worker-allowed': `${cfg.prefix}/` });
    return res.end(`self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',event=>event.waitUntil((async()=>{const scope=new URL(self.registration.scope);for(const name of await caches.keys()){const cache=await caches.open(name);for(const request of await cache.keys()){const url=new URL(request.url);if(url.origin===scope.origin&&url.pathname.startsWith(scope.pathname))await cache.delete(request);}}await self.registration.unregister();for(const client of await self.clients.matchAll({type:'window'})){if(client.url.startsWith(scope.href))await client.navigate(client.url);}})()));`);
  }
  const currentUser = pathname === `${cfg.prefix}/__fnos/user`;
  const result = await ensure(uid, !currentUser);
  if (res.destroyed) { if (result.socket) result.socket.destroy(); return; }
  if (!result.ok) return deny(res, result.status, result.error);
  if (currentUser) return json(res, 200, { uid, username: result.user.username });
  const connectionAgent = new http.Agent({ keepAlive: false });
  connectionAgent.createConnection = () => result.socket;
  const up = http.request({ host: '127.0.0.1', port: result.instance.port, method: req.method,
    path: upstreamHttpPath(req.url), headers: upstreamHeaders(req, false, result.instance), agent: connectionAgent }, ur => {
    res.writeHead(ur.statusCode, stripFrameBlockers(ur.headers));
    ur.pipe(res); ur.on('error', () => res.destroy());
  });
  up.on('error', () => deny(res, 502, 'Upstream unavailable'));
  res.on('close', () => { up.destroy(); connectionAgent.destroy(); result.socket.destroy(); });
  req.pipe(up);
}
function upstreamHttpPath(url) {
  const parsed = new URL(url, 'http://localhost');
  parsed.searchParams.delete('__fnos_uid');
  return parsed.pathname + parsed.search;
}
function upstreamUpgradePath(url) {
  const parsed = new URL(url, 'http://localhost');
  parsed.searchParams.delete('__fnos_uid');
  parsed.searchParams.delete('__fnos_ws_token');
  const pathname = parsed.pathname.slice(cfg.prefix.length) || '/';
  return pathname + parsed.search;
}
server.on('upgrade', (req, socket, head) => {
  upgrade(req, socket, head).catch(() => socket.destroy());
});
async function upgrade(req, socket, head) {
  const reject = code => socket.end(`HTTP/1.1 ${code} ${code === 409 ? 'Conflict' : code === 503 ? 'Service Unavailable' : code === 404 ? 'Not Found' : 'Forbidden'}\r\nConnection: close\r\nContent-Length: 0\r\nCache-Control: no-store\r\n\r\n`);
  if (!requestPath(req)) return reject(404);
  const uid = trustedUid(req);
  if (!uid) return reject(403);
  // WebSocket upgrades are authenticated solely by a single-use token minted over an
  // already authenticated same-origin HTTP request; the gateway rewrites Host/Origin,
  // so Origin/Host comparison cannot prove same-origin here (fail-closed).
  const params = new URL(req.url, 'http://localhost').searchParams;
  if (params.getAll('__fnos_uid').length !== 1 || params.get('__fnos_uid') !== uid) return reject(409);
  if (consumeWsToken(params.get('__fnos_ws_token')) !== uid) return reject(403);
  const result = await ensure(uid, true);
  if (socket.destroyed) { if (result.socket) result.socket.destroy(); return; }
  if (!result.ok) return reject(result.status);
  const up = result.socket;
  const headers = upstreamHeaders(req, true, result.instance);
  let raw = `${req.method} ${upstreamUpgradePath(req.url)} HTTP/1.1\r\n`;
  for (const [key, value] of Object.entries(headers)) raw += `${key}: ${Array.isArray(value) ? value.join(', ') : value}\r\n`;
  up.write(`${raw}\r\n`);
  if (head?.length) up.write(head);
  up.pipe(socket); socket.pipe(up);
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
  socket.on('close', () => up.destroy());
  up.on('close', () => socket.destroy());
}
function track(socket) {
  socket.on('error', () => socket.destroy());
  sockets.add(socket);
  socket.once('close', () => sockets.delete(socket));
}
server.requestTimeout = 0;
server.headersTimeout = 0;
server.keepAliveTimeout = 65000;
server.timeout = 0;
server.on('connection', socket => { track(socket); socket.setKeepAlive(true, 30000); });
function attach(boundListener) {
  if (listener) throw new Error('Proxy listener already attached');
  listener = boundListener;
  listener.on('connection', socket => { server.emit('connection', socket); socket.resume(); });
  return server;
}
function shutdown() {
  if (stopping) return;
  stopping = true;
  if (listener) listener.close();
  for (const socket of sockets) socket.destroy();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
module.exports = { attach };
