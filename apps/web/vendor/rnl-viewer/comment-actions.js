import { m, setText } from "./i18n.js";
// What the comment cards change, at the user's request (2.10, 17): a new comment, a reply to a thread, a thread resolved
// or opened again, a comment's words edited, a comment deleted with its replies. Each is one change of the core's
// comment ops, written through `writeComment` (comment-files.js), which writes the file the comment is in and reads the
// document again; the cards are then made anew. A refusal of the core is shown in its card as the core words it. The
// name written with a comment is the user's, set in the Comments panel, which may stay empty: anonymous, no `by`. The
// first time a person writes a comment, its card asks for it once (comment-card.js); an agent's writes never ask.
//
// Comment on Selection (Edit menu or Comments panel) asks for a new comment's card about the object selected, or the level when
// none is: over the drawing, or in the Comments panel when it is open (comment-float.js); an agent's command gives the
// words and the anchor and nothing is asked.

import { writeComment } from "./comment-files.js";
import { hasSketchDrafts, sketchState } from "./comment-sketch.js";
import { clearDrawnMark, drawnMark } from "./comment-tools.js";
import { decide } from "./dialog.js";
import { current, doc, selected } from "./state.js";
import { load, save } from "./util.js";

/** The most characters of words the page writes in one comment; longer ones are refused before the core is asked. */
export const MAX_WRITE = 10000;

let busy = false; // a change is being written: the others wait
let name = ""; // the user's name, read with the settings
let asked = false; // the user was asked for it once, and answered or skipped

/** The name written as `by` with the user's comments and replies; empty for none. */
export const commentName = () => name;

/** Read the saved name, once the settings are read: not in an embedded drawing, which reads none. */
export function startCommentActions() {
  const saved = load("comment-name", "");
  name = typeof saved === "string" ? saved.trim() : "";
  asked = load("comment-name-asked", false) === true || !!name;
}

/** Whether the user was asked for their name once: answered, skipped, or set it in the panel. */
export const nameAsked = () => asked;

/** Keep the user's name for their comments, empty for none; they are not asked again. */
export function setCommentName(value) {
  const next = String(value ?? "").trim().slice(0, 80);
  if (!asked) {
    asked = true;
    save("comment-name-asked", true);
  }
  if (next === name) return;
  name = next;
  save("comment-name", name);
  window.dispatchEvent(new Event("comment-name-changed"));
}

/** Show why a change was not written, at the foot of `card`. */
export function showError(card, words) {
  card.querySelector(".comment-error")?.remove();
  const error = document.createElement("div");
  error.className = "comment-error";
  error.setAttribute("role", "alert");
  setText(error, words);
  card.append(error);
}

/**
 * Write one change, `request` for `writeComment`, from the card `card`: one at a time; the card's buttons wait, and a
 * refusal is shown in it. Resolves to what was written, `{ id, path, replies }`, or false.
 */
export async function write(card, request) {
  if (busy) return false;
  busy = true;
  card?.classList.add("busy");
  const controls = [...(card?.querySelectorAll("button, textarea, input") ?? [])].filter((b) => !b.disabled);
  for (const b of controls) b.disabled = true;
  card?.querySelector(".comment-error")?.remove();
  try {
    // what was written, `{ id, path, replies }`; nothing when the document changed meanwhile
    return (await writeComment({ ...request, person: true })) ?? false;
  } catch (e) {
    if (!card) throw e;
    showError(card, e?.message || String(e));
    return false;
  } finally {
    busy = false;
    card?.classList.remove("busy");
    for (const b of controls) b.disabled = false;
  }
}

/** Deleting a record follows replies only within its file, even across hidden layers. */
export function repliesTo(c, thread) {
  const file = c.file_index ?? c.file;
  const found = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const x of thread.allComments ?? thread.comments) {
      if ((x.file_index ?? x.file) !== file || x === c || found.has(x) || x.reply === null) continue;
      if (x.reply === c.id || [...found].some((y) => y.id === x.reply)) {
        found.add(x);
        grew = true;
      }
    }
  }
  return [...found];
}

/** Delete a comment with its replies, once the user says so. */
export async function removeThread(c, thread, card) {
  const replies = repliesTo(c, thread).length;
  const words = c.text.length > 200 ? `${c.text.slice(0, 200)}…` : c.text;
  const answer = await decide({
    title: m("Delete the comment"),
    paragraphs: [`“${words}”`, replies ? m`Its ${replies} replies are deleted with it, and the records are taken out of the file.` : m("Its record is taken out of the file.")],
    action: "Delete",
  });
  if (answer === "Delete") await write(card, { op: { op: "delete-comment", id: c.id }, file: c.file });
}

/** Whether a comment write or batch clear is currently in progress. */
export const isCommentBusy = () => busy;

