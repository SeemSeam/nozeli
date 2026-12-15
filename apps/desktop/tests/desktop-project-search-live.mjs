// Actual Electron host, packaged ripgrep dependency and isolated real files. No model calls.
import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import net from 'node:net';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {createRequire} from 'node:module';import puppeteer from 'puppeteer-core';import {DesktopHost} from '../src/main/host.mjs';
import {searchDocumentText} from '../src/main/search-document-text.mjs';
import {MainObserver} from './post-install-startup-recovery-fixture.mjs';
const app=path.resolve(import.meta.dirname,'..'),require=createRequire(import.meta.url),out=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-project-search-live-')),project=path.join(out,'中文 项目'),config=path.join(out,'config'),profile=path.join(config,'desktop');await fs.mkdir(path.join(project,'sections'),{recursive:true});
const original='第一行\n前缀😀 模型定位首个。\nDISK_OLD_ONLY\n';await fs.writeFile(path.join(project,'sections','论文.txt'),original);await fs.writeFile(path.join(project,'main.tex'),'\\documentclass{article}\nSEARCH_TEX_CONTENT\n');await fs.writeFile(path.join(project,'.ignore'),'ignored.txt\n');await fs.writeFile(path.join(project,'ignored.txt'),'HIDDEN_ONLY');
await fs.writeFile(path.join(project,'many.txt'),'TRUNCATION_PROBE\n'.repeat(1001));
await fs.writeFile(path.join(project,'unsupported.rtf'),'{\\rtf1 Temporary unsupported document}');
const longName='研究记录与观测数据的整理方法和结果讨论.md';
await fs.writeFile(path.join(project,longName),'# 研究记录\n实地观测与核对。');
await fs.writeFile(path.join(project,'sections','补充说明.txt'),'请参阅研究记录。');
function pdf(){const objects=[null,'<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [4 0 R] /Count 1 >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>'];const stream='BT /F1 12 Tf 72 720 Td (PDF_SEARCH_NEEDLE) Tj ET';objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);let text='%PDF-1.4\n';const offsets=[0];for(let i=1;i<objects.length;i++){offsets.push(Buffer.byteLength(text));text+=`${i} 0 obj\n${objects[i]}\nendobj\n`;}const start=Buffer.byteLength(text);text+=`xref\n0 ${objects.length}\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;return text;}
await fs.writeFile(path.join(project,'paper.pdf'),pdf());const host=new DesktopHost(profile),id=(await host.pick(project)).project.id;await host.storage.db.close();
const officeProbes=[];
for(const [name,fixture]of [['sample.docx','fixtures/office/中文 文档.docx'],['sample.xlsx','fixtures/office/中文 表格.xlsx'],['sample.pptx','fixtures/ppt/compatibility.pptx']]){
 const target=path.join(project,name);await fs.copyFile(path.join(app,'tests',fixture),target);
 const extracted=await searchDocumentText({host:{requireProject:async()=>({}),resolveFile:async()=>({rel:name,abs:target}),readSource:fs.readFile},projectId:'p',relPath:name});
 const line=extracted.text.split('\n').filter(s=>s.trim().length>=3).sort((a,b)=>b.length-a.length)[0];
 assert(line,'Office fixture has searchable text');const query=line.trim().slice(0,18);officeProbes.push({name,query});
}
const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
const env={...process.env};for(const key of Object.keys(env))if(key!=='XAUTHORITY'&&(/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)/.test(key)||/AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY/i.test(key)||['ELECTRON_RUN_AS_NODE','NODE_OPTIONS'].includes(key)))delete env[key];Object.assign(env,{NOZELI_TEST_INSTANCE:'1',NOZELI_CONFIG_ROOT:config,NOZELI_USER_DATA:profile,NOZELI_DEBUG_PORT:String(port),NOZELI_HIDDEN:'0'});
// Source Electron is not a standalone Node build; final-package checks use its bundled Node instead.
if(!process.env.NOZELI_TEST_BINARY)env.NOZELI_PI_NODE=process.execPath;
let child,browser,shell,observer,exited,log='';const report={ok:false,out,checks:[],errors:[],screenshots:[],scope:'Actual Electron search UI/host/ripgrep and synthetic project only, no providers or inference'};const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,label,ms=30000){const deadline=Date.now()+ms;while(Date.now()<deadline){if(child?.exitCode!==null&&child?.exitCode!==undefined)throw Error(log);const value=await fn();if(value)return value;await pause(40);}throw Error('Timeout '+label);}
async function call(op,p={}){const r=await shell.evaluate(({op,p})=>nozeli.invoke(op,p),{op,p});assert(r.ok,JSON.stringify(r.error));return r.value;}
async function options(){
 if(await shell.$eval('#project-search-options',n=>n.matches(':popover-open')))return;
 // Project activation can leave More disabled; wait for real click actionability.
 await shell.locator('#file-tree-more').click();
 const command='#file-tree-menu:not([hidden]) [data-command="searchOptions"]:not(:disabled)';
 await shell.waitForSelector(command,{visible:true});
 await shell.locator(command).click();
 // Menu commands run in a microtask after the menu closes and restores focus.
 await shell.waitForSelector('#project-search-options:popover-open',{visible:true});
}
async function search(query){
 report.stage='query-'+query;
 await shell.click('#file-filter');await shortcut(shell,'A');await shell.keyboard.sendCharacter(query);
 await until(async()=>{
  const text=await shell.$eval('#project-search-status',n=>n.textContent);
  if(text.includes('搜索失败'))throw Error(text);
  return /个匹配|未找到匹配/.test(text)&&!text.startsWith('搜索中');
 },'search '+query);
}
async function revealed(rel){
 await until(async()=>{
  const status=await shell.$eval('#project-search-status',n=>n.textContent);if(status.includes('打开失败'))throw Error(status);
  return shell.evaluate(path=>document.querySelector('#project-search-results [aria-current="true"]')?.dataset.path===path,rel);
 },'reveal '+rel,60000);
 const status=await shell.$eval('#project-search-status',n=>n.textContent);
 assert.match(status,/个匹配/);assert(!status.includes(rel));
}
async function surface(rel){return until(async()=>{for(const p of await browser.pages())if(await p.evaluate(rel=>window.__nozeliReady&&window.__workspaceScope?.role==='surface'&&window.__workspaceScope?.relPath===rel,rel).catch(()=>false))return p;},'surface '+rel);}
async function shot(name){await shell.screenshot({path:path.join(out,name)});report.screenshots.push(name);}
async function shortcut(page,key,shift=false){const viewId=await page.evaluate(()=>window.__workspaceScope.viewId);await observer.evaluate(`(async()=>{for(const wc of process.mainModule.require('electron').webContents.getAllWebContents()){if(wc.isDestroyed())continue;const scope=await wc.executeJavaScript('window.__workspaceScope').catch(()=>null);if(scope?.viewId===${JSON.stringify(viewId)}){wc.focus();wc.sendInputEvent({type:'keyDown',keyCode:${JSON.stringify(key)},modifiers:${JSON.stringify(shift?['control','shift']:['control'])}});wc.sendInputEvent({type:'keyUp',keyCode:${JSON.stringify(key)},modifiers:${JSON.stringify(shift?['control','shift']:['control'])}});return true;}}throw Error('Native document view missing');})()`);}
try{
 child=spawn(process.env.NOZELI_TEST_BINARY||require('electron'),[...(process.env.NOZELI_TEST_BINARY?[]:[path.join(app,'src/main/main.cjs')]),'--inspect=0','--ozone-platform=x11'],{cwd:app,env,stdio:['ignore','pipe','pipe']});exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));for(const stream of[child.stdout,child.stderr])stream.on('data',b=>log+=b);
 browser=await until(()=>puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:null}).catch(()=>null),'CDP');shell=await until(async()=>{for(const p of await browser.pages())if(await p.evaluate(()=>window.__nozeliReady&&window.__workspaceScope?.role==='shell').catch(()=>false))return p;},'shell');shell.on('pageerror',e=>report.errors.push(e.message));if(await shell.$eval('#configuration-setup',n=>n.open).catch(()=>false))await shell.click('#configuration-cancel');await shell.click(`[data-project-id="${id}"]`);await shell.waitForSelector('#file-filter',{visible:true});
 observer=await MainObserver.connect(await until(()=>log.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/)?.[1],'main inspector'));
 assert.equal(await shell.$eval('#project-search-options',n=>n.getClientRects().length),0,'search controls stay hidden until more menu');await shot('compact-search-idle.png');
 assert.equal(await shell.$('.file-navigation [data-search-scope],#project-search-options [data-search-mode]'),null);
 await search('main.tex');assert.match(await shell.$eval('#project-search-results',n=>n.textContent),/main.tex/);assert.equal(await shell.$eval('#quick-open',n=>n.open),false);
 await shell.emulateMediaFeatures([{name:'prefers-color-scheme',value:'dark'}]);
 await shell.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
 await search('研究记录');
 assert.match(await shell.$eval('#project-search-status',n=>n.textContent),/^3 个匹配 · 2 个文件/);
 assert.deepEqual(await shell.$$eval('#project-search-results [role=listitem]',items=>items.map(item=>[...item.querySelectorAll('[data-hit-index]')].map(button=>button.dataset.path))),[[longName,longName],['sections/补充说明.txt']]);
 await shot('combined-search-dark.png');
 await shell.keyboard.press('ArrowDown');assert.equal(await shell.evaluate(()=>document.activeElement.dataset.hitIndex),'0');
 await shell.keyboard.press('Enter');await surface(longName);
 await shell.click('.project-search-clear');await shell.waitForSelector('#file-tree',{visible:true});
 await shell.waitForSelector('#workspace-open-editors [data-editor-view]',{visible:true});
 assert.equal(await shell.evaluate(()=>document.activeElement.id),'file-filter');
 await shot('file-sidebar-dark.png');
 await shell.click('#workspace-open-editors [data-editor-view]',{button:'right'});
 await shell.waitForSelector('#navigator-editor-menu:not([hidden])',{visible:true});await shot('open-file-menu-dark.png');await shell.keyboard.press('Escape');
 report.checks.push('one search groups filenames and excerpts, prioritizes paths, and clears back to opened files and the tree');
 await search('模型定位');assert.match(await shell.$eval('#project-search-status',n=>n.textContent),/^1 个匹配 · 1 个文件/);
 assert.equal(await shell.$eval('#file-filter',n=>n.value),'模型定位');
 report.stage='open-Chinese';await shell.click('#project-search-results [data-open-target="current"]');const doc=await surface('sections/论文.txt');report.stage='reveal-Chinese';await until(()=>doc.evaluate(()=>window.__nozeliInput?.selection()?.from===9),'Chinese UTF16 selection');const selected=await doc.evaluate(()=>{const s=__nozeliInput.selection();return __nozeliInput.text().slice(s.from,s.to);});assert.equal(selected,'模型定位');assert.equal(await fs.readFile(path.join(project,'sections','论文.txt'),'utf8'),original);report.checks.push('Chinese content hit opens original native editor with exact UTF16 selection and unchanged original');await shot('text-search-wide.png');
 await doc.waitForSelector('#selection-note',{visible:true});
 await doc.waitForSelector('#selection-discuss',{visible:true});
 report.stage='save-removes-only-hit';
 const savedText=original.replace('模型定位','修改后的原文');
 await doc.keyboard.sendCharacter('修改后的原文');
 await shortcut(doc,'S');
 const filename=path.join(project,'sections','论文.txt');
 await until(async()=>await fs.readFile(filename,'utf8')===savedText,'save from matched selection');
 // unsupported.rtf prevents claiming a complete search even without hits.
 await until(()=>shell.evaluate(()=>document.querySelector('#project-search-status').innerText.startsWith('覆盖受限 · 已返回 0 个匹配')&&!document.querySelector('#project-search-results [data-hit-index]')),'old match removed');
 report.stage='save-restores-hit';
 await shortcut(doc,'Z');await shortcut(doc,'S');
 await until(async()=>await fs.readFile(filename,'utf8')===original,'undo saved edit');
 await shell.waitForSelector('#project-search-results [data-open-target="current"][data-path="sections/论文.txt"]',{visible:true});
 assert.equal(await shell.$eval('#file-filter',n=>n.value),'模型定位');
 report.checks.push('Direct selection actions, save removes stale match, undo restores it without retyping');
 await doc.evaluate(()=>__nozeliInput.focus());await shortcut(doc,'F',true);await until(()=>shell.evaluate(()=>{const input=document.activeElement;return input.id==='file-filter'&&input.value==='模型定位'&&input.selectionStart===0&&input.selectionEnd===input.value.length;}),'native project search shortcut');
 await doc.evaluate(()=>__nozeliInput.focus());await shortcut(doc,'P');await shell.waitForSelector('#quick-open[open]');await shell.type('#quick-open-input','main.tex');await shell.keyboard.press('Enter');await until(()=>shell.$eval('#quick-open',n=>!n.open),'immediate Enter opens current query');await surface('main.tex');report.checks.push('native editor shortcuts route correctly and typing then immediately Enter opens the final query without waiting for debounce');
 await doc.evaluate(()=>__nozeliInput.replace('新缓冲😀 BUFFER_ONLY_NEEDLE\n模型新文字\n'));
 await search('BUFFER_ONLY_NEEDLE');assert.match(await shell.$eval('#project-search-results',n=>n.textContent),/未保存|缓冲/);await shell.click('#project-search-results [data-open-target="current"]');await until(()=>doc.evaluate(()=>{const s=__nozeliInput.selection();return __nozeliInput.text().slice(s.from,s.to)==='BUFFER_ONLY_NEEDLE';}),'buffer reveal');
 await search('DISK_OLD_ONLY');assert.equal(await shell.$$eval('#project-search-results [data-hit-index]',ns=>ns.length),0);report.checks.push('live editor snapshot overrides stale disk matches and buffer hits locate without forced save');
 // Opening More blurs the horizontally scrolled search input. Its internal
 // scroll must not dismiss the menu before the user can choose a command.
 await options();await shell.keyboard.press('Escape');await shell.waitForSelector('#project-search-options:popover-open',{hidden:true});
 assert.equal(await shell.$eval('#file-filter',n=>n.value),'DISK_OLD_ONLY');
 report.stage='pdf-search';
 await search('PDF_SEARCH_NEEDLE');assert.match(await shell.$eval('#project-search-results',n=>n.textContent),/paper.pdf/);await shell.click('#project-search-results [data-open-target="current"]');await surface('paper.pdf');await revealed('paper.pdf');report.checks.push('PDF extracted text searched in the same sidebar and result opens matching PDF page');
 await search('HIDDEN_ONLY');assert.equal(await shell.$$eval('#project-search-results [data-hit-index]',ns=>ns.length),0);report.checks.push('ignored content does not leak into results');
 await options();await shell.click('[data-search-option="regex"]');await shell.click('#file-filter');await shell.$eval('#file-filter',n=>{n.value='[';n.dispatchEvent(new Event('input',{bubbles:true}));});await until(()=>shell.$eval('#project-search-status',n=>n.textContent.includes('搜索失败')),'invalid regex feedback');report.checks.push('invalid regex is visible error, not false zero results');await options();await shell.click('[data-search-option="regex"]');await shell.click('#file-filter');
 for(const probe of officeProbes){report.stage='Office-search-'+probe.name;await search(probe.query);const button=await shell.$(`#project-search-results [data-open-target="current"][data-path="${probe.name}"]`);assert(button,'real Office content search '+probe.name);await button.click();await surface(probe.name);await revealed(probe.name);report.checks.push('real file-content search opens and locates '+probe.name);}
 report.stage='search-coverage';await search('TRUNCATION_PROBE');
 assert.match(await shell.$eval('#file-filter',n=>n.getAttribute('aria-label')),/文件名、路径和正文/);
 const coverage=await shell.$eval('#project-search-status',n=>n.textContent);
 assert.match(coverage,/1000 个匹配 · 1 个文件/);assert.match(coverage,/结果已截断/);assert.match(coverage,/未完整搜索/);
 await shell.click('#project-search-results [data-path="many.txt"]');await surface('many.txt');await revealed('many.txt');
 assert.equal(await shell.$eval('#project-search-status',n=>n.textContent),coverage);
 await shell.click('.project-search-issues summary');await shell.waitForSelector('.project-search-issues[open] li',{visible:true});
 assert.match(await shell.$eval('.project-search-issues',n=>n.innerText),/unsupported\.rtf/);
 report.checks.push('navigation preserves truncation, counts and available coverage details');
 await search('SEARCH_TEX_CONTENT');await shell.setViewport({width:320,height:500});await shell.locator('#file-toggle').click();await shell.waitForSelector('#file-filter',{visible:true});await shot('search-320.png');assert(await shell.$eval('#file-filter',n=>{const r=n.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth+1;}));
 await shell.focus('#file-filter');await shell.keyboard.press('Escape');await until(()=>shell.$eval('#file-filter',n=>n.value===''),'Escape clears active search');report.checks.push('narrow inline search and Escape restore the existing tree');
 await options();await shell.click('#project-search-options summary');
 await shell.waitForFunction(()=>{const box=document.getElementById('project-search-options').getBoundingClientRect();return box.x>=0&&box.right<=innerWidth&&box.y>=0&&box.bottom<=innerHeight;});
 await shell.keyboard.press('Escape');await shell.waitForSelector('#project-search-options:popover-open',{hidden:true});
 await shell.setViewport({width:320,height:290});
 const file='#file-tree button[data-path="main.tex"]',menu='#file-tree-menu:not([hidden])';
 await shell.waitForSelector(file,{visible:true});await shell.focus(file);
 // Focusing an offscreen row scrolls its container. Let the resize/scroll
 // events settle before invoking a menu that dismisses on outside scroll.
 await shell.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 await shell.keyboard.down('Shift');await shell.keyboard.press('F10');await shell.keyboard.up('Shift');
 await shell.waitForSelector(menu,{visible:true});assert(await shell.$eval(menu,n=>n.scrollHeight>n.clientHeight));
 await shot('file-menu-320.png');
 for(const [key,command] of [['End','trash'],['Home','open']]){
  await shell.keyboard.press(key);
  await shell.waitForFunction(({menu,command})=>{
   const panel=document.querySelector(menu),item=document.activeElement;if(!panel?.contains(item)||item.dataset.command!==command)return false;
   const r=item.getBoundingClientRect(),b=panel.getBoundingClientRect();
   return r.top>=b.top&&r.bottom<=b.bottom&&parseFloat(getComputedStyle(item).outlineWidth)>0;
  },{},{menu,command});
 }
 await shell.keyboard.press('Escape');assert(await shell.$eval(file,n=>n===document.activeElement));
 report.checks.push('expanded options fit the drawer; Home/End reveal real commands in a scrolling menu and Escape returns focus');
 assert.deepEqual(report.errors,[]);observer?.close();observer=null;await call('session.requestClose');report.exit=await Promise.race([exited,pause(15000).then(()=>null)]);assert.deepEqual(report.exit,{code:0,signal:null});report.ok=true;
}catch(error){report.error=error.stack;report.childAtFailure={code:child?.exitCode,signal:child?.signalCode};report.pages=await browser?.pages().then(async pages=>Promise.all(pages.map(p=>p.evaluate(()=>({scope:window.__workspaceScope,status:document.querySelector('#project-search-status')?.textContent,ready:window.__nozeliReady})).catch(e=>({error:e.message}))))).catch(e=>({error:e.message}));process.exitCode=1;await shell?.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});}
finally{observer?.close();await browser?.disconnect().catch(()=>{});if(child?.exitCode===null){child.kill('SIGTERM');await Promise.race([exited,pause(3000)]);}await fs.writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));await fs.writeFile(path.join(out,'main.log'),log);console.log(JSON.stringify(report,null,2));}
