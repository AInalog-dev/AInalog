import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadCore} from '../../apps/web/vendor/rnl-viewer/core/core.js';
import {parseEditableScope} from '../../apps/web/studio/schematic-editor/rnl-codec.js';
import {assertManifest, manifestAction} from '../../apps/web/studio/plugins/manifest.js';
import {buildPluginContext} from '../../apps/web/studio/plugins/context.js';
import {normalizeResult} from '../../apps/web/studio/plugins/result.js';
import {buildCandidate} from '../../apps/web/studio/plugins/operations.js';
import {actions} from '../../examples/plugins/mirror-bias/main.js';

const FIXTURE = readFileSync(new URL('../fixtures/amplifier-open-bias.scs', import.meta.url), 'utf8');
const MANIFEST = assertManifest(JSON.parse(readFileSync(new URL('../../examples/plugins/mirror-bias/plugin.json', import.meta.url), 'utf8')));

function contextFor(text, selectedName) {
  const parsed = parseEditableScope(text);
  const objects = parsed.instances.map((instance) => ({kind: 'instance', name: instance.name}));
  const selected = objects.findIndex((object) => object.name === selectedName);
  return buildPluginContext({
    manifest: MANIFEST,
    action: manifestAction(MANIFEST, 'generate-bias'),
    text,
    doc: {objects},
    current: {path: '/fixture.scs'},
    selected,
  });
}

test('example generate-bias produces a compilable mirror bias proposal', async () => {
  const context = contextFor(FIXTURE, 'M1');
  const action = manifestAction(MANIFEST, 'generate-bias');
  const raw = await actions['generate-bias'](context, {biasCurrent: '20u'});
  const result = normalizeResult(raw, action);
  assert.equal(result.proposal.operations.length, 3);

  const candidate = buildCandidate(FIXTURE, {
    scopeName: '(top)',
    operations: result.proposal.operations,
    placement: action.placement,
    selected: 'M1',
  });
  assert.match(candidate.text, /MBIAS \(vbias vbias 0 0\) nmos_180 W=2u L=0\.18u/);
  assert.match(candidate.text, /IBIAS \(vdd vbias\) isource dc=20u/);
  assert.match(candidate.text, /\$CURRENT_MIRROR_N/);

  const core = await loadCore(readFileSync(new URL('../../apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm', import.meta.url)));
  const doc = core.build({entry: '/plugin.scs', files: {'/plugin.scs': candidate.text}, dialect: 'spectre'});
  const errors = (doc.diagnostics || []).filter((diagnostic) => diagnostic.severity === 'error' || diagnostic.severity === 'fatal');
  assert.equal(doc.failed, null);
  assert.deepEqual(errors, []);
});

test('example check-bias reports an open gate and then a complete bias', async () => {
  const action = manifestAction(MANIFEST, 'check-bias');
  const open = normalizeResult(await actions['check-bias'](contextFor(FIXTURE, 'M1'), {}), action);
  assert.equal(open.report.format, 'table');
  assert.equal(open.annotations[0].severity, 'warning');
  assert.match(open.report.rows[1].join(' '), /缺少偏置/);

  const biased = FIXTURE
    .replace('M2 (out vbias vdd vdd) pmos_180 W=4u L=0.18u', 'M2 (out vbias vdd vdd) pmos_180 W=4u L=0.18u\nMBIAS (vbias vbias 0 0) nmos_180 W=2u L=0.18u\nIBIAS (vdd vbias) isource dc=20u')
    .replace(/\n\.end/, '\n%bias1 = #MBIAS(ref) #M1(out) @AS $CURRENT_MIRROR_N;\n{#MBIAS #M1} @AS $MATCHED;\n\n.end');
  const closed = normalizeResult(await actions['check-bias'](contextFor(biased, 'M1'), {}), action);
  const m1 = closed.annotations.find((annotation) => annotation.target.name === 'M1');
  assert.equal(m1.severity, 'info');
  assert.match(m1.label, /MBIAS/);
});
