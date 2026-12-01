"""Real-time AI <-> UI co-design event bus and SPICE/Spectre/RNL parameter diff extractor.

Zero third-party dependencies (Python stdlib only, cross-platform).
Allows every AI action — whether initiated by in-browser Web AI, external MCP
agents, local ngspice runs, or SpiceOwl — to stream structured step updates over
SSE (`/api/workspace/events`) so the schematic, simulation config, and waveform
panels stay synchronized in real time.
"""

from __future__ import annotations

from collections import deque
import datetime
import hashlib
import json
import re
import threading
from typing import Any


VALID_KINDS = frozenset({
    'schematic_edit',
    'sim_config_edit',
    'sim_run_start',
    'sim_run_done',
    'waveform_focus',
    'step_note',
})

VALID_ACTORS = frozenset({'ai', 'human', 'system'})

_PARAM_ASSIGN_RE = re.compile(r'([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([^\s,;()]+)')
_ANALYSIS_PREFIX_RE = re.compile(
    r'^(?:\.(ac|tran|dc|op|noise|pz|tf|sens|step)\b|([A-Za-z_][A-Za-z0-9_]*)\s+(ac|tran|dc|noise|sp|pss|pac|pnoise)\b)',
    re.IGNORECASE,
)


def _utc_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def _strip_inline_comment(line: str) -> str:
    # Strip Spectre // and SPICE ; inline comments outside quotes.
    for marker in ('//', ';'):
        idx = line.find(marker)
        if idx >= 0:
            line = line[:idx]
    return line.strip()


def parse_netlist_summary(text: str) -> dict[str, dict[str, Any]]:
    """Extract parameters, devices (with params), and analysis statements from SPICE/Spectre/RNL text."""
    params: dict[str, str] = {}
    devices: dict[str, dict[str, Any]] = {}
    analyses: dict[str, str] = {}
    if not isinstance(text, str) or not text:
        return {'params': params, 'devices': devices, 'analyses': analyses}

    raw_lines = text.replace('\r\n', '\n').replace('\r', '\n').split('\n')
    # Join SPICE '+' continuation lines.
    logical: list[str] = []
    for raw in raw_lines:
        s = raw.strip()
        if not s or s.startswith('*') or s.startswith('//'):
            continue
        if s.startswith('+') and logical:
            logical[-1] = logical[-1] + ' ' + s[1:].strip()
        else:
            logical.append(s)

    for raw in logical:
        line = _strip_inline_comment(raw)
        if not line:
            continue
        low = line.lower()

        # Global parameters: `.param ...` or `parameters ...`
        if low.startswith('.param ') or low.startswith('parameters '):
            body = line.split(None, 1)[1] if ' ' in line else ''
            for k, v in _PARAM_ASSIGN_RE.findall(body):
                params[k] = v
            continue

        # Skip simulator directives / subckt headers / models / control blocks
        if low.startswith((
            'simulator ', 'global ', 'include ', 'ahdl_include ', 'subckt ', 'ends',
            'save ', 'saveoptions ', 'options ', '.model ', '.subckt ', '.ends',
            '.include ', '.lib ', '.option', '.control', '.endc', '.end', '.meas',
            '.print', '.plot', '.save', '.ic', '.nodeset', 'model ', 'section ',
        )):
            continue

        # Analysis lines
        am = _ANALYSIS_PREFIX_RE.match(line)
        if am:
            kind = (am.group(1) or am.group(3) or 'analysis').lower()
            name = (am.group(2) or kind).lower()
            analyses[f'{kind}:{name}'] = ' '.join(line.split())
            continue

        # Device instance lines (both Spectre `M1 (d g s b) nmos w=12u l=0.5u` and SPICE `M1 d g s b nmos w=12u l=0.5u`)
        toks = line.split()
        if len(toks) < 3:
            continue
        inst = toks[0]
        if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_.$:-]*', inst):
            continue
        # Spectre parenthesized terminals
        kv = dict(_PARAM_ASSIGN_RE.findall(line))
        # Capture positional value for passive/source SPICE devices like `R0 in out 1k` or `C0 out 0 1p`
        if not kv and inst[0].upper() in ('R', 'C', 'L', 'I', 'V') and len(toks) >= 4:
            kv['value'] = toks[3]
        devices[inst] = {
            'line': ' '.join(toks),
            'params': kv,
        }

    return {'params': params, 'devices': devices, 'analyses': analyses}


