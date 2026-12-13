import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import {DesktopHost} from '../src/main/host.mjs';
import {prepareReading, waitForDesktopPage, waitForDocumentPage, waitForReadingProject, waitForWorkspacePage} from './reading-setup.fixture.mjs';

const root=path.resolve(import.meta.dirname,'..'),out=await fs.mkdtemp(path.join(root,'.test-output/navigation-'));
const config=path.join(out,'config'),profile=path.join(config,'desktop');
const host=new DesktopHost(profile),projects=[];
for(const name of ['项目甲','项目乙','项目丙']) {
  const dir=path.join(out,name);
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir,'sample.txt'),name+' content');
  projects.push({name,dir,id:name==='项目丙'?null:(await host.pick(dir)).project.id});
}
await host.storage.db.close();
const [first,second,added]=projects;
const port=await new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});});
const env={...process.env,WAYLAND_DISPLAY:'wayland-0',XDG_RUNTIME_DIR:'/run/user/1000',NOZELI_TEST_INSTANCE:'1',NOZELI_TEST_PICK:added.dir,NOZELI_CONFIG_ROOT:config,NOZELI_USER_DATA:profile,NOZELI_DEBUG_PORT:String(port),NOZELI_SHOT_DIR:out};
const errors=[],checks=[];
let child,browser,shell,exited,log='';

const entry=project=>`#recent button[data-project-id=${JSON.stringify(project.id)}]`;
const rail=()=>shell.$$eval('#recent button[data-project-id]',nodes=>nodes.map(node=>node.dataset.projectId));
const originalOrder=[first.id,second.id];
const observe=page=>page.on('pageerror',e=>errors.push(e.message));

async function launch(){
  child=spawn(createRequire(import.meta.url)('electron'),[path.join(root,'src/main/main.cjs'),'--ozone-platform=wayland'],{env,stdio:['ignore','pipe','pipe']});
  child.stderr.on('data',chunk=>log+=chunk);
  exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
  for(let i=0;i<100;i++){
    try {browser=await puppeteer.connect({browserURL:`http://127.0.0.1:${port}`,defaultViewport:null});break;}
    catch {await delay(100);}
  }
  assert(browser,log);
  shell=await waitForDesktopPage(browser);observe(shell);await prepareReading(shell);
}

async function requestClose(label){
  await shell.evaluate(()=>nozeli.invoke('session.requestClose'));
  const busy=await Promise.race([exited.then(()=>false),shell.waitForSelector('#quit-choice[open]',{timeout:5000}).then(Boolean).catch(()=>false)]);
  if(busy){await shell.screenshot({path:path.join(out,`quit-choice-${label}.png`)});await shell.locator('#quit-cancel').click();}
  const result=await Promise.race([exited,delay(15_000,null, {ref:false})]);
  assert.deepEqual(result,{code:0,signal:null});
  await browser.disconnect();browser=null;shell=null;
}

async function switchTo(project){
  await shell.locator(entry(project)).click();
  await shell.waitForSelector(`${entry(project)}[aria-current="true"]`);
  assert.equal(await shell.$eval('#project-name',node=>node.textContent),project.name);
}

const terminalScope=project=>({role:'surface',kind:'project-terminal',projectId:project.id});
const pane=id=>`[data-workspace-content][data-view-id=${JSON.stringify(id)}]`;
async function currentTerminal(project){
  const page=await waitForWorkspacePage(browser,terminalScope(project));
  const viewId=await page.evaluate(()=>window.__workspaceScope.viewId);
  await shell.waitForSelector(pane(viewId),{visible:true});
  return {page,viewId};
}
async function openTerminal(project){
  await shell.locator('#workspace-open-terminal:not([disabled])').click();
  return currentTerminal(project);
}
async function closeTerminal(viewId){
  await shell.locator(`.workspace-pane-header[data-source-view=${JSON.stringify(viewId)}] [data-workspace-command="pane-more"]`).click();
  await shell.locator('#workspace-title-menu:not([hidden]) [data-command="closeContentView"]').click();
  await shell.waitForSelector(pane(viewId),{hidden:true});
}
async function mostRecent(){
  return shell.evaluate(async()=>{
    const result=await nozeli.invoke('project.recent',{});
    if(!result.ok)throw Error(result.error.message);
    return result.value.projects[0]?.id;
  });
}

