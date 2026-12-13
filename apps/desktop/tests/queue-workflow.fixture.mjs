import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {staticReport} from './static-report.fixture.mjs';
import {discardWorkFromList} from './work-list-actions.fixture.mjs';
export async function runQueueAudit({state,compose,call,wait,pause,shell,shot,result,out,fs,path}){
 const projectId=(await call('workspace.bootstrap')).projectId;const initial=await state();if(initial.quotaUsed<initial.limit)throw Error('Queue test requires actual occupied Work quota');const before=new Set(initial.works.map(w=>w.id));await call('workspace.control',{type:'conversation-action',projectId,action:'select',target:'frontdesk'});
 await compose('新建独立工作“排队取消核验”，不要续改任何已有Work。名额满时请先排队；取得名额后才允许新增 docs/queue-only.md 写一行说明。不改其他文件，不自动采用或结束。',true);
 const queued=await wait(async()=>{const s=await state(),w=s.works.find(w=>!before.has(w.id));if(w&&w.status!=='queued')throw Error('Work started despite occupied quota');return w;},'queued independent Work',120000);await pause(30000);const s=await state();if(s.works.find(w=>w.id===queued.id).status!=='queued'||s.jobs.some(j=>j.target===queued.id&&j.status==='running'))throw Error('Queued Work executed');await shot('actual-queue-30s',shell);
 if(await shell.$eval('#toggle-sidebar',n=>n.getAttribute('aria-expanded')!=='true'))await shell.click('#toggle-sidebar');await discardWorkFromList(shell,queued.id);await wait(async()=>{const work=(await state()).works.find(w=>w.id===queued.id);return work.status==='ended'&&work.closure?.phase==='complete';},'queued cancellation');result.checks.push('Actual occupied Work quota retains third Work queued for 30s; real GUI cancellation produces no Worker execution');await fs.writeFile(path.join(out,'queue-final-state.json'),JSON.stringify(await state(),null,2));
}

