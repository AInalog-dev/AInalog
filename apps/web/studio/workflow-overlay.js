/**
 * Top-center Live AI Status Ticker + Non-Blocking Translucent Floating Train-Route Workflow Overlay.
 *
 * - Mounted in the empty center of the AInalog top bar (`#studio-ai-ticker`).
 * - Clicking either the top-center ticker OR the AI panel's history icon toggles a
 *   frosted-glass floating train-route overlay over the workbench that:
 *     1. Clearly separates Major Design Stations (circuit revisions / sim iterations with
 *        unmet-spec rationale, topology/sizing changes, and measured metrics) and Minor Stops.
 *     2. Stays translucent so schematics & waveforms behind it remain visible.
 *     3. Never blocks operations outside the floating panel and only closes when toggled again.
 */

import { buildTrainRouteTimeline, buildSchematicGroupedTimeline } from '../../../modules/workspace/live-sync.js';

const TRANSPARENCY_STORAGE_KEY = 'ainalog.workflow-overlay.transparency.v1';
const SIZE_STORAGE_KEY = 'ainalog.workflow-overlay.size.v1';
const DEFAULT_TRANSPARENCY = 18;
const MIN_TRANSPARENCY = 0;
const MAX_TRANSPARENCY = 95;
const MIN_OVERLAY_WIDTH = 360;
const MIN_OVERLAY_HEIGHT = 200;
const BOTTOM_FOLLOW_THRESHOLD_PX = 40;

export function clampOverlaySize(size = {}, viewport = {}) {
  const vw = Math.max(320, Number(viewport.width) || 1280);
  const vh = Math.max(260, Number(viewport.height) || 800);
  const maxW = Math.max(280, vw - 16);
  const minW = Math.min(MIN_OVERLAY_WIDTH, maxW);
  const maxH = Math.max(180, vh - 56);
  const minH = Math.min(MIN_OVERLAY_HEIGHT, maxH);
  const rawW = size?.width === null || size?.width === undefined || size?.width === '' ? NaN : Number(size.width);
  const rawH = size?.height === null || size?.height === undefined || size?.height === '' ? NaN : Number(size.height);
  return {
    width: Number.isFinite(rawW) && rawW > 0 ? Math.round(Math.max(minW, Math.min(maxW, rawW))) : null,
    height: Number.isFinite(rawH) && rawH > 0 ? Math.round(Math.max(minH, Math.min(maxH, rawH))) : null,
  };
}

export function computeOverlayGlassVars(transparencyPercent = DEFAULT_TRANSPARENCY) {
  const raw = Number(transparencyPercent);
  const transparency = Number.isFinite(raw)
    ? Math.max(MIN_TRANSPARENCY, Math.min(MAX_TRANSPARENCY, Math.round(raw)))
    : DEFAULT_TRANSPARENCY;
  const density = (100 - transparency) / 100;
  // Default to readable frosted ceramic glass (~18% transparency), while still allowing users to drag
  // up to 90-95% ultra-sheer mode (0px blur) when inspecting fine schematic wires directly underneath.
  const blurPx = transparency >= 90
    ? 0
    : Number((((90 - transparency) / 90) ** 1.15 * 10).toFixed(1));
  return {
    transparency,
    '--wf-bg-alpha': (density * 0.94).toFixed(3),
    '--wf-head-alpha': Math.min(0.97, density * 0.95 + 0.08).toFixed(3),
    '--wf-card-alpha': Math.min(0.94, density * 0.88 + 0.04).toFixed(3),
    '--wf-card-active-alpha': Math.min(0.96, density * 0.92 + 0.05).toFixed(3),
    '--wf-callout-alpha': Math.min(0.95, density * 0.88 + 0.06).toFixed(3),
    '--wf-chip-alpha': Math.min(0.95, density * 0.86 + 0.10).toFixed(3),
    '--wf-border-alpha': (0.18 + density * 0.26).toFixed(3),
    '--wf-blur': `${blurPx}px`,
  };
}

function setCssVar(el, name, value) {
  if (!el?.style) return;
  if (typeof el.style.setProperty === 'function') el.style.setProperty(name, value);
  else el.style[name] = value;
}

const STATION_STATUS_META = Object.freeze({
  in_progress: { label: '进行中', cls: 'is-running', icon: '●' },
  iterating: { label: '迭代调优', cls: 'is-iterating', icon: '◐' },
  pass: { label: '指标达标', cls: 'is-pass', icon: '✓' },
  done: { label: '仿真就绪', cls: 'is-done', icon: '✓' },
  fail: { label: '待继续优化', cls: 'is-fail', icon: '!' },
});

