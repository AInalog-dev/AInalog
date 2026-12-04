import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mountAiSlot } from '../../apps/web/remote/ai-slot.js';

function createFakeDom() {
  const mkNode = (tag) => {
    const children = [];
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const node = {
      tagName: tag.toUpperCase(),
      ownerDocument: null,
      parentElement: null,
      children,
      childNodes: children,
      dataset: {},
      style: { cssText: '' },
      hidden: false,
      disabled: false,
      value: '',
      _text: '',
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v ?? ''); },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c); },
      classList: {
        add: (...xs) => xs.forEach(x => classes.add(x)),
        remove: (...xs) => xs.forEach(x => classes.delete(x)),
        toggle: (x, f) => { if (f === undefined ? !classes.has(x) : f) classes.add(x); else classes.delete(x); },
        contains: (x) => classes.has(x),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      append(...items) {
        for (const item of items) {
          if (item == null) continue;
          const n = typeof item === 'string' ? { nodeType: 3, textContent: item } : item;
          if (n.parentElement) {
            const idx = n.parentElement.children.indexOf(n);
            if (idx >= 0) n.parentElement.children.splice(idx, 1);
          }
          n.parentElement = this;
          children.push(n);
        }
      },
      replaceChildren(...items) {
        children.length = 0;
        this.append(...items);
      },
      remove() {
        if (!this.parentElement) return;
        const idx = this.parentElement.children.indexOf(this);
        if (idx >= 0) this.parentElement.children.splice(idx, 1);
        this.parentElement = null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      focus() { this._focused = true; },
      scrollTo() {},
      closest() { return null; },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const walk = (el) => {
          for (const ch of el.children || []) {
            if (matches(ch, sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
    };
    return node;
  };
  const matches = (el, sel) => {
    if (!el?.tagName) return false;
    if (sel === 'link[data-chipdock-style="remote-ai"]') {
      return el.tagName === 'LINK' && el.dataset?.chipdockStyle === 'remote-ai';
    }
    if (sel.startsWith('.')) return el.classList?.contains(sel.slice(1));
    return el.tagName === sel.toUpperCase();
  };
  const doc = {
    defaultView: {
      addEventListener() {},
      removeEventListener() {},
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    },
    head: null,
    createElement(tag) { const n = mkNode(tag); n.ownerDocument = doc; return n; },
    createElementNS(_ns, tag) { const n = mkNode(tag); n.ownerDocument = doc; return n; },
    createTextNode(text) { return { nodeType: 3, textContent: String(text) }; },
  };
  doc.head = doc.createElement('head');
  return doc;
}

test('mountAiSlot loads remote/style.css once, avoids inline display overrides, and toggles offline/live views cleanly', async () => {
  const doc = createFakeDom();
  const root = doc.createElement('div');
  const listeners = new Set();
  let connected = false;
  let modelAttempts = 0;

  const fakeClient = {
    baseUrl: 'http://127.0.0.1:8765',
    sseUrl: (p) => `http://127.0.0.1:8765${p}`,
    async request(path) {
      if (path === '/api/codex/status') return { connected: true, state: 'ready', active_backend: 'codex', thread_id: 'th-1' };
      if (path === '/api/codex/backends') return { backends: [{ id: 'codex', label: 'Codex', installed: true }], active_backend: 'codex' };
      if (path === '/api/mcp/status') return { enabled: false };
      if (path === '/api/codex/models') {
        modelAttempts++;
        if (modelAttempts === 1) throw Error('transient warmup error');
        return { models: [{ id: 'gpt-5.4', label: 'GPT-5.4' }], default_model: 'gpt-5.4' };
      }
      if (path === '/api/codex/auth') return { account: { email: 'user@example.com' } };
      if (path.startsWith('/api/codex/ui-patches')) return { revision: 0, patches: [] };
      return {};
    },
  };

  const connector = {
    getState: () => ({ connected, connecting: false, baseUrl: connected ? fakeClient.baseUrl : '' }),
    getClient: () => (connected ? fakeClient : null),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    disconnect() { connected = false; for (const fn of listeners) fn(); },
  };

  const slotHandle = mountAiSlot({
    slots: { ai: { element: root, setVisible() {} } },
    spiceowlConnector: connector,
    registerCommand: () => () => {},
    notify() {},
  });

  // Stylesheet injected once
  const links = doc.head.querySelectorAll('link[data-chipdock-style="remote-ai"]');
  assert.equal(links.length, 1);
  assert.match(links[0].href, /remote\/style\.css$/);

  const offlineBox = root.querySelector('.cg-ai-offline');
  const aiHost = root.querySelector('.cg-so-ai-host');
  assert.ok(offlineBox && aiHost);
  assert.equal(offlineBox.hidden, false);
  assert.equal(aiHost.hidden, true);
  // Critical regression guard: no inline display:flex that would override [hidden]
  assert.doesNotMatch(offlineBox.style.cssText || '', /display\s*:/i);
  assert.doesNotMatch(aiHost.style.cssText || '', /display\s*:/i);

  // Queue draft while offline, then connect -> draft must reach spiceowl-ai textarea
  const queued = slotHandle.queueDraft({ prompt: '优化 5T-OTA 增益', context: { circuit: '5T-OTA' } });
  assert.equal(queued.status, 'queued');

  connected = true;
  for (const fn of listeners) fn();
  await new Promise(r => setTimeout(r, 20));

  assert.equal(offlineBox.hidden, true);
  assert.equal(aiHost.hidden, false);
  // Still only 1 deduped stylesheet even after mountSpiceOwlAiPanel ran
  assert.equal(doc.head.querySelectorAll('link[data-chipdock-style="remote-ai"]').length, 1);

  const textarea = aiHost.querySelector('textarea');
  assert.ok(textarea, 'Expected live AI textarea mounted inside .cg-so-ai-host');
  assert.match(textarea.value, /优化 5T-OTA 增益/);
  assert.equal(modelAttempts, 1, 'Initial models call ran and failed transiently');

  // Disconnect cleans up live AI panel and restores offline box cleanly
  connector.disconnect();
  assert.equal(offlineBox.hidden, false);
  assert.equal(aiHost.hidden, true);
  assert.equal(aiHost.children.length, 0);

  slotHandle.destroy();
});

test('remote/style.css explicitly enforces [hidden] display:none !important on AI slot containers', () => {
  const css = readFileSync(new URL('../../apps/web/remote/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.cg-ai-slot-root\s*\{/);
  assert.match(css, /\.cg-ai-offline\[hidden\]/);
  assert.match(css, /\.cg-so-ai-host\[hidden\]/);
  assert.match(css, /\.cg-so-ai\s+\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
});
test('AI panel shows persisted quota failure instead of ready after refresh', async () => {
  const doc = createFakeDom();
  const root = doc.createElement('div');
  const failure = { connected:true, state:'failed', backend:'codex', thread_id:'th-1', cursor:100,
    last_error:{code:'usageLimitExceeded',message:'Usage limit reached'} };
  const fakeClient = {
    baseUrl:'http://127.0.0.1:8765', sseUrl:p=>p,
    async request(path) {
      if (path === '/api/codex/status') return failure;
      if (path === '/api/codex/backends') return {backends:[{id:'codex',installed:true}],active_backend:'codex'};
      return {};
    },
  };
  const connector = {getState:()=>({connected:true}),getClient:()=>fakeClient,subscribe:()=>()=>{}};
  const handle=mountAiSlot({slots:{ai:{element:root,setVisible(){}}},spiceowlConnector:connector,registerCommand:()=>()=>{},notify(){}});
  try {
    await new Promise(resolve=>setTimeout(resolve,20));
    assert.match(root.querySelector('.cg-so-ai-pill').textContent,/额度已用尽/);
    const note=root.querySelector('.cg-so-ai-note');
    assert.ok(note.classList.contains('is-error'));
    assert.equal(note.hidden,false);
    assert.match(note.textContent,/Usage limit reached/);
  } finally { handle.destroy(); }
});
