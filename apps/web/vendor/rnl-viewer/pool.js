import { append, locale, m, setAttr, setText, uiLanguages } from "./i18n.js";
// The Library: session files, one temporary source, ordered desktop PATH groups and built-ins.
import { includeStd, setIncludeStd } from "./standard-package.js";
import { solving, previewing } from "./solve.js";
import { inform, modal, offer } from "./dialog.js";
import { setCheck } from "./commands.js";
import { changes, rebaseSource } from "./edits.js";
import { closeDocument, currentSource, isLoading, openSource } from "./open.js";
import { setPane, setSidebar } from "./panels.js";
import { shell } from "./shell.js";
import { navigate } from "./navigation.js";
import { $, load, save, settingsPath } from "./util.js";
import { showManifestBar } from "./manifest-bar.js";
import { displayFollows } from "./display.js";
import { chooseFormat, chosenFormat, formatInfo, formatList, formatSource, formatTitle, setFormatList, snapshotFormats } from "./formats.js";
import { sourcePath } from "./source-path.js";
import { workspaceId } from "./visit-source.js";
import { libraryKey, manifestPath, unitOf, unitSource } from "./units.js";
import { chooseLibraryEntry } from "./library-open.js";
import { bindings, doc as shownDoc } from "./state.js";

let items = [];
let bundledPackages = []; // the desktop's bundled public packages: { name, version, kind, path }
let temporary = null;
let currentPath = null;
let changing = false;
export const isLibraryChanging = () => changing;
let scanVersion = 0;
const expanded = new Map([["files", true], ["manifests", true]]); // session only; never written to settings
let scanned = new Map();
let libraryErrors = [];
const refreshPaths = new Set();
// the files of the external manifest opened last (?manifest=): they stay listed, read only, while the page is open
let external = null;
// the host files of the document shown, by Library path: the format each is read in and the one it
// would be without the user's choice (SourceFile.format, default_format); its includes, after the first
let shownFormats = new Map();
let shownIncludes = [];
// the default formats of Library files that the document shown does not read, as the shell detects them
const detected = new Map();

// A path can have several ways to open it (plain, or with a particular unit's bindings).
// Searches and exports still take each file once, in the original path order.
const indexedItems = () => [...new Map(items.map((item) => [item.path, item])).values()];

async function syncPool(reload = false) {
  const all = indexedItems();
  const seen = new Set(all.map((i) => i.path));
  for (const { files } of scanned.values()) for (const path of files) {
    if (!seen.has(path)) { all.push({ path, searchPath: true, ...(shell.pathItem?.(path) ?? { source: { path, name: path } }) }); seen.add(path); }
  }
  // the files of an external manifest are searched as the Library's are: for bare includes, packages
  // by name and Auto Include, by any file opened; its pool first, in its order
  if (external && shell.externalFile) {
    for (const path of [...external.pool, ...Object.keys(external.files)]) {
      if (seen.has(path) || external.files[path] === undefined) continue;
      const text = external.files[path];
      all.push({ path, external: true, read: () => new File([text], path.split("/").pop()), source: shell.externalFile(external, path) });
      seen.add(path);
    }
  }
  // the folders PATH searches, in its order: those its listings name (the folders lookup searches for each)
  const searched = [...scanned].flatMap(([dir, found]) => (found.error ? [] : found.dirs ?? [dir]));
  const refresh = [...refreshPaths];
  refreshPaths.clear();
  try { libraryErrors = await shell.setPool?.(all, reload, refresh, searched) || []; }
  catch (e) { for (const path of refresh) refreshPaths.add(path); throw e; }
}

export function showIncludeStd() {
  $("include-std").checked = includeStd();
  setCheck("toggle-include-std", includeStd());
}

export async function toggleIncludeStd(value = !includeStd()) {
  const previous = includeStd();
  showIncludeStd();
  if (value === previous || changing || isLoading() || solving() || modal()) return;
  changing = true;
  try {
    if (previewing() && !await offer({
      title: m("Use Standard Package"),
      paragraphs: [m("Changing this setting closes the solve preview. Your edits will be kept.")],
      action: m("Close Preview"),
    })) return;
    await setIncludeStd(value);
    const source = currentSource();
    if (!source || !shownDoc) return;
    // Rebuild applied edits only. Keep pending drafts and their original save baselines.
    const bound = bindings.get(shownDoc);
    const bind = bound && { subckt: bound.subckt, params: bound.given };
    const rebuilt = await openSource(source, true, changes(true), false, null, null, false,
      { oneLine: true, keepDirty: true, bind, bound });
    if (!rebuilt) await setIncludeStd(previous);
  } catch (e) {
    await inform({ title: m("Use Standard Package"), paragraphs: [String(e)] });
  } finally {
    changing = false;
    showIncludeStd();
  }
}

