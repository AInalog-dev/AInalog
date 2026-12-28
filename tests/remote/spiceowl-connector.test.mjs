import { buildAssistanceDraft, composeAgentMessage } from '../../apps/web/remote/ai/protocol.js';
import { MCP_ACCESS_META, normalizeMcpAccessMode } from '../../apps/web/remote/ai/helpers.js';
import {
  buildSanitizedSimulationView,
  detectExternalModelDeps,
  hasPrivatePaths,
  inferImportedCellKind,
} from '../../apps/web/studio/import-actions.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SPICEOWL_DEFAULT_BASE,
  isLoopbackSpiceOwlUrl,
  isRemoteSpiceOwlUrl,
  isAllowedSpiceOwlUrl,
  deriveSpiceOwlUserPort,
  resolveRemoteSpiceOwlUrl,
  probeSpiceOwlConnector,
  wakeSpiceOwlConnector,
  pairSpiceOwlConnector,
  pairRemoteSpiceOwlServer,
  saveSpiceOwlSession,
  loadSpiceOwlSession,
  clearSpiceOwlSession,
  createSpiceOwlConnectorManager,
} from '../../apps/web/remote/spiceowl-connector.js';
import {
  createSpiceOwlAdapter,
  normalizeSpiceOwlWaveformCatalog,
} from '../../apps/web/remote/spiceowl-adapter.js';
import {
  buildChipDockContextPrefix,
  mapSpiceOwlEventToCoDesign,
  mapSpiceOwlUiPatchToCoDesign,
  mountSpiceOwlAiPanel,
  shortBackendName,
} from '../../apps/web/remote/spiceowl-ai.js';
import { createLiveCoDesignSync } from '../../modules/workspace/live-sync.js';

function makePopupFixture({ baseUrl = SPICEOWL_DEFAULT_BASE, blocked = false } = {}) {
  let listener = null;
  const timers = new Map();
  let nextId = 0;
  const popup = { closed: false, close() { this.closed = true; } };
  const win = {
    location: { origin: 'https://ainalog-dev.github.io' },
    addEventListener(type, fn) { if (type === 'message') listener = fn; },
    removeEventListener(type, fn) { if (type === 'message' && listener === fn) listener = null; },
    open(url) { win.opened = url; return blocked ? null : popup; },
    setTimeout(fn) { timers.set(++nextId, fn); return nextId; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn) { timers.set(++nextId, fn); return nextId; },
    clearInterval(id) { timers.delete(id); },
  };
  const send = (data, override = {}) => listener?.({
    origin: baseUrl,
    source: popup,
    data,
    ...override,
  });
  return { win, popup, timers, send };
}

test('isLoopbackSpiceOwlUrl validates loopback HTTP origins strictly', () => {
  assert.equal(isLoopbackSpiceOwlUrl('http://127.0.0.1:8765'), true);
  assert.equal(isLoopbackSpiceOwlUrl('http://localhost:18765'), true);
  assert.equal(isLoopbackSpiceOwlUrl('https://127.0.0.1:8765'), false);
  assert.equal(isLoopbackSpiceOwlUrl('http://evil.example:8765'), false);
  assert.equal(isLoopbackSpiceOwlUrl('http://127.0.0.1:8765/extra'), false);
  assert.equal(isLoopbackSpiceOwlUrl('http://user:pass@127.0.0.1:8765'), false);
});

test('isRemoteSpiceOwlUrl and resolveRemoteSpiceOwlUrl validate remote origins and user@host ports strictly', () => {
  assert.equal(isRemoteSpiceOwlUrl('http://10.0.0.5:8765'), true);
  assert.equal(isRemoteSpiceOwlUrl('https://eda.example.com'), true);
  assert.equal(isRemoteSpiceOwlUrl('https://eda.example.com/'), true);
  assert.equal(isRemoteSpiceOwlUrl('https://eda.example.com/extra'), false);
  assert.equal(isRemoteSpiceOwlUrl('https://user:pass@eda.example.com'), false);
  assert.equal(isRemoteSpiceOwlUrl('https://eda.example.com?token=1'), false);
  assert.equal(isRemoteSpiceOwlUrl('https://eda.example.com#frag'), false);
  assert.equal(isRemoteSpiceOwlUrl('http://10.0.0.5:0'), false);
  assert.equal(isRemoteSpiceOwlUrl('javascript:alert(1)'), false);
  assert.equal(isRemoteSpiceOwlUrl('file:///etc/passwd'), false);
  assert.equal(isRemoteSpiceOwlUrl('ftp://eda.example.com'), false);

  assert.equal(isAllowedSpiceOwlUrl('http://127.0.0.1:8765'), true);
  assert.equal(isAllowedSpiceOwlUrl('https://eda.example.com'), true);
  assert.equal(isAllowedSpiceOwlUrl('https://eda.example.com/extra'), false);
  assert.equal(isAllowedSpiceOwlUrl('javascript:alert(1)'), false);

  const alicePort = deriveSpiceOwlUserPort('alice');
  assert.ok(alicePort >= 18800 && alicePort < 27800);
  assert.equal(resolveRemoteSpiceOwlUrl('alice@10.0.0.5'), `http://10.0.0.5:${alicePort}`);
  assert.equal(resolveRemoteSpiceOwlUrl('10.0.0.5'), 'http://10.0.0.5:8765');
  assert.equal(resolveRemoteSpiceOwlUrl('https://eda.example.com/'), 'https://eda.example.com');
  assert.equal(resolveRemoteSpiceOwlUrl('https://eda.example.com/extra'), '');
  assert.equal(resolveRemoteSpiceOwlUrl('alice@10.0.0.5/extra'), '');
});

test('probeSpiceOwlConnector detects primary 8765 and Windows fallback 18765 ports', async () => {
  const healthOk = (port) => ({
    ok: true,
    json: async () => ({
      ok: true,
      product: 'spiceowl',
      connector: true,
      version: '0.3.0a1',
      port,
      capabilities: { ssh_setup: true, embed: true, acp: true, mcp_server: true },
    }),
  });
  const primary = await probeSpiceOwlConnector({
    fetcher: async (url) => (url === 'http://127.0.0.1:8765/health' ? healthOk(8765) : { ok: false }),
  });
  assert.equal(primary?.ready, true);
  assert.equal(primary?.baseUrl, 'http://127.0.0.1:8765');
  assert.equal(primary?.version, '0.3.0a1');

  const fallback = await probeSpiceOwlConnector({
    fetcher: async (url) => (url === 'http://127.0.0.1:18765/health' ? healthOk(18765) : Promise.reject(Error('refused'))),
  });
  assert.equal(fallback?.ready, true);
  assert.equal(fallback?.baseUrl, 'http://127.0.0.1:18765');
  assert.equal(fallback?.port, 18765);

  const foreign = await probeSpiceOwlConnector({
    fetcher: async () => ({ ok: true, json: async () => ({ ok: true, product: 'other' }) }),
  });
  assert.equal(foreign, null);
});

test('wakeSpiceOwlConnector triggers spiceowl://start and polls cleanly', async () => {
  let iframeSrc = '';
  let calls = 0;
  const fakeWin = {
    document: {
      createElement: () => ({ style: {}, setAttribute() {}, remove() {}, set src(v) { iframeSrc = v; } }),
      body: { append() {} },
    },
    setTimeout: (fn) => fn(),
  };
  const woken = await wakeSpiceOwlConnector({
    win: fakeWin,
    ports: [8765],
    timeout: 250,
    interval: 10,
    fetcher: async () => {
      calls++;
      if (calls >= 2) {
        return { ok: true, json: async () => ({ ok: true, product: 'spiceowl', port: 8765, version: '0.3.0a1' }) };
      }
      throw Error('not up yet');
    },
  });
  assert.equal(iframeSrc, 'spiceowl://start');
  assert.equal(woken.status, 'ready');
  assert.equal(woken.alreadyRunning, false);
  assert.equal(woken.info?.baseUrl, 'http://127.0.0.1:8765');
});

test('pairSpiceOwlConnector enforces exact popup origin/source and resolves token', async () => {
  const f = makePopupFixture();
  const flow = pairSpiceOwlConnector({ win: f.win, baseUrl: SPICEOWL_DEFAULT_BASE });
  assert.equal(f.win.opened, 'http://127.0.0.1:8765/connect?origin=https%3A%2F%2Fainalog-dev.github.io');

  // Untrusted origin / wrong source are ignored
  f.send({ type: 'spiceowl.connector.authorized', token: 'evil_token_1234567890123456' }, { origin: 'https://evil.example' });
  f.send({ type: 'spiceowl.connector.authorized', token: 'evil_token_1234567890123456' }, { source: {} });

  const validToken = 'spw_token_0123456789abcdef';
  f.send({
    type: 'spiceowl.connector.authorized',
    token: validToken,
    baseUrl: 'http://127.0.0.1:8765',
    version: '0.3.0a1',
    capabilities: { acp: true, embed: true },
  });
  const grant = await flow.result;
  assert.equal(grant.baseUrl, 'http://127.0.0.1:8765');
  assert.equal(grant.token, validToken);
  assert.equal(grant.capabilities.acp, true);
  assert.equal(f.popup.closed, true);
  assert.equal(f.timers.size, 0);

  const blocked = makePopupFixture({ blocked: true });
  await assert.rejects(pairSpiceOwlConnector({ win: blocked.win }).result, /阻止/);
});

