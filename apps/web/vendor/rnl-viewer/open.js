import { append, m, setAttr, setText, tr } from "./i18n.js";
// Opening a document: the shell reads a source and builds its Document, and the page shows it.
// Reading the same source again keeps the level, the visit history to it while its circuits are
// still there, the view, the selection and the text's scroll. File > Load from Clipboard opens the
// clipboard's text, once the user has seen it, as a source that holds its text. A solve shown as a
// preview (solve.js) ends when a source is opened or read again, which shows it as written; while
// one is shown, File > Reload solves again. Text edited in the page (editor.js) is built over the
// files with Apply Changes; opening another file or reading it again asks first about what is not
// saved. A shell that reads the file shown alone (`shell.perFile`) is asked for the file of the source
// only, in the context of its entry (visit-source.js), with the outline of the whole document.

import { commentDocumentKey } from "./comments.js";
import { discardDocumentSketches, hasSketchDrafts, lockDocumentSketches, sketchState } from "./comment-sketch.js";
import { decide, form, inform, modal } from "./dialog.js";
import { sourceClosed, sourceOpened } from "./pool.js";
import { readDocument, restIn, restMissing, restToCome } from "./file-reading.js";
import { adoptBuffers, changes, refreshBuffers, resetBuffers } from "./edits.js";
import { confirmLeave, note, pendingSave, resetEditing } from "./editor.js";
import { shell } from "./shell.js";
import { bindings, constraintsWanted, current, doc, expanded, selected, selectedAsUsage, setCurrent, setDoc, setExpanded, setSelected, setViewCache, viewCache } from "./state.js";
import { clearDrawing, fit, notice, showLevel, view } from "./drawing.js";
import { renderHierarchy, rootPath } from "./hierarchy.js";
import { setProblems } from "./panels.js";
import { clearDiagnostics, problemsToCome, renderDiagnostics } from "./problems.js";
import { noteShown, shownUnchecked, stopChecking } from "./file-checks.js";
import { startLevel, uncalledRoots } from "./roots.js";
import { clearSelection, select } from "./selection.js";
import { endPreview, previewKind, previewOnOpen, previewing, rebuildingConstraints, solve, solving } from "./solve.js";
import { levelNamed, namedPath, restorePath, visitView } from "./subcircuits.js";
import { showModule } from "./module-view.js";
import { openOnlyRoot, setOpensOnlyRoot, summarizeShown } from "./entry-page.js";
import { clearSource, fileShown, fileViews, renderFiles, revealDefinition, showFile, spansCame } from "./text.js";
import { $ } from "./util.js";
import { setEnabled } from "./commands.js";
import { startLoading, nextPaint } from "./loading.js";
import { offerMissingPackages } from "./package-offers.js";
import { entrySource, fileView } from "./visit-source.js";
import { titleName } from "./window-title.js";
import { watchShown } from "./disk-changes.js";

let lastSource = null; // what was last opened, also when it failed to open, for reloading
let loading = false;
let restoring = 0;
let operation = null;

/** API imports and ordinary opens/rebuilds share ownership of the displayed document. */
export function beginOpenOperation() {
  operation?.abort();
  operation = new AbortController();
  loading = false;
  if (!restoring) document.body.classList.remove("busy");
  return operation;
}

/** Keep the page busy across a multi-step session restore until its final document is ready. */
export async function holdLoading(task) {
  restoring += 1;
  document.body.classList.add("busy");
  try {
    return await task();
  } finally {
    restoring -= 1;
    if (restoring === 0 && !loading) {
      document.body.classList.remove("busy");
      if (doc && lastSource) void offerMissingPackages(doc, lastSource, operation?.signal);
      window.dispatchEvent(new Event("open-finished"));
    }
  }
}

/**
 * Open a source, or read it again with `keep`. Opening another one asks first about changes not
 * saved. `edited` are texts to build over the files, by the path the Document names them by (a
 * preview closed shows the text applied); without them the files are read as they are, and the
 * text edited is what they hold. `confirmed` when the user was asked already (Open Project). With
 * `options.bind`, the parameters of a subcircuit are built with those values, to show, and `options.bound`
 * is what the page keeps of that for the Document (params.js). `options.keepDirty` preserves editor drafts when
 * refreshing a document after a comment write.
 */
