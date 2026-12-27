// Pure schematic canvas double-click routing and source-editor line/offset location helpers.

function escapeRegExp(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function defaultOpens(doc, objIndex) {
  const obj = doc && objIndex !== null && objIndex !== undefined ? doc.objects?.[objIndex] : null;
  return obj && obj.kind === 'instance' && obj.opens !== null && obj.opens !== undefined ? obj.opens : null;
}

/**
 * In a single-file view of a multi-file document, a subcircuit defined in another file has
 * `opens === null` and its child entry carries the outline `host` index instead.
 * Treat those instances as descendable, matching RNL's own `definedElsewhere`/`canOpen` logic.
 */
function hasExternalDefinition(doc, obj, levelIndex = 0) {
  if (!doc || !obj || obj.kind !== 'instance') return false;
  if (obj.opens !== null && obj.opens !== undefined) return false;
  const levels = Array.isArray(doc.levels) ? doc.levels : [];
  const level = levels.find((entry) => entry && entry.host === obj.level) || levels[levelIndex];
  const child = Array.isArray(level?.children)
    ? level.children.find((entry) => entry && entry.instance === obj.name)
    : null;
  return Boolean(
    child
    && (child.level === null || child.level === undefined)
    && child.host !== null
    && child.host !== undefined,
  );
}

/**
 * Resolve the declaring file index and 1-based line range for an RNL instance object.
 * Handles cross-file top-level `include` where `obj.lines[0]` differs from the active level's file.
 */
export function resolveInstanceSourceLocation(doc, objectIndex, levelIndex = 0) {
  const obj = doc && objectIndex !== null && objectIndex !== undefined ? doc.objects?.[objectIndex] : null;
  if (!obj || obj.kind !== 'instance') return null;

  const spans = Array.isArray(doc.spans) ? doc.spans : [];
  const nameSpan =
    spans.find((s) => s && s.object === objectIndex && s.kind === 'name')
    || spans.find((s) => s && s.object === objectIndex)
    || null;

  const files = Array.isArray(doc.files) ? doc.files : [];
  let fileIndex = doc.levels?.[levelIndex]?.lines?.[0] ?? 0;
  if (Array.isArray(obj.lines) && Number.isInteger(obj.lines[0]) && files[obj.lines[0]]) {
    fileIndex = obj.lines[0];
  } else if (Number.isInteger(nameSpan?.file) && files[nameSpan.file]) {
    fileIndex = nameSpan.file;
  }

  let startLine = null;
  let endLine = null;
  if (Array.isArray(obj.lines) && Number.isInteger(obj.lines[1]) && obj.lines[1] >= 1) {
    startLine = obj.lines[1];
    endLine = Number.isInteger(obj.lines[2]) && obj.lines[2] >= startLine ? obj.lines[2] : startLine;
  } else if (Number.isInteger(nameSpan?.line) && nameSpan.line >= 1) {
    startLine = nameSpan.line;
    endLine = nameSpan.line;
  }

  const hasSpanOnStart = Boolean(nameSpan && startLine !== null && nameSpan.line === startLine);
  return {
    objectIndex,
    instanceName: String(obj.name || ''),
    fileIndex,
    startLine,
    endLine,
    nameCol: hasSpanOnStart && Number.isInteger(nameSpan.col) && nameSpan.col >= 1 ? nameSpan.col : null,
    nameLen: hasSpanOnStart && Number.isInteger(nameSpan.len) && nameSpan.len > 0 ? nameSpan.len : null,
  };
}

/**
 * Compute 0-based `<textarea>` selection offsets (against LF-normalized text) and 1-based line numbers
 * for an instance's declaration statement. Falls back to matching the instance name if line numbers
 * are unavailable or out of range.
 */
export function computeSourceSelection(text, location) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
  if (!normalized || !location) return null;

  const lineStarts = [0];
  for (let i = 0; i < normalized.length; i++) {
    if (normalized.charCodeAt(i) === 10) lineStarts.push(i + 1);
  }
  const lineCount = lineStarts.length;
  const lineTextAt = (lineNo) => {
    const start = lineStarts[lineNo - 1];
    const end = lineNo < lineCount ? lineStarts[lineNo] - 1 : normalized.length;
    return normalized.slice(start, end);
  };
  const rangeForLines = (startLine, endLine) => {
    const s = Math.max(1, Math.min(startLine, lineCount));
    const e = Math.max(s, Math.min(endLine || s, lineCount));
    const startOffset = lineStarts[s - 1];
    const endOffset = e < lineCount ? lineStarts[e] - 1 : normalized.length;
    return { startOffset, endOffset, startLine: s, endLine: e };
  };

  if (Number.isInteger(location.startLine) && location.startLine >= 1 && location.startLine <= lineCount) {
    return rangeForLines(location.startLine, location.endLine || location.startLine);
  }

  const name = String(location.instanceName || '').trim();
  if (!name) return null;
  const exactRe = new RegExp(`^\\s*${escapeRegExp(name)}(?=[\\s(]|$)`);
  const ciRe = new RegExp(`^\\s*${escapeRegExp(name)}(?=[\\s(]|$)`, 'i');
  let foundLine = null;
  for (let n = 1; n <= lineCount; n++) {
    if (exactRe.test(lineTextAt(n))) {
      foundLine = n;
      break;
    }
  }
  if (foundLine === null) {
    for (let n = 1; n <= lineCount; n++) {
      if (ciRe.test(lineTextAt(n))) {
        foundLine = n;
        break;
      }
    }
  }
  if (foundLine === null) return null;

  // Include Spectre backslash (`\`) and SPICE leading-`+` continuation lines.
  let endLine = foundLine;
  while (endLine < lineCount) {
    const cur = lineTextAt(endLine);
    const next = lineTextAt(endLine + 1);
    if (/\\\s*$/.test(cur) || /^\s*\+/.test(next)) {
      endLine++;
      continue;
    }
    break;
  }
  return rangeForLines(foundLine, endLine);
}

