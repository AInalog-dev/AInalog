// Each open thread has its own card. Keep only positions and stacking order for
// other levels, and reconstruct their cards from the latest reading on return.
import { pickSketch } from "./comment-sketch.js";
import { addComment } from "./comment-actions.js";
import { closeMenu, composerCard, handleDeleteCommentKey, isSaveKey, newDraft, threadCard } from "./comment-card.js";
import { anchorBox, positionLink, setCommentCard } from "./comment-marks.js";
import { activeThread, levelKey, postedThreadKey, setActiveThread, targetObject, shownThreads, threadsOf } from "./comments.js";
import { objectBox, onScreen } from "./drawing.js";
import { hideTip } from "./hover.js";
import { current, doc } from "./state.js";
import { $, clamp } from "./util.js";

const canvas = $("canvas");
const app = $("app");
const stack = document.createElement("div");
stack.className = "comment-floats";
canvas.append(stack);

const positions = new Map(); // level -> thread key -> { file, left, top, scroll }
const cards = new Map(); // visible thread key -> element; null is the single new-comment composer
let scope = null;
let composing = null; // the floating draft, independent of the one in the panel

export const panelOpen = () => !$("pane-comments").hidden
  && !app.classList.contains("sidebar-hidden") && !app.classList.contains("minimal");

// Keep the front card's existing DOM id for callers that address the current dialog.
function raise(id) {
  const card = cards.get(id);
  if (!card) return;
  if (card.id !== "comment-float") {
    stack.querySelector("#comment-float")?.removeAttribute("id");
    card.id = "comment-float";
    cards.delete(id);
    cards.set(id, card);
    let z = 0;
    for (const el of cards.values()) el.style.zIndex = ++z;
  }
  if (id !== null) setActiveThread(id);
}

function detach(id) {
  const card = cards.get(id);
  cards.delete(id);
  if (id === null) composing = null;
  card.remove();
  if (id !== null) setCommentCard(id, null);
}

function close(id, focus = true) {
  if (!cards.has(id)) return;
  const front = cards.get(id).id === "comment-float";
  if (id === null) {
    composing.discard();
  } else {
    const saved = positions.get(scope);
    saved.delete(id);
    if (!saved.size) positions.delete(scope);
  }
  detach(id);
  if (id === activeThread()) setActiveThread(null);
  if (front && cards.size) raise([...cards.keys()].at(-1));
  if (focus) canvas.focus({ preventScroll: true });
}

function move(card, left, top) {
  if (!card.dataset.thread) {
    const sheet = canvas.clientWidth < 600;
    card.classList.toggle("sheet", sheet);
    if (sheet) return;
  }
  const edge = 8;
  card.style.left = clamp(Math.round(left), edge, Math.max(edge, canvas.clientWidth - card.offsetWidth - edge)) + "px";
  card.style.top = clamp(Math.round(top), edge, Math.max(edge, canvas.clientHeight - card.offsetHeight - edge)) + "px";
  if (card.dataset.thread) positionLink(card.dataset.threadKey);
}

// Try the four sides of the anchor and the remaining gaps beside existing cards.
// When space runs out, minimise overlap and keep the headers reachable.
function place(card, box) {
  const w = card.offsetWidth, h = card.offsetHeight, gap = 24;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  const anchor = box ?? { x0: W - w - gap, x1: W - w - gap, y0: 12, y1: 12 };
  const { x0, y0, x1, y1 } = anchor;
  const choices = [[x1 + gap, y0], [x0 - gap - w, y0], [(x0 + x1 - w) / 2, y1 + gap], [(x0 + x1 - w) / 2, y0 - gap - h]];
  const others = [];
  const bubbles = [...canvas.querySelectorAll(".comment-badge")].map(screenBox);
  for (const el of cards.values()) {
    if (el === card) continue;
    const x = el.offsetLeft, y = el.offsetTop, width = el.offsetWidth, height = el.offsetHeight;
    others.push({ x, y, width, height });
    choices.push([x, y + height + 10], [x, y - h - 10], [x + width + 10, y], [x - w - 10, y], [x + 20, y + 36]);
  }
  let best, score = Infinity;
  for (const [left, top] of choices) {
    const x = clamp(left, 8, Math.max(8, W - w - 8)), y = clamp(top, 8, Math.max(8, H - h - 8));
    let cost = Math.hypot(x - left, y - top);
    if (box) {
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      cost += Math.hypot(cx - clamp(cx, x, x + w), cy - clamp(cy, y, y + h));
    }
    for (const r of others) {
      const dx = Math.min(x + w, r.x + r.width) - Math.max(x, r.x);
      const dy = Math.min(y + h, r.y + r.height) - Math.max(y, r.y);
      if (dx > 0 && dy > 0) cost += dx * dy;
    }
    for (const b of bubbles) {
      if (x < b.x1 && x + w > b.x0 && y < b.y1 && y + h > b.y0) cost += 1000;
    }
    if (box && x < x1 && x + w > x0 && y < y1 && y + h > y0) cost += w * h;
    if (cost < score) {
      best = [x, y];
      score = cost;
    }
  }
  move(card, ...best);
}

