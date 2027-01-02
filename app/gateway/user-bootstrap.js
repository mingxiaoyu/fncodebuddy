(function () {
  'use strict';
  const script = document.currentScript;
  const prefix = new URL(script.src).pathname.replace(/\/__fnos\/user-bootstrap\.js$/, '');
  const entry = script.dataset.entry;
  const qrAsset = script.dataset.qr || '';
  const isMobile = (() => {
    const nav = window.navigator || {};
    const ua = String(nav.userAgent || '');
    if (nav.userAgentData && nav.userAgentData.mobile) return true;
    if (/Android|iPhone|iPad|iPod|Mobile|HarmonyOS|OpenHarmony/i.test(ua)) return true;
    return nav.maxTouchPoints > 1 && /Macintosh/i.test(ua);
  })();
  const nativeFetch = window.fetch.bind(window);
  const NativeXHR = window.XMLHttpRequest;
  const NativeWS = window.WebSocket;
  const stores = [window.localStorage, window.sessionStorage];
  const connections = new Set();
  const memories = [];
  let uid;
  let stopped = false;
  let checking;
  let loginHelper = null;
  let qrModulePromise = null;
  let helperSequence = 0;
  let loginOpenPending = false;
  let loginOpenTimer = null;
  let instanceStopped = false;
  let menuUI = null;
  let trimModulePromise = null;
  let hostBridge = null;
  let hostBridgePromise = null;
  // Pool of single-use WebSocket tokens. The upstream WebSocket constructor must be
  // called synchronously from the wrapped constructor, so tokens are pre-fetched and
  // popped synchronously; an async refill keeps the pool topped up.
  const tokenPool = [];
  const TOKEN_TARGET = 4;
  let tokenRefilling = false;

  function refillTokens() {
    if (tokenRefilling) return;
    tokenRefilling = true;
    (async () => {
      while (!stopped && tokenPool.length < TOKEN_TARGET) {
        active();
        const response = await nativeFetch(prefix + '/__fnos/ws-token', { cache: 'no-store', credentials: 'same-origin',
          headers: uid ? { 'X-CodeBuddy-User': uid } : {} });
        if (!response.ok) throw new Error('Token unavailable');
        const payload = await response.json();
        if (typeof payload.token !== 'string' || !/^[0-9a-f]{64}$/.test(payload.token)) throw new Error('Invalid token');
        tokenPool.push(payload.token);
      }
    })().catch(() => { tokenPool.length = 0; }).finally(() => { tokenRefilling = false; });
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    if (menuUI && typeof menuUI.cleanup === 'function') {
      const cleanup = menuUI.cleanup;
      menuUI = null;
      try { cleanup(); } catch {}
    }
    for (const close of connections) close();
    connections.clear();
    for (const memory of memories) memory.clear();
    loginHelper = null;
    loginOpenPending = false;
    if (loginOpenTimer) { clearTimeout(loginOpenTimer); loginOpenTimer = null; }
    history.replaceState(null, '', location.pathname);
    const notice = document.createElement('div');
    notice.setAttribute('role', 'alert');
    notice.textContent = '登录用户已变化或身份无法确认，请刷新页面。';
    notice.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#181818;color:white;display:grid;place-items:center;font:18px sans-serif';
    document.body.replaceChildren(notice);
  }
  function active() {
    if (stopped) throw new Error('Identity changed; refresh this page');
    if (instanceStopped) throw new Error('User instance stopped');
  }
  // A 409 always means an identity/session mismatch. A 403 stops the page only when the
  // gateway itself rejected the request (marked with a non-forgeable header); a business
  // 403 from the upstream CodeBuddy instance (e.g. listing an unauthorized directory)
  // is passed through so the page can show a normal error instead of a full teardown.
  function gatewayRejected(response) {
    return response.status === 409
      || (response.status === 403 && response.headers.get('x-fncb-gateway-error') === '1');
  }
  function appURL(input) {
    const url = new URL(input, location.href);
    if (url.origin !== location.origin && url.origin !== location.origin.replace(/^http/, 'ws')) return null;
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) url.pathname = prefix + url.pathname;
    return url.pathname === prefix || url.pathname.startsWith(prefix + '/') ? url : null;
  }
  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).then(() => true, () => false);
    }
    return Promise.resolve(false);
  }
  async function copyWithFallback(text) {
    if (await copyText(text)) return true;
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.cssText = 'position:fixed;left:-9999px;top:0';
      (document.body || document.documentElement).appendChild(area);
      area.select();
      const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
      if (area.remove) area.remove();
      return ok !== false;
    } catch { return false; }
  }
  function makeElement(tag, cssText) {
    const element = document.createElement(tag);
    if (cssText) element.style.cssText = cssText;
    return element;
  }
  function ensureLoginHelper() {
    if (loginHelper) return loginHelper;
    const root = makeElement('div',
      'position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.62);display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif');
    root.setAttribute('data-fncb-login-helper', '');
    const card = makeElement('div',
      'width:100%;max-width:360px;max-height:90vh;overflow:auto;background:#fff;color:#111;border-radius:16px;padding:20px;box-sizing:border-box;text-align:center;box-shadow:0 12px 40px rgba(0,0,0,.35)');
    const title = makeElement('div', 'font-size:17px;font-weight:600;margin-bottom:8px');
    title.textContent = '手机登录协助';
    const hint = makeElement('div', 'font-size:13px;line-height:1.6;color:#555;margin-bottom:14px');
    hint.textContent = '飞牛 App 内无法唤起微信。请用微信扫描二维码，或复制登录链接到系统浏览器打开。';
    const qrBox = makeElement('div', 'width:220px;height:220px;margin:0 auto 12px;display:flex;align-items:center;justify-content:center;background:#f5f5f5;border-radius:10px;overflow:hidden');
    const img = document.createElement('img');
    img.setAttribute('alt', '登录二维码');
    img.style.cssText = 'width:220px;height:220px;display:none;image-rendering:pixelated';
    const placeholder = makeElement('div', 'font-size:13px;color:#777;padding:12px');
    placeholder.textContent = '正在生成二维码…';
    qrBox.appendChild(img);
    qrBox.appendChild(placeholder);
    const urlBox = makeElement('div', 'font-size:12px;line-height:1.5;color:#444;background:#f5f5f5;border-radius:8px;padding:10px;margin-bottom:14px;word-break:break-all;max-height:88px;overflow:auto;text-align:left;user-select:text');
    const actions = makeElement('div', 'display:flex;gap:10px');
    const copy = makeElement('button', 'flex:1;padding:11px 12px;border:0;border-radius:10px;background:#2563eb;color:#fff;font-size:14px;font-weight:500');
    copy.setAttribute('type', 'button');
    copy.textContent = '复制登录链接';
    const close = makeElement('button', 'padding:11px 16px;border:1px solid #ddd;border-radius:10px;background:#fff;color:#333;font-size:14px');
    close.setAttribute('type', 'button');
    close.textContent = '关闭';
    actions.appendChild(copy);
    actions.appendChild(close);
    card.appendChild(title);
    card.appendChild(hint);
    card.appendChild(qrBox);
    card.appendChild(urlBox);
    card.appendChild(actions);
    root.appendChild(card);
    copy.addEventListener('click', () => {
      if (!loginHelper || !loginHelper.authUrl) return;
      copyWithFallback(loginHelper.authUrl).then(ok => {
        if (!loginHelper) return;
        loginHelper.copy.textContent = ok ? '已复制' : '复制失败，请长按链接';
        setTimeout(() => { if (loginHelper) loginHelper.copy.textContent = '复制登录链接'; }, 2000);
      });
    });
    close.addEventListener('click', () => { root.style.display = 'none'; });
    document.body.appendChild(root);
    loginHelper = { root, img, placeholder, urlBox, copy, close, authUrl: '', sequence: 0 };
    return loginHelper;
  }
  function renderLoginQR(helper, authUrl) {
    const sequence = ++helper.sequence;
    helper.img.style.display = 'none';
    helper.placeholder.style.display = '';
    helper.placeholder.textContent = '正在生成二维码…';
    if (!qrAsset) {
      helper.placeholder.textContent = '请复制登录链接到系统浏览器打开';
      return;
    }
    if (!qrModulePromise) {
      const qrURL = new URL(qrAsset, location.href);
      if (qrURL.origin === location.origin && qrURL.pathname.startsWith('/assets/')) {
        qrURL.pathname = prefix + qrURL.pathname;
      }
      qrModulePromise = import(qrURL.href).catch(error => { qrModulePromise = null; throw error; });
    }
    qrModulePromise.then(module => {
      if (!loginHelper || loginHelper !== helper || helper.sequence !== sequence) return;
      const qr = module.default || module;
      return Promise.resolve(qr.toDataURL(authUrl, { width: 220, margin: 1, errorCorrectionLevel: 'M' })).then(dataUrl => {
        if (!loginHelper || loginHelper !== helper || helper.sequence !== sequence) return;
        if (typeof dataUrl !== 'string' || !dataUrl) throw new Error('Empty QR code');
        helper.img.src = dataUrl;
        helper.img.style.display = 'block';
        helper.placeholder.style.display = 'none';
      });
    }).catch(() => {
      if (loginHelper === helper && helper.sequence === sequence) {
        helper.placeholder.textContent = '二维码生成失败，请复制链接用系统浏览器打开';
      }
    });
  }
  function showLoginHelper(authUrl) {
    if (!isMobile || stopped) return;
    const helper = ensureLoginHelper();
    helper.authUrl = authUrl;
    helper.urlBox.textContent = authUrl;
    helper.copy.textContent = '复制登录链接';
    helper.root.style.display = 'flex';
    renderLoginQR(helper, authUrl);
  }
  function hideLoginHelper() {
    if (loginHelper) loginHelper.root.style.display = 'none';
  }
  function stopOwnInstance() {
    instanceStopped = true;
    tokenPool.length = 0;
    for (const close of connections) close();
    connections.clear();
    return nativeFetch(prefix + '/__fnos/stop-user', {
      method: 'POST',
      headers: { 'X-CodeBuddy-User': uid },
      cache: 'no-store',
      credentials: 'same-origin',
    }).then(response => {
      if (response.status === 403 || response.status === 409) { stop(); throw new Error('Identity rejected'); }
      if (!response.ok) throw new Error('Stop failed');
      return response.json().catch(() => ({}));
    });
  }
  // Minimal @trimjs/web-app host bridge (penpal handshake used by fnOS micro apps).
  // It only exposes host page methods such as setExitPageTips and close.
  function connectHost() {
    if (hostBridgePromise) return hostBridgePromise;
    hostBridgePromise = new Promise(resolve => {
      const parent = window.parent;
      if (!parent || parent === window || typeof parent.postMessage !== 'function'
          || typeof window.addEventListener !== 'function') {
        resolve(null);
        return;
      }
      const pending = new Map();
      let connected = false;
      let sequence = 0;
      let replyOrigin = '*';
      let timer = null;
      const bridge = {
        methods: new Set(),
        childMethods: new Set(['$emit', 'onQueryResult', 'onOsNotify']),
        call(method, ...args) {
          if (!bridge.methods.has(method)) return Promise.reject(new Error('Host method unavailable'));
          return new Promise((ok, fail) => {
            const id = `fncb-${++sequence}`;
            const timeout = setTimeout(() => {
              pending.delete(id);
              fail(new Error('Host call timed out'));
            }, 5000);
            pending.set(id, { ok, fail, timeout });
            try {
              parent.postMessage({ penpal: 'call', id, methodName: method, args }, replyOrigin);
            } catch (error) {
              clearTimeout(timeout);
              pending.delete(id);
              fail(error);
            }
          });
        },
      };
      const onMessage = event => {
        if (event.source !== parent) return;
        const data = event.data;
        if (!data || typeof data !== 'object') return;
        if (!connected) {
          if (data.penpal !== 'synAck') return;
          connected = true;
          if (timer) { clearTimeout(timer); timer = null; }
          replyOrigin = event.origin === 'null' ? '*' : event.origin;
          if (Array.isArray(data.methodNames)) {
            for (const name of data.methodNames) if (typeof name === 'string') bridge.methods.add(name);
          }
          try {
            parent.postMessage({ penpal: 'ack', methodNames: [...bridge.childMethods], config: { postmateVersion: '0.1.6' } }, replyOrigin);
          } catch {
            hostBridgePromise = null;
            window.removeEventListener('message', onMessage);
            resolve(null);
            return;
          }
          hostBridge = bridge;
          if (!stopped) {
            if (bridge.methods.has('setTitle')) {
              bridge.call('setTitle', 'WorkBuddy Code CLI').catch(() => {});
            }
          }
          resolve(bridge);
          return;
        }
        if (data.penpal === 'call' && data.id !== undefined) {
          const supported = typeof data.methodName === 'string' && bridge.childMethods.has(data.methodName);
          try {
            parent.postMessage({
              penpal: 'reply', id: data.id,
              resolution: supported ? 'fulfilled' : 'rejected',
              returnValue: supported ? null : { name: 'Error', message: 'Host method unavailable' },
              ...(supported ? {} : { returnValueIsError: true }),
            }, replyOrigin);
          } catch {}
          return;
        }
        if (data.penpal !== 'reply' || !pending.has(data.id)) return;
        const entry = pending.get(data.id);
        pending.delete(data.id);
        clearTimeout(entry.timeout);
        if (data.resolution === 'fulfilled') entry.ok(data.returnValue);
        else entry.fail(new Error(data.returnValue && data.returnValue.message || 'Host call failed'));
      };
      window.addEventListener('message', onMessage);
      timer = setTimeout(() => {
        if (connected) return;
        timer = null;
        window.removeEventListener('message', onMessage);
        hostBridgePromise = null;
        resolve(null);
      }, 1500);
      try {
        parent.postMessage({ penpal: 'syn' }, '*');
      } catch {
        clearTimeout(timer);
        timer = null;
        window.removeEventListener('message', onMessage);
        hostBridgePromise = null;
        resolve(null);
      }
    });
    return hostBridgePromise;
  }
  function setHostExitTips(params) {
    if (!hostBridge || !hostBridge.methods.has('setExitPageTips')) return;
    const pending = params === undefined
      ? hostBridge.call('setExitPageTips')
      : hostBridge.call('setExitPageTips', params);
    pending.catch(() => {});
  }
  function closeHostPage() {
    if (!hostBridge || !hostBridge.methods.has('close')) return;
    hostBridge.call('close').catch(() => {});
  }
  function initializeHostUI() {
    connectHost().catch(() => {});
  }
  function loadTrimModule() {
    if (!trimModulePromise) {
      const trimURL = new URL(prefix + '/__fnos/trim-web-app.js', location.href);
      trimModulePromise = import(trimURL.href).catch(error => {
        trimModulePromise = null;
        throw error;
      });
    }
    return trimModulePromise;
  }
  function ensureMenuUI() {
    if (menuUI) return menuUI;
    if (typeof document.querySelector === 'function' && document.querySelector('[data-fncb-menu-root]')) return null;
    if (!document.body) return null;

    const FONT = '-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif';
    const MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
    const MARGIN = 8;
    const DRAG_THRESHOLD = 6;
    const bound = [];
    const bind = (target, type, fn, options) => {
      if (!target || typeof target.addEventListener !== 'function') return;
      target.addEventListener(type, fn, options);
      bound.push([target, type, fn, options]);
    };
    const isMounted = node => {
      for (let current = node; current; current = current.parentNode) {
        if (current === document.body) return true;
      }
      return false;
    };
    const containsNode = (parent, node) => {
      for (let current = node; current; current = current.parentNode) {
        if (current === parent) return true;
      }
      return false;
    };
    const setDisabled = (button, disabled) => {
      button.disabled = Boolean(disabled);
      button.style.opacity = disabled ? '0.6' : '1';
    };
    const hoverBackground = (element, color) => {
      bind(element, 'pointerenter', () => { element.style.background = color; });
      bind(element, 'pointerleave', () => { element.style.background = 'transparent'; });
      bind(element, 'focus', () => { element.style.background = color; });
      bind(element, 'blur', () => { element.style.background = 'transparent'; });
    };
    const makeLabel = (text, cssText) => {
      const span = makeElement('span', cssText || '');
      span.textContent = text;
      return span;
    };
    const makeIcon = d => {
      let svg;
      if (typeof document.createElementNS === 'function') {
        const NS = 'http://www.w3.org/2000/svg';
        svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('viewBox', '0 0 16 16');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '1.6');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.style.cssText = 'width:15px;height:15px;display:block;flex:none';
        const path = document.createElementNS(NS, 'path');
        path.setAttribute('d', d);
        svg.appendChild(path);
      } else {
        svg = makeElement('span', 'width:15px;height:15px;display:block;flex:none');
      }
      return svg;
    };
    const normalizeDir = value => {
      const trimmed = String(value || '').trim();
      return trimmed.replace(/\/+$/, '') || '/';
    };
    const cloneDirs = dirs => dirs.map(dir => ({ path: dir.path, removable: Boolean(dir.removable) }));
    const viewport = () => ({
      w: Number(window.innerWidth) || 0,
      h: Number(window.innerHeight) || 0,
    });

    // ===== 悬浮球与菜单 =====
    const wrap = makeElement('div',
      `position:fixed;left:0;top:0;width:44px;height:44px;z-index:2147483643;box-sizing:border-box;font-family:${FONT};touch-action:none;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent`);
    wrap.setAttribute('data-fncb-menu-root', '');
    wrap.setAttribute('data-side', 'right');

    const fab = makeElement('button',
      'width:44px;height:44px;padding:0;border:0;border-radius:50%;background:#2563eb;color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.28);box-sizing:border-box;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent');
    fab.setAttribute('type', 'button');
    fab.setAttribute('data-fncb-menu-trigger', '');
    fab.setAttribute('aria-haspopup', 'menu');
    fab.setAttribute('aria-expanded', 'false');
    fab.setAttribute('aria-label', '打开 WorkBuddy 菜单');
    fab.setAttribute('title', 'WorkBuddy 菜单');
    const bars = makeElement('span', 'display:flex;flex-direction:column;gap:4px;width:18px;pointer-events:none');
    for (let i = 0; i < 3; i++) bars.appendChild(makeElement('span', 'display:block;width:18px;height:2px;border-radius:1px;background:#fff'));
    fab.appendChild(bars);

    const menu = makeElement('div',
      'position:absolute;top:50%;transform:translateY(-50%);min-width:116px;padding:6px;background:#fff;border:1px solid #e5e7eb;border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.18);display:none;flex-direction:column;gap:6px;box-sizing:border-box');
    menu.setAttribute('data-fncb-menu', '');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'WorkBuddy 菜单');
    menu.hidden = true;
    const menuItemStyle = 'display:flex;align-items:center;gap:8px;padding:10px 12px;border:0;border-radius:8px;background:transparent;font-size:13px;font-weight:500;white-space:nowrap;cursor:pointer;text-align:left;box-sizing:border-box;width:100%;font-family:inherit';
    const authItem = makeElement('button', `${menuItemStyle};color:#1d4ed8`);
    authItem.setAttribute('type', 'button');
    authItem.setAttribute('role', 'menuitem');
    authItem.setAttribute('data-fncb-menu-item', 'auth');
    authItem.appendChild(makeIcon('M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v6a1 1 0 0 1-1 1H3.5A1.5 1.5 0 0 1 2 11.5z'));
    authItem.appendChild(makeLabel('文件授权'));
    hoverBackground(authItem, '#eff6ff');
    const exitItem = makeElement('button', `${menuItemStyle};color:#b42318`);
    exitItem.setAttribute('type', 'button');
    exitItem.setAttribute('role', 'menuitem');
    exitItem.setAttribute('data-fncb-menu-item', 'exit');
    exitItem.appendChild(makeIcon('M6 2.5H3.5A1 1 0 0 0 2.5 3.5v9a1 1 0 0 0 1 1H6M10.5 11l3-3-3-3M13.5 8H6'));
    exitItem.appendChild(makeLabel('彻底退出'));
    hoverBackground(exitItem, '#fef3f2');
    menu.appendChild(authItem);
    menu.appendChild(exitItem);
    wrap.appendChild(fab);
    wrap.appendChild(menu);

    // ===== 文件授权弹窗 =====
    const authOverlay = makeElement('div',
      `position:fixed;inset:0;z-index:2147483645;display:none;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.45);box-sizing:border-box;font-family:${FONT}`);
    authOverlay.setAttribute('data-fncb-auth-dialog', '');
    authOverlay.setAttribute('role', 'dialog');
    authOverlay.setAttribute('aria-modal', 'true');
    authOverlay.setAttribute('aria-label', '文件授权');
    authOverlay.setAttribute('aria-hidden', 'true');
    const authCard = makeElement('div',
      'width:100%;max-width:400px;max-height:90vh;overflow:auto;padding:20px;background:#fff;border-radius:16px;box-shadow:0 12px 40px rgba(0,0,0,.35);box-sizing:border-box;color:#111');
    const authTitle = makeElement('div', 'font-size:17px;font-weight:600;line-height:1.4;margin-bottom:6px');
    authTitle.textContent = '文件授权';
    const authHint = makeElement('div', 'font-size:13px;line-height:1.6;color:#555;margin-bottom:12px');
    authHint.textContent = '允许 WorkBuddy 访问以下目录中的文件。移除目录只收回访问权限，不会删除文件。';
    const authList = makeElement('div', 'display:flex;flex-direction:column;gap:8px;max-height:176px;overflow:auto;margin-bottom:12px');
    authList.setAttribute('data-fncb-auth-list', '');
    const authAddRow = makeElement('div', 'display:flex;gap:8px;margin-bottom:6px');
    const authInput = makeElement('input',
      'flex:1;min-width:0;padding:10px 12px;border:1px solid #ddd;border-radius:10px;font-family:inherit;font-size:13px;color:#111;box-sizing:border-box;outline:none');
    authInput.setAttribute('type', 'text');
    authInput.setAttribute('inputmode', 'url');
    authInput.setAttribute('autocomplete', 'off');
    authInput.setAttribute('spellcheck', 'false');
    authInput.setAttribute('placeholder', '输入目录绝对路径，例如 /vol1/1000/docs');
    authInput.setAttribute('aria-label', '目录路径');
    const authAdd = makeElement('button',
      'flex:none;padding:10px 14px;border:1px solid #ddd;border-radius:10px;background:#fff;color:#333;font-family:inherit;font-size:13px;cursor:pointer;box-sizing:border-box');
    authAdd.setAttribute('type', 'button');
    authAdd.setAttribute('data-fncb-auth-add', '');
    authAdd.textContent = '添加';
    authAddRow.appendChild(authInput);
    authAddRow.appendChild(authAdd);
    const authError = makeElement('div', 'min-height:18px;margin:6px 0 10px;color:#b42318;font-size:12px;line-height:1.4;word-break:break-word');
    authError.setAttribute('data-fncb-auth-error', '');
    authError.setAttribute('role', 'alert');
    const authActions = makeElement('div', 'display:flex;gap:10px');
    const authCancel = makeElement('button',
      'flex:0 0 92px;padding:11px 14px;border:1px solid #ddd;border-radius:10px;background:#fff;color:#333;font-family:inherit;font-size:14px;cursor:pointer;box-sizing:border-box');
    authCancel.setAttribute('type', 'button');
    authCancel.setAttribute('data-fncb-auth-cancel', '');
    authCancel.textContent = '取消';
    const authSave = makeElement('button',
      'flex:1;padding:11px 14px;border:0;border-radius:10px;background:#2563eb;color:#fff;font-family:inherit;font-size:14px;font-weight:600;cursor:pointer;box-sizing:border-box');
    authSave.setAttribute('type', 'button');
    authSave.setAttribute('data-fncb-auth-save', '');
    authSave.textContent = '保存授权';
    authActions.appendChild(authCancel);
    authActions.appendChild(authSave);
    authCard.appendChild(authTitle);
    authCard.appendChild(authHint);
    authCard.appendChild(authList);
    authCard.appendChild(authAddRow);
    authCard.appendChild(authError);
    authCard.appendChild(authActions);
    authOverlay.appendChild(authCard);

    // ===== 彻底退出确认弹窗 =====
    const exitOverlay = makeElement('div',
      `position:fixed;inset:0;z-index:2147483645;display:none;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.45);box-sizing:border-box;font-family:${FONT}`);
    exitOverlay.setAttribute('data-fncb-exit-dialog', '');
    exitOverlay.setAttribute('role', 'dialog');
    exitOverlay.setAttribute('aria-modal', 'true');
    exitOverlay.setAttribute('aria-label', '彻底退出 WorkBuddy');
    exitOverlay.setAttribute('aria-hidden', 'true');
    const exitCard = makeElement('div',
      'width:100%;max-width:360px;max-height:90vh;overflow:auto;padding:20px;background:#fff;border-radius:16px;box-shadow:0 12px 40px rgba(0,0,0,.35);box-sizing:border-box;color:#111');
    const exitTitle = makeElement('div', 'font-size:17px;font-weight:600;line-height:1.4;margin-bottom:6px');
    exitTitle.textContent = '彻底退出 WorkBuddy';
    const exitHint = makeElement('div', 'font-size:13px;line-height:1.6;color:#555;margin-bottom:16px');
    exitHint.textContent = '将停止当前用户的后台实例，正在运行的任务会中断；历史会话与工作区文件会保留，下次打开时自动重新启动。';
    const exitActions = makeElement('div', 'display:flex;gap:10px');
    const exitCancel = makeElement('button',
      'flex:0 0 92px;padding:11px 14px;border:1px solid #ddd;border-radius:10px;background:#fff;color:#333;font-family:inherit;font-size:14px;cursor:pointer;box-sizing:border-box');
    exitCancel.setAttribute('type', 'button');
    exitCancel.setAttribute('data-fncb-exit-cancel', '');
    exitCancel.textContent = '取消';
    const exitConfirm = makeElement('button',
      'flex:1;padding:11px 14px;border:0;border-radius:10px;background:#b42318;color:#fff;font-family:inherit;font-size:14px;font-weight:600;cursor:pointer;box-sizing:border-box');
    exitConfirm.setAttribute('type', 'button');
    exitConfirm.setAttribute('data-fncb-exit-confirm', '');
    exitConfirm.textContent = '彻底退出并停止实例';
    exitActions.appendChild(exitCancel);
    exitActions.appendChild(exitConfirm);
    const exitError = makeElement('div', 'min-height:18px;margin-top:10px;color:#b42318;font-size:12px;line-height:1.4;text-align:center');
    exitError.setAttribute('data-fncb-exit-error', '');
    exitError.setAttribute('role', 'alert');
    exitCard.appendChild(exitTitle);
    exitCard.appendChild(exitHint);
    exitCard.appendChild(exitActions);
    exitCard.appendChild(exitError);
    exitOverlay.appendChild(exitCard);

    // ===== 已停止占位页 =====
    const closedView = makeElement('div',
      `position:fixed;inset:0;z-index:2147483644;background:#f5f5f5;color:#111;display:none;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;font-family:${FONT}`);
    closedView.setAttribute('data-fncb-closed-view', '');
    closedView.setAttribute('aria-hidden', 'true');
    closedView.style.display = 'none';
    const closedCard = makeElement('div',
      'width:100%;max-width:360px;background:#fff;border-radius:16px;padding:24px 20px;box-sizing:border-box;text-align:center;box-shadow:0 12px 40px rgba(0,0,0,.14)');
    const closedTitle = makeElement('div', 'font-size:18px;font-weight:600;margin-bottom:8px');
    closedTitle.textContent = '已停止当前用户的实例';
    const closedHint = makeElement('div', 'font-size:13px;line-height:1.6;color:#555;margin-bottom:16px');
    closedHint.textContent = '下次打开 WorkBuddy 时会重新启动。';
    const reopenButton = makeElement('button',
      'padding:11px 18px;border:0;border-radius:10px;background:#2563eb;color:#fff;font-size:14px;font-weight:500;cursor:pointer');
    reopenButton.setAttribute('type', 'button');
    reopenButton.setAttribute('data-fncb-closed-reopen', '');
    reopenButton.textContent = '重新打开';
    closedCard.appendChild(closedTitle);
    closedCard.appendChild(closedHint);
    closedCard.appendChild(reopenButton);
    closedView.appendChild(closedCard);

    // ===== 轻提示 =====
    const toast = makeElement('div',
      'position:fixed;left:50%;bottom:calc(24px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:2147483645;max-width:calc(100vw - 32px);padding:9px 16px;border-radius:999px;background:rgba(17,24,39,.92);color:#fff;font-size:13px;line-height:1.4;box-shadow:0 6px 20px rgba(0,0,0,.25);display:none;pointer-events:none;box-sizing:border-box;text-align:center');
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');

    // ===== 状态与逻辑 =====
    let px = 0, py = 0, menuOpen = false;
    let dragging = false, moved = false, pid = null, sx = 0, sy = 0, bx = 0, by = 0;
    let authOpen = false, authBusy = null, authUnsupported = false, authSeq = 0;
    let savedDirs = [], pendingDirs = [];
    let pendingAuthAbort = null;
    let exitOpen = false;
    let toastTimer = null;

    const clampPos = (x, y) => {
      const v = viewport();
      const w = wrap.offsetWidth || 44;
      const h = wrap.offsetHeight || 44;
      return [
        Math.min(Math.max(x, MARGIN), Math.max(MARGIN, v.w - w - MARGIN)),
        Math.min(Math.max(y, MARGIN), Math.max(MARGIN, v.h - h - MARGIN)),
      ];
    };
    const positionMenu = () => {
      if (!menuOpen) return;
      const v = viewport();
      const wrapH = wrap.offsetHeight || 44;
      const side = wrap.getAttribute('data-side') === 'left' ? 'left' : 'right';
      if (side === 'right') { menu.style.right = 'calc(100% + 8px)'; menu.style.left = 'auto'; }
      else { menu.style.left = 'calc(100% + 8px)'; menu.style.right = 'auto'; }
      menu.className = '';
      menu.style.top = '50%';
      menu.style.bottom = 'auto';
      menu.style.transform = 'translateY(-50%)';
      const menuH = menu.offsetHeight || 0;
      const centerY = py + wrapH / 2;
      if (centerY - menuH / 2 < 12) {
        menu.className = 'top';
        menu.style.top = '0';
        menu.style.bottom = 'auto';
        menu.style.transform = 'none';
      } else if (centerY + menuH / 2 > v.h - 12) {
        menu.className = 'bottom';
        menu.style.top = 'auto';
        menu.style.bottom = '0';
        menu.style.transform = 'none';
      }
    };
    const place = (x, y) => {
      const [nx, ny] = clampPos(x, y);
      px = nx; py = ny;
      wrap.style.transform = `translate3d(${px}px,${py}px,0)`;
      const v = viewport();
      wrap.setAttribute('data-side', px + (wrap.offsetWidth || 44) / 2 < v.w / 2 ? 'left' : 'right');
      if (menuOpen) positionMenu();
    };
    const setMenu = open => {
      menuOpen = Boolean(open);
      menu.hidden = !menuOpen;
      menu.style.display = menuOpen ? 'flex' : 'none';
      fab.setAttribute('aria-expanded', menuOpen ? 'true' : 'false');
      if (menuOpen) positionMenu();
    };

    // ===== 授权接口与列表 =====
    const requestAuth = async (method, body) => {
      const headers = { 'X-CodeBuddy-User': uid };
      const options = { method, headers, cache: 'no-store', credentials: 'same-origin' };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(body);
      }
      const response = await nativeFetch(prefix + '/__fnos/authorizations', options);
      if (response.status === 403 || response.status === 409) { stop(); throw new Error('Identity rejected'); }
      let payload = null;
      try { payload = await response.json(); } catch {}
      if (!response.ok) {
        const message = payload && typeof payload.error === 'string' && payload.error
          ? payload.error
          : (method === 'GET' ? '暂不支持文件授权' : '保存失败，请稍后重试。');
        throw new Error(message);
      }
      if (!payload || !Array.isArray(payload.dirs)) {
        throw new Error(method === 'GET' ? '暂不支持文件授权' : '保存失败，请稍后重试。');
      }
      const dirs = [];
      for (const item of payload.dirs) {
        if (!item || typeof item.path !== 'string' || !item.path.startsWith('/')) continue;
        dirs.push({ path: item.path, removable: item.removable === true });
      }
      return dirs;
    };
    const dirsKey = dirs => dirs.map(dir => `${dir.removable ? '1' : '0'}:${dir.path}`).join('\n');
    const isAuthDirty = () => dirsKey(pendingDirs) !== dirsKey(savedDirs);
    const updateAuthControls = () => {
      const busy = Boolean(authBusy);
      const blocking = authBusy === 'saving' || authBusy === 'adding';
      authInput.disabled = blocking;
      authInput.style.opacity = blocking ? '0.6' : '1';
      setDisabled(authAdd, busy || authUnsupported);
      setDisabled(authCancel, blocking);
      setDisabled(authSave, busy || authUnsupported || !isAuthDirty());
      authAdd.textContent = authBusy === 'adding' ? '授权中…' : '添加';
      authSave.textContent = authBusy === 'saving' ? '保存中…' : '保存授权';
    };
    const renderAuthList = () => {
      const rows = [];
      pendingDirs.forEach((dir, index) => {
        const row = makeElement('div',
          'display:flex;align-items:center;gap:8px;padding:9px 10px;border:1px solid #e5e7eb;border-radius:10px;background:#fafafa;box-sizing:border-box');
        const pathLabel = makeElement('span',
          `flex:1;min-width:0;font-size:12px;color:#111;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:${MONO}`);
        pathLabel.textContent = dir.path;
        pathLabel.setAttribute('title', dir.path);
        row.appendChild(pathLabel);
        if (dir.removable) {
          const remove = makeElement('button',
            'flex:none;border:0;background:transparent;padding:2px 4px;color:#b42318;font-family:inherit;font-size:12px;cursor:pointer');
          remove.setAttribute('type', 'button');
          remove.setAttribute('data-fncb-auth-remove', '');
          remove.textContent = '移除';
          remove.addEventListener('click', () => {
            if (authBusy) return;
            pendingDirs.splice(index, 1);
            authError.textContent = '';
            renderAuthList();
          });
          row.appendChild(remove);
        } else {
          const badge = makeElement('span',
            'flex:none;padding:2px 8px;border-radius:999px;background:#eef2ff;color:#3730a3;font-size:11px;font-weight:500');
          badge.textContent = '默认';
          row.appendChild(badge);
        }
        rows.push(row);
      });
      if (typeof authList.replaceChildren === 'function') authList.replaceChildren(...rows);
      else authList.children = rows;
      updateAuthControls();
    };
    const applyLatest = (latest, addedPath) => {
      const removed = new Set();
      for (const dir of savedDirs) {
        if (!dir.removable) continue;
        const key = normalizeDir(dir.path);
        if (!pendingDirs.some(item => normalizeDir(item.path) === key)) removed.add(key);
      }
      const next = cloneDirs(latest);
      if (addedPath) {
        const key = normalizeDir(addedPath);
        if (!next.some(dir => normalizeDir(dir.path) === key)) throw new Error('目录授权尚未生效，请稍后重试。');
      }
      savedDirs = next;
      pendingDirs = next.filter(dir => !removed.has(normalizeDir(dir.path)));
      renderAuthList();
    };
    const closeAuthDialog = () => {
      if (!authOpen) return;
      if (authBusy === 'saving' || authBusy === 'adding') return;
      authOpen = false;
      authSeq++;
      authBusy = null;
      authUnsupported = false;
      authOverlay.style.display = 'none';
      authOverlay.setAttribute('aria-hidden', 'true');
      authInput.value = '';
      authError.textContent = '';
      fab.focus();
    };
    const openAuthDialog = () => {
      setMenu(false);
      if (exitOpen) closeExitDialog();
      authOpen = true;
      authSeq++;
      authBusy = 'loading';
      authUnsupported = false;
      pendingDirs = cloneDirs(savedDirs);
      authInput.value = '';
      authError.textContent = '';
      authOverlay.setAttribute('aria-hidden', 'false');
      authOverlay.style.display = 'flex';
      updateAuthControls();
      renderAuthList();
      authInput.focus();
      const seq = authSeq;
      requestAuth('GET').then(dirs => {
        if (stopped || !authOpen || !isMounted(authOverlay) || seq !== authSeq) return;
        savedDirs = cloneDirs(dirs);
        pendingDirs = cloneDirs(dirs);
        authBusy = null;
        authUnsupported = false;
        authError.textContent = '';
        updateAuthControls();
        renderAuthList();
        authInput.focus();
      }).catch(error => {
        if (error && error.message === 'Identity rejected') return;
        if (stopped || !authOpen || !isMounted(authOverlay) || seq !== authSeq) return;
        savedDirs = [];
        pendingDirs = [];
        authBusy = null;
        authUnsupported = true;
        authError.textContent = '暂不支持文件授权';
        updateAuthControls();
        renderAuthList();
      });
    };
    const createAuthState = () => {
      const bytes = new Uint8Array(16);
      if (window.crypto && typeof window.crypto.getRandomValues === 'function') window.crypto.getRandomValues(bytes);
      else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
      return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    };
    const openStandaloneAuth = (sdk, dirPath) => new Promise((resolve, reject) => {
      const state = createAuthState();
      let done = false;
      let popup = null;
      let timer = null;
      let verifyTimer = null;
      let closeSeen = false;
      let channel = null;
      const finish = (ok, value) => {
        if (done) return;
        done = true;
        if (timer) { clearInterval(timer); timer = null; }
        if (verifyTimer) { clearTimeout(verifyTimer); verifyTimer = null; }
        window.removeEventListener('message', onMessage);
        window.removeEventListener('focus', onFocus);
        try { if (channel) channel.close(); } catch {}
        if (pendingAuthAbort === abort) pendingAuthAbort = null;
        if (ok) resolve(value); else reject(value);
      };
      const abort = () => finish(false, Object.assign(new Error('stopped'), { silent: true }));
      pendingAuthAbort = abort;
      const handleResult = result => {
        if (done || !result || typeof result !== 'object' || result.type !== 'fncb-auth-callback') return;
        if (result.state !== state) return;
        if (result.method && result.method !== 'authorizeUserFile') return;
        if (result.appName && result.appName !== 'codebuddy') return;
        if (result.status === 'success') finish(true, null);
        else if (result.status === 'cancel' || result.error === 'access_denied') finish(false, Object.assign(new Error('未完成系统授权。'), { cancel: true }));
        else finish(false, new Error('系统授权失败，请稍后重试。'));
      };
      const onMessage = event => {
        if (event.origin && event.origin !== location.origin) return;
        handleResult(event.data);
      };
      const onFocus = () => {
        if (done) return;
        if (!popup || popup.closed) {
          closeSeen = true;
          if (!verifyTimer) verifyTimer = setTimeout(() => { verifyTimer = null; verify(); }, 150);
        }
      };
      const verify = () => {
        if (done) return;
        requestAuth('GET').then(dirs => {
          if (done) return;
          const key = normalizeDir(dirPath);
          if (dirs.some(dir => normalizeDir(dir.path) === key)) finish(true, dirs);
          else finish(false, Object.assign(new Error('未完成系统授权。'), { cancel: true }));
        }).catch(error => {
          if (done) return;
          if (error && error.message === 'Identity rejected') { finish(false, error); return; }
          finish(false, new Error('授权结果确认失败，请稍后重试。'));
        });
      };
      window.addEventListener('message', onMessage);
      window.addEventListener('focus', onFocus);
      try {
        if (typeof BroadcastChannel === 'function') {
          channel = new BroadcastChannel('fncb-auth');
          channel.onmessage = event => handleResult(event && event.data);
        }
      } catch { channel = null; }
      (async () => {
        const redirectUri = prefix + '/__fnos/auth-callback.html';
        const url = await sdk.buildAppAuthUrl('authorizeUserFile', {
          appName: 'codebuddy', path: dirPath, redirectUri, state,
        });
        if (done) return;
        if (stopped || !authOpen || !isMounted(authOverlay)) {
          finish(false, Object.assign(new Error('stopped'), { silent: true }));
          return;
        }
        popup = window.open(url, '_blank', 'width=750,height=630');
        if (!popup) {
          finish(false, new Error('浏览器阻止了授权弹窗，请允许弹窗后重试。'));
          return;
        }
        timer = setInterval(() => {
          if (done) return;
          if (popup && popup.closed && !closeSeen) {
            closeSeen = true;
            if (!verifyTimer) verifyTimer = setTimeout(() => { verifyTimer = null; verify(); }, 250);
          }
        }, 400);
      })().catch(error => {
        if (done) return;
        finish(false, error instanceof Error ? error : new Error('无法打开系统授权页面。'));
      });
    });
    const addDir = async () => {
      if (authBusy || authUnsupported) return;
      authError.textContent = '';
      const raw = String(authInput.value || '').trim();
      if (!raw) {
        authError.textContent = '请输入目录路径。';
        authInput.focus();
        return;
      }
      if (raw.charAt(0) !== '/') {
        authError.textContent = '请输入以 / 开头的绝对路径。';
        authInput.focus();
        return;
      }
      if (raw.split('/').includes('..')) {
        authError.textContent = '路径不能包含 ..';
        authInput.focus();
        return;
      }
      if (/[\0\r\n]/.test(raw)) {
        authError.textContent = '目录路径无效。';
        authInput.focus();
        return;
      }
      const dirPath = normalizeDir(raw);
      if (pendingDirs.some(dir => normalizeDir(dir.path) === dirPath)) {
        authError.textContent = '该目录已在授权列表中。';
        authInput.focus();
        return;
      }
      authBusy = 'adding';
      updateAuthControls();
      renderAuthList();
      try {
        let module;
        try { module = await loadTrimModule(); }
        catch { throw new Error('暂不支持文件授权'); }
        if (stopped || !authOpen || !isMounted(authOverlay)) return;
        const TrimApp = module && (module.TrimApp || module.default);
        if (typeof TrimApp !== 'function') throw new Error('暂不支持文件授权');
        const sdk = new TrimApp({ appName: 'codebuddy' });
        if (sdk && typeof sdk.ready === 'function') await sdk.ready();
        if (stopped || !authOpen || !isMounted(authOverlay)) return;
        let latest = null;
        if (sdk && sdk.isWeb && sdk.isStandaloneWeb) {
          latest = await openStandaloneAuth(sdk, dirPath);
        } else {
          const response = await sdk.authorizeUserFile(dirPath);
          if (stopped || !authOpen || !isMounted(authOverlay)) return;
          if (!response || response.code !== 0 || response.data === false) {
            const message = response && typeof response.msg === 'string' ? response.msg : '';
            if (!message || /cancel/i.test(message)) throw Object.assign(new Error('未完成系统授权。'), { cancel: true });
            throw new Error(message);
          }
        }
        if (stopped || !authOpen || !isMounted(authOverlay)) return;
        if (Array.isArray(latest)) applyLatest(latest, dirPath);
        else {
          const fetched = await requestAuth('GET');
          if (stopped || !authOpen || !isMounted(authOverlay)) return;
          applyLatest(fetched, dirPath);
        }
        authBusy = null;
        authError.textContent = '';
        authInput.value = '';
        updateAuthControls();
        renderAuthList();
        authInput.focus();
      } catch (error) {
        if (error && error.silent) return;
        if (error && error.message === 'Identity rejected') return;
        if (stopped || !authOpen || !isMounted(authOverlay)) return;
        authBusy = null;
        updateAuthControls();
        renderAuthList();
        const message = error && error.message;
        authError.textContent = error && error.cancel
          ? '未完成系统授权。'
          : (message && /[\u4e00-\u9fff]/.test(message) ? message : '授权失败，请稍后重试。');
        authInput.focus();
      }
    };
    const saveAuth = async () => {
      if (authBusy || authUnsupported || !isAuthDirty()) return;
      authError.textContent = '';
      authBusy = 'saving';
      updateAuthControls();
      renderAuthList();
      const dirs = pendingDirs.filter(dir => dir.removable).map(dir => dir.path);
      try {
        const latest = await requestAuth('PUT', { dirs });
        if (stopped || !authOpen || !isMounted(authOverlay)) return;
        savedDirs = cloneDirs(latest);
        pendingDirs = cloneDirs(latest);
        authBusy = null;
        authOpen = false;
        authSeq++;
        authOverlay.style.display = 'none';
        authOverlay.setAttribute('aria-hidden', 'true');
        authInput.value = '';
        showToast('文件授权已保存');
        fab.focus();
      } catch (error) {
        if (error && error.message === 'Identity rejected') return;
        if (stopped || !authOpen || !isMounted(authOverlay)) return;
        authBusy = null;
        updateAuthControls();
        renderAuthList();
        authError.textContent = (error && error.message) || '保存失败，请稍后重试。';
      }
    };

    // ===== 彻底退出 =====
    const closeExitDialog = () => {
      if (!exitOpen) return;
      if (exitConfirm.disabled) return;
      exitOpen = false;
      exitOverlay.style.display = 'none';
      exitOverlay.setAttribute('aria-hidden', 'true');
      exitError.textContent = '';
      fab.focus();
    };
    const openExitDialog = () => {
      setMenu(false);
      if (authOpen) {
        if (authBusy === 'saving' || authBusy === 'adding') return;
        closeAuthDialog();
      }
      exitOpen = true;
      exitError.textContent = '';
      setDisabled(exitConfirm, false);
      setDisabled(exitCancel, false);
      exitConfirm.textContent = '彻底退出并停止实例';
      exitOverlay.setAttribute('aria-hidden', 'false');
      exitOverlay.style.display = 'flex';
      exitCancel.focus();
    };
    const confirmExit = () => {
      if (!exitOpen || exitConfirm.disabled) return;
      exitError.textContent = '';
      setDisabled(exitConfirm, true);
      setDisabled(exitCancel, true);
      exitConfirm.textContent = '正在退出…';
      stopOwnInstance().then(() => {
        if (stopped || !isMounted(exitOverlay)) return;
        exitOpen = false;
        exitOverlay.style.display = 'none';
        exitOverlay.setAttribute('aria-hidden', 'true');
        wrap.hidden = true;
        wrap.style.display = 'none';
        closedView.style.display = 'flex';
        closedView.setAttribute('aria-hidden', 'false');
        reopenButton.focus();
        setHostExitTips();
        closeHostPage();
      }).catch(() => {
        if (stopped || !isMounted(exitOverlay)) return;
        instanceStopped = false;
        refillTokens();
        setDisabled(exitConfirm, false);
        setDisabled(exitCancel, false);
        exitConfirm.textContent = '彻底退出并停止实例';
        exitError.textContent = '退出失败，请稍后重试。';
      });
    };
    const showToast = text => {
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
      if (stopped) return;
      toast.textContent = text;
      toast.style.display = 'block';
      toastTimer = setTimeout(() => {
        toastTimer = null;
        if (!stopped) toast.style.display = 'none';
      }, 2200);
    };

    // ===== 拖动、吸附、菜单开合 =====
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      if (typeof fab.hasPointerCapture === 'function' && fab.hasPointerCapture(pid)
          && typeof fab.releasePointerCapture === 'function') {
        try { fab.releasePointerCapture(pid); } catch {}
      }
      if (moved) {
        const v = viewport();
        const wrapW = wrap.offsetWidth || 44;
        const edge = px + wrapW / 2 < v.w / 2 ? MARGIN : v.w - wrapW - MARGIN;
        place(edge, py);
      } else {
        setMenu(!menuOpen);
      }
    };
    bind(fab, 'pointerdown', event => {
      if (event.button) return;
      dragging = true;
      moved = false;
      pid = event.pointerId;
      sx = event.clientX;
      sy = event.clientY;
      bx = px;
      by = py;
      if (typeof fab.setPointerCapture === 'function') {
        try { fab.setPointerCapture(pid); } catch {}
      }
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
    });
    bind(fab, 'pointermove', event => {
      if (!dragging) return;
      const dx = event.clientX - sx;
      const dy = event.clientY - sy;
      if (!moved && Math.sqrt(dx * dx + dy * dy) < DRAG_THRESHOLD) return;
      if (!moved) setMenu(false);
      moved = true;
      place(bx + dx, by + dy);
      if (typeof event.preventDefault === 'function') event.preventDefault();
    });
    bind(fab, 'pointerup', endDrag);
    bind(fab, 'pointercancel', endDrag);
    bind(fab, 'contextmenu', event => { if (typeof event.preventDefault === 'function') event.preventDefault(); });
    ['pointerdown', 'mousedown', 'touchstart'].forEach(type => {
      bind(wrap, type, event => { if (typeof event.stopPropagation === 'function') event.stopPropagation(); });
    });
    const onViewportChange = () => place(px, py);
    bind(window, 'resize', onViewportChange);
    bind(window, 'orientationchange', onViewportChange);
    if (window.visualViewport) bind(window.visualViewport, 'resize', onViewportChange);
    bind(document, 'pointerdown', event => {
      if (menuOpen && !containsNode(wrap, event.target)) setMenu(false);
    }, true);
    bind(document, 'keydown', event => {
      if (event.key !== 'Escape') return;
      if (exitOpen) {
        if (!exitConfirm.disabled) closeExitDialog();
        return;
      }
      if (authOpen) {
        if (authBusy !== 'saving' && authBusy !== 'adding') closeAuthDialog();
        return;
      }
      if (menuOpen) setMenu(false);
    });
    bind(authItem, 'click', () => { setMenu(false); openAuthDialog(); });
    bind(exitItem, 'click', () => { setMenu(false); openExitDialog(); });
    bind(authInput, 'keydown', event => {
      if (event.key !== 'Enter') return;
      if (typeof event.preventDefault === 'function') event.preventDefault();
      addDir();
    });
    bind(authAdd, 'click', addDir);
    bind(authCancel, 'click', closeAuthDialog);
    bind(authSave, 'click', saveAuth);
    bind(authOverlay, 'click', event => { if (event.target === authOverlay) closeAuthDialog(); });
    bind(exitCancel, 'click', closeExitDialog);
    bind(exitConfirm, 'click', confirmExit);
    bind(exitOverlay, 'click', event => { if (event.target === exitOverlay) closeExitDialog(); });
    bind(reopenButton, 'click', () => { location.reload(); });

    document.body.appendChild(wrap);
    document.body.appendChild(authOverlay);
    document.body.appendChild(exitOverlay);
    document.body.appendChild(closedView);
    document.body.appendChild(toast);
    renderAuthList();
    setMenu(false);
    const initialWidth = wrap.offsetWidth || 44;
    place(viewport().w - initialWidth - MARGIN, Math.round(viewport().h * 0.32));

    const cleanup = () => {
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
      if (pendingAuthAbort) {
        const abort = pendingAuthAbort;
        pendingAuthAbort = null;
        abort();
      }
      authSeq++;
      for (const [target, type, fn, options] of bound) {
        if (target && typeof target.removeEventListener === 'function') {
          try { target.removeEventListener(type, fn, options); } catch {}
        }
      }
      bound.length = 0;
    };
    menuUI = { cleanup };
    initializeHostUI();
    return menuUI;
  }
  function markLoginOpenPending() {
    loginOpenPending = true;
    if (loginOpenTimer) clearTimeout(loginOpenTimer);
    loginOpenTimer = setTimeout(() => { loginOpenPending = false; loginOpenTimer = null; }, 30000);
  }
  function clearLoginOpenPending() {
    loginOpenPending = false;
    if (loginOpenTimer) { clearTimeout(loginOpenTimer); loginOpenTimer = null; }
  }
  function observeAuthResponse(response, path) {
    if (!isMobile) return;
    if (!path.endsWith('/api/v1/auth/account/login') && !path.endsWith('/api/v1/auth/account/status')) return;
    const isLogin = path.endsWith('/api/v1/auth/account/login');
    if (isLogin && response.ok) markLoginOpenPending();
    try {
      const copy = response.clone();
      copy.json().then(payload => {
        if (!payload || typeof payload !== 'object') return;
        const data = payload.data && typeof payload.data === 'object' ? payload.data : payload;
        if (isLogin
            && typeof data.authUrl === 'string' && data.authUrl.length > 0 && data.authUrl.length <= 8192) {
          showLoginHelper(data.authUrl);
        } else if (!isLogin
            && (data.authenticated === true || data.account)) {
          clearLoginOpenPending();
          hideLoginHelper();
        }
      }).catch(() => {});
    } catch {}
  }
  async function identity() {
    const response = await nativeFetch(prefix + '/__fnos/user', { cache: 'no-store', credentials: 'same-origin',
      headers: uid ? { 'X-CodeBuddy-User': uid } : {} });
    if (!response.ok) throw new Error('Identity unavailable');
    const user = await response.json();
    if (!/^[1-9][0-9]*$/.test(user.uid) || typeof user.uid !== 'string') throw new Error('Invalid identity');
    if (uid && user.uid !== uid) throw new Error('Identity changed');
    return user.uid;
  }
  function checkIdentity() {
    try { active(); } catch (error) { return Promise.reject(error); }
    if (!checking) checking = identity().catch(error => { stop(); throw error; }).finally(() => { checking = null; });
    return checking;
  }
  function storage(native, persistent) {
    const memory = new Map();
    memories.push(memory);
    const preferences = new Set(['codebuddy-locale', 'codebuddy-theme']);
    const namespace = 'fncb:preference:' + uid + ':';
    const isPreference = key => persistent && preferences.has(key);
    const keys = () => [...new Set([...memory.keys(), ...[...preferences].filter(key => isPreference(key) && native.getItem(namespace + key) !== null)])];
    const methods = {
      getItem(key) { key = String(key); return isPreference(key) ? native.getItem(namespace + key) : memory.get(key) ?? null; },
      setItem(key, value) { active(); key = String(key); value = String(value); if (isPreference(key)) native.setItem(namespace + key, value); else memory.set(key, value); },
      removeItem(key) { key = String(key); if (isPreference(key)) native.removeItem(namespace + key); else memory.delete(key); },
      clear() { memory.clear(); if (persistent) for (const key of preferences) native.removeItem(namespace + key); },
      key(index) { return keys()[index] ?? null; },
    };
    return new Proxy(methods, {
      get(target, key) { if (key === 'length') return keys().length; if (key in target || typeof key === 'symbol') return target[key]; return methods.getItem(key) ?? undefined; },
      set(target, key, value) { methods.setItem(key, value); return true; },
      deleteProperty(target, key) { methods.removeItem(key); return true; },
      ownKeys() { return keys(); },
      getOwnPropertyDescriptor(target, key) { return keys().includes(key) ? { enumerable: true, configurable: true, value: methods.getItem(key) } : undefined; },
    });
  }
  async function disableSensitiveDatabase() {
    const database = window.indexedDB;
    if (!database) return;
    await new Promise((resolve, reject) => {
      const request = database.deleteDatabase('mcp-ui-cache');
      request.onsuccess = resolve;
      request.onerror = () => reject(new Error('Cannot clear legacy resource cache'));
      request.onblocked = () => reject(new Error('Close other CodeBuddy tabs before continuing'));
    });
    const open = database.open.bind(database);
    database.open = function (name, ...args) {
      // Upstream already falls back to its in-memory resource cache when L2 is unavailable.
      if (String(name) === 'mcp-ui-cache') throw new DOMException('Persistent resource caching disabled', 'SecurityError');
      return open(name, ...args);
    };
  }
  function installStorage() {
    for (const native of stores) {
      for (let i = native.length - 1; i >= 0; i--) {
        const key = native.key(i);
        if (/^fncb:preference:[1-9][0-9]*:codebuddy-(?:locale|theme)$/.test(key)) continue;
        if (/codebuddy|agent-session-map|main-agent-session-id|fncb:/i.test(key)) native.removeItem(key);
      }
    }
    Object.defineProperty(window, 'localStorage', { configurable: false, value: storage(stores[0], true) });
    Object.defineProperty(window, 'sessionStorage', { configurable: false, value: storage(stores[1], false) });
  }
  async function removeServiceWorkers() {
    if (navigator.serviceWorker) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      for (const registration of registrations) {
        if (new URL(registration.scope).pathname.startsWith(prefix + '/')) await registration.unregister();
      }
      const controller = navigator.serviceWorker.controller;
      if (controller && appURL(controller.scriptURL)) {
        location.reload();
        return false;
      }
      const register = navigator.serviceWorker.register.bind(navigator.serviceWorker);
      navigator.serviceWorker.register = function (url, options) {
        if (appURL(url)) return Promise.reject(new Error('Application ServiceWorker disabled'));
        return register(url, options);
      };
    }
    if (window.caches) {
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          const url = new URL(request.url, location.href);
          if (url.origin === location.origin && (url.pathname === prefix || url.pathname.startsWith(prefix + '/'))) await cache.delete(request);
        }
      }
    }
    return true;
  }
  function installNetwork() {
    window.fetch = async function (input, options) {
      const url = appURL(input instanceof Request ? input.url : input);
      if (!url) return nativeFetch(input, options);
      active();
      await checkIdentity();
      active();
      const request = new Request(input instanceof Request ? input : url.href, options);
      const headers = new Headers(request.headers);
      headers.set('X-CodeBuddy-User', uid);
      const controller = new AbortController();
      const close = () => controller.abort();
      connections.add(close);
      if (request.signal.aborted) close();
      else request.signal.addEventListener('abort', close, { once: true });
      try {
        // Passing a Request with a body stream (or using a Request as RequestInit) breaks
        // Chromium/Edge POST/PUT fetches with ERR_ALPN_NEGOTIATION_FAILED. Materialize the
        // body and call the native fetch with a plain URL + RequestInit instead.
        const requestBody = request.body ? await request.arrayBuffer() : undefined;
        active();
        const init = {
          method: request.method,
          headers,
          body: requestBody,
          cache: 'no-store',
          signal: controller.signal,
          credentials: request.credentials,
          mode: request.mode,
          redirect: request.redirect,
          referrerPolicy: request.referrerPolicy,
          integrity: request.integrity,
          keepalive: request.keepalive,
        };
        if (request.referrer && request.referrer !== 'about:client') init.referrer = request.referrer;
        const response = await nativeFetch(url.href, init);
        active();
        if (gatewayRejected(response)) { stop(); throw new Error('Identity rejected'); }
        observeAuthResponse(response, url.pathname);
        if (response.status === 204 || response.status === 205 || response.status === 304) {
          connections.delete(close);
          if (response.body) response.body.cancel().catch(() => {});
          const empty = new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers });
          for (const key of ['url', 'redirected', 'type']) Object.defineProperty(empty, key, { value: response[key] });
          return empty;
        }
        if (!response.body) { connections.delete(close); return response; }
        const reader = response.body.getReader();
        const body = new ReadableStream({
          async pull(stream) {
            try {
              const chunk = await reader.read();
              active();
              if (chunk.done) { connections.delete(close); stream.close(); }
              else stream.enqueue(chunk.value);
            } catch (error) { connections.delete(close); stream.error(error); }
          },
          cancel(reason) { connections.delete(close); close(); return reader.cancel(reason); },
        });
        const guarded = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
        for (const key of ['url', 'redirected', 'type']) Object.defineProperty(guarded, key, { value: response[key] });
        return guarded;
      } catch (error) { connections.delete(close); throw error; }
    };
    window.XMLHttpRequest = class extends NativeXHR {
      open(method, input, ...args) {
        const url = appURL(input);
        this.fnosApp = !!url;
        this.fnosAsync = args[0] !== false;
        this.fnosExpected = uid;
        this.fnosCancelled = false;
        return super.open(method, url ? url.href : input, ...args);
      }
      setRequestHeader(key, value) {
        if (this.fnosApp && key.toLowerCase() === 'x-codebuddy-user') return;
        return super.setRequestHeader(key, value);
      }
      abort() { this.fnosCancelled = true; return super.abort(); }
      send(body) {
        if (!this.fnosApp) return super.send(body);
        active();
        if (!this.fnosAsync) throw new Error('Synchronous application XHR disabled');
        const close = () => this.abort();
        connections.add(close);
        this.addEventListener('loadend', () => connections.delete(close), { once: true });
        this.addEventListener('readystatechange', () => {
          if (this.readyState >= 2 && (this.status === 409 || (this.status === 403 && this.getResponseHeader('x-fncb-gateway-error') === '1'))) stop();
        });
        checkIdentity().then(() => {
          active();
          if (this.fnosCancelled) return;
          if (this.fnosExpected !== uid) return stop();
          super.setRequestHeader('X-CodeBuddy-User', uid);
          super.send(body);
        }).catch(() => { close(); });
      }
    };
    window.WebSocket = class extends NativeWS {
      constructor(input, protocols) {
        const url = appURL(input);
        if (url) {
          active();
          url.searchParams.set('__fnos_uid', uid);
          const token = tokenPool.shift();
          if (token) url.searchParams.set('__fnos_ws_token', token);
          refillTokens();
        }
        super(url ? url.href : input, protocols);
        if (url) {
          const close = () => this.close();
          connections.add(close);
          this.addEventListener('close', () => connections.delete(close), { once: true });
          this.addEventListener('open', () => { checkIdentity().catch(() => {}); });
          checkIdentity().catch(() => {});
        }
      }
      send(data) { active(); return super.send(data); }
    };
    if (window.EventSource) {
      const NativeES = window.EventSource;
      window.EventSource = class extends NativeES {
        constructor(input, options) {
          const url = appURL(input);
          if (url) { active(); url.searchParams.set('__fnos_uid', uid); }
          super(url ? url.href : input, options);
          if (url) {
            const close = () => this.close();
            connections.add(close);
            this.addEventListener('open', () => { checkIdentity().catch(() => {}); });
            this.addEventListener('error', () => { checkIdentity().catch(() => {}); });
            this.fnosClose = close;
            checkIdentity().catch(() => {});
          }
        }
        close() { if (this.fnosClose) connections.delete(this.fnosClose); return super.close(); }
      };
    }
    if (isMobile) {
      const nativeOpen = window.open.bind(window);
      window.open = function (url, ...args) {
        if (loginOpenPending && typeof url === 'string' && /^https?:\/\//i.test(url)) {
          clearLoginOpenPending();
          showLoginHelper(url);
          return null;
        }
        return nativeOpen(url, ...args);
      };
    }
    window.addEventListener('focus', () => { if (!stopped && !instanceStopped) { checkIdentity().catch(() => {}); refillTokens(); } });
    window.addEventListener('online', () => { if (!stopped && !instanceStopped) { checkIdentity().catch(() => {}); refillTokens(); } });
    document.addEventListener('visibilitychange', () => { if (!stopped && !instanceStopped && document.visibilityState === 'visible') checkIdentity().catch(() => {}); });
    window.addEventListener('pagehide', () => { for (const close of connections) close(); connections.clear(); });
  }
  (async function () {
    if (!await removeServiceWorkers()) return;
    uid = await identity();
    installStorage();
    await disableSensitiveDatabase();
    installNetwork();
    refillTokens();
    if (!entry) throw new Error('Missing application module');
    const moduleURL = new URL(entry, location.href);
    if (moduleURL.pathname.startsWith('/assets/')) moduleURL.pathname = prefix + moduleURL.pathname;
    if (!appURL(moduleURL.href)) throw new Error('Invalid application module');
    await import(moduleURL.href);
    ensureMenuUI();
  })().catch(stop);
})();
