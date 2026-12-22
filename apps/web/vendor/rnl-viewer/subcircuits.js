import { append, m, setAttr, setText } from "./i18n.js";
// The bar records visits, not the document's include scope. Only descent extends it;
// other navigation starts a new chain. Ancestors retain their entry source and title so
// crossing a file boundary can rebuild independently and still return to that visit. A shell
// that reads the file shown alone (`shell.perFile`) crosses into another file of the same
// document as a view of that file in the context of the entry (visit-source.js `fileView`).

import { choose } from "./dialog.js";
import { shell } from "./shell.js";
import { current, doc, path, setPath, viewCache } from "./state.js";
import { showLevel, view } from "./drawing.js";
import { rootPath } from "./hierarchy.js";
import { uncalledRoots } from "./roots.js";
import { clearSelection, select } from "./selection.js";
import { revealDefinition } from "./text.js";
import { navigate } from "./navigation.js";
import { currentSource } from "./open.js";
import { entrySource, fileView, sameEntry, sameSource, sourceKey } from "./visit-source.js";
import { boundSource, unitLabel } from "./units.js";
import { levelTree, localLevel, previewModules } from "./level-tree.js";
import { $, span } from "./util.js";

const bar = $("level-path");
const menu = $("path-menu");

let crumbs = []; // per level of the path, its segment and the separator before it, if any
let more = null; // the ellipsis of the levels left out, and the separator before it
let hidden = []; // the levels of the path left out of the bar, behind the ellipsis

/** The level a subcircuit instance opens, or null. */
export function opens(o) {
  const obj = doc && o !== null && o !== undefined ? doc.objects[o] : null;
  return obj && obj.kind === "instance" && obj.opens !== null && obj.opens !== undefined ? obj.opens : null;
}

/** The Library definitions Auto Include found for the subcircuit of instance `o`, when there are several and it chose none. */
export function candidatesOf(o) {
  const obj = doc && o !== null && o !== undefined ? doc.objects[o] : null;
  if (!obj || obj.kind !== "instance" || (obj.opens !== null && obj.opens !== undefined)) return [];
  const level = doc.levels.find((l) => l.host === obj.level);
  const child = level?.children.find((c) => c.instance === obj.name && c.level === null);
  return child?.candidates?.length > 1 ? child.candidates : [];
}

/**
 * Where the subcircuit of instance `o` is defined when another file of the document defines it, in a reading of the
 * file shown alone (`Child.host`): `{ file, title, module }`, the file as the document names it, and `module` true for a
 * module of Verilog-A (module-view.js); else null.
 */
export function definedElsewhere(o) {
  const obj = doc && o !== null && o !== undefined ? doc.objects[o] : null;
  if (!obj || obj.kind !== "instance" || (obj.opens !== null && obj.opens !== undefined)) return null;
  // the preview of a solve: a module of Verilog-A of the outline it keeps, which it shows in place (`previewModules`)
  if (previewModules()) {
    const child = levelTree().nodes[obj.level]?.children.find((c) => c.instance === obj.name);
    const node = child?.host === null || child?.host === undefined ? null : levelTree().nodes[child.host];
    return node?.module ? { file: node.file, title: node.title, module: true } : null;
  }
  if (!doc.outline) return null;
  const child = doc.levels.find((l) => l.host === obj.level)?.children.find((c) => c.instance === obj.name);
  if (child?.host === undefined || child.host === null) return null;
  const node = levelTree().nodes[child.host];
  return node && node.file !== null ? { file: node.file, title: node.title, module: node.module === true } : null;
}

/**
 * The definition of another unit of a library read in place that the subcircuit of instance `o` is bound to
 * (`Child.bound`, units.js): `{ entry, definition, name }`, the unit by the path of its entry and the instance's
 * master name; else null.
 */
export function boundOf(o) {
  const obj = doc && o !== null && o !== undefined ? doc.objects[o] : null;
  if (!obj || obj.kind !== "instance" || (obj.opens !== null && obj.opens !== undefined)) return null;
  const child = doc.levels.find((l) => l.host === obj.level)?.children.find((c) => c.instance === obj.name);
  if (!child?.bound) return null;
  const bound = { ...child.bound, name: child.master };
  return boundSource(currentSource(), bound) ? bound : null;
}

