// The agent API, `window.rnlViewer` (version 1): the viewer's commands for an agent that runs scripts in the page, or that
// a shell passes them to. It lists the commands of the command table (commands.json) that this shell offers, runs one
// by its id as its menu item does, with arguments where its entry's `agent` field takes some, and tells what the page
// shows. Each entry of the table says what an agent may do with it (`agent`): "run" it as a person would, give it the
// arguments it names in place of a dialog (`{ "args": { ... } }`), or leave it to a person ("person"), such as Exit or
// a dialog of settings. A command that would drop a person's changes asks the person, as it does for the menu.
// `window.viewer` (main.js) stays a handle for tests, with no promise kept.

import { m, locale, setLanguage, translate, uiLanguages } from "./i18n.js";
import { EMBED_COMMANDS, isChecked, isEnabled, offeredCommands, runCommand } from "./commands.js";
import { isDark, setBackground } from "./background.js";
import { modal } from "./dialog.js";
import { reloadsChanged, setReloadChanged } from "./disk-changes.js";
import { note } from "./editor.js";
import { dirtyPaths, fileText, unappliedPaths } from "./edits.js";
import { gridSettings, setGrid, validGridSetting } from "./grid.js";
import { levelTree } from "./level-tree.js";
import { isLoading } from "./open.js";
import { includeStd } from "./standard-package.js";
import { toggleAutoInclude, toggleIncludeStd } from "./pool.js";
import { problemCounts } from "./problems.js";
import { select } from "./selection.js";
import { shell } from "./shell.js";
import { previewShown, solving } from "./solve.js";
import { keptTimeall, setSolverSettings, setTimeall, solverSettingsKept } from "./solve-settings.js";
import { current, doc, path, selected } from "./state.js";
import { isMinimal } from "./minimal.js";
import { enterHost, enterRoot } from "./subcircuits.js";
import { clearLevelComments, commentOnSelection, deleteCommentRecord } from "./comment-actions.js";
import { fitDrawingBox, fitSceneBox, focusPadding, objectBox, setSceneView, viewState } from "./drawing.js";
import { load } from "./util.js";

/** The most places `find` gives. */
const MAX_FOUND = 200;

/**
 * The commands that take a path from an agent, and the path each takes: a file to read, a folder, or a file to write (or a
 * folder to write into, for a solve of several files). A shell that takes them (`agentPath`, the local program's) checks
 * the path is below a folder allowed already, and gives it to the command in place of its chooser (`agentChoose`).
 */
const PATH_KINDS = {
  open: "file",
  "include-file": "file",
  "include-folder": "folder",
  "add-path-subfolders": "folder",
  "save-as": "write",
  "save-as-utf8": "write",
  "export-svg": "write",
  "export-png": "write",
  "save-project": "write",
  "solve-save": "write",
  "solve-save-utf8": "write",
};

/** The settings `set-setting` changes, each with what it takes and how it is set and read. */
const SETTINGS = {
  background: {
    valid: (v) => v === "light" || v === "dark",
    set: (v) => setBackground(v),
    get: () => (isDark() ? "dark" : "light"),
  },
  // the grid's settings, as View › Grid › Grid Settings sets them: any of shown, style, spacing, major and axes
  grid: {
    valid: (v) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 0 &&
      Object.entries(v).every(([key, value]) => validGridSetting(key, value)),
    set: (v) => setGrid(v),
    get: () => gridSettings(),
  },
  language: {
    valid: (v) => typeof v === "string" && uiLanguages().some((l) => l.code === v),
    set: (v) => setLanguage(v),
    get: () => locale(),
  },
  "include-std": {
    valid: (v) => typeof v === "boolean",
    set: toggleIncludeStd,
    get: includeStd,
  },
  "auto-include": {
    valid: (v) => typeof v === "boolean",
    set: (v) => toggleAutoInclude(v),
    get: () => load("auto-include", true),
  },
  "reload-changed": {
    offered: () => !!shell?.watchFiles,
    valid: (v) => typeof v === "boolean",
    set: (v) => setReloadChanged(v),
    get: () => reloadsChanged(),
  },
  // the solver's settings, as Solve › Settings keeps them: by the key of a setting of the solver's table, a value, or
  // null for its default, over those kept; the solver checks them first, and what it refuses keeps nothing
  solver: {
    offered: () => !!shell?.solverTable,
    valid: (v) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 0,
    set: (v) => setSolverSettings(v),
    get: () => solverSettingsKept(),
  },
  // the seconds all the circuits of a solve share (rnl solve --timeall), or null for none
  timeall: {
    offered: () => !!shell?.solve,
    valid: (v) => v === null || (typeof v === "number" && Number.isFinite(v) && v > 0),
    set: (v) => setTimeall(v),
    get: () => keptTimeall(),
  },
};

