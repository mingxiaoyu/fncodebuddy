# 统一网关接入规范

飞牛 fnOS 应用开发 · 通过统一网关暴露 Web 服务与 WebSocket 的接入约定。

---

## 1. 模型

统一网关为应用提供 fnOS 访问域名下的稳定 URL（`/app/{appname}`）：请求先由 fnOS 校验用户会话，再转发到应用的本地 Unix Socket。

```text
客户端 ── https://<fnOS 域名>/app/<appname>/… ──▶ fnOS 统一网关
                                                      │  ${TRIM_APPDEST}/app.sock
                                                      ▼
                                               应用服务（监听 Socket）
```

三条基本原则：

1. **网关只回答"用户是否登录 fnOS"，业务权限由应用自己判定**（数据归属、管理接口、高风险操作）。
2. **用户身份只认网关转发的 Header**，不信客户端自报的用户 ID。
3. **登录态 ≠ 请求来自你的页面**：跨站校验（同源）必须由应用自己做。

---

## 2. 接入配置

在 `app/ui/config` 声明入口：

```json
{
  ".url": {
    "myapp.main": {
      "title": "My App",
      "icon": "images/icon_{0}.png",
      "type": "iframe",
      "protocol": "",
      "gatewayPrefix": "/app/myapp",
      "gatewaySocket": "app.sock",
      "url": "/app/myapp",
      "allUsers": true
    }
  }
}
```

- `gatewayPrefix`：`/app/{appname}`（可加自定义子路径），URL 安全、避免点号、跨版本保持稳定。
- `gatewaySocket`：只写 Socket 文件名；文件放在已安装应用的 `target` 目录（脚本用 `${TRIM_APPDEST}` 定位）。
- `protocol`、`port` 在统一网关入口下被忽略。
- HTTP 与 WebSocket 路由都保持在 `gatewayPrefix` 下；服务在路由前统一剥离前缀，带/不带前缀两种请求都可用。

服务约定：

- 只监听 `${TRIM_APPDEST}/app.sock`，不额外开放 TCP 端口。
- Socket 权限 `0600`（配置可信网关 GID 时 `0660`），启动清理残留、退出删除；以低权限包账号运行，不用 root，不放宽 Socket 权限绕过鉴权。

---

## 3. 用户身份 Header

请求通过会话校验后，网关转发：

| Header | 说明 | 示例 |
| --- | --- | --- |
| `X-Trim-Userid` | 当前用户 UID | `1000` |
| `X-Trim-Isadmin` | 是否管理员 | `true` / `false` |
| `X-Trim-Username` | 用户名 | `admin` |

```http
GET /app/myapp/list HTTP/1.1
X-Trim-Userid: 1000
X-Trim-Isadmin: true
X-Trim-Username: admin
```

使用规则：

1. **只认这三个头**；query、body、cookie、自定义头里的用户 ID 一律不作授权依据（可用于一致性比对，见 §6）。
2. **三个头缺失即拒绝**（fail-closed）。
3. `X-Trim-Userid`：纯数字、可解析为有效 UID；`X-Trim-Username`：白名单（如 `^[A-Za-z0-9._-]{1,64}$`），不含 `..`、不以 `.` 开头、无路径分隔符与控制字符——凡拼接用户目录/文件名必须先过白名单；`X-Trim-Isadmin`：严格 `true`/`false`，管理员判定只来自这里。
4. **只接受单值**：同名头出现多次或值不唯一即拒绝。头名大小写不敏感读取。
5. 校验通过后，将 `{uid, username, is_admin}` 注入服务端上下文；用户数据按 uid 或白名单校验后的 username 隔离。
6. 应用只监听网关可达的 Socket，并校验连接对端确为网关（如 `SO_PEERCRED` UID/GID 白名单）——Header 只有在"连接对端可信"的前提下才可信。
7. 自定义头可能被网关剥离：不要把安全判断建立在"某自定义头一定存在"上，需有不依赖它的兜底。
8. 再代理到上游时，先剥离 `X-Trim-*`、`Authorization`、`Cookie` 等头，由自己注入上游认证。
9. 响应不设宽松 CORS（尤其不用 `Access-Control-Allow-Origin: *`）；含用户数据的 API 响应加 `Cache-Control: no-store`。

---

## 4. 跨站防护

### 威胁

