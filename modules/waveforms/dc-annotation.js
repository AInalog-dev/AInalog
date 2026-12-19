/**
 * Virtuoso-grade DC Operating Point & Node Voltage Schematic Back-Annotation model & toolbar control.
 *
 * Pure shared browser module: zero imports from apps/, no window.open, safe in Node unit tests.
 *
 * Models Cadence Virtuoso ADE `Results -> Annotate -> DC Node Voltages / DC Operating Points`
 * and `Edit -> Component Display` presets:
 * - Presets: `off`, `nodes`, `compact`, `full`, `custom`
 * - Node voltages (`Vnode`)
 * - Device operating points (`Region`, `Id`, `gm`, `gm/Id`, `Vgs`/`Vds`/`Vth`,
 *   `Vdsat` & saturation margin `|Vds| - |Vdsat|`, `ro = 1/gds` & intrinsic gain `gm·ro`)
 * - Pure coordinate projection & collision-free anchor placement over RNL `lv.hits`
 * - Reusable `position: fixed` toolbar toggle + Virtuoso popover (never clipped by Dockview)
 */

export const DC_ANNOTATE_PRESETS = Object.freeze({
  off: Object.freeze({
    label: '全部隐藏',
    enabled: false,
    showNodes: false,
    showRegion: false,
    showId: false,
    showGm: false,
    showGmId: false,
    showBias: false,
    showMargin: false,
    showRoGain: false,
  }),
  nodes: Object.freeze({
    label: '仅节点电压',
    enabled: true,
    showNodes: true,
    showRegion: false,
    showId: false,
    showGm: false,
    showGmId: false,
    showBias: false,
    showMargin: false,
    showRoGain: false,
  }),
  compact: Object.freeze({
    label: '精简工作点',
    enabled: true,
    showNodes: true,
    showRegion: true,
    showId: true,
    showGm: true,
    showGmId: false,
    showBias: false,
    showMargin: true,
    showRoGain: false,
  }),
  full: Object.freeze({
    label: '完整工作点参数',
    enabled: true,
    showNodes: true,
    showRegion: true,
    showId: true,
    showGm: true,
    showGmId: true,
    showBias: true,
    showMargin: true,
    showRoGain: true,
  }),
});

export const DC_FIELD_DEFS = Object.freeze([
  { key: 'showNodes', label: 'DC 节点电压 (V)', virtuoso: 'DC Node Voltages', group: 'net' },
  { key: 'showRegion', label: '工作区 (SAT/LIN/SUB)', virtuoso: 'region', group: 'device' },
  { key: 'showId', label: '漏极电流 (Id)', virtuoso: 'ids / id', group: 'device' },
  { key: 'showGm', label: '跨导 (gm)', virtuoso: 'gm', group: 'device' },
  { key: 'showGmId', label: '跨导效率 (gm/Id)', virtuoso: 'gm/id', group: 'device' },
  { key: 'showBias', label: '偏置电压 (Vgs / Vds)', virtuoso: 'vgs, vds, vth', group: 'device' },
  { key: 'showMargin', label: '过驱动与饱和裕度 (Vdsat / ΔV)', virtuoso: 'vdsat, ΔV', group: 'device' },
  { key: 'showRoGain', label: '输出电阻与本征增益 (ro / A0)', virtuoso: '1/gds, gm·ro', group: 'device' },
]);

export function createDcAnnotationConfig(preset = 'compact') {
  const base = DC_ANNOTATE_PRESETS[preset] || DC_ANNOTATE_PRESETS.compact;
  return {
    preset: DC_ANNOTATE_PRESETS[preset] ? preset : 'compact',
    ...base,
  };
}

export function applyDcPreset(preset) {
  return createDcAnnotationConfig(preset);
}

export function normalizeInstanceId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/^([A-Za-z0-9_./:-]+)/);
  return m ? m[1] : s;
}

