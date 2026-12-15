import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceNative, restoreBounds } from '../src/main/workspace-native.mjs';
import { createLayout, reduceLayout } from '../src/domain/workspace-layout.mjs';
import {IsolatedPreviewManager} from '../src/main/isolated-preview.mjs';
import {testStorageOptions} from './project-storage.fixture.mjs';
import {WorkspaceCapture} from '../src/main/workspace-capture.mjs';
import {WorkspaceCaptureStore} from '../src/main/workspace-capture-store.mjs';
import {ProjectAttachments} from '../src/main/project-attachments.mjs';
import {DesktopHost} from '../src/main/host.mjs';
let sequence=0;
class Contents extends EventEmitter {
  constructor(){super();this.id=++sequence;this.mainFrame={url:'http://127.0.0.1:9000/',parent:null};this.sent=[];}
  setWindowOpenHandler(){} send(channel,payload){this.sent.push({channel,payload});this.onSend?.(channel,payload);} async loadURL(){} close(){this.emit('destroyed');} isDestroyed(){return false;}
  setBackgroundThrottling(value){this.backgroundThrottling=value;}
}
class View { constructor(){this.webContents=new Contents();}setVisible(value){this.visible=value;}getVisible(){return this.visible===true;}setBounds(value){this.bounds=value;}getBounds(){return this.bounds||{x:0,y:0,width:500,height:500};} }
class PreviewContainer {constructor(view){this.children=[view];this.visible=view.getVisible();}addChildView(view){this.children.push(view);}removeChildView(view){this.children=this.children.filter(child=>child!==view);}setVisible(value){this.visible=value;}getVisible(){return this.visible;}setBounds(bounds){this.bounds=bounds;}getBounds(){return this.bounds||{x:0,y:0,width:500,height:500};}}
function previewSlot(view,scope,parentWindow,id){const container=new PreviewContainer(view);parentWindow.contentView.addChildView(container);return {id,scope,view,container,parentWindow,files:new Map()};}
class Window extends EventEmitter {
 constructor(options={}){super();this.options=options;this.webContents=new Contents();this.children=[];this.contentView={addChildView:v=>this.children.push(v),removeChildView:v=>{this.children=this.children.filter(x=>x!==v);}};this.bounds={x:0,y:0,width:1000,height:760};}
 async loadURL(){}show(){}focus(){}getBounds(){return this.bounds;}getContentBounds(){return this.bounds;}getContentSize(){return [1000,760];}isAlwaysOnTop(){return false;}isDestroyed(){return !!this.destroyed;}destroy(){this.destroyed=true;this.webContents.emit('destroyed');this.emit('closed');}
 setBounds(bounds){this.bounds={...bounds};this.emit('moved');}
}
async function fixture(t){const directory=await mkdtemp(path.join(os.tmpdir(),'workspace-native-'));const {storage,projectId}=await testStorageOptions({contentRoot:path.join(directory,'project')});t.after(async()=>{
 const outcomes=await storage.db.close();
 assert(!outcomes.some(value=>value?.closed===false),`storage close unconfirmed; retained ${directory}`);
 await rm(directory,{recursive:true,force:true});
});const project=await storage.requireRegistered(projectId);const host={storage,requireProject:async id=>{assert.equal(id,'p');return project;},requireRegisteredProject:async id=>{assert.equal(id,'p');return project;},settled:async()=>{}};
// Native ownership tests deliberately use a stable UI scope; the adapter routes
// its persistence calls to the registered real project, not a JSON sidecar.
host.storage=new Proxy(storage,{get(target,key){const value=Reflect.get(target,key);return typeof value==='function'?((id,...args)=>value.call(target,id==='p'?projectId:id,...args)):value;}});
const stateHost=new DesktopHost(directory);stateHost.storage=host.storage;stateHost.requireRegisteredProject=id=>host.requireRegisteredProject(id);host.readState=id=>stateHost.readState(id);
const native=new WorkspaceNative({BrowserWindow:Window,WebContentsView:View,screen:{getDisplayMatching:()=>({workArea:{x:-1920,y:0,width:1920,height:1080}})},origin:'http://127.0.0.1:9000/',userDataDir:directory,host});const root=native.registerShell(new Window());root.projectId='p';root.ready=true;native.layouts.set('p',createLayout('p',{workspace:{minimized:true}}));return {native,root};}
function receipt(native,r,ok=true){r.ready=true;r.wc.onSend=(channel,payload)=>{if(channel==='nozeli:flush')queueMicrotask(()=>native.acknowledge(r,{requestId:payload?.requestId??payload,ok}));};}
test('workspace destruction releases all previews even when Electron already released a guest',async t=>{
 const {native,root}=await fixture(t);
 const preview=new IsolatedPreviewManager({workspace:native});native.isolatedPreview=preview;
 const unhandled=[],closed=[];
 for(const id of ['missing','destroyed','live']){
  const guest=new View(),slot=previewSlot(guest,root,root.win,id);
  slot.files.set('index.html',{});
  slot.protocolHandled=true;
  slot.session={protocol:{unhandle:scheme=>unhandled.push([id,scheme])}};
  guest.webContents.isDestroyed=()=>id==='destroyed';
  guest.webContents.close=options=>closed.push([id,options]);
  if(id==='missing')guest.webContents=undefined;
  (id==='live'?preview.pending:preview.slots).set(id,slot);
 }
 const guests=[...preview.slots.values(),...preview.pending.values()];
 root.win.destroy();
 assert.equal(root.dead,true);assert.equal(native.senders.has(root.wc.id),false);
 assert.equal(preview.slots.size,0);assert.equal(preview.pending.size,0);
 for(const slot of guests){
  assert.equal(slot.files.size,0);assert.equal(slot.container.children.length,0);
  preview.close(slot);
 }
 assert.deepEqual(unhandled,[['missing','https'],['destroyed','https'],['live','https']]);
 assert.deepEqual(closed,[['live',{waitForBeforeUnload:false}]]);
});
test('strict project close keeps live surfaces when interactive terminal cleanup is unconfirmed',async t=>{
 const {native,root}=await fixture(t);receipt(native,root);
 native.projectTerminals.stopProject=async()=>{throw Object.assign(Error('terminal exit not confirmed'),{code:'TERMINAL_CLEANUP_INCOMPLETE'});};
 await assert.rejects(native.closeProject('p',{operationId:'permanent-reset-terminal-check',strictStop:true}),{code:'TERMINAL_CLEANUP_INCOMPLETE'});
 assert.equal(root.projectId,'p');assert.equal(root.dead,false);
 const saved=await native.host.storage.getRecovery('p','lifecycle:close:permanent-reset-terminal-check');assert.equal(saved.phase,'needs-attention');assert.equal(saved.error.code,'TERMINAL_CLEANUP_INCOMPLETE');
});
test('display views bind to the registered instance and preserve the losing revision and legacy record',async t=>{
 const {native,root}=await fixture(t);
 const key={projectInstanceId:'not-an-instance',ownerKind:'annotation',ownerId:'annotation-with-source',surfaceId:root.windowId};
 const read=await native.invoke(root,'workspace.displayView.read',{projectId:'p',key});
 assert.notEqual(read.key.projectInstanceId,key.projectInstanceId);
 const next={schema:1,revision:0,placement:{mode:'manual',x:130,y:70},size:null,collapsed:false,hidden:false};
 const legacy={noteOffset:[30,20]};
 const payload={projectId:'p',key:read.key,expectedRevision:0,next,legacy};
 const results=await Promise.all([native.invoke(root,'workspace.displayView.write',payload),native.invoke(root,'workspace.displayView.write',{...payload,next:{...next,placement:{mode:'manual',x:200,y:90}}})]);
 assert.equal(results.filter(result=>result.revision===1).length,1);
 assert.equal(results.filter(result=>result.conflict===true).length,1);
 const winner=await native.invoke(root,'workspace.displayView.read',{projectId:'p',key:read.key});
 assert.deepEqual(results.find(result=>result.conflict).current,winner.state);
 const record=await native.host.storage.getLocal('p','display-view:'+JSON.stringify(read.key));
 assert.deepEqual(record.legacy,legacy);
 await assert.rejects(native.invoke(root,'workspace.displayView.write',{...payload,key:{...key,surfaceId:'foreign'}}),{code:'INVALID_DISPLAY_KEY'});
 await assert.rejects(native.invoke(root,'workspace.displayView.write',{...payload,expectedRevision:1,next:{...next,placement:{mode:'manual',x:NaN,y:20}}}),{code:'INVALID_DISPLAY_VIEW'});
 assert.deepEqual((await native.invoke(root,'workspace.displayView.read',{projectId:'p',key:read.key})).state,winner.state);
 const makeDetached=id=>{const win=new Window();return native.register(win.webContents,{role:'detached',windowId:id,projectId:'p',win});};
 const left=makeDetached('window-left'),right=makeDetached('window-right'),leftKey={ownerKind:'snapshot',ownerId:'same-frozen-record',surfaceId:left.windowId};
 await native.invoke(left,'workspace.displayView.write',{projectId:'p',key:leftKey,expectedRevision:0,next});
 assert.equal((await native.invoke(right,'workspace.displayView.read',{projectId:'p',key:{...leftKey,surfaceId:right.windowId}})).state,null);
 await assert.rejects(native.invoke(right,'workspace.displayView.read',{projectId:'p',key:leftKey}),{code:'INVALID_DISPLAY_KEY'});
 assert.deepEqual((await native.invoke(left,'workspace.displayView.read',{projectId:'p',key:leftKey})).state.placement,next.placement);
});
test('unknown display schema is retained rather than replaced',async t=>{
 const {native,root}=await fixture(t),key={projectInstanceId:'p',ownerKind:'review',ownerId:'work-1',surfaceId:root.windowId};
 const bound=(await native.invoke(root,'workspace.displayView.read',{projectId:'p',key})).key;
 const original={key:bound,state:{schema:9,revision:4},legacy:{position:[12,90]}};
 await native.host.storage.putLocal('p','display-view:'+JSON.stringify(bound),original);
 await assert.rejects(native.invoke(root,'workspace.displayView.write',{projectId:'p',key:bound,expectedRevision:4,next:{schema:1,placement:{mode:'auto'},size:null,collapsed:false,hidden:true}}),{code:'DISPLAY_SCHEMA_UNKNOWN'});
 assert.deepEqual(await native.host.storage.getLocal('p','display-view:'+JSON.stringify(bound)),original);
});
test('shell can inspect another registered project recovery while document surfaces cannot',async t=>{
 const {native,root}=await fixture(t),directory=await mkdtemp(path.join(os.tmpdir(),'cross-recovery-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const project=await native.host.storage.register(directory);native.host.requireRegisteredProject=id=>native.host.storage.requireRegistered(id);
 await native.host.storage.putRecovery(project.id,'workspace:other',{kind:'draft',status:'retained',candidate:{text:'Exact other-project draft'}});
 const page=await native.host.storage.recoveryPage(project.id,{purpose:'recovery-ui'}),row=page.entries[0],payload={projectId:project.id,id:row.id,revision:row.revision,version:page.version};
 const event={sender:root.wc,senderFrame:root.wc.mainFrame};
 const owner=native.authorize(event,'workspace.recovery.detail',payload),detail=await native.invoke(owner,'workspace.recovery.detail',payload);assert.equal(detail.value.candidate.text,'Exact other-project draft');
 assert.equal(native.authorize(event,'workspace.recovery.export',payload),root);
 const surface=native.register(new Contents(),{role:'surface',projectId:'p',kind:'document'});
 for(const op of ['workspace.recovery.detail','workspace.recovery.export'])assert.throws(()=>native.authorize({sender:surface.wc,senderFrame:surface.wc.mainFrame},op,payload),{code:'PROJECT_SCOPE_DENIED'});
});
test('native text commands target only the focused live shell, surface or isolated preview', async t => {
 const {native,root}=await fixture(t),calls=[];
 const surface=native.register(new Contents(),{role:'surface',projectId:'p',windowId:'main',viewId:'selection',kind:'document'});
 root.wc.copy=()=>calls.push('shell-copy');surface.wc.copy=()=>calls.push('surface-copy');surface.wc.cut=()=>calls.push('surface-cut');
 assert.equal(native.editFocusedText('copy',surface.wc),true);
 assert.equal(native.editFocusedText('cut',surface.wc),true);
 assert.equal(native.editFocusedText('copy',root.wc),true);
 assert.deepEqual(calls,['surface-copy','surface-cut','shell-copy'],'no chrome fallback or cached active surface');
 assert.deepEqual(surface.wc.sent,[],'native dispatch does not request report text through IPC');
 assert.equal(native.editFocusedText('copy',null),false);
 assert.equal(native.editFocusedText('paste',surface.wc),false);
 surface.transferring=true;assert.equal(native.editFocusedText('cut',surface.wc),false);surface.transferring=false;
 const unknown=new Contents();unknown.copy=()=>calls.push('unknown');
 assert.equal(native.editFocusedText('copy',unknown),false);
 native.isolatedPreview={slots:new Map([['report',{scope:surface,view:{webContents:unknown}}]])};
 assert.equal(native.editFocusedText('copy',unknown),true,'isolated report can use native selection without IPC access');
 surface.dead=true;assert.equal(native.editFocusedText('copy',unknown),false);
 assert.equal(native.editFocusedText('copy',surface.wc),false);
 unknown.isDestroyed=()=>true;assert.equal(native.editFocusedText('copy',unknown),false);
});
test('clipboard permission allows only sanitized writes from registered application main frames',async t=>{
 const {native,root}=await fixture(t),details={isMainFrame:true,requestingUrl:native.origin};
 assert.equal(native.allowClipboardWrite(root.wc,'clipboard-sanitized-write',details),true);
 for(const permission of ['clipboard-read','clipboard-write','deprecated-sync-clipboard-read','notifications'])assert.equal(native.allowClipboardWrite(root.wc,permission,details),false);
 assert.equal(native.allowClipboardWrite(null,'clipboard-sanitized-write',details),false);
 assert.equal(native.allowClipboardWrite(new Contents(),'clipboard-sanitized-write',details),false);
 assert.equal(native.allowClipboardWrite(root.wc,'clipboard-sanitized-write',{...details,isMainFrame:false}),false);
 assert.equal(native.allowClipboardWrite(root.wc,'clipboard-sanitized-write',{...details,requestingUrl:native.origin+'report.html'}),false);
 assert.equal(native.allowClipboardWrite(root.wc,'clipboard-sanitized-write',{}),false);
 root.wc.mainFrame.url='https://untrusted.invalid/';assert.equal(native.allowClipboardWrite(root.wc,'clipboard-sanitized-write',details),false);
 root.wc.mainFrame.url=native.origin;root.transferring=true;assert.equal(native.allowClipboardWrite(root.wc,'clipboard-sanitized-write',details),false);
 root.transferring=false;root.dead=true;assert.equal(native.allowClipboardWrite(root.wc,'clipboard-sanitized-write',details),false);
});
for(const failure of ['shell-save','surface-save','attachment','none'])test(`project binding ${failure} keeps recovery and native ownership consistent`,async t=>{
 const {native,root}=await fixture(t);
 const directory=await mkdtemp(path.join(os.tmpdir(),'project-binding-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 await mkdir(path.join(directory,'B'));const target=await native.host.storage.register(path.join(directory,'B'));
 native.host.requireRegisteredProject=id=>native.host.storage.requireRegistered(id);
 const source=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'unsaved.txt'}});
 const destination=reduceLayout(createLayout(target.id),{type:'open',view:{kind:'document',relPath:'target.txt'}});
 native.layouts.set('p',source);native.layouts.set(target.id,destination);native.activeProjectId='p';
 await native.reconcile(source);const original=[...native.surfaces.values()][0];original.view.setVisible(true);
 native.bootstrap(original);await native.invoke(original,'workspace.document.publish',{projectId:'p',relPath:'unsaved.txt',text:'UNSAVED DOCUMENT',dirty:true});
 const preview=new IsolatedPreviewManager({workspace:native});native.isolatedPreview=preview;
 const guest=new View();guest.setVisible(true);const sourceGuest=previewSlot(guest,original,root.win,'source-guest');preview.slots.set(sourceGuest.id,sourceGuest);
 const captures=[];
 for(const owner of [root,original]){
  owner.ready=true;owner.wc.onSend=(channel,payload)=>{
   if(channel!=='nozeli:flush')return;
   void (async()=>{
    assert.equal(root.projectId,'p','host must still admit source recovery while saving');
    await native.saveRecovery(owner,{projectId:'p',viewId:owner.viewId,generation:1,candidate:{text:owner===root?'UNSENT COMPOSER':'UNSAVED DOCUMENT'},workspace:{draft:'KEEP DRAFT'}});
    captures.push(owner.role);
    const refused=failure===`${owner===root?'shell':'surface'}-save`;
   native.acknowledge(owner,{requestId:payload?.requestId??payload,ok:!refused,error:refused?{code:'SAVE_REFUSED',message:'retained, not confirmed'}:undefined});
  })().catch(error=>native.acknowledge(owner,{requestId:payload?.requestId??payload,ok:false,error}));
  };
 }
 const add=root.win.contentView.addChildView;root.win.contentView.addChildView=view=>{
  assert.equal(root.projectId,'p','target attachment must not precommit shell identity');
  assert.equal(original.dead,false,'source renderer must survive staging');
  if(failure==='attachment')throw Error('controlled target attachment failure');add(view);
 };
 const binding=native.invoke(root,'workspace.project',{projectId:target.id});
 if(failure==='none'){
  const result=await binding;assert.equal(result.layout,destination);assert.equal(root.projectId,target.id);assert.equal(native.activeProjectId,target.id);assert.equal(original.dead,false);assert.equal(original.view.visible,false);
  assert.equal(native.projectRecords(target.id).length,1);
  assert.equal(guest.visible,false,'source preview guest cannot cover the target project');
 }else{
  await assert.rejects(binding,failure==='attachment'?/controlled target attachment failure/:{code:'SAVE_REFUSED'});
  assert.equal(root.projectId,'p');assert.equal(native.activeProjectId,'p');assert.equal(native.layouts.get('p'),source);
  assert.equal(original.dead,false);assert.equal(original.view.visible,true);assert(root.win.children.includes(original.view));assert.equal(native.projectRecords(target.id).length,0);
  assert.equal(guest.visible,true,'failed binding keeps the original preview visible');
  native.authorize({sender:root.wc,senderFrame:root.wc.mainFrame},'state.read',{projectId:'p'});
 }
 assert.deepEqual(captures.sort(),['shell','surface']);
 assert.equal((await native.host.storage.getRecovery('p','workspace:shell')).candidate.text,'UNSENT COMPOSER');
 assert.equal((await native.host.storage.getRecovery('p',`workspace:${original.viewId}`)).candidate.text,'UNSAVED DOCUMENT');
 assert.throws(()=>native.authorize({sender:root.wc,senderFrame:root.wc.mainFrame},'state.read',{projectId:failure==='none'?'p':target.id}),{code:'PROJECT_SCOPE_DENIED'});
 assert.equal((await native.invoke(original,'workspace.document.snapshot',{projectId:'p',relPath:'unsaved.txt'})).text,'UNSAVED DOCUMENT');
 if(failure==='none'){
  await assert.rejects(native.invoke(original,'workspace.bounds',{projectId:'p',windowId:'main',groups:[]}),{code:'IPC_DENIED'});assert.equal(original.view.visible,false);
  receipt(native,root);for(const surface of native.projectRecords(target.id))receipt(native,surface);
  root.win.contentView.addChildView=add;await native.bindProject(root,'p');
  assert.equal(native.surfaces.get(original.viewId),original);assert.equal(original.dead,false);
  await native.invoke(original,'workspace.document.publish',{projectId:'p',relPath:'unsaved.txt',text:'UNSAVED DOCUMENT — CONTINUED',dirty:true});
  assert.equal((await native.invoke(original,'workspace.document.snapshot',{projectId:'p',relPath:'unsaved.txt'})).text,'UNSAVED DOCUMENT — CONTINUED');
  await native.closeProject(target.id);assert.equal(native.projectRecords(target.id).length,0);assert.equal(original.dead,false);
  await native.closeProject('p');assert.equal(native.surfaces.size,0);assert.equal(original.dead,true);assert.equal(root.projectId,null);
 }
});
test('project binding commit rolls back shell scope when post-flip notification fails',async t=>{
 const {native,root}=await fixture(t);
 const directory=await mkdtemp(path.join(os.tmpdir(),'binding-commit-rollback-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 await mkdir(path.join(directory,'B'));const target=await native.host.storage.register(path.join(directory,'B'));
 native.host.requireRegisteredProject=id=>native.host.storage.requireRegistered(id);
 const source=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'unsaved.txt'}});
 native.layouts.set('p',source);native.layouts.set(target.id,createLayout(target.id));native.activeProjectId='p';
 await native.reconcile(source);
 receipt(native,root);for(const surface of native.projectRecords('p'))receipt(native,surface);
 const originalSend=root.wc.send.bind(root.wc);
 root.wc.send=(channel,payload)=>{if(channel==='nozeli:workspace-changed'&&payload.layout.projectId===target.id)throw Object.assign(new Error('controlled post-flip notification failure'),{code:'COMMIT_NOTIFY_FAILED'});return originalSend(channel,payload);};
 await assert.rejects(native.invoke(root,'workspace.project',{projectId:target.id}),{code:'COMMIT_NOTIFY_FAILED'});
 assert.equal(root.projectId,'p','failed commit must not leave the shell record on the unannounced target');
 assert.equal(native.activeProjectId,'p');
 assert.equal(native.projectRecords(target.id).length,0,'staged target surfaces are cleaned up');
 native.authorize({sender:root.wc,senderFrame:root.wc.mainFrame},'state.write',{projectId:'p'});
 await native.saveRecovery(root,{projectId:'p',generation:1,workspace:{draft:'KEEP_AFTER_BIND_FAILURE'}});
 assert.equal((await native.host.storage.getRecovery('p','workspace:shell')).workspace.draft,'KEEP_AFTER_BIND_FAILURE');
 assert.throws(()=>native.authorize({sender:root.wc,senderFrame:root.wc.mainFrame},'state.read',{projectId:target.id}),{code:'PROJECT_SCOPE_DENIED'});
});
test('layout broadcast isolates a destroyed recipient instead of derailing the commit',async t=>{
 const {native,root}=await fixture(t);
 const directory=await mkdtemp(path.join(os.tmpdir(),'binding-dead-recipient-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 await mkdir(path.join(directory,'B'));const target=await native.host.storage.register(path.join(directory,'B'));
 native.host.requireRegisteredProject=id=>native.host.storage.requireRegistered(id);
 const source=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'unsaved.txt'}});
 native.layouts.set('p',source);native.layouts.set(target.id,reduceLayout(createLayout(target.id),{type:'open',view:{kind:'document',relPath:'target.txt'}}));native.activeProjectId='p';
 await native.reconcile(source);
 const deadWindow=new Window(),deadRoot=native.register(deadWindow.webContents,{role:'detached',projectId:target.id,windowId:'dead-window',win:deadWindow});
 native.windows.set(deadRoot.windowId,deadRoot);
 deadRoot.wc.send=()=>{throw Object.assign(new Error('Object has been destroyed'),{code:'OBJECT_DESTROYED'});};
 deadRoot.wc.isDestroyed=()=>true;
 const reported=[];native.onError=error=>reported.push(error);
 receipt(native,root);for(const surface of native.projectRecords('p'))receipt(native,surface);
 const result=await native.invoke(root,'workspace.project',{projectId:target.id});
 assert.equal(result.layout,native.layouts.get(target.id));
 assert.equal(root.projectId,target.id);
 assert.equal(deadRoot.dead,true,'destroyed recipient is retired, not retried');
 assert.equal(reported.length>=1,true,'notification failure is reported through onError, not swallowed');
 native.authorize({sender:root.wc,senderFrame:root.wc.mainFrame},'state.read',{projectId:target.id});
});
test('binding rejects stale resident target parents without moving its guest or changing source visibility',async t=>{
 const {native,root}=await fixture(t);receipt(native,root);
 const directory=await mkdtemp(path.join(os.tmpdir(),'binding-resident-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const target=await native.host.storage.register(directory);native.host.requireRegisteredProject=id=>native.host.storage.requireRegistered(id);
 const source=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'source.txt'}});native.layouts.set('p',source);await native.reconcile(source);
 const sourceSurface=[...native.surfaces.values()][0];receipt(native,sourceSurface);sourceSurface.view.setVisible(true);native.activeProjectId='p';
 const layout=reduceLayout(createLayout(target.id),{type:'open',view:{kind:'report',resourceId:'resident-report'}});native.layouts.set(target.id,layout);
 const targetWin=new Window(),view=new View(),viewId=layout.mainRoot.activeViewId;
 const targetRoot=native.register(targetWin.webContents,{role:'detached',projectId:target.id,windowId:'resident-window',win:targetWin});targetRoot.projectHidden=true;native.windows.set(targetRoot.windowId,targetRoot);
 const resident=native.register(view.webContents,{role:'surface',projectId:target.id,viewId,windowId:targetRoot.windowId,win:targetWin,view});native.surfaces.set(viewId,resident);targetWin.contentView.addChildView(view);view.setVisible(false);
 const preview=new IsolatedPreviewManager({workspace:native});native.isolatedPreview=preview;const guest=new View(),slot=previewSlot(guest,resident,targetWin,'resident-guest');preview.slots.set(slot.id,slot);
 await assert.rejects(native.bindProject(root,target.id),{code:'SURFACE_LOCATION_CHANGED'});
 assert.equal(root.projectId,'p');assert.equal(native.activeProjectId,'p');assert.equal(sourceSurface.view.visible,true);assert.equal(sourceSurface.dead,false);
 assert.equal(resident.win,targetWin);assert.equal(resident.windowId,'resident-window');assert.equal(resident.view.visible,false);assert.equal(targetRoot.projectHidden,true);assert.equal(targetWin.isDestroyed(),false);
 assert.equal(preview.slots.get(slot.id),slot);assert.equal(slot.parentWindow,targetWin);assert(targetWin.children.includes(slot.container));assert(targetWin.children.includes(view));
});
test('a failed hold send releases every owner already held and preserves source admission',async t=>{
 const {native,root}=await fixture(t);
 const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'keep.txt'}});native.layouts.set('p',layout);await native.reconcile(layout);
 const surface=[...native.surfaces.values()][0];surface.wc.onSend=(channel,event)=>{if(channel==='nozeli:workspace-control'&&event.type==='lifecycle-hold'&&event.held)throw Error('hold delivery failed');};
 const directory=await mkdtemp(path.join(os.tmpdir(),'binding-hold-'));t.after(()=>rm(directory,{recursive:true,force:true}));const target=await native.host.storage.register(directory);
 await assert.rejects(native.bindProject(root,target.id),/hold delivery failed/);
 assert.equal(root.projectId,'p');assert.equal(surface.dead,false);
 assert.equal(root.wc.sent.filter(event=>event.payload?.type==='lifecycle-hold').at(-1).payload.held,false);
 assert.equal(surface.wc.sent.filter(event=>event.payload?.type==='lifecycle-hold').at(-1).payload.held,false);
});
test('cross-project docking waits for completed activation without holding the target serial queue',async t=>{
 const {native,root}=await fixture(t);
 const directory=await mkdtemp(path.join(os.tmpdir(),'binding-dock-'));t.after(()=>rm(directory,{recursive:true,force:true}));const target=await native.host.storage.register(directory);
 native.host.requireRegisteredProject=id=>native.host.storage.requireRegistered(id);
 let layout=reduceLayout(createLayout(target.id),{type:'open',view:{kind:'document',relPath:'B.txt'}});const viewId=layout.mainRoot.activeViewId;
 layout=reduceLayout(layout,{type:'detach',viewId,windowId:'B-window'});native.layouts.set(target.id,layout);
 const targetWin=new Window(),targetRoot=native.register(targetWin.webContents,{role:'detached',projectId:target.id,windowId:'B-window',win:targetWin});native.windows.set('B-window',targetRoot);
 await native.reconcile(layout);const resident=native.surfaces.get(viewId),originalView=resident.view;receipt(native,resident);
 let activationReady,activationError;const ready=new Promise(resolve=>activationReady=resolve);
 root.wc.onSend=(channel,event)=>{
  if(channel==='nozeli:flush')void native.saveRecovery(root,{projectId:'p',generation:1,candidate:{text:'KEEP A SHELL DRAFT'},workspace:{draft:'A UNSENT'}}).then(()=>native.acknowledge(root,{requestId:event?.requestId??event,ok:true}));
  if(channel==='nozeli:workspace-control'&&event.type==='project')void (async()=>{
   // A renderer restore may need this queue; the waiting dock must not own it.
   await native.serial(target.id,async()=>{});
   await native.invoke(root,'workspace.project',{projectId:target.id});activationReady();
  })().catch(error=>{activationError=error;activationReady();});
 };
 let finished=false;const docking=native.command(targetRoot,{projectId:target.id,expectedRevision:layout.revision,requestKey:'cross-project-dock',command:{type:'dock',windowId:'B-window',targetGroupId:layout.mainRoot.id}}).then(value=>{finished=true;return value;});
 await ready;if(activationError)throw activationError;
 assert.equal(root.projectId,target.id);assert.equal(finished,false,'host bind alone must not release docking');assert.equal(resident.windowId,'B-window');
 await native.invoke(root,'workspace.activated',{projectId:target.id});await docking;
 assert.equal(resident.view,originalView);assert.equal(resident.windowId,'main');assert.equal(resident.dead,false);assert(root.win.children.includes(originalView));
 assert.equal((await native.host.storage.getRecovery('p','workspace:shell')).workspace.draft,'A UNSENT');
});
test('explicit drawing preparation connects frontdesk without moving content or consuming drafts',async t=>{
 const {native,root}=await fixture(t);
 const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'conversation',viewState:{draftOnly:true,workspace:{draft:'KEEP MAIN DRAFT'}}}});
 native.layouts.set('p',layout);const view=Object.values(layout.views).find(v=>v.kind==='conversation');
 let admissions=0;native.ensureConversation=async(id,target)=>{assert.equal(id,'p');assert.equal(target,'frontdesk');admissions++;};
 const result=await native.invoke(root,'workspace.control',{projectId:'p',type:'conversation-action',action:'prepare',target:'frontdesk'});
 assert.equal(result.ready,true);assert.equal(admissions,1);
 assert.equal(view.viewState.draftOnly,false);assert.equal(view.viewState.workspace.draft,'KEEP MAIN DRAFT');
 assert.equal(native.surfaces.size,0,'preparation does not activate or create a content surface');
 // Stale worker/orchestrator targets persisted by an older frame are refused
 // before any target-specific startup: no admission, no worker wake, and the
 // retained draft-only scene stays untouched.
 for(const action of ['prepare','select','open'])
  await assert.rejects(native.invoke(root,'workspace.control',{projectId:'p',type:'conversation-action',action,target:'ended-work-1'}),{code:'CONVERSATION_TARGET_REJECTED'});
 assert.equal(admissions,1,'a rejected stale worker target never reaches conversation admission or worker startup');
 assert.equal(view.viewState.draftOnly,false);assert.equal(view.viewState.workspace.draft,'KEEP MAIN DRAFT');assert.equal(native.surfaces.size,0);
});
test('refused drawing admission preserves draft-only state and allows explicit retry',async t=>{
 const {native,root}=await fixture(t);
 const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'conversation',viewState:{draftOnly:true}}});native.layouts.set('p',layout);
 native.ensureConversation=async()=>{throw Error('handoff confirmation required');};
 await assert.rejects(native.invoke(root,'workspace.control',{projectId:'p',type:'conversation-action',action:'prepare',target:'frontdesk'}),/handoff confirmation/);
 assert.equal(Object.values(layout.views).find(v=>v.kind==='conversation').viewState.draftOnly,true);
});
test('registered top-frame scope rejects iframe, foreign project and unknown sender',async t=>{const {native,root}=await fixture(t),event={sender:root.wc,senderFrame:root.wc.mainFrame};assert.equal(native.authorize(event,'state.read',{projectId:'p'}),root);assert.throws(()=>native.authorize(event,'state.read',{projectId:'foreign'}),{code:'PROJECT_SCOPE_DENIED'});assert.throws(()=>native.authorize({...event,senderFrame:{url:native.origin,parent:{}}},'state.read',{}),{code:'IPC_DENIED'});assert.throws(()=>native.authorize({sender:new Contents(),senderFrame:root.wc.mainFrame},'state.read',{}),{code:'IPC_DENIED'});});
test('document surfaces and detached windows read appearance preferences but cannot write them',async t=>{
 const {native}=await fixture(t);
 const documentSurface=native.register(new Contents(),{role:'surface',projectId:'p',viewId:'doc',windowId:'main',kind:'document',relPath:'a.txt'});
 const detachedWindow=new Window(),detached=native.register(detachedWindow.webContents,{role:'detached',projectId:'p',windowId:'detached-window',win:detachedWindow});
 for(const record of [documentSurface,detached]){
  const event={sender:record.wc,senderFrame:record.wc.mainFrame};
  assert.equal(native.authorize(event,'settings.appearance.read',{}),record,'the read-only global appearance preference must be readable outside the shell');
  assert.throws(()=>native.authorize(event,'settings.appearance.save',{theme:'dark'}),{code:'IPC_DENIED'},'appearance writes stay shell-owned');
 }
});
test('document menu path operations are limited to the surface’s own project file',()=>{
 const native=new WorkspaceNative({origin:'http://127.0.0.1:9000/',host:{}});
 const document=native.register(new Contents(),{role:'surface',projectId:'p',viewId:'doc',kind:'document',relPath:'a.txt'});
 const report=native.register(new Contents(),{role:'surface',projectId:'p',viewId:'report',kind:'report',relPath:'a.txt'});
 const frozen=native.register(new Contents(),{role:'surface',projectId:'p',viewId:'frozen',kind:'document',relPath:'a.txt',documentSource:{kind:'review'}});
 const event=r=>({sender:r.wc,senderFrame:r.wc.mainFrame});
 const exact={projectId:'p',relPath:'a.txt',action:'reveal'};
 for(const action of ['reveal','openExternal','relativePath'])assert.equal(native.authorize(event(document),'tree.path',{...exact,action}),document);
 for(const payload of [{...exact,projectId:undefined},{...exact,relPath:'b.txt'},{...exact,action:'absolutePath'}])assert.throws(()=>native.authorize(event(document),'tree.path',payload),{code:'IPC_DENIED'});
 assert.throws(()=>native.authorize(event(document),'tree.path',{...exact,projectId:'other'}),{code:'PROJECT_SCOPE_DENIED'});
 assert.throws(()=>native.authorize(event(frozen),'tree.path',exact),{code:'IPC_DENIED'});
 assert.throws(()=>native.authorize(event(report),'tree.path',exact),{code:'IPC_DENIED'});
 assert.throws(()=>native.authorize(event(document),'tree.menu',exact),{code:'IPC_DENIED'});
});
test('history surfaces can render frozen reports but cannot open executable development previews',async t=>{
 const {native}=await fixture(t),wc=new Contents(),history=native.register(wc,{role:'surface',projectId:'p',viewId:'history',kind:'history'}),event={sender:wc,senderFrame:wc.mainFrame};
 assert.equal(native.authorize(event,'isolated-preview.open',{projectId:'p',profile:'staticReport'}),history);
 assert.equal(native.authorize(event,'isolated-preview.reference',{}),history);
 for(const profile of ['offlineDevelopment',undefined])assert.throws(()=>native.authorize(event,'isolated-preview.update',{projectId:'p',profile}),{code:'IPC_DENIED'});
 assert.throws(()=>native.authorize(event,'isolated-preview.open',{projectId:'other',profile:'staticReport'}),{code:'PROJECT_SCOPE_DENIED'});
});
test('demo controls cannot mutate files or sessions and validate seek plus stale owner actions',async t=>{
 const {native,root}=await fixture(t),view=new View();
 const record=native.register(view.webContents,{role:'demo-controls',windowId:'main',projectId:null,win:root.win,view});
 const controls=native.demoControls;controls.record=record;controls.owner=root;controls.ownerGeneration=root.generation;
 controls.model={visible:true,sessionId:'demo-session',epoch:7,stepTotal:33,buttons:[{id:'play',disabled:false}]};
 const event={sender:record.wc,senderFrame:record.wc.mainFrame};
 for(const op of ['file.save','demo.create','demo.transition','project.delete','workspace.demoControls.update'])assert.throws(()=>native.authorize(event,op,{projectId:'p'}),{code:'IPC_DENIED'});
 const invoke=payload=>native.invoke(record,'workspace.demoControls.action',{sessionId:'demo-session',epoch:7,...payload});
 await assert.rejects(invoke({controlId:'play',intent:'play',epoch:6}),{code:'DEMO_CONTROLS_DENIED'});
 await assert.rejects(invoke({controlId:'seek',stepIndex:33}),{code:'DEMO_CONTROLS_DENIED'});
 await assert.rejects(invoke({controlId:'seek',stepIndex:-1}),{code:'DEMO_CONTROLS_DENIED'});
 await invoke({controlId:'seek',stepIndex:5});
 assert.equal(root.wc.sent.at(-1).payload.controlId,'seek');assert.equal(root.wc.sent.at(-1).payload.stepIndex,5);
 controls.model.visible=false;
 await assert.rejects(invoke({controlId:'play',intent:'play'}),{code:'DEMO_CONTROLS_DENIED'});
 root.generation++;
 await assert.rejects(invoke({controlId:'play',intent:'pause'}),{code:'DEMO_CONTROLS_DENIED'});
});
test('CAS and request-key replay are authoritative',async t=>{const {native,root}=await fixture(t);const payload={projectId:'p',expectedRevision:0,requestKey:'first',command:{type:'split',groupId:native.layouts.get('p').mainRoot.id,axis:'x',side:'after'}};const result=await native.command(root,payload);assert.equal(result.layout.revision,1);assert.equal(await native.command(root,payload),result);await assert.rejects(native.command(root,{...payload,requestKey:'second'}),{code:'LAYOUT_STALE'});});
test('flush receipts cannot be forged by another owner or old generation',async t=>{const {native,root}=await fixture(t),other=native.register(new Contents(),{role:'surface',projectId:'p',viewId:'other'});const pending=native.flushOne(root);const requestId=root.wc.sent.at(-1).payload;assert.deepEqual(native.acknowledge(other,{requestId,ok:true}),{accepted:false});assert.deepEqual(native.acknowledge(root,{requestId,ok:false,error:{code:'UNSAVED'}}),{accepted:true});await assert.rejects(pending,{code:'UNSAVED'});});
test('detach and dock keep the identical live WebContentsView without loading it again',async t=>{const {native,root}=await fixture(t);let layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'a.txt'}});native.layouts.set('p',layout);await native.reconcile(layout);const surface=[...native.surfaces.values()][0],view=surface.view,wc=surface.wc;receipt(native,surface);native.detached=async(_layout,item)=>{let r=native.windows.get(item.id);if(r)return r;r=native.register(new Contents(),{role:'detached',windowId:item.id,projectId:'p',win:new Window()});r.ready=true;native.windows.set(item.id,r);return r;};const detached=await native.command(root,{projectId:'p',expectedRevision:layout.revision,requestKey:'detach',command:{type:'detach',viewId:surface.viewId}});assert.equal(native.surfaces.get(surface.viewId).view,view);assert.equal(native.surfaces.get(surface.viewId).wc,wc);assert.notEqual(surface.windowId,'main');assert.equal(native.windows.get(surface.windowId).win.options.parent,undefined);await native.command(root,{projectId:'p',expectedRevision:detached.layout.revision,requestKey:'dock',command:{type:'dock',windowId:surface.windowId}});assert.equal(surface.windowId,'main');assert.equal(surface.wc,wc);});
test('failed flush leaves layout, native owner and source alive',async t=>{const {native,root}=await fixture(t);let layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'a.txt'}});native.layouts.set('p',layout);await native.reconcile(layout);const surface=[...native.surfaces.values()][0];receipt(native,surface,false);await assert.rejects(native.command(root,{projectId:'p',expectedRevision:layout.revision,requestKey:'close',command:{type:'close',viewId:surface.viewId}}),{code:'FLUSH_FAILED'});assert.equal(native.layouts.get('p'),layout);assert.equal(surface.windowId,'main');assert.equal(surface.dead,false);});
test('shell close preserves detached windows and does not stop project services',async t=>{const {native,root}=await fixture(t);receipt(native,root);const child=native.register(new Contents(),{role:'detached',windowId:'detached',projectId:'p',win:new Window()});native.windows.set('detached',child);native.onClose=()=>assert.fail('must not stop application');await native.closeWindow(root);assert.equal(root.win.destroyed,true);assert.equal(child.win.isDestroyed(),false);assert.equal(native.windows.has('detached'),true);});
for(const failure of ['attachment','persistence'])test(`failed report ${failure} restores the same guest and document owner without closing either`,async t=>{
 const {native,root}=await fixture(t);
 const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'report',resourceId:'frozen-report'}});
 native.layouts.set('p',layout);await native.reconcile(layout);
 const surface=[...native.surfaces.values()][0];receipt(native,surface);
 const preview=new IsolatedPreviewManager({workspace:native});native.isolatedPreview=preview;
 const guest=new View(),slot=previewSlot(guest,surface,root.win,'guest');preview.slots.set(slot.id,slot);
 native.detached=async(_layout,item)=>{const r=native.register(new Contents(),{role:'detached',windowId:item.id,projectId:'p',win:new Window()});r.ready=true;native.windows.set(item.id,r);if(failure==='attachment'){const add=r.win.contentView.addChildView;r.win.contentView.addChildView=view=>{if(view===slot.container)throw Error('controlled guest attachment failure');add(view);};}return r;};
 if(failure==='persistence')native.persist=async()=>{assert.notEqual(slot.parentWindow,root.win,'guest was staged into destination before persistence');throw Error('controlled persistence failure');};
 await assert.rejects(native.command(root,{projectId:'p',expectedRevision:layout.revision,requestKey:'report-transfer-rollback',command:{type:'detach',viewId:surface.viewId}}),/controlled .*failure/);
 assert.equal(native.layouts.get('p'),layout);assert.equal(preview.slots.get('guest'),slot);assert.equal(slot.closed,undefined);
 assert.equal(slot.parentWindow,root.win);assert.equal(surface.win,root.win);assert(root.win.children.includes(slot.container));assert(slot.container.children.includes(guest));assert(root.win.children.includes(surface.view));assert.equal(surface.dead,false);
});
for(const rollbackFailure of ['source-add','target-remove','outer-source-add'])test(`multi-guest ${rollbackFailure} rollback failure holds native parents and still restores other guests`,async t=>{
 const {native,root}=await fixture(t),layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'report',resourceId:'frozen-multi-report'}});
 native.layouts.set('p',layout);await native.reconcile(layout);const surface=[...native.surfaces.values()][0];receipt(native,surface);
 const preview=new IsolatedPreviewManager({workspace:native});native.isolatedPreview=preview;
 const guests=[new View(),new View()],slots=guests.map((view,index)=>{const slot=previewSlot(view,surface,root.win,'guest-'+index);preview.slots.set(slot.id,slot);return slot;});
 let target;
 native.detached=async(_layout,item)=>{target=native.register(new Contents(),{role:'detached',windowId:item.id,projectId:'p',win:new Window()});target.ready=true;native.windows.set(item.id,target);const add=target.win.contentView.addChildView,remove=target.win.contentView.removeChildView;target.win.contentView.addChildView=view=>{if(rollbackFailure!=='outer-source-add'&&view===slots[1].container)throw Error('second guest attach fails');add(view);};target.win.contentView.removeChildView=view=>{if(rollbackFailure==='target-remove'&&view===slots[0].container)throw Error('guest rollback remove fails');remove(view);};return target;};
 const addSource=root.win.contentView.addChildView;root.win.contentView.addChildView=view=>{if(rollbackFailure!=='target-remove'&&view===slots[1].container)throw Error('guest rollback add fails');addSource(view);};
 native.persist=async()=>{if(rollbackFailure==='outer-source-add')throw Error('controlled persistence failure');assert.fail('failed attachment must not commit');};
 await assert.rejects(native.command(root,{projectId:'p',expectedRevision:layout.revision,requestKey:'multi-guest-rollback',command:{type:'detach',viewId:surface.viewId}}),rollbackFailure==='outer-source-add'?/controlled persistence failure/:{code:'PREVIEW_ROLLBACK_FAILED'});
 assert.equal(native.layouts.get('p'),layout);assert.equal(surface.win,root.win);assert(root.win.children.includes(surface.view));
 assert.equal(surface.recoveryHeld,true);assert.equal(surface.held,true);assert.equal(surface.previewRecoveryFailed,true);
 assert.equal(target.win.destroyed,undefined);assert.equal(native.windows.get(target.windowId),target);
 assert.equal(preview.slots.size,2);assert(slots.every(slot=>!slot.closed));
 if(rollbackFailure==='source-add'){assert.equal(slots[0].parentWindow,root.win);assert(root.win.children.includes(slots[0].container));assert.equal(slots[1].parentWindow,null);}
 else if(rollbackFailure==='target-remove'){assert.equal(slots[1].parentWindow,root.win);assert(root.win.children.includes(slots[1].container));assert.equal(slots[0].parentWindow,target.win);assert(target.win.children.includes(slots[0].container));}
 else {for(const slot of slots){assert.equal(slot.parentWindow,target.win);assert(target.win.children.includes(slot.container));}}
 assert(preview.holdsWindow(target.win));await native.reconcile(layout);assert.equal(target.win.destroyed,undefined,'later reconciliation must also retain an unconfirmed guest parent');
 await assert.rejects(native.closeWindow(target),{code:'TRANSFER_RECOVERY_REQUIRED'});
 await assert.rejects(native.command(root,{projectId:'p',expectedRevision:layout.revision,requestKey:'must-not-retransfer',command:{type:'detach',viewId:surface.viewId}}),{code:'TRANSFER_RECOVERY_REQUIRED'});
});

