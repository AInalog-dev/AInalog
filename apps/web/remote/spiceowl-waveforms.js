/**
 * Open a SpiceOwl direct simulation run inside CircuitGit's native Waveform viewer.
 */

const activeByHost = new WeakMap();

export async function openSpiceOwlRunWaveforms(host, adapter, runId, runMeta = null) {
  if (!adapter?.isConnected?.()) throw Error('请先连接本机连接器后再查看 SpiceOwl 波形。');
  if (!runId) throw Error('缺少 SpiceOwl 运行编号。');
  if (!host.slots?.waveforms) throw Error('当前窗口没有可用的波形面板槽位。');

  const catalog = await adapter.waveformCatalog(runId, { allowRemote: false });
  const signals = Array.isArray(catalog?.signals) ? catalog.signals : [];
  if (!signals.length) {
    throw Error('该运行尚未收集本地波形数据，请先在 SpiceOwl 总览中收集结果。');
  }
  const byId = new Map(signals.map(s => [s.id, s]));
  const runSummary = {
    run_id: runId,
    project_id: runMeta?.project_name || 'spiceowl',
    configuration: runMeta?.cell_name || runMeta?.simulator || 'SpiceOwl Direct',
    state: runMeta?.status || 'collected',
  };

  const api = Object.freeze({
    jobs: async () => ({ jobs: [runSummary] }),
    catalog: async () => ({
      schema: 'ic.waveforms.v1',
      run_id: runId,
      signals,
    }),
    mapping: async () => ({
      schema: 'ic.waveform-map.v1',
      run_id: runId,
      status: 'unmapped',
      objects: [],
      reason: '已接入 SpiceOwl 直连仿真波形目录；可从信号列表选择任意电压/电流曲线并叠加测量。',
    }),
    waveform: async (_run, signalId, params = {}) => {
      const sig = byId.get(signalId);
      if (!sig) throw Error('未在 SpiceOwl 波形目录中找到该信号：' + signalId);
      const res = await adapter.waveformWindow({
        runId,
        dataset: sig.dataset,
        signals: [sig.psf_name],
        xMin: typeof params.start === 'number' ? params.start : undefined,
        xMax: typeof params.end === 'number' ? params.end : undefined,
        maxPoints: Number.isInteger(params.limit) ? params.limit : 2000,
      });
      const xs = Array.isArray(res?.x) ? res.x : Array.isArray(res?.series?.[0]?.x) ? res.series[0].x : [];
      const seriesMap = res?.signals || res?.y || {};
      const ys = Array.isArray(seriesMap[sig.psf_name])
        ? seriesMap[sig.psf_name]
        : Array.isArray(res?.series?.[0]?.y) ? res.series[0].y : [];
      const points = [];
      const count = Math.min(xs.length, ys.length);
      for (let i = 0; i < count; i++) {
        const xv = Number(xs[i]);
        const yv = Number(ys[i]);
        if (Number.isFinite(xv) && Number.isFinite(yv)) points.push([xv, yv]);
      }
      return {
        schema: 'ic.waveforms.v1',
        run_id: runId,
        signal: sig,
        points,
        axis: { name: res?.x_name || 'time', unit: res?.x_unit || 's' },
      };
    },
  });

  const waveModule = await import('../studio/dockview/waveforms.js');
  if (typeof host.prepareOnboardingWaveformSlot === 'function') {
    await host.prepareOnboardingWaveformSlot({ runId, source: 'spiceowl' });
  }
  activeByHost.get(host)?.destroy?.();

  let controller = null;
  const scopedHost = {
    ...host,
    context: {
      getContext: () => ({
        version: 1,
        mode: 'live',
        project: { id: runSummary.project_id, sourceCommit: null },
        run: { runId },
        selection: null,
        geometry: null,
        file: null,
      }),
      subscribe: () => () => {},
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

  const handle = {
    controller: mounted.controller,
    canProbe: () => false,
    probeStatus: () => ({ ok: false, reason: 'SpiceOwl 直连运行波形请从信号列表点选添加。' }),
    destroy() {
      mounted.destroy();
      if (activeByHost.get(host) === handle) activeByHost.delete(host);
    },
  };
  activeByHost.set(host, handle);
  host.slots.waveforms.setVisible(true);
  mounted.controller.openWindow();
  host.slots.waveforms.element.querySelector('.wf-add-signals')?.click();
  host.notify(`已打开 SpiceOwl 任务「${runId}」的波形（${signals.length} 个可用信号）。`, { kind: 'info' });
  return handle;
}
