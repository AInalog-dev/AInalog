// Comment files and where comments are written (rnl#1109; spec 2.10, 17): the one way the page changes comment
// records, which the comments panel and its tools call (`writeComment`), and the file a new comment goes into
// (`commentTarget`). The core writes each change into the text of one file (rnl-edit's comment ops, through
// `shell.editComments`); the page writes that text where File › Save writes, so the change is on disk at once on the
// desktop and in the local program, where an agent reads it; a document with changes not saved, and every document on
// the web, takes it as a change not saved, which File › Save writes or downloads. Then the document is read
// again, keeping the level, the view and the selection.
//
// A comment file, `<source>.comment.rnl` or `<source>.<label>.comment.rnl`, is a netlist that includes the netlist it is
// about and holds comment records: the viewers' own convention, not the language's, which the core knows nothing of.
//
// The comment files of the netlist shown are found when it is shown (`commentFiles`): the names of its folder that may
// be about it (comment-names.js; the shell lists them, `shell.commentNames`: the desktop and the local program a folder
// on disk, the web among the files it was given, never asking a server), each a candidate until the core, reading it
// alone, finds that it includes beside it that very netlist (`shell.confirmCommentFile`). A comment file shown is about
// the netlist it includes beside it. A comment file is read in its netlist's format, unless the user chose another.
import { m } from "./i18n.js";
import { runCommand } from "./commands.js";
import { confirmLeave, note, prepareSaveFiles } from "./editor.js";
import { applyEdits, currentSource, isLoading, openSource } from "./open.js";
import { changes, dirtyPaths, hasBuffer, setText, textOf, unappliedPaths } from "./edits.js";
import { chosenFormat, setDefaultFormats } from "./formats.js";
import { downloads, shell } from "./shell.js";
import { sourcePath } from "./source-path.js";
import { current, doc } from "./state.js";
import { showFile } from "./text.js";
import { unitOf, unitSource } from "./units.js";
import { entrySource, fileView, workspaceId } from "./visit-source.js";
import { candidates, commentName, isCommentFile, sourcesOf } from "./comment-names.js";
import { choose, offer } from "./dialog.js";
import { previewShown } from "./solve.js";
import { writePreviewComment } from "./comment-preview.js";

export { isCommentFile };

/** The netlist and its comment files need the same unit bindings and the shell's list of library packages. */
export function commentSource(source, path) {
  const owner = shell.commentOwner?.(entrySource(source));
  if (owner?.path === path) return owner;
  const unit = unitOf(source);
  const target = unit ? unitSource(unit.library, unit.id, path) : shell.sourceForPath(entrySource(source), path);
  return workspaceId(target) === workspaceId(source) ? target : null;
}

/** The name of a path, its last part. */
const baseName = (path) => path.split(/[\\/]/).pop();

/**
 * What can be done with a file of the document shown: `writable`, when a change is written into it (on disk, or into
 * the page's copy on the web); `sealed`, when it is checked by its content hash (a manifest's file, a library's), so that
 * a change no longer matches. A built-in file and a file read only are not writable.
 */
function fileState(file) {
  const opened = currentSource();
  const entry = opened ? entrySource(opened) : null;
  const sealed = Object.hasOwn(entry?.external?.files ?? {}, sourcePath(doc, file))
    || !!(entry?.readonly && (entry.manifest || entry.library));
  return { writable: !file.path.startsWith("<") && !entry?.readonly && !sealed, sealed };
}

// A browser path is only meaningful within the file selection that supplied it.
export const commentKey = (path) => JSON.stringify([workspaceId(currentSource()), path]);

// The netlist itself, its default comment file, or a file path.
const chosen = new Map();
const HERE = "netlist";
const NEW = "new";

/** The file shown as the target of a new comment, its entry, as the Document names it. */
function shownTarget(file) {
  const { writable, sealed } = fileState(file);
  return { kind: isCommentFile(file.name) ? "comment-file" : "netlist", path: file.path, label: null, exists: true, writable, sealed };
}

/** What was found for the netlist shown, when the last look was of it; else null. */
function foundForShown() {
  const file = doc?.files[0];
  const here = commentFiles();
  return file && here.role === "netlist" && here.netlist?.path === sourcePath(doc, file) ? here : null;
}

