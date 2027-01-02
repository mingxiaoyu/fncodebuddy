#!/usr/bin/env python3
"""Validate a colleague name and resolve its isolated workspace directory.

Default rule: <workspace_root>/<name>

Workspace root resolution order:
  1. --workspace argument
  2. CODEBUDDY_WORKSPACE environment variable
  3. current working directory
  4. default agent's homeCwd in ~/.codebuddy/agent-home/directory.json

Usage:
    resolve_home_cwd.py <name> [--workspace <dir>] [--create] [--dry-run] [--json]
"""

import argparse
import json
import os
import sys
from pathlib import Path

MAX_NAME_LENGTH = 64


def validate_name(name: str) -> None:
    if not name:
        raise ValueError("name must not be empty")
    if len(name) > MAX_NAME_LENGTH:
        raise ValueError(f"name exceeds {MAX_NAME_LENGTH} characters")
    if name != name.strip():
        raise ValueError("name must not have leading or trailing whitespace")
    if name in (".", "..") or ".." in name:
        raise ValueError("name must not contain '..'")
    if "/" in name or "\\" in name or "\x00" in name:
        raise ValueError("name must not contain path separators or null bytes")
    if any(ord(ch) < 32 for ch in name):
        raise ValueError("name must not contain control characters")


def default_workspace_from_directory() -> Path | None:
    home_dir = Path(os.environ.get("CODEBUDDY_HOME_DIR", Path.home() / ".codebuddy"))
    directory = home_dir / "agent-home" / "directory.json"
    try:
        data = json.loads(directory.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    default_id = data.get("defaultAgentId")
    for agent in data.get("agents", []):
        if agent.get("id") == default_id and agent.get("homeCwd"):
            return Path(agent["homeCwd"]).expanduser().resolve()
    return None


def resolve_workspace(explicit: str | None) -> Path:
    if explicit:
        return Path(explicit).expanduser().resolve()
    env_root = os.environ.get("CODEBUDDY_WORKSPACE")
    if env_root:
        return Path(env_root).expanduser().resolve()
    cwd = Path.cwd().resolve()
    if cwd.is_dir():
        return cwd
    fallback = default_workspace_from_directory()
    if fallback:
        return fallback
    raise ValueError("cannot resolve workspace root; pass --workspace or set CODEBUDDY_WORKSPACE")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name", help="colleague name (also used as the directory name)")
    parser.add_argument("--workspace", help="workspace root directory")
    parser.add_argument("--create", action="store_true", help="create the directory if missing")
    parser.add_argument("--dry-run", action="store_true", help="compute only; never create anything")
    parser.add_argument("--json", action="store_true", help="force JSON output (default on success)")
    args = parser.parse_args()

    try:
        validate_name(args.name)
        workspace = resolve_workspace(args.workspace)
        home_cwd = workspace / args.name
    except ValueError as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        else:
            print(f"Error: {exc}", file=sys.stderr)
        return 1

    existed = home_cwd.is_dir()
    created = False
    if args.create and not args.dry_run and not existed:
        home_cwd.mkdir(parents=True, exist_ok=True)
        created = True

    print(json.dumps({
        "ok": True,
        "name": args.name,
        "workspace": str(workspace),
        "homeCwd": str(home_cwd),
        "existed": existed,
        "created": created,
        "dryRun": args.dry_run,
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