test('hidden resident reading state persists without recursively requiring its busy renderer to flush',async t=>{
 const {native,root}=await fixture(t);let layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'resident.txt'}});native.layouts.set('p',layout);await native.reconcile(layout);
 const resident=[...native.surfaces.values()][0];layout=reduceLayout(layout,{type:'open',view:{kind:'document',relPath:'active.txt'}});native.layouts.set('p',layout);await native.reconcile(layout);for(const surface of native.surfaces.values())receipt(native,surface);
 assert.equal(resident.view.visible,false);
 resident.wc.onSend=(channel,requestId)=>{if(channel==='nozeli:flush')queueMicrotask(()=>native.acknowledge(resident,{requestId,ok:false,error:{code:'REENTRANT_FLUSH',message:'Renderer is waiting for this reading-state write.'}}));};
 const state={scrollTop:240,fileView:{selection:{anchor:0,head:1},materialDigest:'a'.repeat(64),readingPosition:{offset:450,inset:110}}};
 await native.invoke(resident,'workspace.command',{projectId:'p',requestKey:'resident-state',command:{type:'restoreViewState',viewId:resident.viewId,viewState:state}});
 assert.deepEqual(native.layouts.get('p').views[resident.viewId].viewState,state);assert.equal(native.layouts.get('p').revision,layout.revision);assert.equal(resident.view.visible,false);native.layouts.delete('p');assert.deepEqual((await native.layout('p')).views[resident.viewId].viewState,state);
});

