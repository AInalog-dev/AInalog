#!/usr/bin/env python3
"""Unit tests for ChipDock path-based CI routing."""
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/dev'))
import route_ci  # noqa: E402


class RouteCiTests(unittest.TestCase):
    def test_docs_only_skips_heavy_jobs(self):
        plan = route_ci.route(['README.md', 'docs/architecture.md'])
        self.assertFalse(plan['run_web_check'])
        self.assertFalse(plan['has_linux_suites'])
        self.assertFalse(plan['run_cross_platform'])

    def test_frontend_only_runs_fast_linux_web_check_only(self):
        plan = route_ci.route([
            'apps/web/demo/main.js',
            'apps/web/library/panel.js',
            'tests/studio/schematic-editor.test.mjs',
        ])
        self.assertTrue(plan['run_web_check'])
        self.assertFalse(plan['has_linux_suites'])
        self.assertFalse(plan['run_cross_platform'])

    def test_pure_circuit_data_runs_linux_library_only(self):
        plan = route_ci.route(['lib/basics/rc-smoke/schematic/rc-smoke.scs'])
        self.assertTrue(plan['run_web_check'])
        self.assertEqual(plan['linux_suites'], ['library'])
        self.assertFalse(plan['run_cross_platform'])

    def test_architecture_change_runs_cross_platform(self):
        plan = route_ci.route(['tools/dev/check_structure.py'])
        self.assertTrue(plan['run_web_check'])
        self.assertEqual(plan['linux_suites'], ['architecture'])
        self.assertTrue(plan['run_cross_platform'])
        self.assertEqual(plan['cross_platform_suites'], 'architecture')

    def test_unclassified_file_fails_safe_to_all_suites(self):
        plan = route_ci.route(['some_new_top_level_script.py'])
        self.assertEqual(plan['linux_suites'], list(route_ci.SUITE_ORDER))
        self.assertTrue(plan['run_cross_platform'])

    def test_manual_workflow_dispatch_modes(self):
        full_plan = route_ci.route([], event='workflow_dispatch', mode='full')
        self.assertEqual(full_plan['linux_suites'], list(route_ci.SUITE_ORDER))
        self.assertFalse(full_plan['cross_platform_quick'])

        scoped = route_ci.route([], event='workflow_dispatch', mode='quick', suites_override='library')
        self.assertEqual(scoped['linux_suites'], ['library'])
        self.assertFalse(scoped['run_web_check'])
        self.assertTrue(scoped['cross_platform_quick'])


if __name__ == '__main__':
    unittest.main()
