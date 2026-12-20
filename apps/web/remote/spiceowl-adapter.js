/**
 * Browser adapter connecting modules/simulation/spiceowl-panel.js to:
 * 1. Direct SpiceOwl Connector (127.0.0.1:8765 / fallback ports) — preferred default
 *    for ChipDock Web so users reuse their single SpiceOwl Connector.
 * 2. Local Studio same-origin gateway (:8766) or legacy paired onboarding connector (:8767).
 */

const ACTIVE_RUN_STATUSES = new Set(['prepared', 'staged', 'submitted', 'queued', 'running', 'collecting']);

function sanitizeHost(host) {
  const probe = host?.last_probe && typeof host.last_probe === 'object' ? host.last_probe : {};
  const resWrap = host?.last_resources && typeof host.last_resources === 'object' ? host.last_resources : {};
  const res = resWrap.resources && typeof resWrap.resources === 'object' ? resWrap.resources : resWrap;
  const tools = Array.isArray(host?.tools) ? host.tools : [];
  const simulators = [];
  for (const item of tools) {
    if (item && typeof item === 'object' && (item.name || item.kind)) simulators.push(String(item.name || item.kind));
    else if (typeof item === 'string' && item) simulators.push(item);
  }
  const verified = Boolean(
    probe?.identity?.verified
    || resWrap?.identity?.verified
    || probe?.transport === 'reachable'
    || resWrap?.transport === 'reachable'
    || ['ready', 'verified', 'ok', 'connected'].includes(String(probe.status || host?.status || '').toLowerCase()),
  );
  const cpuPct = typeof res.cpu_busy_percent === 'number'
    ? res.cpu_busy_percent
    : (typeof res.cpu_used_pct === 'number' ? res.cpu_used_pct : null);
  let ramPct = typeof res.mem_used_pct === 'number' ? res.mem_used_pct : null;
  if (ramPct === null && typeof res.memory_total_bytes === 'number' && res.memory_total_bytes > 0 && typeof res.memory_available_bytes === 'number') {
    ramPct = Math.max(0, Math.min(100, (1 - res.memory_available_bytes / res.memory_total_bytes) * 100));
  }
  return {
    host_id: host?.host_id || '',
    label: host?.label || host?.host_id || host?.ssh_target || '',
    ssh_target: host?.ssh_target || '',
    status: verified ? 'ready' : (probe.status || host?.status || 'registered'),
    verified,
    simulators: simulators.slice(0, 8),
    last_probed_at: host?.last_probed_at || resWrap.observed_at || probe.observed_at || null,
    cpu_pct: cpuPct,
    ram_pct: ramPct,
    synthetic: Boolean(host?.synthetic),
  };
}

function summarizeRun(run) {
  const status = String(run?.status || run?.state || 'unknown');
  const aiRep = run?.ai_report && typeof run.ai_report === 'object' ? run.ai_report : null;
  const report = run?.report && typeof run.report === 'object' ? run.report : null;
  return {
    run_id: run?.run_id || '',
    status,
    active: ACTIVE_RUN_STATUSES.has(status),
    simulator: run?.simulator || 'spectre',
    backend: run?.backend || 'ssh_direct',
    host_id: run?.host_id || '',
    project_name: run?.project_name || run?.library_name || '',
    cell_name: run?.cell_name || run?.testbench || run?.title || run?.run_id || '',
    view_name: run?.view_name || '',
    batch_id: run?.batch_id || null,
    created_at: run?.created_at || null,
    updated_at: run?.updated_at || null,
    has_ai_report: Boolean(run?.ai_report_ready || (aiRep && (aiRep.has_html || aiRep.markdown))),
    ai_report_title: aiRep?.title || null,
    has_waveforms: Boolean(run?.has_waveforms || run?.collected_at || status === 'collected' || status === 'completed'),
    summary: report?.summary || run?.summary || null,
  };
}

