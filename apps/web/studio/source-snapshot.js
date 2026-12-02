/** Read the currently displayed schematic entry text from memory, including unsaved editor buffers. */
function resolveDocEntryPath(docPath, filePath) {
  if (typeof filePath !== 'string' || !filePath) return '';
  const raw = filePath.replaceAll('\\', '/');
  if (/^(?:[A-Za-z]:\/|\/|<)/.test(raw)) return raw;
  const entry = String(docPath || '').replaceAll('\\', '/');
  const dir = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/') + 1) : '/';
  const out = [];
  for (const part of (dir + raw).split('/')) {
    if (part === '.') continue;
    if (part === '..' && out.length && out.at(-1) !== '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

export function snapshotActiveSource(doc, { hasBuffer = () => false, fileText = () => '' } = {}) {
  if (!doc || typeof doc.path !== 'string') return null;
  const files = Array.isArray(doc.files) ? doc.files : [];
  const exact = files.filter(f => f?.path === doc.path);
  let file = exact.length === 1 ? exact[0] : null;
  if (!file && exact.length === 0 && doc.path.startsWith('/') && !doc.path.startsWith('//')) {
    const stripped = doc.path.slice(1);
    const rootAliases = files.filter(f => f?.path === stripped);
    if (rootAliases.length === 1) {
      file = rootAliases[0];
    } else if (rootAliases.length === 0) {
      const resolved = files.filter(f => resolveDocEntryPath(doc.path, f?.path) === doc.path);
      if (resolved.length === 1) file = resolved[0];
    }
  }
  const bufferPath = file && hasBuffer(file.path) ? file.path : doc.path;
  const text = hasBuffer(bufferPath) ? fileText(bufferPath) : file?.text;
  if (typeof text !== 'string' || !text.trim()) return null;
  return { file_name: doc.path.split('/').pop() || 'circuit.scs', text };
}
