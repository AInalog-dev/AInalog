"""Persistent local Streamable HTTP MCP gateway, `circuitgit_open_ui`, and per-Agent MCP config installer.

Zero third-party dependencies (stdlib only, Python 3.9+, macOS/Linux/Windows).
Allows CircuitGit users to choose either:
- **ACP mode** (`ACP · 网页对话` — chat directly inside CircuitGit Web UI), OR
- **MCP mode** (`MCP · 接入原客户端` — connect Cursor, Claude Code, Codex, Gemini/Antigravity,
  DeepSeek Harness, OpenCode, or Kimi Code directly to CircuitGit's live `/mcp` gateway and
  open CircuitGit's browser/preview UI on demand via `circuitgit_open_ui`).
"""

from __future__ import annotations

import copy
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
from urllib.parse import quote
import webbrowser

from platform_compat import IS_WINDOWS, chmod_private, detached_popen_kwargs


MCP_SERVER_NAME = 'circuitgit'
MCP_TOKEN_FILENAME = 'mcp.token'
MAX_RESULT_BYTES = 262144
SERVER_VERSION = '0.4.1'

_CODEX_BEGIN = '# --- circuitgit-mcp-begin ---'
_CODEX_END = '# --- circuitgit-mcp-end ---'

_KIND_ALIASES = {
    'deepseek': 'dsh',
    'deepseek-harness': 'dsh',
    'antigravity': 'gemini',
    'claude-code': 'claude',
    'kimi-code': 'kimi',
}

_DESKTOP_APPS: dict[str, tuple[str, str]] = {
    'cursor': ('Cursor', '/Applications/Cursor.app'),
    'dsh': ('DeepSeek Harness', '/Applications/DeepSeek Harness.app'),
    'kimi': ('Kimi', '/Applications/Kimi.app'),
}

MCP_STARTER_PROMPT = (
    '请调用 circuitgit_open_ui 工具打开 ChipDock 工作台界面，在回复中给出返回的可点击链接'
    '（在 DeepSeek Harness / Cursor 等桌面客户端中点击或预览即可直接在内置浏览器侧边栏打开），'
    '并调用 ic_projects 读取当前电路项目与分支状态。'
)


def canonical_backend(backend_id: str | None) -> str:
    raw = str(backend_id or '').strip().lower()
    return _KIND_ALIASES.get(raw, raw)


def ensure_mcp_token(runtime_root: str | Path) -> tuple[str, Path]:
    """Load or create a persistent owner-private bearer token for `/mcp`."""
    root = Path(runtime_root).expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    token_path = root / MCP_TOKEN_FILENAME
    if token_path.is_symlink():
        raise ValueError('MCP token file cannot be a symbolic link.')
    if token_path.is_file():
        existing = token_path.read_text(encoding='utf-8').strip()
        if len(existing) >= 24 and all(33 <= ord(c) <= 126 for c in existing):
            chmod_private(token_path, 0o600)
            return existing, token_path
    fresh = 'cgmcp_' + secrets.token_urlsafe(32)
    tmp = token_path.with_suffix('.tmp')
    tmp.write_text(fresh + '\n', encoding='utf-8')
    chmod_private(tmp, 0o600)
    os.replace(tmp, token_path)
    chmod_private(token_path, 0o600)
    return fresh, token_path


def build_ui_url(base_url: str, *, project_id: str | None = None) -> str:
    clean_base = str(base_url or 'http://127.0.0.1:8766').rstrip('/')
    if not clean_base.startswith(('http://', 'https://')):
        raise ValueError('ChipDock UI base URL must start with http:// or https://')
    if project_id:
        clean_pid = str(project_id).strip()
        if not re.fullmatch(r'[A-Za-z0-9:._/-]{1,180}', clean_pid):
            raise ValueError('Invalid project_id for circuitgit_open_ui.')
        return f'{clean_base}/?project={quote(clean_pid, safe=":/._-")}'
    return f'{clean_base}/'


def _open_system_browser(url: str) -> bool:
    """Open an HTTP(S) URL in the real OS browser, bypassing hijacked IDE `BROWSER` env vars."""
    target = str(url or '').strip()
    if not target.startswith(('http://', 'https://')):
        raise ValueError('Refusing to open non-HTTP(S) URL in browser.')
    if sys.platform == 'darwin':
        open_bin = '/usr/bin/open' if Path('/usr/bin/open').is_file() else (shutil.which('open') or '')
        if open_bin:
            proc = subprocess.Popen(
                [open_bin, target],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                **detached_popen_kwargs(),
            )
            try:
                return proc.wait(timeout=3.0) == 0
            except subprocess.TimeoutExpired:
                return True
    elif sys.platform == 'win32':
        startfile = getattr(os, 'startfile', None)
        if callable(startfile):
            startfile(target)
            return True
    else:
        xdg = shutil.which('xdg-open')
        if xdg and (os.environ.get('DISPLAY') or os.environ.get('WAYLAND_DISPLAY')):
            subprocess.Popen(
                [xdg, target],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                **detached_popen_kwargs(),
            )
            return True
    return bool(webbrowser.open(target, new=2))


