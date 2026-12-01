"""Multi-backend ACP v1 preset discovery for CircuitGit.

Discovers the 7 built-in Agent backends without spawning any subprocesses:
- ``gemini``: Gemini CLI / Antigravity (``agy acp`` or ``gemini --experimental-acp``)
- ``codex``: Codex CLI (native ``codex app-server``)
- ``claude``: Claude Code CLI (external ACP adapter or zero-Node built-in ``icwb.claude_acp``)
- ``dsh`` (alias ``deepseek``): DeepSeek Harness (delegates to ``icwb.dsh``)
- ``cursor``: Cursor Agent CLI (``cursor-agent acp`` / ``agent acp``)
- ``opencode``: OpenCode CLI (``opencode acp``)
- ``kimi``: Kimi Code CLI (``kimi acp``)
- ``acp``: Custom user-specified ACP v1 executable
"""

from __future__ import annotations

import os
from pathlib import Path
import shutil
import sys

from . import dsh


IS_WINDOWS = os.name == 'nt'

KIND_ALIASES = {
    'deepseek': 'dsh',
    'deepseek-harness': 'dsh',
    'antigravity': 'gemini',
    'claude-code': 'claude',
    'kimi-code': 'kimi',
}


def canonical_kind(kind: str | None) -> str:
    raw = str(kind or 'codex').strip().lower()
    return KIND_ALIASES.get(raw, raw)


def extra_search_dirs(home: Path | None = None) -> list[str]:
    h = Path(home).expanduser() if home is not None else Path.home()
    dirs: list[Path] = []
    if IS_WINDOWS:
        local = os.environ.get('LOCALAPPDATA') or str(h / 'AppData' / 'Local')
        roaming = os.environ.get('APPDATA') or str(h / 'AppData' / 'Roaming')
        dirs.extend([
            Path(local) / 'Programs' / 'cursor' / 'resources' / 'app' / 'bin',
            Path(roaming) / 'npm',
            h / '.local' / 'bin',
            h / '.kimi-code' / 'bin',
            h / '.opencode' / 'bin',
            h / '.claude' / 'local',
        ])
    else:
        dirs.extend([
            h / '.local' / 'bin',
            h / '.kimi-code' / 'bin',
            h / '.opencode' / 'bin',
            h / '.claude' / 'local',
            h / '.npm-global' / 'bin',
            h / '.cargo' / 'bin',
            Path('/opt/homebrew/bin'),
            Path('/usr/local/bin'),
        ])
        if sys.platform == 'darwin':
            dirs.extend([
                Path('/Applications/Antigravity.app/Contents/Resources/app/bin'),
                Path('/Applications/Cursor.app/Contents/Resources/app/bin'),
            ])
    return [str(p) for p in dirs if p.is_dir()]


def augmented_path(environment: dict | None = None, search_path: str | None = None) -> str:
    env = os.environ if environment is None else environment
    base = env.get('PATH', '') if search_path is None else search_path
    parts = [p for p in base.split(os.pathsep) if p and Path(p).is_absolute()]
    seen = set(parts)
    if search_path is None:
        for extra in extra_search_dirs():
            if extra not in seen:
                parts.append(extra)
                seen.add(extra)
    return os.pathsep.join(parts)


def augmented_path_env(base: dict | None = None) -> dict[str, str]:
    env = dict(os.environ if base is None else base)
    env['PATH'] = augmented_path(env)
    env.setdefault('PYTHONUTF8', '1')
    return env


def _is_exec(candidate: str | Path) -> str | None:
    try:
        path = Path(candidate).resolve(strict=True)
        if not path.is_file():
            return None
        return str(path) if IS_WINDOWS or os.access(path, os.X_OK) else None
    except (OSError, RuntimeError, TypeError, ValueError):
        return None


def find_cli_executable(
    names: tuple[str, ...] | list[str] | str,
    *,
    environment: dict | None = None,
    search_path: str | None = None,
) -> str | None:
    candidates = (names,) if isinstance(names, str) else tuple(names)
    path_str = augmented_path(environment, search_path)
    if not path_str:
        return None
    for name in candidates:
        if IS_WINDOWS:
            for ext in ('.exe', '.cmd', '.bat', ''):
                hit = shutil.which(name + ext if ext and not name.lower().endswith(ext) else name, path=path_str)
                if hit:
                    checked = _is_exec(hit)
                    if checked:
                        return checked
        else:
            hit = shutil.which(name, path=path_str)
            if hit:
                checked = _is_exec(hit)
                if checked:
                    return checked
    return None


