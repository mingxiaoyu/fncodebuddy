#!/usr/bin/env bash
# 校验 fpk 产物。用法：verify-fpk.sh <fpk> <期望版本> [x86|arm]
set -euo pipefail
FPK="${1:?用法: verify-fpk.sh <fpk> <版本> [x86|arm]}"
VER="${2:?用法: verify-fpk.sh <fpk> <版本> [x86|arm]}"
PLATFORM="${3:-x86}"
case "$PLATFORM" in
    x86) NPM_CPU="x64";  OTHER_CPU="arm64"; EXPECT_MACHINE="0x3e" ;;
    arm) NPM_CPU="arm64"; OTHER_CPU="x64"; EXPECT_MACHINE="0xb7" ;;
    *) echo "ERROR: 未知平台 '$PLATFORM'（可选 x86 / arm）" >&2; exit 1 ;;
esac
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

# 先落盘再比对，避免 tar | grep -q 触发 SIGPIPE
tar -tzf "$FPK" > "$T/pkg.txt"
tar -tvzf "$FPK" > "$T/pkg-v.txt"
tar -xzf "$FPK" -C "$T" app.tgz manifest cmd config wizard
tar -tzf "$T/app.tgz" > "$T/app.txt"
tar -tvzf "$T/app.tgz" > "$T/app-v.txt"
tar -xzf "$T/app.tgz" -C "$T" payload.tar.gz
tar -tzf "$T/payload.tar.gz" > "$T/payload.txt"
tar -tvzf "$T/payload.tar.gz" > "$T/payload-v.txt"
mkdir -p "$T/payload"
tar -xzf "$T/payload.tar.gz" -C "$T/payload"

echo "-- 包结构"
for f in manifest app.tgz ICON.PNG ICON_256.PNG config/privilege config/resource wizard/install wizard/config wizard/uninstall; do
    grep -qx "$f" "$T/pkg.txt" || fail "缺少 $f"
done
for f in main _lib.sh install_init install_callback upgrade_init upgrade_callback \
         uninstall_init uninstall_callback config_init config_callback; do
    grep -qx "cmd/$f" "$T/pkg.txt" || fail "缺少 cmd/$f"
done
if grep -qx 'node/bin/node' "$T/payload.txt"; then fail "payload 不应内置 Node"; fi
for f in gateway/proxy.js gateway/ctl.js ui/config ui/images/icon_64.png payload.tar.gz; do
    grep -qx "$f" "$T/app.txt" || fail "app.tgz 缺少 $f"
done
for f in codebuddy/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy \
         codebuddy/node_modules/@tencent-ai/codebuddy-code/dist/codebuddy-headless.js; do
    grep -qx "$f" "$T/payload.txt" || fail "payload.tar.gz 缺少 $f"
done
grep -q "^codebuddy/node_modules/@lydell/node-pty-linux-${NPM_CPU}/" "$T/payload.txt" || fail "缺少 node-pty-linux-${NPM_CPU}"
grep -q "/vendor/ripgrep/${NPM_CPU}-linux/" "$T/payload.txt" || fail "缺少 ripgrep ${NPM_CPU}-linux"
grep -q "^codebuddy/node_modules/@tencent-ai/sandbox-cli-linux-${NPM_CPU}/" "$T/payload.txt" || fail "缺少 sandbox-cli-linux-${NPM_CPU}"
if grep -qE 'node_modules/(@lydell/node-pty|@tencent-ai/sandbox-cli)-(win32|darwin)' "$T/payload.txt"; then fail "混入了非 linux 的原生依赖"; fi
if grep -q "node_modules/@lydell/node-pty-linux-${OTHER_CPU}/" "$T/payload.txt"; then fail "混入了非 ${PLATFORM} 的 node-pty"; fi
if grep -q "node_modules/@tencent-ai/sandbox-cli-linux-${OTHER_CPU}/" "$T/payload.txt"; then fail "混入了非 ${PLATFORM} 的 sandbox-cli"; fi
if grep -q "/vendor/ripgrep/${OTHER_CPU}-linux/" "$T/payload.txt"; then fail "混入了非 ${PLATFORM} 的 ripgrep"; fi

echo "-- 默认技能"
SKILLS_ROOT="$(cd "$(dirname "$0")/.." && pwd)/docs/skills"
if [ -d "$SKILLS_ROOT" ]; then
    while IFS= read -r rel; do
        rel="${rel#./}"
        entry="codebuddy/node_modules/@tencent-ai/codebuddy-code/builtin/skills/$rel"
        grep -qx "$entry" "$T/payload.txt" || fail "payload.tar.gz 缺少默认技能 $rel"
    done < <(cd "$SKILLS_ROOT" && find . -type f | LC_ALL=C sort)
