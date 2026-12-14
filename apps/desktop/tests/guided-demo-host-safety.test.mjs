import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {loadDemoTemplate,createDemoDirectory,demoDirectoryIdentity,sameDemoDirectory,compareDemoFiles} from '../src/main/guided-demo-files.mjs';
import {DesktopHost} from '../src/main/host.mjs';
import {ProjectLifecycle} from '../src/main/project-lifecycle.mjs';
import {createGuidedDemo} from '../src/main/guided-demo.mjs';
import {WorkspaceNative} from '../src/main/workspace-native.mjs';
import {EventEmitter} from 'node:events';
import {GuidedDemoControls,guidedDemoOverlayLayout} from '../src/main/guided-demo-controls.mjs';
import {demoChapters,demoCommands,demoSteps,isDemoChapterId,runDemoLayout} from '../src/domain/guided-demo.mjs';
import {createLayout,reduceLayout} from '../src/domain/workspace-layout.mjs';

function assertOverlayGeometry(layout,width,height){
 for(const rect of Object.values(layout)){
  for(const value of Object.values(rect))assert(Number.isInteger(value));
  assert(rect.width>0&&rect.height>0);assert(rect.x>=0&&rect.y>=0);
  assert(rect.x+rect.width<=width&&rect.y+rect.height<=height);
 }
 const {controls:a,hint:b}=layout;
 assert(a.x+a.width<=b.x||b.x+b.width<=a.x||a.y+a.height<=b.y||b.y+b.height<=a.y,JSON.stringify(layout));
}
test('demo overlays avoid native rectangle collisions across drag points, wrapping heights and window sizes',()=>{
 for(const [width,height] of [[1440,900],[900,300],[480,700],[320,240],[240,120]]){
  for(const controlsHeight of [80,142,420,1200])for(const hintHeight of [120,340,900,4096]){
   for(const position of [null,{x:width/2-224,y:44},{x:0,y:0},{x:width,y:height},{x:-10000,y:10000}]){
    assertOverlayGeometry(guidedDemoOverlayLayout({width,height,controlsHeight,hintHeight,position}),width,height);
   }
  }
 }
});
test('demo layout preserves reachable dragging and hides the optional hint',()=>{
 const input={width:1440,height:900,controlsHeight:142,hintHeight:200,position:{x:500,y:44}};
 const layout=guidedDemoOverlayLayout(input);assertOverlayGeometry(layout,1440,900);
 assert.equal(layout.controls.x,500);assert.equal(layout.controls.y,44);assert.notEqual(layout.hint.y,44);
 const crowded={...input,width:320,height:240,controlsHeight:180,hintHeight:300,position:{x:8,y:8}};
 assert(guidedDemoOverlayLayout(crowded).controls.height<180);
 const alone=guidedDemoOverlayLayout({...crowded,hintVisible:false});
 assert.equal(alone.controls.y,8);assert(alone.controls.y+alone.controls.height<=240);
});
test('hint size, drag and visibility updates all relayout both native overlays',async()=>{
 let size=[360,320];
 const win={isDestroyed:()=>false,getContentSize:()=>size,contentView:{addChildView(){}}};
 const owner={win,ready:true,generation:1},workspace={shell:owner};
 const obstacleEvents=[];
 workspace.surfaces=new Map([['document',{win,ready:true,view:{getBounds:()=>({x:30,y:40,width:260,height:200})},wc:{getZoomFactor:()=>2,send:(_channel,event)=>obstacleEvents.push(event)}}]]);
 const controller=new GuidedDemoControls(workspace);controller.owner=owner;controller.ownerGeneration=1;
 const record=()=>{let bounds={x:0,y:0,width:1,height:1},shown=false;return {win,ready:true,wc:{send(){}},view:{getBounds:()=>bounds,setBounds:value=>{bounds=value;},setVisible:value=>{shown=value;},getVisible:()=>shown}};};
 controller.record=record();controller.hintRecord=record();controller.model={visible:true};controller.hint={visible:true};
 const check=()=>assertOverlayGeometry({controls:controller.record.view.getBounds(),hint:controller.hintRecord.view.getBounds()},...size);
 controller.raise();check();
 assert.deepEqual(obstacleEvents.at(-1),{type:'demo-obstacles',rects:[controller.record.view.getBounds(),controller.hintRecord.view.getBounds()].map(rect=>({x:(rect.x-30)/2,y:(rect.y-40)/2,width:rect.width/2,height:rect.height/2}))});
 await controller.invoke(controller.record,'workspace.demoControls.drag',{x:8,y:44});check();
 controller.hintInvoke(controller.hintRecord,'workspace.demoHint.size',{height:800});check();
 await controller.invoke(controller.record,'workspace.demoControls.size',{height:250});check();
 size=[280,180];controller.raise();check();
 controller.hintUpdate(owner,null);assert.equal(controller.hintRecord.view.getVisible(),false);
 assert.deepEqual(controller.position,{x:8,y:44});
 assert.equal(obstacleEvents.at(-1).rects.length,1);
});


const appRoot=fileURLToPath(new URL('../',import.meta.url));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const closers=new Map();
async function scratch(t){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-demo-host-safety-'));
 closers.set(directory,[]);
 t.after(async()=>{try{for(const close of closers.get(directory)||[])await close();}finally{closers.delete(directory);await fs.rm(directory,{recursive:true,force:true});}});
 return directory;
}
async function copyTemplate(t){
 const directory=await scratch(t),root=path.join(directory,'app');
 await fs.mkdir(path.join(root,'assets'),{recursive:true});
 await fs.cp(path.join(appRoot,'assets','guided-demo'),path.join(root,'assets','guided-demo'),{recursive:true});
 return {directory,root,assets:path.join(root,'assets','guided-demo')};
}
async function materialCopy(t){
 const directory=await scratch(t),template=await loadDemoTemplate(appRoot);
 const copy=await createDemoDirectory({template,examplesRoot:path.join(directory,'examples')});
 return {directory,template,...copy};
}

test('packaged template is hash-checked and every copy has separate real files and directory identity',async t=>{
 const f=await materialCopy(t),second=await createDemoDirectory({template:f.template,examplesRoot:path.join(f.directory,'examples')});
 assert.notEqual(f.root,second.root);
 assert.equal(sameDemoDirectory(f.identity,second.identity),false);
 assert.deepEqual(await compareDemoFiles(f.root,f.expectedFiles),[]);
 assert.deepEqual(Object.keys(f.expectedFiles).sort(),f.template.manifest.files.map(item=>item.path).sort());
 for(const item of f.template.files){
  const copied=await fs.readFile(path.join(f.root,item.path));
  assert.equal(hash(copied),item.sha256);
  assert.equal(copied.length,item.bytes.length);
 }
 const rel=f.template.files[0].path;
 await fs.writeFile(path.join(f.root,rel),'exploration retained in first copy');
 assert.equal(hash(await fs.readFile(path.join(second.root,rel))),f.expectedFiles[rel]);
 assert.equal(hash(await fs.readFile(path.join(f.template.directory,rel))),f.expectedFiles[rel]);
});

test('template byte corruption is rejected before material can be consumed',async t=>{
 const f=await copyTemplate(t),manifest=JSON.parse(await fs.readFile(path.join(f.assets,'manifest.json'),'utf8'));
 const file=path.join(f.assets,manifest.files[0].path),bytes=await fs.readFile(file);
 bytes[0]^=1;await fs.writeFile(file,bytes);
 await assert.rejects(loadDemoTemplate(f.root),{code:'DEMO_TEMPLATE_INVALID'});
});

test('template traversal, duplicate entries and hidden source paths are rejected',async t=>{
 for(const relative of ['../outside.txt','/outside.txt','nested/../../outside.txt','nested\\outside.txt','.hidden.txt']){
  const f=await copyTemplate(t),manifestPath=path.join(f.assets,'manifest.json'),manifest=JSON.parse(await fs.readFile(manifestPath,'utf8'));
  manifest.files[0].path=relative;await fs.writeFile(manifestPath,JSON.stringify(manifest));
  await assert.rejects(loadDemoTemplate(f.root),{code:'DEMO_TEMPLATE_INVALID'},relative);
 }
 const f=await copyTemplate(t),manifestPath=path.join(f.assets,'manifest.json'),manifest=JSON.parse(await fs.readFile(manifestPath,'utf8'));
 manifest.files.push({...manifest.files[0]});await fs.writeFile(manifestPath,JSON.stringify(manifest));
 await assert.rejects(loadDemoTemplate(f.root),{code:'DEMO_TEMPLATE_INVALID'});
});

