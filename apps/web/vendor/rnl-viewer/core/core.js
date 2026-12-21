// The core as WebAssembly: the module the binding builds (rnl_runtime_wasm.wasm), behind one call
// that takes a request and returns the Document, or its outline, for a write the netlist written
// and its Document,
// for a replace-records request the file of a level with the level's records replaced, for a comment
// change the file with its comments changed, for a comment-file request a new comment file, for a catalog
// request the catalog of the packages the core has, or for a drawings request the drawings of
// objects an earlier build kept. The call is synchronous, so
// the web viewer runs it in a Worker (worker.js); the tests run it in Node.

/**
 * What to build: the workspace and how. Fields the core does not know are ignored.
 *
 * @typedef {object} Request
 * @property {import('./core.js').OverlayOptions} [overlays] Optional usage/current SVG inspection overlays.
 * @property {string[]} [pool] Explicit temporary files searched before package directories.
 * @property {boolean} [auto_include] Resolve unique undefined subcircuits through the viewer library index.
 * @property {string} [library_prefix] Internal namespace prefix for indexed pool paths.
 * @property {Record<string, string>} [library_edits] Applied library text overrides in canonical paths.
 * @property {string} entry The path of the file to open, as the frontend names it, such as `/w/top.sp`.
 * @property {Record<string, string>} [files] The texts of the workspace by path, the entry's among them.
 * @property {string[]} [package_dirs] The directories, among the paths of `files`, whose packages are
 *   found by name, in order, after `pool`: in each, `NAME.rnl` first.
 * @property {string[]} [search_paths] The directories, among the paths of `files`, searched in order for a
 *   bare include name not beside the file that includes it, after `pool`: `DIR/NAME` in each.
 * @property {"spice" | "spectre" | "rnl" | "text"} [dialect] The format of the entry, instead of guessing it from the entry.
 * @property {Record<string, string>} [formats] The format set for files, by path as in `files`: only
 *   those the user set. A file not among them is read by its own suffix and first lines; an unknown
 *   name fails the build. The library index reads its files with them too.
 * @property {boolean} [std] Use the standard package at the root; true when not given.
 * @property {string} [std_version] The version of the standard package at the root, whatever the
 *   files' language version, such as "0.2"; by the language version when not given.
 * @property {boolean} [svg] Write each level's SVG; true when not given.
 * @property {boolean} [primitives] Give each level's primitives; false when not given.
 * @property {boolean} [status] Give each level its solve status, `solve`, what a frontend decides
 *   from whether to solve it: "fixed", "unsolved", "solved" or "stale"; false when not given.
 * @property {{ name: string, entry: string, definition: string, symbol?: string }[]} [bindings] The
 *   names the instances of the build's own files name, bound to subcircuits of other files, read for
 *   their ports alone: a library read in place. Instances that name `name` take the ports of
 *   `definition` as the file `entry` defines it, and give `Child.bound`; a binding comes before a
 *   definition of the same name, and Auto Include does not look for it. Empty when not given.
 * @property {string[]} [leaves] The subcircuit names meant to stay outside a library read in place:
 *   an instance of one that no file defines is drawn as a box, with no hint of a missing include.
 *   Empty when not given.
 * @property {boolean} [lazy_unplaced] Leave the drawings of the objects without a position,
 *   `Level.unplaced[].svg` and `primitives`, out of the Document and keep them to give on request
 *   (`drawings`), until the next build that asks for it; false, the Document carrying them, when
 *   not given.
 * @property {{ drawing?: boolean, host?: boolean, model?: boolean }} [parts] The parts of the
 *   editor interface's snapshot to give: with them, the answer is a snapshot (snapshot.d.ts), with
 *   the Document as its `drawing` unless `drawing` is false.
 * @property {boolean} [outline] Give the outline of the entry instead of its Document: what reading
 *   its files gives before any RNL is interpreted (`Outline` of document.d.ts). The fields that say
 *   how to draw are ignored; false when not given.
 * @property {string} [file] Read only this file of the document, as the document names it
 *   (`SourceFile.path`, `OutlineFile.path`), in the context of the entry, and give its reading
 *   (`FileResult` of document.d.ts) instead of the Document.
 * @property {string} [symbols] Give the symbols the subcircuits of this file give themselves, as the
 *   document names it (`FileSymbols` of document.d.ts), instead of a Document. The fields that say
 *   how to draw are ignored.
 */

