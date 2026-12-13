import {contentToolForPage} from './native-content-tools.fixture.mjs';
import {prepareReading, waitForDesktopPage, waitForDocumentPage, waitForWorkspacePage} from './reading-setup.fixture.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import {DesktopHost} from '../src/main/host.mjs';
import {createLayout, reduceLayout} from '../src/domain/workspace-layout.mjs';

// Isolate agent-triggered refresh from the independent filesystem watcher in
// this copied renderer. Directory reads and editor saves still use real IPC.
const source=path.resolve(import.meta.dirname,'..'),out=await fs.mkdtemp(path.join(source,'.test-output/agent-files-')),root=path.join(out,'app'),config=path.join(out,'config'),profile=path.join(config,'desktop');
await fs.mkdir(root);for(const item of ['src','tools','package.json'])await fs.cp(path.join(source,item),path.join(root,item),{recursive:true});
for(const item of ['node_modules','vendor','assets'])await fs.symlink(path.join(source,item),path.join(root,item),'dir');
const appFile=path.join(root,'src/renderer/app.mjs');let app=await fs.readFile(appFile,'utf8');
app=app.replace('function invoke(op, payload={}) {',`async function invoke(op, payload={}) {
  (window.__fileOps ??= []).push({op, payload});
  if(op==='project.watch')return {ok:true,value:{}};
  if(op==='project.children' && payload.parentRelPath===''){
    if(window.__listFailure){window.__listFailure=false;return {ok:false,error:{message:'受控目录读取失败'}};}
    const result=await invokeReal(op,payload);
    if(window.__holdList){window.__holdList=false;await new Promise(resolve=>window.__releaseList=resolve);}
    return result;
  }
  return invokeReal(op,payload);
}
function invokeReal(op, payload={}) {`);
app=app.replace("mountProjectFileRefresh({subscribe:fn=>window.nozeli.subscribe('agent',fn)","mountProjectFileRefresh({subscribe:fn=>{window.__fileNotify=fn;return window.nozeli.subscribe('agent',fn);}");
assert(app.includes('window.__fileNotify=fn') && app.includes('function invokeReal('), 'fixture injections must match the renderer');
await fs.writeFile(appFile,app);
const build=spawn(process.execPath,[path.join(root,'tools/build-renderer.mjs')],{cwd:root,stdio:['ignore','pipe','pipe']});let buildLog='';build.stdout.on('data',c=>buildLog+=c);build.stderr.on('data',c=>buildLog+=c);assert.equal(await new Promise(r=>build.once('exit',r)),0,buildLog);
const projects=[];const host=new DesktopHost(profile);
for(const name of ['甲','乙']){const dir=path.join(out,name);await fs.mkdir(path.join(dir,'folded'),{recursive:true});await fs.writeFile(path.join(dir,'folded/old.txt'),'old');await fs.writeFile(path.join(dir,'note.txt'),'original note\n');for(let i=0;i<65;i++)await fs.writeFile(path.join(dir,'row-'+String(i).padStart(2,'0')+'.txt'),'row');projects.push({dir,id:(await host.pick(dir)).project.id,name});}
const [a,b]=projects;
// Persist an offline draft-only conversation alongside the document pane.
const layout=createLayout(b.id,{minimized:true});
const split=reduceLayout(layout,{type:'split',groupId:layout.mainRoot.id,axis:'x',side:'after'});
await host.storage.putLocal(b.id,'workspace:layout',reduceLayout(split,{type:'open',groupId:split.mainRoot.second.id,view:{kind:'conversation',viewState:{draftOnly:true}}}));
await host.storage.db.close();
const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
const child=spawn(createRequire(import.meta.url)('electron'),[path.join(root,'src/main/main.cjs'),'--ozone-platform=wayland'],{cwd:root,env:{...process.env,XDG_RUNTIME_DIR:'/run/user/1000',WAYLAND_DISPLAY:'wayland-0',DBUS_SESSION_BUS_ADDRESS:'unix:path=/run/user/1000/bus',NOZELI_CONFIG_ROOT:config,NOZELI_USER_DATA:profile,NOZELI_TEST_INSTANCE:'1',NOZELI_DEBUG_PORT:String(port)},stdio:['ignore','pipe','pipe']});
let log='',browser,page,doc,chat,failure;const exited=new Promise(r=>child.once('exit',r)),checks=[],errors=[],pause=ms=>new Promise(r=>setTimeout(r,ms));child.stdout.on('data',c=>log+=c);child.stderr.on('data',c=>log+=c);
const check=name=>{checks.push(name);console.log(name);};
const notify=async(id=b.id,count=1)=>page.evaluate(({id,count})=>{for(let i=0;i<count;i++)window.__fileNotify({kind:'managed-files-changed',projectId:id,reason:'worker-turn-settled'});},{id,count});
const scans=()=>page.evaluate(()=>window.__fileOps.filter(x=>x.op==='project.children' && x.payload.parentRelPath==='').length);
const row=rel=>`#file-tree button[data-path=${JSON.stringify(rel)}]`;
const tree=()=>page.$$eval('#file-tree button',ns=>ns.map(n=>({path:n.dataset.path,expanded:n.getAttribute('aria-expanded')})));
const completedRefreshes=()=>page.evaluate(()=>window.__completedRefreshes);
const observe=target=>target.on('pageerror',e=>errors.push(e.message));
async function switchTo(project){
  await page.locator(`#recent button[data-project-id=${JSON.stringify(project.id)}]`).click();
  await page.waitForSelector(`#recent button[data-project-id=${JSON.stringify(project.id)}][aria-current="true"]`);
  await page.waitForSelector(row('note.txt'));
}
try{
 for(let i=0;i<150;i++){try{browser=await puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:{width:1440,height:900}});break;}catch{}await pause(100);}
 assert(browser,log);page=await waitForDesktopPage(browser);observe(page);await prepareReading(page);await switchTo(b);
 await page.click(row('note.txt'));doc=await waitForDocumentPage(browser,b.id,'note.txt');observe(doc);
 await doc.waitForFunction(()=>window.__nozeliInput?.text()==='original note\n');
 await contentToolForPage(doc, ['view', 'text-mode']);await doc.waitForSelector('.cm-editor');
 chat=await waitForWorkspacePage(browser,{role:'surface',kind:'conversation',projectId:b.id,draftOnly:true});observe(chat);
 await chat.evaluate(()=>{const composer=document.querySelector('#composer');composer.value='unsent conversation draft';composer.dispatchEvent(new Event('input',{bubbles:true}));});
 await doc.evaluate(()=>{document.querySelector('.cm-editor').dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));window.__nozeliInput.selectAll();window.__nozeliInput.insert('unsaved editor draft\n');window.__nozeliInput.select(2,8);});
 const docState=()=>doc.evaluate(()=>({text:window.__nozeliInput.text(),selection:window.__nozeliInput.selection(),writes:window.__fileOps.filter(x=>x.op==='file.save').length}));
 const before=await docState(),viewId=await doc.evaluate(()=>window.__workspaceScope.viewId);
 const visibleDocument=`[data-workspace-content][data-view-id="${viewId}"]`;
 await page.waitForSelector(visibleDocument,{visible:true});
 await page.evaluate(()=>{window.__completedRefreshes=0;window.addEventListener('nozeli-project-files-refreshed',()=>window.__completedRefreshes++);});
 // Expand and collapse once so the test exercises retained user state.
 await page.click(row('folded'));await page.waitForSelector(row('folded')+'[aria-expanded="true"]');
 await page.click(row('folded'));await page.waitForSelector(row('folded')+'[aria-expanded="false"]');
 await page.$eval('#file-tree',n=>n.scrollTop=224);
 await page.waitForSelector(row('row-15.txt'));
 await page.$eval(row('row-15.txt'),n=>n.focus({preventScroll:true}));
 const scroll=await page.$eval('#file-tree',n=>n.scrollTop),count=await scans();
 await fs.mkdir(path.join(b.dir,'generated'));await fs.writeFile(path.join(b.dir,'generated/new.md'),'# Real new result\n');await notify(b.id,8);
 await page.waitForSelector(row('generated'));await pause(220);
 assert.equal(await scans(),count+1);check('burst notifications produce one authoritative scan and show the new directory');
 assert.equal(await page.$eval(row('folded'),n=>n.getAttribute('aria-expanded')),'false');assert.equal(await page.$eval('#file-tree',n=>n.scrollTop),scroll);assert.equal(await page.evaluate(()=>document.activeElement.dataset.path),'row-15.txt');check('normal collapse, scroll and retained row focus survive automatic refresh');
 assert.deepEqual(await docState(),before);assert.equal(await chat.$eval('#composer',n=>n.value),'unsent conversation draft');assert.equal(await fs.readFile(path.join(b.dir,'note.txt'),'utf8'),'original note\n');assert(await page.$(visibleDocument));check('editor buffer, selection, disk original, composer and current file remain untouched');
 await page.click(row('generated'));await page.waitForSelector(row('generated/new.md'));check('nested real file appears when the new directory is expanded');
 await page.locator('#file-filter').fill('folded');
 const hit='#project-search-results [data-path="folded/old.txt"]';
 await page.waitForSelector(hit,{visible:true});
 await page.locator('#project-search-results summary[title="folded/old.txt"]').click();
 const completed=await completedRefreshes();await fs.writeFile(path.join(b.dir,'folded/new.txt'),'new');await notify();
 await page.waitForFunction(count=>window.__completedRefreshes>count,{},completed);
 assert.equal(await page.$eval('#file-filter',n=>n.value),'folded');assert.equal(await page.$eval(hit,n=>n.closest('details').open),false);check('search query and independent search collapse survive refresh');
 await page.focus('#file-filter');await page.keyboard.press('Escape');
 await page.waitForSelector(row('folded'),{visible:true});
 assert.equal(await page.$eval(row('folded'),n=>n.getAttribute('aria-expanded')),'false');assert.equal(await page.$(row('folded/new.txt')),null);check('returning from search retains normal collapse');
 await fs.rename(path.join(b.dir,'generated/new.md'),path.join(b.dir,'generated/moved.md'));await fs.rm(path.join(b.dir,'folded/old.txt'));await notify();await page.waitForSelector(row('generated/moved.md'));assert.equal(await page.$(row('generated/new.md')),null);
 await page.$eval('#file-tree',tree=>{tree.scrollTop=0;});
 await page.locator(row('folded')).click();await page.waitForSelector(row('folded/new.txt'));assert.equal(await page.$(row('folded/old.txt')),null);check('unreported moves and deletes converge from real directory listing');
 let n=await scans();await notify(a.id,5);await pause(350);assert.equal(await scans(),n);check('inactive project notifications are ignored');
 await fs.writeFile(path.join(b.dir,'retry.txt'),'retry');const oldTree=await tree();await page.evaluate(()=>window.__listFailure=true);await notify();await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('受控目录读取失败'));assert.deepEqual(await tree(),oldTree);await notify();await page.waitForSelector(row('retry.txt'));check('listing failure retains tree, shows error and next event retries');
 n=await scans();await page.evaluate(()=>window.__holdList=true);await notify();await page.waitForFunction(()=>Boolean(window.__releaseList));await fs.writeFile(path.join(b.dir,'late.txt'),'late');await notify(b.id,6);await page.evaluate(()=>{window.__releaseList();window.__releaseList=null;});await page.waitForSelector(row('late.txt'));await pause(200);assert.equal(await scans(),n+2);check('notification during held scan produces one trailing scan');
 await doc.evaluate(()=>document.querySelector('.cm-editor').dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));await doc.waitForFunction(()=>document.querySelector('#save-status').textContent.includes('已保存'));assert.equal(await fs.readFile(path.join(b.dir,'note.txt'),'utf8'),before.text);check('normal autosave resumes after composition without refresh writing the draft');
 await page.click(row('generated/moved.md'));const generated=await waitForDocumentPage(browser,b.id,'generated/moved.md');observe(generated);assert.match(await generated.evaluate(()=>window.__nozeliInput.text()),/Real new result/);check('automatically discovered generated file opens in workspace');
 await generated.screenshot({path:path.join(out,'generated-open.png')});
 await fs.writeFile(path.join(b.dir,'queued-old.txt'),'old project only');await notify();await switchTo(a);await pause(300);assert.equal((await tree()).some(n=>n.path==='queued-old.txt'||n.path==='generated/moved.md'),false);check('queued old-project notification cannot overwrite new project tree');
 await notify(b.id);await pause(200);assert.equal((await tree()).some(n=>n.path==='queued-old.txt'),false);await switchTo(b);await page.waitForSelector(row('queued-old.txt'));check('returning to project lists latest real contents');
 const moved='generated/moved.md', original=path.join(b.dir,moved);
 await page.locator(row(moved)).click();
 const active=await waitForDocumentPage(browser,b.id,moved);
 if(await active.$eval('#text-host',node=>node.hidden))await contentToolForPage(active,['view','text-mode']);
 const retained=await active.evaluate(()=>{
   document.querySelector('.cm-editor').dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
   window.__nozeliInput.replace('Draft retained when the active file vanishes.\n');
   window.__nozeliInput.select(2,8);
   return {text:window.__nozeliInput.text(), selection:window.__nozeliInput.selection()};
 });
 await fs.unlink(original);
 await notify();
 await active.evaluate(projectId=>window.__fileNotify({kind:'managed-files-changed',projectId,reason:'worker-turn-settled'}),b.id);
 await active.waitForSelector('#file-path-notice:not([hidden])',{visible:true});
 await active.locator('#retain-file-close').click();
 assert.equal(await active.evaluate(()=>window.__nozeliInput.text()),retained.text);
 assert.deepEqual(await active.evaluate(()=>window.__nozeliInput.selection()),retained.selection);
 await active.evaluate(()=>document.querySelector('.cm-editor').dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));
 await active.locator('#retain-file-close').click();
 await active.waitForSelector('#retain-file-close',{hidden:true});
 await assert.rejects(fs.stat(original),{code:'ENOENT'});
 await fs.writeFile(original,'External replacement\n');
 await active.reload();
 await active.waitForFunction(expected=>window.__nozeliInput?.text()===expected&&!document.querySelector('#save-failure').hidden,{},retained.text);
 assert.equal(await fs.readFile(original,'utf8'),'External replacement\n');
 check('active deletion preserves the draft, rejects closure during composition, and restores the retained copy separately from the replacement');
 await fs.unlink(original);
 await fs.mkdir(original);
 await active.reload();
 await active.waitForFunction(expected=>window.__nozeliInput?.text()===expected&&
   document.querySelector('#file-path-notice-text')?.textContent.includes('暂不可用'),{},retained.text);
 assert((await fs.stat(original)).isDirectory());
 check('a directory at the original path remains separate from the retained draft');
 assert.deepEqual(errors,[]);check('no renderer errors');await page.evaluate(()=>nozeli.invoke('session.requestClose'));await exited;
}catch(e){failure=e;console.error(e.stack);if(page){await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});await fs.writeFile(path.join(out,'failure-state.json'),JSON.stringify(await page.evaluate(()=>({status:document.querySelector('#save-status').textContent,error:document.querySelector('#save-error').textContent,tree:document.querySelector('#file-tree').textContent})).catch(()=>({})),null,2));}}
finally{await browser?.disconnect();if(child.exitCode===null)child.kill();await fs.writeFile(path.join(out,'electron.log'),log);await fs.writeFile(path.join(out,'result.json'),JSON.stringify({status:failure?'FAIL':'PASS',checks,errors,out,failure:failure?.message},null,2));console.log(JSON.stringify({out,status:failure?'FAIL':'PASS',checks:checks.length}));if(failure)process.exitCode=1;}
