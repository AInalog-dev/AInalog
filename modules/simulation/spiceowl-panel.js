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

const SPICEOWL_PAGES = [
  { id: 'quickstart', label: '首页与 SSH' },
  { id: 'hosts', label: '服务器池' },
  { id: 'direct', label: 'Agent 仿真' },
  { id: 'overview', label: '总览与报告' },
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
  failed: '失败',
  cancelled: '已取消',
  canceled: '已取消',
};

function runStatusKind(status) {
  const s = String(status || '').toLowerCase();
  if (['running', 'submitted', 'queued', 'collecting', 'staged'].includes(s)) return 'is-active';
  if (['completed', 'collected'].includes(s)) return 'is-ok';
  if (['failed', 'error'].includes(s)) return 'is-err';
  return 'is-warn';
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
    const layoutWrap = isExpanded ? el('div', 'cg-so-expanded-grid') : root;

    const hero = el('section', 'cg-so-card cg-so-hero');
    const head = el('div', 'cg-so-head');
    head.append(el('div', 'cg-so-brand', 'SpiceOwl 仿真'));
    const headRight = el('div', 'cg-so-head-actions');

    if (!state.connected) {
      headRight.append(el('span', 'cg-so-pill', '未连接'));
    } else if (state.loading && !s) {
      headRight.append(el('span', 'cg-so-pill is-active', '唤醒中…'));
    } else if (s?.running) {
      const pillLabel = (s.active_runs_count || 0) > 0
        ? `运行中 · ${s.active_runs_count}`
        : `就绪${s.version ? ' v' + s.version : ''}`;
      headRight.append(el('span', `cg-so-pill ${(s.active_runs_count || 0) > 0 ? 'is-active' : 'is-ok'}`, pillLabel));
    } else if (state.error) {
      headRight.append(el('span', 'cg-so-pill is-err', '未就绪'));
    } else {
      headRight.append(el('span', 'cg-so-pill', '待唤醒'));
    }

    if (state.connected) {
      const refBtn = el('button', 'cg-so-quiet cg-so-icon', '↻');
      refBtn.type = 'button';
      refBtn.title = '刷新 SpiceOwl 状态（不触发远端 SSH）';
      refBtn.disabled = state.loading;
      refBtn.onclick = () => { void refresh(); };
      headRight.append(refBtn);
    }
    head.append(headRight);
    hero.append(head);

    if (!state.connected) {
      hero.append(el('p', 'cg-so-note',
        isExpanded
          ? '连接本机连接器后，本窗口将直接呈现完整的 SpiceOwl 仿真工作台，支持远端 SSH 集群、Virtuoso/Maestro 同步与 AI 诊断报告。'
          : '连接本机后可管理远端 SSH 仿真、服务器池与夜间值守；放大或弹出本窗口可展开完整 SpiceOwl 界面。'));
      if (isExpanded) {
        const list = el('ul', 'cg-so-features');
        for (const item of [
          'SSH 连接与跳板机图形向导、服务器池 / FlexLM 许可监控',
          'Maestro / Virtuoso OA 网表双向导入导出（保留 RNL 坐标布局）',
          '可编程夜间值守 (night_watch.py) 与自动化异常恢复',
          '仿真总览、AI 交互式分析报告与原理图点选探针波形',
        ]) {
          list.append(el('li', '', item));
        }
        hero.append(list);
      }
      const connBtn = el('button', 'cg-so-primary cg-so-expand-btn', '连接本机（SSH / SpiceOwl）');
      connBtn.type = 'button';
      connBtn.dataset.action = 'connect';
      connBtn.onclick = () => { onRequireConnector?.('SpiceOwl 远端 SSH 仿真工作台'); };
      hero.append(connBtn);
      layoutWrap.append(hero);
      layoutWrap.append(renderCircuitCard({ compact: !isExpanded }));
    } else {
      const expandBtn = el('button', 'cg-so-primary cg-so-expand-btn', '展开完整 SpiceOwl 界面 ⤢');
      expandBtn.type = 'button';
      expandBtn.dataset.action = 'expand';
      expandBtn.disabled = state.loading && !s;
      expandBtn.onclick = () => { void expand({ page: state.activePage || 'quickstart' }); };
      hero.append(expandBtn);

      if (s?.running) {
        const metrics = el('div', 'cg-so-compact-metrics');
        const hostBtn = el('button', 'cg-so-metric-pill', `服务器 ${s.hosts_count || 0}`);
        hostBtn.type = 'button';
        hostBtn.dataset.shortcut = 'hosts';
        hostBtn.onclick = () => { void expand({ page: 'hosts' }); };
        const runsBtn = el('button', 'cg-so-metric-pill', `任务 ${s.total_runs_count || 0}`);
        runsBtn.type = 'button';
        runsBtn.dataset.shortcut = 'overview';
        runsBtn.onclick = () => { void expand({ page: 'overview' }); };
        const watchEnabled = Boolean(s.watch?.enabled);
        const watchBtn = el('button', `cg-so-metric-pill ${watchEnabled ? 'is-on' : ''}`, `值守: ${watchEnabled ? '开' : '关'}`);
        watchBtn.type = 'button';
        watchBtn.dataset.action = 'watch-toggle';
        watchBtn.disabled = state.togglingWatch;
        watchBtn.title = '切换夜间值守 (night_watch.py)';
        watchBtn.onclick = () => { void toggleNightWatch(); };
        metrics.append(hostBtn, runsBtn, watchBtn);
        hero.append(metrics);
      } else {
        const grid = el('div', 'cg-so-shortcuts');
        for (const page of SPICEOWL_PAGES) {
          const btn = el('button', 'cg-so-shortcut', page.label);
          btn.type = 'button';
          btn.dataset.shortcut = page.id;
          btn.onclick = () => { void expand({ page: page.id }); };
          grid.append(btn);
        }
        hero.append(grid);
      }

      if (s?.note) hero.append(el('p', 'cg-so-warn', s.note));
      if (state.error) hero.append(el('p', 'cg-so-error', state.error));
      layoutWrap.append(hero);
      layoutWrap.append(renderCircuitCard({ compact: !isExpanded }));

      // Concise recent runs preview in compact mode (top 3 runs)
      if (s?.running) {
        const runs = Array.isArray(s.runs) ? s.runs.slice(0, isExpanded ? 6 : 3) : [];
        const runsCard = el('section', 'cg-so-card');
        const runsHead = el('div', 'cg-so-head');
        runsHead.append(
          el('strong', 'cg-so-subhead', `最近任务 (${s.total_runs_count || 0})`),
          (() => {
            const b = el('button', 'cg-so-quiet', '全部 →');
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
          runsCard.append(el('p', 'cg-so-note', '暂无任务，点击上方同步或展开 SpiceOwl 提交仿真。'));
        }
        layoutWrap.append(runsCard);
      }
    }

    if (layoutWrap !== root) root.append(layoutWrap);

    if (localBackendRoot) {
      const fold = el('details', 'cg-so-fold');
      if (isExpanded) fold.open = true;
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
