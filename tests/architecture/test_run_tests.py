#!/usr/bin/env python3
"""Unit tests for unified test runner failure diagnostics and command planning."""
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/dev'))
import run_tests  # noqa: E402


class RunTestsDiagnosticsTests(unittest.TestCase):
    def test_extract_failure_lines_preserves_tap_not_ok_blocks_and_summary(self):
        out = [
            'TAP version 13',
            'ok 1 - passing test one',
            '  ---',
            '  duration_ms: 1.2',
            '  ...',
            'not ok 2 - session persistence stores only validated grants',
            '  ---',
            '  duration_ms: 0.9',
            "  error: 'Expected values to be strictly equal: true !== false'",
            "  location: 'tests/remote/spiceowl-connector.test.mjs:156:10'",
            '  ...',
        ] + [
            f'ok {i} - later passing test {i}' for i in range(3, 40)
        ] + [
            '1..39',
            '# tests 39',
            '# pass 38',
            '# fail 1',
        ]
        excerpt = run_tests._extract_failure_lines(out, [])
        joined = '\n'.join(excerpt)
        self.assertIn('not ok 2 - session persistence stores only validated grants', joined)
        self.assertIn('spiceowl-connector.test.mjs:156:10', joined)
        self.assertIn('# fail 1', joined)
        self.assertNotIn('later passing test 20', joined)

    def test_extract_failure_lines_preserves_node_spec_failing_section(self):
        out = [f'✔ pass {i} (1ms)' for i in range(1, 50)] + [
            'ℹ tests 50',
            'ℹ pass 49',
            'ℹ fail 1',
            '✖ failing tests:',
            'test at tests/remote/spiceowl-connector.test.mjs:149:1',
            '✖ session persistence fails',
            '  AssertionError [ERR_ASSERTION]: true !== false',
        ]
        excerpt = run_tests._extract_failure_lines(out, [])
        joined = '\n'.join(excerpt)
        self.assertIn('ℹ fail 1', joined)
        self.assertIn('✖ failing tests:', joined)
        self.assertIn('spiceowl-connector.test.mjs:149:1', joined)
        self.assertNotIn('✔ pass 10', joined)

    def test_extract_failure_lines_preserves_python_unittest_traceback(self):
        err = [
            'test_a ... ok',
            'test_b ... FAIL',
            '',
            '=' * 70,
            'FAIL: test_b (test_sample.SampleTests)',
            '-' * 70,
            'Traceback (most recent call last):',
            '  File "test_sample.py", line 12, in test_b',
            '    self.assertEqual(1, 2)',
            'AssertionError: 1 != 2',
            'FAILED (failures=1)',
        ]
        excerpt = run_tests._extract_failure_lines([], err)
        joined = '\n'.join(excerpt)
        self.assertIn('FAIL: test_b', joined)
        self.assertIn('AssertionError: 1 != 2', joined)

    def test_frontend_plan_requests_spec_reporter(self):
        steps = run_tests.build_plan(suites=['frontend'], require_node=False)
        if steps:
            name, cmd = steps[0]
            self.assertEqual(name, 'frontend:node-unit')
            self.assertIn('--test-reporter=spec', cmd)


if __name__ == '__main__':
    unittest.main()
