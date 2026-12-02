/** Shared constants, status labels, nav icons, and embed URL builder for SpiceOwl simulation panel. */

export const SVG_NS = 'http://www.w3.org/2000/svg';

export const SPICEOWL_PAGES = [
  { id: 'quickstart', label: '首页与 SSH', short: '连接' },
  { id: 'hosts', label: '服务器池', short: '服务器' },
  { id: 'direct', label: 'Agent 仿真', short: '仿真' },
  { id: 'overview', label: '总览与报告', short: '总览' },
];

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

