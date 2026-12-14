// Component-only browser regression (convention: tests/frozen-files-state.test.mjs).
// A real Electron window runs the production renderer module
// src/renderer/provider-settings.mjs unchanged, against a scripted invoke double
// whose settings.providers.status replies are caller-controlled promises and
// values. Scope: UI interaction units only — slow refresh and refresh failure
// are simulated at the declared IPC status boundary, so this file explicitly
// does NOT exercise the private OMP CLI, host persistence, or any model request
// and claims no CLI/backend evidence (tests/model-menu-interaction-check.mjs is
// the real-app script, and backend save validation stays in
// tests/provider-settings.test.mjs).
// User-visible regressions covered:
//  1. first load stays loading: native selects cannot be opened, save unavailable;
//  2. first-load failure keeps the surface explicit (status text changes) and
//     retryable, then a good catalog recovers it;
//  3. success with an empty catalog keeps selects and save disabled and a real
//     save click persists nothing;
//  4. pending refresh over an already-loaded catalog keeps the native selects
//     clickable and keyboard-editable (the reported settings regression);
//  5. releasing the SAME catalog while a native menu is open keeps that menu
//     open until the user presses Enter/Escape;
//  6. a failed refresh preserves the loaded catalog, every dirty selection and
//     an operable save;
//  7. a later successful refresh with a different catalog never clobbers dirty
//     input (kept via an in-list fallback option) and rebuilds a focused select
//     only after it loses focus;
//  8. save captures the full three-role payload before freezing the selects,
//     blocks duplicate submits and external refresh while busy, and restores;
//  9. save started while a refresh is pending still submits exactly the frozen
//     snapshot, after that refresh settles, exactly once.
// Run: node --test tests/provider-settings-refresh-interaction.test.mjs
// (needs a display; NOZELI_TEST_OZONE overrides the wayland default,
//  NOZELI_TEST_VISIBLE=0 hides the window but native menu scenes need it shown).
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import puppeteer from 'puppeteer-core';

const root=path.resolve(import.meta.dirname,'..'),out=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-provider-refresh-'));
const report={out,kind:'provider-settings-refresh-interaction',scope:'renderer-component-only: real Electron window, production provider-settings module, scripted invoke double; not CLI/host/model evidence',scenes:[],screenshots:[],errors:[]};
const port=await new Promise(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const value=server.address().port;server.close(()=>resolve(value));});});
const moduleUrl=pathToFileURL(path.join(root,'src','renderer','provider-settings.mjs')).href;

