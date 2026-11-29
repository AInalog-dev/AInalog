"""GUI-editable agent settings for the local workbench.

The web workbench can only rewrite its own AI client configuration: the JSON file
named by ``ai_client_config`` in the gateway configuration (or ``config/ai.local.json``
when nothing is configured yet). Everything here validates what the browser asked
for, writes it atomically with owner-only permissions, and reports what *would* be
started. A probe never sends a model message, so success means "transport and
session handshake worked", not "the model answered".

Agent kinds stay data, not branches: adding a supported agent is one catalog entry
plus an adapter that can speak its protocol. Antigravity is listed as unsupported
because this version has no adapter for it.
"""
import json
import os
import re
import stat
import tempfile
from pathlib import Path

SCHEMA = 'circuitgit.agent-settings.v1'
PROBE_SCHEMA = 'ic.ai.agent-probe.v1'
BACKENDS = ('codex', 'acp')
DEFAULT_CLIENT_NAME = 'ai.local.json'
PROFILE = re.compile(r'[A-Za-z0-9._-]{1,64}\Z')
ARGUMENT = re.compile(r'[^\r\n\0]{1,200}\Z')

CATALOG = (
    {'kind': 'codex', 'label': 'Codex（app-server）', 'backend': 'codex', 'supported': True,
     'executable': 'codex_bin', 'discovery': 'auto',
     'summary': '工作台自带适配器：启动 codex app-server，经 stdio 对话与调用工具。'},
    {'kind': 'dsh', 'label': 'DeepSeek Harness（ACP）', 'backend': 'acp', 'supported': True,
     'executable': 'acp_bin', 'discovery': 'auto',
     'summary': '本机安装的 DeepSeek Harness 以 ACP stdio 启动；留空则自动查找安装目录。'},
    {'kind': 'acp', 'label': '其他 ACP agent（自定义命令）', 'backend': 'acp', 'supported': True,
     'executable': 'acp_bin', 'discovery': 'manual',
     'summary': '任何实现 Agent Client Protocol 的本地命令；需要填写可执行文件并给出 profile。'},
    {'kind': 'antigravity', 'label': 'Antigravity', 'backend': None, 'supported': False,
     'executable': None, 'discovery': 'none',
     'summary': '本版没有 Antigravity 适配器。',
     'reason': 'Antigravity 目前既没有内置适配器，也没有确认的 ACP 入口；先按“其他 ACP agent”验证。'},
)


def catalog():
    """Display-safe list of agent kinds; unsupported ones carry a reason."""
    return [{key: item[key] for key in ('kind', 'label', 'backend', 'supported', 'executable', 'discovery', 'summary')}
            | ({'reason': item['reason']} if item.get('reason') else {})
            for item in CATALOG]


def _kind(kind):
    for item in CATALOG:
        if item['kind'] == kind:
            return item
    return None


def _paths(value, name):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(name + ' must be a non-empty string')
    if len(value) > 4096 or '\0' in value:
        raise ValueError(name + ' is not a usable path')
    path = Path(value).expanduser()
    if not path.is_absolute():
        raise ValueError(name + ' must be an absolute path')
    return path


def executable(value, name):
    """A configured program must already exist; discovery never guesses a replacement."""
    path = _paths(value, name)
    if not path.is_file():
        raise ValueError(name + ' does not exist: ' + str(path))
    return path


def mcp_connection(value):
    """Accept only the three documented shapes; a partial triple would silently disable tools."""
    if value is None or value == {}:
        return None
    if not isinstance(value, dict):
        raise ValueError('mcp_connection must be an object or null')
    shape = set(value)
    if shape not in ({'python', 'server', 'config'}, {'python', 'server', 'settings'}):
        raise ValueError('mcp_connection needs python, server and one of config/settings')
    python = executable(value['python'], 'mcp_connection.python')
    server = executable(value['server'], 'mcp_connection.server')
    key = 'config' if 'config' in value else 'settings'
    extra = executable(value[key], 'mcp_connection.' + key)
    return {'python': str(python), 'server': str(server), key: str(extra)}


