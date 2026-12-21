// Ephemeral, offline-capable sidebar panel shell (?shell=panel#k=<KEY>).
// Wraps the in-browser WebAssembly web shell with zero disk-write privileges: the viewer polls a
// short-lived local CLI bridge over relative `/panel/job` and `/panel/result` URLs authenticated
// with bidirectional HMAC-SHA256 (the raw key in `#k=` is never transmitted on the wire and stays
// in `location.hash` so agent panels keep the session address across restarts).
import { stopCanvasGestures } from "../canvas-tools.js";
import { isCommentFile } from "../comment-names.js";
import { hasSketchDrafts } from "../comment-sketch.js";
import { decodeText } from "../core/client.js";
import { modal } from "../dialog.js";
import { refreshEditing } from "../editor.js";
import { markSaved } from "../edits.js";
import { languageFor, locale, m, setAttr, setLanguage, setText } from "../i18n.js";
import { currentSource } from "../open.js";
import {
  applyPanelSetting,
  applyPullAck,
  applyRemoteMetadata,
  buildPullFiles,
  bytesToBase64,
  createSnapshotStore,
  importPanelKey,
  isOptionalWarmUrl,
  makePanelHeaders,
  MAX_PANEL_EXPORT_BYTES,
  mergePushSnapshot,
  PANEL_CACHE_VERSION,
  parsePanelKey,
  randomNonce,
  reconcileRemoteSnapshot,
  selectWorkspacePoolItems,
  serializeSnapshot,
  snapshotStorageKey,
  toVirtualPath,
  toWirePath,
  verifyPanelResponse,
  warmServiceWorker,
} from "../panel-protocol.js";
import { restoreIncludeStd } from "../standard-package.js";
import { current, doc } from "../state.js";
import { load, save } from "../util.js";
import { entrySource } from "../visit-source.js";

// web.js probes ./rnl-solver and ./solver.json at module load with no timeout. Panel mode never
// solves, so short-circuit those probes during the import to avoid stalling offline reloads on a
// closed loopback port (especially in WebKit) or emitting spurious 404 requests.
async function loadWebShell() {
  const origFetch = typeof globalThis.fetch === "function" ? globalThis.fetch : null;
  if (!origFetch || typeof location === "undefined" || typeof Response !== "function") {
    return (await import("./web.js")).default;
  }
  const solverProbeUrl = new URL("rnl-solver", location.href).href;
  const solverJsonUrl = new URL("../solver.json", import.meta.url).href;
  const wrappedFetch = (input, init) => {
    try {
      const raw = input instanceof URL ? input.href : typeof input === "string" ? input : input?.url ?? "";
      const resolved = raw ? new URL(raw, location.href).href : "";
      if (resolved === solverProbeUrl || resolved === solverJsonUrl) {
        return Promise.resolve(new Response(null, { status: 404 }));
      }
    } catch { /* fall through */ }
    return origFetch.call(globalThis, input, init);
  };
  globalThis.fetch = wrappedFetch;
  try {
    return (await import("./web.js")).default;
  } finally {
    if (globalThis.fetch === wrappedFetch) globalThis.fetch = origFetch;
  }
}
const web = await loadWebShell();

const POLL_VISIBLE_MS = 1000;
const POLL_HIDDEN_MS = 5000;
const POLL_CHAIN_MS = 50;
const DB_NAME = "rnl-panel-store";
const DB_VERSION = 1;
const STORE_NAME = "snapshots";

const EXPORT_COMMANDS = new Set(["export-png", "export-svg"]);
const STATIC_WARM_URLS = [
  "index.html",
  "style.css",
  "startup.js",
  "main.js",
  "shell.js",
  "commands.json",
  "about.json",
  "viewer-api.json",
  "panel-protocol.js",
  "shells/panel.js",
  "shells/web.js",
  "locales/languages.json",
  "locales/keys.json",
  "libraries/bundled.json",
  "fonts/fonts.css",
  "core/client.js",
  "core/worker.js",
  "core/core.js",
  "core/version.js",
  "core/packages.js",
  "core/manifest.js",
  "core/rnl_runtime_wasm.wasm",
];

document.body.classList.add("viewer-panel");

