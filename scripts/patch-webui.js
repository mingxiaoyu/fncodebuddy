'use strict';
// 对上游 @tencent-ai/codebuddy-code 做运行期行为补丁：
// - Web UI 界面语言默认值从"跟随浏览器"改为中文；
// - 浏览器预览探测使用桌面 Chrome UA；
// - daemon 汇总 worker 指标时复用同一网关密码，修复监控页 worker 卡片 "HTTP 401"。
// 用户手动切换语言后，由身份 bootstrap 隔离非敏感偏好缓存。
// 上游代码变化导致匹配不到时直接失败，避免悄悄丢失补丁。
//
// 用法：node scripts/patch-webui.js <codebuddy-code 包目录>
const fs = require('node:fs');
const path = require('node:path');

const pkgDir = process.argv[2];
if (!pkgDir) { console.error('usage: node scripts/patch-webui.js <package dir>'); process.exit(2); }

const assets = path.join(pkgDir, 'dist', 'web-ui', 'assets');
if (!process.argv.includes('--identity-only')) {
const files = fs.readdirSync(assets).filter((f) => /^use-i18n-.*\.js$/.test(f));
if (files.length !== 1) { console.error(`期望恰好 1 个 use-i18n-*.js，实际 ${files.length}`); process.exit(1); }

const file = path.join(assets, files[0]);
const src = fs.readFileSync(file, 'utf8');
// ds(): 读取 localStorage 的 codebuddy-locale，没有则返回默认值
const re = /(\[`zh`,`en`,`system`\]\.includes\(\w+\)\)return \w+\}\}catch\{\}return)`system`/g;
const n = (src.match(re) || []).length;
if (n !== 1) { console.error(`默认语言补丁需要恰好匹配 1 处，实际 ${n}（上游代码可能已变化）`); process.exit(1); }

fs.writeFileSync(file, src.replace(re, '$1`zh`'));
console.log(`patched ${files[0]}: 默认界面语言 system -> zh`);

// 浏览器预览探测（/api/v1/browser-preview/probe）上游用 UA "CodeBuddy-BrowserPreview/1.0" 请求目标站点；
// 部分站点（如百度）只对该 UA 返回 CSP frame-ancestors，导致误判 frame-blocked，
// 而真实 iframe 用桌面 Chrome UA 时并不被拦。统一改成常见 Chrome UA，与真实浏览器保持一致。
const BROWSER_PREVIEW_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
const marker = '"User-Agent":"CodeBuddy-BrowserPreview/1.0"';
const replacement = `"User-Agent":"${BROWSER_PREVIEW_UA}"`;
for (const name of ['codebuddy-headless.js', 'codebuddy-lite-wb.mjs', 'codebuddy.js']) {
  const filePath = path.join(pkgDir, 'dist', name);
  const bundle = fs.readFileSync(filePath, 'utf8');
  const hits = bundle.split(marker).length - 1;
  if (hits !== 1) {
    console.error(`${name}: 浏览器预览 probe UA 补丁需要恰好匹配 1 处，实际 ${hits}（上游代码可能已变化）`);
    process.exit(1);
  }
  fs.writeFileSync(filePath, bundle.replace(marker, replacement));
  console.log(`patched ${name}: browser preview probe UA -> Chrome`);
}

// daemon 调每个 worker 的 /api/v1/metrics?local=true 时，只使用注册文件里的 password；
// 本地上游 worker 自动注册不写 password，导致请求缺 Authorization，被 worker 的
// GatewayAuth 拒绝并返回 401，监控页 worker 卡片显示"异常 / HTTP 401"。
// 这里在该密码缺失时，对回环地址的 worker 回退使用进程继承的网关密码。
const METRICS_AUTH_RE =
  /(\w+)=\(0,(\w+)\.Cv\)\(\);(\w+)\.password&&\(\1\.Authorization=`Bearer \$\{\3\.password\}`\);/g;
