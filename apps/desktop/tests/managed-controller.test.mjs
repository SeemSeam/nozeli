import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {openTestController,openTestWorkspace} from './project-storage.fixture.mjs';
import {dispositionIntent} from './disposition-intent.fixture.mjs';
import {staticReport} from './static-report.fixture.mjs';
import {ManagedProjects} from '../src/agents/managed-projects.mjs';
import {restoreExecutionIntents} from '../src/agents/managed/restart-recovery.mjs';
// Deterministic lifecycle coverage of the formal runtime; no real model claims.
import {Controller} from '../src/agents/managed/controller.mjs';
const wait=async fn=>{const end=Date.now()+15000;while(Date.now()<end){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw new Error('condition timeout');};
const submitBackground=(c,text,options={})=>!text||text.startsWith('light')?c.send('frontdesk',text,options):c.submitTask(text,{requestKey:randomUUID(),...options});
async function admitHostJob(c,target,text){
 const receipt=await c.enqueue(target,'initial',text);
 await c.store.mutate(()=>{const job=c.store.state.jobs.find(row=>row.id===receipt.jobId);Object.assign(job,{status:'running',revision:c.store.find(target).revision,promptStartedAt:Date.now()});c.store.find(target).zeroActivity=false;});
 c.current.set(target,c.store.state.jobs.find(row=>row.id===receipt.jobId));
 await c.session(target);return receipt;
}
async function fixture(t,{automatic=true}={}){const root=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-controller-'));const calls=[],all=[];let dropEmpty=false;
 // Raw-verbatim prompt contract: frontdesk/front and intake prompts carry the exact
 // sender text (host handoff facts may only PREFIX an intake prompt), so the fake
 // routes on the raw tail and reports transport facts through the runtime contract.
 class FakeSession{constructor(spec,target){Object.assign(this,spec,{target,closed:false,busy:false,interactions:[],contextEpoch:'compaction:0:root',hasPrompted:false,phase:'idle',toolsDigest:'fixture-native-schema'});}async preflightToolsDigest(){}async assertToolsDigest(){}async start(id){if(id&&dropEmpty)throw Object.assign(new Error('PI_SESSION_FILE_NOT_FOUND'),{code:'PI_SESSION_FILE_NOT_FOUND'});this.threadId=id||randomUUID();calls.push({type:'start',target:this.target,threadId:this.threadId});return this;}async prompt(text,opts={}){this.hasPrompted=true;this.busy=true;this.phase='prompting';calls.push({type:'prompt',target:this.target,text});const requestId=randomUUID(),contentDigest=createHash('sha256').update(text,'utf8').digest('hex');const transport=status=>this.onTransportFact?.({status,kind:'prompt',sessionId:this.threadId,epoch:this.contextEpoch,requestId,jobId:opts.job?.id,attempt:1,contentDigest});try{await transport('prepared');await new Promise(r=>setTimeout(r,15));const tool=(name,args)=>this.onTool({tool:name,arguments:args,threadId:this.threadId,callId:randomUUID()});if(this.target==='frontdesk'&&!text.startsWith('light'))await tool('nozeli_handoff',{reason:'specialist'});else if(this.target==='orchestrator'&&opts.job?.type!=='backstage'){const input=text.split('\n\n').at(-1);if(input.startsWith('light manual answer'))await tool('nozeli_manage',{action:'clarify',text:'fixture routing clarification'});else await tool('nozeli_dispatch',{name:'worker '+randomUUID().slice(0,4),brief:text});}else if(!['frontdesk','orchestrator'].includes(this.target))await tool('nozeli_publish',{kind:'result',content:staticReport('Verified fixture report'),files:[]});await transport('native-record-confirmed');await transport('settled');return {text:'fixture response',threadId:this.threadId,turnId:randomUUID()};}finally{this.busy=false;this.phase='idle';}}async stop(){this.closed=true;return {confirmationComplete:true};}}
 const options={runtimeRoot:path.join(root,'data'),contentRoot:path.join(root,'content'),sessionFactory:(spec,target)=>new FakeSession(spec,target)};const c=await openTestController(options);all.push(c);await c.start();await wait(()=>!c.kicking);c.started=automatic;t.after(async()=>{await Promise.all(all.map(c=>c.stop()));await fs.rm(root,{recursive:true,force:true});});return {c,root,calls,loseEmptyThreads:()=>{dropEmpty=true;},reopen:async()=>{const n=await openTestController(options);all.push(n);await n.start();return n;}};}
test('two nonterminal reads stop as a typed unrouted intake without new work or retry',async t=>{
 const {c,calls}=await fixture(t);
 const session=c.sessions.get('orchestrator');let reads=0;
 session.prompt=async(text,opts)=>{
  calls.push({type:'prompt',target:'orchestrator',text});
  const requestId=randomUUID(),entryId='status-only-user-entry';
  const send=status=>session.onTransportFact({status,kind:'prompt',sessionId:session.threadId,epoch:session.contextEpoch,requestId,jobId:opts.job.id,attempt:1,contentDigest:createHash('sha256').update(text).digest('hex'),...(status==='native-record-confirmed'?{entryId}:{})});
  await send('prepared');await send('native-record-confirmed');
  for(let i=0;i<2;i++){
   const result=await session.onTool({tool:'nozeli_manage',arguments:{action:'status'},threadId:session.threadId,callId:randomUUID()});
   assert.equal(result.continueTurn,true);assert.equal(result.readOnly,true);reads++;
  }
  await send('settled');
  return {completion:'provider-completed',providerStatus:'completed',delivery:{phase:'native-record-confirmed',requestId,text:{entryId}}};
 };
 const {jobId}=await submitBackground(c,'status-only request');
 await wait(()=>c.store.state.jobs.some(j=>j.id===jobId&&j.status==='failed')&&!c.running.has('orchestrator'));
 const original=c.store.state.jobs.find(j=>j.id===jobId);
 assert.equal(reads,2);assert.equal(original.errorCode,'INTAKE_ROUTE_REQUIRED');assert.equal(original.routing,undefined);
 assert.equal(original.restartRecovery.kind,'needs-reconciliation');assert.equal(c.store.state.works.length,0);assert.equal((await c.maintenance.read()).bugs.length,0);
 const projectInstanceId=c.store.projectInstanceId;
 assert.equal(c.intakeReconcile(jobId,projectInstanceId).nativeEntryId,'status-only-user-entry');
 await assert.rejects(c.retryIntake(jobId,'must-not-clone'),{code:'INTAKE_REPLAY_FORBIDDEN'});
 const next=await submitBackground(c,'independent queued instruction');
 await wait(()=>!c.kicking);
 assert.equal(c.store.state.jobs.find(j=>j.id===next.jobId).status,'queued');
 assert.equal((await c.intakeWithdraw(jobId,projectInstanceId)).effectUnknown,true);
 await wait(()=>c.store.state.works.some(w=>w.sourceJob===next.jobId));
 assert.equal(c.store.state.jobs.find(j=>j.id===jobId).status,'failed');
 assert.equal(calls.filter(row=>row.type==='prompt'&&row.target==='orchestrator'&&row.text.includes('status-only request')).length,1);
});

test('automatic queue releases quota on user end while preserving prior Worker history',async t=>{const {c,calls}=await fixture(t);await submitBackground(c, 'task A');await submitBackground(c, 'task B');await wait(()=>c.store.state.works.length===2&&c.store.state.works[0].status==='review');const [a,b]=c.store.state.works;assert.equal(b.status,'queued');assert.equal(c.store.used(),1);assert.equal(calls.filter(x=>x.type==='start'&&!['frontdesk','orchestrator'].includes(x.target)).length,1);await wait(()=>!c.running.has(a.id));await c.endWork(a.id,{revision:a.revision,decision:'accept'});await wait(()=>c.store.find(b.id).status==='review');assert.equal(c.store.find(a.id).status,'ended');assert.notEqual(c.store.find(a.id).threadId,c.store.find(b.id).threadId);assert.equal(c.store.used(),1);assert((await fs.stat(c.store.find(a.id).closure.workerHome.historyPath)).isDirectory());});
test('manual draft holds automatic intake until released without losing original request',async t=>{const {c}=await fixture(t);await c.setDraft('orchestrator','unsent manual draft');await submitBackground(c, 'task original');await wait(()=>c.store.state.jobs.some(j=>j.target==='orchestrator'));assert.equal(c.store.state.works.length,0);assert.equal(c.store.state.drafts.orchestrator,'unsent manual draft');await c.setDraft('orchestrator','');await wait(()=>c.store.state.works[0]?.status==='review');assert.equal(c.store.state.works[0].request,'task original');});
test('reopen retains review, resident and worker thread ids, quota and unsent draft',async t=>{const {c,reopen}=await fixture(t);await submitBackground(c, 'task A');await wait(()=>c.store.state.works[0]?.status==='review'&&!c.running.size);const w=structuredClone(c.store.state.works[0]),front=c.store.state.residents.frontdesk.threadId;await c.setDraft(w.id,'my draft');await c.stop();const next=await reopen();assert.equal(next.store.state.residents.frontdesk.threadId,front);assert.equal(next.store.find(w.id).status,'review');assert.equal(next.store.find(w.id).threadId,w.threadId);assert.equal(next.store.state.drafts[w.id],'my draft');assert.equal(next.store.used(),1);assert.equal(next.snapshot().agents.find(a=>a.target===w.id).resumable,true);await next.send(w.id,'follow up');await wait(()=>next.store.find(w.id).revision===2&&next.store.find(w.id).status==='review');assert.equal(next.store.find(w.id).threadId,w.threadId);});
test('failed stale end check does not detach running job state from durable job record',async t=>{const {c}=await fixture(t);await submitBackground(c, 'task A');await wait(()=>c.store.state.works[0]?.status==='review'&&!c.running.size);const id=c.store.state.works[0].id;await assert.rejects(c.endWork(id,{revision:0,decision:'accept'}),/stale/);await c.send(id,'followup');await wait(()=>c.store.find(id).revision===2&&c.store.find(id).status==='review'&&!c.running.size);assert.equal(c.store.state.jobs.at(-1).status,'completed');});

;

test('missing empty native thread can restart without changing Work identity or replaying input',async t=>{const {c,reopen,loseEmptyThreads}=await fixture(t,{automatic:false});const w=await c.store.submit('empty worker','brief');await c.store.activate(w.id);await c.session(w.id);const old=c.store.find(w.id).threadId;await c.stop();loseEmptyThreads();const next=await reopen();await next.session(w.id);assert.notEqual(next.store.find(w.id).threadId,old);assert.equal(next.store.find(w.id).status,'running');assert.equal(next.store.find(w.id).restartRecovery?.kind,'needs-reconciliation');assert.equal(next.store.state.jobs.length,0);assert.equal(next.store.used(),1);assert.equal(next.store.state.recoveryEvents.filter(e=>e.type==='pi-zero-activity-restarted').length,3);});
test('missing native history after accepted execution never silently starts a new conversation',async t=>{const {c,reopen,loseEmptyThreads}=await fixture(t);await submitBackground(c,'light question');await wait(()=>!c.running.size&&c.store.state.jobs[0]?.status==='completed');await c.stop();loseEmptyThreads();await assert.rejects(reopen(),/PI_SESSION_FILE_NOT_FOUND/);});
;
test('connection failure preserves exact input and reason without model-configuration advice or automatic replay',async t=>{
 const {c}=await fixture(t);c.sessions.get('frontdesk').prompt=async()=>{throw Object.assign(Error('write closed'),{code:'EPIPE'});};const accepted=await submitBackground(c, 'light exact input');await wait(()=>c.store.state.jobs.find(job=>job.id===accepted.jobId)?.status==='failed'&&!c.running.size);
 const inputs=c.store.state.jobs.filter(job=>job.target==='frontdesk'&&job.type==='front');assert.equal(inputs.length,1);const saved=inputs[0];assert.equal(saved.id,accepted.jobId);assert.equal(saved.text,'light exact input');const message=c.store.state.messages.findLast(m=>m.speaker==='system'&&m.jobId===accepted.jobId);assert(message.text.includes('write closed'));assert(message.text.includes('连接中断'));assert(!message.text.includes('模型配置'));assert.equal(saved.error,'write closed');
 for(const event of c.store.state.backstageEvents??[])assert(c.store.state.jobs.filter(job=>job.type==='backstage'&&job.context?.backstageEventKey===event.key).length<=1,'one backstage job per original event');
});
test('role skills retain resident identity and existing worker bindings while changing new workers',async t=>{const {c}=await fixture(t);const front=c.store.state.residents.frontdesk.threadId;await c.setBinding('frontdesk',{provider:'pi'});assert.equal(c.store.state.residents.frontdesk.threadId,front);await submitBackground(c, 'task A');await wait(()=>c.store.state.works[0]?.status==='review'&&!c.running.size);const first=c.store.state.works[0],original=structuredClone(first.binding);await c.setBinding('worker',{provider:'pi',skills:['nozeli-worker-report']});assert.deepEqual(c.store.find(first.id).binding,original);await c.endWork(first.id,{revision:1,decision:'accept'});await wait(()=>c.store.find(first.id).status==='ended'&&!c.running.size);await submitBackground(c, 'task B');await wait(()=>c.store.state.works[1]?.status==='review'&&!c.running.size);assert.equal(c.store.state.works[1].binding.effort,undefined);assert.deepEqual(c.store.state.works[1].binding.skills,['nozeli-worker-report','nozeli-worker-task-boundary']);await assert.rejects(c.setBinding('worker',{skills:['unknown.md']}),/unknown/);});
test('resident settings reject accepted queued input rather than bypass it',async t=>{const {c}=await fixture(t);const before=structuredClone(c.store.state.bindings.frontdesk);await c.setDraft('frontdesk','hold automatic input');await c.enqueue('frontdesk','front','light question');await assert.rejects(c.setBinding('frontdesk',{provider:'pi'}),/accepted input/);assert.deepEqual(c.store.state.bindings.frontdesk,before);});
test('native composer holds automatic intake and rejects another manual input until released',async t=>{const {c}=await fixture(t);c.nativeDraftTargets.add('orchestrator');await submitBackground(c, 'task original');await wait(()=>c.store.state.jobs.some(j=>j.target==='orchestrator'&&j.status==='queued'));assert.equal(c.store.state.works.length,0);await assert.rejects(c.send('orchestrator','other manual input'),{code:'NATIVE_DRAFT_PENDING'});c.nativeDraftTargets.delete('orchestrator');c.kick();await wait(()=>c.store.state.works[0]?.status==='review'&&!c.running.size);assert.equal(c.store.state.works[0].request,'task original');});
test('submitted native orchestrator draft runs before held automatic intake without losing it',async t=>{const {c,calls}=await fixture(t);c.nativeDraftTargets.add('orchestrator');await submitBackground(c, 'task original');await wait(()=>c.store.state.jobs.some(j=>j.target==='orchestrator'&&j.status==='queued'));await c.send('orchestrator','light manual answer',{priority:true,native:true});assert.equal(c.store.state.jobs.filter(j=>j.target==='orchestrator')[0].text,'light manual answer');c.nativeDraftTargets.delete('orchestrator');c.kick();await wait(()=>c.store.state.works[0]?.status==='review'&&!c.running.size);assert.equal(c.store.state.works[0].request,'task original');assert.ok(calls.filter(x=>x.type==='prompt'&&x.target==='orchestrator')[0].text.endsWith('light manual answer'));});
test('rejected input preserves the durable composer draft',async t=>{const {c}=await fixture(t);await c.setDraft('frontdesk','keep this draft');await assert.rejects(submitBackground(c, ''),/invalid input/);assert.equal(c.store.state.drafts.frontdesk,'keep this draft');});

test('explicit tag input dispatches serially without consuming independent main draft or releasing automatic input',async t=>{
 const {c,calls}=await fixture(t);const thread=c.sessions.get('frontdesk').threadId;
 await c.setDraft('frontdesk','UNSENT_MAIN_ALPHA');
 c.restarting=new Map([['frontdesk',Promise.resolve()]]);
 const automatic=await c.enqueue('frontdesk','front','light automatic held');
 const first=await c.send('frontdesk','light tag question',{requestKey:'explicit-tag-first',draftText:'tag question'});
 const second=await c.send('frontdesk','light tag followup',{requestKey:'explicit-tag-second',draftText:'tag followup'});
 const duplicate=await c.send('frontdesk','light tag question',{requestKey:'explicit-tag-first',draftText:'tag question'});assert.equal(duplicate.jobId,first.jobId);
 c.restarting.delete('frontdesk');c.kick();
 await c.setDraft('frontdesk','UNSENT_MAIN_NEWER');
 await wait(()=>[first,second].every(receipt=>c.store.state.jobs.find(job=>job.id===receipt.jobId)?.status==='completed')&&!c.running.size);
 assert.equal(c.store.state.drafts.frontdesk,'UNSENT_MAIN_NEWER');
 assert.equal(c.sessions.get('frontdesk').threadId,thread);
 assert.equal(c.store.state.jobs.find(job=>job.id===automatic.jobId).status,'queued');
 assert.deepEqual(calls.filter(call=>call.type==='prompt'&&call.target==='frontdesk').map(call=>call.text),['light tag question','light tag followup']);
 assert.equal(c.store.state.jobs.length,3);
});

test('native draft still fences already accepted explicit input until deliberately cleared',async t=>{
 const {c,calls}=await fixture(t);c.restarting=new Map([['frontdesk',Promise.resolve()]]);
 await c.setDraft('frontdesk','UNSENT_MAIN_ALPHA');
 const accepted=await c.send('frontdesk','light explicit waiting',{requestKey:'explicit-native-fence',draftText:'tag input'});
 c.nativeDraftTargets.add('frontdesk');c.restarting.delete('frontdesk');await c.pump();
 assert.equal(c.store.state.jobs.find(job=>job.id===accepted.jobId).status,'queued');
 assert.equal(calls.filter(call=>call.type==='prompt').length,0);
 await assert.rejects(c.send('frontdesk','light rejected',{draftText:'tag input'}),{code:'NATIVE_DRAFT_PENDING'});
 assert.equal(c.store.state.drafts.frontdesk,'UNSENT_MAIN_ALPHA');
 c.nativeDraftTargets.delete('frontdesk');c.kick();
 await wait(()=>c.store.state.jobs.find(job=>job.id===accepted.jobId).status==='completed'&&!c.running.size);
 assert.equal(c.store.state.drafts.frontdesk,'UNSENT_MAIN_ALPHA');
});

test('failed turn keeps durable inputs; retry and restore deliver raw prompts without fact backfill',async t=>{
 const {c,reopen,calls}=await fixture(t);const first=await submitBackground(c, 'light first');await wait(()=>!c.running.size&&c.store.state.jobs.find(job=>job.id===first.jobId)?.status==='completed');
 await c.store.mutate(()=>c.store.state.messages.push({id:'external-update',target:'orchestrator',audience:'frontdesk',speaker:'system',text:'Important outside update'}));c.sessions.get('frontdesk').prompt=async()=>{throw Error('fixture provider failure');};const failed=await submitBackground(c, 'light failed');await wait(()=>!c.running.size&&c.store.state.jobs.find(job=>job.id===failed.jobId)?.status==='failed');assert.equal(c.store.state.jobs.find(job=>job.id===failed.jobId).text,'light failed');assert(c.store.state.messages.some(message=>message.id==='external-update'));
 const retried=await submitBackground(c, 'light retry');await wait(()=>!c.running.size&&c.store.state.jobs.find(job=>job.id===retried.jobId)?.status==='completed');const retry=calls.filter(x=>x.type==='prompt'&&x.target==='frontdesk').at(-1);assert.equal(retry.text,'light retry');assert(!retry.text.includes('Important outside update'));assert(!retry.text.includes('light first'));await c.stop();const restored=await reopen();await wait(()=>!restored.running.size&&!restored.kicking);const restarted=await submitBackground(restored, 'light after restart');await wait(()=>!restored.running.size&&restored.store.state.jobs.find(job=>job.id===restarted.jobId)?.status==='completed');const after=calls.filter(x=>x.type==='prompt'&&x.target==='frontdesk').at(-1);assert.equal(after.text,'light after restart');assert(!after.text.includes('Important outside update'));assert(!after.text.includes('light first'));assert(restored.store.state.messages.some(message=>message.id==='external-update'));
 for(const receipt of [first,failed,retried,restarted])assert.equal(restored.store.state.jobs.filter(job=>job.id===receipt.jobId&&job.target==='frontdesk'&&job.type==='front').length,1);
 assert.equal(restored.store.state.jobs.filter(job=>job.target==='frontdesk'&&job.type==='front').length,4);
 for(const event of restored.store.state.backstageEvents??[])assert(restored.store.state.jobs.filter(job=>job.type==='backstage'&&job.context?.backstageEventKey===event.key).length<=1,'one backstage job per original event');
});

test('restoring Worker keeps durable identity visible while provider start is pending',async t=>{
 const {c,reopen}=await fixture(t);await submitBackground(c, 'task identity');await wait(()=>!c.running.size&&c.store.state.works[0]?.status==='review');const w=structuredClone(c.store.state.works[0]);await c.stop();const next=await reopen(),factory=next.sessionFactory;let release;const gate=new Promise(r=>release=r);
 let starts=0,concurrent,resolved;
 next.sessionFactory=(spec,target)=>{const session=factory(spec,target),start=session.start.bind(session);session.start=async id=>{starts++;await gate;return start(id);};return session;};
 const pending=next.session(w.id);
 try{await wait(()=>next.sessions.has(w.id));concurrent=next.session(w.id);const shown=next.snapshot().agents.find(a=>a.target===w.id);assert.equal(shown.threadId,w.threadId);assert.equal(shown.starting,true);}finally{release();resolved=await Promise.all([pending,concurrent]);}
 assert.equal(resolved[0],resolved[1],'concurrent native attach must resolve to the original initialized owner');assert.equal(resolved[0],next.sessions.get(w.id));assert.equal(starts,1,'concurrent native attach must not start another provider session');assert.equal(next.snapshot().agents.find(a=>a.target===w.id).threadId,w.threadId);
});
;
;
test('proven pre-prompt interruption restores original Work requirements on explicit continuation',async t=>{
 const {c,reopen,calls,loseEmptyThreads}=await fixture(t,{automatic:false});const w=await c.store.submit('ORIGINAL_EMPTY_REQUEST_731','ORIGINAL_EMPTY_BRIEF_731');await c.store.activate(w.id);await c.session(w.id);
 await c.store.mutate(()=>{const j=c.queueJob(w.id,'initial','original accepted input');j.status='interrupted';c.store.state.jobs.find(x=>x.id===j.id).status='interrupted';c.store.find(w.id).status='paused';});await c.stop();loseEmptyThreads();const next=await reopen();await next.send(w.id,'explicit continuation');await wait(()=>next.store.find(w.id).status==='review'&&!next.running.size);
 const prompt=calls.findLast(x=>x.type==='prompt'&&x.target===w.id).text;assert(prompt.includes('ORIGINAL_EMPTY_REQUEST_731'));assert(prompt.includes('ORIGINAL_EMPTY_BRIEF_731'));assert(prompt.includes('explicit continuation'));assert.equal(next.store.state.works.length,1);
});

;

;

;

;

;

;

;

test('Worker document reads and recoverable edit failures preserve the admitted host job and isolated files', async t => {
  const { c } = await fixture(t,{automatic:false});
  await fs.writeFile(path.join(c.store.content, 'source.txt'), 'baseline\n');
  const work = await c.store.submit('edit source safely', 'read and recover rejected edits');
  await c.store.activate(work.id);
  const opened = await admitHostJob(c,work.id,'read and edit source');
  const directory = c.execution.directory(work.id);
  const execute = (tool, callId, args) => c.onTool(work.id, { tool, callId, arguments: args });
  const active = () => {
    assert.equal(c.current.get(work.id).id, opened.jobId);
    assert.equal(c.store.find(work.id).status, 'running');
    assert.equal(c.store.state.jobs.find(job => job.id === opened.jobId).status, 'running');
  };
  const read = await execute('nozeli_document_read', 'read-baseline', { relPath: 'source.txt' });
  assert.equal(read.ok, true);
  assert.equal(read.value.text, 'baseline\n');
  const foreign = await execute('nozeli_document_apply', 'foreign-handle', { readHandle: 'not-current', replacements: [{ oldText: 'x', newText: 'y' }] });
  assert.equal(foreign.error.code, 'READ_HANDLE_REJECTED'); active();
  await fs.writeFile(path.join(directory, 'source.txt'), 'new baseline\n');
  const stale = await execute('nozeli_document_apply', 'stale-baseline', { readHandle: read.value.readHandle, replacements: [{ oldText: 'baseline', newText: 'bad' }] });
  assert.equal(stale.error.code, 'STALE_VERSION'); active();
  const current = await execute('nozeli_document_read', 'read-current', { relPath: 'source.txt' });
  const invalid = await execute('nozeli_document_apply', 'invalid-range', { readHandle: current.value.readHandle, replacements: [{ oldText: 'absent from the read text', newText: 'bad' }] });
  assert.equal(invalid.error.code, 'REPLACEMENT_NOT_FOUND'); active();
  const escaping = await execute('nozeli_document_read', 'escaping-read', { relPath: '../outside.txt' });
  assert.equal(escaping.ok, false); active();
  const applied = await execute('nozeli_document_apply', 'safe-edit', { readHandle: current.value.readHandle, replacements: [{ oldText: 'new baseline', newText: 'verified new baseline' }] });
  assert.equal(await fs.readFile(path.join(directory, 'source.txt'), 'utf8'), 'verified new baseline\n');
  assert.equal(await fs.readFile(path.join(c.store.content, 'source.txt'), 'utf8'), 'baseline\n');
});


test('accepted input failure persists before failed native stop and retains unconfirmed owner', async t => {
  const { c } = await fixture(t);
  const session = c.sessions.get('frontdesk'), originalStop = session.stop.bind(session);
  const hold = Object.assign(Error('collab-close-failed'), { code: 'OMP_COLLAB_HOLD' });
  let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  session.prompt = async () => { throw Object.assign(Error('provider 502 Upstream access forbidden'), { code: 'PI_PROVIDER_REQUEST_FAILED', failureOrigin: 'provider' }); };
  session.stop = async () => { entered(); await gate; throw hold; };
  try {
    const accepted = await c.send('frontdesk', 'light preserve exact accepted input');
    await waiting;
    const saved = c.store.state.jobs.find(job => job.id === accepted.jobId);
    assert.equal(c.store.state.jobs.filter(job => job.target === 'frontdesk' && job.type === 'front').length, 1);
    assert.equal(saved.status, 'failed');
    assert.equal(saved.text, 'light preserve exact accepted input');
    assert.equal(saved.error, 'provider 502 Upstream access forbidden');
    assert.equal(saved.failureOrigin, 'provider');
    assert.equal(saved.maintenanceBugId, undefined);
    const owner = structuredClone(c.store.state.providers.frontdesk);
    release();
    await wait(() => !c.running.size && Boolean(c.store.state.jobs.find(job => job.id === accepted.jobId)?.cleanupFailure));
    const cleaned = c.store.state.jobs.find(job => job.id === accepted.jobId);
    assert.equal(cleaned.status, 'failed');
    assert.deepEqual(c.store.state.providers.frontdesk, owner);
    assert.equal(cleaned.cleanupFailure.exitConfirmed, false);
    assert.equal(c.store.state.jobs.filter(job => job.target === 'frontdesk' && job.type === 'front').length, 1);
    for (const event of c.store.state.backstageEvents ?? []) assert(c.store.state.jobs.filter(job => job.type === 'backstage' && job.context?.backstageEventKey === event.key).length <= 1, 'one backstage job per original event');
  } finally { release(); session.stop = originalStop; }
});

test('late cancelled input remains cancelled while failed cleanup evidence is retained', async t => {
  const { c } = await fixture(t);
  const session = c.sessions.get('frontdesk'), originalStop = session.stop.bind(session);
  session.prompt = async () => {
    await c.store.mutate(() => { c.store.state.jobs.at(-1).status = 'cancelled'; });
    throw Error('late provider failure');
  };
  session.stop = async () => { throw Object.assign(Error('private callback failure'), { code: 'OMP_COLLAB_HOLD' }); };
  try {
    await c.send('frontdesk', 'light cancelled accepted input');
    await wait(() => !c.running.size && Boolean(c.store.state.jobs.at(-1).cleanupFailure));
    const saved = c.store.state.jobs.at(-1);
    assert.equal(saved.status, 'cancelled');
    assert.equal(saved.error, undefined);
    assert.equal(c.store.state.messages.some(message => message.jobId === saved.id && message.speaker === 'system'), false);
    assert.equal(JSON.stringify(saved.cleanupFailure).includes('private'), false);
  } finally { session.stop = originalStop; }
});
;
test('nozeli_publish uses one content body and kind binds its format without legacy aliases',async t=>{
 const {c,root}=await fixture(t,{automatic:false});
 const work=await c.store.submit('publish field contract','bound original material');
 await c.store.activate(work.id);
 const session=await c.session(work.id);
 await admitHostJob(c,work.id,'first original input');
 const publish=(arguments_,callId)=>c.onTool(work.id,{tool:'nozeli_publish',arguments:arguments_,callId});
 for(const [arguments_,callId] of [
  [{kind:'problem',text:'legacy body',files:[]},'reject-legacy-text'],
  [{kind:'result',content:staticReport('valid HTML'),text:'',files:[]},'reject-extra-empty-text'],
  [{kind:'problem',content:'选择？',html:staticReport('legacy field'),files:[]},'reject-extra-html'],
  [{kind:'notice',content:'body',files:[]},'reject-kind'],
  [{kind:'problem',content:'q',files:[],unexpected:true},'reject-extra-key'],
  [{kind:'result',content:'',files:[]},'reject-empty-body'],
 ]){
  await assert.rejects(publish(arguments_,callId),{code:'PUBLICATION_ARGUMENTS_INVALID'});
  assert.equal(c.store.state.receipts.some(receipt=>receipt.id===callId),false,'invalid arguments never publish');
 }
 assert.deepEqual(c.store.state.receipts.filter(r=>r.workId===work.id),[]);
 const question='# 请选择数据源\n\n已完成基础核对。继续用 notes.txt 还是改为数据库？\n';
 const published=await publish({kind:'problem',content:question,files:[]},'problem-text-receipt');
 assert.equal(published.saved,true);assert.equal(published.kind,'problem');assert.equal(published.duplicate,undefined);
 const receipt=c.store.state.receipts.find(r=>r.id==='problem-text-receipt');
 assert.equal(receipt.report.format,'markdown');assert.equal(receipt.report.manifestDigest,null);
 assert.equal((await c.store.readObject(receipt.report.digest).then(bytes=>bytes.toString('utf8'))),question);
 const replay=await publish({kind:'problem',content:question,files:[]},'problem-text-receipt');
 assert.equal(replay.duplicate,true);assert.equal(replay.object,receipt.objectId);
 await assert.rejects(publish({kind:'problem',content:question+'\n改动后的重放',files:[]},'problem-text-receipt'),/receipt collision/);
 await c.store.settle(work.id);c.current.delete(work.id);
 assert.equal(c.store.find(work.id).status,'paused');
 await c.store.continue(work.id);
 await admitHostJob(c,work.id,'user answer');
 const result=await publish({kind:'result',content:staticReport('最终结论已核对'),files:[]},'result-html-receipt');
 assert.equal(result.saved,true);
 const resultReceipt=c.store.state.receipts.find(r=>r.id==='result-html-receipt');
 assert.equal(resultReceipt.report.format,'html-static');
 assert.ok((await c.store.readObject(resultReceipt.report.digest)).length>0);
 assert.ok(JSON.parse((await c.store.readObject(resultReceipt.report.manifestDigest)).toString('utf8')));
 await c.store.settle(work.id);c.current.delete(work.id);
 assert.equal(c.store.find(work.id).status,'review');
 const problemAfter=structuredClone(c.store.state.receipts.find(r=>r.id==='problem-text-receipt').report);
 assert.deepEqual(problemAfter,receipt.report);
 assert.equal((await c.store.readObject(receipt.report.digest).then(bytes=>bytes.toString('utf8'))),question);
});

test('conversation queues park idle normal and preserve FIFO within each lane',async t=>{
 const {c,calls}=await fixture(t,{automatic:false});
 const submit=(text,lane,requestKey)=>c.send('frontdesk',text,{lane,requestKey});
 const a=await submit('light parked one','normal','queue-normal-one');
 const b=await submit('light parked two','normal','queue-normal-two');
 await c.pump();
 assert.equal(calls.filter(x=>x.type==='prompt').length,0);
 assert.deepEqual(c.frontdeskChatRead().queueItems.map(row=>row.id),[a.jobId,b.jobId]);
 assert.equal(c.store.state.messages.some(m=>m.jobId===a.jobId),false);
 const first=await submit('light next one','next','queue-next-one');
 await submit('light next two','next','queue-next-two');
 assert.deepEqual(await submit('light next one','next','queue-next-one'),{...first,duplicate:true});
 await assert.rejects(submit('light next one','normal','queue-next-one'),{code:'CHAT_REQUEST_COLLISION'});
 await c.chatControl({queueId:b.jobId});
 c.started=true;c.kick();
 await wait(()=>!c.running.size&&c.store.state.jobs.find(j=>j.id===a.jobId)?.status==='completed');
 assert.deepEqual(calls.filter(x=>x.type==='prompt').map(x=>x.text),['light next one','light next two','light parked one']);
 assert.equal(c.store.state.messages.some(m=>m.jobId===b.jobId),false);
});

test('Work queue and timeline reads are exactly scoped; instruction draft CAS is independent',async t=>{
 const {c}=await fixture(t,{automatic:false});
 const {id:workId}=await c.store.submit('first Work','first brief');
 const {id:otherId}=await c.store.submit('second Work','second brief');
 await c.store.activate(workId);
 const {revision}=await c.workChatRead({workId});
 const plan={workId,revision,requestKey:'worker-queue-001',text:'exclusive pending input',lane:'normal'};
 const first=await c.workChatSend(plan),view=await c.workChatRead({workId});
 assert.deepEqual(view.queueItems,[{id:first.jobId,text:plan.text,lane:'normal'}]);
 assert.deepEqual((await c.workChatRead({workId:otherId})).queueItems,[]);
 assert.equal(view.taskFrame.entries.some(e=>e.jobId===first.jobId),false);
 await assert.rejects(c.chatControl({workId:otherId,revision:c.store.find(otherId).revision,queueId:first.jobId},{work:true}),{code:'CHAT_ITEM_NOT_PENDING'});
 await assert.rejects(c.workChatSend({...plan,requestKey:'worker-queue-002',revision:revision+1}),{code:'WORK_REVISION_STALE'});
 await c.reviewInstructionSave({workId,expectedRevision:0,text:'independent unsent draft'});
 await c.chatControl({workId,revision,queueId:first.jobId},{work:true});
 assert.equal((await c.workChatSend(plan)).duplicate,true);
 assert.equal((await c.workChatRead({workId})).queued,0);
 assert.equal((await c.reviewInstructionRead({workId})).text,'independent unsent draft');
});

test('known failure needs fresh next input; unknown effects never release queue via send or dispatch',async t=>{
 const {c,calls}=await fixture(t,{automatic:false});
 const hold=async (id,chatFault,promptStartedAt)=>c.store.mutate(()=>c.store.state.jobs.push({id,target:'frontdesk',type:'front',status:'failed',chatFault,promptStartedAt}));
 await hold('known-rejection','CHAT_FAULT_PAUSED',null);
 await c.send('frontdesk','light parked',{lane:'normal',requestKey:'chat-known-parked'});
 await assert.rejects(c.chatControl({},{dispatch:true}),{code:'CHAT_FAULT_PAUSED'});
 const fresh=await c.send('frontdesk','light fresh',{lane:'next',requestKey:'chat-known-fresh'});
 assert.equal(c.store.state.jobs.find(j=>j.id==='known-rejection').chatFaultReleasedBy,undefined);
 c.started=true;c.kick();
 await wait(()=>!c.running.size&&c.frontdeskChatRead().queued===0);
 assert.equal(c.store.state.jobs.find(j=>j.id==='known-rejection').chatFaultReleasedBy,fresh.jobId);
 assert.deepEqual(calls.filter(x=>x.type==='prompt').map(x=>x.text),['light fresh','light parked']);
 await hold('unknown-effect','CHAT_EFFECT_UNKNOWN',1);
 await c.send('frontdesk','light park only',{lane:'normal',requestKey:'chat-unknown-park'});
 await assert.rejects(c.send('frontdesk','light must not claim',{lane:'next',requestKey:'chat-unknown-send'}),{code:'CHAT_EFFECT_UNKNOWN'});
 await assert.rejects(c.chatControl({},{dispatch:true}),{code:'CHAT_EFFECT_UNKNOWN'});
 assert.equal(c.frontdeskChatRead().canQueue,true);assert.equal(c.frontdeskChatRead().canSend,false);
 assert.equal(calls.filter(x=>x.type==='prompt').length,2);
});

test('a higher lane submitted during source preparation wins the durable claim',async t=>{
 const {c,calls}=await fixture(t,{automatic:false});
 const normal=await c.send('frontdesk','light prepared normal',{lane:'normal',requestKey:'race-normal-001'});
 await c.chatControl({},{dispatch:true});
 let enter,release;
 const sourceEntered=new Promise(resolve=>{enter=resolve;}),sourceGate=new Promise(resolve=>{release=resolve;});
 c.serviceSourcePrepare=job=>job.id===normal.jobId?(enter(),sourceGate):undefined;
 const pending=c.pump();await sourceEntered;
 try{await c.send('frontdesk','light overtaking next',{lane:'next',requestKey:'race-next-001'});}finally{release();}
 await pending;await Promise.all([...c.running.values()]);
 c.started=true;c.kick();
 await wait(()=>!c.running.size&&c.frontdeskChatRead().queued===0);
 assert.deepEqual(calls.filter(x=>x.type==='prompt').map(x=>x.text),['light overtaking next','light prepared normal']);
});

test('host chat routes scope by project and Work and reject unbound Work sends',async t=>{
 const {c}=await fixture(t,{automatic:false}),projectId=c.projectId;
 const storage=c.store.storage,host={storage,requireProject:id=>storage.requireOnline(id),requireRegisteredProject:id=>storage.requireRegistered(id)};
 const managed=Object.assign(Object.create(ManagedProjects.prototype),{host,controllers:new Map([[projectId,c]])});
 const {id:workId}=await c.store.submit('scoped Work','brief');await c.store.activate(workId);
 const read=await managed.invoke('managed.work.chat.read',{projectId,workId});
 const p={projectId,workId,revision:read.revision,requestKey:'host-work-chat-001',text:'host-scoped input',lane:'normal'};
 const sent=await managed.invoke('managed.work.chat.send',p);
 assert.equal((await managed.invoke('managed.work.chat.read',{projectId,workId})).queueItems[0].id,sent.jobId);
 assert.deepEqual((await managed.invoke('managed.chat.read',{projectId})).queueItems,[]);
 await assert.rejects(managed.invoke('managed.work.chat.read',{projectId}),{code:'INVALID_PAYLOAD'});
 await assert.rejects(managed.invoke('managed.send',{projectId,target:workId,text:p.text,requestKey:p.requestKey,lane:p.lane}),{code:'INVALID_PAYLOAD'});
});

test('skipping a live frontdesk clarification answers that native question in chat and nothing else qualifies',async t=>{
 const {c}=await fixture(t,{automatic:false}),projectId=c.projectId;
 const storage=c.store.storage,host={storage,requireProject:id=>storage.requireOnline(id),requireRegisteredProject:id=>storage.requireRegistered(id)};
 const managed=Object.assign(Object.create(ManagedProjects.prototype),{host,controllers:new Map([[projectId,c]])});
 const answers=[],session=Object.assign(c.sessionFactory({viewOwnerId:'owner-frontdesk'},'frontdesk'),{interactions:[
  {id:'ask-live',method:'askDialog',capability:{respond:true,cancel:true}},
  {id:'ask-spent',method:'askDialog',capability:{respond:false}},
  {id:'approve-live',method:'approve',capability:{respond:true}}],
  respondInteraction:async(...args)=>{answers.push(args);return {accepted:true,kind:'question'};}});
 c.sessions.set('frontdesk',session);
 assert.deepEqual(await managed.invoke('managed.chat.clarification',{projectId,ownerId:'owner-frontdesk',interactionId:'ask-live'}),{accepted:true,kind:'question'});
 assert.deepEqual(answers,[['ask-live',{kind:'chat'},{cancel:false}]]);
 for(const interactionId of ['ask-spent','approve-live','ask-unknown'])
  await assert.rejects(managed.invoke('managed.chat.clarification',{projectId,ownerId:'owner-frontdesk',interactionId}),{code:'INTERACTION_STALE'});
 await assert.rejects(managed.invoke('managed.chat.clarification',{projectId,ownerId:'owner-replaced',interactionId:'ask-live'}),{code:'INTERACTION_STALE'});
 await assert.rejects(managed.invoke('managed.chat.clarification',{projectId,ownerId:'owner-frontdesk',interactionId:'ask-live',text:'extra'}),/invalid managed payload/);
 assert.equal(answers.length,1);
});

test('restart preserves dormant report inputs and never promotes unconfirmed native effects',()=>{
 const work={id:'work',status:'review',revision:1};
 const dormant={id:'pending',target:work.id,status:'queued',promptStartedAt:null,chat:{kind:'review',lane:'normal',ready:false}};
 const admitted={id:'active',target:'frontdesk',status:'interrupted',interruptionReason:'host-stopped',promptStartedAt:1,chat:{kind:'frontdesk',lane:'next',ready:true}};
 restoreExecutionIntents({works:[work],jobs:[dormant,admitted]});
 assert.equal(dormant.status,'queued');assert.equal(dormant.chat.ready,false);
 assert.equal(admitted.status,'interrupted');assert.equal(admitted.chatFault,'CHAT_EFFECT_UNKNOWN');
 assert.equal(admitted.restartRecovery.kind,'needs-reconciliation');
});