// The page below owns the scripted invoke double. statusState is the current
// truthful reply; holdStatus() defers the next status reply until the Node side
// resolves or rejects it, which is how slow/failed refreshes are made
// deterministic. armSave() holds settings.models.save in flight the same way.
const pageScript=`
import {mountProviderSettings} from ${JSON.stringify(moduleUrl)};
const state={catalog:[],defaults:{},sources:[]};
const log=[];
window.__ps={calls:log,mounts:[],armed:null,saveHold:null,
  setState(value){Object.assign(state,value);},
  holdStatus(){window.__ps.armed=new Promise((resolve,reject)=>{window.__ps.resolveStatus=value=>{window.__ps.armed=null;resolve(value);};window.__ps.rejectStatus=message=>{window.__ps.armed=null;reject(new Error(message));};});},
  armSave(){window.__ps.saveHold=new Promise(resolve=>{window.__ps.releaseSave=()=>resolve();});}};
const invoke=async(op,p={})=>{
  log.push({op,args:structuredClone(p),seq:log.length});
  if(op==='admin.status')return {ok:true,value:{model:null,effort:null,configRevision:0,busy:false,models:structuredClone(state.catalog)}};
  if(['settings.providers.status','settings.providers.refresh'].includes(op)){
    if(op==='settings.providers.refresh'&&state.online){await Promise.resolve();Object.assign(state,state.online);state.online=null;}
    if(window.__ps.armed)await window.__ps.armed;
    return {ok:true,value:{sources:structuredClone(state.sources),models:structuredClone(state.catalog),defaults:structuredClone(state.defaults),defaultsVersion:state.version,modelSync:state.sync??{applied:0,pending:0,failed:[]},login:structuredClone(state.login??null),nativeRefreshError:op==='settings.providers.refresh'?state.nativeError:undefined}};
  }
  if(op==='settings.models.save'){
    if(p.expectedVersion!==state.version)return {ok:false,error:{code:'SETTINGS_CONFLICT',message:'其他窗口已保存'}};
    const {expectedVersion,...roles}=p;state.defaults=structuredClone(roles);
    if(window.__ps.saveHold)await window.__ps.saveHold;
    return {ok:true,value:{saved:true,defaultsVersion:state.version,modelSync:{applied:0,pending:0,failed:[],sessions:[]}}};
  }
  if(op==='settings.providers.discover')return {ok:true,value:state.discovery??{status:'succeeded',models:[{id:'service-only-model'}],fetchedAt:'2026-01-01T00:00:00.000Z'}};
  if(op==='settings.providers.save'){
    if(!state.saveSources)return {ok:false,error:{message:'synthetic write failure'}};
    const previous=state.sources.find(row=>row.provider===p.provider);
    if(previous?.revision!==p.expectedRevision)throw Error('synthetic source revision conflict');
    const {credential,operation,expectedRevision,...data}=p;
    const source={...previous,...structuredClone(data),type:'api',revision:(expectedRevision??0)+1,credential:{configured:true},discovery:previous?.discovery??{status:'none'}};
    state.sources=[...state.sources.filter(row=>row.provider!==p.provider),source];
    return {ok:true,value:{source:structuredClone(source),saved:true,revision:source.revision}};
  }
  if(op==='settings.providers.nativeKeyProviders')return {ok:true,value:[{id:'first',name:'First'},{id:'second',name:'Second'}]};
  if(op==='settings.login.providers')return {ok:true,value:[{id:'account',name:'Account'}]};
  if(op==='settings.login.start'){
    state.login={id:'session-one',state:'running',output:'授权中'};
    return {ok:true,value:structuredClone(state.login)};
  }
  if(op==='settings.login.status'){
    const previous=structuredClone(state.login);
    await new Promise(resolve=>{window.__ps.releasePoll=resolve;});
    return {ok:true,value:previous};
  }
  if(op==='settings.login.cancel'){
    if(p.id!==state.login.id)throw Error('wrong account');
    state.login={id:p.id,state:'cancelled',output:'已取消'};
    return {ok:true,value:structuredClone(state.login)};
  }
  return {ok:false,error:{message:'unexpected operation '+op}};
};
window.__ps.mount=()=>{
  for(const mounted of window.__ps.mounts){mounted.providers.remove();mounted.models.remove();}
  const providers=document.createElement('section'),models=document.createElement('section');
  document.body.append(providers,models);
  const api=mountProviderSettings({invoke,providers,models});
  window.__ps.mounts.push({providers,models,api});
};
window.__psReady=true;`;
await fs.writeFile(path.join(out,'index.html'),'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>provider-settings 组件交互回归</title><script>window.__earlyErrors=[];window.addEventListener("error",e=>window.__earlyErrors.push(String(e.error&&e.error.stack||e.message)));window.addEventListener("unhandledrejection",e=>window.__earlyErrors.push(String(e.reason&&e.reason.stack||e.reason)));</script><style>body{font:14px/1.6 system-ui;margin:12px}section{border:1px solid #999;padding:10px;margin:8px 0}label{display:block;margin:6px 0}select,button{font:inherit;padding:4px 10px;min-width:220px}button{min-width:120px}</style><button id="focus-sink" type="button">focus sink</button><script type="module">'+pageScript+'</script></body></html>','utf8');
await fs.writeFile(path.join(out,'main.cjs'),`const {app,BrowserWindow}=require('electron');app.whenReady().then(()=>{const win=new BrowserWindow({show:${process.env.NOZELI_TEST_VISIBLE!=='0'},width:980,height:780,webPreferences:{contextIsolation:true,nodeIntegration:false}});win.loadFile(${JSON.stringify(path.join(out,'index.html'))});});app.on('window-all-closed',()=>app.quit());`);
// Wayland + this Electron's Vulkan backend crashes the GPU process before any
// module evaluates (the product app composites in software for the same
// reason); the window stays shown by default because the native select menu
// scenes need a realized window.
const logFile=createWriteStream(path.join(out,'main.log'));
const child=spawn(createRequire(import.meta.url)('electron'),[path.join(out,'main.cjs'),'--remote-debugging-port='+port,'--ozone-platform='+(process.env.NOZELI_TEST_OZONE||'wayland'),'--user-data-dir='+path.join(out,'profile'),'--disable-gpu','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows'],{cwd:root,stdio:['ignore','pipe','pipe']});
let mainLog='',browser,page;for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{mainLog+=chunk;logFile.write(chunk);});
const exited=new Promise(resolve=>child.once('exit',resolve));
const tick=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,label,timeout=8000){const end=Date.now()+timeout;do{if(child.exitCode!==null||child.signalCode)throw Error('Electron exited during '+label+'\n'+mainLog);const value=await fn();if(value)return value;await tick(60);}while(Date.now()<end);throw Error('timeout: '+label);}
const quiet=async(ms=160)=>{await tick(ms);};
const ROLES=['frontdesk','orchestrator','worker'];
const dom=()=>page.evaluate(()=>{
  const pick=role=>document.querySelector('[data-default-role="'+role+'"]');
  const openState=select=>{try{return select.matches(':open');}catch{return null;}};
  return {calls:window.__ps.calls.map(call=>({op:call.op,seq:call.seq,args:call.args})),
    selects:Object.fromEntries(['frontdesk','orchestrator','worker'].map(role=>{const select=pick(role);return [role,{disabled:select.disabled,value:select.value,labels:[...select.options].map(option=>option.textContent),options:[...select.options].map(option=>option.value),open:openState(select),focused:document.activeElement===select}];})),
    saveDisabled:document.querySelector('[data-role-model-form] button[type="submit"]').disabled,
    refreshDisabled:document.querySelector('[data-model-refresh]').disabled,
    catalog:document.querySelector('[data-model-catalog-status]').textContent};
});
const counts=state=>({status:state.calls.filter(call=>['settings.providers.status','settings.providers.refresh'].includes(call.op)).length,save:state.calls.filter(call=>call.op==='settings.models.save').length});
const setState=value=>page.evaluate(value=>window.__ps.setState(value),{...value,...(value.defaults?{defaults:Object.fromEntries(Object.entries(value.defaults).map(([role,entry])=>[role,typeof entry==='string'?{model:entry?{mode:'explicit',selector:entry}:{mode:'native-default'},thinking:{mode:'native-default'}}:entry]))}:{})});
const holdStatus=()=>page.evaluate(()=>window.__ps.holdStatus());
const resolveStatus=payload=>page.evaluate(payload=>window.__ps.resolveStatus(payload),payload);
const rejectStatus=message=>page.evaluate(message=>window.__ps.rejectStatus(message),message);
const armSave=()=>page.evaluate(()=>window.__ps.armSave());
const releaseSave=()=>page.evaluate(()=>window.__ps.releaseSave());
const freshMount=async state=>{await setState(state);await page.evaluate(()=>window.__ps.mount());await quiet(60);return dom();};
const menuOpenState=async role=>{
  const pseudo=await page.evaluate(role=>{const select=document.querySelector('[data-default-role="'+role+'"]');try{return select.matches(':open');}catch{return null;}},role);
  if(pseudo!==null)return {open:pseudo,via:':open'};
  const cdp=await page.createCDPSession();await cdp.send('Accessibility.enable');const tree=await cdp.send('Accessibility.getFullAXTree');await cdp.detach();
  const labels={frontdesk:'前台',orchestrator:'主控',worker:'工作助手'};
  const node=tree.nodes.find(candidate=>candidate.role?.value==='combobox'&&String(candidate.name?.value??'').includes(labels[role]));
  return {open:node?node.properties?.find(property=>property.name==='expanded')?.value?.value===true:null,via:'ax-expanded'};
};
const clickSelect=async role=>{await page.click('[data-default-role="'+role+'"]');};
const keys=async list=>{for(const key of list){await page.keyboard.press(key);await tick(50);}};
// Commit wait shared by pick() and the open-menu scene: the value must be the
// keyboard-committed one AND the native menu closed. A concurrent GUI run can
// steal window focus mid-pick: Chromium closes the popup, the remaining keys
// then edit the closed select directly (still the keyboard edit under test),
// and the trailing Enter re-opens the popup over the already committed value.
// One re-press of the same commit key closes it the way a user would; if the
// keyboard commit itself never happened the rescue never fires and this still
// times out, so no assertion is weakened.
const untilCommitted=async(role,expected,label)=>{
  let rescuePressed=false;
  await until(async()=>{
    const state=await dom();
    if(!rescuePressed&&state.selects[role].value===expected&&state.selects[role].open===true){rescuePressed=true;await page.keyboard.press('Enter');return false;}
    return state.selects[role].value===expected&&state.selects[role].open!==true;
  },label);
};
// Real user pick: click the native select, confirm the popup is actually open,
// navigate with the keyboard, commit with Enter, then confirm the committed value.
const pick=async(role,list,expected,label)=>{
  await clickSelect(role);
  await until(async()=>(await menuOpenState(role)).open===true,label+': menu opens for '+role);
  await keys(list);
  await untilCommitted(role,expected,label+': committed '+role+'='+expected);
  const state=await dom();assert.equal(state.selects[role].value,expected,label+': '+role+' value');return state;
};
const clickSave=()=>page.click('[data-role-model-form] button[type="submit"]');
const clickRefresh=()=>page.click('[data-model-refresh]');
const blurFocus=()=>page.click('#focus-sink');
const shot=async name=>{await page.screenshot({path:path.join(out,name+'.png')});report.screenshots.push(name+'.png');};