// Block drag-and-drop file opening before web.js listeners run.
for (const type of ["dragenter", "dragover", "drop"]) {
  document.addEventListener(type, (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}

// Keep `#k=<KEY>` untouched in `location.hash` for agent-panel inspection across reloads/restarts.
const rawKey = parsePanelKey(location.hash);
const storageKey = rawKey ? snapshotStorageKey(location.origin, rawKey) : "";
const tabId = randomNonce();
const snapshotStore = createSnapshotStore({
  storageKey,
  dbName: DB_NAME,
  dbVersion: DB_VERSION,
  storeName: STORE_NAME,
});
let syncChannel = null;
if (storageKey && typeof BroadcastChannel === "function") {
  try { syncChannel = new BroadcastChannel(`rnl-panel-sync:${storageKey}`); } catch { syncChannel = null; }
}
let cryptoKey = null;
let keyReady = rawKey ? importPanelKey(rawKey).then((k) => { cryptoKey = k; return k; }).catch(() => null) : Promise.resolve(null);

let workspaceFiles = new Map();
let state = null; // { rev, entry, entryVpath, activeEntry, commentFile, commentVpath, level, includeStd, autoInclude, pendingCount, files: Map }
let knownRev = null; // integer rev last loaded/committed by this tab, or null when no record existed
let localEditSeq = 0; // monotonic counter incremented before local state mutations / queued snapshot saves
let persistedEditSeq = 0; // last localEditSeq confirmed persisted to IndexedDB without intervening edits
let storageError = null; // full-snapshot persistence error only: { reason, error } | null
let levelStorageError = null; // level-only persistence error (never clears storageError)
let remoteSyncNeeded = false; // deferred cross-tab sync while temporarily busy
let remoteSyncFilesChanged = false;
let remoteSyncRunning = false;
let remoteSyncPromise = null;
let status = rawKey ? "offline" : "missing-key"; // "offline" | "connected" | "pending" | "conflict" | "missing-key"
let conflictMessage = "";
let openHandler = null;
let controlHandler = null;
let activeCapture = null; // { used: boolean, file: { name, mime, base64 } | null, error: Error | null }
let pollTimer = null;
let polling = false;
let pollWaitingSync = false;
let reprobeWanted = false;
let started = false;
let openingPush = false;
let applyingSettingCommand = false;
let pendingAutoInclude = null;
let persistQueue = Promise.resolve();
let swReadyPromise = Promise.resolve(null);
let warming = null;
let warmedLocale = null;
let hasPushed = false;
let i18nReadyDone = false;
let resolveI18nReady = null;
const i18nReady = new Promise((resolve) => {
  resolveI18nReady = () => {
    if (i18nReadyDone) return;
    i18nReadyDone = true;
    resolve();
  };
});
let copyFeedbackTimer = null;

let syncWrap = null;
let syncButton = null;
let syncBadge = null;
let syncPopover = null;
let syncStatusLine = null;
let syncDetailLine = null;
let syncDownloadButton = null;
let syncCopyButton = null;
let syncFeedbackLine = null;

const baseName = (path) => String(path || "").split(/[\\/]/).pop() || "file";
const jobUrl = () => new URL("panel/job", location.href);
const resultUrl = () => new URL("panel/result", location.href);
const currentLevelTitle = () => doc?.levels[current]?.title ?? null;

function fileGetter(vpath, text) {
  const file = new File([text], baseName(vpath), { type: "text/plain" });
  return () => file;
}

function makeSource(files, entry) {
  const read = async (path) => {
    const get = files.get(path);
    if (!get) return null;
    return decodeText(await (await get()).arrayBuffer());
  };
  return {
    files,
    name: entry.startsWith("/") ? entry.slice(1) : entry,
    path: entry,
    async open() {
      const text = await read(entry);
      if (text === null) throw new Error(`${entry} could not be read.`);
      return { path: entry, text };
    },
    read,
  };
}

function rebuildWorkspaceFiles(filesMap) {
  const next = new Map();
  for (const [vpath, item] of filesMap) next.set(vpath, fileGetter(vpath, item.text));
  workspaceFiles = next;
  return next;
}

function buildPoolPayload(baseItems = []) {
  const autoInclude = typeof pendingAutoInclude === "boolean"
    ? pendingAutoInclude
    : (state && typeof state.autoInclude === "boolean"
        ? state.autoInclude
        : load("auto-include", false) === true);
  return selectWorkspacePoolItems(baseItems, {
    workspaceFiles: state ? workspaceFiles : null,
    entryVpath: state?.entryVpath ?? "",
    autoInclude,
    isComment: isCommentFile,
    makeItem: (vpath, read, isSearchPath) => ({
      path: vpath,
      read,
      source: makeSource(workspaceFiles, vpath),
      ...(isSearchPath ? { searchPath: true } : {}),
    }),
  });
}

async function syncWorkspacePool(reload = false) {
  if (!web.setPool) return;
  const { items, searched } = buildPoolPayload();
  try {
    await web.setPool(items, reload, [], searched);
  } catch {
    // Keep going; openSource reports real parse/build failures.
  }
}

function applyWorkspaceSettings(snapshot) {
  if (!snapshot) return;
  if (typeof snapshot.includeStd === "boolean") restoreIncludeStd(snapshot.includeStd);
  if (typeof snapshot.autoInclude === "boolean") void save("auto-include", snapshot.autoInclude);
}

function chooseActiveEntry(snapshot, preferred = null) {
  if (preferred && snapshot.files.has(preferred) && (preferred === snapshot.entryVpath || isCommentFile(preferred))) {
    return preferred;
  }
  if (snapshot.commentVpath && snapshot.files.has(snapshot.commentVpath) && isCommentFile(snapshot.commentVpath)) {
    return snapshot.commentVpath;
  }
  return snapshot.entryVpath;
}

function broadcastUpdate(detail) {
  if (!syncChannel) return;
  try { syncChannel.postMessage({ type: "updated", sender: tabId, ...detail }); } catch { /* ignore */ }
}

function recordStorageResult(result) {
  const wasStale = storageError?.reason === "stale";
  if (result.ok) {
    storageError = null;
    levelStorageError = null;
  } else {
    storageError = { reason: result.reason || "error", error: result.error || "" };
  }
  syncBeforeUnload();
  renderSyncUi();
  if (result.ok && wasStale) schedulePoll(0);
  return result;
}

const hasLocalDivergence = () => localEditSeq !== persistedEditSeq;

function persistSnapshot({ filesChanged = false } = {}) {
  if (!storageKey) return Promise.resolve({ ok: false, reason: "unavailable", error: "Missing storage key." });
  const targetSeq = localEditSeq;
  const payload = serializeSnapshot(state);
  const entryVpath = state?.entryVpath ?? null;
  const pendingCount = state?.pendingCount ?? 0;
  const run = persistQueue.catch(() => {}).then(async () => {
    const res = await snapshotStore.saveFull(payload, knownRev);
    if (res.ok) {
      knownRev = res.rev;
      if (state) state.rev = res.rev;
      if (localEditSeq === targetSeq) persistedEditSeq = targetSeq;
      broadcastUpdate({ rev: res.rev, prevRev: res.prevRev, levelOnly: false, entryVpath, pendingCount, filesChanged });
    }
    return recordStorageResult(res);
  });
  persistQueue = run.catch(() => {});
  return run;
}

function persistLevel(entryVpath, level) {
  if (!storageKey || !entryVpath) return Promise.resolve({ ok: true, skipped: true });
  const run = persistQueue.catch(() => {}).then(async () => {
    const res = await snapshotStore.saveLevel(entryVpath, level);
    // Level-only persistence is tracked separately and must never clear a full-snapshot error or
    // stale warning (including when `res.skipped === true`, where alignment is not confirmed).
    if (!res.ok) {
      levelStorageError = { reason: res.reason || "error", error: res.error || "" };
    } else if (!res.skipped) {
      levelStorageError = null;
      const aligned = res.prevRev === knownRev;
      if (aligned) {
        knownRev = res.rev;
        if (state) state.rev = res.rev;
      }
      broadcastUpdate({ rev: res.rev, prevRev: res.prevRev, levelOnly: true, entryVpath });
    }
    renderSyncUi();
    return res;
  });
  persistQueue = run.catch(() => {});
  return run;
}

function shouldWarnBeforeUnload() {
  return Boolean(state && state.pendingCount > 0);
}

function handleBeforeUnload(event) {
  if (!shouldWarnBeforeUnload()) return;
  event.preventDefault();
  event.returnValue = "";
}

function syncBeforeUnload() {
  window.onbeforeunload = shouldWarnBeforeUnload() ? handleBeforeUnload : null;
}

function effectiveStatus() {
  if (!rawKey) return "missing-key";
  if (conflictMessage || storageError?.reason === "stale") return "conflict";
  if (state && state.pendingCount > 0) return "pending";
  return status === "connected" ? "connected" : "offline";
}

function exportableFiles() {
  if (!state) return [];
  const pending = [...state.files.values()].filter((f) => f.pending);
  if (pending.length) return pending;
  if (state.commentVpath && state.files.has(state.commentVpath)) return [state.files.get(state.commentVpath)];
  if (state.activeEntry && isCommentFile(state.activeEntry) && state.files.has(state.activeEntry)) {
    return [state.files.get(state.activeEntry)];
  }
  return [];
}

function triggerDownload(name, text) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy when Clipboard API is restricted.
    }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0;";
  document.body.append(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  area.remove();
  return ok;
}

function setFeedback(message) {
  if (!syncFeedbackLine) return;
  clearTimeout(copyFeedbackTimer);
  if (!message) {
    syncFeedbackLine.hidden = true;
    syncFeedbackLine.textContent = "";
    return;
  }
  setText(syncFeedbackLine, message);
  syncFeedbackLine.hidden = false;
  copyFeedbackTimer = setTimeout(() => setFeedback(""), 3000);
}

function renderSyncUi() {
  const kind = effectiveStatus();
  const pending = state?.pendingCount ?? 0;
  document.body.dataset.panelStatus = kind;
  document.body.dataset.panelPending = String(pending);
  document.body.dataset.panelStorage = storageError ? "failed" : "ok";
  if (storageError) document.body.dataset.panelStorageReason = storageError.reason;
  else delete document.body.dataset.panelStorageReason;
  document.body.dataset.panelLevelStorage = levelStorageError ? "failed" : "ok";
  if (!syncButton) return;
  syncButton.dataset.status = kind;
  syncBadge.hidden = pending <= 0;
  syncBadge.textContent = pending > 99 ? "99+" : String(pending);

  let label;
  if (kind === "missing-key") label = m("Missing session key");
  else if (kind === "conflict") label = m("Sync conflict — comments kept");
  else if (storageError && pending > 0) label = m("Storage error — keep tab open");
  else if (kind === "pending") label = m`Unsaved changes (${pending})`;
  else if (kind === "connected") label = m("Connected");
  else label = m("Offline — ready for comments");

  setAttr(syncButton, "title", label);
  setAttr(syncButton, "aria-label", label);
  setText(syncStatusLine, label);

  syncDetailLine.classList.toggle("panel-sync-warning", Boolean(storageError || levelStorageError));
  if (conflictMessage) {
    setText(syncDetailLine, conflictMessage);
    syncDetailLine.hidden = false;
  } else if (storageError?.reason === "stale") {
    setText(syncDetailLine, m("Another tab updated this panel. Local changes were not overwritten; download or copy your comments to back them up."));
    syncDetailLine.hidden = false;
  } else if (storageError) {
    setText(syncDetailLine, m("Could not save to browser storage. Keep this tab open and download or copy your comments to back them up."));
    syncDetailLine.hidden = false;
  } else if (levelStorageError) {
    setText(syncDetailLine, m("Could not save the current subcircuit level to browser storage."));
    syncDetailLine.hidden = false;
  } else if (kind === "pending") {
    setText(syncDetailLine, m("Kept in this panel until saved to a file."));
    syncDetailLine.hidden = false;
  } else if (kind === "offline") {
    setText(syncDetailLine, m("No bridge is listening right now. Sketches stay saved locally."));
    syncDetailLine.hidden = false;
  } else if (kind === "missing-key") {
    setText(syncDetailLine, m("Reopen this panel from the address provided by RNL."));
    syncDetailLine.hidden = false;
  } else {
    syncDetailLine.hidden = true;
    syncDetailLine.textContent = "";
  }

  const files = exportableFiles();
  const hasExport = files.length > 0;
  syncDownloadButton.disabled = !hasExport;
  syncCopyButton.disabled = !hasExport;
}

function setStatus(next) {
  status = next;
  renderSyncUi();
}

function closePopover() {
  if (!syncPopover || syncPopover.hidden) return;
  syncPopover.hidden = true;
  syncButton?.setAttribute("aria-expanded", "false");
}

function mountPanelControls(toolbar) {
  if (!toolbar || syncWrap) return;
  syncWrap = document.createElement("div");
  syncWrap.id = "panel-sync-wrap";
  syncWrap.className = "panel-sync-wrap";

  syncButton = document.createElement("button");
  syncButton.type = "button";
  syncButton.id = "panel-sync-button";
  syncButton.className = "panel-sync-button";
  syncButton.setAttribute("aria-haspopup", "dialog");
  syncButton.setAttribute("aria-expanded", "false");
  syncButton.setAttribute("aria-controls", "panel-sync-popover");

  const dot = document.createElement("span");
  dot.className = "panel-sync-dot";
  dot.setAttribute("aria-hidden", "true");
  syncBadge = document.createElement("span");
  syncBadge.id = "panel-sync-badge";
  syncBadge.className = "panel-sync-badge";
  syncBadge.hidden = true;
  syncButton.append(dot, syncBadge);

  syncPopover = document.createElement("div");
  syncPopover.id = "panel-sync-popover";
  syncPopover.className = "panel-sync-popover";
  syncPopover.setAttribute("role", "dialog");
  setAttr(syncPopover, "aria-label", m("Panel sync"));
  syncPopover.hidden = true;

  syncStatusLine = document.createElement("p");
  syncStatusLine.className = "panel-sync-status";
  syncDetailLine = document.createElement("p");
  syncDetailLine.className = "panel-sync-detail";
  syncDetailLine.hidden = true;

  const actions = document.createElement("div");
  actions.className = "panel-sync-actions";

  syncDownloadButton = document.createElement("button");
  syncDownloadButton.type = "button";
  syncDownloadButton.id = "panel-sync-download";
  setText(syncDownloadButton, m("Download .comment.rnl"));
  syncDownloadButton.addEventListener("click", () => {
    const files = exportableFiles();
    for (const file of files) triggerDownload(baseName(file.wirePath || file.vpath), file.text);
  });

  syncCopyButton = document.createElement("button");
  syncCopyButton.type = "button";
  syncCopyButton.id = "panel-sync-copy";
  setText(syncCopyButton, m("Copy comment RNL"));
  syncCopyButton.addEventListener("click", async () => {
    const files = exportableFiles();
    if (!files.length) return;
    const text = files.length === 1
      ? files[0].text
      : files.map((f) => `* ${baseName(f.wirePath || f.vpath)}\n${f.text}`).join("\n");
    setFeedback((await copyText(text)) ? m("Copied to clipboard.") : m("Could not copy to clipboard."));
  });

  syncFeedbackLine = document.createElement("p");
  syncFeedbackLine.className = "panel-sync-feedback";
  syncFeedbackLine.hidden = true;
  syncFeedbackLine.setAttribute("aria-live", "polite");

  actions.append(syncDownloadButton, syncCopyButton);
  syncPopover.append(syncStatusLine, syncDetailLine, actions, syncFeedbackLine);
  syncWrap.append(syncButton, syncPopover);
  toolbar.append(syncWrap);
  stopCanvasGestures(syncWrap, syncPopover);

  syncButton.addEventListener("click", () => {
    const opening = syncPopover.hidden;
    syncPopover.hidden = !opening;
    syncButton.setAttribute("aria-expanded", String(opening));
    if (opening) {
      toolbar.dispatchEvent(new CustomEvent("panel-popover-open", { detail: { source: "sync" } }));
      setFeedback("");
      renderSyncUi();
      void probeNow();
    }
  });
  toolbar.addEventListener("panel-popover-open", (event) => {
    if (event.detail?.source !== "sync") closePopover();
  });

  document.addEventListener("pointerdown", (event) => {
    if (!syncPopover.hidden && !syncWrap.contains(event.target)) closePopover();
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !syncPopover.hidden) {
      event.preventDefault();
      event.stopImmediatePropagation();
      closePopover();
    }
  }, true);

  renderSyncUi();
}