/** The commands that only an agent runs (the table's `agent` list), by id: what each does with its arguments. */
const AGENT_ONLY = {
  "list-comments": listComments,
  /** Show a circuit by its name, as the subcircuit index does. */
  "go-level": async ({ name }) => {
    if (!doc) return failure("not-found", "No netlist is open.");
    const level = doc.levels.findIndex((l) => l.title === name);
    if (level >= 0) {
      await enterRoot(level);
      return done();
    }
    // a circuit of another file of a document read one file at a time
    const nodes = levelTree()?.nodes ?? [];
    const host = Object.keys(nodes).find((h) => nodes[h]?.title === name);
    if (host === undefined) return failure("not-found", `No circuit is named ${name}.`);
    await enterHost(Number(host));
    return done();
  },
  /** Select an object by its name, of the circuit shown first, as a click on its name in the text does. */
  select: async ({ name, kind }) => {
    if (!doc) return failure("not-found", "No netlist is open.");
    const found = findObject(name, kind);
    if (!found) return failure("not-found", `No object is named ${name}${kind === undefined ? "" : ` (${kind})`}.`);
    await select(found[1], "source");
    return done();
  },
  /** Center and frame an object on the current circuit without changing the selection. */
  focus: async ({ name, kind, padding, zoom, factor }) => {
    if (zoom !== undefined && factor !== undefined) return failure("invalid-args", "Pass either zoom or factor, not both.");
    if (zoom !== undefined && !(zoom > 0)) return failure("invalid-args", "The zoom must be greater than 0.");
    if (factor !== undefined && !(factor > 0)) return failure("invalid-args", "The factor must be greater than 0.");
    if (padding !== undefined && padding < 0) return failure("invalid-args", "The padding must be nonnegative.");
    if (!doc) return failure("not-found", "No netlist is open.");
    const level = doc.levels[current];
    if (!level || !viewState()) return failure("not-found", "No drawing is shown.");
    const found = findObject(name, kind);
    if (!found || found[0].level !== level.host) {
      return failure("not-found", `No object is named ${name}${kind === undefined ? "" : ` (${kind})`}.`);
    }
    const idx = found[1];
    let box = objectBox(idx);
    if (!box && (found[0].kind === "usage" || found[0].kind === "group")) {
      const bounds = level.usages?.find((u) => u.object === idx)?.frame?.bounds;
      if (Array.isArray(bounds) && bounds.length === 4 && bounds.every((n) => ofType(n, "number"))) {
        box = { x0: bounds[0], y0: bounds[1], x1: bounds[2], y1: bounds[3] };
      }
    }
    if (!box) return failure("not-found", `The object ${name} is not placed on this drawing.`);
    return done(fitDrawingBox(box, { padding: padding === undefined ? focusPadding() : padding, zoom, factor }));
  },
  /** Move or zoom the viewport using scene coordinates (y up) and absolute or relative zoom. */
  "set-view": async ({ center, bounds, padding, zoom, factor }) => {
    if (center === undefined && bounds === undefined && zoom === undefined && factor === undefined) {
      return failure("invalid-args", "Pass at least one of center, bounds, zoom or factor.");
    }
    if (center !== undefined && bounds !== undefined) return failure("invalid-args", "Pass either center or bounds, not both.");
    if (zoom !== undefined && factor !== undefined) return failure("invalid-args", "Pass either zoom or factor, not both.");
    if (bounds !== undefined && (zoom !== undefined || factor !== undefined)) {
      return failure("invalid-args", "Pass either bounds or zoom/factor, not both.");
    }
    if (padding !== undefined && padding < 0) return failure("invalid-args", "The padding must be nonnegative.");
    if (zoom !== undefined && !(zoom > 0)) return failure("invalid-args", "The zoom must be greater than 0.");
    if (factor !== undefined && !(factor > 0)) return failure("invalid-args", "The factor must be greater than 0.");
    if (center !== undefined && !(Array.isArray(center) && center.length === 2 && center.every((n) => ofType(n, "number")))) {
      return failure("invalid-args", "The center must be an array of two finite numbers [x, y].");
    }
    if (bounds !== undefined && !(Array.isArray(bounds) && bounds.length === 4 && bounds.every((n) => ofType(n, "number")))) {
      return failure("invalid-args", "The bounds must be an array of four finite numbers [x0, y0, x1, y1].");
    }
    if (!doc) return failure("not-found", "No netlist is open.");
    if (!viewState()) return failure("not-found", "No drawing is shown.");
    if (bounds !== undefined) return done(fitSceneBox(bounds, { padding }));
    return done(setSceneView({ center, zoom, factor }));
  },
  /** Delete a single comment on the current circuit without prompting. */
  "delete-comment": async ({ id, source }) => {
    if (id === "") return failure("invalid-args", "The comment id is empty.");
    if (source !== undefined && source === "") return failure("invalid-args", "The comment source is empty.");
    const level = doc?.levels[current];
    if (!level) return failure("not-found", "No circuit is shown.");
    const matches = (level.comments ?? []).filter((c) => c.id === id && (source === undefined || c.file === source));
    if (matches.length === 0) return failure("not-found", `No comment has id ${id}${source === undefined ? "" : ` in ${source}`}.`);
    if (matches.length > 1) {
      return failure("invalid-args", `More than one comment has id ${id}; pass source to pick one.`);
    }
    const match = matches[0];
    try {
      const res = await deleteCommentRecord({ id: match.id, file: match.file, person: false });
      if (!res) return failure("failed", "The comment was not deleted because the document changed.");
      return done({ id: res.id, path: res.path, replies: res.replies });
    } catch (error) {
      const reason = error?.reason === "busy" || error?.reason === "invalid-args" ? error.reason : "failed";
      return failure(reason, error instanceof Error ? error.message : String(error));
    }
  },
  /** Delete all matching persisted comments on the current circuit without prompting. */
  "clear-comments": async ({ source, layer, status }) => {
    if (source !== undefined && source === "") return failure("invalid-args", "The comment source is empty.");
    if (layer !== undefined && layer === "") return failure("invalid-args", "The comment layer is empty.");
    if (status !== undefined && status !== "open" && status !== "resolved") {
      return failure("invalid-args", "The status must be open or resolved.");
    }
    if (!doc?.levels[current]) return failure("not-found", "No circuit is shown.");
    try {
      return done(await clearLevelComments({ source, layer, status, person: false }));
    } catch (error) {
      const reason = error?.reason === "busy" || error?.reason === "invalid-args" ? error.reason : "failed";
      const text = error instanceof Error ? error.message : String(error);
      const count = typeof error?.deleted === "number" && error.deleted > 0 ? ` (${error.deleted} deleted)` : "";
      return failure(reason, `${text}${count}`);
    }
  },
  /** The places of a text in the files of the netlist: each `{ file, line, column }`, counted from 1. */
  find: async ({ text }) => {
    if (!doc) return failure("not-found", "No netlist is open.");
    if (text === "") return failure("invalid-args", "The text to find is empty.");
    const found = [];
    for (const file of doc.files) {
      const lines = fileText(file.path).split(/\r?\n/);
      for (let i = 0; i < lines.length && found.length < MAX_FOUND; i++) {
        for (let at = lines[i].indexOf(text); at >= 0 && found.length < MAX_FOUND; at = lines[i].indexOf(text, at + 1)) {
          found.push({ file: file.path, line: i + 1, column: at + 1 });
        }
      }
    }
    return done({ found, more: found.length === MAX_FOUND });
  },
  /**
   * Comment on Selection, with the words given and no card: a new comment about `anchor`, a reference such as "#R1", or
   * the level for null, or the object selected when it is left out; `by` the agent's own name, none when left out (never
   * the person's); `marks`, statements in the coordinates of the level. Gives what was written: `{ id, path, replies }`.
   */
  "comment-selection": async ({ text, anchor, by, marks }) => {
    if (!doc) return failure("not-found", "No netlist is open.");
    try {
      return done(json(await commentOnSelection({ text, anchor, by, marks })));
    } catch (error) {
      if (error?.reason === "busy") return failure("busy", error instanceof Error ? error.message : String(error));
      throw error;
    }
  },
  /** Change one of the settings of `SETTINGS`. */
  "set-setting": async ({ key, value }) => {
    const setting = Object.hasOwn(SETTINGS, key) ? SETTINGS[key] : null;
    if (!setting || (setting.offered && !setting.offered())) {
      return failure("invalid-args", `No setting ${key} here; these are: ${settingKeys().join(", ")}.`);
    }
    if (!setting.valid(value)) return failure("invalid-args", `The setting ${key} does not take ${JSON.stringify(value)}.`);
    try {
      await setting.set(value);
    } catch (error) {
      // (what the solver refuses, in its words)
      return failure("invalid-args", error instanceof Error ? error.message : String(error));
    }
    return done({ [key]: setting.get() });
  },
};

