/** Shared UI formatting, Markdown rendering, SVG icons, and local thread persistence for SpiceOwl AI. */

export const AGENT_LABELS = {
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

export const EFFORT_LABELS = {
  none: '关闭',
  off: '关闭',
  minimal: '极简',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '极高',
  ultra: '超高',
};

export const VALID_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

export const PERMISSION_META = {
  safe: {
    label: '安全托管',
    short: '安全',
    desc: '仅读查库与对话，远端仿真变更与写入需人工批准。',
    mcpDesc: '仅允许只读查库与界面查看，外部 MCP 写入与远端仿真执行将被拦截。',
  },
  supervised: {
    label: '满血受控',
    short: '受控',
    desc: '开放本地工具与网页联动，高危写入与远端提交需人工批准。',
    mcpDesc: '开放外部 MCP 读写、网页联动与远端仿真工具调用（受控确认策略）。',
  },
  full_access: {
    label: '满血全权',
    short: '全权',
    desc: '与本机终端一致的工具与提交权限，随时可点「停止」急停。',
    mcpDesc: '与本机终端一致的完整工具与远端提交权限（外部 MCP 工具全开放）。',
  },
};

export const MCP_ACCESS_META = {
  read_only: {
    label: '🔒 只读',
    short: '只读',
    desc: '仅允许外部 MCP 客户端读取电路库、原理图、波形与仿真状态；写入与仿真执行将被服务端拦截。',
  },
  read_write: {
    label: '⚡ 读写 · 外部审批',
    short: '读写',
    desc: '向外部 MCP 客户端开放完整工具及 readOnlyHint 注解，具体写操作由外部客户端（Cursor / Claude / Codex / Gemini 等）统一弹窗审批。',
  },
};

export function normalizeMcpAccessMode(mode, fallbackPermissionMode = 'safe') {
  const raw = String(mode || '').trim().toLowerCase();
  if (raw === 'read_only' || raw === 'read_write') return raw;
  if (raw === 'safe') return 'read_only';
  if (raw === 'supervised' || raw === 'full_access' || raw === 'full-access') return 'read_write';
  const fb = String(fallbackPermissionMode || 'safe').trim().toLowerCase();
  return (fb === 'read_write' || fb === 'supervised' || fb === 'full_access' || fb === 'full-access')
    ? 'read_write'
    : 'read_only';
}

export function shortBackendName(row) {
  if (!row) return 'Agent';
  if (row.id && AGENT_LABELS[row.id]) return AGENT_LABELS[row.id];
  const raw = String(row.label || row.id || 'Agent').trim();
  const cleaned = raw
    .replace(/\s*[（(]\s*(?:ACP|原生)(?:\s*[·•,/|-]\s*[^)）]*)?\s*[)）]/gi, '')
    .trim();
  return cleaned || raw || 'Agent';
}

export function normalizeEffortValue(v) {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'off') return 'none';
  return VALID_EFFORTS.has(s) ? s : '';
}

export function stripContextPrefix(text) {
  let s = String(text || '');
  s = s.replace(/^\[(?:AInalog|ChipDock)\s+工作台上下文\][^\n]*(?:\n(?:当前设计变量：|当前画布诊断：|当前画布状态：|当前窗口状态：|已安装电路插件：|内置库快捷项：|提示：)[^\n]*)*\n*/i, '');
  s = s.replace(/^\[(?:AInalog|ChipDock) 当前原理图：[^\]]*\]\s*/i, '');
  s = s.replace(/^\[续接历史对话[^\]]*\]\n(?:- (?:用户|助手): [^\n]*\n)+\s*/i, '');
  return s.trim();
}

export function deriveThreadTitle(text, fallbackIndex = 1) {
  const clean = stripContextPrefix(text).replace(/\s+/g, ' ').trim();
  if (!clean) return `新对话 #${fallbackIndex}`;
  return clean.length > 24 ? clean.slice(0, 24) + '…' : clean;
}

