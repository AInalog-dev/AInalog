/**
 * Shared container-size density controller for adaptive ChipDock panels.
 *
 * Pure shared browser module: zero imports from apps/, no window.open, and
 * safe under minimal fake-DOM test harnesses without ResizeObserver.
 *
 * Behavior:
 * - Docked/small containers stay in `compact` mode (concise summary / clean canvas).
 * - Maximized, enlarged, or popped-out containers transition to `expanded` mode
 *   once both width and height clear their enter thresholds.
 * - Shrinking ANY container — including a floating or popped-out standalone window —
 *   below its exit threshold degrades back to `compact` mode automatically.
 * - Hysteresis deadband prevents flicker while dragging sashes or window edges.
 */

export const PANEL_THRESHOLDS = Object.freeze({
  waveforms: Object.freeze({ enterWidth: 740, enterHeight: 410, exitWidth: 690, exitHeight: 375 }),
  simulation: Object.freeze({ enterWidth: 620, enterHeight: 420, exitWidth: 575, exitHeight: 380 }),
  ai: Object.freeze({ enterWidth: 620, enterHeight: 420, exitWidth: 575, exitHeight: 380 }),
  default: Object.freeze({ enterWidth: 640, enterHeight: 420, exitWidth: 590, exitHeight: 380 }),
});

function normalizeThresholds(input) {
  const base = typeof input === 'string'
    ? (PANEL_THRESHOLDS[input] || PANEL_THRESHOLDS.default)
    : (input || PANEL_THRESHOLDS.default);
  const enterWidth = Number.isFinite(base.enterWidth) ? base.enterWidth : PANEL_THRESHOLDS.default.enterWidth;
  const enterHeight = Number.isFinite(base.enterHeight) ? base.enterHeight : PANEL_THRESHOLDS.default.enterHeight;
  const exitWidth = Number.isFinite(base.exitWidth) ? Math.min(base.exitWidth, enterWidth) : Math.max(0, enterWidth - 45);
  const exitHeight = Number.isFinite(base.exitHeight) ? Math.min(base.exitHeight, enterHeight) : Math.max(0, enterHeight - 35);
  return { enterWidth, enterHeight, exitWidth, exitHeight };
}

/**
 * Pure hysteresis resolver for panel density.
 * Returns `'compact'` whenever width or height is unavailable (e.g. hidden/detached)
 * or below threshold, ensuring even small popped-out windows degrade cleanly.
 */
export function resolveDensity({ width = 0, height = 0, current = 'compact', thresholds = 'default' } = {}) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w <= 0 || h <= 0) return current === 'expanded' ? 'compact' : (current || 'compact');
  const { enterWidth, enterHeight, exitWidth, exitHeight } = normalizeThresholds(thresholds);
  if (current === 'expanded') {
    return (w < exitWidth || h < exitHeight) ? 'compact' : 'expanded';
  }
  return (w >= enterWidth && h >= enterHeight) ? 'expanded' : 'compact';
}

function measureElement(element, win) {
  if (!element) return { width: 0, height: 0 };
  if (typeof element.getBoundingClientRect === 'function') {
    const rect = element.getBoundingClientRect();
    if (rect && (rect.width > 0 || rect.height > 0)) {
      return { width: rect.width, height: rect.height };
    }
  }
  const cw = Number(element.clientWidth) || 0;
  const ch = Number(element.clientHeight) || 0;
  if (cw > 0 || ch > 0) return { width: cw, height: ch };
  if (element === element.ownerDocument?.body && win) {
    return { width: Number(win.innerWidth) || 0, height: Number(win.innerHeight) || 0 };
  }
  return { width: 0, height: 0 };
}

/**
 * Observe a container's actual rendered size and reflect `data-density="compact|expanded"`
 * onto `target` (defaults to `element`), invoking `onChange` whenever the mode transitions.
 */
export function observePanelDensity(element, {
  target = element,
  thresholds = 'default',
  initial = 'compact',
  onChange = null,
} = {}) {
  const spec = normalizeThresholds(thresholds);
  const doc = element?.ownerDocument;
  const win = doc?.defaultView || globalThis.window;
  let mode = initial === 'expanded' ? 'expanded' : 'compact';
  let lastSize = { width: 0, height: 0 };
  let disposed = false;

  const apply = (nextMode, size, force = false) => {
    lastSize = size;
    const changed = nextMode !== mode;
    mode = nextMode;
    if (target?.dataset) {
      target.dataset.density = mode;
      target.dataset.compact = String(mode === 'compact');
    }
    if (typeof target?.classList?.toggle === 'function') {
      target.classList.toggle('is-compact', mode === 'compact');
      target.classList.toggle('is-expanded', mode === 'expanded');
    }
    if ((changed || force) && typeof onChange === 'function') {
      try {
        onChange(mode, { ...size, previous: changed ? (mode === 'expanded' ? 'compact' : 'expanded') : mode });
      } catch {}
    }
    return mode;
  };

  const evaluate = (sizeOverride = null) => {
    if (disposed) return mode;
    const size = sizeOverride || measureElement(element, win);
    if (size.width <= 0 && size.height <= 0) return mode;
    const next = resolveDensity({ width: size.width, height: size.height, current: mode, thresholds: spec });
    return apply(next, size, false);
  };

  // Apply initial attribute immediately so CSS rules match before first resize callback.
  const initialSize = measureElement(element, win);
  const initialMode = (initialSize.width > 0 && initialSize.height > 0)
    ? resolveDensity({ width: initialSize.width, height: initialSize.height, current: mode, thresholds: spec })
    : mode;
  apply(initialMode, initialSize, false);

  let observer = null;
  const ResizeObs = win?.ResizeObserver || globalThis.ResizeObserver;
  if (element && typeof ResizeObs === 'function') {
    try {
      observer = new ResizeObs(entries => {
        if (disposed) return;
        const entry = entries?.[entries.length - 1];
        const box = entry?.contentRect;
        if (box && (box.width > 0 || box.height > 0)) {
          evaluate({ width: box.width, height: box.height });
        } else {
          evaluate();
        }
      });
      observer.observe(element);
    } catch {
      observer = null;
    }
  }

  const onWinResize = () => {
    if (!disposed) evaluate();
  };
  win?.addEventListener?.('resize', onWinResize);

  return Object.freeze({
    getMode: () => mode,
    getSize: () => ({ ...lastSize }),
    refresh: () => evaluate(),
    setSizeForTest: (width, height) => evaluate({ width, height }),
    destroy() {
      if (disposed) return;
      disposed = true;
      observer?.disconnect?.();
      observer = null;
      win?.removeEventListener?.('resize', onWinResize);
    },
  });
}
