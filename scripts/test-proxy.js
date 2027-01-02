'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');

if (process.env.FNCB_PROXY_FIXTURE === '1') {
  const listener = net.createServer({ pauseOnConnect: true });
  const server = require('../app/gateway/proxy.js').attach(listener);
  server.on('upgrade', (req, socket) => {
    if (req.headers['x-test-reset'] === '1') socket.emit('error', new Error('test connection reset while awaiting IPC'));
  });
  listener.listen(0, '127.0.0.1', () => process.send({ testPort: listener.address().port }));
} else {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
async function main() {
  const upstreams = [];
  const allSockets = new Set();
  let child;
  const operations = [];
  let noHandle = false;
  try {
    for (const uid of ['1000', '1001']) {
      const server = http.createServer((req, res) => {
        assert.equal(req.headers.authorization, `Bearer secret-${uid}`);
        assert.equal(req.headers.cookie, undefined);
        assert.equal(req.headers['x-trim-userid'], undefined);
        assert.equal(req.headers['x-codebuddy-user'], undefined);
        assert.equal(req.headers.host, `127.0.0.1:${server.address().port}`);
        if (req.headers.origin) assert.equal(req.headers.origin, `http://127.0.0.1:${server.address().port}`);
        res.setHeader('Set-Cookie', 'worker=secret; Path=/');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'");
        if (req.url.endsWith('/events')) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(`data: ${uid}\n\n`);
        } else if (req.url.endsWith('/denied')) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Forbidden: directory not authorized' }));
        } else res.end(JSON.stringify({ uid, url: req.url }));
      });
      server.on('connection', socket => { allSockets.add(socket); socket.on('error', () => {}); socket.on('close', () => allSockets.delete(socket)); });
      server.on('upgrade', (req, socket) => {
        assert.equal(req.headers.authorization, `Bearer secret-${uid}`);
        assert.equal(req.headers.cookie, undefined);
        assert.equal(req.url, '/api/v1/ws?keep=1');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Test-User: ${uid}\r\n\r\n`);
        socket.on('data', data => socket.write(data));
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      upstreams.push(server);
    }
    let attackerConnections = 0;
    const attacker = net.createServer(socket => { attackerConnections++; socket.destroy(); });
    attacker.listen(0, '127.0.0.1'); await once(attacker, 'listening'); upstreams.push(attacker);
    child = fork(__filename, [], { env: { ...process.env, FNCB_PROXY_FIXTURE: '1', CB_ALLOWED_ORIGINS: 'https://cb.example' }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    child.on('message', message => {
      if (!message.op) return;
      operations.push(message);
      if (message.op === 'status') return child.send({ id: message.id, ok: true, ready: true });
      if (message.op === 'stop-user') {
        if (!['1000', '1001'].includes(message.uid)) return child.send({ id: message.id, ok: false, status: message.uid === '9999' ? 403 : 503, error: 'private /home/user/password' });
        return child.send({ id: message.id, ok: true, stopped: true });
      }
      if (message.op === 'authorizations' || message.op === 'put-authorizations') {
        if (!['1000', '1001'].includes(message.uid)) {
          return child.send({
            id: message.id, ok: false,
            status: message.uid === '9999' ? 403 : 503,
            error: message.uid === '9999' ? 'User access denied' : '暂不支持文件授权',
          });
        }
        if (message.op === 'authorizations') {
          return child.send({
            id: message.id, ok: true,
            dirs: [
              { path: `/data/users/${message.uid}/workspace`, removable: false },
              { path: `/vol1/${message.uid}/docs`, removable: true },
            ],
          });
        }
        if (!Array.isArray(message.dirs)) return child.send({ id: message.id, ok: false, status: 400, error: '目录列表无效。' });
        if (message.dirs.includes('/vol1/' + message.uid + '/notes')) {
          return child.send({ id: message.id, ok: false, status: 503, error: '暂不支持文件授权' });
        }
        return child.send({
          id: message.id, ok: true,
          dirs: [
            { path: `/data/users/${message.uid}/workspace`, removable: false },
            ...message.dirs.filter(value => typeof value === 'string' && value.startsWith('/vol1/'))
              .map(value => ({ path: value, removable: true })),
          ],
        });
      }
      assert.ok(['ensure', 'connect'].includes(message.op));
      if (!['1000', '1001'].includes(message.uid)) return child.send({ id: message.id, ok: false, status: message.uid === '9999' ? 403 : 503, error: 'private /home/user/password' });
      const index = message.uid === '1000' ? 0 : 1;
      setTimeout(() => {
        const response = { id: message.id, ok: true, instance: { port: upstreams[index].address().port, password: `secret-${message.uid}`, generation: 1 }, user: { uid: message.uid, username: `user-${message.uid}` } };
        if (noHandle) { response.instance.port = attacker.address().port; return child.send(response); }
        if (message.op === 'ensure') return child.send(response);
        const socket = net.connect(upstreams[index].address().port, '127.0.0.1');
        socket.on('error', () => {});
        socket.once('connect', () => child.send(response, socket));
      }, 10);
    });
    const [{ testPort: port }] = await once(child, 'message');
    function request(url, headers = {}, stream = false, method = 'GET', body = null) {
      return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: Array.isArray(headers) ? headers : { host: 'nas.local:5666', ...headers } }, res => {
          if (stream) return resolve({ req, res });
          let responseBody = '';
          res.on('data', data => { responseBody += data; });
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: responseBody }));
        });
        req.on('error', reject);
        if (body !== null) req.write(body);
        req.end();
      });
    }
    const base = '/app/codebuddy';
    const user = uid => ({ 'x-trim-userid': uid, 'x-codebuddy-user': uid, 'x-trim-isadmin': 'false' });
    const health = await request('/__fnos/health');
    assert.deepEqual(JSON.parse(health.body), { ready: true });
    assert.equal(operations.filter(m => m.op === 'ensure').length, 0);
    for (const bad of [undefined, '0', '01', '-1', '1.0', '1e3', '1000,1001']) {
      assert.equal((await request(base + '/', bad === undefined ? {} : { 'x-trim-userid': bad })).status, 403);
    }
    // Gateway-produced 403/409 responses carry a non-forgeable marker header, so the
    // frontend can tell them apart from upstream business 403s.
    {
      const gateway403 = await request(base + '/', { 'x-trim-userid': '1000', origin: 'https://evil.example' });
      assert.equal(gateway403.status, 403);
      assert.equal(gateway403.headers['x-fncb-gateway-error'], '1', 'gateway 403 must be marked');
      const gateway409 = await request(base + '/api/v1/jobs', { 'x-trim-userid': '1000' });
      assert.equal(gateway409.status, 409);
      assert.equal(gateway409.headers['x-fncb-gateway-error'], '1', 'gateway 409 must be marked');
    }
    assert.equal((await request(base + '/', ['Host', 'nas.local', 'x-trim-userid', '1000', 'X-Trim-Userid', '1000'])).status, 403);
    for (const url of ['/api/v1/jobs', '/outside', base + '-other/', base + '/../outside', base + '/%2e%2e/outside']) assert.equal((await request(url, user('1000'))).status, 404);
    assert.equal((await request(base + '/api?uid=1001', user('1000'))).status, 200);
    for (const api of ['/api/v1/jobs', '/%61pi/v1/jobs', '//api/v1/jobs']) assert.equal((await request(base + api, { 'x-trim-userid': '1000' })).status, 409);
    const count = operations.length;
    assert.equal((await request(base + '/', { ...user('1000'), 'x-codebuddy-user': '1001' })).status, 409);
    assert.equal(operations.length, count);
    assert.equal((await request(base + '/', ['Host', 'nas.local', 'x-trim-userid', '1000', 'X-CodeBuddy-User', '1000', 'x-codebuddy-user', '1000'])).status, 409);
    const responses = await Promise.all(Array.from({ length: 12 }, (_, i) => request(base + '/api/v1/jobs', { ...user(i % 2 ? '1001' : '1000'), cookie: 'auth=bad', authorization: 'Bearer bad', origin: 'http://nas.local:5666' })));
    responses.forEach((r, i) => {
      assert.equal(r.status, 200); assert.equal(JSON.parse(r.body).uid, i % 2 ? '1001' : '1000');
      assert.equal(r.headers['cache-control'], 'no-store');
      assert.equal(r.headers['x-frame-options'], undefined);
      assert.equal(r.headers['set-cookie'], undefined);
      assert.equal(r.headers['content-security-policy'], "default-src 'self'");
    });
    // A business 403 from the upstream instance is passed through unchanged and must NOT
    // carry the gateway marker; the client must not treat it as an identity teardown.
    {
      const business403 = await request(base + '/api/v1/fs/denied', { ...user('1000'), 'x-fncb-gateway-error': '1' });
      assert.equal(business403.status, 403);
      assert.equal(JSON.parse(business403.body).error, 'Forbidden: directory not authorized');
      assert.equal(business403.headers['x-fncb-gateway-error'], undefined, 'upstream 403 must not be marked');
      assert.equal(business403.headers['content-type'], 'application/json');
    }
    noHandle = true;
    assert.equal((await request(base + '/api/v1/jobs', user('1000'))).status, 503);
    assert.equal(attackerConnections, 0);
    noHandle = false;
    const current = await request(base + '/__fnos/user', user('1001'));
    assert.deepEqual(JSON.parse(current.body), { uid: '1001', username: 'user-1001' });
    assert.equal(current.headers['cache-control'], 'no-store');
    const beforeStop = operations.length;
    for (const [uid, isAdmin] of [['1000', 'false'], ['1001', 'true']]) {
      const stopped = await request(base + '/__fnos/stop-user', { ...user(uid), 'x-trim-isadmin': isAdmin }, false, 'POST');
      assert.equal(stopped.status, 200);
      assert.deepEqual(JSON.parse(stopped.body), { stopped: true });
      assert.equal(stopped.headers['cache-control'], 'no-store');
    }
    const stopOps = operations.slice(beforeStop).filter(op => op.op === 'stop-user');
    assert.deepEqual(stopOps.map(op => op.uid), ['1000', '1001']);
    assert.equal(operations.slice(beforeStop).some(op => op.op === 'ensure'), false, 'stop-user must not start an instance');
    assert.equal((await request(base + '/__fnos/stop-user', user('1000'))).status, 405);
    assert.equal((await request(base + '/__fnos/stop-user', { 'x-trim-userid': '1000' }, false, 'POST')).status, 409);
    assert.equal((await request(base + '/__fnos/stop-user', { 'x-trim-userid': '1000', 'x-codebuddy-user': '1001' }, false, 'POST')).status, 409);
    assert.equal((await request(base + '/__fnos/stop-user', { ...user('1000'), origin: 'https://evil.example' }, false, 'POST')).status, 403);
    for (const [url, uid] of [['/__fnos/stop-user', '1000'], ['/__fnos/stop-user', '9999']]) {
      const status = await request(base + url, user(uid), false, 'POST');
      assert.equal(status.status, uid === '9999' ? 403 : 200);
    }
    const beforeAuth = operations.length;
    const authGet = await request(base + '/__fnos/authorizations', user('1000'));
    assert.equal(authGet.status, 200);
    assert.equal(authGet.headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(authGet.body), {
      dirs: [
        { path: '/data/users/1000/workspace', removable: false },
        { path: '/vol1/1000/docs', removable: true },
      ],
    });
    assert.equal((await request(base + '/__fnos/authorizations', { 'x-trim-userid': '1000' })).status, 409);
    assert.equal((await request(base + '/__fnos/authorizations', { ...user('1000'), 'x-codebuddy-user': '1001' })).status, 409);
    assert.equal((await request(base + '/__fnos/authorizations', user('1000'), false, 'POST')).status, 405);
    assert.equal((await request(base + '/__fnos/authorizations', user('1000'), false, 'PUT')).status, 400);
    assert.equal((await request(base + '/__fnos/authorizations', { ...user('1000'), 'content-type': 'text/plain' }, false, 'PUT', '{}')).status, 400);
    assert.equal((await request(base + '/__fnos/authorizations', { ...user('1000'), 'content-type': 'application/json' }, false, 'PUT', '{bad')).status, 400);
    const missingDirs = await request(base + '/__fnos/authorizations', { ...user('1000'), 'content-type': 'application/json' }, false, 'PUT', '{}');
    assert.equal(missingDirs.status, 400);
    assert.equal(JSON.parse(missingDirs.body).error, '目录列表无效。');
    const authPut = await request(base + '/__fnos/authorizations', { ...user('1000'), 'content-type': 'application/json' }, false, 'PUT', JSON.stringify({ dirs: ['/vol1/1000/photos'] }));
    assert.equal(authPut.status, 200);
    assert.equal(authPut.headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(authPut.body), {
      dirs: [
        { path: '/data/users/1000/workspace', removable: false },
        { path: '/vol1/1000/photos', removable: true },
      ],
    });
    const unsupportedPut = await request(base + '/__fnos/authorizations', { ...user('1000'), 'content-type': 'application/json' }, false, 'PUT', JSON.stringify({ dirs: ['/vol1/1000/notes'] }));
    assert.equal(unsupportedPut.status, 503);
    assert.deepEqual(JSON.parse(unsupportedPut.body), { error: '暂不支持文件授权' });
    const deniedAuth = await request(base + '/__fnos/authorizations', user('9999'));
    assert.equal(deniedAuth.status, 403);
    assert.deepEqual(JSON.parse(deniedAuth.body), { error: 'User access denied' });
    const unavailableAuth = await request(base + '/__fnos/authorizations', user('9998'));
    assert.equal(unavailableAuth.status, 503);
    assert.deepEqual(JSON.parse(unavailableAuth.body), { error: '暂不支持文件授权' });
    const authOps = operations.slice(beforeAuth);
    assert.deepEqual(authOps.filter(op => op.op === 'authorizations').map(op => op.uid), ['1000', '9999', '9998']);
    const putOps = authOps.filter(op => op.op === 'put-authorizations');
    assert.deepEqual(putOps.map(op => op.uid), ['1000', '1000', '1000']);
    assert.equal(putOps[0].dirs, undefined);
    assert.deepEqual(putOps[1].dirs, ['/vol1/1000/photos']);
    assert.deepEqual(putOps[2].dirs, ['/vol1/1000/notes']);
    assert.equal(authOps.some(op => op.op === 'ensure'), false, 'authorization routes must not start an instance');
    for (const route of ['/__fnos/trim-web-app.js', '/__fnos/auth-callback.html']) {
      assert.equal((await request(base + route, { 'x-trim-userid': '1000' })).status, 200);
    }
    for (const route of ['/__fnos/trim-web-app.js', '/__fnos/auth-callback.html', '/__fnos/authorizations']) {
      assert.equal((await request(base + route, { ...user('1000'), origin: 'https://evil.example' })).status, 403);
    }
    const sdk = await request(base + '/__fnos/trim-web-app.js', user('1000'));
    assert.equal(sdk.status, 200);
    assert.equal(sdk.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.equal(sdk.headers['cache-control'], 'no-store');
    assert.match(sdk.body, /TrimApp/);
    const callback = await request(base + '/__fnos/auth-callback.html', user('1000'));
    assert.equal(callback.status, 200);
    assert.equal(callback.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(callback.headers['cache-control'], 'no-store');
    assert.match(callback.body, /fncb-auth-callback/);
    assert.match(callback.body, /trim-web-app\.js/);
    assert.equal(operations.slice(beforeAuth).some(op => op.op === 'ensure'), false, 'static auth assets must not start an instance');
    const bootstrap = await request(base + '/__fnos/user-bootstrap.js', user('1000'));
    assert.equal(bootstrap.status, 200); assert.match(bootstrap.body, /installStorage/);
    const sw = await request(base + '/sw.js', user('1000'));
    assert.equal(sw.status, 200); assert.match(sw.body, /registration\.unregister/);
    assert.equal(sw.headers['cache-control'], 'no-store');
    assert.equal((await request(base + '/', user('9999'))).body, 'User access denied');
    assert.equal((await request(base + '/', user('9998'))).body, 'CodeBuddy temporarily unavailable');
    for (const [headers, status] of [
      [{ origin: 'https://evil.example' }, 403],
      [{ origin: 'http://nas.local:9999' }, 403],
      [{ host: 'nas.local', origin: 'http://nas.local:9999' }, 200],
      [{ host: 'localhost', origin: 'https://demo.fnos.net', 'sec-fetch-site': 'same-origin' }, 200],
      [{ host: 'localhost', origin: 'https://demo.fnos.net', 'sec-fetch-site': 'cross-site' }, 403],
      [{ host: 'localhost', origin: 'https://cb.example' }, 200],
    ]) assert.equal((await request(base + '/', { ...user('1000'), ...headers })).status, status);
    async function websocket(uid, expected, extra = {}, token = null) {
      const socket = net.connect(port, '127.0.0.1');
      await once(socket, 'connect');
      const data = once(socket, 'data');
      let headers = `Host: nas.local:5666\r\nx-trim-userid: ${uid}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nCookie: bad\r\n`;
      for (const [key, value] of Object.entries(extra)) headers += `${key}: ${value}\r\n`;
      const query = expected === null ? '' : `&__fnos_uid=${expected}`;
      const tokenQuery = token ? `&__fnos_ws_token=${token}` : '';
      socket.write(`GET ${base}/api/v1/ws?keep=1${query}${tokenQuery} HTTP/1.1\r\n${headers}\r\n`);
      const [response] = await data;
      return { socket, response: response.toString() };
    }
    async function wsToken(uid) {
      const r = await request(base + '/__fnos/ws-token', user(uid));
      assert.equal(r.status, 200);
      return JSON.parse(r.body).token;
    }
    for (const uid of ['1000', '1001']) {
      const token = await wsToken(uid);
      const ws = await websocket(uid, uid, { Host: 'localhost', Origin: 'https://demo.fnos.net', 'Sec-Fetch-Site': 'cross-site' }, token);
      assert.match(ws.response, /^HTTP\/1.1 101/); assert.match(ws.response, new RegExp(`X-Test-User: ${uid}`));
      ws.socket.destroy();
    }
    // A token is single-use: replaying it must fail.
    const replayToken = await wsToken('1000');
    const wsReplay = await websocket('1000', '1000', {}, replayToken);
    assert.match(wsReplay.response, /^HTTP\/1.1 101/); wsReplay.socket.destroy();
    const wsReplay2 = await websocket('1000', '1000', {}, replayToken);
    assert.match(wsReplay2.response, /^HTTP\/1.1 403/); wsReplay2.socket.destroy();
    // A token is UID-bound.
    const otherToken = await wsToken('1001');
    const wsMismatch = await websocket('1000', '1000', {}, otherToken);
    assert.match(wsMismatch.response, /^HTTP\/1.1 403/); wsMismatch.socket.destroy();
    // Missing / invalid token is rejected (fail-closed), regardless of a trusted Origin.
    const wsMissing = await websocket('1000', '1000', { Origin: 'https://demo.fnos.net' });
    assert.match(wsMissing.response, /^HTTP\/1.1 403/); wsMissing.socket.destroy();
    const wsBad = await websocket('1000', '1000', {}, 'deadbeef');
    assert.match(wsBad.response, /^HTTP\/1.1 403/); wsBad.socket.destroy();
    // Token endpoint requires a valid gateway identity.
    assert.equal((await request(base + '/__fnos/ws-token', {})).status, 403);
    assert.equal((await request(base + '/__fnos/ws-token', { ...user('1000'), origin: 'https://evil.example' })).status, 403);
    noHandle = true;
    const unauthenticatedHandle = await websocket('1000', '1000', {}, await wsToken('1000')); assert.match(unauthenticatedHandle.response, /^HTTP\/1.1 503/); unauthenticatedHandle.socket.destroy();
    assert.equal(attackerConnections, 0); noHandle = false;
    const missing = await websocket('1000', null); assert.match(missing.response, /^HTTP\/1.1 409/); missing.socket.destroy();
    const wrong = await websocket('1000', '1001'); assert.match(wrong.response, /^HTTP\/1.1 409/); wrong.socket.destroy();
    const evil = await websocket('1000', '1000', { Origin: 'https://evil.example' }); assert.match(evil.response, /^HTTP\/1.1 403/); evil.socket.destroy();
    const reset = net.connect(port, '127.0.0.1');
    reset.on('error', () => {});
    await once(reset, 'connect');
    const resetClosed = new Promise(resolve => reset.once('close', resolve));
    const resetToken = await wsToken('1000');
    reset.write(`GET ${base}/api/v1/ws?keep=1&__fnos_uid=1000&__fnos_ws_token=${resetToken} HTTP/1.1\r\nHost: nas.local:5666\r\nx-trim-userid: 1000\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nx-test-reset: 1\r\n\r\n`);
    await resetClosed;
    assert.equal((await request('/__fnos/health')).status, 200, 'upgrade socket errors during IPC must not crash the proxy');
    assert.equal((await request(base + '/api/v1/events?__fnos_uid=1001', { 'x-trim-userid': '1000', accept: 'text/event-stream' })).status, 409);
    assert.equal((await request(base + '/api/v1/jobs?__fnos_uid=1000', { 'x-trim-userid': '1000' })).status, 409);
    const nativeStream = await request(base + '/api/v1/events?__fnos_uid=1000', { 'x-trim-userid': '1000', accept: 'text/event-stream' }, true);
    assert.equal((await once(nativeStream.res, 'data'))[0].toString(), 'data: 1000\n\n');
    const streams = [nativeStream];
    for (const uid of ['1000', '1001']) {
      const stream = await request(base + '/api/v1/events', user(uid), true);
      const [chunk] = await once(stream.res, 'data');
      assert.equal(chunk.toString(), `data: ${uid}\n\n`);
      streams.push(stream);
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(streams.every(s => !s.res.destroyed));
    const liveWS = await websocket('1000', '1000', {}, await wsToken('1000'));
    const closing = [liveWS.socket, ...streams.map(s => s.res)];
    const closed = closing.map(connection => new Promise(resolve => { connection.on('error', () => {}); connection.once('close', resolve); }));
    const exit = once(child, 'exit'); child.kill('SIGTERM'); await exit;
    await Promise.all(closed);
    console.log('PASS proxy: trusted raw UID, IPC status/ensure, two-user concurrent HTTP/WS/SSE, origin/auth/frame/cache, expected identity and shutdown');
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    for (const socket of allSockets) socket.destroy();
    await Promise.all(upstreams.map(server => new Promise(resolve => server.close(resolve))));
  }
}
