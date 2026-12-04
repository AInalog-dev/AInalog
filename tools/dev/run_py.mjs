#!/usr/bin/env node
// Cross-platform Python 3.11+ launcher for package.json npm scripts (macOS, Linux, Windows).
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const isWin = process.platform === 'win32';
const candidates = isWin
  ? [
      ['py', ['-3']],
      ['python.exe', []],
      ['python3.exe', []],
    ]
  : [
      ['python3', []],
      ['python', []],
    ];

function resolvePython() {
  for (const minMinor of [11, 9]) {
    for (const [cmd, prefix] of candidates) {
      const probe = spawnSync(
        cmd,
        [...prefix, '-X', 'utf8', '-c', `import sys; raise SystemExit(0 if sys.version_info >= (3, ${minMinor}) else 1)`],
        { stdio: 'ignore', windowsHide: true },
      );
      if (!probe.error && probe.status === 0) {
        return { cmd, prefix };
      }
    }
  }
  return null;
}

const py = resolvePython();
if (!py) {
  console.error('[AInalog] Python 3.9+ (3.11+ recommended) is required (checked py -3 / python / python3).');
  process.exit(1);
}

const userArgs = process.argv.slice(2);
const res = spawnSync(py.cmd, [...py.prefix, '-X', 'utf8', '-B', ...userArgs], {
  stdio: 'inherit',
  env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
});
if (res.error) {
  console.error(res.error.message);
  process.exit(1);
}
process.exit(res.status ?? 1);
