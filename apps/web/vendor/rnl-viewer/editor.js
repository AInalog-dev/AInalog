import { append, m, setAttr, setText, tr } from "./i18n.js";
// Editing the text (decision 0011): the netlist pane can be switched to edit, with a text box for
// each file of the document, following source navigation. A change is shown as not applied until the user
// exits editing or chooses Apply and Exit Editing, which builds the Document again from the texts in memory, as
// opening the files would, and draws it; solving remains a separate action. Nothing is
// written to a file until the user saves (File > Save, and Save As on the desktop; on the web, Save
// downloads the file shown), and a document, or the window, is not left with changes unsaved without
// asking. A solve (solve.js) is of the text applied.

import { setCheck, setEnabled } from "./commands.js";
import { editKey } from "./editor-keys.js";
import { decide, inform, modal } from "./dialog.js";
import { applyEdits, currentSource, isLoading, openSource } from "./open.js";
import { entrySource } from "./visit-source.js";
import { includeStd } from "./standard-package.js";
import { isPlainFile } from "./formats.js";
import * as edits from "./edits.js";
import { downloads, shell } from "./shell.js";
import { previewKind, previewing, refreshPreviewBadge, solve } from "./solve.js";
import { setPane } from "./panels.js";
import { doc } from "./state.js";
import { fileShown, fileViews, showFile, sourceLineHeight, refreshSource, setRnlOnly } from "./text.js";
import { setPathText, sourcePath } from "./source-path.js";
import { $ } from "./util.js";
import { titleDirty } from "./window-title.js";

const source = $("source");
const pane = $("pane-netlist");

/** Whether the netlist pane is switched to edit. */
export let editing = false;

const editors = new Map(); // by the file's path: { el, area, gutter, lines, caret, scroll }
let notified = false; // what the shell was last told about changes not saved
let noteTimer = 0;
let exiting = false;
const positions = new Map(); // per path: caret and first visible line, independent of line height

// A browser can round scrollTop to whole CSS pixels. Snap within one pixel of a line boundary,
// so a fractional line height does not move the viewport back one row on every mode change.
const firstLine = (scroll, height) => Math.max(0, Math.floor((scroll - 4 + 1) / height));

function keepPosition() {
  if (!doc) return;
  for (const [k, file] of doc.files.entries()) {
    const e = editors.get(file.path);
    const old = positions.get(file.path) || { caret: 0, line: 0 };
    if (editing && e) {
      const height = parseFloat(getComputedStyle(e.area).lineHeight) || 19;
      positions.set(file.path, { caret: e.area.selectionStart, line: firstLine(e.el.hidden ? e.scroll : e.area.scrollTop, height) });
    } else {
      const v = fileViews[k];
      const height = sourceLineHeight(k);
      const scroll = k === fileShown ? source.scrollTop : v?.scroll || 0;
      positions.set(file.path, { ...old, line: v?.pendingLine ?? v?.lineAt(firstLine(scroll, height)) ?? firstLine(scroll, height) });
    }
  }
}

function restorePosition() {
  if (!doc) return;
  for (const [k, file] of doc.files.entries()) {
    const p = positions.get(file.path);
    if (!p) continue;
    const e = editors.get(file.path);
    if (editing && e) {
      e.area.setSelectionRange(p.caret, p.caret);
      e.area.scrollTop = e.scroll = 4 + p.line * (parseFloat(getComputedStyle(e.area).lineHeight) || 19);
      e.gutter.scrollTop = e.area.scrollTop;
    } else if (fileViews[k]) {
      fileViews[k].restoreLine(p.line);
      if (k === fileShown) source.scrollTop = fileViews[k].scroll;
    }
  }
  refreshSource();
}

/** The files shown in the pane, as their paths. */
const paths = () => (doc ? doc.files.map((f) => f.path) : []);

