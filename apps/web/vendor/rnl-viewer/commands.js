import { languageFor, m, locale, setLanguage, setText, translate, uiLanguages } from "./i18n.js";
// The commands and the keys that run them. Both come from the command table, commands.json, which
// the desktop viewer also builds its native menu from: the menus, their items and submenus, and per
// item its id, its label, its keys and the platforms that offer it. A command runs by its id,
// whether it comes from the platform's menu, the HTML menu bar or a key.

import { addPath, includeFiles, reloadLibrary, toggleAutoInclude, toggleIncludeStd } from "./pool.js";
import { toggleOutdatedLayouts } from "./outdated-layouts.js";
import { setBackground } from "./background.js";
import { inform } from "./dialog.js";
import { cancelGesture, fit, pan, zoomCenter } from "./drawing.js";
import { applyChanges, discardChanges, editing, save, saveAs, toggleEdit } from "./editor.js";
import { duplicateWindow } from "./navigation.js";
import { gridCommand } from "./grid.js";
import { hoverNamesOn, hoverRolesOn, setHoverNames, setHoverRoles } from "./hover.js";
import { loadClipboard, pickAndOpen, reload } from "./open.js";
import { toggleReloadChanged } from "./disk-changes.js";
import { toggleOpenCommentFilesDirectly } from "./comment-bar.js";
import { saveCommentCopy } from "./comment-files.js";
import { setProblems, setSidebar, showPane } from "./panels.js";
import { clearSelection } from "./selection.js";
import { downloads, shell } from "./shell.js";
import { closePreview, saveSolved, solve } from "./solve.js";
import { settings } from "./solve-settings.js";
import { doc, selected } from "./state.js";
import { oldLevelShown } from "./old-version.js";
import { findInSource } from "./text.js";
import { checkAll } from "./problems.js";
import { canCheckAll } from "./file-checks.js";
import { canEditParams, editParameters } from "./params.js";
import { ascend, canOpen, descend } from "./subcircuits.js";
import { checkForUpdates } from "./updates.js";
import { bundledPackagesHelp } from "./bundled-packages.js";
import { fileAssociations } from "./file-associations.js";
import { memoryCache } from "./memory-cache.js";
import { toggleUsages, toggleCurrents } from "./usages.js";
import { toggleOrigins } from "./origins.js";
import { toggleFlylines } from "./flylines.js";
import { toggleNetLabels } from "./net-labels.js";
import { toggleCommentMarks } from "./comment-marks.js";
import { isMinimal, setMinimal } from "./minimal.js";
import { commentOnSelection } from "./comment-actions.js";
import { toggleCommentTool, TOOLS as COMMENT_TOOLS } from "./comment-tools.js";
import { toggleLayout } from "./layout-frame.js";
import { toggleSkeletonSymbols, toggleSkeletonWires } from "./skeleton-lines.js";
import { netlistColors } from "./netlist-colors.js";
import { downloadManifest, openManifest, openProject, saveProject } from "./project.js";
import { openLibraryFolder } from "./library-open.js";
import * as images from "./export-image.js";
import { $ } from "./util.js";
import { nativeMenus, nativeOs } from "./native-menu.js";

let table = null; // commands.json, once loaded
const checks = new Map(); // the id of a check-mark command -> whether it is checked
const enabled = new Map(); // the id of a command the page enables and disables -> whether it is enabled
let drawing = Promise.resolve(); // the native menu being drawn, which the next one waits for

/** Load the command table, and pass the shell the check marks and the commands of its menu. */
export async function startCommands() {
  const response = await fetch("commands.json");
  if (!response.ok) throw new Error(`The page could not load its command table (${response.status}).`);
  table = await response.json();
  for (const menu of table.menus) addLanguages(menu.items);
  await drawNativeMenu();
  for (const [id, checked] of checks) shell.setCheck(id, checked);
  shell.onCommand(command);
  setEnabled("descend-new-window", false);
  setEnabled("edit-params", false);
  setEnabled("find-text", false);
  setEnabled("discard-edits", false);
  languageChecks();
}

/**
 * Give a shell that draws a native menu bar (`setMenu`, the desktop's) the menus as this page plans them
 * (native-menu.js), in the language shown, with the check marks and the commands disabled as they are: at start, and
 * again in another language.
 */
