import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadCore} from '../../apps/web/vendor/rnl-viewer/core/core.js';
import {parseEditableScope} from '../../apps/web/studio/schematic-editor/rnl-codec.js';
import {
  buildCandidate,
  normalizeOperations,
  MAX_OPERATIONS,
} from '../../apps/web/studio/plugins/operations.js';

const FIXTURE = readFileSync(new URL('../fixtures/amplifier-open-bias.scs', import.meta.url), 'utf8');

test('instance.add and rnl.add build a valid mirror-bias candidate', async () => {
  const candidate = buildCandidate(FIXTURE, {
    scopeName: '(top)',
    selected: 'M1',
    operations: normalizeOperations([
      {
        op: 'instance.add',
        instance: {
          name: 'MBIAS',
          prefix: 'M',
          model: 'nmos_180',
          nodes: ['vbias', 'vbias', '0', '0'],
          params: {W: '2u', L: '0.18u'},
        },
      },
      {
        op: 'rnl.add',
        statements: [
          '%bias1 = #MBIAS(ref) #M1(out) @AS $CURRENT_MIRROR_N;',
          '{#MBIAS #M1} @AS $MATCHED;',
        ],
      },
    ]),
  });

  assert.match(candidate.text, /MBIAS \(vbias vbias 0 0\) nmos_180/);
  assert.match(candidate.text, /@PLACE\(12, 0, priority="high"\)/);
  assert.match(candidate.text, /%bias1 = #MBIAS\(ref\) #M1\(out\) @AS \$CURRENT_MIRROR_N;/);
  assert.equal(parseEditableScope(candidate.text).instances.some((instance) => instance.name === 'MBIAS'), true);

  const core = await loadCore(readFileSync(new URL('../../apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm', import.meta.url)));
  const doc = core.build({entry: '/plugin.scs', files: {'/plugin.scs': candidate.text}, dialect: 'spectre'});
  const errors = (doc.diagnostics || []).filter((diagnostic) => diagnostic.severity === 'error' || diagnostic.severity === 'fatal');
  assert.equal(doc.failed, null);
  assert.deepEqual(errors, []);
});

test('duplicate instance names are rejected instead of silently renamed', () => {
  assert.throws(() => buildCandidate(FIXTURE, {
    operations: normalizeOperations([{
      op: 'instance.add',
      instance: {name: 'M1', model: 'nmos_180', nodes: ['a', 'b', '0', '0']},
    }]),
  }), /已存在/);
});

test('unknown operations and malformed coordinates are rejected', () => {
  assert.throws(() => normalizeOperations([{op: 'net.rewire'}]), /不支持/);
  assert.throws(() => normalizeOperations([{
    op: 'instance.add',
    instance: {name: 'MX', model: 'nmos_180', nodes: ['a'], x: 1},
  }]), /x 和 y/);
});

test('generated RNL records cannot be proposed by a plugin', () => {
  assert.throws(() => normalizeOperations([{
    op: 'rnl.add',
    statements: ['#M1 @PLACE(1, 2) ; @RNL(type="generated")'],
  }]), /generated/);
});

test('operation count is bounded', () => {
  const operations = Array.from({length: MAX_OPERATIONS + 1}, (_, index) => ({
    op: 'instance.remove',
    instance: {name: `M${index}`},
  }));
  assert.throws(() => normalizeOperations(operations), /不能超过/);
});

test('plugin placement requires explicit coordinates', () => {
  assert.throws(() => buildCandidate(FIXTURE, {
    placement: 'plugin',
    operations: normalizeOperations([{
      op: 'instance.add',
      instance: {name: 'MX', model: 'nmos_180', nodes: ['a', 'b', '0', '0']},
    }]),
  }), /没有给 MX 提供 x\/y/);
});
