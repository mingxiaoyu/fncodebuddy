#!/usr/bin/env bash
# 校验 fpk 产物。用法：verify-fpk.sh <fpk> <期望版本>
set -euo pipefail
FPK="${1:?用法: verify-fpk.sh <fpk> <版本>}"
VER="${2:?用法: verify-fpk.sh <fpk> <版本>}"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

# 先落盘再比对，避免 tar | grep -q 触发 SIGPIPE
tar -tzf "$FPK" > "$T/pkg.txt"
tar -tvzf "$FPK" > "$T/pkg-v.txt"
tar -xzf "$FPK" -C "$T" app.tgz manifest cmd config wizard
tar -tzf "$T/app.tgz" > "$T/app.txt"
tar -tvzf "$T/app.tgz" > "$T/app-v.txt"

echo "-- 包结构"
for f in manifest app.tgz ICON.PNG ICON_256.PNG config/privilege config/resource wizard/install wizard/config; do
    grep -qx "$f" "$T/pkg.txt" || fail "缺少 $f"
done
for f in main _lib.sh install_init install_callback upgrade_init upgrade_callback \
         uninstall_init uninstall_callback config_init config_callback; do
    grep -qx "cmd/$f" "$T/pkg.txt" || fail "缺少 cmd/$f"
done
for f in node/bin/node gateway/proxy.js gateway/ctl.js ui/config ui/images/icon_64.png \
         codebuddy/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy \
         codebuddy/node_modules/@tencent-ai/codebuddy-code/dist/codebuddy-headless.js; do
    grep -qx "$f" "$T/app.txt" || fail "app.tgz 缺少 $f"
done
grep -q '^codebuddy/node_modules/@lydell/node-pty-linux-x64/' "$T/app.txt" || fail "缺少 node-pty-linux-x64"
grep -q '/vendor/ripgrep/x64-linux/' "$T/app.txt" || fail "缺少 ripgrep x64-linux"
if grep -qE 'node_modules/(@lydell/node-pty|@tencent-ai/sandbox-cli)-(win32|darwin)' "$T/app.txt"; then fail "混入了非 linux 的原生依赖"; fi

echo "-- 可执行位（owner x）"
for f in cmd/main cmd/install_callback cmd/_lib.sh; do
    grep -E " ${f}\$" "$T/pkg-v.txt" | grep -qE '^-..x' || fail "$f 无可执行位"
done
for f in node/bin/node gateway/proxy.js codebuddy/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy; do
    grep -E " ${f}\$" "$T/app-v.txt" | grep -qE '^-..x' || fail "app/$f 无可执行位"
done

echo "-- 脚本语法与硬编码路径"
for s in "$T"/cmd/*; do bash -n "$s" || fail "语法错误 $s"; done
if grep -rnE '/vol[0-9]' "$T/cmd" | grep -vE ':[0-9]+: *#' | grep -q .; then fail "cmd 中有硬编码 /volN"; fi

echo "-- Web UI 默认中文补丁"
I18N="$(grep -E '/dist/web-ui/assets/use-i18n-[^/]*\.js$' "$T/app.txt" | head -n1)"
[ -n "$I18N" ] || fail "找不到 web-ui 的 use-i18n 资源"
tar -xzf "$T/app.tgz" -C "$T" "$I18N"
grep -q 'catch{}return`zh`' "$T/$I18N" || fail "Web UI 默认语言补丁未生效"
echo "-- ELF 架构（期望 x86_64 = 0x3e）"
tar -xzf "$T/app.tgz" -C "$T" node/bin/node
( cd "$T" && node -e "
const b=require('fs').readFileSync('node/bin/node').subarray(0,20);
if(b.toString('latin1',1,4)!=='ELF') throw new Error('not ELF');
const m=b[18]|(b[19]<<8);
console.log('node e_machine=0x'+m.toString(16));
process.exit(m===0x3e?0:1);
" ) || fail "node 不是 x86_64 ELF"

echo "-- manifest"
grep -qE '^platform[[:space:]]*=[[:space:]]*x86[[:space:]]*$' "$T/manifest" || fail "platform 不是 x86"
grep -qE "^version[[:space:]]*=[[:space:]]*${VER}[[:space:]]*\$" "$T/manifest" || fail "version 与期望 ${VER} 不一致"
grep -qE '^appname[[:space:]]*=[[:space:]]*codebuddy[[:space:]]*$' "$T/manifest" || fail "appname 不正确"
echo "OK: $FPK"