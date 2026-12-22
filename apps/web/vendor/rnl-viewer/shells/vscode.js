// The VS Code shell: the page in a webview of the VS Code extension (apps/vscode), an editor of VS Code that shows a
// netlist of the workspace. It is the shell of a machine's files (shells/machine.js), the desktop viewer: the files are
// those of the machine the extension's host runs on (this computer, or a remote one, WSL or a container, as VS Code
// reaches it), which the host reads for the page with Node's file system, under the local program's rules
// (crates/rnl-viewer-serve). The page asks the host with messages (`postMessage`), each with an id that its answer
// has too; bytes go as an ArrayBuffer. The host answers the routes of the local program's API, and reads a file of the
// machine by its path, as the page names it (`/C:/x/y` on Windows, the path itself elsewhere).
//
// What differs from the desktop is what a webview cannot do, or VS Code does itself: the menus and dialogs are the
// page's own, but for the choosers of files, which are VS Code's; the core and the solver run in the page as
// WebAssembly, started from blobs (worker-sources.js); the interface is in the language VS Code is shown in, until the
// user chooses another.

import { machineShell } from "./machine.js";
import { useHostDrop } from "./web.js";
import { fileText, hasBuffer, textOf } from "../edits.js";
import { doc } from "../state.js";

const vscode = acquireVsCodeApi();

// the calls the host has not answered, by id: { resolve, reject }
const waiting = new Map();
let lastId = 0;
let documentVersion = 0;
let command = null;
let agentAnswer = null;
let generation = null;

window.addEventListener("message", (event) => {
  const answer = event.data;
  if (!answer || answer.rnl !== 1) return;
  if (answer.command === "toggle-minimal") { command?.(answer.command); return; }
  if (answer.kind === "prepare-save" && answer.generation === generation) {
    const reply = { rnl: 1, kind: "save-prepared", saveId: answer.saveId, generation };
    void import("../editor.js").then(({ prepareSaveFromHost }) => {
      // Check after the import, immediately before the editor captures dependencies.
      // A reply without files asks the host to report its localized retry message.
      if (!sentEdits || answer.revision !== sentEdits.revision || sentDocument !== doc) return;
      return prepareSaveFromHost(answer.entry, answer.files, { saveAs: answer.saveAs });
    }).then((files) => vscode.postMessage({ ...reply, files }))
      .catch((error) => vscode.postMessage({ ...reply, error: String(error?.message ?? error) }));
    return;
  }
  if (typeof answer.agentId === "number") {
    if (!agentAnswer || answer.generation !== generation) return;
    const reply = { rnl: 1, agentId: answer.agentId, generation };
    vscode.postMessage({ ...reply, kind: "agent-accepted" });
    void agentAnswer(answer.request).then((value) => {
      vscode.postMessage({ ...reply, kind: "agent-answer", answer: value });
    }).catch(() => {
      vscode.postMessage({ ...reply, kind: "agent-answer", answer: { ok: false, reason: "failed", message: "The viewer could not answer the command." } });
    });
    return;
  }
  if (typeof answer.id !== "number") return;
  const call = waiting.get(answer.id);
  if (!call) return;
  waiting.delete(answer.id);
  if (typeof answer.error === "string") call.reject(new Error(answer.error));
  else call.resolve(answer.value);
});

/** Ask the host: `kind` and what it takes; resolves to what it answers, rejects with the error it says. */
function ask(kind, request) {
  return new Promise((resolve, reject) => {
    const id = ++lastId;
    waiting.set(id, { resolve, reject });
    vscode.postMessage({ rnl: 1, id, kind, ...request });
  });
}

/** The bytes of a message, as an ArrayBuffer of their own. */
const buffer = (bytes) => (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer);

/** The program's API, as the host answers it (machine.js `Machine.api`). */
const api = (route, { method = "GET", body, bytes } = {}) =>
  ask("api", { route, documentVersion, method: bytes !== undefined ? "POST" : method,
    ...(body !== undefined ? { body } : {}), ...(bytes !== undefined ? { bytes: buffer(bytes) } : {}) });

const folderOf = (path) => path.slice(0, path.lastIndexOf("/")) || "/";
const DROP_TYPES = ["application/vnd.code.uri-list", "text/uri-list"];
const browse = (url) => ask("browse", { url });

document.addEventListener("click", (event) => {
  if (event.defaultPrevented) return;
  const anchor = event.target?.closest?.("a[href]");
  if (!anchor || !/^https?:/.test(anchor.href) || anchor.origin === new URL(document.baseURI).origin) return;
  event.preventDefault();
  void browse(anchor.href).catch(async (error) => {
    const [{ inform }, { m }] = await Promise.all([import("../dialog.js"), import("../i18n.js")]);
    await inform({ title: m("Open"), paragraphs: [m`The page could not be opened: ${error.message || error}.`, anchor.href] });
  });
});

