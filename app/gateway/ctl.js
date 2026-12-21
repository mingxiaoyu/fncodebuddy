#!/usr/bin/env node
'use strict';
// 通过 proxy 的 Unix Socket 做健康检查/查询，避免依赖 curl。
// 用法：ctl.js <socket> health|jobs
const http = require('node:http');
const [sock, cmd] = process.argv.slice(2);
if (!sock || !cmd) { console.error('usage: ctl.js <socket> health|jobs'); process.exit(2); }

const routes = {
  health: { path: '/__fnos/health', headers: {} },
  jobs: {
    path: '/app/codebuddy/api/v1/jobs',
    headers: { 'x-trim-isadmin': 'true', 'x-codebuddy-request': '1' },
  },
};
const route = routes[cmd];
if (!route) { console.error(`unknown command ${cmd}`); process.exit(2); }

const req = http.request({ socketPath: sock, path: route.path, headers: { host: 'localhost', ...route.headers }, timeout: 5000 }, (res) => {
  let body = '';
  res.on('data', (c) => (body += c));
  res.on('end', () => {
    if (res.statusCode !== 200) process.exit(1);
    if (cmd === 'jobs') {
      try {
        const jobs = (JSON.parse(body).data || {}).jobs || [];
        const running = jobs.filter((j) => !['completed', 'failed', 'stopped', 'done', 'exited'].includes(String(j.status || j.state || '').toLowerCase()));
        console.log(String(running.length));
      } catch { console.log('0'); }
    }
    process.exit(0);
  });
});
req.on('error', () => process.exit(1));
req.on('timeout', () => { req.destroy(); process.exit(1); });
req.end();