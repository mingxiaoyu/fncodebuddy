'use strict';
// 把 CodeBuddy Web UI 的界面语言默认值从"跟随浏览器"改为中文。
// 用户在设置里手动切换后，选择仍会保存在浏览器 localStorage（codebuddy-locale）并优先生效。
// 上游代码变化导致匹配不到时直接失败，避免悄悄丢失补丁。
//
// 用法：node scripts/patch-webui.js <codebuddy-code 包目录>
const fs = require('node:fs');
const path = require('node:path');

const pkgDir = process.argv[2];
if (!pkgDir) { console.error('usage: node scripts/patch-webui.js <package dir>'); process.exit(2); }

const assets = path.join(pkgDir, 'dist', 'web-ui', 'assets');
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