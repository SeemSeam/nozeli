// Close-time save draining for one renderer. Retention must capture document
// identity only after this renderer's own in-flight saves settled: a racing
// autosave flips digests and dirty flags mid-retention, reads as
// RECOVERY_CHANGED, and blocks exit behind a save that actually succeeded.
// Only renderer-started save promises are tracked — never a host flush
// receipt of this surface — so draining can never self-wait on a barrier or
// lifecycle flush.
export function createSaveDrain() {
  const pending = new Set();
  return {
    track(run) {
      pending.add(run);
      Promise.resolve(run).catch(() => {}).finally(() => pending.delete(run));
      return run;
    },
    async drain() {
      while (pending.size) await Promise.allSettled([...pending]);
    },
    size() { return pending.size; },
  };
}

// An ordinary text save owns exactly one snapshot. Coalesce until capture,
// not until IPC settles: typing after capture starts a fresh deadline even
// while the previous file.save is still running on the serial action queue.
export function createTextSaveSchedule(ui, enqueue, save, clock = globalThis) {
  const delay = 700, maxWait = 2000;
  let queued = null, retaining = false;
  function cancel() {
    clock.clearTimeout(ui.timer);
    clock.clearTimeout(ui.maxTimer);
    ui.timer = ui.maxTimer = ui.dirtySince = 0;
    queued = null;
  }
  function request() {
    if (retaining || queued || ui.composing) return;
    const ticket = queued = {file:ui.file};
    const current = () => ticket === queued && ui.file === ticket.file;
    return enqueue(async () => {
      try {
        if (current()) return await save(current);
      } finally {
        if (ticket === queued) queued = null;
      }
    });
  }
  function changed() {
    if (retaining || queued) return;
    const now = clock.Date.now();
    if (!ui.dirtySince) ui.dirtySince = now;
    clock.clearTimeout(ui.timer);
    if (ui.composing) return;
    const remaining = maxWait - (now - ui.dirtySince);
    if (remaining <= 0) return request();
    ui.timer = clock.setTimeout(request, Math.min(delay, remaining));
    if (remaining > delay && !ui.maxTimer) ui.maxTimer = clock.setTimeout(request, remaining);
  }
  return {
    changed, request, cancel,
    pending: () => queued !== null,
    retaining: () => retaining,
    async retain(action) {
      // session.flush is serialized by preload. Invalidate actions already
      // enqueued too, before the very first asynchronous flush operation.
      retaining = true;
      cancel();
      try { return await action(); }
      finally { retaining = false; }
    },
  };
}
