// In-memory RNL 0.3 -> 0.4 compatibility upgrader for RNL Core 0.6.x+.
// Preserves immutable versioned engineering libraries (`lib/`, `projects/`) on disk
// while allowing them to build, render, select, probe, and comment cleanly on RNL 0.4.

const VERSION_03_RE = /@VERSION\s*\(\s*"0\.3"\s*\)/;
const STD_PACKAGE_BASENAME_RE = /^rnl-std.*\.rnl$/i;

const STANDARD_VIRTUAL_ROLES = new Map([
  ['$GROUND', ['p']],
  ['$SUPPLY', ['p']],
  ['$IO_PORT', ['p']],
  ['$BIAS', ['p']],
  ['$NET_LABEL', ['p']],
  ['$NO_CONNECT', ['t']],
  ['$JUNCTION', ['p']],
  ['$CURRENT_ARROW', ['p']],
]);

const STANDARD_VIRTUAL_SYMBOL_ROLES = new Map([
  ['$GROUND_SYMBOL', ['p']],
  ['$NAMED_GROUND_SYMBOL', ['p']],
  ['$SUPPLY_SYMBOL', ['p']],
  ['$BIAS_SYMBOL', ['p']],
  ['$IO_PORT_SYMBOL', ['p']],
  ['$NET_LABEL_SYMBOL', ['p']],
  ['$NO_CONNECT_SYMBOL', ['t']],
  ['$JUNCTION_SYMBOL', ['p']],
  ['$CURRENT_ARROW_SYMBOL', ['p']],
]);

export function isLegacyRnl03(text) {
  return typeof text === 'string' && VERSION_03_RE.test(text);
}

export function isLegacyStdPackagePath(filePath) {
  const name = String(filePath || '').split(/[\\/]/).pop() || '';
  return STD_PACKAGE_BASENAME_RE.test(name);
}

function findMatchingBrace(text, openIdx) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function upgradeSymbolPins(body, roles) {
  let pinIndex = 0;
  return body.replace(
    /(=)?([ \t]*)(\(\s*[-+\d.eE]+\s*,\s*[-+\d.eE]+\s*\)\s*@PIN\s*\([^)]*\))/g,
    (match, eq, ws, pinExpr) => {
      if (eq) return match; // Already named (`%foo = (x, y) @PIN(...)`)
      pinIndex += 1;
      let fixedPin = pinExpr;
      if (roles) {
        fixedPin = fixedPin.replace(/\bterminal\s*=\s*\[([^\]]+)\]/, (_, listStr) => {
          const mapped = listStr.split(',').map((item) => {
            const idx = Number(item.trim());
            if (Number.isInteger(idx) && idx >= 1 && idx <= roles.length) {
              return JSON.stringify(roles[idx - 1]);
            }
            return item.trim();
          });
          return `terminal=[${mapped.join(', ')}]`;
        });
        fixedPin = fixedPin.replace(/\bterminal\s*=\s*(\d+)\b/, (tm, numStr) => {
          const idx = Number(numStr);
          if (idx >= 1 && idx <= roles.length) {
            return `terminal=${JSON.stringify(roles[idx - 1])}`;
          }
          return tm;
        });
        const pinName = pinIndex === 1 ? '%pin' : `%_pin_${pinIndex}`;
        return `${ws}${pinName} = ${fixedPin}`;
      }
      return `${ws}%_pin_${pinIndex} = ${fixedPin}`;
    },
  );
}

function rewriteDefineSymbolBlocks(text, symbolRoleNames) {
  const re = /((?:[$%][A-Za-z0-9_]*)\s*=\s*)?@DEFINE-SYMBOL(?:\s*\([^)]*\))?\s*\{/g;
  let result = '';
  let cursor = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    const openBrace = match.index + match[0].length - 1;
    const closeBrace = findMatchingBrace(text, openBrace);
    if (closeBrace < 0) break;
    const lhs = match[1] ? match[1].trim().replace(/\s*=$/, '') : '';
    const roles = symbolRoleNames.get(lhs) || null;
    const body = text.slice(openBrace + 1, closeBrace);
    const updatedBody = upgradeSymbolPins(body, roles);
    result += text.slice(cursor, openBrace + 1) + updatedBody + '}';
    cursor = closeBrace + 1;
    re.lastIndex = cursor;
  }
  return cursor === 0 ? text : result + text.slice(cursor);
}

