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
  let closeUI = null;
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
            setHostExitTips({
              title: '关闭 WorkBuddy',
              content: '仅关闭界面，后台实例继续运行。如需停止我的实例，请取消后点击页面右侧“关闭”并选择“停止我的实例并关闭”。',
            });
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
  function ensureCloseUI() {
    if (closeUI) return closeUI;
    const trigger = makeElement('button',
      'position:fixed;right:0;top:50%;transform:translateY(-50%);z-index:2147483643;border:0;border-radius:12px 0 0 12px;padding:14px 9px;background:#2563eb;color:#fff;font-size:14px;font-weight:700;letter-spacing:3px;writing-mode:vertical-rl;cursor:pointer;box-shadow:-4px 4px 18px rgba(0,0,0,.35);opacity:1;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif');
    trigger.setAttribute('type', 'button');
    trigger.setAttribute('data-fncb-close-trigger', '');
    trigger.setAttribute('title', '关闭 WorkBuddy');
    trigger.setAttribute('aria-label', '关闭 WorkBuddy');
    trigger.textContent = '关闭';

    const dialog = makeElement('div',
      'position:fixed;inset:0;z-index:2147483645;background:rgba(0,0,0,.45);display:none;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif');
    dialog.setAttribute('data-fncb-close-dialog', '');
    dialog.style.display = 'none';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    const dialogCard = makeElement('div',
      'width:100%;max-width:360px;background:#fff;color:#111;border-radius:16px;padding:20px;box-sizing:border-box;box-shadow:0 12px 40px rgba(0,0,0,.35)');
    const dialogTitle = makeElement('div', 'font-size:17px;font-weight:600;margin-bottom:8px');
    dialogTitle.textContent = '关闭 WorkBuddy';
    const dialogHint = makeElement('div', 'font-size:13px;line-height:1.6;color:#555;margin-bottom:14px');
    dialogHint.textContent = '请选择关闭方式。默认仅关闭当前界面，不停止后台实例。';
    const defaultButton = makeElement('button',
      'width:100%;margin-bottom:10px;padding:11px 14px;border:0;border-radius:10px;background:#2563eb;color:#fff;font-size:14px;font-weight:600;cursor:pointer');
    defaultButton.setAttribute('type', 'button');
    defaultButton.setAttribute('data-fncb-close-default', '');
    defaultButton.textContent = '仅关闭界面';
    const stopButton = makeElement('button',
      'width:100%;margin-bottom:10px;padding:11px 14px;border:1px solid #f0b4b4;border-radius:10px;background:#fff;color:#b42318;font-size:14px;font-weight:500;cursor:pointer');
    stopButton.setAttribute('type', 'button');
    stopButton.setAttribute('data-fncb-close-stop', '');
    stopButton.textContent = '停止我的实例并关闭';
    const cancelButton = makeElement('button',
      'width:100%;padding:11px 14px;border:1px solid #ddd;border-radius:10px;background:#fff;color:#333;font-size:14px;cursor:pointer');
    cancelButton.setAttribute('type', 'button');
    cancelButton.setAttribute('data-fncb-close-cancel', '');
    cancelButton.textContent = '取消';
    const error = makeElement('div', 'min-height:18px;margin-top:10px;color:#b42318;font-size:13px;line-height:1.4;text-align:center');
    dialogCard.appendChild(dialogTitle);
    dialogCard.appendChild(dialogHint);
    dialogCard.appendChild(defaultButton);
    dialogCard.appendChild(stopButton);
    dialogCard.appendChild(cancelButton);
    dialogCard.appendChild(error);
    dialog.appendChild(dialogCard);

    const closed = makeElement('div',
      'position:fixed;inset:0;z-index:2147483644;background:#f5f5f5;color:#111;display:none;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif');
    closed.setAttribute('data-fncb-closed-view', '');
    closed.style.display = 'none';
    const closedCard = makeElement('div',
      'width:100%;max-width:360px;background:#fff;border-radius:16px;padding:24px 20px;box-sizing:border-box;text-align:center;box-shadow:0 12px 40px rgba(0,0,0,.14)');
    const closedTitle = makeElement('div', 'font-size:18px;font-weight:600;margin-bottom:8px');
    const closedHint = makeElement('div', 'font-size:13px;line-height:1.6;color:#555;margin-bottom:16px');
    const reopenButton = makeElement('button',
      'padding:11px 18px;border:0;border-radius:10px;background:#2563eb;color:#fff;font-size:14px;font-weight:500;cursor:pointer');
    reopenButton.setAttribute('type', 'button');
    reopenButton.setAttribute('data-fncb-close-reopen', '');
    closedCard.appendChild(closedTitle);
    closedCard.appendChild(closedHint);
    closedCard.appendChild(reopenButton);
    closed.appendChild(closedCard);

    const setDialogVisible = visible => { dialog.style.display = visible ? 'flex' : 'none'; };
    const restoreStopButton = () => {
      defaultButton.disabled = false;
      stopButton.disabled = false;
      cancelButton.disabled = false;
      stopButton.textContent = '停止我的实例并关闭';
    };
    const showClosed = mode => {
      setDialogVisible(false);
      trigger.style.display = 'none';
      closed.style.display = 'flex';
      closeUI.closedMode = mode;
      if (mode === 'stopped') {
        closedTitle.textContent = '已停止当前用户的实例';
        closedHint.textContent = '下次打开 WorkBuddy 时会重新启动。';
        reopenButton.textContent = '重新打开';
      } else {
        closedTitle.textContent = 'WorkBuddy 界面已关闭';
        closedHint.textContent = '当前用户的实例仍在后台运行。';
        reopenButton.textContent = '重新打开界面';
      }
      reopenButton.focus();
      setHostExitTips();
      closeHostPage();
    };
    trigger.addEventListener('click', () => {
      error.textContent = '';
      restoreStopButton();
      setDialogVisible(true);
      defaultButton.focus();
    });
    defaultButton.addEventListener('click', () => showClosed('ui'));
    cancelButton.addEventListener('click', () => {
      setDialogVisible(false);
      trigger.focus();
    });
    stopButton.addEventListener('click', () => {
      error.textContent = '';
      defaultButton.disabled = true;
      stopButton.disabled = true;
      cancelButton.disabled = true;
      stopButton.textContent = '正在停止…';
      stopOwnInstance().then(() => {
        restoreStopButton();
        showClosed('stopped');
      }).catch(() => {
        instanceStopped = false;
        refillTokens();
        restoreStopButton();
        error.textContent = '停止失败，请稍后重试。';
      });
    });
    reopenButton.addEventListener('click', () => {
      if (closeUI.closedMode === 'stopped') {
        location.reload();
        return;
      }
      closed.style.display = 'none';
      trigger.style.display = '';
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && dialog.style.display !== 'none') {
        setDialogVisible(false);
        trigger.focus();
      }
    });
    document.body.appendChild(trigger);
    document.body.appendChild(dialog);
    document.body.appendChild(closed);
    closeUI = { trigger, dialog, closed, closedMode: '' };
    initializeHostUI();
    return closeUI;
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
        if (response.status === 409 || response.status === 403) { stop(); throw new Error('Identity rejected'); }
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
          if (this.readyState >= 2 && (this.status === 409 || this.status === 403)) stop();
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
    ensureCloseUI();
  })().catch(stop);
})();
