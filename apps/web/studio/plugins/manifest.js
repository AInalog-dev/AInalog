// Versioned circuit-plugin manifest validation.
// This module is deliberately DOM-free: the browser host, tests and future build tooling all
// validate the same contract before a plugin can be installed or run.

export const PLUGIN_API_VERSION = '1.0';
export const PLUGIN_RNL_VERSION = '0.4';
export const SUPPORTED_PLUGIN_RNL_VERSIONS = Object.freeze([PLUGIN_RNL_VERSION, '0.3']);
export const MAX_ACTIONS = 32;
export const MAX_OPTIONS = 16;
export const MAX_TIMEOUT_MS = 60000;
export const MIN_TIMEOUT_MS = 1000;
export const DEFAULT_TIMEOUT_MS = 10000;

export const PLUGIN_PERMISSIONS = Object.freeze(['read:circuit', 'propose:edit']);
export const ACTION_CATEGORIES = Object.freeze(['generator', 'transformer', 'analyzer', 'layout', 'other']);
export const ACTION_OUTPUTS = Object.freeze(['proposal', 'report', 'annotations']);
export const ACTION_PLACEMENTS = Object.freeze(['host', 'plugin']);
export const TARGET_KINDS = Object.freeze(['instance', 'net', 'usage']);
export const TARGET_SELECTIONS = Object.freeze(['none', 'optional', 'required']);
export const OPTION_TYPES = Object.freeze(['string', 'number', 'boolean', 'enum']);

const TOP_KEYS = new Set([
  'id', 'name', 'version', 'apiVersion', 'rnl', 'entry', 'description', 'author', 'license',
  'homepage', 'permissions', 'contributes',
]);
const ACTION_KEYS = new Set([
  'id', 'title', 'description', 'category', 'target', 'outputs', 'placement', 'timeoutMs', 'options',
  'agent',
]);
const TARGET_KEYS = new Set(['selection', 'kinds']);
const AGENT_KEYS = new Set(['callable', 'hint', 'inputSchema']);
const OPTION_KEYS = new Set(['id', 'label', 'description', 'type', 'default', 'min', 'max', 'step', 'values']);

const PLUGIN_ID_RE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9][a-z0-9-]*)+$/;
const ACTION_ID_RE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const OPTION_ID_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const ENTRY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export class PluginValidationError extends Error {
  constructor(errors, message = '插件清单无效。') {
    super(message);
    this.name = 'PluginValidationError';
    this.errors = [...errors];
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value, max, field, errors, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) errors.push(`${field} 必填。`);
    return '';
  }
  if (typeof value !== 'string') {
    errors.push(`${field} 必须是字符串。`);
    return '';
  }
  const trimmed = value.trim();
  if (required && !trimmed) errors.push(`${field} 不能为空。`);
  if (trimmed.length > max) errors.push(`${field} 不能超过 ${max} 字符。`);
  return trimmed;
}

function stringList(value, allowed, field, errors, { required = false, min = 0 } = {}) {
  if (!Array.isArray(value)) {
    if (required) errors.push(`${field} 必须是数组。`);
    return [];
  }
  if (value.length < min) errors.push(`${field} 至少需要 ${min} 项。`);
  const out = [];
  const seen = new Set();
  for (const raw of value) {
    if (typeof raw !== 'string' || !raw.trim()) {
      errors.push(`${field} 只能包含非空字符串。`);
      continue;
    }
    const item = raw.trim();
    if (!allowed.includes(item)) {
      errors.push(`${field} 包含不支持的值：${item}`);
      continue;
    }
    if (seen.has(item)) {
      errors.push(`${field} 包含重复值：${item}`);
      continue;
    }
    seen.add(item);
    out.push(item);
  }
  return out;
}