def _builtin_claude_acp_command(claude_exe: str) -> list[str]:
    wrapper = Path(__file__).resolve().with_name('claude_acp.py')
    return [sys.executable, '-B', str(wrapper), '--claude-bin', claude_exe]


def discover_agent(
    config: dict,
    kind: str | None = None,
    *,
    environment: dict | None = None,
    search_path: str | None = None,
    install_roots=None,
) -> tuple[dict, dict | None]:
    """Discover a configured or built-in ACP agent without starting any subprocess.

    Returns ``(metadata, runtime_or_none)``.
    ``metadata`` always includes ``agent`` (and ``dsh`` mirror for compatibility).
    """
    chosen_kind = canonical_kind(kind or config.get('agent_kind') or 'dsh')
    if chosen_kind == 'dsh':
        meta, runtime = dsh.discover_dsh(
            config,
            environment=environment,
            search_path=search_path,
            install_roots=install_roots,
        )
        info = dict(meta['dsh'])
        info['kind'] = 'dsh'
        if runtime is not None:
            runtime = {**runtime, 'kind': 'dsh'}
        return ({**meta, 'agent': info}, runtime)

    configured = config.get('acp_bin')
    if configured is not None and str(configured).strip():
        raw = str(configured)
        invalid = len(raw) > 4096 or any(ord(c) < 32 for c in raw)
        if invalid:
            info = {'kind': chosen_kind, 'executable_found': False, 'source': 'configured',
                    'reason': 'invalid_executable_configuration', 'transport': 'acp-stdio', 'launcher': None}
            return ({'schema': 'ic.ai.dsh-discovery.v1', 'dsh': info, 'agent': info,
                     'side_effects': {'process_started': False, 'model_started': False}, 'automatic_retry': False}, None)
        if not Path(raw).is_absolute():
            info = {'kind': chosen_kind, 'executable_found': False, 'source': 'configured',
                    'reason': 'configured_path_must_be_absolute', 'transport': 'acp-stdio', 'launcher': None}
            return ({'schema': 'ic.ai.dsh-discovery.v1', 'dsh': info, 'agent': info,
                     'side_effects': {'process_started': False, 'model_started': False}, 'automatic_retry': False}, None)
        hit = _is_exec(raw)
        if not hit:
            info = {'kind': chosen_kind, 'executable_found': False, 'source': 'configured',
                    'reason': 'configured_executable_unavailable', 'transport': 'acp-stdio', 'launcher': None}
            return ({'schema': 'ic.ai.dsh-discovery.v1', 'dsh': info, 'agent': info,
                     'side_effects': {'process_started': False, 'model_started': False}, 'automatic_retry': False}, None)
        base_args = _default_args_for_kind(chosen_kind, hit)
        cmd = _wrap_win_cmd(hit, base_args)
        runtime = {'kind': chosen_kind, 'path': hit, 'launcher': hit, 'command': cmd, 'env': {}}
        info = {'kind': chosen_kind, 'executable_found': True, 'source': 'configured', 'reason': None,
                'transport': 'acp-stdio', 'launcher': hit, 'display_command': _display_cmd(chosen_kind, hit, base_args)}
        return ({'schema': 'ic.ai.dsh-discovery.v1', 'dsh': info, 'agent': info,
                 'side_effects': {'process_started': False, 'model_started': False}, 'automatic_retry': False}, runtime)

    runtime = None
    display_cmd = ''
    if chosen_kind == 'gemini':
        agy = find_cli_executable(('agy',), environment=environment, search_path=search_path)
        if agy:
            runtime = {'kind': 'gemini', 'path': agy, 'launcher': agy, 'command': _wrap_win_cmd(agy, ['acp']), 'env': {}}
            display_cmd = 'agy acp'
        else:
            gem = find_cli_executable(('gemini',), environment=environment, search_path=search_path)
            if gem:
                runtime = {'kind': 'gemini', 'path': gem, 'launcher': gem,
                           'command': _wrap_win_cmd(gem, ['--experimental-acp']), 'env': {}}
                display_cmd = 'gemini --experimental-acp'
    elif chosen_kind == 'claude':
        adapter = find_cli_executable(('claude-agent-acp', 'claude-code-acp'), environment=environment, search_path=search_path)
        if adapter:
            runtime = {'kind': 'claude', 'path': adapter, 'launcher': adapter, 'command': _wrap_win_cmd(adapter, []), 'env': {}}
            display_cmd = Path(adapter).name
        else:
            claude = find_cli_executable(('claude',), environment=environment, search_path=search_path)
            if claude:
                runtime = {'kind': 'claude', 'path': claude, 'launcher': claude,
                           'command': _builtin_claude_acp_command(claude), 'env': {}}
                display_cmd = 'claude (内置 ACP)'
    elif chosen_kind == 'cursor':
        cur = find_cli_executable(('cursor-agent', 'agent'), environment=environment, search_path=search_path)
        if cur:
            runtime = {'kind': 'cursor', 'path': cur, 'launcher': cur, 'command': _wrap_win_cmd(cur, ['acp']), 'env': {}}
            display_cmd = f'{Path(cur).name} acp'
    elif chosen_kind == 'opencode':
        oc = find_cli_executable(('opencode',), environment=environment, search_path=search_path)
        if oc:
            runtime = {'kind': 'opencode', 'path': oc, 'launcher': oc, 'command': _wrap_win_cmd(oc, ['acp']), 'env': {}}
            display_cmd = 'opencode acp'
    elif chosen_kind == 'kimi':
        km = find_cli_executable(('kimi',), environment=environment, search_path=search_path)
        if km:
            runtime = {'kind': 'kimi', 'path': km, 'launcher': km, 'command': _wrap_win_cmd(km, ['acp']), 'env': {}}
            display_cmd = 'kimi acp'
    elif chosen_kind == 'acp':
        info = {'kind': 'acp', 'executable_found': False, 'source': 'none',
                'reason': 'acp_bin_required', 'transport': 'acp-stdio', 'launcher': None}
        return ({'schema': 'ic.ai.dsh-discovery.v1', 'dsh': info, 'agent': info,
                 'side_effects': {'process_started': False, 'model_started': False}, 'automatic_retry': False}, None)

    if runtime is None:
        info = {'kind': chosen_kind, 'executable_found': False, 'source': 'none',
                'reason': 'executable_not_found', 'transport': 'acp-stdio', 'launcher': None, 'display_command': ''}
        return ({'schema': 'ic.ai.dsh-discovery.v1', 'dsh': info, 'agent': info,
                 'side_effects': {'process_started': False, 'model_started': False}, 'automatic_retry': False}, None)

    info = {'kind': chosen_kind, 'executable_found': True, 'source': 'path', 'reason': None,
            'transport': 'acp-stdio', 'launcher': runtime['launcher'], 'display_command': display_cmd}
    return ({'schema': 'ic.ai.dsh-discovery.v1', 'dsh': info, 'agent': info,
             'side_effects': {'process_started': False, 'model_started': False}, 'automatic_retry': False}, runtime)


