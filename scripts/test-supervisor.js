'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { validUid, parseGid, parseAccount, trustedStat, normalizeAuthPath, prepareUser, instanceEnv, peerInode, Supervisor } = require('../app/gateway/supervisor.js');
const { cliEnvironment, args } = require('../app/gateway/user-launch.js');

async function withTrimApi(handler, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fncb-trim-'));
  const socket = process.platform === 'win32'
    ? `\\\\.\\pipe\\fncb-trim-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
    : path.join(dir, 'trim.sock');
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { /* invalid fixture body */ }
      const request = { method: req.method, url: req.url, headers: req.headers, body };
      requests.push(request);
      const reply = handler(request, requests.length) || {};
      if (reply.destroy) return req.socket.destroy();
      res.statusCode = reply.status || 200;
      res.setHeader('content-type', 'application/json');
      res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body || {}));
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socket, resolve);
  });
  try {
    return await run({ socket, requests });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('authorization paths normalize to absolute canonical directories', () => {
  assert.equal(normalizeAuthPath('/vol1/1000/docs/'), '/vol1/1000/docs');
  assert.equal(normalizeAuthPath('/vol1//1000/docs'), '/vol1/1000/docs');
  assert.equal(normalizeAuthPath(' /vol1/1000/docs '), '/vol1/1000/docs');
  for (const value of ['', '/', '//', 'relative/path', '/vol1/../etc', '/vol1/./docs', '/vol1/1000/docs\nx', '/vol1/1000/docs\0', 42, null, `/vol1/${'a'.repeat(5000)}`]) {
    assert.equal(normalizeAuthPath(value), null, String(value));
  }
});

test('gateway UID is canonical, non-root and within uid_t range', () => {
  for (const uid of ['1', '1000', '1001', '4294967294']) assert.equal(validUid(uid), true, uid);
  for (const uid of ['', '0', '00', '01000', '-1', '1.0', '1e3', '1000,1001', ' 1000', '1000 ', '4294967295', '99999999999', 1000, null]) {
    assert.equal(validUid(uid), false, String(uid));
  }
});

test('fnOS accounts with nologin shells remain eligible when UID >= UID_MIN', () => {
  const record = 'alice:x:1001:1001::/home/alice:/usr/sbin/nologin';
  assert.deepEqual(parseAccount(record, '1001', 1000), { uid: '1001', username: 'alice', gid: 1001, home: '/home/alice' });
  assert.deepEqual(parseAccount('bob:x:1002:1002::/home/bob:/bin/false', '1002', 1000).username, 'bob');
  for (const [rec, uid, min] of [
    ['alice:x:999:1001::/home/alice:/usr/sbin/nologin', '999', 1000],
    ['alice:x:1001:0::/home/alice:/usr/sbin/nologin', '1001', 1000],
    ['alice:x:1002:1001::/home/alice:/usr/sbin/nologin', '1001', 1000],
    ['alice:x:1001:1001::relative:/usr/sbin/nologin', '1001', 1000],
    ['alice:x:1001:1001::/home/alice:', '1001', 1000],
    ['bad name:x:1001:1001::/home/alice:/usr/sbin/nologin', '1001', 1000],
  ]) assert.throws(() => parseAccount(rec, uid, min), /eligible fnOS user/);
  assert.throws(() => parseAccount('alice:x:1001:1001:/home/alice:/usr/sbin/nologin', '1001', 1000), /invalid system account record/);
});

test('package group and platform tree permissions match fnOS ownership', () => {
  for (const gid of ['960', '4294967294']) assert.equal(parseGid(gid), Number(gid));
  for (const gid of ['', '0', '00', '-1', 'abc', 960, null]) assert.equal(parseGid(gid), null);
  const stat = (uid, gid, mode) => ({ uid, gid, mode });
  assert.equal(trustedStat(stat(0, 0, 0o775), 966, 960), true, 'root-owned group-writable runtime');
  assert.equal(trustedStat(stat(966, 960, 0o775), 966, 960), true, 'package-group app tree');
  assert.equal(trustedStat(stat(966, 901, 0o755), 966, 960), true, 'non-writable AppUsers tree');
  assert.equal(trustedStat(stat(966, 901, 0o775), 966, 960), false, 'write access through AppUsers group');
  assert.equal(trustedStat(stat(966, 960, 0o777), 966, 960), false, 'world-writable path');
  assert.equal(trustedStat(stat(1001, 960, 0o755), 966, 960), false, 'foreign-owned path');
  assert.equal(trustedStat(stat(966, 960, 0o775), 966, null), false, 'group write without trusted package group');
});

test('TCP peer ownership requires the reverse connected tuple, expected UID and live inode', () => {
  const header = 'sl local_address rem_address st tx_queue tr retrnsmt uid timeout inode';
  const row = '0: 0100007F:4A39 0100007F:C350 01 00000000:00000000 00:00000000 00000000 1000 0 12345';
  const socket = { remotePort: 19001, localPort: 50000 };
  assert.equal(peerInode(`${header}\n${row}`, socket, '1000'), '12345');
  assert.equal(peerInode(`${header}\n${row}`, socket, '1001'), null);
  assert.equal(peerInode(`${header}\n${row}`, { remotePort: 50000, localPort: 19001 }, '1000'), null);
  assert.equal(peerInode(`${header}\n${row.replace(' 01 ', ' 0A ')}`, socket, '1000'), null);
  assert.equal(peerInode(`${header}\n${row.replace('12345', '0')}`, socket, '1000'), null);
});

test('instance and CLI environments do not inherit platform or Node injection secrets', () => {
  const prior = { ...process.env };
  try {
    Object.assign(process.env, { TRIM_API_TOKEN: 'platform-secret', NODE_OPTIONS: '--require evil.js', NODE_PATH: '/evil',
      LD_PRELOAD: '/evil.so', GW_PW_FILE: '/old/shared/password', CODEBUDDY_API_KEY: 'other-user-key' });
    const cfg = { nodeBinDir: '/var/apps/nodejs_v24/target/bin', bin: '/app/codebuddy', prefix: '/app/codebuddy', npmrc: '/etc/codebuddy/npmrc',
      perm: 'acceptEdits', retention: 90, registry: 'https://registry.npmjs.org/', sandbox: false };
    const a = instanceEnv(cfg, { uid: '1000', gid: 1000, username: 'alice' }, '/var/users/1000', 19001, 'password-a');
    const b = instanceEnv(cfg, { uid: '1001', gid: 1001, username: 'bob' }, '/var/users/1001', 19002, 'password-b');
    const child = cliEnvironment(a);
    for (const env of [a, b, child]) {
      for (const key of ['TRIM_API_TOKEN', 'NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'GW_PW_FILE', 'CODEBUDDY_API_KEY']) assert.equal(key in env, false, key);
    }
    assert.equal(child.HOME, path.join('/var/users/1000', 'home'));
    assert.equal(child.NPM_CONFIG_USERCONFIG, '/etc/codebuddy/npmrc');
    assert.equal(a.CB_NPMRC, '/etc/codebuddy/npmrc');
    assert.equal(a.CB_NODE_BIN_DIR, '/var/apps/nodejs_v24/target/bin');
    assert.equal(a.PATH.split(':')[0], '/var/apps/nodejs_v24/target/bin');
    assert.equal(child.PATH.split(':')[0], '/var/apps/nodejs_v24/target/bin');
    assert.equal(child.CODEBUDDY_SHELL_PREPEND_PATH.split(':')[0], '/var/apps/nodejs_v24/target/bin');
    assert.equal(child.PATH.split(':')[1], path.join('/var/users/1000', 'npm-global', 'bin'));
    assert.equal(child.NPM_CONFIG_CACHE, path.join('/var/users/1000', 'cache', 'npm'));
    assert.equal(child.NPM_CONFIG_PREFIX, path.join('/var/users/1000', 'npm-global'));
    assert.ok(child.PATH.split(':').includes(path.join('/var/users/1000', 'npm-global', 'bin')));
    assert.equal(child.CODEBUDDY_CONFIG_DIR, path.join(child.HOME, '.codebuddy'));
    assert.ok(child.CODEBUDDY_AUTH_FILE_PATH.startsWith(child.HOME + path.sep));
    assert.equal(child.TMPDIR, path.join('/var/users/1000', 'tmp'));
    assert.equal(child.CODEBUDDY_GATEWAY_PASSWORD, 'password-a');
    assert.equal(child.USER, 'alice');
    assert.equal('CB_CGROUP' in child, false);
    assert.equal('CB_RUN_UID' in child, false);
    assert.equal(args(a).includes('--add-dir'), false);
    assert.equal(args(a)[args(a).indexOf('--host') + 1], '127.0.0.1');
    assert.notEqual(a.CODEBUDDY_GATEWAY_PASSWORD, b.CODEBUDDY_GATEWAY_PASSWORD);
    assert.notEqual(cliEnvironment(a).HOME, cliEnvironment(b).HOME);
  } finally { process.env = prior; }
});

test('private data retains account identity and rejects UID reuse', { skip: process.platform === 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fncb-supervisor-'));
  const account = { uid: '1000', username: 'alice', gid: 1000, home: '/home/alice' };
  try {
    const container = prepareUser(root, account);
    assert.equal(fs.statSync(path.join(container, 'home')).uid, process.getuid());
    assert.equal(fs.statSync(path.join(container, 'home')).mode & 0o777, 0o700);
    assert.equal(prepareUser(root, account), container);
    assert.throws(() => prepareUser(root, { ...account, username: 'bob' }), /different account/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('stopUser stops only the requested instance and cancels its restart state', async () => {
  const supervisor = new Supervisor({ grace: 0 });
  let releaseStarting;
  const starting = new Promise(resolve => { releaseStarting = resolve; });
  const instance = {
    timer: setTimeout(() => { throw new Error('restart timer must be cancelled'); }, 5000),
    child: null, pgid: null, ready: true, failures: 4,
    starting: starting.then(() => { throw new Error('start interrupted'); }),
  };
  supervisor.instances.set('1000', instance);
  const other = { timer: setTimeout(() => {}, 5000), child: null, pgid: null, ready: true, failures: 0, starting: null };
  supervisor.instances.set('1001', other);
  const pending = supervisor.stopUser('1000');
  assert.equal(instance.ready, false);
  assert.equal(instance.timer, null);
  releaseStarting();
  await pending;
  assert.equal(instance.ready, false);
  assert.equal(instance.failures, 0);
  assert.equal(instance.starting, null);
  assert.equal(instance.child, null);
  assert.equal(instance.pgid, null);
  assert.equal(other.ready, true, 'other users remain untouched');
  clearTimeout(other.timer);
  await supervisor.stopUser('9999');
});

test('private data rejects a pre-existing symlink container', { skip: process.platform === 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fncb-supervisor-link-'));
  try {
    fs.symlinkSync(os.tmpdir(), path.join(root, '1000'));
    assert.throws(() => prepareUser(root, { uid: '1000', username: 'alice', gid: 1000, home: '/home/alice' }), /ownership/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('authorizations expose the default workspace plus fnOS folders and remove only omitted folders', async () => {
  const prior = process.env.TRIM_API_TOKEN;
  process.env.TRIM_API_TOKEN = 'trim-secret';
  try {
    let apiPaths = [
      '/data/users/1000/workspace',
      '/vol1/1000/docs',
      '/vol1//1000/docs/',
      '/vol1/1000/photos',
      'relative/path',
      7,
    ];
    await withTrimApi((entry) => {
      if (entry.body && entry.body.req === 'trim.file.getUserAccessibleFolders') {
        return { body: { code: 0, data: { paths: apiPaths } } };
      }
      if (entry.body && entry.body.req === 'trim.file.delUserAccessibleFolder') {
        const target = normalizeAuthPath(entry.body.data.path);
        apiPaths = apiPaths.filter((value) => normalizeAuthPath(value) !== target);
        return { body: { code: 0, data: { suc: true } } };
      }
      return { body: { code: 1 } };
    }, async ({ socket, requests }) => {
      const supervisor = new Supervisor({ users: '/data/users', trimSocket: socket });
      const initial = await supervisor.getAuthorizations('1000');
      assert.deepEqual(initial.dirs, [
        { path: '/data/users/1000/workspace', removable: false },
        { path: '/vol1/1000/docs', removable: true },
        { path: '/vol1/1000/photos', removable: true },
      ]);
      assert.equal(requests.length, 1);
      const first = requests[0];
      assert.equal(first.method, 'POST');
      assert.equal(first.url, '/api/v1/trimapp');
      assert.equal(first.headers.authorization, 'Bearer trim-secret');
      assert.equal(first.headers['content-type'], 'application/json');
      assert.equal(first.body.req, 'trim.file.getUserAccessibleFolders');
      assert.equal(first.body.appName, 'codebuddy');
      assert.deepEqual(first.body.data, { uid: 1000 });
      assert.match(first.body.reqId, /^auth-/);

      const afterRemovingDocs = await supervisor.putAuthorizations('1000', ['/vol1/1000/photos']);
      assert.deepEqual(afterRemovingDocs.dirs, [
        { path: '/data/users/1000/workspace', removable: false },
        { path: '/vol1/1000/photos', removable: true },
      ]);
      assert.equal(requests.length, 3);
      assert.equal(requests[1].body.req, 'trim.file.getUserAccessibleFolders');
      assert.equal(requests[2].body.req, 'trim.file.delUserAccessibleFolder');
      assert.equal(requests[2].body.appName, 'codebuddy');
      assert.deepEqual(requests[2].body.data, { uid: 1000, path: '/vol1/1000/docs' });
      assert.match(requests[2].body.reqId, /^auth-del-/);

      const afterRemovingAll = await supervisor.putAuthorizations('1000', []);
      assert.deepEqual(afterRemovingAll.dirs, [
        { path: '/data/users/1000/workspace', removable: false },
      ]);
      assert.equal(requests.length, 5);
      assert.equal(requests[4].body.req, 'trim.file.delUserAccessibleFolder');
      assert.deepEqual(requests[4].body.data, { uid: 1000, path: '/vol1/1000/photos' });
      const deletions = requests.filter(entry => entry.body.req === 'trim.file.delUserAccessibleFolder');
      assert.equal(deletions.some(entry => normalizeAuthPath(entry.body.data.path) === '/data/users/1000/workspace'), false, 'default workspace is never removed');
    });
  } finally {
    if (prior === undefined) delete process.env.TRIM_API_TOKEN;
    else process.env.TRIM_API_TOKEN = prior;
  }
});

test('authorization updates validate input before calling fnOS and reject unknown paths', async () => {
  const prior = process.env.TRIM_API_TOKEN;
  process.env.TRIM_API_TOKEN = 'trim-secret';
  try {
    await withTrimApi((entry) => {
      if (entry.body.req === 'trim.file.getUserAccessibleFolders') {
        return { body: { code: 0, data: { paths: ['/data/users/1000/workspace', '/vol1/1000/docs'] } } };
      }
      return { body: { code: 0, data: { suc: true } } };
    }, async ({ socket, requests }) => {
      const supervisor = new Supervisor({ users: '/data/users', trimSocket: socket });
      const rejectsWith = (promise, message) => assert.rejects(promise, error => error.status === 400 && error.message === message);
      await rejectsWith(supervisor.putAuthorizations('1000', 'bad'), '目录列表无效。');
      await rejectsWith(supervisor.putAuthorizations('1000', Array.from({ length: 257 }, (_, i) => `/vol1/1000/${i}`)), '目录列表无效。');
      await rejectsWith(supervisor.putAuthorizations('1000', ['/vol1/../etc']), '目录路径无效。');
      await rejectsWith(supervisor.putAuthorizations('1000', ['/vol1//1000/docs/', '/vol1/1000/docs']), '授权列表包含重复目录。');
      await rejectsWith(supervisor.putAuthorizations('1000', ['/data/users//1000/workspace/']), '默认目录不可移除。');
      assert.equal(requests.length, 0, 'local validation must not call fnOS');
      await rejectsWith(supervisor.putAuthorizations('1000', ['/vol1/1000/unknown']), '目录尚未授权，请先在系统授权弹窗中确认。');
      assert.equal(requests.length, 1);
      assert.equal(requests[0].body.req, 'trim.file.getUserAccessibleFolders');
    });
  } finally {
    if (prior === undefined) delete process.env.TRIM_API_TOKEN;
    else process.env.TRIM_API_TOKEN = prior;
  }
});

test('authorization failures require a platform token and map fnOS errors safely', async () => {
  const prior = process.env.TRIM_API_TOKEN;
  try {
    delete process.env.TRIM_API_TOKEN;
    await withTrimApi(() => ({ body: { code: 0, data: { paths: [] } } }), async ({ socket, requests }) => {
      const supervisor = new Supervisor({ users: '/data/users', trimSocket: socket });
      for (const promise of [supervisor.getAuthorizations('1000'), supervisor.putAuthorizations('1000', [])]) {
        await assert.rejects(promise, error => error.status === 503 && error.message === '暂不支持文件授权');
      }
      assert.equal(requests.length, 0, 'missing platform token must not call fnOS');
    });
    process.env.TRIM_API_TOKEN = 'bad\ntoken';
    await withTrimApi(() => ({ body: { code: 0, data: { paths: [] } } }), async ({ socket, requests }) => {
      const supervisor = new Supervisor({ users: '/data/users', trimSocket: socket });
      await assert.rejects(supervisor.getAuthorizations('1000'), error => error.status === 503 && error.message === '暂不支持文件授权');
      assert.equal(requests.length, 0);
    });

    process.env.TRIM_API_TOKEN = 'trim-secret';
    await withTrimApi(() => ({ body: { code: 0, data: { paths: [] } } }), async ({ socket, requests }) => {
      const supervisor = new Supervisor({ trimSocket: socket });
      for (const promise of [supervisor.getAuthorizations('1000'), supervisor.putAuthorizations('1000', [])]) {
        await assert.rejects(promise, error => error.status === 503 && error.message === '暂不支持文件授权');
      }
      assert.equal(requests.length, 0, 'missing users directory must not call fnOS');
    });

    for (const reply of [
      { body: '{not-json' },
      { status: 500, body: { code: 0, data: { paths: [] } } },
      { body: { code: 1, msg: 'private backend detail' } },
      { destroy: true },
    ]) {
      await withTrimApi(() => reply, async ({ socket }) => {
        const supervisor = new Supervisor({ users: '/data/users', trimSocket: socket });
        await assert.rejects(supervisor.getAuthorizations('1000'), error => error.status === 502 && error.message === '暂不支持文件授权');
      });
    }

    for (const deleteReply of [
      { body: { code: 0, data: { suc: false } } },
      { body: { code: 1, msg: 'private delete detail' } },
      { status: 500, body: { code: 0, data: { suc: true } } },
      { destroy: true },
    ]) {
      await withTrimApi((entry) => {
        if (entry.body.req === 'trim.file.getUserAccessibleFolders') {
          return { body: { code: 0, data: { paths: ['/vol1/1000/docs'] } } };
        }
        return deleteReply;
      }, async ({ socket }) => {
        const supervisor = new Supervisor({ users: '/data/users', trimSocket: socket });
        await assert.rejects(
          supervisor.putAuthorizations('1000', []),
          error => error.status === 502 && error.message === '移除授权失败，请稍后重试。',
        );
      });
    }
  } finally {
    if (prior === undefined) delete process.env.TRIM_API_TOKEN;
    else process.env.TRIM_API_TOKEN = prior;
  }
});
