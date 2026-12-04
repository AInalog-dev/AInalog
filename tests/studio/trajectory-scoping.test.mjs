import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  TRAJECTORY_STORAGE_KEY,
  createLiveCoDesignSync,
  buildSchematicGroupedTimeline,
  resolveTrajectoryScope,
} from '../../modules/workspace/live-sync.js';
import {
  inferVirtuosoLibFromPath,
  readStoredTrajectories,
  writeStoredTrajectories,
} from '../../modules/workspace/trajectory-store.js';
import { mountWorkflowOverlay } from '../../apps/web/studio/workflow-overlay.js';
import { renderCoDesignHistoryContent } from '../../apps/web/remote/ai/history.js';
import { mapSpiceOwlEventToCoDesign, mapSpiceOwlUiPatchToCoDesign } from '../../apps/web/remote/ai/protocol.js';

const ROOT = process.cwd();

function createMemoryStorage({ maxBytes = Infinity } = {}) {
  const map = new Map();
  return {
    map,
    getItem(k) { return map.has(String(k)) ? map.get(String(k)) : null; },
    setItem(k, v) {
      const str = String(v);
      if (str.length > maxBytes) throw new Error('QuotaExceededError');
      map.set(String(k), str);
    },
    removeItem(k) { map.delete(String(k)); },
  };
}

function createFakeDom() {
  const makeEl = (tag) => {
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      hidden: false,
      disabled: false,
      value: '',
      type: '',
      scrollTop: 0,
      scrollHeight: 120,
      clientHeight: 120,
      style: {},
      dataset: {},
      attributes: {},
      children: [],
      parentNode: null,
      ownerDocument: null,
      listeners: new Map(),
      classList: {
        add(...names) {
          const cur = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
          for (const n of names) cur.add(n);
          node.className = [...cur].join(' ');
        },
        remove(...names) {
          const cur = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
          for (const n of names) cur.delete(n);
          node.className = [...cur].join(' ');
        },
        toggle(name, force) {
          const cur = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
          const has = cur.has(name);
          const next = force === undefined ? !has : Boolean(force);
          if (next) cur.add(name);
          else cur.delete(name);
          node.className = [...cur].join(' ');
          return next;
        },
        contains(name) {
          return String(node.className || '').split(/\s+/).includes(name);
        },
      },
      setAttribute(k, v) {
        this.attributes[k] = String(v);
        if (k === 'id') this.id = String(v);
        if (k === 'class') this.className = String(v);
      },
      getAttribute(k) { return this.attributes[k] ?? null; },
      append(...items) {
        for (const it of items) {
          if (!it) continue;
          it.parentNode = this;
          this.children.push(it);
        }
      },
      insertBefore(newNode, refNode) {
        newNode.parentNode = this;
        const idx = this.children.indexOf(refNode);
        if (idx >= 0) this.children.splice(idx, 0, newNode);
        else this.children.push(newNode);
        return newNode;
      },
      replaceChildren(...items) {
        for (const c of this.children) c.parentNode = null;
        this.children = [];
        this.append(...items);
      },
      remove() {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      },
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        this.listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev) {
        const event = ev || { type: '' };
        if (!event.target) event.target = this;
        for (const fn of this.listeners.get(event.type) || []) fn(event);
      },
      getBoundingClientRect() { return { left: 100, top: 46, width: 640, height: 360 }; },
      closest() { return null; },
      focus() {},
      click() { this.onclick?.({ preventDefault() {}, target: this }); },
      queryAll(pred, out = []) {
        if (pred(this)) out.push(this);
        for (const c of this.children) c.queryAll?.(pred, out);
        return out;
      },
    };
    return node;
  };
  const doc = {
    head: makeEl('head'),
    body: makeEl('body'),
    defaultView: null,
    createElement(tag) {
      const n = makeEl(tag);
      n.ownerDocument = doc;
      return n;
    },
    getElementById(id) {
      return doc.body.queryAll(n => n.id === id)[0] || null;
    },
  };
  const storage = createMemoryStorage();
  const win = {
    document: doc,
    innerWidth: 1440,
    innerHeight: 900,
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {},
  };
  doc.defaultView = win;
  return { doc, win, storage };
}

