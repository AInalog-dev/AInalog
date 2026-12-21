import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadCore} from '../../apps/web/vendor/rnl-viewer/core/core.js';
import {parseEditableScope} from '../../apps/web/studio/schematic-editor/rnl-codec.js';
import {assertManifest, manifestAction} from '../../apps/web/studio/plugins/manifest.js';
import {buildPluginContext} from '../../apps/web/studio/plugins/context.js';
import {normalizeResult} from '../../apps/web/studio/plugins/result.js';
import {buildCandidate} from '../../apps/web/studio/plugins/operations.js';
import {actions} from '../../examples/plugins/constant-gm-bias/main.js';

const FIXTURE = readFileSync(new URL('../fixtures/amplifier-open-bias.scs', import.meta.url), 'utf8');
const MANIFEST = assertManifest(JSON.parse(readFileSync(
  new URL('../../examples/plugins/constant-gm-bias/plugin.json', import.meta.url),
  'utf8',
)));
const ACTION = manifestAction(MANIFEST, 'generate-bias');

function contextFor(text, selectedName) {
  const parsed = parseEditableScope(text);
  const objects = parsed.instances.map((instance) => ({kind: 'instance', name: instance.name}));
  const selected = objects.findIndex((object) => object.name === selectedName);
  return buildPluginContext({
    manifest: MANIFEST,
    action: ACTION,
    text,
    doc: {objects},
    current: {path: '/fixture.scs'},
    selected,
  });
}

async function candidateFor(selectedName, options = {}) {
  const raw = await actions['generate-bias'](contextFor(FIXTURE, selectedName), options);
  const result = normalizeResult(raw, ACTION);
  assert.equal(result.proposal.operations.length, 6);
  return buildCandidate(FIXTURE, {
    scopeName: '(top)',
    operations: result.proposal.operations,
    placement: ACTION.placement,
    selected: selectedName,
  });
}

async function assertCompiles(text) {
  const core = await loadCore(readFileSync(
    new URL('../../apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm', import.meta.url),
  ));
  const doc = core.build({entry: '/constant-gm.scs', files: {'/constant-gm.scs': text}, dialect: 'spectre'});
  const errors = (doc.diagnostics || []).filter((diagnostic) => (
    diagnostic.severity === 'error' || diagnostic.severity === 'fatal'
  ));
  assert.equal(doc.failed, null);
  assert.deepEqual(errors, []);
}

test('constant-gm generates the NMOS mirror-bias topology from topology-synth', async () => {
  const candidate = await candidateFor('M1');
  assert.match(candidate.text, /M1r \(vbias vbias 0 0\) nmos_180 W=2u L=0\.18u/);
  assert.match(candidate.text, /Mcgm2 \(vbias_CGM_P vbias vbias_CGM_R 0\) nmos_180 W=2u L=0\.18u m=4/);
  assert.match(candidate.text, /MPcgm1 \(vbias vbias_CGM_P vdd vdd\) pmos_180 W=20u L=0\.18u/);
  assert.match(candidate.text, /MPcgm2 \(vbias_CGM_P vbias_CGM_P vdd vdd\) pmos_180 W=20u L=0\.18u/);
  assert.match(candidate.text, /Rcgm1 \(vbias_CGM_R 0\) resistor r=5k/);
  assert.match(candidate.text, /%cgmMirror = #MPcgm1\(out\) #MPcgm2\(ref\) @AS \$CURRENT_MIRROR_P;/);
  assert.match(candidate.text, /\{#MPcgm1 #MPcgm2\} @AS \$MATCHED;?/);
  await assertCompiles(candidate.text);
});

test('constant-gm mirrors a PMOS target with the NMOS dual core', async () => {
  const candidate = await candidateFor('M2');
  assert.match(candidate.text, /M2r \(vbias vbias vdd vdd\) pmos_180 W=4u L=0\.18u/);
  assert.match(candidate.text, /MPcgm2 \(vbias_CGM_N vbias vbias_CGM_R vdd\) pmos_180 W=4u L=0\.18u m=4/);
  assert.match(candidate.text, /Mcgm1 \(vbias vbias_CGM_N 0 0\) nmos_180 W=20u L=0\.18u/);
  assert.match(candidate.text, /Mcgm2 \(vbias_CGM_N vbias_CGM_N 0 0\) nmos_180 W=20u L=0\.18u/);
  assert.match(candidate.text, /Rcgm1 \(vbias_CGM_R vdd\) resistor r=5k/);
  assert.match(candidate.text, /%cgmMirror = #Mcgm1\(out\) #Mcgm2\(ref\) @AS \$CURRENT_MIRROR_N;/);
  await assertCompiles(candidate.text);
});

test('constant-gm honours size ratio, widths and degeneration resistance', async () => {
  const raw = await actions['generate-bias'](contextFor(FIXTURE, 'M1'), {
    sizeRatio: 6,
    mirrorWidth: '3u',
    complementaryWidth: '24u',
    degenerationResistance: '8k',
  });
  const result = normalizeResult(raw, ACTION);
  const candidate = buildCandidate(FIXTURE, {
    scopeName: '(top)',
    operations: result.proposal.operations,
    placement: ACTION.placement,
    selected: 'M1',
  });
  assert.match(candidate.text, /M1r \(vbias vbias 0 0\) nmos_180 W=3u L=0\.18u/);
  assert.match(candidate.text, /m=6/);
  assert.match(candidate.text, /W=24u/);
  assert.match(candidate.text, /r=8k/);
  await assertCompiles(candidate.text);
});

test('constant-gm requires a selected MOS target', async () => {
  const context = buildPluginContext({
    manifest: MANIFEST,
    action: ACTION,
    text: FIXTURE,
    doc: {objects: []},
    current: {path: '/fixture.scs'},
    selected: null,
  });
  assert.throws(
    () => actions['generate-bias'](context, {}),
    /请先在原理图中选中/,
  );
});
