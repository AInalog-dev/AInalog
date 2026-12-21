// The names of comment files, the viewers' own convention (rnl#1109), not the language's: `<source>.comment.rnl`, or
// `<source>.<label>.comment.rnl` with a label of letters, digits, `-` and `_`, beside the netlist `<source>` they are
// about. A name only makes a file a candidate; what it includes decides (comment-files.js). The ending matches in any
// case on every system, the source part as the file system compares names. This module imports nothing, for its tests.

/** The ending of a comment file's name, compared without case. */
export const SUFFIX = ".comment.rnl";

/** The most candidates looked at for one netlist opened; past them, the page says so and reads none of the rest. */
export const MOST = 32;

const LABEL = /^[A-Za-z0-9_-]+$/;

/** Whether `name`, a file's name, is that of a comment file: something, then `.comment.rnl` in any case. */
export const isCommentFile = (name) => name.length > SUFFIX.length && name.toLowerCase().endsWith(SUFFIX);

/** Whether `label` may be a comment file's label. */
export const isLabel = (label) => LABEL.test(label);

/** The name of the comment file of the netlist named `source`, with `label` or none. */
export const commentName = (source, label = null) => `${source}${label ? `.${label}` : ""}${SUFFIX}`;

/**
 * The netlists a comment file named `name` may be about, by its name: the name without `.comment.rnl`, and, when what
 * that ends in after its last dot is a label, the name without that too, each `{ source, label }`, in that order; none
 * for a name that is not a comment file's. `.comment.rnl` is taken off once: `x.comment.rnl.comment.rnl` is about
 * `x.comment.rnl`, itself a comment file.
 */
export function sourcesOf(name) {
  if (!isCommentFile(name)) return [];
  const prefix = name.slice(0, -SUFFIX.length);
  const out = [{ source: prefix, label: null }];
  const dot = prefix.lastIndexOf(".");
  if (dot > 0 && isLabel(prefix.slice(dot + 1))) out.push({ source: prefix.slice(0, dot), label: prefix.slice(dot + 1) });
  return out;
}

/**
 * The comment files among `names`, the names of the files in the folder of the netlist named `source`, that may be about
 * it: `{ files: [{ name, label }], more }`, the one without a label first, then by name, at most MOST of them; `more`
 * when there were more. With `caseless`, as on Windows and macOS, the source part compares without case.
 */
export function candidates(source, names, caseless) {
  const same = caseless ? (a, b) => a.toLowerCase() === b.toLowerCase() : (a, b) => a === b;
  const found = [];
  for (const name of names) {
    const hit = sourcesOf(name).find((s) => same(s.source, source));
    if (hit) found.push({ name, label: hit.label });
  }
  found.sort((a, b) => (a.label === null) !== (b.label === null) ? (a.label === null ? -1 : 1) : a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { files: found.slice(0, MOST), more: found.length > MOST };
}
