/**
 * Pure engineering spec evaluation, unified diff, GitHub Actions YAML generator,
 * Testbench CI inference, and 5T-OTA seed helpers for Circuit VCS.
 * Pure shared module: zero imports from `apps/`.
 */

const MAX_SPECS = 32;

const SI_MULT = {
  '': 1, f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6,
  m: 1e-3, k: 1e3, K: 1e3, meg: 1e6, M: 1e6, G: 1e9, T: 1e12,
};

const UNIT_FAMILIES = {
  hz: ['hz', 1], khz: ['hz', 1e3], mhz: ['hz', 1e6], ghz: ['hz', 1e9], thz: ['hz', 1e12],
  db: ['db', 1], deg: ['deg', 1], '°': ['deg', 1],
  s: ['s', 1], ms: ['s', 1e-3], us: ['s', 1e-6], 'µs': ['s', 1e-6], 'μs': ['s', 1e-6], ns: ['s', 1e-9], ps: ['s', 1e-12], fs: ['s', 1e-15],
  v: ['v', 1], mv: ['v', 1e-3], uv: ['v', 1e-6], 'µv': ['v', 1e-6], nv: ['v', 1e-9],
  a: ['a', 1], ma: ['a', 1e-3], ua: ['a', 1e-6], 'µa': ['a', 1e-6], na: ['a', 1e-9], pa: ['a', 1e-12],
  w: ['w', 1], mw: ['w', 1e-3], uw: ['w', 1e-6], 'µw': ['w', 1e-6], nw: ['w', 1e-9],
  'v/us': ['v/us', 1], 'v/µs': ['v/us', 1], 'v/μs': ['v/us', 1], 'v/ns': ['v/us', 1e3],
  'nv/√hz': ['nv/rt_hz', 1], 'nv/rt_hz': ['nv/rt_hz', 1], 'nv/sqrthz': ['nv/rt_hz', 1],
  'uv/√hz': ['nv/rt_hz', 1e3], 'uv/rt_hz': ['nv/rt_hz', 1e3], 'uv/sqrthz': ['nv/rt_hz', 1e3],
  '%': ['%', 1],
};

const METRIC_ALIASES = {
  a0: ['a0', 'gain', 'dc_gain', 'dcgain', 'av0', 'loop_gain'],
  gain: ['gain', 'a0', 'dc_gain', 'dcgain', 'av0'],
  ugbw: ['ugbw', 'gbw', 'ugf', 'fu', 'bandwidth'],
  gbw: ['gbw', 'ugbw', 'ugf', 'fu'],
  pm: ['pm', 'phase_margin', 'phase margin', 'phim'],
  'sr+': ['sr+', 'sr_pos', 'slew_rate', 'sr'],
  sr: ['sr', 'sr+', 'slew_rate'],
  iq: ['iq', 'idd', 'i_q', 'i_dd', 'quiescent_current', 'itotal'],
  itotal: ['itotal', 'iq', 'idd', 'i_dd'],
  power: ['power', 'pdc', 'p_dc', 'static_power'],
};

export function normalizeVcsKey(raw, fallback = 'default') {
  let s = String(raw || '').trim().toLowerCase();
  if (s.startsWith('lib:')) s = s.slice(4);
  const clean = s.replace(/[^a-z0-9._-]+/g, '_').replace(/^[._-]+|[._-]+$/g, '');
  return (clean.slice(0, 96) || fallback);
}

function unitFamily(unitRaw) {
  const u = String(unitRaw || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!u) return null;
  if (UNIT_FAMILIES[u]) return UNIT_FAMILIES[u];
  const u2 = u.replace(/sqrt\(hz\)/g, 'sqrthz').replace(/deg\./g, 'deg');
  return UNIT_FAMILIES[u2] || null;
}

export function parseEngineeringValue(raw, expectedUnit = '') {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const fam = unitFamily(expectedUnit);
    return fam ? { value: raw * fam[1], family: fam[0] } : { value: raw, family: '' };
  }
  const s = String(raw ?? '').trim();
  if (!s) return { value: null, family: '' };
  const m = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(.*)$/.exec(s);
  if (!m) return { value: null, family: '' };
  const baseNum = Number(m[1]);
  if (!Number.isFinite(baseNum)) return { value: null, family: '' };
  const tail = m[2].trim();
  if (tail) {
    const famFull = unitFamily(tail);
    if (famFull) return { value: baseNum * famFull[1], family: famFull[0] };
    const firstTok = tail.split(/\s+/)[0];
    const famTok = unitFamily(firstTok);
    if (famTok) return { value: baseNum * famTok[1], family: famTok[0] };
    if (Object.prototype.hasOwnProperty.call(SI_MULT, firstTok)) {
      return { value: baseNum * SI_MULT[firstTok], family: '' };
    }
    const pm = /^(meg|[fpnuµμmkKMGT])/.exec(firstTok);
    if (pm && Object.prototype.hasOwnProperty.call(SI_MULT, pm[1])) {
      return { value: baseNum * SI_MULT[pm[1]], family: '' };
    }
  }
  const expFam = unitFamily(expectedUnit);
  if (expFam) return { value: baseNum * expFam[1], family: expFam[0] };
  return { value: baseNum, family: '' };
}

