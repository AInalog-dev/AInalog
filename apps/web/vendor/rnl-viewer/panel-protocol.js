// Pure protocol, cryptography, path normalization, and merge helpers for the ephemeral
// panel viewer (?shell=panel#k=<KEY>). Uses only standard Web Crypto and JS APIs so it
// runs identically in browsers and Node unit tests.

export const PANEL_HEADER = "X-RNL-Panel";
export const PANEL_KEY_HEADER = "X-RNL-Panel-Key";
export const PANEL_NONCE_HEADER = "X-RNL-Panel-Nonce";
export const PANEL_PROOF_HEADER = "X-RNL-Panel-Proof";
export const PANEL_CSRF_HEADER = "X-RNL";

/** Expected Service Worker cache name; must stay in sync with `CACHE` in `panel-sw.js`. */
export const PANEL_CACHE_VERSION = "rnl-panel-v3";

/** Maximum exported image blob size allowed over the JSON /panel/result bridge (24 MiB raw => ~32 MiB base64). */
export const MAX_PANEL_EXPORT_BYTES = 24 * 1024 * 1024;

const encoder = new TextEncoder();

/** Parse the session key from a URL fragment (`#k=<KEY>`), preserving the fragment in the address bar. */
export function parsePanelKey(hash) {
  if (typeof hash !== "string" || !hash) return "";
  const body = hash.startsWith("#") ? hash.slice(1) : hash;
  const value = new URLSearchParams(body).get("k");
  return typeof value === "string" ? value.trim() : "";
}

/** Generate a cryptographically random 16-byte lowercase hex nonce. */
export function randomNonce() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return toHex(bytes);
}

/** Encode raw bytes as lowercase hex. */
export function toHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

