"""DeepSeek Harness discovery: configuration, environment, desktop install, PATH.

These tests never start a process and never read the machine's real PATH.
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / 'apps/codex'
sys.path.insert(0, str(ROOT))
from icwb import dsh


class Tests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp.cleanup()

    def touch(self, *parts):
        path = Path(self.tmp.name).joinpath(*parts)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('#!/bin/sh\nexit 0\n')
        path.chmod(0o755)
        return str(path)

    def test_missing_runtime_reports_reason_without_side_effects(self):
        meta, runtime = dsh.discover_dsh({}, environment={'PATH': ''}, search_path='', install_roots=[])
        self.assertIsNone(runtime)
        self.assertFalse(meta['dsh']['executable_found'])
        self.assertEqual(meta['dsh']['reason'], 'executable_not_found')
        self.assertEqual(meta['side_effects'], {'process_started': False, 'model_started': False})
        self.assertFalse(meta['automatic_retry'])

    def test_configured_path_must_be_absolute_and_exist(self):
        meta, runtime = dsh.discover_dsh({'acp_bin': 'dsh'}, environment={'PATH': ''})
        self.assertIsNone(runtime)
        self.assertEqual(meta['dsh']['source'], 'configured')
        self.assertEqual(meta['dsh']['reason'], 'configured_path_must_be_absolute')
        meta, runtime = dsh.discover_dsh({'acp_bin': str(Path(self.tmp.name) / 'absent')}, environment={'PATH': ''})
        self.assertIsNone(runtime)
        self.assertEqual(meta['dsh']['reason'], 'configured_executable_unavailable')

    def test_configured_executable_wins_over_environment(self):
        configured = self.touch('tools', 'dsh-acp.sh')
        other = self.touch('tools', 'dsh-other.sh')
        meta, runtime = dsh.discover_dsh({'acp_bin': configured},
                                         environment={'CIRCUITGIT_ACP_BIN': other, 'PATH': ''})
        self.assertEqual(meta['dsh']['source'], 'configured')
        self.assertEqual(runtime['path'], str(Path(configured).resolve()))

    def test_environment_variable_is_a_supported_choice(self):
        selected = self.touch('bin', 'dsh.sh')
        meta, runtime = dsh.discover_dsh({}, environment={'DSH_ACP_BIN': selected, 'PATH': ''})
        self.assertEqual(meta['dsh']['source'], 'environment')
        self.assertEqual(runtime['path'], str(Path(selected).resolve()))

    def test_desktop_installation_launcher(self):
        launcher = self.touch('harness', *dsh.LAUNCHER_RELATIVE.parts)
        meta, runtime = dsh.discover_dsh({}, environment={'PATH': ''}, install_roots=[Path(self.tmp.name) / 'harness'])
        self.assertEqual(meta['dsh']['source'], 'desktop_install')
        self.assertEqual(runtime['launcher'], str(Path(launcher).resolve()))
        self.assertIn('--profile', dsh.command_line(runtime, {}))

    def test_macos_app_bundle_discovery(self):
        if os.name == 'nt':
            self.skipTest('macOS .app bundle layout is POSIX-only')
        exe = self.touch('DeepSeek Harness.app', 'Contents', 'MacOS', 'DeepSeek Harness')
        cli = self.touch('DeepSeek Harness.app', 'Contents', 'Resources', 'app.asar',
                         'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
        meta, runtime = dsh.discover_dsh({}, environment={'PATH': ''},
                                         install_roots=[Path(self.tmp.name) / 'DeepSeek Harness.app'])
        self.assertEqual(meta['dsh']['source'], 'desktop_install')
        self.assertEqual(runtime['path'], str(Path(exe).resolve()))
        self.assertEqual(runtime['launcher'], str(Path(cli).resolve()))
        self.assertEqual(runtime['env'], {'ELECTRON_RUN_AS_NODE': '1'})
        self.assertEqual(dsh.command_line(runtime, {}),
                         [str(Path(exe).resolve()), '--expose-internals', str(Path(cli).resolve()), '--profile', 'acp'])

    def test_cmd_launcher_is_wrapped_only_on_windows(self):
        launcher = r'C:\tools\dsh.cmd'
        command = dsh.command_line({'path': launcher}, {'acp_profile': 'acp', 'acp_args': ['--x']})
        prefix = ['cmd', '/c'] if os.name == 'nt' else []
        self.assertEqual(command, prefix + [launcher, '--profile', 'acp', '--x'])

    def test_mcp_declaration_requires_explicit_absolute_paths(self):
        self.assertEqual(dsh.mcp_servers({}), [])
        self.assertEqual(dsh.mcp_servers({'mcp_connection': {'python': 'python', 'server': 'x', 'config': 'y'}}), [])
        self.assertEqual(dsh.mcp_servers({'mcp_connection': {'extra': 'field'}}), [])
        python = self.touch('env', 'python.exe')
        server = self.touch('app', 'server.py')
        config = self.touch('state', 'client.json')
        servers = dsh.mcp_servers({'mcp_connection': {'python': python, 'server': server, 'config': config}})
        self.assertEqual(len(servers), 1)
        self.assertEqual(servers[0]['name'], 'ic-workbench')
        self.assertEqual(servers[0]['command'], python)
        self.assertEqual(servers[0]['args'], ['-B', server, '--config', config])
        self.assertEqual(servers[0]['env'], [])

    def test_process_environment_keeps_utf8_mode(self):
        environment = dsh.process_environment({'env': {'ELECTRON_RUN_AS_NODE': '1'}}, base={'PATH': 'x'})
        self.assertEqual(environment['ELECTRON_RUN_AS_NODE'], '1')
        self.assertEqual(environment['PYTHONUTF8'], '1')
        self.assertEqual(environment['PATH'], 'x')


if __name__ == '__main__':
    unittest.main()
