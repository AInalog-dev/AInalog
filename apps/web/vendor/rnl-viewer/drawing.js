import { append, m, setAttr, setText } from "./i18n.js";
// The drawing: one level at a time, as the SVG the core drew. The view moves by changing the SVG's
// viewBox; a click selects what it hits, found from the boxes, pins, wires and labels of the level
// (hits.js), or lists what it hits for the user to choose (picker.js); the pointer resting on an
// instance or a net shows its name (hover.js). The selection is marked over the drawing, with the
// labels attached to it, and a selected subcircuit instance gets the open badge. The grid under it
// follows the view, and the status bar shows where the pointer is in the scene.

import { current, doc, selected, selectedAsUsage, setCurrent, setPath } from "./state.js";
import { colourDrawing } from "./background.js";
import { paintGrid } from "./grid.js";
import { updateHierarchy } from "./hierarchy.js";
import { setModuleShown } from "./level-tree.js";
import { hideEntryPage, showEntryPage } from "./entry-page.js";
import { flylinesShown } from "./flylines.js";
import { boxAt, hitsAt, nameOf, objectsOf } from "./hits.js";
import { hideTip, hoverNamesOn, hoverRolesOn, showTip } from "./hover.js";
import { roleNote } from "./usage-table.js";
import { closePicker, openPicker } from "./picker.js";
import { selectSketch } from "./comment-sketch.js";
import { clearSelection, select } from "./selection.js";
import { canOpen, descend, updatePath } from "./subcircuits.js";
import { hideParams, updateParams } from "./params.js";
import { markUnplaced, scopeSource } from "./text.js";
import { renderUnplaced } from "./unplaced.js";
import { showUnplacedBar, unplacedLine } from "./unplaced-bar.js";
import { oldVersion, setOldShown, showOldVersion } from "./old-version.js";
import { currentSource } from "./open.js";
import { $, clamp, svgElement } from "./util.js";
import { paintUsages, usageAt, usagesAt } from "./usages.js";
import { skeletonAt } from "./skeleton-lines.js";
import { TOUCH_CLICK_MS, touchGestures } from "./touch-gestures.js";

const canvas = $("canvas");

/** Take away the module of Verilog-A shown in place of a drawing (module-view.js), and the entry page (entry-page.js). */
function hideModule() {
  $("module-card").hidden = true;
  setModuleShown(null);
  hideEntryPage();
}

const MIN_ZOOM = 0.02;
const MAX_ZOOM = 50;
const FIT_MARGIN = 24; // pixels around the drawing when it is fitted
const CLICK_SLOP = 4; // pixels a press may move and still be a click
const BADGE_GAP = 4; // CSS pixels from the box's top-right corner to the badge's bottom-left
let svg = null; // the <svg> element of the level drawn
let overlay = null; // the selection marks drawn over it
let groups = new Map(); // data-id -> the SVG groups that draw it
let extent = null; // the drawing's own viewBox: {x, y, w, h}
export let view = null; // the view: top-left corner in drawing units, and pixels per unit (k)
let scale = 1; // drawing units (SVG pixels) per unit of the scene: the level's scale, from the Document
let size = { w: 0, h: 0 }; // the canvas size the view was last applied to
let press = null; // a mouse press on the drawing: where, and whether it became a drag
let pointer = null; // where the pointer is on the canvas, in its pixels, while it is over it
let badgeAt = null; // the drawing point of the open badge: a selected subcircuit's box corner
const zoomBox = document.createElement("div");
zoomBox.className = "zoom-box";
zoomBox.hidden = true;
append(canvas, zoomBox);

/**
 * Draw level `i`, with a view kept for it or else fitted. The hierarchy path that leads to it is set
 * already (subcircuits.js); the bar above the drawing shows it.
 */
