'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, fork, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MY_UID = typeof process.getuid === 'function' ? process.getuid() : 0;
const MY_GID = typeof process.getgid === 'function' ? process.getgid() : 0;

function parseGid(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) return null;
  const gid = Number(value);
  return Number.isSafeInteger(gid) && gid < 4294967295 ? gid : null;
}
const PACKAGE_GID = parseGid(process.env.CB_PACKAGE_GROUP_GID || '');
// Primary gid from /etc/passwd for the package account. fnOS launches apps with
// the dedicated package group gid (PACKAGE_GID), which differs from this primary gid.
let ACCOUNT_GID = 0;
const TRIM_API_SOCKET = '/var/run/trim_open_gateway_apiscope.socket';
const AUTH_PATH_MAX = 4096;
const AUTH_DIRS_MAX = 256;

function normalizeAuthPath(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > AUTH_PATH_MAX || !trimmed.startsWith('/') || /[\0\r\n]/.test(trimmed)) return null;
  const parts = trimmed.split('/').filter(Boolean);
  if (!parts.length || parts.some((part) => part === '.' || part === '..')) return null;
  return `/${parts.join('/')}`;
}

function trimApiRequest(cfg, body) {
  return new Promise((resolve, reject) => {
    const token = process.env.TRIM_API_TOKEN;
    const reqName = body && typeof body.req === 'string' ? body.req : 'unknown';
    if (typeof token !== 'string' || !token || /[\r\n]/.test(token)) {
      console.error(`trim api ${reqName}: TRIM_API_TOKEN missing or invalid`);
      return reject(Object.assign(new Error('暂不支持文件授权'), { status: 503, expose: true }));
    }
    const payload = JSON.stringify(body);
    const req = http.request({
      socketPath: cfg.trimSocket || TRIM_API_SOCKET,
      path: '/api/v1/trimapp',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        Authorization: `Bearer ${token}`,
      },
      timeout: 10000,
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        raw += chunk;
        if (raw.length > 1048576) req.destroy(new Error('oversized trim response'));
      });
      res.on('end', () => {
        let parsed;
        const snippet = raw.replace(/\s+/g, ' ').slice(0, 300);
        try { parsed = JSON.parse(raw); } catch {
          console.error(`trim api ${reqName}: invalid JSON response status=${res.statusCode} body=${JSON.stringify(snippet)}`);
          return reject(Object.assign(new Error('暂不支持文件授权'), { status: 502, expose: true }));
        }
        if (res.statusCode !== 200 || !parsed || parsed.code !== 0) {
          const code = parsed && typeof parsed.code === 'number' ? parsed.code : 'n/a';
          const msg = parsed && typeof parsed.msg === 'string' ? parsed.msg.slice(0, 200) : '';
          console.error(`trim api ${reqName}: rejected status=${res.statusCode} code=${code} msg=${JSON.stringify(msg)} body=${JSON.stringify(snippet)}`);
          return reject(Object.assign(new Error('暂不支持文件授权'), { status: 502, expose: true }));
        }
        if (parsed.data === undefined || parsed.data === null) {
          console.error(`trim api ${reqName}: success response without data`);
        }
        resolve(parsed.data || {});
      });
    });
    req.on('timeout', () => {
      console.error(`trim api ${reqName}: timeout socket=${cfg.trimSocket || TRIM_API_SOCKET}`);
      req.destroy(Object.assign(new Error('暂不支持文件授权'), { status: 504, expose: true }));
    });
    req.on('error', (error) => {
      console.error(`trim api ${reqName}: request error socket=${cfg.trimSocket || TRIM_API_SOCKET} code=${error && error.code || ''} message=${error && error.message || ''}`);
      reject(Object.assign(new Error('暂不支持文件授权'), { status: 502, expose: true }));
    });
    req.end(payload);
  });
}

function authInputError(message) {
  return Object.assign(new Error(message), { status: 400, expose: true });
}

function validUid(uid) {
  return typeof uid === 'string' && /^[1-9][0-9]{0,9}$/.test(uid)
    && Number.isSafeInteger(Number(uid)) && Number(uid) < 4294967295;
}

function trustedStat(st, uid = MY_UID, packageGid = PACKAGE_GID) {
  if (st.uid !== 0 && st.uid !== uid) return false;
  if ((st.mode & 0o002) !== 0) return false;
  if ((st.mode & 0o020) !== 0 && st.gid !== 0 && st.gid !== packageGid) return false;
  return true;
}