/**
 * Whether an instance can be entered: it has a definition, in this file or another, or in another unit of a library,
 * or has several to choose from.
 */
export const canOpen = (o) => opens(o) !== null || definedElsewhere(o) !== null || boundOf(o) !== null || candidatesOf(o).length > 1;

/** The source of the view of the file `file` of the document shown, as the document names it, in the context of its entry. */
export const viewOfFile = (file) => fileView(currentSource(), file, doc.outline?.files[0]?.path);

/** The level a title names: exactly, or else, when only one level has it, by the title in any case, as SPICE names it. */
export function levelNamed(title) {
  const exact = doc.levels.findIndex((l) => l.title === title);
  if (exact >= 0 || typeof title !== "string") return exact;
  const loose = doc.levels.flatMap((l, k) => (l.title.toLowerCase() === title.toLowerCase() ? [k] : []));
  return loose.length === 1 ? loose[0] : -1;
}

/** A value an instance writes, as the view of another file takes it: a plain number as written, else the number it comes to in the parent's scope, which the other file cannot evaluate. */
const argument = (p) => /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?(f|p|n|u|m|k|meg|g|t)?$/i.test(p.value) || p.number === null ? p.value : String(p.number);

/**
 * The parameters an instance writes, for the view of its subcircuit's own file, which is built without the
 * instance: `bind` is what that build takes, and `bound` what the page keeps of it (params.js). Nothing when the instance writes none.
 */
function parametersOf(obj) {
  const child = doc.levels.find((l) => l.host === obj.level)?.children.find((c) => c.instance === obj.name);
  if (!child?.params?.length) return {};
  const params = Object.fromEntries(child.params.map((p) => [p.name, argument(p)]));
  return { bind: { subckt: child.master, params }, bound: { subckt: child.master, via: obj.name, given: params, supplied: Object.keys(params) } };
}

/** A path's key among the views kept: its root's title and the instances on it. */
function key(p) {
  return JSON.stringify(p.map(s => [sourceKey(s.entry || currentSource()), s.title || doc.levels[s.level]?.title, s.via]));
}

const same = (a, b) => a.length === b.length && a.every((s, k) =>
  s.level === b[k].level && s.via === b[k].via && sameSource(s.entry || currentSource(), b[k].entry || currentSource()));

/** The entry's top level as the first step of a path when the document has one; null otherwise. */
function topStep() {
  if (!doc) return null;
  if (doc.outline) {
    const top = doc.outline.levels[0];
    if (!top || !top.circuit) return null;
    const entry = entrySource(currentSource());
    const local = sameSource(entry, currentSource()) ? localLevel(0) : -1;
    return { level: local, title: top.title, entry, via: null };
  }
  const top = doc.levels[0];
  if (!top || top.kind !== "file") return null;
  return { level: 0, title: top.title, entry: currentSource(), via: null };
}

/** Whether local level `level` of `doc` is a subcircuit (not a file top level). */
const isSubcircuit = (level) => doc?.levels[level]?.kind === "subckt";

/** The default path for local level `level`: under the entry's top level when `level` is a subcircuit. */
function defaultPath(level) {
  const step = { level, title: doc.levels[level].title, entry: currentSource(), via: null };
  const top = isSubcircuit(level) ? topStep() : null;
  return top ? [top, step] : [step];
}

/** Path steps to open local level `level` directly, keeping the entry's top level above a subcircuit. */
function directRoute(level, options = {}) {
  const step = options.here ? { level, via: null, entry: currentSource() } : { level, via: null };
  const file = doc.levels[level]?.lines?.[0] ?? 0;
  const ownEntry = !!options.here || !!doc.outline || file === 0
    || sameSource(shell.sourceForFile?.(currentSource(), doc, file), currentSource());
  const top = !options.standalone && isSubcircuit(level) && ownEntry ? topStep() : null;
  return top ? [top, step] : [step];
}

/** Keep the view of the level shown, for the path to it. */
export function rememberView() {
  if (view && path.length > 0) viewCache.set(key(path), view);
}

export const visitView = () => viewCache.get(key(path));

/**
 * Show the level a path leads to, with the view kept for the path, or else the view shown when the
 * level stays; with `via`, select the instance of that name on it, the one the path was left through.
 */
