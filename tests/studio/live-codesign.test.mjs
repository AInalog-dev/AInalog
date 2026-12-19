import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyDesignVariableEdit,
  createLiveCoDesignSync,
  parseDesignVariables,
} from '../../modules/workspace/live-sync.js';
import { logTicks } from '../../modules/waveforms/rendering.js';
import {
  fmtEng,
  formatComparisonTag,
  mountMultiStripView,
  sampleSeries,
  visibleComparisonTraces,
} from '../../modules/waveforms/strips.js';
import { renderCoDesignHistoryContent } from '../../apps/web/remote/ai/history.js';
import { loadCore } from '../../apps/web/vendor/rnl-viewer/core/core.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OTA_SCS = readFileSync(join(ROOT, 'apps/web/demo/five-t-ota.scs'), 'utf8');
const OTA_JSON = JSON.parse(readFileSync(join(ROOT, 'apps/web/demo/ota-results.json'), 'utf8'));

function createMinimalDoc() {
  function makeNode(tag) {
    const classes = new Set();
    const attrs = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      children: [],
      parentNode: null,
      dataset: {},
      style: {},
      hidden: false,
      checked: false,
      textContent: '',
      ownerDocument: null,
      clientWidth: 640,
      clientHeight: 120,
      classList: {
        add(...n) { n.forEach(x => classes.add(x)); },
        remove(...n) { n.forEach(x => classes.delete(x)); },
        toggle(x, f) { if (f === undefined) { if (classes.has(x)) classes.delete(x); else classes.add(x); } else if (f) classes.add(x); else classes.delete(x); },
        contains(x) { return classes.has(x); },
      },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(x => classes.add(x)); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...items) {
        for (const it of items) {
          if (!it) continue;
          if (typeof it === 'string') continue;
          it.parentNode = node;
          node.children.push(it);
        }
      },
      replaceChildren(...items) { node.children = []; node.append(...items); },
      remove() {
        if (!node.parentNode) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
        node.parentNode = null;
      },
      addEventListener() {},
      removeEventListener() {},
      querySelector(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        if (cls && classes.has(cls)) return node;
        for (const ch of node.children) {
          const found = ch.querySelector?.(sel);
          if (found) return found;
        }
        return null;
      },
      createTHead() { const h = makeNode('thead'); node.append(h); return h; },
      createTBody() { const b = makeNode('tbody'); node.append(b); return b; },
      insertRow() { const r = makeNode('tr'); node.append(r); return r; },
      insertCell() { const c = makeNode('td'); node.append(c); return c; },
      getContext() { return null; },
    };
    return node;
  }
  const doc = {
    defaultView: { devicePixelRatio: 1 },
    createElement(tag) { const n = makeNode(tag); n.ownerDocument = doc; return n; },
    createTextNode(t) { return { nodeType: 3, textContent: String(t) }; },
  };
  return doc;
}

test('5T-OTA reference schematic compiles cleanly in RNL core with zero diagnostics and zero unplaced objects', async () => {
  const core = await loadCore(readFileSync(join(ROOT, 'apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm')));
  const built = core.build({ entry: '/five-t-ota.scs', files: { '/five-t-ota.scs': OTA_SCS }, dialect: 'spectre' });
  assert.equal(built.failed, null);
  assert.deepEqual(built.diagnostics, []);
  assert.equal(built.levels[0].unplaced.length, 0);
});

test('5T-OTA ngspice results match exact source SHA-256 and verify all 6 views and MOS saturation', () => {
  const actualSha = createHash('sha256').update(OTA_SCS, 'utf8').digest('hex');
  assert.equal(OTA_JSON.source_sha256, actualSha);
  assert.equal(OTA_JSON.views.length, 6);
  const viewIds = OTA_JSON.views.map(v => v.id);
  assert.deepEqual(viewIds, ['ac_bode', 'tran_step', 'dc_sweep', 'cmrr_psrr', 'noise', 'dc_op']);
  const opView = OTA_JSON.views.find(v => v.id === 'dc_op');
  assert.equal(opView.rows.length, 6);
  assert.ok(opView.rows.every(r => r.region === 'SAT'));
  assert.ok(OTA_JSON.previous_iteration?.views?.length === 6);
});

