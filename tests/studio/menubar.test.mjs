import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STUDIO_MENUS, buildStudioMenus, mountStudioMenuBar } from '../../apps/web/studio/menubar.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createFakeDom() {
  class FakeClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _sync(value) {
      this._set = new Set(String(value || '').split(/\s+/).filter(Boolean));
    }
    add(...names) {
      for (const n of names) if (n) this._set.add(n);
    }
    remove(...names) {
      for (const n of names) this._set.delete(n);
    }
    toggle(name, force) {
      const next = force === undefined ? !this._set.has(name) : Boolean(force);
      if (next) this._set.add(name);
      else this._set.delete(name);
      return next;
    }
    contains(name) {
      return this._set.has(name);
    }
    toString() {
      return [...this._set].join(' ');
    }
  }

  class FakeElement {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentElement = null;
      this.dataset = {};
      this.attributes = new Map();
      this.listeners = new Map();
      this.classList = new FakeClassList(this);
      this.hidden = false;
      this.disabled = false;
      this.tabIndex = 0;
      this.textContent = '';
      this.id = '';
    }
    set className(v) {
      this.classList._sync(v);
    }
    get className() {
      return this.classList.toString();
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === 'object') {
          n.parentElement = this;
          this.children.push(n);
        }
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      this.listeners.set(type, list.filter((f) => f !== fn));
    }
    dispatch(type, event = {}) {
      const e = {
        type,
        target: this,
        detail: 0,
        button: 0,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        ...event,
      };
      for (const fn of this.listeners.get(type) || []) fn(e);
      return e;
    }
    click() {
      if (this.disabled) return;
      this.dispatch('click', { detail: 0 });
    }
    matches(selector) {
      if (selector === '.menu-item') return this.classList.contains('menu-item');
      if (selector === '.menu-item.active') return this.classList.contains('menu-item') && this.classList.contains('active');
      if (selector === '.menu-title') return this.classList.contains('menu-title');
      if (selector === '.menu') return this.classList.contains('menu');
      if (selector === '#menubar .menu') {
        return this.classList.contains('menu') && this.parentElement?.id === 'menubar';
      }
      const idMatch = selector.match(/^\[data-id="([^"]+)"\]$/);
      if (idMatch) return this.dataset.id === idMatch[1];
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  const winListeners = new Map();
  const win = {
    addEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      winListeners.set(type, list.filter((f) => f !== fn));
    },
    dispatch(type, event = {}) {
      for (const fn of winListeners.get(type) || []) fn(event);
    },
  };

  const docListeners = new Map();
  const doc = {
    defaultView: win,
    body: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    querySelector() {
      return null;
    },
    addEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      docListeners.set(type, list.filter((f) => f !== fn));
    },
    dispatch(type, event = {}) {
      const e = {
        type,
        target: doc.body,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        ...event,
      };
      for (const fn of docListeners.get(type) || []) fn(e);
      return e;
    },
  };
  doc.body = new FakeElement('body', doc);
  const bar = new FakeElement('nav', doc);
  bar.id = 'menubar';
  doc.body.append(bar);
  return { doc, win, bar };
}

test('STUDIO_MENUS keeps 5 pure-Chinese menus with a plugin center', () => {
  const menus = buildStudioMenus();
  assert.deepEqual(menus.map((m) => m.label), ['文件', '编辑', '视图', '插件', '帮助']);
  assert.equal(menus[3].items[0].id, 'plugins.manage');

  const allIds = menus.flatMap((m) => m.items.filter((i) => typeof i === 'object').map((i) => i.id));
  const fileIds = menus[0].items.filter((i) => typeof i === 'object').map((i) => i.id);

  // Unified Library Manager replaces all redundant open/include/import/remote-lib menu clutter
  assert.equal(fileIds[0], 'project.library');
  assert.equal(menus[0].items[0].label, '电路库…');

  const removedIds = [
    'new-window',
    'open',
    'include-file',
    'include-folder',
    'include-library',
    'open-url',
    'open-project',
    'load-manifest',
    'load-clipboard',
    'reload-library',
    'toggle-auto-include',
    'save-project',
    'download-manifest',
    'toggle-edit',
    'apply-edits',
    'discard-edits',
    'find-text',
    'panel-files',
    'panel-netlist',
    'panel-symbol',
    'panel-usages',
    'panel-unplaced',
    'desktop-viewer',
    'about',
    'project.import.local',
    'project.import.ssh',
    'project.library.remote',
    'project.reference',
    'simulation.local',
    'simulation.environment',
    'simulation.runs',
    'simulation.spiceowl',
  ];
  for (const id of removedIds) {
    assert.ok(!allIds.includes(id), `removed menu command "${id}" must not reappear in STUDIO_MENUS`);
  }

  // No mixed bilingual or mnemonic suffix labels like 文件(F) or 视图(V) (View)
  for (const m of STUDIO_MENUS) {
    assert.ok(!/[(&)]|View|Help|Project|Simulation|Plot|Window/.test(m.label), `unexpected clutter in label "${m.label}"`);
  }
});

