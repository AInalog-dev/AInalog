import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeWorkbenchTitle } from '../../apps/web/studio/title.js';
import { createLiveCoDesignSync, buildTrainRouteTimeline } from '../../modules/workspace/live-sync.js';
import {
  classifyReportLink,
  formatDurationMs,
  formatClockWithSeconds,
  renderMarkdownMessage,
  readStoredThreads,
  writeStoredThreads,
  THREAD_STORE_PREFIX,
} from '../../apps/web/remote/ai/helpers.js';
import { mapSpiceOwlUiPatchToCoDesign } from '../../apps/web/remote/ai/protocol.js';
import { mountWorkflowOverlay, computeOverlayGlassVars, clampOverlaySize } from '../../apps/web/studio/workflow-overlay.js';
import { mountSpiceOwlAiPanel } from '../../apps/web/remote/spiceowl-ai.js';

function createFakeDom() {
  const makeEl = (tag) => {
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      hidden: false,
      disabled: false,
      value: '',
      type: '',
      srcdoc: '',
      scrollTop: 0,
      scrollHeight: 100,
      clientHeight: 100,
      style: {},
      dataset: {},
      attributes: {},
      children: [],
      parentNode: null,
      ownerDocument: null,
      listeners: new Map(),
      classList: {
        add(...names) {
          const cur = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
          for (const n of names) cur.add(n);
          node.className = [...cur].join(' ');
        },
        remove(...names) {
          const cur = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
          for (const n of names) cur.delete(n);
          node.className = [...cur].join(' ');
        },
        toggle(name, force) {
          const cur = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
          const has = cur.has(name);
          const next = force === undefined ? !has : Boolean(force);
          if (next) cur.add(name);
          else cur.delete(name);
          node.className = [...cur].join(' ');
          return next;
        },
        contains(name) {
          return String(node.className || '').split(/\s+/).includes(name);
        },
      },
      setAttribute(k, v) {
        this.attributes[k] = String(v);
        if (k === 'id') this.id = String(v);
        if (k === 'class') this.className = String(v);
      },
      getAttribute(k) { return this.attributes[k] ?? null; },
      append(...items) {
        for (const it of items) {
          if (!it) continue;
          it.parentNode = this;
          this.children.push(it);
        }
      },
      insertBefore(newNode, refNode) {
        newNode.parentNode = this;
        const idx = this.children.indexOf(refNode);
        if (idx >= 0) this.children.splice(idx, 0, newNode);
        else this.children.push(newNode);
        return newNode;
      },
      replaceChildren(...items) {
        for (const c of this.children) c.parentNode = null;
        this.children = [];
        this.append(...items);
      },
      remove() {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      },
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        this.listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev) {
        const event = ev || { type: '' };
        if (!event.target) event.target = this;
        for (const fn of this.listeners.get(event.type) || []) fn(event);
      },
      getBoundingClientRect() { return { left: 100, top: 46, width: 520, height: 320 }; },
      closest() { return null; },
      focus() {},
      click() { this.onclick?.({ preventDefault() {}, target: this }); },
      queryAll(pred, out = []) {
        if (pred(this)) out.push(this);
        for (const c of this.children) c.queryAll?.(pred, out);
        return out;
      },
    };
    return node;
  };

  const doc = {
    title: 'AInalog',
    head: makeEl('head'),
    body: makeEl('body'),
    defaultView: null,
    createElement(tag) {
      const n = makeEl(tag);
      n.ownerDocument = doc;
      return n;
    },
    getElementById(id) {
      return doc.body.queryAll(n => n.id === id)[0] || null;
    },
    addEventListener(type, fn) {
      doc.body.addEventListener(type, fn);
    },
    removeEventListener(type, fn) {
      doc.body.removeEventListener(type, fn);
    },
  };
  doc.head.ownerDocument = doc;
  doc.body.ownerDocument = doc;
  const storageMap = new Map();
  const winListeners = new Map();
  const win = {
    document: doc,
    innerWidth: 1440,
    innerHeight: 900,
    localStorage: {
      getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
      setItem: (k, v) => { storageMap.set(String(k), String(v)); },
      removeItem: (k) => { storageMap.delete(String(k)); },
    },
    open(url) { win.lastOpenedUrl = url; return { opener: null }; },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const event = ev || { type: '' };
      for (const fn of winListeners.get(event.type) || []) fn(event);
    },
    Blob: class FakeBlob { constructor(parts, opts) { this.parts = parts; this.opts = opts; } },
    URL: {
      createObjectURL() { return 'blob:ainalog-report-preview'; },
      revokeObjectURL() {},
    },
  };
  doc.defaultView = win;
  return { doc, win };
}

test('normalizeWorkbenchTitle strips vendored RNL Viewer suffix without touching vendor files', () => {
  assert.equal(normalizeWorkbenchTitle('ota5t_tb.scs - RNL Viewer'), 'ota5t_tb.scs · AInalog');
  assert.equal(normalizeWorkbenchTitle('RNL Viewer'), 'AInalog');
  assert.equal(normalizeWorkbenchTitle(''), 'AInalog');
  assert.equal(normalizeWorkbenchTitle('AInalog'), 'AInalog');
  assert.equal(normalizeWorkbenchTitle('five-t-ota.scs · AInalog'), 'five-t-ota.scs · AInalog');
});

