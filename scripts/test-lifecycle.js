#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const ctl = path.join(root, 'app/gateway/ctl.js');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fncodebuddy-lifecycle-'));
let serial = 0;
async function runControl(op, response, expectedCode, expectedOut = '') {
  const sock = process.platform === 'win32' ? `\\\\.\\pipe\\fncodebuddy-lifecycle-${process.pid}-${serial++}` : path.join(temp, `${serial++}.sock`);
  const server = net.createServer(client => {
    let input = '';
    client.on('error', () => {});
    client.on('data', chunk => {
      input += chunk;
      if (!input.includes('\n')) return;
      assert.deepEqual(JSON.parse(input.trim()), { op });
      client.end(`${typeof response === 'string' ? response : JSON.stringify(response)}\n`);
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(sock, resolve); });
  try {
    const child = spawn(process.execPath, [ctl, sock, op]);
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.resume();
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    assert.equal(code, expectedCode, `${op} exit`);
    assert.equal(out.trim(), expectedOut, `${op} output`);
  } finally { await new Promise(resolve => server.close(resolve)); }
}
(async () => {
  try {
    await runControl('health', { ok: true, ready: true }, 0);
    await runControl('health', { ok: true, ready: false }, 1);
    await runControl('jobs', { ok: true, count: 3 }, 0, '3');
    await runControl('jobs', { ok: true, count: -1 }, 1);
    await runControl('jobs', { ok: true, count: '3' }, 1);
    await runControl('jobs', 'invalid JSON', 1);
    await runControl('stop', { ok: true }, 0);
    const source = fs.readFileSync(ctl, 'utf8');
    assert(!source.includes('x-trim-isadmin'), 'control client must not impersonate admin');
    const main = fs.readFileSync(path.join(root, 'cmd/main'), 'utf8');
    assert(!/pkill|kill -KILL|runuser/.test(main), 'no global kill or package supervisor');
    assert(main.includes('env -i') && main.includes('"$NODE_BIN" "$SUPERVISOR_JS"'), 'clean fixed supervisor launch');
    const bash = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || '', 'Programs/Git/bin/bash.exe') : '/bin/bash';
    if (fs.existsSync(bash)) {
      const stop = main.slice(main.indexOf('stop() {'), main.indexOf('\nstatus() {'));
      const script = `set -eu\ncb_prepare_code() { return 0; }\ncb_prepare_data() { return 0; }\ncb_running() { return 1; }\ncb_log() { :; }\nfail() { return 1; }\nkill() { return 1; }\nPID_FILE="$1/stale.pid"\nCONTROL_SOCK="$1/stale.sock"\nSOCK="$1/app.sock"\n${stop}\nprintf '999999999\\n' > "$PID_FILE"\nstop\n[ ! -e "$PID_FILE" ]\nprintf '999999999\\n' > "$PID_FILE"\ntouch "$CONTROL_SOCK"\nif stop; then exit 1; fi\n[ -f "$PID_FILE" ]\nrm -f "$CONTROL_SOCK" "$PID_FILE"\n`;
      const stale = spawnSync(bash, ['-c', script, 'test', temp.replace(/\\/g, '/')], { encoding: 'utf8' });
      assert.equal(stale.status, 0, stale.stderr || stale.stdout);
    } else console.log('SKIP: Bash unavailable for stale-PID recovery branch test');
    assert.match(fs.readFileSync(path.join(root, 'manifest'), 'utf8'), /^install_dep_apps=nodejs_v24$/m, 'uses fnOS Node.js v24 dependency');
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'config/privilege'), 'utf8')).defaults['run-as'], 'package');
    JSON.parse(fs.readFileSync(path.join(root, 'wizard/uninstall'), 'utf8'));
    const uninstall = fs.readFileSync(path.join(root, 'cmd/uninstall_callback'), 'utf8');
    const embedded = uninstall.split("<<'NODE'\n")[1].split('\nNODE')[0];
    const syntax = spawnSync(process.execPath, ['--check'], { input: embedded, encoding: 'utf8' });
    assert.equal(syntax.status, 0, syntax.stderr);
    assert(embedded.includes('O_NOFOLLOW') && embedded.includes('/proc/self/fd/'), 'descriptor-anchored cleanup');
    assert(!embedded.includes('copyFile'), 'no root credential copying');
    console.log('OK: lifecycle control protocol, fail-closed responses and embedded cleanup syntax');
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
})().catch(err => { console.error(err); process.exitCode = 1; });
