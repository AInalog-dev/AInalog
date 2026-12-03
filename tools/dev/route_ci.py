#!/usr/bin/env python3
"""Path-based CI router for ChipDock GitHub Actions workflows."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess

SUITE_ORDER = ('architecture', 'library')

DOCS_RE = re.compile(
    r'^(?:docs/|LICENSE$|THIRD_PARTY_NOTICES\.md$|[^/]+\.md$|'
    r'(?:apps|modules|tools|tests|contracts|config)/.*README[^/]*\.md$)'
)

FRONTEND_RE = re.compile(
    r'^(?:apps/web/|modules/(?:schematic|waveforms|workspace|simulation)/|'
    r'tools/viewer/|tools/dev/(?:build_pages|dev_server|preview_local_pages)\.py$|'
    r'package\.json$|workspace\.json$|'
    r'tests/(?:demo|context|remote|studio|waveforms|workflow|library)/[^/]+\.mjs$|'
    r'tests/(?:viewer[^/]*|browser\.test|live\.test)\.mjs$)'
)

ARCH_RE = re.compile(
    r'^(?:tools/dev/(?:build|check_structure|check_links|launch_connector|platform_compat|upstream_sources|route_ci|run_tests)\.py$|'
    r'tools/dev/run_py\.mjs$|'
    r'apps/web/install\.(?:ps1|sh)$|'
    r'Start AInalog\.(?:bat|command)$|Preview Local\.bat$|'
    r'tests/architecture/[^/]+\.py$|tests/workflow/test_evidence\.py$|'
    r'contracts/modules\.v1\.json$)'
)

LIBRARY_RE = re.compile(
    r'^(?:lib/|projects/|config/library-testbenches\.json$|'
    r'tools/(?:library|native_geometry|ci)/|'
    r'tools/(?:prepare_external_cells|check_project|compare_netlists)\.py$|'
    r'tools/dev/build_library[^/]*\.py$|'
    r'tests/library/[^/]+\.py$)'
)


def route(paths, *, event='push', mode='full', suites_override=''):
    if event == 'workflow_dispatch':
        chosen = [s.strip() for s in suites_override.split(',') if s.strip() in SUITE_ORDER] or list(SUITE_ORDER)
        return {
            'run_web_check': not suites_override,
            'linux_suites': chosen,
            'has_linux_suites': bool(chosen),
            'linux_suite_matrix': [{'suite': s} for s in chosen],
            'run_cross_platform': True,
            'cross_platform_suites': ','.join(chosen),
            'cross_platform_quick': mode == 'quick',
            'reason': f'workflow_dispatch ({mode})',
        }

    if not paths:
        return {
            'run_web_check': True,
            'linux_suites': list(SUITE_ORDER),
            'has_linux_suites': True,
            'linux_suite_matrix': [{'suite': s} for s in SUITE_ORDER],
            'run_cross_platform': True,
            'cross_platform_suites': ','.join(SUITE_ORDER),
            'cross_platform_quick': True,
            'reason': 'fallback: empty changed path list',
        }

    run_web = False
    suites = set()
    cross_os = False
    cross_quick = True

    for raw in paths:
        p = str(raw).replace('\\', '/').lstrip('./')
        if not p or DOCS_RE.match(p):
            continue
        matched = False
        if FRONTEND_RE.match(p):
            run_web = True
            matched = True
        if ARCH_RE.match(p):
            run_web = True
            suites.add('architecture')
            cross_os = True
            cross_quick = False
            matched = True
        if LIBRARY_RE.match(p):
            run_web = True
            suites.add('library')
            if not p.startswith(('lib/', 'projects/')):
                cross_os = True
            matched = True
        if not matched:
            run_web = True
            suites.update(SUITE_ORDER)
            cross_os = True

    ordered = [s for s in SUITE_ORDER if s in suites]
    return {
        'run_web_check': run_web,
        'linux_suites': ordered,
        'has_linux_suites': bool(ordered),
        'linux_suite_matrix': [{'suite': s} for s in ordered],
        'run_cross_platform': cross_os and bool(ordered),
        'cross_platform_suites': ','.join(ordered),
        'cross_platform_quick': cross_quick,
        'reason': f'classified {len(paths)} changed path(s)',
    }


def _changed_paths_from_git(before, head, base_ref):
    if base_ref:
        cmd = ['git', 'diff', '--name-only', f'origin/{base_ref}...{head or "HEAD"}']
    elif before and before != '0' * 40:
        cmd = ['git', 'diff', '--name-only', before, head or 'HEAD']
    else:
        return []
    proc = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding='utf-8', errors='replace')
    if proc.returncode != 0:
        return []
    return [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('paths', nargs='*')
    args = parser.parse_args(argv)

    event = os.environ.get('EVENT_NAME', 'push')
    mode = os.environ.get('DISPATCH_MODE', 'full')
    suites_override = os.environ.get('DISPATCH_SUITES', '')
    paths = args.paths or _changed_paths_from_git(
        os.environ.get('BEFORE_SHA', ''),
        os.environ.get('HEAD_SHA', ''),
        os.environ.get('PR_BASE', ''),
    )
    plan = route(paths, event=event, mode=mode, suites_override=suites_override)

    gh_out = os.environ.get('GITHUB_OUTPUT')
    if gh_out:
        with Path(gh_out).open('a', encoding='utf-8') as fh:
            for key, val in (
                ('run_web_check', str(plan['run_web_check']).lower()),
                ('has_linux_suites', str(plan['has_linux_suites']).lower()),
                ('linux_suite_matrix', json.dumps(plan['linux_suite_matrix'])),
                ('run_cross_platform', str(plan['run_cross_platform']).lower()),
                ('cross_platform_suites', plan['cross_platform_suites']),
                ('cross_platform_quick', str(plan['cross_platform_quick']).lower()),
                ('reason', plan['reason']),
            ):
                fh.write(f'{key}={val}\n')
    print(json.dumps(plan, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
