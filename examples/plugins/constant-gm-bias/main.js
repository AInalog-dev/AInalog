// Constant-gm mirror-bias generator for AInalog circuit plugins.
//
// This is a browser-side port of the zero-Qt core in
// D:\THU\SRT\topology-synth\editor\constant_gm_bias_generation.py
// (`build_constant_gm_starter_netlist`, lines 54-234). The original emits a
// symbolic topology netlist; this plugin emits the same topology as Spectre
// instances plus RNL 0.4 structure records. It imports nothing: the host
// validates and applies the proposal transactionally.

const DEFAULT_SIZE_RATIO = 4;
const DEFAULT_MIRROR_WIDTH = '10u';
const DEFAULT_LENGTH = '1u';
const DEFAULT_COMPLEMENTARY_WIDTH = '20u';
const DEFAULT_RESISTANCE = '5k';
const MAX_SIZE_RATIO = 16;

function pick(options, key, fallback) {
  const value = options?.[key];
  return value === undefined || value === null || value === '' ? fallback : value;
}

function textOption(options, key, fallback) {
  const value = pick(options, key, fallback);
  return String(value ?? '').trim();
}

function integerOption(options, key, fallback) {
  const raw = pick(options, key, fallback);
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_SIZE_RATIO) {
    throw Error(`尺寸比 K 必须是 1–${MAX_SIZE_RATIO} 的整数。`);
  }
  return value;
}

function paramValue(instance, wanted) {
  const key = Object.keys(instance?.params || {}).find((name) => name.toLowerCase() === wanted);
  return key ? String(instance.params[key]).trim() : '';
}

function mosType(model) {
  const value = String(model || '').toLowerCase();
  if (value.includes('pmos') || value.includes('pfet') || value.includes('pch')) return 'pmos';
  if (value.includes('nmos') || value.includes('nfet') || value.includes('nch')) return 'nmos';
  return null;
}

function targetType(instance) {
  const type = mosType(instance?.model);
  if (type) return type;
  const name = String(instance?.name || '').toLowerCase();
  if (name.startsWith('mp')) return 'pmos';
  if (name.startsWith('m')) return 'nmos';
  throw Error(`无法从型号 ${instance?.model || '(空)'} 判断 MOS 类型。`);
}

function selectedInstance(context) {
  const selection = context?.selection;
  if (!selection || selection.kind !== 'instance') {
    throw Error('请先在原理图中选中一个放大器 MOS 管。');
  }
  const instance = context?.document?.instances?.find((item) => item.name === selection.name);
  if (!instance) throw Error(`选中器件 ${selection.name} 不在当前层级中。`);
  return instance;
}

function modelFor(context, type, options, preferred = '') {
  const key = type === 'nmos' ? 'nmosModel' : 'pmosModel';
  const explicit = textOption(options, key, '');
  if (explicit) {
    const explicitType = mosType(explicit);
    if (explicitType && explicitType !== type) {
      throw Error(`选项 ${key} 不是 ${type.toUpperCase()} 型号：${explicit}`);
    }
    return explicit;
  }
  if (preferred && mosType(preferred) === type) return String(preferred).trim();

  const counts = new Map();
  for (const instance of context.document.instances) {
    if (mosType(instance.model) !== type) continue;
    const model = String(instance.model).trim();
    counts.set(model, (counts.get(model) || 0) + 1);
  }
  const best = [...counts.entries()].sort((left, right) => (
    right[1] - left[1] || left[0].localeCompare(right[0])
  ))[0];
  if (!best) {
    throw Error(`当前层级没有 ${type.toUpperCase()} 器件；请在插件选项中填写 ${key}。`);
  }
  return best[0];
}

function isVoltageSource(instance) {
  const model = String(instance?.model || '').toLowerCase();
  if (model === 'vsource' || model === 'vdc' || model === 'v') return true;
  return !model && /^v/i.test(instance?.name || '');
}

