#!/usr/bin/env node
'use strict';
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const [sock, cmd] = process.argv.slice(2);
if (!sock || !['health', 'jobs', 'stop'].includes(cmd)) {
  console.error('usage: ctl.js <socket> health|jobs|stop');
  process.exit(2);
}

if (cmd === 'health' && path.basename(sock) === 'app.sock') {
  const req = http.request({ socketPath: sock, path: '/__fnos/health', headers: { host: 'localhost' }, timeout: 5000 }, (res) => {
    res.resume();
    res.on('end', () => process.exit(res.statusCode === 200 ? 0 : 1));
    res.on('error', () => process.exit(1));
  });
  req.on('error', () => process.exit(1));
  req.on('timeout', () => { req.destroy(); process.exit(1); });
  req.end();
} else {
  const client = net.createConnection({ path: sock });
  let body = '';
  client.setTimeout(5000);
  client.on('connect', () => client.write(`${JSON.stringify({ op: cmd })}\n`));
  client.on('data', (chunk) => {
    body += chunk;
    if (body.length > 65536) { client.destroy(); process.exit(1); }
    const end = body.indexOf('\n');
    if (end < 0) return;
    try {
      const response = JSON.parse(body.slice(0, end));
      if (response.ok !== true) process.exit(1);
      if (cmd === 'health' && response.ready !== true) process.exit(1);
      if (cmd === 'jobs') {
        if (!Number.isSafeInteger(response.count) || response.count < 0) process.exit(1);
        console.log(String(response.count));
      }
      client.destroy();
      process.exit(0);
    } catch { process.exit(1); }
  });
  client.on('error', () => process.exit(1));
  client.on('timeout', () => { client.destroy(); process.exit(1); });
  client.on('end', () => process.exit(1));
}
