#!/usr/bin/env bash
# CodeBuddy Code 飞牛 fpk 构建脚本（CI 与本地共用）。
#
#   bash scripts/build.sh [x86|arm|all]
#
# 环境变量：
#   ARCH              目标架构，默认 x86；也可用第一个参数覆盖（x86 / arm / all）
#   UPSTREAM_VERSION  codebuddy npm 版本，默认读 VERSION 文件
#   REVISION          本地小版本号（可选，非负整数），默认读 REVISION 文件；留空表示没有
#   NODE_VERSION      内置 Node 版本，默认 22.22.3
#   FNPACK            fnpack 可执行文件路径，默认从 PATH 找
#   FNPACK_KEY / FNPACK_CERT  都设置时校验证书并签名打包，否则 --nosign（仅本地调试，不可上架）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ARCH="${1:-${ARCH:-x86}}"

case "$ARCH" in
    all)
        for a in x86 arm; do bash "$0" "$a"; done
        exit 0
        ;;
    x86|amd64|x64)
        PLATFORM="x86"; NPM_CPU="x64"; NODE_ARCH="x64"
        ;;
    arm|arm64|aarch64)
        PLATFORM="arm"; NPM_CPU="arm64"; NODE_ARCH="arm64"
        ;;
    *)
        echo "ERROR: 不支持的架构 '$ARCH'（可选 x86 / arm / all）" >&2
        exit 1
        ;;
esac

UPSTREAM_VERSION="${UPSTREAM_VERSION:-$(tr -d '[:space:]' < "$ROOT/VERSION")}"
if [ "${REVISION+x}" != "x" ]; then
    if [ -f "$ROOT/REVISION" ]; then REVISION="$(tr -d '[:space:]' < "$ROOT/REVISION")"; else REVISION=""; fi
