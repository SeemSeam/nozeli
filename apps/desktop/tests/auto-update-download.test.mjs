import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {archiveResponse} from '../src/main/auto-update-download.mjs';
import {downloadFile, MAX_ARCHIVE} from '../src/main/auto-update-files.mjs';
import {AutoUpdater, selectRelease} from '../src/main/auto-update.mjs';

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
  ['changed total', () => partial(part, 1, part + 2)],
  ['unexpected full response', () => new Response('archive')],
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

test('416 retries once without Range and discards the probe body', async () => {
  const probe = new Response('not available', {status: 416});
  const calls = [];
  const response = await archiveResponse(async (_, range) => {
    calls.push(range);
    return range ? probe : new Response('whole');
  }, AbortSignal.timeout(5000));
  assert.deepEqual(calls, [`bytes=0-${part - 1}`, undefined]);
  assert.ok(probe.bodyUsed);
  assert.equal(await response.text(), 'whole');
});

test('reject malformed or over-limit totals before scheduling peers', async () => {
  for (const total of ['*', '1/2', 0, MAX_ARCHIVE + 1]) {
    await assert.rejects(archiveResponse(async () => partial(0, 1, total), AbortSignal.timeout(5000)), /archive size/);
  }
});

for (const cancel of [true, false]) test(cancel ? 'user cancellation stops all peers' : 'a bad range aborts peers without masking the error as cancellation', async () => {
  const controller = new AbortController();
  const total = 12 * part;
  let active = 0, launched = 0;
  const response = await archiveResponse(async (signal, range) => {
    if (range.startsWith('bytes=0-')) return partial(0, part, total);
    launched++;
    if (launched === 8 && !cancel) return partial(0, part, total);
    return new Promise((resolve, reject) => {
      active++;
      signal.addEventListener('abort', () => { active--; reject(signal.reason); }, {once: true});
      if (launched === 8) controller.abort();
    });
  }, controller.signal);
  await response.body.next();
  await assert.rejects(response.body.next(), cancel ? {name: 'AbortError'} : /Unexpected update range/);
  assert.equal(launched, 8);
  assert.equal(active, 0);
  assert.equal(controller.signal.aborted, cancel);
});

const channels = [['darwin', 'arm64', 'macos-arm64.zip'], ['linux', 'x64', 'linux-x64.tar.gz'], ['win32', 'x64', 'windows-x64.zip']];
const base = 'https://github.com/SeemSeam/nozeli/releases/download/v1.0.1/';
const feed = [{tag_name: 'v1.0.1', assets: [...channels.map(([, , suffix]) => 'Nozeli-1.0.1-' + suffix), 'SHA256SUMS.txt'].map(name => ({name, browser_download_url: base + name}))}];
for (const [platform, arch, suffix] of channels) test(`${suffix}: ordered ranges reach the host writer with full hash and progress`, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nozeli-parts-')));
  t.after(() => fs.rm(root, {force: true, recursive: true}));
  const file = path.join(root, 'archive');
  const release = selectRelease(feed, '1.0.0', platform, arch);
  const data = Buffer.alloc(10 * part + 7);
  for (let start = 0; start < data.length; start += part) data.fill(start / part, start, Math.min(start + part, data.length));
  const expected = crypto.createHash('sha256').update(data).digest('hex');
  let active = 0, peak = 0, progress;
  const updater = new AutoUpdater({currentVersion: '1.0.0', appRoot: root, stateDir: root, enabled: false, dependencies: {fetch: async (url, options) => {
    assert.equal(url, base + 'Nozeli-1.0.1-' + suffix);
    assert.equal(options.credentials, 'omit');
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(options.headers.Range).map(Number);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return partial(start, end - start + 1, data.length);
  }}});
  const signal = AbortSignal.timeout(10000);
  const fetchArchive = () => archiveResponse((transfer, range) => updater.request(release.archive, 'asset', transfer, range), signal);
  await downloadFile({response: await fetchArchive(), file, expected, signal, onProgress(value) {
    assert.ok(value.received > (progress?.received || 0));
    progress = value;
  }});
  assert.equal(peak, 8);
  assert.deepEqual(progress, {received: data.length, total: data.length});
  assert.deepEqual(await fs.readFile(file), data);
  const bad = file + '-bad';
  await assert.rejects(downloadFile({response: await fetchArchive(), file: bad, expected: '0'.repeat(64), signal}), process.platform === 'win32' ? {code: 'FS_CANDIDATE_CONFLICT'} : /SHA256/);
  await assert.rejects(fs.access(bad), {code: 'ENOENT'});
});