export async function openSource(source, keep, edited, fresh = false, navigation = null, signal = null, confirmed = false, options = {}) {
  // A reload requested by the save itself must not wait on its own operation.
  while (!keep && pendingSave) await pendingSave;
  if (!source || loading) return;
  // Initial API level selection is part of its import, not a competing user navigation.
  const operation = signal ? { signal } : beginOpenOperation();
  if (!keep && !edited && !confirmed && !(await confirmLeave(m("open another file"), operation.signal))) return;
  if (operation.signal.aborted) return;
  if (loading) return;
  loading = true;
  document.body.classList.add("busy");
  const progress = startLoading();
  // the source opened, which joins the Library; and the visit to the one root of its entry page, when its file is read in
  // place of the entry's (file-reading.js), as the page would go to it at once (entry-page.js `openOnlyRoot`)
  const opened = source;
  let toRoot = null;
  const onlyRoot = !keep && !edited && !navigation && !signal ? (root) => {
    source = fileView(opened, root.file);
    toRoot = {
      entry: source,
      path: [
        { title: root.top, via: null, entry: opened },
        { title: root.title, via: null, entry: source },
      ],
      level: root.title,
      select: null,
      reveal: true,
      netlist: false,
    };
  } : undefined;
  let d;
  try {
    // (a reading again that keeps the view, such as the Library's, says one line until it is done: `oneLine`)
    await progress.stage("reading");
    d = await readDocument(source, edited, stage => {
      if (operation.signal.aborted) throw new Error('Opening superseded');
      if (!options.oneLine) progress.setStage(stage);
    }, operation.signal, { fresh, bind: options.bind, onlyRoot, ...(constraintsWanted ? { constraints: true } : {}) });
    if (operation.signal.aborted) return;
    if (options.bound) bindings.set(d, options.bound);
    await progress.stage(options.oneLine ? "reading" : "displaying");
    if (operation.signal.aborted) return;
    // A solved preview only becomes an edit once this exact rebuild has succeeded and still owns the page.
    options.acceptSolution?.(d);
    lastSource = source;
    // a visit from the preview of a solve back to the file solved shows the preview again (solve.js)
    const preview = previewOnOpen(source, d, { navigation, edited, fresh });
    if (options.keepDirty) refreshBuffers(d, edited);
    else if (edited) adoptBuffers(d);
    else resetBuffers(d);
    if (preview) shell.commitBuild?.(d);
    // an entry page of one root shown now is left at once (the `finally` below)
    setOpensOnlyRoot(!keep && !edited && !navigation && !signal);
    showBuilt(preview ?? d, keep, navigation ?? toRoot);
    // the Library and the manifest bar know the entry; the view of another of its files is no file opened
    await sourceOpened(entrySource(source), d, !keep && !opened.view, !!edited);
    await nextPaint();
    // (the page is busy until the spans and the hints are in: `restShown`)
    await restIn(d);
    return true;
  } catch (e) {
    if (operation.signal.aborted) return;
    lastSource = source;
    progress.finish();
    if (keep && (edited || options.keepDirty)) {
      await inform({ title: m("Rebuild"), paragraphs: [m`The document could not be rebuilt: ${e}. Your edits are still kept.`] });
      return;
    }
    endPreview();
    resetBuffers(null);
    setDoc(null);
    clearDrawing(m`Could not open ${source.name}`);
    clearSource(m("The file could not be read."));
    renderHierarchy();
    renderDiagnostics([{ severity: "error", message: String(e), file: "", line: 0, col: 0, origin: "" }]);
    setProblems(true);
    await sourceOpened(entrySource(source), null, false);
  } finally {
    setOpensOnlyRoot(false);
    if (d) shell.discardBuild?.(d);
    progress.finish();
    if (!operation.signal.aborted) {
      loading = false;
      if (!restoring) {
        document.body.classList.remove("busy");
        if (d === doc) void offerMissingPackages(d, source, operation.signal);
        // an entry that only includes other files, with one subcircuit nothing calls: that subcircuit (entry-page.js)
        const opening = d === doc && !keep && !edited && !navigation && !signal ? openOnlyRoot() : null;
        if (opening) await opening;
        else window.dispatchEvent(new Event("open-finished"));
      }
    } else if (d && d === doc) {
      // another open took over before the one root of the entry page shown opened: the page stays, with its symbols
      summarizeShown();
    }
  }
}

