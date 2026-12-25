/**
 * Open a SpiceOwl direct simulation run inside CircuitGit's native Waveform viewer.
 * Also extracts DC / dcOp / dcOpInfo operating point data when present in the run
 * and wires it to Virtuoso-style schematic back-annotation controlled from the waveform bar.
 */

import { enrichDeviceOp, fmtVoltageCompact } from '../../../modules/waveforms/dc-annotation.js';
import {
  buildOnboardingProbeManifest,
  normalizeOnboardingProbeContext,
  verifyOnboardingSchematicMatch,
} from '../../../modules/waveforms/onboarding-probe.js';
import { sha256 } from '../core.js';
import { importWithRetry } from '../studio/import-retry.js';

const activeByHost = new WeakMap();
const DC_DATASET_RE = /(?:^|[./_-])(?:dcop|dc_op|dcopinfo|op|dc)(?:$|[./_-])/i;
const DC_OP_PARAM_RE = /^([^:]+):(ids?|gm|gds|vgs|vds|vth|vtho|vdsat|region|cgs|cgd)$/i;

function extractSeriesPayload(res, psfName) {
  const seriesMap = res?.signals || res?.y || {};
  const entry = seriesMap[psfName];
  let xs = [];
  let rawYs = [];
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    if (Array.isArray(entry.x)) xs = entry.x;
    if (Array.isArray(entry.values)) rawYs = entry.values;
    else if (Array.isArray(entry.y)) rawYs = entry.y;
  } else if (Array.isArray(entry)) {
    rawYs = entry;
  } else if (Array.isArray(res?.series?.[0]?.y)) {
    rawYs = res.series[0].y;
  }
  if (!xs.length) {
    if (Array.isArray(res?.x)) xs = res.x;
    else if (Array.isArray(res?.series?.[0]?.x)) xs = res.series[0].x;
  }
  return { xs, rawYs };
}

function toNumericSample(raw, { toDb = false } = {}) {
  if (raw === null || raw === undefined) return NaN;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return NaN;
    return toDb ? 20 * Math.log10(Math.max(Math.abs(raw), 1e-18)) : raw;
  }
  if (typeof raw === 'object') {
    const mag = Number.isFinite(Number(raw.mag))
      ? Number(raw.mag)
      : (Number.isFinite(Number(raw.real)) && Number.isFinite(Number(raw.imag))
        ? Math.hypot(Number(raw.real), Number(raw.imag))
        : NaN);
    if (!Number.isFinite(mag)) return NaN;
    return toDb ? 20 * Math.log10(Math.max(mag, 1e-18)) : mag;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return NaN;
  return toDb ? 20 * Math.log10(Math.max(Math.abs(n), 1e-18)) : n;
}

// Resolve only direct members of this occurrence. Never match a hierarchical suffix.
export function dcOccurrenceMatcher(bindings, occurrence) {
  if (!occurrence) return null;
  const { steps, cell } = occurrence;
  let unit = bindings?.['input.scs'];
  for (const step of steps) {
    if (!step || /[./\\]/.test(step) || !Object.hasOwn(unit?.children || {}, step)) return null;
    unit = bindings[unit.children[step]];
  }
  if (steps.length && (!unit || unit.cell !== cell)) return null;
  const nets = new Set(unit?.nets), devices = new Set(unit?.instances);
  return (qualified, device) => {
    const parts = qualified.split(/[./]/);
    const local = parts.pop();
    if (!local || qualified.includes('\\') || parts.length !== steps.length ||
        parts.some((name, i) => name !== steps[i])) return null;
    if (unit && !(device ? devices : nets).has(local)) return null;
    return local;
  };
}

