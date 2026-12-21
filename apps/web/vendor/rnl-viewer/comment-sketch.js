// One in-memory transaction per drawing level. The canvas owns hit testing and
// sampling; only Finish changes a record. Never infer edit rights from a thread.
import { commentName, MAX_WRITE, write } from "./comment-actions.js";
import { incompleteSketchMessage, matchesComment } from "./comment-files.js";
import { commentDocumentKey, commentLayer, layerVisible, levelKey, recordKey, shownThreads } from "./comments.js";
import { m } from "./i18n.js";
import { isSketchComment } from "./sketch-geometry.js";
import { isLoading } from "./open.js";
import { shell } from "./shell.js";
import { current, doc } from "./state.js";

const drafts = new Map();
let stroke = null;
// Creating a sidecar changes levelKey before the comment itself is applied.
// Keep Finish pending across that switch, including the last reread.
let saving = false;
const closing = new Set();
const locked = () => saving || closing.has(commentDocumentKey());

// Freeze just the entry being removed. If removal fails, keep its draft and
// history intact. Do not start a close in the middle of a stroke or a save.
export function lockDocumentSketches(owner) {
  if (saving || stroke || closing.has(owner)) return null;
  closing.add(owner);
  changed();
  return () => {
    closing.delete(owner);
    changed();
  };
}

let penLayer = "";
let revision = 0;
function changed() {
  revision++;
  window.dispatchEvent(new Event("sketch-changed"));
}

const level = () => doc?.levels[current];
const pathOf = (c) => doc.files[c.file_index]?.path;
const visible = (c) => layerVisible(c.layer) && shownThreads(level()).some((t) => t.comments.includes(c));
const empty = Object.freeze([]);
// Reuse immutable strokes across history steps. A long sketch need only keep
// extra copies of strokes that have actually changed.
const stored = new WeakSet();
function readMark(mark) {
  if (stored.has(mark)) return mark;
  const copy = Object.freeze({
    kind: mark.kind, points: Object.freeze(mark.points.map(([x, y]) => Object.freeze([x, y]))),
    text: mark.text ?? null, params: Object.freeze(structuredClone(mark.params ?? {})),
  });
  stored.add(copy);
  return copy;
}
const readMarks = (marks) => Object.freeze(marks.map(readMark));

function draft(c) {
  const marks = c ? readMarks(c.marks) : empty;
  return {
    key: levelKey(), document: commentDocumentKey(),
    base: c && {
      incomplete: c.incomplete === true, id: c.id, file: pathOf(c), reply: c.reply, layer: c.layer,
      record: JSON.stringify(c), source: doc.files[c.file_index].text,
    },
    origin: c ? c.origin && Object.freeze([...c.origin]) : Object.freeze([0, 0]),
    marks, original: marks, text: c?.text ?? "", layer: c ? c.layer ?? "" : penLayer,
    undo: [], redo: [], error: "", editing: false,
  };
}

export function sketchState() {
  const key = levelKey();
  const d = drafts.get(key);
  const incomplete = d?.base?.incomplete === true;
  const busy = locked();
  const ready = d && !incomplete && !busy && !stroke && !isLoading();
  const blank = d && (!d.marks.length || d.base?.reply) && !d.text.trim();
  return {
    key, revision, mode: !d ? "idle" : !d.base ? "new" : d.editing ? "edit" : "selected",
    exactSelection: d?.base ? { file: d.base.file, id: d.base.id } : null,
    origin: d ? d.origin : [0, 0], marks: d?.marks ?? empty, text: d?.text ?? "", layer: (d?.layer ?? penLayer) || "purple",
    saving: busy, incomplete, canFinish: !!ready && d.editing && !blank && d.text.length <= MAX_WRITE,
    canErase: !!ready && !!d.origin && layerVisible(d.layer) && d.marks.some((x) => ["LINE", "BEZIER"].includes(x.kind)),
    canUndo: !!ready && !!d.undo.length, canRedo: !!ready && !!d.redo.length,
    error: incomplete ? String(incompleteSketchMessage())
      : String(d?.error || (blank && d.base && d.editing ? m("Add text, undo the erasure or delete the comment explicitly.") : "")),
  };
}

export function selectSketch(c) {
  const key = levelKey();
  const old = drafts.get(key);
  if (stroke || old?.editing || locked()) return false;
  if (!c && !old) return true;
  if (c) {
    if (!c.id || !level()?.comments?.includes(c) || !pathOf(c) || !visible(c)) return false;
    const next = draft(c);
    if (!matchesComment(next.base)) return false;
    drafts.set(key, next);
  } else drafts.delete(key);
  changed();
  return true;
}

// A mark or list entry identifies an exact record. A badge represents the
// whole thread, so prefer its visible root or a single unambiguous sketch.
export function pickSketch(thread, key) {
  const ink = thread.comments.filter(isSketchComment);
  const c = key !== undefined ? ink.find((item) => recordKey(item) === key)
    : ink.includes(thread.root) ? thread.root : ink.length === 1 ? ink[0] : null;
  if (shell?.editComments && c?.id && c.incomplete !== true && c.origin && selectSketch(c)) return true;
  selectSketch(null);
  return false;
}

export function beginStroke(kind = "pen") {
  if (!level() || isLoading() || stroke || !["pen", "eraser"].includes(kind)) return false;
  if (kind === "eraser" && !sketchState().canErase) return false;
  const key = levelKey();
  const d = drafts.get(key) ?? draft(null);
  if (locked() || d.base?.incomplete || !d.origin || !layerVisible(d.layer) || (d.base && !matchesComment(d.base))) return false;
  stroke = { d, editing: d.editing };
  drafts.set(key, d);
  d.editing = true;
  changed();
  return true;
}

