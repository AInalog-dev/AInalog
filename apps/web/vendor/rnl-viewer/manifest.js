// A copy of bindings/runtime-wasm/js/manifest.js: do not change it here; change that file and copy it here.
// A manifest (format 1) read into what a build of the core takes: the texts of its files by workspace
// path, its pool in the manifest's order, the format chosen for some files, its entry and its level.
// One format serves three uses, and this one module reads and writes it for the web viewer, the
// desktop viewer and tools in Node, such as the RNL gallery's thumbnails, so that all of them draw
// the same Document:
//
// - an external manifest (`?manifest=`), such as the gallery writes: its files under `base`, at a
//   commit of a public repository;
// - a project, `rnl-project.json` in a ZIP archive with its files (Download or Save Project);
// - a manifest of links (Download Manifest): each file at an address of its own, `url`.
//
// A library read in place is a manifest of format 2 (checkLibrary): its units are read where they
// are, by the viewer, so this module only checks what the manifest says of them.
//
// Each file is taken from its `url`, or from the archive the manifest is in, or from `base` joined
// with its path, and its bytes are checked against their SHA-256 and size before they are decoded.
// In an archive the archive's copy wins over the `url`, which then only says where the file was from. A
// file's `member` is its name in the archive when that is not its path, which an archive's portable names
// may escape (a project's `gain%20.inc`, which its netlist includes by that path, is `gain%2520.inc` there).
//
// The module imports nothing, so that the desktop viewer, which has no WebAssembly core, can use it:
// apps/viewer-ui/manifest.js is a copy of it, which a test keeps the same.

/** Text as `rnl` reads a file: UTF-8, without a byte order mark, or else Latin-1 (client.js decodeText). */
function decodeText(bytes) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch {
    let text = "";
    for (let k = 0; k < bytes.length; k += 0x8000) text += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
    return text;
  }
}

/** The manifest format this module reads and writes. */
export const MANIFEST_FORMAT = 1;
/** The name of a project's manifest in its archive. */
export const PROJECT_MANIFEST = "rnl-project.json";
/**
 * At most this many files, this many bytes in one file and this many in all, as the gallery's CI
 * allows, for the files a manifest fetches; a project's archive holds its files, which may be a
 * model library's: at most `projectFiles` files and `projectBytes` bytes.
 */
export const MANIFEST_LIMITS = Object.freeze({
  files: 300, fileBytes: 2 * 1024 * 1024, bytes: 20 * 1024 * 1024, projectFiles: 5000, projectBytes: 1024 * 1024 * 1024,
});
const ID = /^[A-Za-z0-9_.-]{1,64}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const COLOUR = /^#[0-9a-f]{6}$/i;
const BOOLEAN_DISPLAY = new Set([
  "names", "roles", "usages", "currents", "origins", "flylines",
  "net-labels", "layout", "skeleton-parts", "skeleton-wires",
]);

/**
 * The display settings a manifest proposes, as a viewer offers them to apply (`display`): the view
 * of its level, `{ fit: true }` or `{ center: [x, y], scale }` in the drawing's units and pixels per
 * unit; the `background`, "light" or "dark"; `colors`, by the viewer's names, each "#RRGGBB", in
 * either case, as the manifest writes it; whether `names`, `roles`, `usages`, `currents`, `origins`,
 * `flylines`, `net-labels`, `layout`, `skeleton-parts` and `skeleton-wires` are shown; and the
 * `grid`, "none", "dots" or "lines". One of these of
 * another shape is left out of `display`; one this module does not know is kept in it as it is, for
 * a newer viewer and so that writing the manifest again loses nothing, and no viewer applies it.
 * `ignored` names both, what this viewer will not apply, so that it can say so and a manifest
 * written for a newer viewer still opens.
 */
