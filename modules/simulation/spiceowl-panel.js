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
    busyHost: '',
    scanningHosts: false,
    submittingRun: false,
    busyRunId: '',
    expandedHostId: '',
    expandedRunId: '',
    runDetails: new Map(),
    hostBanner: null,
    simDraft: {
      host_id: '',
      simulator: 'spectre',
      backend: 'ssh_direct',
      cpus: 2,
      memory_gib: 8,
      queue: '',
      partition: '',
    },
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
        const activeEl = doc?.activeElement;
        const editingForm = Boolean(
          silent
          && activeEl
          && typeof root.contains === 'function'
          && root.contains(activeEl)
          && ['INPUT', 'SELECT', 'TEXTAREA'].includes(activeEl.tagName),
        );
        if (!editingForm) render();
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
    if (disposed) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    // Dedicated /ssh/setup popup posts back from the loopback SpiceOwl origin when SSH config is saved.
    if (msg.type === 'spiceowl.ssh.updated' && state.iframeOrigin && event.origin === state.iframeOrigin) {
      state.hostBanner = { kind: 'ok', text: 'SSH 配置已更新，正在刷新服务器状态…' };
      void refresh({ silent: true });
      return;
    }

    if (!iframe || event.source !== iframe.contentWindow) return;
    if (!state.iframeOrigin || event.origin !== state.iframeOrigin) return;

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

  function openSshWizard(alias = '') {
    const url = adapter?.sshSetupUrl?.(alias) || (
      state.iframeBaseUrl ? `${state.iframeBaseUrl.replace(/\/$/, '')}/ssh/setup${alias ? `?alias=${encodeURIComponent(alias)}` : ''}` : ''
    );
    if (!url) {
      notify('SpiceOwl 连接器尚未就绪，请先连接本机。', { kind: 'warning' });
      return;
    }
    if (typeof openExternalUrl === 'function') {
      openExternalUrl(url, { popup: true, allowOpener: true, name: 'spiceowl_ssh_setup' });
    } else {
      notify('请在浏览器中打开 SSH 配置向导：' + url);
    }
  }

  const hasDirectApi = () => (typeof adapter?.isDirectConnector === 'function' ? Boolean(adapter.isDirectConnector()) : true);

  async function toggleHostAlias(alias, isConnected) {
    if (!alias || state.busyHost) return;
    state.busyHost = alias;
    state.hostBanner = null;
    render();
    try {
      if (isConnected) {
        if (!hasDirectApi() || typeof adapter?.disconnectHost !== 'function') {
          notify('当前连接模式不支持原地断开主机。', { kind: 'warning' });
          return;
        }
        await adapter.disconnectHost(alias);
        if (disposed) return;
        state.hostBanner = { kind: 'info', text: `已断开 ${alias}（保留本机 SSH 配置，再次点击可重连）。` };
        notify(`已断开服务器 ${alias}。`);
      } else {
        if (!hasDirectApi() || typeof adapter?.quickConnectHost !== 'function') {
          openSshWizard(alias);
          return;
        }
        const res = await adapter.quickConnectHost(alias);
        if (disposed) return;
        if (res?.ok !== false && res?.host) {
          state.simDraft.host_id = res.host.host_id || alias;
          state.hostBanner = { kind: 'ok', text: `已验证并连接 ${alias}。` };
          notify(`已连通服务器 ${alias}。`);
        } else {
          const failStep = (res?.diagnosis?.steps || []).find(st => !st.ok);
          state.hostBanner = {
            kind: 'warn',
            alias,
            text: failStep?.detail || `${alias} 尚未免密连通，可在 SSH 向导中一键修复。`,
          };
        }
      }
      await refresh({ silent: true });
    } catch (error) {
      if (!disposed) {
        state.hostBanner = { kind: 'warn', alias, text: error?.message || `操作 ${alias} 失败。` };
        notify(`操作服务器 ${alias} 失败：` + (error?.message || error), { kind: 'warning' });
      }
    } finally {
      if (!disposed) {
        state.busyHost = '';
        render();
      }
    }
  }

  async function scanPoolResources(hostIds = null) {
    if (state.scanningHosts) return;
    if (!hasDirectApi() || typeof adapter?.scanResources !== 'function') {
      void expand({ page: 'hosts' });
      return;
    }
    state.scanningHosts = true;
    render();
    try {
      await adapter.scanResources(hostIds);
      if (disposed) return;
      await refresh({ silent: true });
      notify(hostIds?.length ? `已刷新 ${hostIds.join(', ')} 资源状态。` : '已刷新全部服务器池资源状态。');
    } catch (error) {
      if (!disposed) notify('扫描服务器资源失败：' + (error?.message || error), { kind: 'warning' });
    } finally {
      if (!disposed) {
        state.scanningHosts = false;
        render();
      }
    }
  }

  async function probeSingleHost(hostId) {
    if (!hostId || state.busyHost) return;
    if (!hasDirectApi() || typeof adapter?.probeHost !== 'function') {
      void expand({ page: 'hosts' });
      return;
    }
    state.busyHost = hostId;
    render();
    try {
      await adapter.probeHost(hostId);
      if (disposed) return;
      await refresh({ silent: true });
      notify(`已完成主机 ${hostId} 连通性与工具校验。`);
    } catch (error) {
      if (!disposed) notify(`校验主机 ${hostId} 失败：` + (error?.message || error), { kind: 'warning' });
    } finally {
      if (!disposed) {
        state.busyHost = '';
        render();
      }
    }
  }

  async function submitDirectSimulation() {
    if (state.submittingRun) return;
    if (!hasDirectApi() || typeof adapter?.submitRun !== 'function') {
      void expand({ page: 'direct', tab: 'setup' });
      return;
    }
    const circuit = getActiveCircuit?.();
    const entry = circuit?.entryPayload;
    if (!entry?.netlist_text) {
      notify('当前画布暂无可仿真的网表源码，请先打开电路库或导入网表。', { kind: 'warning' });
      return;
    }
    const hosts = Array.isArray(state.summary?.hosts) ? state.summary.hosts : [];
    const targetHostId = state.simDraft.host_id || hosts.find(h => h.verified || h.status === 'ready')?.host_id || hosts[0]?.host_id || '';
    if (!targetHostId) {
      notify('请先在「连接」页签连通至少一台 EDA 服务器。', { kind: 'warning' });
      state.activePage = 'quickstart';
      render();
      return;
    }
    state.submittingRun = true;
    render();
    try {
      const cellSlug = String(entry.cell_name || entry.project_name || 'circuit')
        .replace(/[^A-Za-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'circuit';
      const simKind = state.simDraft.simulator || 'spectre';
      const payload = {
        run_key: `cd-${cellSlug}-${Date.now().toString(36)}`,
        host_id: targetHostId,
        simulator: simKind,
        backend: state.simDraft.backend || 'ssh_direct',
        cpus: Math.max(1, Math.min(64, Math.round(Number(state.simDraft.cpus) || 2))),
        memory_gib: Math.max(1, Math.min(512, Number(state.simDraft.memory_gib) || 8)),
        output_format: simKind === 'ngspice' ? 'psfascii' : 'psfbin',
        netlist_text: entry.netlist_text,
        source_origin: 'circuitgit',
      };
      if (entry.support_files && Object.keys(entry.support_files).length) payload.support_files = entry.support_files;
      if (entry.project_name) payload.project_name = entry.project_name;
      if (entry.library_name) payload.library_name = entry.library_name;
      if (entry.cell_name) payload.cell_name = entry.cell_name;
      if (entry.view_name) payload.view_name = entry.view_name;
      if (payload.backend === 'lsf' && state.simDraft.queue.trim()) {
        payload.scheduler = { queue: state.simDraft.queue.trim() };
      } else if (payload.backend === 'slurm' && state.simDraft.partition.trim()) {
        payload.scheduler = { partition: state.simDraft.partition.trim() };
      }
      const res = await adapter.submitRun(payload);
      if (disposed) return;
      const runId = res?.run?.run_id || '';
      notify(`已提交远端仿真${runId ? `（${runId}）` : ''}至 ${targetHostId}。`);
      state.activePage = 'overview';
      if (runId) state.expandedRunId = runId;
      await refresh({ silent: true });
    } catch (error) {
      if (!disposed) notify('提交仿真失败：' + (error?.message || error), { kind: 'error' });
    } finally {
      if (!disposed) {
        state.submittingRun = false;
        render();
      }
    }
  }

  async function openRunReportDirectly(run) {
    if (!run?.run_id) return;
    if (state.busyRunId) return;
    const directUrl = adapter?.aiReportUrl?.(run.run_id) || '';
    if (run.has_ai_report && directUrl && typeof openExternalUrl === 'function') {
      openExternalUrl(directUrl);
      return;
    }
    if (hasDirectApi() && typeof adapter?.generateFastReport === 'function') {
      state.busyRunId = run.run_id;
      render();
      try {
        await adapter.generateFastReport(run.run_id);
        if (disposed) return;
        await refresh({ silent: true });
        const readyUrl = adapter?.aiReportUrl?.(run.run_id) || '';
        if (readyUrl && typeof openExternalUrl === 'function') {
          openExternalUrl(readyUrl);
        }
        notify(`已为 ${run.cell_name || run.run_id} 生成快速分析报告。`);
      } catch (error) {
        if (!disposed) notify('生成分析报告失败：' + (error?.message || error), { kind: 'warning' });
      } finally {
        if (!disposed) {
          state.busyRunId = '';
          render();
        }
      }
      return;
    }
    void expand({ page: 'overview', runId: run.run_id, openReport: true });
  }

  async function performRunAction(runId, op, label) {
    if (!runId || state.busyRunId || !hasDirectApi() || typeof adapter?.runAction !== 'function') return;
    state.busyRunId = runId;
    render();
    try {
      await adapter.runAction(runId, op);
      if (disposed) return;
      state.runDetails.delete(runId);
      await refresh({ silent: true });
      notify(`已执行「${label}」(${runId})。`);
    } catch (error) {
      if (!disposed) notify(`${label}失败：` + (error?.message || error), { kind: 'warning' });
    } finally {
      if (!disposed) {
        state.busyRunId = '';
        render();
      }
    }
  }

  async function toggleRunDetails(runId) {
    if (!runId) return;
    if (state.expandedRunId === runId) {
      state.expandedRunId = '';
      render();
      return;
    }
    state.expandedRunId = runId;
    render();
    if (!state.runDetails.has(runId)) {
      if (!hasDirectApi() || typeof adapter?.inspectRun !== 'function') {
        state.runDetails.set(runId, { error: '当前连接模式仅提供摘要，点击右上角 ⤢ 可展开完整详情。' });
        render();
        return;
      }
      try {
        const detail = await adapter.inspectRun(runId);
        if (!disposed) {
          state.runDetails.set(runId, detail || { error: '暂未返回更多运行详情。' });
          render();
        }
      } catch (err) {
        if (!disposed) {
          state.runDetails.set(runId, { error: err?.message || '读取任务详情失败，请稍后重试。' });
          render();
        }
      }
    }
  }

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
    // Sync directly in place inside the compact panel instead of jumping into the full overlay.
    syncBtn.onclick = () => { void syncActiveCircuit({ openAfter: false }); };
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
      // Mini Mirror of Tab 1: 首页与连接 — direct in-place quick-connect/disconnect & SSH setup popup
      const hosts = Array.isArray(s?.hosts) ? s.hosts : [];
      const aliases = Array.isArray(s?.ssh_aliases) ? s.ssh_aliases : [];
      const isHostReady = h => Boolean(
        h?.verified || ['ready', 'verified', 'ok', 'connected'].includes(String(h?.status || '').toLowerCase()),
      );
      const jumpTargets = new Set(
        aliases.flatMap(a => String(a?.proxy_jump || '').split(',').map(x => x.trim()).filter(Boolean)),
      );
      const entries = [];
      const seenAliases = new Set();
      for (const a of aliases) {
        const alias = String(a?.alias || '').trim();
        if (!alias || seenAliases.has(alias)) continue;
        seenAliases.add(alias);
        const norm = alias.replace(/[^A-Za-z0-9_-]/g, '-');
        const matched = hosts.find(h => (
          h.host_id === alias
          || h.host_id === norm
          || h.ssh_target === alias
          || (a.registered_host_id && h.host_id === a.registered_host_id)
        ));
        const connected = Boolean(a.verified === true || (matched && isHostReady(matched)));
        const isJumpOnly = !connected && jumpTargets.has(alias);
        entries.push({
          alias,
          label: alias,
          sub: a.hostname ? `${a.user ? `${a.user}@` : ''}${a.hostname}` : (matched?.ssh_target || ''),
          connected,
          isJumpOnly,
        });
      }
      for (const h of hosts) {
        const alias = String(h.ssh_target || h.host_id || '').trim();
        if (!alias || seenAliases.has(alias)) continue;
        seenAliases.add(alias);
        entries.push({
          alias,
          label: h.label || h.host_id || alias,
          sub: h.ssh_target && h.ssh_target !== h.label ? h.ssh_target : '',
          connected: isHostReady(h),
          isJumpOnly: false,
        });
      }
      entries.sort((a, b) => {
        if (a.isJumpOnly !== b.isJumpOnly) return a.isJumpOnly ? 1 : -1;
        if (a.connected !== b.connected) return a.connected ? -1 : 1;
        return 0;
      });
      const readyCount = entries.filter(e => e.connected).length;

      const hostCard = el('section', 'cg-so-card');
      const hHead = el('div', 'cg-so-head');
      const addSshBtn = el('button', 'cg-so-quiet', '+ 添加 SSH ↗');
      addSshBtn.type = 'button';
      addSshBtn.dataset.action = 'ssh-wizard';
      addSshBtn.title = '打开 SSH 服务器配置向导（独立弹窗，不跳大面板）';
      addSshBtn.onclick = () => { openSshWizard(); };
      hHead.append(
        el('strong', 'cg-so-subhead', `EDA 服务器 (${readyCount}/${entries.length})`),
        addSshBtn,
      );
      hostCard.append(hHead);
      if (entries.length) {
        const chips = el('div', 'cg-so-host-chips');
        for (const item of entries.slice(0, 12)) {
          const isBusy = state.busyHost === item.alias;
          const cls = `cg-so-host-chip${item.connected ? ' is-ok' : (item.isJumpOnly ? ' is-jump' : '')}${isBusy ? ' is-busy' : ''}`;
          const chip = el('button', cls);
          chip.type = 'button';
          chip.dataset.action = 'host-toggle';
          chip.dataset.alias = item.alias;
          chip.dataset.connected = String(item.connected);
          chip.disabled = Boolean(state.busyHost);
          chip.title = item.connected
            ? `${item.label}${item.sub ? ` (${item.sub})` : ''} · 已连接，点击原地断开`
            : item.isJumpOnly
              ? `${item.label}${item.sub ? ` (${item.sub})` : ''} · 跳板机节点，点击也可直连`
              : `${item.label}${item.sub ? ` (${item.sub})` : ''} · 未连接，点击原地验证并连接`;
          chip.append(
            el('span', 'cg-so-host-mark', isBusy ? '…' : (item.connected ? '✓' : '○')),
            el('span', 'cg-so-host-name', item.label),
          );
          chip.onclick = () => { void toggleHostAlias(item.alias, item.connected); };
          chips.append(chip);
        }
        hostCard.append(chips);
      } else {
        hostCard.append(el('p', 'cg-so-note', '未检测到 SSH 别名或已连接服务器，点击「+ 添加 SSH ↗」直接配置。'));
      }
      if (state.hostBanner?.text) {
        const bCls = state.hostBanner.kind === 'warn'
          ? 'cg-so-warn cg-so-host-banner'
          : state.hostBanner.kind === 'ok'
            ? 'cg-so-host-banner is-ok'
            : 'cg-so-host-banner';
        const banner = el('div', bCls);
        banner.append(el('span', '', state.hostBanner.text));
        if (state.hostBanner.kind === 'warn' && state.hostBanner.alias) {
          const fixBtn = el('button', 'cg-so-primary', '向导修复 ↗');
          fixBtn.type = 'button';
          fixBtn.dataset.action = 'ssh-wizard-fix';
          fixBtn.onclick = () => { openSshWizard(state.hostBanner.alias); };
          banner.append(fixBtn);
        }
        hostCard.append(banner);
      }
      body.append(hostCard);
      body.append(renderCircuitCard({ compact: true }));
    } else if (activePage === 'hosts') {
      // Mini Mirror of Tab 2: 服务器池资源 — live scan, single-host probe & direct sim selection in place
      const hosts = Array.isArray(s?.hosts) ? s.hosts : [];
      const poolCard = el('section', 'cg-so-card');
      const pHead = el('div', 'cg-so-head');
      const scanBtn = el('button', 'cg-so-quiet', state.scanningHosts ? '扫描中…' : '扫描资源');
      scanBtn.type = 'button';
      scanBtn.dataset.action = 'scan-hosts';
      scanBtn.disabled = state.scanningHosts || !hosts.length;
      scanBtn.title = '原地扫描全部服务器 CPU / 内存与 EDA 工具状态';
      scanBtn.onclick = () => { void scanPoolResources(); };
      pHead.append(
        el('strong', 'cg-so-subhead', `服务器池 (${hosts.length})`),
        scanBtn,
      );
      poolCard.append(pHead);
      if (hosts.length) {
        const list = el('div', 'cg-so-host-list');
        for (const h of hosts) {
          const ok = Boolean(h.verified || ['ready', 'verified', 'ok', 'connected'].includes(String(h.status || '').toLowerCase()));
          const expanded = state.expandedHostId === h.host_id;
          const row = el('div', `cg-so-host-row${expanded ? ' is-open' : ''}`);
          row.dataset.hostId = h.host_id || '';

          const topBtn = el('button', 'cg-so-host-head-btn');
          topBtn.type = 'button';
          topBtn.dataset.action = 'host-expand';
          topBtn.dataset.hostId = h.host_id || '';
          topBtn.setAttribute('aria-expanded', String(expanded));
          const left = el('span', 'cg-so-row');
          left.append(
            el('span', `cg-so-dot ${ok ? 'is-ok' : ''}`, ''),
            el('strong', 'cg-so-run-title', h.label || h.host_id),
          );
          const statBits = [];
          if (typeof h.cpu_pct === 'number') statBits.push(`CPU ${Math.round(h.cpu_pct)}%`);
          if (typeof h.ram_pct === 'number') statBits.push(`RAM ${Math.round(h.ram_pct)}%`);
          if (!statBits.length) statBits.push(ok ? '已就绪' : '待探测');
          const right = el('span', 'cg-so-row');
          right.append(
            el('span', `cg-so-pill ${ok ? 'is-ok' : ''}`, statBits.join(' · ')),
            el('span', 'cg-so-caret', expanded ? '▾' : '▸'),
          );
          topBtn.append(left, right);
          topBtn.onclick = () => {
            state.expandedHostId = expanded ? '' : h.host_id;
            render();
          };
          row.append(topBtn);

          const metaParts = [h.ssh_target, ...(Array.isArray(h.simulators) ? h.simulators.slice(0, 4) : [])].filter(Boolean);
          if (metaParts.length) row.append(el('div', 'cg-so-run-meta', metaParts.join(' · ')));

          if (expanded) {
            const detail = el('div', 'cg-so-host-detail');
            const isBusy = state.busyHost === h.host_id || state.scanningHosts;
            const probeBtn = el('button', '', state.busyHost === h.host_id ? '检测中…' : '测连通');
            probeBtn.type = 'button';
            probeBtn.dataset.action = 'host-probe';
            probeBtn.disabled = isBusy;
            probeBtn.onclick = () => { void probeSingleHost(h.host_id); };

            const oneScanBtn = el('button', '', '扫资源');
            oneScanBtn.type = 'button';
            oneScanBtn.dataset.action = 'host-scan';
            oneScanBtn.disabled = isBusy;
            oneScanBtn.onclick = () => { void scanPoolResources([h.host_id]); };

            const useBtn = el('button', 'cg-so-primary', '用此机仿真');
            useBtn.type = 'button';
            useBtn.dataset.action = 'host-use-sim';
            useBtn.onclick = () => {
              state.simDraft.host_id = h.host_id;
              state.activePage = 'direct';
              render();
            };
            detail.append(probeBtn, oneScanBtn, useBtn);
            row.append(detail);
          }
          list.append(row);
        }
        poolCard.append(list);
      } else {
        poolCard.append(el('p', 'cg-so-note', '暂无已连接节点，可先在「连接」页签点选主机或直接添加 SSH。'));
        const addBtn = el('button', 'cg-so-primary', '+ 添加 SSH 服务器 ↗');
        addBtn.type = 'button';
        addBtn.dataset.action = 'ssh-wizard';
        addBtn.onclick = () => { openSshWizard(); };
        poolCard.append(addBtn);
      }
      body.append(poolCard);
    } else if (activePage === 'direct') {
      // Mini Mirror of Tab 3: 仿真 — active circuit sync + in-place remote simulation submit
      body.append(renderCircuitCard({ compact: false }));
      const hosts = Array.isArray(s?.hosts) ? s.hosts : [];
      if (!state.simDraft.host_id && hosts.length) {
        const preferred = hosts.find(h => h.verified || h.status === 'ready') || hosts[0];
        if (preferred?.host_id) state.simDraft.host_id = preferred.host_id;
      }
      const circuit = getActiveCircuit?.();
      const simCard = el('section', 'cg-so-card');
      const sHead = el('div', 'cg-so-head');
      const watchOn = Boolean(s?.watch?.enabled);
      const watchTag = el('button', `cg-so-watch-chip ${watchOn ? 'is-on' : ''}`, watchOn ? '值守运行中' : '值守未开启');
      watchTag.type = 'button';
      watchTag.disabled = state.togglingWatch;
      watchTag.title = '原地切换夜间值守';
      watchTag.onclick = () => { void toggleNightWatch(); };
      sHead.append(
        el('strong', 'cg-so-subhead', '远端仿真提交'),
        watchTag,
      );
      simCard.append(sHead);

      const form = el('div', 'cg-so-sim-form');

      // Row 1: Target Host
      const hostField = el('label', 'cg-so-field');
      hostField.append(el('span', 'cg-so-field-label', '目标服务器'));
      const hostSel = el('select', 'cg-so-select');
      hostSel.dataset.field = 'host_id';
      if (hosts.length) {
        for (const h of hosts) {
          const opt = el('option', '', `${h.label || h.host_id}${h.verified || h.status === 'ready' ? ' · 就绪' : ''}`);
          opt.value = h.host_id;
          if (h.host_id === state.simDraft.host_id) opt.selected = true;
          hostSel.append(opt);
        }
        hostSel.value = state.simDraft.host_id || hosts[0].host_id;
      } else {
        const opt = el('option', '', '尚未连接服务器（请先在「连接」页签点选）');
        opt.value = '';
        hostSel.append(opt);
        hostSel.disabled = true;
      }
      hostSel.onchange = () => { state.simDraft.host_id = hostSel.value; };
      hostField.append(hostSel);
      form.append(hostField);

      // Row 2: Simulator + Backend
      const grid1 = el('div', 'cg-so-field-grid');
      const simField = el('label', 'cg-so-field');
      simField.append(el('span', 'cg-so-field-label', '仿真器'));
      const simSel = el('select', 'cg-so-select');
      simSel.dataset.field = 'simulator';
      for (const [val, lbl] of [['spectre', 'Spectre'], ['ngspice', 'ngspice']]) {
        const opt = el('option', '', lbl);
        opt.value = val;
        if (val === state.simDraft.simulator) opt.selected = true;
        simSel.append(opt);
      }
      simSel.value = state.simDraft.simulator;
      simSel.onchange = () => { state.simDraft.simulator = simSel.value; };
      simField.append(simSel);

      const bkField = el('label', 'cg-so-field');
      bkField.append(el('span', 'cg-so-field-label', '调度后端'));
      const bkSel = el('select', 'cg-so-select');
      bkSel.dataset.field = 'backend';
      for (const [val, lbl] of [['ssh_direct', 'SSH 直连'], ['lsf', 'LSF 队列'], ['slurm', 'Slurm 分区']]) {
        const opt = el('option', '', lbl);
        opt.value = val;
        if (val === state.simDraft.backend) opt.selected = true;
        bkSel.append(opt);
      }
      bkSel.value = state.simDraft.backend;
      bkSel.onchange = () => {
        state.simDraft.backend = bkSel.value;
        render();
      };
      bkField.append(bkSel);
      grid1.append(simField, bkField);
      form.append(grid1);

      // Row 3: CPUs + Memory
      const grid2 = el('div', 'cg-so-field-grid');
      const cpuField = el('label', 'cg-so-field');
      cpuField.append(el('span', 'cg-so-field-label', '核数 (CPU)'));
      const cpuInp = el('input', 'cg-so-input');
      cpuInp.type = 'number';
      cpuInp.min = '1';
      cpuInp.max = '64';
      cpuInp.value = String(state.simDraft.cpus || 2);
      cpuInp.dataset.field = 'cpus';
      const syncCpu = () => { state.simDraft.cpus = Number(cpuInp.value) || 2; };
      cpuInp.oninput = syncCpu;
      cpuInp.onchange = syncCpu;
      cpuField.append(cpuInp);

      const memField = el('label', 'cg-so-field');
      memField.append(el('span', 'cg-so-field-label', '内存 (GiB)'));
      const memInp = el('input', 'cg-so-input');
      memInp.type = 'number';
      memInp.min = '1';
      memInp.max = '512';
      memInp.value = String(state.simDraft.memory_gib || 8);
      memInp.dataset.field = 'memory_gib';
      const syncMem = () => { state.simDraft.memory_gib = Number(memInp.value) || 8; };
      memInp.oninput = syncMem;
      memInp.onchange = syncMem;
      memField.append(memInp);
      grid2.append(cpuField, memField);
      form.append(grid2);

      if (state.simDraft.backend === 'lsf' || state.simDraft.backend === 'slurm') {
        const isLsf = state.simDraft.backend === 'lsf';
        const qField = el('label', 'cg-so-field');
        qField.append(el('span', 'cg-so-field-label', isLsf ? 'LSF 队列（可选）' : 'Slurm 分区（可选）'));
        const qInp = el('input', 'cg-so-input');
        qInp.type = 'text';
        qInp.placeholder = isLsf ? '如 normal / analog' : '如 compute';
        qInp.value = isLsf ? state.simDraft.queue : state.simDraft.partition;
        qInp.dataset.field = isLsf ? 'queue' : 'partition';
        const syncQueue = () => {
          if (isLsf) state.simDraft.queue = qInp.value;
          else state.simDraft.partition = qInp.value;
        };
        qInp.oninput = syncQueue;
        qInp.onchange = syncQueue;
        qField.append(qInp);
        form.append(qField);
      }

      const submitBtn = el(
        'button',
        'cg-so-primary cg-so-expand-btn',
        state.submittingRun ? '正在提交远端仿真…' : '提交远端仿真',
      );
      submitBtn.type = 'button';
      submitBtn.dataset.action = 'submit-sim';
      submitBtn.disabled = state.submittingRun || !circuit?.entryPayload?.netlist_text;
      submitBtn.onclick = () => { void submitDirectSimulation(); };
      form.append(submitBtn);

      simCard.append(form);
      body.append(simCard);
    } else {
      // Mini Mirror of Tab 4: 仿真总览 — inline run details, direct standalone report, direct waveforms & run controls
      const runs = Array.isArray(s?.runs) ? s.runs.slice(0, 8) : [];
      const runsCard = el('section', 'cg-so-card');
      const runsHead = el('div', 'cg-so-head');
      const refRunsBtn = el('button', 'cg-so-quiet', state.loading ? '刷新中…' : '↻ 刷新');
      refRunsBtn.type = 'button';
      refRunsBtn.dataset.action = 'refresh-runs';
      refRunsBtn.disabled = state.loading;
      refRunsBtn.onclick = () => { void refresh(); };
      runsHead.append(
        el('strong', 'cg-so-subhead', `仿真任务 (${s?.total_runs_count || 0})`),
        refRunsBtn,
      );
      runsCard.append(runsHead);

      if (runs.length) {
        const list = el('div', 'cg-so-runs');
        for (const run of runs) {
          const expanded = state.expandedRunId === run.run_id;
          const isBusy = state.busyRunId === run.run_id;
          const item = el('article', `cg-so-run-item${expanded ? ' is-open' : ''}`);
          item.dataset.runId = run.run_id || '';

          const rHeadBtn = el('button', 'cg-so-run-head-btn');
          rHeadBtn.type = 'button';
          rHeadBtn.dataset.action = 'run-toggle';
          rHeadBtn.dataset.runId = run.run_id || '';
          rHeadBtn.setAttribute('aria-expanded', String(expanded));
          rHeadBtn.append(
            el('span', 'cg-so-run-title', run.cell_name || run.run_id || '仿真任务'),
            (() => {
              const wrap = el('span', 'cg-so-row');
              wrap.append(
                el('span', `cg-so-pill ${runStatusKind(run.status)}`, RUN_STATUS_LABELS[run.status] || run.status || '未知'),
                el('span', 'cg-so-caret', expanded ? '▾' : '▸'),
              );
              return wrap;
            })(),
          );
          rHeadBtn.onclick = () => { void toggleRunDetails(run.run_id); };
          item.append(rHeadBtn);

          const metaBits = [run.simulator, run.host_id, shortTime(run.updated_at || run.created_at)].filter(Boolean);
          if (metaBits.length) item.append(el('div', 'cg-so-run-meta', metaBits.join(' · ')));

          if (expanded) {
            const detailBox = el('div', 'cg-so-run-detail');
            const detail = state.runDetails.get(run.run_id);
            if (!detail) {
              detailBox.append(el('span', 'cg-so-note', '正在读取任务详情…'));
            } else if (detail.error) {
              detailBox.append(el('div', 'cg-so-run-detail-line', detail.error));
            } else {
              const dRun = detail.run || run;
              const dRep = detail.report || null;
              const lines = [
                `ID: ${dRun.run_id || run.run_id}`,
                dRun.backend ? `后端: ${dRun.backend}` : '',
                dRun.error_message || dRun.failure_reason ? `说明: ${dRun.error_message || dRun.failure_reason}` : '',
                dRep?.summary ? `摘要: ${dRep.summary}` : (run.summary ? `摘要: ${run.summary}` : ''),
              ].filter(Boolean);
              for (const ln of lines) {
                detailBox.append(el('div', 'cg-so-run-detail-line', ln));
              }
            }
            item.append(detailBox);
          }

          const btns = el('div', 'cg-so-run-actions');
          const repLabel = isBusy
            ? '处理中…'
            : (run.has_ai_report ? '报告 ↗' : '生成报告');
          const repBtn = el('button', run.has_ai_report ? 'cg-so-primary' : '', repLabel);
          repBtn.type = 'button';
          repBtn.dataset.action = 'run-report';
          repBtn.disabled = Boolean(state.busyRunId);
          repBtn.title = run.has_ai_report
            ? '直接在新窗口打开独立仿真分析报告页面'
            : '原地生成快速分析报告并直接打开';
          repBtn.onclick = () => { void openRunReportDirectly(run); };
          btns.append(repBtn);

          if (run.has_waveforms && typeof onOpenRunWaveforms === 'function') {
            const wfBtn = el('button', '', '波形');
            wfBtn.type = 'button';
            wfBtn.dataset.action = 'run-waveforms';
            wfBtn.onclick = () => {
              void Promise.resolve(onOpenRunWaveforms(run.run_id, run))
                .catch(err => notify('打开波形失败：' + (err?.message || err), { kind: 'error' }));
            };
            btns.append(wfBtn);
          }

          if (run.active) {
            const stBtn = el('button', '', '刷新');
            stBtn.type = 'button';
            stBtn.dataset.action = 'run-status';
            stBtn.disabled = Boolean(state.busyRunId);
            stBtn.onclick = () => { void performRunAction(run.run_id, 'status', '刷新状态'); };
            btns.append(stBtn);

            const cancelBtn = el('button', 'cg-so-danger', '停止');
            cancelBtn.type = 'button';
            cancelBtn.dataset.action = 'run-cancel';
            cancelBtn.disabled = Boolean(state.busyRunId);
            cancelBtn.onclick = () => { void performRunAction(run.run_id, 'cancel', '停止仿真'); };
            btns.append(cancelBtn);
          } else if (!run.has_waveforms && !['failed', 'simulator_failed', 'cancelled', 'canceled', 'job_setup_failed', 'input_hash_failure', 'error'].includes(run.status)) {
            const colBtn = el('button', '', '收集');
            colBtn.type = 'button';
            colBtn.dataset.action = 'run-collect';
            colBtn.disabled = Boolean(state.busyRunId);
            colBtn.onclick = () => { void performRunAction(run.run_id, 'collect', '收集结果'); };
            btns.append(colBtn);
          }

          item.append(btns);
          list.append(item);
        }
        runsCard.append(list);
      } else {
        runsCard.append(el('p', 'cg-so-note', '暂无仿真任务，可在「仿真」页签直接提交远端运行。'));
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
