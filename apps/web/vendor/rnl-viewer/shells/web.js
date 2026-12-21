import "./local-key.js"; // (first: on the local program's page, the key goes with every request below; elsewhere it does nothing)
import { append, m, setAttr } from "../i18n.js";
// The web shell: the page in a browser, served with the core next to it as core/ (apps/web). It opens
// files the user chooses or drops, a folder, or a URL; reads only the files a document needs, as
// collect in the core's client asks for them; and builds the Document with the core as WebAssembly in
// module Workers. Each candidate keeps its own lazy drawings until the page accepts it. The page's own
// opens read the file shown alone, in the context of its entry (`reader`, which file-reading.js reads with):
// the outline of the whole document, then the reading of that one file (collectOutline, collectFile). What is
// kept of them, and when, is the page's (file-reading.js); nothing of it is in the browser's storage. Those
// requests go through the reading cache of the Worker's core, which keeps in memory the host document read last,
// so that the reading of the file does not read again what the outline read (`cache`). The first answer of the file
// to show is the smaller one: without the texts, which the page has, the spans and the geometry hints, which the
// Worker gives from what it kept of that reading right after (`restOf`); the page draws before they come. An
// embedded viewer, and the viewer API, read the whole document (`build`).

import { collect, collectFile, collectOutline, coreVersion, decodeText, fileResultFormat, startCore } from "../core/client.js";
import { coreOptions, pageFile, solverSource } from "./worker-sources.js";
import { removeOldStore } from "../result-cache.js";
import { libraryStamps, outlinePaths, requestPath, textHash } from "../file-results.js";
import { loadManifest, readManifest } from "../manifest.js";
import { ask, choose, inform, modal } from "../dialog.js";
import { libraryZip } from "../zip.js";
import { chooseEntry, sayListedInPart } from "../incoming.js";
import { openWebWindow, receiveWebSession } from "../window-session.js";
import { includeStd } from "../standard-package.js";
import { load } from "../util.js";
import { restorePreviewTexts, sourcePath } from "../source-path.js";
import { entrySource, workspaceId } from "../visit-source.js";
import { unitOf, withUnit } from "../units.js";
import { outdatedLayouts } from "../state.js";
import { chooseFormat, chosenFormat, fileFormats, borrowedFormat, restoreFormat } from "../formats.js";
import { isCommentFile, sourcesOf } from "../comment-names.js";
import { DEFAULT_CATALOG, readCatalog, readPublicPackage, latestPackages } from "../public-packages.js";

/** How long a server may send nothing, before or during its answer, until a fetch is given up (ms). */
const STALL = 30000;
const embed = new URLSearchParams(location.search).get("embed") === "1";
let embedStyle = Promise.resolve();

if (embed) {
  document.body.classList.add("embed");
  const style = document.createElement("link");
  style.rel = "stylesheet";
  style.href = "embed.css";
  embedStyle = new Promise((resolve, reject) => {
    style.onload = resolve;
    style.onerror = () => reject(new Error("The embed stylesheet could not be loaded."));
  });
  embedStyle.catch(() => {});
  append(document.head, style);
}

/**
 * The solver a development server runs for the page (apps/web/solver-service.mjs, `serve.mjs --rnl PATH`): what it
 * says of itself, or null. Asked only on this computer's own address, and only of the server that served the page,
 * so that the published site, which has none, asks nothing; an address in the page's query is never taken.
 */
async function localSolver() {
  if (embed || !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)) return null;
  try {
    const response = await fetch(new URL("rnl-solver", location.href), { cache: "no-store" });
    const info = response.ok ? await response.json() : null;
    return info && info.service === "rnl-solver" && info.version ? info : null;
  } catch {
    return null;
  }
}
const solver = await localSolver();

/**
 * The solver of the page's own, when this build has it (apps/web/solver-worker.js, bindings/solver-wasm): what
 * `solver.json` says of it, or null. A page that is not served by a development server solves in the browser, in a
 * Worker started by the first solve; an embed does not solve.
 */
async function browserSolver() {
  if (embed || solver) return null;
  try {
    const response = await fetch(pageFile("solver.json"));
    const info = response.ok ? await response.json() : null;
    return info && typeof info.worker === "string" ? info : null;
  } catch {
    return null;
  }
}
const inBrowser = await browserSolver();
let lastBuilt = null; // the Document of a build the page accepted last: what a solve is of, not a preview of one
// the last solve, in the browser or by a solver service: the request of the build it solved, with the texts applied over
// its files, and the texts the solve wrote, by the paths of the request (Save Solved Copy in the browser, and Export
// Image of the preview)
let lastSolved = null;
/**
 * A solve's answer, kept as the last solve: the request of the build it solved, with the files it read (`read`, the texts
 * applied over them), and the texts it wrote, by the paths of the request (`answer.files`), which the solver in the browser,
 * the local program's service and the development server's (`rnl preview --request`) give alike.
 */
function solvedBy(request, read, answer) {
  restorePreviewTexts(answer.document, null, answer.files, read.files);
  lastSolved = { request: { ...request, files: read.files }, written: answer.files ?? {}, copy: answer.copy };
  return answer;
}

/** The preview's written texts and the actual inputs the solver read from the workspace. */
export function solvedCopySnapshot() {
  if (!lastSolved?.copy) return null;
  const { copy, written, request } = lastSolved;
  const files = [...new Set([...Object.keys(written), ...copy.read])].map((path) => ({
    path, written: Object.hasOwn(written, path), text: written[path] ?? request.files[path] ?? null,
  }));
  async function prepare() {
    const output = await preparedCopy(request, written, files.some(f => f.path === request.entry));
    return { entry: copy.entry, files: files.map(f => Object.hasOwn(output, f.path)
      ? { ...f, written: true, text: output[f.path] } : f) };
  }
  return { entry: copy.entry, files, prepare };
}

// Solving only an included level may leave the entry untouched. Pin its dependency
// only when saving a copy, without extending the set of edits Apply accepts.
async function preparedCopy(request, written, includesEntry) {
  if (!request.include_std || !includesEntry) return written;
  const files = { ...request.files, ...written };
  const entry = await (await someCore()).prepareSave({ ...request, files });
  return entry === files[request.entry] ? written : { ...written, [request.entry]: entry };
}
let solving = null; // the AbortController of the solve under way
let solverWorker = null; // the Worker of the solver in the browser, once a call has started it
const solverCalls = new Map(); // pending calls, including those waiting for the Worker, by id: { resolve, reject, onEvent }
let solverCallId = 0;
// how the Worker's first load of the solver goes, while it goes (its last event `load`): a solve that joins a load that
// another call began, such as Solve › Settings reading the table, is told it first; null when nothing loads
let solverLoad = null;
let solverStops = 0; // how many times the solver was stopped: a start under way then is given up
let stoppedWhy = ""; // why it was stopped last
/** Stop the solver's Worker, and with it the calls under way; the next call starts another. */
function stopSolver(why = "the solver was stopped") {
  solverStops += 1;
  stoppedWhy = why;
  solverWorker?.terminate();
  solverWorker = null;
  solverLoad = null;
  for (const call of solverCalls.values()) call.reject(why);
  solverCalls.clear();
}
/**
 * The solver's Worker, which the first call that needs it starts, from where the page starts it (worker-sources.js); a
 * call that waited while another started it gets that one. Rejects with why when it could not be started, or when the
 * solver was stopped meanwhile.
 */
async function startedSolver(info) {
  if (solverWorker) return solverWorker;
  const stops = solverStops;
  let worker;
  try {
    const from = await solverSource(info.worker);
    if (stops !== solverStops) throw stoppedWhy;
    if (solverWorker) return solverWorker;
    worker = new Worker(from, { type: "module" });
  } catch (e) {
    throw stops !== solverStops ? stoppedWhy : `the solver could not be started: ${e instanceof Error ? e.message : e}`;
  }
  worker.onmessage = ({ data }) => {
    if (data.load) {
      solverLoad = data.load.phase === "ready" ? null : data.load;
      return solveProgress?.({ event: "load", ...data.load });
    }
    const call = solverCalls.get(data.id);
    if (!call) return;
    if (data.event) return call.onEvent?.(data.event);
    solverCalls.delete(data.id);
    // (a load that failed is over: the next call loads again, and says so)
    if (data.error !== undefined) {
      solverLoad = null;
      call.reject(data.error);
    } else call.resolve(data.table ?? data.answer);
  };
  worker.onerror = (e) => stopSolver(`the solver could not be started${e.message ? `: ${e.message}` : ""}`);
  solverWorker = worker;
  return worker;
}
/**
 * A call to the solver's Worker, which a first call starts: `message` is `{ request }` (a solve) or `{ table: true }`;
 * the events of a solve go to `onEvent` as they happen; what it gives is the answer of a solve or the table. Each
 * message has the size of the solver's module that `solver.json` says, and how the Worker's first load of it goes is
 * told to the page's handler of the solve's events, as the event `load` (apps/web/solver-worker.js), whichever call
 * made it load: a call made while it loads is told how far it is first.
 */
function callSolver(info, message, onEvent) {
  return new Promise((resolve, reject) => {
    const id = ++solverCallId;
    solverCalls.set(id, { resolve, reject, onEvent });
    startedSolver(info).then((worker) => {
      if (!solverCalls.has(id)) return;
      worker.postMessage({ id, ...message, size: info.bytes });
      if (solverLoad) solveProgress?.({ event: "load", ...solverLoad });
    }).catch((error) => {
      if (solverCalls.delete(id)) reject(error);
    });
  });
}
let solveProgress = null; // the page's handler of the events of the solve under way

const WARMUP = { entry: "/ready.sp", files: { "/ready.sp": "* Ready\n.end\n" }, svg: false };
function warmCore() {
  const worker = startCore(coreOptions);
  const ready = worker.build(WARMUP);
  ready.catch(() => {}); // prepareViewer or the next build reports initialization failures.
  return { worker, ready };
}

let core = null; // only the displayed document's lazy drawing provider
let spare = warmCore();
const pendingCores = new Set(); // candidates building or waiting to be accepted
// the request each Document was built from, with the files collected: Export Image builds it again with overlays
const builtRequests = new WeakMap();
const candidates = new WeakMap();
function replenishCore() {
  if (!spare && pendingCores.size === 0) spare = warmCore();
}
const built = new WeakSet(); // the sources built before: building one again reads it again
let opened = null; // the page's handler for sources opened without asking, such as dropped files
let included = null;
let poolFiles = new Map();
let poolSources = new Map();
let poolTexts = new Map();
let poolReady = Promise.resolve();
let librarySnapshot = { texts: poolTexts, sources: poolSources, epoch: 0 };
// Documents and draft outlines must resolve against the same rows as their worker,
// even after another selection has replaced a Library row at the same path.
const readingSources = new WeakMap();
function recordPoolSources(doc, { request, library, source }) {
  const supplied = new Map();
  for (const file of (doc.outline ?? doc).files) {
    const full = sourcePath({ path: request.entry }, file);
    const path = full.replace(/^\/?<pool>(?=\/)/, "");
    if (full === path && (request.library_prefix || path === request.entry || source.files?.has(path)
        || Object.hasOwn(source.snapshot ?? {}, path))) continue;
    if (library.texts.has(path)) supplied.set(path, library.sources.get(path));
  }
  readingSources.set(doc, supplied);
}
function poolSourceFor(doc, path) {
  const sources = readingSources.get(doc) ?? readingSources.get(doc?.outline);
  return sources?.get(path) ?? null;
}
const indexedLibraries = new WeakMap();

