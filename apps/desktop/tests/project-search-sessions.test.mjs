import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {EventEmitter} from 'node:events';import {ProjectSearchSessions} from '../src/main/project-search-sessions.mjs';
function fixture(engine){const wc=new EventEmitter();wc.executeJavaScript=async()=>({relPath:'draft.txt',kind:'text',text:'unsaved'});const owner={role:'shell',projectId:'p',generation:1,wc},record={role:'surface',kind:'document',projectId:'p',relPath:'draft.txt',generation:1,ready:true,wc};const host={requireProject:async()=>({root:'/synthetic'})},workspace={senders:new Map([[1,record]]),lifecycle:new Map()};return {owner,record,service:new ProjectSearchSessions({host,workspace,engine})};}
const query=()=>({projectId:'p',requestId:randomUUID(),mode:'content',query:'needle'});
test('live snapshot is host-collected and changed project cancels before publishing',async()=>{let seen,release;const barrier=new Promise(r=>release=r);const f=fixture({search:async o=>{seen=o;await barrier;if(!o.signal.aborted)o.onBatch([{relPath:'draft.txt',kind:'text',matchText:'unsaved'}]);return {};}});try{const p=query();await f.service.start(f.owner,p);await new Promise(r=>setImmediate(r));assert.equal(seen.overlays[0].text,'unsaved');f.owner.projectId='other';const state=f.service.poll(f.owner,p);assert.equal(state.cancelled,true);assert.deepEqual(state.batches,[]);release();await f.service.sessions.get(p.requestId).running;assert.equal(seen.signal.aborted,true);}finally{release();await f.service.stop();}});
test('new search aborts old request; another shell cannot consume its results',async()=>{const signals=[];const f=fixture({search:async o=>{signals.push(o.signal);return {};}});try{const first=query();await f.service.start(f.owner,first);await f.service.sessions.get(first.requestId).running;const second=query();await f.service.start(f.owner,second);await f.service.sessions.get(second.requestId).running;assert.equal(signals[0].aborted,true);assert.throws(()=>f.service.poll({...f.owner},second),/失效/);assert.throws(()=>f.service.poll(f.owner,first),/失效/);}finally{await f.service.stop();}});
test('failed editing snapshot is not replaced with stale disk content',async()=>{let overlays;const f=fixture({search:async o=>{overlays=o.overlays;return {};}});f.record.wc.executeJavaScript=async()=>{throw Error('retained input unavailable');};try{const p=query();await f.service.start(f.owner,p);await f.service.sessions.get(p.requestId).running;assert.equal(overlays[0].blocked,true);assert.equal(overlays[0].relPath,'draft.txt');assert.match(overlays[0].reason,/unavailable/);}finally{await f.service.stop();}});
test('renderer cannot inject buffers or executable path and cannot reveal fabricated hits',async()=>{const f=fixture({search:async()=>({})});try{await assert.rejects(f.service.start(f.owner,{...query(),overlays:[{text:'fake'}]}),/不接受/);const p=query();await f.service.start(f.owner,p);await f.service.sessions.get(p.requestId).running;await assert.rejects(f.service.reveal(f.owner,{projectId:'p',hit:{requestId:p.requestId,relPath:'elsewhere.txt'}}),/不是原搜索结果/);}finally{await f.service.stop();}});

test('mixed requests reject untrusted options and only reveal a current, original content hit',async t=>{
 const f=fixture({async search({onBatch}){
  onBatch([{relPath:'draft.txt',kind:'file'},{relPath:'draft.txt',kind:'text',source:'buffer',from:0,to:6,matchText:'needle'}]);
  return {};
 }});
 t.after(()=>f.service.stop());
 const p={...query(),mode:'all'};
 for(const extra of [{mode:'both'},{overlays:[]},{binary:'/custom'},{regex:1}]){
  await assert.rejects(f.service.start(f.owner,{...p,...extra}),{code:'INVALID_PAYLOAD'});
 }
 await f.service.start(f.owner,p);
 await f.service.sessions.get(p.requestId).running;
 const [file,text]=f.service.poll(f.owner,p).batches.flatMap(b=>b.matches);
 const reveal=hit=>f.service.reveal(f.owner,{projectId:p.projectId,hit});
 let focused=0;
 f.service.host.resolveFile=async()=>({abs:'/synthetic/draft.txt'});
 f.record.win={show(){},focus(){focused++;}};
 f.record.wc.focus=()=>{};
 f.record.wc.executeJavaScript=async()=>({ok:true});
 await assert.rejects(reveal(file),{code:'SEARCH_STALE'});
 await assert.rejects(reveal({...text,from:1}),{code:'SEARCH_STALE'});
 assert.deepEqual(await reveal({...text}),{ok:true});
 f.record.wc.executeJavaScript=async()=>{f.service.cancel(f.owner,p);return {ok:true};};
 await assert.rejects(reveal(text),{code:'SEARCH_STALE'});
 await assert.rejects(reveal(text),{code:'SEARCH_STALE'});
 assert.equal(focused,1);
});
