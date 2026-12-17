import test from 'node:test';
import assert from 'node:assert/strict';
import { agentStateLabel, agentFailureMessage, completedAgentState } from '../../apps/web/remote/ai/protocol.js';

test('quota failure stays failed while the connection remains alive', () => {
  const state = completedAgentState({connected:true,state:'running'}, {status:'failed', error:{codexErrorInfo:'usageLimitExceeded',message:'Usage limit reached'}});
  assert.equal(state.connected,true);
  assert.equal(state.state,'failed');
  assert.equal(agentStateLabel(state),'额度已用尽');
  assert.match(agentFailureMessage(state.last_error),/额度已达上限/);
});
test('status snapshot restores the failure after refreshing the page', () => {
  const snapshot={state:'failed',connected:true,last_error:{code:'usageLimitExceeded',message:'Usage limit reached'}};
  assert.equal(agentStateLabel(snapshot),'额度已用尽');
  assert.match(agentFailureMessage(snapshot.last_error),/Usage limit reached/);
});
test('failed terminal event retains a preceding error when no error is repeated', () => {
  const state=completedAgentState({last_error:{message:'network failed'}},{status:'failed'});
  assert.equal(agentFailureMessage(state.last_error),'network failed');
  assert.equal(agentStateLabel(state),'执行失败');
});
test('successful retry clears the transient error', () => {
  const state=completedAgentState({connected:true,last_error:{message:'temporary'}},{status:'completed'});
  assert.equal(state.last_error,null);
  assert.equal(agentStateLabel(state),'已就绪');
});
test('pending approval and recovery keep their distinct labels', () => {
  assert.equal(agentStateLabel({state:'awaiting_approval',connected:true}),'待批准');
  assert.equal(agentStateLabel({state:'failed',recovery_required:true}),'待恢复');
});

import { normalizeEffortValue } from '../../apps/web/remote/ai/helpers.js';
test('model-advertised ultra effort survives selection normalization', () => {
  assert.equal(normalizeEffortValue('ultra'), 'ultra');
});