/** A new comment file needs a workspace that the shell can add files to. */
function canCreateCommentFile() {
  const source = entrySource(currentSource());
  return !!(shell.createFile && source && !source.temporary && source.text === undefined
    && (!downloads() || source.files || source.external));
}

/** Whether the current netlist has a comment-file alternative to writing in the netlist itself. */
export function canChooseCommentTarget() {
  if (previewShown() || shell.autoCommentTarget) return false;
  const here = foundForShown();
  return !!here && (here.files.length > 0 || canCreateCommentFile());
}

/**
 * Where a new comment goes: `{ kind, path, label, exists, writable, sealed }`, `kind` "netlist" or "comment-file"; null
 * when no document is shown. A comment file shown takes its own comments, `path` as the Document names it. A netlist's
 * go into its comment file by default, the one without a label, `path` as the shell names it (`commentFiles`), which is
 * made at the first comment when it is not there (`exists` false); or where the user chose (`chooseCommentTarget`): one
 * of its comment files, or the netlist itself. A netlist whose comment files are not looked for, or whose shell makes no
 * file, takes its own.
 */
export function commentTarget() {
  const file = doc?.files[0];
  if (!file) return null;
  // Opening a different entry would end the preview. Keep the normal choice for after it closes.
  if (previewShown()) return { ...shownTarget(file), preview: true };
  const here = foundForShown();
  if (!here) return shownTarget(file);
  const preferred = shell.defaultCommentFile?.(here.netlist.path);
  if (preferred) {
    if (preferred === here.netlist.path) return shownTarget(file);
    const existing = here.files.find((x) => x.path === preferred);
    if (existing) return { kind: "comment-file", path: existing.path, label: existing.label, exists: true, writable: true, sealed: false };
    const exists = !!entrySource(currentSource())?.files?.has?.(preferred);
    if (exists || canCreateCommentFile()) return { kind: "comment-file", path: preferred, label: null, exists, writable: true, sealed: false };
  }
  const choice = chosen.get(commentKey(here.netlist.path));
  if (choice === HERE) return shownTarget(file);
  const f = here.files.find((x) => x.path === choice) ?? here.files.find((x) => x.label === null);
  if (f) return { kind: "comment-file", path: f.path, label: f.label, exists: true, writable: true, sealed: false };
  if (!canCreateCommentFile()) return shownTarget(file);
  const dir = here.netlist.path.slice(0, here.netlist.path.lastIndexOf("/") + 1);
  return { kind: "comment-file", path: dir + commentName(here.netlist.name, null), label: null, exists: false, writable: true, sealed: false };
}

/**
 * Ask the user where new comments about the netlist shown go: one of its comment files, a new comment file when it has
 * none without a label, or the netlist itself. Resolves to the target then (`commentTarget`), or null when the dialog
 * was cancelled; a document with nothing to choose resolves to its target at once.
 */
export async function chooseCommentTarget() {
  if (!canChooseCommentTarget()) return commentTarget();
  const shown = doc;
  const here = foundForShown();
  const current = commentTarget();
  const destination = current.kind === "netlist" ? HERE : current.exists ? current.path : NEW;
  const items = here.files.map((f) => ({ label: m`Comment file ${f.name}`, value: f.path }));
  if (canCreateCommentFile() && !here.files.some((f) => f.label === null)) {
    items.push({ label: m`New comment file ${commentName(here.netlist.name, null)}`, value: NEW });
  }
  items.push({ label: m`This netlist, ${here.netlist.name}`, value: HERE });
  const first = items.findIndex(({ value }) => value === destination);
  if (first > 0) items.unshift(...items.splice(first, 1));
  const picked = await choose({ title: m("Where New Comments Go"), items, action: m("Choose") });
  if (picked === null || picked === undefined || doc !== shown) return null;
  chosen.set(commentKey(here.netlist.path), picked);
  tellTarget();
  return commentTarget();
}

// the target last told of, for `comment-target-changed`
let toldTarget;
function tellTarget() {
  const t = commentTarget();
  const key = t ? `${t.kind}\n${t.path}\n${t.exists}\n${canChooseCommentTarget()}\n${!!t.preview}` : null;
  if (key === toldTarget) return;
  toldTarget = key;
  window.dispatchEvent(new Event("comment-target-changed"));
}
window.addEventListener("document-shown", tellTarget);
window.addEventListener("comment-files-changed", tellTarget);

