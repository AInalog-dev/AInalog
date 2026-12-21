// View > Show Comment Marks: the marks of the comments of the level shown (2.10), drawn on a layer of the page's own over
// the drawing. Each mark is a graphic at literal coordinates, offsets in scene units from its comment's `origin`, which the
// core gives (`Comment.origin`, y up); the page puts it in the drawing's pixels at (x·scale, −y·scale). The marks are in the
// comment colour, with no style rule of the drawing, and a resolved thread's are faint; a comment whose anchor is not found
// or has no position has no origin and draws none (the Comments panel says why). The layer is not part of the drawing:
// File > Export Image asks the core for the drawing, which never has comments, so an exported image has no marks.
// `paintCommentMarks` is called with the view by `paintUsages` (usages.js), which paints the page's other layers.
// Each thread with a place on the drawing has a badge there, centred on what it is about, of the same size at
// every zoom: a click on it or on a mark opens the thread (drawing.js tells of the click, comment-float.js opens it).

import { setCheck } from "./commands.js";
import { activeThread, drawnComments, layerVisible, MAX_THREADS, recordKey, shownThreads, targetObject } from "./comments.js";
import { sketchState } from "./comment-sketch.js";
import { isSketchComment, layerKey, marksBounds } from "./sketch-geometry.js";
import { current, doc } from "./state.js";
import { clamp, load, save, svgElement } from "./util.js";

const ARROW = 0.6; // the length of an arrow head, in scene units, when `arrowsize` is not written (9.3)
const TEXT_SIZE = 1; // the size of a TEXT, in scene units, when `size` is not written

let shown = true;
let layer = null;
let drawn = null; // what the layer was made for: [svg, doc, level, revision]
let revision = 0; // changed when what is shown of the comments changes
let focused = null; // the key of the thread the panel points at
let badges = []; // each badge and the geometry of the object it marks
let zoom = 1;
let projection = null;
// One connector and highlight per open thread. A rebuild replaces its geometry.
const floating = new Map();
let pendingPaint = false;
const cardResize = new ResizeObserver((entries) => {
  for (const { target } of entries) positionLink(target.dataset.threadKey);
});
let draft = null; // a mark being drawn with a comment tool, or waiting for its words (comment-tools.js), in scene units
let draftLayer = null;
let draftSvg = null;
let sketchPreview = null; // live pen stroke or eraser preview from comment-tools.js
let sketchDraftLayer = null;
let sketchLiveLayer = null;

/** Whether the comments' marks are drawn. */
export const commentMarksShown = () => shown;

export function startCommentMarks() {
  shown = load("comment-marks-shown", true) !== false;
  setCheck("toggle-comment-marks", shown);
}

export function setCommentMarks(value, { persist = true } = {}) {
  shown = !!value;
  if (persist) save("comment-marks-shown", shown);
  setCheck("toggle-comment-marks", shown);
  window.dispatchEvent(new Event("comments-changed"));
}

export function toggleCommentMarks() {
  setCommentMarks(!shown);
}

/** Mark the thread of this key as the one the panel points at; null for none. */
export function focusCommentMarks(key) {
  focused = key;
  showFocus();
}

function showFocus() {
  if (!layer) return;
  const on = activeThread();
  for (const g of layer.querySelectorAll("g.comment")) {
    g.classList.toggle("focus", focused === g.dataset.threadKey);
    g.classList.toggle("active", on !== null && g.dataset.threadKey === on);
  }
  for (const { element: b } of badges) {
    b.classList.toggle("focus", focused === b.dataset.threadKey);
    b.classList.toggle("active", on !== null && b.dataset.threadKey === on);
  }
}

window.addEventListener("comments-changed", () => { revision++; });
window.addEventListener("comment-thread-active", showFocus);
window.addEventListener("sketch-changed", () => {
  revision++;
  if (draftSvg) paintCommentMarks(draftSvg, projection);
});

const BUBBLE = "M-8 -9h16a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-8l-4 3v-3h-4a3 3 0 0 1-3-3v-9a3 3 0 0 1 3-3z";

