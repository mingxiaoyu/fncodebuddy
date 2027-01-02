#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ "$(id -u)" != 0 ] || { echo 'SKIP: package-mode lifecycle requires a non-root user'; exit 0; }
NODE_RUNTIME="/var/apps/nodejs_v24/target/bin/node"
[ -x "$NODE_RUNTIME" ] || { echo "SKIP: requires nodejs_v24 runtime at $NODE_RUNTIME"; exit 0; }
APP="$(cd "${1:-$ROOT/build/stage-x86/app}" && pwd)"
CMD="$ROOT/cmd"
TMP="$(mktemp -d "${HOME:?}/fncodebuddy-lifecycle.XXXXXX")"
UNRELATED=""
cleanup() {
    bash "$CMD/main" stop >/dev/null 2>&1 || true
    [ -z "$UNRELATED" ] || kill "$UNRELATED" 2>/dev/null || true
    rm -rf "$TMP"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; [ ! -f "$TMP/var/runtime/supervisor.log" ] || tail -n 40 "$TMP/var/runtime/supervisor.log" >&2; exit 1; }
mkdir -p "$TMP/var/home" "$TMP/share/codebuddy/workspace" "$TMP/ext"
echo legacy > "$TMP/var/home/keep.txt"
echo shared > "$TMP/share/codebuddy/workspace/keep.txt"
export TRIM_APPNAME=codebuddy TRIM_APPDEST="$APP" TRIM_PKGVAR="$TMP/var" TRIM_USERNAME="$(id -un)"
export TRIM_DATA_SHARE_PATHS="$TMP/share/codebuddy" TRIM_DATA_ACCESSIBLE_PATHS="$TMP/ext"
export wizard_permission_mode=acceptEdits wizard_retention_days=30 wizard_npm_registry=https://registry.npmmirror.com/
NODE="$NODE_RUNTIME"; CONTROL="$TMP/var/control.sock"
bash "$CMD/install_callback"
bash "$CMD/main" status || fail 'install did not start supervisor'
"$NODE" "$APP/gateway/ctl.js" "$CONTROL" health || fail health
"$NODE" "$APP/gateway/ctl.js" "$APP/app.sock" health || fail 'proxy health'
[ "$("$NODE" "$APP/gateway/ctl.js" "$CONTROL" jobs)" = 0 ] || fail 'empty jobs count'
[ "$(stat -c %a "$CONTROL")" = 600 ] || fail 'control socket permissions'
[ "$(stat -c %a "$TMP/var/runtime")" = 700 ] || fail 'runtime permissions'
[ -f "$TMP/var/home/keep.txt" ] && [ ! -f "$TMP/var/home/.npmrc" ] || fail 'legacy HOME modified'
grep -qx 'registry=https://registry.npmmirror.com/' "$TMP/var/etc/npmrc" || fail 'shared npmrc'
[ -f "$TMP/share/codebuddy/workspace/keep.txt" ] || fail 'legacy workspace modified'
PID="$(cat "$TMP/var/runtime/supervisor.pid")"
tr '\0' '\n' < "/proc/$PID/environ" > "$TMP/environment"
for key in HOME GW_PW_FILE CB_PORT CB_ADD_DIRS NODE_OPTIONS NODE_PATH; do
    if grep -q "^$key=" "$TMP/environment"; then fail "shared/injected env $key"; fi
done
grep -Fxq "CB_DATA_DIR=$TMP/var" "$TMP/environment" || fail 'data env'
grep -Fxq "CB_NPMRC=$TMP/var/etc/npmrc" "$TMP/environment" || fail 'npmrc env'
grep -Fxq 'CB_PERM=acceptEdits' "$TMP/environment" || fail 'permission env'
bash "$CMD/main" start | grep -q 'already running' || fail 'idempotence'
"$NODE" -e 'process.title="codebuddy --serve unrelated"; setInterval(()=>{},1000)' &
UNRELATED=$!
printf '%s\n' "$UNRELATED" > "$TMP/var/runtime/supervisor.pid"
if bash "$CMD/main" stop; then fail 'unrelated PID accepted'; fi
kill -0 "$UNRELATED" || fail 'unrelated process killed'
printf '%s\n' "$PID" > "$TMP/var/runtime/supervisor.pid"
bash "$CMD/main" restart
"$NODE" "$APP/gateway/ctl.js" "$CONTROL" health || fail 'restart health'
bash "$CMD/main" stop
if bash "$CMD/main" status; then fail 'stop status'; fi
[ ! -e "$CONTROL" ] && [ ! -e "$APP/app.sock" ] || fail 'sockets retained'
kill -0 "$UNRELATED" || fail 'stop killed unrelated CLI'
echo 'OK: package supervisor lifecycle, clean env and unrelated-process safety'