test('template source and manifest symlinks never become trusted copy inputs',async t=>{
 for(const kind of ['source','manifest']){
  const f=await copyTemplate(t),manifest=JSON.parse(await fs.readFile(path.join(f.assets,'manifest.json'),'utf8'));
  const file=path.join(f.assets,kind==='manifest'?'manifest.json':manifest.files[0].path),outside=path.join(f.directory,'outside');
  await fs.rename(file,outside);await fs.symlink(outside,file);
  await assert.rejects(loadDemoTemplate(f.root),{code:'DEMO_TEMPLATE_INVALID'});
 }
});

test('retention preview sees user hidden content, changed and removed files, and never follows links',async t=>{
 const f=await materialCopy(t),[modified,missing]=f.template.files;
 await fs.writeFile(path.join(f.root,modified.path),'user exploration');
 await fs.unlink(path.join(f.root,missing.path));
 await fs.writeFile(path.join(f.root,'.user-notes'),'private user content');
 await fs.mkdir(path.join(f.root,'.research'));
 await fs.writeFile(path.join(f.root,'.research','draft.md'),'hidden user draft');
 await fs.mkdir(path.join(f.root,'.nozeli'));
 await fs.writeFile(path.join(f.root,'.nozeli','metadata'),'business metadata');
 const outside=path.join(f.directory,'outside.txt');await fs.writeFile(outside,'outside must survive');
 await fs.symlink(outside,path.join(f.root,'external-link'));
 const changes=await compareDemoFiles(f.root,f.expectedFiles),byPath=new Map(changes.map(row=>[row.path,row.kind]));
 assert.equal(byPath.get(modified.path),'modified');assert.equal(byPath.get(missing.path),'missing');
 assert.equal(byPath.get('.user-notes'),'added');assert.equal(byPath.get('.research/draft.md'),'added');
 assert.equal(byPath.get('external-link'),'link');assert.equal(changes.some(row=>row.path.startsWith('.nozeli')),false);
 assert.equal(await fs.readFile(outside,'utf8'),'outside must survive');
 assert.equal(await fs.readFile(path.join(f.root,modified.path),'utf8'),'user exploration');
 assert.equal(f.expectedFiles[modified.path],modified.sha256,'preview cannot bless current disk bytes as a new baseline');
});

test('preview reports incomplete inspection instead of treating bounded or deep content as clean',async t=>{
 const f=await materialCopy(t);
 await fs.mkdir(path.join(f.root,...Array(10).fill('deep')),{recursive:true});
 await fs.writeFile(path.join(f.root,...Array(10).fill('deep'),'user.txt'),'must retain');
 assert.equal((await compareDemoFiles(f.root,f.expectedFiles)).some(row=>row.kind==='uninspected'),true);
 assert.equal((await compareDemoFiles(f.root,f.expectedFiles,{maxEntries:1})).some(row=>row.kind==='uninspected'),true);
});

test('directory identity distinguishes a replacement and refuses symbolic directory aliases',async t=>{
 const f=await materialCopy(t),original=path.join(f.directory,'original');
 await fs.rename(f.root,original);await fs.mkdir(f.root);
 await fs.writeFile(path.join(f.root,'replacement.txt'),'not tutorial owned');
 assert.equal(sameDemoDirectory(f.identity,await demoDirectoryIdentity(f.root)),false);
 await fs.unlink(path.join(f.root,'replacement.txt'));await fs.rmdir(f.root);
 await fs.symlink(original,f.root,'dir');
 await assert.rejects(demoDirectoryIdentity(f.root),{code:'DEMO_ROOT_CHANGED'});
 await assert.rejects(compareDemoFiles(f.root,f.expectedFiles),{code:'DEMO_ROOT_CHANGED'});
});

// Production host, SQLite storage and lifecycle. Only stop/view boundaries and
// trash are controlled dependencies; rename is NOT OS recycle-bin acceptance.
async function lifecycleCopy(t){
 const f=await materialCopy(t),host=new DesktopHost(path.join(f.directory,'profile'));
 closers.get(f.directory).push(()=>host.storage.db.close());
 const project=await host.storage.register(f.root),events=[],trash=path.join(f.directory,'controlled-trash');
 await fs.mkdir(trash);
 const workspace={layouts:new Map(),closeProject:async(projectId,{operationId})=>{events.push('close');return {closed:true,projectId,operationId};}};
 const managed={stopProject:async projectId=>{events.push('stop');return {projectId,confirmationComplete:true};}};
 const lifecycle=new ProjectLifecycle({host,workspace,managed,trashItem:async root=>{events.push('trash');await fs.rename(root,path.join(trash,path.basename(root)));}});
 return {...f,host,project,events,trash,lifecycle};
}

test('real lifecycle preview is non-destructive and only explicit confirmation invokes controlled trash',async t=>{
 const f=await lifecycleCopy(t);
 const preview=await f.lifecycle.preview({projectId:f.project.id,action:'delete-project'});
 assert.equal(preview.permanentDelete,false);assert.deepEqual(preview.removeDirectories,[f.root]);
 assert.deepEqual(f.events,[]);assert.equal((await fs.stat(f.root)).isDirectory(),true);
 assert.equal((await f.host.storage.requireRegistered(f.project.id)).removed,false);
 await assert.rejects(f.lifecycle.execute({token:'renderer-invented-token'}),{code:'LIFECYCLE_CONFIRMATION_EXPIRED'});
 assert.deepEqual(f.events,[]);
 const receipt=await f.lifecycle.execute({token:preview.token});
 assert.equal(receipt.complete,true);assert.equal(receipt.trashed,true);
 assert.deepEqual(f.events,['stop','close','trash']);
 const moved=path.join(f.trash,path.basename(f.root));
 assert.equal(hash(await fs.readFile(path.join(moved,f.template.files[0].path))),f.template.files[0].sha256);
 await assert.rejects(f.lifecycle.execute({token:preview.token}),{code:'LIFECYCLE_CONFIRMATION_EXPIRED'});
 assert.equal(f.events.filter(value=>value==='trash').length,1);
});

test('real lifecycle confirmation rejects manifest changes and replaced root before stopping or trashing',async t=>{
 for(const replacement of ['manifest','root']){
  const f=await lifecycleCopy(t),preview=await f.lifecycle.preview({projectId:f.project.id,action:'delete-project'});
  if(replacement==='manifest'){
   const file=path.join(f.root,'.nozeli','project.json'),manifest=JSON.parse(await fs.readFile(file,'utf8'));
   await fs.writeFile(file,JSON.stringify({...manifest,userChanged:true}));
  }else{
   await fs.rename(f.root,path.join(f.directory,'original-project'));
   await fs.mkdir(f.root);await fs.writeFile(path.join(f.root,'user.txt'),'replacement must survive');
  }
  await assert.rejects(f.lifecycle.execute({token:preview.token}),{code:'PROJECT_IDENTITY_CONFLICT'});
  assert.deepEqual(f.events,[]);
  if(replacement==='root')assert.equal(await fs.readFile(path.join(f.root,'user.txt'),'utf8'),'replacement must survive');
 }
});

test('unavailable trash preserves real tutorial copy and reports needs-attention without permanent fallback',async t=>{
 const f=await lifecycleCopy(t),preview=await f.lifecycle.preview({projectId:f.project.id,action:'delete-project'});
 let attempts=0;f.lifecycle.trashItem=async()=>{attempts++;throw Object.assign(Error('controlled unavailable trash'),{code:'EACCES'});};
 await assert.rejects(f.lifecycle.execute({token:preview.token}),{code:'EACCES'});
 assert.equal(attempts,1);assert.equal((await fs.stat(f.root)).isDirectory(),true);
 assert.equal((await f.host.storage.requireRegistered(f.project.id)).removed,false);
 assert.equal((await f.host.storage.getRecovery(f.project.id,'lifecycle:'+preview.operationId)).phase,'needs-attention');
 assert.equal(hash(await fs.readFile(path.join(f.root,f.template.files[0].path))),f.template.files[0].sha256);
});

