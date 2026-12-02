#!/usr/bin/env python3
"""Start the local SpiceOwl Connector and open ChipDock in the default browser."""
import argparse
import shutil
import subprocess
import sys
import webbrowser
from urllib.request import urlopen

PUBLIC_URL = 'https://chipdock-dev.github.io/ChipDock/'
CONNECTOR_GUIDE_URL = 'https://spiceowl-dev.github.io/spiceowl/connector/'


def _connector_healthy(port=8765):
    try:
        with urlopen(f'http://127.0.0.1:{port}/health', timeout=1.5) as resp:
            return resp.status == 200
    except Exception:
        return False


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--no-browser', action='store_true')
    args = parser.parse_args(argv)

    if _connector_healthy(args.port):
        print(f'[ChipDock] SpiceOwl Connector is already running on 127.0.0.1:{args.port}.')
    else:
        exe = shutil.which('spiceowl')
        if exe:
            print(f'[ChipDock] Starting SpiceOwl Connector on 127.0.0.1:{args.port}...')
            rc = subprocess.run(
                [exe, 'connector', 'start', '--port', str(args.port)],
                stdin=subprocess.DEVNULL,
            ).returncode
            if rc != 0:
                print('[ChipDock] Failed to start SpiceOwl Connector. See output above.', file=sys.stderr)
                return rc
        else:
            print('[ChipDock] SpiceOwl Connector is not installed yet.')
            print('  Install guide:', CONNECTOR_GUIDE_URL)
            print('  macOS/Linux:  curl -fsSL https://raw.githubusercontent.com/spiceowl-dev/spiceowl/main/scripts/install-cli.sh | sh')
            print('  Windows PS:   irm https://raw.githubusercontent.com/spiceowl-dev/spiceowl/main/scripts/install-cli.ps1 | iex')
            if not args.no_browser:
                webbrowser.open(CONNECTOR_GUIDE_URL)
            return 1

    if not args.no_browser:
        webbrowser.open(PUBLIC_URL)
    print(f'[ChipDock] Ready -> {PUBLIC_URL}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