function formatShortClock(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

function createConflictCard(doc, { pendingConflict, liveSync, notify } = {}) {
  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const conflict = el('div', 'cd-wf-conflict');
  const titleHint = pendingConflict?.title ? `（${pendingConflict.title}）` : '';
  conflict.append(el('span', 'cd-wf-conflict-msg', `检测到未保存的手动原理图修改，是否应用 AI 最新更改${titleHint}？`));
  const acts = el('div', 'cd-wf-conflict-acts');
  const applyBtn = el('button', 'cd-wf-btn is-primary', '应用 AI 修改');
  applyBtn.type = 'button';
  applyBtn.dataset.action = 'apply-workflow-conflict';
  applyBtn.onclick = () => {
    const applied = liveSync.applyPendingConflict();
    if (applied) notify?.(`已应用 AI 修改：${applied.title || '原理图更新'}`);
  };
  const skipBtn = el('button', 'cd-wf-btn', '保留手动修改');
  skipBtn.type = 'button';
  skipBtn.dataset.action = 'dismiss-workflow-conflict';
  skipBtn.onclick = () => {
    liveSync.dismissPendingConflict();
    notify?.('已保留你的未保存修改。');
  };
  acts.append(applyBtn, skipBtn);
  conflict.append(acts);
  return { conflict, applyBtn };
}

function renderSingleTimelineContent(target, {
  doc,
  timeline,
  liveSync = null,
  onSelectStep = null,
  onSelectStation = null,
} = {}) {
  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const stations = Array.isArray(timeline?.stations) ? timeline.stations : [];
  const activeStationId = timeline?.activeStation?.id || '';
  if (!stations.length) return;

  // 1. Horizontal Metro / Train Arrival Mini Route Strip (click a station stop to scroll directly to it)
  const routeStrip = el('div', 'cd-wf-route-strip');
  routeStrip.setAttribute('role', 'navigation');
  routeStrip.setAttribute('aria-label', '设计版本站点总览');
  const cardRefs = new Map();

  stations.forEach((st, idx) => {
    const meta = STATION_STATUS_META[st.status] || STATION_STATUS_META.done;
    const isCurrent = st.id === activeStationId;
    if (idx > 0) {
      routeStrip.append(el('span', `cd-wf-route-rail ${st.status === 'pass' || st.status === 'done' ? 'is-passed' : ''}`, ''));
    }
    const stopBtn = el('button', `cd-wf-route-stop ${meta.cls}${isCurrent ? ' is-current' : ''}`);
    stopBtn.type = 'button';
    stopBtn.dataset.stationId = st.id;
    stopBtn.title = `${st.version} · ${st.title}（${meta.label}）`;
    const dot = el('span', `cd-wf-route-dot ${meta.cls}${isCurrent ? ' is-current' : ''}`, isCurrent ? '' : meta.icon);
    const lbl = el('span', 'cd-wf-route-lbl', st.version);
    stopBtn.append(dot, lbl);
    stopBtn.onclick = () => {
      onSelectStation?.(st, idx, stations.length);
      const targetCard = cardRefs.get(st.id);
      if (targetCard && typeof targetCard.scrollIntoView === 'function') {
        targetCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      if (st.seq != null) {
        liveSync?.selectStep?.(st.seq);
        onSelectStep?.(st);
      }
    };
    routeStrip.append(stopBtn);
  });
  target.append(routeStrip);

  // 2. Vertical Train-Station Timeline (chronological top-to-bottom from v1 -> current arriving station)
  const track = el('ol', 'cd-wf-track');
  for (const st of stations) {
    const meta = STATION_STATUS_META[st.status] || STATION_STATUS_META.done;
    const isCurrent = st.id === activeStationId;
    const li = el('li', `cd-wf-station ${meta.cls}${isCurrent ? ' is-current' : ''}`);
    li.dataset.stationId = st.id;
    cardRefs.set(st.id, li);

    const railCol = el('div', 'cd-wf-rail-col');
    const nodeRing = el('span', `cd-wf-node-ring ${meta.cls}${isCurrent ? ' is-current' : ''}`, meta.icon);
    const railLine = el('span', 'cd-wf-rail-line');
    railCol.append(nodeRing, railLine);

    const card = el('div', 'cd-wf-station-card');
    const head = el('div', 'cd-wf-station-head');
    head.append(
      el('span', 'cd-wf-version', st.version),
      el('strong', 'cd-wf-station-title', st.title),
      el('span', `cd-wf-status-pill ${meta.cls}`, isCurrent && st.status === 'in_progress' ? '当前阶段 · 进行中' : meta.label),
    );
    if (st.runId || st.ts) {
      const subMeta = el('div', 'cd-wf-station-meta');
      if (st.runId) subMeta.append(el('span', 'cd-wf-run-chip', `Run · ${st.runId}`));
      const clk = formatShortClock(st.ts);
      if (clk) subMeta.append(el('span', 'cd-wf-time', clk));
      card.append(head, subMeta);
    } else {
      card.append(head);
    }

    if (st.reasonUnmet) {
      const box = el('div', 'cd-wf-callout is-reason');
      box.append(el('span', 'cd-wf-callout-lbl', '未达标 / 触发原因'), el('span', 'cd-wf-callout-txt', st.reasonUnmet));
      card.append(box);
    }
    if (st.circuitChanges) {
      const box = el('div', 'cd-wf-callout is-change');
      box.append(el('span', 'cd-wf-callout-lbl', '结构 / 尺寸修改'), el('span', 'cd-wf-callout-txt', st.circuitChanges));
      card.append(box);
    }
    const metricEntries = Object.entries(st.metrics || {});
    if (metricEntries.length) {
      const mRow = el('div', 'cd-wf-metrics');
      for (const [k, v] of metricEntries.slice(0, 10)) {
        const chip = el('span', 'cd-wf-metric-chip');
        chip.append(el('span', 'cd-wf-metric-k', k), el('strong', 'cd-wf-metric-v', String(v)));
        mRow.append(chip);
      }
      card.append(mRow);
    }

    if (st.minorSteps.length) {
      const minorList = el('ul', 'cd-wf-minors');
      for (const m of st.minorSteps) {
        const mLi = el('li', `cd-wf-minor${m.active ? ' is-active' : ''}`);
        const btn = el('button', 'cd-wf-minor-btn');
        btn.type = 'button';
        btn.dataset.action = 'select-codesign-step';
        if (m.seq != null) btn.dataset.seq = String(m.seq);
        btn.onclick = () => {
          if (m.seq != null) {
            liveSync?.selectStep?.(m.seq);
            onSelectStep?.(m);
          }
        };
        btn.title = m.detail ? `${m.title} — ${m.detail}` : m.title;
        btn.append(
          el('span', `cd-wf-minor-dot${m.active ? ' is-active' : ''}`, ''),
          el('span', `cd-wf-minor-kind is-${m.kind}`, m.kindLabel),
          el('span', 'cd-wf-minor-title', m.title),
        );
        const dupOfChange = m.detail && st.circuitChanges && m.detail.trim() === st.circuitChanges.trim();
        const dupOfMetrics = m.detail && m.kind === 'sim_run_done' && metricEntries.length > 0;
        if (m.detail && !dupOfChange && !dupOfMetrics && !m.title.includes(m.detail)) {
          btn.append(el('span', 'cd-wf-minor-detail', m.detail));
        }
        mLi.append(btn);
        minorList.append(mLi);
      }
      card.append(minorList);
    }

    li.append(railCol, card);
    track.append(li);
  }
  target.append(track);
}

export function renderTrainRouteBody(container, {
  doc,
  timeline,
  grouped = null,
  expandedGroups = null,
  onToggleGroup = null,
  libLabel = '',
  liveSync = null,
  pendingConflict = null,
  skipConflictBanner = false,
  notify = null,
  onSelectStep = null,
  onSelectStation = null,
} = {}) {
  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  container.replaceChildren();

  if (pendingConflict && liveSync && !skipConflictBanner) {
    const { conflict } = createConflictCard(doc, { pendingConflict, liveSync, notify });
    container.append(conflict);
  }

  // Multi-schematic library view: previous schematics collapse cleanly into single-line foldable bars,
  // while the currently active schematic stays expanded for distraction-free focus.
  if (grouped && grouped.hasMultipleSchematics) {
    const groupsWrap = el('div', 'cd-wf-schem-groups');
    for (const group of grouped.groups) {
      if (!group.isActive && group.totalStations === 0) continue;
      const hasOverride = expandedGroups instanceof Map && expandedGroups.has(group.key);
      const isExpanded = hasOverride ? Boolean(expandedGroups.get(group.key)) : !group.collapsedByDefault;
      const section = el(
        'section',
        `cd-wf-schem-group${group.isActive ? ' is-active' : ''}${isExpanded ? ' is-expanded' : ' is-collapsed'}`,
      );
      section.dataset.schematicKey = group.key;

      const headBtn = el('button', `cd-wf-schem-head${group.isActive ? ' is-active' : ''}`);
      headBtn.type = 'button';
      headBtn.dataset.action = 'toggle-schematic-group';
      headBtn.dataset.schematicKey = group.key;
      headBtn.setAttribute('aria-expanded', String(isExpanded));
      headBtn.title = isExpanded
        ? `点击收起「${group.label}」协同轨迹`
        : `点击展开查看「${group.label}」历史协同轨迹`;
      headBtn.onclick = () => onToggleGroup?.(group.key, !isExpanded);

      headBtn.append(
        el('span', 'cd-wf-schem-chevron', isExpanded ? '▾' : '▸'),
        el('span', `cd-wf-schem-tag${group.isActive ? ' is-active' : ''}`, group.isActive ? '当前原理图' : '历史原理图'),
        el('strong', 'cd-wf-schem-name', group.label),
        el(
          'span',
          'cd-wf-schem-summary',
          group.totalStations > 0
            ? `${group.totalStations} 阶段 · ${group.totalMinorSteps} 步`
            : '暂无步骤',
        ),
      );
      if (group.latestStation) {
        const meta = STATION_STATUS_META[group.latestStatus] || STATION_STATUS_META.done;
        headBtn.append(
          el('span', `cd-wf-status-pill ${meta.cls}`, `${group.latestVersion} · ${meta.label}`),
        );
      }
      headBtn.append(el('span', 'cd-wf-schem-toggle-lbl', isExpanded ? '收起' : '展开'));
      section.append(headBtn);

      if (isExpanded) {
        const gBody = el('div', 'cd-wf-schem-body');
        if (group.totalStations > 0) {
          renderSingleTimelineContent(gBody, {
            doc,
            timeline: group.timeline,
            liveSync,
            onSelectStep,
            onSelectStation: group.isActive ? onSelectStation : null,
          });
        } else {
          gBody.append(
            el(
              'p',
              'cd-wf-schem-empty',
              `当前原理图（${group.label}）暂无协同步骤；同库之前的原理图轨迹已自动收起，点击上方折叠条可随时展开查看。`,
            ),
          );
        }
        section.append(gBody);
      }
      groupsWrap.append(section);
    }
    container.append(groupsWrap);
    return;
  }

  const effectiveTimeline = grouped?.activeGroup?.timeline || timeline;
  const stations = Array.isArray(effectiveTimeline?.stations) ? effectiveTimeline.stations : [];

  if (!stations.length) {
    const empty = el('div', 'cd-wf-empty');
    empty.append(
      el('strong', '', libLabel ? `「${libLabel}」设计迭代记录已就绪` : '设计迭代记录已就绪'),
      el('p', '', '每个项目库独立保存设计迭代记录：切换或新建其他库会自动隔离，切回本库自动恢复；同一库内切换新原理图时，旧原理图记录会自动折叠收起。'),
    );
    container.append(empty);
    return;
  }

  renderSingleTimelineContent(container, {
    doc,
    timeline: effectiveTimeline,
    liveSync,
    onSelectStep,
    onSelectStation,
  });
}

export function mountWorkflowOverlay({
  doc = globalThis.document,
  win = doc?.defaultView || globalThis.window,
  liveSync = null,
  notify = null,
} = {}) {
  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  // 1. Top-center live dynamic ticker slot & pill (mounted into empty center of top header bar)
  const tickerSlot = el('div', 'studio-ai-ticker-slot');
  tickerSlot.id = 'studio-ai-ticker-slot';

  const ticker = el('button', 'studio-ai-ticker');
  ticker.id = 'studio-ai-ticker';
  ticker.type = 'button';
  ticker.setAttribute('aria-expanded', 'false');
  ticker.setAttribute('aria-controls', 'studio-workflow-overlay');
  ticker.title = '点击展开 / 收起设计迭代记录（悬浮窗口不遮挡画布操作）';

  const tickerDot = el('span', 'studio-ai-ticker-dot', '');
  const tickerMajor = el('span', 'studio-ai-ticker-major', 'AI 协同轨迹');
  const tickerSep = el('span', 'studio-ai-ticker-sep', '›');
  const tickerMinor = el('span', 'studio-ai-ticker-minor', '待命中');
  const tickerCount = el('span', 'studio-ai-ticker-count', '');
  tickerCount.hidden = true;
  ticker.append(tickerDot, tickerMajor, tickerSep, tickerMinor, tickerCount);
  tickerSlot.append(ticker);

  const menubar = doc.getElementById?.('menubar');
  const toolbar = doc.getElementById?.('studio-toolbar');
  if (toolbar && toolbar.parentNode) {
    toolbar.parentNode.insertBefore(tickerSlot, toolbar);
  } else if (menubar && menubar.parentNode) {
    menubar.parentNode.insertBefore(tickerSlot, menubar.nextSibling);
  } else {
    doc.body?.append(tickerSlot);
  }

  // 2. Non-blocking translucent floating train-route overlay (only closes on explicit toggle)
  const overlay = el('section', 'cd-wf-overlay');
  overlay.id = 'studio-workflow-overlay';
  overlay.setAttribute('role', 'region');
  overlay.setAttribute('aria-label', '设计迭代与仿真记录');
  overlay.hidden = true;

  const head = el('header', 'cd-wf-overlay-head');
  const headLeft = el('div', 'cd-wf-overlay-head-left');
  const headDot = el('span', 'cd-wf-live-dot', '');
  const headTitle = el('strong', 'cd-wf-overlay-title', '设计迭代记录');
  const headLibPill = el('span', 'cd-wf-lib-pill', '');
  headLibPill.hidden = true;
  const headBadge = el('span', 'cd-wf-overlay-badge', '可拖动 · 不阻塞画布');
  headLeft.append(headDot, headTitle, headLibPill, headBadge);

  const headRight = el('div', 'cd-wf-overlay-head-right');

  const alphaCtrl = el('label', 'cd-wf-alpha-ctrl');
  alphaCtrl.title = '拖动调整悬浮窗透明度（0% 实底 ～ 95% 极透）';
  const alphaLbl = el('span', 'cd-wf-alpha-lbl', '透明度');
  const alphaRange = doc.createElement('input');
  alphaRange.className = 'cd-wf-alpha-range';
  alphaRange.type = 'range';
  alphaRange.min = String(MIN_TRANSPARENCY);
  alphaRange.max = String(MAX_TRANSPARENCY);
  alphaRange.step = '1';
  alphaRange.dataset.action = 'workflow-overlay-transparency';
  alphaRange.setAttribute('aria-label', '悬浮窗透明度');
  const alphaVal = el('span', 'cd-wf-alpha-val', `${DEFAULT_TRANSPARENCY}%`);
  alphaCtrl.append(alphaLbl, alphaRange, alphaVal);

  const closeBtn = el('button', 'cd-wf-close-btn', '收起');
  closeBtn.type = 'button';
  closeBtn.dataset.action = 'close-workflow-overlay';
  closeBtn.title = '收起协同轨迹窗口';
  headRight.append(alphaCtrl, closeBtn);
  head.append(headLeft, headRight);

  // Pinned non-scrolling conflict banner slot right below the header (never scrolled out of sight)
  const conflictSlot = el('div', 'cd-wf-conflict-slot');
  conflictSlot.hidden = true;

  const body = el('div', 'cd-wf-overlay-body');

  // Floating jump-to-latest pill shown only when the user scrolls up away from the bottom
  const jumpLatestBtn = el('button', 'cd-wf-jump-latest', '↓ 回到最新进度');
  jumpLatestBtn.type = 'button';
  jumpLatestBtn.dataset.action = 'jump-workflow-latest';
  jumpLatestBtn.hidden = true;

  // Interactive edge & corner resize handles for adjusting width and height freely
  const RESIZE_SPECS = [
    ['e', '拖动调整轨迹窗口宽度'],
    ['w', '拖动调整轨迹窗口宽度'],
    ['s', '拖动调整轨迹窗口高度'],
    ['se', '拖动调整轨迹窗口宽高（双击恢复默认尺寸）'],
    ['sw', '拖动调整轨迹窗口宽高（双击恢复默认尺寸）'],
  ];
  const resizeHandles = RESIZE_SPECS.map(([dir, tip]) => {
    const h = el('div', `cd-wf-resize-handle is-${dir}`);
    h.dataset.action = 'resize-workflow-overlay';
    h.dataset.resizeDir = dir;
    h.title = tip;
    h.setAttribute('aria-hidden', 'true');
    return h;
  });

  overlay.append(head, conflictSlot, body, jumpLatestBtn, ...resizeHandles);
  doc.body?.append(overlay);

  let transparency = DEFAULT_TRANSPARENCY;
  try {
    const saved = win?.localStorage?.getItem?.(TRANSPARENCY_STORAGE_KEY);
    if (saved !== null && saved !== undefined && saved !== '') {
      const parsed = Number(saved);
      if (Number.isFinite(parsed)) {
        transparency = Math.max(MIN_TRANSPARENCY, Math.min(MAX_TRANSPARENCY, Math.round(parsed)));
      }
    }
  } catch {}

  function applyTransparency(nextValue, { persist = true } = {}) {
    const vars = computeOverlayGlassVars(nextValue);
    transparency = vars.transparency;
    overlay.dataset.transparency = String(transparency);
    alphaRange.value = String(transparency);
    alphaVal.textContent = `${transparency}%`;
    for (const [key, val] of Object.entries(vars)) {
      if (key.startsWith('--')) setCssVar(overlay, key, val);
    }
    if (persist) {
      try { win?.localStorage?.setItem?.(TRANSPARENCY_STORAGE_KEY, String(transparency)); } catch {}
    }
    return transparency;
  }

  applyTransparency(transparency, { persist: false });
  alphaRange.addEventListener('input', () => applyTransparency(alphaRange.value, { persist: true }));
  alphaRange.addEventListener('change', () => applyTransparency(alphaRange.value, { persist: true }));
  alphaCtrl.addEventListener('pointerdown', (e) => e.stopPropagation?.());
  alphaRange.addEventListener('pointerdown', (e) => e.stopPropagation?.());

  // Drag handle on overlay header so user can park the transparent panel anywhere over the workbench
  let dragging = false;
  let resizing = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let origLeft = 0;
  let origTop = 0;
  let hasCustomPos = false;

  const onPointerMove = (e) => {
    if (!dragging) return;
    const dx = e.clientX - dragStartX;
    const dy = e.clientY - dragStartY;
    const vw = win?.innerWidth || 1280;
    const vh = win?.innerHeight || 800;
    const rect = overlay.getBoundingClientRect();
    const nextLeft = Math.max(8, Math.min(vw - Math.min(rect.width || 420, vw - 16) - 8, origLeft + dx));
    const nextTop = Math.max(42, Math.min(vh - 72, origTop + dy));
    overlay.style.left = `${Math.round(nextLeft)}px`;
    overlay.style.top = `${Math.round(nextTop)}px`;
    overlay.style.transform = 'none';
    hasCustomPos = true;
  };
  const onPointerUp = () => {
    if (!dragging) return;
    dragging = false;
    overlay.classList.remove('is-dragging');
    win?.removeEventListener?.('pointermove', onPointerMove);
    win?.removeEventListener?.('pointerup', onPointerUp);
    win?.removeEventListener?.('pointercancel', onPointerUp);
  };
  head.addEventListener('pointerdown', (e) => {
    if (resizing) return;
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target?.closest?.('button, input, label, .cd-wf-alpha-ctrl')) return;
    const rect = overlay.getBoundingClientRect();
    dragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    origLeft = rect.left;
    origTop = rect.top;
    overlay.classList.add('is-dragging');
    win?.addEventListener?.('pointermove', onPointerMove);
    win?.addEventListener?.('pointerup', onPointerUp);
    win?.addEventListener?.('pointercancel', onPointerUp);
  });

  let open = false;
  let aiStatus = { running: false, agentName: 'AI', label: '' };
  let liveSnap = liveSync?.getState?.() || { steps: [], activeStepSeq: null, pendingConflict: null };
  let lastScopeLibKey = String(liveSnap?.libKey || liveSnap?.projectKey || 'default');
  let lastScopeSchematicKey = String(liveSnap?.schematicKey || '');
  /** @type {Map<string, Map<string, boolean>>} */
  const manualFoldOverrides = new Map();
  let lastBodySig = '';
  let lastConflictKey = '';
  let conflictApplyBtn = null;
  let followBottom = true;
  let hasUnseenUpdate = false;
  let programmaticScroll = false;
  let scrollRafId = 0;
  let pulseTimer = null;
  const openListeners = new Set();

  function getLibFoldMap(libKey) {
    const key = String(libKey || 'default');
    let map = manualFoldOverrides.get(key);
    if (!map) {
      map = new Map();
      manualFoldOverrides.set(key, map);
    }
    return map;
  }

  function syncScopeTransitions(snap) {
    const nextLibKey = String(snap?.libKey || snap?.projectKey || 'default');
    const nextSchemKey = String(snap?.schematicKey || '');
    if (nextLibKey !== lastScopeLibKey) {
      lastScopeLibKey = nextLibKey;
      lastScopeSchematicKey = nextSchemKey;
      followBottom = true;
      hasUnseenUpdate = false;
      lastBodySig = '';
      return;
    }
    if (nextSchemKey !== lastScopeSchematicKey) {
      // Switching to another schematic inside the SAME lib: auto-collapse previous schematic(s)
      // and auto-expand the newly opened schematic cleanly.
      const foldMap = getLibFoldMap(nextLibKey);
      if (lastScopeSchematicKey) foldMap.delete(lastScopeSchematicKey);
      if (nextSchemKey) foldMap.delete(nextSchemKey);
      lastScopeSchematicKey = nextSchemKey;
      followBottom = true;
      hasUnseenUpdate = false;
      lastBodySig = '';
    }
  }

  function emitOpenChange() {
    for (const fn of openListeners) {
      try { fn(open); } catch {}
    }
  }

  function isNearBottom() {
    const sh = Number(body.scrollHeight) || 0;
    const ch = Number(body.clientHeight) || 0;
    const st = Number(body.scrollTop) || 0;
    if (sh <= ch + 2) return true;
    return (sh - st - ch) <= BOTTOM_FOLLOW_THRESHOLD_PX;
  }

  function updateJumpButton() {
    const sh = Number(body.scrollHeight) || 0;
    const ch = Number(body.clientHeight) || 0;
    const canScroll = sh > ch + BOTTOM_FOLLOW_THRESHOLD_PX;
    const show = open && !followBottom && (canScroll || hasUnseenUpdate);
    jumpLatestBtn.hidden = !show;
    jumpLatestBtn.classList.toggle('has-new', hasUnseenUpdate);
    jumpLatestBtn.textContent = hasUnseenUpdate ? '↓ 有新进度 · 回到底部' : '↓ 回到最新进度';
  }

  function snapToBottom() {
    if (!open || !followBottom) return;
    programmaticScroll = true;
    body.scrollTop = Number(body.scrollHeight) || 0;
    const strip = body.querySelector?.('.cd-wf-schem-group.is-active .cd-wf-route-strip')
      || body.children?.find?.(c => c?.classList?.contains?.('cd-wf-route-strip'))
      || null;
    if (strip && typeof strip.scrollWidth === 'number') {
      strip.scrollLeft = strip.scrollWidth;
    }
    programmaticScroll = false;
  }

  function scheduleSnapToBottom() {
    snapToBottom();
    if (typeof win?.requestAnimationFrame === 'function') {
      if (scrollRafId && typeof win.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(scrollRafId);
      }
      scrollRafId = win.requestAnimationFrame(() => {
        scrollRafId = 0;
        snapToBottom();
        updateJumpButton();
      });
    }
  }

  body.addEventListener('scroll', () => {
    if (programmaticScroll) return;
    const near = isNearBottom();
    followBottom = near;
    if (near) hasUnseenUpdate = false;
    updateJumpButton();
  });

  jumpLatestBtn.onclick = () => {
    followBottom = true;
    hasUnseenUpdate = false;
    scheduleSnapToBottom();
    updateJumpButton();
  };

  // Resizable width & height (edge & corner handles + localStorage persistence + viewport clamping)
  let customWidth = null;
  let customHeight = null;
  let resizeDir = '';
  let resizeStartX = 0;
  let resizeStartY = 0;
  let resizeOrigLeft = 0;
  let resizeOrigTop = 0;
  let resizeOrigWidth = 0;
  let resizeOrigHeight = 0;

  function applySize(nextSize = {}, { persist = true } = {}) {
    const vw = win?.innerWidth || 1280;
    const vh = win?.innerHeight || 800;
    const merged = {
      width: nextSize.width === undefined ? customWidth : nextSize.width,
      height: nextSize.height === undefined ? customHeight : nextSize.height,
    };
    const clamped = clampOverlaySize(merged, { width: vw, height: vh });
    customWidth = clamped.width;
    customHeight = clamped.height;
    overlay.style.width = customWidth !== null ? `${customWidth}px` : '';
    if (customHeight !== null) {
      overlay.style.height = `${customHeight}px`;
      overlay.style.maxHeight = `${Math.max(180, vh - 56)}px`;
      overlay.classList.add('has-custom-height');
    } else {
      overlay.style.height = '';
      overlay.style.maxHeight = '';
      overlay.classList.remove('has-custom-height');
    }
    if (persist) {
      try {
        if (customWidth === null && customHeight === null) {
          win?.localStorage?.removeItem?.(SIZE_STORAGE_KEY);
        } else {
          win?.localStorage?.setItem?.(
            SIZE_STORAGE_KEY,
            JSON.stringify({ width: customWidth, height: customHeight }),
          );
        }
      } catch {}
    }
    if (open) {
      if (followBottom) scheduleSnapToBottom();
      updateJumpButton();
    }
    return { width: customWidth, height: customHeight };
  }

  try {
    const savedSize = win?.localStorage?.getItem?.(SIZE_STORAGE_KEY);
    if (savedSize) {
      const parsed = JSON.parse(savedSize);
      if (parsed && typeof parsed === 'object') {
        applySize(parsed, { persist: false });
      }
    }
  } catch {}

  const onResizeMove = (e) => {
    if (!resizing) return;
    const dx = e.clientX - resizeStartX;
    const dy = e.clientY - resizeStartY;
    const vw = win?.innerWidth || 1280;
    const vh = win?.innerHeight || 800;
    const maxW = Math.max(280, vw - 16);
    const minW = Math.min(MIN_OVERLAY_WIDTH, maxW);
    const maxH = Math.max(180, vh - 56);
    const minH = Math.min(MIN_OVERLAY_HEIGHT, maxH);
    const patch = {};

    if (resizeDir.includes('e')) {
      const availW = Math.max(minW, Math.min(maxW, vw - resizeOrigLeft - 8));
      patch.width = Math.max(minW, Math.min(availW, resizeOrigWidth + dx));
    } else if (resizeDir.includes('w')) {
      const origRight = resizeOrigLeft + resizeOrigWidth;
      const availW = Math.max(minW, Math.min(maxW, origRight - 8));
      const nextW = Math.round(Math.max(minW, Math.min(availW, resizeOrigWidth - dx)));
      const nextLeft = Math.max(8, Math.round(origRight - nextW));
      overlay.style.left = `${nextLeft}px`;
      patch.width = nextW;
    }

    if (resizeDir.includes('s')) {
      const availH = Math.max(minH, Math.min(maxH, vh - resizeOrigTop - 8));
      patch.height = Math.max(minH, Math.min(availH, resizeOrigHeight + dy));
    }

    applySize(patch, { persist: false });
  };

  const onResizeUp = () => {
    if (!resizing) return;
    resizing = false;
    resizeDir = '';
    overlay.classList.remove('is-resizing');
    win?.removeEventListener?.('pointermove', onResizeMove);
    win?.removeEventListener?.('pointerup', onResizeUp);
    win?.removeEventListener?.('pointercancel', onResizeUp);
    applySize({}, { persist: true });
  };

  for (const handle of resizeHandles) {
    const dir = handle.dataset.resizeDir || 'se';
    handle.addEventListener('pointerdown', (e) => {
      if (dragging) return;
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault?.();
      e.stopPropagation?.();
      const rect = overlay.getBoundingClientRect();
      resizing = true;
      resizeDir = dir;
      resizeStartX = e.clientX;
      resizeStartY = e.clientY;
      resizeOrigLeft = rect.left;
      resizeOrigTop = rect.top;
      resizeOrigWidth = rect.width || customWidth || 720;
      resizeOrigHeight = rect.height || customHeight || 420;
      // Pin pixel coordinates before resizing so centered translateX(-50%) never shifts the opposite edge
      overlay.style.left = `${Math.round(resizeOrigLeft)}px`;
      overlay.style.top = `${Math.round(resizeOrigTop)}px`;
      overlay.style.transform = 'none';
      hasCustomPos = true;
      overlay.classList.add('is-resizing');
      win?.addEventListener?.('pointermove', onResizeMove);
      win?.addEventListener?.('pointerup', onResizeUp);
      win?.addEventListener?.('pointercancel', onResizeUp);
    });
    if (dir === 'se' || dir === 'sw') {
      handle.addEventListener('dblclick', (e) => {
        e.preventDefault?.();
        e.stopPropagation?.();
        applySize({ width: null, height: null }, { persist: true });
      });
    }
  }

  const onWinResize = () => {
    if (customWidth !== null || customHeight !== null) {
      applySize({}, { persist: false });
    }
    if (hasCustomPos && open) {
      const vw = win?.innerWidth || 1280;
      const vh = win?.innerHeight || 800;
      const rect = overlay.getBoundingClientRect();
      const clampedLeft = Math.max(8, Math.min(vw - Math.min(rect.width || 360, vw - 16) - 8, rect.left));
      const clampedTop = Math.max(42, Math.min(vh - 72, rect.top));
      overlay.style.left = `${Math.round(clampedLeft)}px`;
      overlay.style.top = `${Math.round(clampedTop)}px`;
    }
  };
  win?.addEventListener?.('resize', onWinResize);

  function pulseConflictSlot() {
    conflictSlot.classList.remove('is-pulse');
    clearTimeout(pulseTimer);
    conflictSlot.classList.add('is-pulse');
    pulseTimer = setTimeout(() => {
      pulseTimer = null;
      conflictSlot.classList.remove('is-pulse');
    }, 900);
    conflictApplyBtn?.focus?.();
  }

  function renderConflictSlot() {
    const conflict = liveSnap?.pendingConflict || null;
    const key = conflict ? `${conflict.seq ?? ''}|${conflict.title || ''}` : '';
    if (key === lastConflictKey && conflictSlot.hidden === !conflict) return;
    lastConflictKey = key;
    conflictSlot.replaceChildren();
    conflictApplyBtn = null;
    if (!conflict || !liveSync) {
      conflictSlot.hidden = true;
      return;
    }
    const built = createConflictCard(doc, { pendingConflict: conflict, liveSync, notify });
    conflictApplyBtn = built.applyBtn;
    conflictSlot.append(built.conflict);
    conflictSlot.hidden = false;
  }

  function render() {
    const libKey = String(liveSnap?.libKey || liveSnap?.projectKey || 'default');
    const libLabel = String(liveSnap?.libLabel || '').trim();
    const activeSchematicKey = String(liveSnap?.schematicKey || '');
    const activeSchematicLabel = String(liveSnap?.schematicLabel || '').trim();
    const grouped = buildSchematicGroupedTimeline(liveSnap?.steps || [], liveSnap?.activeStepSeq ?? null, {
      activeSchematicKey,
      activeSchematicLabel,
    });
    const activeTimeline = grouped.activeGroup?.timeline || buildTrainRouteTimeline(liveSnap?.steps || [], liveSnap?.activeStepSeq ?? null);
    const activeSt = activeTimeline.activeStation;
    const latestMinor = activeTimeline.latestMinor;
    const hasConflict = Boolean(liveSnap?.pendingConflict);
    const isRunning = Boolean(aiStatus.running) || activeSt?.status === 'in_progress' || activeSt?.status === 'iterating';

    ticker.classList.toggle('is-open', open);
    ticker.classList.toggle('is-running', isRunning);
    ticker.classList.toggle('has-conflict', hasConflict);
    ticker.setAttribute('aria-expanded', String(open));
    tickerDot.classList.toggle('is-running', isRunning);
    tickerDot.classList.toggle('is-pass', !isRunning && activeSt?.status === 'pass');
    tickerDot.classList.toggle('is-warn', hasConflict || activeSt?.status === 'fail');

    if (hasConflict) {
      tickerMajor.textContent = '待处理修改冲突';
      tickerSep.hidden = false;
      tickerMinor.textContent = '点击打开顶部确认条决定是否应用 AI 修改';
    } else if (activeSt) {
      tickerMajor.textContent = `${activeSt.version} · ${activeSt.title}`;
      const subText = aiStatus.running && aiStatus.label
        ? aiStatus.label
        : (latestMinor?.title || STATION_STATUS_META[activeSt.status]?.label || '进行中');
      tickerSep.hidden = !subText;
      tickerMinor.textContent = subText;
    } else if (aiStatus.running) {
      tickerMajor.textContent = `${aiStatus.agentName || 'AI'} 执行中`;
      tickerSep.hidden = !aiStatus.label;
      tickerMinor.textContent = aiStatus.label || '分析与规划电路…';
    } else if (grouped.collapsedStations > 0) {
      tickerMajor.textContent = activeSchematicLabel ? `${activeSchematicLabel} · 待命中` : 'AI 协同轨迹';
      tickerSep.hidden = false;
      tickerMinor.textContent = `已收起同库 ${grouped.collapsedGroupsCount} 张原理图轨迹`;
    } else {
      tickerMajor.textContent = 'AI 协同轨迹';
      tickerSep.hidden = false;
      tickerMinor.textContent = '就绪 · 点击查看';
    }

    if (hasConflict) {
      tickerCount.hidden = false;
      tickerCount.textContent = '!';
    } else if (activeTimeline.totalStations > 0) {
      tickerCount.hidden = false;
      tickerCount.textContent = `${activeTimeline.totalStations} 站`;
    } else if (grouped.collapsedStations > 0) {
      tickerCount.hidden = false;
      tickerCount.textContent = `收起 ${grouped.collapsedStations} 站`;
    } else {
      tickerCount.hidden = true;
    }

    overlay.hidden = !open;
    if (!open) return;

    headTitle.textContent = grouped.totalStations
      ? `设计迭代记录（${grouped.totalStations} 个阶段 · ${grouped.totalMinorSteps} 步）`
      : '设计迭代记录';
    if (libLabel) {
      headLibPill.hidden = false;
      headLibPill.textContent = libLabel;
      headLibPill.title = `当前项目库「${libLabel}」独立存档：切换或新建其他库会自动清空隔离，切回本库自动恢复`;
    } else {
      headLibPill.hidden = true;
      headLibPill.textContent = '';
    }
    headDot.classList.toggle('is-running', isRunning);
    renderConflictSlot();

    const foldMap = getLibFoldMap(libKey);
    const bodySig = JSON.stringify({
      libKey,
      libLabel,
      activeSchematicKey,
      activeSeq: liveSnap?.activeStepSeq ?? null,
      hasMultiple: grouped.hasMultipleSchematics,
      groups: grouped.groups.map(g => [
        g.key,
        g.label,
        g.isActive,
        foldMap.has(g.key) ? Boolean(foldMap.get(g.key)) : !g.collapsedByDefault,
        g.timeline.stations.map(s => [
          s.id, s.version, s.title, s.status, s.reasonUnmet, s.circuitChanges,
          s.runId, s.ts, Object.keys(s.metrics || {}).length,
          s.minorSteps.length, s.minorSteps[s.minorSteps.length - 1]?.title || '',
        ]),
      ]),
    });
    if (bodySig === lastBodySig) {
      updateJumpButton();
      return;
    }
    const hadContent = Boolean(body.children?.length);
    const prevScrollTop = Number(body.scrollTop) || 0;
    const shouldFollow = !hadContent || followBottom || isNearBottom();
    lastBodySig = bodySig;

    renderTrainRouteBody(body, {
      doc,
      timeline: activeTimeline,
      grouped,
      expandedGroups: foldMap,
      libLabel,
      onToggleGroup: (gKey, nextExpanded) => {
        foldMap.set(gKey, Boolean(nextExpanded));
        lastBodySig = '';
        render();
      },
      liveSync,
      pendingConflict: null,
      skipConflictBanner: true,
      notify,
      onSelectStation: (_st, idx, total) => {
        followBottom = idx >= total - 1;
        if (followBottom) hasUnseenUpdate = false;
        updateJumpButton();
      },
    });

    if (shouldFollow) {
      followBottom = true;
      hasUnseenUpdate = false;
      scheduleSnapToBottom();
    } else {
      programmaticScroll = true;
      body.scrollTop = prevScrollTop;
      programmaticScroll = false;
      hasUnseenUpdate = true;
    }
    updateJumpButton();
  }

  function setOpen(next) {
    const target = Boolean(next);
    if (open === target) return open;
    open = target;
    if (open) {
      followBottom = true;
      hasUnseenUpdate = false;
      if (!hasCustomPos) {
        overlay.style.left = '50%';
        overlay.style.top = '46px';
        overlay.style.transform = 'translateX(-50%)';
      }
    }
    lastBodySig = '';
    lastConflictKey = '';
    render();
    emitOpenChange();
    return open;
  }

  ticker.onclick = () => {
    if (liveSnap?.pendingConflict) {
      if (!open) {
        setOpen(true);
      }
      pulseConflictSlot();
      return;
    }
    setOpen(!open);
  };
  closeBtn.onclick = () => setOpen(false);

  const offLive = liveSync?.subscribe?.((snap) => {
    liveSnap = snap || { steps: [], activeStepSeq: null, pendingConflict: null };
    syncScopeTransitions(liveSnap);
    render();
  });

  render();

  return Object.freeze({
    toggle: () => setOpen(!open),
    open: () => setOpen(true),
    close: () => setOpen(false),
    isOpen: () => open,
    isFollowingBottom: () => followBottom,
    getTransparency: () => transparency,
    setTransparency: (pct) => applyTransparency(pct, { persist: true }),
    getSize: () => ({ width: customWidth, height: customHeight }),
    setSize: (nextSize, opts) => applySize(nextSize, opts),
    resetSize: () => applySize({ width: null, height: null }, { persist: true }),
    setAiActivity(next = {}) {
      const nextRunning = Boolean(next.running);
      const nextAgent = String(next.agentName || aiStatus.agentName || 'AI');
      const nextLabel = String(next.label || '');
      if (aiStatus.running === nextRunning && aiStatus.agentName === nextAgent && aiStatus.label === nextLabel) {
        return;
      }
      aiStatus = { running: nextRunning, agentName: nextAgent, label: nextLabel };
      render();
    },
    subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      openListeners.add(fn);
      try { fn(open); } catch {}
      return () => openListeners.delete(fn);
    },
    destroy() {
      offLive?.();
      clearTimeout(pulseTimer);
      if (scrollRafId && typeof win?.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(scrollRafId);
      }
      win?.removeEventListener?.('pointermove', onPointerMove);
      win?.removeEventListener?.('pointerup', onPointerUp);
      win?.removeEventListener?.('pointercancel', onPointerUp);
      win?.removeEventListener?.('pointermove', onResizeMove);
      win?.removeEventListener?.('pointerup', onResizeUp);
      win?.removeEventListener?.('pointercancel', onResizeUp);
      win?.removeEventListener?.('resize', onWinResize);
      openListeners.clear();
      tickerSlot.remove();
      overlay.remove();
    },
  });
}