/** Encode raw bytes as standard base64 in chunks to avoid call-stack limits. */
export function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Constant-time equality check for two ASCII hex strings. */
export function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Import the raw session key string as an HMAC-SHA256 CryptoKey (never transmitted on the wire). */
export async function importPanelKey(rawKey) {
  if (typeof rawKey !== "string" || !rawKey) throw new Error("Missing panel session key.");
  return globalThis.crypto.subtle.importKey(
    "raw",
    encoder.encode(rawKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

async function hmacHex(cryptoKey, message) {
  const sig = await globalThis.crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(message));
  return toHex(new Uint8Array(sig));
}

/** Compute `X-RNL-Panel-Key`: lowercase hex HMAC-SHA256(KEY, "request:" + nonce). */
export function computeRequestAuth(cryptoKey, nonce) {
  return hmacHex(cryptoKey, `request:${nonce}`);
}

/** Compute expected `X-RNL-Panel-Proof`: lowercase hex HMAC-SHA256(KEY, nonce). */
export function computeResponseProof(cryptoKey, nonce) {
  return hmacHex(cryptoKey, nonce);
}

/** Build the authenticated request headers for a single `/panel/*` request (with a fresh nonce). */
export async function makePanelHeaders(cryptoKey, extra = {}, nonce = randomNonce()) {
  const auth = await computeRequestAuth(cryptoKey, nonce);
  return {
    nonce,
    headers: {
      ...extra,
      [PANEL_CSRF_HEADER]: "1",
      [PANEL_KEY_HEADER]: auth,
      [PANEL_NONCE_HEADER]: nonce,
    },
  };
}

/**
 * Verify that a `/panel/*` response came from the holder of `KEY` for `nonce`.
 * Any missing header, unexpected status, or mismatched proof returns `false` so unrelated
 * processes sharing the port are silently ignored.
 */
export async function verifyPanelResponse(response, cryptoKey, nonce, { allowStatus = [200, 204] } = {}) {
  if (!response || !allowStatus.includes(response.status)) return false;
  if (response.headers?.get(PANEL_HEADER) !== "1") return false;
  const proof = response.headers?.get(PANEL_PROOF_HEADER);
  if (typeof proof !== "string" || !/^[0-9a-f]{64}$/.test(proof)) return false;
  const expected = await computeResponseProof(cryptoKey, nonce);
  return timingSafeEqualHex(proof, expected);
}

/** Normalize a forward-slash absolute path into a rooted virtual workspace path starting with `/`. */
export function toVirtualPath(path) {
  if (typeof path !== "string" || !path.trim()) return "";
  const slashes = path.trim().replaceAll("\\", "/");
  return slashes.startsWith("/") ? slashes : `/${slashes}`;
}

/**
 * Map a newly created virtual workspace path back to the wire path convention used by the
 * pushed `entry` / `commentFile` (for example keeping `C:/...` without a leading `/` if the
 * backend sent unprefixed Windows drive paths, or `/...` otherwise).
 */
export function toWirePath(vpath, referenceEntry, preferredCommentFile) {
  const norm = toVirtualPath(vpath);
  if (preferredCommentFile && toVirtualPath(preferredCommentFile) === norm) return preferredCommentFile;
  if (typeof referenceEntry === "string" && referenceEntry && !referenceEntry.replaceAll("\\", "/").startsWith("/") && norm.startsWith("/")) {
    return norm.slice(1);
  }
  return norm;
}

/** Storage key for IndexedDB snapshot isolation (`${origin}:${key}`). */
export function snapshotStorageKey(origin, rawKey) {
  return `${origin}:${rawKey}`;
}

/**
 * Merge an incoming `push` job with the current panel snapshot without silently losing unsynced
 * comments.
 * - If `pendingCount === 0` or `force === true`: replace cleanly.
 * - If `pendingCount > 0` on a different entry: reject with `{ ok: false, reason: "pending-comments" }`.
 * - If `pendingCount > 0` on the same entry: keep each locally pending file when it is either
 *   absent from the push (new local sidecar) or shares the exact same `baseHash` on disk; reject
 *   with `"pending-comments"` if a pending file changed concurrently on disk.
 */
export function mergePushSnapshot(current, job) {
  const entryWire = typeof job?.entry === "string" ? job.entry.trim() : "";
  const entryVpath = toVirtualPath(entryWire);
  if (!entryVpath || !Array.isArray(job?.files)) {
    return { ok: false, reason: "invalid-args", message: "Push requires entry and files." };
  }
  const force = job.force === true || job.overwrite === true;
  const incoming = new Map();
  for (const item of job.files) {
    if (!item || typeof item.path !== "string" || typeof item.text !== "string") {
      return { ok: false, reason: "invalid-args", message: "Each pushed file requires path and text." };
    }
    const vpath = toVirtualPath(item.path);
    incoming.set(vpath, {
      wirePath: item.path,
      vpath,
      text: item.text,
      encoding: typeof item.encoding === "string" && item.encoding ? item.encoding : "utf-8",
      baseHash: typeof item.baseHash === "string" ? item.baseHash : null,
      created: false,
      pending: false,
    });
  }
  if (!incoming.has(entryVpath)) {
    return { ok: false, reason: "invalid-args", message: `Push files do not include entry ${entryWire}.` };
  }

  let preservedPendingCount = 0;
  const preservedPaths = [];
  if (!force && current && current.pendingCount > 0) {
    const sameEntry = toVirtualPath(current.entry) === entryVpath;
    if (!sameEntry) {
      return {
        ok: false,
        reason: "pending-comments",
        message: "The panel has unsynced comments for another circuit. Pull them first or force the push.",
      };
    }
    for (const prev of current.files.values()) {
      if (!prev.pending) continue;
      const next = incoming.get(prev.vpath);
      if (!next && prev.created) {
        incoming.set(prev.vpath, { ...prev });
        preservedPaths.push(prev.wirePath);
        continue;
      }
      if (next && !prev.created && prev.baseHash !== null && next.baseHash === prev.baseHash) {
        incoming.set(prev.vpath, { ...next, text: prev.text, pending: true });
        preservedPaths.push(prev.wirePath);
        continue;
      }
      if (next && next.text === prev.text) {
        incoming.set(prev.vpath, { ...next, pending: false });
        continue;
      }
      return {
        ok: false,
        reason: "pending-comments",
        message: `Unsynced comments in ${prev.wirePath} conflict with the pushed file. Pull them first.`,
      };
    }
    preservedPendingCount = preservedPaths.length > 0 ? current.pendingCount : 0;
  }

  let commentFile = typeof job.commentFile === "string" && job.commentFile.trim() ? job.commentFile.trim() : null;
  if (!commentFile && preservedPaths.length > 0 && current?.commentFile && current?.commentVpath && incoming.has(current.commentVpath)) {
    commentFile = current.commentFile;
  }
  return {
    ok: true,
    preservedPaths,
    snapshot: {
      entry: entryWire,
      entryVpath,
      commentFile,
      commentVpath: commentFile ? toVirtualPath(commentFile) : null,
      level: typeof job.level === "string" && job.level ? job.level : null,
      includeStd: typeof job.includeStd === "boolean" ? job.includeStd : null,
      autoInclude: typeof job.autoInclude === "boolean" ? job.autoInclude : null,
      pendingCount: preservedPendingCount,
      files: incoming,
    },
  };
}

/** Build the `pull` files array from currently pending files. */
export function buildPullFiles(filesMap) {
  const out = [];
  for (const file of filesMap.values()) {
    if (!file.pending) continue;
    const item = {
      path: file.wirePath,
      text: file.text,
      encoding: file.encoding || "utf-8",
      created: file.created === true,
    };
    if (!file.created && file.baseHash !== null) item.baseHash = file.baseHash;
    out.push(item);
  }
  return out;
}

/**
 * Apply a verified `200 { ok: true }` response from `POST /panel/result` for a `pull` job.
 * Baseline updates (`baseHash` / `created`) and `pending` clearing are strictly separated:
 * - Whenever `baseHashes` provides a non-empty hash string for a file, always update
 *   `live.baseHash` and set `live.created = false` — even if `keep === true` or the user edited
 *   the file while the pull POST was in flight (`live.text !== sent.text`).
 * - When `baseHashes` omits a file (for example a pull without `--out`), keep its existing
 *   `baseHash` and `created` unchanged.
 * - Clear `live.pending = false` only when `ack === true && keep !== true && live.pending && live.text === sent.text`.
 * Returns `{ changed, baselineChanged, clearedAny }`.
 */
export function applyPullAck(filesMap, sentFiles, { keep = false, ack = true, baseHashes = null } = {}) {
  let baselineChanged = false;
  let clearedAny = false;
  const hashes = baseHashes && typeof baseHashes === "object" ? baseHashes : null;
  const seen = new Set();

  const updateBaseline = (live, vpath, sentPath = null) => {
    if (!hashes || !live || seen.has(vpath)) return;
    seen.add(vpath);
    const updatedHash = (sentPath !== null ? hashes[sentPath] : undefined)
      ?? hashes[live.wirePath]
      ?? hashes[vpath]
      ?? null;
    if (typeof updatedHash === "string" && updatedHash) {
      if (live.baseHash !== updatedHash || live.created !== false) {
        live.baseHash = updatedHash;
        live.created = false;
        baselineChanged = true;
      }
    }
  };

  for (const sent of sentFiles) {
    const vpath = toVirtualPath(sent.path);
    const live = filesMap.get(vpath);
    if (!live) continue;
    updateBaseline(live, vpath, sent.path);
    if (ack === true && keep !== true && live.pending && live.text === sent.text) {
      live.pending = false;
      clearedAny = true;
    }
  }
  if (hashes) {
    for (const key of Object.keys(hashes)) {
      const vpath = toVirtualPath(key);
      const live = filesMap.get(vpath);
      if (live) updateBaseline(live, vpath, key);
    }
  }
  return { changed: baselineChanged || clearedAny, baselineChanged, clearedAny };
}

const VERSION_DIR_RE = /^\d+(?:\.\d+)*$/;
const defaultIsComment = (path) => /\.comment\.rnl$/i.test(path);

/** Whether a workspace path is a non-comment `.rnl` package candidate. */
export function isLocalPackagePath(vpath, isComment = defaultIsComment) {
  return typeof vpath === "string" && /\.rnl$/i.test(vpath) && !isComment(vpath);
}

function parentDir(vpath) {
  const cut = vpath.lastIndexOf("/");
  if (cut < 0) return "";
  return cut === 0 ? "/" : vpath.slice(0, cut);
}

/**
 * Partition workspace files into pool items and package-search directories for `web.setPool`.
 * - When `autoInclude` is `true`, all non-comment workspace files join `poolPaths` and local
 *   package directories are listed in `searched`.
 * - When `autoInclude` is `false`, only non-comment `.rnl` files are placed in `searchPaths`
 *   (passed with `searchPath: true`) and their directories in `searched`, so explicit
 *   `@USE-PACKAGE` resolves without adding ordinary netlists or packages to the Auto Include pool.
 */
export function planWorkspacePool(vpaths, { entryVpath = "", autoInclude = false, isComment = defaultIsComment } = {}) {
  const entryDir = entryVpath ? parentDir(entryVpath) : "";
  const seenDirs = new Set();
  const extraDirs = [];
  let hasEntryDirPkg = false;
  const poolPaths = [];
  const searchPaths = [];

  const addDir = (dir) => {
    if (!dir || seenDirs.has(dir)) return;
    seenDirs.add(dir);
    if (dir === entryDir) hasEntryDirPkg = true;
    else extraDirs.push(dir);
  };

  for (const vpath of vpaths) {
    if (!vpath || isComment(vpath)) continue;
    const isPkg = isLocalPackagePath(vpath, isComment);
    if (isPkg) {
      const dir = parentDir(vpath);
      const leaf = dir === "/" ? "" : dir.slice(dir.lastIndexOf("/") + 1);
      if (leaf && VERSION_DIR_RE.test(leaf)) addDir(parentDir(dir) || dir);
      else addDir(dir);
    }
    if (autoInclude === true) poolPaths.push(vpath);
    else if (isPkg) searchPaths.push(vpath);
  }

  const searched = hasEntryDirPkg ? [entryDir, ...extraDirs] : extraDirs;
  return { poolPaths, searchPaths, searched };
}

/**
 * Filter `baseItems` (such as `sourceOpened()` rows from `pool.js`) and merge workspace entries
 * through `planWorkspacePool`. Built-in items are preserved; items belonging to `workspaceFiles`
 * are kept only when permitted by `plan.poolPaths` or `plan.searchPaths` (with `searchPath: true`
 * enforced for `searchPaths`), so an opened `.sp` is not leaked into `pool` when `autoInclude` is
 * `false`. Items belonging to any other workspace are dropped.
 */
export function selectWorkspacePoolItems(baseItems = [], {
  workspaceFiles = null,
  entryVpath = "",
  autoInclude = false,
  isComment = defaultIsComment,
  makeItem,
} = {}) {
  const items = [];
  const seen = new Set();
  if (!workspaceFiles) {
    for (const item of baseItems) if (item?.builtin) items.push(item);
    return { items, searched: [] };
  }
  const plan = planWorkspacePool(workspaceFiles.keys(), { entryVpath, autoInclude, isComment });
  const poolSet = new Set(plan.poolPaths);
  const searchSet = new Set(plan.searchPaths);

  for (const item of baseItems) {
    if (!item) continue;
    if (item.builtin) {
      items.push(item);
      continue;
    }
    if (item.source?.files !== workspaceFiles) continue;
    if (isComment(item.path) || seen.has(item.path)) continue;
    if (poolSet.has(item.path)) {
      seen.add(item.path);
      items.push(item.searchPath ? { ...item, searchPath: false } : item);
    } else if (searchSet.has(item.path)) {
      seen.add(item.path);
      items.push(item.searchPath ? item : { ...item, searchPath: true });
    }
  }
  for (const vpath of plan.poolPaths) {
    if (seen.has(vpath)) continue;
    const read = workspaceFiles.get(vpath);
    if (!read) continue;
    seen.add(vpath);
    items.push(makeItem(vpath, read, false));
  }
  for (const vpath of plan.searchPaths) {
    if (seen.has(vpath)) continue;
    const read = workspaceFiles.get(vpath);
    if (!read) continue;
    seen.add(vpath);
    items.push(makeItem(vpath, read, true));
  }
  return { items, searched: plan.searched };
}

/**
 * Decide how to reconcile a newer `remote` snapshot loaded from IndexedDB against `local`.
 * - `"replace"`: `local` is empty, or this tab has no unpersisted local divergence
 *   (`hasLocalDivergence !== true`) while entry, settings, files, or text changed.
 * - `"merge-metadata"`: same `entryVpath`, `activeEntry`, and workspace settings (`autoInclude`,
 *   `includeStd`), `!filesChanged`, and identical `text` across every file in `local` and `remote`
 *   (only `baseHash`/`created`/`pending`/`rev` differ). Callers update metadata in place and
 *   retain the existing `workspaceFiles` Map reference.
 * - `"stale"`: `hasLocalDivergence === true` (this tab has an in-flight or failed local edit)
 *   and `remote` differs in entry, settings, file set, or file text.
 */
export function reconcileRemoteSnapshot(local, remote, { filesChanged = false, hasLocalDivergence = false } = {}) {
  if (!remote) return { action: "ignore" };
  if (!local) return { action: "replace" };
  const sameEntry = remote.entryVpath === local.entryVpath && remote.activeEntry === local.activeEntry;
  const sameSettings = remote.autoInclude === local.autoInclude && remote.includeStd === local.includeStd;
  let allTextsMatch = sameEntry && local.files.size === remote.files.size;
  if (allTextsMatch) {
    for (const [vpath, live] of local.files) {
      const rem = remote.files.get(vpath);
      if (!rem || rem.text !== live.text) {
        allTextsMatch = false;
        break;
      }
    }
  }
  if (sameEntry && sameSettings && !filesChanged && allTextsMatch) return { action: "merge-metadata" };
  if (hasLocalDivergence === true) return { action: "stale" };
  return { action: "replace" };
}

/**
 * Apply a boolean workspace setting (`auto-include` or `include-std`) to a panel snapshot.
 * Returns `true` when the snapshot field actually changed.
 */
export function applyPanelSetting(snapshot, key, value) {
  if (!snapshot || typeof value !== "boolean") return false;
  const field = key === "auto-include" ? "autoInclude" : key === "include-std" ? "includeStd" : null;
  if (!field || snapshot[field] === value) return false;
  snapshot[field] = value;
  return true;
}

const OPTIONAL_WARM_PATH = /(?:^|\/)(?:fonts|icons)\/|(?:^|\/)(?:fonts\.css|solver\.json|solver-worker\.js|solver\.js|rnl_solver_wasm\.wasm)$|\.(?:woff2?|ttf|otf|ico|png|svg|jpe?g|webp|gif)$/i;

/**
 * Return `true` when `rawUrl` is cross-origin, malformed, or an optional asset (fonts, icons,
 * solver metadata/scripts/WASM) that must not be treated as startup-required for `panelCache=ready`.
 */
export function isOptionalWarmUrl(rawUrl, baseUrl) {
  try {
    const base = new URL(baseUrl);
    const url = new URL(rawUrl, base);
    if (url.origin !== base.origin) return true;
    return OPTIONAL_WARM_PATH.test(url.pathname);
  } catch {
    return true;
  }
}

/**
 * Apply only metadata (`baseHash`, `created`, `pending`, `encoding`) from `remote` to `local`
 * in place for files whose `text` strictly equals `remoteFile.text`. Never overwrites `text` and
 * never replaces `local.files` or the caller's `workspaceFiles` Map reference.
 */
export function applyRemoteMetadata(local, remote) {
  let updatedCount = 0;
  let allMatched = local.files.size === remote.files.size;
  for (const [vpath, rem] of remote.files) {
    const live = local.files.get(vpath);
    if (!live || live.text !== rem.text) {
      allMatched = false;
      continue;
    }
    if (live.baseHash !== rem.baseHash || live.created !== rem.created || live.pending !== rem.pending || live.encoding !== rem.encoding) {
      live.baseHash = rem.baseHash;
      live.created = rem.created;
      live.pending = rem.pending;
      live.encoding = rem.encoding;
      updatedCount += 1;
    }
  }
  const remaining = [...local.files.values()].filter((f) => f.pending).length;
  local.pendingCount = remaining === 0 ? 0 : Math.max(remaining, remote.pendingCount ?? remaining);
  return { updatedCount, allMatched };
}

/** Read a record's monotonic revision integer (legacy records without `rev` are treated as `0`). */
export function readSnapshotRev(raw) {
  return raw && Number.isInteger(raw.rev) && raw.rev >= 0 ? raw.rev : 0;
}

/** Deserialize a stored panel snapshot record into an in-memory snapshot object, or `null` if invalid. */
export function deserializeSnapshot(raw) {
  if (!raw || raw.version !== 1 || typeof raw.entryVpath !== "string" || !raw.entryVpath || !Array.isArray(raw.files)) {
    return null;
  }
  const files = new Map();
  for (const item of raw.files) {
    if (!item || typeof item.vpath !== "string" || typeof item.text !== "string") continue;
    files.set(item.vpath, {
      wirePath: typeof item.wirePath === "string" ? item.wirePath : item.vpath,
      vpath: item.vpath,
      text: item.text,
      encoding: typeof item.encoding === "string" && item.encoding ? item.encoding : "utf-8",
      baseHash: typeof item.baseHash === "string" ? item.baseHash : null,
      created: item.created === true,
      pending: item.pending === true,
    });
  }
  if (!files.has(raw.entryVpath)) return null;
  const hasPending = [...files.values()].some((f) => f.pending);
  const pendingCount = hasPending ? Math.max(1, Number(raw.pendingCount) || 1) : 0;
  return {
    rev: readSnapshotRev(raw),
    entry: raw.entry || raw.entryVpath,
    entryVpath: raw.entryVpath,
    activeEntry: typeof raw.activeEntry === "string" && raw.activeEntry ? raw.activeEntry : raw.entryVpath,
    commentFile: raw.commentFile || null,
    commentVpath: raw.commentVpath || null,
    level: typeof raw.level === "string" && raw.level ? raw.level : null,
    includeStd: typeof raw.includeStd === "boolean" ? raw.includeStd : null,
    autoInclude: typeof raw.autoInclude === "boolean" ? raw.autoInclude : null,
    pendingCount,
    files,
  };
}

/** Serialize an in-memory panel snapshot for IndexedDB storage. */
export function serializeSnapshot(snapshot) {
  if (!snapshot) return null;
  return {
    version: 1,
    rev: readSnapshotRev(snapshot),
    entry: snapshot.entry,
    entryVpath: snapshot.entryVpath,
    activeEntry: snapshot.activeEntry,
    commentFile: snapshot.commentFile,
    commentVpath: snapshot.commentVpath,
    level: snapshot.level,
    includeStd: snapshot.includeStd,
    autoInclude: snapshot.autoInclude,
    pendingCount: snapshot.pendingCount,
    files: [...snapshot.files.values()].map((f) => ({ ...f })),
  };
}

/**
 * Create a serialized, optimistic-concurrency IndexedDB store for one panel session key.
 * - Clears the cached `dbPromise` on `onerror`, `onblocked`, `onclose`, `onversionchange`, or
 *   thrown errors so subsequent writes can retry.
 * - Executes `saveFull` and `saveLevel` as single-transaction read-modify-write operations.
 * - Never swallows transaction failures: always returns `{ ok: true, rev, ... }` or
 *   `{ ok: false, reason: "unavailable" | "error" | "abort" | "stale", ... }`.
 */
export function createSnapshotStore({
  storageKey,
  dbName = "rnl-panel-store",
  dbVersion = 1,
  storeName = "snapshots",
  getIndexedDB = () => (typeof globalThis.indexedDB !== "undefined" ? globalThis.indexedDB : null),
}) {
  let dbPromise = null;
  let queue = Promise.resolve();

  function openDb() {
    if (dbPromise) return dbPromise;
    let idb = null;
    try {
      idb = getIndexedDB();
    } catch {
      return Promise.resolve(null);
    }
    if (!idb) return Promise.resolve(null);
    let failedSync = false;
    let pending;
    pending = new Promise((resolve) => {
      try {
        const req = idb.open(dbName, dbVersion);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onclose = () => { if (dbPromise === pending) dbPromise = null; };
          db.onversionchange = () => {
            if (dbPromise === pending) dbPromise = null;
            try { db.close?.(); } catch { /* ignore */ }
          };
          resolve(db);
        };
        req.onerror = () => { if (dbPromise === pending) dbPromise = null; resolve(null); };
        req.onblocked = () => { if (dbPromise === pending) dbPromise = null; resolve(null); };
      } catch {
        failedSync = true;
        resolve(null);
      }
    });
    if (!failedSync) dbPromise = pending;
    return pending;
  }

  function enqueue(task) {
    const run = queue.catch(() => {}).then(task);
    queue = run.catch(() => {});
    return run;
  }

  async function load() {
    if (!storageKey) return { ok: true, snapshot: null };
    const db = await openDb();
    if (!db) return { ok: false, reason: "unavailable", error: "IndexedDB is unavailable." };
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      try {
        const tx = db.transaction(storeName, "readonly");
        const req = tx.objectStore(storeName).get(storageKey);
        req.onsuccess = () => finish({ ok: true, snapshot: deserializeSnapshot(req.result) });
        req.onerror = () => finish({ ok: false, reason: "error", error: req.error?.message || "IndexedDB read failed." });
        tx.onerror = () => finish({ ok: false, reason: "error", error: tx.error?.message || "IndexedDB transaction failed." });
        tx.onabort = () => finish({ ok: false, reason: "abort", error: tx.error?.message || "IndexedDB transaction aborted." });
      } catch (err) {
        dbPromise = null;
        finish({ ok: false, reason: "error", error: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  async function runReadWrite(mutate) {
    if (!storageKey) return { ok: false, reason: "unavailable", error: "Missing storage key." };
    const db = await openDb();
    if (!db) return { ok: false, reason: "unavailable", error: "IndexedDB is unavailable." };
    return new Promise((resolve) => {
      let settled = false;
      let outcome = null;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      try {
        const tx = db.transaction(storeName, "readwrite");
        const store = tx.objectStore(storeName);
        tx.oncomplete = () => finish(outcome ?? { ok: true });
        tx.onerror = () => finish(outcome && !outcome.ok ? outcome : { ok: false, reason: "error", error: tx.error?.message || "IndexedDB transaction failed." });
        tx.onabort = () => finish(outcome && !outcome.ok ? outcome : { ok: false, reason: "abort", error: tx.error?.message || "IndexedDB transaction aborted." });
        const getReq = store.get(storageKey);
        getReq.onsuccess = () => {
          try {
            outcome = mutate(store, getReq.result);
            if (outcome && !outcome.ok) {
              try { tx.abort(); } catch { finish(outcome); }
            }
          } catch (err) {
            outcome = { ok: false, reason: "error", error: err instanceof Error ? err.message : String(err) };
            try { tx.abort(); } catch { finish(outcome); }
          }
        };
        getReq.onerror = () => {
          outcome = { ok: false, reason: "error", error: getReq.error?.message || "IndexedDB read failed." };
        };
      } catch (err) {
        dbPromise = null;
        finish({ ok: false, reason: "error", error: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  function saveFull(payload, expectedRev) {
    const getExpected = typeof expectedRev === "function" ? expectedRev : () => expectedRev;
    return enqueue(() => runReadWrite((store, existing) => {
      const existingRev = existing ? readSnapshotRev(existing) : null;
      const rawExpected = getExpected();
      const wantRev = rawExpected === null || rawExpected === undefined ? null : readSnapshotRev({ rev: rawExpected });
      if (existingRev !== wantRev) {
        return { ok: false, reason: "stale", currentRev: existingRev, error: "Snapshot was updated by another tab." };
      }
      const nextRev = existingRev === null ? 1 : existingRev + 1;
      if (payload) store.put({ ...payload, rev: nextRev }, storageKey);
      else store.delete(storageKey);
      return { ok: true, rev: nextRev, prevRev: existingRev };
    }));
  }

  function saveLevel(entryVpath, level) {
    return enqueue(() => runReadWrite((store, existing) => {
      if (!existing || existing.entryVpath !== entryVpath) {
        return { ok: true, rev: existing ? readSnapshotRev(existing) : null, prevRev: existing ? readSnapshotRev(existing) : null, skipped: true };
      }
      const existingRev = readSnapshotRev(existing);
      if (existing.level === level) {
        return { ok: true, rev: existingRev, prevRev: existingRev, skipped: true };
      }
      const nextRev = existingRev + 1;
      store.put({ ...existing, level, rev: nextRev }, storageKey);
      return { ok: true, rev: nextRev, prevRev: existingRev, skipped: false };
    }));
  }

  return { load, saveFull, saveLevel };
}

function waitForWorkerActivation(worker) {
  if (!worker) return new Promise(() => {});
  if (worker.state === "activated") return Promise.resolve(worker);
  if (worker.state === "redundant") return new Promise(() => {});
  return new Promise((resolve) => {
    const onState = () => {
      if (worker.state === "activated") {
        worker.removeEventListener?.("statechange", onState);
        resolve(worker);
      } else if (worker.state === "redundant") {
        worker.removeEventListener?.("statechange", onState);
      }
    };
    worker.addEventListener?.("statechange", onState);
  });
}

function withTimeout(promise, ms) {
  if (ms <= 0) return Promise.resolve({ timedOut: true, value: null });
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ timedOut: true, value: null }), ms);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve({ timedOut: false, value }); },
      () => { clearTimeout(timer); resolve({ timedOut: false, value: null }); },
    );
  });
}

async function sendWarmMessage(worker, urls, requiredUrls, timeoutMs, MessageChannelCtor) {
  let channel = null;
  try {
    channel = new MessageChannelCtor();
    const replyPromise = new Promise((resolve) => {
      channel.port1.onmessage = (event) => resolve(event?.data ?? null);
    });
    const message = Array.isArray(requiredUrls) && requiredUrls.length > 0
      ? { type: "warm", urls, requiredUrls }
      : { type: "warm", urls };
    worker.postMessage(message, [channel.port2]);
    const replied = await withTimeout(replyPromise, timeoutMs);
    return { timedOut: replied.timedOut, value: replied.value, error: false };
  } catch {
    return { timedOut: false, value: null, error: true };
  } finally {
    try { channel?.port1?.close?.(); } catch { /* ignore */ }
    try { channel?.port2?.close?.(); } catch { /* ignore */ }
  }
}

function selectPreferredWorker(reg) {
  if (!reg) return { worker: null, pending: null };
  // During an upgrade both `active` (old) and `waiting || installing` (new) exist; prefer waiting
  // for the newer worker to activate so we do not warm and accept a stale cache version.
  const pending = reg.waiting || reg.installing || null;
  return { worker: pending ? null : (reg.active || null), pending };
}

/**
 * Wait for an active Service Worker (never returning early while `reg.active` is null during first
 * install, and preferring `waiting || installing` over an older `active` worker during upgrades)
 * and send `{ type: "warm", urls }` within one unified `budgetMs` deadline.
 * Returns `status: "ready"` only when `reply.ok === true && reply.cache === expectedCache`.
 */
export async function warmServiceWorker({
  serviceWorker,
  registrationPromise = null,
  urls = [],
  requiredUrls = [],
  budgetMs = 4000,
  expectedCache = PANEL_CACHE_VERSION,
  MessageChannelCtor = globalThis.MessageChannel,
  now = () => Date.now(),
} = {}) {
  if (!serviceWorker || typeof MessageChannelCtor !== "function") {
    return { status: "unavailable", failed: [] };
  }
  const deadline = now() + Math.max(0, budgetMs);
  const remaining = () => Math.max(0, deadline - now());
  const regs = new Set();

  let regSettled = !registrationPromise;
  const trackedRegPromise = registrationPromise
    ? Promise.resolve(registrationPromise)
        .then((reg) => {
          regSettled = true;
          if (reg) regs.add(reg);
          return reg;
        })
        .catch(() => {
          regSettled = true;
          return null;
        })
    : null;

  const resolveFromReg = async (reg) => {
    if (reg) regs.add(reg);
    const { worker, pending } = selectPreferredWorker(reg);
    if (pending) return waitForWorkerActivation(pending);
    if (worker) return worker;
    return new Promise(() => {});
  };

  const activePromise = (async () => {
    const candidates = [];
    if (trackedRegPromise) {
      candidates.push(trackedRegPromise.then((reg) => {
        if (!reg) return serviceWorker.controller ?? null;
        return resolveFromReg(reg);
      }));
    }
    if (serviceWorker.ready) {
      candidates.push(Promise.resolve(serviceWorker.ready).then((reg) => {
        if (!reg) return new Promise(() => {});
        return resolveFromReg(reg);
      }).catch(() => new Promise(() => {})));
    }
    if (!candidates.length) return null;
    return Promise.race(candidates);
  })();

  const waited = await withTimeout(activePromise, remaining());
  if (waited.timedOut) return { status: "pending", failed: [] };
  let worker = waited.value;
  if (!worker) return { status: "unavailable", failed: [] };

  const findUpgrade = (regList) => {
    for (const reg of regList) {
      const cand = reg?.waiting || reg?.installing || null;
      if (cand && cand !== worker) return cand;
      if (reg?.active && reg.active !== worker) return reg.active;
    }
    return null;
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    const left = remaining();
    if (left <= 0) return { status: "pending", failed: [] };
    const replied = await sendWarmMessage(worker, urls, requiredUrls, left, MessageChannelCtor);
    if (replied.error) return { status: "unavailable", failed: [] };
    if (replied.timedOut) return { status: "pending", failed: [] };
    const data = replied.value;
    if (data?.ok === true && data?.cache === expectedCache) {
      return { status: "ready", failed: [], cache: data.cache };
    }
    const cacheMismatch = data?.cache !== expectedCache;
    let upgrade = cacheMismatch ? findUpgrade(regs) : null;
    if (cacheMismatch && !upgrade && attempt === 0 && trackedRegPromise && !regSettled) {
      const regWait = await withTimeout(trackedRegPromise, remaining());
      if (regWait.timedOut) return { status: "pending", failed: [] };
      if (regWait.value) upgrade = findUpgrade([regWait.value, ...regs]);
    }
    if (upgrade && attempt === 0) {
      const nextWait = await withTimeout(waitForWorkerActivation(upgrade), remaining());
      if (nextWait.timedOut) return { status: "pending", failed: [] };
      if (nextWait.value) {
        worker = nextWait.value;
        continue;
      }
    }
    return {
      status: "partial",
      failed: Array.isArray(data?.failed) ? data.failed : [],
      ...(cacheMismatch ? { cache: data?.cache ?? null } : {}),
    };
  }
  return { status: "pending", failed: [] };
}
