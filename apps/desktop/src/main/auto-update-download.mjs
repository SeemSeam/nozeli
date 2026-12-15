import {MAX_ARCHIVE} from './auto-update-files.mjs';

const PART = 512 * 1024;
const PARALLEL = 8;

async function readPart(response, start, end, total) {
  if (response.status !== 206 || response.headers.get('content-range') !== `bytes ${start}-${end}/${total}`) {
    throw Error('Unexpected update range');
  }
  const bytes = Buffer.alloc(end - start + 1);
  let offset = 0;
  for await (const chunk of response.body) {
    if (chunk.length > bytes.length - offset) throw Error('Oversized update range');
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  if (offset !== bytes.length) throw Error('Incomplete update range');
  return bytes;
}

// Probe with the first useful part. A server ignoring Range already sent the
// full response; consume it directly rather than fetching the archive twice.
export async function archiveResponse(request, signal) {
  const controller = new AbortController();
  const transfer = AbortSignal.any([signal, controller.signal]);
  const range = (start, end) => request(transfer, `bytes=${start}-${end}`);
  const first = await range(0, PART - 1);
  if (first.status === 416) {
    await first.body?.cancel();
    return request(signal);
  }
  if (first.status !== 206) return first;
  const total = Number(first.headers.get('content-range')?.split('/')[1]);
  if (!Number.isSafeInteger(total) || total < 1 || total > MAX_ARCHIVE) {
    controller.abort();
    throw Error('Invalid update archive size');
  }
  // Keep the existing sequential writer and whole-file hash. Backpressure
  // limits buffered data to one ordered batch; abort peers on any failure.
  async function* parts() {
    try {
      yield await readPart(first, 0, Math.min(PART, total) - 1, total);
      for (let base = PART; base < total; base += PART * PARALLEL) {
        transfer.throwIfAborted();
        const batch = [];
        for (let start = base; start < Math.min(total, base + PART * PARALLEL); start += PART) {
          const end = Math.min(start + PART, total) - 1;
          batch.push(range(start, end).then(response => readPart(response, start, end, total)));
        }
        yield* await Promise.all(batch);
      }
    } finally {
      controller.abort();
    }
  }
  return {ok: true, headers: new Headers({'Content-Length': String(total)}), body: parts()};
}