test('createLiveCoDesignSync & buildTrainRouteTimeline eliminate 120+ run-ready poll spam and group Major + Minor stations', () => {
  const sync = createLiveCoDesignSync({ initialSteps: [] });

  // Milestone v1 + schematic edit + 60 duplicate direct_run_updated polls!
  sync.pushStep(mapSpiceOwlUiPatchToCoDesign({
    kind: 'chipdock_action',
    payload: {
      operation: 'log_milestone',
      version: 'v1',
      title: 'T28 五管 OTA 初版搭建',
      status: 'iterating',
      reason_unmet: '首版基准待验证 UGBW >= 300 MHz 与 PM >= 60°',
      circuit_changes: '新建 t28_ota_lib / ota5t_tb，W1=40u W5=48u',
      run_id: 'ota5t_tb-152203',
      steps: ['新建空白工程', '绘制对称五管 OTA'],
    },
  }));
  for (let i = 0; i < 60; i++) {
    sync.pushStep(mapSpiceOwlUiPatchToCoDesign({
      kind: 'direct_run_updated',
      payload: { run_id: 'ota5t_tb-152203', state: 'simulator_complete_pending_measurements', collection_phase: 'complete' },
    }));
  }
  // v2 milestone after unmet spec
  sync.pushStep(mapSpiceOwlUiPatchToCoDesign({
    kind: 'chipdock_action',
    payload: {
      operation: 'log_milestone',
      version: 'v2',
      title: '加大输入对与尾电流提升带宽',
      status: 'pass',
      reason_unmet: 'v1 实测 UGBW=210 MHz 低于 300 MHz 目标',
      circuit_changes: 'W1: 40u→80u, W5: 48u→96u, WB: 6u→12u',
      metrics: { Gain: '43.45 dB', UGBW: '360.8 MHz', PM: '62.1°' },
      run_id: 'ota5t_tb-152215',
      steps: ['更新设计变量', 'TT/SS/FF 角仿真全通过'],
    },
  }));

  const state = sync.getState();
  // 60 identical direct_run_updated ticks MUST collapse to 1 step!
  assert.equal(state.steps.length, 3);

  const tl = buildTrainRouteTimeline(state.steps, state.activeStepSeq);
  assert.equal(tl.totalStations, 2);
  assert.equal(tl.stations[0].version, 'v1');
  assert.equal(tl.stations[1].version, 'v2');
  assert.equal(tl.stations[1].status, 'pass');
  assert.equal(tl.stations[1].metrics.UGBW, '360.8 MHz');
  assert.match(tl.stations[1].reasonUnmet, /UGBW=210 MHz/);
  assert.match(tl.stations[1].circuitChanges, /W1: 40u→80u/);
  sync.destroy();
});

test('mountWorkflowOverlay mounts top-center live ticker and non-blocking toggleable translucent train overlay', () => {
  const { doc, win } = createFakeDom();
  const menubar = doc.createElement('nav');
  menubar.id = 'menubar';
  const toolbar = doc.createElement('div');
  toolbar.id = 'studio-toolbar';
  doc.body.append(menubar, toolbar);

  const sync = createLiveCoDesignSync({ initialSteps: [] });
  sync.pushStep(mapSpiceOwlUiPatchToCoDesign({
    kind: 'chipdock_action',
    payload: {
      operation: 'log_milestone',
      version: 'v1',
      title: '首轮 T28 五管 OTA',
      status: 'fail',
      reason_unmet: 'UGBW 仅 220 MHz 未达 300 MHz',
      circuit_changes: '初始五管 OTA 尺寸 W1=40u',
      metrics: { UGBW: '220 MHz' },
      steps: ['绘制原理图', '提交 TT 仿真'],
    },
  }));

  const wf = mountWorkflowOverlay({ doc, win, liveSync: sync });
  const ticker = doc.getElementById('studio-ai-ticker');
  const overlay = doc.getElementById('studio-workflow-overlay');
  assert.ok(ticker);
  assert.ok(overlay);
  assert.equal(overlay.hidden, true);
  assert.equal(wf.isOpen(), false);

  // Clicking top-center ticker opens translucent overlay; stays open until toggled again
  ticker.click();
  assert.equal(overlay.hidden, false);
  assert.equal(wf.isOpen(), true);
  const stationCards = overlay.queryAll(n => n.classList.contains('cd-wf-station-card'));
  assert.equal(stationCards.length, 1);
  const callouts = overlay.queryAll(n => n.classList.contains('cd-wf-callout'));
  assert.equal(callouts.length, 2);

  // Header transparency slider defaults to readable frosted ceramic glass (18%), updates CSS vars live & persists
  const slider = overlay.queryAll(n => n.dataset?.action === 'workflow-overlay-transparency')[0];
  const readout = overlay.queryAll(n => n.classList.contains('cd-wf-alpha-val'))[0];
  assert.ok(slider, 'expected live transparency range slider in overlay header');
  assert.equal(wf.getTransparency(), 18);
  assert.equal(slider.value, '18');
  assert.equal(readout.textContent, '18%');
  assert.ok(Number(overlay.style['--wf-bg-alpha']) > 0.7, 'default overlay background should be readable frosted glass');
  assert.ok(parseFloat(overlay.style['--wf-blur']) >= 6, 'default blur should diffuse underlying panel text cleanly');

  // Dragging slider to 95% drops blur to 0px and persists to localStorage
  const ultraClear = computeOverlayGlassVars(95);
  assert.equal(ultraClear['--wf-blur'], '0px');
  assert.ok(Number(ultraClear['--wf-bg-alpha']) < 0.06);
  const solidGlass = computeOverlayGlassVars(0);
  assert.equal(solidGlass['--wf-blur'], '10px');
  assert.ok(Number(solidGlass['--wf-bg-alpha']) > 0.85);

  slider.value = '92';
  slider.dispatchEvent({ type: 'input', target: slider });
  assert.equal(wf.getTransparency(), 92);
  assert.equal(readout.textContent, '92%');
  assert.equal(overlay.style['--wf-blur'], '0px');
  assert.equal(win.localStorage.getItem('ainalog.workflow-overlay.transparency.v1'), '92');

  // Clicking ticker again closes it
  ticker.click();
  assert.equal(overlay.hidden, true);
  assert.equal(wf.isOpen(), false);

  wf.destroy();

  // Re-mounting restores persisted transparency from localStorage
  const wf2 = mountWorkflowOverlay({ doc, win, liveSync: sync });
  assert.equal(wf2.getTransparency(), 92);
  wf2.destroy();
  sync.destroy();
});

