// Isolated real-Electron acceptance for a restored document view whose file is
// gone: the surface keeps the honest "content failed" contract, but names the
// real reason, is closable from its header, and its 重试 runs the restore again
// so a file that comes back reopens in place. Real native Pi frontdesk and a
// loopback scripted provider (zero paid calls); no user project, profile or
// credential is touched.
// From apps/desktop: NOZELI_PI_NODE="$(command -v node)" NOZELI_OZONE=x11 \
//   node tests/desktop-stale-view-restore-live.mjs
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
const packagedBinary = process.env.NOZELI_TEST_BINARY;
const binary = packagedBinary || createRequire(import.meta.url)('electron');
const platformArgs = process.platform === 'linux'
  ? ['--ozone-platform=' + (process.env.NOZELI_OZONE || (process.env.DISPLAY ? 'x11' : process.env.WAYLAND_DISPLAY ? 'wayland' : 'headless'))]
  : [];
const out=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-stale-view-'));
const project=path.join(out,'project'),config=path.join(out,'config'),profile=path.join(config,'desktop');
await fs.mkdir(project);
const first='A FIRST LINE keeps a stable anchor.\nsecond line of a.\n';
await fs.writeFile(path.join(project,'a.txt'),first);
await fs.writeFile(path.join(project,'b.txt'),'B FIRST LINE keeps a stable anchor.\nsecond line of b.\n');
const host=new DesktopHost(profile),projectId=(await host.registerDirectory(project)).id;
const registered=await host.storage.requireRegistered(projectId);
registered.semanticInitializationEligible=false;
await host.storage.db.request(host.storage.catalog,'put',{collection:'instances',id:projectId,value:registered});
await host.storage.db.close();
const provider=await serve(()=>({text:'REPLY'}));
const port=await new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const value=server.address().port;server.close(()=>resolve(value));});});
const env={...process.env};
for(const key of Object.keys(env))if(key!=='XAUTHORITY'&&(/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)/.test(key)||/AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY|PRIVATE_?KEY/i.test(key)||['NODE_OPTIONS','ELECTRON_RUN_AS_NODE'].includes(key)))delete env[key];
Object.assign(env,{NOZELI_TEST_INSTANCE:'1',NOZELI_CONFIG_ROOT:config,NOZELI_USER_DATA:profile,NOZELI_DEBUG_PORT:String(port),NOZELI_HIDDEN:'0'});
const report={ok:false,out,checks:[],shots:[],scope:'Actual source Electron, native Pi frontdesk, real host admission; loopback scripted provider; isolated synthetic project; one clean restart with the project path'};
const missingMessage='原项目内容未能载入：上次打开的文件已不存在（a.txt）。';
let child,browser,log='',exited;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,label,ms=45000){
  const end=Date.now()+ms;
  while(Date.now()<end){
    if(child&&child.exitCode!==null)throw Error('App exited '+log.slice(-3000));
    const value=await fn().catch(()=>null);
    if(value)return value;
    await pause(80);
  }
  throw Error('Timeout '+label);
}
function check(name,ok,detail){report.checks.push({name,ok:!!ok,...(detail===undefined?{}:{detail})});}
const stage=async(label,run)=>{report.stage=label;try{return await run();}catch(error){error.message='['+label+'] '+error.message;throw error;}};
const isShell=()=>window.__nozeliReady===true&&window.__workspaceScope?.role==='shell';
const isStaleDocument=()=>window.__workspaceScope?.kind==='document'&&window.__workspaceScope.relPath==='a.txt';
const findPage=predicate=>(async()=>{for(const candidate of await browser.pages())if(await candidate.evaluate(predicate).catch(()=>false))return candidate;return null;})();
const pageWhere=predicate=>until(()=>findPage(predicate),predicate.name);
const watchErrors=page=>page.on('pageerror',e=>{(report.errors??=[]).push(e.message);});
async function launch(args){
  child=spawn(binary,[...(packagedBinary?[]:[path.join(source,'src/main/main.cjs')]),...platformArgs,...args],{cwd:source,env,stdio:['ignore','pipe','pipe']});
  exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
  for(const stream of [child.stdout,child.stderr])stream.on('data',bytes=>log+=bytes);
  return until(()=>puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:null}).catch(()=>null),'CDP');
}
const state=page=>page.evaluate(()=>{
  const shown=selector=>{const node=document.querySelector(selector);return Boolean(node&&!node.hidden&&node.getClientRects().length>0);};
  return {
    failure:shown('#save-failure'),
    message:(document.querySelector('#save-error')?.textContent||'').trim(),
    status:(document.querySelector('#save-status')?.textContent||'').trim(),
    retry:shown('#retry-save'),
    exportDraft:shown('#export-draft'),
    close:shown('#close-subject'),
    text:window.__nozeliInput?.text?.()||'',
    title:document.title,
  };
});
try{
  // ---- First run: leave a document view and a conversation to restore ------
  browser=await launch([]);
  const shell=await pageWhere(isShell);
  watchErrors(shell);
  if(await shell.$eval('#configuration-setup',node=>node.open).catch(()=>false))await shell.click('#configuration-cancel');
  const cfg=await shell.evaluate(()=>window.nozeli.invoke('config.status',{}));
  if(cfg.value?.choiceRequired)await shell.evaluate(()=>window.nozeli.invoke('config.initialize',{mode:'independent'}));
  await shell.evaluate(({url})=>window.nozeli.invoke('settings.providers.save',{operation:'create',provider:'stale-local',baseUrl:url,api:'openai-completions',models:[{id:'scripted'}],credential:{action:'replace',value:'nonsecret-local-fixture'}}),{url:provider.url});
  await shell.evaluate(()=>window.nozeli.invoke('settings.models.save',Object.fromEntries(['frontdesk','orchestrator','worker'].map(role=>[role,{model:{mode:'explicit',selector:'stale-local/scripted'},thinking:{mode:'native-default'}}]))));
  await shell.evaluate(({projectId})=>window.nozeli.invoke('managed.enable',{projectId}),{projectId});
  await shell.click('[data-project-id="'+projectId+'"]');
  await shell.waitForSelector('#file-tree [data-path="a.txt"]');
  await until(async()=>!(await shell.$eval('#workspace-open-conversation',node=>node.disabled).catch(()=>true)),'conversation opener ready');
  await shell.click('#workspace-open-conversation');
  await pageWhere(()=>window.__workspaceScope?.kind==='conversation');
  await shell.click('#file-tree [data-path="b.txt"]');
  const secondDocument = await pageWhere(()=>window.__workspaceScope?.kind==='document'&&window.__workspaceScope.relPath==='b.txt');
  await secondDocument.waitForFunction(()=>window.__nozeliInput?.text().startsWith('B FIRST LINE'));
  await shell.click('#file-tree [data-path="a.txt"]');
  const opened=await pageWhere(isStaleDocument);
  watchErrors(opened);
  await stage('first-open',()=>opened.waitForFunction(()=>(window.__nozeliInput?.text()||'').startsWith('A FIRST LINE'),{timeout:30000}));
  const firstExit=exited;
  await shell.evaluate(()=>window.nozeli.invoke('session.requestClose',{}));
  report.exitBeforeRestart=await Promise.race([firstExit,pause(30000).then(()=>null)]);
  assert.deepEqual(report.exitBeforeRestart,{code:0,signal:null},'clean app exit before the restart');

  // ---- The file disappears while the app is closed, then a restart ---------
  await pause(2500);
  await fs.rm(path.join(project,'a.txt'));
  await fs.rm(path.join(project,'b.txt'));
  browser=await launch([project]);
  const page=await pageWhere(isStaleDocument);
  watchErrors(page);
  await stage('stale-restore',()=>page.waitForFunction(()=>{const node=document.querySelector('#save-failure');return Boolean(node&&!node.hidden);},{timeout:30000}));
  await pause(600);
  const stale=await state(page);
  await page.waitForFunction(()=>document.querySelector('#toast')?.hidden,{timeout:8000}).catch(()=>{});
  await page.screenshot({path:path.join(out,'stale-view.png')});report.shots.push('stale-view.png');
  check('the failure names the real reason instead of "content never loaded"',stale.message===missingMessage,{message:stale.message});
  check('the status says the load failed, not that a save failed',stale.status==='载入失败',{status:stale.status});
  check('the surface still reports the honest failure to the host',await page.evaluate(async()=>{const result=await window.nozeli.invoke('workspace.bootstrap',{});return result.ok&&result.value.contentFailed===true;}).catch(()=>false));
  const scope=await page.evaluate(()=>({projectId:window.__workspaceScope.projectId,viewId:window.__workspaceScope.viewId}));
  const focus=await (await pageWhere(isShell)).evaluate(viewId=>window.nozeli.invoke('workspace.focus',{viewId}),scope.viewId);
  check('a failed surface still does not gain ready-gated admission',focus.ok===false&&focus.error?.code==='SURFACE_NOT_READY',{code:focus.error?.code});
  check('the header offers the normal close button',stale.close===true);
  check('重试 is offered and the meaningless 导出草稿 is not',stale.retry===true&&stale.exportDraft===false,{retry:stale.retry,exportDraft:stale.exportDraft});

  // Closing is a confirmed action: the header button must be live in the failed state too.
  await page.click('#close-subject');
  await page.waitForSelector('#action-confirmation[open]',{visible:true,timeout:10000});
  check('unresolved load failure still requires confirmation and cannot be skipped',await page.$eval('#action-confirmation-skip',n=>n.disabled&&!n.getClientRects().length));
  await page.click('#action-confirmation-cancel');
  await page.waitForSelector('#action-confirmation:not([open])',{timeout:10000});

  // ---- 重试 while the file is still gone: the same real reason -------------
  await page.click('#retry-save');
  await stage('retry-missing',async()=>{
    await page.waitForFunction(()=>document.querySelector('#save-failure').hidden,{timeout:10000}).catch(()=>{});
    await page.waitForFunction(()=>{const node=document.querySelector('#save-failure');return Boolean(node&&!node.hidden);},{timeout:30000});
  });
  await pause(400);
  const retried=await state(page);
  check('重试 with the file still gone reruns the restore and shows the same real reason',retried.message===missingMessage&&retried.close===true,{message:retried.message});
  await fs.mkdir(path.join(project,'a.txt'));
  await page.click('#retry-save');
  await stage('retry-unavailable',()=>page.waitForFunction(async()=>{
    const receipt=await window.nozeli.invoke('workspace.bootstrap',{});
    return receipt.ok&&receipt.value.initError?.code==='NOT_A_FILE'&&
      document.querySelector('#save-error')?.textContent.includes('Only regular files can be read or saved.');
  }));
  await fs.rmdir(path.join(project,'a.txt'));
  check('retry distinguishes an unavailable path from a missing file',true);

  // ---- The file comes back: 重试 reopens it in place -----------------------
  await fs.writeFile(path.join(project,'a.txt'),first);
  await page.click('#retry-save');
  const identity=()=>page.evaluate(async()=>{const result=await window.nozeli.invoke('workspace.bootstrap',{});return result.ok?result.value:{error:result.error?.message};}).catch(error=>({error:error.message}));
  await stage('retry-recovered',async()=>{
    await page.waitForFunction(()=>(window.__nozeliInput?.text()||'').startsWith('A FIRST LINE')&&document.querySelector('#save-failure').hidden,{timeout:45000});
    // The surface reports readiness to the host once the whole restore settled, not when the text first shows.
    await until(async()=>{const value=await identity();return value.contentFailed===false&&value.initError===null;},'recovered surface settles as ready',30000);
  });
  check('重试 after the file returns reopens the document and clears the failure',(await state(page)).failure===false);
  const recoveredFocus=await (await pageWhere(isShell)).evaluate(viewId=>window.nozeli.invoke('workspace.focus',{viewId}),scope.viewId);
  check('the recovered surface is ready again for the host',recoveredFocus.ok===true,{code:recoveredFocus.error?.code});
  await page.screenshot({path:path.join(out,'recovered-view.png')});report.shots.push('recovered-view.png');

  // ---- The restored view closes through its own header button --------------
  await page.click('#close-subject');
  await stage('closed',()=>until(async()=>page.isClosed()||!(await findPage(isStaleDocument)),'restored view closed'));
  check('the recovered clean view closes without extra confirmation',await page.isClosed()||!(await findPage(isStaleDocument)));

  const failed = await pageWhere(()=>window.__workspaceScope?.kind==='document'&&window.__workspaceScope.relPath==='b.txt');
  watchErrors(failed);
  await failed.waitForFunction(async()=>{
    const receipt=await window.nozeli.invoke('workspace.bootstrap',{});
    return receipt.ok&&receipt.value.contentFailed===true;
  });
  await failed.click('#close-subject');
  await failed.waitForSelector('#action-confirmation[open]',{visible:true});
  assert(await failed.$eval('#action-confirmation-skip',n=>n.disabled&&!n.getClientRects().length),'a failed load must not offer to skip future close checks');
  await failed.click('#action-confirmation-accept');
  await stage('close-missing',()=>until(async()=>failed.isClosed()||!(await findPage(()=>window.__workspaceScope?.kind==='document'&&window.__workspaceScope.relPath==='b.txt')),'failed document closed'));
  await assert.rejects(fs.stat(path.join(project,'b.txt')),{code:'ENOENT'});
  const reopenedChat = await pageWhere(()=>window.__workspaceScope?.kind==='conversation'&&window.__nozeliReady===true);
  await reopenedChat.waitForSelector('#composer:not([disabled]):not([readonly])',{visible:true});
  check('closing a still-missing document returns to the usable conversation and leaves its path absent',true);
  check('no renderer error was raised',(report.errors||[]).length===0,report.errors);
  const lastExit=exited;
  await (await pageWhere(isShell)).evaluate(()=>window.nozeli.invoke('session.requestClose',{}));
  report.exit=await Promise.race([lastExit,pause(30000).then(()=>null)]);
  assert.deepEqual(report.exit,{code:0,signal:null},'clean app exit');
  report.ok=report.checks.every(item=>item.ok);
}catch(error){report.error=error.stack;process.exitCode=1;}
finally{
  await fs.writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));
  await browser?.close().catch(()=>{});
  if(child&&child.exitCode===null){child.kill('SIGKILL');await exited?.catch(()=>{});}
  await provider.close?.().catch(()=>{});
  console.log(JSON.stringify({ok:report.ok,out,checks:report.checks.map(item=>({name:item.name,ok:item.ok})),error:report.error?report.error.split('\n').slice(0,2).join(' | '):undefined,stage:report.stage},null,1));
  if(!report.ok)process.exitCode=1;
}