function findObject(name, kind) {
  if (!doc) return null;
  const host = doc.levels[current]?.host;
  const matching = doc.objects.map((o, i) => [o, i]).filter(([o]) => o.name === name && (kind === undefined || o.kind === kind));
  return matching.find(([o]) => o.level === host) ?? matching[0] ?? null;
}

const done = (result = null) => ({ ok: true, result });
const failure = (reason, message) => ({ ok: false, reason, message });
const settingKeys = () => Object.keys(SETTINGS).filter((key) => !SETTINGS[key].offered || SETTINGS[key].offered());

/** A label without its access key and the dots of a dialog, translated: "Save Solved Copy As". */
const plain = (label) => translate(label).replace(/\(&.\)/, "").replace("&", "").replace(/(\.\.\.|…)$/, "").trim();

/** The entry of an offered command, by its id, with the menu it is in; null for none. */
function entryOf(id) {
  return offeredCommands().find(({ item }) => item.id === id) ?? null;
}

/** What a command takes: `{ name: type }`, a type with "?" when it may be left out; null for none. */
const argsOf = (item) => (item.agent !== null && typeof item.agent === "object" ? item.agent.args : null);

/** Whether `value` is of `type`: "string", "number" (finite), "boolean", "path" (a string not empty) or "any". */
function ofType(value, type) {
  if (type === "any") return value !== undefined;
  if (type === "path") return typeof value === "string" && value !== "";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === type;
}

