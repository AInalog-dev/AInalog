// Review one export snapshot. Keep the archive names and readers chosen before the
// dialog opened, including any suffixes assigned to avoid portable name collisions.
import { form } from "./dialog.js";
import { m, setAttr, setText } from "./i18n.js";
import { PROJECT_MANIFEST } from "./manifest.js";

// Source indices and pool prefixes belong to one reading only. Compare each
// include and subcircuit call by its destination in the portable project.
// This also catches a redirect when both destinations are still in the graph.
export function projectReading(outline, nameOf) {
  const names = outline.files.map(nameOf);
  const files = new Map();
  for (const [i, file] of outline.files.entries()) {
    const links = new Map(), calls = new Map(), definitions = [];
    for (const { line, file: target } of file.includes) links.set(`include:${line}`, names[target]);
    for (const [position, index] of file.levels.entries()) {
      const level = outline.levels[index];
      if (level.kind === "subckt") definitions.push(level);
      for (const call of level.calls) {
        const key = `call:${position}:${call.master}`;
        const target = call.level == null ? null : outline.levels[call.level];
        calls.set(key, { master: call.master, target });
        if (target) links.set(key, names[target.file]);
      }
    }
    files.set(names[i], { hash: file.text_hash, format: file.format, links, calls, definitions });
  }
  return files;
}

function changed(path) {
  throw new Error(`${path}: ${m("The project dependencies could not be verified. Check the draft and try again. Your edits are still kept.")}`);
}

function redirected(actual, expected) {
  throw new Error(m`Reopening this project would use ${actual} instead of ${expected}. Check the selected files and try again.`);
}

const fold = name => name.replace(/[A-Z]/g, c => c.toLowerCase());
function named(items, name, format) {
  const exact = items.filter(item => item.name === name);
  const matches = exact.length || format !== "spice" ? exact : items.filter(item => fold(item.name) === fold(name));
  return matches.length === 1 ? matches[0] : null;
}

function matches(name, definition, format) {
  return name === definition || (format === "spice" && fold(name) === fold(definition));
}

// A retry only consults the captured unit graph and archive names, never the
// live library or an entry resolved from the user's reduced selection.
export function bindingSnapshot({ library, id }, names, readings) {
  const bindings = new Map();
  for (const key of [id, ...readings.keys()]) {
    bindings.set(key, library.units.get(key).uses.map(use => ({
      ...use, path: names.get(library.entryPath(use.unit)),
    })));
  }
  return { id, bindings, readings };
}

// Traverse calls, not the entire manifest. An entry path may describe several
// units with different uses, so queue and deduplicate by id within this library.
export async function collectUnitReadings(unit, outline, visited, read) {
  const pending = new Map([[unit.id, outline]]);
  const records = [];
  for (const [id, graph] of pending) {
    const uses = unit.library.units.get(id).uses;
    for (const level of graph.levels) {
      for (const call of level.calls) {
        const use = named(uses, call.master, graph.files[level.file]?.format);
        if (!use || pending.has(use.unit) || !visited.has(unit.library.entryPath(use.unit))) continue;
        const record = await read(use.unit);
        pending.set(use.unit, record.document.outline);
        records.push(record);
      }
    }
  }
  return records;
}

// An unresolved call may have been ambiguous only after the optional pool
// files joined it. Ask the same reader, without parsing diagnostic prose.
// Find a transition from resolved to unresolved in the original pool order.
async function checkMissing(pool, path, key, master, expected, definition) {
  if (!pool || !pool.names.has(expected) || !pool.extras.length) return;
  const resolves = async count => {
    const reading = await pool.read(count);
    const file = reading.get(path);
    const target = file?.calls.get(key)?.target;
    return file?.links.get(key) === expected && target?.kind === "subckt" &&
      matches(target.title, definition, reading.get(expected)?.format);
  };
  if (!await resolves(0)) return;
  let lo = 0, hi = pool.extras.length;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (await resolves(mid)) lo = mid;
    else hi = mid;
  }
  const conflict = pool.extras[lo];
  throw new Error(m`Reopening this project cannot resolve ${master} from ${expected}. Check ${conflict} and try again.`);
}