/** Make the text boxes of the files of the document, if the pane is in edit; those of a document read again start from the buffers. */
export function renderEditors() {
  const kept = new Map([...editors].map(([path, e]) => [path, { caret: e.area.selectionStart, scroll: e.el.hidden ? e.scroll : e.area.scrollTop }]));
  const focused = [...editors].find(([, e]) => e.area === document.activeElement);
  for (const e of editors.values()) e.el.remove();
  editors.clear();
  source.classList.toggle("editing", editing);
  if (editing && doc) {
    for (const [k, path] of paths().entries()) {
      const e = makeEditor(path, doc.files[k].name);
      const was = kept.get(path) || { caret: 0, scroll: 0 };
      editors.set(path, e);
      append(source, e.el);
      e.area.value = edits.textOf(path);
      number(e);
      const caret = Math.min(was.caret, e.area.value.length);
      e.area.setSelectionRange(caret, caret);
      e.area.scrollTop = e.scroll = was.scroll;
      e.caret = caret;
    }
    // a text box that had the focus has it again, as the Document changed under it
    if (focused && editors.has(focused[0])) editors.get(focused[0]).area.focus({ preventScroll: true });
  }
  showFile(fileShown); // the lines or the text box of the file shown, as the mode says
  refreshEditing();
}

/** Take the text boxes away, as when no document is shown. */
export function clearEditors() {
  for (const e of editors.values()) e.el.remove();
  editors.clear();
  refreshEditing();
}

/** Exit edit mode and remove all editor text boxes, as when closing the document. */
export function resetEditing() {
  editing = false;
  setCheck("toggle-edit", false);
  positions.clear();
  source.classList.remove("editing");
  clearEditors();
}

/** A file's text box with the numbers of its lines beside it. */
function makeEditor(path, name) {
  const el = document.createElement("div");
  el.className = "editor";
  el.hidden = true;
  const gutter = document.createElement("div");
  gutter.className = "gutter";
  gutter.setAttribute("aria-hidden", "true");
  const area = document.createElement("textarea");
  area.className = "area";
  area.spellcheck = false;
  area.autocomplete = "off";
  area.autocapitalize = "off";
  area.wrap = "off";
  setAttr(area, "aria-label", m`Text of ${name}`);
  append(el, gutter, area);
  const e = { el, area, gutter, lines: 0, caret: 0, scroll: 0 };
  area.addEventListener("input", () => {
    edits.setText(path, area.value);
    number(e);
    refreshEditing();
  });
  area.addEventListener("scroll", () => {
    // WebKit can deliver a queued scroll after source navigation hides the textarea; its
    // scrollTop then reads as zero. showEditor already saved the last visible position.
    if (el.hidden) return;
    gutter.scrollTop = area.scrollTop;
    e.scroll = area.scrollTop;
  });
  area.addEventListener("blur", () => (e.caret = area.selectionStart));
  // Enter in a comment continues it, Tab and Shift+Tab indent and outdent (editor-keys.js); after Esc,
  // Tab moves the focus out of the text box as usual. A modifier pressed alone, as Shift is before Tab,
  // keeps what Esc did.
  let escaped = false;
  area.addEventListener("keydown", (ev) => {
    if (ev.isComposing || ev.keyCode === 229 || ["Shift", "Control", "Alt", "Meta"].includes(ev.key)) return;
    const after = escaped;
    escaped = ev.key === "Escape";
    const format = doc?.files.find((f) => f.path === path)?.format;
    const edit = editKey({
      text: area.value, start: area.selectionStart, end: area.selectionEnd, key: ev.key,
      shift: ev.shiftKey, other: ev.ctrlKey || ev.altKey || ev.metaKey, escaped: after, format,
    });
    if (!edit) return;
    ev.preventDefault();
    if (!edit.none) typeInto(area, edit);
  });
  return e;
}

/**
 * Make an edit of editor-keys.js in a text box as typing would: through the browser's own insertion,
 * which the text box's Undo takes back, and which tells the box's input listener; by hand where the
 * browser has none.
 */
