import { mountSpiceOwlAiPanel } from './spiceowl-ai.js';
import { SPICEOWL_GUIDE_URL, SPICEOWL_ZIP_URL } from './spiceowl-connector.js';
import { observePanelDensity } from '../../../modules/workspace/panel-density.js';

/**
 * Direct AI panel slot controller backed solely by the local SpiceOwl Connector.
 * Shows a clean connect CTA while offline and mounts SpiceOwl AI (Codex / ACP / MCP)
 * immediately once connected, preserving any pending assistance drafts across pairing.
 */
export function mountAiSlot(host) {
  const slot = host.slots.ai;
  const root = slot.element;
  const doc = root.ownerDocument;
  root.replaceChildren();
  root.classList.add('cg-ai-slot-root');

  const density = observePanelDensity(root, { target: root, thresholds: 'ai' });
  const offlineBox = doc.createElement('section');
  offlineBox.className = 'cg-ai-offline';
  offlineBox.setAttribute('aria-label', '连接本机 AI 助手');
  offlineBox.style.cssText = 'padding:18px 16px;display:flex;flex-direction:column;gap:12px;font-size:13px;line-height:1.5;color:#1f2937;';

  const title = doc.createElement('strong');
  title.style.fontSize = '14px';
  title.textContent = '连接本机 SpiceOwl Connector 以启用 AI 助手';
  const desc = doc.createElement('p');
  desc.style.cssText = 'margin:0;color:#4b5563;';
  desc.textContent = '复用同一个本机 SpiceOwl Connector（127.0.0.1:8765），即可在 ChipDock 内直接调用 Codex / Claude / Gemini / OpenCode 与 MCP 工具协同编辑原理图、运行仿真并回放波形。';

  const actions = doc.createElement('div');
  actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;';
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
  pendingNote.style.cssText = 'margin:0;font-size:12px;color:#0f766e;';
  pendingNote.hidden = true;
  offlineBox.append(title, desc, actions, pendingNote);

  const aiHost = doc.createElement('div');
  aiHost.className = 'cg-so-ai-host';
  aiHost.style.cssText = 'flex:1;min-height:0;display:flex;flex-direction:column;';
  aiHost.hidden = true;
  root.append(offlineBox, aiHost);

  let aiPanel = null;
  let destroyed = false;
  const pendingDrafts = [];

  function formatDraft(request) {
    if (typeof request === 'string') return { text: request };
    if (request && typeof request === 'object') {
      if (typeof request.text === 'string' && request.text.trim()) return request;
      const prompt = String(request.prompt || '').trim();
      const ctx = request.context ? `\n\n\`\`\`json\n${JSON.stringify(request.context, null, 2)}\n\`\`\`` : '';
      return { text: prompt + ctx };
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
    connectBtn.disabled = Boolean(state.connecting);
    connectBtn.textContent = state.connecting ? '正在授权连接…' : '一键授权连接本机';

    if (connected) {
      if (!aiPanel) {
        aiPanel = mountSpiceOwlAiPanel(aiHost, {
          connector: host.spiceowlConnector,
          getActiveCircuit: () => host.getSpiceOwlCircuit?.() || null,
          getWorkbenchContext: () => host.getWorkbenchContext?.() || null,
          notify: host.notify,
          onDisconnectConnector: () => host.spiceowlConnector.disconnect(),
          onCoDesignEvent: ev => host.onLiveCoDesignEvent?.(ev),
          liveSync: host.liveSync || null,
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
      if (!draft?.text) return { status: 'ignored' };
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
      offConn?.();
      offCmd?.();
      aiPanel?.destroy();
      aiPanel = null;
      density.destroy();
      root.replaceChildren();
    },
  };
}