function drawNativeMenu() {
  if (!shell?.setMenu || !table) return Promise.resolve();
  drawing = drawing.catch(() => {}).then(async () => {
    await shell.setMenu(nativeMenus(menus(), nativeOs()));
    for (const [id, checked] of checks) shell.setCheck(id, checked);
    for (const [id, on] of enabled) shell.setEnabled?.(id, on);
  });
  return drawing;
}
window.addEventListener("language-changed", () => void drawNativeMenu().catch(() => {}));

/**
 * The submenu that the table marks with "languages" lists English, and after it each language that
 * i18n.js offers, by its name in itself, as the item language-<code> of i18n/languages.json.
 */
function addLanguages(items) {
  for (const item of items) {
    if (item === "-" || !item.items) continue;
    if (item.languages) {
      item.items = [...item.items, ...uiLanguages().slice(1).map((l) => ({ id: `language-${l.lang}`, label: l.name, check: true, radio: true, agent: "run" }))];
    }
    addLanguages(item.items);
  }
}

function languageChecks() {
  if (!table) return;
  for (const l of uiLanguages()) setCheck(`language-${l.lang}`, locale() === l.code);
}
window.addEventListener("language-changed", languageChecks);

/** The commands that the web shell's canvas-only mode (`shell.embed`) runs: none of the others. */
export const EMBED_COMMANDS = ["fit", "zoom-in", "zoom-out", "descend", "descend-new-window", "ascend"];

/** The commands allowed in the ephemeral sidebar panel shell (`shell.panel`). */
export const PANEL_COMMANDS = new Set([
  "fit", "zoom-in", "zoom-out",
  "background-light", "background-dark",
  "toggle-grid", "grid-none", "grid-dots", "grid-lines", "grid-axes",
  "toggle-hover-names", "toggle-hover-roles",
  "toggle-usages", "toggle-currents", "toggle-origins", "toggle-flylines", "toggle-net-labels", "toggle-comment-marks",
  "descend", "ascend",
  "comment-selection", "comment-rectangle", "comment-arrow", "comment-point", "comment-pen", "comment-eraser",
  "export-svg", "export-png",
  "list-comments", "delete-comment", "clear-comments", "go-level", "select", "focus", "set-view", "find", "set-setting",
]);

const isPanelCommand = (id) => typeof id === "string" && (PANEL_COMMANDS.has(id) || id.startsWith("language-"));

/**
 * The commands that start something that goes on after `command` gives back: a dialog for the person, a solve, a
 * reading. `command` gives nothing for them, so that the menus, the keys and `window.viewer.command` (whose callers,
 * the tests among them, go on to answer the dialog) do not wait on them; the agent API waits (`runCommand`). A command
 * added that opens a dialog, solves or reads goes into this list too.
 */
const GOES_ON = new Set([
  "toggle-include-std", "open", "include-file", "include-folder", "add-path-subfolders", "include-library", "open-url", "load-clipboard", "reload",
  "save", "save-as", "save-utf8", "save-as-utf8", "save-comment-copy", "toggle-edit", "apply-edits", "discard-edits", "fit", "zoom-in", "zoom-out",
  "background-light", "background-dark", "toggle-grid", "grid-none", "grid-dots", "grid-lines", "grid-axes", "grid-settings",
  "toggle-hover-names", "toggle-hover-roles", "toggle-netlist", "toggle-problems", "solve", "solve-all", "solve-respace",
  "solve-respace-all", "solve-close", "solve-save", "solve-save-utf8", "solve-settings", "check-updates", "public-packages",
  "about", "desktop-viewer", "shortcuts",
]);

/**
 * Run a command by its id, as its menu item does. Exit is the platform's own: the page has nothing to do for it. About is
 * the page's, with the versions the shell gives (about). What a command that is done at once gives, given; nothing for one
 * that goes on (`GOES_ON`).
 */
export function command(id, options = {}) {
  const result = runCommand(id, options);
  return GOES_ON.has(id) ? undefined : result;
}