function protectedPath(filename) {
  const resolved = fs.realpathSync(filename);
  for (let p = resolved; ; p = path.dirname(p)) {
    const st = fs.lstatSync(p);
    if (!trustedStat(st)) throw new Error(`unprotected runtime path: ${p}`);
    if (p === path.dirname(p)) break;
  }
  return resolved;
}

function directory(filename, mode, uid = MY_UID, gid = MY_GID) {
  try { fs.mkdirSync(filename, { mode }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const st = fs.lstatSync(filename);
  const gidOk = st.gid === gid
    || (uid === MY_UID && (st.gid === PACKAGE_GID || (ACCOUNT_GID > 0 && st.gid === ACCOUNT_GID)));
  if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== uid || !gidOk) {
    throw new Error(`unexpected directory ownership: ${filename}`);
  }
  fs.chmodSync(filename, mode);
}

function userDirectory(filename, uid = MY_UID, gid = MY_GID) {
  directory(filename, 0o700, uid, gid);
}

function prepareUser(root, account) {
  const container = path.join(root, account.uid);
  directory(container, 0o711);
  const identityFile = path.join(container, 'identity.json');
  const identity = JSON.stringify({ uid: account.uid, username: account.username, gid: account.gid, systemHome: account.home });
  try {
    const fd = fs.openSync(identityFile, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, identity); } finally { fs.closeSync(fd); }
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const st = fs.lstatSync(identityFile);
    if (!st.isFile() || st.uid !== MY_UID || (st.mode & 0o077) || fs.readFileSync(identityFile, 'utf8') !== identity) {
      throw new Error('retained data belongs to a different account; administrator action required');
    }
  }
  for (const name of ['home', 'workspace', 'cache', 'tmp', 'logs']) userDirectory(path.join(container, name));
  return container;
}

function instanceEnv(cfg, account, container, port, password) {
  const nodeBinDir = cfg.nodeBinDir || path.dirname(process.execPath);
  return {
    PATH: [nodeBinDir, '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter(Boolean).join(':'),
    LANG: 'C.UTF-8', TERM: 'xterm-256color',
    CB_RUN_USERNAME: account.username,
    CB_INSTANCE_ROOT: container,
    CB_BIN: cfg.bin, CB_PORT: String(port), CB_BASE_PATH: cfg.prefix,
    CB_PERM: cfg.perm, CB_RETENTION_DAYS: String(cfg.retention), CB_NPM_REGISTRY: cfg.registry, CB_NPMRC: cfg.npmrc,
    CB_NODE_BIN_DIR: nodeBinDir, CB_SANDBOX: cfg.sandbox ? '1' : '0',
    CODEBUDDY_GATEWAY_PASSWORD: password,
  };
}

function parseAccount(record, uid, minimum) {
  const fields = String(record).split(':');
  if (fields.length !== 7) throw new Error('invalid system account record');
  const [username, , id, group, , home, shell] = fields;
  // fnOS regular users usually have /usr/sbin/nologin (e.g. when SSH is not enabled).
  // The shell field is not used to run anything; eligibility is determined by UID_MIN.
  if (!minimum || id !== uid || Number(uid) < minimum || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*\$?$/.test(username)
      || !/^[0-9]+$/.test(group) || Number(group) >= 4294967295 || Number(group) === 0
      || !path.isAbsolute(home) || !shell) throw new Error('not an eligible fnOS user');
  return { uid, username, gid: Number(group), home };
}

async function lookup(uid) {
  if (!validUid(uid)) throw new Error('invalid user identity');
  const { stdout } = await exec('/usr/bin/getent', ['passwd', uid], { timeout: 5000, maxBuffer: 8192, env: { PATH: '/usr/bin:/bin', LANG: 'C' } });
  const records = stdout.trim().split('\n');
  if (records.length !== 1) throw new Error('ambiguous system account');
  const limits = fs.readFileSync('/etc/login.defs', 'utf8');
  const minimum = Number((limits.match(/^\s*UID_MIN\s+(\d+)/m) || [])[1]);
  return parseAccount(records[0], uid, minimum);
}

async function freePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve); });
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

