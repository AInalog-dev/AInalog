/**
 * Floating Freehand Pen & @RNL Comment Annotation Toolbar directly on AInalog's schematic canvas.
 */

const COLORS = [
  { id: 'red', hex: '#dc2626', label: '红' },
  { id: 'emerald', hex: '#178868', label: '绿' },
  { id: 'blue', hex: '#2563eb', label: '蓝' },
  { id: 'amber', hex: '#d97706', label: '橙' },
];

export function mountSchematicAnnotator({
  drawingHost,
  doc = drawingHost?.ownerDocument || globalThis.document,
  notify = () => {},
  onSendToAi = null,
} = {}) {
  if (!drawingHost || !doc) return { destroy() {} };

  if (doc.head && !doc.head.querySelector('style[data-ainalog-annotate]')) {
    const st = doc.createElement('style');
    st.dataset.ainalogAnnotate = '1';
    st.textContent = `
      .cg-ann-bar{position:absolute;right:14px;top:46px;z-index:26;display:flex;align-items:center;gap:6px;padding:6px 10px;border-radius:10px;background:rgba(255,255,255,.95);border:1px solid var(--cd-line,#d8e3dd);box-shadow:var(--cd-shadow-pop,0 8px 24px rgba(15,34,28,.16));backdrop-filter:blur(6px);font-family:var(--cd-font-sans,system-ui,sans-serif)}
      .cg-ann-btn{border:1px solid var(--cd-line,#d8e3dd);background:#fff;color:var(--cd-ink,#162831);border-radius:6px;padding:4px 9px;font-size:12px;font-weight:600;cursor:pointer;line-height:1.3}
      .cg-ann-btn:hover{background:var(--cd-surface-hover,#e8f3ee)}
      .cg-ann-btn.is-active{background:var(--cd-accent,#178868);border-color:var(--cd-accent,#178868);color:#fff}
      .cg-ann-swatch{width:16px;height:16px;border-radius:999px;border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.22);cursor:pointer;padding:0}
      .cg-ann-swatch.is-active{box-shadow:0 0 0 2px #162831}
      .cg-ann-canvas{position:absolute;inset:0;width:100%;height:100%;z-index:20;pointer-events:none}
      .cg-ann-canvas.is-drawing{pointer-events:auto;cursor:crosshair}
      .cg-ann-pins{position:absolute;inset:0;z-index:22;pointer-events:none}
      .cg-ann-pin{position:absolute;transform:translate(-50%,-100%);pointer-events:auto;max-width:210px;background:#fff;border:1.5px solid var(--cd-accent,#178868);border-radius:8px;padding:5px 8px;box-shadow:0 6px 18px rgba(15,34,28,.16);font-size:12px;color:#162831}
      .cg-ann-pin-head{display:flex;align-items:center;justify-content:space-between;gap:6px;font-weight:700;font-size:11px;margin-bottom:2px}
      .cg-ann-pin-del{border:0;background:transparent;color:#83979f;cursor:pointer;font-size:13px;padding:0 2px}
      .cg-ann-pin-del:hover{color:#c23b2b}
      .cg-ann-editor{position:absolute;z-index:30;transform:translate(-50%,-100%);width:220px;background:#fff;border:1.5px solid var(--cd-accent,#178868);border-radius:8px;padding:8px;box-shadow:0 10px 26px rgba(15,34,28,.2);display:flex;flex-direction:column;gap:6px;pointer-events:auto}
      .cg-ann-editor input{width:100%;box-sizing:border-box;padding:5px 7px;border:1px solid var(--cd-line-strong,#b7ccc1);border-radius:5px;font-size:12px;outline:none}
      .cg-ann-editor-row{display:flex;justify-content:flex-end;gap:6px}
    `;
    doc.head.append(st);
  }

  drawingHost.style.position = drawingHost.style.position || 'relative';
  const canvas = doc.createElement('canvas');
  canvas.className = 'cg-ann-canvas';
  const pinsLayer = doc.createElement('div');
  pinsLayer.className = 'cg-ann-pins';
  const bar = doc.createElement('div');
  bar.className = 'cg-ann-bar';
  bar.setAttribute('aria-label', '原理图画笔与批注工具栏');
  drawingHost.append(canvas, pinsLayer, bar);

  let mode = 'off'; // 'off' | 'pen' | 'note'
  let activeColor = COLORS[0].hex;
  const strokes = [];
  const notes = [];
  let activeStroke = null;

  function syncCanvasSize() {
    const rect = drawingHost.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      redraw();
    }
  }

  function redraw() {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const s of strokes) {
      if (!s.points.length) continue;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width || 2.5;
      ctx.beginPath();
      ctx.moveTo(s.points[0][0] * canvas.width, s.points[0][1] * canvas.height);
      for (let i = 1; i < s.points.length; i++) {
        ctx.lineTo(s.points[i][0] * canvas.width, s.points[i][1] * canvas.height);
      }
      ctx.stroke();
    }
  }

  function renderPins() {
    pinsLayer.replaceChildren();
    notes.forEach((n, idx) => {
      const pin = doc.createElement('div');
      pin.className = 'cg-ann-pin';
      pin.style.left = `${(n.x * 100).toFixed(2)}%`;
      pin.style.top = `${(n.y * 100).toFixed(2)}%`;
      pin.style.borderColor = n.color;
      const head = doc.createElement('div');
      head.className = 'cg-ann-pin-head';
      head.style.color = n.color;
      const title = doc.createElement('span');
      title.textContent = `批注 #${idx + 1}`;
      const del = doc.createElement('button');
      del.type = 'button';
      del.className = 'cg-ann-pin-del';
      del.textContent = '×';
      del.onclick = () => { notes.splice(idx, 1); renderPins(); };
      head.append(title, del);
      const body = doc.createElement('div');
      body.textContent = n.text;
      pin.append(head, body);
      pinsLayer.append(pin);
    });
  }

  function buildRnlCommentText() {
    const lines = [];
    notes.forEach((n, idx) => {
      const safe = n.text.replace(/"/g, '\\"');
      lines.push(`* @RNL(type="comment", id="c${idx + 1}", color="${n.color}") { @NOTE("${safe}") @AT(${Math.round(n.x * 1000)}, ${Math.round(n.y * 1000)}) }`);
    });
    if (strokes.length) {
      lines.push(`* @RNL(type="comment", kind="sketch", strokes=${strokes.length}) { @NOTE("画布手绘圈注 ${strokes.length} 处") }`);
    }
    return lines.join('\n');
  }

  function renderBar() {
    bar.replaceChildren();
    const mkBtn = (label, active, onclick) => {
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'cg-ann-btn' + (active ? ' is-active' : '');
      b.textContent = label;
      b.onclick = onclick;
      return b;
    };

    bar.append(
      mkBtn('✎ 画笔', mode === 'pen', () => {
        mode = mode === 'pen' ? 'off' : 'pen';
        canvas.classList.toggle('is-drawing', mode !== 'off');
        renderBar();
      }),
      mkBtn('💬 批注', mode === 'note', () => {
        mode = mode === 'note' ? 'off' : 'note';
        canvas.classList.toggle('is-drawing', mode !== 'off');
        renderBar();
      }),
    );

    for (const c of COLORS) {
      const sw = doc.createElement('button');
      sw.type = 'button';
      sw.className = 'cg-ann-swatch' + (activeColor === c.hex ? ' is-active' : '');
      sw.style.background = c.hex;
      sw.title = c.label;
      sw.onclick = () => { activeColor = c.hex; renderBar(); };
      bar.append(sw);
    }

    bar.append(
      mkBtn('撤销', false, () => {
        if (strokes.length) { strokes.pop(); redraw(); }
        else if (notes.length) { notes.pop(); renderPins(); }
      }),
      mkBtn('清空', false, () => {
        strokes.length = 0; notes.length = 0; redraw(); renderPins();
      }),
      mkBtn('复制 @RNL', false, async () => {
        const txt = buildRnlCommentText();
        if (!txt) { notify('请先用画笔画圈或点击画布添加批注。', { kind: 'warning' }); return; }
        try {
          await doc.defaultView?.navigator?.clipboard?.writeText?.(txt);
          notify('已复制 @RNL 批注记录。');
        } catch { notify(txt); }
      }),
      mkBtn('发送给 AI', false, () => {
        const txt = buildRnlCommentText();
        if (!txt) { notify('请先用画笔画圈或点击画布添加批注。', { kind: 'warning' }); return; }
        const prompt = `请根据以下原理图批注修改当前电路：\n${txt}`;
        if (typeof onSendToAi === 'function') {
          onSendToAi(prompt);
        } else {
          notify('已生成批注，请先打开 AI 面板。', { kind: 'warning' });
        }
      }),
    );
  }

  let activeEditor = null;
  function closeEditor() {
    if (activeEditor) { activeEditor.remove(); activeEditor = null; }
  }
  function openInlineNoteEditor(x, y) {
    closeEditor();
    const box = doc.createElement('div');
    box.className = 'cg-ann-editor';
    box.style.left = `${(x * 100).toFixed(2)}%`;
    box.style.top = `${(y * 100).toFixed(2)}%`;
    box.style.borderColor = activeColor;
    const inp = doc.createElement('input');
    inp.type = 'text';
    inp.placeholder = '输入批注（回车保存）…';
    const row = doc.createElement('div');
    row.className = 'cg-ann-editor-row';
    const cancel = doc.createElement('button');
    cancel.type = 'button'; cancel.className = 'cg-ann-btn'; cancel.textContent = '取消';
    cancel.onclick = closeEditor;
    const ok = doc.createElement('button');
    ok.type = 'button'; ok.className = 'cg-ann-btn is-active'; ok.textContent = '添加';
    const commit = () => {
      const val = inp.value.trim();
      if (val) { notes.push({ x, y, text: val, color: activeColor }); renderPins(); }
      closeEditor();
    };
    ok.onclick = commit;
    inp.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeEditor(); }
    };
    row.append(cancel, ok);
    box.append(inp, row);
    pinsLayer.append(box);
    activeEditor = box;
    inp.focus();
  }

  canvas.addEventListener('pointerdown', (ev) => {
    if (mode === 'off') return;
    syncCanvasSize();
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, (ev.clientY - rect.top) / Math.max(1, rect.height)));
    if (mode === 'note') {
      openInlineNoteEditor(x, y);
      return;
    }
    canvas.setPointerCapture?.(ev.pointerId);
    activeStroke = { color: activeColor, width: 2.5, points: [[x, y]] };
    strokes.push(activeStroke);
    redraw();
  });

  canvas.addEventListener('pointermove', (ev) => {
    if (!activeStroke) return;
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, (ev.clientY - rect.top) / Math.max(1, rect.height)));
    activeStroke.points.push([x, y]);
    redraw();
  });

  const endStroke = () => { activeStroke = null; };
  canvas.addEventListener('pointerup', endStroke);
  canvas.addEventListener('pointercancel', endStroke);

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(syncCanvasSize) : null;
  ro?.observe(drawingHost);
  syncCanvasSize();
  renderBar();

  return {
    getAnnotations: () => ({ strokes: strokes.length, notes: [...notes], rnl: buildRnlCommentText() }),
    destroy() { ro?.disconnect?.(); canvas.remove(); pinsLayer.remove(); bar.remove(); },
  };
}