const commentError = (reason, message) => Object.assign(new Error(message), { reason });

function assertNotBusy(person) {
  if (busy || sketchState().saving) {
    throw commentError("busy", person
      ? m("Another comment change is in progress. Try again in a moment.")
      : "Another comment change is in progress.");
  }
}

function assertCanDeleteComments(person) {
  if (hasSketchDrafts() || sketchState().saving) {
    throw commentError("busy", person
      ? m("Finish or cancel the sketch draft before deleting comments.")
      : "A sketch draft is currently being edited or saved.");
  }
  assertNotBusy(person);
}

/** Delete a single persisted comment while honoring active sketch drafts and the shared write lock. */
export async function deleteCommentRecord({ id, file, person = false } = {}) {
  assertCanDeleteComments(person);
  busy = true;
  try {
    return await writeComment({ op: { op: "delete-comment", id }, file, person });
  } finally {
    busy = false;
  }
}

/**
 * Delete matching persisted comments (`id !== null`) on the current level, always preferring roots within
 * each file and re-reading `doc` after every write because deleting a record removes its same-file replies.
 * When filtered by `layer` or `status`, refuses without deleting if any matching record has a same-file
 * reply outside the current level's filtered set (including on another level of the open document).
 */
export async function clearLevelComments({ source, layer, status, person = false } = {}) {
  const startDoc = doc;
  const startLevel = startDoc?.levels[current];
  if (!startLevel) throw new Error("No circuit is shown.");
  assertCanDeleteComments(person);
  const matches = (c) => (source === undefined || c.file === source)
    && (layer === undefined || (c.layer ?? "default") === layer)
    && (status === undefined || (status === "resolved" ? Boolean(c.resolved) : !c.resolved));
  const filtered = layer !== undefined || status !== undefined;
  const fileKey = (c) => c.file_index ?? c.file;
  const recordKey = (c) => (c.line != null ? `${fileKey(c)}\0${c.line}\0${c.id ?? ""}` : null);
  const levelTitle = startLevel.title;
  const levelHost = startLevel.host;
  const initial = (startLevel.comments ?? []).filter(matches);
  const initialDeletable = initial.filter((c) => c.id !== null);
  const initialSkipped = initial.length - initialDeletable.length;
  if (!initialDeletable.length) {
    return { level: levelTitle, deleted: 0, replies: 0, skipped: initialSkipped, remaining: initial.length };
  }
  const maxSteps = initialDeletable.length;
  let deleted = 0;
  let replies = 0;
  const attach = (error) => {
    if (error && typeof error === "object") {
      error.deleted = deleted;
      error.replies = replies;
    }
    return error;
  };
  const checkRepliesMatch = (records, document, level) => {
    if (!filtered) return;
    const allComments = (document?.levels ?? []).flatMap((l) => l.comments ?? []);
    const inCurrent = new Set(level?.comments ?? []);
    const inCurrentKeys = new Set();
    for (const c of inCurrent) {
      const key = recordKey(c);
      if (key !== null) inCurrentKeys.add(key);
    }
    const isInCurrent = (c) => {
      if (inCurrent.has(c)) return true;
      const key = recordKey(c);
      return key !== null && inCurrentKeys.has(key);
    };
    const thread = { allComments };
    for (const record of records) {
      const selfKey = recordKey(record);
      const unmatched = repliesTo(record, thread).find((r) => {
        if (r === record || (selfKey !== null && recordKey(r) === selfKey)) return false;
        return !isInCurrent(r) || !matches(r);
      });
      if (unmatched) {
        const why = isInCurrent(unmatched) ? "an unmatched same-file reply" : "a same-file reply on another level";
        throw attach(commentError(
          "invalid-args",
          `Cannot clear comment ${record.id} with the current filter because it has ${why}${unmatched.id ? ` (${unmatched.id})` : ""}; remove the filter or delete comments individually.`,
        ));
      }
    }
  };
  checkRepliesMatch(initialDeletable, startDoc, startLevel);
  busy = true;
  try {
    for (let step = 0; step < maxSteps; step++) {
      const curDoc = doc;
      const lv = curDoc?.levels[current];
      if (!lv || lv.host !== levelHost || lv.title !== levelTitle) {
        throw attach(new Error("Could not delete all comments because the circuit changed."));
      }
      const deletable = (lv.comments ?? []).filter((c) => c.id !== null && matches(c));
      if (!deletable.length) break;
      const target = deletable.find((c) => !c.reply
        || !deletable.some((p) => p !== c && fileKey(p) === fileKey(c) && p.id === c.reply)) ?? deletable[0];
      checkRepliesMatch([target], curDoc, lv);
      let res;
      try {
        res = await writeComment({ op: { op: "delete-comment", id: target.id }, file: target.file, person, retryOnChange: false });
      } catch (error) {
        throw attach(error);
      }
      if (!res) throw attach(new Error("Could not delete all comments because the document changed."));
      deleted += 1;
      replies += Number(res.replies) || 0;
    }
    const after = (doc?.levels[current]?.comments ?? []).filter(matches);
    const skipped = after.filter((c) => c.id === null).length;
    const remaining = after.length;
    if (remaining > skipped) {
      throw attach(new Error("Stopped deleting comments after reaching the step limit."));
    }
    return { level: levelTitle, deleted, replies, skipped, remaining };
  } finally {
    busy = false;
  }
}

