import { m } from "./i18n.js";
// File > Export Image > Export SVG / Export PNG: the whole of the level shown, as the core draws it
// with the overlays (rnl_view::overlays::svg), not the part in view. Usages, current directions and
// flylines are drawn as the page shows them, on or off, and so are the net names, each usage shown in its colour; the selection, the
// hover and the grid are not. The background is opaque, light or dark as the page's. The fonts the
// page draws the texts with go into the image, so that a PNG, which the page makes from the SVG,
// has the texts of the SVG and of the drawing on screen.
import { darkColour, isDark } from "./background.js";
import { markElements } from "./comment-marks.js";
import { targetObject } from "./comments.js";
import { inform, modal } from "./dialog.js";
import { objectBox } from "./drawing.js";
import { changes } from "./edits.js";
import { note } from "./editor.js";
import { currentSource, isLoading } from "./open.js";
import { previewShown } from "./solve.js";
import { shell } from "./shell.js";
import { FRAME_STEP, frameSteps, TITLE_ROW, titleRows } from "./frame-layout.js";
import { layerColor, layerFill, marksBounds } from "./sketch-geometry.js";
import { current, doc } from "./state.js";
import { overlayChoices } from "./usages.js";
import { flylinesShown } from "./flylines.js";
import { addNetLabels, netLabelsShown } from "./net-labels.js";
import { svgElement } from "./util.js";

/** Advertises comment-overlay and context-crop export support to commands.js. */
export const supportsCommentExport = true;

/** A PNG is drawn at twice the SVG's size, and no side longer than this many pixels. */
export const PNG_SCALE = 2;
const PNG_MAX_SIDE = 16384;
const PNG_MAX_PIXELS = 256 * 1024 * 1024;
let busy = false;

/** The default name of the image: the file's name without its extension, and the level's. */
function imageName(kind) {
  const level = doc.levels[current];
  const stem = (doc.name || "drawing").split("/").pop().replace(/\.[^.]*$/, "");
  const name = level.kind === "file" ? stem : `${stem}-${level.title}`;
  return `${name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")}.${kind}`;
}

/** The overlays to ask the core for: all usages, of which the page then keeps those it shows. */
function overlayOptions(choices) {
  return { usages: choices.frames ? "all" : "none", currents: choices.currents, roles: false };
}

/**
 * Set the frames of the usages shown out as the page does (frame-layout.js): the frames that hold others go out, a step
 * for each, and the titles that would lie on one another go down a row. The core draws every frame at its extent; the
 * image takes in the frames that have gone out, which the core's size did not.
 */
function setOut(svg, choices) {
  const shown = doc.levels[current].usages.filter((u) => u.frame?.bounds && choices.each.get(u.object)?.visible);
  const steps = frameSteps(shown.filter((u) => !u.frame.local));
  const place = (el, x0, y0, x1, y1) => { if (el) Object.entries({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }).forEach(([k, v]) => el.setAttribute(k, String(v))); };
  const titles = [];
  const extent = [];
  for (const u of shown) {
    const pad = (steps.get(u.object) ?? 0) * FRAME_STEP;
    const [x0, y0, x1, y1] = u.frame.bounds;
    const frame = svg.querySelector(`g.usage-frame[data-usage="${u.object}"]`);
    if (!frame) continue;
    place(frame.querySelector(":scope > rect"), x0 - pad, y0 - pad, x1 + pad, y1 + pad);
    place(svg.querySelector(`rect.usage-fill[data-usage="${u.object}"]`), x0 - pad, y0 - pad, x1 + pad, y1 + pad);
    extent.push([x0 - pad, y0 - pad, x1 + pad, y1 + pad]);
    // (the core leaves the title out of a frame it does not fit)
    const title = frame.querySelector(":scope > .usage-title");
    if (title) titles.push({ key: title, x: u.frame.title[0] - pad, y: u.frame.title[1] - pad, width: u.frame.title_width, first: pad, pad });
  }
  const rows = titleRows(titles);
  for (const t of titles) {
    const row = rows.get(t.key);
    // the badge is drawn at the core's place for the title; it is moved from there
    const text = t.key.querySelector("text");
    const dx = t.x - Number(text.getAttribute("x"));
    const dy = t.y + row * TITLE_ROW - Number(text.getAttribute("y"));
    if (dx || dy) t.key.setAttribute("transform", `translate(${dx} ${dy})`);
    extent.push([t.x - 4, t.y + row * TITLE_ROW - 9, t.x + t.width + 4, t.y + row * TITLE_ROW + 9]);
  }
  // the image is as large as the frames that went out need
  const [vx, vy, vw, vh] = (svg.getAttribute("viewBox") || "").split(/\s+/).map(Number);
  if (![vx, vy, vw, vh].every(Number.isFinite) || !extent.length) return;
  const x0 = Math.min(vx, ...extent.map((e) => e[0])), y0 = Math.min(vy, ...extent.map((e) => e[1]));
  const x1 = Math.max(vx + vw, ...extent.map((e) => e[2])), y1 = Math.max(vy + vh, ...extent.map((e) => e[3]));
  if (x0 === vx && y0 === vy && x1 === vx + vw && y1 === vy + vh) return;
  svg.setAttribute("viewBox", `${x0} ${y0} ${x1 - x0} ${y1 - y0}`);
  svg.setAttribute("width", String(Math.round(x1 - x0)));
  svg.setAttribute("height", String(Math.round(y1 - y0)));
  place(svg.querySelector("rect.backdrop"), x0, y0, x1, y1);
}

