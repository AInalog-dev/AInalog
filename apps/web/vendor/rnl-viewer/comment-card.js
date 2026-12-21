import { append, locale, m, setAttr, setText } from "./i18n.js";
// The card of a comment thread (2.10), as the Comments panel lists it and the floating card shows it over the drawing:
// what the thread is about, then each comment with who wrote it and when, under a "…" menu of its own (Edit, Delete;
// Resolve or Reopen on the first), the replies set in under the first; the card picked has one box at its foot to
// reply. A new comment is written in a card of the same look, the composer. The changes are written through
// comment-actions.js, one at a time; a refusal of the core is shown in the card as the core words it.

import { commentName, isCommentBusy, MAX_WRITE, nameAsked, removeThread, repliesTo, setCommentName, showError, write } from "./comment-actions.js";
import { clearDrawnMark, drawnMark } from "./comment-tools.js";
import { levelKey, MAX_TEXT, recordKey } from "./comments.js";
import { modal } from "./dialog.js";
import { isLoading } from "./open.js";
import { shell } from "./shell.js";
import { current, doc } from "./state.js";
import { canChooseCommentTarget, chooseCommentTarget, commentTarget } from "./comment-files.js";
import { hasSketchDrafts, selectSketch, sketchState } from "./comment-sketch.js";
import { setPane, showPane } from "./panels.js";
import { revealLine } from "./text.js";
import { span } from "./util.js";

// Only live boxes share changes. Saved drafts stay with their file and level across redraws.
const draftsByLevel = new Map();
const boxDrafts = new WeakMap();
const draftId = (comment) => JSON.stringify([comment.file, comment.id]);

function currentDrafts() {
  const key = levelKey();
  if (!draftsByLevel.has(key)) draftsByLevel.set(key, new Map());
  return draftsByLevel.get(key);
}

window.addEventListener("viewer-level", () => {
  if (!doc) return draftsByLevel.clear();
  const drafts = draftsByLevel.get(levelKey());
  if (!drafts) return;
  const ids = new Set(doc.levels[current]?.comments?.map(draftId));
  for (const key of drafts.keys()) {
    if (!key.startsWith("new:") && !ids.has(key.slice(key.indexOf(":") + 1))) drafts.delete(key);
  }
});

/** A comment's time as written, `2026-12-07T10:02Z`, in full: "2026-12-07 10:02 UTC"; other text as it is. */
export function shownTime(time) {
  const t = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)(?::\d\d(?:\.\d+)?)?Z$/.exec(time ?? "");
  return t ? `${t[1]} ${t[2]} UTC` : time ?? "";
}

/** A comment's time, short, in the user's time zone: the hour today, the day this year, else the date. */
export function shortTime(time, now = new Date()) {
  const at = new Date(time ?? "");
  if (Number.isNaN(at.getTime())) return time ?? "";
  const sameDay = at.toDateString() === now.toDateString();
  const options = sameDay ? { hour: "2-digit", minute: "2-digit" }
    : at.getFullYear() === now.getFullYear() ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }
      : { year: "numeric", month: "short", day: "numeric" };
  try {
    return new Intl.DateTimeFormat(locale(), options).format(at);
  } catch {
    return shownTime(time);
  }
}

/** A round mark with the first letter of a name, in a colour of its own, the same for the same name. */
export function avatar(name) {
  const el = document.createElement("span");
  el.className = "comment-avatar";
  el.setAttribute("aria-hidden", "true");
  const text = (name ?? "").trim();
  el.textContent = text ? [...text][0].toUpperCase() : "";
  if (!text) el.classList.add("anon");
  let hash = 0;
  for (const ch of text) hash = (hash * 31 + ch.codePointAt(0)) | 0;
  el.style.setProperty("--avatar-hue", String(Math.abs(hash) % 360));
  return el;
}

/** A small button of a card, `label` for its name, `glyph` shown in place of it when given. */
function button(label, run, cls = "", glyph = null) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  if (glyph) {
    b.innerHTML = glyph;
    setAttr(b, "aria-label", label);
    setAttr(b, "title", label);
  } else setText(b, label);
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    run(e);
  });
  return b;
}

