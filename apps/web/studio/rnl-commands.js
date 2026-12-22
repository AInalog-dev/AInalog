// Host-owned command registry & schematic keyboard dispatcher for ChipDock.
// Replaces vendor/rnl-viewer/commands.js via <script type="importmap"> so ChipDock
// never fetches commands.json or pulls in unused desktop/viewer modules (project,
// solve, usages, updates, memory-cache, file-associations, menubar, zip, manifest),
// while exposing all native RNL 0.6.6 comment & sketch commands.

import { setBackground } from '../vendor/rnl-viewer/background.js';
import { modal } from '../vendor/rnl-viewer/dialog.js';
import { cancelGesture, fit, pan, zoomCenter } from '../vendor/rnl-viewer/drawing.js';
import { save } from '../vendor/rnl-viewer/editor.js';
import { gridCommand } from '../vendor/rnl-viewer/grid.js';
import { toggleFlylines } from '../vendor/rnl-viewer/flylines.js';
import { hoverNamesOn, setHoverNames } from '../vendor/rnl-viewer/hover.js';
import { setPane, setSidebar } from '../vendor/rnl-viewer/panels.js';
import { clearSelection } from '../vendor/rnl-viewer/selection.js';
import { doc, path, selected } from '../vendor/rnl-viewer/state.js';
import { ascend, descend, opens } from '../vendor/rnl-viewer/subcircuits.js';
import { $ } from '../vendor/rnl-viewer/util.js';
import { toggleOpenCommentFilesDirectly } from '../vendor/rnl-viewer/comment-bar.js';
import { saveCommentCopy } from '../vendor/rnl-viewer/comment-files.js';
import { toggleCommentMarks } from '../vendor/rnl-viewer/comment-marks.js';
import { clearLevelComments, commentOnSelection, deleteCommentRecord } from '../vendor/rnl-viewer/comment-actions.js';
import { commentTool, stopTool, toggleCommentTool } from '../vendor/rnl-viewer/comment-tools.js';

export const EMBED_COMMANDS = Object.freeze([
  'fit',
  'zoom-in',
  'zoom-out',
  'descend',
  'descend-new-window',
  'ascend',
]);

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
  globalThis.window?.dispatchEvent?.(new Event('studio-commands-changed'));
}

export function isChecked(id) {
  if (extensions.has(id)) return Boolean(extensions.get(id).checked?.());
  if (id === 'panel-comments') {
    const pane = $('pane-comments');
    return Boolean(pane && !pane.hidden && !$('app')?.classList?.contains('sidebar-hidden'));
  }
  return checks.get(id) === true;
}

export function setEnabled(id, enabled) {
  enabledOverrides.set(id, Boolean(enabled));
}

const COMMENT_DOC_COMMANDS = new Set([
  'comment-selection',
  'comment-rectangle',
  'comment-arrow',
  'comment-point',
  'comment-pen',
  'comment-eraser',
  'toggle-comment-marks',
  'panel-comments',
  'save-comment-copy',
  'delete-comment',
  'clear-comments',
]);

export function isEnabled(id) {
  if (extensions.has(id)) return extensions.get(id).enabled?.() ?? true;
  if (id === 'descend') return opens(selected) !== null;
  if (id === 'ascend') return path.length > 0;
  if (id === 'panel-hide') return !$('app')?.classList?.contains('sidebar-hidden');
  if (id === 'save' || id === 'export-svg' || id === 'export-png') return Boolean(doc);
  if (COMMENT_DOC_COMMANDS.has(id)) return Boolean(doc);
  return enabledOverrides.get(id) ?? true;
}

export function runCommand(id, options = {}) {
  if (!isEnabled(id)) return;
  if (extensions.has(id)) return extensions.get(id).run(options);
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
    case 'toggle-flylines':
      toggleFlylines();
      return;
    case 'toggle-netlist':
      setSidebar($('app')?.classList?.contains('sidebar-hidden'));
      return;
    case 'panel-hide':
      setSidebar(false);
      return;
    case 'panel-comments': {
      const appEl = $('app');
      const paneEl = $('pane-comments');
      const openNow = paneEl && !paneEl.hidden && !appEl?.classList?.contains('sidebar-hidden');
      if (openNow && options?.toggle) {
        setPane('files');
      } else {
        setSidebar(true);
        setPane('comments');
      }
      return;
    }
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
    case 'comment-selection':
      return commentOnSelection(options);
    case 'comment-rectangle':
      return toggleCommentTool('rectangle');
    case 'comment-arrow':
      return toggleCommentTool('arrow');
    case 'comment-point':
      return toggleCommentTool('point');
    case 'comment-pen':
      return toggleCommentTool('pen');
    case 'comment-eraser':
      return toggleCommentTool('eraser');
    case 'toggle-comment-marks':
      return toggleCommentMarks();
    case 'toggle-open-comment-files':
      return toggleOpenCommentFilesDirectly();
    case 'save-comment-copy':
      return saveCommentCopy(options);
    case 'delete-comment':
      return deleteCommentRecord(options);
    case 'clear-comments':
      return clearLevelComments(options);
    default:
      return;
  }
}

export function command(id, options = {}) {
  return runCommand(id, options);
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
  if (key === 'b') return 'comment-pen';
  if (key === 'x') return 'comment-eraser';
  if (key === 'c') return 'comment-selection';
  if (key === 'a') return 'comment-arrow';
  if (key === 'p') return 'comment-point';
  if (key === '8') return 'panel-comments';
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
      if (commentTool()) {
        stopTool();
        e.preventDefault();
        return;
      }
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

const SHORTCUT_LABELS = Object.freeze({
  fit: 'F',
  'zoom-in': 'Ctrl++',
  'zoom-out': 'Ctrl+-',
  'toggle-grid': 'G',
  'toggle-netlist': 'Ctrl+B',
  descend: 'E',
  ascend: 'Backspace',
  'comment-selection': 'C',
  'comment-arrow': 'A',
  'comment-point': 'P',
  'comment-pen': 'B',
  'comment-eraser': 'X',
  'panel-comments': '8',
});

// Compatibility exports queried by vendored Viewer 0.6.6 helpers
export async function startCommands() {
  startStudioCommands();
}
export function menus() {
  return [];
}
export function offeredCommands() {
  return [];
}
export function shortcut(id) {
  return SHORTCUT_LABELS[id] || '';
}
export function runStartupShortcuts() {}
