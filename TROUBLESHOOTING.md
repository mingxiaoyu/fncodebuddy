# 排错

包账号 `codebuddy` 的 supervisor 日志在应用数据目录 `runtime/supervisor.log`，PID 在 `runtime/supervisor.pid`；每个 NAS UID 的实例日志在 `users/<uid>/logs`。旧 `codebuddy-fnos.log` 原位保留，不再追加。

| 现象 | 排查 |
|---|---|
| 应用启动失败 | 先看应用中心报错和 `runtime/supervisor.log`。Node 固定为依赖应用 `nodejs_v24` 的 `/var/apps/nodejs_v24/target/bin/node`，不自动退回其它应用或内置 Node；确认 `nodejs_v24` 已安装并启用 |
| 提示应用代码或父链不可信 | 检查实际 target、依赖 `nodejs_v24` 的 Node 可执行文件和所有应用执行代码是否被普通用户可写，目标树不能含符号链接/硬链接；应用 target 与 `nodejs_v24` target 平台链接本身可以解析到真实安装目录。必须停止旧写入者，从可信新 FPK 离线重新部署，脚本不自动修复 |
| 提示数据/runtime/日志不安全 | DATA_DIR 的实际父链不能被普通用户写入；`users` 父目录为包账号 0711、`runtime` 为包账号 0700，且必须属于当前包账号。旧日志链接、非包账号 runtime 或 PID 文件会被拒绝；不要递归 chown 旧数据给 NAS 用户 |
| 进程清理失败 | 应用以 `run-as: package` 运行，无 root/cgroup 权限；实例停止通过受管进程组清理，不依赖全局 `pkill`。检查是否有实例进程脱离进程组或启动失败 |
| 提示身份无效或 403 | 确认 fnOS 网关提供可信 UID/管理员身份，UID 对应可用 NAS 系统账号，非 root/包账号。检查同源校验与浏览器控制台，不要手工伪造管理员或 UID 头 |
| 看不到旧登录/历史 | 新实例按 NAS UID 独立登录；旧共享 HOME/会话原位保留，不分配、不迁移、不删除也不改动；卸载时选择删除全部数据会一并清理 |
| 默认目录或 skills 不同 | 默认目录为 `users/<uid>/workspace`，全局登录/设置/skills 随 `users/<uid>/home`；项目 skills 随所选项目。外部目录实际访问权限取决于包账号 `codebuddy` 的系统权限和 ACL，不是额外授权，也不等同于发起请求的 NAS 用户权限 |
| npm/npx 不可用或超时 | 通过安装/应用设置选择镜像。包账号保存 `wizard.env` 并生成共享的 `${TRIM_PKGETC}/npmrc`，各实例由 `NPM_CONFIG_USERCONFIG` 指定，`cache`、`prefix` 在实例目录内；不再写旧 HOME 的 `.npmrc`。npm/npx 由依赖应用 `nodejs_v24` 提供，需文件及父链不可被普通用户写入；确认依赖已安装并启用 |
| 关闭网页后任务等待 | `default`/`acceptEdits` 需要批准的操作会等待；可用后台任务。`auto` 有额外模型评估开销，`bypassPermissions` 高危 |
| 多人使用资源增长 | 每个 UID 有独立 CLI、端口和实例状态；规划 NAS 内存/进程和模型额度，不保证多用户资源成本等同单实例 |
| 停止超时或 PID 身份不符 | main 仅停止严格验证的本应用包账号 supervisor；超时保留 PID/socket 并报告失败，不误杀其它 CLI。检查日志和受管实例进程组后由管理员处理 |
| 卸载后共享目录仍存在 | 共享目录由平台管理，目录本身保留；选择删除全部数据会清空目录内旧工作区文件，保留或仅保留登录不会清理。外部目录和 ACL 不变。仅保留凭据不保证上游登录仍有效 |
| 桌面空白/长连接断开 | 检查浏览器控制台、网关空闲超时与 iframe 登录；刷新页面可能恢复历史和尾随，具体行为仍需实机验证 |

## 手工检查（SSH，管理员或应用包账号 `codebuddy`）

```bash
ls -l /var/apps/codebuddy/target/app.sock
/var/apps/nodejs_v24/target/bin/node /var/apps/codebuddy/target/gateway/ctl.js /var/apps/codebuddy/target/app.sock health
/var/apps/nodejs_v24/target/bin/node /var/apps/codebuddy/target/gateway/ctl.js /var/apps/codebuddy/var/control.sock health
/var/apps/nodejs_v24/target/bin/node /var/apps/codebuddy/target/gateway/ctl.js /var/apps/codebuddy/var/control.sock jobs
/var/apps/codebuddy/cmd/main status
```

`app.sock` 的 health 只查询无身份健康接口；health/jobs/stop 管理协议为仅包账号可访问的 Unix socket 上的 newline JSON `{ "op": "health" | "jobs" | "stop" }`。不要把 control.sock 改成其他用户可写，也不要给 jobs 注入伪造管理员 HTTP 头。

本次架构尚未在 fnOS 实机验证。部署前需要确认：网关可信身份头不可被客户端覆盖、package 运行账号映射、系统 ACL、平台 target/data 符号链接、受管进程组完整停止、多个独立账号的登录/skills/目录行为、升级旧数据原位保留，以及网关长连接和 iframe 登录。