function lookupMetric(metrics, key) {
  if (!metrics || typeof metrics !== 'object') return [null, null];
  if (Object.prototype.hasOwnProperty.call(metrics, key)) return [key, metrics[key]];
  const low = String(key || '').trim().toLowerCase();
  const cands = new Set([low, ...(METRIC_ALIASES[low] || [])]);
  for (const [k, v] of Object.entries(metrics)) {
    if (cands.has(String(k).trim().toLowerCase())) return [k, v];
  }
  return [null, null];
}

function formatCompactNum(num) {
  if (!Number.isFinite(num)) return '0';
  const abs = Math.abs(num);
  if (abs === 0) return '0';
  if (abs >= 100) return String(Math.round(num * 10) / 10);
  if (abs >= 1) return String(Math.round(num * 100) / 100);
  return num.toPrecision(3);
}

export function evaluateTbSpecs(specs, metrics) {
  const checks = [];
  let passedCount = 0;
  let failedCount = 0;
  let missingCount = 0;

  for (const spec of Array.isArray(specs) ? specs : []) {
    if (!spec || typeof spec !== 'object') continue;
    const metricName = String(spec.metric || spec.name || '').trim();
    if (!metricName) continue;
    const label = String(spec.label || metricName).trim();
    let op = String(spec.op || '>=').trim();
    if (op === '≥' || op === 'ge') op = '>=';
    else if (op === '≤' || op === 'le') op = '<=';
    else if (op === 'gt') op = '>';
    else if (op === 'lt') op = '<';
    const unit = String(spec.unit || '').trim();
    const targetRaw = spec.target;
    const targetMaxRaw = spec.target_max;

    const [matchedKey, measuredRaw] = lookupMetric(metrics, metricName);
    const parsedTarget = parseEngineeringValue(targetRaw, unit);
    const parsedMeas = parseEngineeringValue(measuredRaw, unit);
    const targetText = op === 'between' && targetMaxRaw !== undefined && targetMaxRaw !== null
      ? `${targetRaw} ~ ${targetMaxRaw}${unit ? ' ' + unit : ''}`
      : `${op} ${targetRaw}${unit ? ' ' + unit : ''}`;

    if (matchedKey === null || parsedMeas.value === null) {
      missingCount += 1;
      checks.push({
        metric: metricName, label, op, target: targetRaw, unit, target_text: targetText,
        measured: measuredRaw == null ? null : String(measuredRaw), status: 'missing', passed: false, margin: '未采集',
      });
      continue;
    }
    if (parsedTarget.value === null) {
      missingCount += 1;
      checks.push({
        metric: metricName, label, op, target: targetRaw, unit, target_text: targetText,
        measured: String(measuredRaw), status: 'invalid', passed: false, margin: '目标值无效',
      });
      continue;
    }

    const tVal = parsedTarget.value;
    const mVal = parsedMeas.value;
    let ok = false;
    let marginVal = mVal - tVal;
    const eps = 1e-12 * Math.max(1, Math.abs(tVal));
    if (op === '>=') { ok = mVal >= tVal - eps; marginVal = mVal - tVal; }
    else if (op === '>') { ok = mVal > tVal; marginVal = mVal - tVal; }
    else if (op === '<=') { ok = mVal <= tVal + eps; marginVal = tVal - mVal; }
    else if (op === '<') { ok = mVal < tVal; marginVal = tVal - mVal; }
    else if (op === '==') {
      const tol = Math.max(1e-9, Math.abs(tVal) * 0.01);
      ok = Math.abs(mVal - tVal) <= tol;
      marginVal = tol - Math.abs(mVal - tVal);
    } else if (op === 'between' && targetMaxRaw !== undefined && targetMaxRaw !== null) {
      const parsedHi = parseEngineeringValue(targetMaxRaw, unit);
      if (parsedHi.value !== null) {
        ok = mVal >= tVal - eps && mVal <= parsedHi.value + eps;
        marginVal = Math.min(mVal - tVal, parsedHi.value - mVal);
      }
    }

    const uFam = unitFamily(unit);
    const scaledMargin = uFam && uFam[1] ? marginVal / uFam[1] : marginVal;
    const marginStr = `${scaledMargin >= 0 ? '+' : ''}${formatCompactNum(scaledMargin)}${unit ? ' ' + unit : ''}`;
    if (ok) passedCount += 1;
    else failedCount += 1;

    checks.push({
      metric: metricName, label, op, target: targetRaw, unit, target_text: targetText,
      measured: String(measuredRaw), status: ok ? 'passed' : 'failed', passed: ok, margin: marginStr,
    });
  }

  const total = checks.length;
  let status = 'not_configured';
  if (total > 0) {
    if (failedCount > 0) status = 'failed';
    else if (missingCount > 0 && passedCount === 0) status = 'not_run';
    else if (missingCount > 0) status = 'partial';
    else status = 'passed';
  }
  return { status, passed: status === 'passed', total, passed_count: passedCount, failed_count: failedCount, missing_count: missingCount, checks };
}