export function parseNumericValue(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  const m = s.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-zA-ZµμΩ/°]*)$/i);
  if (!m) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return null;
  const unit = m[2] || '';
  if (unit.startsWith('G')) return base * 1e9;
  if (/^M(?:Hz|eg|ohm|Ω)?$/i.test(unit) && unit[0] === 'M') return base * 1e6;
  if (unit.startsWith('k') || unit.startsWith('K')) return base * 1e3;
  if (unit.startsWith('m')) return base * 1e-3;
  if (unit.startsWith('u') || unit.startsWith('µ') || unit.startsWith('μ')) return base * 1e-6;
  if (unit.startsWith('n')) return base * 1e-9;
  if (unit.startsWith('p')) return base * 1e-12;
  if (unit.startsWith('f')) return base * 1e-15;
  return base;
}

export function fmtEngUnit(val, unit = '', sig = 3) {
  if (!Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  if (abs === 0) return `0${unit ? ' ' + unit : ''}`;
  const prefixes = [
    [1e9, 'G'],
    [1e6, 'M'],
    [1e3, 'k'],
    [1, ''],
    [1e-3, 'm'],
    [1e-6, 'µ'],
    [1e-9, 'n'],
    [1e-12, 'p'],
    [1e-15, 'f'],
  ];
  for (const [scale, pfx] of prefixes) {
    if (abs >= scale * 0.9995) {
      const scaled = val / scale;
      const digits = Math.abs(scaled) >= 100 ? Math.max(0, sig - 3)
        : Math.abs(scaled) >= 10 ? Math.max(1, sig - 2)
        : Math.max(1, sig - 1);
      const num = scaled.toFixed(Math.min(3, digits));
      return `${num}${unit ? ' ' + pfx + unit : pfx}`;
    }
  }
  return `${val.toExponential(Math.max(1, sig - 1))}${unit ? ' ' + unit : ''}`;
}

export function fmtVoltageCompact(val) {
  if (!Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  if (abs < 1e-6) return '0 V';
  if (abs < 1) return `${(val * 1e3).toFixed(abs >= 0.1 ? 0 : 1)} mV`;
  return `${val.toFixed(3)} V`;
}

export function normalizeRegionLabel(raw) {
  if (raw === null || raw === undefined || raw === '') return '';
  if (typeof raw === 'number') {
    if (raw === 0) return 'CUT';
    if (raw === 1) return 'LIN';
    if (raw === 2) return 'SAT';
    if (raw === 3) return 'SUB';
    if (raw === 4) return 'BRK';
    return `R${raw}`;
  }
  const s = String(raw).trim().toUpperCase();
  if (s === '2' || s.startsWith('SAT')) return 'SAT';
  if (s === '1' || s.startsWith('LIN') || s.startsWith('TRI')) return 'LIN';
  if (s === '3' || s.startsWith('SUB') || s.startsWith('WEAK')) return 'SUB';
  if (s === '0' || s.startsWith('CUT') || s.startsWith('OFF')) return 'CUT';
  if (s === '4' || s.startsWith('BRK') || s.startsWith('BREAK')) return 'BRK';
  return s;
}

export function enrichDeviceOp(raw) {
  const id = normalizeInstanceId(raw.id || raw.instance || raw.device || raw.name);
  if (!id) return null;
  const displayName = String(raw.displayName || raw.device || raw.name || id);
  const idA = Number.isFinite(raw.id_A) ? raw.id_A
    : (raw.id_uA != null && Number.isFinite(Number(raw.id_uA))) ? Number(raw.id_uA) * 1e-6
    : parseNumericValue(raw.id ?? raw.ids ?? raw.Id);
  const gmS = Number.isFinite(raw.gm_S) ? raw.gm_S
    : (raw.gm_uS != null && Number.isFinite(Number(raw.gm_uS))) ? Number(raw.gm_uS) * 1e-6
    : parseNumericValue(raw.gm);
  const gdsS = Number.isFinite(raw.gds_S) ? raw.gds_S
    : (raw.gds_uS != null && Number.isFinite(Number(raw.gds_uS))) ? Number(raw.gds_uS) * 1e-6
    : parseNumericValue(raw.gds);
  const vgsV = Number.isFinite(raw.vgs_V) ? raw.vgs_V : parseNumericValue(raw.vgs);
  const vdsV = Number.isFinite(raw.vds_V) ? raw.vds_V : parseNumericValue(raw.vds);
  const vdsatV = Number.isFinite(raw.vdsat_V) ? raw.vdsat_V : parseNumericValue(raw.vdsat);
  const vthV = Number.isFinite(raw.vth_V) ? raw.vth_V : parseNumericValue(raw.vth ?? raw.vtho);
  const cgsF = Number.isFinite(raw.cgs_F) ? raw.cgs_F : parseNumericValue(raw.cgs);
  const cgdF = Number.isFinite(raw.cgd_F) ? raw.cgd_F : parseNumericValue(raw.cgd);

  const absId = Number.isFinite(idA) ? Math.abs(idA) : null;
  const gmOverId = (Number.isFinite(gmS) && Number.isFinite(absId) && absId > 1e-15)
    ? gmS / absId : null;
  const vmarginV = (Number.isFinite(vdsV) && Number.isFinite(vdsatV))
    ? Math.abs(vdsV) - Math.abs(vdsatV) : null;
  const roOhm = (Number.isFinite(gdsS) && Math.abs(gdsS) > 1e-15)
    ? 1 / Math.abs(gdsS) : null;
  const intrinsicGain = (Number.isFinite(gmS) && Number.isFinite(gdsS) && Math.abs(gdsS) > 1e-15)
    ? Math.abs(gmS / gdsS) : null;
  const intrinsicGainDb = (Number.isFinite(intrinsicGain) && intrinsicGain > 0)
    ? 20 * Math.log10(intrinsicGain) : null;
  const region = normalizeRegionLabel(raw.region);
  const lowMargin = Number.isFinite(vmarginV) && vmarginV < 0.05;
  const regionWarn = Boolean(region && region !== 'SAT');

  return {
    id,
    displayName,
    type: String(raw.type || raw.model_type || '').toUpperCase(),
    wl: String(raw.wl || ''),
    region,
    id_A: idA,
    gm_S: gmS,
    gds_S: gdsS,
    vgs_V: vgsV,
    vds_V: vdsV,
    vdsat_V: vdsatV,
    vth_V: vthV,
    cgs_F: cgsF,
    cgd_F: cgdF,
    gm_over_id: gmOverId,
    vmargin_V: vmarginV,
    ro_ohm: roOhm,
    intrinsic_gain: intrinsicGain,
    intrinsic_gain_db: intrinsicGainDb,
    lowMargin,
    regionWarn,
  };
}

/**
 * Extract normalized DC annotation data from a ChipDock multi-strip dataset
 * (e.g. 5T-OTA ngspice results) or a structured DC operating point payload.
 */
export function extractDcAnnotationData(dataset) {
  if (!dataset || typeof dataset !== 'object') return null;
  const nodes = [];
  const seenNets = new Set();

  if (dataset.dc_nodes && typeof dataset.dc_nodes === 'object') {
    for (const [name, val] of Object.entries(dataset.dc_nodes)) {
      const clean = String(name || '').trim();
      if (!clean || seenNets.has(clean.toLowerCase())) continue;
      seenNets.add(clean.toLowerCase());
      const num = parseNumericValue(val);
      nodes.push({
        name: clean,
        voltage: num,
        formatted: Number.isFinite(num) ? fmtVoltageCompact(num) : String(val),
      });
    }
  }

  const devices = [];
  const opView = Array.isArray(dataset.views)
    ? dataset.views.find(v => v.kind === 'op' && Array.isArray(v.rows))
    : null;
  const rawDevices = opView?.rows
    || (Array.isArray(dataset.operating_points) ? dataset.operating_points : null)
    || (Array.isArray(dataset.devices) ? dataset.devices : []);

  for (const row of rawDevices) {
    if (!row || typeof row !== 'object') continue;
    const flat = row.parameters && typeof row.parameters === 'object'
      ? { ...row.parameters, name: row.name || row.device || row.id, model_type: row.model_type || row.type }
      : row;
    const dev = enrichDeviceOp(flat);
    if (dev) devices.push(dev);
  }

  if (!nodes.length && !devices.length) return null;

  return {
    label: dataset.provenance_badge || dataset.simulator || 'DC 工作点',
    note: opView?.note || dataset.note || '',
    nodes,
    devices,
  };
}

export function buildTooltipRows(dev) {
  const rows = [];
  if (dev.type || dev.wl) rows.push(['器件', [dev.displayName, dev.type, dev.wl].filter(Boolean).join(' · ')]);
  if (dev.region) rows.push(['工作区 (Region)', dev.region + (dev.lowMargin ? ' (饱和裕度偏紧)' : '')]);
  if (Number.isFinite(dev.id_A)) rows.push(['漏电流 (Id)', fmtEngUnit(dev.id_A, 'A', 4)]);
  if (Number.isFinite(dev.gm_S)) rows.push(['跨导 (gm)', fmtEngUnit(dev.gm_S, 'S', 4)]);
  if (Number.isFinite(dev.gm_over_id)) rows.push(['跨导效率 (gm/Id)', `${dev.gm_over_id.toFixed(2)} V⁻¹`]);
  if (Number.isFinite(dev.vgs_V)) rows.push(['栅源电压 (Vgs)', fmtVoltageCompact(dev.vgs_V)]);
  if (Number.isFinite(dev.vds_V)) rows.push(['漏源电压 (Vds)', fmtVoltageCompact(dev.vds_V)]);
  if (Number.isFinite(dev.vth_V)) rows.push(['阈值电压 (Vth)', fmtVoltageCompact(dev.vth_V)]);
  if (Number.isFinite(dev.vdsat_V)) rows.push(['过驱动 (Vdsat)', fmtVoltageCompact(dev.vdsat_V)]);
  if (Number.isFinite(dev.vmargin_V)) rows.push(['饱和裕度 (|Vds|-Vdsat)', fmtVoltageCompact(dev.vmargin_V)]);
  if (Number.isFinite(dev.gds_S)) rows.push(['输出电导 (gds)', fmtEngUnit(dev.gds_S, 'S', 3)]);
  if (Number.isFinite(dev.ro_ohm)) rows.push(['输出电阻 (ro)', fmtEngUnit(dev.ro_ohm, 'Ω', 3)]);
  if (Number.isFinite(dev.intrinsic_gain_db)) {
    rows.push(['本征增益 (gm·ro)', `${dev.intrinsic_gain.toFixed(1)}× (${dev.intrinsic_gain_db.toFixed(1)} dB)`]);
  }
  if (Number.isFinite(dev.cgs_F)) rows.push(['Cgs', fmtEngUnit(dev.cgs_F, 'F', 3)]);
  if (Number.isFinite(dev.cgd_F)) rows.push(['Cgd', fmtEngUnit(dev.cgd_F, 'F', 3)]);
  return rows;
}

/**
 * Format Virtuoso-style lines for one device callout according to active config.
 */
export function formatDeviceCallout(dev, config, { ultraCompact = false } = {}) {
  if (!dev || !config?.enabled) return null;
  const status = dev.region === 'CUT' || dev.region === 'BRK'
    ? 'err'
    : (dev.regionWarn || dev.lowMargin ? 'warn' : 'ok');

  const lines = [];
  if (ultraCompact) {
    const compactParts = [];
    if (config.showId && Number.isFinite(dev.id_A)) compactParts.push(`Id ${fmtEngUnit(Math.abs(dev.id_A), 'A', 3)}`);
    if (config.showGm && Number.isFinite(dev.gm_S)) compactParts.push(`gm ${fmtEngUnit(dev.gm_S, 'S', 3)}`);
    if (!compactParts.length && config.showBias && Number.isFinite(dev.vgs_V)) {
      compactParts.push(`Vgs ${fmtVoltageCompact(dev.vgs_V)}`);
    }
    if (!compactParts.length && !(config.showRegion && dev.region)) return null;
    return {
      id: dev.id,
      status,
      region: config.showRegion ? dev.region : '',
      lines: compactParts.length ? [compactParts.join(' · ')] : [dev.region],
      tooltipRows: buildTooltipRows(dev),
    };
  }

  const line1 = [];
  if (config.showId && Number.isFinite(dev.id_A)) line1.push(`Id ${fmtEngUnit(Math.abs(dev.id_A), 'A', 3)}`);
  if (config.showGm && Number.isFinite(dev.gm_S)) line1.push(`gm ${fmtEngUnit(dev.gm_S, 'S', 3)}`);
  if (line1.length) lines.push(line1.join(' · '));

  const line2 = [];
  if (config.showGmId && Number.isFinite(dev.gm_over_id)) line2.push(`gm/Id ${dev.gm_over_id.toFixed(1)}`);
  if (config.showMargin) {
    if (Number.isFinite(dev.vdsat_V) && Number.isFinite(dev.vmargin_V)) {
      line2.push(`Vdsat ${fmtVoltageCompact(dev.vdsat_V)} (Δ${fmtVoltageCompact(dev.vmargin_V)})`);
    } else if (Number.isFinite(dev.vdsat_V)) {
      line2.push(`Vdsat ${fmtVoltageCompact(dev.vdsat_V)}`);
    }
  }
  if (line2.length) lines.push(line2.join(' · '));

  if (config.showBias) {
    const bias = [];
    if (Number.isFinite(dev.vgs_V)) bias.push(`Vgs ${fmtVoltageCompact(dev.vgs_V)}`);
    if (Number.isFinite(dev.vds_V)) bias.push(`Vds ${fmtVoltageCompact(dev.vds_V)}`);
    if (Number.isFinite(dev.vth_V)) bias.push(`Vth ${fmtVoltageCompact(dev.vth_V)}`);
    if (bias.length) lines.push(bias.join(' · '));
  }

  if (config.showRoGain) {
    const gain = [];
    if (Number.isFinite(dev.ro_ohm)) gain.push(`ro ${fmtEngUnit(dev.ro_ohm, 'Ω', 3)}`);
    if (Number.isFinite(dev.intrinsic_gain_db)) gain.push(`A0 ${dev.intrinsic_gain_db.toFixed(1)}dB`);
    if (gain.length) lines.push(gain.join(' · '));
  }

  if (!lines.length && !(config.showRegion && dev.region)) return null;
  return {
    id: dev.id,
    status,
    region: config.showRegion ? dev.region : '',
    lines,
    tooltipRows: buildTooltipRows(dev),
  };
}

/**
 * Project drawing-space anchors from RNL `level.hits` into canvas screen coordinates.
 */
export function resolveSchematicAnchors({ doc, levelIndex, viewBox, viewport }) {
  const result = {
    instances: new Map(),
    nets: new Map(),
    obstacles: [],
    centerX: (viewport?.width || 0) / 2,
  };
  const lv = doc?.levels?.[levelIndex];
  const objects = doc?.objects;
  if (!lv || !Array.isArray(lv.hits) || !Array.isArray(objects)) return result;
  if (!viewBox || viewBox.w <= 0 || viewBox.h <= 0) return result;
  if (!viewport || viewport.width <= 0 || viewport.height <= 0) return result;

  const sx = viewport.width / viewBox.w;
  const sy = viewport.height / viewBox.h;
  const toScreen = (u, v) => ({
    x: (u - viewBox.x) * sx,
    y: (v - viewBox.y) * sy,
  });

  let minX = Infinity;
  let maxX = -Infinity;
  const netLabels = new Map();
  const netWires = new Map();
  const netPins = new Map();

  for (const h of lv.hits) {
    if (!h || !Array.isArray(h.points) || !h.points.length) continue;
    const objs = Array.isArray(h.objects) ? h.objects.map(i => objects[i]).filter(Boolean) : [];

    if (h.kind === 'box' && h.points.length >= 2) {
      const p0 = toScreen(h.points[0][0], h.points[0][1]);
      const p1 = toScreen(h.points[1][0], h.points[1][1]);
      const rect = {
        x: Math.min(p0.x, p1.x),
        y: Math.min(p0.y, p1.y),
        w: Math.abs(p1.x - p0.x),
        h: Math.abs(p1.y - p0.y),
      };
      result.obstacles.push(rect);
      minX = Math.min(minX, rect.x);
      maxX = Math.max(maxX, rect.x + rect.w);
      for (const obj of objs) {
        if (obj.kind === 'instance' && obj.name) {
          const key = obj.name.toLowerCase();
          if (!result.instances.has(key)) {
            result.instances.set(key, { name: obj.name, rect });
          }
        }
      }
      continue;
    }

    if (h.kind === 'label' && h.points.length >= 2) {
      const p0 = toScreen(h.points[0][0], h.points[0][1]);
      const p1 = toScreen(h.points[1][0], h.points[1][1]);
      const rect = {
        x: Math.min(p0.x, p1.x),
        y: Math.min(p0.y, p1.y),
        w: Math.abs(p1.x - p0.x),
        h: Math.abs(p1.y - p0.y),
      };
      result.obstacles.push(rect);
      for (const obj of objs) {
        if (obj.kind === 'net' && obj.name) {
          const key = obj.name.toLowerCase();
          if (!netLabels.has(key)) netLabels.set(key, { name: obj.name, rect, source: 'label' });
        }
      }
      continue;
    }

    if (h.kind === 'wire' && h.points.length >= 2) {
      let bestMid = null;
      let bestScore = -1;
      for (let i = 1; i < h.points.length; i++) {
        const a = toScreen(h.points[i - 1][0], h.points[i - 1][1]);
        const b = toScreen(h.points[i][0], h.points[i][1]);
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const horizBonus = Math.abs(b.y - a.y) < 2 ? 1.35 : 1;
        const score = len * horizBonus;
        if (score > bestScore) {
          bestScore = score;
          bestMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, score };
        }
      }
      if (bestMid) {
        for (const obj of objs) {
          if (obj.kind === 'net' && obj.name) {
            const key = obj.name.toLowerCase();
            const prev = netWires.get(key);
            if (!prev || bestMid.score > prev.score) {
              netWires.set(key, { name: obj.name, x: bestMid.x, y: bestMid.y, score: bestMid.score, source: 'wire' });
            }
          }
        }
      }
      continue;
    }

    if (h.kind === 'pin' && h.points.length >= 1) {
      const p = toScreen(h.points[0][0], h.points[0][1]);
      for (const obj of objs) {
        if (obj.kind === 'net' && obj.name) {
          const key = obj.name.toLowerCase();
          if (!netPins.has(key)) netPins.set(key, { name: obj.name, x: p.x, y: p.y, source: 'pin' });
        }
      }
    }
  }

  if (Number.isFinite(minX) && Number.isFinite(maxX)) {
    result.centerX = (minX + maxX) / 2;
  }

  for (const [key, item] of netLabels.entries()) {
    result.nets.set(key, {
      name: item.name,
      x: item.rect.x + item.rect.w / 2,
      y: item.rect.y + item.rect.h + 3,
      rect: item.rect,
      source: 'label',
    });
  }
  for (const [key, item] of netWires.entries()) {
    if (!result.nets.has(key)) {
      result.nets.set(key, { name: item.name, x: item.x, y: item.y - 11, source: 'wire' });
    }
  }
  for (const [key, item] of netPins.entries()) {
    if (!result.nets.has(key)) {
      result.nets.set(key, { name: item.name, x: item.x + 6, y: item.y - 10, source: 'pin' });
    }
  }

  return result;
}

function overlapArea(a, b) {
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return x * y;
}

/**
 * Choose a collision-minimizing screen rect for a device DC callout around its symbol box.
 */
export function pickDeviceCalloutRect(symbolRect, size, { centerX, viewport, placed = [], obstacles = [] }) {
  const gap = 6;
  const cx = symbolRect.x + symbolRect.w / 2;
  const cy = symbolRect.y + (symbolRect.h - size.h) / 2;
  const preferLeft = cx < centerX;
  const outX = preferLeft ? symbolRect.x - size.w - gap : symbolRect.x + symbolRect.w + gap;
  const inX = preferLeft ? symbolRect.x + symbolRect.w + gap : symbolRect.x - size.w - gap;
  const outSide = preferLeft ? 'left' : 'right';
  const inSide = preferLeft ? 'right' : 'left';
  const farOutX = preferLeft ? symbolRect.x - size.w - gap * 3.5 : symbolRect.x + symbolRect.w + gap * 3.5;

  const candidates = [
    { x: outX, y: cy, side: outSide },
    { x: cx - size.w / 2, y: symbolRect.y + symbolRect.h + gap, side: 'bottom' },
    { x: inX, y: cy, side: inSide },
    { x: cx - size.w / 2, y: symbolRect.y - size.h - gap, side: 'top' },
    { x: outX, y: symbolRect.y - size.h * 0.55, side: outSide },
    { x: outX, y: symbolRect.y + symbolRect.h - size.h * 0.45, side: outSide },
    { x: preferLeft ? symbolRect.x - size.w * 0.78 : symbolRect.x + symbolRect.w - size.w * 0.22, y: symbolRect.y + symbolRect.h + gap, side: 'bottom' },
    { x: preferLeft ? symbolRect.x - size.w * 0.78 : symbolRect.x + symbolRect.w - size.w * 0.22, y: symbolRect.y - size.h - gap, side: 'top' },
    { x: farOutX, y: cy, side: outSide },
    { x: inX, y: symbolRect.y + symbolRect.h - size.h * 0.4, side: inSide },
  ];

  const vw = viewport?.width || 1200;
  const vh = viewport?.height || 800;
  let best = candidates[0];
  let bestPenalty = Infinity;

  candidates.forEach((cand, idx) => {
    const rect = { x: cand.x, y: cand.y, w: size.w, h: size.h };
    let penalty = idx * 4;
    if (rect.x < 4) penalty += (4 - rect.x) * 45;
    if (rect.y < 4) penalty += (4 - rect.y) * 45;
    if (rect.x + rect.w > vw - 4) penalty += (rect.x + rect.w - (vw - 4)) * 45;
    if (rect.y + rect.h > vh - 4) penalty += (rect.y + rect.h - (vh - 4)) * 45;
    for (const p of placed) penalty += overlapArea(rect, p) * 14;
    for (const obs of obstacles) penalty += overlapArea(rect, obs) * 2.2;
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      best = { ...rect, side: cand.side };
    }
  });

  const maxX = Math.max(4, vw - size.w - 4);
  const maxY = Math.max(4, vh - size.h - 4);
  return {
    ...best,
    x: Math.max(4, Math.min(maxX, best.x)),
    y: Math.max(4, Math.min(maxY, best.y)),
  };
}

