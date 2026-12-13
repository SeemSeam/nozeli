// Production journey: Electron + private native Pi + deterministic
// loopback HTTP. No renderer/backend replacement, paid model, install or user data.
// Run from apps/desktop: node tests/desktop-task-workspace-live.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import puppeteer from 'puppeteer-core';
import {DesktopHost} from '../src/main/host.mjs';
import {runGit} from '../src/agents/managed/git-runtime.mjs';
import {serve} from './pi-provider.fixture.mjs';
import {staticReport} from './static-report.fixture.mjs';
import {MainObserver} from './post-install-startup-recovery-fixture.mjs';
import {installShutdownDiagnostics,ownedProcessTree,reclaimOwnedProcesses} from './task-workspace-shutdown.fixture.mjs';
import {createQueueScenario} from './queue-workflow.fixture.mjs';

const app=path.resolve(import.meta.dirname,'..'),out=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'nozeli-task-workspace-'));
const project=path.join(out,'project'),home=path.join(out,'home'),config=path.join(out,'config'),profile=path.join(config,'desktop');
await fs.mkdir(project);await fs.mkdir(home);await fs.writeFile(path.join(project,'original.txt'),'ORIGINAL_UNCHANGED\n');
const git=async(...args)=>(await runGit(project,args)).toString().trim();
await git('init','-b','main');await git('config','user.name','Task Workspace Fixture');await git('config','user.email','task-workspace@localhost');await git('add','--all');await git('commit','-m','Synthetic baseline');
const sourceCommit=await git('rev-parse','HEAD');
const seed=new DesktopHost(profile),projectId=(await seed.registerDirectory(project)).id;
// This journey exercises an existing project's task UI, not first-run AI inventory.
const registered=await seed.storage.requireRegistered(projectId);registered.semanticInitializationEligible=false;await seed.storage.db.request(seed.storage.catalog,'put',{collection:'instances',id:projectId,value:registered});await seed.storage.db.close();
let phase=null,releaseLong;
const phases=[];
const queue=process.argv.includes('--queue-only')?createQueueScenario():null;
const provider=await serve(async request=>{
 if(queue)return queue.respond(request);
 const tools=request.tools?.map(t=>t.function?.name||t.name)||[];
 assert(phase,'No model request is permitted outside explicit user submission');phases.push(phase);
 if(tools.includes('nozeli_dispatch'))return {id:'dispatch-'+phase,tool:'nozeli_dispatch',args:{name:phase,brief:'Create '+phase+'.txt in the isolated execution worktree and publish its static report.'}};
 if(!tools.includes('nozeli_publish'))return {text:'PLAIN_DISCUSSION_REPLY: independent conversation stays between task cards.'};
 if(phase==='TASK_A_QUESTION')return {text:'TASK_A_EXPLANATION: original Work, no new publication or file change.'};
 const marker=phase==='TASK_A_MODIFY'?'TASK_A_V2':phase;
 const callId='write-'+marker;
 if(!request.messages.some(m=>m.tool_call_id===callId))return {id:callId,tool:'bash',args:{command:phase==='TASK_A_MODIFY'?"printf TASK_A_V2 > TASK_A.txt; i=0; while [ $i -lt 1800 ]; do printf 'TASK_A_LONG_%s 界🙂\\n' $i; i=$((i+1)); done":"printf '"+marker+"' > "+phase+'.txt'}};
 if(phase==='TASK_A_MODIFY')await new Promise(resolve=>{releaseLong=resolve;});
 return {id:'publish-'+marker,tool:'nozeli_publish',args:{kind:'result',content:staticReport(marker+' retained publication'),files:[phase==='TASK_A_MODIFY'?'TASK_A.txt':phase+'.txt']}};
});
const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
const env={...process.env};for(const key of Object.keys(env))if(key!=='XAUTHORITY'&&(/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)/.test(key)||/AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY|PRIVATE_?KEY/i.test(key)||['NODE_OPTIONS','ELECTRON_RUN_AS_NODE'].includes(key)))delete env[key];
Object.assign(env,{HOME:home,NOZELI_CONFIG_ROOT:config,NOZELI_USER_DATA:profile,NOZELI_TEST_INSTANCE:'1',NOZELI_DEBUG_PORT:String(port),NOZELI_HIDDEN:'0',NOZELI_SHOT_DIR:out});
if(process.env.NOZELI_PI_NODE)env.NOZELI_PI_NODE=process.env.NOZELI_PI_NODE;
const report={ok:false,out,binary:process.env.NOZELI_TEST_BINARY||null,checks:[],screenshots:[],matrix:[],scope:(process.env.NOZELI_TEST_BINARY?'Actual packaged app and bundled Pi':'Source Electron and private Pi')+', local scripted HTTP, real Git/files. Synthetic isolated project/profile only; host fixture setup uses repository classes. No paid model, business acceptance decision, or webpage backend stub.'};
let child,exit,browser,shell,chat,processPage,observer,log='';const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,ms=90000){const end=Date.now()+ms;while(Date.now()<end){if(provider.errors.length)throw provider.errors[0];if(child?.exitCode!=null)throw Error('App exited: '+log);const v=await fn();if(v)return v;await pause(60);}throw Error('Timeout: '+label);}
async function call(op,payload={},page=shell){const r=await page.evaluate(({op,payload})=>window.nozeli.invoke(op,payload),{op,payload});assert(r.ok,op+': '+JSON.stringify(r.error));return r.value;}
const state=async()=>(await call('managed.status',{projectId})).state;
async function scoped(predicate,label){return until(async()=>{for(const p of await browser.pages())if(await p.evaluate(predicate).catch(()=>false))return p;},label);}
async function launch(){child=spawn(process.env.NOZELI_TEST_BINARY||createRequire(import.meta.url)('electron'),[...(process.env.NOZELI_TEST_BINARY?[]:[path.join(app,'src/main/main.cjs')]),'--inspect=0',...(process.platform==='linux'?['--ozone-platform='+(process.env.NOZELI_OZONE||(process.env.DISPLAY?'x11':'headless'))]:[])],{cwd:out,env,stdio:['ignore','pipe','pipe']});exit=new Promise(r=>child.once('exit',(code,signal)=>r({code,signal})));for(const stream of [child.stdout,child.stderr])stream.on('data',b=>log+=b);browser=await until(()=>puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:null}).catch(()=>null),'CDP');shell=await scoped(()=>window.__nozeliReady&&window.__workspaceScope?.role==='shell','shell');observer=await MainObserver.connect(await until(()=>log.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/)?.[1],'Inspector'));}
async function openChat(){await shell.locator('[data-project-id="'+projectId+'"]').click();await shell.waitForFunction(id=>window.__workspaceScope?.projectId===id&&window.__workspaceGroups?.snapshot()?.projectId===id,{},projectId);await call('workspace.control',{type:'conversation-action',projectId,action:'open',target:'frontdesk'});chat=await scoped(()=>window.__nozeliReady&&window.__workspaceScope?.kind==='conversation','conversation');}
async function submit(text,background){await chat.locator('#composer').fill(text);await chat.click(background?'#submit-background':'#send-message');await chat.waitForFunction(()=>document.querySelector('#composer').value==='');}
async function review(name){return until(async()=>{const s=await state();return s.works.find(w=>w.name===name&&w.status==='review')&&!s.busyTargets.length?s.works.find(w=>w.name===name):null;},name+' review');}
const card=id=>'.session-task-card[data-workflow-work="'+id+'"]';
async function remember(work){await chat.waitForSelector(card(work.id));return chat.$eval(card(work.id),n=>{window.__taskOriginal=n;window.__taskComposer=document.querySelector('#composer');const r=n.getBoundingClientRect(),p=n.parentElement.getBoundingClientRect();return {tone:n.dataset.taskTone,top:n.offsetTop,left:n.offsetLeft,width:r.width,available:p.width,centerError:Math.abs(r.left+r.width/2-p.left-p.width/2)};});}
async function same(work,before,{layoutChanged=false}={}){const now=await chat.$eval(card(work.id),n=>({same:n===window.__taskOriginal,sameComposer:document.querySelector('#composer')===window.__taskComposer,tone:n.dataset.taskTone,top:n.offsetTop,left:n.offsetLeft,width:n.getBoundingClientRect().width,available:n.parentElement.getBoundingClientRect().width}));assert(now.same);assert(now.sameComposer);assert.equal(now.tone,before.tone);if(!layoutChanged){assert.equal(now.top,before.top);assert.equal(now.left,before.left);assert.equal(now.width,before.width);}assert(now.width<=now.available+1);assert.equal(await chat.$eval('#composer',n=>n.value),'UNSENT_TASK_DRAFT_界🙂');return now;}
async function contained(workId,marker,role='user'){await chat.waitForFunction(({workId,marker,role})=>[...document.querySelectorAll('.session-message[data-role="'+role+'"]')].some(node=>node.closest('.session-task-card')?.dataset.workflowWork===workId&&node.textContent.includes(marker)),{},{workId,marker,role});const owners=await chat.$$eval('.session-message[data-role="'+role+'"]',(nodes,marker)=>nodes.filter(node=>node.textContent.includes(marker)).map(node=>node.closest('.session-task-card')?.dataset.workflowWork||null),marker);assert.deepEqual(owners,[workId],'task message occurs once, inside its exact task and nowhere else');}
async function shot(name,page=shell){const file=path.join(out,name+'.png');await page.screenshot({path:file});report.screenshots.push(file);}
async function scopePages(workId){const all=[],seen=new Set();let cursor;do{const frame=await call('managed.timeline.page',{projectId,workId,limit:2,...(cursor?{cursor}:{})});assert(frame.entries.filter(row=>!row.streaming).length+frame.deltas.length<=2,'durable entries and deltas respect the history page limit');if(cursor)assert(!frame.entries.some(row=>row.streaming),'older pages cannot contain the current stream');for(const row of frame.entries){assert(!seen.has(row.id));seen.add(row.id);all.push(row);}cursor=frame.nextCursor;assert.equal(frame.hasMore,!!cursor);}while(cursor);return all;}
async function readField(entry,field){const meta=await call('managed.timeline.read',{projectId,id:entry.id});const version=meta.entry.read?.version;if(!version)return null;field=meta.entry.read.fields.some(f=>f.field===field)?field:meta.entry.read.fields[0].field;let text='',offset=0;do{const r=(await call('managed.timeline.read',{projectId,id:entry.id,field,version,offset,limit:16384})).entry;assert.equal(r.version,version);assert.equal(r.offset,offset);assert(!r.content.includes('\uFFFD'));text+=r.content;offset=r.nextOffset;}while(offset!==null);return {text,version};}
async function closeNormally(){
 if(process.env.NOZELI_SHUTDOWN_DIAGNOSTICS==='1')report.shutdownDiagnostics=await installShutdownDiagnostics(observer,out);
 // The original 30s bound covers dispatch acceptance AND process exit.
 // Waiting for the IPC receipt must not silently extend the shutdown gate.
 let timer,result;
 const deadline=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),30000);});
 try{
  const completion=(async()=>{
   if(process.platform==='darwin')await observer.evaluate('setImmediate(()=>process.mainModule.require("electron").app.quit());true');
   else assert.deepEqual(await call('session.requestClose'),{closing:true});
   observer?.close();observer=null;
   return await exit;
  })();
  result=await Promise.race([completion,deadline]);
 }finally{clearTimeout(timer);observer?.close();observer=null;}
 report.closeResults??=[];report.closeResults.push(result);
 if(!result)report.shutdownProcesses=await ownedProcessTree(child);
 assert.deepEqual(result,{code:0,signal:null});await browser.disconnect();browser=null;
}
async function boardsVisible(){assert.equal(await shell.evaluate(()=>{const body=document.querySelector('#sidebar-body');return !body.dataset.taskWorkspace&&!body.querySelector('[data-task-process]')&&['.inbox-panel','.workflow-panel'].every(selector=>{const node=body.querySelector(selector);return node&&!node.hidden&&node.checkVisibility();});}),true,'native task pane never replaces either right status board');}
try{
 await launch();await call('config.initialize',{mode:'independent'});await call('settings.providers.save',{operation:'create',provider:'task-local',baseUrl:provider.url,api:'openai-completions',models:[{id:'scripted'}],credential:{action:'replace',value:'local-nonsecret'}});await call('settings.models.save',Object.fromEntries(['frontdesk','orchestrator','worker'].map(role=>[role,{model:{mode:'explicit',selector:'task-local/scripted'},thinking:{mode:'native-default'}}])));await openChat();await call('managed.enable',{projectId});
 if(queue){
  const restart=async()=>{
   await closeNormally();log='';await launch();await openChat();
   await call('managed.connect',{projectId});
   await until(async()=>(await call('managed.status',{projectId})).ready,'cold queue controller ready',20000);
  };
  report.queue=await queue.run({projectId,project,call,state,until,submit,restart,requestCount:()=>provider.requests.filter(row=>!row.listing).length});
  assert.equal(await git('rev-parse','HEAD'),sourceCommit);
  report.checks.push('Two native Workers occupy both slots and a third Work waits without a Worker job or worktree. Cold restart preserves the queued input and both pending reports without replay. Discard releases one slot, then the original queued Work runs once and publishes one isolated result.');
  await closeNormally();report.ok=true;
 }else{
 await call('settings.agents.save',{projectId,projectLimit:4,globalLimit:6});
 phase='TASK_A';await submit('TASK_A: create the first independent task and retain its report pending review.',true);const a=await review('TASK_A');phase=null;
 await chat.waitForSelector(card(a.id)+' [data-task-toggle]');
 assert.equal(await chat.$eval(card(a.id)+' [data-task-toggle]',node=>node.getAttribute('aria-expanded')),'false','main conversation Task is initially collapsed');
 assert.equal(await chat.$eval(card(a.id)+' [data-task-body]',node=>node.checkVisibility()),false,'collapsed Task hides its reading body rather than dropping its records');
 const rail=await chat.$eval(card(a.id)+' .session-task-flow',node=>{const nodes=[...node.querySelectorAll(':scope>span')].map(n=>n.getBoundingClientRect());return {count:nodes.length,span:nodes.at(-1).right-nodes[0].left,available:node.closest('.session-task-card').getBoundingClientRect().width,maxGap:Math.max(...nodes.slice(1).map((n,i)=>n.left-nodes[i].right))};});
 assert.equal(rail.count,5);assert(rail.maxGap<40,'direction nodes use short connectors rather than distributed empty columns');
 assert(rail.span<rail.available*.85,'wide card does not stretch the compact stage rail to full width');
 await shot('task-a-default-collapsed',chat);
 await chat.click(card(a.id)+' [data-task-toggle]');
 await chat.locator('#composer').fill('UNSENT_TASK_DRAFT_界🙂');const before=await remember(a);assert(before.width>=Math.min(560,before.available)-2&&before.width<=before.available+1,'task frame uses a wide responsive reading measure');assert(before.centerError<=1,'task frame is centered');await contained(a.id,'TASK_A:');await shot('01-task-a',chat);
 const beforeIme=(await state()).jobs.map(j=>j.id),beforeImeCalls=provider.requests.length;await chat.evaluate(()=>{const input=document.querySelector('#composer');input.focus();input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:'中'}));input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',ctrlKey:true,isComposing:true,keyCode:229,bubbles:true,cancelable:true}));input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'中'}));});assert.deepEqual((await state()).jobs.map(j=>j.id),beforeIme);assert.equal(provider.requests.length,beforeImeCalls);assert.equal(await chat.$eval('#composer',n=>n.value),'UNSENT_TASK_DRAFT_界🙂');report.notCovered=['OS/native IME candidate windows; composition checks use synthetic DOM events, not OS input-method qualification','Windows/macOS','Paid model inference'];
 report.platform=process.platform;report.notCovered=report.notCovered.filter(item=>item!=='Windows/macOS');report.notCovered.push('Other OS hosts outside this actual run');
 phase='PLAIN_DISCUSSION';await submit('PLAIN_DISCUSSION: an ordinary question, not a task.',false);await chat.waitForFunction(()=>document.querySelector('#conversation').textContent.includes('PLAIN_DISCUSSION_REPLY'));await until(async()=>!(await state()).busyTargets.length,'plain settled');phase=null;
 phase='TASK_B';await submit('TASK_B: create the second independent task.',true);const b=await review('TASK_B');phase=null;await chat.locator('#composer').fill('UNSENT_TASK_DRAFT_界🙂');await same(a,before);
 assert.equal(await chat.$eval(card(b.id)+' [data-task-toggle]',node=>node.getAttribute('aria-expanded')),'false','each newly admitted Task starts collapsed independently');
 await chat.click(card(b.id)+' [data-task-toggle]');
 const chronology=await chat.evaluate(()=>[...document.querySelector('.session-timeline').children].map(n=>({work:n.dataset.workflowWork,text:n.textContent})));
 const aIndex=chronology.findIndex(n=>n.work===a.id),bIndex=chronology.findIndex(n=>n.work===b.id);assert(aIndex>=0&&bIndex>aIndex);assert(chronology.slice(aIndex+1,bIndex).some(n=>n.text.includes('PLAIN_DISCUSSION')));await shot('02-two-tasks-and-discussion',chat);
 await contained(b.id,'TASK_B:');assert.equal(await chat.$$eval('.session-timeline>.session-message',nodes=>nodes.every(node=>node.dataset.role==='frontdesk'||node.textContent.includes('PLAIN_DISCUSSION'))),true,'only foreground conversation stays outside task frames');
 const s1=await state(),todo=s1.todos.find(t=>t.workId===a.id&&t.kind==='result'&&t.status==='open'),receipt=s1.receipts.find(r=>r.workId===a.id&&r.kind==='result');assert(todo&&receipt);
 await chat.click(card(a.id)+' [data-task-action="result"]');const reportPage=await scoped(()=>window.__nozeliReady&&window.__workspaceScope?.kind==='report','original report from task card');assert.equal(await reportPage.evaluate(()=>window.__workspaceScope.viewState?.report?.objectId),receipt.objectId,'card result consumes the exact existing publication, not a synthesized acceptance');await reportPage.waitForSelector('[data-review-action="open-discussion"]');await reportPage.click('[data-review-action="open-discussion"]');const discussion=await scoped(()=>window.__nozeliReady&&window.__workspaceScope?.role==='review-discussion','native Worker discussion');
 async function discuss(text){await discussion.locator('[data-review-instruction]').fill(text);await discussion.click('[data-review-action="send"]');}
 phase='TASK_A_QUESTION';await discuss('TASK_A_QUESTION');await discussion.waitForFunction(()=>document.querySelector('[data-review-discussion-history]').textContent.includes('TASK_A_EXPLANATION'));await until(async()=>!(await state()).busyTargets.length,'question settled');phase=null;await same(a,before);assert.equal((await state()).receipts.filter(r=>r.workId===a.id&&r.kind==='result').length,1);
 await contained(a.id,'TASK_A_QUESTION');await contained(a.id,'TASK_A_EXPLANATION','worker');await contained(b.id,'TASK_B:');
 phase='TASK_A_MODIFY';await discuss('TASK_A_MODIFY');await until(()=>releaseLong,'long tool output produced');await same(a,before);
 await call('workspace.control',{type:'conversation-action',projectId,action:'open',target:'frontdesk'});await chat.waitForFunction(()=>innerWidth>0&&innerHeight>0);await chat.bringToFront();
 const layoutBeforeProcess=await call('workspace.snapshot',{projectId}),viewsBeforeProcess=Object.keys(layoutBeforeProcess.layout.views).sort(),windowsBeforeProcess=(await browser.pages()).length;
 const countBeforeQuery=provider.requests.length,notifiedBeforeQuery=(await state()).attentionNotified;
 await chat.locator(card(a.id)+' [data-task-action="process"]').click();processPage=chat;
 await chat.waitForFunction(selector=>document.querySelector(selector)?.getAttribute('aria-expanded')==='true',{},card(a.id)+' [data-task-action="process"]');
 const inline=card(a.id)+' [data-task-inline-process]';await chat.waitForSelector(inline+' [data-task-process]',{visible:true});await boardsVisible();
 assert.deepEqual(Object.keys((await call('workspace.snapshot',{projectId})).layout.views).sort(),viewsBeforeProcess,'inline process creates no content view');
 assert.equal((await browser.pages()).length,windowsBeforeProcess,'inline process creates no WebContents/window');
 const entries=await scopePages(a.id);assert(entries.every(e=>!e.workId||e.workId===a.id));assert(!entries.some(e=>e.workId===b.id));assert.equal(provider.requests.length,countBeforeQuery,'process reads must not invoke model');assert.deepEqual((await state()).attentionNotified,notifiedBeforeQuery,'process reads never acknowledge obligations');
 await shot('inline-process-status-boards');await shot('inline-process-conversation',chat);
 await chat.$eval(inline,node=>{window.__processNode=node;});releaseLong();releaseLong=null;
 await until(async()=>{const s=await state();return s.works.find(w=>w.id===a.id)?.status==='review'&&s.receipts.filter(r=>r.workId===a.id&&r.kind==='result').length===2&&!s.busyTargets.length;},'A second publication');phase=null;await same(a,before,{layoutChanged:true});await boardsVisible();
 await contained(a.id,'TASK_A_MODIFY');await contained(a.id,'TASK_A:');await shot('contained-task-followup',chat);report.checks.push('Main cards default collapsed, user expansion persists, and the original Task contains its input and all later discussion without adopting another Task');
 assert.equal(await chat.evaluate(()=>window.__processNode.isConnected),true,'inline reader remains the same connected DOM during publication');
 const final=await state(),updated=final.works.find(w=>w.id===a.id);assert.equal(updated.threadId,a.threadId);assert.equal(final.works.length,2);assert.notEqual(updated.result.objectId,receipt.objectId);assert.equal(await fs.readFile(path.join(updated.execution.directory,'TASK_A.txt'),'utf8'),'TASK_A_V2');assert.equal(await fs.readFile(path.join(project,'original.txt'),'utf8'),'ORIGINAL_UNCHANGED\n');assert.equal(await git('rev-parse','HEAD'),sourceCommit);await assert.rejects(fs.stat(path.join(project,'TASK_A.txt')),{code:'ENOENT'});
 const secondReceipt=final.receipts.filter(r=>r.workId===a.id&&r.kind==='result').at(-1),secondChangeSet=secondReceipt.changeSetId||secondReceipt.snapshot?.changeSetId;assert(secondChangeSet);
 await chat.click(inline+' [data-task-page="latest"]');
 report.checks.push('Complete process is explicitly readable in the original Task with no split, view, window or model admission');
 const all=await scopePages(a.id);const tool=all.find(e=>!e.streaming&&e.speaker==='tool'&&(e.text?.includes('TASK_A_LONG_')||e.tool?.output?.includes('TASK_A_LONG_')));assert(tool,'scoped history retains the exact durable long-output tool');const original=await readField(tool,'tool.output');if(original){assert(original.text.includes('TASK_A_LONG_1799'));report.immutableRead={id:tool.id,version:original.version};}else assert((tool.tool?.output||tool.text).includes('TASK_A_LONG_1799'));
 await chat.waitForSelector(inline+' [data-process-entry="'+tool.id+'"]');
 await processPage.$$eval('[data-process-entry="'+tool.id+'"] > .session-tool > summary',nodes=>nodes.forEach(n=>{if(!n.parentElement.open)n.click();}));
 const toolSelector=inline+' [data-process-entry="'+tool.id+'"]';
 await processPage.$$eval(toolSelector+' .session-original > button',nodes=>nodes.find(n=>n.textContent==='读取原文（分段）')?.click());
 await processPage.waitForSelector(toolSelector+' .session-plain');
 await processPage.$$eval(toolSelector+' [aria-label="原文字段"] button',nodes=>nodes.find(n=>n.textContent==='工具输出')?.click());
 let uiOriginal='';for(;;){await processPage.waitForFunction(selector=>!document.querySelector(selector+' .session-original [role="status"]'),{},toolSelector);uiOriginal+=await processPage.$eval(toolSelector+' .session-plain',n=>n.textContent);const next=await processPage.$(toolSelector+' [aria-label="原文分段"] button:last-child');if(!next||await next.evaluate(n=>n.disabled))break;const old=await processPage.$eval(toolSelector+' [aria-label="原文分段"] span',n=>n.textContent);await next.click();await processPage.waitForFunction(({selector,old})=>document.querySelector(selector+' [aria-label="原文分段"] span').textContent!==old,{}, {selector:toolSelector,old});}
 assert(uiOriginal.includes('TASK_A_LONG_0')&&uiOriginal.includes('TASK_A_LONG_1799'),'native process controls reach both original tool-output ends');assert(!uiOriginal.includes('\uFFFD'));await shot('long-original-tool-reader',processPage);
 await chat.click(card(a.id)+' [data-task-action="process"]');
 await chat.waitForSelector(inline,{hidden:true});
 await chat.click(card(a.id)+' [data-task-action="process"]');await chat.waitForSelector(inline,{visible:true});
 assert.deepEqual(Object.keys((await call('workspace.snapshot',{projectId})).layout.views).sort(),viewsBeforeProcess,'collapse/reopen still leaves workspace layout unchanged');
 await same(a,before,{layoutChanged:true});await boardsVisible();
 report.checks.push('Inline process collapses/reopens in the same Task; composer draft and both right status boards remain intact');
 const oldReport=await call('managed.history.read',{projectId,objectId:receipt.objectId});assert(oldReport.report,'first immutable report remains readable after second publication');assert(final.todos.some(t=>t.workId===a.id&&t.status==='open'));report.checks.push('Two timed tasks and ordinary discussion; original A card DOM/position/tone/draft survive same-thread question, long tool and second pending publication; real scoped paging and original report remain available without model calls');
 await discussion.click('[data-local-window-hide]');
 for(const theme of ['light','dark'])for(const width of [1280,390,320]){await call('settings.appearance.save',{theme,palette:'sage',font:'system',size:14});await call('session.resize',{width,height:800});await shell.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);await chat.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);await shell.waitForFunction(width=>innerWidth===width,{},width);assert.equal(await shell.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);assert.equal(await chat.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);report.matrix.push({theme,width,reducedMotion:true});await shot(theme+'-'+width);await shot(theme+'-'+width+'-conversation',chat);}
 await call('session.resize',{width:1280,height:800});await observer.evaluate(`(()=>{for(const wc of process.mainModule.require('electron').webContents.getAllWebContents())wc.setZoomFactor(2);return true;})()`);await chat.$eval(card(a.id),n=>n.scrollIntoView({block:'start'}));await chat.waitForFunction(selector=>{const n=document.querySelector(selector),r=n?.getBoundingClientRect();return r&&r.top>=0&&r.top<innerHeight&&r.width>0;},{},card(a.id));await shot('zoom200-shell');await shot('zoom200-conversation',chat);assert.equal(await chat.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);await observer.evaluate(`(()=>{for(const wc of process.mainModule.require('electron').webContents.getAllWebContents())wc.setZoomFactor(1);return true;})()`);
 const requestsBeforeRestart=provider.requests.length,ids=final.jobs.map(j=>j.id);await closeNormally();log='';await launch();await openChat();await chat.waitForSelector(card(a.id));assert.equal(await chat.$eval(card(a.id),n=>n.dataset.taskTone),before.tone);assert.equal(await chat.$eval('#composer',n=>n.value),'UNSENT_TASK_DRAFT_界🙂');assert.deepEqual((await state()).jobs.map(j=>j.id),ids);assert.equal(provider.requests.length,requestsBeforeRestart);await shot('cold-restart',chat);await closeNormally();report.checks.push('Light/dark, 320/390/native wide, reduced motion and real 200% zoom captured; normal exit/cold restart retain task identity, draft, job IDs and unchanged source with no replay');report.ok=true;
 }
}catch(error){report.error=error.stack;process.exitCode=1;await shell?.screenshot({path:path.join(out,'failure-shell.png')}).catch(()=>{});await chat?.screenshot({path:path.join(out,'failure-conversation.png')}).catch(()=>{});await processPage?.screenshot({path:path.join(out,'failure-task-process.png')}).catch(()=>{});}
finally{
 queue?.release();
 releaseLong?.();observer?.close();await browser?.disconnect().catch(()=>{});
 if(child&&((child.exitCode===null&&child.signalCode===null)||report.shutdownProcesses?.length)){
  const identities=report.shutdownProcesses??await ownedProcessTree(child);
  report.cleanup=await reclaimOwnedProcesses(child,identities,exit);
 }
 await provider.close();report.providerPhases=phases;report.providerErrors=provider.errors.map(e=>e.stack);
 await fs.writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));await fs.writeFile(path.join(out,'electron.log'),log);console.log(JSON.stringify(report,null,2));
}
