#!/usr/bin/env bash
# 在 Linux 上对暂存目录里的应用跑一遍真实的生命周期：install_callback -> status -> restart -> stop。
# 用法：bash scripts/smoke-lifecycle.sh [应用目录，默认 build/stage-x86/app]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$(cd "${1:-$ROOT/build/stage-x86/app}" && pwd)"
CMD="$ROOT/cmd"
TMP="$(mktemp -d)"
trap 'bash "$CMD/main" stop >/dev/null 2>&1 || true; rm -rf "$TMP"' EXIT
fail() { echo "FAIL: $*" >&2; [ -f "$TMP/var/codebuddy-fnos.log" ] && tail -n 40 "$TMP/var/codebuddy-fnos.log" >&2; exit 1; }

mkdir -p "$TMP/var" "$TMP/share/codebuddy/workspace" "$TMP/ext"
export TRIM_APPNAME=codebuddy TRIM_APPDEST="$APP" TRIM_PKGVAR="$TMP/var"
export TRIM_TEMP_LOGFILE="$TMP/err.log"
export TRIM_DATA_SHARE_PATHS="$TMP/share/codebuddy:$TMP/share/codebuddy/workspace" TRIM_DATA_ACCESSIBLE_PATHS="$TMP/ext"
export wizard_permission_mode=acceptEdits wizard_retention_days=30
export wizard_npm_registry=https://registry.npmmirror.com/

echo "-- install_callback（会拉起服务）"
bash "$CMD/install_callback"
bash "$CMD/main" status || fail "install_callback 后服务未运行"

NODE="$APP/node/bin/node"; SOCK="$APP/app.sock"
"$NODE" "$APP/gateway/ctl.js" "$SOCK" health || fail "health 检查失败"
N="$("$NODE" "$APP/gateway/ctl.js" "$SOCK" jobs)" || fail "jobs 查询失败"
echo "运行中任务数: $N"

echo "-- 配置是否按向导值传入"
grep -q 'workspace=' "$TMP/var/codebuddy-fnos.log" || fail "日志中没有工作区路径"
grep -q "workspace=$TMP/share/codebuddy/workspace" "$TMP/var/codebuddy-fnos.log" || fail "工作区未使用 data-share 声明的 codebuddy/workspace 目录"
grep -q 'perm=acceptEdits retention=30 npm_registry=https://registry.npmmirror.com/' "$TMP/var/codebuddy-fnos.log" || fail "日志中没有向导参数"
grep -qx 'registry=https://registry.npmmirror.com/' "$TMP/var/home/.npmrc" || fail "home/.npmrc 未写入 NPM 镜像源"
grep -q "add_dirs=$TMP/ext" "$TMP/var/codebuddy-fnos.log" || fail "授权目录没有传入 --add-dir"
PW_MODE="$(stat -c '%a' "$TMP/var/gateway.pw")"
[ "$PW_MODE" = "600" ] || fail "gateway.pw 权限应为 600，实际 $PW_MODE"
[ -S "$SOCK" ] || fail "app.sock 不存在或不是 socket"

echo "-- start 幂等"
bash "$CMD/main" start | grep -q 'already running' || fail "重复 start 应提示 already running"

echo "-- restart"
bash "$CMD/main" restart
"$NODE" "$APP/gateway/ctl.js" "$SOCK" health || fail "restart 后 health 失败"

echo "-- 崩溃自愈：杀掉 codebuddy 子进程，supervisor 应在数秒内拉起"
# codebuddy --serve 会改写 process.title，Linux 下 cmdline 变为
# "CodeBuddy Serve: codebuddy --serve ..."，按完整路径匹配已失效，改为匹配命令名+参数。
CB_PAT='codebuddy --serve'
pkill -f -- "$CB_PAT" || fail "找不到 codebuddy 子进程"
sleep 2
for _ in $(seq 1 60); do "$NODE" "$APP/gateway/ctl.js" "$SOCK" health 2>/dev/null && OK=1 && break; sleep 1; done
[ "${OK:-0}" = 1 ] || fail "子进程被杀后没有自愈"

echo "-- stop"
bash "$CMD/main" stop
if bash "$CMD/main" status; then fail "stop 后 status 应返回非 0"; fi
[ ! -e "$SOCK" ] || fail "stop 后 app.sock 仍在"
if pgrep -f -- "$CB_PAT" >/dev/null; then fail "stop 后仍有 codebuddy 进程"; fi
echo "OK: 生命周期冒烟测试通过"