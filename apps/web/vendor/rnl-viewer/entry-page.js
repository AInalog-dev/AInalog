import { append, m, setAttr, setText } from "./i18n.js";
// The entry page: an entry whose top level has no objects and whose document has subcircuits that nothing calls
// (roots.js) shows a card in place of the empty drawing listing those subcircuits, each with its symbol, the file that
// defines it, its instances, and (for files read alone) whether its file's reading is kept, else how long it took the
// last time (file-reading.js `fileSummaries`); a click opens it under the top level so the user can return. With one
// alone, a file opened opens it at once. When the outline tells so (roots.js `onlyRootOf`), its file is read in place
// of the entry's and no card shows; otherwise the card shows meanwhile, with no symbols: they are not read for it.

import { current, doc } from "./state.js";
import { fileSummaries, readsByFile } from "./file-reading.js";
import { levelTree, localLevel } from "./level-tree.js";
import { uncalledCircuitRoots } from "./roots.js";
import { enterHost } from "./subcircuits.js";
import { portSymbol } from "./module-view.js";
import { colourDrawing } from "./background.js";
import { $, span } from "./util.js";

const card = $("entry-card");
// whether the open under way opens the one root of its entry page at once (open.js `openOnlyRoot`)
let opensOnlyRoot = false;
// the entry page shown with no symbols, as its one root was to open at once: its Document, roots and rows
let unsummarized = null;

/** Say whether the open under way opens the one root of the entry page it shows at once (open.js). */
export function setOpensOnlyRoot(on) {
  opensOnlyRoot = on;
}

/**
 * The host levels the entry page lists for the level `level` of the Document shown: the subcircuits nothing calls
 * (excluding Verilog-A modules) when `level` is the empty top level of the entry; none otherwise.
 */
function entryRoots(level) {
  const top = doc?.levels[level];
  if (!top || level !== 0 || top.kind !== "file" || !top.empty || top.unplaced?.length) return [];
  if (doc.outline && doc.file !== doc.outline.files[0]?.path) return [];
  return uncalledCircuitRoots();
}

/** Show the entry page in place of the empty drawing of the level `level`, when it is one; false otherwise. */
export function showEntryPage(level) {
  const roots = entryRoots(level);
  if (roots.length === 0) return false;
  const { nodes } = levelTree();
  const entryPath = doc.outline?.files[0]?.path ?? doc.files[0]?.path ?? doc.file;
  const entryName = doc.outline?.files[0]?.name ?? doc.files[0]?.name ?? doc.file ?? doc.name;
  const includedOnly = roots.every((h) => nodes[h].file !== null && nodes[h].file !== entryPath);
  card.replaceChildren();
  const heading = document.createElement("div");
  heading.className = "entry-heading";
  setText(heading, includedOnly ? m`${entryName} only includes other files` : m`${entryName} has no top-level circuit`);
  const note = document.createElement("p");
  note.className = "entry-note";
  setText(note, roots.length === 1 && opensOnlyRoot
    ? m`Opening ${nodes[roots[0]].title}, which nothing calls.`
    : roots.length === 1
      ? m("Open the subcircuit that nothing calls:")
      : m("Open one of the subcircuits that nothing calls:"));
  const list = document.createElement("div");
  list.className = "entry-roots";
  const items = new Map();
  for (const host of roots) {
    const item = rootItem(host);
    items.set(host, item);
    append(list, item.row);
  }
  append(card, heading, note, list);
  card.hidden = false;
  // (a root opened at once needs no symbol, nor the core to read its file for one)
  unsummarized = null;
  if (!(roots.length === 1 && opensOnlyRoot)) void summarize(roots, items);
  else unsummarized = { shown: doc, roots, items, note };
  return true;
}

