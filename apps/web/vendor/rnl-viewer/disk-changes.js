// A file of the document shown that changed on disk since it was read: the user is told once, with the key that reads
// it again (File › Reload, F5). The desktop and the local program look at the files (rnl-viewer-files watch.rs); the page
// gives them those of the document shown (`shell.watchFiles`) and asks once a second what changed (`shell.fileChanges`).
// The web reads no file of a disk, and has neither.
//
// With File › Reload Changed Files Automatically (off by default, kept in the settings; the local program's
// `--reload-on-change` turns it on for its run), such a file is read again at once instead, as Reload reads it, keeping the
// level shown, the view and the selection: for a netlist that another program, such as an agent, writes while it is shown.
// Not while the document has changes not saved or not applied, which reading again would lose, nor over the preview of a
// solve, which Reload solves again: then the note says so, and F5 is the user's.
import { m } from "./i18n.js";
import { setCheck } from "./commands.js";
import { refreshCommentFiles } from "./comment-files.js";
import { modal } from "./dialog.js";
import { note } from "./editor.js";
import { dirtyPaths, unappliedPaths } from "./edits.js";
import { currentSource, isLoading, openSource } from "./open.js";
import { shell } from "./shell.js";
import { previewing } from "./solve.js";
import { doc } from "./state.js";
import { sourcePath } from "./source-path.js";
import { save } from "./util.js";

const ID = "toggle-reload-changed";

let version = 0;
let started = false;
let automatic = false;
/** The name of a file of the document shown that changed and is still to be read again, once the page is free to. */
let waiting = null;

/** The files of the Document `d`, now shown, are those the shell is to look at; null clears them. */
export function watchShown(d) {
  if (!d) waiting = null;
  if (!shell.watchFiles) return;
  shell.watchFiles(d ? d.files.map((f) => sourcePath(d, f)) : []);
}

/** Whether a file that changed on disk is read again at once (File › Reload Changed Files Automatically). */
export function reloadsChanged() {
  return automatic;
}

/** Read a file that changed on disk again at once, or not; kept in the settings unless `persist` is false. */
export function setReloadChanged(on, { persist = true } = {}) {
  automatic = on;
  if (persist) save("reload-changed", on);
  setCheck(ID, on);
  if (!on) waiting = null;
}

/** File › Reload Changed Files Automatically. */
export function toggleReloadChanged() {
  setReloadChanged(!automatic);
}

/** Read the document shown again for the file `name` that changed, if the page is free to; true when it was. */
async function readAgain(name) {
  if (dirtyPaths().length || unappliedPaths().length) {
    waiting = null;
    note(m`${name} changed on disk, and is not read again while there are changes not saved or not applied. F5 reloads the netlist.`);
    return true;
  }
  if (previewing()) {
    waiting = null;
    note(m`${name} changed on disk. F5 reloads the netlist.`);
    return true;
  }
  const source = currentSource();
  if (!source) return true;
  // (an open or a dialog under way: the next time)
  if (isLoading() || modal()) return false;
  waiting = null;
  await openSource(source, true, undefined, true, null, null, false, { oneLine: true });
  note(m`${name} changed on disk, and was read again.`);
  return true;
}

async function ask() {
  try {
    const { version: now, changed, commentFilesChanged } = await shell.fileChanges(version);
    version = now;
    if (commentFilesChanged) refreshCommentFiles();
    if (doc && changed.length) {
      const shown = new Set(doc.files.map((f) => sourcePath(doc, f)));
      const mine = changed.filter((p) => shown.has(p));
      if (mine.length) {
        const name = mine[0].split(/[\\/]/).pop();
        if (automatic) waiting = name;
        else note(m`${name} changed on disk. F5 reloads the netlist.`);
      }
    }
    if (automatic && waiting && doc) await readAgain(waiting);
  } catch {
    // the shell has not answered: the next time
  }
  setTimeout(ask, 1000);
}

/** Ask the shell once a second what changed, where it watches files. */
export function watchDisk() {
  if (started || !shell.fileChanges) return;
  started = true;
  void ask();
}