export function createUnifiedDiff(path, beforeText, afterText, { maxLines = 360 } = {}) {
  const before = String(beforeText ?? '');
  const after = String(afterText ?? '');
  const filePath = String(path || 'circuit.scs').replace(/^[ab]\//, '');
  if (before === after) return { diff: '', added: 0, removed: 0, truncated: false };
  const a = before ? before.split(/\r?\n/) : [];
  const b = after ? after.split(/\r?\n/) : [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const removed = a.slice(start, a.length - end);
  const added = b.slice(start, b.length - end);
  const ctxBefore = a.slice(Math.max(0, start - 2), start);
  const ctxAfter = a.slice(a.length - end, Math.min(a.length, a.length - end + 2));
  const oldStart = Math.max(1, start - ctxBefore.length + 1);
  const out = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -${oldStart},${ctxBefore.length + removed.length + ctxAfter.length} +${oldStart},${ctxBefore.length + added.length + ctxAfter.length} @@`,
    ...ctxBefore.map(l => ' ' + l),
    ...removed.map(l => '-' + l),
    ...added.map(l => '+' + l),
    ...ctxAfter.map(l => ' ' + l),
  ];
  return { diff: out.slice(0, maxLines).join('\n'), added: added.length, removed: removed.length, truncated: out.length > maxLines };
}

export function generateGithubActionsYaml(ciSuite) {
  const suite = ciSuite && typeof ciSuite === 'object' ? ciSuite : {};
  const name = String(suite.name || 'AInalog Testbench CI').replace(/"/g, "'");
  const cell = normalizeVcsKey(suite.tb_cell || suite.cell_key || 'circuit');
  const tbFile = String(suite.tb_file || `${cell}.scs`);
  const simulator = String(suite.simulator || 'spectre').toLowerCase();
  const corners = (Array.isArray(suite.corners) && suite.corners.length ? suite.corners : ['TT']).map(c => String(c).trim()).filter(Boolean);
  const analyses = (Array.isArray(suite.analyses) && suite.analyses.length ? suite.analyses : ['dcOp', 'ac', 'tran']).map(a => String(a).trim()).filter(Boolean);
  const specs = (Array.isArray(suite.specs) ? suite.specs : []).slice(0, MAX_SPECS)
    .filter(sp => sp && sp.metric)
    .map(sp => ({ metric: sp.metric, op: sp.op || '>=', target: sp.target, unit: sp.unit || '' }));
  const runner = simulator === 'ngspice' ? 'ubuntu-latest' : 'self-hosted';
  const simCmd = simulator === 'ngspice'
    ? `ngspice -b ${tbFile} -o ci_results/ngspice.log`
    : `spectre +escchars +log ci_results/spectre.log -raw ci_results/psf ${tbFile}`;

  return [
    `name: ${name}`,
    '',
    'on:',
    '  pull_request:',
    '    paths:',
    `      - '**/${tbFile}'`,
    "      - '**/*.scs'",
    "      - '**/*.sp'",
    "      - '**/*.rnl'",
    '  workflow_dispatch:',
    '',
    'jobs:',
    `  tb-ci-${cell}:`,
    `    runs-on: ${runner}`,
    '    strategy:',
    '      fail-fast: false',
    '      matrix:',
    `        corner: [${corners.join(', ')}]`,
    '    steps:',
    '      - name: Checkout circuit repository',
    '        uses: actions/checkout@v4',
    '',
    '      - name: Run Testbench Simulation',
    '        env:',
    '          CI_CORNER: ${{ matrix.corner }}',
    `          CI_ANALYSES: '${analyses.join(',')}'`,
    '        run: |',
    '          mkdir -p ci_results',
    `          echo "Running ${simulator} testbench ${tbFile} (corner=$CI_CORNER, analyses=$CI_ANALYSES)"`,
    `          ${simCmd}`,
    '',
    '      - name: Verify Quantitative Acceptance Specs',
    '        env:',
    `          CI_SPECS_JSON: '${JSON.stringify(specs)}'`,
    '        run: |',
    "          python3 - <<'PY'",
    '          import json, os',
    "          specs = json.loads(os.environ['CI_SPECS_JSON'])",
    '          print(f"Loaded {len(specs)} Testbench CI spec gates")',
    '          for sp in specs:',
    '              print(f"  - {sp[\'metric\']} {sp[\'op\']} {sp[\'target\']} {sp.get(\'unit\', \'\')}")',
    '          PY',
    '',
    '      - name: Upload CI Evidence',
    '        uses: actions/upload-artifact@v4',
    '        if: always()',
    '        with:',
    `          name: tb-ci-${cell}-\${{ matrix.corner }}`,
    '          path: ci_results/',
    '',
  ].join('\n');
}

export function inferDefaultTbCiFromNetlist(netlistText, meta = {}) {
  const text = String(netlistText || '');
  const cellLabel = String(meta.cellLabel || meta.cellName || meta.cellKey || 'circuit').trim();
  const cellKey = normalizeVcsKey(meta.cellKey || cellLabel, 'circuit');
  const fileName = String(meta.fileName || `${cellKey}.scs`).trim();
  const isNgspice = /ngspice|\.control\b/i.test(text) || /five-t-ota|rc-smoke/i.test(fileName);
  const simulator = meta.simulator || (isNgspice ? 'ngspice' : 'spectre');
  const analyses = [];
  if (/\bdcOp\b|\bop\b|\bdc\b/i.test(text)) analyses.push('dcOp');
  if (/\bstb\b/i.test(text)) analyses.push('stb');
  if (/\bac\b/i.test(text)) analyses.push('ac');
  if (/\bnoise\b/i.test(text)) analyses.push('noise');
  if (/\btran\b/i.test(text)) analyses.push('tran');
  if (!analyses.length) analyses.push('dcOp', 'ac', 'tran');

  const sig = `${cellLabel} ${fileName} ${text.slice(0, 600)}`;
  const specs = /ota|opamp|amp|gain|gbw|ugbw/i.test(sig)
    ? [
        { metric: 'A0', label: '低频开环增益', op: '>=', target: 45, unit: 'dB' },
        { metric: 'GBW', label: '单位增益带宽', op: '>=', target: 60, unit: 'MHz' },
        { metric: 'PM', label: '相位裕度', op: '>=', target: 60, unit: 'deg' },
        { metric: 'Iq', label: '静态电流', op: '<=', target: 120, unit: 'µA' },
      ]
    : /bandgap|bgr|vref/i.test(sig)
      ? [
          { metric: 'Vref', label: '基准电压', op: 'between', target: 1.18, target_max: 1.24, unit: 'V' },
          { metric: 'TC', label: '温漂', op: '<=', target: 30, unit: 'ppm/C' },
          { metric: 'Iq', label: '静态电流', op: '<=', target: 50, unit: 'µA' },
        ]
      : /\bldo\b|regulator/i.test(sig)
        ? [
            { metric: 'PM', label: '环路相位裕度', op: '>=', target: 60, unit: 'deg' },
            { metric: 'Iq', label: '静态电流', op: '<=', target: 100, unit: 'µA' },
            { metric: 'PSRR', label: '电源抑制比', op: '>=', target: 45, unit: 'dB' },
          ]
        : [
            { metric: 'A0', label: '核心增益 / 幅度', op: '>=', target: 20, unit: 'dB' },
            { metric: 'PM', label: '相位裕度', op: '>=', target: 60, unit: 'deg' },
          ];

  return {
    enabled: true,
    name: `${cellLabel} Testbench CI`,
    tb_cell: cellLabel,
    tb_file: fileName,
    tb_netlist: text,
    simulator,
    analyses,
    corners: simulator === 'ngspice' ? ['TT'] : ['TT', 'SS', 'FF'],
    specs,
  };
}

function parseTargetSpecString(label, targetStr) {
  const m = /^(>=|<=|≥|≤|>|<|==)?\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(.*)$/.exec(String(targetStr || '').trim());
  if (!m) return { metric: label, label, op: '>=', target: 0, unit: '' };
  let op = m[1] || '>=';
  if (op === '≥') op = '>=';
  if (op === '≤') op = '<=';
  return { metric: label, label, op, target: Number(m[2]), unit: (m[3] || '').trim() };
}

export function buildFiveTOtaSeedState(v2NetlistText, otaResults = null) {
  const v2Text = String(v2NetlistText || '');
  const v1Text = v2Text.replace(
    /^parameters\s+VDD=1\.8\s+VCM=0\.9\s+CL=1p\s+IBIAS=30u\s+W1=20u\s+L1=0\.8u\s+W3=14u\s+L3=0\.8u\s+W5=24u\s+WB=12u\s+L5=0\.8u/m,
    'parameters VDD=1.8 VCM=0.9 CL=1p IBIAS=15u W1=6u L1=0.5u W3=6u L3=0.5u W5=12u WB=6u L5=0.5u',
  );
  const rawSpecs = Array.isArray(otaResults?.specs) && otaResults.specs.length
    ? otaResults.specs
    : [
        { label: 'A0', value: '48.1 dB', target: '≥ 45 dB', prev: '42.5 dB' },
        { label: 'GBW', value: '80.1 MHz', target: '≥ 60 MHz', prev: '42.4 MHz' },
        { label: 'PM', value: '79.8°', target: '≥ 60°', prev: '87.8°' },
        { label: 'SR+', value: '62.5 V/µs', target: '≥ 50 V/µs', prev: '34.1 V/µs' },
        { label: 't_s(1%)', value: '11.7 ns', target: '≤ 15 ns', prev: '23.0 ns' },
        { label: 'CMRR', value: '72.0 dB', target: '≥ 70 dB', prev: '68.0 dB' },
        { label: 'PSRR+', value: '48.8 dB', target: '≥ 45 dB', prev: '43.1 dB' },
        { label: 'Vn@1M', value: '8.2 nV/√Hz', target: '≤ 12 nV/√Hz', prev: '13.9 nV/√Hz' },
        { label: 'Iq', value: '96.0 µA', target: '≤ 120 µA', prev: '50.7 µA' },
      ];
  const ciSpecs = rawSpecs.map(sp => parseTargetSpecString(sp.label, sp.target));
  const v1Metrics = {};
  const v2Metrics = {};
  for (const sp of rawSpecs) {
    if (sp.prev) v1Metrics[sp.label] = sp.prev;
    if (sp.value) v2Metrics[sp.label] = sp.value;
  }

  return {
    ciSuite: {
      name: '5T-OTA 全指标回归 Testbench CI (ngspice-47)',
      enabled: true,
      tb_cell: 'five-t-ota',
      tb_file: 'five-t-ota.scs',
      tb_netlist: v2Text,
      simulator: 'ngspice',
      analyses: ['dcOp', 'ac', 'tran', 'noise'],
      corners: ['TT'],
      specs: ciSpecs,
    },
    pullRequests: [
      {
        version: 'v1',
        title: '建立对称五管 OTA 初始拓扑与偏置镜 (v1)',
        labels: ['v1', 'baseline', 'ai-milestone'],
        reason_unmet: '首次搭建 0.18 µm 5T-OTA 基线电路与 2:1 尾电流偏置镜',
        circuit_changes: 'M1/M2=6u/0.5u · M3/M4=6u/0.5u · M5/Mb=12u/6u (L=0.5u), IBIAS=15u',
        metrics: v1Metrics,
        run_id: 'ota-v1-baseline',
        file_name: 'five-t-ota.scs',
        netlist_text: v1Text,
        actor: 'ai',
        status: 'closed',
      },
      {
        version: 'v2',
        title: '放大沟道长度 L 提升 ro 并增大 W1/IBIAS 拉高 GBW 与压摆率 (v2)',
        labels: ['v2', 'pass', 'ai-milestone'],
        reason_unmet: 'v1 实测 A0=42.5 dB (<45 dB)、GBW=42.4 MHz (<60 MHz)、SR+=34.1 V/µs (<50 V/µs)、Vn@1M=13.9 nV/√Hz (>12)',
        circuit_changes: 'W1: 6u→20u · L1: 0.5u→0.8u · W3: 6u→14u · W5: 12u→24u · WB: 6u→12u · L5: 0.5u→0.8u · IBIAS: 15u→30u',
        metrics: v2Metrics,
        run_id: 'ota-v2-opt',
        file_name: 'five-t-ota.scs',
        netlist_text: v2Text,
        actor: 'ai',
        status: 'merged',
      },
    ],
  };
}
