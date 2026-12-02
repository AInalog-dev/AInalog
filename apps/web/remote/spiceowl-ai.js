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

const AGENT_LABELS = {
  codex: 'Codex',
  claude: 'Claude Code',
  gemini: 'Gemini',
  opencode: 'OpenCode',
  cursor: 'Cursor',
  deepseek: 'DeepSeek Harness',
  kimi: 'Kimi CLI',
  custom: '自定义 Agent',
  acp_custom: '自定义 Agent',
};

const EFFORT_LABELS = {
  none: '关闭',
  off: '关闭',
  minimal: '极简',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '极高',
};

const VALID_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

const PERMISSION_META = {
  safe: { label: '安全托管', short: '安全', desc: '仅读查库与对话，远端仿真变更与写入需人工批准。' },
  supervised: { label: '满血受控', short: '受控', desc: '开放本地工具与网页联动，高危写入与远端提交需人工批准。' },
  full_access: { label: '满血全权', short: '全权', desc: '与本机终端一致的工具与提交权限，随时可点「停止」急停。' },
};

export function shortBackendName(row) {
  if (!row) return 'Agent';
  if (row.id && AGENT_LABELS[row.id]) return AGENT_LABELS[row.id];
  const raw = String(row.label || row.id || 'Agent').trim();
  const cleaned = raw
    .replace(/\s*[（(]\s*(?:ACP|原生)(?:\s*[·•,/|-]\s*[^)）]*)?\s*[)）]/gi, '')
    .trim();
  return cleaned || raw || 'Agent';
}

function normalizeEffortValue(v) {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'off') return 'none';
  return VALID_EFFORTS.has(s) ? s : '';
}

function stripContextPrefix(text) {
  let s = String(text || '');
  s = s.replace(/^\[ChipDock 当前原理图：[^\]]*\]\s*/i, '');
  s = s.replace(/^\[续接历史对话[^\]]*\]\n(?:- (?:用户|助手): [^\n]*\n)+\s*/i, '');
  return s.trim();
}

function deriveThreadTitle(text, fallbackIndex = 1) {
  const clean = stripContextPrefix(text).replace(/\s+/g, ' ').trim();
  if (!clean) return `新对话 #${fallbackIndex}`;
  return clean.length > 24 ? clean.slice(0, 24) + '…' : clean;
}