/** What is wrong with `args` for a command that takes `spec`: a message, or null. */
function argsProblem(spec, args) {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return "The arguments are not an object.";
  const wanted = spec ?? {};
  for (const name of Object.keys(args)) if (!Object.hasOwn(wanted, name)) return `It takes no argument ${name}.`;
  for (const [name, type] of Object.entries(wanted)) {
    const optional = type.endsWith("?");
    if (args[name] === undefined) {
      if (!optional) return `It needs the argument ${name}.`;
    } else if (!ofType(args[name], optional ? type.slice(0, -1) : type)) {
      return `The argument ${name} is not a ${optional ? type.slice(0, -1) : type}.`;
    }
  }
  return null;
}

/** The commands this shell offers, as `commands()` gives them. */
function commands() {
  return offeredCommands()
    .filter(({ item }) => !shell?.embed || EMBED_COMMANDS.includes(item.id))
    .map(({ item, menu }) => ({
      id: item.id,
      label: plain(item.label),
      menu: menu === null ? null : plain(menu),
      keys: item.keys ?? [],
      check: !!item.check,
      checked: item.check ? isChecked(item.id) : null,
      enabled: item.agent === "person" || !!AGENT_ONLY[item.id] ? true : isEnabled(item.id),
      agent: item.agent === "person" ? "person" : argsOf(item) ? "args" : "run",
      args: argsOf(item),
    }));
}