// The hit coordinates already include the symbol transform. Labels, flylines and the
// symbols attached to a net should not shift the centre of the object itself.
function anchorShape(thread, level) {
  const k = targetObject(doc, level.host, thread.target);
  if (k === null) return null;
  const hits = level.hits.filter((h) => h.objects.includes(k));
  const origin = thread.root.origin;
  if (origin && thread.target.startsWith("#") && thread.target.includes(":")) {
    const [x, y] = [origin[0] * level.scale, -origin[1] * level.scale];
    return { x, y, pins: [[x, y]] };
  }
  const symbol = doc.objects[k].kind === "net" ? null : hits.find((h) => h.kind === "box");
  const box = symbol?.points.flat() ?? level.usages?.find((u) => u.object === k)?.frame?.bounds;
  if (box) return { box, x: (box[0] + box[2]) / 2, y: (box[1] + box[3]) / 2 };

  const wires = hits.filter((h) => h.kind === "wire").map((h) => h.points);
  const pins = hits.filter((h) => h.kind === "pin").map((h) => h.points[0]);
  const points = wires.length ? wires.flat() : pins;
  if (!points.length) {
    const label = hits.find((h) => h.kind === "label");
    if (!label) return null;
    const [[x0, y0], [x1, y1]] = label.points;
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, box: [x0, y0, x1, y1] };
  }
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const [x, y] of points) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const x = (left + right) / 2, y = (top + bottom) / 2;
  if (!wires.length) return { x, y, pins };

  // The centre of a bent net's bounds may be empty. Project it onto the nearest segment.
  let nearest = points[0], distance = Infinity;
  for (const wire of wires) {
    for (let i = 1; i < wire.length; i++) {
      const [a, b] = wire[i - 1], dx = wire[i][0] - a, dy = wire[i][1] - b;
      const t = clamp(((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1), 0, 1);
      const u = a + t * dx, v = b + t * dy;
      const d = Math.hypot(x - u, y - v);
      if (d < distance) {
        nearest = [u, v];
        distance = d;
      }
    }
  }
  return { x: nearest[0], y: nearest[1], wires };
}

// The point tool writes this exact circle. Other circles retain their authored size and style.
function isPoint(mark) {
  return mark.kind === "CIRCLE" && mark.points.length === 1 && Number(mark.params?.radius) === 0.5
    && Object.keys(mark.params).length === 1;
}

function badgePlace(thread, level, marked) {
  const layer = layerKey(thread.comments[0].layer);
  const shape = anchorShape(thread, level);
  const first = marked.get(thread.root);
  const mark = first?.marks.find((m) => m.points.length);
  if (!mark) return shape ? { ...shape, layer } : null;
  if (!shape && isSketchComment(first)) {
    const b = first.bounds ?? marksBounds(first.marks, first.origin);
    if (b) return { x: b[2] * level.scale, y: -b[3] * level.scale, corner: true, layer };
  }
  const [dx, dy] = mark.points[0];
  const x = (first.origin[0] + dx) * level.scale, y = -(first.origin[1] + dy) * level.scale;
  return { ...(shape ?? { x, y }), point: isPoint(mark) ? [x, y] : null, layer };
}

// Draw a separate highlight so opening a badge does not replace the user's selection.
function highlightAnchor(id, item) {
  item.highlight?.remove();
  item.highlight = null;
  if (!layer || !item.place) return;
  const { box, wires, pins, layer: colorLayer } = item.place;
  if (!box && !wires && !pins) return;
  const highlight = svgElement("g", { class: "comment-anchor-highlight", "data-anchor-thread": item.card.dataset.thread, "data-thread-key": id, "data-layer": colorLayer ?? "purple" });
  item.highlight = highlight;
  if (box) {
    const [left, top, right, bottom] = box;
    const pad = 4 / zoom;
    highlight.append(svgElement("rect", {
      x: left - pad, y: top - pad, width: right - left + 2 * pad, height: bottom - top + 2 * pad, rx: pad,
    }));
  }
  for (const wire of wires ?? []) highlight.append(svgElement("polyline", { points: wire.join(" ") }));
  for (const [cx, cy] of pins ?? []) highlight.append(svgElement("circle", { cx, cy, r: 7 / zoom }));
  layer.prepend(highlight);
}