const entry=(selector,provider,id)=>({selector,provider,id,name:id,credentialConfigured:true,catalogSource:'native',entitlement:'unknown',thinking:{supported:false,levels:null,source:'native-model-definition'}});
const ALPHA=['alpha/m-one','alpha/m-two','alpha/m-three'].map(id=>entry(id,'alpha',id.slice(6)));
const BETA=['beta/b-one','beta/b-two'].map(id=>entry(id,'beta',id.slice(5)));
const SOURCES_ALPHA=[{provider:'alpha',revision:1,type:'api',credential:{configured:true,kind:'api-key'},baseUrl:'https://alpha.invalid/v1',models:[],discovery:{status:'none'}}];
const SOURCES_BETA=[{provider:'beta',revision:1,type:'api',credential:{configured:true,kind:'api-key'},baseUrl:'https://beta.invalid/v1',models:[],discovery:{status:'none'}}];
const payload=(catalog,defaults,sources)=>({sources,models:catalog,defaults:Object.fromEntries(Object.entries(defaults).map(([role,selector])=>[role,{model:selector?{mode:'explicit',selector}:{mode:'native-default'},thinking:{mode:'native-default'}}])),modelSync:{applied:0,pending:0,failed:[],sessions:[]},login:null});
try{
  const nestedDefaults=flat=>Object.fromEntries(Object.entries(flat).map(([role,selector])=>[role,{model:selector?{mode:'explicit',selector}:{mode:'native-default'},thinking:{mode:'native-default'}}]));  for(let attempt=0;attempt<150&&!browser;attempt++){try{browser=await puppeteer.connect({browserURL:'http://127.0.0.1:'+port,defaultViewport:null,protocolTimeout:15000});}catch{if(child.exitCode!==null)throw Error(mainLog);await tick(100);}}
  assert(browser,'debug connection');
  page=await until(async()=>{for(const candidate of await browser.pages()){if(await candidate.evaluate(()=>document.readyState==='complete').catch(()=>false))return candidate;}return null;},'fixture page loaded');
  page.on('pageerror',error=>report.errors.push(String(error.stack||error)));
  await until(async()=>await page.evaluate(()=>window.__psReady===true&&!window.__earlyErrors.length).catch(()=>false),'production module mounted');
  // 1. first load: loading placeholders, nothing openable, save unavailable.
  let state=await freshMount({catalog:ALPHA,defaults:{frontdesk:'alpha/m-one',orchestrator:'',worker:'alpha/m-two'},sources:SOURCES_ALPHA});
  for(const role of ROLES){assert.equal(state.selects[role].disabled,true,role+' disabled while first load pending');assert.deepEqual(state.selects[role].options,[''],role+' has only the loading option');}
  assert.equal(state.saveDisabled,true,'save unavailable before the first catalog');
  const loadingText=state.catalog;assert.ok(loadingText.length>0,'catalog status announces the initial load');
  await clickSelect('frontdesk');await quiet();
  state=await dom();assert.notEqual(state.selects.frontdesk.open,true,'a disabled native select cannot be opened');
  await holdStatus();await clickRefresh();
  state=await dom();for(const role of ROLES)assert.equal(state.selects[role].disabled,true,role+' stays disabled while the very first refresh is pending');
  // 2. first-load failure is explicit and retryable, then recovers.
  await rejectStatus('SYNTHETIC_FIRST_STATUS_FAILURE');
  await quiet();
  state=await dom();
  for(const role of ROLES)assert.equal(state.selects[role].disabled,true,role+' still disabled after a first-load failure');
  assert.equal(state.saveDisabled,true,'save stays unavailable after a first-load failure');
  assert.notEqual(state.catalog,loadingText,'failure replaces the loading announcement');
  assert.equal(state.refreshDisabled,false,'retry stays available after a first-load failure');
  await shot('first-load-failure');
  await clickRefresh();await until(async()=>{const current=await dom();return current.selects.frontdesk.options.length===4;},'good catalog recovers the surface');
  state=await dom();
  // 3. good catalog: defaults applied, native selects operable, save available.
  assert.deepEqual(state.selects.frontdesk.options,['','alpha/m-one','alpha/m-two','alpha/m-three']);
  assert.equal(state.selects.frontdesk.value,'alpha/m-one','frontdesk adopts the saved default');
  assert.equal(state.selects.orchestrator.value,'','orchestrator keeps the follow-native placeholder');
  assert.equal(state.selects.worker.value,'alpha/m-two','worker adopts the saved default');
  assert.ok(state.selects.frontdesk.labels[1].includes('alpha'),'option text shows its provider');
  for(const role of ROLES)assert.equal(state.selects[role].disabled,false,role+' operable with a loaded catalog');
  assert.equal(state.saveDisabled,false,'save available with a loaded catalog');
  const loadedText=state.catalog;
  // 4. pending refresh over the loaded catalog keeps selects clickable/editable.
  await holdStatus();const beforeStatus=counts(state).status;await clickRefresh();
  state=await dom();
  for(const role of ROLES)assert.equal(state.selects[role].disabled,false,role+' must stay clickable while a refresh is pending');
  assert.equal(state.saveDisabled,false,'save must stay available while a refresh is pending');
  assert.equal(counts(state).status,beforeStatus+1,'exactly one pending status request');
  await pick('frontdesk',['Home','End','Enter'],'alpha/m-three','pending refresh edit');
  await shot('pending-refresh-edit');
  // 5. same-catalog reply while a native menu is open keeps the menu open.
  await clickSelect('orchestrator');
  await until(async()=>(await menuOpenState('orchestrator')).open===true,'menu opens for orchestrator during pending refresh');
  await resolveStatus(payload(ALPHA,{frontdesk:'alpha/m-one',orchestrator:'',worker:'alpha/m-two'},SOURCES_ALPHA));
  await quiet();
  state=await dom();
  assert.equal(state.selects.orchestrator.open,true,'an identical catalog reply must not close the open native menu');
  assert.equal(state.selects.orchestrator.disabled,false,'select stays operable across the identical reply');
  await keys(['Home','ArrowDown','Enter']);
  await untilCommitted('orchestrator','alpha/m-one','user commits the still-open menu');
  await shot('same-catalog-menu-survives');
  // 6. failed refresh preserves the loaded catalog and dirty selections.
  await holdStatus();await clickRefresh();
  await pick('worker',['Home','ArrowDown','Enter'],'alpha/m-one','edit before failure');
  await rejectStatus('SYNTHETIC_REFRESH_FAILURE');
  await quiet();
  state=await dom();
  for(const role of ROLES)assert.equal(state.selects[role].disabled,false,role+' must stay operable after a failed refresh over a loaded catalog');
  assert.equal(state.saveDisabled,false,'save must stay available after a failed refresh');
  assert.equal(state.selects.frontdesk.value,'alpha/m-three','dirty frontdesk choice survives the failure');
  assert.equal(state.selects.orchestrator.value,'alpha/m-one','dirty orchestrator choice survives the failure');
  assert.equal(state.selects.worker.value,'alpha/m-one','dirty worker choice survives the failure');
  assert.notEqual(state.catalog,loadedText,'failure is announced');
  assert.equal(state.refreshDisabled,false,'retry stays available after a failed refresh');
  await shot('failed-refresh-keeps-catalog');
  // 7. later success with a different catalog: dirty input kept, focused select rebuilt only after blur.
  await setState({catalog:BETA,defaults:{frontdesk:'alpha/m-one',orchestrator:'',worker:'alpha/m-two'},sources:SOURCES_BETA});
  await holdStatus();
  await clickRefresh();
  await clickSelect('worker');
  await keys(['Escape']);
  await resolveStatus(payload(BETA,{frontdesk:'alpha/m-one',orchestrator:'',worker:'alpha/m-two'},SOURCES_BETA));
  await page.waitForSelector('[data-default-provider="frontdesk"] option[value="beta"]');
  await quiet();
  state=await dom();
  assert.equal(state.selects.frontdesk.value,'alpha/m-three','dirty frontdesk value survives the catalog change');
  assert.equal(state.selects.orchestrator.value,'alpha/m-one','dirty orchestrator value survives the catalog change');
  assert.equal(state.selects.worker.focused,true,'worker still holds focus after its keyboard pick');
  assert.deepEqual(state.selects.worker.options,['','alpha/m-one','alpha/m-two','alpha/m-three'],'a focused select is not rebuilt mid-interaction');
  await blurFocus();await quiet();
  state=await dom();
  assert.equal(state.selects.worker.value,'alpha/m-one','dirty worker value still kept after the deferred rebuild');
  for(const role of ROLES)assert.equal(state.selects[role].disabled,false,role+' operable after the successful refresh');
  await shot('refresh-keeps-dirty');
  // 8. save freezes the submitted payload, blocks duplicates and refresh, restores.
  const submitted={frontdesk:'alpha/m-three',orchestrator:'alpha/m-one',worker:'alpha/m-one'};
  const statusBeforeSave=counts(state).status;
  await armSave();await clickSave();
  await until(async()=>counts(await dom()).save===1,'save request starts');
  state=await dom();
  for(const role of ROLES)assert.equal(state.selects[role].disabled,true,role+' frozen while the save is in flight');
  assert.equal(await page.evaluate(()=>window.__ps.mounts.at(-1).api.dirtySection()),'settings-models');
  assert.equal(state.saveDisabled,true,'save button disabled while busy');
  const saveCall=state.calls.filter(call=>call.op==='settings.models.save')[0];
  assert.deepEqual(saveCall.args,nestedDefaults(submitted),'the payload carries all three role model+thinking values captured before the freeze');
  await clickSave();await clickRefresh();await quiet();
  state=await dom();
  assert.equal(counts(state).save,1,'a real second submit during busy flight is refused');
  assert.equal(counts(state).status,statusBeforeSave,'an external refresh during a busy save is refused');
  await releaseSave();await quiet();
  state=await dom();
  for(const role of ROLES)assert.equal(state.selects[role].disabled,false,role+' restored after the save settles');
  assert.equal(state.saveDisabled,false,'save button restored after the save settles');
  assert.equal(state.refreshDisabled,false,'refresh button restored after the save settles');
  assert.deepEqual({frontdesk:state.selects.frontdesk.value,orchestrator:state.selects.orchestrator.value,worker:state.selects.worker.value},submitted,'committed values remain after the save');
  await shot('save-busy-restored');
  // 9. save started during a pending refresh submits the frozen snapshot, once, after the refresh.
  await holdStatus();await clickRefresh();
  const savesBeforePending=counts(state).save;
  await page.select('[data-default-provider="frontdesk"]','beta');
  await pick('frontdesk',['Home','ArrowDown','ArrowDown','Enter'],'beta/b-two','edit during pending refresh before save');
  await armSave();await clickSave();
  await quiet();
  state=await dom();
  assert.equal(counts(state).save,savesBeforePending,'the save waits for the in-flight refresh instead of racing it');
  for(const role of ROLES)assert.equal(state.selects[role].disabled,true,role+' frozen while save waits for the refresh');
  await resolveStatus(payload(BETA,{frontdesk:'alpha/m-three',orchestrator:'alpha/m-one',worker:'alpha/m-one'},SOURCES_BETA));
  await until(async()=>counts(await dom()).save===savesBeforePending+1,'save runs after the refresh settles');
  state=await dom();
  const lateSave=state.calls.filter(call=>call.op==='settings.models.save').at(-1);
  assert.deepEqual(lateSave.args,nestedDefaults({frontdesk:'beta/b-two',orchestrator:'alpha/m-one',worker:'alpha/m-one'}),'the frozen snapshot is submitted, not the refreshed defaults');
  await releaseSave();await quiet();
  state=await dom();
  assert.deepEqual({frontdesk:state.selects.frontdesk.value,orchestrator:state.selects.orchestrator.value,worker:state.selects.worker.value},{frontdesk:'beta/b-two',orchestrator:'alpha/m-one',worker:'alpha/m-one'},'saved values are what the user submitted');
  for(const role of ROLES)assert.equal(state.selects[role].disabled,false,role+' restored after the sequenced save');
  await shot('save-waits-refresh');
  // 10. empty catalog on a fresh surface: selects stay closed; a save click can only clear to native-default and never invents a selection.
  state=await freshMount({catalog:[],defaults:{},sources:SOURCES_ALPHA});
  const callsAtMount=state.calls.length;
  const savesAtMount=counts(state).save;
  await clickRefresh();
  await until(async()=>{const current=await dom();return current.catalog!==loadingText&&current.selects.frontdesk.disabled;},'empty catalog settles');
  await quiet();
  state=await dom();
  for(const role of ROLES)assert.equal(state.selects[role].disabled,true,role+' disabled with an empty catalog');
  assert.equal(state.saveDisabled,true,'no catalog or stored defaults means nothing can be submitted');
  await clickSave();await quiet();
  state=await dom();
  assert(state.calls.slice(callsAtMount).every(call=>['settings.providers.status','settings.providers.refresh','admin.status'].includes(call.op)),'refresh and disabled save never modify configuration or run inference');
  assert.equal(counts(state).save,savesAtMount,'no model selection is ever submitted from an empty catalog (user did not change any role)');
  await shot('empty-catalog-not-savable');
  const capabilityCatalog=[{...ALPHA[0],thinking:{supported:true,levels:['off','low'],source:'native-model-definition'}},{...ALPHA[1],thinking:{supported:true,levels:['off','high'],source:'native-model-definition'}}];
  await freshMount({catalog:capabilityCatalog,defaults:{frontdesk:'alpha/m-one',orchestrator:'',worker:''},sources:SOURCES_ALPHA});await clickRefresh();await quiet();
  await page.focus('[data-default-role="frontdesk"]');
  await setState({defaults:{frontdesk:'alpha/m-two',orchestrator:'',worker:''}});
  await page.evaluate(()=>window.__ps.mounts.at(-1).api.refresh());
  assert.equal((await dom()).selects.frontdesk.value,'alpha/m-one','focused picker defers incoming saved model change');
  const thinkingValues=()=>page.$$eval('[data-default-thinking="frontdesk"] option',options=>options.filter(option=>!option.disabled).map(option=>option.value));
  assert.deepEqual(await thinkingValues(),['','off','low']);
  await blurFocus();await quiet();assert.equal((await dom()).selects.frontdesk.value,'alpha/m-two');assert.deepEqual(await thinkingValues(),['','off','high'],'blur applies the deferred model and its own native thinking capabilities together');
  await page.select('[data-default-role="frontdesk"]','alpha/m-one');await page.$eval('[data-default-role="frontdesk"]',select=>select.dispatchEvent(new Event('change',{bubbles:true})));
  await page.evaluate(()=>window.__ps.mounts.at(-1).api.refresh());assert.equal((await dom()).selects.frontdesk.value,'alpha/m-one');assert.deepEqual(await thinkingValues(),['','off','low'],'refresh preserves dirty model and matching native thinking capabilities');
  await shot('model-bound-thinking-refresh');
  const liveSource={...SOURCES_ALPHA[0],api:'openai-responses',displayName:'Source Alpha',models:[{id:'manual',name:'Saved',images:false,reasoning:true,contextWindow:65536,metadataSource:'configured'}],pinned:['manual'],hidden:['prior']};
  const discovered={...liveSource,discovery:{status:'succeeded',fetchedAt:'2026-01-01T12:00:00.000Z',models:[{id:'manual',images:true},{id:'service',name:'Service name'},{id:'embed',nonChat:true}],added:['service'],removed:['gone']}};
  const published=[...ALPHA,{...entry('alpha/service','alpha','service'),catalogSource:'discovered'}];
  const changeCatalog=()=>page.evaluate(()=>window.__ps.mounts.at(-1).api.handleCatalogChanged());
  const valueOf=selector=>page.$eval(selector,el=>el.value);
  const apiForm='[data-provider-api-form] ',mode=apiForm+'[name="discoveryMode"]',display=apiForm+'[name="displayName"]',lines=apiForm+'textarea';
  const saveApi=()=>page.click(apiForm+'button[type="submit"]');
  const sourceWrites=async()=>(await dom()).calls.filter(call=>call.op==='settings.providers.save').map(call=>call.args);
  await freshMount({catalog:ALPHA,defaults:{},sources:[liveSource],saveSources:true});await changeCatalog();
  await page.click('[data-provider-api-section] summary');
  assert.equal(await valueOf(mode),'auto','creating a source starts with automatic discovery');
  await page.type(apiForm+'[name="provider"]','new-source');await page.type(display,'New source');
  await page.type(apiForm+'[name="baseUrl"]','https://new.invalid/v1');await page.type(apiForm+'[name="key"]','synthetic-only');
  await page.select(mode,'manual');await saveApi();assert.equal((await sourceWrites()).length,0);
  await page.select(mode,'auto');await saveApi();await page.waitForSelector('[data-provider-row="new-source"]');
  assert.deepEqual((await sourceWrites())[0],{operation:'create',provider:'new-source',displayName:'New source',discoveryMode:'auto',pinned:[],hidden:[],baseUrl:'https://new.invalid/v1',api:'openai-completions',models:[],credential:{action:'replace',value:'synthetic-only'}});
  assert.equal(await valueOf(mode),'auto');
  await page.click('[data-provider-edit="alpha"]');assert.equal(await valueOf(mode),'manual');
  assert.equal(await valueOf(display),'Source Alpha');await page.focus(display);await page.keyboard.press('End');await page.type(display,' edited');await page.select(mode,'auto');
  await page.click('[data-provider-edit="new-source"]');await page.click('[data-provider-edit="alpha"]');
  assert.equal(await valueOf(mode),'auto');assert.equal(await valueOf(display),'Source Alpha edited');
  await page.select('[data-default-role="worker"]','alpha/m-one');await page.select('[data-admin-default-model]','alpha/m-two');
  await setState({online:{sources:[discovered],catalog:published}});
  const single='[data-provider-refresh-source="alpha"]',panel='[data-provider-model-panel="alpha"]',list=panel+' [data-provider-model-list]';
  await page.click(single);await page.waitForSelector(list+' [data-provider-pin="service"]');
  await page.waitForSelector('[data-admin-default-model] option[value="alpha/service"]');
  assert.deepEqual((await dom()).calls.filter(c=>c.op==='settings.providers.refresh').at(-1).args,{scope:'source',provider:'alpha'});
  assert.deepEqual(await page.$$eval(list+' [data-provider-model-id]',nodes=>nodes.map(el=>el.textContent)),['manual','service','embed']);
  assert.equal(await page.$(panel+' [data-provider-manual]'),null);
  assert.match(await page.$eval('[data-provider-discovery="alpha"]',el=>el.textContent),/2026.*新增 1.*移出 1/);
  assert.equal(await page.$('[data-discovery-add]'),null);
  await page.type(panel+' input[type="search"]','Service name');
  assert.deepEqual(await page.$$eval(list+' [data-provider-model-id]',nodes=>nodes.map(el=>el.textContent)),['service']);
  await page.click('[data-provider-pin="service"]');assert.equal((await sourceWrites()).length,1,'preference cannot overwrite same-source draft');
  await page.focus(panel+' input[type="search"]');
  await setState({sources:[{...discovered,discovery:{...discovered.discovery,status:'stale',error:{code:'OFFLINE'}}}]});await changeCatalog();
  assert.match(await page.$eval('[data-provider-discovery="alpha"]',el=>el.textContent),/上次.*OFFLINE/);
  assert.equal(await valueOf(panel+' input[type="search"]'),'Service name');
  assert.equal(await page.$eval(panel+' input[type="search"]',el=>el===document.activeElement),true);
  assert.equal(await valueOf(display),'Source Alpha edited');assert.equal(await valueOf(mode),'auto');
  assert.equal(await valueOf('[data-admin-default-model]'),'alpha/m-two');assert.equal((await dom()).selects.worker.value,'alpha/m-one');
  assert.ok((await dom()).selects.worker.labels.some(label=>label.includes('服务发现')));
  await saveApi();await page.waitForFunction(()=>!document.querySelector('[data-provider-api-section]').open);
  const manual=[{id:'manual',name:'Saved',images:false,reasoning:true,contextWindow:65536}];
  const update={operation:'update',provider:'alpha',api:'openai-responses',baseUrl:liveSource.baseUrl,displayName:'Source Alpha edited',discoveryMode:'auto',credential:{action:'keep'},models:manual,pinned:['manual'],hidden:['prior']};
  assert.deepEqual((await sourceWrites()).at(-1),{...update,expectedRevision:1});
  await page.click('[data-provider-pin="service"]');await page.waitForFunction(()=>document.querySelector('[data-provider-pin="service"]')?.textContent==='取消置顶');
  const preference={operation:'preferences',provider:'alpha'};
  assert.deepEqual((await sourceWrites()).at(-1),{...preference,expectedRevision:2,pinned:['manual','service']});
  const blocked=panel+' [data-provider-blocked]';
  await page.click('[data-provider-hide="service"]');await page.waitForFunction(()=>!document.querySelector('[data-provider-hide="service"]'));
  assert.deepEqual((await sourceWrites()).at(-1),{...preference,expectedRevision:3,hidden:['prior','service']});
  await changeCatalog();assert.equal(await page.$(list+' li'),null);
  await page.click(blocked+' summary');await page.waitForSelector(blocked+' [data-provider-hide="service"]');
  assert.deepEqual(await page.$$eval(blocked+' [data-provider-model-id]',nodes=>nodes.map(el=>el.textContent)),['prior','service']);
  await page.type(blocked+' input','Service');await changeCatalog();
  assert.equal(await valueOf(blocked+' input'),'Service');assert.equal(await valueOf(panel+' input'),'Service name');
  await page.click(blocked+' [data-provider-hide="service"]');await page.waitForSelector(list+' [data-provider-hide="service"]');
  assert.deepEqual((await sourceWrites()).at(-1),{...preference,expectedRevision:4,hidden:['prior']});
  await page.click('[data-provider-pin="service"]');await page.waitForFunction(()=>document.querySelector('[data-provider-pin="service"]')?.textContent==='置顶');
  assert.deepEqual((await sourceWrites()).at(-1),{...preference,expectedRevision:5,pinned:['manual']});
  await page.click('[data-provider-edit="alpha"]');assert.equal(await valueOf(lines),'manual [thinking] [no-image] [context=65536]');
  await page.$eval(lines,el=>{el.value='';el.dispatchEvent(new Event('input'));});await page.select(mode,'manual');await saveApi();
  await page.waitForFunction(()=>!document.querySelector('[data-provider-api-section]').open);
  assert.deepEqual((await sourceWrites()).at(-1).models,[],'manual-refresh source can rely on previously discovered models');
  await setState({nativeError:'内置源刷新失败，已保留本地目录。'});await page.click('[data-provider-refresh]');
  await page.waitForFunction(()=>document.querySelector('[data-model-native-warning]').textContent.includes('刷新失败'));
  assert.deepEqual((await dom()).calls.filter(c=>c.op==='settings.providers.refresh').at(-1).args,{scope:'all'});
  await changeCatalog();assert.match(await page.$eval('[data-provider-native-warning]',el=>el.textContent),/刷新失败/);
  await setState({nativeError:null,saveSources:false});await holdStatus();await clickRefresh();
  const beforeEvents=counts(await dom()).status;
  await page.evaluate(()=>{
    const api=window.__ps.mounts.at(-1).api;
    window.__ps.eventsDone=Promise.all([api.handleCatalogChanged(),api.handleCatalogChanged()]);
  });
  await resolveStatus();await page.evaluate(()=>window.__ps.eventsDone);
  assert.equal(counts(await dom()).status,beforeEvents+1,'notifications mid-refresh coalesce into a fresh local read');
  assert.equal(await valueOf('[data-admin-default-model]'),'alpha/m-two');assert.equal((await dom()).selects.worker.value,'alpha/m-one');
  await page.waitForFunction(()=>!document.querySelector('[data-provider-native-warning]').textContent);
  report.scenes.push({name:'dynamic-discovery-drafts-block-and-restore'});
  const dirty=()=>page.evaluate(()=>window.__ps.mounts.at(-1).api.dirtySection());
  const refresh=()=>page.evaluate(()=>window.__ps.mounts.at(-1).api.refresh());
  const sources=[...SOURCES_ALPHA,...SOURCES_BETA].map(source=>({...source,models:[{id:'one'}]}));
  await freshMount({catalog:[...ALPHA,...BETA],defaults:{frontdesk:'alpha/m-one'},sources});await refresh();
  assert.deepEqual(await page.$$eval('.provider-setup details',nodes=>nodes.map(node=>node.open)),[false,false,false]);
  await page.select('[data-default-provider="frontdesk"]','beta');assert.equal(await dirty(),null);
  assert.equal((await dom()).selects.frontdesk.value,'alpha/m-one');
  await page.select('[data-default-role="frontdesk"]','beta/b-one');assert.equal(await dirty(),'settings-models');
  await setState({defaults:{frontdesk:'alpha/m-two'}});await refresh();
  assert.equal((await dom()).selects.frontdesk.value,'beta/b-one');assert.equal((await dom()).saveDisabled,true);
  await page.click('[data-default-discard]');assert.equal((await dom()).selects.frontdesk.value,'alpha/m-two');assert.equal(await dirty(),null);
  await page.click('[data-provider-edit="alpha"]');
  const editorAction=()=>page.$eval('[data-provider-cancel-edit]',node=>node.textContent);
  assert.equal(await editorAction(),'关闭');
  await page.click('[data-provider-cancel-edit]');
  assert.equal(await page.$eval('[data-provider-api-form]',node=>node.closest('details').open),false);
  await page.click('[data-provider-edit="alpha"]');
  const api='[data-provider-api-form] ',url=api+'[name="baseUrl"]',key=api+'[name="key"]',consent=api+'[name="confirmNewOrigin"]';
  const changeUrl=value=>page.$eval(url,(el,value)=>{el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));},value);
  await changeUrl('https://other.invalid/v1');await page.click(consent);
  await changeUrl('https://other.invalid/v2');assert.equal(await page.$eval(consent,el=>el.checked),false);
  await page.click(consent);await page.click('[data-provider-edit="beta"]');await page.click('[data-provider-edit="alpha"]');
  assert.equal(await page.$eval(consent,el=>el.checked),false);assert.equal(await page.$eval(url,el=>el.value),'https://other.invalid/v2');
  await page.type(key,'synthetic-input');await refresh();assert.equal(await dirty(),'settings-provider');
  await page.click('[data-provider-edit="beta"]');assert.equal(await page.$eval(key,el=>el.value),'');
  await page.click('[data-provider-edit="alpha"]');await page.click(api+'button[type="submit"]');
  await page.waitForFunction(()=>document.body.textContent.includes('synthetic write failure'));
  assert.equal(await page.$eval(key,el=>el.value),'synthetic-input');assert.equal(await dirty(),'settings-provider');
  assert.equal(await editorAction(),'放弃当前草稿');
  await page.click('[data-provider-cancel-edit]');assert.equal(await dirty(),null);
  await page.click('[data-provider-remove="alpha"]');await setState({sources:[{...sources[0],revision:2}]});await refresh();
  assert.equal(await page.$('[data-provider-confirm-remove]'),null);
  report.scenes.push({name:'stale-discovery-draft-isolation-and-concurrent-defaults'});
  await setState({version:'initial'});await refresh();
  await page.select('[data-default-role="worker"]','alpha/m-one');await setState({version:'concurrent'});await clickSave();
  await page.waitForFunction(()=>document.querySelector('[data-model-status]').textContent.includes('其他窗口已保存'));
  assert.equal((await dom()).saveDisabled,true);assert.equal(await dirty(),'settings-models');
  await refresh();assert.equal((await dom()).selects.worker.value,'alpha/m-one');
  await page.click('[data-default-review]');await clickSave();
  await page.waitForFunction(()=>document.querySelector('[data-model-status]').textContent.includes('已保存'));
  assert.equal((await dom()).calls.filter(c=>c.op==='settings.models.save').at(-1).args.expectedVersion,'concurrent');
  assert.equal(await dirty(),null);
  const failedSession={target:'worker',state:'failed',effective:{model:'alpha/m-one'},desired:{model:'beta/b-one'}};
  await setState({sync:{applied:0,pending:0,failed:[{message:'请核对连接'}],sessions:[failedSession]}});await refresh();
  const status=await page.$eval('[data-model-status]',el=>el.textContent);
  assert.match(status,/当前 alpha\/m-one/);assert.match(status,/失败.*请核对连接/);assert.doesNotMatch(status,/已切换|当前 beta/);
  const detail=await page.$eval('[data-model-sync-details-body]',el=>el.textContent);
  assert.match(detail,/未切换到 beta\/b-one/);assert.doesNotMatch(detail,/下次目标/);
  const refreshProviders=()=>page.evaluate(()=>window.__ps.mounts.at(-1).api.refreshProviders());
  await refreshProviders();await page.click('[data-provider-native-section] summary');
  const native='[data-native-key-provider]',nativeKey='[data-provider-native-key-form] [name="key"]';
  await page.select(native,'first');await page.type(nativeKey,'unsubmitted');await refreshProviders();
  assert.equal(await page.$eval(native,el=>el.disabled),true);assert.equal(await dirty(),'settings-provider');
  await page.select(native,'second');assert.equal(await page.$eval(native,el=>el.value),'first');
  await page.click('[data-native-key-discard]');await page.select(native,'second');
  assert.equal(await page.$eval(nativeKey,el=>el.value),'');assert.equal(await dirty(),null);
  await page.click('[data-provider-login-section] summary');await page.select('[data-login-provider]','account');
  await page.click('[data-provider-login-form] button[type="submit"]');
  const loginInput='[data-login-input-form] input';await page.waitForSelector(loginInput);await page.type(loginInput,'local-input');
  await refreshProviders();assert.equal(await page.$eval(loginInput,el=>el.value),'local-input');assert.equal(await dirty(),'settings-provider');
  await page.waitForFunction(()=>!!window.__ps.releasePoll);await page.click('[data-login-cancel]');
  await page.waitForFunction(()=>document.querySelector('[data-provider-login]').textContent.includes('已取消'));
  await page.evaluate(()=>window.__ps.releasePoll());assert.equal(await page.$(loginInput),null);assert.equal(await dirty(),null);
  assert.equal(await page.$$eval('[data-provider-row="alpha"]',rows=>rows.length),1);
  report.scenes.push({name:'save-conflict-recovery-native-credential-and-cancelled-login'});
  // Contract guard: the component never asked the double for anything else.
  state=await dom();
  assert.ok(state.calls.some(call=>call.op==='settings.providers.refresh'),'the refresh button requests the upstream catalog');
  assert.ok(state.calls.every(call=>['settings.providers.status','settings.providers.refresh','settings.models.save','settings.providers.discover','settings.providers.save','settings.providers.nativeKeyProviders','settings.login.providers','settings.login.start','settings.login.status','settings.login.cancel','admin.status'].includes(call.op)),'no unexpected IPC operations');
  report.ok=report.errors.length===0;
}catch(error){
  report.failure=String(error.stack||error);console.log(report.failure);
  if(page)await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});
}finally{
  await fs.writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));
  await fs.writeFile(path.join(out,'main.log'),mainLog).catch(()=>{});
  console.log(JSON.stringify({ok:report.ok===true,out,scenes:report.scenes.map(scene=>scene.name),errors:report.errors},null,2));
  if(child.exitCode===null&&!child.signalCode){child.kill('SIGTERM');await Promise.race([exited,tick(3000)]);if(child.exitCode===null&&!child.signalCode){child.kill('SIGKILL');await exited;}}
  await browser?.disconnect().catch(()=>{});
  if(report.ok!==true)process.exitCode=1;
}
