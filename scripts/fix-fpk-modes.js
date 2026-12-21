'use strict';
// 修复 Windows 版 fnpack 产出的 fpk：它会把所有文件写成 0666，导致 cmd/* 与 node 在设备上不可执行。
// 重写 tar 头里的权限位，重新压缩 app.tgz，并同步 manifest 里的 checksum（= app.tgz 的 MD5）。
// 仅用于本地无签名调试包；签名包必须在 Linux CI 里构建，不能事后改动。
//
// 用法：node scripts/fix-fpk-modes.js <fpk>
const fs = require('node:fs');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/fix-fpk-modes.js <fpk>'); process.exit(2); }

const cstr = (buf, off, len) => buf.toString('utf8', off, off + len).replace(/\0[\s\S]*$/, '');
const octal = (buf, off, len) => parseInt(cstr(buf, off, len).trim() || '0', 8);
const writeOctal = (buf, off, len, val) => buf.write(val.toString(8).padStart(len - 1, '0') + '\0', off, 'latin1');

function fixChecksum(h) {
  h.fill(0x20, 148, 156);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
}

function parsePax(data) {
  const out = {};
  let pos = 0;
  const s = data.toString('utf8');
  const bytes = Buffer.from(s, 'utf8');
  while (pos < bytes.length) {
    const sp = bytes.indexOf(0x20, pos);
    if (sp < 0) break;
    const len = parseInt(bytes.toString('latin1', pos, sp), 10);
    if (!len) break;
    const rec = bytes.toString('utf8', sp + 1, pos + len - 1);
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    pos += len;
  }
  return out;
}

// 逐个产出"逻辑条目"（含其前置的 PAX / GNU 长名头）。
function* walk(tar) {
  let off = 0;
  let start = 0;
  let longName = null;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) return;
    const type = String.fromCharCode(h[156] || 48);
    const size = octal(h, 124, 12);
    const dataOff = off + 512;
    const next = dataOff + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      const p = parsePax(tar.subarray(dataOff, dataOff + size));
      if (p.path) longName = p.path;
    } else if (type === 'L') {
      longName = cstr(tar, dataOff, size);
    } else if (type === 'g') {
      // 全局 PAX 头，忽略
    } else {
      let name = longName;
      if (name === null) {
        name = cstr(h, 0, 100);
        const prefix = cstr(h, 345, 155);
        if (prefix) name = `${prefix}/${name}`;
      }
      yield { start, off, type, name: name.replace(/^\.\//, ''), size, dataOff, next };
      longName = null;
      start = next;
      off = next;
      continue;
    }
    off = next;
  }
}

function setMode(tar, e, execFn) {
  const h = tar.subarray(e.off, e.off + 512);
  if (e.type === '5') writeOctal(h, 100, 8, 0o755);
  else if (e.type === '0' || e.type === '\0') writeOctal(h, 100, 8, execFn(e.name) ? 0o755 : 0o644);
  else return;
  fixChecksum(h);
}

// 内层 app.tgz：整体 0755（仅是权限位，对 node_modules 无害）
function fixInner(gz) {
  const tar = zlib.gunzipSync(gz);
  let n = 0;
  for (const e of walk(tar)) { setMode(tar, e, () => true); n++; }
  console.log(`inner app.tgz: ${n} entries fixed`);
  return zlib.gzipSync(tar, { level: 6 });
}

const outer = zlib.gunzipSync(fs.readFileSync(file));
const chunks = [];
let newAppMd5 = null;
let manifestIdx = -1;

for (const e of walk(outer)) {
  if (e.start < e.off) chunks.push(outer.subarray(e.start, e.off));
  const h = Buffer.from(outer.subarray(e.off, e.off + 512));
  let data = outer.subarray(e.dataOff, e.dataOff + e.size);

  if (e.type === '0' || e.type === '\0') {
    if (e.name === 'app.tgz') {
      data = fixInner(data);
      newAppMd5 = crypto.createHash('md5').update(data).digest('hex');
      writeOctal(h, 124, 12, data.length);
    }
    writeOctal(h, 100, 8, e.name.startsWith('cmd/') ? 0o755 : 0o644);
  } else if (e.type === '5') {
    writeOctal(h, 100, 8, 0o755);
  }
  fixChecksum(h);

  if (e.name === 'manifest') manifestIdx = chunks.length;
  chunks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
}
chunks.push(Buffer.alloc(1024));

if (newAppMd5 === null) throw new Error('fpk 中没有 app.tgz');
if (manifestIdx < 0) throw new Error('fpk 中没有 manifest');
const mf = chunks[manifestIdx + 1].toString('utf8');
if (!/^checksum\s*=\s*[0-9a-f]{32}\s*$/m.test(mf)) throw new Error('manifest 中没有 checksum 行');
const mfNew = Buffer.from(mf.replace(/^(checksum\s*=\s*)[0-9a-f]{32}(\s*)$/m, `$1${newAppMd5}$2`), 'utf8');
if (mfNew.length !== chunks[manifestIdx + 1].length) throw new Error('manifest 长度变化');
chunks[manifestIdx + 1] = mfNew;

const tmp = `${file}.tmp`;
fs.writeFileSync(tmp, zlib.gzipSync(Buffer.concat(chunks), { level: 6 }));
fs.renameSync(tmp, file);
console.log(`fixed ${file}; app.tgz md5=${newAppMd5}`);