let contentsId=0;
// Electron transport boundary only: the manager, workspace owner registry,
// host, project storage, file writes and lifecycle are production modules.
class BoundaryContents extends EventEmitter{
 constructor(){super();this.id=++contentsId;this.sent=[];this.mainFrame={url:'http://127.0.0.1:9000/',parent:null};}
 setWindowOpenHandler(){}
 send(channel,payload){this.sent.push({channel,payload});this.onSend?.(channel,payload);}
 isDestroyed(){return false;}
}
async function demoFixture(t,chapterId='learn'){
 const directory=await scratch(t),userDataDir=path.join(directory,'profile'),examplesRoot=path.join(directory,'examples'),host=new DesktopHost(userDataDir);
 closers.get(directory).push(()=>host.storage.db.close());
 const workspace=new WorkspaceNative({host,userDataDir,origin:'http://127.0.0.1:9000/'});
 const events=[],manager=await createGuidedDemo({host,userDataDir,examplesRoot,appRoot,workspace,onEvent:event=>events.push(event)});
 workspace.guidedDemo=manager;host.guidedDemo=manager;
 manager.lifecycle=new ProjectLifecycle({host,workspace:{layouts:new Map(),closeProject:async()=>{throw Error('preview must never close a project');}},managed:{stopProject:async()=>{throw Error('preview must never stop writers');}},trashItem:async()=>{throw Error('preview must never trash files');}});
 const created=await manager.create({confirmed:true,chapterId}),scope=workspace.register(new BoundaryContents(),{role:'shell',projectId:created.project.id,windowId:'main'});
 scope.ready=true;
 return {directory,userDataDir,examplesRoot,host,workspace,manager,created,scope,events};
}
test('published demo registry uncertainty retains receipts and blocks repeated effects',async t=>{
 const f=await demoFixture(t),id=f.created.project.id,save=f.manager.save.bind(f.manager);
 f.manager.save=async()=>{await save();throw Object.assign(Error('injected directory durability failure'),{committed:true,durability:'uncertain'});};
 await assert.rejects(f.manager.mutate(()=>{f.manager.row(id).requests['uncertain-request']={accepted:true};}),error=>error.committed===true);
 assert.equal(f.manager.row(id).requests['uncertain-request'].accepted,true);
 const published=JSON.parse(await fs.readFile(f.manager.file,'utf8'));assert.equal(published.projects[id].requests['uncertain-request'].accepted,true);
 let effects=0;await assert.rejects(f.manager.mutate(()=>{effects++;}),{code:'DEMO_PERSISTENCE_UNCERTAIN'});assert.equal(effects,0);
});

const binding=value=>({projectId:value.project.id,sessionId:value.session.id,epoch:value.session.epoch});
function currentAction(value){
 const {chapterId,stepIndex}=value.session,step=demoChapters.find(item=>item.id===chapterId).steps[stepIndex];
 return {...binding(value),chapterId,stepIndex,command:demoCommands[step.semantic],args:{semantic:step.semantic,stepId:step.id},relPath:step.relPath};
}
async function bounded(promise,label,ms=3000){
 let timer;
 try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' timed out')),ms);})]);}
 finally{clearTimeout(timer);}
}
async function settlePending(f){
 for(const [requestId,pending] of f.workspace.demoRequests||[]){
  await f.manager.result(pending.record,{projectId:pending.record.projectId,sessionId:pending.sessionId,epoch:pending.epoch,requestId,ok:false,error:{code:'QA_ABORTED',message:'Test cleanup'}});
 }
}

test('each independent chapter carries just its prerequisites and original native steps',()=>{
 const expected={workspace:'map-project map-files map-workspace map-conversation map-todos',markdown:'open-notes md-preview human-edit',annotation:'open-notes local-note discuss-create discuss-send discuss-followup',drawing:'open-image draw-region',review:'frontdesk-ask task-a task-a-done review-open view-diff review-continue task-a-revised review-revised view-diff-revised review-accept',split:'layout-source split',window:'layout-source detach dock',materials:'open-pdf pdf-page open-docx open-pptx',settings:'settings-tour'};
 assert.deepEqual(demoChapters.map(item=>item.id),['learn',...Object.keys(expected)]);
 assert.equal(demoChapters[0].steps,demoSteps);assert.equal(demoSteps.at(-1).semantic,'ui.finish');
 for(const {id,steps} of demoChapters.slice(1)){
  assert.ok(isDemoChapterId(id));assert.deepEqual(steps.map(step=>step.id),expected[id].split(' '));
  for(const step of steps)assert.equal(step,demoSteps.find(original=>original.id===step.id));
 }
 assert.equal(isDemoChapterId('constructor'),false);
});

test('chapter selection, seeking and completion respect the selected bounds and reject foreign actions',async t=>{
 const f=await demoFixture(t,'settings'),{manager,created,scope}=f;
 await assert.rejects(manager.create({confirmed:true,chapterId:'constructor'}),{code:'DEMO_CHAPTER_INVALID'});
 const move=(value,action,extra={})=>manager.transition({...binding(value),action,...extra});
 await assert.rejects(move(created,'chapter',{chapterId:'settings',stepIndex:1}),{code:'DEMO_STEP_INVALID'});
 await assert.rejects(move(created,'chapter'),{code:'DEMO_CHAPTER_INVALID'});
 await assert.rejects(move(created,'seek',{chapterId:'learn',stepIndex:0}),{code:'DEMO_CHAPTER_INVALID'});
 for(const stepIndex of [-1,0.5,1])await assert.rejects(move(created,'seek',{stepIndex}),{code:'DEMO_STEP_INVALID'});
 const playing=await move(created,'seek',{stepIndex:0,resume:true});assert.equal(playing.session.chapterId,'settings');
 await assert.rejects(move(playing,'advance',{stepIndex:2}),{code:'DEMO_STEP_INVALID'});
 await assert.rejects(move(playing,'advance',{stepId:'map-project'}),{code:'DEMO_STEP_INVALID'});
 await assert.rejects(move(playing,'finish'),{code:'DEMO_STEP_INVALID'});
 const ask={...currentAction(playing),command:'conversation.ask',args:{semantic:'frontdesk-ask',stepId:'frontdesk-ask'}};
 await assert.rejects(manager.perform(scope,ask),{code:'DEMO_ARGUMENTS_INVALID'});
 assert.deepEqual((await manager.state(binding(playing))).messages,[]);
 const end=await move(playing,'advance',{stepId:'settings-tour',stepIndex:1});
 await assert.rejects(move(end,'advance'),{code:'DEMO_STEP_INVALID'});
 const finished=await move(end,'finish');assert.equal(finished.session.status,'finished');
 const fresh=await move(finished,'chapter',{chapterId:'markdown'}),open=await move(fresh,'play'),action=currentAction(open);
 await assert.rejects(manager.perform(scope,{...action,chapterId:'annotation'}),{code:'DEMO_CHAPTER_INVALID'});
 await assert.rejects(manager.perform(scope,{...action,stepIndex:1}),{code:'DEMO_STEP_INVALID'});
 await assert.rejects(manager.perform(scope,{...action,args:{...action.args,stepId:'layout-source'}}),{code:'DEMO_ARGUMENTS_INVALID'});
 await assert.rejects(manager.perform(scope,{...action,relPath:'paper.pdf'}),{code:'DEMO_FILE_DENIED'});
 await assert.rejects(manager.perform(scope,{...action,command:'document.edit'}),{code:'DEMO_ARGUMENTS_INVALID'});
 await assert.rejects(manager.exit(binding(finished)),{code:'DEMO_SESSION_STALE'});
});

test('native seek rejects an old chapter model and offsets beyond the live chapter',async t=>{
 const {workspace,scope,created,manager}=await demoFixture(t,'settings');
 workspace.shell=scope;
 const controls=workspace.demoControls,record={ready:true};
 controls.owner=scope;controls.ownerGeneration=scope.generation;controls.record=record;
 controls.model={...binding(created),visible:true,chapterId:'settings',stepTotal:demoSteps.length};
 const seek=stepIndex=>controls.invoke(record,'workspace.demoControls.action',{...binding(created),controlId:'seek',stepIndex});
 await assert.rejects(seek(1),{code:'DEMO_CONTROLS_DENIED'});
 const playing=await manager.transition({...binding(created),action:'play'});
 await seek(0);assert.equal(scope.wc.sent.at(-1).payload.epoch,playing.session.epoch);
 await manager.transition({...binding(playing),action:'chapter',chapterId:'workspace'});
 await assert.rejects(seek(0),{code:'DEMO_CONTROLS_DENIED'});
});

