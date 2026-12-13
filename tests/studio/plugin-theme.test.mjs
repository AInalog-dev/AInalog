import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CSS = readFileSync(join(ROOT, 'apps/web/studio/plugins/style.css'), 'utf8');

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
