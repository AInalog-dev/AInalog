import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as shims from '../../apps/web/studio/rnl-shims.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const STUDIO_HTML = fs.readFileSync(path.join(ROOT, 'apps/web/studio/index.html'), 'utf8');
const VENDOR_DIR = path.join(ROOT, 'apps/web/vendor/rnl-viewer');

function parseImportMap(html) {
  const match = html.match(/<script\s+type="importmap">([\s\S]*?)<\/script>/);
  assert.ok(match, 'studio/index.html must contain an importmap script');
  return JSON.parse(match[1]);
}

function exportedIdentifiers(jsSource) {
  const names = new Set();
  for (const m of jsSource.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g)) {
    names.add(m[1]);
  }
  for (const m of jsSource.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const part of m[1].split(',')) {
      const cleaned = part.trim().split(/\s+as\s+/i).pop()?.trim();
      if (cleaned) names.add(cleaned);
    }
  }
  return names;
}

test('studio/index.html importmap precedes module tags and maps all unused RNL modules to valid targets', () => {
  const mapIdx = STUDIO_HTML.indexOf('<script type="importmap">');
  const preloadIdx = STUDIO_HTML.indexOf('<link rel="modulepreload"');
  const scriptIdx = STUDIO_HTML.indexOf('<script type="module"');
  assert.ok(mapIdx > 0, 'importmap must exist');
  assert.ok(mapIdx < preloadIdx, 'importmap must precede <link rel="modulepreload">');
  assert.ok(mapIdx < scriptIdx, 'importmap must precede <script type="module">');

  const map = parseImportMap(STUDIO_HTML);
  const imports = map.imports || {};
  assert.equal(imports['./commands.js'], '../../studio/rnl-commands.js');

  for (const [key, target] of Object.entries(imports)) {
    assert.ok(key.startsWith('./'), `importmap key must be relative to vendor/rnl-viewer: ${key}`);
    const resolved = path.resolve(VENDOR_DIR, target);
    assert.ok(fs.existsSync(resolved), `importmap target does not exist: ${key} -> ${target}`);
  }
});

test('rnl-commands.js and rnl-shims.js satisfy every named import required by vendored RNL modules', () => {
  const map = parseImportMap(STUDIO_HTML).imports;
  const exportSets = new Map();
  for (const target of new Set(Object.values(map))) {
    const src = fs.readFileSync(path.resolve(VENDOR_DIR, target), 'utf8');
    exportSets.set(target, exportedIdentifiers(src));
  }

  // Scan every vendored RNL JS file for imports targeting any remapped specifier
  const walk = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full, out);
      else if (ent.name.endsWith('.js')) out.push(full);
    }
    return out;
  };
  const importRe = /import\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]+\.js)['"]/g;
  let verifiedBindings = 0;

  for (const file of walk(VENDOR_DIR)) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(importRe)) {
      const targetUrl = path.resolve(path.dirname(file), m[2]);
      const relFromVendor = './' + path.relative(VENDOR_DIR, targetUrl).replace(/\\/g, '/');
      if (!Object.hasOwn(map, relFromVendor)) continue;
      const shimTarget = map[relFromVendor];
      const available = exportSets.get(shimTarget);
      for (const spec of m[1].split(',')) {
        const importedName = spec.trim().split(/\s+as\s+/i)[0]?.trim();
        if (!importedName) continue;
        assert.ok(
          available.has(importedName),
          `${path.relative(VENDOR_DIR, file)} imports "${importedName}" from "${relFromVendor}", missing in ${shimTarget}`,
        );
        verifiedBindings += 1;
      }
    }
  }
  assert.ok(verifiedBindings >= 25, `expected at least 25 verified vendor shim bindings, got ${verifiedBindings}`);
});