for(const failure of ['attachment','persistence'])test(`acknowledged pending state survives ${failure} and is restored under its original layout`,async t=>{
 const {native,root}=await fixture(t),layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'report',resourceId:'pending-state-report'}});
 native.layouts.set('p',layout);await native.reconcile(layout);const surface=[...native.surfaces.values()][0];receipt(native,surface);
 const first={scrollTop:180,readingSelection:'preserve acknowledged selection'};let writes=0;
 const preview=new IsolatedPreviewManager({workspace:native});native.isolatedPreview=preview;const guest=new View(),slot=previewSlot(guest,surface,root.win,'guest');preview.slots.set(slot.id,slot);
 native.detached=async(_layout,item)=>{const r=native.register(new Contents(),{role:'detached',windowId:item.id,projectId:'p',win:new Window()});r.ready=true;native.windows.set(item.id,r);await native.invoke(surface,'workspace.command',{projectId:'p',command:{type:'restoreViewState',viewId:surface.viewId,viewState:first}});if(failure==='attachment'){const add=r.win.contentView.addChildView;r.win.contentView.addChildView=view=>{if(view===slot.container)throw Error('controlled attachment failure');add(view);};}return r;};
 native.persist=async()=>{writes++;if(failure==='persistence'&&writes===1)throw Error('controlled persistence failure');};
 await assert.rejects(native.command(root,{projectId:'p',expectedRevision:layout.revision,requestKey:'pending-state-failure',command:{type:'detach',viewId:surface.viewId}}),/controlled .*failure/);
 await surface.pendingStateFlight;
 const current=native.layouts.get('p');assert.equal(current.revision,layout.revision);assert.equal(current.detached.length,0);assert.equal(surface.windowId,'main');
 assert.deepEqual(current.views[surface.viewId].viewState,first);assert.equal(surface.pendingViewState,null);
});

