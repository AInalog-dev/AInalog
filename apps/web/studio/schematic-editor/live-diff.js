/**
 * Non-intrusive Schematic Live Diff, Cursor Back-Annotation & Virtuoso-style DC OP Overlay.
 *
 * Renders three precision HUD layers directly over `#canvas` (never mutating the
 * pinned RNL renderer DOM):
 * 1. AI Modification Callouts: crisp pills & pulse markers showing which devices/params
 *    AI just changed (e.g. `M1.w: 8u → 16u`, `+Cc`).
 * 2. In-Place Virtuoso DC Back-Annotation Layer (`.cd-schem-dc-layer`):
 *    - Anchors DC Node Voltages directly next to net labels / wires on the schematic.
 *    - Anchors Device DC Operating Points (`Region`, `Id`, `gm`, `gm/Id`, `Vgs/Vds`,
 *      `Vdsat/Vmargin`, `ro/A0`) directly beside each MOSFET symbol with collision avoidance
 *      and hover `dcOpInfo` detail tooltip.
 *    - Tracks `#canvas > svg` `viewBox` mutations in real time during pan, zoom, and resize.
 * 3. Live Cursor Back-Annotation ribbon (bottom-left): displays Cursor A transient/AC
 *    node values (or fallback DC summary if schematic geometry isn't loaded yet).
 */

import {
  createDcAnnotateControl,
  createDcAnnotationConfig,
  formatDeviceCallout,
  pickDeviceCalloutRect,
  resolveSchematicAnchors,
} from '../../../../modules/waveforms/dc-annotation.js';

function parseViewBox(svg) {
  const raw = svg?.getAttribute?.('viewBox');
  if (!raw) return null;
  const parts = raw.trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || !parts.every(Number.isFinite)) return null;
  return { x: parts[0], y: parts[1], w: parts[2], h: parts[3] };
}

