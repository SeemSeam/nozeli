// Isolated real-Electron acceptance for the tag discussion footer: the model
// entry of a text-selection tag must match the Worker window contract and must
// switch the FRONTDESK model for the next turn of this tag. Real native Pi
// owners and a loopback scripted provider (two models, zero paid calls); no
// user project, profile or credential is touched.
// From apps/desktop: NOZELI_PI_NODE="$(command -v node)" NOZELI_OZONE=x11 \
//   node tests/desktop-tag-model-footer-live.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import puppeteer from 'puppeteer-core';
import {DesktopHost} from '../src/main/host.mjs';
import {serve} from './pi-provider.fixture.mjs';

const source=path.resolve(import.meta.dirname,'..'),out=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-tag-model-footer-')),project=path.join(out,'project'),config=path.join(out,'config'),profile=path.join(config,'desktop');
await fs.mkdir(project);await fs.writeFile(path.join(project,'notes.txt'),'Tag discussion footer material. A stable selection anchor line stays plain so the text editor, not a reading preview, owns the selection.\n');
const host=new DesktopHost(profile),projectId=(await host.registerDirectory(project)).id;
const registered=await host.storage.requireRegistered(projectId);registered.semanticInitializationEligible=false;await host.storage.db.request(host.storage.catalog,'put',{collection:'instances',id:projectId,value:registered});
await host.storage.db.close();
const seen=[];
const provider=await serve(request=>{const model=String(request.model||'');seen.push(model);return {text:'REPLY_FROM_'+model};});
const port=await new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const value=server.address().port;server.close(()=>resolve(value));});});
const env={...process.env};for(const key of Object.keys(env))if(key!=='XAUTHORITY'&&(/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)/.test(key)||/AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY|PRIVATE_?KEY/i.test(key)||['NODE_OPTIONS','ELECTRON_RUN_AS_NODE'].includes(key)))delete env[key];
Object.assign(env,{NOZELI_TEST_INSTANCE:'1',NOZELI_CONFIG_ROOT:config,NOZELI_USER_DATA:profile,NOZELI_DEBUG_PORT:String(port),NOZELI_HIDDEN:'0'});
const report={ok:false,out,checks:[],shots:[],scope:'Actual source Electron, native Pi frontdesk, real host admission; loopback scripted provider with two models; isolated synthetic project'};
let child,browser,page,log='',exited;const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,ms=45000){const end=Date.now()+ms;while(Date.now()<end){if(child&&child.exitCode!==null)throw Error('App exited '+log.slice(-3000));const value=await fn();if(value)return value;await pause(80);}throw Error('Timeout '+label);}
async function call(op,args={}){const result=await page.evaluate(({op,args})=>window.nozeli.invoke(op,args),{op,args});assert(result.ok,op+': '+JSON.stringify(result.error));return result.value;}
function check(name,ok,detail){report.checks.push({name,ok:!!ok,...(detail===undefined?{}:{detail})});}
const stage=async(label,run)=>{report.stage=label;try{return await run();}catch(error){error.message='['+label+'] '+error.message;throw error;}};
const footer=()=>page.evaluate(()=>{
  const window=document.querySelector('.tag-chat-window'),actions=window?.querySelector('.discussion-composer-actions');
  const model=window?.querySelector('.collaboration-single-agent'),send=window?.querySelector('.tag-send'),chip=model?.querySelector('.collaboration-chip');
  const rect=node=>{if(!node)return null;const r=node.getBoundingClientRect();return {left:Math.round(r.left),right:Math.round(r.right),width:Math.round(r.width),height:Math.round(r.height)};};
  const rectOf=node=>{const r=node.getBoundingClientRect();return {left:Math.round(r.left),right:Math.round(r.right),width:Math.round(r.width),height:Math.round(r.height)};};
  return {present:Boolean(window),actions:[... (actions?.children||[])].map(node=>node.classList.contains('collaboration-status')?'model':node.classList.contains('tag-send')?'send':node.classList.contains('tag-execute')?'task':node.className),
    modelHidden:model?.hidden??null,chipText:chip?.textContent.trim()??null,chipTitle:chip?.title??null,model:rect(model),send:rect(send),task:rect(window?.querySelector('.tag-execute')),row:rect(actions),
    placeholder:window?.querySelector('.tag-editor')?.placeholder??null,statusFontSize:window?.querySelector('.discussion-composer-status')?getComputedStyle(window.querySelector('.discussion-composer-status')).fontSize:null,
    horizontalOverflow:Boolean(window&&window.scrollWidth>window.clientWidth+1)};
});
try{
  const binary=process.env.NOZELI_TEST_BINARY||createRequire(import.meta.url)('electron');report.binary=binary;
  child=spawn(binary,[...(process.env.NOZELI_TEST_BINARY?[]:[path.join(source,'src/main/main.cjs')]),'--ozone-platform='+(process.env.NOZELI_OZONE||'x11')],{cwd:source,env,stdio:['ignore','pipe','pipe']});
  exited=new Promise(r=>child.once('exit',(code,signal)=>r({code,signal})));for(const stream of [child.stdout,child.stderr])stream.on('data',b=>log+=b);
  browser=await until(()=>puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:null}).catch(()=>null),'CDP');
  const shell=await until(async()=>{for(const candidate of await browser.pages())if(await candidate.evaluate(()=>window.__nozeliReady&&window.__workspaceScope?.role==='shell').catch(()=>false))return candidate;},'shell');
  shell.on('pageerror',e=>{(report.errors??=[]).push(e.message);});
  if(await shell.$eval('#configuration-setup',n=>n.open).catch(()=>false))await shell.click('#configuration-cancel');
  const cfg=await shell.evaluate(()=>window.nozeli.invoke('config.status',{}));if(cfg.value?.choiceRequired)await shell.evaluate(()=>window.nozeli.invoke('config.initialize',{mode:'independent'}));
  await shell.evaluate(({url})=>window.nozeli.invoke('settings.providers.save',{operation:'create',provider:'tag-footer-local',baseUrl:url,api:'openai-completions',models:[{id:'model-a'},{id:'model-b'}],credential:{action:'replace',value:'nonsecret-local-fixture'}}),{url:provider.url});
  await shell.evaluate(()=>window.nozeli.invoke('settings.models.save',Object.fromEntries(['frontdesk','orchestrator','worker'].map(role=>[role,{model:{mode:'explicit',selector:'tag-footer-local/model-a'},thinking:{mode:'native-default'}}]))));
  await shell.click('[data-project-id="'+projectId+'"]');await shell.waitForSelector('#file-tree [data-path="notes.txt"]');
  await stage('open-notes',()=>shell.click('#file-tree [data-path="notes.txt"]'));
  page=await until(async()=>{for(const candidate of await browser.pages())if(await candidate.evaluate(()=>window.__nozeliReady&&window.__workspaceScope?.kind==='document'&&window.__workspaceScope.relPath==='notes.txt').catch(()=>false))return candidate;},'document');
  page.on('pageerror',e=>{(report.errors??=[]).push(e.message);});
  await stage('editor-text',()=>page.waitForFunction(()=>(window.__nozeliInput?.text()||'').includes('stable selection anchor'),{timeout:20000}));
  // A page-level click keeps the selection menu's own timing out of the driver.
  await stage('cm-content',()=>page.waitForSelector('#text-host .cm-content',{timeout:20000}));
  await page.waitForFunction(()=>{const t=window.__nozeliInput?.text()||'',from=t.indexOf('stable selection');return from>=0;},{timeout:20000});
  const toolbarReady=()=>page.evaluate(()=>{const b=document.querySelector('#selection-discuss');return Boolean(b&&!b.disabled&&b.getClientRects().length>0);});
  // The selection toolbar follows editor focus and selection timing. Retry
  // the page-level selection rather than depend on one driver-timed attempt.
  let toolbarAttempts=0;
  await stage('selection-toolbar',async()=>{
    while(toolbarAttempts<5&&!(await toolbarReady())){
      toolbarAttempts++;
      await page.evaluate(()=>{const t=window.__nozeliInput.text(),from=t.indexOf('stable selection');window.__nozeliInput.focus();window.__nozeliInput.select(from,from+16);});
      const end=Date.now()+5000;
      while(Date.now()<end&&!(await toolbarReady()))await pause(150);
    }
    report.toolbarAttempts=toolbarAttempts;
    assert(await toolbarReady(),'selection toolbar did not appear');
  });
  await page.evaluate(()=>document.querySelector('#selection-discuss').click());
  await stage('tag-window',()=>page.waitForSelector('.tag-chat-window .tag-composer .tag-editor',{timeout:20000}));
  // Opening a tag connects nothing: no Agent is enabled or started, and no
  // model request is made, until the user acts somewhere else.
  await pause(1500);
  const idle=await shell.evaluate(({projectId})=>window.nozeli.invoke('managed.status',{projectId}),{projectId});
  check('opening a tag window connects nothing',idle.ok===true&&idle.value.enabled===false&&idle.value.ready===false&&provider.requests.filter(row=>!row.listing).length===0,{enabled:idle.value?.enabled,ready:idle.value?.ready,modelRequests:provider.requests.filter(row=>!row.listing).length});
  // The user connects the project elsewhere (the main conversation). This tag
  // has had no conversation update, so the entry must come from host state.
  await stage('connect-elsewhere',()=>shell.evaluate(({projectId})=>window.nozeli.invoke('managed.enable',{projectId}),{projectId}));
  await stage('model-entry',async()=>{try{await page.waitForFunction(()=>{const chip=document.querySelector('.tag-chat-window .collaboration-single-agent .collaboration-chip');return chip&&!chip.closest('.collaboration-single-agent').hidden&&chip.getClientRects().length>0;},{timeout:20000});}catch(error){
   const diag=await page.evaluate(async()=>{const model=document.querySelector('.tag-chat-window .collaboration-single-agent');const r=await window.nozeli.invoke('managed.model.options',{projectId:window.__workspaceScope.projectId,target:'frontdesk'});return {entryMounted:Boolean(model),hidden:model?.hidden??null,children:model?[...model.children].map(n=>n.className||n.tagName):null,options:r?.ok?{ok:true}:{ok:false,code:r?.error?.code,message:String(r?.error?.message||'').slice(0,140)}};});
   error.message+=' diag='+JSON.stringify(diag);throw error;}});
  await pause(300);
  const before=await footer();
  check('the tag footer matches the Worker footer: model entry leads, task and send sit together on the right',before.actions.join('+')==='model+task+send'&&before.modelHidden===false&&before.model.width>0&&Math.abs(before.model.left-before.row.left)<=2&&Math.abs(before.send.right-before.row.right)<=2&&before.task.left>before.model.right&&before.task.right<=before.send.left,{actions:before.actions,model:before.model,task:before.task,send:before.send,row:before.row,modelHidden:before.modelHidden});
  check('the tag footer shares the Worker input hint and status size',before.placeholder==='Enter 发送 · Shift + Enter 换行 · ↑↓ 历史'&&before.statusFontSize==='12px',{placeholder:before.placeholder,statusFontSize:before.statusFontSize});
  check('the entry names the frontdesk and its effective model',/^模型/.test(before.chipText||'')&&/前台/.test(before.chipTitle||'')&&/实际模型：model-a/.test(before.chipTitle||''),{chipText:before.chipText,chipTitle:before.chipTitle});
  check('the tag footer does not overflow its window',before.horizontalOverflow===false,{horizontalOverflow:before.horizontalOverflow});
  await page.screenshot({path:path.join(out,'tag-footer.png')});report.shots.push('tag-footer.png');
  // The entry follows the tag window: collapsing removes it, expanding restores it.
  const entryPresent=()=>page.evaluate(()=>Boolean(document.querySelector('.tag-chat-window .collaboration-single-agent')));
  const entryVisible=()=>page.waitForFunction(()=>{const chip=document.querySelector('.tag-chat-window .collaboration-single-agent .collaboration-chip');return chip&&!chip.closest('.collaboration-single-agent').hidden&&chip.getClientRects().length>0;},{timeout:20000});
  const foldControl='.local-window:has(.tag-chat-window) [data-local-window-collapse]';
  await page.evaluate(selector=>{const fold=document.querySelector(selector)||document.querySelector('.tag-chat-window .tag-close');if(!fold)throw Error('fold control missing');fold.click();},foldControl);
  await stage('collapsed-entry-removed',()=>page.waitForFunction(()=>!document.querySelector('.tag-chat-window .collaboration-single-agent'),{timeout:15000}));
  check('collapsing the tag window removes its model entry',!(await entryPresent()),null);
  await page.evaluate(selector=>{const fold=document.querySelector(selector)||document.querySelector('.tag-chat-window .tag-close');fold.click();},foldControl);
  await stage('expanded-entry-back',()=>entryVisible());
  check('expanding the tag window brings the entry back',await entryPresent(),null);
  // A read-only tag must not offer model control, even with the dialog open.
  await page.evaluate(()=>document.querySelector('.tag-chat-window .collaboration-single-agent .collaboration-chip').click());
  await page.waitForSelector('.collaboration-model-dialog[open]',{visible:true});
  await page.evaluate(()=>{const root=[...document.querySelectorAll('.note-anchor')].find(node=>node.localWindow);if(!root)throw Error('tag root missing');root.updateReadOnly(true);});
  await stage('readonly-cleared',()=>page.waitForFunction(()=>!document.querySelector('.collaboration-model-dialog[open]')&&!document.querySelector('.tag-chat-window .collaboration-single-agent'),{timeout:15000}));
  check('a read-only tag closes its model dialog and removes the entry',!(await entryPresent()),null);
  await page.evaluate(()=>{const root=[...document.querySelectorAll('.note-anchor')].find(node=>node.localWindow);root.updateReadOnly(false);});
  await stage('writable-entry-back',()=>entryVisible());
  check('a writable tag window gets its entry back',await entryPresent(),null);
  // Cold restore with a collapsed window, then the shell's own expand control:
  // composer and model entry must come back together with the window.
  await page.evaluate(selector=>{const fold=document.querySelector(selector)||document.querySelector('.tag-chat-window .tag-close');if(!fold)throw Error('fold control missing');fold.click();},foldControl);
  await stage('collapsed-before-reload',()=>page.waitForFunction(()=>Boolean(document.querySelector('.local-window.tag-chat-window.is-collapsed')),{timeout:15000}));
  await pause(1000);
  await stage('cold-reload',async()=>{await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.__nozeliReady,{timeout:30000});});
  await stage('restored-collapsed',()=>page.waitForFunction(()=>{const win=document.querySelector('.local-window.tag-chat-window');return Boolean(win&&win.classList.contains('is-collapsed'));},{timeout:30000}));
  check('a tag window restored collapsed shows no model entry',!(await entryPresent()),null);
  await page.evaluate(selector=>{const fold=document.querySelector(selector);if(!fold)throw Error('expand control missing');fold.click();},foldControl);
  await stage('restored-expanded',()=>page.waitForFunction(()=>{const win=document.querySelector('.local-window.tag-chat-window');const editor=document.querySelector('.tag-chat-window .tag-editor');return Boolean(win&&!win.classList.contains('is-collapsed')&&editor&&editor.getClientRects().length>0);},{timeout:20000}));
  await stage('restored-entry-back',()=>entryVisible());
  check('expanding a restored collapsed tag window restores the composer and the model entry',await entryPresent(),null);
  // Switch the FRONTDESK model through the tag's own entry, then send one turn.
  await page.click('.tag-chat-window .collaboration-single-agent .collaboration-chip');
  await page.waitForSelector('.collaboration-model-dialog[open]',{visible:true});
  await page.waitForSelector('.collaboration-model-dialog[open] input[type=radio][name=collaboration-model]',{timeout:20000});
  const optionValues=await page.$$eval('.collaboration-model-dialog[open] input[type=radio][name=collaboration-model]',nodes=>nodes.map(node=>node.value));
  check('the tag model dialog lists the two real source models grouped by provider',optionValues.includes('tag-footer-local/model-a')&&optionValues.includes('tag-footer-local/model-b'),optionValues);
  check('the tag dialog is the shared frontdesk dialog, scoped to later turns',/前台 · 后续回合模型/.test(await page.$eval('.collaboration-model-dialog[open]',node=>node.textContent)),null);
  await page.evaluate(()=>{const radio=document.querySelector('.collaboration-model-dialog[open] input[type=radio][name=collaboration-model][value="tag-footer-local/model-b"]');if(!radio)throw Error('model-b option missing');radio.click();});
  // Every mount owns its dialog on document.body (the main conversation has
  // another). Track the tag's dialog itself, never "first in the page".
  await page.evaluate(()=>{window.__tagDialog=document.querySelector('.collaboration-model-dialog[open]');if(!window.__tagDialog)throw Error('tag dialog not open');const confirm=[...window.__tagDialog.querySelectorAll('button')].find(node=>node.textContent.trim()==='保存选择');if(!confirm)throw Error('confirm missing');confirm.click();});
  await stage('model-saved',()=>page.waitForFunction(()=>/模型已确认生效/.test(window.__tagDialog?.textContent||''),{timeout:30000}));
  check('the tag dialog confirms the switch took effect without touching history',await page.evaluate(()=>/模型已确认生效；历史与草稿未变。/.test(window.__tagDialog.textContent)&&/model-b/.test(window.__tagDialog.textContent)),null);
  await page.screenshot({path:path.join(out,'tag-model-saved.png')});report.shots.push('tag-model-saved.png');
  // The shared dialog stays open to show the result; its close button dismisses it.
  await page.evaluate(()=>{const close=[...window.__tagDialog.querySelectorAll('button')].find(node=>node.textContent.trim()==='取消');if(!close)throw Error('close missing');close.click();});
  await stage('model-dialog-closed',()=>page.waitForFunction(()=>!document.querySelector('.collaboration-model-dialog[open]'),{timeout:20000}));
  await page.waitForFunction(()=>/实际模型：model-b/.test(document.querySelector('.tag-chat-window .collaboration-single-agent .collaboration-chip')?.title||''),{timeout:30000});
  const after=await footer();
  check('the tag entry reports the switched frontdesk model',/实际模型：model-b/.test(after.chipTitle||''),{chipTitle:after.chipTitle});
  // Put the question in the editor and prove keyboard focus before Enter.
  await page.evaluate(()=>{const editor=document.querySelector('.tag-chat-window .tag-editor');editor.value='Which model answers this tag?';editor.dispatchEvent(new Event('input',{bubbles:true}));editor.focus();});
  await page.waitForFunction(()=>document.activeElement===document.querySelector('.tag-chat-window .tag-editor'),{timeout:10000});
  check('the tag editor holds the question and the keyboard focus before sending',await page.evaluate(()=>{const editor=document.querySelector('.tag-chat-window .tag-editor');return editor.value==='Which model answers this tag?'&&!document.querySelector('.collaboration-model-dialog[open]')&&document.activeElement===editor;}),null);
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>(document.querySelector('.tag-chat-window .tag-transcript')?.textContent||'').includes('REPLY_FROM_model-b'),{timeout:90000});
  check('the next tag turn is answered by the model chosen in the tag',seen.filter(model=>/^model-/.test(model)).at(-1)==='model-b',{seen:seen.filter(model=>/^model-/.test(model))});
  await page.screenshot({path:path.join(out,'tag-after-switch.png')});report.shots.push('tag-after-switch.png');
  // The main conversation shares the same frontdesk setting: one source of truth.
  const chosenOptions=await call('managed.model.options',{projectId,target:'frontdesk'});
  const chosen=JSON.stringify(chosenOptions.desired??chosenOptions.override??{});
  check('the switch is the shared frontdesk setting, not a tag-private copy',/tag-footer-local\/model-b/.test(chosen)&&!/tag-footer-local\/model-a/.test(chosen),{desired:chosenOptions.desired??null,overrideModel:chosenOptions.override?.model??null});
  // The document view may float in its own native window. The tag inside it
  // must keep the same entry and still switch the frontdesk model there.
  const scope=()=>page.evaluate(()=>({viewId:window.__workspaceScope.viewId,windowId:window.__workspaceScope.windowId}));
  const home=(await scope()).windowId;
  await stage('detach-document',async()=>{const {viewId}=await scope();const revision=await shell.evaluate(()=>window.__workspaceGroups.snapshot().revision);const result=await shell.evaluate(({projectId,revision,viewId})=>window.nozeli.invoke('workspace.command',{projectId,expectedRevision:revision,requestKey:'tag-footer-detach',command:{type:'detach',viewId}}),{projectId,revision,viewId});assert(result.ok,'detach: '+JSON.stringify(result.error));});
  await stage('detached-window',()=>page.waitForFunction(home=>window.__workspaceScope.windowId&&window.__workspaceScope.windowId!==home,{timeout:20000},home));
  const floatingWindow=(await scope()).windowId;
  check('the document view now floats in its own window while the tag keeps its model entry',await page.evaluate(()=>{const entry=document.querySelector('.tag-chat-window .collaboration-single-agent');return Boolean(entry&&!entry.hidden);}),null);
  await page.evaluate(()=>document.querySelector('.tag-chat-window .collaboration-single-agent .collaboration-chip').click());
  await page.waitForSelector('.collaboration-model-dialog[open] input[type=radio][name=collaboration-model]',{timeout:20000});
  await page.evaluate(()=>{window.__tagDialog=document.querySelector('.collaboration-model-dialog[open]');const radio=window.__tagDialog.querySelector('input[type=radio][name=collaboration-model][value="tag-footer-local/model-a"]');if(!radio)throw Error('model-a option missing');radio.click();const confirm=[...window.__tagDialog.querySelectorAll('button')].find(node=>node.textContent.trim()==='保存选择');confirm.click();});
  await stage('detached-model-saved',()=>page.waitForFunction(()=>{const text=window.__tagDialog?.textContent||'';return /模型已确认生效/.test(text)||/失败|未完成|拒绝|归属|需要/.test(text);},{timeout:30000}));
  const floatingDialog=await page.evaluate(()=>window.__tagDialog.textContent);
  check('a tag inside a floating document window still switches the frontdesk model',/模型已确认生效/.test(floatingDialog),floatingDialog.replace(/\s+/g,' ').slice(-140));
  await page.screenshot({path:path.join(out,'tag-floating-model-saved.png')});report.shots.push('tag-floating-model-saved.png');
  await page.evaluate(()=>{const close=[...window.__tagDialog.querySelectorAll('button')].find(node=>node.textContent.trim()==='取消');if(!close)throw Error('close missing');close.click();});
  await page.waitForFunction(()=>!document.querySelector('.collaboration-model-dialog[open]'),{timeout:20000});
  await page.evaluate(()=>{const editor=document.querySelector('.tag-chat-window .tag-editor');editor.value='And from the floating window?';editor.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.tag-chat-window .tag-send').click();});
  await page.waitForFunction(()=>(document.querySelector('.tag-chat-window .tag-transcript')?.textContent||'').includes('REPLY_FROM_model-a'),{timeout:90000});
  check('the floating-window tag turn is answered by the model switched there',seen.filter(model=>/^model-/.test(model)).at(-1)==='model-a',{seen:seen.filter(model=>/^model-/.test(model))});
  await page.screenshot({path:path.join(out,'tag-floating-after-switch.png')});report.shots.push('tag-floating-after-switch.png');
  // Dock the document back so the app can exit through its normal close path.
  await stage('dock-document',async()=>{const revision=await shell.evaluate(()=>window.__workspaceGroups.snapshot().revision),mainRoot=await shell.evaluate(()=>window.__workspaceGroups.snapshot().mainRoot);const result=await shell.evaluate(({projectId,revision,floatingWindow,targetGroupId})=>window.nozeli.invoke('workspace.command',{projectId,expectedRevision:revision,requestKey:'tag-footer-dock',command:{type:'dock',windowId:floatingWindow,targetGroupId}}),{projectId,revision,floatingWindow,targetGroupId:mainRoot.id});assert(result.ok,'dock: '+JSON.stringify(result.error));});
  await stage('docked-window',()=>page.waitForFunction(home=>window.__workspaceScope.windowId===home,{timeout:20000},home));
  check('no renderer error was raised',(report.errors||[]).length===0,report.errors);
  const exitReceipt=exited;await call('session.requestClose');
  report.exit=await Promise.race([exitReceipt,pause(30000).then(()=>null)]);
  assert.deepEqual(report.exit,{code:0,signal:null},'clean app exit');
  report.ok=report.checks.every(item=>item.ok);
}catch(error){report.error=error.stack;process.exitCode=1;await page?.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});}
finally{
  report.seen=seen.filter(model=>/^model-/.test(model));
  await fs.writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));
  await browser?.close().catch(()=>{});if(child&&child.exitCode===null){child.kill('SIGKILL');await exited?.catch(()=>{});}await provider.close?.().catch(()=>{});
  console.log(JSON.stringify({ok:report.ok,out,checks:report.checks.map(item=>({name:item.name,ok:item.ok})),error:report.error?report.error.split('\n').slice(0,3).join(' | '):undefined,stage:report.stage},null,1));
  if(!report.ok)process.exitCode=1;
}