function displaySettings(display) {
  const out = {}, ignored = [];
  if (display === undefined) return { display: out, ignored };
  if (!display || typeof display !== "object" || Array.isArray(display)) return { display: out, ignored: ["display"] };
  const finite = (n) => typeof n === "number" && Number.isFinite(n);
  for (const [key, value] of Object.entries(display)) {
    let ok = false;
    if (key === "view") {
      if (value?.fit === true) { out.view = { fit: true }; ok = true; }
      else if (Array.isArray(value?.center) && value.center.length === 2 && value.center.every(finite) && finite(value.scale) && value.scale > 0) {
        out.view = { center: [value.center[0], value.center[1]], scale: value.scale };
        ok = true;
      }
    } else if (key === "background") {
      if (value === "light" || value === "dark") { out.background = value; ok = true; }
    } else if (key === "colors") {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const colors = Object.entries(value).filter(([, c]) => typeof c === "string" && COLOUR.test(c));
        for (const [name] of Object.entries(value)) if (!colors.some(([n]) => n === name)) ignored.push(`colors.${name}`);
        if (colors.length) out.colors = Object.fromEntries(colors);
        ok = true;
      }
    } else if (BOOLEAN_DISPLAY.has(key)) {
      if (typeof value === "boolean") { out[key] = value; ok = true; }
    } else if (key === "grid") {
      if (["none", "dots", "lines"].includes(value)) { out.grid = value; ok = true; }
    } else {
      out[key] = value;
    }
    if (!ok) ignored.push(key);
  }
  return { display: out, ignored };
}

/** What is wrong with a manifest or one of its files; `file` names that file when there is one. */
export class ManifestError extends Error {
  constructor(message, file = null) {
    super(message);
    this.name = "ManifestError";
    this.file = file;
  }
}

/** A relative path inside the manifest's files: no `..`, no root, no empty part, no backslash. */
function relativePath(path, what) {
  if (typeof path !== "string" || !path || path.includes("\\") || path.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(path)) {
    throw new ManifestError(`${what} is not a relative path: ${JSON.stringify(path)}`, typeof path === "string" ? path : null);
  }
  if (path.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new ManifestError(`${what} must be a relative path within the manifest without empty segments: ${JSON.stringify(path)}`, path);
  }
  return path;
}

/**
 * An https address, or an http one on this computer, as a page in development has: every file is
 * checked against its SHA-256 and size, wherever it is fetched from.
 */
function address(url) {
  try {
    const parsed = new URL(url);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) || parsed.hostname.endsWith(".localhost");
    return parsed.protocol === "https:" || (parsed.protocol === "http:" && local);
  } catch {
    return false;
  }
}

/**
 * `url` when it is an https address, which a page may link: the only addresses a manifest's author and source link to;
 * null for anything else, such as a javascript: or data: address.
 */
export function webLink(url) {
  if (typeof url !== "string") return null;
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** The source a manifest gives, its url kept only when it is an https address (`webLink`); null for none. */
function sourceOf(source) {
  if (!source || typeof source !== "object" || Array.isArray(source)) return null;
  const { url, ...rest } = source;
  const link = webLink(url);
  return link ? { ...rest, url: link } : rest;
}

/** The id a manifest without one gets: its entry's name, without the extension, in the id's letters. */
function defaultId(entry) {
  const name = String(entry ?? "").split("/").pop().replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "");
  return name.slice(0, 64) || "project";
}

/**
 * Check a manifest and give it in the form the rest of this module reads. `archive` says that it was
 * read from a project's archive, whose files are in the archive: they need no address then. `limits`
 * replaces some of MANIFEST_LIMITS, as a caller that holds less needs: a web page's WebAssembly core
 * holds a project's texts several times over, so it opens smaller projects than the desktop does.
 */
