# 注入式悬浮菜单：文件授权 / 彻底退出

实现规格，供开发直接照做。可交互原型见 [`docs/injected-menu.html`](injected-menu.html)（浏览器打开即可：可拖动悬浮球、展开菜单、操作两个弹窗）。

通用注入约束（内联样式、`makeElement`、`pointer-events`、安全区、`display` 显隐等）见 [`docs/injected-ui.md`](injected-ui.md)，本文件只写本功能的具体要求。

---

## 1. 目标与范围

1. 在宿主页面注入一个**可拖动**的悬浮球，轻点展开菜单，菜单两项：「文件授权」「彻底退出」。
2. 点击「文件授权」→ **文件授权弹窗**（查看 / 添加 / 移除授权目录，保存）。
3. 点击「彻底退出」→ **彻底退出确认弹窗** → 停止当前用户实例 → 展示已停止占位页。
4. **删除**现有右侧中部「关闭」竖条，以及它对应的「仅关闭界面 / 停止我的实例并关闭 / 取消」三选一弹窗；不保留「仅关闭界面」分支。
5. 保留已停止占位页（`已停止当前用户的实例`）与 `重新打开` 行为。

状态流转：

```text
悬浮球（收起）
  ├─ 按住拖动 ──→ 拖动中 ──松手──→ 吸附最近左右边缘（回到收起）
  └─ 轻点 ──→ 菜单展开
                ├─ 轻点外部 / Esc / 再点球 ──→ 收起
                ├─ 文件授权 ──→ 文件授权弹窗 ──取消/遮罩/Esc──→ 收起（丢弃未保存改动）
                │                              └─保存授权──→ 保存中 → 成功关闭 + 轻提示
                └─ 彻底退出 ──→ 彻底退出确认 ──取消/遮罩/Esc──→ 收起
                                  └─彻底退出并停止实例──→ 正在退出… → 已停止占位页
```

---

## 2. 悬浮球（入口）

| 项 | 要求 |
| --- | --- |
| 外观 | 44×44 圆形按钮，`background:#2563eb`，白色三横线图标，`box-shadow:0 6px 20px rgba(0,0,0,.28)` |
| 定位 | `position:fixed; left:0; top:0; width:44px; height:44px; z-index:2147483643`，用 `transform:translate3d(x,y,0)` 移动 |
| 默认位置 | `x = innerWidth - 44 - 8`，`y = round(innerHeight * 0.32)`；不要放在右侧正中，避免压到底部输入框工具栏 |
| 拖动 | Pointer Events：`pointerdown` 记录 `setPointerCapture`；位移 ≥ 6px 算拖动；`pointermove` 更新位置并 `preventDefault()`；`pointerup` / `pointercancel` 结束 |
| 轻点 | 位移 < 6px 时在 `pointerup` 里切换菜单显隐，**不要再监听 `click`**，否则拖动结束会误触 |
| 吸附 | 松手后吸附到最近一侧边缘：`x = 中心在左半屏 ? 8 : innerWidth - 44 - 8`，`y` 保持 |
| 边界 | `x ∈ [8, innerWidth-44-8]`，`y ∈ [8, innerHeight-44-8]`；用 `Math.max` 防止窗口比按钮还小时出现负值 |
| 方向 | `data-side="left" | "right"`，由球心与 `innerWidth/2` 比较得出，用于决定菜单向左还是向右展开 |
| 视口变化 | 监听 `resize`、`orientationchange`、`visualViewport.resize`，按当前 `(x,y)` 重新 clamp，防止键盘弹起/旋转后出屏 |
| 触屏样式 | `touch-action:none; user-select:none; -webkit-user-select:none; -webkit-tap-highlight-color:transparent`；`contextmenu` 上 `preventDefault()` 防止长按菜单 |
| 事件隔离 | `pointerdown` / `mousedown` / `touchstart` 在悬浮球容器上 `stopPropagation()`，不拦截 `click` |
| 键盘 | `type="button"`、`aria-haspopup="menu"`、`aria-expanded`、`aria-label="打开 WorkBuddy 菜单"`、`title="WorkBuddy 菜单"` |
| 位置持久化 | 不持久化。`installStorage()` 把 `localStorage` 换成内存代理、`stop()` 还会清空 `memories`，刷新后回到默认位置即可，不要为此改白名单 |