test('mountStudioMenuBar refreshes dynamic states, runs commands, and supports keyboard & outside-click close', () => {
  const { doc, win, bar } = createFakeDom();
  const executed = [];
  let canUndo = false;
  let darkBg = false;

  const ctrl = mountStudioMenuBar({
    bar,
    doc,
    win,
    runCommand: (id) => executed.push(id),
    isChecked: (id) => (id === 'background-dark' ? darkBg : id === 'background-light' ? !darkBg : false),
    isEnabled: (id) => (id === 'edit.undo' ? canUndo : true),
    isModalOpen: () => false,
  });

  ctrl.show(true);
  assert.equal(bar.hidden, false);
  assert.equal(doc.body.classList.contains('menubar-shown'), true);
  assert.equal(bar.querySelectorAll('.menu-title').length, 5);

  // Open 文件 and click 电路库…
  const titles = bar.querySelectorAll('.menu-title');
  titles[0].click();
  assert.equal(titles[0].getAttribute('aria-expanded'), 'true');
  const libBtn = bar.querySelector('[data-id="project.library"]');
  assert.ok(libBtn);
  libBtn.click();
  assert.deepEqual(executed, ['project.library']);
  assert.equal(titles[0].getAttribute('aria-expanded'), 'false');

  // Open 编辑: edit.undo starts disabled, then becomes enabled dynamically
  titles[1].click();
  const undoBtn = bar.querySelector('[data-id="edit.undo"]');
  assert.equal(undoBtn.disabled, true);
  undoBtn.click();
  assert.deepEqual(executed, ['project.library']);

  canUndo = true;
  win.dispatch('studio-commands-changed');
  assert.equal(undoBtn.disabled, false);
  undoBtn.click();
  assert.deepEqual(executed, ['project.library', 'edit.undo']);

  // Open 视图: radio checkmarks reflect live state
  darkBg = true;
  titles[2].click();
  assert.equal(bar.querySelector('[data-id="background-light"]').getAttribute('aria-checked'), 'false');
  assert.equal(bar.querySelector('[data-id="background-dark"]').getAttribute('aria-checked'), 'true');

  // ArrowRight switches from 视图 -> 插件, Enter invokes first enabled item (plugins.manage)
  const rightEvt = doc.dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(rightEvt.defaultPrevented, true);
  assert.equal(titles[3].getAttribute('aria-expanded'), 'true');
  doc.dispatch('keydown', { key: 'Enter' });
  assert.deepEqual(executed, ['project.library', 'edit.undo', 'plugins.manage']);
  assert.equal(titles[3].getAttribute('aria-expanded'), 'false');

  // Escape closes an open menu cleanly
  titles[0].click();
  assert.equal(titles[0].getAttribute('aria-expanded'), 'true');
  const escEvt = doc.dispatch('keydown', { key: 'Escape' });
  assert.equal(escEvt.defaultPrevented, true);
  assert.equal(titles[0].getAttribute('aria-expanded'), 'false');

  // Outside pointerdown closes an open menu and stops propagation
  titles[0].click();
  const outsideEvt = doc.dispatch('pointerdown', { target: doc.body });
  assert.equal(outsideEvt.defaultPrevented, true);
  assert.equal(outsideEvt.propagationStopped, true);
  assert.equal(titles[0].getAttribute('aria-expanded'), 'false');

  ctrl.destroy();
});

test('studio schematic adapter mounts host menubar instead of vendored RNL menubar', () => {
  const schematicSrc = fs.readFileSync(path.join(ROOT, 'apps/web/studio/schematic.js'), 'utf8');
  assert.match(schematicSrc, /from '\.\/menubar\.js'/);
  assert.ok(!schematicSrc.includes('vendor/rnl-viewer/menubar.js'));
});