test('rnl-shims.js provides safe side-effect-free defaults for disabled RNL panels', async () => {
  assert.equal(shims.previewing(), false);
  assert.equal(shims.previewOnOpen(), null);
  assert.equal(shims.previewLine(), false);
  assert.equal(shims.rebuildingConstraints, null);
  assert.equal(await shims.solve(), false);
  assert.equal(await shims.offerMissingPackages(), false);
  assert.deepEqual(shims.usagesAt(), []);
  assert.equal(shims.usageAt(), null);
  assert.deepEqual(shims.groupLook(), { color: '', visible: true });
  assert.deepEqual(shims.displayBox(), { row: null, box: null });
  const calls = [];
  shims.registerCommentMarksPainter((svg, view) => calls.push([svg, view]));
  shims.paintUsages('svg-node', { k: 2 });
  shims.repaintCommentMarks();
  shims.paintUsages(null, null);
  shims.registerCommentMarksPainter(null);
  assert.deepEqual(calls, [['svg-node', { k: 2 }], ['svg-node', { k: 2 }], [null, undefined]]);
  const choices = shims.overlayChoices();
  assert.equal(choices.usages, false);
  assert.equal(choices.currents, false);
  assert.ok(choices.each instanceof Map);
  assert.equal(shims.matchingPackage(), null);
  assert.equal(shims.missingPackage(), null);
});

test('schematic.js and demo/main.js bypass vendor commands.js and dead RNL UI modules', () => {
  const schematicSrc = fs.readFileSync(path.join(ROOT, 'apps/web/studio/schematic.js'), 'utf8');
  const demoSrc = fs.readFileSync(path.join(ROOT, 'apps/web/demo/main.js'), 'utf8');
  const commandsSrc = fs.readFileSync(path.join(ROOT, 'apps/web/studio/rnl-commands.js'), 'utf8');

  for (const forbidden of [
    'vendor/rnl-viewer/commands.js',
    'vendor/rnl-viewer/usages.js',
    'vendor/rnl-viewer/netlist-colors.js',
    'vendor/rnl-viewer/unplaced.js',
    'vendor/rnl-viewer/solve.js',
    'vendor/rnl-viewer/menubar.js',
  ]) {
    assert.ok(!schematicSrc.includes(forbidden), `schematic.js must not import ${forbidden}`);
    assert.ok(!demoSrc.includes(forbidden), `demo/main.js must not import ${forbidden}`);
  }
  assert.match(schematicSrc, /from '\.\/rnl-commands\.js'/);
  assert.match(demoSrc, /from '\.\.\/studio\/rnl-commands\.js'/);
  // export-image.js stays lazy-imported on demand rather than statically bundled into startup
  assert.doesNotMatch(commandsSrc, /^import\s+.*export-image\.js/m);
  assert.match(commandsSrc, /import\('\.\.\/vendor\/rnl-viewer\/export-image\.js'\)/);
});

test('rnl-commands shortcut resolver handles active ChipDock keys and drops legacy RNL keys', () => {
  const commandsSrc = fs.readFileSync(path.join(ROOT, 'apps/web/studio/rnl-commands.js'), 'utf8');
  // Extract pure resolveSchematicShortcut function without evaluating browser-dependent vendor imports
  const fnMatch = commandsSrc.match(/export function resolveSchematicShortcut[\s\S]*?\n\}/);
  assert.ok(fnMatch, 'resolveSchematicShortcut must be exported in rnl-commands.js');
  const resolveShortcut = new Function('return ' + fnMatch[0].replace(/^export /, ''))();

  assert.equal(resolveShortcut({ key: 'f' }), 'fit');
  assert.equal(resolveShortcut({ key: '0' }), 'fit');
  assert.equal(resolveShortcut({ key: 'g' }), 'toggle-grid');
  assert.equal(resolveShortcut({ key: 'e' }), 'descend');
  assert.equal(resolveShortcut({ key: 'Backspace' }), 'ascend');
  assert.equal(resolveShortcut({ key: 'b', ctrlKey: true }), 'toggle-netlist');
  assert.equal(resolveShortcut({ key: '=', ctrlKey: true }), 'zoom-in');
  assert.equal(resolveShortcut({ key: '-', ctrlKey: true }), 'zoom-out');

  // Typing suppresses bare single-letter shortcuts but allows Ctrl+B
  assert.equal(resolveShortcut({ key: 'f' }, { typing: true }), null);
  assert.equal(resolveShortcut({ key: 'b', ctrlKey: true }, { typing: true }), 'toggle-netlist');

  // Dead RNL keys (1..7 old side panels, Ctrl+Q text edit, Ctrl+F netlist find, F9 desktop solve) are dropped
  for (const dead of [
    { key: '1' },
    { key: '2' },
    { key: '4' },
    { key: 'q', ctrlKey: true },
    { key: 'f', ctrlKey: true },
    { key: 'F9' },
    { key: 'v', ctrlKey: true, shiftKey: true },
  ]) {
    assert.equal(resolveShortcut(dead), null, `legacy key ${JSON.stringify(dead)} must not trigger`);
  }
});