test('session persistence stores only validated local or remote SpiceOwl grants', () => {
  const map = new Map();
  const storage = { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) };
  assert.equal(saveSpiceOwlSession({ baseUrl: 'http://127.0.0.1:8765', token: 'spw_tok_1234567890abcdef', version: '0.3.0a1' }, storage), true);
  const loadedLocal = loadSpiceOwlSession(storage);
  assert.equal(loadedLocal?.baseUrl, 'http://127.0.0.1:8765');
  assert.equal(loadedLocal?.token, 'spw_tok_1234567890abcdef');

  assert.equal(saveSpiceOwlSession({ baseUrl: 'https://eda.example.com/', token: 'spw_tok_1234567890abcdef', version: '0.3.0a1' }, storage), true);
  const loadedRemote = loadSpiceOwlSession(storage);
  assert.equal(loadedRemote?.baseUrl, 'https://eda.example.com');
  assert.equal(loadedRemote?.token, 'spw_tok_1234567890abcdef');

  for (const bad of [
    { baseUrl: 'javascript:alert(1)', token: 'spw_tok_1234567890abcdef' },
    { baseUrl: 'file:///etc/passwd', token: 'spw_tok_1234567890abcdef' },
    { baseUrl: 'ftp://eda.example.com', token: 'spw_tok_1234567890abcdef' },
    { baseUrl: 'https://user:pass@eda.example.com', token: 'spw_tok_1234567890abcdef' },
    { baseUrl: 'https://eda.example.com/extra', token: 'spw_tok_1234567890abcdef' },
    { baseUrl: 'https://eda.example.com?x=1', token: 'spw_tok_1234567890abcdef' },
    { baseUrl: 'https://eda.example.com#frag', token: 'spw_tok_1234567890abcdef' },
    { baseUrl: 'http://10.0.0.5:0', token: 'spw_tok_1234567890abcdef' },
    { baseUrl: 'http://127.0.0.1:8765', token: 'too-short' },
    { baseUrl: 'http://127.0.0.1:8765', token: 'invalid token with spaces' },
  ]) {
    assert.equal(saveSpiceOwlSession(bad, storage), false, JSON.stringify(bad));
  }
  // Rejected writes must not clobber the valid persisted session.
  assert.equal(loadSpiceOwlSession(storage)?.baseUrl, 'https://eda.example.com');

  clearSpiceOwlSession(storage);
  assert.equal(loadSpiceOwlSession(storage), null);
});

test('createSpiceOwlConnectorManager and createSpiceOwlAdapter route simulation, SSH import, and waveforms directly to SpiceOwl Connector', async () => {
  const f = makePopupFixture();
  const map = new Map();
  const storage = { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) };
  const requests = [];
  const token = 'spw_direct_token_9876543210';

  const fetcher = async (url, init = {}) => {
    requests.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
    const path = new URL(url).pathname + new URL(url).search;
    const okJson = (data) => ({ ok: true, status: 200, text: async () => JSON.stringify(data), json: async () => data });
    if (path === '/health') return okJson({ ok: true, product: 'spiceowl', connector: true, port: 8765, version: '0.3.0a1', capabilities: { acp: true, embed: true, ssh_setup: true } });
    if (path === '/api/hosts') return okJson({ hosts: [{ host_id: 'eda1', label: 'EDA-01', ssh_target: 'eda1', status: 'ready', tools: [{ name: 'spectre' }] }] });
    if (path === '/api/direct/runs') return okJson({ runs: [{ run_id: 'run-42', status: 'collected', simulator: 'spectre', host_id: 'eda1', cell_name: 'five_t_ota', has_waveforms: true }] });
    if (path === '/api/wizard/status') return okJson({ ssh_aliases: [{ alias: 'eda1', hostname: '10.0.0.5' }] });
    if (path === '/api/direct/watch-events') return okJson({ events: [{ event_id: 'ev1', state: 'unread', summary: 'queue wait' }] });
    if (path === '/api/direct/watch-script') return okJson({ script: { config: { enabled: true }, sha256: 'abc', rules: [{}] } });
    if (path === '/api/library/circuitgit-entry' && (init.method || 'GET') === 'GET') return okJson({ active: false, entry: null });
    if (path === '/api/library/circuitgit-entry' && init.method === 'POST') return okJson({ active: true, entry: JSON.parse(init.body) });
    if (path === '/api/direct/watch-script/config' && (init.method === 'POST' || init.method === 'PUT')) return okJson({ script: { config: { enabled: false }, sha256: 'def' } });
    if (path === '/api/direct/runs/run-42/waveforms?allow_remote=0') {
      return okJson({
        datasets: [
          { name: 'tran.tran', analysis: 'tran', x_min: 0, x_max: 1e-6, signals: ['vout', { name: 'I(V0)', unit: 'A' }] },
          { name: 'ac.ac', x_min: 1, x_max: 1e9, signals: ['vout'] },
          { name: 'noise.noise', x_min: 1, x_max: 1e8, signals: ['in'] },
          { name: 'dcOp.dc', signals: ['M1:id'] },
        ],
      });
    }
    if (path === '/api/direct/runs/run-42/waveforms/query' && init.method === 'POST') {
      return okJson({ x: [0, 1e-6], signals: { vout: [0.9, 1.1] }, x_name: 'time', x_unit: 's' });
    }
    if (path === '/api/library/ssh-browse') return okJson({ path: '/work', entries: [{ name: 'ota.scs', kind: 'file' }] });
    if (path === '/api/library/ssh-export-schematic') return okJson({ file_name: 'ota.scs', text: '// rnl', rnl_applied: true });
    return { ok: false, status: 404, text: async () => JSON.stringify({ error: { message: 'not found' } }) };
  };

  const mgr = createSpiceOwlConnectorManager({ win: f.win, fetcher, storage, ports: [8765] });
  const adapter = createSpiceOwlAdapter({ spiceowlConnector: mgr, win: f.win });
  assert.equal(adapter.isConnected(), false);

  const connectPromise = mgr.connect({ baseUrl: SPICEOWL_DEFAULT_BASE });
  f.send({ type: 'spiceowl.connector.authorized', token, baseUrl: SPICEOWL_DEFAULT_BASE, version: '0.3.0a1', capabilities: { acp: true, embed: true } });
  await connectPromise;
  assert.equal(adapter.isConnected(), true);
  assert.equal(adapter.isDirectConnector(), true);

  const summary = await adapter.summary();
  assert.equal(summary.hosts_count, 1);
  assert.equal(summary.runs.length, 1);
  assert.equal(summary.ssh_alias_count, 1);
  assert.equal(summary.watch.enabled, true);
  assert.equal(summary.watch.script_sha256, 'abc');
  assert.equal(summary.watch.rules_count, 1);
  assert.equal(summary.watch.unread_events, 1);
  assert.equal(summary.standalone_url, 'http://127.0.0.1:8765');
  assert.match(summary.url, /^http:\/\/127\.0\.0\.1:8765\/\?embed=1&source=circuitgit&parent_origin=https%3A%2F%2Fainalog-dev\.github\.io#direct$/);

  const synced = await adapter.syncCircuit({ file_name: 'five-t-ota.scs', netlist_text: 'simulator lang=spectre\n' });
  assert.equal(synced.active, true);
  assert.equal(synced.entry.file_name, 'five-t-ota.scs');

  const toggled = await adapter.watchToggle(false, 'pause');
  assert.equal(toggled.enabled, false);

  const cat = await adapter.waveformCatalog('run-42');
  assert.equal(cat.signals.length, 5);
  assert.equal(cat.signals[0].id, 'tran.tran::vout');
  assert.equal(cat.signals[1].quantity, 'current');
  assert.equal(cat.signals[2].analysis, 'ac');
  assert.equal(cat.signals[3].analysis, 'noise');
  assert.equal(cat.signals[4].analysis, 'dc_op');

  const winData = await adapter.waveformWindow({ runId: 'run-42', dataset: 'tran.tran', signals: ['vout'] });
  assert.deepEqual(winData.signals.vout, [0.9, 1.1]);

  const aliases = await mgr.listSshAliases();
  assert.equal(aliases.aliases[0].alias, 'eda1');
  const browsed = await mgr.browseRemoteNetlists({ ssh_target: 'eda1', path: '/work' });
  assert.equal(browsed.entries[0].name, 'ota.scs');
  const exported = await mgr.exportRemoteSchematic({ ssh_target: 'eda1', path: '/work/lib/ota' });
  assert.equal(exported.rnl_applied, true);

  // Every authenticated call carried both Bearer and X-SpiceOwl-Token
  const authed = requests.filter(r => !r.url.endsWith('/health'));
  assert.ok(authed.length >= 8);
  for (const r of authed) {
    assert.equal(r.headers.Authorization, `Bearer ${token}`);
    assert.equal(r.headers['X-SpiceOwl-Token'], token);
  }

  mgr.disconnect();
  assert.equal(adapter.isConnected(), false);
  assert.equal(loadSpiceOwlSession(storage), null);
});

