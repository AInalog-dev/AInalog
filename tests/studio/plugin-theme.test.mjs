import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CSS = readFileSync(join(ROOT, 'apps/web/studio/plugins/style.css'), 'utf8');
const DIALOG = readFileSync(join(ROOT, 'apps/web/studio/plugins/dialog.js'), 'utf8');

test('plugin center resolves ceramic-light and night host tokens', () => {
  assert.match(CSS, /--cg-panel:\s*var\(--cd-surface/);
  assert.match(CSS, /--cg-surface:\s*var\(--cd-surface-subtle/);
  assert.match(CSS, /--cg-line:\s*var\(--cd-line/);
  assert.match(CSS, /--cg-text:\s*var\(--cd-ink/);
  assert.match(CSS, /--cg-muted:\s*var\(--cd-muted/);
  assert.doesNotMatch(CSS, /var\(--surface\b/);
  assert.doesNotMatch(CSS, /var\(--border\b/);
  assert.doesNotMatch(CSS, /#10151e/i);
});

test('plugin apply control is shown before the long diff preview', () => {
  assert.match(CSS, /\.cg-plugin-applybar\s*\{/);
  assert.ok(DIALOG.indexOf('resultHost.append(applyBar)') < DIALOG.indexOf('resultHost.append(renderResult'));
  assert.match(DIALOG, /应用到原理图/);
});