test('manager requires explicit creation, stores private ownership, and stopped manual sends stay fixed offline content',async t=>{
 const f=await demoFixture(t),id=f.created.project.id;
 await assert.rejects(f.manager.create({confirmed:false}),{code:'DEMO_CONFIRM_REQUIRED'});
 assert.equal(f.created.session.status,'paused');assert.equal(f.created.source,'demo-fixture');
 const playing=await f.manager.invoke(f.scope,'demo.transition',{...binding(f.created),action:'play'});
 assert.equal(playing.session.status,'playing');
 const stopped=await f.manager.invoke(f.scope,'demo.transition',{...binding(playing),action:'stop'});
 assert.equal(f.manager.isDemo(id),true);assert.equal(stopped.session.status,'stopped');
 const first=await f.manager.managed('managed.send',{projectId:id,text:'offline question',requestKey:'same-send'});
 const again=await f.manager.managed('managed.send',{projectId:id,text:'offline question',requestKey:'same-send'});
 assert.deepEqual(again,first);assert.equal(first.source,'demo-fixture');
 await assert.rejects(f.manager.managed('managed.send',{projectId:id,text:'different question',requestKey:'same-send'}),{code:'DEMO_REQUEST_COLLISION'});
 const status=await f.manager.managed('managed.status',{projectId:id});
 assert.equal(status.ready,false);assert.equal(status.source,'demo-fixture');
 assert.deepEqual(status.state.agents,[]);assert.deepEqual(status.state.works,[]);
 assert.equal(status.state.messages.length,2);assert.equal(status.state.messages[1].requestId,first.requestId);
 assert.equal(status.state.messages.every(message=>message.source==='demo-fixture'),true);
 for(const op of ['managed.restart','managed.terminal.attach','managed.binding','managed.models'])await assert.rejects(f.manager.managed(op,{projectId:id}),{code:'DEMO_NATIVE_DISABLED'});
});
test('frontdesk ask, task completion and review decisions use the fixed fixture without real workers',async t=>{
 const f=await demoFixture(t,'review');
 // Production wires the shell through registerShell (workspace.shell); the
 // fixture registers the same scope directly, so mirror that assignment or
 // shell-routed demo actions have no record and reject before acceptance.
 f.workspace.shell=f.scope;
 let playing=await f.manager.transition({...binding(f.created),action:'play'});
 const seek=async id=>{playing=await f.manager.transition({...binding(playing),action:'seek',stepIndex:demoChapters.find(item=>item.id==='review').steps.findIndex(step=>step.id===id)});};
 const perform=()=>f.manager.perform(f.scope,currentAction(playing));
 // The offline frontdesk reply commits (idempotent by step key), but the
 // step only settles after the real conversation surface shows it; without
 // one the action refuses instead of counting an unseen exchange as done.
 await assert.rejects(perform(),{code:'DEMO_SURFACE_NOT_READY'});
 const askedState=await f.manager.state({projectId:f.created.project.id});
 assert.equal(askedState.messages.at(-2).text.includes('同一时段观测'),true);
 assert.equal(askedState.messages.at(-1).speaker,'agent');
 await assert.rejects(perform(),{code:'DEMO_SURFACE_NOT_READY'});
 assert.equal((await f.manager.state({projectId:f.created.project.id})).messages.length,2,'the ask stays idempotent without a visible conversation');
 await seek('task-a-done');await assert.rejects(perform(),{code:'DEMO_TODO_MISSING'});
 await seek('task-a');
 const conversation=f.workspace.register(new BoundaryContents(),{role:'surface',kind:'conversation',projectId:playing.project.id,viewId:'chat',windowId:'main'});
 conversation.ready=true;f.workspace.surfaces.set(conversation.viewId,conversation);
 let dispatch;const received=new Promise(resolve=>{dispatch=resolve;});
 conversation.wc.onSend=(_,payload)=>{if(payload.type==='demo-action')dispatch(payload);};
 const operation=perform();operation.catch(()=>{});
 try{
  const request=await bounded(received,'task submission');
  const sent=await f.manager.invoke(conversation,'demo.send',{...binding(playing),text:'请整理两种方法的测量数据，并生成一份方法比较报告。',context:{background:true},requestKey:'task'});
  await f.manager.result(conversation,{...binding(playing),requestId:request.requestId,ok:true});
  await bounded(operation,'task receipt');assert.equal(f.manager.row(playing.project.id).demoWorkId,sent.requestId);
 }finally{await settlePending(f);}
 await seek('task-a-done');
 // The seam replaces only the native-surface receipt, not publication or decisions.
 f.workspace.performDemoAction=async()=>({ok:false,error:{code:'DEMO_SURFACE_NOT_READY'}});
 await assert.rejects(perform(),{code:'DEMO_SURFACE_NOT_READY'});
 const {projectId}=binding(playing),call=(name,payload)=>f.manager.managed(name,{projectId,...payload});
 const v1=(await f.manager.state({projectId})).todos[0];assert.equal(v1.revision,1);
 await seek('task-a-revised');await assert.rejects(perform(),{code:'DEMO_TODO_MISSING'});
 await assert.rejects(call('todo.manage',{todoId:v1.id,action:'demo-accept'}),{code:'DEMO_TODO_STALE'});
 await call('discussion.send',{todoId:v1.id,objectId:v1.objectId,text:'核对采样时段',requestKey:'discussion'});
 await assert.rejects(perform(),{code:'DEMO_SURFACE_NOT_READY'});
 const [old,v2]=(await f.manager.state({projectId})).todos;assert.equal(old.status,'superseded');assert.equal(v2.workId,v1.workId);assert.equal(v2.revision,2);
 await seek('review-accept');await assert.rejects(perform(),{code:'DEMO_SURFACE_NOT_READY'});
 const after=await f.manager.state({projectId});assert.equal(after.todos[1].status,'open');assert.ok(!after.messages.some(message=>message.requestId==='decision-accept'));
 const first=await call('review.read',{objectId:v1.objectId}),second=await call('review.read',{objectId:v2.objectId});
 const read=review=>call('changes.read',{changeSetId:review.changeSetId,fileId:review.files[0].changeFileId});
 const [a,b]=await Promise.all([read(first),read(second)]);assert.deepEqual(a.before,b.before);assert.notDeepEqual(a.after,b.after);
 f.workspace.surfaces.delete(conversation.viewId);
 const reset=await f.manager.transition({...binding(playing),action:'chapter',chapterId:'drawing'});
 assert.notEqual(reset.session.id,playing.session.id);assert.equal(reset.session.status,'paused');
 const state=await f.manager.state({projectId});assert.deepEqual(state.messages,[]);assert.deepEqual(state.todos,[]);
 await assert.rejects(call('review.read',{objectId:v2.objectId}),{code:'DEMO_REPORT_MISSING'});
 await assert.rejects(f.manager.send({...binding(playing),text:'late submission'}),{code:'DEMO_SESSION_STALE'});
 const review=await f.manager.transition({...binding(reset),action:'chapter',chapterId:'review',stepIndex:2});
 const active=await f.manager.transition({...binding(review),action:'play'});
 await assert.rejects(f.manager.perform(f.scope,currentAction(active)),{code:'DEMO_TODO_MISSING'});
});

test('copying project metadata never copies private demo ownership or cleanup authority',async t=>{
 const f=await demoFixture(t),original=await f.host.requireProject(f.created.project.id),copy=path.join(f.directory,'user-copy');
 await f.host.storage.closeProjectHandles(original.id);
 await fs.cp(original.root,copy,{recursive:true});
 const registrations=await f.host.storage.list(),registry=await fs.readFile(f.manager.file);
 const metadata=await Promise.all(['project.json','project.sqlite'].map(name=>fs.readFile(path.join(copy,'.nozeli',name))));
 await assert.rejects(f.host.storage.register(copy),{code:'PROJECT_IDENTITY_CONFLICT'});
 assert.deepEqual(await f.host.storage.list(),registrations);
 assert.deepEqual(await fs.readFile(f.manager.file),registry);
 for(const root of [original.root,copy])for(const [index,name] of ['project.json','project.sqlite'].entries())assert.deepEqual(await fs.readFile(path.join(root,'.nozeli',name)),metadata[index]);
 const userDataDir=path.join(f.directory,'copy-profile'),host=new DesktopHost(userDataDir);
 closers.get(f.directory).push(()=>host.storage.db.close());
 const copied=await host.storage.register(copy),manager=await createGuidedDemo({host,userDataDir,examplesRoot:f.examplesRoot,appRoot});
 host.guidedDemo=manager;
 assert.equal(copied.id,original.id);assert.notEqual(copied.instanceId,original.instanceId);
 assert.equal(manager.isDemo(copied.id),false);assert.equal(f.manager.isDemo(original.id),true);
 assert.equal((await manager.state({projectId:copied.id})).isDemo,false);
 await assert.rejects(manager.cleanupPreview({...binding(f.created),projectId:copied.id}),{code:'DEMO_NOT_OWNED'});
 assert.deepEqual(await fs.readFile(f.manager.file),registry);
 assert.equal((await f.host.requireProject(original.id)).root,original.root);
 assert.equal((await fs.stat(copy)).isDirectory(),true);
});