/** No document shown, or none whose comment files are looked for. */
const NONE = Object.freeze({ role: "none", netlist: null, files: [], more: false });
// what was found for the document shown, and the number of the last look, which an earlier one gives way to
let found = NONE;
let foundWorkspace = null;
let looks = 0;
// the format each comment file found is read in by default, its netlist's, by its path as the shells name it
const formats = new Map();
function rememberFormat(source, path, format) {
  const id = workspaceId(source);
  if (!formats.has(id)) formats.set(id, new Map());
  formats.get(id).set(path, format);
}
setDefaultFormats((source) => Object.fromEntries(formats.get(workspaceId(source)) ?? []));

/**
 * The comment files of the document shown: `{ role, netlist, files, more }`. `role` is "netlist" for a netlist, with
 * `files` its comment files found beside it, `{ path, name, label }` each, the one without a label first, and `more`
 * when it had more candidates than were looked at (comment-names.js `MOST`); "comment-file" for a comment file, with
 * `netlist` the netlist it is about, `{ path, name }`, or null when it includes none beside it; "none" for no document,
 * or one of files that are not on a disk or among those the page was given. Paths are as the shell names the files
 * (source-path.js). The window event `comment-files-changed` follows each change.
 */
export const commentFiles = () => doc && foundWorkspace === workspaceId(currentSource()) ? found : NONE;

/** The netlist that `d`, a comment file shown, includes beside it, the one its name names first: `{ path, name }`, or null. */
function netlistOf(d) {
  const entry = d.files[0];
  const beside = (entry.includes ?? []).map((i) => d.files[i.file]).filter((f) => f && !f.path.startsWith("<") && !/[\\/]/.test(f.path));
  const named = sourcesOf(baseName(entry.name)).map((s) => s.source.toLowerCase());
  beside.sort((a, b) => rank(named, a) - rank(named, b));
  const f = beside[0];
  return f ? { path: sourcePath(d, f), name: f.name } : null;
}

/** Where `f` comes among the netlists a comment file's name names, `named`: those it does not name last. */
function rank(named, f) {
  const k = named.indexOf(baseName(f.name).toLowerCase());
  return k < 0 ? named.length : k;
}

/** Look for the comment files of `d`, the document shown, and say what was found, unless another look began meanwhile. */
async function look(d) {
  const run = ++looks;
  const entry = d?.files[0];
  let next = NONE;
  try {
    if (entry && !entry.path.startsWith("<")) next = isCommentFile(baseName(entry.name)) ? shownComments(d) : await beside(d, run);
  } catch {
    // (the shell could not list the folder, or read a candidate: as if none were there)
    next = NONE;
  }
  if (!next || run !== looks || doc !== d) return;
  foundWorkspace = workspaceId(currentSource());
  found = next;
  window.dispatchEvent(new Event("comment-files-changed"));
}

/** A comment file shown: the netlist it is about; it is read in that netlist's format from now on, unless chosen. */
function shownComments(d) {
  const netlist = netlistOf(d);
  const format = netlist && d.files.find((f) => sourcePath(d, f) === netlist.path)?.format;
  if (format) rememberFormat(currentSource(), sourcePath(d, d.files[0]), format);
  return { role: "comment-file", netlist, files: [], more: false };
}

/** The comment files beside `d`'s netlist, those of its candidates that include it; null when a later look began. */
async function beside(d, run) {
  if (!shell.commentNames || !shell.confirmCommentFile) return NONE;
  const opened = currentSource();
  const source = entrySource(opened);
  if (source?.temporary) return NONE;
  const entry = d.files[0];
  const path = sourcePath(d, entry);
  const cut = path.lastIndexOf("/");
  const name = path.slice(cut + 1);
  const { names, caseless } = await shell.commentNames(source, path);
  const { files, more } = candidates(name, names, caseless);
  const confirmed = [];
  for (const f of files) {
    const at = `${path.slice(0, cut)}/${f.name}`;
    if (await shell.confirmCommentFile(source, at, path, entry.format ?? null)) {
      confirmed.push({ path: at, name: f.name, label: f.label });
      if (entry.format && chosenFormat(at) === undefined) rememberFormat(source, at, entry.format);
    }
    if (run !== looks) return null;
  }
  return { role: "netlist", netlist: { path, name: entry.name }, files: confirmed, more };
}

let watching = Promise.resolve();
let findingTargets = Promise.resolve();