DOM：

```html
<div class="fab-wrap" data-fncb-menu-root data-side="right">
  <button data-fncb-menu-trigger aria-haspopup="menu" aria-expanded="false">…</button>
  <div data-fncb-menu role="menu" hidden>
    <button role="menuitem" data-fncb-menu-item="auth">文件授权</button>
    <button role="menuitem" data-fncb-menu-item="exit">彻底退出</button>
  </div>
</div>
```

拖拽参考实现（与原型一致）：

```js
let px = 0, py = 0, dragging = false, moved = false, pid = null, sx = 0, sy = 0, bx = 0, by = 0;
const MARGIN = 8, DRAG_THRESHOLD = 6;

const clampPos = (x, y) => {
  const w = wrap.offsetWidth, h = wrap.offsetHeight;
  return [
    Math.min(Math.max(x, MARGIN), Math.max(MARGIN, innerWidth - w - MARGIN)),
    Math.min(Math.max(y, MARGIN), Math.max(MARGIN, innerHeight - h - MARGIN)),
  ];
};
const place = (x, y) => {
  [px, py] = clampPos(x, y);
  wrap.style.transform = `translate3d(${px}px,${py}px,0)`;
  wrap.setAttribute('data-side', px + wrap.offsetWidth / 2 < innerWidth / 2 ? 'left' : 'right');
  if (menuOpen) positionMenu();
};

fab.addEventListener('pointerdown', e => {
  if (e.button) return;
  dragging = true; moved = false; pid = e.pointerId;
  sx = e.clientX; sy = e.clientY; bx = px; by = py;
  fab.setPointerCapture(pid);
  e.stopPropagation();
});
fab.addEventListener('pointermove', e => {
  if (!dragging) return;
  const dx = e.clientX - sx, dy = e.clientY - sy;
  if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
  if (!moved) setMenu(false);
  moved = true;
  place(bx + dx, by + dy);
  e.preventDefault();
});
const endDrag = () => {
  if (!dragging) return;
  dragging = false;
  if (fab.hasPointerCapture(pid)) fab.releasePointerCapture(pid);
  if (moved) {
    const edge = px + wrap.offsetWidth / 2 < innerWidth / 2 ? MARGIN : innerWidth - wrap.offsetWidth - MARGIN;
    place(edge, py);
  } else {
    setMenu(!menuOpen);
  }
};
fab.addEventListener('pointerup', endDrag);
fab.addEventListener('pointercancel', endDrag);
```

---

## 3. 弹出菜单

- 容器：`position:absolute; top:50%; transform:translateY(-50%)`，放在 `.fab-wrap` 内部，随球一起移动；不要单独 `fixed`。
- 方向：`[data-side="right"]` 时贴球左侧 `right: calc(100% + 8px)`；`[data-side="left"]` 时贴右侧 `left: calc(100% + 8px)`。
- 靠近上下边缘：球心上方放不下（`cy - 菜单高/2 < 12`）时改为 `top:0`（加 class `top`）；下方放不下时改为 `bottom:0; top:auto`（加 class `bottom`）；两种情况都 `transform:none`。
- 样式：`min-width:116px; padding:6px; background:#fff; border:1px solid #e5e7eb; border-radius:12px; box-shadow:0 10px 30px rgba(0,0,0,.18); gap:6px`。
- 菜单项：整行 `display:flex; gap:8px; padding:10px 12px; border-radius:8px; font-size:13px; font-weight:500; white-space:nowrap`，各带 15px 线性图标：
  - 文件授权：`color:#1d4ed8`，hover/focus `background:#eff6ff`
  - 彻底退出：`color:#b42318`，hover/focus `background:#fef3f2`
- 开合：
  - 轻点球切换；菜单打开时再点球收起。
  - 在 `document` 上以**捕获阶段**监听 `pointerdown`，`!wrap.contains(e.target)` 时收起。
  - `Esc` 收起菜单（若当前有弹窗打开，由弹窗优先处理）。
  - 点菜单项：先收起菜单，再打开对应弹窗。

---

## 4. 文件授权弹窗

