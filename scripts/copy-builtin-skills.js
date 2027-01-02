'use strict';
// 将仓库 docs/skills 下的技能复制为 WorkBuddy Code CLI 的内置默认技能（bundled skills）。
//
// 用法: node scripts/copy-builtin-skills.js <repoRoot> <codebuddyCodeDir>
const fs = require('node:fs');
const path = require('node:path');

const [rootArg, codebuddyDirArg] = process.argv.slice(2);
if (!rootArg || !codebuddyDirArg) {
    console.error('usage: node scripts/copy-builtin-skills.js <repoRoot> <codebuddyCodeDir>');
    process.exit(2);
}

const sourceRoot = path.join(rootArg, 'docs', 'skills');
const targetRoot = path.join(codebuddyDirArg, 'builtin', 'skills');

if (!fs.existsSync(sourceRoot) || !fs.statSync(sourceRoot).isDirectory()) {
    console.error(`default skills directory not found: ${sourceRoot}`);
    process.exit(1);
}

const skills = fs.readdirSync(sourceRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

if (!skills.length) {
    console.error(`default skills directory is empty: ${sourceRoot}`);
    process.exit(1);
}

for (const name of skills) {
    const source = path.join(sourceRoot, name);
    const skillFile = path.join(source, 'SKILL.md');
    if (!fs.existsSync(skillFile) || !fs.statSync(skillFile).isFile()) {
        console.error(`default skill "${name}" is missing SKILL.md`);
        process.exit(1);
    }
    const target = path.join(targetRoot, name);
    if (fs.existsSync(target)) {
        console.error(`default skill "${name}" conflicts with an existing builtin skill`);
        process.exit(1);
    }
    fs.mkdirSync(targetRoot, { recursive: true });
    // 解引用符号链接，确保 payload.tar.gz 中只包含普通文件与目录。
    fs.cpSync(source, target, { recursive: true, dereference: true });
}

console.log(`builtin skills: ${skills.length} -> ${targetRoot}`);