export const MORE = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>';
export const CLOSE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
export const TRASH = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.25h11M6 4.25V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.25M4.25 4.25l.7 8.4a1.25 1.25 0 0 0 1.24 1.1h3.62a1.25 1.25 0 0 0 1.24-1.1l.7-8.4M6.75 7v4.25M9.25 7v4.25" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>';

let openMenu = null;

/** Close the menu shown, if one is. */
export function closeMenu() {
  openMenu?.remove();
  openMenu = null;
}

/**
 * Show a small menu under `anchor`: `items` each `{ label, run, danger? }`, or "-" for a line. Esc, a click elsewhere or
 * a choice closes it; the arrow keys move between its items.
 */
export function popMenu(anchor, items) {
  closeMenu();
  const menu = document.createElement("div");
  menu.className = "comment-menu";
  menu.setAttribute("role", "menu");
  for (const item of items) {
    if (item === "-") {
      menu.append(Object.assign(document.createElement("div"), { className: "comment-menu-line" }));
      continue;
    }
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.className = item.danger ? "danger" : "";
    if (item.checked !== undefined) b.setAttribute("aria-checked", String(item.checked));
    if (item.checked !== undefined) b.setAttribute("role", "menuitemcheckbox");
    setText(b, item.label);
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      closeMenu();
      item.run();
    });
    menu.append(b);
  }
  menu.addEventListener("keydown", (e) => {
    const all = [...menu.querySelectorAll("button")];
    const at = all.indexOf(document.activeElement);
    if (e.key === "Escape") {
      e.stopPropagation();
      closeMenu();
      anchor.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      all[(at + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
    }
  });
  menu.addEventListener("pointerdown", (e) => e.stopPropagation());
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = `${Math.max(4, Math.min(r.right - w, innerWidth - w - 4))}px`;
  menu.style.top = `${r.bottom + h + 4 > innerHeight ? Math.max(4, r.top - h - 2) : r.bottom + 2}px`;
  openMenu = menu;
  menu.querySelector("button")?.focus();
}
document.addEventListener("pointerdown", (e) => {
  if (openMenu && !openMenu.contains(e.target)) closeMenu();
}, true);

// Let the page's Save command reach the document even while a comment has focus.
export const isSaveKey = (e) => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s";

const isDeleteKey = (e) => e.key === "Delete"
  && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey
  && !e.repeat && !e.defaultPrevented && !e.isComposing && e.keyCode !== 229;

const isEmptyReplyBox = (el) => el instanceof HTMLTextAreaElement
  && !el.disabled && !el.readOnly && el.value === "" && !!el.closest(".comment-reply-box");

const OPEN_MENU = '.comment-menu, #minimal-comment-flyout:not([hidden]), #panel-sync-popover:not([hidden]), #pick-list:not([hidden]), [role="menu"]:not([hidden]), #menubar:not([hidden]) .menu-title.at';
const hasOpenMenu = () => [...document.querySelectorAll(OPEN_MENU)].some((el) => !el.closest("[hidden]"));

/** Delete the focused or selected comment of `thread` on plain `Delete`, with the usual confirmation dialog. */
export function handleDeleteCommentKey(e, thread, card) {
  if (!isDeleteKey(e) || !thread || !card || card.classList.contains("composer")) return false;
  if (shell?.embed && !document.hasFocus()) return false;
  if (!shell?.editComments || modal() || isLoading()) return false;
  if (isCommentBusy() || hasSketchDrafts() || sketchState().saving) return false;
  if (hasOpenMenu() || card.querySelector(".comment-entry .comment-box")) return false;
  const target = e.target instanceof Element ? e.target : null;
  if (target) {
    if (target.closest('.comment-name-prompt, [role="menu"], [role="menuitem"], [role="listbox"], [role="tree"], [role="menubar"], dialog.dialog')) {
      return false;
    }
    const emptyReply = isEmptyReplyBox(target) && card.contains(target);
    if (!emptyReply && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .comment-box')) {
      return false;
    }
  }
  const entry = target && card.contains(target) ? target.closest(".comment-entry") : null;
  const sketch = sketchState();
  const sel = sketch.mode === "selected" ? sketch.exactSelection : null;
  const record = entry?.dataset.recordKey
    ? thread.comments.find((c) => recordKey(c) === entry.dataset.recordKey)
    : sel
      ? thread.comments.find((c) => c.id === sel.id && doc?.files[c.file_index]?.path === sel.file) ?? thread.root
      : thread.root;
  if (!record || record.id === null) return false;
  e.preventDefault();
  e.stopPropagation();
  void removeThread(record, thread, card);
  return true;
}

/**
 * A box for words, `key` to keep them by: `placeholder` in it, `action` on its button, `submit(words)` writes them and
 * resolves to whether they were written. Ctrl+Enter writes; Escape calls `cancel`, when given.
 */
export function wordsBox(card, key, { initial = "", placeholder, action, submit, cancel, cancelButton = true, rows = 2 }) {
  const box = document.createElement("div");
  box.className = "comment-box";
  box.dataset.key = key;
  const drafts = currentDrafts();
  boxDrafts.set(box, drafts);
  // A list card and its floating copy can both be editable at once.
  const peers = () => [...document.querySelectorAll(".comment-box")].filter((other) =>
    other.dataset.key === key && boxDrafts.get(other) === drafts);
  const area = document.createElement("textarea");
  area.rows = rows;
  area.maxLength = MAX_WRITE;
  area.value = drafts.get(key) ?? initial;
  setAttr(area, "aria-label", placeholder);
  setAttr(area, "placeholder", placeholder);
  const foot = document.createElement("div");
  foot.className = "comment-box-foot";
  const go = async () => {
    const words = area.value.replace(/\r\n?/g, "\n").trim();
    if (!words) return;
    if (words.length > MAX_WRITE) return showError(card, m`A comment is at most ${MAX_WRITE} characters long.`);
    const sent = area.value;
    if (await submit(words) && drafts.get(key) === sent) clear();
  };
  const post = button(action, go, "comment-post");
  function display(value) {
    area.value = value;
    post.disabled = !value.trim();
  }
  function clear() {
    drafts.delete(key);
    for (const other of peers()) other.dispatchEvent(new Event("draft-cleared"));
  }
  box.addEventListener("draft-cleared", () => {
    if (key.startsWith("edit:")) cancel();
    else display("");
  });
  box.addEventListener("draft-input", (e) => display(e.detail));
  const sync = () => {
    drafts.set(key, area.value);
    post.disabled = !area.value.trim();
    for (const other of peers()) {
      if (other !== box) other.dispatchEvent(new CustomEvent("draft-input", { detail: area.value }));
    }
  };
  area.addEventListener("input", sync);
  area.addEventListener("keydown", (e) => {
    if (isSaveKey(e)) return;
    // Let the floating card handle Escape when the box has nothing of its own to cancel,
    // and let an empty reply box bubble plain non-repeating Delete to the card.
    const allowEscape = e.key === "Escape" && !cancel;
    const allowDelete = !cancel && isDeleteKey(e) && isEmptyReplyBox(area);
    if (!allowEscape && !allowDelete) e.stopPropagation();
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      go();
    } else if (e.key === "Escape" && cancel) {
      e.preventDefault();
      clear();
      if (key.startsWith("new:")) cancel();
    }
  });
  if (cancel && cancelButton) foot.append(button(m("Cancel"), clear, "comment-cancel"));
  foot.append(post);
  box.append(area, foot);
  post.disabled = !area.value.trim();
  if (key.startsWith("edit:")) drafts.set(key, area.value);
  return { box, area, foot };
}

