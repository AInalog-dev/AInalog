/**
 * Direct SpiceOwl Connector AI Workstation panel for ChipDock Web.
 *
 * - Talks directly to the paired SpiceOwl Connector (127.0.0.1:8765):
 *   /api/codex/backends, /status, /models, /auth, /connect, /thread, /message,
 *   /approval, /interrupt, /permission, /events (SSE), /ui-patches, and /api/mcp/*.
 * - Adaptive container density via observePanelDensity (thresholds: 'ai'):
 *   - compact (docked small or shrunk floating window): minimal 1-row header with
 *     Conversation Manager (☰), New Chat (+), status badge, and Settings (⚙) drawer.
 *   - expanded (maximized / popped out >= 620x420): inline Model & Reasoning Effort
 *     selectors + ACP/MCP switch in the top bar, plus a focused right sidebar with
 *     Conversation Manager, Circuit Context, and Live Co-Design Trajectory (no raw
 *     backend dump). Auto-degrades back to compact when resized small.
 * - Real-time Co-Design Event Bridge: translates live SSE file edits, tool calls,
 *   and ui/workspace_patch records into ChipDock liveSync events so the Schematic,
 *   Simulation, and Waveform windows update step-by-step alongside the AI.
 */

import { observePanelDensity } from '../../../modules/workspace/panel-density.js';
import { buildSchematicGroupedTimeline } from '../../../modules/workspace/live-sync.js';

import { EFFORT_LABELS, PERMISSION_META, MCP_ACCESS_META, normalizeMcpAccessMode, shortBackendName, normalizeEffortValue, stripContextPrefix, deriveThreadTitle, formatClock, formatClockWithSeconds, formatDurationMs, formatAccountLabel, makeRequestKey, makeUiIcon, THREAD_STORE_PREFIX, readStoredThreads, writeStoredThreads, renderMarkdownMessage } from './ai/helpers.js';
import { agentFailureMessage, agentStateLabel, completedAgentState, mapSpiceOwlEventToCoDesign, mapSpiceOwlUiPatchToCoDesign, buildChipDockContextPrefix, buildAssistanceDraft, composeAgentMessage } from './ai/protocol.js';
import { renderCoDesignHistoryContent } from './ai/history.js';
import { readOnboardingPrefs, subscribeOnboardingPrefs } from '../studio/onboarding-prefs.js';

export { shortBackendName } from './ai/helpers.js';
export { mapSpiceOwlEventToCoDesign, mapSpiceOwlUiPatchToCoDesign, buildChipDockContextPrefix } from './ai/protocol.js';

