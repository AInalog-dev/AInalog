import { append, m, setAttr, setText, tr } from "./i18n.js";
// The Solve menu of the desktop viewer (decision 0010): the circuit shown, or with Solve All Circuits
// every circuit of the netlist, solved as `rnl solve` solves it, without its records of the solver,
// by the shell on a thread of its own, with its progress as a panel over the drawing (solve-progress.js)
// and in the status bar, with a Cancel button; the result drawn as a preview over the file,
// which stays as it is; a report of what became of each fact in the Solve view of the side panel,
// every line of it shown in the netlist when clicked; and a copy of the files solved saved where
// the user says. The solver's options are Solve > Settings (solve-settings.js). A shell without
// `solve`, such as an embed's, offers none of it.
//
// A shell that reads the file shown alone (`shell.perFile`) solves the circuit shown reading only its file, in the
// context of its entry (`settings.file`), and the preview is that file's, as its reading is (the outline of the reading
// put on it): the other files of the document are not solved, and are not in it. Visiting another file of the same
// document then shows that file as it is read, the preview still on; coming back to the file solved shows the preview
// again, not solved again, while the files read are those the solve read (`previewOnOpen`).

import { inform, modal } from "./dialog.js";
import { acceptSolution, changes, solveInputs, unappliedPaths } from "./edits.js";
import { solutionOf } from "./solve-preview.js";
import { textHash } from "./file-results.js";
import { fit } from "./drawing.js";
import { editing, note, stopEditing } from "./editor.js";
import { hasConstraints, showConstraints } from "./constraints.js";
import { currentSource, isLoading, openSource, showBuilt } from "./open.js";
import { setPane } from "./panels.js";
import { downloads, shell } from "./shell.js";
import { progressBegin, progressEnd, progressEvent } from "./solve-progress.js";
import { noteReport, solverSettings } from "./solve-settings.js";
import { constraintsWanted, current, doc, setConstraintsWanted } from "./state.js";
import { fileShown, refreshSource, revealLine } from "./text.js";
import { restorePreviewTexts, sourcePath } from "./source-path.js";
import { oldLevelShown } from "./old-version.js";
import { $, span } from "./util.js";
import { entrySource, sameEntry, sameSource } from "./visit-source.js";

/** What a shell rejects with when the solve was cancelled (rnl_solve::solve::CANCELLED). */
export const CANCELLED = "the solve was cancelled";

// the preview shown: { source, report, all, respace, doc, files }, or null; `doc` the preview's Document, which another
// file of the document may be shown in place of (`previewOnOpen`), and `files` what the files were when it was solved
let shown = null;
let running = false; // whether a solve is under way
let applying = false;
let cancelAsked = false; // whether Cancel was pressed since the solve began
let progressHooked = false;
let solvingLine = ""; // what the status bar says of the solve under way as it begins

/** Whether a solve is under way. */
export const solving = () => running;

/**
 * Whether the page shows a solve, not the file as written: its Document, or another file of the same document visited
 * from it, which the solve did not change.
 */
export function previewing() {
  return shown !== null;
}

/** Whether the Document shown is the preview of a solve itself. */
export function previewShown() {
  return shown !== null && doc === shown.doc;
}

/** Whether `d` is the Document of the preview of a solve. */
export const isPreview = (d) => shown !== null && d === shown.doc;

/** Decoration follows the logical row, including when the text pane recycles it. */
export function previewLine(d, f, n) {
  return isPreview(d) && !!shown.solution.lines.get(d.files[f].path)?.has(n);
}

/** A comment write rebuilt the applied text and its preview separately. The shell still holds the old copy. */
export function replaceCommentPreview(previous, next) {
  if (!isPreview(previous) || doc !== previous || !sameSource(shown.source, currentSource())) return false;
  const paths = shown.solution.output;
  const files = next.files.filter(file => paths.has(file.path));
  const written = Object.fromEntries(files.map(file => [sourcePath(next, file), file.text]));
  const solution = solutionOf(next, solveInputs(), written, files.map(file => file.name));
  solution.complete &&= shown.solution.complete && paths.size === files.length;
  shown = { ...shown, doc: next, solution, files: filesOf(next), commentsChanged: true };
  return true;
}

