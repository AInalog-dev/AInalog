"""Newline-delimited JSON-RPC transport for an ACP agent process (stdio only).

ACP is the only documented way an external controller can drive a DeepSeek
Harness agent: the harness is an MCP client, not an MCP server, and its HTTP
``/api`` surface is same-origin browser RPC with an origin/session fence. This
module owns the child process and routes three message kinds:

* responses to our requests (``id`` + ``result``/``error``),
* notifications from the agent (``session/update``), and
* agent-to-client requests (``session/request_permission``), which may be
  answered immediately by the permission handler or deferred to the caller.
"""
import json
import queue
import subprocess
import threading
import time
from .service import Failure, canonical


class AcpTransport:
    """One spawned agent process speaking ACP v1 over newline-delimited JSON-RPC."""

    MAX_LINE_CHARS = 32 * 1024 * 1024

    def __init__(self, command, cwd, callback, permissions=None, env=None, timeout=120):
        self.callback = callback
        self.permissions = permissions
        self.timeout = timeout
        self.info = {}
        self.closed = False
        self.serial = 0
        self.lock = threading.RLock()
        self.pending = {}
        self.deferred = {}
        self.process = subprocess.Popen([str(part) for part in command], cwd=str(cwd), env=env,
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                        text=True, encoding='utf-8', errors='replace', bufsize=1)
        self.reader = threading.Thread(target=self._read, name='acp-reader', daemon=True)
        self.reader.start()

    # -- transport -----------------------------------------------------
    def _write(self, value):
        if self.closed or self.process.stdin is None:
            raise Failure('transport_disconnected', 'The ACP agent process is no longer running', 4)
        try:
            self.process.stdin.write(canonical(value) + '\n')
            self.process.stdin.flush()
        except (BrokenPipeError, OSError) as error:
            self._disconnect('acp stream closed: ' + type(error).__name__)
            raise Failure('transport_disconnected', 'The ACP agent stream closed', 4) from error

    def send(self, value):
        with self.lock:
            self._write(value)

    def notify(self, method, params=None):
        self.send({'jsonrpc': '2.0', 'method': method, 'params': params if params is not None else {}})

    def _identifier(self):
        with self.lock:
            self.serial += 1
            return 'icwb-' + str(self.serial)

    def call(self, method, params=None, timeout=None):
        """Blocking request; prompts use call_async instead of holding a worker."""
        done = queue.Queue(maxsize=1)
        self.call_async(method, params, done.put)
        try:
            message = done.get(timeout=self.timeout if timeout is None else timeout)
        except queue.Empty:
            raise Failure('acp_timeout', 'ACP request timed out: ' + method, 75)
        return self._settle(message)

    def call_async(self, method, params, done):
        """Register a completion callback instead of waiting; used for session/prompt."""
        rid = self._identifier()
        with self.lock:
            self.pending[rid] = done
        try:
            self.send({'jsonrpc': '2.0', 'id': rid, 'method': method, 'params': params if params is not None else {}})
        except Failure:
            with self.lock:
                self.pending.pop(rid, None)
            raise
        return rid

    def respond(self, rid, result):
        with self.lock:
            self.deferred.pop(rid, None)
            self._write({'jsonrpc': '2.0', 'id': rid, 'result': result})

    def respond_error(self, rid, code, message):
        with self.lock:
            self.deferred.pop(rid, None)
            self._write({'jsonrpc': '2.0', 'id': rid, 'error': {'code': code, 'message': message}})

    @staticmethod
    def _settle(message):
        error = message.get('error')
        if isinstance(error, dict):
            raise Failure('acp_error', str(error.get('message') or 'ACP request failed'), 4,
                          {'acp_code': error.get('code')})
        return message.get('result')

    # -- reader --------------------------------------------------------
    def _read(self):
        stream = self.process.stdout
        try:
            for line in stream:
                if len(line) > self.MAX_LINE_CHARS:
                    continue
                line = line.strip()
                if not line:
                    continue
                try:
                    message = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(message, dict):
                    continue
                self._dispatch(message)
        except (OSError, ValueError):
            pass
        finally:
            self._disconnect('acp stream closed')

    def _dispatch(self, message):
        rid = message.get('id')
        method = message.get('method')
        if method is None and rid is not None:
            with self.lock:
                done = self.pending.pop(rid, None)
            if done is not None:
                done(message)
            return
        if method is None:
            return
        if rid is not None:
            # Agent-to-client request: one-shot permission prompts are the only kind.
            try:
                outcome = self.permissions(message) if self.permissions is not None else None
            except Exception:
                outcome = None
            if outcome is None:
                with self.lock:
                    self.deferred[rid] = True
            else:
                try:
                    self.respond(rid, outcome)
                except Failure:
                    pass
            return
        try:
            self.callback(message)
        except Exception:
            pass

    def _disconnect(self, reason):
        if self.closed:
            return
        self.closed = True
        failure = {'error': {'code': -32000, 'message': 'ACP agent disconnected; request outcome unknown'}}
        with self.lock:
            pending, self.pending = self.pending, {}
        for done in pending.values():
            try:
                done(failure)
            except Exception:
                pass
        try:
            self.callback({'method': 'transport/disconnected', 'params': {'reason': reason}})
        except Exception:
            pass

    def close(self):
        if self.closed and self.process.poll() is not None:
            return self._reap()
        self.closed = True
        try:
            if self.process.stdin is not None:
                self.process.stdin.close()
        except (OSError, ValueError):
            pass
        self._reap()

    def _reap(self):
        try:
            self.process.terminate()
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
        except OSError:
            pass
        if self.reader.is_alive() and self.reader is not threading.current_thread():
            self.reader.join(timeout=2)