/**
 * What a new comment on the object `k` of `doc.objects` is about, as `anchor` writes it: an instance or a bundle by its
 * host reference, a pin by its own (`#R1:1`), a net by `&`, a usage or a group by its name when it has one; null for
 * anything else, so that the comment is about the level.
 */
export function anchorOf(k) {
  const o = k === null || k === undefined ? null : doc?.objects[k];
  if (!o) return null;
  if (o.kind === "pin") return o.pin?.reference?.startsWith("#") ? o.pin.reference : null;
  if (o.kind === "instance" || o.kind === "bundle") return o.name.startsWith("#") ? o.name : `#${o.name}`;
  if (o.kind === "net") return o.name.startsWith("&") ? o.name : `&${o.name}`;
  if (o.kind === "usage" || o.kind === "group") return o.name.startsWith("%") ? o.name : null;
  return null;
}

/**
 * Write a new comment about `about` (null for the level) on the level shown, from `card`, with the mark a comment tool
 * drew for it (comment-tools.js), in the coordinates of the level, which the core makes offsets from the anchor.
 */
export async function addComment(card, { about, drawn }, text) {
  const done = await write(card, {
    op: { op: "add-comment", ...(about ? { anchor: about } : {}), text, ...(name ? { by: name } : {}), ...(drawn ? { marks_at: "scene" } : {}) },
    level: current,
    ...(drawn ? { marks: [drawn.statement] } : {}),
  });
  if (done && drawn && drawnMark() === drawn) clearDrawnMark();
  return done;
}

/** The most marks an agent's comment has, and the most characters of one. */
export const MAX_AGENT_MARKS = 100;
const MAX_MARK = 2000;

/**
 * Comment on Selection: a new comment about the object selected, or about the level shown when nothing is, written in
 * a card (comment-float.js). `text` given, as an agent's command gives it, writes it without a card: `anchor` a
 * reference such as "#R1", or null for the level, the object selected when left out; `by` the agent's own name, none
 * when left out: an agent's comment never takes the person's; `marks` its marks, statements such as
 * `@RECTANGLE {(6, -2) (10, 2)}` in the coordinates of the level, which the core makes offsets from where the anchor is
 * drawn (`marks_at: "scene"`), and checks. Resolves to what `writeComment` gave.
 */
export async function commentOnSelection({ text, anchor, by, marks } = {}) {
  if (!doc) return null;
  if (anchor !== undefined && anchor !== null && typeof anchor !== "string") throw new Error("The anchor is a reference such as #R1, or null for the level.");
  // the object selected is one of the level shown, where the comment goes
  const about = anchor === undefined ? anchorOf(selected) : anchor || null;
  if (typeof text === "string") {
    const words = text.replace(/\r\n?/g, "\n").trim();
    if (!words) throw new Error(m("Write the words of the comment first."));
    if (words.length > MAX_WRITE) throw new Error(m`A comment is at most ${MAX_WRITE} characters long.`);
    const signed = typeof by === "string" ? by.trim().slice(0, 80) : "";
    const drawn = marks ?? [];
    if (!Array.isArray(drawn) || drawn.length > MAX_AGENT_MARKS || drawn.some((s) => typeof s !== "string" || !s.trim() || s.length > MAX_MARK)) {
      throw new Error(m`The marks are a list of at most ${MAX_AGENT_MARKS} statements, such as @RECTANGLE {(0, 0) (4, 2)}.`);
    }
    assertNotBusy(false);
    busy = true;
    try {
      return await writeComment({
        op: { op: "add-comment", ...(about ? { anchor: about } : {}), text: words, ...(signed ? { by: signed } : {}), ...(drawn.length ? { marks_at: "scene" } : {}) },
        level: current,
        ...(drawn.length ? { marks: drawn.map((s) => s.trim()) } : {}),
      });
    } finally {
      busy = false;
    }
  }
  clearDrawnMark(); // a comment with no mark
  window.dispatchEvent(new CustomEvent("comment-compose", { detail: { about, object: anchor === undefined ? selected : null } }));
  return null;
}
