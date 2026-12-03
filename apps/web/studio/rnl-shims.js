// Lightweight no-op shims for unused upstream RNL desktop/legacy UI modules.
// Mapped via <script type="importmap"> in apps/web/studio/index.html so ChipDock
// avoids fetching ~20 dead vendor JS/JSON files without modifying hash-pinned
// files under apps/web/vendor/rnl-viewer/.

// solve.js & solve-settings.js (ChipDock uses its own lazy rnl-solver WASM worker)
export const previewing = () => false;
export function endPreview() {}
export async function solve() { return false; }
export function closePreview() {}
export async function saveSolved() { return false; }
export function startSolvePanel() {}
export function settings() {}
export const solverSettings = () => ({});

// usages.js (Usage / current-direction side pane removed from ChipDock UI)
export function startUsages() {}
export function toggleUsages() {}
export function toggleCurrents() {}
export const overlayChoices = () => ({ usages: false, currents: false, each: new Map() });
export function showOverlays() {}
export function paintUsages() {}
export const usageAt = () => null;
export const usagesAt = () => [];
export function renderUsages() {}
export function usageSelection() {}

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
export const displayBox = () => null;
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
