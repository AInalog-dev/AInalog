// The paired SpiceOwl Connector owns its credential. This bridge accepts only finite local library operations.
const reads = new Set(['find_symbol','inspect_symbol','capability', 'catalog', 'describe', 'read_design','read_source', 'read_file', 'receipt', 'branches','workspace_status','history','impact','diff','commit_preview','restore_preview','delete_preview','preview_unregistered']);
const writes = new Set(['register_model_symbols','sync_pdk_symbols','save_design','apply_changes','commit','restore','register_cell','rename_cell','switch_branch','create_branch',
  'delete_view','delete_cell','delete_library','restore_checkpoint','submit_pr','run_tb_ci','create_library', 'create_cell', 'clone_cell', 'create_view']);
const complete = result => ['complete', 'completed', 'succeeded'].includes(result?.state || result?.status);

export function createLibraryBridge({ prefix = '/api/library' } = {}) {
  let client = null, epoch = 0, available = false;
  const listeners = new Set(), mutations = new Set(), sentKeys = new Map();
  const getState = () => ({ connected: Boolean(client && available), revision: epoch });
  const publish = () => listeners.forEach(fn => {
    try { fn(getState()); } catch {}
  });

  function emitMutation(record, result) {
    for (const fn of mutations) {
      try { fn({ ...record, result }); } catch {}
    }
  }

  async function request(operation, args = {}) {
    if (!client || !available) throw Error('请先连接支持本机电路库管理的 SpiceOwl Connector。');
    const generation = epoch, transport = client;
    if (operation === 'execute') {
      if (
        !args || !writes.has(args.operation) || !args.args || typeof args.args !== 'object'
        || Array.isArray(args.args) || typeof args.idempotency_key !== 'string'
        || args.idempotency_key.length < 8
        || Object.keys(args).some(key => !['operation', 'args', 'idempotency_key'].includes(key))
      ) {
        throw Error('电路库写操作参数无效。');
      }
      if (sentKeys.has(args.idempotency_key)) {
        throw Error('此请求已经发送，请检查原回执；不会重复执行。');
      }
      const record = {
        operation: args.operation,
        args: {
          library_id: args.args.library_id || null,
          cell_id: args.args.cell_id || null,
          ...(args.args.name ? { name: args.args.name } : {}),
          ...(args.args.view_id ? { view_id: args.args.view_id } : {}),
        },
        idempotency_key: args.idempotency_key,
      };
      sentKeys.set(args.idempotency_key, record);
      const result = await transport.request(`${prefix}/execute`, { method: 'POST', body: args, ...(args.operation==='sync_pdk_symbols'?{timeout:110000}:{}) });
      if (generation !== epoch) {
        throw Object.assign(Error('连接已变化，请使用原请求键核对结果。'), { data: { code: 'transport_unknown' } });
      }
      if (complete(result)) {
        record.notified = true;
        emitMutation(record, result);
      }
      return result;
    }
    if (!reads.has(operation)) throw Error('不支持的电路库读操作。');
    const result = await transport.request(`${prefix}/read`, { method: 'POST', body: { operation, args }, ...(['find_symbol','inspect_symbol'].includes(operation)?{timeout:110000}:{}) });
    if (generation !== epoch) throw Error('连接已变化，旧响应已丢弃。');
    if (operation === 'receipt' && complete(result)) {
      const record = sentKeys.get(args.idempotency_key);
      if (record && !record.notified) {
        record.notified = true;
        emitMutation(record, result);
      }
    }
    return result;
  }

  return Object.freeze({
    getState,
    request,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    subscribeMutation(fn) {
      mutations.add(fn);
      return () => mutations.delete(fn);
    },
    bind(transport, { supported = true } = {}) {
      client = transport;
      available = supported;
      epoch++;
      publish();
    },
    unbind() {
      if (!client && !available) return;
      client = null;
      available = false;
      epoch++;
      publish();
    },
  });
}
