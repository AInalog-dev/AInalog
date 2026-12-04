import { mountSpiceOwlAiPanel } from './spiceowl-ai.js';
import { SPICEOWL_GUIDE_URL, SPICEOWL_ZIP_URL } from './spiceowl-connector.js';
import { makeUiIcon } from './ai/helpers.js';
import { renderCoDesignHistoryContent } from './ai/history.js';

function ensureRemoteStyle(doc) {
  if (!doc?.head) return;
  if (doc.head.querySelector?.('link[data-chipdock-style="remote-ai"]')) return;
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./style.css', import.meta.url).href;
  link.dataset.chipdockStyle = 'remote-ai';
  doc.head.append(link);
}

/**
 * Direct AI panel slot controller backed solely by the local SpiceOwl Connector.
 * Shows a clean connect card while offline and mounts SpiceOwl AI (Codex / ACP / MCP)
 * once connected, preserving pending drafts across pairing and keeping a stable layout.
 */
export function mountAiSlot(host) {
  const slot = host.slots.ai;
  const root = slot.element;
  const doc = root.ownerDocument;
  ensureRemoteStyle(doc);
  root.replaceChildren();
  root.classList.add('cg-ai-slot-root');

  const offlineBox = doc.createElement('section');
  offlineBox.className = 'cg-ai-offline';
  offlineBox.setAttribute('aria-label', '连接本机 AI 助手');

  const offlineHead = doc.createElement('div');
  offlineHead.className = 'cg-ai-offline-head';
  const title = doc.createElement('strong');
  title.className = 'cg-ai-offline-title';
  title.textContent = '连接本机 SpiceOwl Connector 以启用 AI 助手';

  const offlineHistoryBtn = doc.createElement('button');
  offlineHistoryBtn.type = 'button';
  offlineHistoryBtn.className = 'cg-so-ai-icon-btn cg-so-ai-history-btn';
  offlineHistoryBtn.dataset.action = 'toggle-history';
  offlineHistoryBtn.title = 'AI 协同历史（点击回放每步修改与波形）';
  offlineHistoryBtn.setAttribute('aria-label', 'AI 协同历史');
  offlineHistoryBtn.setAttribute('aria-expanded', 'false');
  const offlineHistoryBadge = doc.createElement('span');
  offlineHistoryBadge.className = 'cg-so-ai-history-badge';
  offlineHistoryBadge.hidden = true;
  offlineHistoryBtn.append(makeUiIcon(doc, 'history', 14), offlineHistoryBadge);
  offlineHead.append(title, offlineHistoryBtn);

  const offlineHistoryDrawer = doc.createElement('div');
  offlineHistoryDrawer.className = 'cg-so-ai-drawer cg-so-ai-history-drawer cg-ai-offline-history';
  offlineHistoryDrawer.setAttribute('aria-label', 'AI 协同历史');
  offlineHistoryDrawer.hidden = true;

  const desc = doc.createElement('p');
  desc.className = 'cg-ai-offline-desc';
  desc.textContent = '复用同一个本机 SpiceOwl Connector（127.0.0.1:8765），即可在 AInalog 内直接调用 Codex / Claude / Gemini / OpenCode 与 MCP 工具协同编辑原理图、运行仿真并回放波形。';

  const actions = doc.createElement('div');
  actions.className = 'cg-ai-offline-actions';
  const connectBtn = doc.createElement('button');
  connectBtn.type = 'button';
  connectBtn.className = 'cg-welcome-primary';
  connectBtn.textContent = '一键授权连接本机';
  connectBtn.onclick = () => { void host.onConnectSpiceOwl?.(); };

  const installLink = doc.createElement('a');
  installLink.className = 'cg-welcome-btn';
  installLink.href = SPICEOWL_ZIP_URL;
  installLink.target = '_blank';
  installLink.rel = 'noopener noreferrer';
  installLink.textContent = '下载 Connector (.zip) ↗';

  const guideLink = doc.createElement('a');
  guideLink.className = 'cg-welcome-btn';
  guideLink.href = SPICEOWL_GUIDE_URL;
  guideLink.target = '_blank';
  guideLink.rel = 'noopener noreferrer';
  guideLink.textContent = '安装说明 ↗';

  actions.append(connectBtn, installLink, guideLink);
  const pendingNote = doc.createElement('p');
  pendingNote.className = 'cg-ai-offline-pending';
  pendingNote.hidden = true;
  offlineBox.append(offlineHead, offlineHistoryDrawer, desc, actions, pendingNote);

  let offlineHistoryOpen = false;
  let liveState = null;
  const hasFloatingOverlay = Boolean(host.workflowOverlay && typeof host.workflowOverlay.toggle === 'function');
  function renderOfflineHistory() {
    const steps = Array.isArray(liveState?.steps) ? liveState.steps : [];
    const hasConflict = Boolean(liveState?.pendingConflict);
    const isExpanded = hasFloatingOverlay ? Boolean(host.workflowOverlay.isOpen?.()) : offlineHistoryOpen;
    offlineHistoryBtn.hidden = !host.liveSync;
    offlineHistoryBadge.hidden = steps.length === 0 && !hasConflict;
    offlineHistoryBadge.textContent = hasConflict ? '!' : (steps.length > 99 ? '99+' : String(steps.length));
    offlineHistoryBtn.classList.toggle('has-conflict', hasConflict);
    offlineHistoryBtn.classList.toggle('is-active', isExpanded);
    offlineHistoryBtn.setAttribute('aria-expanded', String(isExpanded));
    offlineHistoryDrawer.hidden = hasFloatingOverlay || !offlineHistoryOpen;
    if (hasFloatingOverlay || !offlineHistoryOpen) return;
    renderCoDesignHistoryContent(offlineHistoryDrawer, {
      doc,
      state: liveState || { steps: [], activeStepSeq: null, pendingConflict: null },
      liveSync: host.liveSync || null,
      notify: host.notify,
      onClose: () => { offlineHistoryOpen = false; renderOfflineHistory(); },
    });
  }
  offlineHistoryBtn.onclick = () => {
    if (hasFloatingOverlay) {
      host.workflowOverlay.toggle();
      renderOfflineHistory();
      return;
    }
    offlineHistoryOpen = !offlineHistoryOpen;
    renderOfflineHistory();
  };
  const offOverlay = hasFloatingOverlay ? host.workflowOverlay.subscribe?.(() => renderOfflineHistory()) : null;
  const offLive = host.liveSync?.subscribe?.((snap) => {
    liveState = snap || null;
    renderOfflineHistory();
  });
  renderOfflineHistory();

  const aiHost = doc.createElement('div');
  aiHost.className = 'cg-so-ai-host';
  aiHost.hidden = true;
  root.append(offlineBox, aiHost);

  let aiPanel = null;
  let mountedBaseUrl = '';
  let destroyed = false;
  const pendingDrafts = [];

  function formatDraft(request) {
    if (typeof request === 'string') {
      const text = request.trim();
      return text ? { prompt: text, text } : null;
    }
    if (request && typeof request === 'object') {
      const rawPrompt = typeof request.prompt === 'string' && request.prompt.trim()
        ? request.prompt.trim()
        : (typeof request.text === 'string' ? request.text.trim() : '');
      if (!rawPrompt) return null;
      const ctx = request.context ? `\n\n\`\`\`json\n${JSON.stringify(request.context, null, 2)}\n\`\`\`` : '';
      const full = rawPrompt + ctx;
      return { ...request, prompt: full, text: full };
    }
    return null;
  }

  function syncPendingNote() {
    if (!pendingDrafts.length) {
      pendingNote.hidden = true;
      pendingNote.textContent = '';
    } else {
      pendingNote.hidden = false;
      pendingNote.textContent = `已有 ${pendingDrafts.length} 条待发送的协作草稿，连接本机后将自动填充到对话输入框。`;
    }
  }

  function syncConnection() {
    if (destroyed) return;
    const state = host.spiceowlConnector?.getState?.() || {};
    const connected = Boolean(state.connected);
    const baseUrl = String(state.baseUrl || '');
    connectBtn.disabled = Boolean(state.connecting);
    connectBtn.textContent = state.connecting ? '正在授权连接…' : '一键授权连接本机';

    if (connected) {
      if (aiPanel && mountedBaseUrl && baseUrl && mountedBaseUrl !== baseUrl) {
        aiPanel.destroy();
        aiPanel = null;
        mountedBaseUrl = '';
      }
      if (!aiPanel) {
        mountedBaseUrl = baseUrl;
        aiPanel = mountSpiceOwlAiPanel(aiHost, {
          connector: host.spiceowlConnector,
          getActiveCircuit: () => host.getSpiceOwlCircuit?.() || null,
          getWorkbenchContext: () => host.getWorkbenchContext?.() || null,
          notify: host.notify,
          onDisconnectConnector: () => host.spiceowlConnector.disconnect(),
          onCoDesignEvent: ev => host.onLiveCoDesignEvent?.(ev),
          liveSync: host.liveSync || null,
          workflowOverlay: host.workflowOverlay || null,
        });
        while (pendingDrafts.length) {
          aiPanel.queueDraft(pendingDrafts.shift());
        }
        syncPendingNote();
      }
      offlineBox.hidden = true;
      aiHost.hidden = false;
    } else {
      if (aiPanel) {
        aiPanel.destroy();
        aiPanel = null;
        mountedBaseUrl = '';
      }
      aiHost.hidden = true;
      offlineBox.hidden = false;
    }
  }

  const offConn = host.spiceowlConnector?.subscribe?.(() => syncConnection());
  const offCmd = host.registerCommand?.({
    id: 'ai.connect',
    menu: 'window',
    label: 'AI 面板 / 连接本机',
    run: () => {
      slot.setVisible(true);
      if (!host.spiceowlConnector?.getState?.().connected) void host.onConnectSpiceOwl?.();
    },
  });
  syncConnection();

  return {
    queueDraft(request) {
      const draft = formatDraft(request);
      if (!draft?.prompt) return { status: 'ignored' };
      if (aiPanel) {
        aiPanel.queueDraft(draft);
        return { status: 'prepared', message: '已加入 AI 对话草稿，请检查后发送。' };
      }
      if (pendingDrafts.length < 8) pendingDrafts.push(draft);
      syncPendingNote();
      return { status: 'queued', message: '草稿已保留；连接本机 SpiceOwl Connector 后将自动填入。' };
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      offOverlay?.();
      offLive?.();
      offConn?.();
      offCmd?.();
      aiPanel?.destroy();
      aiPanel = null;
      mountedBaseUrl = '';
      root.classList.remove('cg-ai-slot-root');
      root.replaceChildren();
    },
  };
}