export function commitNavigation({ path: next, via, selection, selectionUsage, reveal = false }) {
  rememberView();
  const level = next[next.length - 1].level;
  const kept = viewCache.get(key(next)) || (level === current ? view : null);
  setPath(next);
  showLevel(level, kept);
  if (selection === null) clearSelection();
  else if (selection !== undefined) select(selection, "reload", { usage: selectionUsage });
  if (reveal) revealDefinition(level);
  if (via === undefined) return;
  // the instance we came out of stays selected, so the way back down is one Enter away
  const host = doc.levels[level].host;
  const o = doc.objects.findIndex((x) => x.kind === "instance" && x.level === host && x.name === via);
  if (o >= 0) select(o, "ascend");
}

/** The path cut back to a level on it, or else a path to the level under the entry's top level. */
function cutTo(level) {
  const k = path.findLastIndex(s => sameSource(s.entry, currentSource()) && s.level === level);
  return k >= 0 ? path.slice(0, k + 1) : defaultPath(level);
}

/**
 * Ask which of the several definitions of the instance's subcircuit to open, in a dialog, however it was asked for, and
 * open the file of the one chosen as a view of its own, as for a subcircuit defined in an included file, with the
 * parameters of the instance: this netlist is not changed, so the next time asks again.
 */
async function chooseDefinition(o, options) {
  const candidates = candidatesOf(o);
  if (candidates.length < 2 || !shell.sourceForPath) return;
  const obj = doc.objects[o];
  const master = doc.levels.find((l) => l.host === obj.level).children.find((c) => c.instance === obj.name).master;
  const picked = await choose({
    title: m`Choose a definition of ${master}`,
    text: m`${master} is defined ${candidates.length} times in the Library. The one you choose opens as a view of its own file, with the parameters of this instance; this netlist is not changed.`,
    items: candidates.map((c) => ({ label: `${c.source}:${c.line}`, value: c })),
  });
  if (!picked) return;
  const at = doc.levels[current].host === obj.level ? current : doc.levels.findIndex((l) => l.host === obj.level);
  if (!options?.newWindow) window.dispatchEvent(new Event("viewer-navigate"));
  const step = { title: master, via: obj.name };
  return navigate({ source: shell.sourceForPath(currentSource(), picked.file), path: at < 0 ? [step] : [...cutTo(at), step], selection: null, reveal: true, ...parametersOf(obj) }, options);
}

/** Open the subcircuit of instance `o`, below the level that has the instance; with several definitions, the one chosen. */
export function descend(o, options) {
  const level = opens(o);
  const bound = level === null ? boundOf(o) : null;
  if (bound) return descendBound(o, bound, options);
  const elsewhere = level === null ? definedElsewhere(o) : null;
  if (level === null && !elsewhere) return chooseDefinition(o, options);
  const obj = doc.objects[o];
  if (elsewhere && previewModules()) {
    // a module of the preview of a solve, shown in place: the preview stays, and the way back leads to it
    const at = doc.levels[current].host === obj.level ? current : doc.levels.findIndex((l) => l.host === obj.level);
    if (!options?.newWindow) window.dispatchEvent(new Event("viewer-navigate"));
    const step = { title: elsewhere.title, via: obj.name };
    return navigate({ path: at < 0 ? [step] : [...cutTo(at), step], selection: null, reveal: true }, options);
  }
  if (elsewhere) {
    // another file defines it: that file's view, in the context of the entry, with the parameters of the instance; a
    // module of Verilog-A is shown without them (module-view.js)
    const at = doc.levels[current].host === obj.level ? current : doc.levels.findIndex((l) => l.host === obj.level);
    if (!options?.newWindow) window.dispatchEvent(new Event("viewer-navigate"));
    const step = { title: elsewhere.title, via: obj.name };
    return navigate({ source: viewOfFile(elsewhere.file), path: at < 0 ? [step] : [...cutTo(at), step], selection: null, reveal: true,
      ...(elsewhere.module ? {} : parametersOf(obj)) }, options);
  }
  // the instance is on the level shown, or on one that the path is cut back to or starts at
  const at = doc.levels[current].host === obj.level ? current : doc.levels.findIndex((l) => l.host === obj.level);
  if (!options?.newWindow) window.dispatchEvent(new Event("viewer-navigate"));
  return navigate({ path: at < 0 ? [{ level, via: null }] : [...cutTo(at), { level, via: obj.name }], selection: null, reveal: true, ...parametersOf(obj) }, options);
}

