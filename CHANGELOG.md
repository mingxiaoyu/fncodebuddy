# Changelog

## 2.193.0-2

- 按 NAS UID 隔离每个用户的独立工作区、CLI 实例与 Web UI，网关改为每用户 supervisor 架构；升级需确认，全量卸载时清理旧共享工作区并在保留登录态时保留 `CodeBuddyExtension`
- 网关加固：使用共享 npmrc 与 Node PATH、兼容 nologin 飞牛账户、WebSocket 升级改用绑定 UID 的一次性 token、浏览器 POST body 原样透传；区分网关身份拒绝与上游业务 403，并补充 trim API 请求失败诊断
- 新增 fnOS 文件授权与注入式悬浮菜单、移动端扫码登录辅助、用户级停止动作与宿主退出桥接；依赖应用中心 Node.js v24 运行时与 `micro_app` 模式
- 补充网关集成指南、注入 UI 开发规范与 `X-CodeBuddy-User` 防漂移约定，并完善浏览器、网关、supervisor 与生命周期回归测试
- 新增内置默认技能 `agent-home-colleague`：构建时将 `docs/skills` 打包到 CLI `builtin/skills` 并纳入产物校验；分身创建权限询问与界面选项保持一致

## 2.193.0-1

- 自动同步上游 `@tencent-ai/codebuddy-code` 至 2.193.0。

## 2.192.0-4

- 修复 daemon 汇总本地 worker 指标时缺少认证导致监控页显示 异常 / HTTP 401 的问题
- 权限模式默认改为 acceptEdits，并在安装向导、应用中心描述与文档中提醒 auto 模式会触发模型安全评估、额外消耗大量 token

## 2.192.0-3

- 应用更名为 WorkBuddy Code CLI（原 CodeBuddy Code），同步更新界面标题、安装向导与文档
- 刷新应用中心描述，维护者改为 Tencent
- 共享目录仅声明 `codebuddy` 根目录，默认工作区仍位于 `codebuddy/workspace`；卸载清理逻辑同步适配
- CI 调整为推送 `main` 或手动触发仅构建并上传 artifact，仅推送 `v*` tag 时发布 Release；构建前校验开发者证书

## 2.192.0-2

- 修复网关重复关闭信号处理，避免向已升级的 WebSocket 隧道写入 HTTP 502 响应
- 采用 Apache-2.0 许可证，补充 SECURITY 说明、英文 README 与界面截图
- 新增 Issue 与 Pull Request 模板

## 2.192.0-1

- 自动同步上游 `@tencent-ai/codebuddy-code` 至 2.192.0。

## 2.191.9-3

- 修复飞牛 App 局域网内打开 CodeBuddy 时页面空白、静态资源与接口返回 403 的问题：App 内置 WebView/代理会把 Host 改写为局域网 IP，而页面 Origin 是 `https://<fnid>.app.5ddd.com:<端口>`；网关同源校验现按浏览器不可伪造的 `Sec-Fetch-Site` 判断，`same-origin` 放行，`cross-site` / `same-site` 拒绝，并将 `CB_ALLOWED_ORIGINS` 扩展到普通 HTTP 请求。
- 终端 WebSocket 升级兼容飞牛 App / 本地反代场景：Host 与 Origin 不一致且无 `Sec-Fetch-Site` 时，放行 `https://*.fnos.net`、`https://*.5ddd.com` 及 `CB_ALLOWED_ORIGINS` 来源。
- 更新 `TROUBLESHOOTING.md` 的 403 与 WebSocket 排错说明，并补充对应回归测试。

## 2.191.9-2

- 安装与应用设置向导新增 npm 镜像源选择，默认腾讯云镜像（`https://mirrors.cloud.tencent.com/npm/`），可选阿里云 npmmirror、华为云、npm 官方源；写入应用私有 `home/.npmrc` 并注入 `npm_config_registry`，供 MCP / `npx` 等使用。
- 卸载向导在"删除数据"时支持选择保留登录信息（仅保留账号登录凭据，删除会话历史、应用设置、日志与工作区文件），并保留"删除全部数据"选项。
- 共享目录同时声明 `codebuddy` 根目录与 `codebuddy/workspace`：工作区恢复为 `codebuddy/workspace`，应用同时拥有 `codebuddy` 根目录权限；路径解析与卸载清理兼容两种共享路径。
- 补充向导设置与卸载保留登录信息的自动化测试。

## 2.191.9-1

- 自动同步上游 `@tencent-ai/codebuddy-code` 至 2.191.9。

## 2.191.6-1

- 引入本地小版本号 `REVISION`（可选，非负整数）：包版本为 `<上游版本>` 或 `<上游版本>-<本地整数>`；上游未变但脚本有修改时递增即可触发 fnOS 升级。
- 版本号变化（`VERSION` / `REVISION` 提交到 main）时自动触发构建并发布 Release。
- 新增每日北京时间 02:00 检查上游 npm 版本的 GitHub Actions 工作流，发现更新自动同步 `VERSION` / `manifest` / `CHANGELOG` 并触发构建发布。

## 2.191.6

- 升级上游 `@tencent-ai/codebuddy-code` 至 2.191.6。
- 修复停止应用后 codebuddy 子进程残留为孤儿（PPID=1）的问题：proxy 退出顺序修正、停止兜底按进程路径/用户名清理。

## 2.191.3

- 首个版本：封装 `@tencent-ai/codebuddy-code@2.191.3`（x86 + ARM64）。
- 构建脚本支持 `x86` / `arm` / `all`，分别输出 `-x86.fpk` 与 `-arm.fpk`。
- 统一网关访问、仅管理员、专用低权限用户。
- supervisor 崩溃自愈；关闭自动更新；可配置权限模式与会话保留天数。