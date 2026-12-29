# WorkBuddy Code CLI for fnOS

English | [简体中文](README.md)

Package Tencent's [WorkBuddy Code CLI](https://cnb.cool/codebuddy/codebuddy-code) (formerly CodeBuddy Code; `@tencent-ai/codebuddy-code`) as a native fnOS app (`.fpk`).
It bundles the official Web UI (chat, editor, terminal) and runs persistently on your NAS: **tasks keep running after you close the browser, and you can reopen the page to check progress and results.**

> Unofficial third-party package, not affiliated with Tencent. WorkBuddy Code CLI (formerly CodeBuddy Code) is copyrighted by Tencent.

## Screenshot

![WorkBuddy Code CLI UI running on fnOS](docs/images/codebuddy-code-ui.png)

## Features

- Native fpk: bundles Node 22 and WorkBuddy Code CLI, no Docker required, ready right after installation (x86 and ARM64).
- Accessible only through the fnOS **unified gateway** (`/app/codebuddy`), reusing the NAS login session; does not listen on LAN ports.
- Entry is visible only to **administrators**; the app runs as a dedicated low-privilege user `codebuddy`.
- Crash recovery: child processes restart automatically after unexpected exit, and conversation history is preserved.
- Auto-update disabled (install a new fpk to upgrade).

## Installation

1. Download the package for your architecture from [Releases](../../releases): x86 uses `codebuddy-<version>-x86.fpk`, ARM64 uses `codebuddy-<version>-arm.fpk`.
2. fnOS App Center → Manual Install → choose the fpk, read and accept the risk notice, then select the tool permission mode, session retention days, and npm registry (default: Tencent Cloud mirror).
3. A **WorkBuddy Code CLI** icon appears on the desktop. Open it and sign in to your CodeBuddy account in the UI.

> Unsigned debug packages can only be manually installed on your own device and cannot be submitted to the App Center.

## Usage

### Tasks continue after closing the browser

- The agent runs in the service process on the NAS; the browser is only a client, and session records are written to the app data directory in real time.
- **For long-running tasks, use Agent View / background tasks in the UI**: it provides history replay plus live tailing, so reopening the page shows progress.
- If you choose the `default` or `acceptEdits` permission mode, operations that need approval pause until you return. Use `auto` for unattended operation.
- Stopping the app in App Center, upgrading, or rebooting the NAS interrupts running tasks; conversation history is preserved and can be resumed in the UI.

### Permission modes (set during installation or in App Settings; changing restarts the service automatically)

| Mode | Description |
|---|---|
| `acceptEdits` (default) | Automatically accepts file edits; other commands still need approval |
| `auto` | Automatically classifies and allows operations; suitable for unattended use, but triggers model safety evaluation for tool calls and consumes many extra tokens; use with caution |
| `default` | Asks every time |
| `bypassPermissions` | Skips all confirmations; high risk |

### npm registry (set during installation or in App Settings; default Tencent Cloud)

Used when MCP / `npx` etc. install dependencies through npm. The setting is written to `home/.npmrc` in the app data directory and injected via `npm_config_registry`.

| Registry | URL |
|---|---|
| Tencent Cloud (default) | `https://mirrors.cloud.tencent.com/npm/` |
| Alibaba Cloud npmmirror | `https://registry.npmmirror.com/` |
| Huawei Cloud | `https://repo.huaweicloud.com/repository/npm/` |
| npm official | `https://registry.npmjs.org/` |

### Directories

- Workspace: default workspace `codebuddy/workspace` under shared directory `codebuddy` (visible in File Manager).
- Other directories: authorize directories in App Settings, and the app adds them to the agent's accessible scope.
- Data: `home/.codebuddy` (account, sessions, settings) and `home/.local/share/CodeBuddyExtension/Data/Public/auth` (login credentials) under the app data directory; preserved across upgrades and restarts.
- Uninstall: the uninstall wizard offers these choices:
  - **Keep all data**: account login info, sessions, settings, and logs are retained and restored after reinstall.
  - **Delete data but keep login info**: deletes session history, app settings, logs, and files under shared directory `codebuddy` (including default workspace `codebuddy/workspace`), keeping only account login credentials so reinstall does not require signing in again.
  - **Delete all data**: clears the entire app data directory (including login credentials) and deletes files under shared directory `codebuddy` (including default workspace `codebuddy/workspace`).
- Logs: `codebuddy-fnos.log` under the app data directory.

## Security