function normalizeTarget(raw, field, errors) {
  if (raw === undefined) return { selection: 'optional', kinds: [] };
  if (!isPlainObject(raw)) {
    errors.push(`${field} 必须是对象。`);
    return { selection: 'optional', kinds: [] };
  }
  for (const key of Object.keys(raw)) {
    if (!TARGET_KEYS.has(key)) errors.push(`${field} 包含未知字段：${key}`);
  }
  const selection = raw.selection === undefined ? 'optional' : raw.selection;
  if (!TARGET_SELECTIONS.includes(selection)) {
    errors.push(`${field}.selection 只能是 ${TARGET_SELECTIONS.join(' / ')}。`);
  }
  const kinds = raw.kinds === undefined ? [] : stringList(raw.kinds, TARGET_KINDS, `${field}.kinds`, errors);
  if (selection === 'none' && kinds.length) {
    errors.push(`${field}.kinds 在 selection=none 时没有意义。`);
  }
  return {
    selection: TARGET_SELECTIONS.includes(selection) ? selection : 'optional',
    kinds,
  };
}

function normalizeOption(raw, actionId, index, errors) {
  const field = `action ${actionId}.options[${index}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${field} 必须是对象。`);
    return null;
  }
  for (const key of Object.keys(raw)) {
    if (!OPTION_KEYS.has(key)) errors.push(`${field} 包含未知字段：${key}`);
  }
  const id = text(raw.id, 64, `${field}.id`, errors, { required: true });
  if (id && !OPTION_ID_RE.test(id)) errors.push(`${field}.id 只能包含字母、数字和下划线。`);
  const label = text(raw.label, 80, `${field}.label`, errors) || id;
  const description = text(raw.description, 240, `${field}.description`, errors);
  const type = raw.type;
  if (!OPTION_TYPES.includes(type)) {
    errors.push(`${field}.type 只能是 ${OPTION_TYPES.join(' / ')}。`);
    return null;
  }

  const option = { id, label, description, type };
  if (type === 'string') {
    option.default = raw.default === undefined ? '' : raw.default;
    if (typeof option.default !== 'string') errors.push(`${field}.default 必须是字符串。`);
    if (option.default.length > 512) errors.push(`${field}.default 不能超过 512 字符。`);
  } else if (type === 'boolean') {
    option.default = raw.default === undefined ? false : raw.default;
    if (typeof option.default !== 'boolean') errors.push(`${field}.default 必须是布尔值。`);
  } else if (type === 'number') {
    const def = raw.default === undefined ? 0 : raw.default;
    if (typeof def !== 'number' || !Number.isFinite(def)) {
      errors.push(`${field}.default 必须是有限数字。`);
      option.default = 0;
    } else {
      option.default = def;
    }
    for (const key of ['min', 'max', 'step']) {
      if (raw[key] === undefined) continue;
      if (typeof raw[key] !== 'number' || !Number.isFinite(raw[key])) {
        errors.push(`${field}.${key} 必须是有限数字。`);
      } else {
        option[key] = raw[key];
      }
    }
    if (option.min !== undefined && option.max !== undefined && option.min > option.max) {
      errors.push(`${field}.min 不能大于 max。`);
    }
    if (option.min !== undefined && option.default < option.min) errors.push(`${field}.default 不能小于 min。`);
    if (option.max !== undefined && option.default > option.max) errors.push(`${field}.default 不能大于 max。`);
    if (option.step !== undefined && option.step <= 0) errors.push(`${field}.step 必须大于 0。`);
  } else {
    const values = Array.isArray(raw.values)
      ? raw.values.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim())
      : [];
    if (!values.length) errors.push(`${field}.values 至少需要一个非空字符串。`);
    if (new Set(values).size !== values.length) errors.push(`${field}.values 包含重复值。`);
    option.values = values;
    option.default = raw.default === undefined ? (values[0] || '') : raw.default;
    if (typeof option.default !== 'string' || !values.includes(option.default)) {
      errors.push(`${field}.default 必须是 values 中的一项。`);
    }
  }
  return option;
}

