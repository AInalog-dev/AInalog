"""Find a DeepSeek Harness (dsh) executable that can serve the ACP profile.

Nothing here is hard-coded to one machine. Order of precedence:

1. ``acp_bin`` (or legacy ``dsh_bin``) in the client configuration,
2. ``CIRCUITGIT_ACP_BIN`` / ``DSH_ACP_BIN`` / ``DSH_BIN`` environment variables,
3. a desktop DeepSeek Harness installation found through the Windows uninstall
   registry entry (``DisplayName``/``InstallLocation``) or the usual macOS and
   Linux install locations,
4. ``dsh`` on PATH.

Stat/lookup only: the probe never spawns a process, so a failed lookup cannot
start an agent. Whether the chosen executable really carries the ``acp`` profile
is answered by the ``initialize`` handshake, which fails closed.
"""
import os
import shutil
import sys
from pathlib import Path

CLI_RELATIVE = Path('resources') / 'app.asar' / 'dsh' / 'node_modules' / '@deepseek-ai' / 'dsh-desktop-host' / 'lib' / 'cli.js'
LAUNCHER_RELATIVE = Path('resources') / 'runtime' / 'cli' / 'bin' / 'dsh.cmd'
ENVIRONMENT_KEYS = ('CIRCUITGIT_ACP_BIN', 'DSH_ACP_BIN', 'DSH_BIN')


def _executable(candidate):
    try:
        path = Path(candidate).resolve(strict=True)
        if not path.is_file():
            return None
        return str(path) if os.name == 'nt' or os.access(path, os.X_OK) else None
    except (OSError, RuntimeError, TypeError, ValueError):
        return None


def desktop_installations():
    """Installation roots from the uninstall registry (Windows) or app bundles."""
    roots = []
    if os.name == 'nt':
        try:
            import winreg
        except ImportError:
            winreg = None
        if winreg is not None:
            for hive, key in ((winreg.HKEY_LOCAL_MACHINE, r'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'),
                              (winreg.HKEY_LOCAL_MACHINE, r'SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'),
                              (winreg.HKEY_CURRENT_USER, r'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall')):
                try:
                    handle = winreg.OpenKey(hive, key)
                except OSError:
                    continue
                try:
                    count = winreg.QueryInfoKey(handle)[0]
                    for index in range(count):
                        try:
                            name = winreg.EnumKey(handle, index)
                            with winreg.OpenKey(handle, name) as entry:
                                display = str(winreg.QueryValueEx(entry, 'DisplayName')[0])
                                if 'DeepSeek Harness' not in display and 'DeepSeekHarness' not in display:
                                    continue
                                try:
                                    location = str(winreg.QueryValueEx(entry, 'InstallLocation')[0])
                                except OSError:
                                    location = ''
                                if location and Path(location).is_dir():
                                    roots.append(Path(location))
                        except OSError:
                            continue
                finally:
                    winreg.CloseKey(handle)
    else:
        candidates = [Path('/Applications/DeepSeek Harness.app'), Path.home() / 'Applications/DeepSeek Harness.app',
                      Path.home() / '.local/share/deepseek-harness', Path('/opt/deepseek-harness')]
        roots.extend(path for path in candidates if path.is_dir())
    return roots


def _from_root(root):
    """Command + extra environment for one installation root, or None.

    Paths are resolved because an installation root may be reached through a
    symlink (``/var`` on macOS); reporting the unresolved spelling would make
    the same agent look like two different executables.
    """
    candidates = []
    if os.name == 'nt':
        candidates.append((root / 'DeepSeek Harness.exe', root / CLI_RELATIVE, root / LAUNCHER_RELATIVE))
    else:
        # macOS .app bundles place binaries under Contents/MacOS and assets under Contents/Resources.
        macos_cli = root / 'Contents' / 'Resources' / 'app.asar' / 'dsh' / 'node_modules' / '@deepseek-ai' / 'dsh-desktop-host' / 'lib' / 'cli.js'
        macos_launcher = root / 'Contents' / 'Resources' / 'runtime' / 'cli' / 'bin' / 'dsh'
        candidates.append((root / 'Contents' / 'MacOS' / 'DeepSeek Harness', macos_cli, macos_launcher))
        candidates.append((root / 'DeepSeek Harness', root / CLI_RELATIVE, root / LAUNCHER_RELATIVE))
        candidates.append((root / 'DeepSeek Harness', root / CLI_RELATIVE, root / 'resources' / 'runtime' / 'cli' / 'bin' / 'dsh'))
    for exe, cli, launcher in candidates:
        if exe.is_file() and cli.is_file():
            return {'path': str(exe.resolve()), 'launcher': str(cli.resolve()),
                    'command': [str(exe.resolve()), '--expose-internals', str(cli.resolve())],
                    'env': {'ELECTRON_RUN_AS_NODE': '1'}}
        if launcher.is_file():
            resolved = str(launcher.resolve())
            return {'path': resolved, 'launcher': resolved, 'command': None, 'env': {}}
        if exe.is_file():
            resolved = str(exe.resolve())
            return {'path': resolved, 'launcher': resolved, 'command': None, 'env': {}}
    return None


