#!/usr/bin/env bash
# 校验卸载回调按向导选择保留/删除数据。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CMD="$ROOT/cmd/uninstall_callback"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

VAR="$TMP/@appdata/codebuddy"
HOME_DIR="$TMP/@apphome/codebuddy"
SHARE="$TMP/@appshare/codebuddy/workspace"
export TRIM_APPNAME=codebuddy TRIM_PKGVAR="$VAR" TRIM_PKGHOME="$HOME_DIR"
export TRIM_DATA_SHARE_PATHS="$SHARE"

seed() {
    rm -rf "$VAR" "$HOME_DIR" "$SHARE"
    mkdir -p "$VAR/home/.codebuddy" "$HOME_DIR/cache" "$SHARE/sub"
    echo secret > "$VAR/home/.codebuddy/auth.json"
    echo log > "$VAR/codebuddy-fnos.log"
    echo hidden > "$VAR/.hidden"
    echo home > "$HOME_DIR/cache/cache.bin"
    echo work > "$SHARE/sub/file.txt"
}

seed
echo "-- 默认/keep：保留数据"
unset wizard_data_action
bash "$CMD" >/dev/null
[ -f "$VAR/home/.codebuddy/auth.json" ] || fail "未选择删除时不应删除数据"
[ -f "$SHARE/sub/file.txt" ] || fail "未选择删除时不应删除工作区"

wizard_data_action=delete bash "$CMD" >/dev/null
[ -d "$VAR" ] || fail "不应删除平台管理的目录本身：$VAR"
[ -d "$HOME_DIR" ] || fail "不应删除平台管理的目录本身：$HOME_DIR"
[ -d "$SHARE" ] || fail "不应删除共享目录本身：$SHARE"
[ -z "$(ls -A "$VAR")" ] || fail "删除后 @appdata 仍有残留：$(ls -A "$VAR")"
[ -z "$(ls -A "$HOME_DIR")" ] || fail "删除后 @apphome 仍有残留：$(ls -A "$HOME_DIR")"
[ -z "$(ls -A "$SHARE")" ] || fail "删除后工作区仍有残留：$(ls -A "$SHARE")"

seed
echo "-- 非本应用路径：不误删"
OTHER="$TMP/@appdata/otherapp"
mkdir -p "$OTHER"
echo x > "$OTHER/keep.txt"
TRIM_PKGVAR="$OTHER" TRIM_PKGHOME="" TRIM_DATA_SHARE_PATHS="" wizard_data_action=delete bash "$CMD" >/dev/null 2>&1
[ -f "$OTHER/keep.txt" ] || fail "不应删除非本应用目录"

echo "OK: 卸载数据保留/删除测试通过"
