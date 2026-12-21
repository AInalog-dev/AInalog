// The comments of a level (2.10), as the core reads them (`Level.comments`): threads of a comment and the replies to it,
// and what the page shows of them. A comment record is not part of the drawing: the page draws its marks on a layer of
// its own (comment-marks.js) and lists the threads in the Comments panel (comments-panel.js). The core orders a level's
// comments by time, then by their text; a thread keeps that order.

import { currentSource } from "./open.js";
import { entrySource, workspaceId } from "./visit-source.js";
import { current, doc } from "./state.js";
import { load, save } from "./util.js";

// Guardrails: what the page shows of a level with very many comments, so that the panel and the layer stay quick. The
// rest are counted and named in a note, never dropped from the file.
export const MAX_THREADS = 2000; // threads listed in the panel
export const MAX_MARKS = 5000; // marks drawn on the layer
export const MAX_TEXT = 2000; // characters of a comment's text shown before "Show all"

export const COMMENT_LAYERS = ["purple", "red", "orange", "blue", "green"];
const hidden = new Set();
export const commentLayer = (name) => COMMENT_LAYERS.includes(name) ? name : "purple";
export const layerVisible = (name) => !hidden.has(commentLayer(name));

export function setLayerVisible(name, visible) {
  if (visible) hidden.delete(commentLayer(name));
  else hidden.add(commentLayer(name));
  window.dispatchEvent(new Event("comments-changed"));
}

const STATUSES = ["open", "resolved", "all"];
let status = "open"; // the threads listed and drawn: the open ones, the resolved ones, or all
let active = null; // the root record key of the thread picked, in the panel or on the drawing

let activeLevel = null;
window.addEventListener("viewer-level", () => {
  if (active !== null && activeLevel !== levelKey()) setActiveThread(null);
});

/** Which threads are listed and drawn: "open", "resolved" or "all". */
export const threadStatus = () => status;

export function startComments() {
  const saved = load("comments-status", "open");
  status = STATUSES.includes(saved) ? saved : "open";
}

export function setThreadStatus(value, { persist = true } = {}) {
  status = STATUSES.includes(value) ? value : "open";
  if (persist) save("comments-status", status);
  window.dispatchEvent(new Event("comments-changed"));
}

/** The thread picked, by its root record key; null for none. */
export const activeThread = () => active !== null && activeLevel === levelKey() ? active : null;

// The shell may fill in entry.path after the first viewer-level event. Use the
// document's stable entry path for all levels, including included definitions.
function documentIdentity() {
  const entry = entrySource(currentSource());
  return [workspaceId(entry), entry?.url, doc.path];
}

export const commentDocumentKey = () => doc ? JSON.stringify(documentIdentity()) : null;

// A solve may read the entire entry while the regular view reads just one file.
// Identify the definition on the level itself, independent of the reading mode.
export function levelKey() {
  if (!doc) return null;
  const level = doc.levels[current];
  const definition = doc.files[level?.lines?.[0]]?.path ?? doc.file ?? doc.files[0]?.path;
  return JSON.stringify([...documentIdentity(), definition, level?.kind, level?.title ?? current]);
}

/** Pick a thread, by its root record key, or none: its card opens and its marks stand out. */
export function setActiveThread(key) {
  if (key === active && activeLevel === levelKey()) return;
  activeLevel = levelKey();
  active = key ?? null;
  window.dispatchEvent(new Event("comment-thread-active"));
}

/**
 * The comments whose marks are drawn on a level, with their threads, in order, up to `MAX_MARKS` marks: a comment whose
 * marks would go past it is left out whole, and `skipped` counts the marks left out.
 */
export function drawnComments(level) {
  const drawn = [];
  let count = 0, skipped = 0;
  for (const thread of shownThreads(level)) {
    for (const comment of thread.comments) {
      if (!comment.origin || !comment.marks.length) continue;
      if (count + comment.marks.length > MAX_MARKS) {
        skipped += comment.marks.length;
        continue;
      }
      count += comment.marks.length;
      drawn.push({ thread, comment });
    }
  }
  return { drawn, skipped };
}

