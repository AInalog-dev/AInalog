// Typed, additive edit operations proposed by circuit plugins.
// A plugin never writes the netlist directly: the host normalizes every operation, applies it
// through the existing schematic-editor codec, and validates the complete result before commit.
import {
  ORIENTATIONS,
  addInstance,
  addRnlStatements,
  deleteInstance,
  moveInstance,
  parseEditableScope,
  updateInstanceProperties,
} from '../schematic-editor/rnl-codec.js';

export const MAX_OPERATIONS = 64;
export const MAX_ADDED_INSTANCES = 32;
export const MAX_RNL_STATEMENTS = 64;
export const MAX_NODES = 8;
export const MAX_PARAMS = 32;
export const MAX_STATEMENT_LENGTH = 2000;

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_<>.$]*$/;
const MODEL_RE = /^[A-Za-z_][A-Za-z0-9_./+-]*$/;
const PARAM_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SYMBOL_RE = /^[%$][A-Za-z0-9_.-]+$/;
const OPERATION_TYPES = new Set(['instance.add', 'instance.update', 'instance.remove', 'instance.place', 'rnl.add']);

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function fail(message) {
  throw Error(`插件操作无效：${message}`);
}

function requireName(value, field = 'name') {
  if (typeof value !== 'string' || !NAME_RE.test(value.trim())) fail(`${field} 不是合法的器件名。`);
  return value.trim();
}

function requireModel(value) {
  if (typeof value !== 'string' || !MODEL_RE.test(value.trim())) fail('model 不是合法的型号或子电路名。');
  return value.trim();
}