test('renderMarkdownMessage renders GFM tables and clickable HTML/MD/SpiceOwl report buttons', () => {
  const { doc } = createFakeDom();
  const opened = [];
  const md = [
    'TT、0.9 V、27°C 下实测：',
    '',
    '| 指标 | 实测结果 |',
    '',
    '|---|---:|',
    '',
    '| 单位增益带宽 | **360.8 MHz** |',
    '| 增益 | **43.45 dB** |',
    '',
    '[最终报告](/Users/bytedance/T28_5T_OTA/final_report.html) · [工艺角对比](http://127.0.0.1:8765/api/direct/runs/ota-1/ai-report.html) · [设计说明](/Users/bytedance/T28_5T_OTA/README.md)',
  ].join('\n');

  const node = renderMarkdownMessage(doc, md, { onOpenReport: info => opened.push(info) });
  const tables = node.queryAll(n => n.tagName === 'TABLE');
  assert.equal(tables.length, 1);
  const rows = tables[0].queryAll(n => n.tagName === 'TR');
  assert.equal(rows.length, 3); // header + 2 data rows

  const reportBtns = node.queryAll(n => n.classList.contains('cg-so-ai-report-link'));
  assert.equal(reportBtns.length, 3);
  reportBtns[0].click();
  reportBtns[1].click();
  reportBtns[2].click();
  assert.equal(opened.length, 3);
  assert.equal(opened[0].kind, 'local_report_path');
  assert.equal(opened[0].path, '/Users/bytedance/T28_5T_OTA/final_report.html');
  assert.equal(opened[1].kind, 'spiceowl_report_url');
  assert.equal(opened[1].path, '/api/direct/runs/ota-1/ai-report.html');
  assert.equal(opened[2].kind, 'local_report_path');
  assert.equal(opened[2].path, '/Users/bytedance/T28_5T_OTA/README.md');

  assert.equal(classifyReportLink('C:\\Users\\alice\\report.html').kind, 'local_report_path');
  assert.equal(formatDurationMs(650), '<1秒');
  assert.equal(formatDurationMs(4200), '4.2秒');
  assert.equal(formatDurationMs(138000), '2分 18秒');
  assert.match(formatClockWithSeconds(Date.now()), /^\d{2}:\d{2}:\d{2}$/);
});