function typeInto(area, { from, to, insert, start, end }) {
  area.setSelectionRange(from, to);
  let typed = false;
  try { typed = document.execCommand("insertText", false, insert); } catch { typed = false; }
  if (!typed) {
    area.setRangeText(insert, from, to, "end");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  }
  area.setSelectionRange(start, end);
}

/** The numbers beside a text box, as many as it has lines. */
function number(e) {
  const lines = e.area.value.split("\n").length;
  if (lines === e.lines) return;
  e.lines = lines;
  e.el.style.setProperty("--line-number-width", `${Math.max(4.5, String(lines).length + 1.4)}em`);
  setText(e.gutter, Array.from({ length: lines }, (_, k) => k + 1).join("\n"));
}

/** Show the text box of the file at index `f` when the pane is in edit, and no other. */
export function showEditor(f) {
  const path = doc && doc.files[f] ? doc.files[f].path : null;
  for (const e of editors.values()) if (!e.el.hidden) e.scroll = e.area.scrollTop;
  for (const [p, e] of editors) e.el.hidden = !editing || p !== path;
  const e = editors.get(path);
  if (editing && e) {
    e.area.scrollTop = e.scroll;
    e.gutter.scrollTop = e.area.scrollTop;
  }
}

/** Give the focus to the text box of the file shown, as when the user chooses its tab or begins to edit. */
export function focusEditor() {
  const path = doc && doc.files[fileShown] ? doc.files[fileShown].path : null;
  const e = editors.get(path);
  if (editing && e && !modal()) e.area.focus({ preventScroll: true });
}

/** Show a line of a file in its text box, selected, in the middle of it; the text box is not given the focus. */
export function revealInEditor(f, line) {
  // the lines of a preview are those of the solved files, not of the text boxes
  if (previewing()) return;
  const path = doc && doc.files[f] ? doc.files[f].path : null;
  const e = editors.get(path);
  if (!e) return;
  const text = e.area.value;
  let from = 0;
  for (let n = 1; n < line; n++) {
    const next = text.indexOf("\n", from);
    if (next < 0) break;
    from = next + 1;
  }
  const end = text.indexOf("\n", from);
  e.area.setSelectionRange(from, end < 0 ? text.length : end);
  const height = parseFloat(getComputedStyle(e.area).lineHeight) || 19;
  e.area.scrollTop = Math.max(0, (line - 1) * height - e.area.clientHeight / 2 + height / 2);
}

/** Show the document's edit state, and tell the shell whether changes are not saved. */
export function refreshEditing() {
  $("rnl-only").disabled = editing;
  $("semantics-only").disabled = editing || !$("rnl-only").checked;
  setEnabled("find-text", !!doc && !editing);
  setEnabled("discard-edits", editing);
  const unapplied = edits.unappliedPaths();
  const dirty = edits.dirtyPaths();
  pane.classList.toggle("editing", editing);
  refreshPreviewBadge();
  const state = $("edit-state");
  state.hidden = !editing;
  state.dataset.state = unapplied.length > 0 ? "unapplied" : dirty.length > 0 ? "unsaved" : "clean";
  setText(state, unapplied.length > 0 ? m("Changes not applied yet") : dirty.length > 0 ? m("Applied, not saved") : m("No changes"));
  $("apply-edits").hidden = !editing;
  $("apply-edits").disabled = exiting;
  $("discard-edits").hidden = !editing;
  $("discard-edits").disabled = exiting;
  const name = $("netlist-file");
  const file = doc?.files[fileShown];
  const full = file ? sourcePath(doc, file) : '';
  setPathText(name, full);
  name.dataset.unsaved = String(dirty.length > 0);
  name.dataset.unapplied = String(unapplied.length > 0);
  setAttr(name, "title", dirty.reduce((text, path) => m`${text}
${path}: ${unapplied.includes(path) ? m("changes not applied; ") : ""}${m("not saved")}`, full));
  const any = dirty.length > 0;
  if (any !== notified) {
    notified = any;
    titleDirty(any);
    if (shell && shell.setDirty) shell.setDirty(any);
  }
  if (shell?.syncEdits) {
    const opened = currentSource();
    const top = doc?.files[0];
    if (opened?.path && !copyOnly(opened) && !builtIn(opened.path)) {
      shell.syncEdits(opened.path, any ? edits.dirty().filter((file) => !builtIn(file.path)) : []);
    } else {
      // A disk source gives Save As its original encoding. Inline text has no disk source.
      const source = top && opened?.machineFile && opened.text === undefined ? opened.path : null;
      shell.syncEdits(source, [], {
        text: top && edits.hasBuffer(top.path) ? edits.fileText(top.path) : null,
        editedIncludes: !!top && dirty.some((path) => path !== top.path),
      });
    }
  }
}