// A format-2 unit reads its bindings as interfaces, not local levels. A
// format-1 project can instead find a visited unit through Auto Include.
// Expand only those calls, from the library readings captured before review.
// Keep the original graph intact for a retry with a different selection.
export async function expandBindings(before, after, unit, pool = null) {
  const expanded = new Map();
  const pending = new Map([[unit.id, before]]);
  for (const [id, reading] of pending) {
    const uses = unit.bindings.get(id);
    for (const [path, file] of reading) {
      const links = new Map(file.links);
      const reopened = after.get(path);
      for (const [key, { master }] of file.calls) {
        const actual = reopened?.links.get(key);
        const use = named(uses, master, file.format);
        if (!use) continue;
        const expected = use.path;
        const original = unit.readings.get(use.unit);
        const entry = original?.get(expected);
        if (!actual) {
          if (entry && reopened?.calls.has(key) && matches(use.name, use.definition, entry.format)) {
            await checkMissing(pool, path, key, master, expected, use.definition);
            if (pool?.names.has(expected)) changed(expected);
          }
          continue;
        }
        if (!expected) changed(actual);
        if (actual !== expected) redirected(actual, expected);
        if (!entry) changed(expected);
        if (!pending.has(use.unit)) pending.set(use.unit, original);
        const target = reopened.calls.get(key).target;
        const definition = named(entry.definitions.map(level => ({ name: level.title, level })),
          use.definition, entry.format)?.level;
        if (!definition || target.kind !== "subckt" || definition.title !== target.title ||
            definition.lines?.[0] !== target.lines?.[0]) changed(expected);
        links.set(key, expected);
      }
      const prior = expanded.get(path);
      if (prior && (prior.hash !== file.hash || prior.format !== file.format ||
          prior.links.size !== links.size || [...links].some(([key, name]) => prior.links.get(key) !== name))) changed(path);
      expanded.set(path, { ...file, links });
    }
  }
  return expanded;
}

export function verifyReading(before, after) {
  // A second copy can be harmless. Its decoded text, dialect and every
  // downstream resolution must agree, not just its basename or its bytes.
  const replaced = new Set(), replacements = new Set();
  function equivalent(expected, actual) {
    const a = before.get(expected), b = after.get(actual);
    if (!a || !b || a.hash !== b.hash || a.format !== b.format || a.links.size !== b.links.size) return false;
    for (const [key, name] of a.links) if (b.links.get(key) !== name) return false;
    return true;
  }
  // Compare edges first so a shadowing extra can be identified by both paths.
  // Diagnostics already present in the original are not a reason to refuse it.
  for (const [path, file] of before) {
    const other = after.get(path);
    if (!other) continue;
    for (const [key, expected] of file.links) {
      const actual = other.links.get(key);
      if (actual && actual !== expected) {
        if (equivalent(expected, actual)) {
          replaced.add(expected);
          replacements.add(actual);
          continue;
        }
        redirected(actual, expected);
      }
    }
  }
  for (const [path, file] of before) {
    const other = after.get(path);
    if (!other && replaced.has(path)) continue;
    if (!other || file.hash !== other.hash || file.format !== other.format) changed(path);
    for (const [key, name] of file.links) if (!other.links.has(key)) changed(name);
    for (const [key, name] of other.links) if (!file.links.has(key)) changed(name);
  }
  for (const path of after.keys()) if (!before.has(path) && !replacements.has(path)) changed(path);
}

/** A dependency is selected with its consumer. Removing a consumer never removes its
 * dependencies: in particular a sidecar can be excluded without excluding its netlist. */
export function projectSelection(contents) {
  const { entries, entry, file, pool, formats, paths } = contents;
  const byName = new Map(entries.map(e => [e.name, e]));
  const selected = new Set(byName.keys());
  const consumers = new Map();
  function checkLinks() {
    const check = name => {
      if (!selected.has(name)) throw new Error(m`${name} is missing or has a different size in the archive.`);
    };
    check(entry);
    if (file) check(file);
    for (const e of entries) {
      if (e.required) check(e.name);
      if (selected.has(e.name)) for (const name of e.requires ?? []) check(name);
    }
  }
  checkLinks();
  for (const e of entries) {
    for (const name of e.requires ?? []) {
      if (!consumers.has(name)) consumers.set(name, []);
      consumers.get(name).push(e.name);
    }
  }
  // Iterative closure also handles shared dependencies and cycles.
  const required = new Set([entry, ...entries.filter(e => e.required).map(e => e.name)]);
  if (file) required.add(file);
  for (const name of required) {
    for (const dependency of byName.get(name).requires ?? []) required.add(dependency);
  }

  function choose(names, include) {
    const pending = new Set(names);
    for (const name of pending) {
      if (required.has(name) || selected.has(name) === include) continue;
      if (include) selected.add(name);
      else selected.delete(name);
      const linked = include ? byName.get(name).requires : consumers.get(name);
      for (const next of linked ?? []) pending.add(next);
    }
  }

  function snapshot() {
    checkLinks();
    const kept = entries.filter(e => selected.has(e.name));
    const directories = new Set();
    for (const { name } of kept) {
      for (let i = name.indexOf("/"); i >= 0; i = name.indexOf("/", i + 1)) directories.add(name.slice(0, i));
    }
    return {
      ...contents,
      entries: kept,
      pool: pool.filter(name => selected.has(name)),
      formats: Object.fromEntries(Object.entries(formats).filter(([name]) => selected.has(name))),
      paths: paths.filter(dir => directories.has(dir.path)),
    };
  }
  const linked = [...consumers.keys()].some(name => !required.has(name));
  return { selected, required, choose, snapshot, linked };
}

