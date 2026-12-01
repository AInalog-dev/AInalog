"""Agent Client Protocol session: a DeepSeek Harness agent behind the workbench UI.

The workbench web panel speaks the event vocabulary produced by ``AiSession``
(``turn/started``, ``item/agentMessage/delta``, ``approval/required``,
``turn/completed``, …). This module keeps that vocabulary while the inference
and tool layer is an ACP agent process instead of a Codex app-server.

Differences that are deliberate, and visible to the caller:

* The agent owns its own sandbox, tools and approvals. Escalations arrive as
  ``session/request_permission`` with exactly two one-shot options; we relay a
  human decision (``allow-once`` / ``reject-once``) instead of executing the
  tool ourselves. A denied request is answered, never retried.
* There is no per-turn dynamic-tool channel. Circuit operations reach the agent
  through an MCP server declared at ``session/new`` (``dsh.mcp_servers``); an
  empty declaration means the agent simply has no circuit tools.
* Prompts settle asynchronously (``session/prompt`` resolves at the end of the
  turn), so the turn receipt is returned immediately and completion arrives as
  ``turn/completed``.
"""
import copy
import json
import re
import threading
import time
from .acp import AcpTransport
from .acp_presets import agent_environment, build_acp_command, canonical_kind, discover_agent
from .ai_prompt import MAX_INPUT_BYTES, build_prompt, safe_error_record
from .dsh import command_line, discover_dsh, mcp_servers, process_environment
from .library import library_identity, source as library_source
from .service import Failure, atom, check, digest

PROTOCOL_VERSION = 1
CLIENT_INFO = {'name': 'circuitgit-workbench', 'version': '0.4.1'}
CLIENT_CAPABILITIES = {'fs': {'readTextFile': False, 'writeTextFile': False}, 'terminal': False}
PERMISSION_MODES = ('manual', 'read_only', 'supervised', 'full_access', 'developer')
TERMINAL_EVENTS = ('turn/completed', 'session/error', 'session/interrupted', 'transport/disconnected',
                   'approval/required', 'approval/resolved')
EFFORT = re.compile(r'[a-z][a-z0-9_]{0,31}')


def model_name(value):
    """ACP model values encode ``[provider, model]`` as JSON; show the model part."""
    try:
        parsed = json.loads(value)
    except (TypeError, ValueError):
        return str(value)[:240]
    if isinstance(parsed, list) and len(parsed) == 2 and all(isinstance(part, str) for part in parsed):
        return parsed[1][:240]
    return str(value)[:240]


def model_provider(value):
    try:
        parsed = json.loads(value)
    except (TypeError, ValueError):
        return None
    if isinstance(parsed, list) and len(parsed) == 2 and all(isinstance(part, str) for part in parsed):
        return parsed[0][:240]
    return None


def _operation(callback=False):
    """Serialise a public session method: hold the lock, count it as live work."""
    def paint(function):
        def wrapper(self, *args, **kwargs):
            with self.lock:
                if not callback:
                    self._require_live()
                self.active_calls += 1
            try:
                return function(self, *args, **kwargs)
            finally:
                with self.lock:
                    self.active_calls -= 1
        wrapper.__name__ = function.__name__
        wrapper.__doc__ = function.__doc__
        return wrapper
    return paint


