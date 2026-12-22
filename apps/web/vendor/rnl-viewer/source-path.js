// Plain path text: keep the filename visible while the directory shrinks in the middle.
export function setPathText(el, path) {
  if (el.dataset.path === path) return;
  el.dataset.path = path;
  el.title = path;
  const split = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1;
  const directory = document.createElement('span'), name = document.createElement('span');
  directory.className = 'path-directory'; name.className = 'path-name';
  directory.textContent = path.slice(0, split); name.textContent = path.slice(split);
  el.replaceChildren(directory, name);
}

/** SourceFile paths are relative to Document.path, except external and bundled files. */
export function sourcePath(document, file) {
  const path = file.path.replaceAll('\\', '/');
  if (/^(?:[A-Za-z]:\/|\/|<)/.test(path)) return path;
  const entry = document.path.replaceAll('\\', '/');
  const parts = (entry.slice(0, entry.lastIndexOf('/') + 1) + path).split('/');
  const out = [];
  for (const part of parts) {
    if (part === '.') continue;
    if (part === '..' && out.length && out.at(-1) !== '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

/** Canonical identity for matching a source file across windows without relying on bare filenames. */
export function fileIdentity(path) {
  if (typeof path !== 'string' || !path) return '';
  let normalized = path.replaceAll('\\', '/').replace(/^\/?<pool>(?=\/)/, '');
  if (!normalized.startsWith('<')) {
    const lead = normalized.startsWith('//') ? '//' : normalized.startsWith('/') ? '/' : '';
    const out = [];
    for (const part of normalized.slice(lead.length).split('/')) {
      if (part === '' || part === '.') continue;
      if (part === '..' && out.length && out.at(-1) !== '..' && !(out.length === 1 && /^[A-Za-z]:$/.test(out[0]))) out.pop();
      else out.push(part);
    }
    normalized = lead + out.join('/');
  }
  return /^\/?[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized;
}

/**
 * Exact normalized lookup key for matching a file within a document/request without collapsing
 * distinct `<pool>/` and workspace files or falling back to bare filenames.
 */
export function exactPathKey(path) {
  if (typeof path !== 'string' || !path) return '';
  let normalized = path.replaceAll('\\', '/');
  if (normalized.startsWith('/<')) normalized = normalized.slice(1);
  let prefix = '';
  if (normalized.startsWith('<pool>/')) {
    prefix = '<pool>/';
    normalized = normalized.slice(prefix.length);
  } else if (normalized.startsWith('<')) {
    return normalized;
  }
  const lead = normalized.startsWith('//') ? '//' : normalized.startsWith('/') ? '/' : '';
  const out = [];
  for (const part of normalized.slice(lead.length).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..' && out.length && out.at(-1) !== '..' && !(out.length === 1 && /^[A-Za-z]:$/.test(out[0]))) out.pop();
    else out.push(part);
  }
  normalized = lead + out.join('/');
  if (/^\/?[A-Za-z]:\//.test(normalized)) {
    normalized = normalized.replace(/^\//, '').toLowerCase();
  }
  return prefix + normalized;
}

/**
 * Refill non-active file texts stripped from a per-file solve preview (`rnl_view::FileResult`),
 * using exact resolved path keys and preserving genuinely empty (`""`) files.
 */
export function restorePreviewTexts(preview, before = null, written = null, readFiles = null) {
  if (!preview || typeof preview.file !== 'string' || !Array.isArray(preview.files)) return preview;
  const mapOf = (record) => {
    const out = new Map();
    if (record && typeof record === 'object') {
      for (const [path, text] of Object.entries(record)) {
        if (typeof text !== 'string') continue;
        const key = exactPathKey(path);
        if (key) out.set(key, text);
      }
    }
    return out;
  };
  const writtenMap = mapOf(written);
  const readMap = mapOf(readFiles);
  const beforeMap = new Map();
  if (before && Array.isArray(before.files)) {
    for (const file of before.files) {
      if (typeof file?.text !== 'string') continue;
      const key = exactPathKey(sourcePath(before, file));
      if (key) beforeMap.set(key, file.text);
    }
  }
  for (const file of preview.files) {
    if (!file || file.path === preview.file || file.text !== '') continue;
    const key = exactPathKey(sourcePath(preview, file));
    if (!key) continue;
    if (writtenMap.has(key)) file.text = writtenMap.get(key);
    else if (readMap.has(key)) file.text = readMap.get(key);
    else if (beforeMap.has(key)) file.text = beforeMap.get(key);
  }
  return preview;
}

/** Shortest include chain from `anchor` to `target` in `files`; falls back to `[anchor, target]`. */
export function includeTrail(files, anchor, target) {
  if (!Array.isArray(files) || target < 0 || target >= files.length) return [];
  if (anchor < 0 || anchor >= files.length || target === anchor) return [target];
  const seen = new Set([anchor]);
  const parent = new Map();
  const queue = [anchor];
  for (let head = 0; head < queue.length; head++) {
    const u = queue[head];
    for (const link of files[u]?.includes || []) {
      const v = link?.file;
      if (typeof v !== 'number' || v < 0 || v >= files.length || seen.has(v)) continue;
      seen.add(v);
      parent.set(v, u);
      if (v === target) {
        const trail = [target];
        let cur = target;
        while (parent.has(cur)) {
          cur = parent.get(cur);
          trail.push(cur);
        }
        return trail.reverse();
      }
      queue.push(v);
    }
  }
  return [anchor, target];
}

/** Advance or backtrack the active include trail from `anchor` to `target`. */
export function stepIncludeTrail(trail, anchor, target, files) {
  if (!Array.isArray(files) || target < 0 || target >= files.length) return [];
  if (anchor < 0 || anchor >= files.length || target === anchor) return [target];
  if (Array.isArray(trail) && trail.length > 0 && trail[0] === anchor) {
    const existing = trail.indexOf(target);
    if (existing >= 0) return trail.slice(0, existing + 1);
    const last = trail.at(-1);
    if (files[last]?.includes?.some((link) => link?.file === target)) {
      return [...trail, target];
    }
  }
  return includeTrail(files, anchor, target);
}

/** Short label for a file in the include trail, disambiguating duplicate basenames with minimal parent folders. */
export function sourceFileLabel(docOrFiles, index) {
  const files = Array.isArray(docOrFiles) ? docOrFiles : docOrFiles?.files;
  const doc = Array.isArray(docOrFiles) ? null : docOrFiles;
  const file = files?.[index];
  if (!file) return '';
  const resolved = (item) => {
    const raw = doc?.path ? sourcePath(doc, item) : String(item?.path || item?.name || '');
    return raw.replaceAll('\\', '/').replace(/^\.\//, '');
  };
  const segmentsOf = (item) => resolved(item).split('/').filter((part) => part !== '' && part !== '.');
  const baseOf = (item) => {
    const raw = String(item?.name || item?.path || '').replaceAll('\\', '/');
    return raw.split('/').pop() || raw;
  };
  const base = baseOf(file);
  const peers = files.filter((other) => baseOf(other) === base);
  if (peers.length <= 1) return base;
  const mine = segmentsOf(file);
  const others = peers.filter((other) => other !== file).map(segmentsOf);
  for (let depth = 2; depth <= mine.length; depth++) {
    const candidate = mine.slice(-depth).join('/');
    if (others.every((parts) => parts.slice(-depth).join('/') !== candidate)) return candidate;
  }
  return resolved(file) || base;
}