test('late pending state replaces only its captured predecessor after transfer commit',async t=>{
 const {native,root}=await fixture(t),layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'pending.txt'}});
 native.layouts.set('p',layout);await native.reconcile(layout);const surface=[...native.surfaces.values()][0];receipt(native,surface);
 const first={scrollTop:180},late={scrollTop:240,readingSelection:'newest state'};let release,entered,writes=0;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 native.detached=async(_layout,item)=>{const existing=native.windows.get(item.id);if(existing)return existing;const r=native.register(new Contents(),{role:'detached',windowId:item.id,projectId:'p',win:new Window()});r.ready=true;native.windows.set(item.id,r);await native.invoke(surface,'workspace.command',{projectId:'p',command:{type:'restoreViewState',viewId:surface.viewId,viewState:first}});return r;};
 native.persist=async next=>{writes++;if(writes===1){assert.equal(surface.pendingViewState,first,'capture is retained until persistence succeeds');assert.deepEqual(next.views[surface.viewId].viewState,first);entered();await gate;}};
 const transferring=native.command(root,{projectId:'p',expectedRevision:layout.revision,requestKey:'pending-state-late',command:{type:'detach',viewId:surface.viewId}});
 await started;await native.invoke(surface,'workspace.command',{projectId:'p',command:{type:'restoreViewState',viewId:surface.viewId,viewState:late}});release();
 await transferring;await surface.pendingStateFlight;
 assert.deepEqual(native.layouts.get('p').views[surface.viewId].viewState,late);assert.equal(surface.pendingViewState,null);assert.equal(writes,2);
});
test('a surface stays hidden until its content is ready even when bounds arrive first',async t=>{
  const {native,root}=await fixture(t);
  const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'first.txt'}});
  native.layouts.set('p',layout);await native.reconcile(layout);
  const surface=[...native.surfaces.values()][0];
  assert.equal(surface.ready,false);
  const bounds={windowId:'main',groups:[{groupId:layout.mainRoot.id,viewId:surface.viewId,rect:{x:0,y:40,width:900,height:600}}]};
  await native.invoke(root,'workspace.bounds',bounds);assert.equal(surface.view.visible,false);
  surface.ready=true;
  await native.invoke(root,'workspace.bounds',bounds);assert.equal(surface.view.visible,true);
});
test('switching panes keeps recent surfaces resident for an instant switch-back',async t=>{
  const {native,root}=await fixture(t);receipt(native,root);
  let layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'a.txt'}});
  native.layouts.set('p',layout);await native.reconcile(layout);
  layout=reduceLayout(layout,{type:'open',view:{kind:'document',relPath:'b.txt'}});
  native.layouts.set('p',layout);await native.reconcile(layout);
  const byPath={};for(const s of native.surfaces.values())byPath[s.relPath]=s;
  assert.ok(byPath['a.txt']&&byPath['b.txt'],'both document surfaces exist');
  assert.equal(native.surfaces.has(byPath['a.txt'].viewId),true,'the previous view stays resident');
  const back=reduceLayout(layout,{type:'open',view:{kind:'document',relPath:'a.txt'}});
  native.layouts.set('p',back);await native.reconcile(back);
  assert.equal(native.surfaces.get(byPath['a.txt'].viewId),byPath['a.txt'],'switching back reuses the same surface');
});
test('saved negative desktop coordinates remain in DIP work area',()=>{assert.deepEqual(restoreBounds({x:-1800,y:40,width:900,height:700},{getDisplayMatching:()=>({workArea:{x:-1920,y:0,width:1920,height:1080}})}),{x:-1800,y:40,width:900,height:700});});
test('edit lease belongs to exact document sender and survives another view bootstrap',async t=>{const {native,root}=await fixture(t);const owner=native.register(new Contents(),{role:'surface',projectId:'p',viewId:'owner',windowId:'main',relPath:'a.txt',kind:'document'}),other=native.register(new Contents(),{role:'surface',projectId:'p',viewId:'other',windowId:'main',relPath:'a.txt',kind:'document'});native.bootstrap(owner);assert.equal(native.bootstrap(other).readOnly,true);const event=r=>({sender:r.wc,senderFrame:r.wc.mainFrame});assert.equal(native.authorize(event(owner),'file.save',{projectId:'p',relPath:'a.txt'}),owner);assert.throws(()=>native.authorize(event(other),'file.save',{projectId:'p',relPath:'a.txt'}),{code:'EDIT_LEASE_DENIED'});assert.throws(()=>native.authorize(event(root),'file.save',{projectId:'p',relPath:'a.txt'}),{code:'EDIT_LEASE_DENIED'});});
test('annotation ID mutation resolves persisted resource, rejecting foreign documents',async t=>{const {native}=await fixture(t);native.host.tagStore=async()=>({all:async()=>[{file:{relPath:'a.txt'},tags:[{id:'note-a'}]},{file:{relPath:'b.txt'},tags:[{id:'note-b'}]}]});const r=native.register(new Contents(),{role:'surface',projectId:'p',viewId:'owner',windowId:'main',relPath:'a.txt',kind:'document'});native.bootstrap(r);const payload=await native.resolvePayload(r,'annotation.remove',{projectId:'p',annotationId:'note-a'});assert.equal(payload.relPath,'a.txt');assert.equal(native.authorize({sender:r.wc,senderFrame:r.wc.mainFrame},'annotation.remove',payload),r);await assert.rejects(native.resolvePayload(r,'annotation.update',{projectId:'p',annotationId:'note-b'}),{code:'EDIT_LEASE_DENIED'});});
test('surface flushing waits for content initialization before requesting a save',async t=>{const {native}=await fixture(t);const r=native.register(new Contents(),{role:'surface',projectId:'p',viewId:'owner',windowId:'main',kind:'document',relPath:'a.txt'});await native.invoke(r,'workspace.ready',{});assert.equal(r.ready,false);const pending=native.flushOne(r);await Promise.resolve();assert.equal(r.wc.sent.some(entry=>entry.channel==='nozeli:flush'),false);receipt(native,r);await native.invoke(r,'workspace.ready',{contentReady:true});await pending;assert.equal(r.ready,true);assert.equal(r.wc.sent.filter(entry=>entry.channel==='nozeli:flush').length,1);});
test('recovery hold rejects Office draft/export and annotation mutations',async t=>{const {native}=await fixture(t);const r=native.register(new Contents(),{role:'surface',projectId:'p',viewId:'owner',windowId:'main',kind:'document',relPath:'a.pptx'});native.bootstrap(r);r.recoveryHeld=true;const event={sender:r.wc,senderFrame:r.wc.mainFrame};for(const [op,extra]of [['ppt.draft',{model:{slides:[]}}],['ppt.export',{}],['tag.view',{}],['annotation.remove',{}]])assert.throws(()=>native.authorize(event,op,{projectId:'p',relPath:'a.pptx',...extra}),{code:'TRANSFER_HELD'});});
for(const failure of ['attach','persist'])test(`failed ${failure} rolls native parent back without committing layout or destroying editor`,async t=>{
  const {native,root}=await fixture(t);
  const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'a.txt'}});
  native.layouts.set('p',layout);await native.reconcile(layout);
  const surface=[...native.surfaces.values()][0],view=surface.view,wc=surface.wc;
  surface.view.setBounds({x:40,y:70,width:600,height:400});native.bootstrap(surface);receipt(native,surface);
  let target,persistCalls=0;
  native.detached=async(_layout,item)=>{
    const existing=native.windows.get(item.id);if(existing)return existing;
    target=new Window();
    if(failure==='attach')target.contentView.addChildView=()=>{throw Object.assign(new Error('Native attachment failed'),{code:'ATTACH_FAILED'});};
    const r=native.register(target.webContents,{role:'detached',windowId:item.id,projectId:'p',win:target});r.ready=true;native.windows.set(item.id,r);return r;
  };
  native.persist=async()=>{
    persistCalls++;
    assert.equal(target.children.includes(view),true,'same live native view staged before persistence');
    assert.equal(root.win.children.includes(view),false);
    assert.equal(surface.windowId,'main','ownership remains source until durable commit');
    throw Object.assign(new Error('Disk unavailable'),{code:'PERSIST_FAILED'});
  };
  await assert.rejects(native.command(root,{projectId:'p',expectedRevision:layout.revision,requestKey:'detach-failure',command:{type:'detach',viewId:surface.viewId}}),{code:failure==='attach'?'ATTACH_FAILED':'PERSIST_FAILED'});
  assert.equal(persistCalls,failure==='attach'?0:1);
  assert.equal(native.layouts.get('p'),layout);assert.equal(surface.view,view);assert.equal(surface.wc,wc);
  assert.equal(surface.win,root.win);assert.equal(surface.windowId,'main');assert.equal(surface.dead,false);
  assert.equal(root.win.children.filter(child=>child===view).length,1);assert.equal(target.children.includes(view),false);
  assert.deepEqual(surface.view.getBounds(),{x:40,y:70,width:600,height:400});
  assert.equal(native.leases.get(native.resource('p','a.txt')).windowId,'main');
  assert.equal(wc.sent.some(event=>event.channel==='nozeli:workspace-control'&&event.payload.type==='host'),false);
  assert.equal(target.isDestroyed(),true);assert.equal(surface.held,false);assert.equal(surface.transferring,false);
});
test('trash records host digest after flush and explicit recovery only accepts identical restored source',async t=>{
  const {native,root}=await fixture(t);
  const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'a.txt'}});
  native.layouts.set('p',layout);await native.reconcile(layout);
  const surface=[...native.surfaces.values()][0];receipt(native,surface);native.bootstrap(surface);
  let disk={relPath:'a.txt',digest:'retained-digest',diskPresent:true,text:'retained'},readCount=0;
  native.host.readFile=async(projectId,relPath)=>{assert.equal(projectId,'p');assert.equal(relPath,'a.txt');assert.equal(surface.held,true);readCount++;return disk;};
  await native.mutateTree({projectId:'p',action:'trash',source:'a.txt'},async()=>{
    assert.equal(readCount,1);assert.equal(surface.missingDigest,'retained-digest');disk={relPath:'a.txt',diskPresent:false,digest:null};return {removed:'a.txt'};
  });
  assert.equal(surface.recoveryHeld,true);assert.equal(surface.held,true);assert.equal(native.surfaces.get(surface.viewId),surface);
  const payload={projectId:'p',relPath:'a.txt'};
  await assert.rejects(native.invoke(root,'workspace.recoverResource',payload),{code:'PROJECT_SCOPE_DENIED'});
  await assert.rejects(native.invoke(surface,'workspace.recoverResource',{...payload,relPath:'b.txt'}),{code:'PROJECT_SCOPE_DENIED'});
  await assert.rejects(native.invoke(surface,'workspace.recoverResource',payload),{code:'RESOURCE_MISSING'});
  disk={relPath:'a.txt',digest:'different-digest',diskPresent:true,text:'other'};
  await assert.rejects(native.invoke(surface,'workspace.recoverResource',payload),{code:'CONFLICT'});
  assert.equal(surface.recoveryHeld,true);assert.equal(surface.held,true);assert.equal(surface.missingDigest,'retained-digest');
  disk={relPath:'a.txt',digest:'retained-digest',diskPresent:true,text:'retained'};
  assert.equal(await native.invoke(surface,'workspace.recoverResource',payload),disk);
  assert.equal(surface.recoveryHeld,false);assert.equal(surface.held,false);assert.equal(surface.missingDigest,undefined);
  assert.deepEqual(surface.wc.sent.at(-1),{channel:'nozeli:workspace-control',payload:{type:'transfer-hold',held:false}});
  assert.equal(native.authorize({sender:surface.wc,senderFrame:surface.wc.mainFrame},'file.save',payload),surface);
});
test('loading a named arrangement preserves reopened resource identities, navigation and extra opened files',async t=>{
  const {native,root}=await fixture(t);
  const saved=createLayout('p',{openFiles:['a.txt']});
  await native.namedLayouts.save('p','Reading',saved);
  const current=createLayout('p',{openFiles:['a.txt','extra.txt']});
  const reopened=Object.values(current.views).find(view=>view.relPath==='a.txt'),extra=Object.values(current.views).find(view=>view.relPath==='extra.txt'),conversation=Object.values(current.views).find(view=>view.kind==='conversation');
  reopened.viewState={scrollTop:314,selection:{anchor:7,head:12}};
  const before=structuredClone(current);
  native.layouts.set('p',current);await native.reconcile(current);
  for(const surface of native.surfaces.values())receipt(native,surface);
  const restored=(await native.invoke(root,'workspace.layouts.load',{projectId:'p',name:'Reading'})).layout;
  assert.equal(restored.mainRoot.activeViewId,reopened.id);
  assert.deepEqual(restored.views[reopened.id].viewState,reopened.viewState);
  assert.deepEqual(restored.views[extra.id],extra);
  assert.deepEqual(Object.values(restored.views).filter(view=>view.kind==='conversation').map(view=>view.id),[conversation.id]);
  assert.deepEqual(current,before,'loading cannot mutate the previous layout while committing a replacement');
});

