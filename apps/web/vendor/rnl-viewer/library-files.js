// Capture file identities and editor text before awaiting a picker or reading any files.
import { isCommentFile, sourcesOf } from "./comment-names.js";
import { sourcePath } from "./source-path.js";
import { manifestPath, unitOf } from "./units.js";
import { entrySource, workspaceId } from "./visit-source.js";

const isPoolPath = (path) => /^\/?<pool>(?=\/)/.test(path);
const canonical = (path) => path.replace(/^\/?<pool>(?=\/)/, "");
const temporaryPath = (source) => `<temporary>/${source.name || "clipboard.sp"}`;
const ownerSource = (item) => entrySource(item?.owner ?? item?.source);
const isFromPoolEntry = (entry) => Boolean(entry?.fromPool && !(entry.files && entry.path && isCommentFile(entry.path)));
const normalizeDir = (dir) => {
  const clean = canonical(dir).replaceAll("\\", "/").replace(/\/+$/, "");
  return /^\/?[A-Za-z]:\//.test(clean) ? clean.toLowerCase() : clean;
};
const dirOf = (path) => {
  const clean = canonical(path).replaceAll("\\", "/");
  const slash = clean.lastIndexOf("/");
  return slash >= 0 ? normalizeDir(clean.slice(0, slash)) : "";
};
const hasReadingEdit = (edits, path) => (edits instanceof Map ? edits.has(path) : Boolean(edits && Object.hasOwn(edits, path)));
const getReadingEdit = (edits, path) => (edits instanceof Map ? edits.get(path) : edits?.[path]);

function libraryDirs(unit) {
  const req = unit?.library?.request?.(unit.id);
  const searchPaths = (req?.search_paths ?? [])
    .map(canonical)
    .filter((d) => !d.startsWith("/<") && !d.startsWith("<"))
    .map(normalizeDir);
  const packageDirs = (req?.package_dirs ?? [])
    .map(canonical)
    .filter((d) => !d.startsWith("/<") && !d.startsWith("<"))
    .map(normalizeDir);
  return { searchPaths, packageDirs };
}

function inPackageDirs(canon, packageDirs) {
  if (!packageDirs.length || !/\.rnl$/i.test(canon)) return false;
  const norm = normalizeDir(canon);
  return packageDirs.some((d) => norm.startsWith(`${d}/`) && norm.slice(d.length + 1).split("/").length <= 2);
}

function entryHasOwnFile(entry, ownerEntry, canon) {
  return Boolean(
    (entry?.files && !entry.temporary && entry.files.has(canon))
    || (ownerEntry?.files && !ownerEntry.temporary && ownerEntry.files.has(canon))
    || (entry?.external?.files && Object.hasOwn(entry.external.files, canon))
  );
}

/** Yield workspace-owned entries from a collection Map, excluding `/<pool>/` snapshot keys. */
function* ownFolderEntries(files) {
  if (!files) return;
  for (const [path, read] of files) {
    if (!isPoolPath(path)) yield [path, read];
  }
}

/** Whether two sources identify the same file provider (same source, format-2 library, or in-memory workspace). */
function sameProvider(a, b) {
  const ea = entrySource(a), eb = entrySource(b);
  if (!ea || !eb) return false;
  if (ea === eb) return true;
  const ua = unitOf(ea), ub = unitOf(eb);
  if (ua || ub) return Boolean(ua && ub && ua.library === ub.library);
  const wa = workspaceId(ea), wb = workspaceId(eb);
  return wa !== null && wa === wb;
}

/** Resolve ambiguous names without installing a loan or consulting a later pool.
 * Keep the exact bytes that were inspected for the eventual archive reader. */
export async function resolveCommentTargets(saved, lookup) {
  if (!lookup) return;
  const { snapshot, source, sourceOwner, doc, texts } = saved;
  const pending = new Map();
  const confirmed = new Map();
  const seen = new Set();
  function collect(input) {
    const entry = entrySource(input);
    if (!entry?.files || seen.has(entry.files)) return;
    seen.add(entry.files);
    for (const [path, read] of ownFolderEntries(entry.files)) {
      if (!isCommentFile(path) || sourcesOf(path).length < 2) continue;
      pending.set(read, { path, entry });
    }
  }
  collect(source);
  collect(sourceOwner);
  for (const reading of snapshot.unitReadings ?? []) collect(reading?.source);
  for (const item of snapshot.items) {
    if (item.builtin) continue;
    collect(item.source);
    if (sourcesOf(item.path).length < 2) continue;
    const read = item.source?.files?.get(item.path) ?? item.read;
    if (!read) continue;
    if (item.owner?.files?.get(item.path) === read) confirmed.set(read, item.owner);
    pending.set(read, { path: item.path, entry: item.source });
  }
  const edited = new Map();
  for (const [name, text] of texts) edited.set(canonical(sourcePath(doc, { path: name })), text);
  for (const reading of snapshot.unitReadings ?? []) {
    if (reading?.edits instanceof Map) {
      for (const [path, text] of reading.edits) edited.set(canonical(path), text);
    }
  }
  const resolved = new Map();
  for (const [read, { path, entry }] of pending) {
    const owner = confirmed.get(read);
    if (owner && !edited.has(path)) {
      resolved.set(read, { owner, read });
      continue;
    }
    const data = edited.get(path) ?? await read();
    const bytes = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data;
    const text = typeof bytes === "string" ? bytes : commentText(bytes);
    const format = snapshot.chosenFormat(path, null, entry);
    const targets = await lookup(path, text, format);
    resolved.set(read, { targets, read: () => data });
  }
  snapshot.resolvedComments = resolved;
}