def _default_args_for_kind(kind: str, exe_path: str) -> list[str]:
    stem = Path(exe_path).stem.lower()
    if kind == 'gemini':
        return ['acp'] if stem == 'agy' else ['--experimental-acp']
    if kind in ('cursor', 'opencode', 'kimi'):
        return ['acp']
    if kind == 'claude':
        if stem == 'claude':
            return []
        return []
    return []


def _wrap_win_cmd(exe: str, args: list[str]) -> list[str]:
    if IS_WINDOWS and exe.lower().endswith(('.cmd', '.bat')):
        return ['cmd', '/c', exe, *args]
    return [exe, *args]


def _display_cmd(kind: str, exe: str, args: list[str]) -> str:
    if kind == 'claude' and Path(exe).stem.lower() == 'claude':
        return 'claude (内置 ACP)'
    return ' '.join([Path(exe).name, *args]).strip()


def build_acp_command(runtime: dict, config: dict) -> list[str]:
    """Build final argv for launching an ACP agent."""
    kind = canonical_kind(runtime.get('kind') or config.get('agent_kind') or 'dsh')
    if kind == 'dsh':
        return dsh.command_line(runtime, config)
    extra = [str(item) for item in (config.get('acp_args') or [])]
    if kind == 'claude' and runtime.get('command') is None:
        exe = runtime['path']
        if Path(exe).stem.lower() == 'claude':
            return [*_builtin_claude_acp_command(exe), *extra]
    base = runtime.get('command')
    if base:
        if kind == 'claude' and Path(base[0]).stem.lower() == 'claude':
            return [*_builtin_claude_acp_command(base[0]), *extra]
        return [*base, *extra]
    exe = runtime['path']
    profile = str(config.get('acp_profile') or '').strip()
    if kind == 'acp' and profile and profile != 'acp':
        return [*_wrap_win_cmd(exe, ['--profile', profile]), *extra]
    return [*_wrap_win_cmd(exe, _default_args_for_kind(kind, exe)), *extra]


def agent_environment(runtime: dict, base: dict | None = None) -> dict[str, str]:
    env = augmented_path_env(base)
    env.update(runtime.get('env') or {})
    env.setdefault('PYTHONUTF8', '1')
    return env
