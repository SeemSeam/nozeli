import test from 'node:test';
import assert from 'node:assert/strict';
import {annotationRows,createAnnotationNavigation} from '../src/renderer/annotation-navigation.mjs';

const note = {note:{id:'n',note:'本地备注'},start:0,end:0,quote:'',locationStatus:'exact'};
const thread = {tag:{id:'d',draftText:'未发送'},start:90,end:92,anchor:{start:4,end:6,quote:'现文'},locationStatus:'estimated'};
const ordinals = new Map([['n',1],['d',1]]);

test('mapped position beats stale offsets; equal numbers distinguish note and discussion without disclosing drafts',()=>{
  const rows=annotationRows([thread,note],ordinals,6);
  assert.deepEqual(rows.map(r=>[r.id,r.start,r.label]),[['n',0,'备注 1 · 本地备注'],['d',4,'讨论 1 · 位置可能偏移 · 现文']]);
  assert.match(annotationRows([{...note,contentStatus:'modified'}],ordinals,6)[0].label,/位置可能偏移/);
});

test('unlocated, removed and out-of-bounds annotations never resolve to the top of the page',()=>{
  const invalid=[{start:-1},{start:4,end:2},{end:10},{locationStatus:'orphaned'},{locationStatus:'unresolved'},{note:{id:'n',removed:true}},{note:{id:'other'}}];
  assert.deepEqual(annotationRows(invalid.map(change=>({...note,...change})),ordinals,6),[]);
});

test('adjacent commands keep their target even if the list changes before clicking',()=>{
  let items=[thread,note];
  const messages=[];
  const surface={ordinals,editor:{anchorItems:()=>items,adapter:{textLength:()=>6}}};
  const nav=createAnnotationNavigation({current:()=>surface,toast:m=>messages.push(m)});
  const [first,last]=nav.directory()[0].children;
  assert.equal(nav.cardItems('n').find(e=>e.label==='下一条批注').id,last.id);
  assert.equal(nav.cardItems('d').find(e=>e.label==='上一条批注').id,first.id);
  items=[note];
  nav.run(last.id);
  assert.match(messages[0],/找不到/);
  assert.deepEqual(nav.cardItems('n').map(e=>e.label),['返回原文']);
  items=[];
  assert.deepEqual(nav.directory(),[]);
});

test('only geometry changes reveal the mapped passage, until the reader moves on', t=>{
  const reader=new EventTarget(), positions=[], frames=[];
  const original=globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame=fn=>frames.push(fn);
  t.after(()=>{if(original)globalThis.requestAnimationFrame=original;else delete globalThis.requestAnimationFrame;});
  let edit, style='14px', paints=0;
  const editor={anchorItems:()=>[thread],adapter:{textLength:()=>6,
    subscribe(fn){edit=fn;return ()=>{edit=null;};}, revealAnnotation:(...args)=>positions.push(args)}};
  const surface={editor,ordinals,scroller:{clientHeight:600,clientWidth:800},host:{contains:()=>true,closest:()=>reader}};
  const nav=createAnnotationNavigation({current:()=>surface,readingStyle:()=>style});
  const card={isConnected:true,classList:{contains:()=>false},localWindow:{update:()=>paints++}};
  const button={closest:()=>({dataset:{annotation:'d'},localWindow:{node:card}})};
  nav.track(button);
  nav.layoutChanged();
  nav.closed('n');
  style='15px';nav.layoutChanged();frames.shift()();
  surface.scroller.clientWidth=413;nav.layoutChanged();nav.layoutChanged();
  assert.deepEqual(positions,[[4,150],[4,150]]);
  nav.closed('d');frames.shift()();assert.equal(paints,1);
  for(const type of ['wheel','pointerdown','touchstart','keydown','edit','close']) {
    nav.track(button);
    if(type==='edit')edit();else if(type==='close')nav.closed('d');else reader.dispatchEvent(new Event(type));
    surface.scroller.clientWidth++;
    nav.layoutChanged();
    assert.deepEqual(positions,[[4,150],[4,150]]);
    assert.equal(edit,null);
  }
});
