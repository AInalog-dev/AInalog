// Runs inside the sandboxed iframe. It has no DOM, network or storage access, and posts only
// JSON-safe messages back to the host.
(() => {
  'use strict';
  const parent = window.parent;
  const MAX_TEXT = 1000;

  function stringify(value) {
    if (typeof value === 'string') return value;
    try {
      const text = JSON.stringify(value);
      return text === undefined ? String(value) : text;
    } catch {
      return String(value);
    }
  }

  function post(message) {
    try {
      parent.postMessage(message, '*');
    } catch (error) {
      parent.postMessage({
        type: 'error',
        requestId: message?.requestId || '',
        message: `插件返回值无法传给宿主：${error?.message || error}`,
      }, '*');
    }
  }

  let busy = false;
  let activeRequestId = '';

  function emit(level, args) {
    const text = args.map(stringify).join(' ').slice(0, MAX_TEXT);
    if (text) post({type: 'log', requestId: activeRequestId, level, text});
  }

  globalThis.chipdock = Object.freeze({
    apiVersion: '1.0',
    log: (...args) => emit('log', args),
    warn: (...args) => emit('warn', args),
    error: (...args) => emit('error', args),
  });

  async function run(data) {
    if (busy) {
      post({type: 'error', requestId: data.requestId, message: '这个沙箱已经在运行一个 action。'});
      return;
    }
    busy = true;
    const {requestId, source, actionId, context, options} = data;
    activeRequestId = requestId || '';
    let url = '';
    try {
      const blob = new Blob([source], {type: 'text/javascript'});
      url = URL.createObjectURL(blob);
      const module = await import(url);
      const table = module?.actions;
      let action = null;
      if (table && typeof table === 'object' && Object.prototype.hasOwnProperty.call(table, actionId)) {
        action = table[actionId];
      } else if (typeof module?.default === 'function') {
        action = module.default;
      }
      if (typeof action !== 'function') throw Error(`插件没有实现 action：${actionId}`);
      const result = await action(context, options);
      post({type: 'result', requestId, result});
    } catch (error) {
      post({
        type: 'error',
        requestId,
        message: String(error?.message || error || '插件运行失败。').slice(0, 2000),
        stack: String(error?.stack || '').slice(0, 4000),
      });
    } finally {
      if (url) URL.revokeObjectURL(url);
      activeRequestId = '';
      busy = false;
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== parent) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.type !== 'run') return;
    void run(data);
  });

  post({type: 'ready'});
})();