fi
[[ "$UPSTREAM_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "ERROR: 非法上游版本号 '$UPSTREAM_VERSION'" >&2; exit 1; }
if [ -n "$REVISION" ]; then
    [[ "$REVISION" =~ ^[0-9]+$ ]] || { echo "ERROR: 非法本地小版本号 '$REVISION'（应为非负整数）" >&2; exit 1; }
fi
VERSION="${UPSTREAM_VERSION}${REVISION:+-$REVISION}"
NODE_VERSION="${NODE_VERSION:-22.22.3}"
FNPACK="${FNPACK:-fnpack}"
STAGE="$ROOT/build/stage-${PLATFORM}"
CACHE="$ROOT/build/cache"
DIST="$ROOT/dist"

command -v "$FNPACK" >/dev/null 2>&1 || [ -x "$FNPACK" ] || { echo "ERROR: 找不到 fnpack（设置 FNPACK=路径）" >&2; exit 1; }
command -v npm >/dev/null 2>&1 || { echo "ERROR: 需要 npm" >&2; exit 1; }

SIGN=0
if [ -n "${FNPACK_KEY:-}" ] && [ -n "${FNPACK_CERT:-}" ]; then
    [ -f "$FNPACK_KEY" ] || { echo "ERROR: 找不到签名私钥：$FNPACK_KEY" >&2; exit 1; }
    [ -f "$FNPACK_CERT" ] || { echo "ERROR: 找不到签名证书：$FNPACK_CERT" >&2; exit 1; }
    echo "-- 校验签名证书"
    # import 会校验私钥/证书是否匹配、用途和有效期，失败则终止构建
    "$FNPACK" cert import -key "$FNPACK_KEY" -crt "$FNPACK_CERT"
    CERT_STATUS="$("$FNPACK" cert status)"
    printf '%s\n' "$CERT_STATUS"
    [[ "$CERT_STATUS" == *"Developer certificate is ready."* ]] || { echo "ERROR: 开发者证书未就绪" >&2; exit 1; }
    SIGN=1
fi

echo "=== CodeBuddy 包版本 ${VERSION}（上游 ${UPSTREAM_VERSION}，${PLATFORM}，node ${NODE_VERSION}）==="
rm -rf "$STAGE"
mkdir -p "$STAGE/app/node/bin" "$STAGE/app/codebuddy" "$CACHE" "$DIST"

# --- 1. 暂存静态文件（只放 fnpack 需要的内容，避免把 build/ 等带进包）---
cp "$ROOT/manifest" "$ROOT/ICON.PNG" "$ROOT/ICON_256.PNG" "$STAGE/"
[ -f "$ROOT/LICENSE" ] && cp "$ROOT/LICENSE" "$STAGE/"
[ -f "$ROOT/NOTICE" ] && cp "$ROOT/NOTICE" "$STAGE/"
cp -R "$ROOT/config" "$ROOT/wizard" "$ROOT/cmd" "$STAGE/"
cp -R "$ROOT/app/ui" "$ROOT/app/gateway" "$STAGE/app/"
bash "$ROOT/scripts/sync-version.sh" "$VERSION" "$STAGE/manifest" "$PLATFORM"

# --- 2. 安装 codebuddy（只取目标架构 linux 的原生依赖；--ignore-scripts 避免执行任何安装脚本）---
echo '{"name":"codebuddy-runtime","private":true}' > "$STAGE/app/codebuddy/package.json"
(
    cd "$STAGE/app/codebuddy"
    npm install --omit=dev --os=linux --cpu="${NPM_CPU}" --libc=glibc \
        --no-audit --no-fund --ignore-scripts --loglevel=error \
        "@tencent-ai/codebuddy-code@${UPSTREAM_VERSION}"
)
CBDIR="$STAGE/app/codebuddy/node_modules/@tencent-ai/codebuddy-code"
[ -f "$CBDIR/bin/codebuddy" ] || { echo "ERROR: 安装后缺少 bin/codebuddy" >&2; exit 1; }
INSTALLED="$(cd "$CBDIR" && node -p "require('./package.json').version")"
[ "$INSTALLED" = "$UPSTREAM_VERSION" ] || { echo "ERROR: 安装版本 $INSTALLED != $UPSTREAM_VERSION" >&2; exit 1; }
ls "$STAGE/app/codebuddy/node_modules/@lydell/" | grep -q "node-pty-linux-${NPM_CPU}" || { echo "ERROR: 缺少 node-pty-linux-${NPM_CPU}" >&2; exit 1; }
[ -d "$STAGE/app/codebuddy/node_modules/@tencent-ai/sandbox-cli-linux-${NPM_CPU}" ] || { echo "ERROR: 缺少 sandbox-cli-linux-${NPM_CPU}" >&2; exit 1; }

# --- 3. 瘦身（只删运行时无关的内容）---
find "$STAGE/app/codebuddy" -name '*.map' -type f -delete
rm -rf "$CBDIR/types"
# 上游包自带多平台二进制，只保留目标 linux 架构
KEEP_RG="${NPM_CPU}-linux"
for d in arm64-darwin arm64-linux x64-darwin x64-linux x64-win32; do
    [ "$d" = "$KEEP_RG" ] || rm -rf "$CBDIR/vendor/ripgrep/$d"
done
[ -e "$CBDIR/vendor/ripgrep/$KEEP_RG" ] || { echo "ERROR: 缺少 vendor/ripgrep/$KEEP_RG" >&2; exit 1; }
rm -rf "$CBDIR/vendor/turing/darwin-arm64" "$CBDIR/vendor/turing/darwin-x64" "$CBDIR/vendor/turing/win32-x64"
rm -f "$STAGE/app/codebuddy/node_modules/.package-lock.json"

# --- 3.5 Web UI 默认中文 ---
(cd "$ROOT" && node scripts/patch-webui.js "$CBDIR")

# --- 4. 内置 Node（只取 bin/node，不依赖应用中心的运行时包）---
NODE_TAR="node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz"
SHASUMS="$CACHE/SHASUMS256-node-v${NODE_VERSION}.txt"
if [ ! -f "$CACHE/$NODE_TAR" ]; then
    curl -fsSL -o "$CACHE/$NODE_TAR" "https://nodejs.org/dist/v${NODE_VERSION}/${NODE_TAR}"
fi
curl -fsSL -o "$SHASUMS" "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"
EXPECT="$(grep " ${NODE_TAR}\$" "$SHASUMS" | cut -d' ' -f1)"
ACTUAL="$(sha256sum "$CACHE/$NODE_TAR" | cut -d' ' -f1)"
[ -n "$EXPECT" ] && [ "$EXPECT" = "$ACTUAL" ] || { echo "ERROR: Node 校验和不匹配" >&2; rm -f "$CACHE/$NODE_TAR"; exit 1; }
NODE_DIR="node-v${NODE_VERSION}-linux-${NODE_ARCH}"
tar -xJf "$CACHE/$NODE_TAR" -C "$CACHE" "${NODE_DIR}/bin/node"
cp "$CACHE/${NODE_DIR}/bin/node" "$STAGE/app/node/bin/node"

# --- 5. 权限 ---
chmod +x "$STAGE"/cmd/* "$STAGE/app/node/bin/node" "$STAGE/app/gateway/proxy.js" "$STAGE/app/gateway/ctl.js" \
    "$CBDIR/bin/codebuddy"
# fpk 里不应有符号链接
find "$STAGE" -type l -delete 2>/dev/null || true

# --- 6. fnpack ---
cd "$STAGE"
rm -f ./*.fpk
if [ "$SIGN" = 1 ]; then
    # 使用前面 fnpack cert import 导入并通过校验的证书签名
    "$FNPACK" build
else
    echo "WARN: 未提供签名密钥，使用 --nosign（仅限本地调试，不可上架）"
    "$FNPACK" build --nosign
fi
[ -f codebuddy.fpk ] || { echo "ERROR: fnpack 未产出 codebuddy.fpk" >&2; exit 1; }

OUT="codebuddy-${VERSION}-${PLATFORM}.fpk"
mv codebuddy.fpk "$DIST/$OUT"
case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
        # Windows 版 fnpack 把所有文件写成 0666；仅无签名调试包可以事后修复权限
        if [ "$SIGN" = 1 ]; then echo "ERROR: 签名包必须在 Linux 下构建（Windows 无法保留可执行位）" >&2; exit 1; fi
        (cd "$DIST" && node "$ROOT/scripts/fix-fpk-modes.js" "$OUT")
        ;;
esac
bash "$ROOT/scripts/verify-fpk.sh" "$DIST/$OUT" "$VERSION" "$PLATFORM"
(cd "$DIST" && sha256sum codebuddy-"${VERSION}"-*.fpk > "SHA256SUMS" && cat SHA256SUMS)
echo "=== 完成：dist/$OUT ($(du -h "$DIST/$OUT" | cut -f1)) ==="
