import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAgentCatalog,
  normalizeAgentOptions,
  resolveAgentTarget,
  PluginAgentError,
} from '../../apps/web/studio/plugins/agent.js';
import {validateManifest} from '../../apps/web/studio/plugins/manifest.js';

function action(overrides = {}) {
  return {
    id: 'generate',
    title: '生成',
    category: 'generator',
    target: {selection: 'required', kinds: ['instance']},
    outputs: ['proposal'],
    options: [
      {id: 'sizeRatio', label: '比例', type: 'number', default: 4, min: 1, max: 64},
      {id: 'nmosModel', label: 'NMOS 模型', type: 'string', default: ''},
      {id: 'enabled', label: '启用', type: 'boolean', default: true},
    ],
    agent: {callable: true, hint: '选择尾管后生成偏置'},
    ...overrides,
  };
}

function record(overrides = {}) {
  return {
    enabled: true,
    manifest: {
      id: 'com.example.bias',
      name: '偏置插件',
      version: '1.0.0',
      description: '生成镜像偏置',
      author: 'example',
      contributes: {actions: [action()]},
    },
    ...overrides,
  };
}

test('catalog exposes only enabled, callable actions without source', () => {
  const catalog = buildAgentCatalog([
    record(),
    record({enabled: false}),
    record({
      manifest: {
        id: 'com.example.optout',
        name: '不暴露',
        version: '1.0.0',
        contributes: {actions: [action({id: 'hidden', agent: {callable: false}})]},
      },
    }),
  ], {revision: 7});
  assert.equal(catalog.schema, 'chipdock.plugin-catalog.v1');
  assert.equal(catalog.revision, 7);
  assert.equal(catalog.plugins.length, 1);
  assert.equal(catalog.plugins[0].id, 'com.example.bias');
  const listed = catalog.plugins[0].actions[0];
  assert.equal(listed.callable, true);
  assert.equal(listed.hint, '选择尾管后生成偏置');
  assert.equal(listed.input_schema.properties.sizeRatio.minimum, 1);
  assert.equal(listed.input_schema.properties.sizeRatio.default, 4);
  assert.equal('source' in listed, false);
});

test('custom input schema replaces the derived option schema', () => {
  const manifest = {
    id: 'com.example.custom',
    name: 'Custom',
    version: '1.0.0',
    contributes: {
      actions: [action({
        agent: {callable: true, inputSchema: {type: 'object', properties: {target: {type: 'string'}}}},
      })],
    },
  };
  const catalog = buildAgentCatalog([{enabled: true, manifest}]);
  assert.deepEqual(catalog.plugins[0].actions[0].input_schema, {
    type: 'object',
    properties: {target: {type: 'string'}},
  });
});

test('target name resolves to a viewer object index', () => {
  const doc = {objects: [
    {kind: 'net', name: 'vdd'},
    {kind: 'instance', name: 'M5'},
    {kind: 'instance', name: 'M6'},
  ]};
  const resolved = resolveAgentTarget({
    doc,
    action: action(),
    target: 'M5',
    currentSelection: null,
  });
  assert.equal(resolved.index, 1);
  assert.deepEqual(resolved.object, {kind: 'instance', name: 'M5'});
});

test('ambiguous target without kind is rejected with candidates', () => {
  const doc = {objects: [
    {kind: 'instance', name: 'M5'},
    {kind: 'usage', name: 'M5'},
  ]};
  assert.throws(
    () => resolveAgentTarget({
      doc,
      action: action({target: {selection: 'optional', kinds: []}}),
      target: {name: 'M5'},
    }),
    (error) => error instanceof PluginAgentError
      && error.code === 'target_not_found'
      && error.details.candidates.length === 2,
  );
});

test('required target falls back to the canvas selection and rejects wrong kinds', () => {
  const doc = {objects: [{kind: 'instance', name: 'M5'}, {kind: 'net', name: 'vbias'}]};
  const fromSelection = resolveAgentTarget({
    doc,
    action: action(),
    currentSelection: {kind: 'instance', name: 'M5'},
  });
  assert.equal(fromSelection.index, 0);
  assert.throws(
    () => resolveAgentTarget({doc, action: action(), currentSelection: 1}),
    (error) => error.code === 'target_required',
  );
  assert.throws(
    () => resolveAgentTarget({doc, action: action({target: {selection: 'none', kinds: []}}), target: 'M5'}),
    (error) => error.code === 'target_not_allowed',
  );
});

test('agent options fill defaults and reject unknown or out-of-range values', () => {
  const options = normalizeAgentOptions(action(), {nmosModel: 'nmos_180'});
  assert.deepEqual(options, {sizeRatio: 4, nmosModel: 'nmos_180', enabled: true});
  assert.throws(
    () => normalizeAgentOptions(action(), {unknown: 1}),
    (error) => error.code === 'options_invalid' && /未知选项/.test(error.message),
  );
  assert.throws(
    () => normalizeAgentOptions(action(), {sizeRatio: 0}),
    (error) => error.code === 'options_invalid' && /不能小于/.test(error.message),
  );
});

test('manifest accepts an agent schema and rejects invalid agent metadata', () => {
  const valid = validateManifest({
    id: 'com.example.agent',
    name: 'Agent',
    version: '1.0.0',
    apiVersion: '1.0',
    rnl: '0.3',
    entry: 'main.js',
    permissions: ['read:circuit', 'propose:edit'],
    contributes: {
      actions: [{
        id: 'generate',
        title: '生成',
        category: 'generator',
        target: {selection: 'required', kinds: ['instance']},
        outputs: ['proposal'],
        agent: {callable: true, inputSchema: {type: 'object', properties: {}}},
      }],
    },
  });
  assert.equal(valid.ok, true, valid.errors.join(' '));
  assert.equal(valid.manifest.contributes.actions[0].agent.callable, true);

  const invalid = validateManifest({
    id: 'com.example.agent',
    name: 'Agent',
    version: '1.0.0',
    apiVersion: '1.0',
    rnl: '0.3',
    entry: 'main.js',
    permissions: ['read:circuit'],
    contributes: {
      actions: [{
        id: 'check',
        title: '检查',
        category: 'analyzer',
        target: {selection: 'none', kinds: []},
        outputs: ['report'],
        agent: {inputSchema: []},
      }],
    },
  });
  assert.equal(invalid.ok, false);
  assert.match(invalid.errors.join(' '), /inputSchema/);
});