/** @type {import("../shell.js").Shell} */
const machine = await machineShell({
  api,
  file: (path, again) => ask("file", { path, again: again === true }),
  newWindow: (session, file) => ask("new-window", { session: JSON.stringify(session), ...(file === undefined ? {} : { file }) }),
  async initialSession() {
    const data = await ask("initial-session");
    return data ? JSON.parse(data) : null;
  },
  onOpen(open) {
    useHostDrop({
      hasFiles: (transfer) => DROP_TYPES.some((type) => [...transfer.types].includes(type)),
      async open(transfer) {
        // The drag data is available only during this event.
        const list = DROP_TYPES.map((type) => transfer.getData(type)).find(Boolean);
        const [{ inform }, { m }] = await Promise.all([import("../dialog.js"), import("../i18n.js")]);
        try {
          const path = list ? await ask("drop", { list }) : null;
          if (path) await open(path);
          else await inform({ title: m("Open"), paragraphs: [m("VS Code did not provide the path of the dropped file. Use File › Open File instead.")] });
        } catch (error) {
          await inform({ title: m("Open"), paragraphs: [m`The dropped files could not be read: ${error.message || error}`] });
        }
      },
    });
  },
  encodeLike: async (path, text) => new Uint8Array(await ask("encode-like", { path, text })),
  chooseAgent: (path, { kind, purpose }, overwrite) => ask("choose-agent", { path, dialog: kind, purpose, overwrite }),
  // VS Code's own dialogs, which start in `start` and say where the user chose
  async choose({ kind, start, name, title, action, purpose, remember }) {
    // Translate Message objects before postMessage loses their prototype.
    const chosen = await ask("choose", {
      dialog: kind, start, purpose, name: name ?? null,
      title: title == null ? null : String(title),
      action: action == null ? null : String(action),
    });
    if (!chosen) return null;
    remember(kind === "folder" ? chosen.path : folderOf(chosen.path));
    return chosen;
  },
});

let sentEdits = null;
let sentDocument = null;
/** @type {import("../shell.js").Shell} */
export default {
  ...machine,
  readClipboard: () => ask("clipboard"),
  browse,
  updatePageOnly: true,
  onCommand(handler) { command = handler; },
  onAgentControl(answer) {
    agentAnswer = answer;
    generation = crypto.randomUUID();
    vscode.postMessage({ rnl: 1, kind: "agent-ready", generation });
    window.addEventListener("pagehide", () => vscode.postMessage({ rnl: 1, kind: "agent-closed", generation }), { once: true });
  },
  syncEdits(entry, files, copy = null) {
    // An undo can look clean to the page while a native save has already changed the disk baseline.
    // Keep the current text (including its original line endings) until the page catches up.
    const restored = [];
    if (entry && !copy && sentEdits?.entry === entry) {
      const dirty = new Set(files.map((file) => file.path));
      for (const { path, name, read, text } of sentEdits.files) {
        if (dirty.has(path) || !hasBuffer(path)) continue;
        // One acknowledgement may make the draft clean while a later save is still pending.
        const current = fileText(path);
        if (textOf(path) === read || (sentEdits.version < documentVersion && current === text)) {
          restored.push({ path, name, text: current });
        }
      }
      for (const file of sentEdits.restored) {
        if (!dirty.has(file.path) && hasBuffer(file.path) && fileText(file.path) === file.text) restored.push(file);
      }
    }
    if (sentDocument === doc && sentEdits?.version === documentVersion && sentEdits.entry === entry && sentEdits.files.length === files.length
      && sentEdits.copy?.text === copy?.text && sentEdits.copy?.editedIncludes === copy?.editedIncludes
      && sentEdits.restored.length === restored.length
      && restored.every((file, i) => file.path === sentEdits.restored[i].path && file.text === sentEdits.restored[i].text)
      && files.every((file, i) => {
        const old = sentEdits.files[i];
        return file.path === old.path && file.text === old.text && file.read === old.read;
      })) return;
    // documentVersion counts acknowledgements. Edits (including an undo) can
    // change the dependency texts many times between two acknowledgements.
    sentDocument = doc;
    sentEdits = { entry, files, copy, restored, version: documentVersion, revision: crypto.randomUUID() };
    vscode.postMessage({ rnl: 1, kind: "edits", ...sentEdits });
  },
  async fileChanges(since) {
    const before = sentEdits;
    const result = await machine.fileChanges(since);
    const updates = result.documentUpdates;
    // An undo without a native save needs no further copies in later edit messages.
    if (before?.restored.length && before === sentEdits && result.documentIdle) before.restored = [];
    if (!updates?.length) return result;
    const [editor, { modal }, { isLoading }] = await Promise.all([
      import("../editor.js"), import("../dialog.js"), import("../open.js"),
    ]);
    for (const update of updates) {
      if (update.version <= documentVersion) continue;
      // Check after all imports so opening a file cannot slip between the check and revert.
      if (update.revert && (modal() || isLoading())) break;
      documentVersion = update.version;
      if (update.revert) {
        sentEdits = null;
        await editor.revertFromHost();
      } else {
        // If the editor adopts a prepared header, the matching draft now has that header too.
        // Keep the resulting undo available while a later save still awaits acknowledgement.
        const main = update.saved.find((file) => file.before !== undefined);
        if (main && sentEdits?.entry === update.entry) {
          const adopted = (file) => file.path === main.path && file.text === main.before ? { ...file, text: main.text } : file;
          sentEdits = { ...sentEdits, files: sentEdits.files.map(adopted), restored: sentEdits.restored.map(adopted) };
        }
        await editor.savedFromHost(update.entry, update.saved);
      }
    }
    return result;
  },
};
