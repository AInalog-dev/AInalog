import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadCore } from '../../apps/web/vendor/rnl-viewer/core/core.js';
import { buildImportedRnlSource, prepareImportedNetlist } from '../../apps/web/studio/project-import.js';
import { avoidSharedSubcircuitCellId, subcircuitNames } from '../../apps/web/studio/netlist-split.js';

const SYMBOL = '// %sym = @DEFINE-SYMBOL(box=[-2,-1.5,2,1.5]) { %p1 = (-2,0) @PIN(terminal=1, direction="left"); %p2 = (2,0) @PIN(terminal=2, direction="right"); (-2,-1.5) @RECTANGLE(width=4,height=3); ? @TEXT("${name}",key="name",halign="middle") => @PLACE(0,2.5) };';
const FLAT_EXPORT = [
  '// Generated for: spectre',
  '// @RNL(type="header") { @VERSION("0.3") }',
  '// Cell name: TOP',
  'simulator lang=spectre',
  'global 0',
  'subckt LEAF (a b)',
  'R_IN (a b) resistor r=500',
  '// @RNL {',
  SYMBOL.replace('%sym', '%sub_sym'),
  '// # @SET-SYMBOL %sub_sym; #"R_IN" @SET-SYMBOL %sub_sym; #"R_IN" @PLACE(0,0)',
  '// }',
  'ends LEAF',
  'subckt SECOND (b c)',
  'R_S (b c) resistor r=750',
  'ends SECOND',
  'I0 (in mid) LEAF',
  'I1 (out ref) SECOND',
  'R0 (mid out) resistor r=1k',
  '// @RNL(author="test") {',
  SYMBOL.replace('%sym', '%sym_box'),
  '// #"R0" @SET-SYMBOL %sym_box; #"R0" @PLACE(12,0);',
  '// #"I1" @SET-SYMBOL %sym_box; #"I1" @PLACE(24,0);',
  '// #"I0" @SET-SYMBOL %sym_box; #"I0" @PLACE(0,0)',
  '// }',
  '',
].join('\n');