/** Whether a box of words of this key has words kept, to open it again when the cards are made again. */
export const hasDraft = (key) => draftsByLevel.get(levelKey())?.has(key) ?? false;

/** One comment of a card: who and when, a "…" menu, its words. */
function commentEntry(c, thread, card, { reply, inlineDelete = false }) {
  const entry = document.createElement("div");
  entry.className = "comment-entry" + (reply ? " reply" : "");
  entry.dataset.comment = c.id ?? "";
  entry.dataset.recordKey = recordKey(c);
  const head = document.createElement("div");
  head.className = "comment-head";
  head.append(avatar(c.by));
  const who = span("comment-by", c.by || m("No name"));
  if (!c.by) who.classList.add("none");
  const when = span("comment-time", c.time ? shortTime(c.time) : "");
  when.title = shownTime(c.time);
  append(head, who, when);
  if (c.resolved && reply) append(head, span("comment-state", m("resolved")));
  const hasInlineDelete = inlineDelete && c.id !== null;
  if (c.id !== null) {
    head.append(button(m("More actions"), (e) => popMenu(e.currentTarget, entryMenu(c, thread, card, entry, { inlineDelete: hasInlineDelete })), "comment-more-button", MORE));
  }
  const text = document.createElement("div");
  text.className = "comment-text";
  let more = null;
  if (c.text.length > MAX_TEXT) {
    text.textContent = c.text.slice(0, MAX_TEXT) + "…";
    more = button(m("Show all"), () => {
      text.textContent = c.text;
      more.remove();
    }, "comment-show-all");
  } else {
    setText(text, c.text || (c.marks.length ? m("Sketch") : ""));
  }
  if (hasInlineDelete) {
    const body = document.createElement("div");
    body.className = "comment-body";
    const main = document.createElement("div");
    main.className = "comment-body-main";
    main.append(text);
    if (more) main.append(more);
    const del = button(m("Delete"), () => removeThread(c, thread, card), "comment-delete-button", TRASH);
    del.setAttribute("aria-keyshortcuts", "Delete");
    body.append(main, del);
    entry.append(head, body);
  } else {
    entry.append(head, text);
    if (more) entry.append(more);
  }
  if (hasDraft(`edit:${draftId(c)}`)) editEntry(c, card, entry, false);
  return entry;
}

