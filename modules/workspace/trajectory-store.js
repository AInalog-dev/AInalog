/**
 * Per-project (per-library) AI Co-Design Trajectory store & schematic-grouped timeline builder.
 *
 * Pure shared browser module: zero imports from apps/, safe under headless Node.js.
 *
 * Guarantees:
 * - Each project / library (`libKey`) stores its own isolated trajectory in memory and storage.
 * - Switching to another lib restores that lib's trajectory (or starts empty if untouched).
 * - Creating a new lib (`clear: true`) starts with a cleanly cleared trajectory.
 * - Switching to a new schematic inside the SAME lib keeps all trajectories in that lib,
 *   grouping them by schematic so previous schematics collapse cleanly while the active
 *   schematic stays expanded.
 */

export const TRAJECTORY_STORAGE_KEY = 'ainalog.codesign.trajectories.v1';
export const MAX_STORED_PROJECTS = 30;
export const MAX_STORED_STEPS_PER_PROJECT = 120;

const FIVE_T_OTA_ALIASES = new Set([
  'five-t-ota',
  'five_t_ota',
  '5t-ota',
  '5t_ota',
  'ota',
  'reference',
  'five-t-ota.scs',
  '5t-ota 五管跨导运放',
  '5t-ota · 五管跨导运放',
]);

const GENERIC_PROJECT_NAMES = new Set([
  '',
  'agent circuit',
  'imported-netlist',
  'imported_netlist',
  'exported_schematic',
  'exported_schematic.scs',
  'agent_circuit',
  'agent_circuit.scs',
]);

const VIRTUOSO_VIEW_RE = /^(?:schematic|symbol|maestro|adexl|spectre|veriloga|layout|config|functional)$/i;

export function normalizeScopeKey(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return '';
  return s
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9._:/\-\u4e00-\u9fff]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 160);
}

function stripFileExt(name) {
  const clean = String(name ?? '').trim().split(/[\\/]/).pop() || '';
  return clean.replace(/\.(?:scs|sp|spi|cir|cdl|net|rnl|va|vams)$/i, '');
}

/**
 * Infer Virtuoso `{ libName, cellName }` from a canonical OA path such as
 * `/eda/work/2026_PIPETISAR_RESEARCH4/tb_const_gain_amplifier/schematic`
 * or `.../schematic/sch.oa`.
 */
export function inferVirtuosoLibFromPath(remotePath) {
  const raw = String(remotePath ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!raw || !raw.includes('/')) return null;
  const parts = raw.split('/').filter(Boolean);
  if (parts.length < 3) return null;
  let end = parts.length - 1;
  if (/\.[a-z0-9]{1,6}$/i.test(parts[end]) && end >= 3) end -= 1;
  if (VIRTUOSO_VIEW_RE.test(parts[end]) && end >= 2) {
    const cellName = parts[end - 1];
    const libName = parts[end - 2];
    if (libName && cellName && !['home', 'users', 'tmp', 'var', 'opt', 'etc', 'eda'].includes(libName.toLowerCase())) {
      return { libName, cellName };
    }
  }
  return null;
}

function matchKnownLibrary(candidates, knownLibraries) {
  if (!Array.isArray(knownLibraries) || !knownLibraries.length) return null;
  const lowered = candidates
    .map(c => String(c ?? '').trim().toLowerCase())
    .filter(Boolean);
  if (!lowered.length) return null;
  for (const lib of knownLibraries) {
    if (!lib || !lib.id) continue;
    const keys = [lib.id, lib.name, lib.displayName]
      .map(v => String(v ?? '').trim().toLowerCase())
      .filter(Boolean);
    if (lowered.some(cand => keys.includes(cand))) {
      return lib;
    }
  }
  return null;
}

/**
 * Resolve any AInalog circuit descriptor (reference, built-in/local library,
 * remote Virtuoso/SSH export, local drag-and-drop import, or AI chipdock_action)
 * into a canonical `{ libKey, libLabel, schematicKey, schematicLabel }`.
 */