test('parseDesignVariables & applyDesignVariableEdit edit 5T-OTA parameters without disturbing @RNL geometry', () => {
  const vars = parseDesignVariables(OTA_SCS);
  const names = vars.map(v => v.name);
  assert.ok(names.includes('VDD'));
  assert.ok(names.includes('IBIAS'));
  assert.ok(names.includes('W1'));
  assert.ok(names.includes('L1'));
  assert.ok(names.includes('CL'));

  const w1 = vars.find(v => v.name === 'W1');
  assert.equal(w1.value, '20u');
  const edited = applyDesignVariableEdit(OTA_SCS, w1, '24u');
  assert.ok(edited.includes('W1=24u'));
  // Every single @RNL geometry line remains byte-for-byte identical.
  const rnlBefore = OTA_SCS.slice(OTA_SCS.indexOf('// @RNL {'));
  const rnlAfter = edited.slice(edited.indexOf('// @RNL {'));
  assert.equal(rnlAfter, rnlBefore);
});

test('createLiveCoDesignSync dispatches live steps and protects unsaved human edits', () => {
  let editing = false;
  const schemEvents = [];
  const waveEvents = [];
  const sync = createLiveCoDesignSync({
    isHumanEditing: () => editing,
    initialSteps: OTA_JSON.codesign_steps,
  });
  sync.onSchematicStep(ev => schemEvents.push(ev));
  sync.onWaveformStep(ev => waveEvents.push(ev));

  assert.equal(sync.getState().steps.length, 4);
  // Select historical step -> replays both schematic & waveform listeners cleanly.
  sync.selectStep(3);
  assert.equal(schemEvents.length, 1);
  assert.equal(schemEvents[0].seq, 3);

  // While human is actively editing, incoming AI schematic edit queues as conflict without clobbering.
  editing = true;
  sync.pushStep({ actor: 'ai', kind: 'schematic_edit', title: 'AI 调整 W3=16u', changes: [{ target: 'W3', param: 'W3', before: '14u', after: '16u' }] });
  assert.equal(schemEvents.length, 1);
  assert.ok(sync.getState().pendingConflict);

  // Explicit human approval applies the pending edit.
  sync.applyPendingConflict();
  assert.equal(schemEvents.length, 2);
  assert.equal(sync.getState().pendingConflict, null);

  // Simulation completion with waveforms focuses waveform view automatically.
  sync.pushStep({ actor: 'system', kind: 'sim_run_done', title: 'ngspice done', waveforms: { view_id: 'tran_step', compare_prev: true } });
  assert.equal(waveEvents.length, 1);
  assert.equal(waveEvents[0].waveforms.view_id, 'tran_step');
  sync.destroy();
});

test('logTicks, sampleSeries, and mountMultiStripView handle AC log frequency & cursor back-annotation', () => {
  const ticks = logTicks(10, 1e9);
  assert.deepEqual(ticks.major, [10, 100, 1000, 10000, 100000, 1e6, 1e7, 1e8, 1e9]);
  assert.equal(sampleSeries([[10, 40], [1000, 20]], 100, true), 30);

  const doc = createMinimalDoc();
  const host = doc.createElement('div');
  const annotations = [];
  const ms = mountMultiStripView(host, {
    dataset: OTA_JSON,
    onCursorChange: ann => annotations.push(ann),
  });
  assert.equal(ms.getActiveViewId(), 'ac_bode');
  assert.ok(annotations.length >= 1);

  ms.setView('tran_step');
  assert.equal(ms.getActiveViewId(), 'tran_step');
  const lastAnn = annotations[annotations.length - 1];
  assert.ok(lastAnn?.nodes?.vinp && lastAnn?.nodes?.vout);
  ms.destroy();
});

test('fmtEng normalizes already-prefixed SI units instead of emitting double SI prefixes', () => {
  assert.equal(fmtEng(0.599, 'mV', 4), '599 µV');
  assert.equal(fmtEng(12.34, 'mV', 4), '12.34 mV');
  assert.equal(fmtEng(92378.67, 'nV/√Hz', 4), '92.38 µV/√Hz');
  assert.equal(fmtEng(8.1606, 'nV/√Hz', 4), '8.161 nV/√Hz');
  assert.equal(fmtEng(0, 'mV', 4), '0 mV');
  assert.equal(fmtEng(62.5, 'V/µs', 4), '62.5 V/µs');
});