def open_circuitgit_ui(
    base_url: str,
    *,
    project_id: str | None = None,
    open_browser: bool = True,
    browser_opener=None,
) -> dict:
    """Build exact CircuitGit Web UI URL and optionally open it in the real OS browser."""
    url = build_ui_url(base_url, project_id=project_id)
    opened = False
    open_error = None
    if open_browser:
        opener = browser_opener or _open_system_browser
        try:
            opened = bool(opener(url))
        except Exception as exc:
            open_error = str(exc)
    markdown_link = f'[🌐 在内置浏览器 / 浏览器中打开 ChipDock 工作台]({url})'
    return {
        'ok': True,
        'url': url,
        'project_id': str(project_id).strip() if project_id else None,
        'browser_opened': opened,
        'browser_error': open_error,
        'markdown_link': markdown_link,
        'host_preview_instruction': (
            f'ChipDock Web UI is live at {url}. '
            '1) If this Agent client has a built-in Browser / Preview tool (e.g. Cursor, VS Code, T3 Code, Antigravity), '
            'call that tool to open this URL directly inside the built-in preview pane. '
            f'2) ALWAYS include the clickable Markdown link `{markdown_link}` prominently in your reply — '
            'in desktop clients such as DeepSeek Harness (which opens chat HTTP links in its right-sidebar built-in Browser by default), '
            'clicking that link opens ChipDock side-by-side inside the app immediately.'
        ),
    }


def mcp_tool_definitions() -> list[dict]:
    """Read-only & UI sync tool catalog exposed directly over `/mcp`."""
    return [
        {
            'name': 'circuitgit_open_ui',
            'description': (
                'Return the exact local ChipDock Web UI URL and clickable Markdown link (optionally focused on a project_id), '
                'and launch it in the OS browser when open_browser is true (default). Always display the returned markdown_link '
                'in your reply (desktop hosts like DeepSeek Harness open chat HTTP links directly in their right-sidebar built-in browser), '
                'and open it inside the built-in preview pane if your host supports one.'
            ),
            'inputSchema': {
                'type': 'object',
                'properties': {
                    'project_id': {'type': 'string', 'description': 'Optional project id to focus.'},
                    'open_browser': {'type': 'boolean', 'description': 'Launch OS browser (default true).'},
                },
                'additionalProperties': False,
            },
        },
        {
            'name': 'ic_projects',
            'description': 'List registered ChipDock projects, configurations, runtime branch, and current source commits.',
            'inputSchema': {'type': 'object', 'properties': {}, 'additionalProperties': False},
        },
        {
            'name': 'ic_read',
            'description': 'Read an authoritative circuit source file with exact commit, SHA-256, and geometry summary.',
            'inputSchema': {
                'type': 'object',
                'properties': {
                    'project_id': {'type': 'string', 'minLength': 1, 'maxLength': 180},
                    'path': {'type': 'string'},
                },
                'required': ['project_id'],
                'additionalProperties': False,
            },
        },
        {
            'name': 'ic_diff_preview',
            'description': 'Preview unified diff and validate compiled includes without mutating Git or committing.',
            'inputSchema': {
                'type': 'object',
                'properties': {
                    'base_commit': {'type': 'string', 'pattern': '^[a-f0-9]{40}$'},
                    'changes': {
                        'type': 'array',
                        'minItems': 1,
                        'maxItems': 20,
                        'items': {
                            'type': 'object',
                            'properties': {
                                'path': {'type': 'string'},
                                'content': {'type': 'string'},
                                'sha256': {'type': 'string', 'pattern': '^[a-f0-9]{64}$'},
                            },
                            'required': ['path', 'content', 'sha256'],
                            'additionalProperties': False,
                        },
                    },
                },
                'required': ['base_commit', 'changes'],
                'additionalProperties': False,
            },
        },
        {
            'name': 'ic_jobs',
            'description': 'List persisted ChipDock simulation jobs and their current states.',
            'inputSchema': {'type': 'object', 'properties': {}, 'additionalProperties': False},
        },
        {
            'name': 'ic_job_results',
            'description': 'Read persisted simulation job results, metrics, and waveform catalog for one run_id.',
            'inputSchema': {
                'type': 'object',
                'properties': {'run_id': {'type': 'string', 'minLength': 1, 'maxLength': 180}},
                'required': ['run_id'],
                'additionalProperties': False,
            },
        },
        {
            'name': 'ic_library_catalog',
            'description': 'Read ChipDock circuit libraries, cells, and branch metadata (read-only).',
            'inputSchema': {'type': 'object', 'properties': {}, 'additionalProperties': False},
        },
        {
            'name': 'ic_library_read',
            'description': 'Run one read-only ChipDock library query operation (catalog, inspect, read_file, branches, history, diff).',
            'inputSchema': {
                'type': 'object',
                'properties': {
                    'operation': {'type': 'string'},
                    'args': {'type': 'object'},
                },
                'required': ['operation'],
                'additionalProperties': False,
            },
        },
        {
            'name': 'ic_spiceowl_status',
            'description': 'Inspect the embedded SpiceOwl bridge and read-only simulation store availability.',
            'inputSchema': {'type': 'object', 'properties': {}, 'additionalProperties': False},
        },
        {
            'name': 'ic_spiceowl_direct_read',
            'description': (
                'Read live local state from the embedded SpiceOwl simulation engine through ChipDock '
                '(hosts, runs, run_detail, batch_list, batch_detail, watch_script, watch_events, scope_reports, '
                'waveform_index, waveform_measure, skills). Read-only; never starts a second Agent or implicit SSH.'
            ),
            'inputSchema': {
                'type': 'object',
                'properties': {
                    'operation': {'type': 'string', 'minLength': 1, 'maxLength': 64},
                    'arguments': {'type': 'object'},
                },
                'required': ['operation'],
                'additionalProperties': False,
            },
        },
        {
            'name': 'ic_spiceowl_direct_control',
            'description': (
                'Run safe non-destructive embedded SpiceOwl operations via CircuitGit MCP '
                '(instant_report, save_ai_report, instant_scope_report, save_scope_report, '
                'test_watch_script, run_status, sync_circuit). '
                'Operations that mutate remote runs or Night Watch config still require interactive approval in CircuitGit Studio.'
            ),
            'inputSchema': {
                'type': 'object',
                'properties': {
                    'operation': {
                        'type': 'string',
                        'enum': [
                            'instant_report',
                            'save_ai_report',
                            'instant_scope_report',
                            'save_scope_report',
                            'test_watch_script',
                            'run_status',
                            'sync_circuit',
                        ],
                    },
                    'arguments': {'type': 'object'},
                },
                'required': ['operation'],
                'additionalProperties': False,
            },
        },
        {
            'name': 'ic_codesign_sync',
            'description': (
                'Push a real-time AI co-design step update directly into the live ChipDock Web UI '
                '(schematic highlight, simulation config update, run status, waveform focus, or step note) '
                'so the human engineer immediately sees every step AI is taking.'
            ),
            'inputSchema': {
                'type': 'object',
                'properties': {
                    'kind': {
                        'type': 'string',
                        'enum': ['schematic_edit', 'sim_config_edit', 'sim_run_start', 'sim_run_done', 'waveform_focus', 'step_note'],
                    },
                    'title': {'type': 'string', 'minLength': 1, 'maxLength': 240},
                    'project_id': {'type': 'string'},
                    'file_path': {'type': 'string'},
                    'changes': {'type': 'array', 'items': {'type': 'object'}},
                    'sim': {'type': 'object'},
                    'waveforms': {'type': 'object'},
                    'step': {'type': 'object'},
                },
                'required': ['kind', 'title'],
                'additionalProperties': False,
            },
        },
    ]


