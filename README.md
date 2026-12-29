# WorkBuddy Code CLI for 飞牛 fnOS

简体中文 | [English](README.en.md)

把腾讯 [WorkBuddy Code CLI](https://cnb.cool/codebuddy/codebuddy-code)（原 CodeBuddy Code，`@tencent-ai/codebuddy-code`）封装成飞牛 fnOS 原生应用（`.fpk`）。
应用内置官方 Web UI（对话、编辑器、终端），在 NAS 上常驻运行：**关闭网页后任务继续执行，再次打开可查看进度与结果。**

> 非官方第三方封装，与腾讯无隶属关系。WorkBuddy Code CLI（原 CodeBuddy Code）版权归腾讯所有。

## 截图

![飞牛 fnOS 上的 WorkBuddy Code CLI 真机界面](docs/images/codebuddy-code-ui.png)

## 特性

- 原生 fpk：内置 Node 22 与 WorkBuddy Code CLI，不依赖 Docker，安装即用（支持 x86 与 ARM64）。
- 仅通过飞牛**统一网关**访问（`/app/codebuddy`），复用 NAS 登录态；不监听局域网端口。
- 入口仅**管理员**可见，应用以专用低权限用户 `codebuddy` 运行。
- 崩溃自愈：子进程异常退出后自动重启，历史会话保留。
- 关闭自动更新（升级请安装新的 fpk）。

## 安装

1. 到 [Releases](../../releases) 下载对应架构的包：x86 选 `codebuddy-<版本>-x86.fpk`，ARM64 选 `codebuddy-<版本>-arm.fpk`。
2. 飞牛应用中心 → 手动安装 → 选择 fpk，阅读并确认风险，选择"工具权限模式"、会话保留天数与 npm 镜像源（默认腾讯云镜像）。
3. 桌面出现 **WorkBuddy Code CLI** 图标，打开后在界面内登录 CodeBuddy 账号。

> 无签名的调试包只能在你自己的设备上手动安装，不能提交应用中心上架。

## 使用说明

### 关闭网页后任务继续

- Agent 在 NAS 上的服务进程里运行，浏览器只是客户端；会话记录实时写入应用数据目录。
- **长任务建议用界面里的 Agent View / 后台任务派发**：它提供"历史回放 + 实时尾随"，重新打开页面即可看到进度。
- 若选择 `default` 或 `acceptEdits` 权限模式，需要批准的操作会暂停，直到你回来处理。无人值守请用 `auto`。
- 应用中心里"停止"应用、升级、NAS 重启会中断正在运行的任务；会话历史保留，可在界面里恢复。

### 权限模式（安装或"应用设置"里修改，修改后自动重启服务）

| 模式 | 说明 |
|---|---|
| `acceptEdits`（默认） | 自动接受文件编辑，其它命令仍需批准 |
| `auto` | 自动分类放行，适合无人值守；每次工具调用会触发模型安全评估，额外消耗大量 token，慎用 |
| `default` | 每次都询问 |
| `bypassPermissions` | 跳过全部确认，高危 |

### npm 镜像源（安装或"应用设置"里修改，默认腾讯云）

MCP / `npx` 等通过 npm 安装依赖时使用所选镜像源；设置写入应用数据目录的 `home/.npmrc` 并注入 `npm_config_registry`。

| 镜像源 | 地址 |
|---|---|
| 腾讯云（默认） | `https://mirrors.cloud.tencent.com/npm/` |
| 阿里云 npmmirror | `https://registry.npmmirror.com/` |
| 华为云 | `https://repo.huaweicloud.com/repository/npm/` |
| npm 官方 | `https://registry.npmjs.org/` |

### 目录

- 工作区：共享目录 `codebuddy` 下的默认工作区 `codebuddy/workspace`（可在文件管理器里看到）。
- 其它目录：在应用设置里**授权目录**，应用会把这些目录加入 Agent 的可访问范围。
- 数据：应用数据目录下的 `home/.codebuddy`（账号、会话、设置）与 `home/.local/share/CodeBuddyExtension/Data/Public/auth`（登录凭据），升级和重启不丢失。
- 卸载：卸载向导可选择：
  - **保留全部数据**：账号登录信息、会话、设置与日志保留，重装后可恢复。
  - **删除数据，但保留登录信息**：删除会话历史、应用设置、日志与共享目录 `codebuddy`（含默认工作区 `codebuddy/workspace`）内文件，仅保留账号登录凭据，重装后无需重新登录。
  - **删除全部数据**：清空应用数据目录全部内容（含登录凭据），并删除共享目录 `codebuddy`（含默认工作区 `codebuddy/workspace`）内文件。
- 日志：应用数据目录下的 `codebuddy-fnos.log`。

## 安全

Web 终端和 Agent 等同于 **NAS 上的 shell**。请只授权信任的管理员使用，不要把 NAS 直接暴露到公网。
访问链路：浏览器 → 飞牛网关（校验登录）→ `app.sock` → 代理（校验管理员头、同源校验、注入随机内部密码）→ `127.0.0.1` 上的 CodeBuddy（密码鉴权）。

漏洞请按 [SECURITY.md](SECURITY.md) 私下报告，不要提交公开 Issue。

## 构建

### 版本号

- `VERSION`：官方 `@tencent-ai/codebuddy-code` 版本号（三段式 `x.y.z`），决定实际安装的上游包。
- `REVISION`：可选的本地小版本号（非负整数，可留空/删除）。用于官方版本没变、但本仓库脚本或功能有修改时，让 fnOS 能识别为更高版本并升级。
- 包版本（写入 `manifest`、文件名与 Release tag）：有 `REVISION` 时为 `<VERSION>-<REVISION>`（如 `2.191.6-1`），没有时为 `<VERSION>`（如 `2.191.6`）。fnOS 仅支持 `x.y.z` 或 `x.y.z-r` 形态，且 `-r` 为纯数字。

### GitHub Actions（推荐，官方产物以此为准）

- 推送任意变更到 `main`：自动构建并上传 artifact，不发布 Release。
- 打 tag `v<包版本>`（如 `v2.191.6-1`）：自动构建并发布 Release；在默认分支手动触发 `workflow_dispatch` 并填写版本只构建，不发布 Release。
- 每天北京时间 02:00（UTC 18:00）自动检查官方 npm 版本：发现更新后自动修改 `VERSION` / `manifest` / `CHANGELOG`（本地小版本重置为 `1`，包版本如 `2.191.7-1`）、提交并打 tag，再触发构建发布。
- 配置仓库 secrets `FNPACK_KEY_B64`、`FNPACK_CERT_B64`（开发者私钥与证书的 base64）则签名打包；不配置则产出无签名调试包。
- 流程包含：脚本语法检查 → 构建 → 产物校验 → 代理集成测试（真实 codebuddy）→ 生命周期冒烟测试（真实 `cmd/main`）。

### 本地

Windows PowerShell（无需 Git Bash / WSL，只构建 x64 `-x86.fpk`）：

```powershell
# 需要 node 22、npm、tar（Windows 10 1803+ 自带）
# 首次运行自动下载 Windows 版 fnpack 到 build/fnpack.exe，并校验 SHA256
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1

# 也可指定上游版本、本地小版本（不传 -Revision 时读 REVISION 文件）或复用已有 fnpack
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1 -UpstreamVersion 2.191.6 -Revision 1
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1 -UpstreamVersion 2.191.6 -Revision ''
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1 -FnpPackPath C:\path\to\fnpack.exe
```

Linux / macOS / Git Bash：

```bash
# 需要 bash、node 22、npm、fnpack
FNPACK=/path/to/fnpack bash scripts/build.sh          # 默认 x86
FNPACK=/path/to/fnpack bash scripts/build.sh arm      # ARM64（arm64）
FNPACK=/path/to/fnpack bash scripts/build.sh all      # x86 + ARM64
```

- 产物在 `dist/`：`codebuddy-<包版本>-x86.fpk` 与 `codebuddy-<包版本>-arm.fpk`。Windows 上 fnpack 不保留可执行位，`build-x64.ps1` 与 `build.sh` 都会对**无签名调试包**自动修复权限并校验产物，因此 Windows 只能产出无签名调试包；签名包必须在 Linux 构建。
- 升级上游版本：修改 `VERSION`（或 `UPSTREAM_VERSION=x.y.z`），将 `REVISION` 重置为 `1`（或清空表示不带本地小版本），重新构建。
- 官方版本不变但仓库脚本/功能有修改：把 `REVISION` 递增（如 `1` → `2`），重新构建即可在 fnOS 上作为新版本升级。

## 已知限制

- 内置 Node 不含 npm/npx。需要 MCP（`npx`）时，请在应用中心另装"Node.js"运行时应用，本应用会自动把它加入进程内 `PATH`（并在数据目录 `bin/` 建私有 `node`/`npm`/`npx` shim），无需修改 fnOS 全局配置。
- 飞牛统一网关对长连接的空闲超时、iframe 内的登录流程需在设备上实测，见 `TROUBLESHOOTING.md`。

## 许可证

本仓库的打包脚本与原创集成代码采用 [Apache License 2.0](LICENSE)，版权归 fncodebuddy contributors 所有，另见 [NOTICE](NOTICE)。

随包内置的 WorkBuddy Code CLI（原 CodeBuddy Code，`@tencent-ai/codebuddy-code`）版权归腾讯所有，按其自身许可条款分发，不在本仓库许可范围内。