function normalizeAgent(raw, field, errors) {
  if (raw === undefined) return {callable: true, hint: '', inputSchema: null};
  if (!isPlainObject(raw)) {
    errors.push(`${field} 必须是对象。`);
    return {callable: true, hint: '', inputSchema: null};
  }
  for (const key of Object.keys(raw)) {
    if (!AGENT_KEYS.has(key)) errors.push(`${field} 包含未知字段：${key}`);
  }
  const callable = raw.callable === undefined ? true : raw.callable;
  if (typeof callable !== 'boolean') errors.push(`${field}.callable 必须是布尔值。`);
  const hint = text(raw.hint, 240, `${field}.hint`, errors);
  let inputSchema = null;
  if (raw.inputSchema !== undefined && raw.inputSchema !== null) {
    if (!isPlainObject(raw.inputSchema)) {
      errors.push(`${field}.inputSchema 必须是对象。`);
    } else {
      let encoded = '';
      try {
        encoded = JSON.stringify(raw.inputSchema);
      } catch {
        errors.push(`${field}.inputSchema 必须是可序列化的 JSON 对象。`);
      }
      if (encoded && encoded.length > 32768) {
        errors.push(`${field}.inputSchema 不能超过 32 KB。`);
      } else if (encoded) {
        inputSchema = raw.inputSchema;
      }
    }
  }
  return {callable: typeof callable === 'boolean' ? callable : true, hint, inputSchema};
}

function normalizeAction(raw, index, permissions, errors) {
  const field = `actions[${index}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${field} 必须是对象。`);
    return null;
  }
  for (const key of Object.keys(raw)) {
    if (!ACTION_KEYS.has(key)) errors.push(`${field} 包含未知字段：${key}`);
  }
  const id = text(raw.id, 64, `${field}.id`, errors, { required: true });
  if (id && !ACTION_ID_RE.test(id)) errors.push(`${field}.id 只能是小写字母、数字、点、下划线或短横线。`);
  const title = text(raw.title, 80, `${field}.title`, errors, { required: true });
  const description = text(raw.description, 240, `${field}.description`, errors);
  const category = raw.category === undefined ? 'other' : raw.category;
  if (!ACTION_CATEGORIES.includes(category)) {
    errors.push(`${field}.category 只能是 ${ACTION_CATEGORIES.join(' / ')}。`);
  }
  const target = normalizeTarget(raw.target, `${field}.target`, errors);
  const outputs = stringList(raw.outputs, ACTION_OUTPUTS, `${field}.outputs`, errors, { required: true, min: 1 });
  if (!outputs.length) errors.push(`${field}.outputs 至少需要一项。`);
  if (outputs.includes('proposal') && !permissions.includes('propose:edit')) {
    errors.push(`${field} 声明了 proposal，但插件没有 propose:edit 权限。`);
  }
  const placement = raw.placement === undefined ? 'host' : raw.placement;
  if (!ACTION_PLACEMENTS.includes(placement)) {
    errors.push(`${field}.placement 只能是 ${ACTION_PLACEMENTS.join(' / ')}。`);
  }
  const agent = normalizeAgent(raw.agent, `${field}.agent`, errors);
  let timeoutMs = raw.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : raw.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
    errors.push(`${field}.timeoutMs 必须是 ${MIN_TIMEOUT_MS}–${MAX_TIMEOUT_MS} 的整数。`);
    timeoutMs = DEFAULT_TIMEOUT_MS;
  }
  const options = [];
  if (raw.options !== undefined) {
    if (!Array.isArray(raw.options)) {
      errors.push(`${field}.options 必须是数组。`);
    } else if (raw.options.length > MAX_OPTIONS) {
      errors.push(`${field}.options 不能超过 ${MAX_OPTIONS} 项。`);
    } else {
      const seen = new Set();
      raw.options.forEach((item, optionIndex) => {
        const option = normalizeOption(item, id || field, optionIndex, errors);
        if (!option) return;
        if (seen.has(option.id)) {
          errors.push(`${field}.options 包含重复 id：${option.id}`);
          return;
        }
        seen.add(option.id);
        options.push(option);
      });
    }
  }
  return {
    id,
    title,
    description,
    category: ACTION_CATEGORIES.includes(category) ? category : 'other',
    target,
    outputs,
    placement: ACTION_PLACEMENTS.includes(placement) ? placement : 'host',
    timeoutMs,
    options,
    agent,
  };
}

