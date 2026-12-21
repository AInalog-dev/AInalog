import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadCore } from '../../apps/web/vendor/rnl-viewer/core/core.js';
import { upgradeRnlFiles03To04 } from '../../modules/schematic/rnl-compat-upgrade.js';
import {
  buildNativeCommentsAiPrompt,
  extractRawCommentRecords,
  formatSelectedTargetLabel,
} from '../../modules/schematic/comments-bridge.js';

const ROOT = resolve(import.meta.dirname, '../..');
const WASM = readFileSync(resolve(ROOT, 'apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm'));
const core = await loadCore(WASM);

test('RNL Core 0.6.7 natively writes object-bound (#M4, &vout) and vector sketch comments on 5T-OTA and feeds AI prompt', () => {
  const entry = '/five-t-ota.scs';
  const baseText = readFileSync(resolve(ROOT, 'apps/web/demo/five-t-ota.scs'), 'utf8');

  // 1. Add native object-bound comment on transistor #M4
  const step1 = core.editComments({
    entry,
    files: { [entry]: baseText },
    stamp: { seconds: 1734700000, seed: 1001 },
    edit_comments: {
      op: 'add-comment',
      anchor: '#M4',
      text: '这个晶体管换成 nmos 并增大宽度 W3',
      layer: 'red',
    },
  });
  assert.ok(step1?.id, 'core.editComments should assign a comment id');
  assert.match(step1.text, /@RNL\(type="comment"/);

  // 2. Add native net-bound comment on wire &vout + vector sketch stroke
  const step2 = core.editComments({
    entry,
    files: { [entry]: step1.text },
    stamp: { seconds: 1734700005, seed: 2002 },
    edit_comments: {
      op: 'add-comment',
      anchor: '&vout',
      text: '输出节点检查负载电容 CL',
      layer: 'blue',
      marks: ['@LINE {(10, 5) (16, 8) (22, 5)}'],
    },
  });
  assert.ok(step2?.id);

  // 3. Re-build in Core 0.6.7 and verify native comments, anchors, marks, and ZERO errors
  const built = core.build({ entry, files: { [entry]: step2.text }, dialect: 'spectre' });
  assert.equal(built.failed, null);
  assert.deepEqual((built.diagnostics || []).filter((d) => d.severity === 'error'), []);
  const comments = built.levels[0]?.comments || [];
  assert.equal(comments.length, 2);
  const byAnchor = new Map(comments.map((c) => [c.anchor, c]));
  assert.ok(byAnchor.has('#M4'), 'should contain comment anchored to #M4');
  assert.ok(byAnchor.has('&vout'), 'should contain comment anchored to &vout');
  assert.ok(byAnchor.get('&vout').marks.length >= 1, 'vector sketch stroke must be parsed as native mark');

  // 4. Verify selected target label & AI prompt bridge
  const m4Idx = built.objects.findIndex((o) => o.kind === 'instance' && o.name === 'M4');
  const voutIdx = built.objects.findIndex((o) => o.kind === 'net' && o.name === 'vout');
  assert.equal(formatSelectedTargetLabel(built, m4Idx), '#M4');
  assert.equal(formatSelectedTargetLabel(built, voutIdx), '&vout');

  const raw = extractRawCommentRecords(built);
  assert.match(raw, /@RNL\(type="comment"/);
  const prompt = buildNativeCommentsAiPrompt(built, 0);
  assert.match(prompt, /\[对象 #M4\]/);
  assert.match(prompt, /\[对象 &vout\]/);
  assert.match(prompt, /这个晶体管换成 nmos/);
  assert.match(prompt, /含 1 处矢量图形\/手绘标记/);
  assert.match(prompt, /原始 @RNL\(type="comment"\) 记录/);
});

test('RNL Core 0.6.7 native comments work on upgraded immutable library cmos-inverter', () => {
  const entry = '/lib/basics/cmos-inverter/schematic/cmos-inverter.scs';
  const rawFiles = {
    [entry]: readFileSync(resolve(ROOT, 'lib/basics/cmos-inverter/schematic/cmos-inverter.scs'), 'utf8'),
    '/lib/basics/cmos-inverter/schematic/eda-symbol.rnl': readFileSync(
      resolve(ROOT, 'lib/_shared/rnl/382e4b3f831ed39c335518251554643e574f0e13aecf4a3d95d0a2a6ec2d1f2a/eda-symbol.rnl'),
      'utf8',
    ),
    '/lib/basics/cmos-inverter/schematic/eda-style.rnl': readFileSync(
      resolve(ROOT, 'lib/_shared/rnl/e80ce64128f088c9a9abd2034d4d7fc31348a5b8b224ad4c6a899e2a6782453d/eda-style.rnl'),
      'utf8',
    ),
  };
  const upgraded = upgradeRnlFiles03To04(rawFiles);
  const commented = core.editComments({
    entry,
    files: upgraded,
    stamp: { seconds: 1734700010, seed: 3003 },
    edit_comments: {
      op: 'add-comment',
      level: 'CMOS_INVERTER',
      anchor: '#M10',
      text: '确认 PMOS 宽长比对称性',
      layer: 'purple',
    },
  });
  const doc = core.build({
    entry,
    files: { ...upgraded, [entry]: commented.text },
    dialect: 'spectre',
  });
  assert.equal(doc.failed, null);
  assert.deepEqual((doc.diagnostics || []).filter((d) => d.severity === 'error'), []);
  const invLevel = doc.levels.find((l) => l.title === 'CMOS_INVERTER');
  assert.ok(invLevel);
  assert.equal(invLevel.comments.length, 1);
  assert.equal(invLevel.comments[0].anchor, '#M10');
});