test('normalizeSpiceOwlWaveformCatalog maps datasets cleanly', () => {
  const cat = normalizeSpiceOwlWaveformCatalog('r1', {
    datasets: [{ name: 'ac.ac', x_min: 10, x_max: 1e9, signals: ['vout', 'I(M1:d)'] }],
  });
  assert.equal(cat.run_id, 'r1');
  assert.equal(cat.signals[0].analysis, 'ac');
  assert.equal(cat.signals[0].label, 'V(vout)');
  assert.equal(cat.signals[1].quantity, 'current');
});

test('mapSpiceOwlEventToCoDesign and mapSpiceOwlUiPatchToCoDesign translate live AI edits across schematic, simulation, and waveforms', () => {
  const editEv = mapSpiceOwlEventToCoDesign({
    method: 'item/completed',
    params: { item: { type: 'fileChange', changes: [{ kind: 'edit', path: '/work/five-t-ota.scs' }] } },
  });
  assert.equal(editEv?.kind, 'schematic_edit');
  assert.equal(editEv?.changes?.[0]?.target, 'five-t-ota.scs');

  const cfgEv = mapSpiceOwlEventToCoDesign({
    method: 'tool/result',
    params: { tool: 'spiceowl_ui_configure', success: true, result: { ok: true } },
  });
  assert.equal(cfgEv?.kind, 'sim_config_edit');

  const donePatch = mapSpiceOwlUiPatchToCoDesign({
    kind: 'direct_run_updated',
    payload: { run_id: 'run-99', status: 'collected', has_waveforms: true },
  });
  assert.equal(donePatch?.kind, 'sim_run_done');
  assert.equal(donePatch?.waveforms?.run_id, 'run-99');
});

