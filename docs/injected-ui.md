# 宿主页面注入式 UI 开发规范

适用于：通过注入脚本在宿主页面 DOM 上叠加自定义悬浮 UI（菜单、悬浮条、弹窗、提示）的通用做法。不绑定任何特定项目、文件或函数名，下文代码均为可直接照搬的通用模板。

---

## 1. 模型与前提

注入脚本在宿主页面里执行，与页面同文档、同源、同 CSS 环境，因此：

- 可以直接用 `document.createElement` 创建 UI，挂到 `document.body` 上，用 `position:fixed` 浮在页面最上层。
- 与宿主页面**共享 DOM、CSS、事件流**：样式会互相污染，事件会互相冒泡，`z-index` 会互相竞争。
- 脚本可能被注入到不同页面，**不能假设宿主结构、类名、是否已有同名全局变量，也不能假设一定会出现某个既有元素**。
- 页面可能随时整页跳转（多页应用会重复注入），因此 UI 初始化必须幂等。
- 文中 `makeElement`、`ensureXxx`、`data-xxx-*` 都是示例命名，按所在项目既有约定替换即可。

---

## 2. 核心原理：元素什么时候才"显示"

```js
function makeElement(tag, cssText) {
  const element = document.createElement(tag);     // 1. 游离节点，不渲染
  if (cssText) element.style.cssText = cssText;    // 2. 整串 CSS 写入内联 style
  return element;                                  // 3. 返回，此时屏幕上什么都没有
}
```

完整链路：

1. `makeElement(tag, css)`：`createElement` 得到游离节点，`style.cssText = "..."` 等价于逐条 `element.style.xxx = ...`，其中无法解析的片段会被浏览器忽略，不会抛错。
2. 设置属性与文案：`setAttribute('type', 'button')`、`setAttribute('data-xxx', '')`、`textContent = '...'`（禁止 `innerHTML` 拼字符串）。
3. 逐层 `appendChild` 组装：`动作行 → 卡片 → 遮罩/容器`，此时仍是游离子树。
4. `document.body.appendChild(root)`：进入 DOM 树才第一次渲染。
5. 隐藏时**不要 remove 节点**，改 `root.style.display = 'none'`；再显示时必须恢复成原来的值（`flex` / `grid`），不能一律写 `block`。

要点：

- 内联样式优先级高于页面普通选择器，但页面 `button { ... !important }` 之类仍能覆盖；需彻底隔离时改用 Shadow DOM（见 §7）。
- 仅 `position:fixed` 不够，**必须挂到 `body` 才会显示**；`appendChild` 到尚未插入文档的父节点也不会显示。
- 可见性只由「是否挂载 + 是否 `display:none` + 是否被更高层遮挡」决定，和节点是否被 JS 变量引用无关。

---

## 3. 最小结构模板

```js
let edgeMenu = null;

function ensureEdgeMenu() {
  if (edgeMenu) return edgeMenu;                    // 单例：已创建就复用
  if (!document.body) return null;                  // 挂载点尚未就绪时不要硬挂
  const root = makeElement('div',
    'position:fixed;left:0;right:0;bottom:0;z-index:2147483642;' +
    'display:flex;justify-content:center;gap:8px;box-sizing:border-box;' +
    'padding:10px 12px calc(10px + env(safe-area-inset-bottom));' +
    'pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif');
  root.setAttribute('data-xxx-edge-menu', '');      // 统一前缀标记，便于识别与清理
  root.style.display = 'none';                      // 默认隐藏，需要时再 show

  const btn = makeElement('button',
    'pointer-events:auto;padding:9px 14px;border:0;border-radius:999px;' +
    'background:rgba(17,24,39,.82);color:#fff;font-size:13px;cursor:pointer');
  btn.type = 'button';
  btn.textContent = '打开工作台';
  ['pointerdown', 'mousedown', 'touchstart'].forEach(t =>
    btn.addEventListener(t, e => e.stopPropagation()));
  btn.addEventListener('click', () => { /* 业务逻辑 */ });

  root.appendChild(btn);
  document.body.appendChild(root);
  edgeMenu = { root, btn, visible: false };
  return edgeMenu;
}

function showEdgeMenu() {
  const m = ensureEdgeMenu();
  if (!m) return;
  m.root.style.display = 'flex';
  m.visible = true;
}

function hideEdgeMenu() {
  if (!edgeMenu) return;
  edgeMenu.root.style.display = 'none';
  edgeMenu.visible = false;
}
```

模板固定包含五件事：**幂等单例、内联样式、`data-*` 标记、事件隔离、`display` 显隐**。新 UI 照此递增，不要另起一套。

---

## 4. z-index 分层约定

`z-index` 是同一根层叠上下文里的全局资源，必须先规划再分配。建议在项目内维护一张固定的层级表，按功能从高到低预留：

