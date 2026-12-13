// Actual application smoke: synthetic files, isolated profile, no model/provider.
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {execFileSync,spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import {DesktopHost} from '../src/main/host.mjs';
import {DatabaseSync} from 'node:sqlite';
import {MainObserver} from './post-install-startup-recovery-fixture.mjs';

const sourceApp=path.resolve(import.meta.dirname,'..'),appRoot=path.resolve(process.env.NOZELI_TEST_APP_ROOT||sourceApp),require=createRequire(import.meta.url),binary=process.env.NOZELI_TEST_BINARY||require('electron');
const outputRoot=path.resolve(process.env.NOZELI_TEST_OUTPUT_ROOT||path.join(os.tmpdir(),'nozeli-ci-smoke'));await fs.mkdir(outputRoot,{recursive:true});
const out=await fs.mkdtemp(path.join(outputRoot,'smoke-'));
const config=path.join(out,'.Nozeli'),profile=path.join(config,'desktop'),project=path.join(out,'project');await fs.mkdir(config,{recursive:true});await fs.mkdir(project);await fs.writeFile(path.join(project,'reading.txt'),'Synthetic local document.\n');
await fs.writeFile(path.join(project,'second.txt'),'Second local document.\n');
const host=new DesktopHost(profile),projectId=(await host.pick(project)).project.id;
const otherProject=path.join(out,'other-project');await fs.mkdir(otherProject);await fs.writeFile(path.join(otherProject,'other.txt'),'Other synthetic project.\n');
const otherId=(await host.pick(otherProject)).project.id;await host.storage.putLocal(otherId,'smoke:seed',true);
const otherUi=path.join(await host.storage.localDirectory(otherId),'ui.sqlite');await host.storage.db.close();
const result={ok:false,out,binary:process.env.NOZELI_TEST_BINARY||null,checks:[],errors:[],timings:[],scope:'Actual Electron production host/native document, isolated synthetic project; no model calls or personal accounts'};
const pause=ms=>new Promise(r=>setTimeout(r,ms));let child,browser,shell,observer,exited,log='';
async function until(fn,label,ms=30000){const deadline=Date.now()+ms;while(Date.now()<deadline){if(child?.exitCode!==null&&child?.exitCode!==undefined)throw Error('Application exited: '+log);const value=await fn();if(value)return value;await pause(80);}throw Error('Timed out: '+label);}
async function invoke(op,payload={},page=shell){const r=await page.evaluate(({op,payload})=>nozeli.invoke(op,payload),{op,payload});assert(r.ok,op+': '+JSON.stringify(r.error));return r.value;}
async function launch(){
 const launchLogOffset=log.length;
 const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>r(port));});});
 const env={...process.env};for(const key of Object.keys(env))if(key!=='XAUTHORITY'&&(/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)/.test(key)||/AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY/i.test(key)||['NODE_OPTIONS','ELECTRON_RUN_AS_NODE'].includes(key)))delete env[key];
 const ozone=process.platform==='linux'?(process.env.NOZELI_OZONE||(process.env.WAYLAND_DISPLAY?'wayland':process.env.DISPLAY?'x11':'headless')):'';
 Object.assign(env,{NOZELI_CONFIG_ROOT:config,NOZELI_USER_DATA:profile,NOZELI_TEST_INSTANCE:'1',NOZELI_DEBUG_PORT:String(port),NOZELI_HIDDEN:ozone==='headless'?'1':'0',NOZELI_OZONE:ozone});
 const launchedAt=performance.now();
 child=spawn(binary,[...(process.env.NOZELI_TEST_BINARY?[]:[path.join(appRoot,'src/main/main.cjs')]),...(process.platform==='darwin'?['--inspect=0']:[]),...(process.platform==='linux'?['--ozone-platform='+ozone]:[])],{cwd:project,env,stdio:['ignore','pipe','pipe']});
 exited=new Promise(r=>child.once('exit',(code,signal)=>r({code,signal})));for(const stream of[child.stdout,child.stderr])stream.on('data',b=>log+=b);
 if(process.platform==='win32'){
   await until(()=>log.includes(`DevTools listening on ws://127.0.0.1:${port}/`),'loopback CDP startup');
   const command=`$ErrorActionPreference='Stop'; $rows=@(Get-NetTCPConnection -State Listen -LocalPort ${port}); if($rows.Count -ne 1 -or $rows[0].LocalAddress -ne '127.0.0.1' -or $rows[0].OwningProcess -ne ${child.pid}){throw 'Unexpected debug listener'}; (Get-Process -Id ${child.pid}).Path`;
   const actual=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',timeout:15000}).trim();
   assert.equal(path.normalize(actual).toLowerCase(),path.normalize(binary).toLowerCase());
 }
 browser=await until(()=>puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:null,protocolTimeout:120000}).catch(()=>null),'CDP');
 shell=await until(async()=>{for(const p of await browser.pages())if(await p.evaluate(()=>window.__nozeliReady&&window.__workspaceScope?.role==='shell').catch(()=>false))return p;},'ready shell');
 for(const p of await browser.pages())p.on('pageerror',e=>result.errors.push(e.message));
 if(process.platform==='darwin')observer=await MainObserver.connect(await until(()=>log.slice(launchLogOffset).match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/)?.[1],'main inspector'));
 if(await shell.$eval('#configuration-setup',n=>n.open).catch(()=>false))await shell.click('#configuration-cancel');
 result.timings.push({stage:result.timings.some(row=>row.stage==='fresh-profile-ready')?'retained-profile-ready':'fresh-profile-ready',milliseconds:performance.now()-launchedAt});
}
async function documentPage(){return until(async()=>{for(const p of await browser.pages())if(await p.evaluate(()=>window.__nozeliReady&&window.__workspaceScope?.kind==='document'&&window.__workspaceScope.relPath==='reading.txt').catch(()=>false))return p;},'native document surface');}
async function close(){
 if(process.platform==='darwin')await observer.evaluate('setTimeout(()=>process.mainModule.require("electron").app.quit(),0);true');
 else await invoke('session.requestClose');
 observer?.close();observer=null;
 const exit=await Promise.race([exited,pause(15000).then(()=>null)]);assert.deepEqual(exit,{code:0,signal:null},'normal application shutdown must finish all persistence');await browser.disconnect();browser=null;return exit;
}
async function exerciseWindowsGeometry(){
 const control=(action,dimensions)=>invoke('workspace.control',{type:'window-control',action,...dimensions});
 const original=await control('state');
 assert.equal(await shell.$$eval('[data-window-action]',nodes=>nodes.length),0,'Windows caption must not compete with HTML controls');
 for (const width of [720,860]){
   await control('resize',{width,height:520});
   await until(async()=>{const {contentSize}=await control('state');return contentSize.width===width&&contentSize.height===520&&await shell.evaluate(w=>innerWidth===w&&innerHeight===520,width);},'native client and renderer resize to '+width);
 }
 await control('maximize');await until(async()=>(await control('state')).bounds.windowState==='maximized','maximize');
 await control('maximize');await until(async()=>{const state=await control('state');return state.bounds.windowState==='normal'&&state.contentSize.width===860&&state.contentSize.height===520;},'restore normal client size');
 await control('resize',original.contentSize);
 result.checks.push('Windows client and renderer shrink/grow, maximize and restore to previous size');
}
try{
 await launch();await shell.waitForSelector('.guided-start-welcome');
 await shell.screenshot({path:path.join(out,'welcome.png')});result.checks.push('unconfigured application opens feature welcome without provider startup');
 if(process.platform==='win32')await exerciseWindowsGeometry();
 await shell.locator('[data-project-id="'+projectId+'"]').click();await shell.waitForSelector('[data-start-browse]');
 await shell.locator('[data-start-browse]').click();await shell.waitForFunction(()=>document.activeElement?.id==='file-filter');
 await shell.locator('#file-tree [data-path="second.txt"]').click();
 await until(async()=>{
   const {layout}=await invoke('workspace.snapshot',{projectId});
   return Object.values(layout.views).some(view=>view.relPath==='second.txt');
 },'second document tab');
 const fileOpenedAt=performance.now();await shell.locator('#file-tree [data-path="reading.txt"]').click();const doc=await documentPage();
 await doc.waitForFunction(()=>window.__nozeliInput?.text?.()==='Synthetic local document.\n');
 result.timings.push({stage:'first-file-interactive',milliseconds:performance.now()-fileOpenedAt});
 result.checks.push('project empty page browses into the real local document workspace');
 await doc.evaluate(()=>window.__nozeliInput.focus());await doc.keyboard.down('Control');await doc.keyboard.press('End');await doc.keyboard.up('Control');await doc.keyboard.type('CI_SMOKE_EDIT\n');
 await doc.waitForFunction(()=>window.__nozeliInput.text().includes('CI_SMOKE_EDIT'));
 const saveModifier=process.platform==='darwin'?'Meta':'Control';await doc.keyboard.down(saveModifier);await doc.keyboard.press('s');await doc.keyboard.up(saveModifier);
 await until(async()=>(await fs.readFile(path.join(project,'reading.txt'),'utf8')).includes('CI_SMOKE_EDIT'),'explicit source save');
 await doc.screenshot({path:path.join(out,'edited-document.png')});
 // Keep native retention pending on a real target-database read. The rail must
 // still receive a newer trusted selection while project-scoped controls freeze.
 await shell.evaluate(()=>{
   window.__ciSwitchHold=false;window.__ciRailClicks=[];
   window.__ciUnsubscribe=window.nozeli.subscribe('workspace.control',event=>{if(event.type==='lifecycle-hold'&&event.reason==='project-switch')window.__ciSwitchHold=event.held;});
   document.addEventListener('click',event=>{const button=event.target.closest('[data-project-id]');if(button)window.__ciRailClicks.push({id:button.dataset.projectId,trusted:event.isTrusted});},true);
 });
 const targetLock=new DatabaseSync(otherUi);targetLock.exec('BEGIN EXCLUSIVE');
 try{
   await shell.locator('[data-project-id="'+otherId+'"]').click();
   await shell.waitForFunction(()=>window.__ciSwitchHold,{polling:10,timeout:1000});
   assert.equal(await shell.$eval('#reader',node=>node.inert),true,'source content stays held');
   assert.equal(await shell.$eval('#recent',node=>!!node.closest('[inert]')),false,'navigation must remain interactive');
   await shell.locator('[data-project-id="'+projectId+'"]').click();
 }finally{targetLock.exec('ROLLBACK');targetLock.close();}
 await shell.waitForFunction(id=>window.__workspaceScope?.projectId===id&&!document.querySelector('[data-project-id][aria-busy="true"]'),{polling:10,timeout:10000},projectId);
 assert.deepEqual(await shell.evaluate(()=>window.__ciRailClicks),[{id:otherId,trusted:true},{id:projectId,trusted:true}]);
 assert((await doc.evaluate(()=>window.__nozeliInput.text())).includes('CI_SMOKE_EDIT'));
 await shell.evaluate(()=>window.__ciUnsubscribe());
 result.checks.push('real pending retention freezes source controls but accepts the newer trusted project selection and preserves the editor');
 result.firstExit=await close();assert((await fs.readFile(path.join(project,'reading.txt'),'utf8')).includes('CI_SMOKE_EDIT'));
 result.checks.push('explicit native save writes original source and normal close preserves it');
 const retainedHost=new DesktopHost(profile);
 const source=await retainedHost.readFile(projectId,'reading.txt');
 const conflictDraft=source.text+'LOCAL_CONFLICT_DRAFT\n';
 await retainedHost.retainDraft(projectId,'reading.txt',source.digest,conflictDraft);
 await retainedHost.storage.db.close();
 const external='Externally updated disk copy.\n';
 await fs.writeFile(path.join(project,'reading.txt'),external);
 await launch();if(await shell.$('[data-project-id="'+projectId+'"]'))await shell.locator('[data-project-id="'+projectId+'"]').click();
 let restored=await until(async()=>{for(const p of await browser.pages())if(await p.evaluate(()=>window.__workspaceScope?.kind==='document'&&window.__workspaceScope.relPath==='reading.txt').catch(()=>false))return p;return null;},'restored document');
 await restored.waitForFunction(text=>window.__nozeliInput?.text?.()===text&&!document.querySelector('#save-failure').hidden,{},conflictDraft);
 const {layout:restoredLayout}=await invoke('workspace.snapshot',{projectId});
 const activeView=restoredLayout.views[restoredLayout.mainRoot.activeViewId];
 assert.equal(activeView?.relPath,'reading.txt');
 assert(Object.values(restoredLayout.views).some(view=>view.relPath==='second.txt'));
 assert.equal(await fs.readFile(path.join(project,'reading.txt'),'utf8'),external);
 result.checks.push('cold restart restores both tabs and the active conflicted draft without overwriting the external disk copy');
 result.secondExit=await close();assert.deepEqual(result.errors,[]);result.ok=true;
}catch(error){result.error=error.stack;process.exitCode=1;if(browser)for(const p of await browser.pages())await p.screenshot({path:path.join(out,'failure-'+(await p.target()._targetId)+'.png')}).catch(()=>{});}
finally{
 observer?.close();
 await browser?.disconnect().catch(()=>{});if(child?.exitCode===null){child.kill('SIGTERM');await Promise.race([exited,pause(3000)]);if(child.exitCode===null)child.kill('SIGKILL');}
 await fs.writeFile(path.join(out,'main.log'),log);await fs.writeFile(path.join(out,'report.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
}