function showAutoInclude() {
  const enabled = load("auto-include", true) === true;
  $("auto-include").checked = enabled;
  setCheck("toggle-auto-include", enabled);
}

export async function toggleAutoInclude(value = !load("auto-include", true)) {
  if (changing || isLoading()) { showAutoInclude(); return; }
  await update(async () => { await save("auto-include", value); showAutoInclude(); });
}

export const reloadLibrary = () => update(async () => {}, true, true);

/** A file of a PATH directory, as the Library searches and opens it: by the shell's source where it reads it itself (the local program's page). */
const pathItem = (path) => shell.pathItem?.(path) ?? { source: { path, name: path, library: true } };

// Native choosers/CLI arguments use Windows separators; the lookup provider lists forward slashes.
const filePath = (path) => shell.platform === "desktop" ? path.replace(/\\/g, "/") : path;

function button(label, action, title = label) {
  const b = document.createElement("button");
  b.type = "button";
  setText(b, label);
  setAttr(b, "title", title);
  setAttr(b, "aria-label", title);
  b.addEventListener("click", action);
  return b;
}

function addItems(added, refresh = true) {
  for (const item of added) {
    item.path = filePath(item.path);
    item.source.path = filePath(item.source.path || item.path);
    if (refresh) {
      refreshPaths.add(item.path);
      detected.delete(item.path);
    }
    const unit = unitOf(item.source);
    if (unit) {
      // On hosts keyed by real disk path (workspace === null), reopening the same manifest
      // creates a fresh library instance that supersedes stale opened items of the earlier one.
      const key = libraryKey(unit.library);
      items = items.filter((old) => {
        const oldUnit = !old.builtin && unitOf(old.source);
        return !oldUnit || oldUnit.library === unit.library || libraryKey(oldUnit.library) !== key;
      });
    }
    const at = items.findIndex((old) => old.path === item.path && !old.builtin && sameUnit(unitOf(old.source), unit));
    if (at < 0) { items.push(item); expanded.set(unit ? "manifests" : "files", true); }
    else items[at] = item;
  }
}

/** Keep the formats of the host files of `doc`, by their Library paths, for the format chips. */
function documentFormats(doc) {
  if (!doc) return;
  setFormatList(doc.formats);
  shownFormats = new Map();
  shownIncludes = [];
  doc.files.forEach((file, index) => {
    if (!file.format) return;
    const path = filePath(sourcePath(doc, file).replace(/^\/?<pool>(?=\/)/, ""));
    const entry = { path, name: file.name, format: file.format, auto: file.default_format, index };
    shownFormats.set(path, entry);
    if (index > 0) shownIncludes.push(entry);
  });
}

/** Each independently opened entry, including cross-file navigation, joins Files here. */
export async function sourceOpened(source, doc, add, applied = false) {
  if (source?.external && source.external !== external) {
    external = source.external;
    expanded.set("external", true);
    // its files join the Library's search; the build that opened it searched them already (shells/web.js)
    syncPool().catch((e) => console.error(e));
  }
  // the bar stays while the file shown is one of the manifest's, whichever opened it, and goes with another file
  const shown = source?.path || doc?.path;
  showManifestBar(source?.external || (external && shown && (shown in external.files || external.pool.includes(shown)) ? external : null));
  // and a manifest's display settings, the same way: those of the manifest a file is one of
  displayFollows(shown && filePath(shown));
  documentFormats(doc);
  const held = source.temporary || (source.text !== undefined && !source.path && !source.readonly);
  if (held) {
    if (add) temporary = { source, name: source.name || "Pasted text" };
    // Store applied text, so discarded, unapplied editor changes cannot leak into this slot.
    if (applied && temporary?.source === source && doc?.files[0]) {
      source.text = doc.files[0].text;
      rebaseSource(doc.files[0].path, source.text);
    }
    currentPath = null;
  } else {
    const path = filePath(source.path || doc?.path || source.name);
    currentPath = path;
    if (add && !source.readonly && !items.some((i) => i.path === path && i.builtin)) {
      source.path = path;
      // (it joined the Library by being opened: the readings kept are not emptied for it, file-results.js libraryStamps)
      const item = { ...(shell.poolItem?.(source) || { path, name: source.name, source }), ...(source.library ? {} : { opened: true }) };
      // Keep Include's display name/read handle when opening its own source again.
      if (!items.some((i) => i.path === item.path && (i.source === source || (source.library && !unitOf(i.source))))) {
        // Selecting a PATH row promotes it to Files but does not change its contents. Its
        // definitions (and dependent roots) are already indexed. Include/Reload refresh them.
        addItems([item], !source.library);
        await syncPool();
      }
    }
  }
  render();
}