/** Keep the usages the page shows, each in its colour; colour the drawing as on a dark background. */
function asShown(svg, choices) {
  for (const el of svg.querySelectorAll("[data-usage]")) {
    const choice = choices.each.get(Number(el.getAttribute("data-usage")));
    if (!choice?.visible) { el.remove(); continue; }
    if (el.classList.contains("usage-fill")) el.setAttribute("fill", choice.color);
    for (const rect of el.querySelectorAll(":scope > rect[stroke]")) rect.setAttribute("stroke", choice.color);
    for (const text of el.querySelectorAll("text")) text.setAttribute("fill", choice.color);
  }
  setOut(svg, choices);
  if (!flylinesShown()) for (const el of svg.querySelectorAll("g.flyline")) el.remove();
  if (isDark()) {
    for (const el of svg.querySelectorAll("[stroke], [fill]")) {
      if (el.closest(".usage-overlays, .usage-underlays, .current-overlays")) continue;
      for (const attr of ["stroke", "fill"]) {
        const colour = el.getAttribute(attr);
        if (colour) el.setAttribute(attr, darkColour(colour === "white" ? "#ffffff" : colour === "black" ? "#000000" : colour));
      }
    }
  }
  // the net names the page shows, over the drawing, in the image's pixels
  if (netLabelsShown()) addNetLabels(svg, doc, doc.levels[current], isDark());
  // the paper: the page's drawing background, opaque
  const paper = getComputedStyle(document.body).getPropertyValue("--drawing-background").trim() || "#ffffff";
  const backdrop = svg.querySelector("rect.backdrop");
  if (backdrop) backdrop.setAttribute("fill", paper);
  else {
    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    const [x, y, w, h] = (svg.getAttribute("viewBox") || "0 0 0 0").split(/\s+/);
    Object.entries({ class: "backdrop", x, y, width: w, height: h, fill: paper }).forEach(([k, v]) => rect.setAttribute(k, v));
    svg.insertBefore(rect, svg.firstChild);
  }
}

/** Whether a CSS unicode-range takes any of the characters `codes`. */
function inRange(codes, range) {
  const spans = range.split(",").map((part) => {
    const [from, to] = part.trim().replace(/^U\+/i, "").split("-");
    if (from.includes("?")) return [parseInt(from.replace(/\?/g, "0"), 16), parseInt(from.replace(/\?/g, "F"), 16)];
    return [parseInt(from, 16), parseInt(to ?? from, 16)];
  });
  return [...codes].some((c) => spans.some(([a, b]) => c >= a && c <= b));
}

function base64(bytes) {
  let text = "";
  for (let k = 0; k < bytes.length; k += 0x8000) text += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
  return btoa(text);
}

/**
 * The page's @font-face rules for the families the drawing names, those whose ranges its texts use,
 * with their fonts as data, so that the image draws its texts as the page does wherever it is shown.
 * None when the page has no fonts of its own: then the image, like the page, uses the system's.
 */