export function resolveTrajectoryScope(input = {}, { currentScope = null, knownLibraries = [] } = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const rawLibId = String(src.libraryId ?? src.library_id ?? '').trim();
  const rawLibName = String(src.libName ?? src.lib_name ?? src.libraryName ?? src.library_name ?? '').trim();
  const rawProjectId = String(src.projectId ?? src.project_id ?? '').trim();
  const rawProjectName = String(src.projectName ?? src.project_name ?? src.project ?? '').trim();
  const rawCellId = String(src.cellId ?? src.cell_id ?? '').trim();
  const rawCellName = String(src.cellName ?? src.cell_name ?? '').trim();
  const rawFileName = String(src.fileName ?? src.file_name ?? '').trim();
  const rawRemotePath = String(src.remotePath ?? src.remote_path ?? '').trim();
  const clean = Boolean(src.clean);

  const fileStem = stripFileExt(rawFileName);
  const virt = inferVirtuosoLibFromPath(rawRemotePath);

  // 1. Built-in 5T-OTA reference showcase
  const refTokens = [rawProjectId, rawProjectName, rawCellId, rawCellName, rawFileName]
    .map(v => v.toLowerCase())
    .filter(Boolean);
  if (
    src.kind === 'reference' ||
    (rawLibId === 'basics' && rawCellId === 'five-t-ota') ||
    (!rawLibId && !rawLibName && refTokens.some(t => FIVE_T_OTA_ALIASES.has(t)))
  ) {
    return {
      libKey: 'lib:five-t-ota',
      libLabel: '5T-OTA · 五管跨导运放',
      schematicKey: 'five-t-ota',
      schematicLabel: 'five-t-ota.scs',
    };
  }

  // 2. Direct library ID (local/published Library Manager or create_library)
  if (rawLibId) {
    const matched = matchKnownLibrary([rawLibId], knownLibraries);
    const id = matched?.id || rawLibId;
    const label = String(src.libLabel || rawLibName || matched?.displayName || matched?.name || id).trim();
    const sKeyRaw = rawCellId || rawCellName || fileStem;
    const sLabel = String(src.schematicLabel || rawCellName || rawCellId || rawFileName || '').trim();
    return {
      libKey: `lib:${normalizeScopeKey(id)}`,
      libLabel: label,
      schematicKey: normalizeScopeKey(sKeyRaw),
      schematicLabel: sLabel,
    };
  }

  // 3. Match against known local libraries (handles load_rnl sending library name instead of id)
  const knownMatch = matchKnownLibrary([rawLibName, rawProjectId, rawProjectName], knownLibraries);
  if (knownMatch) {
    const sKeyRaw = rawCellId || rawCellName || virt?.cellName || fileStem;
    const sLabel = String(src.schematicLabel || rawCellName || rawCellId || virt?.cellName || rawFileName || '').trim();
    return {
      libKey: `lib:${normalizeScopeKey(knownMatch.id)}`,
      libLabel: String(knownMatch.displayName || knownMatch.name || knownMatch.id),
      schematicKey: normalizeScopeKey(sKeyRaw),
      schematicLabel: sLabel,
    };
  }

  // 4. Explicit Virtuoso / local lib_name or inferred Virtuoso path
  const explicitLib = rawLibName || virt?.libName || '';
  if (explicitLib) {
    const sKeyRaw = rawCellId || rawCellName || virt?.cellName || fileStem;
    const sLabel = String(src.schematicLabel || rawCellName || rawCellId || virt?.cellName || rawFileName || '').trim();
    return {
      libKey: `lib:${normalizeScopeKey(explicitLib)}`,
      libLabel: explicitLib,
      schematicKey: normalizeScopeKey(sKeyRaw),
      schematicLabel: sLabel,
    };
  }

  // 5. Explicit non-generic projectName / projectId (e.g., new_project, local import)
  const candProject = rawProjectName || rawProjectId;
  if (candProject && !GENERIC_PROJECT_NAMES.has(candProject.toLowerCase())) {
    const sKeyRaw = rawCellId || rawCellName || fileStem || candProject;
    const sLabel = String(src.schematicLabel || rawCellName || rawCellId || rawFileName || candProject).trim();
    return {
      libKey: `lib:${normalizeScopeKey(candProject)}`,
      libLabel: candProject,
      schematicKey: normalizeScopeKey(sKeyRaw),
      schematicLabel: sLabel,
    };
  }

  // 6. Fallback: inherit active lib when not explicitly creating a clean new project
  const sKeyRaw = rawCellId || rawCellName || fileStem;
  const sLabel = String(src.schematicLabel || rawCellName || rawCellId || rawFileName || '').trim();
  if (!clean && currentScope?.libKey) {
    return {
      libKey: currentScope.libKey,
      libLabel: currentScope.libLabel || currentScope.libKey,
      schematicKey: normalizeScopeKey(sKeyRaw) || currentScope.schematicKey || '',
      schematicLabel: sLabel || currentScope.schematicLabel || '',
    };
  }

  const fallbackToken = sKeyRaw || 'workspace';
  return {
    libKey: `lib:${normalizeScopeKey(fallbackToken)}`,
    libLabel: sLabel || fallbackToken,
    schematicKey: normalizeScopeKey(fallbackToken),
    schematicLabel: sLabel || fallbackToken,
  };
}