test('frontdesk context clear is limited to shell or same-project conversation surface',async t=>{
 const {native,root}=await fixture(t),op='managed.frontdesk.context.clear',event=r=>({sender:r.wc,senderFrame:r.wc.mainFrame});
 assert.equal(native.authorize(event(root),op,{projectId:'p'}),root);
 const conversation=native.register(new Contents(),{role:'surface',projectId:'p',viewId:'conversation',windowId:'main',kind:'conversation'});assert.equal(native.authorize(event(conversation),op,{projectId:'p'}),conversation);
 const document=native.register(new Contents(),{role:'surface',projectId:'p',viewId:'document',windowId:'main',kind:'document',relPath:'a.txt'});assert.throws(()=>native.authorize(event(document),op,{projectId:'p'}),{code:'CONVERSATION_OWNER_REQUIRED'});assert.throws(()=>native.authorize(event(conversation),op,{projectId:'foreign'}),{code:'PROJECT_SCOPE_DENIED'});
});

test('a content surface switches the frontdesk model only for an existing discussion tag on its own document',async t=>{
 const {native}=await fixture(t),event=r=>({sender:r.wc,senderFrame:r.wc.mainFrame});
 const document=native.register(new Contents(),{role:'surface',projectId:'p',viewId:'document',windowId:'main',kind:'document',relPath:'a.txt'});
 const tags={'a.txt':[{id:'tag-discuss',projection:{kind:'discuss'}},{id:'tag-note',projection:{kind:'note'}},{id:'tag-removed',projection:{kind:'discuss',removed:true}}],'b.txt':[{id:'tag-elsewhere',projection:{kind:'discuss'}}]};
 native.host.tagStore=async(projectId)=>{assert.equal(projectId,'p');return {all:async()=>Object.entries(tags).map(([relPath,list])=>({file:{relPath},tags:list}))};};
 const request=(annotationId,extra={})=>native.resolvePayload(document,'managed.model.set',{projectId:'p',target:'frontdesk',model:'x',...(annotationId===undefined?{}:{annotationId}),...extra});
 const denied={code:'CONVERSATION_OWNER_REQUIRED'};
 // Reading state and options stays read-only for every content surface.
 assert.equal(native.authorize(event(document),'managed.model.options',{projectId:'p',target:'frontdesk'}),document);
 assert.equal(native.authorize(event(document),'managed.collaboration.status',{projectId:'p',target:'frontdesk'}),document);
 // No tag, an unknown tag, a note, a removed tag or a tag on another document grants nothing.
 await assert.rejects(request(),denied);
 for(const id of ['missing','tag-note','tag-removed','tag-elsewhere'])await assert.rejects(request(id),denied);
 // Another Agent target, no explicit target and another project are refused.
 await assert.rejects(request('tag-discuss',{target:'orchestrator'}),denied);
 await assert.rejects(request('tag-discuss',{target:undefined}),denied);
 await assert.rejects(request('tag-discuss',{projectId:'foreign'}),{code:'PROJECT_SCOPE_DENIED'});
 // A client-supplied tag id carries no proof and never authorizes by itself.
 assert.throws(()=>native.authorize(event(document),'managed.model.set',{projectId:'p',target:'frontdesk',model:'x',annotationId:'tag-discuss'}),denied);
 // The existing discussion tag on the displayed document admits exactly one switch.
 const resolved=await request('tag-discuss');
 assert.equal(Object.hasOwn(resolved,'annotationId'),false,'the tag id is consumed and never forwarded to the controller');
 assert.equal(native.authorize(event(document),'managed.model.set',resolved),document);
 // The proof is bound to this payload: a copy carries none and grants nothing.
 assert.throws(()=>native.authorize(event(document),'managed.model.set',{...resolved}),denied);
 assert.throws(()=>native.authorize(event(document),'managed.model.set',structuredClone(resolved)),denied);
 assert.throws(()=>native.authorize(event(document),'managed.frontdesk.context.clear',{projectId:'p'}),denied);
 assert.throws(()=>native.authorize(event(document),'managed.session.command',{projectId:'p'}),denied);
 // A review document is read-only for tags in the UI. The host refuses it even
 // when the view holds the lease (not read-only) and the tag really exists.
 const review=native.register(new Contents(),{role:'surface',projectId:'p',viewId:'review',windowId:'main',kind:'document',relPath:'a.txt',documentSource:{type:'review-version',objectId:'publication-1'}});
 assert.equal(review.readOnly??false,false);
 await assert.rejects(native.resolvePayload(review,'managed.model.set',{projectId:'p',target:'frontdesk',model:'x',annotationId:'tag-discuss'}),denied);
 // Removing the tag withdraws the capability on the very next attempt.
 tags['a.txt']=tags['a.txt'].filter(tag=>tag.id!=='tag-discuss');
 await assert.rejects(request('tag-discuss'),denied);
 // A read-only surface cannot switch, even for its own discussion tag.
 tags['a.txt'].push({id:'tag-discuss',projection:{kind:'discuss'}});
 document.readOnly=true;
 await assert.rejects(request('tag-discuss'),denied);
});

test('detached moved and resized events coalesce and persist only the final bounds',async t=>{
  const {native}=await fixture(t);
  let layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'bounds.txt'}});
  layout=reduceLayout(layout,{type:'detach',viewId:Object.keys(layout.views)[0],windowId:'bounds-window'});native.layouts.set('p',layout);
  native.setupWindow=r=>queueMicrotask(()=>native.invoke(r,'workspace.ready',{}));
  const r=await native.detached(layout,layout.detached[0]);
  t.after(()=>{clearTimeout(r.boundsTimer);r.win.destroy();});
  let writes=0;native.persist=async()=>{writes++;};
  for(let x=-1800;x<-1700;x++){r.win.setBounds({x,y:30,width:900,height:700});r.win.emit('resized');}
  assert.equal(writes,0);
  await new Promise(resolve=>setTimeout(resolve,190));
  assert.equal(writes,1);
  assert.deepEqual(native.layouts.get('p').detached[0].boundsDip,r.win.getBounds());
  r.win.emit('moved');await new Promise(resolve=>setTimeout(resolve,190));assert.equal(writes,1);
});

test('replacing, cancelling and expiring drags removes hiding state and broadcasts completion',async t=>{
  const {native,root}=await fixture(t),groupId=native.layouts.get('p').mainRoot.id;
  const first=await native.drag(root,'workspace.drag.begin',{groupId});
  const second=await native.drag(root,'workspace.drag.begin',{groupId});
  assert.equal(native.drags.has(first.sessionId),false);assert.equal(native.drags.size,1);
  assert.ok(root.wc.sent.some(({payload})=>payload.type==='drag-ended'&&payload.sessionId===first.sessionId));
  native.drags.get(second.sessionId).expires=0;
  await assert.rejects(native.drag(root,'workspace.drag.update',{...second,screenX:0,screenY:0}),{code:'INVALID_DRAG'});
  assert.equal(native.drags.size,0);
  const third=await native.drag(root,'workspace.drag.begin',{groupId});
  root.wc.emit('did-start-navigation',{},native.origin,false,true);
  assert.equal(native.drags.size,0);
  assert.ok(root.wc.sent.some(({payload})=>payload.type==='drag-ended'&&payload.sessionId===third.sessionId));
});

test('drag completion stays active until the layout command settles and cleans up failures',async t=>{
  const {native,root}=await fixture(t),layout=native.layouts.get('p');
  const session=await native.drag(root,'workspace.drag.begin',{groupId:layout.mainRoot.id});
  let release,entered;
  const commandEntered=new Promise(resolve=>{entered=resolve;});
  native.command=async()=>{entered();await new Promise(resolve=>{release=resolve;});throw Object.assign(new Error('failed transfer'),{code:'TRANSFER_FAILED'});};
  const ending=native.drag(root,'workspace.drag.end',{...session,cancelled:false});
  await commandEntered;
  assert.equal(native.drags.has(session.sessionId),true);
  assert.equal(root.wc.sent.some(({payload})=>payload.type==='drag-ended'),false);
  await assert.rejects(native.drag(root,'workspace.drag.begin',{groupId:layout.mainRoot.id}),{code:'INVALID_DRAG'});
  await assert.rejects(native.drag(root,'workspace.drag.end',{...session,cancelled:false}),{code:'INVALID_DRAG'});
  release();await assert.rejects(ending,{code:'TRANSFER_FAILED'});
  assert.equal(native.drags.size,0);
  assert.equal(root.wc.sent.filter(({payload})=>payload.type==='drag-ended').length,1);
});

test('drag-ended bounds consumer restores the active native editor after cancellation',async t=>{
  const {native,root}=await fixture(t);
  const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'visible.txt'}});
  native.layouts.set('p',layout);await native.reconcile(layout);
  const surface=[...native.surfaces.values()][0],group=layout.mainRoot;
  surface.ready=true;
  const bounds={windowId:'main',groups:[{groupId:group.id,viewId:surface.viewId,rect:{x:0,y:40,width:900,height:600}}]};
  await native.invoke(root,'workspace.bounds',bounds);assert.equal(surface.view.visible,true);
  const session=await native.drag(root,'workspace.drag.begin',{viewId:surface.viewId});
  await native.invoke(root,'workspace.bounds',bounds);assert.equal(surface.view.visible,false);
  let consumed;
  root.wc.onSend=(_channel,payload)=>{if(payload.type==='drag-ended')consumed=native.invoke(root,'workspace.bounds',bounds);};
  await native.drag(root,'workspace.drag.cancel',session);await consumed;
  assert.equal(native.drags.size,0);assert.equal(surface.view.visible,true);
});

test('native content resize input is accepted only during its same-window root gesture',async t=>{
 const {native,root}=await fixture(t);const l=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'resize.txt'}});native.layouts.set('p',l);await native.reconcile(l);
 const surface=[...native.surfaces.values()][0];surface.view.setBounds({x:100,y:40,width:600,height:500});
 const input={type:'pane-pointer',eventType:'pointermove',buttons:1,clientX:20,clientY:30};
 await native.invoke(surface,'workspace.control',input);assert.equal(root.wc.sent.some(e=>e.payload.type==='pane-pointer'),false);
 await assert.rejects(native.invoke(surface,'workspace.control',{type:'pane-resize',active:true}),{code:'IPC_DENIED'});
 await native.invoke(root,'workspace.control',{type:'pane-resize',active:true});await native.invoke(surface,'workspace.control',input);
 assert.deepEqual(root.wc.sent.at(-1).payload,{type:'pane-pointer',eventType:'pointermove',buttons:1,clientX:120,clientY:70});
 const count=root.wc.sent.length;await native.invoke(root,'workspace.control',{type:'pane-resize',active:false});await native.invoke(surface,'workspace.control',input);assert.equal(root.wc.sent.length,count);
});

test('a context menu occludes only intersecting content and closing restores native visibility',async t=>{
 const {native,root}=await fixture(t);let layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'left.txt'}});const left=layout.mainRoot.id;
 layout=reduceLayout(layout,{type:'split',groupId:left,axis:'x'});const right=layout.mainRoot.second.id;layout=reduceLayout(layout,{type:'open',groupId:right,view:{kind:'document',relPath:'right.txt'}});native.layouts.set('p',layout);await native.reconcile(layout);
 const surfaces=[...native.surfaces.values()];for(const s of surfaces)s.ready=true;
 const groups=[{groupId:left,viewId:layout.mainRoot.first.activeViewId,rect:{x:0,y:40,width:450,height:600}},{groupId:right,viewId:layout.mainRoot.second.activeViewId,rect:{x:456,y:40,width:450,height:600}}];
 await native.invoke(root,'workspace.bounds',{windowId:'main',groups,overlay:false,overlayRects:[{x:10,y:50,width:200,height:200}]});
 assert.equal(native.surfaces.get(groups[0].viewId).view.visible,false);assert.equal(native.surfaces.get(groups[1].viewId).view.visible,true);
 await native.invoke(root,'workspace.bounds',{windowId:'main',groups,overlay:false,overlayRects:[]});assert(surfaces.every(s=>s.view.visible));
});

