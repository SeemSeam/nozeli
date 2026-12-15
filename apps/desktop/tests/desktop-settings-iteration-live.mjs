import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import puppeteer from 'puppeteer-core';
import {prepareFrozenWorkflow} from './desktop-frozen-workflow.fixture.mjs';
import {observeResponses} from './response-observer.fixture.mjs';
import {documentLayoutAction} from './native-content-tools.fixture.mjs';
const root=path.resolve(import.meta.dirname,'..'),out=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-settings-iteration-'));
const report={out,checks:[],errors:[],screenshots:[],scope:'Visible production Electron, isolated synthetic projects and real host/files. No model requests.'};
const lock=path.join(os.tmpdir(),'nozeli-ui-design-live.lock');await fs.mkdir(lock);
let child,browser,shell,exit,observer,log='';const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label){const end=Date.now()+45000;do{if(child?.exitCode!==null&&child?.exitCode!==undefined)throw Error('Exited '+log);const value=await fn();if(value)return value;await pause(80);}while(Date.now()<end);throw Error('Timeout '+label);}
async function call(page,op,payload={}){const result=await page.evaluate((op,payload)=>nozeli.invoke(op,payload),op,payload);assert(result.ok,op+JSON.stringify(result.error));return result.value;}
async function scoped(test){return until(async()=>{for(const page of await browser.pages()){const scope=await page.evaluate(()=>window.__workspaceScope).catch(()=>null);if(scope&&test(scope)&&await page.evaluate(()=>window.__nozeliReady))return {page,scope};}},'surface');}
async function tab(id){
 const landing={'settings-project-confirmations':'settings-project-reading','settings-project-workspace':'settings-project-reading','settings-reading-display':'settings-appearance'}[id];
 if(landing)await shell.locator('[data-settings-section="'+landing+'"]').click();
 await shell.locator('[data-settings-section="'+id+'"]').click();await shell.waitForSelector('#'+id+':not([hidden])');
}
async function shot(label){await shell.screenshot({path:path.join(out,label+'.png')});report.screenshots.push(label+'.png');}
try{
 const fixture=await prepareFrozenWorkflow(out);await fs.writeFile(path.join(fixture.project,'main.tex'),'\\documentclass{article}\n\\begin{document}Settings fixture\\end{document}\n');
 for(const {id} of [fixture.a,fixture.b]){
  const registered=await fixture.storage.requireRegistered(id);
  registered.semanticInitializationEligible=false;
  await fixture.storage.db.request(fixture.storage.catalog,'put',{collection:'instances',id,value:registered});
 }
 await fixture.storage.db.close();
 const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
 const inspectPort=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
 const env={...process.env};for(const k of Object.keys(env))if(k!=='XAUTHORITY'&&(/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)/.test(k)||/AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY/i.test(k)))delete env[k];
 Object.assign(env,{NOZELI_TEST_INSTANCE:'1',NOZELI_SHOT_DIR:out,NOZELI_CONFIG_ROOT:fixture.configRoot,NOZELI_USER_DATA:fixture.profile,NOZELI_DEBUG_PORT:String(port),NOZELI_HIDDEN:'0'});
 const ozone='--ozone-platform='+(process.env.NOZELI_OZONE||'wayland');
 child=spawn(process.env.NOZELI_TEST_BINARY||createRequire(import.meta.url)('electron'),[...(process.env.NOZELI_TEST_BINARY?[]:[path.join(root,'src/main/main.cjs')]),ozone,'--inspect='+inspectPort],{cwd:os.tmpdir(),env,stdio:['ignore','pipe','pipe']});exit=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));for(const stream of [child.stdout,child.stderr])stream.on('data',b=>log+=b);
 await until(async()=>{try{browser=await puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:null});return true;}catch{return false;}},'endpoint');shell=(await scoped(s=>s.role==='shell')).page;shell.on('pageerror',error=>report.errors.push(error.stack));
 observer=await observeResponses(inspectPort);
 if(await shell.$eval('#configuration-setup',n=>n.open))await shell.click('#configuration-cancel');
 await call(shell,'session.resize',{width:1440,height:1000});await shell.waitForFunction(()=>innerWidth===1440&&innerHeight===1000);
 await shell.click('#open-settings');assert.equal(await shell.$eval('[data-settings-section][aria-current="page"]',n=>n.dataset.settingsSection),'settings-appearance');await tab('settings-project-reading');await shell.waitForFunction(()=>!document.querySelector('#settings-project-reading').innerText.includes('正在读取'));assert(!(await shell.$eval('#settings-project-reading',n=>n.innerText)).includes('Cannot read'));await shell.click('#settings-close');report.checks.push('Default appearance category; empty project state does not break reading settings');
 await shell.click('#open-help');await shell.waitForSelector('#help-dialog[open]');
 await shell.keyboard.press('Escape');await shell.waitForFunction(()=>document.activeElement.id==='open-help'&&!document.querySelector('#help-dialog').open);
 await shell.click('#open-help');await shell.click('#help-open-demo');await shell.waitForSelector('#demo-library[open]');
 await shell.keyboard.press('Escape');await shell.waitForFunction(()=>document.activeElement.id==='open-help'&&!document.querySelector('#demo-library').open);
 await shell.click('#open-help');
 await shell.click('#help-dialog summary');await shot('help');
 await shell.click('#help-shortcuts');await shell.waitForSelector('#settings-general',{visible:true});
 assert.equal(await shell.$eval('#help-dialog',node=>node.open),false);
 await shot('shortcuts');await tab('settings-update');await shot('version-update');
 assert.equal(await shell.$eval('.settings-subnav',node=>node.hidden),true);
 await shell.click('#settings-close');
 await call(shell,'session.resize',{width:450,height:800});await shell.waitForFunction(()=>innerWidth===450);
 await shell.click('#open-settings');await shell.waitForSelector('#settings-update',{visible:true});
 const fits=node=>node.scrollWidth<=node.clientWidth+1;
 assert(await shell.$eval('.settings-content',fits));await shot('version-narrow');await shell.click('#settings-close');
 await shell.click('#open-help');assert(await shell.$eval('.help-body',fits));await shot('help-narrow');await shell.click('#help-close');
 await call(shell,'session.resize',{width:1440,height:1000});await shell.waitForFunction(()=>innerWidth===1440);
 report.checks.push('Standalone help opens shortcuts and update is a direct category');
 await shell.click('[data-project-id="'+fixture.a.id+'"]');await until(async()=>(await call(shell,'workspace.bootstrap')).projectId===fixture.a.id,'A project');
 await shell.locator('#file-tree [data-path="reading.txt"]').click();const doc=await scoped(s=>s.kind==='document'&&s.relPath==='reading.txt');await doc.page.waitForSelector('#text-host .cm-content');
 doc.page.on('pageerror',error=>report.errors.push(error.stack));
 for(const section of ['settings-appearance','settings-general','settings-reading-display','settings-provider','settings-models','settings-initialization','settings-agents','settings-recovery','settings-update','settings-project-reading','settings-project-workspace','settings-project-tex','settings-project-confirmations','settings-project-agents']){
  await doc.page.evaluate(detail=>window.dispatchEvent(new CustomEvent('nozeli-open-settings',{detail})),section);
  await shell.waitForFunction(id=>document.querySelector('#settings-dialog').open&&document.querySelector('.settings-content > section:not([hidden])')?.id===id,{},section);
  assert.deepEqual(await shell.$$eval('.settings-content > section:not([hidden])',nodes=>nodes.map(node=>node.id)),[section]);
 }
 await shell.click('#settings-close');report.checks.push('Content surface routes each settings page to the shell without merging sections');
 const selectText=async action=>{
  const page=doc.page;
  await page.click('#text-host .cm-content');await page.keyboard.down('Control');await page.keyboard.press('Home');await page.keyboard.up('Control');
  await page.keyboard.down('Shift');for(let i=0;i<12;i++)await page.keyboard.press('ArrowRight');await page.keyboard.up('Shift');
  await page.locator('#selection-'+action).click();
 };
 const createNote=async()=>{
  await selectText('note');await doc.page.type('#note-input','Confirmation authority fixture');await doc.page.click('#add-note');
  await doc.page.waitForSelector('.local-window.tag-note [data-tag-more]',{visible:true});
 };
 const requestRemoval=async kind=>{
  await doc.page.locator(`.local-window.tag-${kind} [data-tag-more]`).click();
  await doc.page.locator('.nozeli-context-menu:not([hidden]) [data-command="card-remove"]').click();
  await doc.page.waitForSelector('#action-confirmation[open]');
 };
 const restoreConfirmations=async()=>{
  await shell.click('#open-settings');await tab('settings-project-confirmations');
  await shell.locator('#settings-project-confirmations button').click();
  await shell.waitForFunction(()=>document.querySelector('#settings-project-confirmations [role="status"]').textContent.includes('已恢复并保存'));
  await shell.click('#settings-close');
 };
 await createNote();await requestRemoval('note');await doc.page.click('#action-confirmation-skip');await doc.page.click('#action-confirmation-accept');
 await until(async()=>(await call(shell,'state.read',{projectId:fixture.a.id})).state.workspace.confirmationSkips?.deleteNote===true,'project skip authority');
 await doc.page.waitForSelector('.local-window.tag-note',{hidden:true});
 await createNote();await restoreConfirmations();await requestRemoval('note');await doc.page.click('#action-confirmation-cancel');
 await doc.page.reload();await doc.page.waitForFunction(()=>window.__nozeliReady);await requestRemoval('note');await doc.page.click('#action-confirmation-cancel');
 report.checks.push('Restored delete confirmation applies to same WCV and survives renderer rebuild');
 await doc.page.locator('.local-window.tag-note [data-local-window-hide]').click();
 await doc.page.waitForSelector('.local-window.tag-note',{hidden:true});
 const discussionEditor='.local-window.tag-discuss .tag-editor';
 const createDiscussion=async()=>{
  report.step='select discussion text';await selectText('discuss');
  report.step='type unsent draft';await doc.page.waitForSelector(discussionEditor,{visible:true});await doc.page.type(discussionEditor,'unsent confirmation fixture');
  report.step='remove discussion';
 };
 await createDiscussion();await requestRemoval('discuss');
 assert.equal(await doc.page.$eval('#action-confirmation-skip',n=>n.getClientRects().length),0,'unsent text cannot be opted out of confirmation');
 await doc.page.click('#action-confirmation-accept');await doc.page.waitForSelector(discussionEditor,{hidden:true});
 await createDiscussion();await restoreConfirmations();await requestRemoval('discuss');await doc.page.click('#action-confirmation-cancel');
 assert.equal(await doc.page.$eval(discussionEditor,n=>n.value),'unsent confirmation fixture');report.checks.push('Restoring tag removal confirmation protects unsent discussion draft');
 await shell.click('#open-settings');await tab('settings-project-reading');await shell.waitForSelector('[data-project-reading="fontSize"]');await shell.select('[data-project-reading="fontSize"]','18');await until(async()=>(await call(shell,'state.read',{projectId:fixture.a.id})).state.workspace.fontSize===18,'font saved');await doc.page.waitForFunction(()=>getComputedStyle(document.querySelector('#app')).getPropertyValue('--reader-font').includes('18'));
 await shell.select('[data-project-reading="conversationFontSize"]','19');await shell.select('[data-project-reading="readingWidth"]','100');await until(async()=>(await call(shell,'state.read',{projectId:fixture.a.id})).state.workspace.readingWidth===100,'width saved');assert.equal(await shell.$eval('#settings-project-name',n=>n.textContent),fixture.a.name);await shot('project-reading-wide');report.checks.push('Project reading controls persist original keys and update real document font');
 await shell.click('#settings-close');
 await documentLayoutAction(shell,doc.page,'float');
 const floating=await scoped(s=>s.role==='detached'&&s.projectId===fixture.a.id);
 await until(async()=>(await call(doc.page,'workspace.bootstrap')).windowId===floating.scope.windowId,'document detached');
 await shell.click('#open-settings');await tab('settings-project-reading');
 for(const size of ['17','18']){
  await shell.select('[data-project-reading="fontSize"]',size);
  await doc.page.waitForFunction(size=>getComputedStyle(document.querySelector('#app')).getPropertyValue('--reader-font')===size+'px',{},size);
 }
 await shell.click('#settings-close');
 await documentLayoutAction(floating.page,doc.page,'dock');
 await until(async()=>(await call(shell,'workspace.windows.list',{projectId:fixture.a.id})).find(w=>w.id==='main')?.surfaces.some(s=>s.viewId===doc.scope.viewId&&s.visible),'docked document');
 assert.equal(await doc.page.$eval('#app',node=>getComputedStyle(node).getPropertyValue('--reader-font')),'18px');
 await shell.click('#open-settings');
 report.checks.push('Reading preference updates the same live detached document and survives docking');
 await tab('settings-reading-display');await shell.waitForSelector('[data-authorship-visible]');await until(async()=>!(await shell.$eval('[data-authorship-visible]',n=>n.disabled)),'authorship ready');await shell.click('[data-authorship-visible]');const visible=await shell.$eval('[data-authorship-visible]',n=>n.checked);await until(async()=>(await call(shell,'view.authorship')).visible===visible,'authorship saved');report.checks.push('Global authorship preference saved from settings');
 await tab('settings-project-workspace');await shell.waitForSelector('#settings-project-workspace input');await shell.type('#settings-project-workspace input','Settings layout');await shell.click('#settings-project-workspace button');await until(async()=>(await call(shell,'workspace.layouts.list',{projectId:fixture.a.id})).layouts.some(n=>n.name==='Settings layout'),'layout saved');await shell.waitForSelector('#settings-project-workspace .settings-card');await shell.click('#settings-project-workspace .settings-card button');report.checks.push('Named layout save and real host load preserve document');
 await shell.waitForSelector('[data-layout-commit]:not(:disabled)');
 await shell.type('#settings-project-workspace input','Other draft');await shell.type('[data-layout-rename]','Renamed settings layout');await shell.click('[data-layout-commit]');await until(async()=>(await call(shell,'workspace.layouts.list',{projectId:fixture.a.id})).layouts.some(n=>n.name==='Renamed settings layout'),'layout renamed');await shell.waitForFunction(()=>document.querySelector('#settings-project-workspace .settings-card strong')?.textContent==='Renamed settings layout');await shell.click('[data-layout-delete]');await until(async()=>(await call(shell,'workspace.layouts.list',{projectId:fixture.a.id})).layouts.length===0,'layout deleted');await shell.waitForSelector('[data-layout-discard]:not(:disabled)');assert.equal(await shell.$eval('#settings-project-workspace input',n=>n.value),'Other draft');await shell.click('[data-layout-discard]');report.checks.push('Inline rename and delete preserve independent layout input');