/**
 * Strip bulky netlist/file blobs from a step before persisting to localStorage
 * while keeping all timeline & replay metadata intact.
 */
export function stripStepForStorage(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const clean = {
    schema: ev.schema || 'chipdock.workspace-event.v1',
    seq: Number.isInteger(ev.seq) ? ev.seq : 0,
    ts: String(ev.ts || ''),
    actor: String(ev.actor || 'ai'),
    kind: String(ev.kind || 'step_note'),
    title: String(ev.title || '协同步骤').slice(0, 240),
    project_id: ev.project_id || null,
    lib_key: ev.lib_key || null,
    lib_label: ev.lib_label || null,
    schematic_key: ev.schematic_key || null,
    schematic_label: ev.schematic_label || null,
    file_path: ev.file_path || null,
    source_sha256: ev.source_sha256 || null,
    changes: Array.isArray(ev.changes) ? ev.changes.slice(0, 12) : [],
    sim: ev.sim && typeof ev.sim === 'object' ? {
      ...(ev.sim.backend ? { backend: ev.sim.backend } : {}),
      ...(ev.sim.run_id ? { run_id: ev.sim.run_id } : {}),
      ...(ev.sim.status ? { status: ev.sim.status } : {}),
      ...(ev.sim.tool ? { tool: ev.sim.tool } : {}),
      ...(ev.sim.metrics && typeof ev.sim.metrics === 'object' ? { metrics: ev.sim.metrics } : {}),
    } : null,
    waveforms: ev.waveforms && typeof ev.waveforms === 'object' ? {
      ...(ev.waveforms.run_id ? { run_id: ev.waveforms.run_id } : {}),
      ...(ev.waveforms.view_id ? { view_id: ev.waveforms.view_id } : {}),
      ...(ev.waveforms.mode ? { mode: ev.waveforms.mode } : {}),
      ...(ev.waveforms.stage_revision ? { stage_revision: ev.waveforms.stage_revision } : {}),
      ...(ev.waveforms.title ? { title: String(ev.waveforms.title).slice(0, 180) } : {}),
      ...(ev.waveforms.focus_reason ? { focus_reason: String(ev.waveforms.focus_reason).slice(0, 240) } : {}),
      ...(typeof ev.waveforms.compare_prev === 'boolean' ? { compare_prev: ev.waveforms.compare_prev } : {}),
    } : null,
    milestone: ev.milestone && typeof ev.milestone === 'object' ? {
      version: String(ev.milestone.version || '').slice(0, 40),
      title: String(ev.milestone.title || '').slice(0, 180),
      status: String(ev.milestone.status || 'in_progress').slice(0, 32),
      reason_unmet: String(ev.milestone.reason_unmet || '').slice(0, 600),
      circuit_changes: String(ev.milestone.circuit_changes || '').slice(0, 800),
      metrics: ev.milestone.metrics && typeof ev.milestone.metrics === 'object' ? ev.milestone.metrics : {},
      run_id: ev.milestone.run_id || null,
      steps: Array.isArray(ev.milestone.steps) ? ev.milestone.steps.slice(0, 16) : [],
      logged_at: ev.milestone.logged_at || null,
    } : null,
    step: ev.step || null,
    meta: null,
  };
  return clean;
}

