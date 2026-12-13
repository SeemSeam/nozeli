import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {mountSearchSurface} from '../src/renderer/search-surface.mjs';
const hash=text=>createHash('sha256').update(text).digest('hex');
const previous=globalThis.window;
function fixture(t,text='前缀😀 模型\r\n第二行'){
 t.after(()=>{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;});
 let value=text,selected=null,mode=null,frame=0;
 const frames=new Map(),scroll=new EventTarget(),menus=[],body={},input={};
 const win=globalThis.window=Object.assign(new EventTarget(),{
  document:{body,activeElement:input},
  requestAnimationFrame(fn){frames.set(++frame,fn);return frame;},
  cancelAnimationFrame(id){frames.delete(id);}
 });
 const tick=()=>{for(const [id,fn] of [...frames])if(frames.delete(id))fn();};
 const adapter={
  getText:()=>value,getSelection:()=>selected,
  revealRange(from,to){selected={from,to};},focus(){win.document.activeElement=adapter;},
  coordsAtOffset:n=>({left:n*10,right:n*10+1,top:24,bottom:40}),
  onScroll(fn){scroll.addEventListener('scroll',fn);return ()=>scroll.removeEventListener('scroll',fn);}
 };
 const file={relPath:'draft.tex',kind:'text'};
 const state={projectId:'p',file,editor:{adapter},dirty:true};
 const surface=mountSearchSurface({current:()=>state,setTextMode:v=>mode=v,showSearchSelection:rect=>menus.push(rect)});
 const hit=(matchText,from=win.__nozeliSearchSnapshot().text.indexOf(matchText))=>({
  projectId:'p',kind:'text',relPath:'draft.tex',digest:hash(win.__nozeliSearchSnapshot().text),from,to:from+matchText.length,matchText
 });
 return {state,adapter,win,input,menus,surface,hit,tick,scroll:()=>scroll.dispatchEvent(new Event('scroll')),
  set:v=>value=v,get selected(){return selected;},get mode(){return mode;}};
}
test('live unsaved buffer search reveal maps normalized CRLF and UTF16 without changing text',async t=>{
 const f=fixture(t),snapshot=window.__nozeliSearchSnapshot();
 assert.equal(snapshot.text,'前缀😀 模型\n第二行');
 const from=snapshot.text.indexOf('第二');
 const result=await window.__nozeliSearchReveal(f.hit('第二'));
 assert.equal(result.ok,true);assert.deepEqual(f.selected,{from:from+1,to:from+3});assert.equal(f.mode,'edit');
 assert.equal(f.state.editor.adapter.getText(),'前缀😀 模型\r\n第二行');
 f.tick();f.tick();
 assert.deepEqual(f.menus,[{left:(from+1)*10,right:(from+3)*10+1,top:24,bottom:40}]);
 assert.equal(f.win.document.activeElement,f.input);
});
test('editing after query rejects stale positions instead of selecting different text',async t=>{
 const f=fixture(t,'original match'),hit=f.hit('match');
 f.set('new text original match');
 const result=await window.__nozeliSearchReveal(hit);
 assert.equal(result.ok,false);assert.equal(f.selected,null);
});
test('composition and non-readable dirty Office snapshots block stale disk substitution',t=>{
 const f=fixture(t);f.state.composing=true;assert.equal(window.__nozeliSearchSnapshot().blocked,true);
 f.state.composing=false;f.state.file={relPath:'slides.pptx',kind:'ppt'};assert.equal(window.__nozeliSearchSnapshot().blocked,true);
});
test('a repeated exact hit uses settled coordinates, not the first duplicate or pre-scroll bounds',async t=>{
 const f=fixture(t,'abc abc'),hit=f.hit('abc',4);
 const ordinary=[],reveal=f.adapter.revealRange;
 f.adapter.revealRange=(from,to)=>{
  reveal(from,to);
  if(!f.surface.isRevealing(f.adapter))ordinary.push(f.selected);
 };
 await window.__nozeliSearchReveal(hit);
 f.tick();f.scroll();f.tick();
 assert.deepEqual(f.menus,[]);
 f.adapter.coordsAtOffset=n=>({left:100-n,right:101-n,top:208,bottom:225});
 f.tick();
 assert.deepEqual(f.menus,[{left:93,right:97,top:208,bottom:225}]);
 assert.equal(f.adapter.getText().slice(f.selected.from,f.selected.to),'abc');
 assert.deepEqual(f.selected,{from:4,to:7});
 await window.__nozeliSearchReveal(hit);f.tick();f.tick();
 assert.deepEqual(f.menus,[{left:93,right:97,top:208,bottom:225},{left:93,right:97,top:208,bottom:225}]);
 f.adapter.revealRange(0,3);
 assert.deepEqual(ordinary,[{from:0,to:3}]);
});
test('a newer selection, edit, editor, project or permission wins over pending geometry',async t=>{
 for(const change of [f=>f.adapter.revealRange(4,7),f=>f.set('abc xyz'),f=>f.state.editor=null,
  f=>f.state.file={...f.state.file},f=>f.state.projectId='other',f=>f.state.readOnly=true,
  f=>f.state.composing=true,f=>f.state.blocked=true,f=>f.state.review=true]){
  const f=fixture(t,'abc abc');
  await f.win.__nozeliSearchReveal(f.hit('abc'));f.tick();change(f);f.tick();
  assert.deepEqual(f.menus,[]);
 }
});
test('dismissal and shortcut gestures are not consumed or followed by a rebounding toolbar',async t=>{
 const f=fixture(t,'abc');
 for(const type of ['keydown','pointerdown','wheel','compositionstart','nozeli-context-menu-open']){
  await f.win.__nozeliSearchReveal(f.hit('abc'));f.tick();
  assert.equal(f.win.dispatchEvent(new Event(type,{cancelable:true})),true);
  f.scroll();f.tick();f.tick();
  assert.deepEqual(f.menus,[]);
 }
});
test('readonly and zero-width matches navigate without opening tools; malformed ranges do not navigate',async t=>{
 const f=fixture(t,'abc');
 for(const hit of [f.hit('abc',-3),{...f.hit('abc'),to:4},{...f.hit('abc'),kind:'word'},f.hit('bad',0)]){
  assert.equal((await f.win.__nozeliSearchReveal(hit)).ok,false);
 }
 assert.equal(f.mode,null);assert.equal(f.selected,null);
 await f.win.__nozeliSearchReveal(f.hit('',2));f.tick();f.tick();
 assert.deepEqual(f.selected,{from:2,to:2});
 f.state.file.sourceReadOnly=true;
 await f.win.__nozeliSearchReveal(f.hit('abc'));f.tick();f.tick();
 assert.deepEqual(f.selected,{from:0,to:3});assert.deepEqual(f.menus,[]);
});
test('manual selections, replaced editors and newer requests win during hashing',async t=>{
 const f=fixture(t,'abc def');
 const cancelled=f.win.__nozeliSearchReveal(f.hit('abc'));
 f.win.dispatchEvent(new Event('pointerdown'));
 assert.equal((await cancelled).ok,false);assert.equal(f.selected,null);
 const moved=f.win.__nozeliSearchReveal(f.hit('abc'));
 f.adapter.revealRange(1,5);
 assert.equal((await moved).ok,false);assert.deepEqual(f.selected,{from:1,to:5});
 const stale=f.win.__nozeliSearchReveal(f.hit('abc'));
 f.state.editor={adapter:{...f.adapter}};
 assert.equal((await stale).ok,false);assert.deepEqual(f.selected,{from:1,to:5});
 const first=f.win.__nozeliSearchReveal(f.hit('abc')),last=f.win.__nozeliSearchReveal(f.hit('def'));
 assert.equal((await first).ok,false);assert.equal((await last).ok,true);
 f.tick();f.tick();
 assert.deepEqual(f.selected,{from:4,to:7});assert.deepEqual(f.menus,[{left:40,right:71,top:24,bottom:40}]);
});
test('virtualized matches require a measured endpoint and never invent document coordinates',async t=>{
 const f=fixture(t,'long text');
 f.adapter.coordsAtOffset=()=>null;
 await f.win.__nozeliSearchReveal(f.hit('long text'));f.tick();f.tick();
 assert.deepEqual(f.menus,[]);
 const end={left:40,right:41,top:252,bottom:271};
 f.adapter.coordsAtOffset=n=>n===9?end:null;
 await f.win.__nozeliSearchReveal(f.hit('long text'));f.tick();f.tick();
 assert.deepEqual(f.menus,[end]);
});