// Match the core's UTF-8 (optional BOM) and Latin-1 fallback without transcoding the archive.
function commentText(bytes) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch {
    const data = new Uint8Array(bytes);
    let text = "";
    for (let i = 0; i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192));
    return text;
  }
}

/** Whether a comment file's owner/collection matches the archive's target netlist source. */
function sameCommentOwner(ownerOrOwn, targetSource, hasExplicitOwner) {
  if (sameProvider(ownerOrOwn, targetSource)) return true;
  if (hasExplicitOwner) return false;
  const ea = entrySource(ownerOrOwn), eb = entrySource(targetSource);
  if (!ea || !eb) return false;
  if (unitOf(ea) || unitOf(eb)) return false;
  // On disk hosts with no in-memory workspace, same filesystem directory/path identifies the same file.
  return workspaceId(ea) === null && workspaceId(eb) === null && ea.text === undefined && eb.text === undefined;
}

/** Collect every canonical path owned by the current source's workspace, document, bound unit readings, or external manifest. */
function currentOwnedPaths(items, source, document, sourceOwner = null, usedPool = null, unitReadings = []) {
  const owned = new Set();
  for (const root of [entrySource(source), entrySource(sourceOwner)]) {
    if (!root || root.temporary) continue;
    for (const [path] of ownFolderEntries(root.files)) {
      const canon = canonical(path);
      if (!usedPool?.has(canon)) owned.add(canon);
    }
    if (root.path) owned.add(canonical(root.path));
    if (root.external?.files) for (const path of Object.keys(root.external.files)) owned.add(canonical(path));
  }
  if (document) for (const [index, file] of document.files.entries()) {
    if (index === 0 && source?.temporary) continue;
    const full = sourcePath(document, file);
    const canon = canonical(full);
    if (!isPoolPath(full) && !usedPool?.has(canon)) owned.add(canon);
  }
  for (const reading of unitReadings ?? []) {
    const unitRoot = entrySource(reading?.source);
    if (unitRoot && !unitRoot.temporary) {
      for (const [path] of ownFolderEntries(unitRoot.files)) {
        const canon = canonical(path);
        if (!usedPool?.has(canon)) owned.add(canon);
      }
      if (unitRoot.path) owned.add(canonical(unitRoot.path));
    }
    for (const file of reading?.document?.files ?? []) {
      const full = sourcePath(reading.document, file);
      const canon = canonical(full);
      if (!isPoolPath(full) && !canon.startsWith("<bundled>") && !usedPool?.has(canon)) owned.add(canon);
    }
  }
  for (const item of items) {
    owned.add(canonical(item.path));
    const owner = ownerSource(item);
    if (owner && !owner.temporary) {
      if (owner.path) owned.add(canonical(owner.path));
      for (const [path] of ownFolderEntries(owner.files)) {
        const canon = canonical(path);
        if (!usedPool?.has(canon)) owned.add(canon);
      }
    }
    if (!item.source?.temporary) {
      for (const [path] of ownFolderEntries(item.source?.files)) {
        const canon = canonical(path);
        if (!usedPool?.has(canon)) owned.add(canon);
      }
    }
  }
  return owned;
}

/** Whether `item` belongs to the same library instance or in-memory workspace as `source`. */
function isCurrentItem(item, currentUnit, currentWorkspaces, currentEntries) {
  const owner = ownerSource(item);
  const itemUnit = unitOf(owner) ?? unitOf(item.source);
  const ownerWs = workspaceId(owner);
  const rowWs = workspaceId(item.source);
  const sameWs = (ownerWs !== null && currentWorkspaces.has(ownerWs)) || (rowWs !== null && currentWorkspaces.has(rowWs));
  if (currentUnit) {
    if (itemUnit) return itemUnit.library === currentUnit.library;
    return sameWs;
  }
  if (itemUnit) return sameWs;
  return sameWs || currentEntries.has(owner) || currentEntries.has(entrySource(item.source));
}

/**
 * Resolve every pool dependency actually read by `document` or any reachable visited bound unit
 * in `unitReadings` — both `/<pool>/...` prefixed paths and unprefixed pool dependencies of a
 * `fromPool` entry or disk-backed bound unit — preserving its exact provider source and pool item
 * when unambiguous. Ordinary non-`fromPool` entries keep unprefixed paths owned by their own
 * collection. Throws when multiple distinct pool providers exist and `poolSourceFor` cannot
 * disambiguate which one built the reading, or when two readings disagree on provider at one path.
 */
