// A session view of the full viewer. The page retains its Document, view, panels and preferences.
import { canvasPath, canvasToolbar, paintCanvasPath, stopCanvasGestures } from "./canvas-tools.js";
import { command, isChecked, setCheck } from "./commands.js";
import { clearLevelComments, isCommentBusy } from "./comment-actions.js";
import { TRASH } from "./comment-card.js";
import { hasSketchDrafts, sketchState } from "./comment-sketch.js";
import { decide, inform, modal } from "./dialog.js";
import { m, setAttr, tr } from "./i18n.js";
import { showMenuBar } from "./menubar.js";
import { shell } from "./shell.js";
import { current, doc } from "./state.js";
import { $, svgElement } from "./util.js";

const COMMENT_BUBBLE = "M3 2.5h10a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 13 11.5H7l-3.5 2.5v-2.5H3A1.5 1.5 0 0 1 1.5 10V4A1.5 1.5 0 0 1 3 2.5z";
const MARK_TOOLS = [
  ["comment-rectangle", () => m("Rectangle"), "R", "M2.5 4h11v8h-11z"],
  ["comment-arrow", () => m("Arrow"), "A", "M3 13L13 3M7.5 3H13v5.5"],
  ["comment-point", () => m("Point"), "P", null],
];
const ALL_COMMENT_TOOLS = new Set(["comment-pen", "comment-eraser", ...MARK_TOOLS.map(([id]) => id)]);
const toolLabel = (label, key) => m`${label} (${key})`;

function toolIcon(drawing) {
  const icon = svgElement("svg", { viewBox: "0 0 16 16", "aria-hidden": "true" });
  const stroke = { fill: "none", stroke: "currentColor", "stroke-width": 1.5, "stroke-linecap": "round", "stroke-linejoin": "round" };
  if (drawing) {
    icon.append(svgElement("path", { d: drawing, ...stroke }));
  } else {
    icon.append(svgElement("circle", { cx: 8, cy: 8, r: 4.5, ...stroke }));
    icon.append(svgElement("circle", { cx: 8, cy: 8, r: 1.8, fill: "currentColor" }));
  }
  return icon;
}

let toolbar;
let crumbs;
let menuWasShown = false;

export const isMinimal = () => $("app").classList.contains("minimal");

function paintPath() {
  if (isMinimal()) paintCanvasPath(crumbs, { showRoot: true });
}