def _which(name, path):
    if not path:
        return None
    if os.name == 'nt':
        for candidate in (name + '.cmd', name + '.exe', name):
            hit = shutil.which(candidate, path=path)
            if hit:
                return hit
        for directory in path.split(os.pathsep):
            if directory and Path(directory).is_absolute() and (Path(directory) / name).is_file():
                return str(Path(directory) / name)
        return None
    return shutil.which(name, path=path)


def command_line(runtime, config):
    """Full argv for ``dsh --profile acp``; ``command`` from discovery wins when present."""
    profile = str(config.get('acp_profile') or 'acp')
    extra = [str(item) for item in (config.get('acp_args') or [])]
    base = runtime.get('command')
    if base:
        return [*base, '--profile', profile, *extra]
    path = runtime['path']
    if os.name == 'nt' and path.lower().endswith(('.cmd', '.bat')):
        return ['cmd', '/c', path, '--profile', profile, *extra]
    return [path, '--profile', profile, *extra]


def discover_dsh(config, environment=None, search_path=None, install_roots=None):
    """Return (public discovery metadata, private runtime descriptor or None)."""
    environment = os.environ if environment is None else environment
    path = environment.get('PATH', '') if search_path is None else search_path
    path = os.pathsep.join(part for part in path.split(os.pathsep) if part and Path(part).is_absolute())
    roots = [Path(item) for item in install_roots] if install_roots is not None else desktop_installations()

    selected, source, reason = None, 'none', 'executable_not_found'
    configured = config.get('acp_bin', config.get('dsh_bin'))
    if configured is not None:
        source = 'configured'
        invalid = (not isinstance(configured, str) or not configured or len(configured) > 4096
                   or any(ord(c) < 32 for c in configured))
        if invalid:
            reason = 'invalid_executable_configuration'
        elif not Path(configured).is_absolute():
            reason = 'configured_path_must_be_absolute'
        else:
            hit = _executable(configured)
            selected = {'path': hit, 'launcher': hit, 'command': None, 'env': {}} if hit else None
            reason = None if hit else 'configured_executable_unavailable'
    if selected is None and reason != 'invalid_executable_configuration' and configured is None:
        for key in ENVIRONMENT_KEYS:
            value = environment.get(key)
            if not value:
                continue
            hit = _executable(value)
            if hit:
                selected, source, reason = {'path': hit, 'launcher': hit, 'command': None, 'env': {}}, 'environment', None
                break
            source, reason = 'environment', 'configured_executable_unavailable'
    if selected is None and configured is None:
        for root in roots:
            selected = _from_root(root)
            if selected:
                source, reason = 'desktop_install', None
                break
    if selected is None and configured is None and source != 'environment':
        hit = _which('dsh', path)
        found = _executable(hit) if hit else None
        if found:
            selected, source, reason = {'path': found, 'launcher': found, 'command': None, 'env': {}}, 'path', None
        elif source != 'environment':
            reason = 'executable_not_found'
    return ({'schema': 'ic.ai.dsh-discovery.v1',
             'dsh': {'executable_found': selected is not None, 'source': source, 'reason': reason,
                     'profile': str(config.get('acp_profile') or 'acp'), 'transport': 'acp-stdio',
                     'launcher': selected['launcher'] if selected else None,
                     'install_roots': [str(root) for root in roots]},
             'side_effects': {'process_started': False, 'model_started': False},
             'automatic_retry': False}, selected)


def process_environment(runtime, base=None):
    environment = dict(os.environ if base is None else base)
    environment.update(runtime.get('env') or {})
    environment.setdefault('PYTHONUTF8', '1')
    return environment


def mcp_servers(config, python=None):
    """ACP ``mcpServers`` entries: explicit configuration only, absolute paths enforced.

    The harness validates these itself (absolute ``command``, ordered ``env``).
    Returning an empty list is the honest default: no tool server, no circuit
    access. A Claude/Codex-style ``mcp_connection`` profile is the supported key.
    """
    profile = config.get('mcp_connection')
    if not profile:
        return []
    if not isinstance(profile, dict) or set(profile) not in ({'python', 'server', 'config'},
                                                           {'python', 'server', 'settings'}):
        return []
    for value in profile.values():
        if (not isinstance(value, str) or not value or len(value) > 4096
                or any(ord(c) < 32 for c in value) or not Path(value).is_absolute() or not Path(value).is_file()):
            return []
    option = 'config' if 'config' in profile else 'settings'
    command = python or profile['python']
    return [{'name': 'ic-workbench', 'command': command,
             'args': ['-B', profile['server'], '--' + option, profile[option]], 'env': []}]


def default_python():
    return sys.executable