function resolveUsedPool(items, source, document, poolSourceFor, sourceOwner = null, unitReadings = []) {
  const used = new Map(); // canonical path -> { source, item, singleFile }
  const entry = entrySource(source);
  const ownerEntry = entrySource(sourceOwner);
  const allowUnprefixed = isFromPoolEntry(entry);
  const ownedByCurrent = (candidate) => Boolean(
    candidate && (sameProvider(candidate, entry) || (ownerEntry && sameProvider(candidate, ownerEntry)))
  );

  const recordHit = (canon, next) => {
    const prev = used.get(canon);
    if (prev) {
      if (prev.source && next.source && !sameProvider(prev.source, next.source)) {
        throw new Error(`Conflicting library files at ${canon}.`);
      }
      used.set(canon, {
        source: prev.source ?? next.source,
        item: prev.item ?? next.item,
        singleFile: prev.singleFile && next.singleFile,
      });
      return;
    }
    used.set(canon, next);
  };

  const resolveMatch = (canon, resolved, matches) => {
    if (resolved) {
      const target = entrySource(resolved);
      const item = matches.find((i) => i.source === resolved)
        ?? matches.find((i) => entrySource(i.source) === target)
        ?? null;
      return {
        source: item?.source ?? resolved,
        item,
        singleFile: Boolean(unitOf(resolved) || unitOf(item?.source)),
      };
    }
    const unique = [];
    for (const m of matches) {
      if (!unique.some((u) => sameProvider(ownerSource(u), ownerSource(m)))) unique.push(m);
    }
    if (unique.length > 1) {
      throw new Error(`Conflicting library files at ${canon}.`);
    }
    const item = unique[0] ?? null;
    return {
      source: item?.source ?? null,
      item,
      singleFile: Boolean(item && (unitOf(ownerSource(item)) || unitOf(item.source))),
    };
  };

  if (document) {
    for (const [index, file] of document.files.entries()) {
      const full = index === 0 && source?.temporary ? temporaryPath(source) : sourcePath(document, file);
      const prefixed = isPoolPath(full);
      if (!prefixed && (index === 0 || !allowUnprefixed)) continue;
      const canon = canonical(full);
      if (canon.startsWith("<bundled>")) continue;
      const resolved = poolSourceFor?.(canon) ?? null;
      const matches = items.filter((item) => canonical(item.path) === canon);

      if (!prefixed) {
        const ownFile = entryHasOwnFile(entry, ownerEntry, canon);
        if (resolved) {
          if (ownedByCurrent(resolved)) continue;
          if (ownFile && Object.hasOwn(entry?.snapshot ?? {}, canon)) continue;
          recordHit(canon, resolveMatch(canon, resolved, matches));
          continue;
        }
        if (ownFile || !matches.length) continue;
        const next = resolveMatch(canon, null, matches);
        if (next.item && ownedByCurrent(ownerSource(next.item))) continue;
        if (next.item) recordHit(canon, next);
        continue;
      }

      recordHit(canon, resolveMatch(canon, resolved, matches));
    }
  }

  for (const reading of unitReadings ?? []) {
    const unitDoc = reading?.document;
    if (!unitDoc?.files?.length) continue;
    const unitEntry = entrySource(reading.source);
    const ownedByUnit = (candidate) => Boolean(
      candidate && (sameProvider(candidate, unitEntry) || ownedByCurrent(candidate))
    );
    for (const [index, file] of unitDoc.files.entries()) {
      const full = sourcePath(unitDoc, file);
      const prefixed = isPoolPath(full);
      const canon = canonical(full);
      if (canon.startsWith("<bundled>")) continue;
      const resolved = reading.poolSourceFor?.(canon) ?? null;
      const matches = items.filter((item) => canonical(item.path) === canon);

      if (prefixed) {
        recordHit(canon, resolveMatch(canon, resolved, matches));
        continue;
      }
      if (index === 0) continue;
      if (resolved) {
        if (!ownedByUnit(resolved)) recordHit(canon, resolveMatch(canon, resolved, matches));
        continue;
      }
      const unitOwnsFile = Boolean(unitEntry?.files && !unitEntry.temporary && unitEntry.files.has(canon));
      if (unitOwnsFile || !matches.length) continue;
      const next = resolveMatch(canon, null, matches);
      if (next.item && !ownedByUnit(ownerSource(next.item))) {
        recordHit(canon, next);
      }
    }
  }

  return used;
}

/** Paths in `files` needed for the integrity of a format-2 library unit (manifest, transitive bound units/symbols, library packages). */
function libraryRequiredPaths(unit, files) {
  const required = new Set();
  const bound = new Set();
  const library = unit?.library;
  if (!library) return { required, bound };
  if (library.name) {
    const manifest = canonical(manifestPath(library));
    if (files.has(manifest)) required.add(manifest);
  }
  const visited = new Set();
  const stack = [unit.id];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || visited.has(cur)) continue;
    visited.add(cur);
    const meta = library.units?.get(cur);
    for (const path of library.boundFiles?.(cur) ?? []) {
      const canon = canonical(path);
      if (files.has(canon)) {
        required.add(canon);
        bound.add(canon);
      }
    }
    for (const use of meta?.uses ?? []) {
      if (use?.unit && !visited.has(use.unit)) stack.push(use.unit);
    }
  }
  const pkgDirs = (library.request?.(unit.id)?.package_dirs ?? [])
    .map(canonical)
    .filter((d) => !d.startsWith("/<") && !d.startsWith("<"));
  if (pkgDirs.length) {
    for (const path of files.keys()) {
      if (/\.rnl$/i.test(path) && pkgDirs.some((d) => path.startsWith(`${d}/`) && path.slice(d.length + 1).split("/").length <= 2)) {
        required.add(path);
      }
    }
  }
  return { required, bound };
}

/** Reader for a temporary clipboard source, falling back to its collection/open reader if `text` is absent. */
function temporaryReader(temporary) {
  if (temporary.text !== undefined) {
    const text = temporary.text;
    return () => text;
  }
  const fallbackPath = temporary.path || `/${temporary.name || "clipboard.sp"}`;
  const fromFiles = temporary.files?.get?.(fallbackPath);
  if (fromFiles) return fromFiles;
  if (typeof temporary.open === "function") return async () => (await temporary.open()).text;
  return () => undefined;
}

/**
 * Partition Library items and build the unified export file table:
 * - Current-collection items and active `<pool>/...` dependencies (including cross-library format-2
 *   units actually referenced by `document`) win path conflicts and retain raw bytes and pool order.
 * - Unused format-2 libraries and conflicting non-current collections are excluded.
 * - Every comment file across the ENTIRE archive (current, dependency, or optional extra) is verified
 *   against the final netlist source at its target path so a sidecar owned by A can never silently
 *   re-bind to a same-named B; valid non-conflicting pairs stay complete with `requires`.
 */
