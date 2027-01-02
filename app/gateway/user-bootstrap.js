(function () {
  'use strict';
  const script = document.currentScript;
  const prefix = new URL(script.src).pathname.replace(/\/__fnos\/user-bootstrap\.js$/, '');
  const entry = script.dataset.entry;
  const nativeFetch = window.fetch.bind(window);
  const NativeXHR = window.XMLHttpRequest;
  const NativeWS = window.WebSocket;
  const stores = [window.localStorage, window.sessionStorage];
  const connections = new Set();
  const memories = [];
  let uid;
  let stopped = false;
  let checking;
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
    history.replaceState(null, '', location.pathname);
    const notice = document.createElement('div');
    notice.setAttribute('role', 'alert');
    notice.textContent = '登录用户已变化或身份无法确认，请刷新页面。';
    notice.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#181818;color:white;display:grid;place-items:center;font:18px sans-serif';
    document.body.replaceChildren(notice);
  }
  function active() {
    if (stopped) throw new Error('Identity changed; refresh this page');
  }
  function appURL(input) {
    const url = new URL(input, location.href);
    if (url.origin !== location.origin && url.origin !== location.origin.replace(/^http/, 'ws')) return null;
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) url.pathname = prefix + url.pathname;
    return url.pathname === prefix || url.pathname.startsWith(prefix + '/') ? url : null;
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
    active();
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
    window.addEventListener('focus', () => { if (!stopped) { checkIdentity().catch(() => {}); refillTokens(); } });
    window.addEventListener('online', () => { if (!stopped) { checkIdentity().catch(() => {}); refillTokens(); } });
    document.addEventListener('visibilitychange', () => { if (!stopped && document.visibilityState === 'visible') checkIdentity().catch(() => {}); });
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
  })().catch(stop);
})();
