import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Chunk} from '@codemirror/merge';
import {Text} from '@codemirror/state';
import {diffTexSections} from '../src/renderer/tex-section-diff.mjs';

const heading = '\\section{Introduction}';
const tail = '\\section{Results}';
const config = {override: diffTexSections};
const doc = text => Text.of(text.split('\n'));

test('a rewritten abstract leaves the introduction structurally aligned', () => {
  const left = `\\begin{abstract}\n${'Old words '.repeat(1300)}\n\\end{abstract}\n${heading}\nOld argument.\n${tail}\nData.`;
  const right = `\\begin{abstract}\n${'替换'.repeat(7500)}\n\\end{abstract}\n${heading}\nNew argument.\n${tail}\nUpdated data.`;
  const chunks = Chunk.build(doc(left), doc(right), config);
  assert(chunks.length > 1);
  for (const [text, from, to] of [[left,'fromA','toA'],[right,'fromB','toB']]) {
    for (const anchor of [heading,tail]) {
      const pos = text.indexOf(anchor);
      assert(!chunks.some(chunk => chunk[from] <= pos && pos < chunk[to]), anchor);
    }
  }
});

test('reordered and repeated headings preserve exact patch reconstruction', () => {
  const left = `\\section{A}\none\n\\section{B}\ntwo\n\\section{A}\nlast\n\\section{C}\nthree`;
  const right = `\\section{C}\nchanged\n\\section{A}\nlast\n\\section{B}\ntwo\n\\section{A}\nanother`;
  for (const [a,b] of [[left,right],[right,left],['',left],[left,''],[left,left]]) {
    let position = 0, result = '';
    for (const change of diffTexSections(a,b)) {
      result += a.slice(position,change.fromA) + b.slice(change.fromB,change.toB);
      position = change.toA;
    }
    assert.equal(result + a.slice(position), b);
  }
});
