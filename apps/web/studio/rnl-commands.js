// Host-owned command registry & schematic keyboard dispatcher for ChipDock.
// Replaces vendor/rnl-viewer/commands.js via <script type="importmap"> so ChipDock
// never fetches commands.json or pulls in unused desktop/viewer modules (project,
// solve, usages, updates, memory-cache, file-associations, menubar, zip, manifest).

import { setBackground } from '../vendor/rnl-viewer/background.js';
import { modal } from '../vendor/rnl-viewer/dialog.js';
import { cancelGesture, fit, pan, zoomCenter } from '../vendor/rnl-viewer/drawing.js';
import { save } from '../vendor/rnl-viewer/editor.js';
import { gridCommand } from '../vendor/rnl-viewer/grid.js';
import { hoverNamesOn, setHoverNames } from '../vendor/rnl-viewer/hover.js';
import { setSidebar } from '../vendor/rnl-viewer/panels.js';
import { clearSelection } from '../vendor/rnl-viewer/selection.js';
import { doc, path, selected } from '../vendor/rnl-viewer/state.js';
import { ascend, descend, opens } from '../vendor/rnl-viewer/subcircuits.js';
import { $ } from '../vendor/rnl-viewer/util.js';

const extensions = new Map();
const checks = new Map();
const enabledOverrides = new Map();
let keyboardAttached = false;

export function registerStudioCommand(item) {
  if (!item || typeof item.id !== 'string' || extensions.has(item.id)) {
    throw Error('Duplicate studio command');
  }
  extensions.set(item.id, item);
  globalThis.window?.dispatchEvent?.(new Event('studio-commands-changed'));
  return () => {
    extensions.delete(item.id);
    globalThis.window?.dispatchEvent?.(new Event('studio-commands-changed'));
  };
}

export function setCheck(id, checked) {
  checks.set(id, Boolean(checked));
}

export function isChecked(id) {
  if (extensions.has(id)) return Boolean(extensions.get(id).checked?.());
  return checks.get(id) === true;
}

export function setEnabled(id, enabled) {
  enabledOverrides.set(id, Boolean(enabled));
}

export function isEnabled(id) {
  if (extensions.has(id)) return extensions.get(id).enabled?.() ?? true;
  const showingVa = Boolean($('app')?.classList?.contains('cg-showing-veriloga'));
  if (id === 'descend') return !showingVa && opens(selected) !== null;
  if (id === 'ascend') return !showingVa && path.length > 0;
  if (id === 'panel-hide') return !$('app')?.classList?.contains('sidebar-hidden');
  if (id === 'save' || id === 'export-svg' || id === 'export-png') return Boolean(doc);
  return enabledOverrides.get(id) ?? true;
}

export function command(id, options = {}) {
  if (!isEnabled(id)) return;
  if (extensions.has(id)) return extensions.get(id).run();
  switch (id) {
    case 'fit':
      fit();
      return;
    case 'zoom-in':
      zoomCenter(1.25);
      return;
    case 'zoom-out':
      zoomCenter(0.8);
      return;
    case 'background-light':
      setBackground('light');
      return;
    case 'background-dark':
      setBackground('dark');
      return;
    case 'toggle-grid':
    case 'grid-none':
    case 'grid-dots':
    case 'grid-lines':
    case 'grid-axes':
      gridCommand(id);
      return;
    case 'toggle-hover-names':
      setHoverNames(!hoverNamesOn());
      return;
    case 'toggle-netlist':
      setSidebar($('app')?.classList?.contains('sidebar-hidden'));
      return;
    case 'panel-hide':
      setSidebar(false);
      return;
    case 'descend':
      return descend(selected, options);
    case 'ascend':
      return ascend(options);
    case 'save':
      return save();
    case 'export-svg':
      return import('../vendor/rnl-viewer/export-image.js').then((m) => m.exportImage('svg'));
    case 'export-png':
      return import('../vendor/rnl-viewer/export-image.js').then((m) => m.exportImage('png'));
    default:
      return;
  }
}

