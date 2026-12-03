import assert from 'node:assert/strict';
import test from 'node:test';

import { createLibraryBridge } from '../../apps/web/remote/library-bridge.js';

test('library bridge binds SpiceOwl transport, routes read/execute calls, and emits mutations', async () => {
  const bridge = createLibraryBridge();
  assert.equal(bridge.getState().connected, false);
  await assert.rejects(() => bridge.request('catalog', {}), /请先连接/);

  const calls = [];
  const mutations = [];
  const states = [];
  bridge.subscribe(s => states.push(s));
  bridge.subscribeMutation(m => mutations.push(m));

  const transport = {
    async request(path, opts) {
      calls.push({ path, opts });
      if (path === '/api/library/read') {
        return { base_commit: 'a'.repeat(40), libraries: [] };
      }
      if (path === '/api/library/execute') {
        return { state: 'complete', commit: 'b'.repeat(40), library_id: opts.body.args.library_id };
      }
      throw Error('unexpected path: ' + path);
    },
  };

  bridge.bind(transport, { supported: true });
  assert.equal(bridge.getState().connected, true);
  assert.equal(states.at(-1)?.connected, true);

  const cat = await bridge.request('catalog', {});
  assert.equal(cat.base_commit, 'a'.repeat(40));
  assert.equal(calls[0].path, '/api/library/read');
  assert.deepEqual(calls[0].opts.body, { operation: 'catalog', args: {} });

  for (const [idx, op] of ['create_library', 'create_cell', 'clone_cell', 'create_view'].entries()) {
    const key = `key-${op}-${idx}-0001`;
    const res = await bridge.request('execute', {
      operation: op,
      args: { library_id: 'analog', cell_id: 'ota', base_commit: 'a'.repeat(40) },
      idempotency_key: key,
    });
    assert.equal(res.state, 'complete');
  }
  assert.equal(mutations.length, 4);
  assert.deepEqual(mutations.map(m => m.operation), ['create_library', 'create_cell', 'clone_cell', 'create_view']);

  // Duplicate idempotency key is rejected client-side
  await assert.rejects(() => bridge.request('execute', {
    operation: 'create_library',
    args: { library_id: 'analog', base_commit: 'a'.repeat(40) },
    idempotency_key: 'key-create_library-0-0001',
  }), /不会重复执行/);

  // Unsupported write or read is rejected
  await assert.rejects(() => bridge.request('execute', {
    operation: 'delete_everything',
    args: {},
    idempotency_key: 'key-bad-op-0001',
  }), /参数无效/);
  await assert.rejects(() => bridge.request('unknown_read', {}), /不支持/);

  bridge.unbind();
  assert.equal(bridge.getState().connected, false);
});

test('library bridge rejects stale response if transport unbinds mid-flight', async () => {
  const bridge = createLibraryBridge();
  let release;
  const transport = {
    request() {
      return new Promise(resolve => { release = resolve; });
    },
  };
  bridge.bind(transport, { supported: true });
  const pending = bridge.request('execute', {
    operation: 'create_cell',
    args: { library_id: 'analog', cell_id: 'ota', base_commit: 'a'.repeat(40) },
    idempotency_key: 'key-inflight-0001',
  });
  bridge.unbind();
  release({ state: 'complete' });
  await assert.rejects(() => pending, /连接已变化/);
});