function normalizeNodes(nodes) {
  if (!Array.isArray(nodes) || !nodes.length || nodes.length > MAX_NODES) {
    fail(`nodes 必须是 1–${MAX_NODES} 个网络名。`);
  }
  return nodes.map((node) => {
    if (typeof node !== 'string' || !node.trim()) fail('nodes 只能包含非空网络名。');
    const value = node.trim();
    if (value.length > 80 || /[\s;{}"'`]/.test(value)) fail(`网络名不合法：${value}`);
    return value;
  });
}

function normalizeParams(params) {
  if (params === undefined) return {};
  if (!plainObject(params)) fail('params 必须是对象。');
  const entries = Object.entries(params);
  if (entries.length > MAX_PARAMS) fail(`params 不能超过 ${MAX_PARAMS} 项。`);
  const out = {};
  for (const [name, raw] of entries) {
    if (!PARAM_RE.test(name)) fail(`参数名不合法：${name}`);
    if (!['string', 'number', 'boolean'].includes(typeof raw)) fail(`参数 ${name} 的值类型不支持。`);
    const value = typeof raw === 'number' ? (Number.isFinite(raw) ? String(raw) : fail(`参数 ${name} 不是有限数字。`)) : String(raw);
    if (!value.trim() || value.length > 200 || /[\r\n;{}]/.test(value)) fail(`参数 ${name} 的值不合法。`);
    out[name] = value;
  }
  return out;
}

function normalizeCoordinate(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${field} 必须是有限数字。`);
  if (Math.abs(value) > 100000) fail(`${field} 超出允许范围。`);
  return value;
}

function normalizeOperation(raw, index) {
  if (!plainObject(raw)) fail(`operations[${index}] 必须是对象。`);
  const type = raw.op;
  if (!OPERATION_TYPES.has(type)) fail(`不支持的操作：${type}`);

  if (type === 'instance.add') {
    const instance = raw.instance;
    if (!plainObject(instance)) fail('instance.add 缺少 instance 对象。');
    const name = requireName(instance.name);
    const model = requireModel(instance.model);
    const nodes = normalizeNodes(instance.nodes);
    const params = normalizeParams(instance.params);
    const orient = instance.orient === undefined ? 'R0' : instance.orient;
    if (!ORIENTATIONS.includes(orient)) fail(`orient 只能是 ${ORIENTATIONS.join(' / ')}。`);
    let x;
    let y;
    if (instance.x !== undefined) x = normalizeCoordinate(instance.x, 'x');
    if (instance.y !== undefined) y = normalizeCoordinate(instance.y, 'y');
    if ((x === undefined) !== (y === undefined)) fail('x 和 y 必须同时提供。');
    let symbol = null;
    if (instance.symbol !== undefined && instance.symbol !== null && instance.symbol !== '') {
      if (typeof instance.symbol !== 'string' || !SYMBOL_RE.test(instance.symbol)) fail('symbol 必须是非空的 %符号 或 $符号。');
      symbol = instance.symbol;
    }
    const prefix = instance.prefix === undefined ? 'X' : requireName(instance.prefix, 'prefix');
    return {op: type, instance: {name, prefix, model, nodes, params, x, y, orient, symbol}};
  }

  if (type === 'instance.update') {
    const instance = raw.instance;
    if (!plainObject(instance)) fail('instance.update 缺少 instance 对象。');
    const name = requireName(instance.name);
    const update = {name};
    if (instance.newName !== undefined) update.newName = requireName(instance.newName, 'newName');
    if (instance.model !== undefined) update.model = requireModel(instance.model);
    if (instance.nodes !== undefined) update.nodes = normalizeNodes(instance.nodes);
    if (instance.params !== undefined) update.params = normalizeParams(instance.params);
    if (Object.keys(update).length === 1) fail('instance.update 至少要修改 newName、model、nodes 或 params 之一。');
    return {op: type, instance: update};
  }

  if (type === 'instance.remove') {
    const instance = raw.instance;
    if (!plainObject(instance)) fail('instance.remove 缺少 instance 对象。');
    return {op: type, instance: {name: requireName(instance.name)}};
  }

  if (type === 'instance.place') {
    const instance = raw.instance;
    if (!plainObject(instance)) fail('instance.place 缺少 instance 对象。');
    const name = requireName(instance.name);
    const x = normalizeCoordinate(instance.x, 'x');
    const y = normalizeCoordinate(instance.y, 'y');
    const orient = instance.orient === undefined ? null : instance.orient;
    if (orient !== null && !ORIENTATIONS.includes(orient)) fail(`orient 只能是 ${ORIENTATIONS.join(' / ')}。`);
    return {op: type, instance: {name, x, y, orient}};
  }

  const statements = raw.statements;
  if (!Array.isArray(statements) || !statements.length || statements.length > MAX_RNL_STATEMENTS) {
    fail(`rnl.add 需要 1–${MAX_RNL_STATEMENTS} 条 RNL 语句。`);
  }
  const clean = statements.map((statement) => {
    if (typeof statement !== 'string') fail('RNL 语句必须是字符串。');
    const value = statement.trim().replace(/;\s*$/, '');
    if (!value || value.length > MAX_STATEMENT_LENGTH || /[\r\n\0]/.test(value)) fail('RNL 语句为空、过长或包含换行。');
    if (/type\s*=\s*"generated"/i.test(value)) fail('插件不能写入 generated 记录。');
    if (!value.includes(';') && value.includes('@PLACE') && !value.includes('@ORIENT')) {
      fail('放置语句需要同时指定 @ORIENT。');
    }
    return value;
  });
  return {op: type, statements: clean};
}

export function normalizeOperations(raw) {
  if (!Array.isArray(raw) || !raw.length) fail('proposal.operations 至少需要一个操作。');
  if (raw.length > MAX_OPERATIONS) fail(`proposal.operations 不能超过 ${MAX_OPERATIONS} 项。`);
  return raw.map((operation, index) => normalizeOperation(operation, index));
}

function placementOf(parsed, name) {
  return parsed.placements.get(name) || null;
}

function hostPosition(parsed, selectedName, ordinal) {
  const points = [...parsed.placements.values()];
  const selected = selectedName ? placementOf(parsed, selectedName) : null;
  const maxX = points.length ? Math.max(...points.map((point) => Number(point.x) || 0)) : 0;
  return {
    x: maxX + 12 + ordinal * 6,
    y: (selected ? Number(selected.y) || 0 : 0) - ordinal * 8,
  };
}

/**
 * Apply one normalized operation to `text`. Pure function: returns the new text and a summary.
 */
export function applyOperation(text, operation, {scopeName = '(top)', placement = 'host', selected = null, ordinal = 0} = {}) {
  const parsed = parseEditableScope(text, scopeName);
  const op = operation;

  if (op.op === 'instance.add') {
    const {name, prefix, model, nodes, params, x, y, orient, symbol} = op.instance;
    if (parsed.instances.some((instance) => instance.name === name)) fail(`器件名已存在：${name}`);
    const position = x === undefined ? hostPosition(parsed, selected, ordinal) : {x, y};
    if (placement === 'plugin' && x === undefined) fail(`插件选择了 plugin 布局，但没有给 ${name} 提供 x/y。`);
    const added = addInstance(text, {
      scopeName,
      name,
      prefix,
      model,
      ports: nodes,
      nodes,
      params: Object.entries(params).map(([paramName, value]) => ({name: paramName, value})),
      x: position.x,
      y: position.y,
      orient,
      place: false,
      symbol: false,
    });
    if (added.instanceName !== name) fail(`无法按插件指定的名称创建 ${name}。`);
    const statements = [];
    if (symbol) statements.push(`#"${name}" @SET-SYMBOL ${symbol}`);
    statements.push(`#"${name}" @PLACE(${position.x}, ${position.y}, priority="high") => @ORIENT("${orient}")`);
    return {text: addRnlStatements(added.text, {scopeName, statements}), summary: added.summary};
  }

  if (op.op === 'instance.update') {
    const current = parsed.instances.find((instance) => instance.name === op.instance.name);
    if (!current) fail(`未找到器件：${op.instance.name}`);
    if (op.instance.newName && op.instance.newName !== current.name) {
      if (parsed.instances.some((instance) => instance.name === op.instance.newName)) {
        fail(`目标器件名已存在：${op.instance.newName}`);
      }
    }
    const params = op.instance.params === undefined
      ? undefined
      : Object.entries(op.instance.params).map(([name, value]) => ({name, value}));
    const updated = updateInstanceProperties(text, {
      scopeName,
      instanceName: current.name,
      newName: op.instance.newName,
      model: op.instance.model,
      nodes: op.instance.nodes,
      params,
    });
    return {text: updated.text, summary: updated.summary};
  }

  if (op.op === 'instance.remove') {
    const current = parsed.instances.find((instance) => instance.name === op.instance.name);
    if (!current) fail(`未找到器件：${op.instance.name}`);
    const removed = deleteInstance(text, {scopeName, instanceName: current.name});
    return {text: removed.text, summary: removed.summary};
  }

  if (op.op === 'instance.place') {
    const current = parsed.instances.find((instance) => instance.name === op.instance.name);
    if (!current) fail(`未找到器件：${op.instance.name}`);
    const moved = moveInstance(text, {
      scopeName,
      instanceName: current.name,
      x: op.instance.x,
      y: op.instance.y,
      orient: op.instance.orient,
      priority: 'high',
    });
    return {text: moved.text, summary: moved.summary};
  }

  if (op.op === 'rnl.add') {
    return {
      text: addRnlStatements(text, {scopeName, statements: op.statements}),
      summary: `添加 ${op.statements.length} 条 RNL 语句`,
    };
  }

  fail(`未实现的操作：${op.op}`);
}

/**
 * Apply a normalized operation list in order and return the complete candidate text.
 * Any thrown error aborts the whole proposal; no partial edit reaches the editor.
 */
export function buildCandidate(text, {scopeName = '(top)', operations = [], placement = 'host', selected = null} = {}) {
  if (!Array.isArray(operations) || !operations.length) fail('没有可应用的插件操作。');
  let next = text;
  const summaries = [];
  operations.forEach((operation, index) => {
    const result = applyOperation(next, operation, {scopeName, placement, selected, ordinal: index});
    next = result.text;
    summaries.push(result.summary);
  });
  return {text: next, summaries};
}