export function showLevel(i, keptView) {
  cancelGesture();
  hideModule();
  setCurrent(i);
  notice("");
  const lv = doc.levels[i];
  // a file of an earlier version of the language, none of whose RNL is read: the page says which viewer reads it, and
  // nothing offers to solve it (no status of what a solver would place, no Solve: commands.js)
  const old = oldVersion(doc, i, currentSource());
  setOldShown(!!old);
  const status = lv.status && !old ? m`Not drawn without a solver: ${lv.status}` : "";
  setText($("level-kind"), i === 0 ? m("top level") : lv.kind === "subckt" ? m("subcircuit") : m("file level"));
  setText($("status"), status);
  setAttr($("status"), "title", status);
  if (svg) svg.remove();
  svg = null;
  overlay = null;
  groups = new Map();
  closePicker();
  hideTip();
  updateHierarchy();
  updatePath();
  updateParams();
  scopeSource(i);
  markUnplaced(i);
  renderUnplaced();
  badgeAt = null;
  positionBadge();
  scale = lv.scale;
  if (lv.empty || old) {
    paintUsages(null, null, groups);
    view = null;
    paintGrid(null);
    showPointer();
    setText($("zoom"), "");
    showUnplacedBar(null);
    if (old) {
      showOldVersion($("empty"), old);
      $("empty").hidden = false;
      window.dispatchEvent(new Event("viewer-level"));
      return;
    }
    setText($("empty"), emptyMessage(lv));
    // nothing drawn because nothing has a position yet: the page offers the solve, not a bar
    const line = unplacedLine(lv);
    if (line) $("empty").append(document.createElement("br"), line);
    // an entry that only includes other files: the subcircuits nothing calls, in place of the message
    $("empty").hidden = showEntryPage(i);
    window.dispatchEvent(new Event("viewer-level"));
    return;
  }
  const parsed = new DOMParser().parseFromString(lv.svg, "image/svg+xml");
  const el = document.importNode(parsed.documentElement, true);
  const box = (el.getAttribute("viewBox") || "").split(/[\s,]+/).map(Number);
  extent = box.length === 4 && box.every(Number.isFinite)
    ? { x: box[0], y: box[1], w: box[2], h: box[3] }
    : { x: 0, y: 0, w: Number(el.getAttribute("width")) || 200, h: Number(el.getAttribute("height")) || 60 };
  el.removeAttribute("width");
  el.removeAttribute("height");
  el.setAttribute("preserveAspectRatio", "xMinYMin meet");
  colourDrawing(el);
  for (const g of el.querySelectorAll("[data-id]")) {
    const id = g.getAttribute("data-id");
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(g);
  }
  overlay = document.createElementNS("http://www.w3.org/2000/svg", "g");
  overlay.setAttribute("class", "overlay");
  overlay.setAttribute("pointer-events", "none");
  append(el, overlay);
  $("empty").hidden = true;
  showUnplacedBar(lv);
  svg = el;
  append(canvas, svg);
  if (keptView) {
    view = keptView;
    apply();
  } else {
    fit();
  }
  paintDrawingSelection();
  window.dispatchEvent(new Event("viewer-level"));
}

/**
 * Why a level shows nothing: its objects have no position yet, or it has no objects at all, when
 * the netlist's other levels are in the Hierarchy.
 */
function emptyMessage(lv) {
  // the file opened is no netlist, which the core does not read
  if (doc.dialect === "text") return m("This file is not a netlist. It is shown as text.");
  if (lv.unplaced.length > 0) return m("Nothing on this level has a position yet, so nothing is drawn.");
  const none = m("This level has no objects, so nothing is drawn.");
  return doc.levels.length > 1 ? m`${none} The subcircuits of this netlist are in the Hierarchy.` : none;
}

/** The line in the status bar that says why this level is shown; showing another level takes it away. */
export function notice(text) {
  const el = $("notice");
  setText(el, text);
  el.hidden = text === "";
}