async function embeddedFonts(svg) {
  const families = new Set();
  // the core names the drawing's fonts on the <svg> itself, the overlays' on their texts
  for (const el of [svg, ...svg.querySelectorAll("[font-family]")]) {
    if (!el.hasAttribute("font-family")) continue;
    for (const f of el.getAttribute("font-family").split(",")) families.add(f.trim().replace(/^["']|["']$/g, ""));
  }
  const codes = new Set();
  for (const text of svg.querySelectorAll("text, tspan")) for (const c of text.textContent) codes.add(c.codePointAt(0));
  const rules = [];
  for (const sheet of document.styleSheets) {
    let list;
    try { list = sheet.cssRules; } catch { continue; }
    for (const rule of list) if (rule instanceof CSSFontFaceRule) rules.push({ rule, base: sheet.href || location.href });
  }
  let css = "";
  for (const { rule, base } of rules) {
    const family = rule.style.getPropertyValue("font-family").replace(/["']/g, "").trim();
    if (!families.has(family)) continue;
    const range = rule.style.getPropertyValue("unicode-range");
    if (range && !inRange(codes, range)) continue;
    const src = /url\(\s*["']?([^"')]+)["']?\s*\)/.exec(rule.style.getPropertyValue("src"))?.[1];
    if (!src) continue;
    const response = await fetch(new URL(src, base));
    if (!response.ok) continue;
    const type = response.headers.get("content-type")?.split(";")[0] || "font/woff2";
    const data = `data:${type};base64,${base64(new Uint8Array(await response.arrayBuffer()))}`;
    css += `@font-face{font-family:"${family}";src:url(${data});font-weight:${rule.style.getPropertyValue("font-weight") || "normal"};`
      + `font-style:${rule.style.getPropertyValue("font-style") || "normal"};${range ? `unicode-range:${range};` : ""}}\n`;
  }
  if (!css) return;
  const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
  style.textContent = css;
  svg.insertBefore(style, svg.firstChild);
}

/** The SVG of the level shown, as the page shows it. */
async function levelSvg() {
  const choices = overlayChoices();
  const level = doc.levels[current];
  const text = await shell.exportSvg({ doc, level: current, title: level.title, overlays: overlayOptions(choices),
    // the texts applied to the Document shown, and whether it is a solve's preview, which is not what the texts draw
    source: currentSource(), edits: changes(true), preview: previewShown() });
  const parsed = new DOMParser().parseFromString(text, "image/svg+xml");
  const svg = parsed.documentElement;
  if (svg.nodeName !== "svg") throw new Error(m("No drawing is available for this level."));
  asShown(svg, choices);
  await embeddedFonts(svg);
  return svg;
}

function commentKey(c, index) {
  return c.id ?? `${c.file}:${c.line}:${index + 1}`;
}

function threadNumbers(comments) {
  const ids = new Map();
  comments.forEach((c, k) => {
    if (c.id != null) ids.set(`${c.file}\0${c.id}`, k);
  });
  const numbers = new Array(comments.length).fill(0);
  for (let start = 0; start < comments.length; start++) {
    if (numbers[start] !== 0) continue;
    let k = start;
    const chain = [];
    while (numbers[k] === 0) {
      numbers[k] = start + 1;
      chain.push(k);
      const c = comments[k];
      const parent = c.reply != null ? ids.get(`${c.file}\0${c.reply}`) : undefined;
      if (parent === undefined) {
        numbers[k] = k + 1;
        break;
      }
      k = parent;
    }
    for (const i of chain) numbers[i] = numbers[k];
  }
  return numbers;
}

function unionBox(a, b) {
  if (!a) return b;
  if (!b) return a;
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

function growBox([x0, y0, x1, y1], pad) {
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}

function setSvgWindow(svg, [x0, y0, x1, y1]) {
  const w = x1 - x0;
  const h = y1 - y0;
  if (![x0, y0, w, h].every(Number.isFinite) || w <= 0 || h <= 0) {
    throw new Error("invalid comment window");
  }
  svg.setAttribute("viewBox", `${x0} ${y0} ${w} ${h}`);
  svg.setAttribute("width", String(Math.ceil(w)));
  svg.setAttribute("height", String(Math.ceil(h)));
  const backdrop = svg.querySelector("rect.backdrop");
  if (backdrop) {
    backdrop.setAttribute("x", String(x0));
    backdrop.setAttribute("y", String(y0));
    backdrop.setAttribute("width", String(w));
    backdrop.setAttribute("height", String(h));
  }
}

function styleExportedMark(el, ink, fill) {
  if (el.classList.contains("comment-point")) {
    el.querySelector(".point-hit")?.remove();
    const at = el.getAttribute("data-at");
    if (at) el.setAttribute("transform", `translate(${at})`);
    for (const p of el.querySelectorAll("path")) {
      p.setAttribute("stroke", ink);
      p.setAttribute("stroke-width", "2");
      p.setAttribute("stroke-linecap", "round");
      p.setAttribute("fill", "none");
    }
    for (const c of el.querySelectorAll("circle")) {
      c.setAttribute("fill", ink);
      c.setAttribute("stroke", "none");
    }
    return;
  }
  el.removeAttribute("vector-effect");
  if (el.tagName === "text") {
    el.setAttribute("fill", ink);
    el.setAttribute("stroke", "none");
  } else if (el.classList.contains("head")) {
    el.setAttribute("fill", ink);
    el.setAttribute("stroke", "none");
  } else {
    el.setAttribute("stroke", ink);
    el.setAttribute("fill", el.classList.contains("fill") ? fill : "none");
  }
}

/** Compose committed comment overlays onto an exported SVG when shell.commentSvg is absent. */
async function fallbackCommentSvg(options) {
  const svg = await levelSvg();
  const level = doc.levels[current];
  const comments = level.comments ?? [];
  const wantedLayer = options.layer === "purple" ? "default" : options.layer;
  const matched = [];
  comments.forEach((c, index) => {
    if (options.thread !== undefined && commentKey(c, index) !== options.thread) return;
    if (wantedLayer !== undefined && (c.layer ?? "default") !== wantedLayer) return;
    matched.push({ c, index });
  });
  if (options.thread !== undefined) {
    if (matched.length === 0) throw new Error(`no comment matches ${options.thread}`);
    if (matched.length > 1) throw new Error(`comment ${options.thread} has multiple matches`);
  }
  const crop = options.crop === "context";
  const dark = isDark();
  const paper = getComputedStyle(document.body).getPropertyValue("--drawing-background").trim() || (dark ? "#17191d" : "#ffffff");
  const scale = level.scale;
  const numbers = threadNumbers(comments);
  const overlay = svgElement("g", { class: "comment-export-overlay" });
  let region = null;

  for (const { c, index } of matched) {
    const ink = layerColor(c.layer, dark);
    const fill = layerFill(c.layer, dark);
    const sceneBounds = c.bounds ?? (c.origin ? marksBounds(c.marks, c.origin) : null);
    const markBox = sceneBounds ? [sceneBounds[0] * scale, -sceneBounds[3] * scale, sceneBounds[2] * scale, -sceneBounds[1] * scale] : null;
    let anchorPx = null;
    if (crop || !markBox) {
      const k = targetObject(doc, level.host, c.target);
      const box = objectBox(k);
      if (box) anchorPx = [box.x0, box.y0, box.x1, box.y1];
      else if (c.origin && c.target && !c.target.startsWith("&")) {
        const ax = c.origin[0] * scale, ay = -c.origin[1] * scale;
        anchorPx = [ax, ay, ax, ay];
      }
    }
    const primary = markBox ?? anchorPx;
    if (!primary) continue;
    if (anchorPx) region = unionBox(region, anchorPx);
    region = unionBox(region, primary);

    const g = svgElement("g", {
      class: "comment",
      "data-comment": commentKey(c, index),
      "data-layer": c.layer ?? "default",
      stroke: ink,
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      fill: "none",
    });
    if (c.origin) {
      for (const mark of c.marks) {
        for (const el of markElements(mark, c.origin, scale)) {
          styleExportedMark(el, ink, fill);
          g.append(el);
        }
      }
    }
    overlay.append(g);

    const label = String(numbers[index]);
    const bw = Math.max(18, label.length * 7 + 10);
    const bh = 16;
    const bx = primary[0];
    const by = primary[1] - 12 - bh / 2;
    const tag = svgElement("g", { class: "comment-number" });
    tag.append(svgElement("rect", { x: bx, y: by, width: bw, height: bh, rx: "8", fill: ink, stroke: paper, "stroke-width": "1.5" }));
    const num = svgElement("text", {
      x: bx + bw / 2, y: by + bh / 2,
      fill: "#ffffff", "font-size": "10", "font-weight": "700", "font-family": "system-ui, sans-serif",
      "text-anchor": "middle", "dominant-baseline": "central", stroke: "none",
    });
    num.textContent = label;
    tag.append(num);
    overlay.append(tag);
    region = unionBox(region, [bx, by, bx + bw, by + bh]);
  }

  if (!region) {
    if (crop) throw new Error("the selected comment has no drawable marks or located anchor to crop");
    return svg;
  }
  let windowBox = region;
  if (!crop) {
    const vb = (svg.getAttribute("viewBox") || "").split(/\s+/).map(Number);
    if (vb.length === 4 && vb.every(Number.isFinite)) {
      windowBox = unionBox(windowBox, [vb[0], vb[1], vb[0] + vb[2], vb[1] + vb[3]]);
    }
  }
  setSvgWindow(svg, growBox(windowBox, crop ? 8 * scale : 4));
  svg.append(overlay);
  return svg;
}

/** The SVG of the level shown with committed comment overlays and optional context crop. */
async function commentLevelSvg(options) {
  if (typeof shell.commentSvg !== "function") return fallbackCommentSvg(options);
  const level = doc.levels[current];
  const filterLayer = options.layer === "purple" ? "default" : options.layer;
  const request = {
    level: level.title,
    host: level.host,
    dark: isDark(),
    ...(options.thread !== undefined ? { id: options.thread } : {}),
    ...(filterLayer !== undefined ? { layer: filterLayer } : {}),
    ...(options.crop !== undefined ? { crop: options.crop } : {}),
  };
  const images = await shell.commentSvg(doc, request, previewShown());
  const hit = Array.isArray(images)
    ? (images.find((im) => im.host === level.host && im.level === level.title) ?? images[0])
    : null;
  if (!hit?.svg) {
    if (options.thread !== undefined || options.crop !== undefined) {
      throw new Error(options.thread ? `no comment matches ${options.thread}` : "No matching comment image.");
    }
    return levelSvg();
  }
  const parsed = new DOMParser().parseFromString(hit.svg, "image/svg+xml");
  const svg = parsed.documentElement;
  if (svg.nodeName !== "svg") throw new Error(m("No drawing is available for this level."));
  // Core returns the bare base SVG without a backdrop when no comment had drawable marks.
  if (!svg.querySelector("rect.backdrop")) return levelSvg();
  if (!flylinesShown()) for (const el of svg.querySelectorAll("g.flyline")) el.remove();
  await embeddedFonts(svg);
  return svg;
}

/** The PNG of `svg`, drawn by the browser at PNG_SCALE times its size. */
async function rasterize(svg) {
  const width = Number.parseFloat(svg.getAttribute("width")) || Number.parseFloat(svg.getAttribute("viewBox")?.split(/\s+/)[2]);
  const height = Number.parseFloat(svg.getAttribute("height")) || Number.parseFloat(svg.getAttribute("viewBox")?.split(/\s+/)[3]);
  if (!(width > 0 && height > 0)) throw new Error(m("The drawing has no size."));
  const scale = Math.min(PNG_SCALE, PNG_MAX_SIDE / width, PNG_MAX_SIDE / height, Math.sqrt(PNG_MAX_PIXELS / (width * height)));
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error(m("The browser could not make the PNG."));
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Wait for an active open or background constraints rebuild to settle before exporting. */
async function waitUntilLoaded() {
  while (isLoading()) {
    await new Promise((resolve) => {
      const done = () => {
        if (isLoading()) return;
        window.removeEventListener("open-finished", done);
        observer.disconnect();
        resolve();
      };
      const observer = new MutationObserver(done);
      observer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
      window.addEventListener("open-finished", done);
      done();
    });
  }
}

/** File > Export Image > Export SVG (`kind` "svg") or Export PNG ("png"). */
export async function exportImage(kind, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const includeComments = Boolean(opts.comments || opts.thread || opts.layer || opts.crop);
  if (opts.thread === "" || opts.layer === ""
      || (opts.crop !== undefined && (opts.crop !== "context" || !opts.thread))
      || (opts.comments === false && (opts.thread || opts.layer || opts.crop))) {
    throw new Error("Use a comment thread for a context crop and enable comment overlays.");
  }
  if ((!shell.exportSvg && !(includeComments && shell.commentSvg)) || !shell.saveImage || busy || modal()) return;
  const title = kind === "png" ? m("Export PNG") : m("Export SVG");
  busy = true;
  try {
    if (isLoading()) await waitUntilLoaded();
    if (modal()) return;
    if (!doc || !doc.levels[current]?.svg) {
      if (includeComments) throw new Error(m("Open a netlist first."));
      await inform({ title, paragraphs: [m("Open a netlist first.")] });
      return;
    }
    note(m("Drawing the image…"), 0);
    const name = imageName(kind);
    const svg = includeComments ? await commentLevelSvg(opts) : await levelSvg();
    const blob = kind === "png" ? await rasterize(svg)
      : new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(svg)}\n`], { type: "image/svg+xml" });
    const saved = await shell.saveImage(name, blob, kind);
    note(saved ? m`Exported ${saved}.` : "");
  } catch (error) {
    note("");
    if (includeComments) throw error;
    await inform({ title, paragraphs: [m`Could not export the image: ${error.message || error}`] });
  } finally {
    busy = false;
  }
}
