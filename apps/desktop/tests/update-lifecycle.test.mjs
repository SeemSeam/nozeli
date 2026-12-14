import test from 'node:test';
import assert from 'node:assert/strict';
import {createUpdateLifecycle} from '../src/main/update-lifecycle.mjs';
function fixture(idle=120){
 const state={ready:true,dirty:false,blocked:false},holds=[],jobs=[];let quit=0,flush=0;
 const record={ready:true,role:'shell',wc:{executeJavaScript:async()=>({...state})}};
 const workspace={senders:new Map([[1,record]]),receipts:new Map(),lifecycle:new Map(),drags:new Map(),flush:async()=>{flush++;}};
 const host={active:0,settled:async()=>{}},managedAgents={controllers:new Map([[1,{store:{state:{jobs}}}]]),busy:()=>false,stop:async()=>{}},powerMonitor={getSystemIdleTime:()=>idle};
 const lifecycle=createUpdateLifecycle({workspace,host,managedAgents,powerMonitor,isClosing:()=>false,freeze:value=>holds.push(value),quit:async()=>{quit++;}});
 return {state,holds,jobs,workspace,lifecycle,get quit(){return quit;},get flush(){return flush;}};
}

test('manual restart requires confirmed surface state and a settled terminal host',async()=>{
 const f=fixture(0),mode={manual:true};let state;
 f.workspace.senders.set(2,{kind:'task-process',role:'surface',ready:true,wc:{executeJavaScript:async()=>state}});
 const check=()=>f.lifecycle.canInstall(mode);
 for(state of [undefined,{ready:true},{ready:true,dirty:0,blocked:false}])assert.match((await check()).reason,/任务过程.*无法确认/);
 state={ready:true,dirty:true,blocked:false,reasonCode:'composition'};
 assert.match((await check()).reason,/任务过程.*输入法/);
 state.reasonCode='private text';const refused=await check();assert.equal(refused.ready,false);assert.doesNotMatch(refused.reason,/private text/);
 state={ready:true,dirty:false,blocked:true,reasonCode:'modal'};
 assert.match((await check()).reason,/任务过程.*对话框/);
 state={ready:true,dirty:false,blocked:false};
 f.workspace.projectTerminals={blocksUpdate:()=>true};assert.match((await check()).reason,/项目终端/);
 f.workspace.projectTerminals.blocksUpdate=()=>false;
 assert.equal(await f.lifecycle.prepareShutdown(mode),true);assert.equal(f.flush,1);await f.lifecycle.quit(mode);assert.equal(f.quit,1);
});

test('an operation-specific file recovery hold blocks update without depending on the generic preview flag',async()=>{
 const f=fixture(),record=[...f.workspace.senders.values()][0];
 record.treeRecoveryHolds=new Map([['original-operation',{status:'pending'}]]);
 assert.equal(record.recoveryHeld,undefined);assert.equal((await f.lifecycle.canInstall()).ready,false);
 assert.equal(await f.lifecycle.prepareShutdown(),false);assert.equal(f.flush,0);assert.equal(f.quit,0);
 record.treeRecoveryHolds.clear();assert.equal((await f.lifecycle.canInstall()).ready,true);
});
test('unsaved editors and queued work never reach update shutdown',async()=>{
 const f=fixture();f.state.dirty=true;assert.equal((await f.lifecycle.canInstall()).ready,false);assert.equal(await f.lifecycle.prepareShutdown(),false);assert.equal(f.flush,0);assert.deepEqual(f.holds,[]);
 f.state.dirty=false;f.jobs.push({status:'queued'});assert.equal((await f.lifecycle.canInstall()).ready,false);assert.equal(await f.lifecycle.prepareShutdown(),false);assert.equal(f.quit,0);
});
test('new dirty input during retention cancels restart and releases the update hold',async()=>{
 const f=fixture();let reason;f.workspace.flush=async()=>{f.state.dirty=true;f.state.reasonCode='note';};
 assert.equal(await f.lifecycle.prepareShutdown({},value=>{reason=value;}),false);assert.match(reason,/未保存的批注/);
 assert.deepEqual(f.holds,[true,false]);assert.equal(f.quit,0);
});
test('a retained idle scene is the only state allowed to quit for update',async()=>{
 const f=fixture();await assert.rejects(f.lifecycle.quit(),/新活动/);assert.equal(await f.lifecycle.prepareShutdown(),true);assert.deepEqual(f.holds,[true]);assert.equal(f.flush,1);await f.lifecycle.quit();assert.equal(f.quit,1);
});
test('resident websites block automatic shutdown until explicitly closed',async()=>{
 const f=fixture();f.workspace.onlineBrowser={slots:new Map([['website',{}]])};
 assert.equal((await f.lifecycle.canInstall()).ready,false);
 assert.equal(await f.lifecycle.prepareShutdown(),false);assert.equal(f.flush,0);assert.equal(f.quit,0);assert.deepEqual(f.holds,[]);
 f.workspace.onlineBrowser.slots.clear();assert.equal(await f.lifecycle.prepareShutdown(),true);await f.lifecycle.quit();assert.equal(f.quit,1);
});
test('explicit restart bypasses only idle time and still rejects dirty, queued and late edits',async()=>{
 const f=fixture(0),mode={manual:true};
 assert.equal((await f.lifecycle.canInstall()).ready,false);
 f.state.dirty=true;assert.equal(await f.lifecycle.prepareShutdown(mode),false);assert.equal(f.flush,0);
 f.state.dirty=false;f.jobs.push({status:'queued'});assert.equal(await f.lifecycle.prepareShutdown(mode),false);
 f.jobs.length=0;f.workspace.flush=async()=>{f.state.dirty=true;};
 assert.equal(await f.lifecycle.prepareShutdown(mode),false);assert.deepEqual(f.holds,[true,false]);assert.equal(f.quit,0);
 f.state.dirty=false;f.workspace.flush=async()=>{};
 assert.equal(await f.lifecycle.prepareShutdown(mode),true);await f.lifecycle.quit(mode);assert.equal(f.quit,1);
});
test('unknown native commit and incomplete closure refuse both automatic and explicit restart',async()=>{
 for(const field of ['commitUnknown','nativeCommitUnknown']){
  const f=fixture(),controller=[...f.workspace.senders.values()][0];
  // Add the real controller store gate without fabricating a queued job.
  const managed={controllers:new Map([[1,{store:{state:{jobs:[]},[field]:true}}]]),busy:()=>false};
  const lifecycle=createUpdateLifecycle({workspace:f.workspace,host:{active:0},managedAgents:managed,powerMonitor:{getSystemIdleTime:()=>120},isClosing:()=>false,freeze:()=>{throw Error('must not freeze')},quit:()=>{throw Error('must not quit')}});
  assert.equal((await lifecycle.canInstall()).ready,false);assert.equal(await lifecycle.prepareShutdown({manual:true}),false);assert.equal(controller.ready,true);
 }
 const f=fixture(),managed={controllers:new Map([[1,{store:{state:{jobs:[],works:[{status:'closing'}]}}}]]),busy:()=>false};
 const lifecycle=createUpdateLifecycle({workspace:f.workspace,host:{active:0},managedAgents:managed,powerMonitor:{getSystemIdleTime:()=>120},isClosing:()=>false});
 assert.equal((await lifecycle.canInstall({manual:true})).ready,false);
});