test('mountMultiStripView probeNode switches to TRAN and highlights node, while probeDevice highlights DC OP transistor row', () => {
  const doc = createMinimalDoc();
  const host = doc.createElement('div');
  const toggled = [];
  const ms = mountMultiStripView(host, {
    dataset: OTA_JSON,
    onToggleProbe: kind => toggled.push(kind),
  });
  assert.equal(ms.getActiveViewId(), 'ac_bode');

  // Probing a real TRAN node switches from AC Bode -> TRAN 阶跃 and highlights it
  const voutRes = ms.probeNode('vout');
  assert.equal(voutRes.ok, true);
  assert.equal(voutRes.viewId, 'tran_step');
  assert.equal(ms.getActiveViewId(), 'tran_step');
  assert.equal(ms.getProbeState().probedNode, 'vout');

  // Probing a DC-only node reports honest dcValue without fabricating a TRAN trace
  const mirRes = ms.probeNode('n_mir');
  assert.equal(mirRes.ok, false);
  assert.equal(mirRes.dcValue, '1.056 V');
  assert.deepEqual(mirRes.availableTranNodes, ['vinp', 'vout', 'tail']);

  // Probing a MOS transistor switches to DC OP and highlights its row
  const m5Res = ms.probeDevice('M5');
  assert.equal(m5Res.ok, true);
  assert.equal(m5Res.viewId, 'dc_op');
  assert.equal(m5Res.device, 'M5');
  assert.equal(ms.getProbeState().probedDevice, 'M5');

  ms.setPlotMode('voltage');
  assert.equal(ms.getProbeState().plotMode, 'voltage');
  ms.destroy();
});

test('fmtEng normalizes already-prefixed SI units instead of emitting double SI prefixes', () => {
  assert.equal(fmtEng(0.599, 'mV', 4), '599 µV');
  assert.equal(fmtEng(12.34, 'mV', 4), '12.34 mV');
  assert.equal(fmtEng(92378.67, 'nV/√Hz', 4), '92.38 µV/√Hz');
  assert.equal(fmtEng(8.1606, 'nV/√Hz', 4), '8.161 nV/√Hz');
  assert.equal(fmtEng(0, 'mV', 4), '0 mV');
  assert.equal(fmtEng(62.5, 'V/µs', 4), '62.5 V/µs');
});

test('mountMultiStripView uses left analysis rail and adaptive side-by-side 2-strip layout in wide-short dock', () => {
  const doc = createMinimalDoc();
  const host = doc.createElement('div');
  const ms = mountMultiStripView(host, { dataset: OTA_JSON });
  const root = host.children[0];
  assert.ok(root.className.includes('cd-ms-root'));

  // Helper to walk children in minimal fake DOM
  const findClass = (node, cls) => {
    if (!node) return null;
    if (String(node.className || '').split(/\s+/).includes(cls)) return node;
    for (const c of node.children || []) {
      const hit = findClass(c, cls);
      if (hit) return hit;
    }
    return null;
  };

  const rail = findClass(root, 'cd-ms-rail');
  const strips = findClass(root, 'cd-ms-strips');
  assert.ok(rail, 'expected left analysis rail (.cd-ms-rail)');
  assert.ok(strips, 'expected strips wrapper');

  // Wide & short bottom dock (900x240) -> left rail + side-by-side 2-column AC Gain/Phase strips
  ms.setDensityForTest(900, 240);
  assert.equal(root.dataset.rail, 'left');
  assert.equal(strips.dataset.layout, 'side-by-side');

  // Tall expanded window (900x520) -> left rail + stacked oscilloscope strips
  ms.setDensityForTest(900, 520);
  assert.equal(root.dataset.rail, 'left');
  assert.equal(strips.dataset.layout, 'stack');

  // Narrow split pane (360x240) -> graceful top-strip fallback + stacked strips
  ms.setDensityForTest(360, 240);
  assert.equal(root.dataset.rail, 'top');
  assert.equal(strips.dataset.layout, 'stack');

  ms.destroy();
});

