/** Co-design SSE event / UI patch mappers and ChipDock circuit context prompt builder. */

export function mapSpiceOwlEventToCoDesign(ev) {
  if (!ev || typeof ev.method !== 'string') return null;
  const params = ev.params && typeof ev.params === 'object' ? ev.params : {};
  if (ev.method === 'item/completed') {
    const item = params.item || {};
    if (item.type === 'fileChange') {
      const rawChanges = Array.isArray(item.changes) ? item.changes : [];
      const changes = rawChanges.slice(0, 6).map(ch => ({
        action: ch?.kind === 'add' || ch?.kind === 'create' ? 'added' : ch?.kind === 'delete' ? 'removed' : 'modified',
        target: String(ch?.path || ch?.file || 'netlist').split('/').pop(),
      }));
      return {
        actor: 'ai',
        kind: 'schematic_edit',
        title: changes.length ? `AI 更新了 ${changes.map(c => c.target).slice(0, 2).join(', ')}` : 'AI 修改了电路源码',
        changes,
      };
    }
  }
  if (ev.method === 'tool/result' && params.success === true) {
    const tool = String(params.tool || '');
    const res = params.result && typeof params.result === 'object' ? params.result : {};
    if (tool === 'spiceowl_library_open') {
      const target = res.cell_name || res.file_name || 'circuit';
      return {
        actor: 'ai',
        kind: 'step_note',
        title: `AI 已导出远端电路 (${target})`,
        changes: [{ action: 'modified', target }],
      };
    }
    if (tool === 'chipdock_workbench') {
      const op = String(res.operation || 'workbench');
      return {
        actor: 'ai',
        kind: 'step_note',
        title: `AI 执行了 ChipDock 工作台操作 (${op})`,
      };
    }
    if (tool.includes('circuitgit')) {
      return {
        actor: 'ai',
        kind: 'schematic_edit',
        title: `AI 同步了电路视图 (${tool})`,
        changes: [{ action: 'modified', target: res.cell_name || res.file_name || 'circuit' }],
        meta: { reload_circuitgit_entry: true },
      };
    }
    if (tool === 'spiceowl_ui_configure' || tool.includes('watch') || tool.includes('prepare')) {
      return {
        actor: 'ai',
        kind: 'sim_config_edit',
        title: `AI 更新了仿真配置 (${tool})`,
        sim: { backend: 'spiceowl', tool },
      };
    }
    if (tool.includes('submit') || tool === 'spiceowl_direct_control') {
      const runId = res.run_id || res.run?.run_id || null;
      const runStatus = String(res.state || res.status || res.run?.state || res.run?.status || '').toLowerCase();
      const phase = String(res.collection_phase || res.run?.collection_phase || '').toLowerCase();
      if (runId && (phase === 'complete' || runStatus === 'collected' || runStatus === 'completed')) {
        return {
          actor: 'ai',
          kind: 'sim_run_done',
          title: `AI 仿真完成并收集结果 (${runId})`,
          sim: { backend: 'spiceowl', run_id: runId, status: runStatus || 'completed' },
          waveforms: { run_id: runId, run: res.run || null },
        };
      }
      return {
        actor: 'ai',
        kind: 'sim_run_start',
        title: runId ? `AI 推进了仿真任务 (${runId})` : `AI 调用了仿真工具 (${tool})`,
        sim: { backend: 'spiceowl', run_id: runId, status: runStatus || 'running' },
      };
    }
  }
  return null;
}

