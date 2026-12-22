// DOM builders for the plugin center's result, report, operation list and diff preview.
const MAX_DIFF_LINES = 400;

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

export function renderReport(doc, report) {
  const section = el(doc, 'section', 'cg-plugin-section');
  section.append(el(doc, 'h4', 'cg-plugin-section-title', report.title || '报告'));
  if (report.format === 'table') {
    const table = el(doc, 'table', 'cg-plugin-report-table');
    const head = el(doc, 'thead');
    const headRow = el(doc, 'tr');
    for (const cell of report.rows[0] || []) headRow.append(el(doc, 'th', '', cell));
    head.append(headRow);
    table.append(head);
    const body = el(doc, 'tbody');
    for (const row of report.rows.slice(1)) {
      const tr = el(doc, 'tr');
      for (const cell of row) tr.append(el(doc, 'td', '', cell));
      body.append(tr);
    }
    table.append(body);
    section.append(table);
  } else {
    section.append(el(doc, 'pre', 'cg-plugin-report-text', report.body));
  }
  return section;
}

export function renderAnnotations(doc, annotations) {
  if (!annotations?.length) return null;
  const section = el(doc, 'section', 'cg-plugin-section');
  section.append(el(doc, 'h4', 'cg-plugin-section-title', `标注（${annotations.length}）`));
  const list = el(doc, 'ul', 'cg-plugin-annotations');
  for (const annotation of annotations) {
    const item = el(doc, 'li', `cg-plugin-annotation is-${annotation.severity}`);
    item.append(el(doc, 'span', 'cg-plugin-annotation-target', `${annotation.target.kind} ${annotation.target.name}`));
    item.append(el(doc, 'span', 'cg-plugin-annotation-label', annotation.label));
    if (annotation.detail) item.append(el(doc, 'span', 'cg-plugin-annotation-detail', annotation.detail));
    list.append(item);
  }
  section.append(list);
  return section;
}

export function renderWarnings(doc, warnings) {
  if (!warnings?.length) return null;
  const section = el(doc, 'section', 'cg-plugin-section');
  section.append(el(doc, 'h4', 'cg-plugin-section-title', '提示'));
  const list = el(doc, 'ul', 'cg-plugin-warnings');
  for (const warning of warnings) list.append(el(doc, 'li', '', warning));
  section.append(list);
  return section;
}

export function renderOperations(doc, operations) {
  const section = el(doc, 'section', 'cg-plugin-section');
  section.append(el(doc, 'h4', 'cg-plugin-section-title', `操作（${operations.length}）`));
  const list = el(doc, 'ol', 'cg-plugin-operations');
  for (const operation of operations) {
    let label = operation.op;
    if (operation.op === 'instance.add') label += ` ${operation.instance.name} (${operation.instance.model})`;
    else if (operation.op === 'instance.update') label += ` ${operation.instance.name}`;
    else if (operation.op === 'instance.remove') label += ` ${operation.instance.name}`;
    else if (operation.op === 'instance.place') label += ` ${operation.instance.name}`;
    else if (operation.op === 'rnl.add') label += ` ${operation.statements.length} 条语句`;
    list.append(el(doc, 'li', '', label));
  }
  section.append(list);
  return section;
}

export function renderDiff(doc, lines) {
  const section = el(doc, 'section', 'cg-plugin-section');
  section.append(el(doc, 'h4', 'cg-plugin-section-title', '网表变化'));
  const pre = el(doc, 'pre', 'cg-plugin-diff');
  const shown = lines.slice(0, MAX_DIFF_LINES);
  for (const line of shown) {
    const row = el(doc, 'span', `cg-plugin-diff-line is-${line.type}`);
    row.textContent = `${line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '} ${line.text}`;
    pre.append(row, doc.createTextNode('\n'));
  }
  if (lines.length > MAX_DIFF_LINES) {
    pre.append(doc.createTextNode(`… 仅显示前 ${MAX_DIFF_LINES} 行\n`));
  }
  section.append(pre);
  return section;
}

export function renderResult(doc, {result, preview}) {
  const wrap = el(doc, 'div', 'cg-plugin-result');
  wrap.append(el(doc, 'p', 'cg-plugin-result-summary', result.summary || '插件运行完成。'));

  const report = result.report ? renderReport(doc, result.report) : null;
  if (report) wrap.append(report);
  const annotations = renderAnnotations(doc, result.annotations);
  if (annotations) wrap.append(annotations);
  const warnings = renderWarnings(doc, result.warnings);
  if (warnings) wrap.append(warnings);

  if (preview?.proposal) {
    wrap.append(renderOperations(doc, preview.operations));
    if (preview.diff?.length) wrap.append(renderDiff(doc, preview.diff));
    if (preview.validationError) {
      wrap.append(el(doc, 'p', 'cg-plugin-error', `校验失败：${preview.validationError}`));
    }
  }
  return wrap;
}
