// Example circuit plugin: a mirror-bias generator and a read-only bias checker.
// It imports nothing: the host provides context and applies the proposal transactionally.

function pick(options, key, fallback) {
  const value = options?.[key];
  return value === undefined || value === null || value === '' ? fallback : value;
}

function paramKey(instance, wanted) {
  return Object.keys(instance.params || {}).find((key) => key.toLowerCase() === wanted) || wanted.toUpperCase();
}

function paramValue(instance, wanted) {
  const key = Object.keys(instance.params || {}).find((name) => name.toLowerCase() === wanted);
  return key ? String(instance.params[key]) : '';
}

function uniqueName(base, instances) {
  const used = new Set(instances.map((instance) => instance.name));
  if (!used.has(base)) return base;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base}${index}`;
    if (!used.has(candidate)) return candidate;
  }
  throw Error(`无法为 ${base} 生成唯一名称。`);
}

function mosType(instance) {
  const model = String(instance?.model || '').toLowerCase();
  if (model.includes('pmos') || model.includes('pfet')) return 'pmos';
  if (model.includes('nmos') || model.includes('nfet')) return 'nmos';
  return null;
}

function isCurrentSource(instance) {
  const model = String(instance?.model || '').toLowerCase();
  return model === 'isource' || model === 'idc' || /^i/.test(instance?.name || '');
}

function isDiodeConnected(instance) {
  return Array.isArray(instance?.nodes) && instance.nodes[0] && instance.nodes[0] === instance.nodes[1];
}

function selectedInstance(context) {
  const selection = context?.selection;
  if (!selection || selection.kind !== 'instance') return null;
  return context.document.instances.find((instance) => instance.name === selection.name) || null;
}

function mosInstances(context) {
  const selected = selectedInstance(context);
  return selected
    ? [selected]
    : context.document.instances.filter((instance) => mosType(instance));
}

function mirrorParams(instance, options) {
  const params = {};
  const width = pick(options, 'mirrorWidth', paramValue(instance, 'w'));
  const length = pick(options, 'mirrorLength', paramValue(instance, 'l'));
  if (width) params[paramKey(instance, 'w')] = String(width);
  if (length) params[paramKey(instance, 'l')] = String(length);
  return params;
}

function generateBias(context, options) {
  const instance = selectedInstance(context);
  if (!instance) throw Error('请先在原理图中选中一个 MOS 放大器。');
  const type = mosType(instance);
  if (!type) throw Error(`只支持 MOS 器件：${instance.model}`);
  if (!Array.isArray(instance.nodes) || instance.nodes.length < 4) throw Error('选中的器件不是四端 MOS。');
  const gate = instance.nodes[1];
  if (!gate) throw Error('选中的 MOS 没有栅极网络。');

  const supply = String(pick(options, 'supplyNet', 'vdd')).trim();
  const ground = String(pick(options, 'groundNet', '0')).trim();
  const current = String(pick(options, 'biasCurrent', '20u')).trim();
  if (!supply || !ground || !current) throw Error('电源、地和参考电流不能为空。');
  if (supply === ground) throw Error('电源网络和地网络不能相同。');

  const at = instance.at;
  const offset = at ? {x: at.x - 8, y: at.y - 10} : null;
  const biasName = uniqueName('MBIAS', context.document.instances);
  const sourceName = uniqueName('IBIAS', context.document.instances);
  const params = mirrorParams(instance, options);
  const isPmos = type === 'pmos';
  const biasNodes = isPmos
    ? [gate, gate, supply, supply]
    : [gate, gate, ground, ground];
  const sourceNodes = isPmos ? [gate, ground] : [supply, gate];

  const drivers = context.document.instances.filter((other) => (
    other.name !== instance.name
    && Array.isArray(other.nodes)
    && other.nodes.includes(gate)
    && (isCurrentSource(other) || (mosType(other) && isDiodeConnected(other)))
  ));
  const warnings = drivers.length
    ? [`网络 ${gate} 已由 ${drivers.map((driver) => driver.name).join('、')} 驱动；应用前请确认不会重复偏置。`]
    : [];

  const operations = [
    {
      op: 'instance.add',
      instance: {
        name: biasName,
        prefix: 'M',
        model: instance.model,
        nodes: biasNodes,
        params,
        orient: at?.orient || 'R0',
        ...(offset ? {x: offset.x, y: offset.y} : {}),
      },
    },
    {
      op: 'rnl.add',
      statements: [
        `%biasMirror = #${biasName}(ref) #${instance.name}(out) @AS ${isPmos ? '$CURRENT_MIRROR_P' : '$CURRENT_MIRROR_N'};`,
        `{#${biasName} #${instance.name}} @AS $MATCHED;`,
      ],
    },
    {
      op: 'instance.add',
      instance: {
        name: sourceName,
        prefix: 'I',
        model: 'isource',
        nodes: sourceNodes,
        params: {dc: current},
        orient: 'R0',
        ...(offset ? {x: offset.x, y: offset.y - 6} : {}),
      },
    },
  ];

  return {
    summary: `为 ${instance.name} 的 ${gate} 偏置生成 ${biasName} + ${sourceName}`,
    proposal: {operations},
    warnings,
  };
}

function checkBias(context) {
  const instances = mosInstances(context);
  if (!instances.length) {
    return {
      summary: '没有找到可检查的 MOS 器件。',
      report: {title: '偏置网络检查', format: 'text', body: '没有找到可检查的 MOS 器件。'},
      annotations: [],
      warnings: [],
    };
  }

  const annotations = [];
  const rows = [['器件', '栅极网络', '镜像管', '参考电流', '结果']];
  for (const instance of instances) {
    const type = mosType(instance);
    if (!type || !Array.isArray(instance.nodes) || instance.nodes.length < 4) {
      rows.push([instance.name, '—', '—', '—', '不是四端 MOS']);
      annotations.push({
        target: {kind: 'instance', name: instance.name},
        label: '不是四端 MOS，无法检查偏置',
        severity: 'warning',
        detail: `型号：${instance.model}`,
      });
      continue;
    }
    const gate = instance.nodes[1];
    const mirror = context.document.instances.find((other) => (
      other.name !== instance.name
      && mosType(other) === type
      && Array.isArray(other.nodes)
      && other.nodes[1] === gate
      && isDiodeConnected(other)
    ));
    const source = context.document.instances.find((other) => (
      isCurrentSource(other)
      && Array.isArray(other.nodes)
      && other.nodes.includes(gate)
    ));
    const ok = Boolean(mirror && source);
    rows.push([instance.name, gate || '—', mirror?.name || '—', source?.name || '—', ok ? '已偏置' : '缺少偏置']);
    annotations.push({
      target: {kind: 'instance', name: instance.name},
      label: ok ? `栅极 ${gate} 已由 ${mirror.name} + ${source.name} 偏置` : `栅极 ${gate} 的偏置不完整`,
      severity: ok ? 'info' : 'warning',
      detail: ok ? '检测到二极管连接的镜像管和参考电流。' : '需要同时存在栅漏短接的镜像管和接到栅极的参考电流。',
    });
  }

  return {
    summary: `检查了 ${instances.length} 个 MOS 的栅极偏置。`,
    report: {title: '偏置网络检查', format: 'table', rows},
    annotations,
    warnings: [],
  };
}

export const actions = {
  'generate-bias': generateBias,
  'check-bias': checkBias,
};
