#!/usr/bin/env python3
"""Build offline ChipDock static web assets from explicit application and module roots."""
import argparse
import hashlib
import json
from pathlib import Path
import posixpath
import re
import shutil
import tempfile

ROOT = Path(__file__).resolve().parents[2]
MARKER = '.ic-build.json'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def files(folder):
    for path in sorted(folder.rglob('*')):
        if any(part.startswith('.') or part in ('__pycache__', 'node_modules', 'scratch') for part in path.relative_to(folder).parts):
            continue
        if path.is_symlink():
            raise ValueError('Source symlink is not supported: ' + str(path))
        if path.is_file() and path.suffix not in ('.pyc', '.log') and not path.name.endswith('.local.json'):
            yield path


def assets():
    spec = json.loads((ROOT / 'workspace.json').read_text(encoding='utf-8'))
    result = {}
    for group in [spec['application'], *spec['shared']]:
        folder = ROOT / group['source']
        for path in files(folder):
            dest = posixpath.join(group['mount'], path.relative_to(folder).as_posix())
            if dest in result.values():
                raise ValueError('Duplicate public asset: ' + dest)
            result[path.resolve()] = dest
    return result


RELATIVE = re.compile(r"(['\"])(\.{1,2}/[^'\"\n]+)\1")


def web_payload():
    mapping = assets()
    payload = {}
    rows = []
    for source, dest in mapping.items():
        raw = source.read_bytes()
        data = raw
        if source.suffix in ('.js', '.mjs', '.css', '.html'):
            def replace(match):
                value = match[2]
                base = re.split(r'[?#]', value, maxsplit=1)[0]
                target = (source.parent / base).resolve()
                if target not in mapping:
                    return match[0]
                relative = posixpath.relpath(mapping[target], posixpath.dirname(dest) or '.')
                if not relative.startswith('.'):
                    relative = './' + relative
                return match[1] + relative + value[len(base):] + match[1]
            data = RELATIVE.sub(replace, raw.decode('utf-8')).encode('utf-8')
        payload[dest] = data
        rows.append({'source': source.relative_to(ROOT).as_posix(), 'path': dest, 'source_sha256': sha(raw), 'sha256': sha(data)})
    payload['asset-manifest.json'] = (json.dumps({'schema': 'ic.web.assets.v1', 'files': rows}, indent=2) + '\n').encode('utf-8')
    return payload


def _rename_with_retry(src, dst, *, attempts=8, delay=0.05):
    import os
    import time
    for idx in range(attempts if os.name == 'nt' else 1):
        try:
            src.rename(dst)
            return
        except PermissionError:
            if os.name != 'nt' or idx >= attempts - 1:
                raise
            time.sleep(delay * (idx + 1))


def _rmtree_with_retry(path, *, attempts=6, delay=0.05):
    import os
    import time
    for idx in range(attempts if os.name == 'nt' else 1):
        try:
            shutil.rmtree(path)
            return
        except PermissionError:
            if os.name != 'nt' or idx >= attempts - 1:
                raise
            time.sleep(delay * (idx + 1))


def build(kind='web', output=None):
    if kind not in ('web', 'all'):
        raise ValueError(f'Unsupported build target: {kind}')
    output = Path(output).resolve() if output else ROOT / 'web'
    if output == ROOT or output in ROOT.parents or output.is_symlink():
        raise ValueError('Unsafe build output')
    if output.exists() and not (output / MARKER).is_file():
        raise ValueError('Refusing to replace an unmanaged output directory: ' + str(output))
    payload = web_payload()
    output.parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix='.' + output.name + '-build-', dir=output.parent))
    backup = None
    try:
        for name, data in payload.items():
            path = stage / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        (stage / MARKER).write_bytes((json.dumps({'schema': 'ic.build.v1', 'kind': 'web', 'files': len(payload)}) + '\n').encode('utf-8'))
        if output.exists():
            backup = Path(tempfile.mkdtemp(prefix='.' + output.name + '-old-', dir=output.parent))
            backup.rmdir()
            _rename_with_retry(output, backup)
        try:
            _rename_with_retry(stage, output)
        except Exception:
            if backup and backup.exists():
                _rename_with_retry(backup, output)
                backup = None
            raise
    finally:
        if stage.exists():
            _rmtree_with_retry(stage)
        if backup and backup.exists():
            _rmtree_with_retry(backup)
    return {'kind': 'web', 'output': str(output), 'files': len(payload)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('kind', nargs='?', default='web', choices=['web', 'all'])
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    print(json.dumps(build(args.kind, args.output)))


if __name__ == '__main__':
    main()
