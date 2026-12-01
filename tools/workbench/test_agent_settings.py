"""The agent chooser writes one local client file and never guesses a backend."""
import importlib.util
import json
import os
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools' / 'workbench'))
import agent_settings  # noqa: E402


class FakeTransport:
    def __init__(self, command, cwd, callback, env=None, timeout=120):
        self.command, self.cwd, self.timeout = command, cwd, timeout

    def call(self, method, params):
        if method == 'initialize':
            return {'protocolVersion': 1, 'agentInfo': {'name': 'fake-agent', 'version': '1.2.3'},
                    'agentCapabilities': {'sessionCapabilities': {'close': {}, 'resume': {}}}}
        return {'configOptions': [{'id': 'model', 'name': 'Model', 'type': 'select',
                                   'currentValue': 'b',
                                   'options': [{'group': 'g1', 'name': 'G1',
                                                'options': [{'value': 'a', 'name': 'A'}]},
                                               {'group': 'g2', 'name': 'G2',
                                                'options': [{'value': 'b', 'name': 'B'}]}]}]}

    def close(self):
        self.closed = True


class FakeAcp:
    AcpTransport = FakeTransport


class FakeDsh:
    missing = False

    @classmethod
    def discover_dsh(cls, settings):
        if settings.get('acp_bin') and not cls.missing:
            return ({'dsh': {'executable_found': True, 'source': 'configured',
                             'transport': 'acp-stdio', 'launcher': settings['acp_bin']}},
                    {'command': [settings['acp_bin']], 'env': {}})
        if not settings.get('acp_bin') and not cls.missing and settings.get('acp_profile') == 'acp':
            return ({'dsh': {'executable_found': True, 'source': 'desktop_install',
                             'transport': 'acp-stdio', 'launcher': 'C:/fake/dsh.cmd'}},
                    {'command': ['C:/fake/dsh.cmd'], 'env': {}})
        return ({'dsh': {'executable_found': False, 'source': 'none',
                         'reason': 'executable_not_found', 'transport': 'acp-stdio'}}, None)

    @staticmethod
    def command_line(runtime, settings):
        return list(runtime['command']) + ['--profile', settings.get('acp_profile', 'acp')]

    @staticmethod
    def process_environment(runtime, base=None):
        return {}


class FakeMetadata:
    @staticmethod
    def discover_runtime(settings):
        if settings.get('codex_bin'):
            return ({'codex': {'executable_found': True, 'source': 'configured',
                               'transport': 'app-server', 'tool_protocol': 'mcp'}},
                    pathlib.Path(settings['codex_bin']))
        return ({'codex': {'executable_found': False, 'source': 'none',
                           'reason': 'executable_not_found', 'transport': 'app-server',
                           'tool_protocol': 'mcp'}}, None)


class AgentSettingsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.temp.name)
        self.config = self.root / 'config' / 'workbench.local.json'
        self.config.parent.mkdir()
        self.config.write_text('{}', encoding='utf-8')
        self.cfg = {'runtime_root': str(self.root / 'runtime'), 'gateway_url': 'http://127.0.0.1:8766'}
        self.previous = os.getcwd()
        os.chdir(self.root)

    def tearDown(self):
        os.chdir(self.previous)
        self.temp.cleanup()

    def test_catalog_exposes_all_seven_supported_agents_plus_custom_acp(self):
        catalog = {item['kind']: item for item in agent_settings.catalog()}
        for kind in ('gemini', 'codex', 'claude', 'dsh', 'cursor', 'opencode', 'kimi', 'acp'):
            self.assertIn(kind, catalog)
            self.assertTrue(catalog[kind]['supported'], kind)
        self.assertEqual(catalog['codex']['backend'], 'codex')
        for kind in ('gemini', 'claude', 'dsh', 'cursor', 'opencode', 'kimi', 'acp'):
            self.assertEqual(catalog[kind]['backend'], 'acp', kind)

    def test_normalize_rejects_cross_backend_fields_and_unknown_agents(self):
        with self.assertRaises(ValueError):
            agent_settings.normalize({'kind': 'unknown_agent_xyz'})
        with self.assertRaises(ValueError):
            agent_settings.normalize({'kind': 'codex', 'acp_bin': sys.executable})
        with self.assertRaises(ValueError):
            agent_settings.normalize({'kind': 'dsh', 'acp_bin': 'relative/dsh'})
        with self.assertRaises(ValueError):
            agent_settings.normalize({'kind': 'dsh', 'mcp_connection': {'python': sys.executable}})
        # Aliases map cleanly to canonical kinds
        self.assertEqual(agent_settings.normalize({'kind': 'antigravity'})['agent_kind'], 'gemini')
        self.assertEqual(agent_settings.normalize({'kind': 'deepseek'})['agent_kind'], 'dsh')
        self.assertEqual(agent_settings.normalize({'kind': 'cursor'})['agent_backend'], 'acp')
        self.assertEqual(agent_settings.normalize({'kind': 'claude'})['agent_backend'], 'acp')
        self.assertEqual(agent_settings.normalize({'kind': 'opencode'})['agent_backend'], 'acp')
        self.assertEqual(agent_settings.normalize({'kind': 'kimi'})['agent_backend'], 'acp')

    def test_normalize_defaults_for_a_custom_acp_agent(self):
        value = agent_settings.normalize({'kind': 'acp', 'acp_bin': sys.executable, 'acp_args': ['--x']})
        self.assertEqual(value['agent_backend'], 'acp')
        self.assertEqual(value['acp_profile'], 'acp')
        self.assertEqual(value['acp_args'], ['--x'])

    def test_read_reports_an_unconfigured_workspace(self):
        value = agent_settings.read(self.config, self.cfg)
        self.assertFalse(value['configured'])
        self.assertFalse(value['active'])
        self.assertEqual(value['client_config'], str(pathlib.Path('config') / 'ai.local.json'))

    def test_write_roundtrip_keeps_the_gateway_configuration(self):
        self.config.write_text(json.dumps({'runtime_root': self.cfg['runtime_root'], 'github_repo': 'a/b'}))
        path = agent_settings.write(self.config, self.cfg, {'kind': 'dsh'}, 'http://127.0.0.1:8766')
        client = json.loads(path.read_text(encoding='utf-8'))
        self.assertEqual(client['agent_kind'], 'dsh')
        self.assertEqual(client['agent_backend'], 'acp')
        self.assertEqual(client['gateway_url'], 'http://127.0.0.1:8766')
        self.assertTrue(client['state_dir'])
        gateway = json.loads(self.config.read_text(encoding='utf-8'))
        self.assertEqual(gateway['github_repo'], 'a/b')
        self.assertEqual(gateway['ai_client_config'], str(pathlib.Path('config') / 'ai.local.json'))
        reread = agent_settings.read(self.config, {**self.cfg, 'ai_client_config': gateway['ai_client_config']})
        self.assertTrue(reread['configured'])
        self.assertTrue(reread['active'])
        self.assertEqual(reread['agent']['kind'], 'dsh')

    def test_probe_reports_a_missing_codex_without_starting_it(self):
        with mock.patch.object(agent_settings, '_adapter', lambda: (None, FakeMetadata, None)):
            value = agent_settings.probe({'kind': 'codex'}, self.config, self.cfg)
        self.assertEqual(value['schema'], 'ic.ai.agent-probe.v1')
        self.assertEqual(value['status'], 'missing')
        self.assertEqual(value['reason'], 'executable_not_found')
        self.assertFalse(value['side_effects']['model_started'])
        self.assertFalse(value['automatic_retry'])

    def test_probe_handshakes_with_acp_and_flattens_options(self):
        with mock.patch.object(agent_settings, '_adapter', lambda: (FakeAcp, None, FakeDsh)):
            value = agent_settings.probe({'kind': 'dsh'}, self.config, self.cfg)
        self.assertEqual(value['status'], 'ready')
        self.assertEqual(value['agent']['name'], 'fake-agent')
        self.assertEqual(value['details']['config_options'][0]['choices'],
                         [{'group': 'g1', 'value': 'a', 'label': 'A'}, {'group': 'g2', 'value': 'b', 'label': 'B'}])
        self.assertFalse(value['details']['inference_verified'])

    def test_probe_without_a_runtime_stays_missing(self):
        with mock.patch.object(agent_settings, '_adapter', lambda: (FakeAcp, None, FakeDsh)):
            with mock.patch.object(FakeDsh, 'missing', True):
                value = agent_settings.probe({'kind': 'dsh'}, self.config, self.cfg)
        self.assertEqual(value['status'], 'missing')
        self.assertEqual(value['reason'], 'executable_not_found')

    def test_a_custom_acp_agent_needs_an_executable(self):
        with self.assertRaises(ValueError):
            agent_settings.normalize({'kind': 'acp'})

    def test_codex_rejects_acp_fields_instead_of_dropping_them(self):
        with self.assertRaises(ValueError):
            agent_settings.write(self.config, self.cfg,
                                 {'kind': 'codex', 'acp_profile': 'acp', 'acp_args': ['x']},
                                 'http://127.0.0.1:8766')


if __name__ == '__main__':
    unittest.main()