test('late layout from before a native resize cannot hide the current visible content',async t=>{
 const {native,root}=await fixture(t);const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'resize-late.txt'}});native.layouts.set('p',layout);await native.reconcile(layout);
 const surface=[...native.surfaces.values()][0];surface.ready=true;root.win.getContentSize=()=>[600,500];
 const groups=[{groupId:layout.mainRoot.id,viewId:surface.viewId,rect:{x:1,y:34,width:598,height:465}}];
 await native.invoke(root,'workspace.bounds',{windowId:'main',viewport:{width:600,height:500},groups});assert.equal(surface.view.visible,true);
 const current=structuredClone(surface.view.bounds);
 const result=await native.invoke(root,'workspace.bounds',{windowId:'main',viewport:{width:1000,height:760},groups:[{...groups[0],rect:{x:1,y:34,width:998,height:725}}]});
 assert.equal(result.stale,true);assert.equal(surface.view.visible,true);assert.deepEqual(surface.view.bounds,current);assert.equal(root.wc.sent.at(-1).payload.type,'viewport-changed');
});

test('a pre-dock layout or out-of-order visibility update cannot blank the current native owner',async t=>{
 const {native,root}=await fixture(t);const l=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'conversation'}});native.layouts.set('p',l);await native.reconcile(l);const s=[...native.surfaces.values()][0];s.ready=true;
 const base={windowId:'main',viewport:{width:1000,height:760},layoutRevision:l.revision,groups:[{groupId:l.mainRoot.id,viewId:s.viewId,rect:{x:0,y:40,width:900,height:600}}],overlay:false};
 await native.invoke(root,'workspace.bounds',{...base,sequence:3});assert.equal(s.view.visible,true);
 const oldLayout=await native.invoke(root,'workspace.bounds',{...base,sequence:4,layoutRevision:l.revision-1,groups:[]});assert.equal(oldLayout.stale,true);assert.equal(s.view.visible,true);
 const oldVisibility=await native.invoke(root,'workspace.bounds',{...base,sequence:2,groups:[],overlay:true});assert.equal(oldVisibility.stale,true);assert.equal(s.view.visible,true);
 await native.invoke(root,'workspace.bounds',{...base,sequence:4,overlay:true});assert.equal(s.view.visible,false);
 await native.invoke(root,'workspace.bounds',{...base,sequence:5});assert.equal(s.view.visible,true);
});

test('bounds awaiting layout across shell reload cannot show content or fence the new shell',async t=>{
 const {native,root}=await fixture(t);
 const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'reload.txt'}});
 native.layouts.set('p',layout);await native.reconcile(layout);
 const surface=native.surfaces.get(layout.mainRoot.activeViewId);surface.ready=true;
 const payload={windowId:'main',projectId:'p',navigationGeneration:root.generation,layoutRevision:layout.revision,viewport:{width:1000,height:760},groups:[{groupId:layout.mainRoot.id,viewId:surface.viewId,rect:{x:0,y:40,width:900,height:600}}]};
 await native.invoke(root,'workspace.bounds',{...payload,sequence:10});assert.equal(surface.view.getVisible(),true);
 const originalBounds=surface.view.getBounds();
 const requireRegisteredProject=native.host.requireRegisteredProject;
 let release;native.host.requireRegisteredProject=()=>new Promise(resolve=>{release=resolve;});
 const pending=native.invoke(root,'workspace.bounds',{...payload,sequence:11,groups:[{...payload.groups[0],rect:{x:20,y:60,width:800,height:500}}]});
 root.wc.emit('did-start-navigation',{},native.origin,false,true);assert.equal(surface.view.getVisible(),false);
 native.host.requireRegisteredProject=requireRegisteredProject;release(await requireRegisteredProject('p'));
 assert.equal((await pending).stale,true);assert.equal(surface.view.getVisible(),false);
 assert.deepEqual(surface.view.getBounds(),originalBounds);
 const late=await native.invoke(root,'workspace.bounds',{...payload,sequence:12});
 assert.equal(late.stale,true);assert.equal(surface.view.getVisible(),false);
 const current=await native.invoke(root,'workspace.bounds',{...payload,navigationGeneration:root.generation,sequence:1});
 assert.notEqual(current.stale,true);assert.equal(surface.view.getVisible(),true);
});

test('conversation admission failure leaves the current document intact and creates no chat surface',async t=>{
 const {native,root}=await fixture(t);const l=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'kept.txt'}});native.layouts.set('p',l);await native.reconcile(l);const original=[...native.surfaces.values()][0];
 native.ensureConversation=async()=>{throw Object.assign(Error('native session missing'),{code:'AGENT_NOT_READY'});};
 await assert.rejects(native.invoke(root,'workspace.control',{type:'conversation-action',target:'frontdesk'}),{code:'AGENT_NOT_READY'});
 assert.deepEqual(native.layouts.get('p'),l);assert.equal(native.surfaces.size,1);assert.equal(native.surfaces.get(original.viewId),original);assert(root.wc.sent.some(e=>e.payload.type==='conversation-unavailable'));
});
test('a disconnected admitted conversation retains its renderer, history and draft without replay',async t=>{
 const {native,root}=await fixture(t);native.ensureConversation=async()=>{};
 const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'conversation',viewState:{draft:'keep me',messages:['history']}}});native.layouts.set('p',layout);await native.reconcile(layout);
 const chat=[...native.surfaces.values()].find(s=>s.kind==='conversation');receipt(native,chat);const metadata=structuredClone(layout.views[chat.viewId]);
 native.command=()=>assert.fail('provider disconnection must not close admitted content');
 for(let i=0;i<2;i++)await native.conversationState('p',{agents:[{target:'frontdesk',closed:true,phase:'closed'}]});
 assert.equal(native.surfaces.get(chat.viewId),chat);assert.equal(chat.dead,false);assert.equal(native.layouts.get('p').mainRoot.activeViewId,chat.viewId);assert.deepEqual(native.layouts.get('p').views[chat.viewId],metadata);
 const notices=chat.wc.sent.filter(event=>event.payload?.type==='conversation-unavailable');assert.equal(notices.length,1);assert.equal(notices[0].payload.retained,true);assert.equal(chat.conversationBlocked,undefined);
 await native.conversationState('p',{agents:[{target:'frontdesk',closed:false,phase:'idle'}]});assert.equal(chat.conversationDisconnected,false);
 // A stale worker target left on an older surface record never steers the
 // disconnect handling: frontdesk liveness stays the single signal even while
 // the stale id sits in configuringTargets.
 chat.conversationTarget='ended-work-1';
 await native.conversationState('p',{configuringTargets:['ended-work-1'],agents:[{target:'frontdesk',closed:true,phase:'closed'}]});
 assert.equal(chat.conversationDisconnected,true);assert.equal(chat.wc.sent.filter(event=>event.payload?.type==='conversation-unavailable').length,2);
 // Ordinary managed.send from a native conversation addresses frontdesk only;
 // explicit background submits (managed.task) keep their own entry.
 const chatEvent={sender:chat.wc,senderFrame:chat.wc.mainFrame},shellEvent={sender:root.wc,senderFrame:root.wc.mainFrame};
 assert.equal(native.authorize(chatEvent,'managed.send',{projectId:'p',target:'frontdesk',text:'hi'}),chat);
 assert.equal(native.authorize(chatEvent,'managed.send',{projectId:'p',text:'default stays frontdesk'}),chat);
 assert.equal(native.authorize(chatEvent,'managed.task',{projectId:'p',requestKey:'explicit-background',text:'background submit'}),chat);
 assert.throws(()=>native.authorize(chatEvent,'managed.send',{projectId:'p',target:'ended-work-1',text:'hi'}),{code:'CONVERSATION_TARGET_REJECTED'},'a native conversation surface cannot address a Worker session');
 assert.equal(native.authorize(shellEvent,'managed.send',{projectId:'p',target:'ended-work-1',text:'hi'}),root,'the main-window shell keeps the internal provider-control channel');
 await native.conversationState('p',{agents:[{target:'frontdesk',closed:false,phase:'idle'}]});assert.equal(chat.conversationDisconnected,false);
});

test('context reload and compaction retain the same native conversation and unsent draft',async t=>{
 const {native}=await fixture(t);native.ensureConversation=async()=>{};
 const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'conversation',viewState:{draft:'Unsent original',messages:['native history']}}});native.layouts.set('p',layout);await native.reconcile(layout);
 const chat=[...native.surfaces.values()].find(surface=>surface.kind==='conversation');receipt(native,chat);
 for(const phase of ['reloading','compacting','idle']){
  await native.conversationState('p',{agents:[{target:'frontdesk',closed:false,restarting:false,phase}]});
  assert.equal(native.surfaces.get(chat.viewId),chat);assert.equal(chat.dead,false);assert.equal(native.layouts.get('p').mainRoot.activeViewId,chat.viewId);assert.equal(native.layouts.get('p').views[chat.viewId].viewState.draft,'Unsent original');
 }
});