test('resolveTrajectoryScope normalizes reference, Library Manager, Virtuoso OA paths, and local imports consistently', () => {
  const knownLibraries = [
    { id: 'pipetisar-real', name: 'PIPE–TI–SAR real SAR snapshot', displayName: '1G 12-bit PIPE–TI–SAR ADC' },
    { id: 'basics', name: '基础电路', displayName: '基础示例电路' },
  ];

  // Built-in 5T-OTA
  const ref = resolveTrajectoryScope({ kind: 'reference' }, { knownLibraries });
  assert.equal(ref.libKey, 'lib:five-t-ota');
  assert.equal(ref.schematicKey, 'five-t-ota');

  // Known library matched either by id or by full display/manifest name
  const adcById = resolveTrajectoryScope({ libraryId: 'pipetisar-real', cellId: 'TB_PIPE_RS9_N06' }, { knownLibraries });
  const adcByName = resolveTrajectoryScope({ projectName: 'PIPE–TI–SAR real SAR snapshot', cellName: 'TB_PIPE_RS9_N06' }, { knownLibraries });
  assert.equal(adcById.libKey, 'lib:pipetisar-real');
  assert.equal(adcByName.libKey, 'lib:pipetisar-real');
  assert.equal(adcById.schematicKey, adcByName.schematicKey);

  // Virtuoso OA path inference
  const virt = inferVirtuosoLibFromPath('/eda/work/2026_PIPETISAR_RESEARCH4/tb_const_gain_amplifier/schematic/sch.oa');
  assert.deepEqual(virt, { libName: '2026_PIPETISAR_RESEARCH4', cellName: 'tb_const_gain_amplifier' });

  const virtScope = resolveTrajectoryScope({
    origin: 'ssh',
    remotePath: '/eda/work/2026_PIPETISAR_RESEARCH4/tb_const_gain_amplifier/schematic',
  });
  assert.equal(virtScope.libKey, 'lib:2026_pipetisar_research4');
  assert.equal(virtScope.schematicKey, 'tb_const_gain_amplifier');

  // Generic Agent Circuit inherits current lib when not creating clean project
  const inherited = resolveTrajectoryScope(
    { projectName: 'Agent Circuit', cellName: 'ota_tb', clean: false },
    { currentScope: { libKey: 'lib:t28_ota_lib', libLabel: 't28_ota_lib', schematicKey: 'ota_core', schematicLabel: 'ota_core' } },
  );
  assert.equal(inherited.libKey, 'lib:t28_ota_lib');
  assert.equal(inherited.schematicKey, 'ota_tb');
});