function peerInode(table, socket, uid) {
  const endpoint = (port) => `0100007F:${port.toString(16).toUpperCase().padStart(4, '0')}`;
  for (const line of table.split('\n').slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields[1] === endpoint(socket.remotePort) && fields[2] === endpoint(socket.localPort)
        && fields[3] === '01' && fields[7] === uid && /^[1-9][0-9]*$/.test(fields[9] || '')) return fields[9];
  }
  return null;
}

function processGroup(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rest = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/);
    return Number(rest[2]);
  } catch { return null; }
}

function groupOwnsSocket(instance, inode) {
  const pgid = instance.pgid;
  if (!Number.isInteger(pgid) || pgid <= 1) return false;
  for (const name of fs.readdirSync('/proc')) {
    if (!/^[1-9][0-9]*$/.test(name)) continue;
    try {
      if (processGroup(name) !== pgid || fs.statSync(`/proc/${name}`).uid !== MY_UID) continue;
      for (const fd of fs.readdirSync(`/proc/${name}/fd`)) {
        try { if (fs.readlinkSync(`/proc/${name}/fd/${fd}`) === `socket:[${inode}]`) return true; } catch { /* fd closed */ }
      }
    } catch { /* process exited */ }
  }
  return false;
}

function groupAlive(pgid) {
  try { process.kill(-pgid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}

// A free port is not an identity: authenticate only after validating the connected peer's kernel socket and process group.
async function checkedSocket(instance) {
  const socket = net.connect({ host: '127.0.0.1', port: instance.port });
  socket.on('error', () => {});
  socket.pause();
  try {
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
      socket.setTimeout(2000, () => { socket.destroy(); reject(new Error('upstream connection timed out')); });
    });
    for (let i = 0; i < 40; i++) {
      if (socket.destroyed || !instance.child) break;
      const inode = peerInode(fs.readFileSync('/proc/net/tcp', 'utf8'), socket, String(MY_UID));
      if (inode && groupOwnsSocket(instance, inode)) { socket.setTimeout(0); socket.resume(); return socket; }
      await sleep(50);
    }
    throw new Error('upstream socket does not belong to the user instance');
  } catch (error) { socket.destroy(); throw error; }
}

async function requestJobs(instance, prefix) {
  const socket = await checkedSocket(instance);
  return new Promise((resolve, reject) => {
    const agent = new http.Agent({ keepAlive: false });
    agent.createConnection = () => socket;
    const req = http.get({ host: '127.0.0.1', port: instance.port, path: `${prefix}/api/v1/jobs`, timeout: 2000, agent,
      headers: { authorization: `Bearer ${instance.password}`, 'x-codebuddy-request': '1' } }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; if (body.length > 1048576) req.destroy(new Error('oversized jobs response')); });
      res.on('end', () => {
        agent.destroy();
        try { resolve({ status: res.statusCode, jobs: (JSON.parse(body).data || {}).jobs || [] }); } catch (error) { reject(error); }
      });
      res.on('error', reject);
    });
    req.on('error', (error) => { agent.destroy(); reject(error); });
    req.on('timeout', () => req.destroy(new Error('jobs request timed out')));
  });
}

async function probe(instance, prefix) {
  try { return (await requestJobs(instance, prefix)).status === 200; } catch { return false; }
}

class Supervisor {
  constructor(cfg) {
    this.cfg = cfg;
    this.instances = new Map();
    this.stopping = false;
    this.proxy = null;
    this.control = null;
  }

  async ensure(uid) {
    if (this.stopping) throw Object.assign(new Error('application stopping'), { status: 503 });
    const account = await lookup(uid).catch((error) => {
      console.error(`user uid=${uid} rejected: ${error.message}`);
      throw Object.assign(new Error('invalid fnOS user'), { status: 403 });
    });
    if (this.stopping) throw Object.assign(new Error('application stopping'), { status: 503 });
    if (uid === String(this.cfg.packageUid) || account.username === this.cfg.packageName) throw Object.assign(new Error('invalid fnOS user'), { status: 403 });
    let instance = this.instances.get(uid);
    if (!instance) {
      const container = prepareUser(this.cfg.users, account);
      instance = { account, container, password: crypto.randomBytes(32).toString('hex'), generation: 0, failures: 0, ready: false, child: null, pgid: null, starting: null, timer: null };
      this.instances.set(uid, instance);
    } else if (JSON.stringify(instance.account) !== JSON.stringify(account)) {
      throw Object.assign(new Error('system account changed; restart required'), { status: 403 });
    }
    if (!instance.ready) {
      if (!instance.starting) {
        if (instance.failures >= 5) throw Object.assign(new Error('user instance unavailable; restart application'), { status: 503 });
        const failures = instance.failures;
        instance.starting = this.start(instance).catch(async (error) => {
          if (instance.failures === failures) instance.failures++;
          await this.stopInstance(instance);
          throw error;
        }).finally(() => { instance.starting = null; });
      }
      await instance.starting;
    }
    return { instance: { port: instance.port, password: instance.password, generation: instance.generation }, user: { uid, username: account.username } };
  }

