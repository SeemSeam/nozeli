import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import {prepareFrozenWorkflow} from './desktop-frozen-workflow.fixture.mjs';
import {Controller} from '../src/agents/managed/controller.mjs';
import {Workspace} from '../src/agents/managed/workspace.mjs';
import {staticReport} from './static-report.fixture.mjs';
import {serve} from './pi-provider.fixture.mjs';
import {waitForDesktopPage,waitForWorkspacePage,prepareReading} from './reading-setup.fixture.mjs';

const out=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-workspace-recovery-ui-'));
console.log(out);
const app=path.resolve(import.meta.dirname,'..'),fixture=await prepareFrozenWorkflow(out);
const projectId=fixture.a.id,storage=fixture.storage,provider=await serve(()=>({text:'Unexpected inference'}));
const report={ok:false,projectId},draft='KEEP_ORIGINAL_REVIEW_DRAFT',marker='WORKSPACE_RECOVERY_REPORT';
let child,exit,browser,shell,holder,log='';
async function until(read,label){
 const end=Date.now()+30000;
 do{const result=await read();if(result)return result;await delay(50);}while(Date.now()<end);
 throw Error('Timed out waiting for '+label);
}
async function call(page,op,payload={}){
 const result=await page.evaluate((op,payload)=>window.nozeli.invoke(op,payload),op,payload);
 assert(result.ok,op+': '+JSON.stringify(result.error));return result.value;
}
const shot=(page,name)=>page.screenshot({path:path.join(out,name+'.png')});
const assertNoPrompt=()=>assert.deepEqual(provider.requests.filter(row=>!row.listing),[]);
try{
 const registered=await storage.requireRegistered(projectId);
 registered.semanticInitializationEligible=false;
 await storage.db.request(storage.catalog,'put',{collection:'instances',id:projectId,value:registered});
 const controller=await Controller.open({projectId,storage,runtimeRoot:fixture.runtimeRoot,contentRoot:fixture.project});
 let todo,binding;
 try{
  const store=controller.store,work=await store.submit('工作区恢复验证','本地审核，不调用模型',{name:'工作区恢复验证'});
  await store.activate(work.id);
  const withFiles=process.argv.includes('--with-files');
  if(withFiles){
   await controller.execution.prepare(work.id);
   await fs.writeFile(path.join(controller.execution.directory(work.id),'planet-plan.txt'),'Frozen candidate for recovery.\n');
   await controller.execution.publish(store.find(work.id),{id:'recovery-job'},()=>true);
  }
  const receipt=await store.publish(work.id,1,'result',staticReport('原报告正文 — '+marker),'workspace-recovery-receipt',withFiles?{jobId:'recovery-job',files:[{relPath:'planet-plan.txt'}]}:{});
  await store.settle(work.id);
  if(withFiles)await store.mutate(()=>store.state.jobs.push({id:'recovery-job',target:work.id,revision:1,type:'initial',status:'completed',text:'Synthetic fixture',context:{},finishedAt:new Date().toISOString()}));
  report.withFiles=withFiles;
  todo=store.state.todos.find(t=>t.workId===work.id&&t.kind==='result');
  binding={workId:work.id,objectId:receipt.objectId};
  await controller.reviewInstructionSave({...binding,text:draft,expectedRevision:0});
 }finally{await controller.stop();}
 holder=await Workspace.open(fixture.runtimeRoot,fixture.project,{storage,projectId,recoverStale:true});
 const original=await fs.readFile(holder.lock);
 const port=await new Promise((resolve,reject)=>{
  const server=net.createServer();server.once('error',reject);
  server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});
 });
 const env={...process.env};
 for(const k of Object.keys(env))if(/^(NOZELI_|CCB_|OMP_|PI_|CODEX_)/.test(k)||(k!=='XAUTHORITY'&&/AUTH|TOKEN|SECRET|PASSWOR?D|CREDENTIAL|API_?KEY/i.test(k))||k==='ELECTRON_RUN_AS_NODE')delete env[k];
 Object.assign(env,{NOZELI_TEST_INSTANCE:'1',NOZELI_CONFIG_ROOT:fixture.configRoot,NOZELI_USER_DATA:fixture.profile,NOZELI_DEBUG_PORT:String(port),NOZELI_HIDDEN:'0',NOZELI_SHOT_DIR:out});
 child=spawn(createRequire(import.meta.url)('electron'),[path.join(app,'src/main/main.cjs'),'--ozone-platform='+(process.env.NOZELI_OZONE||'wayland')],{cwd:app,env,stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>log+=chunk);
 exit=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
 browser=await until(()=>puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:null}).catch(()=>null),'desktop');
 shell=await waitForDesktopPage(browser);await prepareReading(shell);
 if((await call(shell,'config.status')).choiceRequired)await call(shell,'config.initialize',{mode:'independent'});
 await call(shell,'settings.providers.save',{operation:'create',provider:'admission-local',baseUrl:provider.url,api:'openai-completions',models:[{id:'scripted'}],credential:{action:'replace',value:'synthetic-local-only'}});
 await call(shell,'settings.models.save',Object.fromEntries(['frontdesk','orchestrator','worker'].map(role=>[role,{model:{mode:'explicit',selector:'admission-local/scripted'},thinking:{mode:'native-default'}}])));
 await shell.locator('[data-project-id="'+projectId+'"]').click();
 await shell.locator('[data-managed-todo="'+todo.id+'"]').click();
 const page=await waitForWorkspacePage(browser,{kind:'report',resourceId:todo.id});
 await page.waitForSelector('.isolated-status[data-state="ready"]');
 const key=await page.$eval('.isolated-viewport',n=>n.dataset.previewKey),preview=await call(page,'isolated-preview.snapshot',{key});
 const guest=await until(async()=>(await browser.pages()).find(p=>p.url().startsWith(preview.origin+'/')),'report guest');
 await guest.waitForFunction(text=>document.body.innerText.includes(text),{},marker);await shot(guest,'original');
 const retry='[data-review-action="retry-review"]';
 await page.waitForSelector(retry,{visible:true});
 assert.equal(await page.$eval('[data-review-status]',n=>n.textContent),'审核版本读取失败');
 report.warning=await page.$eval('[data-review-warning]',n=>n.textContent);
 assert.match(report.warning,/另一个 Nozeli 实例.*原报告和未发送意见保留/);
 await shot(page,'blocked');
 await shell.click('#workspace-open-conversation');
 await shell.waitForSelector('#conversation-connection-error[open]',{visible:true});
 report.connection=await shell.$eval('#conversation-connection-error',n=>n.innerText);
 assert.match(report.connection,/另一个 Nozeli 实例/);
 for(const p of await browser.pages())assert.equal(await p.evaluate(()=>window.__workspaceScope?.kind==='conversation').catch(()=>false),false);
 await shot(shell,'connection');await shell.click('#conversation-connection-error button:last-child');
 assert.deepEqual(await fs.readFile(holder.lock),original);assertNoPrompt();
 await holder.close();holder=null;
 await page.locator(retry).click();
 try{
  await page.waitForFunction(selector=>document.querySelector(selector)?.hidden&&!document.querySelector('[data-review-warning]').textContent&&!document.querySelector('[data-review-status]').textContent.includes('正在读取'),{timeout:10000},retry);
 }catch(error){
  await shot(page,'retry-error');
  console.error(await page.$eval('[data-managed-review]',node=>node.innerText));throw error;
 }
 const review=await call(page,'managed.review.read',{projectId,...binding});
 assert.equal(review.objectId,binding.objectId);
 if(report.withFiles){assert.ok(review.reviewVersion);assert.ok(review.files.some(f=>f.relPath==='planet-plan.txt'));}
 else{assert.equal(review.reviewVersion,null);assert.equal(review.capabilities.canAccept,false);assert.equal(review.candidate.commit,null);assert.equal(review.baselineCommit,null);}
 const saved=await call(page,'managed.review.instruction.read',{projectId,...binding});
 assert.deepEqual([saved.text,saved.revision,saved.objectId,saved.workId],[draft,1,binding.objectId,binding.workId]);
 assert.equal((await call(shell,'managed.status',{projectId})).ready,false);assertNoPrompt();
 assert.ok((await guest.evaluate(()=>document.body.innerText)).includes(marker));
 await shot(page,'recovered');
 await shell.click('#workspace-open-conversation');
 const chat=await waitForWorkspacePage(browser,{kind:'conversation'});
 await chat.waitForFunction(()=>!document.querySelector('#send-message').disabled&&document.querySelector('#composer').value==='Preloaded main draft — never send');
 assert.equal((await call(shell,'managed.status',{projectId})).ready,true);
 await shot(chat,'conversation');assertNoPrompt();
 await call(shell,'session.requestClose');
 assert.deepEqual(await Promise.race([exit,delay(20000,null,{ref:false})]),{code:0,signal:null});
 assertNoPrompt();report.ok=true;console.log('Recovered original report, review and conversation drafts; zero inference requests');
}finally{
 await holder?.close();
 if(child&&child.exitCode===null&&child.signalCode===null){
  if(shell)try{await shot(shell,'last-shell');await call(shell,'session.requestClose');await Promise.race([exit,delay(15000,null,{ref:false})]);}catch{}
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
 }
 await browser?.disconnect().catch(()=>{});await provider.close();await storage.db.close();
 await fs.writeFile(path.join(out,'electron.log'),log);
 await fs.writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));
}
