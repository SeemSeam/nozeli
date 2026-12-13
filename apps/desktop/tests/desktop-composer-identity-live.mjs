// Zero-model consumer regression: real Electron, immutable material IPC, controlled
// first file/read receipts and send acceptance. Not OS drop/pointer qualification.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import net from 'node:net';import {spawn} from 'node:child_process';import {createRequire} from 'node:module';
import puppeteer from 'puppeteer-core';
import {prepareFrozenWorkflow} from './desktop-frozen-workflow.fixture.mjs';
import {Controller} from '../src/agents/managed/controller.mjs';
import {prepareReading} from './reading-setup.fixture.mjs';
import {configureNativeConversation} from './native-conversation-ready.fixture.mjs';
import {MainObserver} from './post-install-startup-recovery-fixture.mjs';
const root=path.resolve(import.meta.dirname,'..'),out=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-composer-ownership-')),fixture=await prepareFrozenWorkflow(out);
const controller=await Controller.open({storage:fixture.storage,projectId:fixture.a.id,runtimeRoot:fixture.runtimeRoot,contentRoot:fixture.project});await controller.store.mutate(()=>{controller.store.state.drafts.frontdesk='FRONT_KEEP';});await controller.stop();
// This fixture reopens a project with existing Work. No first-use inventory is expected.
const registered=await fixture.storage.requireRegistered(fixture.a.id);
registered.semanticInitializationEligible=false;
await fixture.storage.db.request(fixture.storage.catalog,'put',{collection:'instances',id:fixture.a.id,value:registered});
await fixture.storage.db.close();
let app,browser,shell,chat,observer,closeNative,exited,log='';const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));const result={out,checks:[],failures:[],scope:'Actual Electron binary (recorded in binary) and private resident OMP; preloaded Work, real immutable material IPC, synthetic drop/paste and controlled native IPC timing/acceptance. No inference, no real task admission claim.'};
async function until(fn,label){const end=Date.now()+45000;do{const value=await fn();if(value)return value;if(app?.exitCode!==null&&app?.exitCode!==undefined)throw Error('Owned app exited '+log);await pause(50);}while(Date.now()<end);throw Error('Timeout '+label);}
async function call(op,payload={},page=shell){const response=await page.evaluate((op,payload)=>nozeli.invoke(op,payload),op,payload);assert(response.ok,op+': '+JSON.stringify(response.error));return response.value;}
async function scoped(kind){return until(async()=>{for(const page of await browser.pages())if(await page.evaluate(kind=>window.__nozeliReady&&(kind==='shell'?__workspaceScope?.role==='shell':__workspaceScope?.kind===kind),kind).catch(()=>false))return page;},kind);}
async function selection(){await call('workspace.control',{type:'conversation-action',projectId:fixture.a.id,action:'select',target:'frontdesk'},chat);await chat.waitForFunction(()=>document.querySelector('#conversation-panel').dataset.managedConversation==='frontdesk');}
async function materials(){return chat.evaluate(()=>__composerMaterials.snapshotPersist());}
async function check(label,fn){try{await fn();result.checks.push(label);}catch(error){result.failures.push({label,message:error.message});await chat.screenshot({path:path.join(out,'failure-'+result.failures.length+'.png')}).catch(()=>{});}}
async function freshFront(){await selection();await chat.evaluate(()=>__composerMaterials.restore({pending:[],quote:null}));await chat.locator('#composer').fill('FRONT_KEEP');}
async function drop(names){await chat.evaluate(names=>{const original=File.prototype.arrayBuffer;globalThis.fileGate=false;File.prototype.arrayBuffer=async function(...args){const bytes=await original.apply(this,args);if(this.name===names[0]){globalThis.fileGate=true;await new Promise(resolve=>globalThis.releaseFile=resolve);}return bytes;};globalThis.restoreFileRead=()=>File.prototype.arrayBuffer=original;const data=new DataTransfer();for(const name of names)data.items.add(new File(['immutable '+name],name,{type:'text/plain'}));document.querySelector('#compose-form').dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));},names);await chat.waitForFunction(()=>globalThis.fileGate);}
async function settledWork(names){await until(async()=>{const value=await materials();return names.every(name=>value.pending.some(item=>item.name===name&&item.status==='ok'&&item.digest));},'all original Work materials ready');}
try{
 const port=await new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const value=server.address().port;server.close(()=>resolve(value));});});
 const ozone=process.env.NOZELI_OZONE||'wayland',env={...process.env};
 for(const key of Object.keys(env)){
  if(key==='XAUTHORITY')continue;
  if(/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)/.test(key)||/AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY/i.test(key))delete env[key];
 }
 Object.assign(env,{NOZELI_TEST_INSTANCE:'1',NOZELI_CONFIG_ROOT:fixture.configRoot,NOZELI_USER_DATA:fixture.profile,NOZELI_DEBUG_PORT:String(port),NOZELI_SHOT_DIR:out,NOZELI_HIDDEN:'0',NOZELI_OZONE:ozone});
 const binary=process.env.NOZELI_TEST_BINARY||createRequire(import.meta.url)('electron');result.binary=binary;app=spawn(binary,[...(process.env.NOZELI_TEST_BINARY?[]:[path.join(root,'src/main/main.cjs')]),'--ozone-platform='+ozone,'--inspect=0'],{cwd:root,env,stdio:['ignore','pipe','pipe']});exited=new Promise(resolve=>app.once('exit',(code,signal)=>resolve({code,signal})));for(const stream of [app.stdout,app.stderr])stream.on('data',bytes=>log+=bytes);
 await until(async()=>{try{browser=await puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:null});return true;}catch{return false;}},'debug');shell=await scoped('shell');await prepareReading(shell);await shell.click('[data-project-id="'+fixture.a.id+'"]');await until(async()=>(await call('workspace.bootstrap')).projectId===fixture.a.id,'project');closeNative=await configureNativeConversation(shell);observer=await MainObserver.connect(await until(()=>log.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/)?.[1],'inspector'));await shell.click('#workspace-open-conversation');chat=await scoped('conversation');
 const scope=await call('workspace.bootstrap',{},chat);await call('workspace.command',{projectId:fixture.a.id,requestKey:crypto.randomUUID(),command:{type:'restoreViewState',viewId:scope.viewId,viewState:{conversationInput:{projectId:fixture.a.id,target:'frontdesk'},workspace:{draft:'FRONT_KEEP'}}}},chat);await chat.reload();await chat.waitForFunction(()=>__nozeliReady);await chat.waitForFunction(()=>document.querySelector('#conversation-panel').dataset.managedConversation==='frontdesk');const originalJobs=(await call('managed.status',{projectId:fixture.a.id})).state.jobs.map(job=>job.id);
 for(const count of [1,2]){
  await freshFront();const names=Array.from({length:count},(_,i)=>'drop-'+count+'-'+i+'.txt');await drop(names);const blocked=await chat.evaluate(()=>__composerMaterials.blocked());result['readingBlocked'+count]=blocked;const reading=await materials();await chat.evaluate(()=>{releaseFile();restoreFileRead();});await pause(500);const completed=await materials();result['drop'+count]={reading,completed};
  await check('drop '+count+' stays blocked and completes exactly the original sources after the late read',async()=>{assert(blocked,'reading must block send');assert.deepEqual(reading.pending.map(item=>({name:item.name,status:item.status})),names.map(name=>({name,status:'reading'})),'pending sources hold live read slots');assert.equal(completed.pending.length,count,'no duplicate or spurious material entries');assert(names.every(name=>completed.pending.some(item=>item.name===name&&item.status==='ok'&&item.digest)),'late source read completes exactly the dropped sources');});
 }
 await freshFront();const names=['return-during-read-a.txt','return-during-read-b.txt'];await drop(names);await selection();await chat.evaluate(()=>{releaseFile();restoreFileRead();});await check('frontdesk re-selection before completion retains the live source container',()=>settledWork(names));
 await freshFront();await drop(['reload-pending.txt']);await until(async()=>(await call('workspace.bootstrap',{},chat)).viewState?.conversationMaterials?.frontdesk?.pending?.[0]?.status==='reading','pending material persisted');await chat.reload();await chat.waitForFunction(()=>__nozeliReady);await chat.waitForFunction(()=>document.querySelector('#conversation-panel').dataset.managedConversation==='frontdesk');await check('reload retains interrupted source material as explicit blocked recovery state',async()=>{const value=await materials();assert.equal(value.pending[0].name,'reload-pending.txt');assert.equal(value.pending[0].status,'error');assert(await chat.evaluate(()=>__composerMaterials.blocked()));assert.equal(await chat.$eval('#conversation-panel',node=>node.dataset.managedConversation),'frontdesk');});
 await check('failed material shows recovery guidance and blocks both send and background submission',async()=>{
  const reason='#compose-form .cm-chip:has(.cm-chip-status[data-status="error"]) .cm-chip-reason';
  await chat.waitForSelector(reason,{visible:true});
  assert.match(await chat.$eval(reason,node=>node.textContent),/移除后重新添加/);
  await chat.waitForFunction(()=>{
   const composer=document.querySelector('#composer');
   return document.querySelector('#conversation-panel').dataset.managedConversation==='frontdesk'&&
    !composer.readOnly&&!composer.disabled&&!document.querySelector('#send-message').disabled;
  });
  const before=await materials();
  assert.equal(await chat.$eval('#composer',node=>node.value),'FRONT_KEEP');
  for(const background of [false,true]){
   const attempt=await chat.evaluate(async background=>{
    const accepted=await __agentSend({background});
    return {accepted,status:document.querySelector('#compose-status').textContent,body:document.querySelector('#composer').value};
   },background);
   assert.equal(attempt.accepted,false,background?'background submission':'ordinary send');
   assert.match(attempt.status,/有材料未就绪/);
   assert.equal(attempt.body,'FRONT_KEEP');
   assert.deepEqual(await materials(),before);
  }
 });
 for(const count of [1,2]){
 await freshFront();const names=Array.from({length:count},(_,i)=>'path-'+count+'-'+i+'.txt');for(const name of names)await fs.writeFile(path.join(out,name),'immutable '+name);await observer.evaluate(`(()=>{const ipc=process.mainModule.require('electron').ipcMain;globalThis.pathOriginal=ipc._invokeHandlers.get('nozeli:invoke');globalThis.pathGate=false;ipc._invokeHandlers.set('nozeli:invoke',async(e,op,p)=>{const r=await pathOriginal(e,op,p);if(op==='material.attachPath'&&!globalThis.pathGate){globalThis.pathGate=true;await new Promise(resolve=>globalThis.releasePath=resolve);}return r;});return true;})()`);
 await chat.click('.composer-footer .cm-add');await chat.locator('.cm-picker .cm-path').fill(out);await chat.focus('.cm-picker .cm-path');await chat.keyboard.press('Enter');for(const name of names){await chat.waitForSelector('.cm-picker .cm-entry[data-path$="'+name+'"]');await chat.click('.cm-picker .cm-entry[data-path$="'+name+'"]');}await chat.click('.cm-picker .cm-confirm');await until(()=>observer.evaluate('globalThis.pathGate'),'path read gate');const reading=await materials();await observer.evaluate('globalThis.releasePath();true');await pause(500);const completed=await materials();result['path'+count]={reading,completed};await check('path '+count+' late receipt completes only the original sources',async()=>{assert.deepEqual(reading.pending.map(item=>({name:item.name,status:item.status})),names.map(name=>({name,status:'reading'})),'pending path sources hold live read slots');assert.equal(completed.pending.length,count);assert(names.every(name=>completed.pending.some(item=>item.name===name&&item.status==='ok'&&item.digest)));});await observer.evaluate(`(()=>{process.mainModule.require('electron').ipcMain._invokeHandlers.set('nozeli:invoke',pathOriginal);return true;})()`);
 }
 await chat.screenshot({path:path.join(out,'material-source-restored.png')});
 await freshFront();
 await chat.evaluate(()=>{
  __composerMaterials.setQuote({role:'user',text:'PASTE_QUOTE'});
  const transfer=new DataTransfer();
  for(const text of ['aaaa','bbbb'])transfer.items.add(new File([text],'同名.png',{type:'image/png'}));
  document.querySelector('#composer').dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));
 });
 await chat.waitForFunction(()=>document.querySelectorAll('#compose-form .cm-chip-status[data-status="ok"]').length===2);
 const pasted=await chat.evaluate(()=>{
  const api=__composerMaterials,token=api.token(),before=api.snapshot().attachments;
  const buttons=[...document.querySelectorAll('#compose-form .cm-chip-x')];
  const labels=buttons.map(button=>button.getAttribute('aria-label'));
  buttons[0].click();
  api.confirmSent(token);
  return {before,labels,remaining:api.snapshot().attachments};
 });
 await check('same-name equal-size pastes have distinct remove actions; stale receipt keeps the second file and quote',async()=>{
  const {before,labels,remaining}=pasted;
  assert.equal(before.length,2);
  for(const item of before){
   assert.equal(item.name,'同名.png');assert.equal(item.size,4);assert.equal(item.source,'paste');assert(item.digest);
  }
  assert.notEqual(before[0].digest,before[1].digest);
  assert.equal(labels.length,2);assert(labels.every(label=>label?.trim()));assert.notEqual(labels[0],labels[1]);
  assert.deepEqual(remaining,[before[1]]);
  assert.equal((await materials()).quote?.text,'PASTE_QUOTE');
  assert.equal(await chat.$eval('#compose-form .cm-quote',node=>node.hidden),false);
 });
 await check('cancelling the quote keeps the second file; removing the last file hides the row',async()=>{
  await chat.click('#compose-form .cm-quote button');
  assert.equal(await chat.$eval('#compose-form .cm-quote',node=>node.hidden),true);
  const afterCancel=await materials();
  assert.equal(afterCancel.quote,null);
  assert.deepEqual(afterCancel.pending.map(item=>item.digest),[pasted.before[1].digest]);
  await chat.click('#compose-form .cm-chip-x');
  assert.deepEqual((await materials()).pending,[]);
  assert.equal(await chat.$eval('#compose-form .cm-chips',node=>node.hidden&&node.getClientRects().length===0),true);
 });
 await selection();await chat.evaluate(()=>__composerMaterials.restore({pending:[],quote:null}));await observer.evaluate(`(()=>{const ipc=process.mainModule.require('electron').ipcMain;globalThis.sendOriginal=ipc._invokeHandlers.get('nozeli:invoke');globalThis.sendCalls=[];globalThis.deferSend=false;ipc._invokeHandlers.set('nozeli:invoke',async(e,op,p)=>{if(op==='managed.send'){sendCalls.push({text:p.text,target:p.target,textMaterials:p.textMaterials});if(deferSend)await new Promise(resolve=>globalThis.releaseSend=resolve);return {ok:true,value:{accepted:true,jobId:'controlled-receipt-only'}};}return sendOriginal(e,op,p);});return true;})()`);
 await chat.locator('#composer').fill('QUOTE_BODY');await chat.evaluate(()=>__composerMaterials.setQuote({role:'user',text:'FROZEN_QUOTE'}));await chat.focus('#composer');await chat.keyboard.press('Enter');await until(()=>observer.evaluate('globalThis.sendCalls.length===1'),'actual quoted send entry');await pause(250);
 result.quote=await chat.evaluate(()=>({body:document.querySelector('#composer').value,materials:__composerMaterials.snapshotPersist(),status:document.querySelector('#compose-status').textContent}));
 await check('unchanged quoted accepted input clears body and quote',async()=>{
  assert.equal(result.quote.body,'');assert.equal(result.quote.materials.quote,null);
  const calls=await observer.evaluate('globalThis.sendCalls');
  assert.equal(calls.length,1);assert.equal(calls[0].text,'QUOTE_BODY');
  assert.deepEqual(calls[0].textMaterials.map(({kind,text})=>({kind,text})),[{kind:'reply-quote',text:'FROZEN_QUOTE'}]);
 });
 await chat.screenshot({path:path.join(out,'quoted-send-cleared.png')});
 await chat.locator('#composer').fill('REEDIT_BODY');await chat.evaluate(()=>__composerMaterials.setQuote({role:'user',text:'OLD_QUOTE'}));await observer.evaluate('globalThis.deferSend=true;true');await chat.focus('#composer');await chat.keyboard.press('Enter');await until(()=>observer.evaluate('globalThis.sendCalls.length===2'),'delayed quote receipt');await chat.locator('#composer').fill('NEW_BODY');await chat.evaluate(()=>__composerMaterials.setQuote({role:'user',text:'NEW_QUOTE'}));await observer.evaluate('globalThis.releaseSend();true');await pause(250);await check('late quoted receipt retains new body and new quote',async()=>{assert.equal(await chat.$eval('#composer',node=>node.value),'NEW_BODY');assert.equal((await materials()).quote.text,'NEW_QUOTE');});
 await chat.locator('#composer').fill('SAME_BODY');await chat.evaluate(()=>{__composerMaterials.setQuote({role:'user',text:'BEFORE_QUOTE_ONLY'});globalThis.actualSend=__agentSend();});await until(()=>observer.evaluate('globalThis.sendCalls.length===3'),'quote-only pending receipt');await chat.evaluate(()=>__composerMaterials.setQuote({role:'user',text:'AFTER_QUOTE_ONLY'}));await observer.evaluate('globalThis.releaseSend();true');await chat.evaluate(()=>globalThis.actualSend);await check('quote-only edit retains unchanged body after late acceptance',async()=>{assert.equal(await chat.$eval('#composer',node=>node.value),'SAME_BODY');assert.equal((await materials()).quote.text,'AFTER_QUOTE_ONLY');});
 await chat.locator('#composer').fill('EQUAL_REEDIT');await chat.evaluate(()=>{__composerMaterials.setQuote({role:'user',text:'UNCHANGED_QUOTE'});globalThis.actualSend=__agentSend();});await until(()=>observer.evaluate('globalThis.sendCalls.length===4'),'same-text pending receipt');await chat.locator('#composer').fill('TEMP');await chat.locator('#composer').fill('EQUAL_REEDIT');await observer.evaluate('globalThis.releaseSend();true');await chat.evaluate(()=>globalThis.actualSend);await check('same-target equal-text reedit retains body and original quote',async()=>{assert.equal(await chat.$eval('#composer',node=>node.value),'EQUAL_REEDIT');assert.equal((await materials()).quote.text,'UNCHANGED_QUOTE');});
 await observer.evaluate('globalThis.deferSend=false;true');await chat.locator('#composer').fill('PLAIN_ACCEPT');await chat.evaluate(()=>{__composerMaterials.setQuote(null);globalThis.actualSend=__agentSend();});await chat.evaluate(()=>globalThis.actualSend);await check('unchanged plain composer still clears on acceptance',async()=>{assert.equal(await chat.$eval('#composer',node=>node.value),'');assert.equal((await materials()).quote,null);});
 assert.deepEqual((await call('managed.status',{projectId:fixture.a.id})).state.jobs.map(job=>job.id),originalJobs);assert.deepEqual(result.failures,[]);result.ok=true;
}catch(error){result.error=error.stack;process.exitCode=1;await chat?.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});}
finally{observer?.close();if(shell&&app?.exitCode===null){void call('session.requestClose').catch(()=>{});const exit=await Promise.race([exited,pause(15000).then(()=>null)]);result.exit=exit;if(!exit){result.cleanupFailure='normal close did not finish';process.exitCode=1;}}await browser?.disconnect();if(app?.exitCode===null){app.kill('SIGTERM');await Promise.race([exited,pause(5000)]);if(app.exitCode===null&&!app.signalCode){app.kill('SIGKILL');await exited;}}try{await closeNative?.();result.modelHttp=0;}catch(error){result.inferenceFailure=error.message;process.exitCode=1;}await fs.writeFile(path.join(out,'report.json'),JSON.stringify(result,null,2));await fs.writeFile(path.join(out,'electron.log'),log);console.log(JSON.stringify(result,null,2));}
