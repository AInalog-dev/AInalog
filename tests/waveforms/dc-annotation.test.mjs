import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  applyDcPreset,
  createDcAnnotationConfig,
  enrichDeviceOp,
  extractDcAnnotationData,
  formatDeviceCallout,
  parseNumericValue,
  pickDeviceCalloutRect,
  resolveSchematicAnchors,
} from '../../modules/waveforms/dc-annotation.js';
import { extractSpiceOwlRunDcData } from '../../apps/web/remote/spiceowl-waveforms.js';

const otaResults = JSON.parse(readFileSync(new URL('../../apps/web/demo/ota-results.json', import.meta.url), 'utf8'));

test('extractDcAnnotationData parses real 5T-OTA ngspice DC nodes and derives Virtuoso OP metrics', () => {
  const dc = extractDcAnnotationData(otaResults);
  assert.ok(dc);
  assert.equal(dc.nodes.length, 6);
  const vout = dc.nodes.find(n => n.name === 'vout');
  assert.ok(vout);
  assert.equal(vout.formatted, '901 mV');

  assert.equal(dc.devices.length, 6);
  const m1 = dc.devices.find(d => d.id === 'M1');
  assert.ok(m1);
  assert.equal(m1.region, 'SAT');
  assert.ok(Math.abs(m1.id_A - 32.95e-6) < 1e-9);
  assert.ok(Math.abs(m1.gm_S - 524.5e-6) < 1e-9);
  // gm/Id = 524.5u / 32.95u ≈ 15.92 V^-1
  assert.ok(m1.gm_over_id > 15.8 && m1.gm_over_id < 16.0);
  // Vmargin = 0.787 - 0.125 = 0.662 V
  assert.ok(Math.abs(m1.vmargin_V - 0.662) < 1e-3);
  // ro = 1 / 1.10uS ≈ 909.1 kOhm
  assert.ok(m1.ro_ohm > 900e3 && m1.ro_ohm < 920e3);
  // Intrinsic gain A0 = 20*log10(524.5/1.10) ≈ 53.57 dB
  assert.ok(m1.intrinsic_gain_db > 53.4 && m1.intrinsic_gain_db < 53.7);
  assert.equal(m1.lowMargin, false);
  assert.equal(parseNumericValue('10 MHz'), 1e7);
  assert.equal(parseNumericValue('2.5 Meg'), 2.5e6);
  assert.equal(parseNumericValue('120 mV'), 0.12);
});

test('formatDeviceCallout respects Virtuoso presets, ultraCompact zoom mode, and low-margin warning', () => {
  const dc = extractDcAnnotationData(otaResults);
  const m1 = dc.devices.find(d => d.id === 'M1');

  assert.equal(formatDeviceCallout(m1, applyDcPreset('off')), null);
  assert.equal(formatDeviceCallout(m1, applyDcPreset('nodes')), null);

  const compact = formatDeviceCallout(m1, createDcAnnotationConfig('compact'));
  assert.ok(compact);
  assert.equal(compact.region, 'SAT');
  assert.equal(compact.status, 'ok');
  assert.ok(compact.lines.some(l => l.includes('Id') && l.includes('gm')));
  assert.ok(compact.lines.some(l => l.includes('Vdsat')));
  assert.ok(!compact.lines.some(l => l.includes('ro ')));

  const full = formatDeviceCallout(m1, applyDcPreset('full'));
  assert.ok(full.lines.some(l => l.includes('gm/Id')));
  assert.ok(full.lines.some(l => l.includes('Vgs')));
  assert.ok(full.lines.some(l => l.includes('ro ')));
  assert.ok(full.tooltipRows.length >= 10);

  const micro = formatDeviceCallout(m1, applyDcPreset('full'), { ultraCompact: true });
  assert.equal(micro.lines.length, 1);

  const tight = enrichDeviceOp({ name: 'M9', id_uA: 20, gm_uS: 200, vds: 0.16, vdsat: 0.14, region: 'SAT' });
  assert.equal(tight.lowMargin, true);
  assert.equal(formatDeviceCallout(tight, applyDcPreset('compact')).status, 'warn');

  const cut = enrichDeviceOp({ name: 'M10', id_uA: 0.001, region: 0 });
  assert.equal(cut.region, 'CUT');
  assert.equal(formatDeviceCallout(cut, applyDcPreset('compact')).status, 'err');
});

test('resolveSchematicAnchors projects RNL hits to viewport and pickDeviceCalloutRect avoids collisions', () => {
  const doc = {
    objects: [
      { kind: 'instance', name: 'M1' },
      { kind: 'instance', name: 'M2' },
      { kind: 'net', name: 'vinp' },
      { kind: 'net', name: 'vout' },
    ],
    levels: [{
      hits: [
        { kind: 'box', points: [[-15, -4], [-9, 4]], objects: [0] },
        { kind: 'box', points: [[9, -4], [15, 4]], objects: [1] },
        { kind: 'label', points: [[-22, -1], [-18, 1]], objects: [2] },
        { kind: 'wire', points: [[12, 5], [24, 5]], objects: [3] },
      ],
    }],
  };
  const anchors = resolveSchematicAnchors({
    doc,
    levelIndex: 0,
    viewBox: { x: -30, y: -20, w: 60, h: 40 },
    viewport: { width: 600, height: 400 },
  });
  assert.ok(anchors.instances.has('m1'));
  assert.ok(anchors.instances.has('m2'));
  assert.ok(anchors.nets.has('vinp'));
  assert.ok(anchors.nets.has('vout'));

  const m1Rect = anchors.instances.get('m1').rect;
  const m2Rect = anchors.instances.get('m2').rect;
  // M1 is on left side -> prefers left placement; M2 on right -> prefers right placement
  const slot1 = pickDeviceCalloutRect(m1Rect, { w: 120, h: 44 }, {
    centerX: anchors.centerX,
    viewport: { width: 600, height: 400 },
    placed: [],
    obstacles: anchors.obstacles,
  });
  const slot2 = pickDeviceCalloutRect(m2Rect, { w: 120, h: 44 }, {
    centerX: anchors.centerX,
    viewport: { width: 600, height: 400 },
    placed: [slot1],
    obstacles: anchors.obstacles,
  });
  // M1's left slot collides with the `vinp` label obstacle -> collision avoidance picks 'bottom' cleanly
  assert.equal(slot1.side, 'bottom');
  // M2's right side is open -> picks outward 'right' slot
  assert.equal(slot2.side, 'right');
  assert.ok(slot1.x >= 0 && slot2.x + slot2.w <= 600);
});