// Candidate workers retain independent lazy drawings and indexes. Synchronize only changed
// library files when a worker is reused; a reload invalidates both workers on their next use.
async function indexLibrary(worker, snapshot) {
  const previous = indexedLibraries.get(worker);
  if (previous === snapshot) return [];
  const refresh = previous ? [...snapshot.texts].filter(([p, text]) =>
    previous.texts.has(p) && previous.texts.get(p) !== text).map(([p]) => p) : [];
  const errors = await worker.library({ library: { reload: previous?.epoch !== snapshot.epoch, refresh },
    pool: [...snapshot.texts.keys()], files: Object.fromEntries(snapshot.texts), formats: requestFormats(servedFiles.origin, snapshot.sources) });
  indexedLibraries.set(worker, snapshot);
  return errors;
}
// the store of results earlier versions of the page kept in the browser's storage is deleted; an embed touches none
if (!embed) removeOldStore();
// the Documents given from the readings kept (file-reading.js): the core shown holds no drawings of theirs until it
// reads them again
const kept = new WeakSet();
const primed = new WeakSet();
// the stamps of each Library snapshot (file-results.js libraryStamps), made once
const stamped = new WeakMap();
/** The options of a request that change a reading, as the key of one kept has them (file-reading.js). */
const READING_OPTIONS = ["svg", "primitives", "flylines", "hints", "lazy_unplaced", "auto_include", "include_std", "library_prefix", "formats", "dialect", "bindings", "leaves", "ignore_circuit"];
// The files the core asked for that readers of an entry found, by the entry's path. A reader reads them before its first
// request, so that a reading is not made twice: once without them, which the core answers by naming them, and once with
// them (the package files a header names by `path`, which no outline lists). Only the paths are kept: each reader reads
// the files itself, as they are now.
const askedFor = new Map();
// The reading settings of the document the reading cache of each Worker's core holds, by the Worker: the outline and
// file requests of a reader go through the cache (`"cache": true`), and the first of them on a Worker whose cache holds
// a document of another entry, or read with other settings, drops it first (`"forget": true`). The core takes what it
// holds only when the files answer as they did, and then answers as it does without; this only frees the memory early.
// A test page turns the cache off with `globalThis.rnlReadingCache = false`, to compare.
const cachedFor = new WeakMap();
const readingCache = () => globalThis.rnlReadingCache !== false;
let lastUrl = ""; // the URL opened last, which Open URL offers again
// The files of the document shown that a server served, by their workspace paths, and its origin: the
// format chosen for one of them is kept by its address, as the page can read it again; a file chosen
// from the computer is named by its name alone, so its choice lasts only while the page is open.
let servedFiles = { origin: null, paths: new Set() };

/**
 * The format choices to give a request, by workspace path: those kept by the address of a file of
 * `origin` become its path on that server, and each also goes under the name of the pool, as
 * `poolPath` gives it, since a Library file is read under either.
 */
function requestFormats(origin, sources, poolPath = (path) => path, source = null) {
  const out = {};
  for (const [key, name] of Object.entries(fileFormats(source, sources, poolPath))) {
    let path = key;
    if (/^https?:/i.test(key)) {
      const url = new URL(key);
      if (url.origin !== origin) continue;
      path = serverPath(url);
      out[poolPath(path)] = name;
    }
    out[path] = name;
  }
  return out;
}

/** The files of a Document of `source` a server served, by their workspace paths, and its origin (`servedFiles`). */
const served = (source, doc) => source.url
  ? { origin: new URL(source.url).origin, paths: new Set(doc.files.filter((f) => f.format).map((f) => sourcePath(doc, f)).filter((p) => !p.startsWith("/<"))) }
  : { origin: null, paths: new Set() };

/**
 * What a reading of `source`, the entry's source of a view, asks the core for, and how the files it asks for are read:
 * the request, with the Library's files under their names in it, a manifest's, `edits` over the texts and the API
 * packages; `read(path)`, which reads a file the core asks for; the Library snapshot the request has. A file at an
 * address is asked for before the Library is ready, which takes longer than it does on a slow network.
 */
async function prepare(source, edits, suppliedPackages, progress, { bind, constraints, project } = {}) {
  source = entrySource(source);
  // An explicitly included review can have a different Files row for its owner.
  // Resolve relative includes there before looking at the shared Library.
  const review = source.files && source.path && isCommentFile(source.path);
  const owner = review && commentOwner(source);
  const fromPool = source.fromPool && !review;
  const again = built.has(source);
  built.add(source);
  // an error of the file asked for early is told where it is awaited
  const reading = source.prefetch && source.text === undefined ? source.open(again, progress) : null;
  reading?.catch(() => {});
  if (!project) await poolReady;
  const library = project?.library ?? librarySnapshot;
  await bundledReady;
  progress?.("reading");
  const held = source.text !== undefined;
  const entry = held ? { path: source.path || `/${source.name}`, text: source.text } : await (reading ?? source.open(again, progress));
  const dir = entry.path.slice(0, entry.path.lastIndexOf("/"));
  const files = {};
  // An independently opened source owns its relative paths. Put the pool in a separate
  // namespace so preloaded pool text cannot hide a source-relative file collect has yet to read.
  const poolPath = (path) => fromPool ? path : `/<pool>${path}`;
  // A missing relative include otherwise falls back to a namesake in Files.
  // Only the review's own readers (including an explicit loan) can supply its subject.
  const subjects = review ? sourcesOf(entry.path).map((s) => s.source) : [];
  for (const [path, text] of library.texts) {
    if (subjects.includes(path)) continue;
    files[poolPath(path)] = path === entry.path ? entry.text : text;
  }
  files[entry.path] = entry.text;
  Object.assign(files, source.snapshot || {});
  for (const [path, text] of Object.entries(edits || {})) files[joined(dir, path)] = text;
  // a manifest's pool first, in its order, then the Library's files; PATH's are searched folder by folder after the pool,
  // as the desktop and the CLI search them: given as the folders, their files read but not in the pool
  const pool = [...(source.pool || []), ...[...library.texts.keys()].filter((path) => !library.path?.files.has(path) && !subjects.includes(path)).map(poolPath)];
  const searched = (library.path?.dirs || []).map(poolPath);
  // the public packages bundled, for packages only: read, but not in the pool, and searched after PATH
  for (const [path, text] of Object.entries(bundled.files)) files[path] ??= text;
  // the files of a manifest are indexed as the Library's are, for Auto Include, from the build
  // that opens it on: the Library has them only after it (pool.js)
  for (const [path, text] of Object.entries(source.external?.files || {})) {
    if (library.texts.has(path) || files[poolPath(path)] !== undefined) continue;
    files[poolPath(path)] = text;
    pool.push(poolPath(path));
  }
  // flylines and the layout hints are asked for, not left to the core's default: View > Show Flylines hides the flylines (flylines.js), and the problems list has the hints (problems.js)
  const request = { entry: entry.path, files, pool, package_dirs: [...searched, ...bundled.dirs], search_paths: searched, svg: true, primitives: false, flylines: true, hints: true, lazy_unplaced: true,
    include_std: project ? project.includeStd : includeStd(),
    auto_include: project ? project.autoInclude : load("auto-include", true) === true, library_prefix: fromPool ? "" : "/<pool>",
    formats: project?.formats ?? requestFormats(source.url ? new URL(source.url).origin : null, library.sources, poolPath, source),
    library_edits: Object.fromEntries(Object.entries(edits || {}).map(([path, text]) => {
      const full = joined(dir, path);
      return [full.replace(/^\/<pool>(?=\/)/, ""), text];
    })) };
  // Solve > Use Outdated Layouts: the records of the solver made for a circuit that has changed take effect all the same
  // (outdated-layouts.js); not given otherwise, as the language reads them
  if (!project && outdatedLayouts) request.ignore_circuit = true;
  // the parameters of a subcircuit to build with, for showing (params-dialog.js)
  if (bind) request.bind = bind;
  // the constraints of each level, for the Solve view (constraints.js)
  if (constraints) request.constraints = true;
  // a unit of a library read in place (units.js): the names it binds and the library's folders; the files of the units
  // it uses, and the packages of the library's folders, which the core lists rather than asks for, are read: of the
  // folder chosen on the web, of those the local program listed for the library (`libraryFiles`, local.js)
  const unit = unitOf(source);
  if (unit) {
    withUnit(source, request);
    const dirs = request.package_dirs.filter((d) => !d.startsWith("/<"));
    const wanted = new Set(unit.library.boundFiles(unit.id));
    for (const path of source.files ? source.files.keys() : source.libraryFiles ?? []) {
      if (/\.rnl$/i.test(path) && dirs.some((d) => path.startsWith(`${d}/`) && path.slice(d.length + 1).split("/").length <= 2)) wanted.add(path);
    }
    for (const path of wanted) {
      if (files[path] !== undefined) continue;
      const text = await source.read(path, again);
      if (text !== null) files[path] = text;
    }
  }
  // API packages are request-local until the newest request commits them to Library.
  for (const item of suppliedPackages || []) {
    const path = `/<api>${item.path}`;
    request.files[path] = decodeText(await (await item.read()).arrayBuffer());
    request.pool.push(path);
  }
  const read = held ? async () => null : (path) => {
    progress?.("reading");
    return path.startsWith("/<pool>/") ? Promise.resolve(null) : (owner || source).read(path, again);
  };
  return { source, entry, request, read, library };
}

/**
 * What a solve reads, as the last build read it (crates/rnl-view RequestFiles): its files with the texts of `edits`
 * applied over them, its Library (`pool`), the folders it searched, Auto Include and the Library's edits; so that a solve
 * finds what the build found, an include from the Library and a subcircuit that Auto Include added among them.
 */
function solveFiles(request, edits) {
  const dir = request.entry.slice(0, request.entry.lastIndexOf("/"));
  const files = { ...request.files };
  const libraryEdits = { ...(request.library_edits || {}) };
  for (const [path, text] of Object.entries(edits || {})) {
    const full = joined(dir, path);
    files[full] = text;
    // (as the build names them: prepare)
    libraryEdits[full.replace(/^\/<pool>(?=\/)/, "")] = text;
  }
  return {
    entry: request.entry, files, pool: request.pool ?? [], package_dirs: request.package_dirs ?? [], search_paths: request.search_paths ?? [],
    include_std: request.include_std,
    auto_include: request.auto_include === true, library_prefix: request.library_prefix ?? "", library_edits: libraryEdits,
    formats: request.formats ?? {},
    // a unit of a library read in place: the names it binds, as its build had them (units.js)
    ...(request.bindings ? { bindings: request.bindings, leaves: request.leaves ?? [] } : {}),
  };
}

// The public packages a shell of the page has bundled (the local program's): their files, and their directories, which
// are searched for packages only, after PATH, as the desktop searches its own (apps/desktop/src/public_packages.rs)
let bundled = { files: {}, dirs: [] };
let bundledReady = Promise.resolve();

/** The public packages bundled, once `loading` gives them: `{ files, dirs }`; none when it fails. */
export function useBundledPackages(loading) {
  bundledReady = loading.then((given) => { bundled = given; }, () => {});
}

/** A core to ask what needs no document: the one shown, or the warm spare. */
async function someCore() {
  if (core) return core;
  spare ??= warmCore();
  await spare.ready;
  return spare.worker;
}

/**
 * A source of this shell: files chosen or dropped, a folder, or a URL. The page's sources that hold
 * their text (shell.js) need none of this.
 *
 * @typedef {object} WebSource
 * @property {string} name How the page names it: the entry's file name, its path in a folder, or the URL.
 * @property {string} path The entry's rooted workspace path; a URL updates it after redirects.
 * @property {(again: boolean) => Promise<{ path: string, text: string }>} open Read the entry: its
 *   path in the workspace, rooted, such as "/top.sp", and its text; rejects with an Error that says
 *   why it cannot be read. `again` when the source is read again (File > Reload).
 * @property {(path: string, again: boolean) => Promise<string | null>} read Another file's text by
 *   its path in the workspace, or null when there is no such file; rejects with an Error that says
 *   why when the file is there but cannot be read.
 */

/** A file held in a workspace `Map` by its rooted path, or null when absent. */
async function readFileFrom(files, path) {
  const file = files.get(path);
  if (!file) return null;
  try {
    return decodeText(await (await file()).arrayBuffer());
  } catch {
    // a browser reads a chosen file only as it was when it was chosen
    const why = "it may have changed or been removed since it was opened. Open it again.";
    throw new Error(`The browser could not read ${path.slice(1)}: ${why}`);
  }
}