### 4.1 结构（`data-fncb-auth-dialog`，`z-index:2147483645`）

- 全屏遮罩：`position:fixed; inset:0; display:none; align-items:center; justify-content:center; padding:16px; background:rgba(0,0,0,.45)`，打开时置 `display:flex`。
- 卡片：`width:100%; max-width:400px; max-height:90vh; overflow:auto; padding:20px; background:#fff; border-radius:16px; box-shadow:0 12px 40px rgba(0,0,0,.35)`。
- 标题：`文件授权`（17px / 600）。
- 说明：`允许 WorkBuddy 访问以下目录中的文件。移除目录只收回访问权限，不会删除文件。`
- 目录列表（`data-fncb-auth-list`）：每行 `padding:9px 10px; border:1px solid #e5e7eb; border-radius:10px; background:#fafafa`：
  - 路径：等宽字体 12px，单行省略，`title` 写完整路径。
  - `removable: false`：右侧 badge「默认」（`#eef2ff` 底、`#3730a3` 字），不可移除。
  - `removable: true`：右侧文字按钮「移除」（`#b42318`），点击立即从待保存列表删除并重渲染。
  - 列表 `max-height:176px; overflow:auto`。
- 新增区：输入框（占位 `输入目录绝对路径，例如 /vol1/1000/docs`）+「添加」按钮；输入框 `Enter` 等同点击「添加」。
- 错误区（`data-fncb-auth-error`，`role="alert"`）：`min-height:18px; color:#b42318; font-size:12px`。
- 底部按钮行：`取消`（`flex:0 0 92px`，白底描边）+ `保存授权`（`flex:1`，`#2563eb` 底白字 600）。

### 4.2 交互

1. 打开时：`pendingDirs` 从已保存列表深拷贝，清空输入框与错误，渲染列表，焦点给输入框。
2. 「添加」校验（前端只做基础校验，路径是否存在由后端判定）：
   - 空 → `请输入目录路径。`
   - 不以 `/` 开头 → `请输入以 / 开头的绝对路径。`
   - 含 `..` 段 → `路径不能包含 ..`
   - 与列表重复 → `该目录已在授权列表中。`
   - 通过后：去掉末尾多余 `/`，加入 `pendingDirs`（`removable:true`），清空输入框、清空错误、重渲染、焦点回到输入框。
3. 列表与已保存列表一致时，「保存授权」`disabled`。
4. 保存中：`保存授权` 文案改 `保存中…`，禁用取消 / 添加 / 输入框；期间遮罩点击与 `Esc` 不关闭。
5. 保存成功：关闭弹窗，轻提示 `文件授权已保存`（底部居中胶囊，2.2s 自动消失）。
6. 保存失败：停留弹窗，错误区显示后端返回的 `error` 文案（无则 `保存失败，请稍后重试。`），恢复按钮可用。
7. 取消 / 点遮罩 / `Esc`：直接关闭，丢弃未保存改动；再次打开时恢复为已保存列表。

### 4.3 接口契约（后端待新增，网关侧可加在 `app/gateway/proxy.js`）

请求头统一带 `X-CodeBuddy-User: <uid>`（`stop-user` 同样要求恰好一个），`credentials:'same-origin'`、`cache:'no-store'`，走 `nativeFetch`（沿用 `user-bootstrap.js` 现有约定，避免被页面包装过的 `fetch` 拦截）。

- `GET {prefix}/__fnos/authorizations`
  - `200`: `{ "dirs": [{ "path": "/workspace", "removable": false }, { "path": "/vol1/1000/docs", "removable": true }] }`
  - 默认工作区目录 `removable:false`，其余均为 `true`。
- `PUT {prefix}/__fnos/authorizations`
  - 请求体：`{ "dirs": ["/vol1/1000/docs", "/vol1/1000/notes"] }`（只提交可移除项，默认目录由后端自行保留）
  - `200`: `{ "dirs": [...] }`（保存后的完整列表，用于刷新本地状态）
  - `400`: `{ "error": "…" }`（直接展示 `error`）
  - `403` / `409`：按现有身份失效流程处理（与 `stopOwnInstance` 一致：`stop()` 并抛错）。