test('mountSpiceOwlAiPanel patches streaming replies in-place without flashing, shows elapsed time footer, and opens HTML reports via connector', async () => {
  const { doc, win } = createFakeDom();
  let sseHandler = null;
  win.EventSource = class FakeEventSource {
    constructor(url) { this.url = url; }
    addEventListener(type, fn) { if (type === 'bridge') sseHandler = fn; }
    close() {}
  };

  const container = doc.createElement('div');
  doc.body.append(container);

  const reqCalls = [];
  const fakeClient = {
    baseUrl: 'http://127.0.0.1:8765',
    sseUrl: (p) => `http://127.0.0.1:8765${p}`,
    async request(path, opts = {}) {
      reqCalls.push({ path, opts });
      if (path === '/api/codex/status') return { connected: true, state: 'ready', thread_id: 'th-live', active_backend: 'codex', permission_mode: 'full_access' };
      if (path === '/api/codex/backends') return { backends: [{ id: 'codex', label: 'Codex', installed: true }], active_backend: 'codex' };
      if (path === '/api/mcp/status') return { enabled: true, tool_count: 10, clients: { codex: { configured: true } } };
      if (path === '/api/codex/models') return { models: [{ id: 'gpt-5.4', displayName: 'GPT-5.4' }], default_model: 'gpt-5.4' };
      if (path === '/api/codex/auth') return { account: { login_status: 'signed_in' } };
      if (path.startsWith('/api/codex/ui-patches')) return { revision: 0, patches: [] };
      if (path === '/api/local-report/read') {
        return {
          path: opts.body.path,
          name: 'final_report.html',
          kind: 'html',
          size_bytes: 64,
          content: '<!doctype html><html><body><h1>T28 OTA Final Report</h1></body></html>',
        };
      }
      return {};
    },
    async requestText(path) {
      return { text: '<!doctype html><html><body><h1>Scope Report</h1></body></html>', contentType: 'text/html' };
    },
  };
  const connector = { getClient: () => fakeClient };
  const sync = createLiveCoDesignSync({ initialSteps: [] });
  let overlayToggled = 0;
  const fakeOverlay = {
    openState: false,
    toggle() { overlayToggled += 1; this.openState = !this.openState; return this.openState; },
    isOpen() { return this.openState; },
    setAiActivity() {},
    subscribe() { return () => {}; },
  };

  const panel = mountSpiceOwlAiPanel(container, {
    connector,
    liveSync: sync,
    workflowOverlay: fakeOverlay,
  });
  await new Promise(r => setTimeout(r, 15));

  // History button toggles floating workflow overlay instead of taking over AI drawer
  const histBtn = container.queryAll(n => n.dataset?.action === 'toggle-history')[0];
  histBtn.click();
  assert.equal(overlayToggled, 1);

  // Stream turn/started -> tool call -> multiple agentMessage deltas -> turn/completed
  const emit = (obj) => sseHandler?.({ data: JSON.stringify(obj) });
  emit({ id: 1, method: 'turn/started', thread_id: 'th-live', turn_id: 'turn-1', params: {} });
  emit({
    id: 2,
    method: 'tool/result',
    thread_id: 'th-live',
    params: { call_id: 'call-1', tool: 'chipdock_workbench', success: true, result: { operation: 'load_rnl', applied: true } },
  });
  // Follow-up item/completed with generic type must NOT overwrite real tool name!
  emit({
    id: 3,
    method: 'item/completed',
    thread_id: 'th-live',
    params: { item: { id: 'call-1', type: 'dynamicToolCall', status: 'completed' } },
  });
  const toolNameNode = container.queryAll(n => n.classList.contains('cg-so-ai-tool-name'))[0];
  assert.equal(toolNameNode?.textContent, 'chipdock_workbench · load_rnl');

  // Stream assistant deltas and verify the SAME <article> DOM node is updated in-place (zero flash!)
  emit({ id: 4, method: 'item/agentMessage/delta', thread_id: 'th-live', turn_id: 'turn-1', params: { itemId: 'msg-1', delta: '设计已完成，详见 ' } });
  const firstArticle = container.queryAll(n => n.tagName === 'ARTICLE')[0];
  assert.ok(firstArticle);

  emit({ id: 5, method: 'item/agentMessage/delta', thread_id: 'th-live', turn_id: 'turn-1', params: { itemId: 'msg-1', delta: '[最终报告](/Users/bytedance/T28_5T_OTA/final_report.html)' } });
  const secondArticle = container.queryAll(n => n.tagName === 'ARTICLE')[0];
  assert.strictEqual(secondArticle, firstArticle, 'streaming delta must patch the existing bubble DOM node in-place');

  emit({ id: 6, method: 'turn/completed', thread_id: 'th-live', turn_id: 'turn-1', params: {} });
  const footNode = secondArticle.queryAll(n => n.classList.contains('cg-so-ai-msg-foot'))[0];
  assert.equal(footNode.hidden, false);
  assert.match(footNode.textContent, /耗时 .+ · 完成于 \d{2}:\d{2}:\d{2}/);

  // Clicking the local HTML report button fetches via /api/local-report/read and opens sandboxed iframe preview
  const repBtn = secondArticle.queryAll(n => n.classList.contains('cg-so-ai-report-link'))[0];
  assert.ok(repBtn);
  repBtn.click();
  await new Promise(r => setTimeout(r, 15));
  assert.ok(reqCalls.some(c => c.path === '/api/local-report/read' && c.opts.body.path === '/Users/bytedance/T28_5T_OTA/final_report.html'));
  const iframe = doc.body.queryAll(n => n.classList.contains('cg-report-iframe'))[0];
  assert.ok(iframe);
  assert.match(iframe.srcdoc, /T28 OTA Final Report/);

  panel.destroy();
  sync.destroy();
});

test('writeStoredThreads retains up to 300 items, tracks truncatedBefore, and compacts on QuotaExceededError', () => {
  const mem = new Map();
  const storage = {
    getItem(k) { return mem.has(k) ? mem.get(k) : null; },
    setItem(k, v) { mem.set(k, String(v)); },
  };
  const items = Array.from({ length: 340 }, (_, i) => ({
    id: `it-${i}`,
    role: i % 10 === 0 ? 'user' : i % 10 === 5 ? 'assistant' : 'tool',
    name: i % 10 === 0 || i % 10 === 5 ? '' : 'chipdock_workbench',
    text: `payload-${i}-` + 'x'.repeat(200),
    status: 'completed',
  }));
  writeStoredThreads(storage, 'k1', [{ id: 'th-1', title: 'OTA 设计', createdAt: 1000, updatedAt: 2000, items }], 'th-1');
  const loaded = readStoredThreads(storage, 'k1');
  assert.equal(loaded.threads.length, 1);
  assert.equal(loaded.threads[0].items.length, 300);
  assert.equal(loaded.threads[0].items[0].id, 'it-40');
  assert.equal(loaded.threads[0].truncatedBefore, 40);

  // Tight quota storage forces progressive compaction while preserving user/assistant dialogue
  let tightVal = '';
  const tightStorage = {
    getItem() { return tightVal || null; },
    setItem(_k, v) {
      if (String(v).length > 35000) throw new Error('QuotaExceededError');
      tightVal = String(v);
    },
  };
  writeStoredThreads(tightStorage, 'k2', [{ id: 'th-q', title: 'Quota', createdAt: 1000, updatedAt: 2000, items }], 'th-q');
  const compactLoaded = readStoredThreads(tightStorage, 'k2');
  assert.equal(compactLoaded.threads.length, 1);
  assert.ok(compactLoaded.threads[0].items.length > 0);
  assert.ok(compactLoaded.threads[0].items.some(it => it.role === 'user'));
  assert.ok(compactLoaded.threads[0].truncatedBefore > 0);
});