def normalize(body):
    """Validate browser input into the client-config keys this workbench understands."""
    if not isinstance(body, dict):
        raise ValueError('agent settings must be an object')
    unknown = set(body) - {'kind', 'codex_bin', 'acp_bin', 'acp_profile', 'acp_args', 'mcp_connection'}
    if unknown:
        raise ValueError('unexpected agent settings: ' + ', '.join(sorted(unknown)))
    kind = body.get('kind', 'codex')
    entry = _kind(kind)
    if entry is None:
        raise ValueError('unknown agent kind: ' + str(kind))
    if not entry['supported']:
        raise ValueError(entry.get('reason') or 'unsupported agent kind')
    values = {'agent_kind': kind, 'agent_backend': entry['backend']}
    if entry['backend'] == 'codex':
        if body.get('acp_bin') or body.get('acp_args'):
            raise ValueError('ACP fields are not accepted for the Codex backend')
        if body.get('codex_bin'):
            values['codex_bin'] = str(executable(body['codex_bin'], 'codex_bin'))
        profile = body.get('acp_profile')
        if profile is not None and profile != '':
            raise ValueError('ACP profile is not accepted for the Codex backend')
    else:
        if body.get('codex_bin'):
            raise ValueError('codex_bin is not accepted for an ACP backend')
        if kind == 'acp' and not body.get('acp_bin'):
            raise ValueError('acp_bin is required for a custom ACP agent')
        if body.get('acp_bin'):
            values['acp_bin'] = str(executable(body['acp_bin'], 'acp_bin'))
        profile = body.get('acp_profile') or 'acp'
        if not isinstance(profile, str) or not PROFILE.match(profile):
            raise ValueError('acp_profile must be 1..64 letters, digits, dot, dash or underscore')
        values['acp_profile'] = profile
        arguments = body.get('acp_args') or []
        if not isinstance(arguments, list) or len(arguments) > 16 or not all(isinstance(a, str) and ARGUMENT.match(a) for a in arguments):
            raise ValueError('acp_args accepts at most 16 single-line strings')
        values['acp_args'] = list(arguments)
    connection = mcp_connection(body.get('mcp_connection'))
    if connection is not None:
        values['mcp_connection'] = connection
    return values


def client_path(gateway_config_path, cfg):
    """The one file the workbench may rewrite for agent settings.

    ``ai_client_config`` is resolved against the gateway's working directory, which is
    what ``icwb.service.load_config`` does when the gateway starts it, so both readers
    agree on the file.
    """
    raw = cfg.get('ai_client_config')
    if raw:
        path = Path(raw).expanduser()
        if not path.is_absolute():
            path = Path.cwd() / path
        return path.resolve()
    return (Path(gateway_config_path).resolve().parent / DEFAULT_CLIENT_NAME).resolve()


def _display(path, base):
    try:
        return str(Path(path).resolve().relative_to(base))
    except ValueError:
        return str(path)


def _cwd():
    return Path.cwd().resolve()


def _options(session):
    """Flatten ACP select options (its groups nest one more level) for a plain chooser."""
    result = []
    for option in session.get('configOptions') or []:
        if not isinstance(option, dict):
            continue
        choices = []
        for entry in option.get('options') or []:
            if not isinstance(entry, dict):
                continue
            items = entry.get('options') if isinstance(entry.get('options'), list) else [entry]
            for item in items:
                if isinstance(item, dict) and isinstance(item.get('value'), str):
                    choices.append({'group': entry.get('group') or entry.get('name'),
                                    'value': item['value'], 'label': item.get('name') or item['value']})
        result.append({'id': option.get('id'), 'name': option.get('name'), 'type': option.get('type'),
                       'current': option.get('currentValue'), 'choices': choices[:40]})
    return result[:8]


def _read_json(path):
    if not path.is_file():
        return {}
    data = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(data, dict):
        raise ValueError('existing configuration at ' + str(path) + ' is not an object')
    return data


def _write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.is_file():
        keep = path.with_name(path.name + '.bak')
        keep.write_bytes(path.read_bytes())
    handle, name = tempfile.mkstemp(dir=str(path.parent), prefix=path.name + '.', suffix='.tmp')
    try:
        with os.fdopen(handle, 'w', encoding='utf-8') as stream:
            json.dump(data, stream, indent=2, ensure_ascii=False)
            stream.write('\n')
        os.chmod(name, stat.S_IRUSR | stat.S_IWUSR)
        os.replace(name, path)
    except BaseException:
        Path(name).unlink(missing_ok=True)
        raise


def read(gateway_config_path, cfg):
    """Current settings for the dialog; never returns the mutation token or credentials."""
    base = Path(gateway_config_path).resolve().parent
    path = client_path(gateway_config_path, cfg)
    configured = path.is_file()
    data = _read_json(path) if configured else {}
    backend = data.get('agent_backend') if data.get('agent_backend') in BACKENDS else 'codex'
    kind = data.get('agent_kind') if data.get('agent_kind') in {item['kind'] for item in CATALOG} else ('codex' if backend == 'codex' else 'acp')
    agent = {'kind': kind, 'backend': backend}
    for key in ('codex_bin', 'acp_bin', 'acp_profile', 'acp_args', 'mcp_connection'):
        if data.get(key) is not None:
            agent[key] = data[key]
    return {'schema': SCHEMA, 'client_config': _display(path, _cwd()), 'configured': configured,
            'active': bool(cfg.get('ai_client_config')),
            'agent': agent, 'catalog': catalog(),
            'notes': ['保存后立即切换到新 agent；已打开的对话会被关闭。',
                      '文件写入 config/ 下的本地配置，不进入版本库。']}


