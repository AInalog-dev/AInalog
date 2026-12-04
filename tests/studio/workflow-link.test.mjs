import test from 'node:test';
import assert from 'node:assert/strict';
import { mountWorkflowLink } from '../../apps/web/studio/workflow-link.js';

function createFakeToolbarDom() {
  const created = [];
  const toolbar = {
    id: 'studio-toolbar',
    children: [],
    append(...nodes) {
      for (const n of nodes) {
        n.parentElement = toolbar;
        n.isConnected = true;
        this.children.push(n);
      }
    },
  };
  const doc = {
    getElementById(id) {
      if (id === 'studio-toolbar') return toolbar;
      return toolbar.children.find((n) => n.id === id) || null;
    },
    createElement(tag) {
      const attrs = new Map();
      const el = {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        href: '',
        target: '',
        rel: '',
        title: '',
        innerHTML: '',
        isConnected: false,
        parentElement: null,
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.get(k) ?? null; },
        remove() {
          this.isConnected = false;
          const idx = toolbar.children.indexOf(this);
          if (idx >= 0) toolbar.children.splice(idx, 1);
        },
      };
      created.push(el);
      return el;
    },
  };
  return { doc, toolbar, created };
}

test('mountWorkflowLink registers Help menu command and mounts topbar intro link', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const { doc, toolbar } = createFakeToolbarDom();
  const opened = [];
  let registered = null;
  let unregistered = false;

  globalThis.document = doc;
  globalThis.window = {
    open(url, target, features) {
      opened.push({ url, target, features });
    },
  };

  try {
    const handle = mountWorkflowLink({
      registerCommand(cmd) {
        registered = cmd;
        return () => { unregistered = true; };
      },
    });

    assert.ok(registered);
    assert.equal(registered.id, 'help.workflow');
    assert.equal(registered.menu, 'help');
    assert.match(registered.label, /产品介绍/);

    const link = doc.getElementById('studio-workflow-link');
    assert.ok(link, 'should mount #studio-workflow-link into #studio-toolbar');
    assert.equal(link.className, 'studio-workflow-link');
    assert.match(link.href, /\/apps\/web\/workflow\/index\.html$/);
    assert.equal(link.target, '_blank');
    assert.equal(link.rel, 'noopener noreferrer');
    assert.match(link.innerHTML, /产品介绍/);

    registered.run();
    assert.equal(opened.length, 1);
    assert.equal(opened[0].url, link.href);
    assert.equal(opened[0].target, '_blank');

    handle.destroy();
    assert.equal(unregistered, true);
    assert.equal(toolbar.children.length, 0);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});