test('createLiveCoDesignSync stores trajectories per lib, clears on new/untouched lib, restores on return, and persists safely', () => {
  const storage = createMemoryStorage();
  const otaSeed = [
    { seq: 1, kind: 'schematic_edit', title: '5T-OTA v1', file_path: '/five-t-ota.scs' },
    { seq: 2, kind: 'sim_run_done', title: '5T-OTA v1 仿真完成', sim: { run_id: 'ota-v1', status: 'completed' } },
  ];

  const sync = createLiveCoDesignSync({
    initialScope: { libKey: 'lib:five-t-ota', libLabel: '5T-OTA', schematicKey: 'five-t-ota', schematicLabel: 'five-t-ota.scs' },
    seedStepsByLib: { 'lib:five-t-ota': otaSeed },
    storage,
  });

  // 1. Starts on 5T-OTA with seeded steps
  assert.equal(sync.getState().libKey, 'lib:five-t-ota');
  assert.equal(sync.getState().steps.length, 2);

  // 2. Switching to an untouched lib clears the trajectory view completely
  sync.setProjectScope({ libKey: 'lib:t28_ota_lib', libLabel: 't28_ota_lib', schematicKey: 'ota_core', schematicLabel: 'ota_core' });
  assert.equal(sync.getState().libKey, 'lib:t28_ota_lib');
  assert.equal(sync.getState().steps.length, 0);

  // Add steps (including bulky netlist meta that must be stripped from localStorage)
  sync.pushStep({
    kind: 'workflow_milestone',
    title: 'v1 · 搭建五管 OTA',
    milestone: { version: 'v1', title: '搭建五管 OTA', status: 'done', metrics: { UGBW: '360 MHz' } },
    meta: { import_rnl: { text: 'X'.repeat(50000), support_files: { 'a.scs': 'Y'.repeat(50000) } } },
  });
  assert.equal(sync.getState().steps.length, 1);

  // 3. Creating a brand-new lib clears the trajectory completely
  sync.setProjectScope({ libKey: 'lib:new_ldo_lib', libLabel: 'new_ldo_lib', schematicKey: '', schematicLabel: '' }, { clear: true });
  assert.equal(sync.getState().libKey, 'lib:new_ldo_lib');
  assert.equal(sync.getState().steps.length, 0);

  // 4. Switching BACK to 5T-OTA restores 5T-OTA's trajectory
  sync.setProjectScope({ libKey: 'lib:five-t-ota', libLabel: '5T-OTA', schematicKey: 'five-t-ota', schematicLabel: 'five-t-ota.scs' });
  assert.equal(sync.getState().steps.length, 2);
  assert.equal(sync.getState().steps[0].title, '5T-OTA v1');

  // 5. Switching BACK to t28_ota_lib restores t28_ota_lib's trajectory
  sync.setProjectScope({ libKey: 'lib:t28_ota_lib', libLabel: 't28_ota_lib', schematicKey: 'ota_core', schematicLabel: 'ota_core' });
  assert.equal(sync.getState().steps.length, 1);
  assert.equal(sync.getState().steps[0].milestone.version, 'v1');
  sync.destroy();

  // 6. Persisted localStorage strips huge netlist blobs and survives a fresh reload
  const rawStored = storage.getItem(TRAJECTORY_STORAGE_KEY);
  assert.ok(rawStored && rawStored.length < 4000, 'stored trajectory should strip huge netlist payloads');
  const reloaded = createLiveCoDesignSync({
    initialScope: { libKey: 'lib:t28_ota_lib', libLabel: 't28_ota_lib', schematicKey: 'ota_core', schematicLabel: 'ota_core' },
    storage,
  });
  assert.equal(reloaded.getState().steps.length, 1);
  assert.equal(reloaded.getState().steps[0].milestone.metrics.UGBW, '360 MHz');
  reloaded.destroy();

  // 7. Tight quota storage compacts gracefully without throwing
  const tight = createMemoryStorage({ maxBytes: 1200 });
  const bigMap = readStoredTrajectories(storage);
  for (let i = 0; i < 15; i++) {
    bigMap.set(`lib:proj_${i}`, {
      libKey: `lib:proj_${i}`,
      libLabel: `proj_${i}`,
      updatedAt: 1000 + i,
      latestSeq: 5,
      activeStepSeq: 5,
      activeSchematicKey: 'top',
      activeSchematicLabel: 'top',
      steps: Array.from({ length: 10 }, (_, j) => ({ seq: j + 1, kind: 'step_note', title: `Step ${j} `.repeat(8) })),
    });
  }
  assert.equal(writeStoredTrajectories(tight, bigMap), true);
  assert.ok(readStoredTrajectories(tight).size >= 1);
});

