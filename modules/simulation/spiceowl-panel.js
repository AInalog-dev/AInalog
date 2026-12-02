/**
 * Shared ChipDock <-> SpiceOwl adaptive dock + inline/overlay full-window UI.
 *
 * Pure shared browser module: never imports from apps/ and never calls window.open
 * directly (host window open / connector / AI / RNL / waveform actions are injected).
 *
 * Density behavior (observed on container size, including floating/popout windows):
 * - `compact` (docked or shrunk small): clean concise status & quick-action cards.
 * - `expanded` (enlarged / maximized / popped out wide & tall): embeds the full
 *   SpiceOwl web workspace inline when connected, or a balanced 2-column dashboard
 *   when disconnected. Shrinking below exit threshold automatically degrades back
 *   to `compact` without dropping the live SpiceOwl session or iframe state.
 */

import { observePanelDensity } from '../workspace/panel-density.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const SPICEOWL_PAGES = [
  { id: 'quickstart', label: '首页与 SSH', short: '连接' },
  { id: 'hosts', label: '服务器池', short: '服务器' },
  { id: 'direct', label: 'Agent 仿真', short: '仿真' },
  { id: 'overview', label: '总览与报告', short: '总览' },
];

const RUN_STATUS_LABELS = {
  prepared: '已就绪',
  staged: '已上传',
  submitted: '已提交',
  queued: '排队中',
  running: '运行中',
  collecting: '收集中',
  collected: '已收集',
  completed: '已完成',
  simulator_complete_pending_measurements: '仿真完成',
  simulator_failed: '仿真失败',
  job_setup_failed: '配置失败',
  input_hash_failure: '校验失败',
  failed: '失败',
  cancelled: '已取消',
  canceled: '已取消',
};

function runStatusKind(status) {
  const s = String(status || '').toLowerCase();
  if (['running', 'submitted', 'queued', 'collecting', 'staged'].includes(s)) return 'is-active';
  if (['completed', 'collected', 'simulator_complete_pending_measurements'].includes(s)) return 'is-ok';
  if (['failed', 'error', 'simulator_failed', 'job_setup_failed', 'input_hash_failure'].includes(s)) return 'is-err';
  return 'is-warn';
}

function makeNavIcon(doc, pageId) {
  if (typeof doc?.createElementNS !== 'function') return null;
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'cg-so-tab-icon');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const add = (tag, attrs) => {
    const n = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    svg.append(n);
  };
  if (pageId === 'quickstart') {
    add('path', { d: 'M7.5 3v4.5M12.5 3v4.5M5.5 7.5h9v2.3a4.5 4.5 0 0 1-9 0V7.5ZM10 14.3V17' });
  } else if (pageId === 'hosts') {
    add('rect', { x: 3, y: 3.5, width: 14, height: 5, rx: 1.4 });
    add('rect', { x: 3, y: 11.5, width: 14, height: 5, rx: 1.4 });
    add('circle', { cx: 6.2, cy: 6, r: 0.9, fill: 'currentColor', stroke: 'none' });
    add('circle', { cx: 6.2, cy: 14, r: 0.9, fill: 'currentColor', stroke: 'none' });
    add('path', { d: 'M9.5 6h4.5M9.5 14h4.5' });
  } else if (pageId === 'direct') {
    add('rect', { x: 5.5, y: 5.5, width: 9, height: 9, rx: 1.6 });
    add('rect', { x: 8.2, y: 8.2, width: 3.6, height: 3.6, rx: 0.6 });
    add('path', { d: 'M8 2.6v2.9M12 2.6v2.9M8 14.5v2.9M12 14.5v2.9M2.6 8h2.9M2.6 12h2.9M14.5 8h2.9M14.5 12h2.9' });
  } else {
    add('rect', { x: 2.8, y: 3.5, width: 14.4, height: 13, rx: 2 });
    add('path', { d: 'M5.2 11h2.1l1.6-4.2 2.2 6.2 1.6-3h2.1' });
  }
  return svg;
}

function shortTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  } catch {
    return d.toISOString().slice(5, 16).replace('T', ' ');
  }
}

export function buildSpiceOwlEmbedUrl(baseUrl, { page = 'quickstart', parentOrigin = '', tab = '', runId = '' } = {}) {
  if (!baseUrl) return '';
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return '';
  }
  parsed.searchParams.set('embed', '1');
  parsed.searchParams.set('source', 'circuitgit');
  if (parentOrigin) parsed.searchParams.set('parent_origin', parentOrigin);
  if (tab) parsed.searchParams.set('tab', tab);
  else parsed.searchParams.delete('tab');
  if (runId) parsed.searchParams.set('run_id', runId);
  else parsed.searchParams.delete('run_id');
  const cleanPage = SPICEOWL_PAGES.some(p => p.id === page) ? page : 'quickstart';
  parsed.hash = '#' + cleanPage;
  return parsed.href;
}