function screenBox(element) {
  if (!element) return null;
  const r = element.getBoundingClientRect(), c = canvas.getBoundingClientRect();
  return { x0: r.left - c.left, y0: r.top - c.top, x1: r.right - c.left, y1: r.bottom - c.top };
}

function aboutBox(thread) {
  const id = thread.key;
  const bounds = anchorBox(id);
  if (bounds) return onScreen(bounds);
  const badge = canvas.querySelector(`.comment-badge[data-thread-key="${CSS.escape(id)}"]`);
  if (badge) return screenBox(badge);
  const box = objectBox(targetObject(doc, doc.levels[current].host, thread.target));
  return box && onScreen(box);
}

const resize = new ResizeObserver(() => {
  if (!canvas.clientWidth || !canvas.clientHeight) return;
  for (const card of cards.values()) move(card, card.offsetLeft, card.offsetTop);
});
resize.observe(canvas);

function makeCard(id, rootId) {
  const card = document.createElement("div");
  card.className = "comment-float";
  if (id !== null) {
    card.dataset.thread = rootId;
    card.dataset.threadKey = id;
  }
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "false");
  cards.set(id, card);
  stack.append(card);
  for (const type of ["dblclick", "wheel", "contextmenu"]) card.addEventListener(type, (e) => e.stopPropagation());
  card.addEventListener("pointermove", (e) => {
    e.stopPropagation();
    hideTip();
  });
  card.addEventListener("focusin", () => raise(id));
  card.addEventListener("keydown", (e) => {
    if (isSaveKey(e)) return;
    if (id !== null && e.key === "Delete") {
      const thread = shownThreads(doc?.levels[current]).find((t) => t.key === id);
      if (handleDeleteCommentKey(e, thread, card.querySelector(".comment-card"))) return;
    }
    e.stopPropagation();
    if (e.key !== "Escape") return;
    e.preventDefault();
    if (id === null) close(null);
    else canvas.focus({ preventScroll: true });
  });
  card.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    raise(id);
    const head = e.target.closest(".comment-card-top, .composer-head");
    if (card.classList.contains("sheet") || !head || e.button !== 0 || e.target.closest("button, input, textarea, a")) return;
    e.preventDefault();
    const x = e.clientX - card.offsetLeft, y = e.clientY - card.offsetTop;
    head.setPointerCapture(e.pointerId);
    const drag = (ev) => move(card, ev.clientX - x, ev.clientY - y);
    head.addEventListener("pointermove", drag);
    head.addEventListener("lostpointercapture", () => head.removeEventListener("pointermove", drag), { once: true });
  });
  return card;
}

function renderThread(thread, saved) {
  const id = thread.key;
  const existing = cards.get(id);
  const card = existing ?? makeCard(id, thread.root.id);
  const focused = card.contains(document.activeElement) ? document.activeElement : null;
  const key = focused?.closest(".comment-box")?.dataset.key;
  const scroll = existing ? card.scrollTop : saved.scroll;
  const selection = key ? [focused.selectionStart, focused.selectionEnd] : null;
  card.replaceChildren(threadCard(thread, { open: true, close: () => close(id), inlineDelete: true }));
  if (!existing) {
    setCommentCard(id, card);
    if (saved.left !== undefined) move(card, saved.left, saved.top);
    else place(card, aboutBox(thread));
  }
  if (existing) move(card, card.offsetLeft, card.offsetTop);
  card.scrollTop = scroll;
  if (key) {
    const field = card.querySelector(`[data-key="${CSS.escape(key)}"] textarea`);
    field?.focus({ preventScroll: true });
    field?.setSelectionRange(...selection);
  }
}

