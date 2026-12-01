// Agent chooser + ACP/MCP dual-mode setup for the local CircuitGit workbench.
// Pure DOM construction (no innerHTML) so browser security and Node DOM fixtures both hold.
const record = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value, fallback = '') => typeof value === 'string' && value.length <= 2000 ? value : fallback;
const list = value => Array.isArray(value) ? value : [];

const KINDS = ['gemini', 'codex', 'claude', 'dsh', 'cursor', 'opencode', 'kimi', 'acp', 'antigravity'];
const EXECUTABLE_LABEL = {
  gemini: 'Gemini / Antigravity 程序（agy / gemini）',
  codex: 'Codex 程序（可执行文件）',
  claude: 'Claude Code 程序（claude / claude-agent-acp）',
  dsh: 'DeepSeek Harness 程序',
  cursor: 'Cursor Agent 程序（cursor-agent / agent）',
  opencode: 'OpenCode 程序（opencode）',
  kimi: 'Kimi Code 程序（kimi）',
  acp: 'ACP agent 程序',
};

function view(value) {
  if (!record(value) || value.schema !== 'circuitgit.agent-settings.v1') throw new Error('Invalid agent settings');
  const agent = record(value.agent) ? value.agent : {};
  return {
    clientConfig: text(value.client_config),
    configured: value.configured === true,
    active: value.active === true,
    kind: KINDS.includes(agent.kind) ? agent.kind : 'codex',
    codexBin: text(agent.codex_bin),
    acpBin: text(agent.acp_bin),
    profile: text(agent.acp_profile),
    args: list(agent.acp_args).map(item => text(item)).filter(Boolean),
    mcp: record(agent.mcp_connection) ? agent.mcp_connection : null,
    catalog: list(value.catalog).filter(record).map(item => ({
      kind: KINDS.includes(item.kind) ? item.kind : 'acp',
      label: text(item.label, item.kind),
      summary: text(item.summary),
      supported: item.supported === true,
      executable: text(item.executable),
      discovery: text(item.discovery, 'none'),
      installed: item.installed === true,
      displayCommand: text(item.display_command),
      reason: text(item.reason),
    })),
  };
}

function probeView(value) {
  if (!record(value) || value.schema !== 'ic.ai.agent-probe.v1') throw new Error('Invalid probe result');
  const agent = record(value.agent) ? value.agent : {};
  const details = record(value.details) ? value.details : {};
  const options = list(details.config_options).filter(record).map(option => ({
    id: text(option.id), name: text(option.name, text(option.id)), current: text(option.current),
    choices: list(option.choices).filter(record).map(choice => ({value: text(choice.value), label: text(choice.label, text(choice.value))})),
  }));
  return {
    status: ['ready', 'missing', 'failed'].includes(value.status) ? value.status : 'failed',
    transport: text(value.transport),
    name: text(agent.name),
    version: text(agent.version),
    executable: text(value.executable),
    reason: text(value.reason),
    source: text(details.source),
    inference: details.inference_verified === true,
    options,
  };
}

function optionValue(option) {
  const raw = text(option.current);
  if (!raw) return '未知';
  const known = option.choices.find(choice => choice.value === raw);
  if (known) return known.label;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.join(' / ') : String(parsed);
  } catch { return raw; }
}