test('mountSpiceOwlAiPanel offers ACP/MCP mode toggle without standalone MCP install button and sends { backend } on connect', async () => {
  function makeNode(tag, doc) {
    const classes = new Set();
    const attrs = new Map();
    const n = {
      tagName: String(tag).toUpperCase(),
      ownerDocument: doc,
      children: [],
      parentNode: null,
      dataset: {},
      hidden: false,
      disabled: false,
      value: '',
      textContent: '',
      innerHTML: '',
      type: '',
      title: '',
      placeholder: '',
      rows: 2,
      options: [],
      classList: {
        add(...xs) { xs.forEach(x => classes.add(x)); },
        remove(...xs) { xs.forEach(x => classes.delete(x)); },
        toggle(x, f) { if (f === undefined ? !classes.has(x) : f) classes.add(x); else classes.delete(x); },
        contains(x) { return classes.has(x); },
      },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(x => classes.add(x)); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...items) {
        for (const it of items) {
          if (!it) continue;
          it.parentNode = n;
          n.children.push(it);
          if (n.tagName === 'SELECT' && it.tagName === 'OPTION') n.options.push(it);
        }
      },
      replaceChildren(...items) {
        n.children = [];
        if (n.tagName === 'SELECT') n.options = [];
        n.append(...items);
      },
      remove() { n.parentNode = null; },
      addEventListener() {},
      removeEventListener() {},
      click() { if (typeof n.onclick === 'function') n.onclick({ target: n }); },
      queryAll(pred, out = []) {
        if (pred(n)) out.push(n);
        for (const c of n.children) if (typeof c.queryAll === 'function') c.queryAll(pred, out);
        return out;
      },
    };
    return n;
  }
  const win = { location: { origin: 'https://ainalog-dev.github.io' } };
  const doc = {
    defaultView: win,
    createElement(tag) { return makeNode(tag, doc); },
  };
  const container = doc.createElement('div');
  const calls = [];
  let configured = false;
  let failResume = false;
  let threadCounter = 1;
  let activeThreadId = 'th-1';
  let permissionMode = 'safe';
  let mcpAccessMode = 'read_only';
  const makeMcpPayload = () => ({
    schema: 'spiceowl.mcp-setup.v1',
    enabled: true,
    mcp_url: 'http://127.0.0.1:8765/mcp',
    mcp_access_mode: mcpAccessMode,
    mcp_access_modes: ['read_only', 'read_write'],
    writes_allowed: mcpAccessMode === 'read_write',
    tool_count: 18,
    clients: {
      codex: {
        configured,
        can_install: true,
        can_launch_app: true,
        desktop_app_name: 'Codex',
        config_path: '~/.codex/config.toml',
        config_snippet: '[mcp_servers.spiceowl]\nurl = "http://127.0.0.1:8765/mcp"',
      },
    },
  });
  const connector = {
    getClient: () => ({
      baseUrl: 'http://127.0.0.1:8765',
      sseUrl: p => 'http://127.0.0.1:8765' + p,
      async request(path, opts = {}) {
        calls.push({ path, method: opts.method || 'GET', body: opts.body || null });
        if (path === '/api/codex/status') {
          return { connected: true, state: 'ready', active_backend: 'codex', thread_id: activeThreadId, permission_mode: permissionMode };
        }
        if (path === '/api/codex/backends') {
          return {
            active_backend: 'codex',
            backends: [
              { id: 'codex', label: 'Codex（原生）', installed: true },
              { id: 'claude', label: 'Claude Code (ACP)', installed: true },
              { id: 'opencode', label: 'OpenCode (ACP · DeepSeek / GLM / 通用)', installed: true },
            ],
          };
        }
        if (path === '/api/codex/models') {
          return {
            default_model: 'gpt-5.4',
            models: [
              { id: 'gpt-5.4', displayName: 'GPT-5.4', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'] },
              { id: 'o4-mini', displayName: 'o4-mini', supportedReasoningEfforts: ['low', 'medium', 'high'] },
            ],
          };
        }
        if (path === '/api/codex/auth') {
          return { account: { account_type: 'chatgpt', plan_type: 'Pro' } };
        }
        if (path === '/api/codex/thread') {
          threadCounter += 1;
          activeThreadId = `th-${threadCounter}`;
          return { thread_id: activeThreadId };
        }
        if (path === '/api/codex/thread-select') {
          if (failResume) throw Error('session/load timeout');
          activeThreadId = opts.body?.thread_id || activeThreadId;
          return { thread_id: activeThreadId, state: 'ready', resumed: true };
        }
        if (path === '/api/codex/permission') {
          permissionMode = opts.body?.permission_mode || permissionMode;
          return { permission_mode: permissionMode };
        }
        if (path === '/api/codex/message') {
          return { ok: true, turn_id: 'turn-1' };
        }
        if (path === '/api/mcp/status') return makeMcpPayload();
        if (path === '/api/mcp/access') {
          mcpAccessMode = opts.body?.mcp_access_mode || mcpAccessMode;
          return { ok: true, mcp_access_mode: mcpAccessMode, writes_allowed: mcpAccessMode === 'read_write', setup: makeMcpPayload() };
        }
        if (path === '/api/mcp/install') {
          assert.deepEqual(opts.body, { backend: 'codex' });
          configured = true;
          return { ok: true, setup: makeMcpPayload() };
        }
        if (path === '/api/mcp/uninstall') {
          assert.deepEqual(opts.body, { backend: 'codex' });
          configured = false;
          return { ok: true, setup: makeMcpPayload() };
        }
        return {};
      },
    }),
  };

  const storeMap = new Map();
  const fakeStorage = {
    getItem: k => storeMap.get(k) ?? null,
    setItem: (k, v) => storeMap.set(k, String(v)),
    removeItem: k => storeMap.delete(k),
  };
  const panel = mountSpiceOwlAiPanel(container, { connector, storage: fakeStorage });
  const flush = () => new Promise(r => setTimeout(r, 0));
  await flush();
  await flush();

  // Compact mode: no standalone "安装 MCP" button, settings drawer hidden until ⚙ clicked
  assert.equal(panel.getConnectMode(), 'acp');
  assert.equal(container.queryAll(n => n.tagName === 'BUTTON' && /安装\s*MCP/.test(n.textContent)).length, 0);
  assert.equal(shortBackendName({ id: 'custom_x', label: 'MyAgent (ACP · Local)' }), 'MyAgent');

  // Open Settings drawer (⚙): clean backend names, Model + Reasoning Effort + Permission controls
  const gearBtn = container.queryAll(n => n.dataset?.action === 'toggle-settings')[0];
  assert.ok(gearBtn);
  gearBtn.click();
  const bkSelect = container.queryAll(n => n.dataset?.control === 'settings-backend')[0];
  assert.ok(bkSelect);
  assert.deepEqual(bkSelect.options.map(o => o.textContent), ['Codex', 'Claude Code', 'OpenCode']);

  const modelSel = container.queryAll(n => n.dataset?.control === 'settings-model')[0];
  const effortSel = container.queryAll(n => n.dataset?.control === 'settings-effort')[0];
  assert.ok(modelSel && effortSel);
  assert.ok(modelSel.options.some(o => o.value === 'gpt-5.4'));
  modelSel.value = 'o4-mini';
  modelSel.onchange();
  const effortSel2 = container.queryAll(n => n.dataset?.control === 'settings-effort')[0];
  effortSel2.value = 'high';
  effortSel2.onchange();
  assert.equal(panel.getSelection().model, 'o4-mini');
  assert.equal(panel.getSelection().reasoningEffort, 'high');

  // Permission switch to supervised
  const supBtn = container.queryAll(n => n.dataset?.action === 'set-permission' && n.dataset.permission === 'supervised')[0];
  supBtn.click();
  await flush();
  assert.ok(calls.some(c => c.path === '/api/codex/permission' && c.body?.permission_mode === 'supervised'));

  // Send message carries selected model + reasoning_effort
  const textarea = container.queryAll(n => n.tagName === 'TEXTAREA')[0];
  const form = container.queryAll(n => n.tagName === 'FORM')[0];
  textarea.value = '检查 5T-OTA 的噪声和相位裕度';
  await form.onsubmit({ preventDefault() {} });
  const msgCall = calls.find(c => c.path === '/api/codex/message');
  assert.equal(msgCall?.body?.model, 'o4-mini');
  assert.equal(msgCall?.body?.reasoning_effort, 'high');
  assert.equal(msgCall?.body?.thread_id, 'th-1');

  // Once turn settles, New conversation creates th-2 and retains th-1 in Conversation Manager
  await panel.refresh();
  const newBtn = container.queryAll(n => n.dataset?.action === 'new-thread')[0];
  newBtn.click();
  await flush();
  assert.equal(panel.getSelection().threadId, 'th-2');
  assert.equal(panel.getSelection().threadsCount, 2);

  // Expanded workstation mode shows inline Model/Effort + focused right sidebar (Conversations + Trajectory, NO agent backend list)
  panel.setDensityForTest(820, 620);
  assert.equal(panel.getDensity(), 'expanded');
  const aside = container.queryAll(n => n.tagName === 'ASIDE')[0];
  assert.equal(aside.hidden, false);
  const asideHeadings = aside.queryAll(n => n.tagName === 'H4').map(n => n.textContent);
  assert.ok(asideHeadings.some(h => h.includes('对话管理')));
  assert.ok(asideHeadings.some(h => h.includes('实时协同轨迹')));
  assert.equal(asideHeadings.some(h => /Agent\s*后端/.test(h)), false);

  // Clicking historical thread th-1 in sidebar switches AND resumes it natively (NEVER read-only!)
  const oldThreadBtn = aside.queryAll(n => n.dataset?.action === 'select-thread' && n.dataset.threadId === 'th-1')[0];
  assert.ok(oldThreadBtn);
  failResume = true;
  const beforeResume = calls.length;
  oldThreadBtn.click();
  await flush();
  textarea.value = '未发送的消息';
  await form.onsubmit({ preventDefault() {} });
  assert.equal(textarea.value, '未发送的消息');
  assert.equal(panel.getSelection().threadId, 'th-1');
  assert.equal(activeThreadId, 'th-2');
  assert.ok(!calls.slice(beforeResume).some(c => ['/api/codex/thread', '/api/codex/message'].includes(c.path)));
  failResume = false;
  oldThreadBtn.click();
  await flush();
  assert.equal(panel.getSelection().threadId, 'th-1');
  assert.equal(textarea.disabled, false);
  assert.ok(calls.some(c => c.path === '/api/codex/thread-select' && c.body?.thread_id === 'th-1'));

  // Continuing on historical thread th-1 works directly and persists to localStorage
  textarea.value = '继续优化 M1/M2 尺寸';
  await form.onsubmit({ preventDefault() {} });
  assert.ok(calls.some(c => c.path === '/api/codex/message' && c.body?.thread_id === 'th-1' && c.body?.text?.includes('继续优化')));
  await panel.refresh();

  // Deleting the currently active new thread th-2 returns cleanly to th-1
  const th2Btn = aside.queryAll(n => n.dataset?.action === 'select-thread' && n.dataset.threadId === 'th-2')[0];
  th2Btn.click();
  await flush();
  assert.equal(panel.getSelection().threadId, 'th-2');
  const delTh2 = aside.queryAll(n => n.dataset?.action === 'delete-thread' && n.dataset.threadId === 'th-2')[0];
  assert.ok(delTh2);
  delTh2.click();
  await flush();
  assert.equal(panel.getSelection().threadId, 'th-1');
  assert.equal(panel.getSelection().threadsCount, 1);
  assert.ok(storeMap.size >= 1);

  // Switch to MCP protocol mode & test connect / disconnect + execution permission controls
  const mcpBtn = container.queryAll(n => n.dataset?.mode === 'mcp')[0];
  mcpBtn.click();
  assert.equal(panel.getConnectMode(), 'mcp');

  // In MCP mode, settings drawer hides model/effort and renders the clean 2-tier MCP access toggle (read_only / read_write)
  const settingsDrawerEl = container.queryAll(n => n.className?.includes('cg-so-ai-settings-drawer'))[0];
  assert.equal(settingsDrawerEl.queryAll(n => n.dataset?.control === 'settings-model').length, 0);
  assert.equal(settingsDrawerEl.queryAll(n => n.dataset?.control === 'settings-effort').length, 0);
  assert.equal(settingsDrawerEl.queryAll(n => n.dataset?.action === 'set-mcp-access').length, 2);
  assert.equal(settingsDrawerEl.queryAll(n => n.dataset?.action === 'set-permission').length, 0);

  // Even with settings closed, MCP view itself renders the 2-tier MCP access toggle (no 3-tier full_access confirm)
  gearBtn.click();
  assert.equal(settingsDrawerEl.hidden, true);
  const mcpViewEl = container.queryAll(n => n.className?.includes('cg-so-ai-mcp-view'))[0];
  assert.equal(mcpViewEl.hidden, false);
  const mcpRwBtn = mcpViewEl.queryAll(n => n.dataset?.action === 'set-mcp-access' && n.dataset.mcpAccess === 'read_write')[0];
  assert.ok(mcpRwBtn);
  mcpRwBtn.click();
  await flush();
  assert.ok(calls.some(c => c.path === '/api/mcp/access' && c.body?.mcp_access_mode === 'read_write'));
  assert.equal(mcpViewEl.queryAll(n => n.dataset?.action === 'confirm-full-access').length, 0);
  const mcpRoBtn = mcpViewEl.queryAll(n => n.dataset?.action === 'set-mcp-access' && n.dataset.mcpAccess === 'read_only')[0];
  assert.ok(mcpRoBtn);
  mcpRoBtn.click();
  await flush();
  assert.ok(calls.some(c => c.path === '/api/mcp/access' && c.body?.mcp_access_mode === 'read_only'));

  const connectMcpBtn = container.queryAll(n => n.dataset?.action === 'mcp-connect')[0];
  connectMcpBtn.click();
  await flush();
  assert.ok(calls.some(c => c.path === '/api/mcp/install' && c.body?.backend === 'codex'));

  const disconnectMcpBtn = container.queryAll(n => n.dataset?.action === 'mcp-disconnect')[0];
  disconnectMcpBtn.click();
  await flush();
  assert.ok(calls.some(c => c.path === '/api/mcp/uninstall' && c.body?.backend === 'codex'));

  // Switching back to ACP clears MCP view so stale controls don't remain
  const acpBtn = container.queryAll(n => n.dataset?.mode === 'acp')[0];
  acpBtn.click();
  assert.equal(panel.getConnectMode(), 'acp');
  assert.equal(mcpViewEl.children.length, 0);

  panel.destroy();
});