export function checkManifest(manifest, { archive = false, limits = {} } = {}) {
  const limit = { ...MANIFEST_LIMITS, ...limits };
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new ManifestError("The manifest is not a JSON object.");
  if (typeof manifest.format !== "number") throw new ManifestError("The manifest has no format.");
  if (manifest.format > MANIFEST_FORMAT) {
    throw new ManifestError(`The manifest is of format ${manifest.format}, newer than this viewer reads (${MANIFEST_FORMAT}): update the viewer.`);
  }
  if (manifest.format !== MANIFEST_FORMAT) throw new ManifestError(`The manifest's format ${manifest.format} is not one this viewer reads.`);
  const { base, entry, level } = manifest;
  const id = manifest.id ?? defaultId(entry);
  if (typeof id !== "string" || !ID.test(id) || id === "." || id === "..") {
    throw new ManifestError(`The manifest's id must be 1 to 64 letters, digits, '-', '_' or '.': ${JSON.stringify(id)}`);
  }
  if (base !== undefined && (typeof base !== "string" || !address(base) || !base.endsWith("/"))) {
    throw new ManifestError(`The manifest's base must be the https address of a directory, ending in '/': ${JSON.stringify(base)}`);
  }
  if (!Array.isArray(manifest.files) || !manifest.files.length) throw new ManifestError("The manifest lists no files.");
  const most = archive ? limit.projectFiles : limit.files;
  if (manifest.files.length > most) throw new ManifestError(`The manifest lists ${manifest.files.length} files, more than ${most}.`);
  const files = manifest.files.map((file) => {
    const path = relativePath(file?.path, "A file's path");
    if (typeof file.sha256 !== "string" || !SHA256.test(file.sha256.toLowerCase())) throw new ManifestError(`${path} has no SHA-256.`, path);
    if (!Number.isSafeInteger(file.size) || file.size < 0) throw new ManifestError(`${path} has no size.`, path);
    if (!archive && file.size > limit.fileBytes) throw new ManifestError(`${path} has ${file.size} bytes, more than ${limit.fileBytes}.`, path);
    if (file.url !== undefined && (typeof file.url !== "string" || !address(file.url))) {
      throw new ManifestError(`${path} has a url that is not an https address: ${JSON.stringify(file.url)}`, path);
    }
    if (!archive && file.url === undefined && base === undefined) throw new ManifestError(`Entry ${path} has no "url" field and the manifest has no "base" URL.`, path);
    const member = file.member === undefined ? undefined : relativePath(file.member, `The name in the archive of ${path}`);
    return { path, sha256: file.sha256.toLowerCase(), size: file.size, ...(file.url !== undefined && { url: file.url }), ...(member !== undefined && { member }) };
  });
  const listed = new Set(files.map((file) => file.path));
  if (listed.size !== files.length) throw new ManifestError("The manifest lists a file twice.");
  if (new Set(files.map((file) => file.member ?? file.path)).size !== files.length) throw new ManifestError("The manifest names a file of the archive twice.");
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  const total = archive ? limit.projectBytes : limit.bytes;
  if (bytes > total) throw new ManifestError(`The manifest's files hold ${bytes} bytes, more than ${total}.`);
  const entryPath = relativePath(entry, "The entry");
  if (!listed.has(entryPath)) throw new ManifestError(`The entry ${entryPath} is not among the manifest's files.`, entryPath);
  if (manifest.pool !== undefined && !Array.isArray(manifest.pool)) throw new ManifestError("The manifest's pool is not a list.");
  const pool = (manifest.pool ?? []).map((path) => {
    const file = relativePath(path, "A path of the pool");
    if (!listed.has(file)) throw new ManifestError(`The pool's ${file} is not among the manifest's files.`, file);
    return file;
  });
  if (new Set(pool).size !== pool.length) throw new ManifestError("The manifest's pool lists a file twice.");
  const formats = manifest.formats ?? {};
  if (!formats || typeof formats !== "object" || Array.isArray(formats)) throw new ManifestError("The manifest's formats are not an object.");
  for (const [path, name] of Object.entries(formats)) {
    if (!listed.has(relativePath(path, "A path of the formats"))) throw new ManifestError(`The format of ${path} is given, but it is not among the manifest's files.`, path);
    // the core knows the formats: a name it does not offer is for the caller to leave out (formats.js)
    if (typeof name !== "string" || !name) throw new ManifestError(`The format of ${path} is not a format's name: ${JSON.stringify(name)}`, path);
  }
  if (manifest.paths !== undefined && !Array.isArray(manifest.paths)) throw new ManifestError("The manifest's paths are not a list.");
  const paths = (manifest.paths ?? []).map((dir) => ({ path: relativePath(dir?.path, "A search path"), subfolders: dir.subfolders === true }));
  const settings = manifest.settings ?? {};
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new ManifestError("The manifest's settings are not an object.");
  if (settings.autoInclude !== undefined && typeof settings.autoInclude !== "boolean") throw new ManifestError("The manifest's autoInclude is not true or false.");
  if (level !== undefined && typeof level !== "string") throw new ManifestError("The manifest's level is not a name.");
  // the file the level is written in, when it is not the entry: read in the context of the entry (a manifest without it
  // means the entry)
  const file = manifest.file === undefined ? null : relativePath(manifest.file, "The file shown");
  if (file !== null && !listed.has(file)) throw new ManifestError(`The file shown ${file} is not among the manifest's files.`, file);
  const { display, ignored } = displaySettings(manifest.display);
  return { ...manifest, id, base, entry: entryPath, level: level ?? null, file, files, pool, formats: { ...formats }, paths, settings: { ...settings },
    display, displayIgnored: ignored };
}