await tab('settings-project-tex');await shell.waitForSelector('#settings-project-tex select');await shell.select('#settings-project-tex select','main.tex');assert.equal(await shell.$('#settings-project-tex input'),null);await shell.click('#settings-project-tex button');await until(async()=>(await call(shell,'tex.inspect',{projectId:fixture.a.id})).configuredRoot==='main.tex','tex saved');assert.equal((await call(shell,'tex.inspect',{projectId:fixture.a.id})).config.automatic,false);report.checks.push('Manual TeX configuration stored without automatic option or build');
 await tab('settings-project-confirmations');await shell.waitForSelector('#settings-project-confirmations button');await shell.click('#settings-project-confirmations button');await shell.waitForFunction(()=>document.querySelector('#settings-project-confirmations [role="status"]').textContent.includes('已恢复并保存'));report.checks.push('Confirmation restoration awaits real workspace save');
 await tab('settings-agents');await shell.waitForFunction(()=>!document.querySelector('[data-agent-limits-save]').disabled);await shell.$eval('[data-agent-global-limit]',n=>{n.focus();n.value='12';n.dispatchEvent(new Event('input',{bubbles:true}));});await tab('settings-appearance');await tab('settings-agents');assert.equal(await shell.$eval('[data-agent-global-limit]',n=>n.value),'12');report.checks.push('Unsaved resource input survives category changes without submitting');
 await tab('settings-update');assert.equal(await shell.evaluate(async()=>(await window.__nozeliUpdateState()).dirty),true);await shell.click('#settings-update [data-update-back]');await shell.waitForFunction(()=>document.activeElement===document.querySelector('[data-agent-global-limit]'));await shell.click('#settings-close');assert.equal(await shell.evaluate(async()=>(await window.__nozeliUpdateState()).dirty),true);assert.notEqual((await call(shell,'settings.agents.status',{projectId:fixture.a.id})).globalLimit,12);await shell.click('#open-settings');assert.equal(await shell.$eval('[data-agent-global-limit]',n=>n.value),'12');report.checks.push('Dirty quota blocks idle update even when closed and returns from update without saving');
 await observer.hold('settings.agents.save');await shell.click('[data-agent-limits-save]');await until(()=>observer.held('settings.agents.save'),'held quota reply');await shell.focus('[data-agent-global-limit]');await shell.keyboard.down('Control');await shell.keyboard.press('A');await shell.keyboard.up('Control');await shell.keyboard.type('13');await observer.release('settings.agents.save');await shell.waitForFunction(()=>!document.querySelector('[data-agent-limits-save]').disabled);assert.equal(await shell.$eval('[data-agent-global-limit]',n=>n.value),'13');report.checks.push('Real host delayed quota reply preserves subsequent valid keyboard input');
 await observer.hold('settings.agents.save');await shell.click('[data-agent-limits-save]');await until(()=>observer.held('settings.agents.save'),'held cross-project quota');await shell.click('#settings-close');await shell.click('[data-project-id="'+fixture.b.id+'"]');await until(async()=>(await call(shell,'workspace.bootstrap')).projectId===fixture.b.id,'quota B');await shell.click('#open-settings');await tab('settings-agents');await observer.release('settings.agents.save');await shell.waitForFunction(()=>!document.querySelector('[data-agent-limits-save]').disabled);assert.equal(await shell.$eval('[data-agent-project-limit]',n=>Number(n.value)),(await call(shell,'settings.agents.status',{projectId:fixture.b.id})).projectLimit);await shell.click('#settings-close');await shell.click('[data-project-id="'+fixture.a.id+'"]');await until(async()=>(await call(shell,'workspace.bootstrap')).projectId===fixture.a.id,'quota return A');await shell.click('#open-settings');report.checks.push('Quota settlement refreshes current project instead of leaving stale disabled A state');
 await tab('settings-project-workspace');await shell.waitForSelector('#settings-project-workspace input');await shell.type('#settings-project-workspace input','Submitted layout');await observer.hold('workspace.layouts.save');await shell.click('#settings-project-workspace button');await until(()=>observer.held('workspace.layouts.save'),'same-page layout held');await shell.focus('#settings-project-workspace input');await shell.keyboard.down('Control');await shell.keyboard.press('A');await shell.keyboard.up('Control');await shell.keyboard.type('Next unsaved layout');await observer.release('workspace.layouts.save');await pause(150);assert.equal(await shell.$eval('#settings-project-workspace input',n=>n.value),'Next unsaved layout');report.checks.push('Layout settlement preserves edits made on the submitting page');
 await shell.click('[data-layout-discard]');
 await tab('settings-project-workspace');await shell.waitForSelector('#settings-project-workspace input');await shell.type('#settings-project-workspace input','Delayed A layout');await observer.hold('workspace.layouts.save');await shell.click('#settings-project-workspace button');await until(()=>observer.held('workspace.layouts.save'),'held layout reply');await shell.click('#settings-close');await shell.click('[data-project-id="'+fixture.b.id+'"]');await until(async()=>(await call(shell,'workspace.bootstrap')).projectId===fixture.b.id,'race B');await shell.click('#open-settings');await tab('settings-project-workspace');await shell.waitForSelector('#settings-project-workspace input');await shell.type('#settings-project-workspace input','B unsaved layout draft');await observer.release('workspace.layouts.save');await shell.waitForFunction(()=>document.querySelector('#settings-project-workspace input')?.value==='B unsaved layout draft');await pause(150);assert.equal(await shell.$eval('#settings-project-workspace input',n=>n.value),'B unsaved layout draft');await shell.click('#settings-close');await shell.click('[data-project-id="'+fixture.a.id+'"]');await until(async()=>(await call(shell,'workspace.bootstrap')).projectId===fixture.a.id,'race return A');await shell.click('#open-settings');report.checks.push('Real host delayed A layout response leaves B unsaved page intact');
 await shell.click('#settings-close');await shell.click('[data-project-id="'+fixture.b.id+'"]');await until(async()=>(await call(shell,'workspace.bootstrap')).projectId===fixture.b.id,'B project');await shell.click('#open-settings');await tab('settings-project-reading');await shell.waitForSelector('[data-project-reading="fontSize"]');assert.equal(await shell.$eval('[data-project-reading="fontSize"]',n=>n.value),'14');await shell.select('[data-project-reading="fontSize"]','16');await until(async()=>(await call(shell,'state.read',{projectId:fixture.b.id})).state.workspace.fontSize===16,'B saved');await shell.click('#settings-close');await shell.click('[data-project-id="'+fixture.a.id+'"]');await until(async()=>(await call(shell,'workspace.bootstrap')).projectId===fixture.a.id,'return A');assert.equal((await call(shell,'state.read',{projectId:fixture.a.id})).state.workspace.fontSize,18);await shell.click('#open-settings');await tab('settings-project-reading');await shell.waitForSelector('[data-project-reading="fontSize"]');assert.equal(await shell.$eval('[data-project-reading="fontSize"]',n=>n.value),'18');report.checks.push('A/B project reading values isolated');
 await shell.click('#settings-close');await observer.failOnce('workspace.project');await shell.click('[data-project-id="'+fixture.b.id+'"]');await shell.waitForFunction(()=>document.querySelector('#save-status')?.textContent.includes('项目切换未完成'));assert.equal((await call(shell,'workspace.bootstrap')).projectId,fixture.a.id);assert.equal(await shell.evaluate(()=>window.__workspaceGroups.snapshot().projectId),fixture.a.id);await shell.click('[data-project-id="'+fixture.b.id+'"]');await until(async()=>(await call(shell,'workspace.bootstrap')).projectId===fixture.b.id,'switch after rollback');await shell.click('[data-project-id="'+fixture.a.id+'"]');await until(async()=>(await call(shell,'workspace.bootstrap')).projectId===fixture.a.id,'return after rollback');await shell.click('#open-settings');await tab('settings-project-reading');report.checks.push('Injected binding failure rolls host and layout back; subsequent switching works');
 const confirmationRace=await shell.evaluate(async projectId=>{const call=async(op,payload)=>{const r=await nozeli.invoke(op,payload);if(!r.ok)throw Error(r.error.message);return r.value;};await call('workspace.settings',{projectId,workspace:{confirmationSkips:{deleteNote:true}}});await Promise.all([call('workspace.settings',{projectId,workspace:{confirmationSkips:{}}}),call('state.write',{projectId,state:{workspace:{confirmationSkips:{deleteNote:true},filesCollapsed:false}}})]);return (await call('state.read',{projectId})).state.workspace.confirmationSkips;},fixture.a.id);assert.deepEqual(confirmationRace,{});report.checks.push('Concurrent stale navigation cannot roll back restored confirmation authority');
 await call(shell,'session.resize',{width:450,height:900});await shell.waitForFunction(()=>innerWidth===450&&innerHeight===900);await shot('project-reading-narrow');assert(await shell.$eval('#settings-dialog',n=>n.scrollWidth<=n.clientWidth+1));await shell.keyboard.press('Escape');await shell.waitForFunction(()=>!document.querySelector('#settings-dialog').open);await shell.click('#open-settings');assert.equal(await shell.$eval('[data-settings-section][aria-current="page"]',n=>n.dataset.settingsSection),'settings-project-reading');await shell.click('#settings-close');report.checks.push('Narrow settings usable; Escape and remembered category retained');
 const statuses=await call(shell,'managed.status',{projectId:fixture.a.id});assert.equal(statuses.state.jobs.filter(j=>j.status==='running'||j.status==='queued').length,0);assert.deepEqual(report.errors,[]);
 report.denials=(await observer.events()).filter(event=>event.result?.error?.code==='PROJECT_SCOPE_DENIED');assert.deepEqual(report.denials,[],'Project transitions must issue no stale cross-project IPC');observer.close();
 await call(shell,'session.requestClose');const closed=await Promise.race([exit,pause(15000).then(()=>null)]);assert.equal(closed?.code,0);await browser.disconnect();browser=null;report.checks.push('Normal production exit0');
 child=spawn(process.env.NOZELI_TEST_BINARY||createRequire(import.meta.url)('electron'),[...(process.env.NOZELI_TEST_BINARY?[]:[path.join(root,'src/main/main.cjs')]),ozone],{cwd:os.tmpdir(),env,stdio:['ignore','pipe','pipe']});exit=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));for(const stream of [child.stdout,child.stderr])stream.on('data',b=>log+=b);
 await until(async()=>{try{browser=await puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:null});return true;}catch{return false;}},'cold endpoint');shell=(await scoped(s=>s.role==='shell')).page;if(await shell.$eval('#configuration-setup',n=>n.open))await shell.click('#configuration-cancel');await shell.click('[data-project-id="'+fixture.a.id+'"]');await until(async()=>(await call(shell,'workspace.bootstrap')).projectId===fixture.a.id,'cold A');const persisted=(await call(shell,'state.read',{projectId:fixture.a.id})).state.workspace;assert.equal(persisted.fontSize,18);assert.equal(persisted.conversationFontSize,19);assert.equal(persisted.readingWidth,100);assert.equal((await call(shell,'view.authorship')).visible,visible);assert.equal(await fs.readFile(path.join(fixture.project,'reading.txt'),'utf8'),fixture.source);report.checks.push('Normal cold restart retains reading and authorship preferences without modifying source');await call(shell,'session.requestClose');assert.equal((await Promise.race([exit,pause(15000).then(()=>null)]))?.code,0);report.ok=true;
}catch(error){report.failure=error.stack;process.exitCode=1;await shell?.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});
 for(const page of await browser?.pages()||[])if(await page.evaluate(()=>window.__workspaceScope?.relPath==='reading.txt').catch(()=>false))await page.screenshot({path:path.join(out,'failure-document.png')}).catch(()=>{});
}
finally{observer?.close();await browser?.disconnect();if(child?.exitCode===null){child.kill('SIGTERM');await Promise.race([exit,pause(5000)]);}await fs.writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));await fs.writeFile(path.join(out,'electron.log'),log);await fs.rmdir(lock);console.log(JSON.stringify(report,null,2));}