test('AI panel windows long transcripts, reveals local older items in-place, and paginates from /api/codex/history', async () => {
  const { doc } = createFakeDom();
  const container = doc.createElement('div');
  doc.body.append(container);

  // Full 130-item archive on Connector disk (0..129); browser localStorage only has tail 70 items (60..129)
  const fullArchive = Array.from({ length: 130 }, (_, i) => ({
    id: `m-${i}`,
    role: i === 0 ? 'user' : i % 15 === 0 ? 'assistant' : 'tool',
    name: i === 0 || i % 15 === 0 ? '' : 'chipdock_workbench · load_rnl',
    text: i === 0 ? '请帮我从零设计一个五管 OTA' : `步骤内容 #${i}`,
    status: 'completed',
  }));
  const memStore = new Map();
  const storage = {
    getItem(k) { return memStore.has(k) ? memStore.get(k) : null; },
    setItem(k, v) { memStore.set(k, String(v)); },
  };
  const storeKey = `${THREAD_STORE_PREFIX}::http://127.0.0.1:8765::codex`;
  writeStoredThreads(storage, storeKey, [{
    id: 'th-long',
    title: '请帮我从零设计一个五管 OTA',
    createdAt: 1000,
    updatedAt: 2000,
    truncatedBefore: 60,
    items: fullArchive.slice(60),
  }], 'th-long');

  const historyCalls = [];
  const fakeClient = {
    baseUrl: 'http://127.0.0.1:8765',
    sseUrl: (p) => `http://127.0.0.1:8765${p}`,
    async request(path) {
      if (path === '/api/codex/status') return { connected: true, state: 'ready', thread_id: 'th-long', active_backend: 'codex', permission_mode: 'full_access' };
      if (path === '/api/codex/backends') return { backends: [{ id: 'codex', label: 'Codex', installed: true }], active_backend: 'codex' };
      if (path === '/api/mcp/status') return { enabled: true, tool_count: 10, clients: { codex: { configured: true } } };
      if (path === '/api/codex/models') return { models: [], default_model: '' };
      if (path === '/api/codex/auth') return { account: { login_status: 'signed_in' } };
      if (path.startsWith('/api/codex/ui-patches')) return { revision: 0, patches: [] };
      if (path.startsWith('/api/codex/threads')) {
        return {
          schema: 'spiceowl.codex-threads.v1',
          threads: [{ id: 'th-long', title: '请帮我从零设计一个五管 OTA', backend: 'codex', total: 130, message_count: 9, created_at: 1000, updated_at: 2000 }],
        };
      }
      if (path.startsWith('/api/codex/history?')) {
        historyCalls.push(path);
        const u = new URL(`http://127.0.0.1${path}`);
        const beforeId = u.searchParams.get('before_id');
        const limit = Number(u.searchParams.get('limit') || '60');
        const endIndex = beforeId ? fullArchive.findIndex(it => it.id === beforeId) : fullArchive.length;
        const clampedEnd = endIndex >= 0 ? endIndex : 0;
        const startIndex = limit > 0 ? Math.max(0, clampedEnd - limit) : clampedEnd;
        return {
          schema: 'spiceowl.codex-history.v1',
          thread_id: 'th-long',
          title: '请帮我从零设计一个五管 OTA',
          total: fullArchive.length,
          message_count: 9,
          start_index: startIndex,
          end_index: clampedEnd,
          has_more: startIndex > 0,
          next_before: startIndex > 0 ? startIndex : 0,
          anchor_found: endIndex >= 0,
          items: limit > 0 ? fullArchive.slice(startIndex, clampedEnd) : [],
        };
      }
      return {};
    },
  };

  const panel = mountSpiceOwlAiPanel(container, {
    connector: { getClient: () => fakeClient },
    storage,
  });
  await new Promise(r => setTimeout(r, 25));

  const transcript = container.queryAll(n => n.classList.contains('cg-so-ai-transcript'))[0];
  assert.ok(transcript);
  // Initially renders latest 40 items (m-90 .. m-129) + top history loader bar
  const renderedItemNodes = () => transcript.children.filter(c => c.dataset?.itemId);
  assert.equal(renderedItemNodes().length, 40);
  assert.equal(renderedItemNodes()[0].dataset.itemId, 'm-90');
  assert.equal(renderedItemNodes()[39].dataset.itemId, 'm-129');
  const firstAnchorNode = renderedItemNodes()[0];

  // Top bar accurately reports 30 local hidden + 60 remote older = 90 remaining items
  const loadBtn1 = container.queryAll(n => n.dataset?.action === 'load-older-messages')[0];
  assert.ok(loadBtn1);
  assert.match(loadBtn1.textContent, /查看更早对话（还有 90 条）/);

  // Click load-older: reveals remaining 30 local items AND fetches the 60 remote items from Connector
  transcript.scrollTop = 10;
  transcript.scrollHeight = 1000;
  loadBtn1.click();
  await new Promise(r => setTimeout(r, 25));

  assert.equal(renderedItemNodes().length, 130);
  assert.equal(renderedItemNodes()[0].dataset.itemId, 'm-0');
  assert.equal(renderedItemNodes()[0].tagName, 'ARTICLE');
  assert.match(renderedItemNodes()[0].queryAll(n => n.classList.contains('cg-so-ai-user-text'))[0].textContent, /五管 OTA/);
  // Existing DOM node for m-90 was preserved in-place (zero rebuild!)
  assert.strictEqual(renderedItemNodes()[90], firstAnchorNode);
  // Once all 130 items are loaded (0 remaining, truncatedBefore decremented to 0), loader bar hides cleanly
  assert.equal(container.queryAll(n => n.dataset?.action === 'load-older-messages').length, 0);
  assert.ok(historyCalls.some(p => p.includes('before_id=m-60') && p.includes('limit=0')));
  assert.ok(historyCalls.some(p => p.includes('before_id=m-60') && p.includes('limit=60')));

  panel.destroy();
});

