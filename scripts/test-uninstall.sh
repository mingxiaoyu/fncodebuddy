#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE_RUNTIME="/var/apps/nodejs_v24/target/bin/node"
[ -x "$NODE_RUNTIME" ] || { echo "SKIP: requires nodejs_v24 runtime at $NODE_RUNTIME"; exit 0; }
[ "$(id -u)" != 0 ] || { echo 'SKIP: package-mode uninstall test requires non-root user'; exit 0; }
TMP="$(mktemp -d "${HOME:?}/fncodebuddy-uninstall.XXXXXX")"
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
APP="$TMP/app"
VAR="$TMP/@appdata/codebuddy"
HOME_DIR="$TMP/@apphome/codebuddy"
SHARE="$TMP/share/codebuddy"
mkdir -p "$APP/gateway" "$APP/codebuddy/node_modules/@tencent-ai/codebuddy-code/bin" "$TMP/@appdata" "$TMP/@apphome"
for f in supervisor.js proxy-bootstrap.js proxy.js user-launch.js ctl.js; do cp "$ROOT/app/gateway/$f" "$APP/gateway/$f"; done
printf '\n' > "$APP/codebuddy/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy"
export TRIM_APPNAME=codebuddy TRIM_APPDEST="$APP" TRIM_PKGVAR="$VAR" TRIM_PKGHOME="$HOME_DIR" TRIM_DATA_SHARE_PATHS="$SHARE"
seed() {
    rm -rf "$VAR" "$HOME_DIR" "$SHARE"
    mkdir -p "$VAR/home/.codebuddy" "$VAR/users/1001/home/.codebuddy" "$VAR/users/1002/home/.local/share/CodeBuddyExtension/Data/Public/auth" "$HOME_DIR/.codebuddy" "$SHARE/workspace"
    echo legacy > "$VAR/home/.codebuddy/auth.json"
    echo first > "$VAR/users/1001/home/.codebuddy/auth.json"
    echo '{"uid":"1001","username":"testuser"}' > "$VAR/users/1001/identity.json"
    chmod 600 "$VAR/users/1001/identity.json"
    echo second > "$VAR/users/1002/home/.local/share/CodeBuddyExtension/Data/Public/auth/token"
    echo session > "$VAR/users/1001/home/.codebuddy/session.json"
    echo older > "$HOME_DIR/.codebuddy/auth.json"
    echo keep > "$SHARE/workspace/keep.txt"
}
seed
bash "$ROOT/cmd/uninstall_callback"
[ -f "$VAR/users/1001/home/.codebuddy/session.json" ] || fail 'keep removed data'
wizard_data_action=delete_keep_login bash "$ROOT/cmd/uninstall_callback"
for f in "$VAR/users/1001/home/.codebuddy/auth.json" "$VAR/users/1002/home/.local/share/CodeBuddyExtension/Data/Public/auth/token"; do
    [ -f "$f" ] || fail "credential missing $f"
done
for f in "$VAR/home/.codebuddy/auth.json" "$HOME_DIR/.codebuddy/auth.json"; do
    [ ! -e "$f" ] || fail "legacy data retained $f"
done
[ ! -e "$VAR/users/1001/home/.codebuddy/session.json" ] || fail 'session retained'
[ -f "$VAR/users/1001/identity.json" ] || fail 'account binding metadata removed'
[ -f "$SHARE/workspace/keep.txt" ] || fail 'shared data deleted on keep-login'
seed
mkdir -p "$TMP/external"
echo secret > "$TMP/external/secret"
ln -s "$TMP/external" "$VAR/escape"
wizard_data_action=delete bash "$ROOT/cmd/uninstall_callback"
[ -f "$TMP/external/secret" ] || fail 'symlink escape deleted external file'
[ -z "$(ls -A "$VAR")" ] || fail 'delete left app data'
[ -z "$(ls -A "$HOME_DIR")" ] || fail 'delete left legacy home data'
[ -d "$SHARE" ] && [ -z "$(ls -A "$SHARE")" ] || fail 'delete left legacy shared workspace or removed share dir'
seed
rm "$VAR/users/1001/home/.codebuddy/auth.json"
ln -s "$TMP/external/secret" "$VAR/users/1001/home/.codebuddy/auth.json"
if wizard_data_action=delete_keep_login bash "$ROOT/cmd/uninstall_callback"; then fail 'credential symlink accepted'; fi
[ -f "$TMP/external/secret" ] || fail 'credential link touched external data'
echo 'OK: per-user credentials, legacy cleanup and external-directory safety'