fi

echo "-- 可执行位（owner x）"
for f in cmd/main cmd/install_callback cmd/_lib.sh; do
    grep -E " ${f}\$" "$T/pkg-v.txt" | grep -qE '^-..x' || fail "$f 无可执行位"
done
for f in gateway/proxy.js gateway/ctl.js; do
    grep -E " ${f}\$" "$T/app-v.txt" | grep -qE '^-..x' || fail "app/$f 无可执行位"
done
grep -E ' codebuddy/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy$' "$T/payload-v.txt" | grep -qE '^-..x' || fail "payload codebuddy 无可执行位"

echo "-- 脚本语法与硬编码路径"
for s in "$T"/cmd/*; do bash -n "$s" || fail "语法错误 $s"; done
if grep -rnE '/vol[0-9]' "$T/cmd" | grep -vE ':[0-9]+: *#' | grep -q .; then fail "cmd 中有硬编码 /volN"; fi

echo "-- Web UI 默认中文补丁"
I18N="$(grep -E '/dist/web-ui/assets/use-i18n-[^/]*\.js$' "$T/payload.txt" | head -n1)"
[ -n "$I18N" ] || fail "找不到 web-ui 的 use-i18n 资源"
tar -xzf "$T/payload.tar.gz" -C "$T/payload" "$I18N"
grep -q 'catch{}return`zh`' "$T/payload/$I18N" || fail "Web UI 默认语言补丁未生效"

echo "-- worker 指标认证补丁"
for BUNDLE in codebuddy.js codebuddy-headless.js codebuddy-lite-wb.mjs; do
    BUNDLE_PATH="codebuddy/node_modules/@tencent-ai/codebuddy-code/dist/$BUNDLE"
    tar -xzf "$T/payload.tar.gz" -C "$T/payload" "$BUNDLE_PATH"
    grep -Fq 'process.env.CODEBUDDY_GATEWAY_PASSWORD&&/^http:' "$T/payload/$BUNDLE_PATH" || fail "$BUNDLE 的 worker 指标认证补丁未生效"
done

echo "-- ELF 架构（${PLATFORM}，期望 e_machine=${EXPECT_MACHINE}）"
PTY="codebuddy/node_modules/@lydell/node-pty-linux-${NPM_CPU}/prebuilds/linux-${NPM_CPU}/pty.node"
RG="codebuddy/node_modules/@tencent-ai/codebuddy-code/vendor/ripgrep/${NPM_CPU}-linux/rg"
SANDBOX="codebuddy/node_modules/@tencent-ai/sandbox-cli-linux-${NPM_CPU}/bin/sandbox-cli"
tar -xzf "$T/payload.tar.gz" -C "$T/payload" "$PTY" "$RG" "$SANDBOX"
node - "$T/payload" "$EXPECT_MACHINE" "$PTY" "$RG" "$SANDBOX" <<'NODE' || fail "原生二进制不是 ${PLATFORM} ELF"
const fs = require('node:fs');
const path = require('node:path');
const [root, expectHex, ...files] = process.argv.slice(2);
const expect = parseInt(expectHex, 16);
for (const f of files) {
  const b = fs.readFileSync(path.join(root, f)).subarray(0, 20);
  if (b.toString('latin1', 1, 4) !== 'ELF') throw new Error(`${f} 不是 ELF`);
  const m = b[18] | (b[19] << 8);
  console.log(`${f}: e_machine=0x${m.toString(16)}`);
  if (m !== expect) throw new Error(`${f} 架构不匹配: 0x${m.toString(16)} != 0x${expect.toString(16)}`);
}
NODE

echo "-- manifest"
grep -qE "^platform[[:space:]]*=[[:space:]]*${PLATFORM}[[:space:]]*\$" "$T/manifest" || fail "platform 不是 ${PLATFORM}"
grep -qE "^version[[:space:]]*=[[:space:]]*${VER}[[:space:]]*\$" "$T/manifest" || fail "version 与期望 ${VER} 不一致"
grep -qE '^appname[[:space:]]*=[[:space:]]*codebuddy[[:space:]]*$' "$T/manifest" || fail "appname 不正确"
grep -qE '^install_dep_apps[[:space:]]*=[[:space:]]*nodejs_v24[[:space:]]*$' "$T/manifest" || fail "未声明 install_dep_apps=nodejs_v24"
echo "OK: $FPK"
