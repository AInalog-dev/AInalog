// A library read in place (a manifest of format 2: apps/web/README.md, "Libraries read in place"): units, each opened as
// an entry of its own, where it is, with the names its netlist instantiates bound to definitions of other units. The
// core reads a bound unit for its ports alone (`bindings` of a build or a solve) and gives each instance bound so
// `bound: { entry, definition }`, the entry as the binding named it; entering such an instance opens that unit. What a
// name means is decided per unit, so two units may define the same name: where the levels shown have such a name, the
// unit's label says which.
//
// The manifest is checked by manifest.js (checkLibrary). Its paths are relative to its folder, and a unit's entry to the
// unit's folder; the page joins them into the paths its shell reads (`root`, the manifest's folder as the shell names
// it). Where a path leads, through links too, is the shell's to check as it reads.

import { checkLibrary } from "./manifest.js";
import { workspaceId } from "./visit-source.js";

const asciiLower = (text) => text.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** The manifest's path under its library root, normalized with forward slashes. */
export function manifestPath(library) {
  const root = (library.root ?? "").replaceAll("\\", "/").replace(/\/+$/, "");
  const file = (library.name ?? "").split(/[\\/]/).pop();
  return `${root}/${file}`;
}

/**
 * A stable identity key for a library instance: scoped by its in-memory workspace on the web
 * (where two chosen folders can share "/library"), or by its normalized manifest path on hosts
 * whose files are identified by real disk paths (`workspaceId === null`).
 */
export function libraryKey(library) {
  const path = manifestPath(library);
  const normalized = /^\/?[A-Za-z]:\//.test(path) ? path.toLowerCase() : path;
  let workspace = library.workspace;
  if (workspace === undefined && library.sourceFor) {
    const first = library.units.keys().next().value;
    workspace = workspaceId(library.sourceFor(first === undefined ? library.root : library.entryPath(first)));
    library.workspace = workspace;
  }
  return workspace == null ? normalized : `${workspace}:${normalized}`;
}

/** `rel`, relative to the folder `dir`, as one path: `..` and `.` parts taken away, a part above the root kept as `..`. */
export function resolvePath(dir, rel) {
  const lead = dir.match(/^(?:[A-Za-z]:\/|\/)?/)[0];
  const out = [];
  for (const part of `${dir.slice(lead.length)}/${rel}`.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && out.length && out.at(-1) !== "..") out.pop();
    else out.push(part);
  }
  return lead + out.join("/");
}

/**
 * The library a manifest of format 2 describes, `json` as parsed, in the folder `root` (as the shell names it, without
 * a slash at the end). `sourceFor(path)` gives the shell's source of the file at `path`, which this module marks as a
 * unit's. Throws a ManifestError when the manifest is not one.
 */
export function libraryOf(json, root, sourceFor, name = "") {
  const checked = checkLibrary(json);
  const units = new Map(checked.units.map((u) => [u.id, u]));
  const at = (rel) => resolvePath(root, rel);
  const entryPath = (id) => resolvePath(at(units.get(id).dir), units.get(id).entry);
  const byEntry = new Map();
  for (const u of checked.units) {
    const path = entryPath(u.id);
    const list = byEntry.get(path);
    if (list) list.push(u.id);
    else byEntry.set(path, [u.id]);
  }
  const boundUnit = (fromId, bound, master = bound?.name) => {
    const uses = units.get(fromId)?.uses ?? [];
    const matchesTarget = (use) => entryPath(use.unit) === bound.entry && use.definition === bound.definition;
    if (typeof master === "string" && master) {
      const exact = uses.find((use) => use.name === master && matchesTarget(use));
      if (exact) return exact.unit;
      const folded = asciiLower(master);
      const insensitive = uses.find((use) => asciiLower(use.name) === folded && matchesTarget(use));
      return insensitive?.unit;
    }
    const byUse = uses.filter(matchesTarget);
    if (byUse.length === 1) return byUse[0].unit;
    if (byUse.length > 1) return undefined;
    const byPath = byEntry.get(bound.entry);
    return byPath?.length === 1 ? byPath[0] : undefined;
  };
  // the names defined by more than one unit, as the levels' titles are compared: exactly
  const definers = new Map();
  for (const u of checked.units) for (const d of u.definitions) definers.set(d, (definers.get(d) ?? 0) + 1);
  return {
    json,
    name,
    root,
    title: checked.title ?? null,
    level: checked.level,
    entries: checked.entries,
    units,
    entryPath,
    /** The sole unit whose entry is at `path`, as a binding names it (`bound.entry`); undefined when absent or shared. */
    unitAt: (path) => (byEntry.get(path)?.length === 1 ? byEntry.get(path)[0] : undefined),
    /** The target unit id bound by unit `fromId` for `bound` (`{ entry, definition, name? }`) and optional `master`. */
    boundUnit,
    /** What the unit is shown as: its label, else its id. */
    label: (id) => units.get(id)?.label ?? id,
    /** Whether more than one unit defines the subcircuit `title`. */
    clashes: (title) => (definers.get(title) ?? 0) > 1,
    /** What a build or a solve of the unit `id` takes besides its files ([`request`]). */
    request: (id) => ({
      bindings: units.get(id).uses.map((use) => {
        const target = units.get(use.unit);
        return { name: use.name, entry: entryPath(use.unit), definition: use.definition, ...(target.symbol ? { symbol: at(target.symbol) } : {}) };
      }),
      leaves: checked.leaves,
      package_dirs: checked.packageDirs.map(at),
      search_paths: checked.searchPaths.map(at),
    }),
    /** The files a build of the unit `id` reads besides its own: those of the units it uses, and their symbols. */
    boundFiles: (id) => [...new Set(units.get(id).uses.flatMap((use) => {
      const target = units.get(use.unit);
      return [entryPath(use.unit), ...(target.symbol ? [at(target.symbol)] : [])];
    }))],
    sourceFor,
  };
}

