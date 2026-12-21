# @rich-netlist/runtime

The core of [RNL](https://github.com/rich-netlist/rnl), the Rich Netlist, as WebAssembly for the browser and Node. It reads a SPICE or Spectre netlist with its RNL records, the drawing of a schematic written into the netlist, and gives:

- the Document a viewer draws, with an SVG of each level;
- the editor interface's snapshot;
- the netlist with an edit's operations written into it.

It is the same core as the `rnl` command and the desktop viewer, and gives the Documents they give. It reads the language 0.4 alone, and bundles only the standard packages, the series 0.4 (including `alias-zh`); core 0.5.7 reads files of 0.2 and 0.3 and converts them to 0.4. Other packages must be supplied explicitly. The [public package catalog](https://rich-netlist.github.io/rnl-packages/catalog.json) distributes optional packages separately.

## Install

Core releases use the workspace version and `core-vX.Y.Z`, shared with the CLI. Install an exact published version:

```bash
npm i @rich-netlist/runtime@X.Y.Z  # replace X.Y.Z with the chosen published core version
```

## Use

`startCore` runs the core in a module Worker, or in a worker thread in Node:

```js
import { startCore } from "@rich-netlist/runtime";

const core = startCore();
const files = { "/top.sp": netlistText };
const document = await core.build({ entry: "/top.sp", files });
// the snapshot takes the parts to give: the host circuit and the model of each level here
const snapshot = await core.snapshot({ entry: "/top.sp", files, parts: { host: true, model: true } });
core.terminate();
```

`@rich-netlist/runtime/core` loads the module in the calling thread instead, and `@rich-netlist/runtime/worker` is the Worker itself. The requests, the Document, the snapshot and the catalog are declared in the package's TypeScript files. The [binding's README](https://github.com/rich-netlist/rnl/tree/main/bindings/runtime-wasm#readme) describes the requests, `collect` for a frontend's own file access, and `decodeText`.

## Standard packages and saved files

To draw a plain netlist with the standard collection, pass `include_std: true`
to the build request. This setting defaults to false in the runtime and CLI.
The Viewer enables it by default. An explicit choice in the netlist takes precedence.

When saving the entry, pass the same request with the current texts of the entry
and its dependencies to `await core.prepareSave(request)`. It returns the entry
text with the selected package reference if needed. The caller writes the result.
Keep the original entry when saving only an included file.

Use `core.commentFile(source, dialect)` to create comment file text,
`core.editComments(request)` to change a comment and
`core.pathListing(dir, paths, subfolders)` to list files in a package search folder.
See the [runtime API](https://github.com/rich-netlist/rnl/tree/main/bindings/runtime-wasm#readme)
for the request and response types.

## Inspection overlays

Every Document gives `levels[].usages[].frame` (bounds, title and role anchors/widths)
and `levels[].currents` (terminal, direction, pin and arrow points), in SVG pixels
with y down. These geometry records contain no colors, strokes or visibility settings.
The SVG has no inspection overlays unless requested:

```js
const document = await core.build({ entry: "/top.sp", files, overlays: {
  usages: "semantic", // "none" (default), "semantic" or "all"
  currents: true,    // false by default; unspecified currents produce no arrow
  roles: true,       // false by default; labels on enabled usage frames
  style: { palette: ["#4263eb", "#2f9e44"], width: 2, dashes: [1, 5], current_color: "#d9480f" }
} });
```

Styles are independent of RNL `@SET-STYLE`; omitted properties use deterministic renderer
defaults. Colors are hex (`#RGB`, `#RRGGBB`, `#RRGGBBAA`), the palette is nonempty,
width is positive, and dash lengths are positive (an empty array means solid).
Palette assignment follows usage order, including hidden usages. Current arrows are solid.
The same options work with lazy builds and a snapshot's drawing. Disabling overlays returns
the original SVG bytes. Viewers may render the geometry with their own styling/preferences.
Declaration currents (`#:port`) use explicitly drawn `$IO_PORT` usages on the port's net;
`in` points from the tag into the circuit. A port with no such symbol has no arrow.

## Optional Canvas package

Fetch the exact package record from the public catalog, verify its raw bytes, and explicitly add the decoded text to `files` and its path to `pool`:

```js
import { startCore } from "@rich-netlist/runtime";
const catalogUrl = "https://rich-netlist.github.io/rnl-packages/catalog.json";
const response = await fetch(catalogUrl);
if (!response.ok) throw new Error(`Catalog HTTP ${response.status}`);
const catalog = await response.json();
if (catalog.schemaVersion !== 1) throw new Error("Unsupported catalog");
const pkg = catalog.packages.find(p => p.name === "analog-canvas-extensions" && p.version === "0.1");
if (!pkg) throw new Error("Missing analog-canvas-extensions 0.1");
const download = await fetch(new URL(pkg.url, catalogUrl));
if (!download.ok) throw new Error(`Package HTTP ${download.status}`);
const bytes = await download.arrayBuffer();
const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  b => b.toString(16).padStart(2, "0")).join("");
if (hash !== pkg.sha256) throw new Error("Public package SHA-256 mismatch");
const core = startCore();
const packagePath = "/library/analog-canvas-extensions.rnl";
const files = { "/top.sp": netlistText, [packagePath]: new TextDecoder().decode(bytes) };
const pool = [packagePath];
const document = await core.build({ entry: "/top.sp", files, pool });
```

The netlist still writes `@USE-PACKAGE(name="analog-canvas-extensions", version="0.1")`.
Keep the same `files` and `pool` for snapshot requests and subsequent rebuilds. Supplying only
`files` does not make a package searchable. Applications that need repeatable builds should
pin the expected SHA-256 as well as the package name and version. This repository's smoke
fixture uses its single `packages.lock.json` via `python scripts/packages.py download`.

## Catalog

`catalog` lists the symbols, definitions and sets of the packages the core has: the bundled ones and a request's own, those of its `package_dirs` among its `files`. Each package is read as the core reads it, so a symbol's pins and box are those of the drawings:

```js
const catalog = await core.catalog({ catalog: {} });
const resistor = catalog.symbols.find((s) => s.symbol === "$RESISTOR");
// resistor.package is "rnl-std-basic", resistor.version "0.4", resistor.box [-1, -2, 1, 2], and
// resistor.pins [{ terminal: "p", at: [0, 2], direction: "up" }, { terminal: "n", at: [0, -2], direction: "down" }]
```

Of each name only the newest version is listed; `{ catalog: { packages: ["rnl-std-basic"], all_versions: true } }` keeps the packages of these names, every version of each. A symbol's `definition` names the definition whose usages a rule of the packages draws with it, such as `$GROUND` for `$GROUND_SYMBOL`.

## Replacing one level's records

A netlist that has RNL records already, which a person or a tool edited, can have the drawing of one level put back without touching anything else. `replaceRecords` takes the level by its title, a subcircuit name or, for a file level, the name of its file, and the new records as RNL source without comment markers, and gives the one file that holds the level, with its new text:

```js
const done = await core.replaceRecords({
  replace_records: { level: "amp", records: '@RNL(author="analog-canvas") {\n  #R1 @PLACE(2, 2)\n}\n' },
  entry: "/top.sp",
  files, // the netlist's files, the entry among them, an included file too
});
// done.path is "/lib/amp.inc", the file that holds the subcircuit amp, done.text its new text,
// done.removed the records of amp that went and done.added the records that took their place
```

Every record of the level in that file goes, the ones an author wrote and the solver's (`type="generated"`), and the records given are written at the end of the level's own text, behind the comment marker the file uses for RNL, in its line endings. The header record, the records of every other level and every other byte stay, and no other file changes: the caller writes `done.text` over the file. Nothing is merged into the records that were there.

It rejects, with a message that begins with the kind of the refusal such as `RNL8405 writeback-replace-region-encrypted`, and gives no text, when no level has the title (RNL8403) or several do (RNL8404), when the level has no place for a record, as in a region written to be encrypted (RNL8405 to RNL8407), when the records would come before the header record of the file (RNL8408), when the file declares a language version that is not interpreted (RNL8409), and when the records given do not read: the netlist is read again with the new text, and an error in the new lines, or records that read back otherwise than they were given, refuses (RNL8410, RNL8411). The request takes the fields of a build that read the files: `pool`, `package_dirs`, `dialect`, `formats`, `std` and `std_version`.

## Objects without a position

A netlist that has no positions yet lists every object in `Level.unplaced`, each with its symbol drawn alone as `svg`, about 1.3 KB each. A frontend that shows a few of them at a time builds with `lazy_unplaced: true`, which leaves those drawings out of the Document and keeps them in the core, and asks for the drawings of the objects it shows, by their places in the level's list and their names, which the core checks against the build it kept:

```js
const document = await core.build({ entry: "/top.sp", files, lazy_unplaced: true });
const level = 0;
const unplaced = document.levels[level].unplaced.slice(0, 20);
const drawings = await core.drawings({
  drawings: { level, items: unplaced.map((_, i) => i), names: unplaced.map((u) => u.name) },
});
// drawings[0].svg draws unplaced[0]
```

The request is about the last build that had `lazy_unplaced`, and is refused, with a message, when no build did, when an object is not there, or when the names are those of another build.

## Manifests

`@rich-netlist/runtime/manifest` reads the files a manifest (format 1) lists, as the web viewer's `?manifest=` does, such as the manifests the RNL gallery writes: it fetches the files, checks each against the SHA-256 and size of its bytes, and gives what a build takes. The same format is a viewer project's `rnl-project.json` (`PROJECT_MANIFEST`), in a ZIP archive with its files, and a manifest of links.

```js
import { startCore } from "@rich-netlist/runtime";
import { readManifest } from "@rich-netlist/runtime/manifest";

const design = await readManifest("https://example.org/manifests/amp.json", { onProgress: (done, total) => {} });
const core = startCore();
const document = await core.build({ entry: design.entry, files: design.files, pool: design.pool, formats: design.formats });
```

`files` holds the text of every file by its path under `/<id>/` (or the `root` given), `bytes` their bytes, `pool` the manifest's pool in its order, `formats` the parse format chosen for some files by the same paths, and `level` the level the files open on, a subcircuit's name or `"(top)"`. Files are fetched from their own `url` or from the manifest's `base` joined with their path, https addresses (http only on this computer), and their bytes checked before they are decoded. A file that does not match or cannot be fetched rejects with a `ManifestError` whose `file` names it. A fetched manifest's files are at most 300, 2 MB each and 20 MB in all.

Format 2, planned and not read yet, describes a library of units read in place, such as one an external tool keeps: `units` by opaque ids, each with its `dir`, `entry`, `definitions`, optional `symbol` and `label`, and `uses`, which binds a name its netlist instantiates to a unit and one of its definitions; `entries`, the units offered to open; `leaves`, names meant to stay outside the library; and `packageDirs` and `searchPaths` that every unit shares. Each unit is built as its own document, its names bound by its own `uses`, so units may define the same names. Files read in place need no hashes; files fetched from an address do. The web viewer's README describes it in full, with an example ([Libraries read in place](https://github.com/rich-netlist/rnl/blob/main/apps/web/README.md#libraries-read-in-place-format-2)):

```json
{ "format": 2, "entries": ["tb"],
  "units": {
    "tb": { "dir": "benches/tb", "entry": "tb.scs", "uses": { "dut": "cmp-a" } },
    "cmp-a": { "dir": "units/cmp-a", "entry": "cmp.scs", "definitions": ["strongarm_comp"], "symbol": "interfaces/cmp/symbol.rnl" } } }
```

`checkLibrary(json)` checks such a manifest and gives its units in order, each binding with its unit and definition. It reads no file: where a path leads is for the tool that reads the files. A `ManifestError` says what is wrong:
- a unit or definition the manifest has not;
- a unit of several definitions bound by its id alone;
- a cycle of `uses`, named in order;
- an absolute or hidden path, or a `..` anywhere but at the start of a folder's path;
- more units (`LIBRARY_LIMITS.units`, 10 000) or names bound (`bindings`, 100 000) than the limits allow.

`loadManifest(json, { readFile })` reads a manifest already parsed, such as a project's, with `readFile(path)` giving each file's bytes from its archive; `writeManifest({ files, entry, pool, formats, level, archive })` writes one, with the SHA-256 and size of each file's bytes, and checks it as a reader would. Node 18 and later, and browsers, are supported.

## Solver

The solver, which places and wires a draft 0.4 level, is a second module that the core does not load. A page fetches it only when the user solves:

```js
import { loadSolver } from "@rich-netlist/runtime/solver";

// In a Worker of its own: the call is synchronous and can take the solver's whole time limit.
// The module is the package's ./solver.wasm: its URL in Node is
// import.meta.resolve("@rich-netlist/runtime/solver.wasm"); a bundler has its own way to give the
// URL of a file of a package.
const bytes = await (await fetch(solverWasmUrl)).arrayBuffer();
const solver = await loadSolver(bytes);
const answer = solver.solve({ entry: "/top.sp", files, solver_config: 'limit="time",seconds=10' }, (event) => {
  // progress events; return false to cancel
});
// answer is { document, report, files, copy }, { cancelled: true } or { error }
```

`files` in the answer holds the texts the solve wrote, by the paths of the request. `copy.entry` names the entry and `copy.read` lists the netlists read, including unchanged dependencies. With `respace: true` the request spaces a solved drawing again and searches nothing. The [solver binding's README](https://github.com/rich-netlist/rnl/tree/main/bindings/solver-wasm#readme) describes the request, the answer, the clock and cancelling. Terminating the Worker cancels at once.

## Vite

A frontend built with Vite needs three settings:

- `worker: { format: "es" }`: the Worker is a module with a top-level `await`, which Vite's default format for Workers, `"iife"`, cannot bundle.
- `optimizeDeps: { exclude: ["@rich-netlist/runtime"] }`: the dev server's pre-bundling moves the modules, and `new URL("./worker.js", import.meta.url)` then names a file that is not there.
- `server.fs.allow` with the package's real directory, but only when the package is linked from outside the frontend's workspace, as `link:` does: the dev server otherwise refuses to serve `worker.js`. A package installed into `node_modules` does not need it.

Vite may say that `node:worker_threads` and `node:fs/promises` were left out for the browser: the modules import them only when they run in Node.

## Versions

The npm package and CLI share the root workspace version, released together by `core-vX.Y.Z`.
Viewer and language-standard versions are independent. Versions 0.x may change requests,
Documents and snapshots. Historical `runtime-v0.1.0-preview.N` tags published npm-only
previews (through preview.15); that trigger is retired and those versions remain unchanged.
A bare install follows npm's `latest`. Pin an exact version for reproducible builds.
For the last release that reads RNL 0.2 and 0.3, use `@rich-netlist/runtime@legacy-0.3`
(0.5.7). See [release procedures](https://github.com/rich-netlist/rnl/blob/main/docs/releases.md)
for CI, trusted publishing and recovery after a partial release.

## License

The JavaScript modules and the code compiled into the two modules are under the MIT license (`LICENSE`). The package also holds the built-in standard packages under CC0-1.0, and the metrics of the font Noto Sans SC, copyright 2014-2021 Adobe, under the SIL Open Font License 1.1 (`LICENSES/`).