  async start(instance) {
    clearTimeout(instance.timer);
    if (instance.child || instance.pgid) await this.stopInstance(instance);
    if (this.stopping) throw new Error('application stopping');
    instance.ready = false;
    instance.generation++;
    instance.port = await freePort();
    if (this.stopping) throw new Error('application stopping');
    const env = instanceEnv(this.cfg, instance.account, instance.container, instance.port, instance.password);
    const startedAt = Date.now();
    const child = spawn(process.execPath, [path.join(__dirname, 'user-launch.js')], { env, stdio: 'ignore', detached: true });
    instance.child = child;
    instance.pgid = child.pid || null;
    console.log(`instance uid=${instance.account.uid} generation=${instance.generation} starting`);
    child.on('error', () => { instance.ready = false; });
    child.once('exit', () => {
      if (instance.child !== child) return;
      instance.child = null;
      instance.ready = false;
      console.log(`instance uid=${instance.account.uid} generation=${instance.generation} exited`);
      instance.failures = Date.now() - startedAt > 60000 ? 0 : instance.failures + 1;
      if (!this.stopping && !instance.starting && instance.failures < 5) {
        instance.timer = setTimeout(() => {
          instance.starting = this.start(instance).catch(async () => {
            instance.failures++;
            await this.stopInstance(instance);
          }).finally(() => { instance.starting = null; });
        }, Math.min(1000 * (2 ** instance.failures), 30000));
      }
    });
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      if (this.stopping || instance.child !== child) break;
      if (await probe(instance, this.cfg.prefix)) {
        if (!this.stopping && instance.child === child) { instance.ready = true; return; }
        break;
      }
      await sleep(1000);
    }
    await this.stopInstance(instance);
    throw Object.assign(new Error('user instance failed to start'), { status: 503 });
  }

  async stopUser(uid) {
    const instance = this.instances.get(uid);
    if (!instance) return;
    clearTimeout(instance.timer);
    instance.timer = null;
    await this.stopInstance(instance);
    const starting = instance.starting;
    if (starting) await starting.catch(() => {});
    if (instance.starting === starting) instance.starting = null;
    clearTimeout(instance.timer);
    instance.timer = null;
    instance.failures = 0;
    instance.ready = false;
    instance.child = null;
    instance.pgid = null;
  }

  async stopInstance(instance) {
    clearTimeout(instance.timer);
    instance.ready = false;
    const child = instance.child;
    instance.child = null;
    const pgid = instance.pgid;
    if (!pgid) {
      if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      return;
    }
    try { process.kill(-pgid, 'SIGTERM'); } catch (e) { if (e.code !== 'ESRCH') { /* already gone */ } }
    const deadline = Date.now() + this.cfg.grace;
    while (Date.now() < deadline) {
      if (!groupAlive(pgid)) break;
      await sleep(100);
    }
    if (groupAlive(pgid)) {
      try { process.kill(-pgid, 'SIGKILL'); } catch { /* already gone */ }
      for (let i = 0; i < 50 && groupAlive(pgid); i++) await sleep(50);
    }
    if (child && child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }
    instance.pgid = null;
  }

  async authorizedPaths(uid) {
    const data = await trimApiRequest(this.cfg, {
      reqId: `auth-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      req: 'trim.file.getUserAccessibleFolders',
      appName: 'codebuddy',
      data: { uid: Number(uid) },
    });
    if (!data || !Array.isArray(data.paths)) {
      const keys = data && typeof data === 'object' ? Object.keys(data).join(',') : typeof data;
      console.error(`authorizedPaths: response missing paths array keys=${keys}`);
      throw Object.assign(new Error('暂不支持文件授权'), { status: 502, expose: true });
    }
    const paths = [];
    for (const value of data.paths) {
      if (typeof value !== 'string') continue;
      const normalized = normalizeAuthPath(value);
      if (!normalized) continue;
      paths.push({ path: value, normalized });
    }
    return paths;
  }

  workspacePath(uid) {
    return path.posix.join(this.cfg.users, uid, 'workspace');
  }

  authDirs(uid, paths) {
    const workspace = this.workspacePath(uid);
    const seen = new Set();
    const defaultKey = normalizeAuthPath(workspace);
    const dirs = [{ path: workspace, removable: false }];
    if (defaultKey) seen.add(defaultKey);
    for (const item of paths) {
      if (seen.has(item.normalized)) continue;
      seen.add(item.normalized);
      dirs.push({ path: item.path, removable: true });
    }
    return dirs;
  }

  async getAuthorizations(uid) {
    if (!this.cfg.users) throw Object.assign(new Error('暂不支持文件授权'), { status: 503, expose: true });
    const paths = await this.authorizedPaths(uid);
    return { dirs: this.authDirs(uid, paths) };
  }

  async putAuthorizations(uid, dirs) {
    if (!this.cfg.users) throw Object.assign(new Error('暂不支持文件授权'), { status: 503, expose: true });
    if (!Array.isArray(dirs) || dirs.length > AUTH_DIRS_MAX) throw authInputError('目录列表无效。');
    const desired = new Set();
    for (const value of dirs) {
      const normalized = normalizeAuthPath(value);
      if (!normalized) throw authInputError('目录路径无效。');
      if (desired.has(normalized)) throw authInputError('授权列表包含重复目录。');
      desired.add(normalized);
    }
    const workspaceKey = normalizeAuthPath(this.workspacePath(uid));
    if (workspaceKey && desired.has(workspaceKey)) throw authInputError('默认目录不可移除。');
    const current = await this.authorizedPaths(uid);
    const currentMap = new Map();
    for (const item of current) if (!currentMap.has(item.normalized)) currentMap.set(item.normalized, item);
    for (const normalized of desired) {
      if (!currentMap.has(normalized)) throw authInputError('目录尚未授权，请先在系统授权弹窗中确认。');
    }
    const remaining = [];
    for (const item of currentMap.values()) {
      if (item.normalized === workspaceKey || desired.has(item.normalized)) {
        remaining.push(item);
        continue;
      }
      const removed = await trimApiRequest(this.cfg, {
        reqId: `auth-del-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        req: 'trim.file.delUserAccessibleFolder',
        appName: 'codebuddy',
        data: { uid: Number(uid), path: item.path },
      }).catch((error) => {
        if (error && error.status === 503) throw error;
        throw Object.assign(new Error('移除授权失败，请稍后重试。'), { status: 502, expose: true });
      });
      if (removed && removed.suc === false) {
        throw Object.assign(new Error('移除授权失败，请稍后重试。'), { status: 502, expose: true });
      }
    }
    return { dirs: this.authDirs(uid, remaining) };
  }

  async jobs() {
    let count = 0;
    for (const instance of this.instances.values()) {
      if (!instance.ready) continue;
      const result = await requestJobs(instance, this.cfg.prefix).then((response) => response.status === 200 ? response.jobs : []).catch(() => []);
      count += result.filter((job) => !['completed', 'failed', 'stopped', 'done', 'exited'].includes(String(job.status || job.state || '').toLowerCase())).length;
    }
    return count;
  }

  async shutdown(code = 0) {
    if (this.stopping) return;
    this.stopping = true;
    if (this.control?.listening) this.control.close();
    if (this.proxy) this.proxy.kill('SIGTERM');
    const results = await Promise.allSettled([...this.instances.values()].map((instance) => this.stopInstance(instance)));
    if (results.some((r) => r.status === 'rejected')) code = 1;
    if (this.proxy && this.proxy.exitCode === null && this.proxy.signalCode === null) this.proxy.kill('SIGKILL');
    for (const filename of [this.ownsGateway && this.cfg.socket, this.ownsControl && this.cfg.controlSocket].filter(Boolean)) {
      try { fs.unlinkSync(filename); } catch (e) { if (e.code !== 'ENOENT') code = 1; }
    }
    process.exit(code);
  }

  async run() {
    if (MY_UID <= 0) throw new Error('package user required');
    protectedPath(process.execPath);
    protectedPath(this.cfg.bin);
    protectedPath(this.cfg.npmrc);
    for (const file of ['supervisor.js', 'proxy-bootstrap.js', 'proxy.js', 'user-launch.js', 'user-bootstrap.js', 'trim-web-app.js']) protectedPath(path.join(__dirname, file));
    if (this.cfg.nodeBinDir) protectedPath(this.cfg.nodeBinDir);
    directory(this.cfg.users, 0o711);
    this.control = net.createServer((socket) => {
      socket.setTimeout(5000, () => socket.destroy());
      let input = '';
      socket.on('error', () => {});
      socket.on('data', async (chunk) => {
        input += chunk;
        if (input.length > 1024) { socket.destroy(); return; }
        if (!input.includes('\n')) return;
        socket.pause();
        try {
          const request = JSON.parse(input.trim());
          if (request.op === 'health') socket.end(JSON.stringify({ ok: true, ready: !this.stopping && !!this.proxyReady }) + '\n');
          else if (request.op === 'jobs') socket.end(JSON.stringify({ ok: true, count: await this.jobs() }) + '\n');
          else if (request.op === 'stop') { socket.end('{"ok":true}\n'); void this.shutdown(); }
          else socket.end('{"ok":false}\n');
        } catch { socket.end('{"ok":false}\n'); }
      });
    });
    await new Promise((resolve, reject) => { this.control.once('error', reject); this.control.listen(this.cfg.controlSocket, resolve); });
    this.ownsControl = true;
    fs.chmodSync(this.cfg.controlSocket, 0o600);
    try { fs.lstatSync(this.cfg.socket); throw new Error('gateway socket already exists'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    this.ownsGateway = true;
    this.proxy = fork(path.join(__dirname, 'proxy-bootstrap.js'), [], {
      env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', GW_SOCK: this.cfg.socket, CB_BASE_PATH: this.cfg.prefix,
        CB_PACKAGE_UID: String(this.cfg.packageUid), CB_PACKAGE_GID: String(this.cfg.packageGid),
        CB_PACKAGE_GROUP_GID: PACKAGE_GID === null ? '' : String(PACKAGE_GID),
        CB_ALLOWED_ORIGINS: this.cfg.allowedOrigins || '' },
      execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    this.proxy.on('message', async (request) => {
      if (!request || typeof request !== 'object') return;
      if (request.op === 'ready') { this.proxyReady = true; return; }
      if (typeof request.id !== 'string' || request.id.length > 80) return;
      let response, connection;
      try {
        if (request.op === 'status') response = { ready: !this.stopping };
        else if (request.op === 'stop-user' && validUid(request.uid)) {
          await this.stopUser(request.uid);
          response = { stopped: true };
        } else if (request.op === 'authorizations' && validUid(request.uid)) {
          response = await this.getAuthorizations(request.uid);
        } else if (request.op === 'put-authorizations' && validUid(request.uid)) {
          response = await this.putAuthorizations(request.uid, request.dirs);
        } else if (['ensure', 'connect'].includes(request.op) && validUid(request.uid)) {
          response = await this.ensure(request.uid);
          if (request.op === 'connect') {
            const instance = this.instances.get(request.uid);
            connection = await checkedSocket(instance);
            if (this.stopping || !instance.ready || response.instance.generation !== instance.generation) throw new Error('instance changed');
          }
        } else throw Object.assign(new Error('invalid operation'), { status: 403 });
        if (this.proxy.connected) {
          if (connection) this.proxy.send({ id: request.id, ok: true, ...response }, connection, (error) => { if (error) connection.destroy(); });
          else this.proxy.send({ id: request.id, ok: true, ...response });
        } else if (connection) connection.destroy();
      } catch (e) {
        if (connection) connection.destroy();
        console.error(`gateway op=${request.op} uid=${request.uid || ''} failed status=${e.status || 503} expose=${!!e.expose} message=${JSON.stringify(e.message || '')}`);
        if (this.proxy.connected) this.proxy.send({ id: request.id, ok: false, status: e.status || 503, error: e.expose ? e.message : (e.status === 403 ? e.message : 'user instance unavailable') });
      }
    });
    this.proxy.once('exit', () => { if (!this.stopping) void this.shutdown(1); });
    this.proxy.once('error', () => void this.shutdown(1));
    process.on('SIGTERM', () => void this.shutdown());
    process.on('SIGINT', () => void this.shutdown());
    const fatal = () => { console.error('supervisor: fatal runtime error; stopping managed instances'); void this.shutdown(1); };
    process.on('uncaughtException', fatal);
    process.on('unhandledRejection', fatal);
  }
}

async function main() {
  const data = protectedPath(process.env.CB_DATA_DIR || '');
  if (MY_UID <= 0) throw new Error('supervisor requires package user');
  const { stdout } = await exec('/usr/bin/getent', ['passwd', String(MY_UID)], { timeout: 5000, maxBuffer: 8192, env: { PATH: '/usr/bin:/bin' } });
  const fields = stdout.trim().split(':');
  const accountGid = Number(fields[3]);
  if (fields.length !== 7 || !validUid(fields[2]) || fields[2] !== String(MY_UID)
      || !/^[1-9][0-9]*$/.test(fields[3]) || !Number.isSafeInteger(accountGid) || accountGid < 1 || accountGid >= 4294967295
      || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*\$?$/.test(fields[0])) throw new Error('invalid package account');
  // fnOS runs apps with the dedicated package group as effective gid; accept either that or the passwd primary gid.
  if (MY_GID !== accountGid && (PACKAGE_GID === null || MY_GID !== PACKAGE_GID)) throw new Error('invalid package group');
  ACCOUNT_GID = accountGid;
  const cfg = {
    users: path.join(data, 'users'), socket: process.env.GW_SOCK, controlSocket: process.env.CB_CONTROL_SOCK,
    bin: process.env.CB_BIN, prefix: process.env.CB_BASE_PATH || '/app/codebuddy',
    packageName: fields[0], packageUid: fields[2], packageGid: accountGid,
    nodeBinDir: process.env.CB_NODE_BIN_DIR || '', npmrc: process.env.CB_NPMRC || '', perm: process.env.CB_PERM || 'acceptEdits',
    retention: Number(process.env.CB_RETENTION_DAYS || 90), registry: process.env.CB_NPM_REGISTRY || 'https://mirrors.cloud.tencent.com/npm/',
    allowedOrigins: process.env.CB_ALLOWED_ORIGINS || '',
    sandbox: process.env.CB_SANDBOX === '1', grace: Number(process.env.CB_STOP_GRACE_MS || 20000),
    trimSocket: process.env.CB_TRIM_API_SOCKET || TRIM_API_SOCKET,
  };
  if (!cfg.socket || !cfg.controlSocket || !cfg.bin || !cfg.npmrc || !path.isAbsolute(cfg.npmrc) || path.basename(cfg.npmrc) !== 'npmrc'
    || !cfg.nodeBinDir || !path.isAbsolute(cfg.nodeBinDir)
    || path.basename(cfg.socket) !== 'app.sock'
    || cfg.controlSocket !== path.join(data, 'control.sock')) throw new Error('invalid supervisor configuration');
  cfg.socket = path.join(protectedPath(path.dirname(cfg.socket)), 'app.sock');
  const npmrcStat = fs.lstatSync(cfg.npmrc);
  if (!npmrcStat.isFile() || npmrcStat.isSymbolicLink()) throw new Error('invalid npmrc');
  cfg.npmrc = protectedPath(cfg.npmrc);
  if (!['auto', 'acceptEdits', 'default', 'bypassPermissions'].includes(cfg.perm)) throw new Error('invalid permission mode');
  const supervisor = new Supervisor(cfg);
  const token = process.env.TRIM_API_TOKEN;
  console.error(`supervisor: starting token=${typeof token === 'string' && token ? `present(len=${token.length})` : 'missing'} trimSocket=${cfg.trimSocket}`);
  try { await supervisor.run(); } catch (error) {
    console.error(`supervisor: ${error.message}`);
    await supervisor.shutdown(1);
  }
}

if (require.main === module) main().catch((error) => { console.error(`supervisor: ${error.message}`); process.exit(1); });
module.exports = { validUid, parseGid, parseAccount, trustedStat, protectedPath, normalizeAuthPath, prepareUser, instanceEnv, peerInode, Supervisor };
