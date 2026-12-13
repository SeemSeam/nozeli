import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import puppeteer from 'puppeteer-core';
import {DesktopHost} from '../src/main/host.mjs';
import {serve} from './pi-provider.fixture.mjs';
import {MainObserver} from './post-install-startup-recovery-fixture.mjs';

// Actual expired-readRef failure after a retained publication. No state injection,
// automatic replay or model-quality claim; loopback scripts drive real Pi tools.
// U3-02: plain first screen + nearby real actions, raw diagnostics only in closed
// details (fully retained), original-report current paused notice, no extra calls.
const app=path.resolve(import.meta.dirname,'..'),require=createRequire(import.meta.url),exec=promisify(execFile);
const out=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-retained-progress-')),config=path.join(out,'.Nozeli'),profile=path.join(config,'desktop'),root=path.join(out,'合成访谈');
await fs.mkdir(root);await fs.writeFile(path.join(root,'原始材料.md'),'# 原始材料\n\n10人合成访谈，未作长期追踪。\n');
const host=new DesktopHost(profile);let project;
try{({project}=await host.pick(root));}finally{await host.storage.db.close();}
const task='整理一份访谈摘要，保留样本局限，供我稍后查看。',supplement='请在这份访谈摘要中补充一句跨实验室验证的建议。',file='笔记/访谈摘要.md';
const brief='根据原始材料整理访谈摘要，保留样本限制，发布初稿与候选文件。';
const candidate='# 访谈摘要\n\n合成10人样本，来源集中，不能外推总体；没有长期追踪。\n';
const html='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>访谈摘要 · 初稿</title></head><body><main><h1>已保留的访谈摘要</h1><p>本组材料强调依据定位与笔记保留。样本来源集中，且没有长期追踪，不应推广为所有研究者的结论。</p><p>候选文件：笔记/访谈摘要.md。补充失败不会改变这份冻结初稿。</p></main></body></html>';
const text=m=>typeof m.content==='string'?m.content:m.content?.filter(p=>p.type==='text').map(p=>p.text).join('')||'';
const turns=[],issued=new Set();
let dispatched=false,workerBinding,diagnosis;
const provider=await serve((r,round)=>{
 const tools=r.tools?.map(t=>t.function?.name)||[];
 // Pi appends an ephemeral user-role projection AFTER the current input and
 // its tool receipts on every Worker call. Only strip that complete envelope;
 // never search past an unexpected user/event to find an older matching task.
 const last=r.messages.at(-1);
 const envelope=last?.role==='user'&&/^<nozeli-context-projection(?: [^>]*)?>\n([\s\S]+)\n<\/nozeli-context-projection>$/.exec(text(last).trim());
 const messages=envelope?r.messages.slice(0,-1):r.messages;
 const start=messages.findLastIndex(m=>m.role==='user');
 const input=start<0?'':text(messages[start]).trim();
 const results=messages.slice(start+1).filter(m=>m.role==='tool');
 const turn={round,input:input.slice(0,240),receipts:results.map(m=>m.tool_call_id),projection:Boolean(envelope)};
 turns.push(turn);
 assert(start>=0,'missing current Pi input');
 if(tools.includes('nozeli_publish')){
  assert(dispatched&&envelope,'Worker requires dispatch and current Work projection');
  const {workId,revision}=JSON.parse(envelope[1]);
  assert(workId&&Number.isInteger(revision));turn.work={workId,revision};
  workerBinding??=turn.work;
  assert.deepEqual(turn.work,workerBinding,'all Worker calls belong to the original Work revision');
 }
 const issue=(tool,id,args={})=>{
  assert(tools.includes(tool),`Unavailable ${tool}; offered: ${tools.join(', ')}`);
  assert(!issued.has(id),'replayed tool call: '+id);issued.add(id);turn.issued=id;
  return {tool,id,args};
 };
 const receipt=id=>{
  const row=results.find(m=>m.tool_call_id===id);
  assert(row,'Missing tool receipt: '+id);
  const result=JSON.parse(text(row));
  assert.notEqual(result.ok,false,id+': '+JSON.stringify(result.error));
  return result.value??result;
 };
 if(tools.includes('nozeli_project_inventory')&&!tools.includes('nozeli_dispatch')&&!tools.includes('nozeli_publish')&&input.includes('project-initialization')){
  const event=JSON.parse(input);
  assert.equal(event.event,'project-initialization');assert.equal(event.projectId,project.id);
  if(!results.length)return issue('nozeli_project_inventory','retained-inventory');
  assert.equal(results.length,1,'project map must end initialization');
  const {map,files}=receipt('retained-inventory');
  assert(map.expectedVersion&&files.includes('原始材料.md'));
  return issue('nozeli_project_map','retained-map',{expectedVersion:map.expectedVersion,text:'合成访谈项目。清单中的原始材料.md 是访谈材料入口。'});
 }
 if(tools.includes('nozeli_maintenance')&&!tools.includes('nozeli_dispatch')){
  const {event,projectId,bugId}=JSON.parse(input);
  assert.equal(event,'project-diagnosis');assert.equal(projectId,project.id);assert(bugId);
  const debug=(action,args={})=>issue('nozeli_maintenance','retained-'+action.replace('.','-'),{action,bugId,...args});
  if(!results.length)return debug('debug');
  const {binding,attemptId,evidence,readOnly,hostContinuation}=receipt('retained-debug');
  assert(readOnly&&attemptId);assert.equal(binding.bugId,bugId);
  assert.equal(binding.projectId,projectId);assert.equal(evidence.originalJob.id,binding.jobId);
  assert.equal(binding.workId,workerBinding.workId);assert.equal(binding.revision,workerBinding.revision);
  assert.equal(evidence.originalJob.type,'manual');assert.equal(evidence.originalJob.status,'failed');
  assert.equal(hostContinuation,null,'failed Worker must not receive an intake continuation');
  assert.equal(evidence.error.code,'READ_REF_EXPIRED');
  const source=evidence.sources.find(s=>s.path.endsWith('/context-reader.mjs'));
  assert(source,'host must offer the actual reference reader');
  if(results.length===1)return debug('debug.inspect',{attemptId,sourceId:source.sourceId,startLine:1,lineCount:40});
  assert.equal(results.length,2,'diagnosis must stop after the report');
  const inspected=receipt('retained-debug-inspect');
  assert.equal(inspected.sourceId,source.sourceId);assert.equal(inspected.digest,source.digest);
  assert.match(inspected.text,/READ_REF_EXPIRED/);
  diagnosis={binding,attemptId,source:inspected.path};
  return debug('debug.report',{attemptId,diagnosis:'补充回合的引用读取被拒绝，原成果仍保留。',
   rootCause:'脚本反复传入未登记的引用；读取器要求引用已在当前来源登记。',
   fixPlan:'保留原任务和冻结成果，不重放输入。后续应使用宿主签发的引用；尚未验证修复。'});
 }
 if(tools.includes('nozeli_dispatch')){
  assert(!dispatched&&input.includes(task),'unexpected dispatch or business replay');
  dispatched=true;return issue('nozeli_dispatch','retained-dispatch',{name:'访谈摘要',brief});
 }
 if(input===supplement&&tools.includes('nozeli_publish')&&tools.includes('nozeli_history_read')){
  // Deliberately exhaust same-turn correction, not another user submission.
  assert(results.length<4,'expired reference did not terminate the Worker');
  for(const [index,row] of results.entries()){
   assert.equal(row.tool_call_id,'expired-reference-'+(index+1));
   const rejection=JSON.parse(text(row));
   assert.equal(rejection.ok,false);assert.equal(rejection.continueTurn,true);
   assert.equal(rejection.error.code,'READ_REF_EXPIRED');
  }
  return issue('nozeli_history_read','expired-reference-'+(results.length+1),{readRef:'fixture-invented-reference@2',offset:0});
 }
 if(input.startsWith(`原始用户请求：\n${task}\n主控任务说明：\n${brief}\n`)&&tools.includes('write')&&tools.includes('nozeli_publish')){
  if(!results.length)return issue('write','retained-write',{path:file,content:candidate});
  assert.equal(results.length,1,'unexpected Worker turn after publication');
  assert.equal(results[0].tool_call_id,'retained-write');
  assert.match(text(results[0]),/^Successfully wrote /,'native write must succeed before publishing');
  return issue('nozeli_publish','retained-publish',{kind:'result',content:html,files:[file]});
 }
 throw Error('Unexpected retained-progress turn; tools: '+tools.join(', '));
});
let child,browser,shell,review,doc,observer,windowId,exit,spawnError,log='';const errors=[];
const report={ok:false,out,version:process.env.NOZELI_TEST_BINARY?'0.1.0-alpha.5-installed-'+path.basename(path.dirname(process.env.NOZELI_TEST_BINARY)):'0.1.0-alpha.5-source-report-restoration',binary:process.env.NOZELI_TEST_BINARY||require('electron'),scope:'Real Electron/Pi READ_REF_EXPIRED with real retained Git/files; scripted local HTTP, not paid-model/recovery qualification. Report-first footer, explicit discussion and plain paused-state guidance',checks:[],steps:[],screenshots:[]};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const running=()=>child?.pid&&child.exitCode===null&&child.signalCode===null;
async function within(promise,ms){
 let timer;
 try{return await Promise.race([promise,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),ms);})]);}
 finally{clearTimeout(timer);}
}
async function until(fn,label,timeout=45000){const end=Date.now()+timeout;while(Date.now()<end){if(provider.errors.length)throw provider.errors[0];if(spawnError)throw spawnError;if(child&&!running())throw Error('App exited '+log);const v=await fn();if(v)return v;await pause(70);}throw Error('Timeout '+label);}
async function call(page,op,p={}){const r=await page.evaluate(({op,p})=>window.nozeli.invoke(op,p),{op,p});assert(r.ok,op+': '+JSON.stringify(r.error));return r.value;}
const state=async()=>(await call(shell,'managed.status',{projectId:project.id})).state;
const pending=job=>!job||['queued','running'].includes(job.status);
function completed(job){
 if(pending(job))return false;
 assert.equal(job.status,'completed',`${job.type} ${job.id}: ${job.status} ${job.errorCode??''} ${job.error??''}`);
 return true;
}
async function surface(kinds,workId,objectId){
 return until(async()=>{
  const activeId=await shell.evaluate(()=>window.__workspaceGroups.activeView()?.id);
  if(!activeId)return;
  for(const page of await browser.pages())if(await page.evaluate(({activeId,kinds,workId,objectId,projectId,file})=>{
   const s=window.__workspaceScope;
   if(!window.__nozeliReady||s?.viewId!==activeId||s.projectId!==projectId||!kinds.includes(s.kind))return false;
   const source=s.kind==='document'?s.documentSource:s.viewState?.report;
   if(source?.objectId!==objectId||source.workId!==workId)return false;
   return s.kind==='document'?s.relPath===file&&source.type==='review':document.querySelector('[data-managed-review]')?.dataset.managedReview===objectId;
  },{activeId,kinds,workId,objectId,projectId:project.id,file}).catch(()=>false))return page;
 },'active '+kinds.join('/')+' for '+objectId);
}
async function discussion(workId){
 await review.waitForSelector('.managed-report-body .isolated-status[data-state="ready"]');
 await review.locator('[data-review-action="open-discussion"][aria-expanded="false"]:enabled').click();
 await review.waitForSelector('[data-review-action="open-discussion"][aria-expanded="true"]');
 return until(async()=>{for(const page of await browser.pages())if(await page.evaluate(id=>window.__workspaceScope?.role==='review-discussion'&&window.__workspaceScope?.workId===id&&document.querySelector('[data-review-discussion]')?.getClientRects().length,workId).catch(()=>false))return page;},'native Worker discussion');
}
async function capture(name){
 const output=path.join(out,name+'.png'),clip=path.join(out,name+'-frames.mkv');
 await observer.evaluate(`(async()=>{const {BaseWindow}=process.mainModule.require('electron');const capture=async view=>{if(!view.getVisible?.())return;if(view.webContents&&!view.webContents.isDestroyed())await view.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});for(const child of view.children||[])await capture(child);};for(const win of BaseWindow.getAllWindows())for(const view of win.contentView.children||[])await capture(view);return true;})()`,15000);
 const info=(await exec('xwininfo',['-id',windowId],{timeout:5000})).stdout;
 const width=Number(/Width:\s+(\d+)/.exec(info)?.[1]),height=Number(/Height:\s+(\d+)/.exec(info)?.[1]);
 assert(width>0&&height>0,'owned X11 window dimensions required');
 await exec('ffmpeg',['-y','-loglevel','error','-f','x11grab','-framerate','10','-draw_mouse','0','-window_id',windowId,'-video_size',width+'x'+height,'-i',process.env.DISPLAY,'-t','1.2','-c:v','ffv1','-pix_fmt','bgr0',clip],{timeout:10000});
 await exec('ffmpeg',['-y','-loglevel','error','-sseof','-0.15','-i',clip,'-frames:v','1',output],{timeout:10000});
 report.screenshots.push(output);
}
// Only on failure: a busy Pi run parks requestClose at the native quit
// choice. Give the app a chance to stop its own workers before escalation.
async function cleanupFailedRun(){
 const cleanup=report.cleanup={pid:child.pid,signals:[]};
 if(shell&&!shell.isClosed()){
  const close=async()=>{
   await call(shell,'session.requestClose');
   await shell.waitForSelector('#quit-choice[open] #quit-cancel:not([disabled])',{visible:true,timeout:0});
   cleanup.busyConfirmation=true;
   await shell.click('#quit-cancel');
  };
  void close().catch(error=>{if(running())cleanup.closeError=error.message;});
  cleanup.exit=await within(exit,10000);
 }
 if(running()){
  cleanup.signals.push('SIGTERM');child.kill('SIGTERM');
  cleanup.exit=await within(exit,3000);
 }
 if(running()){
  cleanup.signals.push('SIGKILL');child.kill('SIGKILL');
  cleanup.exit=await exit;
 }
}
async function failureContext(){
 const s=await state();
 report.scheduler={busyTargets:s.busyTargets,
  jobs:s.jobs.map(({id,type,target,status,revision,errorCode,hostToolCode,chatFault,maintenanceBugId,debugState,context,readProtocolFaults})=>
   ({id,type,target,status,revision,errorCode,hostToolCode,chatFault,maintenanceBugId,debugState,mode:context?.restrictedMode,bugId:context?.bugId,readProtocolFaults})),
  works:s.works.map(({id,status,revision,sourceJob,threadId,result,maintenance})=>({id,status,revision,sourceJob,threadId,objectId:result?.objectId,maintenance}))};
}
try{
 assert(process.env.DISPLAY,'Actual X11 capture required');
 const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});const env={...process.env};for(const key of Object.keys(env))if(key!=='XAUTHORITY'&&(/^(NOZELI_|CCB_|OMP_|PI_|CODEX_)/.test(key)||/AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY/i.test(key)||['NODE_OPTIONS','ELECTRON_RUN_AS_NODE'].includes(key)))delete env[key];Object.assign(env,{NOZELI_CONFIG_ROOT:config,NOZELI_USER_DATA:profile,NOZELI_TEST_INSTANCE:'1',NOZELI_DEBUG_PORT:String(port),NOZELI_HIDDEN:'0',NOZELI_OZONE:'x11'});
 child=spawn(process.env.NOZELI_TEST_BINARY||require('electron'),[...(process.env.NOZELI_TEST_BINARY?[]:[path.join(app,'src/main/main.cjs')]),'--ozone-platform=x11','--inspect=0'],{cwd:root,env,stdio:['ignore','pipe','pipe']});
 child.on('error',error=>{spawnError=error;});
 exit=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
 for(const s of [child.stdout,child.stderr])s.on('data',b=>log+=b);
 browser=await until(()=>puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:null}).catch(()=>null),'CDP');browser.on('targetcreated',async t=>{const p=await t.page().catch(()=>null);p?.on('pageerror',e=>errors.push(e.message));});shell=await until(async()=>{for(const p of await browser.pages())if(await p.evaluate(()=>window.__nozeliReady&&window.__workspaceScope?.role==='shell').catch(()=>false))return p;},'shell');
 observer=await MainObserver.connect(await until(()=>log.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/)?.[1],'main inspector'));
 windowId=await observer.evaluate(`(()=>{const {BaseWindow}=process.mainModule.require('electron');const w=BaseWindow.getAllWindows()[0];w.show();w.focus();return '0x'+w.getNativeWindowHandle().readUInt32LE(0).toString(16);})()`);
 await call(shell,'config.initialize',{mode:'independent'});if(await shell.$eval('#configuration-setup',n=>n.open).catch(()=>false))await shell.click('#configuration-cancel');await call(shell,'settings.providers.save',{operation:'create',provider:'retained-local',baseUrl:provider.url,api:'openai-completions',models:[{id:'scripted'}],credential:{action:'replace',value:'local-nonsecret'}});const model={model:{mode:'explicit',selector:'retained-local/scripted'},thinking:{mode:'native-default'}};await call(shell,'settings.models.save',{frontdesk:model,orchestrator:model,worker:model});await shell.click('[data-project-id="'+project.id+'"]');await until(()=>shell.evaluate(id=>window.__workspaceGroups?.snapshot()?.projectId===id,project.id),'project');await call(shell,'managed.enable',{projectId:project.id});
 const submission=await call(shell,'managed.task',{projectId:project.id,text:task,requestKey:'retained-real-original'});
 assert(submission.accepted&&submission.jobId);report.intakeJobId=submission.jobId;
 await until(async()=>{
  const init=(await state()).jobs.find(j=>j.type==='project-initialization');
  if(!init)return false;
  report.initialization={jobId:init.id,status:init.status,errorCode:init.errorCode,map:init.projectMap};
  if(!completed(init))return false;
  assert(init.projectMap?.version,'initialization must persist the project map');
  assert.equal(init.projectMapPublication.state,'durable');
  return true;
 },'restricted project initialization');
 report.checks.push('受限初始化独立完成并发布项目地图');
 const {work,todo,initial}=await until(async()=>{
  const s=await state(),intake=s.jobs.find(j=>j.id===submission.jobId);
  if(!completed(intake))return;
  assert.equal(intake.type,'intake');assert.equal(intake.routing?.action,'dispatch');
  const work=s.works.find(w=>w.id===intake.routing.workId||w.sourceJob===intake.id);
  if(!work)return;
  assert.equal(work.sourceJob,intake.id);
  assert.equal(work.id,intake.routing.workId);
  const initial=s.jobs.find(j=>j.target===work.id&&j.type==='initial');
  if(!completed(initial)||work.status!=='review'||!work.result?.objectId)return;
  const matches=row=>row.workId===work.id&&row.kind==='result'&&row.revision===work.revision&&row.objectId===work.result.objectId;
  const todo=s.todos.find(t=>matches(t)&&t.status==='open');
  if(todo&&s.receipts.some(matches))return {work,todo,initial};
 },'initial publication for intake '+submission.jobId);
 const objectId=work.result.objectId,thread=work.threadId;assert(thread);
 assert.deepEqual(workerBinding,{workId:work.id,revision:work.revision});
 report.steps.push({action:'首次派工并冻结成果',intakeId:submission.jobId,initialId:initial.id,workId:work.id,thread,objectId,todoId:todo.id});
 if(await shell.$eval('#toggle-sidebar',n=>n.getAttribute('aria-expanded')!=='true'))await shell.click('#toggle-sidebar');await shell.waitForSelector('[data-managed-todo="'+todo.id+'"]',{visible:true});await shell.click('[data-managed-todo="'+todo.id+'"]');review=await surface(['report'],work.id,objectId);await review.waitForSelector('.managed-review');
 assert.equal(await review.$eval('[data-review-action="open-discussion"]',n=>n.getAttribute('aria-expanded')),'false');
 let chat=await discussion(work.id);await chat.waitForSelector('[data-review-instruction]:not([disabled])',{visible:true});
 await chat.$eval('[data-review-instruction]',(n,t)=>{n.value=t;n.dispatchEvent(new Event('input',{bubbles:true}));},supplement);await chat.waitForSelector('[data-review-action="send"]:not([disabled])',{visible:true});await chat.click('[data-review-action="send"]');
 const manual=await until(async()=>{
  const j=(await state()).jobs.find(j=>j.type==='manual'&&j.target===work.id&&j.text===supplement);
  if(pending(j))return;
  assert.equal(j.status,'failed',`supplement ${j.id}: ${j.status} ${j.error??''}`);
  assert.equal(j.context.boundWorkId,work.id);assert.equal(j.context.userInput.text,supplement);
  assert.equal(j.chat.kind,'work');assert.equal(j.chat.objectId,objectId);
  return j;
 },'actual expired-reference supplement failure');
 const readFaults=manual.readProtocolFaults??[];
 const expired=readFaults.find(f=>f.code==='READ_REF_EXPIRED'&&f.tool==='nozeli_history_read'&&f.rejections>3);
 assert(expired?.bugId,'durable repeated READ_REF_EXPIRED required: '+JSON.stringify({error:manual.error,readFaults}));
 assert.equal(expired.rejections,4);assert(issued.has('expired-reference-4'));
 assert.equal(manual.maintenanceBugId,expired.bugId);
 report.steps.push({action:'真实补充发生引用读取失败',jobId:manual.id,status:manual.status,error:manual.error,readFaults:readFaults.map(({code,tool,rejections,status})=>({code,tool,rejections,status})),causeConfirmed:true,retainedObjectId:objectId});
 const failed=await until(async()=>{
  const s=await state(),maintenance=s.jobs.find(j=>j.type==='maintenance'&&j.context?.bugId===expired.bugId);
  if(!completed(maintenance)||s.jobs.some(pending)||s.busyTargets.length)return;
  assert.equal(maintenance.debugState,'awaiting-fix');
  assert.equal(maintenance.debugAttemptId,diagnosis.attemptId);
  assert.equal(diagnosis.binding.revision,work.revision);
  assert.equal(diagnosis.binding.jobId,manual.id);assert.equal(diagnosis.binding.workId,work.id);
  assert.equal(diagnosis.binding.bugId,expired.bugId);
  return {state:s,job:s.jobs.find(j=>j.id===manual.id),maintenance};
 },'restricted diagnosis for '+expired.bugId);
 const retained=failed.state.works.find(w=>w.id===work.id);
 assert.equal(failed.job.status,'failed');assert.equal(failed.state.works.length,1);
 assert.equal(retained.status,'paused');assert.equal(retained.maintenance.bugId,expired.bugId);
 assert.equal(retained.maintenance.debugState,'awaiting-fix');
 assert.equal(failed.job.debugEventJobId,failed.maintenance.id);assert.equal(failed.job.debugState,'awaiting-fix');
 assert.equal(retained.threadId,thread);assert.equal(retained.revision,work.revision);assert.equal(retained.result.objectId,objectId);
 assert.deepEqual(failed.state.jobs.filter(j=>j.target===work.id).map(j=>j.id),[initial.id,manual.id]);
 assert.equal(await fs.readFile(path.join(work.execution.directory,file),'utf8'),candidate);await assert.rejects(fs.stat(path.join(root,file)),{code:'ENOENT'});
 report.steps.push({action:'受限诊断已提交，未修复、未重放',jobId:failed.maintenance.id,debugState:failed.maintenance.debugState,...diagnosis,threadUnchanged:true});
 const requestsBefore=provider.requests.length,jobsBefore=failed.state.jobs.map(j=>[j.id,j.status]);
 await chat.click('[data-local-window-hide]');await review.waitForSelector('[data-review-action="open-discussion"][aria-expanded="false"]');
 const savedHistory=failed.state.messages.filter(row=>row.target===work.id).map(({id,text,speaker,objectId})=>({id,text,speaker,objectId}));
 assert(savedHistory.length,'original Worker history must be readable');
 // Remove the existing report so a failed progress link cannot pass by finding a stale page.
 const previousView=await review.evaluate(()=>window.__workspaceScope.viewId);
 await shell.evaluate(viewId=>window.__workspaceGroups.command({type:'close',viewId}),previousView);
 await until(()=>shell.evaluate(id=>!window.__workspaceGroups.snapshot().views[id],previousView),'first report closed');
 const menu='[data-managed-work="'+work.id+'"] .managed-work-more';await shell.waitForSelector(menu,{visible:true});await shell.click(menu);await shell.waitForSelector('#managed-work-menu [data-command="details"]',{visible:true});await shell.click('#managed-work-menu [data-command="details"]');
 const disclosure='[data-work-overview="'+work.id+'"] [data-work-retained-progress="'+work.id+'"]';
 await shell.waitForSelector(disclosure,{visible:true});await shell.click(disclosure);await shell.waitForSelector('[data-work-progress="'+work.id+'"]',{visible:true});
 const dto=await call(shell,'managed.work.progress.read',{projectId:project.id,workId:work.id});report.progress=dto;
 assert.equal(dto.projectId,project.id);assert.equal(dto.workId,work.id);assert.equal(dto.work.threadId,thread);
 assert.equal(dto.work.status,'paused');assert.equal(dto.work.revision,work.revision);
 assert.equal(dto.request.text,task);assert.equal(dto.next.autoResume,false);
 const publication=dto.publications.items.find(p=>p.objectId===objectId&&p.kind==='result');
 assert(publication?.current&&publication.files.items.some(f=>f.relPath===file));assert.equal(publication.revision,work.revision);
 const entry=dto.supplements.items.find(s=>s.jobId===failed.job.id);
 assert.equal(entry.text,supplement);assert.equal(entry.kind,'failed');assert.equal(entry.status,'failed');assert.equal(entry.retried,false);
 assert(failed.job.error&&failed.job.at&&failed.job.finishedAt);
 assert.equal(entry.error,failed.job.error);assert.equal(entry.at,failed.job.at);assert.equal(entry.finishedAt,failed.job.finishedAt);
 const attempts=failed.job.collabAttempts;assert(attempts?.length,'native transport evidence required');
 assert.deepEqual(entry.transport,{attempts:attempts.length,lastStatus:attempts.at(-1).status,definitiveRejection:attempts.at(-1).definitiveRejection===true});
 // U3-02 首屏：平实状态 + 就近真实动作；下一步不承诺不可用的“采用或继续修改”。
 assert.equal(dto.next.continuation.status,'system-issue');assert.ok(dto.next.notices.some(n=>n.key==='supplement'&&n.text.includes('未完成')));
 assert.ok(!dto.next.steps.some(step=>step.includes('决定采用或继续修改')),'paused work must not promise adopt-or-revise');
 const section='[data-work-progress-section="'+work.id+'"][open]',progress=section+' [data-work-progress="'+work.id+'"]';
 await shell.waitForSelector(progress+' [data-progress-now]',{visible:true});
 const reload=section+' [data-progress-reload][aria-disabled="false"]';
 const original=await shell.waitForSelector(progress,{visible:true});
 await shell.waitForSelector(reload,{visible:true});await shell.click(reload);
 await shell.waitForFunction(node=>!node.isConnected,{},original);await original.dispose();
 await shell.waitForSelector(progress+' [data-progress-now]',{visible:true});
 await shell.$eval(progress+' [data-progress-now]',n=>n.scrollIntoView({block:'center'}));
 assert.equal(await shell.$eval(progress+' [data-progress-diagnostics="'+failed.job.id+'"]',n=>n.open),false);
 const firstScreen=await shell.$eval('[data-work-progress="'+work.id+'"]',node=>node.innerText);
 assert(!/readRef|READ_REF|needs-version-fix|最近状态|原生传输|20\d\d-\d\d-\d\dT/.test(firstScreen)&&!firstScreen.includes(entry.error),'first screen stays plain: raw diagnostics/times live only in closed details');
 assert(firstScreen.includes('未完成'),'first screen names the unfinished supplement');
 assert(firstScreen.includes('仍可查看'),'first screen names retained viewables');
 assert(firstScreen.includes('不会自动'),'first screen says the task will not auto-continue');
 await capture('01-首屏平实状态与就近动作');
 // 就近复制补充原文；完整失败原文/传输记录/原始时间展开可核对，再收起。
 async function copyProgress(key,expected){
  const button=progress+' [data-progress-copy="'+key+'"]';
  await shell.click(button);await shell.waitForSelector(button+' + .managed-work-progress-copy-done',{visible:true});
  assert.equal(await call(shell,'document.clipboard',{action:'read'}),expected);
 }
 await copyProgress('supplement:'+failed.job.id,supplement);
 await shell.click('[data-progress-diagnostics="'+failed.job.id+'"] > summary');
 await shell.waitForFunction(jobId=>document.querySelector('[data-progress-diagnostics="'+jobId+'"]')?.open===true,{},failed.job.id);
 const diagnostics=await shell.$eval('[data-progress-diagnostics="'+failed.job.id+'"]',node=>node.innerText);
 assert(diagnostics.includes(String(failed.job.error)),'raw failure text stays fully retained');
 const transport=entry.transport;
 assert(diagnostics.includes(`${transport.attempts} 次尝试 · 最近状态 ${transport.lastStatus??'未知'}${transport.definitiveRejection?' · 明确拒绝':''}`),'transport record stays fully retained');
 assert.equal(diagnostics.includes('明确拒绝'),transport.definitiveRejection);
 assert(diagnostics.includes(String(failed.job.at))&&diagnostics.includes(String(failed.job.finishedAt)),'original timestamps stay fully retained');
 await shell.$eval('[data-progress-diagnostics="'+failed.job.id+'"]',node=>node.scrollIntoView({block:'center'}));
 await shell.waitForFunction(jobId=>{const node=document.querySelector('[data-progress-diagnostics="'+jobId+'"]'),box=node?.getBoundingClientRect(),dialog=node?.closest('dialog')?.getBoundingClientRect();return Boolean(box&&dialog&&box.top>=dialog.top&&box.bottom<=Math.min(innerHeight,dialog.bottom));},{},failed.job.id);
 await capture('02-展开失败原文与传输记录');
 await shell.click('[data-progress-diagnostics="'+failed.job.id+'"] > summary');
 await shell.waitForFunction(jobId=>document.querySelector('[data-progress-diagnostics="'+jobId+'"]')?.open===false,{},failed.job.id);
 await copyProgress('request',task);
 const buttons=await shell.$$eval('[data-work-progress] button',nodes=>nodes.map(n=>n.textContent));assert(!buttons.some(t=>/^继续|^恢复|^重试执行/.test(t)),'read-only progress must not offer fake continuation');
 assert.equal(provider.requests.length,requestsBefore);assert.deepEqual((await state()).jobs.map(j=>[j.id,j.status]),jobsBefore);report.checks.push('真实引用失败后原请求、旧报告/候选及失败补充可读；复制与查看不执行或重放');
 // 打开原冻结报告：当前状态区明确“已暂停、不会自动恢复”，发送/采用不可用，历史“已接管”消息原样保留。
 await shell.click(progress+' [data-progress-open-report="'+objectId+'"]');
 await shell.waitForSelector('#managed-agent-details',{hidden:true});
 review=await surface(['report','history'],work.id,objectId);
 report.reportRoute=await review.evaluate(()=>window.__workspaceScope.kind);
 await review.waitForSelector('.managed-report-body .isolated-status[data-state="ready"]');
 assert.equal(await review.$eval('[data-review-action="open-discussion"]',n=>n.getAttribute('aria-expanded')),'false');
 const admission=await call(review,'managed.review.discussion.read',{projectId:project.id,workId:work.id,objectId,limit:1});
 report.reviewAdmission={canSend:admission.canSend,canQueue:admission.canQueue,active:admission.active,queued:admission.queued,fault:admission.fault,reasons:admission.reasons,latestObjectId:admission.latestObjectId};
 assert.equal(admission.latestObjectId,objectId);assert.equal(admission.canSend,false);
 await review.waitForFunction(()=>{const notice=document.querySelector('[data-review-current-state]');return notice&&!notice.hidden&&notice.getClientRects().length>0&&notice.textContent.includes('暂停')&&notice.textContent.includes('不会自动恢复');});
 const summary=await review.$eval('.managed-report-state',n=>n.innerText);
 assert.match(summary,/已暂停/);assert.doesNotMatch(summary,/处理中|尚在处理|历史报告/);
 assert.equal(await review.$eval('[data-review-action="accept"]',n=>n.disabled),true);
 chat=await discussion(work.id);await chat.waitForSelector('[data-review-action="send"]:disabled',{visible:true});
 const currentMessages=new Map((await state()).messages.map(row=>[row.id,row]));
 for(const before of savedHistory){const current=currentMessages.get(before.id);assert(current,'original history identity remains present');const {id,text,speaker,objectId}=current;assert.deepEqual({id,text,speaker,objectId},before,'viewing never rewrites original historical content or publication binding');}
 await chat.click('[data-local-window-hide]');await review.waitForSelector('[data-review-action="open-discussion"][aria-expanded="false"]');
 await capture('03-原报告当前暂停说明与不可用发送采用');
 // The exact report, not a truncated progress DTO or the project, supplies the file list.
 const key=await review.$eval('.managed-report-body .isolated-viewport',node=>node.dataset.previewKey);
 const snapshot=await call(review,'isolated-preview.snapshot',{key});
 const guest=await until(async()=>(await browser.pages()).find(page=>page.url().startsWith(snapshot.origin+'/')),'bound report');
 const link=await guest.waitForSelector('[data-nozeli-report-endmatter] [data-nozeli-endmatter-action="file"]');
 assert.equal(await link.evaluate(node=>node.closest('li').querySelector('.nozeli-end-path').textContent),file);
 await link.click();doc=await surface(['document'],work.id,objectId);await doc.waitForFunction(()=>window.__nozeliInput?.text().includes('合成10人样本'));assert.equal(await doc.evaluate(()=>window.__nozeliInput.text()),candidate);await capture('04-打开确切旧候选继续阅读');
 assert.equal(provider.requests.length,requestsBefore);assert.deepEqual((await state()).jobs.map(j=>[j.id,j.status]),jobsBefore);await assert.rejects(fs.stat(path.join(root,file)),{code:'ENOENT'});assert.deepEqual(provider.errors,[]);assert.deepEqual(errors,[]);
 report.steps.push({action:'任务概览→就近复制/展开→原报告当前暂停说明→成果清单→确切冻结文件',plainFirstScreen:true,diagnosticsExpandedThenCollapsed:true,currentPausedNotice:true,sendAcceptDisabled:true,historyUnmodified:true,noAdditionalProviderRequests:true,noNewOrReplayedJobs:true,noProjectWrites:true});
 report.checks.push('失败未被标成功；无可靠自动恢复时仅说明下一步，真实冻结报告/文件可打开，不改原项目');report.providerCalls=provider.requests.length;
 observer.close();observer=null;
 await call(shell,'session.requestClose');
 report.exit=await within(exit,20000);
 assert.deepEqual(report.exit,{code:0,signal:null});
 report.ok=true;
}catch(error){
 report.error=error.stack;process.exitCode=1;
 if(observer&&windowId)await capture('failure').catch(e=>{report.captureError=e.message;});
 await within(Promise.all([
  shell&&failureContext().catch(e=>{report.schedulerError=e.message;}),
  shell?.evaluate(()=>document.body.innerText.slice(-7000)).then(text=>{report.surface=text;}).catch(()=>{}),
  review?.evaluate(()=>{
   const notice=document.querySelector('[data-review-current-state]');
   return {surface:document.querySelector('.managed-review')?.innerText,kind:window.__workspaceScope?.kind,
    notice:notice?{hidden:notice.hidden,visible:notice.getClientRects().length>0,text:notice.textContent}:null,
    acceptDisabled:document.querySelector('[data-review-action="accept"]')?.disabled};
  }).then(view=>{report.reviewSurface=view.surface;report.reviewState=view;}).catch(()=>{})
 ]),4000);
}finally{
 observer?.close();
 if(running())await cleanupFailedRun();
 child?.stdout.destroy();child?.stderr.destroy();
 await browser?.disconnect().catch(()=>{});await provider.close();
 if(!report.ok){report.providerErrors=provider.errors.map(e=>e.stack);report.turns=turns;}
 report.errors=errors;
 await fs.writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));
 await fs.writeFile(path.join(out,'electron.log'),log);console.log(JSON.stringify(report,null,2));
}
