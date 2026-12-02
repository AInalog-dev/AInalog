/**
 * Direct SpiceOwl Connector AI / ACP Agent panel for ChipDock Web.
 *
 * - Talks directly to the paired SpiceOwl Connector (127.0.0.1:8765):
 *   /api/codex/backends, /status, /connect, /thread, /message, /approval,
 *   /interrupt, /permission, /events (SSE), /ui-patches, and /api/mcp/*.
 * - Adaptive container density via observePanelDensity (thresholds: 'ai'):
 *   - compact (docked small or shrunk floating window): clean single-column chat.
 *   - expanded (popped out / enlarged >= 620x420): 2-column AI Co-Design Workstation
 *     with Agent/MCP/Context/Live-Steps inspector on the right; auto-degrades on shrink.
 * - Real-time Co-Design Event Bridge: translates live SSE file edits, tool calls,
 *   and ui/workspace_patch records into ChipDock liveSync events so the Schematic,
 *   Simulation, and Waveform windows update step-by-step alongside the AI.
 */

import { observePanelDensity } from '../../../modules/workspace/panel-density.js';

const AGENT_LABELS = {
  codex: 'Codex',
  claude: 'Claude Code',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  cursor: 'Cursor Agent',
  deepseek: 'DeepSeek',
  kimi: 'Kimi CLI',
  custom: '自定义 ACP',
};

function shortBackendName(row) {
  if (!row) return 'Agent';
  return row.label || AGENT_LABELS[row.id] || row.id || 'Agent';
}

