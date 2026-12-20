// Pure helpers for exposing installed plugin actions to the ACP/MCP agent.
// No DOM access happens here so the catalog and argument rules stay testable outside a browser.

export const PLUGIN_CATALOG_SCHEMA = 'chipdock.plugin-catalog.v1';
export const PLUGIN_RESULT_SCHEMA = 'chipdock.plugin-result.v1';

export class PluginAgentError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'PluginAgentError';
    this.code = code;
    this.details = details;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cloneTarget(target) {
  return {
    selection: target?.selection || 'optional',
    kinds: [...(target?.kinds || [])],
  };
}

function optionSchema(option) {
  const schema = {type: option.type === 'enum' ? 'string' : option.type};
  if (option.type === 'enum') schema.enum = [...(option.values || [])];
  if (option.type === 'number') {
    if (Number.isFinite(option.min)) schema.minimum = option.min;
    if (Number.isFinite(option.max)) schema.maximum = option.max;
  }
  if (option.description) schema.description = option.description;
  if (option.default !== undefined) schema.default = option.default;
  return schema;
}

function actionCatalog(action) {
  const options = Array.isArray(action.options) ? action.options : [];
  const properties = {};
  for (const option of options) properties[option.id] = optionSchema(option);
  return {
    id: action.id,
    title: action.title || action.id,
    description: action.description || '',
    category: action.category || 'other',
    target: cloneTarget(action.target),
    callable: action.agent?.callable !== false,
    hint: action.agent?.hint || '',
    options: options.map((option) => ({
      id: option.id,
      label: option.label || option.id,
      type: option.type,
      default: option.default,
      ...(option.values ? {values: [...option.values]} : {}),
      ...(Number.isFinite(option.min) ? {min: option.min} : {}),
      ...(Number.isFinite(option.max) ? {max: option.max} : {}),
      ...(Number.isFinite(option.step) ? {step: option.step} : {}),
      ...(option.description ? {description: option.description} : {}),
    })),
    input_schema: action.agent?.inputSchema || {
      type: 'object',
      properties,
      additionalProperties: false,
    },
  };
}

/**
 * Build the public agent catalog from stored plugin records. Only enabled plugins and
 * actions that did not opt out are exposed; source code and readmes never leave the browser.
 */
export function buildAgentCatalog(records, {revision = 1} = {}) {
  const plugins = [];
  for (const record of Array.isArray(records) ? records : []) {
    if (!record?.enabled || !record.manifest) continue;
    const manifest = record.manifest;
    const actions = (manifest.contributes?.actions || [])
      .filter((action) => action?.agent?.callable !== false)
      .map(actionCatalog);
    if (!actions.length) continue;
    plugins.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description || '',
      author: manifest.author || '',
      actions,
    });
    if (plugins.length >= 64) break;
  }
  return {
    schema: PLUGIN_CATALOG_SCHEMA,
    revision: Number.isInteger(revision) && revision > 0 ? revision : 1,
    plugins,
  };
}

function objectEntry(doc, entry, index) {
  return {
    index,
    object: {kind: entry?.kind || '', name: entry?.name || ''},
  };
}

function selectionFromCurrent(doc, currentSelection) {
  const objects = doc?.objects || [];
  if (Number.isInteger(currentSelection) && currentSelection >= 0 && currentSelection < objects.length) {
    return objectEntry(doc, objects[currentSelection], currentSelection);
  }
  if (isPlainObject(currentSelection) && currentSelection.name) {
    const matches = objects
      .map((entry, index) => ({entry, index}))
      .filter(({entry}) => entry?.name === currentSelection.name
        && (!currentSelection.kind || entry?.kind === currentSelection.kind));
    return matches.length === 1 ? objectEntry(doc, matches[0].entry, matches[0].index) : null;
  }
  return null;
}

/**
 * Resolve an agent-supplied target name to a viewer object index. The host still uses the
 * same selection-based context builder, so plugins cannot silently edit a different object.
 */
