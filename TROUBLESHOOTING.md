# 排错

日志：应用数据目录下的 `codebuddy-fnos.log`（SSH 登录后在 `/var/apps/codebuddy/var/`）；崩溃循环后会生成 `crash.log`。

| 现象 | 排查 |
|---|---|
| 应用启动失败 | 看 `codebuddy-fnos.log` 最后几十行；应用中心里的报错来自生命周期脚本写入的信息 |
| 桌面图标打开空白 | 先用 `type: url`（新标签页）验证是否是 iframe 被拦；检查浏览器控制台 |
| 提示"仅管理员可用" | 入口仅管理员可见，请用管理员账号 |
| 静态资源或接口返回 403 | 看 `codebuddy-fnos.log` 里的 `deny 403`：`non-admin` 表示未经管理员登录态（网关未带 `X-Trim-Isadmin: true`）；`origin` 表示 Host/Origin 同源校验失败。fnOS 网关转发时会去掉 Host 端口，代理已兼容网关 Host 不带端口的情况；经 FN Connect（`xxx.fnos.net`）或飞牛 App（页面 Origin 形如 `https://<fnid>.app.5ddd.com:<端口>`）访问时，网关会把 Host 改为 `localhost` 或局域网 IP，代理按浏览器不可伪造的 `Sec-Fetch-Site` 判断：`same-origin` 放行，`cross-site`/`same-site` 拒绝；也可用 `CB_ALLOWED_ORIGINS` 配置额外可信 Origin。升级应用后生效 |
| 工作区工具点"终端"报 WebSocket 403 / 连不上 | 终端走 `wss://<域名>/app/codebuddy/api/v1/pty/<id>/ws`。Chrome 的 WebSocket 握手可能不发送 `Sec-Fetch-Site`，经 FN Connect/飞牛 App 时 Host 又会是 `localhost` 或局域网 IP，因此代理在 WS 升级且 Host 不一致时额外按 `Origin` 放行：仅允许 `https://*.fnos.net`、`https://*.5ddd.com` 或 `CB_ALLOWED_ORIGINS`（逗号分隔的完整 Origin）配置的来源；非 WS 请求、跨站 Origin、`http://` 来源仍拒绝。同时代理会把升级路径的 `/app/codebuddy` 前缀去掉再转发给 CodeBuddy（其 PTY WS 路由不识别 `--base-path`）。日志里 `deny 403 upgrade reason=...` 可看具体拒绝原因。升级应用后生效 |
| 提示"正在重启" | codebuddy 子进程崩溃重启中，稍后刷新；反复出现看日志 |
| npm / `npx` 安装依赖很慢或超时 | 在"应用设置"中切换 npm 镜像源（默认腾讯云）；设置写入应用数据目录的 `home/.npmrc` 并注入 `npm_config_registry`，修改后重启服务生效 |
| 关闭网页后任务停了 | 权限模式为 `default` 或 `acceptEdits` 时，需要批准的操作会等待处理；可用 Agent View 派发后台任务，或改用 `auto`（会为工具调用触发模型安全评估，额外消耗大量 token，慎用） |
| 长时间不操作后页面断线 | 网关空闲超时所致；刷新页面，会回放历史并继续尾随 |
| Agent 里报 `/bin/sh: ... node: not found` | 原因通常有两层：① WorkBuddy Code CLI 沙箱（auto 模式默认开启）把 `PATH` 固定为 `/usr/bin:/bin:/usr/sbin:/sbin`，看不到应用内置 node；② WorkBuddy Code CLI shell 快照/登录 rc 会重置 `PATH`。代理已默认在 `--settings` 中设 `sandbox.enabled=false`，并在子进程中注入 `CODEBUDDY_NODE_BIN`、`PATH` 及 `CODEBUDDY_SHELL_PREPEND_PATH`（指向内置 node 目录与私有 shim；快照加载后再前置到 shell PATH）。重新打包安装即可。需保留沙箱可设 `CB_SANDBOX=1`（此时需自行让 `node` 出现在沙箱 PATH 中） |

## 手工检查（SSH）

```bash
ls -l /var/apps/codebuddy/target/app.sock          # 应是 socket
/var/apps/codebuddy/target/node/bin/node /var/apps/codebuddy/target/gateway/ctl.js /var/apps/codebuddy/target/app.sock health; echo $?
/var/apps/codebuddy/cmd/main status
```