/** What the files of the document of a reading are, by the outline: each with the hash of its text, and those missing. */
const filesOf = (d) => (d?.outline ? JSON.stringify([d.outline.files.map((f) => [f.path, f.text_hash]), d.outline.missing]) : null);

/** How the preview shown was made, to make it again: `{ all, respace }`; null when none is shown. */
export function previewKind() {
  return shown === null ? null : { all: shown.all, respace: shown.respace };
}

/**
 * Keep the Solve view reachable before any solve: its Constraints view lists the constraints of the netlist, which every
 * shell can give, and its report appears when a solve is shown, where the shell can solve.
 */
export function startSolvePanel() {
  $("tab-solve").hidden = false;
  emptyReport();
}

function emptyReport() {
  const note = document.createElement("p");
  note.className = "solve-note";
  setText(note, shell.solve ? m("Run Solve (F9) to show the preview report.") : m("There are no constraints to show for this netlist."));
  setText($("solve-counts"), "");
  $("solve-report").replaceChildren(note);
  showConstraints(null);
}

// The constraints are asked of the core by the builds once the Solve view has been opened: a Document built without
// them is built again, once, as File > Reload does, keeping the view and the selection (not while text is edited
// and not applied, which a build would drop).
// A Document that still has none after that, as a package file's has none, is not built again.
const asked = new WeakSet();
export let rebuildingConstraints = null;
function ensureConstraints() {
  const source = currentSource();
  if (rebuildingConstraints || !doc || !source || hasConstraints(doc) || asked.has(doc) || isLoading() || shown !== null || editing || unappliedPaths().length > 0) return;
  asked.add(doc);
  rebuildingConstraints = openSource(source, true, changes(true)).finally(() => {
    if (doc) asked.add(doc);
    rebuildingConstraints = null;
  });
}
window.addEventListener("solve-shown", () => {
  setConstraintsWanted(true);
  showConstraints();
  ensureConstraints();
});
window.addEventListener("document-shown", () => {
  if (!constraintsWanted) return;
  showConstraints();
  ensureConstraints();
});
// a build that was under way when the Solve view was opened has ended: the Document it shows may lack them
window.addEventListener("open-finished", () => {
  if (constraintsWanted) ensureConstraints();
});

/**
 * Solve the circuit shown (Solve > Solve, F9), or with `all` every circuit of its netlist (Solve >
 * Solve All Circuits); while a preview is shown, solve its file again, and File > Reload does the
 * same then. The file is read again first, so that the solve is of the file as it is now. The
 * circuits not solved are drawn as the file has them.
 *
 * With `respace` (Solve > Respace), each circuit is drawn where the record of the solver in the file last put its
 * objects, the wires routed again and the gaps widened to the spacing of the settings, nothing searched
 * (docs/solver-respace.md). It starts from the file, never from the preview shown: a spacing only grows, so
 * the spacing is changed in the settings and the file respaced again, not the preview. A circuit that has no usable
 * record is left as it is, and the report says why.
 */