function collectWarmUrls(curLocale = locale()) {
  const urls = new Set(STATIC_WARM_URLS);
  const requiredUrls = new Set();
  if (curLocale && curLocale !== "en") {
    for (const rel of ["locales/languages.json", "locales/keys.json", `locales/${curLocale}.json`]) {
      const href = new URL(rel, location.href).href;
      urls.add(href);
      requiredUrls.add(href);
    }
  }
  for (const link of document.querySelectorAll('link[rel="modulepreload"], link[rel="preload"], link[rel="stylesheet"], link[rel="icon"]')) {
    if (!link.href) continue;
    urls.add(link.href);
    const rel = (link.getAttribute("rel") || "").toLowerCase().split(/\s+/);
    if ((rel.includes("modulepreload") || rel.includes("stylesheet")) && !isOptionalWarmUrl(link.href, location.href)) {
      requiredUrls.add(link.href);
    }
  }
  for (const script of document.querySelectorAll("script[src]")) {
    if (!script.src) continue;
    urls.add(script.src);
    if (!isOptionalWarmUrl(script.src, location.href)) {
      requiredUrls.add(script.src);
    }
  }
  if (typeof performance !== "undefined" && performance.getEntriesByType) {
    for (const entry of performance.getEntriesByType("resource")) {
      if (entry.name) urls.add(entry.name);
    }
  }
  return { urls: [...urls], requiredUrls: [...requiredUrls] };
}

