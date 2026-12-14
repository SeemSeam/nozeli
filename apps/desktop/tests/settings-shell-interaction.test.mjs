// The production settings components run in a disposable renderer. All IPC is
// local to the fixture: no updater, provider, managed project or account runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {build} from 'esbuild';

async function exercise({mountSettingsPanel,mountConfiguration,mountAutoUpdate}) {
  const $=selector=>document.querySelector(selector);
  const expect=(condition,message)=>{if(!condition)throw Error(message);};
  const settle=()=>new Promise(resolve=>setTimeout(resolve,0));
  const dialog=$('#settings-dialog'),root=$('#settings-update');
  const buttons=label=>[...root.querySelectorAll('button')].find(button=>button.textContent===label);
  const model='[data-default-role="frontdesk"]';
  const starter=['project-analysis','project-progress','history-handoff'].map(name=>'nozeli-frontdesk-'+name);
  const selected='nozeli-frontdesk-read-material',removed='nozeli-frontdesk-handoff';
  const catalog=[{selector:'local/one',provider:'local',id:'one'}];
  let project='A',busy=false,initialized=false,failRead=true,failSetup=true,admin=0,teaching=false;
  const calls=[],count=op=>calls.filter(row=>row.op===op).length;
  let status={currentVersion:'1.0.0',enabled:true,supported:false,phase:'unsupported'};
  let allowRestart=false;
  const ok=value=>({ok:true,value});
  const invoke=async(op,args)=>{
    calls.push({op,args});
    switch(op){
      case 'config.status':return failRead?{ok:false,error:{message:'status unavailable'}}:ok({initialized});
      case 'config.initialize':
        if(failSetup)return {ok:false,error:{message:'setup failed'}};
        initialized=true;return ok({initialized});
      case 'update.status':return ok(status);
      case 'update.install':{
        if(allowRestart)return ok({...status,phase:'installing'});
        const declined={...status,phase:'waiting-idle',message:'task still active'};
        publish({phase:'waiting-idle',message:'等待系统空闲至少一分钟'});
        return ok(declined);
      }
      case 'update.cancel':return ok({...status,phase:'current',message:'Update cancelled'});
      case 'settings.providers.nativeKeyProviders':case 'settings.login.providers':return ok([]);
      case 'settings.providers.status':return ok({sources:[],models:catalog,defaults:{},modelSync:{applied:0,pending:0,failed:[]},login:null});
      case 'admin.status':return ok({model:null,effort:null,configRevision:0,busy:false,models:catalog});
      case 'store.skills.list':return ok([]);
      case 'managed.status':return ok({state:{jobs:busy?[{target:'frontdesk',status:'running'}]:[],bindings:{frontdesk:{skills:[selected,removed]},worker:{skills:[]},orchestrator:{skills:['handoff']}},roleSkills:{frontdesk:[selected,removed,...starter],worker:['nozeli-worker-report','nozeli-worker-task-boundary'],orchestrator:['handoff']}}});
      case 'managed.binding':return ok({skills:args.skills});
      case 'settings.agents.status':return ok({globalLimit:8,globalUsed:0,projectLimit:3,projectUsed:0,agents:[]});
      case 'workspace.layouts.list':return ok({layouts:[]});
      case 'tex.inspect':return ok({texFiles:['a.tex','b.tex'],config:{root:'a.tex',engine:'xelatex'},tools:{xelatex:true}});
      default:throw Error('Unexpected request '+op);
    }
  };
  let update;
  const publish=patch=>{status={...status,...patch};update(status);};
  mountAutoUpdate({root,invoke,subscribe:(_,receive)=>{update=receive;}});
  const configuration=mountConfiguration({document,invoke,autoOpen:false});
  const panel=mountSettingsPanel({invoke,configuration,getProjectId:()=>project,isDemo:()=>teaching});
  window.addEventListener('nozeli-open-admin',()=>admin++);
  const open=async id=>{await panel.open('settings-'+id);await settle();};
  await configuration.ready;
  await open('initialization');
  expect(!$('#settings-config-retry').hidden&&$('#settings-initialize').hidden,'failed read offered a write');
  failRead=false;$('#settings-config-retry').click();await settle();
  $('#settings-initialize').click();expect($('#configuration-setup').open,'setup not opened');
  $('#configuration-cancel').click();expect(!count('config.initialize'),'skip wrote configuration');
  await open('initialization');$('#settings-initialize').click();$('#configuration-independent').click();await settle();
  expect($('#configuration-setup').open&&$('#configuration-status').textContent.includes('failed'),'initialization error lost');
  failSetup=false;$('#configuration-independent').click();await settle();await open('initialization');
  expect($('#settings-initialize').hidden&&!$('#settings-initialization [data-settings-jump]').hidden,'completed setup must offer connection instead of initialization');
  $('#settings-initialization [data-settings-jump]').click();await settle();
  expect(!$('#settings-provider').hidden,'connection jump failed');
  teaching=true;await open('models');expect($('#settings-models').inert,'demo allowed model editing');teaching=false;
  await open('models');const select=$(model);select.focus();select.value='local/one';select.dispatchEvent(new Event('change',{bubbles:true}));
  expect(dialog.dirtySection()==='settings-models','model change not tracked');
  await open('update');expect(buttons('安装并重启').hidden&&root.innerText.includes('仅支持检查'),'unsupported install actionable');
  publish({phase:'downloading',supported:true,progress:{received:1,total:5}});buttons('取消本次下载').click();await settle();
  expect(count('update.cancel')===1&&root.innerText.includes('已取消')&&!root.innerText.includes('最新版本'),'cancel misreported');
  publish({phase:'error',message:'download failed'});expect(root.innerText.includes('download failed')&&!buttons('重试检查更新').disabled,'failure not retryable');
  const store=document.createElement('section');store.id='local-resource-store';store.hidden=true;document.body.append(store);
  let storeProject='A';store.dirtyProject=()=>storeProject;
  publish({phase:'waiting-idle',message:''});const install=buttons('安装并重启');install.click();
  expect(dialog.open&&install.disabled&&!count('update.install'),'unsaved model allowed restart');
  expect(root.innerText.includes('资源商店')&&!$('[data-update-back]').hidden,'store warning displaced settings draft navigation');
  $('[data-update-back]').click();await settle();
  expect(document.activeElement===$(model),'return lost focus: '+document.activeElement.outerHTML.slice(0,120));
  expect($(model).value==='local/one','return lost model draft');
  expect(!count('settings.models.save'),'return saved model implicitly');
  $('[data-default-discard]').click();await open('update');install.click();
  expect(dialog.open&&install.disabled&&!count('update.install')&&$('[data-update-back]').hidden&&root.innerText.includes('资源商店保存或放弃'),'store-only draft allowed restart or lacked guidance');
  storeProject=null;await open('update');expect(!install.disabled,'store warning persisted after resolution');
  storeProject='B';install.click();
  expect(dialog.open&&!count('update.install')&&store.dirtyProject()==='B'&&install.disabled,'manual check missed a late store edit');
  storeProject=null;await open('update');install.focus();install.click();await settle();
  expect(count('update.install')===1&&dialog.open&&document.activeElement===install&&root.innerText.includes('task still active'),'declined restart did not restore update view');
  publish({message:'主窗口：请先处理打开的对话框。'});
  expect(root.innerText.includes('本次未重启')&&root.innerText.includes('task still active')&&!root.innerText.includes('打开的对话框'),'automatic poll replaced the explicit refusal');
  allowRestart=true;install.click();await settle();
  expect(count('update.install')===2&&!dialog.open&&!root.textContent.includes('task still active'),'accepted retry reopened settings or retained stale failure');
  publish({phase:'waiting-idle',message:'',availableVersion:'1.0.2'});
  await open('agents');$('[data-agent-skills-link]').click();await settle();
  expect($('[data-project-role="frontdesk"]').open,'quota link did not open frontdesk');
  const choice=name=>$(`input[value="${name}"]`),batch=()=>$('[data-frontdesk-skills-enable]'),save=()=>$('[data-project-role-save="frontdesk"]');
  choice(removed).click();batch().click();await settle();
  expect(!count('managed.binding')&&starter.every(name=>choice(name).checked)&&!choice(removed).checked&&choice(selected).checked,'batch overwrote custom selection or saved');
  expect(choice('handoff').disabled&&choice('nozeli-worker-report').disabled&&choice('nozeli-worker-task-boundary').checked,'protected role skills editable');
  project='B';panel.projectChanged();await settle();
  expect(!choice(starter[0]).checked&&dialog.dirtySection()==='settings-project-agents','draft leaked to B or vanished');
  project='A';busy=true;panel.projectChanged();await settle();
  expect(batch().disabled&&save().disabled&&choice(starter[0]).checked,'busy frontdesk changed selection or allowed commit');
  busy=false;await open('project-agents');save().click();await settle();
  const binding=calls.find(row=>row.op==='managed.binding')?.args;
  expect(count('managed.binding')===1&&binding.projectId==='A'&&binding.role==='frontdesk'&&binding.skills.length===4&&[selected,...starter].every(name=>binding.skills.includes(name))&&!dialog.dirtySection(),'wrong role or skills submitted');
  await open('project-tex');const tex=$('#settings-project-tex select');tex.value='b.tex';tex.dispatchEvent(new Event('change',{bubbles:true}));
  await open('update');expect(install.disabled,'TeX draft ignored');project='B';panel.projectChanged();await open('project-tex');
  expect($('#settings-project-tex select').value==='a.tex','TeX draft leaked');project='A';panel.projectChanged();await settle();
  expect($('#settings-project-tex select').value==='b.tex'&&!count('tex.configure'),'TeX draft lost or auto-saved');
  await open('project-agents');batch().click();await settle();
  const layout=async name=>{
    await open('project-workspace');const input=$('#settings-project-workspace input');
    input.focus();input.value=name;input.dispatchEvent(new Event('input',{bubbles:true}));
  };
  await layout('old A');project='B';panel.projectChanged();await layout('keep B');
  await open('update');dialog.discardProject('A');await settle();
  expect(dialog.dirtySection()==='settings-project-workspace'&&install.disabled,'reset of A discarded B or retained A TeX');
  $('[data-update-back]').click();await settle();
  expect($('#settings-project-workspace input').value==='keep B','wrong layout removed by reset');
  $('[data-layout-discard]').click();await settle();await open('update');
  expect(!dialog.dirtySection()&&!install.disabled&&!count('workspace.layouts.save')&&count('managed.binding')===1,'reset retained project drafts or saved them');
  await open('project-agents');batch().click();await settle();await open('update');
  expect(install.disabled,'role draft failed to block install');
  dialog.discardProject('B');await settle();
  expect(!dialog.dirtySection()&&!install.disabled,'reset left a stale role or restart guard');
  await open('admin');expect(admin===1&&!dialog.open,'admin did not open directly');
  await open('appearance');$('#settings-open-admin').click();expect(admin===2&&!dialog.open,'admin action did not use independent surface');
}

