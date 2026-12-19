/**
 * Commercial-grade first-run onboarding wizard modal for AInalog.
 *
 * Guides new users through 3 workflow preference choices:
 *  1. Agent connection style: ACP (in-browser Agent) vs MCP (external Agent client)
 *  2. New-project window layout: Agent-first single window vs Full 4-pane workbench
 *  3. Remote server connection: Local SSH tunnel vs Remote spiceowl-server (24/7 night watch)
 */

import { stylesheet } from './styles.js';
import {
  readOnboardingPrefs,
  writeOnboardingPrefs,
  formatOnboardingSummary,
} from './onboarding-prefs.js';
import { ONBOARDING_ILLUSTRATIONS } from './onboarding-illustrations.js';

export const ONBOARDING_STEPS = Object.freeze([
  Object.freeze({
    id: 'agentMode',
    stepLabel: 'AI 协作方式',
    title: '你习惯如何使用 AI 辅助设计？',
    subtitle: '选择默认的 AI 协作入口，后续随时可在设置或连接面板切换。',
    options: Object.freeze([
      Object.freeze({
        value: 'acp',
        badge: '网页内置对话',
        recommended: true,
        title: '在网页工作台内直接对话',
        summary: '在右侧 AI 面板直接描述电路指标与需求，联动完成原理图修改、仿真与波形查看。',
        illustration: 'agent-acp',
      }),
      Object.freeze({
        value: 'mcp',
        badge: '外部客户端联动',
        recommended: false,
        title: '使用桌面 AI 客户端协同',
        summary: '在常用的桌面 AI 客户端（如 Cursor、Claude、Antigravity 等）中联动操控本画板。',
        illustration: 'agent-mcp',
      }),
    ]),
  }),
  Object.freeze({
    id: 'workspaceStart',
    stepLabel: '默认工作区',
    title: '打开项目时，你希望默认展示哪种工作区布局？',
    subtitle: '决定进入工作台或新建电路时的默认面板排列。',
    options: Object.freeze([
      Object.freeze({
        value: 'full-workbench',
        badge: '全功能工作台',
        recommended: true,
        title: '默认展开完整设计工作台',
        summary: '同时展示原理图、波形、仿真与 AI 助手，进入即可直接查看电路拓扑与仿真曲线。',
        illustration: 'layout-full-workbench',
      }),
      Object.freeze({
        value: 'agent-first',
        badge: '精简对话起步',
        recommended: false,
        title: '先从专注的 AI 对话窗口开始',
        summary: '启动时仅保留清爽的 AI 对话窗口，原理图、仿真与波形面板按需随时展开。',
        illustration: 'layout-agent-first',
      }),
    ]),
  }),
  Object.freeze({
    id: 'remoteMode',
    stepLabel: '远端仿真连接',
    title: '你希望如何连接远端 EDA 仿真服务器？',
    subtitle: '决定远端仿真提交与长时任务值守的默认连接模式。',
    options: Object.freeze([
      Object.freeze({
        value: 'spiceowl-server',
        badge: '后台常驻值守',
        recommended: true,
        title: '远端服务器常驻值守',
        summary: '仿真任务在远端服务器独立守护运行，本机合盖或断网后仍可持续执行，次日打开即看结果。',
        illustration: 'remote-spiceowl-server',
      }),
      Object.freeze({
        value: 'ssh',
        badge: '本机即时直连',
        recommended: false,
        title: '通过本机 SSH 即时连接',
        summary: '直接复用本机已有的 SSH 配置连接服务器，即连即用，适合日常短时交互调试。',
        illustration: 'remote-ssh',
      }),
    ]),
  }),
]);

let activeModalHandle = null;