/** The document shown was closed: clear its active Library highlight, formats, includes and manifest bar. */
export function sourceClosed() {
  currentPath = null;
  shownFormats = new Map();
  shownIncludes = [];
  showManifestBar(null);
  displayFollows(null);
  render();
}

/**
 * Change the Library with `action`, which returns false when it changed nothing, then read the file shown again with the
 * Library as it is now, unless `reread()` says that its reading cannot change (`sameReading`). The reading again keeps
 * the view and says one line, "Reading files…", until it is done: the page goes nowhere.
 */
async function update(action, rescan = false, reload = false, valid = () => true, reread = () => true) {
  if (changing || isLoading() || !valid()) return false;
  changing = true;
  if (reload) setText($("library-status"), m("Reloading library…"));
  $("library-groups").setAttribute("aria-busy", "true");
  try {
    if (await action() === false) return false;
    if (!valid()) return false;
    if (rescan) await scanPaths(reload);
    else { await syncPool(reload); render(); }
    if (!valid()) return false;
    // Rebuild applied text without re-adding an excluded root or dropping pending edits.
    if (currentSource() && reread()) await openSource(currentSource(), true, changes(true), false, null, null, false, { oneLine: true });
    return true;
  } catch (e) {
    render();
    await inform({ title: m("Library"), paragraphs: [String(e)] });
  } finally {
    changing = false;
    $("library-groups").setAttribute("aria-busy", "false");
  }
}

export async function includeFiles(kind) {
  if (!shell.include) return;
  const changed = await update(async () => {
    const added = await shell.include(kind);
    if (!added.length) return false;
    addItems(added);
  });
  if (changed) { setSidebar(true); setPane("files"); }
}

/** Include the exact published package offered beneath a missing-package diagnostic. */
export async function includePublicPackage(pkg) {
  return includePublicPackages([pkg]);
}

/** An automatic offer adds all approved packages once, only while its document is still current. */
export async function includePublicPackages(packages, valid = () => true, signal) {
  if (!shell.includePackage) return;
  return update(async () => {
    if (!valid()) return false;
    const added = [];
    try {
      for (const pkg of packages) {
        if (!valid()) return false;
        added.push(...await shell.includePackage(pkg, signal));
      }
    } catch (error) {
      if (!valid()) return false;
      throw error;
    }
    if (!valid()) return false;
    if (!added.length) return false;
    addItems(added);
  }, false, false, valid);
}

function paths() {
  const value = load("search-paths", []);
  return Array.isArray(value) ? value.filter((p) => typeof p === "string") : [];
}

/** The PATH directories added with their sub-folders, which lookup searches too (desktop settings). */
function deepPaths() {
  const value = load("search-paths-subfolders", []);
  return new Set(Array.isArray(value) ? value.filter((p) => typeof p === "string") : []);
}

/** Keep `search-paths-subfolders` to the PATH directories `next` still has. */
async function saveDeepPaths(next, add = null) {
  const deep = [...deepPaths(), ...(add ? [add] : [])].filter((dir, i, all) => next.includes(dir) && all.indexOf(dir) === i);
  await save("search-paths-subfolders", deep);
}

/**
 * Add a PATH directory, with its sub-folders when `subfolders`; one already there gains them. The Library's buttons
 * and File > Add Folder to PATH (with Sub-folders) (desktop) add one.
 */
export const addPath = (subfolders) => update(async () => {
  const path = await shell.pickPath();
  if (!path) return false;
  const known = paths().includes(path);
  if (known && (!subfolders || deepPaths().has(path))) return false;
  const next = known ? paths() : [...paths(), path];
  if (!known) await save("search-paths", next);
  await saveDeepPaths(next, subfolders ? path : null);
}, true);

async function scanPaths(reload = false) {
  if (!shell.pathPackages) { await syncPool(reload); render(); return; }
  const version = ++scanVersion;
  const deep = deepPaths();
  const results = await Promise.all(paths().map(async (dir) => {
    try {
      // an array from a shell that lists a directory alone, or { files, truncated }
      const found = await shell.pathPackages(dir, deep.has(dir));
      return [dir, Array.isArray(found) ? { files: found } : { files: found.files, dirs: found.dirs, truncated: found.truncated }];
    }
    catch (e) { return [dir, { files: [], error: String(e) }]; }
  }));
  if (version !== scanVersion) return;
  scanned = new Map(results);
  await syncPool(reload);
  render();
}

function span(className, text) {
  const el = document.createElement("span");
  el.className = className;
  setText(el, text);
  return el;
}