function planProjectFiles(
  { items = [], temporary = null, sourceOwner = null, poolSourceFor = null, resolvedComments = null, unitReadings = [] } = {},
  source,
  document,
  editedText = () => null,
  otherEdits = {},
  readPath = null,
) {
  const entry = entrySource(source);
  const ownerEntry = entrySource(sourceOwner);
  const currentUnit = unitOf(source) ?? unitOf(ownerEntry);
  const currentWorkspaces = new Set([workspaceId(entry), workspaceId(ownerEntry)].filter((id) => id !== null));
  const currentEntries = new Set([entry, ownerEntry].filter(Boolean));

  const usedPool = resolveUsedPool(items, source, document, poolSourceFor, sourceOwner, unitReadings);
  const usedItems = new Set([...usedPool.values()].map((u) => u.item).filter(Boolean));

  const current = [];
  const usedPoolOnly = [];
  const candidates = [];
  if (!source) {
    candidates.push(...items);
  } else {
    for (const item of items) {
      if (isCurrentItem(item, currentUnit, currentWorkspaces, currentEntries)) {
        current.push(item);
        continue;
      }
      if (usedItems.has(item)) {
        usedPoolOnly.push(item);
        continue;
      }
      const owner = ownerSource(item);
      // Never pull unused files from another format-2 library manifest into the current project archive.
      if (unitOf(owner) || unitOf(item.source)) continue;
      candidates.push(item);
    }
  }

  const ownedPaths = source ? currentOwnedPaths(current, source, document, ownerEntry, usedPool, unitReadings) : new Set();
  const nonCommentCandidates = candidates.filter((item) => !isCommentFile(canonical(item.path)));
  const commentCandidates = candidates.filter((item) => isCommentFile(canonical(item.path)));

  const pathConflictsWithProtected = (path, item) => {
    if (ownedPaths.has(path)) return true;
    const poolInfo = usedPool.get(path);
    return Boolean(poolInfo && (!poolInfo.source || !sameProvider(ownerSource(item), poolInfo.source)));
  };

  const otherNonComment = [];
  const seenOther = new Map();
  for (const item of nonCommentCandidates) {
    const path = canonical(item.path);
    const owner = ownerSource(item);
    const ownFiles = item.source?.temporary ? null : item.source?.files;
    const ownerFiles = owner?.temporary ? null : owner?.files;
    const hasOwner = Boolean(owner && owner !== entrySource(item.source));
    const groupCollides = () => pathConflictsWithProtected(path, item)
      || (owner?.path && !owner.temporary && pathConflictsWithProtected(canonical(owner.path), item))
      || (ownFiles && [...ownFolderEntries(ownFiles)].some(([p]) => pathConflictsWithProtected(canonical(p), item)))
      || (ownerFiles && [...ownFolderEntries(ownerFiles)].some(([p]) => pathConflictsWithProtected(canonical(p), item)));

    if (item.opened || hasOwner) {
      if (groupCollides()) continue;
    } else if (pathConflictsWithProtected(path, item)) {
      continue;
    }
    const prev = seenOther.get(path);
    if (prev && !sameProvider(ownerSource(prev), owner)) {
      throw new Error(`Conflicting library files at ${path}.`);
    }
    seenOther.set(path, item);
    otherNonComment.push(item);
  }

  const files = new Map();
  const raw = new Set();
  const currentRaw = new Set();
  const folderCollections = []; // { files: Map, source: object, owned: boolean }
  const addedFolders = new Set();

  const add = (path, read, { original = false, owned = false, required = false, source: fileSource = null } = {}) => {
    path = canonical(path);
    const prev = files.get(path);
    files.set(path, {
      path,
      read,
      source: fileSource ?? prev?.source ?? null,
      required: Boolean(required || prev?.required),
    });
    if (original) raw.add(path); else raw.delete(path);
    if (original && owned) currentRaw.add(path); else currentRaw.delete(path);
  };
  const markRequired = (path) => {
    if (!path) return;
    const existing = files.get(canonical(path));
    if (existing) existing.required = true;
  };
  const currentWs = workspaceId(source);
  const addNonCommentFolder = (map, folderSource, owned) => {
    if (!map || addedFolders.has(map)) return;
    addedFolders.add(map);
    folderCollections.push({ files: map, source: folderSource, owned });
    for (const [path, read] of ownFolderEntries(map)) {
      const canon = canonical(path);
      if (isCommentFile(canon)) continue;
      const poolInfo = usedPool.get(canon);
      if (owned && poolInfo?.source && !sameProvider(poolInfo.source, folderSource)) continue;
      add(path, read, { original: true, owned, required: false, source: folderSource });
    }
  };
  const addItemRoot = (item, forceOwned, required = false) => {
    const rowSource = item.source;
    const owned = forceOwned || !source || (currentWs === null && workspaceId(ownerSource(item)) === null);
    const path = canonical(item.path);
    if (rowSource?.text !== undefined) {
      const text = rowSource.text;
      add(path, () => text, { original: false, owned, required, source: rowSource });
    } else {
      const original = !rowSource?.temporary ? rowSource?.files?.get(item.path) : null;
      const fromDisk = !original && !item.read && readPath ? () => readPath(item.path) : null;
      const rawReader = Boolean(original || fromDisk || (rowSource?.machineFile && item.read));
      add(path, original || item.read || fromDisk, { original: rawReader, owned, required, source: rowSource });
    }
  };

  // 1. Optional non-comment items (companions first, then explicit roots win over stale companions).
  for (const item of otherNonComment) {
    const owned = !source || (currentWs === null && workspaceId(ownerSource(item)) === null);
    if (!item.source?.temporary) addNonCommentFolder(item.source?.files, item.source, owned);
  }
  for (const item of otherNonComment) addItemRoot(item, false, false);

  // 2. Active `<pool>/...` dependencies not already in `current`.
  const usedPoolNonComment = usedPoolOnly.filter((item) => !isCommentFile(canonical(item.path)));
  const usedPoolComments = usedPoolOnly.filter((item) => isCommentFile(canonical(item.path)));
  for (const item of usedPoolNonComment) {
    const info = usedPool.get(canonical(item.path));
    if (!info?.singleFile && !item.source?.temporary) {
      addNonCommentFolder(item.source?.files, item.source, false);
    }
  }
  for (const item of usedPoolNonComment) addItemRoot(item, false, true);
  for (const [canon, info] of usedPool) {
    if (info.item || isCommentFile(canon) || !info.source) continue;
    const original = !info.source.temporary ? info.source.files?.get(canon) : null;
    if (original) add(canon, original, { original: true, owned: false, required: true, source: info.source });
  }

  // 3. Current collection & entry non-comment items (highest ownership priority).
  const currentNonComment = current.filter((item) => !isCommentFile(canonical(item.path)));
  const currentComments = current.filter((item) => isCommentFile(canonical(item.path)));
  for (const root of [ownerEntry, entry]) {
    if (root && !root.temporary) addNonCommentFolder(root.files, root, true);
  }
  for (const reading of unitReadings ?? []) {
    if (reading?.source && !reading.source.temporary) addNonCommentFolder(reading.source.files, reading.source, true);
  }
  for (const item of currentNonComment) {
    if (!item.source?.temporary) addNonCommentFolder(item.source?.files, item.source, true);
  }
  for (const item of currentNonComment) addItemRoot(item, true, false);
  if (entry && !source?.temporary && entry.text !== undefined) {
    const text = entry.text;
    add(entry.path || `/${entry.name}`, () => text, { original: false, owned: true, required: true, source: entry });
  }
  if (temporary) {
    add(temporaryPath(temporary), temporaryReader(temporary), {
      original: false,
      owned: false,
      required: Boolean(source?.temporary),
      source: temporary,
    });
  }

  // 4. Overlay non-comment document files (main entry and reachable visited bound units) first so
  // every target netlist source is settled before validating comment ownership across the archive.
  const entryCanon = document?.files?.[0]
    ? (source?.temporary ? temporaryPath(source) : canonical(sourcePath(document, document.files[0])))
    : (source?.temporary ? temporaryPath(source) : (entry?.path ? canonical(entry.path) : (entry?.name ? canonical(`/${entry.name}`) : null)));
  const docPaths = new Map();
  const docReferenced = [];
  const unitReferenced = new Map(); // unit entry canon -> Set<dep canon>
  const unitEntries = new Set();
  const docCommentFiles = [];
  const docRequiredComments = new Set();
  const promotedSearchPaths = new Map(); // canon -> lowest search_paths index
  const promotedUnitPool = new Set();
  if (entryCanon && isCommentFile(entryCanon)) docRequiredComments.add(entryCanon);
  if (source?.view && isCommentFile(canonical(source.view))) docRequiredComments.add(canonical(source.view));

  const unitOwnReader = (unitSrc, canon) => {
    if (unitSrc?.files && !unitSrc.temporary) return unitSrc.files.get(canon) ?? null;
    if (!unitSrc?.files && readPath && !canon.startsWith("<")) return () => readPath(canon);
    return null;
  };

  if (document) {
    const mainCanons = [];
    for (const [index, file] of document.files.entries()) {
      const path = index === 0 && source?.temporary ? temporaryPath(source) : sourcePath(document, file);
      const canon = canonical(path);
      mainCanons.push({ path, canon });
      const text = editedText(file.path) ?? file.text;
      if (docPaths.has(canon) && docPaths.get(canon) !== text) {
        throw new Error(`Conflicting document files at ${canon}.`);
      }
      docPaths.set(canon, text);
      if (index > 0 && !canon.startsWith("<bundled>")) docReferenced.push(canon);
      const fromUsedPool = isPoolPath(path) || usedPool.has(canon);
      const edited = text !== file.text || Object.hasOwn(otherEdits, file.path);
      if (isCommentFile(canon)) {
        docRequiredComments.add(canon);
        const poolSrc = isPoolPath(path) ? usedPool.get(canon)?.source : null;
        const explicit = canon === entryCanon && ownerEntry && ownerEntry !== entry ? ownerEntry : null;
        docCommentFiles.push({
          file,
          path,
          canon,
          text,
          edited,
          fromUsedPool: isPoolPath(path),
          ownerSource: poolSrc ?? entry,
          explicitOwner: explicit,
        });
        continue;
      }
      const hasOwnRaw = fromUsedPool ? raw.has(canon) : currentRaw.has(canon);
      const fileSource = files.get(canon)?.source ?? (fromUsedPool ? usedPool.get(canon)?.source : null) ?? entry;
      if (!hasOwnRaw || edited) {
        add(path, () => text, { original: false, owned: true, required: true, source: fileSource });
      } else {
        markRequired(canon);
      }
    }

    // If the current entry belongs to a format-2 library with searchPaths/packageDirs, promote any
    // non-pool files resolved from those directories (and their transitive includes) into `pool`
    // so format-1 reopen can still find them without format-2 searchPaths.
    if (currentUnit && document.files.length > 1) {
      const { searchPaths, packageDirs } = libraryDirs(currentUnit);
      const entryDir = entryCanon ? dirOf(entryCanon) : null;
      const seenIdx = new Set();
      const queue = [];
      for (let i = 1; i < mainCanons.length; i++) {
        const { path, canon } = mainCanons[i];
        if (canon.startsWith("<bundled>") || isCommentFile(canon) || isPoolPath(path) || usedPool.has(canon)) continue;
        const searchIdx = entryDir !== null && dirOf(canon) === entryDir ? -1 : searchPaths.indexOf(dirOf(canon));
        if (searchIdx >= 0) {
          const prevIdx = promotedSearchPaths.get(canon);
          if (prevIdx === undefined || searchIdx < prevIdx) promotedSearchPaths.set(canon, searchIdx);
          seenIdx.add(i);
          queue.push(i);
        } else if (inPackageDirs(canon, packageDirs)) {
          promotedUnitPool.add(canon);
          seenIdx.add(i);
          queue.push(i);
        }
      }
      const outlineFiles = document.outline?.files ?? document.files;
      for (let head = 0; head < queue.length; head++) {
        const u = queue[head];
        for (const link of outlineFiles[u]?.includes ?? []) {
          const v = link?.file;
          if (typeof v !== "number" || v <= 0 || v >= mainCanons.length || seenIdx.has(v)) continue;
          seenIdx.add(v);
          const { path, canon } = mainCanons[v];
          if (canon.startsWith("<bundled>") || isPoolPath(path) || usedPool.has(canon)) continue;
          if (!promotedSearchPaths.has(canon)) promotedUnitPool.add(canon);
          queue.push(v);
        }
      }
    }
  }

  for (const reading of unitReadings ?? []) {
    const unitDoc = reading?.document;
    if (!unitDoc?.files?.length) continue;
    const unitSrc = reading.source ?? entry;
    const readingUnit = unitOf(unitSrc) ?? currentUnit;
    const { searchPaths } = libraryDirs(readingUnit);
    const unitEdits = reading.edits;
    const unitEntryCanon = canonical(sourcePath(unitDoc, unitDoc.files[0]));
    unitEntries.add(unitEntryCanon);
    if (!unitReferenced.has(unitEntryCanon)) unitReferenced.set(unitEntryCanon, new Set());
    const unitDeps = unitReferenced.get(unitEntryCanon);

    for (const [index, file] of unitDoc.files.entries()) {
      const path = sourcePath(unitDoc, file);
      const canon = canonical(path);
      if (canon.startsWith("<bundled>")) continue;
      const edited = hasReadingEdit(unitEdits, canon);
      const text = edited ? getReadingEdit(unitEdits, canon) : file.text;
      if (docPaths.has(canon) && docPaths.get(canon) !== text) {
        throw new Error(`Conflicting document files at ${canon}.`);
      }
      docPaths.set(canon, text);
      if (index > 0 && canon !== unitEntryCanon) unitDeps.add(canon);

      const prefixed = isPoolPath(path);
      const poolResolved = reading.poolSourceFor?.(canon) ?? null;
      const poolInfo = usedPool.get(canon) ?? null;
      const unitOwnsFile = Boolean(unitSrc?.files && !unitSrc.temporary && unitSrc.files.has(canon));
      const fromUsedPool = prefixed
        || Boolean(poolResolved && !sameProvider(poolResolved, unitSrc))
        || Boolean(!unitOwnsFile && poolInfo && !sameProvider(poolInfo.source, unitSrc));

      if (!fromUsedPool && poolInfo?.source && !sameProvider(poolInfo.source, unitSrc)) {
        throw new Error(`Conflicting library files at ${canon}.`);
      }

      if (isCommentFile(canon)) {
        docRequiredComments.add(canon);
        const commentSrc = fromUsedPool ? (poolResolved ?? poolInfo?.source ?? files.get(canon)?.source) : unitSrc;
        docCommentFiles.push({
          file,
          path,
          canon,
          text,
          edited,
          fromUsedPool,
          ownerSource: commentSrc,
          explicitOwner: null,
        });
        if (!fromUsedPool && index > 0) promotedUnitPool.add(canon);
        continue;
      }

      if (fromUsedPool) {
        const fileSource = files.get(canon)?.source ?? poolResolved ?? poolInfo?.source ?? unitSrc;
        const hasRaw = raw.has(canon);
        if (!hasRaw || edited) {
          add(canon, () => text, { original: false, owned: false, required: true, source: fileSource });
        } else {
          markRequired(canon);
          const existing = files.get(canon);
          if (existing && !existing.source && fileSource) existing.source = fileSource;
        }
      } else {
        let hasRaw = currentRaw.has(canon);
        if (!hasRaw && !edited) {
          const ownRead = unitOwnReader(unitSrc, canon);
          if (ownRead) {
            add(canon, ownRead, { original: true, owned: true, required: true, source: unitSrc });
            hasRaw = true;
          }
        }
        if (edited || !hasRaw) {
          add(canon, () => text, { original: false, owned: true, required: true, source: unitSrc });
        } else {
          markRequired(canon);
          const existing = files.get(canon);
          if (existing && (!existing.source || sameProvider(existing.source, unitSrc))) {
            existing.source = unitSrc;
          }
        }
        // Reopening loads a visited bound unit from /<pool>/..., so its relative and searchPaths
        // dependencies must also be in `pool`: searchPaths hits before unit-relative siblings.
        if (index > 0) {
          const searchIdx = searchPaths.indexOf(dirOf(canon));
          if (searchIdx >= 0) {
            const prevIdx = promotedSearchPaths.get(canon);
            if (prevIdx === undefined || searchIdx < prevIdx) promotedSearchPaths.set(canon, searchIdx);
          } else {
            promotedUnitPool.add(canon);
          }
        }
      }
    }
  }

  // 5. Unified whole-archive comment validation: check EVERY comment file (current, dependency,
  // optional extra, or folder companion) against the settled netlist source at its target path.
  const commentTargets = new Map(); // comment canon path -> resolved netlist canon path
  const validateComment = (path, commentSource, explicitOwner, isRequired, read = null) => {
    const own = entrySource(commentSource);
    const resolved = resolvedComments?.get(own?.files?.get(path) ?? read);
    const owner = entrySource(resolved?.owner ?? explicitOwner);
    const explicitTarget = owner?.path && !owner.temporary ? canonical(owner.path) : null;
    // Only the confirmed subject is relevant. A label can also be the
    // extension of an unrelated file in the same archive.
    const conflict = () => {
      if (isRequired) throw new Error(`Conflicting comment file ownership at ${path}.`);
      return { keep: false, target: null };
    };
    if (explicitTarget && explicitTarget !== path) {
      if (resolved?.targets && !resolved.targets.includes(explicitTarget)) return conflict();
      if (!files.has(explicitTarget)) {
        if (isRequired) throw new Error(`Missing project dependency ${explicitTarget}.`);
        return { keep: false, target: null };
      }
      if (!sameCommentOwner(owner, files.get(explicitTarget).source, true)) return conflict();
      return { keep: true, target: explicitTarget };
    }
    let target = null;
    for (const { source } of sourcesOf(path)) {
      const t = canonical(source);
      if (t === path || !files.has(t) || (resolved?.targets && !resolved.targets.includes(t))) continue;
      if (!sameCommentOwner(own, files.get(t).source, false)) return conflict();
      target ??= t;
    }
    return { keep: true, target };
  };

  const keptCommentItems = [];
  const keptCommentPaths = new Map(); // canon path -> item (for conflict checking among optional comment rows)
  const processCommentItems = (list, forceOwned, defaultRequired) => {
    for (const item of list) {
      const path = canonical(item.path);
      const isRequired = defaultRequired || docRequiredComments.has(path);
      const explicit = item.owner && entrySource(item.owner) !== entrySource(item.source) ? item.owner : null;
      const verdict = validateComment(path, item.source, explicit, isRequired, item.read);
      if (!verdict.keep) continue;
      if (!forceOwned) {
        const prev = keptCommentPaths.get(path);
        if (prev && !sameProvider(ownerSource(prev), ownerSource(item))) {
          throw new Error(`Conflicting library files at ${path}.`);
        }
        keptCommentPaths.set(path, item);
      }
      keptCommentItems.push(item);
      addItemRoot(item, forceOwned, isRequired);
      if (verdict.target) commentTargets.set(path, verdict.target);
    }
  };

  // Validate optional, active-pool, then current comment rows (current wins on same path).
  processCommentItems(commentCandidates, false, false);
  processCommentItems(usedPoolComments, false, true);
  processCommentItems(currentComments, true, false);

  // Also include valid comment files residing in kept workspace folders (not already represented by a row).
  for (const { files: map, source: folderSource, owned } of folderCollections) {
    for (const [path, read] of ownFolderEntries(map)) {
      const canon = canonical(path);
      if (!isCommentFile(canon) || files.has(canon)) continue;
      const isRequired = docRequiredComments.has(canon);
      const verdict = validateComment(canon, folderSource, null, isRequired);
      if (!verdict.keep) continue;
      add(canon, read, { original: true, owned, required: isRequired, source: folderSource });
      if (verdict.target) commentTargets.set(canon, verdict.target);
    }
  }

  // Use the same reader snapshot for the archive. Document edits below still win.
  if (resolvedComments) for (const file of files.values()) {
    const resolved = resolvedComments.get(file.read);
    if (resolved) file.read = resolved.read;
  }

  // Validate and overlay any comment files present directly in `document.files`, `unitReadings`, or as `source` itself.
  for (const { path, canon, text, edited, fromUsedPool, ownerSource: commentSrc, explicitOwner } of docCommentFiles) {
    if (!files.has(canon)) {
      const verdict = validateComment(canon, commentSrc, explicitOwner, true);
      if (verdict.target) commentTargets.set(canon, verdict.target);
    }
    const hasOwnRaw = fromUsedPool ? raw.has(canon) : currentRaw.has(canon);
    const fileSource = files.get(canon)?.source ?? commentSrc ?? entry;
    if (!hasOwnRaw || edited) {
      add(path, () => text, { original: false, owned: !fromUsedPool, required: true, source: fileSource });
    } else {
      markRequired(canon);
    }
  }
  if (entryCanon && isCommentFile(entryCanon) && !commentTargets.has(entryCanon)) {
    const explicit = ownerEntry && ownerEntry !== entry ? ownerEntry : null;
    const verdict = validateComment(entryCanon, entry, explicit, true);
    if (verdict.target) commentTargets.set(entryCanon, verdict.target);
  }

  // 6. Apply can remove an include without discarding its unsaved buffer. Export its edits too,
  // provided that the file still belongs to this Library snapshot and was not already read under
  // its verified reading (avoiding detached pool drafts shadowing a same-path owned file).
  const present = new Set(document?.files.map((file) => file.path));
  if (document) for (const [path, text] of Object.entries(otherEdits)) {
    if (present.has(path)) continue;
    const full = sourcePath(document, { path });
    const canon = canonical(full);
    if (docPaths.has(canon)) continue;
    if (files.has(canon)) add(full, () => text, { original: false, owned: true, required: false, source: files.get(canon).source });
  }

  // 7. Mark entry, active view, paired comment owner (when viewing a comment file), reachable
  // visited bound units, and format-2 library integrity files required.
  markRequired(entryCanon);
  if (source?.view) markRequired(source.view);
  if (ownerEntry && ownerEntry !== entry && ownerEntry.path) {
    markRequired(ownerEntry.path);
  }
  for (const unitEntryCanon of unitEntries) markRequired(unitEntryCanon);
  for (const deps of unitReferenced.values()) {
    for (const dep of deps) markRequired(dep);
  }
  const libInfo = libraryRequiredPaths(currentUnit, files);
  for (const path of libInfo.required) markRequired(path);

  // 8. Annotate dependent links (`requires`, in canonical workspace paths; project.js maps them to final archive names).
  for (const file of files.values()) {
    const deps = new Set();
    if (entryCanon && file.path === entryCanon) {
      for (const dep of docReferenced) {
        if (dep === file.path) continue;
        if (!files.has(dep)) throw new Error(`Missing project dependency ${dep}.`);
        deps.add(dep);
      }
      for (const dep of libInfo.bound) {
        if (dep === file.path) continue;
        if (!files.has(dep)) throw new Error(`Missing project dependency ${dep}.`);
        deps.add(dep);
      }
      for (const dep of unitEntries) {
        if (dep === file.path) continue;
        if (!files.has(dep)) throw new Error(`Missing project dependency ${dep}.`);
        deps.add(dep);
      }
    }
    const unitDeps = unitReferenced.get(file.path);
    if (unitDeps) {
      for (const dep of unitDeps) {
        if (dep === file.path) continue;
        if (!files.has(dep)) throw new Error(`Missing project dependency ${dep}.`);
        deps.add(dep);
      }
    }
    if (isCommentFile(file.path)) {
      const target = commentTargets.get(file.path);
      if (target && target !== file.path) {
        if (!files.has(target)) throw new Error(`Missing project dependency ${target}.`);
        deps.add(target);
      }
    }
    if (deps.size) file.requires = [...deps];
  }

  // 9. Preserve exact original pool order for all selected items, ensure every actively-used
  // `<pool>/...` dependency is present in both `items` and `pool`, and append promoted library
  // `searchPaths` dependencies (in manifest search order) ahead of unit-relative dependencies so
  // reopened bound units resolve both relative and searchPaths includes faithfully.
  const keptSet = new Set([...currentNonComment, ...usedPoolNonComment, ...otherNonComment, ...keptCommentItems]);
  const selected = items.filter((item) => keptSet.has(item));
  const selectedPaths = new Set(selected.map((item) => canonical(item.path)));
  const extraPoolItems = [];
  for (const [canon, info] of usedPool) {
    if (selectedPaths.has(canon) || !files.has(canon)) continue;
    selectedPaths.add(canon);
    extraPoolItems.push({ path: canon, name: canon.replace(/^\/+/, ""), source: info.source ?? files.get(canon).source });
  }
  if (extraPoolItems.length) {
    const entryIndex = entryCanon ? selected.findIndex((item) => canonical(item.path) === entryCanon) : -1;
    if (entryIndex >= 0) selected.splice(entryIndex, 0, ...extraPoolItems);
    else selected.push(...extraPoolItems);
  }
  const pool = [];
  const addPool = (canon) => {
    if (files.has(canon) && !pool.includes(canon)) pool.push(canon);
  };
  for (const item of selected) addPool(canonical(item.path));
  const orderedSearchPaths = [...promotedSearchPaths.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([canon]) => canon);
  for (const canon of orderedSearchPaths) addPool(canon);
  for (const canon of promotedUnitPool) addPool(canon);

  return {
    items: selected,
    pool,
    files: [...files.values()],
    partition: { current: selected.filter((item) => current.includes(item)), other: selected.filter((item) => !current.includes(item)) },
  };
}