/**
 * Validate and normalize a raw plugin.json object.
 * Returns { ok, errors, manifest }; never throws for ordinary bad input.
 */
export function validateManifest(raw) {
  const errors = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['plugin.json 必须是对象。'], manifest: null };
  }
  for (const key of Object.keys(raw)) {
    if (!TOP_KEYS.has(key)) errors.push(`plugin.json 包含未知字段：${key}`);
  }

  const id = text(raw.id, 120, 'id', errors, { required: true });
  if (id && !PLUGIN_ID_RE.test(id)) errors.push('id 必须是反向域名形式，例如 com.example.my-plugin。');
  const name = text(raw.name, 80, 'name', errors, { required: true });
  const version = text(raw.version, 40, 'version', errors, { required: true });
  if (version && !SEMVER_RE.test(version)) errors.push('version 必须是语义化版本，例如 1.0.0。');
  const apiVersion = text(raw.apiVersion, 20, 'apiVersion', errors, { required: true });
  if (apiVersion && apiVersion !== PLUGIN_API_VERSION) errors.push(`apiVersion 必须是 ${PLUGIN_API_VERSION}。`);
  const rnl = text(raw.rnl, 10, 'rnl', errors, { required: true });
  if (rnl && !SUPPORTED_PLUGIN_RNL_VERSIONS.includes(rnl)) {
    errors.push(`rnl 必须是 ${SUPPORTED_PLUGIN_RNL_VERSIONS.join(' 或 ')}。`);
  }
  const entry = text(raw.entry, 80, 'entry', errors) || 'main.js';
  if (!ENTRY_RE.test(entry) || entry === '.' || entry === '..' || entry.includes('/')) {
    errors.push('entry 必须是插件根目录下的单个文件名。');
  }
  const description = text(raw.description, 400, 'description', errors);
  const author = text(raw.author, 120, 'author', errors);
  const license = text(raw.license, 80, 'license', errors);
  const homepage = text(raw.homepage, 300, 'homepage', errors);
  const permissions = stringList(raw.permissions, PLUGIN_PERMISSIONS, 'permissions', errors, { required: true, min: 1 });
  if (!permissions.includes('read:circuit')) errors.push('插件必须声明 read:circuit 权限。');

  let contributes = raw.contributes;
  if (!isPlainObject(contributes)) {
    errors.push('contributes 必须是对象。');
    contributes = {};
  }
  for (const key of Object.keys(contributes)) {
    if (key !== 'actions') errors.push(`contributes 暂不支持扩展点：${key}`);
  }
  const rawActions = contributes.actions;
  const actions = [];
  if (!Array.isArray(rawActions) || !rawActions.length) {
    errors.push('contributes.actions 至少需要一个 action。');
  } else if (rawActions.length > MAX_ACTIONS) {
    errors.push(`contributes.actions 不能超过 ${MAX_ACTIONS} 个。`);
  } else {
    const seen = new Set();
    rawActions.forEach((item, index) => {
      const action = normalizeAction(item, index, permissions, errors);
      if (!action) return;
      if (seen.has(action.id)) {
        errors.push(`action id 重复：${action.id}`);
        return;
      }
      seen.add(action.id);
      actions.push(action);
    });
  }

  const manifest = {
    id,
    name,
    version,
    apiVersion,
    rnl,
    entry,
    description,
    author,
    license,
    homepage,
    permissions,
    contributes: { actions },
  };
  return { ok: errors.length === 0, errors, manifest: errors.length ? null : manifest };
}

export function assertManifest(raw) {
  const result = validateManifest(raw);
  if (!result.ok) throw new PluginValidationError(result.errors);
  return result.manifest;
}

export function manifestAction(manifest, actionId) {
  return manifest?.contributes?.actions?.find((action) => action.id === actionId) || null;
}

export function actionIndex(manifest) {
  return new Map((manifest?.contributes?.actions || []).map((action) => [action.id, action]));
}
