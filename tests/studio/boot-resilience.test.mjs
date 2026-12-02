import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  fetchWithRetry,
  importWithRetry,
  isTransientModuleError,
} from '../../apps/web/studio/import-retry.js';
import { stylesheet } from '../../apps/web/studio/styles.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('importWithRetry recovers from transient dynamic module fetch errors using cache-busted retries', async () => {
  const retryUrls = [];
  const retries = [];
  let primaryCalls = 0;

  const mod = await importWithRetry(
    async () => {
      primaryCalls += 1;
      throw new TypeError('Failed to fetch dynamically imported module: https://chipdock-dev.github.io/ChipDock/demo/main.js?v=e50e585c');
    },
    'https://chipdock-dev.github.io/ChipDock/demo/main.js?v=e50e585c',
    {
      retries: 2,
      baseDelayMs: 1,
      onRetry: (attempt) => retries.push(attempt),
      importImpl: async (href) => {
        retryUrls.push(href);
        if (retryUrls.length === 1) {
          throw new TypeError('Importing a module script failed.');
        }
        return { mountStudio: 'ok' };
      },
    },
  );

  assert.equal(mod.mountStudio, 'ok');
  assert.equal(primaryCalls, 1);
  assert.deepEqual(retries, [1, 2]);
  assert.equal(retryUrls.length, 2);
  assert.match(retryUrls[0], /v=e50e585c&_retry=1_/);
  assert.match(retryUrls[1], /v=e50e585c&_retry=2_/);
});

test('importWithRetry fails fast on non-transient syntax or logic errors', async () => {
  let retryCalls = 0;
  await assert.rejects(
    importWithRetry(
      async () => {
        throw new SyntaxError('Unexpected token');
      },
      'https://chipdock-dev.github.io/ChipDock/demo/main.js',
      {
        retries: 2,
        baseDelayMs: 1,
        importImpl: async () => {
          retryCalls += 1;
          return {};
        },
      },
    ),
    /Unexpected token/,
  );
  assert.equal(retryCalls, 0);
  assert.equal(isTransientModuleError(new TypeError('Failed to fetch dynamically imported module: https://x/y.js')), true);
  assert.equal(isTransientModuleError(new SyntaxError('Unexpected token')), false);
});

test('fetchWithRetry retries transient network/5xx errors and stops immediately on 404', async () => {
  let calls = 0;
  const okResp = await fetchWithRetry('https://chipdock-dev.github.io/ChipDock/vendor/rnl-viewer/index.html', {}, {
    retries: 2,
    baseDelayMs: 1,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return { ok: false, status: 503 };
      return { ok: true, status: 200 };
    },
  });
  assert.equal(okResp.status, 200);
  assert.equal(calls, 2);

  let notFoundCalls = 0;
  const nfResp = await fetchWithRetry('https://chipdock-dev.github.io/ChipDock/missing.html', {}, {
    retries: 2,
    baseDelayMs: 1,
    fetchImpl: async () => {
      notFoundCalls += 1;
      return { ok: false, status: 404 };
    },
  });
  assert.equal(nfResp.status, 404);
  assert.equal(notFoundCalls, 1);
});

test('stylesheet() reuses existing cache-busted <link> instead of injecting stale duplicate', async () => {
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  const appended = [];
  const themeUrl = new URL('../../apps/web/studio/theme.css', import.meta.url).href;
  const existingLink = {
    rel: 'stylesheet',
    href: themeUrl + '?v=abc12345',
    sheet: { cssRules: [] },
  };
  globalThis.location = { href: themeUrl };
  globalThis.document = {
    querySelectorAll: () => [existingLink],
    createElement: () => ({ addEventListener() {} }),
    head: { append: (n) => appended.push(n) },
  };
  try {
    await stylesheet('./theme.css');
    assert.equal(appended.length, 0, 'existing cache-busted stylesheet must be reused');
  } finally {
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
  }
});

test('boot.js and demo/main.js wire importWithRetry and avoid TDZ in pagehide cleanup', () => {
  const bootSrc = fs.readFileSync(path.join(ROOT, 'apps/web/studio/boot.js'), 'utf8');
  assert.match(bootSrc, /importWithRetry\s*\(\s*\(\)\s*=>\s*import\('\.\.\/demo\/main\.js'\)/);
  assert.match(bootSrc, /importWithRetry\s*\(\s*\(\)\s*=>\s*import\('\.\/schematic\.js'\)/);
  assert.match(bootSrc, /fetchWithRetry\s*\(/);

  const demoSrc = fs.readFileSync(path.join(ROOT, 'apps/web/demo/main.js'), 'utf8');
  assert.match(demoSrc, /importWithRetry\s*\(\s*\(\)\s*=>\s*import\('\.\.\/remote\/ai-slot\.js'\)/);
  assert.doesNotMatch(demoSrc, /aiLoader\.dispose\(\)/, 'pagehide must guard aiLoader with optional chaining');
  assert.match(demoSrc, /aiLoader\?\.dispose\(\)/);
  assert.doesNotMatch(demoSrc, /project:\s*'rc-smoke'/, 'stale rc-smoke entry must not appear in builtinProjects');
});
