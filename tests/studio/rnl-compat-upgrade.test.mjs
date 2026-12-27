import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  isLegacyRnl03,
  upgradeRnlText03To04,
  upgradeRnlFiles03To04,
  upgradeRnlSnapshot03To04,
} from '../../modules/schematic/rnl-compat-upgrade.js';

const ROOT = resolve(import.meta.dirname, '../..');

test('upgradeRnlText03To04 upgrades single-line and multi-line RNL 0.3 headers idempotently', () => {
  const singleLine = '// @RNL(type="header") { @VERSION("0.3") }\nsimulator lang=spectre\n';
  const upgraded = upgradeRnlText03To04(singleLine);
  assert.match(upgraded, /@VERSION\("0\.4"\);\s*@USE-PACKAGE\(name="rnl-std-all", version="0\.4"\)/);
  assert.equal(isLegacyRnl03(upgraded), false);
  assert.equal(upgradeRnlText03To04(upgraded), upgraded);
});

test('upgradeRnlText03To04 names unnamed symbol pins and rewrites virtual usage :1 refs while preserving @BUNDLE refs', () => {
  const src = `// @RNL(type="header") { @VERSION("0.3") }
// @RNL {
//   %sym = @DEFINE-SYMBOL { (0, 2) @PIN(terminal=1); (0, -2) @PIN(terminal=2); };
//   %in = $IO_PORT @ATTACH &"VIN" => @PLACE(0, 0);
//   %bundle_0 = {#"I1" #"I2"} @BUNDLE;
//   &"VIN" @WIRE {%in:1 %bundle_0:1};
// }`;
  const upgraded = upgradeRnlText03To04(src);
  assert.match(upgraded, /%_pin_1 = \(0, 2\) @PIN\(terminal=1\)/);
  assert.match(upgraded, /%_pin_2 = \(0, -2\) @PIN\(terminal=2\)/);
  assert.match(upgraded, /%in::pin/);
  assert.match(upgraded, /%bundle_0:1/);
});

test('upgradeRnlFiles03To04 drops legacy rnl-std packages only when snapshot contains RNL 0.3 and preserves Map/Uint8Array', () => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const native = enc.encode('// Stage\n// @RNL(type="header") { @VERSION("0.4"); @USE-PACKAGE(name="rnl-std-all", version="0.4") }\n');
  const map = new Map([
    ['cells/Stage.scs', native],
    ['cell.scs', enc.encode('// @RNL(type="header") { @VERSION("0.3"); @USE-PACKAGE(name="rnl-std-spectre", version="0.3", path="rnl-std-spectre.rnl") }\n')],
    ['rnl-std-spectre.rnl', enc.encode('@RNL(type="header") { @VERSION("0.3") }')],
  ]);
  const upgraded = upgradeRnlFiles03To04(map);
  assert.ok(upgraded instanceof Map);
  assert.equal(upgraded.get('cells/Stage.scs'), native);
  assert.equal(upgraded.has('rnl-std-spectre.rnl'), false);
  const cellText = dec.decode(upgraded.get('cell.scs'));
  assert.match(cellText, /@VERSION\("0\.4"\)/);
  assert.match(cellText, /@USE-PACKAGE\(name="rnl-std-spectre", version="0\.4"\)/);

  // Pure 0.4 snapshot is untouched (same reference)
  const v04 = { 'a.scs': '// @RNL(type="header") { @VERSION("0.4") }', 'rnl-std-custom.rnl': '@RNL(type="header") { @VERSION("0.4") }' };
  assert.equal(upgradeRnlFiles03To04(v04), v04);
});

test('upgradeRnlSnapshot03To04 upgrades real immutable library cmos-inverter snapshot cleanly', () => {
  const entry = 'lib/basics/cmos-inverter/schematic/cmos-inverter.scs';
  const snap = {
    entry,
    files: {
      [entry]: readFileSync(resolve(ROOT, entry), 'utf8'),
      'lib/basics/cmos-inverter/schematic/eda-symbol.rnl': readFileSync(
        resolve(ROOT, 'lib/_shared/rnl/382e4b3f831ed39c335518251554643e574f0e13aecf4a3d95d0a2a6ec2d1f2a/eda-symbol.rnl'),
        'utf8',
      ),
      'lib/basics/cmos-inverter/schematic/eda-style.rnl': readFileSync(
        resolve(ROOT, 'lib/_shared/rnl/e80ce64128f088c9a9abd2034d4d7fc31348a5b8b224ad4c6a899e2a6782453d/eda-style.rnl'),
        'utf8',
      ),
    },
  };
  const out = upgradeRnlSnapshot03To04(snap);
  assert.match(out.files[entry], /@VERSION\("0\.4"\)/);
  assert.match(out.files[entry], /%in::pin/);
  assert.match(out.files['lib/basics/cmos-inverter/schematic/eda-symbol.rnl'], /%pin = \(0, 0\) @PIN\(terminal="p"/);
  assert.match(out.files['lib/basics/cmos-inverter/schematic/eda-style.rnl'], /@SELECT-TERMINAL\(recursive=true\) => @SELECT-PIN\(recursive=true\)/);
});

test('upgradeRnlText03To04 preserves placement of $FIGURE attached to literal and named points', () => {
  const src = `// @RNL(type="header") { @VERSION("0.3") }
// @RNL {
//   %symbol = $FIGURE @ATTACH (0, 0) => @SET-SYMBOL $"SYM";
//   %marker_1 = (-25, -7);
//   $FIGURE @ATTACH %marker_1 => @SET-SYMBOL $NO_CONNECT_SYMBOL => @ORIENT("R90");
// }`;
  const upgraded = upgradeRnlText03To04(src);
  assert.match(upgraded, /\$FIGURE @ATTACH \(0, 0\) => @PLACE\(0, 0\) => @SET-SYMBOL \$"SYM"/);
  assert.match(upgraded, /\$FIGURE @ATTACH %marker_1 => @PLACE\(-25, -7\) => @SET-SYMBOL \$NO_CONNECT_SYMBOL/);
});