export function resolveAgentTarget({doc, action, target = null, currentSelection = null} = {}) {
  const objects = doc?.objects || [];
  const rule = action?.target || {selection: 'optional', kinds: []};
  if (target !== undefined && target !== null) {
    if (rule.selection === 'none') {
      throw new PluginAgentError('target_not_allowed', '该动作不接受目标对象。');
    }
    let requested;
    if (typeof target === 'string') {
      requested = {kind: rule.kinds?.[0] || null, name: target.trim()};
    } else if (isPlainObject(target)) {
      requested = {
        kind: typeof target.kind === 'string' ? target.kind : (rule.kinds?.[0] || null),
        name: typeof target.name === 'string' ? target.name.trim() : '',
      };
    } else {
      throw new PluginAgentError('target_not_found', 'target 必须是实例名或 {kind,name} 对象。');
    }
    if (!requested.name) throw new PluginAgentError('target_not_found', 'target 缺少对象名称。');
    if (requested.kind && rule.kinds?.length && !rule.kinds.includes(requested.kind)) {
      throw new PluginAgentError('target_not_found', `该动作只接受 ${rule.kinds.join(' / ')} 目标。`);
    }
    const matches = objects
      .map((entry, index) => ({entry, index}))
      .filter(({entry}) => entry?.name === requested.name
        && (!requested.kind || entry?.kind === requested.kind));
    if (!matches.length) {
      const names = objects.slice(0, 20).map((entry) => `${entry.kind}:${entry.name}`);
      throw new PluginAgentError('target_not_found', `找不到目标 ${requested.name}。`, {candidates: names});
    }
    if (matches.length > 1) {
      throw new PluginAgentError('target_not_found', `目标 ${requested.name} 不唯一，请同时指定 kind。`, {
        candidates: matches.slice(0, 20).map(({entry}) => `${entry.kind}:${entry.name}`),
      });
    }
    return objectEntry(doc, matches[0].entry, matches[0].index);
  }

  const current = selectionFromCurrent(doc, currentSelection);
  if (!current) {
    if (rule.selection === 'required') {
      throw new PluginAgentError('target_required', '该动作需要先在原理图中选择目标实例。');
    }
    return null;
  }
  if (rule.selection !== 'none' && rule.kinds?.length && !rule.kinds.includes(current.object.kind)) {
    if (rule.selection === 'required') {
      throw new PluginAgentError('target_required', `请选择一个 ${rule.kinds.join(' / ')}。`);
    }
    return null;
  }
  return current;
}

function optionValue(option, value) {
  if (option.type === 'string') {
    if (typeof value !== 'string') throw new PluginAgentError('options_invalid', `选项 ${option.id} 必须是字符串。`);
    if (value.length > 512) throw new PluginAgentError('options_invalid', `选项 ${option.id} 不能超过 512 字符。`);
    return value;
  }
  if (option.type === 'boolean') {
    if (typeof value !== 'boolean') throw new PluginAgentError('options_invalid', `选项 ${option.id} 必须是布尔值。`);
    return value;
  }
  if (option.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new PluginAgentError('options_invalid', `选项 ${option.id} 必须是有限数字。`);
    }
    if (Number.isFinite(option.min) && value < option.min) {
      throw new PluginAgentError('options_invalid', `选项 ${option.id} 不能小于 ${option.min}。`);
    }
    if (Number.isFinite(option.max) && value > option.max) {
      throw new PluginAgentError('options_invalid', `选项 ${option.id} 不能大于 ${option.max}。`);
    }
    return value;
  }
  if (option.type === 'enum') {
    if (typeof value !== 'string' || !(option.values || []).includes(value)) {
      throw new PluginAgentError('options_invalid', `选项 ${option.id} 必须是 ${option.values?.join(' / ')} 之一。`);
    }
    return value;
  }
  throw new PluginAgentError('options_invalid', `选项 ${option.id} 类型不受支持。`);
}

/**
 * Validate agent options against the action manifest, fill defaults, and drop nothing
 * silently: an unknown key is an error instead of being forwarded to plugin code.
 */
export function normalizeAgentOptions(action, input = {}) {
  if (input === undefined || input === null) input = {};
  if (!isPlainObject(input)) {
    throw new PluginAgentError('options_invalid', 'options 必须是对象。');
  }
  const definitions = new Map((action?.options || []).map((option) => [option.id, option]));
  for (const key of Object.keys(input)) {
    if (!definitions.has(key)) {
      throw new PluginAgentError('options_invalid', `未知选项：${key}`, {allowed: [...definitions.keys()]});
    }
  }
  const normalized = {};
  for (const option of definitions.values()) {
    const value = Object.hasOwn(input, option.id) ? input[option.id] : option.default;
    normalized[option.id] = optionValue(option, value);
  }
  return normalized;
}
