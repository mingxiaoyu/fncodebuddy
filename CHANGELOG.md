# Changelog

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