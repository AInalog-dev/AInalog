// Host-owned top menubar for ChipDock.
// Replaces the vendored RNL menubar (8 mixed-language menus / 50+ entries) with
// 4 concise Chinese menus aligned with the unified Library Manager and Dockview layout,
// without modifying hash-pinned files in apps/web/vendor/rnl-viewer/.

export const STUDIO_MENUS = Object.freeze([
  Object.freeze({
    id: 'file',
    label: '文件',
    items: Object.freeze([
      Object.freeze({ id: 'project.library', label: '电路库…' }),
      Object.freeze({ id: 'project.source', label: '查看 / 编辑网表源码…' }),
      Object.freeze({ id: 'project.save_pr', label: '提交 Pull Request…', keys: 'Ctrl+S' }),
      '-',
      Object.freeze({ id: 'save', label: '下载当前网表' }),
      Object.freeze({ id: 'export-svg', label: '导出 SVG 图片…' }),
      Object.freeze({ id: 'export-png', label: '导出 PNG 图片…' }),
    ]),
  }),
  Object.freeze({
    id: 'edit',
    label: '编辑',
    items: Object.freeze([
      Object.freeze({ id: 'edit.undo', label: '撤销', keys: 'Ctrl+Z' }),
      Object.freeze({ id: 'edit.redo', label: '重做', keys: 'Ctrl+Y' }),
      '-',
      Object.freeze({ id: 'edit.insert_instance', label: '插入器件…', keys: 'I' }),
      '-',
      Object.freeze({ id: 'comment-selection', label: '批注选中对象…', keys: 'C' }),
      Object.freeze({ id: 'comment-rectangle', label: '矩形框批注', check: true }),
      Object.freeze({ id: 'comment-arrow', label: '箭头批注', keys: 'A', check: true }),
      Object.freeze({ id: 'comment-point', label: '点标记批注', keys: 'P', check: true }),
      Object.freeze({ id: 'comment-pen', label: '手绘草图画笔', keys: 'B', check: true }),
      Object.freeze({ id: 'comment-eraser', label: '手绘橡皮擦', keys: 'X', check: true }),
      '-',
      Object.freeze({ id: 'descend', label: '进入子电路', keys: 'E' }),
      Object.freeze({ id: 'ascend', label: '返回上一层', keys: 'Backspace' }),
    ]),
  }),
  Object.freeze({
    id: 'view',
    label: '视图',
    items: Object.freeze([
      Object.freeze({ id: 'fit', label: '适配画布', keys: 'F' }),
      Object.freeze({ id: 'zoom-in', label: '放大', keys: 'Ctrl++' }),
      Object.freeze({ id: 'zoom-out', label: '缩小', keys: 'Ctrl+-' }),
      '-',
      Object.freeze({ id: 'background-light', label: '浅色主题', check: true, radio: true }),
      Object.freeze({ id: 'background-dark', label: '深色主题', check: true, radio: true }),
      Object.freeze({ id: 'toggle-grid', label: '显示网格', keys: 'G', check: true }),
      Object.freeze({ id: 'toggle-hover-names', label: '悬停显示名称', check: true }),
      Object.freeze({ id: 'toggle-flylines', label: '显示未连飞线', check: true }),
      Object.freeze({ id: 'toggle-comment-marks', label: '显示批注标记', check: true }),
      Object.freeze({ id: 'panel-comments', label: '批注列表面板', keys: '8', check: true }),
      Object.freeze({ id: 'toggle-netlist', label: '显示侧边栏', keys: 'Ctrl+B', check: true }),
      '-',
      Object.freeze({ id: 'plot.voltage', label: '电压探针：点击节点', check: true }),
      Object.freeze({ id: 'plot.current', label: '电流探针：点击器件', check: true }),
      Object.freeze({ id: 'plot.exit', label: '退出探针', keys: 'Esc' }),
      '-',
      Object.freeze({ id: 'window.reset', label: '恢复默认布局' }),
    ]),
  }),
  Object.freeze({
    id: 'plugins',
    label: '插件',
    items: Object.freeze([
      Object.freeze({ id: 'plugins.manage', label: '插件管理…' }),
    ]),
  }),
  Object.freeze({
    id: 'help',
    label: '帮助',
    items: Object.freeze([
      Object.freeze({ id: 'help.onboarding', label: '新手偏好向导…' }),
      Object.freeze({ id: 'help.schematic_shortcuts', label: '原理图快捷键…' }),
      Object.freeze({ id: 'help.workflow', label: '产品介绍与对比演示 ↗' }),
      Object.freeze({ id: 'window.help.demo', label: '关于 AInalog' }),
    ]),
  }),
]);