function warmCache(budgetMs = 4000) {
  if (!("serviceWorker" in navigator)) {
    document.body.dataset.panelCache = "unavailable";
    return Promise.resolve({ status: "unavailable", failed: [] });
  }
  const deadline = Date.now() + Math.max(0, budgetMs);
  const previous = warming;
  const gate = previous
    ? Promise.race([
        previous.catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, Math.max(0, deadline - Date.now()))),
      ])
    : Promise.resolve();
  const next = gate.then(async () => {
    const left = Math.max(0, deadline - Date.now());
    const curLocale = locale();
    const { urls, requiredUrls } = collectWarmUrls(curLocale);
    const result = await warmServiceWorker({
      serviceWorker: navigator.serviceWorker,
      registrationPromise: swReadyPromise,
      urls,
      requiredUrls,
      budgetMs: left,
      expectedCache: PANEL_CACHE_VERSION,
    });
    if (result.status === "ready") {
      warmedLocale = curLocale;
      document.body.dataset.panelCache = locale() === curLocale ? "ready" : "pending";
    } else {
      document.body.dataset.panelCache = result.status;
    }
    return result;
  });
  let tracked;
  tracked = next.catch(() => {}).finally(() => { if (warming === tracked) warming = null; });
  warming = tracked;
  return next;
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    document.body.dataset.panelCache = "unavailable";
    return Promise.resolve(null);
  }
  document.body.dataset.panelCache = "pending";
  return navigator.serviceWorker.register("./panel-sw.js", { scope: "./" })
    .then((reg) => {
      void Promise.all([navigator.serviceWorker.ready, i18nReady]).then(() => {
        if (!warming && document.body.dataset.panelCache !== "ready") void warmCache(4000);
      }).catch(() => {});
      return reg;
    })
    .catch(() => {
      document.body.dataset.panelCache = "unavailable";
      return null;
    });
}

async function runViewerCommand(command, args = {}) {
  if (controlHandler) {
    if (command === "state") return controlHandler({ state: true });
    if (command === "commands") return controlHandler({ list: true });
    return controlHandler({ command, args });
  }
  const api = window.rnlViewer;
  if (!api) return { ok: false, reason: "failed", message: "Viewer API is not ready." };
  if (command === "state") return { ok: true, result: api.state() };
  if (command === "commands") return { ok: true, result: api.commands() };
  return api.run(command, args);
}

async function goLevelIfNeeded(level) {
  if (!level || !doc) return { ok: true };
  if (currentLevelTitle() === level) return { ok: true };
  return runViewerCommand("go-level", { name: level });
}

async function openSnapshot(snapshot) {
  if (!openHandler) return false;
  rebuildWorkspaceFiles(snapshot.files);
  applyWorkspaceSettings(snapshot);
  await syncWorkspacePool(true);
  const primary = chooseActiveEntry(snapshot, snapshot.activeEntry);
  snapshot.activeEntry = primary;
  openingPush = true;
  try {
    let opened = Boolean(await openHandler(makeSource(workspaceFiles, primary))) && Boolean(doc);
    if (!opened && primary !== snapshot.entryVpath) {
      snapshot.activeEntry = snapshot.entryVpath;
      opened = Boolean(await openHandler(makeSource(workspaceFiles, snapshot.entryVpath))) && Boolean(doc);
    }
    return opened;
  } finally {
    openingPush = false;
    if (remoteSyncNeeded && !remoteSyncRunning && !isBusyForRemoteSync()) void flushRemoteSync();
  }
}