/** The format of a library read in place, which checkLibrary checks (apps/web/README.md, "Libraries read in place"). */
export const LIBRARY_FORMAT = 2;
/** At most this many units in a library and this many names bound by their `uses` in all, and ids this long. */
export const LIBRARY_LIMITS = Object.freeze({ units: 10000, bindings: 100000, idLength: 256 });

/**
 * A path of a library read in place, relative to what `what` says it is: no root, no address, no backslash,
 * no empty or `.` part, and nothing hidden (a part that starts with a dot). With `up`, it may start with `..`
 * parts, to name a folder outside the manifest's, such as another library's; nowhere else. Where such a path
 * leads, through links too, is for the viewer that reads the files to check.
 */
function libraryPath(path, what, { up = false } = {}) {
  if (typeof path !== "string" || !path || path.includes("\\") || path.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(path)) {
    throw new ManifestError(`${what} is not a relative path: ${JSON.stringify(path)}`, typeof path === "string" ? path : null);
  }
  const parts = path.split("/");
  const ups = up ? parts.findIndex((part) => part !== "..") : 0;
  if (ups === -1) throw new ManifestError(`${what} names no folder below the one it goes up to: ${JSON.stringify(path)}`, path);
  for (const part of parts.slice(ups)) {
    if (part === "" || part === "." || part === "..") {
      throw new ManifestError(`${what} must be a relative path without empty, '.' or ${up ? "inner " : ""}'..' parts: ${JSON.stringify(path)}`, path);
    }
    if (part.startsWith(".")) throw new ManifestError(`${what} names something hidden, ${JSON.stringify(part)}: ${JSON.stringify(path)}`, path);
  }
  return path;
}

/** A list of strings, each as `each` gives it, no two the same; none when absent. */
function stringList(list, what, each = (s) => s) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new ManifestError(`${what} is not a list.`);
  const out = list.map((s) => {
    if (typeof s !== "string" || !s) throw new ManifestError(`${what} holds something that is not a name: ${JSON.stringify(s)}`);
    return each(s);
  });
  if (new Set(out).size !== out.length) throw new ManifestError(`${what} names something twice.`);
  return out;
}

/** The ids of a cycle of `uses`, the first again at the end, or null: `next(id)` gives the units a unit uses. */
function cycleOf(ids, next) {
  const state = new Map(); // 1: on the path being followed; 2: done, no cycle through it
  for (const start of ids) {
    if (state.has(start)) continue;
    const path = [start], todo = [next(start)[Symbol.iterator]()];
    state.set(start, 1);
    while (path.length) {
      const step = todo.at(-1).next();
      if (step.done) {
        state.set(path.pop(), 2);
        todo.pop();
        continue;
      }
      const id = step.value;
      if (state.get(id) === 1) return [...path.slice(path.indexOf(id)), id];
      if (state.has(id)) continue;
      state.set(id, 1);
      path.push(id);
      todo.push(next(id)[Symbol.iterator]());
    }
  }
  return null;
}

/**
 * Check a library read in place, a manifest of format 2 with `units`, and give it in the form a viewer reads:
 * `units` in the manifest's order, each with its `id`, `dir`, `entry` (relative to `dir`), `definitions`, `symbol`
 * and `label` (or null), and `uses`, a list of `{ name, unit, definition }`; `entries`, the ids of the units
 * offered to open; `leaves`; `packageDirs` and `searchPaths`, in their order. Every unit, definition and name
 * bound is checked here, and the `uses` may not come back to a unit; the files themselves are read by the
 * viewer, which checks where each path leads. `limits` replaces some of LIBRARY_LIMITS.
 */
