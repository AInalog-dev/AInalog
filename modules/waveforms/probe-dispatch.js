/**
 * Unified schematic-to-waveform probe dispatcher shared across:
 * 1. Verified live SpiceOwl run waveforms (waveformMount)
 * 2. Built-in 5T-OTA multi-strip reference waveforms (multiStripMount)
 * 3. Legacy single-plot reference controller (plotController)
 */
export async function dispatchSchematicProbe({
  object,
  probeKind,
  direct = false,
  doc = null,
  occurrencePath = [],
  levelTitle = null,
  referencePath = '',
  isDirty = false,
  isLiveRun = false,
  isReference = false,
  waveformMount = null,
  multiStripMount = null,
  plotController = null,
  ensureReferenceWaves = null,
  showWaveforms = () => {},
  onLiveSelection = () => {},
  onReferenceSelection = () => {},
  notify = () => {},
} = {}) {
  if (!object) return false;
  const expected = probeKind === 'voltage' ? 'net' : 'instance';
  if (object.kind !== expected) return false;

  if (isLiveRun) {
    if (isDirty) {
      notify('当前原理图有未保存修改；远端波形探针已暂停。', { kind: 'warning' });
      return false;
    }
    const status = waveformMount?.probeStatus?.();
    if (!status?.ok) {
      notify(status?.reason || '当前画布与远端仿真源版本不一致；请先打开原仿真原理图或从「+ 信号」列表选择曲线。', { kind: 'warning' });
      return false;
    }
    showWaveforms();
    waveformMount.controller?.openWindow?.();
    const scope = levelTitle ?? (doc?.levels?.find(l => l.host === object.level)?.kind === 'file' ? '(top)' : (object.level_title || '(top)'));
    const selection = {
      kind: object.kind,
      name: object.name,
      scope,
      viewerSourcePath: doc?.path || '',
      nativeEntryId: status.entryId,
      occurrencePath,
      terminalName: null,
    };
    onLiveSelection(selection);
    const ok = Boolean(waveformMount.probe(selection, { direct }));
    if (ok) {
      notify(probeKind === 'voltage' ? `已向波形窗口添加节点电压 V(${object.name})。` : `已查询器件 ${object.name} 的端口电流信号。`);
    }
    return ok;
  }

  if (isReference) {
    if ((referencePath && doc?.path !== referencePath) || isDirty) {
      notify('示例源已修改或已切换文档；请重置示例后使用参考探针。', { kind: 'warning' });
      return false;
    }
    showWaveforms();
    if (typeof ensureReferenceWaves === 'function') await ensureReferenceWaves();
    const strips = typeof multiStripMount === 'function' ? multiStripMount() : multiStripMount;
    if (strips) {
      if (probeKind === 'voltage') {
        const res = strips.probeNode(object.name);
        if (res?.ok) {
          notify(`已在 TRAN 阶跃中显示并高亮 ${res.label}${res.value ? `（光标 A = ${res.value}${res.cursorX ? ` @ ${res.cursorX}` : ''}）` : ''}。`);
          return true;
        }
        if (res?.dcValue) {
          notify(`节点 ${object.name} 静态工作点为 ${res.dcValue}；当前 5T-OTA 静态参考集包含 ${(res.availableTranNodes || ['vinp', 'vout', 'tail']).map(n => `V(${n})`).join('、')} 的 TRAN 波形（连接 SpiceOwl 实跑后可探针全部节点）。`, { kind: 'warning' });
        } else {
          notify('当前 5T-OTA 静态参考集包含 V(vinp)、V(vout)、V(tail) 的 TRAN 波形；请点击这些节点或运行 SpiceOwl 仿真后探针任意节点。', { kind: 'warning' });
        }
        return false;
      }
      const res = strips.probeDevice(object.name);
      if (res?.ok) {
        notify(`器件 ${res.device}：Id = ${res.row.id_uA} µA · gm = ${res.row.gm_uS} µS · ${res.row.region}（已在直流工作点表高亮）。`);
        return true;
      }
      notify(`当前 5T-OTA 参考工作点包含 ${(res?.availableDevices || ['M1', 'M2', 'M3', 'M4', 'M5', 'Mb']).join(' / ')}；请点击晶体管或运行 SpiceOwl 仿真后探针器件电流。`, { kind: 'warning' });
      return false;
    }
    const ctrl = typeof plotController === 'function' ? plotController() : plotController;
    if (ctrl) {
      if ((probeKind === 'voltage' && !['vinp', 'vout'].includes(object.name)) || (probeKind === 'current' && object.name !== 'M5')) {
        notify('此参考视图提供 V(vinp)、V(vout) 与 I(M5:d)。');
        return false;
      }
      onReferenceSelection({
        kind: probeKind === 'current' ? 'terminal' : 'net',
        name: object.name,
        terminalName: probeKind === 'current' ? 'd' : null,
        scope: '(top)',
        viewerSourcePath: referencePath,
        nativeEntryId: 'five-t-ota',
        occurrencePath: [],
      });
      return true;
    }
  }

  notify('当前原理图尚未关联仿真波形：请先在右侧「仿真 → 仿真历史」打开一次 SpiceOwl 仿真波形，之后即可点选或右键节点直接绘制 TRAN 波形。', { kind: 'warning' });
  return false;
}
