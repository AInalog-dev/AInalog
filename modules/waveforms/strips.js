/**
 * Multi-Strip Professional Analog Waveform & Performance Metrics Viewer.
 *
 * Pure shared browser module (zero imports from apps/).
 * Renders stacked high-DPI oscilloscope strips with:
 * - Per-strip inline trace legend + live Cursor A exact numeric readout
 * - Synchronized Cursor A (click) & Cursor B (Shift+click) across all strips
 * - AC logarithmic Bode plots (Gain dB + Phase deg with annotated A0 / GBW / PM)
 * - TRAN step response (Vin / Vout / Vtail + SR / settling markers)
 * - DC transfer & ICMR sweep + DC operating-point transistor table (Id, gm, Vdsat, region)
 * - CMRR / PSRR & Input-referred Noise log-frequency strips
 * - Previous-iteration dashed comparison overlay (`comparePrev`)
 * - Live Cursor A back-annotation callback for the schematic HUD overlay
 */

import { niceTicks, logTicks, sampleAtTime } from './rendering.js';
import { observePanelDensity } from '../workspace/panel-density.js';
import {
  createDcAnnotateControl,
  createDcAnnotationConfig,
  extractDcAnnotationData,
  fmtEngUnit,
  fmtVoltageCompact,
  normalizeInstanceId,
} from './dc-annotation.js';

const STRIP_COLORS = ['#d62728', '#1d5fa7', '#0f7a54', '#b45309', '#7c3aed', '#0891b2'];
const DARK_TRACE_MAP = {
  '#d62728': '#f87171',
  '#1d5fa7': '#60a5fa',
  '#0f7a54': '#34d399',
  '#b45309': '#fbbf24',
  '#7c3aed': '#c084fc',
  '#0891b2': '#22d3ee',
};
function resolveTraceColor(hex, dark) {
  if (!dark) return hex;
  return DARK_TRACE_MAP[String(hex || '').toLowerCase()] || hex;
}

export function formatComparisonTag(label) {
  const raw = String(label || '').trim();
  if (!raw) return '上一版';
  const short = raw.replace(/\s*[（(].*$/, '').trim();
  return short || raw;
}

function tracesDiffer(currTrace, prevTrace, isLog = false) {
  const a = currTrace?.points;
  const b = prevTrace?.points;
  if (!Array.isArray(b) || !b.length) return false;
  if (!Array.isArray(a) || !a.length) return true;
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  for (const list of [a, b]) {
    for (const pt of list) {
      if (!Number.isFinite(pt?.[0]) || !Number.isFinite(pt?.[1])) continue;
      if (isLog && pt[0] <= 0) continue;
      const xv = isLog ? Math.log10(pt[0]) : pt[0];
      if (xv < xMin) xMin = xv;
      if (xv > xMax) xMax = xv;
      if (pt[1] < yMin) yMin = pt[1];
      if (pt[1] > yMax) yMax = pt[1];
    }
  }
  if (!Number.isFinite(xMin) || !Number.isFinite(yMin)) return false;
  const dx = (xMax - xMin) || 1;
  const dy = (yMax - yMin) || (Math.abs(yMax) * 0.1) || 1;
  const na = [];
  for (const pt of a) {
    if (!Number.isFinite(pt?.[0]) || !Number.isFinite(pt?.[1])) continue;
    if (isLog && pt[0] <= 0) continue;
    na.push([((isLog ? Math.log10(pt[0]) : pt[0]) - xMin) / dx, (pt[1] - yMin) / dy]);
  }
  if (!na.length) return true;
  // Two-pointer window distance in normalized [0,1]x[0,1] plot space:
  // ignores adaptive SPICE timestep jitter on identical stimuli (e.g. V(vinp))
  // while reliably catching any visibly distinct curve (>= 1% plot separation).
  const threshSq = 0.01 * 0.01;
  let cursor = 0;
  for (const pt of b) {
    if (!Number.isFinite(pt?.[0]) || !Number.isFinite(pt?.[1])) continue;
    if (isLog && pt[0] <= 0) continue;
    const bx = ((isLog ? Math.log10(pt[0]) : pt[0]) - xMin) / dx;
    const by = (pt[1] - yMin) / dy;
    while (cursor + 1 < na.length && na[cursor + 1][0] <= bx) cursor += 1;
    let bestSq = Infinity;
    for (let j = cursor; j >= 0 && (bx - na[j][0]) * (bx - na[j][0]) < bestSq; j -= 1) {
      const d = (bx - na[j][0]) ** 2 + (by - na[j][1]) ** 2;
      if (d < bestSq) bestSq = d;
    }
    for (let j = cursor + 1; j < na.length && (na[j][0] - bx) * (na[j][0] - bx) < bestSq; j += 1) {
      const d = (bx - na[j][0]) ** 2 + (by - na[j][1]) ** 2;
      if (d < bestSq) bestSq = d;
    }
    if (bestSq > threshSq) return true;
  }
  return false;
}

/**
 * Return previous-iteration comparison traces that actually differ visually from
 * the current strip traces (skipping identical stimulus waveforms like V(vinp)).
 */
export function visibleComparisonTraces(strip, prevStrip, { isLog = false } = {}) {
  if (!prevStrip?.traces?.length) return [];
  const currTraces = strip?.traces || [];
  const out = [];
  prevStrip.traces.forEach((tr, idx) => {
    if (!tr?.points?.length) return;
    const match = currTraces.find(c => (tr.id && c.id === tr.id) || (tr.label && c.label === tr.label)) || currTraces[idx] || null;
    if (match && !tracesDiffer(match, tr, isLog)) return;
    out.push({
      trace: tr,
      color: tr.color || match?.color || STRIP_COLORS[idx % STRIP_COLORS.length],
      unit: tr.unit || match?.unit || strip?.y_unit || '',
      label: tr.label || match?.label || tr.id || '',
    });
  });
  return out;
}

const SI_PREFIX_EXP = {
  f: -15,
  p: -12,
  n: -9,
  µ: -6,
  μ: -6,
  u: -6,
  m: -3,
  k: 3,
  K: 3,
  M: 6,
  G: 9,
  T: 12,
};
const SI_EXP_PREFIX = {
  '-15': 'f',
  '-12': 'p',
  '-9': 'n',
  '-6': 'µ',
  '-3': 'm',
  '0': '',
  '3': 'k',
  '6': 'M',
  '9': 'G',
  '12': 'T',
};
const SI_PREFIXED_UNIT_RE = /^([fpnµμumkKMGT])(V(?:\/(?:\u221aHz|sqrt\(Hz\)|µs|us|ns|ms|s))?|A(?:\/(?:\u221aHz|sqrt\(Hz\)))?|Hz|F|H|Ω|Ohm|ohm|S|s|W)$/;

export function fmtEng(value, unit = '', sig = 4) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (unit === 'dB' || unit === '°' || unit === 'deg' || unit === '%') {
    const u = unit === 'deg' ? '°' : unit;
    return `${value.toFixed(Math.abs(value) >= 100 ? 1 : 2)} ${u}`.trim();
  }
  if (value === 0) return unit ? `0 ${unit}` : '0';
  let baseUnit = unit;
  let unitExp = 0;
  const m = unit ? SI_PREFIXED_UNIT_RE.exec(unit) : null;
  if (m && Object.prototype.hasOwnProperty.call(SI_PREFIX_EXP, m[1])) {
    unitExp = SI_PREFIX_EXP[m[1]];
    baseUnit = m[2];
  }
  const absBase = Math.abs(value) * (10 ** unitExp);
  let exp = Math.max(-15, Math.min(12, Math.floor(Math.log10(absBase) / 3) * 3));
  let scaled = Number((value * (10 ** (unitExp - exp))).toPrecision(sig));
  if (Math.abs(scaled) >= 1000 && exp < 12) {
    exp += 3;
    scaled = Number((value * (10 ** (unitExp - exp))).toPrecision(sig));
  }
  const prefix = SI_EXP_PREFIX[exp] || '';
  return `${scaled}${prefix || baseUnit ? ' ' : ''}${prefix}${baseUnit}`;
}

export function fmtAxisTick(value, unit = '', isLog = false) {
  if (!Number.isFinite(value)) return '';
  if (isLog) {
    const exp = Math.round(Math.log10(Math.abs(value)));
    const labels = {
      0: '1', 1: '10', 2: '100', 3: '1k', 4: '10k', 5: '100k',
      6: '1M', 7: '10M', 8: '100M', 9: '1G', 10: '10G',
    };
    if (labels[exp]) return labels[exp] + (unit === 'Hz' ? '' : '');
    return fmtEng(value, '', 2);
  }
  if (unit === 'dB' || unit === '°') return `${Number(value.toFixed(1))}`;
  return fmtEng(value, '', 3);
}

/**
 * Sample a series at x (supports both linear and log-x interpolation).
 */