export async function solve({ all = false, respace = false } = {}) {
  if (!shell || !shell.solve || running || modal() || isLoading()) return;
  // a level written in a file of an earlier version is not read by the core: nothing to solve, and nothing to say but the
  // page's notice (old-version.js)
  if (!all && oldLevelShown() && !previewShown()) return;
  // (the preview shown, solved again; else the file shown, another file visited from a preview among them)
  const source = previewShown() ? shown.source : currentSource();
  if (!source || !doc) {
    await inform({ title: m("Solve"), paragraphs: [m("Open a netlist first: File › Open File (Ctrl+O).")] });
    return;
  }
  hookProgress();
  if (editing && !await stopEditing()) return; // do not solve stale text if applying failed
  if (isLoading() || !sameSource(source, currentSource())) return;
  const before = doc;
  running = true;
  document.body.classList.add("solving");
  solvingLine = respace ? m`Respacing ${source.name}…` : m`Solving ${source.name}…`;
  status(solvingLine, true);
  // the file's own name, not the address or the folders it was read from, until the solver names the first circuit
  progressBegin(source.name.split(/[\\/]/).pop() || source.name);
  try {
    // a built-in file is held by the page, not on disk: the solver is given its text
    const given = source.text === undefined && source.path?.startsWith("<") ? { ...source, text: doc.files[0].text } : source;
    // the circuit shown is asked for by its title, as `rnl solve --level` takes it
    const level = all ? null : doc.levels[current]?.title ?? null;
    // a level of the file shown read alone, of a document of several files: only that file is read for it, and the
    // preview is that file's
    const file = level !== null && shell.perFile && typeof doc.file === "string" && (doc.outline?.files.length ?? 0) > 1 ? doc.file : null;
    // (the whole file's time is not read by a respace)
    // (a Cancel while the settings are read, before the shell has a solve to stop, is kept until it has)
    cancelAsked = false;
    const taken = await solverSettings();
    if (cancelAsked) throw new Error(CANCELLED);
    if (doc !== before || isLoading()) return;
    const one = file === null ? {} : { file };
    const asked = respace ? { ...taken, timeall: null, respace: true, level, ...one } : { ...taken, level, ...one };
    const inputs = solveInputs();
    const solved = await shell.solve(given, asked, changes(true));
    if (doc !== before || isLoading() || !sameSource(source, currentSource())) return;
    keepOutline(solved.document, before);
    restorePreviewTexts(solved.document, before, solved.files ?? null);
    const solution = solutionOf(solved.document, inputs, solved.files, solved.report.files);
    shown = { source, report: solved.report, all, respace, doc: solved.document, solution, files: solved.document.outline ? filesOf(before) : null };
    noteReport(solved.report);
    showBuilt(solved.document, true);
    // the solved layout can lie outside the view of the netlist as it was
    fit();
    renderReport(solved.report);
    showConstraints(solved.report);
    showPreview(true);
    const r = solved.report;
    const discarded = r.levels.reduce((n, l) => n + l.facts.filter((f) => f.status !== "kept").length, 0);
    const later = unappliedPaths().length > 0 ? m(" Changes not applied yet are not in it.") : "";
    // counts as whole phrases, which a language words as it counts (apps/viewer-ui/README.md)
    const levels = r.levels.length === 1 ? m("1 level") : m`${r.levels.length} levels`;
    const facts = discarded === 1 ? m("1 fact not kept") : m`${discarded} facts not kept`;
    // a setting the solver does not take is an error, but the solve went on without it: told apart from a solve that failed
    const wrong = settingErrors(r);
    const settings = wrong === 0 ? "" : wrong === 1 ? m(" 1 error in the settings: the solve went on without that value.") : m` ${wrong} errors in the settings: the solve went on without those values.`;
    // the circuits that a respace left as they were, with the reason in the report, are not among its levels
    const left = respace ? r.notes.length : 0;
    const leftText = left === 0 ? "" : left === 1 ? m(" 1 circuit is left as it is: the report says why.") : m` ${left} circuits are left as they are: the report says why.`;
    status(respace ? m`Respaced: ${levels}, ${facts}.${leftText}${settings} A preview: the files are unchanged.${later}` : m`Solved: ${levels}, ${facts}.${settings} A preview: the files are unchanged.${later}`, false);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message === CANCELLED) status(m("The solve was canceled; the netlist is shown as it was."), false);
    else {
      status("", false);
      // (the panel goes before the dialog that says why, not after it)
      progressEnd();
      await inform({ title: m("Solve"), paragraphs: [m`The netlist could not be solved: ${message}`] });
    }
  } finally {
    progressEnd();
    running = false;
    document.body.classList.remove("solving");
  }
}

