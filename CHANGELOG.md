# Changelog

## 2.191.6

- 升级上游 `@tencent-ai/codebuddy-code` 至 2.191.6。
- 修复停止应用后 codebuddy 子进程残留为孤儿（PPID=1）的问题：proxy 退出顺序修正、停止兜底按进程路径/用户名清理。

## 2.191.3

- 首个版本：封装 `@tencent-ai/codebuddy-code@2.191.3`（x86 + ARM64）。
- 构建脚本支持 `x86` / `arm` / `all`，分别输出 `-x86.fpk` 与 `-arm.fpk`。
- 统一网关访问、仅管理员、专用低权限用户。
- supervisor 崩溃自愈；关闭自动更新；可配置权限模式与会话保留天数。