/**
 * Browser adapter connecting modules/simulation/spiceowl-panel.js to CircuitGit's
 * single authenticated gateway (local Studio :8766) or paired local connector (:8767).
 */

export function createSpiceOwlAdapter({ gateway = null, onboarding = null, win = globalThis.window } = {}) {
  const parentOrigin = () => (win?.location?.origin && win.location.origin !== 'null' ? win.location.origin : '');
  const listeners = new Set();

  const isConnected = () => {
    if (gateway) return true;
    return Boolean(onboarding?.getState?.().connected);
  };

  async function call(subpath, { method = 'GET', body, timeout = 30000 } = {}) {
    if (gateway) {
      return gateway.request('/spiceowl/embed/' + subpath, { method, body, timeout });
    }
    if (!onboarding || typeof onboarding.requestSpiceOwl !== 'function') {
      throw Error('请先连接 CircuitGit 本机连接器。');
    }
    return onboarding.requestSpiceOwl(subpath, { method, body, timeout });
  }

  const offOnboarding = onboarding?.subscribe?.(() => {
    for (const fn of listeners) {
      try { fn({ connected: isConnected() }); } catch {}
    }
  });

  return Object.freeze({
    isConnected,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    status({ start = false } = {}) {
      const q = new URLSearchParams();
      if (start) q.set('start', '1');
      if (parentOrigin()) q.set('parent_origin', parentOrigin());
      const qs = q.toString();
      return call('status' + (qs ? '?' + qs : ''), { method: 'GET', timeout: 30000 });
    },
    summary() {
      const q = new URLSearchParams();
      if (parentOrigin()) q.set('parent_origin', parentOrigin());
      const qs = q.toString();
      return call('summary' + (qs ? '?' + qs : ''), { method: 'GET', timeout: 30000 });
    },
    syncCircuit(payload) {
      const body = { ...(payload || {}) };
      if (parentOrigin()) body.parent_origin = parentOrigin();
      return call('sync-circuit', { method: 'POST', body, timeout: 30000 });
    },
    watchToggle(enabled, note) {
      const body = { enabled: Boolean(enabled) };
      if (note) body.note = note;
      if (parentOrigin()) body.parent_origin = parentOrigin();
      return call('watch-toggle', { method: 'POST', body, timeout: 20000 });
    },
    directRead(operation, args = {}) {
      return call('direct-read', { method: 'POST', body: { operation, arguments: args }, timeout: 45000 });
    },
    directControl(operation, args = {}) {
      return call('direct-control', { method: 'POST', body: { operation, arguments: args }, timeout: 90000 });
    },
    waveformCatalog(runId, { allowRemote = false } = {}) {
      const q = new URLSearchParams({ run_id: runId });
      if (allowRemote) q.set('allow_remote', '1');
      return call('waveforms/catalog?' + q.toString(), { method: 'GET', timeout: 30000 });
    },
    waveformWindow({ runId, dataset, signals, xMin, xMax, maxPoints = 2000 }) {
      const q = new URLSearchParams({
        run_id: runId,
        dataset,
        signals: Array.isArray(signals) ? signals.join(',') : String(signals || ''),
        max_points: String(maxPoints),
      });
      if (typeof xMin === 'number' && Number.isFinite(xMin)) q.set('x_min', String(xMin));
      if (typeof xMax === 'number' && Number.isFinite(xMax)) q.set('x_max', String(xMax));
      return call('waveforms/window?' + q.toString(), { method: 'GET', timeout: 30000 });
    },
    destroy() {
      offOnboarding?.();
      listeners.clear();
    },
  });
}
