/** Shared constants, status labels, nav icons, and embed URL builder for SpiceOwl simulation panel. */

export const SVG_NS = 'http://www.w3.org/2000/svg';

export const SPICEOWL_PAGES = [
  { id: 'hosts', label: '连接与服务器', short: '服务器' },
  { id: 'overview', label: '仿真历史', short: '仿真历史' },
];

export function normalizeSpiceOwlPage(page) {
  if (page === 'overview') return 'overview';
  if (page === 'hosts' || page === 'quickstart') return 'hosts';
  if (page === 'direct') return 'overview';
  return 'hosts';
}

export const RUN_STATUS_LABELS = {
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

export function runStatusKind(status) {
  const s = String(status || '').toLowerCase();
  if (['running', 'submitted', 'queued', 'collecting', 'staged'].includes(s)) return 'is-active';
  if (['completed', 'collected', 'simulator_complete_pending_measurements'].includes(s)) return 'is-ok';
  if (['failed', 'error', 'simulator_failed', 'job_setup_failed', 'input_hash_failure'].includes(s)) return 'is-err';
  return 'is-warn';
}

export function makeNavIcon(doc, pageId) {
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
  if (pageId === 'hosts') {
    add('rect', { x: 3, y: 3.5, width: 14, height: 5, rx: 1.4 });
    add('rect', { x: 3, y: 11.5, width: 14, height: 5, rx: 1.4 });
    add('circle', { cx: 6.2, cy: 6, r: 0.9, fill: 'currentColor', stroke: 'none' });
    add('circle', { cx: 6.2, cy: 14, r: 0.9, fill: 'currentColor', stroke: 'none' });
    add('path', { d: 'M9.5 6h4.5M9.5 14h4.5' });
  } else {
    add('rect', { x: 2.8, y: 3.5, width: 14.4, height: 13, rx: 2 });
    add('path', { d: 'M5.2 11h2.1l1.6-4.2 2.2 6.2 1.6-3h2.1' });
  }
  return svg;
}

export function shortTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  } catch {
    return d.toISOString().slice(5, 16).replace('T', ' ');
  }
}

export function buildSpiceOwlEmbedUrl(baseUrl, { page = 'hosts', parentOrigin = '', tab = '', runId = '' } = {}) {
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
  const cleanPage = page === 'direct' ? 'direct' : normalizeSpiceOwlPage(page);
  parsed.hash = '#' + cleanPage;
  return parsed.href;
}

