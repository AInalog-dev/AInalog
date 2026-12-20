import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createPanelPluginRegistry,
  normalizePanelPluginSpec,
  orchestratePanelComposition,
  parseRnlPanelKey,
} from '../../apps/web/studio/dockview/panel-plugins.js';

test('parseRnlPanelKey extracts session key from URL hash fragment', () => {
  assert.equal(parseRnlPanelKey('#k=abc123'), 'abc123');
  assert.equal(parseRnlPanelKey('foo=1&k=xyz_99'), 'xyz_99');
  assert.equal(parseRnlPanelKey(''), '');
});

test('panel plugin registry registers, lists, notifies, and unregisters plugins', () => {
  const registry = createPanelPluginRegistry();
  const events = [];
  const off = registry.subscribe((ev) => events.push(ev.type));

  let unmounted = false;
  const spec = registry.register({
    id: 'rnl-comments',
    title: '原理图批注',
    defaultPosition: 'floating',
    unmount: () => { unmounted = true; },
  });

  assert.equal(spec.id, 'rnl-comments');
  assert.equal(spec.floatDefault, true);
  assert.equal(registry.has('rnl-comments'), true);
  assert.equal(registry.list().length, 1);

  assert.equal(registry.unregister('rnl-comments'), true);
  assert.equal(unmounted, true);
  assert.equal(registry.has('rnl-comments'), false);
  assert.deepEqual(events, ['register', 'unregister']);
  off();

  assert.throws(() => normalizePanelPluginSpec({ id: 'bad id!' }));
});

test('orchestratePanelComposition applies open, close, float, dock, focus, and maximize directives', () => {
  const log = [];
  const host = {
    open(id) { log.push(`open:${id}`); return true; },
    close(id) { log.push(`close:${id}`); return true; },
    floatPanel(id) { log.push(`float:${id}`); return true; },
    dockPanel(id) { log.push(`dock:${id}`); return true; },
    setPanelMaximized(id, v) { log.push(`max:${id}:${v}`); return true; },
    exitMaximized() { log.push('max:off'); },
  };

  const res = orchestratePanelComposition(host, {
    close: ['simulation'],
    open: ['schematic', 'rnl-comments'],
    float: ['rnl-comments'],
    dock: ['waveforms'],
    focus: 'schematic',
    maximize: false,
  });

  assert.equal(res.ok, true);
  assert.deepEqual(log, [
    'close:simulation',
    'open:schematic',
    'open:rnl-comments',
    'float:rnl-comments',
    'dock:waveforms',
    'open:schematic',
    'max:off',
  ]);
});