/** The source of a unit's entry or its comment file, as the shell reads it, marked as the unit's. */
export function unitSource(library, id, path = library.entryPath(id)) {
  const source = library.sourceFor(path);
  if (library.workspace === undefined) library.workspace = workspaceId(source);
  source.unit = { library, id };
  return source;
}

/** The unit of `source`, when it is one: `{ library, id }`. */
export const unitOf = (source) => source?.entrySource?.unit ?? source?.unit ?? null;

/** Transfer each manifest once, without serializing the shell's file readers. */
export function packUnits(visit, pool = []) {
  const libraries = new Map();
  const units = [visit.entry, ...visit.path.map((step) => step.entry)].map((source) => {
    const unit = unitOf(source);
    if (!unit) return null;
    const { library, id } = unit;
    if (!libraries.has(library)) {
      const { json, root, name, openedUnit } = library;
      libraries.set(library, { index: libraries.size, json, root, name, openedUnit, files: source.libraryFiles });
    }
    return { index: libraries.get(library).index, id };
  });
  if (!libraries.size) return {};
  // The shells transfer pool files by path. Remember which were opened through a library
  // of this visit rather than inferring membership from the path in the receiving window.
  const poolUnits = pool.map(({ source }) => {
    const unit = unitOf(source);
    const saved = unit && libraries.get(unit.library);
    return saved ? { index: saved.index, id: unit.id } : null;
  });
  return { libraries: [...libraries.values()], units, poolUnits };
}

/** Rebind the entry and its breadcrumbs to the receiving window's own file readers. */
export function restoreUnits(session, sourceForPath) {
  if (!session.libraries) return;
  const restored = new Map();
  const sources = [session.entry, ...session.path.map((step) => step.entry)];
  session.units.forEach((unit, i) => {
    if (!unit) return;
    const source = sources[i]?.entrySource ?? sources[i];
    const { json, root, name, openedUnit, files } = session.libraries[unit.index];
    if (!restored.has(unit.index)) {
      const read = (path) => ({ ...sourceForPath(source, path), libraryFiles: files });
      const library = libraryOf(json, root, read, name);
      library.openedUnit = openedUnit;
      library.workspace = workspaceId(source);
      restored.set(unit.index, library);
    }
    source.unit = { library: restored.get(unit.index), id: unit.id };
    source.libraryFiles = files;
  });
  session.poolUnits?.forEach((unit, i) => {
    const item = session.pool[i];
    if (unit) item.source = unitSource(restored.get(unit.index), unit.id, item.path);
  });
}

/**
 * What a request of a reading or a solve of `source` gains when it is a unit's: the bindings and leaves, and the
 * library's package folders and search paths before those of the request. `request` is changed.
 */
export function withUnit(source, request) {
  const unit = unitOf(source);
  if (!unit) return request;
  const own = unit.library.request(unit.id);
  request.bindings = own.bindings;
  request.leaves = own.leaves;
  request.package_dirs = [...own.package_dirs, ...(request.package_dirs ?? [])];
  request.search_paths = [...own.search_paths, ...(request.search_paths ?? [])];
  return request;
}

/**
 * The source an instance bound to another unit opens (`child.bound`), in the library of `source`; null when the
 * instance is not bound, or no target unit matches `source`'s bindings.
 */
export function boundSource(source, bound, master = bound?.name) {
  const unit = unitOf(source);
  if (!unit || !bound) return null;
  const id = unit.library.boundUnit ? unit.library.boundUnit(unit.id, bound, master) : unit.library.unitAt(bound.entry);
  return id === undefined ? null : unitSource(unit.library, id);
}

/** The label to show beside the level `title` of `source`, when it is a unit's and more than one unit defines the name. */
export function unitLabel(source, title) {
  const unit = unitOf(source);
  return unit && unit.library.clashes(title) ? unit.library.label(unit.id) : null;
}
