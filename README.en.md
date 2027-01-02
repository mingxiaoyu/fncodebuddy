# WorkBuddy Code CLI for fnOS

English | [简体中文](README.md)

Package Tencent's [WorkBuddy Code CLI](https://cnb.cool/codebuddy/codebuddy-code) (formerly CodeBuddy Code; `@tencent-ai/codebuddy-code`) as a native fnOS app (`.fpk`).
It bundles the official Web UI (chat, editor, terminal) and runs persistently on your NAS: **tasks keep running after you close the browser, and you can reopen the page to check progress and results.**

> Unofficial third-party package, not affiliated with Tencent. WorkBuddy Code CLI (formerly CodeBuddy Code) is copyrighted by Tencent.

## Screenshot

![WorkBuddy Code CLI UI running on fnOS](docs/images/codebuddy-code-ui.png)

## Features

- Native fpk: depends on the App Center Node.js v24 runtime (`install_dep_apps=nodejs_v24`) and WorkBuddy Code CLI, bundles no Node, requires no Docker, and is ready right after installation (x86 and ARM64).
- Accessible only through the fnOS **unified gateway** (`/app/codebuddy`), reusing the NAS login session; does not listen on LAN ports.
- The app runs as the low-privilege package account `codebuddy` with `run-as: package`, requiring no root; each authorized NAS UID gets an independent CLI instance with separate HOME, session and password.
- The supervisor manages lifecycle, identity checks and per-instance process-group cleanup; both the gateway proxy and CLIs run as package account `codebuddy`.
- Multi-user isolation is application-level logical isolation, not Unix filesystem isolation between NAS UIDs; grant access only to trusted users.
- The supervisor manages recovery of failed instances; multiple users incur additional memory, process and model-resource costs.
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

### Floating menu, file authorization and full exit

- A draggable 44px floating button sits at the right edge (it snaps to the left or right edge) and opens a menu with **File authorization** and **Exit completely**.
- **File authorization** lists directories currently authorized to this app for the NAS user through fnOS. The default workspace `users/<uid>/workspace` is always kept and cannot be removed. Adding a directory opens the fnOS system authorization dialog and refreshes the list after confirmation; removing directories takes effect after **Save authorization**.
- File authorization relies on the fnOS `trim.file.userAccess` API scope and the platform token `TRIM_API_TOKEN`; when unavailable, the UI reports that file authorization is not supported.
- **Exit completely** asks for confirmation, stops the current user's instance, and shows a stopped placeholder page (the old close-page-only option is removed). **Reopen** reloads the page and starts the instance on demand.

### Permission modes (set during installation or in App Settings; changing restarts the service automatically)

| Mode | Description |
|---|---|
| `acceptEdits` (default) | Automatically accepts file edits; other commands still need approval |
| `auto` | Automatically classifies and allows operations; suitable for unattended use, but triggers model safety evaluation for tool calls and consumes many extra tokens; use with caution |
| `default` | Asks every time |
| `bypassPermissions` | Skips all confirmations; high risk |

### npm registry (set during installation or in App Settings; default Tencent Cloud)

Used when MCP / `npx` install dependencies through npm. The package account validates and saves `wizard.env` and generates the administrator-managed `${TRIM_PKGETC}/npmrc`; instances share it through `NPM_CONFIG_USERCONFIG`, and invalid registries or symlinks are rejected. Each instance keeps `cache` and `prefix` inside its own directory so npm never uses the dependency `nodejs_v24` global prefix. Installation, upgrade and configuration no longer create or modify the legacy shared `home/.npmrc`.

| Registry | URL |
|---|---|
| Tencent Cloud (default) | `https://mirrors.cloud.tencent.com/npm/` |
| Alibaba Cloud npmmirror | `https://registry.npmmirror.com/` |
| Huawei Cloud | `https://repo.huaweicloud.com/repository/npm/` |
| npm official | `https://registry.npmjs.org/` |

### Directories

- Each NAS UID uses `users/<uid>/home` (independent login, settings and global skills), `users/<uid>/workspace` (default working directory), and separate cache/tmp/logs under app data. Project skills follow the chosen project directory. Different UIDs do not share CLI login or sessions; all instances run as package account `codebuddy`.
- Other directories are selected in the UI. Actual file access is governed by the system permissions and ACLs of low-privilege package account `codebuddy`, not the requesting NAS user's identity, and is not an additional sandbox; users can still share project files where ACLs permit.
- Legacy shared HOME, sessions and workspaces (share `codebuddy`) stay untouched on upgrade: no assignment, migration or deletion. The new version no longer reads or writes them.
- Uninstall defaults to **keep all data (including legacy data)**. **Delete data but keep login info** retains the `CodeBuddyExtension` directory and known credential paths under each NAS UID's HOME (`users/<uid>/home`) and deletes other platform app data and config (including `npmrc` and legacy data). **Delete all data** clears platform app data and config and the contents of the legacy shared workspace under share `codebuddy` (the share directory itself is kept); user-selected external directories and their ACLs are not modified. Retained credentials do not guarantee that upstream login remains valid.
- Supervisor log: `runtime/supervisor.log`; PID: `runtime/supervisor.pid`; package-only management socket: `control.sock`. Instance logs are under `users/<uid>/logs`. The legacy `codebuddy-fnos.log` is no longer appended to.

