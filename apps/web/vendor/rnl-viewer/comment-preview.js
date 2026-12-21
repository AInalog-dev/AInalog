// A comment is an edit of the source, not an acceptance of the solved layout. Run the same
// operation with one stamp on both snapshots, so replies address the same id in either one.
import { adoptBuffers, changes, fileText, hasBuffer, setText, unappliedPaths } from "./edits.js";
import { readDocument, restIn } from "./file-reading.js";
import { m } from "./i18n.js";
import { currentSource, isLoading, showBuilt } from "./open.js";
import { shell } from "./shell.js";
import { previewShown, replaceCommentPreview, solving } from "./solve.js";
import { constraintsWanted, doc } from "./state.js";
import { entrySource } from "./visit-source.js";

// Only the solved file knows the anchor's position. Keep the offsets computed there by
// rnl-edit, even when the source has no placement yet. Locate only the core's newly
// generated multiline record (comments.rs record), never an existing user record.
function markedRecord(before, { text, id }) {
  const key = `id="${id}"`;
  const at = text.indexOf(key);
  if (at < 0 || at !== text.lastIndexOf(key) || before.includes(key)) return null;
  const start = text.lastIndexOf('@RNL(type="comment"', at);
  if (start < 0) return null;
  const carrier = text.slice(text.lastIndexOf("\n", start) + 1, start);
  if (!["* ", "// ", ""].includes(carrier)) return null;
  const end = text.indexOf(`\n${carrier}}`, at);
  if (end < 0) return null;
  const record = text.slice(start, end + carrier.length + 2);
  if (record.includes(`\n${carrier}@RNL`)) return null;
  return { record, carrier };
}

export async function writePreviewComment(previous, target, op, stamp) {
  const { path } = target;
  const opened = currentSource();
  const current = () => doc === previous && previewShown() && !isLoading() && !solving()
    && currentSource() === opened && !unappliedPaths().length;
  if (!current() || !hasBuffer(path)) return null;

  // Pin even clean files to what was read. Reading a newer disk version here would silently
  // rebase a comment or change the circuit under the preview. Save still checks the old baseline.
  const original = fileText(path);
  const edits = changes(true);
  const preview = { ...edits };
  for (const file of previous.files) {
    if (!file.path.startsWith("<")) preview[file.path] = file.text;
  }
  const request = { source: entrySource(opened), doc: previous, file: path, op, stamp };
  const anchored = op.marks_at === "scene" && op.anchor && op.marks?.length;
  const draft = await shell.editComments({
    ...request, op: anchored ? { ...op, marks_at: "anchor" } : op, edits: { ...edits, [path]: original },
  });
  if (!current()) return null;
  const solved = await shell.editComments({ ...request, edits: preview });
  if (!current() || draft.id !== solved.id) return null;
  let text = draft.text;
  if (anchored) {
    const from = markedRecord(original, draft);
    const to = markedRecord(target.text, solved);
    if (!from || !to || from.carrier !== to.carrier) throw new Error(m("The comment marks could not be matched to the preview."));
    text = text.replace(from.record, () => to.record);
  }
  preview[path] = solved.text;
  const next = await readDocument(opened, preview, undefined, undefined, { constraints: constraintsWanted });
  try {
    await restIn(next);
    if (!current() || fileText(path) !== original || next.files.find(f => f.path === path)?.text !== solved.text) return null;
    // No await between the final identity check and publication. Adopt only this comment,
    // keeping the saved text, line endings and every other file's edits intact.
    const stage = (text) => {
      setText(path, text);
      adoptBuffers({ files: [{ path, text }] });
    };
    let accepted = false;
    try {
      stage(text);
      accepted = replaceCommentPreview(previous, next);
    } finally {
      if (!accepted) stage(original);
    }
    if (!accepted) return null;
    showBuilt(next, true);
    return { id: draft.id, path, replies: draft.replies };
  } finally {
    shell.discardBuild?.(next);
  }
}