test('fmtEng normalizes already-prefixed SI units instead of emitting double SI prefixes', () => {
  assert.equal(fmtEng(0.599, 'mV', 4), '599 µV');
  assert.equal(fmtEng(12.34, 'mV', 4), '12.34 mV');
  assert.equal(fmtEng(92378.67, 'nV/√Hz', 4), '92.38 µV/√Hz');
  assert.equal(fmtEng(8.1606, 'nV/√Hz', 4), '8.161 nV/√Hz');
  assert.equal(fmtEng(0, 'mV', 4), '0 mV');
  assert.equal(fmtEng(62.5, 'V/µs', 4), '62.5 V/µs');
});

test('mountMultiStripView labels dashed comparison curves in every strip header and exposes compact toggle', () => {
  assert.equal(formatComparisonTag('v1 初始尺寸 (W1=6u, L=0.5u, Ibias=15u)'), 'v1 初始尺寸');
  assert.equal(formatComparisonTag(''), '上一版');

  const tranCurr = OTA_JSON.views.find(v => v.id === 'tran_step');
  const tranPrev = OTA_JSON.previous_iteration.views.find(v => v.id === 'tran_step');
  // Identical stimulus V(vinp) is skipped; visibly different V(vout) is kept
  const diffLeft = visibleComparisonTraces(tranCurr.strips[0], tranPrev.strips[0]);
  assert.deepEqual(diffLeft.map(x => x.label), ['V(vout)']);
  const diffRight = visibleComparisonTraces(tranCurr.strips[1], tranPrev.strips[1]);
  assert.deepEqual(diffRight.map(x => x.label), ['V(tail)']);

  const doc = createMinimalDoc();
  const host = doc.createElement('div');
  const ms = mountMultiStripView(host, { dataset: OTA_JSON });
  ms.setView('tran_step');
  const root = host.children[0];

  const collectClass = (node, cls, out = []) => {
    if (!node) return out;
    if (String(node.className || '').split(/\s+/).includes(cls)) out.push(node);
    for (const c of node.children || []) collectClass(c, cls, out);
    return out;
  };
  const collectText = (node) => {
    if (!node) return '';
    if (typeof node.textContent === 'string' && !(node.children?.length)) return node.textContent;
    return (node.children || []).map(collectText).join(' ');
  };

  // Both TRAN strips render an explicit dashed legend item with live numeric readout
  const dashedLegends = collectClass(root, 'cd-ms-legend-item').filter(n => String(n.className).includes('is-dashed'));
  assert.equal(dashedLegends.length, 2);
  assert.match(collectText(dashedLegends[0]), /V\(vout\) \(v1 初始尺寸\)/);
  assert.doesNotMatch(collectText(dashedLegends[0]), /V\(vinp\)/);
  assert.match(collectText(dashedLegends[1]), /v1 初始尺寸/);

  // Compact rail toggle hides dashed legends cleanly when turned off
  const cmpBtn = collectClass(root, 'cd-ms-cmp-btn')[0];
  assert.ok(cmpBtn, 'expected always-visible comparison toggle button in left rail');
  cmpBtn.onclick();
  const afterToggle = collectClass(root, 'cd-ms-legend-item').filter(n => String(n.className).includes('is-dashed'));
  assert.equal(afterToggle.length, 0);

  ms.destroy();
});

test('fmtEng normalizes already-prefixed SI units instead of emitting double SI prefixes', () => {
  assert.equal(fmtEng(0.599, 'mV', 4), '599 µV');
  assert.equal(fmtEng(12.34, 'mV', 4), '12.34 mV');
  assert.equal(fmtEng(92378.67, 'nV/√Hz', 4), '92.38 µV/√Hz');
  assert.equal(fmtEng(8.1606, 'nV/√Hz', 4), '8.161 nV/√Hz');
  assert.equal(fmtEng(0, 'mV', 4), '0 mV');
  assert.equal(fmtEng(62.5, 'V/µs', 4), '62.5 V/µs');
});

