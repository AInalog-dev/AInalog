// Read-only inspection of a circuit-plugin ZIP. Nothing here executes plugin code.
import {readZip} from '../../vendor/rnl-viewer/zip.js';
import {validateManifest, PluginValidationError} from './manifest.js';

export const MAX_ZIP_BYTES = 2 * 1024 * 1024;
export const MAX_UNCOMPRESSED_BYTES = 2 * 1024 * 1024;
export const MAX_FILES = 64;
export const MAX_MANIFEST_BYTES = 64 * 1024;
export const MAX_SOURCE_BYTES = 512 * 1024;
export const MAX_README_BYTES = 256 * 1024;

export class PluginPackageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PluginPackageError';
  }
}

function decoder() {
  return new TextDecoder('utf-8', {fatal: true});
}

function decodeText(bytes, label) {
  try {
    return decoder().decode(bytes);
  } catch {
    throw new PluginPackageError(`${label} 不是有效的 UTF-8 文本。`);
  }
}

function validArchivePath(name) {
  if (!name || name.length > 240 || name.startsWith('/') || name.includes('\\') || name.includes('\0')) {
    return false;
  }
  if (/^[A-Za-z]:/.test(name)) return false;
  return name.split('/').every((part) => (
    part
    && part !== '.'
    && part !== '..'
    && !/[\x00-\x1f<>:"|?*]/.test(part)
    && !/[. ]$/.test(part)
  ));
}

function stripCommonRoot(entries) {
  if (entries.has('plugin.json')) return {entries, root: ''};
  const names = [...entries.keys()];
  if (!names.length) return {entries, root: ''};
  const roots = new Set(names.map((name) => name.split('/')[0]));
  if (roots.size !== 1) return {entries, root: ''};
  const root = [...roots][0];
  if (!root || names.some((name) => !name.startsWith(`${root}/`))) return {entries, root: ''};
  const stripped = new Map();
  for (const [name, entry] of entries) {
    const logical = name.slice(root.length + 1);
    if (!logical) continue;
    stripped.set(logical, entry);
  }
  return {entries: stripped, root};
}

async function sha256Hex(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new PluginPackageError('当前环境不支持 SHA-256 校验。');
  const digest = new Uint8Array(await subtle.digest('SHA-256', bytes));
  return [...digest].map((value) => value.toString(16).padStart(2, '0')).join('');
}

/**
 * Inspect plugin ZIP bytes and return a validated, normalized package.
 * Throws PluginPackageError / PluginValidationError with a user-facing message.
 */
export async function inspectPluginZip(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) {
    throw new PluginPackageError('插件包为空。');
  }
  if (bytes.length > MAX_ZIP_BYTES) {
    throw new PluginPackageError(`插件包不能超过 ${Math.round(MAX_ZIP_BYTES / 1024)} KB。`);
  }

  let rawFiles;
  try {
    rawFiles = readZip(bytes);
  } catch (error) {
    throw new PluginPackageError(error?.message || '无法读取这个 ZIP 文件。');
  }
  if (rawFiles.size > MAX_FILES) {
    throw new PluginPackageError(`插件包最多包含 ${MAX_FILES} 个文件。`);
  }

  let total = 0;
  const seen = new Set();
  for (const [name, entry] of rawFiles) {
    if (!validArchivePath(name)) throw new PluginPackageError(`插件包含不安全的路径：${name}`);
    const lower = name.toLowerCase();
    if (seen.has(lower)) throw new PluginPackageError(`插件包含仅大小写不同的重复路径：${name}`);
    seen.add(lower);
    total += entry.size;
    if (total > MAX_UNCOMPRESSED_BYTES) {
      throw new PluginPackageError(`插件解压后不能超过 ${Math.round(MAX_UNCOMPRESSED_BYTES / 1024)} KB。`);
    }
  }

  const {entries, root} = stripCommonRoot(rawFiles);
  const manifestFile = entries.get('plugin.json');
  if (!manifestFile) throw new PluginPackageError('插件根目录缺少 plugin.json。');
  if (manifestFile.size > MAX_MANIFEST_BYTES) throw new PluginPackageError('plugin.json 过大。');
  const manifestText = decodeText(await manifestFile.read(), 'plugin.json');

  let rawManifest;
  try {
    rawManifest = JSON.parse(manifestText);
  } catch {
    throw new PluginPackageError('plugin.json 不是有效的 JSON。');
  }
  const validation = validateManifest(rawManifest);
  if (!validation.ok) throw new PluginValidationError(validation.errors);
  const manifest = validation.manifest;

  const sourceFile = entries.get(manifest.entry);
  if (!sourceFile) throw new PluginPackageError(`插件入口文件不存在：${manifest.entry}`);
  if (sourceFile.size > MAX_SOURCE_BYTES) {
    throw new PluginPackageError(`插件入口文件不能超过 ${Math.round(MAX_SOURCE_BYTES / 1024)} KB。`);
  }
  const source = decodeText(await sourceFile.read(), manifest.entry);
  if (!source.trim()) throw new PluginPackageError('插件入口文件为空。');
  if (source.includes('\0')) throw new PluginPackageError('插件入口文件包含 NUL 字符。');

  let readme = '';
  const readmeFile = entries.get('README.md') || entries.get('readme.md') || entries.get('README.txt');
  if (readmeFile) {
    if (readmeFile.size > MAX_README_BYTES) throw new PluginPackageError('README 文件过大。');
    readme = decodeText(await readmeFile.read(), 'README');
  }

  return {
    manifest,
    source,
    readme,
    sha256: await sha256Hex(bytes),
    size: bytes.length,
    unpackedSize: total,
    root,
    files: [...entries.keys()].sort(),
  };
}
