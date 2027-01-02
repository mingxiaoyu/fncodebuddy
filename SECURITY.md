# 安全策略

## 支持的版本

仅最新 Release 版本接收安全修复。请先升级到最新版本再复现问题。

## 报告漏洞

**不要通过公开 Issue 报告安全问题。**

请使用 GitHub 私密漏洞报告：

1. 打开本仓库的 **Security** → **Report a vulnerability**（[新建私密报告](https://github.com/mingxiaoyu/fncodebuddy/security/advisories/new)）。
2. 说明受影响版本、复现步骤、影响范围，以及可选的修复建议或 PoC。
3. 报告中请勿包含真实账号密码、NAS 登录凭据、Token 或包含隐私的会话内容。

维护者会尽快确认并在修复发布后再公开细节。请给修复和升级留出合理时间。

## 适用范围

本仓库负责：

- fpk 打包脚本、生命周期脚本与安装/升级/卸载向导；
- `app/gateway/proxy.js`、`supervisor.js`、`proxy-bootstrap.js`、`user-launch.js` 与 `ctl.js`（网关鉴权、同源校验、身份校验与进程管理）；
- 应用配置与默认权限设置。

以下问题不属于本仓库范围，请直接反馈给上游：

- WorkBuddy Code CLI（原 CodeBuddy Code，`@tencent-ai/codebuddy-code`）本体及官方 Web UI 的漏洞，请通过腾讯官方渠道反馈；
- 飞牛 fnOS 系统、统一网关或应用中心的漏洞，请反馈给飞牛官方。

## 安全模型与使用注意

- Web 终端和 Agent 等同于低权限包账号 `codebuddy` 的 shell（不是对应 NAS 用户的系统 UID shell），只应授权可信用户。入口面向所有已登录且具有应用访问权限的 fnOS 用户，不要把 NAS 管理面或应用直接暴露到公网。
- 应用以 `run-as: package` 运行，不请求 root；supervisor 校验网关可信 UID、管理独立实例和进程组清理，代理与各 CLI 均在包账号 `codebuddy` 下运行，使用按 UID 分开的 HOME、登录态、会话和 skills。
- 网关提供的身份头是信任边界，不能把任意浏览器自报 UID 当作授权。仅包账号可访问的 `control.sock` 使用 Unix newline JSON 控制协议，不以伪造管理员 HTTP 头查询任务；控制 socket 不暴露给浏览器。
- 启动前只准备明确的实际应用 target，要求依赖应用 `nodejs_v24` 的真实 Node 可执行文件、应用代码和父链不可被普通用户写入；目标树中的符号链接被拒绝，应用 target 与 `nodejs_v24` target 平台链接仅用于解析安装目录。不修改其它应用或系统祖先的所有权，也不自动修复旧可写应用代码；首次迁移需停止旧写入者，从可信新 FPK 离线重新部署。
- DATA_DIR 顶层、users 父目录和 runtime 由包账号保护；旧共享 HOME/日志/工作区原位保留，不递归 chown、不自动分配给 NAS 用户。不追加不可信旧日志、不执行任意 wizard 配置；卸载在目录描述符下原位清理，不删除外部目录或旧共享资源。
- 安装或设置中的 `auto`/`bypassPermissions` 会改变风险面。目录选择不是系统授权或安全沙箱，CLI 可访问系统权限和 ACL 允许的路径；同一共享目录中的项目文件仍可互相影响。
- 多用户隔离是应用层的独立实例、独立密码与独立数据目录，不是普通 NAS UID 之间的 Unix 文件系统强制隔离：所有实例共享包账号 `codebuddy`，不对 NAS root/管理员保密；管理员可以读取应用数据、改变权限，同一 NAS 账号的浏览器共享实例。
- 无 root/cgroup 权限；停止通过受管实例进程组清理，不全局匹配/杀死其它 CodeBuddy CLI。多个实例增加资源开销。
- 新架构尚未在 fnOS 实机验证：可信身份头、package 运行权限映射、平台链接和 ACL 行为需部署前确认。

## 英文摘要

Report security vulnerabilities privately via [GitHub Security Advisories](https://github.com/mingxiaoyu/fncodebuddy/security/advisories/new). Do not open public issues for security problems. Only the latest Release is supported. Issues in the bundled `@tencent-ai/codebuddy-code` should be reported to Tencent; issues in fnOS itself should be reported to fnOS. The app runs as the low-privilege package account `codebuddy` with `run-as: package` and requests no root; all per-UID CLI instances share that account, so multi-user separation is logical rather than a Unix filesystem security boundary.