export function checkLibrary(manifest, { limits = {} } = {}) {
  const limit = { ...LIBRARY_LIMITS, ...limits };
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new ManifestError("The manifest is not a JSON object.");
  if (manifest.format !== LIBRARY_FORMAT) throw new ManifestError(`A library is a manifest of format ${LIBRARY_FORMAT}, not ${JSON.stringify(manifest.format)}.`);
  const given = manifest.units;
  if (!given || typeof given !== "object" || Array.isArray(given)) throw new ManifestError("The manifest has no units.");
  const listed = Object.entries(given);
  if (!listed.length) throw new ManifestError("The manifest has no units.");
  if (listed.length > limit.units) throw new ManifestError(`The manifest has ${listed.length} units, more than ${limit.units}.`);
  const units = listed.map(([id, unit]) => {
    const name = JSON.stringify(id);
    if (!id || id.length > limit.idLength) throw new ManifestError(`A unit's id must be 1 to ${limit.idLength} characters: ${name}`);
    if (!unit || typeof unit !== "object" || Array.isArray(unit)) throw new ManifestError(`The unit ${name} is not an object.`);
    const dir = libraryPath(unit.dir, `The folder of the unit ${name}`, { up: true });
    const entry = libraryPath(unit.entry, `The entry of the unit ${name}`);
    const definitions = stringList(unit.definitions, `The definitions of the unit ${name}`);
    const symbol = unit.symbol === undefined ? null : libraryPath(unit.symbol, `The symbol of the unit ${name}`, { up: true });
    if (unit.label !== undefined && typeof unit.label !== "string") throw new ManifestError(`The label of the unit ${name} is not text.`);
    if (unit.uses !== undefined && (!unit.uses || typeof unit.uses !== "object" || Array.isArray(unit.uses))) {
      throw new ManifestError(`The uses of the unit ${name} are not an object.`);
    }
    return { id, dir, entry, definitions, symbol, label: unit.label ?? null, given: Object.entries(unit.uses ?? {}) };
  });
  const byId = new Map(units.map((unit) => [unit.id, unit]));
  const bindings = units.reduce((sum, unit) => sum + unit.given.length, 0);
  if (bindings > limit.bindings) throw new ManifestError(`The units' uses bind ${bindings} names, more than ${limit.bindings}.`);
  for (const unit of units) {
    unit.uses = unit.given.map(([name, to]) => {
      const where = `The name ${JSON.stringify(name)} of the unit ${JSON.stringify(unit.id)}`;
      if (!name) throw new ManifestError(`The unit ${JSON.stringify(unit.id)} binds an empty name.`);
      const short = typeof to === "string";
      if (!short && (!to || typeof to !== "object" || Array.isArray(to) || typeof to.unit !== "string" || typeof to.definition !== "string")) {
        throw new ManifestError(`${where} is bound to neither a unit's id nor { unit, definition }.`);
      }
      const target = byId.get(short ? to : to.unit);
      if (!target) throw new ManifestError(`${where} is bound to the unit ${JSON.stringify(short ? to : to.unit)}, which the manifest has not.`);
      if (short && target.definitions.length !== 1) {
        throw new ManifestError(`${where} is bound to the unit ${JSON.stringify(target.id)}, which has ${target.definitions.length} definitions: name one, { unit, definition }.`);
      }
      const definition = short ? target.definitions[0] : to.definition;
      if (!target.definitions.includes(definition)) {
        throw new ManifestError(`${where} is bound to ${JSON.stringify(definition)} of the unit ${JSON.stringify(target.id)}, which does not define it.`);
      }
      return { name, unit: target.id, definition };
    });
    delete unit.given;
  }
  const cycle = cycleOf(units.map((unit) => unit.id), (id) => byId.get(id).uses.map((use) => use.unit));
  if (cycle) throw new ManifestError(`The units' uses come back to a unit: ${cycle.map((id) => JSON.stringify(id)).join(" → ")}.`);
  const entries = stringList(manifest.entries, "The manifest's entries", (id) => {
    if (!byId.has(id)) throw new ManifestError(`The entry ${JSON.stringify(id)} is not one of the manifest's units.`);
    return id;
  });
  if (!entries.length) throw new ManifestError("The manifest lists no entries.");
  const leaves = stringList(manifest.leaves, "The manifest's leaves");
  const packageDirs = stringList(manifest.packageDirs, "The manifest's packageDirs", (dir) => libraryPath(dir, "A folder of packages", { up: true }));
  const searchPaths = stringList(manifest.searchPaths, "The manifest's searchPaths", (dir) => libraryPath(dir, "A search path", { up: true }));
  if (manifest.level !== undefined && typeof manifest.level !== "string") throw new ManifestError("The manifest's level is not a name.");
  const { display, ignored } = displaySettings(manifest.display);
  return { ...manifest, units, entries, leaves, packageDirs, searchPaths, level: manifest.level ?? null, display, displayIgnored: ignored };
}

