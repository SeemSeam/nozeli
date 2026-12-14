import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {loadDemoTemplate,createDemoDirectory,demoDirectoryIdentity,sameDemoDirectory,compareDemoFiles} from './guided-demo-files.mjs';
import {demoChapters,demoCommands} from '../domain/guided-demo.mjs';
import {createLayout} from '../domain/workspace-layout.mjs';
import {tagMaterialSnapshot} from '../agents/managed/tag-material-delivery.mjs';
import {preferredRegionAssets} from '../domain/region-drawing.mjs';
import {createDesktopProfileIO} from './desktop-profile-io.mjs';

const fail=(code,message)=>Object.assign(new Error(message),{code});
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const inside=(parent,child)=>{const rel=path.relative(parent,child);return rel===''||!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel);};
const clone=value=>structuredClone(value);
const source='demo-fixture';
const commands=new Set(Object.values(demoCommands));
// Resume depends on action identity/order and source, not on localized copy or reading time.
const catalogDigest=digest(JSON.stringify([demoChapters.map(({id,steps})=>[id,steps.map(({id,semantic,relPath})=>[id,semantic,relPath])]),demoCommands]));
const previousCatalog='dfcd38e2687e77b052a2ef2ec7989cdf8a6ca5dfb4b4634edb52101c8028411b';
const previousActions='1eb6a34c3fe2e870f3a37d01195b7c25cc4c7e0ad874966d839908fdcb4cc28a';
const safeReplay=new Set(['file.open','report.open','diff.open','pdf.page']);
const chapters=new Map(demoChapters.map(chapter=>[chapter.id,chapter]));
const stepAt=position=>chapters.get(position.chapterId)?.steps[position.stepIndex];
function rememberUnconfirmed(row,pending){
 const stepId=pending.stepId??stepAt(pending)?.id;
 if(!stepId||safeReplay.has(pending.command))return;
 row.unconfirmed??={};row.unconfirmed[stepId]=pending.requestId;
}
const recordLimit=200;
const lessonReplies=new Map([
 ['discuss-send','方法 A 在固定地点连续记录；方法 B 移动采样，覆盖更广，但要核对采样时段。'],
 ['discuss-followup','样本太少时，个别高温记录就可能拉高平均值。先核对两组在相同时段各有多少次观测。'],
 ['frontdesk-ask','仅凭这段笔记无法确认时段一致。先对照两组记录的时间戳，再比较同一时段的温度。'],
 ['task-a','已收到报告要求。演示将展示一份预制的方法比较报告，不会启动真实后台任务。'],
]);
const demoNotices={
 'task-a':'已提交后台任务 A【演示】·目标：整理两种方法的测量数据。提交后即可继续其他工作，不必等待。',
 'task-b':'已提交后台任务 B【演示】·目标：汇总采样条件说明。两个后台任务并行推进，前台问答不受影响。',
 'progress':'后台进展【演示】：任务 A 正在核对测量表；任务 B 正在整理采样说明。完成的任务会进入待办，等你审核。',
 'task-a-done':'任务 A 完成【演示】·成果《方法比较报告》已生成并进入待办。注意：任务尚未结束——审核决定后才闭环。',
 'task-b-done':'任务 B 完成【演示】·成果《数据整理报告》已生成，同样等待你的审核。',
 'decision-continue':'你选择了“继续”【演示】：要求补充采样时段说明。Agent 继续完善，任务保持打开。',
 'decision-accept':'你选择了“接受”【演示】：采纳示例结论，任务闭环结束；未改动真实任务或论文。',
 'decision-discard':'你选择了“丢弃”【演示】：保留原文、不采纳修改，任务闭环结束。',
};
const demoConversationMarkers={'frontdesk-ask':'同一时段观测','task-a':'已提交后台任务 A','task-b':'已提交后台任务 B','progress':'后台进展','decision-continue':'要求补充采样时段说明'};
const fixtureTitles={'task-a-done':'【演示内容】任务 A · 方法比较报告','task-b-done':'【演示内容】任务 B · 数据整理报告'};
const blankProjection=()=>({source,demo:true,works:[],jobs:[],todos:[],receipts:[],messages:[],drafts:{},agents:[],limit:0,quotaUsed:0,configuringTargets:[],externalTerminalTargets:[],nativeDraftTargets:[],busyTargets:[],stopping:false});
const demoUuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
// Annotation history outlives a lesson, but must never populate the next timeline.
// Keep only original replies and their request index in this copy's local store.
async function archiveDiscussionReplies(storage,row){
 const messages=row.projection?.messages;
 if(!messages?.length)return;
 const linked=new Set();
 for(const message of messages){
  if(message.speaker!=='user'||message.target!=='frontdesk')continue;
  if(message.materialSources?.some(s=>s.annotationId)||message.drawingSources?.some(d=>d.sources?.some(s=>s.annotationId)))linked.add(message.requestId);
 }
 for(const reply of messages){
  if(reply.speaker!=='agent'||!linked.has(reply.requestId))continue;
  await storage.putLocal(row.projectId,'demo:reply:'+reply.id,reply);
  await storage.putLocal(row.projectId,'demo:request:'+reply.requestId,reply.id);
 }
}
async function startChapter(storage,row,chapterId,stepIndex=0){
 // Keep the copy's trusted file baselines and uncertain write receipts across runs.
 if(row.inflight)throw fail('DEMO_ACTION_PENDING','原演示动作尚在收尾，请稍后重新进入。');
 await archiveDiscussionReplies(storage,row);
 row.projection=blankProjection();row.requests={};row.reports={};delete row.demoWorkId;
 row.lastAction=null;row.catalogDigest=catalogDigest;
 row.session={id:randomUUID(),projectId:row.projectId,epoch:(row.session?.epoch??0)+1,status:'paused',chapterId,stepIndex,createdAt:new Date().toISOString()};
}
export async function createGuidedDemo(options){const manager=new GuidedDemo(options);await manager.initialize();return manager;}
export class GuidedDemo {
 constructor({host,userDataDir,appRoot,examplesRoot,workspace,onEvent=()=>{},profileIO=createDesktopProfileIO(path.resolve(userDataDir))}){
  Object.assign(this,{host,userDataDir:path.resolve(userDataDir),appRoot:path.resolve(appRoot),examplesRoot:path.resolve(examplesRoot),workspace,onEvent});
  this.profileIO=profileIO;this.diskHash=null;
  this.file=path.join(this.userDataDir,'guided-demo','registry.json');this.data={schemaVersion:1,projects:{}};this.serial=Promise.resolve();this.pending=new Map();
 }
 async initialize(){
  if(inside(this.userDataDir,this.examplesRoot)||inside(this.examplesRoot,this.userDataDir))throw fail('DEMO_ROOT_DENIED','演示副本必须位于应用配置目录之外。');
  await this.profileIO.ensureDirectory(path.dirname(this.file));
  const record=await this.profileIO.read(this.file);this.diskHash=record.sha256;
  if(record.bytes!==null){this.data=JSON.parse(record.bytes.toString('utf8'));if(this.data.schemaVersion!==1||!this.data.projects||Array.isArray(this.data.projects))throw fail('DEMO_REGISTRY_INVALID','演示登记版本无效。');}
  for(const [id,row] of Object.entries(this.data.projects)){
   if(row.projectId!==id||!row.session||row.session.projectId!==id||!path.isAbsolute(row.root)||!row.identity||!row.manifestDigest||!row.instanceId)throw fail('DEMO_REGISTRY_INVALID','演示身份登记损坏；未启用模型回退。');
   row.session.epoch++;if(!['stopped','finished','removed'].includes(row.session.status))row.session.status='paused';row.session.recovered=true;
   if(row.inflight){row.session.error={code:'DEMO_ACTION_UNCONFIRMED',message:'上次动作结果未确认；请核对原文件，可以随时结束并保留现场。'};row.inflight.status='unknown';}
   const {chapterId,stepIndex}=row.session;
   // The preceding catalog used learn:<offset>:<command> for uncertain writes.
   // Carry these receipts forward without reinterpreting arbitrary old offsets.
   for(const [key,requestId] of Object.entries(row.unconfirmed??{})){
    const [id,index,command]=key.split(':');
    if(id!=='learn'||!command)continue;
    const step=stepAt({chapterId:id,stepIndex:index});
    if(step&&demoCommands[step.semantic]===command)row.unconfirmed[step.id]=requestId;
   }
   if(row.catalogDigest===previousCatalog&&catalogDigest===previousActions)row.catalogDigest=catalogDigest;
   if(!row.removed&&(row.catalogDigest!==catalogDigest||!chapters.has(chapterId)||!Number.isSafeInteger(stepIndex)||stepIndex<0||stepIndex>chapters.get(chapterId).steps.length)){
    row.session={...row.session,id:randomUUID(),status:'stopped',chapterId:'learn',stepIndex:0};
   }
  }
  await this.save();
 }
 async save(){const receipt=await this.profileIO.write(this.file,Buffer.from(JSON.stringify(this.data)),{expectedSha256:this.diskHash});this.diskHash=receipt.sha256;}
 mutate(fn){
  const operation=this.serial.then(async()=>{
   if(this.persistenceUncertain)throw fail('DEMO_PERSISTENCE_UNCERTAIN','演示登记已发布但持久化结果不确定；请重启后核对，不会重复执行。');
   const prior=clone(this.data);
   try{const value=await fn();await this.save();return value;}
   catch(error){
    if(error.committed){this.persistenceUncertain=true;throw error;}
    // Native pending receipts retain row references. Roll back rows in place.
    const projects=this.data.projects;
    for(const id of Object.keys(projects))if(!Object.hasOwn(prior.projects,id))delete projects[id];
    for(const [id,snapshot]of Object.entries(prior.projects)){
     if(projects[id]){for(const key of Object.keys(projects[id]))delete projects[id][key];Object.assign(projects[id],snapshot);}
     else projects[id]=snapshot;
    }
    this.data={...prior,projects};throw error;
   }
  });
  this.serial=operation.catch(()=>{});return operation;
 }
 isDemo(projectId){return Boolean(projectId&&Object.hasOwn(this.data.projects,projectId));}
 row(projectId){const row=this.data.projects[projectId];if(!row)throw fail('DEMO_NOT_OWNED','项目不是本机登记的演示副本。');return row;}
 async verify(projectId,{allowRemoved=false}={}){
  const row=this.row(projectId),project=await this.host.requireRegisteredProject(projectId);
  if(row.removed&&!allowRemoved||project.instanceId!==row.instanceId||project.root!==row.root||!sameDemoDirectory(row.identity,await demoDirectoryIdentity(row.root)))throw fail('DEMO_IDENTITY_CHANGED','演示项目身份或目录已变化，自动操作已停止。');
  // Windows project storage records native FileIdInfo, not the Node stat tuple
  // saved when copying the example. Verify each identity in its own namespace.
  if(project.identity?.kind==='windows-file-id-128'){
   const io=this.host.storage.io;
   await io.authorizeProject(row.root,project.identity);
   await io.directoryIdentity(row.root,project.identity);
  }else if(!sameDemoDirectory(row.identity,project.identity))throw fail('DEMO_IDENTITY_CHANGED','演示项目身份或目录已变化，自动操作已停止。');
  const manifest=path.join(row.root,'.nozeli','project.json'),stat=await fs.lstat(manifest,{bigint:true});if(!stat.isFile()||stat.isSymbolicLink()||stat.size>65536||!sameDemoDirectory(row.manifestIdentity,{dev:String(stat.dev),ino:String(stat.ino)})||digest(await fs.readFile(manifest))!==row.manifestDigest)throw fail('DEMO_IDENTITY_CHANGED','演示项目清单已变化，原授权不再适用。');
  return {row,project};
 }
 async bound(payload,{playing=false}={}){const checked=await this.verify(payload.projectId),s=checked.row.session;if(payload.sessionId!==s.id||payload.epoch!==s.epoch)throw fail('DEMO_SESSION_STALE','演示会话已变化，旧动作未执行。');if(playing&&s.status!=='playing')throw fail('DEMO_PAUSED','演示已暂停，未执行新动作。');return checked;}
 public(row){return {isDemo:true,demo:true,source,project:clone(row.project),session:clone(row.session),returnProjectId:row.returnProjectId??null,templateVersion:row.templateVersion,templateDigest:row.templateDigest,cleanup:clone(row.cleanup??null)};}
 emit(row){const value=this.public(row);this.onEvent({type:'demo.changed',...value});this.workspace?.broadcast('nozeli:demo-changed',value,row.projectId);const shell=this.workspace?.shell;if(shell&&!shell.dead&&shell.projectId!==row.projectId)shell.wc.send('nozeli:demo-changed',value);const state=this.projection(row);this.workspace?.broadcast('nozeli:agent',{projectId:row.projectId,kind:'managed-state',source,demo:true,state},row.projectId);return value;}
 projection(row){return {...blankProjection(),...clone(row.projection),source,demo:true,contentRoot:row.root,attentionNotified:row.projection.todos.filter(todo=>todo.notified).map(todo=>todo.id),timeline:this.page(row,{})};}
 // A late exit must finish removing the old registration before a new run can reuse it.
 create(payload={}){return this.queueLifecycle(()=>this.openDemo(payload));}
 exit(payload){return this.queueLifecycle(()=>this.closeDemo(payload));}
 async queueLifecycle(work){
  const operation=(this.opening??Promise.resolve()).catch(()=>{}).then(work);this.opening=operation;
  try{return await operation;}finally{if(this.opening===operation)this.opening=null;}
 }
 async resetLayout(row,{rebind=false}={}){
  const {projectId}=row,workspace=this.workspace;
  // Removal retains both the native cache and SQLite layout. Retain live owners
  // through the normal host barrier first, never through a destructive reset.
  if(!workspace){
   const saved=await this.host.storage.getLocal(projectId,'workspace:layout');
   if(saved)await this.host.storage.putLocal(projectId,'workspace:layout',{...createLayout(projectId),revision:saved.revision+1});
   return;
  }
  const active=()=>workspace.projectRecords(projectId).length||[...workspace.windows].some(([id,win])=>id!=='main'&&win.projectId===projectId);
  if(active()){
   if(rebind)await workspace.closeProject(projectId);
   else{
    // In-place chapter navigation keeps the shell bound. The native transfer
    // flushes current surfaces and refuses to evict unretained work.
    const shell=workspace.shell,layout=await workspace.layout(projectId);
    if(shell?.projectId!==projectId||workspace.projectRecords(projectId).some(owner=>owner.kind==='web'))throw fail('DEMO_SCOPE_CHANGED','请先关闭其他工作面，再进入教学。');
    await workspace.command(shell,{projectId,requestKey:randomUUID(),expectedRevision:layout.revision,command:{type:'restoreLayout',layout:createLayout(projectId)}});
   }
  }
  // restoreLayout merges old views, including reports and draft-only chat.
  // Replace the topology only once those owners have been safely released.
  await workspace.serial(projectId,async()=>{
   const prior=await workspace.layout(projectId);
   if(active()||row.inflight)throw fail('DEMO_ACTION_PENDING','原演示工作面尚在收尾。');
   const fresh=createLayout(projectId);fresh.revision=prior.revision+1;
   await workspace.persist(fresh);workspace.layouts.set(projectId,fresh);workspace.changed(fresh);
  });
 }
 async openDemo({confirmed=false,chapterId='learn',returnProjectId=null}={}){
  if(confirmed!==true)throw fail('DEMO_CONFIRM_REQUIRED','请先确认创建独立演示副本及离线固定回复。');if(!chapters.has(chapterId))throw fail('DEMO_CHAPTER_INVALID','未知演示章节。');
  const template=await loadDemoTemplate(this.appRoot),templateDigest=digest(JSON.stringify(template.manifest));
  const rows=Object.values(this.data.projects),current=this.workspace?.shell?.projectId;
  let existing=null;
  for(const row of [...rows].sort((a,b)=>Number(b.projectId===current)-Number(a.projectId===current))){
   if(row.retired||row.cleanup?.trashed)continue;
   try{await this.verify(row.projectId,{allowRemoved:true});existing=row;break;}
   catch(error){if(!row.removed||!['ENOENT','DEMO_IDENTITY_CHANGED','PROJECT_UNAVAILABLE','PROJECT_NOT_FOUND'].includes(error.code))throw error;await this.mutate(()=>{row.retired=true;});}
  }
  if(existing&&existing.templateDigest===templateDigest){
   await this.verify(existing.projectId,{allowRemoved:true});
   for(const row of rows)if(row!==existing&&!row.removed)await this.closeDemo({...row.session,sessionId:row.session.id});
   if(existing.inflight||this.pending.has(existing.projectId))throw fail('DEMO_ACTION_PENDING','原演示动作尚在收尾，请稍后重新进入。');
   const publicProject=await this.host.registerDirectory(existing.root);
   await this.verify(existing.projectId,{allowRemoved:true});
   await this.resetLayout(existing,{rebind:true});
   await this.mutate(async()=>{
    await startChapter(this.host.storage,existing,chapterId);existing.removed=false;existing.project={...publicProject,demo:true,source};existing.cleanup=null;existing.returnProjectId=returnProjectId;
   });
   return this.emit(existing);
  }
  if(existing){
   // A copy made from an older template cannot serve the current catalog:
   // its recorded expectedFiles no longer match the shipped steps (for
   // example a step that opens sample.tex on a copy created before that file
   // existed). Retire it through the normal lifecycle — registration removed,
   // every file on disk kept — and start the new session from the current
   // template instead of reusing stale expectedFiles.
   await this.verify(existing.projectId,{allowRemoved:true});
   for(const row of rows)if(row!==existing&&!row.removed)await this.closeDemo({...row.session,sessionId:row.session.id});
   if(existing.inflight||this.pending.has(existing.projectId))throw fail('DEMO_ACTION_PENDING','原演示动作尚在收尾，请稍后重新进入。');
   const retireSession=existing.session.id;
   await this.host.registerDirectory(existing.root);
   await this.mutate(()=>{if(existing.session.status!=='removed')existing.session.status='stopped';existing.session.epoch++;});
   this.emit(existing);
   await this.lifecycle.removeProject(existing.projectId,{operationId:'demo-template-retire:'+retireSession});
   await this.mutate(()=>{existing.retired=true;});
  }
  const created=await createDemoDirectory({template,examplesRoot:this.examplesRoot});
  // Register privately before any renderer can open this directory. Normal
  // project registration owns .nozeli and the Git baseline; no real agent runs.
  const publicProject=await this.host.registerDirectory(created.root),project=await this.host.requireRegisteredProject(publicProject.id),manifest=path.join(created.root,'.nozeli','project.json');
  const manifestStat=await fs.lstat(manifest,{bigint:true}),manifestIdentity={dev:String(manifestStat.dev),ino:String(manifestStat.ino)};
  const row={...created,projectId:project.id,instanceId:project.instanceId,manifestIdentity,manifestDigest:digest(await fs.readFile(manifest)),project:{...publicProject,demo:true,source},returnProjectId,templateDigest,createdAt:new Date().toISOString()};
  await startChapter(this.host.storage,row,chapterId);
  await this.mutate(()=>{this.data.projects[project.id]=row;});return this.emit(row);
 }
 async state({projectId}={}){if(!projectId)return {isDemo:false,demo:false,source,projects:Object.values(this.data.projects).filter(row=>!row.removed).map(row=>this.public(row))};if(!this.isDemo(projectId))return {isDemo:false,demo:false,projectId};const row=this.row(projectId);try{await this.verify(projectId);}catch(error){return {...this.public(row),isDemo:true,available:false,error:{code:error.code,message:error.message}};}return {...this.public(row),isDemo:true,messages:clone(row.projection.messages),todos:clone(row.projection.todos),available:true};}
 async transition(payload){
  const {row}=await this.bound(payload),{action}=payload;
  if(!['play','pause','stop','chapter','finish','advance','seek'].includes(action))throw fail('DEMO_TRANSITION_INVALID','未知播放动作。');
  const chapterId=action==='chapter'?payload.chapterId:row.session.chapterId,chapter=chapters.get(chapterId);
  if(!chapter||payload.chapterId!==undefined&&payload.chapterId!==chapterId)throw fail('DEMO_CHAPTER_INVALID','未知演示章节或章节与会话不符。');
  const index=payload.stepIndex===undefined?0:payload.stepIndex;
  if(!Number.isSafeInteger(index)||index<0||index>=chapter.steps.length&&action!=='advance')throw fail('DEMO_STEP_INVALID','演示步骤不存在。');
  if(action==='seek'&&payload.resume!==undefined&&typeof payload.resume!=='boolean')throw fail('DEMO_TRANSITION_INVALID','跳转播放意图无效。');
  if(action==='chapter'){
   // A transition runs inside project admission. Never queue it behind an
   // exit whose lifecycle drain may itself be waiting for this operation.
   if(this.opening||row.inflight||this.pending.has(row.projectId))throw fail('DEMO_ACTION_PENDING','原动作尚未核实，不能切换章节。');
   return this.queueLifecycle(async()=>{
    await this.bound(payload);
    await this.resetLayout(row);
    await this.mutate(async()=>{await this.bound(payload);await startChapter(this.host.storage,row,chapterId,index);});
    return this.emit(row);
   });
  }
  await this.mutate(async()=>{
   await this.bound(payload);const s=row.session;
   if(['advance','finish'].includes(action)&&s.status!=='playing')throw fail('DEMO_PAUSED','演示未在播放，请显式继续。');
   if((this.opening||row.inflight||this.pending.has(row.projectId))&&!['pause','stop'].includes(action))throw fail('DEMO_ACTION_PENDING','原动作尚未核实，暂停后不会重放。');
   if(['play','seek'].includes(action)&&!['playing','paused'].includes(s.status))throw fail('DEMO_SESSION_STALE','演示已结束，请重新进入。');
   if(action==='play'&&['DEMO_SCOPE_CHANGED','DEMO_ACTION_TIMEOUT'].includes(s.error?.code)&&!safeReplay.has(row.lastAction?.command))throw fail('DEMO_ACTION_UNCONFIRMED','原动作可能已部分完成，不能自动重放；请核对当前示例，可以随时结束。');
   if(action==='advance'){
    const step=stepAt(s);
    if(!step||payload.stepId!==undefined&&payload.stepId!==step.id||payload.stepIndex!==undefined&&index!==s.stepIndex+1)throw fail('DEMO_STEP_INVALID','演示进度与当前步骤不符。');
    s.stepIndex++;
   }else if(action==='finish'){
    if(s.stepIndex!==chapter.steps.length)throw fail('DEMO_STEP_INVALID','当前章节尚未结束。');
    s.status='finished';
   }else if(action==='seek'){
    s.stepIndex=index;if(payload.resume===true)s.status='playing';
   }else s.status=action==='play'?'playing':action==='stop'?'stopped':'paused';
   s.epoch++;delete s.error;delete s.reason;s.updatedAt=new Date().toISOString();
  });
  return this.emit(row);
 }
 async pauseProject(projectId,reason='用户介入，演示已暂停。'){
  if(!this.isDemo(projectId))return;const row=this.row(projectId);if(row.session.status!=='playing')return;
  const id=row.session.id;
  await this.mutate(()=>{if(row.session.id!==id||row.session.status!=='playing')return;row.session.status='paused';row.session.epoch++;row.session.reason=reason;});this.emit(row);
 }
 async perform(scope,payload){
  const {row}=await this.bound(payload,{playing:true});if(!commands.has(payload.command))throw fail('DEMO_COMMAND_DENIED','未允许的演示语义动作。');
  if(scope.role!=='shell'||scope.projectId!==row.projectId)throw fail('DEMO_SCOPE_DENIED','播放动作只允许原演示项目主窗发起。');
  if(this.opening||row.inflight||this.pending.has(row.projectId))throw fail('DEMO_ACTION_PENDING','已有原子动作正在收尾。');
  const args=payload.args,step=stepAt(row.session);
  if(payload.relPath!==undefined&&(typeof payload.relPath!=='string'||!Object.hasOwn(row.expectedFiles,payload.relPath)))throw fail('DEMO_FILE_DENIED','演示动作不能访问模板外的文件。');
  if(payload.chapterId!==row.session.chapterId)throw fail('DEMO_CHAPTER_INVALID','动作不属于当前章节。');
  if(!step||payload.stepIndex!==row.session.stepIndex)throw fail('DEMO_STEP_INVALID','动作不属于当前步骤。');
  if(!args||Array.isArray(args)||args.stepId!==step.id||args.semantic!==step.semantic||demoCommands[step.semantic]!==payload.command||Object.keys(args).some(key=>!['semantic','stepId'].includes(key)))throw fail('DEMO_ARGUMENTS_INVALID','演示动作与当前步骤不一致。');
  if(payload.relPath!==step.relPath)throw fail('DEMO_FILE_DENIED','演示文件与当前步骤不一致。');
  if(row.unconfirmed?.[step.id])throw fail('DEMO_ACTION_UNCONFIRMED','本步可能已经写入，不能自动重放。');
  if(payload.relPath&&!safeReplay.has(payload.command)){
   const file=path.join(row.root,...payload.relPath.split('/')),stat=await fs.lstat(file);
   if(!stat.isFile()||stat.isSymbolicLink()||digest(await fs.readFile(file))!==row.expectedFiles[payload.relPath])throw fail('DEMO_CONTENT_CHANGED','来源文件已变化；自动操作已暂停，保留所有探索内容，可以随时结束。');
  }
  const semantic=args.semantic;
  const {projectId,sessionId,epoch,command,relPath}=payload;
  const relay=async(extra={})=>{
   await this.bound(payload,{playing:true});
   if(this.opening||this.pending.has(projectId))throw fail('DEMO_ACTION_PENDING','原动作尚在收尾。');
   // The native host may await report activation before accepting the action.
   // Bind acceptance to the caller's original epoch even if the live row moves.
   this.pending.set(projectId,{sessionId,epoch});
   try{
    const receipt=await this.workspace.performDemoAction(scope,{projectId,sessionId,epoch,command,relPath,args:{semantic,stepId:step.id,...extra}},{manager:this,row});
    if(!receipt.ok)throw fail(receipt.error?.code||'DEMO_ACTION_FAILED',receipt.error?.message||'演示动作未确认');
    return receipt;
   }finally{this.pending.delete(projectId);}
  };
  if(payload.command==='conversation.ask'){
   await this.send({projectId,sessionId,epoch,target:'frontdesk',text:'两种方法是否在同一时段观测？请快速回答。',requestKey:'demo-step:'+args.stepId});
   return relay({expect:demoConversationMarkers['frontdesk-ask']});
  }
  if(semantic==='task-submit'){
   const receipt=await relay();
   if(!row.demoWorkId)throw fail('DEMO_ACTION_FAILED','没有后台任务提交回执。');
   await this.notice(row,'task-a',sessionId);return receipt;
  }
  if(['task-a-done','task-a-revised'].includes(semantic)){
   const {todoId}=await this.publishFixture(row,payload);
   return relay({todoId});
  }
  if(['report','report-revised','diff','decision-continue','decision-accept'].includes(semantic)){
   const revision=semantic==='report-revised'||semantic==='decision-accept'||args.stepId==='view-diff-revised'?2:1;
   const todo=row.projection.todos.find(item=>item.workId===row.demoWorkId&&item.revision===revision);
   if(!todo)throw fail('DEMO_TODO_MISSING','此版报告尚未交付，请从后台任务开始。');
   const receipt=await relay({todoId:todo.id,objectId:todo.objectId,...(semantic==='decision-accept'?{decision:'accept'}:{})});
   if(semantic==='decision-continue'&&!row.reports[todo.objectId]?.proof)throw fail('DEMO_ACTION_FAILED','追加讨论没有发送回执。');
   if(semantic==='decision-accept'){
    if(todo.status!=='resolved'||todo.resolution?.choice!=='accept'||receipt.value?.todoId!==todo.id)throw fail('DEMO_ACTION_FAILED','未收到同一版本的采纳回执。');
    await this.notice(row,semantic,sessionId);
   }
   return receipt;
  }
  return relay();
 }
 async acceptAction(row,{requestId,command,viewId,generation,sessionId,epoch,relPath}){
  await this.mutate(()=>{
   const original=this.pending.get(row.projectId),s=row.session;
   if(row.inflight||s.id!==sessionId||s.epoch!==epoch||s.status!=='playing'||original?.sessionId!==sessionId||original.epoch!==epoch)throw fail('DEMO_ACTION_PENDING','动作身份已变化或已有动作执行中。');
   row.inflight={requestId,command,viewId,generation,sessionId,epoch,relPath,chapterId:s.chapterId,stepIndex:s.stepIndex,stepId:stepAt(s).id,status:'accepted',at:new Date().toISOString()};
  });
 }
 async settleAction(row,requestId,result){
  await this.mutate(()=>{
   const pending=row.inflight;if(pending?.requestId!==requestId)return;
   row.lastAction={...pending,status:result.ok?'completed':'failed',result:clone(result),settledAt:new Date().toISOString()};
   if(!result.ok&&['DEMO_SCOPE_CHANGED','DEMO_ACTION_TIMEOUT','DEMO_SURFACE_GONE'].includes(result.error?.code))rememberUnconfirmed(row,pending);
   delete row.inflight;
   const s=row.session;
   if(result.ok&&s.status==='paused'&&s.id===pending.sessionId&&s.chapterId===pending.chapterId&&s.stepIndex===pending.stepIndex&&stepAt(s)?.id===pending.stepId){s.stepIndex++;row.lastAction.checkpointAdvanced=true;}
   if(!result.ok){if(s.status==='playing'){s.status='paused';s.epoch++;}s.error=result.error;}
  });
  if(!result.ok||row.session.status!=='playing')this.emit(row);
 }
 async recordTutorialSave(scope,op,payload,value){
  if(!this.isDemo(payload.projectId))return;const {row}=await this.verify(payload.projectId),pending=row.inflight;
  if(!pending||pending.status!=='accepted'||pending.generation!==scope.generation||pending.viewId!==scope.viewId||pending.relPath!==payload.relPath||pending.sessionId!==row.session.id||!['playing','paused'].includes(row.session.status)||!['document.edit','word.edit','sheet.edit'].includes(pending.command))return;
  if(!['file.save','word.save','sheet.save'].includes(op)||!Object.hasOwn(row.expectedFiles,payload.relPath))return;
  const before=payload.baseDigest,after=value?.digest;if(before!==row.expectedFiles[payload.relPath]||typeof after!=='string')return;
  const located=await this.host.resolveFile(await this.host.requireProject(payload.projectId),payload.relPath);if(located.missing||digest(await fs.readFile(located.abs))!==after)return;
  await this.mutate(()=>{if(row.inflight?.requestId===pending.requestId&&row.session.id===pending.sessionId&&row.expectedFiles[payload.relPath]===before)row.expectedFiles[payload.relPath]=after;});
 }
 result(scope,payload){return this.workspace.demoActionResult(scope,payload,this);}
 page(row,{cursor,limit=100}){if(!Number.isSafeInteger(limit)||limit<1||limit>200)throw fail('DEMO_PAGE_INVALID','消息分页无效。');let before=Infinity;if(cursor!=null){if(typeof cursor!=='string'||!/^before:\d+$/.test(cursor))throw fail('DEMO_PAGE_INVALID','游标无效。');before=Number(cursor.slice(7));if(!Number.isSafeInteger(before))throw fail('DEMO_PAGE_INVALID','游标无效。');}const all=row.projection.messages.filter(m=>m.sequence<before),entries=all.slice(-limit);return {version:1,source,demo:true,entries:clone(entries),deltas:[],hasMore:all.length>entries.length,nextCursor:all.length>entries.length?'before:'+entries[0].sequence:null};}
 async freezeMaterials(projectId,payload){
  const refs=payload.tags??[],images=payload.context?.imageAttachments??[];
  if(!Array.isArray(refs)||refs.length>20||!Array.isArray(images)||images.length>8)throw fail('DEMO_INPUT_INVALID','备注最多20项，图片最多8张。');
  const packets=[];for(const ref of refs)packets.push(await this.host.tagMaterial(projectId,ref));
  const snapshot=packets.length?tagMaterialSnapshot(packets):null;
  if(snapshot){const object=await this.host.storage.putObject(projectId,Buffer.from(snapshot.full));if(object.digest!==snapshot.version)throw fail('DEMO_MATERIAL_MISMATCH','冻结材料摘要不一致。');}
  const assets=preferredRegionAssets(packets);
  if(assets.length+images.length>8)throw fail('DEMO_INPUT_INVALID','每次最多8张冻结图片。');
  const attachments=[],drawingSources=[];let imageBytes=0;
  for(const asset of assets){
   const bytes=await this.host.storage.readObject(projectId,asset.digest);imageBytes+=bytes.length;
   if(bytes.length>8*1024*1024||imageBytes>24*1024*1024)throw fail('DEMO_INPUT_INVALID','冻结图片超过大小限制。');
   const packet=packets.find(packet=>packet.information?.assets?.some(item=>item.digest===asset.digest));
   const sources=[{sourceId:'annotation:'+packet.tagId,projectId,relPath:packet.relPath,annotationId:packet.tagId,materialDigest:packet.origin.materialDigest,locationStatus:packet.resolution?.locationStatus,location:packet.information?.location?.label}];
   const ref=await this.host.attachMaterial({projectId,name:path.basename(packet.relPath).slice(0,180)+'-选区.png',mime:'image/png',source:'drawing',bytes:bytes.toString('base64')});
   const promoted=await this.host.attachments.promote(projectId,ref,{sources});attachments.push(promoted);drawingSources.push({digest:promoted.digest,sourceManifest:promoted.sourceManifest,sources});
  }
  for(const ref of images){
   const sources=await this.host.drawingImageSources(projectId,ref),promoted=await this.host.attachments.promote(projectId,ref,{sources});
   if(promoted.mime!=='image/png'||promoted.source!=='drawing')throw fail('DEMO_INPUT_INVALID','仅支持已登记的涂鸦 PNG。');
   imageBytes+=promoted.size;if(imageBytes>24*1024*1024)throw fail('DEMO_INPUT_INVALID','冻结图片超过24MiB。');
   attachments.push(promoted);drawingSources.push({digest:promoted.digest,sourceManifest:promoted.sourceManifest,sources});
  }
  const materialSources=packets.map(packet=>({relPath:packet.relPath,annotationId:packet.tagId,materialDigest:packet.origin.materialDigest,quote:packet.origin.anchor?.quote||'',location:packet.information?.location?.label||'',changed:packet.resolution?.targetDigest!==packet.origin.materialDigest}));
  return {material:snapshot?{version:snapshot.version,binding:snapshot.binding,reusable:snapshot.reusable}:null,materialSources,attachments,drawingSources};
 }
 async send(payload){
  this.host.storage.assertActive(payload.projectId);
  const {row}=await this.verify(payload.projectId);if(typeof payload.text!=='string'||!payload.text.trim()||payload.text.length>32000)throw fail('DEMO_INPUT_INVALID','请输入演示问题。');if(payload.target&&!['frontdesk','orchestrator'].includes(payload.target))throw fail('DEMO_TARGET_INVALID','演示内容没有原生 Worker 会话。');
  const sessionId=row.session.id;
  const key=payload.requestKey??randomUUID(),fingerprint=digest(JSON.stringify([payload.text,payload.target??'frontdesk',payload.tags??[],payload.context?.imageAttachments??[]]));
  let idempotent=null,committed=false;
  // prior-check lives INSIDE the serialized transaction: concurrent sends with
  // the same requestKey commit exactly one pair; the loser returns the same receipt.
  await this.mutate(async()=>{
   if(sessionId!==row.session.id||row.removed||payload.sessionId!==undefined&&(payload.sessionId!==sessionId||payload.epoch!==row.session.epoch))throw fail('DEMO_SESSION_STALE','演示会话已变化，未发送。');
   const prior=row.requests[key];if(prior){if(prior.fingerprint!==fingerprint)throw fail('DEMO_REQUEST_COLLISION','发送身份已用于不同内容。');idempotent=prior.result;return;}
   const frozen=await this.freezeMaterials(payload.projectId,payload);
   const id=randomUUID(),at=new Date().toISOString(),target=payload.target??'frontdesk';
   const pending=row.inflight;
   if(payload.context?.background===true&&pending?.status==='accepted'&&pending.sessionId===payload.sessionId&&pending.stepId==='task-a')row.demoWorkId??=id;
   const first=row.projection.messages.length+1,common={source,demo:true,sessionId:row.session.id,requestId:id,jobId:id,target,at,durable:true,complete:true,status:'completed',availability:'available'};
   if(row.projection.messages.length+2>recordLimit)throw fail('DEMO_HISTORY_FULL','演示会话已达记录上限，记录已保留，可以随时结束。');
   // The frontdesk example sends before relay; card and task actions send during it.
   const step=key==='demo-step:frontdesk-ask'?'frontdesk-ask':pending?.status==='accepted'&&pending.sessionId===sessionId?pending.stepId:null;
   const reply=lessonReplies.get(step)??'这是离线练习。你的消息已保存在示例会话中，没有发送给模型或启动后台任务。';
   row.projection.messages.push(
    {...common,id:randomUUID(),speaker:'user',text:payload.text,sequence:first,materialSources:frozen.materialSources,attachments:frozen.attachments,drawingSources:frozen.drawingSources},
    {...common,id:randomUUID(),speaker:'agent',text:'【演示内容 · 本地固定回复】'+reply,sequence:first+1},
   );
   const result={accepted:true,source,demo:true,jobId:id,requestId:id,sessionId:row.session.id};row.requests[key]={fingerprint,result,material:frozen.material};idempotent=result;
   committed=true;
  });
  if(committed)this.emit(row);
  if(idempotent)return clone(idempotent);throw fail('DEMO_SEND_UNSETTLED','发送未落账；请重试。');
 }
 async notice(row,semantic,sessionId){
  const text=demoNotices[semantic];if(typeof text!=='string')throw fail('DEMO_SEMANTIC_INVALID','未定义的演示通知。');
  if(row.projection.messages.some(message=>message.requestId===semantic))return {noticed:true,already:true};
  await this.mutate(()=>{
   if(row.session.id!==sessionId||row.removed)throw fail('DEMO_SESSION_STALE','演示会话已变化。');
   if(row.projection.messages.length+1>recordLimit)throw fail('DEMO_HISTORY_FULL','演示会话已达记录上限，记录已保留，可以随时结束。');
   row.projection.messages.push({id:randomUUID(),source,demo:true,sessionId,requestId:semantic,jobId:semantic,target:'frontdesk',at:new Date().toISOString(),speaker:'agent',text,sequence:row.projection.messages.length+1,durable:true,complete:true,status:'completed',availability:'available'});
  });
  this.emit(row);return {noticed:true};
 }
 async publishFixture(row,payload){
  const revision=payload.args.semantic==='task-a-revised'?2:1;
  const stepId=revision===1?'task-a-done':'task-a-revised',prior=row.projection.todos.find(todo=>todo.demoStepId===stepId);
  if(prior)return {todoId:prior.id};
  const v1=row.projection.todos.find(todo=>todo.demoStepId==='task-a-done');
  if(!row.demoWorkId||revision===2&&(!v1||!row.reports[v1.objectId]?.proof))throw fail('DEMO_TODO_MISSING','请先提交原任务并完成本版所需的讨论。');
  const template=await loadDemoTemplate(this.appRoot),read=name=>fs.readFile(path.join(template.directory,name),'utf8');
  const [html,baseline,candidate]=await Promise.all(['report.html','comparison-before.md','comparison-after.md'].map(read));
  const after=revision===1?candidate:candidate+'\n## 补充核对\n\n两种方法按同一采样时段对齐后再比较；无法对齐的记录单独标注。\n';
  const bytes=Buffer.from(revision===1?html:html.replace('</body>','<section><h2>第二版：采样时段补充</h2><p>按同一采样时段对齐；无法对齐的记录单独标注。</p></section></body>'));
  const object=await this.host.storage.putObject(row.projectId,bytes),id=randomUUID(),objectId=randomUUID(),at=new Date().toISOString();
  const title=`【演示内容】任务 A · 方法比较报告 V${revision}`;
  const changeSetId=randomUUID(),fileId=randomUUID(),relPath='comparison-before.md';
  await this.mutate(()=>{
   if(row.session.id!==payload.sessionId||row.session.epoch!==payload.epoch||row.session.status!=='playing')throw fail('DEMO_SESSION_STALE','演示已暂停。');
   if(row.projection.todos.some(todo=>todo.demoStepId===stepId))throw fail('DEMO_ACTION_PENDING','此版本已交付。');
   if(v1&&revision===2){if(v1.status!=='open')throw fail('DEMO_TODO_STALE','第一版事项已变化。');v1.status='superseded';v1.managementRevision++;}
   row.reports??={};row.reports[objectId]={digest:object.digest,byteLength:bytes.length,title,workId:row.demoWorkId,changeSetId,fileId,relPath,baseline,after};
   row.projection.todos.push({id,kind:'result',status:'open',source,demo:true,title,revision,managementRevision:0,objectId,workId:row.demoWorkId,demoStepId:stepId,text:'固定离线教学交付；不启动 Worker、不修改项目文件。',createdAt:at});
  });
  this.emit(row);return {todoId:id};
 }
 async reportSource(projectId,objectId){
  const {row}=await this.verify(projectId);
  if(!Object.hasOwn(row.reports??{},objectId))throw fail('DEMO_REPORT_MISSING','此报告不是本项目登记的冻结演示材料。');
  const report=row.reports[objectId];
  return {report:{objectId,format:'html-static',mime:'text/html',title:report.title,source,demo:true,digest:report.digest,byteLength:report.byteLength},read:()=>this.host.storage.readObject(projectId,report.digest),readManifest:async()=>({references:[]}),listArtifacts:async()=>({projectId,objectId,files:[],readOnly:true})};
 }
 async managed(op,payload){
  const {row}=await this.verify(payload.projectId),action=op.replace(/^managed\./,'');
  if(['status','connect','enable','project.active'].includes(action))return {enabled:true,ready:false,demo:true,source,state:this.projection(row),session:clone(row.session),connectionError:null,handoff:null};
  if(['send','task'].includes(action))return this.send(payload);
  if(action==='review.read'){
   const r=row.reports?.[payload.objectId];if(!r?.changeSetId)throw fail('DEMO_REPORT_MISSING','演示交付不存在。');
   return {workId:r.workId,objectId:payload.objectId,changeSetId:r.changeSetId,files:[{relPath:r.relPath,changeFileId:r.fileId,change:'modified'}]};
  }
  if(action==='changes.read'){
   const r=Object.values(row.reports??{}).find(item=>item.changeSetId&&item.changeSetId===payload.changeSetId&&item.fileId===payload.fileId);
   if(!r)throw fail('DEMO_REPORT_MISSING','冻结文件不属于本演示交付。');
   return {file:{path:r.relPath,change:'modified'},availability:'available',before:{text:r.baseline},after:{text:r.after}};
  }
  if(action==='discussion.send'||action==='discussion.read'){
   const todo=row.projection.todos.find(item=>item.id===payload.todoId&&item.objectId===payload.objectId&&item.workId===row.demoWorkId),r=todo&&row.reports?.[todo.objectId];
   if(!r)throw fail('DEMO_REPORT_MISSING','原报告不属于当前演示任务。');
   if(action==='discussion.read')return {proof:clone(r.proof??null)};
   if(typeof payload.text!=='string'||!payload.text.trim()||payload.text.length>8000||typeof payload.requestKey!=='string'||!payload.requestKey||payload.requestKey.length>128)throw fail('DEMO_INPUT_INVALID','演示讨论内容无效。');
   await this.mutate(()=>{if(todo.status!=='open'||todo.revision!==1)throw fail('DEMO_TODO_STALE','此报告只读。');if(r.proof){if(r.proof.requestKey!==payload.requestKey||r.proof.text!==payload.text)throw fail('DEMO_TODO_STALE','此版已记录一条演示返工要求。');return;}r.proof={requestKey:payload.requestKey,text:payload.text,reply:'【离线演示】已记录补充要求；下一版将说明如何对齐采样时段。'};});
   return clone(r.proof);
  }
  if(action==='draft'){if(typeof payload.text!=='string'||payload.text.length>32000)throw fail('DEMO_INPUT_INVALID','草稿无效。');await this.mutate(()=>{row.projection.drafts[payload.target??'frontdesk']=payload.text;});return {saved:true,source,demo:true};}
  if(action==='timeline.page'){
   if(payload.workId!==undefined||payload.sourceJobId!==undefined)throw fail('DEMO_SCOPE_UNAVAILABLE','固定演示不提供真实任务过程历史。');
   return this.page(row,payload);
  }
  if(action==='timeline.request'){
   const ids=row.projection.messages.filter(m=>m.requestId===payload.requestId&&m.speaker==='agent').map(m=>m.id);
   if(!ids.length&&demoUuid(payload.requestId)){
    const id=await this.host.storage.getLocal(row.projectId,'demo:request:'+payload.requestId);
    if(demoUuid(id))ids.push(id);
   }
   return {ids,nextOffset:null,source,demo:true};
  }
  if(action==='timeline.read'){
   let entry=row.projection.messages.find(m=>m.id===payload.id);
   if(!entry&&demoUuid(payload.id)){
    const reply=await this.host.storage.getLocal(row.projectId,'demo:reply:'+payload.id);
    if(reply?.id===payload.id&&reply.demo&&reply.source===source&&reply.speaker==='agent'&&reply.target==='frontdesk')entry=reply;
   }
   if(!entry)throw fail('DEMO_MESSAGE_MISSING','演示消息不存在。');
   return {entry:clone(entry),source,demo:true};
  }
  if(action==='history.list')return {items:[],nextOffset:null,version:1,source,demo:true};
  if(action==='history.read'){const report=await this.reportSource(payload.projectId,payload.objectId);return {report:report.report,body:(await report.read()).toString('utf8'),source,demo:true};}
  if(action==='attention.ack'){await this.mutate(()=>{for(const todo of row.projection.todos)if(payload.ids?.includes(todo.id))todo.notified=true;});return {accepted:true,source,demo:true};}
  if(action==='todo.manage'){
   const todo=row.projection.todos.find(todo=>todo.id===payload.todoId);if(!todo)throw fail('DEMO_TODO_MISSING','演示待办不存在。');
   if(!['close','reopen','remove','demo-accept','demo-discard'].includes(payload.action))throw fail('DEMO_ACTION_DENIED','无效的演示待办操作。');
   await this.mutate(()=>{
    if(payload.expectedRevision!==undefined&&payload.expectedRevision!==(todo.managementRevision||0))throw fail('DEMO_TODO_STALE','演示事项已经变化，请重新查看。');
    if(todo.status==='superseded'||payload.action==='demo-accept'&&todo.revision!==2)throw fail('DEMO_TODO_STALE','只能采纳当前第二版。');
    if(payload.action==='remove')row.projection.todos=row.projection.todos.filter(item=>item!==todo);
    else if(payload.action.startsWith('demo-')){
     if(todo.status!=='open')throw fail('DEMO_TODO_STALE','演示事项已有决定，不会重复处理。');
     const choice=payload.action==='demo-accept'?'accept':'discard';todo.status=choice==='accept'?'resolved':'cancelled';todo.resolution={source,demo:true,choice,note:'仅处理固定演示结论；不改变真实任务或论文。'};todo.settledAt=new Date().toISOString();
    }else todo.status=payload.action==='close'?'closed':'open';
    todo.managementRevision=(todo.managementRevision||0)+1;
   });
   this.emit(row);return {accepted:true,source,demo:true,status:todo.status,managementRevision:todo.managementRevision};
  }
  throw fail('DEMO_NATIVE_DISABLED','此项目为离线演示副本；不会启动原生 Agent、模型、终端或真实任务。');
 }
 async closeDemo(payload){
  const row=this.row(payload.projectId);
  if(payload.sessionId!==row.session.id)throw fail('DEMO_SESSION_STALE','演示会话已变化。');
  if(row.removed)return {removed:true,projectId:row.projectId};
  await this.mutate(()=>{
   if(payload.sessionId!==row.session.id)throw fail('DEMO_SESSION_STALE','演示会话已变化。');
   row.session.status='stopped';row.session.epoch++;
  });this.emit(row);
  return this.lifecycle.removeProject(row.projectId,{operationId:'demo-exit:'+payload.sessionId});
 }
 async cleanupPreview(payload){const {row}=await this.bound(payload);const changes=await compareDemoFiles(row.root,row.expectedFiles);const lifecycle=await this.lifecycle.preview({projectId:row.projectId,action:payload.action??'delete-project'});return {...this.public(row),changes,preserveByDefault:changes.length>0,requiresUserConfirmation:true,canAutomaticallyDelete:false,lifecycle};}
 async guardLifecycle(projectId,{allowChanged=false,allowPending=false}={}){const {row}=await this.verify(projectId);await this.pauseProject(projectId,'项目清理已暂停演示。');if(row.inflight&&!allowPending)throw fail('DEMO_ACTION_PENDING','演示动作尚未核实，不能清理。');const changes=await compareDemoFiles(row.root,row.expectedFiles);if(changes.length&&!allowChanged)throw fail('DEMO_USER_CONTENT_RETAINED','副本存在修改或新增内容，默认保留文件；请重新预览并明确确认整个目录范围。');return changes;}
 async recordLifecycle(projectId,result){
  if(!this.isDemo(projectId))return;const row=this.row(projectId);
  await this.mutate(()=>{
   row.cleanup=clone(result);
   if(result?.removed||result?.trashed){
    if(result.action==='remove'&&row.inflight){rememberUnconfirmed(row,row.inflight);row.lastAction={...row.inflight,status:'unknown',preservedOnExit:true};delete row.inflight;}
    row.removed=true;row.session.status='removed';
   }else row.session.status='stopped';
   row.session.epoch++;
  });
  this.emit(row);
 }
 async invoke(scope,op,payload){
  if(payload.projectId&&scope.projectId!==payload.projectId&&!(scope.role==='shell'&&(op==='demo.state'||op==='demo.exit'||op==='demo.transition'&&payload.action==='stop')))throw fail('DEMO_SCOPE_DENIED','演示请求不属于当前项目。');
  if(op==='demo.interrupt'){
   if(scope.projectId!==payload.projectId)throw fail('DEMO_SCOPE_DENIED','只能从原演示项目暂停。');
   await this.bound(payload);
   if(payload.reason!=='pointermove')await this.pauseProject(payload.projectId,payload.reason);
   return this.state(payload);
  }
  if(op==='demo.create'){if(scope.role!=='shell')throw fail('DEMO_SCOPE_DENIED','只能从主窗创建演示。');const projectId=scope.projectId;return this.create({...payload,returnProjectId:projectId&&!this.isDemo(projectId)?projectId:this.data.projects[projectId]?.returnProjectId??null});}
  if(op==='demo.state')return this.state(payload);
  if(op==='demo.exit'){if(scope.role!=='shell')throw fail('DEMO_SCOPE_DENIED','只能从主窗结束演示。');return this.exit(payload);}
  if(op==='demo.result')return this.result(scope,payload);
  if(op==='demo.transition')return this.transition(payload);
  if(op==='demo.send')return this.send(payload);
  if(op==='demo.perform')return this.perform(scope,payload);
  if(op==='demo.cleanupPreview'){if(scope.role!=='shell')throw fail('DEMO_SCOPE_DENIED','只能从主窗预览清理。');return this.cleanupPreview(payload);}
  throw fail('DEMO_OPERATION_INVALID','未知演示操作。');
 }
}