/**
 * What to write: an edit transaction's ops into its netlist, and how to build what was written.
 * The netlist is the entry; the other fields are a Request's.
 *
 * @typedef {object} WriteRequest
 * @property {import('./core.js').OverlayOptions} [overlays] Inspection SVG export options.
 * @property {{ language_version?: string, dialect: "spice" | "spectre", netlist: string, author: string, ops: object[], file?: string }} write
 *   The netlist, without RNL records, its dialect, the author of the records, the ops as the
 *   editor interface draft writes them, and the name the netlist is saved under when it is known,
 *   such as `top.net`: a Spectre netlist that is not a `.scs` file is read in the SPICE mode up to
 *   its `simulator lang=spectre`. `language_version` can only be "0.4", which is also
 *   written when it is left out. Ops follow the public `Op` declaration,
 *   including RNL 0.4 pin identities and fixed text direction.
 * @property {Record<string, string>} [files] Further files, such as packages.
 * @property {string[]} [package_dirs]
 * @property {string[]} [search_paths]
 * @property {boolean} [std]
 * @property {string} [std_version]
 * @property {boolean} [svg]
 * @property {boolean} [primitives]
 * @property {boolean} [status]
 */

/**
 * What to replace: the records of one level of a netlist that has records already, in the file that
 * holds the level. The netlist is read from `entry` among `files`, as a build reads it.
 *
 * @typedef {object} ReplaceRecordsRequest
 * @property {{ level: string, records: string }} replace_records `level`: the title of the level, a
 *   subcircuit name or, for a file level, the name of its file. `records`: the new records, RNL
 *   source without comment markers, one or more `@RNL(...) {...}`, the level's whole new drawing.
 * @property {string} entry The path of the main file of the netlist, as the frontend names it.
 * @property {Record<string, string>} [files] The texts of the workspace by path, the entry's among them.
 * @property {string[]} [pool] Explicit temporary files searched before package directories.
 * @property {string[]} [package_dirs]
 * @property {string[]} [search_paths]
 * @property {"spice" | "spectre"} [dialect] The format of the entry, instead of guessing it.
 * @property {Record<string, string>} [formats]
 * @property {boolean} [std]
 * @property {string} [std_version]
 */

/**
 * A change to the comment records (2.10) of a file, at the user's request: a new comment at the end of
 * a level, a reply, `status` set, new words, or the comment taken out with its whole thread of replies.
 *
 * @typedef {{ op: "add-comment", level?: string, scope?: string, anchor?: string, layer?: string, text?: string, by?: string, marks?: string[], marks_at?: "anchor" | "scene" }
 *   | { op: "update-comment", id: string, layer?: string, text?: string, marks?: string[], marks_at?: "anchor" | "scene" }
 *   | { op: "reply", to: string, text: string, by?: string }
 *   | { op: "set-status", id: string, status: "open" | "resolved" }
 *   | { op: "edit-text", id: string, text: string }
 *   | { op: "delete-comment", id: string }} CommentOp
 */

/**
 * What to change: the comments of the file at `entry`, read among `files` as a build reads it. The
 * module has no system time and no randomness, so the caller gives both.
 *
 * @typedef {object} EditCommentsRequest
 * @property {CommentOp} edit_comments The change.
 * @property {{ seconds: number, seed: number }} stamp `seconds`: the time of the change, in whole
 *   seconds since 1970-01-01 UTC, written to the minute as `time=` or `modified=`; `seed`: a whole
 *   number a new `id` is drawn from.
 * @property {string} entry The path of the file whose comments change, as the frontend names it.
 * @property {Record<string, string>} [files] The texts of the workspace by path, the entry's among them.
 * @property {string[]} [pool]
 * @property {string[]} [package_dirs]
 * @property {string[]} [search_paths]
 * @property {"spice" | "spectre"} [dialect]
 * @property {Record<string, string>} [formats]
 * @property {boolean} [std]
 * @property {string} [std_version]
 */

/**
 * The file a comment change changed: its path as the workspace names it, normalized, its new text, in
 * which only the comment records named changed, and the `id` of the comment written or changed.
 *
 * @typedef {object} Commented
 * @property {string} path
 * @property {string} text
 * @property {string} id
 * @property {number} replies The replies taken out with a comment deleted, its whole thread; 0 for every other change.
 */

/**
 * What to list: the catalog of the packages the core has, those of `package_dirs` among `files`
 * and the bundled ones, the standard series (catalog.d.ts).
 *
 * @typedef {object} CatalogRequest
 * @property {{ packages?: string[], all_versions?: boolean }} catalog `packages`: only the packages
 *   of these names, every package when not given; `all_versions`: every version of each package,
 *   not only the newest.
 * @property {Record<string, string>} [files] The frontend's files, among them its packages.
 * @property {string[]} [package_dirs] The directories, among the paths of `files`, whose packages
 *   are listed.
 * @property {boolean} [std] Read each package with the standard package of its language version;
 *   true when not given.
 * @property {string} [std_version]
 */