test('dark mode switches all panels and oscilloscope canvas to full night theme', () => {
  const themeCss = readFileSync(join(ROOT, 'apps/web/studio/theme.css'), 'utf8');
  const dockCss = readFileSync(join(ROOT, 'apps/web/studio/dockview/style.css'), 'utf8');
  const studioCss = readFileSync(join(ROOT, 'apps/web/studio/style.css'), 'utf8');
  const libCss = readFileSync(join(ROOT, 'apps/web/library/style.css'), 'utf8');
  const verCss = readFileSync(join(ROOT, 'apps/web/library/versions.css'), 'utf8');
  const edCss = readFileSync(join(ROOT, 'apps/web/studio/schematic-editor/style.css'), 'utf8');
  const aiHelpers = readFileSync(join(ROOT, 'apps/web/remote/ai/helpers.js'), 'utf8');

  assert.match(themeCss, /body\.ic-studio\.ic-dockview\[data-background="dark"\][^}]*color-scheme:\s*dark/i);
  assert.match(themeCss, /body\.ic-studio\.ic-dockview\[data-background="dark"\][^}]*--cd-surface:\s*#1[0-9a-f]{5}/i);
  assert.match(themeCss, /body\.ic-studio\.ic-dockview\[data-background="dark"\][^}]*--drawing-background:\s*#1[0-9a-f]{5}/i);
  assert.match(dockCss, /body\[data-background="dark"\]\s+\.cd-dc-dev-card/);
  assert.match(dockCss, /body\[data-background="dark"\]\s+\.cd-dc-node-tag/);
  assert.match(studioCss, /body\[data-background="dark"\]\s+\.cg-va-panel/);
  assert.match(libCss, /body\[data-background="dark"\]\s+\.cg-library-manager/);
  assert.match(verCss, /body\[data-background="dark"\]\s+\.cg-cell-versions/);
  assert.match(edCss, /body\[data-background="dark"\]\s+\.cg-ed-dialog/);

  // AI settings button uses classic notched gear silhouette rather than radial sun rays
  assert.match(aiHelpers, /settings:\s*\{\s*viewBox:\s*'0 0 24 24'/);
  assert.doesNotMatch(aiHelpers, /M8 1\.8v1\.6M8 12\.6v1\.6/);
});