function createEl(doc, tag, cls, text) {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

/**
 * Open the floating onboarding wizard modal.
 * Returns a Promise resolving to the saved preferences (or null if already open).
 */
export async function openOnboardingWizard({
  doc = globalThis.document,
  storage = null,
  force = false,
  onComplete = null,
} = {}) {
  if (!doc?.body) return null;
  const initial = readOnboardingPrefs(storage);
  if (!force && initial.completed) return initial;
  if (activeModalHandle) {
    activeModalHandle.focus();
    return activeModalHandle.promise;
  }

  await stylesheet('./onboarding.css');

  let resolvePromise;
  const promise = new Promise((resolve) => {
    resolvePromise = resolve;
  });

  const draft = {
    agentMode: initial.agentMode,
    workspaceStart: initial.workspaceStart,
    remoteMode: initial.remoteMode,
  };
  let stepIndex = 0;

  const backdrop = createEl(doc, 'div', 'cg-onb-backdrop');
  backdrop.id = 'studio-onboarding-modal';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'cg-onb-title');

  const card = createEl(doc, 'div', 'cg-onb-card');
  card.tabIndex = -1;

  // Header
  const header = createEl(doc, 'header', 'cg-onb-head');
  const brandRow = createEl(doc, 'div', 'cg-onb-brand-row');
  const brand = createEl(doc, 'div', 'cg-onb-brand');
  const logo = doc.createElement('img');
  logo.src = new URL('../branding/ainalog-small.svg', import.meta.url).href;
  logo.alt = '';
  logo.className = 'cg-onb-logo';
  const brandText = createEl(doc, 'span', 'cg-onb-brand-text', 'AInalog 新手偏好向导');
  brand.append(logo, brandText);

  const closeBtn = createEl(doc, 'button', 'cg-onb-close', '×');
  closeBtn.type = 'button';
  closeBtn.title = '跳过并使用默认设置';
  closeBtn.setAttribute('aria-label', '跳过并使用默认设置');
  brandRow.append(brand, closeBtn);

  const stepper = createEl(doc, 'ol', 'cg-onb-stepper');
  stepper.setAttribute('aria-label', '配置步骤');
  header.append(brandRow, stepper);

  // Body
  const body = createEl(doc, 'div', 'cg-onb-body');
  const titleEl = createEl(doc, 'h2', 'cg-onb-title');
  titleEl.id = 'cg-onb-title';
  const subtitleEl = createEl(doc, 'p', 'cg-onb-subtitle');
  const grid = createEl(doc, 'div', 'cg-onb-grid');
  body.append(titleEl, subtitleEl, grid);

  // Footer
  const footer = createEl(doc, 'footer', 'cg-onb-foot');
  const skipBtn = createEl(doc, 'button', 'cg-onb-btn cg-onb-btn-ghost', '跳过，先用默认设置');
  skipBtn.type = 'button';

  const navRight = createEl(doc, 'div', 'cg-onb-nav-right');
  const prevBtn = createEl(doc, 'button', 'cg-onb-btn cg-onb-btn-secondary', '上一步');
  prevBtn.type = 'button';
  const nextBtn = createEl(doc, 'button', 'cg-onb-btn cg-onb-btn-primary', '下一步');
  nextBtn.type = 'button';
  navRight.append(prevBtn, nextBtn);
  footer.append(skipBtn, navRight);

  card.append(header, body, footer);
  backdrop.append(card);
  doc.body.append(backdrop);

  function cleanup() {
    doc.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
    activeModalHandle = null;
  }

  function finish(savedPrefs) {
    cleanup();
    if (typeof onComplete === 'function') {
      try {
        onComplete(savedPrefs);
      } catch {
        // Keep wizard completion resilient.
      }
    }
    resolvePromise(savedPrefs);
  }

  function commitAndClose({ useDefaults = false } = {}) {
    const payload = useDefaults
      ? { completed: true }
      : { ...draft, completed: true };
    const saved = writeOnboardingPrefs(payload, storage);
    finish(saved);
  }

  function render() {
    const step = ONBOARDING_STEPS[stepIndex];
    const selectedValue = draft[step.id];

    // Stepper
    stepper.replaceChildren();
    ONBOARDING_STEPS.forEach((s, idx) => {
      const li = createEl(doc, 'li', 'cg-onb-step');
      if (idx === stepIndex) li.classList.add('is-current');
      else if (idx < stepIndex) li.classList.add('is-done');
      const btn = createEl(doc, 'button', 'cg-onb-step-btn');
      btn.type = 'button';
      btn.onclick = () => {
        stepIndex = idx;
        render();
      };
      const num = createEl(doc, 'span', 'cg-onb-step-num', idx < stepIndex ? '✓' : String(idx + 1));
      const lbl = createEl(doc, 'span', 'cg-onb-step-lbl', s.stepLabel);
      btn.append(num, lbl);
      li.append(btn);
      stepper.append(li);
    });

    titleEl.textContent = step.title;
    subtitleEl.textContent = step.subtitle;

    // Two large visual choice cards
    grid.replaceChildren();
    step.options.forEach((opt, optIdx) => {
      const isSelected = selectedValue === opt.value;
      const choice = createEl(doc, 'button', 'cg-onb-option' + (isSelected ? ' is-selected' : ''));
      choice.type = 'button';
      choice.dataset.step = step.id;
      choice.dataset.value = opt.value;
      choice.setAttribute('aria-pressed', String(isSelected));

      const topBar = createEl(doc, 'div', 'cg-onb-opt-top');
      const badges = createEl(doc, 'div', 'cg-onb-opt-badges');
      badges.append(createEl(doc, 'span', 'cg-onb-badge', opt.badge));
      if (opt.recommended) {
        badges.append(createEl(doc, 'span', 'cg-onb-badge cg-onb-badge-rec', '推荐'));
      }
      const check = createEl(doc, 'span', 'cg-onb-check', isSelected ? '✓' : String(optIdx + 1));
      topBar.append(badges, check);

      const visual = createEl(doc, 'div', 'cg-onb-visual');
      visual.innerHTML = ONBOARDING_ILLUSTRATIONS[opt.illustration] || '';

      const optTitle = createEl(doc, 'strong', 'cg-onb-opt-title', opt.title);
      const optDesc = createEl(doc, 'p', 'cg-onb-opt-desc', opt.summary);

      choice.append(topBar, visual, optTitle, optDesc);
      choice.onclick = () => {
        draft[step.id] = opt.value;
        render();
      };
      grid.append(choice);
    });

    prevBtn.hidden = stepIndex === 0;
    const isLast = stepIndex === ONBOARDING_STEPS.length - 1;
    nextBtn.textContent = isLast ? '完成并应用偏好' : '下一步';
  }

  prevBtn.onclick = () => {
    if (stepIndex > 0) {
      stepIndex -= 1;
      render();
    }
  };
  nextBtn.onclick = () => {
    if (stepIndex < ONBOARDING_STEPS.length - 1) {
      stepIndex += 1;
      render();
    } else {
      commitAndClose({ useDefaults: false });
    }
  };
  skipBtn.onclick = () => commitAndClose({ useDefaults: true });
  closeBtn.onclick = () => commitAndClose({ useDefaults: true });

  function onKeyDown(ev) {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      commitAndClose({ useDefaults: true });
      return;
    }
    const step = ONBOARDING_STEPS[stepIndex];
    if (ev.key === '1' || ev.key === 'ArrowLeft') {
      draft[step.id] = step.options[0].value;
      render();
    } else if (ev.key === '2' || ev.key === 'ArrowRight') {
      draft[step.id] = step.options[1].value;
      render();
    } else if (ev.key === 'Enter' && ev.target === card) {
      ev.preventDefault();
      nextBtn.click();
    }
  }
  doc.addEventListener('keydown', onKeyDown);

  render();
  card.focus();

  activeModalHandle = {
    promise,
    focus: () => card.focus(),
    close: () => commitAndClose({ useDefaults: true }),
    summary: () => formatOnboardingSummary(draft),
  };

  return promise;
}