async function postResult(payload, { allowStatus = [200] } = {}) {
  if (!cryptoKey) return { response: null, verified: false, body: null };
  try {
    const { nonce, headers } = await makePanelHeaders(cryptoKey, { "Content-Type": "application/json" });
    const response = await fetch(resultUrl(), {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      cache: "no-store",
    });
    const verified = await verifyPanelResponse(response, cryptoKey, nonce, { allowStatus });
    let body = null;
    if (verified && response.status !== 204) {
      try { body = await response.json(); } catch { body = null; }
    }
    return { response, verified, body };
  } catch {
    return { response: null, verified: false, body: null };
  }
}

function matchLanguage(raw) {
  if (typeof raw !== "string") return null;
  const tag = raw.trim().replaceAll("_", "-");
  return tag ? languageFor(tag)?.code ?? null : null;
}

async function applyPushLanguage(job) {
  const urlLang = matchLanguage(new URLSearchParams(location.search).get("lang"));
  const jobLang = matchLanguage(job?.lang);
  const jobSystemLang = matchLanguage(job?.systemLang);
  const savedLang = load("language", null);
  let target = null;
  let persist = false;
  if (jobLang) {
    target = jobLang;
    persist = true;
  } else if (!urlLang && savedLang === null && jobSystemLang) {
    target = jobSystemLang;
    persist = false;
  }
  if (!target || (target === locale() && (!persist || savedLang === target))) return;
  try {
    await setLanguage(target, { persist });
  } catch {
    // Keep the current language if the requested catalog cannot be loaded.
  }
}

async function handlePush(job) {
  if (modal()) {
    await postResult({ id: job.id, ok: false, reason: "busy", error: "A dialog is open in the panel." });
    return;
  }
  if (hasSketchDrafts()) {
    await postResult({ id: job.id, ok: false, reason: "busy", error: "A sketch draft is currently being edited in the panel." });
    return;
  }
  const merged = mergePushSnapshot(state, job);
  if (!merged.ok) {
    if (merged.reason === "pending-comments") {
      conflictMessage = merged.message;
      setStatus("conflict");
    }
    await postResult({ id: job.id, ok: false, reason: merged.reason, error: merged.message });
    return;
  }
  const next = { ...merged.snapshot, rev: knownRev ?? 0, activeEntry: chooseActiveEntry(merged.snapshot) };
  const previous = state;
  const prevSeq = localEditSeq;
  const prevPersisted = persistedEditSeq;
  localEditSeq += 1;
  state = next;
  const opened = await openSnapshot(next);
  if (!opened) {
    state = previous;
    if (localEditSeq === prevSeq + 1 && prevSeq === prevPersisted) persistedEditSeq = localEditSeq;
    if (previous) await openSnapshot(previous);
    else {
      workspaceFiles = new Map();
      await syncWorkspacePool(true);
    }
    await postResult({ id: job.id, ok: false, reason: "failed", error: `Could not open ${next.entry}.` });
    return;
  }
  let levelError = null;
  if (next.level) {
    const jumped = await goLevelIfNeeded(next.level);
    if (!jumped?.ok) levelError = jumped;
  }
  next.level = currentLevelTitle();
  conflictMessage = "";
  syncBeforeUnload();
  const saved = await persistSnapshot({ filesChanged: true });
  await applyPushLanguage(job);
  const needsWarm = !hasPushed || document.body.dataset.panelCache !== "ready" || warmedLocale !== locale();
  hasPushed = true;
  // Wait for Service Worker activation + cache warming within one unified 4s budget before
  // posting `ok: true`, because the short-lived `--panel-push` process exits immediately after.
  if (needsWarm) await warmCache(4000);
  if (!saved.ok && saved.reason === "stale") {
    await postResult({ id: job.id, ok: false, reason: "stale", error: "Another tab updated this panel session." });
    return;
  }
  if (levelError) {
    await postResult({
      id: job.id,
      ok: false,
      reason: levelError.reason || "not-found",
      error: levelError.message || `No circuit is named ${job.level}.`,
    });
    return;
  }
  await postResult({ id: job.id, ok: true, result: { entry: next.entry, level: next.level } });
}

async function handlePull(job) {
  const sentFiles = state ? buildPullFiles(state.files) : [];
  let summary = null;
  if (doc) {
    const listed = await runViewerCommand("list-comments", {});
    if (listed?.ok) summary = listed.result;
  }
  const payload = {
    id: job.id,
    ok: true,
    result: {
      entry: state?.entry ?? null,
      pendingCount: state?.pendingCount ?? 0,
      files: sentFiles,
      summary,
    },
  };
  const { response, verified, body } = await postResult(payload, { allowStatus: [200, 409] });
  if (!response || !verified) {
    setStatus(state && state.pendingCount > 0 ? "pending" : "offline");
    return;
  }
  const isKeep = job.keep === true;
  if (response.status === 200 && body?.ok === true) {
    const isAck = body.ack === true;
    if (state) {
      const outcome = applyPullAck(state.files, sentFiles, {
        keep: isKeep,
        ack: isAck,
        baseHashes: body.baseHashes ?? null,
      });
      if (outcome.clearedAny) {
        const remaining = [...state.files.values()].filter((f) => f.pending).length;
        state.pendingCount = remaining === 0 ? 0 : Math.max(remaining, state.pendingCount);
      }
      syncBeforeUnload();
      if (outcome.changed) {
        localEditSeq += 1;
        await persistSnapshot({ filesChanged: false });
      }
    }
    if (isAck || isKeep) {
      conflictMessage = "";
      setStatus(state && state.pendingCount > 0 ? "pending" : "connected");
      return;
    }
  }
  if (response.status === 409 || (response.status === 200 && body?.ack === false && !isKeep)) {
    conflictMessage = typeof body?.error === "string" && body.error
      ? body.error
      : m("Could not sync comments because the file changed on disk. Your comments were kept.");
    setStatus("conflict");
    return;
  }
  setStatus(state && state.pendingCount > 0 ? "pending" : "offline");
}

