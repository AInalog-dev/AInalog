import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {inspectPluginZip, PluginPackageError} from '../../apps/web/studio/plugins/package.js';

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function u16(view, offset, value) {
  view.setUint16(offset, value, true);
}

function u32(view, offset, value) {
  view.setUint32(offset, value, true);
}

/** Minimal store-only ZIP writer: enough to exercise the vendored reader. */
function zip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = Buffer.from(content);
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    const view = new DataView(header.buffer);
    u32(view, 0, 0x04034b50);
    u16(view, 4, 20);
    u16(view, 6, 0x0800);
    u16(view, 8, 0);
    u32(view, 14, crc);
    u32(view, 18, data.length);
    u32(view, 22, data.length);
    u16(view, 26, nameBytes.length);
    local.push(header, nameBytes, data);

    const entry = Buffer.alloc(46);
    const entryView = new DataView(entry.buffer);
    u32(entryView, 0, 0x02014b50);
    u16(entryView, 4, 20);
    u16(entryView, 6, 20);
    u16(entryView, 8, 0x0800);
    u16(entryView, 10, 0);
    u32(entryView, 16, crc);
    u32(entryView, 20, data.length);
    u32(entryView, 24, data.length);
    u16(entryView, 28, nameBytes.length);
    u32(entryView, 42, offset);
    central.push(entry, nameBytes);

    offset += header.length + nameBytes.length + data.length;
  }
  const centralBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  const endView = new DataView(end.buffer);
  u32(endView, 0, 0x06054b50);
  u16(endView, 8, Object.keys(files).length);
  u16(endView, 10, Object.keys(files).length);
  u32(endView, 12, centralBytes.length);
  u32(endView, 16, offset);
  return new Uint8Array(Buffer.concat([...local, centralBytes, end]));
}

function manifest(overrides = {}) {
  return {
    id: 'com.example.mirror-bias',
    name: '镜像偏置',
    version: '1.0.0',
    apiVersion: '1.0',
    rnl: '0.3',
    entry: 'main.js',
    permissions: ['read:circuit', 'propose:edit'],
    contributes: {
      actions: [{
        id: 'generate',
        title: '生成偏置',
        category: 'generator',
        target: {selection: 'required', kinds: ['instance']},
        outputs: ['proposal'],
      }],
    },
    ...overrides,
  };
}

function packageFiles(overrides = {}) {
  return {
    'plugin.json': JSON.stringify(manifest()),
    'main.js': 'export const actions = {generate: () => ({summary: "ok"})};\n',
    'README.md': '# test\n',
    ...overrides,
  };
}

test('a valid plugin package is inspected and hashed', async () => {
  const bytes = zip(packageFiles());
  const result = await inspectPluginZip(bytes);
  assert.equal(result.manifest.id, 'com.example.mirror-bias');
  assert.match(result.source, /actions/);
  assert.equal(result.readme, '# test\n');
  assert.equal(result.sha256.length, 64);
  assert.equal(result.size, bytes.length);
  assert.deepEqual(result.files, ['README.md', 'main.js', 'plugin.json']);
});

test('one common root folder is stripped', async () => {
  const result = await inspectPluginZip(zip({
    'mirror-bias/plugin.json': JSON.stringify(manifest()),
    'mirror-bias/main.js': 'export default () => ({});\n',
  }));
  assert.equal(result.root, 'mirror-bias');
  assert.equal(result.manifest.id, 'com.example.mirror-bias');
});

test('path traversal is rejected before installation', async () => {
  await assert.rejects(
    inspectPluginZip(zip(packageFiles({'../evil.js': 'x'}))),
    (error) => error instanceof PluginPackageError && /不安全/.test(error.message),
  );
});

test('missing manifest and missing entry are rejected', async () => {
  await assert.rejects(
    inspectPluginZip(zip({'main.js': 'x'})),
    (error) => error instanceof PluginPackageError && /plugin\.json/.test(error.message),
  );
  await assert.rejects(
    inspectPluginZip(zip({'plugin.json': JSON.stringify(manifest())})),
    (error) => error instanceof PluginPackageError && /入口文件/.test(error.message),
  );
});

test('oversized entry source is rejected', async () => {
  await assert.rejects(
    inspectPluginZip(zip(packageFiles({'main.js': 'x'.repeat((512 * 1024) + 1)}))),
    (error) => error instanceof PluginPackageError && /入口文件不能超过/.test(error.message),
  );
});

test('case-only duplicate paths are rejected', async () => {
  await assert.rejects(
    inspectPluginZip(zip(packageFiles({'MAIN.js': 'x'}))),
    (error) => error instanceof PluginPackageError && /大小写/.test(error.message),
  );
});

test('the constant-gm example packages as a valid plugin', async () => {
  const root = new URL('../../examples/plugins/constant-gm-bias/', import.meta.url);
  const result = await inspectPluginZip(zip({
    'plugin.json': readFileSync(new URL('plugin.json', root), 'utf8'),
    'main.js': readFileSync(new URL('main.js', root), 'utf8'),
    'README.md': readFileSync(new URL('README.md', root), 'utf8'),
  }));
  assert.equal(result.manifest.id, 'com.ainalog.constant-gm-bias');
  assert.equal(result.manifest.contributes.actions[0].id, 'generate-bias');
  assert.match(result.source, /generateBias/);
  assert.match(result.source, /constant_gm_bias_generation\.py/);
  assert.deepEqual(result.files, ['README.md', 'main.js', 'plugin.json']);
});

test('the shipped constant-gm ZIP installs', async () => {
  const path = new URL('../../examples/plugins/constant-gm-bias/constant-gm-bias.zip', import.meta.url);
  const result = await inspectPluginZip(new Uint8Array(readFileSync(path)));
  assert.equal(result.manifest.id, 'com.ainalog.constant-gm-bias');
  assert.equal(result.manifest.entry, 'main.js');
  assert.match(result.manifest.contributes.actions[0].title, /constant-gm/);
  assert.equal(result.sha256.length, 64);
});
