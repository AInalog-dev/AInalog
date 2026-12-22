/**
 * Persistent user habit preferences captured by the AInalog first-run onboarding wizard.
 *
 * Stored in localStorage under `ainalog.onboarding.v1`:
 * - agentMode: 'acp' (in-browser Agent via ACP) | 'mcp' (external Agent client via MCP)
 * - workspaceStart: 'agent-first' (single Agent window that orchestrates panels) | 'full-workbench' (Schematic + Waveforms + Simulation + Agent)
 * - remoteMode: 'ssh' (local SSH tunnel) | 'spiceowl-server' (remote spiceowl-server daemon for unattended night watch)
 */

export const ONBOARDING_STORAGE_KEY = 'ainalog.onboarding.v1';

export const DEFAULT_ONBOARDING_PREFS = Object.freeze({
  completed: false,
  agentMode: 'acp',
  workspaceStart: 'agent-first',
  remoteMode: 'spiceowl-server',
  updatedAt: null,
});

const VALID_AGENT_MODES = new Set(['acp', 'mcp']);
const VALID_WORKSPACE_STARTS = new Set(['agent-first', 'full-workbench']);
const VALID_REMOTE_MODES = new Set(['ssh', 'spiceowl-server']);

const listeners = new Set();

function resolveStorage(storage) {
  if (storage) return storage;
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

export function normalizeOnboardingPrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    completed: Boolean(src.completed),
    agentMode: VALID_AGENT_MODES.has(src.agentMode) ? src.agentMode : DEFAULT_ONBOARDING_PREFS.agentMode,
    workspaceStart: VALID_WORKSPACE_STARTS.has(src.workspaceStart)
      ? src.workspaceStart
      : DEFAULT_ONBOARDING_PREFS.workspaceStart,
    remoteMode: VALID_REMOTE_MODES.has(src.remoteMode) ? src.remoteMode : DEFAULT_ONBOARDING_PREFS.remoteMode,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : null,
  };
}

export function readOnboardingPrefs(storage = null) {
  const store = resolveStorage(storage);
  if (!store) return { ...DEFAULT_ONBOARDING_PREFS };
  try {
    const raw = store.getItem(ONBOARDING_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ONBOARDING_PREFS };
    return normalizeOnboardingPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_ONBOARDING_PREFS };
  }
}

export function writeOnboardingPrefs(patch, storage = null) {
  const current = readOnboardingPrefs(storage);
  const next = normalizeOnboardingPrefs({
    ...current,
    ...(patch && typeof patch === 'object' ? patch : {}),
    updatedAt: new Date().toISOString(),
  });
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota or private-mode failures.
    }
  }
  for (const fn of listeners) {
    try {
      fn(next);
    } catch {
      // Isolate listener errors.
    }
  }
  return next;
}

export function isOnboardingCompleted(storage = null) {
  return readOnboardingPrefs(storage).completed;
}

export function resetOnboardingPrefs(storage = null) {
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.removeItem(ONBOARDING_STORAGE_KEY);
    } catch {
      // Ignore storage failures.
    }
  }
  const next = { ...DEFAULT_ONBOARDING_PREFS };
  for (const fn of listeners) {
    try {
      fn(next);
    } catch {
      // Isolate listener errors.
    }
  }
  return next;
}

export function subscribeOnboardingPrefs(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isMcpModeFromSearch(search = '') {
  try {
    const params = new URLSearchParams(search);
    const mode = (params.get('mode') || params.get('agent') || '').trim().toLowerCase();
    return mode === 'mcp';
  } catch {
    return false;
  }
}

export function resolveEffectiveOnboardingPrefs(storage = null, search = globalThis.location?.search || '') {
  const saved = readOnboardingPrefs(storage);
  if (isMcpModeFromSearch(search)) {
    return {
      ...saved,
      completed: true,
      agentMode: 'mcp',
      workspaceStart: 'agent-first',
      fromUrl: true,
    };
  }
  return { ...saved, fromUrl: false };
}

export function isMcpSingleStageMode(prefs = null, search = globalThis.location?.search || '') {
  const p = prefs ? normalizeOnboardingPrefs(prefs) : resolveEffectiveOnboardingPrefs(null, search);
  return p.agentMode === 'mcp' && p.workspaceStart === 'agent-first';
}

const SINGLE_STAGE_PANELS = new Set(['schematic', 'waveforms', 'simulation', 'versions', 'veriloga', 'ai']);

export function resolveMcpSingleStageTarget(action, presets = {}) {
  if (!action || typeof action !== 'object') return null;
  const pickValid = (id) => (typeof id === 'string' && SINGLE_STAGE_PANELS.has(id.trim()) ? id.trim() : null);

  if (action.operation === 'open_waveforms') return 'waveforms';
  if (action.operation === 'set_dc_annotation') return 'schematic';
  if (action.operation === 'focus_panel') return pickValid(action.panel);

  if (action.operation === 'manage_panels') {
    const maxId = pickValid(action.maximize);
    if (maxId && maxId !== 'ai') return maxId;
    const focusId = pickValid(action.focus);
    if (focusId && focusId !== 'ai') return focusId;
    const presetKey = typeof action.preset === 'string' ? action.preset : '';
    if (presetKey === 'chat_only') return null;
    if (presetKey === 'full' || action.reset_layout === true) return 'schematic';
    const presetFocus = pickValid(presets?.[presetKey]?.focus);
    if (presetFocus && presetFocus !== 'ai') return presetFocus;
    const explicitOpen = Array.isArray(action.open) ? action.open.map((p) => pickValid(String(p))).filter(Boolean) : [];
    const nonAi = explicitOpen.filter((p) => p !== 'ai');
    if (nonAi.length) return nonAi[nonAi.length - 1];
    return maxId || focusId || explicitOpen[explicitOpen.length - 1] || null;
  }
  return null;
}

export function resolveDefaultWorkspacePanels(prefs) {
  const p = normalizeOnboardingPrefs(prefs);
  if (p.agentMode === 'mcp') {
    if (p.workspaceStart === 'agent-first') {
      return {
        kind: 'mcp-schematic',
        panels: ['schematic', 'waveforms', 'simulation', 'versions'],
        active: 'schematic',
      };
    }
    return { kind: 'mcp-workbench', panels: ['schematic', 'simulation', 'waveforms'], active: 'schematic' };
  }
  if (p.workspaceStart === 'agent-first') {
    return { kind: 'agent-first', panels: ['ai'], active: 'ai' };
  }
  return { kind: 'full-workbench', panels: ['schematic', 'simulation', 'waveforms', 'ai'], active: 'schematic' };
}

export function formatOnboardingSummary(prefs) {
  const p = normalizeOnboardingPrefs(prefs);
  const agentLabel = p.agentMode === 'mcp' ? 'MCP 客户端' : 'ACP 网页端';
  const layoutLabel = p.workspaceStart === 'agent-first' ? 'Agent 单窗起步' : '全功能四窗工作台';
  const remoteLabel = p.remoteMode === 'ssh' ? 'SSH 直连' : 'spiceowl-server 夜间值守';
  return `${agentLabel} · ${layoutLabel} · ${remoteLabel}`;
}