/**
 * Files held by the page, each by its rooted path in the workspace and a function that gives its
 * File: chosen, in a folder, or dropped. A file is read only when the core asks for it. The user
 * sees the paths without their leading /, such as top.sp or folder/top.sp.
 *
 * @param {Map<string, () => File | Promise<File>>} files
 * @param {string} entry
 * @returns {WebSource}
 */
function filesSource(files, entry) {
  // Excluding a loan stops discovery, but must not orphan an open editor
  // or silently replace its own input while the Library is rebuilding.
  const reader = files.get(entry);
  const loan = includedComments.has(reader) ? new Map([[entry, reader]]) : null;
  const read = (path) => readFileFrom(loan && path === entry ? loan : files, path);
  return {
    files,
    name: entry.slice(1),
    path: entry,
    async open() {
      return { path: entry, text: await read(entry) };
    },
    read,
  };
}

// Writable comment files created beside an external manifest's sealed files, shared across every source of that manifest.
const externalSidecars = new WeakMap();
// Workspace paths created in memory by createFile, per file Map (never sealed manifest or chosen files).
const createdFiles = new WeakMap();
// Only an explicit Include can supply a loose sidecar. Once matched, it belongs to
// that selection. Files merely opened in another workspace are never candidates.
const includedComments = new WeakMap(); // explicit Include reader -> { row, owner }

/** The entry paired with this Include row, until the row is excluded or replaced. */
export function commentOwner(source) {
  const entry = entrySource(source);
  const read = entry?.files?.get?.(entry.path);
  return includedComments.get(read)?.owner ?? null;
}

/** Reconnect only a transferred Include loan. A handoff may have made two
 * readers for the same bytes; keep the owner's snapshot as the shared reader. */
export function restoreCommentOwner(row, owner) {
  const entry = entrySource(owner);
  if (!entry?.files || !row.source?.files || !isCommentFile(row.path)) return;
  const read = entry.files.get(row.path) ?? row.read;
  row.read = read;
  row.source.files.set(row.path, read);
  entry.files.set(row.path, read);
  includedComments.set(read, { row: row.source, owner: entry, restored: true });
  if (row.format) borrowedFormat(row.path, entry.files, row.source.files, row.format);
}

function includedComment(source, path) {
  const read = poolFiles.get(path);
  const binding = includedComments.get(read);
  if (!source?.files || !binding) return null;
  return !binding.owner || binding.owner.files === source.files ? read : null;
}

// Only undo a loan of this exact reader. A file chosen alongside the netlist
// or created by the page is local to it, independent of the Library row.
function releaseComments(next) {
  for (const [path, read] of poolFiles) {
    if (next.get(path) === read) continue;
    const binding = includedComments.get(read);
    if (!binding) continue;
    const files = binding.owner?.files;
    if (files?.get(path) === read) {
      files.delete(path);
      // Transferred snapshots are also consulted before the pool. Retire both copies.
      if (binding.restored && binding.owner.snapshot) delete binding.owner.snapshot[path];
      borrowedFormat(path, files, null);
    }
    includedComments.delete(read);
  }
}

function sidecarsOf(external) {
  if (!external) return null;
  let files = externalSidecars.get(external);
  if (!files) {
    files = new Map();
    externalSidecars.set(external, files);
  }
  return files;
}

/**
 * Files by an external manifest (manifest.js), such as the RNL gallery writes, or a manifest of
 * links: its files, fetched and checked against their SHA-256, under /<id>/ in the workspace; its
 * pool, in its order; read only. Each open reads the manifest (at `url`, or `json` as a file gave
 * it) and its files again, so Reload (F5) does too. `external` holds what was read, for the Library,
 * the source bar and the level (manifest-bar.js).
 *
 * @param {URL | null} url
 * @param {object | null} json
 */
function manifestSource(url, json = null, name = null) {
  const files = new Map();
  const source = {
    files,
    name: url?.href ?? name,
    path: `/${url ? url.pathname.split("/").pop() || "manifest.json" : name}`,
    readonly: true,
    manifest: url?.href ?? null,
    external: null,
    snapshot: {},
    pool: [],
    async open(_again, progress) {
      const onProgress = (done, total) => progress?.({ stage: "fetching", done, total });
      const read = url ? await readManifest(url.href, { onProgress }) : await loadManifest(json, { onProgress });
      // the formats it gives are chosen as the user chooses them, once: a later choice, or Reload, keeps the user's
      if (!source.external) for (const [path, format] of Object.entries(read.formats)) await chooseFormat(path, format, { session: true });
      const external = { ...read, manifest: url?.href ?? null };
      externalSidecars.set(external, files);
      Object.assign(source, { external, snapshot: read.files, pool: read.pool, path: read.entry,
        name: read.entry.slice(read.id.length + 2) });
      return { path: read.entry, text: read.files[read.entry] };
    },
    read: async (path) => (files.has(path) ? readFileFrom(files, path) : source.snapshot[path] ?? null),
  };
  return source;
}

/** Another file of an external manifest, as cross-file navigation opens it: read only, from what was read. */
function externalFile(external, path) {
  const files = sidecarsOf(external);
  return {
    files,
    name: path.slice(external.id.length + 2), path, readonly: true, manifest: external.manifest, external,
    snapshot: external.files, pool: external.pool,
    async open() {
      if (external.files[path] === undefined) throw new Error(`${path.slice(1)} is not among the manifest's files.`);
      return { path, text: external.files[path] };
    },
    read: async (file) => (files.has(file) ? readFileFrom(files, file) : external.files[file] ?? null),
  };
}

/** Keep transferred text locally, and retain a URL source for includes not in that snapshot. */
function sessionSource(files, entry) {
  const local = filesSource(files, entry.path);
  const remote = entry.url ? urlSource(new URL(entry.url)) : null;
  return {
    ...(files.has(entry.path) ? local : remote || local), ...entry,
    read: async (path, again) => await local.read(path) ?? (remote ? remote.read(path, again) : null),
  };
}

/** The parts of a window that can be sent to another page. A machine host can reread its own files. */
export async function packWindowSession(session, doc, { machine = false, binary = false, limit } = {}) {
  const sources = [], ids = new Map(), snapshots = new Map();
  // Group readers only within this handoff. Page-local IDs cannot be compared across windows.
  const groups = new Map();
  // Preserve how each row entered Files, including any explicit loan. Capture
  // its owner and format before awaiting file reads, not by path in the child.
  const rows = session.pool.map((item) => ({
    item, owner: commentOwner(item.source), opened: item.opened, fromPool: !!item.source.fromPool,
    format: chosenFormat(item.path, null, item.source),
  }));
  const owners = new Map(rows.map(({ item, owner }) => [item.source, owner]));
  const ownerOf = (source) => (owners.has(source) ? owners.get(source) : commentOwner(source)) ?? entrySource(source);
  const groupOf = (source) => {
    const entry = ownerOf(source);
    const key = workspaceId(entry) ?? entry;
    if (!groups.has(key)) groups.set(key, groups.size);
    return groups.get(key);
  };
  let size = 0;
  const keep = (text) => {
    size += text.length;
    if (limit && size > limit) throw new Error(m("The viewer session is too large to open in a new tab."));
    return text;
  };
  for (const text of Object.values(session.edits ?? {})) keep(text);
  for (const text of Object.values(session.baselines ?? {})) keep(text);
  for (const path of Object.values(session.editSources ?? {})) keep(path);
  if (typeof session.editEntry === "string") keep(session.editEntry);
  const sourceId = async (source) => {
    if (!source) return null;
    if (ids.has(source)) return ids.get(source);
    const id = sources.length;
    ids.set(source, id);
    const { name, url, temporary, readonly, fromPool, view, library } = source;
    const path = source.path || `/${name}`;
    if (machine && source.machineFile) {
      sources.push({ name, path, view, readonly, fromPool, library, machineFile: true });
      return id;
    }
    const owner = ownerOf(source);
    const collection = owner.files;
    const formats = {};
    for (const at of collection?.keys() ?? []) {
      const format = chosenFormat(at, null, owner);
      if (format) formats[at] = format;
    }
    let files = collection && snapshots.get(collection);
    if (!files) {
      files = {};
      for (const [at, read] of collection || []) files[at] = keep(decodeText(await (await read()).arrayBuffer()));
      if (collection) snapshots.set(collection, files);
    }
    if (source.text !== undefined) files[path] = keep(source.text);
    const created = createdFiles.get(collection);
    sources.push({ name, path, url, temporary, readonly, fromPool, view, group: groupOf(source), files,
      ...(Object.keys(formats).length ? { formats } : {}), ...(created ? { created: [...created] } : {}), ...((machine || temporary) && source.text !== undefined ? { inline: true } : {}) });
    return id;
  };
  const entryId = await sourceId(session.entry);
  const route = [];
  for (const step of session.path) route.push({ ...step, entry: await sourceId(step.entry) });
  // The netlist of an inactive review may no longer have a row of its own:
  // a later upload at the same path can replace that row without replacing the review.
  for (const { item: { source, path }, owner } of rows) {
    if (source.files && isCommentFile(path)) await sourceId(owner ?? entrySource(source));
  }
  const files = { ...sources[entryId]?.files };
  // A pool dependency keeps its reader and search position. Copying its virtual
  // path into the entry would turn it into a sibling on the next project export.
  const pooled = new Map();
  const rowPaths = new Map(rows.map(({ item }) => [item.source, item.path]));
  const entry = entrySource(session.entry);
  for (const f of doc?.files ?? []) {
    const full = sourcePath(doc, f);
    const path = full.replace(/^\/?<pool>(?=\/)/, "");
    const supplied = poolSourceFor(doc, path);
    if (path !== full || (entry?.fromPool && supplied && !entry.files?.has(path))) {
      if (!supplied || rowPaths.get(supplied) !== path) {
        throw new Error(`${path} could not be read. Open it again.`);
      }
      pooled.set(supplied, f.text);
    } else {
      files[full] = f.text;
    }
  }
  const pool = await Promise.all(rows.map(async ({ item, owner, opened, fromPool, format }) => {
    const { path, name } = item;
    if (machine && item.source.machineFile) return { path, name, opened, machineFile: true };
    const group = groupOf(item.source);
    // Only the owning row can take an applied edit, even when multiple libraries list this path.
    const applied = pooled.get(item.source) ?? (group === sources[entryId]?.group ? files[path] : undefined);
    const row = { path, name, opened, fromPool, format, group, owner: ids.get(owner), url: item.source.url };
    // Keep the handoff JSON-safe. Preserve the original BOM or Latin-1
    // bytes unless an applied edit replaced the displayed text.
    if (applied !== undefined && !pooled.has(item.source)) return { ...row, text: keep(applied) };
    const bytes = await (await item.read()).arrayBuffer();
    if (applied !== undefined && decodeText(bytes) !== applied) return { ...row, text: keep(applied) };
    if (binary) return { ...row, bytes };
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { return { ...row, latin1: true, text: keep(decodeText(bytes)) }; }
    return { ...row, text: keep(text) };
  }));
  if (entryId !== null && !sources[entryId].machineFile) sources[entryId].files = files;
  return { ...session, pool, sources, entry: entryId, path: route };
}