export function clearDrawing(message) {
  hideModule();
  setOldShown(false);
  paintUsages(null, null, groups);
  cancelGesture();
  notice("");
  closePicker();
  hideTip();
  if (svg) svg.remove();
  svg = null;
  overlay = null;
  view = null;
  if (message === undefined) {
    $("empty").replaceChildren();
    append(
      $("empty"),
      m("Open a SPICE or Spectre netlist with File › Open File (Ctrl+O)."),
      document.createElement("br"),
      m("Drag to move the view, scroll to zoom, click a symbol or a wire to find it in the netlist."),
    );
  } else {
    setText($("empty"), message);
  }
  $("empty").hidden = false;
  showUnplacedBar(null);
  setPath([]);
  updatePath();
  hideParams();
  setText($("level-kind"), "");
  badgeAt = null;
  positionBadge();
  paintGrid(null);
  showPointer();
  setText($("status"), "");
  setText($("zoom"), "");
  setText($("selection"), "");
  renderUnplaced();
  window.dispatchEvent(new Event("viewer-level"));
}

function canvasSize() {
  return { w: canvas.clientWidth || 1, h: canvas.clientHeight || 1 };
}

function apply() {
  if (!svg || !view) return;
  size = canvasSize();
  svg.setAttribute("viewBox", `${view.x} ${view.y} ${size.w / view.k} ${size.h / view.k}`);
  setText($("zoom"), `${Math.round(view.k * 100)}%`);
  positionBadge();
  paintGrid(view, scale);
  paintUsages(svg, view, groups);
  showPointer();
}

/**
 * Show where the pointer is in the scene, x and y with y up, to the digits the zoom tells apart: the
 * last is worth 1 to 10 pixels. Nothing while the pointer is off the drawing.
 */
function showPointer() {
  const el = $("pointer");
  if (!pointer || !view) {
    setText(el, "");
    return;
  }
  const digits = clamp(Math.ceil(Math.log10(view.k * scale)) - 1, 0, 3);
  // no "-0.0" for a point a little below 0
  const fixed = (v) => (Number(v.toFixed(digits)) || 0).toFixed(digits);
  const x = (view.x + pointer.x / view.k) / scale;
  const y = -(view.y + pointer.y / view.k) / scale;
  setText(el, `x ${fixed(x)}, y ${fixed(y)}`);
}

// Compact embeds frame painted ink instead of the renderer's paper margin and font line boxes.
// Text's getBBox includes the font's ascender/descender space, even for three capital letters.
let inkMeasure = null;
function inkExtent() {
  const inverse = svg.getCTM()?.inverse();
  if (!inverse) return extent;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const el of svg.querySelectorAll("path, circle, ellipse, line, polyline, polygon, rect, text")) {
    if (el.classList.contains("backdrop") || el.closest(".overlay, .usage-overlays, .usage-underlays, .origin-marks, .net-labels, .layout-table, .skeleton-lines")) continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || (style.fill === "none" && style.stroke === "none")) continue;
    let { x, y, width, height } = el.getBBox();
    if (el.localName === "text") {
      inkMeasure ||= document.createElement("canvas").getContext("2d");
      inkMeasure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      inkMeasure.fontKerning = "none";
      const metrics = inkMeasure.measureText(el.textContent);
      const advance = el.textLength.baseVal.value || metrics.width;
      const stretch = metrics.width ? advance / metrics.width : 1;
      const anchor = style.textAnchor === "middle" ? advance / 2 : style.textAnchor === "end" ? advance : 0;
      x = (el.x.baseVal[0]?.value || 0) - anchor - metrics.actualBoundingBoxLeft * stretch;
      y = (el.y.baseVal[0]?.value || 0) - metrics.actualBoundingBoxAscent;
      width = (metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight) * stretch;
      height = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
    }
    const half = style.stroke === "none" ? 0 : parseFloat(style.strokeWidth) / 2;
    if (!width && !height && !half) continue;
    const matrix = inverse.multiply(el.getCTM());
    for (const point of [[x - half, y - half], [x + width + half, y - half],
      [x - half, y + height + half], [x + width + half, y + height + half]]) {
      const p = new DOMPoint(...point).matrixTransform(matrix);
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
    }
  }
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : extent;
}