test('workflow overlay collapses previous schematic trajectories within the same lib and clears/restores across libs', () => {
  const { doc, win, storage } = createFakeDom();
  const menubar = doc.createElement('nav');
  menubar.id = 'menubar';
  const toolbar = doc.createElement('div');
  toolbar.id = 'studio-toolbar';
  doc.body.append(menubar, toolbar);

  const sync = createLiveCoDesignSync({
    initialScope: { libKey: 'lib:t28_ota_lib', libLabel: 't28_ota_lib', schematicKey: 'ota_core', schematicLabel: 'ota_core' },
    storage,
  });
  const wf = mountWorkflowOverlay({ doc, win, liveSync: sync });
  wf.open();

  const overlay = doc.getElementById('studio-workflow-overlay');
  const tickerMajor = doc.body.queryAll(n => n.classList.contains('studio-ai-ticker-major'))[0];
  const tickerCount = doc.body.queryAll(n => n.classList.contains('studio-ai-ticker-count'))[0];
  const libPill = overlay.queryAll(n => n.classList.contains('cd-wf-lib-pill'))[0];

  // Work on schematic 1 (ota_core) in t28_ota_lib
  sync.pushStep({
    kind: 'workflow_milestone',
    title: 'v1 · 初始五管核心',
    milestone: { version: 'v1', title: '初始五管核心', status: 'done', metrics: { Gain: '42 dB' } },
  });
  sync.pushStep({
    kind: 'workflow_milestone',
    title: 'v2 · 提升带宽与余量',
    milestone: { version: 'v2', title: '提升带宽与余量', status: 'pass', metrics: { Gain: '46 dB', PM: '65°' } },
  });

  assert.equal(libPill.hidden, false);
  assert.equal(libPill.textContent, 't28_ota_lib');
  assert.equal(overlay.queryAll(n => n.classList.contains('cd-wf-station-card')).length, 2);
  assert.equal(overlay.queryAll(n => n.classList.contains('cd-wf-schem-group')).length, 0, 'single schematic needs no extra group chrome');

  // Switch to schematic 2 (ota_tb) inside the SAME lib -> ota_core automatically collapses!
  sync.setProjectScope({ libKey: 'lib:t28_ota_lib', libLabel: 't28_ota_lib', schematicKey: 'ota_tb', schematicLabel: 'ota_tb' });

  const groupsAfterSwitch = overlay.queryAll(n => n.classList.contains('cd-wf-schem-group'));
  assert.equal(groupsAfterSwitch.length, 2);
  const coreGroup = groupsAfterSwitch.find(g => g.dataset.schematicKey === 'ota_core');
  const tbGroup = groupsAfterSwitch.find(g => g.dataset.schematicKey === 'ota_tb');
  assert.ok(coreGroup.classList.contains('is-collapsed'), 'previous schematic ota_core must auto-collapse');
  assert.equal(coreGroup.queryAll(n => n.classList.contains('cd-wf-station-card')).length, 0, 'collapsed schematic hides station cards');
  assert.ok(tbGroup.classList.contains('is-active') && tbGroup.classList.contains('is-expanded'), 'new schematic ota_tb must stay expanded');
  assert.match(tickerMajor.textContent, /ota_tb/);
  assert.equal(tickerCount.textContent, '收起 2 站');

  // User can click collapsed ota_core header to peek, and click again to collapse
  const coreToggleBtn = coreGroup.queryAll(n => n.dataset?.action === 'toggle-schematic-group')[0];
  assert.equal(coreToggleBtn.getAttribute('aria-expanded'), 'false');
  coreToggleBtn.click();
  const coreGroupExpanded = overlay.queryAll(n => n.classList.contains('cd-wf-schem-group') && n.dataset.schematicKey === 'ota_core')[0];
  assert.ok(coreGroupExpanded.classList.contains('is-expanded'));
  assert.equal(coreGroupExpanded.queryAll(n => n.classList.contains('cd-wf-station-card')).length, 2);

  // Add a station on ota_tb (starts cleanly at v1 for ota_tb!)
  sync.pushStep({
    kind: 'workflow_milestone',
    title: 'v1 · 搭建测试台 STB 仿真',
    milestone: { version: 'v1', title: '搭建测试台 STB 仿真', status: 'in_progress' },
  });
  assert.equal(tickerCount.textContent, '1 站');

  // Switch BACK to ota_core inside the same lib -> ota_tb collapses and ota_core expands!
  sync.setProjectScope({ libKey: 'lib:t28_ota_lib', libLabel: 't28_ota_lib', schematicKey: 'ota_core', schematicLabel: 'ota_core' });
  const tbGroupCollapsed = overlay.queryAll(n => n.classList.contains('cd-wf-schem-group') && n.dataset.schematicKey === 'ota_tb')[0];
  const coreGroupActive = overlay.queryAll(n => n.classList.contains('cd-wf-schem-group') && n.dataset.schematicKey === 'ota_core')[0];
  assert.ok(tbGroupCollapsed.classList.contains('is-collapsed'), 'ota_tb must auto-collapse when switching back to ota_core');
  assert.ok(coreGroupActive.classList.contains('is-expanded') && coreGroupActive.classList.contains('is-active'));

  // Switch to a DIFFERENT lib (lib:my_ldo) -> trajectory clears!
  sync.setProjectScope({ libKey: 'lib:my_ldo', libLabel: 'my_ldo', schematicKey: 'ldo_top', schematicLabel: 'ldo_top' });
  assert.equal(libPill.textContent, 'my_ldo');
  assert.equal(overlay.queryAll(n => n.classList.contains('cd-wf-station-card')).length, 0);
  assert.equal(overlay.queryAll(n => n.classList.contains('cd-wf-schem-group')).length, 0);
  assert.equal(tickerMajor.textContent, 'AI 协同轨迹');
  assert.equal(tickerCount.hidden, true);

  // Switch BACK to lib:t28_ota_lib -> trajectory returns with ota_tb expanded and ota_core collapsed!
  sync.setProjectScope({ libKey: 'lib:t28_ota_lib', libLabel: 't28_ota_lib', schematicKey: 'ota_tb', schematicLabel: 'ota_tb' });
  assert.equal(libPill.textContent, 't28_ota_lib');
  const restoredCore = overlay.queryAll(n => n.classList.contains('cd-wf-schem-group') && n.dataset.schematicKey === 'ota_core')[0];
  const restoredTb = overlay.queryAll(n => n.classList.contains('cd-wf-schem-group') && n.dataset.schematicKey === 'ota_tb')[0];
  assert.ok(restoredCore.classList.contains('is-collapsed'));
  assert.ok(restoredTb.classList.contains('is-expanded') && restoredTb.classList.contains('is-active'));

  // AI panel fallback history drawer also folds previous schematics cleanly
  const histContainer = doc.createElement('div');
  renderCoDesignHistoryContent(histContainer, { doc, state: sync.getState(), liveSync: sync });
  const folds = histContainer.queryAll(n => n.classList.contains('cg-so-ai-history-fold'));
  assert.equal(folds.length, 1);
  assert.equal(folds[0].dataset.schematicKey, 'ota_core');

  wf.destroy();
  sync.destroy();
});