test('mapSpiceOwlUiPatchToCoDesign extracts full library_open RNL payload, chipdock_action, ui_configure netlist, and direct_run_updated state', () => {
  const libPatch = mapSpiceOwlUiPatchToCoDesign({
    revision: 7,
    kind: 'library_open',
    payload: {
      host_id: 'thu-qing',
      ssh_target: 'thu-qing',
      mode: 'schematic',
      payload: {
        text: '// Exported from Cadence Virtuoso schematic\n// @RNL(type="header") { @VERSION("0.4"); @USE-PACKAGE(name="rnl-std-all", version="0.4") }\nsimulator lang=spectre\nR1 (a b) resistor r=1k\n',
        file_name: 'tb_const_gain_amplifier.scs',
        lib_name: '2026_PIPETISAR_RESEARCH4',
        cell_name: 'tb_const_gain_amplifier',
        view_name: 'schematic',
        remote_path: '/eda/2026_PIPELINE_28/tb_const_gain_amplifier/schematic',
        support_files: { 'amp.scs': 'subckt amp in out\nends amp\n' },
        rnl_applied: true,
        rnl_stats: { cells: 1, placed: 12, wires: 18 },
        maestro_applied: true,
      },
    },
  });
  assert.equal(libPatch?.kind, 'schematic_edit');
  assert.equal(libPatch?.meta?.reload_circuitgit_entry, undefined);
  assert.equal(libPatch?.meta?.import_rnl?.cell_name, 'tb_const_gain_amplifier');
  assert.equal(libPatch?.meta?.import_rnl?.lib_name, '2026_PIPETISAR_RESEARCH4');
  assert.equal(libPatch?.meta?.import_rnl?.rnl_applied, true);
  assert.equal(libPatch?.meta?.import_rnl?.ssh_target, 'thu-qing');
  assert.equal(libPatch.meta.import_rnl.text.split('\n')[1], '// @RNL(type="header") { @VERSION("0.4"); @USE-PACKAGE(name="rnl-std-all", version="0.4") }');

  // tool/result for spiceowl_library_open must NOT trigger stale reload_circuitgit_entry
  const toolEv = mapSpiceOwlEventToCoDesign({
    method: 'tool/result',
    params: { tool: 'spiceowl_library_open', success: true, result: { cell_name: 'tb_const_gain_amplifier' } },
  });
  assert.equal(toolEv?.kind, 'step_note');
  assert.equal(toolEv?.meta?.reload_circuitgit_entry, undefined);

  // chipdock_action maps switch_project/load_rnl/edit_design_vars -> schematic_edit,
  // open_waveforms -> waveform_focus, and focus_panel/set_dc_annotation/sync_to_sim -> workbench_action
  const swPatch = mapSpiceOwlUiPatchToCoDesign({
    kind: 'chipdock_action',
    payload: { operation: 'switch_project', project: '1g-adc' },
  });
  assert.equal(swPatch?.kind, 'schematic_edit');
  assert.equal(swPatch?.meta?.chipdock_action?.project, '1g-adc');

  const varPatch = mapSpiceOwlUiPatchToCoDesign({
    kind: 'chipdock_action',
    payload: { operation: 'edit_design_vars', edits: [{ name: 'W1', value: '16u' }] },
  });
  assert.equal(varPatch?.kind, 'schematic_edit');
  assert.equal(varPatch?.changes?.[0]?.param, 'W1');

  const wfPatch = mapSpiceOwlUiPatchToCoDesign({
    kind: 'chipdock_action',
    payload: { operation: 'open_waveforms', run_id: 'run-42', compare_prev: true },
  });
  assert.equal(wfPatch?.kind, 'waveform_focus');
  assert.equal(wfPatch?.waveforms?.run_id, 'run-42');

  const dcPatch = mapSpiceOwlUiPatchToCoDesign({
    kind: 'chipdock_action',
    payload: { operation: 'set_dc_annotation', enabled: true, preset: 'compact' },
  });
  assert.equal(dcPatch?.kind, 'workbench_action');
  assert.equal(dcPatch?.meta?.chipdock_action?.preset, 'compact');

  // ui_configure with netlist_text routes to schematic_edit apply_netlist
  const cfgNet = mapSpiceOwlUiPatchToCoDesign({
    kind: 'ui_configure',
    payload: { netlist_text: 'simulator lang=spectre\nR1 (in out) resistor r=2k\n', cell_name: 'amp' },
  });
  assert.equal(cfgNet?.kind, 'schematic_edit');
  assert.ok(cfgNet?.meta?.apply_netlist?.netlist_text.includes('r=2k'));

  // direct_run_updated respects `state` + `collection_phase === 'complete'`
  const runDone = mapSpiceOwlUiPatchToCoDesign({
    kind: 'direct_run_updated',
    payload: { run_id: 'tb_amp-01', state: 'completed', collection_phase: 'complete' },
  });
  assert.equal(runDone?.kind, 'sim_run_done');
  assert.equal(runDone?.waveforms?.run_id, 'tb_amp-01');
});

test('createLiveCoDesignSync dispatches workbench_action even while human is editing, while keeping schematic_edit conflict guard', () => {
  const wbEvents = [];
  const schEvents = [];
  const sync = createLiveCoDesignSync({ isHumanEditing: () => true });
  sync.onWorkbenchAction(ev => wbEvents.push(ev));
  sync.onSchematicStep(ev => schEvents.push(ev));

  sync.pushStep({ actor: 'ai', kind: 'workbench_action', title: '开启 DC 标注', meta: { chipdock_action: { operation: 'set_dc_annotation', enabled: true } } });
  assert.equal(wbEvents.length, 1);

  sync.pushStep({ actor: 'ai', kind: 'schematic_edit', title: '切换项目', meta: { chipdock_action: { operation: 'switch_project', project: '1g-adc' } } });
  assert.equal(schEvents.length, 0);
  assert.ok(sync.getState().pendingConflict);
  sync.applyPendingConflict();
  assert.equal(schEvents.length, 1);
  sync.destroy();
});

test('buildChipDockContextPrefix includes active circuit, design variables, built-in projects, without repeated workflow instructions', () => {
  const prefix = buildChipDockContextPrefix(
    { label: '5T-OTA · 五管跨导运放', meta: 'ngspice-47 实跑' },
    {
      active: { label: '5T-OTA · 五管跨导运放', fileName: 'five-t-ota.scs', origin: 'reference' },
      designVariables: [{ name: 'VDD', value: '1.8' }, { name: 'W1', value: '20u' }],
      builtinProjects: [{ project: '5t-ota', label: '5T-OTA' }, { project: '1g-adc', label: '1G 12-bit ADC' }],
    },
  );
  assert.ok(prefix.includes('5T-OTA'));
  assert.ok(prefix.includes('VDD=1.8'));
  assert.doesNotMatch(prefix, /chipdock-workbench-ops|submit_pr|run_tb_ci/);
  const many = buildChipDockContextPrefix({}, { designVariables: Array.from({ length: 15 }, (_, i) => ({ name: 'W'+i, value: i })) });
  assert.match(many, /W9=9.*共 15 项，另 5 项见 read_source/);
  assert.doesNotMatch(many, /W10=/);
});

test('spiceowlConnector.listSshAliases returns hosts array compatible with project-import modal', async () => {
  const storageMap = new Map();
  const storage = { getItem: k => storageMap.get(k) || null, setItem: (k, v) => storageMap.set(k, v), removeItem: k => storageMap.delete(k) };
  const jsonResp = (obj) => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => obj,
    text: async () => JSON.stringify(obj),
  });
  const fetcher = async (url) => {
    if (String(url).endsWith('/health')) {
      return jsonResp({ ok: true, product: 'spiceowl', version: '0.3.0a1', port: 8765, capabilities: { ssh_setup: true, embed: true } });
    }
    if (String(url).includes('/api/v1/discovery')) {
      return jsonResp({ ok: true });
    }
    if (String(url).includes('/api/wizard/status')) {
      return jsonResp({ ssh_aliases: [{ alias: 'thu-qing', hostname: '10.0.0.1' }, { alias: 'thu-ming', hostname: '10.0.0.2' }] });
    }
    throw Error('unexpected ' + url);
  };
  saveSpiceOwlSession({ baseUrl: SPICEOWL_DEFAULT_BASE, token: 'tok_' + 'x'.repeat(32), version: '0.3.0a1', capabilities: { ssh_setup: true, embed: true } }, storage);
  const mgr = createSpiceOwlConnectorManager({ fetcher, storage, win: { location: { origin: 'https://ainalog-dev.github.io' } } });
  await mgr.tryRestoreSession();
  const res = await mgr.listSshAliases();
  assert.deepEqual(res.hosts.map(h => h.alias), ['thu-qing', 'thu-ming']);
  assert.deepEqual(res.aliases.map(h => h.alias), ['thu-qing', 'thu-ming']);
});

