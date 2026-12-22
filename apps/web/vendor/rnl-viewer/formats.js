// The parse format of each file (spice, spectre, ...): the one the user chose in the Library, by the
// file's path as the core names it (Document.path joined with SourceFile.path, source-path.js), and
// for the files without a choice the core's own default (SourceFile.default_format). The formats
// themselves are the core's list (Document.formats), which the page never writes out itself. Nor
// does the page tell a format by a suffix: the core detects it from the file's text too
// (`shell.detectFormat`), so that a `.rnl` file holding a netlist is a netlist.
import { currentSource } from "./open.js";
import { entrySource } from "./visit-source.js";
import { shell } from "./shell.js";
import { m } from "./i18n.js";
import { load, save } from "./util.js";

const KEY = "file-formats";
// the formats of the last Document, in the core's order: { name, title, extensions, fallback }
let list = [];
// choices kept only while the page is open: files a web page reads without a stable address
const session = new Map();
// A format picked for an uploaded file follows its collection, like the inferred default.
const collectionChoices = new WeakMap();

// A loose Include has its own Files row. Once confirmed, it and the
// netlist's comment bar must consult the same live choice, in both directions.
// A proposed pair alone is not enough: the owner must hold this exact reader.
export function formatSource(source) {
  const entry = entrySource(source);
  const owner = shell?.commentOwner?.(entry);
  const reader = entry?.files?.get?.(entry.path);
  return reader && owner?.files?.get(entry.path) === reader ? owner : entry;
}

function choices(path, source = currentSource()) {
  const files = formatSource(source)?.files;
  if (!files?.has?.(path)) return session;
  if (!collectionChoices.has(files)) collectionChoices.set(files, new Map());
  return collectionChoices.get(files);
}

// A loose Include can have a choice before discovery associates it with a netlist.
// Its choice travels with that reader and expires when the loan ends.
export function borrowedFormat(path, files, row, restored) {
  const k = key(path);
  const previous = collectionChoices.get(row);
  const name = restored ?? previous?.get(k);
  // Move a pre-association choice. Leaving it in the row would resurrect
  // it when Exclude detaches the owner from an open comment file.
  previous?.delete(k);
  if (!name) collectionChoices.get(files)?.delete(k);
  else choices(path, { files }).set(k, name);
}

/** The key a file's choice is kept by: the shell's (case folded on a desktop that ignores case), or the path. */
const key = (path) => shell.formatKey?.(path) ?? path;

function stored() {
  const value = load(KEY, {});
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/** Adopt the formats a Document lists, which the menus offer and the requests are filtered by. */
export function setFormatList(formats) {
  if (Array.isArray(formats) && formats.length) list = formats.filter((f) => typeof f?.name === "string");
}

export const formatList = () => list;

/** The format named `name`, from the list; undefined for a name the core does not offer. */
export const formatInfo = (name) => list.find((f) => f.name === name);

/**
 * Whether `file`, a file of the Document, is shown as plain text: the core says it is no netlist, its
 * format being text, which it gives a file of a hardware description language, such as Verilog-A, that
 * has none set, and a file the user set to Text. The core keeps it as text and reads none of it; what
 * the user chose, a file of that suffix read as SPICE, is a netlist again.
 */
export const isPlainFile = (file) => file.format === TEXT;

// the names of the formats are no words to translate, but "text" and "RNL package" are
const TEXT = "text";
const RNL = "rnl";
const TITLES = new Map([[TEXT, m("Text")], [RNL, m("RNL package")]]);

/** The title of the format named `name` as the menus show it: the core's, or the translation of the word it is. */
export function formatTitle(name) {
  return TITLES.get(name) ?? formatInfo(name)?.title ?? name;
}

/**
 * The user's choice for the file at `path`, or undefined when it reads by default; `url`, the file's
 * address when it has one, finds a choice kept by it while the file is not in the document shown.
 */
export function chosenFormat(path, url = null, source = currentSource()) {
  return explicitFormat(path, url, choices(path, source), stored());
}

function explicitFormat(path, url, selected, settings) {
  for (const k of url ? [key(path), url] : [key(path)]) {
    const name = selected?.get(k) ?? settings[k];
    if (typeof name === "string") return name;
  }
  return undefined;
}

/** Freeze choices and reader ownership before any asynchronous project reads.
 * A row and its owner can share a path with another collection in this export. */
export function snapshotFormats(source, items) {
  const settings = stored();
  const shared = new Map(session);
  const collections = new Map();
  const rows = new Map();
  function capture(input) {
    const entry = entrySource(input);
    const files = formatSource(entry)?.files;
    if (!files) return;
    if (!collections.has(files)) collections.set(files, new Map(collectionChoices.get(files)));
    rows.set(entry, collections.get(files));
  }
  capture(source);
  for (const item of items) {
    capture(item.source);
    capture(item.owner);
  }
  return (path, url, input) => {
    const entry = entrySource(input);
    const selected = rows.get(entry) ?? collections.get(entry?.files) ?? shared;
    return explicitFormat(path, url, selected, settings);
  };
}

// the formats the page gives some files by default, under the user's choices, by path: a comment file's is its netlist's
// (comment-files.js)
let defaults = () => ({});

/** Give the files of `give()`, `{ path: format }`, those formats by default, where the user chose none. */
export function setDefaultFormats(give) {
  defaults = give;
}

/**
 * The choices to give a build, `{ path: format }`, over the page's defaults (`setDefaultFormats`). Names that the core's
 * list does not have, such as one kept by a newer viewer, are left out, so that a stale choice reads by default instead
 * of failing the build; before any list is known every choice goes, as the core checks them itself.
 */
export function fileFormats(source = currentSource(), sources = [], poolPath = (path) => path) {
  source = formatSource(source);
  const all = {};
  for (const [path, name] of Object.entries(defaults(source))) all[key(path)] = name;
  const settings = stored();
  Object.assign(all, settings);
  for (const [k, name] of session) all[k] = name;
  for (const [k, name] of collectionChoices.get(source?.files) ?? []) all[k] = name;
  // A source-relative file and a pool file can have the same path but
  // different readers. Apply the pool choice only to its actual build key.
  for (const [path, row] of sources) {
    const target = poolPath(path);
    if (target === source?.path || Object.hasOwn(source?.snapshot ?? {}, target)) continue;
    const name = explicitFormat(path, row?.url, choices(path, row), settings);
    if (name) all[target] = name;
    else if (target === path && source?.files?.has?.(path) && formatSource(row)?.files !== source.files) delete all[target];
  }
  const known = new Set(list.map((f) => f.name));
  return Object.fromEntries(Object.entries(all).filter(([, name]) => typeof name === "string" && (!known.size || known.has(name))));
}

/** Restore an explicit choice in the receiving window, without touching settings. */
export function restoreFormat(source, path, name) {
  if (name) choices(path, source).set(key(path), name);
}

/**
 * Choose the format of the file at `path`, or with null its default again. The choice is kept in the
 * settings when the shell can name the file again later (`shell.keepsFormat`), else for this page only;
 * `{ session: true }` keeps it for this page only, as a project's formats are (project.js).
 */
export async function chooseFormat(path, name, { session: only = false, source = only ? null : currentSource() } = {}) {
  const k = key(path);
  const selected = choices(path, source);
  selected.delete(k);
  if (only || selected !== session) {
    if (name) selected.set(k, name);
    return;
  }
  const kept = shell.keepsFormat ? shell.keepsFormat(path) : true;
  const next = stored();
  if (name && kept) next[k] = name;
  else delete next[k];
  if (name && !kept) selected.set(k, name);
  await save(KEY, next);
}
