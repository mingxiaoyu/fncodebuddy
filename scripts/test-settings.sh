#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
mkdir -p "$TMP/app" "$TMP/var"
export TRIM_APPNAME=codebuddy TRIM_APPDEST="$TMP/app" TRIM_PKGVAR="$TMP/var"
. "$ROOT/cmd/_lib.sh"
cb_resolve_paths
unset wizard_permission_mode wizard_retention_days wizard_npm_registry
cb_load_settings
[ "$CB_PERM" = acceptEdits ] || fail "permission default"
[ "$CB_NPM_REGISTRY" = https://mirrors.cloud.tencent.com/npm/ ] || fail "registry default"
[ ! -e "$DATA_DIR/home" ] && [ ! -e "$DATA_DIR/workspace" ] || fail "created legacy shared data"
wizard_npm_registry=https://registry.npmmirror.com/
cb_load_settings
unset wizard_npm_registry
cb_load_settings
[ "$CB_NPM_REGISTRY" = https://registry.npmmirror.com/ ] || fail "registry persistence"
wizard_npm_registry=https://evil.example/npm/
wizard_permission_mode='$(touch SHOULD_NOT_EXIST)'
wizard_retention_days=invalid
cb_load_settings
[ "$CB_PERM" = acceptEdits ] && [ "$CB_RETENTION_DAYS" = 90 ] || fail "invalid settings accepted"
[ "$CB_NPM_REGISTRY" = https://mirrors.cloud.tencent.com/npm/ ] || fail "invalid registry accepted"
[ ! -e SHOULD_NOT_EXIST ] || fail "configuration evaluated"
printf 'keep\n' > "$TMP/external"
rm "$WIZARD_ENV"
ln -s "$TMP/external" "$WIZARD_ENV"
if [ -L "$WIZARD_ENV" ]; then
    if cb_load_settings; then fail "wizard symlink accepted"; fi
else
    echo 'SKIP: filesystem does not support real symlinks'
fi
grep -qx keep "$TMP/external" || fail "external file changed"
echo 'OK: validated settings without shared HOME/workspace'
