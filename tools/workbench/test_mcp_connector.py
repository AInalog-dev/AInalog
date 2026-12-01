"""Unit and HTTP integration tests for CircuitGit's local Streamable HTTP MCP gateway,
`circuitgit_open_ui`, per-Agent config installer, and multi-backend ACP preset discovery.
"""

from __future__ import annotations

import http.client
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools' / 'workbench'))
sys.path.insert(0, str(ROOT / 'apps' / 'codex'))
sys.path.insert(0, str(ROOT / 'modules' / 'gateway_client'))

import mcp_connector  # noqa: E402
import server as wb_server  # noqa: E402
from icwb import acp_presets, claude_acp  # noqa: E402


class McpConnectorTests(unittest.TestCase):
    def test_ensure_mcp_token_persists_and_rejects_symlinks(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            tok1, p1 = mcp_connector.ensure_mcp_token(root)
            tok2, p2 = mcp_connector.ensure_mcp_token(root)
            self.assertEqual(tok1, tok2)
            self.assertEqual(p1, p2)
            self.assertTrue(tok1.startswith('cgmcp_'))
            p1.unlink()
            decoy = root / 'decoy.txt'
            decoy.write_text('x', encoding='utf-8')
            p1.symlink_to(decoy)
            with self.assertRaises(ValueError):
                mcp_connector.ensure_mcp_token(root)

    def test_install_and_uninstall_all_seven_agents_preserving_spiceowl(self):
        with tempfile.TemporaryDirectory() as td:
            home = Path(td)
            mcp_url = 'http://127.0.0.1:8766/mcp'
            tok = 'cgmcp_test_token_1234567890abcdef'

            # Pre-populate Cursor JSON, Codex TOML, and DeepSeek YAML with existing SpiceOwl entries!
            cur = home / '.cursor' / 'mcp.json'
            cur.parent.mkdir(parents=True, exist_ok=True)
            cur.write_text(json.dumps({'mcpServers': {'spiceowl': {'url': 'http://127.0.0.1:8765/mcp'}}}), encoding='utf-8')

            cdx = home / '.codex' / 'config.toml'
            cdx.parent.mkdir(parents=True, exist_ok=True)
            cdx.write_text('[mcp_servers.spiceowl]\nurl = "http://127.0.0.1:8765/mcp"\n', encoding='utf-8')

            dsh_cfg = home / '.dsh' / 'profiles' / 'desktop' / 'cordis.patch.yml'
            dsh_cfg.parent.mkdir(parents=True, exist_ok=True)
            dsh_cfg.write_text(
                '- id: ui-chat\n'
                '  name: "@deepseek-ai/dsh-client-ui-chat"\n'
                '  config:\n'
                '    transcriptView: standard\n'
                '- id: mcp-manager\n'
                '  name: "@deepseek-ai/dsh-mcp-manager"\n'
                '  config:\n'
                '    servers:\n'
                '      spiceowl:\n'
                '        transport: streamable-http\n'
                '        url: "http://127.0.0.1:8765/mcp"\n'
                '        enabled: true\n',
                encoding='utf-8',
            )

            for bid in ('gemini', 'codex', 'claude', 'dsh', 'cursor', 'opencode', 'kimi'):
                res = mcp_connector.install_mcp_config(bid, mcp_url=mcp_url, token=tok, home_dir=home)
                self.assertTrue(res['ok'], bid)
                self.assertTrue(res['installed'], bid)

            # Verify backups + coexistence with SpiceOwl entries
            self.assertTrue((cur.parent / 'mcp.json.circuitgit.bak').is_file())
            cur_data = json.loads(cur.read_text(encoding='utf-8'))
            self.assertIn('spiceowl', cur_data['mcpServers'])
            self.assertEqual(cur_data['mcpServers']['circuitgit']['url'], mcp_url)

            cdx_text = cdx.read_text(encoding='utf-8')
            self.assertIn('[mcp_servers.spiceowl]', cdx_text)
            self.assertIn('[mcp_servers.circuitgit]', cdx_text)

            dsh_text = dsh_cfg.read_text(encoding='utf-8')
            self.assertEqual(dsh_text.count('id: mcp-manager'), 1)
            self.assertIn('spiceowl:', dsh_text)
            self.assertIn('circuitgit:', dsh_text)
            self.assertIn(mcp_url, dsh_text)
            self.assertIn('transcriptView: standard', dsh_text)

            payload = mcp_connector.build_mcp_setup_payload(
                mcp_url=mcp_url,
                ui_url='http://127.0.0.1:8766',
                token=tok,
                home_dir=home,
            )
            for bid in ('gemini', 'codex', 'claude', 'dsh', 'cursor', 'opencode', 'kimi'):
                self.assertTrue(payload['clients'][bid]['configured'], bid)
                self.assertTrue(payload['clients'][bid]['can_install'], bid)
            self.assertTrue(payload['clients']['dsh']['supports_inline_browser_preview'])

            # Uninstall removes ONLY circuitgit and preserves spiceowl everywhere
            for bid in ('cursor', 'codex', 'dsh', 'opencode'):
                rm = mcp_connector.uninstall_mcp_config(bid, home_dir=home)
                self.assertTrue(rm['removed'], bid)
            cur_after = json.loads(cur.read_text(encoding='utf-8'))
            self.assertIn('spiceowl', cur_after['mcpServers'])
            self.assertNotIn('circuitgit', cur_after['mcpServers'])
            dsh_after = dsh_cfg.read_text(encoding='utf-8')
            self.assertIn('spiceowl:', dsh_after)
            self.assertNotIn('circuitgit:', dsh_after)

    def test_open_circuitgit_ui_and_macos_browser_bypass(self):
        opened = []
        res = mcp_connector.open_circuitgit_ui(
            'http://127.0.0.1:8766',
            project_id='cmos-inverter',
            open_browser=True,
            browser_opener=lambda u: (opened.append(u), True)[1],
        )
        self.assertTrue(res['ok'])
        self.assertEqual(res['url'], 'http://127.0.0.1:8766/?project=cmos-inverter')
        self.assertIn(res['url'], res['markdown_link'])
        self.assertEqual(opened, ['http://127.0.0.1:8766/?project=cmos-inverter'])

        with self.assertRaises(ValueError):
            mcp_connector._open_system_browser('file:///etc/passwd')

        fake_proc = mock.Mock()
        fake_proc.wait.return_value = 0
        with (
            mock.patch('mcp_connector.sys.platform', 'darwin'),
            mock.patch('mcp_connector.shutil.which', return_value='/usr/bin/open'),
            mock.patch('mcp_connector.subprocess.Popen', return_value=fake_proc) as popen_mock,
            mock.patch.dict('os.environ', {'BROWSER': '/hijacked/auth/script %s'}),
        ):
            self.assertTrue(mcp_connector._open_system_browser('http://127.0.0.1:8766/'))
            cmd = popen_mock.call_args.args[0]
            self.assertTrue(cmd[0].endswith('open'))
            self.assertEqual(cmd[-1], 'http://127.0.0.1:8766/')


class AcpPresetsAndClaudeWrapperTests(unittest.TestCase):
    def test_discover_agent_presets_zero_subprocesses_and_claude_fallback(self):
        with tempfile.TemporaryDirectory() as td:
            bin_dir = Path(td)
            for name in ('agy', 'claude', 'cursor-agent', 'opencode', 'kimi'):
                exe = bin_dir / (name + ('.cmd' if os.name == 'nt' else ''))
                exe.write_text('#!/bin/sh\nexit 0\n', encoding='utf-8')
                if os.name != 'nt':
                    exe.chmod(0o755)
            path_str = str(bin_dir)
            for kind, expected_flag in (
                ('gemini', 'acp'),
                ('cursor', 'acp'),
                ('opencode', 'acp'),
                ('kimi', 'acp'),
            ):
                meta, rt = acp_presets.discover_agent({}, kind=kind, search_path=path_str)
                self.assertIsNotNone(rt, kind)
                self.assertTrue(meta['agent']['executable_found'], kind)
                cmd = acp_presets.build_acp_command(rt, {})
                self.assertIn(expected_flag, cmd)

            # Claude falls back to built-in pure-Python claude_acp wrapper when claude-agent-acp is absent
            meta_c, rt_c = acp_presets.discover_agent({}, kind='claude', search_path=path_str)
            self.assertIsNotNone(rt_c)
            self.assertEqual(meta_c['agent']['display_command'], 'claude (内置 ACP)')
            cmd_c = acp_presets.build_acp_command(rt_c, {})
            self.assertTrue(any(part.endswith('claude_acp.py') for part in cmd_c))
            self.assertIn('--claude-bin', cmd_c)

    def test_claude_acp_mcp_config_supports_stdio_and_http(self):
        cfg = claude_acp._build_mcp_config_dict([
            {'name': 'stdio_srv', 'command': '/usr/bin/python3', 'args': ['s.py'], 'env': [{'name': 'K', 'value': 'V'}]},
            {'type': 'http', 'name': 'circuitgit', 'url': 'http://127.0.0.1:8766/mcp',
             'headers': [{'name': 'Authorization', 'value': 'Bearer tok'}]},
        ])
        self.assertEqual(cfg['mcpServers']['stdio_srv']['type'], 'stdio')
        self.assertEqual(cfg['mcpServers']['stdio_srv']['env'], {'K': 'V'})
        self.assertEqual(cfg['mcpServers']['circuitgit']['type'], 'http')
        self.assertEqual(cfg['mcpServers']['circuitgit']['headers'], {'Authorization': 'Bearer tok'})


class FakeWorkbenchApp:
    """Minimal Application stub to test CircuitGit Handler /mcp and /api/mcp/* routes."""

    def __init__(self, runtime_root: Path):
        self.runtime_root = runtime_root
        self.cfg = {'runtime_root': str(runtime_root), 'onboarding_only': True}
        self.web = runtime_root
        self.token = 'csrf_test_token_123456'
        self.ai = None
        self.library = None
        self.spiceowl_reads = mock.Mock(enabled=False)
        self.spiceowl_embed = mock.Mock(available=True)
        self.spiceowl_embed.status.return_value = {'available': True, 'running': True, 'port': 18765}
        self.spiceowl_embed.direct_read.side_effect = lambda op, a: {'op': op, 'args': a, 'hosts': []}
        self.spiceowl_embed.direct_control.side_effect = lambda op, a: {'op': op, 'args': a, 'ok': True}
        self.mcp_base_url = None
        self._mcp_token_cache = None

        class _WS:
            projects = {'demo-inv': {'id': 'demo-inv', 'name': 'CMOS Inverter', 'source_path': 'design/inv.rnl'}}

            def describe(self):
                return {'repo': 'demo', 'projects': [{'id': 'demo-inv', 'name': 'CMOS Inverter', 'source_path': 'design/inv.rnl'}]}

            def file(self, path):
                if path != 'design/inv.rnl':
                    raise FileNotFoundError(path)
                return {'path': path, 'content': 'rnl 0.3\nmodule inv\n', 'sha256': 'abc123', 'base_commit': 'deadbeef', 'editable': True}

        class _Runner:
            def list(self):
                return [{'run_id': 'run_001', 'state': 'complete'}]

        self.workspace = _WS()
        self.runner = _Runner()

    def public_job(self, r):
        return {'run_id': r['run_id'], 'state': r['state']}

    def get_mcp_token(self):
        if self._mcp_token_cache is None:
            tok, _ = mcp_connector.ensure_mcp_token(self.runtime_root)
            self._mcp_token_cache = tok
        return self._mcp_token_cache

    def mcp_status(self, ui_base_url):
        return mcp_connector.build_mcp_setup_payload(
            mcp_url=ui_base_url.rstrip('/') + '/mcp',
            ui_url=ui_base_url.rstrip('/'),
            token=self.get_mcp_token(),
        )


class McpHttpHandlerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.app = FakeWorkbenchApp(Path(self.tmp.name))
        self.server = wb_server.Server(('127.0.0.1', 0), wb_server.Handler)
        self.server.app = self.app
        self.port = self.server.server_port
        self.app.mcp_base_url = f'http://127.0.0.1:{self.port}'
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.thread.join()
        self.server.server_close()
        self.tmp.cleanup()

    def req(self, method, path, data=None, *, csrf=False, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        try:
            hdrs = {'Content-Type': 'application/json', 'Host': f'127.0.0.1:{self.port}'}
            if csrf:
                hdrs['Origin'] = f'http://127.0.0.1:{self.port}'
                hdrs['X-Workbench-Token'] = self.app.token
            if headers:
                hdrs.update(headers)
            body = json.dumps(data) if data is not None else None
            conn.request(method, path, body, hdrs)
            resp = conn.getresponse()
            raw = resp.read()
            return resp.status, (json.loads(raw) if raw else None)
        finally:
            conn.close()

    def test_mcp_http_endpoints_security_and_tools(self):
        code, st = self.req('GET', '/api/mcp/status')
        self.assertEqual(code, 200)
        self.assertTrue(st['ok'])
        self.assertEqual(st['data']['mcp_url'], f'http://127.0.0.1:{self.port}/mcp')
        self.assertIn('dsh', st['data']['clients'])
        self.assertIn('cursor', st['data']['clients'])

        tok = self.app.get_mcp_token()
        auth = {'Authorization': f'Bearer {tok}'}

        # Security checks
        self.assertEqual(self.req('POST', '/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'ping'})[0], 401)
        self.assertEqual(self.req('POST', '/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'ping'},
                                  headers={**auth, 'Origin': 'https://evil.invalid'})[0], 403)
        self.assertEqual(self.req('POST', '/api/mcp/install', {'backend': 'cursor'})[0], 403)
        self.assertEqual(self.req('GET', '/mcp', headers=auth)[0], 405)
        self.assertEqual(self.req('DELETE', '/mcp', headers=auth)[0], 204)

        # JSON-RPC 2.0 roundtrip
        c1, r1 = self.req('POST', '/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-03-26'}}, headers=auth)
        self.assertEqual(c1, 200)
        self.assertEqual(r1['result']['serverInfo']['name'], 'circuitgit')

        c_notif, _ = self.req('POST', '/mcp', {'jsonrpc': '2.0', 'method': 'notifications/initialized'}, headers=auth)
        self.assertEqual(c_notif, 202)

        c2, r2 = self.req('POST', '/mcp', {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list', 'params': {}}, headers=auth)
        self.assertEqual(c2, 200)
        names = {t['name'] for t in r2['result']['tools']}
        self.assertIn('circuitgit_open_ui', names)
        self.assertIn('ic_projects', names)

        c3, r3 = self.req('POST', '/mcp', {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call',
                                           'params': {'name': 'circuitgit_open_ui', 'arguments': {'open_browser': False}}}, headers=auth)
        self.assertEqual(c3, 200)
        self.assertFalse(r3['result']['isError'])
        ui_res = json.loads(r3['result']['content'][0]['text'])
        self.assertEqual(ui_res['url'], f'http://127.0.0.1:{self.port}/')
        self.assertIn('markdown_link', ui_res)

        c4, r4 = self.req('POST', '/mcp', {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call',
                                           'params': {'name': 'ic_projects', 'arguments': {}}}, headers=auth)
        self.assertEqual(c4, 200)
        self.assertFalse(r4['result']['isError'])
        self.assertIn('demo-inv', r4['result']['content'][0]['text'])

        # ic_read using real Workspace.describe() + Workspace.file()
        c_read, r_read = self.req('POST', '/mcp', {'jsonrpc': '2.0', 'id': 41, 'method': 'tools/call',
                                                   'params': {'name': 'ic_read', 'arguments': {'project_id': 'demo-inv'}}}, headers=auth)
        self.assertEqual(c_read, 200)
        self.assertFalse(r_read['result']['isError'])
        read_payload = json.loads(r_read['result']['content'][0]['text'])
        self.assertEqual(read_payload['file']['path'], 'design/inv.rnl')
        self.assertIn('module inv', read_payload['file']['content'])

        # ic_jobs using real Runner.list()
        c_jobs, r_jobs = self.req('POST', '/mcp', {'jsonrpc': '2.0', 'id': 42, 'method': 'tools/call',
                                                   'params': {'name': 'ic_jobs', 'arguments': {}}}, headers=auth)
        self.assertEqual(c_jobs, 200)
        self.assertFalse(r_jobs['result']['isError'])
        jobs_payload = json.loads(r_jobs['result']['content'][0]['text'])
        self.assertEqual(jobs_payload['jobs'][0]['run_id'], 'run_001')

        # Embedded SpiceOwl direct read & safe direct control via /mcp
        self.assertIn('ic_spiceowl_direct_read', names)
        self.assertIn('ic_spiceowl_direct_control', names)
        c_so_r, r_so_r = self.req('POST', '/mcp', {'jsonrpc': '2.0', 'id': 43, 'method': 'tools/call',
                                                   'params': {'name': 'ic_spiceowl_direct_read', 'arguments': {'operation': 'hosts'}}}, headers=auth)
        self.assertEqual(c_so_r, 200)
        self.assertFalse(r_so_r['result']['isError'])
        self.assertEqual(json.loads(r_so_r['result']['content'][0]['text'])['op'], 'hosts')

        c_so_c, r_so_c = self.req('POST', '/mcp', {'jsonrpc': '2.0', 'id': 44, 'method': 'tools/call',
                                                   'params': {'name': 'ic_spiceowl_direct_control', 'arguments': {'operation': 'instant_report', 'arguments': {'run_id': 'r1'}}}}, headers=auth)
        self.assertEqual(c_so_c, 200)
        self.assertFalse(r_so_c['result']['isError'])
        self.assertTrue(json.loads(r_so_c['result']['content'][0]['text'])['ok'])

        # Destructive SpiceOwl control ops stay blocked on headless /mcp
        c_so_blk, r_so_blk = self.req('POST', '/mcp', {'jsonrpc': '2.0', 'id': 45, 'method': 'tools/call',
                                                       'params': {'name': 'ic_spiceowl_direct_control', 'arguments': {'operation': 'run_cancel', 'arguments': {'run_id': 'r1'}}}}, headers=auth)
        self.assertEqual(c_so_blk, 200)
        self.assertTrue(r_so_blk['result']['isError'])
        self.assertIn('manual approval', r_so_blk['result']['content'][0]['text'])

        # /api/mcp/open-ui with CSRF
        c5, r5 = self.req('POST', '/api/mcp/open-ui', {'open_browser': False}, csrf=True)
        self.assertEqual(c5, 200)
        self.assertTrue(r5['ok'])
        self.assertEqual(r5['data']['url'], f'http://127.0.0.1:{self.port}/')


if __name__ == '__main__':
    unittest.main()