test('workflow overlay pins conflict resolution above scroll area and keeps overlay open when clicking conflict ticker', () => {
  const { doc, win } = createFakeDom();
  let humanEditing = true;
  const appliedEvents = [];
  const sync = createLiveCoDesignSync({
    initialSteps: [
      { seq: 1, kind: 'schematic_edit', title: '初始拓扑 (v1)', milestone: { version: 'v1', title: '初始拓扑' } },
    ],
    isHumanEditing: () => humanEditing,
  });
  sync.onSchematicStep(ev => appliedEvents.push(ev));

  const overlay = mountWorkflowOverlay({ doc, win, liveSync: sync });
  // Push a schematic edit while humanEditing is true -> triggers pendingConflict
  sync.pushStep({ seq: 2, kind: 'schematic_edit', title: 'AI 调整 W5 尺寸', changes: [{ summary: 'W5=768u' }] });
  assert.ok(sync.getState().pendingConflict);
  assert.equal(appliedEvents.length, 0);

  const ticker = doc.body.queryAll(n => n.id === 'studio-ai-ticker')[0];
  const tickerMajor = ticker.queryAll(n => n.classList.contains('studio-ai-ticker-major'))[0];
  assert.match(tickerMajor.textContent, /待处理修改冲突/);

  // First click opens overlay and reveals pinned conflict slot outside scrollable body
  ticker.click();
  assert.equal(overlay.isOpen(), true);
  const conflictSlot = doc.body.queryAll(n => n.classList.contains('cd-wf-conflict-slot'))[0];
  const overlayBody = doc.body.queryAll(n => n.classList.contains('cd-wf-overlay-body'))[0];
  assert.equal(conflictSlot.hidden, false);
  assert.equal(overlayBody.queryAll(n => n.classList.contains('cd-wf-conflict')).length, 0, 'conflict banner should be pinned outside scrollable body');

  // Second click on orange ticker while conflict is pending must NOT close the overlay
  ticker.click();
  assert.equal(overlay.isOpen(), true);
  assert.ok(conflictSlot.classList.contains('is-pulse'));

  // Clicking "应用 AI 修改" resolves conflict, applies schematic step, and hides conflict slot
  const applyBtn = conflictSlot.queryAll(n => n.dataset?.action === 'apply-workflow-conflict')[0];
  assert.ok(applyBtn);
  humanEditing = false;
  applyBtn.click();
  assert.equal(sync.getState().pendingConflict, null);
  assert.equal(appliedEvents.length, 1);
  assert.equal(conflictSlot.hidden, true);

  overlay.destroy();
  sync.destroy();
});

test('workflow overlay auto-follows latest progress at bottom, pauses on scroll-up, and re-engages at bottom or jump button', () => {
  const { doc, win } = createFakeDom();
  const sync = createLiveCoDesignSync({
    initialSteps: [
      { seq: 1, kind: 'schematic_edit', title: '建立初版 (R1)', milestone: { version: 'R1', title: '建立初版', status: 'done' } },
      { seq: 2, kind: 'schematic_edit', title: '增大输入对 (R2)', milestone: { version: 'R2', title: '增大输入对', status: 'iterating' } },
    ],
  });
  const overlay = mountWorkflowOverlay({ doc, win, liveSync: sync });
  const overlayBody = doc.body.queryAll(n => n.classList.contains('cd-wf-overlay-body'))[0];
  const jumpBtn = doc.body.queryAll(n => n.dataset?.action === 'jump-workflow-latest')[0];
  overlayBody.clientHeight = 300;
  overlayBody.scrollHeight = 800;

  // Opening overlay snaps directly to bottom and enables follow-bottom
  overlay.open();
  assert.equal(overlay.isFollowingBottom(), true);
  assert.equal(overlayBody.scrollTop, 800);
  assert.equal(jumpBtn.hidden, true);

  // New station arrives while at bottom -> auto-scrolls to new bottom height without manual scrolling
  overlayBody.scrollHeight = 1150;
  sync.pushStep({ seq: 3, kind: 'schematic_edit', title: '优化余量 (R3)', milestone: { version: 'R3', title: '优化余量', status: 'in_progress' } });
  assert.equal(overlay.isFollowingBottom(), true);
  assert.equal(overlayBody.scrollTop, 1150);
  assert.equal(jumpBtn.hidden, true);

  // User scrolls UP to inspect R1 -> pauses auto-follow and shows jump-to-latest pill
  overlayBody.scrollTop = 40;
  overlayBody.dispatchEvent({ type: 'scroll' });
  assert.equal(overlay.isFollowingBottom(), false);
  assert.equal(jumpBtn.hidden, false);

  // Another step arrives while user is scrolled up -> preserves reading scrollTop=40 and highlights jump pill
  overlayBody.scrollHeight = 1480;
  sync.pushStep({ seq: 4, kind: 'sim_run_done', title: 'R3 仿真完成', sim: { run_id: 'r3-run', status: 'complete' } });
  assert.equal(overlay.isFollowingBottom(), false);
  assert.equal(overlayBody.scrollTop, 40);
  assert.equal(jumpBtn.hidden, false);
  assert.ok(jumpBtn.classList.contains('has-new'));

  // Clicking jump button re-engages auto-follow and snaps to latest bottom
  jumpBtn.click();
  assert.equal(overlay.isFollowingBottom(), true);
  assert.equal(overlayBody.scrollTop, 1480);
  assert.equal(jumpBtn.hidden, true);

  // Subsequent new progress auto-follows again
  overlayBody.scrollHeight = 1820;
  sync.pushStep({ seq: 5, kind: 'schematic_edit', title: '终版复验 (R4)', milestone: { version: 'R4', title: '终版复验', status: 'pass' } });
  assert.equal(overlayBody.scrollTop, 1820);

  // Scrolling down to bottom manually also re-engages auto-follow
  overlayBody.scrollTop = 100;
  overlayBody.dispatchEvent({ type: 'scroll' });
  assert.equal(overlay.isFollowingBottom(), false);
  overlayBody.scrollTop = 1520; // gap = 1820 - 1520 - 300 = 0 <= 40
  overlayBody.dispatchEvent({ type: 'scroll' });
  assert.equal(overlay.isFollowingBottom(), true);
  assert.equal(jumpBtn.hidden, true);

  overlay.destroy();
  sync.destroy();
});

