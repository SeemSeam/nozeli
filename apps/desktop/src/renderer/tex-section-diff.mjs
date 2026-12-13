import { Change, diff } from '@codemirror/merge';

// Match complete source lines, so the unchanged heading keeps its exact offsets.
function headings(text) {
  const entries = new Map();
  const anchors = /^[\t ]*\\begin\{(verbatim\*?|Verbatim|lstlisting|minted|comment)\}[^\n]*(?:\n|$)[\s\S]*?(?:^[\t ]*\\end\{\1\}[^\n]*(?:\n|$)|(?![\s\S]))|^[\t ]*(?:\\(?:chapter|section|subsection|subsubsection|paragraph)\*?(?=[\t ]*[[{])[^\n]*|\\(?:begin|end)\{(?:abstract|document)\}[\t ]*)(?:\n|$)/gm;
  for (const match of text.matchAll(anchors)) {
    if (match[1]) continue;
    const line = match[0];
    if (entries.has(line)) entries.set(line, null);
    else entries.set(line, match.index);
  }
  return entries;
}

export function diffTexSections(left, right) {
  const config = { scanLimit: 5000, timeout: 40 };
  if (left === right) return [];
  const rightHeadings = headings(right), pairs = [];
  for (const [line, fromA] of headings(left)) {
    const fromB = rightHeadings.get(line);
    if (fromA != null && fromB != null) pairs.push({ fromA, fromB, length: line.length });
  }
  // Discard all anchors involved in a reorder rather than guessing which moved.
  let nextB = Infinity;
  for (let i = pairs.length - 1; i >= 0; i--) {
    const pair = pairs[i];
    pair.inOrder = pair.fromB < nextB;
    nextB = Math.min(nextB, pair.fromB);
  }
  const changes = [];
  let startA = 0, startB = 0, previousB = -1;
  const append = (endA, endB) => {
    const a = left.slice(startA, endA), b = right.slice(startB, endB);
    if (a === b) return;
    for (const change of diff(a, b, config)) {
      changes.push(new Change(change.fromA + startA, change.toA + startA, change.fromB + startB, change.toB + startB));
    }
  };
  for (const pair of pairs) {
    const before = previousB;
    previousB = Math.max(previousB, pair.fromB);
    if (!pair.inOrder || pair.fromB <= before) continue;
    append(pair.fromA, pair.fromB);
    startA = pair.fromA + pair.length;
    startB = pair.fromB + pair.length;
  }
  append(left.length, right.length);
  return changes;
}
