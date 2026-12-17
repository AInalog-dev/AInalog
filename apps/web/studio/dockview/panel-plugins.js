/**
 * Dockview Panel Plugin Registry & RNL Panel Protocol Adapter for AInalog.
 *
 * Bridges RNL's modular shell/panel plugin architecture (`?shell=panel`) with
 * AInalog's Dockview multi-pane workbench so both built-in panels and dynamically
 * registered popup/plugin windows can be freely composed, floated, docked, and
 * orchestrated by the AI Agent.
 */

export const RNL_PANEL_HEADER = 'X-RNL-Panel';
export const RNL_PANEL_KEY_HEADER = 'X-RNL-Panel-Key';
export const RNL_PANEL_NONCE_HEADER = 'X-RNL-Panel-Nonce';
export const RNL_PANEL_PROOF_HEADER = 'X-RNL-Panel-Proof';

const VALID_POSITIONS = new Set(['left', 'right', 'above', 'below', 'center', 'floating']);

export function parseRnlPanelKey(hash) {
  if (typeof hash !== 'string' || !hash) return '';
  const body = hash.startsWith('#') ? hash.slice(1) : hash;
  const value = new URLSearchParams(body).get('k');
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizePanelPluginSpec(spec) {
  if (!spec || typeof spec !== 'object') {
    throw Error('Panel plugin spec must be an object.');
  }
  const id = String(spec.id || '').trim();
  if (!id || !/^[a-z0-9][a-z0-9_-]{0,48}$/i.test(id)) {
    throw Error(`Invalid panel plugin id: "${id}".`);
  }
  const title = String(spec.title || id).trim();
  const defaultPosition = VALID_POSITIONS.has(spec.defaultPosition) ? spec.defaultPosition : 'right';
  const referencePanel = typeof spec.referencePanel === 'string' && spec.referencePanel.trim()
    ? spec.referencePanel.trim()
    : 'schematic';
  const minimumWidth = Number.isFinite(Number(spec.minimumWidth)) ? Math.max(180, Number(spec.minimumWidth)) : 260;
  return {
    id,
    title,
    defaultPosition,
    referencePanel,
    minimumWidth,
    floatDefault: defaultPosition === 'floating' || Boolean(spec.floatDefault),
    mount: typeof spec.mount === 'function' ? spec.mount : null,
    unmount: typeof spec.unmount === 'function' ? spec.unmount : null,
    element: spec.element || null,
    meta: spec.meta && typeof spec.meta === 'object' ? { ...spec.meta } : {},
  };
}

/**
 * Create a lightweight registry for Dockview panel plugins.
 */
export function createPanelPluginRegistry() {
  const plugins = new Map();
  const listeners = new Set();

  function emit(event) {
    for (const fn of listeners) {
      try {
        fn(event);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  return {
    register(rawSpec) {
      const spec = normalizePanelPluginSpec(rawSpec);
      plugins.set(spec.id, spec);
      emit({ type: 'register', plugin: spec });
      return spec;
    },
    unregister(id) {
      const key = String(id || '').trim();
      const existing = plugins.get(key);
      if (!existing) return false;
      plugins.delete(key);
      try {
        existing.unmount?.();
      } catch {
        // Ignore teardown errors.
      }
      emit({ type: 'unregister', id: key, plugin: existing });
      return true;
    },
    get(id) {
      return plugins.get(String(id || '').trim()) || null;
    },
    has(id) {
      return plugins.has(String(id || '').trim());
    },
    list() {
      return [...plugins.values()];
    },
    subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/**
 * Declarative Agent panel orchestrator: applies open, close, float, dock,
 * focus, and maximize directives against any Dockview host adapter.
 */
export function orchestratePanelComposition(host, directive = {}) {
  if (!host || typeof directive !== 'object' || !directive) {
    return { ok: false, applied: [] };
  }
  const applied = [];
  const toArray = (v) => (Array.isArray(v) ? v : (typeof v === 'string' && v.trim() ? [v.trim()] : []));

  for (const id of toArray(directive.close)) {
    if (host.close?.(id)) applied.push(`close:${id}`);
  }
  for (const id of toArray(directive.open)) {
    if (host.open?.(id)) applied.push(`open:${id}`);
  }
  for (const id of toArray(directive.float)) {
    if (host.floatPanel?.(id)) applied.push(`float:${id}`);
  }
  for (const id of toArray(directive.dock)) {
    if (host.dockPanel?.(id)) applied.push(`dock:${id}`);
  }
  if (typeof directive.focus === 'string' && directive.focus.trim()) {
    if (host.open?.(directive.focus.trim())) applied.push(`focus:${directive.focus.trim()}`);
  }
  if (directive.maximize === null || directive.maximize === false) {
    host.exitMaximized?.();
    applied.push('maximize:off');
  } else if (typeof directive.maximize === 'string' && directive.maximize.trim()) {
    if (host.setPanelMaximized?.(directive.maximize.trim(), true)) {
      applied.push(`maximize:${directive.maximize.trim()}`);
    }
  }
  return { ok: true, applied };
}