function saveInputs(files) {
  const snapshot = edits.changes(true);
  // A restored include can be clean on disk but differ from the applied reading.
  // Capture its visible text before awaiting, keeping the host's write snapshot intact.
  const pending = new Set(edits.unappliedPaths());
  for (const f of files) {
    snapshot[f.path] = f.text;
    pending.delete(f.path);
  }
  for (const path of pending) snapshot[path] = edits.fileText(path);
  return snapshot;
}

// Only actual writes of the entry persist a reference (16.3). Never turn an included
// file into an entry, even in a per-file view. Keep the disk comparison (`read`) intact.
export async function prepareSaveFiles(files, inputs) {
  const shown = doc;
  const source = entrySource(currentSource());
  const file = files.find(f => f.path === shown?.files[0]?.path);
  if (!file || !file.text || !shell.prepareSave || !includeStd() || isPlainFile(shown.files[0])) return files;
  const snapshot = inputs ?? saveInputs(files);
  let text = await shell.prepareSave({ source, doc: shown, file, edits: snapshot });
  if (typeof text !== "string" || shown !== doc || source !== entrySource(currentSource()) || !includeStd()) {
    throw new Error(m("The document changed while preparing to save. Try again."));
  }
  // With only a title the inserted header becomes the last line. Keep the user's EOF.
  if (!file.text.endsWith("\n") && !file.text.endsWith("\r")) text = text.replace(/\r?\n$/, "");
  return text === file.text ? files : files.map(f => f === file ? { ...f, before: f.text, text } : f);
}

function mainSnapshot() {
  const { path, name } = doc.files[0];
  return { path, name, text: edits.fileText(path) };
}

/** Native Save uses the host's immutable dirty snapshot. Save As also works for a clean or pasted entry. */
export async function prepareSaveFromHost(entry, files, { saveAs = false } = {}) {
  const opened = currentSource();
  const path = copyOnly(opened) && !(opened.machineFile && opened.text === undefined) ? null : opened?.path ?? null;
  const top = doc?.files[0];
  if (!top || entry !== path || (saveAs && !edits.hasBuffer(top.path))) {
    throw new Error(m("The document changed while preparing to save. Try again."));
  }
  if (saveAs) files = [files.find(f => f.path === top.path) ?? mainSnapshot()];
  return prepareSaveFiles(files);
}

// Publish the returned header only after success. A newer draft keeps its text, and a
// not-yet-applied edit stays unapplied. Never rebuild over an active solve preview.
async function acceptSave(files, writtenToSource, leaving = false) {
  const applied = edits.markSaved(files, writtenToSource);
  for (const { path, before } of files) {
    const e = editors.get(path);
    if (before === undefined || !e || e.area.value === edits.textOf(path)) continue;
    const old = e.area.value, saved = edits.textOf(path);
    // The header may be inserted after the title or inside an existing record.
    let start = 0;
    while (start < old.length && old[start] === saved[start]) start++;
    const delta = saved.length - old.length;
    if (delta > 0 && saved.slice(start + delta) === old.slice(start)) {
      e.area.setRangeText(saved.slice(start, start + delta), start, start, "preserve");
    } else e.area.value = saved;
    number(e);
  }
  refreshEditing();
  if (applied && !leaving && !isLoading() && !previewing() && !edits.unappliedPaths().length) await applyEdits();
}

