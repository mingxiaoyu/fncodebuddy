'use strict';
// 将 stage/app/codebuddy 打包为 payload.tar.gz，供 install/upgrade 时在设备上解压。
// 避免 app-center 在 install/info 扫描 app.tgz 内上万个小文件触发网关 30s 超时。
//
// 用法: node scripts/pack-runtime-payload.js <appDir> <outFile>
const fs = require('node:fs');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const appDir = process.argv[2];
const outFile = process.argv[3];
if (!appDir || !outFile) {
    console.error('usage: node scripts/pack-runtime-payload.js <appDir> <outFile>');
    process.exit(2);
}

const tmpTar = `${outFile}.tar`;
const tar = spawnSync('tar', ['-cf', tmpTar, '-C', appDir, 'codebuddy'], { encoding: 'utf8' });
if (tar.status !== 0) {
    console.error(tar.stderr || 'tar failed');
    process.exit(1);
}

const cstr = (buf, off, len) => buf.toString('utf8', off, off + len).replace(/\0[\s\S]*$/, '');
const octal = (buf, off, len) => parseInt(cstr(buf, off, len).trim() || '0', 8);
const writeOctal = (buf, off, len, val) => buf.write(val.toString(8).padStart(len - 1, '0') + '\0', off, 'latin1');

function fixChecksum(h) {
    h.fill(0x20, 148, 156);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += h[i];
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
}

const tarBuf = fs.readFileSync(tmpTar);
fs.unlinkSync(tmpTar);
let off = 0;
let entries = 0;
while (off + 512 <= tarBuf.length) {
    const h = tarBuf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const type = String.fromCharCode(h[156] || 48);
    const size = octal(h, 124, 12);
    const dataOff = off + 512;
    const next = dataOff + Math.ceil(size / 512) * 512;
    // 只允许普通文件和目录；payload 内不应有符号链接/硬链接，避免 cb_prepare_code 拒绝。
    if (type === '5' || type === '0' || type === '\0') {
        writeOctal(h, 100, 8, 0o755);
        fixChecksum(h);
        entries++;
    } else if (type === 'x' || type === 'g' || type === 'L' || type === 'K') {
        // 扩展头/长文件名头，原样保留。
    } else {
        throw new Error(`unsupported tar entry type "${type}" at offset ${off}`);
    }
    off = next;
}
if (!entries) throw new Error('payload tar is empty');
fs.writeFileSync(outFile, zlib.gzipSync(tarBuf, { level: 6 }));
console.log(`payload: ${entries} entries -> ${outFile} (${fs.statSync(outFile).size} bytes)`);