async function sha256Hex(bytes) {
  // browsers and Node 19+ have WebCrypto as a global; Node 18 has it as node:crypto's webcrypto
  const crypto = globalThis.crypto?.subtle ? globalThis.crypto : (await import("node:crypto")).webcrypto;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** `bytes`, checked against `sha256` and `size`; `name` is what an error names. */
async function checked(bytes, { sha256, size, name }) {
  if (bytes.length !== size) throw new ManifestError(`${name} has ${bytes.length} bytes, not the ${size} the manifest lists.`, name);
  if ((await sha256Hex(bytes)) !== sha256) throw new ManifestError(`${name} does not match the SHA-256 the manifest lists.`, name);
  return bytes;
}

/** The bytes at `url`; `name` is what an error names. */
async function fetched(fetch, url, { name, signal }) {
  let response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ManifestError(`${name} could not be fetched: ${error.message || error}`, name);
  }
  if (!response.ok) throw new ManifestError(`${name} could not be fetched: ${response.status} ${response.statusText || ""}`.trim(), name);
  return new Uint8Array(await response.arrayBuffer());
}

/** Run `work` on each item, at most `limit` at a time, in the order given. */
async function inParallel(items, limit, work) {
  const out = new Array(items.length);
  let next = 0;
  const runner = async () => {
    while (next < items.length) {
      const at = next++;
      out[at] = await work(items[at], at);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runner));
  return out;
}

/**
 * Read the files of a manifest already parsed, `json`. Each file comes from `readFile(path)` when it
 * is given (the manifest is in a project's archive; it gives the bytes, or null for a file the archive
 * lacks), else from its `url`, else from `base` joined with its path, with `fetch`, the global one by
 * default. `onProgress(done, total)` follows the files read; `signal` stops it; `root` is the
 * workspace directory of the files, `/<id>/` by default; `limits`, as checkManifest takes them. The
 * result's paths are under `root`:
 * - `files`: the text of every file, by path, decoded after its bytes were checked; `bytes`: the bytes;
 *   `urls`: the address of each, its `url` or `base` joined with its path, or null for neither;
 * - `pool`: the manifest's pool, in its order, where a bare include and a package by name are
 *   looked for;
 * - `formats`: the format chosen for some files, `{ path: name }`, as a build takes them;
 * - `entry`: the path to open; `level`: the level to show, a subcircuit's name or "(top)", or null;
 *   `file`: the file that level is written in, when it is not the entry, read in the context of the entry, or null;
 * - `paths`: the search paths it records, `[{ path, subfolders }]`; `settings`;
 * - `display`: the display settings it proposes (displaySettings), which a viewer asks before it
 *   applies, and `displayIgnored`, the names of those it will not apply, of another shape (left out of
 *   `display`) or unknown (kept in it); and the manifest's `id`, `title`,
 *   `description`, `author`, `source` and `license` as it gives them.
 * Rejects with a ManifestError that names the file, when a file is the trouble.
 */
