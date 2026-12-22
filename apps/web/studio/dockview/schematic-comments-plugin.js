/**
 * Live Native RNL 0.6.6 Comments Dockview Panel Plugin for AInalog.
 *
 * Mirrors the active RNL Document's real `@RNL(type="comment")` threads
 * (`doc.levels[current].comments`) without duplicating storage or drawing layers.
 * All drawing tools delegate to RNL Viewer 0.6.6's canonical native commands.
 */

import { command } from '../rnl-commands.js';
import {
  buildNativeCommentsAiPrompt,
  extractRawCommentRecords,
  formatCommentsAsRnl,
  formatSelectedTargetLabel,
} from '../../../../modules/schematic/comments-bridge.js';
import { setActiveThread, threadsOf } from '../../vendor/rnl-viewer/comments.js';
import { current, doc, selected } from '../../vendor/rnl-viewer/state.js';

export { formatCommentsAsRnl };

export function registerSchematicCommentsPlugin({
  ui,
  getCircuitName = () => '5T-OTA',
  onSendToAi = null,
  notify = () => {},
} = {}) {
  if (typeof ui?.registerPanel !== 'function') return null;

  return ui.registerPanel({
    id: 'rnl-comments',
    title: '原理图批注',
    defaultPosition: 'floating',
    mount(container) {
      container.replaceChildren();
      container.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;font-family:var(--cd-font-sans,system-ui,sans-serif);color:var(--cd-ink,#162831);background:var(--cd-surface,#fff);';

      const el = (tag, text, css) => {
        const node = document.createElement(tag);
        if (text != null) node.textContent = text;
        if (css) node.style.cssText = css;
        return node;
      };

      const toolbar = el('div', null, 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid var(--cd-line,#d8e3dd);background:var(--cd-surface-subtle,#f6faf8);');
      const list = el('div', null, 'flex:1;overflow:auto;padding:10px;display:flex;flex-direction:column;gap:8px;');
      const footer = el('div', null, 'padding:8px 10px;border-top:1px solid var(--cd-line,#d8e3dd);display:flex;gap:6px;align-items:center;justify-content:flex-end;background:var(--cd-surface-subtle,#f6faf8);');

      const btnCss = 'padding:4px 9px;border-radius:6px;border:1px solid var(--cd-line-strong,#b7ccc1);background:var(--cd-surface,#fff);color:var(--cd-ink,#162831);cursor:pointer;font-size:11.5px;font-weight:600;';
      const primaryCss = 'padding:4px 10px;border-radius:6px;border:1px solid var(--cd-accent,#178868);background:var(--cd-accent,#178868);color:#fff;cursor:pointer;font-size:11.5px;font-weight:600;';

      const commentSelBtn = el('button', '💬 批注选中对象', primaryCss);
      commentSelBtn.onclick = () => command('comment-selection');
      const rectBtn = el('button', '▭ 框选', btnCss);
      rectBtn.onclick = () => command('comment-rectangle');
      const arrowBtn = el('button', '↗ 箭头', btnCss);
      arrowBtn.onclick = () => command('comment-arrow');
      const pointBtn = el('button', '● 标记', btnCss);
      pointBtn.onclick = () => command('comment-point');
      const penBtn = el('button', '✎ 矢量画笔 (B)', btnCss);
      penBtn.onclick = () => command('comment-pen');
      const sidebarBtn = el('button', '原生侧边面板', btnCss);
      sidebarBtn.onclick = () => command('panel-comments');

      toolbar.append(commentSelBtn, rectBtn, arrowBtn, pointBtn, penBtn, sidebarBtn);

      const copyBtn = el('button', '复制 @RNL', btnCss);
      copyBtn.onclick = async () => {
        const raw = extractRawCommentRecords(doc) || formatCommentsAsRnl(doc?.levels?.[current]?.comments || []);
        if (!raw) {
          notify('当前原理图暂无原生 @RNL 批注。', { kind: 'info' });
          return;
        }
        try {
          await navigator.clipboard?.writeText?.(raw);
          notify('已复制原生 @RNL(type="comment") 记录。');
        } catch {
          notify('剪贴板不可用，请手动复制源码中的 @RNL 批注。', { kind: 'warning' });
        }
      };

      const aiBtn = el('button', '发送给 AI Agent', primaryCss);
      aiBtn.onclick = async () => {
        const prompt = buildNativeCommentsAiPrompt(doc, current);
        if (!prompt) {
          notify('当前层级暂无可发送的批注，请先选中器件/导线添加批注。', { kind: 'info' });
          return;
        }
        if (typeof onSendToAi === 'function') {
          await onSendToAi(prompt);
        } else {
          try { await navigator.clipboard?.writeText?.(prompt); } catch {}
          notify('已将批注指令复制到剪贴板。');
        }
      };

      footer.append(copyBtn, aiBtn);
      container.append(toolbar, list, footer);

      function render() {
        const selLabel = formatSelectedTargetLabel(doc, selected);
        commentSelBtn.textContent = selLabel ? `💬 批注 ${selLabel}` : '💬 批注对象';

        list.replaceChildren();
        const level = doc?.levels?.[current];
        const threads = level ? threadsOf(level) : [];
        if (!threads.length) {
          list.append(
            el(
              'p',
              `当前电路（${getCircuitName()}）暂无原生 RNL 批注。\n\n操作方式：\n1. 在原理图点击选中任意元件（如 #M4）或导线（如 &vout），按 C 或点上方「批注对象」即可绑定批注。\n2. 按 B 或点「矢量画笔」可自由手绘圈注（支持橡皮擦 X、5 色图层、撤销/重做，随画布缩放平移联动）。`,
              'font-size:12px;color:var(--cd-muted,#60767e);line-height:1.65;white-space:pre-line;margin:12px 4px;',
            ),
          );
          return;
        }

        for (const thread of threads) {
          const root = thread.root;
          const card = el(
            'div',
            null,
            `padding:8px 10px;border:1px solid var(--cd-line,#d8e3dd);border-left:3px solid var(--cd-accent,#178868);border-radius:7px;background:var(--cd-surface,#fff);cursor:pointer;${thread.resolved ? 'opacity:0.65;' : ''}`,
          );
          card.onclick = () => setActiveThread(thread.key);
          const head = el('div', null, 'display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;font-size:11px;color:var(--cd-muted,#60767e);');
          const tag = root.anchor ? `对象 ${root.anchor}` : '层级批注';
          const marksCount = thread.comments.reduce((n, c) => n + (c.marks?.length || 0), 0);
          head.append(
            el('strong', `${tag}${root.layer ? ` · ${root.layer}` : ''}`, 'color:var(--cd-ink,#162831);font-size:11.5px;'),
            el('span', `${thread.resolved ? '已解决' : '未解决'}${marksCount ? ` · ${marksCount} 图形` : ''}${thread.comments.length > 1 ? ` · ${thread.comments.length - 1} 回复` : ''}`),
          );
          const body = el('div', root.text || '(矢量手绘草图)', 'font-size:12.5px;line-height:1.5;white-space:pre-wrap;');
          card.append(head, body);
          list.append(card);
        }
      }

      const events = ['viewer-selection', 'viewer-level', 'document-shown', 'comments-changed', 'comment-thread-active', 'sketch-changed'];
      for (const name of events) window.addEventListener(name, render);
      render();

      return () => {
        for (const name of events) window.removeEventListener(name, render);
      };
    },
  });
}