/** Run a command by its id, as `command` does, and give what it gives once it is done: what the agent API waits for. */
export function runCommand(id, options = {}) {
  if (!isEnabled(id)) return;
  if (shell?.embed && !EMBED_COMMANDS.includes(id)) return;
  if (shell?.panel && !isPanelCommand(id)) return;
  const language = uiLanguages().find((l) => `language-${l.lang}` === id);
  if (language) return setLanguage(language.code).catch(error =>
    inform({ title: m("Language"), paragraphs: [m`Could not change language: ${error.message || error}`] }));
  switch (id) {
    case "new-window": return duplicateWindow();
    case "open": return pickAndOpen("file");
    case "include-file": return includeFiles("file");
    case "include-folder": return includeFiles("folder");
    case "add-path-subfolders": return addPath(true);
    case "include-library": return includeFiles("library");
    case "open-url": return pickAndOpen("url");
    case "load-clipboard": return loadClipboard();
    case "reload": return reload();
    case "toggle-reload-changed": return toggleReloadChanged();
    case "reload-library": return reloadLibrary();
    case "toggle-include-std": return toggleIncludeStd();
    case "toggle-auto-include": return toggleAutoInclude();
    case "toggle-open-comment-files": return toggleOpenCommentFilesDirectly();
    case "memory-cache": return memoryCache();
    case "save": return save();
    case "save-project": return saveProject();
    case "open-project": return openProject();
    case "download-manifest": return downloadManifest();
    case "load-manifest": return openManifest();
    case "open-library": return openLibraryFolder();
    case "save-as": return saveAs();
    case "save-comment-copy": return saveCommentCopy(options);
    case "export-svg":
    case "export-png":
      if ((options.comments || options.thread || options.layer || options.crop) && !images.supportsCommentExport) {
        throw new Error("This viewer cannot export comment overlays.");
      }
      return images.exportImage(id.slice(7), options);
    case "save-utf8": return save(false, "utf8");
    case "save-as-utf8": return saveAs("utf8");
    case "file-associations": return fileAssociations();
    case "toggle-edit": return toggleEdit();
    case "apply-edits": return applyChanges();
    case "discard-edits": return discardChanges();
    case "find-text": return findInSource();
    case "check-all-files": showPane("netlist"); setProblems(true); return checkAll();
    case "fit": return fit();
    case "toggle-minimal": return setMinimal(!isMinimal());
    case "zoom-in": return zoomCenter(1.25);
    case "zoom-out": return zoomCenter(0.8);
    case "background-light": return setBackground("light");
    case "background-dark": return setBackground("dark");
    case "netlist-colors": return netlistColors();
    case "toggle-grid":
    case "grid-none":
    case "grid-dots":
    case "grid-lines":
    case "grid-axes":
    case "grid-settings": return gridCommand(id);
    case "toggle-hover-names": return setHoverNames(!hoverNamesOn());
    case "toggle-hover-roles": return setHoverRoles(!hoverRolesOn());
    case "toggle-usages": return toggleUsages();
    case "toggle-currents": return toggleCurrents();
    case "toggle-origins": return toggleOrigins();
    case "toggle-flylines": return toggleFlylines();
    case "toggle-net-labels": return toggleNetLabels();
    case "toggle-comment-marks": return toggleCommentMarks();
    case "toggle-netlist": return setSidebar($("app").classList.contains("sidebar-hidden"));
    case "toggle-problems": return setProblems($("pane-netlist").classList.contains("problems-folded"));
    case "panel-hide": return setSidebar(false);
    case "panel-files":
    case "panel-netlist":
    case "panel-hierarchy":
    case "panel-symbol":
    case "panel-usages":
    case "panel-unplaced":
    case "panel-solve":
    case "panel-comments": return showPane(id.slice("panel-".length));
    case "descend": return descend(selected, options);
    case "descend-new-window": return descend(selected, { newWindow: true });
    case "ascend": return ascend(options);
    case "edit-params": return editParameters();
    case "comment-selection": return commentOnSelection();
    case "comment-rectangle": return toggleCommentTool("rectangle");
    case "comment-arrow": return toggleCommentTool("arrow");
    case "comment-pen": return toggleCommentTool("pen");
    case "comment-eraser": return toggleCommentTool("eraser");
    case "comment-point": return toggleCommentTool("point");
    case "shortcuts": inform({ title: m("Keyboard Shortcuts"), paragraphs: [
      m`${m`${m("1: Library. 2: Netlist. 3: Hierarchy. 4: Symbol. 5: Usage. 6: Not drawn.")}${m(" 7: Solve.")}${m(" 8: Comments.")}`}${m(" These keys also expand a collapsed side panel; they do not run while typing.")}`,
      m("Ctrl+R: Show Usages. Shift+R: Show Current Directions. F5: Reload the netlist."),
      m("B: Sketch pen. X: Sketch eraser."),
      m("G: Show Grid. L: Show Flylines. N: Show Net Names. These keys do not run while typing."),
      m("E or Enter: Open Subcircuit. Ctrl+E or Backspace: Up to Parent Level."),
      m("Shift+E or Shift+Enter: Open Subcircuit in New Window. Hold Shift during any circuit navigation to open its target in a new window."),
      m`${m("Ctrl+Q: Edit Text (the physical Control key on macOS too). Ctrl+Enter: Apply and Exit Editing.")}${m(" Ctrl+Shift+Backspace: Discard Changes.")}`,
      m("In Edit Text: Enter in a comment begins the next line with its * or //, Shift+Enter does not. Tab indents and Shift+Tab outdents; Esc, then Tab, leaves the text."),
      m("Ctrl+F: Find in Netlist, including offscreen text. Enter / Shift+Enter: next / previous match."),
    ] }); break;
    case "solve": return solve();
    case "solve-all": return solve({ all: true });
    case "solve-respace": return solve({ respace: true });
    case "solve-respace-all": return solve({ all: true, respace: true });
    case "solve-close": return closePreview();
    case "solve-save": return saveSolved();
    case "solve-save-utf8": return saveSolved("utf8");
    case "solve-settings": return settings();
    case "toggle-layout": return toggleLayout();
    case "toggle-skeleton-symbols": return toggleSkeletonSymbols();
    case "toggle-skeleton-wires": return toggleSkeletonWires();
    case "toggle-outdated-layouts": return toggleOutdatedLayouts();
    case "check-updates": return checkForUpdates();
    case "public-packages": return bundledPackagesHelp();
    case "about": return about();
    case "desktop-viewer": return toolsPage();
    default: break;
  }
}

