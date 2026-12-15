import {MAX_ARCHIVE} from './auto-update-files.mjs';

const PART = 512 * 1024;
const PARALLEL = 8;

async function readPart(response, start, end, total, signal) {
  if (response.status !== 206 || !response.body || response.headers.get('content-range') !== `bytes ${start}-${end}/${total}`) {
    throw Error('Unexpected update range');
  }
  const bytes = Buffer.allocUnsafe(end - start + 1);
  let offset = 0;
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    if (chunk.length > bytes.length - offset) throw Error('Oversized update range');
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  if (offset !== bytes.length) throw Error('Incomplete update range');
  return bytes;
}

// A 200 response already contains the full archive. Only a rejected probe
// needs a second request, and only before handing any bytes to the writer.
export async function archiveResponse(request, signal) {
  signal.throwIfAborted();
  const controller = new AbortController();
  const transfer = AbortSignal.any([signal, controller.signal]);
  const range = (start, end) => request(transfer, `bytes=${start}-${end}`);
  const first = await range(0, PART - 1);
  if (first.status === 416) {
    await first.body?.cancel();
    signal.throwIfAborted();
    return request(signal);
  }
  if (first.status !== 206) return first;
  const total = Number(/^bytes 0-\d+\/(\d+)$/.exec(first.headers.get('content-range'))?.[1]);
  if (!Number.isSafeInteger(total) || total < 1 || total > MAX_ARCHIVE) {
    controller.abort();
    throw Error('Invalid update archive size');
  }
  // All platforms consume the same ordered stream. One batch bounds buffering
  // to 4 MiB; a rejected part aborts its peers without cancelling the updater.
  async function* parts() {
    try {
      yield await readPart(first, 0, Math.min(PART, total) - 1, total, transfer);
      for (let base = PART; base < total; base += PART * PARALLEL) {
        transfer.throwIfAborted();
        const batch = [];
        for (let start = base; start < Math.min(total, base + PART * PARALLEL); start += PART) {
          const end = Math.min(start + PART, total) - 1;
          batch.push(range(start, end).then(response => readPart(response, start, end, total, transfer)));
        }
        for (const bytes of await Promise.all(batch)) {
          transfer.throwIfAborted();
          yield bytes;
        }
      }
    } finally {
      controller.abort();
    }
  }
  return {ok: true, headers: new Headers({'Content-Length': String(total)}), body: parts()};
}
