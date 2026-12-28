#!/usr/bin/env bash
# 校验卸载回调按向导选择保留全部数据/保留登录信息/删除全部数据。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CMD="$ROOT/cmd/uninstall_callback"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

VAR="$TMP/@appdata/codebuddy"
HOME_DIR="$TMP/@apphome/codebuddy"
SHARE="$TMP/@appshare/codebuddy"
WORKSPACE_SHARE="$SHARE/workspace"
export TRIM_APPNAME=codebuddy TRIM_PKGVAR="$VAR" TRIM_PKGHOME="$HOME_DIR"
export TRIM_DATA_SHARE_PATHS="$SHARE:$WORKSPACE_SHARE"

AUTH_DIR_REL="home/.local/share/CodeBuddyExtension/Data/Public/auth"
AUTH_HOME_DIR_REL=".local/share/CodeBuddyExtension/Data/Public/auth"

seed() {
    rm -rf "$VAR" "$HOME_DIR" "$SHARE"
    mkdir -p "$VAR/home/.codebuddy" "$VAR/$AUTH_DIR_REL" \
        "$HOME_DIR/cache" "$HOME_DIR/$AUTH_HOME_DIR_REL" "$SHARE/sub" "$WORKSPACE_SHARE/sub"
    echo secret > "$VAR/home/.codebuddy/auth.json"
    echo token > "$VAR/$AUTH_DIR_REL/codebuddy.info"
    echo session > "$VAR/home/.codebuddy/session.json"
    echo log > "$VAR/codebuddy-fnos.log"
    echo settings > "$VAR/wizard.env"
    echo hidden > "$VAR/.hidden"
    echo home-token > "$HOME_DIR/$AUTH_HOME_DIR_REL/codebuddy-home.info"
    echo home > "$HOME_DIR/cache/cache.bin"
    echo root-work > "$SHARE/sub/file.txt"
    echo work > "$WORKSPACE_SHARE/sub/file.txt"
}

seed
echo "-- 默认/keep：保留数据"
unset wizard_data_action
bash "$CMD" >/dev/null
[ -f "$VAR/home/.codebuddy/auth.json" ] || fail "未选择删除时不应删除数据"
[ -f "$VAR/$AUTH_DIR_REL/codebuddy.info" ] || fail "未选择删除时不应删除登录信息"
[ -f "$VAR/home/.codebuddy/session.json" ] || fail "未选择删除时不应删除会话"
[ -f "$SHARE/sub/file.txt" ] || fail "未选择删除时不应删除共享根目录文件"
[ -f "$WORKSPACE_SHARE/sub/file.txt" ] || fail "未选择删除时不应删除工作区"

seed
echo "-- delete_keep_login：删除数据但保留登录信息"
wizard_data_action=delete_keep_login bash "$CMD" >/dev/null
[ -d "$VAR" ] || fail "不应删除平台管理的目录本身：$VAR"
[ -d "$HOME_DIR" ] || fail "不应删除平台管理的目录本身：$HOME_DIR"
[ -d "$SHARE" ] || fail "不应删除共享目录本身：$SHARE"
[ -d "$WORKSPACE_SHARE" ] || fail "不应删除嵌套共享目录本身：$WORKSPACE_SHARE"
[ -f "$VAR/home/.codebuddy/auth.json" ] || fail "应保留 auth.json 登录信息"
[ -f "$VAR/$AUTH_DIR_REL/codebuddy.info" ] || fail "应保留 CodeBuddyExtension auth 登录信息"
[ -f "$HOME_DIR/$AUTH_HOME_DIR_REL/codebuddy-home.info" ] || fail "应保留 HOME 下的登录信息"
[ ! -e "$VAR/home/.codebuddy/session.json" ] || fail "应删除会话数据"
[ ! -e "$VAR/codebuddy-fnos.log" ] || fail "应删除日志"
[ ! -e "$VAR/wizard.env" ] || fail "应删除应用设置"
[ ! -e "$VAR/.hidden" ] || fail "应删除隐藏文件"
[ ! -e "$HOME_DIR/cache/cache.bin" ] || fail "应删除 HOME 缓存数据"
[ -z "$(ls -A "$WORKSPACE_SHARE")" ] || fail "删除后工作区仍有残留：$(ls -A "$WORKSPACE_SHARE")"
[ -z "$(find "$SHARE" -mindepth 1 ! -path "$WORKSPACE_SHARE" -print)" ] || fail "删除后共享根目录仍有残留：$(find "$SHARE" -mindepth 1 ! -path "$WORKSPACE_SHARE" -print)"
if find "$VAR" "$HOME_DIR" -type f | grep -Ev '(/auth/|/auth\.json$)' | grep -q .; then
    fail "保留登录信息后仍有其它数据残留：$(find "$VAR" "$HOME_DIR" -type f | grep -Ev '(/auth/|/auth\.json$)')"
