'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

function parseGid(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) return null;
  const gid = Number(value);
  return Number.isSafeInteger(gid) && gid < 4294967295 ? gid : null;
}

function main() {
  if (!process.send) throw new Error('supervisor IPC required');
  const uid = Number(process.env.CB_PACKAGE_UID);
  const gid = Number(process.env.CB_PACKAGE_GID);
  const packageGid = parseGid(process.env.CB_PACKAGE_GROUP_GID || '');
  const socketPath = process.env.GW_SOCK;
  const gidOk = process.getgid() === gid || (packageGid !== null && process.getgid() === packageGid);
  if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(gid) || gid <= 0
      || process.getuid() !== uid || !gidOk
      || !socketPath || !path.isAbsolute(socketPath) || path.basename(socketPath) !== 'app.sock') throw new Error('invalid proxy bootstrap');
  const directory = fs.lstatSync(path.dirname(socketPath));
  if (!directory.isDirectory() || directory.isSymbolicLink()
      || (directory.uid !== 0 && directory.uid !== uid)
      || (directory.mode & 0o002) !== 0
      || ((directory.mode & 0o020) !== 0 && directory.gid !== 0 && directory.gid !== packageGid)) {
    throw new Error('unprotected gateway directory');
  }
  const listener = net.createServer({ pauseOnConnect: true });
  listener.on('error', () => process.exit(1));
  listener.listen(socketPath, () => {
    fs.chmodSync(socketPath, 0o660);
    delete process.env.CB_PACKAGE_UID;
    delete process.env.CB_PACKAGE_GID;
    delete process.env.CB_PACKAGE_GROUP_GID;
    // No business modules or connection callbacks execute before listener readiness.
    require('./proxy.js').attach(listener);
    process.send({ op: 'ready' });
  });
}

try { main(); } catch (error) { console.error(`proxy bootstrap: ${error.message}`); process.exit(1); }
