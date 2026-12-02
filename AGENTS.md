# ChipDock development

Read `docs/architecture.md` before restructuring modules. `workspace.json` records the only application asset roots.

- **Clear two-repo ownership boundary**: ChipDock is the **pure static Web IC Workbench** (schematic viewer/editor, local & remote Virtuoso/SSH Library Manager, waveform viewer & probes, live co-design UI, and AI panel shell). All local/remote execution — SSH, direct Spectre/ngspice simulation, Virtuoso export, ACP/Codex bridge, and MCP tools — lives in **SpiceOwl (`spiceowl-dev/spiceowl`)** via the single local SpiceOwl Connector (`127.0.0.1:8765`). Do not re-introduce a second local backend, Codex bridge, or MCP server in ChipDock.
- Edit `apps/web/` for browser integration, `modules/` for shared browser behavior, and `contracts/` for static module interfaces. `web/` and `site/` are generated and ignored. Never patch generated output as the only fix.
- Shared browser modules (`modules/`) cannot import `apps/`. Inject host callbacks/context APIs cleanly. Keep `window.open`, `window.opener`, and host window lifecycle in the browser adapter. The vendored RNL renderer (`apps/web/vendor/rnl-viewer/`) still has single-document globals; keep it untouched unless updating the pinned upstream lock.
- **Anti-bloat guardrails**:
  - Keep new modules ≤ 800 lines and split growing UI/protocol files by domain (`helpers` / `protocol` / `view`).
  - Maintain a **single canonical entrypoint and UI path per feature** (`apps/web/demo/main.js` is the sole studio controller; SSH/Virtuoso browsing lives in Library Manager; local file drag-and-drop lives in `project-import.js`; schematic probes route through `modules/waveforms/probe-dispatch.js`). Do not create duplicate dialogs or parallel backends.
- **Fast local iteration & verification**:
  - Live preview with instant auto-rebuild: `npm run dev` (`python3 -B tools/dev/dev_server.py`).
  - Fast check (~3s): `npm run check` (`python3 -B tools/dev/check_structure.py && npm run test:fast`).
  - Full repo verification (~5s): `python3 -B tools/dev/run_tests.py --require-node --jobs 4`.
  - Static Pages build: `python3 -B tools/dev/build_pages.py`.
- `projects/`, `design/`, `sim/`, `results/`, `validation/`, and `lib/` are versioned engineering data/evidence. Keep identity paths and historical hash records intact during code work. `tools/sim/` has pinned integrity evidence; do not refactor it as collateral cleanup.
- Local `config/*.local.json`, credentials, active state, PDK/model files, and licenses stay outside committed application packages. Builds use explicit roots and do not package engineering data or private runtime state.
- Saved waveform catalog viewing is independent of current schematic freshness. Schematic probes still need exact source/geometry/terminal mappings. Do not restore the regressed Esc-to-open popup behavior as an incidental refactor.
- **Cross-platform compatibility (macOS, Linux, and native Windows)** is mandatory for all local host tooling (`tools/dev/`, `tools/ci/`, `tools/library/`): never import `fcntl` directly or call unguarded POSIX-only APIs (`os.getuid()`, `os.geteuid()`, `selectors.DefaultSelector` on pipes, `start_new_session=True`, `/usr/bin/ssh`, `/dev/null` in Git config). Route OS primitives through `tools/dev/platform_compat.py`, keep `Start ChipDock.command` (macOS) and `Start ChipDock.bat` / `Preview Local.bat` (Windows) in sync, and verify with `python3 -B tools/dev/check_structure.py`.
