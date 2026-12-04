import assert from 'node:assert/strict';
import test from 'node:test';

import { buildImportedRnlSource, isCircuitFileName } from '../../apps/web/studio/project-import.js';
import { hasPrivatePaths, sanitizeForPublicLibrary } from '../../apps/web/studio/import-actions.js';
import { probeSpiceOwlConnector } from '../../apps/web/remote/spiceowl-connector.js';
import { mapSpiceOwlEventToCoDesign } from '../../apps/web/remote/ai/protocol.js';
import { shortFileName } from '../../apps/web/library/history-diff.js';
import { verilogaModuleBasename } from '../../apps/web/library/veriloga.js';

test('Windows absolute PDK paths (drive backslash, drive slash, UNC) resolve to browser RNL stubs', async () => {
  const netlist = [
    'simulator lang=spectre',
    'include "C:\\Users\\ZhangSan\\pdk\\tsmc28\\models.scs" section=tt',
    'include "D:/models/nmos.scs" section=ss',
    'include "\\\\eda-nas\\pdk\\sky130\\models.scs"',
    'M1 (vout vin 0 0) nch w=1u l=30n',
  ].join('\r\n');
  const src = buildImportedRnlSource({ entryPath: 'ota.scs', fileName: 'ota.scs', text: netlist });
  const stub1 = await src.read('C:\\Users\\ZhangSan\\pdk\\tsmc28\\models.scs');
  assert.match(stub1, /section tt/);
  const stub2 = await src.read('D:/models/nmos.scs');
  assert.match(stub2, /section ss/);
  const stub3 = await src.read('\\\\eda-nas\\pdk\\sky130\\models.scs');
  assert.match(stub3, /External remote PDK include placeholder/);
});

test('Windows backslash paths respect sensitive-file filtering and private-path redaction', () => {
  assert.equal(isCircuitFileName('C:\\Users\\Alice\\.env.scs'), false);
  assert.equal(isCircuitFileName('C:\\Users\\Alice\\id_rsa.scs'), false);
  assert.equal(isCircuitFileName('C:\\Users\\Alice\\ota5t.scs'), true);

  const winNetlist = 'include "C:\\Users\\ZhangSan\\pdk\\models.scs"\n// C:\\Users\\ZhangSan\\notes.txt\n';
  assert.equal(hasPrivatePaths(winNetlist), true);
  const sanitized = sanitizeForPublicLibrary(winNetlist);
  assert.equal(sanitized.includes('ZhangSan'), false);
  assert.match(sanitized, /redacted remote server include/);
  assert.match(sanitized, /<remote-path>/);
});

test('probeSpiceOwlConnector resolves concurrently on Windows fallback port even when 8765 stalls', async () => {
  const started = Date.now();
  const fakeFetch = async (url, init) => {
    if (url.includes(':8765/')) {
      // Simulate slow Windows ECONNREFUSED stall on excluded port 8765
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('ECONNREFUSED')), 800);
        init?.signal?.addEventListener?.('abort', () => { clearTimeout(t); reject(new Error('aborted')); });
      });
    }
    if (url.includes(':18765/')) {
      return {
        ok: true,
        async json() {
          return { ok: true, product: 'spiceowl', port: 18765, version: '0.3.0a1', capabilities: {} };
        },
      };
    }
    throw new Error('ECONNREFUSED');
  };
  const info = await probeSpiceOwlConnector({ ports: [8765, 18765, 28765], timeout: 900, fetcher: fakeFetch });
  const elapsed = Date.now() - started;
  assert.equal(info?.ready, true);
  assert.equal(info?.port, 18765);
  assert.ok(elapsed < 400, `expected concurrent probe < 400ms, got ${elapsed}ms`);
});

test('Frontend basename helpers extract clean filenames from Windows backslash paths', () => {
  const ev = mapSpiceOwlEventToCoDesign({
    method: 'item/completed',
    params: {
      item: {
        type: 'fileChange',
        changes: [{ kind: 'modify', path: 'C:\\Users\\Alice\\proj\\ota5t.scs' }],
      },
    },
  });
  assert.equal(ev?.changes?.[0]?.target, 'ota5t.scs');
  assert.equal(shortFileName('b\\projects\\ota\\ota5t.scs'), 'ota5t.scs');
  assert.equal(verilogaModuleBasename('C:\\Users\\Alice\\vco_core.va'), 'vco_core');
});
