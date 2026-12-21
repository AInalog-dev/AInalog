// Offline cache Service Worker for the ephemeral panel viewer (?shell=panel#k=<KEY>).
// Caches same-origin static viewer assets for offline reloads after the short-lived local CLI
// exits, while leaving traditional viewer tabs (?shell=local, /, etc.) untouched and strictly
// excluding /panel/* bridge endpoints and dynamic APIs.

const CACHE_PREFIX = "rnl-panel-";
const CACHE = `${CACHE_PREFIX}v3`;
const NETWORK_TIMEOUT_MS = 2000;
const WARM_UNCACHED_TIMEOUT_MS = 4000;
const WARM_CONCURRENCY = 4;
const OFFLINE_COOLDOWN_MS = 5000;
let offlineUntil = 0;
const STATIC_EXT = /\.(?:html|js|mjs|css|wasm|json|woff2?|ttf|otf|svg|png|ico|txt|rnl|sp|scs|inc)$/i;
const CORE_PRECACHE = [
  "index.html",
  "style.css",
  "startup.js",
  "main.js",
  "shell.js",
  "commands.json",
  "about.json",
  "panel-protocol.js",
  "shells/panel.js",
  "shells/web.js",
  "core/client.js",
  "core/worker.js",
  "core/core.js",
  "core/rnl_runtime_wasm.wasm",
];

function scopeUrl() {
  return new URL(self.registration.scope);
}

function isExcludedPath(pathname) {
  const scopePath = scopeUrl().pathname;
  const rel = pathname.startsWith(scopePath) ? `/${pathname.slice(scopePath.length)}` : pathname;
  return rel === "/panel" || rel.startsWith("/panel/")
    || rel === "/api" || rel.startsWith("/api/")
    || rel === "/f" || rel.startsWith("/f/")
    || rel === "/rnl-solver"
    || rel === "/__start";
}

function isPanelUrl(rawUrl) {
  try {
    const url = rawUrl instanceof URL ? rawUrl : new URL(rawUrl, self.registration.scope);
    return url.origin === self.location.origin && url.searchParams.get("shell") === "panel";
  } catch {
    return false;
  }
}

function isCacheableStatic(url) {
  if (url.origin !== self.location.origin) return false;
  if (isExcludedPath(url.pathname)) return false;
  return STATIC_EXT.test(url.pathname);
}

function indexKey() {
  return new URL("index.html", self.registration.scope).href;
}

function canonicalKey(url) {
  if (url.pathname === scopeUrl().pathname || url.pathname.endsWith("/index.html")) return indexKey();
  return url.origin + url.pathname + url.search;
}

function coreKeyMap() {
  const map = new Map();
  for (const rel of CORE_PRECACHE) {
    map.set(canonicalKey(new URL(rel, self.registration.scope)), rel);
  }
  return map;
}

/**
 * Revalidate and store cacheable same-origin assets using `cache: "no-cache"` so online sessions
 * pick up updated builds rather than sticking on stale cache entries. On a network error, an
 * existing cached copy is preserved. Returns `{ ok, failed, cache }` reporting whether every
 * required asset (`CORE_PRECACHE` plus any same-origin `requiredUrls`) is verified in cache
 * (and did not fail with an HTTP error or cache write failure).
 */
async function warmUrls(urls, { includeCore = true, requiredUrls = [] } = {}) {
  const cache = await caches.open(CACHE);
  const scopePath = scopeUrl().pathname;
  const requiredKeys = includeCore ? coreKeyMap() : new Map();
  const extraRequired = Array.isArray(requiredUrls) ? requiredUrls : [];
  for (const raw of extraRequired) {
    try {
      const url = new URL(raw, self.registration.scope);
      if (url.origin !== self.location.origin || isExcludedPath(url.pathname)) continue;
      const isIndex = url.pathname === scopePath || url.pathname.endsWith("/index.html");
      if (!isIndex && !STATIC_EXT.test(url.pathname)) continue;
      const key = isIndex ? indexKey() : canonicalKey(url);
      if (!requiredKeys.has(key)) {
        const label = isIndex
          ? "index.html"
          : (url.pathname.startsWith(scopePath) ? url.pathname.slice(scopePath.length) : url.pathname);
        requiredKeys.set(key, label);
      }
    } catch {
      // Ignore malformed URLs.
    }
  }
  const failedSet = new Set();
  const targets = new Map();
  const list = includeCore ? [...CORE_PRECACHE, ...extraRequired, ...urls] : [...extraRequired, ...urls];

  for (const raw of list) {
    try {
      const url = new URL(raw, self.registration.scope);
      if (url.origin !== self.location.origin || isExcludedPath(url.pathname)) continue;
      const isIndex = url.pathname === scopePath || url.pathname.endsWith("/index.html");
      if (!isIndex && !STATIC_EXT.test(url.pathname)) continue;
      const key = isIndex ? indexKey() : canonicalKey(url);
      if (!targets.has(key)) targets.set(key, isIndex ? indexKey() : url.href);
    } catch {
      // Ignore malformed URLs.
    }
  }

  const entries = [...targets.entries()];
  let cursor = 0;
  const workerCount = Math.min(WARM_CONCURRENCY, entries.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (cursor < entries.length) {
      const [key, fetchHref] = entries[cursor++];
      const required = requiredKeys.has(key);
      let cached = null;
      try { cached = (await cache.match(key)) || null; } catch { cached = null; }
      if (Date.now() < offlineUntil) {
        if (required && !cached) failedSet.add(requiredKeys.get(key));
        continue;
      }
      const budget = startFetchTimeout(null, cached ? NETWORK_TIMEOUT_MS : WARM_UNCACHED_TIMEOUT_MS);
      let response;
      let body = null;
      try {
        const init = budget.controller ? { cache: "no-cache", signal: budget.controller.signal } : { cache: "no-cache" };
        response = await budget.race(fetch(fetchHref, init));
        if (response && response.ok && response.status !== 0 && response.status !== 204 && response.status !== 205) {
          body = await budget.race(response.arrayBuffer());
        } else if (response && !response.ok) {
          try { budget.controller?.abort(); } catch { /* ignore */ }
        }
        offlineUntil = 0;
      } catch {
        offlineUntil = Date.now() + OFFLINE_COOLDOWN_MS;
        // Network failure (offline) or timeout (headers or body): retain existing cached copy when present; fail if absent.
        if (required && !cached) failedSet.add(requiredKeys.get(key));
        continue;
      } finally {
        budget.clear();
      }
      if (response && response.ok) {
        if (response.status === 0 || response.status === 204 || response.status === 205) continue;
        try {
          await cache.put(key, new Response(body, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          }));
        } catch {
          // Cache write failure (e.g. QuotaExceededError): fail required entries even if an older
          // cached copy exists so callers never mistake partial/stale cache state for ready.
          if (required) failedSet.add(requiredKeys.get(key));
        }
        continue;
      }
      // HTTP error (e.g. 404/500): do not overwrite an existing copy, and report required failures.
      if (required) failedSet.add(requiredKeys.get(key));
    }
  }));

  for (const [key, rel] of requiredKeys) {
    if (failedSet.has(rel)) continue;
    try {
      if (!(await cache.match(key))) failedSet.add(rel);
    } catch {
      failedSet.add(rel);
    }
  }

  const failed = [...failedSet];
  return { ok: failed.length === 0, failed, cache: CACHE };
}

