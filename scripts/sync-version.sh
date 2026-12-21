#!/usr/bin/env bash
# 把版本号写入 manifest。用法：sync-version.sh [版本] [manifest] [x86|arm]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
V="${1:-$(tr -d '[:space:]' < "$ROOT/VERSION")}"
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.]+)?$ ]] || { echo "ERROR: 非法版本号 '$V'" >&2; exit 1; }
M="${2:-$ROOT/manifest}"
P="${3:-}"
if [ -n "$P" ]; then
    case "$P" in
        x86|arm) ;;
        *) echo "ERROR: 非法平台 '$P'（可选 x86 / arm）" >&2; exit 1 ;;
    esac
    sed -i "s/^platform=.*/platform=${P}/" "$M"
fi
sed -i "s/^version=.*/version=${V}/" "$M"
echo "manifest version=${V}${P:+ platform=${P}}"
