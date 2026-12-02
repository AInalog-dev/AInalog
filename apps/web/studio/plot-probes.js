/**
 * Schematic Plot probe mode + Virtuoso-style right-click context menu on #canvas.
 * Preserves right-drag box zoom while letting clean right-clicks plot V(net) or I(dev) directly.
 */
export function attachSchematicProbeControls({
  canvasHost,
  getDoc,
  getCurrentLevel,
  getSelected,
  getView,
  hitsAt,
  selectObject,
  fit,
  getMode,
  setMode,
  canProbeNow,
  onProbe,
  notify,
}) {
  let suppressSelectionProbe = false;
  let activeCtxMenu = null;
  const closeCtxMenu = () => {
    if (activeCtxMenu) {
      activeCtxMenu.remove();
      activeCtxMenu = null;
    }
  };

  const onPointerDownDoc = e => {
    if (activeCtxMenu && !activeCtxMenu.contains(e.target)) closeCtxMenu();
  };
  const onKeyDown = e => {
    if (e.key === 'Escape') {
      if (activeCtxMenu) { closeCtxMenu(); return; }
      if (getMode() !== 'none') { setMode('none'); notify('已退出探针。'); }
    }
  };
  const onSelection = () => {
    const mode = getMode();
    if (mode === 'none' || suppressSelectionProbe) return;
    const doc = getDoc();
    const object = doc?.objects[getSelected()];
    if (!object) return;
    void onProbe(object, mode, { direct: false });
  };

  document.addEventListener('pointerdown', onPointerDownDoc, true);
  window.addEventListener('blur', closeCtxMenu);
  window.addEventListener('pagehide', closeCtxMenu, { once: true });
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('viewer-selection', onSelection);

  if (!canvasHost) return { closeCtxMenu };

  const openSchematicContextMenu = (clientX, clientY) => {
    const doc = getDoc();
    if (!doc || !doc.levels?.length) return;
    closeCtxMenu();
    const rect = canvasHost.getBoundingClientRect();
    const hitRes = hitsAt(doc.levels[getCurrentLevel()], getView(), { x: clientX - rect.left, y: clientY - rect.top });
    let targetIdx = null;
    for (const h of hitRes.hits || []) {
      const idx = h.objects?.[0];
      const obj = idx !== undefined ? doc.objects[idx] : null;
      if (obj && (obj.kind === 'net' || obj.kind === 'instance')) { targetIdx = idx; break; }
    }
    const sel = getSelected();
    if (targetIdx === null && sel !== null && sel !== undefined) {
      const curObj = doc.objects[sel];
      if (curObj && (curObj.kind === 'net' || curObj.kind === 'instance')) targetIdx = sel;
    }
    if (targetIdx !== null) {
      suppressSelectionProbe = true;
      try { selectObject(targetIdx, 'drawing'); } catch {}
      finally { suppressSelectionProbe = false; }
    }
    const targetObj = targetIdx !== null ? doc.objects[targetIdx] : null;
    const menu = document.createElement('div');
    menu.className = 'cg-sch-ctx-menu';
    menu.setAttribute('role', 'menu');
    const addBtn = (label, action, { primary = false, disabled = false, hint = '' } = {}) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cg-sch-ctx-item' + (primary ? ' is-primary' : '');
      b.setAttribute('role', 'menuitem');
      b.disabled = disabled;
      const txt = document.createElement('span'); txt.textContent = label;
      b.append(txt);
      if (hint) { const sm = document.createElement('small'); sm.textContent = hint; b.append(sm); }
      b.onclick = () => { closeCtxMenu(); void action(); };
      menu.append(b);
    };
    const addSep = () => { const s = document.createElement('div'); s.className = 'cg-sch-ctx-sep'; menu.append(s); };
    const mode = getMode();
    const canProbe = Boolean(canProbeNow());

    if (targetObj?.kind === 'net') {
      const head = document.createElement('div'); head.className = 'cg-sch-ctx-head';
      const lbl = document.createElement('span'); lbl.textContent = '网络节点';
      const code = document.createElement('code'); code.textContent = targetObj.name;
      head.append(lbl, code); menu.append(head);
      addBtn(`绘制 V(${targetObj.name}) TRAN 波形`, () => onProbe(targetObj, 'voltage', { direct: true }), { primary: true, hint: 'Plot' });
      addBtn(mode === 'voltage' ? '退出电压探针模式' : '开启连续电压探针', () => {
        if (mode === 'voltage') { setMode('none'); notify('已退出探针。'); }
        else { try { setMode('voltage'); notify('电压探针已开启：点击任意节点绘图；Esc 退出。'); } catch (err) { notify(err.message, { kind: 'warning' }); } }
      }, { disabled: !canProbe && mode !== 'voltage' });
      addSep();
      addBtn('适配原理图视图', () => fit(), { hint: 'F' });
    } else if (targetObj?.kind === 'instance') {
      const head = document.createElement('div'); head.className = 'cg-sch-ctx-head';
      const lbl = document.createElement('span'); lbl.textContent = '电路器件';
      const code = document.createElement('code'); code.textContent = targetObj.name;
      head.append(lbl, code); menu.append(head);
      addBtn(`绘制 I(${targetObj.name}) 电流 / 工作点`, () => onProbe(targetObj, 'current', { direct: true }), { primary: true, hint: 'Plot' });
      addBtn(mode === 'current' ? '退出电流探针模式' : '开启连续电流探针', () => {
        if (mode === 'current') { setMode('none'); notify('已退出探针。'); }
        else { try { setMode('current'); notify('电流探针已开启：点击器件查看电流；Esc 退出。'); } catch (err) { notify(err.message, { kind: 'warning' }); } }
      }, { disabled: !canProbe && mode !== 'current' });
      addSep();
      addBtn('适配原理图视图', () => fit(), { hint: 'F' });
    } else {
      const head = document.createElement('div'); head.className = 'cg-sch-ctx-head';
      head.textContent = '原理图探针与视图'; menu.append(head);
      addBtn('开启电压探针（点击节点）', () => { try { setMode('voltage'); notify('电压探针已开启：点击节点查看 TRAN 波形；Esc 退出。'); } catch (err) { notify(err.message, { kind: 'warning' }); } }, { disabled: !canProbe });
      addBtn('开启电流探针（点击器件）', () => { try { setMode('current'); notify('电流探针已开启：点击器件查看电流与工作点；Esc 退出。'); } catch (err) { notify(err.message, { kind: 'warning' }); } }, { disabled: !canProbe });
      if (mode !== 'none') addBtn('退出探针模式', () => { setMode('none'); notify('已退出探针。'); }, { hint: 'Esc' });
      addSep();
      addBtn('适配原理图视图', () => fit(), { hint: 'F' });
    }

    document.body.append(menu);
    const mw = menu.offsetWidth || 220, mh = menu.offsetHeight || 160;
    menu.style.left = Math.max(8, Math.min(clientX, window.innerWidth - mw - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(clientY, window.innerHeight - mh - 8)) + 'px';
    activeCtxMenu = menu;
  };

  let rightPress = null;
  canvasHost.addEventListener('pointerdown', e => {
    if (e.button === 2) {
      closeCtxMenu();
      rightPress = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
    }
  });
  canvasHost.addEventListener('pointermove', e => {
    if (rightPress && e.pointerId === rightPress.id && !rightPress.moved) {
      if (Math.hypot(e.clientX - rightPress.x, e.clientY - rightPress.y) > 5) rightPress.moved = true;
    }
  });
  canvasHost.addEventListener('pointerup', e => {
    if (rightPress && e.pointerId === rightPress.id) {
      const cleanClick = e.button === 2 && !rightPress.moved;
      rightPress = null;
      if (cleanClick) openSchematicContextMenu(e.clientX, e.clientY);
    }
  });
  canvasHost.addEventListener('pointercancel', e => { if (rightPress && e.pointerId === rightPress.id) rightPress = null; });
  canvasHost.addEventListener('contextmenu', e => {
    e.preventDefault();
    if (e.ctrlKey && !rightPress) openSchematicContextMenu(e.clientX, e.clientY);
  });

  return { closeCtxMenu };
}