export async function extractSpiceOwlRunDcData(adapter, runId, signals, match = name => name, current = () => true) {
  if (!adapter || !runId || !Array.isArray(signals) || !signals.length) return null;
  const dcSignals = signals.filter(s => {
    const analysis = String(s?.analysis || '').toLowerCase();
    const ds = String(s?.dataset || '');
    return analysis === 'dc' || analysis === 'dc_op' || analysis === 'dcop' || analysis === 'op' || DC_DATASET_RE.test(ds);
  });
  if (!dcSignals.length) return null;

  // Group by dataset, keeping voltage nodes + recognized MOSFET operating-point params first
  // and chunking requests to <=16 signals (SpiceOwl MAX_SIGNALS_PER_QUERY = 16).
  const byDataset = new Map();
  for (const sig of dcSignals) {
    const cleanName = String(sig.psf_name || sig.label || sig.id || '').trim();
    const isOpParam = DC_OP_PARAM_RE.test(cleanName);
    const isNodeVoltage = !cleanName.includes(':') && !/^i\(/i.test(cleanName);
    if (!isOpParam && !isNodeVoltage) continue;
    const qualified = isOpParam ? cleanName.match(DC_OP_PARAM_RE)[1] : cleanName.replace(/^v\((.+)\)$/i, '$1').trim();
    const localName = match(qualified, isOpParam);
    if (!localName) continue;
    const ds = String(sig.dataset || '');
    if (!byDataset.has(ds)) byDataset.set(ds, []);
    const arr = byDataset.get(ds);
    arr.push({ ...sig, localName, qualified });
  }

  const nodes = [];
  const seenNets = new Set();
  const devMap = new Map();

  for (const [dataset, group] of byDataset.entries()) {
    for (let offset = 0; offset < group.length; offset += 16) {
      if (!current()) return null;
      const chunk = group.slice(offset, offset + 16);
      try {
        const res = await adapter.waveformWindow({
          runId,
          dataset,
          signals: chunk.map(s => s.psf_name),
          maxPoints: 16,
        });
        for (const sig of chunk) {
          const { rawYs } = extractSeriesPayload(res, sig.psf_name);
          const rawVal = rawYs.length
            ? toNumericSample(rawYs[0])
            : toNumericSample(res?.signals?.[sig.psf_name]);
          if (!Number.isFinite(rawVal)) continue;

          const cleanName = String(sig.psf_name || sig.label || sig.id || '').trim();
          const opMatch = cleanName.match(DC_OP_PARAM_RE);
          if (opMatch) {
            const instId = sig.localName;
            const param = opMatch[2].toLowerCase();
            if (!devMap.has(instId)) devMap.set(instId, { id: instId, name: instId, qualified: sig.qualified });
            const rec = devMap.get(instId);
            if (param === 'id' || param === 'ids') rec.id_A = rawVal;
            else if (param === 'gm') rec.gm_S = rawVal;
            else if (param === 'gds') rec.gds_S = rawVal;
            else if (param === 'vgs') rec.vgs_V = rawVal;
            else if (param === 'vds') rec.vds_V = rawVal;
            else if (param === 'vth' || param === 'vtho') rec.vth_V = rawVal;
            else if (param === 'vdsat') rec.vdsat_V = rawVal;
            else if (param === 'region') rec.region = rawVal;
            else if (param === 'cgs') rec.cgs_F = rawVal;
            else if (param === 'cgd') rec.cgd_F = rawVal;
            continue;
          }

          const isVoltage = String(sig.quantity || '').toLowerCase() === 'voltage'
            || String(sig.unit || '').toUpperCase() === 'V'
            || (!cleanName.includes(':') && !/^i\(/i.test(cleanName));
          if (isVoltage) {
            const netName = sig.localName;
            if (netName && !seenNets.has(netName)) {
              seenNets.add(netName);
              nodes.push({
                name: netName, qualified: sig.qualified,
                voltage: rawVal,
                formatted: fmtVoltageCompact(rawVal),
              });
            }
          }
        }
      } catch {
        // Ignore optional DC extraction errors without breaking waveform viewing
      }
    }
  }

  const devices = [...devMap.values()].map(enrichDeviceOp).filter(Boolean);
  if (!nodes.length && !devices.length) return null;
  return {
    label: `SpiceOwl DC · ${runId}`,
    nodes,
    devices,
  };
}

export function watchRunDc(host, adapter, runId, scope, signals, bindings, setData) {
  let stopped = false;
  let lastKey, generation = 0;
  const verified = () => !stopped && host.context?.getContext &&
    verifyOnboardingSchematicMatch(scope, host.context.getContext()).ok;
  const refreshDc = () => {
    if (stopped) return;
    const occurrence = verified() ? (host.getDcOccurrence ? host.getDcOccurrence() : {steps: []}) : null;
    const key = JSON.stringify(occurrence);
    if (key === lastKey) return;
    lastKey = key;
    const request = ++generation;
    setData(null);
    const match = dcOccurrenceMatcher(bindings, occurrence);
    if (!match) return;
    const current = () => request === generation && verified();
    void extractSpiceOwlRunDcData(adapter, runId, signals, match, current).then(data => {
      if (data && current()) setData(data);
    }).catch(() => { if (current()) lastKey = undefined; });
  };
  globalThis.window?.addEventListener('viewer-level', refreshDc);
  refreshDc();
  const unsubscribe = host.context?.subscribe?.(refreshDc);
  return () => {
    stopped = true;
    unsubscribe?.();
    globalThis.window?.removeEventListener('viewer-level', refreshDc);
  };
}

function sampleLinear(points, x) {
  if (!Array.isArray(points) || !points.length || !Number.isFinite(x)) return null;
  if (x <= points[0][0]) return points[0][1];
  const last = points[points.length - 1];
  if (x >= last[0]) return last[1];
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] <= x) lo = mid;
    else hi = mid;
  }
  const [x0, y0] = points[lo];
  const [x1, y1] = points[hi];
  if (x1 === x0) return y0;
  return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
}