/**
 * What to draw: the objects at `items` of `levels[level].unplaced` of the Document that the last
 * build with `lazy_unplaced` gave, which the core kept the drawings of.
 *
 * @typedef {object} DrawingsRequest
 * @property {{ level: number, items: number[], names?: string[] }} drawings `names`, when given, are
 *   the objects' names as the Document lists them, which the core checks, so that a request about
 *   a Document that was built again is refused, not answered with other objects.
 */

/**
 * What to list: the formats a file can be read with, and the format each file of `detect`, by path
 * and text, has when none is set for it.
 *
 * @typedef {object} FormatsRequest
 * @property {{ detect?: Record<string, string> }} formats
 */

/**
 * The file a replace-records request replaced the records of a level in.
 *
 * @typedef {object} Replaced
 * @property {string} path The path of the file that holds the level, as the workspace names it.
 * @property {string} text Its new text: the level's records are the records given, and every other
 *   byte of the file is as it was, line endings included. No other file changes.
 * @property {number} removed How many records of the level were taken out.
 * @property {number} added How many records were put in.
 */

/**
 * The core, loaded.
 *
 * @typedef {object} Core
 * @property {(request: Request | string) => object} build Build the Document of a request, given as
 *   an object or as the JSON text `requestText` makes of one. Throws an Error with the core's message
 *   when there is none, such as when the entry is not among the files.
 * @property {(request: Request | string) => object} snapshot Build the snapshot of a request with
 *   `parts`, as build builds the Document.
 * @property {(request: Request | string) => object} outline The outline of a request's entry, with no
 *   RNL interpreted (`Outline` of document.d.ts). A request given as text must ask for `outline`
 *   itself.
 * @property {(request: Request | string) => object} buildFile The reading of the request's `file`, one
 *   file of the document, in the context of its entry (`FileResult` of document.d.ts).
 * @property {(request: Request | string) => object} symbols The symbols the subcircuits of the
 *   request's `symbols`, a file of the document, give themselves (`FileSymbols` of document.d.ts).
 * @property {(request: WriteRequest | string) => { text: string, document: object }} write Write the
 *   ops of a request into its netlist, and build what was written. Throws an Error with the core's
 *   message when an op cannot be written, with code, diagnosticName and diagnostics added
 *   to that Error; respond keeps the error string and adds code, name and diagnostics.
 * @property {(request: Request) => string} prepareSave The entry text for an explicit save (16.3).
 * @property {(request: ReplaceRecordsRequest | string) => Replaced} replaceRecords Replace the records
 *   of a level of a netlist that has records already, in the file that holds the level, and give that
 *   file's new text. Throws an Error when it refuses, with a message that begins with the kind of
 *   the refusal, such as `RNL8405 writeback-replace-region-encrypted: ...`: the level is not found, or
 *   not one, has no place for a record (in a region written to be encrypted), or the records given
 *   do not read (the netlist is read again with them, and no error may lie in their lines).
 * @property {(request: Request, filter?: object) => object[]} commentSummary Read spatial context without raw point arrays.
 * @property {(request: Request, options?: object) => object[]} commentSvg Draw comment overlays, optionally cropped.
 * @property {(request: EditCommentsRequest | string) => Commented} editComments Make one change to the
 *   comments of a file and give its new text. Throws an Error when it refuses, with a message that
 *   begins with the kind of the refusal, such as `RNL8412 writeback-comment-not-found: ...`, and with
 *   code and diagnosticName added to that Error.
 * @property {(source: string, dialect: "spice" | "spectre") => string} commentFile The text of a new
 *   comment file: a title, the include of the netlist `source`, a path from the comment file, and the
 *   header record. Throws as editComments does.
 * @property {(request: CatalogRequest | string) => object} catalog List the symbols, definitions and
 *   sets of the packages the core has, as a catalog request asks.
 * @property {(request: DrawingsRequest | string) => object[]} drawings The drawings of the objects a
 *   request names, `{ svg?, primitives? }` each, in order (`UnplacedDrawing` of document.d.ts).
 *   Throws an Error with the core's message when no build kept drawings, when an object is not
 *   there, or when `names` are not those of that build.
 * @property {(request: {library: {reload?: boolean, refresh?: string[]}, pool: string[], files: Record<string, string>, formats?: Record<string, string>} | string) => string[]} library Update the viewer library index, reading its files with the formats set for them; returns read errors.
 * @property {(request: FormatsRequest | string) => { list: object[], detected: Record<string, string> }} formats
 *   The formats a file can be read with, and the format each file of `detect` has when none is set.
 * @property {() => Record<string, string>} bundled The bundled packages a frontend lists among its
 *   built-in ones, by path with their texts: all the core has but those of a draft series.
 * @property {(paths: string[]) => { files: string[], truncated: string[], limit: number }} folders The files of folders
 *   as a browser gives them (each path's first part the folder included, or a file given alone) that the Library lists,
 *   as every viewer lists a folder included; the folders that had more files than are listed, by name; and how many
 *   files a folder brings in at most.
 * @property {(dir: string, paths: string[], subfolders?: boolean) => { dirs: string[], files: string[], truncated: boolean }} pathListing
 *   What a PATH folder lists, from the paths of what is below it as a host gives them (`/`-separated, relative to
 *   `dir`, a folder's ending in `/`), as every viewer lists one: the folders lookup searches, in order; the packages and
 *   netlists in them, sorted; and whether it had more sub-folders than are listed.
 * @property {(request: Request | WriteRequest | ReplaceRecordsRequest | EditCommentsRequest | CatalogRequest | DrawingsRequest | string) => object} respond
 *   The core's answer as it gives it: `{ document }`, `{ outline }`, `{ file }`, `{ symbols }`, `{ snapshot }`, `{ written }`, `{ replaced }`,
 *   `{ commented }`, `{ comment_file }`,
 *   `{ catalog }`, `{ drawings }`, `{ library }`, `{ formats }`, `{ bundled }`, `{ folders }`, `{ path_listing }` or `{ error }`. Throws only when the core stops.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();
/** What a request asks for, by the part of the answer that gives it. */
const ASKS = {
  document: "a build without parts",
  snapshot: "a build with parts",
  outline: "an outline request",
  file: "a request for one file",
  symbols: "a symbols request",
  written: "a write",
  prepared: "a prepare-save request",
  replaced: "a replace-records request",
  comment_summary: "a comment summary",
  comment_svg: "a comment drawing",
  commented: "a comment change",
  comment_file: "a comment-file request",
  catalog: "a catalog request",
  drawings: "a drawings request",
  library: "a library update",
  formats: "a formats request",
  bundled: "a bundled request",
  folders: "a folders request",
  path_listing: "a PATH-listing request",
};
const REPLACEMENT = String.fromCharCode(0xfffd);

