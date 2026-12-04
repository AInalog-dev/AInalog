/**
 * Shared frontend Live Co-Design Sync engine & Design Variable parser/editor.
 *
 * Pure shared browser module: zero imports from apps/, no window.open, and
 * safe under headless Node.js test harnesses.
 *
 * Bridges:
 * - Backend SSE (`/api/workspace/events`) or companion polling (`/api/workspace/activity`)
 * - In-browser AI tool call results (`pushStep`)
 * - Live conflict protection (never overwrites unsaved human schematic edits)
 * - Design variable table extraction & layout-preserving netlist patching
 */

import {
  TRAJECTORY_STORAGE_KEY,
  buildSchematicGroupedTimeline as buildGroupedTimelineCore,
  normalizeScopeKey,
  readStoredTrajectories,
  resolveTrajectoryScope,
  writeStoredTrajectories,
} from './trajectory-store.js';

export {
  TRAJECTORY_STORAGE_KEY,
  normalizeScopeKey,
  resolveTrajectoryScope,
} from './trajectory-store.js';

const SI_SCALE = Object.freeze({
  f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, m: 1e-3,
  k: 1e3, meg: 1e6, M: 1e6, g: 1e9, G: 1e9, t: 1e12, T: 1e12,
});

export function formatEngineeringLiteral(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '—';
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(meg|[fpnuµmkMGT])?([A-Za-zΩ°%]*)$/i.exec(s);
  if (!m) return s;
  const num = Number(m[1]);
  if (!Number.isFinite(num)) return s;
  const suffix = m[2] || '';
  const unit = m[3] || '';
  if (!suffix) {
    if (Math.abs(num) >= 1e3 || (Math.abs(num) > 0 && Math.abs(num) < 1e-2)) {
      const exp = Math.max(-15, Math.min(9, Math.floor(Math.log10(Math.abs(num)) / 3) * 3));
      const pfx = ({ '-15': 'f', '-12': 'p', '-9': 'n', '-6': 'µ', '-3': 'm', '0': '', '3': 'k', '6': 'M', '9': 'G' })[exp] || '';
      const scaled = Number((num / (10 ** exp)).toPrecision(4));
      return `${scaled}${pfx ? ' ' + pfx : ''}${unit}`;
    }
    return `${Number(num.toPrecision(4))}${unit ? ' ' + unit : ''}`;
  }
  const cleanPfx = suffix.toLowerCase() === 'u' ? 'µ' : suffix.toLowerCase() === 'meg' ? 'M' : suffix;
  return `${Number(num.toPrecision(4))} ${cleanPfx}${unit}`;
}

export function numericValueOf(raw) {
  const s = String(raw ?? '').trim();
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(meg|[fpnuµmkMGT])?/i.exec(s);
  if (!m) return NaN;
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return NaN;
  const suf = m[2] || '';
  if (!suf) return base;
  const mult = SI_SCALE[suf] ?? SI_SCALE[suf.toLowerCase()] ?? 1;
  return base * mult;
}

/**
 * Parse `.param` / `parameters` global variables and key device parameters
 * from a SPICE/Spectre/RNL netlist without disturbing `@RNL` comments.
 */
export function parseDesignVariables(netlistText) {
  const vars = [];
  if (typeof netlistText !== 'string' || !netlistText) return vars;
  const lines = netlistText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const seen = new Set();

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('*') || trimmed.startsWith('//')) continue;
    const code = trimmed.split('//')[0].split(';')[0].trim();
    if (!code) continue;

    // `.param W1=12u L1=0.5u` or `parameters W1=12u L1=0.5u`
    const pm = /^(?:\.param|parameters)\s+(.+)$/i.exec(code);
    if (pm) {
      const assignRe = /([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([^\s,;()]+)/g;
      let match;
      while ((match = assignRe.exec(pm[1])) !== null) {
        const name = match[1];
        const value = match[2];
        const key = 'param:' + name;
        if (seen.has(key)) continue;
        seen.add(key);
        vars.push({
          id: key,
          scope: 'param',
          name,
          value,
          formatted: formatEngineeringLiteral(value),
          lineIndex: i,
        });
      }
      continue;
    }
  }

  // If no explicit `.param`/`parameters` block exists, extract primary device key=value sizing parameters.
  if (!vars.length) {
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('*') || trimmed.startsWith('//')) continue;
      const code = trimmed.split('//')[0].split(';')[0].trim();
      if (/^(?:simulator|global|include|subckt|ends|save|saveOptions|options|tran|ac|dc|noise|\.)/i.test(code)) continue;
      const toks = code.split(/\s+/);
      if (toks.length < 3 || !/^[A-Za-z][A-Za-z0-9_.$:-]*$/.test(toks[0])) continue;
      const inst = toks[0];
      const assignRe = /\b(w|l|m|r|c|dc|val1|id|ibias)\s*=\s*([^\s,;()]+)/gi;
      let match;
      while ((match = assignRe.exec(code)) !== null) {
        const param = match[1];
        const value = match[2];
        const key = `device:${inst}.${param}`;
        if (seen.has(key)) continue;
        seen.add(key);
        vars.push({
          id: key,
          scope: 'device',
          device: inst,
          param,
          name: `${inst}.${param}`,
          value,
          formatted: formatEngineeringLiteral(value),
          lineIndex: i,
        });
      }
    }
  }
  return vars;
}

