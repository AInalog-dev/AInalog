// The comment tools (2.10): Edit › Comment with a Rectangle (R), with an Arrow (A), with a Point (P),
// and freehand Sketch Pen / Segment Eraser. Shape tools draw one mark and open the comment composer;
// Sketch Pen and Eraser manage in-memory transactions in comment-sketch.js with a top canvas toolbar
// and no floating popup. While Pen or Eraser is active, wheel zooms, middle button pans, right button
// box-zooms, and a second touch finger cancels any unlifted stroke and hands off to pinch/pan.

import { modal } from "./dialog.js";
import { anchorOf } from "./comment-actions.js";
import { setCommentDraft, setSketchPreview } from "./comment-marks.js";
import {
  beginStroke, cancelSketch, cancelStroke, finishSketch, finishStroke,
  redoSketch, setSketchLayer, sketchState, undoSketch,
} from "./comment-sketch.js";
import { setCheck } from "./commands.js";
import { COMMENT_LAYERS, layerVisible, levelKey, setLayerVisible } from "./comments.js";
import { stopCanvasGestures } from "./canvas-tools.js";
import { handoffTouch, view } from "./drawing.js";
import { hitsAt, objectsOf } from "./hits.js";
import { hideTip } from "./hover.js";
import { m, setAttr, setText } from "./i18n.js";
import { shell } from "./shell.js";
import {
  buildStrokeMark, countMarkPoints, eraseMarks, layerKey,
  MAX_MARKS_PER_COMMENT, MAX_POINTS_PER_COMMENT, MAX_POINTS_PER_STROKE,
} from "./sketch-geometry.js";
import { current, doc, selected } from "./state.js";
import { $, svgElement } from "./util.js";

export const TOOLS = ["rectangle", "arrow", "point", "pen", "eraser"];
const COMMAND = {
  rectangle: "comment-rectangle",
  arrow: "comment-arrow",
  point: "comment-point",
  pen: "comment-pen",
  eraser: "comment-eraser",
};
const HINT = {
  rectangle: () => m("Drag a rectangle around what the comment is about. Esc cancels."),
  arrow: () => m("Drag from where the arrow starts to what it points at. Esc cancels."),
  point: () => m("Click the point the comment is about. Esc cancels."),
};
const isSketchTool = (kind) => kind === "pen" || kind === "eraser";
const POINT_RADIUS = 0.5; // the point's circle, in scene units
const LEAST = 6; // a rectangle or an arrow shorter than this, in the canvas's pixels, draws nothing
const PEN_EPSILON_PX = 1.25; // RDP simplification threshold in screen pixels
const ERASER_PX = 10; // segment eraser hit radius in screen pixels

const canvas = $("canvas");
const canvasControls = ".comment-float, .comment-tool-hint, .canvas-toolbar, .canvas-path, .sketch-toolbar";
const hint = document.createElement("div");
hint.className = "comment-tool-hint";
hint.setAttribute("role", "status");
hint.hidden = true;
canvas.append(hint);

const sketchBar = $("sketch-toolbar") ?? (() => {
  const el = document.createElement("div");
  el.id = "sketch-toolbar";
  el.className = "sketch-toolbar";
  el.setAttribute("role", "toolbar");
  el.hidden = true;
  canvas.append(el);
  return el;
})();
stopCanvasGestures(sketchBar);

const penBarButton = $("comments-pen");
const layersBar = $("comments-layers");

let tool = null; // the tool on, or null
let press = null; // the press being drawn
let drawn = null; // the mark drawn and waiting for its words: { statement, mark, level }, or null
const activeTouches = new Map(); // live canvas touch pointers while a sketch tool is active: id -> { pointerId, clientX, clientY }
const touchNav = new Set(); // touch pointer IDs handed off to drawing.js for two-finger navigation

/** The tool on: "rectangle", "arrow", "point", "pen", "eraser", or null. */
export const commentTool = () => tool;

/** The mark drawn for the new comment being written, `{ statement, mark }`, or null. */
export const drawnMark = () => drawn;

