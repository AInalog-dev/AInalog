"""Cross-platform compatibility tests for macOS, Linux, and native Windows."""
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / 'tools/dev'))

import check_structure
import platform_compat


class CrossPlatformCompatTests(unittest.TestCase):
    def test_structure_cross_platform_guard_and_launchers(self):
        checked = check_structure.check_cross_platform()
        self.assertGreater(checked, 10)
        bat = (REPO / 'Start ChipDock.bat').read_text(encoding='utf-8')
        self.assertIn('launch_connector.py', bat)
        self.assertIn('.venv\\Scripts\\python.exe', bat)
        self.assertIn('where git', bat)
        cmd = (REPO / 'Start ChipDock.command').read_text(encoding='utf-8')
        self.assertIn('launch_connector.py', cmd)
        self.assertIn('sys.version_info >= (3, 11)', cmd)
        self.assertIn('command -v git', cmd)

    def test_safe_local_abs_paths_accept_posix_and_windows(self):
        for good in (
            '/opt/homebrew/bin/ngspice',
            '/Users/alice/My Projects/sky130A',
            'C:\\Program Files\\ngspice\\bin\\ngspice_con.exe',
            'C:\\Program Files (x86)\\ngspice\\bin\\ngspice_con.exe',
            'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\ic_on_github_runs',
            'C:/Users/alice/pdk/sky130A',
            'D:\\work\\ic_on_github_runs',
        ):
            self.assertTrue(platform_compat.is_safe_local_abs_path(good), good)
        for bad in (
            'relative/path',
            '/tmp/../etc/passwd',
            'C:\\pdk\\..\\secret',
            'C:\\pdk\\sky130A;whoami',
            'C:\\pdk\\sky130A`id`',
            '/tmp/bad$(id)',
            '',
            None,
        ):
            self.assertFalse(platform_compat.is_safe_local_abs_path(bad), str(bad))

    def test_venv_and_git_credential_helpers(self):
        root = Path('/tmp/fake-env')
        self.assertTrue(platform_compat.venv_python_path(root, windows=False).as_posix().endswith('bin/python'))
        self.assertTrue(platform_compat.venv_python_path(root, windows=True).as_posix().endswith('Scripts/python.exe'))
        helper = platform_compat.git_credential_helper('C:\\Program Files\\GitHub CLI\\gh.exe', windows=True)
        self.assertNotIn('\\', helper)
        self.assertIn('C:/Program Files/GitHub CLI/gh.exe', helper)
        self.assertTrue(helper.startswith('!'))

    def test_file_lock_nonblocking_contends_across_processes(self):
        with tempfile.TemporaryDirectory() as tmp:
            lock_path = Path(tmp) / 'helper.lock'
            with platform_compat.file_lock(lock_path, nonblocking=True):
                probe = subprocess.run(
                    [
                        sys.executable,
                        '-B',
                        '-c',
                        (
                            'import sys; sys.path.insert(0, sys.argv[1]); '
                            'import platform_compat; '
                            'f = open(sys.argv[2], "a+b"); '
                            'platform_compat.lock_file(f, nonblocking=True)'
                        ),
                        str(REPO / 'tools/dev'),
                        str(lock_path),
                    ],
                    capture_output=True,
                    text=True,
                    timeout=10,
                )
                self.assertNotEqual(probe.returncode, 0)
                self.assertIn('BlockingIOError', probe.stderr)

    def test_threaded_bounded_pipes_matches_windows_behavior(self):
        proc = subprocess.Popen(
            [sys.executable, '-B', '-c', 'import sys; sys.stdout.write("hello world"); sys.stdout.flush()'],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        try:
            out = platform_compat.read_bounded_pipes(
                proc,
                time.monotonic() + 5.0,
                stdout_limit=1024,
                stderr_limit=1024,
                on_timeout=lambda: TimeoutError('timeout'),
                on_limit=lambda: ValueError('limit'),
                use_threads=True,
            )
            proc.wait(timeout=5)
            self.assertEqual(out, b'hello world')
        finally:
            proc.stdout.close()
            proc.stderr.close()

        big = subprocess.Popen(
            [sys.executable, '-B', '-c', 'import sys; sys.stdout.buffer.write(b"x" * 2048); sys.stdout.buffer.flush()'],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        try:
            with self.assertRaises(ValueError):
                platform_compat.read_bounded_pipes(
                    big,
                    time.monotonic() + 5.0,
                    stdout_limit=64,
                    stderr_limit=1024,
                    on_timeout=lambda: TimeoutError('timeout'),
                    on_limit=lambda: ValueError('limit'),
                    use_threads=True,
                )
            big.wait(timeout=5)
        finally:
            big.stdout.close()
            big.stderr.close()


if __name__ == '__main__':
    unittest.main()
