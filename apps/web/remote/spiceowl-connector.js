/**
 * Direct SpiceOwl Connector adapter for ChipDock Web.
 *
 * Reuses the single headless SpiceOwl Connector (127.0.0.1:8765 with Windows
 * fallback ports 18765..48765 and spiceowl://start custom URI wake-up) so users
 * never need to install a second ChipDock local connector.
 *
 * One pairing unlocks:
 * - Remote SSH/LSF/Slurm SpiceOwl simulation, host pool, Night Watch & embedded UI
 * - Streaming PSF/raw waveform catalog & windowed queries
 * - SSH remote netlist browsing, import & Virtuoso OA schematic coordinate export
 * - 7-backend ACP AI Agent bridge (Codex / Claude / Gemini / OpenCode / ...) & /mcp
 */

export const SPICEOWL_CONNECTOR_PORTS = Object.freeze([8765, 18765, 28765, 38765, 48765]);
export const SPICEOWL_DEFAULT_BASE = 'http://127.0.0.1:8765';
export const SPICEOWL_PROTOCOL_URI = 'spiceowl://start';
export const SPICEOWL_SESSION_KEY = 'chipdock.spiceowl-connector.session.v1';
const SPICEOWL_LAST_PORT_KEY = 'chipdock.spiceowl-connector.last-port.v1';

function isWindowsClient(win = globalThis.window) {
  const plat = String(win?.navigator?.userAgentData?.platform || win?.navigator?.platform || win?.navigator?.userAgent || '');
  return /windows|win32|win64/i.test(plat);
}

function readRememberedPort() {
  try {
    const raw = globalThis.localStorage?.getItem?.(SPICEOWL_LAST_PORT_KEY);
    const num = Number(raw);
    return Number.isInteger(num) && SPICEOWL_CONNECTOR_PORTS.includes(num) ? num : null;
  } catch {
    return null;
  }
}

function saveRememberedPort(port) {
  try {
    const num = Number(port);
    if (Number.isInteger(num) && SPICEOWL_CONNECTOR_PORTS.includes(num)) {
      globalThis.localStorage?.setItem?.(SPICEOWL_LAST_PORT_KEY, String(num));
    }
  } catch {}
}

export const SPICEOWL_REPO_URL = 'https://github.com/spiceowl-dev/spiceowl';
export const SPICEOWL_ZIP_URL = 'https://github.com/spiceowl-dev/spiceowl/archive/refs/heads/main.zip';
export const SPICEOWL_INSTALL_CLI_URL = 'https://raw.githubusercontent.com/spiceowl-dev/spiceowl/main/scripts/install-cli.sh';
export const SPICEOWL_RELEASES_URL = 'https://github.com/spiceowl-dev/spiceowl/releases/latest';
export const SPICEOWL_GUIDE_URL = 'https://spiceowl-dev.github.io/spiceowl/workflow.html';

const TOKEN_RE = /^[A-Za-z0-9_.-]{16,256}$/;

function urlPort(raw) {
  try {
    const u = new URL(raw);
    return Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
  } catch {
    return null;
  }
}

export function extractRemoteSpiceOwlUser(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return '';
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0) return '';
  const user = trimmed.slice(0, atIdx).trim();
  return user && !/\s/.test(user) ? user : '';
}

export function isLoopbackSpiceOwlUrl(raw) {
  if (typeof raw !== 'string' || !raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:') return false;
    if (!['127.0.0.1', 'localhost'].includes(u.hostname)) return false;
    if (u.username || u.password || u.search || u.hash) return false;
    if (u.pathname && u.pathname !== '/') return false;
    const port = Number(u.port);
    return Number.isInteger(port) && port >= 1 && port <= 65535;
  } catch {
    return false;
  }
}

export function isRemoteSpiceOwlUrl(raw) {
  if (typeof raw !== 'string' || !raw) return false;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (!u.hostname) return false;
    if (u.username || u.password || u.search || u.hash) return false;
    if (u.pathname && u.pathname !== '/') return false;
    if (u.port) {
      const port = Number(u.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
    }
    return true;
  } catch {
    return false;
  }
}

const MULTIUSER_PORT_BASE = 18800;
const MULTIUSER_PORT_SPAN = 9000;