/**
 * A request as the JSON text the core reads: what JSON.stringify makes of it, so that functions
 * are left out and a Proxy is read through. A lone surrogate, which JSON.stringify writes as an
 * escape the core refuses, becomes U+FFFD, as TextEncoder makes it.
 *
 * @param {Request} request
 * @returns {string}
 */
export function requestText(request) {
  // escapes are read one at a time, so that an escaped backslash is not taken for the start of one
  const escape = /\\(?:u(d[89a-f][0-9a-f]{2})|[^])/g;
  return (JSON.stringify(request) ?? "null").replace(escape, (e, lone) => (lone ? REPLACEMENT : e));
}

/**
 * How large a file the core reads may be, in bytes, as the core's `MOST_FILE_BYTES` (1.6). A request
 * is copied several times while the core reads it, so one with a larger file would run the module
 * out of memory.
 */
const MOST_FILE_BYTES = 256 * 1024 * 1024;

/**
 * The path of a file of `request` larger than the core reads, if it has one. A text's UTF-16 length
 * is at most its length in UTF-8, the core's measure, so a text longer than the limit is too large.
 *
 * @param {Request} request
 * @returns {string | undefined}
 */
function tooLarge(request) {
  const files = request?.files;
  if (files === null || typeof files !== "object") return undefined;
  for (const [path, text] of Object.entries(files)) {
    if (typeof text === "string" && text.length > MOST_FILE_BYTES) return path;
  }
  return undefined;
}

/**
 * Load the core.
 *
 * @param {string | URL | Response | BufferSource | WebAssembly.Module} wasm The module: where it is,
 *   the response that fetched it, its bytes, or the module compiled.
 * @returns {Promise<Core>}
 */