test('AI co-design history lives inside AI panel beside settings, hides bottom statusbar, and only shows conflict UI when real conflict exists', () => {
  const dockCss = readFileSync(join(ROOT, 'apps/web/studio/dockview/style.css'), 'utf8');
  const bootCss = readFileSync(join(ROOT, 'apps/web/studio/boot.css'), 'utf8');
  const aiPanelJs = readFileSync(join(ROOT, 'apps/web/remote/spiceowl-ai.js'), 'utf8');
  const aiHelpersJs = readFileSync(join(ROOT, 'apps/web/remote/ai/helpers.js'), 'utf8');
  const demoMainJs = readFileSync(join(ROOT, 'apps/web/demo/main.js'), 'utf8');

  // Bottom statusbar is hidden in Dockview and obsolete bottom activity strip file is removed
  assert.equal(existsSync(join(ROOT, 'apps/web/studio/live-activity.js')), false);
  assert.match(dockCss, /grid-template-rows:\s*38px\s+minmax\(0,\s*1fr\);/);
  assert.match(dockCss, /body\.ic-dockview\s*>\s*\.statusbar\s*\{\s*display:\s*none\s*!important;/);
  assert.match(bootCss, /body\.workbench-entry\s*>\s*\.statusbar\s*\{\s*display:\s*none\s*!important;/);
  assert.doesNotMatch(dockCss, /\.cd-live-conflict/);
  assert.doesNotMatch(demoMainJs, /live-activity\.js/);

  // Recognizable counterclockwise clock/replay history icon placed directly left of Settings gear
  assert.match(aiHelpersJs, /history:\s*\{\s*viewBox:\s*'0 0 24 24'/);
  assert.match(aiPanelJs, /headRight\.append\(quickControls,\s*historyBtn,\s*settingsBtn\)/);

  // Runtime test of shared AI Co-Design History renderer
  const doc = createMinimalDoc();
  const container = doc.createElement('div');
  const notices = [];
  let editing = false;
  const schemEvents = [];
  const sync = createLiveCoDesignSync({
    initialSteps: OTA_JSON.codesign_steps,
    isHumanEditing: () => editing,
  });
  sync.onSchematicStep(ev => schemEvents.push(ev));

  const collectClass = (node, cls, out = []) => {
    if (!node) return out;
    if (String(node.className || '').split(/\s+/).includes(cls)) out.push(node);
    for (const c of node.children || []) collectClass(c, cls, out);
    return out;
  };

  // Without pending conflict, NO conflict box / "应用 AI 修改" button is mounted at all
  renderCoDesignHistoryContent(container, {
    doc,
    state: sync.getState(),
    liveSync: sync,
    notify: msg => notices.push(msg),
  });
  assert.equal(collectClass(container, 'cg-so-ai-conflict').length, 0);
  const rows = collectClass(container, 'cg-so-ai-history-row');
  assert.equal(rows.length, 4);
  assert.equal(rows[0].dataset.seq, '4');
  // Clicking a history step (seq #3 is schematic_edit) replays it immediately
  rows[1].onclick();
  assert.equal(schemEvents.length, 1);
  assert.equal(schemEvents[0].seq, 3);

  // When a real conflict occurs (human editing + incoming AI edit), conflict bar appears and gives feedback
  editing = true;
  sync.pushStep({ actor: 'ai', kind: 'schematic_edit', title: 'AI 调整 W5=24u' });
  renderCoDesignHistoryContent(container, {
    doc,
    state: sync.getState(),
    liveSync: sync,
    notify: msg => notices.push(msg),
  });
  const conflictBoxes = collectClass(container, 'cg-so-ai-conflict');
  assert.equal(conflictBoxes.length, 1);
  const applyBtn = collectClass(conflictBoxes[0], 'cg-so-ai-send')[0];
  assert.ok(applyBtn);
  applyBtn.onclick();
  assert.equal(sync.getState().pendingConflict, null);
  assert.equal(schemEvents.length, 2);
  assert.ok(notices.some(m => m.includes('已应用 AI 修改')));

  // Dismissing a second conflict clears it and gives feedback
  sync.pushStep({ actor: 'ai', kind: 'schematic_edit', title: 'AI 调整 CL=1.5p' });
  renderCoDesignHistoryContent(container, {
    doc,
    state: sync.getState(),
    liveSync: sync,
    notify: msg => notices.push(msg),
  });
  const conflictBox2 = collectClass(container, 'cg-so-ai-conflict')[0];
  const skipBtn = collectClass(conflictBox2, 'cg-so-ai-btn')[0];
  assert.ok(skipBtn);
  skipBtn.onclick();
  assert.equal(sync.getState().pendingConflict, null);
  assert.ok(notices.some(m => m.includes('已保留你的未保存修改')));

  sync.destroy();
});

test('host.onLiveCoDesignEvent invokes exported liveSync.pushStep/ingest and dispatches AI workbench patches', async () => {
  const { mapSpiceOwlUiPatchToCoDesign } = await import('../../apps/web/remote/ai/protocol.js');
  const demoMainJs = readFileSync(join(ROOT, 'apps/web/demo/main.js'), 'utf8');
  assert.match(demoMainJs, /host\.onLiveCoDesignEvent\s*=\s*ev\s*=>\s*liveSync\.pushStep\(ev\)/);

  const sync = createLiveCoDesignSync({ initialSteps: OTA_JSON.codesign_steps });
  assert.equal(typeof sync.pushStep, 'function');
  assert.equal(typeof sync.ingest, 'function');

  const schemActions = [];
  const wbActions = [];
  sync.onSchematicStep(ev => schemActions.push(ev.meta?.chipdock_action));
  sync.onWorkbenchAction(ev => wbActions.push(ev.meta?.chipdock_action));

  const evLoad = mapSpiceOwlUiPatchToCoDesign({
    revision: 9,
    kind: 'chipdock_action',
    payload: {
      operation: 'new_project',
      payload: {
        text: '// Blank\nsimulator lang=spectre\nglobal 0\n',
        file_name: 'cell_1.scs',
        project_name: 'my_lib',
        cell_name: 'cell_1',
      },
    },
  });
  sync.pushStep(evLoad);

  const evPanel = mapSpiceOwlUiPatchToCoDesign({
    revision: 10,
    kind: 'chipdock_action',
    payload: { operation: 'manage_panels', preset: 'schematic' },
  });
  sync.ingest(evPanel);

  assert.equal(sync.getState().steps.length, 6);
  assert.equal(schemActions.length, 1);
  assert.equal(schemActions[0]?.operation, 'new_project');
  assert.equal(schemActions[0]?.payload?.cell_name, 'cell_1');
  assert.equal(wbActions.length, 1);
  assert.equal(wbActions[0]?.operation, 'manage_panels');
  assert.equal(wbActions[0]?.preset, 'schematic');
  sync.destroy();
});

test('mountMultiStripView isolates canvas sizing inside .cd-ms-canvas-wrap and prevents Retina dpr growth loops', () => {
  const wfCss = readFileSync(join(ROOT, 'modules/waveforms/style.css'), 'utf8');
  assert.match(wfCss, /\.cd-ms-strips\[data-layout="side-by-side"\][^}]*grid-template-rows:\s*minmax\(0,\s*1fr\)/s);
  assert.match(wfCss, /\.cd-ms-canvas-wrap\s*\{[^}]*position:\s*relative[^}]*flex:\s*1\s+1\s+0/s);
  assert.match(wfCss, /\.cd-ms-canvas\s*\{[^}]*position:\s*absolute[^}]*inset:\s*0[^}]*height:\s*100%/s);

  const doc = createMinimalDoc();
  doc.defaultView = { devicePixelRatio: 2 };
  const host = doc.createElement('div');
  const ms = mountMultiStripView(host, { dataset: OTA_JSON });
  const root = host.children[0];

  const collectClass = (node, cls, out = []) => {
    if (!node) return out;
    if (String(node.className || '').split(/\s+/).includes(cls)) out.push(node);
    for (const c of node.children || []) collectClass(c, cls, out);
    return out;
  };

  const wraps = collectClass(root, 'cd-ms-canvas-wrap');
  const canvases = collectClass(root, 'cd-ms-canvas');
  assert.equal(wraps.length, 2);
  assert.equal(canvases.length, 2);

  // Simulate a Retina display where the wrapper stays fixed at 420x180 while canvas.height changes
  for (const w of wraps) {
    w.clientWidth = 420;
    w.clientHeight = 180;
  }
  for (const c of canvases) {
    // Even if a broken layout would reflect canvas.height back into canvas.clientHeight, drawStrip
    // must measure the wrapper (420x180) instead of canvas.clientHeight!
    c.clientWidth = 420;
    c.clientHeight = 99999;
  }
  for (let i = 0; i < 12; i += 1) ms.paint();
  for (const c of canvases) {
    assert.equal(c.width, 840, 'canvas backing width must stay stable at wrapperWidth * dpr');
    assert.equal(c.height, 360, 'canvas backing height must stay stable at wrapperHeight * dpr without doubling');
  }

  // Defensive clamp prevents oversized backing buffers from exceeding Chromium GPU limits
  wraps[0].clientWidth = 20000;
  wraps[0].clientHeight = 20000;
  ms.paint();
  assert.ok(canvases[0].width <= 8192 && canvases[0].height <= 8192);
  assert.ok(canvases[0].width * canvases[0].height <= 16_777_216 + 16384);

  ms.destroy();
});

test('fmtEng normalizes already-prefixed SI units instead of emitting double SI prefixes', () => {
  assert.equal(fmtEng(0.599, 'mV', 4), '599 µV');
  assert.equal(fmtEng(12.34, 'mV', 4), '12.34 mV');
  assert.equal(fmtEng(92378.67, 'nV/√Hz', 4), '92.38 µV/√Hz');
  assert.equal(fmtEng(8.1606, 'nV/√Hz', 4), '8.161 nV/√Hz');
  assert.equal(fmtEng(0, 'mV', 4), '0 mV');
  assert.equal(fmtEng(62.5, 'V/µs', 4), '62.5 V/µs');
});