/**
 * Open the unit that instance `o` is bound to, as an entry of its own, on the definition bound, with the parameters of
 * the instance; the way back leads to this unit.
 */
function descendBound(o, bound, options) {
  const obj = doc.objects[o];
  const at = doc.levels[current].host === obj.level ? current : doc.levels.findIndex((l) => l.host === obj.level);
  if (!options?.newWindow) window.dispatchEvent(new Event("viewer-navigate"));
  const step = { title: bound.definition, via: obj.name };
  return navigate({ source: boundSource(currentSource(), bound), path: at < 0 ? [step] : [...cutTo(at), step], selection: null, reveal: true,
    ...parametersOf(obj) }, options);
}

/** Go back along the path to its level at `depth`. */
export function backTo(depth, options) {
  if (depth < 0 || depth >= path.length - 1) return;
  if (!options?.newWindow) window.dispatchEvent(new Event("viewer-navigate"));
  const via = path[depth + 1].via;
  return navigate({ path: path.slice(0, depth + 1), ...(via === null ? { selection: null } : { via }) }, options);
}

/** Go one level up the path; at its root, nothing. */
export function ascend(options) {
  return backTo(path.length - 2, options);
}

/** Show a level reached otherwise than through an instance, such as by an object of it in the text. */
export function goTo(level, selection, options) {
  return navigate({ path: directRoute(level, options), selection, selectionUsage: options?.usage }, options);
}

/** A tree pick opens its level under the entry's top level, not as a descent through its displayed ancestors. */
export function enterRow(row, options = {}) {
  const { nodes, top } = levelTree();
  const [start, ...rest] = row.split("/");
  let host = start.startsWith("r") ? Number(start.slice(1)) : top;
  for (const k of rest.map(Number)) {
    const child = nodes[host]?.children[k];
    if (!child || child.host === null) return;
    host = child.host;
  }
  return enterHost(host, options);
}

/**
 * Show a level by its host level under the entry's top level (or at the top level itself), as `enterRoot` does:
 * one of the Document shown, or, for a shell that reads the file shown alone, one of another file, in that file's view.
 */
export function enterHost(host, options = {}) {
  const level = localLevel(host);
  if (level >= 0) return enterRoot(level, options);
  const tree = levelTree();
  const node = tree?.nodes[host];
  const top = !options.standalone && host !== tree?.top ? topStep() : null;
  const step = { title: node?.title, via: null };
  const route = top ? [top, step] : [step];
  if (node?.module && previewModules()) {
    if (!options.newWindow) window.dispatchEvent(new Event("viewer-navigate"));
    return navigate({ path: route, reveal: true }, options);
  }
  if (!node || node.file === null || !doc.outline) return;
  if (!options.newWindow) window.dispatchEvent(new Event("viewer-navigate"));
  return navigate({ source: viewOfFile(node.file), path: route, reveal: true }, options);
}

/**
 * Show a level directly (as the subcircuit index or entry page does), keeping the entry's top level as the first
 * segment for a subcircuit so the user can return to it: a subcircuit defined in an included file opens that file as
 * a document of its own unless `options.here` keeps it in the current document, and `options.standalone` leaves out
 * the top-level prefix (for embedded single-subcircuit views).
 */
export function enterRoot(level, options = {}) {
  // a phone shows the drawing also for the level it shows already
  if (!options.newWindow) window.dispatchEvent(new Event("viewer-navigate"));
  const route = directRoute(level, options);
  if (same(route, path) && !options.newWindow) return;
  return navigate({ path: route, reveal: true }, options);
}

/**
 * The tree row of the path shown when it starts at the top level, as "0/1/0", or at a subcircuit
 * that the top level does not call (directly or under the top-level anchor with `via: null`), as
 * "r3/0"; otherwise null.
 */