test('manager refuses changed root and manifest authority and never routes replacement content',async t=>{
 for(const kind of ['root','manifest']){
  const f=await demoFixture(t),id=f.created.project.id,project=await f.host.requireProject(id);
  if(kind==='root'){
   // Windows pins the live project directory. Simulate replacement between
   // sessions, when no process owns that pin, rather than bypassing the pin.
   if(process.platform==='win32')await f.host.storage.db.close();
   const retained=path.join(f.directory,'retained-original');
   await fs.rename(project.root,retained);await fs.mkdir(project.root);
   assert.equal(hash(await fs.readFile(path.join(retained,'research-notes.md'))),hash(await fs.readFile(path.join(appRoot,'assets','guided-demo','research-notes.md'))));
   await fs.writeFile(path.join(project.root,'user.txt'),'replacement user content');
   if(process.platform==='win32'){
    const host=new DesktopHost(f.userDataDir);
    closers.get(f.directory).push(()=>host.storage.db.close());
    f.manager=await createGuidedDemo({host,userDataDir:f.userDataDir,examplesRoot:f.examplesRoot,appRoot,workspace:f.workspace});
   }
  }else{
   const manifest=path.join(project.root,'.nozeli','project.json');
   await fs.appendFile(manifest,' ');
  }
  const state=await f.manager.state({projectId:id});assert.equal(state.available,false);
  await assert.rejects(f.manager.send({projectId:id,text:'must not fall back'}),{code:'DEMO_IDENTITY_CHANGED'});
  await assert.rejects(f.manager.cleanupPreview(binding(f.created)),{code:'DEMO_IDENTITY_CHANGED'});
  assert.equal(f.manager.isDemo(id),true,'invalid ownership remains a fail-closed native tombstone');
  assert.equal([...f.workspace.senders.values()].some(record=>record.wc.sent.some(event=>event.payload?.type==='demo-action')),false);
  if(kind==='root')assert.equal(await fs.readFile(path.join(project.root,'user.txt'),'utf8'),'replacement user content');
 }
});

test('restart persists paused status and invalidates previous epochs without replaying sends or edits',async t=>{
 const f=await demoFixture(t),playing=await f.manager.transition({...binding(f.created),action:'play'});
 await f.manager.send({...binding(playing),text:'preserved request',requestKey:'before-restart'});
 const restarted=await createGuidedDemo({host:f.host,userDataDir:f.userDataDir,examplesRoot:f.examplesRoot,appRoot,workspace:f.workspace});
 const recovered=await restarted.state({projectId:playing.project.id});
 assert.equal(recovered.session.status,'paused');assert.equal(recovered.session.recovered,true);
 assert.ok(recovered.session.epoch>playing.session.epoch);
 await assert.rejects(restarted.transition({...binding(playing),action:'play'}),{code:'DEMO_SESSION_STALE'});
 assert.equal((await restarted.managed('managed.status',{projectId:playing.project.id})).state.messages.length,2);
});

test('the previous wording of the same course recovers the same paused step',async t=>{
 const f=await demoFixture(t,'workspace'),id=f.created.project.id;
 const before=await f.manager.transition({...binding(f.created),action:'seek',chapterId:'workspace',stepIndex:3});
 await f.manager.mutate(()=>{f.manager.row(id).catalogDigest='dfcd38e2687e77b052a2ef2ec7989cdf8a6ca5dfb4b4634edb52101c8028411b';});
 const restarted=await createGuidedDemo({host:f.host,userDataDir:f.userDataDir,examplesRoot:f.examplesRoot,appRoot,workspace:f.workspace});
 const {session}=await restarted.state({projectId:id});
 assert.equal(session.id,before.session.id);assert.equal(session.status,'paused');
 assert.equal(session.chapterId,'workspace');assert.equal(session.stepIndex,3);
});

test('an older lesson catalog cannot resume its saved step index in the new course',async t=>{
 const f=await demoFixture(t),id=f.created.project.id,root=f.manager.row(id).root;
 const old=await f.manager.transition({...binding(f.created),action:'seek',chapterId:'learn',stepIndex:20});
 const notes=await fs.readFile(path.join(root,'research-notes.md'));
 await f.manager.mutate(()=>{f.manager.row(id).catalogDigest='legacy-catalog';});
 const restarted=await createGuidedDemo({host:f.host,userDataDir:f.userDataDir,examplesRoot:f.examplesRoot,appRoot,workspace:f.workspace});
 const state=await restarted.state({projectId:id});
 assert.equal(state.session.status,'stopped');assert.equal(state.session.stepIndex,0);assert.notEqual(state.session.id,old.session.id);
 await assert.rejects(restarted.transition({...binding(old),action:'play'}),{code:'DEMO_SESSION_STALE'});
 assert.deepEqual(await fs.readFile(path.join(root,'research-notes.md')),notes);
});

test('replay and cleanup preserve simultaneous visible and hidden user changes instead of blessing baseline',async t=>{
 const f=await demoFixture(t),project=await f.host.requireProject(f.created.project.id);
 const before=await f.host.readFile(project.id,'research-notes.md');
 await f.host.save(project.id,'research-notes.md',before.digest,before.text+'\nUser exploration\n');
 await fs.writeFile(path.join(project.root,'.user-draft'),'concurrent hidden user content');
 const replay=await f.manager.transition({...binding(f.created),action:'chapter',chapterId:'learn',stepIndex:0});assert.equal(replay.project.id,project.id);assert.equal(replay.session.stepIndex,0);
 await assert.rejects(f.manager.guardLifecycle(project.id),{code:'DEMO_USER_CONTENT_RETAINED'});
 const preview=await f.manager.cleanupPreview({...binding(replay),action:'delete-project'}),changes=preview.changes;
 assert.equal(preview.preserveByDefault,true);assert.equal(preview.canAutomaticallyDelete,false);
 assert.ok(changes.some(row=>row.path==='research-notes.md'&&row.kind==='modified'));
 assert.ok(changes.some(row=>row.path==='.user-draft'&&row.kind==='added'));
 assert.equal(await fs.readFile(path.join(project.root,'.user-draft'),'utf8'),'concurrent hidden user content');
});

