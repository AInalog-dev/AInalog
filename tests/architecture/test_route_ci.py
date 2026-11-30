#!/usr/bin/env python3
"""Unit tests for CircuitGit path-based CI routing."""
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/dev'))
import route_ci  # noqa: E402


class RouteCiTests(unittest.TestCase):
    def test_docs_only_skips_heavy_jobs(self):
        plan = route_ci.route(['README.md', 'docs/cross-platform-testing.md'])
        self.assertFalse(plan['run_web_check'])
        self.assertFalse(plan['has_linux_suites'])
        self.assertFalse(plan['run_cross_platform'])
        self.assertFalse(plan['has_spiceowl'])

    def test_frontend_only_runs_fast_linux_web_check_only(self):
        plan = route_ci.route([
            'apps/web/demo/main.js',
            'apps/web/library/panel.js',
            'tests/studio/schematic-editor.test.mjs',
        ])
        self.assertTrue(plan['run_web_check'])
        self.assertFalse(plan['has_linux_suites'])
        self.assertFalse(plan['run_cross_platform'])
        self.assertFalse(plan['has_spiceowl'])

    def test_ai_backend_routes_to_ai_suite_without_ngspice_or_library(self):
        plan = route_ci.route([
            'apps/codex/icwb/ai_acp.py',
            'apps/codex/icwb/dsh.py',
            'tests/ai/test_acp_session.py',
        ])
        self.assertTrue(plan['run_web_check'])
        self.assertEqual(plan['linux_suites'], ['ai'])
        self.assertTrue(plan['run_cross_platform'])
        self.assertEqual(plan['cross_platform_suites'], 'ai')
        self.assertFalse(plan['cross_platform_quick'])
        self.assertFalse(plan['cross_platform_need_ngspice'])
        self.assertFalse(plan['has_spiceowl'])

    def test_library_code_runs_full_linux_and_quick_cross_os_without_ngspice(self):
        plan = route_ci.route(['tools/workbench/library_workflow.py'])
        self.assertEqual(plan['linux_suites'], ['library'])
        self.assertTrue(plan['run_cross_platform'])
        self.assertEqual(plan['cross_platform_suites'], 'library')
        self.assertTrue(plan['cross_platform_quick'])
        self.assertFalse(plan['cross_platform_need_ngspice'])
        self.assertFalse(plan['has_spiceowl'])

    def test_pure_circuit_data_runs_linux_library_only(self):
        plan = route_ci.route(['lib/basics/rc-smoke/schematic/rc-smoke.scs'])
        self.assertTrue(plan['run_web_check'])
        self.assertEqual(plan['linux_suites'], ['library'])
        self.assertFalse(plan['run_cross_platform'])
        self.assertFalse(plan['has_spiceowl'])

    def test_simulation_change_enables_ngspice_only_for_simulation(self):
        plan = route_ci.route(['tools/workbench/rnl_sync.py', 'tools/workbench/local_sim.py'])
        self.assertEqual(plan['linux_suites'], ['simulation'])
        self.assertEqual(plan['linux_suite_matrix'], [{'suite': 'simulation', 'need_ngspice': True}])
        self.assertTrue(plan['run_cross_platform'])
        self.assertEqual(plan['cross_platform_suites'], 'simulation')
        self.assertFalse(plan['cross_platform_quick'])
        self.assertTrue(plan['cross_platform_need_ngspice'])
        self.assertFalse(plan['has_spiceowl'])

    def test_onboarding_logic_runs_linux_spiceowl_and_ai_only(self):
        plan = route_ci.route(['tools/workbench/onboarding_runtime.py'])
        self.assertTrue(plan['has_spiceowl'])
        self.assertEqual(plan['spiceowl_os_matrix'], ['ubuntu-latest'])
        self.assertEqual(plan['linux_suites'], ['ai'])
        self.assertFalse(plan['run_cross_platform'])

    def test_bootstrap_change_runs_three_os_spiceowl_and_remote(self):
        plan = route_ci.route(['tools/workbench/bootstrap_python.py'])
        self.assertEqual(plan['linux_suites'], ['remote'])
        self.assertEqual(plan['cross_platform_suites'], 'remote')
        self.assertEqual(plan['spiceowl_os_matrix'], ['ubuntu-latest', 'macos-latest', 'windows-latest'])

    def test_platform_compat_triggers_full_matrix_safely(self):
        plan = route_ci.route(['tools/workbench/platform_compat.py'])
        self.assertEqual(plan['linux_suites'], list(route_ci.SUITE_ORDER))
        self.assertTrue(plan['run_cross_platform'])
        self.assertTrue(plan['cross_platform_quick'])
        self.assertEqual(plan['spiceowl_os_matrix'], ['ubuntu-latest', 'macos-latest', 'windows-latest'])

    def test_unclassified_file_fails_safe_to_all_suites(self):
        plan = route_ci.route(['some_new_top_level_script.py'])
        self.assertEqual(plan['linux_suites'], list(route_ci.SUITE_ORDER))
        self.assertTrue(plan['run_cross_platform'])
        self.assertTrue(plan['has_spiceowl'])

    def test_manual_workflow_dispatch_modes(self):
        full_plan = route_ci.route([], event='workflow_dispatch', mode='full')
        self.assertEqual(full_plan['linux_suites'], list(route_ci.SUITE_ORDER))
        self.assertFalse(full_plan['cross_platform_quick'])
        self.assertEqual(len(full_plan['spiceowl_os_matrix']), 3)

        scoped = route_ci.route([], event='workflow_dispatch', mode='quick', suites_override='ai,remote')
        self.assertEqual(scoped['linux_suites'], ['remote', 'ai'])
        self.assertFalse(scoped['run_web_check'])
        self.assertFalse(scoped['has_spiceowl'])
        self.assertTrue(scoped['cross_platform_quick'])


if __name__ == '__main__':
    unittest.main()
