# 排错

日志：应用数据目录下的 `codebuddy-fnos.log`（SSH 登录后在 `/var/apps/codebuddy/var/`）；崩溃循环后会生成 `crash.log`。

| 现象 | 排查 |
|---|---|
| 应用启动失败 | 看 `codebuddy-fnos.log` 最后几十行；应用中心里的报错来自生命周期脚本写入的信息 |
| 桌面图标打开空白 | 先用 `type: url`（新标签页）验证是否是 iframe 被拦；检查浏览器控制台 |
| 提示"仅管理员可用" | 入口仅管理员可见，请用管理员账号 |
| 提示"正在重启" | codebuddy 子进程崩溃重启中，稍后刷新；反复出现看日志 |
| 关闭网页后任务停了 | 权限模式为 `default` 时会等待批准；改为 `auto`，或用 Agent View 派发后台任务 |
| 长时间不操作后页面断线 | 网关空闲超时所致；刷新页面，会回放历史并继续尾随 |

## 手工检查（SSH）

```bash
ls -l /var/apps/codebuddy/target/app.sock          # 应是 socket
/var/apps/codebuddy/target/node/bin/node /var/apps/codebuddy/target/gateway/ctl.js /var/apps/codebuddy/target/app.sock health; echo $?
/var/apps/codebuddy/cmd/main status
```