/** Look again when the disk shell reports a folder change. Wait for registration so there is no gap before the listing. */
export function refreshCommentFiles() {
  const shown = doc;
  findingTargets = watching.then(() => { if (doc === shown) return look(shown); });
  return findingTargets;
}

window.addEventListener("document-shown", () => {
  if (shell.watchCommentFolder) {
    const shown = doc;
    const entry = shown?.files[0];
    const path = entry && !entry.path.startsWith("<") && !isCommentFile(baseName(entry.name)) ? sourcePath(shown, entry) : null;
    // Serialize registrations even when another netlist opens while the host is still taking the initial snapshot.
    watching = watching.then(() => { if (doc === shown) return shell.watchCommentFolder(path); }).catch(() => {});
  }
  if (!doc) {
    ++looks;
    found = NONE;
    foundWorkspace = null;
    window.dispatchEvent(new Event("comment-files-changed"));
    return;
  }
  refreshCommentFiles();
});

/**
 * Where a new comment is written in `target`, for the level `k` of `d` shown: in the level itself when the file has it
 * (`level`, a subcircuit by its name, the file level by none); in the file level, with `scope`, for a subcircuit that
 * another file defines, as a comment file writes about one of its netlist's; another file's level, by its title, which
 * the core refuses.
 */
function placement(d, k, target) {
  const level = d.levels[k];
  if (!level) return {};
  const file = level.lines ? d.files[level.lines[0]] : null;
  if (level.kind === "subckt") return file === target ? { level: level.title } : { scope: level.title };
  return target === d.files[0] ? {} : { level: level.title };
}

/** A seed for the `id` of a new comment: a whole number below 2^53, which JSON carries as it is. */
function seed() {
  const [high, low] = crypto.getRandomValues(new Uint32Array(2));
  return (high & 0x1fffff) * 2 ** 32 + low;
}

export const incompleteSketchMessage = () => m("Some graphics or parameters are missing from this view. Edit the source file to change this sketch.");

// Check the full projection as well as its input, including fields the view
// does not expose. Even a record with the same ID can have changed on reload.
export function matchesComment({ file, id, record, source }) {
  const found = (doc?.levels[current]?.comments ?? []).filter((c) => c.id === id && doc.files[c.file_index]?.path === file);
  return found.length === 1 && JSON.stringify(found[0]) === record && doc.files[found[0].file_index].text === source;
}

/**
 * Make one change to the comment records, at the user's request: `op`, one of the core's comment ops without `level`,
 * `scope` or a stamp. For `update-comment`, `expected` pins the record and its input file to the start of the edit.
 * `file`, for a change to a comment there is, the file it is in (`Comment.file`, or its path); `level`, for a new
 * comment, the index in `doc.levels` of the level it is about, the one shown when left out; `marks`, a new comment's
 * marks. A new comment goes into the target's file (`commentTarget`). `retryOnChange` (default `true`) controls whether
 * a write rereads and retries once when the file changed on disk; pass `false` to pin the edit to the shown file text
 * and reject instead. A person confirms the target the first time and can save a changed copy of a read-only file.
 * Agents write without opening a chooser or starting a download.
 *
 * Resolves to `{ id, path, replies }`: the `id` of the comment written or changed, the file as the Document names it,
 * and the replies deleted with it; null when nothing was written, as the document changed meanwhile. Rejects with the
 * core's refusal as it is, an Error with `code` and `diagnosticName`, or with an Error that says why nothing was written.
 */
