// Current native-content reading journey. Real files, physical selection,
// immutable annotation material and recoverable unsaved text; no model calls.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import {DesktopHost} from '../src/main/host.mjs';
import {contentToolForPage} from './native-content-tools.fixture.mjs';
import {prepareReading, waitForDesktopPage, waitForDocumentPage} from './reading-setup.fixture.mjs';
import {activateReadingProject, checkReadingWindow, readingLaunch, waitForReadingViewport, windows, windowsReadingEnv} from './native-reading.fixture.mjs';
import {quitMacTest} from './macos-quit.fixture.mjs';
const mac=process.platform==='darwin';

const root=path.resolve(import.meta.dirname,'..'),out=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'nozeli-reading-native-'));
const configRoot=path.join(out,'.Nozeli'),profile=path.join(configRoot,'desktop'),project=path.join(out,'project');
const ozone=process.platform==='linux'?(process.env.NOZELI_OZONE||(process.env.DISPLAY?'x11':process.env.WAYLAND_DISPLAY?'wayland':'headless')):'';
const {executable,args}=readingLaunch(root,{ozone,inspectMac:true});
await fs.mkdir(project);
const original='# Reading lifecycle\n\nA physical selection 中文🧭é keeps this local note anchored.\n\nSecond paragraph stays readable.\n';
await fs.writeFile(path.join(project,'reading.md'),original);await fs.writeFile(path.join(project,'edit.txt'),'Original editable text.\n');
const code = Array.from({length:180},(_,i)=>`const value${i} = ${i};`).join('\n');
await fs.writeFile(path.join(project,'sample.js'),code);
const checks=[],errors=[];let child,browser,shell,page,exited,log='',stage='',projectId;
const seen=new WeakSet();
function watch(target){
 if(!seen.has(target))target.on('pageerror',error=>errors.push(error.message));
 seen.add(target);
}
async function invoke(op,payload={},target=shell){const response=await target.evaluate(({op,payload})=>nozeli.invoke(op,payload),{op,payload});assert.equal(response.ok,true,op+': '+JSON.stringify(response));return response.value;}
async function launch(){
 const port=await new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});});
 const env=windows?windowsReadingEnv(configRoot):{...process.env};
 if(!windows){
  for(const key of Object.keys(env))if(key!=='XAUTHORITY'&&(/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)/.test(key)||/AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY/i.test(key)||['NODE_OPTIONS','ELECTRON_RUN_AS_NODE'].includes(key)))delete env[key];
  Object.assign(env,{NOZELI_TEST_INSTANCE:'1',NOZELI_CONFIG_ROOT:configRoot,NOZELI_USER_DATA:profile,NOZELI_HIDDEN:'0',NOZELI_OZONE:ozone});
 }
 Object.assign(env,{NOZELI_DEBUG_PORT:String(port),NOZELI_SHOT_DIR:out});
 if(!projectId)env.NOZELI_TEST_PICK=project;
 if(mac)log='';
 child=spawn(executable,args,{cwd:root,env,stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>log+=chunk);
 exited=once(child,'exit');
 const startup=Promise.race([exited,delay(30000,null,{ref:false})]).then(result=>{
  throw Error((result?`Electron exited during startup: ${result}`:'Timed out: CDP')+'\n'+log);
 });
 while(!browser){
  browser=await Promise.race([startup,puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:null}).catch(()=>null)]);
  if(!browser)await delay(80);
 }
 shell=await waitForDesktopPage(browser);
 for(const target of await browser.pages())watch(target);
 await prepareReading(shell);
 await invoke('session.resize',{width:1440,height:900});
 if(windows)await shell.waitForFunction(()=>innerWidth===1440&&innerHeight===900&&!document.querySelector('#app.narrow-layout'));
 await checkReadingWindow(shell);
 projectId=await activateReadingProject(shell,projectId?`#recent button[data-project-id="${projectId}"]`:'#pick-project',project,projectId);
 assert.equal((await invoke('config.status')).initialized,false);
}
async function close(draft){
 if(windows&&draft){
  // One real Input.insertText event, not dozens of round trips. Capture the
  // dirty editor and request normal close in the same renderer turn, before
  // the debounce. Do not disable autosave or race an unfinished Ctrl+S.
  await page.keyboard.sendCharacter(draft.suffix);
  const {text,state,receipt}=await page.evaluate(async()=>{
   const text=window.__nozeliInput.text(),state=document.querySelector('#save-status').dataset.state;
   const receipt=await window.nozeli.invoke('session.requestClose',{});
   return {text,state,receipt};
  });
  assert.equal(text,draft.expected);
  assert.equal(state,'dirty');
  assert(receipt.ok&&receipt.value.closing,JSON.stringify(receipt));
 }else{
  if(draft){
   await page.keyboard.type(draft.suffix);
   await page.waitForFunction(text=>window.__nozeliInput.text()===text,{},draft.expected);
  }
  if(mac)await quitMacTest(child,log);else await invoke('session.requestClose');
 }
 assert.deepEqual(await Promise.race([exited,delay(15000,null,{ref:false})]),[0,null],'Normal window exit');
 assert.deepEqual(errors,[]);
 await browser.disconnect();browser=null;
}
async function open(rel){
 await shell.click(`#file-tree button[data-path="${rel}"]`);
 page=await waitForDocumentPage(browser,projectId,rel);
 watch(page);
 if(windows)await waitForReadingViewport(shell,page,rel);
 await page.bringToFront();
}
try{
 stage='choose project and native Markdown content';await launch();await open('reading.md');
 await page.waitForSelector('#text-preview h1',{visible:true});assert.equal(await page.$eval('#text-preview h1',node=>node.textContent.trim()),'Reading lifecycle');checks.push('native Markdown reading without initializing any provider');
 stage='physical Unicode selection and local annotation';
 const points=await page.evaluate(async()=>{
   const p=[...document.querySelectorAll('#text-preview p')].find(node=>node.textContent.startsWith('A physical'));
   await document.fonts.ready;
   p.scrollIntoView({block:'center',behavior:'instant'});
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
   const walker=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);
   let node;while((node=walker.nextNode())&&!node.textContent.includes('physical selection')){}
   if(!node)throw Error('Selection text not rendered');
   const start=node.textContent.indexOf('physical selection');
   // Hit-test integer CSS pixels instead of rounding fractional glyph edges.
   function point(offset){
     const range=document.createRange();range.setStart(node,offset);range.collapse(true);
     const box=range.getBoundingClientRect(),y=Math.round(box.top+box.height/2);
     for(const delta of [0,1,-1,2,-2]){
       const x=Math.round(box.left)+delta,hit=document.caretPositionFromPoint(x,y);
       if(hit?.offsetNode===node&&hit.offset===offset)return {x,y};
     }
     throw Error(`No rendered caret at ${offset} (${box.left},${y})`);
   }
   return {from:point(start),to:point(start+'physical selection'.length)};
 });
 await page.mouse.move(points.from.x,points.from.y);await page.mouse.down();await page.mouse.move(points.to.x,points.to.y,{steps:12});await page.mouse.up();await page.waitForSelector('#selection-menu:not([hidden])',{visible:true});
 const quote='physical selection 中文🧭é',initial=await page.evaluate(()=>getSelection().toString());assert(initial.length>0&&quote.startsWith(initial),JSON.stringify({initial,points}));
 await page.keyboard.down('Shift');for(let count=0;count<quote.length&&await page.evaluate(()=>getSelection().toString())!==quote;count++){await page.keyboard.press('ArrowRight');assert(quote.startsWith(await page.evaluate(()=>getSelection().toString())));}await page.keyboard.up('Shift');assert.equal(await page.evaluate(()=>getSelection().toString()),quote);
 await page.click('#selection-note');await page.waitForSelector('#note-form:not([hidden])',{visible:true});await page.type('#note-input','Current anchored local note');await page.click('#add-note');await page.waitForFunction(()=>[...document.querySelectorAll('.tag-note-body')].some(node=>node.checkVisibility()&&node.textContent==='Current anchored local note'));
 const annotations=(await invoke('annotation.list',{projectId,relPath:'reading.md'},page)).annotations,note=annotations.find(row=>row.note==='Current anchored local note');assert(note);
 assert.deepEqual(note.anchor,{start:original.indexOf(quote),end:original.indexOf(quote)+quote.length,quote});assert.equal(note.relPath,'reading.md');
 const inspector=new DesktopHost(profile);try{assert.equal((await inspector.storage.readObject(projectId,note.materialDigest)).toString(),original);}finally{await inspector.storage.db.close();}
 assert.equal(await fs.readFile(path.join(project,'reading.md'),'utf8'),original);assert.equal((await invoke('managed.status',{projectId})).state?.jobs?.length??0,0);checks.push('physical Shift+Arrow Unicode anchor and original immutable material save locally without dispatch');
 stage='return to rendered Markdown and reopen through the annotation directory';
 const card=`.local-window[data-annotation="${note.id}"]`;
 await page.locator(`${card} [data-tag-more]`).click();
 await page.locator('#tag-card-menu [data-command="annotation-return"]').click();
 await page.waitForSelector(card,{hidden:true});
 await page.waitForFunction(id=>document.activeElement?.closest('.markdown-annotations [data-annotation]')?.dataset.annotation===id,{},note.id);
 await contentToolForPage(page,['annotations','annotation-open:'+note.id]);
 await page.waitForSelector(`${card} .tag-note-body`,{visible:true});
 assert.equal(await page.$eval(`${card} .tag-note-body`,node=>node.textContent),note.note);
 checks.push('return to rendered Markdown and reopen the same local note from the document menu');
 stage='Monaco annotation navigation leaves the distant caret in place';
 await open('sample.js');
 await page.locator('#text-host .monaco-editor .view-line').click();
 const ctrl=async key=>{
   const modifier=mac?'Meta':'Control';
   const target=mac?({Home:'ArrowUp',End:'ArrowDown'}[key]??key):key;
   await page.keyboard.down(modifier);
   try{await page.keyboard.press(target);}finally{await page.keyboard.up(modifier);}
 };
 await ctrl('Home');
 await page.keyboard.down('Shift');if(mac)await ctrl('ArrowRight');else await page.keyboard.press('End');await page.keyboard.up('Shift');
 await page.locator('#selection-note').click();
 await page.locator('#note-input').fill('First declaration');
 await page.locator('#add-note').click();
 const jsCard='.local-window.tag-note:not([hidden])';
 await page.waitForSelector(`${jsCard} .tag-note-body`,{visible:true});
 const jsId=await page.$eval(jsCard,n=>n.dataset.annotation);
 await page.locator(`${jsCard} [data-local-window-hide]`).click();
 await page.waitForSelector(jsCard,{hidden:true});
 await page.locator('#text-host .monaco-editor .view-line').click();
 await ctrl('Home');
 await page.keyboard.press('Enter');
 await page.waitForFunction(text=>window.__nozeliInput.text()==='\n'+text,{},code);
 await ctrl('End');
 await page.waitForFunction(n=>window.__nozeliInput.selection().head===n,{},code.length+1);
 await contentToolForPage(page,['annotations','annotation-open:'+jsId]);
 await page.waitForSelector(`${jsCard} .tag-note-body`,{visible:true});
 assert.equal(await page.$eval(`${jsCard} .tag-note-body`,n=>n.textContent),'First declaration');
 assert.equal(await page.evaluate(()=>window.__nozeliInput.selection().head),code.length+1);
 const position=await page.evaluate(()=>{
   const marker=document.querySelector('#text-host .note-index').getBoundingClientRect();
   const line=[...document.querySelectorAll('#text-host .view-line')].find(n=>n.textContent.includes('value0')).getBoundingClientRect();
   return {visible:marker.top>0&&marker.bottom<innerHeight&&marker.width>0,aligned:marker.bottom>line.top&&marker.top<line.bottom};
 });
 assert.deepEqual(position,{visible:true,aligned:true});
 await page.locator(`${jsCard} [data-local-window-hide]`).click();
 await page.waitForSelector(jsCard,{hidden:true});
 await page.locator('#text-host .monaco-editor .view-line').click();
 await ctrl('z');
 // A slow annotation journey can autosave the inserted newline. Let undo's
 // real save settle too before inspecting bytes or switching documents.
 await page.waitForFunction(text=>window.__nozeliInput.text()===text&&document.querySelector('#save-status').dataset.state==='saved',{},code);
 assert.equal(await fs.readFile(path.join(project,'sample.js'),'utf8'),code);
 assert.equal((await invoke('managed.status',{projectId})).state.jobs.length,0);
 checks.push('code annotation follows an inserted line without moving the last-line caret; undo retains source bytes');
 stage='native source edit and explicit save';
 const editPath=path.join(project,'edit.txt'),saved='Original editable text.\nSaved current UI edit.';
 await open('edit.txt');
 await page.waitForSelector('#text-host .cm-content',{visible:true});
 await page.click('#text-host .cm-content');await ctrl('End');
 await page.keyboard.type('Saved current UI edit.');await ctrl('s');
 await page.waitForFunction(text=>window.__nozeliInput.text()===text&&document.querySelector('#save-status').dataset.state==='saved',{},saved);
 assert.equal(await fs.readFile(editPath,'utf8'),saved);
 checks.push('real native editor typing and explicit save write source');
 stage='unsaved text recovery and normal restart';
 await page.bringToFront();await page.evaluate(()=>window.__nozeliInput.focus());
 await page.waitForFunction(()=>document.hasFocus()&&document.activeElement?.closest('#text-host .cm-editor'));
 await ctrl('End');
 const suffix='Unsent local reading draft',unsaved=saved+suffix;
 await close({suffix,expected:unsaved});
 assert.equal(await fs.readFile(editPath,'utf8'),saved,'close must retain the draft without saving it');
 await launch();
 let retained,cursor=null;
 do{
  const recovery=await invoke('workspace.recovery.list',{cursor});
  retained=recovery.entries.find(row=>row.project.id===projectId&&row.value.relPath==='edit.txt');
  cursor=recovery.nextCursor;
 }while(!retained&&cursor);
 assert(retained,'unsaved text summary retained');
 const detail=await invoke('workspace.recovery.detail',{projectId,id:retained.id,revision:retained.revision,version:retained.version});
 assert.equal(detail.value.documentStatus.dirty,true);
 assert.equal(detail.value.baselineText,saved);
 assert.equal(detail.value.candidate.text,unsaved,'exact unsaved bytes retained for explicit recovery');
 await open('edit.txt');
 await page.waitForFunction(()=>window.__nozeliInput?.text?.().includes('Saved current UI edit.'));
 assert.equal(await fs.readFile(editPath,'utf8'),saved);
 checks.push('normal close retains exact unsaved text in the recovery ledger; reopening never silently writes it over source');
 stage='reopen original annotation';await open('reading.md');await page.waitForFunction(()=>[...document.querySelectorAll('.tag-note-body')].some(node=>node.checkVisibility()&&node.textContent==='Current anchored local note'));const restored=(await invoke('annotation.list',{projectId,relPath:'reading.md'},page)).annotations.find(row=>row.id===note.id);assert.deepEqual(restored.anchor,note.anchor);assert.equal(restored.materialDigest,note.materialDigest);assert.equal(await fs.readFile(path.join(project,'reading.md'),'utf8'),original);checks.push('annotation anchor and frozen source version survive complete process restart');
 await page.screenshot({path:path.join(out,'reading-current.png')});assert.deepEqual(errors,[]);await close();await fs.writeFile(path.join(out,'report.json'),JSON.stringify({ok:true,checks,errors,out},null,2));console.log(JSON.stringify({ok:true,checks,out},null,2));
}catch(error){await Promise.race([page?.screenshot({path:path.join(out,'failure.png')}).catch(()=>{}),delay(2000,null,{ref:false})]);await fs.writeFile(path.join(out,'report.json'),JSON.stringify({ok:false,stage,error:error.stack,checks,errors,out},null,2));console.error(out,stage,error,errors);throw error;}
finally{await fs.writeFile(path.join(out,'main.log'),log);await browser?.disconnect();if(child?.exitCode===null&&!child.signalCode&&child.pid){child.kill('SIGTERM');await Promise.race([exited,delay(3000,null,{ref:false})]);if(child.exitCode===null&&!child.signalCode)child.kill('SIGKILL');}}