test('real workspace relay binds sender and generation; paused late atomic save stays paused on original session',async t=>{
 const f=await demoFixture(t,'markdown'),playing=await f.manager.transition({...binding(f.created),action:'seek',stepIndex:2,resume:true}),projectId=playing.project.id;
 const surface=f.workspace.register(new BoundaryContents(),{role:'surface',kind:'document',projectId,viewId:'notes',relPath:'research-notes.md',windowId:'main'});
 surface.ready=true;
 f.workspace.surfaces.set(surface.viewId,surface);
 let accept;const dispatched=new Promise(resolve=>{accept=resolve;});
 surface.wc.onSend=(channel,payload)=>{if(channel==='nozeli:workspace-control'&&payload.type==='demo-action')accept(payload);};
 const operation=f.manager.perform(f.scope,currentAction(playing));
 operation.catch(()=>{});
 try{
 const action=await bounded(Promise.race([dispatched,operation.then(()=>{throw Error('perform settled without a relay');})]),'relay dispatch');
 const other=f.workspace.register(new BoundaryContents(),{role:'surface',kind:'document',projectId,viewId:'other',windowId:'main'});
 const receipt={projectId,sessionId:action.sessionId,epoch:action.epoch,requestId:action.requestId,ok:true};
 await assert.rejects(f.manager.result(other,receipt),{code:'DEMO_RECEIPT_DENIED'});
 await assert.rejects(f.manager.result(surface,{...receipt,epoch:receipt.epoch+1}),{code:'DEMO_RECEIPT_DENIED'});
 await assert.rejects(f.manager.result(surface,{...receipt,sessionId:'forged-session'}),{code:'DEMO_RECEIPT_DENIED'});
 await assert.rejects(f.manager.result(surface,{...receipt,projectId:'foreign-project'}),{code:'DEMO_RECEIPT_DENIED'});
 const generation=surface.generation;
 try{surface.generation++;await assert.rejects(f.manager.result(surface,receipt),{code:'DEMO_RECEIPT_DENIED'});}
 finally{surface.generation=generation;}
 const paused=await f.manager.transition({...binding(playing),action:'pause'});
 await assert.rejects(f.manager.perform(f.scope,{...binding(paused),command:'document.edit'}),{code:'DEMO_PAUSED'});
 await assert.rejects(f.manager.transition({...binding(paused),action:'advance'}),{code:'DEMO_PAUSED'});
 await assert.rejects(f.manager.transition({...binding(paused),action:'seek',stepIndex:0}),{code:'DEMO_ACTION_PENDING'});
 await assert.rejects(f.manager.create({confirmed:true,chapterId:'annotation'}),{code:'DEMO_ACTION_PENDING'});
 const file=await f.host.readFile(projectId,surface.relPath);
 const saved=await f.host.save(projectId,surface.relPath,file.digest,file.text+'\nAccepted atomic save\n');
 await f.manager.result(surface,{...receipt,value:{digest:saved.digest}});
 const result=await bounded(operation,'relay settlement');assert.equal(result.projectId,projectId);assert.equal(result.epoch,playing.session.epoch);
 const state=await f.manager.state({projectId});assert.equal(state.session.status,'paused');assert.equal(state.session.epoch,paused.session.epoch);
 assert.equal((await f.host.readFile(projectId,surface.relPath)).text.endsWith('Accepted atomic save\n'),true);
 await assert.rejects(f.manager.result(surface,receipt),{code:'DEMO_RECEIPT_DENIED'});
 await assert.rejects(f.manager.transition({...binding(playing),action:'advance'}),{code:'DEMO_SESSION_STALE'});
 await assert.rejects(f.manager.transition({...binding(paused),action:'advance'}));
 const resumed=await f.manager.transition({...binding(state),action:'play'});
 assert.equal(resumed.session.stepIndex,playing.session.stepIndex+1,'A confirmed original save must not be dispatched again after explicit continue');
 }finally{await settlePending(f);await bounded(operation.catch(()=>{}),'relay cleanup');}
});

test('an unconfirmed edit cannot be replayed after seeking away, returning, and restarting',async t=>{
 const f=await demoFixture(t),{project}=f.created,chapterId='learn',stepId='human-edit';
 const stepIndex=demoSteps.findIndex(step=>step.id===stepId);
 const seek=async(manager,state,index)=>manager.transition({...binding(state),action:'seek',chapterId,stepIndex:index});
 const start=await seek(f.manager,f.created,stepIndex),playing=await f.manager.transition({...binding(start),action:'play'});
 const surface=f.workspace.register(new BoundaryContents(),{role:'surface',kind:'document',projectId:project.id,viewId:'notes',relPath:'research-notes.md',windowId:'main'});
 surface.ready=true;f.workspace.surfaces.set(surface.viewId,surface);
 let ready;const dispatched=new Promise(resolve=>{ready=resolve;});
 surface.wc.onSend=(channel,payload)=>{if(payload.type==='demo-action')ready(payload);};
 const action=state=>({...binding(state),chapterId,stepIndex,command:'document.edit',args:{semantic:'human-edit',stepId},relPath:surface.relPath});
 const operation=f.manager.perform(f.scope,action(playing));operation.catch(()=>{});
 try{
  const receipt=await bounded(dispatched,'edit relay');
  await f.manager.result(surface,{...binding(playing),requestId:receipt.requestId,ok:false,error:{code:'DEMO_ACTION_TIMEOUT',message:'Test: write outcome unknown'}});
  await bounded(operation.catch(()=>{}),'edit settlement');
  const paused=await f.manager.state({projectId:project.id});
  const away=await seek(f.manager,paused,0);
  const restarted=await createGuidedDemo({host:f.host,userDataDir:f.userDataDir,examplesRoot:f.examplesRoot,appRoot,workspace:f.workspace});
  const back=await seek(restarted,await restarted.state({projectId:project.id}),stepIndex);
  await assert.rejects(async()=>{const next=await restarted.transition({...binding(back),action:'play'});await restarted.perform(f.scope,action(next));},{code:'DEMO_ACTION_UNCONFIRMED'});
  assert.equal(surface.wc.sent.filter(event=>event.payload.type==='demo-action').length,1);
  assert.equal(away.session.stepIndex,0);
  f.workspace.surfaces.delete(surface.viewId);
  const chapter=await restarted.transition({...binding(await restarted.state({projectId:project.id})),action:'chapter',chapterId:'markdown',stepIndex:2});
  const active=await restarted.transition({...binding(chapter),action:'play'});
  await assert.rejects(restarted.perform(f.scope,currentAction(active)),{code:'DEMO_ACTION_UNCONFIRMED'});
 }finally{await settlePending(f);}
});

test('concurrent same-key sends expose one accepted request and exactly one user/reply pair',async t=>{
 const f=await demoFixture(t),projectId=f.created.project.id;
 const payload={projectId,text:'one concurrent request',requestKey:'concurrent-consumer-key'};
 const [first,second]=await Promise.all([f.manager.managed('managed.send',payload),f.manager.managed('managed.send',payload)]);
 assert.equal(first.requestId,second.requestId);
 const page=await f.manager.managed('managed.timeline.page',{projectId});
 assert.equal(page.entries.length,2);
 assert.deepEqual(page.entries.map(row=>row.speaker),['user','agent']);
 assert.equal(new Set(page.entries.map(row=>row.requestId)).size,1);
});

test('moving away from the player keeps playing, intentional input still pauses',async t=>{
 const f=await demoFixture(t,'workspace');let value=f.created,x=0;
 f.workspace.screen={getCursorScreenPoint:()=>({x,y:10})};
 for(const reason of ['pointerdown','keydown','beforeinput','wheel']){
  const playing=await f.manager.transition({...binding(value),action:'play'});
  x+=200;
  const moved=await f.manager.invoke(f.scope,'demo.interrupt',{...binding(playing),reason:'pointermove'});
  assert.equal(moved.session.status,'playing');assert.equal(moved.session.epoch,playing.session.epoch);
  value=await f.manager.invoke(f.scope,'demo.interrupt',{...binding(moved),reason});
  assert.equal(value.session.status,'paused');assert.equal(value.session.reason,reason);
 }
});

test('foreign-project sender cannot interrupt a known demo session',async t=>{
 const f=await demoFixture(t),playing=await f.manager.transition({...binding(f.created),action:'play'});
 const foreign=f.workspace.register(new BoundaryContents(),{role:'surface',kind:'document',projectId:'unrelated-project',viewId:'foreign'});
 await assert.rejects(f.manager.invoke(foreign,'demo.interrupt',{...binding(playing),reason:'foreign interruption'}),{code:'DEMO_SCOPE_DENIED'});
 const state=await f.manager.state({projectId:playing.project.id});
 assert.equal(state.session.status,'playing');assert.equal(state.session.epoch,playing.session.epoch);
});

test('automatic advance cannot restart paused or stopped sessions and old epochs are rejected',async t=>{
 for(const action of ['pause','stop']){
  const f=await demoFixture(t),playing=await f.manager.transition({...binding(f.created),action:'play'});
  const settled=await f.manager.transition({...binding(playing),action});
  await assert.rejects(f.manager.transition({...binding(playing),action:'advance'}),{code:'DEMO_SESSION_STALE'});
  await assert.rejects(f.manager.transition({...binding(settled),action:'advance'}));
  const state=await f.manager.state({projectId:playing.project.id});
  assert.equal(state.session.status,settled.session.status);assert.equal(state.session.stepIndex,settled.session.stepIndex);
 }
});

test('same-byte manifest inode replacement invalidates operation authority but retains the offline tombstone',async t=>{
 const f=await demoFixture(t),projectId=f.created.project.id,project=await f.host.requireProject(projectId);
 const manifest=path.join(project.root,'.nozeli','project.json'),bytes=await fs.readFile(manifest),retained=manifest+'.retained';
 await fs.rename(manifest,retained);await fs.writeFile(manifest,bytes);
 const oldStat=await fs.stat(retained,{bigint:true}),newStat=await fs.stat(manifest,{bigint:true});
 assert.notEqual(String(oldStat.ino),String(newStat.ino));
 await assert.rejects(f.manager.verify(projectId),{code:'DEMO_IDENTITY_CHANGED'});
 await assert.rejects(f.manager.cleanupPreview(binding(f.created)),{code:'DEMO_IDENTITY_CHANGED'});
 assert.equal(f.manager.isDemo(projectId),true);
 assert.deepEqual(await fs.readFile(manifest),bytes);assert.deepEqual(await fs.readFile(retained),bytes);
});