export function upgradeRnlText03To04(text) {
  if (!isLegacyRnl03(text)) return text;

  let out = text.replace(/@VERSION\s*\(\s*"0\.3"\s*\)/g, '@VERSION("0.4")');

  // 0. RNL 0.4 ignores @RNL on line 1 of a host netlist file (SPICE title card rule, RNL0014).
  const isPackage = /@PACKAGE\s*\(/.test(out);
  if (!isPackage && /^\s*(?:\/\/|\*)\s*@RNL\b/.test(out)) {
    const prefix = /^\s*\*/.test(out) ? '* ' : '// ';
    out = `${prefix}RNL 0.4 compatibility header\n${out}`;
  }

  // 1. Rewrite standard package imports to bundled RNL 0.4 packages.
  out = out.replace(/@USE-PACKAGE\s*\(([^)]*)\)/g, (match, inner) => {
    const nameMatch = inner.match(/name\s*=\s*"([^"]+)"/);
    if (!nameMatch) return match;
    let name = nameMatch[1];
    if (name === 'rnl-std') name = 'rnl-std-all';
    if (name.startsWith('rnl-std')) {
      return `@USE-PACKAGE(name="${name}", version="0.4")`;
    }
    return match;
  });

  // 2. Ensure explicit standard package imports (RNL 0.4 does not auto-expose stdlib).
  const hasStdUse = /@USE-PACKAGE\s*\([^)]*name\s*=\s*"rnl-std/.test(out);
  if (isPackage && !hasStdUse) {
    out = out.replace(
      /(@PACKAGE\s*\([^)]*\))\s*;?/,
      '$1; @USE-PACKAGE(name="rnl-std-basic", version="0.4");',
    );
    out = out.replace(/;\s*;\s*/g, '; ');
  } else if (!isPackage && !hasStdUse) {
    out = out.replace(
      /(@VERSION\s*\(\s*"0\.4"\s*\))\s*(;?)/,
      (_, ver, semi) => `${ver}; @USE-PACKAGE(name="rnl-std-all", version="0.4")${semi}`,
    );
  }

  // 2b. Map removed RNL 0.3 keywords & semantic aliases to RNL 0.4 equivalents.
  if (!isPackage) {
    out = out.replace(/\$CURRENT_MIRROR\b/g, '$CURRENT_MIRROR_N');
    out = out.replace(/@ROUTE\b(?!-)/g, '@ROUTE-NET');
    out = out.replace(/@UNROUTE\b(?!-)/g, '@UNROUTE-NET');
  }

  // 3. Collect custom @DEFINE(roles=[...]) definitions and virtual usages.
  const defineRoles = new Map();
  const defRe = /([%$][A-Za-z0-9_]+)\s*=\s*@DEFINE\s*\(\s*roles\s*=\s*\[([\s\S]*?)\]\s*\)/g;
  let dm;
  while ((dm = defRe.exec(out)) !== null) {
    const roleNames = [];
    for (const rm of dm[2].matchAll(/\[\s*"([^"]+)"/g)) roleNames.push(rm[1]);
    if (roleNames.length > 0) defineRoles.set(dm[1], roleNames);
  }

  const virtualVars = new Set();
  const varToRoles = new Map();
  const vRe = /%([A-Za-z0-9_]+)\s*=\s*([%$][A-Za-z0-9_]+)\s*@ATTACH\b/g;
  let vm;
  while ((vm = vRe.exec(out)) !== null) {
    const varName = vm[1];
    const defName = vm[2];
    if (STANDARD_VIRTUAL_ROLES.has(defName)) {
      virtualVars.add(varName);
      varToRoles.set(varName, STANDARD_VIRTUAL_ROLES.get(defName));
    } else if (defineRoles.has(defName)) {
      virtualVars.add(varName);
      varToRoles.set(varName, defineRoles.get(defName));
    }
  }

  const symbolRoleNames = new Map(STANDARD_VIRTUAL_SYMBOL_ROLES);
  const setSymRe = /%([A-Za-z0-9_]+)\s*@SET-SYMBOL\s+([%$][A-Za-z0-9_]+)/g;
  let sm;
  while ((sm = setSymRe.exec(out)) !== null) {
    if (varToRoles.has(sm[1])) symbolRoleNames.set(sm[2], varToRoles.get(sm[1]));
  }

  // 4. Upgrade @PIN declarations inside @DEFINE-SYMBOL blocks.
  out = rewriteDefineSymbolBlocks(out, symbolRoleNames);

  // 5. Upgrade package-level rules ($NAMED_GROUND_NET_SET, recursive=true, $PIN_SQUARE).
  if (isPackage) {
    out = out.replace(/\$NAMED_GROUND_NET_SET\b/g, '$GROUND_NET_SET');
    out = out.replace(
      /@SELECT-(INSTANCE|USAGE|TERMINAL|NET|WIRE|LABEL|ANNOTATION|ANCESTOR-USAGE)(\s*\(([^)]*)\))?/g,
      (match, kind, parens, inner) => {
        if (parens) {
          if (/\brecursive\s*=/.test(inner)) return match;
          return `@SELECT-${kind}(${inner}, recursive=true)`;
        }
        return `@SELECT-${kind}(recursive=true)`;
      },
    );
    if (/\$PIN_SQUARE\s*=\s*@DEFINE/.test(out)) {
      out = out.replace(
        /\$PIN_SQUARE\s*=\s*@DEFINE\s*\(\s*roles\s*=\s*\[\["t",\s*\["terminal",\s*"usage",\s*"point"\]\]\]\s*\)/,
        '$PIN_SQUARE = @DEFINE(roles=[["t", ["pin", "terminal", "usage", "point"]]])',
      );
      out = out.replace(
        /\$PIN_TERMINAL_SET\s*=\s*#\s*@SELECT-TERMINAL\(recursive=true\)\s*;/,
        '$PIN_TERMINAL_SET = # @SELECT-TERMINAL(recursive=true) => @SELECT-PIN(recursive=true);',
      );
      out = out.replace(
        /(#\s*@SELECT-TERMINAL\([^)]*\))\s*=>\s*@REMOVE-FROM\s+\$PIN_TERMINAL_SET/g,
        '$1 => @SELECT-PIN(recursive=true) => @REMOVE-FROM $PIN_TERMINAL_SET',
      );
    }
  }

  // 6. Rewrite positional virtual usage pin refs (`%port:1` -> `%port::pin`), leaving @BUNDLE intact.
  if (virtualVars.size > 0) {
    out = out.replace(/%([A-Za-z0-9_]+):1\b/g, (match, name) => (
      virtualVars.has(name) ? `%${name}::pin` : match
    ));
  }

  // 7. Preserve RNL 0.3 point-attached figure placement ($FIGURE / $ARROW / $SPDT_SWITCH @ATTACH point).
  // In RNL 0.4 these definitions emit solver @ALIGN constraints instead of an immediate @PLACE.
  if (!isPackage && /\$(?:FIGURE|ARROW|SPDT_SWITCH)\s*@ATTACH\b/.test(out)) {
    const pointVars = new Map();
    const ptRe = /%([A-Za-z0-9_]+)\s*=\s*(\(\s*[-+\d.eE]+\s*,\s*[-+\d.eE]+\s*\))/g;
    let pm;
    while ((pm = ptRe.exec(out)) !== null) pointVars.set(pm[1], pm[2]);

    out = out.replace(
      /(\$(?:FIGURE|ARROW|SPDT_SWITCH)\s*@ATTACH\s*)(\(\s*[-+\d.eE]+\s*,\s*[-+\d.eE]+\s*\))(?!\s*=>\s*@PLACE\b)/g,
      '$1$2 => @PLACE$2',
    );
    if (pointVars.size > 0) {
      out = out.replace(
        /(\$(?:FIGURE|ARROW|SPDT_SWITCH)\s*@ATTACH\s*%([A-Za-z0-9_]+))(?!\s*=>\s*@PLACE\b)/g,
        (match, head, varName) => (pointVars.has(varName) ? `${head} => @PLACE${pointVars.get(varName)}` : match),
      );
    }
  }

  return out;
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();

function decodeValue(value) {
  if (typeof value === 'string') return { text: value, binary: false };
  if (value instanceof Uint8Array) return { text: decoder.decode(value), binary: true };
  if (ArrayBuffer.isView(value)) {
    return { text: decoder.decode(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)), binary: true };
  }
  return { text: null, binary: false };
}

export function upgradeRnlFiles03To04(files) {
  if (!files) return files;
  const isMap = files instanceof Map;
  const entries = isMap ? [...files.entries()] : Object.entries(files);
  const decoded = entries.map(([key, value]) => ({ key, value, ...decodeValue(value) }));
  const hasAnyLegacy03 = decoded.some((item) => item.text !== null && isLegacyRnl03(item.text));
  if (!hasAnyLegacy03) return files;

  const out = isMap ? new Map() : {};
  for (const item of decoded) {
    if (isLegacyStdPackagePath(item.key)) continue;
    let nextValue = item.value;
    if (item.text !== null && isLegacyRnl03(item.text)) {
      const upgraded = upgradeRnlText03To04(item.text);
      nextValue = item.binary ? encoder.encode(upgraded) : upgraded;
    }
    if (isMap) out.set(item.key, nextValue);
    else out[item.key] = nextValue;
  }
  return out;
}

export function upgradeRnlSnapshot03To04(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  if (!snapshot.files) return snapshot;
  const upgradedFiles = upgradeRnlFiles03To04(snapshot.files);
  if (upgradedFiles === snapshot.files) return snapshot;
  return { ...snapshot, files: upgradedFiles };
}