export function mountSpiceOwlPanel(container, {
  adapter,
  getActiveCircuit = () => null,
  circuitActions = null,
  onRequireConnector = null,
  onAskAgent = null,
  onImportRnl = null,
  onOpenRunWaveforms = null,
  openExternalUrl = null,
  notify = () => {},
  localBackendRoot = null,
  legacyRoot = null,
  pollIntervalMs = 4000,
} = {}) {
  const doc = container.ownerDocument;
  const win = doc.defaultView || globalThis.window;

  const sheet = doc.createElement('link');
  sheet.rel = 'stylesheet';
  sheet.href = new URL('./spiceowl-panel.css', import.meta.url).href;
  doc.head?.append?.(sheet);

  const root = doc.createElement('section');
  root.className = 'cg-so-panel';
  root.dataset.density = 'compact';
  root.setAttribute('aria-label', 'SpiceOwl 仿真工作台');
  container.replaceChildren(root);

  const state = {
    connected: Boolean(adapter?.isConnected?.()),
    loading: false,
    syncing: false,
    togglingWatch: false,
    summary: null,
    error: '',
    density: 'compact',
    inlineActive: false,
    overlayOpen: false,
    activePage: 'quickstart',
    activeTab: '',
    iframeLoaded: false,
    iframeOrigin: '',
    iframeBaseUrl: '',
    lastSyncedLabel: '',
  };

  let disposed = false;
  let pollTimer = null;
  let refreshSeq = 0;
  let overlay = null;
  let overlayShell = null;
  let overlayStatus = null;
  let overlayTabButtons = new Map();
  let inlineShell = null;
  let inlineStatus = null;
  let inlineTabButtons = new Map();
  let iframe = null;

  const el = (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function clearPoll() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function syncPoll() {
    clearPoll();
    if (disposed || !state.connected || !state.summary?.running) return;
    const shouldPoll = (state.summary.active_runs_count || 0) > 0 || state.overlayOpen || state.inlineActive;
    if (!shouldPoll) return;
    pollTimer = setInterval(() => {
      if (!disposed && state.connected && !state.loading) {
        void refresh({ silent: true });
      }
    }, pollIntervalMs);
  }

  function ensureIframe() {
    if (iframe) return iframe;
    iframe = doc.createElement('iframe');
    iframe.className = 'cg-so-overlay-frame';
    iframe.title = 'SpiceOwl 完整仿真工作台';
    iframe.setAttribute('allow', 'clipboard-write');
    iframe.addEventListener('load', () => {
      state.iframeLoaded = true;
      if (overlayStatus) overlayStatus.hidden = true;
      if (inlineStatus) inlineStatus.hidden = true;
    });
    return iframe;
  }

  function navigateIframe({ page = state.activePage, tab = '', runId = '', openReport = false } = {}) {
    if (!state.summary?.running || !state.iframeBaseUrl) return false;
    state.activePage = SPICEOWL_PAGES.some(p => p.id === page) ? page : 'quickstart';
    state.activeTab = tab || '';
    updateTabIndicators();

    const frame = ensureIframe();
    const parentOrigin = win?.location?.origin && win.location.origin !== 'null' ? win.location.origin : '';
    const nextUrl = buildSpiceOwlEmbedUrl(state.iframeBaseUrl, {
      page: state.activePage,
      parentOrigin,
      tab: state.activeTab,
      runId,
    });

    const activeStatus = state.overlayOpen ? overlayStatus : inlineStatus;
    if (!frame.src || !state.iframeLoaded || !frame.src.startsWith(state.iframeOrigin)) {
      if (activeStatus) {
        activeStatus.hidden = false;
        activeStatus.textContent = '正在加载本机 SpiceOwl 完整工作台…';
      }
      frame.src = nextUrl;
    } else if (frame.contentWindow && state.iframeOrigin) {
      frame.contentWindow.postMessage({
        type: 'circuitgit.spiceowl.navigate',
        hash: state.activePage,
        tab: state.activeTab || undefined,
        run_id: runId || undefined,
        open_report: Boolean(openReport),
      }, state.iframeOrigin);
    }
    return true;
  }

  function updateTabIndicators() {
    for (const map of [overlayTabButtons, inlineTabButtons]) {
      for (const [id, btn] of map.entries()) {
        btn.classList.toggle('is-active', id === state.activePage);
        btn.setAttribute('aria-pressed', String(id === state.activePage));
      }
    }
  }

  function buildWorkspaceBar({ mode, tabMap }) {
    const bar = el('header', 'cg-so-overlay-bar');
    const left = el('div', 'cg-so-overlay-left');
    if (mode === 'overlay') {
      const closeBtn = el('button', '', '← 收起');
      closeBtn.type = 'button';
      closeBtn.dataset.action = 'collapse';
      closeBtn.onclick = () => collapse();
      left.append(closeBtn);
    }
    const title = el('strong', '', 'SpiceOwl');
    const agentBadge = el('span', 'cg-so-pill is-ok', 'Agent: ChipDock');
    left.append(title, agentBadge);

    const tabs = el('nav', 'cg-so-overlay-tabs');
    tabs.setAttribute('aria-label', 'SpiceOwl 页面');
    tabMap.clear();
    for (const page of SPICEOWL_PAGES) {
      const btn = el('button', 'cg-so-overlay-tab', page.label);
      btn.type = 'button';
      btn.dataset.page = page.id;
      btn.onclick = () => {
        if (mode === 'overlay') void expand({ page: page.id });
        else navigateIframe({ page: page.id });
      };
      tabMap.set(page.id, btn);
      tabs.append(btn);
    }

    const right = el('div', 'cg-so-overlay-right');
    const syncBtn = el('button', '', '同步当前电路');
    syncBtn.type = 'button';
    syncBtn.dataset.action = mode === 'overlay' ? 'overlay-sync' : 'inline-sync';
    syncBtn.onclick = () => { void syncActiveCircuit({ openAfter: false }); };
    const extBtn = el('button', 'cg-so-quiet', '独立标签页 ↗');
    extBtn.type = 'button';
    extBtn.dataset.action = mode === 'overlay' ? 'overlay-external' : 'inline-external';
    extBtn.onclick = () => {
      const target = state.summary?.standalone_url
        ? `${state.summary.standalone_url.replace(/\/$/, '')}/#${state.activePage}`
        : '';
      if (!target) {
        notify('SpiceOwl 服务尚未就绪。', { kind: 'warning' });
        return;
      }
      if (typeof openExternalUrl === 'function') openExternalUrl(target);
      else notify('请在浏览器中打开：' + target);
    };
    right.append(syncBtn, extBtn);
    bar.append(left, tabs, right);
    return bar;
  }

  function ensureInlineShell() {
    if (inlineShell) return inlineShell;
    inlineShell = el('div', 'cg-so-inline-shell');
    inlineShell.dataset.inlineSpiceowl = 'true';
    inlineTabButtons = new Map();
    const bar = buildWorkspaceBar({ mode: 'inline', tabMap: inlineTabButtons });
    inlineStatus = el('div', 'cg-so-overlay-status', '');
    inlineStatus.hidden = true;
    inlineShell.append(bar, inlineStatus);
    return inlineShell;
  }

  function ensureOverlay() {
    if (overlay) return overlay;
    overlay = el('div', 'cg-so-overlay');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'SpiceOwl 完整仿真工作台');
    overlay.hidden = true;

    overlayShell = el('div', 'cg-so-overlay-shell');
    overlayTabButtons = new Map();
    const bar = buildWorkspaceBar({ mode: 'overlay', tabMap: overlayTabButtons });
    overlayStatus = el('div', 'cg-so-overlay-status', '');
    overlayStatus.hidden = true;

    overlayShell.append(bar, overlayStatus);
    overlay.append(overlayShell);
    overlay.addEventListener('click', event => {
      if (event.target === overlay) collapse();
    });
    doc.body?.append?.(overlay);
    return overlay;
  }

  async function refresh({ silent = false } = {}) {
    if (disposed) return null;
    state.connected = Boolean(adapter?.isConnected?.());
    if (!state.connected) {
      state.summary = null;
      state.error = '';
      state.loading = false;
      state.inlineActive = false;
      clearPoll();
      render();
      return null;
    }
    const ticket = ++refreshSeq;
    if (!silent) {
      state.loading = true;
      state.error = '';
      render();
    }
    try {
      const data = await adapter.summary();
      if (disposed || ticket !== refreshSeq) return null;
      state.summary = data || null;
      state.error = '';
      const rawEmbedBase = data?.standalone_url || data?.origin || data?.url || '';
      if (rawEmbedBase) {
        try {
          const parsed = new URL(rawEmbedBase);
          state.iframeOrigin = parsed.origin;
          state.iframeBaseUrl = parsed.origin + '/';
        } catch {}
      }
      if (data?.circuitgit_entry?.label) {
        state.lastSyncedLabel = data.circuitgit_entry.label;
      }
      return data;
    } catch (error) {
      if (disposed || ticket !== refreshSeq) return null;
      state.error = error?.message || String(error);
      if (!silent) notify('SpiceOwl 状态读取失败：' + state.error, { kind: 'warning' });
      return null;
    } finally {
      if (!disposed && ticket === refreshSeq) {
        state.loading = false;
        render();
        syncPoll();
      }
    }
  }

  async function syncActiveCircuit({ openAfter = false } = {}) {
    if (!state.connected) {
      onRequireConnector?.('同步电路到 SpiceOwl 仿真');
      return false;
    }
    const circuit = getActiveCircuit?.();
    const payload = circuit?.entryPayload;
    if (!payload || !payload.netlist_text) {
      notify('当前画布暂无可同步的网表源码，请先打开电路库项目或导入网表。', { kind: 'warning' });
      return false;
    }
    state.syncing = true;
    render();
    try {
      const res = await adapter.syncCircuit(payload);
      if (disposed) return false;
      state.lastSyncedLabel = res?.entry?.label || circuit.label || payload.file_name || '当前电路';
      notify(`已将「${state.lastSyncedLabel}」同步到 SpiceOwl 仿真工作区。`);
      await refresh({ silent: true });
      if (openAfter) {
        await expand({ page: 'direct', tab: 'setup' });
      } else if ((state.overlayOpen || state.inlineActive) && iframe?.contentWindow && state.iframeOrigin) {
        iframe.contentWindow.postMessage({ type: 'circuitgit.spiceowl.navigate', hash: 'direct', tab: 'setup' }, state.iframeOrigin);
      }
      return true;
    } catch (error) {
      notify('同步电路到 SpiceOwl 失败：' + (error?.message || error), { kind: 'error' });
      return false;
    } finally {
      if (!disposed) {
        state.syncing = false;
        render();
      }
    }
  }

  async function toggleNightWatch() {
    if (!state.connected || !state.summary) return;
    const next = !Boolean(state.summary.watch?.enabled);
    state.togglingWatch = true;
    render();
    try {
      await adapter.watchToggle(next);
      if (disposed) return;
      notify(next ? '已开启 SpiceOwl 夜间值守 (night_watch.py)。' : '已暂停 SpiceOwl 夜间值守。');
      await refresh({ silent: true });
    } catch (error) {
      notify('切换夜间值守失败：' + (error?.message || error), { kind: 'error' });
    } finally {
      if (!disposed) {
        state.togglingWatch = false;
        render();
      }
    }
  }

  async function expand({ page = 'quickstart', tab = '', runId = '', openReport = false, syncFirst = false } = {}) {
    if (!state.connected) {
      onRequireConnector?.('展开完整 SpiceOwl 仿真工作台');
      return false;
    }
    if (!state.summary?.running) {
      await refresh();
    }
    if (!state.summary?.running || !state.iframeBaseUrl) {
      notify(state.error || 'SpiceOwl 本地引擎尚未启动或当前环境未安装 SpiceOwl。', { kind: 'warning' });
      return false;
    }
    if (syncFirst) {
      await syncActiveCircuit({ openAfter: false });
    }
    // When the panel itself is already in expanded inline mode, navigate inline instead of spawning a modal overlay.
    if (state.density === 'expanded' && !state.overlayOpen) {
      state.inlineActive = true;
      render();
      navigateIframe({ page, tab, runId, openReport });
      syncPoll();
      return true;
    }
    state.overlayOpen = true;
    ensureOverlay();
    const frame = ensureIframe();
    if (frame.parentNode !== overlayShell) overlayShell.append(frame);
    overlay.hidden = false;
    navigateIframe({ page, tab, runId, openReport });
    syncPoll();
    return true;
  }

  function collapse() {
    if (!state.overlayOpen) return;
    state.overlayOpen = false;
    if (overlay) overlay.hidden = true;
    if (state.density === 'expanded' && state.connected && state.summary?.running && inlineShell && iframe) {
      if (iframe.parentNode !== inlineShell) inlineShell.append(iframe);
      state.inlineActive = true;
    }
    syncPoll();
    void refresh({ silent: true });
  }

  function onWindowMessage(event) {
    if (disposed || !iframe || event.source !== iframe.contentWindow) return;
    if (!state.iframeOrigin || event.origin !== state.iframeOrigin) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'spiceowl.circuitgit.close') {
      collapse();
      return;
    }
    if (msg.type === 'spiceowl.circuitgit.ask_agent') {
      collapse();
      const prompt = typeof msg.prompt === 'string' && msg.prompt.trim()
        ? msg.prompt.trim()
        : '请协助分析当前 SpiceOwl 仿真与配置状态。';
      const summary = typeof msg.title === 'string' && msg.title.trim()
        ? msg.title.trim()
        : 'SpiceOwl 仿真协作请求';
      if (typeof onAskAgent === 'function') {
        void Promise.resolve(onAskAgent({
          action: msg.action || 'spiceowl_assist',
          title: summary,
          prompt,
          context: msg.context || null,
          run_id: msg.run_id || null,
          scope: msg.scope || null,
          project: msg.project || null,
          testbench: msg.testbench || null,
        })).catch(err => notify('转交 ChipDock AI 失败：' + (err?.message || err), { kind: 'error' }));
      } else {
        notify('当前窗口未启用 AI 面板。', { kind: 'warning' });
      }
      return;
    }
    if (msg.type === 'spiceowl.circuitgit.import_rnl') {
      collapse();
      if (typeof onImportRnl === 'function') {
        void Promise.resolve(onImportRnl(msg)).catch(err => notify('导入 RNL 原理图失败：' + (err?.message || err), { kind: 'error' }));
      } else {
        notify('当前窗口未接入 RNL 原理图导入处理器。', { kind: 'warning' });
      }
      return;
    }
    if (msg.type === 'spiceowl.circuitgit.open_waveforms') {
      collapse();
      const rid = typeof msg.run_id === 'string' ? msg.run_id.trim() : '';
      if (rid && typeof onOpenRunWaveforms === 'function') {
        void Promise.resolve(onOpenRunWaveforms(rid, msg.run || null))
          .catch(err => notify('打开 SpiceOwl 波形失败：' + (err?.message || err), { kind: 'error' }));
      } else {
        notify('当前窗口暂不支持打开该运行波形。', { kind: 'warning' });
      }
    }
  }

  function onKeyDown(event) {
    if (state.overlayOpen && event.key === 'Escape') {
      event.preventDefault();
      collapse();
    }
  }

  win?.addEventListener?.('message', onWindowMessage);
  doc?.addEventListener?.('keydown', onKeyDown);

  function renderCircuitCard({ compact = true } = {}) {
    const circuit = getActiveCircuit?.();
    const card = el('section', 'cg-so-card cg-so-circuit');
    const head = el('div', 'cg-so-head');
    const left = el('div', 'cg-so-row');
    left.append(el('strong', 'cg-so-circuit-name', circuit?.label || '当前原理图'));
    if (circuit?.badge) left.append(el('span', 'cg-so-pill is-ok', circuit.badge));
    head.append(left);
    if (state.summary?.circuitgit_entry?.label) {
      head.append(el('span', 'cg-so-pill is-active', '已同步'));
    }
    card.append(head);
    if (!compact && circuit?.meta) {
      card.append(el('p', 'cg-so-circuit-meta', circuit.meta));
    }
    const bar = el('div', 'cg-so-toolbar');
    const syncBtn = el(
      'button',
      state.connected ? 'cg-so-primary' : '',
      state.syncing ? '同步中…' : '同步到仿真',
    );
    syncBtn.type = 'button';
    syncBtn.dataset.action = 'sync-circuit';
    syncBtn.disabled = state.syncing || !circuit?.entryPayload?.netlist_text;
    syncBtn.onclick = () => { void syncActiveCircuit({ openAfter: true }); };
    bar.append(syncBtn);

    const actions = typeof circuitActions === 'function' ? circuitActions() : circuitActions;
    if (Array.isArray(actions)) {
      const limit = compact ? 2 : actions.length;
      for (const item of actions.slice(0, limit)) {
        if (!item || !item.label) continue;
        const btn = el('button', 'cg-so-quiet', item.label);
        btn.type = 'button';
        btn.onclick = () => { item.onClick?.(); };
        bar.append(btn);
      }
    }
    card.append(bar);
    return card;
  }

  function render() {
    if (disposed) return;
    const isExpanded = state.density === 'expanded';
    const canInlineSpiceOwl = isExpanded && state.connected && Boolean(state.summary?.running && state.iframeBaseUrl) && !state.overlayOpen;
    state.inlineActive = canInlineSpiceOwl;
    root.dataset.density = state.density;
    root.dataset.inlineMode = String(canInlineSpiceOwl);

    // Inline full SpiceOwl interface when Simulation window is enlarged or floated big and connected.
    if (canInlineSpiceOwl) {
      const shell = ensureInlineShell();
      const frame = ensureIframe();
      if (frame.parentNode !== shell) shell.append(frame);
      if (root.children.length !== 1 || root.children[0] !== shell) {
        root.replaceChildren(shell);
      }
      navigateIframe({ page: state.activePage || 'quickstart' });
      syncPoll();
      return;
    }

    root.replaceChildren();
    const s = state.summary;

    // 1. Compact Header Bar (Brand + Live Status + Night Watch toggle + Refresh + Expand Full)
    const miniHead = el('header', 'cg-so-mini-head');
    const headLeft = el('div', 'cg-so-row');
    headLeft.append(el('strong', 'cg-so-brand', 'SpiceOwl'));
    if (!state.connected) {
      headLeft.append(el('span', 'cg-so-pill', '未连接'));
    } else if (state.loading && !s) {
      headLeft.append(el('span', 'cg-so-pill is-active', '连接中…'));
    } else if (s?.running) {
      const pillLabel = (s.active_runs_count || 0) > 0
        ? `运行中 · ${s.active_runs_count}`
        : `就绪${s.version ? ' v' + s.version : ''}`;
      headLeft.append(el('span', `cg-so-pill ${(s.active_runs_count || 0) > 0 ? 'is-active' : 'is-ok'}`, pillLabel));
    } else if (state.error) {
      headLeft.append(el('span', 'cg-so-pill is-err', '未就绪'));
    } else {
      headLeft.append(el('span', 'cg-so-pill', '待唤醒'));
    }

    const headRight = el('div', 'cg-so-head-actions');
    if (state.connected && s?.running) {
      const watchEnabled = Boolean(s.watch?.enabled);
      const watchBtn = el('button', `cg-so-watch-chip ${watchEnabled ? 'is-on' : ''}`, `值守: ${watchEnabled ? '开' : '关'}`);
      watchBtn.type = 'button';
      watchBtn.dataset.action = 'watch-toggle';
      watchBtn.disabled = state.togglingWatch;
      watchBtn.title = '切换夜间值守 (night_watch.py)';
      watchBtn.onclick = () => { void toggleNightWatch(); };
      headRight.append(watchBtn);
    }
    if (state.connected) {
      const refBtn = el('button', 'cg-so-quiet cg-so-icon', '↻');
      refBtn.type = 'button';
      refBtn.title = '刷新 SpiceOwl 状态（不触发远端 SSH）';
      refBtn.disabled = state.loading;
      refBtn.onclick = () => { void refresh(); };
      headRight.append(refBtn);

      const expBtn = el('button', 'cg-so-quiet cg-so-icon', '⤢');
      expBtn.type = 'button';
      expBtn.dataset.action = 'expand';
      expBtn.title = '展开完整 SpiceOwl 界面（放大或弹出窗口也会自动展开）';
      expBtn.disabled = state.loading && !s;
      expBtn.onclick = () => { void expand({ page: state.activePage || 'quickstart' }); };
      headRight.append(expBtn);
    }
    miniHead.append(headLeft, headRight);
    root.append(miniHead);

    // 2. Compact 4-Tab Bar — 1:1 mirror of Full SpiceOwl's 4 sidebar workspaces
    const miniTabs = el('nav', 'cg-so-mini-tabs');
    miniTabs.setAttribute('aria-label', 'SpiceOwl 四栏导航');
    const tabCounts = {
      hosts: s?.running ? (s.hosts_count || 0) : null,
      overview: s?.running ? (s.total_runs_count || 0) : null,
    };
    for (const page of SPICEOWL_PAGES) {
      const active = (state.activePage || 'quickstart') === page.id;
      const btn = el('button', 'cg-so-mini-tab' + (active ? ' is-active' : ''));
      btn.type = 'button';
      btn.dataset.page = page.id;
      btn.dataset.shortcut = page.id;
      btn.title = page.label;
      btn.setAttribute('aria-pressed', String(active));
      const ico = makeNavIcon(doc, page.id);
      if (ico) btn.append(ico);
      btn.append(el('span', 'cg-so-mini-tab-label', page.short || page.label));
      if (tabCounts[page.id] !== null && tabCounts[page.id] !== undefined) {
        btn.append(el('span', 'cg-so-mini-count', String(tabCounts[page.id])));
      }
      btn.onclick = () => {
        state.activePage = page.id;
        render();
      };
      miniTabs.append(btn);
    }
    root.append(miniTabs);

    const body = el('div', 'cg-so-mini-body');
    if (s?.note) body.append(el('p', 'cg-so-warn', s.note));
    if (state.error) body.append(el('p', 'cg-so-error', state.error));

    const activePage = state.activePage || 'quickstart';

    if (!state.connected) {
      const card = el('section', 'cg-so-card cg-so-hero');
      const pageMeta = SPICEOWL_PAGES.find(p => p.id === activePage) || SPICEOWL_PAGES[0];
      card.append(
        el('strong', 'cg-so-subhead', pageMeta.label),
        el('p', 'cg-so-note', '复用本机 SpiceOwl Connector（127.0.0.1:8765）即可在此查看 SSH 服务器池、提交远端仿真与查看总览报告；拉大或弹出窗口将自动展开完整 SpiceOwl 界面。'),
      );
      const connBtn = el('button', 'cg-so-primary cg-so-expand-btn', '连接本机 SpiceOwl');
      connBtn.type = 'button';
      connBtn.dataset.action = 'connect';
      connBtn.onclick = () => { onRequireConnector?.('SpiceOwl 远端 SSH 仿真工作台'); };
      card.append(connBtn);
      body.append(card);
      body.append(renderCircuitCard({ compact: true }));
    } else if (activePage === 'quickstart') {
      // Mini Mirror of Tab 1: 首页与连接 (EDA Host quick-connect chips + active circuit sync)
      const hosts = Array.isArray(s?.hosts) ? s.hosts : [];
      const hostCard = el('section', 'cg-so-card');
      const hHead = el('div', 'cg-so-head');
      hHead.append(
        el('strong', 'cg-so-subhead', `EDA 服务器 (${hosts.length})`),
        (() => {
          const b = el('button', 'cg-so-quiet', '+ 管理 / 添加 ⤢');
          b.type = 'button';
          b.onclick = () => { void expand({ page: 'quickstart' }); };
          return b;
        })(),
      );
      hostCard.append(hHead);
      if (hosts.length) {
        const chips = el('div', 'cg-so-host-chips');
        for (const h of hosts.slice(0, 8)) {
          const ok = ['ready', 'verified', 'ok', 'connected'].includes(String(h.status || '').toLowerCase());
          const chip = el('button', `cg-so-host-chip ${ok ? 'is-ok' : ''}`);
          chip.type = 'button';
          chip.title = `${h.label || h.host_id}${h.ssh_target ? ` (${h.ssh_target})` : ''} · 点击展开连接设置`;
          chip.append(
            el('span', 'cg-so-host-mark', ok ? '✓' : '○'),
            el('span', 'cg-so-host-name', h.label || h.host_id || h.ssh_target),
          );
          chip.onclick = () => { void expand({ page: 'quickstart' }); };
          chips.append(chip);
        }
        hostCard.append(chips);
      } else {
        hostCard.append(el('p', 'cg-so-note', '尚未登记 SSH 服务器，点击右上角「+ 管理 / 添加」配置。'));
      }
      body.append(hostCard);
      body.append(renderCircuitCard({ compact: true }));
    } else if (activePage === 'hosts') {
      // Mini Mirror of Tab 2: 服务器池资源 (Live host status list with CPU/RAM/tools)
      const hosts = Array.isArray(s?.hosts) ? s.hosts : [];
      const poolCard = el('section', 'cg-so-card');
      const pHead = el('div', 'cg-so-head');
      pHead.append(
        el('strong', 'cg-so-subhead', `服务器池 (${hosts.length})`),
        (() => {
          const b = el('button', 'cg-so-quiet', '展开资源监控 ⤢');
          b.type = 'button';
          b.onclick = () => { void expand({ page: 'hosts' }); };
          return b;
        })(),
      );
      poolCard.append(pHead);
      if (hosts.length) {
        const list = el('div', 'cg-so-host-list');
        for (const h of hosts) {
          const ok = ['ready', 'verified', 'ok', 'connected'].includes(String(h.status || '').toLowerCase());
          const row = el('div', 'cg-so-host-row');
          const top = el('div', 'cg-so-head');
          const left = el('div', 'cg-so-row');
          left.append(
            el('span', `cg-so-dot ${ok ? 'is-ok' : ''}`, ''),
            el('strong', 'cg-so-run-title', h.label || h.host_id),
          );
          const statBits = [];
          if (typeof h.cpu_pct === 'number') statBits.push(`CPU ${Math.round(h.cpu_pct)}%`);
          if (typeof h.ram_pct === 'number') statBits.push(`RAM ${Math.round(h.ram_pct)}%`);
          if (!statBits.length) statBits.push(ok ? '已就绪' : '待探测');
          top.append(left, el('span', `cg-so-pill ${ok ? 'is-ok' : ''}`, statBits.join(' · ')));
          row.append(top);
          const metaParts = [h.ssh_target, ...(Array.isArray(h.simulators) ? h.simulators.slice(0, 3) : [])].filter(Boolean);
          if (metaParts.length) row.append(el('div', 'cg-so-run-meta', metaParts.join(' · ')));
          list.append(row);
        }
        poolCard.append(list);
      } else {
        poolCard.append(el('p', 'cg-so-note', '暂无已登记节点，展开服务器池以添加或批量导入。'));
      }
      body.append(poolCard);
    } else if (activePage === 'direct') {
      // Mini Mirror of Tab 3: Agent 辅助仿真 (Active circuit sync + launch setup + night watch)
      body.append(renderCircuitCard({ compact: false }));
      const simCard = el('section', 'cg-so-card');
      const sHead = el('div', 'cg-so-head');
      sHead.append(
        el('strong', 'cg-so-subhead', 'Agent 辅助仿真与值守'),
        el('span', `cg-so-pill ${s?.watch?.enabled ? 'is-ok' : ''}`, s?.watch?.enabled ? '值守运行中' : '值守未开启'),
      );
      simCard.append(sHead);
      const summaryLine = [
        `可用服务器 ${s?.hosts_count || 0} 台`,
        `活跃任务 ${s?.active_runs_count || 0}`,
        s?.watch?.rules_count ? `守夜规则 ${s.watch.rules_count} 条` : '',
      ].filter(Boolean).join(' · ');
      simCard.append(el('p', 'cg-so-note', summaryLine));
      const openDirectBtn = el('button', 'cg-so-primary cg-so-expand-btn', '展开仿真配置与网表编辑 ⤢');
      openDirectBtn.type = 'button';
      openDirectBtn.onclick = () => { void expand({ page: 'direct', tab: 'setup' }); };
      simCard.append(openDirectBtn);
      body.append(simCard);
    } else {
      // Mini Mirror of Tab 4: 仿真总览 (Recent runs with clean Chinese status + report/waveforms)
      const runs = Array.isArray(s?.runs) ? s.runs.slice(0, 6) : [];
      const runsCard = el('section', 'cg-so-card');
      const runsHead = el('div', 'cg-so-head');
      runsHead.append(
        el('strong', 'cg-so-subhead', `仿真任务 (${s?.total_runs_count || 0})`),
        (() => {
          const b = el('button', 'cg-so-quiet', '展开总览 ⤢');
          b.type = 'button';
          b.onclick = () => { void expand({ page: 'overview' }); };
          return b;
        })(),
      );
      runsCard.append(runsHead);

      if (runs.length) {
        const list = el('div', 'cg-so-runs');
        for (const run of runs) {
          const item = el('article', 'cg-so-run-item');
          item.dataset.runId = run.run_id || '';
          const rHead = el('div', 'cg-so-head');
          rHead.append(
            el('span', 'cg-so-run-title', run.cell_name || run.run_id || '仿真任务'),
            el('span', `cg-so-pill ${runStatusKind(run.status)}`, RUN_STATUS_LABELS[run.status] || run.status || '未知'),
          );
          const metaBits = [run.simulator, run.host_id, shortTime(run.updated_at || run.created_at)].filter(Boolean);
          item.append(rHead);
          if (metaBits.length) item.append(el('div', 'cg-so-run-meta', metaBits.join(' · ')));

          const btns = el('div', 'cg-so-run-actions');
          const repBtn = el('button', run.has_ai_report ? 'cg-so-primary' : '', '报告');
          repBtn.type = 'button';
          repBtn.onclick = () => { void expand({ page: 'overview', runId: run.run_id, openReport: true }); };
          btns.append(repBtn);

          if (run.has_waveforms && typeof onOpenRunWaveforms === 'function') {
            const wfBtn = el('button', '', '波形');
            wfBtn.type = 'button';
            wfBtn.onclick = () => {
              void Promise.resolve(onOpenRunWaveforms(run.run_id, run))
                .catch(err => notify('打开波形失败：' + (err?.message || err), { kind: 'error' }));
            };
            btns.append(wfBtn);
          }
          item.append(btns);
          list.append(item);
        }
        runsCard.append(list);
      } else {
        runsCard.append(el('p', 'cg-so-note', '暂无仿真任务，可在「仿真」页签同步电路并提交运行。'));
      }
      body.append(runsCard);
    }

    root.append(body);

    if (localBackendRoot) {
      const fold = el('details', 'cg-so-fold');
      fold.append(el('summary', '', '本地开源仿真 (ngspice / Xyce)'), localBackendRoot);
      root.append(fold);
    }

    if (legacyRoot) {
      const fold = el('details', 'cg-so-fold');
      fold.append(el('summary', '', '经典分步向导'), legacyRoot);
      root.append(fold);
    }
  }

  const densityTarget = container.closest?.('.studio-panel-simulation') || container;
  const density = observePanelDensity(densityTarget, {
    target: root,
    thresholds: 'simulation',
    onChange: next => {
      if (state.density !== next) {
        state.density = next;
        render();
      }
    },
  });
  state.density = density.getMode();

  const offAdapter = adapter?.subscribe?.(() => {
    const nextConnected = Boolean(adapter?.isConnected?.());
    if (nextConnected !== state.connected) {
      state.connected = nextConnected;
      if (nextConnected) {
        void refresh();
      } else {
        collapse();
        state.summary = null;
        state.error = '';
        state.inlineActive = false;
        render();
      }
    }
  });

  render();
  if (state.connected) {
    void refresh();
  }

  return {
    refresh,
    expand,
    collapse,
    syncActiveCircuit,
    setPage(page) {
      if (SPICEOWL_PAGES.some(p => p.id === page)) {
        state.activePage = page;
        render();
      }
    },
    render,
    setDensityForTest(width, height) {
      density.setSizeForTest(width, height);
    },
    getState: () => ({ ...state }),
    destroy() {
      disposed = true;
      clearPoll();
      density.destroy();
      offAdapter?.();
      win?.removeEventListener?.('message', onWindowMessage);
      doc?.removeEventListener?.('keydown', onKeyDown);
      overlay?.remove?.();
      overlay = null;
      overlayShell = null;
      inlineShell?.remove?.();
      inlineShell = null;
      iframe = null;
      sheet.remove?.();
      root.remove?.();
    },
  };
}
