import test from 'node:test';
import assert from 'node:assert/strict';
import {validateManifest, PluginValidationError, assertManifest} from '../../apps/web/studio/plugins/manifest.js';

function base(overrides = {}) {
  return {
    id: 'com.example.test-plugin',
    name: '测试插件',
    version: '1.0.0',
    apiVersion: '1.0',
    rnl: '0.4',
    entry: 'main.js',
    permissions: ['read:circuit'],
    contributes: {
      actions: [{
        id: 'check',
        title: '检查',
        category: 'analyzer',
        target: {selection: 'none', kinds: []},
        outputs: ['report'],
      }],
    },
    ...overrides,
  };
}

test('valid manifest normalizes defaults', () => {
  const result = validateManifest(base());
  assert.equal(result.ok, true, result.errors.join(' '));
  assert.equal(result.manifest.contributes.actions[0].placement, 'host');
  assert.equal(result.manifest.contributes.actions[0].timeoutMs, 10000);
});

test('legacy plugin manifests still accept RNL 0.3', () => {
  assert.equal(validateManifest(base({rnl: '0.3'})).ok, true);
});

test('manifest rejects a non reverse-DNS id', () => {
  const result = validateManifest(base({id: 'test'}));
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /反向域名/);
});

test('manifest requires read:circuit', () => {
  const result = validateManifest(base({permissions: []}));
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /read:circuit/);
});

test('proposal action requires propose:edit', () => {
  const manifest = base();
  manifest.contributes.actions[0].outputs = ['proposal'];
  const result = validateManifest(manifest);
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /propose:edit/);
});

test('duplicate action ids are rejected', () => {
  const manifest = base();
  manifest.contributes.actions.push({...manifest.contributes.actions[0]});
  const result = validateManifest(manifest);
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /重复/);
});

test('reserved extension points are rejected explicitly', () => {
  const manifest = base();
  manifest.contributes.panels = [];
  const result = validateManifest(manifest);
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /panels/);
});

test('agent metadata is normalized and callable defaults to true', () => {
  const manifest = base();
  manifest.contributes.actions[0].agent = {hint: '检查当前电路'};
  const result = validateManifest(manifest);
  assert.equal(result.ok, true, result.errors.join(' '));
  const agent = result.manifest.contributes.actions[0].agent;
  assert.equal(agent.callable, true);
  assert.equal(agent.hint, '检查当前电路');
  assert.equal(agent.inputSchema, null);
});

test('agent input schema must be a bounded JSON object', () => {
  const manifest = base();
  manifest.contributes.actions[0].agent = {inputSchema: []};
  const result = validateManifest(manifest);
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /inputSchema/);

  manifest.contributes.actions[0].agent = {callable: 'yes'};
  const badCallable = validateManifest(manifest);
  assert.equal(badCallable.ok, false);
  assert.match(badCallable.errors.join(' '), /callable/);
});

test('entry must be a single root file', () => {
  const result = validateManifest(base({entry: 'src/main.js'}));
  assert.equal(result.ok, false);
  assert.match(result.errors.join(' '), /entry/);
});

test('assertManifest throws a typed error with all messages', () => {
  assert.throws(() => assertManifest(base({id: 'bad'})), (error) => {
    assert.ok(error instanceof PluginValidationError);
    assert.ok(error.errors.length > 0);
    return true;
  });
});