export async function pickAndOpen(kind) {
  // Keep the user gesture for the picker. The chosen file can wait in openSource.
  if (loading && !pendingSave) return;
  const source = await shell.pick(kind);
  if (source) await openChosen(source);
}

/**
 * Open a file the user chose to open (File > Open, the command line, Open With): a library's manifest, which the shell
 * tells by its content (`shell.libraryManifest`), opens the library (library-open.js); any other file opens as itself.
 * A shell that cannot tell opens the file as itself; one that refuses the library (an error with `refused`) says why.
 */
export async function openChosen(source) {
  const manifest = source?.path && !source.unit && shell.libraryManifest
    ? await shell.libraryManifest(source.path).catch((error) => (error?.refused ? { error } : null)) : null;
  if (manifest) return (await import("./library-open.js")).openManifestFile(manifest, source);
  return openSource(source, false);
}

export async function reload() {
  if (previewing()) {
    if (!lastSource || solving()) return;
    const kind = previewKind();
    const source = lastSource;
    if (await openSource(source, true, changes(true), true, null, null, false, { keepDirty: true })
        && source === lastSource) return solve(kind);
    return;
  }
  if (lastSource && (await confirmLeave(m("read the file again")))) return openSource(lastSource, true, undefined, true);
}

/**
 * Edit > Apply Changes: build the Document again from the texts the editor holds (edits.js) over
 * the files as they are, as opening them would, and show it, with the level, the view and the
 * selection kept; a solve shown as a preview ends, as it does not hold the changes. True when it was shown;
 * a message tells why not.
 */
export async function applyEdits(navigation = null) {
  if (!lastSource || !doc || loading) return false;
  const operation = beginOpenOperation();
  loading = true;
  document.body.classList.add("busy");
  const progress = startLoading();
  let failed = null;
  let d;
  try {
    await progress.stage("reading");
    d = await readDocument(lastSource, changes(false), progress.setStage, operation.signal, { constraints: constraintsWanted });
    if (operation.signal.aborted) return false;
    await progress.stage("displaying");
    if (operation.signal.aborted) return false;
    // a preview shown does not hold the changes: the netlist is shown, and the layout it has can lie outside the view of the solve
    const ended = previewing();
    endPreview();
    adoptBuffers(d);
    showBuilt(d, !navigation, navigation);
    if (ended) fit();
    await sourceOpened(entrySource(lastSource), d, false, true);
    await nextPaint();
    await restIn(d);
  } catch (e) {
    if (operation.signal.aborted) return false;
    failed = e instanceof Error ? e.message : String(e);
  } finally {
    if (d) shell.discardBuild?.(d);
    progress.finish();
    if (!operation.signal.aborted) {
      loading = false;
      if (!restoring) {
        document.body.classList.remove("busy");
        if (d === doc) void offerMissingPackages(d, lastSource, operation.signal);
        window.dispatchEvent(new Event("open-finished"));
      }
    }
  }
  // Opening Solve mid-read can start a follow-up at open-finished. Keep
  // that work inside the save so queued commands see the settled document.
  if (rebuildingConstraints) await rebuildingConstraints;
  if (failed !== null) {
    renderDiagnostics([...doc.diagnostics, { severity: "error", message: m`The changes could not be applied: ${failed}`, file: "", line: 0, col: 0, origin: "" }]);
    setProblems(true);
  }
  return failed === null;
}

/** What was last opened, also when it failed to open; null before anything was. */
export function currentSource() {
  return lastSource;
}

/** A shell that builds its own opening flow (the web embed) publishes the displayed source here. */
export function adoptSource(source) {
  lastSource = source;
}

/** Whether a source is being read. */
export function isLoading() {
  return loading || restoring > 0;
}

