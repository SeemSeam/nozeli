import test from 'node:test';
import assert from 'node:assert/strict';
import {archiveResponse} from '../src/main/auto-update-download.mjs';

const part = 512 * 1024;
function partial(start, length, total, bytes = length) {
  return new Response(Buffer.alloc(bytes, start / part), {status: 206,
    headers: {'Content-Range': `bytes ${start}-${start + length - 1}/${total}`}});
}

test('out-of-order replies preserve archive bytes including a short tail', async () => {
  const total = 2 * part + 7;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const response = await archiveResponse(async (signal, range) => {
    const [, start, end] = range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
    if (start === part) await held;
    if (start === 2 * part) release();
    return partial(start, end - start + 1, total);
  }, AbortSignal.timeout(5000));
  const chunks = [];
  for await (const chunk of response.body) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), Buffer.concat([Buffer.alloc(part), Buffer.alloc(part, 1), Buffer.alloc(7, 2)]));
});

test('servers ignoring Range return the entire archive without a second download', async () => {
  let calls = 0;
  const response = await archiveResponse(async () => { calls++; return new Response('archive'); }, new AbortController().signal);
  assert.equal(await response.text(), 'archive');
  assert.equal(calls, 1);
});

for (const [name, invalid] of [
  ['wrong offset', () => partial(0, 1, part + 1)],
  ['truncated', () => partial(part, 1, part + 1, 0)],
  ['oversized', () => partial(part, 1, part + 1, 2)]
]) test(`reject ${name} part before it reaches the writer`, async () => {
  let first = true;
  const response = await archiveResponse(async () => {
    if (!first) return invalid();
    first = false;
    return partial(0, part, part + 1);
  }, new AbortController().signal);
  await response.body.next();
  await assert.rejects(response.body.next(), /update range/);
});