test('new_project chipdock_action preserves revision, formats schematicStatus in prompt prefix, and adapter reports schematic status', async () => {
  const mapped = mapSpiceOwlUiPatchToCoDesign({
    revision: 7,
    kind: 'chipdock_action',
    payload: {
      operation: 'new_project',
      payload: {
        project_name: 'MyLDO',
        cell_name: 'ldo_core',
        file_name: 'ldo_core.scs',
        text: 'simulator lang=spectre\nR1 (a b) resistor r=1k\n',
        clean: true,
      },
    },
  });
  assert.equal(mapped?.kind, 'schematic_edit');
  assert.ok(mapped?.title?.includes('新建项目'));
  assert.equal(mapped?.meta?.chipdock_action?.operation, 'new_project');
  assert.equal(mapped?.meta?.chipdock_action?.revision, 7);

  const prefixErr = buildChipDockContextPrefix(
    { label: 'ldo_core.scs' },
    {
      active: { label: 'ldo_core.scs', fileName: 'ldo_core.scs', origin: 'local' },
      schematicStatus: {
        status: 'error',
        layout_mode: 'autolayout_failed',
        error_count: 1,
        stats: { instances: 4, placed_instances: 3, unplaced_instances: 1 },
        diagnostics: [{ severity: 'error', line: 5, message: 'syntax error near foo' }],
      },
    },
  );
  assert.ok(prefixErr.includes('1 项错误'));
  assert.ok(prefixErr.includes('syntax error near foo'));
  assert.doesNotMatch(prefixErr, /new_project/);

  const prefixOk = buildChipDockContextPrefix(
    { label: 'ldo_core.scs' },
    {
      active: { label: 'ldo_core.scs', fileName: 'ldo_core.scs', origin: 'local' },
      schematicStatus: {
        status: 'ready',
        layout_mode: 'autolayout',
        error_count: 0,
        stats: { instances: 4, placed_instances: 4, unplaced_instances: 0 },
        diagnostics: [],
      },
    },
  );
  assert.ok(prefixOk.includes('RNL 编译 0 错误'));
  assert.ok(prefixOk.includes('已摆放 4/4 器件'));

  const sent = [];
  const fakeConnector = {
    getClient: () => ({
      baseUrl: 'http://127.0.0.1:8765',
      request: async (path, opts) => { sent.push({ path, opts }); return { ok: true }; },
    }),
    subscribe: () => () => {},
  };
  const adapter = createSpiceOwlAdapter({ spiceowlConnector: fakeConnector, win: { location: { origin: 'https://ainalog-dev.github.io' } } });
  const res = await adapter.reportSchematicStatus({ status: 'ready', revision: 7, file_name: 'ldo_core.scs', error_count: 0 });
  assert.equal(res?.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].path, '/api/chipdock/schematic-status');
  assert.equal(sent[0].opts.method, 'POST');
  assert.equal(sent[0].opts.body.schema, 'chipdock.schematic-status.v1');
  assert.equal(sent[0].opts.body.revision, 7);
  adapter.destroy();
});

test('mountSpiceOwlAiPanel renders recovery banner when recovery_required is true, enforces side-effect checkbox, and unlocks via /api/codex/recover', async () => {
  function makeNode(tag, ownerDocument) {
    const classes = new Set();
    const attrs = new Map();
    const n = {
      tagName: String(tag).toUpperCase(),
      ownerDocument,
      children: [],
      dataset: {},
      style: {},
      hidden: false,
      disabled: false,
      checked: false,
      value: '',
      textContent: '',
      classList: {
        add(...x) { x.forEach(c => classes.add(c)); },
        remove(...x) { x.forEach(c => classes.delete(c)); },
        toggle(c, f) { if (f === undefined ? !classes.has(c) : f) classes.add(c); else classes.delete(c); },
        contains(c) { return classes.has(c); },
      },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...items) { items.forEach(it => { if (it && typeof it === 'object') n.children.push(it); }); },
      replaceChildren(...items) { n.children = []; n.append(...items); },
      remove() {},
      addEventListener() {},
      removeEventListener() {},
      queryAll(pred, out = []) {
        if (pred(n)) out.push(n);
        for (const c of n.children) if (typeof c.queryAll === 'function') c.queryAll(pred, out);
        return out;
      },
    };
    return n;
  }
  const win = { location: { origin: 'https://ainalog-dev.github.io' } };
  const doc = { defaultView: win, createElement(tag) { return makeNode(tag, doc); } };
  const container = doc.createElement('div');
  const calls = [];
  let recoveryRequired = true;
  let connected = false;
  const fakeClient = {
    baseUrl: 'http://127.0.0.1:8765',
    sseUrl: p => 'http://127.0.0.1:8765' + p,
    async request(path, opts = {}) {
      calls.push({ path, method: opts.method || 'GET', body: opts.body });
      if (path === '/api/codex/status') {
        return {
          connected,
          state: recoveryRequired ? 'unknown' : (connected ? 'ready' : 'disconnected'),
          recovery_required: recoveryRequired,
          active_backend: 'codex',
          permission_mode: 'full_access',
          thread_id: connected ? 'th-new' : null,
          pending_approvals: [],
        };
      }
      if (path === '/api/codex/backends') {
        return { active_backend: 'codex', backends: [{ id: 'codex', label: 'Codex', installed: true }] };
      }
      if (path === '/api/mcp/status') return { clients: {} };
      if (path.startsWith('/api/codex/ui-patches')) return { revision: 0, patches: [] };
      if (path === '/api/codex/recovery') {
        return {
          recovery_required: true,
          has_possible_side_effects: true,
          interrupted_requests: [{ request_key: 'rk-1' }],
          unresolved_calls: [{ tool: 'spiceowl_direct_control', call_id: 'c1' }],
          unresolved_approvals: [],
        };
      }
      if (path === '/api/codex/recover') {
        assert.equal(opts.body?.confirmed_side_effects_checked, true);
        recoveryRequired = false;
        return { status: { connected: false, recovery_required: false } };
      }
      if (path === '/api/codex/connect') {
        connected = true;
        return { connected: true };
      }
      if (path === '/api/codex/models') return { models: [], default_model: '' };
      if (path === '/api/codex/auth') return { account: null };
      return {};
    },
  };
  const connector = { getClient: () => fakeClient, subscribe: () => () => {} };
  const notices = [];
  const panel = mountSpiceOwlAiPanel(container, {
    connector,
    notify: m => notices.push(m),
    win: { document: doc },
  });
  await new Promise(r => setTimeout(r, 30));

  const recBox = container.queryAll(n => String(n.className || '').includes('cg-so-ai-recovery'))[0];
  assert.ok(recBox);
  assert.equal(recBox.hidden, false);
  const recoverBtn = container.queryAll(n => n.dataset?.action === 'reconcile-recovery')[0];
  const chk = container.queryAll(n => n.dataset?.action === 'confirm-recovery')[0];
  assert.ok(recoverBtn);
  assert.ok(chk);
  // Button stays disabled until human checks side-effect confirmation
  assert.equal(recoverBtn.disabled, true);

  chk.checked = true;
  chk.onchange();
  const recoverBtnEnabled = container.queryAll(n => n.dataset?.action === 'reconcile-recovery')[0];
  assert.equal(recoverBtnEnabled.disabled, false);

  recoverBtnEnabled.onclick();
  await new Promise(r => setTimeout(r, 30));

  assert.ok(calls.some(c => c.path === '/api/codex/recover' && c.body?.confirmed_side_effects_checked === true));
  assert.ok(calls.some(c => c.path === '/api/codex/connect'));
  assert.equal(recBox.hidden, true);
  assert.ok(notices.some(m => m.includes('已归档上次中断会话并恢复连接')));
  panel.destroy();
});

