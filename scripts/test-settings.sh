#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
mkdir -p "$TMP/app" "$TMP/var" "$TMP/etc"
export TRIM_APPNAME=codebuddy TRIM_APPDEST="$TMP/app" TRIM_PKGVAR="$TMP/var" TRIM_PKGETC="$TMP/etc"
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
[ "$NPMRC" = "$TMP/etc/npmrc" ] || fail "npmrc path"
grep -qx 'registry=https://registry.npmmirror.com/' "$NPMRC" || fail "npmrc registry"
wizard_npm_registry=https://evil.example/npm/
wizard_permission_mode='$(touch SHOULD_NOT_EXIST)'
wizard_retention_days=invalid
cb_load_settings
[ "$CB_PERM" = acceptEdits ] && [ "$CB_RETENTION_DAYS" = 90 ] || fail "invalid settings accepted"
[ "$CB_NPM_REGISTRY" = https://mirrors.cloud.tencent.com/npm/ ] || fail "invalid registry accepted"
grep -qx 'registry=https://mirrors.cloud.tencent.com/npm/' "$NPMRC" || fail "invalid registry written to npmrc"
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

cb_ver_le 2.192.0-4 2.192.0-4 || fail "ver le equal"
cb_ver_le 2.192.0-3 2.192.0-4 || fail "ver le older"
cb_ver_le 2.191.9-9 2.192.0-4 || fail "ver le minor"
cb_ver_le 2.192.0 2.192.0-4 || fail "ver le missing revision"
cb_ver_le v2.192.0-4 2.192.0-4 || fail "ver le v prefix"
if cb_ver_le 2.192.0-5 2.192.0-4; then fail "ver le newer revision"; fi
if cb_ver_le 2.192.1-1 2.192.0-4; then fail "ver le newer minor"; fi
if cb_ver_le 2.193.0-1 2.192.0-4; then fail "ver le newer patch"; fi
if cb_ver_le 3.0.0 2.192.0-4; then fail "ver le newer major"; fi
if cb_ver_le bogus 2.192.0-4; then fail "ver le invalid"; fi
echo 'OK: validated settings without shared HOME/workspace'
