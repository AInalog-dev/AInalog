import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_ONBOARDING_PREFS,
  ONBOARDING_STORAGE_KEY,
  readOnboardingPrefs,
  writeOnboardingPrefs,
  isOnboardingCompleted,
  resetOnboardingPrefs,
  subscribeOnboardingPrefs,
  formatOnboardingSummary,
  resolveDefaultWorkspacePanels,
  isMcpModeFromSearch,
  isMcpSingleStageMode,
  resolveMcpSingleStageTarget,
  resolveEffectiveOnboardingPrefs,
} from '../../apps/web/studio/onboarding-prefs.js';
import { ONBOARDING_ILLUSTRATIONS } from '../../apps/web/studio/onboarding-illustrations.js';
import { ONBOARDING_STEPS } from '../../apps/web/studio/onboarding-modal.js';

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

test('onboarding preferences default, persist, notify subscribers, and reset', () => {
  const storage = makeMemoryStorage();
  assert.deepEqual(readOnboardingPrefs(storage), DEFAULT_ONBOARDING_PREFS);
  assert.equal(isOnboardingCompleted(storage), false);

  const seen = [];
  const off = subscribeOnboardingPrefs((prefs) => seen.push(prefs));

  const saved = writeOnboardingPrefs({
    completed: true,
    agentMode: 'mcp',
    workspaceStart: 'agent-first',
    remoteMode: 'ssh',
  }, storage);

  assert.equal(saved.completed, true);
  assert.equal(saved.agentMode, 'mcp');
  assert.equal(saved.workspaceStart, 'agent-first');
  assert.equal(saved.remoteMode, 'ssh');
  assert.ok(typeof saved.updatedAt === 'string');
  assert.equal(isOnboardingCompleted(storage), true);
  assert.ok(storage.getItem(ONBOARDING_STORAGE_KEY));
  assert.equal(seen.length, 1);
  assert.equal(formatOnboardingSummary(saved), 'MCP 客户端 · Agent 单窗起步 · SSH 直连');

  off();
  const afterReset = resetOnboardingPrefs(storage);
  assert.equal(afterReset.completed, false);
  assert.equal(isOnboardingCompleted(storage), false);
});

test('onboarding steps cover all 3 questions with 2 visual choices each', () => {
  assert.equal(ONBOARDING_STEPS.length, 3);
  assert.deepEqual(
    ONBOARDING_STEPS.map((s) => s.id),
    ['agentMode', 'workspaceStart', 'remoteMode'],
  );
  for (const step of ONBOARDING_STEPS) {
    assert.equal(step.options.length, 2);
    for (const opt of step.options) {
      assert.ok(opt.title.length > 0);
      assert.ok(opt.summary.length > 0);
      assert.ok(ONBOARDING_ILLUSTRATIONS[opt.illustration]?.includes('<svg'));
    }
  }
});

test('resolveDefaultWorkspacePanels opens single-group stacked workbench tabs in MCP agent-first mode and omits redundant AI pane in MCP workbench', () => {
  assert.deepEqual(
    resolveDefaultWorkspacePanels({ agentMode: 'mcp', workspaceStart: 'agent-first' }),
    {
      kind: 'mcp-schematic',
      panels: ['schematic', 'waveforms', 'simulation', 'versions'],
      active: 'schematic',
    },
  );
  assert.deepEqual(
    resolveDefaultWorkspacePanels({ agentMode: 'mcp', workspaceStart: 'full-workbench' }),
    { kind: 'mcp-workbench', panels: ['schematic', 'simulation', 'waveforms'], active: 'schematic' },
  );
  assert.deepEqual(
    resolveDefaultWorkspacePanels({ agentMode: 'acp', workspaceStart: 'agent-first' }),
    { kind: 'agent-first', panels: ['ai'], active: 'ai' },
  );
  assert.deepEqual(
    resolveDefaultWorkspacePanels({ agentMode: 'acp', workspaceStart: 'full-workbench' }),
    { kind: 'full-workbench', panels: ['schematic', 'simulation', 'waveforms', 'ai'], active: 'schematic' },
  );
});

test('?mode=mcp URL forces clean MCP companion preferences without blocking onboarding modal', () => {
  const storage = makeMemoryStorage();
  assert.equal(isMcpModeFromSearch('?layout=dockview&mode=mcp'), true);
  assert.equal(isMcpModeFromSearch('?agent=mcp'), true);
  assert.equal(isMcpModeFromSearch('?layout=dockview&demo=1'), false);

  const eff = resolveEffectiveOnboardingPrefs(storage, '?layout=dockview&mode=mcp');
  assert.equal(eff.completed, true);
  assert.equal(eff.agentMode, 'mcp');
  assert.equal(eff.workspaceStart, 'agent-first');
  assert.equal(eff.fromUrl, true);
  assert.deepEqual(resolveDefaultWorkspacePanels(eff), {
    kind: 'mcp-schematic',
    panels: ['schematic', 'waveforms', 'simulation', 'versions'],
    active: 'schematic',
  });
  assert.equal(isMcpSingleStageMode(eff), true);
  assert.equal(isMcpSingleStageMode({ agentMode: 'acp', workspaceStart: 'agent-first' }), false);
  assert.equal(isMcpSingleStageMode({ agentMode: 'mcp', workspaceStart: 'full-workbench' }), false);
});

test('resolveMcpSingleStageTarget schedules exactly one sidebar panel per MCP directive without opening redundant AI panes', () => {
  const presets = {
    chat_only: { focus: 'ai' },
    schematic: { focus: 'schematic' },
    simulate: { focus: 'simulation' },
    analyze: { focus: 'waveforms' },
    waveforms: { focus: 'waveforms' },
  };
  assert.equal(resolveMcpSingleStageTarget({ operation: 'open_waveforms' }, presets), 'waveforms');
  assert.equal(resolveMcpSingleStageTarget({ operation: 'set_dc_annotation' }, presets), 'schematic');
  assert.equal(resolveMcpSingleStageTarget({ operation: 'focus_panel', panel: 'simulation' }, presets), 'simulation');
  assert.equal(resolveMcpSingleStageTarget({ operation: 'manage_panels', preset: 'analyze' }, presets), 'waveforms');
  assert.equal(resolveMcpSingleStageTarget({ operation: 'manage_panels', preset: 'simulate' }, presets), 'simulation');
  assert.equal(resolveMcpSingleStageTarget({ operation: 'manage_panels', preset: 'chat_only' }, presets), null);
  assert.equal(
    resolveMcpSingleStageTarget({ operation: 'manage_panels', open: ['schematic', 'waveforms', 'ai'] }, presets),
    'waveforms',
  );
  assert.equal(
    resolveMcpSingleStageTarget({ operation: 'manage_panels', open: ['schematic', 'waveforms'], focus: 'schematic' }, presets),
    'schematic',
  );
});