/** The "…" menu of one comment. */
function entryMenu(c, thread, card, entry, { inlineDelete = false } = {}) {
  const items = [{ label: m("Edit"), run: () => editEntry(c, card, entry) }];
  if (c.file_index != null && ["idle", "selected"].includes(sketchState().mode)) {
    items.push({ label: m("Sketch…"), run: () => {
      if (selectSketch(c)) showPane("comments");
    } });
  }
  if (c === thread.root) {
    items.push(thread.resolved
      ? { label: m("Reopen"), run: () => reopen(thread, card) }
      : { label: m("Resolve"), run: () => write(card, { op: { op: "set-status", id: c.id, status: "resolved" }, file: c.file }) });
  }
  items.push({ label: m`Show in the netlist (${c.file.split(/[\\/]/).pop()}:${c.line})`, run: () => {
    setPane("netlist");
    revealLine(c.file_index, c.line, true);
  } });
  if (!inlineDelete) items.push("-", { label: m("Delete"), danger: true, run: () => removeThread(c, thread, card) });
  return items;
}

/** The thread open again: every resolved comment of it opened, one at a time. */
async function reopen(thread, card) {
  for (const c of (thread.allComments ?? thread.comments).filter((x) => x.resolved && x.id !== null)) {
    if (!(await write(card, { op: { op: "set-status", id: c.id, status: "open" }, file: c.file }))) return;
  }
}