/**
 * Single-pass project export collection returning `{ items, pool, files }`, where every file carries
 * `{ path, read, source, required, requires? }`, pool order is preserved, and cross-project sidecar
 * ownership is verified across the entire archive.
 */
export function prepareProjectFiles(snapshot, source, document, editedText = () => null, otherEdits = {}, readPath = null) {
  const { items, pool, files } = planProjectFiles(snapshot, source, document, editedText, otherEdits, readPath);
  return { items, pool, files };
}

/**
 * Partition Library items for exporting `source`, sharing the same unified ownership and pool
 * resolution as `prepareProjectFiles`.
 */
export function selectProjectItems(items, source, document = null, sourceOwner = null, poolSourceFor = null, unitReadings = []) {
  if (!source) return { current: [], other: items.slice(), selected: items.slice() };
  const { items: selected, partition } = planProjectFiles({ items, temporary: null, sourceOwner, poolSourceFor, unitReadings }, source, document, () => null);
  return { current: partition.current, other: partition.other, selected };
}

/**
 * Lazy archive entries. Folder selections retain unreferenced files; loaded URL includes are local
 * snapshots. `readPath` reads a file that its item gives no reader for, such as one on the desktop's disk: its bytes
 * as they are, which an unedited file is archived as (its encoding and line ends kept).
 */
export function libraryFiles(snapshot, source, document, editedText, otherEdits = {}, readPath = null) {
  return prepareProjectFiles(snapshot, source, document, editedText, otherEdits, readPath).files;
}