/**
 * The About box, the same in every shell: the versions the shell gives (`buildInfo`), what the viewer does with the
 * files (written where they were read, or downloaded) and where the core runs. A shell that gives no versions and has
 * a menu of its own shows none.
 */
async function about() {
  if (!shell.buildInfo && shell.nativeMenu) return;
  let info = {};
  try { info = (await shell.buildInfo?.()) ?? {}; } catch { /* the box names no version */ }
  const name = document.createElement("p");
  name.className = "dialog-name";
  setText(name, ["RNL Viewer", info.viewer, info.commit && `(${info.commit})`].filter(Boolean).join(" "));
  const writes = !downloads();
  const paragraphs = [
    name,
    ...(info.core ? [`RNL core ${info.core}`] : []),
    writes
      ? m`${m("Draws netlists with Rich Netlist (RNL) records. The text can be edited and its changes applied; ")}${m("nothing is written to a file until you save.")}`
      : m`${m("Draws netlists with Rich Netlist (RNL) records. The text can be edited and its changes applied; ")}${m("Download File downloads the file shown. Download Project saves the library's files and how they are set up as a ZIP, which Open Project reads again.")}`,
  ];
  // where the core runs: in the page, with the files of this computer read here (the web) or by the program (the
  // local program); the desktop app's is its own
  if (info.corePage) {
    paragraphs.push(writes
      ? m("The RNL core runs in this page as WebAssembly. The RNL program on the computer it runs on reads and writes the files.")
      : m`${m("The RNL core runs in this page as WebAssembly. Files opened from this computer are read here ")}${m("and sent nowhere; a URL's files are fetched from its server.")}`);
  }
  paragraphs.push(m("The drawing uses Noto Sans SC, copyright 2014–2021 Adobe, under the SIL Open Font License 1.1."));
  await inform({ title: m("About RNL Viewer"), paragraphs });
}

/** The project site's page of the tools, which offers the desktop viewer, in a language of the site. */
const TOOLS = (lang) => `https://rich-netlist.github.io/rnl/${lang}/tools.html`;

/**
 * Show the site's page of the tools through the shell (Help > Desktop Viewer, on the web): in the
 * first of the browser's languages that the project's list of languages offers (i18n/languages.json,
 * by its matches), else in English, the site's default.
 */
function toolsPage() {
  const language = navigator.languages.map((wanted) => languageFor(wanted)).find(Boolean);
  if (shell.browse) shell.browse(TOOLS(language?.lang || "en"));
}

/** Set the state of a check-mark command, such as "toggle-netlist", in the menus that show it. */
export function setCheck(id, checked) {
  checks.set(id, checked);
  if (shell && table) shell.setCheck(id, checked);
}

/** Whether a check-mark command is checked. */
export function isChecked(id) {
  return checks.get(id) === true;
}