for(const edited of [false,true])test(edited?'editing a recovered pending question creates a distinct handoff':'pending drawing recovery survives another crash without duplicating the persisted attachment',async t=>{
 const {native,root}=await fixture(t),project=await native.host.requireProject('p'),projectId=project.id;
 root.projectId=projectId;native.host.requireProject=id=>native.host.storage.requireRegistered(id);native.host.requireRegisteredProject=native.host.requireProject;
 const materials={text:'keep my frontdesk draft',quote:{text:'keep my quote'},pending:[]};
 const viewState={draftOnly:true,conversationInput:{projectId,target:'worker'},conversationMaterials:{frontdesk:materials}},layout=reduceLayout(createLayout(projectId),{type:'open',view:{kind:'conversation'}}),chatId=layout.mainRoot.activeViewId;
 layout.views[chatId].viewState=viewState;
 native.layouts.set(projectId,layout);await native.persist(layout);
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ioAAAAASUVORK5CYII=','base64'),dataUrl='data:image/png;base64,'+png.toString('base64');
 const attachments=new ProjectAttachments(native.host.storage);native.host.attachMaterial=input=>attachments.attach(input);
 const attachment=await attachments.attach({projectId,name:'pending.png',mime:'image/png',source:'drawing',size:png.length,bytes:png.toString('base64')});
 const store=new WorkspaceCaptureStore({directory:path.join(await native.host.storage.recoveryDirectory(projectId),'drawing-captures')}),id='pending-receipt-1',drawing={schema:'nozeli.region-drawing-v1',width:1,height:1,strokes:[]},target={regionImage:{dataUrl},card:{message:'original question'}};
 await store.saveFrozen({id,projectId,width:1,height:1,tiles:[{id:'main',width:1,height:1,layers:[{bounds:{x:0,y:0,width:1,height:1},dataUrl}]}]});
 await store.saveDrawing(id,projectId,{drawing,target});await store.saveResult(id,projectId,{attachment,state:'pending-delivery',drawing,card:target.card,sources:[]});
 // Recipient persistence succeeded before the process lost the result acknowledgement.
 await native.deliverDrawing({projectId,window:{windowId:'main'}},{type:'drawing-material',projectId,target:'frontdesk',deliveryId:id,attachment,sources:[],card:target.card});
 root.win.isMinimized=()=>false;root.win.isVisible=()=>true;root.wc.executeJavaScript=async()=>false;
 const makeCapture=()=>new WorkspaceCapture({workspace:native,host:native.host,deliver:(session,event)=>native.deliverDrawing(session,event)});
 const first=makeCapture(),fork=await first.begin(root,{recoverId:id});await first.shutdown();
 // A second crash/restart follows the fork, not the original pending record.
 const restarted=makeCapture(),resumed=await restarted.begin(root,{recoverId:fork.captureId});
 await restarted.invoke({sender:root.wc,senderFrame:root.wc.mainFrame},'commit',{captureId:resumed.captureId,png:dataUrl,drawing,target:{...target,card:{message:edited?'revised question':'original question'}}});
 const state=(await native.layout(projectId)).views[chatId].viewState,frontdesk=state.conversationMaterials.frontdesk;
 assert.equal(state.conversationInput.target,'worker');assert.equal(frontdesk.text,materials.text);assert.deepEqual(frontdesk.quote,materials.quote);
 assert.deepEqual(frontdesk.pending.map(item=>item.frozenText),edited?['original question','revised question']:['original question']);
 assert.equal(frontdesk.pending[0].deliveryId,id);
 if(edited)assert.notEqual(frontdesk.pending[1].deliveryId,id);
 assert.equal((await store.load(id,projectId)).result.state,edited?'pending-delivery':'delivered');
 assert.equal((await store.load(resumed.captureId,projectId)).result.state,'delivered');
});
test('closing a project allows initial view-state retention but rejects new layout mutations',async t=>{
 const {native,root}=await fixture(t),surface=native.register(new Contents(),{role:'surface',projectId:'p',windowId:'main',viewId:'loading',kind:'document',relPath:'a.txt'});
 native.lifecycle.set('p',{operationId:'closing'});
 const event={sender:surface.wc,senderFrame:surface.wc.mainFrame};
 assert.equal(native.authorize(event,'workspace.command',{projectId:'p',command:{type:'restoreViewState',viewId:surface.viewId,viewState:{scrollTop:180}}}),surface);
 assert.throws(()=>native.authorize({sender:root.wc,senderFrame:root.wc.mainFrame},'workspace.command',{projectId:'p',command:{type:'split'}}),{code:'PROJECT_LIFECYCLE_ACTIVE'});
 assert.throws(()=>native.authorize(event,'file.save',{projectId:'p',relPath:'a.txt'}),{code:'PROJECT_LIFECYCLE_ACTIVE'});
});
test('workspace.focus hands off via parked returnFocus and drops stale requests',async t=>{
 const {native,root}=await fixture(t);
 const opened=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'focus-note.md'}});
 native.layouts.set('p',opened);const viewId=opened.mainRoot.activeViewId;
 const surface=native.register(new Contents(),{role:'surface',projectId:'p',windowId:'main',viewId,kind:'document',relPath:'focus-note.md',view:new View()});
 native.surfaces.set(viewId,surface);
 surface.view.getVisible=()=>surface.view.visible;
 let focused=0;surface.wc.focus=()=>focused++;
 const control=()=>surface.wc.sent.filter(message=>message.channel==='nozeli:workspace-control'&&message.payload?.type==='focus-content').length;
 // Fresh surface: not ready yet, still occluded by the asking dialog — park, fire nothing.
 surface.ready=false;surface.view.visible=false;
 assert.deepEqual(await native.invoke(root,'workspace.focus',{projectId:'p',viewId}),{});
 assert.equal(focused,0);assert.equal(control(),0);assert.equal(typeof surface.returnFocus,'function');
 // Another view takes the pane: the parked focus must not steal it once ready.
 native.layouts.set('p',reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'focus-other.md'}}));
 surface.ready=true;surface.view.visible=true;surface.returnFocus();
 assert.equal(focused,0);assert.equal(control(),0);assert.equal(typeof surface.returnFocus,'function','an unsatisfied attempt keeps the request parked');
 // The writer is active again: the hook fires exactly once and clears itself.
 native.layouts.set('p',reduceLayout(native.layouts.get('p'),{type:'activate',viewId}));
 surface.returnFocus?.();
 assert.equal(focused,1);assert.equal(control(),1);assert.equal(surface.returnFocus,null);
 // A satisfied surface focuses immediately, with nothing left parked.
 await native.invoke(root,'workspace.focus',{projectId:'p',viewId});
 assert.equal(focused,2);assert.equal(control(),2);assert.equal(surface.returnFocus,null);
 // A request nothing satisfied expires instead of firing stale.
 surface.ready=false;surface.view.visible=false;
 await native.invoke(root,'workspace.focus',{projectId:'p',viewId});
 const stale=surface.returnFocus;assert.equal(typeof stale,'function');
 const now=Date.now;Date.now=()=>now()+60000;try{stale();}finally{Date.now=now;}
 assert.equal(focused,2);assert.equal(control(),2);assert.equal(surface.returnFocus,null,'expired request is dropped, not left armed');
});
test('open admission settles new document surfaces and reports init failure instead of success',async t=>{
 const {native,root}=await fixture(t);
 const settleRelPath=(relPath,state)=>{const realReconcile=native.reconcile.bind(native);native.reconcile=async layout=>{await realReconcile(layout);for(const surface of native.surfaces.values())if(surface.relPath===relPath){Object.assign(surface,state);surface.wc.onSend=(channel,payload)=>{if(channel==='nozeli:flush')queueMicrotask(()=>native.acknowledge(surface,{requestId:payload?.requestId??payload,ok:true}));};}};return ()=>{native.reconcile=realReconcile;};};
 const command=(relPath,key)=>native.command(root,{projectId:'p',expectedRevision:native.layouts.get('p').revision,requestKey:key,command:{type:'open',view:{kind:'document',relPath}}});
 // A surface whose init terminally failed (unreadable file) must fail the open
 // itself — the dialog caller never sees a success result for a broken surface.
 const restoreFailed=settleRelPath('denied.md',{contentFailed:true,initError:{code:'PATH_UNAVAILABLE',message:'原路径暂不可用，已打开保留副本。'}});
 try{await assert.rejects(command('denied.md','open-denied'),{code:'PATH_UNAVAILABLE'});}
 finally{restoreFailed();}
 // A surface that becomes ready (or recovers a retained draft) admits normally.
 const restoreReady=settleRelPath('fresh.md',{ready:true});
 try{const admitted=await command('fresh.md','open-fresh');assert.equal(admitted.windowId,'main');assert(Object.values(admitted.layout.views).some(view=>view.relPath==='fresh.md'&&!view.readOnly));}
 finally{restoreReady();}
 // A surface that died before settling must fail the open too, not fall through
 // to success — and no request-key replay may answer the failure with success.
 const restoreDead=settleRelPath('gone.md',{dead:true});
 try{await assert.rejects(command('gone.md','open-dead'),{code:'SURFACE_NOT_READY'});assert.equal([...native.requests.keys()].some(key=>key.endsWith(':open-denied')||key.endsWith(':open-dead')),false,'failed admissions must purge their request-key cache');}
 finally{restoreDead();}
});
test('binding uses durable owner receipts, not unrelated global host idleness or Agent admission',async t=>{
 const {native,root}=await fixture(t);
 const directory=await mkdtemp(path.join(os.tmpdir(),'navigation-critical-path-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const target=await native.host.storage.register(directory);native.host.requireRegisteredProject=id=>native.host.storage.requireRegistered(id);
 const source=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'draft.txt'}});native.layouts.set('p',source);await native.reconcile(source);
 const original=native.projectRecords('p')[0];native.bootstrap(original);original.view.setVisible(true);
 await native.invoke(original,'workspace.document.publish',{projectId:'p',relPath:'draft.txt',text:'KEEP LIVE DRAFT',dirty:true});
 const destination=reduceLayout(createLayout(target.id,{workspace:{minimized:true}}),{type:'open',view:{kind:'conversation',viewState:{workspace:{draft:'UNSENT TARGET'},conversationMaterials:{frontdesk:{pending:[]}}}}});native.layouts.set(target.id,destination);
 const host=new DesktopHost(directory);let release;const unrelated=host.track(new Promise(resolve=>release=resolve));t.after(async()=>{release();await unrelated;});native.host.settled=()=>host.settled();
 let admissions=0;native.ensureConversation=()=>{admissions++;return new Promise(()=>{});};
 let releaseSave,entered;const durable=new Promise(resolve=>releaseSave=resolve),saving=new Promise(resolve=>entered=resolve);receipt(native,root);original.ready=true;
 original.wc.onSend=(channel,requestId)=>{if(channel==='nozeli:flush')void(async()=>{entered();await durable;await native.saveRecovery(original,{projectId:'p',viewId:original.viewId,generation:1,candidate:{text:'KEEP LIVE DRAFT'}});native.acknowledge(original,{requestId,ok:true});})();};
 const binding=native.bindProject(root,target.id);await saving;assert.equal(root.projectId,'p');assert.equal(original.view.visible,true);releaseSave();
 const result=await binding;assert.equal(host.active,1,'unrelated real host task is still pending');assert.equal(admissions,0);
 const conversation=Object.values(result.layout.views).find(view=>view.kind==='conversation'),owner=native.surfaces.get(conversation.id);
 assert.equal(conversation.viewState.draftOnly,true);assert.equal(conversation.viewState.workspace.draft,'UNSENT TARGET');assert.equal(owner.conversationAdmitted,false);assert.equal(owner.ready,false,'navigation never fabricates content readiness');assert.equal(owner.view.visible,false);
 assert.equal(original.dead,false);assert.equal((await native.host.storage.getRecovery('p',`workspace:${original.viewId}`)).candidate.text,'KEEP LIVE DRAFT');
 native.ensureConversation=async()=>{admissions++;};await native.invoke(owner,'workspace.control',{projectId:target.id,type:'conversation-action',action:'prepare',target:'frontdesk'});
 assert.equal(admissions,1);assert.equal(owner.conversationAdmitted,true);assert.equal(native.layouts.get(target.id).views[owner.viewId].viewState.draftOnly,false);
 receipt(native,owner);receipt(native,original);await native.bindProject(root,'p');await native.bindProject(root,target.id);
 assert.equal(native.surfaces.get(owner.viewId),owner);assert.equal(admissions,1,'cached admitted owner is reused without another connection');
});
for(const failure of ['unready','flush-timeout','generation'])test(`binding ${failure} refuses navigation without losing the original scene`,async t=>{
 const {native,root}=await fixture(t);const directory=await mkdtemp(path.join(os.tmpdir(),'navigation-refusal-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const target=await native.host.storage.register(directory);native.host.requireRegisteredProject=id=>native.host.storage.requireRegistered(id);native.layouts.set(target.id,createLayout(target.id));
 const source=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'retained.txt'}});native.layouts.set('p',source);await native.reconcile(source);
 const owner=native.projectRecords('p')[0];owner.view.setVisible(true);native.bootstrap(owner);await native.invoke(owner,'workspace.document.publish',{projectId:'p',relPath:'retained.txt',text:'ORIGINAL BUFFER',dirty:true});
 let started;const entered=new Promise(resolve=>started=resolve);receipt(native,root);const send=root.wc.onSend;root.wc.onSend=(channel,payload)=>{send(channel,payload);if(channel==='nozeli:flush')started();};
 owner.ready=failure!=='unready';if(failure==='generation')owner.wc.onSend=(channel,requestId)=>{if(channel==='nozeli:flush')queueMicrotask(()=>{root.generation++;native.acknowledge(owner,{requestId,ok:true});});};
 t.mock.timers.enable({apis:['setTimeout']});const binding=native.bindProject(root,target.id),refused=assert.rejects(binding,{code:failure==='generation'?'SHELL_CHANGED':failure==='unready'?'SURFACE_NOT_READY':'FLUSH_TIMEOUT'});
 await entered;if(failure!=='generation')t.mock.timers.tick(10000);await refused;
 assert.equal(root.projectId,'p');assert.equal(owner.dead,false);assert.equal(owner.view.visible,true);assert.equal(native.surfaces.get(owner.viewId),owner);assert.equal(native.projectRecords(target.id).length,0);
 assert.equal((await native.invoke(owner,'workspace.document.snapshot',{projectId:'p',relPath:'retained.txt'})).text,'ORIGINAL BUFFER');
 assert.equal(owner.wc.sent.filter(event=>event.payload?.type==='lifecycle-hold').at(-1).payload.held,false);assert.equal(native.receipts.size,0);
});
test('background session events cannot close a cached main-window conversation through another project shell',async t=>{
 const {native,root}=await fixture(t);const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'conversation',viewState:{draftOnly:true,workspace:{draft:'BACKGROUND DRAFT'}}}});native.layouts.set('p',layout);await native.reconcile(layout);
 const owner=native.projectRecords('p')[0];owner.conversationAdmitted=true;owner.view.setVisible(false);root.projectId='other-project';
 native.command=()=>assert.fail('background session event must not mutate the active shell layout');
 await native.conversationState('p',{agents:[]});
 assert.equal(native.surfaces.get(owner.viewId),owner);assert.equal(owner.dead,false);assert.equal(owner.conversationBlocked,undefined);assert.equal(owner.wc.sent.some(event=>event.payload?.type==='conversation-unavailable'),false);
 assert.equal(native.layouts.get('p').views[owner.viewId].viewState.workspace.draft,'BACKGROUND DRAFT');
});
test('explicit conversation prepare awaits real admission and retains drafts on failure or changed scope',async t=>{
 const {native,root}=await fixture(t);const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'conversation',viewState:{draftOnly:true,workspace:{draft:'DO NOT SEND'}}}});native.layouts.set('p',layout);await native.reconcile(layout);
 const owner=native.projectRecords('p')[0];let admit,entered;const starting=new Promise(resolve=>entered=resolve);native.ensureConversation=()=>{entered();return new Promise(resolve=>admit=resolve);};
 let complete=false;const preparing=native.invoke(owner,'workspace.control',{projectId:'p',type:'conversation-action',action:'prepare',target:'frontdesk'}).then(value=>{complete=true;return value;});await starting;
 assert.equal(complete,false);assert.equal(layout.views[owner.viewId].viewState.draftOnly,true);assert.equal(owner.conversationAdmitted,false);assert.equal(owner.wc.sent.some(event=>event.payload?.type==='drawing-connect'),false);
 admit();await preparing;assert.equal(owner.conversationAdmitted,true);assert.equal(layout.views[owner.viewId].viewState.workspace.draft,'DO NOT SEND');
 layout.views[owner.viewId].viewState.draftOnly=true;owner.conversationAdmitted=false;
 native.ensureConversation=async()=>{throw Object.assign(Error('admission refused'),{code:'AGENT_NOT_READY'});};
 await assert.rejects(native.invoke(owner,'workspace.control',{projectId:'p',type:'conversation-action',action:'prepare',target:'frontdesk'}),{code:'AGENT_NOT_READY'});
 assert.equal(layout.views[owner.viewId].viewState.draftOnly,true);assert.equal(owner.conversationAdmitted,false);
 const restarting=new Promise(resolve=>entered=resolve);native.ensureConversation=()=>{entered();return new Promise(resolve=>admit=resolve);};
 const stale=native.invoke(owner,'workspace.control',{projectId:'p',type:'conversation-action',action:'prepare',target:'frontdesk'}),refused=assert.rejects(stale,{code:'PROJECT_SCOPE_DENIED'});
 // Wait for the real admission gate, not a timer or fabricated readiness.
 await restarting;owner.generation++;admit();await refused;
 assert.equal(layout.views[owner.viewId].viewState.draftOnly,true);assert.equal(owner.conversationAdmitted,false);assert.equal(layout.views[owner.viewId].viewState.workspace.draft,'DO NOT SEND');
});
for(const refused of [false,true])test(`binding stages target state ${refused?'read failure preserves source':'snapshot before committing identity'}`,async t=>{
 const {native,root}=await fixture(t);const directory=await mkdtemp(path.join(os.tmpdir(),'binding-state-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const target=await native.host.storage.register(directory);native.host.requireRegisteredProject=id=>native.host.storage.requireRegistered(id);
 const source=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'source.txt'}});native.layouts.set('p',source);await native.reconcile(source);const owner=native.projectRecords('p')[0];native.bootstrap(owner);owner.view.setVisible(true);
 await native.invoke(owner,'workspace.document.publish',{projectId:'p',relPath:'source.txt',text:'SOURCE UNSAVED',dirty:true});receipt(native,root);receipt(native,owner);
 await native.host.storage.putLocal(target.id,'view',{currentRelPath:'target.txt',workspace:{draft:'TARGET DRAFT'},files:{'target.txt':{scrollTop:49}}});
 const readState=native.host.readState;let resume,entered;const started=new Promise(resolve=>entered=resolve);native.host.readState=async id=>{assert.equal(id,target.id);assert.equal(root.projectId,'p');entered();await new Promise(resolve=>resume=resolve);if(refused)throw Object.assign(Error('target state unavailable'),{code:'STATE_UNAVAILABLE'});return readState(id);};
 const binding=native.bindProject(root,target.id);const rejection=refused?assert.rejects(binding,{code:'STATE_UNAVAILABLE'}):null;await started;
 assert.equal(root.projectId,'p');assert.equal(owner.view.visible,true);assert.equal(owner.dead,false);
 assert.throws(()=>native.authorize({sender:root.wc,senderFrame:root.wc.mainFrame},'state.read',{projectId:target.id}),{code:'PROJECT_SCOPE_DENIED'});resume();
 if(refused){await rejection;assert.equal(root.projectId,'p');assert.equal(owner.view.visible,true);assert.equal(native.projectRecords(target.id).length,0);}
 else{const result=await binding;assert.equal(root.projectId,target.id);assert.equal(result.layout.projectId,target.id);assert.equal(result.projectState.state.currentRelPath,'target.txt');assert.equal(result.projectState.state.workspace.draft,'TARGET DRAFT');assert.equal(result.projectState.files['target.txt'].scrollTop,49);}
 assert.equal(owner.dead,false);assert.equal((await native.invoke(owner,'workspace.document.snapshot',{projectId:'p',relPath:'source.txt'})).text,'SOURCE UNSAVED');
});
test('cold binding guests initialize outside shell chrome and enter only a ready validated pane',async t=>{
 const {native,root}=await fixture(t);const directory=await mkdtemp(path.join(os.tmpdir(),'binding-guest-geometry-'));t.after(()=>rm(directory,{recursive:true,force:true}));const target=await native.host.storage.register(directory);native.host.requireRegisteredProject=id=>native.host.storage.requireRegistered(id);
 const destination=reduceLayout(createLayout(target.id,{workspace:{minimized:true}}),{type:'open',view:{kind:'document',relPath:'target.txt'}});native.layouts.set(target.id,destination);receipt(native,root);
 const attachments=[],add=root.win.contentView.addChildView;root.win.contentView.addChildView=view=>{const bounds=view.getBounds();attachments.push({...bounds});assert(bounds.width>=1000&&bounds.height>=760,'cold viewport retains full initialization dimensions');assert(bounds.x+bounds.width<=0&&bounds.y+bounds.height<=0,'cold guest cannot overlap any shell chrome even if attachment resets visibility');view.setVisible(true);add(view);};
 await native.bindProject(root,target.id);const owner=native.projectRecords(target.id)[0],parked=owner.view.getBounds();assert.equal(attachments.length,1);assert.equal(owner.view.visible,false,'hidden reapplied after attachment');assert.equal(owner.ready,false);
 await native.invoke(owner,'workspace.ready',{contentReady:true});assert.deepEqual(owner.view.getBounds(),parked);assert.equal(owner.view.visible,false,'business readiness alone cannot admit chrome-covering geometry');
 const group=destination.mainRoot,rect={x:210,y:70,width:700,height:600};await native.invoke(root,'workspace.bounds',{projectId:target.id,windowId:'main',groups:[{groupId:group.id,viewId:owner.viewId,rect:{...rect,width:1000}}]});assert.deepEqual(owner.view.getBounds(),parked);assert.equal(owner.view.visible,false);
 owner.ready=false;await native.invoke(root,'workspace.bounds',{projectId:target.id,windowId:'main',groups:[{groupId:group.id,viewId:owner.viewId,rect}]});assert.deepEqual(owner.view.getBounds(),rect);assert.equal(owner.view.visible,false,'valid pane geometry cannot fabricate content readiness');
 await native.invoke(owner,'workspace.ready',{contentReady:true});assert.equal(owner.view.visible,false);await native.invoke(root,'workspace.bounds',{projectId:target.id,windowId:'main',groups:[{groupId:group.id,viewId:owner.viewId,rect}]});assert.equal(owner.view.visible,true);assert.deepEqual(owner.view.getBounds(),rect);
 receipt(native,owner);await native.bindProject(root,'p');await native.bindProject(root,target.id);assert.equal(native.surfaces.get(owner.viewId),owner);assert.equal(attachments.length,1,'cached guest remains the same native owner without another attachment');assert.deepEqual(owner.view.getBounds(),rect,'cached pane geometry is not reset to staging bounds');
});
test('pane bounds convert CSS pixels to native DIP without replacing owners or buffers',async t=>{
 const {native,root}=await fixture(t);
 const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'geometry.md'}});native.layouts.set('p',layout);await native.reconcile(layout);
 const surface=[...native.surfaces.values()][0];native.bootstrap(surface);surface.ready=true;
 await native.invoke(surface,'workspace.document.publish',{projectId:'p',relPath:'geometry.md',text:'UNSAVED geometry draft',dirty:true});
 root.wc.getZoomFactor=()=>1.25;
 const group=layout.mainRoot;
 const value=await native.invoke(root,'workspace.bounds',{projectId:'p',windowId:'main',layoutRevision:layout.revision,sequence:1,viewport:{width:800,height:608},groups:[{groupId:group.id,viewId:surface.viewId,rect:{x:80,y:40,width:720,height:568}}]});
 assert.notEqual(value.stale,true);assert.deepEqual(surface.view.getBounds(),{x:100,y:50,width:900,height:710});assert.equal(surface.view.visible,true);
 assert.equal(native.surfaces.get(surface.viewId),surface);assert.equal((await native.invoke(surface,'workspace.document.snapshot',{projectId:'p',relPath:'geometry.md'})).text,'UNSAVED geometry draft');
 const stale=await native.invoke(root,'workspace.bounds',{projectId:'p',windowId:'main',sequence:2,viewport:{width:1000,height:760},groups:[]});assert.equal(stale.stale,true);assert.equal(surface.view.visible,true,'stale viewport cannot blank the last admitted surface');
 for(const event of ['resized','maximize','unmaximize','enter-full-screen','leave-full-screen','restore']){const before=root.wc.sent.length;root.win.emit(event);assert.equal(root.wc.sent.length,before+1);assert.equal(root.wc.sent.at(-1).payload.type,'viewport-changed');}
});
test('unchanged native geometry avoids repeated layout while readiness, occlusion and actual native changes still apply',async t=>{
 const {native,root}=await fixture(t);
 const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'document',relPath:'retained.md'}});native.layouts.set('p',layout);await native.reconcile(layout);
 const surface=[...native.surfaces.values()][0];native.bootstrap(surface);
 await native.invoke(surface,'workspace.document.publish',{projectId:'p',relPath:'retained.md',text:'KEEP DRAFT',dirty:true});
 const rect={x:200,y:60,width:700,height:600},payload={projectId:'p',windowId:'main',layoutRevision:layout.revision,groups:[{groupId:layout.mainRoot.id,viewId:surface.viewId,rect}]};
 let boundsCalls=0,visibilityCalls=0;const setBounds=surface.view.setBounds.bind(surface.view),setVisible=surface.view.setVisible.bind(surface.view);
 surface.view.setBounds=value=>{boundsCalls++;setBounds(value);};surface.view.setVisible=value=>{visibilityCalls++;setVisible(value);};
 await native.invoke(root,'workspace.bounds',payload);assert.deepEqual(surface.view.getBounds(),rect);assert.equal(surface.view.getVisible(),false);
 const initializedCalls=boundsCalls;
 await native.invoke(surface,'workspace.ready',{contentReady:true});await native.invoke(root,'workspace.bounds',payload);assert.equal(surface.view.getVisible(),true);
 const admittedVisibility=visibilityCalls;
 for(let i=0;i<10;i++)await native.invoke(root,'workspace.bounds',payload);
 assert.equal(boundsCalls,initializedCalls);assert.equal(visibilityCalls,admittedVisibility);
 await native.invoke(root,'workspace.bounds',{...payload,overlayRects:[rect]});assert.equal(surface.view.getVisible(),false);
 await native.invoke(root,'workspace.bounds',payload);assert.equal(surface.view.getVisible(),true);
 // A reparent/restore can alter native state outside the ordinary bounds path.
 setBounds({x:-1000,y:-760,width:1000,height:760});setVisible(false);
 await native.invoke(root,'workspace.bounds',payload);assert.deepEqual(surface.view.getBounds(),rect);assert.equal(surface.view.getVisible(),true);
 root.wc.getZoomFactor=()=>.5;await native.invoke(root,'workspace.bounds',payload);assert.deepEqual(surface.view.getBounds(),{x:100,y:30,width:350,height:300});
 const visibleBounds=surface.view.getBounds();const refused=await native.invoke(root,'workspace.bounds',{...payload,layoutRevision:layout.revision+1});assert.equal(refused.stale,true);assert.deepEqual(surface.view.getBounds(),visibleBounds);
 assert.equal((await native.invoke(surface,'workspace.document.snapshot',{projectId:'p',relPath:'retained.md'})).text,'KEEP DRAFT');assert.equal(native.surfaces.get(surface.viewId),surface);
});
test('window controls use native fullscreen and bounded content resize',async t=>{
 const {native,root}=await fixture(t);let full=false,size=null;
 root.win.setFullScreen=value=>{full=value;};root.win.isFullScreen=()=>full;root.win.setContentSize=(width,height)=>{size=[width,height];};
 await native.invoke(root,'workspace.control',{type:'window-control',action:'fullscreen',enabled:true});assert.equal(full,true);
 await native.invoke(root,'workspace.control',{type:'window-control',action:'fullscreen'});assert.equal(full,false);
 await native.invoke(root,'workspace.control',{type:'window-control',action:'resize',width:1280,height:900});assert.deepEqual(size,[1280,900]);
 root.win.isMaximized=()=>false;root.win.isMinimized=()=>false;root.wc.getZoomFactor=()=>1.25;
 const state=await native.invoke(root,'workspace.control',{type:'window-control',action:'state'});
 assert.deepEqual(state.contentSize,{width:1000,height:760},'state reports actual client size, not the last resize request');assert.equal(state.chromeZoomFactor,1.25);assert.equal(state.workArea.width,1920);assert.equal(state.bounds.windowState,'normal');
 await assert.rejects(native.invoke(root,'workspace.control',{type:'window-control',action:'resize',width:NaN,height:900}),{code:'INVALID_BOUNDS'});
});

