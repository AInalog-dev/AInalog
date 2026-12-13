import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChipDockContextPrefix } from '../../apps/web/remote/ai/protocol.js';
import { stripContextPrefix } from '../../apps/web/remote/ai/helpers.js';

test('context prefix with installed plugins is hidden from the user message', () => {
  const prefix = buildChipDockContextPrefix(
    { title: '5T-OTA', project: '5t-ota', cell: 'five-t-ota' },
    {
      plugins: [{
        id: 'com.ainalog.constant-gm-bias',
        version: '1.0.0',
        actions: [{ id: 'generate-bias', target: { selection: 'required', kinds: ['instance'] } }],
      }],
      builtinProjects: [{ project: '5t-ota', label: '5T-OTA' }],
    },
  );
  assert.match(prefix, /已安装电路插件：/);
  assert.equal(stripContextPrefix(prefix + '你又画哪去了'), '你又画哪去了');
});

test('context prefix without plugins still strips completely', () => {
  const prefix = buildChipDockContextPrefix({ title: 'RC' }, { builtinProjects: [] });
  assert.equal(stripContextPrefix(prefix + '继续'), '继续');
});
