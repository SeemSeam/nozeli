// The DOM only contains the visible slice of a virtualized editor. Order by
// mapped positions, and use identity (never a display number) across renders.
export function annotationRows(items, ordinals, length) {
  const rows = [];
  for (const item of items) {
    const data = item.tag || item.note;
    const {start, end, quote} = item.anchor || item;
    if (!data || data.removed || !ordinals.has(data.id) ||
        !['exact','estimated'].includes(item.locationStatus) ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || end > length) continue;
    const title = `${item.tag ? '讨论' : '备注'} ${ordinals.get(data.id)}`;
    const excerpt = Array.from((quote || data.note || '').slice(0, 96).trim().replace(/\s+/gu, ' '));
    const sample = excerpt.length ? excerpt.slice(0, 16).join('') + (excerpt.length > 16 ? '…' : '') : '位置标记';
    const drift = item.locationStatus === 'estimated' || item.contentStatus === 'modified';
    rows.push({id:data.id, start, end, label:`${title} · ${drift ? '位置可能偏移 · ' : ''}${sample}`});
  }
  return rows.sort((a,b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id));
}

export function createAnnotationNavigation({current, toast, readingStyle}) {
  const markerFor = (surface, id) => surface.host.querySelector(`.note-anchor[data-annotation="${CSS.escape(id)}"] .note-index`);
  function entries(surface) {
    if (!surface) return [];
    const {editor, ordinals, reading} = surface;
    const items = editor.anchorItems();
    if (!items.length) return [];
    const rows = annotationRows(items, ordinals, editor.adapter.textLength());
    // Some Markdown source (e.g. hidden syntax) has no rendered counterpart.
    return reading ? rows.filter(row => markerFor(surface, row.id)) : rows;
  }
  function cardItems(id) {
    const rows = entries(current());
    const i = rows.findIndex(row => row.id === id);
    if (i < 0) return [];
    const items = [{id:'annotation-return', label:'返回原文'}];
    if (i > 0) items.push({id:'annotation-open:' + rows[i-1].id, label:'上一条批注', hint:rows[i-1].label});
    if (i+1 < rows.length) items.push({id:'annotation-open:' + rows[i+1].id, label:'下一条批注', hint:rows[i+1].label});
    return items;
  }
  function directory() {
    const rows = entries(current());
    return rows.length ? [{id:'annotations', label:`正文批注（${rows.length}）`, children:rows.map(({id,label}) => ({id:'annotation-open:' + id, label}))}] : [];
  }
  function scrollToPassage(surface, row) {
    const {editor, scroller, reading} = surface;
    const inset = Math.round(scroller.clientHeight / 4);
    if (reading) {
      scroller.scrollTop += markerFor(surface,row.id).getBoundingClientRect().top - scroller.getBoundingClientRect().top - inset;
    } else editor.adapter.revealAnnotation(row.start, inset);
  }

  // Follow only an explicitly opened passage. A new reading gesture or edit
  // owns the viewport, even if the previous layout is still settling.
  let follow;
  function release() {
    follow?.request.abort();
    follow = null;
  }
  function closed(id) {
    if (follow?.id === id) release();
  }
  function geometry({scroller}) {
    return `${scroller.clientWidth}:${scroller.clientHeight}:${readingStyle()}`;
  }
  function track(button) {
    const surface = current();
    if (!surface?.host.contains(button)) return;
    release();
    const request = new AbortController(), {signal} = request;
    const {editor} = surface;
    const marker = button.closest('[data-annotation]');
    follow = {request, editor, host:surface.host, id:marker.dataset.annotation, marker, geometry:geometry(surface)};
    const reader = surface.host.closest('#reader-scroll') || surface.scroller;
    for (const type of ['wheel','touchstart','pointerdown','keydown']) {
      reader.addEventListener(type, release, {capture:true, passive:true, signal});
    }
    signal.addEventListener('abort', editor.adapter.subscribe(release), {once:true});
  }
  function layoutChanged() {
    if (!follow || pending && !pending.signal.aborted) return;
    const surface = current(), {editor, host, id, marker} = follow;
    if (surface?.editor !== editor || surface.host !== host) return release();
    const card = marker.localWindow?.node;
    if (!card?.isConnected || card.hidden || card.classList.contains('is-collapsed')) return release();
    const next = geometry(surface);
    if (follow.geometry === next) return;
    follow.geometry = next;
    const item = editor.anchorItems().find(item => (item.tag || item.note)?.id === id);
    if (!item || surface.reading && !markerFor(surface,id)) return release();
    const [row] = annotationRows([item],surface.ordinals,editor.adapter.textLength());
    if (!row) return release();
    scrollToPassage(surface,row);
    const active = follow;
    requestAnimationFrame(() => {
      if (active === follow && card.isConnected && !card.hidden) card.localWindow.update();
    });
  }
  let pending;
  function run(command, from, controller) {
    pending?.abort();
    const surface = current();
    const returning = command === 'annotation-return';
    const id = returning ? from : command.slice('annotation-open:'.length);
    const row = entries(surface).find(item => item.id === id);
    const missing = () => toast('找不到当前批注位置，请核对来源。');
    if (!row) return missing();
    const {editor, host, scroller} = surface;
    const request = pending = new AbortController();
    const {signal} = request;
    const cancel = () => request.abort();
    for (const type of ['pointerdown','wheel','touchstart','keydown','compositionstart','nozeli-context-menu-open']) {
      window.addEventListener(type, cancel, {capture:true, passive:true, signal});
    }
    const frame = resolve => requestAnimationFrame(resolve);
    const active = () => {
      const live = !signal.aborted && current();
      return live?.editor === editor && live.host === host;
    };
    async function reveal() {
      try {
        signal.addEventListener('abort', editor.adapter.subscribe(cancel), {once:true});
        scrollToPassage(surface,row);
        // Distant CodeMirror widgets mount after the reveal is measured.
        await new Promise(frame);
        if (!active()) return;
        await new Promise(frame);
        if (!active()) return;
        const button = markerFor(surface,id);
        const box = scroller.getBoundingClientRect(), mark = button?.getBoundingClientRect();
        if (!mark?.width || mark.bottom <= box.top || mark.top >= box.bottom || !button.checkVisibility({visibilityProperty:true})) return missing();
        if (controller) await controller.hide();
        if (!active()) return;
        if (returning) release();
        const target = markerFor(surface,id);
        if (!target) return missing();
        if (!returning) target.click();
        target.focus({preventScroll:true});
      } catch (error) { toast(error.message); }
      finally { cancel(); }
    }
    return reveal();
  }
  return {directory, cardItems, run, track, layoutChanged, release, closed};
}