test('website detach and dock require no document path and retain the live owner',async t=>{
 const {native,root}=await fixture(t);
 let layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'web',url:'https://example.org/paper'}});
 native.layouts.set('p',layout);await native.reconcile(layout);
 const surface=[...native.surfaces.values()][0],view=surface.view,wc=surface.wc;receipt(native,surface);
 native.detached=async(_layout,item)=>{let owner=native.windows.get(item.id);if(owner)return owner;owner=native.register(new Contents(),{role:'detached',windowId:item.id,projectId:'p',win:new Window()});owner.ready=true;native.windows.set(item.id,owner);return owner;};
 let next=await native.command(root,{projectId:'p',expectedRevision:layout.revision,requestKey:'web-detach',command:{type:'detach',viewId:surface.viewId}});
 const windowId=surface.windowId;assert.notEqual(windowId,'main');
 assert.equal(surface.wc,wc);assert.equal(surface.view,view);assert.equal(next.layout.views[surface.viewId].url,'https://example.org/paper');
 next=await native.command(root,{projectId:'p',expectedRevision:next.layout.revision,requestKey:'web-dock',command:{type:'dock',windowId}});
 assert.equal(surface.windowId,'main');assert.equal(surface.wc,wc);assert.equal(surface.view,view);
 assert(root.win.children.includes(view));assert.equal(next.layout.detached.length,0);
});
test('project-terminal ops bind rail registration to the shell and runtime to the exact surface',async t=>{
 const {native,root}=await fixture(t);
 const surface=native.register(new Contents(),{role:'surface',projectId:'p',windowId:'main',viewId:'term-view',kind:'project-terminal'});
 const documentSurface=native.register(new Contents(),{role:'surface',projectId:'p',windowId:'main',viewId:'doc-view',kind:'document'});
 const shellEvent={sender:root.wc,senderFrame:root.wc.mainFrame};
 const surfaceEvent={sender:surface.wc,senderFrame:surface.wc.mainFrame};
 const documentEvent={sender:documentSurface.wc,senderFrame:documentSurface.wc.mainFrame};
 assert.equal(native.authorize(shellEvent,'project-terminal.open',{projectId:'p'}),root);
 assert.throws(()=>native.authorize(surfaceEvent,'project-terminal.open',{projectId:'p'}),{code:'IPC_DENIED'},'only the rail opens a shell');
 for(const op of ['project-terminal.attach','project-terminal.read','project-terminal.write','project-terminal.resize','project-terminal.stop'])assert.equal(native.authorize(surfaceEvent,op,{projectId:'p',viewId:'term-view'}),surface,op+' belongs to the exact terminal surface');
 for(const op of ['project-terminal.attach','project-terminal.write','project-terminal.read'])assert.throws(()=>native.authorize(documentEvent,op,{projectId:'p',viewId:'doc-view'}),{code:'IPC_DENIED'},op+' must not reach documents');
 assert.throws(()=>native.authorize(surfaceEvent,'project-terminal.attach',{projectId:'foreign',viewId:'term-view'}),{code:'PROJECT_SCOPE_DENIED'});
 assert.throws(()=>native.authorize(shellEvent,'project-terminal.attach',{projectId:'p'}),{code:'IPC_DENIED'});
 native.lifecycle.set('p',{operationId:'op'});
 assert.equal(native.authorize(surfaceEvent,'project-terminal.read',{projectId:'p',viewId:'term-view'}),surface,'state stays readable while closing');
 assert.equal(native.authorize(surfaceEvent,'project-terminal.stop',{projectId:'p',viewId:'term-view'}),surface,'cleanup stays reachable while closing');
 assert.throws(()=>native.authorize(surfaceEvent,'project-terminal.write',{projectId:'p',viewId:'term-view'}),{code:'PROJECT_LIFECYCLE_ACTIVE'});
 assert.equal(native.authorize(shellEvent,'project-terminal.open',{projectId:'p'}),root,'open admission stays with the rail; the close gate lives in the host service');
 native.lifecycle.delete('p');
 assert.throws(()=>native.authorize(surfaceEvent,'project-terminal.bogus',{projectId:'p',viewId:'term-view'}),{code:'IPC_DENIED'});
});

test('approval discussion stays bound to its report and cannot open general Worker chat',async t=>{
 const {native}=await fixture(t);
 const layout=reduceLayout(native.layouts.get('p'),{type:'open',view:{kind:'report',resourceId:'todo-a',viewState:{report:{objectId:'publication-a',workId:'work-a'}}}});
 native.layouts.set('p',layout);
 const descriptor=Object.values(layout.views).find(view=>view.kind==='report');
 const report=native.register(new Contents(),{role:'surface',projectId:'p',viewId:descriptor.id,kind:'report'});
 const conversation=native.register(new Contents(),{role:'surface',projectId:'p',kind:'conversation'});
 const document=native.register(new Contents(),{role:'surface',projectId:'p',kind:'document'});
 const historyLayout=reduceLayout(layout,{type:'open',view:{kind:'history',resourceId:'history:earlier-publication-a',viewState:{report:{objectId:'earlier-publication-a',workId:'work-a'}}}});
 native.layouts.set('p',historyLayout);
 const historyDescriptor=Object.values(historyLayout.views).find(view=>view.kind==='history');
 const history=native.register(new Contents(),{role:'surface',projectId:'p',viewId:historyDescriptor.id,kind:'history'});
 const event=record=>({sender:record.wc,senderFrame:record.wc.mainFrame});
 for(const op of ['managed.review.discussion.read','managed.review.discussion.send']){
  assert.equal(native.authorize(event(report),op,{projectId:'p',workId:'work-a',objectId:'publication-a'}),report);
  assert.equal(native.authorize(event(report),op,{projectId:'p',workId:'work-a',objectId:'earlier-publication-a'}),report,'same-Work receipt access survives a publication change; controller checks exact identity');
  assert.throws(()=>native.authorize(event(report),op,{projectId:'p',workId:'work-b',objectId:'publication-b'}),{code:'REVIEW_SCOPE_DENIED'});
  for(const record of [conversation,document])assert.throws(()=>native.authorize(event(record),op,{projectId:'p',workId:'work-a',objectId:'publication-a'}),{code:'REVIEW_SCOPE_DENIED'});
  if(op==='managed.review.discussion.read')assert.equal(native.authorize(event(history),op,{projectId:'p',workId:'work-a',objectId:'earlier-publication-a'}),history);
  else assert.throws(()=>native.authorize(event(history),op,{projectId:'p',workId:'work-a',objectId:'earlier-publication-a'}),{code:'REVIEW_SCOPE_DENIED'});
  assert.throws(()=>native.authorize(event(history),op,{projectId:'p',workId:'work-b',objectId:'publication-b'}),{code:'REVIEW_SCOPE_DENIED'});
 }
 assert.throws(()=>native.authorize(event(conversation),'managed.send',{projectId:'p',target:'work-a',text:'not a review input'}),{code:'CONVERSATION_TARGET_REJECTED'});
 native.lifecycle.set('p',{});
 assert.equal(native.authorize(event(report),'managed.review.discussion.read',{projectId:'p',workId:'work-a',objectId:'publication-a'}),report);
 assert.throws(()=>native.authorize(event(report),'managed.review.discussion.send',{projectId:'p',workId:'work-a',objectId:'publication-a'}),{code:'PROJECT_LIFECYCLE_ACTIVE'});
});