/**
 * Give the preview `preview` the outline of the reading `before` the solve started from, or the one the preview before
 * kept. The preview of one file read alone (its `file`) has it as its own `outline`, as the reading has it
 * (file-reading.js): the hierarchy, the modules of Verilog-A and the other files are the outline's. The preview of the
 * whole document has it as `outlineBefore`: it has every level, but no modules of Verilog-A, which the outline has
 * (level-tree.js). A solve changes no structure, but the files solved may have changes not read yet: the outline is kept
 * only when each level of the preview is the level of the outline of the same host, kind and title.
 */
function keepOutline(preview, before) {
  const outline = before?.outline ?? before?.outlineBefore;
  if (!outline) return;
  const same = preview.levels.every((l) => outline.levels[l.host]?.title === l.title && outline.levels[l.host].kind === l.kind);
  if (!same) return;
  if (typeof preview.file === "string") preview.outline = outline;
  else preview.outlineBefore = outline;
}

/**
 * As `source` is opened, read as `read`: the preview to show in its place, or null. A visit (`navigation`) to another
 * file of the document of a preview of one file keeps the preview on, the file shown as it is read; coming back to the
 * file solved shows the preview again, while the files are what they were when it was solved. Anything else opened, a
 * file read again, changes applied, or the files changed since, ends it (open.js).
 */
export function previewOnOpen(source, read, { navigation = null, edited = null, fresh = false } = {}) {
  if (!shown) return null;
  const visit = !!navigation && !edited && !fresh && shown.files !== null && sameEntry(source, shown.source);
  if (visit && !sameSource(source, shown.source)) return null;
  if (visit && filesOf(read) === shown.files) return shown.doc;
  endPreview();
  return null;
}

/** Stop the solve under way (the Cancel button of the status bar). */
export function cancelSolve() {
  if (running && shell.cancelSolve) {
    cancelAsked = true;
    shell.cancelSolve();
  }
}

/** Solve > Close Preview: show the netlist again, the files as read with the changes applied to them. */
export async function closePreview() {
  if (!shown) return;
  // another file visited from the preview is shown as it is read already
  if (!previewShown()) return endPreview();
  const source = shown.source;
  // the layout goes back to the one the netlist has, which can lie outside the view of the solve
  if (await openSource(source, true, changes(true))) fit();
}

/** Check the underlying files without overlays. Save will check again if they change after Apply. */
async function stillOnDisk(source, inputs) {
  if (downloads()) return true;
  if (!shell.reader) return false;
  const reader = await shell.reader(source, {});
  try {
    const paths = [...inputs.keys()].filter(path => !path.startsWith("<"));
    const hashes = await reader.hashes(paths);
    for (const path of paths) {
      if (hashes.get(path) !== await textHash(inputs.get(path).read)) return false;
    }
    return true;
  } finally {
    reader.finish(null, false);
  }
}

