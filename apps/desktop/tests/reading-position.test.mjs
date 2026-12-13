import test from 'node:test';
import assert from 'node:assert/strict';
import {captureReading, restoreReading} from '../src/renderer/reading-position.mjs';

test('reading uses the visible reader; stale or unavailable geometry cannot become a text anchor', () => {
  const adapter = {getScrollTop:()=>400, getScrollElement:()=>({getBoundingClientRect:()=>({top:30,bottom:630,width:460,height:600})}),
    getViewportOffset:()=>17, coordsAtOffset:()=>null};
  const reader = {scrollTop:1100};
  assert.deepEqual(captureReading(adapter,'read',reader,true), {scrollTop:1100});
  assert.deepEqual(captureReading(adapter,'edit',reader,true), {scrollTop:400});
  adapter.coordsAtOffset = () => ({top:180});
  assert.deepEqual(captureReading(adapter,'edit',reader,false), {scrollTop:400});
  assert.deepEqual(captureReading(adapter,'edit',reader,true), {scrollTop:400,readingPosition:{offset:17,inset:150,width:460}});
});

test('only matching clean content restores an offset; a shorter viewport keeps the line on screen', () => {
  const positions = [];
  const adapter = {getText:()=> '一段正文', getScrollMetrics:()=>({height:200}), getOffsetTop:n=>500*n, setScrollTop:n=>positions.push(n)};
  const view = {scrollTop:405,fileView:{materialDigest:'disk',readingPosition:{offset:2,inset:240}}};
  restoreReading(adapter,view,'disk',true);
  restoreReading(adapter,view,'other',true);
  restoreReading(adapter,view,'disk',false);
  restoreReading(adapter,{scrollTop:390},'disk',true);
  view.fileView.readingPosition.offset = 10;
  restoreReading(adapter,view,'disk',true);
  assert.deepEqual(positions,[900,405,405,390,405]);
});

test('a late group resize never overrides a gesture, new selection, edit or closed document', t => {
  let resize, frame, changed, width, selection;
  const win = new EventTarget();
  const globals = {window:win, ResizeObserver:class {
    constructor(callback) { resize = callback; }
    observe() {}
    disconnect() { resize = null; }
  }, requestAnimationFrame:callback=>{ frame=callback; return 1; }, cancelAnimationFrame:()=>{ frame=null; }};
  for (const [key,value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis,key);
    t.after(() => old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key]);
    globalThis[key] = value;
  }
  const node = {clientHeight:600, getBoundingClientRect:()=>({width})};
  const positions = [];
  const adapter = {getText:()=> '正文', getScrollMetrics:()=>({height:600}), getScrollElement:()=>node,
    getSelection:()=>selection, subscribe:fn=>{changed=fn; return ()=>{changed=null;};},
    restoreReadingOffset:(offset,margin)=>positions.push([offset,margin])};
  const view = {fileView:{materialDigest:'disk',readingPosition:{offset:1,inset:120,width:500}}};
  for (const action of ['wheel','pointerdown','keydown','compositionstart','touchstart','edit','selection','close','settle']) {
    width=1200; selection={anchor:0,head:0}; node.isConnected=true; positions.length=0;
    restoreReading(adapter,view,'disk',true);
    resize();
    assert(!frame);
    width=500;
    resize();
    const queued = frame;
    if (action==='edit') changed();
    else if (action==='selection') selection={anchor:0,head:1};
    else if (action==='close') node.isConnected=false;
    else if (action!=='settle') win.dispatchEvent(new Event(action));
    queued();
    assert.deepEqual(positions,action==='settle' ? [[1,120],[1,120]] : [[1,120]],action);
    assert(!resize && !changed);
  }
});