async function handleExec(job) {
  const command = job?.command;
  if (typeof command !== "string" || !command) {
    await postResult({ id: job.id, ok: false, reason: "invalid-args", error: "Exec requires a command name." });
    return;
  }
  const wantsFile = job.wantsFile === true;
  const rawArgs = job.args && typeof job.args === "object" && !Array.isArray(job.args) ? { ...job.args } : {};
  if (wantsFile) {
    if (!EXPORT_COMMANDS.has(command)) {
      await postResult({ id: job.id, ok: false, reason: "refused", error: `${command} does not return an exported file in the panel viewer.` });
      return;
    }
    if (!doc) {
      await postResult({ id: job.id, ok: false, reason: "not-found", error: "Open a netlist first." });
      return;
    }
    const ext = command === "export-png" ? "png" : "svg";
    rawArgs.path = `/panel-export.${ext}`;
    rawArgs.overwrite = true;
    activeCapture = { used: false, file: null, error: null };
  }
  const isWorkspaceSetting = command === "set-setting"
    && (rawArgs.key === "auto-include" || rawArgs.key === "include-std")
    && typeof rawArgs.value === "boolean";
  if (isWorkspaceSetting && state) applyWorkspaceSettings(state);
  if (isWorkspaceSetting) {
    applyingSettingCommand = true;
    if (rawArgs.key === "auto-include") pendingAutoInclude = rawArgs.value;
  }
  const capture = activeCapture;
  let answer;
  try {
    answer = await runViewerCommand(command, rawArgs);
  } finally {
    activeCapture = null;
    applyingSettingCommand = false;
    pendingAutoInclude = null;
  }
  if (wantsFile) {
    if (capture?.error) {
      await postResult({ id: job.id, ok: false, reason: "too-large", error: capture.error.message });
      return;
    }
    if (answer && !answer.ok) {
      await postResult({ id: job.id, ok: false, reason: answer.reason || "failed", error: answer.message || "Command failed." });
      return;
    }
    if (!capture?.file) {
      await postResult({ id: job.id, ok: false, reason: "failed", error: "The command did not produce an exported file." });
      return;
    }
    await postResult({ id: job.id, ok: true, result: capture.file });
    return;
  }
  if (!answer?.ok) {
    if (isWorkspaceSetting && state) {
      applyWorkspaceSettings(state);
      await syncWorkspacePool(true);
    }
    await postResult({ id: job.id, ok: false, reason: answer?.reason || "failed", error: answer?.message || "Command failed." });
    return;
  }
  if (isWorkspaceSetting && state) {
    const field = rawArgs.key === "auto-include" ? "autoInclude" : "includeStd";
    const actual = typeof answer.result?.[rawArgs.key] === "boolean" ? answer.result[rawArgs.key] : state[field];
    const changed = applyPanelSetting(state, rawArgs.key, actual);
    applyWorkspaceSettings(state);
    await syncWorkspacePool(true);
    if (changed) {
      localEditSeq += 1;
      const saved = await persistSnapshot({ filesChanged: true });
      if (saved && !saved.ok && saved.reason === "stale") {
        await postResult({ id: job.id, ok: false, reason: "stale", error: saved.error || "Another tab updated this panel session." });
        return;
      }
    }
  }
  await postResult({ id: job.id, ok: true, result: answer.result ?? null });
}

async function runJob(job) {
  if (!job || typeof job !== "object" || (typeof job.id !== "string" && typeof job.id !== "number")) return;
  try {
    if (job.op === "push") await handlePush(job);
    else if (job.op === "pull") await handlePull(job);
    else if (job.op === "exec") await handleExec(job);
    else await postResult({ id: job.id, ok: false, reason: "invalid-args", error: `Unknown panel job op ${String(job.op)}.` });
  } catch (error) {
    await postResult({ id: job.id, ok: false, reason: "failed", error: error instanceof Error ? error.message : String(error) });
  }
}

function schedulePoll(delay) {
  clearTimeout(pollTimer);
  if (!started || !cryptoKey || storageError?.reason === "stale" || remoteSyncNeeded || remoteSyncRunning) return;
  const wait = typeof delay === "number" ? delay : (document.visibilityState === "visible" ? POLL_VISIBLE_MS : POLL_HIDDEN_MS);
  pollTimer = setTimeout(() => { void pollOnce(); }, wait);
}

async function pollOnce() {
  if (!started || !cryptoKey) return;
  if (polling || pollWaitingSync) {
    reprobeWanted = true;
    return;
  }
  if ((remoteSyncRunning && remoteSyncPromise) || (remoteSyncNeeded && !isBusyForRemoteSync())) {
    pollWaitingSync = true;
    try {
      while ((remoteSyncRunning && remoteSyncPromise) || (remoteSyncNeeded && !isBusyForRemoteSync())) {
        if (remoteSyncRunning && remoteSyncPromise) {
          await remoteSyncPromise;
        } else if (remoteSyncNeeded && !isBusyForRemoteSync()) {
          await flushRemoteSync();
        }
      }
    } finally {
      pollWaitingSync = false;
    }
    if (!started || !cryptoKey || polling || storageError?.reason === "stale") {
      if (storageError?.reason === "stale") {
        clearTimeout(pollTimer);
        setStatus("conflict");
      }
      return;
    }
  }
  // Pause claiming jobs while this tab has an unresolved multi-tab divergence conflict or a
  // deferred/running remote sync so it cannot steal the single queued job with stale state.
  if (storageError?.reason === "stale") {
    clearTimeout(pollTimer);
    setStatus("conflict");
    return;
  }
  if (remoteSyncNeeded || remoteSyncRunning) {
    clearTimeout(pollTimer);
    reprobeWanted = false;
    return;
  }
  polling = true;
  reprobeWanted = false;
  clearTimeout(pollTimer);
  let ranJob = false;
  try {
    const { nonce, headers } = await makePanelHeaders(cryptoKey);
    if (!started || !cryptoKey || remoteSyncNeeded || remoteSyncRunning || storageError?.reason === "stale") return;
    const response = await fetch(jobUrl(), { method: "GET", headers, cache: "no-store" });
    // Verify HMAC-SHA256(KEY, nonce) before reading the body, running any job, or posting results.
    const verified = await verifyPanelResponse(response, cryptoKey, nonce, { allowStatus: [200, 204] });
    if (!verified) {
      setStatus("offline");
      return;
    }
    setStatus("connected");
    if (response.status === 200) {
      let job = null;
      try { job = await response.json(); } catch { job = null; }
      if (job) {
        ranJob = true;
        await runJob(job);
      }
    }
  } catch {
    // Connection refused / offline is the normal idle state; never surface error popups or banners.
    setStatus("offline");
  } finally {
    polling = false;
    const wantReprobe = reprobeWanted;
    reprobeWanted = false;
    const afterSync = () => {
      if (storageError?.reason === "stale") return;
      schedulePoll(wantReprobe ? 0 : (ranJob ? POLL_CHAIN_MS : undefined));
    };
    if ((remoteSyncNeeded || remoteSyncRunning) && !isBusyForRemoteSync()) {
      void flushRemoteSync().finally(afterSync);
    } else {
      afterSync();
    }
  }
}