test('resolveEventScope routes AI new_project/switch_project/library_open cleanly without polluting old libs and respects conflict guard', () => {
  const storage = createMemoryStorage();
  let editing = false;
  const dispatched = [];

  const sync = createLiveCoDesignSync({
    initialScope: { libKey: 'lib:five-t-ota', libLabel: '5T-OTA', schematicKey: 'five-t-ota', schematicLabel: 'five-t-ota.scs' },
    seedStepsByLib: {
      'lib:five-t-ota': [{ seq: 1, kind: 'schematic_edit', title: '5T-OTA baseline' }],
    },
    storage,
    isHumanEditing: () => editing,
    resolveEventScope(ev, cur) {
      const op = ev.meta?.chipdock_action?.operation;
      if (op === 'new_project') {
        const p = ev.meta.chipdock_action.payload;
        const sc = resolveTrajectoryScope({ libName: p.lib_name, projectName: p.project_name, cellName: p.cell_name, clean: true }, { currentScope: cur });
        return { ...sc, clear: sc.libKey !== cur.libKey || sc.schematicKey === cur.schematicKey };
      }
      if (op === 'switch_project') {
        return { libKey: 'lib:pipetisar-real', libLabel: '1G ADC', schematicKey: 'tb_pipe_rs9_n06', schematicLabel: 'TB_PIPE_RS9_N06', recordStep: false };
      }
      if (ev.meta?.target_scope) {
        return resolveTrajectoryScope(ev.meta.target_scope, { currentScope: cur });
      }
      return null;
    },
  });
  sync.onSchematicStep(ev => dispatched.push(ev));

  // 1. AI switches to 1G ADC via switch_project -> clears view, adds NO bogus station, leaves 5T-OTA untouched
  sync.pushStep(mapSpiceOwlUiPatchToCoDesign({
    kind: 'chipdock_action',
    payload: { operation: 'switch_project', project: '1g-adc' },
  }));
  assert.equal(sync.getState().libKey, 'lib:pipetisar-real');
  assert.equal(sync.getState().steps.length, 0);
  assert.equal(dispatched.length, 1);

  // 2. AI creates new_project while human is editing -> conflict held on current lib without switching yet
  editing = true;
  sync.pushStep(mapSpiceOwlUiPatchToCoDesign({
    kind: 'chipdock_action',
    payload: {
      operation: 'new_project',
      payload: { project_name: 'bandgap_lib', lib_name: 'bandgap_lib', cell_name: 'bg_core', file_name: 'bg_core.scs', text: '// bg' },
    },
  }));
  assert.equal(sync.getState().libKey, 'lib:pipetisar-real', 'must not switch lib while conflict is pending');
  assert.ok(sync.getState().pendingConflict);
  assert.equal(sync.getState().steps.length, 0, 'old lib must not be polluted by blocked new_project');

  // Accepting conflict switches into bandgap_lib cleanly
  editing = false;
  sync.applyPendingConflict();
  assert.equal(sync.getState().libKey, 'lib:bandgap_lib');
  assert.equal(sync.getState().schematicKey, 'bg_core');
  assert.equal(sync.getState().steps.length, 1);
  assert.equal(dispatched.length, 2);

  // 3. spiceowl_library_open tool/result attaches target_scope so it lands in the target Virtuoso lib, never old lib
  const libToolEv = mapSpiceOwlEventToCoDesign({
    method: 'tool/result',
    params: {
      tool: 'spiceowl_library_open',
      success: true,
      result: { lib_name: '2026_PIPETISAR_RESEARCH4', cell_name: 'amp_core', host_id: 'thu-qing' },
    },
  });
  sync.pushStep(libToolEv);
  assert.equal(sync.getState().libKey, 'lib:2026_pipetisar_research4');
  assert.equal(sync.getState().schematicKey, 'amp_core');

  // 5T-OTA remained completely unpolluted the entire time
  sync.setProjectScope({ libKey: 'lib:five-t-ota', libLabel: '5T-OTA', schematicKey: 'five-t-ota', schematicLabel: 'five-t-ota.scs' });
  assert.equal(sync.getState().steps.length, 1);
  assert.equal(sync.getState().steps[0].title, '5T-OTA baseline');

  // Verify buildSchematicGroupedTimeline handles steps without explicit schematic_key cleanly
  const grouped = buildSchematicGroupedTimeline(sync.getState().steps, sync.getState().activeStepSeq, {
    activeSchematicKey: 'five-t-ota',
    activeSchematicLabel: 'five-t-ota.scs',
  });
  assert.equal(grouped.hasMultipleSchematics, false);
  assert.equal(grouped.totalStations, 1);

  sync.destroy();
});

test('apps/web/demo/main.js wires per-lib trajectory scope across create_library, openLibrary, importNetlistProject, and openReference', () => {
  const demoMain = readFileSync(join(ROOT, 'apps/web/demo/main.js'), 'utf8');
  assert.match(demoMain, /resolveTrajectoryScope/);
  assert.match(demoMain, /resolveCoDesignEventScope/);
  assert.match(demoMain, /seedStepsByLib/);
  assert.match(demoMain, /event\?\.operation==='create_library'/);
  assert.match(demoMain, /liveSync\.setProjectScope\(INITIAL_REF_SCOPE\)/);
  assert.ok((demoMain.match(/liveSync\.setProjectScope\(/g) || []).length >= 5);
});