The web terminal and agent are equivalent to **a shell on your NAS**. Grant access only to trusted administrators, and do not expose the NAS directly to the public internet.
Access path: browser → fnOS gateway (validates login) → `app.sock` → proxy (validates admin header, performs same-origin check, injects a random internal password) → CodeBuddy on `127.0.0.1` (password authentication).

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md); do not open public issues.

## Building

### Versioning

- `VERSION`: version of the official `@tencent-ai/codebuddy-code` package (three-part `x.y.z`) and determines the upstream package actually installed.
- `REVISION`: optional local revision number (non-negative integer; may be empty or deleted). Used when the official version has not changed but repository scripts or features have, so fnOS recognizes a higher version for upgrade.
- Package version (written to `manifest`, filenames, and Release tag): `<VERSION>-<REVISION>` when `REVISION` exists (e.g. `2.191.6-1`), otherwise `<VERSION>` (e.g. `2.191.6`). fnOS only supports `x.y.z` or `x.y.z-r`, where `-r` is numeric.

### GitHub Actions (recommended; official artifacts are built here)

- Pushing any change to `main` automatically builds and uploads artifacts without publishing a Release.
- Push a tag `v<package version>` (e.g. `v2.191.6-1`) to build and publish a Release; manually triggering `workflow_dispatch` on the default branch and filling in the version only builds without publishing a Release.
- Every day at 02:00 Beijing time (UTC 18:00), the official npm version is checked: when an update is found, `VERSION` / `manifest` / `CHANGELOG` are updated automatically (local revision reset to `1`, package version e.g. `2.191.7-1`), committed and tagged, then the build and release are triggered.
- Configure repository secrets `FNPACK_KEY_B64` and `FNPACK_CERT_B64` (base64 of the developer private key and certificate) to sign the package; otherwise an unsigned debug package is produced.
- Pipeline includes: script syntax check → build → artifact verification → proxy integration test (real codebuddy) → lifecycle smoke test (real `cmd/main`).

### Local

Windows PowerShell (no Git Bash / WSL required; builds x64 `-x86.fpk` only):

```powershell
# Requires node 22, npm, and tar (included in Windows 10 1803+)
# On first run, downloads the Windows fnpack to build/fnpack.exe and verifies SHA256
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1

# You can also specify the upstream version and local revision (-Revision omitted reads the REVISION file), or reuse an existing fnpack
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1 -UpstreamVersion 2.191.6 -Revision 1
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1 -UpstreamVersion 2.191.6 -Revision ''
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1 -FnpPackPath C:\path\to\fnpack.exe
```

Linux / macOS / Git Bash:

```bash
# Requires bash, node 22, npm, fnpack
FNPACK=/path/to/fnpack bash scripts/build.sh          # default: x86
FNPACK=/path/to/fnpack bash scripts/build.sh arm      # ARM64 (arm64)
FNPACK=/path/to/fnpack bash scripts/build.sh all      # x86 + ARM64
```

- Artifacts are in `dist/`: `codebuddy-<package version>-x86.fpk` and `codebuddy-<package version>-arm.fpk`. fnpack on Windows does not preserve executable bits, so both `build-x64.ps1` and `build.sh` automatically fix permissions and verify artifacts for **unsigned debug packages**; therefore Windows can only produce unsigned debug packages, and signed packages must be built on Linux.
- To upgrade the upstream version: update `VERSION` (or `UPSTREAM_VERSION=x.y.z`), reset `REVISION` to `1` (or clear it to omit the local revision), and rebuild.
- If the official version is unchanged but repository scripts or features have changed: increment `REVISION` (e.g. `1` → `2`) and rebuild to upgrade on fnOS.

## Known Limitations

- The bundled Node does not include npm/npx. If you need MCP (`npx`), install the "Node.js" runtime app from App Center; this app adds it to the in-process `PATH` automatically (and creates private `node`/`npm`/`npx` shims under `bin/` in the data directory), without modifying fnOS global configuration.
- The fnOS unified gateway's idle timeout for long connections and the login flow inside iframes need to be tested on a real device; see `TROUBLESHOOTING.md` (Chinese).

## License

The packaging scripts and original integration code in this repository are licensed under the [Apache License 2.0](LICENSE), copyright fncodebuddy contributors; see also [NOTICE](NOTICE).

The bundled WorkBuddy Code CLI (formerly CodeBuddy Code; `@tencent-ai/codebuddy-code`) is the property of Tencent and is distributed under its own license terms; it is not covered by this repository's license.