function element(tag, className, text) {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) setText(el, text);
  return el;
}

export async function reviewProject(contents, { title, action, row, box, prepare }) {
  const selection = projectSelection(contents);
  const { required, selected } = selection;
  const clipboard = [], extra = [], fixed = [];
  for (const e of contents.entries) {
    // A real folder named temporary/ is ordinary project data.
    if (e.path.startsWith("<temporary>/")) clipboard.push(e);
    else if (required.has(e.name)) fixed.push(e);
    else extra.push(e);
  }
  const header = element("div", "project-summary");
  const count = element("span", "project-count");
  count.setAttribute("role", "status");
  header.append(element("strong", "", m("Files in the ZIP")), count);
  const parts = [header];
  const warning = element("div", "dialog-warning project-warning");
  const paste = element("p", "", m("This project includes clipboard content."));
  const extras = element("p", "", m("Review extra files before sharing. They may include files opened earlier in this tab."));
  warning.append(paste, extras);
  parts.push(warning);
  const list = element("div", "project-files");
  list.tabIndex = 0;
  list.setAttribute("role", "region");
  setAttr(list, "aria-label", m("Files in the ZIP"));
  parts.push(list);
  const boxes = new Map();
  const groups = [];
  function checkbox(names) {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.addEventListener("change", () => {
      selection.choose(names, input.checked);
      refresh();
    });
    return input;
  }
  function group(files, label, kind) {
    if (!files.length) return;
    const section = element("fieldset", "project-group " + kind);
    const legend = element("legend", "");
    const heading = element("label", "dialog-choice");
    const names = files.map(e => e.name).filter(name => !required.has(name));
    if (names.length > 1) {
      const input = checkbox(names);
      groups.push({ input, names });
      heading.append(input);
    }
    heading.append(element("span", "", label), element("span", "project-total", String(files.length)));
    legend.append(heading);
    section.append(legend);
    for (const e of files) {
      const line = element("label", "dialog-choice project-file");
      const input = checkbox([e.name]);
      input.disabled = required.has(e.name);
      boxes.set(e.name, input);
      line.append(input, element("bdi", "project-member", e.member));
      if (input.disabled) line.append(element("span", "project-role", e.name === contents.entry ? m("Entry file") : m("Dependency")));
      section.append(line);
    }
    list.append(section);
  }
  group(clipboard, m("Clipboard content"), "clipboard");
  group(extra, m("Extra files"), "extra");
  group(fixed, m("Required files"), "required");
  const manifest = element("div", "project-manifest");
  manifest.append(element("span", "project-member", PROJECT_MANIFEST), element("span", "project-role", m("Project manifest")));
  list.append(manifest);
  if (selection.linked) parts.push(element("p", "dialog-note",
    m("Selecting a file includes its dependencies. Removing a dependency also removes the files that need it.")));
  parts.push(row);
  const conflict = element("p", "dialog-warning project-conflict");
  conflict.setAttribute("role", "alert");
  conflict.style.overflowWrap = "anywhere";
  parts.push(conflict);

  function refresh() {
    conflict.hidden = true;
    for (const [name, input] of boxes) input.checked = selected.has(name);
    for (const { input, names } of groups) {
      input.checked = names.every(name => selected.has(name));
      input.indeterminate = !input.checked && names.some(name => selected.has(name));
    }
    paste.hidden = !clipboard.some(e => selected.has(e.name));
    extras.hidden = !extra.some(e => selected.has(e.name));
    warning.hidden = paste.hidden && extras.hidden;
    setText(count, m`${selected.size} of ${boxes.size} selected`);
  }
  refresh();
  // The form stays open on a failed check. Freeze only the choices while checking:
  // Cancel and Escape must still work, and no host picker runs until the form accepts.
  return form({ title, action, parts, wide: true, focus: list, async answer() {
    const choices = [box, ...groups.map(g => g.input), ...boxes.values()].filter(input => !input.disabled);
    for (const input of choices) input.disabled = true;
    try {
      const archive = await prepare(selection.snapshot(), box.checked);
      // close() can already have run while the form's close event is still queued.
      return list.closest("dialog")?.open ? archive : undefined;
    } catch (error) {
      setText(conflict, error.message || String(error));
      conflict.hidden = false;
      conflict.scrollIntoView({ block: "nearest" });
      list.focus({ preventScroll: true });
      return undefined;
    } finally {
      for (const input of choices) input.disabled = false;
    }
  } });
}
