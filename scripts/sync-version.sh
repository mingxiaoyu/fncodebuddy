#!/usr/bin/env bash
# 把版本号写入 manifest。用法：sync-version.sh [版本]（缺省读 VERSION 文件）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
V="${1:-$(tr -d '[:space:]' < "$ROOT/VERSION")}"
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.]+)?$ ]] || { echo "ERROR: 非法版本号 '$V'" >&2; exit 1; }
M="${2:-$ROOT/manifest}"
sed -i "s/^version=.*/version=${V}/" "$M"
echo "manifest version=${V}"