/**
 * RNL-compatible Schematic Comment & Freehand Sketch Dockview Plugin for AInalog.
 *
 * Inspired by RNL Viewer 0.6.6 (`comments-panel.js` + `comment-sketch.js`):
 * - Transparent freehand sketch overlay on top of the schematic canvas (#canvas)
 *   with pen, color layers, eraser, undo, and clear.
 * - Structured text comments stored in localStorage and serializable as standard
 *   `@RNL(type="comment")` records (preserving SPICE/Spectre simulator compatibility).
 * - One-click "发送到 AI Agent" to discuss annotated circuit regions directly.
 */

const COMMENTS_STORAGE_KEY = 'ainalog.rnl-comments.v1';
const LAYER_COLORS = ['#e11d48', '#2563eb', '#178868', '#d97706', '#7c3aed'];

function readSavedComments() {
  try {
    const raw = localStorage.getItem(COMMENTS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeSavedComments(list) {
  try {
    localStorage.setItem(COMMENTS_STORAGE_KEY, JSON.stringify(list));
  } catch {}
}

export function formatCommentsAsRnl(comments = []) {
  if (!comments.length) return '';
  return comments
    .map((c, idx) => {
      const safeText = String(c.text || '').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
      const target = c.target ? ` @TARGET("${String(c.target).replace(/"/g, '\\"')}");` : '';
      const layer = c.color ? ` @LAYER("${c.color}");` : '';
      return `* @RNL(type="comment", id="c${idx + 1}") {${target}${layer} @TEXT("${safeText}") }`;
    })
    .join('\n');
}

export function registerSchematicCommentsPlugin({
  ui,
  getCircuitName = () => '5T-OTA',
  onSendToAi = null,
  notify = () => {},
} = {}) {
  if (typeof ui?.registerPanel !== 'function') return null;

  let comments = readSavedComments();
  let sketchActive = false;
  let tool = 'pen'; // 'pen' | 'eraser'
  let activeColor = LAYER_COLORS[0];
  let strokes = [];
  let currentStroke = null;
  let overlayCanvas = null;
  let overlayCtx = null;

  function ensureOverlayCanvas() {
    const host = document.querySelector('main.drawing') || document.getElementById('app');
    if (!host) return null;
    if (overlayCanvas && overlayCanvas.isConnected) return overlayCanvas;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    const cv = document.createElement('canvas');
    cv.id = 'studio-rnl-sketch-overlay';
    cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:25;pointer-events:none;touch-action:none;';
    host.append(cv);
    overlayCanvas = cv;
    overlayCtx = cv.getContext('2d');
    syncCanvasSize();
    window.addEventListener('resize', syncCanvasSize);

    let drawing = false;
    const pt = (ev) => {
      const r = cv.getBoundingClientRect();
      return { x: ev.clientX - r.left, y: ev.clientY - r.top };
    };
    cv.addEventListener('pointerdown', (ev) => {
      if (!sketchActive) return;
      ev.preventDefault();
      cv.setPointerCapture(ev.pointerId);
      drawing = true;
      const p = pt(ev);
      if (tool === 'eraser') {
        strokes = strokes.filter((s) => !s.points.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 16));
        redrawStrokes();
      } else {
        currentStroke = { color: activeColor, width: 3, points: [p] };
        strokes.push(currentStroke);
        redrawStrokes();
      }
    });
    cv.addEventListener('pointermove', (ev) => {
      if (!drawing || !sketchActive) return;
      const p = pt(ev);
      if (tool === 'eraser') {
        strokes = strokes.filter((s) => !s.points.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 16));
        redrawStrokes();
      } else if (currentStroke) {
        currentStroke.points.push(p);
        redrawStrokes();
      }
    });
    const end = () => {
      drawing = false;
      currentStroke = null;
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    return cv;
  }

  function syncCanvasSize() {
    if (!overlayCanvas) return;
    const r = overlayCanvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    overlayCanvas.width = Math.max(1, Math.round(r.width * dpr));
    overlayCanvas.height = Math.max(1, Math.round(r.height * dpr));
    if (overlayCtx) overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    redrawStrokes();
  }

  function redrawStrokes() {
    if (!overlayCanvas || !overlayCtx) return;
    const r = overlayCanvas.getBoundingClientRect();
    overlayCtx.clearRect(0, 0, r.width, r.height);
    for (const s of strokes) {
      if (!s.points.length) continue;
      overlayCtx.beginPath();
      overlayCtx.strokeStyle = s.color;
      overlayCtx.lineWidth = s.width;
      overlayCtx.lineCap = 'round';
      overlayCtx.lineJoin = 'round';
      overlayCtx.moveTo(s.points[0].x, s.points[0].y);
      for (let i = 1; i < s.points.length; i++) overlayCtx.lineTo(s.points[i].x, s.points[i].y);
      overlayCtx.stroke();
    }
  }

  function setSketchActive(flag) {
    sketchActive = Boolean(flag);
    const cv = ensureOverlayCanvas();
    if (cv) {
      syncCanvasSize();
      cv.style.pointerEvents = sketchActive ? 'auto' : 'none';
      cv.style.cursor = sketchActive ? (tool === 'eraser' ? 'cell' : 'crosshair') : 'default';
    }
  }

  return ui.registerPanel({
    id: 'rnl-comments',
    title: '原理图批注',
    defaultPosition: 'right',
    minimumWidth: 280,
    mount(container) {
      container.style.cssText = 'display:flex;flex-direction:column;gap:10px;padding:12px;height:100%;box-sizing:border-box;overflow:auto;font-family:var(--cd-font-sans,sans-serif);font-size:13px;';
      const el = (tag, text, style = '') => {
        const n = document.createElement(tag);
        if (text !== undefined) n.textContent = text;
        if (style) n.style.cssText = style;
        return n;
      };

      const render = () => {
        container.replaceChildren();

        // 1. Sketch toolbar
        const sketchCard = el('div', undefined, 'padding:10px;border:1px solid var(--cd-line,#d8e3dd);border-radius:8px;background:var(--cd-surface-subtle,#f5f9f7);display:flex;flex-direction:column;gap:8px;');
        sketchCard.append(el('strong', '画布手绘圈注（RNL Sketch）', 'font-size:12.5px;'));
        const row = el('div', undefined, 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;');

        const toggleBtn = el('button', sketchActive ? '✓ 退出画笔模式' : '✎ 开启画布圈注', `padding:5px 10px;border-radius:6px;border:1px solid var(--cd-accent,#178868);background:${sketchActive ? 'var(--cd-accent,#178868)' : '#fff'};color:${sketchActive ? '#fff' : 'var(--cd-accent,#178868)'};font-weight:600;cursor:pointer;font-size:12px;`);
        toggleBtn.type = 'button';
        toggleBtn.onclick = () => {
          setSketchActive(!sketchActive);
          render();
          notify(sketchActive ? '画布圈注已开启：可直接在原理图上自由画圈标注。' : '已退出画布圈注模式，恢复原理图交互。');
        };

        const eraserBtn = el('button', tool === 'eraser' ? '橡皮擦(开)' : '橡皮擦', `padding:5px 8px;border-radius:6px;border:1px solid var(--cd-line-strong,#b7ccc1);background:${tool === 'eraser' ? '#fef2f0' : '#fff'};cursor:pointer;font-size:12px;`);
        eraserBtn.type = 'button';
        eraserBtn.onclick = () => {
          tool = tool === 'eraser' ? 'pen' : 'eraser';
          if (!sketchActive) setSketchActive(true);
          else setSketchActive(true);
          render();
        };

        const undoBtn = el('button', '撤销', 'padding:5px 8px;border-radius:6px;border:1px solid var(--cd-line,#d8e3dd);background:#fff;cursor:pointer;font-size:12px;');
        undoBtn.type = 'button';
        undoBtn.disabled = strokes.length === 0;
        undoBtn.onclick = () => { strokes.pop(); redrawStrokes(); render(); };

        const clearBtn = el('button', '清空笔迹', 'padding:5px 8px;border-radius:6px;border:1px solid var(--cd-line,#d8e3dd);background:#fff;cursor:pointer;font-size:12px;');
        clearBtn.type = 'button';
        clearBtn.disabled = strokes.length === 0;
        clearBtn.onclick = () => { strokes = []; redrawStrokes(); render(); };

        row.append(toggleBtn, eraserBtn, undoBtn, clearBtn);

        const colors = el('div', undefined, 'display:flex;gap:6px;align-items:center;');
        colors.append(el('span', '图层颜色：', 'font-size:11.5px;color:var(--cd-muted,#60767e);'));
        for (const c of LAYER_COLORS) {
          const dot = el('button', '', `width:18px;height:18px;border-radius:999px;background:${c};border:${activeColor === c ? '2.5px solid #162831' : '1px solid rgba(0,0,0,0.2)'};cursor:pointer;`);
          dot.type = 'button';
          dot.onclick = () => { activeColor = c; tool = 'pen'; if (sketchActive) setSketchActive(true); render(); };
          colors.append(dot);
        }
        sketchCard.append(row, colors);
        container.append(sketchCard);

        // 2. Add text comment form
        const form = el('form', undefined, 'display:flex;flex-direction:column;gap:6px;padding:10px;border:1px solid var(--cd-line,#d8e3dd);border-radius:8px;background:#fff;');
        form.append(el('strong', '添加 @RNL 原理图注释', 'font-size:12.5px;'));
        const targetInp = el('input', undefined, 'padding:6px 8px;border:1px solid var(--cd-line-strong,#b7ccc1);border-radius:6px;font-size:12px;');
        targetInp.placeholder = '关联器件或节点（可选，如 #M1 / &vout）';
        const textInp = el('textarea', undefined, 'padding:6px 8px;border:1px solid var(--cd-line-strong,#b7ccc1);border-radius:6px;font-size:12px;resize:vertical;');
        textInp.rows = 2;
        textInp.placeholder = '输入审阅注释或修改建议…';
        const addBtn = el('button', '+ 添加注释', 'padding:6px 12px;border-radius:6px;border:none;background:var(--cd-accent,#178868);color:#fff;font-weight:600;cursor:pointer;font-size:12px;align-self:flex-start;');
        addBtn.type = 'submit';
        form.onsubmit = (ev) => {
          ev.preventDefault();
          const text = textInp.value.trim();
          if (!text) return;
          comments = [
            { id: Date.now().toString(36), target: targetInp.value.trim(), text, color: activeColor, at: new Date().toLocaleTimeString() },
            ...comments,
          ];
          writeSavedComments(comments);
          render();
          notify('已添加原理图注释。');
        };
        form.append(targetInp, textInp, addBtn);
        container.append(form);

        // 3. Comment list + export / send to AI
        const listHead = el('div', undefined, 'display:flex;justify-content:space-between;align-items:center;gap:6px;');
        listHead.append(el('strong', `注释列表 (${comments.length})`, 'font-size:12.5px;'));
        const listActions = el('div', undefined, 'display:flex;gap:6px;');

        const copyRnlBtn = el('button', '复制 @RNL', 'padding:4px 8px;border-radius:5px;border:1px solid var(--cd-line-strong,#b7ccc1);background:#fff;cursor:pointer;font-size:11.5px;');
        copyRnlBtn.type = 'button';
        copyRnlBtn.disabled = comments.length === 0;
        copyRnlBtn.onclick = async () => {
          const out = formatCommentsAsRnl(comments);
          try { await navigator.clipboard.writeText(out); notify('已复制 @RNL(type="comment") 注释记录。'); }
          catch { notify('请手动复制注释。'); }
        };

        const sendAiBtn = el('button', '发给 AI 讨论', 'padding:4px 8px;border-radius:5px;border:none;background:var(--cd-accent-soft,#e7f6f0);color:var(--cd-accent-ink,#115e48);font-weight:600;cursor:pointer;font-size:11.5px;');
        sendAiBtn.type = 'button';
        sendAiBtn.disabled = comments.length === 0;
        sendAiBtn.onclick = () => {
          const prompt = `以下是我在 ${getCircuitName()} 原理图上标记的批注，请结合电路帮我分析并给出修改方案：\n\n${formatCommentsAsRnl(comments)}`;
          onSendToAi?.(prompt);
          notify('已将原理图批注发送到 AI 面板。');
        };

        listActions.append(copyRnlBtn, sendAiBtn);
        listHead.append(listActions);
        container.append(listHead);

        if (!comments.length) {
          container.append(el('p', '暂无注释。可点击上方「开启画布圈注」直接在电路上画圈，或在上方输入文字批注。', 'margin:0;color:var(--cd-muted,#60767e);font-size:12px;'));
        } else {
          for (const item of comments) {
            const card = el('div', undefined, `padding:8px 10px;border:1px solid var(--cd-line,#d8e3dd);border-left:3.5px solid ${item.color || '#178868'};border-radius:6px;background:#fff;display:flex;flex-direction:column;gap:4px;`);
            const top = el('div', undefined, 'display:flex;justify-content:space-between;align-items:center;font-size:11px;color:var(--cd-muted,#60767e);');
            top.append(el('span', `${item.target || '全局画布'} · ${item.at || ''}`));
            const del = el('button', '删除', 'border:none;background:transparent;color:#c23b2b;cursor:pointer;font-size:11px;');
            del.type = 'button';
            del.onclick = () => {
              comments = comments.filter((c) => c.id !== item.id);
              writeSavedComments(comments);
              render();
            };
            top.append(del);
            card.append(top, el('div', item.text, 'font-size:12.5px;line-height:1.45;color:var(--cd-ink,#162831);'));
            container.append(card);
          }
        }
      };

      render();
    },
    unmount() {
      setSketchActive(false);
      overlayCanvas?.remove?.();
      overlayCanvas = null;
      overlayCtx = null;
    },
  });
}
