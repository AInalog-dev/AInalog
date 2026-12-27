import assert from 'node:assert/strict';
import test from 'node:test';

import { createLibraryBridge } from '../../apps/web/remote/library-bridge.js';
import { mergeLiveAndPublishedLibraries } from '../../apps/web/library/model.js';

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

  for (const [idx, op] of ['create_library', 'create_cell', 'clone_cell', 'create_view', 'delete_view', 'delete_cell', 'delete_library'].entries()) {
    const key = `key-${op}-${idx}-0001`;
    const res = await bridge.request('execute', {
      operation: op,
      args: { library_id: 'analog', name: 'Analog Lib', cell_id: 'ota', view_id: 'veriloga', base_commit: 'a'.repeat(40) },
      idempotency_key: key,
    });
    assert.equal(res.state, 'complete');
  }
  assert.equal(mutations.length, 7);
  assert.deepEqual(mutations.map(m => m.operation), ['create_library', 'create_cell', 'clone_cell', 'create_view', 'delete_view', 'delete_cell', 'delete_library']);
  assert.equal(mutations[0].args.name, 'Analog Lib');
  assert.equal(mutations[3].args.view_id, 'veriloga');

  const prevRes = await bridge.request('delete_preview', { scope: 'cell', library_id: 'analog', cell_id: 'ota' });
  assert.equal(prevRes.base_commit, 'a'.repeat(40));
  assert.equal(calls.at(-1).path, '/api/library/read');
  assert.deepEqual(calls.at(-1).opts.body, { operation: 'delete_preview', args: { scope: 'cell', library_id: 'analog', cell_id: 'ota' } });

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

test('mergeLiveAndPublishedLibraries preserves built-in published libraries when local workspace is empty or partial', () => {
  const published = [
    { id: 'basics', name: '基础电路', cells: [{ id: 'rc-smoke' }] },
    { id: 'pipetisar-real', name: '1G 12-bit ADC', cells: [{ id: 'TB_PIPE_RS9_N06' }] },
  ];

  // Empty local SpiceOwl workspace keeps all built-in libraries marked read-only ('published')
  const mergedEmpty = mergeLiveAndPublishedLibraries([], published);
  assert.deepEqual(mergedEmpty.map(l => [l.id, l.origin]), [
    ['basics', 'published'],
    ['pipetisar-real', 'published'],
  ]);

  // Local workspace libraries come first ('working') and override same-id published entries
  const mergedPartial = mergeLiveAndPublishedLibraries(
    [
      { id: 'my_analog', name: 'My Analog', cells: [] },
      { id: 'basics', name: 'Basics Local', cells: [{ id: 'ota' }] },
    ],
    published,
  );
  assert.deepEqual(mergedPartial.map(l => [l.id, l.origin, l.name]), [
    ['my_analog', 'working', 'My Analog'],
    ['basics', 'working', 'Basics Local'],
    ['pipetisar-real', 'published', '1G 12-bit ADC'],
  ]);
});

test('paired workspace protocol uses canonical routes for every operation', async()=>{
  const {readFileSync}=await import('node:fs');
  const {createHash}=await import('node:crypto');
  const read=p=>readFileSync(new URL('../../'+p,import.meta.url));
  const {library_workspace_contract:lock}=JSON.parse(read('contracts/spiceowl-integration.lock.json'));
  const bytes=read(lock.path).toString().replaceAll('\r\n','\n');
  assert.equal(createHash('sha256').update(bytes).digest('hex'),lock.sha256);
  const contract=JSON.parse(bytes);
  const bridge=createLibraryBridge();
  bridge.bind({request:async(endpoint,{body})=>({endpoint,operation:body.operation})});
  for(const mode of ['read','execute'])for(const op of contract[mode].operations){
    const result=await (mode==='read'?bridge.request(op,{}):
      bridge.request('execute',{operation:op,args:{},idempotency_key:'test-key-'+op}));
    assert.deepEqual(result,{endpoint:contract[mode].endpoint,operation:op});
  }
});

test('OA discovery and single-file sync use the managed library transport', async () => {
  const bridge = createLibraryBridge();
  const calls = [];
  bridge.bind({async request(path, opts) {
    calls.push([path, opts.body.operation]);
    return {state: 'complete'};
  }}, {supported: true});
  const args = {host_id: 'eda', cds_lib: '/project/cds.lib', library: 'Devices'};
  await bridge.request('find_symbol', {...args, query: 'buf'});
  await bridge.request('inspect_symbol', {...args, cell: 'Buffer'});
  await assert.rejects(bridge.request('execute', {
    operation: 'register_model_symbols', args, idempotency_key: 'old-register-key',
  }), /写操作参数无效/);
  await bridge.request('execute', {operation: 'sync_pdk_symbols', args, idempotency_key: 'sync_pdk_symbols'});
  assert.deepEqual(calls, [
    ['/api/library/read', 'find_symbol'],
    ['/api/library/read', 'inspect_symbol'],
    ['/api/library/execute', 'sync_pdk_symbols'],
  ]);
});