/**
 * Close the currently open document and restore the initial "no file open" state.
 * Confirms unsaved changes first unless `confirmed` is true; `beforeClose`, if given,
 * runs after confirmation and may return false to cancel closing.
 */
export async function closeDocument({ confirmed = false, beforeClose = null } = {}) {
  while (pendingSave) await pendingSave;
  if (loading || restoring > 0 || solving() || modal()) return false;
  const opened = lastSource;
  const shown = doc;
  if (!opened && !shown) return false;
  if (sketchState().saving) return false;
  const operation = beginOpenOperation();
  const owner = commentDocumentKey();
  // Ask about sketches first so cancelling here never saves or discards netlist edits.
  if (hasSketchDrafts(owner) && !await decide({
    signal: operation.signal, title: m("Discard unfinished sketches?"), paragraphs: [], action: tr("Discard"),
  })) return false;
  if (operation.signal.aborted) return false;
  if (!confirmed && !(await confirmLeave(m("close the file"), operation.signal))) return false;
  if (operation.signal.aborted || loading || restoring > 0 || solving() || lastSource !== opened || doc !== shown) return false;
  const unlock = lockDocumentSketches(owner);
  if (!unlock) return false;
  try {
    if (beforeClose && (await beforeClose()) === false) return false;
    if (operation.signal.aborted || lastSource !== opened || doc !== shown) return false;
    discardDocumentSketches(owner);
    clearClosedDocument();
    return true;
  } finally {
    unlock();
  }
}

function clearClosedDocument() {
  endPreview();
  stopChecking();
  lastSource = null;
  resetBuffers(null);
  setDoc(null);
  setCurrent(0);
  setExpanded(new Set(["0"]));
  setViewCache(new Map());
  resetEditing();
  note("");
  watchShown(null);
  titleName(null);
  $("search").value = "";
  if ($("constraints-filter")) $("constraints-filter").value = "";
  clearDrawing();
  clearSource(m("No file is open."));
  clearSelection();
  setEnabled("descend-new-window", false);
  renderHierarchy();
  clearDiagnostics();
  sourceClosed();
  window.dispatchEvent(new Event("document-shown"));
  window.dispatchEvent(new Event("open-finished"));
}

/**
 * Show a Document built for the source last opened, such as its solve (solve.js); with `keep`,
 * with what reading the same source again keeps: the level, the view, the selection and the text's
 * scroll.
 */
export function showBuilt(d, keep, navigation = null) {
  shell.commitBuild?.(d);
  watchShown(d);
  titleName(d.name);
  const before = keep && doc ? snapshot() : null;
  setDoc(d);
  showDocument(before, navigation);
  // a file opened, not one read again: a phone shows its drawing
  if (!keep) window.dispatchEvent(new Event("viewer-navigate"));
  window.dispatchEvent(new Event("document-shown"));
}

/** What a text from the clipboard can be read as, by the extension of the file it is opened as. */
const KINDS = [
  ["sp", m("SPICE netlist")],
  ["scs", m("Spectre netlist")],
  ["rnl", m("RNL package, checked on its own")],
];
const PREVIEW_LINES = 200; // the lines of the clipboard's text that its preview shows at most

/**
 * What a text most likely is, as the extension of the file to open it as: "rnl" for a package,
 * whose records stand on lines of their own; "scs" for a Spectre netlist, which says so, has a
 * subcircuit with no dot before `subckt` or has records in `//` comments; else "sp", SPICE.
 */
export function guessKind(text) {
  if (/^[ \t]*@RNL\b/m.test(text)) return "rnl";
  if (/^[ \t]*(simulator[ \t]+lang[ \t]*=[ \t]*spectre\b|(inline[ \t]+)?subckt[ \t]|\/\/[ \t]*@RNL\b)/m.test(text)) {
    return "scs";
  }
  return "sp";
}

/**
 * File > Load from Clipboard: read the clipboard's text, show it and what it will be read as, and
 * when the user says so, open it in place of the document shown, alone: a file it includes is
 * missing. Reload builds the same text again.
 */
