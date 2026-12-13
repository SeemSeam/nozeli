// Actual Electron force recovery of an isolated identity-conflicted project.
// No provider, paid inference, injected repair action or user project is used.
import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import net from 'node:net';import {spawn} from 'node:child_process';import {createRequire} from 'node:module';import assert from 'node:assert/strict';import {createHash,randomUUID} from 'node:crypto';import puppeteer from 'puppeteer-core';import {DesktopHost} from '../src/main/host.mjs';
import {MainObserver} from './post-install-startup-recovery-fixture.mjs';
const require=createRequire(import.meta.url),appRoot=path.resolve(import.meta.dirname,'..'),out=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-force-recovery-gui-')),config=path.join(out,'.Nozeli'),profile=path.join(config,'desktop'),root=path.join(out,'project'),source='Actual preserved source before identity mismatch.\n';
const installedBinary=process.env.NOZELI_TEST_BINARY?await fs.realpath(process.env.NOZELI_TEST_BINARY):null;
await fs.mkdir(root);await fs.writeFile(path.join(root,'paper.txt'),source);const host=new DesktopHost(profile),original=await host.storage.register(root);await host.storage.putLocal(original.id,'managed:draft:frontdesk','OLD_DRAFT_MUST_SURVIVE');await host.storage.db.close();
const metadata=path.join(root,'.nozeli'),oldManifest=await fs.readFile(path.join(metadata,'project.json'),'utf8'),currentId=randomUUID();await fs.writeFile(path.join(metadata,'project.json'),JSON.stringify({...JSON.parse(oldManifest),projectId:currentId}));
let child,browser,page,exit,log='';const report={ok:false,out,checks:[],errors:[],scope:'Production source Electron, actual temporary identity mismatch, preserving force recovery; no model/account/user project'},pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,ms=45000){const end=Date.now()+ms;while(Date.now()<end){if(child?.exitCode!==null&&child?.exitCode!==undefined)throw Error('app exited '+log.slice(-2000));const v=await fn();if(v)return v;await pause(100);}throw Error('timeout '+label);}
async function invoke(op,payload={}){const r=await page.evaluate(({op,payload})=>window.nozeli.invoke(op,payload),{op,payload});if(!r.ok)throw Object.assign(Error(op+':'+JSON.stringify(r.error)),{code:r.error.code});return r.value;}
try{const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});const env={...process.env};for(const k of Object.keys(env))if(k!=='XAUTHORITY'&&(/^(NOZELI_|CCB_|OMP_|PI_|CODEX_)/.test(k)||/AUTH|TOKEN|SECRET|PASSWORD|API_?KEY/i.test(k)||['NODE_OPTIONS','ELECTRON_RUN_AS_NODE'].includes(k)))delete env[k];Object.assign(env,{NOZELI_CONFIG_ROOT:config,NOZELI_USER_DATA:profile,NOZELI_TEST_INSTANCE:'1',NOZELI_DEBUG_PORT:String(port),NOZELI_HIDDEN:'0',NOZELI_OZONE:'x11'});
child=spawn(installedBinary||require('electron'),[...(!installedBinary?[path.join(appRoot,'src/main/main.cjs')]:[]),...(process.platform==='linux'?['--ozone-platform=x11']:[]),'--inspect=0'],{cwd:out,env,stdio:['ignore','pipe','pipe']});exit=new Promise(r=>child.once('exit',(code,signal)=>r({code,signal})));for(const s of [child.stdout,child.stderr])s.on('data',b=>log+=b);browser=await until(()=>puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:null}).catch(()=>null),'CDP');page=await until(async()=>{for(const p of await browser.pages())if(await p.evaluate(()=>window.__nozeliReady&&window.__workspaceScope?.role==='shell').catch(()=>false))return p;},'shell');page.on('pageerror',e=>report.errors.push(e.message));
if(await page.evaluate(()=>document.querySelector('#configuration-setup')?.open))await page.click('#configuration-cancel');
await page.evaluate(()=>window.dispatchEvent(new Event('nozeli-open-admin')));
await page.waitForSelector('#admin-agent:not([hidden])');
await page.click('#admin-quick-projects');
await page.waitForSelector('#admin-projects[open]');
const prepare='[data-admin-prepare-force-recovery="'+original.id+'"]';
await until(()=>page.evaluate(sel=>Boolean(document.querySelector(sel)),prepare),'unavailable recovery action');
const before=await fs.readFile(path.join(metadata,'project.json'),'utf8');
await page.click(prepare);
const proposal=await until(async()=>{const s=await invoke('admin.status');return s.pendingChanges.find(p=>p.kind==='force-recovery');},'prepared proposal');
const consent='[data-admin-force-consent="'+proposal.id+'"]',confirm='[data-admin-confirm="'+proposal.id+'"]';
const preview=await until(()=>page.evaluate((consent,confirm)=>{
  const button=document.querySelector(confirm);
  return document.querySelector(consent)&&button?{disabled:button.disabled}:null;
},consent,confirm),'force recovery preview',page.getDefaultTimeout());
assert.equal(preview.disabled,true);
assert.equal(await fs.readFile(path.join(metadata,'project.json'),'utf8'),before);
await assert.rejects(invoke('admin.confirm',{id:proposal.id,expectedVersion:proposal.expectedVersion}));
report.checks.push('conflicted project exposes force access preview; preview and unchecked confirm do not alter metadata');
await page.click(consent);
await page.click(confirm);
const recovered=await until(async()=>{const s=await invoke('admin.status'),p=s.pendingChanges.find(p=>p.id===proposal.id);if(p.receipt&&p.receipt.recovered!==true)throw Error(JSON.stringify(p.receipt));return p.receipt?.recovered===true?p:null;},'recovered access',60000);report.receipt=recovered.receipt;assert.equal(recovered.receipt.automaticReplay,false);assert.equal(await fs.readFile(path.join(root,'paper.txt'),'utf8'),source);assert(recovered.receipt.backupDirectory);assert((await fs.stat(recovered.receipt.backupDirectory)).isDirectory());await page.screenshot({path:path.join(out,'force-recovered.png')});
const repeat=await invoke('admin.confirm',{id:proposal.id,expectedVersion:proposal.expectedVersion,confirmForceRecovery:true});
assert.deepEqual(repeat.receipt,recovered.receipt);
await page.click('[data-admin-recovered-project="'+recovered.receipt.newProjectId+'"]');
await page.waitForFunction(id=>window.__workspaceScope?.projectId===id&&!document.querySelector('[data-project-id][aria-busy="true"]'),{},recovered.receipt.newProjectId);
const browse='[data-start-browse]',paper='#file-tree button[data-path="paper.txt"]';
// Some layouts expose the tree directly without a start page.
await page.waitForSelector(browse+','+paper,{visible:true});
if(await page.$(browse))await page.click(browse);
// Re-resolve the virtual file row if a redraw replaced it before the click.
await page.locator(paper).click();
const doc=await until(async()=>{for(const p of await browser.pages())if(await p.evaluate(()=>window.__workspaceScope?.kind==='document'&&window.__workspaceScope.relPath==='paper.txt').catch(()=>false))return p;},'source document');await doc.waitForFunction(()=>window.__nozeliInput?.text?.().includes('Actual preserved source'));
report.checks.push('explicit consent recovers access and opens real original document; repeated confirmation is inert and source bytes unchanged');
const settings=await invoke('managed.status',{projectId:recovered.receipt.newProjectId});assert.equal(settings.enabled,false);assert.equal(settings.recoveryRequiresConnection,true);report.checks.push('recovered project remains disabled and requires explicit model connection; no business replay');
if(process.platform==='darwin'){const observer=await MainObserver.connect(await until(()=>log.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/)?.[1],'quit Inspector'));await observer.evaluate('setTimeout(()=>process.mainModule.require("electron").app.quit(),0);true');observer.close();}else await invoke('session.requestClose');report.exit=await Promise.race([exit,pause(20000).then(()=>null)]);assert.deepEqual(report.exit,{code:0,signal:null});await browser.disconnect();browser=null;
const verify=new DesktopHost(profile);try{const old=await verify.storage.getLocalRecord(original.id,'managed:draft:frontdesk');assert.equal(old?.value,'OLD_DRAFT_MUST_SURVIVE');await verify.requireProject(recovered.receipt.newProjectId);}finally{await verify.storage.db.close();}report.checks.push('old instance draft remains readable after normal exit and recovered registration verifies online');assert.deepEqual(report.errors,[]);report.ok=true;
}catch(e){report.error=e.stack;process.exitCode=1;await page?.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});}finally{await browser?.disconnect().catch(()=>{});if(child?.exitCode===null){child.kill('SIGTERM');await Promise.race([exit,pause(3000)]);}await fs.writeFile(path.join(out,'main.log'),log);await fs.writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
