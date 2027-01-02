#!/usr/bin/env python3
"""Read-only inspection of an Agent Home directory.json.

Reports each colleague's name, id, homeCwd, and whether that directory exists.

Usage:
    inspect_directory.py [--home-dir <dir>] [--json]
"""

import argparse
import json
import os
import sys
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--home-dir",
        default=os.environ.get("CODEBUDDY_HOME_DIR", str(Path.home() / ".codebuddy")),
        help="CodeBuddy home directory containing agent-home/directory.json",
    )
    parser.add_argument("--json", action="store_true", help="output JSON instead of text")
    args = parser.parse_args()

    directory = Path(args.home_dir).expanduser().resolve() / "agent-home" / "directory.json"
    try:
        data = json.loads(directory.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        message = f"cannot read {directory}: {exc}"
        if args.json:
            print(json.dumps({"ok": False, "error": message}, ensure_ascii=False))
        else:
            print(f"Error: {message}", file=sys.stderr)
        return 1

    agents = []
    for agent in data.get("agents", []):
        home_cwd = agent.get("homeCwd") or ""
        exists = bool(home_cwd and Path(home_cwd).expanduser().is_dir())
        agents.append({
            "id": agent.get("id"),
            "name": agent.get("name"),
            "homeCwd": home_cwd,
            "dirExists": exists,
            "isDefault": agent.get("id") == data.get("defaultAgentId"),
        })

    if args.json:
        print(json.dumps({"ok": True, "directory": str(directory), "agents": agents}, ensure_ascii=False))
    else:
        for item in agents:
            marker = " (default)" if item["isDefault"] else ""
            status = "OK" if item["dirExists"] else "MISSING"
            print(f"{item['name']}{marker}: {item['homeCwd']} [{status}]")
    return 0


if __name__ == "__main__":
    sys.exit(main())
