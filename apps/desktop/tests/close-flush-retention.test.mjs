import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createSaveDrain, createTextSaveSchedule} from '../src/renderer/save-drain.mjs';
import {captureDocumentGuard, recoveryInputKey} from '../src/renderer/recovery-input.mjs';

// Execute the real preload with the sandbox's require whitelist. A local-module
// require here must fail just as it would in every production content surface.
const sandbox={process:{platform:process.platform},require(name){assert.equal(name,'electron');return {contextBridge:{exposeInMainWorld(){}},ipcRenderer:{on(){},invoke(){return Promise.resolve();}}};}};
vm.runInNewContext(fs.readFileSync(new URL('../src/preload/preload.cjs',import.meta.url),'utf8'),sandbox);
const {createFlushQueue}=sandbox;

const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const tick=async(times=12)=>{for(let i=0;i<times;i++)await Promise.resolve();};


// Missing handler results previously collapsed to a bare {ok:false} with no
// error, which the host can only describe as an unexplained "工作区未确认保存".
test('flush queue names a missing handler result instead of an unexplained refusal',async()=>{
  const acks=[];
  const queue=createFlushQueue({ack:async payload=>acks.push(payload),getHandler:()=>async()=>undefined});
  queue.enqueue('close-2');
  await tick();
  assert.equal(acks.length,1);
  assert.equal(acks[0].ok,false);
  assert.equal(acks[0].requestId,'close-2');
  assert.equal(acks[0].error.code,'NO_FLUSH_RESULT');
});

test('flush queue surfaces handler failures with their message, including non-Error throws',async()=>{
  const acks=[];
  const queue=createFlushQueue({ack:async payload=>acks.push(payload),getHandler:()=>async()=>{throw Error('保存队列被占用');}});
  queue.enqueue('close-3');
  await tick();
  assert.equal(acks[0].ok,false);
  assert.equal(acks[0].error.code,'FLUSH_FAILED');
  assert.equal(acks[0].error.message,'保存队列被占用');
  acks.length=0;
  const throwingString=createFlushQueue({ack:async payload=>acks.push(payload),getHandler:()=>async()=>{throw 'busy';}});
  throwingString.enqueue('close-4');
  await tick();
  assert.equal(acks[0].error.code,'FLUSH_FAILED');
  assert.equal(acks[0].error.message,'busy');
});

// One flush at a time: a queued close must never consume another waiter's
// receipt, and the scoped-invoke view must only see the running receipt.
test('flush queue serializes flushes and exposes the active receipt only while running',async()=>{
  const started=[];const release=deferred();
  const queue=createFlushQueue({ack:async()=>{},getHandler:()=>async detail=>{started.push({requestId:queue.activeRequest(),detail});if(started.length===1)await release.promise;return {ok:true};}});
  assert.equal(queue.activeRequest(),null);
  queue.enqueue('a');
  queue.enqueue({requestId:'b',reviewBarrier:true,workId:'w1'});
  await tick();
  assert.deepEqual(started.map(entry=>entry.requestId),['a']);
  assert.equal(queue.activeRequest(),'a');
  release.resolve();
  await tick();
  assert.deepEqual(started.map(entry=>entry.requestId),['a','b']);
  assert.deepEqual(started[1].detail,{requestId:'b',reviewBarrier:true,workId:'w1'});
  assert.equal(queue.activeRequest(),null);
});

// A rejected ack used to leak an unhandled rejection from the fallback ack;
// it must surface the failure once and never re-ack from the same queue.
test('rejected ack surfaces exactly once without an unhandled rejection',async()=>{
  const acks=[];
  const queue=createFlushQueue({
    ack:payload=>{acks.push(payload);throw Error('settle failed upstream');},
    getHandler:()=>async()=>({ok:true}),
  });
  let unhandled=null;
  const capture=rejection=>{unhandled=rejection;};
  process.once('unhandledRejection',capture);
  queue.enqueue('c');
  await tick();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(acks.length,2);
  assert.equal(acks[1].ok,false);
  assert.equal(acks[1].requestId,'c');
  assert.equal(acks[1].error.code,'FLUSH_FAILED');
  assert.equal(acks[1].error.message,'settle failed upstream');
  assert.equal(unhandled,null);
  process.off('unhandledRejection',capture);
});

