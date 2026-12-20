#!/usr/bin/env python3
"""Unified fast test runner for ChipDock static web workbench and circuit libraries."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[2]


def _extract_failure_lines(out, err, *, max_lines=120):
    """Extract actionable failure diagnostics without truncating away failing test details."""
    lines = []

    # 1. Node --test spec reporter: include summary + full "failing tests:" block.
    spec_idx = None
    for i, line in enumerate(out):
        if line.strip().endswith('failing tests:'):
            spec_idx = i
    if spec_idx is not None:
        start = spec_idx
        for back in range(max(0, spec_idx - 12), spec_idx):
            stripped = out[back].strip()
            if stripped.startswith(('ℹ tests ', '# tests ', 'tests ')):
                start = back
                break
        lines = out[start:]
        if err:
            lines = lines + err[-30:]
    else:
        # 2. TAP output: collect every "not ok" block plus trailing summary.
        tap_blocks = []
        i = 0
        while i < len(out):
            stripped = out[i].lstrip()
            if stripped.startswith('not ok '):
                base_indent = len(out[i]) - len(stripped)
                tap_blocks.append(out[i])
                i += 1
                while i < len(out):
                    nxt = out[i]
                    nxt_stripped = nxt.lstrip()
                    nxt_indent = len(nxt) - len(nxt_stripped)
                    if nxt_stripped == '' or nxt_indent > base_indent:
                        tap_blocks.append(nxt)
                        i += 1
                    else:
                        break
            else:
                i += 1
        if tap_blocks:
            summary = []
            for line in reversed(out):
                s = line.strip()
                if s.startswith(('# ', '1..')):
                    summary.append(line)
                elif summary:
                    break
            summary.reverse()
            lines = tap_blocks + summary
            if err:
                lines = lines + err[-30:]
        else:
            # 3. Python unittest failures/tracebacks on stderr.
            py_start = None
            for i, line in enumerate(err):
                if line.startswith(('=' * 20, 'FAIL:', 'ERROR:', 'Traceback (most recent call last):')):
                    py_start = i
                    break
            if py_start is not None:
                lines = err[py_start:]
                if out:
                    lines = out[-20:] + lines
            else:
                lines = out[-60:] + err[-60:]

    if len(lines) > max_lines:
        omitted = len(lines) - max_lines
        head = max(1, max_lines - 16)
        tail = max_lines - head - 1
        lines = lines[:head] + [f'... ({omitted} lines omitted) ...'] + (lines[-tail:] if tail > 0 else [])
    return lines


def _run_step(name, cmd):
    t0 = time.monotonic()
    proc = subprocess.run(
        [str(part) for part in cmd],
        cwd=str(ROOT),
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding='utf-8',
        errors='replace',
    )
    elapsed = round(time.monotonic() - t0, 2)
    out = proc.stdout.strip().splitlines()
    err = proc.stderr.strip().splitlines()
    result = {
        'name': name,
        'ok': proc.returncode == 0,
        'returncode': proc.returncode,
        'seconds': elapsed,
        'command': ' '.join(str(p) for p in cmd),
        'stdout_tail': out[-12:],
        'stderr_tail': err[-15:],
    }
    if proc.returncode != 0:
        result['failure_output'] = _extract_failure_lines(out, err)
    return result


def _collect_node_tests():
    patterns = (
        'tests/demo/*.test.mjs',
        'tests/remote/*.test.mjs',
        'tests/context/*.test.mjs',
        'tests/waveforms/*.test.mjs',
        'tests/studio/*.test.mjs',
        'tests/library/*.test.mjs',
        'tests/workflow/*.test.mjs',
        'tests/viewer-vendor.test.mjs',
    )
    files = []
    for pat in patterns:
        for p in sorted(ROOT.glob(pat)):
            rel = p.relative_to(ROOT).as_posix()
            if rel not in files and p.is_file():
                files.append(rel)
    return files


def _py_unit(rel_path):
    return [sys.executable, '-X', 'utf8', '-B', '-m', 'unittest', '-v', rel_path]


def build_plan(*, suites=None, quick=False, require_node=False):
    selected = set(suites) if suites else {'architecture', 'library', 'frontend'}
    steps = []

    if 'architecture' in selected:
        steps.append(('architecture:structure', [sys.executable, '-X', 'utf8', '-B', 'tools/dev/check_structure.py']))
        for rel in (
            'tests/architecture/test_structure.py',
            'tests/architecture/test_cross_platform.py',
            'tests/architecture/test_links.py',
            'tests/architecture/test_route_ci.py',
            'tests/architecture/test_run_tests.py',
            'tests/workflow/test_evidence.py',
        ):
            if (ROOT / rel).is_file():
                steps.append((f'architecture:{Path(rel).stem}', _py_unit(rel)))

    if 'library' in selected:
        lib_tests = (
            'tests/library/test_inverter_example.py',
            'tests/library/test_history_build.py',
            'tests/library/test_deduplicate.py',
        ) if quick else (
            'tests/library/test_build_library.py',
            'tests/library/test_ci.py',
            'tests/library/test_deduplicate.py',
            'tests/library/test_history_build.py',
            'tests/library/test_inverter_example.py',
        )
        for rel in lib_tests:
            if (ROOT / rel).is_file():
                steps.append((f'library:{Path(rel).stem}', _py_unit(rel)))

    if 'frontend' in selected:
        node = shutil.which('node')
        if node:
            node_files = _collect_node_tests()
            if node_files:
                steps.append(('frontend:node-unit', [node, '--test', '--test-reporter=spec', *node_files]))
        elif require_node:
            raise RuntimeError('Node.js is required for --suite frontend with --require-node.')

    return steps


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--suite', default='', help='Comma-separated suites: architecture,library,frontend')
    parser.add_argument('--quick', action='store_true')
    parser.add_argument('--require-node', action='store_true')
    parser.add_argument('--jobs', type=int, default=4)
    parser.add_argument('--json-report', type=Path)
    args = parser.parse_args(argv)

    suites = [s.strip() for s in args.suite.split(',') if s.strip()] or None
    steps = build_plan(suites=suites, quick=args.quick, require_node=args.require_node)
    started = time.monotonic()
    results = []
    with ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
        futs = {pool.submit(_run_step, name, cmd): name for name, cmd in steps}
        for fut in as_completed(futs):
            res = fut.result()
            results.append(res)
            tag = 'PASS' if res['ok'] else 'FAIL'
            print(f"[{tag}] {res['name']} ({res['seconds']}s)", flush=True)
            if not res['ok']:
                for line in res.get('failure_output') or (res['stdout_tail'] + res['stderr_tail']):
                    print('  ', line, flush=True)

    results.sort(key=lambda r: r['name'])
    passed = sum(1 for r in results if r['ok'])
    failed = len(results) - passed
    summary = {
        'ok': failed == 0,
        'passed': passed,
        'failed': failed,
        'seconds': round(time.monotonic() - started, 2),
        'steps': results,
    }
    if args.json_report:
        args.json_report.parent.mkdir(parents=True, exist_ok=True)
        args.json_report.write_text(json.dumps(summary, indent=2) + '\n', encoding='utf-8')
    print(f"Summary: {passed}/{len(results)} passed in {summary['seconds']}s")
    return 0 if failed == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