class AcpSession:
    """One ACP agent process plus the workbench session state around it."""

    def __init__(self, service, transport_factory=AcpTransport, session_id='default'):
        self.service, self.factory = service, transport_factory
        self.session_id = session_id
        self.messages = []
        self.restored = False
        self.updated_at_ms = round(time.time() * 1000)
        self.last_saved = 0
        self.transport = None
        self.acp_session_id = None
        self.agent_info = {}
        self.capabilities = {}
        self.options = []
        self.session_models = {}
        self.runtime_source = 'none'
        self.runtime_launcher = None
        self.agent_kind = canonical_kind(service.config.get('agent_kind') or 'dsh')
        self.metadata_busy = False
        self.metadata_start_failed = False
        self.metadata_error = None
        self.lock = threading.RLock()
        self.connect_lock = threading.RLock()
        self.events = []
        self.counter = 0
        self.pending = {}
        self.turns = {}
        self.turn_keys = {}
        self.state = 'idle'
        self.context = None
        self.request_key = None
        self.turn_id = None
        self.suspension_reason = None
        self.catalog = None
        self.catalog_at = 0
        self.last_model = None
        self.default_model = None
        self.reasoning_effort = None
        self.full_access_authorized = False
        self.message_phases = {}
        self.request_clock = None
        self.timings = {}
        self.last_seen = time.monotonic()
        self.closing = False
        self.deleted = False
        self.close_started = False
        self.active_calls = 0
        self.scratch = service.state / 'acp-scratch'
        self.scratch.mkdir(exist_ok=True)
        self._restore()
        self.watch = threading.Thread(target=self._watch, name='acp-watch', daemon=True)
        self.watch.start()

    # -- session bookkeeping -------------------------------------------
    def _require_live(self):
        check(not self.deleted, 'AI session was deleted from this workbench', 'not_found', 4)
        check(not self.closing, 'AI session is closing', 'conflict', 3)


    def event(self, method, data):
        with self.lock:
            if self.deleted or self.closing:
                return
            self.counter += 1
            row = {'sequence': self.counter, 'method': method, 'params': copy.deepcopy(data),
                   'context_revision': (self.context or {}).get('revision'),
                   'request_key': self.request_key, 'thread_id': self.acp_session_id, 'turn_id': self.turn_id,
                   'session_id': self.session_id, 'timestamp_ms': round(time.time() * 1000),
                   'timings': copy.deepcopy(self.timings)}
            self.events.append(row)
            self.events = self.events[-1500:]
            self.updated_at_ms = row['timestamp_ms']
            if method == 'item/agentMessage/delta':
                item_id = data.get('itemId') or str(self.turn_id)
                mid = str(self.request_key) + ':' + item_id
                message = next((row for row in self.messages if row['id'] == mid), None)
                if message is None:
                    message = {'id': mid, 'role': 'assistant', 'text': '', 'request_key': self.request_key,
                               'item_id': item_id, 'created_at_ms': self.updated_at_ms}
                    self.messages.append(message)
                message['text'] = (message['text'] + str(data.get('delta', '')))[-1048576:]
            self._persist(force=method in TERMINAL_EVENTS)

    def _restore(self):
        path = self.service.state / 'acp-session.json'
        if not path.exists():
            return
        try:
            saved = json.loads(path.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            return
        if saved.get('session_id') != self.session_id:
            return
        self.restored = True
        self.messages = saved.get('messages', [])[-400:]
        self.turns = {turn['key']: turn for turn in saved.get('turns', [])[-400:]}
        self.counter = saved.get('cursor', 0)
        self.updated_at_ms = saved.get('updated_at_ms', self.updated_at_ms)
        self.last_model = saved.get('model')
        self.default_model = saved.get('default_model')
        self.context = {'revision': saved.get('context_revision')}
        self.request_key = saved.get('active_request_key')
        self.state = 'suspended' if saved.get('state') in ('starting', 'running', 'suspended') else 'complete' if self.turns else 'idle'
        self.suspension_reason = 'restart_unfinished' if saved.get('state') in ('starting', 'running') else saved.get('suspension_reason')
        for turn in self.turns.values():
            if turn.get('state') in ('starting', 'running'):
                turn['state'] = 'suspended'
        for entry in saved.get('pending', []):
            entry = copy.deepcopy(entry)
            approval_id = entry.pop('approval_id')
            entry.update(status='suspended', can_approve=False)
            self.pending[approval_id] = entry
        self._persist(force=True)

    def _persist(self, force=False):
        if self.deleted:
            return
        if not force and time.monotonic() - self.last_saved < 0.5:
            return
        self.messages = self.messages[-400:]
        snapshot = {'session_id': self.session_id, 'messages': self.messages,
                    'turns': list(self.turns.values())[-400:], 'cursor': self.counter, 'state': self.state,
                    'updated_at_ms': self.updated_at_ms, 'suspension_reason': self.suspension_reason,
                    'model': self.last_model, 'default_model': self.default_model,
                    'context_revision': (self.context or {}).get('revision'),
                    'active_request_key': self.request_key,
                    'acp_session_id': self.acp_session_id,
                    'pending': [{'approval_id': key, **value} for key, value in self.pending.items()
                                if value['status'] != 'resolved']}
        try:
            atom(self.service.state / 'acp-session.json', snapshot)
            self.last_saved = time.monotonic()
        except OSError:
            pass

    # -- connection ----------------------------------------------------
    def connect(self, executable=None):
        """Spawn the agent and complete ``initialize`` + ``session/new``."""
        with self.connect_lock:
            if self.transport is not None:
                return
            check(not self.metadata_start_failed,
                  'Previous agent startup failed; create a new session instead of replaying', 'conflict', 3)
            if executable is None:
                kind = canonical_kind(self.service.config.get('agent_kind') or 'dsh')
                if kind == 'dsh':
                    discovery, runtime = discover_dsh(self.service.config)
                    info = discovery['dsh']
                else:
                    discovery, runtime = discover_agent(self.service.config, kind=kind)
                    info = discovery.get('agent') or discovery['dsh']
                check(runtime is not None, f'ACP agent ({kind}) is not available: '
                      + (info.get('reason') or 'runtime_unavailable'), 'runtime_unavailable', 4)
                self.runtime_source, self.runtime_launcher = info.get('source', 'none'), info.get('launcher')
                cmd = command_line(runtime, self.service.config) if kind == 'dsh' else build_acp_command(runtime, self.service.config)
                env = process_environment(runtime) if kind == 'dsh' else agent_environment(runtime)
            else:
                runtime = {'kind': self.agent_kind, 'path': executable, 'command': None, 'env': {}}
                self.runtime_source, self.runtime_launcher = 'configured', executable
                cmd = command_line(runtime, self.service.config) if self.agent_kind == 'dsh' else build_acp_command(runtime, self.service.config)
                env = process_environment(runtime) if self.agent_kind == 'dsh' else agent_environment(runtime)
            factory = self.factory
            try:
                transport = factory(cmd, str(self.scratch), self._receive, self._permission, env)
            except OSError as error:
                self.metadata_start_failed = True
                raise Failure('runtime_unavailable', 'Unable to start the ACP agent: '
                              + type(error).__name__, 4) from error
            self.transport = transport
            try:
                reply = transport.call('initialize', {'protocolVersion': PROTOCOL_VERSION,
                                                      'clientCapabilities': CLIENT_CAPABILITIES,
                                                      'clientInfo': CLIENT_INFO})
            except Exception:
                self.metadata_start_failed = True
                self.transport = None
                transport.close()
                raise
            check(isinstance(reply, dict), 'Invalid ACP initialize reply', 'invalid_agent_reply', 4)
            check(reply.get('protocolVersion') == PROTOCOL_VERSION,
                  'Unsupported ACP protocol version: ' + str(reply.get('protocolVersion'))[:40], 'invalid_agent_reply', 4)
            self.agent_info = reply.get('agentInfo') or {}
            self.capabilities = reply.get('agentCapabilities') or {}
            self._open()

    def _mcp_server_entries(self):
        servers = list(mcp_servers(self.service.config))
        http_cfg = self.service.config.get('mcp_http')
        if callable(http_cfg):
            try:
                http_cfg = http_cfg()
            except Exception:
                http_cfg = None
        supports_http = bool((self.capabilities.get('mcpCapabilities') or {}).get('http'))
        if supports_http and isinstance(http_cfg, dict) and http_cfg.get('url') and http_cfg.get('token'):
            existing_names = {row.get('name') for row in servers if isinstance(row, dict)}
            if 'circuitgit' not in existing_names:
                servers.append({
                    'type': 'http',
                    'name': 'circuitgit',
                    'url': str(http_cfg['url']),
                    'headers': [{'name': 'Authorization', 'value': 'Bearer ' + str(http_cfg['token'])}],
                })
        return servers

    def _open(self):
        """Create the agent-side session and read its model/effort selectors."""
        servers = self._mcp_server_entries()
        reply = self.transport.call('session/new', {'cwd': str(self.scratch), 'mcpServers': servers}, timeout=180)
        check(isinstance(reply, dict) and isinstance(reply.get('sessionId'), str) and reply['sessionId'],
              'Invalid ACP session reply', 'invalid_agent_reply', 4)
        self.acp_session_id = reply['sessionId']
        self.session_models = reply.get('models') if isinstance(reply.get('models'), dict) else {}
        self._apply_options(reply.get('configOptions') or [])
        if not self.default_model and isinstance(self.session_models.get('currentModelId'), str):
            self.default_model = model_name(self.session_models['currentModelId'])
            self.last_model = self.last_model or self.default_model
        self.event('session/ready', {'model': self.last_model or self.default_model,
                                     'approvalsReviewer': 'manual',
                                     'agent': {'name': self.agent_info.get('name'),
                                               'version': self.agent_info.get('version'),
                                               'kind': self.agent_kind,
                                               'transport': 'acp-stdio'}})

    def _apply_options(self, options):
        if not isinstance(options, list):
            return
        rows = [row for row in options if isinstance(row, dict) and isinstance(row.get('id'), str)]
        self.options = rows
        model = next((row for row in rows if row['id'] == 'model'), None)
        if model is not None and isinstance(model.get('currentValue'), str):
            self.default_model = model_name(model['currentValue'])
            self.last_model = self.last_model or self.default_model
        effort = next((row for row in rows if row['id'] in ('reasoning_effort', 'thought_level', 'thinking_level')), None)
        if effort is not None and isinstance(effort.get('currentValue'), str):
            self.reasoning_effort = effort['currentValue'] or None
        self.catalog = None
        self.catalog_at = 0

    @_operation()
    def connection(self):
        """Public description of this bridge; no inference is performed."""
        with self.lock:
            declared = self._mcp_server_entries()
            result = {'schema': 'ic.ai.connection.v1', 'session_id': self.session_id,
                      'status': 'configured', 'transport': 'acp', 'tool_protocol': 'mcp',
                      'runtime': {'source': self.runtime_source, 'launcher': self.runtime_launcher,
                                  'reused_rpc': self.transport is not None, 'process_started': self.transport is not None},
                      'agent': {'name': self.agent_info.get('name'), 'version': self.agent_info.get('version'),
                                'kind': self.agent_kind,
                                'protocol_version': PROTOCOL_VERSION,
                                'session_open': self.acp_session_id is not None,
                                'supports_mcp_http': bool((self.capabilities.get('mcpCapabilities') or {}).get('http'))},
                      'tools': {'transport': 'mcp', 'servers': [row['name'] for row in declared],
                                'status': 'declared' if declared else 'unconfigured'},
                      'chat': {'status': 'configured' if self.acp_session_id else 'blocked',
                               'reason': None if self.acp_session_id else 'agent_session_not_open'},
                      'inference': {'checked': False},
                      'errors': [], 'automatic_retry': False}
            if self.metadata_error is not None:
                result['status'] = 'partial'
                result['errors'].append(self.metadata_error)
            return result

    @_operation()
    def models(self, refresh=False):
        """Model selector choices advertised by the agent (configOptions or session.models)."""
        with self.lock:
            if not refresh and self.catalog is not None and time.monotonic() - self.catalog_at < 60:
                return copy.deepcopy(self.catalog)
            self.connect()
            option = next((row for row in self.options if row['id'] == 'model'), None)
            effort = next((row for row in self.options if row['id'] in ('reasoning_effort', 'thought_level', 'thinking_level')), None)
            efforts = []
            for choice in (effort or {}).get('options') or []:
                value = str(choice.get('value') if isinstance(choice, dict) else choice)
                if value and EFFORT.fullmatch(value):
                    efforts.append({'reasoningEffort': value, 'description': (choice or {}).get('name') if isinstance(choice, dict) else None})
            rows, seen = [], set()
            current = None
            source_label = 'acp session/new configOptions'
            if option is not None:
                current = option.get('currentValue')
                for entry in option.get('options') or []:
                    if not isinstance(entry, dict):
                        continue
                    items = entry.get('options') if isinstance(entry.get('options'), list) else [entry]
                    for choice in items:
                        if not isinstance(choice, dict):
                            continue
                        value = choice.get('value')
                        if not isinstance(value, str) or not value or value in seen:
                            continue
                        seen.add(value)
                        rows.append({'id': value, 'model': model_name(value), 'displayName': choice.get('name') or model_name(value),
                                     'description': choice.get('description'), 'isDefault': value == current,
                                     'defaultReasoningEffort': (efforts[0]['reasoningEffort'] if efforts else None),
                                     'supportedReasoningEfforts': copy.deepcopy(efforts), 'inputModalities': ['text']})
            if not rows and isinstance(self.session_models, dict):
                source_label = 'acp session/new models'
                current = self.session_models.get('currentModelId')
                for item in self.session_models.get('availableModels') or []:
                    if not isinstance(item, dict):
                        continue
                    value = item.get('modelId') or item.get('id')
                    if not isinstance(value, str) or not value or value in seen:
                        continue
                    seen.add(value)
                    rows.append({'id': value, 'model': model_name(value), 'displayName': item.get('name') or model_name(value),
                                 'description': item.get('description'), 'isDefault': value == current,
                                 'defaultReasoningEffort': (efforts[0]['reasoningEffort'] if efforts else None),
                                 'supportedReasoningEfforts': copy.deepcopy(efforts), 'inputModalities': ['text']})
            check(rows, 'The agent did not advertise a model selector' if option is None and not self.session_models else 'The agent advertised an empty model catalog',
                  'model_catalog_unavailable', 4)
            self.catalog = {'models': rows, 'provider': model_provider(current) if isinstance(current, str) else None,
                            'default_model': model_name(current) if isinstance(current, str) else None,
                            'inference_verified': False, 'source': source_label}
            self.catalog_at = time.monotonic()
            return copy.deepcopy(self.catalog)

    @_operation()
    def doctor(self):
        """Bounded startup report: transport, session, selectors, MCP declaration."""
        with self.lock:
            report = {'schema': 'ic.ai.dsh-doctor.v1', 'status': 'ok', 'transport': 'acp-stdio',
                      'protocol_version': PROTOCOL_VERSION, 'agent': copy.deepcopy(self.agent_info),
                      'session_open': self.acp_session_id is not None, 'state': self.state,
                      'automatic_retry': False, 'errors': []}
            try:
                self.connect()
                report['models_available'] = bool(self.options)
                report['mcp_servers'] = [row['name'] for row in mcp_servers(self.service.config)]
            except Failure as error:
                report['status'] = 'failed'
                report['errors'].append({'code': error.code, 'message': str(error)[:2000]})
            return report

    @_operation()
    def image(self, image_id):
        """No native image channel over ACP v1 in this bridge."""
        check(isinstance(image_id, str) and 0 < len(image_id) <= 240, 'An image id is required')
        raise Failure('unsupported_image', 'This bridge does not exchange images with the agent', 4)

    # -- approvals -----------------------------------------------------
    def _permission(self, message):
        """Answer an agent permission request, or park it for an explicit decision."""
        params = message.get('params') or {}
        tool = params.get('toolCall') or {}
        options = [row for row in (params.get('options') or []) if isinstance(row, dict) and isinstance(row.get('optionId'), str)]
        allow = next((row['optionId'] for row in options if row.get('kind') == 'allow_once'), None)
        reject = next((row['optionId'] for row in options if row.get('kind') == 'reject_once'), None)
        if allow is None:
            return None
        title = str(tool.get('title') or 'agent tool')[:240]
        token = digest([self.acp_session_id, tool.get('toolCallId'), message.get('id')])
        with self.lock:
            receipt = self.turns.get(self.request_key) or {}
            mode = receipt.get('permission_mode') or 'manual'
            auto = None
            if mode in ('full_access', 'developer') and (mode == 'developer' or self.full_access_authorized):
                auto = 'approve'
            elif mode == 'read_only' and reject is not None:
                auto = 'deny'
            if auto is not None:
                self.pending[token] = {'kind': 'agent', 'tool': title, 'status': 'resolved', 'decision': auto,
                                       'automatic': True, 'request_key': self.request_key, 'can_approve': False,
                                       'session_id': self.session_id}
            else:
                self.pending[token] = {'kind': 'agent', 'rid': message.get('id'), 'tool': title, 'allow': allow,
                                       'reject': reject, 'status': 'pending', 'request_key': self.request_key,
                                       'can_approve': True, 'session_id': self.session_id,
                                       'summary': str(tool.get('kind') or 'tool')[:120]}
        if auto is not None:
            option = allow if auto == 'approve' else reject
            self.event('approval/resolved', {'approval_id': token, 'decision': 'approve' if auto == 'approve' else 'deny',
                                             'automatic': True, 'tool': title})
            return {'outcome': {'outcome': 'selected', 'optionId': option}}
        self.event('approval/required', {'approval_id': token, **self.pending[token]})
        return None

    @_operation()
    def approve(self, approval_id, decision):
        check(isinstance(approval_id, str) and 0 < len(approval_id) <= 240, 'An approval id is required')
        check(decision in ('approve', 'deny'), 'Decision must be approve or deny')
        with self.lock:
            entry = self.pending.get(approval_id)
            check(entry is not None, 'Unknown approval id', 'not_found', 4)
            check(entry['status'] == 'pending', 'This approval was already resolved or is no longer actionable', 'conflict', 3)
            check(entry.get('can_approve') is True, 'This bridge cannot approve that request', 'forbidden', 4)
            entry['status'] = 'resolving'
            transport, rid = self.transport, entry.get('rid')
            option = entry['allow'] if decision == 'approve' else entry.get('reject')
            check(option is not None, 'The agent did not offer that decision', 'conflict', 3)
        try:
            transport.respond(rid, {'outcome': {'outcome': 'selected', 'optionId': option}})
        except Exception as error:
            with self.lock:
                entry.update(status='suspended', can_approve=False)
                self.state = 'suspended'
                self.suspension_reason = 'approval_failed'
            self.event('session/error', {'message': 'Approval could not be delivered: ' + type(error).__name__,
                                         'automatic_retry': False})
            raise Failure('approval_failed', 'Approval could not be delivered to the agent', 75) from error
        with self.lock:
            entry.update(status='resolved', decision=decision, automatic=False)
        self.event('approval/resolved', {'approval_id': approval_id, 'decision': decision, 'automatic': False})
        return {'approval_id': approval_id, 'decision': decision, 'status': 'resolved'}

    # -- turn ----------------------------------------------------------
    @_operation()
    def turn(self, message, context, key, model=None, images=None,
             reasoning_effort=None, permission_mode=None):
        check(isinstance(message, str) and len(message) <= 24000, 'Message must contain at most 24000 characters')
        check(isinstance(key, str) and 8 <= len(key) <= 160, 'Turn key must contain 8..160 characters')
        check(model is None or isinstance(model, str) and 0 < len(model) <= 240, 'Model must be a catalog id or null')
        check(not images, 'Image attachments are not supported by this bridge', 'unsupported_image', 4)
        effort = reasoning_effort
        mode = 'manual' if permission_mode is None else permission_mode
        check(effort is None or effort == 'model_default' or isinstance(effort, str) and EFFORT.fullmatch(effort),
              'Reasoning effort must be null, model_default, or a supported value', 'invalid_reasoning_effort', 4)
        check(isinstance(mode, str) and mode in PERMISSION_MODES,
              'Permission mode must be one of ' + ', '.join(PERMISSION_MODES), 'invalid_permission_mode', 4)
        check(isinstance(context, dict) and context.get('version') == 1, 'Explicit context adapter version 1 required')
        check(context.get('mode') not in ('mock', 'offline', 'connecting'),
              'Public/offline fixture context cannot be used as a live design', 'forbidden', 4)
        project = context.get('project') or {}
        file = context.get('file') or {}
        check(not file.get('dirty'), 'Unsaved editor changes: save/review before starting AI work', 'conflict', 3)
        check(not file.get('hashPending') and file.get('currentTextSha256') == file.get('persistedSha256'),
              'Editor hash is pending or differs from persisted source', 'conflict', 3)
        fingerprint = digest(['ic.ai.acp-turn.v1', message, context, model,
                              {'reasoning_effort': effort, 'permission_mode': mode}])
        receipt_path = self.service.state / 'ai-turns' / (digest(key) + '.json')
        with self.lock:
            if key not in self.turns and receipt_path.exists():
                try:
                    self.turns[key] = json.loads(receipt_path.read_text(encoding='utf-8'))
                except (OSError, ValueError):
                    pass
            if key in self.turns:
                check(self.turns[key].get('fingerprint') == fingerprint, 'Turn key reused with changed input', 'conflict', 3)
                return self.turns[key]
            self._require_live()
            check(self.state in ('idle', 'complete') and not self.metadata_busy,
                  'AI session busy or suspended; do not replay', 'conflict', 3)
            check(not any(entry.get('status') != 'resolved' for entry in self.pending.values()),
                  'Unresolved approvals block a new turn', 'conflict', 3)
            if mode == 'full_access':
                check(self.full_access_authorized is True,
                      'Full-access mode requires explicit user authorization in the web UI first.',
                      'full_access_not_authorized', 4)
        self.connect()
        started = time.monotonic()
        if context.get('onboarding') is not None:
            raise Failure('unsupported_context', 'Onboarding context is Codex-specific in this release', 4)
        if isinstance(project.get('id'), str) and project['id'].startswith('library:'):
            check(context.get('library') == library_identity(project['id']), 'Library context identity mismatch', 'conflict', 3)
            actual = library_source(self.service, project['id'], file.get('path'))
        else:
            actual = self.service.call('read', {'project_id': project.get('id'),
                                               **({'path': file['path']} if file.get('path') else {})})
        check(file.get('baseCommit') == actual['file']['base_commit'] and file.get('persistedSha256') == actual['file']['sha256'],
              'Context commit/hash changed; refresh context', 'conflict', 3)
        self.timings['source_read_ms'] = round((time.monotonic() - started) * 1000)
        prompt, prompt_info = build_prompt(message, context, actual,
                                           [row for row in self.messages if row['request_key'] != key],
                                           permission_mode=mode)
        check(len(prompt.encode('utf-8')) <= MAX_INPUT_BYTES, 'Prompt exceeds the input limit', 'input_too_large', 4)
        with self.lock:
            check(self.state in ('idle', 'complete') and not self.metadata_busy,
                  'AI session busy or suspended; do not replay', 'conflict', 3)
            self.state = 'starting'
            self.suspension_reason = None
            self.context = copy.deepcopy(context)
            self.request_key = key
            self.turn_id = None
            self.request_clock = time.monotonic()
            self.timings = {'source_read_ms': self.timings.get('source_read_ms', 0)}
            receipt = {'key': key, 'fingerprint': fingerprint, 'state': 'starting', 'automatic_retry': False,
                       'event_cursor': self.counter, 'started_at_ms': round(time.time() * 1000),
                       'reasoning_effort': effort, 'permission_mode': mode, 'prompt': prompt_info,
                       'transport': 'acp', 'acp_session_id': self.acp_session_id,
                       'thread_id': self.acp_session_id, 'turn_id': None}
            self.turns[key] = receipt
            self.messages.append({'id': key + ':user', 'role': 'user', 'text': message, 'request_key': key,
                                  'created_at_ms': receipt['started_at_ms']})
            self._persist(force=True)
        try:
            atom(receipt_path, receipt)
            self._select(model, effort, mode)
            self.turn_id = 'turn-' + digest([key, self.acp_session_id])[:16]
            self.turn_keys[self.turn_id] = key
            with self.lock:
                receipt.update(state='running', turn_id=self.turn_id, model=self.last_model)
                if self.state == 'starting':
                    self.state = 'running'
                # ACP turns are long; the browser heartbeat only starts once the client polls.
                self.last_seen = time.monotonic()
                self._persist(force=True)
            self.event('turn/started', {'turn': {'id': self.turn_id, 'status': 'in_progress'}})
            self.transport.call_async('session/prompt', {'sessionId': self.acp_session_id,
                                                         'prompt': [{'type': 'text', 'text': prompt}]},
                                      lambda reply: self._settled(key, reply))
            atom(receipt_path, receipt)
            return receipt
        except Exception as error:
            record = safe_error_record(error)
            with self.lock:
                self.state = 'suspended'
                self.suspension_reason = 'operation_error'
                receipt.update(state='suspended', error=record['message'], error_record=record,
                               timings=copy.deepcopy(self.timings))
            atom(receipt_path, receipt)
            self.event('session/error', {'message': record['message'], 'error': record, 'automatic_retry': False})
            raise

    def _select(self, model, effort, mode):
        """Apply turn-level model/effort selection through ACP configOptions or session/set_model."""
        has_model_option = any(row.get('id') == 'model' for row in self.options)
        effort_opt = next((row for row in self.options if row.get('id') in ('reasoning_effort', 'thought_level', 'thinking_level')), None)
        changes = []
        if model is not None:
            catalog = self.models(refresh=True)
            check(any(row['id'] == model for row in catalog['models']),
                  'Unknown model id; choose from the current agent catalog', 'invalid_model', 4)
            if has_model_option:
                changes.append(('model', model))
            else:
                self.transport.call('session/set_model', {'sessionId': self.acp_session_id, 'modelId': model})
        if effort is not None and effort != 'model_default':
            effort_id = effort_opt['id'] if effort_opt is not None else 'reasoning_effort'
            changes.append((effort_id, effort))
        for config_id, value in changes:
            reply = self.transport.call('session/set_config_option',
                                        {'sessionId': self.acp_session_id, 'configId': config_id, 'value': value})
            if isinstance(reply, dict) and reply.get('configOptions') is not None:
                self._apply_options(reply['configOptions'])
        with self.lock:
            if model is not None:
                self.last_model = model_name(model)
            if effort is not None:
                self.reasoning_effort = None if effort == 'model_default' else effort

    def _settled(self, key, reply):
        """``session/prompt`` resolved: convert its stop reason into a terminal event."""
        error = reply.get('error') if isinstance(reply, dict) else None
        result = (reply or {}).get('result') if isinstance(reply, dict) else None
        stop = (result or {}).get('stopReason') if isinstance(result, dict) else None
        with self.lock:
            receipt = self.turns.get(key)
            if self.request_key != key:
                return
            if error is not None:
                message = str((error.get('message') if isinstance(error, dict) else error) or 'Agent turn failed')[:2000]
                self.state = 'suspended'
                self.suspension_reason = 'model_failure'
                status = 'failed'
            elif stop == 'cancelled':
                # The user stopped the turn and the agent settled back to idle, so the next
                # message can go straight through: a cancel is not a broken session.
                status = 'cancelled'
                self.state = 'complete'
                self.suspension_reason = None
                message = None
            elif stop == 'end_turn':
                status = 'completed'
                self.state = 'complete'
                self.suspension_reason = None
                message = None
            else:
                status = 'suspended'
                self.state = 'suspended'
                self.suspension_reason = 'turn_failed'
                message = None
            if self.request_clock is not None:
                self.timings['request_elapsed_ms'] = round((time.monotonic() - self.request_clock) * 1000)
            if isinstance(receipt, dict):
                receipt['state'] = self.state
                receipt['timings'] = copy.deepcopy(self.timings)
                receipt.update(terminal_status=status, stop_reason=stop)
                if message:
                    receipt['error'] = message
        self.event('turn/completed', {'turn': {'id': self.turn_id, 'status': status,
                                              **({'error': {'message': message}} if message else {})}})
        with self.lock:
            if isinstance(self.turns.get(key), dict):
                atom(self.service.state / 'ai-turns' / (digest(key) + '.json'), self.turns[key])
        self._persist(force=True)

    # -- agent notifications -------------------------------------------
    def _receive(self, message):
        method, params = message.get('method'), message.get('params') or {}
        if method == 'transport/disconnected':
            with self.lock:
                if self.closing:
                    return
                self.state = 'suspended'
                self.suspension_reason = 'transport_disconnected'
                for entry in self.pending.values():
                    if entry.get('status') in ('pending', 'resolving'):
                        entry.update(status='suspended', can_approve=False)
            self.event(method, params)
            return
        with self.lock:
            incoming = params.get('sessionId')
            if incoming and self.acp_session_id and incoming != self.acp_session_id:
                return
        if method == 'session/update':
            self._update(params.get('update') or {})
        elif method == 'session/request_permission':
            self._permission(message)

    def _update(self, update):
        kind = update.get('sessionUpdate')
        if kind == 'agent_message_chunk':
            content = update.get('content') or {}
            if isinstance(content, dict) and content.get('type') == 'text':
                self.event('item/agentMessage/delta', {'itemId': update.get('messageId') or str(self.turn_id),
                                                       'delta': content.get('text', '')})
        elif kind == 'agent_thought_chunk':
            content = update.get('content') or {}
            if isinstance(content, dict) and content.get('type') == 'text':
                self.event('turn/thought/delta', {'delta': content.get('text', '')})
        elif kind == 'tool_call':
            call_id = update.get('toolCallId')
            self.event('tool/call', {'tool': str(update.get('title') or 'tool')[:240],
                                     'call_id': call_id, 'tool_call_id': call_id, 'status': update.get('status'),
                                     'kind': update.get('kind'), 'input': update.get('rawInput')})
        elif kind == 'tool_call_update':
            text = []
            for block in update.get('content') or []:
                inner = (block or {}).get('content') or {}
                if isinstance(inner, dict) and inner.get('type') == 'text':
                    text.append(str(inner.get('text') or ''))
            call_id = update.get('toolCallId')
            self.event('tool/result', {'tool': str(update.get('title') or 'tool')[:240],
                                       'call_id': call_id, 'tool_call_id': call_id, 'status': update.get('status'),
                                       'result': ''.join(text)[:200000]})
        elif kind == 'usage_update':
            self.event('turn/usage/updated', {'used': update.get('used'), 'size': update.get('size')})
        elif kind == 'config_option_update':
            self._apply_options(update.get('configOptions') or [])

    # -- polling and control -------------------------------------------
    @_operation()
    def history(self):
        with self.lock:
            self.last_seen = time.monotonic()
            return copy.deepcopy({'session_id': self.session_id, 'messages': self.messages,
                                  'turns': list(self.turns.values()), 'cursor': self.counter, 'state': self.state,
                                  'context_revision': (self.context or {}).get('revision'),
                                  'active_request_key': self.request_key, 'active_turn_id': self.turn_id,
                                  'thread_id': self.acp_session_id,
                                  'model': self.last_model or self.default_model,
                                  'agent': {'name': self.agent_info.get('name'), 'version': self.agent_info.get('version'),
                                            'transport': 'acp-stdio'},
                                  'full_access_authorized': bool(self.full_access_authorized),
                                  'recovery': self._recovery(active_allowance=1),
                                  'pending': [{'approval_id': key, **value} for key, value in self.pending.items()
                                              if value['status'] != 'resolved']})

    @_operation()
    def poll(self, after):
        with self.lock:
            self.last_seen = time.monotonic()
            check(after >= 0, 'Invalid event cursor')
            gap = bool(self.events and after < self.events[0]['sequence'] - 1)
            return {'events': [row for row in self.events if row['sequence'] > after], 'cursor': self.counter,
                    'state': self.state, 'gap': gap, 'recovery': self._recovery(active_allowance=1),
                    'pending': [{'approval_id': key, **value} for key, value in self.pending.items()
                                if value['status'] != 'resolved']}

    def _recovery(self, active_allowance=0):
        result = {'can_resume': False, 'reason': 'session_not_suspended', 'expected_turn_id': None}
        if self.deleted or self.closing:
            return {'can_resume': False, 'reason': 'session_unavailable', 'expected_turn_id': None}
        if self.state != 'suspended':
            return result
        if any(entry.get('status') != 'resolved' for entry in self.pending.values()):
            return {'can_resume': False, 'reason': 'unresolved_approval', 'expected_turn_id': None}
        if self.metadata_busy or self.active_calls > active_allowance:
            return {'can_resume': False, 'reason': 'session_busy', 'expected_turn_id': None}
        receipt = self.turns.get(self.request_key)
        if not isinstance(receipt, dict):
            return {'can_resume': False, 'reason': 'unknown_outcome', 'expected_turn_id': None}
        if self.suspension_reason not in ('model_failure', 'turn_failed', 'cancelled', 'user_interrupt'):
            return {'can_resume': False, 'reason': self.suspension_reason or 'unknown_outcome', 'expected_turn_id': None}
        terminal = receipt.get('terminal_status')
        if terminal not in ('failed', 'cancelled', 'suspended'):
            return {'can_resume': False, 'reason': 'unknown_outcome', 'expected_turn_id': None}
        return {'can_resume': True, 'reason': 'model_failure' if terminal == 'failed' else 'interrupted',
                'expected_turn_id': receipt.get('turn_id')}

    @_operation()
    def resume(self, expected_turn_id):
        """Reopen input after a proven failed turn; the failed request is never replayed."""
        check(isinstance(expected_turn_id, str) and 0 < len(expected_turn_id) <= 240,
              'An explicit completed turn id is required')
        with self.lock:
            recovery = self._recovery(active_allowance=1)
            if not recovery['can_resume'] or recovery['expected_turn_id'] != expected_turn_id:
                reason = recovery['reason'] if not recovery['can_resume'] else 'stale_turn'
                raise Failure('conflict', 'Session cannot resume: ' + reason, 3, {'reason': reason})
            self.request_key = None
            self.turn_id = None
            self.request_clock = None
            self.state = 'complete'
            self.suspension_reason = None
            self._persist(force=True)
        self.event('session/resumed', {'completed_turn_id': expected_turn_id, 'history_retained': True,
                                       'automatic_retry': False})
        return {'session_id': self.session_id, 'state': 'complete', 'resumed': True, 'automatic_retry': False,
                'history_retained': True, 'completed_turn_id': expected_turn_id}

    @_operation()
    def permission_state(self):
        with self.lock:
            self.last_seen = time.monotonic()
            return {'full_access_authorized': bool(self.full_access_authorized),
                    'available_modes': ['manual', 'read_only', 'supervised', 'full_access']}

    @_operation()
    def set_full_access(self, enabled, confirmed_full_access=False):
        check(type(enabled) is bool, 'enabled must be a boolean')
        check(type(confirmed_full_access) is bool, 'confirmed_full_access must be a boolean')
        if enabled:
            check(confirmed_full_access is True,
                  'Enabling full-access mode requires explicit user confirmation (confirmed_full_access=true).',
                  'full_access_confirmation_required', 4)
        with self.lock:
            self.full_access_authorized = bool(enabled)
            self.last_seen = time.monotonic()
            state = {'full_access_authorized': bool(self.full_access_authorized),
                     'available_modes': ['manual', 'read_only', 'supervised', 'full_access']}
            self._persist(force=True)
        self.event('permission/updated', {'full_access_authorized': state['full_access_authorized']})
        return state

    @_operation()
    def interrupt(self, reason='user_interrupt'):
        with self.lock:
            previous = self.state
            self.state = 'suspended'
            self.suspension_reason = reason
            for entry in self.pending.values():
                if entry.get('status') == 'pending':
                    entry.update(status='suspended', can_approve=False)
            sid = self.acp_session_id
        if sid:
            try:
                self.transport.notify('session/cancel', {'sessionId': sid})
            except Exception:
                pass
        self.event('session/interrupted', {'reason': reason, 'previous_state': previous,
                                           'simulation_cancelled': False, 'automatic_retry': False})
        return {'state': self.state, 'simulation_cancelled': False}

    def _watch(self):
        while not self.closing:
            time.sleep(1)
            if self.state in ('running', 'starting') and time.monotonic() - self.last_seen > 30:
                try:
                    self.interrupt('browser_heartbeat_lost')
                except Exception:
                    with self.lock:
                        self.state = 'suspended'
                        self.suspension_reason = 'browser_heartbeat_lost'

    def close(self):
        with self.lock:
            if self.close_started:
                return
            self.close_started = True
            self.closing = True
            if self.state in ('starting', 'running'):
                self.state = 'suspended'
                self.suspension_reason = 'shutdown_unfinished'
                for entry in self.pending.values():
                    if entry.get('status') in ('pending', 'resolving'):
                        entry.update(status='suspended', can_approve=False)
            self._persist(force=True)
            transport = self.transport
        if transport is not None:
            transport.close()