- 后端校验责任：必须是绝对路径、无 `..`、存在且为目录、规范化后仍在允许的根目录内（如 fnOS 共享目录 / 用户有权限的目录），拒绝系统目录与其他用户目录。
- 接口尚未就绪时的前端降级：`GET` 失败则展示空列表 + 错误 `暂不支持文件授权`，禁用添加与保存按钮；**不要在前端伪造保存成功**。

---

## 5. 彻底退出确认弹窗

### 5.1 结构（`data-fncb-exit-dialog`，`z-index:2147483645`，与授权弹窗互斥）

- 标题：`彻底退出 WorkBuddy`（17px / 600）
- 说明：`将停止当前用户的后台实例，正在运行的任务会中断；历史会话与工作区文件会保留，下次打开时自动重新启动。`
- 按钮行：`取消`（左，`flex:0 0 92px`，白底描边）+ `彻底退出并停止实例`（右，`flex:1`，`background:#b42318`，白字 600）。
- 错误区（`data-fncb-exit-error`，`role="alert"`）：居中，`color:#b42318`，`min-height:18px`。

### 5.2 交互

1. 打开时重置：清空错误、恢复两个按钮可用、确认按钮文案 `彻底退出并停止实例`，焦点给「取消」。
2. 点「彻底退出并停止实例」：清空错误、两个按钮 `disabled`、确认按钮文案 `正在退出…`；期间遮罩点击与 `Esc` 不关闭。
3. 调用现有 `stopOwnInstance()`（`POST {prefix}/__fnos/stop-user`，`headers: { 'X-CodeBuddy-User': uid }`）。
   - **成功**：关闭确认弹窗 → 隐藏悬浮球（`wrap.hidden = true` 或 `display:none`）→ 展示已停止占位页 → 焦点给「重新打开」。同时保留现有退出动作：`setHostExitTips()`、`closeHostPage()`（与旧停止流程一致）。
   - **请求失败（网络 / 5xx）**：恢复按钮可用与原文案，错误区显示 `退出失败，请稍后重试。`，并恢复此前可能被 `stopOwnInstance` 置位的状态（`instanceStopped = false`、`refillTokens()`，照旧 `stopButton` 失败分支处理）。
   - **403 / 409**：沿用 `stopOwnInstance` 内现有行为（`stop()` 展示登录用户变化提示），不再额外弹窗报错。
4. 已停止占位页（`data-fncb-closed-view`，`z-index:2147483644`）沿用现有文案与结构：
   - 标题 `已停止当前用户的实例`
   - 提示 `下次打开 WorkBuddy 时会重新启动。`
   - 按钮 `重新打开` → `location.reload()`

---

## 6. 需要删除的旧逻辑（`app/gateway/user-bootstrap.js`）

在 `ensureCloseUI()`（约 L338–473）内：

- 删除右侧中部「关闭」竖条 `trigger`（`position:fixed; right:0; top:50%; …`、`data-fncb-close-trigger`）。
- 删除三选一弹窗 `dialog` 及其 `defaultButton`（仅关闭界面）、`stopButton`（停止我的实例并关闭）、`cancelButton`、提示文案 `请选择关闭方式。…`、`data-fncb-close-dialog`。
- 删除 `showClosed('ui')` 分支与其「界面已关闭 / 实例仍在后台运行」文案；`closedMode` 只保留 `'stopped'`。
- 删除 `Escape` 对旧 `dialog` 的处理，改为新弹窗的处理。
- 保留：`closed` 占位页、`reopenButton`、`stopOwnInstance`、`initializeHostUI`、`closeHostPage`。

建议把新界面封装成新的 `ensureMenuUI()`（单例缓存 `menuUI`），替换 `user-bootstrap.js` 末尾对 `ensureCloseUI()` 的调用（约 L760），或直接把 `ensureCloseUI()` 内部重写为上述结构；`data-fncb-*` 标记按第 7 节更新。

---

## 7. 属性、层级与样式速查

### 7.1 `data-fncb-*` 与选择器

