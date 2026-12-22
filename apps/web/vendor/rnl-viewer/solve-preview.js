// A solve can replace a generated record, remove one in another file and add or move a header.
// Compare against the applied buffers, never the previous preview or an unapplied text box.
import { sameLines } from "./edits.js";
import { exactPathKey, sourcePath } from "./source-path.js";

/** One-based line numbers, including lines that have not been scrolled into view yet. */
function changedRecords(file, applied) {
  const lines = file.text.split(/\r?\n/);
  const before = applied.split("\n");
  // When the bounded line diff gives up on a large replacement, spare unchanged records
  // inside it too. Match the remaining occurrences once each, without quadratic searches.
  const unmatched = new Map();
  const same = sameLines(lines, before, (head, tail) => {
    for (let i = head; i < before.length - tail; i++) {
      const line = before[i];
      unmatched.set(line, (unmatched.get(line) ?? 0) + 1);
    }
  });
  const changed = new Set();
  for (const [first, , last] of file.records) {
    for (let n = first; n <= last; n++) {
      if (same[n - 1] !== -1) continue;
      const line = lines[n - 1];
      const count = unmatched.get(line);
      if (count) unmatched.set(line, count - 1);
      else changed.add(n);
    }
  }
  return changed;
}

/**
 * Use the solver's write set, keyed by request path. Older hosts give only the report and
 * Document: these can decorate the preview but cannot verify a complete write set.
 */
export function solutionOf(document, inputs, written, names = []) {
  const output = new Map();
  const lines = new Map();
  const paths = new Map();
  const byName = new Map();
  for (const file of document.files) {
    const key = exactPathKey(sourcePath(document, file));
    paths.set(key, paths.has(key) ? null : file);
    byName.set(file.name, byName.has(file.name) ? null : file);
  }
  const entries = written
    ? Object.entries(written).map(([path, text]) => [paths.get(exactPathKey(path)), text])
    : names.map(name => [byName.get(name), byName.get(name)?.text]);
  const seen = new Set();
  let complete = !!written && entries.length === names.length;
  for (const [file, text] of entries) {
    if (!file || seen.has(file.path) || !inputs.has(file.path) || typeof text !== "string" || file.text !== text) {
      complete = false;
      continue;
    }
    seen.add(file.path);
    const { applied } = inputs.get(file.path);
    if (text.replace(/\r\n?/g, "\n") === applied) continue;
    output.set(file.path, text);
    lines.set(file.path, changedRecords(file, applied));
  }
  return { inputs, output, lines, complete };
}
