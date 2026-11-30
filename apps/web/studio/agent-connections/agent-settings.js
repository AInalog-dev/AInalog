// Agent chooser for the local workbench. Writes only the client configuration the
// gateway points at, then asks the gateway to switch over without a restart.
const record = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value, fallback = '') => typeof value === 'string' && value.length <= 400 ? value : fallback;
const list = value => Array.isArray(value) ? value : [];

const KINDS = ['codex', 'dsh', 'acp', 'antigravity'];
const EXECUTABLE_LABEL = {codex: 'Codex 程序（可执行文件）', dsh: 'DeepSeek Harness 程序', acp: 'ACP agent 程序'};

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
      reason: text(item.reason)
    }))
  };
}

function probeView(value) {
  if (!record(value) || value.schema !== 'ic.ai.agent-probe.v1') throw new Error('Invalid probe result');
  const agent = record(value.agent) ? value.agent : {};
  const details = record(value.details) ? value.details : {};
  const options = list(details.config_options).filter(record).map(option => ({
    id: text(option.id), name: text(option.name, text(option.id)), current: text(option.current),
    choices: list(option.choices).filter(record).map(choice => ({value: text(choice.value), label: text(choice.label, text(choice.value))}))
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
    options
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
  const executable = make('input'); executable.type = 'text'; executable.spellcheck = false;
  executable.setAttribute('placeholder', '留空则自动查找本机安装');
  const profile = make('input'); profile.type = 'text'; profile.spellcheck = false; profile.placeholder = 'acp';
  const args = make('input'); args.type = 'text'; args.spellcheck = false; args.placeholder = '可选，空格分隔';
  const mcpPython = make('input'); mcpPython.type = 'text'; mcpPython.spellcheck = false;
  const mcpServer = make('input'); mcpServer.type = 'text'; mcpServer.spellcheck = false;
  const mcpConfig = make('input'); mcpConfig.type = 'text'; mcpConfig.spellcheck = false;
  const executableField = field('可执行文件', executable, '必须写绝对路径；留空则由后端自动查找（配置、环境变量、安装目录、PATH）。');
  const profileField = field('启动 profile', profile, 'DSH 使用 acp；其他 ACP agent 按自己的启动参数填写。');
  const argsField = field('附加参数', args, '可留空。');
  const mcp = make('details', '', 'ic-agent-settings-mcp');
  mcp.append(make('summary', '电路工具（MCP，可选）'));
  mcp.append(field('Python', mcpPython, '运行 apps/mcp/server.py 的解释器绝对路径。'),
    field('MCP 服务脚本', mcpServer, '通常是仓库里的 apps/mcp/server.py。'),
    field('客户端配置', mcpConfig, 'MCP 服务读取的 JSON 配置绝对路径。'),
    make('p', '三项都填才会启用；留空则该 agent 没有电路工具，只能读代码。', 'ic-agent-connections-hint'));
  const actions = make('div', '', 'ic-agent-connections-toolbar');
  const check = make('button', '检查这个 agent'); check.type = 'button';
  const save = make('button', '保存并切换'); save.type = 'button';
  actions.append(check, save);
  const notice = make('p', '', 'ic-agent-settings-notice'); notice.setAttribute('role', 'status');
  const result = make('div', '', 'ic-agent-settings-result');
  root.append(header, current, kind, summary, executableField, profileField, argsField, mcp, actions, notice, result);

  let state = null;
  let busy = '';
  let destroyed = false;

  function selection() {
    const body = {kind: kind.value};
    if (kind.value === 'codex') {
      if (executable.value.trim()) body.codex_bin = executable.value.trim();
    } else {
      if (executable.value.trim()) body.acp_bin = executable.value.trim();
      body.acp_profile = profile.value.trim() || 'acp';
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

  function render() {
    if (!state) return;
    reload.disabled = Boolean(busy);
    check.disabled = Boolean(busy) || kind.value === 'antigravity';
    save.disabled = Boolean(busy) || kind.value === 'antigravity';
    const entry = state.catalog.find(item => item.kind === kind.value);
    summary.textContent = entry ? (entry.supported ? entry.summary : entry.reason || entry.summary) : '';
    const acp = kind.value !== 'codex' && kind.value !== 'antigravity';
    executableField.hidden = kind.value === 'antigravity';
    executableField.children[0].textContent = EXECUTABLE_LABEL[kind.value] || '可执行文件';
    profileField.hidden = !acp;
    argsField.hidden = !acp;
    mcp.hidden = kind.value === 'antigravity';
    current.textContent = state.configured
      ? `当前：${state.active ? '已启用' : '已保存但未启用'} · ${state.catalog.find(item => item.kind === state.kind)?.label || state.kind} · ${state.clientConfig}`
      : '尚未配置智能体；保存后网关会立即加载。';
    check.textContent = busy === 'probe' ? '正在检查…' : '检查这个 agent';
    save.textContent = busy === 'save' ? '正在保存…' : '保存并切换';
  }

  function fill(next) {
    state = next;
    const entry = state.catalog.find(item => item.kind === state.kind);
    const known = state.catalog.filter(item => item.supported);
    kind.replaceChildren();
    for (const item of [...known, ...state.catalog.filter(item => !item.supported)]) {
      const option = make('option', item.supported ? item.label : `${item.label}（未支持）`);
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
    if (typeof onApplied === 'function') onApplied(kind.value);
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
        if (typeof onApplied === 'function') onApplied(next.kind);
      }
    } catch (error) {
      if (!destroyed) notice.textContent = `保存失败：${error.message || '未知错误'}`;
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
    } catch (error) {
      if (!destroyed) current.textContent = `读取失败：${error.message || '未知错误'}`;
    }
  }

  kind.addEventListener('change', () => { executable.value = ''; profile.value = kind.value === 'dsh' ? 'acp' : 'acp'; result.replaceChildren(); notice.textContent = ''; render(); });
  executable.addEventListener('input', render);
  reload.addEventListener('click', () => void refresh());
  check.addEventListener('click', () => void probe());
  save.addEventListener('click', () => void commit());
  current.textContent = '正在读取…';
  return Object.freeze({refresh, destroy() { destroyed = true; root.replaceChildren(); }});
}