export function sampleSeries(points, x, isLog = false) {
  if (!Array.isArray(points) || !points.length || !Number.isFinite(x)) return null;
  if (!isLog) return sampleAtTime(points, x);
  if (x < points[0][0] || x > points[points.length - 1][0]) return null;
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (points[mid][0] <= x) lo = mid; else hi = mid;
  }
  const p = points[lo], q = points[hi];
  if (!p || !q) return null;
  const lx0 = Math.log10(Math.max(1e-30, p[0]));
  const lx1 = Math.log10(Math.max(1e-30, q[0]));
  const lx = Math.log10(Math.max(1e-30, x));
  const dx = lx1 - lx0;
  if (!(dx > 0)) return p[1];
  return p[1] + (q[1] - p[1]) * ((lx - lx0) / dx);
}

export function mountMultiStripView(container, {
  dataset = null,
  onCursorChange = null,
  onDcAnnotationChange = null,
  initialDcConfig = null,
  onViewChange = null,
  onToggleProbe = null,
  onOpenRawCatalog = null,
} = {}) {
  const doc = container.ownerDocument;
  const win = doc.defaultView || globalThis.window;
  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  const root = el('section', 'cd-ms-root');
  root.dataset.multiStrip = 'true';
  container.replaceChildren(root);

  let data = dataset;
  let activeViewId = dataset?.default_view || dataset?.views?.[0]?.id || '';
  let comparePrev = Boolean(dataset?.previous_iteration);
  let annotateSchematic = true;
  let dcData = extractDcAnnotationData(dataset);
  let dcConfig = initialDcConfig ? { ...initialDcConfig } : createDcAnnotationConfig('compact');
  let cursorA = null;
  let cursorB = null;
  let zoomX = null;
  let dragOverlay = null;
  let suppressNextClick = false;
  let plotMode = 'none';
  let probedNode = '';
  let probedDevice = '';
  let disposed = false;
  let densityMode = 'compact';
  let inspectorPref = null; // null = auto (open when expanded && width >= 840)
  const stripCanvases = [];
  let inspectorBody = null;
  let inspectorBtn = null;
  let clearBBtn = null;
  let resetZoomBtn = null;
  let vProbeBtn = null;
  let iProbeBtn = null;
  let dcControl = null;
  let stripsWrapEl = null;
  let bodyEl = null;
  let resizeObserver = null;
  let themeObserver = null;
  let densityObserver = null;
  const isDarkTheme = () => doc?.body?.dataset?.background === 'dark';

  function syncHorizontalLayout() {
    const dSize = densityObserver?.getSize?.() || { width: 0, height: 0 };
    const rw = dSize.width > 0 ? dSize.width : (root.clientWidth || 0);
    const rh = dSize.height > 0 ? dSize.height : (root.clientHeight || 0);
    // Use left rail whenever horizontal room >= 420px; fall back to compact top strip on tiny narrow panes.
    root.dataset.rail = (rw > 0 && rw < 420) ? 'top' : 'left';
    if (stripsWrapEl) {
      const stripCount = stripsWrapEl.children.length;
      const railW = root.dataset.rail === 'left' ? 140 : 0;
      const insW = root.dataset.inspector === 'open' ? 300 : 0;
      const bw = Math.max(0, rw - railW - insW);
      // In wide-and-short docked panes, place 2-strip views (e.g. AC Gain+Phase, CMRR/PSRR) side-by-side
      // to use horizontal space and double the vertical plot height; stack vertically when tall or narrow.
      const sideBySide = stripCount === 2 && bw >= 580 && (rh === 0 || rh < 340);
      stripsWrapEl.dataset.layout = sideBySide ? 'side-by-side' : 'stack';
    }
  }

  function isInspectorVisible() {
    if (densityMode !== 'expanded') return false;
    if (typeof inspectorPref === 'boolean') return inspectorPref;
    const w = root.clientWidth || densityObserver?.getSize?.()?.width || 0;
    return w === 0 || w >= 840;
  }

  function syncInspectorVisibility() {
    const open = isInspectorVisible();
    root.dataset.inspector = open ? 'open' : 'closed';
    if (inspectorBody) inspectorBody.hidden = !open;
    if (inspectorBtn) {
      inspectorBtn.classList.toggle('is-active', open);
      inspectorBtn.setAttribute('aria-pressed', String(open));
      inspectorBtn.textContent = open ? '收起详情' : '详情栏';
    }
    return open;
  }

  function emitDcAnnotation() {
    onDcAnnotationChange?.({
      data: dcData,
      config: { ...dcConfig },
    });
  }

  function activeView() {
    if (!data?.views?.length) return null;
    return data.views.find(v => v.id === activeViewId) || data.views[0];
  }

  function prevViewFor(viewId) {
    if (!comparePrev || !data?.previous_iteration?.views) return null;
    return data.previous_iteration.views.find(v => v.id === viewId) || null;
  }

  function defaultCursorFor(view) {
    if (!view) return null;
    if (Number.isFinite(view.default_cursor_x)) return view.default_cursor_x;
    const strip = view.strips?.[0];
    const pts = strip?.traces?.[0]?.points;
    if (!pts?.length) return null;
    return pts[Math.floor(pts.length * 0.45)][0];
  }

  function emitCursorAnnotation() {
    if (typeof onCursorChange !== 'function') return;
    const view = activeView();
    if (!annotateSchematic || !view) {
      onCursorChange(null);
      return;
    }
    if (view.kind === 'op' && data?.dc_nodes) {
      onCursorChange({
        label: 'DC 静态工作点',
        nodes: data.dc_nodes,
      });
      return;
    }
    const nodes = {};
    const x = cursorA ?? defaultCursorFor(view);
    if (Number.isFinite(x)) {
      for (const strip of view.strips || []) {
        for (const tr of strip.traces || []) {
          if (!tr.node) continue;
          const y = sampleSeries(tr.points, x, view.x_scale === 'log');
          if (y !== null) nodes[tr.node] = fmtEng(y, tr.unit || strip.y_unit || '', 4);
        }
      }
    }
    if (!Object.keys(nodes).length && data?.dc_nodes) {
      onCursorChange({ label: 'DC 节点电压', nodes: data.dc_nodes });
      return;
    }
    onCursorChange({
      label: `光标 A @ ${fmtEng(x, view.x_unit || '', 3)}`,
      x,
      viewId: view.id,
      nodes,
    });
  }

  const MAX_CANVAS_DIM = 8192;
  const MAX_CANVAS_AREA = 16_777_216;

  function drawStrip(canvas, strip, view, prevTraces = [], canvasWrap = null) {
    // Measure the layout-isolated wrapper (never the replaced <canvas> itself) so setting
    // HiDPI/Retina backing dimensions cannot feed back into CSS flex/grid sizing and exceed
    // Chromium's canvas buffer limit (which displays the broken-canvas [x_x] icon).
    const host = canvasWrap || (canvas.parentElement?.classList?.contains('cd-ms-canvas-wrap') ? canvas.parentElement : null);
    const hasRealBox = host && typeof host.clientWidth === 'number' && typeof host.clientHeight === 'number';
    if (hasRealBox && (host.clientWidth < 1 || host.clientHeight < 1)) return;
    const width = Math.max(1, Math.min(MAX_CANVAS_DIM, host?.clientWidth || canvas.clientWidth || 640));
    const height = Math.max(1, Math.min(MAX_CANVAS_DIM, host?.clientHeight || canvas.clientHeight || 112));
    let dpr = Math.max(1, Math.min(3, Number(win?.devicePixelRatio) || 1));
    if (width * dpr > MAX_CANVAS_DIM) dpr = Math.min(dpr, MAX_CANVAS_DIM / width);
    if (height * dpr > MAX_CANVAS_DIM) dpr = Math.min(dpr, MAX_CANVAS_DIM / height);
    const area = (width * dpr) * (height * dpr);
    if (area > MAX_CANVAS_AREA) dpr *= Math.sqrt(MAX_CANVAS_AREA / area);
    const pw = Math.max(1, Math.round(width * dpr));
    const ph = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    const c = canvas.getContext?.('2d');
    if (!c) return;
    c.setTransform(pw / width, 0, 0, ph / height, 0, 0);

    const isLog = view.x_scale === 'log';
    const isLogY = strip.y_scale === 'log';
    const compactH = height < 140;
    const wideUnitPad = (strip.y_unit || '').length >= 5 ? 8 : 0;
    const left = (compactH ? 48 : 54) + wideUnitPad;
    const right = Math.max(left + 30, width - 10);
    const top = compactH ? 5 : 8;
    const bottom = Math.max(top + 22, height - (compactH ? 17 : 20));
    const plotW = right - left;
    const plotH = bottom - top;

    const dark = isDarkTheme();
    const theme = dark ? {
      bg: '#141920',
      frame: '#293440',
      band: 'rgba(96, 165, 250, 0.09)',
      zero: '#3b4a5c',
      grid: '#1e2732',
      gridMinor: '#19212b',
      gridMajor: '#25303d',
      axis: '#94a3b8',
      unit: '#9fb0c2',
      refDefault: '#64748b',
      markerHalo: '#141920',
      markerBg: 'rgba(20, 25, 32, 0.92)',
      markerBorder: '#334152',
      markerText: '#e2e8f0',
      cursorA: '#60a5fa',
      cursorB: '#fbbf24',
    } : {
      bg: '#ffffff',
      frame: '#d8dee4',
      band: 'rgba(29, 95, 167, 0.045)',
      zero: '#cbd5e1',
      grid: '#edf1f5',
      gridMinor: '#f2f5f8',
      gridMajor: '#e5ebf1',
      axis: '#57606a',
      unit: '#656d76',
      refDefault: '#94a3b8',
      markerHalo: '#ffffff',
      markerBg: 'rgba(255, 255, 255, 0.92)',
      markerBorder: '#cbd5e1',
      markerText: '#1f2328',
      cursorA: '#2563eb',
      cursorB: '#d97706',
    };

    // Instrument plot surface
    c.fillStyle = theme.bg;
    c.fillRect(0, 0, width, height);

    // Compute X & Y domain across current + optional previous comparison traces
    let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
    const allTraces = [...(strip.traces || [])];
    if (prevTraces.length) allTraces.push(...prevTraces.map(item => item.trace));
    const clampRange = (Array.isArray(zoomX) && zoomX.length === 2 && zoomX[1] > zoomX[0])
      ? zoomX
      : (Array.isArray(view.x_range) && view.x_range.length === 2 && view.x_range[1] > view.x_range[0] ? view.x_range : null);
    for (const tr of allTraces) {
      for (const pt of tr.points || []) {
        if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
        if (isLog && pt[0] <= 0) continue;
        if (isLogY && pt[1] <= 0) continue;
        if (clampRange && (pt[0] < clampRange[0] || pt[0] > clampRange[1])) continue;
        if (pt[0] < xMin) xMin = pt[0];
        if (pt[0] > xMax) xMax = pt[0];
        if (pt[1] < yMin) yMin = pt[1];
        if (pt[1] > yMax) yMax = pt[1];
      }
    }
    if (clampRange) {
      xMin = clampRange[0];
      xMax = clampRange[1];
    }
    if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
      // Fallback to un-clamped Y domain if zoom window had no interior vertices
      for (const tr of allTraces) {
        for (const pt of tr.points || []) {
          if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
          if (isLog && pt[0] <= 0) continue;
          if (isLogY && pt[1] <= 0) continue;
          if (pt[1] < yMin) yMin = pt[1];
          if (pt[1] > yMax) yMax = pt[1];
        }
      }
    }
    if (!Number.isFinite(xMin) || !Number.isFinite(yMin)) return;
    if (Array.isArray(strip.y_range) && strip.y_range.length === 2) {
      if (!isLogY || (strip.y_range[0] > 0 && strip.y_range[1] > 0)) {
        yMin = Math.min(yMin, strip.y_range[0]);
        yMax = Math.max(yMax, strip.y_range[1]);
      }
    }
    let dYMin = yMin, dYMax = yMax;
    let dLYMin = 0, dLYMax = 1;
    if (isLogY) {
      const ly0 = Math.log10(Math.max(1e-30, yMin));
      const ly1 = Math.log10(Math.max(1e-30, yMax));
      const lySpan = (ly1 - ly0) || 1;
      const lyPad = lySpan * 0.1;
      dLYMin = ly0 - lyPad;
      dLYMax = ly1 + lyPad;
      dYMin = 10 ** dLYMin;
      dYMax = 10 ** dLYMax;
    } else {
      const ySpan = yMax - yMin;
      const yPad = (ySpan || Math.abs(yMax) * 0.12 || 1) * 0.12;
      dYMin = yMin - yPad;
      dYMax = yMax + yPad;
    }

    const lxMin = isLog ? Math.log10(Math.max(1e-30, xMin)) : xMin;
    const lxMax = isLog ? Math.log10(Math.max(1e-30, xMax)) : xMax;
    const xMap = vx => {
      const val = isLog ? Math.log10(Math.max(1e-30, vx)) : vx;
      return left + ((val - lxMin) / Math.max(1e-30, lxMax - lxMin)) * plotW;
    };
    const xInv = px => {
      const frac = Math.max(0, Math.min(1, (px - left) / Math.max(1, plotW)));
      const val = lxMin + frac * (lxMax - lxMin);
      return isLog ? (10 ** val) : val;
    };
    const yMap = vy => {
      if (isLogY) {
        const ly = Math.log10(Math.max(1e-30, vy));
        return bottom - ((ly - dLYMin) / Math.max(1e-30, dLYMax - dLYMin)) * plotH;
      }
      return bottom - ((vy - dYMin) / Math.max(1e-30, dYMax - dYMin)) * plotH;
    };

    canvas._xInv = xInv;
    canvas._plotBounds = { left, right };

    // Subtle plot box
    c.strokeStyle = theme.frame;
    c.lineWidth = 1;
    c.strokeRect(left + 0.5, top + 0.5, plotW - 1, plotH - 1);

    // Optional shaded regions (e.g., clock phase / settling window / passband)
    for (const band of strip.bands || []) {
      const bx0 = Math.max(left, Math.min(right, xMap(band.x0)));
      const bx1 = Math.max(left, Math.min(right, xMap(band.x1)));
      if (bx1 > bx0) {
        c.fillStyle = dark ? theme.band : (band.color || theme.band);
        c.fillRect(bx0, top + 1, bx1 - bx0, plotH - 2);
      }
    }

    // Active drag-to-zoom selection band
    if (dragOverlay && Number.isFinite(dragOverlay.px0) && Number.isFinite(dragOverlay.px1)) {
      const zx0 = Math.max(left + 1, Math.min(right - 1, Math.min(dragOverlay.px0, dragOverlay.px1)));
      const zx1 = Math.max(left + 1, Math.min(right - 1, Math.max(dragOverlay.px0, dragOverlay.px1)));
      if (zx1 - zx0 >= 3) {
        c.fillStyle = dark ? 'rgba(96, 165, 250, 0.16)' : 'rgba(23, 136, 104, 0.12)';
        c.fillRect(zx0, top + 1, zx1 - zx0, plotH - 2);
        c.strokeStyle = dark ? '#60a5fa' : '#178868';
        c.lineWidth = 1;
        c.strokeRect(zx0 + 0.5, top + 1, zx1 - zx0 - 1, plotH - 2);
      }
    }

    // Pre-measure top-left unit badge width so top Y-axis tick text never overlaps it (e.g. `nV/√Hz` vs `1 k`)
    let unitRightPx = 0;
    if (strip.y_unit) {
      c.font = '600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      unitRightPx = 6 + (c.measureText?.(strip.y_unit)?.width || (strip.y_unit.length * 6)) + 5;
    }

    // Horizontal Y gridlines & tabular ticks
    c.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    c.textAlign = 'right';
    c.textBaseline = 'middle';
    const collidesUnitTag = (py, tickTxt) => {
      if (!unitRightPx || py >= top + 16) return false;
      const tw = c.measureText?.(tickTxt)?.width || (tickTxt.length * 6);
      return (left - 6 - tw) < unitRightPx;
    };
    if (isLogY) {
      const { major, minor } = logTicks(dYMin, dYMax);
      c.strokeStyle = theme.gridMinor;
      c.lineWidth = 1;
      for (const mv of minor) {
        const py = Math.round(yMap(mv)) + 0.5;
        if (py <= top + 2 || py >= bottom - 2) continue;
        c.beginPath(); c.moveTo(left + 1, py); c.lineTo(right - 1, py); c.stroke();
      }
      let lastPy = Infinity;
      for (const yv of major) {
        const py = Math.round(yMap(yv)) + 0.5;
        if (py < top + 4 || py > bottom - 4) continue;
        c.strokeStyle = theme.gridMajor;
        c.lineWidth = 1;
        c.beginPath(); c.moveTo(left + 1, py); c.lineTo(right - 1, py); c.stroke();
        const tickTxt = fmtAxisTick(yv, '', true);
        if (Math.abs(lastPy - py) > 13 && !collidesUnitTag(py, tickTxt)) {
          c.fillStyle = theme.axis;
          c.fillText(tickTxt, left - 6, py);
          lastPy = py;
        }
      }
    } else {
      const yTicks = niceTicks(dYMin, dYMax, plotH < 84 ? 3 : 4);
      for (const yv of yTicks) {
        const py = Math.round(yMap(yv)) + 0.5;
        if (py < top + 4 || py > bottom - 4) continue;
        c.strokeStyle = yv === 0 ? theme.zero : theme.grid;
        c.lineWidth = 1;
        c.beginPath(); c.moveTo(left + 1, py); c.lineTo(right - 1, py); c.stroke();
        const tickTxt = fmtAxisTick(yv, strip.y_unit || '', false);
        if (!collidesUnitTag(py, tickTxt)) {
          c.fillStyle = theme.axis;
          c.fillText(tickTxt, left - 6, py);
        }
      }
    }

    // Unit tag top-left inside margin (just like reference image `V` / `dB`)
    if (strip.y_unit) {
      c.textAlign = 'left';
      c.textBaseline = 'top';
      c.fillStyle = theme.unit;
      c.font = '600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      c.fillText(strip.y_unit, 6, top + 2);
    }

    // Vertical X gridlines & bottom X ticks
    c.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    c.textAlign = 'center';
    c.textBaseline = 'top';
    if (isLog) {
      const { major, minor } = logTicks(xMin, xMax);
      c.strokeStyle = theme.gridMinor;
      c.lineWidth = 1;
      for (const mv of minor) {
        const px = Math.round(xMap(mv)) + 0.5;
        if (px <= left + 1 || px >= right - 1) continue;
        c.beginPath(); c.moveTo(px, top + 1); c.lineTo(px, bottom - 1); c.stroke();
      }
      let lastX = -Infinity;
      for (const xv of major) {
        const px = Math.round(xMap(xv)) + 0.5;
        if (px <= left + 1 || px >= right - 1) continue;
        c.strokeStyle = theme.gridMajor;
        c.beginPath(); c.moveTo(px, top + 1); c.lineTo(px, bottom - 1); c.stroke();
        const txt = fmtAxisTick(xv, view.x_unit || '', true);
        if (px - lastX > 32) {
          c.fillStyle = theme.axis;
          c.fillText(txt, px, bottom + 4);
          lastX = px;
        }
      }
    } else {
      const xTicks = niceTicks(xMin, xMax, plotW < 360 ? 4 : 6);
      let lastX = -Infinity;
      for (const xv of xTicks) {
        const px = Math.round(xMap(xv)) + 0.5;
        if (px < left + 1 || px > right - 1) continue;
        c.strokeStyle = theme.grid;
        c.beginPath(); c.moveTo(px, top + 1); c.lineTo(px, bottom - 1); c.stroke();
        const txt = fmtAxisTick(xv, view.x_unit || '', false);
        if (px - lastX > 40) {
          c.fillStyle = theme.axis;
          c.fillText(txt, Math.max(left + 16, Math.min(right - 16, px)), bottom + 4);
          lastX = px;
        }
      }
    }

    // X-axis unit label at bottom-left
    if (view.x_label) {
      c.textAlign = 'left';
      c.fillStyle = theme.unit;
      c.fillText(view.x_label, 6, bottom + 4);
    }

    // Clip inside plot box for reference lines, traces, markers, and cursors
    c.save();
    c.beginPath();
    c.rect(left + 1, top + 1, plotW - 2, plotH - 2);
    c.clip();

    // Reference threshold dashed lines (e.g. 0 dB, -180 deg)
    for (const ref of strip.ref_lines || []) {
      if (isLogY && ref.y <= 0) continue;
      const ry = Math.round(yMap(ref.y)) + 0.5;
      if (ry < top + 2 || ry > bottom - 2) continue;
      c.save();
      c.setLineDash([4, 4]);
      c.strokeStyle = resolveTraceColor(ref.color || theme.refDefault, dark);
      c.lineWidth = 1;
      c.beginPath(); c.moveTo(left + 1, ry); c.lineTo(right - 1, ry); c.stroke();
      if (ref.label) {
        c.fillStyle = resolveTraceColor(ref.color || '#64748b', dark);
        c.font = '600 9.5px ui-monospace, monospace';
        c.textAlign = 'right';
        c.textBaseline = 'bottom';
        c.fillText(ref.label, right - 6, ry - 2);
      }
      c.restore();
    }

    // Vertical reference dashed lines (e.g. UGBW, 1 MHz spot noise, t_settle)
    for (const vl of strip.v_lines || []) {
      if (!Number.isFinite(vl.x) || (isLog && vl.x <= 0)) continue;
      const vx = Math.round(xMap(vl.x)) + 0.5;
      if (vx < left + 2 || vx > right - 2) continue;
      const vColor = resolveTraceColor(vl.color || '#0f7a54', dark);
      c.save();
      c.setLineDash([4, 3]);
      c.strokeStyle = vColor;
      c.lineWidth = 1.1;
      c.beginPath(); c.moveTo(vx, top + 1); c.lineTo(vx, bottom - 1); c.stroke();
      c.setLineDash([]);
      if (vl.label) {
        c.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw = c.measureText(vl.label).width;
        const bx = Math.max(left + 4, Math.min(right - tw - 10, vx + 4));
        const by = top + 4;
        c.fillStyle = theme.markerBg;
        c.strokeStyle = theme.markerBorder;
        c.lineWidth = 1;
        c.fillRect(bx, by, tw + 7, 14);
        c.strokeRect(bx, by, tw + 7, 14);
        c.fillStyle = vColor;
        c.textAlign = 'left';
        c.textBaseline = 'middle';
        c.fillText(vl.label, bx + 3.5, by + 7);
      }
      c.restore();
    }

    // Previous-iteration comparison traces (crisp dashed overlay)
    if (prevTraces.length) {
      prevTraces.forEach(({ trace: tr, color }) => {
        if (!tr.points?.length) return;
        c.save();
        c.setLineDash([4, 3]);
        c.strokeStyle = resolveTraceColor(color, dark);
        c.globalAlpha = dark ? 0.56 : 0.48;
        c.lineWidth = 1.45;
        c.beginPath();
        tr.points.forEach((pt, pi) => {
          const px = xMap(pt[0]), py = yMap(pt[1]);
          if (pi === 0) c.moveTo(px, py); else c.lineTo(px, py);
        });
        c.stroke();
        c.restore();
      });
    }

    // Primary current traces
    (strip.traces || []).forEach((tr, idx) => {
      if (!tr.points?.length) return;
      const isProbed = Boolean(probedNode && tr.node && tr.node.toLowerCase() === probedNode.toLowerCase());
      const hasAnyProbed = Boolean(probedNode && (strip.traces || []).some(t => t.node && t.node.toLowerCase() === probedNode.toLowerCase()));
      c.save();
      c.strokeStyle = resolveTraceColor(tr.color || STRIP_COLORS[idx % STRIP_COLORS.length], dark);
      c.lineWidth = isProbed ? 2.8 : (hasAnyProbed ? 1.45 : 1.85);
      if (hasAnyProbed && !isProbed) c.globalAlpha = 0.52;
      c.lineJoin = 'round';
      c.lineCap = 'round';
      c.beginPath();
      let started = false;
      tr.points.forEach(pt => {
        if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) return;
        if (isLog && pt[0] <= 0) return;
        if (isLogY && pt[1] <= 0) return;
        const px = xMap(pt[0]), py = yMap(pt[1]);
        if (!started) { c.moveTo(px, py); started = true; } else c.lineTo(px, py);
      });
      c.stroke();
      c.restore();
    });

    // Annotated performance markers (e.g., UGBW, PM, SR+)
    for (const mk of strip.markers || []) {
      if (!Number.isFinite(mk.x) || !Number.isFinite(mk.y)) continue;
      if ((isLog && mk.x <= 0) || (isLogY && mk.y <= 0)) continue;
      const mx = xMap(mk.x), my = yMap(mk.y);
      if (mx < left || mx > right) continue;
      const mkColor = resolveTraceColor(mk.color || '#1d5fa7', dark);
      c.save();
      c.fillStyle = mkColor;
      c.strokeStyle = theme.markerHalo;
      c.lineWidth = 1.5;
      c.beginPath(); c.arc(mx, my, 3.5, 0, Math.PI * 2); c.fill(); c.stroke();
      if (mk.label) {
        c.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw = c.measureText(mk.label).width;
        const bx = Math.max(left + 4, Math.min(right - tw - 12, mx + 6));
        const by = Math.max(top + 4, Math.min(bottom - 18, my - 15));
        c.fillStyle = theme.markerBg;
        c.strokeStyle = theme.markerBorder;
        c.lineWidth = 1;
        c.fillRect(bx, by, tw + 8, 15);
        c.strokeRect(bx, by, tw + 8, 15);
        c.fillStyle = mkColor || theme.markerText;
        c.textAlign = 'left';
        c.textBaseline = 'middle';
        c.fillText(mk.label, bx + 4, by + 7.5);
      }
      c.restore();
    }

    // Synchronized Cursors A & B
    for (const [cxVal, color, tag] of [[cursorA, theme.cursorA, 'A'], [cursorB, theme.cursorB, 'B']]) {
      if (!Number.isFinite(cxVal)) continue;
      const cx = Math.round(xMap(cxVal)) + 0.5;
      if (cx < left || cx > right) continue;
      c.save();
      c.strokeStyle = color;
      c.lineWidth = 1.1;
      if (tag === 'B') c.setLineDash([3, 3]);
      c.beginPath(); c.moveTo(cx, top + 1); c.lineTo(cx, bottom - 1); c.stroke();
      c.setLineDash([]);
      // Draw subtle hollow intercept rings on dashed comparison traces
      for (const { trace: tr, color: trCol } of prevTraces) {
        const yv = sampleSeries(tr.points, cxVal, isLog);
        if (yv === null) continue;
        const py = yMap(yv);
        c.save();
        c.fillStyle = theme.markerHalo;
        c.strokeStyle = resolveTraceColor(trCol, dark);
        c.globalAlpha = 0.78;
        c.lineWidth = 1.3;
        c.beginPath(); c.arc(cx, py, 2.7, 0, Math.PI * 2); c.fill(); c.stroke();
        c.restore();
      }
      // Draw crisp intercept dots on each primary trace
      (strip.traces || []).forEach((tr, idx) => {
        const yv = sampleSeries(tr.points, cxVal, isLog);
        if (yv === null) return;
        const py = yMap(yv);
        c.fillStyle = resolveTraceColor(tr.color || STRIP_COLORS[idx % STRIP_COLORS.length], dark);
        c.strokeStyle = theme.markerHalo;
        c.lineWidth = 1.2;
        c.beginPath(); c.arc(cx, py, 3, 0, Math.PI * 2); c.fill(); c.stroke();
      });
      c.restore();
    }
    c.restore();
  }

  function exportActiveCsv() {
    const view = activeView();
    if (!view || !view.strips?.length) return;
    const rows = [];
    const header = [view.x_label || 'x'];
    const traces = [];
    for (const strip of view.strips) {
      for (const tr of strip.traces || []) {
        traces.push({ strip, tr });
        header.push(`${tr.label || tr.id} (${tr.unit || strip.y_unit || ''})`);
      }
    }
    rows.push(header.join(','));
    const refPts = traces[0]?.tr?.points || [];
    const isLog = view.x_scale === 'log';
    for (const [x] of refPts) {
      const cols = [String(x)];
      for (const { tr } of traces) {
        const y = sampleSeries(tr.points, x, isLog);
        cols.push(y === null ? '' : String(y));
      }
      rows.push(cols.join(','));
    }
    try {
      const blob = new Blob([rows.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = doc.createElement('a');
      a.href = url;
      a.download = `${data?.circuit_id || 'waveform'}-${view.id}.csv`;
      doc.body?.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch {}
  }

  function updateInspector(view, xA) {
    if (!inspectorBody || !syncInspectorVisibility()) return;
    inspectorBody.replaceChildren();
    const isLog = view?.x_scale === 'log';

    // Section 1: Exact Cursor A / B / Delta numeric table across all visible traces
    if (view && view.kind !== 'op' && Array.isArray(view.strips) && view.strips.length) {
      const sec = el('section', 'cd-ms-ins-sec');
      sec.append(el('h4', 'cd-ms-ins-title', '游标精确读数'));
      const tblWrap = el('div', 'cd-ms-ins-table-wrap');
      const tbl = doc.createElement('table');
      tbl.className = 'cd-ms-ins-table';
      const hdr = tbl.createTHead().insertRow();
      for (const h of ['信号', '光标 A', ...(Number.isFinite(cursorB) ? ['光标 B', 'ΔY'] : ['基准 v1'])]) {
        hdr.append(el('th', '', h));
      }
      const tb = tbl.createTBody();
      const prevView = prevViewFor(view.id);
      view.strips.forEach((strip, si) => {
        const prevStrip = prevView?.strips?.[si] || null;
        (strip.traces || []).forEach((tr, ti) => {
          const unit = tr.unit || strip.y_unit || '';
          const yA = Number.isFinite(xA) ? sampleSeries(tr.points, xA, isLog) : null;
          const trRow = tb.insertRow();
          const nameCell = trRow.insertCell();
          nameCell.className = 'cd-ms-ins-name';
          const dot = el('span', 'cd-ms-ins-dot');
          dot.style.background = tr.color || STRIP_COLORS[ti % STRIP_COLORS.length];
          nameCell.append(dot, doc.createTextNode(tr.label || tr.id));
          trRow.insertCell().textContent = fmtEng(yA, unit, 3);
          if (Number.isFinite(cursorB)) {
            const yB = sampleSeries(tr.points, cursorB, isLog);
            trRow.insertCell().textContent = fmtEng(yB, unit, 3);
            const dy = (yA !== null && yB !== null) ? (yB - yA) : null;
            trRow.insertCell().textContent = dy === null ? '—' : ((dy >= 0 ? '+' : '') + fmtEng(dy, unit, 3));
          } else {
            const pTr = prevStrip?.traces?.[ti];
            const yPrev = (pTr && Number.isFinite(xA)) ? sampleSeries(pTr.points, xA, isLog) : null;
            trRow.insertCell().textContent = yPrev === null ? '—' : fmtEng(yPrev, unit, 3);
          }
        });
      });
      tblWrap.append(tbl);
      sec.append(tblWrap);
      inspectorBody.append(sec);
    }

    // Section 2: Complete Spec Target & Iteration Comparison (3 crisp columns — never clips!)
    if (Array.isArray(data?.specs) && data.specs.length) {
      const sec = el('section', 'cd-ms-ins-sec');
      sec.append(el('h4', 'cd-ms-ins-title', '指标达标对照'));
      const tblWrap = el('div', 'cd-ms-ins-table-wrap');
      const tbl = doc.createElement('table');
      tbl.className = 'cd-ms-ins-table cd-ms-ins-spec-table';
      const hdr = tbl.createTHead().insertRow();
      for (const h of ['指标', '当前', '目标']) hdr.append(el('th', '', h));
      const tb = tbl.createTBody();
      for (const sp of data.specs) {
        const r = tb.insertRow();
        const nameCell = r.insertCell();
        nameCell.className = 'cd-ms-ins-name';
        nameCell.textContent = sp.label || '';
        const vCell = r.insertCell();
        const mainVal = el('div', 'cd-ms-ins-val' + (sp.pass === true ? ' is-sat' : sp.pass === false ? ' is-warn' : ''), sp.value || '—');
        vCell.append(mainVal);
        if (comparePrev && sp.prev) {
          const subText = sp.delta ? `v1 ${sp.prev} (${sp.delta})` : `v1 ${sp.prev}`;
          vCell.append(el('div', 'cd-ms-ins-sub', subText));
        }
        const tCell = r.insertCell();
        tCell.className = 'cd-ms-ins-target';
        tCell.textContent = sp.target || '—';
      }
      tblWrap.append(tbl);
      sec.append(tblWrap);
      inspectorBody.append(sec);
    }

    // Section 3: DC Operating Point quick summary when viewing AC/TRAN/Noise
    if (dcData?.devices?.length && view?.kind !== 'op') {
      const sec = el('section', 'cd-ms-ins-sec');
      const secHead = el('div', 'cd-ms-ins-head');
      secHead.append(el('h4', 'cd-ms-ins-title', '器件直流工作点'));
      const pinBtn = el(
        'button',
        'cd-ms-mini-pin' + (dcConfig.enabled ? ' is-active' : ''),
        dcConfig.enabled ? '已标注原理图 ✓' : '标注到原理图',
      );
      pinBtn.type = 'button';
      pinBtn.title = '一键切换原理图上的 Virtuoso DC 标注';
      pinBtn.onclick = () => {
        if (dcConfig.enabled) {
          dcConfig = { ...dcConfig, enabled: false, preset: 'off' };
        } else {
          dcConfig = createDcAnnotationConfig(dcConfig.preset && dcConfig.preset !== 'off' ? dcConfig.preset : 'compact');
        }
        dcControl?.setConfig(dcConfig);
        emitDcAnnotation();
        updateInspector(view, xA);
      };
      secHead.append(pinBtn);
      sec.append(secHead);
      const tblWrap = el('div', 'cd-ms-ins-table-wrap');
      const tbl = doc.createElement('table');
      tbl.className = 'cd-ms-ins-table';
      const hdr = tbl.createTHead().insertRow();
      for (const h of ['器件', 'Id(µA)', 'gm(µS)', 'gm/Id', '区']) hdr.append(el('th', '', h));
      const tb = tbl.createTBody();
      for (const dev of dcData.devices) {
        const r = tb.insertRow();
        const dCell = r.insertCell();
        dCell.className = 'cd-ms-ins-name';
        dCell.textContent = normalizeInstanceId(dev.id);
        dCell.title = dev.displayName + (dev.wl ? ` (${dev.wl})` : '');
        r.insertCell().textContent = Number.isFinite(dev.id_A) ? (dev.id_A * 1e6).toFixed(1) : '—';
        r.insertCell().textContent = Number.isFinite(dev.gm_S) ? (dev.gm_S * 1e6).toFixed(0) : '—';
        r.insertCell().textContent = Number.isFinite(dev.gm_over_id) ? dev.gm_over_id.toFixed(1) : '—';
        const reg = r.insertCell();
        reg.textContent = dev.region || '—';
        reg.className = dev.region === 'SAT' ? 'is-sat' : 'is-warn';
      }
      tblWrap.append(tbl);
      sec.append(tblWrap);
      inspectorBody.append(sec);
    }
  }

  function updateStripReadouts() {
    const view = activeView();
    if (!view) return;
    const isLog = view.x_scale === 'log';
    const xA = cursorA ?? defaultCursorFor(view);
    if (clearBBtn) clearBBtn.hidden = !Number.isFinite(cursorB);
    const cursorLine = root.querySelector('.cd-ms-cursor-line');
    if (cursorLine) {
      const parts = [];
      if (Number.isFinite(xA)) parts.push(`光标 A ${fmtEng(xA, view.x_unit || '', 4)} (单击)`);
      if (Number.isFinite(cursorB)) {
        const delta = isLog && xA > 0 && cursorB > 0
          ? `比值 ${(cursorB / xA).toFixed(3)}×`
          : `Δ = ${fmtEng(cursorB - xA, view.x_unit || '', 4)}`;
        parts.push(`B ${fmtEng(cursorB, view.x_unit || '', 4)} (Shift+单击) · ${delta}`);
      } else {
        parts.push('B — (Shift+单击)');
      }
      if (comparePrev && data?.previous_iteration?.label) {
        parts.push(`虚线: ${data.previous_iteration.label}`);
      }
      cursorLine.textContent = parts.join('   ');
    }

    for (const item of stripCanvases) {
      const { canvas, canvasWrap, strip, prevTraces, valueNodes, prevValueNodes } = item;
      (strip.traces || []).forEach((tr, idx) => {
        const node = valueNodes[idx];
        if (!node) return;
        const yv = Number.isFinite(xA) ? sampleSeries(tr.points, xA, isLog) : null;
        node.textContent = fmtEng(yv, tr.unit || strip.y_unit || '', 4);
      });
      prevTraces.forEach((pItem, idx) => {
        const node = prevValueNodes[idx];
        if (!node) return;
        const yv = Number.isFinite(xA) ? sampleSeries(pItem.trace.points, xA, isLog) : null;
        node.textContent = fmtEng(yv, pItem.unit, 4);
      });
      drawStrip(canvas, strip, view, prevTraces, canvasWrap);
    }
    updateInspector(view, xA);
  }

  function render() {
    if (disposed) return;
    stripCanvases.length = 0;
    stripsWrapEl = null;
    bodyEl = null;
    dcControl?.destroy?.();
    dcControl = null;
    root.replaceChildren();
    if (!data || !data.views?.length) {
      root.append(el('div', 'cd-ms-empty', '暂无已关联的仿真波形数据'));
      return;
    }

    const view = activeView();
    if (cursorA === null) cursorA = defaultCursorFor(view);

    // 1. Left Analysis Rail: vertical simulation view list + pinned DC annotation & expanded tools (saves full vertical plot height)
    const rail = el('aside', 'cd-ms-rail');
    rail.setAttribute('aria-label', '仿真分析列表');
    const tabs = el('div', 'cd-ms-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-orientation', 'vertical');
    for (const v of data.views) {
      const btn = el('button', 'cd-ms-tab' + (v.id === view.id ? ' is-active' : ''), v.label);
      btn.type = 'button';
      btn.dataset.viewId = v.id;
      btn.title = v.label;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(v.id === view.id));
      btn.onclick = () => {
        activeViewId = v.id;
        cursorA = defaultCursorFor(v);
        cursorB = null;
        zoomX = null;
        onViewChange?.(v.id);
        render();
        emitCursorAnnotation();
      };
      tabs.append(btn);
    }
    rail.append(tabs);

    const railFoot = el('div', 'cd-ms-rail-foot');

    // Virtuoso DC schematic annotation toggle + field menu (always accessible inside rail, zero top-bar height cost!)
    if (dcData) {
      dcControl = createDcAnnotateControl(doc, {
        hasData: Boolean(dcData),
        config: dcConfig,
        onChange: next => {
          dcConfig = next;
          emitDcAnnotation();
          updateInspector(activeView(), cursorA ?? defaultCursorFor(activeView()));
        },
      });
      railFoot.append(dcControl.element);
    }

    // Always-visible dashed baseline comparison toggle in left rail (works in both compact & expanded modes)
    if (data.previous_iteration) {
      const fullPrevLabel = data.previous_iteration.label || '上一版';
      const shortPrevLabel = formatComparisonTag(fullPrevLabel);
      const cmpBtn = el('button', 'cd-ms-cmp-btn' + (comparePrev ? ' is-active' : ''));
      cmpBtn.type = 'button';
      cmpBtn.dataset.action = 'toggle-compare';
      cmpBtn.setAttribute('aria-pressed', String(comparePrev));
      cmpBtn.title = `切换虚线对照：${fullPrevLabel}`;
      const cmpSwatch = el('span', 'cd-ms-swatch is-dashed');
      cmpSwatch.style.borderTopColor = comparePrev ? 'currentColor' : '#83979f';
      const cmpText = el('span', 'cd-ms-cmp-text', `${shortPrevLabel}：${comparePrev ? '开' : '关'}`);
      cmpBtn.append(cmpSwatch, cmpText);
      cmpBtn.onclick = () => { comparePrev = !comparePrev; render(); };
      railFoot.append(cmpBtn);
    }

    const toggles = el('div', 'cd-ms-toggles');
    const annLabel = el('label', 'cd-ms-check');
    const annInput = doc.createElement('input');
    annInput.type = 'checkbox';
    annInput.checked = annotateSchematic;
    annInput.onchange = () => { annotateSchematic = annInput.checked; emitCursorAnnotation(); };
    annLabel.append(annInput, doc.createTextNode('标注光标 A'));
    toggles.append(annLabel);

    const toolRow = el('div', 'cd-ms-tool-grid');
    if (typeof onToggleProbe === 'function') {
      vProbeBtn = el('button', 'cd-ms-tool-btn' + (plotMode === 'voltage' ? ' is-active' : ''), '电压探针');
      vProbeBtn.type = 'button';
      vProbeBtn.dataset.action = 'probe-voltage';
      vProbeBtn.title = '点击原理图节点查看 TRAN 电压波形（Esc 退出）';
      vProbeBtn.setAttribute('aria-pressed', String(plotMode === 'voltage'));
      vProbeBtn.onclick = () => onToggleProbe('voltage');

      iProbeBtn = el('button', 'cd-ms-tool-btn' + (plotMode === 'current' ? ' is-active' : ''), '电流探针');
      iProbeBtn.type = 'button';
      iProbeBtn.dataset.action = 'probe-current';
      iProbeBtn.title = '点击原理图器件查看电流与工作点（Esc 退出）';
      iProbeBtn.setAttribute('aria-pressed', String(plotMode === 'current'));
      iProbeBtn.onclick = () => onToggleProbe('current');

      toolRow.append(vProbeBtn, iProbeBtn);
    }

    clearBBtn = el('button', 'cd-ms-tool-btn', '清除 B');
    clearBBtn.type = 'button';
    clearBBtn.hidden = !Number.isFinite(cursorB);
    clearBBtn.onclick = () => { cursorB = null; updateStripReadouts(); };
    toolRow.append(clearBBtn);

    if (view.kind !== 'op') {
      const csvBtn = el('button', 'cd-ms-tool-btn', 'CSV');
      csvBtn.type = 'button';
      csvBtn.title = '导出当前波形视图为 CSV';
      csvBtn.onclick = () => exportActiveCsv();
      toolRow.append(csvBtn);
    }

    inspectorBtn = el('button', 'cd-ms-tool-btn', '详情栏');
    inspectorBtn.type = 'button';
    inspectorBtn.dataset.action = 'toggle-inspector';
    inspectorBtn.title = '展开或收起右侧详细测量与指标对照栏';
    inspectorBtn.onclick = () => {
      inspectorPref = !isInspectorVisible();
      syncInspectorVisibility();
      syncHorizontalLayout();
      updateStripReadouts();
    };
    toolRow.append(inspectorBtn);
    toggles.append(toolRow);

    if (data.provenance_badge) {
      toggles.append(el('span', 'cd-ms-prov', data.provenance_badge));
    }
    railFoot.append(toggles);
    rail.append(railFoot);
    root.append(rail);

    // 2. Main Area: Live Agent Stage Context Bar + Specs ribbon + Full-height Plots + Optional Right Inspector
    const mainCol = el('div', 'cd-ms-main');
    const stageInfo = data.agent_stage && typeof data.agent_stage === 'object' ? data.agent_stage : null;
    resetZoomBtn = null;
    if (stageInfo) {
      const bar = el('div', 'cd-ms-agent-bar');
      bar.dataset.stageMode = stageInfo.mode || 'debug';
      const isGallery = stageInfo.mode === 'gallery';
      const pill = el('span', 'cd-ms-agent-pill ' + (isGallery ? 'is-gallery' : 'is-debug'));
      const dot = el('span', 'cd-ms-agent-dot');
      pill.append(dot, doc.createTextNode(isGallery ? `AI 精选 · ${data.views.length} 组` : 'AI 实时排查'));

      const titleTxt = String(view.title || stageInfo.title || view.label || '').trim();
      const reasonTxt = String(view.focus_reason || stageInfo.focus_reason || '').trim();
      const summaryLine = reasonTxt && reasonTxt !== titleTxt ? `${titleTxt} — ${reasonTxt}` : (titleTxt || reasonTxt);
      const textEl = el('span', 'cd-ms-agent-text', summaryLine);
      textEl.title = summaryLine;

      const actionsEl = el('div', 'cd-ms-agent-actions');
      resetZoomBtn = el('button', 'cd-ms-agent-btn', '重置缩放');
      resetZoomBtn.type = 'button';
      resetZoomBtn.dataset.action = 'reset-zoom';
      resetZoomBtn.hidden = !zoomX;
      resetZoomBtn.onclick = () => {
        zoomX = null;
        if (resetZoomBtn) resetZoomBtn.hidden = true;
        updateStripReadouts();
      };
      actionsEl.append(resetZoomBtn);

      const rawRunId = view.run_id || data.primary_run_id || stageInfo.primary_run_id || '';
      if (typeof onOpenRawCatalog === 'function' && rawRunId) {
        const rawBtn = el('button', 'cd-ms-agent-btn is-primary', '全部原始信号');
        rawBtn.type = 'button';
        rawBtn.dataset.action = 'open-raw-catalog';
        rawBtn.title = `切到 ${rawRunId} 的完整原始信号目录与原理图探针`;
        rawBtn.onclick = () => onOpenRawCatalog(rawRunId);
        actionsEl.append(rawBtn);
      }
      bar.append(pill, textEl, actionsEl);
      mainCol.append(bar);
    }
    if (Array.isArray(data.specs) && data.specs.length) {
      const specsBar = el('div', 'cd-ms-specs');
      for (const sp of data.specs) {
        const chip = el('div', 'cd-ms-spec' + (sp.pass === true ? ' is-pass' : sp.pass === false ? ' is-warn' : ''));
        chip.title = sp.target ? `目标: ${sp.target}${sp.prev ? ` · 上一版: ${sp.prev}` : ''}` : '';
        chip.append(
          el('span', 'cd-ms-spec-k', sp.label),
          el('strong', 'cd-ms-spec-v', sp.value),
        );
        if (comparePrev && sp.delta) {
          chip.append(el('span', 'cd-ms-spec-d', sp.delta));
        }
        specsBar.append(chip);
      }
      mainCol.append(specsBar);
    }

    // 3. View Body: compact = pure full-height waveforms (side-by-side when wide); expanded = plots + collapsible right inspector
    const workspace = el('div', 'cd-ms-workspace');
    const body = el('div', 'cd-ms-body');
    bodyEl = body;
    inspectorBody = el('aside', 'cd-ms-inspector');
    inspectorBody.setAttribute('aria-label', '详细测量与器件工作点');
    syncInspectorVisibility();

    if (view.kind === 'op' && Array.isArray(view.rows)) {
      const tableWrap = el('div', 'cd-ms-op-wrap');
      const table = doc.createElement('table');
      table.className = 'cd-ms-op-table';
      const thead = table.createTHead().insertRow();
      for (const h of ['器件', '类型', 'W / L', 'Id (µA)', 'gm (µS)', 'gm/Id', 'Vgs (V)', 'Vds (V)', 'Vdsat (V)', 'ΔV 裕度', 'ro', 'A0 (dB)', '工作区']) {
        thead.append(el('th', '', h));
      }
      const tbody = table.createTBody();
      const devList = dcData?.devices || [];
      view.rows.forEach((row, idx) => {
        const dev = devList[idx];
        const tr = tbody.insertRow();
        const rowDevId = normalizeInstanceId(row.device || dev?.id || '');
        if (probedDevice && rowDevId && rowDevId.toLowerCase() === probedDevice.toLowerCase()) {
          tr.className = 'is-probed';
        }
        const cells = [
          row.device,
          row.type,
          row.wl,
          row.id_uA,
          row.gm_uS,
          Number.isFinite(dev?.gm_over_id) ? dev.gm_over_id.toFixed(1) : '—',
          row.vgs,
          row.vds,
          row.vdsat,
          Number.isFinite(dev?.vmargin_V) ? fmtVoltageCompact(dev.vmargin_V) : '—',
          Number.isFinite(dev?.ro_ohm) ? fmtEngUnit(dev.ro_ohm, 'Ω', 3) : '—',
          Number.isFinite(dev?.intrinsic_gain_db) ? dev.intrinsic_gain_db.toFixed(1) : '—',
          row.region,
        ];
        cells.forEach((val, ci) => {
          const td = tr.insertCell();
          td.textContent = String(val ?? '—');
          if (ci === 12) td.className = row.region === 'SAT' ? 'is-sat' : 'is-warn';
          if (ci === 9 && dev?.lowMargin) td.className = 'is-warn';
        });
      });
      tableWrap.append(table);
      if (view.note) tableWrap.append(el('p', 'cd-ms-note', view.note));
      body.append(tableWrap);
      workspace.append(body, inspectorBody);
      mainCol.append(workspace);
      root.append(mainCol);
      syncHorizontalLayout();
      updateInspector(view, cursorA);
      emitCursorAnnotation();
      return;
    }

    // Cursor summary bar (shown in expanded mode)
    const cursorLine = el('div', 'cd-ms-cursor-line', '');
    body.append(cursorLine);

    const prevView = prevViewFor(view.id);
    const fullPrevLabel = data.previous_iteration?.label || '';
    const prevTag = formatComparisonTag(fullPrevLabel);
    const stripsWrap = el('div', 'cd-ms-strips');
    stripsWrapEl = stripsWrap;
    (view.strips || []).forEach((strip, si) => {
      const prevStrip = prevView?.strips?.[si] || null;
      const prevTraces = visibleComparisonTraces(strip, prevStrip, { isLog: view.x_scale === 'log' });
      const stripEl = el('div', 'cd-ms-strip');

      // Inline strip header: colored solid + dashed comparison legends + live Cursor A exact values
      const head = el('div', 'cd-ms-strip-head');
      const valueNodes = [];
      const prevValueNodes = [];
      const multiTrace = (strip.traces || []).length > 1;
      const dark = isDarkTheme();
      (strip.traces || []).forEach((tr, ti) => {
        const color = resolveTraceColor(tr.color || STRIP_COLORS[ti % STRIP_COLORS.length], dark);
        const isProbed = Boolean(probedNode && tr.node && tr.node.toLowerCase() === probedNode.toLowerCase());
        const leg = el('span', 'cd-ms-legend-item' + (isProbed ? ' is-probed' : ''));
        const swatch = el('span', 'cd-ms-swatch');
        swatch.style.background = color;
        const nameSpan = el('span', 'cd-ms-tr-name', isProbed ? `★ ${tr.label}` : tr.label);
        const valSpan = el('span', 'cd-ms-tr-val', '—');
        valueNodes.push(valSpan);
        leg.append(swatch, nameSpan, valSpan);
        head.append(leg);
      });
      prevTraces.forEach((pItem) => {
        const leg = el('span', 'cd-ms-legend-item is-dashed');
        leg.dataset.comparison = 'previous';
        leg.title = fullPrevLabel ? `虚线对照：${fullPrevLabel}` : `虚线对照：${prevTag}`;
        const swatch = el('span', 'cd-ms-swatch is-dashed');
        swatch.style.borderTopColor = resolveTraceColor(pItem.color, dark);
        const labelText = multiTrace && pItem.label ? `${pItem.label} (${prevTag})` : prevTag;
        const nameSpan = el('span', 'cd-ms-tr-name', labelText);
        const valSpan = el('span', 'cd-ms-tr-val', '—');
        prevValueNodes.push(valSpan);
        leg.append(swatch, nameSpan, valSpan);
        head.append(leg);
      });
      if (strip.subtitle) {
        head.append(el('span', 'cd-ms-strip-sub', strip.subtitle));
      }
      stripEl.append(head);

      const canvasWrap = el('div', 'cd-ms-canvas-wrap');
      const canvas = doc.createElement('canvas');
      canvas.className = 'cd-ms-canvas';
      canvas.setAttribute('aria-label', strip.title || view.label);
      canvas.addEventListener('click', event => {
        if (suppressNextClick) { suppressNextClick = false; return; }
        if (!canvas._xInv || !canvas._plotBounds) return;
        const rect = canvas.getBoundingClientRect();
        const px = event.clientX - rect.left;
        if (px < canvas._plotBounds.left || px > canvas._plotBounds.right) return;
        const xVal = canvas._xInv(px);
        if (event.shiftKey) cursorB = xVal;
        else cursorA = xVal;
        updateStripReadouts();
        emitCursorAnnotation();
      });
      canvas.addEventListener('dblclick', () => {
        if (!zoomX) return;
        zoomX = null;
        if (resetZoomBtn) resetZoomBtn.hidden = true;
        updateStripReadouts();
      });
      canvas.addEventListener('pointerdown', event => {
        if (event.button !== 0 || event.shiftKey || !canvas._xInv || !canvas._plotBounds) return;
        const rect = canvas.getBoundingClientRect();
        const startPx = event.clientX - rect.left;
        if (startPx < canvas._plotBounds.left || startPx > canvas._plotBounds.right) return;
        const startX = canvas._xInv(startPx);
        let moved = false;
        const onMove = mv => {
          const curPx = mv.clientX - rect.left;
          if (!moved && Math.abs(curPx - startPx) >= 8) moved = true;
          if (!moved) return;
          dragOverlay = { px0: startPx, px1: curPx };
          updateStripReadouts();
        };
        const onUp = up => {
          win?.removeEventListener?.('pointermove', onMove);
          win?.removeEventListener?.('pointerup', onUp);
          win?.removeEventListener?.('pointercancel', onUp);
          const endPx = up.clientX - rect.left;
          dragOverlay = null;
          if (moved && Math.abs(endPx - startPx) >= 10 && canvas._xInv) {
            const endX = canvas._xInv(Math.max(canvas._plotBounds.left, Math.min(canvas._plotBounds.right, endPx)));
            const lo = Math.min(startX, endX);
            const hi = Math.max(startX, endX);
            if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) {
              zoomX = [lo, hi];
              if (resetZoomBtn) resetZoomBtn.hidden = false;
              suppressNextClick = true;
            }
          }
          updateStripReadouts();
        };
        win?.addEventListener?.('pointermove', onMove);
        win?.addEventListener?.('pointerup', onUp);
        win?.addEventListener?.('pointercancel', onUp);
      });
      canvasWrap.append(canvas);
      stripEl.append(canvasWrap);
      stripsWrap.append(stripEl);
      stripCanvases.push({ canvas, canvasWrap, strip, prevTraces, valueNodes, prevValueNodes });
    });

    body.append(stripsWrap);
    workspace.append(body, inspectorBody);
    mainCol.append(workspace);
    root.append(mainCol);

    syncHorizontalLayout();
    updateStripReadouts();
    emitCursorAnnotation();
  }

  let resizeRaf = 0;
  const scheduleResizePaint = () => {
    if (disposed) return;
    const raf = win?.requestAnimationFrame || globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') {
      syncInspectorVisibility();
      syncHorizontalLayout();
      updateStripReadouts();
      return;
    }
    if (resizeRaf) return;
    resizeRaf = raf(() => {
      resizeRaf = 0;
      if (disposed) return;
      syncInspectorVisibility();
      syncHorizontalLayout();
      updateStripReadouts();
    });
  };

  const densityTarget = container.closest?.('.studio-panel-waveforms') || container;
  densityObserver = observePanelDensity(densityTarget, {
    target: root,
    thresholds: 'waveforms',
    onChange(next) {
      if (densityMode !== next) {
        densityMode = next;
        syncInspectorVisibility();
        syncHorizontalLayout();
        updateStripReadouts();
      }
    },
  });
  densityMode = densityObserver.getMode();

  const ResizeObs = win?.ResizeObserver || globalThis.ResizeObserver;
  if (typeof ResizeObs === 'function') {
    try {
      resizeObserver = new ResizeObs(() => {
        scheduleResizePaint();
      });
      resizeObserver.observe(root);
    } catch {}
  }

  const MutObs = win?.MutationObserver || globalThis.MutationObserver;
  if (typeof MutObs === 'function' && doc?.body) {
    try {
      themeObserver = new MutObs(() => {
        if (!disposed) render();
      });
      themeObserver.observe(doc.body, { attributes: true, attributeFilter: ['data-background'] });
    } catch {}
  }

  render();
  emitDcAnnotation();

  return Object.freeze({
    setDataset(nextData, { viewId = null, compare = null } = {}) {
      data = nextData;
      const extracted = extractDcAnnotationData(nextData);
      if (extracted || !nextData?.agent_stage) dcData = extracted;
      if (viewId) activeViewId = viewId;
      else if (nextData?.agent_stage && nextData?.default_view && nextData?.views?.some(v => v.id === nextData.default_view)) {
        activeViewId = nextData.default_view;
      } else if (!data?.views?.some(v => v.id === activeViewId)) {
        activeViewId = data?.default_view || data?.views?.[0]?.id || '';
      }
      if (typeof compare === 'boolean') comparePrev = compare;
      cursorA = null;
      cursorB = null;
      zoomX = null;
      render();
      emitDcAnnotation();
    },
    setDcData(nextDc) {
      if (!nextDc) return;
      dcData = nextDc;
      render();
      emitDcAnnotation();
    },
    setDcConfig(nextConfig) {
      if (!nextConfig) return;
      dcConfig = { ...dcConfig, ...nextConfig };
      dcControl?.setConfig(dcConfig);
      emitDcAnnotation();
      updateInspector(activeView(), cursorA ?? defaultCursorFor(activeView()));
    },
    getDcConfig: () => ({ ...dcConfig }),
    setView(viewId, { compare = null } = {}) {
      if (typeof compare === 'boolean') comparePrev = compare;
      if (viewId && data?.views?.some(v => v.id === viewId)) {
        activeViewId = viewId;
        cursorA = null;
        cursorB = null;
        render();
      }
    },
    setCompare(enabled) {
      comparePrev = Boolean(enabled);
      render();
    },
    setDcConfig(nextCfg) {
      if (!nextCfg) return;
      dcConfig = { ...dcConfig, ...nextCfg };
      dcControl?.setConfig?.(dcConfig);
      const view = activeView();
      const x = cursorA ?? defaultCursorFor(view);
      updateInspector(view, x);
    },
    setPlotMode(nextMode) {
      plotMode = nextMode === 'voltage' || nextMode === 'current' ? nextMode : 'none';
      if (vProbeBtn) {
        vProbeBtn.classList.toggle('is-active', plotMode === 'voltage');
        vProbeBtn.setAttribute('aria-pressed', String(plotMode === 'voltage'));
      }
      if (iProbeBtn) {
        iProbeBtn.classList.toggle('is-active', plotMode === 'current');
        iProbeBtn.setAttribute('aria-pressed', String(plotMode === 'current'));
      }
    },
    probeNode(nodeName) {
      const target = String(nodeName || '').trim();
      if (!target || !data?.views?.length) return { ok: false, reason: '当前无可用波形视图。' };
      const targetLow = target.toLowerCase();
      const tranView = data.views.find(v => v.id === 'tran_step' || v.id === 'tran' || /tran/i.test(v.id)) || data.views.find(v => v.kind !== 'op');
      const availableTranNodes = [];
      let matchedTrace = null;
      if (tranView) {
        for (const strip of tranView.strips || []) {
          for (const tr of strip.traces || []) {
            if (!tr.node) continue;
            availableTranNodes.push(tr.node);
            if (tr.node.toLowerCase() === targetLow) matchedTrace = { strip, trace: tr };
          }
        }
      }
      if (matchedTrace && tranView) {
        probedNode = matchedTrace.trace.node;
        probedDevice = '';
        activeViewId = tranView.id;
        render();
        onViewChange?.(tranView.id);
        const x = cursorA ?? defaultCursorFor(tranView);
        const y = Number.isFinite(x) ? sampleSeries(matchedTrace.trace.points, x, tranView.x_scale === 'log') : null;
        return {
          ok: true,
          mode: 'tran',
          viewId: tranView.id,
          node: matchedTrace.trace.node,
          label: matchedTrace.trace.label,
          value: y !== null ? fmtEng(y, matchedTrace.trace.unit || matchedTrace.strip.y_unit || 'V', 4) : null,
          cursorX: Number.isFinite(x) ? fmtEng(x, tranView.x_unit || 's', 3) : null,
        };
      }
      const dcEntry = Object.entries(data.dc_nodes || {}).find(([k]) => k.toLowerCase() === targetLow);
      return {
        ok: false,
        node: target,
        dcValue: dcEntry ? dcEntry[1] : null,
        availableTranNodes,
      };
    },
    probeDevice(deviceName) {
      const target = normalizeInstanceId(deviceName || '');
      if (!target || !data?.views?.length) return { ok: false, reason: '当前无可用器件工作点数据。' };
      const opView = data.views.find(v => v.kind === 'op' && Array.isArray(v.rows));
      if (!opView) return { ok: false, reason: '当前视图不含器件电流/工作点表。' };
      const row = opView.rows.find(r => normalizeInstanceId(r.device || '').toLowerCase() === target.toLowerCase());
      if (!row) {
        return {
          ok: false,
          device: target,
          availableDevices: opView.rows.map(r => normalizeInstanceId(r.device || '')).filter(Boolean),
        };
      }
      probedDevice = normalizeInstanceId(row.device || target);
      probedNode = '';
      activeViewId = opView.id;
      render();
      onViewChange?.(opView.id);
      return {
        ok: true,
        mode: 'dc_op',
        viewId: opView.id,
        device: probedDevice,
        row,
      };
    },
    clearProbe() {
      probedNode = '';
      probedDevice = '';
      render();
    },
    getProbeState: () => ({ plotMode, probedNode, probedDevice }),
    setDensityForTest(width, height) {
      const next = densityObserver?.setSizeForTest?.(width, height) || densityMode;
      syncHorizontalLayout();
      return next;
    },
    getDensity: () => densityMode,
    getActiveViewId: () => activeViewId,
    paint: () => updateStripReadouts(),
    destroy() {
      disposed = true;
      if (resizeRaf) {
        const caf = win?.cancelAnimationFrame || globalThis.cancelAnimationFrame;
        caf?.(resizeRaf);
        resizeRaf = 0;
      }
      dcControl?.destroy?.();
      dcControl = null;
      densityObserver?.destroy?.();
      densityObserver = null;
      resizeObserver?.disconnect?.();
      resizeObserver = null;
      themeObserver?.disconnect?.();
      themeObserver = null;
      root.remove();
    },
  });
}