/** Edit one comment's words in place. */
function editEntry(c, card, entry, focus = true) {
  const text = entry.querySelector(".comment-text");
  if (!text || entry.querySelector(".comment-box")) return;
  const del = entry.querySelector(".comment-delete-button");
  const restore = () => {
    edit.box.remove();
    text.hidden = false;
    if (del) del.hidden = false;
  };
  const edit = wordsBox(card, `edit:${draftId(c)}`, {
    initial: c.text, placeholder: m("Edit the comment"), action: m("Save"), rows: 3, cancel: restore,
    submit: (words) => words === c.text ? Promise.resolve(true).then((ok) => (restore(), ok))
      : write(card, { op: { op: "edit-text", id: c.id, text: words }, file: c.file }),
  });
  text.hidden = true;
  if (del) del.hidden = true;
  text.after(edit.box);
  if (focus) edit.area.focus();
}

/** What a thread is about, as its card heads it: the anchor as written, or the level; and its state. */
function aboutLine(thread) {
  const root = thread.root;
  const line = document.createElement("div");
  line.className = "comment-about";
  append(line, span(root.anchor === null ? "comment-anchor level" : "comment-anchor", root.anchor ?? m("This level")));
  if (thread.resolved) append(line, span("comment-state", m("resolved")));
  const marked = thread.comments.some((c) => c.marks.length);
  if (root.anchor !== null && thread.target === null) append(line, span("comment-state lost", m("no target")));
  else if (root.target !== null && root.origin === null && marked) append(line, span("comment-state", m("not placed")));
  return line;
}

/** The hints of a thread: an anchor with no position, a missing or ambiguous reply target. */
function hints(thread) {
  const root = thread.root;
  const out = [];
  if (root.anchor !== null && root.target !== null && root.origin === null && thread.comments.some((c) => c.marks.length)) {
    out.push(m`${root.anchor} has no position yet, so the marks of this thread are not drawn.`);
  }
  if (thread.ambiguous) out.push(m`It answers ${root.reply}, which matches more than one comment on this level.`);
  else if (thread.orphan) out.push(m`It answers ${root.reply}, which is not on this level.`);
  return out.map((text) => {
    const note = document.createElement("div");
    note.className = "comment-hint";
    setText(note, text);
    return note;
  });
}

/**
 * The card of a thread: what it is about, its comments, and, when `open`, a box to reply to it at its foot. `close`,
 * when given, puts a × in its head. `inlineDelete` moves Delete out of each entry's "…" menu to its bottom-right corner.
 */
export function threadCard(thread, { open = false, close = null, inlineDelete = false } = {}) {
  const card = document.createElement("div");
  card.className = "comment-card" + (thread.resolved ? " resolved" : "") + (open ? " open" : "");
  card.dataset.thread = thread.root.id ?? "";
  card.dataset.threadKey = thread.key;
  const top = document.createElement("div");
  top.className = "comment-card-top";
  top.append(aboutLine(thread));
  if (close) top.append(button(m("Close"), close, "comment-close", CLOSE));
  card.append(top, ...hints(thread));
  for (const c of thread.comments) card.append(commentEntry(c, thread, card, { reply: c !== thread.root, inlineDelete }));
  if (open && thread.root.id !== null) {
    const root = thread.root;
    const { box } = wordsBox(card, `reply:${draftId(root)}`, {
      placeholder: m("Reply…"), action: m("Post"),
      submit: (text) => write(card, { op: { op: "reply", to: root.id, text, ...(commentName() ? { by: commentName() } : {}) }, file: root.file }),
    });
    box.classList.add("comment-reply-box");
    card.append(box);
  }
  return card;
}

/** The last part of a path. */
const baseName = (path) => path.split(/[\\/]/).pop();

/** Refresh the current destination and the choice offered in an open composer. */
export function targetRow() {
  const where = document.createElement("div");
  where.className = "comment-target";
  where.append(span("comment-target-label", ""), button(m("Change…"), chooseCommentTarget, "comment-change"));
  showTarget(where);
  return where;
}

function showTarget(where) {
  const target = commentTarget();
  const label = where.querySelector(".comment-target-label");
  where.hidden = !target;
  if (target) {
    setText(label, target.preview && target.writable ? m`Into ${baseName(target.path)} (unsaved)` : m`Into ${baseName(target.path)}`);
    label.title = target.path;
  }
  where.querySelector(".comment-change").hidden = !canChooseCommentTarget();
}