_SAFE_MCP_SPICEOWL_CONTROL_OPS = frozenset({
    'instant_report',
    'save_ai_report',
    'instant_scope_report',
    'save_scope_report',
    'test_watch_script',
    'run_status',
    'sync_circuit',
})


def dispatch_workbench_mcp_tool(app, name: str, args: dict, *, ui_base_url: str, browser_opener=None):
    """Execute one read-only/UI CircuitGit tool directly against the live Application instance."""
    if name == 'circuitgit_open_ui':
        return open_circuitgit_ui(
            ui_base_url,
            project_id=args.get('project_id'),
            open_browser=bool(args.get('open_browser', True)),
            browser_opener=browser_opener,
        )
    if name == 'ic_projects':
        if hasattr(app.workspace, 'describe'):
            return app.workspace.describe()
        return app.workspace.list_projects()
    if name == 'ic_read':
        pid = args.get('project_id')
        if not isinstance(pid, str) or not pid.strip():
            raise ValueError('project_id is required')
        pid = pid.strip()
        path = args.get('path')
        req_path = path.strip() if isinstance(path, str) and path.strip() else None
        if hasattr(app.workspace, 'file'):
            proj_meta = None
            if hasattr(app.workspace, 'describe'):
                desc = app.workspace.describe()
                for row in (desc.get('projects') or []):
                    if isinstance(row, dict) and row.get('id') == pid:
                        proj_meta = row
                        break
            if proj_meta is None and hasattr(app.workspace, 'projects') and isinstance(app.workspace.projects, dict):
                raw_proj = app.workspace.projects.get(pid)
                if isinstance(raw_proj, dict):
                    proj_meta = {'id': raw_proj.get('id', pid), 'name': raw_proj.get('name', pid), 'source_path': raw_proj.get('source_path')}
            if proj_meta is None:
                raise FileNotFoundError(f'Unknown project: {pid}')
            target_path = req_path or proj_meta.get('source_path')
            if not isinstance(target_path, str) or not target_path:
                raise ValueError(f'No source_path configured for project: {pid}')
            file_data = app.workspace.file(target_path)
            return {
                'project': proj_meta,
                'file': file_data,
                'geometry': {'available': bool(getattr(app, 'geometry', None))},
            }
        data = app.workspace.read_file(pid, req_path)
        return {
            'project': data.get('project'),
            'file': data.get('file'),
            'geometry': {'available': bool(data.get('geometry'))},
        }
    if name == 'ic_diff_preview':
        return app.workspace.preview(args['base_commit'], args['changes'])
    if name == 'ic_jobs':
        runs = app.runner.list() if hasattr(app.runner, 'list') else app.runner.list_runs()
        rows = [app.public_job(r) for r in runs]
        return {'jobs': rows}
    if name == 'ic_job_results':
        rid = args.get('run_id')
        if not isinstance(rid, str) or not rid.strip():
            raise ValueError('run_id is required')
        rec = app.runner.read(rid)
        return app.results(rec)
    if name == 'ic_library_catalog':
        lib = getattr(app, 'library', None)
        if lib is None:
            return {'available': False, 'libraries': [], 'message': 'Circuit library workflow is not enabled in this workspace.'}
        return lib.dispatch('catalog', {})
    if name == 'ic_library_read':
        lib = getattr(app, 'library', None)
        if lib is None:
            raise ValueError('Circuit library workflow is not enabled in this workspace.')
        op = str(args.get('operation') or '').strip()
        if op not in lib.READ_OPERATIONS:
            raise ValueError(f'Unsupported read-only library operation: {op}')
        return lib.dispatch(op, args.get('args') if isinstance(args.get('args'), dict) else {})
    if name == 'ic_spiceowl_status':
        embed = getattr(app, 'spiceowl_embed', None)
        reads = getattr(app, 'spiceowl_reads', None)
        return {
            'embed_available': bool(embed and embed.available),
            'embed_status': embed.status(parent_origin=ui_base_url) if (embed and embed.available) else None,
            'readonly_enabled': bool(reads and reads.enabled),
        }
    if name == 'ic_spiceowl_direct_read':
        embed = getattr(app, 'spiceowl_embed', None)
        if not (embed and embed.available):
            raise ValueError('Embedded SpiceOwl engine is not available in this workspace.')
        op = str(args.get('operation') or '').strip()
        if not op:
            raise ValueError('operation is required')
        op_args = args.get('arguments') if isinstance(args.get('arguments'), dict) else {}
        return embed.direct_read(op, op_args)
    if name == 'ic_spiceowl_direct_control':
        embed = getattr(app, 'spiceowl_embed', None)
        if not (embed and embed.available):
            raise ValueError('Embedded SpiceOwl engine is not available in this workspace.')
        op = str(args.get('operation') or '').strip()
        if op not in _SAFE_MCP_SPICEOWL_CONTROL_OPS:
            raise ValueError(
                f'Operation {op!r} requires manual approval inside CircuitGit Studio and is not allowed on headless /mcp.'
            )
        op_args = args.get('arguments') if isinstance(args.get('arguments'), dict) else {}
        res = embed.direct_control(op, op_args)
        bus = getattr(app, 'live_events', None)
        if bus is not None and op in ('sync_circuit', 'instant_report', 'save_ai_report'):
            try:
                bus.publish(
                    'sim_config_edit' if op == 'sync_circuit' else 'step_note',
                    title=f'MCP SpiceOwl · {op}',
                    actor='ai',
                    sim={'backend': 'spiceowl', 'operation': op},
                )
            except Exception:
                pass
        return res
    if name == 'ic_codesign_sync':
        bus = getattr(app, 'live_events', None)
        if bus is None:
            raise ValueError('Live workspace event bus is not active in this gateway.')
        return bus.publish(
            args.get('kind', 'step_note'),
            title=args.get('title', ''),
            actor='ai',
            project_id=args.get('project_id'),
            file_path=args.get('file_path'),
            changes=args.get('changes'),
            sim=args.get('sim'),
            waveforms=args.get('waveforms'),
            step=args.get('step'),
        )
    raise ValueError(f'Unknown CircuitGit MCP tool: {name}')