export function createQueueScenario(){
 const names=['QUEUE_ALPHA','QUEUE_BRAVO','QUEUE_CHARLIE'];
 const input=name=>`${name}: write the task marker to result.txt and publish it for review.`;
 const workerStarts=[];
 const waiting=new Set();
 let release;
 const hold=new Promise(resolve=>{release=resolve;});

 async function respond(request){
  const tools=request.tools.map(tool=>tool.function.name);
  const userTexts=request.messages.filter(row=>row.role==='user').map(row=>JSON.stringify(row.content));
  const name=userTexts.map(text=>names.find(candidate=>text.includes(input(candidate)))).findLast(Boolean);
  assert(name,'The scripted turn must carry the original task input');
  const toolResult=request.messages.findLast(row=>row.role==='tool');
  if(tools.includes('nozeli_dispatch')){
   if(toolResult?.tool_call_id===`dispatch-${name}`)return {text:`Routed ${name}.`};
   return {id:`dispatch-${name}`,tool:'nozeli_dispatch',args:{name}};
  }
  assert(tools.includes('nozeli_publish')&&tools.includes('bash'),'Expected a native Worker');
  assert.deepEqual(names.filter(candidate=>userTexts.some(text=>text.includes(input(candidate)))),[name]);
  if(toolResult?.tool_call_id===`publish-${name}`)return {text:`Published ${name}.`};
  if(toolResult?.tool_call_id===`write-${name}`){
   waiting.add(name);
   await hold;
   return {id:`publish-${name}`,tool:'nozeli_publish',args:{kind:'result',content:staticReport(`${name} pending review`),files:['result.txt']}};
  }
  workerStarts.push(name);
  return {id:`write-${name}`,tool:'bash',args:{command:`printf '%s\\n' '${name}' >> result.txt`}};
 }

 async function run({projectId,project,call,state,until,submit,restart,requestCount}){
  const work=(s,name)=>s.works.find(row=>row.name===name);
  const jobs=(s,id)=>s.jobs.filter(row=>row.target===id&&row.type==='initial');
  const receipts=(s,id)=>s.receipts.filter(row=>row.workId===id&&row.kind==='result');
  const identity=row=>({id:row.id,threadId:row.threadId,revision:row.revision,directory:row.execution?.directory});
  function assertQueued(s,queued){
   const current=work(s,queued.name);
   assert.equal(current.id,queued.id);
   assert.equal(current.request,input(queued.name));
   assert.equal(current.status,'queued');
   assert.equal(current.threadId,undefined);
   assert.equal(current.execution,undefined);
   assert.deepEqual(jobs(s,current.id),[]);
   assert.deepEqual(receipts(s,current.id),[]);
   assert(!s.busyTargets.includes(current.id));
  }
  async function assertReviewed(s,name){
   const row=work(s,name);
   assert.equal(row.request,input(name));
   const [job]=jobs(s,row.id);
   assert.equal(jobs(s,row.id).length,1,`${name} has one initial job`);
   assert.equal(job.status,'completed');
   const [receipt]=receipts(s,row.id);
   assert.equal(receipts(s,row.id).length,1,`${name} has one result receipt`);
   assert.equal(row.result.objectId,receipt.objectId);
   const report=await call('managed.history.read',{projectId,objectId:receipt.objectId});
   assert.equal(report.objectVerified,true);
   assert(report.report.excerpt.includes(`${name} pending review`));
   assert.equal(await fs.readFile(path.join(row.execution.directory,'result.txt'),'utf8'),`${name}\n`);
   return {...identity(row),jobId:job.id,objectId:receipt.objectId};
  }
  const review=async labels=>until(async()=>{
   const s=await state();
   return labels.every(name=>{
    const row=work(s,name);
    return row?.status==='review'&&!s.busyTargets.includes(row.id);
   })&&s;
  },`${labels.join(', ')} pending review`,20000);

  await call('settings.agents.save',{projectId,projectLimit:2,globalLimit:4});
  for(const name of names)await submit(input(name),true);
  const saturated=await until(async()=>{
   const s=await state();
   return waiting.has(names[0])&&waiting.has(names[1])&&work(s,names[2])&&s;
  },'both Workers held at the provider and third Work registered',20000);
  const queued=work(saturated,names[2]);
  assert.equal(saturated.limit,2);
  assert.equal(saturated.quotaUsed,2);
  assertQueued(saturated,queued);
  assert.deepEqual([...workerStarts].sort(),names.slice(0,2));
  const occupied=names.slice(0,2).map(name=>work(saturated,name));
  assert(occupied.every(row=>saturated.busyTargets.includes(row.id)));
  assert(occupied.every(row=>jobs(saturated,row.id).length===1&&jobs(saturated,row.id)[0].status==='running'));

  release();
  const reviewed=await review(names.slice(0,2));
  assertQueued(reviewed,queued);
  const original=await Promise.all(names.slice(0,2).map(name=>assertReviewed(reviewed,name)));
  const beforeCold=requestCount();
  await restart();
  const cold=await review(names.slice(0,2));
  assert.equal(cold.quotaUsed,2);
  assertQueued(cold,queued);
  assert.deepEqual(await Promise.all(names.slice(0,2).map(name=>assertReviewed(cold,name))),original);
  assert.equal(requestCount(),beforeCold,'cold start must not replay reviewed or queued tasks');

  const [{id:workId,revision}]=original;
  const capability=await call('managed.disposition',{projectId,workId});
  assert.equal(capability.discard.allowed,true);
  await call('managed.end',{projectId,workId,revision,decision:'discard',binding:capability.binding,requestKey:'queue-release-alpha'});
  const drained=await review(names.slice(1));
  const ended=work(drained,names[0]);
  assert.equal(ended.status,'ended');
  assert.equal(ended.closure?.phase,'complete');
  assert.equal(work(drained,names[2]).id,queued.id);
  assert.equal(drained.works.length,names.length,'no duplicate Work is created on drain');
  assert.deepEqual(await assertReviewed(drained,names[1]),original[1]);
  const last=await assertReviewed(drained,names[2]);
  assert.equal(new Set([...original,last].map(row=>row.threadId)).size,3);
  assert.equal(new Set([...original,last].map(row=>row.directory)).size,3);
  assert.deepEqual([...workerStarts].sort(),names,'each task starts exactly one native Worker turn');
  await assert.rejects(fs.stat(path.join(project,'result.txt')),{code:'ENOENT'});
  return {occupied:original.map(row=>row.id),drained:last.id};
 }

 return {respond,run,release};
}