function isCurrentSource(instance) {
  const model = String(instance?.model || '').toLowerCase();
  if (model === 'isource' || model === 'idc' || model === 'i') return true;
  return !model && /^i/i.test(instance?.name || '');
}

function isDiodeConnected(instance) {
  return Boolean(mosType(instance?.model))
    && Array.isArray(instance?.nodes)
    && instance.nodes[0] === instance.nodes[1];
}

function sanitizeStem(net) {
  const stem = String(net || '')
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  if (!stem) return 'BIAS';
  return /^[0-9]/.test(stem) ? `N_${stem}` : stem;
}

function uniqueName(base, used) {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base}${index}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  throw Error(`无法为 ${base} 生成唯一器件名。`);
}

function uniqueNet(base, used) {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base}_${index}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  throw Error(`无法为 ${base} 生成唯一网络名。`);
}

function warningForTarget(target, instances, gate, type, supply, ground) {
  const warnings = [];
  const expectedSource = type === 'pmos' ? supply : ground;
  const source = target.nodes[2];
  if (source && source !== expectedSource) {
    warnings.push(
      `目标 ${target.name} 的源极是 ${source}，而 ${type.toUpperCase()} 生成电路使用 `
      + `${expectedSource}；请确认电源/地选项。`,
    );
  }
  if (target.nodes[0] === gate) {
    warnings.push(`目标 ${target.name} 自身是二极管接法，新增镜像会与它并联。`);
  }
  const drivers = instances.filter((other) => (
    other.name !== target.name
    && Array.isArray(other.nodes)
    && other.nodes.includes(gate)
  ));
  const voltage = drivers.filter(isVoltageSource);
  if (voltage.length) {
    throw Error(`网络 ${gate} 已被电压源 ${voltage.map((item) => item.name).join('、')} 固定，无法生成偏置。`);
  }
  const driven = drivers.filter((other) => (
    isCurrentSource(other) || isDiodeConnected(other)
  ));
  if (driven.length) {
    warnings.push(
      `网络 ${gate} 已由 ${driven.map((item) => item.name).join('、')} 驱动；`
      + '应用前请确认不会重复偏置。',
    );
  }
  return warnings;
}

function addOperation(operations, name, model, nodes, params, orient) {
  operations.push({
    op: 'instance.add',
    instance: {
      name,
      prefix: /^r/i.test(name) ? 'R' : 'M',
      model,
      nodes,
      params,
      orient,
    },
  });
}

