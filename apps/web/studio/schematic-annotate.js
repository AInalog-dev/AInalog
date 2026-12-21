/**
 * Native RNL 0.6.6 Comment, Vector Sketch & AI Agent Action Bar for AInalog.
 *
 * Bridges directly to RNL Viewer 0.6.6's native object-bound comment system
 * (`comment-actions.js`, `comment-tools.js`, `comment-sketch.js`, `comments.js`,
 * `comment-marks.js`, `comments-panel.js`) so annotations bind to real circuit
 * instances/nets (`#M4`, `&vout`), pan/zoom locked to schematic coordinates,
 * persist as standard `@RNL(type="comment")` records, and flow directly into
 * AInalog's AI Agent panel.
 */

import { command, isChecked, isEnabled } from './rnl-commands.js';
import { commentTool } from '../vendor/rnl-viewer/comment-tools.js';
import { threadsOf } from '../vendor/rnl-viewer/comments.js';
import { current, doc, selected } from '../vendor/rnl-viewer/state.js';
import {
  buildNativeCommentsAiPrompt,
  extractRawCommentRecords,
  formatSelectedTargetLabel,
} from '../../../modules/schematic/comments-bridge.js';

export { buildNativeCommentsAiPrompt, extractRawCommentRecords, formatSelectedTargetLabel };

