// Build the read-only, JSON-safe circuit context handed to a plugin action.
import {PLUGIN_RNL_VERSION} from './manifest.js';
import {parseEditableScope} from '../schematic-editor/rnl-codec.js';

function selectionObject(doc, selected) {
  if (!Number.isInteger(selected) || selected < 0) return null;
  const object = doc?.objects?.[selected];
  return object ? {kind: object.kind, name: object.name} : null;
}

function paramsObject(params) {
  if (Array.isArray(params)) {
    return Object.fromEntries(params.map((param) => [param?.name, param?.value]).filter(([name]) => name));
  }
  return {...(params || {})};
}

function instanceContext(parsed, instance) {
  const placement = parsed.placements.get(instance.name) || null;
  return {
    name: instance.name,
    model: instance.model,
    nodes: [...instance.nodes],
    params: paramsObject(instance.params),
    symbol: parsed.symbolBindings.get(instance.name) || null,
    at: placement ? {x: placement.x, y: placement.y, orient: placement.orient || 'R0'} : null,
  };
}

export function buildPluginContext({
  manifest,
  action,
  scopeName = '(top)',
  text,
  doc = null,
  current = null,
  selected = null,
  project = null,
} = {}) {
  const parsed = parseEditableScope(text, scopeName);
  const selection = selectionObject(doc, selected);
  const instances = parsed.instances.map((instance) => instanceContext(parsed, instance));
  const usages = (doc?.objects || [])
    .filter((object) => object.kind === 'usage')
    .slice(0, 200)
    .map((object) => ({name: object.name}));

  return {
    apiVersion: '1.0',
    plugin: {
      id: manifest?.id || '',
      name: manifest?.name || '',
      version: manifest?.version || '',
    },
    action: {
      id: action?.id || '',
      title: action?.title || '',
      category: action?.category || 'other',
    },
    rnl: {language: PLUGIN_RNL_VERSION},
    document: {
      path: current?.path || '',
      dialect: 'spectre',
      scope: {
        name: scopeName,
        kind: scopeName === '(top)' ? 'top' : 'subckt',
        text,
      },
      instances,
      nets: [...parsed.netNames].slice(0, 2000).map((name) => ({name})),
      usages,
    },
    selection,
    project: project ? {
      libraryId: project.libraryId || null,
      libraryName: project.libraryName || null,
      cellId: project.cellId || null,
      cellName: project.cellName || null,
    } : null,
  };
}

export function selectionMatches(action, selection) {
  const target = action?.target || {selection: 'optional', kinds: []};
  if (target.selection === 'none') return true;
  if (!selection || !target.kinds.length) return target.selection !== 'required' || Boolean(selection);
  if (target.kinds.length && !target.kinds.includes(selection.kind)) return false;
  return true;
}