export async function loadManifest(json, { fetch = globalThis.fetch, readFile, onProgress, signal, concurrency = 6, root, limits } = {}) {
  const manifest = checkManifest(json, { archive: !!readFile, limits });
  root ??= `/${manifest.id}/`;
  const total = manifest.files.length;
  let done = 0;
  onProgress?.(done, total);
  // in the order of the manifest, whatever order the reads end in
  const files = {}, bytes = {}, urls = {};
  // the first file that fails stops the reads still running, as the caller's signal does
  const stop = new AbortController();
  const stopAll = () => stop.abort(signal?.reason);
  signal?.addEventListener("abort", stopAll, { once: true });
  try {
    const read = await inParallel(manifest.files, concurrency, async (file) => {
      if (stop.signal.aborted) return null;
      let data;
      const url = file.url ?? (manifest.base === undefined ? null : new URL(file.path, manifest.base).href);
      if (readFile) {
        data = await readFile(file.member ?? file.path);
        if (data == null) throw new ManifestError(`${file.member ?? file.path} is not in the archive.`, file.path);
      } else {
        data = await fetched(fetch, url, { name: file.path, signal: stop.signal });
      }
      await checked(data, { ...file, name: file.path });
      onProgress?.(++done, total);
      return { url, data };
    });
    // stopped by the caller between two reads: the files not read are not given as if there were none
    if (stop.signal.aborted) throw stop.signal.reason;
    manifest.files.forEach((file, at) => {
      const path = root + file.path;
      urls[path] = read[at].url;
      bytes[path] = read[at].data;
      files[path] = decodeText(read[at].data);
    });
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error;
    if (!stop.signal.aborted) stop.abort();
    throw error;
  } finally {
    signal?.removeEventListener("abort", stopAll);
  }
  return {
    id: manifest.id,
    title: manifest.title ?? null,
    description: manifest.description ?? null,
    author: manifest.author ?? null,
    source: sourceOf(manifest.source),
    license: manifest.license ?? null,
    entry: root + manifest.entry,
    level: manifest.level,
    file: manifest.file === null ? null : root + manifest.file,
    files,
    bytes,
    urls,
    pool: manifest.pool.map((path) => root + path),
    formats: Object.fromEntries(Object.entries(manifest.formats).map(([path, name]) => [root + path, name])),
    paths: manifest.paths.map((dir) => ({ path: root + dir.path, subfolders: dir.subfolders })),
    settings: manifest.settings,
    display: manifest.display,
    displayIgnored: manifest.displayIgnored,
  };
}

/**
 * Read the manifest at `url` and its files, as loadManifest does (without `readFile`): a design of
 * the gallery, or a manifest of links.
 */
export async function readManifest(url, options = {}) {
  const { fetch = globalThis.fetch, signal } = options;
  let response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ManifestError(`The manifest could not be fetched: ${error.message || error}`);
  }
  if (!response.ok) throw new ManifestError(`The manifest could not be fetched: ${response.status} ${response.statusText || ""}`.trim());
  let parsed;
  try {
    parsed = JSON.parse(await response.text());
  } catch {
    throw new ManifestError("The manifest is not JSON.");
  }
  return loadManifest(parsed, { ...options, readFile: undefined });
}

/**
 * Write the manifest of `files`, `[{ path, bytes, url? }]`, each path relative: their SHA-256 and
 * sizes, with `entry`, `pool`, `formats`, `level`, `file` (the file of the level, when it is not the entry), `paths`,
 * `settings` and, for a design, `id`,
 * `title` and the rest as given. `archive` says the files go in the archive with it (a project);
 * else each needs a `url` or the manifest a `base` (a manifest of links). What it gives is checked
 * as a reader checks it, so a manifest this writes is one it reads.
 */
export async function writeManifest({ files, entry, pool = [], formats = {}, level, file, paths = [], settings = {}, display = {}, archive = false, ...rest }) {
  const listed = await Promise.all(files.map(async (file) => ({
    path: file.path, sha256: await sha256Hex(file.bytes), size: file.bytes.length, ...(file.url !== undefined && { url: file.url }),
    ...(file.member !== undefined && file.member !== file.path && { member: file.member }),
  })));
  const manifest = {
    format: MANIFEST_FORMAT,
    ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined && value !== null)),
    entry,
    files: listed,
    pool,
    ...(Object.keys(formats).length && { formats }),
    ...(level !== undefined && level !== null && { level }),
    ...(file !== undefined && file !== null && file !== entry && { file }),
    ...(paths.length && { paths }),
    ...(Object.keys(settings).length && { settings }),
    ...(Object.keys(display).length && { display }),
  };
  checkManifest(manifest, { archive });
  return manifest;
}