test('workflow overlay supports width & height resize handles, persists size, clamps on viewport resize, and resets on dblclick', () => {
  assert.deepEqual(clampOverlaySize({ width: 120, height: 80 }, { width: 1440, height: 900 }), { width: 360, height: 200 });
  assert.deepEqual(clampOverlaySize({ width: 3000, height: 2000 }, { width: 1200, height: 700 }), { width: 1184, height: 644 });

  const { doc, win } = createFakeDom();
  const sync = createLiveCoDesignSync({ initialSteps: [] });
  const wf = mountWorkflowOverlay({ doc, win, liveSync: sync });
  const overlay = doc.getElementById('studio-workflow-overlay');
  wf.open();

  const handles = overlay.queryAll(n => n.dataset?.action === 'resize-workflow-overlay');
  const byDir = Object.fromEntries(handles.map(h => [h.dataset.resizeDir, h]));
  assert.ok(byDir.e && byDir.w && byDir.s && byDir.se && byDir.sw, 'expected e/w/s/se/sw resize handles');

  // Dragging bottom-right corner resizes BOTH width and height and pins pixel coordinates
  byDir.se.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 620, clientY: 366 });
  assert.ok(overlay.classList.contains('is-resizing'));
  assert.equal(overlay.style.transform, 'none');
  win.dispatchEvent({ type: 'pointermove', clientX: 780, clientY: 546 });
  assert.equal(overlay.style.width, '680px');
  assert.equal(overlay.style.height, '500px');
  assert.ok(overlay.classList.contains('has-custom-height'));
  win.dispatchEvent({ type: 'pointerup' });
  assert.equal(overlay.classList.contains('is-resizing'), false);
  assert.deepEqual(wf.getSize(), { width: 680, height: 500 });
  assert.deepEqual(JSON.parse(win.localStorage.getItem('ainalog.workflow-overlay.size.v1')), { width: 680, height: 500 });

  // Dragging left edge widens leftwards while keeping right edge pinned (100 + 520 = 620)
  byDir.w.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 100, clientY: 160 });
  win.dispatchEvent({ type: 'pointermove', clientX: 40, clientY: 160 });
  assert.equal(overlay.style.width, '580px');
  assert.equal(overlay.style.left, '40px');
  win.dispatchEvent({ type: 'pointerup' });
  assert.deepEqual(wf.getSize(), { width: 580, height: 500 });

  // Dragging bottom edge adjusts height only
  byDir.s.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 300, clientY: 366 });
  win.dispatchEvent({ type: 'pointermove', clientX: 300, clientY: 606 });
  assert.equal(overlay.style.height, '560px');
  win.dispatchEvent({ type: 'pointerup' });
  assert.deepEqual(wf.getSize(), { width: 580, height: 560 });

  // Viewport shrink re-clamps oversized dimensions automatically
  win.innerWidth = 500;
  win.innerHeight = 420;
  win.dispatchEvent({ type: 'resize' });
  assert.deepEqual(wf.getSize(), { width: 484, height: 364 });

  // Re-mounting restores persisted width & height from localStorage
  win.innerWidth = 1440;
  win.innerHeight = 900;
  wf.destroy();
  const wf2 = mountWorkflowOverlay({ doc, win, liveSync: sync });
  const overlay2 = doc.getElementById('studio-workflow-overlay');
  assert.deepEqual(wf2.getSize(), { width: 580, height: 560 });
  assert.equal(overlay2.style.width, '580px');
  assert.equal(overlay2.style.height, '560px');

  // Double-clicking SE corner handle resets size back to auto/default and clears localStorage
  const se2 = overlay2.queryAll(n => n.dataset?.resizeDir === 'se')[0];
  se2.dispatchEvent({ type: 'dblclick' });
  assert.deepEqual(wf2.getSize(), { width: null, height: null });
  assert.equal(overlay2.style.width, '');
  assert.equal(overlay2.style.height, '');
  assert.equal(overlay2.classList.contains('has-custom-height'), false);
  assert.equal(win.localStorage.getItem('ainalog.workflow-overlay.size.v1'), null);

  wf2.destroy();
  sync.destroy();
});