/**
 * The format chip of the file at `path`: the format it is read in, muted while it reads by default and
 * solid when the user chose it, which opens the menu of the core's formats. A file that the document
 * shown does not read shows its detected default, once the shell has detected it.
 */
function formatChip(path, name, source = currentSource()) {
  const sameWorkspace = workspaceId(formatSource(source)) === workspaceId(formatSource(currentSource()));
  const shown = sameWorkspace ? shownFormats.get(path) : null;
  const chosen = chosenFormat(path, null, source);
  const auto = shown ? shown.auto : detected.get(path);
  const current = chosen && formatInfo(chosen) ? chosen : shown ? shown.format : auto;
  const chip = document.createElement("button");
  chip.type = "button";
  chip.className = "format-chip";
  chip.dataset.format = current || "";
  chip.classList.toggle("chosen", !!chosen);
  setText(chip, formatTitle(current) || "…");
  setAttr(chip, "aria-haspopup", "menu");
  setAttr(chip, "title", chosen ? m("Parse format: chosen by you") : m("Parse format: detected automatically"));
  setAttr(chip, "aria-label", m`Parse format of ${name}: ${formatTitle(current) || ""}`);
  chip.disabled = !formatList().length || (!shown && !auto);
  chip.addEventListener("click", () => formatMenu(chip, path, chosen, auto, source));
  if (!shown && !detected.has(path) && shell.detectFormat) {
    detected.set(path, undefined);
    shell.detectFormat(path).then((format) => { detected.set(path, format); render(); }, () => detected.delete(path));
  }
  return chip;
}

/** The menu of a format chip: Automatic, with the format it detects, then each format of the core. */
function formatMenu(chip, path, chosen, auto, source) {
  document.querySelector(".format-menu")?.remove();
  const menu = document.createElement("div");
  menu.className = "format-menu";
  menu.setAttribute("role", "menu");
  const close = () => { menu.remove(); document.removeEventListener("pointerdown", outside, true); };
  const outside = (e) => { if (!menu.contains(e.target) && e.target !== chip) close(); };
  const choose = (name) => {
    close();
    chip.focus();
    if ((name || undefined) === chosen) return;
    update(async () => { await chooseFormat(path, name, { source }); });
  };
  const entries = [[null, m`Automatic (${formatTitle(auto) || "?"})`], ...formatList().map((f) => [f.name, formatTitle(f.name)])];
  for (const [name, label] of entries) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "format-item";
    item.setAttribute("role", "menuitemradio");
    item.setAttribute("aria-checked", String((name || undefined) === chosen));
    item.dataset.format = name || "";
    // the check mark is drawn apart from the name, which screen readers read with aria-checked
    const check = span("format-check", (name || undefined) === chosen ? "✓" : "");
    check.setAttribute("aria-hidden", "true");
    append(item, check, span("format-label", label));
    item.addEventListener("click", () => choose(name));
    append(menu, item);
  }
  menu.addEventListener("keydown", (e) => {
    const items = [...menu.querySelectorAll(".format-item")];
    const at = items.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); chip.focus(); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); e.stopPropagation();
      items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
    }
  });
  chip.after(menu);
  const rect = chip.getBoundingClientRect();
  menu.style.top = `${rect.bottom + 2}px`;
  menu.style.left = `${Math.max(4, rect.right - menu.offsetWidth)}px`;
  document.addEventListener("pointerdown", outside, true);
  (menu.querySelector('[aria-checked="true"]') || menu.firstElementChild).focus();
}

/**
 * A file that the netlist shown includes and that is no Library file, under the row of the file opened, with its
 * format chip: its name opens it as an include link in the text does (navigation.js), in the context of the netlist
 * that includes it where the shell reads the file shown alone; Add to Library adds it to Files as Include File would.
 */
function includeRow(entry) {
  const row = document.createElement("li");
  row.className = "pool-include"; // not a .pool-row: it counts as no Library file
  row.dataset.path = entry.path;
  const name = span("pool-include-name", entry.name);
  const open = button("", (e) => navigate({ file: entry.index, keepPane: true }, { newWindow: e.shiftKey }), entry.path);
  open.className = "pool-include-open";
  setAttr(open, "aria-label", m`Open ${entry.name}`);
  append(open, name);
  const add = button(m("Add to Library"), () => addInclude(entry), m`Add ${entry.name} to the Library`);
  add.className = "pool-include-add";
  append(row, open, formatChip(entry.path, entry.name), add);
  return row;
}

/**
 * Add a file the netlist shown includes to Files, by the source the shell reads it from, as Include File adds one. The
 * file shown is read again only when its reading can change (`sameReading`).
 */