const cleanZero = (n) => (n === 0 ? 0 : n);

function fitMetrics() {
  const { w, h } = canvasSize();
  const style = getComputedStyle(canvas);
  const padding = parseFloat(style.getPropertyValue("--fit-margin"));
  const margin = Number.isFinite(padding) ? Math.max(0, padding) : FIT_MARGIN;
  const box = style.getPropertyValue("--fit-content").trim() === "1" ? inkExtent() : extent;
  const k = clamp(Math.min((w - 2 * margin) / (box.w || 1), (h - 2 * margin) / (box.h || 1)), MIN_ZOOM, MAX_ZOOM);
  return { box, w, h, k };
}

/** The zoom multiplier `fit()` would apply for the current canvas size; null with no drawing. */
export function fitScale() {
  return svg && extent ? fitMetrics().k : null;
}

/** Default CSS-pixel padding used when focusing an object so it stays framed with surrounding context. */
export function focusPadding() {
  const { w, h } = canvasSize();
  const minSide = Math.min(w, h);
  const half = Math.max(0, Math.floor(minSide / 2) - 1);
  return Math.min(half, Math.max(FIT_MARGIN, Math.round(minSide * 0.15)));
}

export function fit() {
  cancelGesture();
  if (!svg) return;
  const { box, w, h, k } = fitMetrics();
  view = { k, x: box.x - (w / k - box.w) / 2, y: box.y - (h / k - box.h) / 2 };
  apply();
}

/** The current viewport in scene units (y up); null when no drawing is shown. */
export function viewState() {
  if (!svg || !view || !(scale > 0)) return null;
  const { w, h } = canvasSize();
  const x0 = cleanZero(view.x / scale);
  const x1 = cleanZero((view.x + w / view.k) / scale);
  const y0 = cleanZero(-(view.y + h / view.k) / scale);
  const y1 = cleanZero(-view.y / scale);
  return {
    center: [cleanZero((x0 + x1) / 2), cleanZero((y0 + y1) / 2)],
    bounds: [x0, y0, x1, y1],
    zoom: view.k,
    fitZoom: fitScale(),
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    units: "scene",
  };
}

/**
 * Center the view on a drawing-unit box (y down), zooming in or out to fit within `padding` CSS pixels
 * unless an explicit `zoom` or relative `factor` is provided.
 */
export function fitDrawingBox({ x0, y0, x1, y1 }, { padding, zoom, factor, pointFallbackZoom } = {}) {
  if (!svg || !view || !(scale > 0)) return null;
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  const bw = maxX - minX;
  const bh = maxY - minY;
  let k;
  if (zoom !== undefined) {
    k = zoom;
  } else if (factor !== undefined) {
    k = view.k * factor;
  } else if (bw === 0 && bh === 0) {
    k = pointFallbackZoom ?? Math.max(view.k, (fitScale() ?? view.k) * 2);
  } else {
    const { w, h } = canvasSize();
    const pad = padding === undefined ? FIT_MARGIN : padding;
    const availW = Math.max(1, w - 2 * pad);
    const availH = Math.max(1, h - 2 * pad);
    k = Math.min(bw > 0 ? availW / bw : Infinity, bh > 0 ? availH / bh : Infinity);
  }
  showView({ center: [(minX + maxX) / 2, (minY + maxY) / 2], scale: k });
  return viewState();
}

/** Fit a scene-unit bounding box `[x0, y0, x1, y1]` (y up), zooming in or out as needed. */
export function fitSceneBox([x0, y0, x1, y1], options = {}) {
  if (!svg || !view || !(scale > 0)) return null;
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  return fitDrawingBox({ x0: minX * scale, y0: -maxY * scale, x1: maxX * scale, y1: -minY * scale }, options);
}