let running = Promise.resolve(); // the command an agent runs, which the next one waits for

/**
 * Run the command `id` with `args`, after the one run before it is done: `{ ok: true, result }` once it is done (with
 * `path`, as the program resolved it, and `used`, whether the command took it, for one given a path), or
 * `{ ok: false, reason, message }`, where `reason` is "not-found" (no such command here), "refused" (a person runs it,
 * or a path is not below a folder allowed), "invalid-args", "disabled" (not now, as its menu item is greyed), "busy" (a
 * dialog is open, a netlist is being read, or a solve runs), "exists" (a file is there, and `overwrite` was not true)
 * or "failed" (it threw).
 */
function run(id, args = {}) {
  const result = running.then(() => runNow(id, args ?? {}));
  running = result.catch(() => {});
  return result;
}

async function runNow(id, args) {
  const entry = typeof id === "string" ? entryOf(id) : null;
  if (!entry || (shell?.embed && !EMBED_COMMANDS.includes(id))) return failure("not-found", `This viewer has no command ${id}.`);
  const { item } = entry;
  if (item.agent === "person") return failure("refused", `${plain(item.label)} is for a person to choose.`);
  const spec = argsOf(item);
  const problem = argsProblem(spec, args);
  if (problem) return failure("invalid-args", problem);
  // A command takes a path from an agent only when the shell checks it.
  const pathArg = spec ? Object.keys(spec).find((name) => spec[name].replace("?", "") === "path") : undefined;
  if (pathArg !== undefined && (!PATH_KINDS[id] || !shell?.agentPath)) {
    return failure("refused", `${plain(item.label)} takes no path from an agent in this viewer.`);
  }
  if (modal() || isLoading() || solving()) {
    return failure("busy", modal() ? "A dialog is open for the person." : isLoading() ? "A netlist is being read." : "A solve is running.");
  }
  const image = {};
  if (id === "export-svg" || id === "export-png") {
    for (const key of ["comments", "thread", "layer", "crop"]) if (args[key] !== undefined) image[key] = args[key];
    if (image.thread === "" || image.layer === "" || (image.crop !== undefined && (image.crop !== "context" || !image.thread))
        || (image.comments === false && (image.thread || image.layer))) {
      return failure("invalid-args", "Use a comment thread for a context crop and enable comment overlays.");
    }
  }
  const own = AGENT_ONLY[id];
  if (!own && !isEnabled(id)) return failure("disabled", `${plain(item.label)} cannot be run now.`);
  let checked = null; // the path the shell checked, as the program resolves it
  if (pathArg !== undefined) {
    try {
      checked = await shell.agentPath(args[pathArg], PATH_KINDS[id]);
      if (solving()) return failure("busy", "A solve is running.");
    } catch (error) {
      return failure("refused", error instanceof Error ? error.message : String(error));
    }
  }
  // a person sees what an agent ran, as a line of the status bar
  note(m`An agent ran ${plain(item.label)}.`, 3000);
  // a command that shows a dialog waits for the person to answer it, as long as they take: what is given then
  let stop = () => {};
  const asked = new Promise((resolve) => {
    const shown = () => resolve({ ok: true, result: null, waiting: true, dialog: dialogShown() });
    window.addEventListener("dialog-shown", shown, { once: true });
    stop = () => window.removeEventListener("dialog-shown", shown);
  });
  const ran = (async () => {
    if (own) return await own(args);
    if (checked === null) {
      const result = await runCommand(id);
      return done(result === undefined ? null : json(result));
    }
    // the path in place of the chooser, for this command alone
    shell.agentChoose(checked, args.overwrite === true);
    let result, chosen;
    try {
      result = await runCommand(id, image);
    } finally {
      chosen = shell.agentChosen();
    }
    if (chosen.exists) return failure("exists", `${chosen.exists} exists already: run it with overwrite true to replace it.`);
    return { ...done(result === undefined ? null : json(result)), path: checked, used: chosen.used };
  })().catch((error) => failure("failed", error instanceof Error ? error.message : String(error)));
  try {
    return await Promise.race([ran, asked]);
  } finally {
    stop();
  }
}

