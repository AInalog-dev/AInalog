import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSpiceOwlEmbedUrl, mountSpiceOwlPanel} from '../../modules/simulation/spiceowl-panel.js';

function createFakeDom() {
  const listeners = new Map();
  function makeNode(tag) {
    const attrs = new Map();
    const classes = new Set();
    const nodeListeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      children: [],
      parentNode: null,
      dataset: {},
      hidden: false,
      disabled: false,
      type: '',
      title: '',
      src: '',
      href: '',
      rel: '',
      value: '',
      selected: false,
      placeholder: '',
      min: '',
      max: '',
      textContent: '',
      contentWindow: null,
      ownerDocument: null,
      classList: {
        add(...names) { names.forEach(n => classes.add(n)); },
        remove(...names) { names.forEach(n => classes.delete(n)); },
        toggle(n, force) {
          if (force === undefined) { if (classes.has(n)) classes.delete(n); else classes.add(n); }
          else if (force) classes.add(n);
          else classes.delete(n);
        },
        contains(n) { return classes.has(n); },
      },
      get className() { return [...classes].join(' '); },
      set className(val) {
        classes.clear();
        for (const part of String(val || '').split(/\s+/).filter(Boolean)) classes.add(part);
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...items) {
        for (const item of items) {
          if (!item) continue;
          item.parentNode = node;
          node.children.push(item);
        }
      },
      replaceChildren(...items) {
        node.children = [];
        node.append(...items);
      },
      remove() {
        if (!node.parentNode) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
        node.parentNode = null;
      },
      addEventListener(type, fn) {
        if (!nodeListeners.has(type)) nodeListeners.set(type, new Set());
        nodeListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        nodeListeners.get(type)?.delete(fn);
      },
      dispatch(type, event = {}) {
        for (const fn of [...(nodeListeners.get(type) || [])]) fn(event);
      },
      click() {
        if (typeof node.onclick === 'function') node.onclick({ target: node });
        node.dispatch('click', { target: node });
      },
      queryAll(predicate, out = []) {
        if (predicate(node)) out.push(node);
        for (const child of node.children) {
          if (typeof child.queryAll === 'function') child.queryAll(predicate, out);
        }
        return out;
      },
    };
    return node;
  }

  const win = {
    location: { origin: 'https://ainalog-dev.github.io' },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    emit(type, event) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
    },
  };

  const doc = {
    defaultView: win,
    head: makeNode('head'),
    body: makeNode('body'),
    createElement(tag) {
      const n = makeNode(tag);
      n.ownerDocument = doc;
      if (tag === 'iframe') {
        n.contentWindow = {
          posted: [],
          postMessage(msg, targetOrigin) {
            this.posted.push({ msg, targetOrigin });
          },
        };
      }
      return n;
    },
    createTextNode(text) {
      return { nodeType: 3, textContent: String(text) };
    },
    addEventListener(type, fn) { win.addEventListener('doc:' + type, fn); },
    removeEventListener(type, fn) { win.removeEventListener('doc:' + type, fn); },
    emit(type, event) { win.emit('doc:' + type, event); },
  };
  doc.head.ownerDocument = doc;
  doc.body.ownerDocument = doc;
  return { doc, win, container: doc.createElement('div') };
}

test('buildSpiceOwlEmbedUrl constructs loopback iframe URL with embed params and hash', () => {
  const url = buildSpiceOwlEmbedUrl('http://127.0.0.1:49152/', {
    page: 'direct',
    parentOrigin: 'https://ainalog-dev.github.io',
    tab: 'recovery',
    runId: 'run-42',
  });
  const parsed = new URL(url);
  assert.equal(parsed.origin, 'http://127.0.0.1:49152');
  assert.equal(parsed.searchParams.get('embed'), '1');
  assert.equal(parsed.searchParams.get('source'), 'circuitgit');
  assert.equal(parsed.searchParams.get('parent_origin'), 'https://ainalog-dev.github.io');
  assert.equal(parsed.searchParams.get('tab'), 'recovery');
  assert.equal(parsed.searchParams.get('run_id'), 'run-42');
  assert.equal(parsed.hash, '#direct');
});

