#!/usr/bin/env python3
"""Fast local dev server for ChipDock static web workbench.

Serves web/ + built local library assets on loopback with Cache-Control: no-store
and automatically rebuilds changed apps/web/ or modules/ files on request so UI
edits verify in <1s without running full Pages or legacy dist builds.
"""
import argparse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import socketserver
import sys
import threading
import time
import webbrowser

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from build import build  # noqa: E402
from build_library import publish as publish_library  # noqa: E402
from build_library_history import publish as publish_library_history  # noqa: E402

WATCH_ROOTS = (ROOT / 'apps' / 'web', ROOT / 'modules')
WEB_DIR = ROOT / 'web'


class DevHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != 'nt'

    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


def _latest_source_mtime():
    latest = 0.0
    for base in WATCH_ROOTS:
        if not base.is_dir():
            continue
        for p in base.rglob('*'):
            if p.is_file() and 'vendor' not in p.parts:
                try:
                    m = p.stat().st_mtime
                except OSError:
                    continue
                if m > latest:
                    latest = m
    return latest


class RebuildCoordinator:
    def __init__(self, *, publish_lib=True):
        self._lock = threading.Lock()
        self._last_built_mtime = 0.0
        self._publish_lib = publish_lib

    def ensure_fresh(self, *, force=False):
        current = _latest_source_mtime()
        if not force and current <= self._last_built_mtime and (WEB_DIR / 'studio' / 'index.html').is_file():
            return False
        with self._lock:
            current = _latest_source_mtime()
            if not force and current <= self._last_built_mtime and (WEB_DIR / 'studio' / 'index.html').is_file():
                return False
            t0 = time.monotonic()
            build('web', WEB_DIR)
            if self._publish_lib:
                lib_root = WEB_DIR / 'library-files' / 'lib'
                if not (lib_root / 'catalog.json').is_file():
                    publish_library(ROOT, WEB_DIR)
                if not (lib_root / 'history.json').is_file():
                    publish_library_history(ROOT, WEB_DIR)
            self._last_built_mtime = max(current, _latest_source_mtime())
            elapsed = round((time.monotonic() - t0) * 1000)
            print(f'[ainalog-dev] rebuilt web/ in {elapsed}ms', flush=True)
            return True


def make_handler(coordinator):
    class DevHandler(SimpleHTTPRequestHandler):
        extensions_map = {
            **SimpleHTTPRequestHandler.extensions_map,
            '.js': 'application/javascript; charset=utf-8',
            '.mjs': 'application/javascript; charset=utf-8',
            '.css': 'text/css; charset=utf-8',
            '.json': 'application/json; charset=utf-8',
            '.svg': 'image/svg+xml',
            '.wasm': 'application/wasm',
        }

        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(WEB_DIR), **kwargs)

        def do_GET(self):
            if self.path in ('/', '/index.html') or self.path.startswith('/studio/index.html'):
                coordinator.ensure_fresh()
            super().do_GET()

        def end_headers(self):
            self.send_header('Cache-Control', 'no-store')
            super().end_headers()

        def log_message(self, fmt, *args):
            return

    return DevHandler


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=4173)
    parser.add_argument('--no-browser', action='store_true')
    parser.add_argument('--no-library', action='store_true')
    args = parser.parse_args(argv)

    coordinator = RebuildCoordinator(publish_lib=not args.no_library)
    coordinator.ensure_fresh(force=True)
    server = DevHTTPServer((args.host, args.port), make_handler(coordinator))
    url = f'http://{args.host}:{server.server_port}/studio/index.html?layout=dockview&demo=1&native=1&studio=1'
    print(f'[ainalog-dev] serving {WEB_DIR} -> {url}', flush=True)
    print('[ainalog-dev] edit apps/web/ or modules/ and refresh browser (Ctrl+C to stop).', flush=True)
    if not args.no_browser:
        threading.Timer(0.25, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
