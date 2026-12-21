import { m } from "../i18n.js";
// The local shell: the page served by the local program (apps/local) to a browser, on the machine the program runs on, or,
// over `ssh -L`, to a browser on another. It is the desktop viewer, for a machine where the desktop app cannot run: the shell
// of a machine's files (shells/machine.js), the files of the machine of the program behind it, here carried over HTTP. What
// differs from the desktop is only what a browser cannot do: the menus and dialogs are the page's own, not native; the
// core runs in the page as WebAssembly (the web shell's); and a file dropped on the page, which a browser gives without
// its path, is not opened. The settings are kept by the program, in a file of the user's own, not in the browser: its
// storage is of one address, and the program's address changes with every run.
//
// What is here is the transport: the program's API, at `api/...` of the page's own address, and a file of the machine read
// from `/f/<path>`, which the program serves below the folders it was told to allow; and the chooser of the machine's files,
// the folders the program lists, in the list dialog of the page (server-files.js).

import { localBytes, localIO, localJson } from "./local-response.js";
import { machineShell } from "./machine.js";
import { chooseOnServer } from "../server-files.js";
import { inform } from "../dialog.js";

const unavailable = () => m("The local viewer server is unreachable. Keep this tab open to retry or copy unsaved changes. If the server restarted, open its new URL.");
const localFetch = (url, options) => localIO(() => fetch(url, options), unavailable);

/**
 * The program's own API, as the page of the program may call it: with the header it asks of every request that does
 * anything (the key of the session goes with every request: local-key.js). `body` is sent as JSON, `bytes` as they are.
 */
async function api(path, { method = "GET", body, bytes } = {}) {
  const type = bytes !== undefined ? "application/octet-stream" : body !== undefined ? "application/json" : null;
  const response = await localFetch(new URL(path, location.href), {
    method: bytes !== undefined ? "POST" : method,
    cache: "no-store",
    credentials: "same-origin",
    headers: { "X-RNL": "1", ...(type ? { "Content-Type": type } : {}) },
    body: bytes !== undefined ? bytes : body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await localJson(response, unavailable);
  if (!response.ok) throw new Error(json?.error ?? `the program answered ${response.status} ${response.statusText}`);
  return json;
}

const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");
/** Where the program serves a file of the machine, by its absolute path. */
const address = (path) => new URL(`f${encodePath(path)}`, location.href).href;

/**
 * A file of the machine, as the program serves it (machine.js `Machine.file`): its bytes, or the status it answered and
 * why, 404 when the file is not there and 403 when it is not below an allowed folder.
 */
async function file(path, again) {
  const response = await localFetch(address(path), { cache: again ? "reload" : "no-store", credentials: "same-origin" });
  if (response.ok) {
    const real = response.headers.get("X-RNL-Path");
    return { bytes: await localBytes(response, unavailable), ...(real ? { path: decodeURIComponent(real) } : {}) };
  }
  const why = response.status === 404 || response.status === 403 ? (await localJson(response, unavailable))?.error ?? "" : "";
  return { status: response.status, why };
}

/** `text` as bytes in the encoding of the file of the machine at `path`, as Save writes it. */
async function encodeLike(path, text) {
  const response = await localFetch(new URL("api/encode-like", location.href), {
    method: "POST", cache: "no-store", credentials: "same-origin",
    headers: { "X-RNL": "1", "Content-Type": "application/json" }, body: JSON.stringify({ path, text }),
  });
  if (!response.ok) throw new Error(`the program answered ${response.status} ${response.statusText}`);
  return new Uint8Array(await localBytes(response, unavailable));
}

const shell = await machineShell({
  api,
  file,
  encodeLike,
  // (a browser's own chooser gives the files of the computer the browser is on, which the program cannot read: not offered)
  choose: (options) => chooseOnServer(api, { ...options, browser: null }),
});

// A browser gives a file dropped on the page without its path, which the desktop's rules need (Save writes a file where it
// is): the page says so, and opens nothing.
document.addEventListener("drop", (e) => {
  if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
  void inform({ title: m("Open"), paragraphs: [m("A browser does not tell the page where a dropped file is. Open it with File › Open.")] });
});

/** @type {import("../shell.js").Shell} */
export default shell;
