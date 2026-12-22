// Validate and bound a plugin action result before it reaches the preview or the editor.
import {normalizeOperations} from './operations.js';

export const MAX_RESULT_BYTES = 256 * 1024;
export const MAX_ANNOTATIONS = 64;
export const MAX_REPORT_ROWS = 200;
export const MAX_REPORT_COLUMNS = 12;
const SEVERITIES = new Set(['info', 'warning', 'error']);

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function fail(message) {
  throw Error(`插件结果无效：${message}`);
}

function shortText(value, max, field, {required = false} = {}) {
  if (value === undefined || value === null) {
    if (required) fail(`${field} 必填。`);
    return '';
  }
  if (typeof value !== 'string') fail(`${field} 必须是字符串。`);
  const text = value.trim();
  if (required && !text) fail(`${field} 不能为空。`);
  if (text.length > max) fail(`${field} 不能超过 ${max} 字符。`);
  return text;
}

function normalizeReport(raw) {
  if (!plainObject(raw)) fail('report 必须是对象。');
  const allowed = new Set(['title', 'format', 'body', 'rows']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) fail(`report 包含未知字段：${key}`);
  }
  const title = shortText(raw.title, 120, 'report.title') || '插件报告';
  const format = raw.format === 'table' ? 'table' : 'text';
  if (raw.format !== undefined && !['text', 'table'].includes(raw.format)) fail('report.format 只能是 text 或 table。');
  if (format === 'text') {
    const body = shortText(raw.body, 120000, 'report.body', {required: true});
    return {title, format, body};
  }
  if (!Array.isArray(raw.rows) || !raw.rows.length || raw.rows.length > MAX_REPORT_ROWS) {
    fail(`report.rows 需要 1–${MAX_REPORT_ROWS} 行。`);
  }
  const rows = raw.rows.map((row, rowIndex) => {
    if (!Array.isArray(row) || !row.length || row.length > MAX_REPORT_COLUMNS) {
      fail(`report.rows[${rowIndex}] 需要 1–${MAX_REPORT_COLUMNS} 列。`);
    }
    return row.map((cell) => {
      if (typeof cell !== 'string' && typeof cell !== 'number') fail(`report.rows[${rowIndex}] 只能包含文本或数字。`);
      const text = String(cell);
      if (text.length > 2000) fail(`report.rows[${rowIndex}] 单元格过长。`);
      return text;
    });
  });
  return {title, format, rows};
}

function normalizeAnnotations(raw) {
  if (!Array.isArray(raw) || raw.length > MAX_ANNOTATIONS) fail(`annotations 需要 0–${MAX_ANNOTATIONS} 项。`);
  return raw.map((annotation, index) => {
    if (!plainObject(annotation)) fail(`annotations[${index}] 必须是对象。`);
    const allowed = new Set(['target', 'label', 'severity', 'detail']);
    for (const key of Object.keys(annotation)) {
      if (!allowed.has(key)) fail(`annotations[${index}] 包含未知字段：${key}`);
    }
    if (!plainObject(annotation.target)) fail(`annotations[${index}].target 必须是对象。`);
    const kind = annotation.target.kind;
    if (!['instance', 'net', 'usage'].includes(kind)) fail(`annotations[${index}].target.kind 不支持：${kind}`);
    const name = shortText(annotation.target.name, 120, `annotations[${index}].target.name`, {required: true});
    const label = shortText(annotation.label, 120, `annotations[${index}].label`, {required: true});
    const severity = annotation.severity === undefined ? 'info' : annotation.severity;
    if (!SEVERITIES.has(severity)) fail(`annotations[${index}].severity 不支持：${severity}`);
    const detail = shortText(annotation.detail, 500, `annotations[${index}].detail`);
    return {target: {kind, name}, label, severity, detail};
  });
}

/**
 * Normalize a plugin result for one action and enforce the action's declared outputs.
 * Returns {summary, proposal, report, annotations, warnings}; absent outputs are null/[].
 */
export function normalizeResult(raw, action) {
  if (!plainObject(raw)) fail('返回值必须是对象。');
  if (!action?.outputs?.length) fail('缺少 action 声明。');
  const allowed = new Set(['summary', 'proposal', 'report', 'annotations', 'warnings']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) fail(`包含未知字段：${key}`);
  }

  const summary = shortText(raw.summary, 200, 'summary') || action.title;
  const warnings = raw.warnings === undefined ? [] : raw.warnings;
  if (!Array.isArray(warnings) || warnings.length > 50) fail('warnings 需要 0–50 项。');
  const cleanWarnings = warnings.map((warning, index) => shortText(warning, 300, `warnings[${index}]`, {required: true}));

  const declared = new Set(action.outputs);
  if (declared.has('proposal')) {
    if (!plainObject(raw.proposal)) fail('这个 action 声明了 proposal，但没有返回 proposal。');
    const allowedProposal = new Set(['operations']);
    for (const key of Object.keys(raw.proposal)) {
      if (!allowedProposal.has(key)) fail(`proposal 包含未知字段：${key}`);
    }
    if (!declared.has('proposal') && raw.proposal !== undefined) fail('action 未声明 proposal。');
  } else if (raw.proposal !== undefined) {
    fail('action 未声明 proposal，不能返回 proposal。');
  }
  if (declared.has('report') && raw.report === undefined) fail('这个 action 声明了 report，但没有返回 report。');
  if (!declared.has('report') && raw.report !== undefined) fail('action 未声明 report，不能返回 report。');
  if (declared.has('annotations') && raw.annotations === undefined) fail('这个 action 声明了 annotations，但没有返回 annotations。');
  if (!declared.has('annotations') && raw.annotations !== undefined) fail('action 未声明 annotations，不能返回 annotations。');

  const proposal = raw.proposal === undefined ? null : {operations: normalizeOperations(raw.proposal.operations)};
  const report = raw.report === undefined ? null : normalizeReport(raw.report);
  const annotations = raw.annotations === undefined ? [] : normalizeAnnotations(raw.annotations);

  const result = {summary, proposal, report, annotations, warnings: cleanWarnings};
  let serialized;
  try {
    serialized = JSON.stringify(result);
  } catch {
    fail('结果不能序列化为 JSON。');
  }
  if (serialized.length > MAX_RESULT_BYTES) fail(`结果不能超过 ${Math.round(MAX_RESULT_BYTES / 1024)} KB。`);
  return result;
}