export function readStoredTrajectories(storage, storageKey = TRAJECTORY_STORAGE_KEY) {
  const out = new Map();
  if (!storage || typeof storage.getItem !== 'function') return out;
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return out;
    const parsed = JSON.parse(raw);
    const projects = parsed?.projects && typeof parsed.projects === 'object' ? parsed.projects : null;
    if (!projects) return out;
    for (const [libKey, rec] of Object.entries(projects)) {
      if (!libKey || !rec || typeof rec !== 'object') continue;
      const rawSteps = Array.isArray(rec.steps) ? rec.steps.map(stripStepForStorage).filter(Boolean) : [];
      const steps = rawSteps.slice(-MAX_STORED_STEPS_PER_PROJECT);
      let latestSeq = Number.isInteger(rec.latestSeq) && rec.latestSeq >= 0 ? rec.latestSeq : 0;
      for (const s of steps) {
        if (Number.isInteger(s.seq) && s.seq > latestSeq) latestSeq = s.seq;
      }
      out.set(libKey, {
        libKey,
        libLabel: String(rec.libLabel || libKey),
        updatedAt: Number(rec.updatedAt) || 0,
        cleared: Boolean(rec.cleared),
        latestSeq,
        activeStepSeq: Number.isInteger(rec.activeStepSeq) ? rec.activeStepSeq : (steps.at(-1)?.seq ?? null),
        activeSchematicKey: String(rec.activeSchematicKey || ''),
        activeSchematicLabel: String(rec.activeSchematicLabel || ''),
        steps,
      });
    }
  } catch {
    return new Map();
  }
  return out;
}

export function writeStoredTrajectories(storage, projectsMap, storageKey = TRAJECTORY_STORAGE_KEY) {
  if (!storage || typeof storage.setItem !== 'function' || !(projectsMap instanceof Map)) return false;
  const entries = [...projectsMap.values()]
    .filter(rec => rec && rec.libKey)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, MAX_STORED_PROJECTS);

  const attemptWrite = (maxProjects, maxSteps) => {
    const projects = {};
    for (const rec of entries.slice(0, maxProjects)) {
      const steps = Array.isArray(rec.steps)
        ? rec.steps.slice(-maxSteps).map(stripStepForStorage).filter(Boolean)
        : [];
      projects[rec.libKey] = {
        libKey: rec.libKey,
        libLabel: String(rec.libLabel || rec.libKey),
        updatedAt: Number(rec.updatedAt) || Date.now(),
        ...(rec.cleared ? { cleared: true } : {}),
        latestSeq: Number.isInteger(rec.latestSeq) ? rec.latestSeq : 0,
        activeStepSeq: Number.isInteger(rec.activeStepSeq) ? rec.activeStepSeq : null,
        activeSchematicKey: String(rec.activeSchematicKey || ''),
        activeSchematicLabel: String(rec.activeSchematicLabel || ''),
        steps,
      };
    }
    storage.setItem(storageKey, JSON.stringify({ version: 1, projects }));
    return true;
  };

  for (const [mp, ms] of [
    [MAX_STORED_PROJECTS, MAX_STORED_STEPS_PER_PROJECT],
    [16, 60],
    [8, 30],
    [4, 15],
    [2, 6],
    [1, 3],
  ]) {
    try {
      return attemptWrite(mp, ms);
    } catch {}
  }
  return false;
}