/** VS Code saved the snapshot it held, possibly while the editor was in the background. */
export function savedFromHost(entry, files) {
  if (currentSource()?.path === entry) return acceptSave(files, true);
  refreshEditing();
}

/** VS Code asked the custom editor to discard its changes and read the file again. */
export async function revertFromHost() {
  const source = currentSource();
  if (source) await openSource(source, true, undefined, true);
  refreshEditing();
}

/** A line in the status bar that goes after a few seconds: what was done. */
export function note(text, duration = 6000) {
  const el = $("note");
  setText(el, text);
  el.hidden = text === "";
  clearTimeout(noteTimer);
  if (text && duration > 0) noteTimer = setTimeout(() => note(""), duration);
}

/** Edit > Edit Text: enter editing, or apply pending text and return to reading. */
export async function toggleEdit() {
  if (modal()) return;
  if (!editing) {
    if (!doc) {
      await inform({ title: m("Edit Text"), paragraphs: [m("Open a netlist first: File › Open File (Ctrl+O).")] });
      return;
    }
    keepPosition();
    setRnlOnly(false);
    // the text is in the netlist view, not in the report of a solve the side panel shows
    if (previewing()) setPane("netlist");
    editing = true;
    setCheck("toggle-edit", true);
    renderEditors();
    // Set the caret before focusing: Firefox otherwise schedules a caret reveal that overrides
    // the restored first visible line, even when focus itself uses preventScroll.
    restorePosition();
    focusEditor();
    return;
  }
  await stopEditing(true);
}

/** All exits apply first, including programmatic exits such as Solve; only the user's exit asks about solving again. */
export async function stopEditing(ask = false) {
  return applyChanges(ask);
}

function finishEditing() {
  editing = false;
  setCheck("toggle-edit", false);
  renderEditors();
  restorePosition();
  if (document.activeElement === document.body) source.focus({ preventScroll: true });
}

/**
 * Apply and exit, even when a rebuild reports errors. No changes means no rebuild. A solve shown as a preview does not
 * hold the changes: with `ask`, which is when the user applies, the user is asked whether to solve again, which Enter
 * answers yes: the changes are applied and the netlist solved again, shown as a new preview; with No the changes are
 * applied and the preview ends; Cancel goes on editing.
 */
export async function applyChanges(ask = true) {
  if (!doc || !editing || exiting || modal()) return false;
  let again = null;
  if (ask && previewing() && edits.unappliedPaths().length > 0) {
    const kind = previewKind();
    const choice = await decide({
      title: m("Solve Again"),
      paragraphs: [
        m("Solve the netlist again with these changes?"),
        m("Yes applies the changes and shows a new preview. No applies them and closes the preview. Cancel goes on editing."),
      ],
      action: tr("Yes"),
      others: [tr("No")],
    });
    if (choice === null || !editing || !doc) return false;
    if (choice === "Yes") again = kind;
  }
  exiting = true;
  keepPosition();
  let ok = false;
  try {
    ok = edits.unappliedPaths().length === 0 || await applyEdits();
    if (ok) note(m("Changes applied; editing closed."));
  } finally {
    exiting = false;
    finishEditing();
  }
  if (ok && again) await solve(again);
  return ok;
}

/** Discard only pending edits; already applied, unsaved text remains available to Save. */
export async function discardChanges() {
  if (!editing || exiting || modal()) return false;
  if (edits.unappliedPaths().length) {
    const choice = await decide({
      title: m("Discard Changes"),
      paragraphs: [m("Discard the changes that have not been applied and exit editing?")],
      action: tr("Discard Changes"),
    });
    if (choice !== "Discard Changes" || !editing || exiting || !doc) return false;
  }
  exiting = true;
  try {
    keepPosition();
    for (const path of edits.unappliedPaths()) edits.discard(path);
  } finally {
    exiting = false;
    finishEditing();
  }
  return true;
}

