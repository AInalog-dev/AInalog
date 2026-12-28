import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MIN_WIDTH,
  buildCircuitHierarchyTree,
  buildProjectExplorerSummary,
  clampSidebarWidth,
  computeWideSidebarWidth,
  filterHierarchyTree,
} from '../../apps/web/studio/sidebar-model.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('sidebar width clamping stays draggable and protects schematic canvas room', () => {
  assert.equal(clampSidebarWidth(120, 1000), SIDEBAR_MIN_WIDTH);
  assert.equal(clampSidebarWidth(480, 1000), 480);
  // Bounded to at most 75% of container and leaves at least 220px for schematic
  assert.equal(clampSidebarWidth(900, 1000), 750);
  assert.equal(clampSidebarWidth(500, 600), 380);
  assert.equal(clampSidebarWidth(NaN, 1000), SIDEBAR_DEFAULT_WIDTH);

  const wideDesktop = computeWideSidebarWidth(1000);
  assert.equal(wideDesktop, 520);
  const wideCompact = computeWideSidebarWidth(700);
  assert.equal(wideCompact, 380);
  const wideTiny = computeWideSidebarWidth(500);
  assert.equal(wideTiny, 280);
});

test('buildCircuitHierarchyTree preserves nested breadcrumbs, Verilog-A leaves, cycles, and uncalled roots', () => {
  const doc = {
    levels: [
      {
        title: 'TB_PIPE_RS9_N06',
        children: [
          { instance: 'XDUT', master: 'PIPE_TOP_F4_RS9_N06', level: 1 },
          { instance: 'XSRC', master: 'ideal_dac_va', level: null },
          { instance: 'XEXT', master: 'pdk_nmos', level: null },
        ],
      },
      {
        title: 'PIPE_TOP_F4_RS9_N06',
        children: [
          { instance: 'XSAR_A', master: 'PIPE_SAR9_Real_N06', level: 2 },
        ],
      },
      {
        title: 'PIPE_SAR9_Real_N06',
        children: [
          // Self-cycle guard
          { instance: 'XSELF', master: 'PIPE_SAR9_Real_N06', level: 2 },
        ],
      },
      {
        title: 'UNUSED_HELPER',
        children: [],
      },
    ],
  };

  const tree = buildCircuitHierarchyTree(doc, {
    uncalled: [3],
    resolveVerilogA: master => (master === 'ideal_dac_va' ? { moduleName: 'ideal_dac_va', path: 'lib/a/ideal_dac_va.va' } : null),
  });

  assert.equal(tree.totalLevels, 4);
  assert.equal(tree.totalInstances, 5);
  assert.equal(tree.root.title, 'TB_PIPE_RS9_N06');
  assert.equal(tree.root.kind, 'top');
  assert.equal(tree.root.children.length, 3);

  const xdut = tree.root.children[0];
  assert.equal(xdut.pathKey, '0/0');
  assert.equal(xdut.instance, 'XDUT');
  assert.deepEqual(xdut.steps, [
    { level: 0, via: null },
    { level: 1, via: 'XDUT' },
  ]);

  const xsar = xdut.children[0];
  assert.equal(xsar.pathKey, '0/0/0');
  assert.deepEqual(xsar.steps, [
    { level: 0, via: null },
    { level: 1, via: 'XDUT' },
    { level: 2, via: 'XSAR_A' },
  ]);
  // Recursive child is flagged and stops recursing
  assert.equal(xsar.children[0].cycle, true);
  assert.deepEqual(xsar.children[0].children, []);

  // Verilog-A leaf vs undefined external leaf
  const xsrc = tree.root.children[1];
  assert.equal(xsrc.kind, 'veriloga');
  assert.equal(xsrc.veriloga.moduleName, 'ideal_dac_va');
  const xext = tree.root.children[2];
  assert.equal(xext.kind, 'undefined');

  // Uncalled root preserved separately
  assert.equal(tree.uncalled.length, 1);
  assert.equal(tree.uncalled[0].pathKey, 'r3');
  assert.equal(tree.uncalled[0].title, 'UNUSED_HELPER');

  // Substring filter retains ancestor chain to deep match
  const filtered = filterHierarchyTree(tree.root, 'sar9');
  assert.ok(filtered);
  assert.equal(filtered.children.length, 1);
  assert.equal(filtered.children[0].instance, 'XDUT');
  assert.equal(filtered.children[0].children[0].instance, 'XSAR_A');
  assert.equal(filterHierarchyTree(tree.root, 'nonexistent_xyz'), null);
});

test('buildCircuitHierarchyTree marks cross-file definitions as descendable instead of external', () => {
  const doc = {
    levels: [
      {
        title: 'TOP',
        children: [
          { instance: 'XSUB', master: 'SUB', level: null, host: 1 },
          { instance: 'XEXT', master: 'pdk_nmos', level: null },
          { instance: 'XVA', master: 'va_mod', level: null, host: 2 },
        ],
      },
      { title: 'SUB', children: [] },
      { title: 'va_mod', children: [] },
    ],
  };
  const tree = buildCircuitHierarchyTree(doc, {
    resolveVerilogA: master => (master === 'va_mod' ? { moduleName: 'va_mod' } : null),
  });

  const [sub, external, va] = tree.root.children;
  assert.equal(sub.kind, 'defined-elsewhere');
  assert.equal(sub.host, 1);
  assert.equal(sub.level, null);
  assert.equal(sub.master, 'SUB');
  assert.equal(sub.steps.length, 0);
  assert.equal(tree.root.definedChildCount, 2);

  assert.equal(external.kind, 'undefined');
  assert.equal(external.host, null);
  assert.equal(va.kind, 'veriloga');
  assert.equal(va.host, null);
});