/** Leave the whole symbol or group visible beside the card, including its highlight. */
export function anchorBox(id) {
  const box = floating.get(id)?.place?.box;
  if (!box) return null;
  const [x0, y0, x1, y1] = box;
  return { x0, y0, x1, y1 };
}

export const commentCardOpen = (id) => floating.has(id);

/** Register a floating card, or remove just its marks when it closes. */
export function setCommentCard(id, card) {
  const previous = floating.get(id);
  if (previous) {
    cardResize.unobserve(previous.card);
    previous.highlight?.remove();
    previous.link?.remove();
    floating.delete(id);
  }
  if (card) {
    const place = badges.find((b) => b.element.dataset.threadKey === id)?.place;
    const item = { card, place };
    floating.set(id, item);
    cardResize.observe(card);
    if (place) {
      highlightAnchor(id, item);
      positionLink(id);
      return;
    }
  }
  // Opening or closing a filtered thread can change which marks the layer must show.
  // Coalesce registrations when a whole level is restored.
  if (!draftSvg || pendingPaint) return;
  pendingPaint = true;
  queueMicrotask(() => {
    pendingPaint = false;
    revision++;
    if (draftSvg) paintCommentMarks(draftSvg, projection);
  });
}

/** Connect the nearest card edge to its own anchor, underneath the drawing. */
export function positionLink(id) {
  const item = floating.get(id);
  if (!item) return;
  item.link?.remove();
  item.link = null;
  if (!item.place || !layer || !projection) return;
  const { card, place: { x, y, box } } = item;
  const { k, x: vx, y: vy } = projection;
  const left = vx + card.offsetLeft / k, top = vy + card.offsetTop / k;
  const a = clamp(x, left, left + card.offsetWidth / k);
  const b = clamp(y, top, top + card.offsetHeight / k);
  const dx = a - x, dy = b - y;
  if (!dx && !dy) return;
  const gap = box ? Math.min(
    dx ? (box[2] - box[0]) / (2 * Math.abs(dx)) : Infinity,
    dy ? (box[3] - box[1]) / (2 * Math.abs(dy)) : Infinity,
  ) : 0;
  if (gap >= 1) return;
  item.link = svgElement("line", {
    class: "comment-link", "data-anchor-thread": item.card.dataset.thread, "data-thread-key": id, "data-layer": item.place.layer ?? "purple",
    x1: a, y1: b, x2: x + dx * gap, y2: y + dy * gap,
  });
  drawn[0].prepend(item.link);
}

/** A thread's badge: a bubble with the number of its comments. */
function badge(thread, place) {
  const g = svgElement("g", { class: thread.resolved ? "comment-badge resolved" : "comment-badge" });
  g.dataset.thread = thread.root.id ?? "";
  g.dataset.threadKey = thread.key;
  g.dataset.layer = place.layer ?? layerKey(thread.comments[0].layer);
  g.append(svgElement("path", { d: BUBBLE }));
  const count = svgElement("text", { x: 0, y: -1.5, "text-anchor": "middle", "dominant-baseline": "central" });
  count.textContent = String(thread.comments.length);
  g.append(count);
  const title = svgElement("title", {});
  title.textContent = `${thread.root.anchor ?? ""} ${thread.comments[0].text.slice(0, 80)}`.trim();
  g.append(title);
  badges.push({ element: g, place });
  return g;
}