window.addEventListener("comment-target-changed", () => {
  for (const where of document.querySelectorAll(".composer .comment-target, .comment-sketch .comment-target")) showTarget(where);
});

/** Who the user is in a card's head: their name, or "Anonymous" when they have none. */
function me() {
  const el = document.createElement("span");
  el.className = "comment-me";
  const fill = () => {
    const who = commentName();
    el.replaceChildren(avatar(who), who ? span("comment-by", who) : span("comment-by none", m("Anonymous")));
  };
  fill();
  return el;
}
window.addEventListener("comment-name-changed", () => {
  for (const el of document.querySelectorAll(".comment-me")) el.replaceWith(me());
});

/**
 * Ask for the user's name, the first time they write a comment, in the card: Save keeps it, Skip leaves them
 * anonymous; neither asks again. It never stops the page: the card's box can be written in meanwhile.
 */
function namePrompt() {
  const box = document.createElement("div");
  box.className = "comment-name-prompt";
  box.setAttribute("role", "group");
  const text = document.createElement("div");
  setText(text, m("What name should go with your comments? It is written in the file with each one. You can change it later in the Comments panel."));
  const row = document.createElement("div");
  row.className = "comment-name-row";
  const input = document.createElement("input");
  input.type = "text";
  input.maxLength = 80;
  input.spellcheck = false;
  input.autocomplete = "off";
  setAttr(input, "placeholder", m("Your name"));
  setAttr(input, "aria-label", m("Your name"));
  const done = (value) => {
    setCommentName(value);
    box.remove();
  };
  const ok = button(m("Save"), () => done(input.value), "comment-post");
  ok.disabled = true;
  input.addEventListener("input", () => { ok.disabled = !input.value.trim(); });
  input.addEventListener("keydown", (e) => {
    if (isSaveKey(e)) return;
    e.stopPropagation();
    if (e.key === "Enter" && input.value.trim()) {
      e.preventDefault();
      done(input.value);
    }
  });
  row.append(input, ok, button(m("Skip"), () => done(""), "comment-cancel"));
  box.append(text, row);
  return box;
}

/**
 * The card a new comment is written in, about `about` (an anchor, or null for the level): who writes it, the time, the
 * box, and Post; `post(text)` writes it and resolves to whether it was written; `close` takes the card away. The first
 * time, it asks for the user's name.
 */
export function composerCard({ draft: { about, key }, post, close }) {
  const card = document.createElement("div");
  card.className = "comment-card composer open";
  const head = document.createElement("div");
  head.className = "comment-head composer-head";
  const now = span("comment-time", shortTime(new Date().toISOString()));
  head.append(me(), now);
  if (close) head.append(button(m("Close"), close, "comment-close", CLOSE));
  const aboutLine = document.createElement("div");
  aboutLine.className = "comment-about";
  append(aboutLine, span(about === null ? "comment-anchor level" : "comment-anchor", about ?? m("This level")));
  const { box, area, foot } = wordsBox(card, key, {
    placeholder: m("Add a comment…"), action: m("Post"), rows: 3, cancel: close, cancelButton: false,
    submit: (text) => post(text),
  });
  foot.prepend(targetRow());
  card.append(head, aboutLine, box);
  if (!nameAsked()) head.after(namePrompt());
  card.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && close) {
      e.stopPropagation();
      close();
    }
  });
  return { card, focus: () => area.focus() };
}

// New comments have no thread ID. Keep the two composers independent, and
// remember a displaced draft only for the same anchor and drawn geometry.
export function newDraft(about, surface) {
  const drawn = drawnMark();
  const key = "new:" + JSON.stringify([surface, about, drawn?.statement]);
  const drafts = currentDrafts();
  return {
    level: levelKey(), about, drawn, key,
    discard() {
      drafts.delete(key);
      if (drawn && drawnMark() === drawn) clearDrawnMark();
    },
  };
}

export { repliesTo };