export async function openSpiceOwlRunWaveforms(host, adapter, runId, runMeta = null) {
  if (!adapter?.isConnected?.()) throw Error('请先连接本机连接器后再查看 SpiceOwl 波形。');
  if (!runId) throw Error('缺少 SpiceOwl 运行编号。');
  if (!host.slots?.waveforms) throw Error('当前窗口没有可用的波形面板槽位。');

  const [catalog, runInputs] = await Promise.all([
    adapter.waveformCatalog(runId, { allowRemote: false }),
    typeof adapter.runInputs === 'function' ? adapter.runInputs(runId).catch(() => null) : Promise.resolve(null),
  ]);
  const signals = Array.isArray(catalog?.signals) ? catalog.signals : [];
  if (!signals.length) {
    throw Error('该运行尚未收集本地波形数据，请先在 SpiceOwl 仿真历史中收集结果。');
  }
  const byId = new Map(signals.map(s => [s.id, s]));
  const runSourceText = typeof runInputs?.netlist_text === 'string' && runInputs.netlist_text.trim()
    ? runInputs.netlist_text
    : '';
  const runSourceSha256 = runSourceText ? await sha256(runSourceText) : null;
  const runSummary = {
    run_id: runId,
    project_id: runMeta?.project_name || runInputs?.run?.project_name || 'spiceowl',
    configuration: runMeta?.cell_name || runInputs?.run?.cell_name || runMeta?.simulator || 'SpiceOwl Direct',
    state: runMeta?.status || runInputs?.run?.state || 'collected',
  };
  const scope = Object.freeze({
    run_id: runId,
    project_id: runSummary.project_id,
    configuration: runSummary.configuration,
    source_commit: null,
    source_sha256: runSourceSha256,
    design_sha256: runInputs?.design_sha256||null,
  });
  const hasSchematicContext = typeof host.context?.getContext === 'function';
  const buildManifest = () => {
    if (!hasSchematicContext || !runSourceSha256) {
      return {
        schema: 'ic.waveform-map.v1',
        run_id: runId,
        status: 'unmapped',
        objects: [],
        reason: '已接入 SpiceOwl 直连仿真波形目录；该运行未提供可核验源码哈希，请从「+ 信号」列表选择曲线。',
      };
    }
    const built = buildOnboardingProbeManifest({
      scope,
      catalog: { signals, datasets: Array.isArray(catalog?.datasets) ? catalog.datasets : [] },
      hostContext: host.context.getContext(),
      intake: null,
      bindings: runInputs?.bindings,
    });
    return { run_id: runId, ...built };
  };
  let latestMapping = buildManifest();

  const api = Object.freeze({
    jobs: async () => ({ jobs: [runSummary] }),
    catalog: async () => ({
      schema: 'ic.waveforms.v1',
      run_id: runId,
      datasets: Array.isArray(catalog?.datasets) ? catalog.datasets : [],
      signals,
    }),
    mapping: async () => {
      latestMapping = buildManifest();
      return latestMapping;
    },
    waveform: async (_run, signalId, params = {}) => {
      const sig = byId.get(signalId);
      if (!sig) throw Error('未在 SpiceOwl 波形目录中找到该信号：' + signalId);
      const res = await adapter.waveformWindow({
        runId,
        dataset: sig.dataset,
        signals: [sig.psf_name],
        xMin: typeof params.start === 'number' ? params.start : undefined,
        xMax: typeof params.end === 'number' ? params.end : undefined,
        maxPoints: Number.isInteger(params.limit) ? Math.max(16, params.limit) : 2000,
      });
      const { xs, rawYs } = extractSeriesPayload(res, sig.psf_name);
      const sigAnalysis = String(sig.analysis || '').toLowerCase();
      const toDb = String(sig.unit || '') === 'dB' || ((sigAnalysis === 'ac' || sigAnalysis === 'stb' || sigAnalysis === 'xf') && String(sig.kind || '').toLowerCase() === 'complex');
      const points = [];
      const count = Math.min(xs.length, rawYs.length);
      for (let i = 0; i < count; i++) {
        const xv = Number(xs[i]);
        const yv = toNumericSample(rawYs[i], { toDb });
        if (Number.isFinite(xv) && Number.isFinite(yv)) points.push([xv, yv]);
      }
      const totalPts = Number(res?.sweep?.total_count ?? res?.total_points);
      const inputPoints = Number.isFinite(totalPts) ? totalPts : Math.max(count, points.length);
      const cursors = {};
      if (typeof params.cursor_a === 'number' && Number.isFinite(params.cursor_a)) {
        const ya = sampleLinear(points, params.cursor_a);
        if (ya !== null) cursors.a = { x: params.cursor_a, y: ya };
      }
      if (typeof params.cursor_b === 'number' && Number.isFinite(params.cursor_b)) {
        const yb = sampleLinear(points, params.cursor_b);
        if (yb !== null) cursors.b = { x: params.cursor_b, y: yb };
      }
      const measurement = (cursors.a || cursors.b)
        ? {
            basis: 'PSFXL_native_samples',
            cursors,
            delta: (cursors.a && cursors.b)
              ? { dt: cursors.b.x - cursors.a.x, dy: cursors.b.y - cursors.a.y }
              : {},
          }
        : null;
      return {
        schema: 'ic.waveforms.v1',
        run_id: runId,
        signal: sig,
        points,
        display: { returned_points: points.length, input_points: inputPoints },
        measurement,
        axis: {
          name: res?.sweep?.name || res?.x_name || sig.sweep_name || 'time',
          unit: res?.sweep?.unit ?? res?.x_unit ?? sig.sweep_unit ?? 's',
        },
      };
    },
  });

  const waveModule = await importWithRetry(
    () => import('../studio/dockview/waveforms.js'),
    new URL('../studio/dockview/waveforms.js', import.meta.url),
  );
  if (typeof host.prepareOnboardingWaveformSlot === 'function') {
    await host.prepareOnboardingWaveformSlot({ runId, source: 'spiceowl' });
  }
  activeByHost.get(host)?.destroy?.();

  let controller = null;
  let disposed = false;
  const fallbackContext = {
    version: 1,
    mode: 'live',
    project: { id: runSummary.project_id, sourceCommit: null },
    run: { runId },
    selection: null,
    geometry: null,
    file: null,
  };
  const currentContext = () => (hasSchematicContext && runSourceSha256
    ? normalizeOnboardingProbeContext(scope, host.context.getContext())
    : structuredClone(fallbackContext));
  const contextListeners = new Set();
  let stopDc;
  const offHostContext = hasSchematicContext && typeof host.context?.subscribe === 'function'
    ? host.context.subscribe(() => {
        if (disposed) return;
        const next = currentContext();
        for (const fn of contextListeners) {
          try { fn(structuredClone(next)); } catch {}
        }
      })
    : null;
  const scopedHost = {
    ...host,
    context: {
      getContext: () => structuredClone(currentContext()),
      subscribe(fn) {
        contextListeners.add(fn);
        return () => contextListeners.delete(fn);
      },
    },
    getRuns: () => [runSummary],
    refresh: async () => {},
    selectRun: async () => {},
    plot: {
      attach(ctrl) {
        controller = ctrl;
        ctrl.setPlotMode('none');
        return () => {
          if (controller === ctrl) controller = null;
          ctrl.destroy?.();
        };
      },
    },
  };

  const mounted = waveModule.mount(scopedHost, {
    api,
    labels: {
      loaded: `已加载 SpiceOwl 仿真任务 ${runId} 的波形数据（共 ${signals.length} 个信号）。`,
      catalog: `SpiceOwl 直连波形（${runId}）`,
      provenance: `SpiceOwl Direct Run · ${runId}`,
      measurement: 'SpiceOwl PSF/Raw 实测数据',
      dataNote: '直接读取自 SpiceOwl 已收集的仿真结果目录，支持缩放抽样与双游标测量。',
    },
  });

  const canProbe = () => {
    if (disposed || !hasSchematicContext || !runSourceSha256) return false;
    const match = verifyOnboardingSchematicMatch(scope, host.context.getContext());
    if (!match.ok) return false;
    if (latestMapping?.status !== 'verified_binding' || !latestMapping?.objects?.length) {
      latestMapping = buildManifest();
    }
    return latestMapping?.status === 'verified_binding' && latestMapping?.objects?.length > 0;
  };
  const probeStatus = () => {
    if (!hasSchematicContext) return { ok: false, reason: '当前窗口未提供原理图上下文。' };
    if (!runSourceSha256) return { ok: false, reason: '该 SpiceOwl 运行未提供可核验的原始源码哈希；请从「+ 信号」列表选择曲线。' };
    const match = verifyOnboardingSchematicMatch(scope, host.context.getContext());
    if (!match.ok) return match;
    if (latestMapping?.status !== 'verified_binding' || !latestMapping?.objects?.length) {
      latestMapping = buildManifest();
    }
    if (latestMapping?.status !== 'verified_binding' || !latestMapping?.objects?.length) {
      return { ok: false, reason: latestMapping?.reason || '该运行暂无可映射到当前原理图的 TRAN 导出信号。' };
    }
    return { ok: true, entryId: match.entryId, mappedCount: latestMapping.objects.length };
  };

  const handle = {
    controller: mounted.controller,
    scope,
    canProbe,
    probeStatus,
    probe(selection, opts = {}) {
      if (!canProbe()) return false;
      const ctx = { ...currentContext(), selection, directProbe: Boolean(opts?.direct) };
      mounted.controller.onSelection(ctx);
      return true;
    },
    destroy() {
      disposed = true;
      offHostContext?.();
      stopDc?.();
      contextListeners.clear();
      mounted.destroy();
      host.setSchematicDcAnnotation?.(null);
      if (activeByHost.get(host) === handle) activeByHost.delete(host);
    },
  };
  activeByHost.set(host, handle);
  host.slots.waveforms.setVisible(true);
  mounted.controller.openWindow();
  // When the horizontal-first left rail is visible, keep the canvas unblocked and auto-plot up to 2 primary signals;
  // only open the signal dialog automatically on narrow viewports where the left rail is hidden.
  const asideHidden = Boolean(host.slots.waveforms.element.querySelector('aside')?.hidden);
  if (asideHidden) {
    host.slots.waveforms.element.querySelector('.wf-add-signals')?.click();
  } else {
    const autoPick = () => {
      const listBtns = [...host.slots.waveforms.element.querySelectorAll('.wf-list button[data-signal-id]')];
      if (!listBtns.length) return false;
      const ranked = [...listBtns].sort((a, b) => {
        const score = btn => {
          const txt = (btn.textContent || '').toLowerCase();
          if (/\bv\((?:vout|out|vo\b)/i.test(txt)) return 0;
          if (/\bv\((?:vin|in|vinp)/i.test(txt)) return 1;
          if (/·\s*v\b/i.test(txt)) return 2;
          return 3;
        };
        return score(a) - score(b);
      });
      for (const btn of ranked.slice(0, 2)) btn.click();
      return true;
    };
    if (!autoPick()) {
      const listEl = host.slots.waveforms.element.querySelector('.wf-list');
      if (listEl && typeof MutationObserver === 'function') {
        const obs = new MutationObserver(() => {
          if (disposed || autoPick()) obs.disconnect();
        });
        obs.observe(listEl, { childList: true });
        setTimeout(() => obs.disconnect(), 8000);
      }
    }
  }
  host.notify(
    canProbe()
      ? `已打开 SpiceOwl 任务「${runId}」的波形（${signals.length} 个信号），源码哈希完全匹配：支持电压/电流探针及右键节点直接绘图。`
      : `已打开 SpiceOwl 任务「${runId}」的波形（${signals.length} 个可用信号）。`,
    { kind: 'info' },
  );
  stopDc = watchRunDc(host, adapter, runId, scope, signals, runInputs?.bindings,
    data => mounted.setDcAnnotation?.(data));
  return handle;
}
