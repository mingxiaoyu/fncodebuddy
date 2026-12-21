#!/usr/bin/env bash
# CodeBuddy Code 飞牛 fpk 构建脚本（CI 与本地共用）。
#
#   bash scripts/build.sh
#
# 环境变量：
#   UPSTREAM_VERSION  codebuddy npm 版本，默认读 VERSION 文件
#   NODE_VERSION      内置 Node 版本，默认 22.22.3
#   FNPACK            fnpack 可执行文件路径，默认从 PATH 找
#   FNPACK_KEY / FNPACK_CERT  都设置时签名打包，否则 --nosign（仅本地调试，不可上架）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="${UPSTREAM_VERSION:-$(tr -d '[:space:]' < "$ROOT/VERSION")}"
NODE_VERSION="${NODE_VERSION:-22.22.3}"
FNPACK="${FNPACK:-fnpack}"
STAGE="$ROOT/build/stage"
CACHE="$ROOT/build/cache"
DIST="$ROOT/dist"

command -v "$FNPACK" >/dev/null 2>&1 || [ -x "$FNPACK" ] || { echo "ERROR: 找不到 fnpack（设置 FNPACK=路径）" >&2; exit 1; }
command -v npm >/dev/null 2>&1 || { echo "ERROR: 需要 npm" >&2; exit 1; }

echo "=== CodeBuddy ${VERSION} (x86, node ${NODE_VERSION}) ==="
rm -rf "$STAGE"
mkdir -p "$STAGE/app/node/bin" "$STAGE/app/codebuddy" "$CACHE" "$DIST"

# --- 1. 暂存静态文件（只放 fnpack 需要的内容，避免把 build/ 等带进包）---
cp "$ROOT/manifest" "$ROOT/ICON.PNG" "$ROOT/ICON_256.PNG" "$STAGE/"
[ -f "$ROOT/LICENSE" ] && cp "$ROOT/LICENSE" "$STAGE/"
cp -R "$ROOT/config" "$ROOT/wizard" "$ROOT/cmd" "$STAGE/"
cp -R "$ROOT/app/ui" "$ROOT/app/gateway" "$STAGE/app/"
bash "$ROOT/scripts/sync-version.sh" "$VERSION" "$STAGE/manifest"

# --- 2. 安装 codebuddy（只取 linux-x64 的原生依赖；--ignore-scripts 避免执行任何安装脚本）---
echo '{"name":"codebuddy-runtime","private":true}' > "$STAGE/app/codebuddy/package.json"
(
    cd "$STAGE/app/codebuddy"
    npm install --omit=dev --os=linux --cpu=x64 --libc=glibc \
        --no-audit --no-fund --ignore-scripts --loglevel=error \
        "@tencent-ai/codebuddy-code@${VERSION}"
)
CBDIR="$STAGE/app/codebuddy/node_modules/@tencent-ai/codebuddy-code"
[ -f "$CBDIR/bin/codebuddy" ] || { echo "ERROR: 安装后缺少 bin/codebuddy" >&2; exit 1; }
INSTALLED="$(cd "$CBDIR" && node -p "require('./package.json').version")"
[ "$INSTALLED" = "$VERSION" ] || { echo "ERROR: 安装版本 $INSTALLED != $VERSION" >&2; exit 1; }
ls "$STAGE/app/codebuddy/node_modules/@lydell/" | grep -q 'node-pty-linux-x64' || { echo "ERROR: 缺少 node-pty-linux-x64" >&2; exit 1; }

# --- 3. 瘦身（只删运行时无关的内容）---
find "$STAGE/app/codebuddy" -name '*.map' -type f -delete
rm -rf "$CBDIR/types"
# 上游包自带多平台二进制，只保留 linux-x64
for d in arm64-darwin arm64-linux x64-darwin x64-win32; do rm -rf "$CBDIR/vendor/ripgrep/$d"; done
[ -e "$CBDIR/vendor/ripgrep/x64-linux" ] || { echo "ERROR: 缺少 vendor/ripgrep/x64-linux" >&2; exit 1; }
rm -rf "$CBDIR/vendor/turing/darwin-arm64" "$CBDIR/vendor/turing/darwin-x64" "$CBDIR/vendor/turing/win32-x64"
rm -f "$STAGE/app/codebuddy/node_modules/.package-lock.json"

# --- 3.5 Web UI 默认中文 ---
(cd "$ROOT" && node scripts/patch-webui.js "$CBDIR")

# --- 4. 内置 Node（只取 bin/node，不依赖应用中心的运行时包）---
NODE_TAR="node-v${NODE_VERSION}-linux-x64.tar.xz"
if [ ! -f "$CACHE/$NODE_TAR" ]; then
    curl -fsSL -o "$CACHE/$NODE_TAR" "https://nodejs.org/dist/v${NODE_VERSION}/${NODE_TAR}"
fi
curl -fsSL -o "$CACHE/SHASUMS256.txt" "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"
EXPECT="$(grep " ${NODE_TAR}\$" "$CACHE/SHASUMS256.txt" | cut -d' ' -f1)"
ACTUAL="$(sha256sum "$CACHE/$NODE_TAR" | cut -d' ' -f1)"
[ -n "$EXPECT" ] && [ "$EXPECT" = "$ACTUAL" ] || { echo "ERROR: Node 校验和不匹配" >&2; rm -f "$CACHE/$NODE_TAR"; exit 1; }
tar -xJf "$CACHE/$NODE_TAR" -C "$CACHE" "node-v${NODE_VERSION}-linux-x64/bin/node"
cp "$CACHE/node-v${NODE_VERSION}-linux-x64/bin/node" "$STAGE/app/node/bin/node"

# --- 5. 权限 ---
chmod +x "$STAGE"/cmd/* "$STAGE/app/node/bin/node" "$STAGE/app/gateway/proxy.js" "$STAGE/app/gateway/ctl.js" \
    "$CBDIR/bin/codebuddy"
# fpk 里不应有符号链接
find "$STAGE" -type l -delete 2>/dev/null || true

# --- 6. fnpack ---
cd "$STAGE"
rm -f ./*.fpk
if [ -n "${FNPACK_KEY:-}" ] && [ -n "${FNPACK_CERT:-}" ]; then
    "$FNPACK" build --key "$FNPACK_KEY" --cert "$FNPACK_CERT"
else
    echo "WARN: 未提供签名密钥，使用 --nosign（仅限本地调试，不可上架）"
    "$FNPACK" build --nosign
fi
[ -f codebuddy.fpk ] || { echo "ERROR: fnpack 未产出 codebuddy.fpk" >&2; exit 1; }

OUT="codebuddy-${VERSION}-x86.fpk"
mv codebuddy.fpk "$DIST/$OUT"
case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
        # Windows 版 fnpack 把所有文件写成 0666；仅无签名调试包可以事后修复权限
        if [ -n "${FNPACK_KEY:-}" ]; then echo "ERROR: 签名包必须在 Linux 下构建（Windows 无法保留可执行位）" >&2; exit 1; fi
        (cd "$DIST" && node "$ROOT/scripts/fix-fpk-modes.js" "$OUT")
        ;;
esac
bash "$ROOT/scripts/verify-fpk.sh" "$DIST/$OUT" "$VERSION"
(cd "$DIST" && sha256sum "$OUT" > "SHA256SUMS" && cat SHA256SUMS)
echo "=== 完成：dist/$OUT ($(du -h "$DIST/$OUT" | cut -f1)) ==="