/**
 * Reusable Virtuoso-style DC Annotation toolbar control (toggle + fixed-position dropdown popover)
 * mountable in BOTH the multi-strip waveform bar and the native Spectre/SpiceOwl waveform bar.
 */
export function createDcAnnotateControl(doc, {
  hasData = false,
  config = createDcAnnotationConfig('compact'),
  onChange = () => {},
} = {}) {
  let state = { ...config };
  let available = Boolean(hasData);

  const wrap = doc.createElement('div');
  wrap.className = 'cd-dc-ctrl';

  const mainBtn = doc.createElement('button');
  mainBtn.type = 'button';
  mainBtn.className = 'cd-dc-btn';
  mainBtn.dataset.action = 'dc-annotate-toggle';

  const menuBtn = doc.createElement('button');
  menuBtn.type = 'button';
  menuBtn.className = 'cd-dc-caret';
  menuBtn.dataset.action = 'dc-annotate-menu';
  menuBtn.textContent = '▾';
  menuBtn.title = '配置原理图 DC 标注字段（参考 Virtuoso）';
  menuBtn.setAttribute('aria-haspopup', 'true');
  menuBtn.setAttribute('aria-expanded', 'false');

  const popover = doc.createElement('div');
  popover.className = 'cd-dc-popover';
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Virtuoso 风格原理图 DC 标注配置');
  popover.hidden = true;

  wrap.append(mainBtn, menuBtn);
  const popParent = doc.body || wrap;
  popParent.append(popover);

  function positionPopover() {
    if (popParent !== doc.body || typeof menuBtn.getBoundingClientRect !== 'function') return;
    const win = doc.defaultView || globalThis.window;
    const rect = menuBtn.getBoundingClientRect();
    const vw = win?.innerWidth || 1280;
    const vh = win?.innerHeight || 800;
    const popW = popover.offsetWidth || 252;
    const popH = popover.offsetHeight || 286;
    const left = Math.min(vw - popW - 8, Math.max(8, rect.right - popW));
    let top = rect.bottom + 6;
    if (top + popH > vh - 8 && rect.top - popH - 6 >= 8) {
      top = rect.top - popH - 6;
    } else if (top + popH > vh - 8) {
      top = Math.max(8, vh - popH - 8);
    }
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }

  function syncUi() {
    const active = available && Boolean(state.enabled);
    mainBtn.disabled = !available;
    menuBtn.disabled = !available;
    mainBtn.classList.toggle('is-active', active);
    menuBtn.classList.toggle('is-active', active);
    mainBtn.setAttribute('aria-pressed', String(active));
    mainBtn.textContent = active ? 'DC 标注: 开' : 'DC 标注';
    mainBtn.title = available
      ? (active ? '点击隐藏原理图上的 DC 电压与工作点标注' : '点击将 DC 仿真数据标注到原理图上（Virtuoso 风格）')
      : '当前仿真未包含 DC / dcOp 工作点数据';
    renderPopover();
  }

  function emit(next) {
    state = { ...next };
    syncUi();
    onChange({ ...state });
  }

  function renderPopover() {
    popover.replaceChildren();
    const head = doc.createElement('div');
    head.className = 'cd-dc-pop-head';
    const title = doc.createElement('strong');
    title.textContent = '原理图直流工作点标注';
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cd-dc-pop-close';
    closeBtn.textContent = '×';
    closeBtn.onclick = () => closeMenu();
    head.append(title, closeBtn);
    popover.append(head);

    const presets = doc.createElement('div');
    presets.className = 'cd-dc-presets';
    for (const [key, def] of Object.entries(DC_ANNOTATE_PRESETS)) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'cd-dc-preset' + (state.preset === key ? ' is-active' : '');
      b.dataset.preset = key;
      b.textContent = def.label;
      b.onclick = () => emit(applyDcPreset(key));
      presets.append(b);
    }
    popover.append(presets);

    const list = doc.createElement('div');
    list.className = 'cd-dc-fields';
    for (const field of DC_FIELD_DEFS) {
      const row = doc.createElement('label');
      row.className = 'cd-dc-field';
      const input = doc.createElement('input');
      input.type = 'checkbox';
      input.checked = Boolean(state.enabled && state[field.key]);
      input.onchange = () => {
        const next = { ...state, [field.key]: input.checked, preset: 'custom' };
        const anyChecked = DC_FIELD_DEFS.some(f => next[f.key]);
        next.enabled = anyChecked;
        if (!anyChecked) next.preset = 'off';
        emit(next);
      };
      const text = doc.createElement('span');
      text.textContent = field.label;
      row.append(input, text);
      list.append(row);
    }
    popover.append(list);
  }

  function closeMenu() {
    popover.hidden = true;
    menuBtn.setAttribute('aria-expanded', 'false');
  }

  mainBtn.onclick = () => {
    if (!available) return;
    if (state.enabled) {
      emit({ ...state, enabled: false, preset: 'off' });
    } else {
      const anyField = DC_FIELD_DEFS.some(f => state[f.key]);
      if (anyField) {
        const matched = Object.entries(DC_ANNOTATE_PRESETS).find(([id, p]) => (
          id !== 'off' && DC_FIELD_DEFS.every(f => Boolean(state[f.key]) === Boolean(p[f.key]))
        ));
        emit({ ...state, enabled: true, preset: matched ? matched[0] : 'custom' });
      } else {
        emit(applyDcPreset('compact'));
      }
    }
  };

  menuBtn.onclick = e => {
    e.stopPropagation();
    if (!available) return;
    const opening = popover.hidden;
    popover.hidden = !opening;
    menuBtn.setAttribute('aria-expanded', String(opening));
    if (opening) positionPopover();
  };

  const onDocClick = e => {
    if (!popover.hidden && !wrap.contains(e.target) && !popover.contains(e.target)) closeMenu();
  };
  const onDocKey = e => {
    if (!popover.hidden && e.key === 'Escape') closeMenu();
  };
  doc.addEventListener?.('click', onDocClick);
  doc.addEventListener?.('keydown', onDocKey);

  syncUi();

  return Object.freeze({
    element: wrap,
    popover,
    setAvailable(nextAvail) {
      available = Boolean(nextAvail);
      if (!available) closeMenu();
      syncUi();
    },
    setConfig(next) {
      state = { ...state, ...(next || {}) };
      syncUi();
    },
    getConfig: () => ({ ...state }),
    destroy() {
      doc.removeEventListener?.('click', onDocClick);
      doc.removeEventListener?.('keydown', onDocKey);
      popover.remove();
      wrap.remove();
    },
  });
}