/** Make the marks of the level shown when something changed: `svg` null takes them away. */
export function paintCommentMarks(svg, view = null) {
  const previousZoom = zoom;
  projection = view;
  zoom = view?.k ?? 1;
  draftSvg = svg;
  paintDraft();
  paintSketchDraft();
  const level = doc?.levels[current];
  if (!svg || !shown || !level?.comments?.length) {
    layer?.remove();
    layer = null;
    for (const item of floating.values()) {
      item.link?.remove();
      item.place = null;
    }
    drawn = null;
    badges = [];
    return;
  }
  const rebuild = !drawn || drawn[0] !== svg || drawn[1] !== doc || drawn[2] !== current || drawn[3] !== revision;
  if (rebuild) {
    layer?.remove();
    layer = svgElement("g", { class: "comment-marks" });
    badges = [];
    const font = svg.getAttribute("font-family");
    if (font) layer.setAttribute("font-family", font);
    const sketch = sketchState();
    const sel = sketch.exactSelection;
    const isSketchTarget = (c) => !!sel && c.id === sel.id && doc.files[c.file_index]?.path === sel.file;
    const marked = new Map(); // a thread's first comment -> its first comment drawn (threadsOf makes new threads each call)
    for (const { thread, comment: c } of drawnComments(level, floating).drawn) {
      if (!marked.has(thread.root)) marked.set(thread.root, c);
      // While editing an existing comment's sketch, the draft layer replaces its original strokes.
      if (sketch.mode === "edit" && isSketchTarget(c)) continue;
      const cls = (thread.resolved ? "comment resolved" : "comment")
        + (sketch.mode === "selected" && isSketchTarget(c) ? " sketch-selected" : "");
      const g = svgElement("g", { class: cls });
      g.dataset.comment = c.id ?? "";
      g.dataset.recordKey = recordKey(c);
      g.dataset.thread = thread.root.id ?? "";
      g.dataset.threadKey = thread.key;
      g.dataset.layer = layerKey(c.layer);
      for (const mark of c.marks) {
        for (const el of markElements(mark, c.origin, level.scale)) {
          g.append(el);
          // a wide line that takes the pointer, along each line of the mark
          if (el.tagName !== "g" && el.tagName !== "text" && !el.classList.contains("head")) {
            const hit = el.cloneNode(false);
            hit.setAttribute("class", "hit");
            g.append(hit);
          }
        }
      }
      layer.append(g);
    }
    const marks = layer.childElementCount;
    const atPosition = new Map();
    for (const thread of shownThreads(level, floating).slice(0, MAX_THREADS)) {
      if (thread.root.id === null) continue;
      const place = badgePlace(thread, level, marked);
      if (!place) continue;
      // Multiple threads can refer to the same place. Keep the row centred and every count clickable.
      const key = [place.x, place.y].join(",");
      if (!atPosition.has(key)) atPosition.set(key, []);
      atPosition.get(key).push(place);
      layer.append(badge(thread, place));
    }
    for (const row of atPosition.values()) {
      const point = row.find((p) => p.point)?.point;
      row.forEach((place, i) => {
        place.shift = (i - (row.length - 1) / 2) * 26;
        place.point ??= point;
      });
    }
    for (const item of floating.values()) item.place = null;
    for (const { element, place } of badges) {
      const item = floating.get(element.dataset.threadKey);
      if (item) item.place = place;
    }
    if (!marks && !badges.length) layer = null;
    drawn = [svg, doc, current, revision];
    showFocus();
  }
  for (const [id, item] of floating) {
    if (rebuild || previousZoom !== zoom) highlightAnchor(id, item);
    positionLink(id);
  }
  if (!layer) return;
  // the badges keep their size on the screen at every zoom
  for (const { element, place } of badges) {
    const { x, y, point, shift, corner } = place;
    // Leave the crosshair exposed only when the centred badge would cover it.
    const overlaps = point && Math.abs((point[0] - x) * zoom - shift) < 20 && Math.abs(point[1] - y) * zoom < 18;
    const dx = corner ? (shift + 10) / zoom : shift / zoom;
    const dy = corner ? -10 / zoom : overlaps ? (point[1] < y ? 20 : -20) / zoom : 0;
    element.setAttribute("transform", `translate(${x + dx} ${y + dy}) scale(${1 / zoom})`);
  }
  if (previousZoom !== zoom) scalePoints(layer);
  if (layer.parentNode !== svg) svg.insertBefore(layer, svg.querySelector(":scope > .current-overlays"));
}

/**
 * Draw `mark`, a comment tool's mark in scene units with y up (`{ kind, points, params }`), over the drawing as a
 * draft, dashed, whether the comment marks are shown or not; null takes it away.
 */
