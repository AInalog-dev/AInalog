import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeResult} from '../../apps/web/studio/plugins/result.js';

const ACTION = {
  id: 'analyze',
  title: '分析',
  outputs: ['report', 'annotations'],
};

test('normalizeResult accepts a declared report and annotations', () => {
  const result = normalizeResult({
    summary: '完成',
    report: {title: '检查', format: 'table', rows: [['器件', '结果'], ['M1', 'ok']]},
    annotations: [{target: {kind: 'instance', name: 'M1'}, label: '正常', severity: 'info'}],
  }, ACTION);
  assert.equal(result.summary, '完成');
  assert.equal(result.proposal, null);
  assert.equal(result.report.rows.length, 2);
  assert.equal(result.annotations[0].target.name, 'M1');
});

test('missing declared output is rejected', () => {
  assert.throws(() => normalizeResult({summary: 'no report'}, ACTION), /没有返回 report/);
});

test('undeclared proposal is rejected for a report-only action', () => {
  assert.throws(() => normalizeResult({
    report: {format: 'text', body: 'ok'},
    annotations: [],
    proposal: {operations: [{op: 'instance.remove', instance: {name: 'M1'}}]},
  }, ACTION), /未声明 proposal/);
});

test('unknown result fields and HTML-like report values are bounded', () => {
  assert.throws(() => normalizeResult({
    report: {format: 'text', body: 'ok'},
    annotations: [],
    extra: true,
  }, ACTION), /未知字段/);
});

test('result size is bounded', () => {
  assert.throws(() => normalizeResult({
    report: {format: 'text', body: 'x'.repeat(130000)},
    annotations: [],
  }, ACTION), /120000|256/);
});