/**
 * Compute clamped scrollTop that places `line` comfortably in the upper third of a monospace textarea.
 */
export function computeTextareaScrollTop({
  line = 1,
  lineHeight = 18.6,
  paddingTop = 0,
  clientHeight = 0,
  scrollHeight = 0,
} = {}) {
  const lh = Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : 18.6;
  const pad = Number.isFinite(paddingTop) && paddingTop > 0 ? paddingTop : 0;
  const targetY = pad + Math.max(0, (line || 1) - 1) * lh;
  const maxScroll = Math.max(0, (scrollHeight || 0) - (clientHeight || 0));
  return Math.max(0, Math.min(maxScroll, Math.round(targetY - (clientHeight || 0) / 3)));
}

/**
 * Format a concise location badge for the source editor dialog header.
 */
export function formatSourceLocationBadge(location) {
  if (!location) return '';
  const name = String(location.instanceName || '').trim();
  const hasStart = Number.isInteger(location.startLine) && location.startLine >= 1;
  const hasEnd = Number.isInteger(location.endLine) && location.endLine > location.startLine;
  const lineTag = hasStart ? (hasEnd ? `L${location.startLine}–${location.endLine}` : `L${location.startLine}`) : '';
  if (name && lineTag) return `${name} (${lineTag})`;
  return name || lineTag;
}

/**
 * Classify a schematic `#canvas` double-click according to AInalog's interaction priorities:
 * 1. Active edit tool (`W/I/M/L`) or probe mode (or post-tool cooldown) -> swallow (no fit, no dialog).
 * 2. Descendable subcircuit (`opens(k) !== null`, or defined in another file via `Child.host`) -> descend
 *    (box passes through; label/near-edge descends directly).
 * 3. Verilog-A behavioral instance -> yield to Verilog-A code jump.
 * 4. Any other non-descendable instance -> select instance and open source editor at its declaration line.
 * 5. Blank canvas or non-instance hits (wires, pins, net labels, virtual usages) -> swallow (disable upstream fit()).
 */
export function classifyCanvasDoubleClick({
  doc,
  levelIndex = 0,
  view,
  point,
  tool = 'select',
  probeActive = false,
  suppressDblClick = false,
  boxAt,
  hitsAt,
  opens = null,
  isVerilogAInstance = null,
} = {}) {
  if (probeActive) return { action: 'swallow', reason: 'probe' };
  if (tool !== 'select' || suppressDblClick) return { action: 'swallow', reason: 'edit-tool' };

  const level = doc?.levels?.[levelIndex];
  if (!doc || !level || !view || !point) return { action: 'swallow', reason: 'empty' };

  const getOpens = (k) => (typeof opens === 'function' ? opens(k) : defaultOpens(doc, k));
  const isVerilogA = (k) => typeof isVerilogAInstance === 'function' && isVerilogAInstance(k);
  const isCrossFile = (k) => hasExternalDefinition(doc, doc.objects?.[k], levelIndex);

  const classifyObjects = (objectIds, via) => {
    if (!Array.isArray(objectIds) || !objectIds.length) return null;
    for (const k of objectIds) {
      if (getOpens(k) !== null) return { action: 'descend', objectIndex: k, via };
    }
    for (const k of objectIds) {
      if (isCrossFile(k) && !isVerilogA(k)) return { action: 'descend', objectIndex: k, via };
    }
    for (const k of objectIds) {
      const obj = doc.objects?.[k];
      if (!obj || obj.kind !== 'instance') continue;
      if (isVerilogA(k)) {
        return { action: 'veriloga', objectIndex: k, via };
      }
      if (isCrossFile(k)) return { action: 'descend', objectIndex: k, via };
      return {
        action: 'source',
        objectIndex: k,
        object: obj,
        location: resolveInstanceSourceLocation(doc, k, levelIndex),
        via,
      };
    }
    return null;
  };

  const box = typeof boxAt === 'function' ? boxAt(level, view, point) : null;
  if (box) {
    return classifyObjects(box.objects, 'box') || { action: 'swallow', reason: 'non-instance-box' };
  }

  const hitRes = typeof hitsAt === 'function' ? hitsAt(level, view, point) : null;
  for (const h of hitRes?.hits || []) {
    if (!h || (h.kind !== 'label' && h.kind !== 'box')) continue;
    const classified = classifyObjects(h.objects, h.kind === 'label' ? 'label' : 'hit-box');
    if (classified) return classified;
  }

  return { action: 'swallow', reason: 'blank' };
}
