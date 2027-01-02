'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validUid, parseGid, parseAccount, trustedStat, prepareUser, instanceEnv, peerInode, Supervisor } = require('../app/gateway/supervisor.js');
const { cliEnvironment, args } = require('../app/gateway/user-launch.js');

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