def extract_netlist_param_changes(before_text: str, after_text: str, *, max_items: int = 40) -> list[dict[str, Any]]:
    """Compute structured parameter/device/analysis changes between two netlist revisions."""
    if before_text == after_text:
        return []
    old = parse_netlist_summary(before_text or '')
    new = parse_netlist_summary(after_text or '')
    changes: list[dict[str, Any]] = []

    # 1. Design variables (.param / parameters)
    for name in sorted(set(old['params']) | set(new['params'])):
        ov = old['params'].get(name)
        nv = new['params'].get(name)
        if ov == nv:
            continue
        action = 'added' if ov is None else ('removed' if nv is None else 'modified')
        changes.append({
            'target': name,
            'kind': 'param',
            'action': action,
            'param': name,
            'before': ov,
            'after': nv,
        })

    # 2. Device instances & per-device parameters
    for inst in sorted(set(old['devices']) | set(new['devices'])):
        od = old['devices'].get(inst)
        nd = new['devices'].get(inst)
        if od is None and nd is not None:
            changes.append({
                'target': inst,
                'kind': 'device',
                'action': 'added',
                'before': None,
                'after': nd['line'],
            })
            continue
        if nd is None and od is not None:
            changes.append({
                'target': inst,
                'kind': 'device',
                'action': 'removed',
                'before': od['line'],
                'after': None,
            })
            continue
        if od['line'] == nd['line']:
            continue
        op = od['params']
        np = nd['params']
        param_diffs = []
        for pk in sorted(set(op) | set(np)):
            if op.get(pk) != np.get(pk):
                param_diffs.append({
                    'target': inst,
                    'kind': 'device',
                    'action': 'modified',
                    'param': pk,
                    'before': op.get(pk),
                    'after': np.get(pk),
                })
        if param_diffs:
            changes.extend(param_diffs)
        else:
            changes.append({
                'target': inst,
                'kind': 'device',
                'action': 'modified',
                'before': od['line'],
                'after': nd['line'],
            })

    # 3. Analysis statements
    for ak in sorted(set(old['analyses']) | set(new['analyses'])):
        oa = old['analyses'].get(ak)
        na = new['analyses'].get(ak)
        if oa == na:
            continue
        action = 'added' if oa is None else ('removed' if na is None else 'modified')
        changes.append({
            'target': ak,
            'kind': 'analysis',
            'action': action,
            'before': oa,
            'after': na,
        })

    return changes[:max_items]


def _summarize_changes(changes: list[dict[str, Any]]) -> str:
    if not changes:
        return ''
    parts = []
    for item in changes[:4]:
        target = str(item.get('target') or '')
        action = item.get('action')
        param = item.get('param')
        if action == 'added':
            parts.append(f'+{target}')
        elif action == 'removed':
            parts.append(f'-{target}')
        elif param and item.get('before') is not None and item.get('after') is not None:
            label = target if param == target else f'{target}.{param}'
            parts.append(f'{label}: {item["before"]} → {item["after"]}')
        elif target:
            parts.append(f'{target} 已更新')
    suffix = f' 等 {len(changes)} 项' if len(changes) > 4 else ''
    return ' · '.join(parts) + suffix