function openThread({ thread: rootId, threadKey, fromPanel, recordKey }) {
  const matches = shownThreads(doc?.levels[current]).filter((t) => t.root.id === rootId
    && (threadKey === undefined || t.key === threadKey));
  if (matches.length !== 1) return;
  const [thread] = matches;
  const id = thread.key;
  const existing = cards.has(id);
  if (!existing) {
    if (!positions.has(scope)) positions.set(scope, new Map());
    const saved = { file: thread.root.file, scroll: 0 };
    positions.get(scope).set(id, saved);
    renderThread(thread, saved);
  }
  raise(id);
  // Pick after the panel has selected the anchor. Keep B and X on the canvas.
  if (pickSketch(thread, recordKey)) canvas.focus({ preventScroll: true });
  else if (!existing && !fromPanel && !panelOpen()) cards.get(id).querySelector(".comment-reply-box textarea")?.focus({ preventScroll: true });
}

function openNew(about, object) {
  if (cards.has(null)) detach(null);
  const draft = newDraft(about, "float");
  composing = draft;
  const card = makeCard(null);
  const made = composerCard({
    draft,
    close: () => close(null),
    post: async (text) => {
      const done = await addComment(made.card, draft, text);
      if (!done) return false;
      if (cards.get(null) === card) close(null);
      openThread({ thread: done.id, threadKey: postedThreadKey(done) });
      return true;
    },
  });
  card.append(made.card);
  raise(null);
  const box = objectBox(object);
  place(card, screenBox(canvas.querySelector(".comment-draft")) ?? (box && onScreen(box)));
  made.focus();
}

// A different level suspends the visible cards. Re-entering it restores only threads
// still present in that file. Never keep old DOM callbacks bound to an earlier reading.
function refresh() {
  closeMenu();
  const next = levelKey();
  if (scope !== next) {
    const saved = positions.get(scope);
    for (const [id, card] of cards) {
      if (id !== null) {
        const state = saved.get(id);
        saved.delete(id);
        saved.set(id, { ...state, left: card.offsetLeft, top: card.offsetTop, scroll: card.scrollTop });
      }
      detach(id);
    }
    scope = next;
  }
  if (!doc) return positions.clear();
  const saved = positions.get(scope);
  if (!saved) return;
  const visible = new Map(shownThreads(doc.levels[current]).map((t) => [t.root, t]));
  const threads = new Map(threadsOf(doc.levels[current]).map((t) => [t.key, t]));
  for (const [id, state] of saved) {
    const thread = threads.get(id);
    if (!thread || thread.root.file !== state.file) {
      if (cards.has(id)) close(id, false);
      saved.delete(id);
      continue;
    }
    if (visible.has(thread.root)) renderThread(visible.get(thread.root), state);
    else if (cards.has(id)) detach(id);
  }
  if (!saved.size) positions.delete(scope);
  if (cards.size && !stack.querySelector("#comment-float")) raise([...cards.keys()].at(-1));
}

window.addEventListener("comment-compose", (e) => {
  if (panelOpen()) window.dispatchEvent(new CustomEvent("comment-compose-panel", { detail: e.detail }));
  else openNew(e.detail.about, e.detail.object);
});
window.addEventListener("comment-mark-clicked", (e) => openThread(e.detail));
window.addEventListener("viewer-level", refresh);
window.addEventListener("language-changed", refresh);
window.addEventListener("comments-changed", refresh);
document.addEventListener("keydown", (e) => {
  if (e.key !== "Delete" || !cards.size) return;
  const target = e.target instanceof Element ? e.target : null;
  if (target && target !== document.body && target !== canvas
      && (!canvas.contains(target) || target.closest(".canvas-toolbar, .sketch-toolbar, .comment-tool-hint, .comment-float"))) {
    return;
  }
  const front = stack.querySelector("#comment-float");
  if (!front?.dataset.threadKey) return;
  const thread = shownThreads(doc?.levels[current]).find((t) => t.key === front.dataset.threadKey);
  handleDeleteCommentKey(e, thread, front.querySelector(".comment-card"));
});
