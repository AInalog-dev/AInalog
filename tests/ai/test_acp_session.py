"""ACP bridge tests: the transport is synthetic, no agent process is started.

The fake transport answers ``initialize`` / ``session/new`` and records every
request, so these tests describe what the workbench asks of an ACP agent
instead of depending on a live DeepSeek Harness installation.
"""
import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2] / 'apps/codex'
sys.path.insert(0, str(ROOT))
(ROOT / 'scratch').mkdir(exist_ok=True)
from icwb import ai_acp
from icwb.ai_acp import AcpSession
from icwb.service import Service

# No DeepSeek Harness installation is required: discovery is replaced by a fake runtime and the
# transport by FakeTransport, so the tests describe the protocol conversation only.
FAKE_RUNTIME = {'path': '/opt/fake/dsh', 'command': None, 'env': {}}
FAKE_DISCOVERY = {'dsh': {'executable_found': True, 'source': 'configured', 'reason': None,
                          'launcher': '/opt/fake/dsh'}}


def model_value(provider, model):
    return json.dumps([provider, model])


OPTIONS = [
    {'id': 'model', 'name': 'Model', 'currentValue': model_value('deepseek-official', 'deepseek-v4-flash'),
     'options': [{'name': 'DeepSeek', 'options': [
         {'value': model_value('deepseek-official', 'deepseek-v4-flash'), 'name': 'DeepSeek V4 Flash'},
         {'value': model_value('deepseek-official', 'deepseek-v4-pro'), 'name': 'DeepSeek V4 Pro'}]}]},
    {'id': 'reasoning_effort', 'name': 'Reasoning', 'currentValue': 'high',
     'options': [{'value': 'off', 'name': 'Off'}, {'value': 'high', 'name': 'High'}]},
]

PERMISSION = {'jsonrpc': '2.0', 'id': 11, 'method': 'session/request_permission',
              'params': {'sessionId': 'acp-session-1',
                         'toolCall': {'toolCallId': 'call-1', 'title': 'write', 'kind': 'edit'},
                         'options': [{'optionId': 'allow-once', 'kind': 'allow_once'},
                                     {'optionId': 'reject-once', 'kind': 'reject_once'}]}}


class FakeTransport:
    created = []

    def __init__(self, command, cwd, callback, permissions=None, env=None):
        self.command, self.cwd, self.callback = command, cwd, callback
        self.permissions, self.env = permissions, env
        self.sent, self.responses, self.closed, self.prompt = [], [], False, None
        self.session_id = 'acp-session-1'
        FakeTransport.created.append(self)

    def call(self, method, params, timeout=None):
        self.sent.append({'method': method, 'params': params})
        if method == 'initialize':
            return {'protocolVersion': 1, 'agentInfo': {'name': 'deepseek-harness-acp', 'version': '0.0.1'},
                    'agentCapabilities': {'mcpCapabilities': {'http': True},
                                          'sessionCapabilities': {'close': {}, 'list': {}, 'resume': {}}},
                    'authMethods': []}
        if method == 'session/new':
            return {'sessionId': self.session_id, 'configOptions': json.loads(json.dumps(OPTIONS))}
        if method == 'session/set_config_option':
            return {}
        raise AssertionError('Unexpected ACP call ' + method)

    def call_async(self, method, params, done):
        self.sent.append({'method': method, 'params': params})
        self.prompt = done

    def respond(self, rid, result):
        self.responses.append({'id': rid, 'result': result})

    def notify(self, method, params=None):
        self.sent.append({'method': method, 'params': params or {}})

    def close(self):
        self.closed = True


def context():
    return {'version': 1, 'revision': 1, 'mode': 'live', 'project': {'id': 'SYNTHETIC'},
            'file': {'path': 'projects/demo.scs', 'baseCommit': 'a' * 40, 'persistedSha256': 'b' * 64,
                     'currentTextSha256': 'b' * 64, 'dirty': False}}