- **CSRF**：攻击站诱导已登录浏览器请求 `/app/{appname}/…`，网关会带上登录态转发——只看 `X-Trim-*` 就会把攻击站的请求当成合法操作。
- **跨站读取**：靠 CORS 配置错误读取 API 响应。
- **点击劫持**：页面被第三方站点 iframe 嵌入。

### 同源校验规则

对携带 `Origin` 的请求：

1. `Sec-Fetch-Site` 优先：`same-origin` 信任；`cross-site` / `same-site` **一律拒绝**。
2. `Origin` 与 `Host` 比对：主机名必须一致；`Host` 不带端口时按主机名匹配（网关可能剥端口）；带端口时端口须一致（缺省按 80/443）。不一致仅当 `Origin` 在显式允许来源列表（精确匹配）中才放行。
3. `Origin` 缺失不直接拒绝（网关可能不转发），但不放宽其他校验。
4. WebSocket 升级**不依赖** `Origin`/`Host` 比对（网关会改写 `Host`，无法据此证明同源）：升级必须携带 `/api/session` 签发的一次性 token（短时效、单次使用、绑定 UID，见 §5.6），缺失或无效即拒绝。不设任何域名白名单放行。

### 配套

- 不用 CORS 代替同源校验；需跨源读取的接口单独窄范围开放并配 CSRF token。
- 写操作拒绝跨站请求，可额外要求自定义头（跨站会触发 CORS 预检而被拒）或一次性 token，并注意 §3.7 的兜底。
- iframe 嵌入：响应移除 `X-Frame-Options`，CSP `frame-ancestors` 用来源白名单（系统桌面域）而不是去掉。
- 不依赖 `Set-Cookie` 维持应用会话；缓存按用户隔离（`no-store` / 带哈希静态资源 / Service Worker 与本地存储）。

---

## 5. WebSocket

- 复用同一网关前缀与 Socket，放在稳定子路径（如 `/app/myapp/ws`）。

```js
const wsProtocol = window.location.protocol === "https:" ? "wss:" : "ws:";
const socket = new WebSocket(`${wsProtocol}//${window.location.host}/app/myapp/ws`);
```

1. **握手即鉴权**：升级请求同样携带 `X-Trim-*` 身份，执行与 HTTP 相同的身份与跨站（Origin / Sec-Fetch-Site）校验，不过即拒绝升级。
2. **连接绑定网关身份**：建立后绑定 `X-Trim-Userid`，后续消息按此身份处理。
3. **不信消息里的用户 ID**：消息体中的任何 uid 字段都不能切换或指定用户。
4. **身份变化即断开**：感知到登录用户变化时主动关闭旧连接。
5. 消息治理：大小上限、速率限制、空闲/最大寿命超时、关闭时回收资源。
6. 需要更强校验时可用一次性连接 token（短时效、单次使用、绑定 UID、握手时消费）；token 接口本身也要过身份校验、响应不带 CORS。

---

## 6. 其他约定

- **防身份漂移（`X-CodeBuddy-User`）**：前端所有自身请求必须附带与登录身份一致的声明头 `X-CodeBuddy-User: <当前 uid>`；WebSocket / EventSource 等无法自定义头的场景改用 `__fnos_uid` 查询参数。服务端要求该声明（头或参数）最多出现一次，且必须与 `X-Trim-Userid` 完全一致，不一致返回 `409`；`/api/*` 业务请求（SSE 走查询参数的特例除外）要求 `X-CodeBuddy-User` 恰好出现一次，缺失同样返回 `409`。网关自身拒绝的响应统一附带不可伪造的标记头 `X-Fncb-Gateway-Error: 1`；前端仅在收到 `409`，或带该标记的 `403` 时停止页面、清本地缓存与在途连接；上游业务接口（如列举未授权目录）透传返回的普通 `403` 不带标记，前端应原样交由页面展示正常错误。该头只作比对、不能替代网关身份，授权仍以 `X-Trim-Userid` 为准。
- **文件与输入**：拒绝 `..` 穿越、只从预期目录提供文件、不暴露密钥/数据库/配置/私有日志；公开回调路径窄而明确。
- **数据隔离**：用户数据目录 `0700`、文件 `0600`、原子写入、拒绝符号链接。
- **日志**：只记元数据（UID、会话 ID、时间、关闭原因）；不记密码、token、私钥、用户输入输出。
- **健康检查**：可提供无身份端点，只返回就绪状态。

---

参考：[统一网关（官方文档）](https://developer.fnnas.com/docs/core-concepts/gateway-registration/index.md) · [文档索引](https://developer.fnnas.com/llms.txt)