export function normalizeSpiceOwlWaveformCatalog(runId, idx) {
  const datasets = Array.isArray(idx?.datasets) ? idx.datasets : [];
  const signals = [];
  const primary = datasets[0] || null;
  for (const ds of datasets) {
    const dsName = ds?.dataset || ds?.name || 'tran';
    const lower = String(dsName).toLowerCase();
    const sweep = ds?.sweep && typeof ds.sweep === 'object' ? ds.sweep : null;
    const sweepCount = Number.isFinite(Number(sweep?.count)) ? Number(sweep.count) : null;
    const rawAnalysis = String(ds?.analysis || '').toLowerCase();
    let analysis = rawAnalysis || (
      lower.includes('tran') ? 'tran'
        : lower.includes('noise') ? 'noise'
        : lower.includes('stb') ? 'stb'
        : lower.includes('ac') ? 'ac'
        : /(?:dcop|dc_op|dcopinfo|^op$|\.info$)/.test(lower) ? 'dc_op'
        : lower.includes('dc') ? 'dc'
        : lower.includes('xf') ? 'xf'
        : lower.includes('sp') ? 'sp'
        : lower.includes('pss') ? 'pss'
        : 'tran'
    );
    if (analysis === 'dc' && sweepCount !== null && sweepCount <= 1) {
      analysis = 'dc_op';
    }
    const rawMin = typeof sweep?.min === 'number' ? sweep.min : (typeof ds?.x_min === 'number' ? ds.x_min : null);
    const rawMax = typeof sweep?.max === 'number' ? sweep.max : (typeof ds?.x_max === 'number' ? ds.x_max : null);
    const domain = (Number.isFinite(rawMin) && Number.isFinite(rawMax) && rawMax > rawMin) ? [rawMin, rawMax] : null;
    const sweepName = String(sweep?.name || ((analysis === 'ac' || analysis === 'stb' || analysis === 'xf') ? 'freq' : analysis === 'dc_op' ? 'dcOp' : 'time'));
    const sweepUnit = String(sweep?.unit ?? ((analysis === 'ac' || analysis === 'stb' || analysis === 'xf') ? 'Hz' : analysis === 'dc_op' ? '' : 's'));
    for (const sig of Array.isArray(ds?.signals) ? ds.signals : []) {
      let name = '';
      let unit = 'V';
      let quantity = 'voltage';
      let valueKind = 'real';
      if (sig && typeof sig === 'object') {
        name = String(sig.name || '');
        valueKind = String(sig.kind || 'real').toLowerCase();
        const isDeviceParam = name.includes(':') && !/^I\(/i.test(name);
        const looksCurrent = /^I\(/i.test(name) || /:(?:i|ids?|d|s|g|b|p|n|1|2)$/i.test(name);
        if (sig.unit !== undefined && sig.unit !== null && String(sig.unit) !== '') {
          unit = String(sig.unit);
        } else if (isDeviceParam) {
          unit = looksCurrent ? 'A' : '';
        } else {
          unit = looksCurrent ? 'A' : 'V';
        }
        quantity = unit.toUpperCase() === 'A' ? 'current' : (isDeviceParam ? 'parameter' : 'voltage');
      } else {
        name = String(sig || '');
        const isDeviceParam = name.includes(':') && !/^I\(/i.test(name);
        const looksCurrent = /^I\(/i.test(name) || /:(?:i|ids?|d|s|g|b|p|n|1|2)$/i.test(name);
        unit = isDeviceParam ? (looksCurrent ? 'A' : '') : (looksCurrent ? 'A' : 'V');
        quantity = unit === 'A' ? 'current' : (isDeviceParam ? 'parameter' : 'voltage');
      }
      if (!name) continue;
      const isComplexAc = (analysis === 'ac' || analysis === 'stb' || analysis === 'xf') && valueKind === 'complex';
      const displayUnit = isComplexAc ? 'dB' : unit;
      const label = name.includes(':') || name.startsWith('V(') || name.startsWith('I(') || name.toLowerCase() === 'loopgain'
        ? name
        : `${quantity === 'current' ? 'I' : 'V'}(${name})`;
      signals.push({
        id: `${dsName}::${name}`,
        dataset: dsName,
        psf_name: name,
        label: isComplexAc ? `|${label}|` : label,
        unit: displayUnit,
        raw_unit: unit,
        kind: valueKind,
        quantity,
        analysis,
        sweep_name: sweepName,
        sweep_unit: sweepUnit,
        status: 'available',
        domain,
      });
    }
  }
  return {
    schema: 'circuitgit.spiceowl-waveform-catalog.v1',
    run_id: runId,
    primary_dataset: primary?.dataset || primary?.name || null,
    datasets,
    signals,
  };
}

export function createSpiceOwlAdapter({
  gateway = null,
  onboarding = null,
  spiceowlConnector = null,
  win = globalThis.window,
} = {}) {
  const parentOrigin = () => (win?.location?.origin && win.location.origin !== 'null' ? win.location.origin : '');
  const listeners = new Set();

  const directClient = () => spiceowlConnector?.getClient?.() || null;

  const isConnected = () => {
    if (directClient()) return true;
    if (gateway) return true;
    return Boolean(onboarding?.getState?.().connected);
  };

  function directEmbedUrl(baseUrl, page = 'direct') {
    const u = new URL(baseUrl);
    u.searchParams.set('embed', '1');
    u.searchParams.set('source', 'circuitgit');
    if (parentOrigin()) u.searchParams.set('parent_origin', parentOrigin());
    u.hash = '#' + page;
    return u.href;
  }

  async function callLegacy(subpath, { method = 'GET', body, timeout = 30000 } = {}) {
    if (gateway) {
      return gateway.request('/spiceowl/embed/' + subpath, { method, body, timeout });
    }
    if (!onboarding || typeof onboarding.requestSpiceOwl !== 'function') {
      throw Error('请先连接本机 SpiceOwl Connector。');
    }
    return onboarding.requestSpiceOwl(subpath, { method, body, timeout });
  }

  const notifyListeners = () => {
    const state = { connected: isConnected(), direct: Boolean(directClient()) };
    for (const fn of listeners) {
      try { fn(state); } catch {}
    }
  };
  const offOnboarding = onboarding?.subscribe?.(notifyListeners);
  const offConnector = spiceowlConnector?.subscribe?.(notifyListeners);

  return Object.freeze({
    isConnected,
    isDirectConnector: () => Boolean(directClient()),
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async status({ start = false } = {}) {
      const client = directClient();
      if (client) {
        return {
          schema: 'circuitgit.spiceowl-embed-status.v1',
          available: true,
          running: true,
          version: client.version || '',
          origin: client.baseUrl,
          standalone_url: client.baseUrl,
          url: directEmbedUrl(client.baseUrl, 'direct'),
          direct_connector: true,
        };
      }
      const q = new URLSearchParams();
      if (start) q.set('start', '1');
      if (parentOrigin()) q.set('parent_origin', parentOrigin());
      const qs = q.toString();
      return callLegacy('status' + (qs ? '?' + qs : ''), { method: 'GET', timeout: 30000 });
    },
    async summary() {
      const client = directClient();
      if (client) {
        const [hostsRes, runsRes, wizRes, watchEvRes, watchScriptRes, entryRes] = await Promise.all([
          client.request('/api/hosts', { timeout: 15000 }).catch(() => null),
          client.request('/api/direct/runs', { timeout: 15000 }).catch(() => null),
          client.request('/api/wizard/status', { timeout: 15000 }).catch(() => null),
          client.request('/api/direct/watch-events', { timeout: 15000 }).catch(() => null),
          client.request('/api/direct/watch-script', { timeout: 15000 }).catch(() => null),
          client.request('/api/library/circuitgit-entry', { timeout: 15000 }).catch(() => null),
        ]);
        const rawHosts = Array.isArray(hostsRes?.hosts) ? hostsRes.hosts : Array.isArray(hostsRes) ? hostsRes : [];
        const hosts = rawHosts.map(sanitizeHost);
        const rawRuns = Array.isArray(runsRes?.runs) ? runsRes.runs : Array.isArray(runsRes) ? runsRes : [];
        const runs = rawRuns.map(summarizeRun);
        const aliases = Array.isArray(wizRes?.ssh_aliases) ? wizRes.ssh_aliases : [];
        const watchEvents = Array.isArray(watchEvRes?.events) ? watchEvRes.events : [];
        const watchScript = watchScriptRes?.script && typeof watchScriptRes.script === 'object'
          ? watchScriptRes.script
          : (watchScriptRes && typeof watchScriptRes === 'object' ? watchScriptRes : {});
        const watchCfg = watchScript.config && typeof watchScript.config === 'object' ? watchScript.config : {};
        const watchEnabled = watchCfg.enabled !== undefined
          ? Boolean(watchCfg.enabled)
          : Boolean(watchEvRes?.policy?.enabled);
        const unreadEvents = watchEvents.filter(ev => ev && ['pending', 'unread', 'open', 'new'].includes(String(ev.state || '').toLowerCase())).length;
        const entry = entryRes?.active && entryRes.entry ? entryRes.entry : null;
        return {
          schema: 'circuitgit.spiceowl-embed-summary.v1',
          available: true,
          running: true,
          direct_connector: true,
          version: client.version || '',
          origin: client.baseUrl,
          standalone_url: client.baseUrl,
          url: directEmbedUrl(client.baseUrl, 'direct'),
          hosts,
          hosts_count: hosts.length,
          ssh_aliases: aliases,
          ssh_alias_count: aliases.length,
          runs: runs.slice(0, 12),
          total_runs_count: runs.length,
          active_runs_count: runs.filter(r => r.active).length,
          watch: {
            enabled: watchEnabled,
            unread_events: unreadEvents,
            total_events: watchEvents.length,
            script_sha256: watchScript.sha256 || null,
            rules_count: Array.isArray(watchScript.rules) ? watchScript.rules.length : 0,
            config: watchCfg,
            recent_events: watchEvents.slice(0, 5).map(ev => ({
              event_id: ev?.event_id,
              run_id: ev?.run_id,
              state: ev?.state,
              kind: ev?.kind || ev?.anomaly_kind,
              summary: ev?.summary || ev?.message,
              created_at: ev?.created_at,
            })),
          },
          circuitgit_entry: entry ? {
            label: entry.cell_name || entry.project_name || entry.file_name || '',
            project_name: entry.project_name || '',
            library_name: entry.library_name || '',
            cell_name: entry.cell_name || '',
            file_name: entry.file_name || '',
          } : null,
        };
      }
      const q = new URLSearchParams();
      if (parentOrigin()) q.set('parent_origin', parentOrigin());
      const qs = q.toString();
      return callLegacy('summary' + (qs ? '?' + qs : ''), { method: 'GET', timeout: 30000 });
    },
    async syncCircuit(payload) {
      const client = directClient();
      if (client) {
        const body = {
          schema: 'spiceowl.circuitgit-entry.v1',
          source: 'circuitgit',
          ...(payload || {}),
        };
        delete body.parent_origin;
        if(body.workspace_ref){delete body.netlist_text;delete body.support_files;}
        if (!body.netlist_text && typeof body.text === 'string') {
          body.netlist_text = body.text;
          delete body.text;
        }
        const res = await client.request('/api/library/circuitgit-entry', { method: 'POST', body, timeout: 30000 });
        const entry = res?.entry || body;
        return {
          schema: 'circuitgit.spiceowl-sync-circuit.v1',
          active: true,
          entry: {
            label: entry.cell_name || entry.project_name || entry.file_name || '',
            project_name: entry.project_name || '',
            library_name: entry.library_name || '',
            cell_name: entry.cell_name || '',
            file_name: entry.file_name || '',
          },
          url: directEmbedUrl(client.baseUrl, 'direct'),
        };
      }
      const body = { ...(payload || {}) };
      if (parentOrigin()) body.parent_origin = parentOrigin();
      return callLegacy('sync-circuit', { method: 'POST', body, timeout: 30000 });
    },
    async reportSchematicStatus(payload) {
      const client = directClient();
      if (!client || !payload || typeof payload !== 'object') return null;
      const body = {
        schema: 'chipdock.schematic-status.v1',
        ...payload,
      };
      try {
        return await client.request('/api/chipdock/schematic-status', { method: 'POST', body, timeout: 8000 });
      } catch (err) {
        if ('panels' in body && /unsupported fields|invalid_tool_data|400/i.test(String(err?.message || ''))) {
          const fallback = { ...body };
          delete fallback.panels;
          return client.request('/api/chipdock/schematic-status', { method: 'POST', body: fallback, timeout: 8000 });
        }
        throw err;
      }
    },
    async reportPluginCatalog(payload) {
      const client = directClient();
      if (!client || !payload || typeof payload !== 'object') return null;
      return client.request('/api/chipdock/plugin-catalog', {
        method: 'POST',
        body: {schema: 'chipdock.plugin-catalog.v1', ...payload},
        timeout: 8000,
      });
    },
    async reportPluginResult(payload) {
      const client = directClient();
      if (!client || !payload || typeof payload !== 'object') return null;
      return client.request('/api/chipdock/plugin-result', {
        method: 'POST',
        body: {schema: 'chipdock.plugin-result.v1', ...payload},
        timeout: 8000,
      });
    },
    async watchToggle(enabled, note) {
      const client = directClient();
      if (client) {
        const body = { enabled: Boolean(enabled) };
        if (note) body.note = note;
        const res = await client.request('/api/direct/watch-script/config', { method: 'POST', body, timeout: 20000 });
        return {
          schema: 'circuitgit.spiceowl-watch-toggle.v1',
          enabled: Boolean(res?.script?.config?.enabled ?? res?.policy?.enabled ?? enabled),
          policy: res?.policy || null,
          script_sha256: res?.script?.sha256 || null,
        };
      }
      const body = { enabled: Boolean(enabled) };
      if (note) body.note = note;
      if (parentOrigin()) body.parent_origin = parentOrigin();
      return callLegacy('watch-toggle', { method: 'POST', body, timeout: 20000 });
    },
    async quickConnectHost(alias) {
      const client = directClient();
      if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
      return client.request('/api/wizard/quick-connect', { method: 'POST', body: { alias }, timeout: 45000 });
    },
    async disconnectHost(alias) {
      const client = directClient();
      if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
      return client.request('/api/wizard/disconnect', { method: 'POST', body: { alias }, timeout: 20000 });
    },
    sshSetupUrl(alias = '') {
      const client = directClient();
      if (!client) return '';
      const q = new URLSearchParams();
      if (parentOrigin()) q.set('origin', parentOrigin());
      if (alias) q.set('alias', alias);
      if (client.token) q.set('token', client.token);
      return `${client.baseUrl.replace(/\/$/, '')}/ssh/setup?${q.toString()}`;
    },
    async probeHost(hostId) {
      const client = directClient();
      if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
      return client.request(`/api/hosts/${encodeURIComponent(hostId)}/probe`, { method: 'POST', body: {}, timeout: 35000 });
    },
    async scanResources(hostIds = null) {
      const client = directClient();
      if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
      const body = Array.isArray(hostIds) && hostIds.length ? { host_ids: hostIds } : {};
      return client.request('/api/hosts/scan', { method: 'POST', body, timeout: 45000 });
    },
    async submitRun(payload) {
      const client = directClient();
      if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
      return client.request('/api/direct/submit', { method: 'POST', body: payload || {}, timeout: 90000 });
    },
    async runAction(runId, op) {
      const client = directClient();
      if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
      return client.request(`/api/direct/runs/${encodeURIComponent(runId)}/${encodeURIComponent(op)}`, {
        method: 'POST',
        body: {},
        timeout: 60000,
      });
    },
    async inspectRun(runId) {
      const client = directClient();
      if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
      return client.request(`/api/direct/runs/${encodeURIComponent(runId)}`, { method: 'GET', timeout: 20000 });
    },
    async runInputs(runId) {
      const client = directClient();
      if (client) {
        return client.request(`/api/direct/runs/${encodeURIComponent(runId)}/inputs`, { method: 'GET', timeout: 20000 });
      }
      return callLegacy('direct-read', { method: 'POST', body: { operation: 'inputs', arguments: { run_id: runId } }, timeout: 20000 });
    },
    async generateFastReport(runId) {
      const client = directClient();
      if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
      return client.request(`/api/direct/runs/${encodeURIComponent(runId)}/ai-report/instant`, {
        method: 'POST',
        body: {},
        timeout: 45000,
      });
    },
    aiReportUrl(runId) {
      const client = directClient();
      if (!client || !runId) return '';
      const q = new URLSearchParams();
      if (client.token) q.set('token', client.token);
      const qs = q.toString();
      return `${client.baseUrl.replace(/\/$/, '')}/api/direct/runs/${encodeURIComponent(runId)}/ai-report.html${qs ? '?' + qs : ''}`;
    },
    directRead(operation, args = {}) {
      return callLegacy('direct-read', { method: 'POST', body: { operation, arguments: args }, timeout: 45000 });
    },
    directControl(operation, args = {}) {
      return callLegacy('direct-control', { method: 'POST', body: { operation, arguments: args }, timeout: 90000 });
    },
    async waveformStage() {
      const client = directClient();
      if (!client) return null;
      try {
        return await client.request('/api/chipdock/waveform-stage', { method: 'GET', timeout: 15000 });
      } catch {
        return null;
      }
    },
    async vcsState({ lib_key = 'workspace', cell_key = 'top', lib_label = '', cell_label = '' } = {}) {
      const client = directClient();
      if (!client) return null;
      const q = new URLSearchParams({ lib_key, cell_key });
      if (lib_label) q.set('lib_label', lib_label);
      if (cell_label) q.set('cell_label', cell_label);
      return client.request('/api/chipdock/vcs/state?' + q.toString(), { method: 'GET', timeout: 15000 });
    },
    async vcsSnapshot(body) {
      const client = directClient();
      if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
      return client.request('/api/chipdock/vcs/snapshot', { method: 'POST', body: body || {}, timeout: 25000 });
    },
    async vcsSubmitPr(body) {
      const client = directClient();
      if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
      return client.request('/api/chipdock/vcs/pr', { method: 'POST', body: body || {}, timeout: 25000 });
    },
    async vcsUpdatePrStatus(body) {
      const client = directClient();
      if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
      return client.request('/api/chipdock/vcs/pr/status', { method: 'POST', body: body || {}, timeout: 15000 });
    },
    async vcsRollback(body) {
      const client = directClient();
      if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
      return client.request('/api/chipdock/vcs/rollback', { method: 'POST', body: body || {}, timeout: 25000 });
    },
    async vcsSaveCi(body) {
      const client = directClient();
      if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
      return client.request('/api/chipdock/vcs/ci/save', { method: 'POST', body: body || {}, timeout: 25000 });
    },
    async vcsRunCi(body) {
      const client = directClient();
      if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
      return client.request('/api/chipdock/vcs/ci/run', { method: 'POST', body: body || {}, timeout: 45000 });
    },
    async waveformCatalog(runId, { allowRemote = false } = {}) {
      const client = directClient();
      if (client) {
        const idx = await client.request(
          `/api/direct/runs/${encodeURIComponent(runId)}/waveforms?allow_remote=${allowRemote ? '1' : '0'}`,
          { method: 'GET', timeout: 30000 },
        );
        return normalizeSpiceOwlWaveformCatalog(runId, idx);
      }
      const q = new URLSearchParams({ run_id: runId });
      if (allowRemote) q.set('allow_remote', '1');
      return callLegacy('waveforms/catalog?' + q.toString(), { method: 'GET', timeout: 30000 });
    },
    async waveformWindow({ runId, dataset, signals, xMin, xMax, maxPoints = 2000 }) {
      const client = directClient();
      if (client) {
        const sigList = Array.isArray(signals) ? signals : String(signals || '').split(',').filter(Boolean);
        const body = {
          dataset,
          signals: sigList,
          max_points: Math.max(16, Math.min(Number(maxPoints) || 2000, 10000)),
          mode: 'auto',
        };
        if (typeof xMin === 'number' && Number.isFinite(xMin)) body.x_min = xMin;
        if (typeof xMax === 'number' && Number.isFinite(xMax)) body.x_max = xMax;
        return client.request(
          `/api/direct/runs/${encodeURIComponent(runId)}/waveforms/query`,
          { method: 'POST', body, timeout: 30000 },
        );
      }
      const q = new URLSearchParams({
        run_id: runId,
        dataset,
        signals: Array.isArray(signals) ? signals.join(',') : String(signals || ''),
        max_points: String(maxPoints),
      });
      if (typeof xMin === 'number' && Number.isFinite(xMin)) q.set('x_min', String(xMin));
      if (typeof xMax === 'number' && Number.isFinite(xMax)) q.set('x_max', String(xMax));
      return callLegacy('waveforms/window?' + q.toString(), { method: 'GET', timeout: 30000 });
    },
    destroy() {
      offOnboarding?.();
      offConnector?.();
      listeners.clear();
    },
  });
}