test('mountSpiceOwlAiPanel morphs circular send/stop icon button during active turns and never drops lower-revision ui-patches after server restart', async () => {
  function makeNode(tag, ownerDocument) {
    const classes = new Set();
    const attrs = new Map();
    const n = {
      tagName: String(tag).toUpperCase(),
      ownerDocument,
      children: [],
      dataset: {},
      style: {},
      hidden: false,
      disabled: false,
      checked: false,
      value: '',
      textContent: '',
      classList: {
        add(...x) { x.forEach(c => classes.add(c)); },
        remove(...x) { x.forEach(c => classes.delete(c)); },
        toggle(c, f) { if (f === undefined ? !classes.has(c) : f) classes.add(c); else classes.delete(c); },
        contains(c) { return classes.has(c); },
      },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...items) { items.forEach(it => { if (it && typeof it === 'object') n.children.push(it); }); },
      replaceChildren(...items) { n.children = []; n.append(...items); },
      remove() {},
      addEventListener() {},
      removeEventListener() {},
      queryAll(pred, out = []) {
        if (pred(n)) out.push(n);
        for (const c of n.children) if (typeof c.queryAll === 'function') c.queryAll(pred, out);
        return out;
      },
    };
    return n;
  }

  let sseUrlOpened = '';
  let bridgeHandler = null;
  class FakeEventSource {
    constructor(url) { sseUrlOpened = url; }
    addEventListener(name, fn) { if (name === 'bridge') bridgeHandler = fn; }
    close() {}
  }

  const win = { location: { origin: 'https://ainalog-dev.github.io' }, EventSource: FakeEventSource };
  const doc = { defaultView: win, createElement(tag) { return makeNode(tag, doc); } };
  const container = doc.createElement('div');
  const calls = [];
  const coEvents = [];
  let serverUiRev = 14;
  let serverPatches = [];

  const fakeClient = {
    baseUrl: 'http://127.0.0.1:8765',
    sseUrl: p => 'http://127.0.0.1:8765' + p,
    async request(path, opts = {}) {
      calls.push({ path, method: opts.method || 'GET', body: opts.body });
      if (path === '/api/codex/status') {
        return { connected: true, state: 'ready', cursor: 3085, active_backend: 'codex', thread_id: 'th-1', pending_approvals: [] };
      }
      if (path === '/api/codex/backends') {
        return { active_backend: 'codex', backends: [{ id: 'codex', label: 'Codex', installed: true }] };
      }
      if (path === '/api/mcp/status') return { clients: {} };
      if (path === '/api/codex/models') return { models: [], default_model: '' };
      if (path === '/api/codex/auth') return { account: null };
      if (path.startsWith('/api/codex/ui-patches')) {
        const after = Number(new URL('http://x' + path).searchParams.get('after') || 0);
        return { revision: serverUiRev, patches: serverPatches.filter(p => p.revision > after) };
      }
      if (path === '/api/codex/interrupt') return { ok: true };
      return {};
    },
  };
  const connector = { getClient: () => fakeClient, subscribe: () => () => {} };
  const panel = mountSpiceOwlAiPanel(container, {
    connector,
    onCoDesignEvent: ev => coEvents.push(ev),
    win,
  });
  await new Promise(r => setTimeout(r, 30));

  // SSE cursor starts from status.cursor (3085), NOT 0, preventing 1000-event historical replay poisoning!
  assert.ok(sseUrlOpened.includes('after=3085'), `expected after=3085, got ${sseUrlOpened}`);

  const sendBtn = container.queryAll(n => n.dataset?.action === 'send-message')[0];
  const stopBtn = container.queryAll(n => n.dataset?.action === 'stop-turn')[0];
  assert.ok(sendBtn && stopBtn);
  assert.ok(sendBtn.className.includes('cg-so-ai-send-circle'));
  assert.ok(stopBtn.className.includes('cg-so-ai-stop-circle'));
  assert.equal(sendBtn.hidden, false);
  assert.equal(stopBtn.hidden, true);

  // Turn starts -> circular emerald Send morphs into circular coral-red Stop button
  bridgeHandler({ data: JSON.stringify({ id: 3086, method: 'turn/started', params: { turnId: 't1' } }) });
  assert.equal(sendBtn.hidden, true);
  assert.equal(stopBtn.hidden, false);

  // Mid-turn bridge/thread MUST NOT clobber running state and hide Stop button
  bridgeHandler({ data: JSON.stringify({ id: 3087, method: 'bridge/thread', params: { thread_id: 'th-1' } }) });
  assert.equal(stopBtn.hidden, false);

  // Simulate SpiceOwl server restart resetting in-memory uiPatchRevision from 14 -> 7
  serverUiRev = 7;
  serverPatches = [{
    revision: 7,
    kind: 'chipdock_action',
    payload: {
      operation: 'load_rnl',
      payload: {
        text: '// Blank\nsimulator lang=spectre\nglobal 0\n',
        file_name: 'cell_1.scs',
        project_name: 'my_lib',
        cell_name: 'cell_1',
        rnl_applied: false,
      },
    },
  }];
  bridgeHandler({ data: JSON.stringify({ id: 3088, method: 'ui/workspace_patch', params: { kind: 'chipdock_action', operation: 'load_rnl', revision: 7 } }) });
  await new Promise(r => setTimeout(r, 30));
  assert.ok(
    coEvents.some(e => e.meta?.chipdock_action?.operation === 'load_rnl' && e.meta?.chipdock_action?.payload?.cell_name === 'cell_1'),
    'expected lower-revision patch after server restart to be fetched and dispatched to ChipDock canvas',
  );

  // Clicking circular Stop calls /api/codex/interrupt and flips back to Send
  await stopBtn.onclick();
  assert.ok(calls.some(c => c.path === '/api/codex/interrupt'));
  assert.equal(stopBtn.hidden, true);
  assert.equal(sendBtn.hidden, false);

  panel.destroy();
});

test('manage_panels protocol mapping, live panel context prefix, and no lossy status retry', async () => {
  const { mapSpiceOwlUiPatchToCoDesign, buildChipDockContextPrefix } = await import('../../apps/web/remote/ai/protocol.js');
  const { createSpiceOwlAdapter } = await import('../../apps/web/remote/spiceowl-adapter.js');

  const evPreset = mapSpiceOwlUiPatchToCoDesign({
    revision: 12,
    kind: 'chipdock_action',
    payload: { operation: 'manage_panels', preset: 'analyze' },
  });
  assert.equal(evPreset.kind, 'workbench_action');
  assert.match(evPreset.title, /预设 analyze/);
  assert.equal(evPreset.meta.chipdock_action.revision, 12);

  const evCustom = mapSpiceOwlUiPatchToCoDesign({
    revision: 13,
    kind: 'chipdock_action',
    payload: { operation: 'manage_panels', open: ['schematic'], close: ['simulation', 'waveforms'], focus: 'schematic' },
  });
  assert.equal(evCustom.kind, 'workbench_action');
  assert.match(evCustom.title, /打开 schematic/);
  assert.match(evCustom.title, /关闭 simulation\/waveforms/);

  const prefixMinimal = buildChipDockContextPrefix(null, {
    active: { label: 'my_lib / cell_1', fileName: 'cell_1.scs', origin: 'local' },
    panels: {
      open: ['ai'],
      visible: ['ai'],
      closed: ['schematic', 'simulation', 'waveforms', 'veriloga', 'versions'],
      active: 'ai',
      maximized: null,
      floating: [],
    },
  });
  assert.match(prefixMinimal, /当前窗口状态：已打开 \[ai\]；已关闭核心窗口 \[schematic, simulation, waveforms\]（聚焦=ai）/);
  assert.doesNotMatch(prefixMinimal, /chipdock-window-orchestration/);

  const prefixFull = buildChipDockContextPrefix(null, {
    active: { label: '5T-OTA' },
    panels: {
      open: ['schematic', 'simulation', 'waveforms', 'ai'],
      visible: ['schematic', 'simulation', 'waveforms', 'ai'],
      closed: ['veriloga', 'versions'],
      active: 'schematic',
      maximized: 'schematic',
      floating: [],
    },
  });
  assert.match(prefixFull, /全部核心窗口已打开/);
  assert.match(prefixFull, /最大化=schematic/);

  const bodies = [];
  const fakeConnector = {
    getState: () => ({ connected: true, baseUrl: 'http://127.0.0.1:8765' }),
    getClient: () => ({
      baseUrl: 'http://127.0.0.1:8765',
      async request(path, opts) {
        bodies.push({ path, body: opts.body });
        if ('panels' in opts.body) throw new Error('400 ChipDock schematic status contains unsupported fields.');
        return { ok: true };
      },
    }),
  };
  const adapter = createSpiceOwlAdapter({ spiceowlConnector: fakeConnector });
  await assert.rejects(adapter.reportSchematicStatus({
    status: 'ready', revision: 14, panels: { open: ['ai'] },
  }), /400/);
  assert.equal(bodies.length, 1);
  assert.ok('panels' in bodies[0].body);
});

test('summary separates unavailable data from empty lists', async () => {
  let partial = false;
  const client = {baseUrl:'http://localhost:8765', async request(path) {
    if (partial && path === '/api/hosts') return {hosts:[]};
    throw Error('unavailable');
  }};
  const adapter = createSpiceOwlAdapter({spiceowlConnector:{getClient:()=>client}});
  await assert.rejects(adapter.summary(), /全部失败/);
  partial = true;
  const summary = await adapter.summary();
  assert.equal(summary.unavailable.length, 5);
  assert.ok(!summary.unavailable.includes('主机'));
});

