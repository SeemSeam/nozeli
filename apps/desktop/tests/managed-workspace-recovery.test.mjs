import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {controlHost,controlManager} from './agent-control.fixture.mjs';
import {Controller} from '../src/agents/managed/controller.mjs';
import {Workspace} from '../src/agents/managed/workspace.mjs';
import {defineWorkspaceIO,legacyWorkspaceIO} from '../src/agents/managed/workspace-io.mjs';
import {managedRuntime} from '../src/agents/managed/managed-storage.mjs';

const local={enable:true,startResidents:false,localOnly:true};
async function fixture(t,first){
 const f=await controlHost({git:false}),id=f.project.id,storage=f.host.storage;
 const opened=[];
 const m=controlManager({...f,openController:async options=>{
  const c=await Controller.open(options);opened.push(c);
  if(opened.length===1)first?.(c);
  return c;
 }});
 t.after(async()=>{await m.stop();await f.done();});
 const opts={storage,projectId:id,contentRoot:f.content,runtimeRoot:await managedRuntime(storage,id)};
 return {id,m,opened,opts,open:()=>Workspace.open(opts.runtimeRoot,f.content,opts)};
}

for(const mode of ['rejected','timeout','unconfirmed'])test('failed resident start fences the actual workspace until '+mode+' stop recovers',async t=>{
 const gate=Promise.withResolvers();let attempts=0,blocked=true;
 const {m,id,opened}=await fixture(t,c=>{
  const stop=c.stop.bind(c);
  c.start=async()=>{await c.store.setDraft('frontdesk','Do not send');throw Error('resident startup failed');};
  c.stop=async options=>{
   attempts++;
   if(blocked){
    if(mode==='rejected')throw Error('exit pending');
    if(mode==='unconfirmed')return {confirmationComplete:false};
    await gate.promise;
   }
   return stop(options);
  };
 });
 try{
  m.stopTimeoutMs=40;
  await assert.rejects(m.connect(id,{enable:true}),/resident startup failed/);
  const store=opened[0].store,owner=await fs.readFile(store.lock);
  assert.equal(m.controllers.has(id),false);
  await assert.rejects(m.connect(id,local),{code:'WORKSPACE_HOST_BUSY'});
  assert.equal(opened.length,1);assert.deepEqual(await fs.readFile(store.lock),owner);
  if(mode==='timeout')assert.equal(attempts,1);
  if(mode==='rejected')await assert.rejects(m.stopProject(id),/exit pending/);
 }finally{blocked=false;gate.resolve();m.stopTimeoutMs=15000;}
 await m.connect(id,local);
 assert.equal(opened[0].store.closed,true);assert.equal(opened.length,2);
 assert.equal(opened[1].store.state.drafts.frontdesk,'Do not send');
 assert.equal((await m.status(id)).connectionError??null,null);
});

test('application shutdown retains a failed owner for a confirmed second close',async t=>{
 const {m,id,opened}=await fixture(t);await m.connect(id,local);
 const c=opened[0],stop=c.stop.bind(c);
 c.stop=async()=>{throw Error('not confirmed');};
 try{await assert.rejects(m.stop(),/not confirmed/);assert.equal(await fs.readFile(c.store.lock,'utf8'),c.store.owner);}
 finally{c.stop=stop;}
 await m.stop();assert.equal(c.store.closed,true);
});

test('constructor faults release original custody; failed release stays recoverable and same-pid lock cannot be stolen',async t=>{
 const {m,id,opts,open}=await fixture(t);
 const broken=defineWorkspaceIO({...legacyWorkspaceIO,get filesystem(){throw Error('workspace construction');}});
 await assert.rejects(Controller.open({...opts,workspaceIO:broken}),/workspace construction/);
 let blocked=true,lock;
 const io=defineWorkspaceIO({...legacyWorkspaceIO,async acquire(spec){
  const custody=await legacyWorkspaceIO.acquire(spec);lock=custody.lock;
  return {...custody,async release(){if(blocked)throw Error('release pending');return custody.release();}};
 },get executionWorkspaceOptions(){throw Error('controller construction');}});
 const build=m.openController;m.openController=options=>Controller.open({...options,workspaceIO:io});
 try{
  await assert.rejects(m.connect(id,local),/controller construction/);
  const owner=await fs.readFile(lock);m.openController=build;
  await assert.rejects(m.connect(id,local),{code:'WORKSPACE_HOST_BUSY'});
  await assert.rejects(Controller.open({...opts,localOnly:true}),{code:'WORKSPACE_HOST_BUSY',message:/当前应用/});
  assert.deepEqual(await fs.readFile(lock),owner);
 }finally{blocked=false;m.openController=build;}
 await m.connect(id,local);await m.stopProject(id);
 const free=await open();await free.close();
});

test('cold todo and simultaneous local and online admissions use a single workspace in sequence',{timeout:15000},async t=>{
 const {m,id,open,opened}=await fixture(t,c=>{c.start=async()=>{c.started=true;};});
 const store=await open();await store.mutate(()=>store.state.todos.push({id:'one',kind:'system',status:'open',text:'Keep'}));await store.close();
 const entered=Promise.withResolvers(),release=Promise.withResolvers(),temporary=m.withTemporaryWorkspace.bind(m);
 m.withTemporaryWorkspace=(id,project,run)=>temporary(id,project,async s=>{entered.resolve();await release.promise;return run(s);});
 const todo=m.invoke('managed.todo.manage',{projectId:id,todoId:'one',expectedRevision:0,requestKey:'cold-todo-request',action:'close',reason:'dismissal'});
 await entered.promise;
 const read=m.connect(id,local),online=m.connect(id,{enable:true});
 try{while(!m.flights.has(id))await new Promise(resolve=>setImmediate(resolve));assert.equal(opened.length,0);}
 finally{release.resolve();}
 const [result,,connected]=await Promise.all([todo,read,online]);
 assert.equal(result.status,'closed');assert.equal(connected.ready,true);assert.equal(opened.length,1);
 assert.equal(opened[0].store.state.todos.find(row=>row.id==='one').status,'closed');
});