export async function writeComment({ op, file, level, marks, expected, person = false, retryOnChange = true } = {}) {
  if (!doc || !shell.editComments) throw new Error("No document is shown, or its shell writes no comments.");
  if (isLoading()) throw new Error(m("The document is being read. Try again once it is shown."));
  const shown = doc;
  if (op?.op === "update-comment") {
    if (!expected || expected.file !== file || expected.id !== op.id || !matchesComment(expected)) {
      throw new Error(m("The comment changed. Check the latest version before editing again."));
    }
    // The verified record must be complete even for an empty replacement list.
    if (op.marks !== undefined && JSON.parse(expected.record).incomplete === true) throw new Error(incompleteSketchMessage());
  }
  const add = op?.op === "add-comment";
  let aim = null;
  if (add) {
    while (!foundForShown()) {
      const wait = findingTargets;
      await wait;
      if (doc !== shown || isLoading()) return null;
      if (findingTargets === wait) break;
    }
    const here = foundForShown();
    aim = person === true && canChooseCommentTarget() && !chosen.has(commentKey(here.netlist.path))
      ? await chooseCommentTarget() : commentTarget();
    if (!aim) return null;
    const choice = here && chosen.get(commentKey(here.netlist.path));
    if (aim.preview && choice && choice !== HERE) {
      const message = m`During preview, new comments stay in ${baseName(aim.path)} until you save. Close the preview to use the selected comment file.`;
      if (!person) throw new Error(message);
      if (!await offer({ title: m("Where New Comments Go"), paragraphs: [message], action: m("Continue") })
          || doc !== shown || isLoading() || !previewShown()) return null;
    }
  }
  // a comment file not shown: it is made when it is not there, shown, and the comment written into it
  if (aim?.kind === "comment-file" && aim.path !== shown.files[0].path) return writeInto(shown, aim, op, level ?? current, marks, person, retryOnChange);
  const target = add ? shown.files.find((f) => f.path === aim?.path)
    : op?.op === "update-comment" ? shown.files.find((f) => f.path === file)
    : shown.files.find((f) => f.path === file) ?? shown.files.find((f) => f.name === file);
  if (!target) throw new Error(`${file} is not a file of the document shown.`);
  if (unappliedPaths().length) throw new Error(m("Apply or discard the changes in the netlist first."));
  const change = { ...op };
  if (add) {
    Object.assign(change, placement(shown, level ?? current, target));
    if (marks?.length) change.marks = marks;
  }
  return write(shown, target.path, change, person, false, retryOnChange);
}

/**
 * Write a new comment about the level `k` of `shown`, a netlist, into its comment file `aim` (`commentTarget`), which is
 * not shown. After confirmation to leave unsaved changes, the shell makes a comment file when needed and opens it.
 * The comment is written at its file level, a subcircuit's with `scope`.
 * Resolves as `writeComment` does; null when the comment file was not shown, as the user stayed.
 */
async function writeInto(shown, aim, op, k, marks, person, retryOnChange = true) {
  if (unappliedPaths().length) throw new Error(m("Apply or discard the changes in the netlist first."));
  if (!(await confirmLeave(m("open another file"))) || doc !== shown || isLoading() || unappliedPaths().length) return null;
  const level = shown.levels[k];
  const subckt = level?.kind === "subckt" ? level : null;
  const change = { ...op, ...(subckt ? { scope: subckt.title } : {}) };
  if (marks?.length) change.marks = marks;
  const source = entrySource(currentSource());
  if (!aim.exists) {
    const netlist = shown.files[0];
    const text = await shell.commentFile(baseName(netlist.name), netlist.format === "spectre" ? "spectre" : "spice");
    if (doc !== shown || isLoading() || unappliedPaths().length) return null;
    await shell.createFile(source, aim.path, text);
    if (netlist.format) rememberFormat(source, aim.path, netlist.format);
  }
  const sidecar = commentSource(source, aim.path);
  if (!sidecar) return null;
  const definition = subckt?.lines && shown.files[subckt.lines[0]];
  // The files are named relative to the same folder. Read the definition's file in the comment file's context.
  const view = definition && shell.reader ? fileView(sidecar, definition.path) : sidecar;
  const navigation = subckt ? {
    level: subckt.title,
    path: [
      { title: baseName(aim.path), via: null, entry: sidecar },
      { title: subckt.title, via: null, entry: view },
    ],
  } : null;
  if (doc !== shown || isLoading() || unappliedPaths().length) return null;
  if (!(await openSource(view, false, undefined, false, navigation, null, true))
      || !doc || sourcePath(doc, doc.files[0]) !== aim.path || workspaceId(currentSource()) !== workspaceId(source)) return null;
  // A candidate may have changed since discovery. Check the actual include before posting.
  if (source.files && !doc.files[0].includes?.some(({ file }) =>
    doc.files[file] && sourcePath(doc, doc.files[file]) === sourcePath(shown, shown.files[0]))) return null;
  return write(doc, doc.files[0].path, change, person, false, retryOnChange);
}