const addInclude = (entry) => {
  const d = shownDoc;
  return update(async () => {
    const source = d && currentSource() ? shell.sourceForFile(currentSource(), d, entry.index) : null;
    if (!source || source.readonly || items.some((i) => i.path === entry.path)) return false;
    source.path = entry.path;
    addItems([shell.poolItem?.(source) || { path: entry.path, name: source.name || entry.name, source }]);
  }, false, false, () => true, () => !sameReading(d, entry.index));
};

/**
 * Whether the reading of the document `d` is the same with its file `index`, one it reads already, in the Library. A
 * Library file changes a reading in two ways alone: a subcircuit that no file of the document defines takes its
 * definition from the Library (Auto Include), and an included file that is not found is searched for among its files.
 * So the document is read again when it has a file it did not find, or when the file writes a subcircuit of a name that
 * the document calls and does not define, such as one written inside another subcircuit; a subcircuit the file defines
 * at its top is defined already, since the document reads the file. A name that no file defines and the file does not
 * write, such as a device of a PDK, changes nothing. Names are compared without case, which reads again when in doubt.
 */
function sameReading(d, index) {
  const file = d?.files[index];
  if (!file) return false;
  const outline = d.outline;
  if ((outline ? outline.missing : d.missing ?? []).length > 0) return false;
  const lower = (name) => name.toLowerCase();
  let missing, written;
  if (outline) {
    const k = outline.files.findIndex((f) => f.path === file.path);
    if (k < 0) return false;
    missing = outline.levels.flatMap((l) => l.calls.filter((c) => c.level === null).map((c) => lower(c.master)));
    written = outline.levels.filter((l) => l.file === k && l.kind !== "file").map((l) => lower(l.title));
  } else {
    missing = d.levels.flatMap((l) => l.children.filter((c) => c.level === null).map((c) => lower(c.master)));
    written = d.levels.filter((l) => l.kind === "subckt" && l.lines?.[0] === index).map((l) => lower(l.title));
  }
  const names = new Set(missing);
  return !written.some((name) => names.has(name));
}

function sameUnit(a, b) {
  return a === b || !!(a && b && a.id === b.id && a.library === b.library);
}

/** A unit's label and entry come from the manifest alone. Even creating a source waits for a click. */
function unitRow(library, id, path, item, active) {
  const row = document.createElement("li");
  row.className = "pool-row lib-unit";
  row.dataset.path = path;
  row.dataset.unit = id;
  const label = library.label(id) || id;
  const name = path.split("/").pop();
  const open = button("", (event) => {
    navigate({ source: item?.source ?? unitSource(library, id) }, { newWindow: event.shiftKey });
  }, `${label}\n${path}`);
  open.className = "pool-open lib-unit-open";
  setAttr(open, "aria-label", m`Open ${label} · ${name}`);
  append(open, span("lib-unit-name", name), span("lib-unit-label", label));
  append(row, open);
  if (active) {
    row.classList.add("current");
    row.setAttribute("aria-current", "true");
  }
  const status = active ? m("Current") : item ? m("Opened") : m("On demand");
  append(row, span("lib-unit-state", status));
  if (item) fileActions(row, item);
  return row;
}

function manifestRow({ library, current, opened }) {
  const row = document.createElement("li");
  row.className = "lib-manifest";
  const path = manifestPath(library);
  const key = `manifest:${libraryKey(library)}`;
  const lang = uiLanguages().find((l) => l.code === locale())?.lang;
  const title = typeof library.title === "string" ? library.title : library.title?.[lang] || library.title?.en;
  const head = document.createElement("div");
  head.className = "lib-manifest-head";
  const list = document.createElement("ul");
  list.className = "pool-list lib-units";
  const toggle = button("", () => {
    expanded.set(key, list.hidden);
    showUnits();
  }, m`Show or hide circuits in ${path}`);
  toggle.className = "lib-unit-toggle";
  append(toggle, span("chevron", ""));
  const pick = button("", () => chooseLibraryEntry(library), m`Choose an entry in ${path}`);
  pick.className = "lib-manifest-pick";
  if (typeof title === "string" && title && title !== library.name) {
    const heading = span("lib-title", title);
    heading.title = title;
    append(pick, heading);
  }
  const file = span("lib-manifest-path", path);
  file.title = path;
  append(pick, file);
  if (current) {
    row.setAttribute("aria-current", "true");
    const label = library.label(current.id) || current.id;
    const unit = span("lib-current-unit", m`Current unit: ${label}`);
    unit.title = label;
    append(pick, unit);
  }
  append(pick, span("lib-choose-entry", m("Choose entry…")));
  append(head, toggle, pick, span("lib-count", String(library.units.size)));
  append(row, head, list);
  function showUnits() {
    const show = expanded.get(key) ?? !!current;
    toggle.setAttribute("aria-expanded", String(show));
    list.hidden = !show;
    if (!show || list.childElementCount) return;
    // Keep opened files (including a unit's comment file) and the current row in reach above
    // unopened units. A unit can itself be offered as an entry and also used by another unit.
    const listed = new Set();
    const add = (id, at, item) => {
      const active = current?.id === id && at === currentPath;
      const child = unitRow(library, id, at, item, active);
      if (active) list.prepend(child);
      else append(list, child);
      if (active) showIncludesAfter(child);
    };
    for (const item of opened) {
      const { id } = unitOf(item.source);
      if (library.units.has(id) && library.entryPath(id) === item.path) listed.add(id);
      add(id, item.path, item);
    }
    // Manifest order may be the order of opaque identifiers. Sort by the visible filename.
    const pending = [...library.units.values()].filter((u) => !listed.has(u.id));
    pending.sort((a, b) => a.entry.localeCompare(b.entry) || library.label(a.id).localeCompare(library.label(b.id)));
    for (const { id } of pending) add(id, library.entryPath(id), null);
  }
  showUnits();
  return row;
}