export function buildStudioMenus() {
  return STUDIO_MENUS.map((menu) => ({
    id: menu.id,
    label: menu.label,
    items: menu.items.map((item) => (typeof item === 'string' ? item : { ...item })),
  }));
}

/**
 * Mount the streamlined ChipDock menubar into `<nav id="menubar">`.
 * Keeps DOM classes and ARIA roles compatible with the existing menubar CSS.
 */
export function mountStudioMenuBar({
  bar,
  doc = bar?.ownerDocument || globalThis.document,
  win = doc?.defaultView || globalThis.window,
  menus = buildStudioMenus(),
  runCommand = () => {},
  isChecked = () => false,
  isEnabled = () => true,
  isModalOpen = () => Boolean(doc?.querySelector?.('dialog[open]')),
} = {}) {
  if (!bar) {
    return { show() {}, close() {}, refresh() {}, destroy() {} };
  }

  bar.dataset.studioMenubar = 'v2';
  bar.replaceChildren();

  let openIndex = -1;
  let activeButton = null;
  let closingPointer = false;
  let pointerPressSeq = 0;
  const menuNodes = [];

  function enabledItemsIn(listEl) {
    return [...listEl.querySelectorAll('.menu-item')].filter((btn) => !btn.disabled);
  }

  function setActive(listEl, btn) {
    for (const item of listEl.querySelectorAll('.menu-item.active')) {
      item.classList.remove('active');
    }
    activeButton = btn && !btn.disabled ? btn : null;
    if (activeButton) activeButton.classList.add('active');
  }

  function refreshMenu(index) {
    const entry = menuNodes[index];
    if (!entry) return;
    for (const { button, item } of entry.items) {
      const enabled = Boolean(isEnabled(item.id));
      button.disabled = !enabled;
      if (item.check) {
        button.setAttribute('aria-checked', String(Boolean(isChecked(item.id))));
      }
    }
  }

  function close() {
    if (openIndex < 0) return;
    const prev = menuNodes[openIndex];
    if (prev) {
      prev.title.classList.remove('at');
      prev.title.setAttribute('aria-expanded', 'false');
      prev.list.hidden = true;
      setActive(prev.list, null);
    }
    openIndex = -1;
    activeButton = null;
  }

  function open(index, { markFirst = false } = {}) {
    if (index < 0 || index >= menuNodes.length) {
      close();
      return;
    }
    if (openIndex >= 0 && openIndex !== index) {
      const prev = menuNodes[openIndex];
      prev.title.classList.remove('at');
      prev.title.setAttribute('aria-expanded', 'false');
      prev.list.hidden = true;
      setActive(prev.list, null);
    }
    openIndex = index;
    refreshMenu(index);
    const current = menuNodes[index];
    current.title.classList.add('at');
    current.title.setAttribute('aria-expanded', 'true');
    current.list.hidden = false;
    if (markFirst) {
      const first = enabledItemsIn(current.list)[0] || null;
      setActive(current.list, first);
    } else {
      setActive(current.list, null);
    }
  }

  function trigger(button, item) {
    if (button.disabled) return;
    close();
    runCommand(item.id);
  }

  menus.forEach((menuDef, index) => {
    const menuEl = doc.createElement('div');
    menuEl.className = 'menu';
    menuEl.dataset.menuId = menuDef.id;

    const titleBtn = doc.createElement('button');
    titleBtn.type = 'button';
    titleBtn.className = 'menu-title';
    titleBtn.tabIndex = -1;
    titleBtn.setAttribute('role', 'menuitem');
    titleBtn.setAttribute('aria-haspopup', 'menu');
    titleBtn.setAttribute('aria-expanded', 'false');
    const titleLabel = doc.createElement('span');
    titleLabel.className = 'label';
    titleLabel.textContent = menuDef.label;
    titleBtn.append(titleLabel);

    titleBtn.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      if (openIndex === index) close();
      else open(index);
    });
    titleBtn.addEventListener('click', (e) => {
      if (e.detail !== 0) return;
      if (openIndex === index) close();
      else open(index);
    });
    titleBtn.addEventListener('pointerenter', () => {
      if (openIndex >= 0 && openIndex !== index) open(index);
    });

    const listEl = doc.createElement('div');
    listEl.className = 'menu-list';
    listEl.setAttribute('role', 'menu');
    listEl.hidden = true;

    const itemRefs = [];
    for (const item of menuDef.items) {
      if (item === '-') {
        const sep = doc.createElement('div');
        sep.className = 'menu-separator';
        sep.setAttribute('role', 'separator');
        listEl.append(sep);
        continue;
      }
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'menu-item';
      btn.tabIndex = -1;
      btn.dataset.id = item.id;
      btn.setAttribute('role', item.check ? (item.radio ? 'menuitemradio' : 'menuitemcheckbox') : 'menuitem');
      if (item.check) btn.setAttribute('aria-checked', 'false');

      const checkEl = doc.createElement('span');
      checkEl.className = 'check';
      checkEl.setAttribute('aria-hidden', 'true');

      const labelEl = doc.createElement('span');
      labelEl.className = 'label';
      labelEl.textContent = item.label;

      const keysEl = doc.createElement('span');
      keysEl.className = 'keys';
      if (item.keys) keysEl.textContent = item.keys;

      btn.append(checkEl, labelEl, keysEl);
      btn.addEventListener('pointerenter', () => setActive(listEl, btn));
      btn.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        e.preventDefault();
      });
      btn.addEventListener('click', () => trigger(btn, item));

      listEl.append(btn);
      itemRefs.push({ button: btn, item });
    }

    listEl.addEventListener('pointerleave', () => setActive(listEl, null));
    menuEl.append(titleBtn, listEl);
    bar.append(menuEl);
    menuNodes.push({ id: menuDef.id, menu: menuEl, title: titleBtn, list: listEl, items: itemRefs });
  });

  function onKeyDown(e) {
    if (bar.hidden || openIndex < 0 || isModalOpen()) return;
    const current = menuNodes[openIndex];
    if (!current) return;
    const enabled = enabledItemsIn(current.list);

    switch (e.key) {
      case 'Escape':
        close();
        break;
      case 'ArrowRight':
        open((openIndex + 1) % menuNodes.length, { markFirst: true });
        break;
      case 'ArrowLeft':
        open((openIndex - 1 + menuNodes.length) % menuNodes.length, { markFirst: true });
        break;
      case 'ArrowDown':
      case 'ArrowUp': {
        if (!enabled.length) break;
        const up = e.key === 'ArrowUp';
        const pos = activeButton ? enabled.indexOf(activeButton) : -1;
        const next = pos < 0
          ? enabled[up ? enabled.length - 1 : 0]
          : enabled[(pos + (up ? enabled.length - 1 : 1)) % enabled.length];
        setActive(current.list, next);
        break;
      }
      case 'Enter':
      case ' ': {
        if (activeButton) {
          const ref = current.items.find((entry) => entry.button === activeButton);
          if (ref) trigger(ref.button, ref.item);
        }
        break;
      }
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  function onPointerDown(e) {
    pointerPressSeq += 1;
    closingPointer = false;
    if (openIndex < 0) return;
    const target = e.target;
    if (target && typeof target.closest === 'function' && target.closest('#menubar .menu')) return;
    closingPointer = true;
    e.preventDefault();
    e.stopPropagation();
    close();
  }

  function onSwallowAfterClose(e) {
    if (!closingPointer) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'pointerup' || e.type === 'pointercancel') {
      const seq = pointerPressSeq;
      setTimeout(() => {
        if (pointerPressSeq === seq) closingPointer = false;
      }, 0);
    }
  }

  function onCommandsChanged() {
    if (openIndex >= 0) refreshMenu(openIndex);
  }

  doc.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('pointerdown', onPointerDown, true);
  doc.addEventListener('pointerup', onSwallowAfterClose, true);
  doc.addEventListener('pointercancel', onSwallowAfterClose, true);
  doc.addEventListener('click', onSwallowAfterClose, true);
  win?.addEventListener?.('blur', close);
  win?.addEventListener?.('studio-commands-changed', onCommandsChanged);

  function show(shown) {
    const visible = Boolean(shown);
    if (!visible) close();
    bar.hidden = !visible;
    doc.body?.classList?.toggle('menubar-shown', visible);
  }

  return {
    show,
    close,
    refresh() {
      if (openIndex >= 0) refreshMenu(openIndex);
    },
    destroy() {
      close();
      doc.removeEventListener('keydown', onKeyDown, true);
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('pointerup', onSwallowAfterClose, true);
      doc.removeEventListener('pointercancel', onSwallowAfterClose, true);
      doc.removeEventListener('click', onSwallowAfterClose, true);
      win?.removeEventListener?.('blur', close);
      win?.removeEventListener?.('studio-commands-changed', onCommandsChanged);
    },
  };
}
