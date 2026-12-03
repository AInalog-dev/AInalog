// Shared AI Co-Design History drawer renderer used inside the AI panel
// (both connected SpiceOwl AI header and offline AI slot header).
import { makeUiIcon } from './helpers.js';

export const CODESIGN_KIND_LABELS = Object.freeze({
  schematic_edit: '原理图',
  sim_config_edit: '仿真配置',
  sim_run_start: '运行中',
  sim_run_done: '仿真完成',
  waveform_focus: '波形',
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

  container.replaceChildren();

  const bar = el('div', 'cg-so-ai-drawer-head');
  const titleWrap = el('div', 'cg-so-ai-row');
  titleWrap.append(
    el('strong', '', `AI 协同历史 (${steps.length})`),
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
  if (!steps.length) {
    list.append(el('div', 'cg-so-ai-empty-mini', '暂无协同步骤。AI 修改原理图、调整配置或跑完仿真后，每一步会实时记录在此，点击可回放。'));
    container.append(list);
    return;
  }

  for (const item of [...steps].reverse()) {
    const row = el('button', 'cg-so-ai-history-row' + (item.seq === activeSeq ? ' is-active' : ''));
    row.type = 'button';
    row.dataset.action = 'select-codesign-step';
    row.dataset.seq = String(item.seq);
    row.onclick = () => {
      liveSync?.selectStep?.(item.seq);
      onSelectStep?.(item);
    };

    const top = el('div', 'cg-so-ai-history-top');
    top.append(
      el('span', 'cg-so-ai-history-seq', `#${item.seq}`),
      el('span', `cg-so-ai-history-actor is-${item.actor || 'ai'}`, item.actor === 'human' ? '人工' : 'AI'),
      el('span', `cg-so-ai-history-kind is-${item.kind || 'step_note'}`, CODESIGN_KIND_LABELS[item.kind] || item.kind || '协同'),
      el('span', 'cg-so-ai-history-title', item.title || item.kind || '协同步骤'),
    );
    row.append(top);

    if (item.changes?.length) {
      const sub = el('div', 'cg-so-ai-history-sub', item.changes.slice(0, 4).map((c) => (
        c.before != null && c.after != null
          ? `${c.param && c.param !== c.target ? `${c.target}.${c.param}` : c.target}: ${c.before}→${c.after}`
          : `${c.action === 'added' ? '+' : c.action === 'removed' ? '−' : ''}${c.target}`
      )).join('  ·  '));
      row.append(sub);
    } else if (item.sim?.metrics && typeof item.sim.metrics === 'object') {
      const sub = el('div', 'cg-so-ai-history-sub', Object.entries(item.sim.metrics).slice(0, 5).map(([k, v]) => `${k}=${v}`).join('  ·  '));
      row.append(sub);
    }

    list.append(row);
  }

  container.append(list);
}