test('normalizeSpiceOwlWaveformCatalog reads sweep bounds, complex AC dB, and dcOpInfo params cleanly', () => {
  const cat = normalizeSpiceOwlWaveformCatalog('ota5t_top-01', {
    datasets: [
      {
        dataset: 'acSim.ac',
        analysis: 'ac',
        sweep: { name: 'freq', unit: 'Hz', count: 321, min: 10, max: 1e9 },
        signals: [{ name: 'vout', kind: 'complex', unit: 'V' }],
      },
      {
        dataset: 'dcOp.dc',
        analysis: 'dc',
        sweep: { name: 'dcOp', unit: '', count: 1, min: 0, max: 0 },
        signals: [{ name: 'vout', kind: 'real', unit: 'V' }],
      },
      {
        dataset: 'dcOpInfo.info',
        analysis: 'dc_op',
        sweep: { name: 'dcOpInfo', unit: '', count: 1, min: 0, max: 0 },
        signals: [{ name: 'M1:gm', kind: 'real', unit: 'S' }, { name: 'M1:region', kind: 'integer', unit: null }],
      },
    ],
  });
  const acSig = cat.signals.find(s => s.dataset === 'acSim.ac');
  assert.deepEqual(acSig.domain, [10, 1e9]);
  assert.equal(acSig.unit, 'dB');
  assert.equal(acSig.label, '|V(vout)|');
  assert.equal(acSig.sweep_unit, 'Hz');

  const dcSig = cat.signals.find(s => s.dataset === 'dcOp.dc');
  assert.equal(dcSig.analysis, 'dc_op');
  assert.equal(dcSig.domain, null);

  const gmSig = cat.signals.find(s => s.psf_name === 'M1:gm');
  assert.equal(gmSig.label, 'M1:gm');
  assert.equal(gmSig.unit, 'S');
});

test('embedded requests preserve user text and simulation identity before optional context', () => {
  const prompt = 'x'.repeat(1200) + ' tail';
  const context = { schema: 'ic.simulation.agent-assistance.v1', host_id: 'eda-01', run_id: 'run-7', mode: 'deep' };
  const draft = buildAssistanceDraft({ prompt, context });
  assert.ok(draft.startsWith(prompt));
  assert.match(draft, /run_id="run-7".*host_id="eda-01".*mode="deep"/);
  assert.equal(composeAgentMessage(draft, 'ctx'), 'ctx' + draft);
  assert.equal(composeAgentMessage(draft, 'x'.repeat(24000)), draft);
  assert.equal(buildAssistanceDraft({ prompt: 'a'.repeat(24000), context }), 'a'.repeat(24000));
});

test('pairRemoteSpiceOwlServer verifies via /api/auth/verify with expected_user, reads session_token, formats object errors, and preserves default HTTPS port', async () => {
  const seen = [];
  const sessionToken = 'spw_remote_session_token_0123456789';
  const fetcher = async (url, init = {}) => {
    seen.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/health')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, product: 'spiceowl', version: '0.3.0a1', server_mode: true, capabilities: { acp: true } }) };
    }
    if (url.endsWith('/api/auth/verify')) {
      const body = JSON.parse(init.body);
      if (body.secret === 'bad_long_password_123456') {
        return { ok: false, status: 401, json: async () => ({ ok: false, error: { code: 'auth_required', message: '登录密码或配对码无效' } }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, authenticated: true, session_token: sessionToken, version: '0.3.0a1', capabilities: { mcp_server: true } }) };
    }
    return { ok: false, status: 404, json: async () => ({ ok: false, error: { message: 'not found' } }) };
  };

  // 16+ char custom password must still be verified (not treated raw as bearer token) and format object errors cleanly
  await assert.rejects(
    pairRemoteSpiceOwlServer({ baseUrl: 'alice@10.0.0.5', code: 'bad_long_password_123456', fetcher }),
    (err) => err.message === '登录密码或配对码无效' && !err.message.includes('[object Object]'),
  );
  const verifyReq = seen.find(r => r.url.endsWith('/api/auth/verify'));
  assert.equal(verifyReq.body.secret, 'bad_long_password_123456');
  assert.equal(verifyReq.body.expected_user, 'alice');

  // Valid pairing exchanges short code for session_token and default HTTPS port resolves to 443 (not 0)
  const storageMap = new Map();
  const storage = { getItem: k => storageMap.get(k) ?? null, setItem: (k, v) => storageMap.set(k, v), removeItem: k => storageMap.delete(k) };
  const mgr = createSpiceOwlConnectorManager({ fetcher, storage });
  await mgr.connectRemote({ baseUrl: 'https://eda.example.com', code: 'K7M9-P4QX' });
  assert.equal(mgr.getState().connected, true);
  assert.equal(mgr.getState().port, 443);
  assert.equal(mgr.getClient().token, sessionToken);
});

test('Issue #25: 2-tier MCP access helpers normalize read_only/read_write and fall back cleanly from legacy 3-tier modes', () => {
  assert.equal(normalizeMcpAccessMode('read_only', 'full_access'), 'read_only');
  assert.equal(normalizeMcpAccessMode('read_write', 'safe'), 'read_write');
  assert.equal(normalizeMcpAccessMode(null, 'safe'), 'read_only');
  assert.equal(normalizeMcpAccessMode(null, 'supervised'), 'read_write');
  assert.equal(normalizeMcpAccessMode(null, 'full_access'), 'read_write');
  assert.ok(MCP_ACCESS_META.read_only.label.includes('只读'));
  assert.ok(MCP_ACCESS_META.read_write.label.includes('读写'));
});

test('Issue #24: exportRemoteSchematic forwards export_as_subckt and import-actions infers kind, PDK deps, and sanitized simulation views', async () => {
  const f = makePopupFixture();
  const seen = [];
  const token = 'spw_direct_token_9876543210';
  const map = new Map();
  const storage = { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) };
  const fetcher = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    seen.push({ path: new URL(url).pathname, body });
    if (url.endsWith('/health')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, product: 'spiceowl', port: 8765, version: '0.3.0a1' }), text: async () => '{}' };
    }
    if (url.endsWith('/api/library/ssh-export-schematic')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ file_name: 'ota.scs', text: 'subckt ota IN OUT\nends ota\n', wrapped_as_subckt: true }) };
    }
    return { ok: true, status: 200, text: async () => '{}' };
  };
  const mgr = createSpiceOwlConnectorManager({ win: f.win, fetcher, storage, ports: [8765] });
  try {
    const connectPromise = mgr.connect({ baseUrl: SPICEOWL_DEFAULT_BASE });
    f.send({ type: 'spiceowl.connector.authorized', token, baseUrl: SPICEOWL_DEFAULT_BASE, version: '0.3.0a1', capabilities: { acp: true, embed: true } });
    await connectPromise;
    await mgr.exportRemoteSchematic({ host_id: 'eda1', path: '/proj/lib/ota/schematic', export_as_subckt: true, include_maestro: false });
    await mgr.exportRemoteSchematic({ host_id: 'eda1', path: '/proj/lib/tb/schematic', export_as_subckt: false, include_maestro: true });
    const exportCalls = seen.filter(s => s.path === '/api/library/ssh-export-schematic');
    assert.equal(exportCalls.length, 2);
    assert.equal(exportCalls[0].body.export_as_subckt, true);
    assert.equal(exportCalls[1].body.export_as_subckt, false);
  } finally {
    mgr.disconnect();
  }

  // Kind inference
  assert.equal(inferImportedCellKind({ wrappedAsSubckt: true }, 'subckt ota IN OUT\nends ota\n'), 'circuit');
  assert.equal(inferImportedCellKind({ maestroApplied: true }, 'R0 (a b) resistor r=1k\n'), 'testbench');
  assert.equal(inferImportedCellKind({}, 'V0 (vdd 0) vsource dc=1.2\ntran tran stop=10n\n'), 'testbench');
  assert.equal(inferImportedCellKind({}, 'subckt inv IN OUT\nM0 (OUT IN 0 0) nch\nends inv\n'), 'circuit');

  // External PDK model detection + private path sanitization for Maestro simulation view
  const rawNet = 'include "/home/alice/pdk/t28/models.scs" section=tt_mos\ninclude "cells/bias.scs"\n';
  const imp = {
    libName: 'analog_lib',
    cellName: 'tb_ota',
    maestroApplied: true,
    siblingViews: ['schematic', 'symbol', 'maestro', 'veriloga'],
    maestroConfig: {
      model_files: [{ path: '/home/alice/pdk/t28/models.scs', section: 'tt_mos' }],
      variables: { vdd: '1.2' },
      analyses: [{ type: 'tran', stop: '50n' }],
    },
  };
  const deps = detectExternalModelDeps(imp, rawNet);
  assert.equal(deps.length, 1);
  assert.equal(deps[0].section, 'tt_mos');
  const simJson = buildSanitizedSimulationView(imp, deps);
  assert.ok(simJson);
  assert.equal(hasPrivatePaths(simJson), false, 'simulation view must not leak /home/<user>/ paths');
  const parsed = JSON.parse(simJson);
  assert.equal(parsed.requires_external_models, true);
  assert.equal(parsed.maestro_config.variables.vdd, '1.2');
  assert.equal(parsed.maestro_config.analyses[0].type, 'tran');
  assert.equal(parsed.external_model_includes[0].section, 'tt_mos');
});