/** The dialog shown, `{ title, text }`, its text cut to 2000 characters; null for none. */
function dialogShown() {
  const shown = [...document.querySelectorAll("dialog.dialog[open]")].at(-1);
  if (!shown) return null;
  const title = shown.querySelector(".dialog-title")?.textContent ?? "";
  const text = (shown.querySelector(".dialog-body")?.innerText ?? "").trim();
  return { title, text: text.slice(0, 2000) };
}

/** A value as JSON gives it back, or null for one that JSON does not take, such as a Document. */
function json(value) {
  try {
    const text = JSON.stringify(value);
    return text === undefined || text.length > 100_000 ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

/** What the page shows, as `state()` gives it. */
function state() {
  const level = doc?.levels[current] ?? null;
  const object = doc && selected !== null ? doc.objects[selected] : null;
  return {
    version: 1,
    file: doc?.files[0] ? { name: doc.files[0].name, path: doc.files[0].path } : null,
    files: doc ? doc.files.map((f) => f.path) : [],
    circuits: doc ? doc.levels.map((l) => l.title) : [],
    circuit: level?.title ?? null,
    path: doc ? path.map((s) => ({ circuit: s.title || doc.levels[s.level]?.title || null, via: s.via })) : [],
    selected: object ? { name: object.name, kind: object.kind, circuit: object.level_title } : null,
    view: viewState(),
    problems: doc ? problemCounts() : {},
    edits: { unsaved: dirtyPaths(), unapplied: unappliedPaths() },
    solve: { running: solving(), preview: previewShown() },
    busy: modal() || isLoading() || solving(),
    dialog: modal() ? dialogShown() : null,
    minimal: isMinimal(),
    settings: Object.fromEntries(settingKeys().map((key) => [key, SETTINGS[key].get()])),
  };
}

const listeners = new Set();
let telling = false; // whether the listeners are to be told, once, of the changes of this turn

/** Tell the listeners of `changed` of the state, once for the changes of one turn of the page. */
function changed() {
  if (telling || listeners.size === 0) return;
  telling = true;
  queueMicrotask(() => {
    telling = false;
    const now = state();
    for (const fn of listeners) {
      try { fn(now); } catch { /* a listener's error is its own */ }
    }
  });
}
for (const event of ["document-shown", "viewer-level", "viewer-selection", "viewer-file", "open-finished", "file-checks", "language-changed", "viewer-minimal"]) {
  window.addEventListener(event, changed);
}

/**
 * `on("changed", fn)`: call `fn` with the state when the circuit shown, the netlist, the selection, a solve or the
 * problems change. What it gives stops it.
 */
function on(event, fn) {
  if (event !== "changed" || typeof fn !== "function") throw new Error('rnlViewer.on takes "changed" and a function.');
  listeners.add(fn);
  return () => listeners.delete(fn);
}

window.rnlViewer = Object.freeze({ version: 1, commands, run, state, on });

let controlStarted = false;

/**
 * An agent that controls the page through the program (the local program, or the desktop's serve mode, started with
 * `--agent-control`; crates/rnl-viewer-serve control.rs): its requests, asked of the program one at a time, each answered
 * as `run`, `state` or `commands` answers. The page asks again as soon as it is answered, which a browser does at once in a
 * tab it does not show too. A shell without the program's control has no `controlNext`, and nothing is asked.
 */
export function startControl() {
  if (!shell || controlStarted) return;
  controlStarted = true;
  shell.onAgentControl?.(controlAnswer);
  if (!shell.controlNext) return;
  void controlled().catch((error) => console.warn("Viewer agent control could not start", error));
}

async function controlled() {
  if (shell.controlStart) {
    if (await shell.controlStart()) return pollControl("");
    return;
  }
  const key = "rnl-control-page";
  const locks = navigator.locks;
  const stored = sessionStorage.getItem(key);
  const newId = () => crypto.randomUUID().replaceAll("-", "");
  const poll = (page) => {
    sessionStorage.setItem(key, page);
    return pollControl(page);
  };
  if (!locks) return poll(stored || newId());

  if (stored) {
    // A successful claim holds the lock for the lifetime of the polling loop. Only a busy lock returns here.
    // On reload give the previous document a chance to release it, even when the lock service itself is slow.
    const claim = () => locks.request(`${key}:${stored}`, { ifAvailable: true }, (lock) => lock && poll(stored));
    await claim();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await claim();
  }
  // A duplicate inherited another tab's id, or this is a new tab.
  const page = newId();
  return locks.request(`${key}:${page}`, () => poll(page));
}

async function pollControl(page) {
  for (;;) {
    let asked;
    try {
      asked = await shell.controlNext(page);
    } catch {
      // the program is busy, or gone: asked again in a while
      await new Promise((resolve) => setTimeout(resolve, 5000));
      continue;
    }
    if (!asked) continue;
    // During a slow command there is no regular poll. Renew the browser tab's lease with a separate ping.
    const heartbeat = page && setInterval(() => { void shell.controlNext(`live${page}`).catch(() => {}); }, 25000);
    try {
      const answer = await controlAnswer(asked.request).catch((error) =>
        failure("failed", error instanceof Error ? error.message : String(error)));
      await shell.controlDone(asked.id, answer).catch(() =>
        shell.controlDone(asked.id, failure("failed", "The answer could not be sent: it may be too large.")).catch(() => {}));
    } finally {
      clearInterval(heartbeat);
    }
  }
}

/** The answer to a request of the program's control: `{ command, args }`, `{ state: true }` or `{ list: true }`. */
async function controlAnswer(request) {
  if (request?.state) return { ok: true, result: state() };
  if (request?.list) return { ok: true, result: commands() };
  return run(request?.command, request?.args ?? {});
}

// The core rebuilds the entire entry. Its indices need not match a one-file
// reading. Join only unambiguous projections and keep the displayed metadata.
async function listComments({ offset = 0, limit = 50, id, layer, source }) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200) {
    return failure("invalid-args", "Use a nonnegative offset and a limit of 1 to 200.");
  }
  const shown = doc;
  const level = shown?.levels[current];
  if (!level) return failure("not-found", "No circuit is shown.");
  const records = (level.comments ?? []).map((c, i) => c.id == null ? { ...c, id: `${c.file}:${c.line}:${i + 1}` } : c);
  const all = records.filter((c) => (id === undefined || c.id === id)
    && (source === undefined || c.file === source) && (layer === undefined || (c.layer ?? "default") === layer));
  const page = all.slice(offset, offset + limit);
  const rows = new Map();
  const key = (c) => JSON.stringify([c.file, c.line, c.id, c.origin, c.bounds ?? null]);
  if (page.length && shell.commentSummary) {
    const groups = await shell.commentSummary(shown, { level: level.title }, previewShown());
    for (const group of groups) for (const row of group.comments) {
      const k = key(row);
      rows.set(k, rows.has(k) ? null : row);
    }
  }
  if (shown !== doc || level !== doc.levels[current]) return failure("busy", "The circuit changed.");
  const comments = [];
  let size = 0;
  for (const { marks, resolved, ...c } of page) {
    const context = rows.get(key(c));
    const item = { ...context, ...c, layer: c.layer ?? "default", status: resolved ? "resolved" : "open",
      mark_count: marks.length, point_count: marks.reduce((n, mark) => n + mark.points.length, 0) };
    size += JSON.stringify(item).length;
    if (size > 95000 && comments.length) break;
    comments.push(item);
  }
  const result = json({ level: level.title, host: level.host, total: all.length, offset, comments });
  return result ? done(result) : failure("failed", "This comment exceeds the agent response size limit.");
}