export function formatClock(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

export function formatClockWithSeconds(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

export function formatDurationMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1000) return '<1秒';
  const totalSec = n / 1000;
  if (totalSec < 60) {
    return totalSec < 10 ? `${totalSec.toFixed(1)}秒` : `${Math.round(totalSec)}秒`;
  }
  const sec = Math.round(totalSec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}小时 ${m}分 ${s}秒`;
  return s > 0 ? `${m}分 ${s}秒` : `${m}分`;
}

export function formatAccountLabel(account, agentName) {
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

export function makeRequestKey() {
  try {
    return 'cd-' + globalThis.crypto.randomUUID();
  } catch {
    return 'cd-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
}

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const ICON_PATHS = {
  threads: ['M2.5 4h11', 'M2.5 8h11', 'M2.5 12h7.5'],
  plus: ['M8 3.2v9.6', 'M3.2 8h9.6'],
  // Counterclockwise clock / replay arrow — unmistakable History / Timeline Replay icon
  history: {
    viewBox: '0 0 24 24',
    strokeWidth: '1.9',
    paths: [
      'M3 12a9 9 0 1 0 3-6.7L3 8',
      'M3 3v5h5',
      'M12 7v5l3 2',
    ],
  },
  // Classic 6-tooth notched gear silhouette (24x24 viewBox) so Settings is immediately recognizable
  settings: {
    viewBox: '0 0 24 24',
    strokeWidth: '1.9',
    paths: [
      'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
      'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    ],
  },
  trash: [
    'M3 4.5h10',
    'M6 4.5V3.2a.7.7 0 0 1 .7-.7h2.6a.7.7 0 0 1 .7.7v1.3',
    'M4.5 4.5l.6 8.2a1 1 0 0 0 1 .8h3.8a1 1 0 0 0 1-.8l.6-8.2',
  ],
  collapse: ['M4.5 10L8 6.5 11.5 10'],
  send: {
    viewBox: '0 0 24 24',
    strokeWidth: '2.4',
    paths: [
      'M12 18V6',
      'M6.5 11.5L12 6l5.5 5.5',
    ],
  },
  stop: {
    viewBox: '0 0 24 24',
    fill: 'currentColor',
    stroke: 'none',
    paths: [
      'M8.5 7h7A1.5 1.5 0 0 1 17 8.5v7a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 15.5v-7A1.5 1.5 0 0 1 8.5 7z',
    ],
  },
};

export const ICON_FALLBACK = {
  threads: '☰',
  plus: '+',
  history: '↺',
  settings: '⚙',
  trash: '删除',
  collapse: '▴',
  send: '↑',
  stop: '■',
};

export function makeUiIcon(doc, kind, size = 14) {
  const spec = ICON_PATHS[kind];
  const paths = Array.isArray(spec) ? spec : spec?.paths;
  if (!paths || typeof doc?.createElementNS !== 'function') {
    const span = doc.createElement('span');
    span.className = 'cg-so-ai-ico-fallback';
    span.textContent = ICON_FALLBACK[kind] || '';
    return span;
  }
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', Array.isArray(spec) ? '0 0 16 16' : (spec.viewBox || '0 0 16 16'));
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', Array.isArray(spec) ? 'none' : (spec.fill || 'none'));
  svg.setAttribute('stroke', Array.isArray(spec) ? 'currentColor' : (spec.stroke || 'currentColor'));
  if (Array.isArray(spec) || spec.stroke !== 'none') {
    svg.setAttribute('stroke-width', Array.isArray(spec) ? '1.5' : (spec.strokeWidth || '1.5'));
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
  }
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'cg-so-ai-ico');
  for (const d of paths) {
    const p = doc.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

export const THREAD_STORE_PREFIX = 'chipdock.spiceowl-ai.threads.v1';
export const MAX_STORED_THREADS = 30;
export const MAX_STORED_ITEMS_PER_THREAD = 300;
export const MAX_STORED_MSG_TEXT = 12000;
export const MAX_STORED_TOOL_TEXT = 3000;

function normalizeStoredItem(it, { maxMsgText = MAX_STORED_MSG_TEXT, maxToolText = MAX_STORED_TOOL_TEXT } = {}) {
  const isTool = it.role === 'tool';
  const limit = isTool ? maxToolText : maxMsgText;
  return {
    id: it.id,
    role: it.role,
    text: typeof it.text === 'string' ? it.text.slice(0, limit) : String(it.text || '').slice(0, limit),
    name: typeof it.name === 'string' ? it.name : '',
    status: typeof it.status === 'string' ? it.status : 'completed',
    ...(Number.isFinite(Number(it.startedAt)) && Number(it.startedAt) > 0 ? { startedAt: Number(it.startedAt) } : {}),
    ...(Number.isFinite(Number(it.completedAt)) && Number(it.completedAt) > 0 ? { completedAt: Number(it.completedAt) } : {}),
    ...(Number.isFinite(Number(it.durationMs)) && Number(it.durationMs) >= 0 ? { durationMs: Number(it.durationMs) } : {}),
  };
}

function compactThreadItems(rawItems, { maxItems, maxMsgText, maxToolText, preferMessages = false }) {
  const valid = (Array.isArray(rawItems) ? rawItems : []).filter(it => it && typeof it.id === 'string' && typeof it.role === 'string');
  let selected;
  if (!preferMessages || valid.length <= maxItems) {
    selected = valid.slice(-maxItems);
  } else {
    const keepIdx = new Set();
    const msgIdx = [];
    const toolIdx = [];
    for (let i = 0; i < valid.length; i++) {
      if (valid[i].role === 'tool') toolIdx.push(i);
      else msgIdx.push(i);
    }
    for (const i of msgIdx.slice(-maxItems)) keepIdx.add(i);
    const toolBudget = Math.max(0, maxItems - keepIdx.size);
    for (const i of toolIdx.slice(-toolBudget)) keepIdx.add(i);
    selected = [...keepIdx].sort((a, b) => a - b).map(i => valid[i]);
  }
  const dropped = Math.max(0, valid.length - selected.length);
  return {
    items: selected.map(it => normalizeStoredItem(it, { maxMsgText, maxToolText })),
    dropped,
  };
}

export function readStoredThreads(storage, key) {
  if (!storage || !key) return { threads: [], viewingThreadId: '' };
  try {
    const raw = storage.getItem(key);
    if (!raw) return { threads: [], viewingThreadId: '' };
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.threads)) return { threads: [], viewingThreadId: '' };
    const clean = [];
    for (const row of parsed.threads.slice(0, MAX_STORED_THREADS)) {
      if (!row || typeof row.id !== 'string' || !row.id) continue;
      const { items, dropped } = compactThreadItems(row.items, {
        maxItems: MAX_STORED_ITEMS_PER_THREAD,
        maxMsgText: MAX_STORED_MSG_TEXT,
        maxToolText: MAX_STORED_TOOL_TEXT,
      });
      const prevTrunc = Math.max(0, Number(row.truncatedBefore) || 0);
      clean.push({
        id: row.id,
        title: typeof row.title === 'string' && row.title.trim() ? row.title.trim() : `对话 #${clean.length + 1}`,
        createdAt: Number(row.createdAt) || Date.now(),
        updatedAt: Number(row.updatedAt) || Date.now(),
        truncatedBefore: prevTrunc + dropped,
        remoteTotal: Math.max(0, Number(row.remoteTotal) || 0),
        remoteMessageCount: Math.max(0, Number(row.remoteMessageCount) || 0),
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

export function writeStoredThreads(storage, key, threads, viewingThreadId) {
  if (!storage || !key) return;
  const tiers = [
    { maxThreads: MAX_STORED_THREADS, maxItems: MAX_STORED_ITEMS_PER_THREAD, maxMsgText: MAX_STORED_MSG_TEXT, maxToolText: MAX_STORED_TOOL_TEXT, preferMessages: false },
    { maxThreads: 24, maxItems: 160, maxMsgText: 8000, maxToolText: 500, preferMessages: false },
    { maxThreads: 15, maxItems: 100, maxMsgText: 4000, maxToolText: 200, preferMessages: true },
  ];
  for (const tier of tiers) {
    try {
      const payload = {
        v: 2,
        viewingThreadId: viewingThreadId || '',
        threads: (Array.isArray(threads) ? threads : []).slice(0, tier.maxThreads).map(t => {
          const { items, dropped } = compactThreadItems(t.items, tier);
          const baseTrunc = Math.max(0, Number(t.truncatedBefore) || 0);
          return {
            id: t.id,
            title: t.title,
            createdAt: t.createdAt,
            updatedAt: t.updatedAt,
            truncatedBefore: baseTrunc + dropped,
            ...(Number.isFinite(Number(t.remoteTotal)) && Number(t.remoteTotal) > 0 ? { remoteTotal: Number(t.remoteTotal) } : {}),
            ...(Number.isFinite(Number(t.remoteMessageCount)) && Number(t.remoteMessageCount) > 0 ? { remoteMessageCount: Number(t.remoteMessageCount) } : {}),
            items,
          };
        }),
      };
      storage.setItem(key, JSON.stringify(payload));
      return;
    } catch {
      // Retry with a tighter storage budget on QuotaExceededError
    }
  }
}

const REPORT_EXT_RE = /\.(?:html?|md|markdown|svg|txt)(?:$|[?#])/i;

export function classifyReportLink(rawHref) {
  const href = String(rawHref || '').trim();
  if (!href) return null;
  if (/^https?:\/\//i.test(href)) {
    try {
      const u = new URL(href);
      const isLoopback = ['127.0.0.1', 'localhost'].includes(u.hostname);
      const isSpiceOwlReport = isLoopback && (
        /\/api\/direct\/runs\/[^/]+\/ai-report\.html$/i.test(u.pathname) ||
        /^\/api\/direct\/scope-reports\/html$/i.test(u.pathname)
      );
      if (isSpiceOwlReport) {
        return { kind: 'spiceowl_report_url', url: href, path: u.pathname + u.search };
      }
      return { kind: 'external_url', url: href };
    } catch {
      return null;
    }
  }
  const isLocalPath = /^file:\/\//i.test(href) || href.startsWith('/') || href.startsWith('~/') || /^[A-Za-z]:[\\/]/.test(href);
  if (isLocalPath && REPORT_EXT_RE.test(href)) {
    return { kind: 'local_report_path', path: href };
  }
  return { kind: 'file_ref', path: href };
}

/** Safe DOM-only inline markdown renderer (bold, inline code, clickable HTML/MD report links, safe http(s) links). */
export function appendInlineMarkdown(doc, parent, text, { onOpenReport = null } = {}) {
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
        const [, label, rawHref] = lm;
        const href = rawHref.trim();
        const info = classifyReportLink(href);
        if (info?.kind === 'spiceowl_report_url' || info?.kind === 'local_report_path') {
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'cg-so-ai-report-link';
          btn.title = `点击预览报告：${href}`;
          if (info.kind === 'spiceowl_report_url') {
            btn.dataset.reportUrl = info.url;
            btn.dataset.reportEndpoint = info.path;
          } else {
            btn.dataset.reportPath = info.path;
          }
          btn.dataset.reportTitle = label;
          btn.textContent = `${label} ↗`;
          if (typeof onOpenReport === 'function') {
            btn.onclick = (e) => {
              e.preventDefault();
              onOpenReport({ ...info, title: label });
            };
          }
          parent.append(btn);
        } else if (info?.kind === 'external_url') {
          const a = doc.createElement('a');
          a.href = info.url;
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

function splitMarkdownTableRow(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed.includes('|')) return null;
  const body = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells = body.split('|').map(c => c.trim());
  return cells.length >= 2 ? cells : null;
}

function parseMarkdownTableAlignments(line) {
  const cells = splitMarkdownTableRow(line);
  if (!cells) return null;
  if (!cells.every(c => /^:?-{2,}:?$/.test(c))) return null;
  return cells.map(c => {
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

export function renderMarkdownMessage(doc, text, opts = {}) {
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
    // GFM Markdown Table (tolerates optional blank line between header & separator as seen in Codex output)
    const headerCells = splitMarkdownTableRow(line);
    if (headerCells) {
      let sepIdx = i + 1;
      while (sepIdx < lines.length && !lines[sepIdx].trim()) sepIdx++;
      const aligns = sepIdx < lines.length ? parseMarkdownTableAlignments(lines[sepIdx]) : null;
      if (aligns && aligns.length >= headerCells.length - 1) {
        const tableWrap = doc.createElement('div');
        tableWrap.className = 'cg-so-ai-table-wrap';
        const table = doc.createElement('table');
        table.className = 'cg-so-ai-table';
        const thead = doc.createElement('thead');
        const headTr = doc.createElement('tr');
        headerCells.forEach((cellText, colIdx) => {
          const th = doc.createElement('th');
          if (aligns[colIdx] && aligns[colIdx] !== 'left') th.style.textAlign = aligns[colIdx];
          appendInlineMarkdown(doc, th, cellText, opts);
          headTr.append(th);
        });
        thead.append(headTr);
        table.append(thead);

        const tbody = doc.createElement('tbody');
        i = sepIdx + 1;
        while (i < lines.length) {
          if (!lines[i].trim()) {
            // Peek ahead: if next non-empty line is another pipe table row, continue the same table
            let peek = i + 1;
            while (peek < lines.length && !lines[peek].trim()) peek++;
            if (peek < lines.length && splitMarkdownTableRow(lines[peek]) && !parseMarkdownTableAlignments(lines[peek])) {
              i = peek;
              continue;
            }
            break;
          }
          const rowCells = splitMarkdownTableRow(lines[i]);
          if (!rowCells) break;
          const tr = doc.createElement('tr');
          for (let c = 0; c < headerCells.length; c++) {
            const td = doc.createElement('td');
            if (aligns[c] && aligns[c] !== 'left') td.style.textAlign = aligns[c];
            appendInlineMarkdown(doc, td, rowCells[c] ?? '', opts);
            tr.append(td);
          }
          tbody.append(tr);
          i++;
        }
        table.append(tbody);
        tableWrap.append(table);
        wrap.append(tableWrap);
        continue;
      }
    }
    if (/^\s*[-*•]\s+/.test(line)) {
      const ul = doc.createElement('ul');
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        const li = doc.createElement('li');
        appendInlineMarkdown(doc, li, lines[i].replace(/^\s*[-*•]\s+/, ''), opts);
        ul.append(li);
        i++;
      }
      wrap.append(ul);
      continue;
    }
    if (/^#{1,4}\s+/.test(line)) {
      const h = doc.createElement('div');
      h.className = 'cg-so-ai-md-h';
      appendInlineMarkdown(doc, h, line.replace(/^#{1,4}\s+/, ''), opts);
      wrap.append(h);
      i++;
      continue;
    }
    const p = doc.createElement('p');
    appendInlineMarkdown(doc, p, line, opts);
    wrap.append(p);
    i++;
  }
  return wrap;
}