/**
 * Resolve a keyboard event to an active ChipDock schematic command id, or null.
 * Pure helper exported for unit testing.
 */
export function resolveSchematicShortcut(e, { typing = false } = {}) {
  if (!e || e.defaultPrevented || e.isComposing || e.keyCode === 229) return null;
  const key = String(e.key || '').toLowerCase();
  const ctrl = Boolean(e.ctrlKey || e.metaKey);
  const alt = Boolean(e.altKey);
  const shift = Boolean(e.shiftKey);

  if (ctrl && !alt) {
    if (key === 'b' && !shift) return 'toggle-netlist';
    if (key === '=' || key === '+') return 'zoom-in';
    if (key === '-') return 'zoom-out';
    if (key === 'e' && !shift) return 'ascend';
    return null;
  }
  if (typing || alt) return null;
  if (shift) return null;
  if (key === 'f' || key === '0') return 'fit';
  if (key === 'g') return 'toggle-grid';
  if (key === 'e' || key === 'enter') return 'descend';
  if (key === 'backspace') return 'ascend';
  return null;
}

/**
 * Resolve an arrow-key event to `{ dx, dy, fraction }` for `drawing.js#pan(dx, dy, fraction)`,
 * or null when the event should not pan the schematic canvas.
 * Pure helper exported for unit testing.
 */
export function resolveSchematicPan(e, { typing = false } = {}) {
  if (!e || e.defaultPrevented || e.isComposing || e.keyCode === 229) return null;
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return null;
  const dir = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }[e.key];
  if (!dir) return null;
  return {
    dx: dir[0],
    dy: dir[1],
    fraction: e.shiftKey ? 0.3 : 0.1,
  };
}

function isTypingTarget(target) {
  if (!target) return false;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return true;
  if (tag === 'INPUT') {
    const type = String(target.type || '').toLowerCase();
    return type !== 'checkbox' && type !== 'radio' && type !== 'button';
  }
  return Boolean(target.closest?.('select'));
}

/** Attach ChipDock's streamlined schematic keyboard shortcuts (0 network fetches). */
export function startStudioCommands() {
  if (keyboardAttached || typeof document === 'undefined') return;
  keyboardAttached = true;
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || modal()) return;
    const typing = isTypingTarget(e.target);

    if (e.key === 'Escape' && !typing) {
      if (cancelGesture()) {
        e.preventDefault();
        return;
      }
      if (selected !== null) {
        clearSelection();
        e.preventDefault();
      }
      return;
    }

    const cmdId = resolveSchematicShortcut(e, { typing });
    if (cmdId) {
      // Never hijack Enter from focused interactive buttons/links/summaries.
      if (e.key === 'Enter' && e.target?.closest?.('button, a, summary, [role="button"], [role="tab"]')) return;
      // Only handle bare navigation keys when focus is not inside a waveform/input control.
      const inCanvasContext = !e.target?.closest?.('.wf-panel, .cd-ms-root, .cg-so-panel, .cg-so-ai, dialog');
      const isCtrl = Boolean(e.ctrlKey || e.metaKey);
      if (!isCtrl && !inCanvasContext) return;
      if (!isEnabled(cmdId)) return;
      e.preventDefault();
      command(cmdId);
      return;
    }

    const panMove = resolveSchematicPan(e, { typing });
    if (panMove) {
      const inCanvasContext = !e.target?.closest?.('.wf-panel, .cd-ms-root, .cg-so-panel, .cg-so-ai, .sidebar, dialog');
      if (!inCanvasContext) return;
      if (pan(panMove.dx, panMove.dy, panMove.fraction)) {
        e.preventDefault();
      }
    }
  });
}

// Compatibility exports if any vendored helper queries startCommands / menus / shortcut
export async function startCommands() {
  startStudioCommands();
}
export function menus() {
  return [];
}
export function shortcut() {
  return '';
}
export function runStartupShortcuts() {}
