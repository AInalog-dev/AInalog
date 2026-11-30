"""Managed in-process SpiceOwl bridge for CircuitGit.

Runs one embedded SpiceOwl web server (`agent_mode='embedded_in_circuitgit'`)
on loopback behind CircuitGit's existing authenticated connector/gateway so:
- Users pair ONCE with CircuitGit (no second connector, no second Agent).
- CircuitGit's compact Simulation dock displays live hosts, active/recent runs,
  and 1-click Night Watch controls with zero implicit SSH on load.
- Clicking "Expand SpiceOwl" opens the real SpiceOwl web UI in an iframe whose
  `frame-ancestors` CSP explicitly trusts CircuitGit's exact origin.
- CircuitGit's unified Codex / ACP Agent drives SpiceOwl's direct runs, HTML
  reports, Night Watch script, host pool, and skills over one channel.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
import re
import threading
from urllib.parse import urlencode

_ORIGIN_RE = re.compile(r'^https?://[A-Za-z0-9._-]+(?::\d{1,5})?$')
_ID_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$')
_ACTIVE_STATUSES = frozenset({'prepared', 'staged', 'submitted', 'queued', 'running', 'collecting'})
_DEFAULT_ALLOWED_ORIGINS = ('https://circuitgit-dev.github.io', 'https://spiceowl-dev.github.io')


class SpiceOwlBridgeError(RuntimeError):
    def __init__(self, code: str, message: str, status: int = 400):
        super().__init__(message)
        self.code = code
        self.status = status


def _clean_origins(origins) -> list[str]:
    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in origins or ():
        if not isinstance(raw, str):
            continue
        candidate = raw.strip().rstrip('/')
        if candidate and _ORIGIN_RE.fullmatch(candidate) and candidate not in seen:
            seen.add(candidate)
            cleaned.append(candidate)
    return cleaned


def _require_id(value, label: str = 'identifier') -> str:
    if not isinstance(value, str) or not _ID_RE.fullmatch(value):
        raise SpiceOwlBridgeError('invalid_input', f'Invalid {label}.', 400)
    return value


def _spiceowl_importable() -> bool:
    """Check whether top-level `spiceowl` package is installed without importing it."""
    try:
        return importlib.util.find_spec('spiceowl') is not None
    except (ImportError, ValueError):
        return False


def _sanitize_host(host: dict) -> dict:
    probe = host.get('last_probe') if isinstance(host.get('last_probe'), dict) else {}
    res = host.get('last_resources') if isinstance(host.get('last_resources'), dict) else {}
    tools = host.get('tools') if isinstance(host.get('tools'), list) else []
    simulators = []
    for item in tools:
        if isinstance(item, dict) and item.get('name'):
            simulators.append(str(item['name']))
        elif isinstance(item, str) and item:
            simulators.append(item)
    return {
        'host_id': host.get('host_id'),
        'label': host.get('label') or host.get('host_id') or host.get('ssh_target'),
        'ssh_target': host.get('ssh_target'),
        'status': probe.get('status') or host.get('status') or 'registered',
        'simulators': simulators[:8],
        'last_probed_at': host.get('last_probed_at') or probe.get('observed_at'),
        'cpu_pct': res.get('cpu_used_pct') if isinstance(res.get('cpu_used_pct'), (int, float)) else None,
        'ram_pct': res.get('mem_used_pct') if isinstance(res.get('mem_used_pct'), (int, float)) else None,
        'synthetic': bool(host.get('synthetic')),
    }


def _summarize_run(run: dict) -> dict:
    status = str(run.get('status') or run.get('state') or 'unknown')
    ai_rep = run.get('ai_report') if isinstance(run.get('ai_report'), dict) else None
    report = run.get('report') if isinstance(run.get('report'), dict) else None
    return {
        'run_id': run.get('run_id'),
        'status': status,
        'active': status in _ACTIVE_STATUSES,
        'simulator': run.get('simulator') or 'spectre',
        'backend': run.get('backend') or 'ssh_direct',
        'host_id': run.get('host_id'),
        'project_name': run.get('project_name') or run.get('library_name') or '',
        'cell_name': run.get('cell_name') or run.get('testbench') or run.get('title') or run.get('run_id'),
        'view_name': run.get('view_name') or '',
        'batch_id': run.get('batch_id'),
        'created_at': run.get('created_at'),
        'updated_at': run.get('updated_at'),
        'has_ai_report': bool(run.get('ai_report_ready') or (ai_rep and (ai_rep.get('has_html') or ai_rep.get('markdown')))),
        'ai_report_title': (ai_rep or {}).get('title') if isinstance(ai_rep, dict) else None,
        'has_waveforms': bool(run.get('has_waveforms') or run.get('collected_at') or status in ('collected', 'completed')),
        'summary': (report or {}).get('summary') if isinstance(report, dict) else run.get('summary'),
    }


class ManagedSpiceOwl:
    """Lifecycle + in-process RPC bridge for embedded SpiceOwl inside CircuitGit."""

    def __init__(
        self,
        *,
        fallback_data_dir: Path,
        preferred_data_dir: Path | None = None,
        ssh_dir: Path | None = None,
        allowed_origins=(),
        frame_ancestors=(),
        use_home_store: bool = True,
    ):
        self.fallback_data_dir = Path(fallback_data_dir).expanduser().resolve()
        self.preferred_data_dir = (
            Path(preferred_data_dir).expanduser().resolve()
            if preferred_data_dir is not None
            else (Path.home() / '.spiceowl' if use_home_store else self.fallback_data_dir)
        )
        self.ssh_dir = Path(ssh_dir).expanduser().resolve() if ssh_dir is not None else (Path.home() / '.ssh')
        self._allowed_origins = _clean_origins([*_DEFAULT_ALLOWED_ORIGINS, *(allowed_origins or ())])
        self._frame_ancestors = _clean_origins([*_DEFAULT_ALLOWED_ORIGINS, *(frame_ancestors or ())])
        self._lock = threading.RLock()
        self._controller = None
        self._server = None
        self._thread = None
        self._data_dir: Path | None = None
        self._shared_store = False
        self._note: str | None = None
        self._version: str | None = None
        self._closed = False
        self._available: bool | None = None

    @property
    def available(self) -> bool:
        if self._available is None:
            self._available = _spiceowl_importable()
        return self._available

    def register_frame_ancestors(self, origins) -> None:
        """Record additional trusted parent origins before the embedded server starts."""
        with self._lock:
            merged = _clean_origins([*self._frame_ancestors, *(origins or ())])
            self._frame_ancestors = merged
            self._allowed_origins = _clean_origins([*self._allowed_origins, *merged])

    def _base_url(self) -> str | None:
        if self._server is None:
            return None
        return f'http://127.0.0.1:{self._server.server_port}'

    def _embed_url(self, *, parent_origin: str | None = None, page: str = 'quickstart') -> str | None:
        base = self._base_url()
        if not base:
            return None
        params = {'embed': '1', 'source': 'circuitgit'}
        if isinstance(parent_origin, str) and _ORIGIN_RE.fullmatch(parent_origin.strip().rstrip('/')):
            params['parent_origin'] = parent_origin.strip().rstrip('/')
        clean_page = page if page in ('quickstart', 'hosts', 'direct', 'overview') else 'quickstart'
        return f'{base}/?{urlencode(params)}#{clean_page}'

    def ensure_started(self, *, extra_frame_ancestors=()) -> dict:
        with self._lock:
            if self._closed:
                raise SpiceOwlBridgeError('spiceowl_closed', 'Embedded SpiceOwl bridge has shut down.', 503)
            if extra_frame_ancestors:
                self.register_frame_ancestors(extra_frame_ancestors)
            if self._server is not None:
                return self.status()
            if not self.available:
                raise SpiceOwlBridgeError(
                    'spiceowl_unavailable',
                    '当前 Python 环境未安装 SpiceOwl。请使用 CircuitGit 启动器或已安装 SpiceOwl 的 Python 3.11+ 环境。',
                    503,
                )
            from spiceowl import __version__ as spiceowl_version
            from spiceowl.domain.common import DomainError
            from spiceowl.service import Controller
            from spiceowl.web.server import make_server

            controller = None
            chosen_dir = self.preferred_data_dir
            shared_store = chosen_dir == (Path.home() / '.spiceowl').resolve()
            note = None
            try:
                chosen_dir.mkdir(parents=True, exist_ok=True)
                controller = Controller(chosen_dir, agent_mode='embedded_in_circuitgit')
            except DomainError as exc:
                if exc.code == 'controller_busy' and self.fallback_data_dir != chosen_dir:
                    chosen_dir = self.fallback_data_dir
                    shared_store = False
                    note = '检测到独立 SpiceOwl 正在占用 ~/.spiceowl，CircuitGit 已自动切换到隔离数据目录。'
                    chosen_dir.mkdir(parents=True, exist_ok=True)
                    controller = Controller(chosen_dir, agent_mode='embedded_in_circuitgit')
                else:
                    raise SpiceOwlBridgeError('spiceowl_start_failed', str(exc), 503) from exc

            try:
                srv = make_server(
                    controller,
                    port=0,
                    enable_direct_exec=True,
                    ssh_dir=self.ssh_dir,
                    allowed_origins=self._allowed_origins,
                    frame_ancestors=self._frame_ancestors,
                )
                thread = threading.Thread(target=srv.serve_forever, name='circuitgit-spiceowl', daemon=True)
                thread.start()
            except Exception as exc:
                try:
                    controller.close()
                except Exception:
                    pass
                raise SpiceOwlBridgeError('spiceowl_start_failed', f'Embedded SpiceOwl failed to start: {exc}', 503) from exc

            self._controller = controller
            self._server = srv
            self._thread = thread
            self._data_dir = chosen_dir
            self._shared_store = shared_store
            self._note = note
            self._version = spiceowl_version
            return self.status()

    def status(self, *, parent_origin: str | None = None) -> dict:
        with self._lock:
            running = self._server is not None and not self._closed
            return {
                'schema': 'circuitgit.spiceowl-embed-status.v1',
                'available': self.available,
                'running': running,
                'version': self._version,
                'agent_mode': 'embedded_in_circuitgit',
                'port': self._server.server_port if running else None,
                'url': self._embed_url(parent_origin=parent_origin) if running else None,
                'standalone_url': (self._base_url() + '/') if running else None,
                'shared_store': self._shared_store if running else None,
                'note': self._note,
            }

    def _require_running(self, *, extra_frame_ancestors=()):
        self.ensure_started(extra_frame_ancestors=extra_frame_ancestors)
        return self._server

    def _list_ssh_aliases(self) -> list[str]:
        try:
            from spiceowl.onboarding.ssh_discovery import list_ssh_aliases
            cfg = self.ssh_dir / 'config'
            if not cfg.is_file():
                return []
            res = list_ssh_aliases(cfg)
            if isinstance(res, dict):
                aliases = res.get('aliases') or res.get('hosts') or []
                return [str(a.get('alias') or a.get('name') or a) if isinstance(a, dict) else str(a) for a in aliases][:64]
            if isinstance(res, list):
                return [str(a.get('alias') or a) if isinstance(a, dict) else str(a) for a in res][:64]
        except Exception:
            pass
        return []

    def summary(self, *, parent_origin: str | None = None, extra_frame_ancestors=()) -> dict:
        """Fast local summary for CircuitGit's compact Simulation dock (zero implicit SSH)."""
        srv = self._require_running(extra_frame_ancestors=extra_frame_ancestors)
        controller = srv.controller
        direct_manager = srv.direct_manager
        batch_manager = srv.batch_manager
        handoff_manager = srv.handoff_manager

        hosts_raw = controller.hosts.list() if getattr(controller, 'hosts', None) else []
        hosts = [_sanitize_host(h) for h in hosts_raw if isinstance(h, dict)]
        aliases = self._list_ssh_aliases()

        batch_map = batch_manager.run_batch_map() if batch_manager is not None else {}
        runs_raw = direct_manager.list(batch_map=batch_map) if direct_manager is not None else []
        runs = [_summarize_run(r) for r in runs_raw if isinstance(r, dict)]
        active_runs_count = sum(1 for r in runs if r['active'])

        policy = handoff_manager.get_policy() if handoff_manager is not None else {}
        watch_script = handoff_manager.read_watch_script() if handoff_manager is not None else {}
        watch_events = handoff_manager.list_events(limit=20) if handoff_manager is not None else []
        unread_events = sum(1 for ev in watch_events if isinstance(ev, dict) and ev.get('state') in ('pending', 'new', 'waiting_agent'))
        watch_cfg = watch_script.get('config') if isinstance(watch_script.get('config'), dict) else {}
        watch_enabled = bool(watch_cfg.get('enabled', policy.get('enabled', False)))

        entry = srv.circuitgit_entry_box.get('entry') if isinstance(getattr(srv, 'circuitgit_entry_box', None), dict) else None
        entry_summary = None
        if isinstance(entry, dict):
            entry_summary = {
                'label': entry.get('cell_name') or entry.get('project_name') or entry.get('file_name'),
                'project_id': entry.get('project_id'),
                'project_name': entry.get('project_name'),
                'library_id': entry.get('library_id'),
                'library_name': entry.get('library_name'),
                'cell_id': entry.get('cell_id'),
                'cell_name': entry.get('cell_name'),
                'view_id': entry.get('view_id'),
                'file_name': entry.get('file_name'),
                'source_commit': entry.get('source_commit'),
                'support_count': len(entry.get('support_files') or {}) if isinstance(entry.get('support_files'), dict) else 0,
            }

        base_status = self.status(parent_origin=parent_origin)
        return {
            **base_status,
            'schema': 'circuitgit.spiceowl-embed-summary.v1',
            'hosts': hosts,
            'hosts_count': len(hosts),
            'ssh_aliases': aliases,
            'ssh_alias_count': len(aliases),
            'runs': runs[:12],
            'total_runs_count': len(runs),
            'active_runs_count': active_runs_count,
            'watch': {
                'enabled': watch_enabled,
                'unread_events': unread_events,
                'total_events': len(watch_events),
                'script_sha256': watch_script.get('sha256'),
                'rules_count': len(watch_script.get('rules') or []) if isinstance(watch_script.get('rules'), list) else 0,
                'config': watch_cfg,
                'recent_events': [
                    {
                        'event_id': ev.get('event_id'),
                        'run_id': ev.get('run_id'),
                        'state': ev.get('state'),
                        'kind': ev.get('kind') or ev.get('anomaly_kind'),
                        'summary': ev.get('summary') or ev.get('message'),
                        'created_at': ev.get('created_at'),
                    }
                    for ev in watch_events[:5]
                    if isinstance(ev, dict)
                ],
            },
            'circuitgit_entry': entry_summary,
        }

    def sync_circuit(self, payload: dict, *, parent_origin: str | None = None, extra_frame_ancestors=()) -> dict:
        """Push active CircuitGit circuit/netlist into embedded SpiceOwl's #direct workspace."""
        if not isinstance(payload, dict):
            raise SpiceOwlBridgeError('invalid_input', 'Circuit entry payload must be a JSON object.', 400)
        srv = self._require_running(extra_frame_ancestors=extra_frame_ancestors)
        from spiceowl.domain.common import DomainError
        from spiceowl.onboarding.ssh_import import validate_circuitgit_entry

        allowed_keys = {
            'schema', 'source', 'project_id', 'project_name', 'library_id', 'library_name',
            'cell_id', 'cell_name', 'view_id', 'entry_path', 'file_name', 'netlist_text',
            'support_files', 'simulator', 'source_commit', 'ssh_target', 'remote_path',
            'remote_dir', 'return_url', 'maestro_config',
        }
        normalized = {k: v for k, v in payload.items() if k in allowed_keys and v is not None}
        if 'netlist_text' not in normalized and isinstance(payload.get('text'), str):
            normalized['netlist_text'] = payload['text']
        normalized.setdefault('schema', 'spiceowl.circuitgit-entry.v1')
        normalized.setdefault('source', 'circuitgit')
        try:
            entry = validate_circuitgit_entry(normalized)
        except DomainError as exc:
            raise SpiceOwlBridgeError(exc.code, str(exc), 400) from exc

        srv.circuitgit_entry_box['entry'] = entry
        if isinstance(getattr(srv, 'workspace_source_box', None), dict):
            srv.workspace_source_box['source'] = {
                'origin': 'circuitgit',
                'file_name': entry.get('file_name'),
                'project_name': entry.get('project_name'),
                'library_name': entry.get('library_name'),
                'cell_name': entry.get('cell_name'),
                'view_id': entry.get('view_id'),
                'text': entry.get('netlist_text'),
                'support_files': entry.get('support_files') or {},
            }
        return {
            'schema': 'circuitgit.spiceowl-sync-circuit.v1',
            'active': True,
            'entry': {
                'label': entry.get('cell_name') or entry.get('project_name') or entry.get('file_name'),
                'project_name': entry.get('project_name'),
                'library_name': entry.get('library_name'),
                'cell_name': entry.get('cell_name'),
                'file_name': entry.get('file_name'),
            },
            'url': self._embed_url(parent_origin=parent_origin, page='direct'),
        }

    def watch_toggle(self, enabled: bool, *, note: str | None = None, extra_frame_ancestors=()) -> dict:
        if type(enabled) is not bool:
            raise SpiceOwlBridgeError('invalid_input', 'enabled must be a boolean.', 400)
        srv = self._require_running(extra_frame_ancestors=extra_frame_ancestors)
        from spiceowl.domain.common import DomainError
        try:
            res = srv.handoff_manager.update_watch_config(
                {'enabled': enabled},
                source='circuitgit_ui',
                note=note or ('CircuitGit 开启夜间值守' if enabled else 'CircuitGit 暂停夜间值守'),
            )
        except DomainError as exc:
            raise SpiceOwlBridgeError(exc.code, str(exc), 400) from exc
        script = res.get('script') if isinstance(res, dict) else {}
        policy = res.get('policy') if isinstance(res, dict) else {}
        return {
            'schema': 'circuitgit.spiceowl-watch-toggle.v1',
            'enabled': bool((script.get('config') or {}).get('enabled', enabled)),
            'policy': policy,
            'script_sha256': script.get('sha256'),
        }

    def direct_read(self, operation: str, arguments: dict | None = None, *, extra_frame_ancestors=()) -> dict:
        """Unified read-only entrypoint for CircuitGit's Codex / ACP Agent."""
        if not isinstance(operation, str) or not operation:
            raise SpiceOwlBridgeError('invalid_input', 'operation is required.', 400)
        args = arguments if isinstance(arguments, dict) else {}
        srv = self._require_running(extra_frame_ancestors=extra_frame_ancestors)
        from spiceowl.domain.common import DomainError

        try:
            if operation == 'summary':
                return self.summary()
            if operation == 'hosts':
                return {
                    'hosts': [_sanitize_host(h) for h in srv.controller.hosts.list() if isinstance(h, dict)],
                    'ssh_aliases': self._list_ssh_aliases(),
                }
            if operation == 'runs':
                batch_map = srv.batch_manager.run_batch_map()
                return {
                    'runs': srv.direct_manager.list(batch_map=batch_map),
                    'scope_reports': srv.direct_manager.list_scope_reports(),
                    'recovery_reports': srv.direct_manager.list_recovery_reports(),
                }
            if operation == 'run_detail':
                run_id = _require_id(args.get('run_id'), 'run_id')
                run = srv.direct_manager.read(run_id)
                rep = ai_rep = wf = None
                try:
                    rep = srv.direct_manager.report(run_id)
                except DomainError:
                    pass
                try:
                    ai_rep = srv.direct_manager.read_ai_report(run_id)
                except DomainError:
                    pass
                try:
                    wf = srv.direct_manager.waveform_index(run_id, allow_remote=False)
                except DomainError:
                    pass
                return {'run': run, 'report': rep, 'ai_report': ai_rep, 'waveforms': wf}
            if operation == 'watch_script':
                return {
                    'script': srv.handoff_manager.read_watch_script(),
                    'policy': srv.handoff_manager.get_policy(),
                }
            if operation == 'watch_events':
                state = args.get('state')
                if state is not None and not isinstance(state, str):
                    raise SpiceOwlBridgeError('invalid_input', 'state must be a string.', 400)
                return {
                    'events': srv.handoff_manager.list_events(state=state, limit=50),
                    'policy': srv.handoff_manager.get_policy(),
                }
            if operation == 'scope_report':
                scope = args.get('scope')
                project = args.get('project')
                if not isinstance(scope, str) or not isinstance(project, str) or not scope or not project:
                    raise SpiceOwlBridgeError('invalid_input', 'scope and project are required.', 400)
                return {
                    'report': srv.direct_manager.read_scope_report(
                        scope=scope, project=project, testbench=args.get('testbench'),
                    ),
                }
            if operation == 'waveform_index':
                run_id = _require_id(args.get('run_id'), 'run_id')
                allow_remote = bool(args.get('allow_remote', False))
                return srv.direct_manager.waveform_index(run_id, allow_remote=allow_remote)
            if operation == 'waveform_measure':
                run_id = _require_id(args.get('run_id'), 'run_id')
                dataset = args.get('dataset')
                signal = args.get('signal')
                if not isinstance(dataset, str) or not dataset.strip() or not isinstance(signal, str) or not signal.strip():
                    raise SpiceOwlBridgeError('invalid_input', 'dataset and signal are required.', 400)
                return srv.direct_manager.waveform_measure(
                    run_id,
                    dataset,
                    signal,
                    x_min=float(args['x_min']) if args.get('x_min') is not None else None,
                    x_max=float(args['x_max']) if args.get('x_max') is not None else None,
                    tol_pct=float(args['tol_pct']) if args.get('tol_pct') is not None else 2.0,
                )
            if operation == 'skills':
                try:
                    from spiceowl.skills import list_skills
                    return {'skills': list_skills()}
                except ImportError:
                    return {'skills': []}
            raise SpiceOwlBridgeError('invalid_input', f'Unsupported SpiceOwl direct_read operation: {operation}', 400)
        except DomainError as exc:
            status = {'not_found': 404, 'conflict': 409, 'forbidden': 403}.get(exc.code, 400)
            raise SpiceOwlBridgeError(exc.code, str(exc), status) from exc

    def direct_control(self, operation: str, arguments: dict | None = None, *, extra_frame_ancestors=()) -> dict:
        """Unified control entrypoint for CircuitGit's Codex / ACP Agent & UI."""
        if not isinstance(operation, str) or not operation:
            raise SpiceOwlBridgeError('invalid_input', 'operation is required.', 400)
        args = arguments if isinstance(arguments, dict) else {}
        srv = self._require_running(extra_frame_ancestors=extra_frame_ancestors)
        from spiceowl.domain.common import DomainError

        try:
            if operation == 'instant_report':
                run_id = _require_id(args.get('run_id'), 'run_id')
                saved = srv.direct_manager.render_fast_report(
                    run_id,
                    title=args.get('title'),
                    summary=args.get('summary'),
                    plots=args.get('plots'),
                    source='circuitgit_agent',
                    mode='instant',
                )
                return {'run_id': run_id, 'ai_report': saved}
            if operation == 'save_ai_report':
                run_id = _require_id(args.get('run_id'), 'run_id')
                saved = srv.direct_manager.save_ai_report(
                    run_id,
                    title=args.get('title'),
                    summary=args.get('summary'),
                    html=args.get('html'),
                    markdown=args.get('markdown'),
                    source=args.get('source') or 'circuitgit_agent',
                    mode=args.get('mode') or 'deep',
                )
                return {'run_id': run_id, 'ai_report': saved}
            if operation == 'instant_scope_report':
                scope, project = args.get('scope'), args.get('project')
                if not isinstance(scope, str) or not isinstance(project, str):
                    raise SpiceOwlBridgeError('invalid_input', 'scope and project are required.', 400)
                saved = srv.direct_manager.render_fast_scope_report(
                    scope=scope, project=project, testbench=args.get('testbench'),
                    title=args.get('title'), summary=args.get('summary'),
                    source='circuitgit_agent', mode='instant',
                )
                return {'report': saved}
            if operation == 'save_scope_report':
                scope, project = args.get('scope'), args.get('project')
                if not isinstance(scope, str) or not isinstance(project, str):
                    raise SpiceOwlBridgeError('invalid_input', 'scope and project are required.', 400)
                saved = srv.direct_manager.save_scope_report(
                    scope=scope, project=project, testbench=args.get('testbench'),
                    title=args.get('title'), summary=args.get('summary'),
                    html=args.get('html'), markdown=args.get('markdown'),
                    run_ids=args.get('run_ids'),
                    source=args.get('source') or 'circuitgit_agent',
                    mode=args.get('mode') or 'deep',
                )
                return {'report': saved}
            if operation == 'update_watch_config':
                updates = args.get('updates')
                if not isinstance(updates, dict) or not updates:
                    raise SpiceOwlBridgeError('invalid_input', 'updates must be a non-empty object.', 400)
                return srv.handoff_manager.update_watch_config(
                    updates,
                    source='circuitgit_agent',
                    note=args.get('note'),
                )
            if operation == 'save_watch_script':
                saved = srv.handoff_manager.save_watch_script(
                    code=args.get('code'),
                    edits=args.get('edits'),
                    source='circuitgit_agent',
                    note=args.get('note'),
                    reset=bool(args.get('reset', False)),
                )
                return {'script': saved}
            if operation == 'test_watch_script':
                return {
                    'test_result': srv.handoff_manager.test_watch_script(
                        code=args.get('code'),
                        scenario=args.get('scenario') or 'queue_timeout',
                        log_tail=args.get('log_excerpt') or '',
                        host_pool=srv.controller.hosts.list(),
                    ),
                }
            if operation == 'record_watch_decision':
                ev_id = _require_id(args.get('event_id'), 'event_id')
                outcome = args.get('outcome')
                rationale = args.get('rationale')
                if not isinstance(outcome, str) or not isinstance(rationale, str):
                    raise SpiceOwlBridgeError('invalid_input', 'outcome and rationale are required.', 400)
                return {
                    'event': srv.handoff_manager.record_agent_decision(
                        ev_id,
                        outcome=outcome,
                        rationale=rationale,
                        resource_assessment=args.get('resource_assessment'),
                        config_changes=args.get('config_changes'),
                        new_run_id=args.get('new_run_id'),
                        needs_human_review=bool(args.get('needs_human_review', False)),
                    ),
                }
            if operation == 'run_status':
                run_id = _require_id(args.get('run_id'), 'run_id')
                return {'run': srv.direct_manager.status(run_id)}
            if operation == 'run_collect':
                run_id = _require_id(args.get('run_id'), 'run_id')
                collected = srv.direct_manager.collect(run_id)
                rep = None
                try:
                    rep = srv.direct_manager.report(run_id)
                except DomainError:
                    pass
                return {'run': collected, 'report': rep}
            if operation == 'run_cancel':
                run_id = _require_id(args.get('run_id'), 'run_id')
                return {
                    'cancel': srv.direct_manager.cancel(run_id, action_key=args.get('action_key')),
                    'run': srv.direct_manager.read(run_id),
                }
            if operation == 'sync_circuit':
                return self.sync_circuit(args)
            raise SpiceOwlBridgeError('invalid_input', f'Unsupported SpiceOwl direct_control operation: {operation}', 400)
        except DomainError as exc:
            status = {'not_found': 404, 'conflict': 409, 'forbidden': 403}.get(exc.code, 400)
            raise SpiceOwlBridgeError(exc.code, str(exc), status) from exc

    def waveform_catalog(self, run_id: str, *, allow_remote: bool = False) -> dict:
        """Adapt a SpiceOwl direct run's waveform index into CircuitGit's waveform catalog format."""
        rid = _require_id(run_id, 'run_id')
        srv = self._require_running()
        from spiceowl.domain.common import DomainError
        try:
            idx = srv.direct_manager.waveform_index(rid, allow_remote=allow_remote)
        except DomainError as exc:
            status = {'not_found': 404}.get(exc.code, 400)
            raise SpiceOwlBridgeError(exc.code, str(exc), status) from exc
        datasets = idx.get('datasets') if isinstance(idx.get('datasets'), list) else []
        signals = []
        primary_ds = datasets[0] if datasets else None
        for ds in datasets:
            ds_name = ds.get('name') or ds.get('dataset') or 'tran'
            analysis = ds.get('analysis') or ('tran' if 'tran' in ds_name.lower() else 'ac' if 'ac' in ds_name.lower() else 'dc')
            x_min, x_max = ds.get('x_min'), ds.get('x_max')
            domain = [x_min, x_max] if isinstance(x_min, (int, float)) and isinstance(x_max, (int, float)) else None
            for sig in (ds.get('signals') or []):
                if isinstance(sig, dict):
                    name = str(sig.get('name') or '')
                    unit = str(sig.get('unit') or ('A' if ':i' in name.lower() or name.startswith('I(') else 'V'))
                    quantity = 'current' if unit.upper() == 'A' else 'voltage'
                else:
                    name = str(sig)
                    unit = 'A' if name.startswith('I(') or name.endswith(':p') or name.endswith(':n') else 'V'
                    quantity = 'current' if unit == 'A' else 'voltage'
                if not name:
                    continue
                signals.append({
                    'id': f'{ds_name}::{name}',
                    'dataset': ds_name,
                    'psf_name': name,
                    'label': f'{"I" if quantity == "current" else "V"}({name})' if not name.startswith(('V(', 'I(')) else name,
                    'unit': unit,
                    'quantity': quantity,
                    'analysis': analysis,
                    'status': 'available',
                    'domain': domain,
                })
        return {
            'schema': 'circuitgit.spiceowl-waveform-catalog.v1',
            'run_id': rid,
            'primary_dataset': primary_ds.get('name') if isinstance(primary_ds, dict) else None,
            'datasets': datasets,
            'signals': signals,
        }

    def waveform_window(
        self,
        run_id: str,
        *,
        dataset: str,
        signals: list[str],
        x_min: float | None = None,
        x_max: float | None = None,
        max_points: int = 2000,
    ) -> dict:
        rid = _require_id(run_id, 'run_id')
        if not isinstance(dataset, str) or not dataset.strip():
            raise SpiceOwlBridgeError('invalid_input', 'dataset is required.', 400)
        if not isinstance(signals, list) or not signals or len(signals) > 16 or not all(isinstance(s, str) and s.strip() for s in signals):
            raise SpiceOwlBridgeError('invalid_input', '1..16 signal names are required.', 400)
        srv = self._require_running()
        from spiceowl.domain.common import DomainError
        try:
            return srv.direct_manager.waveform_query(
                rid,
                dataset.strip(),
                [s.strip() for s in signals],
                x_min=x_min,
                x_max=x_max,
                max_points=max(16, min(int(max_points), 10000)),
                mode='auto',
            )
        except DomainError as exc:
            status = {'not_found': 404}.get(exc.code, 400)
            raise SpiceOwlBridgeError(exc.code, str(exc), status) from exc

    def close(self) -> None:
        with self._lock:
            self._closed = True
            srv, thread, ctrl = self._server, self._thread, self._controller
            self._server = self._thread = self._controller = None
        if srv is not None:
            try:
                srv.shutdown()
            except Exception:
                pass
            if thread is not None and thread.is_alive():
                thread.join(timeout=3)
            try:
                srv.server_close()
            except Exception:
                pass
        if ctrl is not None:
            try:
                ctrl.close()
            except Exception:
                pass
