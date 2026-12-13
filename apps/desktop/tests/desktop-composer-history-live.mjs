// Isolated real-Electron acceptance for CLI-style input history: the main
// conversation and a text-selection tag recall their own sent texts with ↑/↓,
// restore the draft, resend a recalled text, and leave the arrows to the
// mention picker. The same separation must hold after a restart. Real native
// Pi frontdesk and a loopback scripted provider (zero paid calls); no user
// project, profile or credential is touched.
// From apps/desktop: NOZELI_PI_NODE="$(command -v node)" NOZELI_OZONE=x11 \
//   node tests/desktop-composer-history-live.mjs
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

const source=path.resolve(import.meta.dirname,'..');
const out=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-composer-history-'));
const project=path.join(out,'project'),config=path.join(out,'config'),profile=path.join(config,'desktop');
await fs.mkdir(project);
await fs.writeFile(path.join(project,'notes.txt'),'Input history material. A stable selection anchor line keeps the text editor in charge of the selection.\n');
await fs.writeFile(path.join(project,'other.txt'),'A second file, so the mention picker has more than one choice.\n');
const host=new DesktopHost(profile),projectId=(await host.registerDirectory(project)).id;
const registered=await host.storage.requireRegistered(projectId);
registered.semanticInitializationEligible=false;
await host.storage.db.request(host.storage.catalog,'put',{collection:'instances',id:projectId,value:registered});
await host.storage.db.close();
const asked=[];
const lastUserText=request=>{
  const users=(request.messages||[]).filter(message=>message.role==='user');
  const content=users.at(-1)?.content;
  return typeof content==='string'?content:JSON.stringify(content);
};
const provider=await serve(request=>{asked.push(lastUserText(request));return {text:'REPLY_'+asked.length};});
const port=await new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const value=server.address().port;server.close(()=>resolve(value));});});
const env={...process.env};
for(const key of Object.keys(env))if(key!=='XAUTHORITY'&&(/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)/.test(key)||/AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY|PRIVATE_?KEY/i.test(key)||['NODE_OPTIONS','ELECTRON_RUN_AS_NODE'].includes(key)))delete env[key];
Object.assign(env,{NOZELI_TEST_INSTANCE:'1',NOZELI_CONFIG_ROOT:config,NOZELI_USER_DATA:profile,NOZELI_DEBUG_PORT:String(port),NOZELI_HIDDEN:'0'});
const report={ok:false,out,checks:[],shots:[],asked:[],scope:'Actual source Electron, native Pi frontdesk, real host admission; loopback scripted provider; isolated synthetic project with two files; one clean restart'};
let child,browser,log='',exited;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,label,ms=45000){
  const end=Date.now()+ms;
  while(Date.now()<end){
    if(child&&child.exitCode!==null)throw Error('App exited '+log.slice(-3000));
    const value=await fn();
    if(value)return value;
    await pause(80);
  }
  throw Error('Timeout '+label);
}
function check(name,ok,detail){report.checks.push({name,ok:!!ok,...(detail===undefined?{}:{detail})});}
const stage=async(label,run)=>{report.stage=label;try{return await run();}catch(error){error.message='['+label+'] '+error.message;throw error;}};
const watchErrors=page=>page.on('pageerror',e=>{(report.errors??=[]).push(e.message);});
const isShell=()=>window.__nozeliReady&&window.__workspaceScope?.role==='shell';
const isChat=()=>window.__nozeliReady&&window.__workspaceScope?.kind==='conversation';
const isNotes=()=>window.__nozeliReady&&window.__workspaceScope?.kind==='document'&&window.__workspaceScope.relPath==='notes.txt';
const findPage=predicate=>(async()=>{for(const candidate of await browser.pages())if(await candidate.evaluate(predicate).catch(()=>false))return candidate;return null;})();
const pageWhere=predicate=>until(()=>findPage(predicate),predicate.name);
async function launch(){
  const binary=process.env.NOZELI_TEST_BINARY||createRequire(import.meta.url)('electron');report.binary=binary;
  child=spawn(binary,[...(process.env.NOZELI_TEST_BINARY?[]:[path.join(source,'src/main/main.cjs')]),'--ozone-platform='+(process.env.NOZELI_OZONE||'x11')],{cwd:source,env,stdio:['ignore','pipe','pipe']});
  exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
  for(const stream of [child.stdout,child.stderr])stream.on('data',bytes=>log+=bytes);
  browser=await until(()=>puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:null}).catch(()=>null),'CDP');
  const shell=await pageWhere(isShell);
  watchErrors(shell);
  if(await shell.$eval('#configuration-setup',node=>node.open).catch(()=>false))await shell.click('#configuration-cancel');
  return shell;
}
const openProject=async shell=>{
  await shell.evaluate(({projectId})=>window.nozeli.invoke('managed.enable',{projectId}),{projectId});
  await shell.click('[data-project-id="'+projectId+'"]');
  await shell.waitForSelector('#file-tree [data-path="notes.txt"]');
};
const composerEnabled=chat=>until(async()=>!(await chat.$eval('#send-message',node=>node.disabled).catch(()=>true)),'composer send enabled');
async function openChat(shell){
  const existing=await findPage(isChat);
  if(existing)return existing;
  // A fresh project opens without a conversation pane; the shell button opens it.
  await until(async()=>!(await shell.$eval('#workspace-open-conversation',node=>node.disabled).catch(()=>true)),'conversation opener ready');
  await shell.click('#workspace-open-conversation');
  return pageWhere(isChat);
}
async function openNotes(shell){
  const existing=await findPage(isNotes);
  if(existing)return existing;
  await shell.click('#file-tree [data-path="notes.txt"]');
  return pageWhere(isNotes);
}
try{
  // ---- First run: main conversation ----------------------------------------
  let shell=await launch();
  const cfg=await shell.evaluate(()=>window.nozeli.invoke('config.status',{}));
  if(cfg.value?.choiceRequired)await shell.evaluate(()=>window.nozeli.invoke('config.initialize',{mode:'independent'}));
  await shell.evaluate(({url})=>window.nozeli.invoke('settings.providers.save',{operation:'create',provider:'history-local',baseUrl:url,api:'openai-completions',models:[{id:'scripted'}],credential:{action:'replace',value:'nonsecret-local-fixture'}}),{url:provider.url});
  await shell.evaluate(()=>window.nozeli.invoke('settings.models.save',Object.fromEntries(['frontdesk','orchestrator','worker'].map(role=>[role,{model:{mode:'explicit',selector:'history-local/scripted'},thinking:{mode:'native-default'}}]))));
  await openProject(shell);
  let chat=await openChat(shell);
  watchErrors(chat);
  await stage('main-composer',()=>chat.waitForSelector('#composer',{visible:true,timeout:30000}));
  await stage('composer-enabled',()=>composerEnabled(chat));
  const composerValue=()=>chat.$eval('#composer',node=>node.value);
  const setComposer=text=>chat.evaluate(value=>{const composer=document.querySelector('#composer');composer.value=value;composer.dispatchEvent(new Event('input',{bubbles:true}));composer.focus();},text);
  const askMain=async text=>{
    const before=asked.length;
    await setComposer(text);await chat.keyboard.press('Enter');
    await until(()=>asked.length>before,'main send '+text);
    await chat.waitForFunction(count=>document.body.innerText.includes('REPLY_'+count),{timeout:90000},asked.length);
    await chat.waitForFunction(()=>document.querySelector('#composer').value==='',{timeout:20000});
  };
  await askMain('MAIN_FIRST');
  await askMain('MAIN_SECOND');
  check('the main composer names the history keys in its hint',(await chat.$eval('#composer',node=>node.placeholder)).includes('↑↓ 历史'));
  await chat.focus('#composer');
  await chat.keyboard.press('ArrowUp');
  check('an empty main composer recalls the newest sent text on ↑',(await composerValue())==='MAIN_SECOND');
  await chat.keyboard.press('ArrowUp');
  check('↑ again recalls the earlier sent text',(await composerValue())==='MAIN_FIRST');
  await chat.keyboard.press('ArrowDown');
  check('↓ returns to the newer sent text',(await composerValue())==='MAIN_SECOND');
  await chat.keyboard.press('ArrowDown');
  check('↓ past the newest restores the empty draft',(await composerValue())==='');
  await setComposer('unsent draft');await chat.keyboard.press('ArrowUp');
  check('↑ over a draft recalls the newest sent text',(await composerValue())==='MAIN_SECOND');
  await chat.keyboard.press('ArrowDown');
  check('↓ then brings back the draft that was being written',(await composerValue())==='unsent draft');
  await chat.screenshot({path:path.join(out,'main-recalled.png')});report.shots.push('main-recalled.png');
  await setComposer('');
  const mainWalk=[];
  for(let index=0;index<5;index++){await chat.keyboard.press('ArrowUp');mainWalk.push(await composerValue());}
  check('↑ stops at the oldest text and never recalls another conversation',mainWalk.every(value=>value==='MAIN_FIRST'||value==='MAIN_SECOND')&&mainWalk[0]==='MAIN_SECOND'&&mainWalk[1]==='MAIN_FIRST',{mainWalk});
  await chat.keyboard.press('ArrowDown');await chat.keyboard.press('ArrowDown');
  await chat.keyboard.press('ArrowUp');
  const resendBefore=asked.length;
  await chat.keyboard.press('Enter');
  await until(()=>asked.length>resendBefore,'resend recalled text');
  check('a recalled text can be sent again as is',String(asked.at(-1)).includes('MAIN_SECOND'),{last:asked.at(-1)});
  await chat.waitForFunction(count=>document.body.innerText.includes('REPLY_'+count),{timeout:90000},asked.length);
  await chat.waitForFunction(()=>document.querySelector('#composer').value==='',{timeout:20000});
  // The mention picker owns the arrows while it is open.
  await setComposer('@');
  await chat.waitForFunction(()=>{const popup=document.querySelector('.cm-at');return Boolean(popup&&!popup.hidden&&popup.children.length>1);},{timeout:20000});
  const picked=()=>chat.$$eval('.cm-at [role=option]',nodes=>nodes.findIndex(node=>node.getAttribute('aria-selected')==='true'));
  check('the mention picker opens with its first choice selected',(await picked())===0);
  await chat.keyboard.press('ArrowDown');
  check('↓ moves the mention picker selection instead of recalling history',(await picked())===1&&(await composerValue())==='@');
  await chat.keyboard.press('ArrowUp');
  check('↑ moves the mention picker selection back',(await picked())===0&&(await composerValue())==='@');
  await setComposer('');

  // ---- First run: text-selection tag ---------------------------------------
  const page=await openNotes(shell);
  watchErrors(page);
  await shell.evaluate(()=>window.nozeli.invoke('session.resize',{width:1000,height:750}));
  await page.waitForFunction(()=>innerWidth<=1000);
  await stage('editor-text',()=>page.waitForFunction(()=>(window.__nozeliInput?.text()||'').includes('stable selection anchor'),{timeout:20000}));
  await stage('cm-content',()=>page.waitForSelector('#text-host .cm-content',{timeout:20000}));
  const toolbarReady=()=>page.evaluate(()=>{const button=document.querySelector('#selection-discuss');return Boolean(button&&!button.disabled&&button.getClientRects().length>0);});
  await stage('selection-toolbar',async()=>{
    for(let attempt=0;attempt<5&&!(await toolbarReady());attempt++){
      await page.evaluate(()=>{const text=window.__nozeliInput.text(),from=text.indexOf('stable selection');window.__nozeliInput.focus();window.__nozeliInput.select(from,from+16);});
      const end=Date.now()+5000;
      while(Date.now()<end&&!(await toolbarReady()))await pause(150);
    }
    assert(await toolbarReady(),'selection toolbar did not appear');
  });
  const discuss = await page.$('#selection-discuss');
  const {x,y}=await discuss.clickablePoint();
  await page.mouse.move(x,y);
  await page.mouse.down();
  try {
    assert(await toolbarReady(),'the selection action remains available while pressed');
  } finally {
    await page.mouse.up();
  }
  await stage('tag-window',()=>page.waitForSelector('.tag-chat-window .tag-editor',{timeout:20000}));
  const tagId=await page.$eval('.tag-chat-window',node=>node.dataset.annotation),tagWindow='.local-window[data-annotation="'+tagId+'"]';
  const tagValue=()=>page.$eval(tagWindow+' .tag-editor',node=>node.value);
  const askTag=async text=>{
    const before=asked.length;
    await page.focus(tagWindow+' .tag-editor');await page.keyboard.type(text);await page.keyboard.press('Enter');
    await until(()=>asked.length>before,'tag send '+text);
    await page.waitForFunction((selector,count)=>(document.querySelector(selector+' .tag-transcript')?.textContent||'').includes('REPLY_'+count),{timeout:90000},tagWindow,asked.length);
    await page.waitForFunction(selector=>document.querySelector(selector+' .tag-editor').value==='',{timeout:20000},tagWindow);
  };
  await askTag('TAG_FIRST');
  await askTag('TAG_SECOND');
  await page.focus(tagWindow+' .tag-editor');await page.keyboard.press('ArrowUp');
  check('the tag recalls its own newest question on ↑',(await tagValue())==='TAG_SECOND');
  await page.keyboard.press('ArrowUp');
  check('↑ again recalls the tag\'s earlier question',(await tagValue())==='TAG_FIRST');
  await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown');
  check('↓ past the tag\'s newest question restores the empty draft',(await tagValue())==='');
  const tagWalk=[];
  for(let index=0;index<3;index++){await page.keyboard.press('ArrowUp');tagWalk.push(await tagValue());}
  check('the tag history never contains the main conversation\'s texts',tagWalk.every(value=>value==='TAG_FIRST'||value==='TAG_SECOND')&&tagWalk[0]==='TAG_SECOND',{tagWalk});
  await page.screenshot({path:path.join(out,'tag-recalled.png')});report.shots.push('tag-recalled.png');
  await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown');
  await chat.focus('#composer');await chat.keyboard.press('ArrowUp');
  check('the main history never contains the tag\'s questions',(await composerValue())==='MAIN_SECOND',{value:await composerValue()});
  await chat.keyboard.press('ArrowDown');
  check('recalling in either window sent nothing extra',asked.length===5,{asked});
  check('no renderer error was raised',(report.errors||[]).length===0,report.errors);

  // ---- Restart: the separation is stored, not remembered -------------------
  const firstExit=exited;
  await shell.evaluate(()=>window.nozeli.invoke('session.requestClose',{}));
  report.exitBeforeRestart=await Promise.race([firstExit,pause(30000).then(()=>null)]);
  assert.deepEqual(report.exitBeforeRestart,{code:0,signal:null},'clean app exit before the restart');
  shell=await launch();
  await openProject(shell);
  chat=await openChat(shell);
  watchErrors(chat);
  await stage('restored-composer',async()=>{
    await composerEnabled(chat);
    await chat.waitForFunction(()=>{const text=document.body.innerText;return text.includes('MAIN_FIRST')&&text.includes('TAG_SECOND');},{timeout:60000});
  });
  await chat.focus('#composer');await chat.keyboard.press('ArrowUp');
  check('after the restart the main composer still recalls its newest text',(await composerValue())==='MAIN_SECOND');
  const restartedWalk=[];
  for(let index=0;index<4;index++){await chat.keyboard.press('ArrowUp');restartedWalk.push(await composerValue());}
  check('after the restart the main history still leaves out the tag\'s questions',restartedWalk.every(value=>value==='MAIN_FIRST'||value==='MAIN_SECOND'),{restartedWalk});
  await chat.screenshot({path:path.join(out,'main-recalled-after-restart.png')});report.shots.push('main-recalled-after-restart.png');
  for(let index=0;index<5;index++)await chat.keyboard.press('ArrowDown');
  const restored=await openNotes(shell);
  watchErrors(restored);
  await stage('reopen-tag',async()=>{
    // A saved discussion reopens through its own marker in the document.
    const marker='#text-host .note-anchor[data-annotation="'+tagId+'"] .note-index';
    await restored.waitForSelector(marker,{visible:true,timeout:30000});
    await restored.click(marker);
    await restored.waitForSelector(tagWindow+' .tag-editor',{visible:true,timeout:20000});
  });
  await restored.focus(tagWindow+' .tag-editor');await restored.keyboard.press('ArrowUp');
  check('after the restart the tag recalls its own saved question',(await restored.$eval(tagWindow+' .tag-editor',node=>node.value))==='TAG_SECOND');
  await restored.keyboard.press('ArrowUp');await restored.keyboard.press('ArrowUp');
  check('after the restart the tag history still leaves out the main conversation\'s texts',(await restored.$eval(tagWindow+' .tag-editor',node=>node.value))==='TAG_FIRST');
  await restored.screenshot({path:path.join(out,'tag-recalled-after-restart.png')});report.shots.push('tag-recalled-after-restart.png');
  check('the restart sent nothing',asked.length===5,{asked});
  check('no renderer error was raised after the restart',(report.errors||[]).length===0,report.errors);
  const lastExit=exited;
  await shell.evaluate(()=>window.nozeli.invoke('session.requestClose',{}));
  report.exit=await Promise.race([lastExit,pause(30000).then(()=>null)]);
  assert.deepEqual(report.exit,{code:0,signal:null},'clean app exit');
  report.ok=report.checks.every(item=>item.ok);
}catch(error){report.error=error.stack;process.exitCode=1;}
finally{
  report.asked=asked.map(text=>String(text).slice(0,200));
  await fs.writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));
  await browser?.close().catch(()=>{});
  if(child&&child.exitCode===null){child.kill('SIGKILL');await exited?.catch(()=>{});}
  await provider.close?.().catch(()=>{});
  console.log(JSON.stringify({ok:report.ok,out,checks:report.checks.map(item=>({name:item.name,ok:item.ok})),error:report.error?report.error.split('\n').slice(0,2).join(' | '):undefined,stage:report.stage},null,1));
  if(!report.ok)process.exitCode=1;
}
