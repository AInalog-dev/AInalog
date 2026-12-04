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
    stepLabel: 'Agent 入口',
    title: '你更习惯在哪里使用 AI Agent？',
    subtitle: '决定默认启用的 Agent 连接协议，后续可随时在 AI 面板顶栏一键切换。',
    options: Object.freeze([
      Object.freeze({
        value: 'acp',
        badge: 'ACP · 网页端',
        recommended: true,
        title: '在网页端直接使用 Agent',
        summary: '通过 ACP 协议在 AInalog 网页内直接对话，自动挂载原理图、仿真与波形协同工具。',
        points: Object.freeze([
          '开箱即用，无需切换外部终端或 IDE',
          '实时驱动原理图高亮、仿真与波形联动',
        ]),
        illustration: 'agent-acp',
      }),
      Object.freeze({
        value: 'mcp',
        badge: 'MCP · 客户端',
        recommended: false,
        title: '在外部 Agent 客户端使用',
        summary: '通过 MCP 协议将本机工作台暴露给 Codex、Claude Code、Cursor 等你熟悉的客户端。',
        points: Object.freeze([
          '保留你现有的终端 / IDE 工作流与快捷键',
          '一键复制本机 MCP 端点配置即可接入',
        ]),
        illustration: 'agent-mcp',
      }),
    ]),
  }),
  Object.freeze({
    id: 'workspaceStart',
    stepLabel: '默认窗口',
    title: '新建项目或电路时，你希望默认打开哪些窗口？',
    subtitle: '决定工作台初始排布与新建电路时的默认视图，随时可拖拽或从「窗口」菜单调整。',
    options: Object.freeze([
      Object.freeze({
        value: 'agent-first',
        badge: 'AI 调度',
        recommended: false,
        title: '从单独的 Agent 窗口开始',
        summary: '每次新建项目先聚焦于单个 Agent 对话窗，由 Agent 按需自动打开原理图、仿真与波形窗口。',
        points: Object.freeze([
          '界面极简专注，从自然语言需求直接起步',
          'Agent 自动调度并展开所需视图面板',
        ]),
        illustration: 'layout-agent-first',
      }),
      Object.freeze({
        value: 'full-workbench',
        badge: '全功能工作台',
        recommended: true,
        title: '同时打开原理图、波形、仿真与 Agent',
        summary: '每次进入或新建电路时，四窗并行就绪，一眼掌握电路拓扑、仿真状态、波形与 AI 建议。',
        points: Object.freeze([
          '经典模拟 IC 设计工作台排布',
          '适合边看图边调参、随时点选探针看波形',
        ]),
        illustration: 'layout-full-workbench',
      }),
    ]),
  }),
  Object.freeze({
    id: 'remoteMode',
    stepLabel: '远端服务器',
    title: '你希望如何连接远端仿真服务器？',
    subtitle: '决定远端仿真与夜间值守的默认接入方式，随时可在顶栏「连接本机」中修改。',
    options: Object.freeze([
      Object.freeze({
        value: 'ssh',
        badge: '本机 SSH',
        recommended: false,
        title: '通过本机 SSH 直连服务器',
        summary: '复用本机 ~/.ssh 配置直接连接远端服务器，零远端部署门槛；但本机关机或休眠时连接会断开。',
        points: Object.freeze([
          '无需在远端常驻守护进程，即配即用',
          '适合白天交互式调试与短时仿真',
        ]),
        illustration: 'remote-ssh',
      }),
      Object.freeze({
        value: 'spiceowl-server',
        badge: '夜间值守',
        recommended: true,
        title: '在远端运行 spiceowl-server',
        summary: '在远端服务器常驻 spiceowl-server 守护服务，本机关机合盖也不中断，实现真正的夜间值守。',
        points: Object.freeze([
          '长时仿真与 Agent 迭代 24 小时后台续跑',
          '次日打开浏览器即可无缝重连查看结果',
        ]),
        illustration: 'remote-spiceowl-server',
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

      const list = createEl(doc, 'ul', 'cg-onb-points');
      for (const pt of opt.points) {
        list.append(createEl(doc, 'li', '', pt));
      }

      choice.append(topBar, visual, optTitle, optDesc, list);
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
