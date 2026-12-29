#!/usr/bin/env bash
# 校验向导设置持久化：权限模式默认 acceptEdits、npm 镜像源默认腾讯云、非法值回退默认、合法值写入 wizard.env/.npmrc。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

export TRIM_APPNAME=codebuddy TRIM_APPDEST="$ROOT/build/stage-x86/app" TRIM_PKGVAR="$TMP/var"
mkdir -p "$TMP/var"
# shellcheck source=../cmd/_lib.sh
. "$ROOT/cmd/_lib.sh"
cb_resolve_paths

unset wizard_permission_mode wizard_retention_days wizard_npm_registry
rm -f "$WIZARD_ENV"
cb_load_settings
cb_apply_npm_registry
[ "$CB_PERM" = "acceptEdits" ] || fail "默认权限模式不是 acceptEdits：$CB_PERM"
grep -qx 'permission_mode=acceptEdits' "$WIZARD_ENV" || fail "wizard.env 未保存默认权限模式"
[ "$CB_NPM_REGISTRY" = "https://mirrors.cloud.tencent.com/npm/" ] || fail "默认 npm 镜像源不是腾讯云：$CB_NPM_REGISTRY"
grep -qx 'npm_registry=https://mirrors.cloud.tencent.com/npm/' "$WIZARD_ENV" || fail "wizard.env 未保存默认镜像源"
grep -qx 'registry=https://mirrors.cloud.tencent.com/npm/' "$TRIM_PKGVAR/home/.npmrc" || fail ".npmrc 未写入默认镜像源"

wizard_npm_registry=https://registry.npmmirror.com/
cb_load_settings
cb_apply_npm_registry
[ "$CB_NPM_REGISTRY" = "https://registry.npmmirror.com/" ] || fail "合法 npm 镜像源未生效：$CB_NPM_REGISTRY"
grep -qx 'registry=https://registry.npmmirror.com/' "$TRIM_PKGVAR/home/.npmrc" || fail ".npmrc 未更新镜像源"

# 不带向导环境变量时从 wizard.env 读取；非法值回退腾讯云默认值。
unset wizard_npm_registry
cb_load_settings
[ "$CB_NPM_REGISTRY" = "https://registry.npmmirror.com/" ] || fail "未从 wizard.env 读取 npm 镜像源：$CB_NPM_REGISTRY"
wizard_npm_registry=https://evil.example/npm/
cb_load_settings
[ "$CB_NPM_REGISTRY" = "https://mirrors.cloud.tencent.com/npm/" ] || fail "非法 npm 镜像源未回退默认：$CB_NPM_REGISTRY"

echo "OK: 向导设置（权限模式默认 acceptEdits、npm 镜像源默认腾讯云）测试通过"
