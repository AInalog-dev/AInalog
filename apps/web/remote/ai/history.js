// Shared AI Co-Design History drawer renderer (fallback when standalone AI panel runs without the host floating workflow overlay).
import { makeUiIcon } from './helpers.js';
import { buildTrainRouteTimeline } from '../../../../modules/workspace/live-sync.js';

export const CODESIGN_KIND_LABELS = Object.freeze({
  workflow_milestone: '大节点',
  schematic_edit: '原理图',
  sim_config_edit: '仿真配置',
  sim_run_start: '运行中',
  sim_run_done: '仿真完成',
  waveform_focus: '波形',
  workbench_action: '窗口调度',
  step_note: '协同',
});

export function renderCoDesignHistoryContent(container, {
  doc,
  state = null,
  liveSync = null,
  notify = null,
  onClose = null,
  onSelectStep = null,
} = {}) {
  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const steps = Array.isArray(state?.steps) ? state.steps : [];
  const activeSeq = state?.activeStepSeq ?? null;
  const pendingConflict = state?.pendingConflict || null;
  const timeline = buildTrainRouteTimeline(steps, activeSeq);

  container.replaceChildren();

  const bar = el('div', 'cg-so-ai-drawer-head');
  const titleWrap = el('div', 'cg-so-ai-row');
  titleWrap.append(
    el('strong', '', `AI 协同历史 (${timeline.totalStations} 站 · ${timeline.totalMinorSteps} 步)`),
    el('span', 'cg-so-ai-history-live-tag', '实时跟随'),
  );
  bar.append(titleWrap);
  if (typeof onClose === 'function') {
    const collapseBtn = el('button', 'cg-so-ai-collapse-btn');
    collapseBtn.type = 'button';
    collapseBtn.dataset.action = 'collapse-history';
    collapseBtn.title = '收起 AI 协同历史';
    collapseBtn.append(makeUiIcon(doc, 'collapse', 12), el('span', '', '收起'));
    collapseBtn.onclick = () => onClose();
    bar.append(collapseBtn);
  }
  container.append(bar);

  if (pendingConflict && liveSync) {
    const conflictBox = el('div', 'cg-so-ai-conflict');
    const msg = el('span', '', '你有未保存的手动修改，是否应用 AI 最新更改？');
    const acts = el('div', 'cg-so-ai-row');
    const applyBtn = el('button', 'cg-so-ai-send cg-so-ai-xs', '应用 AI 修改');
    applyBtn.type = 'button';
    applyBtn.onclick = () => {
      const applied = liveSync.applyPendingConflict();
      if (applied) notify?.(`已应用 AI 修改：${applied.title || '原理图更新'}`);
    };
    const skipBtn = el('button', 'cg-so-ai-btn cg-so-ai-xs', '忽略');
    skipBtn.type = 'button';
    skipBtn.onclick = () => {
      liveSync.dismissPendingConflict();
      notify?.('已保留你的未保存修改。');
    };
    acts.append(applyBtn, skipBtn);
    conflictBox.append(msg, acts);
    container.append(conflictBox);
  }

  const list = el('div', 'cg-so-ai-history-list');
  if (!timeline.stations.length) {
    list.append(el('div', 'cg-so-ai-empty-mini', '暂无协同步骤。AI 修改原理图、调整配置或跑完仿真后，每一步会实时记录在此，点击可回放。'));
    container.append(list);
    return;
  }

  for (const st of [...timeline.stations].reverse()) {
    const card = el('div', 'cg-so-ai-history-station');
    const stHead = el('div', 'cg-so-ai-history-top');
    stHead.append(
      el('span', 'cg-so-ai-history-seq', st.version),
      el('span', 'cg-so-ai-history-title', st.title),
    );
    card.append(stHead);
    if (st.reasonUnmet) card.append(el('div', 'cg-so-ai-history-sub', `原因：${st.reasonUnmet}`));
    if (st.circuitChanges) card.append(el('div', 'cg-so-ai-history-sub', `改动：${st.circuitChanges}`));
    for (const m of [...st.minorSteps].reverse()) {
      const row = el('button', 'cg-so-ai-history-row' + (m.active ? ' is-active' : ''));
      row.type = 'button';
      row.dataset.action = 'select-codesign-step';
      if (m.seq != null) row.dataset.seq = String(m.seq);
      row.onclick = () => {
        if (m.seq != null) liveSync?.selectStep?.(m.seq);
        onSelectStep?.(m);
      };
      const top = el('div', 'cg-so-ai-history-top');
      top.append(
        ...(m.seq != null ? [el('span', 'cg-so-ai-history-seq', `#${m.seq}`)] : []),
        el('span', `cg-so-ai-history-kind is-${m.kind || 'step_note'}`, CODESIGN_KIND_LABELS[m.kind] || m.kind || '协同'),
        el('span', 'cg-so-ai-history-title', m.title || m.kind || '协同步骤'),
      );
      row.append(top);
      if (m.detail) row.append(el('div', 'cg-so-ai-history-sub', m.detail));
      card.append(row);
    }
    list.append(card);
  }

  container.append(list);
}