/** Whether `item` is the Library row for the document currently open. */
function isCurrentItem(item) {
  const opened = currentSource();
  if (!opened || currentPath === null) return false;
  const itemUnit = unitOf(item.source);
  const currentUnit = unitOf(opened);
  if (itemUnit || currentUnit) return sameUnit(itemUnit, currentUnit) && item.path === currentPath;
  return item.path === currentPath;
}

async function excludeItem(item) {
  if (changing || isLoading() || solving() || modal()) return false;
  if (!isCurrentItem(item)) return update(() => { items = items.filter((i) => i !== item); });
  changing = true;
  try {
    return await closeDocument({
      beforeClose: async () => {
        if (!items.includes(item)) return false;
        const previous = items;
        $("library-groups").setAttribute("aria-busy", "true");
        try {
          items = items.filter((i) => i !== item);
          await syncPool();
          return true;
        } catch (e) {
          items = previous;
          throw e;
        } finally {
          $("library-groups").setAttribute("aria-busy", "false");
        }
      },
    });
  } catch (e) {
    render();
    await inform({ title: m("Library"), paragraphs: [String(e)] });
    return false;
  } finally {
    changing = false;
  }
}

function fileActions(row, item) {
  append(row, formatChip(item.path, item.name, item.source),
    button(m("Exclude"), () => { void excludeItem(item); }, m`Exclude ${item.name}`));
}

function showIncludesAfter(row) {
  const includes = shownIncludes.filter((entry) => !items.some((i) => i.path === entry.path && !i.builtin));
  row.after(...includes.map(includeRow));
}

function fileRow(item, kind) {
  const row = document.createElement(kind === "temporary" ? "div" : "li");
  row.className = "pool-row";
  row.dataset.path = item.path || "";
  if (kind === "temporary") row.classList.add("pool-temporary");
  const active = kind === "temporary" ? currentSource() === item.source : currentPath === item.path && !unitOf(currentSource());
  row.classList.toggle("current", active);
  if (active) row.setAttribute("aria-current", "true");
  const open = button(item.name, (e) => {
    navigate({ source: item.source }, { newWindow: e.shiftKey });
  }, item.path || item.name);
  open.className = "pool-open";
  setAttr(open, "aria-label", m`Open ${item.name}`);
  append(row, open);
  if (kind === "path") append(row, formatChip(item.path, item.name));
  if (kind === "builtin" || kind === "temporary" || kind === "external" || kind === "public") {
    append(row, span("pool-badge", kind === "temporary" ? m("temporary · not searched") : m("read only")));
  } else if (kind === "files") fileActions(row, item);
  return row;
}