function probeNow() {
  if (!started || !cryptoKey) return Promise.resolve();
  return pollOnce();
}

function isBusyForRemoteSync() {
  return !started || polling || openingPush || hasSketchDrafts() || modal();
}

function flushRemoteSync() {
  if (remoteSyncRunning) return remoteSyncPromise ?? Promise.resolve();
  if (!storageKey) return Promise.resolve();
  remoteSyncRunning = true;
  remoteSyncPromise = (async () => {
  try {
    while (remoteSyncNeeded && !isBusyForRemoteSync()) {
      remoteSyncNeeded = false;
      const filesChanged = remoteSyncFilesChanged;
      remoteSyncFilesChanged = false;
      const seq = localEditSeq;
      const loaded = await snapshotStore.load();
      if (!loaded.ok || !loaded.snapshot) break;
      // If a local edit occurred while awaiting IndexedDB, do not overwrite it with older text.
      if (localEditSeq !== seq) continue;
      if (isBusyForRemoteSync()) {
        remoteSyncNeeded = true;
        remoteSyncFilesChanged ||= filesChanged;
        break;
      }
      const latest = loaded.snapshot;
      latest.activeEntry = chooseActiveEntry(latest, latest.activeEntry);
      if (knownRev !== null && latest.rev <= knownRev) continue;

      const decision = reconcileRemoteSnapshot(state, latest, { filesChanged, hasLocalDivergence: hasLocalDivergence() });
      if (decision.action === "merge-metadata") {
        // Update metadata in place and keep the existing `workspaceFiles` Map reference intact.
        applyRemoteMetadata(state, latest);
        state.rev = latest.rev;
        knownRev = latest.rev;
        const wasStale = storageError?.reason === "stale";
        if (wasStale) storageError = null;
        conflictMessage = "";
        syncBeforeUnload();
        renderSyncUi();
        if (wasStale) schedulePoll(0);
        continue;
      }
      if (decision.action === "stale") {
        const sameEntry = Boolean(state && latest.entryVpath === state.entryVpath && latest.activeEntry === state.activeEntry);
        if (sameEntry && !filesChanged) applyRemoteMetadata(state, latest);
        storageError = { reason: "stale", error: "Another tab updated this panel session." };
        clearTimeout(pollTimer);
        syncBeforeUnload();
        renderSyncUi();
        break;
      }
      if (decision.action === "replace") {
        const prevState = state;
        const prevFiles = workspaceFiles;
        const prevRev = knownRev;
        const nextState = { ...latest, activeEntry: chooseActiveEntry(latest, latest.activeEntry) };
        state = nextState;
        let reopened = true;
        if (started && openHandler) reopened = await openSnapshot(nextState);
        else rebuildWorkspaceFiles(nextState.files);
        if (!reopened) {
          state = prevState;
          workspaceFiles = prevFiles;
          knownRev = prevRev;
          if (prevState) applyWorkspaceSettings(prevState);
          if (prevState && !doc && openHandler) await openSnapshot(prevState);
          else await syncWorkspacePool(true);
          storageError = { reason: "stale", error: "Could not load the updated snapshot from another tab." };
          clearTimeout(pollTimer);
          syncBeforeUnload();
          renderSyncUi();
          break;
        }
        if (started && nextState.level && doc) await goLevelIfNeeded(nextState.level);
        knownRev = nextState.rev;
        const wasStale = storageError?.reason === "stale";
        if (wasStale) storageError = null;
        conflictMessage = "";
        syncBeforeUnload();
        renderSyncUi();
        if (wasStale) schedulePoll(0);
      }
    }
  } finally {
    remoteSyncRunning = false;
    remoteSyncPromise = null;
  }
  if (!remoteSyncNeeded && storageError?.reason !== "stale" && !polling && !pollWaitingSync) {
    schedulePoll(0);
  }
  })();
  return remoteSyncPromise;
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void probeNow();
  else schedulePoll();
});
window.addEventListener("focus", () => { void probeNow(); });
window.addEventListener("sketch-changed", () => {
  if (remoteSyncNeeded && !remoteSyncRunning && !isBusyForRemoteSync()) void flushRemoteSync();
});
window.addEventListener("dialog-shown", () => {
  const openDialog = [...document.querySelectorAll("dialog.dialog[open]")].at(-1);
  openDialog?.addEventListener("close", () => {
    setTimeout(() => {
      if (remoteSyncNeeded && !remoteSyncRunning && !isBusyForRemoteSync()) void flushRemoteSync();
    }, 0);
  }, { once: true });
});

function handleRemoteUpdate(data) {
  if (!data || data.type !== "updated" || data.sender === tabId) return;
  if (data.levelOnly) {
    if (!openingPush && state && data.entryVpath === state.entryVpath && data.prevRev === knownRev) {
      knownRev = data.rev;
      state.rev = data.rev;
    }
    return;
  }
  remoteSyncNeeded = true;
  remoteSyncFilesChanged ||= Boolean(data.filesChanged);
  if (!remoteSyncRunning && !isBusyForRemoteSync()) {
    void flushRemoteSync();
  }
}
if (syncChannel) {
  syncChannel.onmessage = (event) => { handleRemoteUpdate(event.data); };
}

window.addEventListener("viewer-level", () => {
  if (!state || !started || openingPush || !doc) return;
  const title = currentLevelTitle();
  if (title && title !== state.level) {
    state.level = title;
    void persistLevel(state.entryVpath, title);
  }
});
window.addEventListener("language-changed", () => {
  const first = !i18nReadyDone;
  resolveI18nReady?.();
  if (first) return;
  if (locale() !== warmedLocale && document.body.dataset.panelCache === "ready") {
    document.body.dataset.panelCache = "pending";
  }
});