## Security

The web terminal and agent are equivalent to **a shell as package account `codebuddy`**. Grant access only to trusted users, and do not expose the NAS directly to the public internet.
Access path: browser → fnOS gateway (trusted login identity) → `app.sock` → package-account proxy (origin and identity checks) → supervisor validates NAS UID → that user's independent loopback CLI with its own password. The app requests no root; the supervisor starts only when application code plus the Node executable and parent paths of dependency app `nodejs_v24` are not writable by ordinary users, and management control is not exposed to the browser.

This isolates sessions and data directories at the application level, not with a Unix filesystem boundary between NAS users: all instances share the low-privilege package account `codebuddy`. Grant access only to trusted users; NAS administrators and root can read app data. Multiple browsers using the same NAS account share its instance. Shared files remain accessible and mutable according to system ACLs.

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
- The existing pipeline checks script syntax, builds and verifies artifacts, and runs two-UID proxy tests against simulated upstreams. Lifecycle and uninstall tests run only when a non-root package user and the `nodejs_v24` runtime test path are available; an explicit skip is not fnOS acceptance. Run the local browser, supervisor and control-protocol regression suite with `node --test scripts/test-proxy.js scripts/test-browser.js scripts/test-supervisor.js scripts/test-lifecycle.js`.

### Local

Windows PowerShell (no Git Bash / WSL required; builds x64 `-x86.fpk` only):

```powershell
# Requires Node.js (build host), npm, and tar (included in Windows 10 1803+)
# On first run, downloads the Windows fnpack to build/fnpack.exe and verifies SHA256
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1

# You can also specify the upstream version and local revision (-Revision omitted reads the REVISION file), or reuse an existing fnpack
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1 -UpstreamVersion 2.191.6 -Revision 1
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1 -UpstreamVersion 2.191.6 -Revision ''
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1 -FnpPackPath C:\path\to\fnpack.exe
```

Linux / macOS / Git Bash:

```bash
# Requires bash, Node.js (build host), npm, fnpack
FNPACK=/path/to/fnpack bash scripts/build.sh          # default: x86
FNPACK=/path/to/fnpack bash scripts/build.sh arm      # ARM64 (arm64)
FNPACK=/path/to/fnpack bash scripts/build.sh all      # x86 + ARM64
```

- Artifacts are in `dist/`: `codebuddy-<package version>-x86.fpk` and `codebuddy-<package version>-arm.fpk`. fnpack on Windows does not preserve executable bits, so both `build-x64.ps1` and `build.sh` automatically fix permissions and verify artifacts for **unsigned debug packages**; therefore Windows can only produce unsigned debug packages, and signed packages must be built on Linux.
- To upgrade the upstream version: update `VERSION` (or `UPSTREAM_VERSION=x.y.z`), reset `REVISION` to `1` (or clear it to omit the local revision), and rebuild.
- If the official version is unchanged but repository scripts or features have changed: increment `REVISION` (e.g. `1` → `2`) and rebuild to upgrade on fnOS.

## Known Limitations

- The runtime depends on the App Center `nodejs_v24` app (`install_dep_apps=nodejs_v24` installs/enables it automatically); no Node is bundled. Following the official fnOS approach, `/var/apps/nodejs_v24/target/bin` is placed first in `PATH` so `node`/`npm`/`npx` come from that dependency. fnOS global configuration is unchanged.
- The app runs with `run-as: package`, without root or cgroup privileges; stopping uses managed instance process groups instead of global process matching. Multiple instances incur additional resource costs.
- This architecture has not been validated on a real fnOS device. Trusted UID headers, permission defaults, platform target symlinks, package-mode permission mapping, long-connection timeouts and iframe login still need device testing; see `TROUBLESHOOTING.md` (Chinese).

## License

The packaging scripts and original integration code in this repository are licensed under the [Apache License 2.0](LICENSE), copyright fncodebuddy contributors; see also [NOTICE](NOTICE).

The bundled WorkBuddy Code CLI (formerly CodeBuddy Code; `@tencent-ai/codebuddy-code`) is the property of Tencent and is distributed under its own license terms; it is not covered by this repository's license.