test('replacing a tutorial file with a link is retained as unknown content without reading or overwriting its target',async t=>{
 const f=await demoFixture(t),projectId=f.created.project.id,project=await f.host.requireProject(projectId);
 const relPath='research-notes.md',original=path.join(f.directory,'original-notes'),outside=path.join(f.directory,'user-notes');
 const bytes=await fs.readFile(path.join(project.root,relPath));
 await fs.rename(path.join(project.root,relPath),original);await fs.writeFile(outside,'private unrelated content');
 await fs.symlink(outside,path.join(project.root,relPath));
 await assert.rejects(f.manager.guardLifecycle(projectId),{code:'DEMO_USER_CONTENT_RETAINED'});
 await f.manager.transition({...binding(f.created),action:'chapter',chapterId:'learn',stepIndex:0});
 assert.equal(await fs.readFile(outside,'utf8'),'private unrelated content');assert.deepEqual(await fs.readFile(original),bytes);
});

test('a same-path regular-file replacement is user content rather than an approved tutorial mutation',async t=>{
 const f=await demoFixture(t),projectId=f.created.project.id,project=await f.host.requireProject(projectId);
 const file=path.join(project.root,'research-notes.md'),retained=path.join(f.directory,'retained-notes');
 await fs.rename(file,retained);await fs.writeFile(file,'replacement user document');
 await assert.rejects(f.manager.guardLifecycle(projectId),{code:'DEMO_USER_CONTENT_RETAINED'});
 assert.equal(await fs.readFile(file,'utf8'),'replacement user document');
 assert.equal(hash(await fs.readFile(retained)),hash(await fs.readFile(path.join(appRoot,'assets','guided-demo','research-notes.md'))));
});

test('manager cleanup previews real lifecycle range without authorizing automatic final deletion',async t=>{
 const f=await demoFixture(t),projectId=f.created.project.id;
 const preview=await f.manager.invoke(f.scope,'demo.cleanupPreview',{...binding(f.created),action:'delete-project'});
 assert.equal(preview.requiresUserConfirmation,true);assert.equal(preview.canAutomaticallyDelete,false);
 assert.equal(preview.lifecycle.projectId,projectId);assert.equal(preview.lifecycle.permanentDelete,false);
 assert.deepEqual(preview.lifecycle.removeDirectories,[f.created.project.rootDisplay]);
 assert.equal((await fs.stat(f.created.project.rootDisplay)).isDirectory(),true);
 assert.equal((await f.host.storage.requireRegistered(projectId)).removed,false);
});

test('semantic perform denies foreign sender, unlisted command and non-template file before dispatch',async t=>{
 const f=await demoFixture(t),playing=await f.manager.transition({...binding(f.created),action:'play'});
 const foreign=f.workspace.register(new BoundaryContents(),{role:'shell',projectId:'other-project'});
 await assert.rejects(f.manager.invoke(foreign,'demo.perform',{...binding(playing),command:'document.edit'}),{code:'DEMO_SCOPE_DENIED'});
 await assert.rejects(f.manager.perform(f.scope,{...binding(playing),command:'javascript.eval',args:{code:'anything'}}),{code:'DEMO_COMMAND_DENIED'});
 await assert.rejects(f.manager.perform(f.scope,{...binding(playing),command:'document.edit',relPath:'user-private.txt'}),{code:'DEMO_FILE_DENIED'});
 assert.equal([...f.workspace.senders.values()].some(record=>record.wc.sent.some(event=>event.payload?.type==='demo-action')),false);
});

test('example directory cannot contain or descend from the application profile',async t=>{
 const directory=await scratch(t),userDataDir=path.join(directory,'profile'),host=new DesktopHost(userDataDir);
 closers.get(directory).push(()=>host.storage.db.close());
 for(const examplesRoot of [userDataDir,path.join(userDataDir,'examples'),directory]){
  await assert.rejects(createGuidedDemo({host,userDataDir,examplesRoot,appRoot}),{code:'DEMO_ROOT_DENIED'});
 }
});

test('demo deletion defaults to retention and explicit whole-copy consent is invalidated by later user edits',async t=>{
 const f=await demoFixture(t),projectId=f.created.project.id,root=f.created.project.rootDisplay,events=[],trash=path.join(f.directory,'consented-trash');
 await fs.mkdir(trash);await fs.mkdir(path.join(root,'my-empty-folder'));
 const note=path.join(root,'my-exploration.txt');await fs.writeFile(note,'User exploration A');
 const lifecycle=new ProjectLifecycle({host:f.host,workspace:{layouts:new Map(),closeProject:async()=>{events.push('close');return {closed:true};}},managed:{stopProject:async()=>{events.push('stop');return {confirmationComplete:true};}},trashItem:async directory=>{events.push('trash');await fs.rename(directory,path.join(trash,path.basename(directory)));}});
 f.manager.lifecycle=lifecycle;
 const first=await lifecycle.preview({projectId,action:'delete-project'});
 assert.equal(first.preserveByDefault,true);assert(first.demoChanges.some(change=>change.path==='my-empty-folder'));
 await assert.rejects(lifecycle.execute({token:first.token}),{code:'DEMO_USER_CONTENT_RETAINED'});assert.deepEqual(events,[]);
 const second=await lifecycle.preview({projectId,action:'delete-project'});await fs.appendFile(note,' plus B');
 await assert.rejects(lifecycle.execute({token:second.token,allowDemoChanges:true}),{code:'DEMO_CONTENT_CHANGED'});assert.deepEqual(events,[]);assert.equal(await fs.readFile(note,'utf8'),'User exploration A plus B');
 const final=await lifecycle.preview({projectId,action:'delete-project'}),receipt=await lifecycle.execute({token:final.token,allowDemoChanges:true});
 assert.equal(receipt.complete,true);assert.equal(receipt.trashed,true);assert.deepEqual(events,['stop','close','trash']);
 assert.equal(await fs.readFile(path.join(trash,path.basename(root),'my-exploration.txt'),'utf8'),'User exploration A plus B');
 assert.equal((await fs.stat(path.join(trash,path.basename(root),'my-empty-folder'))).isDirectory(),true);
 assert.equal((await f.manager.state({projectId})).session.status,'removed');
});
test('failed live owner retention prevents reentry from replacing the session or layout',async t=>{
 const f=await demoFixture(t,'markdown'),projectId=f.created.project.id;
 const layout=await f.workspace.layout(projectId);
 const owner=f.workspace.register(new BoundaryContents(),{role:'surface',kind:'document',projectId,viewId:'editing',windowId:'main',relPath:'research-notes.md'});
 owner.ready=true;f.workspace.surfaces.set(owner.viewId,owner);
 owner.wc.onSend=(channel,detail)=>{
  if(channel==='nozeli:flush')f.workspace.acknowledge(owner,{requestId:detail.requestId??detail,ok:false,error:{code:'UNSAVED'}});
 };
 await assert.rejects(f.manager.create({confirmed:true,chapterId:'drawing'}),{code:'PROJECT_FLUSH_FAILED'});
 assert.equal(f.workspace.surfaces.get(owner.viewId),owner);assert.equal(await f.workspace.layout(projectId),layout);
 assert.deepEqual((await f.manager.state({projectId})).session,f.created.session);
});