/** The files to write or download for File > Save: the files with changes not saved; on the web the file shown. */
function filesToSave() {
  if (downloads()) {
    const f = doc.files[fileShown];
    return f ? [{ path: f.path, name: f.name, text: edits.fileText(f.path) }] : [];
  }
  return edits.dirty();
}

/** Whether a file of the document is one that Save never overwrites: a built-in one, which no file holds. */
const builtIn = (path) => path.startsWith("<");
const copyOnly = (source) => source && (source.text !== undefined || source.readonly);

// A download can reach the browser before its saved header has been applied.
// Keep subsequent saves and explicit opens behind the entire write and rebuild.
export let pendingSave = null;

/**
 * File > Save: write the files with changes not saved where they were read from, or download the
 * file shown on the web. A file that is no longer what was read, because another program changed
 * it, is not written, nor are the others: the user is asked, and with `overwrite` they have said.
 * True when saved.
 */
export async function save(overwrite = false, encoding = "preserve", leaving = false) {
  if (!doc || modal()) return false;
  const opened = currentSource();
  // Freeze the selected download or native write set at the keystroke. Only
  // successful writes ahead of this one can change its comparison baseline.
  let files = filesToSave();
  const inputs = pendingSave ? saveInputs(files) : undefined;
  const written = new Map();
  while (pendingSave) {
    for (const file of (await pendingSave) || []) written.set(file.path, file);
  }
  if (!doc || modal() || opened !== currentSource()) return false;
  // a read-only file may be edited but its source is not overwritten: the desktop saves it as another file, and the web,
  // which overwrites nothing, downloads it
  if (shell.saveAs && copyOnly(opened)) return saveAs(encoding);
  if (written.size) files = files.flatMap(file => {
    const prior = written.get(file.path);
    if (!prior) return [file];
    // A previous save may have pinned the package in this very draft.
    if (file.text === prior.before || file.text === prior.text) {
      return downloads() ? [{ ...file, text: prior.text }] : [];
    }
    return [{ ...file, read: prior.text.replace(/\r\n?/g, "\n") }];
  });
  pendingSave = saveFiles(opened, files, inputs, overwrite, encoding, leaving);
  try {
    return !!(await pendingSave);
  } finally {
    pendingSave = null;
  }
}

async function saveFiles(opened, files, inputs, overwrite, encoding, leaving) {
  if (!downloads()) {
    const kept = files.filter((f) => builtIn(f.path));
    if (kept.length > 0) {
      await inform({
        title: m("Save"),
        paragraphs: [m`These files are built in and are never overwritten: ${kept.map((f) => f.name).join(", ")}. Their changes stay in the viewer.`],
      });
      return false;
    }
  }
  if (files.length === 0) {
    note(edits.dirtyPaths().length === 0 ? m("No changes to save.") : "");
    return [];
  }
  try {
    const shown = doc;
    const prepared = await prepareSaveFiles(files, inputs);
    const result = await shell.save(opened, prepared, overwrite, encoding);
    if (shown !== doc || currentSource() !== opened) return false;
    if (result?.changed?.length) return changedOnDisk(result.changed, () => saveFiles(opened, files, inputs, true, encoding, leaving));
    await acceptSave(prepared, !downloads(), leaving);
    // the shell gives the names of the files it wrote; the page says it, in the user's language
    const written = result?.written ?? [];
    note(downloads()
      ? files.length === 1 ? m`Downloaded ${files[0].name.split("/").pop()}.` : m`Downloaded ${files.length} files.`
      : written.length ? m`Saved ${written.join(", ")}.` : m("Saved."));
    return prepared;
  } catch (e) {
    await inform({ title: downloads() ? m("Download File") : m("Save"), paragraphs: [m`The changes were not saved: ${e instanceof Error ? e.message : String(e)}`] });
    return false;
  }
}

