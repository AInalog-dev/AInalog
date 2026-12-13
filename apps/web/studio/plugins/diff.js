// Small dependency-free line diff used by the plugin preview. It is intentionally conservative:
// very large documents fall back to a whole-block replacement preview rather than freezing the UI.
const MAX_CELLS = 4_000_000;

function splitLines(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').split('\n');
}

export function diffLines(before, after) {
  const a = splitLines(before);
  const b = splitLines(after);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix
    && suffix < b.length - prefix
    && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const left = a.slice(prefix, a.length - suffix);
  const right = b.slice(prefix, b.length - suffix);
  const result = [];
  for (let i = 0; i < prefix; i += 1) result.push({type: 'same', text: a[i]});

  if (left.length * right.length > MAX_CELLS) {
    for (const text of left) result.push({type: 'remove', text});
    for (const text of right) result.push({type: 'add', text});
  } else {
    const width = right.length + 1;
    const table = new Uint32Array((left.length + 1) * width);
    for (let i = left.length - 1; i >= 0; i -= 1) {
      for (let j = right.length - 1; j >= 0; j -= 1) {
        table[i * width + j] = left[i] === right[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < left.length && j < right.length) {
      if (left[i] === right[j]) {
        result.push({type: 'same', text: left[i]});
        i += 1;
        j += 1;
      } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
        result.push({type: 'remove', text: left[i]});
        i += 1;
      } else {
        result.push({type: 'add', text: right[j]});
        j += 1;
      }
    }
    while (i < left.length) {
      result.push({type: 'remove', text: left[i]});
      i += 1;
    }
    while (j < right.length) {
      result.push({type: 'add', text: right[j]});
      j += 1;
    }
  }

  for (let i = a.length - suffix; i < a.length; i += 1) result.push({type: 'same', text: a[i]});
  return result;
}

export function diffStats(lines) {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.type === 'add') added += 1;
    else if (line.type === 'remove') removed += 1;
  }
  return {added, removed};
}