export function unpackWindowSession(session, diskSource) {
  if (!session) return null;
  const heldFiles = (texts) => new Map(Object.entries(texts || {}).map(([path, text]) => [path, () => new File([text], path)]));
  // Recreate each collection once, including across a JSON handoff that lost object sharing.
  const groups = new Map();
  const sources = session.sources?.map(({ files, view, machineFile, inline, group, created, formats, ...entry }) => {
    let source;
    if (machineFile && diskSource) source = { ...diskSource(entry.path), ...entry };
    else if (inline) source = { ...entry, text: files[entry.path] };
    else {
      const collection = groups.get(group) ?? { readers: heldFiles(files), snapshot: files };
      if (created?.length && !createdFiles.has(collection.readers)) {
        // Only generated reviews advance on download. Do not let a frozen
        // transfer snapshot shadow their newer readers on a later visit.
        const writable = new Set(created.filter((path) => isCommentFile(path) && collection.readers.has(path)));
        createdFiles.set(collection.readers, writable);
        collection.snapshot = Object.fromEntries(Object.entries(files).filter(([path]) => !writable.has(path)));
      }
      if (group !== undefined) groups.set(group, collection);
      source = { ...sessionSource(collection.readers, entry), snapshot: collection.snapshot };
      for (const [path, format] of Object.entries(formats ?? {})) {
        if (collection.readers.has(path)) restoreFormat(source, path, format);
      }
    }
    return view ? { ...source, entrySource: source, view } : source;
  });
  const pool = session.pool.map(({ path, name, url, text, bytes, latin1, machineFile, group, owner, opened, fromPool, format }) => {
    if (machineFile && diskSource) return { ...poolItem(diskSource(path)), name, opened };
    const read = () => new File([bytes ?? (latin1 ? Uint8Array.from(text, c => c.charCodeAt(0)) : text)], name);
    if (sources?.[owner]) {
      const row = { path, name, opened, format, read, source: { ...filesSource(new Map([[path, read]]), path), fromPool: true } };
      restoreCommentOwner(row, sources[owner]);
      return row;
    }
    const files = groups.get(group)?.readers ?? new Map();
    if (group !== undefined && !groups.has(group)) groups.set(group, { readers: files });
    if (!files.has(path)) files.set(path, read);
    const source = sessionSource(files, { path, name, url, fromPool: fromPool ?? (!url && !isCommentFile(path)) });
    if (format) restoreFormat(source, path, format);
    return { path, name, opened, read: createdFiles.get(files)?.has(path) ? () => files.get(path)() : read, source };
  });
  if (!sources) {
    const entry = session.entry ? { ...sessionSource(heldFiles(session.files), session.entry), snapshot: session.files } : null;
    return { ...session, pool, entry };
  }
  return { ...session, pool, entry: sources[session.entry] || null, path: session.path.map((step) => ({ ...step, entry: sources[step.entry] })) };
}

function poolItem(source) {
  const path = source.path;
  // Opening a borrowed sidecar can promote its row. Keep the Include handle
  // so this is not mistaken for a replacement at the next pool update.
  const read = source.files?.get?.(path);
  const binding = includedComments.get(read);
  if (binding) return { path, name: source.name, source: binding.row, read };
  return { path, name: source.name, source, read: async () => {
    // An unedited pool member must retain its disk encoding, including any UTF-8 BOM.
    const data = source.poolBytes ? await source.poolBytes(path) : await source.read(path, false);
    if (data === null) throw new Error(`${source.name} could not be read. Open it again.`);
    return new File([data], source.name);
  } };
}

/**
 * The path in the workspace of a file the Document names `path`: relative to the directory `dir` of
 * the netlist (`""` for the root) unless it is rooted, with `.` and `..` resolved as the core does,
 * a `..` above the root kept.
 */
function joined(dir, path) {
  const names = (path.startsWith("/") ? path : `${dir}/${path}`).split("/");
  const out = [];
  for (const name of names) {
    if (name === "" || name === ".") continue;
    if (name === ".." && out.length > 0 && out[out.length - 1] !== "..") out.pop();
    else out.push(name);
  }
  return `/${out.join("/")}`;
}

/** A path relative to the directory `dir` when it is in it ("" for the root), else as it is. */
function within(path, dir) {
  return path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : path;
}

/**
 * A file on a web server, and the files it includes, fetched relative to the address the file was
 * served from, after any redirect. The workspace names each file by its path on that server, such
 * as /netlists/a/top.sp or /top.sp, so that relative includes, ../ included, resolve as there: a URL
 * that redirects opens as the one it redirects to. A file that cannot be fetched is missing; the
 * entry is an error.
 *
 * @param {URL} url
 * @returns {WebSource}
 */
function urlSource(url, cached = null) {
  let served = url; // where the entry was served from when it was last read
  let dir = serverPath(url).split("/").slice(0, -1); // also supports transferred sources read before open
  return {
    files: cached?.files,
    get url() { return served.href; },
    // read at once, while the Library is indexed and the core loads, not when they are done (build)
    prefetch: true,
    name: url.href,
    path: serverPath(url),
    /** The address of a file of this source by its workspace path: the entry's, or one it includes. */
    address(path) {
      if (!path.startsWith("/")) return null;
      return path === this.path ? served.href : new URL(relative(dir, path), served).href;
    },
    async open(again) {
      const got = await fetchBytes(url.href, again);
      if (!got.bytes) {
        const path = serverPath(url), text = await cached?.read(path);
        if (text != null) {
          served = url;
          this.path = path;
          dir = path.split('/').slice(0, -1);
          return { path, text };
        }
        throw new Error(`${url.href} could not be fetched: ${got.why}.`);
      }
      served = new URL(got.url || url.href);
      const path = serverPath(served);
      this.path = path;
      dir = path.split("/").slice(0, -1);
      return { path, text: decodeText(got.bytes) };
    },
    async read(path, again) {
      if (!path.startsWith("/")) return null; // such as C:/models/x.lib
      const got = await fetchBytes(new URL(relative(dir, path), served).href, again);
      return got.bytes ? decodeText(got.bytes) : await cached?.read(path) ?? null;
    },
  };
}

/**
 * The path in the workspace of the file at `url`: its path on the server, each name decoded. The
 * address of a directory names the file after the directory, and the server's root after the
 * server: /netlists/ is /netlists/netlists, and / is /example.org.
 */
function serverPath(url) {
  const names = url.pathname.split("/").map(decode);
  if (names[names.length - 1] === "") names[names.length - 1] = names[names.length - 2] || url.hostname;
  return names.join("/");
}

/**
 * The bytes at `href` and the address they came from, or why they could not be fetched. `again`
 * fetches past the browser's cache. A server that sends nothing for STALL ms is given up.
 *
 * @param {string} href
 * @param {boolean} again
 * @returns {Promise<{ bytes: Uint8Array, url: string } | { bytes?: undefined, why: string }>}
 */
async function fetchBytes(href, again) {
  const url = new URL(href);
  const library = new URL("../libraries/", import.meta.url);
  const legacy = url.origin === library.origin && url.pathname.startsWith(library.pathname)
    ? decode(url.pathname.slice(library.pathname.length)) : null;
  if (legacy && !legacy.startsWith("standard/") && legacy.endsWith(".rnl")) {
    try {
      const pkg = (await publicPackages()).find(p => p.path === legacy);
      if (!pkg) return { why: `No public package matches the old address: ${href}` };
      return { bytes: new Uint8Array(await readPublicPackage(pkg)), url: href };
    } catch (error) {
      return { why: error.message || String(error) };
    }
  }
  const stop = new AbortController();
  let timer = 0;
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(), STALL);
  };
  wait();
  try {
    const response = await fetch(href, { cache: again ? "reload" : "no-cache", signal: stop.signal });
    if (!response.ok) return { why: `${response.status} ${response.statusText}`.trim() };
    const chunks = [];
    if (response.body) {
      const reader = response.body.getReader();
      for (;;) {
        wait();
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
    }
    const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) {
      bytes.set(c, at);
      at += c.length;
    }
    return { bytes, url: response.url };
  } catch {
    if (stop.signal.aborted) return { why: `the server did not respond for ${STALL / 1000} seconds` };
    return { why: "the server did not respond, or blocked cross-origin access (CORS)" };
  } finally {
    clearTimeout(timer);
  }
}

/** A segment of a URL's path, decoded; as it is when it is not percent-encoded UTF-8. */
function decode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * The relative URL of the workspace path `path` from the directory whose names are `dir`, each name
 * percent-encoded, such as "../b/x.inc". Resolved against the address of the file in `dir`, it keeps
 * the server's own spelling of the names the two share.
 */
function relative(dir, path) {
  const names = path.split("/");
  let k = 0;
  while (k < dir.length && k < names.length - 1 && names[k] === dir[k]) k += 1;
  return "../".repeat(dir.length - k) + names.slice(k).map(encodeURIComponent).join("/");
}

/** The http or https URL a text names, resolved against the page; null when it names none. */
function parseUrl(text) {
  if (!text.trim()) return null;
  let url;
  try {
    url = new URL(text.trim(), location.href);
  } catch {
    return null;
  }
  return url.protocol === "http:" || url.protocol === "https:" ? url : null;
}

/** Resolve embed URLs exactly as File > Open URL and ?url= do. */
export function sourceFromUrl(text) {
  const url = parseUrl(text);
  if (!url) throw new Error(m("Give an http or https address, or one relative to this page."));
  return urlSource(url);
}

/** The files of a manifest at an http or https address, or one relative to this page. */
export function sourceFromManifest(text) {
  const url = parseUrl(text);
  if (!url) throw new Error(m("Give an http or https address, or one relative to this page."));
  return manifestSource(url);
}

/** The source of a manifest a file gave (File > Load Manifest), named `name`. */
export const sourceFromManifestJson = (json, name) => manifestSource(null, json, name);

/** Warm the actual Worker/core before announcing that messages can be handled. */
export async function prepareViewer() {
  const prepared = spare ??= warmCore();
  const [response] = await Promise.all([
    fetch("about.json"),
    prepared.ready,
    embedStyle,
  ]);
  if (!response.ok) throw new Error(`The viewer version could not be read (${response.status}).`);
  return (await response.json()).version;
}


/** Files chosen, or dropped without a folder: each at /<name> in the workspace. */
async function openFiles(files) {
  if (files.length === 0) return null;
  const all = new Map(files.map((f) => [`/${f.name}`, () => f]));
  const entry = await chooseEntry(all.keys(), { label: (p) => within(p, "") });
  return chosenSource(all, entry);
}

async function chosenSource(all, entry) {
  if (entry && /\.json$/i.test(entry)) {
    const { openBrowserManifest } = await import("../library-open.js");
    if (await openBrowserManifest(await all.get(entry)())) return null;
  }
  return entry && filesSource(all, entry);
}

/** Only a sidecar explicitly included without its own netlist can join a separate selection. */
// Only the candidate itself is supplied. The core reports its direct references
// as missing absolute paths, without reading or borrowing any Library rows.
async function commentTargets(path, text, format) {
  const request = { entry: path, files: { [path]: text }, formats: format ? { [path]: format } : {} };
  return (await (await someCore()).outline(request)).missing;
}

// Preflight the same in-memory folder as Open Project, in an isolated worker.
// No displayed document, cached reader, Library, user PATH or settings are adopted.
async function projectOutline(read, { autoInclude, includeStd }) {
  const { source } = projectSource(read);
  const texts = new Map(read.pool.map(path => [path, read.files[path]]));
  const formats = { ...read.formats };
  for (const path of read.pool) {
    if (formats[path]) formats[`/<pool>${path}`] = formats[path];
  }
  const project = { autoInclude, includeStd, formats, library: { texts } };
  const prepared = await prepare(source, {}, [], null, { project });
  const worker = startCore(coreOptions);
  try {
    await worker.library({ library: { reload: true }, pool: read.pool, files: Object.fromEntries(texts), formats: read.formats });
    return (await collectOutline(worker, prepared.request, prepared.read)).outline;
  } finally { worker.terminate(); }
}

function projectSource(read) {
  const all = new Map(Object.entries(read.bytes).map(([path, bytes]) => [path, () => new File([bytes], path.split("/").pop())]));
  const items = read.pool.map((path) => ({ path, name: path.slice(1), read: all.get(path), source: { ...filesSource(all, path), fromPool: true } }));
  return { source: filesSource(all, read.entry), items };
}

async function includedItems(entries) {
  const items = entries.map(([path, read]) => ({
    path, name: path.slice(1), read, source: { ...filesSource(new Map([[path, read]]), path), fromPool: true },
  }));
  const sources = new Map(items.map(({ path, source }) => [path, source]));
  for (const { path, read } of items) {
    if (!isCommentFile(path)) continue;
    const candidates = sourcesOf(path);
    let owner = candidates.find(s => sources.has(s.source));
    if (owner && candidates.length > 1) {
      const targets = await commentTargets(path, decodeText(await (await read()).arrayBuffer()), chosenFormat(path, null, sources.get(path)));
      const matches = candidates.filter(s => targets.includes(s.source));
      owner = matches.length === 1 ? matches[0] : null;
    }
    includedComments.set(read, { row: sources.get(path), owner: owner ? sources.get(owner.source) : null });
  }
  return items;
}