export function mountAgentSettings(root, {request, onApplied} = {}) {
  const document = root.ownerDocument;
  const make = (tag, value = '', className = '') => {
    const node = document.createElement(tag);
    if (value) node.textContent = value;
    if (className) node.className = className;
    return node;
  };
  const field = (label, input, hint) => {
    const wrap = make('label', '', 'ic-agent-settings-field');
    wrap.append(make('span', label), input);
    if (hint) wrap.append(make('small', hint, 'ic-agent-connections-hint'));
    return wrap;
  };

  root.className = 'ic-agent-settings';
  const header = make('div', '', 'ic-agent-settings-header');
  const reload = make('button', '重新读取'); reload.type = 'button';
  header.append(make('h3', '选择智能体'), reload);
  const current = make('p', '正在读取…', 'ic-agent-connections-hint');
  const kind = make('select'); kind.setAttribute('aria-label', '要使用的智能体');
  const summary = make('p', '', 'ic-agent-connections-hint');

  // Dual-mode segmented switch: ACP (in-browser chat) vs MCP (mount into original client)
  const protoBar = make('div', '', 'ic-agent-proto-switch');
  const protoAcp = make('button', 'ACP · 网页对话', 'ic-agent-proto-btn is-active');
  protoAcp.type = 'button';
  const protoMcp = make('button', 'MCP · 接入原客户端', 'ic-agent-proto-btn');
  protoMcp.type = 'button';
  protoBar.append(protoAcp, protoMcp);

  // ACP / Codex in-browser configuration panel
  const acpPane = make('div', '', 'ic-agent-acp-pane');
  const executable = make('input'); executable.type = 'text'; executable.spellcheck = false;
  executable.setAttribute('placeholder', '留空则自动查找本机安装');
  const profile = make('input'); profile.type = 'text'; profile.spellcheck = false; profile.placeholder = 'acp';
  const args = make('input'); args.type = 'text'; args.spellcheck = false; args.placeholder = '可选，空格分隔';
  const mcpPython = make('input'); mcpPython.type = 'text'; mcpPython.spellcheck = false;
  const mcpServer = make('input'); mcpServer.type = 'text'; mcpServer.spellcheck = false;
  const mcpConfig = make('input'); mcpConfig.type = 'text'; mcpConfig.spellcheck = false;
  const executableField = field('可执行文件', executable, '必须写绝对路径；留空则由后端自动查找本机安装与 PATH。');
  const profileField = field('启动 profile', profile, 'DeepSeek Harness 使用 acp；其他自定义 ACP agent 按需填写。');
  const argsField = field('附加参数', args, '可留空。');
  const mcp = make('details', '', 'ic-agent-settings-mcp');
  mcp.append(make('summary', '电路工具（自定义 stdio MCP，可选）'));
  mcp.append(
    field('Python', mcpPython, '运行 apps/mcp/server.py 的解释器绝对路径。'),
    field('MCP 服务脚本', mcpServer, '通常是仓库里的 apps/mcp/server.py。'),
    field('客户端配置', mcpConfig, 'MCP 服务读取的 JSON 配置绝对路径。'),
    make('p', '支持 HTTP MCP 的 ACP 客户端默认会自动挂载本地 /mcp 读工具；如需完整 stdio 审批通道可在此显式填写三项。', 'ic-agent-connections-hint'),
  );
  const actions = make('div', '', 'ic-agent-connections-toolbar');
  const check = make('button', '检查这个 agent'); check.type = 'button';
  const save = make('button', '保存并切换'); save.type = 'button';
  actions.append(check, save);
  const result = make('div', '', 'ic-agent-settings-result');
  acpPane.append(executableField, profileField, argsField, mcp, actions, result);

  // MCP external-client one-click setup + browser UI launch panel
  const mcpPane = make('div', '', 'ic-agent-mcp-pane');
  mcpPane.hidden = true;
  const mcpHead = make('div', '', 'ic-agent-mcp-head');
  const mcpTitle = make('strong', '🔌 CircuitGit 本地 MCP 网关');
  const mcpBadge = make('span', '待配置', 'ic-agent-mcp-badge');
  mcpHead.append(mcpTitle, mcpBadge);
  const mcpEndpoint = make('p', '正在读取本地 MCP 网关状态…', 'ic-agent-connections-hint');
  const mcpActions = make('div', '', 'ic-agent-connections-toolbar');
  const mcpInstallBtn = make('button', '⚡ 一键写入 MCP 配置', 'ic-agent-btn-primary'); mcpInstallBtn.type = 'button';
  const mcpUninstallBtn = make('button', '移除'); mcpUninstallBtn.type = 'button';
  const mcpCopyConfigBtn = make('button', '📋 复制配置'); mcpCopyConfigBtn.type = 'button';
  const mcpCopyCliBtn = make('button', '📋 复制 CLI 命令'); mcpCopyCliBtn.type = 'button';
  mcpActions.append(mcpInstallBtn, mcpUninstallBtn, mcpCopyConfigBtn, mcpCopyCliBtn);

  const mcpUiBox = make('div', '', 'ic-agent-mcp-ui-box');
  const openUiLabel = make('label', '', 'ic-agent-mcp-check');
  const openUiCheck = make('input'); openUiCheck.type = 'checkbox'; openUiCheck.checked = true;
  openUiLabel.append(openUiCheck, make('span', '一键在 Agent 内打开 CircuitGit 浏览器界面（circuitgit_open_ui）'));
  const openUiHint = make('p', '', 'ic-agent-connections-hint');
  const mcpUiActions = make('div', '', 'ic-agent-connections-toolbar');
  const mcpLaunchAppBtn = make('button', '🚀 打开客户端', 'ic-agent-btn-primary'); mcpLaunchAppBtn.type = 'button';
  const mcpCopyPromptBtn = make('button', '📋 复制「在 Agent 内打开界面」指令'); mcpCopyPromptBtn.type = 'button';
  const mcpTestUiBtn = make('button', '🌐 测试唤起浏览器界面'); mcpTestUiBtn.type = 'button';
  mcpUiActions.append(mcpLaunchAppBtn, mcpCopyPromptBtn, mcpTestUiBtn);
  mcpUiBox.append(openUiLabel, openUiHint, mcpUiActions);

  const mcpSnippetDetails = make('details', '', 'ic-agent-settings-mcp');
  const mcpSnippetSummary = make('summary', '配置文件路径 · 展开查看配置片段与开场指令');
  const mcpSnippetPre = make('pre', '', 'ic-agent-mcp-pre');
  const mcpCliPre = make('pre', '', 'ic-agent-mcp-pre');
  const mcpPromptPre = make('pre', '', 'ic-agent-mcp-pre');
  mcpSnippetDetails.append(mcpSnippetSummary, mcpSnippetPre, mcpCliPre, mcpPromptPre);
  mcpPane.append(mcpHead, mcpEndpoint, mcpActions, mcpUiBox, mcpSnippetDetails);

  const notice = make('p', '', 'ic-agent-settings-notice'); notice.setAttribute('role', 'status');
  root.append(header, current, kind, summary, protoBar, acpPane, mcpPane, notice);

  let state = null;
  let mcpSetup = null;
  let mcpLoaded = false;
  let mode = 'acp';
  let openUiInAgent = true;
  let busy = '';
  let destroyed = false;

  async function copyClipboard(value, okMsg) {
    try {
      const clipboard = document.defaultView?.navigator?.clipboard;
      if (typeof clipboard?.writeText !== 'function') throw new Error('unavailable');
      await clipboard.writeText(value);
      if (!destroyed) notice.textContent = okMsg;
      return true;
    } catch {
      if (!destroyed) notice.textContent = '浏览器未允许自动复制，请展开下方配置片段手动复制。';
      return false;
    }
  }

  function currentClient() {
    if (!mcpSetup || !record(mcpSetup.clients)) return null;
    const bid = kind.value === 'antigravity' ? 'gemini' : kind.value;
    return mcpSetup.clients[bid] || null;
  }

  function activeStarterPrompt(client) {
    if (openUiInAgent && client?.starter_prompt) return client.starter_prompt;
    return '请通过 circuitgit MCP 工具调用 ic_projects 读取当前电路项目与分支状态。';
  }

  function selection() {
    const body = {kind: kind.value};
    if (kind.value === 'codex') {
      if (executable.value.trim()) body.codex_bin = executable.value.trim();
    } else {
      if (executable.value.trim()) body.acp_bin = executable.value.trim();
      if (kind.value === 'dsh' || kind.value === 'acp') {
        body.acp_profile = profile.value.trim() || 'acp';
      }
      body.acp_args = args.value.split(/\s+/).filter(Boolean);
    }
    const triple = [mcpPython.value.trim(), mcpServer.value.trim(), mcpConfig.value.trim()];
    if (triple.every(Boolean)) body.mcp_connection = {python: triple[0], server: triple[1], config: triple[2]};
    return body;
  }

  function missingExecutable() {
    if (kind.value !== 'acp' || executable.value.trim()) return '';
    return '其他 ACP agent 需要填写可执行文件的绝对路径。';
  }

  function renderMcp() {
    const entry = state?.catalog.find(item => item.kind === kind.value);
    const label = (entry?.label || kind.value).replace(/（[^）]*）|\([^)]*\)/g, '').trim() || kind.value;
    mcpTitle.textContent = `🔌 CircuitGit 本地 MCP 网关（${label}）`;
    if (!mcpSetup) {
      mcpBadge.textContent = '读取中…';
      mcpBadge.className = 'ic-agent-mcp-badge';
      mcpEndpoint.textContent = mcpLoaded ? '本地 MCP 网关未启用。' : '正在读取本地 MCP 网关与客户端配置状态…';
      mcpInstallBtn.hidden = true;
      mcpUninstallBtn.hidden = true;
      mcpCopyConfigBtn.disabled = true;
      mcpCopyCliBtn.hidden = true;
      mcpLaunchAppBtn.hidden = true;
      mcpCopyPromptBtn.disabled = true;
      mcpSnippetDetails.hidden = true;
      return;
    }
    const client = currentClient();
    mcpEndpoint.textContent = `端点 ${mcpSetup.mcp_url} · ${Number(mcpSetup.tool_count || 0)} 个只读/界面工具 · 不绕过人工审批`;
    if (!client) {
      mcpBadge.textContent = '手动配置';
      mcpBadge.className = 'ic-agent-mcp-badge';
      mcpInstallBtn.hidden = true;
      mcpUninstallBtn.hidden = true;
      mcpCopyConfigBtn.disabled = false;
      mcpCopyCliBtn.hidden = true;
      mcpLaunchAppBtn.hidden = true;
      mcpCopyPromptBtn.disabled = false;
      openUiHint.textContent = `自定义客户端可直接连接 Streamable HTTP 端点 ${mcpSetup.mcp_url}，调用 circuitgit_open_ui 唤起浏览器工作台。`;
      mcpSnippetDetails.hidden = false;
      mcpSnippetSummary.textContent = '展开查看通用 Streamable HTTP MCP 配置';
      const fallbackCfg = Object.values(mcpSetup.clients || {})[0];
      mcpSnippetPre.textContent = fallbackCfg ? fallbackCfg.config_snippet : mcpSetup.mcp_url;
      mcpCliPre.hidden = true;
      mcpPromptPre.textContent = activeStarterPrompt(fallbackCfg);
      return;
    }
    mcpBadge.textContent = client.configured ? '已写入配置 ✓' : '待配置';
    mcpBadge.className = client.configured ? 'ic-agent-mcp-badge is-ok' : 'ic-agent-mcp-badge';
    mcpInstallBtn.hidden = !client.can_install;
    mcpInstallBtn.disabled = Boolean(busy);
    mcpInstallBtn.textContent = busy === 'mcp-install'
      ? '正在写入…'
      : (client.configured ? `🔄 更新 ${label} MCP 配置` : `⚡ 一键写入 ${label} MCP 配置`);
    mcpUninstallBtn.hidden = !(client.can_install && client.configured);
    mcpUninstallBtn.disabled = Boolean(busy);
    mcpCopyConfigBtn.disabled = false;
    mcpCopyCliBtn.hidden = !client.cli_snippet;
    mcpLaunchAppBtn.hidden = !client.can_launch_app;
    mcpLaunchAppBtn.disabled = Boolean(busy);
    mcpLaunchAppBtn.textContent = `🚀 打开 ${client.desktop_app_name || label}`;
    mcpCopyPromptBtn.disabled = false;
    mcpTestUiBtn.disabled = Boolean(busy);
    openUiHint.textContent = client.inline_preview_hint || '勾选后，发送下方开场指令即可联动打开 CircuitGit 浏览器界面。';
    mcpSnippetDetails.hidden = false;
    mcpSnippetSummary.textContent = `配置文件路径 ${client.config_path} · 展开查看配置片段与开场指令`;
    mcpSnippetPre.textContent = client.config_snippet || '';
    mcpCliPre.hidden = !client.cli_snippet;
    mcpCliPre.textContent = client.cli_snippet || '';
    mcpPromptPre.textContent = activeStarterPrompt(client);
  }

  function render() {
    if (!state) return;
    const entry = state.catalog.find(item => item.kind === kind.value);
    const unsupported = entry ? !entry.supported : false;
    reload.disabled = Boolean(busy);
    protoAcp.className = mode === 'acp' ? 'ic-agent-proto-btn is-active' : 'ic-agent-proto-btn';
    protoMcp.className = mode === 'mcp' ? 'ic-agent-proto-btn is-active' : 'ic-agent-proto-btn';
    protoAcp.setAttribute('aria-pressed', String(mode === 'acp'));
    protoMcp.setAttribute('aria-pressed', String(mode === 'mcp'));
    acpPane.hidden = mode !== 'acp';
    mcpPane.hidden = mode !== 'mcp';

    check.disabled = Boolean(busy) || unsupported;
    save.disabled = Boolean(busy) || unsupported;
    const cmdInfo = entry?.installed && entry?.displayCommand ? ` · 已检测到：${entry.displayCommand}` : '';
    summary.textContent = entry ? ((entry.supported ? entry.summary : entry.reason || entry.summary) + cmdInfo) : '';
    const acp = kind.value !== 'codex' && !unsupported;
    executableField.hidden = unsupported;
    executableField.children[0].textContent = EXECUTABLE_LABEL[kind.value] || '可执行文件';
    profileField.hidden = !(kind.value === 'dsh' || kind.value === 'acp');
    argsField.hidden = !acp;
    mcp.hidden = unsupported;
    current.textContent = state.configured
      ? `当前：${state.active ? '已启用' : '已保存但未启用'} · ${state.catalog.find(item => item.kind === state.kind)?.label || state.kind} · ${state.clientConfig}`
      : '尚未配置智能体；保存后网关会立即加载，或切换到「MCP · 接入原客户端」一键连接。';
    check.textContent = busy === 'probe' ? '正在检查…' : '检查这个 agent';
    save.textContent = busy === 'save' ? '正在保存…' : '保存并切换';
    if (mode === 'mcp') renderMcp();
    if (typeof onApplied === 'function') onApplied(kind.value, mode);
  }

  function fill(next) {
    state = next;
    const entry = state.catalog.find(item => item.kind === state.kind);
    const known = state.catalog.filter(item => item.supported);
    kind.replaceChildren();
    for (const item of [...known, ...state.catalog.filter(item => !item.supported)]) {
      const prefix = item.installed ? '✓ ' : '';
      const option = make('option', item.supported ? `${prefix}${item.label}` : `${item.label}（未支持）`);
      option.value = item.kind;
      option.disabled = !item.supported;
      kind.append(option);
    }
    kind.value = state.catalog.some(item => item.kind === state.kind) ? state.kind : (entry ? entry.kind : 'codex');
    executable.value = state.kind === 'codex' ? state.codexBin : state.acpBin;
    profile.value = state.profile || 'acp';
    args.value = state.args.join(' ');
    const connection = record(state.mcp) ? state.mcp : {};
    mcpPython.value = text(connection.python);
    mcpServer.value = text(connection.server);
    mcpConfig.value = text(connection.config) || text(connection.settings);
    render();
  }

  function showProbe(value) {
    result.replaceChildren();
    const line = make('p');
    if (value.status === 'ready') {
      line.textContent = `已连上 ${value.name || 'agent'}${value.version ? ' ' + value.version : ''}（${value.transport}）。`;
      line.className = 'ic-agent-settings-ok';
      result.append(line, make('p', '这只是握手：没有发送模型消息，不代表模型一定会回答。', 'ic-agent-connections-hint'));
    } else {
      line.textContent = value.status === 'missing'
        ? `没有找到可用的程序：${value.reason || '未知原因'}`
        : `检查失败：${value.reason || '未知原因'}`;
      line.className = 'ic-agent-settings-bad';
      result.append(line);
    }
    if (value.executable) result.append(make('p', `程序：${value.executable}`, 'ic-agent-connections-hint'));
    for (const option of value.options) {
      const row = make('p');
      row.textContent = `${option.name}：当前 ${optionValue(option)}${option.choices.length ? ' · 可选 ' + option.choices.slice(0, 8).map(choice => choice.label).join('、') : ''}`;
      row.className = 'ic-agent-connections-hint';
      result.append(row);
    }
  }

  async function loadMcpSetup(force = false) {
    if (destroyed || (mcpLoaded && !force)) return;
    if (typeof request !== 'function') return;
    try {
      const value = await request('/mcp/status', {timeout: 15000});
      if (!destroyed && record(value) && value.schema === 'circuitgit.mcp-setup.v1') {
        mcpSetup = value;
        mcpLoaded = true;
        render();
      }
    } catch (error) {
      if (!destroyed) {
        mcpLoaded = true;
        notice.textContent = `读取本地 MCP 状态失败：${error.message || '未知错误'}`;
        render();
      }
    }
  }

  async function probe() {
    if (busy || destroyed) return;
    const blocked = missingExecutable();
    if (blocked) { notice.textContent = blocked; return; }
    busy = 'probe'; notice.textContent = ''; render();
    try {
      if (typeof request !== 'function') throw new Error('工作台网关不可用。');
      const value = await request('/agents/probe', {method: 'POST', body: selection(), timeout: 90000});
      if (!destroyed) showProbe(probeView(value));
    } catch (error) {
      if (!destroyed) { result.replaceChildren(); notice.textContent = `检查没有完成：${error.message || '未知错误'}`; }
    } finally {
      busy = ''; if (!destroyed) render();
    }
  }

  async function commit() {
    if (busy || destroyed) return;
    const blocked = missingExecutable();
    if (blocked) { notice.textContent = blocked; return; }
    busy = 'save'; notice.textContent = ''; render();
    try {
      if (typeof request !== 'function') throw new Error('工作台网关不可用。');
      const value = await request('/agents', {method: 'POST', body: selection(), timeout: 60000});
      if (!destroyed) {
        const next = view(value);
        fill(next);
        notice.textContent = '已保存并切换；下面的本机发现会随之刷新。';
        result.replaceChildren();
      }
    } catch (error) {
      if (!destroyed) notice.textContent = `保存失败：${error.message || '未知错误'}`;
    } finally {
      busy = ''; if (!destroyed) render();
    }
  }

  async function installMcp() {
    const client = currentClient();
    if (busy || destroyed || !client?.can_install) return;
    busy = 'mcp-install'; notice.textContent = ''; render();
    try {
      const res = await request('/mcp/install', {method: 'POST', body: {backend: client.id}, timeout: 30000});
      if (!destroyed) {
        if (record(res?.setup)) mcpSetup = res.setup;
        const bak = res?.backup_file ? `（已自动备份原文件为 ${res.backup_file}）` : '';
        notice.textContent = `✅ 已写入 ${res?.config_path || client.config_path}${bak}！`;
      }
    } catch (error) {
      if (!destroyed) notice.textContent = `写入 MCP 配置失败：${error.message || '未知错误'}`;
    } finally {
      busy = ''; if (!destroyed) render();
    }
  }

  async function uninstallMcp() {
    const client = currentClient();
    if (busy || destroyed || !client?.can_install) return;
    busy = 'mcp-uninstall'; notice.textContent = ''; render();
    try {
      const res = await request('/mcp/uninstall', {method: 'POST', body: {backend: client.id}, timeout: 30000});
      if (!destroyed) {
        if (record(res?.setup)) mcpSetup = res.setup;
        notice.textContent = res?.removed ? `已从 ${res.config_path} 移除 CircuitGit MCP 条目。` : '配置文件中未找到 CircuitGit 条目。';
      }
    } catch (error) {
      if (!destroyed) notice.textContent = `移除 MCP 配置失败：${error.message || '未知错误'}`;
    } finally {
      busy = ''; if (!destroyed) render();
    }
  }

  async function launchDesktopApp() {
    const client = currentClient();
    if (busy || destroyed || !client) return;
    busy = 'mcp-launch'; notice.textContent = ''; render();
    try {
      let autoInstalled = false;
      let activeClient = client;
      if (activeClient.can_install && !activeClient.configured) {
        const inst = await request('/mcp/install', {method: 'POST', body: {backend: activeClient.id}, timeout: 30000});
        if (record(inst?.setup)) {
          mcpSetup = inst.setup;
          activeClient = currentClient() || activeClient;
        }
        autoInstalled = true;
      }
      const prompt = activeStarterPrompt(activeClient);
      try {
        const clipboard = document.defaultView?.navigator?.clipboard;
        if (typeof clipboard?.writeText === 'function') await clipboard.writeText(prompt);
      } catch {}
      const res = await request('/mcp/launch', {method: 'POST', body: {backend: activeClient.id}, timeout: 30000});
      if (!destroyed) {
        const prefix = autoInstalled ? '已自动写入 MCP 配置并' : '已';
        if (activeClient.id === 'dsh') {
          const uiTarget = `${mcpSetup?.ui_url || 'http://127.0.0.1:8766'}/`;
          notice.textContent = `🚀 ${prefix}打开 DeepSeek Harness 并复制开场指令！在会话中 Cmd+V 发送，点击回复链接即可在右侧内置浏览器打开 CircuitGit（或按 Cmd+T 输入 ${uiTarget}）。`;
        } else {
          notice.textContent = `🚀 ${prefix}打开 ${res?.app_name || activeClient.id} 并复制开场指令！在对话中 Cmd+V 发送即可联动 CircuitGit 界面。`;
        }
      }
    } catch (error) {
      if (!destroyed) notice.textContent = `打开客户端失败：${error.message || '未知错误'}`;
    } finally {
      busy = ''; if (!destroyed) render();
    }
  }

  async function testOpenUi() {
    if (busy || destroyed) return;
    busy = 'mcp-open-ui'; notice.textContent = ''; render();
    try {
      const res = await request('/mcp/open-ui', {method: 'POST', body: {open_browser: true}, timeout: 15000});
      if (!destroyed) {
        notice.textContent = res?.browser_opened
          ? `🌐 已通过 circuitgit_open_ui 在系统浏览器打开 ${res.url}。`
          : `⚠️ 未能自动拉起系统浏览器（${res?.browser_error || '当前环境无图形界面'}），请手动访问 ${res?.url || ''}。`;
      }
    } catch (error) {
      if (!destroyed) notice.textContent = `唤起浏览器界面失败：${error.message || '未知错误'}`;
    } finally {
      busy = ''; if (!destroyed) render();
    }
  }

  async function refresh() {
    if (busy || destroyed) return;
    try {
      if (typeof request !== 'function') throw new Error('工作台网关不可用。');
      const value = await request('/agents', {timeout: 15000});
      if (!destroyed) { fill(view(value)); notice.textContent = ''; }
      if (mode === 'mcp') await loadMcpSetup(true);
    } catch (error) {
      if (!destroyed) current.textContent = `读取失败：${error.message || '未知错误'}`;
    }
  }

  protoAcp.addEventListener('click', () => {
    mode = 'acp'; notice.textContent = ''; render();
  });
  protoMcp.addEventListener('click', () => {
    mode = 'mcp'; notice.textContent = ''; render();
    void loadMcpSetup(!mcpSetup);
  });
  openUiCheck.addEventListener('change', () => {
    openUiInAgent = Boolean(openUiCheck.checked);
    render();
  });
  kind.addEventListener('change', () => {
    executable.value = '';
    profile.value = 'acp';
    result.replaceChildren();
    notice.textContent = '';
    render();
  });
  executable.addEventListener('input', render);
  reload.addEventListener('click', () => void refresh());
  check.addEventListener('click', () => void probe());
  save.addEventListener('click', () => void commit());
  mcpInstallBtn.addEventListener('click', () => void installMcp());
  mcpUninstallBtn.addEventListener('click', () => void uninstallMcp());
  mcpCopyConfigBtn.addEventListener('click', () => {
    const client = currentClient() || Object.values(mcpSetup?.clients || {})[0];
    if (client?.config_snippet) void copyClipboard(client.config_snippet, `已复制 ${client.config_path} 的 MCP 配置片段。`);
  });
  mcpCopyCliBtn.addEventListener('click', () => {
    const client = currentClient();
    if (client?.cli_snippet) void copyClipboard(client.cli_snippet, '已复制 MCP CLI 安装命令。');
  });
  mcpLaunchAppBtn.addEventListener('click', () => void launchDesktopApp());
  mcpCopyPromptBtn.addEventListener('click', () => {
    const client = currentClient() || Object.values(mcpSetup?.clients || {})[0];
    void copyClipboard(activeStarterPrompt(client), '已复制开场指令，粘贴到你的 Agent 客户端即可一键联动 CircuitGit 界面！');
  });
  mcpTestUiBtn.addEventListener('click', () => void testOpenUi());

  current.textContent = '正在读取…';
  return Object.freeze({refresh, destroy() { destroyed = true; root.replaceChildren(); }});
}