/** Take the mark drawn away, as its card closes or the comment is written. */
export function clearDrawnMark() {
  if (!drawn) return;
  drawn = null;
  setCommentDraft(null);
}

function layerLabels() {
  return {
    purple: m("Purple"),
    red: m("Red"),
    orange: m("Orange"),
    blue: m("Blue"),
    green: m("Green"),
  };
}

function icon(paths) {
  const svg = svgElement("svg", { viewBox: "0 0 16 16", "aria-hidden": "true" });
  for (const attrs of paths) svg.append(svgElement("path", attrs));
  return svg;
}

const PEN_ICON = [
  { d: "M11.6 2.4a1.4 1.4 0 0 1 2 2L5.5 12.5 2.5 13.5l1-3z", fill: "none", stroke: "currentColor", "stroke-width": "1.35", "stroke-linejoin": "round" },
  { d: "M9.8 4.2l2 2", fill: "none", stroke: "currentColor", "stroke-width": "1.35", "stroke-linecap": "round" },
];
const ERASER_ICON = [
  { d: "M6.2 13.2H13.5M4.5 13.2L2.2 10.9a1.4 1.4 0 0 1 0-2L8 3.1a1.4 1.4 0 0 1 2 0l3.2 3.2a1.4 1.4 0 0 1 0 2l-4.9 4.9z", fill: "none", stroke: "currentColor", "stroke-width": "1.35", "stroke-linecap": "round", "stroke-linejoin": "round" },
  { d: "M5.5 6.4l4.1 4.1", fill: "none", stroke: "currentColor", "stroke-width": "1.35", "stroke-linecap": "round" },
];
const UNDO_ICON = [
  { d: "M5.5 4L2.5 7l3 3", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" },
  { d: "M3 7h6.5a3.5 3.5 0 0 1 0 7H7", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round" },
];
const REDO_ICON = [
  { d: "M10.5 4l3 3-3 3", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" },
  { d: "M13 7H6.5a3.5 3.5 0 0 0 0 7H9", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round" },
];

const barRefs = (() => {
  const row = document.createElement("div");
  row.className = "sketch-toolbar-row";

  const makeIconBtn = (cls, paths, onClick) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.append(icon(paths));
    b.addEventListener("click", onClick);
    return b;
  };
  const sep = () => Object.assign(document.createElement("span"), { className: "sketch-toolbar-sep", ariaHidden: "true" });

  const pen = makeIconBtn("sketch-btn sketch-tool-btn", PEN_ICON, () => toggleCommentTool("pen"));
  pen.dataset.sketchTool = "pen";
  const eraser = makeIconBtn("sketch-btn sketch-tool-btn", ERASER_ICON, () => toggleCommentTool("eraser"));
  eraser.dataset.sketchTool = "eraser";

  const swatchesWrap = document.createElement("div");
  swatchesWrap.className = "sketch-swatches";
  swatchesWrap.setAttribute("role", "group");
  const swatches = new Map();
  for (const name of COMMENT_LAYERS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sketch-swatch";
    b.dataset.sketchLayer = name;
    b.dataset.layer = name;
    b.addEventListener("click", () => {
      if (!layerVisible(name)) setLayerVisible(name, true);
      setSketchLayer(name);
    });
    swatches.set(name, b);
    swatchesWrap.append(b);
  }

  const undo = makeIconBtn("sketch-btn", UNDO_ICON, () => undoSketch());
  undo.dataset.sketchAction = "undo";
  const redo = makeIconBtn("sketch-btn", REDO_ICON, () => redoSketch());
  redo.dataset.sketchAction = "redo";

  const done = document.createElement("button");
  done.type = "button";
  done.className = "sketch-done";
  done.dataset.sketchAction = "finish";
  done.addEventListener("click", async () => {
    const ok = await finishSketch();
    if (ok && isSketchTool(tool)) stopTool();
  });

  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "sketch-cancel";
  cancel.dataset.sketchAction = "cancel";
  cancel.addEventListener("click", () => {
    const state = sketchState();
    if (state.mode !== "idle") cancelSketch();
    if (isSketchTool(tool)) stopTool();
  });

  const note = document.createElement("div");
  note.className = "sketch-toolbar-note";
  note.setAttribute("role", "status");
  note.hidden = true;

  row.append(pen, eraser, sep(), swatchesWrap, sep(), undo, redo, sep(), done, cancel);
  sketchBar.append(row, note);
  return { pen, eraser, swatchesWrap, swatches, undo, redo, done, cancel, note };
})();

function renderLayersBar() {
  if (!layersBar) return;
  const labels = layerLabels();
  setAttr(layersBar, "aria-label", m("Comment layers"));
  if (!layersBar.childElementCount) {
    for (const name of COMMENT_LAYERS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "comment-layer-chip";
      b.dataset.layer = name;
      const dot = document.createElement("span");
      dot.className = "comment-layer-dot";
      dot.setAttribute("aria-hidden", "true");
      const text = document.createElement("span");
      text.className = "comment-layer-name";
      b.append(dot, text);
      b.addEventListener("click", () => setLayerVisible(name, !layerVisible(name)));
      layersBar.append(b);
    }
  }
  for (const b of layersBar.querySelectorAll(".comment-layer-chip")) {
    const name = b.dataset.layer;
    const on = layerVisible(name);
    b.setAttribute("aria-pressed", String(on));
    b.classList.toggle("off", !on);
    setText(b.querySelector(".comment-layer-name"), labels[name]);
    setAttr(b, "title", labels[name]);
  }
}

function renderSketchToolbar() {
  const state = sketchState();
  const activeLayer = layerKey(state.layer);
  const labels = layerLabels();
  const visible = Boolean(doc && view && (isSketchTool(tool) || state.mode !== "idle"));
  sketchBar.hidden = !visible;
  sketchBar.dataset.layer = activeLayer;
  setAttr(sketchBar, "aria-label", m("Sketch tools"));
  setAttr(barRefs.swatchesWrap, "aria-label", m("Sketch layer"));

  setAttr(barRefs.pen, "title", m("Sketch pen (B)"));
  setAttr(barRefs.pen, "aria-label", m("Sketch pen"));
  barRefs.pen.setAttribute("aria-pressed", String(tool === "pen"));
  barRefs.pen.disabled = state.saving || state.incomplete;

  const eraserBlocked = !state.canErase;
  const eraserTitle = eraserBlocked ? m("Select a comment or draw first to erase.") : m("Sketch eraser (X)");
  setAttr(barRefs.eraser, "title", eraserTitle);
  setAttr(barRefs.eraser, "aria-label", m("Sketch eraser"));
  barRefs.eraser.setAttribute("aria-pressed", String(tool === "eraser"));
  barRefs.eraser.disabled = state.saving || eraserBlocked;

  for (const [name, b] of barRefs.swatches) {
    setAttr(b, "title", labels[name]);
    setAttr(b, "aria-label", labels[name]);
    b.setAttribute("aria-pressed", String(activeLayer === name));
    b.disabled = state.saving || state.incomplete;
  }

  setAttr(barRefs.undo, "title", m("Undo"));
  setAttr(barRefs.undo, "aria-label", m("Undo"));
  barRefs.undo.disabled = !state.canUndo;

  setAttr(barRefs.redo, "title", m("Redo"));
  setAttr(barRefs.redo, "aria-label", m("Redo"));
  barRefs.redo.disabled = !state.canRedo;

  setText(barRefs.done, m("Done"));
  barRefs.done.disabled = !state.canFinish;

  setText(barRefs.cancel, m("Cancel"));
  barRefs.cancel.disabled = state.saving;

  const noteText = state.error || (tool === "eraser" && eraserBlocked ? m("Select a comment or draw first to erase.") : "");
  setText(barRefs.note, noteText);
  barRefs.note.classList.toggle("error", Boolean(state.error));
  barRefs.note.hidden = !noteText;

  if (penBarButton) {
    penBarButton.hidden = Boolean(shell && !shell.editComments);
    penBarButton.setAttribute("aria-pressed", String(tool === "pen"));
    penBarButton.classList.toggle("on", tool === "pen");
  }
  const syncPanelLayer = () => {
    const panelSketch = document.querySelector(".comment-sketch");
    if (panelSketch) panelSketch.dataset.layer = layerKey(sketchState().layer);
  };
  syncPanelLayer();
  queueMicrotask(syncPanelLayer);
}

penBarButton?.addEventListener("click", () => toggleCommentTool("pen"));

function cancelActiveSketchStroke(releaseCapture = true) {
  if (!press || !isSketchTool(press.kind)) return;
  if (releaseCapture && canvas.hasPointerCapture(press.id)) {
    try { canvas.releasePointerCapture(press.id); } catch { /* capture already lost */ }
  }
  press = null;
  setSketchPreview(null);
  cancelStroke();
}

/** Put a tool on, or off when it is on already: the command of the same name. */
export function toggleCommentTool(kind) {
  if (!TOOLS.includes(kind) || !doc || !view) return;
  if (tool === kind) return stopTool();
  stopTool();
  clearDrawnMark();
  tool = kind;
  canvas.classList.add("comment-tool");
  canvas.classList.toggle("sketch-pen", kind === "pen");
  canvas.classList.toggle("sketch-eraser", kind === "eraser");
  if (isSketchTool(kind)) {
    hint.hidden = true;
  } else {
    setText(hint, HINT[kind]());
    hint.hidden = false;
  }
  setCheck(COMMAND[kind], true);
  renderSketchToolbar();
}

/** Put the tool away, and any press being drawn with it; keeps committed sketch drafts. */
export function stopTool() {
  if (press) {
    if (isSketchTool(press.kind)) {
      cancelActiveSketchStroke();
    } else {
      if (canvas.hasPointerCapture(press.id)) canvas.releasePointerCapture(press.id);
      press = null;
      if (!drawn) setCommentDraft(null);
    }
  }
  if (!tool) {
    renderSketchToolbar();
    return;
  }
  setCheck(COMMAND[tool], false);
  tool = null;
  activeTouches.clear();
  touchNav.clear();
  canvas.classList.remove("comment-tool", "sketch-pen", "sketch-eraser");
  hint.hidden = true;
  renderSketchToolbar();
}

/** A point of the canvas, in the drawing's pixels, then in the scene's units, y up. */
function sceneAt({ x, y }) {
  const scale = doc.levels[current].scale;
  return [(view.x + x / view.k) / scale, -(view.y + y / view.k) / scale];
}

const local = (e) => {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};

/** A number as a statement writes it: at most two places, no "-0". */
const n = (v) => String(Math.round(v * 100) / 100 + 0);
const pt = ([x, y]) => `(${n(x)}, ${n(y)})`;
const rounded = ([x, y]) => [Number(n(x)), Number(n(y))];

/** The mark of a press, as the layer draws it and as a record writes it; null for one too small. */
function markOf(kind, start, end) {
  const a = rounded(sceneAt(start)), b = rounded(sceneAt(end));
  if (kind === "point") {
    return { mark: { kind: "CIRCLE", points: [b], text: null, params: { radius: POINT_RADIUS } }, statement: `${pt(b)} @CIRCLE(radius=${POINT_RADIUS})` };
  }
  if (Math.hypot(end.x - start.x, end.y - start.y) < LEAST) return null;
  if (kind === "arrow") {
    return { mark: { kind: "LINE", points: [a, b], text: null, params: { arrow: "end" } }, statement: `@LINE(arrow="end") {${pt(a)} ${pt(b)}}` };
  }
  const lo = [Math.min(a[0], b[0]), Math.min(a[1], b[1])], hi = [Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  if (Math.abs(end.x - start.x) < LEAST || Math.abs(end.y - start.y) < LEAST) return null;
  return { mark: { kind: "RECTANGLE", points: [lo, hi], text: null, params: {} }, statement: `@RECTANGLE {${pt(lo)} ${pt(hi)}}` };
}

/** What a mark is about: the object under its point, else the object selected, else the level (null). */
function anchorAt(p) {
  const { hits } = hitsAt(doc.levels[current], view, p, { flylines: false });
  const under = hits.length ? objectsOf(hits).map(anchorOf).find((a) => a !== null) : undefined;
  if (under !== undefined) return { about: under, object: objectsOf(hits).find((k) => anchorOf(k) === under) };
  const chosen = anchorOf(selected);
  return { about: chosen, object: chosen === null ? null : selected };
}

function pointerSamples(e) {
  const list = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : null;
  return list && list.length ? list : [e];
}

// the tool takes the press before the drawing pans or selects: on the canvas, before its own handlers
canvas.addEventListener("pointerdown", (e) => {
  if (!tool || e.target.closest?.(canvasControls)) return;
  if (e.pointerType === "touch" && touchNav.has(e.pointerId)) return;

  if (isSketchTool(tool)) {
    if (e.pointerType === "touch") {
      // Own the first touch even when no stroke can start. Otherwise the SVG
      // implicitly captures it until the second finger starts navigation.
      try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      const point = { pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY };
      activeTouches.set(e.pointerId, point);
      // Already in multi-touch navigation (e.g. one finger lifted, second returns): pass straight to drawing.js.
      if (touchNav.size > 0) {
        touchNav.add(e.pointerId);
        return;
      }
      // Second finger lands (whether a stroke is active or pen/eraser was blocked): cancel any stroke and hand off all active fingers.
      if (activeTouches.size >= 2) {
        if (press?.pointerType === "touch") cancelActiveSketchStroke(false);
        const incoming = [...activeTouches.values()].filter((p) => !touchNav.has(p.pointerId));
        for (const p of incoming) touchNav.add(p.pointerId);
        handoffTouch(incoming);
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
    }
    // Middle button pans and right button box-zooms in drawing.js.
    if (e.button === 1 || e.button === 2) return;
    const stylusEraser = e.pointerType === "pen" && (e.button === 5 || (e.buttons & 32) !== 0);
    if (e.button !== 0 && !stylusEraser) return;
    if (!doc || !view) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (press) return;

    const strokeKind = stylusEraser ? "eraser" : tool;
    const before = sketchState();
    if (strokeKind === "eraser") {
      if (!before.canErase || !beginStroke("eraser")) {
        renderSketchToolbar();
        return;
      }
      hideTip();
      canvas.focus({ preventScroll: true });
      try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      const sc = sceneAt(local(e));
      const scale = doc.levels[current].scale;
      const radius = ERASER_PX / (view.k * scale);
      const origin = before.origin;
      const off = [sc[0] - origin[0], sc[1] - origin[1]];
      const step = eraseMarks(before.marks, [off], radius);
      press = {
        id: e.pointerId,
        pointerType: e.pointerType,
        kind: "eraser",
        origin,
        layer: before.layer,
        radius,
        lastOff: off,
        currentMarks: step.marks,
        changed: step.changed,
        lastClient: { x: e.clientX, y: e.clientY },
      };
      setSketchPreview({ kind: "eraser", marks: press.currentMarks, origin, layer: press.layer, cursor: sc, radius });
      return;
    }

    if (!beginStroke("pen")) {
      renderSketchToolbar();
      return;
    }
    const active = sketchState();
    hideTip();
    canvas.focus({ preventScroll: true });
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    const sc = sceneAt(local(e));
    press = {
      id: e.pointerId,
      pointerType: e.pointerType,
      kind: "pen",
      origin: active.origin,
      baseMarks: active.marks,
      layer: active.layer,
      points: [sc],
      lastClient: { x: e.clientX, y: e.clientY },
    };
    setSketchPreview({ kind: "pen", points: press.points, layer: press.layer });
    return;
  }

  if (e.button === 2) {
    e.preventDefault();
    e.stopImmediatePropagation();
    stopTool();
    return;
  }
  if (e.button !== 0 || !doc || !view) return; // the middle button still pans
  e.preventDefault();
  e.stopImmediatePropagation();
  if (press) return; // a second finger draws nothing
  hideTip();
  canvas.focus({ preventScroll: true });
  canvas.setPointerCapture(e.pointerId);
  const p = local(e);
  press = { id: e.pointerId, start: p, end: p };
  if (tool === "point") setCommentDraft(markOf("point", p, p).mark);
}, { capture: true });

// a move goes on to the drawing, which says where the pointer is; the press is the tool's, so it pans nothing
canvas.addEventListener("pointermove", (e) => {
  if (e.pointerType === "touch" && activeTouches.has(e.pointerId)) {
    activeTouches.set(e.pointerId, { pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY });
    if (touchNav.has(e.pointerId)) return;
  }
  if (!press || e.pointerId !== press.id) return;
  if (isSketchTool(press.kind)) {
    press.lastClient = { x: e.clientX, y: e.clientY };
    const samples = pointerSamples(e);
    if (press.kind === "pen") {
      for (const ev of samples) {
        const sc = sceneAt(local(ev));
        const prev = press.points[press.points.length - 1];
        if (!prev || prev[0] !== sc[0] || prev[1] !== sc[1]) press.points.push(sc);
      }
      setSketchPreview({ kind: "pen", points: press.points, layer: press.layer });
    } else {
      const [ox, oy] = press.origin;
      const trail = [press.lastOff];
      let lastScene = null;
      for (const ev of samples) {
        lastScene = sceneAt(local(ev));
        trail.push([lastScene[0] - ox, lastScene[1] - oy]);
      }
      const step = eraseMarks(press.currentMarks, trail, press.radius);
      press.currentMarks = step.marks;
      press.changed ||= step.changed;
      press.lastOff = trail[trail.length - 1];
      setSketchPreview({
        kind: "eraser", marks: press.currentMarks, origin: press.origin,
        layer: press.layer, cursor: lastScene, radius: press.radius,
      });
    }
    return;
  }
  press.end = local(e);
  const made = markOf(tool, tool === "point" ? press.end : press.start, press.end);
  setCommentDraft(made?.mark ?? null);
}, { capture: true });

// no names on hover while a tool is on: on the document, after the drawing's own handler, which shows them
document.addEventListener("pointermove", (e) => {
  if ((tool || press) && canvas.contains(e.target)) hideTip();
});

canvas.addEventListener("pointerup", (e) => {
  if (e.pointerType === "touch") {
    activeTouches.delete(e.pointerId);
    if (touchNav.delete(e.pointerId)) return;
  }
  if (!press || e.pointerId !== press.id) return;
  e.stopImmediatePropagation();
  if (isSketchTool(press.kind)) {
    const finished = press;
    if (canvas.hasPointerCapture(finished.id)) {
      try { canvas.releasePointerCapture(finished.id); } catch { /* ignore */ }
    }
    press = null;
    setSketchPreview(null);
    if (finished.kind === "pen") {
      const sc = sceneAt(local(e));
      const prev = finished.points[finished.points.length - 1];
      if (!prev || prev[0] !== sc[0] || prev[1] !== sc[1]) finished.points.push(sc);
      const scale = doc?.levels[current]?.scale || 1;
      const tolerance = Math.max(0.01, PEN_EPSILON_PX / ((view?.k || 1) * scale));
      const used = countMarkPoints(finished.baseMarks);
      const remaining = MAX_POINTS_PER_COMMENT - used;
      if (finished.baseMarks.length >= MAX_MARKS_PER_COMMENT || remaining < 2) {
        const over = buildStrokeMark(finished.points.slice(0, 1), { origin: finished.origin, tolerance });
        finishStroke(over ? [...finished.baseMarks, over] : finished.baseMarks);
      } else {
        const mark = buildStrokeMark(finished.points, {
          origin: finished.origin,
          tolerance,
          maxPoints: Math.min(MAX_POINTS_PER_STROKE, remaining),
        });
        if (mark) finishStroke([...finished.baseMarks, mark]);
        else cancelStroke();
      }
    } else {
      const [ox, oy] = finished.origin;
      const sc = sceneAt(local(e));
      const step = eraseMarks(finished.currentMarks, [finished.lastOff, [sc[0] - ox, sc[1] - oy]], finished.radius);
      const nextMarks = step.marks;
      const changed = finished.changed || step.changed;
      if (changed) finishStroke(nextMarks);
      else cancelStroke();
    }
    return;
  }

  const kind = tool;
  const { start, end } = press;
  if (canvas.hasPointerCapture(press.id)) canvas.releasePointerCapture(press.id);
  press = null;
  const made = markOf(kind, kind === "point" ? end : start, end);
  if (!made) {
    setCommentDraft(null); // too small: the tool stays on for another try
    return;
  }
  stopTool();
  drawn = { ...made, level: levelKey() };
  setCommentDraft(made.mark);
  const at = kind === "rectangle" ? { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 } : end;
  window.dispatchEvent(new CustomEvent("comment-compose", { detail: { ...anchorAt(at), drawn: true } }));
}, { capture: true });

for (const type of ["pointercancel", "lostpointercapture"]) {
  canvas.addEventListener(type, (e) => {
    if (type === "lostpointercapture" && e.target !== canvas) return;
    if (e.pointerType === "touch") {
      activeTouches.delete(e.pointerId);
      if (touchNav.delete(e.pointerId)) return;
    }
    if (!press || e.pointerId !== press.id) return;
    e.stopImmediatePropagation();
    if (isSketchTool(press.kind)) {
      cancelActiveSketchStroke();
      return;
    }
    press = null;
    if (!drawn) setCommentDraft(null);
  }, { capture: true });
}

// a click the tool took selects nothing; a double click does not fit the drawing
for (const type of ["click", "dblclick"]) {
  canvas.addEventListener(type, (e) => {
    if ((tool || press) && !e.target.closest?.(canvasControls)) e.stopImmediatePropagation();
  }, { capture: true });
}

window.addEventListener("keydown", (e) => {
  if (modal()) return;
  if (e.key === "Escape" && (tool || sketchState().mode === "selected")) {
    // Let the panel comment-tool flyout handle Escape first so dismissing it keeps the active tool.
    if ($("minimal-comment-flyout")?.hidden === false) return;
    if (!tool && e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]")) return;
    if (sketchState().mode === "selected") cancelSketch();
    e.preventDefault();
    e.stopImmediatePropagation();
    stopTool();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && isSketchTool(tool)) {
    if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]")) return;
    const key = e.key.toLowerCase();
    if (key === "z") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.shiftKey) redoSketch();
      else undoSketch();
    } else if (key === "y" && !e.shiftKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      redoSketch();
    }
  }
}, { capture: true });

// another level puts the tool and the mark away; the same level read again, as after a change, keeps the mark
window.addEventListener("viewer-level", () => {
  activeTouches.clear();
  touchNav.clear();
  stopTool();
  if (drawn && drawn.level !== levelKey()) clearDrawnMark();
  renderSketchToolbar();
});
window.addEventListener("blur", () => {
  activeTouches.clear();
  touchNav.clear();
});
for (const type of ["pointerup", "pointercancel"]) {
  window.addEventListener(type, (e) => {
    if (e.pointerType !== "touch") return;
    activeTouches.delete(e.pointerId);
    touchNav.delete(e.pointerId);
  });
}
window.addEventListener("document-shown", renderSketchToolbar);
window.addEventListener("sketch-changed", renderSketchToolbar);
window.addEventListener("comments-changed", () => {
  renderLayersBar();
  renderSketchToolbar();
});
window.addEventListener("language-changed", () => {
  renderLayersBar();
  renderSketchToolbar();
});
queueMicrotask(() => {
  renderLayersBar();
  renderSketchToolbar();
});