try{
  await launch();
  assert.deepEqual(await rail(),originalOrder);
  assert.equal(await mostRecent(),second.id);
  assert.equal(await shell.$('#recent [aria-current="true"]'),null);
  checks.push('project rail uses first-open order and startup keeps the most recent project available for explicit reopening');

  await shell.locator('#open-settings').click();
  await shell.locator('#settings-dialog[open] [data-settings-section="settings-provider"]').click();
  await shell.locator('[data-settings-section="settings-initialization"]').click();
  await shell.locator('#settings-initialization:not([hidden]) #settings-initialize').click();
  await shell.locator('#configuration-setup[open] #configuration-cancel').click();
  await shell.waitForSelector('#configuration-setup[open]',{hidden:true});

  await switchTo(second);
  await shell.click('#file-tree button[data-path="sample.txt"]');
  const doc=await waitForDocumentPage(browser,second.id,'sample.txt');observe(doc);
  const before=await doc.$eval('#file-path',node=>node.textContent);
  assert.equal(await doc.evaluate(()=>window.__nozeliInput.text()),'项目乙 content');
  const docView=await doc.evaluate(()=>window.__workspaceScope.viewId);
  let terminal=await openTerminal(second);observe(terminal.page);
  await terminal.page.waitForSelector('.project-terminal[data-terminal-state="running"]');
  assert.equal(await shell.$eval('.rail',node=>node.inert),false);
  await terminal.page.screenshot({path:path.join(out,'terminal.png')});
  await closeTerminal(terminal.viewId);
  await shell.waitForSelector(pane(docView),{visible:true});
  assert.equal(await doc.$eval('#file-path',node=>node.textContent),before);
  assert.equal(await doc.evaluate(()=>window.__nozeliInput.text()),'项目乙 content');
  checks.push('closing the native terminal restores the same document');

  terminal=await openTerminal(second);observe(terminal.page);
  await switchTo(first);assert.equal(await shell.$(pane(terminal.viewId)),null);
  await switchTo(second);
  assert.equal((await currentTerminal(second)).viewId,terminal.viewId);
  checks.push('independent native project view restored on project switch');
  assert.deepEqual(await rail(),originalOrder);checks.push('repeated project switches preserve rail order');

  await shell.reload();await shell.waitForFunction(()=>window.__nozeliReady===true);
  assert.deepEqual(await rail(),originalOrder);assert.equal(await mostRecent(),second.id);
  await switchTo(second);
  assert.equal((await currentTerminal(second)).viewId,terminal.viewId);
  checks.push('terminal view and most recent project persist through shell reload');
  await closeTerminal(terminal.viewId);

  await shell.keyboard.down('Control');await shell.keyboard.down('Shift');await shell.keyboard.press('F11');await shell.keyboard.up('Shift');await shell.keyboard.up('Control');
  await shell.waitForSelector('#app.focus-mode');await shell.keyboard.press('Escape');await shell.waitForSelector('#app:not(.focus-mode)');
  checks.push('focus keyboard shortcut toggles mode; Escape restores');
  await shell.waitForSelector(pane(docView),{visible:true});
  assert.equal(await shell.title(),'项目乙 — Nozeli');
  await shell.screenshot({path:path.join(out,'reading.png')});
  await shell.evaluate(()=>nozeli.invoke('session.resize',{width:600,height:800}));
  await shell.waitForFunction(()=>innerWidth===600);
  await shell.screenshot({path:path.join(out,'narrow.png')});
  const inViewport=(node)=>{const rect=node.getBoundingClientRect();return rect.width>0&&rect.left>=0&&rect.right<=innerWidth&&rect.bottom<=innerHeight;};
  assert(await shell.$eval('#open-settings',inViewport));
  terminal=await openTerminal(second);observe(terminal.page);
  assert.equal(await shell.$$eval('#workspace-open-terminal',nodes=>nodes.length),1);
  assert(await shell.$eval('#workspace-open-terminal',inViewport));
  assert(await shell.$eval(pane(terminal.viewId),inViewport));
  checks.push('600px viewport keeps single terminal launcher and pane reachable');
  await shell.evaluate(()=>nozeli.invoke('session.resize',{width:1200,height:800}));
  await shell.waitForFunction(()=>innerWidth===1200);

  await shell.locator('#pick-project').click();added.id=await waitForReadingProject(shell,added.dir);
  assert.deepEqual(await rail(),[...originalOrder,added.id]);checks.push('newly opened project appends without moving existing projects');
  await switchTo(second);assert.deepEqual(await rail(),[...originalOrder,added.id]);
  await requestClose('first');

  await launch();
  assert.deepEqual(await rail(),[...originalOrder,added.id]);assert.equal(await mostRecent(),second.id);
  assert.equal(await shell.$('#recent [aria-current="true"]'),null);
  await switchTo(second);assert.equal((await currentTerminal(second)).viewId,terminal.viewId);
  await shell.screenshot({path:path.join(out,'fixed-order-restarted.png')});
  checks.push('full native restart preserves fixed rail, most recent project and its terminal layout');

  async function removeEntry(project,count){
    await shell.click(entry(project),{button:'right'});
    await shell.locator('#project-context-menu:not([hidden]) [data-command="remove"]').click();
    await shell.waitForFunction(n=>document.querySelectorAll('#recent button[data-project-id]').length===n,{},count);
  }
  await removeEntry(first,2);assert.equal(await shell.$eval('#project-name',node=>node.textContent),second.name);
  checks.push('right-click removes inactive entry without switching current project');
  await removeEntry(second,1);assert.equal(await shell.$('#recent [aria-current="true"]'),null);
  await switchTo(added);checks.push('removing the current entry leaves the remaining project available to reopen');
  await removeEntry(added,0);await shell.reload();await shell.waitForFunction(()=>window.__nozeliReady===true);
  assert.deepEqual(await rail(),[]);
  for(const project of projects)assert.match(await fs.readFile(path.join(project.dir,'sample.txt'),'utf8'),/content/);
  checks.push('last entry removal survives reload and all source files remain');
  await shell.locator('#pick-project').click();const reopened=await waitForReadingProject(shell,added.dir);
  assert.deepEqual(await rail(),[reopened]);checks.push('removed project can be reopened');
  assert.deepEqual(errors,[]);
  await requestClose('final');
  const result={passed:true,checks,out};console.log(JSON.stringify(result,null,2));await fs.writeFile(path.join(out,'result.json'),JSON.stringify(result,null,2));
}catch(error){
  if(shell)console.log(await shell.evaluate(()=>({project:document.querySelector('#project-name')?.textContent,error:document.querySelector('#save-error')?.textContent,status:document.querySelector('#save-status')?.textContent})).catch(()=>null));
  throw error;
}finally{
  await browser?.disconnect();
  if(child?.exitCode===null&&child.signalCode===null)child.kill();
  await fs.writeFile(path.join(out,'main.log'),log);
}
