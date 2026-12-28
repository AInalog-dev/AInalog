// Final netlist validation against the vendored RNL core before a plugin edit is committed.
// The core is authoritative: a candidate with an error or fatal diagnostic never reaches the editor.
import {loadCore} from '../../vendor/rnl-viewer/core/core.js';
import {upgradeRnlFiles03To04} from '../../../../modules/schematic/rnl-compat-upgrade.js';

const WASM_URL = new URL('../../vendor/rnl-viewer/core/rnl_runtime_wasm.wasm', import.meta.url);
let corePromise = null;

async function core() {
  if (!corePromise) {
    corePromise = Promise.resolve().then(() => loadCore(WASM_URL)).catch((err) => {
      corePromise = null;
      throw err;
    });
  }
  return corePromise;
}

function diagnosticText(diagnostic) {
  const where = diagnostic?.line ? `第 ${diagnostic.line} 行：` : '';
  return `${where}${diagnostic?.message || diagnostic?.text || '网表错误'}`;
}

/**
 * Build a candidate in the RNL core. Returns {ok, failed, diagnostics, errors}.
 * `supportFiles` may map additional absolute paths to text.
 */
export async function validateCandidate({entry = '/plugin-preview.scs', text, supportFiles = {}, dialect = 'spectre'} = {}) {
  if (typeof text !== 'string' || !text.trim()) return {ok: false, failed: 'empty', diagnostics: [], errors: ['候选网表为空。']};
  const files = upgradeRnlFiles03To04({...supportFiles, [entry]: text});
  const instance = await core();
  const doc = instance.build({entry, files, dialect});
  const diagnostics = Array.isArray(doc?.diagnostics) ? doc.diagnostics : [];
  const errors = diagnostics
    .filter((diagnostic) => diagnostic?.severity === 'error' || diagnostic?.severity === 'fatal')
    .map(diagnosticText);
  if (doc?.failed) errors.unshift(String(doc.failed));
  return {
    ok: !doc?.failed && errors.length === 0,
    failed: doc?.failed || null,
    diagnostics,
    errors,
  };
}
