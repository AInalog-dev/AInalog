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
 */
export function createLiveCoDesignSync({
  eventUrl = null,
  pollFn = null,
  pollIntervalMs = 2200,
  followDefault = true,
  isHumanEditing = () => false,
  initialSteps = [],
  maxSteps = 120,
  EventSourceCtor = globalThis.EventSource,
} = {}) {
  let disposed = false;
  let followAI = Boolean(followDefault);
  let connected = false;
  let latestSeq = 0;
  let activeStepSeq = null;
  let pendingConflict = null;
  let source = null;
  let pollTimer = null;
  let reconnectTimer = null;

  const steps = [];
  const listeners = new Set();
  const schematicListeners = new Set();
  const simulationListeners = new Set();
  const waveformListeners = new Set();
  const workbenchListeners = new Set();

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
      steps: steps.slice(),
    };
  }

  function emitTimeline() {
    const snap = snapshotState();
    for (const fn of listeners) {
      try { fn(snap); } catch {}
    }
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

  function ingest(rawEvent, { silentDispatch = false } = {}) {
    if (disposed || !rawEvent || typeof rawEvent !== 'object') return null;
    const seq = Number.isInteger(rawEvent.seq) && rawEvent.seq > 0 ? rawEvent.seq : ++latestSeq;
    if (seq > latestSeq) latestSeq = seq;
    // Deduplicate already ingested seqs
    if (steps.some(item => item.seq === seq)) return null;
    const ev = {
      schema: rawEvent.schema || 'chipdock.workspace-event.v1',
      seq,
      ts: rawEvent.ts || new Date().toISOString(),
      actor: rawEvent.actor || 'ai',
      kind: rawEvent.kind || 'step_note',
      title: String(rawEvent.title || '协同步骤'),
      project_id: rawEvent.project_id || null,
      file_path: rawEvent.file_path || null,
      source_sha256: rawEvent.source_sha256 || null,
      changes: Array.isArray(rawEvent.changes) ? rawEvent.changes : [],
      sim: rawEvent.sim || null,
      waveforms: rawEvent.waveforms || null,
      step: rawEvent.step || null,
      meta: rawEvent.meta || null,
    };
    steps.push(ev);
    if (steps.length > maxSteps) steps.splice(0, steps.length - maxSteps);
    activeStepSeq = ev.seq;
    emitTimeline();
    if (!silentDispatch) dispatchStep(ev, { replay: false });
    return ev;
  }

  for (const seed of initialSteps || []) {
    ingest(seed, { silentDispatch: true });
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
    pushStep: (ev) => ingest(ev),
    ingest: (ev) => ingest(ev),
    selectStep(seq) {
      const target = steps.find(item => item.seq === seq);
      if (!target) return null;
      activeStepSeq = target.seq;
      emitTimeline();
      dispatchStep(target, { replay: true });
      return target;
    },
    applyPendingConflict() {
      if (!pendingConflict) return null;
      const ev = pendingConflict;
      pendingConflict = null;
      emitTimeline();
      for (const fn of schematicListeners) {
        try { fn(ev, { replay: true, forced: true }); } catch {}
      }
      return ev;
    },
    dismissPendingConflict() {
      if (!pendingConflict) return;
      pendingConflict = null;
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
      disposed = true;
      clearTimeout(pollTimer);
      clearTimeout(reconnectTimer);
      pollTimer = null;
      reconnectTimer = null;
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