test('buildCircuitHierarchyTree resolves host indices for uncalled roots in multi-file documents', () => {
  const doc = {
    levels: [
      { host: 0, title: 'TOP', children: [] },
      { host: 3, title: 'LOCAL_UNCALLED', children: [] },
    ],
  };
  const outlineNodes = [
    { title: 'TOP', module: false },
    { title: 'OTHER_FILE_CELL', module: false },
    { title: 'VA_UNUSED', module: true },
    { title: 'LOCAL_UNCALLED', module: false },
  ];
  const tree = buildCircuitHierarchyTree(doc, {
    uncalled: [1, 2, 3],
    resolveHostLevel: h => (h === 3 ? 1 : -1),
    outlineNodes,
  });
  assert.equal(tree.uncalled.length, 2);
  assert.equal(tree.uncalled[0].kind, 'defined-elsewhere');
  assert.equal(tree.uncalled[0].host, 1);
  assert.equal(tree.uncalled[0].title, 'OTHER_FILE_CELL');
  assert.equal(tree.uncalled[1].kind, 'uncalled-root');
  assert.equal(tree.uncalled[1].level, 1);
  assert.equal(tree.uncalled[1].title, 'LOCAL_UNCALLED');
});

test('buildProjectExplorerSummary formats library, imported, and RC reference projects', () => {
  const lib = {
    id: 'pipetisar-real',
    name: 'PIPE-TI-SAR real SAR snapshot',
    cells: [
      {
        id: 'TB_PIPE_RS9_N06',
        name: 'TB_PIPE_RS9_N06',
        kind: 'testbench',
        directory: 'lib/pipetisar-real/TB_PIPE_RS9_N06',
        project_id: 'pipetisar-real',
        views: [{ id: 'schematic', kind: 'rnl', entry: 'lib/pipetisar-real/TB_PIPE_RS9_N06/tb.scs', files: ['lib/pipetisar-real/TB_PIPE_RS9_N06/tb.scs', 'lib/pipetisar-real/PIPE_TOP/top.scs'] }],
      },
      {
        id: 'PIPE_TOP',
        name: 'PIPE_TOP',
        kind: 'circuit',
        directory: 'lib/pipetisar-real/PIPE_TOP',
        project_id: null,
        views: [{ id: 'schematic', kind: 'rnl', entry: 'lib/pipetisar-real/PIPE_TOP/top.scs', files: ['lib/pipetisar-real/PIPE_TOP/top.scs'] }],
      },
    ],
  };

  const libSummary = buildProjectExplorerSummary({
    activeLibrary: { library: lib, cell: lib.cells[0], origin: 'public' },
  });
  assert.equal(libSummary.kind, 'library');
  assert.equal(libSummary.title, '1G 12-bit PIPE–TI–SAR ADC');
  assert.equal(libSummary.activeCellId, 'TB_PIPE_RS9_N06');
  assert.equal(libSummary.topLevel.length, 2);

  const sshSummary = buildProjectExplorerSummary({
    importedProject: { origin: 'ssh', name: 'amp_top', fileName: 'amp_top.scs', supportCount: 3 },
  });
  assert.equal(sshSummary.kind, 'imported');
  assert.equal(sshSummary.badge, 'SSH 导入');
  assert.equal(sshSummary.supportCount, 3);

  const otaSummary = buildProjectExplorerSummary({
    isReference: true,
    doc: { path: '/five-t-ota.scs' },
  });
  assert.equal(otaSummary.kind, 'reference');
  assert.match(otaSummary.title, /5T-OTA/);
});

test('sidebar uses a compact iconic Library Manager trigger, unifies all library actions in modal, and drops welcome guide and demo hint', () => {
  const src = fs.readFileSync(path.join(ROOT, 'apps/web/studio/sidebar.js'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'apps/web/studio/style.css'), 'utf8');
  const libPanel = fs.readFileSync(path.join(ROOT, 'apps/web/library/panel.js'), 'utf8');
  const demoMain = fs.readFileSync(path.join(ROOT, 'apps/web/demo/main.js'), 'utf8');
  assert.doesNotMatch(src, /设计变量|cd-vars|renderDesignVariablesSection/, 'design variables section must stay removed');
  assert.doesNotMatch(src, /SECONDARY_TABS|cg-side-more|cg-pool-drawer/, 'unused RNL netlist/symbol/pool drawers must stay removed');
  assert.doesNotMatch(src, /cg-exp-flat-hint|打开 1G 12-bit ADC|open-local-library|open-remote-library|open-local-import/, 'bulky sidebar buttons and demo hint must stay removed');
  assert.doesNotMatch(src, /cg-sidebar-width-toggle|widthToggle/, 'redundant sidebar widen button must stay removed');
  assert.match(src, /cg-lib-icon-btn/);
  assert.match(src, /open-library-manager/);
  assert.match(libPanel, /本地电路库/);
  assert.match(libPanel, /远端服务器库/);
  assert.match(libPanel, /\+ 导入本地网表/);
  assert.match(libPanel, /cg-library-head-right/);
  assert.doesNotMatch(libPanel, /文件与身份|本页不运行仿真|cg-library-dependency/, 'obsolete demo disclaimer and raw identity JSON dump must stay removed');
  assert.equal(fs.existsSync(path.join(ROOT, 'apps/web/studio/welcome-guide.js')), false, 'welcome-guide.js must be removed');
  assert.doesNotMatch(demoMain, /welcome-guide|mountWelcomeGuide/, 'demo main must not load welcome guide');
  assert.match(css, /\.sidebar\.cg-sidebar-clean\s+\.view-tabs\s*\{[^}]*display:\s*none\s*!important/);
});