/**
 * Apply one design variable edit cleanly in-place, preserving every other byte
 * and keeping all `@RNL` layout coordinates untouched.
 */
export function applyDesignVariableEdit(netlistText, variable, nextValue) {
  const cleanVal = String(nextValue ?? '').trim();
  if (!cleanVal || /\s/.test(cleanVal)) {
    throw new Error('参数值不能为空且不能包含空格');
  }
  const eol = netlistText.includes('\r\n') ? '\r\n' : '\n';
  const lines = netlistText.split(/\r\n|\n|\r/);
  const idx = Number(variable?.lineIndex);
  if (!Number.isInteger(idx) || idx < 0 || idx >= lines.length) {
    throw new Error('找不到对应的参数定义行');
  }
  const line = lines[idx];
  const targetName = variable.scope === 'param' ? variable.name : variable.param;
  const escaped = String(targetName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(\\b${escaped}\\s*=\\s*)([^\\s,;()]+)`, 'i');
  if (!re.test(line)) {
    throw new Error(`未在第 ${idx + 1} 行匹配到参数 ${targetName}`);
  }
  lines[idx] = line.replace(re, `$1${cleanVal}`);
  return lines.join(eol);
}

/**
 * Live AI <-> UI Co-Design Synchronization controller.
 * Supports per-library (per-project) isolated trajectory storage & schematic grouping.
 */
export function createLiveCoDesignSync({
  eventUrl = null,
  pollFn = null,
  pollIntervalMs = 2200,
  followDefault = true,
  isHumanEditing = () => false,
  initialSteps = [],
  initialScope = null,
  seedStepsByLib = null,
  storage = null,
  storageKey = TRAJECTORY_STORAGE_KEY,
  resolveEventScope = null,
  maxSteps = 120,
  EventSourceCtor = globalThis.EventSource,
} = {}) {
  let disposed = false;
  let followAI = Boolean(followDefault);
  let connected = false;
  let latestSeq = 0;
  let activeStepSeq = null;
  let pendingConflict = null;
  let pendingConflictScope = null;
  let source = null;
  let pollTimer = null;
  let reconnectTimer = null;
  let persistTimer = null;

  const normalizeScopeObj = (raw, fallback = null) => {
    const src = raw && typeof raw === 'object' ? raw : {};
    const libKey = String(src.libKey || fallback?.libKey || 'default').trim() || 'default';
    const libLabel = String(src.libLabel ?? (libKey === fallback?.libKey ? fallback?.libLabel : '') ?? '').trim();
    const schematicKey = normalizeScopeKey(src.schematicKey ?? '');
    const schematicLabel = String(src.schematicLabel ?? (schematicKey === fallback?.schematicKey ? fallback?.schematicLabel : '') ?? '').trim();
    return { libKey, libLabel, schematicKey, schematicLabel };
  };

  let currentScope = normalizeScopeObj(initialScope, { libKey: 'default', libLabel: '', schematicKey: '', schematicLabel: '' });
  const initialLibKey = currentScope.libKey;

  const projectBuckets = storage ? readStoredTrajectories(storage, storageKey) : new Map();
  let steps = [];
  const listeners = new Set();
  const schematicListeners = new Set();
  const simulationListeners = new Set();
  const waveformListeners = new Set();
  const workbenchListeners = new Set();

  function syncActiveBucket({ touch = false } = {}) {
    let bucket = projectBuckets.get(currentScope.libKey);
    if (!bucket) {
      bucket = {
        libKey: currentScope.libKey,
        libLabel: currentScope.libLabel || currentScope.libKey,
        updatedAt: Date.now(),
        cleared: false,
        latestSeq: 0,
        activeStepSeq: null,
        activeSchematicKey: currentScope.schematicKey,
        activeSchematicLabel: currentScope.schematicLabel,
        steps: [],
      };
      projectBuckets.set(currentScope.libKey, bucket);
    }
    if (currentScope.libLabel) bucket.libLabel = currentScope.libLabel;
    bucket.latestSeq = latestSeq;
    bucket.activeStepSeq = activeStepSeq;
    bucket.activeSchematicKey = currentScope.schematicKey;
    bucket.activeSchematicLabel = currentScope.schematicLabel;
    bucket.steps = steps.slice();
    if (touch) bucket.updatedAt = Date.now();
    return bucket;
  }

  function flushPersist() {
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (!storage) return;
    syncActiveBucket();
    writeStoredTrajectories(storage, projectBuckets, storageKey);
  }

  function schedulePersist({ immediate = false } = {}) {
    if (!storage) return;
    syncActiveBucket({ touch: true });
    if (immediate || typeof setTimeout !== 'function') {
      flushPersist();
      return;
    }
    if (persistTimer !== null) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      if (!disposed) flushPersist();
    }, 250);
  }

  function makeEventRecord(rawEvent, seqVal, scopeOverride = null) {
    const sc = scopeOverride || currentScope;
    return {
      schema: rawEvent.schema || 'chipdock.workspace-event.v1',
      seq: seqVal,
      ts: rawEvent.ts || new Date().toISOString(),
      actor: rawEvent.actor || 'ai',
      kind: rawEvent.kind || 'step_note',
      title: String(rawEvent.title || '协同步骤'),
      project_id: rawEvent.project_id || sc.libKey || null,
      lib_key: rawEvent.lib_key || sc.libKey || null,
      lib_label: rawEvent.lib_label || sc.libLabel || null,
      schematic_key: rawEvent.schematic_key || sc.schematicKey || null,
      schematic_label: rawEvent.schematic_label || sc.schematicLabel || null,
      file_path: rawEvent.file_path || null,
      source_sha256: rawEvent.source_sha256 || null,
      changes: Array.isArray(rawEvent.changes) ? rawEvent.changes : [],
      sim: rawEvent.sim || null,
      waveforms: rawEvent.waveforms || null,
      milestone: rawEvent.milestone && typeof rawEvent.milestone === 'object' ? rawEvent.milestone : null,
      step: rawEvent.step || null,
      meta: rawEvent.meta || null,
    };
  }

  function loadBucket(scope, { clear = false } = {}) {
    const libKey = scope.libKey;
    if (clear) {
      steps = [];
      latestSeq = 0;
      activeStepSeq = null;
      pendingConflict = null;
      pendingConflictScope = null;
      projectBuckets.set(libKey, {
        libKey,
        libLabel: scope.libLabel || libKey,
        updatedAt: Date.now(),
        cleared: true,
        latestSeq: 0,
        activeStepSeq: null,
        activeSchematicKey: scope.schematicKey,
        activeSchematicLabel: scope.schematicLabel,
        steps: [],
      });
      return;
    }
    const existing = projectBuckets.get(libKey);
    if (existing) {
      if (scope.libLabel) existing.libLabel = scope.libLabel;
      steps = Array.isArray(existing.steps) ? existing.steps.slice(-maxSteps) : [];
      latestSeq = Number.isInteger(existing.latestSeq) ? existing.latestSeq : 0;
      for (const s of steps) {
        if (Number.isInteger(s.seq) && s.seq > latestSeq) latestSeq = s.seq;
      }
      activeStepSeq = existing.activeStepSeq ?? (steps[steps.length - 1]?.seq ?? null);
      return;
    }

    steps = [];
    latestSeq = 0;
    activeStepSeq = null;
    const seeds = (seedStepsByLib && Array.isArray(seedStepsByLib[libKey]))
      ? seedStepsByLib[libKey]
      : (libKey === initialLibKey && Array.isArray(initialSteps) ? initialSteps : []);
    for (const seed of seeds) {
      if (!seed || typeof seed !== 'object') continue;
      const seqVal = Number.isInteger(seed.seq) && seed.seq > 0 ? seed.seq : ++latestSeq;
      if (seqVal > latestSeq) latestSeq = seqVal;
      if (steps.some(item => item.seq === seqVal)) continue;
      steps.push(makeEventRecord(seed, seqVal, scope));
      if (steps.length > maxSteps) steps.splice(0, steps.length - maxSteps);
      activeStepSeq = seqVal;
    }
    syncActiveBucket({ touch: false });
  }

  loadBucket(currentScope, { clear: false });

  function snapshotState() {
    const active = activeStepSeq !== null
      ? steps.find(s => s.seq === activeStepSeq) || steps[steps.length - 1] || null
      : steps[steps.length - 1] || null;
    return {
      connected,
      followAI,
      latestSeq,
      activeStepSeq: active ? active.seq : null,
      activeStep: active,
      pendingConflict,
      projectKey: currentScope.libKey,
      libKey: currentScope.libKey,
      libLabel: currentScope.libLabel,
      schematicKey: currentScope.schematicKey,
      schematicLabel: currentScope.schematicLabel,
      steps: steps.slice(),
    };
  }

  function emitTimeline() {
    const snap = snapshotState();
    for (const fn of listeners) {
      try { fn(snap); } catch {}
    }
  }

  function setProjectScope(nextScope, { clear = false, emit = true } = {}) {
    if (disposed || !nextScope || typeof nextScope !== 'object') {
      return { libChanged: false, schematicChanged: false, scope: { ...currentScope } };
    }
    const target = normalizeScopeObj(nextScope, currentScope);
    const libChanged = target.libKey !== currentScope.libKey;
    const schematicChanged = target.schematicKey !== currentScope.schematicKey;
    if (!libChanged && !schematicChanged && !clear) {
      if (target.libLabel && target.libLabel !== currentScope.libLabel) {
        currentScope = { ...currentScope, libLabel: target.libLabel };
        syncActiveBucket();
        if (emit) emitTimeline();
      } else if (target.schematicLabel && target.schematicLabel !== currentScope.schematicLabel) {
        currentScope = { ...currentScope, schematicLabel: target.schematicLabel };
        syncActiveBucket();
        if (emit) emitTimeline();
      }
      return { libChanged: false, schematicChanged: false, scope: { ...currentScope } };
    }
    // Persist outgoing library state cleanly before switching away
    syncActiveBucket({ touch: false });
    currentScope = target;
    if (libChanged || clear) {
      pendingConflict = null;
      pendingConflictScope = null;
      loadBucket(currentScope, { clear: Boolean(clear) });
    } else {
      syncActiveBucket({ touch: true });
    }
    schedulePersist({ immediate: true });
    if (emit) emitTimeline();
    return { libChanged, schematicChanged, scope: { ...currentScope } };
  }

  function clearCurrentTrajectory() {
    if (disposed) return;
    loadBucket(currentScope, { clear: true });
    schedulePersist({ immediate: true });
    emitTimeline();
  }

  function dispatchStep(ev, { replay = false } = {}) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.kind === 'schematic_edit') {
      if (!replay && isHumanEditing()) {
        pendingConflict = ev;
        emitTimeline();
        return;
      }
      pendingConflict = null;
      pendingConflictScope = null;
      if (followAI || replay) {
        for (const fn of schematicListeners) {
          try { fn(ev, { replay }); } catch {}
        }
      }
    } else if (ev.kind === 'sim_config_edit' || ev.kind === 'sim_run_start' || ev.kind === 'sim_run_done') {
      if (followAI || replay) {
        for (const fn of simulationListeners) {
          try { fn(ev, { replay }); } catch {}
        }
      }
      if (ev.kind === 'sim_run_done' && ev.waveforms && (followAI || replay)) {
        for (const fn of waveformListeners) {
          try { fn(ev, { replay }); } catch {}
        }
      }
    } else if (ev.kind === 'waveform_focus') {
      if (followAI || replay) {
        for (const fn of waveformListeners) {
          try { fn(ev, { replay }); } catch {}
        }
      }
    } else if (ev.kind === 'workbench_action') {
      if (followAI || replay) {
        for (const fn of workbenchListeners) {
          try { fn(ev, { replay }); } catch {}
        }
      }
    }
  }

  function isDuplicateSimStep(rawEvent) {
    const kind = rawEvent?.kind || '';
    const runId = String(rawEvent?.sim?.run_id || rawEvent?.waveforms?.run_id || '').trim();
    if (!runId || (kind !== 'sim_run_start' && kind !== 'sim_run_done')) return false;
    const status = String(rawEvent?.sim?.status || '').toLowerCase();
    // Skip repeated identical status/ready polls for the same run_id (eliminates 100+ poll spam)
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const prev = steps[i];
      const prevRunId = String(prev.sim?.run_id || prev.waveforms?.run_id || '').trim();
      if (prevRunId !== runId) continue;
      if (prev.kind === kind) {
        const prevStatus = String(prev.sim?.status || '').toLowerCase();
        if (kind === 'sim_run_done' || prevStatus === status) return true;
      }
      if (kind === 'sim_run_start' && prev.kind === 'sim_run_done') {
        // Never downgrade a run that already completed back to running from a stale poll
        return true;
      }
    }
    return false;
  }

  function ingest(rawEvent, { silentDispatch = false } = {}) {
    if (disposed || !rawEvent || typeof rawEvent !== 'object') return null;

    let resolvedScope = null;
    if (typeof resolveEventScope === 'function') {
      try {
        resolvedScope = resolveEventScope(rawEvent, { ...currentScope }) || null;
      } catch {
        resolvedScope = null;
      }
    }

    const willSwitchScope = Boolean(
      resolvedScope && (
        (resolvedScope.libKey && resolvedScope.libKey !== currentScope.libKey)
        || (resolvedScope.schematicKey && resolvedScope.schematicKey !== currentScope.schematicKey)
        || resolvedScope.clear
      ),
    );

    // If a cross-project/cross-schematic edit hits unsaved human edits, hold the conflict
    // on the current project without mutating or switching scopes until the user accepts.
    if (!silentDispatch && rawEvent.kind === 'schematic_edit' && isHumanEditing() && willSwitchScope) {
      pendingConflict = makeEventRecord(rawEvent, latestSeq + 1, resolvedScope);
      pendingConflictScope = resolvedScope;
      emitTimeline();
      return pendingConflict;
    }

    if (resolvedScope) {
      setProjectScope(resolvedScope, { clear: Boolean(resolvedScope.clear), emit: false });
    }

    if (resolvedScope && resolvedScope.recordStep === false) {
      const transientEv = makeEventRecord(rawEvent, latestSeq + 1);
      emitTimeline();
      if (!silentDispatch) dispatchStep(transientEv, { replay: false });
      return transientEv;
    }

    if (isDuplicateSimStep(rawEvent)) return null;
    const seq = Number.isInteger(rawEvent.seq) && rawEvent.seq > 0 ? rawEvent.seq : ++latestSeq;
    if (seq > latestSeq) latestSeq = seq;
    // Deduplicate already ingested seqs
    if (steps.some(item => item.seq === seq)) return null;
    const ev = makeEventRecord(rawEvent, seq);
    steps.push(ev);
    if (steps.length > maxSteps) steps.splice(0, steps.length - maxSteps);
    activeStepSeq = ev.seq;
    schedulePersist({ immediate: false });
    emitTimeline();
    if (!silentDispatch) dispatchStep(ev, { replay: false });
    return ev;
  }

  function startSSE() {
    if (disposed || !eventUrl || typeof EventSourceCtor !== 'function') return false;
    try {
      const sep = eventUrl.includes('?') ? '&' : '?';
      source = new EventSourceCtor(`${eventUrl}${sep}after=${latestSeq}`);
      source.onopen = () => {
        if (disposed) return;
        connected = true;
        emitTimeline();
      };
      const handleMessage = event => {
        if (disposed || !event?.data) return;
        try {
          const parsed = JSON.parse(event.data);
          ingest(parsed);
        } catch {}
      };
      source.onmessage = handleMessage;
      for (const kind of ['schematic_edit', 'sim_config_edit', 'sim_run_start', 'sim_run_done', 'waveform_focus', 'workbench_action', 'step_note']) {
        source.addEventListener?.(kind, handleMessage);
      }
      source.onerror = () => {
        if (disposed) return;
        connected = false;
        emitTimeline();
        try { source?.close?.(); } catch {}
        source = null;
        if (!pollFn) {
          clearTimeout(reconnectTimer);
          reconnectTimer = setTimeout(() => { if (!disposed) startSSE(); }, 4000);
        } else {
          startPoll();
        }
      };
      return true;
    } catch {
      source = null;
      return false;
    }
  }

  function startPoll() {
    if (disposed || typeof pollFn !== 'function' || pollTimer !== null) return;
    const tick = async () => {
      if (disposed) return;
      try {
        const res = await pollFn(latestSeq);
        if (disposed) return;
        connected = true;
        const list = Array.isArray(res?.events) ? res.events : [];
        for (const ev of list) ingest(ev);
        emitTimeline();
      } catch {
        if (!disposed) {
          connected = false;
          emitTimeline();
        }
      } finally {
        if (!disposed) {
          pollTimer = setTimeout(() => { pollTimer = null; void tick(); }, pollIntervalMs);
        }
      }
    };
    void tick();
  }

  if (eventUrl) {
    const ok = startSSE();
    if (!ok && pollFn) startPoll();
  } else if (pollFn) {
    startPoll();
  }

  return Object.freeze({
    getState: snapshotState,
    getScope: () => ({ ...currentScope }),
    getProjectTrajectoryKeys: () => [...projectBuckets.keys()],
    setProjectScope,
    clearCurrentTrajectory,
    pushStep: (ev) => ingest(ev),
    ingest: (ev) => ingest(ev),
    selectStep(seq) {
      const target = steps.find(item => item.seq === seq);
      if (!target) return null;
      activeStepSeq = target.seq;
      schedulePersist({ immediate: false });
      emitTimeline();
      dispatchStep(target, { replay: true });
      return target;
    },
    applyPendingConflict() {
      if (!pendingConflict) return null;
      const ev = pendingConflict;
      const deferredScope = pendingConflictScope;
      pendingConflict = null;
      pendingConflictScope = null;
      if (deferredScope) {
        setProjectScope(deferredScope, { clear: Boolean(deferredScope.clear), emit: false });
        if (deferredScope.recordStep !== false) {
          const seqVal = ++latestSeq;
          const recorded = makeEventRecord(ev, seqVal);
          steps.push(recorded);
          if (steps.length > maxSteps) steps.splice(0, steps.length - maxSteps);
          activeStepSeq = recorded.seq;
          schedulePersist({ immediate: true });
        }
      }
      emitTimeline();
      for (const fn of schematicListeners) {
        try { fn(ev, { replay: true, forced: true }); } catch {}
      }
      return ev;
    },
    dismissPendingConflict() {
      if (!pendingConflict) return;
      pendingConflict = null;
      pendingConflictScope = null;
      emitTimeline();
    },
    setFollowAI(next) {
      followAI = Boolean(next);
      emitTimeline();
      return followAI;
    },
    subscribe(fn) {
      listeners.add(fn);
      try { fn(snapshotState()); } catch {}
      return () => listeners.delete(fn);
    },
    onSchematicStep(fn) {
      schematicListeners.add(fn);
      return () => schematicListeners.delete(fn);
    },
    onSimulationStep(fn) {
      simulationListeners.add(fn);
      return () => simulationListeners.delete(fn);
    },
    onWaveformStep(fn) {
      waveformListeners.add(fn);
      return () => waveformListeners.delete(fn);
    },
    onWorkbenchAction(fn) {
      workbenchListeners.add(fn);
      return () => workbenchListeners.delete(fn);
    },
    destroy() {
      flushPersist();
      disposed = true;
      clearTimeout(pollTimer);
      clearTimeout(reconnectTimer);
      clearTimeout(persistTimer);
      pollTimer = null;
      reconnectTimer = null;
      persistTimer = null;
      try { source?.close?.(); } catch {}
      source = null;
      listeners.clear();
      schematicListeners.clear();
      simulationListeners.clear();
      waveformListeners.clear();
      workbenchListeners.clear();
    },
  });
}

const MINOR_KIND_LABELS = Object.freeze({
  workflow_milestone: '版本节点',
  schematic_edit: '电路修改',
  sim_config_edit: '仿真配置',
  sim_run_start: '提交仿真',
  sim_run_done: '仿真就绪',
  waveform_focus: '波形分析',
  workbench_action: '窗口调度',
  step_note: '步骤',
});

function formatChangesBrief(changes) {
  if (!Array.isArray(changes) || !changes.length) return '';
  return changes.slice(0, 6).map((c) => {
    if (!c || typeof c !== 'object') return '';
    if (c.before != null && c.after != null) {
      const label = c.param && c.param !== c.target ? `${c.target}.${c.param}` : c.target;
      return `${label}: ${c.before}→${c.after}`;
    }
    if (c.after != null && c.target) {
      return `${c.target}=${c.after}`;
    }
    const prefix = c.action === 'added' ? '+' : c.action === 'removed' ? '−' : '';
    return c.target ? `${prefix}${c.target}` : '';
  }).filter(Boolean).join(' · ');
}

/**
 * Group raw co-design events into a clean, deduplicated train-route hierarchy:
 * Major Stations (circuit revisions / simulation iterations with unmet-spec rationale,
 * circuit/sizing changes, and measured metrics) + compact Minor Stops inside each station.
 */
export function buildTrainRouteTimeline(rawSteps, activeStepSeq = null) {
  const list = Array.isArray(rawSteps) ? rawSteps : [];
  const stations = [];
  const seenRunStatus = new Set();

  const makeStation = ({
    version = '',
    title = '设计与仿真',
    status = 'in_progress',
    reasonUnmet = '',
    circuitChanges = '',
    metrics = {},
    runId = null,
    seq = null,
    ts = '',
    explicit = false,
  } = {}) => {
    const idx = stations.length + 1;
    const st = {
      id: `station-${idx}`,
      index: idx,
      version: version || `v${idx}`,
      title: String(title || `迭代节点 ${idx}`).trim(),
      status: status || 'in_progress',
      reasonUnmet: String(reasonUnmet || '').trim(),
      circuitChanges: String(circuitChanges || '').trim(),
      metrics: metrics && typeof metrics === 'object' ? { ...metrics } : {},
      runId: runId || null,
      seq,
      ts: ts || '',
      explicit: Boolean(explicit),
      hasSimDone: false,
      minorSteps: [],
      _seenMinorKeys: new Set(),
    };
    stations.push(st);
    return st;
  };

  const appendMinor = (station, minor) => {
    if (!station || !minor || !minor.title) return;
    const dedupKey = minor.dedupKey || `${minor.kind}|${minor.runId || ''}|${minor.title}`;
    if (station._seenMinorKeys.has(dedupKey)) return;
    station._seenMinorKeys.add(dedupKey);
    station.minorSteps.push({
      seq: minor.seq ?? null,
      kind: minor.kind || 'step_note',
      kindLabel: MINOR_KIND_LABELS[minor.kind] || '步骤',
      title: minor.title,
      detail: minor.detail || '',
      ts: minor.ts || '',
      runId: minor.runId || null,
      actor: minor.actor || 'ai',
      active: Boolean(minor.seq != null && activeStepSeq != null && minor.seq === activeStepSeq),
    });
  };

  for (const step of list) {
    if (!step || typeof step !== 'object') continue;
    if (step.meta?.chipdock_action?.operation === 'switch_project') continue;
    const kind = String(step.kind || 'step_note');
    const runId = String(step.sim?.run_id || step.waveforms?.run_id || step.milestone?.run_id || '').trim() || null;

    if (kind === 'workflow_milestone' && step.milestone) {
      const ms = step.milestone;
      const msVer = String(ms.version || '').trim();
      const msRun = String(ms.run_id || runId || '').trim() || null;
      let target = null;
      if (msVer) {
        target = stations.find(s => s.version.toLowerCase() === msVer.toLowerCase()) || null;
      }
      if (!target && msRun) {
        target = stations.find(s => s.runId && s.runId === msRun && (!msVer || !s.explicit)) || null;
      }
      if (!target && stations.length && !stations[stations.length - 1].explicit && !stations[stations.length - 1].hasSimDone && stations[stations.length - 1].minorSteps.length <= 4) {
        // Upgrade the open implicit setup station with the first explicit milestone
        target = stations[stations.length - 1];
      }
      if (!target) {
        target = makeStation({
          version: msVer,
          title: ms.title || step.title,
          status: ms.status || 'in_progress',
          reasonUnmet: ms.reason_unmet,
          circuitChanges: ms.circuit_changes,
          metrics: ms.metrics,
          runId: msRun,
          seq: step.seq ?? null,
          ts: step.ts || '',
          explicit: true,
        });
      } else {
        target.explicit = true;
        if (msVer) target.version = msVer;
        if (ms.title) target.title = String(ms.title).trim();
        if (ms.status) target.status = String(ms.status).trim().toLowerCase();
        if (ms.reason_unmet) target.reasonUnmet = String(ms.reason_unmet).trim();
        if (ms.circuit_changes) target.circuitChanges = String(ms.circuit_changes).trim();
        if (ms.metrics && typeof ms.metrics === 'object') {
          target.metrics = { ...target.metrics, ...ms.metrics };
        }
        if (msRun) target.runId = msRun;
        if (step.seq != null) target.seq = step.seq;
        if (step.ts) target.ts = step.ts;
      }
      if (['pass', 'fail', 'done'].includes(target.status)) target.hasSimDone = true;
      if (Array.isArray(ms.steps)) {
        for (const sub of ms.steps) {
          const text = String(sub || '').trim();
          if (text) {
            appendMinor(target, {
              seq: step.seq ?? null,
              kind: 'step_note',
              title: text,
              ts: step.ts || '',
              runId: msRun,
              actor: step.actor || 'ai',
              dedupKey: `ms-step|${text}`,
            });
          }
        }
      }
      continue;
    }

    // Deduplicate noisy repeated sim_run_start / sim_run_done polls for the same run_id
    if (runId && (kind === 'sim_run_start' || kind === 'sim_run_done')) {
      const simKey = `${kind}:${runId}`;
      if (seenRunStatus.has(simKey)) continue;
      if (kind === 'sim_run_start' && seenRunStatus.has(`sim_run_done:${runId}`)) continue;
      seenRunStatus.add(simKey);
    }

    let current = stations[stations.length - 1] || null;
    const isNewRevisionTrigger = (
      kind === 'schematic_edit' &&
      current &&
      (current.hasSimDone || /^AI 新建项目/.test(String(step.title || '')))
    );
    if (!current || isNewRevisionTrigger) {
      const changesBrief = formatChangesBrief(step.changes);
      const fallbackTitle = kind === 'schematic_edit'
        ? String(step.title || '原理图设计与修改').replace(/^AI\s*/, '')
        : (kind === 'sim_run_start' || kind === 'sim_run_done')
          ? `仿真运行${runId ? ` (${runId})` : ''}`
          : String(step.title || '工作台协同').replace(/^AI\s*/, '');
      current = makeStation({
        title: fallbackTitle,
        status: kind === 'sim_run_done' ? 'done' : 'in_progress',
        circuitChanges: changesBrief,
        metrics: step.sim?.metrics || {},
        runId,
        seq: step.seq ?? null,
        ts: step.ts || '',
        explicit: false,
      });
    }

    const detail = formatChangesBrief(step.changes) || (
      step.sim?.metrics && typeof step.sim.metrics === 'object'
        ? Object.entries(step.sim.metrics).slice(0, 5).map(([k, v]) => `${k}=${v}`).join(' · ')
        : ''
    );

    if (kind === 'schematic_edit' && !current.circuitChanges && detail) {
      current.circuitChanges = detail;
    }
    if (runId && !current.runId) {
      current.runId = runId;
    }
    if (step.sim?.metrics && typeof step.sim.metrics === 'object') {
      current.metrics = { ...current.metrics, ...step.sim.metrics };
    }
    if (kind === 'sim_run_done') {
      current.hasSimDone = true;
      if (current.status === 'in_progress' || current.status === 'iterating') {
        current.status = 'done';
      }
    }
    if (step.seq != null) current.seq = step.seq;
    if (step.ts) current.ts = step.ts;

    appendMinor(current, {
      seq: step.seq ?? null,
      kind,
      title: String(step.title || MINOR_KIND_LABELS[kind] || '协同步骤'),
      detail,
      ts: step.ts || '',
      runId,
      actor: step.actor || 'ai',
      dedupKey: runId && (kind === 'sim_run_start' || kind === 'sim_run_done')
        ? `${kind}|${runId}`
        : `${kind}|${step.seq ?? ''}|${step.title || ''}`,
    });
  }

  const cleanStations = stations.map(({ _seenMinorKeys, ...rest }) => rest);
  let activeStation = cleanStations[cleanStations.length - 1] || null;
  if (activeStepSeq != null) {
    const matched = cleanStations.find(
      s => s.seq === activeStepSeq || s.minorSteps.some(m => m.seq === activeStepSeq),
    );
    if (matched) activeStation = matched;
  }
  const latestMinor = activeStation?.minorSteps?.[activeStation.minorSteps.length - 1] || null;
  const totalMinorSteps = cleanStations.reduce((acc, s) => acc + s.minorSteps.length, 0);

  return {
    stations: cleanStations,
    activeStation,
    latestMinor,
    totalStations: cleanStations.length,
    totalMinorSteps,
  };
}

export function buildSchematicGroupedTimeline(rawSteps, activeStepSeq = null, opts = {}) {
  return buildGroupedTimelineCore(rawSteps, activeStepSeq, {
    ...opts,
    buildTimeline: buildTrainRouteTimeline,
  });
}