fi
[ -z "$(find "$VAR" "$HOME_DIR" -name '.keep-login.*' -print)" ] || fail "登录信息暂存目录未清理"

seed
echo "-- delete：删除全部数据（含登录信息）"
wizard_data_action=delete bash "$CMD" >/dev/null
[ -d "$VAR" ] || fail "不应删除平台管理的目录本身：$VAR"
[ -d "$HOME_DIR" ] || fail "不应删除平台管理的目录本身：$HOME_DIR"
[ -d "$SHARE" ] || fail "不应删除共享目录本身：$SHARE"
[ -d "$WORKSPACE_SHARE" ] || fail "不应删除嵌套共享目录本身：$WORKSPACE_SHARE"
[ -z "$(ls -A "$VAR")" ] || fail "删除后 @appdata 仍有残留：$(ls -A "$VAR")"
[ -z "$(ls -A "$HOME_DIR")" ] || fail "删除后 @apphome 仍有残留：$(ls -A "$HOME_DIR")"
[ -z "$(ls -A "$WORKSPACE_SHARE")" ] || fail "删除后工作区仍有残留：$(ls -A "$WORKSPACE_SHARE")"
[ -z "$(find "$SHARE" -mindepth 1 ! -path "$WORKSPACE_SHARE" -print)" ] || fail "删除后共享根目录仍有残留：$(find "$SHARE" -mindepth 1 ! -path "$WORKSPACE_SHARE" -print)"

echo "-- 旧版 codebuddy/workspace 共享目录兼容：仅清理声明的 workspace，不影响上级共享目录其他内容"
rm -rf "$VAR" "$HOME_DIR" "$SHARE"
mkdir -p "$SHARE/workspace/sub"
echo old > "$SHARE/workspace/sub/old.txt"
echo keep > "$SHARE/other.txt"
TRIM_DATA_SHARE_PATHS="$SHARE/workspace" wizard_data_action=delete_keep_login bash "$CMD" >/dev/null
[ -d "$SHARE/workspace" ] || fail "旧版 workspace 目录本身不应删除"
[ -z "$(ls -A "$SHARE/workspace")" ] || fail "旧版 workspace 内容未清理"
[ -f "$SHARE/other.txt" ] || fail "不应删除未声明的上级共享目录其他内容"

seed
echo "-- 非本应用路径：不误删"
OTHER="$TMP/@appdata/otherapp"
mkdir -p "$OTHER"
echo x > "$OTHER/keep.txt"
for action in delete delete_keep_login; do
    TRIM_PKGVAR="$OTHER" TRIM_PKGHOME="" TRIM_DATA_SHARE_PATHS="" wizard_data_action="$action" bash "$CMD" >/dev/null 2>&1 || true
    [ -f "$OTHER/keep.txt" ] || fail "不应删除非本应用目录（$action）"
done

echo "OK: 卸载数据保留/保留登录信息/删除测试通过"