/** Turn the solver's exact output into edits. Rebuild first so a failure leaves both preview and drafts intact. */
export async function applySolved() {
  if (!shown || running || applying || isLoading() || modal()) return;
  const preview = shown;
  const { inputs, output, complete } = preview.solution;
  const source = entrySource(preview.source);
  const title = m("Apply Solve Result");
  const explain = message => inform({ title, paragraphs: [message] });
  const stale = m("The netlist has changed since the preview was created. Check your edits and solve again.");
  if (!previewShown() || !sameSource(preview.source, currentSource())) return explain(m("Return to the solved circuit to apply this preview."));
  if (!complete) return explain(m("The files in this preview could not be matched to the open netlist. Save a solved copy instead."));
  if (!output.size) return explain(m("This solve made no changes to the netlist."));
  const locked = doc.files.some(file => output.has(file.path) && (file.path.startsWith("<") || file.readonly
    || Object.hasOwn(source.external?.files ?? {}, sourcePath(doc, file))));
  if (locked || source.readonly || !shell.save || (!downloads() && source.text !== undefined && (output.size > 1 || !output.has(doc.files[0].path)))) {
    return explain(m("This result includes a read-only file or a file that cannot be saved here. Save a solved copy instead."));
  }
  if (unappliedPaths().some(path => output.has(path))) return explain(stale);
  applying = true;
  $("preview-apply").disabled = true;
  try {
    const current = () => shown === preview && previewShown() && sameSource(preview.source, currentSource()) && !running;
    const matches = await stillOnDisk(source, inputs);
    if (!current() || isLoading()) return;
    if (!matches) return await explain(m("A source file changed or could not be verified. Reload the netlist and solve again."));
    const edits = { ...changes(true), ...Object.fromEntries(output) };
    const pane = $("source");
    const visible = !editing && !$("pane-netlist").hidden ? doc.files[fileShown]?.path : null;
    const top = pane.scrollTop, left = pane.scrollLeft;
    const accepted = await openSource(preview.source, true, edits, true, null, null, false, {
      acceptSolution(rebuilt) {
        if (!current() || !acceptSolution(inputs, output, rebuilt)) throw new Error(stale);
      },
    });
    if (!accepted) return;
    // Replacing virtual rows can clamp scrollTop before the new row spacers have been measured.
    if (visible && visible === doc.files[fileShown]?.path) {
      pane.scrollTo(left, top);
      refreshSource();
    }
    note(downloads()
      ? m("Solve result applied. Download each changed file to keep it.")
      : m("Solve result applied. Use Save to write the changes."));
  } catch {
    if (shown === preview) await explain(m("The source files could not be verified. Reload the netlist and solve again."));
  } finally {
    applying = false;
    $("preview-apply").disabled = false;
  }
}

/**
 * End the preview without reading anything: the page opens or reads a source again, which shows
 * it as written (open.js).
 */
export function endPreview() {
  if (!shown) return;
  shown = null;
  showPreview(false);
  status("", false);
}

/**
 * What Save Solved Copy says the shell saved, the same sentences in every shell, from what the shell gives: where it
 * wrote the copy, `{ to, written, copied }` (the desktop), or the file it downloaded, `{ downloaded, written, copied }`
 * (the web); `written` files the solve wrote and `copied` files it only read, put beside them. A netlist that reads no
 * other file is one file (`written` 1, `copied` 0); else a folder, or a ZIP.
 */
function savedSentence(said) {
  const one = said.written === 1 && said.copied === 0;
  if (said.downloaded !== undefined) {
    return one
      ? m("Downloaded the solved copy as {0}.", said.downloaded)
      : m("Downloaded {0}: the solved files and the files they read, in their places.", said.downloaded);
  }
  if (one) return m("Saved the solved copy as {0}.", said.to);
  // a sentence of its own, with its full stop, for each language to end as it ends one
  if (said.copied === 0) return m("Saved {0} solved files into {1}.", said.written, said.to);
  const files = said.written === 1 ? m("Saved 1 solved file into {0}", said.to) : m("Saved {0} solved files into {1}", said.written, said.to);
  return said.copied === 1 ? m("{0}, along with 1 other file copied alongside them.", files)
    : m("{0}, along with {1} other files copied alongside them.", files, said.copied);
}

/** Solve > Save Solved Copy As: a copy of the solve shown, where the user says. */
export async function saveSolved(encoding = "preserve") {
  if (!shell || !shell.saveSolved || modal()) return;
  const title = m("Save Solved Copy");
  if (!shown) {
    await inform({ title, paragraphs: [m("Run Solve › Solve (F9) first to generate a solved netlist before saving.")] });
    return;
  }
  try {
    if (shown.commentsChanged) {
      await inform({ title, paragraphs: [m("The saved copy would omit recent comments. Solve again before saving a solved copy.")] });
      return;
    }
    const said = await shell.saveSolved(encoding);
    if (said) await inform({ title, paragraphs: [savedSentence(said), m("The files that were opened are unchanged.")] });
  } catch (e) {
    await inform({ title, paragraphs: [m`The copy was not saved: ${e instanceof Error ? e.message : String(e)}`] });
  }
}