/**
 * The files that changed on disk since they were read, which saving would overwrite: nothing was
 * written. The user says: Overwrite them, Reload the files, which drops the changes made here, or
 * Cancel and look at what is on disk first.
 */
async function changedOnDisk(names, overwrite) {
  const many = names.length > 1;
  const choice = await decide({
    title: m("File Changed on Disk"),
    paragraphs: [
      many ? m`These files were changed by another program since the viewer read them: ${names.join(", ")}.`
        : m`This file was changed by another program since the viewer read it: ${names.join(", ")}.`,
      m("Nothing was saved. Overwrite writes the text in the viewer over what is on disk; Reload reads the files again and drops the changes made here."),
    ],
    action: tr("Overwrite"),
    others: [tr("Reload")],
  });
  if (choice === "Overwrite") return overwrite();
  if (choice === "Reload") {
    const opened = currentSource();
    if (opened) await openSource(opened, true);
  }
  return false;
}

/**
 * File > Save As (desktop): write the netlist that was opened, the first file, where the user says,
 * and open the file written as the document. Another file with changes not saved is saved first, with Save: it
 * belongs to the directory of the netlist as it was. True when it was saved.
 */
export async function saveAs(encoding = "preserve") {
  if (!doc || !shell.saveAs || modal()) return false;
  const entry = doc.files[0];
  const title = m("Save As");
  if (!entry || !edits.hasBuffer(entry.path)) {
    await inform({ title, paragraphs: [m("Open a netlist first: File › Open File (Ctrl+O).")] });
    return false;
  }
  if (fileShown !== 0) {
    await inform({
      title,
      paragraphs: [m("Save As only saves the top-level netlist file. To save changes to an included file in place, use File › Save.")],
    });
    return false;
  }
  const others = edits.dirty().filter((f) => f.path !== entry.path);
  if (others.length > 0) {
    await inform({
      title,
      paragraphs: [m`Save the other files with changes first, with File › Save: ${others.map((f) => f.name).join(", ")}.`],
    });
    return false;
  }
  try {
    const shown = doc;
    const original = mainSnapshot();
    const [file] = await prepareSaveFiles([original]);
    const written = await shell.saveAs(currentSource(), file, encoding);
    if (!written || doc !== shown) return false;
    edits.markSaved([original], false); // the old source is unchanged; open the newly written source next
    await openSource(written, false);
    note(m`Saved as ${written.name}.`);
    return true;
  } catch (e) {
    await inform({ title, paragraphs: [m`The netlist was not saved: ${e instanceof Error ? e.message : String(e)}`] });
    return false;
  }
}

/**
 * Whether to go on with something that leaves the document, such as opening another file or
 * closing the window, when files have changes that are not saved: asks to save them, to leave them
 * unsaved, or not to go on. On the web, where saving is a download, it asks to leave them unsaved
 * or not to go on. True to go on.
 */
export async function confirmLeave(what, signal) {
  const files = edits.dirtyPaths().map((path) => (doc && doc.files.find((f) => f.path === path)) || { name: path });
  if (files.length === 0) return true;
  if (modal()) return false;
  const names = files.map((f) => f.name).join(", ");
  const can = !downloads() && shell.save;
  const choice = await decide({
    signal,
    title: m("Changes Not Saved"),
    paragraphs: [files.length === 1 ? m`This file has changes that are not saved: ${names}.` : m`These files have changes that are not saved: ${names}.`,
      m`Do you want to ${what}?`],
    action: can ? tr("Save") : tr("Discard Changes"),
    others: can ? [tr("Don't Save")] : [],
  });
  if (choice === null) return false;
  if (choice === "Save") return (await save(false, "preserve", true)) && !edits.dirtyPaths().length;
  return true;
}

/** The window is asked to close (desktop): when it may, the shell quits. */
export async function closeRequested() {
  if (await confirmLeave(m("close the window"))) shell.quit();
}

$("apply-edits").addEventListener("click", () => applyChanges());
$("discard-edits").addEventListener("click", () => discardChanges());