def write(gateway_config_path, cfg, body, gateway_url):
    """Persist validated settings and point the gateway configuration at that file."""
    values = normalize(body)
    path = client_path(gateway_config_path, cfg)
    existing = _read_json(path)
    document = {**existing,
                'gateway_url': existing.get('gateway_url') or gateway_url,
                'state_dir': existing.get('state_dir') or str(Path(cfg['runtime_root']).resolve() / 'ai-state'),
                'timeout_seconds': existing.get('timeout_seconds') or 30,
                **values}
    if values['agent_backend'] == 'codex':
        for key in ('acp_bin', 'acp_profile', 'acp_args'):
            document.pop(key, None)
    else:
        document.pop('codex_bin', None)
    _write_json(path, document)
    base = Path(gateway_config_path).resolve()
    gateway = _read_json(base)
    if gateway.get('ai_client_config') != _display(path, _cwd()):
        gateway['ai_client_config'] = _display(path, _cwd())
        _write_json(base, gateway)
    return path


def probe(body, gateway_config_path, cfg, timeout=25):
    """Start the configured agent long enough to read its identity; no model message is sent."""
    values = normalize(body)
    if values['agent_backend'] == 'codex':
        return _probe_codex(values, cfg, timeout)
    return _probe_acp(values, cfg, gateway_config_path, timeout)


def _adapter():
    import sys
    root = Path(__file__).resolve().parents[2]
    if str(root / 'tools' / 'ai') not in sys.path:
        sys.path.insert(0, str(root / 'tools' / 'ai'))
    from icwb import acp, connection_metadata, dsh
    return acp, connection_metadata, dsh


def _result(**fields):
    return {'schema': PROBE_SCHEMA, 'automatic_retry': False,
            'side_effects': {'model_started': False}, **fields}


def _probe_codex(values, cfg, timeout):
    _, connection_metadata, _ = _adapter()
    settings = {'gateway_url': cfg.get('gateway_url')}
    chosen = values.get('codex_bin') or cfg.get('codex_bin')
    if chosen:
        settings['codex_bin'] = chosen
    metadata, program = connection_metadata.discover_runtime(settings)
    codex = metadata['codex']
    if program is None:
        return _result(status='missing', transport='app-server', agent=None,
                       reason=codex.get('reason') or 'executable_not_found', executable=None,
                       details={'source': codex.get('source'), 'tool_protocol': codex.get('tool_protocol')})
    version = None
    try:
        import subprocess
        out = subprocess.run([str(program), '--version'], capture_output=True, text=True,
                             timeout=min(timeout, 10), encoding='utf-8', errors='replace')
        version = (out.stdout or out.stderr or '').strip().splitlines()[:1]
        version = version[0][:120] if version else None
    except Exception:
        version = None
    return _result(status='ready', transport='app-server',
                   agent={'name': 'codex', 'version': version},
                   executable=str(program), details={'source': codex.get('source'),
                                                     'tool_protocol': codex.get('tool_protocol'),
                                                     'inference_verified': False})


def _probe_acp(values, cfg, gateway_config_path, timeout):
    acp, _, dsh = _adapter()
    settings = {key: values[key] for key in ('acp_bin', 'acp_profile', 'acp_args') if key in values}
    if values.get('mcp_connection'):
        settings['mcp_connection'] = values['mcp_connection']
    metadata, runtime = dsh.discover_dsh(settings)
    found = metadata['dsh']
    if runtime is None:
        return _result(status='missing', transport='acp-stdio', agent=None,
                       reason=found.get('reason') or 'executable_not_found', executable=None,
                       details={'source': found.get('source'), 'install_roots': found.get('install_roots')})
    scratch = Path(cfg['runtime_root']).resolve() / 'agent-probe'
    scratch.mkdir(parents=True, exist_ok=True)
    transport = None
    try:
        transport = acp.AcpTransport(dsh.command_line(runtime, settings), str(scratch), lambda message: None,
                                     env=dsh.process_environment(runtime),
                                     timeout=max(5, min(int(timeout), 60)))
        agent = transport.call('initialize', {'protocolVersion': 1,
              'clientInfo': {'name': 'circuitgit-workbench', 'version': '0.4.1'},
              'clientCapabilities': {'fs': {'readTextFile': False, 'writeTextFile': False}, 'terminal': False}})
        session = transport.call('session/new', {'cwd': str(scratch), 'mcpServers': []})
        return _result(status='ready', transport=found.get('transport') or 'acp-stdio',
                       agent={'name': (agent.get('agentInfo') or {}).get('name'),
                              'version': (agent.get('agentInfo') or {}).get('version'),
                              'protocolVersion': agent.get('protocolVersion')},
                       executable=str(Path(found.get('launcher') or '')),
                       details={'source': found.get('source'), 'config_options': _options(session),
                                'session_capabilities': sorted((agent.get('agentCapabilities') or {}).get('sessionCapabilities') or {}),
                                'inference_verified': False})
    except Exception as error:
        return _result(status='failed', transport=found.get('transport') or 'acp-stdio', agent=None,
                       reason=str(error)[:240], executable=str(Path(found.get('launcher') or '')),
                       details={'source': found.get('source')})
    finally:
        if transport is not None:
            transport.close()
