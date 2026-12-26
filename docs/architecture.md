# Repository structure and host integration

AInalog is the static browser workbench. SpiceOwl Connector owns filesystem access, simulation, SSH, Git, ACP and MCP. The browser connects through `apps/web/remote/spiceowl-connector.js`. It does not need a separate same-origin gateway or onboarding service.

## Existing module boundaries

- `apps/web/studio/boot.js` loads Dockview and mounts the controller in `apps/web/demo/main.js`. Browser lifecycle and popup handling stay in the browser adapters.
- `modules/` contains schematic, simulation, waveform and workspace behavior. Host callbacks supply browser integration.
- `apps/web/remote/library-bridge.js` connects the library manager and managed version panel to the Connector. Standalone browser projects can use local snapshots.
- The static build reads the roots in `workspace.json`. Generated web assets and private runtime data are outside the application source.

The two official upstream sources are Git submodules. The RNL gitlink equals `apps/web/vendor/rnl-viewer/provenance.json`'s commit; the SpiceOwl gitlink equals `contracts/spiceowl-integration.lock.json`'s commit. Offline structure and paired-contract checks inspect the Git index, so a shallow or nonrecursive CI checkout can verify the pins without fetching sources. An initialized checkout must be clean and at its pin. Source archives without Git metadata report that gitlinks cannot be verified. Upstream source trees are outside `workspace.json` asset roots and all application packages. Browser and Pages builds keep using the checked-in compiled RNL JavaScript/Wasm; they never build Rust.

## Circuit plugins

`apps/web/studio/plugins/` implements the user circuit-plugin host entirely in the static web application. A plugin is a ZIP containing `plugin.json` and one ESM entry. Installation reads and validates the package (limits, paths, manifest, SHA-256) but never executes plugin code; trusted packages are stored in the browser's IndexedDB.

An action runs in a fresh `sandbox="allow-scripts"` iframe with a restrictive CSP (no network, workers, forms or nested frames). It receives a bounded JSON context for the current editable scope and returns a typed result: `proposal` operations, a text/table report, annotations and warnings. The host normalizes every field, applies additive operations through `schematic-editor/rnl-codec.js` (instance add/update/remove/place and RNL statements), builds a candidate, validates it with the pinned RNL core, renders a diff, and only then calls `editor.applyExternalChange()` so the change shares the editor's undo/save path. Plugins never write the netlist, touch the host DOM, or start a local backend.

The contract is versioned separately from the RNL language: v1 is `apiVersion: "1.0"` with RNL **0.3** and Spectre. Future RNL 0.4 support should be isolated in the context/operation adapters. Panels, importers/exporters, simulation hooks and Python/native runtimes are explicit non-goals for v1; native capabilities would belong to the existing SpiceOwl Connector, not a new browser backend. See [Circuit plugins](circuit-plugins.md) and `contracts/plugins.v1.d.ts`.

The browser keeps an in-memory action catalog for the active workbench. The current Connector has no plugin catalog or result routes. Use the plugin dialog to run local actions.

## Entrypoints and compatibility

See the [developer guide](dev-environment.md) for the static build, live preview and tests. Use the Connector for the active Agent session. Historical Q&A stays read-only.

## Engineering data policy

Application code, editable design data, historical snapshots, and runtime state have different lifecycles. This migration moves application code only. Existing `projects`, `design`, `sim`, `results`, `validation` paths and bytes remain unchanged; archived hashes and fixed runtime commits are not recalculated to disguise differences.

Do not move PDK dependencies into shared modules. Production site credentials and remote directory identities remain in private configuration. AI turn history is runtime state and must not be added to Git to preserve a UI layout.

Managed source edits use the library working tree. Simulation runs retain their frozen inputs. Keep historical engineering data and provenance intact.

`apps/web/workflow/` is a separate static walkthrough linked from the toolbar, Help menu and Pages entry. It loads only its own public evidence and branding assets, without initializing RNL, connecting a gateway or executing an Agent. Source excerpts have separate original/publication hashes. The guide labels the Bootstrap experiment as awaiting human review and its execution/analysis stages as planned; UI navigation does not alter that state.