export function mountSchematicAnnotator({
  drawingHost,
  doc: hostDocument = drawingHost?.ownerDocument || globalThis.document,
  notify = () => {},
  onSendToAi = null,
} = {}) {
  const canvasHost = hostDocument?.getElementById?.('canvas') || drawingHost;
  if (!canvasHost || !hostDocument) return { destroy() {}, refresh() {} };

  if (hostDocument.head && !hostDocument.head.querySelector('style[data-ainalog-annotate]')) {
    const st = hostDocument.createElement('style');
    st.dataset.ainalogAnnotate = '1';
    st.textContent = `
      .cg-ann-bar.canvas-toolbar{position:absolute;right:10px;top:10px;z-index:24;display:flex;flex-direction:row;align-items:center;flex-wrap:wrap;justify-content:flex-end;gap:4px;max-width:calc(100% - 20px);padding:4px 6px;border-radius:9px;background:var(--cd-surface,rgba(255,255,255,.95));border:1px solid var(--cd-line,#d8e3dd);box-shadow:var(--cd-shadow-pop,0 6px 20px rgba(15,34,28,.14));backdrop-filter:blur(6px);font-family:var(--cd-font-sans,system-ui,sans-serif);transition:top .15s ease}
      .canvas:has(.comment-tool-hint:not([hidden])) .cg-ann-bar.canvas-toolbar{top:66px}
      .canvas:has(#sketch-toolbar:not([hidden])) .cg-ann-bar.canvas-toolbar{display:none}
      body[data-background="dark"] .cg-ann-bar.canvas-toolbar{background:rgba(28,35,34,.94);border-color:rgba(160,195,180,.22)}
      .cg-ann-bar.canvas-toolbar button.cg-ann-btn{width:auto;height:auto;display:inline-flex;align-items:center;gap:4px;border:1px solid transparent;background:transparent;color:var(--cd-ink,#162831);border-radius:6px;padding:4px 8px;font-size:11.5px;font-weight:600;cursor:pointer;line-height:1.25;white-space:nowrap;transition:background .12s ease,border-color .12s ease,color .12s ease}
      .cg-ann-bar.canvas-toolbar button.cg-ann-btn:hover:not(:disabled){background:var(--cd-surface-hover,#e8f3ee);border-color:var(--cd-line,#d8e3dd)}
      .cg-ann-bar.canvas-toolbar button.cg-ann-btn:disabled{opacity:.45;cursor:not-allowed}
      .cg-ann-bar.canvas-toolbar button.cg-ann-btn.is-active{background:var(--cd-accent,#178868);border-color:var(--cd-accent,#178868);color:#fff}
      .cg-ann-bar.canvas-toolbar button.cg-ann-btn.is-primary{background:var(--cd-accent-soft,#e7f6f0);border-color:var(--cd-accent-line,#afd8c7);color:var(--cd-accent-ink,#115e48)}
      .cg-ann-bar.canvas-toolbar button.cg-ann-btn.is-primary:hover:not(:disabled){background:var(--cd-accent,#178868);border-color:var(--cd-accent,#178868);color:#fff}
      .cg-ann-sep{width:1px;height:16px;background:var(--cd-line,#d8e3dd);margin:0 2px;flex:none}
      .cg-ann-count{display:inline-flex;align-items:center;justify-content:center;min-width:15px;height:15px;padding:0 4px;border-radius:999px;background:var(--cd-accent-soft,#e3f3eb);color:var(--cd-accent-ink,#115e48);font:600 10px/1 var(--cd-font-mono,ui-monospace,monospace)}
      .cg-ann-bar.canvas-toolbar button.cg-ann-btn.is-active .cg-ann-count{background:rgba(255,255,255,.24);color:#fff}
      body[data-background="dark"] .cg-ann-bar.canvas-toolbar button.cg-ann-btn{color:#dce9e3}
      body[data-background="dark"] .cg-ann-bar.canvas-toolbar button.cg-ann-btn:hover:not(:disabled){background:rgba(255,255,255,.08);border-color:rgba(160,195,180,.22)}
    `;
    hostDocument.head.append(st);
  }

  const bar = hostDocument.createElement('div');
  bar.className = 'cg-ann-bar canvas-toolbar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', '原生 RNL 原理图批注与手绘工具栏');
  // Prevent canvas pan/zoom gestures from hijacking clicks on the toolbar.
  for (const evType of ['pointerdown', 'mousedown', 'click', 'dblclick', 'wheel', 'contextmenu']) {
    bar.addEventListener(evType, (e) => e.stopPropagation());
  }
  canvasHost.append(bar);

  function openThreadCount() {
    const level = doc?.levels?.[current];
    if (!level) return 0;
    try {
      return threadsOf(level).filter((t) => !t.resolved).length;
    } catch {
      return (level.comments || []).filter((c) => !c.resolved).length;
    }
  }

  function render() {
    bar.replaceChildren();
    const hasDoc = Boolean(doc);
    const activeTool = commentTool();
    const targetLabel = formatSelectedTargetLabel(doc, selected);
    const count = openThreadCount();
    const panelOpen = isChecked('panel-comments');

    const mkBtn = ({ label, title, active = false, primary = false, disabled = false, badge = 0, onClick }) => {
      const b = hostDocument.createElement('button');
      b.type = 'button';
      b.className = 'cg-ann-btn' + (active ? ' is-active' : '') + (primary ? ' is-primary' : '');
      b.disabled = disabled;
      if (title) b.title = title;
      b.textContent = label;
      if (badge > 0) {
        const pill = hostDocument.createElement('span');
        pill.className = 'cg-ann-count';
        pill.textContent = String(badge);
        b.append(pill);
      }
      b.addEventListener('click', onClick);
      return b;
    };

    const sep = () => {
      const s = hostDocument.createElement('span');
      s.className = 'cg-ann-sep';
      s.setAttribute('aria-hidden', 'true');
      return s;
    };

    bar.append(
      mkBtn({
        label: targetLabel ? `💬 批注 ${targetLabel}` : '💬 批注对象',
        title: targetLabel
          ? `为已选中的 ${targetLabel} 添加原生 @RNL 批注（快捷键 C）`
          : '先点击原理图中的器件或导线选中它，或直接点击添加层级批注（快捷键 C）',
        primary: Boolean(targetLabel),
        disabled: !hasDoc || !isEnabled('comment-selection'),
        onClick: () => {
          command('comment-selection');
          render();
        },
      }),
      mkBtn({
        label: '▭ 框选',
        title: '在原理图上拖拽矩形框并添加原生 RNL 批注（随缩放平移联动）',
        active: activeTool === 'rectangle',
        disabled: !hasDoc,
        onClick: () => { command('comment-rectangle'); render(); },
      }),
      mkBtn({
        label: '↗ 箭头',
        title: '拖拽箭头指向目标并添加原生 RNL 批注（快捷键 A）',
        active: activeTool === 'arrow',
        disabled: !hasDoc,
        onClick: () => { command('comment-arrow'); render(); },
      }),
      mkBtn({
        label: '● 标记',
        title: '点击原理图位置放置标记点并添加原生 RNL 批注（快捷键 P）',
        active: activeTool === 'point',
        disabled: !hasDoc,
        onClick: () => { command('comment-point'); render(); },
      }),
      mkBtn({
        label: '✎ 画笔',
        title: '打开原生 RNL 矢量手绘工具栏（画笔 B · 橡皮擦 X · 5 色图层 · 撤销/重做）',
        active: activeTool === 'pen' || activeTool === 'eraser',
        disabled: !hasDoc,
        onClick: () => { command('comment-pen'); render(); },
      }),
      sep(),
      mkBtn({
        label: '批注',
        title: '展开 / 收起原生 RNL 批注线程面板（快捷键 8）',
        active: panelOpen,
        badge: count,
        disabled: !hasDoc,
        onClick: () => { command('panel-comments', { toggle: true }); render(); },
      }),
      mkBtn({
        label: '发送给 AI',
        title: '将当前层级的所有原生 @RNL 批注（含绑定器件/网络与矢量手绘）填入 AI 助手',
        primary: count > 0,
        disabled: !hasDoc || count === 0,
        onClick: async () => {
          const prompt = buildNativeCommentsAiPrompt(doc, current);
          if (!prompt) {
            notify('当前原理图暂无批注，请先选中器件/导线添加批注或使用画笔圈注。', { kind: 'info' });
            return;
          }
          if (typeof onSendToAi === 'function') {
            await onSendToAi(prompt);
          } else {
            try { await navigator.clipboard?.writeText?.(prompt); } catch {}
            notify('已复制原生 @RNL 批注指令。');
          }
        },
      }),
    );
  }

  const events = [
    'viewer-selection',
    'viewer-level',
    'document-shown',
    'comments-changed',
    'comment-thread-active',
    'sketch-changed',
    'studio-commands-changed',
  ];
  const onEvent = () => render();
  const win = hostDocument.defaultView || globalThis.window;
  for (const name of events) win?.addEventListener?.(name, onEvent);
  render();

  return {
    refresh: render,
    destroy() {
      for (const name of events) win?.removeEventListener?.(name, onEvent);
      bar.remove();
    },
  };
}