export async function loadClipboard() {
  if (loading || modal()) return;
  const title = m("Load from Clipboard");
  let text;
  try {
    if (shell.readClipboard) text = await shell.readClipboard();
    else {
      if (!navigator.clipboard?.readText) throw new Error(m("the browser does not allow this page to read the clipboard"));
      text = await navigator.clipboard.readText();
    }
  } catch (e) {
    const why = (e instanceof Error && e.message ? e.message : String(e)).replace(/\.$/, "");
    const again = m("Allow the page to read the clipboard if the browser asks, and choose Load from Clipboard again.");
    const paragraphs = [m`The clipboard could not be read: ${why}.`];
    if (!shell.readClipboard) paragraphs.push(again);
    await inform({ title, paragraphs });
    return;
  }
  if (!text.trim()) {
    await inform({ title, paragraphs: [m("The clipboard holds no text to load.")] });
    return;
  }
  const kind = await preview(title, text);
  if (kind) await openSource({ name: `clipboard.${kind}`, text, temporary: true }, false);
}

/** Show the clipboard's text before it is loaded, and ask what to read it as; null when cancelled. */
function preview(title, text) {
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const warning = document.createElement("p");
  warning.className = "dialog-warning";
  setText(warning, m("This text from the clipboard will be opened in place of the document shown. Check that it is the netlist you mean to load."));
  const box = document.createElement("pre");
  box.className = "clip-preview";
  box.tabIndex = 0;
  setAttr(box, "aria-label", m("The clipboard's text"));
  setText(box, lines.slice(0, PREVIEW_LINES).join("\n"));
  const size = document.createElement("p");
  size.className = "dialog-note";
  const more = lines.length > PREVIEW_LINES ? m`; first ${PREVIEW_LINES} lines shown` : "";
  const n = lines.length, c = text.length;
  setText(size, m`${n === 1 ? m("{0} line", n) : m("{0} lines", n)}, ${c === 1 ? m("{0} character", c) : m("{0} characters", c)}${more}.`);
  const set = document.createElement("fieldset");
  const legend = document.createElement("legend");
  setText(legend, m("Read it as"));
  append(set, legend);
  const guess = guessKind(text);
  const inputs = KINDS.map(([ext, label]) => {
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "clipboard-kind";
    input.value = ext;
    input.checked = ext === guess;
    const choice = document.createElement("label");
    choice.className = "dialog-choice";
    append(choice, input, m`${label} (.${ext})`);
    append(set, choice);
    return input;
  });
  const alone = document.createElement("p");
  alone.className = "dialog-note";
  setText(alone, m("Opened without a folder as clipboard.sp, .scs or .rnl; included files are looked up in Library (and in PATH in the desktop viewer)."));
  return form({
    title,
    parts: [warning, box, size, set, alone],
    answer: () => inputs.find((i) => i.checked).value,
    action: tr("Load"),
    wide: true,
  });
}

/** What to keep when the same source is read again. */
function snapshot() {
  const sel = selected === null ? null : doc.objects[selected];
  if (fileViews[fileShown]) fileViews[fileShown].scroll = $("source").scrollTop;
  return {
    level: doc.levels[current] ? doc.levels[current].title : null,
    view,
    files: doc.files.map((f, k) => {
      const v = fileViews[k];
      return { path: f.path, text: f.text, scroll: v?.scroll || 0,
        pendingLine: v?.pendingLine ?? (v?._model && v.filtered ? v.lineAt(Math.max(0, Math.floor((v.scroll - 4 + 1) / v.height))) : undefined),
        collapsed: [...(v?.collapsed || [])] };
    }),
    file: doc.files[fileShown] ? doc.files[fileShown].path : null,
    selected: sel && { kind: sel.kind, name: sel.name, level: sel.level, usage: selectedAsUsage },
    expanded,
    roots: uncalledRoots().map(rootPath),
    path: namedPath(),
    viewCache,
  };
}

/** The problems of `d` to list: its diagnostics, and why it failed, when it did. */
function problemsOf(d) {
  const diags = d.diagnostics.slice();
  if (d.failed) diags.unshift({ severity: "error", message: d.failed, file: "", line: 0, col: 0, origin: "" });
  return diags;
}

