import test from 'node:test';
import assert from 'node:assert/strict';
import { PANEL_THRESHOLDS, observePanelDensity, resolveDensity } from '../../modules/workspace/panel-density.js';
import { niceTicks, sampleAtTime } from '../../modules/waveforms/rendering.js';
import { mountSpiceOwlPanel } from '../../modules/simulation/spiceowl-panel.js';

function createFakeDom(initialRect = { width: 320, height: 300 }) {
  const winListeners = new Map();
  const resizeObservers = [];

  class FakeResizeObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = new Set();
      resizeObservers.push(this);
    }
    observe(el) { this.observed.add(el); }
    unobserve(el) { this.observed.delete(el); }
    disconnect() { this.observed.clear(); this.disconnected = true; }
    emit(el, width, height) {
      if (!this.observed.has(el)) return;
      this.cb([{ target: el, contentRect: { width, height } }]);
    }
  }

  function makeNode(tag) {
    const attrs = new Map();
    const classes = new Set();
    const nodeListeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      children: [],
      parentNode: null,
      dataset: {},
      hidden: false,
      disabled: false,
      type: '',
      title: '',
      src: '',
      href: '',
      rel: '',
      textContent: '',
      contentWindow: null,
      ownerDocument: null,
      _rect: { ...initialRect },
      getBoundingClientRect() { return { ...node._rect }; },
      classList: {
        add(...names) { names.forEach(n => classes.add(n)); },
        remove(...names) { names.forEach(n => classes.delete(n)); },
        toggle(n, force) {
          if (force === undefined) { if (classes.has(n)) classes.delete(n); else classes.add(n); }
          else if (force) classes.add(n);
          else classes.delete(n);
        },
        contains(n) { return classes.has(n); },
      },
      get className() { return [...classes].join(' '); },
      set className(val) {
        classes.clear();
        for (const part of String(val || '').split(/\s+/).filter(Boolean)) classes.add(part);
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...items) {
        for (const item of items) {
          if (!item) continue;
          if (item.parentNode) item.remove();
          item.parentNode = node;
          node.children.push(item);
        }
      },
      replaceChildren(...items) {
        for (const old of [...node.children]) old.parentNode = null;
        node.children = [];
        node.append(...items);
      },
      remove() {
        if (!node.parentNode) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
        node.parentNode = null;
      },
      addEventListener(type, fn) {
        if (!nodeListeners.has(type)) nodeListeners.set(type, new Set());
        nodeListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { nodeListeners.get(type)?.delete(fn); },
      queryAll(predicate, out = []) {
        if (predicate(node)) out.push(node);
        for (const child of node.children) {
          if (typeof child.queryAll === 'function') child.queryAll(predicate, out);
        }
        return out;
      },
    };
    return node;
  }

  const win = {
    location: { origin: 'https://chipdock-dev.github.io' },
    ResizeObserver: FakeResizeObserver,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
  };
  const doc = {
    defaultView: win,
    head: makeNode('head'),
    body: makeNode('body'),
    createElement(tag) {
      const n = makeNode(tag);
      n.ownerDocument = doc;
      return n;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.head.ownerDocument = doc;
  doc.body.ownerDocument = doc;
  return { doc, win, resizeObservers };
}

test('resolveDensity expands above enter thresholds and degrades when shrunk below exit thresholds', () => {
  const wf = PANEL_THRESHOLDS.waveforms;
  // Docked/small starts compact.
  assert.equal(resolveDensity({ width: 520, height: 240, current: 'compact', thresholds: 'waveforms' }), 'compact');
  // Crossing both enter thresholds promotes to expanded.
  assert.equal(resolveDensity({ width: wf.enterWidth, height: wf.enterHeight, current: 'compact', thresholds: 'waveforms' }), 'expanded');
  // Inside hysteresis deadband stays expanded (prevents sash drag flicker).
  assert.equal(resolveDensity({ width: wf.exitWidth + 10, height: wf.exitHeight + 10, current: 'expanded', thresholds: 'waveforms' }), 'expanded');
  // Shrinking either width OR height below exit threshold degrades even a popped-out window back to compact.
  assert.equal(resolveDensity({ width: wf.exitWidth - 1, height: 600, current: 'expanded', thresholds: 'waveforms' }), 'compact');
  assert.equal(resolveDensity({ width: 960, height: wf.exitHeight - 1, current: 'expanded', thresholds: 'waveforms' }), 'compact');
  // Non-positive sizes degrade cleanly to compact.
  assert.equal(resolveDensity({ width: 0, height: 0, current: 'expanded', thresholds: 'simulation' }), 'compact');
});

test('observePanelDensity reacts to ResizeObserver updates and cleans up on destroy', () => {
  const { doc, resizeObservers } = createFakeDom({ width: 420, height: 260 });
  const panel = doc.createElement('div');
  const changes = [];
  const handle = observePanelDensity(panel, {
    thresholds: 'ai',
    onChange(mode) { changes.push(mode); },
  });

  assert.equal(handle.getMode(), 'compact');
  assert.equal(panel.dataset.density, 'compact');
  assert.equal(panel.classList.contains('is-compact'), true);

  // Enlarge panel (e.g. popped out or maximized).
  resizeObservers[0].emit(panel, 860, 560);
  assert.equal(handle.getMode(), 'expanded');
  assert.equal(panel.dataset.density, 'expanded');
  assert.equal(panel.classList.contains('is-expanded'), true);
  assert.deepEqual(changes, ['expanded']);

  // Shrink floating/popout window small -> automatically degrades to compact.
  resizeObservers[0].emit(panel, 480, 320);
  assert.equal(handle.getMode(), 'compact');
  assert.equal(panel.dataset.density, 'compact');
  assert.deepEqual(changes, ['expanded', 'compact']);

  handle.destroy();
  assert.equal(resizeObservers[0].disconnected, true);
  resizeObservers[0].emit(panel, 1000, 800);
  assert.equal(handle.getMode(), 'compact');
});

test('niceTicks produces clean engineering ticks and sampleAtTime interpolates accurately', () => {
  const yTicks = niceTicks(0, 1, 5);
  assert.deepEqual(yTicks, [0, 0.25, 0.5, 0.75, 1]);

  const xTicks = niceTicks(0, 12e-9, 7);
  assert.equal(xTicks.length, 7);
  assert.ok(Math.abs((xTicks[1] - xTicks[0]) - 2e-9) < 1e-15);

  const pts = [[0, 0], [1e-9, 0.5], [2e-9, 1.0]];
  assert.equal(sampleAtTime(pts, 0.5e-9), 0.25);
  assert.equal(sampleAtTime(pts, 1.5e-9), 0.75);
  assert.equal(sampleAtTime(pts, -1e-9), null);
  assert.equal(sampleAtTime(pts, 3e-9), null);
});

test('mountSpiceOwlPanel renders concise compact card docked, full inline SpiceOwl when enlarged, and degrades when shrunk', async () => {
  const { doc } = createFakeDom({ width: 320, height: 360 });
  const host = doc.createElement('div');
  doc.body.append(host);

  const adapter = {
    isConnected: () => true,
    subscribe: () => () => {},
    async summary() {
      return {
        installed: true,
        running: true,
        version: '0.2.0',
        standalone_url: 'http://127.0.0.1:48123',
        hosts_count: 2,
        runs_count: 1,
        active_runs_count: 0,
        watch: { enabled: false },
        recent_runs: [{ run_id: 'run_1', label: 'rc_tran', status: 'completed', has_report: true }],
      };
    },
    async syncCircuit() { return { entry: { label: 'RC' } }; },
    async watchToggle() { return { ok: true }; },
  };

  const panel = mountSpiceOwlPanel(host, {
    adapter,
    getActiveCircuit: () => ({ label: 'RC', entryPayload: { netlist_text: 'R0 in out 1k' } }),
  });

  // Wait for initial summary refresh.
  await new Promise(resolve => setTimeout(resolve, 10));

  const root = host.children[0];
  assert.equal(root.dataset.density, 'compact');
  assert.equal(root.dataset.inlineMode, 'false');
  assert.equal(root.queryAll(n => n.dataset?.inlineSpiceowl === 'true').length, 0);

  // Enlarge/pop out Simulation panel -> embeds full SpiceOwl web interface inline.
  panel.setDensityForTest(920, 640);
  assert.equal(root.dataset.density, 'expanded');
  assert.equal(root.dataset.inlineMode, 'true');
  const inlineShells = root.queryAll(n => n.dataset?.inlineSpiceowl === 'true');
  assert.equal(inlineShells.length, 1);
  const inlineFrames = inlineShells[0].queryAll(n => n.tagName === 'IFRAME');
  assert.equal(inlineFrames.length, 1);
  assert.ok(inlineFrames[0].src.includes('http://127.0.0.1:48123/'));

  // Shrink even a popped-out window too small -> degrades back to concise compact cards.
  panel.setDensityForTest(420, 320);
  assert.equal(root.dataset.density, 'compact');
  assert.equal(root.dataset.inlineMode, 'false');
  assert.equal(root.queryAll(n => n.dataset?.inlineSpiceowl === 'true').length, 0);

  panel.destroy();
});