test('mountSpiceOwlPanel shows single connector CTA when disconnected', () => {
  const { container } = createFakeDom();
  let requestedFeature = '';
  const panel = mountSpiceOwlPanel(container, {
    adapter: { isConnected: () => false, subscribe: () => () => {} },
    onRequireConnector: feature => { requestedFeature = feature; },
  });
  const connectBtns = container.queryAll(n => n.dataset?.action === 'connect');
  assert.equal(connectBtns.length, 1);
  connectBtns[0].click();
  assert.match(requestedFeature, /SpiceOwl/);
  panel.destroy();
});

test('mountSpiceOwlPanel expands real SpiceOwl iframe and routes verified postMessages', async () => {
  const { doc, win, container } = createFakeDom();
  const calls = { synced: [], watched: [], asked: [], imported: [], waveforms: [], external: [] };
  const summaryData = {
    available: true,
    running: true,
    version: '0.1.0',
    port: 49999,
    standalone_url: 'http://127.0.0.1:49999/',
    hosts_count: 1,
    hosts: [{ host_id: 'eda-01', label: 'EDA-01', status: 'ready', cpu_pct: 32 }],
    total_runs_count: 1,
    active_runs_count: 0,
    runs: [{ run_id: 'sim-001', cell_name: 'TB_PIPE', status: 'completed', simulator: 'spectre', host_id: 'eda-01', has_ai_report: true, has_waveforms: true }],
    watch: { enabled: false, unread_events: 0, rules_count: 3 },
    circuitgit_entry: null,
  };
  const adapter = {
    isConnected: () => true,
    subscribe: () => () => {},
    summary: async () => structuredClone(summaryData),
    syncCircuit: async payload => {
      calls.synced.push(payload);
      summaryData.circuitgit_entry = { label: payload.cell_name };
      return { active: true, entry: { label: payload.cell_name } };
    },
    watchToggle: async enabled => {
      calls.watched.push(enabled);
      summaryData.watch.enabled = enabled;
      return { enabled };
    },
  };

  const panel = mountSpiceOwlPanel(container, {
    adapter,
    getActiveCircuit: () => ({
      label: 'TB_PIPE_RS9_N06',
      badge: '1G ADC',
      meta: 'Spectre netlist',
      entryPayload: { project_name: 'adc', cell_name: 'TB_PIPE_RS9_N06', file_name: 'TB_PIPE.scs', netlist_text: 'R0 (a b) resistor r=1k\n' },
    }),
    onAskAgent: req => { calls.asked.push(req); },
    onImportRnl: msg => { calls.imported.push(msg); },
    onOpenRunWaveforms: (rid, run) => { calls.waveforms.push({ rid, run }); },
    openExternalUrl: url => { calls.external.push(url); },
  });

  await panel.refresh();
  assert.equal(panel.getState().summary.hosts_count, 1);

  // Toggle Night Watch
  const watchBtn = container.queryAll(n => n.dataset?.action === 'watch-toggle')[0];
  assert.ok(watchBtn);
  watchBtn.click();
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(calls.watched, [true]);

  // Sync circuit and expand to #overview
  await panel.syncActiveCircuit({ openAfter: true });
  assert.equal(calls.synced.length, 1);
  assert.equal(panel.getState().overlayOpen, true);
  assert.equal(panel.getState().activePage, 'overview');

  const iframe = doc.body.queryAll(n => n.tagName === 'IFRAME')[0];
  assert.ok(iframe);
  assert.match(iframe.src, /^http:\/\/127\.0\.0\.1:49999\/\?.*embed=1.*#overview$/);

  // Mark iframe loaded, navigate via postMessage instead of reloading
  iframe.dispatch('load');
  await panel.expand({ page: 'overview', runId: 'sim-001', openReport: true });
  assert.equal(iframe.contentWindow.posted.length, 1);
  assert.equal(iframe.contentWindow.posted[0].targetOrigin, 'http://127.0.0.1:49999');
  assert.equal(iframe.contentWindow.posted[0].msg.type, 'circuitgit.spiceowl.navigate');
  assert.equal(iframe.contentWindow.posted[0].msg.run_id, 'sim-001');
  assert.equal(iframe.contentWindow.posted[0].msg.open_report, true);

  // Reject untrusted origin postMessage
  win.emit('message', {
    origin: 'https://evil.example',
    source: iframe.contentWindow,
    data: { type: 'spiceowl.circuitgit.ask_agent', prompt: 'hijack' },
  });
  assert.equal(calls.asked.length, 0);

  // Accept verified ask_agent message -> collapses overlay and forwards to CircuitGit AI
  win.emit('message', {
    origin: 'http://127.0.0.1:49999',
    source: iframe.contentWindow,
    data: { type: 'spiceowl.circuitgit.ask_agent', title: '生成深度报告', prompt: '请分析 sim-001 的 FFT ENOB' },
  });
  assert.equal(panel.getState().overlayOpen, false);
  assert.equal(calls.asked.length, 1);
  assert.match(calls.asked[0].prompt, /ENOB/);

  // Accept verified import_rnl message -> forwards Virtuoso->RNL export to CircuitGit canvas
  await panel.expand({ page: 'direct' });
  win.emit('message', {
    origin: 'http://127.0.0.1:49999',
    source: iframe.contentWindow,
    data: { type: 'spiceowl.circuitgit.import_rnl', file_name: 'oa_top.scs', text: '// OA top\n// @RNL(type="header") { @VERSION("0.4"); @USE-PACKAGE(name="rnl-std-all", version="0.4") }\nsimulator lang=spectre\n' },
  });
  assert.equal(calls.imported.length, 1);
  assert.equal(calls.imported[0].file_name, 'oa_top.scs');

  // Accept verified open_waveforms message -> forwards to CircuitGit waveform viewer
  await panel.expand({ page: 'overview' });
  win.emit('message', {
    origin: 'http://127.0.0.1:49999',
    source: iframe.contentWindow,
    data: { type: 'spiceowl.circuitgit.open_waveforms', run_id: 'sim-001' },
  });
  assert.equal(calls.waveforms.length, 1);
  assert.equal(calls.waveforms[0].rid, 'sim-001');

  // Open external standalone URL uses injected host callback (no window.open in modules/)
  const extBtn = doc.body.queryAll(n => n.dataset?.action === 'overlay-external')[0];
  extBtn.click();
  assert.equal(calls.external.length, 1);
  assert.equal(calls.external[0], 'http://127.0.0.1:49999/#overview');

  panel.destroy();
});

test('compact 2-tab SpiceOwl panel merges connection+servers and omits simulation config form', async () => {
  const { win, container } = createFakeDom();
  const calls = {
    connected: [],
    disconnected: [],
    probed: [],
    scanned: [],
    synced: [],
    runActions: [],
    inspected: [],
    fastReports: [],
    external: [],
    waveforms: [],
  };
  const summaryData = {
    available: true,
    running: true,
    version: '0.3.0a1',
    port: 8765,
    standalone_url: 'http://127.0.0.1:8765',
    hosts_count: 1,
    hosts: [{
      host_id: 'thu-qing',
      label: 'EDA (thu-qing)',
      ssh_target: 'thu-qing',
      status: 'ready',
      verified: true,
      cpu_pct: 18,
      ram_pct: 42,
      simulators: ['spectre'],
    }],
    ssh_aliases: [
      { alias: 'thu-qing', hostname: '10.0.0.1', user: 'eda', verified: true },
      { alias: 'thu-ming', hostname: '10.0.0.2', user: 'eda', verified: false },
    ],
    total_runs_count: 2,
    active_runs_count: 1,
    runs: [
      {
        run_id: 'sim-ready',
        cell_name: 'five_t_ota',
        status: 'completed',
        active: false,
        simulator: 'spectre',
        host_id: 'thu-qing',
        has_ai_report: true,
        has_waveforms: true,
      },
      {
        run_id: 'sim-live',
        cell_name: 'tb_amp',
        status: 'running',
        active: true,
        simulator: 'spectre',
        host_id: 'thu-qing',
        has_ai_report: false,
        has_waveforms: false,
      },
    ],
    watch: { enabled: false, unread_events: 0, rules_count: 1 },
    circuitgit_entry: null,
  };

  const adapter = {
    isConnected: () => true,
    subscribe: () => () => {},
    summary: async () => structuredClone(summaryData),
    syncCircuit: async payload => {
      calls.synced.push(payload);
      summaryData.circuitgit_entry = { label: payload.cell_name };
      return { active: true, entry: { label: payload.cell_name } };
    },
    quickConnectHost: async alias => {
      calls.connected.push(alias);
      return { ok: true, host: { host_id: alias } };
    },
    disconnectHost: async alias => {
      calls.disconnected.push(alias);
      return { ok: true };
    },
    sshSetupUrl: alias => `http://127.0.0.1:8765/ssh/setup${alias ? `?alias=${alias}` : ''}`,
    probeHost: async hostId => {
      calls.probed.push(hostId);
      return { ok: true };
    },
    scanResources: async hostIds => {
      calls.scanned.push(hostIds || 'all');
      return { ok: true };
    },
    runAction: async (runId, op) => {
      calls.runActions.push({ runId, op });
      return { ok: true };
    },
    inspectRun: async runId => {
      calls.inspected.push(runId);
      return { run: { run_id: runId, backend: 'ssh_direct' }, report: { summary: 'All corners passed' } };
    },
    generateFastReport: async runId => {
      calls.fastReports.push(runId);
      return { ok: true };
    },
    watchToggle: async enabled => {
      summaryData.watch.enabled = Boolean(enabled);
      return { enabled: summaryData.watch.enabled };
    },
    aiReportUrl: runId => `http://127.0.0.1:8765/api/direct/runs/${runId}/ai-report.html?token=tok`,
  };

  const panel = mountSpiceOwlPanel(container, {
    adapter,
    getActiveCircuit: () => ({
      label: '5T-OTA',
      badge: 'ngspice',
      meta: 'Spectre netlist',
      entryPayload: { cell_name: 'five_t_ota', file_name: 'five-t-ota.scs', netlist_text: 'R0 (a b) resistor r=1k\n' },
    }),
    onOpenRunWaveforms: (rid, run) => { calls.waveforms.push({ rid, run }); },
    openExternalUrl: (url, opts) => { calls.external.push({ url, opts }); },
  });

  await panel.refresh();
  const flush = () => new Promise(r => setTimeout(r, 0));

  try {
    // Only 2 compact tabs: 服务器 (hosts) + 仿真历史 (overview); no simulation config tab
    const navTabs = container.queryAll(n => n.classList?.contains('cg-so-mini-tab'));
    assert.deepEqual(navTabs.map(n => n.dataset.page), ['hosts', 'overview']);
    const tab2Label = navTabs[1].queryAll(n => n.classList?.contains('cg-so-mini-tab-label'))[0];
    assert.equal(tab2Label?.textContent, '仿真历史');
    assert.equal(panel.getState().activePage, 'hosts');
    assert.equal(container.queryAll(n => n.dataset?.action === 'submit-sim').length, 0);

    // One-click night-watch toggle flips watch script state immediately
    const watchBtnOff = container.queryAll(n => n.dataset?.action === 'watch-toggle')[0];
    assert.ok(watchBtnOff);
    assert.equal(watchBtnOff.getAttribute('aria-pressed'), 'false');
    watchBtnOff.click();
    await flush();
    const watchBtnOn = container.queryAll(n => n.dataset?.action === 'watch-toggle')[0];
    assert.equal(watchBtnOn.getAttribute('aria-pressed'), 'true');
    assert.equal(summaryData.watch.enabled, true);
    watchBtnOn.click();
    await flush();
    assert.equal(summaryData.watch.enabled, false);

    // Unified Tab 1 (服务器): scan pool, expand connected host -> probe & disconnect, quick-connect unconnected alias
    container.queryAll(n => n.dataset?.action === 'scan-hosts')[0].click();
    await flush();
    assert.deepEqual(calls.scanned, ['all']);

    container.queryAll(n => n.dataset?.action === 'host-expand')[0].click();
    container.queryAll(n => n.dataset?.action === 'host-probe')[0].click();
    await flush();
    assert.deepEqual(calls.probed, ['thu-qing']);

    const disconnectBtn = container.queryAll(n => n.dataset?.action === 'host-toggle' && n.dataset.alias === 'thu-qing')[0];
    assert.ok(disconnectBtn);
    disconnectBtn.click();
    await flush();
    assert.deepEqual(calls.disconnected, ['thu-qing']);
    assert.equal(panel.getState().overlayOpen, false);

    const unconnectedChip = container.queryAll(n => n.dataset?.action === 'host-toggle' && n.dataset.alias === 'thu-ming')[0];
    assert.ok(unconnectedChip);
    unconnectedChip.click();
    await flush();
    assert.deepEqual(calls.connected, ['thu-ming']);
    assert.equal(panel.getState().overlayOpen, false);

    // + 添加 SSH ↗ opens dedicated popup (never full overlay)
    const addSshBtn = container.queryAll(n => n.dataset?.action === 'ssh-wizard')[0];
    addSshBtn.click();
    assert.equal(calls.external.length, 1);
    assert.equal(calls.external[0].url, 'http://127.0.0.1:8765/ssh/setup');
    assert.equal(calls.external[0].opts?.popup, true);
    assert.equal(calls.external[0].opts?.allowOpener, true);
    assert.equal(panel.getState().overlayOpen, false);

    // Slim circuit sync strip syncs in place without opening overlay
    const syncBtn = container.queryAll(n => n.dataset?.action === 'sync-circuit')[0];
    syncBtn.click();
    await flush();
    assert.equal(calls.synced.length, 1);
    assert.equal(panel.getState().overlayOpen, false);

    // Legacy aliases normalize cleanly: quickstart -> hosts, direct -> overview
    panel.setPage('quickstart');
    assert.equal(panel.getState().activePage, 'hosts');
    panel.setPage('direct');
    assert.equal(panel.getState().activePage, 'overview');

    // Tab 2 (仿真历史): inspect run inline, open standalone AI report directly, open waveforms directly, cancel active run
    const readyToggle = container.queryAll(n => n.dataset?.action === 'run-toggle' && n.dataset.runId === 'sim-ready')[0];
    readyToggle.click();
    await flush();
    assert.deepEqual(calls.inspected, ['sim-ready']);

    const repBtns = container.queryAll(n => n.dataset?.action === 'run-report');
    repBtns[0].click(); // sim-ready already has report -> opens standalone HTML directly
    assert.equal(calls.external.at(-1).url, 'http://127.0.0.1:8765/api/direct/runs/sim-ready/ai-report.html?token=tok');
    assert.equal(panel.getState().overlayOpen, false);

    repBtns[1].click(); // sim-live has no report yet -> generates fast report then opens standalone HTML
    await flush();
    assert.deepEqual(calls.fastReports, ['sim-live']);
    assert.equal(calls.external.at(-1).url, 'http://127.0.0.1:8765/api/direct/runs/sim-live/ai-report.html?token=tok');
    assert.equal(panel.getState().overlayOpen, false);

    container.queryAll(n => n.dataset?.action === 'run-waveforms')[0].click();
    assert.equal(calls.waveforms.length, 1);
    assert.equal(calls.waveforms[0].rid, 'sim-ready');

    container.queryAll(n => n.dataset?.action === 'run-cancel')[0].click();
    await flush();
    assert.deepEqual(calls.runActions, [{ runId: 'sim-live', op: 'cancel' }]);
    assert.equal(panel.getState().overlayOpen, false);

    // Popup ssh.updated message refreshes cleanly without crashing
    win.emit('message', { origin: 'http://127.0.0.1:8765', data: { type: 'spiceowl.ssh.updated' } });
    await flush();
  } finally {
    panel.destroy();
  }
});