class WorkspaceEventBus:
    """Thread-safe ring buffer + SSE pub/sub broker for real-time AI <-> UI co-design."""

    def __init__(self, *, max_events: int = 250):
        self._cond = threading.Condition()
        self._events: deque[dict[str, Any]] = deque(maxlen=max(20, int(max_events)))
        self._seq = 0
        self._closed = False
        self._snapshots: dict[str, str] = {}

    @property
    def seq(self) -> int:
        with self._cond:
            return self._seq

    def close(self) -> None:
        with self._cond:
            self._closed = True
            self._cond.notify_all()

    def record_snapshot(self, key: str, text: str) -> None:
        if not key or not isinstance(text, str):
            return
        with self._cond:
            self._snapshots[str(key)] = text

    def publish(
        self,
        kind: str,
        *,
        title: str = '',
        actor: str = 'ai',
        project_id: str | None = None,
        file_path: str | None = None,
        source_sha256: str | None = None,
        changes: list[dict[str, Any]] | None = None,
        sim: dict[str, Any] | None = None,
        waveforms: dict[str, Any] | None = None,
        step: dict[str, Any] | None = None,
        meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        clean_kind = str(kind or 'step_note').strip()
        if clean_kind not in VALID_KINDS:
            raise ValueError(f'Unsupported workspace event kind: {clean_kind}')
        clean_actor = str(actor or 'ai').strip().lower()
        if clean_actor not in VALID_ACTORS:
            clean_actor = 'ai'
        clean_changes = list(changes[:40]) if isinstance(changes, list) else []
        clean_title = str(title or '').strip()
        if not clean_title and clean_changes:
            clean_title = _summarize_changes(clean_changes)
        if not clean_title:
            clean_title = {
                'schematic_edit': '电路源码已更新',
                'sim_config_edit': '仿真配置已更新',
                'sim_run_start': '开始执行仿真运行',
                'sim_run_done': '仿真运行完成',
                'waveform_focus': '聚焦波形分析视图',
                'step_note': '协同步骤记录',
            }.get(clean_kind, clean_kind)

        with self._cond:
            self._seq += 1
            event: dict[str, Any] = {
                'schema': 'chipdock.workspace-event.v1',
                'seq': self._seq,
                'ts': _utc_now(),
                'actor': clean_actor,
                'kind': clean_kind,
                'title': clean_title[:240],
                'project_id': str(project_id) if project_id else None,
                'file_path': str(file_path) if file_path else None,
                'source_sha256': str(source_sha256) if source_sha256 else None,
                'changes': clean_changes,
                'sim': dict(sim) if isinstance(sim, dict) else None,
                'waveforms': dict(waveforms) if isinstance(waveforms, dict) else None,
                'step': dict(step) if isinstance(step, dict) else None,
                'meta': dict(meta) if isinstance(meta, dict) else None,
            }
            self._events.append(event)
            self._cond.notify_all()
            return dict(event)

    def publish_source_edit(
        self,
        *,
        project_id: str | None,
        file_path: str,
        new_text: str,
        before_text: str | None = None,
        actor: str = 'ai',
        title: str = '',
        meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        key = f'{project_id or ""}:{file_path}'
        with self._cond:
            prev = before_text if isinstance(before_text, str) else self._snapshots.get(key, '')
            self._snapshots[key] = new_text
        changes = extract_netlist_param_changes(prev, new_text)
        sha = hashlib.sha256(new_text.encode('utf-8')).hexdigest()
        return self.publish(
            'schematic_edit',
            title=title or _summarize_changes(changes) or f'更新电路源码 {file_path}',
            actor=actor,
            project_id=project_id,
            file_path=file_path,
            source_sha256=sha,
            changes=changes,
            meta=meta,
        )

    def list_events(self, *, after: int = 0, limit: int = 80) -> dict[str, Any]:
        bound = max(1, min(200, int(limit)))
        with self._cond:
            items = [dict(e) for e in self._events if e['seq'] > after]
            if len(items) > bound:
                items = items[-bound:]
            return {
                'schema': 'chipdock.workspace-activity.v1',
                'latest_seq': self._seq,
                'events': items,
            }

    def wait_events(self, after: int = 0, *, timeout: float = 15.0) -> list[dict[str, Any]]:
        with self._cond:
            items = [dict(e) for e in self._events if e['seq'] > after]
            if items or self._closed:
                return items
            self._cond.wait(timeout=max(0.05, float(timeout)))
            return [dict(e) for e in self._events if e['seq'] > after]

    def stream_sse(self, handler, *, after: int = 0, heartbeat_s: float = 15.0) -> None:
        handler.send_response(200)
        handler.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        handler.send_header('Cache-Control', 'no-store')
        handler.send_header('Connection', 'keep-alive')
        handler.send_header('X-Accel-Buffering', 'no')
        handler.end_headers()
        cursor = max(0, int(after))
        try:
            handler.wfile.write(f': connected latest={self.seq}\n\n'.encode('utf-8'))
            handler.wfile.flush()
            while True:
                with self._cond:
                    if self._closed:
                        break
                batch = self.wait_events(cursor, timeout=heartbeat_s)
                if batch:
                    for ev in batch:
                        cursor = max(cursor, int(ev['seq']))
                        payload = json.dumps(ev, ensure_ascii=False)
                        frame = f'id: {ev["seq"]}\nevent: {ev["kind"]}\ndata: {payload}\n\n'
                        handler.wfile.write(frame.encode('utf-8'))
                    handler.wfile.flush()
                else:
                    handler.wfile.write(b': ping\n\n')
                    handler.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            return