export function pathRow() {
  // the visits of this document: of this source, or of any view of its entry when the shell reads the file shown alone
  const ours = (s) => (doc?.outline ? sameEntry : sameSource)(s.entry, currentSource());
  const local = path.slice(path.findLastIndex(s => !ours(s)) + 1);
  if (local.length === 0) return null;
  const { nodes, top } = levelTree();
  const titled = (s) => nodes.findIndex((n, h) => n && n.title === s.title && (h === top || uncalledRoots().includes(h)));
  const shown = (s) => sameSource(s.entry, currentSource()) && s.level >= 0;
  const hostOf = (s) => (shown(s) ? doc.levels[s.level]?.host : titled(s));
  let start = 0;
  let host = hostOf(local[0]);
  if (host === top && local.length > 1 && local[1].via === null) {
    start = 1;
    host = hostOf(local[1]);
  }
  if (host !== top && !uncalledRoots().includes(host)) return null;
  const row = [host === top ? "0" : rootPath(host)];
  for (let d = start + 1; d < local.length; d++) {
    const s = local[d];
    const k = nodes[host]?.children.findIndex(c => c.instance === s.via && c.host !== null &&
      (shown(s) ? c.host === doc.levels[s.level]?.host : nodes[c.host]?.title === s.title)) ?? -1;
    if (k < 0) return null;
    host = nodes[host].children[k].host;
    row.push(String(k));
  }
  return row.join("/");
}

/** The path by the names on it, to find it again in the document read again: its levels' titles and instances. */
export function namedPath(route = path) {
  return route.map(s => ({ title: s.title || doc.levels[s.level]?.title, via: s.via, entry: s.entry || currentSource() }));
}

/** Resolve only visits belonging to this entry; ancestors in other files need no local level. */
export function restorePath(named, level) {
  const next = named.map(s => ({ ...s, entry: s.entry || currentSource(),
    level: !s.entry || sameSource(s.entry, currentSource()) ? levelNamed(s.title) : -1 }));
  const found = next.length && next.at(-1).level === level
    && next.every(s => !sameSource(s.entry, currentSource()) || s.level >= 0);
  setPath(found ? next : defaultPath(level));
}

// ------------------------------------------------------------------ the bar above the drawing

/** Show the path in the bar: a segment per level, all but the last going back to theirs; and the up button. */
export function updatePath() {
  closeMore();
  const name = $("level-name");
  crumbs = path.map((s, d) => {
    const title = s.title || doc.levels[s.level]?.title;
    let crumb;
    if (d === path.length - 1) {
      crumb = document.createElement("span");
      crumb.className = "crumb current";
      crumb.setAttribute("aria-current", "location");
      setText(name, title);
      append(crumb, name);
    } else {
      crumb = document.createElement("button");
      crumb.type = "button";
      crumb.className = "crumb";
      setAttr(crumb, "title", m`Back to ${title}`);
      append(crumb, span("name", title));
      crumb.addEventListener("click", (e) => backTo(d, { newWindow: e.shiftKey }));
    }
    // a name that more than one unit of a library defines: which unit's
    const unit = unitLabel(s.entry || currentSource(), title);
    if (unit) append(crumb, span("unit", unit));
    if (s.via !== null) {
      append(crumb, span("via", s.via));
      setAttr(crumb, "title", d < path.length - 1 ? m`${m`Back to ${title}`} (${s.via})` : m`${title}, through ${s.via}`);
    }
    // the name and the instance read apart, as they are seen apart
    if (d < path.length - 1) setAttr(crumb, "aria-label", s.via !== null ? `${title} ${s.via}` : title);
    crumb.dataset.depth = String(d);
    return { crumb, sep: d > 0 ? separator() : null };
  });
  const ellipsis = document.createElement("button");
  ellipsis.type = "button";
  ellipsis.className = "crumb-more";
  setText(ellipsis, "…");
  setAttr(ellipsis, "title", m("The levels in between"));
  setAttr(ellipsis, "aria-label", m("The levels in between"));
  ellipsis.setAttribute("aria-haspopup", "menu");
  ellipsis.setAttribute("aria-expanded", "false");
  ellipsis.addEventListener("click", (e) => {
    if (menu.hidden) openMore(e.detail === 0);
    else closeMore();
  });
  more = { crumb: ellipsis, sep: separator() };
  if (path.length === 0) {
    setText(name, "");
    bar.replaceChildren(name);
  } else {
    bar.replaceChildren(
      crumbs[0].crumb,
      more.sep,
      more.crumb,
      ...crumbs.slice(1).flatMap((c) => [c.sep, c.crumb]),
    );
  }
  const up = path.length > 1 ? path.at(-2).title : null;
  // at the root the up button hides: the focus goes from it to the drawing first, so that the keys
  // act on the drawing at once. A browser that moves the focus off a hidden element only later,
  // as WebKit does, would otherwise give the next Enter to the hidden button.
  if (up === null && document.activeElement === $("up")) $("canvas").focus({ preventScroll: true });
  $("up").hidden = up === null;
  if (up !== null) {
    setText($("up-name"), up);
    setAttr($("up"), "title", m`Up to ${up} (Ctrl+E or Backspace; Shift opens a new window)`);
  }
  fitPath();
}