async function poolItems(files, folder = false) {
  const listed = folder ? await listedFolders(files, (f) => f.webkitRelativePath || f.name) : files;
  return includedItems(listed.map((f) => [`/${f.webkitRelativePath || f.name}`, () => f]));
}

/**
 * The items of a folder chosen or dropped that join the Library, as every viewer lists a folder included: the core lists
 * them from their paths (`pathOf`, whose first part is the folder included, or a file given alone), as the desktop app
 * and the local program list a folder on disk (rnl_view::folder). A folder with more files than are listed is included
 * in part, which is said, with its name and how many files a folder brings in.
 */
async function listedFolders(items, pathOf) {
  const byPath = new Map(items.map((item) => [pathOf(item), item]));
  const listed = await (await someCore()).folders([...byPath.keys()]);
  sayListedInPart(listed);
  return listed.files.map((path) => byPath.get(path));
}

let libraryIndex = null;
const PUBLIC_TIMEOUT = 10000;
async function publicRequest(read, signal) {
  const stop = new AbortController();
  const abort = () => stop.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, PUBLIC_TIMEOUT);
  try { return await read(url => fetch(url, { signal: stop.signal })); }
  catch (error) {
    if (stop.signal.aborted && !signal?.aborted) throw new Error(m('Public package request timed out after 10 seconds.'));
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
function publicPackages() {
  if (!libraryIndex) libraryIndex = publicRequest(async fetcher => {
    const config = await fetcher("public-packages.json");
    const url = new URL(config.ok ? (await config.json()).url : DEFAULT_CATALOG, new URL("../", import.meta.url)).href;
    return (await readCatalog(url, fetcher)).packages;
  }).then(packages => {
    window.dispatchEvent(new CustomEvent("public-package-status", { detail: "" }));
    return packages;
  }).catch((error) => {
    libraryIndex = null;
    window.dispatchEvent(new CustomEvent("public-package-status", { detail: m`Public packages unavailable (${error.message}). Built-in standard packages remain available.` }));
    throw error;
  });
  return libraryIndex;
}

async function includeLibrary() {
  const catalog = await publicPackages();
  const packages = latestPackages(catalog);
  const selected = await choose({ title: m("Include Public Package"), text: m("Choose a package to add to the Library."),
    items: packages.map((p) => ({ label: `${p.name} ${p.version} — ${p.description}`, value: p })), filter: true });
  if (!selected) return [];
  return includePackage(selected);
}

async function includePackage(selected, signal) {
  // Re-resolve against the validated catalog rather than trusting an old session descriptor.
  const packages = await publicPackages();
  const pkg = packages.find(p => p.name === selected.name && p.version === selected.version);
  if (!pkg) throw new Error(`Public package ${selected.name} ${selected.version} is unavailable.`);
  const text = decodeText(await publicRequest(fetcher => readPublicPackage(pkg, fetcher), signal));
  const path = `/library/${pkg.path}`;
  const read = () => new File([text], pkg.name + ".rnl");
  return [{ path, name: `${pkg.name} ${pkg.version}`, url: pkg.url, read, source: { ...filesSource(new Map([[path, read]]), path), fromPool: true } }];
}

/** Ask for a URL, resolved against the page. */
async function openUrl() {
  const text = await ask({
    title: m("Open URL"),
    text: m("The address of a netlist. The files it includes are read from the same server."),
    value: lastUrl,
    placeholder: "https://example.org/netlists/top.sp",
    action: "Open",
    check: (t) => (parseUrl(t) ? null : m("Give an http or https address, or one relative to this page.")),
  });
  if (text === null) return null;
  const url = parseUrl(text);
  lastUrl = url.href;
  return urlSource(url);
}

// The browser's file chooser, through an input kept in the page: one for files, one for a folder.
// They have ids for the tests: files set on one while no chooser is shown, as a test sets them
// (DOM.setFileInputFiles, or Playwright's setInputFiles), open as if they were chosen.

// Initial file-picker filter matching rnl_view::formats::listed_suffixes() plus library manifests,
// populated synchronously so opening File > Open File before WASM formats() settles keeps the filter
// without breaking the browser's user-gesture activation; formats() refreshes it from the core.
const DEFAULT_OPEN_ACCEPT = ".sp,.spi,.spice,.cir,.ckt,.net,.netlist,.inc,.lib,.scs,.rnl,.va,.vams,.rnl.lib.json";

const fileInput = embed ? null : input("file-input", false);
if (fileInput) fileInput.accept = DEFAULT_OPEN_ACCEPT;
const folderInput = embed ? null : input("folder-input", true);
const includeInput = embed ? null : input("include-input", false);
// a project's archive, and a manifest of links: one file each, opened only through their commands
const projectInput = embed ? null : input("project-input", false, ".zip,application/zip");
const manifestInput = embed ? null : input("manifest-input", false, ".json,application/json");
// the folder of a library read in place, chosen directly or after opening its manifest
const libraryInput = embed ? null : input("library-input", true, null, true);
let waiting = null; // resolves the chooser shown with the files chosen

/**
 * A hidden file input in the page, for files or, with `folder`, a folder; with `accept`, one file of those types; with
 * `command`, opened only through its command.
 */
function input(id, folder, accept = null, command = false) {
  const el = document.createElement("input");
  el.type = "file";
  el.id = id;
  el.multiple = !accept;
  if (accept) el.accept = accept;
  el.webkitdirectory = folder;
  el.hidden = true;
  el.addEventListener("change", () => {
    const files = [...el.files];
    el.value = "";
    if (waiting) chosen(files);
    else if (!modal() && !accept && !command) {
      if ((folder || id === "include-input") && included) poolItems(files, folder).then(included);
      else if (opened) openFiles(files).then((source) => source && opened(source));
    }
  });
  el.addEventListener("cancel", () => chosen([]));
  append(document.body, el);
  return el;
}

/** Show the browser's file chooser; the files chosen, none when it is cancelled. */
function chooseFiles(el) {
  chosen([]); // a browser that does not say when a chooser is cancelled leaves one waiting
  return new Promise((resolve) => {
    waiting = resolve;
    el.value = "";
    el.click();
  });
}

/** End the chooser that is waiting, if any, with the files chosen in it. */
function chosen(files) {
  const resolve = waiting;
  waiting = null;
  if (resolve) resolve(files);
}

// Files dropped on the page open; folders join the pool. A dropped file is read
// anew from its entry each time, so Reload reads it as it is now.

let over = 0; // how deep the files dragged over the page are, in the elements they entered
let hostDrop = null;

/** A webview host can open dropped disk paths through the same grants as the viewer's other files. */
export function useHostDrop(handler) { hostDrop = handler; }

const carriesFiles = (e) => e.dataTransfer && ([...e.dataTransfer.types].includes("Files") || hostDrop?.hasFiles(e.dataTransfer));

function dragging(on) {
  over = on ? over + 1 : 0;
  document.body.classList.toggle("dropping", over > 0);
}

document.addEventListener("dragenter", (e) => {
  if (embed) return;
  if (carriesFiles(e)) dragging(true);
});
document.addEventListener("dragleave", (e) => {
  if (embed) return;
  if (!carriesFiles(e)) return;
  over = Math.max(0, over - 1);
  document.body.classList.toggle("dropping", over > 0);
});
document.addEventListener("dragover", (e) => {
  if (!carriesFiles(e)) return;
  e.preventDefault(); // else the browser shows the file instead of the page
  e.dataTransfer.dropEffect = embed || modal() ? "none" : "copy";
});
document.addEventListener("drop", (e) => {
  if (!carriesFiles(e)) return;
  e.preventDefault();
  if (embed) return;
  dragging(false);
  if (modal()) return;
  if (hostDrop) { void hostDrop.open(e.dataTransfer); return; }
  if (!opened) return;
  // the items can be read only while the event is dispatched
  const entries = [...e.dataTransfer.items]
    .filter((item) => item.kind === "file")
    .map((item) => (item.webkitGetAsEntry ? item.webkitGetAsEntry() : null));
  const files = [...e.dataTransfer.files];
  const open = opened;
  dropped(entries, files).then(
    (source) => source && open(source),
    (err) => inform({ title: m("Open"), paragraphs: [m`The dropped files could not be read: ${err.message || err}`] }),
  );
});

/**
 * Files and folders dropped retain their `fullPath`: files at /<name> and folders at
 * /<folder>/<sub>/<name>. A folder adds the collection to the pool. Only files, as a browser
 * without entries gives them, open as with Open File.
 */
async function dropped(entries, files) {
  if (entries.length === 0 || !entries.every(Boolean)) return openFiles(files);
  const byPath = new Map(files.map((f) => [`/${f.name}`, f]));
  const all = new Map();
  for (const entry of entries) await walk(entry, all, byPath);
  if (all.size === 0) return null;
  const folders = entries.filter((entry) => entry.isDirectory);
  if (folders.length > 0 && included) {
    included(await includedItems(await listedFolders([...all], ([path]) => path)));
    return null;
  }
  const folder = folders.length === 0 ? null : entries.length === 1 ? folders[0].name : "";
  const dir = entries.length === 1 && folder ? `/${folder}` : "";
  const entry = await chooseEntry(all.keys(), { folder, label: (p) => within(p, dir) });
  return chosenSource(all, entry);
}

/** Add the files of a dropped entry, a file or a folder, by their paths (`fullPath`). */
async function walk(entry, files, fallback = null) {
  if (entry.isFile) {
    const path = (entry.fullPath || `/${entry.name}`).replace(/^\/?/, "/");
    const direct = fallback?.get(path) ?? (entry.name ? fallback?.get(`/${entry.name}`) : undefined);
    let readable = false;
    files.set(path, () => new Promise((resolve, reject) => entry.file(
      (file) => { readable = true; resolve(file); },
      (err) => (!readable && direct ? resolve(direct) : reject(err)),
    )));
    return;
  }
  const reader = entry.createReader();
  for (;;) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) return;
    for (const child of batch) await walk(child, files);
  }
}