test('a retained copy starts with one fresh pane in memory and on disk without erasing user files',async t=>{
 const f=await demoFixture(t,'split'),id=f.created.project.id,project=await f.host.requireProject(id);
 const note=path.join(project.root,'private-note.txt');await fs.writeFile(note,'user exploration');
 let layout=createLayout(id);
 layout=reduceLayout(layout,{type:'open',groupId:layout.mainRoot.id,view:{kind:'document',relPath:'research-notes.md'}});
 const viewId=layout.mainRoot.activeViewId;
 layout=reduceLayout(layout,{type:'split',groupId:layout.mainRoot.id,axis:'x',side:'after'});
 layout=reduceLayout(layout,{type:'open',groupId:layout.mainRoot.second.id,view:{kind:'conversation'}});
 layout=reduceLayout(layout,{type:'detach',viewId,windowId:'old-window'});
 await f.workspace.persist(layout);f.workspace.layouts.set(id,layout);
 await f.manager.send({...binding(f.created),text:'previous chapter',requestKey:'repeat'});
 const previous=(await f.manager.state({projectId:id})).messages.find(m=>m.speaker==='agent');
 f.manager.lifecycle.workspace.closeProject=async()=>({closed:true});
 f.manager.lifecycle.managed.stopProject=async()=>({confirmationComplete:true});
 await f.manager.exit(binding(f.created));
 const next=await f.manager.create({confirmed:true,chapterId:'window'});
 assert.equal(next.project.id,id);assert.equal(next.session.chapterId,'window');assert.equal(next.session.stepIndex,0);
 const fresh=await f.workspace.layout(id);assert.ok(fresh.revision>layout.revision);
 assert.equal(fresh.mainRoot.kind,'group');assert.deepEqual(fresh.mainRoot.views,[]);assert.deepEqual(fresh.detached,[]);
 assert.equal(fresh.views[viewId],undefined);assert.deepEqual(await f.host.storage.getLocal(id,'workspace:layout'),fresh);
 await assert.rejects(f.manager.exit(binding(f.created)),{code:'DEMO_SESSION_STALE'});
 await assert.rejects(f.manager.managed('managed.timeline.read',{projectId:id,id:previous.id}),{code:'DEMO_MESSAGE_MISSING'});
 assert.deepEqual((await f.manager.managed('managed.timeline.request',{projectId:id,requestId:previous.requestId})).ids,[]);
 await f.manager.send({...binding(next),text:'next chapter',requestKey:'repeat'});
 const current=await f.manager.state({projectId:id});assert.deepEqual(current.messages.filter(m=>m.speaker==='user').map(m=>m.text),['next chapter']);
 assert.equal(await fs.readFile(note,'utf8'),'user exploration');
});

test('exiting a recovered unknown action removes only the entry and reuses its preserved project',async t=>{
 const f=await demoFixture(t),id=f.created.project.id,project=await f.host.requireProject(id),note=path.join(project.root,'my-note.txt');
 await fs.writeFile(note,'PRESERVED EXPLORATION');
 f.manager.lifecycle.workspace.closeProject=async()=>({closed:true});
 f.manager.lifecycle.managed.stopProject=async()=>({confirmationComplete:true});
 f.manager.row(id).inflight={requestId:'unconfirmed',status:'unknown',relPath:'research-notes.md',sessionId:f.created.session.id};
 await f.manager.exit(binding(f.created));
 assert.equal((await f.host.storage.requireRegistered(id)).removed,true);
 assert.equal(await fs.readFile(note,'utf8'),'PRESERVED EXPLORATION');
 assert.equal(f.manager.row(id).lastAction.status,'unknown');
 const resumed=await f.manager.create({confirmed:true});
 assert.equal(resumed.project.id,id);assert.equal(resumed.project.rootDisplay,project.root);
 assert.equal((await f.host.storage.requireRegistered(id)).removed,false);
 assert.equal(await fs.readFile(note,'utf8'),'PRESERVED EXPLORATION');
 assert.deepEqual(await fs.readdir(f.examplesRoot),[path.basename(project.root)]);
});
test('a preserved copy from an older template is retired with files kept and the next session uses the current template',async t=>{
 const f=await demoFixture(t),oldId=f.created.project.id,project=await f.host.requireProject(oldId),retiredRoot=project.root;
 const note=path.join(retiredRoot,'my-note.txt');
 await fs.writeFile(note,'PRESERVED EXPLORATION');
 f.manager.lifecycle.workspace.closeProject=async()=>({closed:true});
 f.manager.lifecycle.managed.stopProject=async()=>({confirmationComplete:true});
 // Age the copy into the exact shape of a real v1-era directory: that
 // template shipped no sample.tex, so neither the directory nor the recorded
 // expectedFiles may know the file (this is the reported TeX-step state).
 await fs.rm(path.join(retiredRoot,'sample.tex'));
 await f.manager.mutate(()=>{const row=f.manager.row(oldId);row.templateDigest='older-template-digest';delete row.expectedFiles['sample.tex'];});
 const reopened=await f.manager.create({confirmed:true});
 assert.notEqual(reopened.project.id,oldId);
 assert.equal(reopened.templateVersion,f.created.templateVersion);
 const fresh=f.manager.row(reopened.project.id);
 assert.equal(typeof fresh.expectedFiles['sample.tex'],'string','the retired copy must not lend its stale expectedFiles to the new session');
 assert.equal(hash(await fs.readFile(path.join(fresh.root,'sample.tex'))),fresh.expectedFiles['sample.tex'],'the fresh copy really ships the current template file');
 assert.equal(await fs.readFile(path.join(retiredRoot,'my-note.txt'),'utf8'),'PRESERVED EXPLORATION','user exploration in the old copy is kept');
 await assert.rejects(fs.lstat(path.join(retiredRoot,'sample.tex')),{code:'ENOENT'},'retirement never writes files into the old copy');
 assert.equal((await f.host.storage.requireRegistered(oldId)).removed,true);
 assert.equal(f.manager.isDemo(oldId),true,'a retained example must not enter normal project routes');
 const again=await f.manager.create({confirmed:true});
 assert.equal(again.project.id,reopened.project.id,'the fresh template copy is itself reused afterwards');
 assert.deepEqual((await fs.readdir(f.examplesRoot)).sort(),[path.basename(retiredRoot),path.basename(f.manager.row(again.project.id).root)].sort());
});

test('a moved exited copy does not prevent a new example or lose its offline registration',async t=>{
 const f=await demoFixture(t),id=f.created.project.id,old=f.manager.row(id).root,moved=path.join(f.directory,'retained-example');
 f.manager.lifecycle.workspace.closeProject=async()=>({closed:true});
 f.manager.lifecycle.managed.stopProject=async()=>({confirmationComplete:true});
 await f.manager.exit(binding(f.created));
 await fs.rename(old,moved);
 const created=await f.manager.create({confirmed:true});
 assert.notEqual(created.project.id,id);
 assert.equal(f.manager.isDemo(id),true);
 assert.equal(hash(await fs.readFile(path.join(moved,'research-notes.md'))),hash(await fs.readFile(path.join(appRoot,'assets','guided-demo','research-notes.md'))));
});

test('demo return docks the notebook, not the most recently detached window',async()=>{
 const projectId='example',layout={projectId,views:{note:{id:'note',kind:'document',relPath:'research-notes.md'},other:{id:'other',kind:'document',relPath:'paper.pdf'}},detached:[{id:'note-window',root:{kind:'group',views:['note']}},{id:'other-window',root:{kind:'group',views:['other']}}]};
 const groups={snapshot:()=>layout,command:async({type,windowId})=>{assert.equal(type,'dock');layout.detached=layout.detached.filter(window=>window.id!==windowId);}};
 await runDemoLayout(groups,projectId,'dock');
 assert.deepEqual(layout.detached.map(window=>window.id),['other-window']);
 await assert.rejects(runDemoLayout(groups,projectId,'dock'),/研究笔记/);
 assert.deepEqual(layout.detached.map(window=>window.id),['other-window']);
});

test('removing the currently open project must not be admitted as its own project operation',async t=>{
 // The historical demo.exit trap, now also applying to demo.create when the
 // shell has the old demo project open: generic per-project admission wraps
 // the migration, drainProjectOperations waits for the wrapper itself and
 // only the bounded stop check escapes. Control-plane ops (demo.create /
 // demo.exit) therefore run without a wrapping project operation.
 const f=await lifecycleCopy(t);
 f.lifecycle.timeoutMs=250;
 await assert.rejects(f.host.storage.withProjectOperation(f.project.id,()=>f.lifecycle.removeProject(f.project.id,{operationId:'demo-template-retire:self-wait'})),{code:'PROJECT_STOP_TIMEOUT'});
 assert.equal((await fs.stat(f.root)).isDirectory(),true,'the timed-out removal keeps every file');
 assert.equal(hash(await fs.readFile(path.join(f.root,f.template.files[0].path))),f.template.files[0].sha256);
 await assert.rejects(f.host.storage.withProjectOperation(f.project.id,async()=>{}),{code:'PROJECT_LIFECYCLE_ACTIVE'},'the retained hold keeps admitting new project operations as blocked until the stop check clears');
});