| 推荐区间 | 用途 | 说明 |
| --- | --- | --- |
| `2147483647` | 致命提示遮罩 | 最高优先级，仅用于"整页不可用"类提示，**其他 UI 不得占用** |
| `2147483646` | 全屏 modal / 登录协助类弹层 | 全屏遮罩，`display:flex` 居中 |
| `2147483645` | 确认弹窗 | 全屏 modal 遮罩上的卡片 |
| `2147483644` | 占位页 / 已关闭视图 | 全屏占位内容 |
| `2147483643` | 边缘触发条 / 常驻悬浮入口 | 贴边 `fixed` 按钮 |
| `≤ 2147483642` | **自定义悬浮 UI 可用区间** | 新菜单、工具条、气泡、角标用这里 |

规则：

1. 所有注入 UI 共用这一张表；新 UI 落在 `≤ 2147483642`，同脚本内多个自定义层按 1 递增，保证「弹窗 > 遮罩内容 > 触发条」。
2. 弹窗类（带遮罩的 modal）的容器自己设 `z-index` 后会创建层叠上下文，**内部子元素 `z-index` 只需 1/2/3**，不会和外部全局值打架。
3. 不要用超过 `2147483647` 的值（32 位有符号上限，超出会被截断或无效）。
4. `z-index` 只对定位元素（`position` 非 `static`）或 flex/grid 子项生效；游离节点上的层级无意义。
5. 宿主页面自身可能有自己的顶层弹窗，若被盖住或盖不住，先排查是否在同一根层叠上下文（祖先元素带 `transform` / `filter` / `will-change` 会新建上下文；挂到 `body` 直属子节点通常最稳）。
6. 如果宿主页面存在极高 `z-index` 的弹层，优先拉高自己的层级到约定区间上限，而不是突破 `2147483647`；同时避免反向压住致命提示。

---

## 5. 布局模式

所有模式都遵循：**容器负责定位与拦截边界，子元素负责内容与交互**。

### 5.1 贴边按钮（触发条）

```text
position:fixed; right:0; top:50%; transform:translateY(-50%);
border-radius:12px 0 0 12px; padding:14px 9px; writing-mode:vertical-rl;
```

仅一个按钮，直接 `fixed` 定位，不建全屏容器。适合"呼出面板 / 关闭"这类单入口。

### 5.2 四角 / 边缘菜单

外层容器铺满：`position:fixed; inset:0; pointer-events:none;`，子项定位到角落并 `pointer-events:auto`：

```text
left:0; top:0; margin:calc(12px + env(safe-area-inset-top)) 0 0 calc(12px + env(safe-area-inset-left));
```

- 容器 `pointer-events:none` 让空白处点击穿透给宿主页面，**否则页面被整块挡住点不动**。
- 子项必须 `pointer-events:auto` 才能收到点击。
- 移动端 WebView 要留安全区：`env(safe-area-inset-top/right/bottom/left)`；左右边缘避开系统侧滑返回手势热区。

### 5.3 底部工具条

`position:fixed; left:0; right:0; bottom:0; display:flex; justify-content:center; gap:8px;`，同样配 `pointer-events:none` + 子项 `auto`，`padding-bottom` 叠加安全区。别压住宿主页面底部操作栏，必要时加 `padding` 或做成可收起。

### 5.4 全屏弹窗 / 遮罩

```text
position:fixed; inset:0; display:flex; align-items:center; justify-content:center;
padding:16px; box-sizing:border-box; background:rgba(0,0,0,.45); z-index:...
```

卡片：`width:100%; max-width:360px; max-height:90vh; overflow:auto; background:#fff; border-radius:16px; padding:20px; box-sizing:border-box;`  
开关只用 `display: 'flex'` ↔ `'none'`。全屏遮罩会拦截页面全部点击，必须提供关闭/取消路径。

### 5.5 卡片内动作行

`display:flex; gap:10px;` + 主按钮 `flex:1`（占满剩余宽度）+ 次按钮按内容宽度，对应"主操作 + 取消/关闭"。

---

## 6. 事件、手势与可访问性

1. 按钮一律 `type="button"`，避免处于宿主 `<form>` 内时默认提交。
2. 在按钮的 `pointerdown`/`mousedown`/`touchstart` 上 `stopPropagation()`，防止宿主页面挂在这些事件上的拖拽/缩放/长按逻辑被误触发；不要 `preventDefault()` 掉按钮自身的 click/焦点行为。
3. 需要阻止宿主处理时，监听器具体挂在子元素上，不要监听 `document`/`window` 的捕获阶段去抢。
4. 文案用 `textContent`，禁止 `innerHTML` 拼接来自页面/接口的字符串（XSS）。
5. 点击热区不小于约 44×44px，图标 + 文案按钮至少用 padding 撑开；只给 `aria-label` / `title`，不要视觉上只剩无提示图标。
6. 弹窗类用 `role="dialog"`、`aria-modal="true"`，按钮组保持 DOM 顺序与视觉顺序一致。
7. 交互后要让触发条的状态可见（显示 → 隐藏、按钮文案切换），不要留下"点了没反应"的状态。