/**
 * Group steps belonging to one library by schematic so that:
 * - Each schematic inside the library has its own cleanly numbered train-route timeline.
 * - Previous / non-active schematics are marked `isActive: false` (collapsed by default in UI).
 * - The currently open schematic is marked `isActive: true` (expanded by default in UI) and
 *   placed last (bottom) so live progress stays cleanly focused right above the fold.
 */
export function buildSchematicGroupedTimeline(rawSteps, activeStepSeq = null, {
  activeSchematicKey = '',
  activeSchematicLabel = '',
  buildTimeline,
} = {}) {
  if (typeof buildTimeline !== 'function') {
    throw new Error('buildSchematicGroupedTimeline requires a buildTimeline callback');
  }
  const list = Array.isArray(rawSteps) ? rawSteps : [];
  const normActiveKey = normalizeScopeKey(activeSchematicKey);
  const byKey = new Map();
  const order = [];

  let lastKey = '';
  for (const step of list) {
    if (!step || typeof step !== 'object') continue;
    const explicitKey = normalizeScopeKey(
      step.schematic_key || step.schematicKey || stripFileExt(step.file_path) || '',
    );
    const key = explicitKey || lastKey || normActiveKey || '__default__';
    if (explicitKey) lastKey = explicitKey;
    const label = String(
      step.schematic_label || step.schematicLabel
      || (explicitKey && step.file_path ? String(step.file_path).split(/[\\/]/).pop() : '')
      || (key === normActiveKey ? activeSchematicLabel : '')
      || (key === '__default__' ? '当前原理图' : key),
    ).trim();
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = { key, label, steps: [] };
      byKey.set(key, bucket);
      order.push(key);
    } else if (label && bucket.label === key && label !== key) {
      bucket.label = label;
    }
    bucket.steps.push(step);
  }

  // Ensure the currently active schematic always appears when other schematics exist in this lib
  if (normActiveKey && byKey.size > 0 && !byKey.has(normActiveKey)) {
    byKey.set(normActiveKey, {
      key: normActiveKey,
      label: String(activeSchematicLabel || activeSchematicKey || normActiveKey).trim(),
      steps: [],
    });
    order.push(normActiveKey);
  } else if (normActiveKey && byKey.has(normActiveKey) && activeSchematicLabel) {
    byKey.get(normActiveKey).label = String(activeSchematicLabel).trim();
  }

  // Order: inactive (collapsed) schematics first in discovery order, active schematic last
  const effectiveActiveKey = normActiveKey || order[order.length - 1] || '';
  const orderedKeys = [
    ...order.filter(k => k !== effectiveActiveKey),
    ...order.filter(k => k === effectiveActiveKey),
  ];

  const groups = orderedKeys.map((key) => {
    const bucket = byKey.get(key);
    const tl = buildTimeline(bucket.steps, activeStepSeq);
    const isActive = key === effectiveActiveKey;
    const lastStation = tl.stations[tl.stations.length - 1] || null;
    return {
      key,
      label: bucket.label || key,
      isActive,
      collapsedByDefault: !isActive,
      timeline: tl,
      totalStations: tl.totalStations,
      totalMinorSteps: tl.totalMinorSteps,
      latestStation: lastStation,
      latestStatus: lastStation?.status || '',
      latestVersion: lastStation?.version || '',
      latestTitle: lastStation?.title || '',
    };
  });

  const activeGroup = groups.find(g => g.isActive) || groups[groups.length - 1] || null;
  const inactiveGroups = groups.filter(g => !g.isActive && g.totalStations > 0);
  const totalStations = groups.reduce((acc, g) => acc + g.totalStations, 0);
  const totalMinorSteps = groups.reduce((acc, g) => acc + g.totalMinorSteps, 0);
  const collapsedStations = inactiveGroups.reduce((acc, g) => acc + g.totalStations, 0);
  const hasMultipleSchematics = groups.length > 1 && inactiveGroups.length > 0;

  return {
    groups,
    activeGroup,
    inactiveGroups,
    hasMultipleSchematics,
    totalStations,
    totalMinorSteps,
    collapsedGroupsCount: inactiveGroups.length,
    collapsedStations,
  };
}