test('settings: initialization, demo, model draft/restart, role batch and project isolation',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'nozeli-settings-component-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const renderer=path.resolve(import.meta.dirname,'../src/renderer');
  const html=await readFile(path.join(renderer,'index.html'),'utf8');
  const dialogs=html.match(/<dialog id="(?:settings-dialog|configuration-setup)"[\s\S]*?<\/dialog>/g);
  await build({stdin:{resolveDir:renderer,contents:`
    import {mountSettingsPanel} from './settings-panel.mjs';
    import {mountConfiguration} from './configuration-setup.mjs';
    import {mountAutoUpdate} from './auto-update-view.mjs';
    window.result=(${exercise.toString()})({mountSettingsPanel,mountConfiguration,mountAutoUpdate});`},bundle:true,outfile:path.join(dir,'fixture.js')});
  await writeFile(path.join(dir,'index.html'),`<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><body id="app"><button id="open-settings">设置</button><span id="project-name">A</span>${dialogs.join('')}<script>window.nozeli={subscribe(){},invoke:async()=>({ok:true,value:{}})};window.failures=[];window.onerror=m=>failures.push(m);window.onunhandledrejection=e=>failures.push(e.reason.message)</script><script src="fixture.js"></script>`);
  await writeFile(path.join(dir,'main.cjs'),`const {app,BrowserWindow}=require('electron');
    app.whenReady().then(async()=>{
      const win=new BrowserWindow({show:true,webPreferences:{backgroundThrottling:false}});
      win.focus();
      await win.loadFile('index.html');
      const failures=await win.webContents.executeJavaScript('Promise.resolve(window.result).then(()=>window.result?failures:["component failed to load",...failures])');
      if(failures.length)throw Error(failures.join('; '));
      console.log('settings journeys complete');app.exit(0);
    }).catch(error=>{console.error(error);app.exit(1)});`);
  const {stdout}=await promisify(execFile)(createRequire(import.meta.url)('electron'),[path.join(dir,'main.cjs'),'--user-data-dir='+path.join(dir,'profile'),'--ozone-platform='+(process.env.NOZELI_OZONE||'wayland'),'--disable-gpu'],{cwd:dir,timeout:25000});
  assert.match(stdout,/settings journeys complete/);
});