function addControls() {
  crumbs = canvasPath("minimal");
  const extra = [];
  if (shell.panel) {
    extra.push(
      ["comment-pen", m("Sketch pen (B)"), "M11.6 2.4a1.4 1.4 0 0 1 2 2L5.5 12.5 2.5 13.5l1-3z M9.8 4.2l2 2", () => command("comment-pen")],
    );
  } else {
    if (shell.solve) {
      extra.push(["solve", m("Solve (F9)"), "M9 1 3 9h4l-1 6 7-9H9z", () => command("solve")]);
    }
    extra.push(["full", m("Full Viewer"), "M2 3h12v10H2zM6 3v10M2 6h12", () => command("toggle-minimal")]);
  }
  toolbar = canvasToolbar("minimal", { persistBackground: true, extra });
  if (shell.panel) {
    const wrap = document.createElement("div");
    wrap.className = "minimal-comment-wrap";
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.id = "minimal-comment-tools";
    setAttr(trigger, "title", m("Draw a mark for a new comment"));
    setAttr(trigger, "aria-label", m("Draw a mark for a new comment"));
    trigger.setAttribute("aria-haspopup", "true");
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-controls", "minimal-comment-flyout");
    trigger.setAttribute("aria-pressed", "false");
    trigger.append(toolIcon(COMMENT_BUBBLE));

    const flyout = document.createElement("div");
    flyout.id = "minimal-comment-flyout";
    flyout.className = "minimal-comment-flyout";
    flyout.setAttribute("role", "group");
    flyout.hidden = true;
    setAttr(flyout, "aria-label", m("Draw a mark for a new comment"));

    const closeFlyout = () => {
      if (flyout.hidden) return;
      flyout.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
    };

    const markButtons = MARK_TOOLS.map(([id, label, key, drawing]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.id = `minimal-${id}`;
      const text = toolLabel(label(), key);
      setAttr(button, "title", text);
      setAttr(button, "aria-label", text);
      button.setAttribute("aria-pressed", "false");
      button.append(toolIcon(drawing));
      button.addEventListener("click", () => {
        closeFlyout();
        command(id);
        $("canvas").focus({ preventScroll: true });
      });
      flyout.append(button);
      return [id, button];
    });

    const sep = document.createElement("span");
    sep.className = "minimal-comment-sep";
    sep.setAttribute("aria-hidden", "true");
    const clearButton = document.createElement("button");
    clearButton.type = "button";
    clearButton.id = "minimal-comment-clear";
    clearButton.className = "minimal-comment-clear";
    setAttr(clearButton, "title", m("Delete all comments"));
    setAttr(clearButton, "aria-label", m("Delete all comments"));
    clearButton.innerHTML = TRASH;
    clearButton.disabled = true;
    clearButton.addEventListener("click", async () => {
      closeFlyout();
      const count = (doc?.levels[current]?.comments ?? []).filter((c) => c.id !== null).length;
      if (!count) return;
      if (hasSketchDrafts() || sketchState().saving) {
        await inform({ title: m("Delete all comments"), paragraphs: [m("Finish or cancel the sketch draft before deleting comments.")] });
        return;
      }
      if (isCommentBusy()) {
        await inform({ title: m("Delete all comments"), paragraphs: [m("Another comment change is in progress. Try again in a moment.")] });
        return;
      }
      const answer = await decide({
        title: m("Delete all comments"),
        paragraphs: [count === 1
          ? m("Delete 1 comment on this level? Its record is taken out of the file.")
          : m`Delete all ${count} comments on this level? Their records are taken out of the file.`],
        action: tr("Delete all"),
      });
      if (answer !== "Delete all") return;
      try {
        await clearLevelComments({ person: true });
      } catch (error) {
        await inform({ title: m("Delete all comments"), paragraphs: [error?.message || String(error)] });
      } finally {
        $("canvas").focus({ preventScroll: true });
      }
    });
    flyout.append(sep, clearButton);

    const syncMarkButtons = () => {
      for (const [id, button] of markButtons) {
        button.disabled = !doc;
        button.setAttribute("aria-pressed", String(isChecked(id)));
      }
      clearButton.disabled = !(doc?.levels[current]?.comments?.some((c) => c.id !== null));
    };

    trigger.addEventListener("click", () => {
      if (!doc) return;
      const opening = flyout.hidden;
      flyout.hidden = !opening;
      trigger.setAttribute("aria-expanded", String(opening));
      if (opening) {
        toolbar.dispatchEvent(new CustomEvent("panel-popover-open", { detail: { source: "comment" } }));
        syncMarkButtons();
      }
    });
    toolbar.addEventListener("panel-popover-open", (event) => {
      if (event.detail?.source !== "comment") closeFlyout();
    });

    document.addEventListener("pointerdown", (event) => {
      if (!flyout.hidden && !wrap.contains(event.target)) closeFlyout();
    }, true);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !flyout.hidden && !modal()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeFlyout();
        trigger.focus({ preventScroll: true });
      }
    }, true);

    wrap.append(trigger, flyout);
    stopCanvasGestures(wrap, flyout);
    toolbar.append(wrap);

    const pen = toolbar.querySelector("#minimal-comment-pen");
    const syncTools = (event) => {
      if (pen) {
        pen.disabled = !doc;
        pen.setAttribute("aria-pressed", String(isChecked("comment-pen")));
      }
      trigger.disabled = !doc;
      trigger.setAttribute("aria-pressed", String(MARK_TOOLS.some(([id]) => isChecked(id))));
      syncMarkButtons();
      if (!doc || event?.type === "viewer-level"
        || (event?.type === "command-check" && ALL_COMMENT_TOOLS.has(event.detail?.id))) {
        const hadFocus = !flyout.hidden && flyout.contains(document.activeElement);
        closeFlyout();
        if (hadFocus && doc) $("canvas").focus({ preventScroll: true });
      }
    };
    window.addEventListener("command-check", syncTools);
    window.addEventListener("comments-changed", syncTools);
    window.addEventListener("document-shown", syncTools);
    window.addEventListener("viewer-level", syncTools);
    syncTools();
    shell.mountPanelControls?.(toolbar);
  }
  $("canvas").append(crumbs, toolbar);
  window.addEventListener("viewer-level", paintPath);
}

export function setMinimal(on) {
  if (!on && shell?.panel) return;
  if (on === isMinimal()) return;
  if (on && !toolbar) addControls();
  const focused = document.activeElement;
  $("app").classList.toggle("minimal", on);
  document.body.classList.toggle("viewer-minimal", on);
  toolbar.hidden = !on;
  if (on) {
    menuWasShown = !$("menubar").hidden;
    if (menuWasShown) showMenuBar(false);
    paintPath();
  } else {
    crumbs.hidden = true;
    if (menuWasShown) showMenuBar(true);
  }
  // Keep keys working if the focused control was in a part of the interface just hidden.
  if (focused !== document.body && !focused?.getClientRects().length) $("canvas").focus({ preventScroll: true });
  shell.setMinimal?.(on);
  setCheck("toggle-minimal", on);
  window.dispatchEvent(new Event("viewer-minimal"));
}