function generateBias(context, options) {
  const target = selectedInstance(context);
  const type = targetType(target);
  if (!Array.isArray(target.nodes) || target.nodes.length < 4) {
    throw Error(`目标 ${target.name} 不是四端 MOS 管。`);
  }
  const gate = String(target.nodes[1] || '').trim();
  if (!gate) throw Error(`目标 ${target.name} 没有栅极网络。`);

  const supply = textOption(options, 'supplyNet', 'vdd');
  const ground = textOption(options, 'groundNet', '0');
  if (!supply || !ground) throw Error('电源网络和地网络不能为空。');
  if (supply === ground) throw Error('电源网络和地网络不能相同。');

  const sizeRatio = integerOption(options, 'sizeRatio', DEFAULT_SIZE_RATIO);
  const mirrorWidth = textOption(
    options,
    'mirrorWidth',
    paramValue(target, 'w') || DEFAULT_MIRROR_WIDTH,
  );
  const length = textOption(options, 'length', paramValue(target, 'l') || DEFAULT_LENGTH);
  const complementaryWidth = textOption(
    options,
    'complementaryWidth',
    DEFAULT_COMPLEMENTARY_WIDTH,
  );
  const resistance = textOption(
    options,
    'degenerationResistance',
    DEFAULT_RESISTANCE,
  );
  if (!mirrorWidth || !length || !complementaryWidth || !resistance) {
    throw Error('W/L、互补管宽度和退化电阻不能为空。');
  }

  const isNmos = type === 'nmos';
  const nmosModel = modelFor(
    context,
    'nmos',
    options,
    type === 'nmos' ? target.model : '',
  );
  const pmosModel = modelFor(
    context,
    'pmos',
    options,
    type === 'pmos' ? target.model : '',
  );
  const targetModel = isNmos ? nmosModel : pmosModel;
  const complementaryModel = isNmos ? pmosModel : nmosModel;

  const instances = context.document.instances;
  const usedNames = new Set(instances.map((instance) => instance.name));
  const usedNets = new Set([
    ...(context.document.nets || []).map((net) => net.name),
    ...instances.flatMap((instance) => instance.nodes || []),
  ]);
  usedNets.add(gate);

  const stem = sanitizeStem(gate);
  const nodeDeg = uniqueNet(`${stem}_CGM_R`, usedNets);
  const nodeMiddle = uniqueNet(`${stem}_CGM_${isNmos ? 'P' : 'N'}`, usedNets);
  const orient = target.at?.orient || 'R0';

  const mirrorName = uniqueName(`${target.name}r`, usedNames);
  const commonGateName = uniqueName(isNmos ? 'Mcgm2' : 'MPcgm2', usedNames);
  const complementaryOutputName = uniqueName(isNmos ? 'MPcgm1' : 'Mcgm1', usedNames);
  const complementaryDiodeName = uniqueName(isNmos ? 'MPcgm2' : 'Mcgm2', usedNames);
  const resistorName = uniqueName('Rcgm1', usedNames);

  const operations = [];
  const targetWarnings = warningForTarget(
    target,
    instances,
    gate,
    type,
    supply,
    ground,
  );

  if (isNmos) {
    addOperation(operations, mirrorName, targetModel,
      [gate, gate, ground, ground], {W: mirrorWidth, L: length}, orient);
    addOperation(operations, commonGateName, targetModel,
      [nodeMiddle, gate, nodeDeg, ground], {W: mirrorWidth, L: length, m: sizeRatio}, orient);
    addOperation(operations, complementaryOutputName, complementaryModel,
      [gate, nodeMiddle, supply, supply], {W: complementaryWidth, L: length}, orient);
    addOperation(operations, complementaryDiodeName, complementaryModel,
      [nodeMiddle, nodeMiddle, supply, supply], {W: complementaryWidth, L: length}, orient);
    addOperation(operations, resistorName, 'resistor',
      [nodeDeg, ground], {r: resistance}, orient);
  } else {
    addOperation(operations, mirrorName, targetModel,
      [gate, gate, supply, supply], {W: mirrorWidth, L: length}, orient);
    addOperation(operations, commonGateName, targetModel,
      [nodeMiddle, gate, nodeDeg, supply], {W: mirrorWidth, L: length, m: sizeRatio}, orient);
    addOperation(operations, complementaryOutputName, complementaryModel,
      [gate, nodeMiddle, ground, ground], {W: complementaryWidth, L: length}, orient);
    addOperation(operations, complementaryDiodeName, complementaryModel,
      [nodeMiddle, nodeMiddle, ground, ground], {W: complementaryWidth, L: length}, orient);
    addOperation(operations, resistorName, 'resistor',
      [nodeDeg, supply], {r: resistance}, orient);
  }

  const mirrorOutput = complementaryOutputName;
  const mirrorDiode = complementaryDiodeName;
  const mirrorSemantic = type === 'nmos' ? '$CURRENT_MIRROR_P' : '$CURRENT_MIRROR_N';
  operations.push({
    op: 'rnl.add',
    statements: [
      `%cgmMirror = #${mirrorOutput}(out) #${mirrorDiode}(ref) @AS ${mirrorSemantic};`,
      `{#${mirrorOutput} #${mirrorDiode}} @AS $MATCHED;`,
    ],
  });

  return {
    summary: `为 ${target.name} 生成 constant-gm 镜像偏置（${type.toUpperCase()}，K=${sizeRatio}，输出 ${gate}；模型 ${targetModel}/${complementaryModel}）`,
    proposal: {operations},
    warnings: targetWarnings,
  };
}

export const actions = {
  'generate-bias': generateBias,
};