self.addEventListener("install", (event) => {
  event.waitUntil(warmUrls(CORE_PRECACHE).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith(CACHE_PREFIX) && n !== CACHE).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "warm" || !Array.isArray(data.urls)) return;
  const reply = event.ports?.[0] ?? null;
  event.waitUntil(
    warmUrls(data.urls, { includeCore: true, requiredUrls: Array.isArray(data.requiredUrls) ? data.requiredUrls : [] })
      .then((result) => reply?.postMessage(result))
      .catch(() => reply?.postMessage({ ok: false, failed: [...CORE_PRECACHE], cache: CACHE })),
  );
});

async function isNonPanelWindowClient(clientId) {
  if (!clientId || !self.clients?.get) return false;
  try {
    const client = await self.clients.get(clientId);
    if (!client) return false;
    if (client.type && client.type !== "window") return false;
    return !isPanelUrl(client.url);
  } catch {
    return false;
  }
}

function startFetchTimeout(request, timeoutMs) {
  if (!(timeoutMs > 0) || typeof setTimeout !== "function") {
    return { controller: null, race: (promise) => promise, clear: () => {} };
  }
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  if (controller && request?.signal?.aborted) controller.abort();
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { controller?.abort(); } catch { /* ignore */ }
      reject(new Error("timeout"));
    }, timeoutMs);
  });
  timeoutPromise.catch(() => {});
  return {
    controller,
    race(promise) {
      Promise.resolve(promise).catch(() => {});
      return Promise.race([promise, timeoutPromise]);
    },
    clear() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

async function networkFirst(cacheKey, request, { probe = false } = {}) {
  let cache = null;
  let cached = null;
  try { cache = await caches.open(CACHE); } catch { cache = null; }
  if (cache) {
    try { cached = (await cache.match(cacheKey)) || null; } catch { cached = null; }
  }
  if (!probe && cached && Date.now() < offlineUntil) {
    return cached;
  }
  const budget = startFetchTimeout(request, cached ? NETWORK_TIMEOUT_MS : 0);
  try {
    const init = budget.controller ? { cache: "no-cache", signal: budget.controller.signal } : { cache: "no-cache" };
    const response = await budget.race(fetch(request, init));
    if (response && response.ok && response.status !== 0 && response.status !== 204 && response.status !== 205 && cached) {
      const buf = await budget.race(response.arrayBuffer());
      budget.clear();
      offlineUntil = 0;
      const bodyResponse = new Response(buf, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
      if (cache) {
        try { await cache.put(cacheKey, bodyResponse.clone()); } catch { /* ignore cache quota errors */ }
      }
      return bodyResponse;
    }
    if (response && response.status >= 500 && cached) {
      try { budget.controller?.abort(); } catch { /* ignore */ }
      budget.clear();
      offlineUntil = 0;
      return cached;
    }
    budget.clear();
    offlineUntil = 0;
    if (response && response.ok) {
      if (cache) {
        try { await cache.put(cacheKey, response.clone()); } catch { /* ignore cache quota errors */ }
      }
      return response;
    }
    return response || new Response("Offline", { status: 503, statusText: "Offline" });
  } catch {
    budget.clear();
    if (!request?.signal?.aborted) offlineUntil = Date.now() + OFFLINE_COOLDOWN_MS;
    if (cached) return cached;
    return new Response("Offline", { status: 503, statusText: "Offline" });
  }
}

async function handleStaticFetch(event, key, request) {
  if (await isNonPanelWindowClient(event.clientId)) {
    return fetch(request);
  }
  return networkFirst(key, request);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isExcludedPath(url.pathname)) return;

  if (request.mode === "navigate") {
    if (!isPanelUrl(url)) return;
    const key = indexKey();
    event.respondWith(networkFirst(key, new Request(key, { credentials: "same-origin", cache: "no-cache" }), { probe: true }));
    return;
  }
  if (isCacheableStatic(url)) {
    const key = canonicalKey(url);
    event.respondWith(handleStaticFetch(event, key, request));
  }
});