export function mountSpiceOwlAiPanel(container, {
  connector,
  getActiveCircuit = () => null,
  getWorkbenchContext = null,
  notify = () => {},
  onDisconnectConnector = null,
  onCoDesignEvent = null,
  liveSync = null,
  workflowOverlay = null,
  storage = null,
} = {}) {
  const doc = container.ownerDocument;
  const win = doc.defaultView || globalThis.window;
  if (doc?.head && !doc.head.querySelector?.('link[data-chipdock-style="remote-ai"]')) {
    const css = doc.createElement('link');
    css.rel = 'stylesheet';
    css.href = new URL('./style.css', import.meta.url).href;
    css.dataset.chipdockStyle = 'remote-ai';
    doc.head.append(css);
  }
  const persistStore = storage || (() => { try { return win?.localStorage || null; } catch { return null; } })();

  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  const root = el('section', 'cg-so-ai');
  root.dataset.density = 'compact';
  root.setAttribute('aria-label', 'AInalog AI（复用 SpiceOwl Connector）');

  // --- 1. Sleek Adaptive Top Header (crisp centered SVG icons) ---
  const head = el('header', 'cg-so-ai-head');
  const headLeft = el('div', 'cg-so-ai-head-left');
  const headRight = el('div', 'cg-so-ai-head-right');

  const threadsBtn = el('button', 'cg-so-ai-icon-btn');
  threadsBtn.type = 'button';
  threadsBtn.dataset.action = 'toggle-threads';
  threadsBtn.title = '对话管理（切换历史对话 / 新建 / 删除）';
  threadsBtn.setAttribute('aria-label', '对话管理');
  threadsBtn.setAttribute('aria-expanded', 'false');
  threadsBtn.append(makeUiIcon(doc, 'threads', 14));

  const newChatBtn = el('button', 'cg-so-ai-btn cg-so-ai-new-btn');
  newChatBtn.type = 'button';
  newChatBtn.dataset.action = 'new-thread';
  newChatBtn.title = '开启全新对话上下文';
  newChatBtn.setAttribute('aria-label', '新建对话');

  const statusPill = el('span', 'cg-so-ai-pill', '就绪');

  headLeft.append(threadsBtn, newChatBtn, statusPill);

  // Expanded-only quick controls (inline Model + Effort + ACP/MCP toggle)
  const quickControls = el('div', 'cg-so-ai-quick');

  const headModelSelect = el('select', 'cg-so-ai-select cg-so-ai-model-sel');
  headModelSelect.dataset.control = 'head-model';
  headModelSelect.setAttribute('aria-label', '选择模型');

  const headEffortSelect = el('select', 'cg-so-ai-select cg-so-ai-effort-sel');
  headEffortSelect.dataset.control = 'head-effort';
  headEffortSelect.setAttribute('aria-label', '选择思考强度');

  const protoToggle = el('div', 'cg-so-ai-proto');
  protoToggle.setAttribute('role', 'group');
  protoToggle.setAttribute('aria-label', 'AI 连接协议');

  const acpModeBtn = el('button', 'cg-so-ai-proto-btn is-active', 'ACP');
  acpModeBtn.type = 'button';
  acpModeBtn.dataset.mode = 'acp';
  acpModeBtn.title = '网页内对话（自动挂载全部仿真 MCP 工具）';

  const mcpModeBtn = el('button', 'cg-so-ai-proto-btn', 'MCP');
  mcpModeBtn.type = 'button';
  mcpModeBtn.dataset.mode = 'mcp';
  mcpModeBtn.title = '接入外部客户端（Codex / Claude / Cursor 等）';

  protoToggle.append(acpModeBtn, mcpModeBtn);
  quickControls.append(headModelSelect, headEffortSelect, protoToggle);

  const historyBtn = el('button', 'cg-so-ai-icon-btn cg-so-ai-history-btn');
  historyBtn.type = 'button';
  historyBtn.dataset.action = 'toggle-history';
  historyBtn.title = 'AI 协同历史（实时跟随已常开 · 点击回放每步修改与波形）';
  historyBtn.setAttribute('aria-label', 'AI 协同历史');
  historyBtn.setAttribute('aria-expanded', 'false');
  const historyBadge = el('span', 'cg-so-ai-history-badge');
  historyBadge.hidden = true;
  historyBtn.append(makeUiIcon(doc, 'history', 14), historyBadge);

  const settingsBtn = el('button', 'cg-so-ai-icon-btn');
  settingsBtn.type = 'button';
  settingsBtn.dataset.action = 'toggle-settings';
  settingsBtn.title = 'AI 设置（Agent 后端、模型、思考强度、权限、连接管理）';
  settingsBtn.setAttribute('aria-label', 'AI 设置');
  settingsBtn.setAttribute('aria-expanded', 'false');
  settingsBtn.append(makeUiIcon(doc, 'settings', 14));

  headRight.append(quickControls, historyBtn, settingsBtn);
  head.append(headLeft, headRight);

  // --- 2. Collapsible Drawers (Conversation Manager, Co-Design History & Settings) ---
  const threadsDrawer = el('div', 'cg-so-ai-drawer cg-so-ai-threads-drawer');
  threadsDrawer.setAttribute('aria-label', '对话管理');
  threadsDrawer.hidden = true;

  const historyDrawer = el('div', 'cg-so-ai-drawer cg-so-ai-history-drawer');
  historyDrawer.setAttribute('aria-label', 'AI 协同历史');
  historyDrawer.hidden = true;

  const settingsDrawer = el('div', 'cg-so-ai-drawer cg-so-ai-settings-drawer');
  settingsDrawer.setAttribute('aria-label', 'AI 与模型设置');
  settingsDrawer.hidden = true;

  const note = el('p', 'cg-so-ai-note');
  note.hidden = true;

  const recoveryBox = el('div', 'cg-so-ai-recovery');
  recoveryBox.setAttribute('role', 'alert');
  recoveryBox.hidden = true;

  const approvalsBox = el('div', 'cg-so-ai-approvals');
  approvalsBox.hidden = true;

  // --- 3. Main Area (Chat / MCP Column + Focused Expanded Trajectory Sidebar) ---
  const bodyWrap = el('div', 'cg-so-ai-main');
  const chatCol = el('div', 'cg-so-ai-chat-col');

  const mcpView = el('div', 'cg-so-ai-mcp-view');
  mcpView.hidden = true;

  const transcriptWrap = el('div', 'cg-so-ai-transcript-wrap');
  const transcript = el('div', 'cg-so-ai-transcript');

  // Floating jump-to-latest pill shown only when the user scrolls up away from the bottom
  const jumpLatestBtn = el('button', 'cg-so-ai-jump-latest', '↓ 回到最新消息');
  jumpLatestBtn.type = 'button';
  jumpLatestBtn.dataset.action = 'jump-ai-latest';
  jumpLatestBtn.hidden = true;
  transcriptWrap.append(transcript, jumpLatestBtn);

  const form = el('form', 'cg-so-ai-form');

  const input = el('textarea');
  input.rows = 2;
  input.placeholder = '向本机 AI 提问或协作调试当前电路（Enter 发送，Shift+Enter 换行）…';
  input.setAttribute('aria-label', 'AI 对话输入');

  const formActions = el('div', 'cg-so-ai-form-actions');

  const metaChipBtn = el('button', 'cg-so-ai-meta-chip');
  metaChipBtn.type = 'button';
  metaChipBtn.dataset.action = 'composer-settings';
  metaChipBtn.title = '点击调整模型、思考强度或执行权限';

  const stopBtn = el('button', 'cg-so-ai-stop-circle');
  stopBtn.type = 'button';
  stopBtn.dataset.action = 'stop-turn';
  stopBtn.title = '停止当前 AI 对话';
  stopBtn.setAttribute('aria-label', '停止');
  stopBtn.append(makeUiIcon(doc, 'stop', 15));
  stopBtn.hidden = true;

  const sendBtn = el('button', 'cg-so-ai-send cg-so-ai-send-circle');
  sendBtn.type = 'submit';
  sendBtn.dataset.action = 'send-message';
  sendBtn.title = '发送消息 (Enter)';
  sendBtn.setAttribute('aria-label', '发送');
  sendBtn.append(makeUiIcon(doc, 'send', 16));

  formActions.append(metaChipBtn, stopBtn, sendBtn);
  form.append(input, formActions);
  chatCol.append(mcpView, transcriptWrap, form);

  const aside = el('aside', 'cg-so-ai-aside');
  aside.setAttribute('aria-label', '对话管理与协同轨迹');
  aside.hidden = true;

  bodyWrap.append(chatCol, aside);
  root.append(head, threadsDrawer, historyDrawer, settingsDrawer, note, recoveryBox, approvalsBox, bodyWrap);
  container.replaceChildren(root);

  // --- State ---
  let destroyed = false;
  let busy = false;
  let connectMode = readOnboardingPrefs(persistStore).agentMode || 'acp';
  let densityMode = 'compact';
  let settingsOpen = false;
  let threadsOpen = false;
  let historyOpen = false;
  let fullAccessConfirm = false;
  let recoverySnapshot = null;
  let recoveryLoading = false;
  let recoveryConfirmed = false;

  let backends = [];
  let selectedBackend = '';
  let models = [];
  let defaultModel = '';
  let selectedModel = '';
  let selectedEffort = '';
  let authAccount = null;
  let modelsLoaded = false;

  let status = {
    connected: false,
    state: 'disconnected',
    thread_id: null,
    turn_id: null,
    active_backend: null,
    permission_mode: 'safe',
  };
  let mcpSetup = null;
  let mcpPatchTimer = null;
  let cursor = 0;
  let uiPatchRevision = 0;
  let uiPatchSeeded = false;
  let uiPatchSeedPromise = null;
  let earliestPendingRev = Infinity;
  let patchSyncInFlight = null;
  let patchSyncQueued = false;
  let stream = null;
  let reconnectTimer = null;
  let reconnectDelayMs = 2500;
  let modelsLoading = false;

  const INITIAL_VISIBLE_ITEMS = 40;
  const LOAD_MORE_BATCH = 50;
  const REMOTE_PAGE_LIMIT = 60;
  const LOAD_ALL_MAX_FETCH = 480;

  /** @type {Array<{id: string, title: string, createdAt: number, updatedAt: number, truncatedBefore?: number, remoteTotal?: number, remoteMessageCount?: number, items: Array<object>}>} */
  let threads = [];
  let viewingThreadId = '';
  let hydratedKey = '';
  let liveSteps = [];
  let liveState = null;
  const approvals = new Map();
  const threadPager = new Map();
  let archivedThreadsSynced = false;
  let archivedThreadsSyncing = false;

  const hasFloatingOverlay = Boolean(workflowOverlay && typeof workflowOverlay.toggle === 'function');
  let activeTurnStartedAt = 0;
  let activeTurnLastAssistantId = '';
  let renderedThreadId = '';
  /** @type {Map<string, { el: HTMLElement, sig: string, role: string }>} */
  const itemNodeMap = new Map();
  const historyBar = el('div', 'cg-so-ai-history-bar');
  historyBar.dataset.role = 'history-loader';
  const TRANSCRIPT_BOTTOM_THRESHOLD_PX = 48;
  let transcriptRafId = 0;
  let transcriptPending = false;
  let scrollSnapRafId = 0;
  let followBottom = true;
  let hasUnseenUpdate = false;
  let programmaticScroll = false;
  // After an explicit "回到最新消息" click, keep re-checking bottom for a short
  // window so content that lands a frame or two later cannot leave the view
  // stranded above the latest message.
  let scrollHoldUntil = 0;
  let lastTailSig = '';
  let saveThreadsTimer = null;
  let lastHeaderSig = '';
  let lastAsideSig = '';
  let reportModalCleanup = null;

  const client = () => connector?.getClient?.() || null;

  function flushSaveThreads() {
    if (saveThreadsTimer !== null) {
      clearTimeout(saveThreadsTimer);
      saveThreadsTimer = null;
    }
    writeStoredThreads(persistStore, storeKey(), threads, viewingThreadId);
  }

  function scheduleSaveThreads() {
    if (saveThreadsTimer !== null) return;
    if (typeof setTimeout !== 'function') {
      flushSaveThreads();
      return;
    }
    saveThreadsTimer = setTimeout(() => {
      saveThreadsTimer = null;
      if (!destroyed) writeStoredThreads(persistStore, storeKey(), threads, viewingThreadId);
    }, 400);
  }

  function cancelTranscriptRaf() {
    if (transcriptRafId && typeof win?.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(transcriptRafId);
    }
    transcriptRafId = 0;
    transcriptPending = false;
  }

  function cancelScrollSnapRaf() {
    if (scrollSnapRafId && typeof win?.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(scrollSnapRafId);
    }
    scrollSnapRafId = 0;
  }

  function isTranscriptNearBottom() {
    const sh = Number(transcript.scrollHeight) || 0;
    const ch = Number(transcript.clientHeight) || 0;
    const st = Number(transcript.scrollTop) || 0;
    if (sh <= ch + 2) return true;
    return (sh - st - ch) <= TRANSCRIPT_BOTTOM_THRESHOLD_PX;
  }

  function updateJumpLatestButton() {
    const isMcp = connectMode === 'mcp';
    const sh = Number(transcript.scrollHeight) || 0;
    const ch = Number(transcript.clientHeight) || 0;
    const canScroll = sh > ch + TRANSCRIPT_BOTTOM_THRESHOLD_PX;
    const show = !isMcp && !followBottom && (canScroll || hasUnseenUpdate);
    jumpLatestBtn.hidden = !show;
    jumpLatestBtn.classList.toggle('has-new', hasUnseenUpdate);
    jumpLatestBtn.textContent = hasUnseenUpdate ? '↓ 有新消息 · 回到底部' : '↓ 回到最新消息';
  }

  function captureScrollAnchor() {
    if (typeof transcript.getBoundingClientRect !== 'function') return null;
    const host = transcript.getBoundingClientRect();
    if (!host) return null;
    for (const [id, rec] of itemNodeMap.entries()) {
      const node = rec?.el;
      if (!node || typeof node.getBoundingClientRect !== 'function') continue;
      const rect = node.getBoundingClientRect();
      if (rect && rect.bottom > host.top + 1) return { id, offset: rect.top - host.top };
    }
    return null;
  }

  function restoreScrollAnchor(anchor) {
    if (!anchor || typeof transcript.getBoundingClientRect !== 'function') return;
    const rec = itemNodeMap.get(anchor.id);
    const node = rec?.el;
    if (!node || typeof node.getBoundingClientRect !== 'function') return;
    const host = transcript.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    if (!host || !rect) return;
    const delta = (rect.top - host.top) - anchor.offset;
    if (Math.abs(delta) < 1) return;
    programmaticScroll = true;
    transcript.scrollTop = (Number(transcript.scrollTop) || 0) + delta;
    programmaticScroll = false;
  }

  function snapTranscriptToBottom() {
    if (destroyed || !followBottom || connectMode === 'mcp') return;
    programmaticScroll = true;
    transcript.scrollTop = Number(transcript.scrollHeight) || 0;
    programmaticScroll = false;
    if (scrollHoldUntil > Date.now() && typeof setTimeout === 'function') {
      // Late-arriving content must not strand the reader above the newest message.
      setTimeout(() => {
        if (destroyed || !followBottom || connectMode === 'mcp') return;
        if (isTranscriptNearBottom()) return;
        programmaticScroll = true;
        transcript.scrollTop = Number(transcript.scrollHeight) || 0;
        programmaticScroll = false;
        updateJumpLatestButton();
      }, 160);
    }
  }

  function scheduleSnapTranscriptToBottom() {
    snapTranscriptToBottom();
    if (typeof win?.requestAnimationFrame === 'function') {
      cancelScrollSnapRaf();
      scrollSnapRafId = win.requestAnimationFrame(() => {
        scrollSnapRafId = 0;
        if (destroyed) return;
        snapTranscriptToBottom();
        updateJumpLatestButton();
      });
    }
  }

  transcript.addEventListener('scroll', () => {
    if (programmaticScroll) return;
    const near = isTranscriptNearBottom();
    followBottom = near;
    if (near) hasUnseenUpdate = false;
    updateJumpLatestButton();
  });

  jumpLatestBtn.onclick = () => {
    followBottom = true;
    hasUnseenUpdate = false;
    scrollHoldUntil = Date.now() + 900;
    scheduleSnapTranscriptToBottom();
    updateJumpLatestButton();
  };

  function scheduleTranscriptRender() {
    if (destroyed) return;
    if (typeof win?.requestAnimationFrame !== 'function') {
      renderTranscript();
      return;
    }
    if (transcriptPending) return;
    transcriptPending = true;
    transcriptRafId = win.requestAnimationFrame(() => {
      transcriptRafId = 0;
      transcriptPending = false;
      if (!destroyed) renderTranscript();
    });
  }

  function closeReportViewer() {
    if (typeof reportModalCleanup === 'function') {
      const fn = reportModalCleanup;
      reportModalCleanup = null;
      try { fn(); } catch {}
    }
  }

  async function openReportViewer(info) {
    if (!info || destroyed) return;
    closeReportViewer();
    const title = String(info.title || info.path || info.url || '仿真报告').trim();

    const backdrop = el('div', 'cg-report-modal-backdrop');
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', title);

    const modalBox = el('section', 'cg-report-modal');
    const mHead = el('header', 'cg-report-modal-head');
    const mTitleWrap = el('div', 'cg-report-modal-title-wrap');
    mTitleWrap.append(
      el('strong', 'cg-report-modal-title', title),
      el('span', 'cg-report-modal-sub', info.path || info.url || ''),
    );
    const mActions = el('div', 'cg-report-modal-actions');
    const openTabBtn = el('button', 'cg-so-ai-btn cg-so-ai-xs', '新标签页打开 ↗');
    openTabBtn.type = 'button';
    openTabBtn.hidden = true;
    const closeBtn = el('button', 'cg-so-ai-btn cg-so-ai-xs', '关闭');
    closeBtn.type = 'button';
    mActions.append(openTabBtn, closeBtn);
    mHead.append(mTitleWrap, mActions);

    const mBody = el('div', 'cg-report-modal-body');
    mBody.append(el('div', 'cg-report-loading', '正在从本机 SpiceOwl Connector 读取报告…'));
    modalBox.append(mHead, mBody);
    backdrop.append(modalBox);
    doc.body?.append(backdrop);

    let blobUrl = '';
    const onKeyDown = (e) => {
      if (e.key === 'Escape') closeReportViewer();
    };
    const cleanup = () => {
      doc.removeEventListener('keydown', onKeyDown);
      if (blobUrl && typeof win?.URL?.revokeObjectURL === 'function') {
        try { win.URL.revokeObjectURL(blobUrl); } catch {}
      }
      blobUrl = '';
      backdrop.remove();
    };
    reportModalCleanup = cleanup;
    closeBtn.onclick = () => closeReportViewer();
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeReportViewer();
    });
    doc.addEventListener('keydown', onKeyDown);

    const c = client();
    if (!c) {
      mBody.replaceChildren(el('div', 'cg-report-error', '当前未连接本机 SpiceOwl Connector，无法读取报告内容。请先完成连接后重试。'));
      return;
    }

    const mountHtmlContent = (htmlText) => {
      const iframe = doc.createElement('iframe');
      iframe.className = 'cg-report-iframe';
      iframe.setAttribute('sandbox', 'allow-scripts');
      iframe.setAttribute('title', title);
      iframe.srcdoc = htmlText;
      mBody.replaceChildren(iframe);
      if (typeof win?.Blob === 'function' && typeof win?.URL?.createObjectURL === 'function') {
        blobUrl = win.URL.createObjectURL(new win.Blob([htmlText], { type: 'text/html;charset=utf-8' }));
        openTabBtn.hidden = false;
        openTabBtn.onclick = () => {
          const opened = win.open?.(blobUrl, '_blank', 'noopener');
          if (!opened) notify('浏览器拦截了新标签页弹窗，请在当前预览窗口查看。', { kind: 'warning' });
        };
      }
    };

    try {
      if (info.kind === 'spiceowl_report_url') {
        const res = typeof c.requestText === 'function'
          ? await c.requestText(info.path, { timeout: 20000 })
          : { text: String(await c.request(info.path, { timeout: 20000 }) || '') };
        if (reportModalCleanup !== cleanup) return;
        mountHtmlContent(res.text || '<!doctype html><html><body><p>报告内容为空。</p></body></html>');
      } else if (info.kind === 'local_report_path') {
        const res = await c.request('/api/local-report/read', {
          method: 'POST',
          body: { path: info.path },
          timeout: 20000,
        });
        if (reportModalCleanup !== cleanup) return;
        if (res?.kind === 'html') {
          mountHtmlContent(res.content || '');
        } else if (res?.kind === 'svg') {
          mountHtmlContent(`<!doctype html><html><body style="margin:16px;background:#fff;display:flex;justify-content:center;">${res.content || ''}</body></html>`);
        } else if (res?.kind === 'markdown') {
          const mdBox = el('div', 'cg-report-md-view');
          mdBox.append(renderMarkdownMessage(doc, res.content || '', { onOpenReport: openReportViewer }));
          mBody.replaceChildren(mdBox);
        } else {
          const pre = el('pre', 'cg-report-pre', res?.content || '');
          mBody.replaceChildren(pre);
        }
      }
    } catch (err) {
      if (reportModalCleanup !== cleanup) return;
      const msg = err?.message || '读取报告失败';
      const hint = /not_found|does not exist/i.test(String(err?.code || msg))
        ? '（若刚刚升级 SpiceOwl，请重启本机 SpiceOwl Connector 以启用本地报告安全读取接口）'
        : '';
      mBody.replaceChildren(el('div', 'cg-report-error', `无法打开报告：${msg}${hint}`));
    }
  }

  function formatToolDisplayName(rawName, payload) {
    const clean = String(rawName || '').trim();
    const isGeneric = !clean || clean === '工具调用' || clean === 'dynamicToolCall';
    const base = isGeneric ? '' : clean;
    if (payload && typeof payload === 'object') {
      const op = String(payload.operation || payload.arguments?.operation || '').trim();
      if (base && op && !base.includes('·')) return `${base} · ${op}`;
      if (base === 'commandExecution' && typeof payload.command === 'string' && payload.command.trim()) {
        const cmdShort = payload.command.trim().replace(/^\/bin\/(?:ba|z)?sh\s+-lc\s+/, '').replace(/^['"]|['"]$/g, '').slice(0, 44);
        if (cmdShort) return `Shell · ${cmdShort}${payload.command.length > 48 ? '…' : ''}`;
      }
    }
    return base || '工具调用';
  }

  function activeBackendId() {
    return selectedBackend || status?.active_backend || status?.backend || backends.find(b => b.installed)?.id || backends[0]?.id || 'codex';
  }

  function storeKey() {
    const base = client()?.baseUrl || 'local';
    return `${THREAD_STORE_PREFIX}::${base}::${activeBackendId()}`;
  }

  function saveThreads({ immediate = false } = {}) {
    if (immediate) flushSaveThreads();
    else scheduleSaveThreads();
  }

  function hydrateThreadsIfNeeded() {
    const key = storeKey();
    if (key === hydratedKey) return;
    hydratedKey = key;
    const saved = readStoredThreads(persistStore, key);
    if (saved.threads.length) {
      const byId = new Map(threads.map(t => [t.id, t]));
      for (const st of saved.threads) {
        const existing = byId.get(st.id);
        if (!existing) {
          threads.push(st);
          byId.set(st.id, st);
        } else if (!existing.items.length && st.items.length) {
          existing.items = st.items;
          existing.truncatedBefore = Math.max(Number(existing.truncatedBefore) || 0, Number(st.truncatedBefore) || 0);
          existing.remoteTotal = Math.max(Number(existing.remoteTotal) || 0, Number(st.remoteTotal) || 0);
          existing.remoteMessageCount = Math.max(Number(existing.remoteMessageCount) || 0, Number(st.remoteMessageCount) || 0);
          if (/^新对话 #/.test(existing.title)) existing.title = st.title;
        }
      }
      threads.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      if (!viewingThreadId && saved.viewingThreadId && byId.has(saved.viewingThreadId)) {
        viewingThreadId = saved.viewingThreadId;
      }
    }
  }

  function activeAgentName() {
    const bid = activeBackendId();
    return shortBackendName(backends.find(b => b.id === bid) || { id: bid });
  }

  function currentPermissionMode() {
    const m = status?.permission_mode || mcpSetup?.permission_mode;
    return ['safe', 'supervised', 'full_access'].includes(m) ? m : 'safe';
  }

  function currentMcpAccessMode() {
    return normalizeMcpAccessMode(mcpSetup?.mcp_access_mode, status?.permission_mode || mcpSetup?.permission_mode);
  }

  function currentMcpClient() {
    const clients = mcpSetup?.clients && typeof mcpSetup.clients === 'object' ? mcpSetup.clients : null;
    if (!clients) return null;
    const bid = activeBackendId();
    return clients[bid] || Object.values(clients)[0] || null;
  }

  function availableEfforts() {
    const targetId = selectedModel || defaultModel;
    const modelObj = models.find(m => m.id === targetId) || models[0];
    const raw = Array.isArray(modelObj?.supportedReasoningEfforts) && modelObj.supportedReasoningEfforts.length
      ? modelObj.supportedReasoningEfforts
      : ['low', 'medium', 'high', 'xhigh'];
    const out = [];
    const seen = new Set();
    for (const v of raw) {
      const norm = normalizeEffortValue(v);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        out.push(norm);
      }
    }
    return out.length ? out : ['low', 'medium', 'high', 'xhigh'];
  }

  function getPager(tid) {
    const key = tid || 'default';
    let p = threadPager.get(key);
    if (!p) {
      p = {
        visibleCount: INITIAL_VISIBLE_ITEMS,
        remoteProbed: false,
        remoteProbing: false,
        remoteLoading: false,
        remoteHasMore: false,
        remoteOlderCount: 0,
        remoteTotal: 0,
        remoteNextBefore: 0,
        remoteError: '',
        probeAnchorId: '',
      };
      threadPager.set(key, p);
    }
    return p;
  }

  function normalizeRemoteHistoryItem(it) {
    if (!it || typeof it.id !== 'string' || !it.id || typeof it.role !== 'string') return null;
    return {
      id: it.id,
      role: it.role,
      text: typeof it.text === 'string' ? it.text : '',
      name: typeof it.name === 'string' ? it.name : '',
      status: typeof it.status === 'string' ? it.status : 'completed',
      ...(Number.isFinite(Number(it.startedAt)) && Number(it.startedAt) > 0 ? { startedAt: Number(it.startedAt) } : {}),
      ...(Number.isFinite(Number(it.completedAt)) && Number(it.completedAt) > 0 ? { completedAt: Number(it.completedAt) } : {}),
      ...(Number.isFinite(Number(it.durationMs)) && Number(it.durationMs) >= 0 ? { durationMs: Number(it.durationMs) } : {}),
    };
  }

  function ensureThread(id, { selectIfEmpty = false } = {}) {
    if (!id) return null;
    let t = threads.find(row => row.id === id);
    if (!t) {
      const now = Date.now();
      t = {
        id,
        title: `新对话 #${threads.length + 1}`,
        createdAt: now,
        updatedAt: now,
        truncatedBefore: 0,
        remoteTotal: 0,
        remoteMessageCount: 0,
        items: [],
      };
      threads.unshift(t);
    }
    if (selectIfEmpty && !viewingThreadId) viewingThreadId = id;
    return t;
  }

  function activeThread() {
    const tid = viewingThreadId || status?.thread_id || threads[0]?.id || '';
    return threads.find(t => t.id === tid) || null;
  }

  async function syncArchivedThreadsList({ force = false } = {}) {
    const c = client();
    if (!c || destroyed || archivedThreadsSyncing || (!force && archivedThreadsSynced)) return;
    archivedThreadsSyncing = true;
    try {
      const res = await c.request('/api/codex/threads?limit=30', { timeout: 8000 });
      if (destroyed) return;
      archivedThreadsSynced = true;
      const rows = Array.isArray(res?.threads) ? res.threads : [];
      if (!rows.length) return;
      const curBackend = activeBackendId();
      const byId = new Map(threads.map(t => [t.id, t]));
      let changed = false;
      for (const row of rows) {
        if (!row || typeof row.id !== 'string' || !row.id) continue;
        if (row.backend && curBackend && row.backend !== curBackend) continue;
        const existing = byId.get(row.id);
        const total = Math.max(0, Number(row.total) || 0);
        const msgCount = Math.max(0, Number(row.message_count) || 0);
        if (!existing) {
          const added = {
            id: row.id,
            title: typeof row.title === 'string' && row.title.trim() ? row.title.trim() : `对话 #${threads.length + 1}`,
            createdAt: Number(row.created_at) || Date.now(),
            updatedAt: Number(row.updated_at) || Date.now(),
            truncatedBefore: 0,
            remoteTotal: total,
            remoteMessageCount: msgCount,
            items: [],
          };
          threads.push(added);
          byId.set(row.id, added);
          changed = true;
        } else {
          if (total > (existing.remoteTotal || 0)) {
            existing.remoteTotal = total;
            changed = true;
          }
          if (msgCount > (existing.remoteMessageCount || 0)) {
            existing.remoteMessageCount = msgCount;
            changed = true;
          }
          if (/^新对话 #/.test(existing.title) && typeof row.title === 'string' && row.title.trim()) {
            existing.title = row.title.trim();
            changed = true;
          }
        }
      }
      if (changed) {
        threads.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const pickedFresh = !viewingThreadId && Boolean(threads[0]);
        if (pickedFresh) viewingThreadId = threads[0].id;
        if (densityMode === 'expanded') renderAside();
        if (threadsOpen) renderThreadsDrawer();
        if (pickedFresh) {
          renderTranscript();
          void probeRemoteHistory(activeThread());
        }
      }
    } catch {
      archivedThreadsSynced = true;
    } finally {
      archivedThreadsSyncing = false;
    }
  }

  async function probeRemoteHistory(thread, { force = false } = {}) {
    const c = client();
    if (!c || destroyed || !thread?.id) return;
    const pager = getPager(thread.id);
    const oldestId = thread.items[0]?.id || '';
    if (!force && (pager.remoteProbing || (pager.remoteProbed && pager.probeAnchorId === oldestId))) return;
    pager.remoteProbing = true;
    pager.remoteError = '';
    pager.probeAnchorId = oldestId;
    const isEmptyHydrate = thread.items.length === 0;
    if (isEmptyHydrate && activeThread()?.id === thread.id) {
      renderTranscript();
    }
    try {
      const qs = isEmptyHydrate
        ? `thread_id=${encodeURIComponent(thread.id)}&limit=${REMOTE_PAGE_LIMIT}`
        : `thread_id=${encodeURIComponent(thread.id)}&before_id=${encodeURIComponent(oldestId)}&limit=0`;
      const res = await c.request(`/api/codex/history?${qs}`, { timeout: 10000 });
      if (destroyed || !res || typeof res !== 'object') return;
      const remoteTotal = Math.max(0, Number(res.total) || 0);
      const remoteMsgCount = Math.max(0, Number(res.message_count) || 0);
      pager.remoteTotal = remoteTotal;
      thread.remoteTotal = Math.max(Number(thread.remoteTotal) || 0, remoteTotal);
      thread.remoteMessageCount = Math.max(Number(thread.remoteMessageCount) || 0, remoteMsgCount);
      if (/^新对话 #/.test(thread.title) && typeof res.title === 'string' && res.title.trim()) {
        thread.title = res.title.trim();
      }
      if (isEmptyHydrate && Array.isArray(res.items) && res.items.length) {
        const seen = new Set(thread.items.map(it => it.id));
        const normalized = [];
        for (const raw of res.items) {
          const item = normalizeRemoteHistoryItem(raw);
          if (item && !seen.has(item.id)) {
            seen.add(item.id);
            normalized.push(item);
          }
        }
        if (normalized.length) {
          thread.items = [...normalized, ...thread.items];
          pager.visibleCount = Math.max(INITIAL_VISIBLE_ITEMS, Math.min(thread.items.length, REMOTE_PAGE_LIMIT));
          pager.probeAnchorId = thread.items[0]?.id || '';
          saveThreads();
        }
        pager.remoteHasMore = Boolean(res.has_more);
        pager.remoteOlderCount = Math.max(0, Number(res.start_index) || 0);
        pager.remoteNextBefore = Math.max(0, Number(res.next_before) || 0);
      } else if (!isEmptyHydrate) {
        if (res.anchor_found) {
          pager.remoteHasMore = Boolean(res.has_more);
          pager.remoteOlderCount = Math.max(0, Number(res.start_index) || 0);
          pager.remoteNextBefore = Math.max(0, Number(res.next_before) || 0);
        } else {
          pager.remoteHasMore = false;
          pager.remoteOlderCount = 0;
          pager.remoteNextBefore = 0;
        }
      }
      pager.remoteProbed = true;
    } catch {
      pager.remoteProbed = true;
      pager.remoteHasMore = false;
      pager.remoteOlderCount = 0;
    } finally {
      pager.remoteProbing = false;
      if (!destroyed && activeThread()?.id === thread.id) {
        renderTranscript({ preserveScroll: !isEmptyHydrate });
      }
      if (!destroyed && densityMode === 'expanded') renderAside();
    }
  }

  async function loadOlderMessages(thread, { loadAll = false } = {}) {
    if (!thread?.id || destroyed) return;
    const pager = getPager(thread.id);
    if (pager.remoteLoading) return;

    const hiddenLocal = Math.max(0, thread.items.length - pager.visibleCount);
    if (!loadAll && hiddenLocal > 0 && (hiddenLocal >= LOAD_MORE_BATCH || !pager.remoteHasMore)) {
      pager.visibleCount = Math.min(thread.items.length, pager.visibleCount + LOAD_MORE_BATCH);
      renderTranscript({ preserveScroll: true });
      return;
    }
    if (loadAll && !pager.remoteHasMore) {
      pager.visibleCount = thread.items.length;
      renderTranscript({ preserveScroll: true });
      return;
    }

    // Reveal any remaining locally cached items before fetching older pages from Connector
    if (hiddenLocal > 0) {
      pager.visibleCount = Math.max(pager.visibleCount, thread.items.length);
      renderTranscript({ preserveScroll: true });
    }

    const c = client();
    if (!c || !pager.remoteHasMore) {
      renderTranscript({ preserveScroll: true });
      return;
    }

    pager.remoteLoading = true;
    pager.remoteError = '';
    renderTranscript({ preserveScroll: true });

    const maxPages = loadAll ? Math.max(1, Math.ceil(LOAD_ALL_MAX_FETCH / REMOTE_PAGE_LIMIT)) : 1;
    let fetchedTotal = 0;
    try {
      for (let pageIdx = 0; pageIdx < maxPages; pageIdx++) {
        if (destroyed || !pager.remoteHasMore) break;
        const oldestId = thread.items[0]?.id || '';
        const anchorParam = oldestId
          ? `before_id=${encodeURIComponent(oldestId)}`
          : `before=${Math.max(0, Number(pager.remoteNextBefore) || 0)}`;
        const res = await c.request(
          `/api/codex/history?thread_id=${encodeURIComponent(thread.id)}&${anchorParam}&limit=${REMOTE_PAGE_LIMIT}`,
          { timeout: 15000 },
        );
        if (destroyed || !res || typeof res !== 'object') break;
        const seen = new Set(thread.items.map(it => it.id));
        const incoming = [];
        for (const raw of (Array.isArray(res.items) ? res.items : [])) {
          const item = normalizeRemoteHistoryItem(raw);
          if (item && !seen.has(item.id)) {
            seen.add(item.id);
            incoming.push(item);
          }
        }
        if (incoming.length) {
          thread.items.unshift(...incoming);
          pager.visibleCount += incoming.length;
          fetchedTotal += incoming.length;
          if (Number(thread.truncatedBefore) > 0) {
            thread.truncatedBefore = Math.max(0, Number(thread.truncatedBefore) - incoming.length);
          }
        }
        pager.remoteTotal = Math.max(pager.remoteTotal, Number(res.total) || 0);
        thread.remoteTotal = Math.max(Number(thread.remoteTotal) || 0, pager.remoteTotal);
        thread.remoteMessageCount = Math.max(Number(thread.remoteMessageCount) || 0, Number(res.message_count) || 0);
        pager.remoteHasMore = Boolean(res.has_more) && incoming.length > 0;
        pager.remoteOlderCount = pager.remoteHasMore ? Math.max(0, Number(res.start_index) || 0) : 0;
        pager.remoteNextBefore = pager.remoteHasMore ? Math.max(0, Number(res.next_before) || 0) : 0;
        pager.probeAnchorId = thread.items[0]?.id || '';
        if (!incoming.length || fetchedTotal >= LOAD_ALL_MAX_FETCH) break;
      }
      if (fetchedTotal > 0) saveThreads();
    } catch (err) {
      pager.remoteError = err?.message || '读取更早历史失败，请重试';
    } finally {
      pager.remoteLoading = false;
      if (!destroyed && activeThread()?.id === thread.id) {
        renderTranscript({ preserveScroll: true });
      }
      if (!destroyed && densityMode === 'expanded') renderAside();
    }
  }

  async function trySelectBackendThread(threadId) {
    const c = client();
    if (!c || !threadId || !status?.connected || isRunning()) return false;
    if (status.thread_id === threadId) return true;
    try {
      const res = await c.request('/api/codex/thread-select', {
        method: 'POST',
        body: { thread_id: threadId },
        timeout: 45000,
      });
      if (destroyed) return false;
      if (res?.thread_id !== threadId) throw Error('返回的会话 ID 不匹配');
      status = { ...status, thread_id: threadId, state: res?.state || 'ready' };
      return true;
    } catch (err) {
      if (destroyed) return false;
      await refreshStatus();
      if (status?.connected && status.thread_id === threadId) return true;
      setNote('无法恢复原会话，已保留记录。' + (err?.message || '请重试或新建会话。'), true);
      return false;
    }
  }

  function selectConversation(threadId, { closeDrawer = false } = {}) {
    if (!threadId) return;
    viewingThreadId = threadId;
    if (closeDrawer) threadsOpen = false;
    saveThreads();
    renderAll();
    const cur = activeThread();
    if (cur) void probeRemoteHistory(cur);
    if (status?.connected && !isRunning() && status.thread_id !== threadId) {
      void trySelectBackendThread(threadId).then(ok => {
        if (ok && !destroyed) renderAll();
      });
    }
  }

  function deleteConversation(threadId) {
    if (!threadId || busy || isRunning()) return;
    const idx = threads.findIndex(x => x.id === threadId);
    if (idx < 0) return;
    const wasSelected = activeThread()?.id === threadId;
    threadPager.delete(threadId);
    if (threads.length === 1) {
      // Sole conversation: reset its messages cleanly rather than leaving an empty void
      threads[0].items = [];
      threads[0].truncatedBefore = 0;
      threads[0].remoteTotal = 0;
      threads[0].remoteMessageCount = 0;
      threads[0].title = '新对话 #1';
      threads[0].updatedAt = Date.now();
      saveThreads();
      renderAll();
      return;
    }
    threads.splice(idx, 1);
    const next = threads[Math.min(idx, threads.length - 1)] || threads[0] || null;
    if (wasSelected && next) {
      viewingThreadId = next.id;
    } else if (!threads.some(t => t.id === viewingThreadId)) {
      viewingThreadId = next?.id || '';
    }
    saveThreads();
    renderAll();
    if (wasSelected && next && status?.connected && !isRunning() && status.thread_id !== next.id) {
      void trySelectBackendThread(next.id).then(ok => {
        if (ok && !destroyed) renderAll();
      });
    }
  }

  function syncMcpPoller() {
    const shouldPoll = !destroyed && connectMode === 'mcp' && Boolean(client());
    if (shouldPoll && !mcpPatchTimer && typeof setInterval === 'function') {
      mcpPatchTimer = setInterval(() => {
        if (destroyed || connectMode !== 'mcp' || !client()) {
          clearInterval(mcpPatchTimer);
          mcpPatchTimer = null;
          return;
        }
        void syncUiPatches();
      }, 3000);
    } else if (!shouldPoll && mcpPatchTimer) {
      clearInterval(mcpPatchTimer);
      mcpPatchTimer = null;
    }
  }

  function setNote(text, isError = false) {
    note.textContent = text || '';
    note.hidden = !text;
    note.classList.toggle('is-error', Boolean(isError));
  }

  function isRunning() {
    return ['starting', 'running', 'awaiting_approval', 'in_progress', 'working', 'streaming'].includes(status?.state);
  }

  function populateModelAndEffortSelects(modelSel, effortSel) {
    if (modelSel) {
      modelSel.replaceChildren();
      const defOpt = el('option', '', `默认模型${defaultModel ? ' · ' + defaultModel : ''}`);
      defOpt.value = '';
      modelSel.append(defOpt);
      for (const m of models) {
        const opt = el('option', '', m.displayName || m.id);
        opt.value = m.id;
        modelSel.append(opt);
      }
      if (selectedModel && !models.some(m => m.id === selectedModel)) {
        const extra = el('option', '', selectedModel);
        extra.value = selectedModel;
        modelSel.append(extra);
      }
      modelSel.value = selectedModel;
      modelSel.disabled = busy || isRunning();
    }
    if (effortSel) {
      const efforts = availableEfforts();
      if (selectedEffort && !efforts.includes(selectedEffort)) selectedEffort = '';
      effortSel.replaceChildren();
      const defEff = el('option', '', '思考: 默认');
      defEff.value = '';
      effortSel.append(defEff);
      for (const eff of efforts) {
        const opt = el('option', '', `思考: ${EFFORT_LABELS[eff] || eff}`);
        opt.value = eff;
        effortSel.append(opt);
      }
      effortSel.value = selectedEffort;
      effortSel.disabled = busy || isRunning();
    }
  }

  function renderThreadListItems(targetEl, { compact = false } = {}) {
    targetEl.replaceChildren();
    if (!threads.length) {
      targetEl.append(el('div', 'cg-so-ai-empty-mini', '尚无对话记录，点击「+ 新对话」或直接发送消息即可开始。'));
      return;
    }
    const curId = activeThread()?.id || '';
    const canDeleteAny = threads.length > 1;
    for (const t of threads) {
      const isSelected = t.id === curId;
      const localMsgCount = t.items.filter(x => x.role !== 'tool').length;
      const msgCount = Math.max(localMsgCount, Number(t.remoteMessageCount) || 0);
      const totalItems = Math.max(t.items.length + (Number(t.truncatedBefore) || 0), Number(t.remoteTotal) || 0);
      const row = el('div', `cg-so-ai-thread-row${isSelected ? ' is-selected' : ''}`);
      const btn = el('button', 'cg-so-ai-thread-btn');
      btn.type = 'button';
      btn.dataset.action = 'select-thread';
      btn.dataset.threadId = t.id;
      if (totalItems > msgCount) {
        btn.title = `${t.title}（${msgCount} 条对话 · 共 ${totalItems} 条完整记录）`;
      }
      const top = el('span', 'cg-so-ai-thread-top');
      top.append(
        el('span', `cg-so-ai-dot ${isSelected ? 'is-ok' : ''}`, ''),
        el('span', 'cg-so-ai-thread-title', t.title),
      );
      const meta = el('span', 'cg-so-ai-thread-meta', [
        isSelected ? '当前' : '可续聊',
        `${msgCount} 条`,
        formatClock(t.updatedAt),
      ].filter(Boolean).join(' · '));
      btn.append(top, meta);
      btn.onclick = () => selectConversation(t.id, { closeDrawer: compact });
      row.append(btn);
      if (canDeleteAny || msgCount > 0) {
        const del = el('button', 'cg-so-ai-thread-del');
        del.type = 'button';
        del.dataset.action = 'delete-thread';
        del.dataset.threadId = t.id;
        del.title = canDeleteAny ? '删除此对话' : '清空对话记录';
        del.setAttribute('aria-label', canDeleteAny ? '删除对话' : '清空对话');
        del.disabled = busy || isRunning();
        del.append(makeUiIcon(doc, 'trash', 13));
        del.onclick = () => deleteConversation(t.id);
        row.append(del);
      }
      targetEl.append(row);
    }
  }

  function renderThreadsDrawer() {
    const show = threadsOpen && densityMode === 'compact' && connectMode === 'acp';
    threadsDrawer.hidden = !show;
    threadsBtn.setAttribute('aria-expanded', String(show));
    threadsBtn.classList.toggle('is-active', show);
    if (!show) return;
    threadsDrawer.replaceChildren();

    const bar = el('div', 'cg-so-ai-drawer-head');
    bar.append(el('strong', '', `对话管理 (${threads.length})`));
    const actions = el('div', 'cg-so-ai-row');
    const addBtn = el('button', 'cg-so-ai-send cg-so-ai-xs', '+ 新对话');
    addBtn.type = 'button';
    addBtn.disabled = busy || isRunning();
    addBtn.onclick = () => {
      threadsOpen = false;
      void startNewConversation();
    };
    const collapseBtn = el('button', 'cg-so-ai-collapse-btn');
    collapseBtn.type = 'button';
    collapseBtn.dataset.action = 'collapse-threads';
    collapseBtn.title = '收起对话管理';
    collapseBtn.append(makeUiIcon(doc, 'collapse', 12), el('span', '', '收起'));
    collapseBtn.onclick = () => { threadsOpen = false; renderAll(); };
    actions.append(addBtn, collapseBtn);
    bar.append(actions);

    const list = el('div', 'cg-so-ai-thread-list');
    renderThreadListItems(list, { compact: true });
    threadsDrawer.append(bar, list);
  }

  function renderHistoryDrawer() {
    const grouped = buildSchematicGroupedTimeline(liveSteps, liveState?.activeStepSeq ?? null, {
      activeSchematicKey: liveState?.schematicKey || '',
      activeSchematicLabel: liveState?.schematicLabel || '',
    });
    const stationCount = grouped.totalStations;
    const hasConflict = Boolean(liveState?.pendingConflict);
    historyBadge.hidden = stationCount === 0 && !hasConflict;
    historyBadge.textContent = hasConflict ? '!' : (stationCount > 99 ? '99+' : String(stationCount));
    historyBtn.classList.toggle('has-conflict', hasConflict);
    historyBtn.title = hasConflict
      ? 'AI 协同工作流轨迹（有待处理的修改冲突 · 点击悬浮查看）'
      : `AI 协同工作流轨迹（${stationCount} 站 · 点击展开透明悬浮列车轨迹）`;

    const isExpanded = hasFloatingOverlay ? Boolean(workflowOverlay.isOpen?.()) : historyOpen;
    historyBtn.setAttribute('aria-expanded', String(isExpanded));
    historyBtn.classList.toggle('is-active', isExpanded);
    if (hasFloatingOverlay) {
      historyDrawer.hidden = true;
      return;
    }
    const show = historyOpen;
    historyDrawer.hidden = !show;
    if (!show) return;
    renderCoDesignHistoryContent(historyDrawer, {
      doc,
      state: liveState || { steps: liveSteps, activeStepSeq: liveSteps.at(-1)?.seq ?? null, pendingConflict: null },
      liveSync,
      notify,
      onClose: () => { historyOpen = false; renderAll(); },
    });
  }

  function buildPermissionField({ isMcpView = false } = {}) {
    const permField = el('div', isMcpView ? 'cg-so-ai-set-field cg-so-ai-mcp-perm' : 'cg-so-ai-set-field');
    const useMcpTwoTier = isMcpView || connectMode === 'mcp';
    if (useMcpTwoTier) {
      const mcpMode = currentMcpAccessMode();
      permField.append(el('span', 'cg-so-ai-set-label', 'MCP 工具权限'));
      const permBar = el('div', 'cg-so-ai-seg');
      for (const mid of ['read_only', 'read_write']) {
        const b = el('button', 'cg-so-ai-seg-btn' + (mcpMode === mid ? ' is-active' : ''), MCP_ACCESS_META[mid].label);
        b.type = 'button';
        b.dataset.action = 'set-mcp-access';
        b.dataset.mcpAccess = mid;
        b.disabled = busy;
        b.onclick = () => { void applyMcpAccessMode(mid); };
        permBar.append(b);
      }
      permField.append(
        permBar,
        el('div', 'cg-so-ai-set-hint', MCP_ACCESS_META[mcpMode].desc),
      );
      return permField;
    }

    const permMode = currentPermissionMode();
    permField.append(el('span', 'cg-so-ai-set-label', '执行权限'));
    const permBar = el('div', 'cg-so-ai-seg');
    for (const pid of ['safe', 'supervised', 'full_access']) {
      const b = el('button', 'cg-so-ai-seg-btn' + (permMode === pid ? ' is-active' : ''), PERMISSION_META[pid].label);
      b.type = 'button';
      b.dataset.action = 'set-permission';
      b.dataset.permission = pid;
      b.disabled = busy || isRunning();
      b.onclick = () => { void requestPermissionChange(pid); };
      permBar.append(b);
    }
    permField.append(
      permBar,
      el('div', 'cg-so-ai-set-hint', PERMISSION_META[permMode].desc),
    );

    if (fullAccessConfirm && permMode !== 'full_access') {
      const cbox = el('div', 'cg-so-ai-confirm');
      cbox.append(el(
        'p',
        '',
        '确认开启「满血全权」？开启后 Agent 将自动执行本机工具与远端提交，不再逐项弹窗（仅限受信任本机环境，可随时点击「停止」急停）。',
      ));
      const cRow = el('div', 'cg-so-ai-row');
      const okBtn = el('button', 'cg-so-ai-send cg-so-ai-xs', '确认开启');
      okBtn.type = 'button';
      okBtn.dataset.action = 'confirm-full-access';
      okBtn.onclick = () => { void applyPermissionMode('full_access', true); };
      const noBtn = el('button', 'cg-so-ai-btn cg-so-ai-xs', '取消');
      noBtn.type = 'button';
      noBtn.onclick = () => {
        fullAccessConfirm = false;
        renderSettingsDrawer();
        renderMcpView();
      };
      cRow.append(okBtn, noBtn);
      cbox.append(cRow);
      permField.append(cbox);
    }
    return permField;
  }

  function renderSettingsDrawer() {
    settingsDrawer.hidden = !settingsOpen;
    settingsBtn.setAttribute('aria-expanded', String(settingsOpen));
    settingsBtn.classList.toggle('is-active', settingsOpen);
    if (!settingsOpen) {
      settingsDrawer.replaceChildren();
      return;
    }
    settingsDrawer.replaceChildren();

    const bar = el('div', 'cg-so-ai-drawer-head');
    bar.append(el('strong', '', 'AI 与模型设置'));
    const collapseBtn = el('button', 'cg-so-ai-collapse-btn');
    collapseBtn.type = 'button';
    collapseBtn.dataset.action = 'collapse-settings';
    collapseBtn.title = '收起设置';
    collapseBtn.append(makeUiIcon(doc, 'collapse', 12), el('span', '', '收起'));
    collapseBtn.onclick = () => { settingsOpen = false; fullAccessConfirm = false; renderAll(); };
    bar.append(collapseBtn);
    settingsDrawer.append(bar);

    // 1. Protocol Mode + Agent Backend
    const row1 = el('div', 'cg-so-ai-set-grid');

    const bkField = el('label', 'cg-so-ai-set-field');
    bkField.append(el('span', 'cg-so-ai-set-label', 'Agent 后端'));
    const bkSel = el('select', 'cg-so-ai-select');
    bkSel.dataset.control = 'settings-backend';
    const curBid = activeBackendId();
    if (backends.length) {
      for (const row of backends) {
        const opt = el('option', '', shortBackendName(row) + (row.installed ? '' : '（未装）'));
        opt.value = row.id;
        bkSel.append(opt);
      }
      bkSel.value = curBid;
    } else {
      const opt = el('option', '', activeAgentName());
      opt.value = curBid;
      bkSel.append(opt);
    }
    bkSel.disabled = busy || isRunning();
    bkSel.onchange = () => { void switchBackend(bkSel.value); };
    bkField.append(bkSel);

    const modeField = el('div', 'cg-so-ai-set-field');
    modeField.append(el('span', 'cg-so-ai-set-label', '连接协议'));
    const seg = el('div', 'cg-so-ai-seg');
    const sAcp = el('button', 'cg-so-ai-seg-btn' + (connectMode === 'acp' ? ' is-active' : ''), 'ACP 网页');
    sAcp.type = 'button';
    sAcp.dataset.mode = 'acp';
    sAcp.onclick = () => setConnectMode('acp');
    const sMcp = el('button', 'cg-so-ai-seg-btn' + (connectMode === 'mcp' ? ' is-active' : ''), 'MCP 客户端');
    sMcp.type = 'button';
    sMcp.dataset.mode = 'mcp';
    sMcp.onclick = () => setConnectMode('mcp');
    seg.append(sAcp, sMcp);
    modeField.append(seg);

    row1.append(bkField, modeField);
    settingsDrawer.append(row1);

    // 2. Model & Reasoning Effort (in ACP mode)
    if (connectMode === 'acp') {
      const row2 = el('div', 'cg-so-ai-set-grid');

      const mField = el('label', 'cg-so-ai-set-field');
      const mHead = el('span', 'cg-so-ai-set-label-row');
      mHead.append(el('span', 'cg-so-ai-set-label', '模型'));
      const mRef = el('button', 'cg-so-ai-link-btn', '刷新');
      mRef.type = 'button';
      mRef.disabled = busy;
      mRef.onclick = () => { void loadModelsAndAuth({ force: true }); };
      mHead.append(mRef);
      const mSel = el('select', 'cg-so-ai-select');
      mSel.dataset.control = 'settings-model';
      mField.append(mHead, mSel);

      const eField = el('label', 'cg-so-ai-set-field');
      eField.append(el('span', 'cg-so-ai-set-label', '思考强度'));
      const eSel = el('select', 'cg-so-ai-select');
      eSel.dataset.control = 'settings-effort';
      eField.append(eSel);

      populateModelAndEffortSelects(mSel, eSel);
      mSel.onchange = () => {
        selectedModel = mSel.value;
        renderAll();
      };
      eSel.onchange = () => {
        selectedEffort = eSel.value;
        renderAll();
      };

      row2.append(mField, eField);
      settingsDrawer.append(row2);
    }

    // 3. Execution Permission Bar (applies to both ACP Agent and external MCP tool scopes)
    settingsDrawer.append(buildPermissionField());

    // 4. Account & Connection Lifecycle
    const foot = el('div', 'cg-so-ai-set-foot');
    foot.append(el('span', 'cg-so-ai-set-account', formatAccountLabel(authAccount, activeAgentName())));
    const fBtns = el('div', 'cg-so-ai-row');
    if (connectMode === 'acp') {
      const reconnBtn = el('button', 'cg-so-ai-btn', status?.connected ? '重启 Agent' : '启动 Agent');
      reconnBtn.type = 'button';
      reconnBtn.dataset.action = 'reconnect-agent';
      reconnBtn.disabled = busy;
      reconnBtn.onclick = () => { void connectAgent(); };
      fBtns.append(reconnBtn);
    }
    const discBtn = el('button', 'cg-so-ai-btn cg-so-ai-btn-ghost', '断开连接器');
    discBtn.type = 'button';
    discBtn.dataset.action = 'disconnect-connector';
    discBtn.onclick = () => {
      closeStream();
      onDisconnectConnector?.();
    };
    fBtns.append(discBtn);
    foot.append(fBtns);
    settingsDrawer.append(foot);
  }

  function renderMcpView() {
    const isMcp = connectMode === 'mcp';
    mcpView.hidden = !isMcp;
    transcriptWrap.hidden = isMcp;
    transcript.hidden = isMcp;
    form.hidden = isMcp;
    updateJumpLatestButton();
    if (!isMcp) {
      mcpView.replaceChildren();
      if (followBottom) scheduleSnapTranscriptToBottom();
      return;
    }
    mcpView.replaceChildren();

    const bLabel = activeAgentName();
    const card = el('section', 'cg-so-ai-mcp-card');
    if (!mcpSetup) {
      card.append(el('p', 'cg-so-ai-mcp-note', `正在读取本地 MCP 服务与 ${bLabel} 连接状态…`));
      mcpView.append(card);
      return;
    }
    if (mcpSetup.enabled === false) {
      card.append(
        el('strong', 'cg-so-ai-mcp-title', '本地 MCP 入口未启用'),
        el('p', 'cg-so-ai-mcp-note', '当前连接器模式不支持外部 MCP 接入；切回「ACP」即可直接在网页内与 Agent 协同设计。'),
      );
      mcpView.append(card);
      return;
    }
    const info = currentMcpClient();
    const configured = Boolean(info?.configured);
    const top = el('div', 'cg-so-ai-mcp-head');
    const mcpPill = el('span', 'cg-so-ai-pill', configured ? '已接入' : '待连接');
    mcpPill.dataset.state = configured ? 'ok' : 'idle';
    top.append(el('strong', 'cg-so-ai-mcp-title', `MCP 直连 · ${bLabel}`), mcpPill);
    card.append(top);

    const ep = el('div', 'cg-so-ai-mcp-ep');
    ep.append(
      el('code', '', mcpSetup.mcp_url || `${client()?.baseUrl || 'http://127.0.0.1:8765'}/mcp`),
      el('span', '', ` · ${Number(mcpSetup.tool_count || 0)} 个仿真工具 · 网页实时联动`),
    );
    card.append(ep);

    card.append(el(
      'p',
      'cg-so-ai-mcp-note',
      'ACP 模式下网页内置工具已自动就绪；切到 MCP 模式是让外部原生客户端主动连入本机端点，只需一键登记本地地址，无需安装额外软件。',
    ));

    const actions = el('div', 'cg-so-ai-mcp-actions');
    if (info?.can_install !== false) {
      const linkBtn = el('button', 'cg-so-ai-send', busy ? '连接中…' : (configured ? `重新连接 ${bLabel}` : `一键连接 ${bLabel}`));
      linkBtn.type = 'button';
      linkBtn.dataset.action = 'mcp-connect';
      linkBtn.disabled = busy;
      linkBtn.onclick = () => { void connectExternalMcp(); };
      actions.append(linkBtn);
    }
    if (configured && info?.can_install !== false) {
      const unlinkBtn = el('button', 'cg-so-ai-btn', '断开接入');
      unlinkBtn.type = 'button';
      unlinkBtn.dataset.action = 'mcp-disconnect';
      unlinkBtn.disabled = busy;
      unlinkBtn.onclick = () => { void disconnectExternalMcp(); };
      actions.append(unlinkBtn);
    }
    if (info?.can_launch_app) {
      const appBtn = el('button', 'cg-so-ai-btn', `打开 ${info.desktop_app_name || bLabel}`);
      appBtn.type = 'button';
      appBtn.dataset.action = 'mcp-launch';
      appBtn.disabled = busy;
      appBtn.onclick = () => { void launchExternalMcpApp(); };
      actions.append(appBtn);
    }
    const copyBtn = el('button', 'cg-so-ai-btn', '复制端点配置');
    copyBtn.type = 'button';
    copyBtn.dataset.action = 'mcp-copy';
    copyBtn.onclick = () => {
      const snippet = info?.config_snippet || mcpSetup.mcp_url || '';
      if (snippet && win?.navigator?.clipboard?.writeText) {
        void win.navigator.clipboard.writeText(snippet)
          .then(() => notify(`已复制 ${bLabel} 的本地 MCP 端点配置。`))
          .catch(() => notify('复制失败，请展开下方配置手动复制。', { kind: 'warning' }));
      } else {
        notify('请展开下方配置片段查看本地 MCP 端点。');
      }
    };
    actions.append(copyBtn);
    card.append(actions);

    card.append(buildPermissionField({ isMcpView: true }));

    if (info?.config_snippet || info?.config_path) {
      const det = el('details', 'cg-so-ai-ext-mcp');
      det.append(el('summary', '', info.config_path ? `客户端配置 (${info.config_path})` : '查看本地 MCP 端点配置'));
      if (info.config_snippet) det.append(el('pre', 'cg-so-ai-mcp-pre', info.config_snippet));
      if (info.starter_prompt) det.append(el('pre', 'cg-so-ai-mcp-pre', info.starter_prompt));
      card.append(det);
    }

    mcpView.append(card);
  }

  function itemRenderSig(item) {
    const txt = String(item.text || '');
    const tail = txt.length > 48 ? txt.slice(-48) : txt;
    return `${item.role}|${item.status || ''}|${item.name || ''}|${txt.length}|${tail}|${item.completedAt || 0}|${item.durationMs ?? ''}|${activeAgentName()}`;
  }

  function buildAssistantFooterText(item) {
    if (item.role !== 'assistant' || item.status === 'running') return '';
    const parts = [];
    const dur = formatDurationMs(item.durationMs);
    if (dur) parts.push(`耗时 ${dur}`);
    const clk = formatClockWithSeconds(item.completedAt);
    if (clk) parts.push(`完成于 ${clk}`);
    return parts.join(' · ');
  }

  function createTranscriptNode(item) {
    if (item.role === 'tool') {
      const det = el('details', 'cg-so-ai-tool');
      det.dataset.itemId = item.id;
      const sum = el('summary', '');
      const mark = el('span', 'cg-so-ai-tool-mark');
      const nameEl = el('span', 'cg-so-ai-tool-name');
      const stateEl = el('span', 'cg-so-ai-tool-state');
      sum.append(mark, nameEl, stateEl);
      const pre = el('pre', '');
      det.append(sum, pre);
      const refs = { mark, nameEl, stateEl, pre };
      patchTranscriptNode(refs, item);
      return { el: det, refs };
    }
    const bubble = el('article', 'cg-so-ai-msg is-' + item.role);
    bubble.dataset.itemId = item.id;
    const label = el('span', 'cg-so-ai-role');
    const bodyBox = el('div', 'cg-so-ai-msg-body');
    const foot = el('footer', 'cg-so-ai-msg-foot');
    foot.hidden = true;
    bubble.append(label, bodyBox, foot);
    const refs = { label, bodyBox, foot };
    patchTranscriptNode(refs, item);
    return { el: bubble, refs };
  }

  function patchTranscriptNode(refs, item) {
    if (item.role === 'tool') {
      const stIcon = item.status === 'failed' ? '✗' : item.status === 'running' ? '⋯' : '✓';
      const stLabel = item.status === 'failed' ? '失败' : item.status === 'running' ? '执行中' : '已完成';
      if (refs.mark) {
        refs.mark.className = `cg-so-ai-tool-mark is-${item.status || 'completed'}`;
        refs.mark.textContent = stIcon;
      }
      if (refs.nameEl) refs.nameEl.textContent = item.name || '工具调用';
      if (refs.stateEl) refs.stateEl.textContent = stLabel;
      if (refs.pre) refs.pre.textContent = item.text || '';
      return;
    }
    if (refs.label) refs.label.textContent = item.role === 'user' ? '你' : activeAgentName();
    if (refs.bodyBox) {
      if (item.role === 'user') {
        const cleanUser = stripContextPrefix(item.text || '');
        if (refs.userText) {
          refs.userText.textContent = cleanUser;
        } else {
          refs.userText = el('div', 'cg-so-ai-user-text', cleanUser);
          refs.bodyBox.replaceChildren(refs.userText);
        }
      } else if (!item.text && item.status === 'running') {
        refs.bodyBox.replaceChildren(el('div', 'cg-so-ai-thinking', '思考中…'));
      } else {
        refs.bodyBox.replaceChildren(renderMarkdownMessage(doc, item.text || '', { onOpenReport: openReportViewer }));
      }
    }
    if (refs.foot) {
      const footText = buildAssistantFooterText(item);
      refs.foot.textContent = footText;
      refs.foot.hidden = !footText;
    }
  }

  function renderHistoryBar(cur, pager, hiddenLocal) {
    historyBar.replaceChildren();
    const remoteMore = pager.remoteHasMore ? Math.max(0, Number(pager.remoteOlderCount) || 0) : 0;
    const totalMore = hiddenLocal + remoteMore;
    const hasMoreToLoad = hiddenLocal > 0 || pager.remoteHasMore;
    const legacyTruncated = !hasMoreToLoad && (Number(cur?.truncatedBefore) || 0) > 0;

    if (pager.remoteError) {
      const errRow = el('div', 'cg-so-ai-history-row');
      errRow.append(el('span', 'cg-so-ai-history-err', pager.remoteError));
      const retryBtn = el('button', 'cg-so-ai-history-btn', '重试加载');
      retryBtn.type = 'button';
      retryBtn.dataset.action = 'load-older-messages';
      retryBtn.onclick = () => { void loadOlderMessages(cur, { loadAll: false }); };
      errRow.append(retryBtn);
      historyBar.append(errRow);
      return;
    }

    if (hasMoreToLoad || pager.remoteLoading) {
      const row = el('div', 'cg-so-ai-history-row');
      const loadBtn = el(
        'button',
        'cg-so-ai-history-btn is-primary',
        pager.remoteLoading
          ? '正在加载更早对话…'
          : (totalMore > 0 ? `↑ 查看更早对话（还有 ${totalMore} 条）` : '↑ 查看更早对话'),
      );
      loadBtn.type = 'button';
      loadBtn.dataset.action = 'load-older-messages';
      loadBtn.disabled = pager.remoteLoading;
      loadBtn.onclick = () => { void loadOlderMessages(cur, { loadAll: false }); };
      row.append(loadBtn);

      if (!pager.remoteLoading && (hiddenLocal > LOAD_MORE_BATCH || pager.remoteHasMore || totalMore > LOAD_MORE_BATCH)) {
        const allLabel = (pager.remoteHasMore && totalMore > LOAD_ALL_MAX_FETCH)
          ? `加载更早 ${LOAD_ALL_MAX_FETCH} 条`
          : '展开全部';
        const allBtn = el('button', 'cg-so-ai-history-btn', allLabel);
        allBtn.type = 'button';
        allBtn.dataset.action = 'load-all-messages';
        allBtn.onclick = () => { void loadOlderMessages(cur, { loadAll: true }); };
        row.append(allBtn);
      }

      const sourceHint = pager.remoteHasMore
        ? '本机完整归档'
        : (hiddenLocal > 0 ? '本地已缓存' : '');
      if (sourceHint) {
        row.append(el('span', 'cg-so-ai-history-hint', sourceHint));
      }
      historyBar.append(row);
      return;
    }

    if (legacyTruncated) {
      const row = el('div', 'cg-so-ai-history-row');
      const tip = client()
        ? `已显示全部已保存记录（更早 ${cur.truncatedBefore} 条在旧版浏览器缓存中未归档）`
        : `本地仅保留最近记录（更早 ${cur.truncatedBefore} 条 · 连接本机 Connector 可查询完整归档）`;
      row.append(el('span', 'cg-so-ai-history-hint', tip));
      if (client() && !pager.remoteProbed) {
        const probeBtn = el('button', 'cg-so-ai-history-btn', '检查本机归档');
        probeBtn.type = 'button';
        probeBtn.dataset.action = 'probe-older-messages';
        probeBtn.onclick = () => { void probeRemoteHistory(cur, { force: true }); };
        row.append(probeBtn);
      }
      historyBar.append(row);
    }
  }

  function renderTranscript({ forceRebuild = false, preserveScroll = false, forceFollowBottom = false } = {}) {
    const cur = activeThread();
    const curId = cur?.id || '';
    const items = cur?.items || [];
    const pager = getPager(curId);

    const switchedThread = renderedThreadId !== curId;
    const hadItems = itemNodeMap.size > 0;
    const prevScrollHeight = Number(transcript.scrollHeight) || 0;
    const prevScrollTop = Number(transcript.scrollTop) || 0;
    const wasNearBottom = isTranscriptNearBottom();
    // While the reader is scrolled away from the bottom, pin the viewport to the same
    // message so appends, prunes, or rebuilds cannot slide the content underneath them.
    const viewAnchor = (!switchedThread && hadItems && !followBottom && !preserveScroll && !forceFollowBottom)
      ? captureScrollAnchor()
      : null;

    if (!items.length) {
      renderedThreadId = curId;
      itemNodeMap.clear();
      lastTailSig = '';
      followBottom = true;
      hasUnseenUpdate = false;
      const empty = el('div', 'cg-so-ai-empty');
      if (pager.remoteProbing || pager.remoteLoading) {
        empty.append(
          el('strong', '', '正在恢复历史对话…'),
          el('p', '', '正在从本机 SpiceOwl Connector 读取此对话的完整归档记录。'),
        );
      } else {
        empty.append(
          el('strong', '', `${activeAgentName()} 已就绪`),
          el('p', '', '直接描述你的电路设计或仿真需求；AI 修改原理图、调整配置与跑完波形后，都会实时联动对应窗口。'),
        );
      }
      transcript.replaceChildren(empty);
      updateJumpLatestButton();
      return;
    }

    const visibleCount = Math.min(items.length, Math.max(INITIAL_VISIBLE_ITEMS, pager.visibleCount));
    const startIdx = Math.max(0, items.length - visibleCount);
    const visibleItems = items.slice(startIdx);
    const hiddenLocal = startIdx;
    const hasMoreToLoad = hiddenLocal > 0 || pager.remoteHasMore;
    const legacyTruncated = !hasMoreToLoad && (Number(cur?.truncatedBefore) || 0) > 0;
    const showHistoryBar = hasMoreToLoad || pager.remoteLoading || Boolean(pager.remoteError) || legacyTruncated;

    const needsReset = forceRebuild || renderedThreadId !== curId || !itemNodeMap.size;
    if (needsReset) {
      renderedThreadId = curId;
      itemNodeMap.clear();
      transcript.replaceChildren();
    } else {
      // Prune nodes that are outside the active visible window
      const activeIds = new Set(visibleItems.map(it => it.id));
      for (const [id, rec] of itemNodeMap.entries()) {
        if (!activeIds.has(id)) {
          rec.el.remove?.();
          itemNodeMap.delete(id);
        }
      }
    }

    if (showHistoryBar) {
      renderHistoryBar(cur, pager, hiddenLocal);
      if (historyBar.parentNode !== transcript) {
        const firstChild = transcript.children?.[0] || null;
        if (firstChild && typeof transcript.insertBefore === 'function') {
          transcript.insertBefore(historyBar, firstChild);
        } else {
          transcript.append(historyBar);
        }
      }
    } else if (historyBar.parentNode === transcript) {
      historyBar.remove?.();
    }

    const offset = historyBar.parentNode === transcript ? 1 : 0;

    for (let idx = 0; idx < visibleItems.length; idx++) {
      const item = visibleItems[idx];
      const sig = itemRenderSig(item);
      const existing = itemNodeMap.get(item.id);
      if (existing && existing.role === item.role) {
        if (existing.sig !== sig) {
          patchTranscriptNode(existing.refs, item);
          existing.sig = sig;
        }
      } else {
        if (existing) existing.el.remove?.();
        const created = createTranscriptNode(item);
        itemNodeMap.set(item.id, { el: created.el, refs: created.refs, sig, role: item.role });
        const refChild = transcript.children?.[offset + idx] || null;
        if (refChild && refChild !== created.el && typeof transcript.insertBefore === 'function') {
          transcript.insertBefore(created.el, refChild);
        } else {
          transcript.append(created.el);
        }
      }
    }

    if (viewAnchor) restoreScrollAnchor(viewAnchor);

    const tailItem = visibleItems[visibleItems.length - 1] || null;
    const nextTailSig = tailItem ? `${curId}|${items.length}|${tailItem.id}|${itemRenderSig(tailItem)}` : `${curId}|0`;
    const tailChanged = Boolean(lastTailSig) && !switchedThread && lastTailSig !== nextTailSig;
    lastTailSig = nextTailSig;

    if (preserveScroll) {
      const delta = (Number(transcript.scrollHeight) || 0) - prevScrollHeight;
      if (delta > 0) {
        programmaticScroll = true;
        transcript.scrollTop = prevScrollTop + delta;
        programmaticScroll = false;
      }
      followBottom = isTranscriptNearBottom();
      if (followBottom) hasUnseenUpdate = false;
    } else {
      const shouldFollow = forceFollowBottom || forceRebuild || switchedThread || !hadItems || followBottom || wasNearBottom;
      if (shouldFollow) {
        followBottom = true;
        hasUnseenUpdate = false;
        scheduleSnapTranscriptToBottom();
      } else if (tailChanged) {
        hasUnseenUpdate = true;
      }
    }
    updateJumpLatestButton();
  }

  function renderAside({ force = false } = {}) {
    aside.hidden = densityMode !== 'expanded';
    if (densityMode !== 'expanded') {
      lastAsideSig = '';
      return;
    }
    const active = getActiveCircuit?.();
    const grouped = buildSchematicGroupedTimeline(liveSteps, liveState?.activeStepSeq ?? null, {
      activeSchematicKey: liveState?.schematicKey || '',
      activeSchematicLabel: liveState?.schematicLabel || '',
    });
    const timeline = grouped.activeGroup?.timeline || { stations: [], activeStation: null, totalStations: 0, totalMinorSteps: 0 };
    const asideSig = JSON.stringify({
      threads: threads.map(t => [t.id, t.title, t.items.length, t.remoteMessageCount || 0, t.remoteTotal || 0, t.updatedAt]),
      cur: activeThread()?.id || '',
      busy,
      run: isRunning(),
      circuit: active?.label || '',
      libKey: liveState?.libKey || '',
      schemKey: liveState?.schematicKey || '',
      model: selectedModel || defaultModel || '',
      eff: selectedEffort || '',
      perm: currentPermissionMode(),
      stations: timeline.stations.map(s => [s.id, s.version, s.title, s.status, s.minorSteps.length]),
      collapsedStations: grouped.collapsedStations,
      activeStation: timeline.activeStation?.id || '',
    });
    if (!force && asideSig === lastAsideSig) return;
    lastAsideSig = asideSig;
    aside.replaceChildren();

    // 1. Conversation Manager (in expanded sidebar, quick 1-click thread switcher)
    const convSec = el('section', 'cg-so-ai-aside-sec');
    const convHead = el('div', 'cg-so-ai-aside-head');
    convHead.append(el('h4', 'cg-so-ai-aside-title', `对话管理 (${threads.length})`));
    const convNew = el('button', 'cg-so-ai-link-btn', '+ 新建');
    convNew.type = 'button';
    convNew.dataset.action = 'aside-new-thread';
    convNew.disabled = busy || isRunning();
    convNew.onclick = () => { void startNewConversation(); };
    convHead.append(convNew);
    convSec.append(convHead);
    const list = el('div', 'cg-so-ai-thread-list');
    renderThreadListItems(list, { compact: false });
    convSec.append(list);
    aside.append(convSec);

    // 2. Active Circuit & Model Context
    const ctxSec = el('section', 'cg-so-ai-aside-sec');
    ctxSec.append(el('h4', 'cg-so-ai-aside-title', '当前协同上下文'));
    const modelLabel = selectedModel || defaultModel || '默认模型';
    const effLabel = selectedEffort ? (EFFORT_LABELS[selectedEffort] || selectedEffort) : '默认';
    ctxSec.append(
      el('div', 'cg-so-ai-aside-kv', `电路：${active?.label || '当前画布'}`),
      el('div', 'cg-so-ai-aside-kv', `模型：${modelLabel} · 思考 ${effLabel}`),
      el('div', 'cg-so-ai-aside-kv', `权限：${PERMISSION_META[currentPermissionMode()].label}`),
    );
    aside.append(ctxSec);

    // 3. Clean Major-Station Summary (never polluted by 100+ identical run-ready ticks)
    const stepSec = el('section', 'cg-so-ai-aside-sec cg-so-ai-aside-traj');
    const stepHead = el('div', 'cg-so-ai-aside-head');
    stepHead.append(el('h4', 'cg-so-ai-aside-title', `实时协同轨迹 (${grouped.totalStations} 站)`));
    if (hasFloatingOverlay) {
      const openOvBtn = el('button', 'cg-so-ai-link-btn', '悬浮展开');
      openOvBtn.type = 'button';
      openOvBtn.onclick = () => workflowOverlay.toggle();
      stepHead.append(openOvBtn);
    }
    stepSec.append(stepHead);
    if (timeline.stations.length) {
      const sList = el('div', 'cg-so-ai-aside-steps');
      for (const st of [...timeline.stations].slice(-8).reverse()) {
        const row = el('button', 'cg-so-ai-aside-step' + (st.id === timeline.activeStation?.id ? ' is-active' : ''));
        row.type = 'button';
        row.onclick = () => {
          if (st.seq != null) liveSync?.selectStep?.(st.seq);
          if (hasFloatingOverlay) workflowOverlay.open();
        };
        row.append(
          el('span', 'cg-so-ai-aside-seq', st.version),
          el('span', 'cg-so-ai-aside-stitle', `${st.title} (${st.minorSteps.length}步)`),
        );
        sList.append(row);
      }
      stepSec.append(sList);
      if (grouped.collapsedStations > 0) {
        stepSec.append(el('div', 'cg-so-ai-aside-kv', `已收起同库 ${grouped.collapsedGroupsCount} 张历史原理图（${grouped.collapsedStations} 站）`));
      }
    } else if (grouped.collapsedStations > 0) {
      stepSec.append(el('div', 'cg-so-ai-aside-kv', `当前原理图暂无步骤；已自动收起同库 ${grouped.collapsedGroupsCount} 张历史原理图（${grouped.collapsedStations} 站），点「悬浮展开」可查看。`));
    } else {
      stepSec.append(el('div', 'cg-so-ai-aside-kv', 'AI 每次修改电路版本、提交仿真或验收指标后，将在此显示精简大节点。'));
    }
    aside.append(stepSec);
  }

  function renderHeaderAndComposer({ force = false } = {}) {
    const isExpanded = densityMode === 'expanded';
    const isMcp = connectMode === 'mcp';
    const connected = Boolean(status?.connected);
    const needsRecovery = Boolean(status?.recovery_required);
    const mcpReady = Boolean(currentMcpClient()?.configured);
    const headerSig = JSON.stringify([
      densityMode, connectMode, busy, status?.state, status?.last_error?.code, connected, needsRecovery,
      mcpReady, activeBackendId(), selectedModel, defaultModel, selectedEffort,
      currentPermissionMode(), models.length,
    ]);
    if (!force && headerSig === lastHeaderSig) return;
    lastHeaderSig = headerSig;

    root.dataset.density = densityMode;
    root.dataset.connectMode = connectMode;

    // Compact: centered SVG ☰ + square SVG + button; Expanded: threads live in right sidebar, show "+ 新对话" + inline Model/Effort/ACP-MCP
    threadsBtn.hidden = isExpanded || isMcp;
    newChatBtn.hidden = isMcp;
    newChatBtn.className = isExpanded ? 'cg-so-ai-btn cg-so-ai-new-btn' : 'cg-so-ai-icon-btn';
    newChatBtn.replaceChildren(
      makeUiIcon(doc, 'plus', isExpanded ? 12 : 14),
      ...(isExpanded ? [el('span', '', '新对话')] : []),
    );
    newChatBtn.disabled = busy || isRunning();

    quickControls.hidden = !isExpanded;
    headModelSelect.hidden = isMcp;
    headEffortSelect.hidden = isMcp;
    if (isExpanded && !isMcp) {
      populateModelAndEffortSelects(headModelSelect, headEffortSelect);
    }

    acpModeBtn.classList.toggle('is-active', !isMcp);
    acpModeBtn.setAttribute('aria-pressed', String(!isMcp));
    mcpModeBtn.classList.toggle('is-active', isMcp);
    mcpModeBtn.setAttribute('aria-pressed', String(isMcp));

    if (isMcp) {
      statusPill.textContent = `${activeAgentName()} · ${mcpReady ? 'MCP 已接入' : 'MCP 待连'}`;
      statusPill.dataset.state = mcpReady ? 'ok' : 'idle';
    } else {
      const stateText = agentStateLabel(status, isRunning());
      statusPill.textContent = `${activeAgentName()} · ${stateText}`;
      statusPill.dataset.state = (needsRecovery || status?.state === 'failed' || status?.state === 'awaiting_approval') ? 'warn' : connected ? 'ok' : 'idle';
    }

    const showStop = !isMcp && isRunning();
    newChatBtn.disabled = busy || isRunning() || needsRecovery;
    stopBtn.hidden = !showStop;
    stopBtn.disabled = false;
    sendBtn.hidden = showStop;
    sendBtn.disabled = busy || isRunning() || (!isMcp && needsRecovery);
    input.disabled = false;
    input.placeholder = '向本机 AI 提问或协作调试当前电路（Enter 发送，Shift+Enter 换行）…';

    // Compact summary chip in composer footer (model + effort + permission; click opens Settings)
    const modelShort = selectedModel || defaultModel || '默认模型';
    const effShort = selectedEffort ? ` · ${EFFORT_LABELS[selectedEffort] || selectedEffort}` : '';
    const permShort = PERMISSION_META[currentPermissionMode()].short;
    metaChipBtn.textContent = `${modelShort}${effShort} · ${permShort} ▾`;
  }

  function renderAll() {
    if (destroyed) return;
    cancelTranscriptRaf();
    renderHeaderAndComposer();
    renderRecoveryBanner();
    renderThreadsDrawer();
    renderHistoryDrawer();
    renderSettingsDrawer();
    renderMcpView();
    renderTranscript();
    renderAside();
    syncMcpPoller();
  }

  async function loadRecoverySnapshot({ force = false } = {}) {
    const c = client();
    if (!c || destroyed || recoveryLoading || (!force && recoverySnapshot)) return;
    recoveryLoading = true;
    renderRecoveryBanner();
    try {
      const snap = await c.request('/api/codex/recovery', { timeout: 10000 }).catch(() => null);
      if (destroyed) return;
      if (snap && typeof snap === 'object') {
        recoverySnapshot = snap;
      }
    } finally {
      recoveryLoading = false;
      renderRecoveryBanner();
    }
  }

  async function reconcileRecovery() {
    const c = client();
    if (!c || busy || destroyed) return;
    busy = true;
    setNote('');
    renderAll();
    try {
      const needSideEffectConfirm = recoverySnapshot ? Boolean(recoverySnapshot.has_possible_side_effects) : true;
      if (needSideEffectConfirm && !recoveryConfirmed) {
        setNote('请先勾选确认远端无重复任务，再归档恢复。', true);
        return;
      }
      await c.request('/api/codex/recover', {
        method: 'POST',
        body: {
          resolution: 'abort_and_reset_thread',
          note: 'Reconciled interrupted turn from ChipDock AI panel.',
          confirmed_side_effects_checked: Boolean(recoveryConfirmed),
        },
        timeout: 20000,
      });
      recoverySnapshot = null;
      recoveryConfirmed = false;
      approvals.clear();
      renderApprovals();
      status = { ...status, recovery_required: false, state: 'disconnected', thread_id: null, turn_id: null };
      const chosen = activeBackendId();
      const payload = {};
      if (chosen) payload.backend = chosen;
      if (selectedModel) payload.model = selectedModel;
      await c.request('/api/codex/connect', { method: 'POST', body: payload, timeout: 30000 }).catch(() => null);
      modelsLoaded = false;
      await refreshStatus();
      openStream();
      notify?.('已归档上次中断会话并恢复连接，可直接发送消息。');
    } catch (err) {
      setNote(err?.message || '归档恢复失败，请重试', true);
      void loadRecoverySnapshot({ force: true });
    } finally {
      busy = false;
      renderAll();
    }
  }

  function renderRecoveryBanner() {
    recoveryBox.replaceChildren();
    const needsRecovery = connectMode !== 'mcp' && Boolean(status?.recovery_required);
    recoveryBox.hidden = !needsRecovery;
    if (!needsRecovery) return;

    const headRow = el('div', 'cg-so-ai-recovery-head');
    headRow.append(el('strong', '', '上次会话异常中断，需先确认归档'));
    const desc = el(
      'p',
      'cg-so-ai-recovery-desc',
      '上一次 SpiceOwl Connector 重启或断连时仍有未结束的请求；为防止自动重放远端仿真/写操作，已暂停新对话。',
    );
    recoveryBox.append(headRow, desc);

    const reqCount = Array.isArray(recoverySnapshot?.interrupted_requests) ? recoverySnapshot.interrupted_requests.length : 0;
    const callTools = Array.isArray(recoverySnapshot?.unresolved_calls)
      ? recoverySnapshot.unresolved_calls.map(x => x?.tool || x?.call_id).filter(Boolean)
      : [];
    const appCount = Array.isArray(recoverySnapshot?.unresolved_approvals) ? recoverySnapshot.unresolved_approvals.length : 0;
    if (recoveryLoading && !recoverySnapshot) {
      recoveryBox.append(el('div', 'cg-so-ai-recovery-meta', '正在读取中断记录详情…'));
    } else if (recoverySnapshot) {
      const parts = [];
      if (reqCount) parts.push(`受影响请求 ${reqCount} 条`);
      if (callTools.length) parts.push(`未完成工具：${callTools.slice(0, 4).join(', ')}`);
      if (appCount) parts.push(`未完成审批 ${appCount} 项`);
      const detail = parts.length ? parts.join(' · ') : '未检测到进行中的副作用工具调用，可直接归档解锁。';
      recoveryBox.append(el('div', 'cg-so-ai-recovery-meta', `${detail}（不会自动重放）`));
    }

    const needsConfirm = recoverySnapshot ? Boolean(recoverySnapshot.has_possible_side_effects) : true;
    if (needsConfirm) {
      const checkWrap = el('label', 'cg-so-ai-recovery-check');
      const chk = doc.createElement('input');
      chk.type = 'checkbox';
      chk.checked = recoveryConfirmed;
      chk.dataset.action = 'confirm-recovery';
      chk.onchange = () => {
        recoveryConfirmed = Boolean(chk.checked);
        renderRecoveryBanner();
      };
      checkWrap.append(chk, el('span', '', '我已核对远端无重复仿真/操作，确认归档旧会话'));
      recoveryBox.append(checkWrap);
    }

    const actions = el('div', 'cg-so-ai-row');
    const recoverBtn = el('button', 'cg-so-ai-send cg-so-ai-xs', busy ? '正在恢复…' : '归档并恢复对话');
    recoverBtn.type = 'button';
    recoverBtn.dataset.action = 'reconcile-recovery';
    recoverBtn.disabled = busy || recoveryLoading || (needsConfirm && !recoveryConfirmed);
    recoverBtn.onclick = () => void reconcileRecovery();
    actions.append(recoverBtn);
    recoveryBox.append(actions);
  }

  function renderApprovals() {
    approvalsBox.replaceChildren();
    const pending = [...approvals.values()].filter(a => a && a.status !== 'resolved');
    approvalsBox.hidden = !pending.length;
    for (const item of pending) {
      const card = el('div', 'cg-so-ai-approval');
      card.append(el('strong', '', `待确认：${item.params?.tool || item.method || '执行本机操作'}`));
      card.append(el('pre', '', JSON.stringify(item.params ?? {}, null, 2).slice(0, 1200)));
      const row = el('div', 'cg-so-ai-approval-actions');
      const allow = el('button', 'cg-so-ai-send', '批准');
      allow.type = 'button';
      const deny = el('button', 'cg-so-ai-btn', '拒绝');
      deny.type = 'button';
      const decide = async (decision) => {
        const c = client();
        if (!c) return;
        allow.disabled = deny.disabled = true;
        try {
          await c.request('/api/codex/approval', {
            method: 'POST',
            body: { approval_id: item.approval_id, decision },
            timeout: 20000,
          });
          item.status = 'resolved';
          renderApprovals();
          void refreshStatus();
        } catch (err) {
          allow.disabled = deny.disabled = false;
          setNote(err?.message || '审批提交失败', true);
        }
      };
      allow.onclick = () => void decide('approve');
      deny.onclick = () => void decide('deny');
      row.append(allow, deny);
      card.append(row);
      approvalsBox.append(card);
    }
  }

  function upsertItem(threadId, id, role, patch = {}, { streaming = false, forceFollowBottom = false } = {}) {
    const tid = threadId || status?.thread_id || viewingThreadId || 'default';
    const th = ensureThread(tid, { selectIfEmpty: true });
    if (!th) return null;
    let row = th.items.find(m => m.id === id);
    const isNew = !row;
    if (!row) {
      row = { id, role, text: '', name: '', status: '' };
      th.items.push(row);
      const pager = getPager(th.id);
      if (activeThread()?.id === th.id || pager.visibleCount >= th.items.length - 1) {
        pager.visibleCount = Math.max(pager.visibleCount + 1, INITIAL_VISIBLE_ITEMS);
      }
    }
    // Never overwrite a real tool display name with a generic fallback like '工具调用' or 'dynamicToolCall'
    if (role === 'tool' && patch.name && row.name && !['工具调用', 'dynamicToolCall'].includes(row.name)) {
      if (['工具调用', 'dynamicToolCall'].includes(patch.name) || (row.name.includes(' · ') && !patch.name.includes(' · ') && row.name.startsWith(patch.name))) {
        const nextPatch = { ...patch };
        delete nextPatch.name;
        Object.assign(row, nextPatch);
      } else {
        Object.assign(row, patch);
      }
    } else {
      Object.assign(row, patch);
    }
    th.updatedAt = Date.now();
    if (role === 'user' && patch.text && /^新对话 #/.test(th.title)) {
      th.title = deriveThreadTitle(patch.text, threads.length);
    }
    saveThreads({ immediate: !streaming });
    if (activeThread()?.id === th.id) {
      if (forceFollowBottom) {
        followBottom = true;
        hasUnseenUpdate = false;
      }
      if (streaming) scheduleTranscriptRender();
      else renderTranscript({ forceFollowBottom });
    }
    if (!streaming && isNew) {
      if (densityMode === 'expanded') renderAside();
      if (threadsOpen) renderThreadsDrawer();
    }
    return row;
  }

  async function seedUiPatchCursor() {
    if (uiPatchSeeded || destroyed) return uiPatchSeedPromise;
    const c = client();
    if (!c) return null;
    uiPatchSeeded = true;
    uiPatchSeedPromise = (async () => {
      try {
        const res = await c.request('/api/codex/ui-patches?after=0', { timeout: 8000 });
        if (destroyed || !res) return;
        const maxSeed = Number.isFinite(earliestPendingRev) ? Math.max(0, earliestPendingRev - 1) : res.revision;
        const targetRev = Math.min(Number(res.revision) || 0, maxSeed);
        if (Number.isInteger(targetRev) && targetRev > uiPatchRevision) {
          uiPatchRevision = targetRev;
        }
      } catch {}
    })();
    return uiPatchSeedPromise;
  }

  async function syncUiPatches(minRev = 0) {
    const c = client();
    if (!c || destroyed) return;
    if (Number.isInteger(minRev) && minRev > 0 && minRev < earliestPendingRev) {
      earliestPendingRev = minRev;
    }
    if (uiPatchSeedPromise) {
      try { await uiPatchSeedPromise; } catch {}
    }
    if (patchSyncInFlight) {
      patchSyncQueued = true;
      return patchSyncInFlight;
    }
    uiPatchSeeded = true;
    patchSyncInFlight = (async () => {
      try {
        // If a live event announces a smaller revision than our cached cursor (e.g., SpiceOwl
        // server restarted and reset its in-memory revision counter), rewind cursor cleanly.
        let queryAfter = uiPatchRevision;
        if (Number.isInteger(minRev) && minRev > 0 && minRev <= queryAfter) {
          queryAfter = Math.max(0, minRev - 1);
          uiPatchRevision = queryAfter;
        }
        let res = await c.request(`/api/codex/ui-patches?after=${queryAfter}`, { timeout: 10000 });
        if (destroyed || !res) return;
        if (Number.isInteger(res.revision) && res.revision < uiPatchRevision) {
          uiPatchRevision = 0;
          res = await c.request('/api/codex/ui-patches?after=0', { timeout: 10000 });
          if (destroyed || !res) return;
        }
        const patches = Array.isArray(res.patches) ? res.patches : [];
        for (const patch of patches) {
          const rev = Number(patch?.revision);
          if (Number.isInteger(rev) && rev <= uiPatchRevision) continue;
          if (Number.isInteger(rev) && rev > uiPatchRevision) uiPatchRevision = rev;
          if(patch.kind==='workspace_changed')window.dispatchEvent(new CustomEvent('spiceowl-workspace',{detail:patch.payload}));
          const mapped = mapSpiceOwlUiPatchToCoDesign(patch);
          if (mapped) {
            try {
              onCoDesignEvent?.(mapped);
            } catch (err) {
              console.error('[ChipDock AI] co-design patch dispatch failed:', err);
            }
          }
        }
        if (Number.isInteger(res.revision) && res.revision > uiPatchRevision) {
          uiPatchRevision = res.revision;
        }
      } catch (err) {
        if (err?.name !== 'AbortError') {
          console.warn('[ChipDock AI] syncUiPatches failed:', err);
        }
      }
    })();
    try {
      await patchSyncInFlight;
    } finally {
      patchSyncInFlight = null;
      if (patchSyncQueued && !destroyed) {
        patchSyncQueued = false;
        void syncUiPatches(0);
      }
    }
  }

  function handleEvent(ev) {
    if (!ev || typeof ev.method !== 'string') return;
    if (Number.isSafeInteger(ev.id) && ev.id > cursor) cursor = ev.id;
    const params = ev.params && typeof ev.params === 'object' ? ev.params : {};
    const tid = ev.thread_id || params.threadId || params.thread_id || status?.thread_id || '';
    const turnId = ev.turn_id || params.turnId || params.turn_id || 't';

    const mapped = mapSpiceOwlEventToCoDesign(ev);
    if (mapped) {
      try {
        onCoDesignEvent?.(mapped);
      } catch (err) {
        console.error('[ChipDock AI] co-design event dispatch failed:', err);
      }
    }

    if (ev.method === 'ui/workspace_patch') {
      void syncUiPatches(Number(params.revision) || 0);
    } else if (ev.method === 'error') {
      status = { ...status, last_error: {
        code: params.error?.codexErrorInfo || params.error?.code,
        message: params.error?.message,
      } };
      setNote(agentFailureMessage(status.last_error), true);
      renderHeaderAndComposer();
    } else if (ev.method === 'turn/started') {
      status = { ...status, last_error: null };
      setNote('');
      if (!activeTurnStartedAt) activeTurnStartedAt = Date.now();
      activeTurnLastAssistantId = '';
      workflowOverlay?.setAiActivity?.({ running: true, agentName: activeAgentName(), label: '思考与规划中…' });
      if (!isRunning()) {
        status = { ...status, state: 'running', turn_id: turnId || status.turn_id };
        renderHeaderAndComposer();
      }
    } else if (ev.method === 'bridge/user_message' && typeof params.text === 'string') {
      const id = 'user:' + (ev.request_key || params.request_key || ev.id);
      upsertItem(tid, id, 'user', { text: params.text });
    } else if (ev.method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
      if (!activeTurnStartedAt) activeTurnStartedAt = Date.now();
      if (!isRunning()) {
        status = { ...status, state: 'running' };
        renderHeaderAndComposer();
      }
      const id = params.itemId || `assistant:${turnId}`;
      activeTurnLastAssistantId = id;
      const th = ensureThread(tid || status?.thread_id || 'default', { selectIfEmpty: true });
      const prev = th?.items.find(m => m.id === id);
      upsertItem(tid, id, 'assistant', {
        text: (prev?.text || '') + params.delta,
        status: 'running',
        startedAt: prev?.startedAt || activeTurnStartedAt,
      }, { streaming: true });
    } else if (ev.method === 'item/started' || ev.method === 'item/completed') {
      if (ev.method === 'item/started' && !isRunning()) {
        status = { ...status, state: 'running' };
        renderHeaderAndComposer();
      }
      const item = params.item || {};
      const complete = ev.method === 'item/completed';
      if (item.type === 'agentMessage') {
        const id = item.id || `assistant:${turnId}`;
        activeTurnLastAssistantId = id;
        const th = ensureThread(tid || status?.thread_id || 'default', { selectIfEmpty: true });
        const prev = th?.items.find(m => m.id === id);
        const startedAt = prev?.startedAt || activeTurnStartedAt || Date.now();
        const completedAt = complete ? Date.now() : undefined;
        const durationMs = complete && startedAt ? Math.max(0, completedAt - startedAt) : undefined;
        upsertItem(tid, id, 'assistant', {
          text: typeof item.text === 'string' ? item.text : (prev?.text || ''),
          status: complete ? 'completed' : 'running',
          startedAt,
          ...(complete ? { completedAt, durationMs } : {}),
        }, { streaming: !complete });
      } else if (item.id && item.type !== 'userMessage') {
        const rawName = item.type === 'fileChange'
          ? '编辑电路/源码文件'
          : (item.tool || item.name || item.type || '工具调用');
        const displayName = formatToolDisplayName(rawName, item);
        const th = ensureThread(tid || status?.thread_id || 'default', { selectIfEmpty: true });
        const prevTool = th?.items.find(m => m.id === item.id);
        const nextText = typeof item.output === 'string'
          ? item.output
          : (complete && prevTool?.text && prevTool.text.length > 2 && !item.output
            ? prevTool.text
            : JSON.stringify(item.changes ?? item.arguments ?? item.command ?? item, null, 2).slice(0, 4000));
        const nextStatus = complete
          ? (item.status === 'failed' || (typeof item.exitCode === 'number' && item.exitCode !== 0) ? 'failed' : (prevTool?.status === 'failed' ? 'failed' : 'completed'))
          : 'running';
        if (!complete) {
          workflowOverlay?.setAiActivity?.({ running: true, agentName: activeAgentName(), label: `执行：${displayName}` });
        }
        upsertItem(tid, item.id, 'tool', {
          name: displayName,
          text: nextText,
          status: nextStatus,
        }, { streaming: !complete });
      }
    } else if (ev.method === 'tool/result') {
      const displayName = formatToolDisplayName(params.tool || '工具调用', params.result);
      upsertItem(tid, params.call_id || `tool:${ev.id}`, 'tool', {
        name: displayName,
        text: JSON.stringify(params.result ?? {}, null, 2).slice(0, 4000),
        status: params.success === true ? 'completed' : 'failed',
      });
      if (params.success === true && ['spiceowl_library_open', 'spiceowl_ui_configure', 'spiceowl_direct_control', 'chipdock_workbench'].includes(params.tool)) {
        void syncUiPatches(Number(params.result?.revision) || 0);
      }
    } else if (ev.method === 'approval/required' && typeof params.approval_id === 'string') {
      approvals.set(params.approval_id, { ...params, status: 'pending' });
      status = { ...status, state: 'awaiting_approval' };
      workflowOverlay?.setAiActivity?.({ running: true, agentName: activeAgentName(), label: '等待人工批准操作…' });
      renderApprovals();
      renderHeaderAndComposer();
    } else if (ev.method === 'approval/resolved' && typeof params.approval_id === 'string') {
      const row = approvals.get(params.approval_id);
      if (row) row.status = 'resolved';
      renderApprovals();
      void refreshStatus();
    } else if (ev.method === 'bridge/connected') {
      status = { ...status, connected: true, state: 'connected' };
      void loadModelsAndAuth({ force: true });
      renderAll();
    } else if (ev.method === 'bridge/thread') {
      const nextTid = ev.thread_id || params.thread_id || status.thread_id;
      status = { ...status, thread_id: nextTid, state: isRunning() ? status.state : 'ready' };
      if (nextTid) {
        ensureThread(nextTid, { selectIfEmpty: true });
        if (!viewingThreadId) viewingThreadId = nextTid;
      }
      renderAll();
    } else if (ev.method === 'bridge/recovery_resolved') {
      recoverySnapshot = null;
      recoveryConfirmed = false;
      status = { ...status, recovery_required: false };
      void refreshStatus();
    } else if (ev.method === 'turn/completed' || ev.method === 'bridge/interrupted' || ev.method === 'bridge/disconnected') {
      const finishedAt = Date.now();
      if (ev.method === 'turn/completed') {
        const th = ensureThread(tid || status?.thread_id || viewingThreadId || 'default', { selectIfEmpty: false });
        if (th && th.items.length) {
          let targetMsg = activeTurnLastAssistantId
            ? th.items.find(m => m.id === activeTurnLastAssistantId && m.role === 'assistant')
            : null;
          if (!targetMsg) {
            for (let idx = th.items.length - 1; idx >= 0; idx--) {
              if (th.items[idx].role === 'assistant') {
                targetMsg = th.items[idx];
                break;
              }
            }
          }
          if (targetMsg) {
            const turnStart = activeTurnStartedAt || targetMsg.startedAt || finishedAt;
            targetMsg.status = params.turn?.status === 'failed' ? 'failed' : 'completed';
            targetMsg.startedAt = turnStart;
            targetMsg.completedAt = finishedAt;
            targetMsg.durationMs = Math.max(0, finishedAt - turnStart);
          }
        }
      }
      activeTurnStartedAt = 0;
      activeTurnLastAssistantId = '';
      workflowOverlay?.setAiActivity?.({ running: false, agentName: activeAgentName(), label: '' });
      if (ev.method === 'bridge/disconnected') {
        status = { ...status, connected: false, state: 'disconnected', turn_id: null };
      } else {
        const previousError = status.last_error;
        status = completedAgentState(status, params.turn);
        if (status.state === 'failed') setNote(agentFailureMessage(status.last_error || {}), true);
        else if (previousError) setNote('');
      }
      flushSaveThreads();
      cancelTranscriptRaf();
      renderTranscript();
      renderHeaderAndComposer();
      if (densityMode === 'expanded') renderAside();
      void refreshStatus();
    }
  }

  function closeStream() {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (stream) {
      try { stream.close(); } catch {}
      stream = null;
    }
  }

  function openStream() {
    closeStream();
    const c = client();
    if (destroyed || !c || typeof win.EventSource !== 'function') return;
    try {
      stream = new win.EventSource(c.sseUrl(`/api/codex/events?after=${cursor}`));
      stream.onopen = () => {
        reconnectDelayMs = 800;
      };
      stream.addEventListener('bridge', (ev) => {
        reconnectDelayMs = 800;
        try {
          handleEvent(JSON.parse(ev.data));
        } catch {}
      });
      stream.onerror = () => {
        closeStream();
        if (!destroyed && client()) {
          const delay = reconnectDelayMs;
          reconnectDelayMs = Math.min(10000, Math.round(reconnectDelayMs * 1.6));
          reconnectTimer = setTimeout(() => {
            if (!destroyed && client()) openStream();
          }, delay);
        }
      };
    } catch {}
  }

  async function loadModelsAndAuth({ force = false } = {}) {
    const c = client();
    if (!c || destroyed || modelsLoading || (!force && modelsLoaded)) return;
    modelsLoading = true;
    try {
      const [mRes, aRes] = await Promise.all([
        c.request('/api/codex/models', { timeout: 10000 }).catch(() => null),
        c.request('/api/codex/auth', { timeout: 10000 }).catch(() => null),
      ]);
      if (destroyed) return;
      if (mRes && Array.isArray(mRes.models)) {
        models = mRes.models;
        defaultModel = mRes.default_model || '';
        modelsLoaded = true;
      }
      if (aRes && aRes.account) {
        authAccount = aRes.account;
      }
      renderAll();
    } catch {} finally {
      modelsLoading = false;
    }
  }

  async function refreshStatus() {
    const c = client();
    if (!c || destroyed) return;
    try {
      const [st, bk, mcp] = await Promise.all([
        c.request('/api/codex/status', { timeout: 10000 }).catch(() => null),
        backends.length ? Promise.resolve(null) : c.request('/api/codex/backends', { timeout: 10000 }).catch(() => null),
        c.request('/api/mcp/status', { timeout: 10000 }).catch(() => null),
      ]);
      if (destroyed) return;
      if (bk && Array.isArray(bk.backends)) {
        backends = bk.backends;
        if (!selectedBackend) {
          selectedBackend = bk.active_backend || bk.recommended || backends.find(b => b.installed)?.id || backends[0]?.id || 'codex';
        }
      }
      if (st && typeof st === 'object') {
        status = { ...status, ...st };
        if (st.state === 'failed') setNote(agentFailureMessage(st.last_error || {}), true);
        // Seed SSE cursor from current bridge cursor on first load so historical events
        // from earlier server sessions don't replay and poison live uiPatchRevision/state.
        if (cursor === 0 && Number.isSafeInteger(st.cursor) && st.cursor > 0) {
          cursor = st.cursor;
        }
        if (st.active_backend || st.backend) {
          selectedBackend = st.active_backend || st.backend;
        }
        hydrateThreadsIfNeeded();
        if (st.thread_id) {
          ensureThread(st.thread_id, { selectIfEmpty: true });
          if (!viewingThreadId) viewingThreadId = st.thread_id;
          saveThreads();
        }
        if (Array.isArray(st.pending_approvals)) {
          approvals.clear();
          for (const a of st.pending_approvals) {
            if (a?.approval_id) approvals.set(a.approval_id, { ...a, status: 'pending' });
          }
          renderApprovals();
        }
        if (st.recovery_required) {
          void loadRecoverySnapshot();
        } else if (recoverySnapshot || recoveryConfirmed) {
          recoverySnapshot = null;
          recoveryConfirmed = false;
        }
      } else {
        hydrateThreadsIfNeeded();
      }
      if (mcp && typeof mcp === 'object') {
        mcpSetup = mcp;
        if (!st?.permission_mode && mcp.permission_mode) {
          status = { ...status, permission_mode: mcp.permission_mode };
        }
      }
      renderAll();
      if (!uiPatchSeeded) void seedUiPatchCursor();
      void syncArchivedThreadsList();
      const curTh = activeThread();
      if (curTh) void probeRemoteHistory(curTh);
      if (status?.connected && !modelsLoaded) {
        void loadModelsAndAuth();
      }
    } catch (err) {
      setNote(err?.message || '读取本机 Agent 状态失败', true);
    }
  }

  async function ensureAgentReady(targetThread = null) {
    const c = client();
    if (!c) throw Error('请先连接本机 SpiceOwl Connector。');
    const chosen = activeBackendId();
    if (!status?.connected || (chosen && status.active_backend && status.active_backend !== chosen)) {
      const payload = {};
      if (chosen) payload.backend = chosen;
      if (selectedModel) payload.model = selectedModel;
      await c.request('/api/codex/connect', { method: 'POST', body: payload, timeout: 30000 });
      modelsLoaded = false;
      await refreshStatus();
    }

    // Resume the user-selected historical conversation if it differs from the server's active thread
    if (targetThread && targetThread.id && status?.thread_id !== targetThread.id) {
      const switched = await trySelectBackendThread(targetThread.id);
      if (switched) {
        if (!stream) openStream();
        return status.thread_id;
      }
      throw Error('原会话未恢复，消息未发送。请重试或手动新建会话。');
    }

    if (!status?.thread_id) {
      const created = await c.request('/api/codex/thread', { method: 'POST', body: {}, timeout: 20000 });
      const tid = created?.thread_id || created?.thread?.id || null;
      if (tid) {
        status = { ...status, thread_id: tid, connected: true };
        ensureThread(tid, { selectIfEmpty: false });
        viewingThreadId = tid;
        saveThreads();
      } else {
        await refreshStatus();
      }
    }
    if (!stream) openStream();
    return status.thread_id;
  }

  async function connectAgent() {
    if (busy || destroyed) return;
    busy = true;
    setNote('正在启动本机 Agent…');
    renderAll();
    try {
      const c = client();
      if (!c) throw Error('未连接本机 SpiceOwl Connector。');
      const payload = {};
      if (activeBackendId()) payload.backend = activeBackendId();
      if (selectedModel) payload.model = selectedModel;
      await c.request('/api/codex/connect', { method: 'POST', body: payload, timeout: 30000 });
      modelsLoaded = false;
      await refreshStatus();
      await loadModelsAndAuth({ force: true });
      openStream();
      setNote('');
      notify(`已连接 ${activeAgentName()}。`);
    } catch (err) {
      const msg = String(err?.message || '启动 Agent 失败');
      if (/outcome is unknown|reconcile it|codex_recovery_required|未确认/i.test(msg)) {
        status = { ...status, recovery_required: true, state: 'unknown' };
        setNote('');
        void loadRecoverySnapshot({ force: true });
      } else {
        setNote(msg, true);
      }
    } finally {
      busy = false;
      renderAll();
    }
  }

  async function switchBackend(nextId) {
    if (!nextId || nextId === selectedBackend || busy || isRunning()) return;
    saveThreads();
    selectedBackend = nextId;
    selectedModel = '';
    selectedEffort = '';
    models = [];
    defaultModel = '';
    authAccount = null;
    modelsLoaded = false;
    threads = [];
    viewingThreadId = '';
    hydratedKey = '';
    threadPager.clear();
    archivedThreadsSynced = false;
    hydrateThreadsIfNeeded();
    if (connectMode === 'mcp' || !status?.connected) {
      renderAll();
      return;
    }
    await connectAgent();
  }

  async function startNewConversation() {
    if (busy || isRunning() || destroyed) return;
    busy = true;
    setNote('');
    renderAll();
    try {
      const c = client();
      if (!c) throw Error('请先连接本机 SpiceOwl Connector。');
      if (!status?.connected) {
        const payload = activeBackendId() ? { backend: activeBackendId() } : {};
        await c.request('/api/codex/connect', { method: 'POST', body: payload, timeout: 30000 });
      }
      const res = await c.request('/api/codex/thread', { method: 'POST', body: {}, timeout: 20000 });
      const tid = res?.thread_id || res?.thread?.id || '';
      if (tid) {
        status = { ...status, connected: true, thread_id: tid, state: 'ready' };
        ensureThread(tid, { selectIfEmpty: false });
        viewingThreadId = tid;
        saveThreads();
      }
      await refreshStatus();
      openStream();
      notify('已开启新对话。');
    } catch (err) {
      setNote(err?.message || '新建对话失败', true);
    } finally {
      busy = false;
      renderAll();
    }
  }

  async function requestPermissionChange(mode) {
    if (busy || isRunning() || mode === currentPermissionMode()) return;
    if (mode === 'full_access') {
      fullAccessConfirm = true;
      renderSettingsDrawer();
      renderMcpView();
      return;
    }
    fullAccessConfirm = false;
    await applyPermissionMode(mode, false);
  }

  async function applyPermissionMode(mode, confirmedFull) {
    const c = client();
    if (!c || busy) return;
    busy = true;
    fullAccessConfirm = false;
    renderAll();
    try {
      const body = confirmedFull ? { permission_mode: mode, confirmed_full_access: true } : { permission_mode: mode };
      const res = await c.request('/api/codex/permission', { method: 'POST', body, timeout: 20000 });
      const nextMode = res?.permission_mode || mode;
      status = { ...status, permission_mode: nextMode };
      if (mcpSetup && typeof mcpSetup === 'object' && !mcpSetup.mcp_access_mode) {
        mcpSetup = { ...mcpSetup, permission_mode: nextMode, writes_allowed: nextMode === 'supervised' || nextMode === 'full_access' };
      }
      await refreshStatus();
      notify(`AI 权限已切换为「${PERMISSION_META[nextMode]?.label || nextMode}」。`);
    } catch (err) {
      setNote(err?.message || '切换权限模式失败', true);
    } finally {
      busy = false;
      renderAll();
    }
  }

  async function applyMcpAccessMode(mode) {
    const c = client();
    if (!c || busy) return;
    if (mode !== 'read_only' && mode !== 'read_write') return;
    busy = true;
    fullAccessConfirm = false;
    setNote('');
    renderAll();
    try {
      let res = null;
      try {
        res = await c.request('/api/mcp/access', { method: 'POST', body: { mcp_access_mode: mode }, timeout: 20000 });
      } catch (err) {
        const statusCode = Number(err?.status || 0);
        if (statusCode === 404 || statusCode === 405) {
          const fallbackPerm = mode === 'read_write' ? 'supervised' : 'safe';
          await c.request('/api/codex/permission', { method: 'POST', body: { permission_mode: fallbackPerm }, timeout: 20000 });
          status = { ...status, permission_mode: fallbackPerm };
        } else {
          throw err;
        }
      }
      if (res?.setup && typeof res.setup === 'object') {
        mcpSetup = res.setup;
      } else {
        mcpSetup = { ...(mcpSetup || {}), mcp_access_mode: mode, writes_allowed: mode === 'read_write' };
        await refreshStatus();
      }
      notify(`MCP 权限已切换为「${MCP_ACCESS_META[mode]?.label || mode}」。`);
    } catch (err) {
      setNote(err?.message || '切换 MCP 权限失败', true);
    } finally {
      busy = false;
      renderAll();
    }
  }

  async function connectExternalMcp() {
    const c = client();
    if (!c || busy) return;
    busy = true;
    setNote('');
    renderAll();
    try {
      const backend = activeBackendId();
      const res = await c.request('/api/mcp/install', { method: 'POST', body: { backend }, timeout: 20000 });
      if (res?.setup && typeof res.setup === 'object') mcpSetup = res.setup;
      else await refreshStatus();
      setNote('');
      notify(`已将本地 MCP 端点接入 ${activeAgentName()}。`);
    } catch (err) {
      setNote(err?.message || 'MCP 端点连接失败。', true);
    } finally {
      busy = false;
      renderAll();
    }
  }

  async function disconnectExternalMcp() {
    const c = client();
    if (!c || busy) return;
    busy = true;
    setNote('');
    renderAll();
    try {
      const backend = activeBackendId();
      const res = await c.request('/api/mcp/uninstall', { method: 'POST', body: { backend }, timeout: 20000 });
      if (res?.setup && typeof res.setup === 'object') mcpSetup = res.setup;
      else await refreshStatus();
      setNote('');
      notify(`已移除 ${activeAgentName()} 的本地 MCP 端点接入。`);
    } catch (err) {
      setNote(err?.message || '移除 MCP 接入失败。', true);
    } finally {
      busy = false;
      renderAll();
    }
  }

  async function launchExternalMcpApp() {
    const c = client();
    if (!c || busy) return;
    busy = true;
    renderAll();
    try {
      const backend = activeBackendId();
      await c.request('/api/mcp/launch', { method: 'POST', body: { backend }, timeout: 15000 });
      notify(`已唤起 ${activeAgentName()} 客户端。`);
    } catch (err) {
      setNote(err?.message || '唤起外部客户端失败。', true);
    } finally {
      busy = false;
      renderAll();
    }
  }

  function setConnectMode(next) {
    const target = next === 'mcp' ? 'mcp' : 'acp';
    if (connectMode === target) return;
    connectMode = target;
    threadsOpen = false;
    setNote('');
    renderAll();
    if (target === 'mcp' && !mcpSetup) void refreshStatus();
  }

  // --- Event wiring ---
  threadsBtn.onclick = () => {
    threadsOpen = !threadsOpen;
    if (threadsOpen) { settingsOpen = false; historyOpen = false; }
    renderAll();
  };

  historyBtn.onclick = () => {
    if (hasFloatingOverlay) {
      workflowOverlay.toggle();
      renderHistoryDrawer();
      return;
    }
    historyOpen = !historyOpen;
    if (historyOpen) { settingsOpen = false; threadsOpen = false; }
    renderAll();
  };

  newChatBtn.onclick = () => {
    threadsOpen = false;
    historyOpen = false;
    void startNewConversation();
  };

  settingsBtn.onclick = () => {
    settingsOpen = !settingsOpen;
    if (settingsOpen) {
      threadsOpen = false;
      historyOpen = false;
      if (status?.connected && !modelsLoaded) void loadModelsAndAuth();
    }
    fullAccessConfirm = false;
    renderAll();
  };

  metaChipBtn.onclick = () => {
    settingsOpen = !settingsOpen;
    if (settingsOpen) {
      threadsOpen = false;
      historyOpen = false;
      if (status?.connected && !modelsLoaded) void loadModelsAndAuth();
    }
    renderAll();
  };

  headModelSelect.onchange = () => {
    selectedModel = headModelSelect.value;
    renderAll();
  };

  headEffortSelect.onchange = () => {
    selectedEffort = headEffortSelect.value;
    renderAll();
  };

  acpModeBtn.onclick = () => setConnectMode('acp');
  mcpModeBtn.onclick = () => setConnectMode('mcp');

  stopBtn.onclick = async () => {
    const c = client();
    if (!c || stopBtn.disabled) return;
    stopBtn.disabled = true;
    try {
      await c.request('/api/codex/interrupt', { method: 'POST', body: {}, timeout: 15000 });
      status = { ...status, state: 'ready', turn_id: null };
      renderHeaderAndComposer();
      await refreshStatus();
      notify?.('已停止当前 AI 回复。');
    } catch (err) {
      stopBtn.disabled = false;
      setNote(err?.message || '停止请求失败', true);
    }
  };

  form.onsubmit = async (event) => {
    event.preventDefault();
    const raw = input.value.trim();
    if (!raw || busy || isRunning()) return;
    busy = true;
    setNote('');
    renderHeaderAndComposer();
    try {
      const target = activeThread();
      const threadId = await ensureAgentReady(target);
      if (!threadId) throw Error('未能创建本机 Agent 会话，请检查所选 CLI 是否已安装并登录。');
      viewingThreadId = threadId;
      const active = getActiveCircuit?.();
      const wbCtx = typeof getWorkbenchContext === 'function' ? getWorkbenchContext() : null;
      const ctxPrefix = buildChipDockContextPrefix(active, wbCtx);
      const requestKey = makeRequestKey();
      input.value = '';
      activeTurnStartedAt = Date.now();
      activeTurnLastAssistantId = '';
      workflowOverlay?.setAiActivity?.({ running: true, agentName: activeAgentName(), label: '正在发送请求…' });
      upsertItem(threadId, 'user:' + requestKey, 'user', { text: raw }, { forceFollowBottom: true });
      flushSaveThreads();
      const body = {
        thread_id: threadId,
        text: composeAgentMessage(raw, ctxPrefix),
        request_key: requestKey,
      };
      if (selectedModel) body.model = selectedModel;
      const normEff = normalizeEffortValue(selectedEffort);
      if (normEff) body.reasoning_effort = normEff;
      const c = client();
      if (!c || destroyed) throw Error('SpiceOwl Connector 已断开，请重新连接后再发送。');
      await c.request('/api/codex/message', {
        method: 'POST',
        body,
        timeout: 30000,
      });
      status = { ...status, state: 'running' };
      renderHeaderAndComposer();
      if (!stream) openStream();
    } catch (err) {
      input.value = raw;
      const msg = String(err?.message || '发送失败');
      if (/outcome is unknown|reconcile it|codex_recovery_required|未确认/i.test(msg)) {
        status = { ...status, recovery_required: true, state: 'unknown' };
        setNote('');
        void loadRecoverySnapshot({ force: true });
      } else {
        setNote(msg, true);
      }
    } finally {
      busy = false;
      renderAll();
    }
  };

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  const densityTarget = container.closest?.('.studio-panel-ai') || container;
  const densityObserver = observePanelDensity(densityTarget, {
    target: root,
    thresholds: 'ai',
    onChange(next) {
      if (densityMode !== next) {
        densityMode = next;
        if (next === 'expanded') threadsOpen = false;
        renderAll();
      }
    },
  });
  densityMode = densityObserver.getMode();

  const offOverlay = hasFloatingOverlay ? workflowOverlay.subscribe?.(() => renderHistoryDrawer()) : null;

  const offLive = liveSync?.subscribe?.(snap => {
    liveState = snap || null;
    liveSteps = Array.isArray(snap?.steps) ? snap.steps : [];
    renderHistoryDrawer();
    if (densityMode === 'expanded') renderAside();
  });

  hydrateThreadsIfNeeded();
  renderAll();
  void refreshStatus().then(() => {
    if (!destroyed && client()) openStream();
  });

  const offOnboardingPrefs = subscribeOnboardingPrefs((prefs) => {
    if (destroyed || !prefs?.agentMode) return;
    if (prefs.agentMode === 'acp' || prefs.agentMode === 'mcp') {
      setConnectMode(prefs.agentMode);
    }
  });

  return {
    queueDraft(request) {
      const prompt = buildAssistanceDraft(request);
      if (prompt) {
        if (connectMode !== 'acp') setConnectMode('acp');
        input.value = input.value.trim() ? `${input.value.trim()}\n\n${prompt}` : prompt;
        input.focus();
      }
    },
    focus() {
      input.focus();
    },
    refresh: refreshStatus,
    setConnectMode,
    getConnectMode: () => connectMode,
    setDensityForTest(width, height) {
      return densityObserver.setSizeForTest(width, height);
    },
    getDensity: () => densityMode,
    isFollowingBottom: () => followBottom,
    getSelection: () => ({
      backend: activeBackendId(),
      model: selectedModel,
      reasoningEffort: selectedEffort,
      threadId: activeThread()?.id || '',
      threadsCount: threads.length,
    }),
    destroy() {
      destroyed = true;
      cancelTranscriptRaf();
      cancelScrollSnapRaf();
      flushSaveThreads();
      closeReportViewer();
      if (mcpPatchTimer) {
        clearInterval(mcpPatchTimer);
        mcpPatchTimer = null;
      }
      offOverlay?.();
      offLive?.();
      offOnboardingPrefs?.();
      densityObserver.destroy();
      closeStream();
      root.remove();
    },
  };
}