/**
 * The spans and the geometry hints of `d`, a Document shown before they came (file-reading.js `restToCome`), are in
 * it, or could not be had: the text pane shows the spans, and the problems list is made, once, with the hints, while
 * `d` is still the one shown. It waits from when `d` is shown, whatever becomes of the open that read it.
 */
async function restShown(d) {
  const came = await restIn(d);
  if (d !== doc) return;
  spansCame();
  // without the hints, the file is not checked: the list says so, not that it has no problems
  if (!came) shownUnchecked(d);
  renderDiagnostics(problemsOf(d));
}

function showDocument(before, navigation) {
  setSelected(null);
  setEnabled("descend-new-window", false);
  // the trees of the subcircuits that the top level does not call start open, also those that a
  // document read again gained
  const roots = uncalledRoots().map(rootPath);
  const gained = before ? roots.filter((r) => !before.roots.includes(r)) : roots;
  setExpanded(new Set([...(before ? before.expanded : navigation?.expanded ?? ["0"]), ...gained]));
  setViewCache(before?.viewCache || navigation?.viewCache || new Map());
  // the text of the file read, or of the file shown before when it is read again
  const read = Math.max(0, doc.files.findIndex((f) => f.path === doc.file));
  const again = before ? doc.files.findIndex((f) => f.path === before.file) : -1;
  const file = again >= 0 ? again : read;
  renderFiles(file);
  // the problems of a file read alone are kept, for those of every file (file-checks.js)
  noteShown(doc);
  // the problems are listed once the hints of the levels are in too (`restShown`)
  if (restToCome(doc)) {
    problemsToCome();
    void restShown(doc);
  } else {
    // (they could not be had before it was shown: as `restShown` says it)
    if (restMissing(doc)) shownUnchecked(doc);
    renderDiagnostics(problemsOf(doc));
  }
  $("search").value = "";

  if (before) {
    for (const f of before.files) {
      const k = doc.files.findIndex((x) => x.path === f.path);
      if (k >= 0) {
        const v = fileViews[k];
        v.scroll = f.scroll;
        // A changed source can move its definitions. Preserve folds only for unchanged text.
        if (doc.files[k].text === f.text && f.collapsed.length) {
          v.collapsed = new Set(f.collapsed);
          if (v._model) { v.mapLines(); v.refresh(true); }
        }
        if (f.pendingLine !== undefined) v.restoreLine(f.pendingLine);
      }
    }
  }
  showFile(file);

  // the reading of a file of Verilog-A has no levels: one of its modules, as the outline gives it
  if (doc.levels.length === 0 && showModule(before?.path || navigation?.path || [])) return;
  if (doc.levels.length === 0) {
    clearDrawing(m("Nothing to draw."));
    renderHierarchy();
    return;
  }
  const wanted = before?.level || navigation?.level;
  const kept = wanted ? levelNamed(wanted) : -1;
  // the level it was, else the top level, or, when that has no objects and there is only one
  // subcircuit that nothing calls, that subcircuit, with a line that says so
  const start = kept >= 0 ? { level: kept, note: "" } : startLevel();
  // the path by the names of its levels and instances, or else one that starts at the level
  restorePath(before?.path || navigation?.path || [], start.level);
  showLevel(start.level, kept >= 0 ? before?.view || visitView() : null);
  notice(start.note);

  let selectedHere = false;
  if (navigation?.reveal) revealDefinition(start.level);
  if (navigation?.select) {
    const s = navigation.select;
    const o = doc.objects.findIndex(o => o.kind === s.kind && o.name === s.name && o.level_title === s.level);
    if (o >= 0) { select(o, "ascend", { usage: s.usage }); selectedHere = true; }
  }

  if (before && before.selected) {
    const s = before.selected;
    const o = doc.objects.findIndex((x) => x.kind === s.kind && x.name === s.name && x.level === s.level);
    if (o >= 0) { select(o, "reload", { usage: s.usage }); selectedHere = true; }
  }
  // what was selected in another document is no selection of this one
  if (!selectedHere) clearSelection();
}