// Solve and Respace act on the level shown: not on one written in a file of an earlier version, which the core does not read
const SOLVES_SHOWN = new Set(["solve", "solve-respace"]);
export const isEnabled = (id) => id === "comment-pen" || id === "comment-eraser" ? COMMENT_TOOLS.includes(id.slice(8))
  : SOLVES_SHOWN.has(id) ? !oldLevelShown() : id === "check-all-files" ? canCheckAll() : id === "panel-hide" ? !$("app").classList.contains("sidebar-hidden") : id === "find-text" ? !!doc && !editing : id === "discard-edits" ? editing : id === "edit-params" ? canEditParams() : id !== "descend-new-window" || canOpen(selected);
export function setEnabled(id, on) {
  enabled.set(id, on);
  shell?.setEnabled?.(id, on);
}

// the platform's menu follows the level shown (the page's own menu asks isEnabled when it opens)
window.addEventListener("viewer-level", () => {
  for (const id of SOLVES_SHOWN) setEnabled(id, !oldLevelShown());
});

/**
 * Whether this shell offers a command: one that names `platforms` only on those ("web", or "desktop", which the local
 * program's page is too), and one that names `with` only where the shell has that capability (Solve where there is a
 * solver, Exit where the shell can quit); one that names `unless` is not offered where the shell has that capability.
 */
function offered(item) {
  if (shell?.panel && !isPanelCommand(item.id)) return false;
  const here = (!item.platforms || item.platforms.includes(shell.platform)) && (item.with === undefined || !!shell[item.with]);
  return here && !(item.unless !== undefined && !!shell[item.unless]) && (!item.windowsOnly || /Win/.test(navigator.platform));
}

/**
 * A menu's or submenu's text: its label translated and, when the interface is not in English, the
 * English word the table gives it (`english`) after it in parentheses, so that the Language submenu,
 * and the View menu that holds it, can be found by a user who reads none of the interface. The word
 * is no text of the catalogs: the same in every language.
 */
function named(item) {
  const text = translate(item.label);
  return item.english && locale() !== "en" ? `${text} (${item.english})` : text;
}

/**
 * The entries of a menu or a submenu that this platform shows: the items it offers, the submenus
 * that have any, each as { label, items }, and a separator ("-") only between two entries.
 */
function entries(items) {
  const shown = [];
  let gap = false;
  for (const item of items) {
    if (item === "-") {
      gap = shown.length > 0;
      continue;
    }
    const entry = item.items ? { label: named(item), icon: item.icon, items: entries(item.items) } : { ...item, label: translate(item.label) };
    if (entry.items ? entry.items.length === 0 : !offered(item)) continue;
    if (gap) shown.push("-");
    shown.push(entry);
    gap = false;
  }
  return shown;
}

/** The menus with the entries this platform shows, and no menu left without any; `source` is the table's label. */
export function menus() {
  return table.menus.map((m) => ({ label: named(m), source: m.label, items: entries(m.items) })).filter((m) => m.items.length > 0);
}

/** The commands among a menu's items, those of its submenus too. */
function* commandsIn(items) {
  for (const item of items) {
    if (item === "-") continue;
    if (item.items) yield* commandsIn(item.items);
    else yield item;
  }
}

/**
 * The commands this shell offers, each `{ item, menu }`: its entry of the table and the label of the menu it is in, translated,
 * or null for one of the table's `shortcuts` and `agent` lists, which no menu shows: what the agent API lists
 * (agent-api.js).
 */
export function offeredCommands() {
  if (!table) return [];
  const found = [];
  for (const menu of table.menus) {
    for (const item of commandsIn(menu.items)) if (offered(item)) found.push({ item, menu: named(menu) });
  }
  for (const item of [...(table.shortcuts || []), ...(table.agent || [])]) if (offered(item)) found.push({ item, menu: null });
  return found;
}

/** How a menu shows an item's keys: its `shown` text, or else its first key. */
export function shortcut(item) {
  return item.shown || (item.keys ? item.keys[0] : "");
}

/**
 * Whether a key event is the key `spec` names, such as "Ctrl+Shift+M", "F" or "Enter"; Ctrl stands
 * for Cmd too. A key with Ctrl compares Shift only for a letter, since typing "+" may need Shift.
 * E and Enter have separate Shift commands. Other page shortcuts keep their existing Shift
 * behavior; typing or deleting keys do not count while Ctrl, Cmd or Alt is held.
 */