test('malformed flush requests are never acked against a guessed receipt',async()=>{
  const acks=[];
  const queue=createFlushQueue({ack:async payload=>acks.push(payload),getHandler:()=>async()=>({ok:true})});
  queue.enqueue(undefined);
  queue.enqueue({});
  queue.enqueue({requestId:42});
  queue.enqueue(null);
  await tick();
  assert.equal(acks.length,0);
});

// Retention must wait for in-flight autosaves: a racing save flips digests
// and dirty flags mid-retention and reads as RECOVERY_CHANGED, blocking exit
// behind a save that actually succeeded.
test('save drain waits for every in-flight save, including saves started during the drain',async()=>{
  const drain=createSaveDrain();
  const order=[];
  const first=deferred(),second=deferred();
  drain.track(first.promise.then(()=>order.push('first')));
  const drained=drain.drain().then(()=>order.push('drained'));
  await tick();
  drain.track(second.promise.then(()=>order.push('second')));
  first.resolve();
  await tick();
  assert.deepEqual(order,['first'],'drain must keep waiting for the save started during the drain');
  second.resolve();
  await tick();
  await tick();
  assert.deepEqual(order,['first','second','drained']);
});

test('save drain survives rejected saves and clears tracking',async()=>{
  const drain=createSaveDrain();
  const run=drain.track(Promise.reject(Error('save failed')));
  await assert.rejects(()=>run,/save failed/);
  await drain.drain();
  assert.equal(drain.size(),0);
});

test('save drain resolves immediately when no save is in flight',async()=>{
  const drain=createSaveDrain();
  let settled=false;
  await drain.drain().then(()=>{settled=true;});
  assert.equal(settled,true);
  assert.equal(drain.size(),0);
});

function inputs() {
  return {
    workspace:{draft:'hello', fontSize:15, readingWidth:720, sideWidth:280,
      noteDrafts:[{text:'edit', updatedAt:1, baselineUpdatedAt:9, anchor:{start:4}, drawing:{strokes:[[1,2]]}}],
      retainedNoteDrafts:[{text:'unmatched', materialDigest:'a'}]},
    materials:{pending:[{digest:'image', source:'project'}], quote:{text:'quote'}},
    frozen:{text:'pending', relPath:'notes.md'},
    view:{workspace:{fontSize:15}, conversationInput:{target:'task', projectId:'p'},
      conversationMaterials:{other:{pending:[{digest:'other'}]}}, retainedConversationInputs:[{text:'prior'}]},
  };
}
const key = ({workspace,materials,frozen,view}) => recoveryInputKey(workspace,materials,frozen,view);

test('shared zoom and reading reflow during retention do not invent new input', () => {
  const snapshot = inputs(), captured = key(snapshot);
  Object.assign(snapshot.workspace,{fontSize:16, readingWidth:640, sideWidth:245, filesCollapsed:true});
  snapshot.workspace.noteDrafts[0].updatedAt++;
  Object.assign(snapshot.view,{scrollTop:500, fileView:{selection:{anchor:60}}, conversationScroll:{top:80}});
  assert.equal(key(snapshot),captured);
  snapshot.view.workspace = snapshot.workspace;
  assert.equal(key(snapshot),captured);
});

test('in-place edits to drafts, attachments and conversation ownership invalidate retention', () => {
  for (const edit of [
    s => s.workspace.draft = '',
    s => s.workspace.noteDrafts[0].text += '!',
    s => s.workspace.noteDrafts[0].anchor.start++,
    s => s.workspace.noteDrafts[0].baselineUpdatedAt++,
    s => s.workspace.noteDrafts[0].drawing.strokes[0].push(3),
    s => s.workspace.retainedNoteDrafts[0].materialDigest = 'b',
    s => s.workspace.retainedNoteDrafts.pop(),
    s => s.frozen.text += '!',
    s => s.materials.quote = null,
    s => s.materials.pending[0].source = 'external',
    s => s.view.conversationInput.target = 'other',
    s => s.view.conversationMaterials.other.pending[0].digest = 'new',
    s => s.view.retainedConversationInputs.push({text:'new'}),
  ]) {
    const snapshot = inputs(), captured = key(snapshot);
    edit(snapshot);
    assert.notEqual(key(snapshot),captured,String(edit));
  }
});