test('AI chat transcript auto-follows latest messages with rAF snap, pauses on scroll-up with jump pill, and snaps to bottom on submit', async () => {
  const { doc, win } = createFakeDom();
  let sseHandler = null;
  const rafQueue = [];
  let nextRafId = 1;
  win.requestAnimationFrame = (fn) => {
    const id = nextRafId++;
    rafQueue.push({ id, fn });
    return id;
  };
  win.cancelAnimationFrame = (id) => {
    const idx = rafQueue.findIndex(r => r.id === id);
    if (idx >= 0) rafQueue.splice(idx, 1);
  };
  const flushRaf = () => {
    while (rafQueue.length) {
      const next = rafQueue.shift();
      next.fn();
    }
  };
  win.EventSource = class FakeEventSource {
    constructor(url) { this.url = url; }
    addEventListener(type, fn) { if (type === 'bridge') sseHandler = fn; }
    close() {}
  };

  const container = doc.createElement('div');
  doc.body.append(container);

  const fakeClient = {
    baseUrl: 'http://127.0.0.1:8765',
    sseUrl: (p) => `http://127.0.0.1:8765${p}`,
    async request(path) {
      if (path === '/api/codex/status') return { connected: true, state: 'ready', thread_id: 'th-scroll', active_backend: 'codex', permission_mode: 'full_access' };
      if (path === '/api/codex/backends') return { backends: [{ id: 'codex', label: 'Codex', installed: true }], active_backend: 'codex' };
      if (path === '/api/mcp/status') return { enabled: true, tool_count: 10, clients: { codex: { configured: true } } };
      if (path === '/api/codex/models') return { models: [], default_model: '' };
      if (path === '/api/codex/auth') return { account: { login_status: 'signed_in' } };
      if (path.startsWith('/api/codex/ui-patches')) return { revision: 0, patches: [] };
      if (path === '/api/codex/message') return { ok: true };
      return {};
    },
  };

  const panel = mountSpiceOwlAiPanel(container, {
    connector: { getClient: () => fakeClient },
  });
  await new Promise(r => setTimeout(r, 15));

  const transcript = container.queryAll(n => n.classList.contains('cg-so-ai-transcript'))[0];
  const jumpBtn = container.queryAll(n => n.dataset?.action === 'jump-ai-latest')[0];
  const form = container.queryAll(n => n.classList.contains('cg-so-ai-form'))[0];
  const input = container.queryAll(n => n.tagName === 'TEXTAREA')[0];
  assert.ok(transcript && jumpBtn && form && input);

  transcript.clientHeight = 320;
  transcript.scrollHeight = 900;

  const emit = (obj) => sseHandler?.({ data: JSON.stringify(obj) });
  emit({ id: 1, method: 'bridge/user_message', thread_id: 'th-scroll', params: { text: '帮我优化五管 OTA' } });
  flushRaf();
  assert.equal(panel.isFollowingBottom(), true);
  assert.equal(transcript.scrollTop, 900);
  assert.equal(jumpBtn.hidden, true);

  // Streaming deltas while at bottom auto-follow even when content grows rapidly
  transcript.scrollHeight = 1350;
  emit({ id: 2, method: 'item/agentMessage/delta', thread_id: 'th-scroll', turn_id: 't1', params: { itemId: 'a1', delta: '第一步：检查工作点。' } });
  flushRaf();
  assert.equal(panel.isFollowingBottom(), true);
  assert.equal(transcript.scrollTop, 1350);
  assert.equal(jumpBtn.hidden, true);

  // User scrolls UP to read earlier messages -> pauses auto-follow & shows jump pill
  transcript.scrollTop = 80;
  transcript.dispatchEvent({ type: 'scroll' });
  assert.equal(panel.isFollowingBottom(), false);
  assert.equal(jumpBtn.hidden, false);
  assert.equal(jumpBtn.classList.contains('has-new'), false);
  assert.equal(jumpBtn.textContent, '↓ 回到最新消息');

  // New streaming chunk arrives while scrolled up -> preserves scrollTop=80 & highlights unseen pill
  transcript.scrollHeight = 1680;
  emit({ id: 3, method: 'item/agentMessage/delta', thread_id: 'th-scroll', turn_id: 't1', params: { itemId: 'a1', delta: '\n第二步：增大尾电流。' } });
  flushRaf();
  assert.equal(panel.isFollowingBottom(), false);
  assert.equal(transcript.scrollTop, 80);
  assert.equal(jumpBtn.hidden, false);
  assert.equal(jumpBtn.classList.contains('has-new'), true);
  assert.equal(jumpBtn.textContent, '↓ 有新消息 · 回到底部');

  // Clicking jump pill snaps back to bottom and re-engages auto-follow
  jumpBtn.click();
  flushRaf();
  assert.equal(panel.isFollowingBottom(), true);
  assert.equal(transcript.scrollTop, 1680);
  assert.equal(jumpBtn.hidden, true);

  // Subsequent completion auto-follows again
  transcript.scrollHeight = 1820;
  emit({ id: 4, method: 'turn/completed', thread_id: 'th-scroll', turn_id: 't1', params: {} });
  flushRaf();
  assert.equal(panel.isFollowingBottom(), true);
  assert.equal(transcript.scrollTop, 1820);

  // User scrolls up again, then submits a brand-new prompt -> MUST snap back to bottom immediately
  transcript.scrollTop = 120;
  transcript.dispatchEvent({ type: 'scroll' });
  assert.equal(panel.isFollowingBottom(), false);
  assert.equal(jumpBtn.hidden, false);

  transcript.scrollHeight = 2050;
  input.value = '继续检查工艺角余量';
  await form.onsubmit({ preventDefault() {} });
  flushRaf();
  assert.equal(panel.isFollowingBottom(), true);
  assert.equal(transcript.scrollTop, 2050);
  assert.equal(jumpBtn.hidden, true);

  // Scrolling manually to bottom also re-engages auto-follow
  transcript.scrollTop = 100;
  transcript.dispatchEvent({ type: 'scroll' });
  assert.equal(panel.isFollowingBottom(), false);
  transcript.scrollTop = 1730; // gap = 2050 - 1730 - 320 = 0 <= 48
  transcript.dispatchEvent({ type: 'scroll' });
  assert.equal(panel.isFollowingBottom(), true);
  assert.equal(jumpBtn.hidden, true);

  // Switching to MCP hides jump pill cleanly while paused
  transcript.scrollTop = 100;
  transcript.dispatchEvent({ type: 'scroll' });
  assert.equal(jumpBtn.hidden, false);
  panel.setConnectMode('mcp');
  assert.equal(jumpBtn.hidden, true);
  panel.setConnectMode('acp');
  assert.equal(jumpBtn.hidden, false);

  panel.destroy();
});
