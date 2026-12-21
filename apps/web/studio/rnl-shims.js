// Lightweight no-op shims for unused upstream RNL desktop/legacy UI modules.
// Mapped via <script type="importmap"> in apps/web/studio/index.html so ChipDock
// avoids fetching ~20 dead vendor JS/JSON files without modifying hash-pinned
// files under apps/web/vendor/rnl-viewer/.

// solve.js & solve-settings.js (ChipDock uses its own lazy rnl-solver WASM worker)
export const CANCELLED = Symbol('cancelled');
export const previewing = () => false;
export const isPreview = () => false;
export const previewKind = () => null;
export const previewLine = () => false;
export const previewOnOpen = () => null;
export const previewShown = () => false;
export const rebuildingConstraints = null;
export const solving = () => false;
export function endPreview() {}
export async function solve() { return false; }
export function closePreview() {}
export async function saveSolved() { return false; }
export function startSolvePanel() {}
export function refreshPreviewBadge() {}
export async function replaceCommentPreview() { return false; }
export function settings() {}
export const solverSettings = () => ({});
export function setSolverSettings() {}
export const solverSettingsKept = () => false;
export const keptTimeall = () => null;
export function setTimeall() {}
export function noteReport() {}

// usages.js (Usage / current-direction side pane removed from ChipDock UI,
// while still forwarding overlay paint ticks to native RNL 0.6.6 comment-marks.js)
let commentMarksPainter = null;
let lastPaintContext = null;

export function registerCommentMarksPainter(fn) {
  commentMarksPainter = typeof fn === 'function' ? fn : null;
  if (commentMarksPainter && lastPaintContext) {
    commentMarksPainter(lastPaintContext[0], lastPaintContext[1]);
  }
}

export function repaintCommentMarks() {
  if (commentMarksPainter && lastPaintContext) {
    commentMarksPainter(lastPaintContext[0], lastPaintContext[1]);
  }
}

export function startUsages() {}
export function toggleUsages() {}
export function toggleCurrents() {}
export const overlayChoices = () => ({ usages: false, currents: false, each: new Map() });
export function showOverlays() {}
export function paintUsages(svg, view) {
  if (!svg || !view) {
    lastPaintContext = null;
    commentMarksPainter?.(null);
    return;
  }
  lastPaintContext = [svg, view];
  commentMarksPainter?.(svg, view);
}
export const usageAt = () => null;
export const usagesAt = () => [];
export function renderUsages() {}
export function usageSelection() {}
export const groupLook = () => ({ color: '', visible: true });
export function highlightConstraint() {}
export function setGroupVisible() {}

// netlist-colors.js (Color scheme modal removed from ChipDock UI)
export function startNetlistColors() {}
export function netlistColors() {}
export const COLOR_FIELDS = Object.freeze([]);
export const DEFAULT_COLORS = Object.freeze({});
export const currentColors = () => ({});
export function showColors() {}
export function showOwnColors() {}

// unplaced.js (Not Drawn side pane removed from ChipDock UI)
export function renderUnplaced() {}
export function showUnplaced() {}

// display.js & manifest-bar.js (?manifest= display overrides unused in ChipDock)
export function displayFollows() {}
export async function offerDisplay() {}
export const currentDisplay = () => ({});
export const displayBox = () => ({ row: null, box: null });
export function showManifestBar() {}
export function showManifestLevel() {}
export function showLevel() {}

// package-offers.js & public-packages.js (avoids offline external catalog fetches)
export async function offerMissingPackages() { return false; }
export const DEFAULT_CATALOG = '';
export async function readCatalog() { return { packages: [], sha256: '' }; }
export async function readPublicPackage() { return new ArrayBuffer(0); }
export const latestPackages = () => [];
export const matchingPackage = () => null;
export const missingPackage = () => null;
