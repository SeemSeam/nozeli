import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import {prepareFrozenWorkflow} from './desktop-frozen-workflow.fixture.mjs';

const root = path.resolve(import.meta.dirname, '..');
const out = await fs.mkdtemp(path.join(os.tmpdir(), 'nozeli-frozen-versions-'));
const fixture = await prepareFrozenWorkflow(out, {secondVersion:true});
const port = await new Promise(resolve => {
  const server = createServer().listen(0,'127.0.0.1',()=>{const {port}=server.address();server.close(()=>resolve(port));});
});
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key === 'XAUTHORITY' || !/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)|AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY/i.test(key)));
Object.assign(env,{NOZELI_TEST_INSTANCE:'1',NOZELI_HIDDEN:'0',NOZELI_CONFIG_ROOT:fixture.configRoot,NOZELI_USER_DATA:fixture.profile,NOZELI_DEBUG_PORT:String(port)});
const ozone=process.env.NOZELI_OZONE||'x11';
const installed = process.env.NOZELI_TEST_BINARY;
const child=spawn(installed || createRequire(import.meta.url)('electron'),[...(installed ? [] : [root]),`--ozone-platform=${ozone}`],{env,stdio:'ignore'});
const exited=new Promise(resolve=>child.once('exit',resolve));
let browser;
async function until(fn,label){
  for(let i=0;i<160;i++){const value=await fn();if(value)return value;await delay(75);}
  throw Error(label);
}
function invoke(page,op,payload){return page.evaluate((op,payload)=>window.nozeli.invoke(op,payload),op,payload);}
async function call(page,op,payload){const result=await invoke(page,op,payload);assert(result.ok,JSON.stringify(result.error));return result.value;}
async function surface(matches){return until(async()=>{
  for(const page of await browser.pages()){
    const scope=await page.evaluate(()=>window.__nozeliReady&&window.__workspaceScope).catch(()=>null);
    if(scope&&matches(scope))return page;
  }
}, 'Native surface did not become ready');}

try {
  browser=await until(()=>puppeteer.connect({browserURL:`http://127.0.0.1:${port}`,defaultViewport:null}).catch(()=>null),'Electron CDP');
  const shell=await surface(scope=>scope.role==='shell');
  if(await shell.$eval('#configuration-setup',dialog=>dialog.open))await shell.locator('#configuration-cancel').click();
  const projectId=fixture.a.id;
  await shell.locator(`[data-project-id=${JSON.stringify(projectId)}]`).click();
  await shell.waitForSelector('#file-tree [data-path="reading.txt"]',{visible:true});
  const {layout}=await call(shell,'workspace.snapshot',{projectId});
  const target={projectId,...fixture.second};
  await call(shell,'workspace.command',{projectId,expectedRevision:layout.revision,requestKey:randomUUID(),command:{type:'open',view:{kind:'diff',resourceId:randomUUID(),viewState:{target,title:'Diff'}}}});
  const page=await surface(scope=>scope.kind==='diff');
  const picker='.frozen-diff-baseline';
  await page.waitForSelector(`${picker}:enabled`,{visible:true,timeout:5000}).catch(async error=>{
    const message=await page.$eval('.frozen-change-reader',node=>node.querySelector('pre')?.textContent||node.innerText).catch(()=>null);
    throw new Error(`无法打开版本选择 ${out} ${message}`,{cause:error});
  });
  const expectedCandidate='Second published version in the same work.';
  const expectPair=left=>page.waitForFunction(([left,right])=>{
    const a=document.querySelector('.cm-merge-a .cm-content'),b=document.querySelector('.cm-merge-b .cm-content');
    return a?.textContent.trim()===left&&b?.textContent.trim()===right;
  },{timeout:7000},[left,expectedCandidate]);
  assert.equal(await page.$eval(picker,node=>node.selectedOptions[0].textContent),'初始输入');
  await expectPair('Committed input from the real Git object.');
  for (const [baseline,left] of [[fixture.changeSetId,'Committed candidate retained independently.'],['current','Committed candidate retained independently.'],['initial','Committed input from the real Git object.']]) {
    await page.select(picker,baseline);
    await page.waitForFunction(([selector,value])=>{
      const select=document.querySelector(selector);
      return select?.value===value&&!select.disabled;
    },{timeout:5000},[picker,baseline]);
    await expectPair(left);
  }
  assert.equal((await invoke(page,'managed.changes.compare',{...target,baseline:'missing'})).ok,false);
  assert.equal((await invoke(page,'managed.changes.compare',{projectId,changeSetId:fixture.changeSetId,fileId:fixture.fileId})).ok,false);
  await page.screenshot({path:path.join(out,'initial-versus-candidate.png')});
  console.log(JSON.stringify({ok:true,out}));
} finally {
  await browser?.disconnect();
  child.kill('SIGTERM');
  if(!await Promise.race([exited.then(()=>true),delay(1500).then(()=>false)]))child.kill('SIGKILL');
}