export async function loadCore(wasm) {
  const module = await compile(wasm);
  let instance = await WebAssembly.instantiate(module, {});

  /**
   * After a trap the instance must not answer again: make a new one. A page's main thread may refuse
   * to make one synchronously; it is then made asynchronously, and builds fail until it is there.
   */
  function restart() {
    try {
      instance = new WebAssembly.Instance(module, {});
    } catch {
      instance = null;
      WebAssembly.instantiate(module, {}).then((i) => (instance = i));
    }
  }

  function respond(request) {
    if (!instance) throw new Error("The core is starting again after a failure; build again in a moment.");
    const large = typeof request === "string" ? undefined : tooLarge(request);
    if (large !== undefined) {
      const limit = `${MOST_FILE_BYTES / 2 ** 20} MiB`;
      return { error: `cannot read ${large}: it is larger than ${limit}, a limit of this implementation (1.6)` };
    }
    const exports = instance.exports;
    const bytes = encoder.encode(typeof request === "string" ? request : requestText(request));
    let answer;
    try {
      const at = exports.rnl_request(bytes.length) >>> 0;
      new Uint8Array(exports.memory.buffer, at, bytes.length).set(bytes);
      const length = exports.rnl_build() >>> 0;
      answer = text(exports.memory, exports.rnl_response(), length);
    } catch (e) {
      // a panic, or a trap such as running out of memory
      const message = stopMessage(exports);
      restart();
      throw new Error(`The core stopped: ${message || e.message}`, { cause: e });
    }
    return JSON.parse(answer);
  }

  /** The part of the answer a call wants, or the core's error. */
  function part(request, name) {
    const response = respond(request);
    if ("error" in response) {
      const error = new Error(response.error);
      if ("code" in response) {
        error.code = response.code;
        error.diagnosticName = response.name;
        error.diagnostics = response.diagnostics;
      }
      throw error;
    }
    if (!(name in response)) throw new Error(`The core answered with no ${name}: the request is not ${ASKS[name]}.`);
    return response[name];
  }

  return {
    respond,
    build: (request) => part(request, "document"),
    snapshot: (request) => part(request, "snapshot"),
    outline: (request) => part(typeof request === "string" ? request : { ...request, outline: true }, "outline"),
    buildFile: (request) => part(request, "file"),
    symbols: (request) => part(request, "symbols"),
    write: (request) => part(request, "written"),
    prepareSave: (request) => part({ ...request, prepare_save: true }, "prepared"),
    replaceRecords: (request) => part(request, "replaced"),
    commentSummary: (request, filter = {}) => part({ ...request, comment_summary: filter }, "comment_summary"),
    commentSvg: (request, options = {}) => part({ ...request, comment_svg: options }, "comment_svg"),
    editComments: (request) => part(request, "commented"),
    commentFile: (source, dialect) => part({ comment_file: { source, dialect } }, "comment_file"),
    catalog: (request) => part(request, "catalog"),
    drawings: (request) => part(request, "drawings"),
    library: (request) => part(request, "library"),
    formats: (request) => part(request, "formats"),
    bundled: () => part({ bundled: true }, "bundled"),
    folders: (paths) => part({ folders: { paths } }, "folders"),
    pathListing: (dir, paths, subfolders = false) => part({ path_listing: { dir, paths, subfolders } }, "path_listing"),
  };
}

/** The module compiled, from wherever it is. */
async function compile(wasm) {
  if (wasm instanceof WebAssembly.Module) return wasm;
  if (typeof wasm === "string" || wasm instanceof URL) wasm = await fetchModule(new URL(wasm, globalThis.location?.href));
  if (wasm instanceof Response) {
    if (!wasm.ok) throw new Error(`The core could not be loaded from ${wasm.url}: ${wasm.status} ${wasm.statusText}`);
    // streaming needs the right media type, which a plain file server may not send
    const type = (wasm.headers.get("content-type") || "").split(";")[0].trim();
    if (type === "application/wasm" && WebAssembly.compileStreaming) return WebAssembly.compileStreaming(wasm);
    wasm = await wasm.arrayBuffer();
  }
  return WebAssembly.compile(wasm);
}

/** Fetch the module; in Node, whose fetch does not read files, read a file: URL from the disk. */
async function fetchModule(url) {
  if (url.protocol !== "file:") return fetch(url);
  const { readFile } = await import("node:fs/promises");
  return readFile(url);
}

/**
 * Why the last call stopped: the message the panic hook kept, or that an allocation failed, which
 * aborts without a panic; "" when the module does not say or cannot be read.
 */
function stopMessage(exports) {
  try {
    const length = exports.rnl_panic_len() >>> 0;
    if (length) return text(exports.memory, exports.rnl_panic_message(), length);
    const failed = exports.rnl_alloc_failed() >>> 0;
    if (!failed) return "";
    const used = Math.round(exports.memory.buffer.byteLength / 2 ** 20);
    return `it ran out of memory, with ${used} MB in use, when it asked for ${failed} bytes more`;
  } catch {
    return "";
  }
}

/** UTF-8 text in the module's memory. */
function text(memory, at, length) {
  return decoder.decode(new Uint8Array(memory.buffer, at >>> 0, length));
}
