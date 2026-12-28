#!/usr/bin/env python3
"""Start the local SpiceOwl Connector and open AInalog in the default browser."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import webbrowser
from urllib.request import urlopen

PUBLIC_URL = 'https://ainalog-dev.github.io/AInalog/'
CONNECTOR_GUIDE_URL = 'https://spiceowl-dev.github.io/spiceowl/workflow.html'
CONNECTOR_FALLBACK_PORTS = (8765, 18765, 28765, 38765, 48765)


def _probe_port(port):
    try:
        with urlopen(f'http://127.0.0.1:{int(port)}/health', timeout=1.2) as resp:
            if resp.status != 200:
                return False
            data = json.loads(resp.read().decode('utf-8'))
            return isinstance(data, dict) and data.get('ok') is True and data.get('product') == 'spiceowl'
    except Exception:
        return False


def _find_healthy_port(port=8765):
    ports = [int(port)]
    if int(port) == 8765:
        for cand in CONNECTOR_FALLBACK_PORTS:
            if cand not in ports:
                ports.append(cand)
    for cand in ports:
        if _probe_port(cand):
            return cand
    return None


def _connector_healthy(port=8765):
    return _find_healthy_port(port) is not None


def _resolve_spiceowl_cmd():
    is_win = os.name == 'nt'
    repo_root = Path(__file__).resolve().parents[2]
    candidates = []
    if is_win:
        local_app = os.environ.get('LOCALAPPDATA') or str(Path.home() / 'AppData' / 'Local')
        candidates.extend([
            repo_root / '.venv' / 'Scripts' / 'spiceowl.exe',
            Path(local_app) / 'SpiceOwl' / 'venv' / 'Scripts' / 'spiceowl.exe',
            Path(local_app) / 'SpiceOwl-CLI' / 'venv' / 'Scripts' / 'spiceowl.exe',
            Path(sys.executable).with_name('spiceowl.exe'),
        ])
    else:
        candidates.extend([
            repo_root / '.venv' / 'bin' / 'spiceowl',
            Path.home() / 'Library' / 'Application Support' / 'SpiceOwl' / 'venv' / 'bin' / 'spiceowl',
            Path.home() / '.local' / 'share' / 'spiceowl' / 'venv' / 'bin' / 'spiceowl',
            Path(sys.executable).with_name('spiceowl'),
        ])
    for cand in candidates:
        try:
            if cand.is_file() and (is_win or os.access(cand, os.X_OK)):
                return [str(cand)]
        except OSError:
            continue
    found = shutil.which('spiceowl')
    if found:
        if is_win and found.lower().endswith(('.cmd', '.bat')):
            comspec = os.environ.get('COMSPEC') or 'cmd.exe'
            return [comspec, '/d', '/c', 'call', found]
        return [found]
    return None


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        reconf = getattr(stream, 'reconfigure', None)
        if callable(reconf):
            try:
                reconf(encoding='utf-8', errors='replace')
            except (OSError, ValueError):
                pass
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--no-browser', action='store_true')
    args = parser.parse_args(argv)

    running_port = _find_healthy_port(args.port)
    if running_port is not None:
        print(f'[AInalog] SpiceOwl Connector is already running on 127.0.0.1:{running_port}.')
    else:
        cmd_prefix = _resolve_spiceowl_cmd()
        if cmd_prefix:
            print(f'[AInalog] Starting SpiceOwl Connector on 127.0.0.1:{args.port}...')
            rc = subprocess.run(
                [*cmd_prefix, 'connector', 'start', '--port', str(args.port)],
                stdin=subprocess.DEVNULL,
            ).returncode
            if rc != 0:
                print('[AInalog] Failed to start SpiceOwl Connector. See output above.', file=sys.stderr)
                return rc
        else:
            print('[AInalog] SpiceOwl Connector is not installed yet.')
            print('  Install guide:', CONNECTOR_GUIDE_URL)
            print('  macOS/Linux:  curl -fsSL https://ainalog-dev.github.io/AInalog/install.sh | bash')
            print('  Windows PS:   irm https://ainalog-dev.github.io/AInalog/install.ps1 | iex')
            if not args.no_browser:
                webbrowser.open(CONNECTOR_GUIDE_URL)
            return 1

    if not args.no_browser:
        webbrowser.open(PUBLIC_URL)
    print(f'[AInalog] Ready -> {PUBLIC_URL}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