export function setCommentDraft(mark) {
  draft = mark;
  paintDraft();
}

/** Live pen stroke or eraser preview managed by comment-tools.js. */
export function setSketchPreview(next) {
  sketchPreview = next;
  paintSketchDraft();
}

function paintSketchDraft() {
  const level = doc?.levels[current];
  sketchDraftLayer?.remove();
  sketchDraftLayer = null;
  sketchLiveLayer?.remove();
  sketchLiveLayer = null;
  if (!draftSvg || !level) return;

  const state = sketchState();
  const erasing = sketchPreview?.kind === "eraser";
  const draftMarks = erasing ? sketchPreview.marks : (state.mode === "new" || state.mode === "edit") && layerVisible(state.layer) ? state.marks : null;
  const draftOrigin = erasing ? sketchPreview.origin : state.origin;
  const draftColorLayer = layerKey(erasing ? sketchPreview.layer : state.layer);
  if (draftMarks?.length && draftOrigin) {
    sketchDraftLayer = svgElement("g", { class: "comment-marks comment-sketch-draft", "data-layer": draftColorLayer });
    for (const mark of draftMarks) {
      for (const el of markElements(mark, draftOrigin, level.scale)) sketchDraftLayer.append(el);
    }
    draftSvg.append(sketchDraftLayer);
  }

  if (sketchPreview?.kind === "pen" && sketchPreview.points?.length) {
    sketchLiveLayer = svgElement("g", { class: "comment-marks comment-sketch-live", "data-layer": layerKey(sketchPreview.layer) });
    const pts = sketchPreview.points.map(([x, y]) => [x * level.scale, -y * level.scale]);
    const pathData = pts.length === 1
      ? `M${pts[0][0]} ${pts[0][1]} L${pts[0][0]} ${pts[0][1]}`
      : `M${pts.map((q) => q.join(" ")).join(" L")}`;
    const el = svgElement("path", {
      d: pathData,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "vector-effect": "non-scaling-stroke",
    });
    sketchLiveLayer.append(el);
    draftSvg.append(sketchLiveLayer);
  } else if (erasing && sketchPreview.cursor) {
    sketchLiveLayer = svgElement("g", { class: "comment-marks comment-sketch-live" });
    const [cx, cy] = [sketchPreview.cursor[0] * level.scale, -sketchPreview.cursor[1] * level.scale];
    const ring = svgElement("circle", {
      class: "sketch-eraser-cursor",
      cx, cy, r: sketchPreview.radius * level.scale,
      "vector-effect": "non-scaling-stroke",
    });
    sketchLiveLayer.append(ring);
    draftSvg.append(sketchLiveLayer);
  }
}

function paintDraft() {
  const level = doc?.levels[current];
  if (draftLayer && draftLayer.parentNode === draftSvg && draftLayer.dataset.mark === JSON.stringify(draft)) {
    scalePoints(draftLayer);
    return;
  }
  draftLayer?.remove();
  draftLayer = null;
  if (!draft || !draftSvg || !level) return;
  draftLayer = svgElement("g", { class: "comment-marks comment-draft" });
  draftLayer.dataset.mark = JSON.stringify(draft);
  for (const el of markElements(draft, [0, 0], level.scale)) draftLayer.append(el);
  draftSvg.append(draftLayer);
}

function scalePoints(group) {
  for (const el of group.querySelectorAll(".comment-point")) {
    el.setAttribute("transform", `translate(${el.dataset.at}) scale(${1 / zoom})`);
  }
}

/** A number of a mark's parameters, or `fallback`. */
function num(params, name, fallback) {
  const v = Number(params[name]);
  return Number.isFinite(v) ? v : fallback;
}

/** Whether a mark is filled: `fill=` other than "none" (9.2). */
const filled = (params) => params.fill !== undefined && params.fill !== "none";

/**
 * The SVG elements of one mark: its points are offsets from `origin`, in scene units with y up; `scale` is the level's
 * pixels per unit. A mark that does not have the points its kind needs draws nothing.
 */