| 标记 | 用途 |
| --- | --- |
| `data-fncb-menu-root` | 悬浮球 + 菜单外层容器，也用于重复注入探测 |
| `data-fncb-menu-trigger` | 44px 圆形悬浮球 |
| `data-fncb-menu` | 弹出菜单 |
| `data-fncb-menu-item="auth"` / `"exit"` | 菜单项 |
| `data-fncb-auth-dialog` / `data-fncb-auth-add` / `data-fncb-auth-cancel` / `data-fncb-auth-save` / `data-fncb-auth-error` / `data-fncb-auth-list` | 文件授权弹窗 |
| `data-fncb-exit-dialog` / `data-fncb-exit-cancel` / `data-fncb-exit-confirm` / `data-fncb-exit-error` | 彻底退出确认弹窗 |
| `data-fncb-closed-view` / `data-fncb-closed-reopen` | 已停止占位页 |

### 7.2 z-index

| 层级 | 用途 |
| --- | --- |
| `2147483647` | 致命提示（`stop()` 的 `notice`，不动） |
| `2147483646` | 登录协助弹层（不动） |
| `2147483645` | 文件授权弹窗 / 彻底退出确认弹窗（互斥，共用此层） |
| `2147483644` | 已停止占位页 |
| `2147483643` | 悬浮球 + 菜单 |
| `≤ 2147483642` | 预留其他自定义悬浮 UI |

### 7.3 视觉参数

- 字体：`-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif`；路径用 `ui-monospace,SFMono-Regular,Menlo,Consolas,monospace`。
- 主色 `#2563eb`，危险色 `#b42318`，描边 `#e5e7eb` / `#ddd`，正文 `#111`，说明 `#555`。
- 主按钮 `padding:11px 14px; border-radius:10px; font-size:14px`；取消按钮固定宽 `92px`。
- 所有元素 `box-sizing:border-box`；所有按钮 `type="button"`；头像之外一律不写 `innerHTML`。
- 窄屏/刘海屏：弹窗已有 `padding:16px` 与 `max-height:90vh; overflow:auto`；悬浮球默认位置从 `innerWidth/innerHeight` 计算，贴边 8px，不压系统手势区。

### 7.4 生命周期

- 只创建一份 DOM，`menuUI` 缓存复用；重复注入前先 `document.querySelector('[data-fncb-menu-root]')` 探测。
- 显隐用 `display:none`（菜单用 `hidden` 属性 + `[hidden]{display:none!important}`），不 `remove()` 节点。
- 异步回调（保存授权、退出请求）完成后先判断是否已 `stopped` / 节点是否还在文档中，再操作 UI；`stop()` 时解绑 `resize` / `orientationchange` / `visualViewport.resize` 监听与 `keydown`，或统一用 `AbortController`/`{ signal }`。
- `stop()` 的 `document.body.replaceChildren(notice)` 会把全部注入 UI 一并清掉，无需额外清理路径。

---

## 8. 验收清单

- [ ] 右侧中部「关闭」竖条与三选一弹窗已完全删除，页面不再出现「仅关闭界面」。
- [ ] 悬浮球默认在右侧偏上（约 32% 高度），不遮挡底部输入框工具栏；按住拖动跟手，松手吸附左右边缘。
- [ ] 拖动结束后不会误触发菜单；轻点（位移 < 6px）能开合菜单；点外部与 `Esc` 能收起。
- [ ] 球在左半屏时菜单向右展开，在右半屏时向左展开；贴近上下边缘时菜单不出屏。
- [ ] 窗口缩放、横竖屏切换、键盘弹起后球仍在视口内。
- [ ] 「文件授权」打开时展示列表：默认目录有「默认」标记且不可移除，其他目录可「移除」；添加/校验/重复/非法路径提示文案与 §4.2 一致。
- [ ] 无改动时「保存授权」禁用；保存中按钮禁用且遮罩/Esc 不可关闭；保存成功有轻提示，失败停留弹窗并显示错误。
- [ ] 「彻底退出」确认后按钮文案变「正在退出…」，成功后显示已停止占位页、悬浮球消失，「重新打开」触发刷新；失败恢复按钮并提示错误。
- [ ] 所有弹窗 `role="dialog"`、`aria-modal="true"`，打开后焦点落在输入框 / 取消按钮上；`Esc` 逐层关闭。
- [ ] 移动端（窄屏 + 安全区）与桌面端均验证过拖动、点击与弹窗滚轮/滚动。