function makeRequestKey() {
  try {
    return 'cd-' + globalThis.crypto.randomUUID();
  } catch {
    return 'cd-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
}

export function mapSpiceOwlEventToCoDesign(ev) {
  if (!ev || typeof ev.method !== 'string') return null;
  const params = ev.params && typeof ev.params === 'object' ? ev.params : {};
  if (ev.method === 'item/completed') {
    const item = params.item || {};
    if (item.type === 'fileChange') {
      const rawChanges = Array.isArray(item.changes) ? item.changes : [];
      const changes = rawChanges.slice(0, 6).map(ch => ({
        action: ch?.kind === 'add' || ch?.kind === 'create' ? 'added' : ch?.kind === 'delete' ? 'removed' : 'modified',
        target: String(ch?.path || ch?.file || 'netlist').split('/').pop(),
      }));
      return {
        actor: 'ai',
        kind: 'schematic_edit',
        title: changes.length ? `AI 更新了 ${changes.map(c => c.target).slice(0, 2).join(', ')}` : 'AI 修改了电路源码',
        changes,
      };
    }
  }
  if (ev.method === 'tool/result' && params.success === true) {
    const tool = String(params.tool || '');
    const res = params.result && typeof params.result === 'object' ? params.result : {};
    if (tool === 'spiceowl_library_open' || tool.includes('circuitgit')) {
      return {
        actor: 'ai',
        kind: 'schematic_edit',
        title: `AI 同步了电路视图 (${tool})`,
        changes: [{ action: 'modified', target: res.cell_name || res.file_name || 'circuit' }],
        meta: { reload_circuitgit_entry: true },
      };
    }
    if (tool === 'spiceowl_ui_configure' || tool.includes('watch') || tool.includes('prepare')) {
      return {
        actor: 'ai',
        kind: 'sim_config_edit',
        title: `AI 更新了仿真配置 (${tool})`,
        sim: { backend: 'spiceowl', tool },
      };
    }
    if (tool.includes('submit') || tool === 'spiceowl_direct_control') {
      const runId = res.run_id || res.run?.run_id || null;
      const runStatus = String(res.status || res.run?.status || '').toLowerCase();
      if (runId && (runStatus === 'collected' || runStatus === 'completed')) {
        return {
          actor: 'ai',
          kind: 'sim_run_done',
          title: `AI 仿真完成并收集结果 (${runId})`,
          sim: { backend: 'spiceowl', run_id: runId, status: runStatus },
          waveforms: { run_id: runId, run: res.run || null },
        };
      }
      return {
        actor: 'ai',
        kind: 'sim_run_start',
        title: runId ? `AI 推进了仿真任务 (${runId})` : `AI 调用了仿真工具 (${tool})`,
        sim: { backend: 'spiceowl', run_id: runId, status: runStatus || 'running' },
      };
    }
  }
  return null;
}

export function mapSpiceOwlUiPatchToCoDesign(patch) {
  if (!patch || typeof patch !== 'object') return null;
  const kind = String(patch.kind || patch.type || '');
  const data = patch.payload && typeof patch.payload === 'object' ? patch.payload : patch;
  if (kind === 'direct_run_updated') {
    const runId = data.run_id || '';
    const status = String(data.status || '').toLowerCase();
    const done = status === 'collected' || status === 'completed' || Boolean(data.ai_report_ready || data.has_waveforms);
    return {
      actor: 'ai',
      kind: done ? 'sim_run_done' : 'sim_run_start',
      title: done
        ? `SpiceOwl 仿真结果已就绪${runId ? ` (${runId})` : ''}`
        : `SpiceOwl 仿真状态更新${runId ? ` (${runId})` : ''}`,
      sim: { backend: 'spiceowl', run_id: runId, status: status || 'updated' },
      ...(done && runId ? { waveforms: { run_id: runId, run: data.run || null } } : {}),
    };
  }
  if (kind.includes('library') || kind.includes('circuit')) {
    return {
      actor: 'ai',
      kind: 'schematic_edit',
      title: 'AI 更新了工作区电路入口',
      changes: [{ action: 'modified', target: data.cell_name || data.file_name || 'schematic' }],
      meta: { reload_circuitgit_entry: true },
    };
  }
  if (kind.includes('config') || kind.includes('watch')) {
    return {
      actor: 'ai',
      kind: 'sim_config_edit',
      title: 'AI 更新了 SpiceOwl 仿真/值守配置',
      sim: { backend: 'spiceowl', kind },
    };
  }
  return null;
}

export function mountSpiceOwlAiPanel(container, {
  connector,
  getActiveCircuit = () => null,
  notify = () => {},
  onDisconnectConnector = null,
  onCoDesignEvent = null,
  liveSync = null,
} = {}) {
  const doc = container.ownerDocument;
  const win = doc.defaultView || globalThis.window;

  const root = doc.createElement('section');
  root.className = 'cg-so-ai';
  root.dataset.density = 'compact';
  root.setAttribute('aria-label', 'ChipDock AI（复用 SpiceOwl Connector）');

  const head = doc.createElement('header');
  head.className = 'cg-so-ai-head';

  const backendSelect = doc.createElement('select');
  backendSelect.className = 'cg-so-ai-backend';
  backendSelect.setAttribute('aria-label', '选择本机 AI 后端');

  const statusPill = doc.createElement('span');
  statusPill.className = 'cg-so-ai-pill';
  statusPill.textContent = '就绪';

  const connectBtn = doc.createElement('button');
  connectBtn.type = 'button';
  connectBtn.className = 'cg-so-ai-btn';
  connectBtn.textContent = '启动 Agent';

  const mcpBtn = doc.createElement('button');
  mcpBtn.type = 'button';
  mcpBtn.className = 'cg-so-ai-btn';
  mcpBtn.textContent = 'MCP';
  mcpBtn.title = '查看或安装 SpiceOwl 持久化 MCP 服务';

  const disconnectBtn = doc.createElement('button');
  disconnectBtn.type = 'button';
  disconnectBtn.className = 'cg-so-ai-btn cg-so-ai-btn-ghost';
  disconnectBtn.textContent = '断开';
  disconnectBtn.title = '断开本机 SpiceOwl Connector';

  head.append(backendSelect, statusPill, connectBtn, mcpBtn, disconnectBtn);

  const note = doc.createElement('p');
  note.className = 'cg-so-ai-note';
  note.hidden = true;

  const approvalsBox = doc.createElement('div');
  approvalsBox.className = 'cg-so-ai-approvals';
  approvalsBox.hidden = true;

  const bodyWrap = doc.createElement('div');
  bodyWrap.className = 'cg-so-ai-main';

  const chatCol = doc.createElement('div');
  chatCol.className = 'cg-so-ai-chat-col';

  const transcript = doc.createElement('div');
  transcript.className = 'cg-so-ai-transcript';

  const form = doc.createElement('form');
  form.className = 'cg-so-ai-form';

  const input = doc.createElement('textarea');
  input.rows = 2;
  input.placeholder = '向本机 AI 提问或协作调试当前电路（Enter 发送，Shift+Enter 换行）…';
  input.setAttribute('aria-label', 'AI 对话输入');

  const formActions = doc.createElement('div');
  formActions.className = 'cg-so-ai-form-actions';

  const contextTag = doc.createElement('span');
  contextTag.className = 'cg-so-ai-ctx';

  const stopBtn = doc.createElement('button');
  stopBtn.type = 'button';
  stopBtn.className = 'cg-so-ai-btn';
  stopBtn.textContent = '停止';
  stopBtn.hidden = true;

  const sendBtn = doc.createElement('button');
  sendBtn.type = 'submit';
  sendBtn.className = 'cg-so-ai-send';
  sendBtn.textContent = '发送';

  formActions.append(contextTag, stopBtn, sendBtn);
  form.append(input, formActions);
  chatCol.append(transcript, form);

  // Expanded workstation inspector sidebar (hidden in compact mode or when shrunk small)
  const aside = doc.createElement('aside');
  aside.className = 'cg-so-ai-aside';
  aside.setAttribute('aria-label', 'AI 协同状态与工具栏');
  aside.hidden = true;

  bodyWrap.append(chatCol, aside);
  root.append(head, note, approvalsBox, bodyWrap);
  container.replaceChildren(root);

  let destroyed = false;
  let busy = false;
  let densityMode = 'compact';
  let backends = [];
  let status = { connected: false, state: 'disconnected', thread_id: null, turn_id: null, active_backend: null, permission_mode: 'manual' };
  let mcpInstalled = false;
  let cursor = 0;
  let uiPatchRevision = 0;
  let stream = null;
  let reconnectTimer = null;
  let messages = [];
  let liveSteps = [];
  const approvals = new Map();

  const client = () => connector?.getClient?.() || null;

  function setNote(text, isError = false) {
    note.textContent = text || '';
    note.hidden = !text;
    note.classList.toggle('is-error', Boolean(isError));
  }

  function updateContextTag() {
    const active = getActiveCircuit?.();
    contextTag.textContent = active?.label ? `上下文：${active.label}` : '通过 SpiceOwl Connector 直连本机 Agent';
  }

  function isRunning() {
    return ['starting', 'running', 'awaiting_approval'].includes(status?.state);
  }

  function renderAside() {
    aside.hidden = densityMode !== 'expanded';
    if (densityMode !== 'expanded') return;
    aside.replaceChildren();
    const el = (tag, cls, text) => {
      const n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (text !== undefined) n.textContent = text;
      return n;
    };

    // 1. Active Circuit & Connector Context
    const ctxSec = el('section', 'cg-so-ai-aside-sec');
    ctxSec.append(el('h4', 'cg-so-ai-aside-title', '协同上下文'));
    const active = getActiveCircuit?.();
    ctxSec.append(
      el('div', 'cg-so-ai-aside-kv', `电路：${active?.label || '当前画布'}`),
      el('div', 'cg-so-ai-aside-kv', `连接器：${client()?.baseUrl || '127.0.0.1:8765'}`),
      el('div', 'cg-so-ai-aside-kv', `MCP 网关：${mcpInstalled ? '已持久化安装' : '未安装（点顶栏 MCP 一键安装）'}`),
    );
    aside.append(ctxSec);

    // 2. Installed ACP Backends
    if (backends.length) {
      const bkSec = el('section', 'cg-so-ai-aside-sec');
      bkSec.append(el('h4', 'cg-so-ai-aside-title', '本机 ACP Agent 后端'));
      const list = el('div', 'cg-so-ai-aside-list');
      const curId = status?.active_backend || backendSelect.value;
      for (const row of backends) {
        const b = el('button', 'cg-so-ai-aside-item' + (row.id === curId ? ' is-active' : ''));
        b.type = 'button';
        b.append(
          el('span', '', shortBackendName(row)),
          el('span', 'cg-so-ai-aside-tag' + (row.installed ? ' is-ok' : ''), row.installed ? '已安装' : '未装'),
        );
        b.onclick = () => {
          backendSelect.value = row.id;
          renderAside();
        };
        list.append(b);
      }
      bkSec.append(list);
      aside.append(bkSec);
    }

    // 3. Live Co-Design Steps Timeline
    const stepSec = el('section', 'cg-so-ai-aside-sec');
    stepSec.append(el('h4', 'cg-so-ai-aside-title', `实时协同步骤 (${liveSteps.length})`));
    if (liveSteps.length) {
      const list = el('div', 'cg-so-ai-aside-steps');
      for (const st of [...liveSteps].slice(-6).reverse()) {
        const row = el('div', 'cg-so-ai-aside-step');
        row.append(
          el('span', 'cg-so-ai-aside-seq', `#${st.seq}`),
          el('span', 'cg-so-ai-aside-stitle', st.title || st.kind),
        );
        list.append(row);
      }
      stepSec.append(list);
    } else {
      stepSec.append(el('div', 'cg-so-ai-aside-kv', 'AI 改电路、配仿真或跑完波形后会实时记录在此，并同步更新原理图、仿真与波形窗口。'));
    }
    aside.append(stepSec);
  }

  function renderHeader() {
    const connected = Boolean(status?.connected);
    const activeId = status?.active_backend || status?.backend || backendSelect.value || '';
    if (activeId && [...backendSelect.options].some(o => o.value === activeId)) {
      backendSelect.value = activeId;
    }
    const stateText = status?.state === 'awaiting_approval'
      ? '待批准'
      : isRunning()
        ? '执行中…'
        : connected
          ? 'Agent 已连接'
          : '待启动';
    statusPill.textContent = stateText;
    statusPill.dataset.state = status?.state === 'awaiting_approval' ? 'warn' : connected ? 'ok' : 'idle';
    connectBtn.textContent = connected ? '重启 Agent' : '启动 Agent';
    connectBtn.disabled = busy;
    mcpBtn.textContent = mcpInstalled ? 'MCP ✓' : '安装 MCP';
    mcpBtn.classList.toggle('is-active', mcpInstalled);
    stopBtn.hidden = !isRunning();
    sendBtn.disabled = busy || isRunning();
    updateContextTag();
    renderAside();
  }

  function upsertItem(id, role, patch = {}) {
    let row = messages.find(m => m.id === id);
    if (!row) {
      row = { id, role, text: '', name: '', status: '' };
      messages.push(row);
    }
    Object.assign(row, patch);
    renderTranscript();
    return row;
  }

  function renderTranscript() {
    transcript.replaceChildren();
    if (!messages.length) {
      const empty = doc.createElement('div');
      empty.className = 'cg-so-ai-empty';
      empty.innerHTML = '<strong>已复用本机 SpiceOwl Connector</strong><p>直接发送消息即可拉起本机 Agent（Codex / Claude / Gemini 等），每一步电路修改、仿真提交与波形收集都会实时联动原理图、仿真与波形窗口。</p>';
      transcript.append(empty);
      return;
    }
    for (const item of messages) {
      if (item.role === 'tool') {
        const det = doc.createElement('details');
        det.className = 'cg-so-ai-tool';
        if (densityMode === 'expanded') det.open = true;
        const sum = doc.createElement('summary');
        sum.textContent = `${item.name || '工具调用'}${item.status ? ' · ' + item.status : ''}`;
        const pre = doc.createElement('pre');
        pre.textContent = item.text || '';
        det.append(sum, pre);
        transcript.append(det);
      } else {
        const bubble = doc.createElement('article');
        bubble.className = 'cg-so-ai-msg is-' + item.role;
        const label = doc.createElement('span');
        label.className = 'cg-so-ai-role';
        label.textContent = item.role === 'user' ? '你' : (shortBackendName(backends.find(b => b.id === (status?.active_backend || backendSelect.value))) || 'Agent');
        const body = doc.createElement('pre');
        body.className = 'cg-so-ai-body';
        body.textContent = item.text || (item.status === 'running' ? '思考中…' : '');
        bubble.append(label, body);
        transcript.append(bubble);
      }
    }
    transcript.scrollTop = transcript.scrollHeight;
  }

  function renderApprovals() {
    approvalsBox.replaceChildren();
    const pending = [...approvals.values()].filter(a => a && a.status !== 'resolved');
    approvalsBox.hidden = !pending.length;
    for (const item of pending) {
      const card = doc.createElement('div');
      card.className = 'cg-so-ai-approval';
      const title = doc.createElement('strong');
      title.textContent = `待确认：${item.params?.tool || item.method || '执行本机操作'}`;
      const pre = doc.createElement('pre');
      pre.textContent = JSON.stringify(item.params ?? {}, null, 2).slice(0, 1200);
      const row = doc.createElement('div');
      row.className = 'cg-so-ai-approval-actions';
      const allow = doc.createElement('button');
      allow.type = 'button';
      allow.className = 'cg-so-ai-send';
      allow.textContent = '批准';
      const deny = doc.createElement('button');
      deny.type = 'button';
      deny.className = 'cg-so-ai-btn';
      deny.textContent = '拒绝';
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
      card.append(title, pre, row);
      approvalsBox.append(card);
    }
  }

  async function syncUiPatches(minRev = 0) {
    const c = client();
    if (!c || destroyed) return;
    try {
      const res = await c.request(`/api/codex/ui-patches?after=${uiPatchRevision}`, { timeout: 10000 });
      if (destroyed || !res) return;
      if (Number.isInteger(res.revision) && res.revision > uiPatchRevision) {
        uiPatchRevision = res.revision;
      }
      for (const patch of Array.isArray(res.patches) ? res.patches : []) {
        if (Number.isInteger(patch?.revision) && patch.revision > uiPatchRevision) {
          uiPatchRevision = patch.revision;
        }
        const mapped = mapSpiceOwlUiPatchToCoDesign(patch);
        if (mapped) onCoDesignEvent?.(mapped);
      }
      if (minRev > uiPatchRevision) uiPatchRevision = minRev;
    } catch {}
  }

  function handleEvent(ev) {
    if (!ev || typeof ev.method !== 'string') return;
    if (Number.isSafeInteger(ev.id) && ev.id > cursor) cursor = ev.id;
    const params = ev.params && typeof ev.params === 'object' ? ev.params : {};
    const turnId = ev.turn_id || params.turnId || params.turn_id || 't';

    const mapped = mapSpiceOwlEventToCoDesign(ev);
    if (mapped) onCoDesignEvent?.(mapped);

    if (ev.method === 'ui/workspace_patch') {
      const rev = Number(params.revision) || 0;
      void syncUiPatches(rev);
    } else if (ev.method === 'bridge/user_message' && typeof params.text === 'string') {
      const id = 'user:' + (ev.request_key || params.request_key || ev.id);
      upsertItem(id, 'user', { text: params.text });
    } else if (ev.method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
      const id = params.itemId || `assistant:${turnId}`;
      const prev = messages.find(m => m.id === id);
      upsertItem(id, 'assistant', { text: (prev?.text || '') + params.delta, status: 'running' });
    } else if (ev.method === 'item/started' || ev.method === 'item/completed') {
      const item = params.item || {};
      const complete = ev.method === 'item/completed';
      if (item.type === 'agentMessage') {
        const id = item.id || `assistant:${turnId}`;
        const prev = messages.find(m => m.id === id);
        upsertItem(id, 'assistant', {
          text: typeof item.text === 'string' ? item.text : (prev?.text || ''),
          status: complete ? 'completed' : 'running',
        });
      } else if (item.id && item.type !== 'userMessage') {
        const name = item.type === 'fileChange'
          ? '编辑电路/源码文件'
          : (item.name || item.tool || item.type || '工具调用');
        upsertItem(item.id, 'tool', {
          name,
          text: typeof item.output === 'string' ? item.output : JSON.stringify(item.changes ?? item.arguments ?? item.command ?? item, null, 2).slice(0, 4000),
          status: complete ? (item.status || 'completed') : 'running',
        });
      }
    } else if (ev.method === 'tool/result') {
      upsertItem(params.call_id || `tool:${ev.id}`, 'tool', {
        name: params.tool || '工具调用',
        text: JSON.stringify(params.result ?? {}, null, 2).slice(0, 4000),
        status: params.success === true ? 'completed' : 'failed',
      });
      if (params.success === true && ['spiceowl_library_open', 'spiceowl_ui_configure', 'spiceowl_direct_control'].includes(params.tool)) {
        void syncUiPatches(Number(params.result?.revision) || 0);
      }
    } else if (ev.method === 'approval/required' && typeof params.approval_id === 'string') {
      approvals.set(params.approval_id, { ...params, status: 'pending' });
      status = { ...status, state: 'awaiting_approval' };
      renderApprovals();
      renderHeader();
    } else if (ev.method === 'approval/resolved' && typeof params.approval_id === 'string') {
      const row = approvals.get(params.approval_id);
      if (row) row.status = 'resolved';
      renderApprovals();
      void refreshStatus();
    } else if (ev.method === 'bridge/connected') {
      status = { ...status, connected: true, state: 'connected' };
      renderHeader();
    } else if (ev.method === 'bridge/thread') {
      status = { ...status, thread_id: ev.thread_id || params.thread_id || status.thread_id, state: 'ready' };
      renderHeader();
    } else if (ev.method === 'turn/completed' || ev.method === 'bridge/interrupted' || ev.method === 'bridge/disconnected') {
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
      stream.addEventListener('bridge', (ev) => {
        try {
          handleEvent(JSON.parse(ev.data));
        } catch {}
      });
      stream.onerror = () => {
        closeStream();
        if (!destroyed && client()) {
          reconnectTimer = setTimeout(() => {
            if (!destroyed && client()) openStream();
          }, 2500);
        }
      };
    } catch {}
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
        backendSelect.replaceChildren();
        for (const row of backends) {
          const opt = new Option(
            shortBackendName(row) + (row.installed ? '' : '（未检测到）'),
            row.id,
          );
          backendSelect.append(opt);
        }
        const preferred = bk.active_backend || bk.recommended || backends.find(b => b.installed)?.id || backends[0]?.id;
        if (preferred) backendSelect.value = preferred;
      }
      if (st && typeof st === 'object') {
        status = { ...status, ...st };
        if (Array.isArray(st.pending_approvals)) {
          approvals.clear();
          for (const a of st.pending_approvals) {
            if (a?.approval_id) approvals.set(a.approval_id, { ...a, status: 'pending' });
          }
          renderApprovals();
        }
      }
      if (mcp && typeof mcp === 'object') {
        const targets = Array.isArray(mcp.targets) ? mcp.targets : [];
        mcpInstalled = Boolean(mcp.installed || targets.some(t => t?.installed));
      }
      renderHeader();
    } catch (err) {
      setNote(err?.message || '读取本机 Agent 状态失败', true);
    }
  }

  async function ensureAgentReady() {
    const c = client();
    if (!c) throw Error('请先连接本机 SpiceOwl Connector。');
    const chosen = backendSelect.value || undefined;
    if (!status?.connected || (chosen && status.active_backend && status.active_backend !== chosen)) {
      const payload = chosen ? { backend: chosen } : {};
      await c.request('/api/codex/connect', { method: 'POST', body: payload, timeout: 30000 });
      await refreshStatus();
    }
    if (!status?.thread_id) {
      const created = await c.request('/api/codex/thread', { method: 'POST', body: {}, timeout: 20000 });
      const tid = created?.thread_id || created?.thread?.id || null;
      if (tid) status = { ...status, thread_id: tid, connected: true };
      else await refreshStatus();
    }
    if (!stream) openStream();
    return status.thread_id;
  }

  connectBtn.onclick = async () => {
    if (busy || destroyed) return;
    busy = true;
    setNote('正在启动本机 Agent…');
    renderHeader();
    try {
      const c = client();
      if (!c) throw Error('未连接本机 SpiceOwl Connector。');
      const payload = backendSelect.value ? { backend: backendSelect.value } : {};
      await c.request('/api/codex/connect', { method: 'POST', body: payload, timeout: 30000 });
      await refreshStatus();
      openStream();
      setNote('');
      notify('已通过 SpiceOwl Connector 启动本机 AI Agent。');
    } catch (err) {
      setNote(err?.message || '启动 Agent 失败', true);
    } finally {
      busy = false;
      renderHeader();
    }
  };

  mcpBtn.onclick = async () => {
    const c = client();
    if (!c || busy) return;
    busy = true;
    renderHeader();
    try {
      const backend = backendSelect.value || 'codex';
      await c.request('/api/mcp/install', { method: 'POST', body: { backend }, timeout: 20000 });
      await refreshStatus();
      setNote('');
      notify(`已为 ${backend} 配置 SpiceOwl 持久化 MCP 网关。`);
    } catch (err) {
      setNote(err?.message || 'MCP 配置失败，可在 SpiceOwl 面板中检查状态。', true);
    } finally {
      busy = false;
      renderHeader();
    }
  };

  disconnectBtn.onclick = () => {
    closeStream();
    onDisconnectConnector?.();
  };

  stopBtn.onclick = async () => {
    const c = client();
    if (!c) return;
    try {
      await c.request('/api/codex/interrupt', { method: 'POST', body: {}, timeout: 15000 });
      await refreshStatus();
    } catch (err) {
      setNote(err?.message || '停止请求失败', true);
    }
  };

  form.onsubmit = async (event) => {
    event.preventDefault();
    const raw = input.value.trim();
    if (!raw || busy || isRunning()) return;
    busy = true;
    setNote('');
    renderHeader();
    try {
      const threadId = await ensureAgentReady();
      if (!threadId) throw Error('未能创建本机 Agent 会话，请检查所选 CLI 是否已安装并登录。');
      const active = getActiveCircuit?.();
      const ctxPrefix = active?.label ? `[ChipDock 当前原理图：${active.label}${active.meta ? ' · ' + active.meta : ''}]\n` : '';
      const requestKey = makeRequestKey();
      input.value = '';
      upsertItem('user:' + requestKey, 'user', { text: raw });
      const c = client();
      await c.request('/api/codex/message', {
        method: 'POST',
        body: { thread_id: threadId, text: ctxPrefix + raw, request_key: requestKey },
        timeout: 30000,
      });
      status = { ...status, state: 'running' };
      openStream();
    } catch (err) {
      input.value = raw;
      setNote(err?.message || '发送失败', true);
    } finally {
      busy = false;
      renderHeader();
    }
  };

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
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
        renderAside();
        renderTranscript();
      }
    },
  });
  densityMode = densityObserver.getMode();

  const offLive = liveSync?.subscribe?.(snap => {
    liveSteps = Array.isArray(snap?.steps) ? snap.steps : [];
    if (densityMode === 'expanded') renderAside();
  });

  renderTranscript();
  renderHeader();
  void refreshStatus().then(() => {
    if (!destroyed && client()) openStream();
  });

  return {
    queueDraft(request) {
      const prompt = typeof request?.prompt === 'string' ? request.prompt.trim() : '';
      if (prompt) {
        input.value = input.value.trim() ? `${input.value.trim()}\n\n${prompt}` : prompt;
        input.focus();
      }
    },
    focus() {
      input.focus();
    },
    refresh: refreshStatus,
    setDensityForTest(width, height) {
      return densityObserver.setSizeForTest(width, height);
    },
    getDensity: () => densityMode,
    destroy() {
      destroyed = true;
      offLive?.();
      densityObserver.destroy();
      closeStream();
      root.remove();
    },
  };
}
