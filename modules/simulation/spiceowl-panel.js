/**
 * Shared CircuitGit <-> SpiceOwl compact dock + expandable full-window UI.
 *
 * Pure shared browser module: never imports from apps/ and never calls window.open
 * directly (host window open / connector / AI / RNL / waveform actions are injected).
 */

const SPICEOWL_PAGES = [
  { id: 'quickstart', label: '首页与 SSH', icon: '🚀' },
  { id: 'hosts', label: '服务器池', icon: '🖥️' },
  { id: 'direct', label: 'Agent 仿真', icon: '⚡' },
  { id: 'overview', label: '总览与报告', icon: '📊' },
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
  root.setAttribute('aria-label', 'SpiceOwl 仿真工作台');
  container.replaceChildren(root);

  const state = {
    connected: Boolean(adapter?.isConnected?.()),
    loading: false,
    syncing: false,
    togglingWatch: false,
    summary: null,
    error: '',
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
  let iframe = null;
  let overlayStatus = null;
  let overlayTabButtons = new Map();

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
    const shouldPoll = (state.summary.active_runs_count || 0) > 0 || state.overlayOpen;
    if (!shouldPoll) return;
    pollTimer = setInterval(() => {
      if (!disposed && state.connected && !state.loading) {
        void refresh({ silent: true });
      }
    }, pollIntervalMs);
  }

  async function refresh({ silent = false } = {}) {
    if (disposed) return null;
    state.connected = Boolean(adapter?.isConnected?.());
    if (!state.connected) {
      state.summary = null;
      state.error = '';
      state.loading = false;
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
      if (data?.standalone_url) {
        try {
          const parsed = new URL(data.standalone_url);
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
      } else if (state.overlayOpen && iframe?.contentWindow && state.iframeOrigin) {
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

  function updateOverlayTabs() {
    for (const [id, btn] of overlayTabButtons.entries()) {
      btn.classList.toggle('is-active', id === state.activePage);
      btn.setAttribute('aria-pressed', String(id === state.activePage));
    }
  }

  function ensureOverlay() {
    if (overlay) return overlay;
    overlay = el('div', 'cg-so-overlay');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'SpiceOwl 完整仿真工作台');
    overlay.hidden = true;

    const shell = el('div', 'cg-so-overlay-shell');
    const bar = el('header', 'cg-so-overlay-bar');
    const left = el('div', 'cg-so-overlay-left');
    const closeBtn = el('button', '', '← 收起回原理图');
    closeBtn.type = 'button';
    closeBtn.dataset.action = 'collapse';
    closeBtn.onclick = () => collapse();
    const title = el('strong', '', '🦉 SpiceOwl');
    const agentBadge = el('span', 'cg-so-pill is-ok', '统一 Agent: CircuitGit');
    left.append(closeBtn, title, agentBadge);

    const tabs = el('nav', 'cg-so-overlay-tabs');
    tabs.setAttribute('aria-label', 'SpiceOwl 页面');
    overlayTabButtons = new Map();
    for (const page of SPICEOWL_PAGES) {
      const btn = el('button', 'cg-so-overlay-tab', `${page.icon} ${page.label}`);
      btn.type = 'button';
      btn.dataset.page = page.id;
      btn.onclick = () => {
        void expand({ page: page.id });
      };
      overlayTabButtons.set(page.id, btn);
      tabs.append(btn);
    }

    const right = el('div', 'cg-so-overlay-right');
    const syncBtn = el('button', '', '🔄 同步当前电路');
    syncBtn.type = 'button';
    syncBtn.dataset.action = 'overlay-sync';
    syncBtn.onclick = () => { void syncActiveCircuit({ openAfter: false }); };
    const extBtn = el('button', 'cg-so-quiet', '↗ 独立标签页');
    extBtn.type = 'button';
    extBtn.dataset.action = 'overlay-external';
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
    overlayStatus = el('div', 'cg-so-overlay-status', '');
    overlayStatus.hidden = true;

    iframe = doc.createElement('iframe');
    iframe.className = 'cg-so-overlay-frame';
    iframe.title = 'SpiceOwl 完整仿真工作台';
    iframe.setAttribute('allow', 'clipboard-write');
    iframe.addEventListener('load', () => {
      state.iframeLoaded = true;
      if (overlayStatus) overlayStatus.hidden = true;
    });

    shell.append(bar, overlayStatus, iframe);
    overlay.append(shell);
    overlay.addEventListener('click', event => {
      if (event.target === overlay) collapse();
    });
    doc.body?.append?.(overlay);
    return overlay;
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
    state.activePage = SPICEOWL_PAGES.some(p => p.id === page) ? page : 'quickstart';
    state.activeTab = tab || '';
    state.overlayOpen = true;
    ensureOverlay();
    overlay.hidden = false;
    updateOverlayTabs();

    const parentOrigin = win?.location?.origin && win.location.origin !== 'null' ? win.location.origin : '';
    const nextUrl = buildSpiceOwlEmbedUrl(state.iframeBaseUrl, {
      page: state.activePage,
      parentOrigin,
      tab: state.activeTab,
      runId,
    });

    if (!iframe.src || !state.iframeLoaded || !iframe.src.startsWith(state.iframeOrigin)) {
      if (overlayStatus) {
        overlayStatus.hidden = false;
        overlayStatus.textContent = '正在加载本机 SpiceOwl 完整工作台…';
      }
      iframe.src = nextUrl;
    } else if (iframe.contentWindow && state.iframeOrigin) {
      iframe.contentWindow.postMessage({
        type: 'circuitgit.spiceowl.navigate',
        hash: state.activePage,
        tab: state.activeTab || undefined,
        run_id: runId || undefined,
        open_report: Boolean(openReport),
      }, state.iframeOrigin);
    }
    syncPoll();
    return true;
  }

  function collapse() {
    if (!state.overlayOpen) return;
    state.overlayOpen = false;
    if (overlay) overlay.hidden = true;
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
        })).catch(err => notify('转交 CircuitGit AI 失败：' + (err?.message || err), { kind: 'error' }));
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

  function renderCircuitCard() {
    const circuit = getActiveCircuit?.();
    const card = el('section', 'cg-so-card cg-so-circuit');
    const head = el('div', 'cg-so-head');
    const left = el('div', 'cg-so-row');
    left.append(el('strong', '', circuit?.label || '当前原理图'));
    if (circuit?.badge) left.append(el('span', 'cg-so-pill is-ok', circuit.badge));
    head.append(left);
    if (state.summary?.circuitgit_entry?.label) {
      head.append(el('span', 'cg-so-pill is-active', '已同步'));
    }
    card.append(head);
    if (circuit?.meta) {
      card.append(el('p', 'cg-so-circuit-meta', circuit.meta));
    }
    const bar = el('div', 'cg-so-toolbar');
    const syncBtn = el(
      'button',
      'cg-so-primary',
      state.syncing ? '同步中…' : '同步到 SpiceOwl 仿真 →',
    );
    syncBtn.type = 'button';
    syncBtn.dataset.action = 'sync-circuit';
    syncBtn.disabled = state.syncing || !circuit?.entryPayload?.netlist_text;
    syncBtn.onclick = () => { void syncActiveCircuit({ openAfter: true }); };
    bar.append(syncBtn);

    const actions = typeof circuitActions === 'function' ? circuitActions() : circuitActions;
    if (Array.isArray(actions)) {
      for (const item of actions) {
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
    root.replaceChildren();

    const s = state.summary;
    const hero = el('section', 'cg-so-card cg-so-hero');
    const head = el('div', 'cg-so-head');
    head.append(el('div', 'cg-so-brand', '🦉 SpiceOwl 仿真工作台'));
    const headRight = el('div', 'cg-so-head-actions');

    if (!state.connected) {
      headRight.append(el('span', 'cg-so-pill', '未连接本机'));
    } else if (state.loading && !s) {
      headRight.append(el('span', 'cg-so-pill is-active', '正在唤醒…'));
    } else if (s?.running) {
      const pillLabel = (s.active_runs_count || 0) > 0
        ? `运行中 · ${s.active_runs_count}`
        : `就绪${s.version ? ' · v' + s.version : ''}`;
      headRight.append(el('span', `cg-so-pill ${(s.active_runs_count || 0) > 0 ? 'is-active' : 'is-ok'}`, pillLabel));
    } else if (state.error) {
      headRight.append(el('span', 'cg-so-pill is-err', '未就绪'));
    } else {
      headRight.append(el('span', 'cg-so-pill', '待唤醒'));
    }

    if (state.connected) {
      const refBtn = el('button', 'cg-so-quiet', '↻');
      refBtn.type = 'button';
      refBtn.title = '刷新 SpiceOwl 摘要（不触发远端 SSH）';
      refBtn.disabled = state.loading;
      refBtn.onclick = () => { void refresh(); };
      headRight.append(refBtn);
    }
    head.append(headRight);
    hero.append(head);

    if (!state.connected) {
      hero.append(el('p', 'cg-so-note', '连接一次 CircuitGit 本机连接器，即可在同一窗口直接展开完整的最新版 SpiceOwl：'));
      const list = el('ul', 'cg-so-features');
      for (const item of [
        '一键 SSH 连接、跳板机图形向导与实时服务器池 / FlexLM 许可监控',
        '1-SSH 极速提交、Maestro / Virtuoso OA 网表双向导入导出（保留 RNL 布局）',
        '可编程夜间值守 (night_watch.py) 与 5 秒沙箱干跑调试',
        '仿真总览、秒级 / AI 交互式 SVG/HTML 报告与原理图点选波形',
      ]) {
        list.append(el('li', '', item));
      }
      hero.append(list);
      const connBtn = el('button', 'cg-so-primary cg-so-expand-btn', '连接本机（SSH / SpiceOwl / AI / Git）');
      connBtn.type = 'button';
      connBtn.dataset.action = 'connect';
      connBtn.onclick = () => { onRequireConnector?.('SpiceOwl 远端 SSH 仿真工作台'); };
      hero.append(connBtn);
      root.append(hero);
      root.append(renderCircuitCard());
    } else {
      const expandBtn = el('button', 'cg-so-primary cg-so-expand-btn', '⤢ 展开完整 SpiceOwl 窗口');
      expandBtn.type = 'button';
      expandBtn.dataset.action = 'expand';
      expandBtn.disabled = state.loading && !s;
      expandBtn.onclick = () => { void expand({ page: state.activePage || 'quickstart' }); };
      hero.append(expandBtn);

      const grid = el('div', 'cg-so-shortcuts');
      for (const page of SPICEOWL_PAGES) {
        const btn = el('button', 'cg-so-shortcut');
        btn.type = 'button';
        btn.dataset.shortcut = page.id;
        btn.append(el('span', '', `${page.icon} ${page.label}`));
        if (page.id === 'hosts' && s) {
          btn.append(el('span', 'cg-so-shortcut-count', `${s.hosts_count || 0} 台`));
        } else if (page.id === 'overview' && s) {
          btn.append(el('span', 'cg-so-shortcut-count', `${s.total_runs_count || 0}`));
        }
        btn.onclick = () => { void expand({ page: page.id }); };
        grid.append(btn);
      }
      hero.append(grid);
      if (s?.note) hero.append(el('p', 'cg-so-warn', s.note));
      if (state.error) hero.append(el('p', 'cg-so-error', state.error));
      root.append(hero);

      root.append(renderCircuitCard());

      // Hosts + Night Watch compact status card
      if (s?.running) {
        const envCard = el('section', 'cg-so-card');
        const envHead = el('div', 'cg-so-head');
        envHead.append(
          el('strong', '', `SSH 服务器池 (${s.hosts_count || 0})`),
          (() => {
            const b = el('button', 'cg-so-quiet', '+ 配置 SSH →');
            b.type = 'button';
            b.onclick = () => { void expand({ page: 'quickstart' }); };
            return b;
          })(),
        );
        envCard.append(envHead);

        if (Array.isArray(s.hosts) && s.hosts.length) {
          const chips = el('div', 'cg-so-chips');
          for (const h of s.hosts.slice(0, 6)) {
            const chip = el('span', 'cg-so-chip');
            const dot = el('span', `cg-so-chip-dot ${h.status === 'ready' || h.status === 'ok' ? '' : 'is-idle'}`);
            const metric = typeof h.cpu_pct === 'number' ? ` · CPU ${Math.round(h.cpu_pct)}%` : '';
            chip.append(dot, doc.createTextNode(`${h.label || h.host_id}${metric}`));
            chips.append(chip);
          }
          envCard.append(chips);
        } else {
          envCard.append(el('p', 'cg-so-note',
            s.ssh_alias_count > 0
              ? `已发现本机 ~/.ssh/config 中 ${s.ssh_alias_count} 个 SSH 别名，点击「+ 配置 SSH」一键接入。`
              : '尚未注册远端 EDA 服务器，点击「+ 配置 SSH」打开图形化 SSH 与跳板机向导。'));
        }

        // Night Watch toggle row
        const watchRow = el('div', 'cg-so-watch-row');
        const watchInfo = el('div', 'cg-so-watch-info');
        const watchEnabled = Boolean(s.watch?.enabled);
        const unread = s.watch?.unread_events || 0;
        watchInfo.append(
          el('strong', '', `🌙 夜间值守 · ${watchEnabled ? '已开启' : '未开启'}`),
          el('span', '', unread > 0 ? `${unread} 条待处理异常事件 · 可交由 CircuitGit AI 诊断` : `night_watch.py (${s.watch?.rules_count || 0} 条规则)`),
        );
        const watchActions = el('div', 'cg-so-toolbar');
        const toggleBtn = el('button', watchEnabled ? 'cg-so-primary' : '', state.togglingWatch ? '保存中…' : watchEnabled ? '关闭' : '开启');
        toggleBtn.type = 'button';
        toggleBtn.dataset.action = 'watch-toggle';
        toggleBtn.disabled = state.togglingWatch;
        toggleBtn.onclick = () => { void toggleNightWatch(); };
        const scriptBtn = el('button', 'cg-so-quiet', '脚本 →');
        scriptBtn.type = 'button';
        scriptBtn.onclick = () => { void expand({ page: 'direct', tab: 'recovery' }); };
        watchActions.append(toggleBtn, scriptBtn);
        watchRow.append(watchInfo, watchActions);
        envCard.append(watchRow);
        root.append(envCard);

        // Recent & active simulations card
        const runsCard = el('section', 'cg-so-card');
        const runsHead = el('div', 'cg-so-head');
        runsHead.append(
          el('strong', '', `最近仿真任务 (${s.total_runs_count || 0})`),
          (() => {
            const b = el('button', 'cg-so-quiet', '全部总览 →');
            b.type = 'button';
            b.onclick = () => { void expand({ page: 'overview' }); };
            return b;
          })(),
        );
        runsCard.append(runsHead);

        const runs = Array.isArray(s.runs) ? s.runs.slice(0, 6) : [];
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
            const metaBits = [
              run.project_name,
              run.simulator,
              run.host_id,
              shortTime(run.updated_at || run.created_at),
            ].filter(Boolean);
            item.append(rHead, el('div', 'cg-so-run-meta', metaBits.join(' · ')));

            const btns = el('div', 'cg-so-run-actions');
            const repBtn = el('button', run.has_ai_report ? 'cg-so-primary' : '', run.has_ai_report ? '📊 查看报告' : '📊 报告');
            repBtn.type = 'button';
            repBtn.onclick = () => { void expand({ page: 'overview', runId: run.run_id, openReport: true }); };
            btns.append(repBtn);

            if (run.has_waveforms && typeof onOpenRunWaveforms === 'function') {
              const wfBtn = el('button', '', '📈 波形');
              wfBtn.type = 'button';
              wfBtn.onclick = () => {
                void Promise.resolve(onOpenRunWaveforms(run.run_id, run))
                  .catch(err => notify('打开波形失败：' + (err?.message || err), { kind: 'error' }));
              };
              btns.append(wfBtn);
            }

            const openBtn = el('button', 'cg-so-quiet', '详情 →');
            openBtn.type = 'button';
            openBtn.onclick = () => { void expand({ page: 'overview', runId: run.run_id }); };
            btns.append(openBtn);
            item.append(btns);
            list.append(item);
          }
          runsCard.append(list);
        } else {
          runsCard.append(el('p', 'cg-so-note', '暂无直连仿真任务。点击上方「同步到 SpiceOwl 仿真」或「展开完整 SpiceOwl 窗口」即可提交。'));
        }
        root.append(runsCard);
      }
    }

    if (localBackendRoot) {
      const fold = el('details', 'cg-so-fold');
      fold.append(el('summary', '', '本地开源仿真引擎 (ngspice / Xyce · 免许可)'), localBackendRoot);
      root.append(fold);
    }

    if (legacyRoot) {
      const fold = el('details', 'cg-so-fold');
      fold.append(el('summary', '', '经典分步向导（兼容过渡模式）'), legacyRoot);
      root.append(fold);
    }
  }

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
    getState: () => ({ ...state }),
    destroy() {
      disposed = true;
      clearPoll();
      offAdapter?.();
      win?.removeEventListener?.('message', onWindowMessage);
      doc?.removeEventListener?.('keydown', onKeyDown);
      overlay?.remove?.();
      overlay = null;
      iframe = null;
      sheet.remove?.();
      root.remove?.();
    },
  };
}