test('extractSpiceOwlRunDcData parses Spectre dcOp and dcOpInfo signals from SpiceOwl waveform API', async () => {
  const mockAdapter = {
    async waveformWindow({ signals }) {
      const map = {
        vinp: [0.9],
        vout: [0.902],
        'M1:id': [33e-6],
        'M1:gm': [520e-6],
        'M1:gds': [1.2e-6],
        'M1:vgs': [0.63],
        'M1:vds': [0.78],
        'M1:vdsat': [0.13],
        'M1:region': [2],
      };
      const out = {};
      for (const s of signals) out[s] = map[s];
      return { signals: out };
    },
  };
  const catalogSignals = [
    { id: 'dc_vinp', psf_name: 'vinp', dataset: 'dcOp.dc', analysis: 'dc', quantity: 'voltage', unit: 'V' },
    { id: 'dc_vout', psf_name: 'vout', dataset: 'dcOp.dc', analysis: 'dc', quantity: 'voltage', unit: 'V' },
    { id: 'op_id', psf_name: 'M1:id', dataset: 'dcOpInfo.info', analysis: 'dc_op' },
    { id: 'op_gm', psf_name: 'M1:gm', dataset: 'dcOpInfo.info', analysis: 'dc_op' },
    { id: 'op_gds', psf_name: 'M1:gds', dataset: 'dcOpInfo.info', analysis: 'dc_op' },
    { id: 'op_vgs', psf_name: 'M1:vgs', dataset: 'dcOpInfo.info', analysis: 'dc_op' },
    { id: 'op_vds', psf_name: 'M1:vds', dataset: 'dcOpInfo.info', analysis: 'dc_op' },
    { id: 'op_vdsat', psf_name: 'M1:vdsat', dataset: 'dcOpInfo.info', analysis: 'dc_op' },
    { id: 'op_reg', psf_name: 'M1:region', dataset: 'dcOpInfo.info', analysis: 'dc_op' },
    { id: 'tran_vout', psf_name: 'vout', dataset: 'tran.tran', analysis: 'tran', quantity: 'voltage', unit: 'V' },
  ];
  const dc = await extractSpiceOwlRunDcData(mockAdapter, 'run-spectre-01', catalogSignals);
  assert.ok(dc);
  assert.equal(dc.nodes.length, 2);
  assert.equal(dc.devices.length, 1);
  assert.equal(dc.devices[0].id, 'M1');
  assert.equal(dc.devices[0].region, 'SAT');
  assert.ok(dc.devices[0].gm_over_id > 15 && dc.devices[0].gm_over_id < 16);
});

test('extractSpiceOwlRunDcData unwraps {values:[...]} responses and chunks >16 signals', async () => {
  const batchSizes = [];
  const catalogSignals = [
    { id: 'dc_vout', psf_name: 'vout', dataset: 'dcOp.dc', analysis: 'dc_op', quantity: 'voltage', unit: 'V' },
  ];
  for (let i = 1; i <= 4; i++) {
    for (const [param, unit] of [['ids', 'A'], ['gm', 'S'], ['gds', 'S'], ['vgs', 'V'], ['vds', 'V'], ['vdsat', 'V'], ['region', '']]) {
      catalogSignals.push({ id: `M${i}:${param}`, psf_name: `M${i}:${param}`, dataset: 'dcOpInfo.info', analysis: 'dc_op', unit });
    }
  }
  const mockAdapter = {
    async waveformWindow({ signals, maxPoints }) {
      assert.ok(maxPoints >= 16);
      assert.ok(signals.length <= 16);
      batchSizes.push(signals.length);
      const out = {};
      for (const s of signals) {
        if (s === 'vout') out[s] = { values: [1.176], min: 1.176, max: 1.176 };
        else if (s.endsWith(':ids')) out[s] = { values: [49.5e-6] };
        else if (s.endsWith(':gm')) out[s] = { values: [940e-6] };
        else if (s.endsWith(':gds')) out[s] = { values: [1.9e-6] };
        else if (s.endsWith(':vgs')) out[s] = { values: [0.555] };
        else if (s.endsWith(':vds')) out[s] = { values: [0.832] };
        else if (s.endsWith(':vdsat')) out[s] = { values: [0.105] };
        else if (s.endsWith(':region')) out[s] = { values: [2] };
      }
      return { signals: out };
    },
  };
  const dc = await extractSpiceOwlRunDcData(mockAdapter, 'run-spectre-chunk', catalogSignals);
  assert.ok(dc);
  assert.ok(batchSizes.length >= 2 && batchSizes.every(n => n <= 16));
  assert.equal(dc.nodes.length, 1);
  assert.equal(dc.devices.length, 4);
  assert.equal(dc.devices[0].region, 'SAT');
});