const {
  pick: _pick,
  include: _include,
  includeLibrary: _includeLibrary,
  publicPackages: _publicPackages,
  includePackage: _includePackage,
  save: _save,
  saveAs: _saveAs,
  saveProject: _saveProject,
  pickProject: _pickProject,
  pickLibrary: _pickLibrary,
  pickManifest: _pickManifest,
  saveManifest: _saveManifest,
  newWindow: _newWindow,
  solve: _solve,
  solverTable: _solverTable,
  checkSettings: _checkSettings,
  cancelSolve: _cancelSolve,
  saveSolved: _saveSolved,
  onSolveProgress: _onSolveProgress,
  browse: _browse,
  controlNext: _controlNext,
  controlDone: _controlDone,
  onAgentControl: _onAgentControl,
  version: _version,
  ...baseWeb
} = web;

swReadyPromise = registerServiceWorker();

export default {
  ...baseWeb,
  platform: "web",
  panel: true,
  nativeMenu: true,
  autoCommentTarget: true,
  startMinimal: () => true,
  emptyMessage: () => (rawKey ? m("Waiting for circuit…") : m("Missing panel session key.")),
  mountPanelControls,
  initialSession: async () => null,
  async bundledFiles() {
    try {
      return await web.bundledFiles();
    } catch {
      return { files: {}, dirs: [] };
    }
  },
  async buildInfo() {
    try {
      return await web.buildInfo();
    } catch {
      return { viewer: null, core: null, commit: null, corePage: true };
    }
  },
  reader(source, edits, options) {
    if (state && !applyingSettingCommand) applyWorkspaceSettings(state);
    return web.reader(source, edits, options);
  },
  setPool(items, reload = false, refresh = []) {
    if (state && !applyingSettingCommand) applyWorkspaceSettings(state);
    const planned = buildPoolPayload(items);
    return web.setPool(planned.items, reload, refresh, planned.searched);
  },
  async initial() {
    await keyReady;
    const loaded = await snapshotStore.load();
    if (!loaded.ok) {
      storageError = { reason: loaded.reason, error: loaded.error || "" };
      renderSyncUi();
      return null;
    }
    const saved = loaded.snapshot;
    if (!saved) {
      knownRev = null;
      renderSyncUi();
      return null;
    }
    saved.activeEntry = chooseActiveEntry(saved, saved.activeEntry);
    state = saved;
    knownRev = saved.rev;
    rebuildWorkspaceFiles(saved.files);
    applyWorkspaceSettings(saved);
    await syncWorkspacePool(true);
    syncBeforeUnload();
    renderSyncUi();
    return makeSource(workspaceFiles, saved.activeEntry);
  },
  onOpen(handler) {
    openHandler = handler;
  },
  defaultCommentFile(netlistPath) {
    if (!state?.commentVpath) return null;
    return toVirtualPath(netlistPath) === state.entryVpath ? state.commentVpath : null;
  },
  async createFile(source, path, text) {
    if (state && !applyingSettingCommand) applyWorkspaceSettings(state);
    await web.createFile(source, path, text);
    if (!state) return;
    const vpath = toVirtualPath(path);
    if (!state.files.has(vpath)) {
      localEditSeq += 1;
      state.files.set(vpath, {
        wirePath: toWirePath(vpath, state.entry, state.commentFile),
        vpath,
        text,
        encoding: "utf-8",
        baseHash: null,
        created: true,
        pending: false,
      });
    }
  },
  async commentCommitted({ path, fullPath, text }) {
    if (!state) return;
    const vpath = toVirtualPath(fullPath || path);
    if (!vpath || vpath.startsWith("/<")) return;
    localEditSeq += 1;
    workspaceFiles.set(vpath, fileGetter(vpath, text));
    const existing = state.files.get(vpath);
    const record = existing
      ? { ...existing, text, pending: true }
      : {
          wirePath: toWirePath(vpath, state.entry, state.commentFile),
          vpath,
          text,
          encoding: "utf-8",
          baseHash: null,
          created: true,
          pending: true,
        };
    state.files.set(vpath, record);
    state.pendingCount += 1;
    const active = entrySource(currentSource())?.path;
    if (active && state.files.has(active)) state.activeEntry = active;
    else if (isCommentFile(vpath)) state.activeEntry = vpath;
    if (!state.commentVpath && isCommentFile(vpath)) {
      state.commentVpath = vpath;
      state.commentFile = record.wirePath;
    }
    const level = currentLevelTitle();
    if (level) state.level = level;
    if (!applyingSettingCommand) applyWorkspaceSettings(state);
    // Clear edits.js dirty flag against the updated in-memory workspace File while keeping
    // our own `pendingCount` and `beforeunload` warning active until `pull` is acknowledged.
    markSaved([{ path, text }], true);
    refreshEditing();
    syncBeforeUnload();
    renderSyncUi();
    await persistSnapshot({ filesChanged: true });
  },
  async agentPath(given, kind) {
    if (!activeCapture || kind !== "write") {
      throw new Error("File paths are not allowed in the panel viewer.");
    }
    return given;
  },
  agentChoose() {
    if (activeCapture) activeCapture.used = true;
  },
  agentChosen() {
    return { used: Boolean(activeCapture?.used), exists: null };
  },
  async saveImage(name, blob, kind) {
    if (!activeCapture) {
      throw new Error("Direct file export is disabled in the panel viewer.");
    }
    if (blob.size > MAX_PANEL_EXPORT_BYTES) {
      activeCapture.error = new Error(`Exported image is too large (${blob.size} bytes; limit ${MAX_PANEL_EXPORT_BYTES} bytes).`);
      return null;
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    activeCapture.used = true;
    activeCapture.file = {
      name,
      mime: blob.type || (kind === "png" ? "image/png" : "image/svg+xml"),
      base64: bytesToBase64(bytes),
    };
    return name;
  },
  setDirty() {
    syncBeforeUnload();
  },
  setCheck(id, checked) {
    window.dispatchEvent(new CustomEvent("command-check", { detail: { id, checked } }));
  },
  onCommand() {},
  onAgentControl(handler) {
    controlHandler = handler;
    resolveI18nReady?.();
    void (async () => {
      await keyReady;
      if (state?.level && doc) await goLevelIfNeeded(state.level);
      started = true;
      if (cryptoKey) void pollOnce();
      else renderSyncUi();
    })();
  },
};
