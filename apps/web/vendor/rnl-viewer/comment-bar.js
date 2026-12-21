import { append, m, setAttr, setText } from "./i18n.js";
// The bar above the drawing that says what comment files there are (comment-files.js `commentFiles`): on a netlist, the
// comment files found about it, each opened with a click, and that more were not looked at; on a comment file, the
// netlist it is about, opened with a click. With File › Open Comment Files Directly, a netlist the user opens shows its
// comment file at once, the one without a label or else the only one; going back to the netlist from the bar stays there.
// The bar never covers the drawing: it is a row of its own, hidden when there is nothing to say.
import { setCheck } from "./commands.js";
import { commentFiles, commentSource, commentKey } from "./comment-files.js";
import { currentSource, isLoading, openChosen } from "./open.js";
import { shell } from "./shell.js";
import { sourcePath } from "./source-path.js";
import { doc } from "./state.js";
import { $, save } from "./util.js";

const ID = "toggle-open-comment-files";
// the most candidates looked at (comment-names.js MOST), said when there were more
const MOST = 32;

/** The path of the file shown, as the core names it. */
const shownPath = () => (doc?.files[0] ? sourcePath(doc, doc.files[0]) : null);

let directly = false;
// the path of the file shown at the last look, whose comment file was opened directly already, or that is the comment file
let previous = null;
// the netlists the user went back to from their comment file: shown as they are, not switched again
const stay = new Set();

/** Open the file at `path`, as the core names it, as File › Open opens a file (unsaved changes are asked about first). */
function openPath(path) {
  // (a look may end while the document it looked at is still being opened: the open goes on once that one is done)
  if (isLoading()) {
    const from = commentKey(shownPath());
    window.addEventListener("open-finished", () => {
      if (commentKey(shownPath()) === from) openPath(path);
    }, { once: true });
    return;
  }
  const source = currentSource();
  if (!source || !shell.sourceForPath) return;
  const target = commentSource(source, path);
  if (target) void openChosen(target);
}

function button(text, title, click) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "comment-bar-open";
  setText(b, text);
  if (title) setAttr(b, "title", title);
  b.addEventListener("click", click);
  return b;
}

/** Show the bar for what was found about the document shown. */
function showBar(found) {
  const bar = $("comment-bar");
  if (!bar) return;
  bar.replaceChildren();
  const { role, netlist, files, more } = found;
  const line = document.createElement("span");
  line.className = "comment-bar-text";
  if (role === "comment-file" && netlist) {
    setText(line, m`Comments on ${netlist.name}.`);
    append(bar, line);
    append(bar, button(m`Open ${netlist.name}`, netlist.path, () => {
      stay.add(commentKey(netlist.path));
      openPath(netlist.path);
    }));
  } else if (role === "netlist" && files.length === 1) {
    setText(line, m`${files[0].name} has comments on this file.`);
    append(bar, line);
    append(bar, button(m("Open Comment File"), files[0].path, () => openPath(files[0].path)));
  } else if (role === "netlist" && files.length > 1) {
    setText(line, m("Comment files about this file:"));
    append(bar, line);
    for (const f of files) append(bar, button(f.name, f.path, () => openPath(f.path)));
  }
  if (role === "netlist" && more) {
    const note = document.createElement("span");
    note.className = "comment-bar-more";
    setText(note, m`More files beside it may hold comments: only the first ${MOST} were looked at.`);
    append(bar, note);
  }
  bar.hidden = !bar.childElementCount;
}

/** The comment file a netlist with `files` opens directly: the one without a label, or else the only one. */
const direct = (files) => files.find((f) => f.label === null) ?? (files.length === 1 ? files[0] : null);

/** Open the comment file of the netlist shown, when the setting says so and the user did not come back from it. */
function maybeSwitch(found, again) {
  if (!directly || found.role !== "netlist" || stay.has(commentKey(found.netlist.path))) return;
  if (!again && commentKey(found.netlist.path) === previous) return;
  const target = direct(found.files);
  if (target) openPath(target.path);
}

function looked() {
  const found = commentFiles();
  showBar(found);
  const shown = shownPath();
  maybeSwitch(found, false);
  previous = commentKey(shown);
}

/** Whether a netlist opens its comment file at once (File › Open Comment Files Directly). */
export const opensCommentFilesDirectly = () => directly;

/** Open the comment file of a netlist at once, or not; kept in the settings unless `persist` is false. Turned on, the
 * netlist shown switches to its comment file now. */
export function setOpenCommentFilesDirectly(on, { persist = true } = {}) {
  directly = on;
  if (persist) void save("open-comment-files", on);
  setCheck(ID, on);
  if (on) {
    stay.clear();
    maybeSwitch(commentFiles(), true);
  }
}

/** File › Open Comment Files Directly. */
export function toggleOpenCommentFilesDirectly() {
  setOpenCommentFilesDirectly(!directly);
}

window.addEventListener("comment-files-changed", looked);
// another file shown: what the bar said is of the last one until its own look is done
window.addEventListener("document-shown", () => {
  const bar = $("comment-bar");
  if (bar && shownPath() !== previous) bar.hidden = true;
});
window.addEventListener("language-changed", () => showBar(commentFiles()));