/** The row of a root: a button with its symbol, its title, its file, its instances, and where its status goes. */
function rootItem(host) {
  const node = levelTree().nodes[host];
  const outlineLevel = doc.outline?.levels[host];
  const local = localLevel(host);
  const docLevel = local >= 0 ? doc.levels[local] : null;
  const ports = outlineLevel?.ports ?? docLevel?.ports ?? [];
  const instances = outlineLevel
    ? outlineLevel.instances
    : doc.objects.filter((o) => o.level === host && o.kind === "instance").length;
  const row = document.createElement("button");
  row.type = "button";
  row.className = "entry-root";
  row.dataset.level = String(host);
  const thumb = document.createElement("span");
  thumb.className = "entry-symbol";
  const ownSymbol = docLevel?.symbol !== null && docLevel?.symbol !== undefined ? doc.symbols?.[docLevel.symbol] : null;
  const svg = ownSymbol && !ownSymbol.default && ownSymbol.svg ? drawn(ownSymbol.svg) : null;
  append(thumb, svg ?? portSymbol(ports));
  const text = document.createElement("span");
  text.className = "entry-text";
  const status = span("entry-status", "");
  append(text, span("entry-title", node.title), span("entry-file", node.file ?? ""),
    span("entry-instances", instances === 1 ? m("1 instance") : m`${instances} instances`), status);
  append(row, thumb, text);
  setAttr(row, "title", m`Open ${node.title}`);
  row.addEventListener("click", (e) => enterHost(host, { newWindow: e.shiftKey, here: !doc?.outline }));
  return { row, thumb, status };
}

/** Fill in the symbols the roots give themselves, and the state of their files' readings, when they are known. */
async function summarize(roots, items) {
  if (!readsByFile()) return;
  const remote = roots.filter((h) => localLevel(h) < 0);
  if (remote.length === 0) return;
  const shown = doc;
  const { nodes } = levelTree();
  const files = [...new Set(remote.map((h) => nodes[h].file).filter((f) => f !== null))];
  let summaries;
  try { summaries = await fileSummaries(files); } catch { return; }
  if (doc !== shown || card.hidden) return;
  for (const host of remote) {
    const s = summaries[nodes[host].file];
    const item = items.get(host);
    if (!s || !item) continue;
    const symbol = s.subckts?.find((x) => x.host === host)?.symbol;
    if (symbol?.svg) {
      const svg = drawn(symbol.svg);
      if (svg) item.thumb.replaceChildren(svg);
    }
    if (s.kept) setText(item.status, m("Kept: opens at once"));
    else if (s.took !== null) setText(item.status, m`Read in ${(s.took / 1000).toFixed(1)} s the last time`);
  }
}

/** The SVG of a symbol, to show small. */
function drawn(text) {
  const parsed = new DOMParser().parseFromString(text, "image/svg+xml");
  if (parsed.querySelector("parsererror")) return null;
  const svg = document.importNode(parsed.documentElement, true);
  svg.removeAttribute("width");
  svg.removeAttribute("height");
  svg.setAttribute("aria-hidden", "true");
  colourDrawing(svg);
  // on the card's own colour, not on the drawing's backdrop
  svg.querySelector("rect.backdrop")?.remove();
  return svg;
}

/** Take the entry page away, as a level is drawn. */
export function hideEntryPage() {
  card.hidden = true;
  unsummarized = null;
}

/** A file opened on the entry page of one root alone: open that root, as the page did before it read files alone. */
export function openOnlyRoot() {
  const roots = card.hidden ? [] : entryRoots(current);
  if (roots.length === 1) return enterHost(roots[0], { here: !doc?.outline });
  summarizeShown();
}

/**
 * The entry page shown with no symbols, as its one root was to open at once, stays, such as when another open took
 * over before the root opened: fill in its symbols and the state of its file's reading, as for an entry page that stays.
 */
export function summarizeShown() {
  const left = unsummarized;
  unsummarized = null;
  if (left && left.shown === doc && !card.hidden) {
    if (left.note && left.roots.length === 1) setText(left.note, m("Open the subcircuit that nothing calls:"));
    void summarize(left.roots, left.items);
  }
}

// the card is no drawing: the wheel scrolls it, and a press or a double click on it is not one on the drawing
for (const type of ["wheel", "pointerdown", "dblclick", "mousedown", "contextmenu"]) card.addEventListener(type, (e) => e.stopPropagation());