/** Update the viewport center (scene units, y up) and/or zoom (absolute `zoom` or relative `factor`). */
export function setSceneView({ center, zoom, factor } = {}) {
  if (!svg || !view || !(scale > 0)) return null;
  const currentCenter = viewCentre();
  const target = center ? [center[0] * scale, -center[1] * scale] : currentCenter.center;
  const k = zoom !== undefined ? zoom : factor !== undefined ? view.k * factor : view.k;
  showView({ center: target, scale: k });
  return viewState();
}

/**
 * The view as a manifest records it (export of a project's display settings): the point at the
 * centre of the canvas, in the drawing's units, and the pixels per unit; null with no drawing.
 */
export function viewCentre() {
  if (!view) return null;
  const { w, h } = canvasSize();
  return { center: [view.x + w / (2 * view.k), view.y + h / (2 * view.k)], scale: view.k };
}

/** Show the drawing centred on `center`, in its units, at `scale` pixels per unit, as a manifest names a view. */
export function showView({ center, scale }) {
  cancelGesture();
  if (!svg) return;
  const { w, h } = canvasSize();
  const k = clamp(scale, MIN_ZOOM, MAX_ZOOM);
  view = { k, x: center[0] - w / (2 * k), y: center[1] - h / (2 * k) };
  apply();
}

