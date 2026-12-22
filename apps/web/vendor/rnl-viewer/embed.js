// Canvas-only web viewer. The desktop and the normal web page never start this controller.
import { setBackground } from "./background.js";
import { canvasPath, canvasToolbar, paintCanvasPath, stopCanvasGestures } from "./canvas-tools.js";
import { startCommands } from "./commands.js";
import { clearDrawing, fit } from "./drawing.js";
import { resetBuffers } from "./edits.js";
import { setFlylines } from "./flylines.js";
import { setGrid } from "./grid.js";
import { setHoverNames, setHoverRoles } from "./hover.js";
import { toggleLayout } from "./layout-frame.js";
import { setNetLabels } from "./net-labels.js";
import { adoptSource, beginOpenOperation, showBuilt } from "./open.js";
import { oldDocument, showOldVersion } from "./old-version.js";
import { setOrigins } from "./origins.js";
import { shell } from "./shell.js";
import { prepareViewer } from "./shells/web.js";
import { toggleSkeletonSymbols, toggleSkeletonWires } from "./skeleton-lines.js";
import { startViewerApi } from "./viewer-api.js";
import { EMBED_DISPLAY_FEATURES } from "./viewer-api-contract.js";
import { viewerChannel } from "./window-session.js";
import { current, doc, setDoc } from "./state.js";
import { enterRow, enterRoot } from "./subcircuits.js";
import { showOverlays } from "./usages.js";
import { $ } from "./util.js";
import { startLoading, nextPaint } from "./loading.js";
import { m, setText } from "./i18n.js";

const params = new URLSearchParams(location.search);
let api;
let opening = false;
let reportedLevel = null;
let link;
let crumbs;
// the notice of the netlist the open refuses, when it is refused only for being of an earlier version (old-version.js)
let refusedOld = null;

function send(type, fields = {}) {
  api?.send(type, fields);
}

function error(reason) {
  const message = `Could not open the netlist: ${reason instanceof Error ? reason.message : String(reason)}`;
  setDoc(null);
  resetBuffers(null);
  clearDrawing(message);
  // a file of an earlier version: which viewer reads it, in place of the core's error
  if (refusedOld) showOldVersion($("empty"), refusedOld);
  refusedOld = null;
  crumbs.hidden = true;
  link.hidden = true;
  reportedLevel = null;
}

/** A level named by the API; preserve a real hierarchy path when it is reachable from the top. */
function level(name, signal) {
  if (name === "(top)") return doc?.levels.length ? enterRoot(0, { newWindow: false, signal, here: true, standalone: true }) : undefined;
  const wanted = doc?.levels.findIndex((item) => item.title === name) ?? -1;
  if (wanted < 0) throw new Error(`Unknown level: ${name}`);
  function find(at, row, visited) {
    if (at === wanted) return row;
    if (visited.has(at)) return null;
    const next = new Set([...visited, at]);
    for (const [index, child] of doc.levels[at].children.entries()) {
      if (child.level === null) continue;
      const found = find(child.level, `${row}/${index}`, next);
      if (found) return found;
    }
    return null;
  }
  const row = find(0, "0", new Set());
  if (row) return enterRow(row, { newWindow: false, signal, here: true, standalone: true });
  return enterRoot(wanted, { newWindow: false, signal, here: true, standalone: true });
}

function updateLevel() {
  paintCanvasPath(crumbs);
  if (!doc) return;
  const name = doc.levels[current]?.title;
  if ((!opening || opening.aborted) && name !== undefined && name !== reportedLevel) {
    reportedLevel = name;
    send("level", { name });
  }
}

/** Each open has an identity. Late reads, builds and errors never replace a newer request. */
async function open(source, packages, isCurrent, initial, message, signal) {
  opening = signal;
  refusedOld = null;
  document.body.classList.add("busy");
  const progress = startLoading();
  link.hidden = true;
  let built;
  try {
    const url = message.url ?? null, manifest = message.manifest ?? null;
    await progress.stage("reading");
    built = await shell.build(source, undefined, progress.setStage, packages, signal);
    if (!isCurrent()) return;
    await progress.stage("displaying");
    if (!isCurrent()) return;
    const errors = built.diagnostics.filter((item) => item.severity === "error");
    if (built.failed || errors.length) {
      // the reply to the host stays the error; the canvas says which viewer reads such a file
      if (!built.failed) refusedOld = oldDocument(built, source);
      throw new Error(built.failed || errors[0].message);
    }
    resetBuffers(built);
    adoptSource(source);
    showBuilt(built, false);
    // the address's level first; else the manifest's; "(top)" keeps the entry's top level even when empty
    const wanted = (initial && params.get("level")) || source.external?.level;
    if (wanted) await level(wanted, signal);
    if (!isCurrent()) return;
    // A short embed fits visible ink, so its first view needs the drawing's actual font metrics.
    if (getComputedStyle($("canvas")).getPropertyValue("--fit-content").trim() === "1") {
      $("canvas").getBoundingClientRect();
      await document.fonts.ready;
      if (!isCurrent()) return;
    }
    fit();
    await nextPaint();
    if (!isCurrent()) return;
    if (url !== null || manifest !== null) {
      const full = new URL(location.href);
      full.searchParams.delete("embed");
      full.searchParams.delete("minimal");
      full.searchParams.delete(url !== null ? "manifest" : "url");
      full.searchParams.set(url !== null ? "url" : "manifest", url ?? manifest);
      link.href = full.href;
      link.hidden = false;
    }
    opening = false;
    reportedLevel = null;
    const result = {
      name: built.name,
      levels: doc.levels.map((item) => item.title),
      level: doc.levels[current]?.title ?? "",
      errors: errors.length,
      warnings: built.diagnostics.filter((item) => item.severity === "warning").length,
      violations: built.diagnostics.filter((item) => item.severity === "violation").length,
    };
    updateLevel();
    return result;
  } finally {
    if (built) shell.discardBuild?.(built);
    progress.finish();
    if (isCurrent()) {
      opening = false;
      document.body.classList.remove("busy");
    }
  }
}