---

## 7. 样式隔离与页面兼容

| 做法 | 效果 | 何时用 |
| --- | --- | --- |
| 内联 `style.cssText` | 压过页面普通选择器，零构建成本 | 默认方案 |
| `data-*` 前缀属性 / 唯一 class | 便于识别、清理、避免误伤宿主 | 默认方案 |
| Shadow DOM | 页面 CSS 完全进不来，样式彻底隔离 | 宿主有 `!important` 全局重置，或 UI 复杂到需要样式表 |

Shadow DOM 备选写法：

```js
const host = document.createElement('div');
host.setAttribute('data-xxx-overlay', '');
host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483642';
const shadow = host.attachShadow({ mode: 'open' });
const style = document.createElement('style');
style.textContent = '/* 这里的所有选择器与外层隔离 */';
shadow.append(style, /* 真正的 UI 节点 */);
document.body.appendChild(host);
```

注意：Shadow DOM 内节点对外暴露的 `event.target` 会变成 `host`（只有 `composed: true` 的事件才穿透），跨边界定位用 `event.composedPath()[0]`。纯内联方案够用时不必上 Shadow DOM。

其他兼容要求：

- 不依赖宿主页面已有的全局变量、类名、CSS 变量、字体；字体栈固定写 `-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif`。
- 所有盒模型显式 `box-sizing:border-box`（尤其 `width:100%` + `padding` 的场景）。
- 给滚动容器显式设 `max-height` + `overflow:auto`（如 `max-height:90vh`），避免长内容撑破屏幕。
- 不修改宿主页面的 `<html>`/`<body>` 样式，不插入影响页面布局的普通文档流节点。

---

## 8. 生命周期与清理

1. **幂等**：所有 `ensureXxx()` 开头 `if (xxx) return xxx;`，重复调用不重复创建节点。
2. **显隐用 `display`**，不用 `remove()` / `innerHTML = ''`，否则监听器、已加载状态、输入内容全部丢失。
3. **整页退出路径**：若应用存在"致命错误/身份失效"等整页退出处理，通常会用 `body.replaceChildren(...)` 之类把整个 `body` 清空并换成提示；此时 body 上所有注入 UI（包括自定义菜单）一并消失，该路径下无需额外清理，但要接受这些 UI 也会被清掉。
4. **停止守卫**：异步回调（接口返回、定时器、图片/二维码生成）在操作 UI 前先检查是否已停止，防止向已清空的文档写节点；`setTimeout` / `requestAnimationFrame` 记得在停止时 `clearTimeout` / `cancelAnimationFrame`。
5. 缓存对象复用而非每次重建，避免监听器泄漏；每个 UI 只绑定一次监听。
6. 整页跳转后旧节点自然销毁，新页面重新注入脚本会重建；SPA 内部切路由不会触发重新注入，需确保 `body` 上只保留一份（单例 + 初始 `data-*` 存在性检查）。
7. 清理自定义 UI 的钩子放在统一的停止/清理函数里；如果项目已有统一的初始化入口（启动时调用的 `initXxx`），新增 UI 的初始化要接到同一调用链上，否则代码永远不会执行。
8. 脚本注入时 `document.body` 可能尚未就绪：要么等 `DOMContentLoaded` 再挂载，要么在 `ensureXxx` 里判断 `document.body` 不存在时延后重试。
9. 脚本的重复注入保护：在 `root` 上加唯一 `data-*` 标记，初始化前先 `document.querySelector('[data-xxx]')` 探测，避免同一页面挂出两份。

---

## 9. 新增悬浮 UI 检查清单

- [ ] 用 `makeElement` + 内联 `cssText`，没有拼接未经转义的字符串。
- [ ] `ensureXxx` 幂等，第二次调用返回同一对象；重复注入不会出现两份 DOM。
- [ ] `z-index` 在 `≤ 2147483642` 区间，不抢 `2147483647` 致命提示层。
- [ ] 铺满屏幕的容器 `pointer-events:none`，可交互子元素 `pointer-events:auto`。
- [ ] 贴边元素留了 `env(safe-area-inset-*)`，未压住系统手势热区与宿主底部操作栏。
- [ ] 按钮 `type="button"`、文案 `textContent`、关键事件 `stopPropagation`。
- [ ] 隐藏用 `display:none`，恢复时还原为 `flex`/`grid` 而不是 `block`。
- [ ] 节点带 `data-*` 标记，所有异步回调检查停止状态 / 节点是否已移除。
- [ ] 在移动端（窄屏 + 刘海）和桌面端都实际验证过点击、遮挡与显隐。
- [ ] 关闭/停止流程能把它一并清掉（或明确定位为不该清掉的常驻 UI）。