export function markElements(mark, origin, scale) {
  const at = ([x, y]) => [(origin[0] + x) * scale, -(origin[1] + y) * scale];
  const pts = mark.points.map(at);
  if (isPoint(mark)) {
    const position = pts[0].join(" ");
    const point = svgElement("g", { class: "comment-point", "data-at": position, transform: `translate(${position}) scale(${1 / zoom})` });
    point.append(svgElement("path", { d: "M-8 0H8M0 -8V8" }), svgElement("circle", { r: 3.5 }),
      svgElement("rect", { class: "point-hit", x: -9, y: -9, width: 18, height: 18 }));
    return [point];
  }
  const p = mark.params ?? {};
  const fill = filled(p) ? "fill" : "";
  const shape = (name, attrs) => {
    const el = svgElement(name, attrs);
    el.setAttribute("vector-effect", "non-scaling-stroke");
    if (fill) el.setAttribute("class", fill);
    return el;
  };
  const strokeShape = (name, attrs) => {
    const el = shape(name, attrs);
    if (["butt", "round", "square"].includes(p.cap)) el.setAttribute("stroke-linecap", p.cap);
    if (["miter", "round", "bevel"].includes(p.join)) el.setAttribute("stroke-linejoin", p.join);
    return el;
  };
  const out = [];
  switch (mark.kind) {
    case "LINE":
      if (pts.length >= 2) {
        out.push(strokeShape("path", { d: `M${pts.map((q) => q.join(" ")).join(" L")}` }));
        out.push(...arrows(p, pts, pts[1], pts[pts.length - 2], scale));
      }
      break;
    case "RECTANGLE":
      if (p.width !== undefined && p.height !== undefined) {
        const [w, h] = [num(p, "width", 0) * scale, num(p, "height", 0) * scale];
        for (const [x, y] of pts) out.push(shape("rect", { x: x - w / 2, y: y - h / 2, width: w, height: h }));
      } else if (pts.length >= 2) {
        const [[x0, y0], [x1, y1]] = pts;
        out.push(shape("rect", { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) }));
      }
      break;
    case "CIRCLE":
      if (p.radius !== undefined) {
        const r = num(p, "radius", 0) * scale;
        for (const [x, y] of pts) out.push(shape("circle", { cx: x, cy: y, r }));
      } else if (pts.length >= 2) {
        const [[x0, y0], [x1, y1]] = pts;
        out.push(shape("circle", { cx: x0, cy: y0, r: Math.hypot(x1 - x0, y1 - y0) }));
      }
      break;
    case "ELLIPSE":
      if (p.width !== undefined && p.height !== undefined) {
        const [rx, ry] = [num(p, "width", 0) * scale / 2, num(p, "height", 0) * scale / 2];
        for (const [x, y] of pts) out.push(shape("ellipse", { cx: x, cy: y, rx, ry }));
      } else if (pts.length >= 2) {
        const [[x0, y0], [x1, y1]] = pts;
        out.push(shape("ellipse", { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, rx: Math.abs(x1 - x0) / 2, ry: Math.abs(y1 - y0) / 2 }));
      }
      break;
    case "ARC":
      if (pts.length >= 3) {
        const arc = arcPath(pts[0], pts[1], pts[2]);
        out.push(strokeShape("path", { d: arc.d }));
        out.push(...arrows(p, pts, arc.startFrom, arc.endFrom, scale));
      }
      break;
    case "BEZIER":
      if (pts.length >= 4) {
        let d = `M${pts[0].join(" ")}`;
        for (let i = 1; i + 2 < pts.length; i += 3) d += ` C${pts[i].join(" ")} ${pts[i + 1].join(" ")} ${pts[i + 2].join(" ")}`;
        out.push(strokeShape("path", { d }));
        const differs = (q, tip) => q[0] !== tip[0] || q[1] !== tip[1];
        const start = pts.slice(1).find((q) => differs(q, pts[0])) ?? pts[1];
        const end = pts.slice(0, -1).reverse().find((q) => differs(q, pts[pts.length - 1])) ?? pts[pts.length - 2];
        out.push(...arrows(p, pts, start, end, scale));
      }
      break;
    case "TEXT":
      for (const [x, y] of pts) out.push(textElement(mark.text ?? "", x, y, p, scale));
      break;
  }
  return out;
}