for (const name of ['codebuddy-headless.js', 'codebuddy-lite-wb.mjs', 'codebuddy.js']) {
  const filePath = path.join(pkgDir, 'dist', name);
  const bundle = fs.readFileSync(filePath, 'utf8');
  const hits = (bundle.match(METRICS_AUTH_RE) || []).length;
  if (hits !== 5) {
    console.error(`${name}: worker 代理/指标认证补丁需要恰好匹配 5 处，实际 ${hits}（上游代码可能已变化）`);
    process.exit(1);
  }
  const patched = bundle.replace(METRICS_AUTH_RE, (_, headersVar, modVar, workerVar) => {
    const fallback =
      `(process.env.CODEBUDDY_GATEWAY_PASSWORD&&` +
      `/^http:\\/\\/(?:127\\.0\\.0\\.1|localhost|\\[::1\\]):\\d+\\/?$/.test(${workerVar}.url)&&` +
      'process.env.CODEBUDDY_GATEWAY_PASSWORD)';
    const secret = `${workerVar}.password||${fallback}`;
    return (
      `${headersVar}=(0,${modVar}.Cv)();(${secret})&&(` +
      `${headersVar}.Authorization=\`Bearer \${${secret}}\`);`
    );
  });
  fs.writeFileSync(filePath, patched);
  console.log(`patched ${name}: worker metrics auth falls back to gateway password`);
}

}

const webUI = path.join(pkgDir, 'dist', 'web-ui');
const htmlFile = path.join(webUI, 'index.html');
const html = fs.readFileSync(htmlFile, 'utf8');
const moduleScript = /<script\b(?=[^>]*\btype=["']module["'])(?=[^>]*\bsrc=["']([^"']+)["'])[^>]*>\s*<\/script>/g;
const entries = [...html.matchAll(moduleScript)];
if (entries.length !== 1 || !/^\/assets\/[A-Za-z0-9_.-]+\.js$/.test(entries[0][1])) {
  throw new Error('Identity gate requires exactly one known upstream module entry');
}
// The sole IDB consumer is MCP UI resource contents (text/blob), which has an existing memory fallback.
let databaseConsumers = 0;
for (const name of fs.readdirSync(assets).filter(name => name.endsWith('.js'))) {
  const bundle = fs.readFileSync(path.join(assets, name), 'utf8');
  const operations = [...bundle.matchAll(/\bindexedDB\s*(?:\.\s*(?:open|deleteDatabase)|\[)/g)];
  if (!operations.length) continue;
  if (!/^index-.*\.js$/.test(name) || operations.length !== 1 || !bundle.includes('`mcp-ui-cache`')
      || !bundle.includes('[McpUi] IndexedDB unavailable, using memory cache only:')) {
    throw new Error(`${name}: new IndexedDB usage requires isolation review`);
  }
  databaseConsumers++;
}
if (databaseConsumers !== 1) throw new Error('Expected exactly one audited MCP UI IndexedDB consumer');
const qrAssets = fs.readdirSync(assets).filter(name => name.endsWith('.js')).filter(name => {
  const bundle = fs.readFileSync(path.join(assets, name), 'utf8');
  return bundle.includes('getSymbolTotalCodewords')
    && bundle.includes('getBestVersionForData')
    && /export default\b/.test(bundle);
});
if (qrAssets.length !== 1) {
  throw new Error(`Expected exactly one upstream QR encoder asset, found ${qrAssets.length} (${qrAssets.join(', ')})`);
}
const gated = html.replace(moduleScript,
    `<script src="/__fnos/user-bootstrap.js" data-entry="${entries[0][1]}" data-qr="/assets/${qrAssets[0]}"></script>`)
  .replace(/<link\b(?=[^>]*\brel=["']modulepreload["'])[^>]*>/g, '');
fs.writeFileSync(htmlFile, gated);
console.log(`patched index.html: identity bootstrap gates all upstream modules; audited IndexedDB usage; mobile login QR asset ${qrAssets[0]}`);