export function cancelStroke() {
  if (!stroke) return;
  const { d, editing } = stroke;
  stroke = null;
  d.editing = editing;
  if (!d.base && !editing) drafts.delete(d.key);
  changed();
}

// The canvas passes the complete resulting marks, in offsets from state.origin.
// A gesture is one undo step even if it split several strokes.
export function finishStroke(marks) {
  if (!stroke) return false;
  const { d } = stroke;
  if (d.key !== levelKey() || !Array.isArray(marks) || JSON.stringify(marks) === JSON.stringify(d.marks)) {
    cancelStroke();
    return false;
  }
  if (marks.length > 1024 || marks.some((x) => x.points.length > 4096)
      || marks.reduce((n, x) => n + x.points.length, 0) > 32768) {
    d.error = m("Too many sketch points or marks.");
    stroke = null;
    changed();
    return false;
  }
  stroke = null;
  d.undo.push(d.marks);
  if (d.undo.length > 32) d.undo.shift();
  d.redo.length = 0;
  d.marks = readMarks(marks);
  d.error = "";
  changed();
  return true;
}

function move(from, to) {
  const d = drafts.get(levelKey());
  if (!d || stroke || locked() || !d[from].length) return false;
  d[to].push(d.marks);
  d.marks = d[from].pop();
  d.error = "";
  changed();
  return true;
}
export const undoSketch = () => move("undo", "redo");
export const redoSketch = () => move("redo", "undo");

function change(field, value) {
  const d = drafts.get(levelKey());
  if (!d || d.base?.incomplete || locked() || stroke || d[field] === value) return;
  d[field] = value;
  d.editing = true;
  d.error = "";
  changed();
}
export const setSketchText = (text) => change("text", text);
export function setSketchLayer(name) {
  if (locked()) return;
  const d = drafts.get(levelKey());
  if (!d) {
    const layer = commentLayer(name);
    penLayer = layer === "purple" ? "" : layer;
    changed();
    return;
  }
  const original = d.base?.layer;
  if (name !== original) name = commentLayer(name);
  change("layer", name === "purple" ? "" : name);
}

export function cancelSketch() {
  const key = levelKey();
  if (locked()) return false;
  stroke = null;
  drafts.delete(key);
  changed();
  return true;
}

// Only graphic statements are passed to editComments. The core owns carriers,
// placement, identity, validation and serialization of the record.
function literal(value) {
  if (Array.isArray(value)) return "[" + value.map(literal).join(", ") + "]";
  return typeof value === "string" ? '"' + value.replaceAll('"', '""') + '"' : String(value);
}
function statement({ kind, points, text, params }) {
  const stroke = kind === "LINE" || kind === "BEZIER";
  const args = Object.entries(params)
    .filter(([name]) => !stroke || name.toLowerCase() !== "linecolor")
    .map(([name, value]) => name + "=" + literal(value));
  if (text != null) args.unshift(literal(text));
  const head = "@" + kind + (args.length ? "(" + args.join(", ") + ")" : "");
  const coords = points.map(([x, y]) => "(" + x + ", " + y + ")").join(" ");
  return points.length === 1 ? coords + " " + head : head + " {" + coords + "}";
}

export async function finishSketch() {
  if (!sketchState().canFinish) return false;
  const d = drafts.get(levelKey());
  saving = true;
  changed();
  try {
    const op = d.base ? { op: "update-comment", id: d.base.id } : { op: "add-comment" };
    const before = d.base && JSON.parse(d.base.record);
    if (!before && commentName()) op.by = commentName();
    if (d.text !== (before?.text ?? "")) op.text = d.text;
    if (d.layer !== (before?.layer ?? "")) op.layer = d.layer;
    if (d.marks !== d.original) {
      op.marks = d.marks.map(statement);
      op.marks_at = before ? "anchor" : "scene";
    }
    if (!before || "marks" in op || "layer" in op || "text" in op) {
      if (!await write(null, { op, file: d.base?.file, level: current, expected: d.base })) return false;
    }
    drafts.delete(d.key);
    return true;
  } catch (e) {
    d.error = e.message || String(e);
    return false;
  } finally {
    saving = false;
    changed();
  }
}

export function hasSketchDrafts(owner = undefined) {
  return [...drafts.values()].some((d) => d.editing && (owner === undefined || d.document === owner));
}

// Called only after the library successfully removed the entry. clearDrawing
// then emits viewer-level, which stops tools and closes the sketch toolbar.
export function discardDocumentSketches(owner) {
  if (stroke?.d.document === owner) stroke = null;
  for (const [key, d] of drafts) if (d.document === owner) drafts.delete(key);
  changed();
}
window.addEventListener("beforeunload", (e) => {
  if (!shell?.onCloseRequested && hasSketchDrafts()) {
    e.preventDefault();
    e.returnValue = "";
  }
});
window.addEventListener("viewer-level", () => {
  cancelStroke();
  for (const [key, d] of drafts) if (!d.editing) drafts.delete(key);
  changed();
});

// Moving on to a different object revokes a selection, never an edit in progress.
window.addEventListener("viewer-selection", () => {
  const d = drafts.get(levelKey());
  if (d && !d.editing) selectSketch(null);
});
window.addEventListener("open-finished", () => {
  if (drafts.has(levelKey())) changed();
});
window.addEventListener("comments-changed", () => {
  const d = drafts.get(levelKey());
  if (d?.base && !d.editing) {
    const c = level().comments?.find((item) => item.id === d.base.id && pathOf(item) === d.base.file);
    if (!c || !visible(c)) selectSketch(null);
  }
  changed();
});