function formatClock(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

function formatAccountLabel(account, agentName) {
  if (!account) return `使用本机 ${agentName} 登录态`;
  if (account.account_type === 'acp') {
    const detail = account.plan_type && account.plan_type !== account.backend_label ? ` · ${account.plan_type}` : '';
    return `${agentName}${detail} · 已就绪`;
  }
  if (account.account_type === 'chatgpt' || account.account_type === 'chatgptAuthTokens') {
    const plan = account.plan_type && account.plan_type !== 'unknown' ? ` · ${account.plan_type}` : '';
    return `Codex 已登录${plan}`;
  }
  if (account.login_status === 'signed_out') return `${agentName} 尚未在本机登录`;
  if (account.login_status === 'signed_in') return `${agentName} 已登录`;
  return `使用本机 ${agentName} 配置`;
}

function makeRequestKey() {
  try {
    return 'cd-' + globalThis.crypto.randomUUID();
  } catch {
    return 'cd-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_PATHS = {
  threads: ['M2.5 4h11', 'M2.5 8h11', 'M2.5 12h7.5'],
  plus: ['M8 3.2v9.6', 'M3.2 8h9.6'],
  settings: [
    'M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6Z',
    'M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1',
  ],
  trash: [
    'M3 4.5h10',
    'M6 4.5V3.2a.7.7 0 0 1 .7-.7h2.6a.7.7 0 0 1 .7.7v1.3',
    'M4.5 4.5l.6 8.2a1 1 0 0 0 1 .8h3.8a1 1 0 0 0 1-.8l.6-8.2',
  ],
  collapse: ['M4.5 10L8 6.5 11.5 10'],
};

const ICON_FALLBACK = {
  threads: '☰',
  plus: '+',
  settings: '⚙',
  trash: '删除',
  collapse: '▴',
};

function makeUiIcon(doc, kind, size = 14) {
  const paths = ICON_PATHS[kind];
  if (!paths || typeof doc?.createElementNS !== 'function') {
    const span = doc.createElement('span');
    span.className = 'cg-so-ai-ico-fallback';
    span.textContent = ICON_FALLBACK[kind] || '';
    return span;
  }
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'cg-so-ai-ico');
  for (const d of paths) {
    const p = doc.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

const THREAD_STORE_PREFIX = 'chipdock.spiceowl-ai.threads.v1';

function readStoredThreads(storage, key) {
  if (!storage || !key) return { threads: [], viewingThreadId: '' };
  try {
    const raw = storage.getItem(key);
    if (!raw) return { threads: [], viewingThreadId: '' };
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.threads)) return { threads: [], viewingThreadId: '' };
    const clean = [];
    for (const row of parsed.threads.slice(0, 30)) {
      if (!row || typeof row.id !== 'string' || !row.id) continue;
      const items = Array.isArray(row.items)
        ? row.items.slice(-80).filter(it => it && typeof it.id === 'string' && typeof it.role === 'string').map(it => ({
            id: it.id,
            role: it.role,
            text: typeof it.text === 'string' ? it.text.slice(0, 8000) : '',
            name: typeof it.name === 'string' ? it.name : '',
            status: typeof it.status === 'string' ? it.status : 'completed',
          }))
        : [];
      clean.push({
        id: row.id,
        title: typeof row.title === 'string' && row.title.trim() ? row.title.trim() : `对话 #${clean.length + 1}`,
        createdAt: Number(row.createdAt) || Date.now(),
        updatedAt: Number(row.updatedAt) || Date.now(),
        items,
      });
    }
    return {
      threads: clean,
      viewingThreadId: typeof parsed.viewingThreadId === 'string' ? parsed.viewingThreadId : '',
    };
  } catch {
    return { threads: [], viewingThreadId: '' };
  }
}

function writeStoredThreads(storage, key, threads, viewingThreadId) {
  if (!storage || !key) return;
  try {
    const payload = {
      v: 1,
      viewingThreadId: viewingThreadId || '',
      threads: threads.slice(0, 30).map(t => ({
        id: t.id,
        title: t.title,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        items: (t.items || []).slice(-80).map(it => ({
          id: it.id,
          role: it.role,
          text: String(it.text || '').slice(0, 8000),
          name: it.name || '',
          status: it.status || 'completed',
        })),
      })),
    };
    storage.setItem(key, JSON.stringify(payload));
  } catch {}
}

function buildResumeRecapPrefix(thread) {
  const history = (thread?.items || []).filter(it => (it.role === 'user' || it.role === 'assistant') && String(it.text || '').trim());
  if (!history.length) return '';
  const recent = history.slice(-6).map(it => {
    const who = it.role === 'user' ? '用户' : '助手';
    const body = stripContextPrefix(it.text).replace(/\s+/g, ' ').slice(0, 420);
    return `- ${who}: ${body}`;
  });
  return `[续接历史对话「${thread.title}」的最近上下文，请在此基础上继续回答]\n${recent.join('\n')}\n\n`;
}

/** Safe DOM-only inline markdown renderer (bold, inline code, safe http(s) links). */
function appendInlineMarkdown(doc, parent, text) {
  const str = String(text || '');
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let m;
  while ((m = re.exec(str)) !== null) {
    if (m.index > last) {
      const plain = doc.createElement('span');
      plain.textContent = str.slice(last, m.index);
      parent.append(plain);
    }
    const tok = m[0];
    if (tok.startsWith('**') && tok.endsWith('**')) {
      const strong = doc.createElement('strong');
      strong.textContent = tok.slice(2, -2);
      parent.append(strong);
    } else if (tok.startsWith('`') && tok.endsWith('`')) {
      const code = doc.createElement('code');
      code.textContent = tok.slice(1, -1);
      parent.append(code);
    } else {
      const lm = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (lm) {
        const [, label, href] = lm;
        if (/^https?:\/\//i.test(href)) {
          const a = doc.createElement('a');
          a.href = href;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = label;
          parent.append(a);
        } else {
          const badge = doc.createElement('span');
          badge.className = 'cg-so-ai-file-ref';
          badge.title = href;
          badge.textContent = label;
          parent.append(badge);
        }
      }
    }
    last = m.index + tok.length;
  }
  if (last < str.length) {
    const tail = doc.createElement('span');
    tail.textContent = str.slice(last);
    parent.append(tail);
  }
}

function renderMarkdownMessage(doc, text) {
  const wrap = doc.createElement('div');
  wrap.className = 'cg-so-ai-md';
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const pre = doc.createElement('pre');
      pre.className = 'cg-so-ai-code-block';
      pre.textContent = codeLines.join('\n');
      wrap.append(pre);
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^\s*[-*•]\s+/.test(line)) {
      const ul = doc.createElement('ul');
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        const li = doc.createElement('li');
        appendInlineMarkdown(doc, li, lines[i].replace(/^\s*[-*•]\s+/, ''));
        ul.append(li);
        i++;
      }
      wrap.append(ul);
      continue;
    }
    if (/^#{1,4}\s+/.test(line)) {
      const h = doc.createElement('div');
      h.className = 'cg-so-ai-md-h';
      appendInlineMarkdown(doc, h, line.replace(/^#{1,4}\s+/, ''));
      wrap.append(h);
      i++;
      continue;
    }
    const p = doc.createElement('p');
    appendInlineMarkdown(doc, p, line);
    wrap.append(p);
    i++;
  }
  return wrap;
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
    if (tool === 'spiceowl_library_open') {
      const target = res.cell_name || res.file_name || 'circuit';
      return {
        actor: 'ai',
        kind: 'step_note',
        title: `AI 已导出远端电路 (${target})`,
        changes: [{ action: 'modified', target }],
      };
    }
    if (tool === 'chipdock_workbench') {
      const op = String(res.operation || 'workbench');
      return {
        actor: 'ai',
        kind: 'step_note',
        title: `AI 执行了 ChipDock 工作台操作 (${op})`,
      };
    }
    if (tool.includes('circuitgit')) {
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
      const runStatus = String(res.state || res.status || res.run?.state || res.run?.status || '').toLowerCase();
      const phase = String(res.collection_phase || res.run?.collection_phase || '').toLowerCase();
      if (runId && (phase === 'complete' || runStatus === 'collected' || runStatus === 'completed')) {
        return {
          actor: 'ai',
          kind: 'sim_run_done',
          title: `AI 仿真完成并收集结果 (${runId})`,
          sim: { backend: 'spiceowl', run_id: runId, status: runStatus || 'completed' },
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
  if (kind === 'direct_run_updated' || kind === 'direct_run_submitted') {
    const runId = data.run_id || '';
    const state = String(data.state || data.status || '').toLowerCase();
    const phase = String(data.collection_phase || '').toLowerCase();
    const done = kind === 'direct_run_updated' && (
      phase === 'complete' || state === 'collected' || state === 'completed' || Boolean(data.ai_report_ready || data.has_waveforms)
    );
    return {
      actor: 'ai',
      kind: done ? 'sim_run_done' : 'sim_run_start',
      title: done
        ? `SpiceOwl 仿真结果已就绪${runId ? ` (${runId})` : ''}`
        : `SpiceOwl 仿真状态更新${runId ? ` (${runId})` : ''}`,
      sim: { backend: 'spiceowl', run_id: runId, status: state || 'updated' },
      ...(done && runId ? { waveforms: { run_id: runId, run: data.run || null } } : {}),
    };
  }
  if (kind === 'library_open') {
    const inner = data.payload && typeof data.payload === 'object' ? data.payload : data;
    const text = typeof inner.text === 'string' && inner.text.trim()
      ? inner.text
      : (typeof inner.rnl_text === 'string' && inner.rnl_text.trim()
        ? inner.rnl_text
        : (typeof inner.netlist_text === 'string' ? inner.netlist_text : ''));
    const cellName = String(inner.cell_name || '');
    const libName = String(inner.lib_name || inner.library_name || '');
    const fileName = String(inner.file_name || (cellName ? `${cellName}.scs` : 'exported_schematic.scs'));
    const projectName = String(inner.project_name || libName || cellName || fileName);
    const sshTarget = String(data.ssh_target || data.host_id || inner.ssh_target || '');
    const targetLabel = cellName || fileName;
    if (text && text.trim()) {
      return {
        actor: 'ai',
        kind: 'schematic_edit',
        title: `AI 打开了远端原理图：${targetLabel}`,
        changes: [{ action: 'modified', target: targetLabel }],
        meta: {
          import_rnl: {
            text,
            file_name: fileName,
            project_name: projectName,
            lib_name: libName,
            cell_name: cellName,
            view_name: String(inner.view_name || 'schematic'),
            support_files: inner.support_files && typeof inner.support_files === 'object' ? inner.support_files : {},
            ssh_target: sshTarget || null,
            remote_path: String(inner.remote_path || ''),
            from_schematic: data.mode === 'schematic' || Boolean(inner.from_schematic ?? true),
            maestro_applied: Boolean(inner.maestro_applied),
            maestro_config: inner.maestro_config && typeof inner.maestro_config === 'object' ? inner.maestro_config : null,
            rnl_applied: Boolean(inner.rnl_applied),
            rnl_stats: inner.rnl_stats && typeof inner.rnl_stats === 'object' ? inner.rnl_stats : null,
            warnings: Array.isArray(inner.warnings) ? inner.warnings : [],
          },
        },
      };
    }
    return {
      actor: 'ai',
      kind: 'schematic_edit',
      title: `AI 打开了工作区电路：${targetLabel}`,
      changes: [{ action: 'modified', target: targetLabel }],
      meta: { reload_circuitgit_entry: true },
    };
  }
  if (kind === 'chipdock_action') {
    const op = String(data.operation || '');
    if (op === 'switch_project' || op === 'load_rnl' || op === 'edit_design_vars') {
      const target = op === 'switch_project'
        ? (data.cell_id || data.project || data.library_id || 'project')
        : op === 'load_rnl'
          ? (data.payload?.cell_name || data.payload?.file_name || data.file_name || 'schematic')
          : (Array.isArray(data.edits) ? data.edits.map(e => e.name).slice(0, 3).join(', ') : 'variables');
      const title = op === 'switch_project'
        ? `AI 切换项目到 ${target}`
        : op === 'load_rnl'
          ? `AI 渲染原理图：${target}`
          : `AI 更新设计变量：${target}`;
      const changes = op === 'edit_design_vars' && Array.isArray(data.edits)
        ? data.edits.slice(0, 8).map(e => ({ action: 'modified', kind: 'param', target: String(e.name || ''), param: String(e.name || ''), after: String(e.value || '') }))
        : [{ action: 'modified', target: String(target) }];
      return {
        actor: 'ai',
        kind: 'schematic_edit',
        title,
        changes,
        meta: { chipdock_action: data },
      };
    }
    if (op === 'open_waveforms') {
      return {
        actor: 'ai',
        kind: 'waveform_focus',
        title: data.run_id ? `AI 打开仿真波形 (${data.run_id})` : `AI 切换波形视图 (${data.view_id || 'waveforms'})`,
        waveforms: {
          run_id: data.run_id || null,
          view_id: data.view_id || null,
          ...(typeof data.compare_prev === 'boolean' ? { compare_prev: data.compare_prev } : {}),
        },
        meta: { chipdock_action: data },
      };
    }
    if (op === 'set_dc_annotation' || op === 'focus_panel' || op === 'sync_to_sim') {
      const title = op === 'set_dc_annotation'
        ? `AI ${data.enabled === false || data.preset === 'off' ? '关闭' : '开启'}了 DC 工作点标注`
        : op === 'focus_panel'
          ? `AI 切换到面板：${data.panel || 'workbench'}`
          : 'AI 同步当前原理图到仿真面板';
      return {
        actor: 'ai',
        kind: 'workbench_action',
        title,
        meta: { chipdock_action: data },
      };
    }
    return null;
  }
  if (kind === 'ui_configure') {
    if (typeof data.netlist_text === 'string' && data.netlist_text.trim()) {
      const target = String(data.cell_name || data.file_name || 'netlist');
      return {
        actor: 'ai',
        kind: 'schematic_edit',
        title: `AI 更新了电路网表 (${target})`,
        changes: [{ action: 'modified', target }],
        meta: {
          apply_netlist: {
            netlist_text: data.netlist_text,
            file_name: String(data.file_name || ''),
            project_name: String(data.project_name || ''),
            cell_name: String(data.cell_name || ''),
          },
        },
      };
    }
    return {
      actor: 'ai',
      kind: 'sim_config_edit',
      title: 'AI 更新了 SpiceOwl 仿真/值守配置',
      sim: { backend: 'spiceowl', kind },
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

export function buildChipDockContextPrefix(active, wbCtx = null) {
  const label = wbCtx?.active?.label || active?.label || '';
  const meta = wbCtx?.active?.meta || active?.meta || '';
  const fileName = wbCtx?.active?.fileName || active?.entryPayload?.file_name || '';
  const origin = wbCtx?.active?.origin || '';
  const lines = [];
  if (label || fileName) {
    const bits = [label, fileName && fileName !== label ? `file=${fileName}` : '', origin ? `origin=${origin}` : '', meta].filter(Boolean);
    lines.push(`[ChipDock 工作台上下文] 当前原理图：${bits.join(' · ')}`);
  } else {
    lines.push('[ChipDock 工作台上下文]');
  }
  const vars = Array.isArray(wbCtx?.designVariables) ? wbCtx.designVariables.slice(0, 10) : [];
  if (vars.length) {
    lines.push(`当前设计变量：${vars.map(v => `${v.name}=${v.value}`).join(', ')}`);
  }
  const builtins = Array.isArray(wbCtx?.builtinProjects) && wbCtx.builtinProjects.length
    ? wbCtx.builtinProjects.map(p => `${p.project}(${p.label})`).join(' / ')
    : '5t-ota(5T-OTA) / 1g-adc(1G 12-bit ADC) / rc-smoke(RC)';
  lines.push(`内置库快捷项：${builtins}`);
  lines.push('提示：切换项目/渲染RNL/改变量/开波形/DC标注请直接调用零审批工具 chipdock_workbench；打开远端 Virtuoso/SSH 电路请调用 spiceowl_library_browse + spiceowl_library_open（自动同步画布，详见 skill: chipdock-workbench-ops）；切勿用 shell 探测网页状态。');
  return lines.join('\n') + '\n';
}

export function mountSpiceOwlAiPanel(container, {
  connector,
  getActiveCircuit = () => null,
  getWorkbenchContext = null,
  notify = () => {},
  onDisconnectConnector = null,
  onCoDesignEvent = null,
  liveSync = null,
  storage = null,
} = {}) {
  const doc = container.ownerDocument;
  const win = doc.defaultView || globalThis.window;
  const persistStore = storage || (() => { try { return win?.localStorage || null; } catch { return null; } })();

  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  const root = el('section', 'cg-so-ai');
  root.dataset.density = 'compact';
  root.setAttribute('aria-label', 'ChipDock AI（复用 SpiceOwl Connector）');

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

  const settingsBtn = el('button', 'cg-so-ai-icon-btn');
  settingsBtn.type = 'button';
  settingsBtn.dataset.action = 'toggle-settings';
  settingsBtn.title = 'AI 设置（Agent 后端、模型、思考强度、权限、连接管理）';
  settingsBtn.setAttribute('aria-label', 'AI 设置');
  settingsBtn.setAttribute('aria-expanded', 'false');
  settingsBtn.append(makeUiIcon(doc, 'settings', 14));

  headRight.append(quickControls, settingsBtn);
  head.append(headLeft, headRight);

  // --- 2. Collapsible Drawers (Conversation Manager & Settings) ---
  const threadsDrawer = el('div', 'cg-so-ai-drawer cg-so-ai-threads-drawer');
  threadsDrawer.setAttribute('aria-label', '对话管理');
  threadsDrawer.hidden = true;

  const settingsDrawer = el('div', 'cg-so-ai-drawer cg-so-ai-settings-drawer');
  settingsDrawer.setAttribute('aria-label', 'AI 与模型设置');
  settingsDrawer.hidden = true;

  const note = el('p', 'cg-so-ai-note');
  note.hidden = true;

  const approvalsBox = el('div', 'cg-so-ai-approvals');
  approvalsBox.hidden = true;

  // --- 3. Main Area (Chat / MCP Column + Focused Expanded Trajectory Sidebar) ---
  const bodyWrap = el('div', 'cg-so-ai-main');
  const chatCol = el('div', 'cg-so-ai-chat-col');

  const mcpView = el('div', 'cg-so-ai-mcp-view');
  mcpView.hidden = true;

  const transcript = el('div', 'cg-so-ai-transcript');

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

  const stopBtn = el('button', 'cg-so-ai-btn', '停止');
  stopBtn.type = 'button';
  stopBtn.hidden = true;

  const sendBtn = el('button', 'cg-so-ai-send', '发送');
  sendBtn.type = 'submit';

  formActions.append(metaChipBtn, stopBtn, sendBtn);
  form.append(input, formActions);
  chatCol.append(mcpView, transcript, form);

  const aside = el('aside', 'cg-so-ai-aside');
  aside.setAttribute('aria-label', '对话管理与协同轨迹');
  aside.hidden = true;

  bodyWrap.append(chatCol, aside);
  root.append(head, threadsDrawer, settingsDrawer, note, approvalsBox, bodyWrap);
  container.replaceChildren(root);

  // --- State ---
  let destroyed = false;
  let busy = false;
  let connectMode = 'acp';
  let densityMode = 'compact';
  let settingsOpen = false;
  let threadsOpen = false;
  let fullAccessConfirm = false;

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

  /** @type {Array<{id: string, title: string, createdAt: number, updatedAt: number, items: Array<object>}>} */
  let threads = [];
  let viewingThreadId = '';
  let hydratedKey = '';
  let liveSteps = [];
  const approvals = new Map();

  const client = () => connector?.getClient?.() || null;

  function activeBackendId() {
    return selectedBackend || status?.active_backend || status?.backend || backends.find(b => b.installed)?.id || backends[0]?.id || 'codex';
  }

  function storeKey() {
    const base = client()?.baseUrl || 'local';
    return `${THREAD_STORE_PREFIX}::${base}::${activeBackendId()}`;
  }

  function saveThreads() {
    writeStoredThreads(persistStore, storeKey(), threads, viewingThreadId);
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
    const m = status?.permission_mode;
    return ['safe', 'supervised', 'full_access'].includes(m) ? m : 'safe';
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

  function ensureThread(id, { selectIfEmpty = false } = {}) {
    if (!id) return null;
    let t = threads.find(row => row.id === id);
    if (!t) {
      const now = Date.now();
      t = { id, title: `新对话 #${threads.length + 1}`, createdAt: now, updatedAt: now, items: [] };
      threads.unshift(t);
    }
    if (selectIfEmpty && !viewingThreadId) viewingThreadId = id;
    return t;
  }

  function activeThread() {
    const tid = viewingThreadId || status?.thread_id || threads[0]?.id || '';
    return threads.find(t => t.id === tid) || null;
  }

  async function trySelectBackendThread(threadId) {
    const c = client();
    if (!c || !threadId || !status?.connected || isRunning()) return false;
    if (status.thread_id === threadId) return true;
    try {
      const res = await c.request('/api/codex/thread-select', {
        method: 'POST',
        body: { thread_id: threadId },
        timeout: 15000,
      });
      if (destroyed) return false;
      const resolvedId = res?.thread_id || threadId;
      status = { ...status, thread_id: resolvedId, state: res?.state || 'ready' };
      return true;
    } catch {
      return false;
    }
  }

  function selectConversation(threadId, { closeDrawer = false } = {}) {
    if (!threadId) return;
    viewingThreadId = threadId;
    if (closeDrawer) threadsOpen = false;
    saveThreads();
    renderAll();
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
    if (threads.length === 1) {
      // Sole conversation: reset its messages cleanly rather than leaving an empty void
      threads[0].items = [];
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
    return ['starting', 'running', 'awaiting_approval'].includes(status?.state);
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
      const msgCount = t.items.filter(x => x.role !== 'tool').length;
      const row = el('div', `cg-so-ai-thread-row${isSelected ? ' is-selected' : ''}`);
      const btn = el('button', 'cg-so-ai-thread-btn');
      btn.type = 'button';
      btn.dataset.action = 'select-thread';
      btn.dataset.threadId = t.id;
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

  function renderSettingsDrawer() {
    settingsDrawer.hidden = !settingsOpen;
    settingsBtn.setAttribute('aria-expanded', String(settingsOpen));
    settingsBtn.classList.toggle('is-active', settingsOpen);
    if (!settingsOpen) return;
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

      // 3. Execution Permission Bar
      const permField = el('div', 'cg-so-ai-set-field');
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
      permField.append(permBar, el('div', 'cg-so-ai-set-hint', PERMISSION_META[permMode].desc));

      if (fullAccessConfirm && permMode !== 'full_access') {
        const cbox = el('div', 'cg-so-ai-confirm');
        cbox.append(el('p', '', '确认开启「满血全权」？开启后 Agent 将自动执行本机工具与远端提交，不再逐项弹窗（仅限受信任本机环境，可随时点击「停止」急停）。'));
        const cRow = el('div', 'cg-so-ai-row');
        const okBtn = el('button', 'cg-so-ai-send cg-so-ai-xs', '确认开启');
        okBtn.type = 'button';
        okBtn.dataset.action = 'confirm-full-access';
        okBtn.onclick = () => { void applyPermissionMode('full_access', true); };
        const noBtn = el('button', 'cg-so-ai-btn cg-so-ai-xs', '取消');
        noBtn.type = 'button';
        noBtn.onclick = () => { fullAccessConfirm = false; renderSettingsDrawer(); };
        cRow.append(okBtn, noBtn);
        cbox.append(cRow);
        permField.append(cbox);
      }
      settingsDrawer.append(permField);
    }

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
    transcript.hidden = isMcp;
    form.hidden = isMcp;
    if (!isMcp) return;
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

    if (info?.config_snippet || info?.config_path) {
      const det = el('details', 'cg-so-ai-ext-mcp');
      det.append(el('summary', '', info.config_path ? `客户端配置 (${info.config_path})` : '查看本地 MCP 端点配置'));
      if (info.config_snippet) det.append(el('pre', 'cg-so-ai-mcp-pre', info.config_snippet));
      if (info.starter_prompt) det.append(el('pre', 'cg-so-ai-mcp-pre', info.starter_prompt));
      card.append(det);
    }

    mcpView.append(card);
  }

  function renderTranscript() {
    transcript.replaceChildren();
    const cur = activeThread();
    const items = cur?.items || [];
    if (!items.length) {
      const empty = el('div', 'cg-so-ai-empty');
      empty.append(
        el('strong', '', `${activeAgentName()} 已就绪`),
        el('p', '', '直接描述你的电路设计或仿真需求；AI 修改原理图、调整配置与跑完波形后，都会实时联动对应窗口。'),
      );
      transcript.append(empty);
      return;
    }
    for (const item of items) {
      if (item.role === 'tool') {
        // Keep tool payloads collapsed by default (clean 1-line status pill; click to inspect JSON)
        const det = el('details', 'cg-so-ai-tool');
        const stIcon = item.status === 'failed' ? '✗' : item.status === 'running' ? '⋯' : '✓';
        const stLabel = item.status === 'failed' ? '失败' : item.status === 'running' ? '执行中' : '已完成';
        const sum = el('summary', '');
        sum.append(
          el('span', `cg-so-ai-tool-mark is-${item.status || 'completed'}`, stIcon),
          el('span', 'cg-so-ai-tool-name', item.name || '工具调用'),
          el('span', 'cg-so-ai-tool-state', stLabel),
        );
        const pre = el('pre', '', item.text || '');
        det.append(sum, pre);
        transcript.append(det);
      } else {
        const bubble = el('article', 'cg-so-ai-msg is-' + item.role);
        const label = el('span', 'cg-so-ai-role', item.role === 'user' ? '你' : activeAgentName());
        bubble.append(label);
        if (item.role === 'user') {
          bubble.append(el('div', 'cg-so-ai-user-text', stripContextPrefix(item.text || '')));
        } else if (!item.text && item.status === 'running') {
          bubble.append(el('div', 'cg-so-ai-thinking', '思考中…'));
        } else {
          bubble.append(renderMarkdownMessage(doc, item.text || ''));
        }
        transcript.append(bubble);
      }
    }
    transcript.scrollTop = transcript.scrollHeight;
  }

  function renderAside() {
    aside.hidden = densityMode !== 'expanded';
    if (densityMode !== 'expanded') return;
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

    // 2. Active Circuit & Model Context (concise, circuit-focused — NO redundant agent backend list!)
    const ctxSec = el('section', 'cg-so-ai-aside-sec');
    ctxSec.append(el('h4', 'cg-so-ai-aside-title', '当前协同上下文'));
    const active = getActiveCircuit?.();
    const modelLabel = selectedModel || defaultModel || '默认模型';
    const effLabel = selectedEffort ? (EFFORT_LABELS[selectedEffort] || selectedEffort) : '默认';
    ctxSec.append(
      el('div', 'cg-so-ai-aside-kv', `电路：${active?.label || '当前画布'}`),
      el('div', 'cg-so-ai-aside-kv', `模型：${modelLabel} · 思考 ${effLabel}`),
      el('div', 'cg-so-ai-aside-kv', `权限：${PERMISSION_META[currentPermissionMode()].label}`),
    );
    aside.append(ctxSec);

    // 3. Live Co-Design Trajectory (primary value in expanded sidebar)
    const stepSec = el('section', 'cg-so-ai-aside-sec cg-so-ai-aside-traj');
    stepSec.append(el('h4', 'cg-so-ai-aside-title', `实时协同轨迹 (${liveSteps.length})`));
    if (liveSteps.length) {
      const sList = el('div', 'cg-so-ai-aside-steps');
      for (const st of [...liveSteps].slice(-12).reverse()) {
        const row = el('div', 'cg-so-ai-aside-step');
        row.append(
          el('span', 'cg-so-ai-aside-seq', `#${st.seq}`),
          el('span', 'cg-so-ai-aside-stitle', st.title || st.kind),
        );
        sList.append(row);
      }
      stepSec.append(sList);
    } else {
      stepSec.append(el('div', 'cg-so-ai-aside-kv', 'AI 修改原理图、调整仿真配置或跑完波形后，每一步协同轨迹将实时记录在此。'));
    }
    aside.append(stepSec);
  }

  function renderHeaderAndComposer() {
    const isExpanded = densityMode === 'expanded';
    const isMcp = connectMode === 'mcp';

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

    const connected = Boolean(status?.connected);
    if (isMcp) {
      const mcpReady = Boolean(currentMcpClient()?.configured);
      statusPill.textContent = `${activeAgentName()} · ${mcpReady ? 'MCP 已接入' : 'MCP 待连'}`;
      statusPill.dataset.state = mcpReady ? 'ok' : 'idle';
    } else {
      const stateText = status?.state === 'awaiting_approval'
        ? '待批准'
        : isRunning()
          ? '思考中…'
          : connected
            ? '已就绪'
            : '待启动';
      statusPill.textContent = `${activeAgentName()} · ${stateText}`;
      statusPill.dataset.state = status?.state === 'awaiting_approval' ? 'warn' : connected ? 'ok' : 'idle';
    }

    stopBtn.hidden = isMcp || !isRunning();
    sendBtn.disabled = busy || isRunning();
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
    renderHeaderAndComposer();
    renderThreadsDrawer();
    renderSettingsDrawer();
    renderMcpView();
    renderTranscript();
    renderAside();
    syncMcpPoller();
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

  function upsertItem(threadId, id, role, patch = {}) {
    const tid = threadId || status?.thread_id || viewingThreadId || 'default';
    const th = ensureThread(tid, { selectIfEmpty: true });
    if (!th) return null;
    let row = th.items.find(m => m.id === id);
    if (!row) {
      row = { id, role, text: '', name: '', status: '' };
      th.items.push(row);
    }
    Object.assign(row, patch);
    th.updatedAt = Date.now();
    if (role === 'user' && patch.text && /^新对话 #/.test(th.title)) {
      th.title = deriveThreadTitle(patch.text, threads.length);
    }
    saveThreads();
    if (activeThread()?.id === th.id) renderTranscript();
    if (densityMode === 'expanded') renderAside();
    if (threadsOpen) renderThreadsDrawer();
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
        const res = await c.request(`/api/codex/ui-patches?after=${uiPatchRevision}`, { timeout: 10000 });
        if (destroyed || !res) return;
        const patches = Array.isArray(res.patches) ? res.patches : [];
        for (const patch of patches) {
          const rev = Number(patch?.revision);
          if (Number.isInteger(rev) && rev <= uiPatchRevision) continue;
          if (Number.isInteger(rev) && rev > uiPatchRevision) uiPatchRevision = rev;
          const mapped = mapSpiceOwlUiPatchToCoDesign(patch);
          if (mapped) onCoDesignEvent?.(mapped);
        }
        if (Number.isInteger(res.revision) && res.revision > uiPatchRevision) {
          uiPatchRevision = res.revision;
        }
        if (minRev > uiPatchRevision) uiPatchRevision = minRev;
      } catch {}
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
    if (mapped) onCoDesignEvent?.(mapped);

    if (ev.method === 'ui/workspace_patch') {
      void syncUiPatches(Number(params.revision) || 0);
    } else if (ev.method === 'bridge/user_message' && typeof params.text === 'string') {
      const id = 'user:' + (ev.request_key || params.request_key || ev.id);
      upsertItem(tid, id, 'user', { text: params.text });
    } else if (ev.method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
      const id = params.itemId || `assistant:${turnId}`;
      const th = ensureThread(tid || status?.thread_id || 'default', { selectIfEmpty: true });
      const prev = th?.items.find(m => m.id === id);
      upsertItem(tid, id, 'assistant', { text: (prev?.text || '') + params.delta, status: 'running' });
    } else if (ev.method === 'item/started' || ev.method === 'item/completed') {
      const item = params.item || {};
      const complete = ev.method === 'item/completed';
      if (item.type === 'agentMessage') {
        const id = item.id || `assistant:${turnId}`;
        const th = ensureThread(tid || status?.thread_id || 'default', { selectIfEmpty: true });
        const prev = th?.items.find(m => m.id === id);
        upsertItem(tid, id, 'assistant', {
          text: typeof item.text === 'string' ? item.text : (prev?.text || ''),
          status: complete ? 'completed' : 'running',
        });
      } else if (item.id && item.type !== 'userMessage') {
        const name = item.type === 'fileChange'
          ? '编辑电路/源码文件'
          : (item.name || item.tool || item.type || '工具调用');
        upsertItem(tid, item.id, 'tool', {
          name,
          text: typeof item.output === 'string'
            ? item.output
            : JSON.stringify(item.changes ?? item.arguments ?? item.command ?? item, null, 2).slice(0, 4000),
          status: complete ? (item.status || 'completed') : 'running',
        });
      }
    } else if (ev.method === 'tool/result') {
      upsertItem(tid, params.call_id || `tool:${ev.id}`, 'tool', {
        name: params.tool || '工具调用',
        text: JSON.stringify(params.result ?? {}, null, 2).slice(0, 4000),
        status: params.success === true ? 'completed' : 'failed',
      });
      if (params.success === true && ['spiceowl_library_open', 'spiceowl_ui_configure', 'spiceowl_direct_control', 'chipdock_workbench'].includes(params.tool)) {
        void syncUiPatches(Number(params.result?.revision) || 0);
      }
    } else if (ev.method === 'approval/required' && typeof params.approval_id === 'string') {
      approvals.set(params.approval_id, { ...params, status: 'pending' });
      status = { ...status, state: 'awaiting_approval' };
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
      status = { ...status, thread_id: nextTid, state: 'ready' };
      if (nextTid) {
        ensureThread(nextTid, { selectIfEmpty: true });
        if (!viewingThreadId) viewingThreadId = nextTid;
      }
      renderAll();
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

  async function loadModelsAndAuth({ force = false } = {}) {
    const c = client();
    if (!c || destroyed || (!force && modelsLoaded)) return;
    modelsLoaded = true;
    try {
      const [mRes, aRes] = await Promise.all([
        c.request('/api/codex/models', { timeout: 10000 }).catch(() => null),
        c.request('/api/codex/auth', { timeout: 10000 }).catch(() => null),
      ]);
      if (destroyed) return;
      if (mRes && Array.isArray(mRes.models)) {
        models = mRes.models;
        defaultModel = mRes.default_model || '';
      }
      if (aRes && aRes.account) {
        authAccount = aRes.account;
      }
      renderAll();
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
        if (!selectedBackend) {
          selectedBackend = bk.active_backend || bk.recommended || backends.find(b => b.installed)?.id || backends[0]?.id || 'codex';
        }
      }
      if (st && typeof st === 'object') {
        status = { ...status, ...st };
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
      } else {
        hydrateThreadsIfNeeded();
      }
      if (mcp && typeof mcp === 'object') {
        mcpSetup = mcp;
      }
      renderAll();
      if (!uiPatchSeeded) void seedUiPatchCursor();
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
        return { threadId: status.thread_id, recapPrefix: '' };
      }
      // Graceful fallback when resuming across connector restarts / older connector builds:
      // bind this local conversation to a fresh live thread and attach a concise recap of prior turns.
      const recapPrefix = buildResumeRecapPrefix(targetThread);
      const created = await c.request('/api/codex/thread', { method: 'POST', body: {}, timeout: 20000 });
      const liveTid = created?.thread_id || created?.thread?.id || status?.thread_id || '';
      if (liveTid) {
        targetThread.id = liveTid;
        viewingThreadId = liveTid;
        status = { ...status, thread_id: liveTid, connected: true, state: 'ready' };
        saveThreads();
      }
      if (!stream) openStream();
      return { threadId: status.thread_id, recapPrefix };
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
    return { threadId: status.thread_id, recapPrefix: '' };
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
      setNote(err?.message || '启动 Agent 失败', true);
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
      await c.request('/api/codex/permission', { method: 'POST', body, timeout: 20000 });
      await refreshStatus();
      notify(`AI 权限已切换为「${PERMISSION_META[mode]?.label || mode}」。`);
    } catch (err) {
      setNote(err?.message || '切换权限模式失败', true);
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
    if (threadsOpen) settingsOpen = false;
    renderAll();
  };

  newChatBtn.onclick = () => {
    threadsOpen = false;
    void startNewConversation();
  };

  settingsBtn.onclick = () => {
    settingsOpen = !settingsOpen;
    if (settingsOpen) {
      threadsOpen = false;
      if (status?.connected && !modelsLoaded) void loadModelsAndAuth();
    }
    fullAccessConfirm = false;
    renderAll();
  };

  metaChipBtn.onclick = () => {
    settingsOpen = !settingsOpen;
    if (settingsOpen) {
      threadsOpen = false;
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
    renderHeaderAndComposer();
    try {
      const target = activeThread();
      const { threadId, recapPrefix } = await ensureAgentReady(target);
      if (!threadId) throw Error('未能创建本机 Agent 会话，请检查所选 CLI 是否已安装并登录。');
      viewingThreadId = threadId;
      const active = getActiveCircuit?.();
      const wbCtx = typeof getWorkbenchContext === 'function' ? getWorkbenchContext() : null;
      const ctxPrefix = buildChipDockContextPrefix(active, wbCtx);
      const requestKey = makeRequestKey();
      input.value = '';
      upsertItem(threadId, 'user:' + requestKey, 'user', { text: raw });
      const body = {
        thread_id: threadId,
        text: ctxPrefix + recapPrefix + raw,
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
      openStream();
    } catch (err) {
      input.value = raw;
      setNote(err?.message || '发送失败', true);
    } finally {
      busy = false;
      renderAll();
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
        if (next === 'expanded') threadsOpen = false;
        renderAll();
      }
    },
  });
  densityMode = densityObserver.getMode();

  const offLive = liveSync?.subscribe?.(snap => {
    liveSteps = Array.isArray(snap?.steps) ? snap.steps : [];
    if (densityMode === 'expanded') renderAside();
  });

  hydrateThreadsIfNeeded();
  renderAll();
  void refreshStatus().then(() => {
    if (!destroyed && client()) openStream();
  });

  return {
    queueDraft(request) {
      const prompt = typeof request?.prompt === 'string' ? request.prompt.trim() : '';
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
    getSelection: () => ({
      backend: activeBackendId(),
      model: selectedModel,
      reasoningEffort: selectedEffort,
      threadId: activeThread()?.id || '',
      threadsCount: threads.length,
    }),
    destroy() {
      destroyed = true;
      if (mcpPatchTimer) {
        clearInterval(mcpPatchTimer);
        mcpPatchTimer = null;
      }
      offLive?.();
      densityObserver.destroy();
      closeStream();
      root.remove();
    },
  };
}
