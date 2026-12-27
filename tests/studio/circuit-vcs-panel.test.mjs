import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildFiveTOtaSeedState,
  createLocalCircuitVcsStore,
  createUnifiedDiff,
  evaluateTbSpecs,
  generateGithubActionsYaml,
  inferDefaultTbCiFromNetlist,
  parseEngineeringValue,
} from '../../modules/workspace/circuit-vcs.js';
import { parseCircuitDiff } from '../../apps/web/library/history-diff.js';
import { mountLibraryVersions } from '../../apps/web/library/versions.js';
import {
  buildChipDockContextPrefix,
  mapSpiceOwlEventToCoDesign,
  mapSpiceOwlUiPatchToCoDesign,
} from '../../apps/web/remote/ai/protocol.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OTA_SCS = readFileSync(join(ROOT, 'apps/web/demo/five-t-ota.scs'), 'utf8');
const OTA_JSON = JSON.parse(readFileSync(join(ROOT, 'apps/web/demo/ota-results.json'), 'utf8'));

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

function createMinimalDom() {
  const makeNode = (tag) => {
    const classes = new Set();
    const attrs = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      children: [],
      parentNode: null,
      style: {},
      value: '',
      checked: false,
      disabled: false,
      open: false,
      textContent: '',
      href: '',
      innerHTML: '',
      options: [],
      classList: {
        add(...ns) { ns.forEach(x => classes.add(x)); },
        remove(...ns) { ns.forEach(x => classes.delete(x)); },
        contains(x) { return classes.has(x); },
      },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(x => classes.add(x)); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      add(opt) { node.options.push(opt); },
      append(...items) {
        for (const it of items) {
          if (!it) continue;
          if (typeof it === 'string') {
            node.children.push({ nodeType: 3, textContent: it });
            continue;
          }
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
      querySelectorAll(sel) {
        const out = [];
        const walk = (el) => {
          for (const ch of el.children || []) {
            if (!ch.tagName) continue;
            if (sel.startsWith('.') && ch.classList?.contains(sel.slice(1))) out.push(ch);
            else if (ch.tagName.toLowerCase() === sel.toLowerCase()) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
    };
    return node;
  };
  const head = makeNode('head');
  const doc = {
    head,
    createElement: (tag) => makeNode(tag),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt) }),
  };
  return { doc, makeNode };
}

function collectText(el) {
  if (!el) return '';
  if (el.nodeType === 3) return el.textContent || '';
  const self = el.textContent || '';
  const kids = (el.children || []).map(collectText).join(' ');
  return `${self} ${kids}`.trim();
}

function findButton(root, labelPart) {
  return root.querySelectorAll('button').find(b => String(b.textContent || '').includes(labelPart)) || null;
}

test('circuit-vcs parses engineering values, evaluates TB specs, and generates valid unified diffs & YAML', () => {
  const mhz = parseEngineeringValue('80.1 MHz', 'MHz');
  const khz = parseEngineeringValue('80100 kHz', 'MHz');
  assert.equal(mhz.family, 'hz');
  assert.ok(Math.abs(mhz.value - khz.value) < 1e-3);

  const verdict = evaluateTbSpecs(
    [
      { metric: 'A0', op: '>=', target: 45, unit: 'dB' },
      { metric: 'UGBW', op: '>=', target: 60, unit: 'MHz' },
      { metric: 'Iq', op: '<=', target: 120, unit: 'µA' },
    ],
    { A0: '48.1 dB', GBW: '80.1 MHz', Idd: '0.096 mA' },
  );
  assert.equal(verdict.status, 'passed');
  assert.equal(verdict.passed_count, 3);

  const diff = createUnifiedDiff('five-t-ota.scs', 'parameters W1=6u\n', 'parameters W1=20u\n');
  assert.equal(diff.added, 1);
  assert.equal(diff.removed, 1);
  const parsed = parseCircuitDiff(diff.diff, { fallbackPath: 'five-t-ota.scs' });
  assert.equal(parsed.hasCircuitChanges, true);

  const inferred = inferDefaultTbCiFromNetlist(OTA_SCS, { cellKey: 'five_t_ota', cellLabel: '5T-OTA', fileName: 'five-t-ota.scs' });
  assert.equal(inferred.simulator, 'ngspice');
  assert.ok(inferred.specs.length >= 4);

  const yaml = generateGithubActionsYaml(inferred);
  assert.match(yaml, /runs-on: ubuntu-latest/);
  assert.match(yaml, /ngspice -b five-t-ota\.scs/);
});

test('createLocalCircuitVcsStore seeds 5T-OTA, isolates libraries, and executes non-destructive rollback', () => {
  const storage = createMemoryStorage();
  const makeStore = () => createLocalCircuitVcsStore({
    storage,
    seedProvider: ({ cellKey }) => (cellKey === 'five_t_ota' ? buildFiveTOtaSeedState(OTA_SCS, OTA_JSON) : null),
  });
  const store = makeStore();
  const st = store.getState({ lib_key: '5t-ota', cell_key: 'five_t_ota', lib_label: '5T-OTA', cell_label: 'five_t_ota' });
  assert.equal(st.revisions.length, 2);
  assert.equal(st.pull_requests.length, 2);
  assert.equal(st.pull_requests[0].ci_status, 'failed');
  assert.equal(st.pull_requests[1].ci_status, 'passed');
  assert.equal(st.pull_requests[1].ci_summary, '9/9');
  assert.equal(st.ci_suite.specs.length, 9);

  // Non-destructive rollback to v1
  const rb = store.rollback({ lib_key: '5t-ota', cell_key: 'five_t_ota', target: 'v1', reason: '对比 v1 尺寸' });
  assert.match(rb.restored.text, /IBIAS=15u W1=6u L1=0\.5u/);
  assert.equal(rb.rollback_revision.version, 'rb-v1');
  assert.equal(rb.state.revisions.length, 3);

  // Reloading from storage preserves history
  const store2 = makeStore();
  const st2 = store2.getState({ lib_key: '5t-ota', cell_key: 'five_t_ota' });
  assert.equal(st2.revisions.length, 3);

  // Other library is cleanly isolated
  const other = store2.getState({ lib_key: 'other_lib', cell_key: 'my_bgr' });
  assert.equal(other.revisions.length, 0);
  assert.equal(other.pull_requests.length, 0);
});

test('failed Connector history read requires explicit local mode and keeps rollback local', async () => {
  const previous = globalThis.document, prevOption = globalThis.Option;
  globalThis.Option = function Option(text, value) { return {text, value}; };
  const {doc, makeNode} = createMinimalDom();
  globalThis.document = doc;
  let remoteWrites = 0, localApplied = 0;
  const container = makeNode('div');
  const handle = mountLibraryVersions({
    element:container, getActiveCircuit:()=>({entryPayload:{cell_name:'five_t_ota',netlist_text:OTA_SCS}}),
    localVcsStore:createLocalCircuitVcsStore({storage:createMemoryStorage(), seedProvider:()=>buildFiveTOtaSeedState(OTA_SCS, OTA_JSON)}),
    spiceowlAdapter:{isConnected:()=>true,isDirectConnector:()=>true,
      vcsState:async()=>{throw Error('offline');},vcsRollback:async()=>{remoteWrites++;}},
    applyRolledBackText:async()=>{localApplied++;},
  });
  try {
    await handle.refresh();
    assert.equal(handle.getState(), null);
    await findButton(container,'使用浏览器本地版本').onclick();
    await findButton(container,'历史').onclick();
    await findButton(container,'回档到此版本').onclick();
    assert.equal(localApplied,1);
    assert.equal(remoteWrites,0);
  } finally { handle.destroy(); globalThis.document = previous; globalThis.Option = prevOption; }
});

test('mountLibraryVersions works with bridge:null across all 4 tabs without errors, supports rollback, PR & TB CI', async () => {
  const prevDoc = globalThis.document;
  const prevOpt = globalThis.Option;
  const { doc, makeNode } = createMinimalDom();
  globalThis.document = doc;
  globalThis.Option = function Option(text, value) { return { text, value }; };

  try {
    const container = makeNode('div');
    const storage = createMemoryStorage();
    const localVcsStore = createLocalCircuitVcsStore({
      storage,
      seedProvider: ({ cellKey }) => (cellKey === 'five_t_ota' ? buildFiveTOtaSeedState(OTA_SCS, OTA_JSON) : null),
    });
    let liveText = OTA_SCS;
    const appliedHistory = [];
    const notifications = [];

    const handle = mountLibraryVersions({
      element: container,
      bridge: null,
      getActiveCircuit: () => ({
        label: '5T-OTA · 五管跨导运放',
        badge: 'ngspice-47 实跑',
        meta: '5T-OTA 原理图',
        entryPayload: {
          project_name: '5T-OTA 五管跨导运放',
          cell_name: 'five_t_ota',
          file_name: 'five-t-ota.scs',
          netlist_text: liveText,
        },
      }),
      getLiveSourceText: () => liveText,
      applyRolledBackText: async (restored) => {
        liveText = restored.text;
        appliedHistory.push(restored);
      },
      liveSync: {
        getState: () => ({
          steps: [
            {
              kind: 'workflow_milestone',
              milestone: {
                version: 'v3',
                title: '提升尾电流进一步拉高带宽 (v3)',
                status: 'pass',
                reason_unmet: '追求更大带宽余量',
                circuit_changes: 'IBIAS: 30u->40u',
                metrics: { A0: '47.5 dB', GBW: '95.0 MHz', PM: '76.0°', 'SR+': '82.0 V/µs', 't_s(1%)': '9.4 ns', CMRR: '71.5 dB', 'PSRR+': '48.0 dB', 'Vn@1M': '7.6 nV/√Hz', Iq: '115 µA' },
              },
            },
          ],
        }),
      },
      localVcsStore,
      notify: (msg) => notifications.push(msg),
      deferLoad: false,
    });

    await handle.refresh();
    // Tab 1 (文件): zero errors!
    assert.equal(container.querySelectorAll('.cg-cv-error').length, 0);
    assert.ok(collectText(container).includes('five-t-ota.scs'));

    // Tab 2 (历史): shows v2 & v1 and supports 1-click rollback to v1
    await findButton(container, '历史').onclick();
    assert.equal(container.querySelectorAll('.cg-cv-error').length, 0);
    assert.ok(collectText(container).includes('v2'));
    assert.ok(collectText(container).includes('v1'));

    const rbBtns = container.querySelectorAll('button').filter(b => String(b.textContent || '').includes('回档到此版本'));
    assert.equal(rbBtns.length, 2);
    // Second card is v1 (newest first: v2, v1)
    await rbBtns[1].onclick();
    assert.equal(appliedHistory.length, 1);
    assert.match(liveText, /IBIAS=15u W1=6u L1=0\.5u/);

    // Tab 3 (提交 / PR): reuse latest AI milestone description & submit PR #3
    await findButton(container, '提交 / PR').onclick();
    assert.equal(container.querySelectorAll('.cg-cv-error').length, 0);
    assert.ok(collectText(container).includes('CI PASS 9/9'));

    await findButton(container, '复用最新 AI 大节点描述').onclick();
    await findButton(container, '提交 Pull Request').onclick();
    assert.equal(handle.getState().pull_requests.length, 3);
    assert.equal(handle.getState().pull_requests[2].version, 'v3');
    assert.equal(handle.getState().pull_requests[2].ci_status, 'passed');

    // Tab 4 (Testbench CI): run CI and verify YAML & spec table render with zero errors
    await findButton(container, 'Testbench CI').onclick();
    assert.equal(container.querySelectorAll('.cg-cv-error').length, 0);
    await findButton(container, '▶ 运行 Testbench CI').onclick();
    assert.ok(collectText(container).includes('GitHub Actions'));
    assert.ok(container.querySelectorAll('.cg-cv-spec-table').length >= 1);

    handle.destroy();
  } finally {
    globalThis.document = prevDoc;
    globalThis.Option = prevOpt;
  }
});

test('AI protocol maps rollback_version & vcs_updated patches and suppresses noisy tool duplicates', () => {
  for (const op of ['submit_pr', 'list_versions', 'rollback_version', 'save_tb_ci', 'run_tb_ci']) {
    const dup = mapSpiceOwlEventToCoDesign({
      method: 'tool/result',
      params: { success: true, tool: 'chipdock_workbench', result: { operation: op } },
    });
    assert.equal(dup, null, `expected ${op} tool/result duplicate to be suppressed`);
  }

  const rbEv = mapSpiceOwlUiPatchToCoDesign({
    kind: 'chipdock_action',
    revision: 7,
    payload: {
      operation: 'rollback_version',
      target_version: 'v1',
      cell_key: 'five_t_ota',
      payload: { text: OTA_SCS, cell_name: 'five_t_ota' },
    },
  });
  assert.equal(rbEv.kind, 'schematic_edit');
  assert.equal(rbEv.meta.chipdock_action.operation, 'rollback_version');
  assert.equal(rbEv.meta.chipdock_action.revision, 7);

  const updEv = mapSpiceOwlUiPatchToCoDesign({
    kind: 'chipdock_action',
    payload: { operation: 'vcs_updated', title: '已更新 Testbench CI' },
  });
  assert.equal(updEv.kind, 'workbench_action');
  assert.equal(updEv.meta.chipdock_action.operation, 'vcs_updated');

  const prefix = buildChipDockContextPrefix({ label: '5T-OTA' });
  assert.match(prefix, /5T-OTA/);
  assert.doesNotMatch(prefix, /受管工作树/);
  const managed = buildChipDockContextPrefix({entryPayload:{workspace_ref:{
    library_id:'analog', cell_id:'tb', view_id:'schematic', branch:'draft',
    base_commit:'base', workspace_revision:'rev', design_sha256:'digest', unrelated:'private',
  }}});
  for (const term of ['analog', 'tb', 'draft', 'rev', 'digest', 'workspace_info', 'read_design', 'impact', 'check_library', 'source_mode=index']) {
    assert.ok(managed.includes(term), term);
  }
  assert.doesNotMatch(managed, /private/);
  assert.match(managed, /find_symbol.*inspect_symbol.*library\.json.*model_bindings\[模型名\]\.symbol.*read_design.*sync_pdk_symbols/);
  assert.doesNotMatch(managed, /register_model_symbols/);
  assert.doesNotMatch(prefix, /spiceowl-circuit-vcs-ci|rollback_version|save_tb_ci/);
});

test('offline revisions never infer CI data and reject ambiguous primary hashes',()=>{
  const store=createLocalCircuitVcsStore({storage:createMemoryStorage(),
    seedProvider:()=>buildFiveTOtaSeedState(OTA_SCS,OTA_JSON)});
  const scope={lib_key:'5t-ota',cell_key:'five_t_ota'};
  const result=store.runTbCi(scope);
  assert.equal(result.ci_run.status,'unverified');
  assert.equal(result.ci_run.run_id,null);
  assert.equal(result.ci_run.pr_number,null);
  assert.equal(result.state.pull_requests.at(-1).ci_status,'passed');
  const save=n=>store.saveSnapshot({...scope,file_name:'top.scs',netlist_text:'include "child.scs"\n',
    support_files:{'child.scs':'R1 a b '+n+'k\n'}});
  const first=save(1).revision;
  save(2);
  assert.throws(()=>store.rollback({...scope,target:first.source_sha256}),/revision ID/);
  assert.ok(store.rollback({...scope,target:first.rev_id}).restored.support_files['child.scs'].includes('1k'));
});
