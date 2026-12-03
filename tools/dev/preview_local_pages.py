#!/usr/bin/env python3
"""Build and serve the static GitHub Pages bundle locally on loopback."""
import argparse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import socketserver
import subprocess
import sys
import threading
import webbrowser

ROOT = Path(__file__).resolve().parents[2]
SITE_DIR = ROOT / 'site'


class PreviewServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != 'nt'

    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


def make_handler(site_dir):
    class Handler(SimpleHTTPRequestHandler):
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
            super().__init__(*args, directory=str(site_dir), **kwargs)

        def end_headers(self):
            self.send_header('Cache-Control', 'no-store')
            super().end_headers()

        def log_message(self, fmt, *args):
            return

    return Handler


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=4173)
    parser.add_argument('--no-build', action='store_true')
    parser.add_argument('--no-browser', action='store_true')
    args = parser.parse_args(argv)

    if not args.no_build:
        subprocess.run(
            [sys.executable, '-X', 'utf8', '-B', str(ROOT / 'tools/dev/build_pages.py')],
            cwd=str(ROOT),
            stdin=subprocess.DEVNULL,
            check=True,
        )
    server = PreviewServer((args.host, args.port), make_handler(SITE_DIR))
    url = f'http://{args.host}:{server.server_port}/'
    print(f'[AInalog] Local preview -> {url} (Ctrl+C to stop)', flush=True)
    if not args.no_browser:
        threading.Timer(0.25, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