/**
 * Follow the solve under way once the shell can say: each event goes to the panel (solve-progress.js), and the
 * level it begins to the status bar.
 */
function hookProgress() {
  if (progressHooked || !shell.onSolveProgress) return;
  progressHooked = true;
  shell.onSolveProgress((event) => {
    if (!running) return;
    const step = progressEvent(event);
    if (!step) return;
    // the solver loading, in the web viewer's first solve; then the line the solve began with again
    if (step.load) return status(step.text ?? solvingLine, true);
    const again = step.again ? m(", again after the upgrade to RNL 0.3") : "";
    status(m`Solving ${step.title} (${step.level + 1} of ${step.levels}${again})…`, true);
  });
}

/** The solve's line of the status bar, with the Cancel button while a solve is under way. */
function status(text, cancellable) {
  const el = $("solve-status");
  el.hidden = text === "";
  setText($("solve-step"), text);
  setAttr($("solve-step"), "title", text);
  $("solve-cancel").hidden = !cancellable;
}

/**
 * What the badge of a preview says: that the files are unchanged, or, while the text is edited, which is not in the
 * preview until it is solved again.
 */
export function refreshPreviewBadge() {
  if (!shown) return;
  const text = shown.respace
    ? (editing ? m("Respaced preview: the edits are not in it") : m("Respaced preview: the files are unchanged"))
    : (editing ? m("Solved preview: the edits are not in it") : m("Solved preview: the files are unchanged"));
  setText($("preview-badge"), text);
}

/** Show or hide what says that the drawing is a preview, and the report of the solve. */
function showPreview(on) {
  document.body.classList.toggle("preview", on);
  $("preview-badge").hidden = !on;
  if (on) refreshPreviewBadge();
  $("preview-close").hidden = !on;
  $("preview-apply").hidden = !on;
  if (!on && !$("pane-solve").hidden) setPane("netlist");
  if (!on) emptyReport();
  if (on) setPane("solve");
}

/** A line of the report, which shows its place in the netlist when clicked. */
function line(cls, parts, at) {
  const li = document.createElement("li");
  li.className = cls;
  append(li, ...parts);
  if (at) {
    li.classList.add("located");
    setAttr(li, "title", m("Show in the netlist"));
    li.addEventListener("click", async () => {
      // the line is one of the preview's texts: shown again first, when another file visited from it is shown
      if (!previewShown() && shown && !(await openSource(shown.source, false, undefined, false, { path: [] }))) return;
      setPane("netlist");
      revealLine(at.file_index, at.line, true);
    });
  }
  return li;
}

/** A list of the report under a heading, folded when `open` is false; nothing when it is empty. */
function group(parent, heading, items, open = true) {
  if (items.length === 0) return;
  const details = document.createElement("details");
  details.className = "solve-group";
  details.open = open;
  const summary = document.createElement("summary");
  setText(summary, m`${heading} (${items.length})`);
  const ul = document.createElement("ul");
  ul.className = "solve-lines";
  append(ul, ...items);
  append(details, summary, ul);
  append(parent, details);
}

const STATUS_ORDER = ["failed", "discarded", "undecided", "kept"];
// what became of a fact (8.5), as a line and a count name it
const STATUS_WORDS = { failed: tr("failed"), discarded: tr("discarded"), undecided: tr("undecided"), kept: tr("kept") };
const STATUS_COUNTS = { failed: tr("{0} failed"), discarded: tr("{0} discarded"), undecided: tr("{0} undecided") };
const STATUS_HEADINGS = {
  failed: m("Failed: contradictory facts (8.5, 7.6)"),
  discarded: m("Discarded in the order of 8.5"),
  undecided: m("Undecided within the time limit (8.5)"),
  kept: m("Kept"),
};

