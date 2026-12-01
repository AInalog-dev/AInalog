/**
 * Compact 1-line Live AI Co-Design Activity Strip & Expandable Step Timeline.
 *
 * Sits cleanly inside the workbench bottom statusbar (zero extra top chrome)
 * so the engineer always sees what AI is modifying across schematic, simulation,
 * and waveforms in real time, and can click any step to inspect or toggle follow mode.
 */

const KIND_LABELS = {
  schematic_edit: '原理图',
  sim_config_edit: '仿真配置',
  sim_run_start: '运行中',
  sim_run_done: '仿真完成',
  waveform_focus: '波形',
  step_note: '协同',
};

export function mountLiveActivityStrip(statusbar, sync) {
  if (!statusbar || !sync) {
    return { destroy() {} };
  }
  const doc = statusbar.ownerDocument;
  const wrap = doc.createElement('div');
  wrap.className = 'cd-live-strip';
  wrap.dataset.liveCoDesign = 'true';

  const statusBtn = doc.createElement('button');
  statusBtn.type = 'button';
  statusBtn.className = 'cd-live-summary-btn';
  statusBtn.title = '展开 AI 实时协同修改轨迹';

  const dot = doc.createElement('span');
  dot.className = 'cd-live-dot';
  const text = doc.createElement('span');
  text.className = 'cd-live-text';
  text.textContent = '协同就绪';
  const count = doc.createElement('span');
  count.className = 'cd-live-count';
  count.textContent = '0 步';
  statusBtn.append(dot, text, count);

  const followBtn = doc.createElement('button');
  followBtn.type = 'button';
  followBtn.className = 'cd-live-follow-btn';
  followBtn.title = '开启后，AI 修改原理图/仿真/波形时界面将自动跟随同步';
  followBtn.onclick = () => sync.setFollowAI(!sync.getState().followAI);

  const conflictBar = doc.createElement('span');
  conflictBar.className = 'cd-live-conflict';
  conflictBar.hidden = true;
  const conflictApply = doc.createElement('button');
  conflictApply.type = 'button';
  conflictApply.className = 'cd-live-conflict-btn';
  conflictApply.textContent = '应用 AI 修改';
  conflictApply.onclick = () => sync.applyPendingConflict();
  const conflictSkip = doc.createElement('button');
  conflictSkip.type = 'button';
  conflictSkip.className = 'cd-live-conflict-skip';
  conflictSkip.textContent = '忽略';
  conflictSkip.onclick = () => sync.dismissPendingConflict();
  conflictBar.append(doc.createTextNode('你有未保存修改 · '), conflictApply, conflictSkip);

  const drawer = doc.createElement('div');
  drawer.className = 'cd-live-drawer';
  drawer.hidden = true;
  drawer.setAttribute('role', 'region');
  drawer.setAttribute('aria-label', 'AI 实时协同轨迹');

  const drawerHead = doc.createElement('div');
  drawerHead.className = 'cd-live-drawer-head';
  const drawerTitle = doc.createElement('strong');
  drawerTitle.textContent = '实时协同步骤轨迹';
  const drawerClose = doc.createElement('button');
  drawerClose.type = 'button';
  drawerClose.textContent = '×';
  drawerClose.onclick = () => { drawer.hidden = true; };
  drawerHead.append(drawerTitle, drawerClose);

  const drawerList = doc.createElement('div');
  drawerList.className = 'cd-live-drawer-list';
  drawer.append(drawerHead, drawerList);

  statusBtn.onclick = () => {
    drawer.hidden = !drawer.hidden;
  };

  wrap.append(statusBtn, followBtn, conflictBar, drawer);
  statusbar.append(wrap);

  const off = sync.subscribe(state => {
    wrap.dataset.connected = String(state.connected);
    wrap.dataset.follow = String(state.followAI);
    followBtn.textContent = state.followAI ? '跟随 AI: 开' : '跟随 AI: 关';
    followBtn.classList.toggle('is-active', state.followAI);
    conflictBar.hidden = !state.pendingConflict;

    const latest = state.activeStep;
    count.textContent = `${state.steps.length} 步`;
    if (latest) {
      const badge = KIND_LABELS[latest.kind] || latest.kind;
      text.textContent = `[${latest.actor === 'human' ? '人工' : 'AI'}·${badge}] ${latest.title}`;
      dot.dataset.state = latest.kind === 'sim_run_start' ? 'busy' : 'active';
    } else {
      text.textContent = state.connected ? '实时协同通道已连接 · 等待 AI 或人工操作' : '协同时间线就绪';
      dot.dataset.state = state.connected ? 'idle' : 'off';
    }

    drawerList.replaceChildren();
    if (!state.steps.length) {
      const empty = doc.createElement('p');
      empty.className = 'cd-live-empty';
      empty.textContent = '暂无协同步骤。AI 修改网表、更新仿真配置或完成仿真后，每一步会实时显示在此处。';
      drawerList.append(empty);
      return;
    }
    for (const item of [...state.steps].reverse()) {
      const row = doc.createElement('button');
      row.type = 'button';
      row.className = 'cd-live-row';
      if (item.seq === state.activeStepSeq) row.classList.add('is-active');
      row.onclick = () => sync.selectStep(item.seq);

      const top = doc.createElement('div');
      top.className = 'cd-live-row-top';
      const seqTag = doc.createElement('span');
      seqTag.className = 'cd-live-seq';
      seqTag.textContent = `#${item.seq}`;
      const actorTag = doc.createElement('span');
      actorTag.className = `cd-live-actor is-${item.actor}`;
      actorTag.textContent = item.actor === 'human' ? '人工' : 'AI';
      const kindTag = doc.createElement('span');
      kindTag.className = `cd-live-kind is-${item.kind}`;
      kindTag.textContent = KIND_LABELS[item.kind] || item.kind;
      const titleSpan = doc.createElement('span');
      titleSpan.className = 'cd-live-row-title';
      titleSpan.textContent = item.title;
      top.append(seqTag, actorTag, kindTag, titleSpan);
      row.append(top);

      if (item.changes?.length) {
        const sub = doc.createElement('div');
        sub.className = 'cd-live-row-changes';
        sub.textContent = item.changes.slice(0, 4).map(c =>
          c.before != null && c.after != null
            ? `${c.param && c.param !== c.target ? `${c.target}.${c.param}` : c.target}: ${c.before}→${c.after}`
            : `${c.action === 'added' ? '+' : c.action === 'removed' ? '−' : ''}${c.target}`
        ).join('  ·  ');
        row.append(sub);
      } else if (item.sim?.metrics && typeof item.sim.metrics === 'object') {
        const sub = doc.createElement('div');
        sub.className = 'cd-live-row-changes';
        sub.textContent = Object.entries(item.sim.metrics).slice(0, 5).map(([k, v]) => `${k}=${v}`).join('  ·  ');
        row.append(sub);
      }
      drawerList.append(row);
    }
  });

  return {
    openDrawer() { drawer.hidden = false; },
    closeDrawer() { drawer.hidden = true; },
    destroy() {
      off();
      wrap.remove();
    },
  };
}
