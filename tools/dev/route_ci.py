#!/usr/bin/env python3
"""Path-based CI router for CircuitGit GitHub Actions workflows.

Maps changed repository paths to the smallest sound set of test suites and OS
runners so frontend, AI, library, simulation, and SpiceOwl commits complete in
1-3 minutes instead of running an unrelated 3-OS monolith on every commit.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys

SUITE_ORDER = ('architecture', 'remote', 'simulation', 'library', 'ai')

DOCS_RE = re.compile(
    r'^(?:docs/|LICENSE$|THIRD_PARTY_NOTICES\.md$|[^/]+\.md$|'
    r'(?:apps|modules|tools|tests|contracts|config)/.*README[^/]*\.md$)'
)

FRONTEND_RE = re.compile(
    r'^(?:apps/web/|modules/(?:context|waveforms|library|workspace|simulation)/|'
    r'tools/viewer/|tools/dev/build_pages\.py$|package\.json$|workspace\.json$|'
    r'tests/(?:demo|context|native|waveforms)/[^/]+\.mjs$|'
    r'tests/(?:studio|remote|library|ai|workflow)/[^/]+\.mjs$|'
    r'tests/codex/.+\.mjs$|tests/codex_ui/[^/]+\.mjs$|'
    r'tests/(?:viewer[^/]*|core\.test|live\.test)\.mjs$)'
)

ARCH_RE = re.compile(
    r'^(?:tools/dev/(?:build|check_structure|check_links|export_contracts|verify_showcase)\.py$|'
    r'tests/architecture/[^/]+\.py$|tests/workflow/test_evidence\.py$|'
    r'contracts/modules\.v1\.json$)'
)

AI_RE = re.compile(
    r'^(?:apps/codex/|modules/gateway_client/|contracts/ic-tools[^/]*\.json$|'
    r'tools/ai/|tools/dev/(?:install_local_plugin|marketplace|mcp_ui)\.py$|'
    r'tools/workbench/(?:agent_settings|test_agent_settings)\.py$|'
    r'tests/ai/[^/]+\.py$|tests/codex/.+\.py$|tests/codex_ui/[^/]+\.py$|'
    r'tests/plugin/[^/]+\.py$|tests/mcp/[^/]+\.py$)'
)

CIRCUIT_DATA_RE = re.compile(
    r'^(?:lib/|projects/|config/library-testbenches\.json$)'
)

LIBRARY_CODE_RE = re.compile(
    r'^(?:tools/library/|tools/native_geometry/|tools/ci/|'
    r'tools/(?:prepare_external_cells|check_project|compare_netlists)\.py$|'
    r'tools/dev/build_library[^/]*\.py$|'
    r'tools/workbench/(?:library_workflow|library_sources|browser_library|testbench_[^/]+)\.py$|'
    r'tests/library/[^/]+\.py$|tests/studio/test_[^/]+\.py$)'
)

SIMULATION_RE = re.compile(
    r'^(?:tools/sim/|tests/waveforms/[^/]+\.py$|config/(?:workbench|site)[^/]*\.json$|'
    r'tools/workbench/(?:server|workspace|local_sim|rnl_sync|experiment_workflow|ic_sim|geometry|'
    r'local_inputs|make_display_source|runner[^/]*|simulation[^/]*|supervision[^/]*|'
    r'test_local_opensource_sim|test_rnl_sync_and_probes|test_backend|'
    r'test_audit_transport_and_dispatch_log|test_projects|test_runner[^/]*|'
    r'test_simulation[^/]*|test_supervision)\.py$)'
)

REMOTE_RE = re.compile(
    r'^(?:Start CircuitGit\.(?:bat|command)$|Preview Local\.bat$|tools/dev/setup_env\.py$|'
    r'tools/workbench/(?:connect_browser|preview_local_pages|bootstrap_python|launch|'
    r'platform_compat|connector_install|configuration|browser_[^/]+|upstream_sources|'
    r'test_bootstrap_python|test_launch|test_onboarding_launcher|test_upstream_sources)\.py$|'
    r'tests/remote/[^/]+\.py$)'
)

SPICEOWL_RE = re.compile(
    r'^(?:submodules/spiceowl$|contracts/spiceowl[^/]*$|'
    r'tools/workbench/(?:spiceowl[^/]*|onboarding[^/]*|check_spiceowl_contract|'
    r'agent_testbench_manifest|bootstrap_python|platform_compat|connect_browser|server|'
    r'test_spiceowl[^/]*|test_onboarding[^/]*|test_check_spiceowl_contract)\.py$|'
    r'tests/ai/(?:test_library_testbench|test_onboarding[^/]*|test_spiceowl[^/]*)\.py$)'
)

SPICEOWL_CROSS_OS_RE = re.compile(
    r'^(?:submodules/spiceowl$|'
    r'tools/workbench/(?:bootstrap_python|platform_compat|connect_browser)\.py$|'
    r'\.github/workflows/cross-platform-ci\.yml$)'
)

PLATFORM_CORE_RE = re.compile(
    r'^(?:tools/workbench/platform_compat\.py$|modules/gateway_client/ic_gateway/platform_compat\.py$)'
)

INFRA_RE = re.compile(
    r'^(?:\.github/workflows/cross-platform-ci\.yml$|'
    r'tools/dev/(?:run_tests|route_ci)\.py$|\.gitattributes$|\.gitmodules$)'
)

OTHER_WORKFLOW_RE = re.compile(r'^\.github/workflows/(?!cross-platform-ci\.yml$).+\.ya?ml$')


def _ordered_suites(suites):
    return [suite for suite in SUITE_ORDER if suite in suites]


def _suite_matrix(suites):
    return [
        {'suite': suite, 'need_ngspice': suite == 'simulation'}
        for suite in suites
    ]


def route(files, *, event='pull_request', mode='', suites_override=''):
    """Compute CI job routing from changed repository paths."""
    normalized = [p.replace('\\', '/').strip().lstrip('./') for p in (files or []) if p and p.strip()]

    if event == 'workflow_dispatch':
        if suites_override and suites_override.strip():
            requested = [s.strip() for s in suites_override.split(',') if s.strip()]
            linux = _ordered_suites(set(requested))
            run_web = 'frontend' in requested or 'architecture' in requested
            run_spiceowl = 'spiceowl' in requested
            quick = mode == 'quick'
            return {
                'run_web_check': run_web,
                'has_linux_suites': bool(linux),
                'linux_suite_matrix': _suite_matrix(linux),
                'linux_suites': linux,
                'run_cross_platform': bool(linux),
                'cross_platform_suites': ','.join(linux),
                'cross_platform_quick': quick,
                'cross_platform_need_ngspice': 'simulation' in linux,
                'has_spiceowl': run_spiceowl,
                'spiceowl_os_matrix': (
                    ['ubuntu-latest'] if (run_spiceowl and quick)
                    else ['ubuntu-latest', 'macos-latest', 'windows-latest'] if run_spiceowl
                    else []
                ),
                'reason': f'manual workflow_dispatch (mode={mode or "full"}, suites={suites_override})',
            }

        quick = mode == 'quick'
        linux = list(SUITE_ORDER)
        return {
            'run_web_check': True,
            'has_linux_suites': True,
            'linux_suite_matrix': _suite_matrix(linux),
            'linux_suites': linux,
            'run_cross_platform': True,
            'cross_platform_suites': ','.join(linux),
            'cross_platform_quick': quick,
            'cross_platform_need_ngspice': True,
            'has_spiceowl': True,
            'spiceowl_os_matrix': ['ubuntu-latest'] if quick else ['ubuntu-latest', 'macos-latest', 'windows-latest'],
            'reason': f'manual workflow_dispatch (mode={mode or "full"})',
        }

    if not normalized:
        linux = list(SUITE_ORDER)
        return {
            'run_web_check': True,
            'has_linux_suites': True,
            'linux_suite_matrix': _suite_matrix(linux),
            'linux_suites': linux,
            'run_cross_platform': True,
            'cross_platform_suites': ','.join(linux),
            'cross_platform_quick': True,
            'cross_platform_need_ngspice': True,
            'has_spiceowl': True,
            'spiceowl_os_matrix': ['ubuntu-latest', 'macos-latest', 'windows-latest'],
            'reason': 'fallback (no diff base available -> full Linux + cross-platform parity)',
        }

    code_files = [p for p in normalized if not DOCS_RE.match(p)]
    if not code_files:
        return {
            'run_web_check': False,
            'has_linux_suites': False,
            'linux_suite_matrix': [],
            'linux_suites': [],
            'run_cross_platform': False,
            'cross_platform_suites': '',
            'cross_platform_quick': True,
            'cross_platform_need_ngspice': False,
            'has_spiceowl': False,
            'spiceowl_os_matrix': [],
            'reason': 'docs-only change -> skipped heavy CI',
        }

    linux_suites = set()
    cross_suites = set()
    run_web = False
    run_spiceowl_linux = False
    run_spiceowl_cross_os = False
    unknown_files = []

    for path in code_files:
        matched = False

        if INFRA_RE.match(path):
            matched = True
            run_web = True
            linux_suites.update(SUITE_ORDER)
            cross_suites.update(SUITE_ORDER)
            run_spiceowl_linux = True
            if SPICEOWL_CROSS_OS_RE.match(path):
                run_spiceowl_cross_os = True
            continue

        if PLATFORM_CORE_RE.match(path):
            matched = True
            run_web = True
            linux_suites.update(SUITE_ORDER)
            cross_suites.update(SUITE_ORDER)
            run_spiceowl_linux = True
            run_spiceowl_cross_os = True
            continue

        if OTHER_WORKFLOW_RE.match(path):
            matched = True
            run_web = True
            linux_suites.add('architecture')
            continue

        if FRONTEND_RE.match(path):
            matched = True
            run_web = True
            if path in ('tools/dev/build_pages.py', 'workspace.json'):
                linux_suites.add('architecture')

        if ARCH_RE.match(path):
            matched = True
            run_web = True
            linux_suites.add('architecture')
            cross_suites.add('architecture')

        if AI_RE.match(path):
            matched = True
            linux_suites.add('ai')
            cross_suites.add('ai')
            if path.startswith('apps/codex/web/'):
                run_web = True
            if path.startswith(('contracts/ic-tools', 'modules/gateway_client/')):
                linux_suites.add('architecture')
                run_web = True

        if CIRCUIT_DATA_RE.match(path):
            matched = True
            run_web = True
            linux_suites.add('library')

        if LIBRARY_CODE_RE.match(path):
            matched = True
            linux_suites.add('library')
            cross_suites.add('library')
            if path.endswith('browser_library.py'):
                linux_suites.add('remote')
                cross_suites.add('remote')

        if SIMULATION_RE.match(path):
            matched = True
            linux_suites.add('simulation')
            cross_suites.add('simulation')
            if path.endswith('server.py'):
                linux_suites.add('remote')
                cross_suites.add('remote')

        if REMOTE_RE.match(path):
            matched = True
            linux_suites.add('remote')
            cross_suites.add('remote')
            if path in ('Start CircuitGit.bat', 'Start CircuitGit.command', 'Preview Local.bat'):
                linux_suites.add('architecture')
                cross_suites.add('architecture')

        if SPICEOWL_RE.match(path):
            matched = True
            run_spiceowl_linux = True
            if path.startswith('tools/workbench/onboarding'):
                linux_suites.add('ai')
            if SPICEOWL_CROSS_OS_RE.match(path):
                run_spiceowl_cross_os = True

        if not matched:
            unknown_files.append(path)

    if unknown_files:
        run_web = True
        linux_suites.update(SUITE_ORDER)
        cross_suites.update(SUITE_ORDER)
        run_spiceowl_linux = True

    ordered_linux = _ordered_suites(linux_suites)
    ordered_cross = _ordered_suites(cross_suites)

    # Always run the lightweight web & structure check on any code change so
    # import/contract/cross-platform AST guards execute on every PR/push.
    run_web = True

    # On Windows & macOS, run focused suites in full (with --jobs 4, ~30-50s),
    # and use --quick when the heavy `library` suite or full multi-suite matrix
    # is selected (Linux always runs the 100% full suite in parallel).
    cross_quick = ('library' in ordered_cross) or (len(ordered_cross) >= 4)

    spiceowl_oses = (
        ['ubuntu-latest', 'macos-latest', 'windows-latest'] if run_spiceowl_cross_os
        else ['ubuntu-latest'] if run_spiceowl_linux
        else []
    )

    if not ordered_linux and not spiceowl_oses:
        reason = 'frontend-only change -> fast Linux web & structure check (~30s)'
    elif not ordered_cross and not spiceowl_oses:
        reason = f'data/web change -> Linux ({",".join(ordered_linux) or "web"}) only, skip macOS/Windows'
    else:
        parts = [f'Linux=[{",".join(ordered_linux) or "web"}]']
        if ordered_cross:
            mode_tag = 'quick' if cross_quick else 'full'
            parts.append(f'macOS+Win=[{",".join(ordered_cross)} ({mode_tag})]')
        if spiceowl_oses:
            parts.append(f'SpiceOwl=[{len(spiceowl_oses)} OS]')
        if unknown_files:
            parts.append(f'fallback({len(unknown_files)} unclassified)')
        reason = 'routed: ' + ', '.join(parts)

    return {
        'run_web_check': run_web,
        'has_linux_suites': bool(ordered_linux),
        'linux_suite_matrix': _suite_matrix(ordered_linux),
        'linux_suites': ordered_linux,
        'run_cross_platform': bool(ordered_cross),
        'cross_platform_suites': ','.join(ordered_cross),
        'cross_platform_quick': cross_quick,
        'cross_platform_need_ngspice': 'simulation' in ordered_cross,
        'has_spiceowl': bool(spiceowl_oses),
        'spiceowl_os_matrix': spiceowl_oses,
        'reason': reason,
    }


def detect_changed_files(*, event, base_ref='', before='', head='HEAD', cwd=None):
    base = None
    if event == 'pull_request' and base_ref:
        base = f'origin/{base_ref}...{head}'
    elif event == 'push' and before and set(before) != {'0'}:
        base = f'{before}..{head}'
    if not base:
        return []
    proc = subprocess.run(
        ['git', 'diff', '--name-only', base],
        cwd=cwd,
        capture_output=True,
        text=True,
        encoding='utf-8',
        errors='replace',
    )
    if proc.returncode != 0:
        return []
    return [line.strip() for line in proc.stdout.splitlines() if line.strip()]


def write_github_outputs(plan, output_path):
    lines = [
        f'run_web_check={"true" if plan["run_web_check"] else "false"}',
        f'has_linux_suites={"true" if plan["has_linux_suites"] else "false"}',
        f'linux_suite_matrix={json.dumps(plan["linux_suite_matrix"], separators=(",", ":"))}',
        f'run_cross_platform={"true" if plan["run_cross_platform"] else "false"}',
        f'cross_platform_suites={plan["cross_platform_suites"]}',
        f'cross_platform_quick={"true" if plan["cross_platform_quick"] else "false"}',
        f'cross_platform_need_ngspice={"true" if plan["cross_platform_need_ngspice"] else "false"}',
        f'has_spiceowl={"true" if plan["has_spiceowl"] else "false"}',
        f'spiceowl_os_matrix={json.dumps(plan["spiceowl_os_matrix"], separators=(",", ":"))}',
        f'reason={plan["reason"]}',
    ]
    with open(output_path, 'a', encoding='utf-8') as handle:
        handle.write('\n'.join(lines) + '\n')


def write_step_summary(plan, files, summary_path):
    rows = [
        '### CI Path Routing Summary',
        '',
        f'- **Decision**: {plan["reason"]}',
        f'- **Web & structure (Linux)**: `{"run" if plan["run_web_check"] else "skip"}`',
        f'- **Linux parallel suites**: `{", ".join(plan["linux_suites"]) if plan["linux_suites"] else "none"}`',
        f'- **macOS + Windows**: `{plan["cross_platform_suites"] + (" (--quick)" if plan["cross_platform_quick"] else " (full)") if plan["run_cross_platform"] else "skip"}`',
        f'- **SpiceOwl bootstrap**: `{", ".join(plan["spiceowl_os_matrix"]) if plan["spiceowl_os_matrix"] else "skip"}`',
        f'- **Changed files ({len(files)})**: ' + (', '.join(f'`{f}`' for f in files[:15]) + (' …' if len(files) > 15 else '') if files else '_none / full dispatch_'),
        '',
    ]
    with open(summary_path, 'a', encoding='utf-8') as handle:
        handle.write('\n'.join(rows))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--event', default=os.environ.get('EVENT_NAME', 'pull_request'))
    parser.add_argument('--base-ref', default=os.environ.get('PR_BASE', ''))
    parser.add_argument('--before', default=os.environ.get('BEFORE_SHA', ''))
    parser.add_argument('--head', default=os.environ.get('HEAD_SHA', 'HEAD'))
    parser.add_argument('--mode', default=os.environ.get('DISPATCH_MODE', ''))
    parser.add_argument('--suites', default=os.environ.get('DISPATCH_SUITES', ''))
    parser.add_argument('--files', nargs='*', help='Explicit changed file paths (overrides git diff)')
    parser.add_argument('--github-output', default=os.environ.get('GITHUB_OUTPUT', ''))
    parser.add_argument('--step-summary', default=os.environ.get('GITHUB_STEP_SUMMARY', ''))
    args = parser.parse_args(argv)

    if args.files is not None:
        files = args.files
    elif args.event == 'workflow_dispatch':
        files = []
    else:
        files = detect_changed_files(
            event=args.event,
            base_ref=args.base_ref,
            before=args.before,
            head=args.head,
        )

    plan = route(files, event=args.event, mode=args.mode, suites_override=args.suites)
    if args.github_output:
        write_github_outputs(plan, args.github_output)
    if args.step_summary:
        write_step_summary(plan, files, args.step_summary)
    print(json.dumps(plan, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