function group(key, title, files, kind, pathInfo) {
  const el = document.createElement("section");
  el.className = "lib-group";
  el.dataset.group = key;
  const head = document.createElement("div");
  head.className = "lib-group-head";
  const list = document.createElement("ul");
  list.className = "pool-list";
  if (kind === "files") list.id = "pool-list";
  const toggle = button("", () => {
    const shown = !expanded.get(key);
    expanded.set(key, shown);
    toggle.setAttribute("aria-expanded", String(shown));
    list.hidden = !shown;
  }, title);
  toggle.className = "lib-toggle";
  toggle.setAttribute("aria-expanded", String(!!expanded.get(key)));
  append(toggle, span("chevron", ""));
  if (pathInfo) {
    const path = span("lib-path", title);
    setAttr(path, "title", title);
    append(toggle, span("lib-ordinal", `PATH ${pathInfo.index + 1}`), path);
    if (pathInfo.deep) append(toggle, span("lib-deep", m("with sub-folders")));
  } else append(toggle, span("lib-title", title));
  append(toggle, span("lib-count", String(files.length)));
  append(head, toggle);
  if (pathInfo) {
    const { index, all } = pathInfo;
    for (const [label, tooltip, delta] of [["↑", m("Move up in PATH"), -1], ["↓", m("Move down in PATH"), 1], ["×", m("Remove from PATH"), 0]]) {
      const act = button(label, () => update(async () => {
        const next = paths();
        if (delta) [next[index], next[index + delta]] = [next[index + delta], next[index]];
        else next.splice(index, 1);
        await save("search-paths", next);
        if (!delta) await saveDeepPaths(next);
      }, true), tooltip);
      act.className = "lib-act";
      act.disabled = delta !== 0 && (index + delta < 0 || index + delta >= all.length);
      append(head, act);
    }
  }
  list.hidden = !expanded.get(key);
  if (pathInfo && scanned.get(title)?.truncated) {
    const note = document.createElement("li");
    note.className = "lib-warning";
    setText(note, m`Only the first ${500} sub-folders are searched; add deeper folders as PATH entries of their own.`);
    append(list, note);
  }
  for (const item of files) {
    const row = kind === "manifests" ? manifestRow(item) : fileRow(item, kind);
    append(list, row);
    if (kind === "files" && row.classList.contains("current")) showIncludesAfter(row);
  }
  if (!files.length) {
    const empty = document.createElement("li");
    const error = pathInfo && scanned.get(title)?.error;
    empty.className = error ? "lib-warning" : "lib-empty";
    setText(empty, error || (kind === "path" ? m("No packages or netlists found.") : m("No files.")));
    append(list, empty);
  }
  append(el, head, list);
  return el;
}

function render() {
  const groups = $("library-groups");
  groups.replaceChildren();
  if (temporary) append(groups, fileRow(temporary, "temporary"));
  // Group by the source's actual binding. An independently added file can share a unit's path.
  const files = [];
  const current = unitOf(currentSource());
  const manifests = new Map();
  if (current) manifests.set(libraryKey(current.library), { library: current.library, current, opened: [] });
  for (const item of items) {
    if (item.builtin) continue;
    const unit = unitOf(item.source);
    if (!unit) { files.push(item); continue; }
    const key = libraryKey(unit.library);
    if (!manifests.has(key)) manifests.set(key, { library: unit.library, opened: [] });
    const group = manifests.get(key);
    if (group.library === unit.library) group.opened.push(item);
  }
  if (manifests.size) append(groups, group("manifests", m("Library manifests"), [...manifests.values()], "manifests"));
  append(groups, group("files", m("Files"), files, "files"));
  const deep = deepPaths();
  if (shell.pathPackages) paths().forEach((dir, index, all) => {
    const prefix = dir.replace(/\\/g, "/").replace(/\/$/, "") + "/";
    const files = (scanned.get(dir)?.files || []).map((path) => ({
      path, name: path.startsWith(prefix) ? path.slice(prefix.length) : path, source: pathItem(path).source,
    }));
    append(groups, group(`path:${dir}`, dir, files, "path", { index, all, deep: deep.has(dir) }));
  });
  // the public packages this build bundles, read only, searched after the PATH directories above
  if (bundledPackages.length) {
    // (read as a file of PATH is, by a shell that reads it itself: the local program's page)
    const files = bundledPackages.map((p) => ({ path: p.path, name: `${p.name} ${p.version}`,
      source: { ...(shell.pathItem?.(p.path)?.source ?? { path: p.path, name: p.path }), library: true, readonly: true } }));
    append(groups, group("public", m("Public packages (bundled)"), files, "public"));
  }
  if (external && shell.externalFile) {
    const root = `/${external.id}/`;
    const files = Object.keys(external.files).sort().map((path) => ({ path, name: path.slice(root.length), source: shell.externalFile(external, path) }));
    append(groups, group("external", m`From external manifest · ${external.id} · read only`, files, "external"));
  }
  append(groups, group("builtin", m("Built-in"), items.filter((i) => i.builtin), "builtin"));
  setText($("library-status"), libraryErrors.join("\n"));
}

