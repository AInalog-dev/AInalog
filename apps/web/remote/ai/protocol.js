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
        target: String(ch?.path || ch?.file || 'netlist').split(/[\\/]/).pop(),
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
      const hasScope = Boolean(res.lib_name || res.cell_name || res.remote_path || res.file_name);
      return {
        actor: 'ai',
        kind: 'step_note',
        title: `AI 已导出远端电路 (${target})`,
        changes: [{ action: 'modified', target }],
        ...(hasScope ? {
          meta: {
            target_scope: {
              origin: 'ssh',
              ssh_target: res.ssh_target || res.host_id || '',
              lib_name: res.lib_name || '',
              cell_name: res.cell_name || '',
              file_name: res.file_name || '',
              remote_path: res.remote_path || '',
            },
          },
        } : {}),
      };
    }
    if (tool === 'chipdock_workbench') {
      const op = String(res.operation || '');
      // Structured workbench actions already emit clean ui_patch records (new_project, load_rnl,
      // edit_design_vars, manage_panels, open_waveforms, log_milestone, etc.) — skip noisy duplicates.
      if (['read_state', 'new_project', 'switch_project', 'load_rnl', 'edit_design_vars', 'sync_to_sim', 'open_waveforms', 'set_dc_annotation', 'focus_panel', 'manage_panels', 'log_milestone', 'submit_pr', 'list_versions', 'rollback_version', 'save_tb_ci', 'run_tb_ci'].includes(op)) {
        return null;
      }
      return {
        actor: 'ai',
        kind: 'step_note',
        title: `AI 执行了 AInalog 工作台操作 (${op || 'workbench'})`,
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
            model_bindings: inner.model_bindings,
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
    const patchRev = Number.isInteger(Number(patch.revision)) && Number(patch.revision) > 0
      ? Number(patch.revision)
      : 0;
    const actionWithRev = patchRev ? { ...data, revision: patchRev } : data;
    if (op === 'plugin.run') {
      const pluginId = String(data.plugin_id || data.pluginId || 'plugin');
      const actionId = String(data.action_id || data.actionId || 'run');
      const target = data.target && typeof data.target === 'object'
        ? String(data.target.name || data.target.kind || '')
        : String(data.target || '');
      return {
        actor: 'ai',
        kind: 'schematic_edit',
        title: `AI 运行插件：${pluginId} / ${actionId}`,
        changes: [{ action: 'modified', target: target || pluginId }],
        meta: { chipdock_action: actionWithRev },
      };
    }
    if (op === 'new_project' || op === 'switch_project' || op === 'load_rnl' || op === 'edit_design_vars') {
      const target = op === 'switch_project'
        ? (data.cell_id || data.project || data.library_id || 'project')
        : (op === 'new_project' || op === 'load_rnl')
          ? (data.payload?.cell_name || data.payload?.project_name || data.payload?.file_name || data.file_name || 'schematic')
          : (Array.isArray(data.edits) ? data.edits.map(e => e.name).slice(0, 3).join(', ') : 'variables');
      const title = op === 'new_project'
        ? `AI 新建项目：${target}`
        : op === 'switch_project'
          ? `AI 切换项目到 ${target}`
          : op === 'load_rnl'
            ? `AI 渲染原理图：${target}`
            : `AI 更新设计变量：${target}`;
      const changes = op === 'edit_design_vars' && Array.isArray(data.edits)
        ? data.edits.slice(0, 8).map(e => ({ action: 'modified', kind: 'param', target: String(e.name || ''), param: String(e.name || ''), after: String(e.value || '') }))
        : [{ action: op === 'new_project' ? 'added' : 'modified', target: String(target) }];
      return {
        actor: 'ai',
        kind: 'schematic_edit',
        title,
        changes,
        meta: { chipdock_action: actionWithRev },
      };
    }
    if (op === 'open_waveforms') {
      const wfMode = String(data.mode || '').trim().toLowerCase();
      const stageRev = Number(data.stage_revision) || 0;
      const wfTitle = String(data.title || '').trim();
      const wfReason = String(data.focus_reason || '').trim();
      const wfCount = Number(data.view_count) || 0;
      let label = data.run_id ? `AI 打开仿真波形 (${data.run_id})` : `AI 切换波形视图 (${data.view_id || 'waveforms'})`;
      if (wfMode === 'gallery') {
        label = wfTitle ? `AI 挂出终版精选波形：${wfTitle}` : `AI 挂出终版精选波形（${wfCount || 1} 组）`;
      } else if (wfMode === 'debug' || stageRev > 0) {
        label = wfTitle ? `AI 实时排查波形：${wfTitle}` : `AI 实时排查波形 (${data.run_id || data.active_view_id || 'live'})`;
      }
      return {
        actor: 'ai',
        kind: 'waveform_focus',
        title: label,
        waveforms: {
          run_id: data.run_id || null,
          view_id: data.active_view_id || data.view_id || null,
          ...(wfMode ? { mode: wfMode } : {}),
          ...(stageRev > 0 ? { stage_revision: stageRev } : {}),
          ...(wfTitle ? { title: wfTitle } : {}),
          ...(wfReason ? { focus_reason: wfReason } : {}),
          ...(wfCount > 0 ? { view_count: wfCount } : {}),
          ...(typeof data.compare_prev === 'boolean' ? { compare_prev: data.compare_prev } : {}),
        },
        meta: { chipdock_action: actionWithRev },
      };
    }
    if (op === 'log_milestone') {
      const version = String(data.version || '').trim();
      const title = String(data.title || '设计迭代节点').trim();
      const status = String(data.status || 'in_progress').trim().toLowerCase();
      const runId = data.run_id ? String(data.run_id).trim() : null;
      const metrics = data.metrics && typeof data.metrics === 'object' ? data.metrics : {};
      const steps = Array.isArray(data.steps) ? data.steps.map(s => String(s || '').trim()).filter(Boolean) : [];
      return {
        actor: 'ai',
        kind: 'workflow_milestone',
        title: version ? `${version} · ${title}` : title,
        milestone: {
          version,
          title,
          status,
          reason_unmet: String(data.reason_unmet || '').trim(),
          circuit_changes: String(data.circuit_changes || '').trim(),
          metrics,
          run_id: runId,
          steps,
          logged_at: data.logged_at || null,
        },
        ...(runId ? { sim: { backend: 'spiceowl', run_id: runId, status, metrics } } : {}),
      };
    }
    if (op === 'rollback_version') {
      const ver = String(data.target_version || data.target_rev_id || '历史版本').trim();
      return {
        actor: 'ai',
        kind: 'schematic_edit',
        title: data.title ? String(data.title) : `AI 回档电路至 ${ver}`,
        changes: [{ action: 'modified', target: String(data.payload?.cell_name || data.cell_key || ver) }],
        meta: { chipdock_action: actionWithRev },
      };
    }
    if (op === 'vcs_updated') {
      return {
        actor: 'ai',
        kind: 'workbench_action',
        title: String(data.title || 'AI 更新了电路版本 / PR / Testbench CI'),
        meta: { chipdock_action: actionWithRev },
      };
    }
    if (op === 'set_dc_annotation' || op === 'focus_panel' || op === 'manage_panels' || op === 'sync_to_sim') {
      let title = 'AI 同步当前原理图到仿真面板';
      if (op === 'set_dc_annotation') {
        title = `AI ${data.enabled === false || data.preset === 'off' ? '关闭' : '开启'}了 DC 工作点标注`;
      } else if (op === 'focus_panel') {
        title = `AI 切换到面板：${data.panel || 'workbench'}`;
      } else if (op === 'manage_panels') {
        const parts = [];
        if (data.reset_layout) parts.push('恢复默认布局');
        else if (data.preset) parts.push(`预设 ${data.preset}`);
        else {
          if (Array.isArray(data.open) && data.open.length) parts.push(`打开 ${data.open.join('/')}`);
          if (Array.isArray(data.close) && data.close.length) parts.push(`关闭 ${data.close.join('/')}`);
          if (data.maximize) parts.push(`最大化 ${data.maximize}`);
          if (data.restore) parts.push('还原窗口');
          if (data.focus && !parts.length) parts.push(`聚焦 ${data.focus}`);
        }
        title = `AI 调度工作台窗口${parts.length ? `（${parts.join('，')}）` : ''}`;
      }
      return {
        actor: 'ai',
        kind: 'workbench_action',
        title,
        meta: { chipdock_action: actionWithRev },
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
    lines.push(`[AInalog 工作台上下文] 当前原理图：${bits.join(' · ')}`);
  } else {
    lines.push('[AInalog 工作台上下文]');
  }
  const ref = active?.entryPayload?.workspace_ref;
  if (ref) {
    const {library_id,cell_id,view_id,branch,base_commit,workspace_revision,design_sha256} = ref;
    lines.push('受管工作树快照 ' + JSON.stringify({library_id,cell_id,view_id,branch,base_commit,workspace_revision,design_sha256}));
    lines.push('通过 workspace_info 与 read_design 核对工作树及目标路径，优先用原生文件工具修改源文件。无直接权限时用 apply_changes 和规范文件哈希。改动后查 check_library 和 impact。使用原生 Git，授权提交前用 check_library 检查 source_mode=index。review 只做本地评审，restore_design 默认预览。受管仿真只提交 workspace_ref。');
    lines.push('首次登记 PDK 或标准单元时，指定 OA 库 find_symbol，再 inspect_symbol 核实身份、端序、边框和引脚坐标。用原生文件工具在目标库 library.json 的 model_bindings[模型名].symbol 中填写 OA 的 library、cell、view，保留原有仿真字段。首次布局前逐个网表用 read_design 刷新版本，再执行 sync_pdk_symbols，检查回执并回读源文件。禁止自动猜测映射或覆盖已有布局。');
  }
  const vars = Array.isArray(wbCtx?.designVariables) ? wbCtx.designVariables : [];
  if (vars.length) {
    lines.push(`当前设计变量：${vars.slice(0, 10).map(v => `${v.name}=${v.value}`).join(', ')}`
      + (vars.length > 10 ? `（共 ${vars.length} 项，另 ${vars.length - 10} 项见 read_source）` : ''));
  }
  const st = wbCtx?.schematicStatus;
  if (st && typeof st === 'object') {
    const inst = st.stats?.instances ?? 0;
    const placed = st.stats?.placed_instances ?? 0;
    const unplaced = st.stats?.unplaced_instances ?? 0;
    const errs = st.error_count ?? 0;
    if (errs > 0 || unplaced > 0 || st.auto_layout_error) {
      const firstErr = st.diagnostics?.find(d => d.severity === 'error')?.message || st.auto_layout_error || '';
      lines.push(`当前画布诊断：${errs} 项错误，已摆放 ${placed}/${inst} 器件${firstErr ? `（${firstErr.slice(0, 120)}）` : ''}`);
    } else if (inst > 0) {
      lines.push(`当前画布状态：RNL 编译 0 错误，已摆放 ${placed}/${inst} 器件（${st.layout_mode || 'ready'}）`);
    }
  }
  const panels = wbCtx?.panels;
  if (panels && typeof panels === 'object') {
    const openList = Array.isArray(panels.open) ? panels.open : [];
    const coreClosed = (Array.isArray(panels.closed) ? panels.closed : [])
      .filter(id => ['schematic', 'simulation', 'waveforms', 'ai'].includes(id));
    const extras = [];
    if (panels.active) extras.push(`聚焦=${panels.active}`);
    if (panels.maximized) extras.push(`最大化=${panels.maximized}`);
    lines.push(
      `当前窗口状态：已打开 [${openList.join(', ') || '无'}]`
      + (coreClosed.length ? `；已关闭核心窗口 [${coreClosed.join(', ')}]` : '（全部核心窗口已打开）')
      + (extras.length ? `（${extras.join('，')}）` : '')
    );
  }
  const builtins = Array.isArray(wbCtx?.builtinProjects) && wbCtx.builtinProjects.length
    ? wbCtx.builtinProjects.map(p => `${p.project}(${p.label})`).join(' / ')
    : '5t-ota(5T-OTA) / 1g-adc(1G 12-bit ADC)';
  const plugins = Array.isArray(wbCtx?.plugins) ? wbCtx.plugins.slice(0, 16) : [];
  if (plugins.length) {
    lines.push(`已安装电路插件：${plugins.map(plugin => {
      const actions = (plugin.actions || []).slice(0, 6).map(action => {
        const target = action.target?.selection === 'required'
          ? `需要 ${(action.target.kinds || []).join('/') || '目标'}`
          : '可直接运行';
        return `${action.id}(${target})`;
      }).join(' / ');
      return `${plugin.id}@${plugin.version || '?'} [${actions || '无 Agent 动作'}]`;
    }).join('；')}`);
  }
  lines.push(`内置库快捷项：${builtins}`);
  return lines.join('\n') + '\n';
}


// Keep simulation identity in the editable draft even when the embedded host
// supplies it separately. Never truncate a user's text to fit a generated hint.
export function buildAssistanceDraft(request) {
  const raw = typeof request === 'string' ? request : request?.prompt?.trim?.() || request?.text;
  const prompt = typeof raw === 'string' ? raw.trim() : '';
  const ctx = request?.context;
  if (!prompt || ctx?.schema !== 'ic.simulation.agent-assistance.v1') return prompt;
  const fields = ['run_id', 'host_id', 'scope', 'project', 'testbench', 'mode']
    .filter(key => typeof ctx[key] === 'string' && ctx[key] && !prompt.includes(ctx[key]))
    .map(key => `${key}=${JSON.stringify(ctx[key])}`);
  const draft = `${prompt}\n\n[SpiceOwl ${fields.join(' ')}]`;
  return fields.length && draft.length <= 24000 ? draft : prompt;
}

export function composeAgentMessage(raw, context) {
  return context.length + raw.length <= 24000 ? context + raw : raw;
}

/** Shared projection for live errors and status snapshots after a page refresh. */
export function agentFailureMessage(error) {
  if (!error || typeof error !== 'object') return '';
  const code = error.code || error.codexErrorInfo;
  const message = typeof error.message === 'string' ? error.message : '';
  if (code === 'usageLimitExceeded') {
    return `Codex 使用额度已达上限，本轮已停止。请查看账号用量，恢复额度后再继续。${message ? ` ${message}` : ''}`;
  }
  return message || 'Agent 本轮执行失败，请检查错误详情后再继续。';
}

export function agentStateLabel(status, running = false) {
  if (status?.recovery_required) return '待恢复';
  if (status?.state === 'failed') return status.last_error?.code === 'usageLimitExceeded' ? '额度已用尽' : '执行失败';
  if (status?.state === 'awaiting_approval') return '待批准';
  if (running) return '思考中…';
  return status?.connected ? '已就绪' : '待启动';
}

export function completedAgentState(status, turn = {}) {
  const failed = turn.status === 'failed';
  const error = turn.error;
  const lastError = error ? { code: error.codexErrorInfo || error.code, message: error.message } : status.last_error;
  return { ...status, state: failed ? 'failed' : 'ready', turn_id: null, last_error: failed ? lastError : null };
}