function matches(e, spec) {
  const parts = spec.split(/\+(?=.)/);
  const key = parts.pop().toLowerCase();
  if (e.key.toLowerCase() !== key) return false;
  const ctrl = e.ctrlKey || e.metaKey;
  if (parts.includes("Control")) return e.ctrlKey && !e.metaKey && !e.altKey && e.shiftKey === parts.includes("Shift");
  if (parts.includes("Ctrl")) return ctrl && !e.altKey && ((key.length === 1 && !/^[a-z]$/.test(key) && !parts.includes("Shift")) || e.shiftKey === parts.includes("Shift"));
  if (key === "e" || key === "enter") return !ctrl && !e.altKey && e.shiftKey === parts.includes("Shift");
  // A letter written with Shift, such as Shift+R, needs it, so that the bare letter stays free.
  if (parts.includes("Shift") && /^[a-z]$/.test(key)) return !ctrl && !e.altKey && e.shiftKey;
  if (/^[1-8]$/.test(key)) return !ctrl && !e.altKey && !e.shiftKey;
  return !(ctrl || e.altKey) || !(key.length === 1 || key === "backspace");
}

/** The command a key runs, or null. In a text box only keys with Ctrl and function keys count. */
function keyCommand(e, typing, input) {
  if (!table) return null;
  let found = null;
  for (const m of [...table.menus, { items: table.shortcuts || [] }]) {
    for (const item of commandsIn(m.items)) {
      if (!offered(item)) continue;
      for (const spec of item.keys || []) {
        // Panel keys work from navigation lists too, but never from editable controls.
        if ((item.id.startsWith("panel-") || item.id === "toggle-minimal" ? input : typing) && !/^(Ctrl\+|Control\+|F\d+$)/.test(spec)) continue;
        if (!matches(e, spec)) continue;
        // a bare letter matches with Shift too: a command written with Shift has it, as Shift+R over R
        if (e.shiftKey && spec.includes("Shift")) return item.id;
        found ??= item.id;
      }
    }
  }
  return found;
}

/** Run the most recent available early panel key through the real command table. */
export function runStartupShortcuts(keys) {
  for (const key of keys) {
    const id = keyCommand(new KeyboardEvent("keydown", { key }), false, false);
    if (id) { command(id); return; }
  }
}

/** Tell `?debug=keys` (index.html) what became of a key; nothing without it. */
const note = (e, what) => window.rnlKeyNote?.(e, what);

document.addEventListener("keydown", (e) => {
  if (shell?.embed && !document.hasFocus()) return note(e, "embed without focus");
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) {
    return note(e, e.defaultPrevented ? "taken before the page's handler" : "composing (IME)");
  }
  const ctrl = e.ctrlKey || e.metaKey;
  const input = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target.isContentEditable || !!e.target.closest("select");
  const textInput = input && !e.target.matches('input[type="checkbox"], input[type="radio"]');
  const typing = input || !!e.target.closest('[role="listbox"], [role="tree"], #tree, #index, #unplaced-list');
  if (e.key === "Escape" && cancelGesture()) {
    e.preventDefault();
    return note(e, "cancelled a gesture");
  }
  const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  // Lists, menus, editors and controls retain their own navigation. Body and the drawing pan.
  if (direction && !typing && !ctrl && !e.altKey &&
      (e.target === document.body || e.target === $("canvas"))) {
    if (pan(...direction, e.shiftKey ? 0.3 : 0.1)) e.preventDefault();
    return note(e, "panned");
  }
  let id = null;
  if (e.key === "F5" && !shell?.panel) id = "reload"; // re-read the file, not the page
  else if (e.key === "Escape" && !typing) {
    clearSelection();
    e.preventDefault();
    return note(e, "cleared the selection");
  } else id = keyCommand(e, typing, textInput);
  if (id === "find-text" && (typing || !isEnabled(id))) return note(e, "find not available");
  if (id === "discard-edits" && !editing) return note(e, "not editing");
  // Focused buttons and source links retain native Enter activation.
  const control = e.target.closest('button, a[href]')?.getClientRects().length > 0;
  if ((id === "descend" || id === "descend-new-window") && (control || !canOpen(selected))) return note(e, "nothing to open");
  // Shift modifies navigation, including Ctrl+Shift+E (up) and Shift+Backspace.
  if (!typing && e.shiftKey && e.key === "Backspace" && !ctrl && !e.altKey) id = "ascend";
  if (e.shiftKey && ctrl && e.key.toLowerCase() === "e") id = "ascend";
  if (id) {
    e.preventDefault();
    if (e.repeat && ["toggle-minimal", "comment-pen", "comment-eraser"].includes(id)) return;
    note(e, `ran ${id}`);
    command(id, { newWindow: e.shiftKey });
  } else {
    note(e, !table ? "command table not loaded" : textInput ? "typing in a text box" : typing ? "in a list (typing)" : "no command for this key");
  }
});