export function mapSpiceOwlUiPatchToCoDesign(patch) {
  if (!patch || typeof patch !== 'object') return null;
  const kind = String(patch.kind || patch.type || '');
  const data = patch.payload && typeof patch.payload === 'object' ? patch.payload : patch;
  if (kind === 'direct_run_updated' || kind === 'direct_run_submitted') {
    const runId = data.run_id || '';
    const state = String(data.state || data.status || '').toLowerCase();
    const phase = String(data.collection_phase || '').toLowerCase();
    const done = kind === 'direct_run_updated' && (
      phase === 'complete' || state === 'collected' || state === 'completed' || Boolean(data.ai_report_ready || data.has_waveforms)
    );
    return {
      actor: 'ai',
      kind: done ? 'sim_run_done' : 'sim_run_start',
      title: done
        ? `SpiceOwl 仿真结果已就绪${runId ? ` (${runId})` : ''}`
        : `SpiceOwl 仿真状态更新${runId ? ` (${runId})` : ''}`,
      sim: { backend: 'spiceowl', run_id: runId, status: state || 'updated' },
      ...(done && runId ? { waveforms: { run_id: runId, run: data.run || null } } : {}),
    };
  }
  if (kind === 'library_open') {
    const inner = data.payload && typeof data.payload === 'object' ? data.payload : data;
    const text = typeof inner.text === 'string' && inner.text.trim()
      ? inner.text
      : (typeof inner.rnl_text === 'string' && inner.rnl_text.trim()
        ? inner.rnl_text
        : (typeof inner.netlist_text === 'string' ? inner.netlist_text : ''));
    const cellName = String(inner.cell_name || '');
    const libName = String(inner.lib_name || inner.library_name || '');
    const fileName = String(inner.file_name || (cellName ? `${cellName}.scs` : 'exported_schematic.scs'));
    const projectName = String(inner.project_name || libName || cellName || fileName);
    const sshTarget = String(data.ssh_target || data.host_id || inner.ssh_target || '');
    const targetLabel = cellName || fileName;
    if (text && text.trim()) {
      return {
        actor: 'ai',
        kind: 'schematic_edit',
        title: `AI 打开了远端原理图：${targetLabel}`,
        changes: [{ action: 'modified', target: targetLabel }],
        meta: {
          import_rnl: {
            text,
            file_name: fileName,
            project_name: projectName,
            lib_name: libName,
            cell_name: cellName,
            view_name: String(inner.view_name || 'schematic'),
            support_files: inner.support_files && typeof inner.support_files === 'object' ? inner.support_files : {},
            ssh_target: sshTarget || null,
            remote_path: String(inner.remote_path || ''),
            from_schematic: data.mode === 'schematic' || Boolean(inner.from_schematic ?? true),
            maestro_applied: Boolean(inner.maestro_applied),
            maestro_config: inner.maestro_config && typeof inner.maestro_config === 'object' ? inner.maestro_config : null,
            rnl_applied: Boolean(inner.rnl_applied),
            rnl_stats: inner.rnl_stats && typeof inner.rnl_stats === 'object' ? inner.rnl_stats : null,
            warnings: Array.isArray(inner.warnings) ? inner.warnings : [],
          },
        },
      };
    }
    return {
      actor: 'ai',
      kind: 'schematic_edit',
      title: `AI 打开了工作区电路：${targetLabel}`,
      changes: [{ action: 'modified', target: targetLabel }],
      meta: { reload_circuitgit_entry: true },
    };
  }
  if (kind === 'chipdock_action') {
    const op = String(data.operation || '');
    if (op === 'switch_project' || op === 'load_rnl' || op === 'edit_design_vars') {
      const target = op === 'switch_project'
        ? (data.cell_id || data.project || data.library_id || 'project')
        : op === 'load_rnl'
          ? (data.payload?.cell_name || data.payload?.file_name || data.file_name || 'schematic')
          : (Array.isArray(data.edits) ? data.edits.map(e => e.name).slice(0, 3).join(', ') : 'variables');
      const title = op === 'switch_project'
        ? `AI 切换项目到 ${target}`
        : op === 'load_rnl'
          ? `AI 渲染原理图：${target}`
          : `AI 更新设计变量：${target}`;
      const changes = op === 'edit_design_vars' && Array.isArray(data.edits)
        ? data.edits.slice(0, 8).map(e => ({ action: 'modified', kind: 'param', target: String(e.name || ''), param: String(e.name || ''), after: String(e.value || '') }))
        : [{ action: 'modified', target: String(target) }];
      return {
        actor: 'ai',
        kind: 'schematic_edit',
        title,
        changes,
        meta: { chipdock_action: data },
      };
    }
    if (op === 'open_waveforms') {
      return {
        actor: 'ai',
        kind: 'waveform_focus',
        title: data.run_id ? `AI 打开仿真波形 (${data.run_id})` : `AI 切换波形视图 (${data.view_id || 'waveforms'})`,
        waveforms: {
          run_id: data.run_id || null,
          view_id: data.view_id || null,
          ...(typeof data.compare_prev === 'boolean' ? { compare_prev: data.compare_prev } : {}),
        },
        meta: { chipdock_action: data },
      };
    }
    if (op === 'set_dc_annotation' || op === 'focus_panel' || op === 'sync_to_sim') {
      const title = op === 'set_dc_annotation'
        ? `AI ${data.enabled === false || data.preset === 'off' ? '关闭' : '开启'}了 DC 工作点标注`
        : op === 'focus_panel'
          ? `AI 切换到面板：${data.panel || 'workbench'}`
          : 'AI 同步当前原理图到仿真面板';
      return {
        actor: 'ai',
        kind: 'workbench_action',
        title,
        meta: { chipdock_action: data },
      };
    }
    return null;
  }
  if (kind === 'ui_configure') {
    if (typeof data.netlist_text === 'string' && data.netlist_text.trim()) {
      const target = String(data.cell_name || data.file_name || 'netlist');
      return {
        actor: 'ai',
        kind: 'schematic_edit',
        title: `AI 更新了电路网表 (${target})`,
        changes: [{ action: 'modified', target }],
        meta: {
          apply_netlist: {
            netlist_text: data.netlist_text,
            file_name: String(data.file_name || ''),
            project_name: String(data.project_name || ''),
            cell_name: String(data.cell_name || ''),
          },
        },
      };
    }
    return {
      actor: 'ai',
      kind: 'sim_config_edit',
      title: 'AI 更新了 SpiceOwl 仿真/值守配置',
      sim: { backend: 'spiceowl', kind },
    };
  }
  if (kind.includes('library') || kind.includes('circuit')) {
    return {
      actor: 'ai',
      kind: 'schematic_edit',
      title: 'AI 更新了工作区电路入口',
      changes: [{ action: 'modified', target: data.cell_name || data.file_name || 'schematic' }],
      meta: { reload_circuitgit_entry: true },
    };
  }
  if (kind.includes('config') || kind.includes('watch')) {
    return {
      actor: 'ai',
      kind: 'sim_config_edit',
      title: 'AI 更新了 SpiceOwl 仿真/值守配置',
      sim: { backend: 'spiceowl', kind },
    };
  }
  return null;
}

