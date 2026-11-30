"""Tests for ManagedSpiceOwl embedded runtime bridge and HTTP routes."""
import http.client
import json
from pathlib import Path
import tempfile
import threading
import types
import unittest

import server
from spiceowl_bridge import ManagedSpiceOwl, SpiceOwlBridgeError


class ManagedSpiceOwlTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def _require_spiceowl(self):
        try:
            import spiceowl.web.server  # noqa: F401
        except ImportError:
            self.skipTest('SpiceOwl package is not installed in this Python interpreter')

    def test_lazy_start_summary_sync_watch_and_embed_csp(self):
        self._require_spiceowl()
        embed = ManagedSpiceOwl(
            fallback_data_dir=self.root / 'fallback',
            preferred_data_dir=self.root / 'preferred',
            ssh_dir=self.root / 'ssh',
            frame_ancestors=['http://127.0.0.1:8766'],
            use_home_store=False,
        )
        self.addCleanup(embed.close)

        initial = embed.status(parent_origin='http://127.0.0.1:8766')
        self.assertTrue(initial['available'])
        self.assertFalse(initial['running'])

        summary = embed.summary(parent_origin='http://127.0.0.1:8766')
        self.assertEqual(summary['schema'], 'circuitgit.spiceowl-embed-summary.v1')
        self.assertTrue(summary['running'])
        self.assertEqual(summary['agent_mode'], 'embedded_in_circuitgit')
        self.assertIsInstance(summary['port'], int)
        self.assertIn('embed=1', summary['url'])
        self.assertIn('parent_origin=http%3A%2F%2F127.0.0.1%3A8766', summary['url'])

        # Verify the embedded SpiceOwl HTTP server allows CircuitGit as frame-ancestor
        conn = http.client.HTTPConnection('127.0.0.1', summary['port'], timeout=5)
        try:
            conn.request('GET', '/')
            res = conn.getresponse()
            res.read()
            csp = res.getheader('Content-Security-Policy') or ''
            self.assertEqual(res.status, 200)
            self.assertIn("frame-ancestors 'self'", csp)
            self.assertIn('https://circuitgit-dev.github.io', csp)
            self.assertIn('http://127.0.0.1:8766', csp)
        finally:
            conn.close()

        # Sync a CircuitGit circuit netlist into SpiceOwl's active entry box
        synced = embed.sync_circuit(
            {
                'project_name': 'rc-demo',
                'cell_name': 'rc_tb',
                'file_name': 'rc_tb.scs',
                'netlist_text': 'simulator lang=spectre\nV0 (in 0) vsource dc=1\nR0 (in out) resistor r=1k\nC0 (out 0) capacitor c=1p\ntran tran stop=10n\n',
            },
            parent_origin='http://127.0.0.1:8766',
        )
        self.assertTrue(synced['active'])
        self.assertEqual(synced['entry']['file_name'], 'rc_tb.scs')
        self.assertTrue(synced['url'].endswith('#direct'))

        # Toggle Night Watch via bridge
        toggled = embed.watch_toggle(True)
        self.assertTrue(toggled['enabled'])
        toggled_off = embed.watch_toggle(False)
        self.assertFalse(toggled_off['enabled'])

        # Read/control via direct_read & direct_control (no second agent started)
        ws = embed.direct_read('watch_script')
        self.assertIn('script', ws)
        dry = embed.direct_control('test_watch_script', {'scenario': 'queue_timeout'})
        self.assertIn('test_result', dry)

        # Unknown operation rejected cleanly
        with self.assertRaises(SpiceOwlBridgeError):
            embed.direct_read('unknown_op')

    def test_controller_lock_contention_falls_back_cleanly(self):
        self._require_spiceowl()
        from spiceowl.service import Controller

        home_dir = self.root / 'busy-home'
        home_dir.mkdir(parents=True)
        other = Controller(home_dir, agent_mode='standalone')
        self.addCleanup(other.close)

        embed = ManagedSpiceOwl(
            fallback_data_dir=self.root / 'isolated-fallback',
            preferred_data_dir=home_dir,
            ssh_dir=self.root / 'ssh',
            use_home_store=False,
        )
        self.addCleanup(embed.close)
        summary = embed.summary()
        self.assertTrue(summary['running'])
        self.assertFalse(summary['shared_store'])
        self.assertIn('隔离数据目录', summary['note'] or '')

    def test_server_http_routes_and_csp_frame_src(self):
        self._require_spiceowl()
        embed = ManagedSpiceOwl(
            fallback_data_dir=self.root / 'srv-fallback',
            preferred_data_dir=self.root / 'srv-preferred',
            ssh_dir=self.root / 'ssh',
            use_home_store=False,
        )
        self.addCleanup(embed.close)

        app = types.SimpleNamespace(
            ai=None,
            cfg={},
            site=None,
            web=self.root,
            onboarding=types.SimpleNamespace(enabled=False, connection_id=None),
            spiceowl_reads=types.SimpleNamespace(enabled=False),
            spiceowl_embed=embed,
            token='test-token-123',
        )
        http_srv = server.Server(('127.0.0.1', 0), server.Handler)
        http_srv.app = app
        thread = threading.Thread(target=http_srv.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(http_srv.server_close)
        self.addCleanup(http_srv.shutdown)

        port = http_srv.server_port
        origin = f'http://127.0.0.1:{port}'
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
        try:
            conn.request('GET', '/api/health', headers={'Host': f'127.0.0.1:{port}'})
            res = conn.getresponse()
            csp = res.getheader('Content-Security-Policy') or ''
            health = json.loads(res.read())
            self.assertEqual(res.status, 200)
            self.assertIn('http://127.0.0.1:*', csp)
            self.assertTrue(health['data']['capabilities']['spiceowl_embed'])

            conn.request('GET', '/api/spiceowl/embed/summary', headers={'Host': f'127.0.0.1:{port}'})
            res = conn.getresponse()
            body = json.loads(res.read())
            self.assertEqual(res.status, 200)
            self.assertTrue(body['ok'])
            self.assertTrue(body['data']['running'])

            payload = json.dumps({'enabled': True}).encode()
            conn.request(
                'POST',
                '/api/spiceowl/embed/watch-toggle',
                body=payload,
                headers={
                    'Host': f'127.0.0.1:{port}',
                    'Origin': origin,
                    'Content-Type': 'application/json',
                    'X-Workbench-Token': 'test-token-123',
                },
            )
            res = conn.getresponse()
            body = json.loads(res.read())
            self.assertEqual(res.status, 200)
            self.assertTrue(body['data']['enabled'])
        finally:
            conn.close()


if __name__ == '__main__':
    unittest.main()