/** How many errors the check of the levels' settings found in a report: the solver went on without the values it refused. */
function settingErrors(report) {
  return report.levels.reduce((n, l) => n + (l.check?.errors?.length ?? 0), 0);
}

/** The report of a solve, in the Solve view of the side panel (crates/rnl-solve/src/preview.rs). */
function renderReport(report) {
  const box = $("solve-report");
  box.replaceChildren();
  const note = document.createElement("p");
  note.className = "solve-note";
  setText(note, report.mode === "respace"
    ? m("A preview of the respace: nothing was written, and the files are as they were. A circuit that is not respaced is left as it is, with the reason. Solve › Save Solved Copy As saves the files elsewhere; Solve › Close Preview shows the file as written.")
    : m("A preview of the solve: nothing was written, and the files are as they were. Solve › Save Solved Copy As saves the files solved elsewhere; Solve › Close Preview shows the file as written."));
  append(box, note);
  const plain = (text, cls = "solve-line") => line(cls, [span("msg", text)], null);
  group(box, m("Files"), report.notes.map((n) => plain(n)));
  for (const level of report.levels) {
    const section = document.createElement("section");
    section.className = "solve-level";
    const head = document.createElement("h3");
    append(head, span("title", level.title), span("kind", level.kind === "subckt" ? m("subcircuit") : m("file level")));
    const summary = document.createElement("p");
    summary.className = "solve-summary";
    setText(summary, level.summary);
    append(section, head, summary);
    for (const status of STATUS_ORDER) {
      const facts = level.facts.filter((f) => f.status === status);
      const items = facts.map((f) => {
        const parts = [span("st", m(STATUS_WORDS[status])), span("msg", f.text)];
        if (f.why) parts.push(span("more", f.why));
        return line(`solve-line fact ${status}`, parts, f.at);
      });
      group(section, STATUS_HEADINGS[status], items, status !== "kept");
    }
    group(section, m("Statements involved in discarding low-priority facts (8.5)"), level.statements.map((s) => line("solve-line", [span("msg", s.text)], s.at)));
    // what the check of the level's settings found, each with the setting it is about; the solve went on without a value it refused
    const checked = level.check ?? { errors: [], warnings: [] };
    const aboutSetting = (p, cls) => line(cls, [span("st", p.key ?? ""), span("msg", p.message)], null);
    group(section, m("Settings"), [...(checked.errors ?? []).map((p) => aboutSetting(p, "solve-line error")), ...(checked.warnings ?? []).map((p) => aboutSetting(p, "solve-line warning"))]);
    group(section, m("Errors"), level.errors.map((e) => plain(e, "solve-line error")));
    group(section, m("Warnings"), level.warnings.map((w) => plain(w, "solve-line warning")));
    group(section, m("Items not representable in the @RNL record"), level.unsolved.map((u) => plain(u)));
    group(section, m("Partially routed nets (split ROUTEs)"), level.unrouted.map((u) => plain(u)));
    group(section, m("Notes"), level.notes.map((n) => plain(n)), false);
    append(box, section);
  }
  const counts = $("solve-counts");
  counts.replaceChildren();
  const n = (s) => report.levels.reduce((k, l) => k + l.facts.filter((f) => f.status === s).length, 0);
  for (const [s, cls] of [["failed", "n-error"], ["discarded", "n-warning"], ["undecided", "n-warning"]]) {
    const k = n(s);
    if (k) append(counts, span(cls, m(STATUS_COUNTS[s], k)));
  }
  const wrong = settingErrors(report);
  if (wrong) append(counts, span("n-error", wrong === 1 ? m("1 error in the settings") : m`${wrong} errors in the settings`));
  if (counts.childElementCount === 0) append(counts, span("none", m("every fact kept")));
}

$("solve-cancel").addEventListener("click", cancelSolve);
$("preview-close").addEventListener("click", closePreview);
$("preview-apply").addEventListener("click", applySolved);
