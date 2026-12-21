// The subcircuits that the top level does not call, and the level a document opens on. A netlist of
// subcircuits alone, such as a library, or a testbench defined but never instantiated, has a top
// level with nothing on it; the hierarchy would list nothing below it. The levels that no chain of
// instances from the top level reaches are listed as roots of trees of their own, each with the
// subcircuits it calls, and the page opens on one of them when the top level has no objects.
// Levels are named by their host levels (level-tree.js), as the hierarchy names them.

import { doc } from "./state.js";
import { m } from "./i18n.js";
import { levelTree, localLevel, outlineTree } from "./level-tree.js";
import { isEarlier, oldVersion } from "./old-version.js";

let cached = { doc: null, roots: [] };

/**
 * The host levels that no chain of subcircuit instances from the top level reaches and that start a tree
 * of their own, in the order of the netlist. A level that a root calls, or one that calls it
 * around a cycle that nothing else calls, hangs below that root and is not a root itself; of
 * levels that call each other and nothing outside, the first starts the tree. A level that calls
 * itself is called by nothing else all the same.
 */
export function uncalledRoots() {
  if (!doc) return [];
  if (cached.doc !== doc) cached = { doc, roots: compute(levelTree()) };
  return cached.roots;
}

/** The host levels of subcircuits (excluding Verilog-A modules) that no chain of instances from the top level reaches. */
export function uncalledCircuitRoots() {
  const tree = levelTree();
  if (!tree) return [];
  return uncalledRoots().filter((h) => tree.nodes[h] && !tree.nodes[h].module);
}

/** Whether `index` is an included file level whose statements splice into level 0 (no enclosing circuit below 0). */
function splicesIntoTop(levels, index) {
  let at = levels[index]?.parent;
  const seen = new Set([index]);
  while (at !== null && at !== undefined) {
    if (at === 0) return true;
    if (seen.has(at)) return false;
    seen.add(at);
    const lv = levels[at];
    if (!lv || lv.circuit) return false;
    at = lv.parent;
  }
  return false;
}

/**
 * The subcircuit an entry read alone opens on, by its outline, when its entry page would list it alone and leave at
 * once for it (entry-page.js `openOnlyRoot`): the entry's own file (and any file spliced into its top level) holds no
 * record besides its header, its level has no instance, and the one subcircuit nothing calls, a module of Verilog-A
 * aside, is written in another file. Its `host` level, `title`, `file` and the entry's `top` title, as the outline
 * names them; null otherwise.
 */
export function onlyRootOf(outline) {
  const top = outline?.levels[0];
  if (!top || top.file !== 0 || top.instances !== 0 || outline.files[0]?.records !== 0) return null;
  // an entry of an earlier version stays, as its page says which viewer reads it
  if (isEarlier(top.version)) return null;
  // an included file spliced into the top level may add top-level graphics; read the entry to check
  if (outline.levels.some((lv, k) => k > 0 && lv.kind === "file" && lv.file !== null && lv.file !== undefined
    && (outline.files[lv.file]?.records ?? 0) > 0 && splicesIntoTop(outline.levels, k))) return null;
  const tree = outlineTree(outline);
  const roots = compute(tree).filter((h) => !tree.nodes[h].module);
  const level = roots.length === 1 ? outline.levels[roots[0]] : null;
  if (!level || level.file === null || level.file === 0) return null;
  return { host: roots[0], title: level.title, file: outline.files[level.file].path, top: top.title };
}

function compute(tree) {
  const { nodes, top } = tree;
  if (!nodes[top]) return [];
  const callees = (l) => nodes[l].children.map((c) => c.host).filter((k) => k !== null && nodes[k]);
  /** Add `from` and the levels below it to `seen`. */
  const reach = (from, seen) => {
    const stack = [from];
    while (stack.length > 0) {
      const l = stack.pop();
      if (seen.has(l)) continue;
      seen.add(l);
      stack.push(...callees(l));
    }
  };
  const seen = new Set();
  reach(top, seen);
  const rest = nodes.flatMap((n, k) => (n && !seen.has(k) ? [k] : []));
  const called = new Set();
  for (const l of rest) for (const k of callees(l)) if (k !== l) called.add(k);
  const roots = rest.filter((l) => !called.has(l));
  for (const r of roots) reach(r, seen);
  // what is left is called only around cycles that nothing outside calls
  for (const l of rest) {
    if (seen.has(l)) continue;
    roots.push(l);
    reach(l, seen);
  }
  return roots.sort((a, b) => a - b);
}

/**
 * The level of the Document shown a document opens on, and a line that says why when it is not the top level. The top
 * level when it has something, objects that have no position yet included; when the entry's top level has no objects at
 * all and the whole document has exactly one subcircuit that nothing calls (a module of Verilog-A aside), and that
 * subcircuit is in this reading, that subcircuit; otherwise the top level (when there are two or more, the entry page
 * lists them instead of choosing one).
 */
export function startLevel() {
  const top = doc.levels[0];
  if (!top || top.kind !== "file" || !top.empty || top.unplaced.length > 0) return { level: 0, note: "" };
  if (doc.outline && doc.file !== doc.outline.files[0]?.path) return { level: 0, note: "" };
  if (oldVersion(doc, 0)) return { level: 0, note: "" };
  const roots = uncalledCircuitRoots();
  if (roots.length !== 1) return { level: 0, note: "" };
  const level = localLevel(roots[0]);
  if (level < 0) return { level: 0, note: "" };
  return { level, note: m`The top level is empty; showing ${doc.levels[level].title}.` };
}