function controls() {
  const toolbar = canvasToolbar("embed", { persistBackground: false });
  crumbs = canvasPath("embed");
  link = document.createElement("a");
  link.id = "embed-open";
  setText(link, m("Open in RNL Viewer ↗"));
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.hidden = true;
  stopCanvasGestures(link);
  $("canvas").append(toolbar, crumbs, link);
}

const DISPLAY_SET = new Set(EMBED_DISPLAY_FEATURES);

function applyDisplay(values) {
  if (!values || typeof values !== "object" || Array.isArray(values)) return;
  if (values.background === "light" || values.background === "dark") {
    setBackground(values.background, { persist: false });
  }
  if (values.grid === "dots" || values.grid === "lines") {
    setGrid({ shown: true, style: values.grid }, { persist: false });
  } else if (values.grid === "off" || values.grid === "none" || values.grid === false) {
    setGrid({ shown: false }, { persist: false });
  }
  if (typeof values.names === "boolean") setHoverNames(values.names, { persist: false });
  if (typeof values.roles === "boolean") setHoverRoles(values.roles, { persist: false });
  const overlays = {};
  if (typeof values.usages === "boolean") overlays.usages = values.usages;
  if (typeof values.currents === "boolean") overlays.currents = values.currents;
  if (Object.keys(overlays).length) showOverlays(overlays);
  if (typeof values.origins === "boolean") setOrigins(values.origins, { persist: false });
  if (typeof values.flylines === "boolean") setFlylines(values.flylines, { persist: false });
  if (typeof values["net-labels"] === "boolean") setNetLabels(values["net-labels"], { persist: false });
  if (typeof values.layout === "boolean") toggleLayout(values.layout, { persist: false });
  if (typeof values["skeleton-parts"] === "boolean") toggleSkeletonSymbols(values["skeleton-parts"], { persist: false });
  if (typeof values["skeleton-wires"] === "boolean") toggleSkeletonWires(values["skeleton-wires"], { persist: false });
}

export async function startEmbed() {
  controls();
  clearDrawing(m("Waiting for a netlist."));
  $("canvas").tabIndex = 0;
  try {
    const [version] = await Promise.all([prepareViewer(), startCommands()]);
    const grid = params.get("grid");
    // Every display aid except Show Names on Hover starts off in an embedded drawing,
    // unless the address turns it on explicitly.
    applyDisplay({
      background: params.get("background") === "dark" ? "dark" : "light",
      grid: grid === "dots" || grid === "lines" ? grid : "off",
      names: params.get("names") !== "0",
      roles: params.get("roles") === "1",
      usages: params.get("usages") === "1",
      currents: params.get("currents") === "1",
      origins: params.get("origins") === "1",
      flylines: params.get("flylines") === "1",
      "net-labels": params.get("net-labels") === "1",
      layout: params.get("layout") === "1",
      "skeleton-parts": params.get("skeleton-parts") === "1",
      "skeleton-wires": params.get("skeleton-wires") === "1",
    });
    window.addEventListener("viewer-level", updateLevel);
    api = startViewerApi({ version, open, onError: message => error(message.replace(/^Could not open the netlist: /, "")), begin(signal) {
      const operation = beginOpenOperation();
      signal.addEventListener("abort", () => operation.abort(), { once: true });
      return operation.signal;
    }, async command(message) {
        switch (message.type) {
          case "level":
            if (typeof message.name === "string") await level(message.name);
            break;
          case "fit": fit(); break;
          case "display":
            applyDisplay(message.values);
            break;
          default:
            if (DISPLAY_SET.has(message.type)) applyDisplay({ [message.type]: message.value });
            break;
        }
    } });
    if (params.has("url")) void api.open({ url: params.get("url") }, true);
    else if (params.has("manifest")) void api.open({ manifest: params.get("manifest") }, true);
  } catch (reason) {
    error(reason);
    // Initialization can fail before the shared API has announced readiness.
    viewerChannel().send("error", { message: `Could not open the netlist: ${reason instanceof Error ? reason.message : String(reason)}` });
  }
}
