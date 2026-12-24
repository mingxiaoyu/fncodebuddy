# Changelog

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