/** A TEXT mark at (x, y) in pixels: its size in scene units, `halign`, `valign` and `rotate` as 9.2 has them. */
function textElement(text, x, y, p, scale) {
  const anchor = { start: "start", middle: "middle", end: "end" }[p.halign] ?? "start";
  const baseline = { baseline: "auto", top: "hanging", middle: "central", bottom: "text-after-edge" }[p.valign] ?? "auto";
  const el = svgElement("text", { x, y, "font-size": num(p, "size", TEXT_SIZE) * scale, "text-anchor": anchor, "dominant-baseline": baseline });
  const turn = num(p, "rotate", 0);
  // (y up in the scene: a turn counter-clockwise is a negative angle in SVG)
  if (turn) el.setAttribute("transform", `rotate(${-turn} ${x} ${y})`);
  el.textContent = text;
  return el;
}

/** The heads `arrow=` asks for, at the first and the last point, pointing from `startFrom` and `endFrom` (9.2). */
function arrows(p, pts, startFrom, endFrom, scale) {
  const ends = { start: ["start"], end: ["end"], both: ["start", "end"] }[p.arrow] ?? [];
  const size = (num(p, "arrowsize", 0) > 0 ? num(p, "arrowsize", 0) : ARROW) * scale;
  return ends.map((end) => {
    const [tip, from] = end === "end" ? [pts[pts.length - 1], endFrom] : [pts[0], startFrom];
    const l = Math.hypot(tip[0] - from[0], tip[1] - from[1]) || 1e-12;
    const [ux, uy] = [(tip[0] - from[0]) / l, (tip[1] - from[1]) / l];
    const [bx, by] = [tip[0] - ux * size, tip[1] - uy * size];
    const w = size * 0.35;
    const head = svgElement("path", { d: `M${tip.join(" ")} L${bx - uy * w} ${by + ux * w} L${bx + uy * w} ${by - ux * w} Z`, class: "head" });
    head.setAttribute("vector-effect", "non-scaling-stroke");
    return head;
  });
}

/**
 * The arc from `a` through `b` to `c`, in pixels: its path, and for its heads a point behind each end along the arc's
 * tangent there. Three points on one line give the straight line from `a` to `c`.
 */
export function arcPath(a, b, c) {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-9) return { d: `M${a.join(" ")} L${c.join(" ")}`, startFrom: c, endFrom: a };
  const sq = (q) => q[0] * q[0] + q[1] * q[1];
  const cx = (sq(a) * (b[1] - c[1]) + sq(b) * (c[1] - a[1]) + sq(c) * (a[1] - b[1])) / d;
  const cy = (sq(a) * (c[0] - b[0]) + sq(b) * (a[0] - c[0]) + sq(c) * (b[0] - a[0])) / d;
  const r = Math.hypot(a[0] - cx, a[1] - cy);
  const turn = (q) => Math.atan2(q[1] - cy, q[0] - cx);
  const along = (from, to) => ((to - from) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  const [t0, t1, t2] = [turn(a), turn(b), turn(c)];
  // the way from a to c that passes b: the way of growing angles (SVG's sweep 1) when b comes before c on it
  const sweep = along(t0, t1) < along(t0, t2) ? 1 : 0;
  const span = sweep ? along(t0, t2) : 2 * Math.PI - along(t0, t2);
  const large = span > Math.PI ? 1 : 0;
  // a point along the tangent at an end: ahead of the start, where the arc goes, and behind the end, where it comes from
  const behind = (q, t, sign) => [q[0] + sign * Math.sin(t) * r, q[1] - sign * Math.cos(t) * r];
  const s = sweep ? 1 : -1;
  return {
    d: `M${a.join(" ")} A${r} ${r} 0 ${large} ${sweep} ${c.join(" ")}`,
    startFrom: behind(a, t0, -s),
    endFrom: behind(c, t2, s),
  };
}