function crc32Utf8(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Deterministically match spiceowl-server's derive_user_port(username) -> 18800..27799. */
export function deriveSpiceOwlUserPort(username) {
  const key = String(username || '').trim() || 'user';
  return MULTIUSER_PORT_BASE + (crc32Utf8(key) % MULTIUSER_PORT_SPAN);
}

/**
 * Resolve flexible remote server input into a normalized http(s)://host:port URL:
 * - "alice@10.0.0.5" -> "http://10.0.0.5:<deriveSpiceOwlUserPort('alice')>" (auto port!)
 * - "10.0.0.5" -> "http://10.0.0.5:8765"
 * - "http://10.0.0.5:19234" or "https://eda.example.com" -> normalized URL
 */
export function resolveRemoteSpiceOwlUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    return isRemoteSpiceOwlUrl(trimmed) ? normalizeBaseUrl(trimmed) : '';
  }
  // Support "user@host" or "user@host:port"
  const atIdx = trimmed.indexOf('@');
  let username = '';
  let hostPart = trimmed;
  if (atIdx > 0) {
    username = trimmed.slice(0, atIdx).trim();
    hostPart = trimmed.slice(atIdx + 1).trim();
  }
  if (!hostPart || /\s/.test(hostPart)) return '';
  const hasPort = /:\d+$/.test(hostPart);
  const port = hasPort ? '' : `:${username ? deriveSpiceOwlUserPort(username) : 8765}`;
  const candidate = `http://${hostPart}${port}`;
  return isRemoteSpiceOwlUrl(candidate) ? normalizeBaseUrl(candidate) : '';
}

export function isAllowedSpiceOwlUrl(raw) {
  return isLoopbackSpiceOwlUrl(raw) || isRemoteSpiceOwlUrl(raw);
}

export function normalizeBaseUrl(raw) {
  const u = new URL(raw);
  return `${u.protocol}//${u.host}`;
}

export async function probeSpiceOwlPort(port, { timeout = 900, fetcher = globalThis.fetch } = {}) {
  if (typeof fetcher !== 'function') return null;
  const baseUrl = `http://127.0.0.1:${Number(port)}`;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;
  try {
    const res = await fetcher(`${baseUrl}/health`, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      credentials: 'omit',
      signal: controller?.signal,
    });
    if (!res?.ok) return null;
    const payload = await res.json().catch(() => null);
    if (!payload || payload.ok !== true || payload.product !== 'spiceowl') return null;
    return {
      ready: true,
      baseUrl,
      port: Number(payload.port || port),
      version: String(payload.version || ''),
      capabilities: payload.capabilities && typeof payload.capabilities === 'object' ? { ...payload.capabilities } : {},
      serverMode: Boolean(payload.server_mode),
    };
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export async function probeSpiceOwlConnector({
  ports = SPICEOWL_CONNECTOR_PORTS,
  preferredPort = null,
  timeout = 900,
  fetcher = globalThis.fetch,
} = {}) {
  const ordered = [];
  const remembered = Number.isInteger(preferredPort) && preferredPort > 0 ? preferredPort : readRememberedPort();
  if (Number.isInteger(remembered) && remembered > 0) ordered.push(remembered);
  for (const p of ports) {
    if (!ordered.includes(p)) ordered.push(p);
  }
  if (!ordered.length) return null;
  // Probe all candidate ports concurrently and resolve on the first healthy port so Windows
  // loopback ECONNREFUSED latency (~1-2s on closed port 8765) never stalls fallback ports.
  const firstWinner = await new Promise((resolve) => {
    let remaining = ordered.length;
    let settled = false;
    for (const p of ordered) {
      Promise.resolve(probeSpiceOwlPort(p, { timeout, fetcher }))
        .then((res) => {
          if (settled) return;
          if (res?.ready) {
            settled = true;
            saveRememberedPort(res.port || p);
            resolve(res);
            return;
          }
          remaining -= 1;
          if (remaining <= 0) {
            settled = true;
            resolve(null);
          }
        })
        .catch(() => {
          if (settled) return;
          remaining -= 1;
          if (remaining <= 0) {
            settled = true;
            resolve(null);
          }
        });
    }
  });
  return firstWinner;
}

export function triggerSpiceOwlProtocol({ win = globalThis.window, uri = SPICEOWL_PROTOCOL_URI } = {}) {
  if (!win?.document || typeof uri !== 'string' || !uri.startsWith('spiceowl://')) return false;
  try {
    const frame = win.document.createElement('iframe');
    frame.style.display = 'none';
    frame.setAttribute('aria-hidden', 'true');
    frame.src = uri;
    win.document.body?.append(frame);
    win.setTimeout?.(() => frame.remove(), 1500);
    return true;
  } catch {
    try {
      win.location.assign(uri);
      return true;
    } catch {
      return false;
    }
  }
}

export async function wakeSpiceOwlConnector({
  win = globalThis.window,
  ports = SPICEOWL_CONNECTOR_PORTS,
  uri = SPICEOWL_PROTOCOL_URI,
  timeout = null,
  interval = 350,
  fetcher = globalThis.fetch,
  onStage = () => {},
} = {}) {
  const effectiveTimeout = Number.isFinite(timeout) && timeout > 0
    ? timeout
    : (isWindowsClient(win) ? 12000 : 4500);
  const running = await probeSpiceOwlConnector({ ports, timeout: 900, fetcher });
  if (running) {
    return { status: 'ready', alreadyRunning: true, info: running };
  }
  onStage('waking');
  triggerSpiceOwlProtocol({ win, uri });
  const deadline = Date.now() + effectiveTimeout;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, interval));
    const found = await probeSpiceOwlConnector({ ports, timeout: 800, fetcher });
    if (found) {
      return { status: 'ready', alreadyRunning: false, info: found };
    }
  }
  return { status: 'missing', alreadyRunning: false, info: null };
}

