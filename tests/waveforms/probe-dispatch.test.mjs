import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchSchematicProbe } from '../../modules/waveforms/probe-dispatch.js';

test('dispatchSchematicProbe routes verified live SpiceOwl voltage probes and rejects dirty edits', async () => {
  const notices = [];
  const calls = [];
  const mount = {
    probeStatus: () => ({ ok: true, entryId: 'run-entry-1' }),
    controller: { openWindow() { calls.push('openWindow'); } },
    probe(sel, opts) { calls.push({ sel, opts }); return true; },
  };
  const ok = await dispatchSchematicProbe({
    object: { kind: 'net', name: 'vout', level: 0 },
    probeKind: 'voltage',
    direct: true,
    doc: { path: '/ota.scs', levels: [{ host: 0, kind: 'file' }] },
    isLiveRun: true,
    waveformMount: mount,
    notify: (m, o) => notices.push({ m, o }),
  });
  assert.equal(ok, true);
  assert.equal(calls[0], 'openWindow');
  assert.equal(calls[1].sel.name, 'vout');
  assert.equal(calls[1].opts.direct, true);
  assert.match(notices[0].m, /V\(vout\)/);

  const blocked = await dispatchSchematicProbe({
    object: { kind: 'net', name: 'vout', level: 0 },
    probeKind: 'voltage',
    isLiveRun: true,
    isDirty: true,
    waveformMount: mount,
    notify: (m, o) => notices.push({ m, o }),
  });
  assert.equal(blocked, false);
  assert.match(notices.at(-1).m, /未保存修改/);
});

test('dispatchSchematicProbe routes 5T-OTA multi-strip voltage and current probes', async () => {
  const notices = [];
  const strips = {
    probeNode: name => name === 'vout' ? { ok: true, label: 'V(vout)', value: '1.21 V', cursorX: '5.0 ns' } : { ok: false, dcValue: '0.90 V' },
    probeDevice: name => name === 'M1' ? { ok: true, device: 'M1', row: { id_uA: '15.0', gm_uS: '198', region: 'SAT' } } : { ok: false },
  };
  assert.equal(await dispatchSchematicProbe({
    object: { kind: 'net', name: 'vout' },
    probeKind: 'voltage',
    doc: { path: '/five-t-ota.scs' },
    referencePath: '/five-t-ota.scs',
    isReference: true,
    multiStripMount: () => strips,
    notify: (m, o) => notices.push({ m, o }),
  }), true);
  assert.match(notices.at(-1).m, /V\(vout\)/);

  assert.equal(await dispatchSchematicProbe({
    object: { kind: 'instance', name: 'M1' },
    probeKind: 'current',
    doc: { path: '/five-t-ota.scs' },
    referencePath: '/five-t-ota.scs',
    isReference: true,
    multiStripMount: () => strips,
    notify: (m, o) => notices.push({ m, o }),
  }), true);
  assert.match(notices.at(-1).m, /M1/);

  assert.equal(await dispatchSchematicProbe({
    object: { kind: 'net', name: 'unmapped_net' },
    probeKind: 'voltage',
    isReference: false,
    isLiveRun: false,
    notify: (m, o) => notices.push({ m, o }),
  }), false);
  assert.match(notices.at(-1).m, /尚未关联仿真波形/);
});
