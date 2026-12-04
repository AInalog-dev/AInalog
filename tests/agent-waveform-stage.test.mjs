import test from 'node:test';
import assert from 'node:assert/strict';

import { mapSpiceOwlUiPatchToCoDesign } from '../apps/web/remote/ai/protocol.js';
import { mountMultiStripView } from '../modules/waveforms/strips.js';

function createFakeDom() {
  const makeEl = (tag) => {
    const listeners = new Map();
    const attrs = new Map();
    const classes = new Set();
    const el = {
      tagName: String(tag).toUpperCase(),
      children: [],
      parentElement: null,
      style: {},
      dataset: {},
      hidden: false,
      disabled: false,
      title: '',
      type: '',
      checked: false,
      _text: '',
      clientWidth: 720,
      clientHeight: 280,
      get className() { return [...classes].join(' '); },
      set className(val) {
        classes.clear();
        for (const c of String(val || '').split(/\s+/).filter(Boolean)) classes.add(c);
      },
      classList: {
        add(...xs) { xs.forEach(x => classes.add(x)); },
        remove(...xs) { xs.forEach(x => classes.delete(x)); },
        toggle(x, force) {
          const on = force === undefined ? !classes.has(x) : Boolean(force);
          if (on) classes.add(x); else classes.delete(x);
          return on;
        },
        contains: x => classes.has(x),
      },
      get textContent() {
        if (this.children.length) return this._text + this.children.map(c => c.textContent).join('');
        return this._text;
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this.children.length = 0;
      },
      append(...nodes) {
        for (const n of nodes) {
          if (typeof n === 'string') {
            this.children.push({ tagName: '#TEXT', textContent: n, children: [] });
          } else if (n) {
            n.parentElement = this;
            this.children.push(n);
          }
        }
      },
      replaceChildren(...nodes) {
        this.children.length = 0;
        this._text = '';
        this.append(...nodes);
      },
      remove() {
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter(c => c !== this);
          this.parentElement = null;
        }
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener() {},
      click() { this.onclick?.({}); },
      closest() { return null; },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        const walk = (node) => {
          for (const ch of node.children || []) {
            if (cls && ch.classList?.contains(cls)) out.push(ch);
            else if (!cls && ch.tagName === sel.toUpperCase()) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      getContext() {
        const calls = [];
        this._drawCalls = calls;
        return {
          setTransform() {},
          fillRect() {},
          strokeRect() {},
          beginPath() {},
          moveTo() {},
          lineTo() {},
          stroke() {},
          fill() {},
          arc() {},
          rect() {},
          clip() {},
          save() {},
          restore() {},
          setLineDash() {},
          measureText(t) { return { width: String(t || '').length * 6 }; },
          fillText(t) { calls.push(String(t)); },
        };
      },
      createTHead() {
        const th = makeEl('thead');
        th.insertRow = () => { const r = makeEl('tr'); th.append(r); return r; };
        this.append(th);
        return th;
      },
      createTBody() {
        const tb = makeEl('tbody');
        tb.insertRow = () => {
          const r = makeEl('tr');
          r.insertCell = () => { const td = makeEl('td'); r.append(td); return td; };
          tb.append(r);
          return r;
        };
        this.append(tb);
        return tb;
      },
    };
    return el;
  };
  const body = makeEl('body');
  const doc = {
    body,
    defaultView: { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} },
    createElement: makeEl,
    createTextNode: txt => ({ tagName: '#TEXT', textContent: String(txt ?? ''), children: [] }),
  };
  const root = makeEl('div');
  root.ownerDocument = doc;
  return { doc, root };
}

test('mapSpiceOwlUiPatchToCoDesign maps live debug & curated gallery open_waveforms patches', () => {
  const dbg = mapSpiceOwlUiPatchToCoDesign({
    revision: 12,
    kind: 'chipdock_action',
    payload: {
      operation: 'open_waveforms',
      mode: 'debug',
      stage_revision: 3,
      run_id: 'ota5t-174810',
      active_view_id: 'r2_pm_stb',
      title: 'R2 稳定性排查：PM 偏低 (59.6°)',
      focus_reason: '相位裕度低于 60°',
      view_count: 2,
    },
  });
  assert.equal(dbg.kind, 'waveform_focus');
  assert.match(dbg.title, /AI 实时排查波形.*PM 偏低/);
  assert.equal(dbg.waveforms.mode, 'debug');
  assert.equal(dbg.waveforms.stage_revision, 3);
  assert.equal(dbg.waveforms.view_id, 'r2_pm_stb');

  const gal = mapSpiceOwlUiPatchToCoDesign({
    revision: 19,
    kind: 'chipdock_action',
    payload: {
      operation: 'open_waveforms',
      mode: 'gallery',
      stage_revision: 4,
      run_id: 'ota5t-175345',
      active_view_id: 'stb_bode',
      title: '终版精选波形（5 组）',
      view_count: 5,
    },
  });
  assert.equal(gal.kind, 'waveform_focus');
  assert.match(gal.title, /AI 挂出终版精选波形/);
  assert.equal(gal.waveforms.mode, 'gallery');
  assert.equal(gal.waveforms.view_count, 5);
});

test('mountMultiStripView renders live Agent debug bar, v_lines, log-Y noise, raw catalog toggle, and smooth gallery switch', () => {
  const { root } = createFakeDom();
  let rawCatalogRun = null;

  const debugDataset = {
    schema: 'ainalog.waveform-stage.v1',
    primary_run_id: 'ota5t-r2',
    default_view: 'stb_pm',
    agent_stage: {
      mode: 'debug',
      revision: 1,
      title: 'R2 PM 排查',
      focus_reason: 'PM = 59.6° < 60° 目标',
      view_count: 2,
      primary_run_id: 'ota5t-r2',
    },
    views: [
      {
        id: 'stb_pm',
        label: 'STB 稳定性',
        title: 'R2 PM 排查',
        focus_reason: 'PM = 59.6° < 60° 目标',
        x_scale: 'log',
        x_label: 'freq',
        x_unit: 'Hz',
        run_id: 'ota5t-r2',
        strips: [
          {
            title: '幅度 (dB)',
            y_unit: 'dB',
            traces: [{ id: 'g', label: 'db20(loopGain)', points: [[100, 42], [1e6, 20], [5e8, 0], [2e9, -15]] }],
            ref_lines: [{ y: 0, label: '0 dB' }],
            v_lines: [{ x: 5e8, label: 'UGBW 500 MHz' }],
            markers: [{ x: 5e8, y: 0, label: 'UGBW = 500 MHz' }],
          },
        ],
      },
      {
        id: 'noise_psd',
        label: '噪声谱',
        x_scale: 'log',
        x_label: 'freq',
        x_unit: 'Hz',
        strips: [
          {
            title: '输入等效噪声',
            y_unit: 'V/√Hz',
            y_scale: 'log',
            traces: [{ id: 'in', label: 'in', points: [[1e3, 8e-8], [1e5, 8e-9], [1e7, 2.7e-9]] }],
            v_lines: [{ x: 1e6, label: '1 MHz' }],
          },
        ],
      },
    ],
  };

  const mount = mountMultiStripView(root, {
    dataset: debugDataset,
    onOpenRawCatalog: (rid) => { rawCatalogRun = rid; },
  });

  const bar = root.querySelector('.cd-ms-agent-bar');
  assert.ok(bar, 'live agent stage bar should render');
  assert.equal(bar.dataset.stageMode, 'debug');
  assert.match(bar.textContent, /AI 实时排查/);
  assert.match(bar.textContent, /PM = 59\.6° < 60° 目标/);

  const canvas = root.querySelector('.cd-ms-canvas');
  assert.ok(canvas._drawCalls.some(t => t.includes('UGBW 500 MHz')), 'v_line label should be drawn on canvas');
  assert.ok(canvas._drawCalls.some(t => t.includes('UGBW = 500 MHz')), 'marker label should be drawn on canvas');

  // Click raw catalog toggle button
  const rawBtn = root.querySelector('.cd-ms-agent-btn.is-primary') || root.querySelectorAll('.cd-ms-agent-btn').find(b => b.dataset.action === 'open-raw-catalog');
  assert.ok(rawBtn);
  rawBtn.click();
  assert.equal(rawCatalogRun, 'ota5t-r2');

  // Switch to log-Y noise view cleanly without errors
  mount.setView('noise_psd');
  assert.equal(mount.getActiveViewId(), 'noise_psd');

  // In-place smooth upgrade to final curated gallery (5 views)
  const galleryDataset = {
    schema: 'ainalog.waveform-stage.v1',
    primary_run_id: 'ota5t-r6',
    default_view: 'pvt_bode',
    agent_stage: {
      mode: 'gallery',
      revision: 2,
      title: '终版签核精选',
      focus_reason: '五工艺角全部通过',
      view_count: 5,
      primary_run_id: 'ota5t-r6',
    },
    views: Array.from({ length: 5 }, (_, i) => ({
      id: i === 0 ? 'pvt_bode' : `view_${i}`,
      label: i === 0 ? 'PVT 五角对比' : `精选图 ${i + 1}`,
      x_scale: 'linear',
      x_label: 'time',
      x_unit: 's',
      strips: [{
        title: `Strip ${i + 1}`,
        y_unit: 'V',
        traces: [{ id: 'vout', label: 'vout', points: [[0, 0.625], [1e-8, 0.675]] }],
      }],
    })),
  };

  mount.setDataset(galleryDataset, { viewId: 'pvt_bode' });
  assert.equal(mount.getActiveViewId(), 'pvt_bode');
  const galBar = root.querySelector('.cd-ms-agent-bar');
  assert.equal(galBar.dataset.stageMode, 'gallery');
  assert.match(galBar.textContent, /AI 精选 · 5 组/);
  assert.equal(root.querySelectorAll('.cd-ms-tab').length, 5);
  mount.destroy();
});