def dispatch_streamable_mcp_request(
    body: dict,
    *,
    app,
    ui_base_url: str,
    browser_opener=None,
) -> tuple[int, dict | None]:
    """Handle one Streamable HTTP MCP JSON-RPC 2.0 request."""
    if not isinstance(body, dict):
        return 400, {'jsonrpc': '2.0', 'id': None, 'error': {'code': -32600, 'message': 'Invalid JSON-RPC request'}}
    method = body.get('method')
    rid = body.get('id')
    params = body.get('params') if isinstance(body.get('params'), dict) else {}

    if rid is None:
        return 202, None

    if method == 'initialize':
        proto = params.get('protocolVersion') if isinstance(params.get('protocolVersion'), str) else '2025-03-26'
        return 200, {
            'jsonrpc': '2.0',
            'id': rid,
            'result': {
                'protocolVersion': proto,
                'capabilities': {'tools': {'listChanged': False}},
                'serverInfo': {'name': MCP_SERVER_NAME, 'version': SERVER_VERSION},
                'instructions': (
                    'CircuitGit local workbench MCP server. '
                    'Use `circuitgit_open_ui` whenever the user asks to view CircuitGit schematics, waveforms, or project UI '
                    '(and always include the returned clickable Markdown link in your reply). '
                    'Tools here are read-only / preview-only and never bypass manual Git or simulation approvals.'
                ),
            },
        }

    if method == 'ping':
        return 200, {'jsonrpc': '2.0', 'id': rid, 'result': {}}

    if method == 'tools/list':
        return 200, {'jsonrpc': '2.0', 'id': rid, 'result': {'tools': mcp_tool_definitions()}}

    if method == 'resources/list':
        return 200, {'jsonrpc': '2.0', 'id': rid, 'result': {'resources': []}}

    if method == 'prompts/list':
        return 200, {'jsonrpc': '2.0', 'id': rid, 'result': {'prompts': []}}

    if method == 'tools/call':
        tname = params.get('name')
        targs = params.get('arguments')
        if targs is None:
            targs = {}
        if not isinstance(tname, str) or not tname.strip() or not isinstance(targs, dict):
            return 200, {'jsonrpc': '2.0', 'id': rid, 'error': {'code': -32602, 'message': 'Invalid tools/call arguments'}}
        name = tname.strip()
        known = {row['name'] for row in mcp_tool_definitions()}
        if name not in known:
            return 200, {
                'jsonrpc': '2.0',
                'id': rid,
                'result': {
                    'content': [{'type': 'text', 'text': json.dumps({'code': 'tool_unavailable', 'message': f'Unknown CircuitGit tool: {name}'}, ensure_ascii=False)}],
                    'isError': True,
                },
            }
        try:
            res = dispatch_workbench_mcp_tool(app, name, copy.deepcopy(targs), ui_base_url=ui_base_url, browser_opener=browser_opener)
            text = res if isinstance(res, str) else json.dumps(res, ensure_ascii=False, default=str)
            if len(text.encode('utf-8')) > MAX_RESULT_BYTES:
                text = json.dumps({'truncated': True, 'preview': text[: MAX_RESULT_BYTES // 2]}, ensure_ascii=False)
            return 200, {
                'jsonrpc': '2.0',
                'id': rid,
                'result': {'content': [{'type': 'text', 'text': text}], 'isError': False},
            }
        except Exception as exc:
            err = {'code': 'tool_failed', 'message': str(exc)}
            return 200, {
                'jsonrpc': '2.0',
                'id': rid,
                'result': {'content': [{'type': 'text', 'text': json.dumps(err, ensure_ascii=False)}], 'isError': True},
            }

    return 200, {'jsonrpc': '2.0', 'id': rid, 'error': {'code': -32601, 'message': f'Method not found: {method}'}}


# ---------------------------------------------------------------------------
# Per-Agent MCP Client Config Discovery & Safe One-Click Installer
# ---------------------------------------------------------------------------

def _yaml_quote(value: str) -> str:
    return '"' + str(value).replace('\\', '\\\\').replace('"', '\\"') + '"'


def _dsh_server_lines(indent: int, mcp_url: str, token: str) -> list[str]:
    p0 = ' ' * indent
    p1 = ' ' * (indent + 2)
    p2 = ' ' * (indent + 4)
    return [
        f'{p0}{MCP_SERVER_NAME}:',
        f'{p1}transport: streamable-http',
        f'{p1}url: {_yaml_quote(mcp_url)}',
        f'{p1}headers:',
        f'{p2}Authorization: {_yaml_quote(f"Bearer {token}")}',
        f'{p1}enabled: true',
    ]


def _dsh_mcp_block(mcp_url: str, token: str) -> str:
    lines = [
        '- id: mcp-manager',
        '  name: "@deepseek-ai/dsh-mcp-manager"',
        '  config:',
        '    servers:',
        *_dsh_server_lines(6, mcp_url, token),
    ]
    return '\n'.join(lines) + '\n'


def _find_dsh_mcp_manager_span(lines: list[str]) -> tuple[int, int] | None:
    item_starts = [i for i, line in enumerate(lines) if re.match(r'^-\s+', line)]
    for idx, start in enumerate(item_starts):
        raw_end = item_starts[idx + 1] if idx + 1 < len(item_starts) else len(lines)
        end = raw_end
        while end > start and (not lines[end - 1].strip() or lines[end - 1].lstrip().startswith('#')):
            end -= 1
        chunk = lines[start:end]
        if any(re.match(r'^(?:-\s+|\s+)id:\s*[\'"]?mcp-manager[\'"]?\s*(?:#.*)?$', ln) for ln in chunk):
            return start, end
    return None


def _dsh_strip_server_from_entry(entry_lines: list[str]) -> tuple[list[str], bool, bool]:
    cfg_idx = None
    cfg_indent = 0
    for i, ln in enumerate(entry_lines):
        m = re.match(r'^(\s+)config:\s*(\{\}\s*)?(?:#.*)?$', ln)
        if m:
            cfg_idx = i
            cfg_indent = len(m.group(1))
            break
    if cfg_idx is None:
        return list(entry_lines), False, False

    cfg_end = len(entry_lines)
    for i in range(cfg_idx + 1, len(entry_lines)):
        s = entry_lines[i].strip()
        if not s or s.startswith('#'):
            continue
        if (len(entry_lines[i]) - len(entry_lines[i].lstrip(' '))) <= cfg_indent:
            cfg_end = i
            break

    srv_idx = None
    srv_indent = 0
    other_cfg_keys = False
    for i in range(cfg_idx + 1, cfg_end):
        s = entry_lines[i].strip()
        if not s or s.startswith('#'):
            continue
        ind = len(entry_lines[i]) - len(entry_lines[i].lstrip(' '))
        m = re.match(r'^(\s+)servers:\s*(\{\}\s*)?(?:#.*)?$', entry_lines[i])
        if m and srv_idx is None:
            srv_idx = i
            srv_indent = len(m.group(1))
        elif srv_idx is None or ind <= srv_indent:
            if ind > cfg_indent and ':' in s and not s.startswith('-'):
                if srv_idx is None or ind == srv_indent:
                    other_cfg_keys = True
    if srv_idx is None:
        return list(entry_lines), False, False

    srv_end = cfg_end
    for i in range(srv_idx + 1, cfg_end):
        s = entry_lines[i].strip()
        if not s or s.startswith('#'):
            continue
        if (len(entry_lines[i]) - len(entry_lines[i].lstrip(' '))) <= srv_indent:
            srv_end = i
            break

    out = list(entry_lines[: srv_idx + 1])
    removed = False
    other_servers = False
    i = srv_idx + 1
    key_pat = re.compile(rf'^(\s+)[\'"]?{re.escape(MCP_SERVER_NAME)}[\'"]?:\s*(?:#.*)?$')
    while i < srv_end:
        ln = entry_lines[i]
        s = ln.strip()
        if not s or s.startswith('#'):
            out.append(ln)
            i += 1
            continue
        ind = len(ln) - len(ln.lstrip(' '))
        m_key = key_pat.match(ln)
        if m_key and ind > srv_indent:
            removed = True
            key_ind = len(m_key.group(1))
            i += 1
            while i < srv_end:
                nxt = entry_lines[i]
                ns = nxt.strip()
                if not ns:
                    i += 1
                    continue
                if (len(nxt) - len(nxt.lstrip(' '))) > key_ind:
                    i += 1
                    continue
                break
            continue
        if ind > srv_indent and ':' in s:
            other_servers = True
        out.append(ln)
        i += 1
    out.extend(entry_lines[srv_end:])
    return out, removed, (removed and not other_servers and not other_cfg_keys)


def _dsh_has_entry(raw: str) -> bool:
    lines = raw.splitlines()
    span = _find_dsh_mcp_manager_span(lines)
    if span is None:
        return False
    _, removed, _ = _dsh_strip_server_from_entry(lines[span[0]:span[1]])
    return removed


def _dsh_upsert_entry(existing: str, mcp_url: str, token: str) -> str:
    raw = existing.replace('\r\n', '\n')
    lines = raw.splitlines()
    non_comment = [ln.strip() for ln in lines if ln.strip() and not ln.lstrip().startswith('#')]
    if non_comment == ['[]']:
        lines = [ln for ln in lines if ln.strip() != '[]']
    span = _find_dsh_mcp_manager_span(lines)
    if span is None:
        cleaned = '\n'.join(lines).rstrip()
        block = _dsh_mcp_block(mcp_url, token)
        return (cleaned + '\n' if cleaned else '') + block

    start, end = span
    entry, _, _ = _dsh_strip_server_from_entry(lines[start:end])
    cfg_idx = next((i for i, ln in enumerate(entry) if re.match(r'^\s+config:\s*(\{\}\s*)?(?:#.*)?$', ln)), None)
    if cfg_idx is None:
        entry.extend(['  config:', '    servers:', *_dsh_server_lines(6, mcp_url, token)])
    else:
        cfg_ind = len(entry[cfg_idx]) - len(entry[cfg_idx].lstrip(' '))
        if re.match(r'^\s+config:\s*\{\}\s*(?:#.*)?$', entry[cfg_idx]):
            entry[cfg_idx] = ' ' * cfg_ind + 'config:'
        cfg_end = len(entry)
        for i in range(cfg_idx + 1, len(entry)):
            s = entry[i].strip()
            if s and not s.startswith('#') and (len(entry[i]) - len(entry[i].lstrip(' '))) <= cfg_ind:
                cfg_end = i
                break
        srv_idx = next((i for i in range(cfg_idx + 1, cfg_end) if re.match(r'^\s+servers:\s*(\{\}\s*)?(?:#.*)?$', entry[i])), None)
        if srv_idx is None:
            srv_ind = cfg_ind + 2
            entry[cfg_end:cfg_end] = [' ' * srv_ind + 'servers:', *_dsh_server_lines(srv_ind + 2, mcp_url, token)]
        else:
            srv_ind = len(entry[srv_idx]) - len(entry[srv_idx].lstrip(' '))
            if re.match(r'^\s+servers:\s*\{\}\s*(?:#.*)?$', entry[srv_idx]):
                entry[srv_idx] = ' ' * srv_ind + 'servers:'
            srv_end = cfg_end
            for i in range(srv_idx + 1, cfg_end):
                s = entry[i].strip()
                if s and not s.startswith('#') and (len(entry[i]) - len(entry[i].lstrip(' '))) <= srv_ind:
                    srv_end = i
                    break
            child_ind = srv_ind + 2
            for i in range(srv_idx + 1, srv_end):
                s = entry[i].strip()
                if s and not s.startswith('#'):
                    child_ind = len(entry[i]) - len(entry[i].lstrip(' '))
                    break
            entry[srv_end:srv_end] = _dsh_server_lines(child_ind, mcp_url, token)

    merged = lines[:start] + entry + lines[end:]
    return '\n'.join(merged).rstrip() + '\n'


def _dsh_remove_entry(existing: str) -> tuple[str, bool]:
    raw = existing.replace('\r\n', '\n')
    lines = raw.splitlines()
    span = _find_dsh_mcp_manager_span(lines)
    if span is None:
        return existing, False
    start, end = span
    updated_entry, removed, drop_whole = _dsh_strip_server_from_entry(lines[start:end])
    if not removed:
        return existing, False
    if drop_whole:
        merged = lines[:start] + lines[end:]
    else:
        merged = lines[:start] + updated_entry + lines[end:]
    text = '\n'.join(merged).rstrip()
    return (text + '\n' if text else ''), True


def _client_config_target(backend_id: str, home_dir: Path) -> tuple[Path | None, str, str]:
    bid = canonical_backend(backend_id)
    if bid == 'cursor':
        return home_dir / '.cursor' / 'mcp.json', 'json_mcp_servers', '~/.cursor/mcp.json'
    if bid == 'claude':
        return home_dir / '.claude.json', 'json_claude', '~/.claude.json'
    if bid == 'gemini':
        return home_dir / '.gemini' / 'settings.json', 'json_gemini', '~/.gemini/settings.json'
    if bid == 'codex':
        return home_dir / '.codex' / 'config.toml', 'toml_codex', '~/.codex/config.toml'
    if bid == 'opencode':
        return home_dir / '.config' / 'opencode' / 'opencode.json', 'json_opencode', '~/.config/opencode/opencode.json'
    if bid == 'kimi':
        return home_dir / '.kimi' / 'mcp.json', 'json_mcp_servers', '~/.kimi/mcp.json'
    if bid == 'dsh':
        return (
            home_dir / '.dsh' / 'profiles' / 'desktop' / 'cordis.patch.yml',
            'yaml_dsh',
            '~/.dsh/profiles/desktop/cordis.patch.yml',
        )
    raise ValueError(f'Unsupported MCP target backend: {backend_id!r}.')


def _is_entry_configured(path: Path | None, fmt: str) -> bool:
    if path is None or not path.is_file() or path.is_symlink():
        return False
    try:
        raw = path.read_text(encoding='utf-8')
    except OSError:
        return False
    if fmt == 'toml_codex':
        return bool(re.search(rf'^\s*\[mcp_servers\.{re.escape(MCP_SERVER_NAME)}\]\s*$', raw, re.MULTILINE))
    if fmt == 'yaml_dsh':
        return _dsh_has_entry(raw)
    try:
        data = json.loads(raw)
    except ValueError:
        return False
    if not isinstance(data, dict):
        return False
    if fmt == 'json_opencode':
        return isinstance(data.get('mcp'), dict) and MCP_SERVER_NAME in data['mcp']
    return isinstance(data.get('mcpServers'), dict) and MCP_SERVER_NAME in data['mcpServers']


def _entry_for_format(fmt: str, mcp_url: str, token: str):
    if fmt == 'json_claude':
        entry = {'type': 'http', 'url': mcp_url, 'headers': {'Authorization': f'Bearer {token}'}}
        return json.dumps({'mcpServers': {MCP_SERVER_NAME: entry}}, indent=2, ensure_ascii=False), entry
    if fmt == 'json_gemini':
        entry = {'httpUrl': mcp_url, 'headers': {'Authorization': f'Bearer {token}'}}
        return json.dumps({'mcpServers': {MCP_SERVER_NAME: entry}}, indent=2, ensure_ascii=False), entry
    if fmt == 'json_opencode':
        entry = {'type': 'remote', 'url': mcp_url, 'headers': {'Authorization': f'Bearer {token}'}}
        return json.dumps({'mcp': {MCP_SERVER_NAME: entry}}, indent=2, ensure_ascii=False), entry
    if fmt == 'toml_codex':
        esc_url = mcp_url.replace('\\', '\\\\').replace('"', '\\"')
        esc_tok = token.replace('\\', '\\\\').replace('"', '\\"')
        block = (
            f'{_CODEX_BEGIN}\n'
            f'[mcp_servers.{MCP_SERVER_NAME}]\n'
            f'url = "{esc_url}"\n'
            f'http_headers = {{ Authorization = "Bearer {esc_tok}" }}\n'
            f'{_CODEX_END}\n'
        )
        return block.strip(), block
    if fmt == 'yaml_dsh':
        block = _dsh_mcp_block(mcp_url, token)
        return block.strip(), block
    entry = {'url': mcp_url, 'headers': {'Authorization': f'Bearer {token}'}}
    return json.dumps({'mcpServers': {MCP_SERVER_NAME: entry}}, indent=2, ensure_ascii=False), entry


def _cli_snippet_for_backend(backend_id: str, mcp_url: str, token: str) -> str:
    bid = canonical_backend(backend_id)
    if bid == 'claude':
        return f'claude mcp add --transport http --scope user {MCP_SERVER_NAME} "{mcp_url}" --header "Authorization: Bearer {token}"'
    if bid == 'codex':
        return f'codex mcp add {MCP_SERVER_NAME} --url "{mcp_url}"'
    return ''


def _preview_hint_for_backend(backend_id: str, ui_url: str) -> str:
    bid = canonical_backend(backend_id)
    if bid == 'dsh':
        return (
            f'DeepSeek Harness 桌面端内置右侧浏览器（按 Cmd+T 输入 {ui_url}/，'
            '或在对话中直接点击 Agent 返回的链接即可在应用右侧内置打开 ChipDock）；'
            '同时 circuitgit_open_ui 也会立即唤起系统默认浏览器。'
        )
    if bid in ('cursor', 'gemini'):
        return (
            '支持内置浏览器/预览面板；勾选后发送开场指令，Agent 调用 circuitgit_open_ui '
            '将返回内嵌预览指引与可点击链接，并自动唤起系统浏览器。'
        )
    return '该客户端为终端 CLI；调用 circuitgit_open_ui 将一键唤起系统默认浏览器并打开当前 ChipDock 工作台。'


def build_mcp_setup_payload(
    *,
    mcp_url: str,
    ui_url: str,
    token: str,
    tool_count: int | None = None,
    home_dir: Path | None = None,
) -> dict:
    home = Path(home_dir).expanduser() if home_dir is not None else Path.home()
    clients: dict[str, dict] = {}
    for bid in ('gemini', 'codex', 'claude', 'dsh', 'cursor', 'opencode', 'kimi'):
        target_path, fmt, display_path = _client_config_target(bid, home)
        snippet, _ = _entry_for_format(fmt, mcp_url, token)
        app_info = _DESKTOP_APPS.get(bid)
        app_available = bool(app_info and sys.platform == 'darwin' and Path(app_info[1]).is_dir())
        clients[bid] = {
            'id': bid,
            'configured': _is_entry_configured(target_path, fmt),
            'can_install': target_path is not None,
            'config_path': display_path,
            'format': fmt,
            'config_snippet': snippet,
            'cli_snippet': _cli_snippet_for_backend(bid, mcp_url, token),
            'supports_inline_browser_preview': bid in ('cursor', 'gemini', 'dsh'),
            'inline_preview_hint': _preview_hint_for_backend(bid, ui_url),
            'can_launch_app': app_available,
            'desktop_app_name': app_info[0] if app_info else None,
            'starter_prompt': MCP_STARTER_PROMPT,
        }
    return {
        'schema': 'circuitgit.mcp-setup.v1',
        'enabled': True,
        'mcp_url': mcp_url,
        'ui_url': ui_url,
        'tool_count': int(tool_count if tool_count is not None else len(mcp_tool_definitions())),
        'starter_prompt': MCP_STARTER_PROMPT,
        'clients': clients,
    }


def _backup_if_needed(path: Path) -> str | None:
    if not path.is_file():
        return None
    bak = path.with_name(path.name + '.circuitgit.bak')
    if not bak.exists():
        shutil.copy2(path, bak)
    return bak.name


def _write_private_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f'.circuitgit.{secrets.token_hex(4)}.tmp')
    tmp.write_text(text, encoding='utf-8')
    chmod_private(tmp, 0o600)
    os.replace(tmp, path)
    chmod_private(path, 0o600)


def install_mcp_config(
    backend_id: str,
    *,
    mcp_url: str,
    token: str,
    home_dir: Path | None = None,
) -> dict:
    bid = canonical_backend(backend_id)
    home = Path(home_dir).expanduser() if home_dir is not None else Path.home()
    target_path, fmt, display_path = _client_config_target(bid, home)
    if target_path is None:
        raise ValueError(f'{bid} does not support automatic MCP config installation.')
    if target_path.is_symlink():
        raise ValueError(f'Refusing to overwrite symlinked config file: {display_path}')

    backup_name = _backup_if_needed(target_path)
    _, entry = _entry_for_format(fmt, mcp_url, token)

    if fmt == 'toml_codex':
        existing = target_path.read_text(encoding='utf-8') if target_path.is_file() else ''
        cleaned = re.sub(
            rf'{re.escape(_CODEX_BEGIN)}.*?{re.escape(_CODEX_END)}\n?',
            '',
            existing,
            flags=re.DOTALL,
        )
        cleaned = re.sub(
            rf'(?ms)^\[mcp_servers\.{re.escape(MCP_SERVER_NAME)}\]\s*\n(?:(?!^\[).*\n?)*',
            '',
            cleaned,
        ).rstrip()
        updated = (cleaned + '\n\n' if cleaned else '') + str(entry)
        _write_private_atomic(target_path, updated)
    elif fmt == 'yaml_dsh':
        existing = target_path.read_text(encoding='utf-8') if target_path.is_file() else ''
        updated = _dsh_upsert_entry(existing, mcp_url, token)
        _write_private_atomic(target_path, updated)
    else:
        if target_path.is_file():
            raw = target_path.read_text(encoding='utf-8').strip()
            if raw:
                try:
                    data = json.loads(raw)
                except ValueError as exc:
                    raise ValueError(f'现有配置文件 {display_path} 不是合法 JSON，已放弃写入以防损坏：{exc}') from None
                if not isinstance(data, dict):
                    raise ValueError(f'现有配置文件 {display_path} 根节点必须是 JSON 对象。')
            else:
                data = {}
        else:
            data = {}
        root_key = 'mcp' if fmt == 'json_opencode' else 'mcpServers'
        section = data.get(root_key)
        if section is None:
            section = {}
        if not isinstance(section, dict):
            raise ValueError(f'配置文件 {display_path} 的 `{root_key}` 字段不是对象，已放弃写入。')
        section = dict(section)
        section[MCP_SERVER_NAME] = entry
        data[root_key] = section
        _write_private_atomic(target_path, json.dumps(data, indent=2, ensure_ascii=False) + '\n')

    return {
        'ok': True,
        'backend': bid,
        'installed': True,
        'config_path': display_path,
        'backup_file': backup_name,
        'mcp_url': mcp_url,
    }


def uninstall_mcp_config(backend_id: str, *, home_dir: Path | None = None) -> dict:
    bid = canonical_backend(backend_id)
    home = Path(home_dir).expanduser() if home_dir is not None else Path.home()
    target_path, fmt, display_path = _client_config_target(bid, home)
    if target_path is None or not target_path.is_file() or target_path.is_symlink():
        return {'ok': True, 'backend': bid, 'removed': False, 'config_path': display_path}

    removed = False
    if fmt == 'toml_codex':
        existing = target_path.read_text(encoding='utf-8')
        cleaned = re.sub(
            rf'{re.escape(_CODEX_BEGIN)}.*?{re.escape(_CODEX_END)}\n?',
            '',
            existing,
            flags=re.DOTALL,
        )
        cleaned = re.sub(
            rf'(?ms)^\[mcp_servers\.{re.escape(MCP_SERVER_NAME)}\]\s*\n(?:(?!^\[).*\n?)*',
            '',
            cleaned,
        )
        if cleaned != existing:
            removed = True
            _write_private_atomic(target_path, cleaned.rstrip() + ('\n' if cleaned.strip() else ''))
    elif fmt == 'yaml_dsh':
        existing = target_path.read_text(encoding='utf-8')
        updated, removed = _dsh_remove_entry(existing)
        if removed:
            _write_private_atomic(target_path, updated)
    else:
        raw = target_path.read_text(encoding='utf-8').strip()
        if raw:
            try:
                data = json.loads(raw)
            except ValueError:
                return {'ok': True, 'backend': bid, 'removed': False, 'config_path': display_path}
            root_key = 'mcp' if fmt == 'json_opencode' else 'mcpServers'
            if isinstance(data, dict) and isinstance(data.get(root_key), dict) and MCP_SERVER_NAME in data[root_key]:
                data[root_key].pop(MCP_SERVER_NAME, None)
                removed = True
                _write_private_atomic(target_path, json.dumps(data, indent=2, ensure_ascii=False) + '\n')

    return {'ok': True, 'backend': bid, 'removed': removed, 'config_path': display_path}


def launch_agent_desktop_app(backend_id: str) -> dict:
    """Launch an installed macOS desktop Agent app (Cursor / DeepSeek Harness / Kimi)."""
    bid = canonical_backend(backend_id)
    app_info = _DESKTOP_APPS.get(bid)
    if app_info is None:
        raise ValueError(f"Backend '{bid}' is a terminal CLI; launch it directly in your terminal.")
    app_name, app_path = app_info
    if sys.platform != 'darwin' or not Path(app_path).is_dir():
        raise ValueError(f'未在本机找到 {app_name} 桌面应用。')
    subprocess.Popen(
        ['/usr/bin/open', '-a', app_path],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        **detached_popen_kwargs(),
    )
    return {'ok': True, 'backend': bid, 'launched': True, 'app_name': app_name}