function separator() {
  const el = span("crumb-sep", "›");
  el.setAttribute("aria-hidden", "true");
  return el;
}

/** Leave the levels at `depths` out of the bar, behind the ellipsis. */
function leaveOut(depths) {
  hidden = depths.slice().sort((a, b) => a - b);
  crumbs.forEach((c, d) => {
    c.crumb.hidden = hidden.includes(d);
    if (c.sep) c.sep.hidden = c.crumb.hidden;
  });
  if (!more) return;
  more.crumb.hidden = hidden.length === 0;
  // the root's separator goes with the root
  more.sep.hidden = more.crumb.hidden || hidden.includes(0);
}

/**
 * Fit the path into the bar. As the bar narrows, the level's kind gives way first; then the levels
 * after the root, from the root's side, behind an ellipsis that lists them; then the root. The level
 * shown always stays, and its name is cut short only when nothing else is left to give way.
 */
function fitPath() {
  const kind = $("level-kind");
  bar.classList.add("measuring");
  kind.hidden = false;
  leaveOut([]);
  const over = () => bar.scrollWidth > bar.clientWidth + 0.5;
  if (over()) kind.hidden = true;
  const order = crumbs.map((_, d) => d).slice(1, -1);
  if (crumbs.length > 1) order.push(0);
  for (let n = 1; n <= order.length && over(); n++) leaveOut(order.slice(0, n));
  bar.classList.remove("measuring");
}

/** List the levels left out under the ellipsis; from the keyboard, with the focus on the first. */
function openMore(fromKeys) {
  menu.replaceChildren(
    ...hidden.map((d) => {
      const s = path[d];
      const b = document.createElement("button");
      b.type = "button";
      b.className = "path-menu-item";
      b.setAttribute("role", "menuitem");
      b.dataset.depth = String(d);
      const title = s.title || doc.levels[s.level]?.title;
      append(b, span("name", title));
      if (s.via !== null) append(b, span("via", s.via));
      setAttr(b, "aria-label", s.via !== null ? `${title} ${s.via}` : title);
      b.addEventListener("click", (e) => {
        closeMore();
        backTo(d, { newWindow: e.shiftKey });
      });
      return b;
    }),
  );
  // under the ellipsis, in the bar above the drawing
  const [at, within] = [more.crumb.getBoundingClientRect(), bar.parentElement.getBoundingClientRect()];
  menu.style.left = `${at.left - within.left}px`;
  menu.hidden = false;
  more.crumb.setAttribute("aria-expanded", "true");
  if (fromKeys && menu.firstElementChild) menu.firstElementChild.focus();
}

function closeMore() {
  if (menu.hidden) return;
  menu.hidden = true;
  if (more) more.crumb.setAttribute("aria-expanded", "false");
}

// the arrows move in the list, Escape closes it; a press elsewhere closes it too
menu.addEventListener("keydown", (e) => {
  const items = [...menu.children];
  const k = items.indexOf(document.activeElement);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const step = e.key === "ArrowDown" ? 1 : items.length - 1;
    items[k < 0 ? 0 : (k + step) % items.length].focus();
  } else if (e.key === "Escape") {
    closeMore();
    more.crumb.focus();
  } else if (e.key === "Tab") {
    closeMore();
    return;
  } else {
    return;
  }
  e.preventDefault();
  e.stopPropagation();
});
document.addEventListener(
  "pointerdown",
  (e) => {
    if (!menu.hidden && !menu.contains(e.target) && !(more && more.crumb.contains(e.target))) closeMore();
  },
  true,
);
// the bar narrows or widens with the window and the side panel
new ResizeObserver(() => {
  closeMore();
  fitPath();
}).observe(bar.parentElement);

$("up").addEventListener("click", (e) => ascend({ newWindow: e.shiftKey }));