export function saveSpiceOwlSession(
  { baseUrl, token, version = '', capabilities = null } = {},
  storage = globalThis.sessionStorage,
) {
  if (!storage || typeof storage.setItem !== 'function') return false;
  if (!isAllowedSpiceOwlUrl(baseUrl) || !TOKEN_RE.test(token || '')) return false;
  try {
    storage.setItem(
      SPICEOWL_SESSION_KEY,
      JSON.stringify({
        schema: 'chipdock.spiceowl-session.v1',
        baseUrl: normalizeBaseUrl(baseUrl),
        token,
        version: String(version || ''),
        capabilities: capabilities && typeof capabilities === 'object' ? capabilities : {},
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export function loadSpiceOwlSession(storage = globalThis.sessionStorage) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  try {
    const raw = storage.getItem(SPICEOWL_SESSION_KEY);
    if (!raw || raw.length > 4096) return null;
    const data = JSON.parse(raw);
    if (data?.schema !== 'chipdock.spiceowl-session.v1') return null;
    if (!isAllowedSpiceOwlUrl(data.baseUrl) || !TOKEN_RE.test(data.token || '')) return null;
    return {
      baseUrl: normalizeBaseUrl(data.baseUrl),
      token: data.token,
      version: String(data.version || ''),
      capabilities: data.capabilities && typeof data.capabilities === 'object' ? data.capabilities : {},
    };
  } catch {
    return null;
  }
}

export function clearSpiceOwlSession(storage = globalThis.sessionStorage) {
  if (!storage || typeof storage.removeItem !== 'function') return;
  try {
    storage.removeItem(SPICEOWL_SESSION_KEY);
  } catch {}
}

export function pairSpiceOwlConnector({
  win = globalThis.window,
  baseUrl = SPICEOWL_DEFAULT_BASE,
  consentTimeout = 180000,
} = {}) {
  if (!isLoopbackSpiceOwlUrl(baseUrl)) {
    throw Error('本机 SpiceOwl Connector 仅允许回环地址（127.0.0.1 / localhost）。');
  }
  const cleanBase = normalizeBaseUrl(baseUrl);
  let popup = null;
  let timer = null;
  let closedTimer = null;
  let settled = false;
  let resolve;
  let reject;

  const result = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });

  function finish(error, value) {
    if (settled) return;
    settled = true;
    win.clearTimeout(timer);
    win.clearInterval(closedTimer);
    win.removeEventListener('message', receive);
    try { popup?.close(); } catch {}
    if (error) reject(error);
    else resolve(value);
  }

  function receive(event) {
    const data = event.data;
    if (settled || event.origin !== cleanBase || event.source !== popup || !data) return;
    if (data.type !== 'spiceowl.connector.authorized') return;
    if (!TOKEN_RE.test(data.token || '')) {
      finish(Error('SpiceOwl Connector 返回的授权凭据无效。'));
      return;
    }
    const grantedBase = isLoopbackSpiceOwlUrl(data.baseUrl) ? normalizeBaseUrl(data.baseUrl) : cleanBase;
    finish(null, {
      baseUrl: grantedBase,
      token: data.token,
      version: String(data.version || ''),
      capabilities: data.capabilities && typeof data.capabilities === 'object' ? { ...data.capabilities } : {},
    });
  }

  win.addEventListener('message', receive);
  const targetOrigin = win.location?.origin || '';
  const connectUrl = `${cleanBase}/connect?origin=${encodeURIComponent(targetOrigin)}`;
  popup = win.open(connectUrl, '_blank', 'popup,width=540,height=620');
  if (!popup) {
    finish(Error('浏览器阻止了授权窗口，请允许此网站弹出窗口后重试。'));
  } else {
    timer = win.setTimeout(() => finish(Error('本机 SpiceOwl Connector 授权已超时，请重新点击连接。')), consentTimeout);
    closedTimer = win.setInterval(() => {
      if (popup.closed) finish(Error('授权窗口已关闭，连接已取消。'));
    }, 400);
  }

  return {
    result,
    cancel() {
      finish(Error('连接已取消。'));
    },
  };
}

export async function probeSpiceOwlUrl(rawUrl, { timeout = 2500, fetcher = globalThis.fetch } = {}) {
  if (typeof fetcher !== 'function' || !isAllowedSpiceOwlUrl(rawUrl)) return null;
  const baseUrl = normalizeBaseUrl(rawUrl);
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;
  try {
    const res = await fetcher(`${baseUrl}/health`, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      credentials: 'omit',
      signal: controller?.signal,
    });
    if (!res?.ok) return null;
    const payload = await res.json().catch(() => null);
    if (!payload || payload.ok !== true || payload.product !== 'spiceowl') return null;
    return {
      ready: true,
      baseUrl,
      port: Number(payload.port || new URL(baseUrl).port || (baseUrl.startsWith('https:') ? 443 : 80)),
      version: String(payload.version || ''),
      capabilities: payload.capabilities && typeof payload.capabilities === 'object' ? { ...payload.capabilities } : {},
      serverMode: Boolean(payload.server_mode),
    };
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export async function pairRemoteSpiceOwlServer({
  baseUrl,
  code,
  origin = globalThis.location?.origin || '',
  fetcher = globalThis.fetch,
} = {}) {
  const resolvedBase = resolveRemoteSpiceOwlUrl(baseUrl) || (isAllowedSpiceOwlUrl(baseUrl) ? normalizeBaseUrl(baseUrl) : '');
  if (!resolvedBase) {
    throw Error('请输入有效的远端地址（支持 user@服务器IP 自动匹配端口，或 http(s)://IP:端口）。');
  }
  const cleanCode = String(code || '').trim();
  if (!cleanCode) {
    throw Error('请输入远端 spiceowl-server 的短配对码、自定义密码或 Token。');
  }
  const cleanBase = resolvedBase;
  const expectedUser = extractRemoteSpiceOwlUser(baseUrl);
  const health = await probeSpiceOwlUrl(cleanBase, { timeout: 3500, fetcher });
  if (!health) {
    throw Error(`无法连接到 ${cleanBase}/health，请确认远端 spiceowl-server 已启动且端口可访问。`);
  }
  const extractError = (data, status) => {
    const rawErr = data?.error;
    if (typeof rawErr === 'string' && rawErr.trim()) return rawErr.trim();
    if (rawErr && typeof rawErr === 'object' && typeof rawErr.message === 'string' && rawErr.message.trim()) {
      return rawErr.message.trim();
    }
    if (typeof data?.detail === 'string' && data.detail.trim()) return data.detail.trim();
    if (typeof data?.message === 'string' && data.message.trim()) return data.message.trim();
    return `配对失败（HTTP ${status}）`;
  };
  let lastError = null;
  const attempts = [
    {
      endpoint: '/api/auth/verify',
      body: {
        secret: cleanCode,
        ...(expectedUser ? { expected_user: expectedUser } : {}),
      },
    },
    ...['/pair/exchange', '/api/pair/exchange', '/api/v1/pair/exchange', '/pair'].map((endpoint) => ({
      endpoint,
      body: { code: cleanCode, pair_code: cleanCode, password: cleanCode, origin },
    })),
  ];
  for (const { endpoint, body } of attempts) {
    try {
      const res = await fetcher(`${cleanBase}${endpoint}`, {
        method: 'POST',
        mode: 'cors',
        cache: 'no-store',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status === 404 || res.status === 405) continue;
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw Error(extractError(data, res.status));
      }
      const token = String(
        data?.session_token
        || data?.token
        || data?.access_token
        || (data?.authenticated && TOKEN_RE.test(cleanCode) ? cleanCode : ''),
      );
      if (!TOKEN_RE.test(token)) {
        throw Error('远端 spiceowl-server 返回的配对凭据无效。');
      }
      return {
        baseUrl: cleanBase,
        token,
        version: String(data?.version || health.version || ''),
        capabilities: { ...(health.capabilities || {}), ...(data?.capabilities || {}) },
      };
    } catch (err) {
      lastError = err;
      if (endpoint === '/api/auth/verify') break;
    }
  }
  throw lastError || Error('配对码验证失败，请确认远端 spiceowl-server 的配对码或密码是否正确。');
}

export function createSpiceOwlClient({
  baseUrl,
  token,
  version = '',
  capabilities = null,
  fetcher = globalThis.fetch,
  onUnauthorized = () => {},
} = {}) {
  if (!isAllowedSpiceOwlUrl(baseUrl)) throw Error('无效的 SpiceOwl Connector 地址。');
  if (!TOKEN_RE.test(token || '')) throw Error('无效的 SpiceOwl Connector 授权凭据。');
  const cleanBase = normalizeBaseUrl(baseUrl);
  let closed = false;

  async function request(path, { method = 'GET', body, timeout = 30000, signal } = {}) {
    if (closed) throw Error('SpiceOwl Connector 连接已断开。');
    const cleanPath = path.startsWith('/') ? path : '/' + path;
    const headers = {
      Authorization: `Bearer ${token}`,
      'X-SpiceOwl-Token': token,
    };
    const init = {
      method,
      mode: 'cors',
      cache: 'no-store',
      credentials: 'omit',
      headers,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let onAbort = null;
    if (controller && signal) {
      if (signal.aborted) controller.abort();
      else {
        onAbort = () => controller.abort();
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }
    const timer = controller && timeout > 0 ? setTimeout(() => controller.abort(), timeout) : null;
    if (controller) init.signal = controller.signal;
    try {
      const res = await fetcher(`${cleanBase}${cleanPath}`, init);
      const text = await res.text();
      let payload = null;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        payload = null;
      }
      if (!res.ok) {
        const errCode = payload?.error?.code || payload?.code || '';
        const errMsg = payload?.error?.message || payload?.message || `SpiceOwl Connector 请求失败 (${res.status})`;
        if (res.status === 401 || (res.status === 403 && ['forbidden', 'auth_required'].includes(errCode))) {
          try { onUnauthorized(); } catch {}
        }
        const err = Error(errMsg);
        err.status = res.status;
        err.code = errCode;
        err.data = payload?.error || payload;
        throw err;
      }
      return payload;
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw Error('连接 SpiceOwl Connector 超时，请确认本机连接器仍在后台运行。');
      }
      throw err;
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  async function requestText(path, { method = 'GET', timeout = 30000, signal } = {}) {
    if (closed) throw Error('SpiceOwl Connector 连接已断开。');
    const cleanPath = path.startsWith('/') ? path : '/' + path;
    const headers = {
      Authorization: `Bearer ${token}`,
      'X-SpiceOwl-Token': token,
    };
    const init = {
      method,
      mode: 'cors',
      cache: 'no-store',
      credentials: 'omit',
      headers,
    };
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let onAbort = null;
    if (controller && signal) {
      if (signal.aborted) controller.abort();
      else {
        onAbort = () => controller.abort();
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }
    const timer = controller && timeout > 0 ? setTimeout(() => controller.abort(), timeout) : null;
    if (controller) init.signal = controller.signal;
    try {
      const res = await fetcher(`${cleanBase}${cleanPath}`, init);
      const text = await res.text();
      if (!res.ok) {
        let payload = null;
        try { payload = text ? JSON.parse(text) : null; } catch {}
        const errCode = payload?.error?.code || payload?.code || '';
        const errMsg = payload?.error?.message || payload?.message || `SpiceOwl Connector 请求失败 (${res.status})`;
        if (res.status === 401 || (res.status === 403 && ['forbidden', 'auth_required'].includes(errCode))) {
          try { onUnauthorized(); } catch {}
        }
        const err = Error(errMsg);
        err.status = res.status;
        err.code = errCode;
        throw err;
      }
      return { text, contentType: res.headers?.get?.('content-type') || 'text/html; charset=utf-8' };
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw Error('连接 SpiceOwl Connector 超时，请确认本机连接器仍在后台运行。');
      }
      throw err;
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  function sseUrl(path) {
    const cleanPath = path.startsWith('/') ? path : '/' + path;
    const sep = cleanPath.includes('?') ? '&' : '?';
    return `${cleanBase}${cleanPath}${sep}token=${encodeURIComponent(token)}`;
  }

  return Object.freeze({
    kind: 'spiceowl-connector',
    baseUrl: cleanBase,
    token,
    version: String(version || ''),
    capabilities: capabilities && typeof capabilities === 'object' ? { ...capabilities } : {},
    request,
    requestText,
    sseUrl,
    close() {
      closed = true;
    },
  });
}

export function createSpiceOwlConnectorManager({
  win = globalThis.window,
  fetcher = globalThis.fetch,
  storage = globalThis.sessionStorage,
  ports = SPICEOWL_CONNECTOR_PORTS,
} = {}) {
  let client = null;
  let connecting = false;
  let lastProbe = null;
  let activePairing = null;
  let epoch = 0;
  const listeners = new Set();

  const getState = () => ({
    connected: Boolean(client),
    connecting,
    baseUrl: client?.baseUrl || lastProbe?.baseUrl || '',
    port: client ? urlPort(client.baseUrl) : (lastProbe?.port || null),
    version: client?.version || lastProbe?.version || '',
    capabilities: client?.capabilities ? { ...client.capabilities } : (lastProbe?.capabilities ? { ...lastProbe.capabilities } : {}),
    ready: Boolean(lastProbe?.ready || client),
  });

  const publish = () => {
    const snap = getState();
    for (const fn of listeners) {
      try { fn(snap); } catch {}
    }
  };

  function disconnect({ clearSaved = true } = {}) {
    epoch++;
    activePairing?.cancel?.();
    activePairing = null;
    client?.close?.();
    client = null;
    connecting = false;
    if (clearSaved) clearSpiceOwlSession(storage);
    publish();
  }

  async function probe() {
    const info = await probeSpiceOwlConnector({ ports, preferredPort: lastProbe?.port || null, fetcher });
    lastProbe = info;
    publish();
    return info;
  }

  async function wake({ onStage = () => {} } = {}) {
    const res = await wakeSpiceOwlConnector({ win, ports, fetcher, onStage });
    if (res.info) lastProbe = res.info;
    publish();
    return res;
  }

  function adoptGrant(grant) {
    const generation = ++epoch;
    client?.close?.();
    client = createSpiceOwlClient({
      baseUrl: grant.baseUrl,
      token: grant.token,
      version: grant.version,
      capabilities: grant.capabilities,
      fetcher,
      onUnauthorized: () => {
        if (generation === epoch) disconnect();
      },
    });
    lastProbe = {
      ready: true,
      baseUrl: client.baseUrl,
      port: urlPort(client.baseUrl),
      version: client.version,
      capabilities: client.capabilities,
    };
    saveSpiceOwlSession(grant, storage);
    connecting = false;
    publish();
    return client;
  }

  async function connect({ baseUrl } = {}) {
    if (connecting) throw Error('正在等待 SpiceOwl Connector 授权…');
    const targetBase = isLoopbackSpiceOwlUrl(baseUrl)
      ? normalizeBaseUrl(baseUrl)
      : (lastProbe?.baseUrl || SPICEOWL_DEFAULT_BASE);
    connecting = true;
    publish();
    const generation = ++epoch;
    try {
      activePairing = pairSpiceOwlConnector({ win, baseUrl: targetBase });
      const grant = await activePairing.result;
      activePairing = null;
      if (generation !== epoch) throw Error('连接已取消。');
      return adoptGrant(grant);
    } catch (err) {
      activePairing = null;
      if (generation === epoch) {
        connecting = false;
        publish();
      }
      throw err;
    }
  }

  async function connectRemote({ baseUrl, code } = {}) {
    if (client) return client;
    const generation = ++epoch;
    connecting = true;
    publish();
    try {
      const grant = await pairRemoteSpiceOwlServer({
        baseUrl,
        code,
        origin: win?.location?.origin || '',
        fetcher,
      });
      if (generation !== epoch) throw Error('连接已取消。');
      return adoptGrant(grant);
    } catch (err) {
      if (generation === epoch) {
        connecting = false;
        publish();
      }
      throw err;
    }
  }

  async function tryRestoreSession() {
    if (client) return client;
    const saved = loadSpiceOwlSession(storage);
    if (!saved) return null;
    const health = await probeSpiceOwlUrl(saved.baseUrl, { timeout: 1200, fetcher });
    if (!health) {
      clearSpiceOwlSession(storage);
      return null;
    }
    const candidate = createSpiceOwlClient({
      baseUrl: saved.baseUrl,
      token: saved.token,
      version: health.version || saved.version,
      capabilities: { ...(saved.capabilities || {}), ...(health.capabilities || {}) },
      fetcher,
    });
    try {
      await candidate.request('/api/v1/discovery', { timeout: 2000 });
      candidate.close();
      return adoptGrant({
        baseUrl: saved.baseUrl,
        token: saved.token,
        version: health.version || saved.version,
        capabilities: { ...(saved.capabilities || {}), ...(health.capabilities || {}) },
      });
    } catch {
      candidate.close();
      clearSpiceOwlSession(storage);
      return null;
    }
  }

  function requireClient() {
    if (!client) throw Error('请先连接本机 SpiceOwl Connector。');
    return client;
  }

  function openSshSetup({ alias = '' } = {}) {
    const c = requireClient();
    const origin = win?.location?.origin || '';
    const qs = new URLSearchParams({ origin });
    if (alias) qs.set('alias', alias);
    const url = `${c.baseUrl}/ssh/setup?${qs.toString()}`;
    const popup = win.open(url, '_blank', 'popup,width=680,height=740');
    if (!popup) return Promise.reject(Error('浏览器阻止了 SSH 配置窗口，请允许弹出窗口后重试。'));
    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      let poll = null;
      const done = (updated) => {
        if (settled) return;
        settled = true;
        win.clearTimeout(timer);
        win.clearInterval(poll);
        win.removeEventListener('message', onMsg);
        resolve({ updated: Boolean(updated) });
      };
      const onMsg = (ev) => {
        if (ev.origin !== c.baseUrl || ev.source !== popup) return;
        if (ev.data?.type === 'spiceowl.ssh.updated' || ev.data?.type === 'circuitgit.ssh.updated') {
          done(true);
        }
      };
      win.addEventListener('message', onMsg);
      timer = win.setTimeout(() => done(false), 1800000);
      poll = win.setInterval(() => {
        if (popup.closed) done(true);
      }, 500);
    });
  }

  return Object.freeze({
    getState,
    getClient: () => client,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    probe,
    wake,
    connect,
    connectRemote,
    tryRestoreSession,
    disconnect,
    openSshSetup,
    async listSshAliases() {
      const c = requireClient();
      const wiz = await c.request('/api/wizard/status', { timeout: 15000 });
      const raw = Array.isArray(wiz?.ssh_aliases) ? wiz.ssh_aliases : [];
      const hosts = raw.map(item => (typeof item === 'string' ? { alias: item } : item)).filter(h => h?.alias);
      return { hosts, aliases: hosts };
    },
    async browseRemoteNetlists(args) {
      const c = requireClient();
      const body = {};
      if (args?.host_id) body.host_id = args.host_id;
      if (args?.ssh_target) body.ssh_target = args.ssh_target;
      if (args?.path) body.path = args.path;
      return c.request('/api/library/ssh-browse', { method: 'POST', body, timeout: 35000 });
    },
    async importRemoteNetlist(args) {
      const c = requireClient();
      const body = { path: args.path };
      if (args?.host_id) body.host_id = args.host_id;
      if (args?.ssh_target) body.ssh_target = args.ssh_target;
      if (args?.include_dependencies !== undefined) body.include_dependencies = Boolean(args.include_dependencies);
      return c.request('/api/library/ssh-import', { method: 'POST', body, timeout: 45000 });
    },
    async exportRemoteSchematic(args) {
      const c = requireClient();
      const body = { path: args.path };
      for (const k of ['host_id', 'ssh_target', 'include_maestro', 'preserve_rnl', 'export_as_subckt', 'maestro_view', 'maestro_test', 'cds_lib']) {
        if (args?.[k] !== undefined && args[k] !== null && args[k] !== '') body[k] = args[k];
      }
      return c.request('/api/library/ssh-export-schematic', { method: 'POST', body, timeout: 120000 });
    },
  });
}
