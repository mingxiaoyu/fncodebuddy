# WorkBuddy Code CLI for 飞牛 fnOS

简体中文 | [English](README.en.md)

把腾讯 [WorkBuddy Code CLI](https://cnb.cool/codebuddy/codebuddy-code)（原 CodeBuddy Code，`@tencent-ai/codebuddy-code`）封装成飞牛 fnOS 原生应用（`.fpk`）。
应用内置官方 Web UI（对话、编辑器、终端），在 NAS 上常驻运行：**关闭网页后任务继续执行，再次打开可查看进度与结果。**

> 非官方第三方封装，与腾讯无隶属关系。WorkBuddy Code CLI（原 CodeBuddy Code）版权归腾讯所有。

## 截图

![飞牛 fnOS 上的 WorkBuddy Code CLI 真机界面](docs/images/codebuddy-code-ui.png)

## 特性

- 原生 fpk：依赖应用中心 Node.js v24 运行时（`install_dep_apps=nodejs_v24`）与 WorkBuddy Code CLI，不内置 Node，不依赖 Docker，安装即用（支持 x86 与 ARM64）。
- 仅通过飞牛**统一网关**访问（`/app/codebuddy`），复用 NAS 登录态；不监听局域网端口。
- 应用以 `run-as: package` 的低权限包账号 `codebuddy` 运行，不需要 root；每个获准 NAS 用户按网关可信 UID 使用独立 CLI 实例、独立 HOME/会话/密码。
- supervisor 负责生命周期、身份校验与实例进程组清理；网关代理与 CLI 均在包账号 `codebuddy` 下运行。
- 多用户隔离是应用层逻辑隔离，不是不同 NAS UID 之间的 Unix 文件系统强制隔离；只授权可信用户。
- 子实例异常退出后由 supervisor 管理恢复，历史会话保留；多人实例会增加内存、进程与模型资源开销。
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

### 悬浮菜单、文件授权与彻底退出

- 页面右侧（可拖动并自动吸附左右边缘）提供 44px 悬浮按钮，菜单包含**文件授权**与**彻底退出**。
- **文件授权**列出当前 NAS 用户在 fnOS 中已授权给本应用的目录；默认工作目录 `users/<uid>/workspace` 始终保留且不可移除。添加目录会调用 fnOS 系统授权弹窗，确认后自动刷新列表；移除目录点击**保存授权**后生效。
- 文件授权依赖 fnOS 的 `trim.file.userAccess` API scope 与平台令牌 `TRIM_API_TOKEN`；平台不提供或接口不可用时显示"暂不支持文件授权"。
- **彻底退出**会先二次确认，再停止当前用户的实例并显示已停止占位页（不再提供旧的"仅关闭界面"选项）；**重新打开**会重新加载页面并按需启动实例。

### 权限模式（安装或"应用设置"里修改，修改后自动重启服务）

| 模式 | 说明 |
|---|---|
| `acceptEdits`（默认） | 自动接受文件编辑，其它命令仍需批准 |
| `auto` | 自动分类放行，适合无人值守；每次工具调用会触发模型安全评估，额外消耗大量 token，慎用 |
| `default` | 每次都询问 |
| `bypassPermissions` | 跳过全部确认，高危 |

### npm 镜像源（安装或"应用设置"里修改，默认腾讯云）

MCP / `npx` 等通过 npm 安装依赖时使用所选镜像源；包账号校验并保存 `wizard.env`，同时生成管理员配置的 `${TRIM_PKGETC}/npmrc`，各实例通过 `NPM_CONFIG_USERCONFIG` 使用这一份共享配置，生成 npmrc 时会拒绝无效镜像和符号链接。每个实例的 `cache`、`prefix` 仍指向实例目录，不引用依赖应用 `nodejs_v24` 的全局前缀。安装、升级与设置不再创建或修改旧共享 `home/.npmrc`。

| 镜像源 | 地址 |
|---|---|
| 腾讯云（默认） | `https://mirrors.cloud.tencent.com/npm/` |
| 阿里云 npmmirror | `https://registry.npmmirror.com/` |
| 华为云 | `https://repo.huaweicloud.com/repository/npm/` |
| npm 官方 | `https://registry.npmjs.org/` |

### 目录

- 每个 NAS UID 使用应用数据目录下的 `users/<uid>/home`（独立登录、设置、全局 skills）、`users/<uid>/workspace`（默认工作目录），以及独立 cache/tmp/logs；项目级 skills 随所选项目目录管理。不同 UID 不共享 CLI 登录态或会话；所有实例均以包账号 `codebuddy` 运行。
- 其它目录由界面选择，实际文件访问能力取决于低权限包账号 `codebuddy` 的系统权限与 ACL，而不是发起请求的 NAS 用户身份；应用的目录选择不是额外的系统授权或安全沙箱。同一共享目录的使用者仍可能通过 ACL 共享项目文件。
- 旧 `home`、旧会话、旧默认工作区（共享目录 `codebuddy`）升级时原位保留，不自动分配、不迁移、不删除也不改动；新版不再读写这些位置。
- 卸载默认**保留全部数据（含旧版本遗留数据）**。**删除数据但保留登录信息**仅保留各 NAS UID 独立 HOME（`users/<uid>/home`）内的 `CodeBuddyExtension` 目录与已知凭据路径，删除平台应用数据与配置目录中的其它内容（含 `npmrc` 和旧版本遗留数据）。**删除全部数据**清空平台应用数据与配置目录，并清理旧共享工作区 `codebuddy` 内文件（保留共享目录本身）；不删除用户选择的外部目录，不修改其 ACL。保留凭据不保证上游登录仍有效。
- supervisor 日志：`runtime/supervisor.log`；PID：`runtime/supervisor.pid`；仅包账号可访问的管理 socket：`control.sock`。每个实例的日志在 `users/<uid>/logs`，旧 `codebuddy-fnos.log` 不再被追加。

## 安全

Web 终端和 Agent 等同于 **低权限包账号 `codebuddy` 的 shell**。请只授权可信用户，不要把 NAS 直接暴露到公网。
访问链路：浏览器 → 飞牛网关（可信登录身份）→ `app.sock` → 包账号代理（同源与身份校验）→ supervisor 校验 NAS UID → 对应用户独立的 loopback CLI（实例独立密码）。应用不请求 root；supervisor 仅在应用代码及依赖应用 `nodejs_v24` 的 Node 可执行文件与父链不可被普通用户写入时启动，管理控制 socket 不对浏览器开放。

这是应用层的会话与数据目录隔离，不是普通 NAS 用户之间的 Unix 文件系统强制边界：所有实例共享低权限包账号 `codebuddy`，请只授权可信用户；NAS 管理员和 root 可读取应用数据。同一 NAS 账号的多个浏览器会共享该账号实例，系统 ACL 允许访问的共享文件仍可互相影响。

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
- 现有构建流程包含脚本语法检查、构建、产物校验和代理双 UID 测试（模拟上游）。生命周期与卸载测试只在具备非 root 包用户和 `nodejs_v24` 运行时测试路径时执行，否则明确跳过；这不替代 fnOS 实机验收。浏览器、supervisor 和控制协议的本地回归可运行 `node --test scripts/test-proxy.js scripts/test-browser.js scripts/test-supervisor.js scripts/test-lifecycle.js`。

### 本地

Windows PowerShell（无需 Git Bash / WSL，只构建 x64 `-x86.fpk`）：

```powershell
# 需要 Node.js（构建机）、npm、tar（Windows 10 1803+ 自带）
# 首次运行自动下载 Windows 版 fnpack 到 build/fnpack.exe，并校验 SHA256
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1

# 也可指定上游版本、本地小版本（不传 -Revision 时读 REVISION 文件）或复用已有 fnpack
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1 -UpstreamVersion 2.191.6 -Revision 1
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1 -UpstreamVersion 2.191.6 -Revision ''
powershell -ExecutionPolicy Bypass -File scripts/build-x64.ps1 -FnpPackPath C:\path\to\fnpack.exe
```

Linux / macOS / Git Bash：

```bash
# 需要 bash、Node.js（构建机）、npm、fnpack
FNPACK=/path/to/fnpack bash scripts/build.sh          # 默认 x86
FNPACK=/path/to/fnpack bash scripts/build.sh arm      # ARM64（arm64）
FNPACK=/path/to/fnpack bash scripts/build.sh all      # x86 + ARM64
```

- 产物在 `dist/`：`codebuddy-<包版本>-x86.fpk` 与 `codebuddy-<包版本>-arm.fpk`。Windows 上 fnpack 不保留可执行位，`build-x64.ps1` 与 `build.sh` 都会对**无签名调试包**自动修复权限并校验产物，因此 Windows 只能产出无签名调试包；签名包必须在 Linux 构建。
- 升级上游版本：修改 `VERSION`（或 `UPSTREAM_VERSION=x.y.z`），将 `REVISION` 重置为 `1`（或清空表示不带本地小版本），重新构建。
- 官方版本不变但仓库脚本/功能有修改：把 `REVISION` 递增（如 `1` → `2`），重新构建即可在 fnOS 上作为新版本升级。

## 已知限制

- 运行时依赖应用中心 `nodejs_v24`（`install_dep_apps=nodejs_v24` 自动安装/启用），包内不再内置 Node。按 fnOS 官方方式将 `/var/apps/nodejs_v24/target/bin` 置于 `PATH` 最前，`node`/`npm`/`npx` 由该依赖提供，不修改 fnOS 全局配置。
- 应用以 `run-as: package` 运行，无 root/cgroup 权限；停止时使用受管实例进程组清理，不依赖全局进程匹配。多用户实例增加资源开销。
- 本次架构尚未在 fnOS 实机验证；可信 UID 头、权限默认值、target 平台符号链接、package 运行权限映射、网关长连接与 iframe 登录都需实测，见 `TROUBLESHOOTING.md`。

## 许可证

本仓库的打包脚本与原创集成代码采用 [Apache License 2.0](LICENSE)，版权归 fncodebuddy contributors 所有，另见 [NOTICE](NOTICE)。

随包内置的 WorkBuddy Code CLI（原 CodeBuddy Code，`@tencent-ai/codebuddy-code`）版权归腾讯所有，按其自身许可条款分发，不在本仓库许可范围内。