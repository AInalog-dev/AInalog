/**
 * Host browser-tab title guard for AInalog.
 *
 * Vendored RNL Viewer scripts (`apps/web/vendor/rnl-viewer/open.js` & `embed.js`)
 * set `document.title = "<name> - RNL Viewer"` whenever a schematic loads.
 * Instead of editing hash-pinned vendor files, we normalize `<title>` in the host layer.
 */

const BRAND = 'AInalog';

export function normalizeWorkbenchTitle(rawTitle, brand = BRAND) {
  const cleanBrand = String(brand || BRAND).trim() || BRAND;
  const raw = String(rawTitle || '').trim();
  if (!raw) return cleanBrand;
  if (/^rnl\s*viewer$/i.test(raw)) return cleanBrand;
  const stripped = raw.replace(/\s*[-|·—]\s*rnl\s*viewer$/i, '').trim();
  if (!stripped) return cleanBrand;
  if (stripped === cleanBrand || stripped.endsWith(`· ${cleanBrand}`) || stripped.endsWith(`- ${cleanBrand}`)) {
    return stripped;
  }
  return `${stripped} · ${cleanBrand}`;
}

export function installWorkbenchTitleGuard(doc = globalThis.document, brand = BRAND) {
  if (!doc) return () => {};
  let normalizing = false;
  const apply = () => {
    if (normalizing) return;
    const next = normalizeWorkbenchTitle(doc.title, brand);
    if (doc.title !== next) {
      normalizing = true;
      try {
        doc.title = next;
      } finally {
        normalizing = false;
      }
    }
  };
  apply();

  const ObserverCtor = doc.defaultView?.MutationObserver || globalThis.MutationObserver;
  if (typeof ObserverCtor !== 'function') return () => {};

  let titleObserver = null;
  let headObserver = null;
  let observedTitleEl = null;

  const watchTitleEl = () => {
    const titleEl = doc.querySelector?.('title') || null;
    if (titleEl === observedTitleEl) return;
    titleObserver?.disconnect();
    observedTitleEl = titleEl;
    if (titleEl) {
      titleObserver = new ObserverCtor(() => apply());
      titleObserver.observe(titleEl, { childList: true, characterData: true, subtree: true });
    }
    apply();
  };

  watchTitleEl();
  if (doc.head) {
    headObserver = new ObserverCtor(() => watchTitleEl());
    headObserver.observe(doc.head, { childList: true });
  }

  return () => {
    titleObserver?.disconnect();
    headObserver?.disconnect();
    titleObserver = null;
    headObserver = null;
    observedTitleEl = null;
  };
}
