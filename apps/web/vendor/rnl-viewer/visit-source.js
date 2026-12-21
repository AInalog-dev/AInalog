// Visit identity is independent of the indices and include closure of a compiled Document.
//
// A shell that reads the file shown alone (`shell.perFile`, per-file loading) shows a file of a document in the
// context of its entry: the source of such a view is the entry's source with `view`, the file as the document names
// it (`SourceFile.path`, relative to the entry's folder), and `entrySource`, the entry's own. The entry's own file is
// shown by the entry's source itself.
function normalized(path) {
  const value = path.replaceAll('\\', '/');
  return /^\/?[A-Za-z]:\//.test(value) ? value.toLowerCase() : value;
}

/** Page-local comparison key only. Never pass it to a file reader or another window. */
export function sourceKey(source) {
  const entry = entrySource(source);
  const path = normalized(entry?.url || entry?.path || entry?.name || '');
  const unit = entry?.unit;
  const binding = unit ? [normalized(`${unit.library.root}/${unit.library.name}`), unit.id] : null;
  return JSON.stringify([workspaceId(entry), path, binding, source?.view ?? null]);
}

export function sameSource(a, b) {
  return a === b || (!!a && !!b && sourceKey(a) === sourceKey(b));
}

/** The source of the entry a source reads: itself, or the entry of a view of one of its files. */
export const entrySource = (source) => source?.entrySource ?? source;

// File picks have no stable disk path. Views and siblings share the same collection.
const workspaces = new WeakMap();
let nextWorkspace = 0;

/** A page-local positive ID for an in-memory workspace, or null for sources identified by address. */
export function workspaceId(source) {
  const entry = entrySource(source);
  const workspace = entry?.files ?? entry?.external ?? (entry?.text !== undefined ? entry : null);
  if (!workspace || typeof workspace !== "object") return null;
  if (!workspaces.has(workspace)) workspaces.set(workspace, ++nextWorkspace);
  return workspaces.get(workspace);
}

/** Whether two sources read the same entry, whichever of its files they show. */
export const sameEntry = (a, b) => sameSource(entrySource(a), entrySource(b));

/**
 * The view of the file `file` of the document `source` reads, in the context of its entry: the entry's source when
 * `file` is the entry's own file (`entryFile`) or null.
 */
export function fileView(source, file, entryFile) {
  const entry = entrySource(source);
  if (file === null || file === undefined || file === entryFile) return entry;
  return { ...entry, entrySource: entry, view: file };
}
