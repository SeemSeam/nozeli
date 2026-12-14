// Actual production Electron and host; synthetic credentials, loopback listing only.
import http from 'node:http';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import {observeResponses} from './response-observer.fixture.mjs';
const root=path.resolve(import.meta.dirname,'..'),out=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-provider-ui-'));
const config=path.join(out,'.Nozeli'),profile=path.join(config,'desktop');
const report={out,scope:'Actual Electron production renderer/host, isolated configuration and local listing; no inference',checks:[],screenshots:[],errors:[]};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const port=async()=>new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const value=server.address().port;server.close(()=>resolve(value));});});
const debugPort=await port(),inspectPort=await port();
const env={...process.env};for(const key of Object.keys(env))if(key!=='XAUTHORITY'&&(/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)/.test(key)||/AUTH|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY/i.test(key)))delete env[key];
Object.assign(env,{NOZELI_TEST_INSTANCE:'1',NOZELI_CONFIG_ROOT:config,NOZELI_USER_DATA:profile,NOZELI_DEBUG_PORT:String(debugPort),NOZELI_SHOT_DIR:out,NOZELI_HIDDEN:'0'});
const binary=process.env.NOZELI_TEST_BINARY||createRequire(import.meta.url)('electron');
const child=spawn(binary,[...(process.env.NOZELI_TEST_BINARY?[]:[path.join(root,'src/main/main.cjs')]),'--ozone-platform='+(process.env.NOZELI_OZONE||'wayland'),'--inspect='+inspectPort],{cwd:os.tmpdir(),env,stdio:['ignore','pipe','pipe']});
let browser,shell,observer,log='',launchError;child.on('error',error=>{launchError=error;});for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>log+=chunk);
const exit=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
async function until(fn,label){const end=Date.now()+90000;do{if(launchError)throw launchError;if(child.exitCode!==null||child.signalCode)throw Error('Electron exited during '+label+'\n'+log);const value=await fn();if(value)return value;await pause(80);}while(Date.now()<end);throw Error('Timeout '+label);}
async function call(op,payload={}){const result=await shell.evaluate((op,payload)=>nozeli.invoke(op,payload),op,payload);assert.equal(result.ok,true,op+': '+JSON.stringify(result.error));return result.value;}
async function tab(id){await shell.click('[data-settings-section="'+id+'"]');await shell.waitForSelector('#'+id+':not([hidden])');}
async function shot(label){await shell.screenshot({path:path.join(out,label+'.png')});report.screenshots.push(label+'.png');}
try{
 await until(async()=>{try{browser=await puppeteer.connect({browserURL:'http://127.0.0.1:'+debugPort,defaultViewport:null});return true;}catch{return false;}},'debug endpoint');
 shell=await until(async()=>{for(const page of await browser.pages()){if(await page.evaluate(()=>window.__workspaceScope?.role==='shell'&&window.__nozeliReady).catch(()=>false))return page;}},'production shell');
 shell.on('pageerror',error=>report.errors.push(error.stack));observer=await observeResponses(inspectPort);
 await call('config.initialize',{mode:'independent'});if(await shell.$eval('#configuration-setup',node=>node.open))await shell.click('#configuration-cancel');
 await call('session.resize',{width:985,height:900});await shell.setViewport({width:985,height:900});
 await shell.click('#open-settings');await tab('settings-provider');
 const provider='settings-ui-models',otherProvider='settings-ui-other';
 const fixtureModels=Array.from({length:80},(_,index)=>({id:'model-'+String(index+1).padStart(3,'0')}));
 for(const name of [provider,otherProvider])await call('settings.providers.save',{operation:'create',provider:name,baseUrl:'https://settings-ui.invalid/v1',api:'openai-completions',credential:{action:'replace',value:'synthetic-not-a-real-key'},models:name===provider?fixtureModels:[{id:'other-model'}]});
 await shell.waitForFunction(()=>!document.querySelector('[data-provider-refresh]').disabled);await shell.click('[data-provider-refresh]');await shell.waitForSelector('[data-provider-row="'+provider+'"]');await shot('provider-simple-list');
 const panel='[data-provider-model-panel="'+provider+'"]';await shell.click(panel+' summary');await shell.waitForSelector(panel+' [data-provider-model-list] li');assert.equal(await shell.$$eval(panel+' li',rows=>rows.length),80);await shot('provider-models-expanded');
 await shell.type(panel+' input[type="search"]','model-080');assert.equal(await shell.$$eval(panel+' li',rows=>rows.length),1);assert.equal(await shell.$eval(panel+' li [data-provider-model-id]',row=>row.textContent),'model-080');await shot('provider-models-filtered');report.checks.push('80 configured models and local search');
 await shell.click('[data-provider-edit="'+provider+'"]');await shell.waitForFunction(provider=>{const field=document.querySelector('[data-provider-api-form] [name="provider"]');return field?.value===provider&&field.readOnly;},{},provider);assert.equal(await shell.$eval('[data-provider-api-form] [name="key"]',node=>node.value),'');await shell.click('[data-provider-cancel-edit]');assert((await call('settings.providers.status')).sources.some(source=>source.provider===provider));report.checks.push('Edit icon opens the exact source without exposing credentials; cancel preserves the source');
 await call('settings.models.save',{frontdesk:{model:{mode:'explicit',selector:provider+'/model-001'},thinking:{mode:'native-default'}},orchestrator:{model:{mode:'native-default'},thinking:{mode:'native-default'}},worker:{model:{mode:'native-default'},thinking:{mode:'native-default'}}});
 const remove='[data-provider-remove="'+provider+'"]',confirm='[data-provider-confirm-remove="'+provider+'"]';
 await shell.click(remove);await shell.click(remove);assert.equal(await shell.$$eval('[data-provider-removal]',rows=>rows.length),1);
 await shell.click('[data-provider-remove="'+otherProvider+'"]');assert.equal(await shell.$$eval('[data-provider-removal]',rows=>rows.length),1);await shell.click(remove);
 await shell.click(confirm);await shell.waitForFunction(()=>!!document.querySelector('[data-provider-removal-error]')?.textContent&&!document.querySelector('[data-provider-confirm-remove]')?.disabled);
 assert.equal(await shell.$$eval('[data-provider-removal]',rows=>rows.length),1);await shell.click(remove);assert.equal(await shell.$$eval('[data-provider-confirm-remove]',rows=>rows.length),1);await shot('provider-referenced-remove-error');
 const statusRequests=(await observer.events()).filter(event=>event.op==='settings.providers.status').length;
 await shell.click('[data-provider-cancel-remove]');assert.equal(await shell.$$eval('[data-provider-removal]',rows=>rows.length),0);assert.equal((await observer.events()).filter(event=>event.op==='settings.providers.status').length,statusRequests);assert((await call('settings.providers.status')).sources.some(source=>source.provider===provider));report.checks.push('Singleton confirmation across repeated/cross-source/async attempts; real referenced rejection; local cancellation');
 await call('session.resize',{width:390,height:900});await shell.setViewport({width:390,height:900});await tab('settings-appearance');await shell.select('[data-appearance="theme"]','dark');await tab('settings-provider');await shell.waitForSelector('[data-provider-row="'+provider+'"]');await shell.waitForFunction(()=>!document.querySelector('[data-provider-refresh]').disabled);await shot('provider-narrow-dark');
 assert(await shell.$eval('#settings-provider',node=>node.scrollWidth<=node.clientWidth+1));await shell.click(remove);await shot('provider-narrow-confirm');assert(await shell.$eval('[data-provider-removal]',node=>node.scrollWidth<=node.clientWidth+1));await shell.click('[data-provider-cancel-remove]');report.checks.push('390px dark source list and removal confirmation fit content width');
 await call('settings.models.save',Object.fromEntries(['frontdesk','orchestrator','worker'].map(role=>[role,{model:{mode:'native-default'},thinking:{mode:'native-default'}}])));
 await shell.click(remove);await observer.hold('settings.providers.remove');await shell.click(confirm);await until(()=>observer.held('settings.providers.remove'),'held successful removal');await shell.$eval(remove,node=>node.click());assert.equal(await shell.$$eval('[data-provider-removal]',rows=>rows.length),1);assert(await shell.$eval(confirm,node=>node.disabled));await observer.release('settings.providers.remove');await shell.waitForFunction(provider=>!document.querySelector('[data-provider-row="'+provider+'"]'),{},provider);assert.equal(await shell.$$eval('[data-provider-removal]',rows=>rows.length),0);
 await call('settings.providers.remove',{provider:otherProvider,confirm:otherProvider});report.checks.push('Successful removal after clearing role references');
 const requests=[];
 const local=http.createServer((req,res)=>{
  requests.push([req.method,req.url,req.headers.authorization==='Bearer synthetic-ui-only']);
  res.setHeader('content-type','application/json');res.end(JSON.stringify({data:[{id:'new-model',context_length:64000,reasoning:true},{id:'embedding-only',type:'embedding'}]}));
 });
 local.listen(0,'127.0.0.1');await once(local,'listening');
 try{
  await shell.waitForFunction(()=>!document.querySelector('[data-provider-refresh]').disabled);
  if(!await shell.$eval('[data-provider-api-section]',el=>el.open))await shell.click('[data-provider-api-section] > summary');
  const form='[data-provider-api-form] ';
  await shell.type(form+'[name="baseUrl"]',`http://127.0.0.1:${local.address().port}/v1`);
  await shell.type(form+'[name="key"]','synthetic-ui-only');
  await shell.click(form+'button[type="submit"]');
  await shell.waitForFunction(()=>[...document.querySelectorAll('[data-provider-discovery]')].some(el=>el.textContent.includes('已更新'))&&!document.querySelector('[data-provider-refresh]').disabled);
  const status=await call('settings.providers.status'),auto=status.sources.find(s=>s.provider.startsWith('custom-'));
  assert.deepEqual(auto.models,[]);assert.deepEqual(status.models.filter(m=>m.provider===auto.provider).map(m=>m.id),['new-model']);
  const autoPanel='[data-provider-model-panel="'+auto.provider+'"]';
  await shell.click(autoPanel+' summary');await shell.waitForSelector(autoPanel+' [data-provider-pin="new-model"]');
  const center=()=>shell.$eval(autoPanel,el=>el.scrollIntoView({block:'center'}));
  assert.doesNotMatch(await shell.$eval(autoPanel,el=>el.textContent),/手动保留|手动与发现/);
  await center();await shot('provider-auto-discovered');
  await shell.click(autoPanel+' [data-provider-pin="new-model"]');
  await shell.waitForFunction(()=>document.querySelector('[data-provider-pin="new-model"]')?.textContent==='取消置顶');
  await tab('settings-models');await shell.waitForSelector('[data-default-role="frontdesk"] option[value="'+auto.provider+'/new-model"]');
  assert.equal((await call('settings.providers.status')).models.find(m=>m.provider===auto.provider).pinned,true);
  assert.deepEqual(requests,[['GET','/v1/models?limit=100',true]]);
  report.checks.push('Address and key only: live discovery, non-chat filtering, pin, role picker, no duplicate listing');
  const openPanel=async()=>{
   await tab('settings-provider');await shell.waitForSelector(autoPanel);
   await shell.waitForFunction(()=>!document.querySelector('[data-provider-refresh]').disabled);
   if(!await shell.$eval(autoPanel,el=>el.open))await shell.click(autoPanel+' > summary');
  };
  const block=autoPanel+' [data-provider-model-list] [data-provider-hide="new-model"]';
  const blocked=autoPanel+' [data-provider-blocked]',option='[data-default-role="frontdesk"] option[value="'+auto.provider+'/new-model"]';
  await openPanel();await shell.waitForSelector(block);await shell.click(block);await shell.waitForSelector(blocked);
  assert.equal(await shell.$(block),null);
  await tab('settings-models');assert.equal(await shell.$(option),null);
  await openPanel();await shell.click('[data-provider-refresh-source="'+auto.provider+'"]');
  await until(()=>requests.length>=2,'explicit source refresh');
  await shell.waitForFunction(()=>!document.querySelector('[data-provider-refresh]').disabled);
  const refreshed=await call('settings.providers.status');
  assert.deepEqual(refreshed.sources.find(s=>s.provider===auto.provider).hidden,['new-model']);
  assert.equal(refreshed.models.some(m=>m.provider===auto.provider),false);
  assert.equal(await shell.$(block),null);await shell.click(blocked+' summary');
  const restore=blocked+' [data-provider-hide="new-model"]';await shell.waitForSelector(restore,{visible:true});
  assert.equal(await shell.$eval(restore,el=>el.textContent),'解除屏蔽');
  await center();await shot('provider-blocked');
  assert(await shell.$eval('#settings-provider',node=>node.scrollWidth<=node.clientWidth+1));
  await shell.click(restore);await shell.waitForSelector(block);assert.equal(await shell.$(blocked),null);
  await tab('settings-models');await shell.waitForSelector(option);
  const restored=await call('settings.providers.status');
  assert.deepEqual(restored.sources.find(s=>s.provider===auto.provider).models,[]);
  assert.equal(restored.models.find(m=>m.provider===auto.provider&&m.id==='new-model').pinned,true);
  assert.deepEqual(requests,Array(2).fill(['GET','/v1/models?limit=100',true]));
  report.checks.push('Block removes the model from browsing and role choices across refresh; restore preserves the pin');
 }finally{local.closeAllConnections();local.close();}
 assert.deepEqual(report.errors,[]);observer.close();observer=null;await call('session.requestClose');const closed=await Promise.race([exit,pause(15000).then(()=>null)]);assert.equal(closed?.code,0);report.checks.push('Normal production exit0');report.pass=true;
}catch(error){report.failure=error.stack;process.exitCode=1;await shell?.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});}
finally{observer?.close();await browser?.disconnect();if(child.exitCode===null&&!child.signalCode){child.kill('SIGTERM');await Promise.race([exit,pause(5000)]);if(child.exitCode===null&&!child.signalCode){child.kill('SIGKILL');await exit;}}await fs.writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));await fs.writeFile(path.join(out,'electron.log'),log);console.log(JSON.stringify(report,null,2));}