test('flat multi-cell export is split into one file per subcircuit with a top-level entry', () => {
  const prepared = prepareImportedNetlist({
    entryPath: 'proj/TOP.scs',
    fileName: 'TOP.scs',
    cellName: 'TOP',
    text: FLAT_EXPORT,
    supportFiles: { 'existing.inc': '// keep\n' },
    rnlSnapshot: null,
  });
  assert.equal(prepared.entryPath, 'proj/TOP.scs');
  assert.equal(prepared.fileName, 'TOP.scs');
  assert.deepEqual(Object.keys(prepared.supportFiles).sort(), ['LEAF.scs', 'SECOND.scs', 'existing.inc']);
  assert.equal(prepared.supportFiles['existing.inc'], '// keep\n');
  assert.doesNotMatch(prepared.text, /^\s*\.?subckt\b/im);
  assert.match(prepared.text, /I0 \(in mid\) LEAF/);
  assert.match(prepared.text, /R0 \(mid out\) resistor r=1k/);
  assert.match(prepared.text, /@RNL\(author="test"\)/);
  assert.match(prepared.text, /include "LEAF\.scs"/);
  assert.match(prepared.text, /include "SECOND\.scs"/);
  assert.equal(prepared.rnlSnapshot['/proj/TOP.scs'], prepared.text);
  assert.equal(prepared.rnlSnapshot['/proj/LEAF.scs'], prepared.supportFiles['LEAF.scs']);
  assert.equal(prepared.rnlSnapshot['/proj/SECOND.scs'], prepared.supportFiles['SECOND.scs']);

  const leaf = prepared.supportFiles['LEAF.scs'];
  assert.ok(leaf.startsWith('// Cell LEAF (split from proj/TOP.scs)\n// @RNL(type="header") { @VERSION("0.3") }\n'));
  assert.match(leaf, /subckt LEAF \(a b\)/);
  assert.match(leaf, /#"R_IN" @PLACE\(0,0\)/);
  assert.match(leaf, /ends LEAF/);
  assert.equal(prepared.rnlSnapshot['/proj/TOP.scs'].includes('ends LEAF'), false);
  assert.match(prepared.supportFiles['SECOND.scs'], /subckt SECOND \(b c\)/);
  assert.match(prepared.supportFiles['SECOND.scs'], /@RNL\(type="header"\)/);
});

test('split child filenames never overwrite existing support or snapshot files', () => {
  const text = [
    'simulator lang=spectre',
    'subckt DUP (a b)',
    'R1 (a b) resistor r=1k',
    'ends DUP',
    'subckt OTHER (a b)',
    'R2 (a b) resistor r=2k',
    'ends OTHER',
    'R0 (in out) resistor r=3k',
    '',
  ].join('\n');
  const prepared = prepareImportedNetlist({
    entryPath: 'TOP.scs',
    fileName: 'TOP.scs',
    text,
    supportFiles: { 'DUP.scs': '// user copy\n', 'OTHER.scs': '// user other\n' },
    rnlSnapshot: null,
  });
  assert.deepEqual(
    Object.keys(prepared.supportFiles).sort(),
    ['DUP.scs', 'DUP_1.scs', 'OTHER.scs', 'OTHER_1.scs'],
  );
  assert.equal(prepared.supportFiles['DUP.scs'], '// user copy\n');
  assert.equal(prepared.supportFiles['OTHER.scs'], '// user other\n');
  assert.match(prepared.text, /include "DUP_1\.scs"/);
  assert.match(prepared.text, /include "OTHER_1\.scs"/);
  assert.match(prepared.supportFiles['DUP_1.scs'], /subckt DUP /);
  assert.match(prepared.supportFiles['OTHER_1.scs'], /subckt OTHER /);
});

test('split cells survive the 0.3 to 0.4 upgrade and resolve in the real RNL core', async () => {
  const prepared = prepareImportedNetlist({
    entryPath: 'proj/TOP.scs',
    fileName: 'TOP.scs',
    cellName: 'TOP',
    text: FLAT_EXPORT,
  });
  const source = buildImportedRnlSource(prepared);
  for (const path of ['/proj/TOP.scs', '/proj/LEAF.scs', '/proj/SECOND.scs']) {
    assert.match(source.snapshot[path], /@VERSION\("0\.4"\)/);
    assert.match(source.snapshot[path], /@USE-PACKAGE\(name="rnl-std-all", version="0\.4"\)/);
  }
  const core = await loadCore(readFileSync(new URL('../../apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm', import.meta.url)));
  const built = core.build({ entry: source.path, files: { ...source.snapshot }, dialect: 'spectre' });
  assert.equal(built.failed, null);
  assert.deepEqual((built.diagnostics || []).filter(d => d.severity === 'error' || d.severity === 'fatal'), []);
  assert.equal(built.levels.length, 3);
  assert.ok(built.levels[0].svg.includes('R0'));
});

test('single embedded subcircuit plus top-level testbench is split and saved under a non-conflicting cell id', async () => {
  const text = [
    '// Folded cascode testbench',
    '// @RNL(type="header") { @VERSION("0.3") }',
    'simulator lang=spectre',
    'subckt aigc_folded_cascode (inp inn out)',
    'R1 (inp out) resistor r=1k',
    '// @RNL(author="test") {',
    SYMBOL.replace('%sym', '%sub_sym'),
    '// #"R1" @SET-SYMBOL %sub_sym; #"R1" @PLACE(0,0)',
    '// }',
    'ends aigc_folded_cascode',
    'XDUT (inp inn out) aigc_folded_cascode',
    'V1 (inp 0) vsource dc=1',
    'dcOp dc',
    '// @RNL(author="test") {',
    SYMBOL.replace('%sym', '%tb_sym'),
    '// #"XDUT" @SET-SYMBOL %tb_sym; #"XDUT" @PLACE(0,0)',
    '// }',
    '',
  ].join('\n');
  const prepared = prepareImportedNetlist({
    entryPath: 'folded/aigc_folded_cascode.scs',
    fileName: 'aigc_folded_cascode.scs',
    cellName: 'aigc_folded_cascode',
    text,
  });
  assert.equal(prepared.entryPath, 'folded/aigc_folded_cascode.scs');
  assert.deepEqual(Object.keys(prepared.supportFiles), ['aigc_folded_cascode_1.scs']);
  assert.doesNotMatch(prepared.text, /^\s*\.?subckt\b/im);
  assert.match(prepared.text, /XDUT \(inp inn out\) aigc_folded_cascode/);
  assert.match(prepared.text, /V1 \(inp 0\) vsource dc=1/);
  assert.match(prepared.text, /include "aigc_folded_cascode_1\.scs"/);
  assert.match(prepared.supportFiles['aigc_folded_cascode_1.scs'], /subckt aigc_folded_cascode \(inp inn out\)/);
  assert.equal(prepared.rnlSnapshot['/folded/aigc_folded_cascode_1.scs'], prepared.supportFiles['aigc_folded_cascode_1.scs']);

  assert.deepEqual(subcircuitNames(prepared.text), []);
  assert.equal(avoidSharedSubcircuitCellId('aigc_folded_cascode', prepared.supportFiles), 'aigc_folded_cascode_tb');
  assert.equal(avoidSharedSubcircuitCellId('unrelated', prepared.supportFiles), 'unrelated');

  const source = buildImportedRnlSource(prepared);
  const core = await loadCore(readFileSync(new URL('../../apps/web/vendor/rnl-viewer/core/rnl_runtime_wasm.wasm', import.meta.url)));
  const built = core.build({ entry: source.path, files: { ...source.snapshot }, dialect: 'spectre' });
  assert.equal(built.failed, null);
  assert.deepEqual((built.diagnostics || []).filter(d => d.severity === 'error' || d.severity === 'fatal'), []);
  assert.equal(built.levels.length, 2);
});

test('cell-only file with one subcircuit is left intact by the importer', () => {
  const text = [
    '// @RNL(type="header") { @VERSION("0.3") }',
    'simulator lang=spectre',
    'subckt only_cell (a b)',
    'R1 (a b) resistor r=1k',
    'ends only_cell',
    '',
  ].join('\n');
  const prepared = prepareImportedNetlist({
    entryPath: 'only_cell.scs',
    fileName: 'only_cell.scs',
    text,
  });
  assert.equal(prepared.text, text);
  assert.deepEqual(prepared.supportFiles ?? {}, {});
});

test('SPICE single-cell file with .end stays intact, multi-subckt SPICE uses .sp/.include before .end, and multi-subckt supportFiles split cleanly', () => {
  const singleSpice = [
    '* single cell',
    '.subckt inv a y',
    'R1 a y 1k',
    '.ends inv',
    '.end',
    '',
  ].join('\n');
  const singlePrepared = prepareImportedNetlist({
    entryPath: 'inv.sp',
    fileName: 'inv.sp',
    text: singleSpice,
  });
  assert.equal(singlePrepared.text, singleSpice);
  assert.deepEqual(singlePrepared.supportFiles ?? {}, {});

  const mixedSpice = [
    '* mixed spice',
    '.subckt buf a y',
    'R1 a y 1k',
    '.ends buf',
    'X0 in out buf',
    'V1 in 0 dc 1',
    '.end',
    '',
  ].join('\n');
  const mixedPrepared = prepareImportedNetlist({
    entryPath: 'tb.sp',
    fileName: 'tb.sp',
    text: mixedSpice,
  });
  assert.deepEqual(Object.keys(mixedPrepared.supportFiles), ['buf.sp']);
  assert.match(mixedPrepared.supportFiles['buf.sp'], /^\* Cell buf/m);
  const incIdx = mixedPrepared.text.indexOf('.include "buf.sp"');
  const endIdx = mixedPrepared.text.indexOf('.end');
  assert.ok(incIdx >= 0 && endIdx > incIdx, 'SPICE .include must precede .end');

  // Support file with >=2 subckts + external PDK include must split & resolve cleanly.
  const top = 'simulator lang=spectre\ninclude "cells.scs"\nX0 (a b) parent_cell\nV1 (a 0) vsource dc=1\n';
  const cells = [
    'simulator lang=spectre',
    'include "/opt/pdk/models.scs" section=tt',
    'subckt leaf_cell (a b)',
    'R1 (a b) resistor r=1k',
    'ends leaf_cell',
    'subckt parent_cell (a b)',
    'I0 (a b) leaf_cell',
    'ends parent_cell',
    '',
  ].join('\n');
  const src = buildImportedRnlSource({
    entryPath: 'tb.scs',
    fileName: 'tb.scs',
    text: top,
    supportFiles: { 'cells.scs': cells },
  });
  assert.ok(src.snapshot['/cells.scs']);
  assert.ok(src.snapshot['/leaf_cell.scs']);
});