export async function startPool() {
  showAutoInclude();
  // The core's formats, which a build is given only the choices of. The desktop lists them at once;
  // the web's core may take long to start, so the web does not wait: until a list comes (or the
  // first Document brings one), its choices go as they are, and the core checks them itself.
  const listing = shell.formats?.().then(setFormatList, () => {});
  if (shell.pathPackages) await listing;
  showIncludeStd();
  $("include-std").addEventListener("change", (e) => toggleIncludeStd(e.target.checked));
  $("auto-include").addEventListener("change", (e) => toggleAutoInclude(e.target.checked));
  // the public packages a desktop bundles (the local program's too), in a group of their own; none in the build without them
  if (shell.bundledPackages) bundledPackages = await shell.bundledPackages().then((info) => info.packages || [], () => []);
  if (shell.bundledFiles) {
    const bundled = await shell.bundledFiles();
    items = Object.entries(bundled).map(([path, text]) => ({ path, name: path.replace("<bundled>/", ""), builtin: true,
      source: { path, name: path, text: shell.coreInPage ? text : undefined, readonly: true } }));
  }
  $("include-file").addEventListener("click", () => includeFiles("file"));
  $("include-folder").addEventListener("click", () => includeFiles("folder"));
  $("include-library").hidden = !shell.includeLibrary;
  $("include-library").addEventListener("click", () => includeFiles("library"));
  $("add-path").hidden = !shell.pathPackages;
  // the desktop's settings file; a shell with no settings file says nothing of it, rather than "null"
  setText($("path-note"), shell.pathPackages ? (settingsPath ? m`Settings: ${settingsPath}` : "")
    : m("Browsers cannot search local directories. Include files or folders above; Library files remain until this tab closes."));
  $("add-path-subfolders").hidden = !shell.pathPackages;
  $("add-path").addEventListener("click", () => addPath(false));
  $("add-path-subfolders").addEventListener("click", () => addPath(true));
  shell.onInclude?.((added) => update(() => {
    if (!added.length) return false;
    addItems(added);
    setSidebar(true);
    setPane("files");
  }));
  window.addEventListener("library-shown", () => { if (!changing && !isLoading()) scanPaths().catch(console.error); });
  window.addEventListener("language-changed", () => { if ($("library-groups").querySelector(".lib-manifest")) render(); });
  window.addEventListener("settings-error", (event) => {
    setText($("path-note"), m`Settings could not be saved: ${event.detail}`);
  });
  window.addEventListener("public-package-status", event => {
    const note = document.getElementById("public-package-status");
    setText(note, event.detail);
    note.hidden = !event.detail;
  });
  if (shell.publicPackages) {
    const note = span("lib-note", "");
    note.id = "public-package-status";
    note.hidden = true;
    $("library-groups").before(note);
    shell.publicPackages().catch(() => {});
  }
  render();
  // The desktop's PATH must be scanned before the first build. The web has no PATH, and its index
  // waits for the core, as every build waits for the index itself (shell.setPool): startup need not.
  const scanning = scanPaths();
  if (shell.pathPackages) await scanning;
  else scanning.catch((e) => console.error(e));
}

export const poolSnapshot = () => items.filter((i) => !i.builtin);
/** The desktop's PATH directories in their order: each with whether its sub-folders are searched, and its files. */
export const pathGroups = () => shell.pathPackages
  ? paths().map((dir) => ({ dir, subfolders: deepPaths().has(dir), files: (scanned.get(dir)?.files || []).slice() }))
  : [];

/**
 * Put a project's files in the Library in place of its Files (project.js), with the formats chosen
 * for some of them and its settings, before its entry is opened: nothing is built here. False when
 * the Library is busy.
 */
export async function setProjectFiles(added, formats = {}, settings = {}, source = null) {
  if (changing) return false;
  changing = true;
  try {
    items = items.filter((i) => i.builtin);
    temporary = null;
    external = null;
    addItems(added);
    // the project's own formats win over choices kept for these files, for this page: the settings keep the user's
    for (const [path, name] of Object.entries(formats)) await chooseFormat(filePath(path), name, { session: true, source });
    if (typeof settings.autoInclude === "boolean" && settings.autoInclude !== (load("auto-include", true) === true)) {
      await save("auto-include", settings.autoInclude);
      showAutoInclude();
    }
    await syncPool();
    render();
    return true;
  } finally {
    changing = false;
  }
}
/** Export includes every built-in, even unused packages, and the clipboard's separate slot. */
export const librarySnapshot = () => ({ items: indexedItems(), temporary: temporary?.source || null });
/** Full Library snapshot preserving distinct workspaces, units and comment owners for project export. */
export const projectSnapshot = () => ({
  chosenFormat: snapshotFormats(currentSource(), items),
  items: items.map((item) => {
    const owner = shell.commentOwner?.(item.source);
    return owner ? { ...item, owner } : item;
  }),
  temporary: temporary?.source || null,
});
export async function restorePool(pool) {
  addItems(pool);
  await syncPool();
  render();
}
