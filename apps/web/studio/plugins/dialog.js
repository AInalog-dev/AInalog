// Single canonical plugin center: install, manage, run actions, review proposals and apply.
import {PLUGIN_RNL_VERSION} from './manifest.js';
import {renderResult} from './views.js';

const OUTPUT_LABELS = {proposal: '修改电路', report: '报告', annotations: '标注'};
const CATEGORY_LABELS = {generator: '生成', transformer: '变换', analyzer: '分析', layout: '布局', other: '其他'};

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function actionSummary(action) {
  const target = action.target?.selection === 'none'
    ? '不需要选择'
    : `${action.target?.selection === 'required' ? '必须选择' : '可选选择'} ${(action.target?.kinds || []).join(' / ') || '对象'}`;
  const outputs = (action.outputs || []).map((output) => OUTPUT_LABELS[output] || output).join('、');
  return `${target} · ${outputs}`;
}

export function createPluginCenter({doc = document, win = window, notify = () => {}, actions} = {}) {
  if (!actions) throw Error('插件中心缺少宿主回调。');

  const overlay = el(doc, 'div', 'cg-plugin-overlay');
  overlay.hidden = true;
  const panel = el(doc, 'section', 'cg-plugin-dialog');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', '插件');

  const header = el(doc, 'header', 'cg-plugin-header');
  const heading = el(doc, 'div', 'cg-plugin-heading');
  heading.append(el(doc, 'h2', '', '插件'));
  heading.append(el(doc, 'p', '', '安装、管理和运行电路插件。插件只能提出修改，由你确认后应用到原理图。'));
  const closeButton = el(doc, 'button', 'cg-plugin-close', '关闭');
  closeButton.type = 'button';
  header.append(heading, closeButton);

  const tabs = el(doc, 'nav', 'cg-plugin-tabs');
  const tabButtons = new Map();
  for (const [id, label] of [['installed', '已安装'], ['install', '安装插件'], ['guide', '开发指南']]) {
    const button = el(doc, 'button', 'cg-plugin-tab', label);
    button.type = 'button';
    button.dataset.tab = id;
    button.addEventListener('click', () => {
      if (runState) return;
      currentTab = id;
      renderTab();
    });
    tabButtons.set(id, button);
    tabs.append(button);
  }

  const body = el(doc, 'div', 'cg-plugin-body');
  const footer = el(doc, 'footer', 'cg-plugin-footer');
  footer.append(el(doc, 'span', '', '插件在隔离沙箱中运行，不能访问 DOM、网络或存储。'));
  panel.append(header, tabs, body, footer);
  overlay.append(panel);
  doc.body.append(overlay);

  let currentTab = 'installed';
  let records = [];
  let pendingPackage = null;
  let runState = null;
  let busy = false;

  function setTab(id) {
    currentTab = id;
    for (const [key, button] of tabButtons) {
      button.classList.toggle('is-active', key === id);
      button.setAttribute('aria-selected', String(key === id));
    }
    tabs.hidden = Boolean(runState);
  }

  function renderTab() {
    setTab(currentTab);
    body.replaceChildren();
    if (runState) {
      renderRun();
      return;
    }
    if (currentTab === 'installed') renderInstalled();
    else if (currentTab === 'install') renderInstall();
    else renderGuide();
  }

  async function refresh() {
    try {
      records = await actions.list();
    } catch (error) {
      notify(error?.message || '无法读取插件列表。', {kind: 'error'});
      records = [];
    }
    renderTab();
  }

  function emptyState(title, detail, actionLabel, onAction) {
    const box = el(doc, 'div', 'cg-plugin-empty');
    box.append(el(doc, 'h3', '', title));
    box.append(el(doc, 'p', '', detail));
    if (actionLabel) {
      const button = el(doc, 'button', 'cg-plugin-primary', actionLabel);
      button.type = 'button';
      button.addEventListener('click', onAction);
      box.append(button);
    }
    return box;
  }

  function renderInstalled() {
    if (!records.length) {
      body.append(emptyState(
        '还没有安装插件',
        '插件是带有 plugin.json 的 ZIP 包，安装前不会执行任何代码。',
        '安装第一个插件',
        () => { currentTab = 'install'; renderTab(); },
      ));
      return;
    }
    const list = el(doc, 'div', 'cg-plugin-list');
    for (const record of records) {
      const card = el(doc, 'article', 'cg-plugin-card');
      const cardHead = el(doc, 'div', 'cg-plugin-card-head');
      const title = el(doc, 'div', 'cg-plugin-card-title');
      title.append(el(doc, 'h3', '', record.manifest.name));
      title.append(el(doc, 'span', 'cg-plugin-version', `${record.manifest.version} · ${record.manifest.id}`));
      const badges = el(doc, 'div', 'cg-plugin-badges');
      for (const permission of record.manifest.permissions) badges.append(el(doc, 'span', 'cg-plugin-badge', permission));
      badges.append(el(doc, 'span', 'cg-plugin-badge is-muted', record.enabled ? '已启用' : '已停用'));
      cardHead.append(title, badges);
      card.append(cardHead);
      if (record.manifest.description) card.append(el(doc, 'p', 'cg-plugin-description', record.manifest.description));

      const actionsList = el(doc, 'div', 'cg-plugin-actions');
      for (const action of record.manifest.contributes.actions) {
        const row = el(doc, 'div', 'cg-plugin-action');
        const info = el(doc, 'div', 'cg-plugin-action-info');
        info.append(el(doc, 'strong', '', action.title));
        info.append(el(doc, 'span', '', `${CATEGORY_LABELS[action.category] || action.category} · ${actionSummary(action)}`));
        if (action.description) info.append(el(doc, 'small', '', action.description));
        const run = el(doc, 'button', 'cg-plugin-secondary', '运行');
        run.type = 'button';
        run.disabled = !record.enabled;
        run.addEventListener('click', () => openRun(record, action));
        row.append(info, run);
        actionsList.append(row);
      }
      card.append(actionsList);

      const cardFooter = el(doc, 'div', 'cg-plugin-card-footer');
      cardFooter.append(el(doc, 'code', 'cg-plugin-hash', `sha256 ${String(record.sha256 || '').slice(0, 16)}…`));
      const toggle = el(doc, 'button', 'cg-plugin-link', record.enabled ? '停用' : '启用');
      toggle.type = 'button';
      toggle.addEventListener('click', async () => {
        try {
          await actions.toggle(record.id, !record.enabled);
          await refresh();
        } catch (error) {
          notify(error?.message || '无法更新插件状态。', {kind: 'error'});
        }
      });
      const remove = el(doc, 'button', 'cg-plugin-link is-danger', '移除');
      remove.type = 'button';
      remove.addEventListener('click', async () => {
        if (!win.confirm(`移除插件「${record.manifest.name}」？`)) return;
        try {
          await actions.remove(record.id);
          await refresh();
        } catch (error) {
          notify(error?.message || '无法移除插件。', {kind: 'error'});
        }
      });
      cardFooter.append(toggle, remove);
      card.append(cardFooter);
      list.append(card);
    }
    body.append(list);
  }

  function renderInstall() {
    const intro = el(doc, 'div', 'cg-plugin-install');
    intro.append(el(doc, 'h3', '', '安装插件包'));
    intro.append(el(doc, 'p', '', '选择一个 .zip，里面包含 plugin.json、入口 JS 和可选的 README。安装只读取文件，不运行代码。'));

    const drop = el(doc, 'label', 'cg-plugin-drop');
    const input = el(doc, 'input');
    input.type = 'file';
    input.accept = '.zip,application/zip';
    input.hidden = true;
    drop.append(input);
    drop.append(el(doc, 'strong', '', '点击选择或拖入 ZIP'));
    drop.append(el(doc, 'span', '', `最大 ${formatBytes(2 * 1024 * 1024)}，解压后最大 2 MB。`));
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file) void inspectFile(file);
    });
    drop.addEventListener('dragover', (event) => {
      event.preventDefault();
      drop.classList.add('is-dragging');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('is-dragging'));
    drop.addEventListener('drop', (event) => {
      event.preventDefault();
      drop.classList.remove('is-dragging');
      const file = event.dataTransfer?.files?.[0];
      if (file) void inspectFile(file);
    });
    intro.append(drop);

    const status = el(doc, 'p', 'cg-plugin-status');
    intro.append(status);
    const trust = el(doc, 'div', 'cg-plugin-trust');
    intro.append(trust);
    body.append(intro);

    if (pendingPackage) renderTrust(trust);
  }

  async function inspectFile(file) {
    const status = body.querySelector('.cg-plugin-status');
    if (status) {
      status.className = 'cg-plugin-status';
      status.textContent = '正在检查插件包…';
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      pendingPackage = await actions.inspect(bytes);
      renderTab();
    } catch (error) {
      pendingPackage = null;
      if (status) {
        status.className = 'cg-plugin-status is-error';
        const errors = error?.errors?.length ? error.errors : [error?.message || '无法读取插件包。'];
        status.textContent = errors.join(' ');
      }
    }
  }

  function renderTrust(container) {
    container.replaceChildren();
    const manifest = pendingPackage.manifest;
    container.append(el(doc, 'h3', '', `确认安装：${manifest.name} ${manifest.version}`));
    const meta = el(doc, 'dl', 'cg-plugin-meta');
    for (const [label, value] of [
      ['标识', manifest.id],
      ['作者', manifest.author || '未填写'],
      ['许可', manifest.license || '未填写'],
      ['权限', manifest.permissions.join('、')],
      ['动作', manifest.contributes.actions.map((action) => action.title).join('、')],
      ['哈希', pendingPackage.sha256],
      ['文件', `${pendingPackage.files.length} 个，解压 ${formatBytes(pendingPackage.unpackedSize)}`],
    ]) {
      meta.append(el(doc, 'dt', '', label));
      meta.append(el(doc, 'dd', '', value));
    }
    container.append(meta);
    if (pendingPackage.readme) {
      const details = el(doc, 'details', 'cg-plugin-readme');
      details.append(el(doc, 'summary', '', '查看插件说明'));
      details.append(el(doc, 'pre', '', pendingPackage.readme));
      container.append(details);
    }
    const warning = el(doc, 'p', 'cg-plugin-warning');
    warning.textContent = '只安装你信任来源的插件。插件可以读取当前电路，并提交需要你确认的修改；它不能直接写网表。';
    container.append(warning);
    const install = el(doc, 'button', 'cg-plugin-primary', '安装');
    install.type = 'button';
    install.addEventListener('click', () => void installPending());
    container.append(install);
  }

  async function installPending() {
    if (!pendingPackage || busy) return;
    const duplicate = records.some((record) => record.id === pendingPackage.manifest.id);
    if (duplicate && !win.confirm(`已安装 ${pendingPackage.manifest.id}，替换为新版本？`)) return;
    busy = true;
    try {
      await actions.install(pendingPackage);
      notify(`已安装 ${pendingPackage.manifest.name}。`, {kind: 'success'});
      pendingPackage = null;
      currentTab = 'installed';
      await refresh();
    } catch (error) {
      notify(error?.message || '无法安装插件。', {kind: 'error'});
    } finally {
      busy = false;
    }
  }

  function renderGuide() {
    const guide = el(doc, 'div', 'cg-plugin-guide');
    guide.append(el(doc, 'h3', '', '写一个电路插件'));
    guide.append(el(doc, 'p', '', '插件是一个 ZIP 包，根目录有 plugin.json 和入口 JS。入口导出 actions 对象，每个 action 是 async (context, options) => result。'));
    const manifest = el(doc, 'pre', 'cg-plugin-code');
    manifest.textContent = JSON.stringify({
      id: 'com.example.my-plugin',
      name: '我的插件',
      version: '1.0.0',
      apiVersion: '1.0',
      rnl: PLUGIN_RNL_VERSION,
      entry: 'main.js',
      permissions: ['read:circuit', 'propose:edit'],
      contributes: {
        actions: [{
          id: 'generate',
          title: '生成电路',
          category: 'generator',
          target: {selection: 'required', kinds: ['instance']},
          outputs: ['proposal'],
          placement: 'host',
        }],
      },
    }, null, 2);
    guide.append(manifest);
    const code = el(doc, 'pre', 'cg-plugin-code');
    code.textContent = `export const actions = {
  async generate(context, options) {
    return {
      summary: '给选中的器件加一个电容',
      proposal: {operations: [{
        op: 'instance.add',
        instance: {
          name: 'CC1', model: 'capacitor',
          nodes: [context.selection.name, '0'],
          params: {c: '1p'},
        },
      }]},
    };
  },
};`;
    guide.append(code);
    const note = el(doc, 'ul', 'cg-plugin-guide-list');
    for (const text of [
      `context.document.instances / nets / selection 是只读快照；RNL 语言默认 ${PLUGIN_RNL_VERSION}（兼容 0.3）。`,
      'proposal.operations 支持 instance.add / update / remove / place 和 rnl.add，由宿主原子应用。',
      '缺少 x/y 时由宿主自动摆放；placement: "plugin" 时插件必须给出坐标。',
      '插件在 sandbox iframe 中运行，不能访问 DOM、网络、存储；超时由宿主终止。',
      'report 和 annotations 只读，适合检查器；需要改电路的 action 必须声明 propose:edit。',
    ]) note.append(el(doc, 'li', '', text));
    guide.append(note);
    body.append(guide);
  }

  function openRun(record, action) {
    runState = {record, action, result: null, preview: null, logs: [], busy: false, applied: false};
    renderTab();
  }

  function renderRun() {
    const state = runState;
    const back = el(doc, 'button', 'cg-plugin-link', '← 返回插件列表');
    back.type = 'button';
    back.addEventListener('click', () => {
      if (state.busy) return;
      runState = null;
      renderTab();
    });
    body.append(back);

    const head = el(doc, 'div', 'cg-plugin-run-head');
    head.append(el(doc, 'h3', '', state.action.title));
    head.append(el(doc, 'p', '', `${state.record.manifest.name} · ${state.action.description || actionSummary(state.action)}`));
    body.append(head);

    const form = el(doc, 'form', 'cg-plugin-form');
    form.addEventListener('submit', (event) => event.preventDefault());
    const optionInputs = new Map();
    for (const option of state.action.options || []) {
      const field = el(doc, 'label', 'cg-plugin-field');
      field.append(el(doc, 'span', '', option.label || option.id));
      let input;
      if (option.type === 'boolean') {
        input = el(doc, 'input');
        input.type = 'checkbox';
        input.checked = Boolean(option.default);
      } else if (option.type === 'enum') {
        input = el(doc, 'select');
        for (const value of option.values) {
          const choice = el(doc, 'option', '', value);
          choice.value = value;
          if (value === option.default) choice.selected = true;
          input.append(choice);
        }
      } else {
        input = el(doc, 'input');
        input.type = option.type === 'number' ? 'number' : 'text';
        input.value = String(option.default ?? '');
        if (option.type === 'number') {
          if (option.min !== undefined) input.min = String(option.min);
          if (option.max !== undefined) input.max = String(option.max);
          if (option.step !== undefined) input.step = String(option.step);
        }
      }
      input.name = option.id;
      if (option.description) field.title = option.description;
      field.append(input);
      optionInputs.set(option.id, {option, input});
      form.append(field);
    }
    if (!(state.action.options || []).length) form.append(el(doc, 'p', 'cg-plugin-muted', '这个 action 不需要参数。'));
    const runButton = el(doc, 'button', 'cg-plugin-primary', '运行');
    runButton.type = 'submit';
    runButton.addEventListener('click', () => void executeRun(optionInputs));
    form.append(runButton);
    body.append(form);

    const status = el(doc, 'p', 'cg-plugin-status');
    status.setAttribute('role', 'status');
    body.append(status);
    const log = el(doc, 'pre', 'cg-plugin-log');
    log.hidden = true;
    body.append(log);
    const resultHost = el(doc, 'div', 'cg-plugin-run-result');
    body.append(resultHost);

    if (state.result) {
      status.textContent = state.applied
        ? '已应用到原理图。可用撤销恢复。'
        : state.preview?.proposal
          ? '预览已生成。确认下面的网表变化后，点击“应用到原理图”写入。'
          : '插件运行完成。';
      status.className = 'cg-plugin-status is-success';
      if (state.preview?.proposal) {
        const applyBar = el(doc, 'div', 'cg-plugin-applybar');
        const copy = el(doc, 'div', 'cg-plugin-applycopy');
        copy.append(el(doc, 'strong', '', state.applied ? '修改已应用' : '确认修改'));
        copy.append(el(doc, 'span', '', state.preview.validationError
          ? '候选网表未通过校验，暂时不能应用。'
          : '插件只生成预览；写入后可用撤销恢复。'));
        applyBar.append(copy);
        const apply = el(doc, 'button', 'cg-plugin-primary', state.applied ? '已应用' : '应用到原理图');
        apply.type = 'button';
        apply.disabled = state.applied || Boolean(state.preview.validationError);
        apply.addEventListener('click', async () => {
          if (busy) return;
          busy = true;
          apply.disabled = true;
          try {
            await actions.apply(state.preview);
            state.applied = true;
            notify('插件修改已应用，可用撤销恢复。', {kind: 'success'});
            renderTab();
          } catch (error) {
            apply.disabled = false;
            status.className = 'cg-plugin-status is-error';
            status.textContent = error?.message || '无法应用插件修改。';
          } finally {
            busy = false;
          }
        });
        applyBar.append(apply);
        resultHost.append(applyBar);
      }
      resultHost.append(renderResult(doc, {result: state.result, preview: state.preview}));
    }
  }

  function collectOptions(optionInputs) {
    const options = {};
    for (const [id, {option, input}] of optionInputs) {
      if (option.type === 'boolean') options[id] = input.checked;
      else if (option.type === 'number') options[id] = input.value === '' ? option.default : Number(input.value);
      else options[id] = input.value;
    }
    return options;
  }

  async function executeRun(optionInputs) {
    if (!runState || runState.busy) return;
    const state = runState;
    state.busy = true;
    const status = body.querySelector('.cg-plugin-status');
    const log = body.querySelector('.cg-plugin-log');
    if (status) {
      status.className = 'cg-plugin-status';
      status.textContent = '插件运行中…';
    }
    if (log) {
      log.hidden = false;
      log.textContent = '';
    }
    const onLog = ({level, text}) => {
      state.logs.push(`[${level}] ${text}`);
      if (log) log.textContent = state.logs.slice(-80).join('\n');
    };
    try {
      const {result, preview} = await actions.run({
        record: state.record,
        action: state.action,
        options: collectOptions(optionInputs),
        onLog,
      });
      state.result = result;
      state.preview = preview;
      state.busy = false;
      renderTab();
    } catch (error) {
      state.busy = false;
      if (status) {
        status.className = 'cg-plugin-status is-error';
        status.textContent = error?.message || '插件运行失败。';
      }
      notify(error?.message || '插件运行失败。', {kind: 'error'});
    }
  }

  function open() {
    overlay.hidden = false;
    runState = null;
    pendingPackage = null;
    currentTab = 'installed';
    void refresh();
    closeButton.focus();
  }

  function close() {
    if (busy || runState?.busy) return;
    overlay.hidden = true;
    runState = null;
    pendingPackage = null;
  }

  closeButton.addEventListener('click', close);
  overlay.addEventListener('pointerdown', (event) => {
    if (event.target === overlay) close();
  });
  const onKeyDown = (event) => {
    if (event.key === 'Escape' && !overlay.hidden) close();
  };
  doc.addEventListener('keydown', onKeyDown);

  return {
    open,
    close,
    async refresh() {
      if (!overlay.hidden) await refresh();
    },
    destroy() {
      doc.removeEventListener('keydown', onKeyDown);
      overlay.remove();
    },
  };
}