/** Hand the browser a text as a file to save under `name`, by a link it follows. */
function download(name, content) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.hidden = true;
  append(document.body, a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** The version and commit the site was built from, and the core's version (about.json); none where it cannot be read. */
async function buildInfo() {
  let site = {};
  try {
    const response = await fetch("about.json", { cache: "no-cache" });
    if (response.ok) site = await response.json();
  } catch {
    // the box just names no version
  }
  return { viewer: site.version ?? null, core: site.coreVersion ?? null, commit: site.commit ?? null, corePage: true };
}

/**
 * The source of the file at `full`, as the shell names it, where the file `f` (its name and, for a built-in, its text) is read from:
 * the pool, a server, an external folder or the host. The file is read again, with no compiled include closure.
 */
function sourceAt(source, full, f) {
  const path = full.replace(/^\/<pool>(?=\/)/, '');
  if (full === path && includedComments.has(source.files?.get?.(path))) return filesSource(source.files, path);
  // A sidecar and the netlist that owns it must use the same readers, even if
  // another file with that name has since replaced the Library row.
  if (source.fromPool && full === path && source.files?.has(path) && (isCommentFile(path) || isCommentFile(source.path))) {
    return filesSource(source.files, path);
  }
  if (full !== path || source.fromPool && poolSources.has(path)) {
    return poolSources.get(path) || { ...filesSource(poolFiles, path), fromPool: true };
  }
  if (full.startsWith('<')) return { path, name: f.name, text: f.text, readonly: true };
  if (source.external) {
    const files = source.files ?? sidecarsOf(source.external);
    if (!files?.has(path)) return externalFile(source.external, path);
    // A comment file made beside a manifest's file is part of the viewer's workspace. Keep the sealed files as read.
    return { ...filesSource(files, path), external: source.external, snapshot: source.snapshot, pool: source.pool };
  }
  // A reader supplies available bytes, never a previously compiled include closure.
  if (source.url) {
    const url = new URL(relative(source.path.split('/').slice(0, -1), path), source.url);
    // Re-read like Open URL, with the session's local bytes available if the server is gone.
    return urlSource(url, source.files ? filesSource(source.files, path) : null);
  }
  const read = source.read || (async () => null);
  return { path, name: path.slice(1), files: source.files, fromPool: source.fromPool, machineFile: source.machineFile,
    read, async open(again) {
      const text = await read(path, again);
      if (text === null) throw new Error(`${path} could not be read. Open it again.`);
      return { path, text };
    } };
}

// Share the exact displayed reading with comment inspection and image export.
function imageRequest(shown, preview) {
  // Prefer the shown document's own build request (including a solve preview rebuilt after a comment write);
  // fall back to lastSolved only when the original solve preview Document has no independent request.
  const own = builtRequests.get(shown);
  const solved = !own && preview && lastSolved && builtRequests.get(lastBuilt);
  const request = own ?? (solved
    ? { ...lastSolved.request, files: { ...lastSolved.request.files, ...lastSolved.written } }
    : null);
  const worker = own ? candidates.get(shown) ?? core : solved ? core : null;
  if (!request || !worker) throw new Error("This document was not loaded in this page. Reopen the file and export again.");
  return { request, worker };
}

/** @type {import("../shell.js").Shell} */
export default {
  platform: "web",
  commentOwner,
  // the core runs in this page, as WebAssembly (the local program's page too): it is given the texts of built-in files
  coreInPage: true,
  // the page's opens read the file shown alone, in the context of its entry (per-file loading); an embed reads its document whole
  perFile: !embed,
  // a file of an earlier version of the language: the site's old web viewer, on the same circuit (old-version.js)
  oldViewer: "page",
  // the core's parse formats, the one it detects for a Library file the document shown does not read,
  // and the key a choice is kept by: the address of a file a server served, else its path
  async formats() {
    const { list } = await (await someCore()).formats({ formats: {} });
    // HTML accept takes suffixes, not literal basenames. Keep multiple selection and
    // the browser's All files escape for rnl.lib.json, rnl-library.json and custom names.
    if (fileInput) {
      const suffixes = new Set(list.flatMap((f) => f.listed ?? []));
      suffixes.add("rnl.lib.json");
      fileInput.accept = [...suffixes].map((s) => `.${s}`).join(",");
    }
    return list;
  },
  async detectFormat(path) {
    await poolReady;
    const text = poolTexts.get(path);
    if (text === undefined) throw new Error(`${path} is not in the Library`);
    return (await (await someCore()).formats({ formats: { detect: { [path]: text } } })).detected[path];
  },
  formatKey: (path) => servedFiles.paths.has(path) ? new URL(path, servedFiles.origin).href : path,
  keepsFormat: (path) => servedFiles.paths.has(path),
  sourceForFile(source, document, index) {
    const f = document.files[index];
    // At workspace root the core displays this virtual prefix without its leading slash.
    return sourceAt(source, sourcePath(document, f).replace(/^<pool>\//, '/<pool>/'), f);
  },
  // a Library file the document does not read, such as one of several definitions of a subcircuit
  // (or a file of the Library by its workspace path, such as a comment file beside the netlist shown, which the source
  // shown was not given itself: comment-bar.js)
  sourceForPath: (source, full) => sourceAt(source,
    !full.startsWith('/<pool>/') && poolSources.has(full) && !source.files?.has?.(full) ? `/<pool>${full}` : full,
    { name: full.split('/').pop() }),
  newWindow(session, doc) {
    return openWebWindow(() => packWindowSession(session, doc, { binary: true }));
  },
  async initialSession() {
    return unpackWindowSession(await receiveWebSession());
  },
  embed,
  bundledFiles: async () => {
    const response = await fetch("libraries/bundled.json");
    if (!response.ok) throw new Error(`Built-in packages could not be listed (${response.status}).`);
    return response.json();
  },
  includeLibrary,
  publicPackages,
  includePackage,
  poolItem,
  include(kind) {
    if (kind === "library") return includeLibrary();
    return chooseFiles(kind === "folder" ? folderInput : includeInput).then((files) => poolItems(files, kind === "folder"));
  },
  poolSourceFor,
  setPool(items, reload = false, refresh = [], searched = []) {
    const next = new Map(items.filter((item) => !item.builtin).map((item) => [item.path, item.read]));
    const sources = new Map(items.filter(item => !item.builtin).map(item => [item.path, item.source]));
    poolReady = poolReady.catch(() => {}).then(async () => {
      const texts = new Map();
      const errors = [];
      for (const [path, read] of next) {
        try {
          const text = !reload && !refresh.includes(path) && poolFiles.get(path) === read && poolTexts.has(path) ? poolTexts.get(path)
            : decodeText(await (await read(reload)).arrayBuffer());
          texts.set(path, text);
        } catch (e) { errors.push(`Cannot read library file ${path}: ${e.message || e}`); }
      }
      releaseComments(next);
      poolFiles = next;
      poolSources = sources;
      poolTexts = texts;
      // (the files that joined the Library by being opened, which its stamps tell apart)
      librarySnapshot = { texts, sources, epoch: librarySnapshot.epoch + (reload ? 1 : 0), opened: new Set(items.filter((item) => item.opened).map((item) => item.path)),
        // PATH (the local program's page): its files, and the folders it searches in order (prepare)
        path: { files: new Set(items.filter((item) => item.searchPath).map((item) => item.path)), dirs: searched } };
      if (!spare && !core) spare = warmCore();
      const indexed = await indexLibrary(spare?.worker ?? core, librarySnapshot);
      return [...errors, ...indexed];
    });
    return poolReady;
  },
  onInclude(handler) { included = handler; },
  // another file of an external manifest, opened from the Library
  externalFile,
  nativeMenu: false,
  /**
   * The URL that `?url=` names in the page's address, resolved against the page; or the files of
   * the manifest that `?manifest=` names.
   */
  initial() {
    const params = new URLSearchParams(location.search);
    if (params.has("manifest")) {
      if (params.has("url")) return Promise.reject(new Error("The page takes ?url= or ?manifest=, not both."));
      const url = parseUrl(params.get("manifest"));
      if (!url) return Promise.reject(new Error(`The page cannot open ?manifest=${params.get("manifest")}: it is not an http or https address.`));
      return Promise.resolve(manifestSource(url));
    }
    const given = params.get("url");
    if (!given) return Promise.resolve(null);
    const url = parseUrl(given);
    if (!url) return Promise.reject(new Error(`The page cannot open ?url=${given}: it is not an http or https address.`));
    lastUrl = url.href;
    return Promise.resolve(urlSource(url));
  },
  pick(kind) {
    // the chooser is shown before anything is awaited, while the click or key that asked for it counts
    if (kind === "file") return chooseFiles(fileInput).then(openFiles);
    if (kind === "url") return openUrl();
    return Promise.resolve(null);
  },
  /**
   * Read the whole document the source reads, as SVG for the page to draw, as an embedded viewer and the viewer API
   * read it; the page reads the file shown alone with `reader`. A source that holds its text, such as the clipboard's,
   * can use the file pool for includes. The texts of `edits`, by the paths the Document names the files by, are those
   * of the files, not what is read.
   */
  async build(source, edits, progress, suppliedPackages, signal, { bind, constraints } = {}) {
    let buildingCore;
    const abort = () => buildingCore?.terminate();
    try {
      const prepared = await prepare(source, edits, suppliedPackages, progress, { bind, constraints });
      const { request, read, library } = prepared;
      source = prepared.source;
      // An incoming candidate may be declined or superseded after building. Its lazy
      // drawings must not replace those of the retained document until display commits it.
      if (signal?.aborted) throw new Error("superseded");
      const warm = spare ?? warmCore();
      spare = null;
      buildingCore = warm.worker;
      pendingCores.add(buildingCore);
      signal?.addEventListener("abort", abort, { once: true });
      await warm.ready;
      await indexLibrary(buildingCore, library);
      const builder = { build: (request) => {
        if (signal?.aborted) throw new Error("superseded");
        progress?.("parsing"); return buildingCore.build(request);
      } };
      let { document: doc, files: collected } = await collect(builder, request, read);
      if (embed) {
        // Embeds have no Library controls. Resolve named public dependencies with the same
        // catalog and verification as Include Public Package; keep downloads request-local.
        const added = new Set();
        while (true) {
          const missing = doc.diagnostics.filter(d => d.severity === "error")
            .map(d => /^package (\S+) (\S+) cannot be found:/.exec(d.message)).filter(Boolean);
          if (!missing.length) break;
          const catalog = await publicPackages();
          let changed = false;
          for (const [, name, version] of missing) {
            const key = `${name} ${version}`;
            if (added.has(key)) continue;
            added.add(key);
            const pkg = catalog.find(p => p.name === name && p.version === version);
            if (!pkg) continue;
            const path = `/library/${pkg.path}`;
            request.files[path] = decodeText(await readPublicPackage(pkg));
            request.pool.push(path);
            changed = true;
          }
          if (!changed) break;
          ({ document: doc, files: collected } = await collect(builder, request, read));
        }
      }
      candidates.set(doc, buildingCore);
      recordPoolSources(doc, prepared);
      builtRequests.set(doc, { ...request, files: collected });
      servedFiles = served(source, doc);
      return doc;
    } catch (e) {
      buildingCore?.terminate();
      pendingCores.delete(buildingCore);
      replenishCore();
      throw e instanceof Error ? e.message : String(e);
    } finally { signal?.removeEventListener("abort", abort); }
  },
  commitBuild(doc) {
    const candidate = candidates.get(doc);
    // a Document given from the readings kept, read with no core: the core shown stays, and reads it when asked to
    if (!candidate) {
      if (builtRequests.has(doc)) lastBuilt = doc;
      return;
    }
    lastBuilt = doc;
    if (core) {
      if (!spare) spare = { worker: core, ready: Promise.resolve() };
      else core.terminate();
    }
    core = candidate;
    candidates.delete(doc);
    pendingCores.delete(candidate);
    replenishCore();
  },
  ...(embed ? {} : {
    /**
     * What the page reads a document file by file with (file-reading.js, shell.js `Reader`): the files the source reads,
     * with the Library and `edits` over them, read and hashed as the core reads them, and a core, which starts only when
     * the outline or a reading is asked for. A reading with `keep` holds the drawings of what has no position: the
     * reader's core does, and becomes the core shown when the page shows the Document. A `background` reader has a core
     * of its own, and leaves the warm spare to the page.
     */
    async reader(source, edits, { progress, signal, bind, constraints, background = false } = {}) {
      const prepared = await prepare(source, edits, [], progress, { bind, constraints });
      const { entry, request, read, library } = prepared;
      // the texts known, by the paths of the request, and those read, once each
      const texts = { ...request.files };
      const reads = new Map();
      const textOf = (path) => {
        if (texts[path] !== undefined) return Promise.resolve(texts[path]);
        if (!reads.has(path)) {
          reads.set(path, Promise.resolve(read(path)).then((t) => (typeof t === "string" ? (texts[path] = t) : null), () => null));
        }
        return reads.get(path);
      };
      // the files earlier readers of the entry were asked for, read before the first request (`askedFor`), and those
      // this one is asked for, kept for the next
      if (!askedFor.has(entry.path)) askedFor.set(entry.path, new Set());
      const asked = askedFor.get(entry.path);
      let before = null;
      const readBefore = () => (before ??= Promise.all([...asked].map(textOf)));
      // the files the request was made with, and those the core asked this reader for: what it read besides them, to
      // hash them or before the first request, is what a reading may no longer name (`finish`)
      const given = new Set(Object.keys(texts));
      const askedHere = new Set();
      // (an error reading a file the core asks for fails the reading, as it did)
      const readAsked = async (path) => {
        const t = texts[path] !== undefined ? texts[path] : await read(path);
        if (typeof t === "string") {
          texts[path] = t;
          asked.add(path);
          askedHere.add(path);
        }
        return t;
      };
      const hashes = new Map();
      let worker = null, starting = null, failed = false;
      const abort = () => worker?.terminate();
      const stopped = () => { if (signal?.aborted) throw new Error("superseded"); };
      const useCore = () => (starting ??= (async () => {
        stopped();
        // (a background reading, preloading, takes a core of its own: the warm spare stays for the page's next open)
        const warm = background ? warmCore() : spare ?? warmCore();
        if (!background) spare = null;
        worker = warm.worker;
        if (!background) pendingCores.add(worker);
        signal?.addEventListener("abort", abort, { once: true });
        await warm.ready;
        await indexLibrary(worker, library);
        return worker;
      })());
      // the settings the host document is read with besides the texts (`cachedFor`)
      const cacheKey = JSON.stringify([entry.path, request.formats, request.dialect ?? null, request.auto_include, request.include_std, request.library_prefix, request.pool, request.package_dirs, request.search_paths,
        request.bindings ?? null, request.leaves ?? null, request.ignore_circuit === true]);
      const asking = (name) => async (r) => {
        stopped();
        const w = await useCore();
        stopped();
        progress?.("parsing");
        if (!readingCache()) return w[name](r);
        const forget = cachedFor.has(w) && cachedFor.get(w) !== cacheKey;
        cachedFor.set(w, cacheKey);
        return w[name](forget ? { ...r, cache: true, forget: true } : { ...r, cache: true });
      };
      const failing = async (job) => {
        try { return await job(); }
        catch (e) { failed = true; throw e instanceof Error ? e.message : String(e); }
      };
      // the last reading made with `later`, for its rest to be asked for (`restOf`): its request, with the files it was made from
      let partial = null;
      return {
        core: coreVersion === null ? null : { version: coreVersion, format: fileResultFormat },
        entry: entry.path,
        options: Object.fromEntries(READING_OPTIONS.filter((k) => request[k] !== undefined).map((k) => [k, request[k]])),
        async hashes(paths) {
          const out = new Map();
          await Promise.all(paths.map(async (path) => {
            if (!hashes.has(path)) hashes.set(path, textOf(requestPath(entry.path, path)).then((t) => (t === null ? null : textHash(t))));
            out.set(path, await hashes.get(path));
          }));
          return out;
        },
        outline: () => failing(async () => {
          await readBefore();
          const got = await collectOutline({ outline: asking("outline") }, { ...request, files: texts }, readAsked);
          Object.assign(texts, got.files);
          recordPoolSources(got.outline, prepared);
          return got.outline;
        }),
        // with `later`, the reading is made through the core's reading cache and its answer is the smaller one: without the
        // texts of the files (`texts`), the spans and the geometry hints, which `restOf` then gives from what the cache
        // kept of it; the core answers sooner, and the page draws before they come
        restLater: readingCache(),
        readFile: (file, _keep, later = false) => failing(async () => {
          await readBefore();
          const asked = later && readingCache()
            ? { ...request, file, files: texts, hints: false, spans: false, texts: false } : { ...request, file, files: texts };
          const got = await collectFile({ buildFile: asking("buildFile") }, asked, readAsked);
          Object.assign(texts, got.files);
          partial = asked.spans === false ? { ...asked, files: got.files } : null;
          return got.result;
        }),
        // what the answer of `file` just read with `later` was left without (a FileRest: its spans and hints), asked for at
        // once, before the Worker is asked anything else through the cache; null when the core kept no such reading
        async restOf(file) {
          const made = partial?.file === file ? partial : null;
          partial = null;
          if (!made || !worker) return null;
          const { file: _, ...rest } = made;
          try { return await worker.restOf({ ...rest, rest_of: file }); }
          catch (e) { if (e instanceof Error && e.message === "not kept") return null; throw e; }
        },
        // the texts of the other files, which the reading of one leaves out, for the netlist pane
        async texts(doc) {
          recordPoolSources(doc, prepared);
          for (const f of doc.files) {
            if (f.text) continue;
            const full = sourcePath(doc, f);
            f.text = texts[full] ?? texts[full.replace(/^<pool>\//, "/<pool>/")] ?? (await textOf(requestPath(entry.path, f.path))) ?? "";
          }
        },
        async symbols(file) {
          return (core ?? (await someCore())).symbols({ ...request, files: texts, symbols: file });
        },
        finish(doc, hit) {
          signal?.removeEventListener("abort", abort);
          if (!doc) {
            if (!worker) return;
            pendingCores.delete(worker);
            if (!failed && !spare && !signal?.aborted) spare = { worker, ready: Promise.resolve() };
            else worker.terminate();
            replenishCore();
            return;
          }
          if (worker) candidates.set(doc, worker);
          // a Document given from a reading kept: the core holds no drawings of it until it reads it again
          if (hit) kept.add(doc);
          // what the solve, Export Image and the drawings are read again from: the files read, but of those read to hash
          // them or before the first request, only those the outline or the reading names, not an include since removed
          const named = new Set([...(doc.outline ? outlinePaths(doc.outline) : []), ...(doc.inputs?.files ?? []).map((i) => i.path)]
            .map((path) => requestPath(entry.path, path)));
          const files = Object.fromEntries(Object.entries(texts).filter(([path]) => given.has(path) || askedHere.has(path) || named.has(path)));
          recordPoolSources(doc, prepared);
          builtRequests.set(doc, { ...request, file: doc.file, files });
          servedFiles = served(prepared.source, doc);
        },
      };
    },
    /** The stamps of the Library now (file-results.js libraryStamps), once what it is given is read. */
    async libraryStamps() {
      await poolReady.catch(() => {});
      const snapshot = librarySnapshot;
      if (!stamped.has(snapshot)) {
        stamped.set(snapshot, libraryStamps([...snapshot.texts.keys()].map((path) => ({ path, opened: !!snapshot.opened?.has(path) })),
          (path) => textHash(snapshot.texts.get(path))));
      }
      return stamped.get(snapshot);
    },
  }),
  discardBuild(doc) {
    const candidate = candidates.get(doc);
    if (!candidate) return;
    if (!spare) spare = { worker: candidate, ready: Promise.resolve() };
    else candidate.terminate();
    candidates.delete(doc);
    pendingCores.delete(candidate);
    replenishCore();
  },
  ...(solver ? {
    /**
     * Solve the netlist shown with the solver service of the server (solve.js): the files the last build read, with
     * the text applied over them, are sent to it, and it gives the Document of the netlist as solved and the report,
     * as the desktop's Solve does, of the one level `settings.level` names or of every level; with `settings.file`, the
     * file that level is written in, only that file read for it, and the Document that file's. The service tells the
     * events of the solve (docs/solver-progress.md) as lines of JSON as they come, each to `onSolveProgress`'s
     * handler, then the result (apps/web/solver-service.mjs); a service that does not stream gives the result alone.
     * Cancelling drops the request, and the service stops the solver.
     */
    async solve(_source, settings, edits) {
      const request = lastBuilt && builtRequests.get(lastBuilt);
      if (!request) throw "Open a netlist first.";
      const read = solveFiles(request, edits);
      const own = new AbortController();
      solving = own;
      try {
        const response = await fetch(new URL("rnl-solver/solve", location.href), { method: "POST", signal: own.signal,
          // (X-RNL: the local program, which serves the page to one browser, asks for it of every request that does anything)
          headers: { "Content-Type": "application/json", "X-RNL": "1" },
          // (the files as the build read them, with the formats set for them when the netlist was opened)
          body: JSON.stringify({ ...read, config: settings?.config || "", timeall: settings?.timeall ?? null, respace: settings?.respace === true, level: settings?.level ?? null,
            file: settings?.file ?? null, stream: true }) });
        if (!/^application\/x-ndjson/.test(response.headers.get("Content-Type") || "")) {
          const answer = await response.json().catch(() => ({ error: `the solver service answered ${response.status}` }));
          if (!response.ok) throw answer.error || `the solver service answered ${response.status}`;
          return solvedBy(request, read, answer);
        }
        // lines of JSON: the events as they come, then the result or the error
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let text = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (value) text += decoder.decode(value, { stream: true });
          const lines = text.split("\n");
          text = done ? "" : lines.pop();
          for (const line of lines) {
            if (!line.trim()) continue;
            const said = JSON.parse(line);
            if (said.error) throw said.error;
            if (said.result) return solvedBy(request, read, said.result);
            if (said.event) solveProgress?.(said);
          }
          if (done) throw "the solver service ended without a result";
        }
      } catch (e) {
        if (own.signal.aborted) throw "the solve was cancelled";
        throw e instanceof TypeError ? "the solver service could not be reached; is serve.mjs still running?" : e;
      } finally {
        if (solving === own) solving = null;
      }
    },
    /** The table of the solver’s settings, as the server’s `rnl solver-defaults --json` gives it. */
    async solverTable() {
      const response = await fetch(new URL("rnl-solver/table", location.href), { cache: "no-store" });
      if (!response.ok) throw (await response.json().catch(() => ({}))).error || `the solver service answered ${response.status}`;
      return response.json();
    },
    /** What `rnl solve --check --json` says of settings written as named parameters, with no file. */
    async checkSettings(config) {
      const response = await fetch(new URL("rnl-solver/check", location.href), { method: "POST", headers: { "Content-Type": "application/json", "X-RNL": "1" },
        body: JSON.stringify({ config }) });
      const answer = await response.json().catch(() => ({ error: `the solver service answered ${response.status}` }));
      if (!response.ok) throw answer.error || `the solver service answered ${response.status}`;
      return answer;
    },
    cancelSolve() {
      solving?.abort();
    },
    onSolveProgress(handler) {
      solveProgress = handler;
    },
  } : inBrowser ? {
    /**
     * Solve the netlist shown in the browser, with the solver as WebAssembly in a Worker of its own that this
     * first solve starts (apps/web/solver-worker.js): the files the last build read, with the text applied over
     * them, are its request, and it gives the Document of the netlist as solved and the report, as the desktop's
     * Solve does, of the one level `settings.level` names or of every level. The events of the solve
     * (docs/solver-progress.md) go to `onSolveProgress`'s handler as they happen. Cancelling stops the Worker, and
     * the next solve starts another. It reads the files as the build did (`solveFiles`), as the development
     * server's solve does.
     */
    async solve(_source, settings, edits) {
      const request = lastBuilt && builtRequests.get(lastBuilt);
      if (!request) throw "Open a netlist first.";
      const read = solveFiles(request, edits);
      const own = new AbortController();
      solving = own;
      own.signal.addEventListener("abort", () => stopSolver("the solve was cancelled"), { once: true });
      try {
        const answer = await callSolver(inBrowser, { request: { ...read,
          solver_config: settings?.config || "", ...(settings?.timeall ? { timeall: settings.timeall } : {}), ...(settings?.respace ? { respace: true } : {}), level: settings?.level ?? null,
          file: settings?.file ?? null } }, (event) => solveProgress?.(event));
        if (answer.cancelled) throw "the solve was cancelled";
        if (answer.error !== undefined) throw answer.error;
        return solvedBy(request, read, answer);
      } finally {
        if (solving === own) solving = null;
      }
    },
    /** The table of the solver’s settings, from the solver’s module: the Worker that loads it gives it. */
    solverTable: () => callSolver(inBrowser, { table: true }),
    /** What the solver’s module says of settings written as named parameters, with no file: its `check(request)`. */
    checkSettings: (config) => callSolver(inBrowser, { check: { solver_config: config } }),
    cancelSolve() {
      // the solve under way; or, before it has begun, the solver's loading that it waits for, such as when it reads
      // the table of the settings kept
      if (solving) solving.abort();
      else if (solverCalls.size) stopSolver("the solve was cancelled");
    },
    onSolveProgress(handler) {
      solveProgress = handler;
    },
    /**
     * Solve > Save Solved Copy As: the last solve shown, downloaded, as the web cannot write where the files were read
     * (decision 0011): the netlist alone, under its name with `-solved`, when it reads no other file; else a ZIP of
     * every file the solve wrote and read, in their places. What was downloaded, for the page to say.
     */
    async saveSolved() {
      if (!lastSolved) throw "solve the netlist first: there is no solve to save";
      const { request, written: solved } = lastSolved;
      const read = Object.keys(request.files).filter((path) => !request.pool.includes(path) || solved[path] !== undefined);
      const written = await preparedCopy(request, solved, read.includes(request.entry));
      const name = request.entry.split("/").pop();
      const stem = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name;
      if (read.length === 1 && read[0] === request.entry) {
        const copy = name.includes(".") ? `${stem}-solved${name.slice(name.lastIndexOf("."))}` : `${stem}-solved`;
        download(copy, written[request.entry] ?? request.files[request.entry]);
        return { downloaded: copy, written: 1, copied: 0 };
      }
      const paths = [...new Set([...Object.keys(written), ...read])].sort();
      const zip = await libraryZip(paths.map((path) => ({ path, read: () => written[path] ?? request.files[path] })));
      download(`${stem}-solved.zip`, zip);
      const copied = paths.filter((path) => written[path] === undefined).length;
      return { downloaded: `${stem}-solved.zip`, written: paths.length - copied, copied };
    },
  } : {}),
  /** The drawings of the objects the last Document lists without a position, which the core keeps. */
  /**
   * The drawings of the objects the last Document lists without a position, which the core keeps; a Document given
   * from a kept reading is read again first, for the core to hold its drawings.
   */
  async unplacedDrawings(level, items, names) {
    if (lastBuilt && kept.has(lastBuilt) && !primed.has(lastBuilt)) {
      core ??= await someCore();
      if (spare?.worker === core) spare = null;
      await indexLibrary(core, librarySnapshot);
      await core.buildFile(builtRequests.get(lastBuilt));
      primed.add(lastBuilt);
    }
    return core.drawings({ drawings: { level, items, names } });
  },
  // Follow includes from the draft, even before Apply. Only ask the source for
  // missing texts so a disk read cannot replace a file in the save snapshot.
  async prepareSave({ source, doc, file, edits }) {
    const { request, read } = await prepare(source, edits);
    const files = { ...builtRequests.get(doc)?.files, ...request.files };
    for (const f of doc.files) {
      const path = sourcePath(doc, f);
      if (f.text != null && !path.startsWith("<")) files[path] ??= f.text;
    }
    files[request.entry] = file.text;
    const worker = await someCore();
    const draft = { ...request, files, include_std: true };
    const collected = await collectOutline(worker, draft, read);
    return worker.prepareSave({ ...draft, files: collected.files });
  },
  /**
   * One change to the comment records of `file`, a file of `doc` as it names it (comment-files.js `writeComment`): the
   * core writes it into the file's text, read as a build of `source` reads its files, with `edits` over them, the texts
   * the page holds of `doc`'s other files beside them; nothing is written. The local program's page does the same.
   */
  async editComments({ source, doc, file, op, stamp, edits }) {
    const { request } = await prepare(source, edits);
    const files = { ...request.files };
    for (const f of doc.files) {
      const path = sourcePath(doc, f);
      if (f.text && !path.startsWith("<")) files[path] ??= f.text;
    }
    const dir = request.entry.slice(0, request.entry.lastIndexOf("/"));
    return (await someCore()).editComments({
      edit_comments: op, stamp, entry: joined(dir, file), files, pool: request.pool, package_dirs: request.package_dirs,
      search_paths: request.search_paths, formats: request.formats,
    });
  },
  /** The text of a new comment file for the netlist `source`, a path from it, in `dialect` (comment-files.js). */
  commentFile: async (source, dialect) => (await someCore()).commentFile(source, dialect),
  /**
   * Make the file at `path` with `text`, a new comment file beside the netlist of `source` (comment-files.js): one more
   * of the files the page was given, in its workspace, which File › Download File downloads once a comment is in it.
   * Never over a file there.
   */
  async createFile(source, path, text) {
    if (source?.external && !source.files) source.files = sidecarsOf(source.external);
    const files = source?.files;
    if (!(files instanceof Map)) throw new Error(`No file can be made beside ${source?.name ?? "this file"}.`);
    if (files.has(path) || Object.hasOwn(source.snapshot ?? {}, path) || includedComment(source, path)) throw new Error(`${path.split('/').pop()} is there already.`);
    const file = new File([text], path.split('/').pop(), { type: 'text/plain' });
    files.set(path, () => file);
    let created = createdFiles.get(files);
    if (!created) createdFiles.set(files, (created = new Set()));
    created.add(path);
  },
  /**
   * The names of the comment files beside the netlist at `path` of `source` (comment-files.js): among the files the page
   * was given, chosen, dropped, in a folder, a project's or a manifest's, and the Library's, never asked of a server. The
   * workspace's names compare with their case.
   */
  async commentNames(source, path) {
    const dir = path.slice(0, path.lastIndexOf("/") + 1);
    const sidecars = source?.files ?? sidecarsOf(source?.external);
    const given = [...(sidecars?.keys?.() ?? []), ...Object.keys(source?.snapshot ?? {}), ...Object.keys(source?.external?.files ?? {})];
    for (const p of poolFiles.keys()) if (includedComment(source, p)) given.push(p);
    const names = new Set(given.filter((p) => p.startsWith(dir) && !p.slice(dir.length).includes("/")).map((p) => p.slice(dir.length)));
    return { names: [...names].filter(isCommentFile).sort(), caseless: false };
  },
  /**
   * Whether the file at `candidate`, read alone by the core in `format`, includes beside it the netlist at `netlist`:
   * what it includes is what the core asks for and does not get (comment-files.js).
   */
  async confirmCommentFile(source, candidate, netlist, format) {
    const sidecars = source?.files ?? sidecarsOf(source?.external);
    const included = sidecars?.has(candidate) || Object.hasOwn(source?.snapshot ?? {}, candidate)
      ? null : includedComment(source, candidate);
    const text = (sidecars?.has?.(candidate) ? await readFileFrom(sidecars, candidate) : null)
      ?? source?.snapshot?.[candidate] ?? source?.external?.files?.[candidate] ?? (included ? poolTexts.get(candidate) : null);
    if (text === null) return false;
    if (!(await commentTargets(candidate, text, format)).includes(netlist)) return false;
    if (included) {
      if (includedComment(source, candidate) !== included) return false;
      const binding = includedComments.get(included);
      binding.owner = source;
      sidecars.set(candidate, included);
      borrowedFormat(candidate, sidecars, binding.row.files);
    }
    return true;
  },
  /** Download the files: the web cannot write them where they were read from (decision 0011). */
  async save(source, files) {
    const entry = entrySource(source);
    const sidecars = entry?.files ?? sidecarsOf(entry?.external);
    const created = sidecars ? createdFiles.get(sidecars) : null;
    const dir = entry?.path ? entry.path.slice(0, entry.path.lastIndexOf("/")) : "";
    for (const f of files) {
      const name = f.name.split("/").pop();
      download(name, f.text);
      if (created && typeof f.path === "string" && !f.path.startsWith("<")) {
        const full = joined(dir, f.path);
        if (created.has(full) && name === full.split("/").pop()) {
          const updated = new File([f.text], name, { type: "text/plain" });
          sidecars.set(full, () => updated);
          if (poolSources.get(full)?.files === sidecars && poolTexts.has(full)) poolTexts.set(full, f.text);
        }
      }
    }
    return files.length === 1 ? `Downloaded ${files[0].name.split("/").pop()}.` : `Downloaded ${files.length} files.`;
  },
  /** Download Project: the archive `build` gives, where the browser lets the user choose, else as a download. */
  async saveProject(name, build) {
    let handle;
    if (typeof window.showSaveFilePicker === "function") {
      try {
        // Request the destination while the menu click still has user activation.
        handle = await window.showSaveFilePicker({ id: "rnl-project", suggestedName: name,
          types: [{ description: "ZIP", accept: { "application/zip": [".zip"] } }] });
      } catch (error) {
        if (error.name === "AbortError") return false;
        // Sandboxed/embedded pages may expose the API but not permit its use.
        if (error.name !== "SecurityError" && error.name !== "NotAllowedError") throw error;
      }
    }
    const blob = await build();
    if (handle) {
      const writer = await handle.createWritable();
      try { await writer.write(blob); await writer.close(); }
      catch (error) { await writer.abort().catch(() => {}); throw error; }
    } else download(name, blob);
    return name;
  },
  /**
   * A folder the user chooses for a library read in place (File > Open Library Folder, units.js): the folder, the JSON
   * files in it that may be its manifest, each with its path and a way to read it, and `sourceFor(path)`, the source of
   * a file of the folder; null when none is chosen.
   */
  async pickLibrary() {
    const chosen = await chooseFiles(libraryInput);
    if (!chosen.length) return null;
    const all = new Map(chosen.map((f) => [`/${f.webkitRelativePath || f.name}`, () => f]));
    // the folder, by its name, as the browser names it in the first part of each path
    const root = `/${(chosen[0].webkitRelativePath || chosen[0].name).split("/")[0]}`;
    const manifests = [...all.entries()].filter(([path]) => /\.json$/i.test(path))
      .map(([path, file]) => ({ path, name: path.slice(1), size: file().size, read: () => file().text() }));
    return { root, manifests, sourceFor: (path) => filesSource(all, path) };
  },
  /** A manifest file the user chooses (File > Load Manifest): its name and text, or null. */
  async pickManifest() {
    const [file] = await chooseFiles(manifestInput);
    return file ? { name: file.name, text: await file.text() } : null;
  },
  sourceFromManifestJson,
  /** Download Manifest: the manifest of links, as a download. */
  async saveManifest(name, text) {
    download(name, new Blob([text], { type: "application/json" }));
  },
  /** A project's archive the user chooses: its name and bytes, or null. */
  async pickProject() {
    const [file] = await chooseFiles(projectInput);
    return file ? { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) } : null;
  },
  // a project's texts go to the WebAssembly core in one request, which holds them several times over:
  // a web page opens smaller projects than the desktop does
  projectLimits: { projectBytes: 256 * 1024 * 1024 },
  /** A project's files go in the workspace under its archive's name, as a folder's do. */
  projectRoot: (picked) => `/${picked.name.replace(/\.zip$/i, "").replace(/[\\/]/g, "_") || "project"}/`,
  /** The entry of a project read (project.js), and its pool as Library files; each sees all its files, as a folder's do. */
  projectSource,
  projectOutline,
  commentTargets,
  async commentSummary(shown, filter, preview) {
    const { request, worker } = imageRequest(shown, preview);
    return worker.commentSummary(request, filter);
  },
  async commentSvg(shown, options, preview) {
    const { request, worker } = imageRequest(shown, preview);
    return worker.commentSvg(request, options);
  },
  /**
   * The SVG of `levels[level]` of `doc`, the Document shown, with `overlays` (File > Export Image):
   * the core builds its request again, with the files it was built from, on the core that holds it.
   */
  async exportSvg({ doc: shown, level, title, overlays, preview }) {
    const { request, worker } = imageRequest(shown, preview);
    // a reading of one file is read again as one
    const built = request.file === undefined ? await worker.build({ ...request, lazy_unplaced: false, overlays })
      : await worker.buildFile({ ...request, lazy_unplaced: false, overlays });
    const svg = built.levels[level]?.title === title ? built.levels[level].svg : null;
    if (!svg) throw new Error(`Level ${title} has changed since the document was loaded. Reload or reopen the file and export again.`);
    return svg;
  },
  /** Export Image: the image, as a download. */
  async saveImage(name, blob) {
    download(name, blob);
    return name;
  },
  /** The browser asks before a page with changes not saved is left. */
  setDirty(dirty) {
    window.onbeforeunload = dirty
      ? (e) => {
          e.preventDefault();
          e.returnValue = "";
        }
      : null;
  },
  setCheck() {}, // the page's own menu bar shows the check marks
  onCommand() {}, // and runs its commands itself
  onOpen(handler) {
    opened = handler;
  },
  buildInfo,
  // Help > Check for Updates (updates.js): the version the site was built from
  version: async () => (await buildInfo()).viewer,
  /** Show a web page in a new tab, with no hold on this one. */
  browse(url) {
    window.open(url, "_blank", "noopener");
  },
};