export function mountSchematicLiveOverlay(canvasHost, {
  getViewer = null,
  headerHost = null,
  onDcConfigChange = null,
} = {}) {
  if (!canvasHost) {
    return {
      showChanges() {},
      clearChanges() {},
      setAnnotations() {},
      setAnnotationsVisible() {},
      setDcAnnotation() {},
      setDcConfig() {},
      getDcState: () => ({ data: null, config: createDcAnnotationConfig('off') }),
      destroy() {},
    };
  }
  const doc = canvasHost.ownerDocument;
  const win = doc.defaultView || globalThis.window;
  const resolveViewer = typeof getViewer === 'function' ? getViewer : () => win?.viewer || null;

  const dcLayer = doc.createElement('div');
  dcLayer.className = 'cd-schem-dc-layer';
  dcLayer.setAttribute('aria-label', 'Virtuoso DC 工作点原理图标注层');

  const dcTooltip = doc.createElement('div');
  dcTooltip.className = 'cd-dc-tooltip';
  dcTooltip.setAttribute('role', 'tooltip');
  dcTooltip.hidden = true;

  const hud = doc.createElement('div');
  hud.className = 'cd-schem-hud';
  hud.setAttribute('aria-live', 'polite');

  const diffRibbon = doc.createElement('div');
  diffRibbon.className = 'cd-schem-diff-ribbon';
  diffRibbon.hidden = true;

  const opRibbon = doc.createElement('div');
  opRibbon.className = 'cd-schem-op-ribbon';
  opRibbon.hidden = true;

  hud.append(diffRibbon, opRibbon);
  canvasHost.append(dcLayer, dcTooltip, hud);

  let currentChanges = [];
  let currentStepTitle = '';
  let currentAnnotations = null;
  let annotationsVisible = true;
  let dcData = null;
  let dcConfig = createDcAnnotationConfig('compact');
  let headerDcControl = null;
  if (headerHost) {
    headerDcControl = createDcAnnotateControl(doc, {
      hasData: false,
      config: dcConfig,
      onChange: (nextCfg) => {
        dcConfig = { ...dcConfig, ...nextCfg };
        renderDcLayer();
        onDcConfigChange?.({ ...dcConfig });
      },
    });
    headerDcControl.element.classList.add('cd-schem-prov-dc');
    headerDcControl.element.hidden = true;
    const refBtn = headerHost.querySelector?.('#studio-source-button') || null;
    if (refBtn && refBtn.parentNode === headerHost) headerHost.insertBefore(headerDcControl.element, refBtn);
    else headerHost.append(headerDcControl.element);
  }
  function syncHeaderDcControl() {
    if (!headerDcControl) return;
    const has = Boolean(dcData && ((dcData.nodes && dcData.nodes.length) || (dcData.devices && dcData.devices.length)));
    headerDcControl.element.hidden = !has;
    headerDcControl.setAvailable(has);
    headerDcControl.setConfig(dcConfig);
  }
  let placedInPlaceCount = 0;
  let pulseTimer = null;
  let rafId = null;
  let observedSvg = null;
  let svgObserver = null;
  let hostChildObserver = null;
  let hostResizeObserver = null;
  let disposed = false;

  function hideTooltip() {
    dcTooltip.hidden = true;
  }

  function showTooltipFor(dev, anchorRect) {
    const rows = formatDeviceCallout(dev, { ...dcConfig, enabled: true })?.tooltipRows || [];
    if (!rows.length) {
      hideTooltip();
      return;
    }
    dcTooltip.replaceChildren();
    const head = doc.createElement('div');
    head.className = 'cd-dc-tip-head';
    const title = doc.createElement('strong');
    title.textContent = `${dev.displayName} · 直流工作点详情`;
    const badge = doc.createElement('span');
    badge.className = `cd-dc-reg is-${dev.region === 'SAT' ? 'ok' : dev.region === 'CUT' ? 'err' : 'warn'}`;
    badge.textContent = dev.region || 'DC';
    head.append(title, badge);
    dcTooltip.append(head);

    const grid = doc.createElement('dl');
    grid.className = 'cd-dc-tip-grid';
    for (const [k, v] of rows) {
      const dt = doc.createElement('dt');
      dt.textContent = k;
      const dd = doc.createElement('dd');
      dd.textContent = String(v);
      grid.append(dt, dd);
    }
    dcTooltip.append(grid);
    dcTooltip.hidden = false;

    const hostW = canvasHost.clientWidth || 800;
    const hostH = canvasHost.clientHeight || 500;
    const tipW = dcTooltip.offsetWidth || 236;
    const tipH = dcTooltip.offsetHeight || 190;
    let left = anchorRect.x + anchorRect.w + 8;
    if (left + tipW > hostW - 8) left = Math.max(8, anchorRect.x - tipW - 8);
    let top = anchorRect.y;
    if (top + tipH > hostH - 8) top = Math.max(8, hostH - tipH - 8);
    dcTooltip.style.left = `${Math.round(left)}px`;
    dcTooltip.style.top = `${Math.round(top)}px`;
  }

  function renderDiff() {
    diffRibbon.replaceChildren();
    if (!currentChanges.length && !currentStepTitle) {
      diffRibbon.hidden = true;
      return;
    }
    diffRibbon.hidden = false;
    const head = doc.createElement('div');
    head.className = 'cd-schem-diff-head';
    const dot = doc.createElement('span');
    dot.className = 'cd-live-dot';
    const label = doc.createElement('strong');
    label.textContent = currentStepTitle || 'AI 刚更新了原理图';
    const dismiss = doc.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'cd-schem-diff-close';
    dismiss.textContent = '×';
    dismiss.title = '隐藏变更提示';
    dismiss.onclick = () => {
      currentChanges = [];
      currentStepTitle = '';
      renderDiff();
    };
    head.append(dot, label, dismiss);
    diffRibbon.append(head);

    if (currentChanges.length) {
      const chips = doc.createElement('div');
      chips.className = 'cd-schem-diff-chips';
      for (const ch of currentChanges.slice(0, 6)) {
        const chip = doc.createElement('span');
        chip.className = `cd-diff-chip is-${ch.action || 'modified'}`;
        if (ch.action === 'added') {
          chip.textContent = `+ ${ch.target}`;
        } else if (ch.action === 'removed') {
          chip.textContent = `− ${ch.target}`;
        } else if (ch.before != null && ch.after != null) {
          const name = ch.param && ch.param !== ch.target ? `${ch.target}.${ch.param}` : ch.target;
          chip.textContent = `${name}: ${ch.before} → ${ch.after}`;
        } else {
          chip.textContent = `${ch.target} 已修改`;
        }
        chips.append(chip);
      }
      diffRibbon.append(chips);
    }
  }

  function renderAnnotations() {
    opRibbon.replaceChildren();
    // Avoid duplicating static DC node ribbon when Virtuoso in-place DC annotations are already pinned on canvas
    const isStaticDcCursor = Boolean(
      currentAnnotations && !Number.isFinite(currentAnnotations.x) && placedInPlaceCount > 0 && dcConfig.enabled && dcConfig.showNodes,
    );
    if (!annotationsVisible || !currentAnnotations || isStaticDcCursor) {
      opRibbon.hidden = true;
      return;
    }
    const entries = Object.entries(currentAnnotations.nodes || {});
    if (!entries.length) {
      opRibbon.hidden = true;
      return;
    }
    opRibbon.hidden = false;
    const title = doc.createElement('span');
    title.className = 'cd-schem-op-label';
    title.textContent = currentAnnotations.label || '节点标注';
    opRibbon.append(title);
    for (const [net, val] of entries.slice(0, 8)) {
      const pill = doc.createElement('span');
      pill.className = 'cd-schem-op-pill';
      const k = doc.createElement('span');
      k.className = 'cd-schem-op-k';
      k.textContent = net;
      const v = doc.createElement('span');
      v.className = 'cd-schem-op-v';
      v.textContent = String(val);
      pill.append(k, v);
      opRibbon.append(pill);
    }
  }

  function findActiveSvg() {
    for (const child of canvasHost.children || []) {
      if (
        child.tagName &&
        child.tagName.toLowerCase() === 'svg' &&
        !child.classList?.contains?.('cg-ed-overlay') &&
        child.getAttribute?.('aria-hidden') !== 'true' &&
        parseViewBox(child)
      ) {
        return child;
      }
    }
    return null;
  }

  function attachSvgObserver() {
    const svg = findActiveSvg();
    if (svg === observedSvg) return svg;
    svgObserver?.disconnect?.();
    svgObserver = null;
    observedSvg = svg;
    const MutObs = win?.MutationObserver || globalThis.MutationObserver;
    if (svg && typeof MutObs === 'function') {
      try {
        svgObserver = new MutObs(() => scheduleDcRender());
        svgObserver.observe(svg, { attributes: true, attributeFilter: ['viewBox'] });
      } catch {}
    }
    return svg;
  }

  function renderDcLayer() {
    if (disposed) return;
    dcLayer.replaceChildren();
    hideTooltip();
    placedInPlaceCount = 0;

    if (!dcData || !dcConfig?.enabled) {
      dcLayer.hidden = true;
      renderAnnotations();
      return;
    }

    const svg = attachSvgObserver();
    const viewer = resolveViewer();
    const viewBox = parseViewBox(svg);
    const hostRect = typeof canvasHost.getBoundingClientRect === 'function' ? canvasHost.getBoundingClientRect() : null;
    const svgRect = typeof svg?.getBoundingClientRect === 'function' ? svg.getBoundingClientRect() : null;
    const vpW = svgRect?.width || canvasHost.clientWidth || 0;
    const vpH = svgRect?.height || canvasHost.clientHeight || 0;
    const offsetX = (svgRect && hostRect) ? (svgRect.left - hostRect.left) : 0;
    const offsetY = (svgRect && hostRect) ? (svgRect.top - hostRect.top) : 0;

    if (!svg || !viewBox || !viewer?.doc || vpW <= 0 || vpH <= 0) {
      dcLayer.hidden = true;
      renderAnnotations();
      return;
    }

    const anchors = resolveSchematicAnchors({
      doc: viewer.doc,
      levelIndex: viewer.level ?? 0,
      viewBox,
      viewport: { width: vpW, height: vpH },
    });

    // Compute median symbol size for zoom-aware density protection
    const symWidths = [...anchors.instances.values()].map(v => v.rect.w).filter(w => w > 0).sort((a, b) => a - b);
    const medianSymW = symWidths.length ? symWidths[Math.floor(symWidths.length / 2)] : 60;
    if (medianSymW < 10) {
      dcLayer.hidden = true;
      renderAnnotations();
      return;
    }
    const ultraCompact = medianSymW < 38;
    const placed = [];

    // 1. Pin DC Node Voltage badges right next to net labels / wires
    if (dcConfig.showNodes && Array.isArray(dcData.nodes)) {
      for (const node of dcData.nodes) {
        const anchor = anchors.nets.get(String(node.name || '').toLowerCase());
        if (!anchor) continue;
        const x = offsetX + anchor.x;
        const y = offsetY + anchor.y;
        if (x < -40 || y < -24 || x > vpW + 40 || y > vpH + 24) continue;

        const tag = doc.createElement('div');
        tag.className = 'cd-dc-node-tag';
        tag.dataset.net = node.name;
        tag.title = `DC 节点电压 · V(${node.name}) = ${node.formatted}`;
        const val = doc.createElement('span');
        val.className = 'cd-dc-node-val';
        val.textContent = node.formatted;
        tag.append(val);
        tag.style.left = `${Math.round(x)}px`;
        tag.style.top = `${Math.round(y)}px`;
        dcLayer.append(tag);

        const estW = Math.max(44, node.formatted.length * 6.4 + 12);
        placed.push({ x: x - estW / 2, y, w: estW, h: 17 });
        placedInPlaceCount++;
      }
    }

    // 2. Pin Device DC Operating Point callouts next to MOSFET / active symbols
    if (Array.isArray(dcData.devices) && medianSymW >= 14) {
      for (const dev of dcData.devices) {
        const callout = formatDeviceCallout(dev, dcConfig, { ultraCompact });
        if (!callout) continue;
        const inst = anchors.instances.get(String(dev.id || '').toLowerCase());
        if (!inst) continue;

        // Estimate card box size cleanly before placement for collision avoidance
        const longest = Math.max(
          (dev.id.length + (callout.region ? callout.region.length + 2 : 0)),
          ...callout.lines.map(l => l.length),
        );
        const estW = Math.min(168, Math.max(68, Math.round(longest * 5.4 + 14)));
        const estH = 16 + callout.lines.length * 12;
        const symScreen = {
          x: offsetX + inst.rect.x,
          y: offsetY + inst.rect.y,
          w: inst.rect.w,
          h: inst.rect.h,
        };
        if (symScreen.x + symScreen.w < -20 || symScreen.y + symScreen.h < -20 || symScreen.x > vpW + 20 || symScreen.y > vpH + 20) {
          continue;
        }

        const slot = pickDeviceCalloutRect(symScreen, { w: estW, h: estH }, {
          centerX: offsetX + anchors.centerX,
          viewport: { width: vpW, height: vpH },
          placed,
          obstacles: anchors.obstacles.map(o => ({ x: offsetX + o.x, y: offsetY + o.y, w: o.w, h: o.h })),
        });
        placed.push({ x: slot.x, y: slot.y, w: slot.w, h: slot.h });

        const card = doc.createElement('div');
        card.className = `cd-dc-dev-card is-${callout.status}` + (ultraCompact ? ' is-micro' : '');
        card.dataset.device = dev.id;
        card.style.left = `${Math.round(slot.x)}px`;
        card.style.top = `${Math.round(slot.y)}px`;

        const head = doc.createElement('div');
        head.className = 'cd-dc-dev-head';
        const idEl = doc.createElement('span');
        idEl.className = 'cd-dc-dev-id';
        idEl.textContent = dev.id;
        head.append(idEl);
        if (callout.region) {
          const reg = doc.createElement('span');
          reg.className = `cd-dc-reg is-${callout.status}`;
          reg.textContent = callout.region;
          head.append(reg);
        }
        card.append(head);

        for (const line of callout.lines) {
          const row = doc.createElement('div');
          row.className = 'cd-dc-dev-line';
          row.textContent = line;
          card.append(row);
        }

        card.addEventListener('mouseenter', () => showTooltipFor(dev, slot));
        card.addEventListener('mouseleave', () => hideTooltip());

        dcLayer.append(card);
        placedInPlaceCount++;
      }
    }

    dcLayer.hidden = placedInPlaceCount === 0;
    renderAnnotations();
  }

  function scheduleDcRender() {
    if (disposed) return;
    if (typeof win?.requestAnimationFrame === 'function') {
      if (rafId !== null) return;
      rafId = win.requestAnimationFrame(() => {
        rafId = null;
        renderDcLayer();
      });
    } else {
      renderDcLayer();
    }
  }

  const onViewerLevel = () => {
    attachSvgObserver();
    scheduleDcRender();
  };
  win?.addEventListener?.('viewer-level', onViewerLevel);

  const MutObs = win?.MutationObserver || globalThis.MutationObserver;
  if (typeof MutObs === 'function') {
    try {
      hostChildObserver = new MutObs(() => {
        attachSvgObserver();
        scheduleDcRender();
      });
      hostChildObserver.observe(canvasHost, { childList: true });
    } catch {}
  }

  const ResizeObs = win?.ResizeObserver || globalThis.ResizeObserver;
  if (typeof ResizeObs === 'function') {
    try {
      hostResizeObserver = new ResizeObs(() => scheduleDcRender());
      hostResizeObserver.observe(canvasHost);
    } catch {}
  }

  return {
    showChanges(changes, { title = '', pulse = true } = {}) {
      currentChanges = Array.isArray(changes) ? changes : [];
      currentStepTitle = title || '';
      renderDiff();
      if (pulse) {
        diffRibbon.classList.remove('is-pulsing');
        void diffRibbon.offsetWidth;
        diffRibbon.classList.add('is-pulsing');
        clearTimeout(pulseTimer);
        pulseTimer = setTimeout(() => diffRibbon.classList.remove('is-pulsing'), 1400);
      }
    },
    clearChanges() {
      currentChanges = [];
      currentStepTitle = '';
      renderDiff();
    },
    setAnnotations(annotations) {
      currentAnnotations = annotations;
      renderAnnotations();
    },
    setAnnotationsVisible(visible) {
      annotationsVisible = Boolean(visible);
      renderAnnotations();
    },
    setDcAnnotation(nextData, nextConfig = null) {
      dcData = nextData || null;
      if (nextConfig) dcConfig = { ...dcConfig, ...nextConfig };
      syncHeaderDcControl();
      renderDcLayer();
    },
    setDcConfig(nextConfig) {
      if (!nextConfig) return;
      dcConfig = { ...dcConfig, ...nextConfig };
      syncHeaderDcControl();
      renderDcLayer();
    },
    refreshDcLayout() {
      renderDcLayer();
    },
    getDcState: () => ({ data: dcData, config: { ...dcConfig }, placedCount: placedInPlaceCount }),
    destroy() {
      disposed = true;
      if (rafId !== null && typeof win?.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(rafId);
      }
      clearTimeout(pulseTimer);
      win?.removeEventListener?.('viewer-level', onViewerLevel);
      svgObserver?.disconnect?.();
      hostChildObserver?.disconnect?.();
      hostResizeObserver?.disconnect?.();
      headerDcControl?.destroy?.();
      dcLayer.remove();
      dcTooltip.remove();
      hud.remove();
    },
  };
}