// IDs are local to one file. Keep the raw ID for the core and use the
// composite key only inside the page, including on badge and card elements.
export function recordKey(c, id = c.id) {
  return JSON.stringify([c.file_index ?? c.file, id, id == null ? c.line : null]);
}

export function postedThreadKey({ path, id }) {
  const file_index = doc?.files.findIndex((file) => file.path === path);
  return file_index >= 0 ? recordKey({ file_index, id }) : null;
}

/**
 * The threads of a level: each comment that answers none of the level's comments starts one, and every comment that
 * answers it, or answers one of those, belongs to it. A reply whose comment is not found starts a thread of its own,
 * with `orphan` set. `resolved` is set when a comment of the thread is resolved. The threads and their comments keep
 * the core's order.
 */
export function threadsOf(level) {
  const comments = level?.comments ?? [];
  const byId = new Map();
  const local = new Map();
  for (const c of comments) {
    if (c.id == null) continue;
    local.set(recordKey(c), c);
    // A sidecar may answer a netlist record, but never guess between files.
    byId.set(c.id, byId.has(c.id) ? null : c);
  }
  const parent = (c) => c.reply == null ? null : local.get(recordKey(c, c.reply)) ?? byId.get(c.reply);
  // the first comment of its thread: followed up the replies, each once, so that a cycle ends
  const rootOf = new Map();
  const root = (c) => {
    if (rootOf.has(c)) return rootOf.get(c);
    const seen = new Set([c]);
    let at = c;
    for (let next = parent(at); next && !seen.has(next); next = parent(next)) {
      at = next;
      seen.add(at);
    }
    rootOf.set(c, at);
    return at;
  };
  // A named group can have a frame even when it has no single origin for relative marks.
  const groups = new Set(level?.usages?.filter((u) => u.kind === "group" && u.frame?.bounds).map((u) => u.id));
  const threads = new Map();
  for (const c of comments) {
    const first = root(c);
    if (!threads.has(first)) {
      const target = first.target ?? (groups.has(first.anchor) ? first.anchor : null);
      const orphan = first.reply != null && !parent(first);
      threads.set(first, {
        key: recordKey(first), root: first, target, comments: [], resolved: false,
        orphan, ambiguous: orphan && byId.has(first.reply),
      });
    }
    const thread = threads.get(first);
    thread.comments.push(c);
    if (c.resolved) thread.resolved = true;
  }
  // the root first, then its replies in order
  for (const t of threads.values()) t.comments.sort((a, b) => (a === t.root ? -1 : b === t.root ? 1 : 0));
  return [...threads.values()];
}

/** The threads shown, as the status filter says: the open ones, the resolved ones, or all. */
export function shownThreads(level) {
  const shown = [];
  for (const thread of threadsOf(level)) {
    if (status !== "all" && thread.resolved !== (status === "resolved")) continue;
    // Keep the real root for identity and replies, and all records for destructive actions.
    const comments = thread.comments.filter((c) => layerVisible(c.layer));
    if (comments.length) shown.push({ ...thread, allComments: thread.comments, comments });
  }
  return shown;
}

/**
 * The object of the Document that a comment's `target` names on the level `host`, as an index into `doc.objects`, or
 * null: `#M1` (and a terminal `#M1:2`) an instance or bundle, `&vout` a net, `%dp1` a usage or group.
 */
export function targetObject(doc, host, target) {
  if (!doc || !target) return null;
  const sigil = target[0];
  const bare = sigil === "#" ? target.slice(1).replace(/:[^:]*$/, "") : sigil === "&" ? target.slice(1) : target;
  const kinds = sigil === "#" ? ["instance", "bundle", "pin"] : sigil === "&" ? ["net"] : ["usage", "group"];
  const k = doc.objects.findIndex((o) => o.level === host && kinds.includes(o.kind)
    && (o.name === bare || o.name === target || (sigil === "#" && o.name === `#${bare}`)));
  return k >= 0 ? k : null;
}