/** A changed copy gets a new name and keeps the file's suffix. */
function copyName(name) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)}-copy${name.slice(dot)}` : `${name}-copy`;
}

/** Ask the person to save or download the edited text under a new name. Resolves to that name, or null on cancel. */
export async function saveCommentCopy({ shown, source, file, sealed }) {
  if (!file || doc !== shown) return null;
  const name = copyName(baseName(file.name));
  const web = downloads();
  const accepted = await offer({
    title: m("Save Comment Copy"),
    paragraphs: [m`Save a copy of ${baseName(file.name)} with the comment change.`,
      ...(sealed ? [m("The copy will no longer match the original file's seal.")] : [])],
    action: web ? m("Download Copy") : m("Save As"),
  });
  if (!accepted || doc !== shown) return null;
  const [copy] = await prepareSaveFiles([{ ...file, name }]);
  if (web) {
    await shell.save(source, [copy]);
    note(m`Downloaded ${copy.name}.`);
    return copy.name;
  }
  const written = await shell.saveAs(source, copy, "utf8", { newOnly: true });
  if (!written) return null;
  const path = written.path ?? written.name;
  if (doc === shown) await openSource(written, false);
  note(m`Saved as ${path}.`);
  return path;
}

/**
 * Write `change` into the file at `path` of `shown`, the document shown, and read it again. A file that another program
 * changed since it was read, as an agent writes its answers, is read again and the change made over it, once, unless
 * `retryOnChange` is `false`.
 */
async function write(shown, path, change, person, again = false, retryOnChange = true) {
  const index = shown.files.findIndex((f) => f.path === path);
  const target = shown.files[index];
  const opened = currentSource();
  const source = entrySource(opened);
  const { writable, sealed } = fileState(target);
  const canCopy = person && (downloads() ? shell.save : shell.saveAs) && !path.startsWith("<");
  const readOnly = () => new Error(m`${baseName(target.name)} is read only, so the comment was not written.`);
  if (!writable && !canCopy) throw readOnly();
  const stamp = { seconds: Math.floor(Date.now() / 1000), seed: seed() };
  if (writable && previewShown()) return writePreviewComment(shown, target, change, stamp);
  // An atomic sketch edit or non-retrying write must use the exact version shown, even if the shell would read from disk.
  const edits = changes(true);
  if (change.op === "update-comment" || !retryOnChange) edits[path] ??= target.text;
  const done = await shell.editComments({ source, doc: shown, file: path, op: change, stamp, edits });
  if (doc !== shown || isLoading()) return null;
  if (unappliedPaths().length) throw new Error(m("Apply or discard the changes in the netlist first."));
  const result = { id: done.id, path, replies: done.replies };
  const file = { path, name: target.name, text: done.text };
  async function copy() {
    if (!canCopy) throw readOnly();
    const from = index === 0 ? source : shell.sourceForFile(source, shown, index);
    const saved = await runCommand("save-comment-copy", { shown, source: from, file, sealed });
    return saved ? { ...result, path: saved } : null;
  }
  if (!writable) return copy();
  // Join the document's unsaved edits, so applying the comment keeps the other files' buffers and saved baselines.
  if (downloads() || source.text !== undefined || dirtyPaths().length) {
    if (!setText(path, done.text) || !(await applyEdits())) return null;
    await shell.commentCommitted?.({ path, fullPath: sourcePath(shown, target), text: done.text, op: change.op });
    if (downloads() && isCommentFile(file.name)) showFile(doc.files.findIndex((f) => f.path === path));
    return result;
  }
  const read = hasBuffer(path) ? textOf(path) : target.text.replace(/\r\n?/g, "\n");
  const prepared = await prepareSaveFiles([{ ...file, read, copy_if_read_only: true }]);
  if (doc !== shown || isLoading()) return null;
  const saved = await shell.save(opened, prepared, false);
  if (doc !== shown || isLoading()) return null;
  if (saved?.readOnly) return copy();
  const reread = () => openSource(opened, true, undefined, true, null, null, false, { oneLine: true, keepDirty: true });
  if (saved?.changed?.length) {
    // A retry must start from the new disk text. Keep any edits made while the save was in flight.
    if (!retryOnChange || change.op === "update-comment" || again || dirtyPaths().length) throw new Error(m`${baseName(target.name)} changed on disk while the comment was written, so it was not written.`);
    if (!(await reread()) || !doc?.files.some((f) => f.path === path)) return null;
    return write(doc, path, change, person, true, retryOnChange);
  }
  await reread();
  return result;
}