export function buildChipDockContextPrefix(active, wbCtx = null) {
  const label = wbCtx?.active?.label || active?.label || '';
  const meta = wbCtx?.active?.meta || active?.meta || '';
  const fileName = wbCtx?.active?.fileName || active?.entryPayload?.file_name || '';
  const origin = wbCtx?.active?.origin || '';
  const lines = [];
  if (label || fileName) {
    const bits = [label, fileName && fileName !== label ? `file=${fileName}` : '', origin ? `origin=${origin}` : '', meta].filter(Boolean);
    lines.push(`[ChipDock 工作台上下文] 当前原理图：${bits.join(' · ')}`);
  } else {
    lines.push('[ChipDock 工作台上下文]');
  }
  const vars = Array.isArray(wbCtx?.designVariables) ? wbCtx.designVariables.slice(0, 10) : [];
  if (vars.length) {
    lines.push(`当前设计变量：${vars.map(v => `${v.name}=${v.value}`).join(', ')}`);
  }
  const builtins = Array.isArray(wbCtx?.builtinProjects) && wbCtx.builtinProjects.length
    ? wbCtx.builtinProjects.map(p => `${p.project}(${p.label})`).join(' / ')
    : '5t-ota(5T-OTA) / 1g-adc(1G 12-bit ADC) / rc-smoke(RC)';
  lines.push(`内置库快捷项：${builtins}`);
  lines.push('提示：切换项目/渲染RNL/改变量/开波形/DC标注请直接调用零审批工具 chipdock_workbench；打开远端 Virtuoso/SSH 电路请调用 spiceowl_library_browse + spiceowl_library_open（自动同步画布，详见 skill: chipdock-workbench-ops）；切勿用 shell 探测网页状态。');
  return lines.join('\n') + '\n';
}