/** Bring the selection into the middle of the view, zoomed out as far as it needs to be all in it. */
export function showSelection() {
  cancelGesture();
  if (!svg || !view || selected === null) return;
  // (a flyline the page hides is not part of what is selected)
  const points = doc.levels[current].hits
    .filter((h) => h.objects.includes(selected) && (h.kind !== "flyline" || flylinesShown())).flatMap((h) => h.points);
  if (!points.length) return;
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  showBox({ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
}

/** Bring a box of the drawing, in its pixels, into the middle of the view, zoomed out as far as it needs to be all in it. */
export function showBox({ x0, y0, x1, y1 }) {
  cancelGesture();
  if (!svg || !view) return;
  const { w, h } = canvasSize();
  const k = clamp(Math.min(view.k, (w - 2 * FIT_MARGIN) / (x1 - x0 || 1), (h - 2 * FIT_MARGIN) / (y1 - y0 || 1)), MIN_ZOOM, MAX_ZOOM);
  view = { k, x: (x0 + x1) / 2 - w / (2 * k), y: (y0 + y1) / 2 - h / (2 * k) };
  apply();
}

/** Zoom by `factor` keeping the drawing point under (px, py), in canvas pixels, in place. */
function zoomAt(px, py, factor) {
  cancelGesture();
  if (!view) return;
  const k = clamp(view.k * factor, MIN_ZOOM, MAX_ZOOM);
  const ux = view.x + px / view.k;
  const uy = view.y + py / view.k;
  view = { k, x: ux - px / k, y: uy - py / k };
  apply();
}

export function zoomCenter(factor) {
  const { w, h } = canvasSize();
  zoomAt(w / 2, h / 2, factor);
}

/** Move the viewing window by a fraction of its size; arrows point toward the scene to reveal. */
export function pan(dx, dy, fraction) {
  if (!view || press) return false;
  const { w, h } = canvasSize();
  view = { ...view, x: view.x + dx * w * fraction / view.k, y: view.y + dy * h * fraction / view.k };
  hideTip();
  closePicker();
  apply();
  return true;
}

/** Abandon a drag without selecting or changing a right-button zoom rectangle's original view. */
export function cancelGesture() {
  if (!press) return false;
  const id = press.id;
  press = null;
  zoomBox.hidden = true;
  canvas.classList.remove("dragging");
  if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  return true;
}

function canvasPoint(e) {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (!view) return;
    hideTip();
    const p = canvasPoint(e);
    const r = canvas.getBoundingClientRect();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * r.height : e.deltaY;
    zoomAt(p.x, p.y, Math.exp(-dy * 0.0015));
  },
  { passive: false },
);

canvas.addEventListener("pointerdown", (e) => {
  if (e.pointerType === "touch") { gestures.down(e); return; }
  if (!view || press || ![0, 1, 2].includes(e.button)) return;
  e.preventDefault();
  hideTip();
  canvas.focus({ preventScroll: true }); // so that Enter and Backspace act on the drawing
  canvas.setPointerCapture(e.pointerId);
  press = { id: e.pointerId, button: e.button, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, drag: false };
});

canvas.addEventListener("pointermove", (e) => {
  if (e.pointerType === "touch") { gestures.move(e); return; }
  pointer = canvasPoint(e);
  showPointer();
  if (!press || e.pointerId !== press.id) {
    if (!press && view) pointOut(e, pointer);
    return;
  }
  if (!press.drag && Math.hypot(e.clientX - press.x0, e.clientY - press.y0) > CLICK_SLOP) {
    press.drag = true;
    if (press.button !== 2) canvas.classList.add("dragging");
  }
  if (!press.drag) return;
  if (press.button === 2) {
    const r = canvas.getBoundingClientRect();
    const x = clamp(e.clientX, r.left, r.right), y = clamp(e.clientY, r.top, r.bottom);
    zoomBox.hidden = false;
    Object.assign(zoomBox.style, {
      left: `${Math.min(press.x0, x) - r.left}px`, top: `${Math.min(press.y0, y) - r.top}px`,
      width: `${Math.abs(x - press.x0)}px`, height: `${Math.abs(y - press.y0)}px`,
    });
    return;
  }
  view = { ...view, x: view.x - (e.clientX - press.x) / view.k, y: view.y - (e.clientY - press.y) / view.k };
  press.x = e.clientX;
  press.y = e.clientY;
  apply();
});

function endPress(e, cancelled) {
  if (!press || e.pointerId !== press.id) return;
  const click = !press.drag && press.button === 0 && !cancelled;
  if (press.button === 2 && press.drag && !cancelled) {
    const r = canvas.getBoundingClientRect();
    const x = clamp(e.clientX, r.left, r.right), y = clamp(e.clientY, r.top, r.bottom);
    const w = Math.abs(x - press.x0), h = Math.abs(y - press.y0);
    if (w > CLICK_SLOP && h > CLICK_SLOP) {
      const { w: cw, h: ch } = canvasSize();
      const cx = view.x + ((x + press.x0) / 2 - r.left) / view.k;
      const cy = view.y + ((y + press.y0) / 2 - r.top) / view.k;
      const k = clamp(view.k * Math.min(cw / w, ch / h), MIN_ZOOM, MAX_ZOOM);
      view = { k, x: cx - cw / (2 * k), y: cy - ch / (2 * k) };
      apply();
    }
  }
  cancelGesture();
  if (click) clickAt(e);
}

/** A box of the drawing, in its pixels, in the canvas's pixels as it is shown now; null before a drawing is shown. */
export function onScreen({ x0, y0, x1, y1 }) {
  if (!view) return null;
  return { x0: (x0 - view.x) * view.k, y0: (y0 - view.y) * view.k, x1: (x1 - view.x) * view.k, y1: (y1 - view.y) * view.k };
}

/** The box of an object of the level shown, in the drawing's pixels, from its hits; null when it is not drawn. */
export function objectBox(k) {
  if (!doc || k === null || k === undefined) return null;
  const points = doc.levels[current].hits.filter((h) => h.objects.includes(k) && h.kind !== "flyline").flatMap((h) => h.points);
  if (!points.length) return null;
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** A click, or a tap, at the event's point: select what is there, or ask which, or clear the selection. */
function clickAt(e) {
  // a comment's badge or mark (comment-marks.js): its thread opens
  const mark = document.elementFromPoint(e.clientX, e.clientY)?.closest(".comment-marks [data-thread]")?.dataset;
  if (mark?.thread) {
    const detail = { thread: mark.thread, threadKey: mark.threadKey, recordKey: mark.recordKey };
    window.dispatchEvent(new CustomEvent("comment-mark-clicked", { detail }));
    return;
  }
  selectSketch(null);
  const { hits, blocked } = hitsAt(doc && doc.levels[current], view, canvasPoint(e), { flylines: flylinesShown() });
  const objects = hits.length ? objectsOf(hits) : !blocked ? usagesAt(canvasPoint(e)) : [];
  if (e.shiftKey && objects.some((o) => canOpen(o))) return; // Shift-double-click leaves this viewer unchanged
  if (objects.length > 1) {
    hideTip();
    openPicker(objects, e.clientX, e.clientY, (o) => select(o, "drawing"));
  } else if (objects.length === 1) select(objects[0], "drawing");
  else if (!blocked) clearSelection();
}

/** A double click, or a double tap: open the subcircuit instance there, or else fit the drawing. */
function doubleAt(e) {
  const box = boxAt(doc && doc.levels[current], view, canvasPoint(e));
  const o = box ? box.objects.find((k) => canOpen(k)) : undefined;
  if (o !== undefined) descend(o, { newWindow: e.shiftKey });
  else fit();
}

/**
 * Touch (pointerType "touch"), as a phone or a tablet gives it, is the gestures of touch-gestures.js,
 * shared with the preview of a symbol: a tap does what a click does here, a double tap what a double
 * click does, once.
 */
const gestures = touchGestures({
  element: canvas,
  view: () => view,
  setView: (v) => { view = v; apply(); },
  min: MIN_ZOOM,
  max: MAX_ZOOM,
  onDown: hideTip,
  onTap: clickAt,
  onDoubleTap: doubleAt,
});

/** Hand active touch pointers from a canvas tool to two-finger pan/zoom gestures. */
export function handoffTouch(pointers) {
  for (const p of pointers) {
    gestures.down({ preventDefault() {}, pointerId: p.pointerId, clientX: p.clientX, clientY: p.clientY });
  }
}

/**
 * The pointer moved over the drawing with no button down: the cursor says whether a click selects
 * something, and, if names are shown on hover, the box beside the pointer names what it rests on.
 */
function pointOut(e, point) {
  // a move the browser makes of a tap names nothing: a finger does not hover
  if (performance.now() - gestures.touchedAt() < TOUCH_CLICK_MS) { hideTip(); return; }
  const { hits } = hitsAt(doc && doc.levels[current], view, point, { flylines: flylinesShown() });
  canvas.classList.toggle("over-object", hits.length > 0 || usageAt(point) !== null);
  const skel = skeletonAt(view, point);
  if (skel !== null) { showTip(skel, e.clientX, e.clientY); return; }
  const name = hoverNamesOn() ? nameOf(doc, hits[0]) : null;
  if (name === null) { hideTip(); return; }
  // with View > Show Roles on Hover, the role of the object in its first usage follows its name
  const note = hoverRolesOn() ? roleNote(doc, hits[0].objects[0]) : null;
  showTip(note === null ? name : `${name} · ${note}`, e.clientX, e.clientY);
}
// a finger that lifts names nothing: a finger does not hover
const touchUp = (e, cancelled) => { gestures.up(e, cancelled); hideTip(); };
canvas.addEventListener("pointerup", (e) => (e.pointerType === "touch" ? touchUp(e, false) : endPress(e, false)));
canvas.addEventListener("pointercancel", (e) => (e.pointerType === "touch" ? touchUp(e, true) : endPress(e, true)));
canvas.addEventListener("lostpointercapture", (e) => {
  if (e.target !== canvas) return; // a child handed its capture to the canvas
  if (e.pointerType === "touch") touchUp(e, true);
  else endPress(e, true);
});
window.addEventListener("blur", cancelGesture);
canvas.addEventListener("pointerleave", () => {
  pointer = null;
  showPointer();
  hideTip();
});
// no autoscroll on the middle button, no page menu on the drawing
canvas.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
// a double click opens a subcircuit instance, and fits the drawing anywhere else; one the browser
// makes of two taps is left out, as the page told the double tap itself
canvas.addEventListener("dblclick", (e) => {
  if (e.target.closest("#enter-badge") || performance.now() - gestures.touchedAt() < TOUCH_CLICK_MS) return;
  doubleAt(e);
});

// keep the middle of the view in place when the window or a panel changes size
new ResizeObserver(() => {
  if (!view) return;
  const now = canvasSize();
  view = { ...view, x: view.x + (size.w - now.w) / (2 * view.k), y: view.y + (size.h - now.h) / (2 * view.k) };
  apply();
}).observe(canvas);

// ------------------------------------------------------------------ the selection

export function paintDrawingSelection() {
  badgeAt = null;
  positionBadge();
  lower();
  if (!svg) return;
  for (const g of svg.querySelectorAll(".sel")) g.classList.remove("sel");
  overlay.replaceChildren();
  paintUsages(svg, view, groups);
  if (selected === null) return;
  const kind = doc.objects[selected].kind;
  const isInstance = kind === "instance";
  for (const h of doc.levels[current].hits) {
    if (!h.objects.includes(selected)) continue;
    if (h.id) for (const g of groups.get(h.id) || []) g.classList.add("sel");
    if (h.kind === "label") {
      // the labels of the selected object are marked too, also those whose group is not theirs alone
      const [[x0, y0], [x1, y1]] = h.points;
      const r = svgElement("rect", { x: x0 - 1.5, y: y0 - 1.5, width: x1 - x0 + 3, height: y1 - y0 + 3, class: "label" });
      append(overlay, r);
    } else if (h.kind === "box" && h.objects[0] === selected) {
      const [[x0, y0], [x1, y1]] = h.points;
      if (isInstance && canOpen(selected) && !badgeAt) badgeAt = [x1, y0];
      const r = svgElement("rect", { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
      r.setAttribute("vector-effect", "non-scaling-stroke");
      append(overlay, r);
    } else if (h.kind === "pin" && kind === "net") {
      const c = svgElement("circle", { cx: h.points[0][0], cy: h.points[0][1], r: 3.2 });
      c.setAttribute("vector-effect", "non-scaling-stroke");
      append(overlay, c);
    }
  }
  // the object and its texts are drawn over the usages' frames and titles, not under them; a selected usage's own frame
  // is already over the drawing
  if (!selectedAsUsage) lift();
  stack();
  positionBadge();
}

/**
 * The selected object's groups of the drawing, with a comment in the place of each in the drawing, so that they go back
 * to it. They are taken out of the drawing and put over the layer of the usages (usages.js).
 */
let lifted = [];
function lower() {
  for (const [g, mark] of lifted) mark.replaceWith(g);
  lifted = [];
}
function lift() {
  for (const g of svg.querySelectorAll(":scope > g.sel")) {
    const mark = document.createComment("");
    g.replaceWith(mark);
    lifted.push([g, mark]);
  }
}
/** The order of the top of the drawing: the usages' layer, over it what is lifted and the marks of the selection, the currents last. */
function stack() {
  if (!svg) return;
  const top = svg.querySelector(":scope > .current-overlays");
  for (const [g] of lifted) svg.insertBefore(g, top);
  svg.insertBefore(overlay, top);
}
// the layer of the usages is made again when a usage is shown or hidden, over what was lifted
window.addEventListener("usage-layer", stack);

/** Put the open badge on its corner of the drawing, at the same size whatever the zoom. */
function positionBadge() {
  const badge = $("enter-badge");
  if (!badgeAt || !view || !svg) {
    badge.hidden = true;
    return;
  }
  badge.hidden = false;
  badge.style.left = `${(badgeAt[0] - view.x) * view.k + BADGE_GAP}px`;
  badge.style.top = `${(badgeAt[1] - view.y) * view.k - BADGE_GAP}px`;
}

$("enter-badge").addEventListener("pointerdown", (e) => e.stopPropagation());
$("enter-badge").addEventListener("click", (e) => descend(selected, { newWindow: e.shiftKey }));