test('recovery follows the exact document, source and permissions across persistence', () => {
  for (const edit of [
    ui => ui.file = {...ui.file}, ui => ui.project = {...ui.project}, ui => ui.file.relPath = 'renamed',
    ui => ui.file.sourceChanged = true, ui => ui.file.digest = 'external', ui => ui.baseDigest = 'new',
    ui => ui.file.review.draftRevision++, ui => ui.wordRevision++, ui => ui.materialDigest = 'new',
    ui => ui.lastSavedText = 'new', ui => ui.conflict = {code:'CONFLICT'},
    ui => ui.status.dirty = true, ui => ui.status.missing = true,
    ui => ui.status.readOnly = true, ui => ui.status.composing = true,
  ]) {
    const ui = {project:{id:'p'},file:{relPath:'a', digest:'old', review:{draftRevision:1}}, wordRevision:1,
      status:{dirty:false,composing:false,missing:false,readOnly:false}};
    const guard = captureDocumentGuard(ui, () => ({...ui.status}));
    assert.equal(guard.unchanged(),true);
    edit(ui);
    assert.equal(guard.unchanged(),false,String(edit));
  }
});

// Drive the real delay and deadline without waiting on wall time or Electron.
function saveClock() {
  let now = 1000, next = 1;
  const timers = new Map();
  return {
    Date:{now:() => now},
    setTimeout(fn,ms) { const id = next++; timers.set(id,{fn,at:now+ms}); return id; },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      now += ms;
      for (const [id,{fn,at}] of timers) if (at <= now) { timers.delete(id); fn(); }
    },
  };
}

test('close drains a slow source write but invalidates queued saves before and during retention', async () => {
  const ui = {file:{},text:'explicit'}, clock = saveClock(), drain = createSaveDrain();
  const response = deferred(), retained = deferred(), writes = [];
  let actions = Promise.resolve();
  const schedule = createTextSaveSchedule(ui, fn => actions = actions.then(fn), () => {
    const text = ui.text;
    schedule.cancel();
    writes.push(text);
    return drain.track(response.promise.then(() => { ui.baseline = text; }));
  },clock);
  schedule.request();
  await tick();
  ui.text += ' unsent';
  schedule.changed();
  clock.advance(700);
  assert.equal(schedule.pending(),true);
  const close = schedule.retain(async () => {
    await drain.drain();
    return retained.resolve({baseline:ui.baseline, candidate:ui.text});
  });
  schedule.changed();
  clock.advance(2000);
  response.resolve();
  await close;
  await actions;
  assert.deepEqual(await retained.promise,{baseline:'explicit',candidate:'explicit unsent'});
  assert.deepEqual(writes,['explicit']);
});

test('a delayed queued save cannot start even after the retention barrier is released', async () => {
  const actions = [], writes = [], ui = {file:{},text:'draft'};
  const schedule = createTextSaveSchedule(ui, fn => actions.push(fn), () => writes.push(ui.text));
  schedule.request();
  const failed = {ok:false,error:{code:'DISK_FULL'}};
  assert.equal(await schedule.retain(async () => failed),failed);
  ui.text += '!';
  schedule.request();
  await actions.shift()();
  assert.deepEqual(writes,[]);
  await actions.shift()();
  assert.deepEqual(writes,['draft!']);
});

test('continuous input reaches its deadline; later typing gets one fresh debounce window', async () => {
  const ui = {file:{},text:''}, clock = saveClock(), writes = [], response = deferred();
  let actions = Promise.resolve();
  const schedule = createTextSaveSchedule(ui, fn => actions = actions.then(fn), () => {
    writes.push(ui.text);
    schedule.cancel();
    return response.promise;
  },clock);
  for (let i = 0; i < 5; i++) { ui.text += 'a'; schedule.changed(); clock.advance(400); }
  await tick();
  assert.deepEqual(writes,['aaaaa']);
  ui.text += 'b'; schedule.changed(); clock.advance(400);
  ui.text += 'c'; schedule.changed(); clock.advance(299);
  response.resolve();
  await actions;
  assert.deepEqual(writes,['aaaaa']);
  clock.advance(401);
  await actions;
  clock.advance(2000);
  await actions;
  assert.deepEqual(writes,['aaaaa','aaaaabc']);
});
