'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

function cliEnvironment(input) {
  const home = path.join(input.CB_INSTANCE_ROOT, 'home');
  const nodeBinDir = input.CB_NODE_BIN_DIR || path.dirname(process.execPath);
  const dirs = [nodeBinDir, path.join(input.CB_INSTANCE_ROOT, 'npm-global', 'bin')].filter(Boolean).join(':');
  return {
    HOME: home, USER: input.CB_RUN_USERNAME, LOGNAME: input.CB_RUN_USERNAME, SHELL: '/bin/bash',
    PATH: `${dirs}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`, LANG: 'C.UTF-8', TERM: 'xterm-256color',
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CACHE_HOME: path.join(input.CB_INSTANCE_ROOT, 'cache'), TMPDIR: path.join(input.CB_INSTANCE_ROOT, 'tmp'),
    NPM_CONFIG_USERCONFIG: input.CB_NPMRC,
    NPM_CONFIG_CACHE: path.join(input.CB_INSTANCE_ROOT, 'cache', 'npm'),
    NPM_CONFIG_PREFIX: path.join(input.CB_INSTANCE_ROOT, 'npm-global'),
    NPM_CONFIG_REGISTRY: input.CB_NPM_REGISTRY, npm_config_registry: input.CB_NPM_REGISTRY,
    CODEBUDDY_CONFIG_DIR: path.join(home, '.codebuddy'),
    CODEBUDDY_AUTH_FILE_PATH: path.join(home, '.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth'),
    CODEBUDDY_NODE_BIN: process.execPath, CODEBUDDY_SHELL_PREPEND_PATH: dirs,
    CODEBUDDY_FORCE_HEADLESS_BUNDLE: '1', CODEBUDDY_SESSION_KIND: 'daemon',
    CODEBUDDY_GATEWAY_AUTH: 'password', CODEBUDDY_GATEWAY_PASSWORD: input.CODEBUDDY_GATEWAY_PASSWORD,
    DISABLE_AUTOUPDATER: '1',
    ...(Number(input.CB_RETENTION_DAYS) <= 0 ? { CODEBUDDY_SESSION_HISTORY_CLEANUP: '0' } : {}),
  };
}

function args(input) {
  const settings = { autoUpdates: false, sandbox: { enabled: input.CB_SANDBOX === '1' } };
  if (Number(input.CB_RETENTION_DAYS) > 0) settings.cleanupPeriodDays = Number(input.CB_RETENTION_DAYS);
  return [input.CB_BIN, '--serve', '--host', '127.0.0.1', '--port', input.CB_PORT,
    '--base-path', input.CB_BASE_PATH, '--auth', 'password', '--agent', 'cli',
    '--permission-mode', input.CB_PERM, '--settings', JSON.stringify(settings)];
}

function waitFor(child) {
  process.on('SIGTERM', () => { if (!child.killed) child.kill('SIGTERM'); });
  process.on('SIGINT', () => { if (!child.killed) child.kill('SIGTERM'); });
  child.once('error', () => process.exit(1));
  child.once('exit', (code) => process.exit(code || 0));
}

function main() {
  process.umask(0o077);
  const input = process.env;
  if (!input.CB_INSTANCE_ROOT || !path.isAbsolute(input.CB_INSTANCE_ROOT) || !input.CB_BIN || !path.isAbsolute(input.CB_BIN)
      || !input.CB_NPMRC || !path.isAbsolute(input.CB_NPMRC)
      || !input.CB_NODE_BIN_DIR || !path.isAbsolute(input.CB_NODE_BIN_DIR)) {
    throw new Error('invalid package launch environment');
  }
  const env = cliEnvironment(input);
  const auth = env.CODEBUDDY_AUTH_FILE_PATH;
  fs.mkdirSync(path.dirname(auth), { recursive: true, mode: 0o700 });
  const log = path.join(input.CB_INSTANCE_ROOT, 'logs', 'codebuddy.log');
  const out = fs.openSync(log, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
  try {
    const child = spawn(process.execPath, args(input), { env, cwd: path.join(input.CB_INSTANCE_ROOT, 'workspace'), stdio: ['ignore', out, out] });
    waitFor(child);
  } finally { fs.closeSync(out); }
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(`user launch: ${error.message}`); process.exit(1); }
}
module.exports = { cliEnvironment, args };
