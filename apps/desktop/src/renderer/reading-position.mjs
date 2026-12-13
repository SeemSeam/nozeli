// A selection can be many screens away from the passage being read. Keep a
// visible UTF-16 position and its vertical inset, not a copy of the document.
export function captureReading(adapter, mode, reader, clean) {
  if (!adapter || mode === 'read') return {scrollTop:reader.scrollTop};
  const scrollTop = adapter.getScrollTop();
  if (!clean || scrollTop <= 0) return {scrollTop};
  const box = adapter.getScrollElement().getBoundingClientRect();
  if (!box.height || !box.width) return {scrollTop};
  const offset = adapter.getViewportOffset(.25);
  const coords = adapter.coordsAtOffset(offset);
  if (!coords || coords.top < box.top || coords.top >= box.bottom) return {scrollTop};
  return {scrollTop, readingPosition:{offset, inset:coords.top - box.top, width:box.width}};
}

// A new WebContentsView starts offscreen at the size of the whole window.
// Its first native group bounds can arrive *after* CodeMirror has laid out
// its wrapped lines. Use the saved width to avoid correcting at staging size.
function alignAfterLayout(adapter, offset, margin, width) {
  const node = adapter.getScrollElement(), selection = adapter.getSelection();
  const request = new AbortController();
  const cancel = () => request.abort();
  const {signal} = request;
  for (const type of ['wheel','pointerdown','keydown','compositionstart','touchstart','nozeli-context-menu-open']) {
    window.addEventListener(type, cancel, {capture:true, passive:true, signal});
  }
  // Includes remote document changes that do not generate a local gesture.
  const unsubscribe = adapter.subscribe(cancel);
  let frame;
  function align() {
    if (signal.aborted) return;
    cancel();
    if (!node.isConnected || !node.clientHeight) return;
    const now = adapter.getSelection();
    if (selection.anchor !== now.anchor || selection.head !== now.head) return;
    // Re-reveal even if wrapping pushed the old line out of the virtual DOM.
    adapter.restoreReadingOffset(offset, margin);
  }
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    if (Math.abs(node.getBoundingClientRect().width - width) > 1) return;
    frame = requestAnimationFrame(align);
  });
  const expiry = setTimeout(cancel, 3000);
  signal.addEventListener('abort', () => {
    clearTimeout(expiry);
    cancelAnimationFrame(frame);
    unsubscribe();
    observer.disconnect();
  }, {once:true});
  observer.observe(node);
}

export function restoreReading(adapter, view, digest, clean) {
  const {readingPosition, materialDigest} = view?.fileView || {};
  const {offset, inset} = readingPosition || {};
  if (clean && digest && digest === materialDigest && Number.isSafeInteger(offset) && offset >= 0 &&
      Number.isFinite(inset) && inset >= 0 && offset <= adapter.getText().length) {
    const {height} = adapter.getScrollMetrics();
    if (height > 0) {
      const margin = Math.min(inset, height / 2);
      if (adapter.restoreReadingOffset) {
        adapter.restoreReadingOffset(offset, margin);
        if (Number.isFinite(readingPosition.width)) alignAfterLayout(adapter, offset, margin, readingPosition.width);
      } else adapter.setScrollTop(adapter.getOffsetTop(offset) - margin);
      return;
    }
  }
  adapter.setScrollTop(Number.isFinite(view?.scrollTop) ? view.scrollTop : 0);
}