def source_call(self, op, args):
    if op == 'read':
        return {'project': {'id': 'SYNTHETIC', 'repository': 'synthetic', 'branch': 'fixture'},
                'file': {'path': 'projects/demo.scs', 'base_commit': 'a' * 40, 'sha256': 'b' * 64,
                         'content': 'R0 r=2k', 'editable': True},
                'geometry': {}}
    raise AssertionError('Unexpected service call ' + op)


class Tests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=ROOT / 'scratch')
        self.service = Service({'gateway_url': 'http://127.0.0.1:1', 'state_dir': self.tmp.name})
        self.patch = patch.object(Service, 'call', source_call)
        self.patch.start()
        self.discovery = patch.object(ai_acp, 'discover_dsh', lambda config, **kw: (FAKE_DISCOVERY, dict(FAKE_RUNTIME)))
        self.discovery.start()
        FakeTransport.created = []
        self.live = []

    def tearDown(self):
        for session in self.live:
            session.close()
        self.discovery.stop()
        self.patch.stop()
        self.tmp.cleanup()

    def session(self):
        session = AcpSession(self.service, FakeTransport)
        self.live.append(session)
        return session

    def test_models_come_from_the_agent_config_options(self):
        session = self.session()
        catalog = session.models()
        self.assertEqual([row['model'] for row in catalog['models']], ['deepseek-v4-flash', 'deepseek-v4-pro'])
        self.assertEqual(catalog['provider'], 'deepseek-official')
        self.assertEqual(catalog['default_model'], 'deepseek-v4-flash')
        self.assertFalse(catalog['inference_verified'])
        self.assertTrue(catalog['models'][0]['isDefault'])
        self.assertEqual([row['reasoningEffort'] for row in catalog['models'][0]['supportedReasoningEfforts']],
                         ['off', 'high'])
        transport = FakeTransport.created[0]
        self.assertEqual([item['method'] for item in transport.sent], ['initialize', 'session/new'])
        self.assertEqual(transport.sent[1]['params']['mcpServers'], [])
        self.assertEqual(transport.sent[0]['params']['protocolVersion'], 1)

    def test_turn_sends_a_prompt_and_completes_asynchronously(self):
        session = self.session()
        receipt = session.turn('Hello', context(), 'turn-key-1')
        self.assertEqual(receipt['state'], 'running')
        self.assertEqual(session.state, 'running')
        transport = FakeTransport.created[0]
        prompt = next(item for item in transport.sent if item['method'] == 'session/prompt')
        self.assertEqual(prompt['params']['sessionId'], 'acp-session-1')
        self.assertIn('Hello', prompt['params']['prompt'][0]['text'])
        transport.callback({'method': 'session/update', 'params': {'sessionId': 'acp-session-1', 'update': {
            'sessionUpdate': 'agent_message_chunk', 'messageId': 'm1',
            'content': {'type': 'text', 'text': 'R0 is a 2k resistor.'}}}})
        transport.prompt({'result': {'stopReason': 'end_turn'}})
        self.assertEqual(session.state, 'complete')
        events = session.poll(0)['events']
        methods = [item['method'] for item in events]
        self.assertIn('item/agentMessage/delta', methods)
        self.assertIn('turn/completed', methods)
        completed = [item for item in events if item['method'] == 'turn/completed'][0]
        self.assertEqual(completed['params']['turn']['status'], 'completed')
        self.assertEqual(session.messages[-1]['text'], 'R0 is a 2k resistor.')

    def test_turn_refreshes_the_heartbeat_so_a_slow_client_is_not_cancelled(self):
        session = self.session()
        session.last_seen = time.monotonic() - 3600
        session.turn('Hello', context(), 'turn-key-heartbeat')
        self.assertLess(time.monotonic() - session.last_seen, 5)

    def test_a_stopped_turn_keeps_the_session_usable(self):
        session = self.session()
        session.turn('Hello', context(), 'turn-key-2')
        FakeTransport.created[0].prompt({'result': {'stopReason': 'cancelled'}})
        self.assertEqual(session.state, 'complete')
        self.assertIsNone(session.suspension_reason)
        completed = [item for item in session.poll(0)['events'] if item['method'] == 'turn/completed'][0]
        self.assertEqual(completed['params']['turn']['status'], 'cancelled')
        receipt = session.turn('And the time constant?', context(), 'turn-key-2b')
        self.assertEqual(receipt['state'], 'running')

    def test_a_turn_that_does_not_end_cleanly_suspends_the_session(self):
        session = self.session()
        session.turn('Hello', context(), 'turn-key-2c')
        FakeTransport.created[0].prompt({'result': {'stopReason': 'max_tokens'}})
        self.assertEqual(session.state, 'suspended')
        self.assertEqual(session.suspension_reason, 'turn_failed')

    def test_a_suspended_session_can_be_resumed_without_replaying_the_request(self):
        session = self.session()
        receipt = session.turn('Hello', context(), 'turn-key-2d')
        FakeTransport.created[0].prompt({'result': {'stopReason': 'max_tokens'}})
        recovery = session.history()['recovery']
        self.assertTrue(recovery['can_resume'])
        self.assertEqual(recovery['expected_turn_id'], receipt['turn_id'])
        resumed = session.resume(receipt['turn_id'])
        self.assertEqual(resumed['state'], 'complete')
        self.assertTrue(resumed['history_retained'])
        self.assertFalse(resumed['automatic_retry'])
        self.assertEqual(session.state, 'complete')
        self.assertEqual([item['method'] for item in session.poll(0)['events']][-1], 'session/resumed')

    def test_permission_request_is_parked_for_the_human(self):
        session = self.session()
        session.turn('Hello', context(), 'turn-key-3')
        reply = session._permission(json.loads(json.dumps(PERMISSION)))
        self.assertIsNone(reply)
        pending = session.poll(0)['pending']
        self.assertEqual(len(pending), 1)
        self.assertTrue(pending[0]['can_approve'])
        self.assertEqual(pending[0]['status'], 'pending')
        session.approve(pending[0]['approval_id'], 'approve')
        self.assertEqual(FakeTransport.created[0].responses,
                         [{'id': 11, 'result': {'outcome': {'outcome': 'selected', 'optionId': 'allow-once'}}}])
        self.assertEqual([row for row in session.poll(0)['pending'] if row['status'] == 'pending'], [])

    def test_read_only_mode_rejects_without_asking(self):
        session = self.session()
        session.turn('Hello', context(), 'turn-key-4', permission_mode='read_only')
        reply = session._permission(json.loads(json.dumps(PERMISSION)))
        self.assertEqual(reply, {'outcome': {'outcome': 'selected', 'optionId': 'reject-once'}})
        self.assertEqual(FakeTransport.created[0].responses, [])

    def test_full_access_requires_explicit_authorization(self):
        session = self.session()
        with self.assertRaises(Exception) as caught:
            session.turn('Hello', context(), 'turn-key-5', permission_mode='full_access')
        self.assertEqual(getattr(caught.exception, 'code', None), 'full_access_not_authorized')
        session.set_full_access(True, confirmed_full_access=True)
        self.assertTrue(session.permission_state()['full_access_authorized'])
        session.turn('Hello', context(), 'turn-key-6', permission_mode='full_access')
        reply = session._permission(json.loads(json.dumps(PERMISSION)))
        self.assertEqual(reply, {'outcome': {'outcome': 'selected', 'optionId': 'allow-once'}})
        self.assertEqual(FakeTransport.created[0].responses, [])

    def test_images_are_refused_by_this_bridge(self):
        session = self.session()
        with self.assertRaises(Exception) as caught:
            session.turn('Hello', context(), 'turn-key-7', images=[{'id': 'x'}])
        self.assertEqual(getattr(caught.exception, 'code', None), 'unsupported_image')
        with self.assertRaises(Exception) as caught:
            session.image('image-1')
        self.assertEqual(getattr(caught.exception, 'code', None), 'unsupported_image')
        self.assertEqual(FakeTransport.created, [])

    def test_unknown_model_is_refused_against_the_agent_catalog(self):
        session = self.session()
        with self.assertRaises(Exception) as caught:
            session.turn('Hello', context(), 'turn-key-8', model='not-a-model')
        self.assertEqual(getattr(caught.exception, 'code', None), 'invalid_model')

    def test_interrupt_suspends_and_blocks_replay(self):
        session = self.session()
        session.turn('Hello', context(), 'turn-key-9')
        session.interrupt('user_interrupt')
        self.assertEqual(session.state, 'suspended')
        self.assertEqual(session.suspension_reason, 'user_interrupt')
        with self.assertRaises(Exception) as caught:
            session.turn('Again', context(), 'turn-key-10')
        self.assertEqual(getattr(caught.exception, 'code', None), 'conflict')

    def test_missing_runtime_is_reported_not_spawned(self):
        missing = {'dsh': dict(FAKE_DISCOVERY['dsh'], executable_found=False, reason='executable_not_found',
                               launcher=None)}
        self.discovery.stop()
        self.discovery = patch.object(ai_acp, 'discover_dsh', lambda config, **kw: (missing, None))
        self.discovery.start()
        session = self.session()
        report = session.doctor()
        self.assertEqual(report['status'], 'failed')
        self.assertEqual(report['errors'][0]['code'], 'runtime_unavailable')
        self.assertEqual(FakeTransport.created, [])

    def test_library_context_reads_library_source_and_emits_call_id(self):
        fake_actual = {
            'project': {'id': 'library:demo/gain', 'repository': 'fixture/circuits', 'branch': 'main',
                        'library_id': 'demo', 'cell_id': 'gain'},
            'file': {'path': 'lib/demo/gain/schematic/gain.scs', 'base_commit': 'a' * 40,
                     'sha256': 'b' * 64, 'content': 'subckt gain IN OUT\nends gain\n', 'editable': True},
            'geometry': {'mode': 'library-owned-rnl', 'state': 'unknown', 'native_ready': False},
        }
        lib_ctx = {
            'version': 1, 'revision': 1, 'mode': 'live',
            'library': {'library_id': 'demo', 'cell_id': 'gain'},
            'project': {'id': 'library:demo/gain', 'sourceCommit': 'a' * 40},
            'file': {'path': 'lib/demo/gain/schematic/gain.scs', 'baseCommit': 'a' * 40,
                     'persistedSha256': 'b' * 64, 'currentTextSha256': 'b' * 64, 'dirty': False},
        }
        with patch.object(ai_acp, 'library_source', return_value=fake_actual) as mocked:
            session = self.session()
            receipt = session.turn('Inspect gain', lib_ctx, 'turn-key-lib-1')
            self.assertEqual(receipt['state'], 'running')
            mocked.assert_called_once_with(self.service, 'library:demo/gain', 'lib/demo/gain/schematic/gain.scs')
            transport = FakeTransport.created[0]
            transport.callback({'method': 'session/update', 'params': {'sessionId': 'acp-session-1', 'update': {
                'sessionUpdate': 'tool_call', 'toolCallId': 'tc-42', 'title': 'ic_library_read', 'status': 'running'}}})
            transport.callback({'method': 'session/update', 'params': {'sessionId': 'acp-session-1', 'update': {
                'sessionUpdate': 'tool_call_update', 'toolCallId': 'tc-42', 'title': 'ic_library_read',
                'status': 'completed', 'content': [{'content': {'type': 'text', 'text': 'ok'}}]}}})
            events = session.poll(0)['events']
            call_ev = next(e for e in events if e['method'] == 'tool/call')
            res_ev = next(e for e in events if e['method'] == 'tool/result')
            self.assertEqual(call_ev['params']['call_id'], 'tc-42')
            self.assertEqual(call_ev['params']['tool_call_id'], 'tc-42')
            self.assertEqual(res_ev['params']['call_id'], 'tc-42')

        # Mismatched library identity must fail closed with conflict.
        bad_ctx = {**lib_ctx, 'library': {'library_id': 'other', 'cell_id': 'gain'}}
        session2 = self.session()
        with self.assertRaises(Exception) as caught:
            session2.turn('Inspect gain', bad_ctx, 'turn-key-lib-bad')
        self.assertEqual(getattr(caught.exception, 'code', None), 'conflict')


if __name__ == '__main__':
    unittest.main()