test('rnl-commands arrow-key pan matches vendor drawing.js pan(dx, dy, fraction) 3-arg contract', () => {
  const drawingSrc = fs.readFileSync(path.join(VENDOR_DIR, 'drawing.js'), 'utf8');
  const commandsSrc = fs.readFileSync(path.join(ROOT, 'apps/web/studio/rnl-commands.js'), 'utf8');

  assert.match(drawingSrc, /export function pan\(\s*dx\s*,\s*dy\s*,\s*fraction\s*\)/);
  assert.match(commandsSrc, /pan\(\s*panMove\.dx\s*,\s*panMove\.dy\s*,\s*panMove\.fraction\s*\)/);
  assert.doesNotMatch(commandsSrc, /pan\(\s*dx\s*,\s*dy\s*\)/);

  const fnMatch = commandsSrc.match(/export function resolveSchematicPan[\s\S]*?\n\}/);
  assert.ok(fnMatch, 'resolveSchematicPan must be exported in rnl-commands.js');
  const resolvePan = new Function('return ' + fnMatch[0].replace(/^export /, ''))();

  assert.deepEqual(resolvePan({ key: 'ArrowLeft' }), { dx: -1, dy: 0, fraction: 0.1 });
  assert.deepEqual(resolvePan({ key: 'ArrowRight' }), { dx: 1, dy: 0, fraction: 0.1 });
  assert.deepEqual(resolvePan({ key: 'ArrowUp' }), { dx: 0, dy: -1, fraction: 0.1 });
  assert.deepEqual(resolvePan({ key: 'ArrowDown' }), { dx: 0, dy: 1, fraction: 0.1 });
  assert.deepEqual(resolvePan({ key: 'ArrowRight', shiftKey: true }), { dx: 1, dy: 0, fraction: 0.3 });

  for (const [ev, opts] of [
    [{ key: 'ArrowLeft' }, { typing: true }],
    [{ key: 'ArrowLeft', ctrlKey: true }, undefined],
    [{ key: 'ArrowLeft', metaKey: true }, undefined],
    [{ key: 'ArrowLeft', altKey: true }, undefined],
    [{ key: 'ArrowLeft', defaultPrevented: true }, undefined],
    [{ key: 'ArrowLeft', isComposing: true }, undefined],
    [{ key: 'ArrowLeft', keyCode: 229 }, undefined],
    [{ key: 'a' }, undefined],
  ]) {
    assert.equal(resolvePan(ev, opts), null, `should ignore ${JSON.stringify({ ev, opts })}`);
  }

  const move = resolvePan({ key: 'ArrowRight' });
  const nextX = 0 + move.dx * 800 * move.fraction / 1;
  assert.ok(Number.isFinite(nextX) && nextX === 80);
});

test('every host-to-vendor named import resolves to an actual export in apps/web/vendor/rnl-viewer', () => {
  const walk = (dir, out = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'vendor') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full, out);
      else if (ent.name.endsWith('.js')) out.push(full);
    }
    return out;
  };
  const cache = new Map();
  let checked = 0;
  for (const file of walk(path.join(ROOT, 'apps/web'))) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]*vendor\/rnl-viewer\/[^'"]+)['"]/g)) {
      const target = path.resolve(path.dirname(file), m[2]);
      assert.ok(fs.existsSync(target), `${path.relative(ROOT, file)} imports missing vendor file ${m[2]}`);
      if (!cache.has(target)) cache.set(target, exportedIdentifiers(fs.readFileSync(target, 'utf8')));
      const available = cache.get(target);
      for (const spec of m[1].split(',')) {
        const importedName = spec.trim().split(/\s+as\s+/i)[0]?.trim();
        if (!importedName) continue;
        assert.ok(
          available.has(importedName),
          `${path.relative(ROOT, file)} imports missing export "${importedName}" from ${m[2]}`,
        );
        checked += 1;
      }
    }
  }
  assert.ok(checked >= 40, `expected at least 40 verified host-to-vendor bindings, got ${checked}`);
});
