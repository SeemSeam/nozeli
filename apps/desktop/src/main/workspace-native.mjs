import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import { validateDocumentSource, isProjectDocumentSource, sameDocumentSource, documentResourceId, reviewTagNamespace } from '../domain/document-source.mjs';
import { createLayout, validateLayout, reduceLayout, singleContentLayout, layoutGroups, findView, taskResourceId } from '../domain/workspace-layout.mjs';
import {WorkspaceLayoutStore} from './workspace-layout-store.mjs';
import {isSettingsSection} from '../domain/settings-sections.mjs';
import {mergeDrawingMaterials} from '../domain/drawing-delivery.mjs';
import {decodeRecoveryBytes} from '../domain/office-recovery.mjs';
import {normalizeOfficeRecovery} from './office-recovery.mjs';
import {readManagedObject} from '../agents/managed/managed-storage.mjs';
import {ProjectTerminalHost} from './project-terminal.mjs';
import {GuidedDemoControls} from './guided-demo-controls.mjs';
import {applyViewGeometry} from './view-geometry.mjs';
import {recoveryHeld} from './workspace-recovery-state.mjs';
import {CrossTreeSurfaces} from './cross-tree-surfaces.mjs';

const fail = (code, message = code) => Object.assign(new Error(message), { code });
const writes = new Set(['file.save','file.draft','file.retain','sheet.save','sheet.recover','word.save','word.import','document.image.put','annotation.add','annotation.update','annotation.remove','annotation.drawing','tag.put','tag.view','tag.reanchor','tag.material']);
const surfaceOps = /^(file\.|document\.|annotation\.|tag\.|material\.|word\.|sheet\.|ppt\.|formatter\.|lsp\.(sync|request|status)$|tex\.|managed\.|report\.|project\.(open|list|children|search)$|agents\.(messages|reports)$|config\.status$|settings\.appearance\.read$|links\.openExternal$|project-terminal\.|state\.(read|write)$|view\.authorship$|session\.(flushed|requestClose|capture|resize|quitChoice)$)/;
// Host-only proof attached by resolveTagModelSwitch. A symbol-keyed property
// never survives IPC structured clone, so a renderer cannot supply it.
const TAG_MODEL_ADMITTED=Symbol('tagModelAdmitted');
const taskReads=new Set(['managed.status','managed.timeline.page','managed.timeline.read','managed.changes.list','managed.changes.read','managed.history.read','managed.artifact.list','managed.artifact.read']);
const taskWorkspaceOps=new Set(['workspace.bootstrap','workspace.ready','workspace.command','workspace.control','workspace.displayView.read','workspace.displayView.write','managed.timeline.export','settings.appearance.read','session.flushed']);

const topology=layout=>JSON.stringify({mainRoot:layout.mainRoot,detached:layout.detached.map(({id,root})=>({id,root})),views:Object.values(layout.views).map(({id,kind,resourceId,relPath})=>({id,kind,resourceId,relPath}))});
function residentViewsByWindow(layout){
  const residents=new Map();
  for(const windowId of ['main',...layout.detached.map(w=>w.id)]){
    const views=new Set();residents.set(windowId,views);
    for(const group of layoutGroups(layout,windowId)){
      if(group.activeViewId)views.add(group.activeViewId);
      for(const id of (group.historyViewIds??[]).slice(0,3))views.add(id);
    }
  }
  return residents;
}
export function restoreBounds(bounds, screen) {
  const fallback = { x: 80, y: 80, width: 1000, height: 760 };
  const b = bounds && ['x','y','width','height'].every(k => Number.isFinite(bounds[k])) ? bounds : fallback;
  const area = screen.getDisplayMatching(b).workArea;
  const width = Math.min(area.width, Math.max(320, Math.round(b.width)));
  const height = Math.min(area.height, Math.max(240, Math.round(b.height)));
  return { x: Math.round(Math.max(area.x, Math.min(b.x, area.x + area.width - width))), y: Math.round(Math.max(area.y, Math.min(b.y, area.y + area.height - height))), width, height };
}

export class WorkspaceNative {
  constructor({ BrowserWindow, WebContentsView, screen, origin, preload, icon, userDataDir, host, hidden = false, onClose, onError = console.error, recover }) {
    Object.assign(this, { BrowserWindow, WebContentsView, screen, origin, preload, icon, host, hidden, onClose, onError, recover });
    this.senders = new Map(); this.windows = new Map(); this.surfaces = new Map(); this.layouts = new Map(); this.queues = new Map(); this.receipts = new Map(); this.requests = new Map(); this.drags = new Map(); this.leases = new Map(); this.epoch = 0;
    this.buffers=new Map();this.reviewBarriers=new Set();
    this.namedLayouts=new WorkspaceLayoutStore({storage:host.storage});
    this.lifecycle = new Map();
    this.treeRecovery = new CrossTreeSurfaces(this);
    this.projectTerminals = new ProjectTerminalHost({workspace:this,host,onError:error=>this.onError(error)});
    this.preferences = { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, backgroundThrottling: false, preload };
    this.demoControls=new GuidedDemoControls(this);
  }
  async performDemoAction(scope,payload,{manager,row}){
    const candidates=this.projectRecords(payload.projectId).filter(record=>!record.dead&&record.ready&&!record.transferring&&(!payload.viewId||record.viewId===payload.viewId)&&(!payload.relPath||record.relPath===payload.relPath));
    const reportCommand=payload.command==='report.open'||payload.command==='diff.open'&&Boolean(payload.args?.todoId)||['decision-continue','decision-accept','decision-discard'].includes(payload.args?.semantic);
    const conversationCommand=payload.command==='conversation.ask'||payload.args?.semantic==='task-submit';
    const shellCommand=['workspace.split','workspace.resize','workspace.detach','workspace.dock'].includes(payload.command)||payload.command==='notification.show'&&!reportCommand&&!conversationCommand;
    const layout=reportCommand?await this.layout(payload.projectId):null;
    const record=shellCommand?this.shell:reportCommand?candidates.find(record=>record.kind==='report'&&layout.views[record.viewId]?.resourceId===payload.args.todoId):conversationCommand?candidates.find(record=>record.kind==='conversation'):candidates.find(record=>payload.viewId?record.viewId===payload.viewId:payload.relPath?record.relPath===payload.relPath:record.kind==='document')??(!payload.viewId&&!payload.relPath?candidates[0]:null);
    if(!record||record.projectId!==scope.projectId)throw fail('DEMO_SURFACE_NOT_READY','请先打开当前章节对应的真实内容面。');
    if(reportCommand){
      // Single-content mode backgrounds earlier views instead of tabbing them;
      // 'activate' re-attaches an orphaned report view instead of failing.
      const found=findView(layout,record.viewId),groups=layoutGroups(layout,'main');
      const groupId=found?.group.id??groups.find(group=>group.activeViewId)?.id??groups[0]?.id;
      if(!groupId)throw fail('DEMO_SURFACE_NOT_READY','没有可用的主工作区分区。');
      await manager.bound(payload,{playing:true});
      await this.command(scope,{projectId:payload.projectId,expectedRevision:layout.revision,requestKey:randomUUID(),command:{type:'activate',viewId:record.viewId,groupId}});
    }
    const requestId=randomUUID(),generation=record.generation,sessionId=row.session.id,epoch=row.session.epoch;
    this.demoRequests??=new Map();
    await manager.acceptAction(row,{requestId,command:payload.command,viewId:record.viewId,generation,sessionId,epoch,relPath:payload.relPath});
    if(row.session.status!=='playing'||row.session.epoch!==epoch||record.dead||record.generation!==generation){await manager.settleAction(row,requestId,{ok:false,error:{code:'DEMO_PAUSED',message:'发送动作前会话已暂停或内容面已变化。'}});throw fail('DEMO_PAUSED');}
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.demoRequests.delete(requestId);void manager.settleAction(row,requestId,{ok:false,error:{code:'DEMO_ACTION_TIMEOUT',message:'真实内容面未确认动作，未自动重放。'}}).finally(()=>reject(fail('DEMO_ACTION_TIMEOUT','真实内容面未确认动作。')));},15000);
      this.demoRequests.set(requestId,{record,generation,sessionId,epoch,manager,row,resolve:value=>{clearTimeout(timer);resolve(value);},reject:error=>{clearTimeout(timer);reject(error);}});
      try{record.wc.send('nozeli:workspace-control',{type:'demo-action',projectId:record.projectId,viewId:record.viewId,generation,sessionId,epoch,requestId,command:payload.command,args:payload.args??{},relPath:payload.relPath});}
      catch(error){clearTimeout(timer);this.demoRequests.delete(requestId);void manager.settleAction(row,requestId,{ok:false,error:{code:'DEMO_SURFACE_GONE',message:error.message}}).finally(()=>reject(error));}
    });
  }
  async demoActionResult(scope,payload,manager){
    const pending=this.demoRequests?.get(payload.requestId);
    if(!pending||pending.manager!==manager||pending.record!==scope||pending.generation!==scope.generation||pending.sessionId!==payload.sessionId||pending.epoch!==payload.epoch||scope.projectId!==payload.projectId||scope.dead)throw fail('DEMO_RECEIPT_DENIED','动作回执不属于原内容面、项目或演示会话。');
    if(typeof payload.ok!=='boolean'||Buffer.byteLength(JSON.stringify(payload))>131072)throw fail('DEMO_RECEIPT_INVALID','演示动作回执无效。');
    this.demoRequests.delete(payload.requestId);
    const result={ok:payload.ok,source:'demo-fixture',projectId:scope.projectId,sessionId:payload.sessionId,epoch:payload.epoch,viewId:scope.viewId,generation:scope.generation,requestId:payload.requestId,value:payload.value,error:payload.error};
    await manager.settleAction(pending.row,payload.requestId,result);pending.resolve(result);return {accepted:true};
  }
  async requireConversation(projectId,target='frontdesk',{notify=true}={}){
    if(!this.ensureConversation)return;
    try{await this.ensureConversation(projectId,target);}
    catch(error){if(notify)this.broadcast('nozeli:workspace-control',{type:'conversation-unavailable',projectId,target,error:{code:error.code||'AGENT_NOT_READY',message:error.message}},projectId);throw error;}
  }
  async conversationState(projectId,state){
    if(this.guidedDemo?.isDemo(projectId))return;
    const owner=[...this.surfaces.values()].find(s=>s.projectId===projectId&&s.kind==='conversation'&&s.conversationAdmitted&&!s.dead);
    if(!owner||owner.transferring)return;
    const root=this.windows.get(owner.windowId);
    // Main-window cached surfaces share a shell, unlike detached roots. A
    // background project's session event must not close content through the
    // shell that now belongs to another project.
    if(!root||root.projectHidden||root.projectId!==projectId)return;
    // The main chat is frontdesk-only: a stale worker target left on an older
    // surface record must never steer disconnect handling.
    if(state?.configuringTargets?.includes('frontdesk'))return;
    const agent=state?.agents?.find(a=>a.target==='frontdesk');
    if(agent?.starting)return;
    if(agent&&!agent.closed&&!agent.restarting&&['ready','idle','prompt-inflight','reloading','compacting'].includes(agent.phase)){owner.conversationDisconnected=false;return;}
    // Provider liveness gates execution, not access to admitted history,
    // drafts or local diagnostics. Never evict the renderer on a turn error.
    if(owner.conversationDisconnected)return;
    owner.conversationDisconnected=true;
    const error={code:'AGENT_DISCONNECTED',message:'当前会话连接已中断；历史、草稿与诊断保留。请重试连接后发送。'};
    owner.wc.send('nozeli:workspace-control',{type:'conversation-unavailable',projectId,error,retained:true});
  }
  register(wc, scope) {
    const record = { ...scope, wc, generation: 0, recoveryOwner:randomUUID(), ready: false, contentFailed: false, initError: null, dead: false, treeRecoveryLoaded:process.platform!=='win32' };
    this.senders.set(wc.id, record);
    if(record.role==='shell')wc.on('page-title-updated',(_event,title)=>{if(!record.dead&&!record.win.isDestroyed())record.win.setTitle(title||'Nozeli');});
    wc.on('before-input-event',(_event,input)=>{if(!['shell','demo-controls'].includes(record.role)&&input.type==='keyDown')void this.guidedDemo?.pauseProject(record.projectId,'用户操作了真实内容面，演示已暂停。').catch(this.onError);});
    wc.on('focus',()=>{if(record.role==='surface'){const root=this.windows.get(record.windowId);if(root&&!root.dead)root.wc.send('nozeli:workspace-control',{type:'surface-focus',viewId:record.viewId,projectId:record.projectId});}});
    wc.on('before-input-event',(event,input)=>{if(record.role!=='surface'||input.type!=='keyDown'||input.isComposing)return;const numbered=(input.control||input.meta)&&!input.alt&&!input.shift&&/^[1-9]$/.test(input.key),cycle=input.key==='F6'&&!input.control&&!input.meta&&!input.alt;if(!numbered&&!cycle)return;const root=this.windows.get(record.windowId);if(!root||root.dead||root.projectId!==record.projectId)return;event.preventDefault();root.wc.send('nozeli:workspace-control',{type:'group-focus',projectId:record.projectId,viewId:record.viewId,...(numbered?{index:Number(input.key)-1}:{direction:input.shift?-1:1})});});
    wc.on('before-input-event',(event,input)=>{if(record.role!=='surface'||record.dead||record.transferring||input.type!=='keyDown'||input.isComposing)return;const key=input.key.toLowerCase(),modified=(input.control||input.meta)&&!input.alt,quick=modified&&!input.shift&&key==='p',content=modified&&input.shift&&key==='f';if((!quick&&!content)||record.kind==='project-terminal')return;const root=this.windows.get(record.windowId);if(!root||root.dead||!record.projectId||root.projectId!==record.projectId)return;event.preventDefault();root.wc.focus();root.wc.send('nozeli:workspace-control',{type:content?'content-search':'quick-open',projectId:record.projectId,viewId:record.viewId});});
    // Project terminal owns its keyboard: shell history keeps Ctrl/Cmd+P, and
    // paste is the focused surface's native clipboard paste (no host-side
    // clipboard read; xterm receives the paste event).
    wc.on('before-input-event',(event,input)=>{
      if(record.role!=='surface'||record.kind!=='project-terminal'||record.dead||input.type!=='keyDown'||input.isComposing)return;
      const paste=input.key?.toLowerCase()==='v'&&!input.alt&&((input.control&&input.shift&&!input.meta)||(input.meta&&!input.control&&!input.shift));
      if(!paste)return;
      event.preventDefault();
      try{record.wc.paste();}catch{}
    });
    wc.setWindowOpenHandler?.(() => ({ action: 'deny' }));
    wc.on('will-navigate', (event, url) => { if (url !== (record.role==='demo-controls'?this.origin+'guided-demo-controls.html':this.origin)) event.preventDefault(); });
    wc.on('will-attach-webview', event => event.preventDefault());
    wc.on('did-start-navigation', (_event, _url, _inPlace, main) => {
      if (!main) return;
      this.tooltips?.closeScope(record);
      this.reviewDiscussions?.closeScope(record);
      this.isolatedPreview?.closeScope(record);
      if(record.kind==='web')this.onlineBrowser?.forceCloseScope(record);
      if(record.role==='demo-controls'&&record.ready)this.demoControls.reloading(record);
      record.generation++; record.ready = false; record.contentFailed = false; record.initError = null;
      if(record.role==='shell'){this.demoControls.record?.view.setVisible(false);this.demoControls.hintRecord?.view.setVisible(false);}
      record.boundsSequence=0;
      this.cancelDrags(record);
      if (['shell','detached'].includes(record.role)) for (const surface of this.projectRecords(record.projectId, record.windowId)) surface.view.setVisible(false);
      for (const [id, receipt] of this.receipts) if (receipt.record === record) { receipt.reject(fail('SURFACE_RELOADED')); this.receipts.delete(id); }
    });
    wc.on('render-process-gone', (_event, details) => {
      this.tooltips?.closeScope(record);
      if(record.role==='demo-controls'){this.demoControls.failed(record,Error('演示控制区进程已退出：'+details.reason));return;}
      if(record.role==='demo-hint'){this.demoControls.hintFailed(record,Error('演示提示进程已退出：'+details.reason));return;}
      if(record.role==='review-discussion'){this.reviewDiscussions?.closeRow(record.discussionRow);return;}
      if(record.kind==='web')this.onlineBrowser?.forceCloseScope(record);
      if(['shell','detached'].includes(record.role))for(const surface of this.projectRecords(record.projectId,record.windowId)){surface.view.setVisible(false);this.onlineBrowser?.refreshScope(surface);}
      record.ready = false; record.generation++; record.contentFailed = false; record.initError = null;
      this.cancelDrags(record);
      for (const [id, receipt] of this.receipts) if (receipt.record === record) { receipt.reject(fail('RENDERER_GONE')); this.receipts.delete(id); }
      this.recover?.(record, details);
    });
    wc.once('destroyed', () => {
      this.tooltips?.closeScope(record);
      this.reviewDiscussions?.closeScope(record);
      this.isolatedPreview?.closeScope(record);
      this.onlineBrowser?.forceCloseScope(record);
      record.dead = true; this.senders.delete(wc.id);
      for (const [id, receipt] of this.receipts) if (receipt.record === record) { receipt.reject(fail('SURFACE_DESTROYED')); this.receipts.delete(id); }
      this.cancelDrags(record);
    });
    return record;
  }
  registerShell(win) {
    this.shell = this.register(win.webContents, { role: 'shell', windowId: 'main', projectId: null, win });
    this.windows.set('main', this.shell);
    this.watchWindowGeometry(this.shell);
    return this.shell;
  }
  watchWindowGeometry(record){
    const notify=()=>{if(!record.dead)record.wc.send('nozeli:workspace-control',{type:'viewport-changed'});};
    for(const event of ['resize','resized','maximize','unmaximize','enter-full-screen','leave-full-screen','restore'])record.win.on(event,notify);
  }
  editFocusedText(action, wc) {
    if (!['copy','cut'].includes(action) || !wc || wc.isDestroyed()) return false;
    const record = this.senders.get(wc.id);
    const online = [...(this.onlineBrowser?.slots.values()??[])].find(slot => slot.view.webContents === wc);
    const preview = online ?? [...(this.isolatedPreview?.slots.values() ?? [])].find(slot => slot.view.webContents === wc);
    if (record ? record.dead || record.transferring || !['shell','detached','surface'].includes(record.role) : !preview || preview.scope.dead || preview.scope.transferring || preview.closed || (online && !online.view.getVisible())) return false;
    // Target the actual focused WebContents, not BaseWindow's chrome shim or
    // the last active document. Chromium dispatches the focused frame's copy/
    // cut event, retaining editor serialization, read-only and undo behavior.
    wc[action]();
    return true;
  }
  allowClipboardWrite(wc, permission, details) {
    if (permission !== 'clipboard-sanitized-write' || !wc || wc.isDestroyed()) return false;
    const record = this.senders.get(wc.id);
    // Only our registered application main document can use navigator writes.
    // Vendor iframes use the trusted parent bridge; reports never gain access.
    const ownedReview=record?.role==='review-discussion'&&record.discussionRow?.record===record&&this.reviewDiscussions?.owns(record.discussionRow);
    return !!record && !record.dead && !record.transferring && (['shell','detached','surface'].includes(record.role)||ownedReview)
      && wc.mainFrame.url === this.origin && details?.isMainFrame === true && details.requestingUrl === this.origin;
  }
  documentSourceOf(record){ return record.documentSource === undefined ? undefined : record.documentSource; }
  payloadSource(payload){
    try{ return validateDocumentSource(payload?.documentSource); }
    catch(error){ throw fail('INVALID_DOCUMENT_SOURCE', error.message); }
  }
  requireSameSource(record, payload){
    if(!sameDocumentSource(this.payloadSource(payload), record.documentSource)) throw fail('EDIT_LEASE_DENIED','写入只能作用于本内容面的文档来源。');
  }
  async taskSource(projectId,taskScope){
    const source=await this.managedAgents.projectionSource(projectId),scope=source.index.scope(taskScope);
    if(!scope)throw fail('TIMELINE_SCOPE');
    return {...source,scope};
  }
  // Locate validation is a pure scope read shared by the split opener and the
  // inline process disclosure; it never creates views or changes layout.
  taskLocateCursor(index,scope,messageId){
    if(typeof messageId!=='string'||!messageId||messageId.length>512)throw fail('TIMELINE_SCOPE');
    const row=index.ordered().find(row=>row.id===messageId);
    if(!row||row.delta||!scope.matches(row.native??row.legacy)||!Number.isSafeInteger(row.sequence+1))throw fail('TIMELINE_SCOPE');
    const cursor='scope:'+scope.key+':before:'+(row.sequence+1);
    if(!index.select(cursor,1,scope).some(entry=>entry.id===messageId))throw fail('TIMELINE_SCOPE');
    return {messageId,cursor};
  }
  async openTaskProcess(record,taskScope,messageId,mode='process'){
    const projectId=record.projectId,generation=record.generation;
    const assertSender=()=>{if(record.dead||record.projectId!==projectId||record.generation!==generation)throw fail('PROJECT_SCOPE_DENIED');};
    const {index,scope}=await this.taskSource(projectId,taskScope);
    const taskLocate=messageId===undefined?null:{requestId:randomUUID(),...this.taskLocateCursor(index,scope,messageId)};
    assertSender();
    const layout=await this.layout(projectId),root=this.windows.get(record.windowId)??this.shell;
    if(!root||root.dead||root.projectId!==projectId)throw fail('MAIN_WINDOW_UNAVAILABLE');
    const result=await this.command(root,{projectId,expectedRevision:layout.revision,requestKey:randomUUID(),command:{type:'openTask',scope:taskScope,mode}},{taskOpen:true});assertSender();
    const descriptor=Object.values(result.layout.views).find(view=>view.kind==='task-process'&&view.resourceId===taskResourceId(projectId,taskScope)&&!view.sourceViewId);
    // Location is transient delivery, not durable reading mode. Bootstrap is a
    // pure read: retransmissions keep requestId for renderer deduplication;
    // explicit mode navigation clears the pending request, cold restore has none.
    this.taskLocations??=new Map();
    if(taskLocate)this.taskLocations.set(descriptor.id,taskLocate);else this.taskLocations.delete(descriptor.id);
    const owner=this.surfaces.get(descriptor.id);
    if(owner){if(owner.ready)owner.wc.send('nozeli:workspace-control',{type:'host',...this.bootstrap(owner)});owner.win.show();owner.win.focus();if(owner.ready)owner.wc.focus();}
    return {routed:true,viewId:descriptor.id,locationSupported:true,...(taskLocate?{taskLocate}:{})};
  }
  async authorizeTaskExport(record,p){
    if(p.projectId!==record.projectId)throw fail('PROJECT_SCOPE_DENIED');
    const descriptor=this.layouts.get(record.projectId)?.views[record.viewId];
    if(!descriptor?.viewState?.taskScope)throw fail('TIMELINE_SCOPE');
    const {index,scope}=await this.taskSource(record.projectId,descriptor.viewState.taskScope),entry=index.records().find(row=>row.id===p.id);
    if(!entry||!scope.matches(entry))throw fail('TIMELINE_SCOPE');
    if(p.version!==entry.objectId)throw fail('TIMELINE_VERSION');
  }
  async taskManagedRead(record,op,p){
    if(p.projectId!==record.projectId)throw fail('PROJECT_SCOPE_DENIED');
    const descriptor=this.layouts.get(record.projectId)?.views[record.viewId],taskScope=descriptor?.viewState?.taskScope;
    if(!taskScope||!taskReads.has(op))throw fail('IPC_DENIED');
    const {state,index,scope}=await this.taskSource(record.projectId,taskScope),matches=scope.matches;
    if(op==='managed.status')return {enabled:true,ready:false,state:{works:(state.works??[]).filter(row=>row.id===taskScope.workId),jobs:(state.jobs??[]).filter(row=>matches({jobId:row.id})),receipts:(state.receipts??[]).filter(matches),messages:[],todos:[]}};
    if(op==='managed.timeline.page'){
      if(p.workId!==taskScope.workId||p.sourceJobId!==taskScope.sourceJobId)throw fail('TIMELINE_SCOPE');
    }else if(op==='managed.timeline.read'){
      const row=index.ordered().find(row=>row.id===p.id);
      if(!row||!matches(row.native??row.legacy??row.delta))throw fail('TIMELINE_SCOPE');
    }else{
      const receipt=(state.receipts??[]).find(row=>op.startsWith('managed.changes.')?row.changeSetId===p.changeSetId:row.objectId===p.objectId);
      if(!receipt||!matches(receipt))throw fail('TIMELINE_SCOPE');
    }
    return this.managedAgents.invoke(op,p);
  }
  async taskMaterial(record,p){
    if(p.projectId!==record.projectId)throw fail('PROJECT_SCOPE_DENIED');
    const projectId=record.projectId,generation=record.generation;
    const {state,scope}=await this.taskSource(projectId,this.layouts.get(projectId)?.views[record.viewId]?.viewState?.taskScope);
    const assertSender=()=>{if(record.dead||record.projectId!==projectId||record.generation!==generation)throw fail('PROJECT_SCOPE_DENIED');};assertSender();
    const root=this.windows.get(record.windowId)??this.shell;
    if(!root||root.dead||root.projectId!==record.projectId)throw fail('NO_ROOT');
    if(p.type==='report'){
      if(p.report?.kind!=='diff'||p.report.target?.projectId!==record.projectId||Object.keys(p).some(key=>!['type','projectId','report'].includes(key)))throw fail('IPC_DENIED');
      const target=p.report.target;
      if(Object.keys(target).some(key=>!['projectId','changeSetId','fileId'].includes(key)))throw fail('IPC_DENIED');
      await this.taskManagedRead(record,'managed.changes.read',target);
      assertSender();if(root.dead||root.projectId!==projectId)throw fail('PROJECT_SCOPE_DENIED');
      root.wc.send('nozeli:workspace-control',{type:'report',projectId:record.projectId,report:{kind:'diff',target:{projectId:record.projectId,changeSetId:target.changeSetId,fileId:target.fileId}}});return {routed:true};
    }
    const source=this.payloadSource(p),receipt=(state.receipts??[]).find(row=>row.objectId===source.objectId&&row.workId===source.workId);
    if(Object.keys(p).some(key=>!['type','projectId','relPath','documentSource'].includes(key))||isProjectDocumentSource(source)||!receipt||!scope.matches(receipt)||typeof p.relPath!=='string'||!p.relPath||/[\\\x00-\x1f]/.test(p.relPath)||p.relPath.startsWith('/')||p.relPath.split('/').some(part=>!part||part==='.'||part==='..'))throw fail('TIMELINE_SCOPE');
    let offset=0,found=false;
    do{const page=await this.taskManagedRead(record,'managed.changes.list',{projectId:record.projectId,changeSetId:receipt.changeSetId,offset,limit:100});found=page.files.some(file=>file.path===p.relPath||file.oldPath===p.relPath);if(found||page.nextOffset===null)break;offset=page.nextOffset;}while(true);
    if(!found)throw fail('TIMELINE_SCOPE');
    assertSender();if(root.dead||root.projectId!==projectId)throw fail('PROJECT_SCOPE_DENIED');
    const layout=await this.layout(record.projectId);
    assertSender();if(root.dead||root.projectId!==projectId)throw fail('PROJECT_SCOPE_DENIED');
    return this.command(root,{projectId:record.projectId,expectedRevision:layout.revision,requestKey:randomUUID(),command:{type:'open',view:{kind:'document',relPath:p.relPath,documentSource:source,readOnly:true}}});
  }
  async resolvePayload(record,op,payload){
    if(record.role==='surface'&&record.kind!=='conversation'&&op==='managed.model.set')return this.resolveTagModelSwitch(record,payload);
    if(record.role!=='surface'||!['annotation.remove','annotation.update'].includes(op))return payload;
    if(payload.projectId!==record.projectId)throw fail('PROJECT_SCOPE_DENIED');
    const store=await this.host.tagStore(record.projectId,record.documentSource),sidecar=(await store.all()).find(file=>file.tags.some(tag=>tag.id===payload.annotationId));
    if(!sidecar)throw fail('NOT_FOUND','Annotation was not found.');
    const relPath=sidecar.file.relPath;
    if(relPath!==record.relPath||payload.relPath!==undefined&&payload.relPath!==relPath)throw fail('EDIT_LEASE_DENIED');
    if(!sameDocumentSource(this.payloadSource(payload),record.documentSource))throw fail('EDIT_LEASE_DENIED');
    return {...payload,relPath,documentSource:record.documentSource===undefined?undefined:structuredClone(record.documentSource)};
  }
  // A content surface may switch the FRONTDESK model only on behalf of an
  // existing discussion tag on the document it displays. The tag is verified on
  // every attempt (nothing is stored), its id is removed from the payload, and
  // the proof is host-only. Reading state and options stays read-only.
  async resolveTagModelSwitch(record,payload){
    if(payload?.projectId!==record.projectId)throw fail('PROJECT_SCOPE_DENIED');
    const {annotationId,...rest}=payload??{};
    // The renderer treats every tag on a review document as read-only; the host
    // holds the same line however the view was opened or leased.
    const source=record.documentSource;
    if(record.readOnly===true||(source!==undefined&&source?.type!=='project')||payload?.target!=='frontdesk'||typeof annotationId!=='string'||!annotationId)throw fail('CONVERSATION_OWNER_REQUIRED','只有当前可编辑项目文档上的讨论标签可以切换前台模型。');
    const store=await this.host.tagStore(record.projectId,record.documentSource);
    const sidecar=(await store.all()).find(file=>file.tags.some(tag=>tag.id===annotationId)),tag=sidecar?.tags.find(item=>item.id===annotationId);
    if(!tag||sidecar.file.relPath!==record.relPath||tag.projection?.kind!=='discuss'||tag.projection?.removed===true)throw fail('CONVERSATION_OWNER_REQUIRED','该讨论标签已不在当前文档上，未切换模型。');
    return Object.defineProperty({...rest},TAG_MODEL_ADMITTED,{value:true});
  }
  authorize(event, op, payload = {}) {
    const r = this.senders.get(event.sender?.id), frame = event.senderFrame;
    const expected=r?.role==='demo-controls'?this.origin+'guided-demo-controls.html':r?.role==='demo-hint'?this.origin+'guided-demo-hint.html':this.origin;
    if (!r || r.dead || !frame || frame.parent != null || frame !== event.sender.mainFrame || frame.url !== expected) throw fail('IPC_DENIED');
    if (typeof op !== 'string') throw fail('UNKNOWN_OP');
    if(r.role==='demo-controls'){if(!this.demoControls.owns(r)||!this.demoControls.allowed(op))throw fail('IPC_DENIED');return r;}
    if(r.role==='demo-hint'){if(!this.demoControls.hintOwns(r)||!this.demoControls.hintAllowed(op))throw fail('IPC_DENIED');return r;}
    if(r.role==='review-discussion')return this.reviewDiscussions.authorize(r,op,payload);
    if(op.startsWith('managed.work.chat.')&&(r.role!=='shell'||payload.projectId!==r.projectId))throw fail('IPC_DENIED');
    if(['managed.chat.recover','managed.chat.clarification'].includes(op)){
      const conversation=r.role==='surface'&&r.kind==='conversation';
      if((r.role!=='shell'&&!conversation)||!r.projectId||payload.projectId!==r.projectId)throw fail('IPC_DENIED');
      if(this.lifecycle.has(r.projectId))throw fail('PROJECT_LIFECYCLE_ACTIVE');
    }
    if(this.lifecycle.has(r.projectId)&&['managed.work.chat.send','managed.work.chat.retract','managed.work.chat.dispatch','managed.chat.retract','managed.chat.dispatch'].includes(op))throw fail('PROJECT_LIFECYCLE_ACTIVE');
    if(op==='workspace.tooltip.show'||op==='workspace.tooltip.hide'){this.tooltips.authorize(r);return r;}
    if (payload.projectId && payload.projectId !== r.projectId && !(r.role === 'shell' && (['demo.state','demo.exit','managed.status','managed.attention.ack','managed.fault.status','managed.work.control.status','managed.work.control','workspace.project','workspace.closeProject','workspace.recovery.detail','workspace.recovery.export','workspace.recovery.object','workspace.recovery.settle','workspace.recovery.tree.preview','workspace.recovery.tree.settle','project.open','project.remove','project.retry','project.lifecycle.preview','project.lifecycle.reconcile'].includes(op)||op==='demo.transition'&&payload.action==='stop'))) throw fail('PROJECT_SCOPE_DENIED');
    if(r.role==='surface'&&r.kind==='task-process'){
      if(!taskReads.has(op)&&!taskWorkspaceOps.has(op))throw fail('IPC_DENIED');
      if(op==='workspace.command'&&(payload.command?.type!=='restoreViewState'||payload.command.viewId!==r.viewId))throw fail('IPC_DENIED');
      if(op==='workspace.command'&&taskResourceId(r.projectId,payload.command.viewState?.taskScope)!==this.layouts.get(r.projectId)?.views[r.viewId]?.resourceId)throw fail('TIMELINE_SCOPE');
      if(op==='workspace.control'&&!['task-workspace','pane-pointer','window-control','open-file','report'].includes(payload.type))throw fail('IPC_DENIED');
      if(op.startsWith('workspace.displayView.')&&(payload.projectId!==r.projectId||payload.key?.surfaceId!==r.viewId||payload.key?.ownerKind!=='task-process'||payload.key?.ownerId!==this.layouts.get(r.projectId)?.views[r.viewId]?.resourceId))throw fail('IPC_DENIED');
    }
    if(op.startsWith('demo.')){if(op==='demo.result'){if(!['surface','shell','detached'].includes(r.role))throw fail('IPC_DENIED');}else if(!['demo.state','demo.send','demo.interrupt'].includes(op)&&r.role!=='shell')throw fail('IPC_DENIED');return r;}
    if(r.role==='surface'&&r.kind==='terminal'&&op.startsWith('managed.')&&(op!=='managed.terminal.screen'||payload.target!==this.layouts.get(r.projectId)?.views[r.viewId]?.viewState?.workId))throw fail('IPC_DENIED');
    if(op.startsWith('project-terminal.')){
      // Rail-only registration; every runtime op belongs to the exact
      // project-terminal surface. Web/report/other views never reach a shell.
      if(op==='project-terminal.open'){if(r.role!=='shell')throw fail('IPC_DENIED');return r;}
      if(r.role!=='surface'||r.kind!=='project-terminal'||!['project-terminal.attach','project-terminal.read','project-terminal.write','project-terminal.resize','project-terminal.stop'].includes(op))throw fail('IPC_DENIED');
      if(this.lifecycle.has(r.projectId)&&!['project-terminal.read','project-terminal.stop'].includes(op))throw fail('PROJECT_LIFECYCLE_ACTIVE','项目正在保留并关闭，请等待操作结果。');
      return r;
    }
    if(r.role==='surface'&&r.kind==='web'&&op.startsWith('web.'))return r;
    if (op === 'managed.review.discussion.read' || op === 'managed.review.discussion.send') {
      const boundWork = this.layouts.get(r.projectId)?.views[r.viewId]?.viewState?.report?.workId;
      // A new publication can replace the displayed object before an accepted
      // send's reply arrives. Its exact receipt may still be read/replayed in
      // the same Work; the controller refuses fresh stale publication inputs.
      const ownsWork = typeof boundWork === 'string' && boundWork && boundWork === payload.workId;
      const canReadHistory = op === 'managed.review.discussion.read' && r.kind === 'history';
      if (r.role !== 'shell' && !(r.role === 'surface' && (r.kind === 'report'||canReadHistory) && (ownsWork || this.reviewReportOwns(r, payload.objectId)))) throw fail('REVIEW_SCOPE_DENIED', '讨论只能从所属任务报告进入；历史只读，不发送给AI。');
    }
    if (this.lifecycle.has(r.projectId) && !this.lifecycleFlushOwner(r,payload.flushRequestId,op,payload) && (writes.has(op) || op === 'managed.send' || ['managed.session.command','managed.attention.respond','managed.attention.draft.write','managed.review.save','managed.review.instruction.save','managed.review.continue','managed.review.accept','managed.review.discussion.send','workspace.review.decide','workspace.review.prepareDiscard','workspace.review.discard'].includes(op) || op === 'workspace.project' || op === 'workspace.command'&&payload.command?.type!=='restoreViewState')) throw fail('PROJECT_LIFECYCLE_ACTIVE', '项目正在保留并关闭，请等待操作结果。');
    if(op==='report.copySource'&&!(r.role==='shell'||r.role==='surface'&&['report','history'].includes(r.kind)))throw fail('IPC_DENIED');
    if(op.startsWith('isolated-preview.')&&r.role==='surface'&&(!['report','document','history'].includes(r.kind)||r.kind==='history'&&['isolated-preview.open','isolated-preview.update'].includes(op)&&payload.profile!=='staticReport'))throw fail('IPC_DENIED');
    if (op === 'tree.path' && r.role !== 'shell') {
      // Document menus live in their own WebContents, not in the shell.
      // Do not grant them the file tree's project-wide path capability.
      if (r.role !== 'surface' || r.kind !== 'document' || !isProjectDocumentSource(r.documentSource) ||
          !r.relPath || payload.projectId !== r.projectId || payload.relPath !== r.relPath ||
          !['openExternal', 'reveal', 'relativePath'].includes(payload.action)) throw fail('IPC_DENIED');
      return r;
    }
    if (r.role==='surface'&&r.kind==='conversation'&&r.conversationTarget==='frontdesk'&&payload.projectId===r.projectId&&['store.memory.available','store.memory.sources','store.memory.prepare'].includes(op)) return r;
    if (r.role !== 'shell' && !op.startsWith('workspace.') && !op.startsWith('isolated-preview.') && !surfaceOps.test(op)) throw fail('IPC_DENIED');
    // Ordinary chat from a user-facing scope addresses frontdesk only. The
    // shell stays the internal provider-control channel (host-scripted
    // continuation/restart of Workers); Worker execution behind the backend
    // controller (explicit managed.task submits, workspace.review.decide) is
    // never reachable via managed.send from a conversation surface.
    if (r.role !== 'shell' && op === 'managed.send' && payload.target !== undefined && payload.target !== 'frontdesk') throw fail('CONVERSATION_TARGET_REJECTED','主对话只发送给前台；后台执行请使用明确的任务提交或审校决定入口。');
    if (r.role === 'detached' && !op.startsWith('workspace.') && !['project.open','project.list','project.children','project.search','config.status','settings.appearance.read','session.flushed','session.requestClose','session.quitChoice','state.read','view.authorship','managed.status','managed.timeline.request','managed.timeline.read'].includes(op) && !(op==='managed.send'&&payload.target==='frontdesk'&&r.drawingConversationProject===r.projectId)) throw fail('IPC_DENIED');
    if (writes.has(op) && !isProjectDocumentSource(this.payloadSource(payload)) && !(r.role === 'surface' && sameDocumentSource(this.payloadSource(payload), r.documentSource))) throw fail('EDIT_LEASE_DENIED','审校文档写入只能来自持有该文档来源的内容面。');
    if (r.role === 'surface' && (writes.has(op) || op === 'ppt.export' || op === 'ppt.draft' && payload.model !== undefined)) {
      const lease = this.leases.get(this.resource(r.projectId, r.relPath, r.documentSource));
      if (!lease || lease.viewId !== r.viewId || payload.relPath !== r.relPath || lease.generation !== r.generation) throw fail('EDIT_LEASE_DENIED');
      if (writes.has(op)) this.requireSameSource(r, payload);
    }
    if (writes.has(op) && r.role !== 'surface' && typeof payload.relPath === 'string' && payload.relPath && this.leases.has(this.resource(r.projectId,payload.relPath,this.payloadSource(payload)))) throw fail('EDIT_LEASE_DENIED');
    const mutatesDocument=writes.has(op)||op==='ppt.export'||op==='ppt.draft'&&payload.model!==undefined;
    if(r.role==='surface'&&r.kind==='document'&&isProjectDocumentSource(r.documentSource)&&r.treeRecoveryLoaded===false&&mutatesDocument)throw fail('TRANSFER_HELD');
    if ((r.held||recoveryHeld(r)||r.syncHolds?.size) && mutatesDocument) throw fail('TRANSFER_HELD');
    if (r.held && op.startsWith('managed.') && !['managed.collaboration.status','managed.model.options','managed.status','managed.session.options','managed.history.list','managed.history.read','managed.artifact.read','managed.artifact.list','managed.timeline.page','managed.timeline.read','managed.disposition','managed.review.read'].includes(op)) throw fail('TRANSFER_HELD');
    if (r.role === 'surface' && op === 'managed.draft' && r.kind !== 'conversation') throw fail('CONVERSATION_OWNER_REQUIRED');
    if(op==='managed.frontdesk.context.clear'&&r.role!=='shell'&&!(r.role==='surface'&&r.kind==='conversation'&&payload.projectId===r.projectId))throw fail('CONVERSATION_OWNER_REQUIRED');
    // Switching a model belongs to the main conversation, or to a content
    // surface acting for an existing discussion tag that resolvePayload has
    // just verified (the symbol-keyed proof cannot arrive over IPC). Frontdesk
    // only: no other Agent target, no conversation command, no other project.
    const viaTag=r.role==='surface'&&payload[TAG_MODEL_ADMITTED]===true&&payload.target==='frontdesk'&&payload.projectId===r.projectId;
    if(op==='managed.model.set'&&r.role!=='shell'&&!(r.role==='surface'&&r.kind==='conversation'&&payload.projectId===r.projectId)&&!viaTag)throw fail('CONVERSATION_OWNER_REQUIRED');
    if(op==='managed.session.command'&&r.role!=='shell'&&!(r.role==='surface'&&r.kind==='conversation'&&payload.projectId===r.projectId))throw fail('CONVERSATION_OWNER_REQUIRED');
    if (r.role !== 'shell' && op === 'managed.enable') throw fail('IPC_DENIED');
    return r;
  }
  // Canonical per-document resource key. `document:relPath` (project) is
  // legacy-stable; review sources add the publication identity, so leases,
  // buffers, mirrors and snapshots of same-path documents never collide.
  resource(projectId, relPath, source) { return `${projectId}\0${documentResourceId(projectId, source, relPath)}`; }
  // Only document surfaces have a document identity key; conversation/report/
  // history surfaces must never reach documentResourceId with an undefined path.
  resourceOfRecord(record) { return record.kind === 'document' && typeof record.relPath === 'string' && record.relPath ? this.resource(record.projectId, record.relPath, record.documentSource) : null; }
  async layout(projectId) {
    if (!projectId || typeof projectId !== 'string') throw fail('INVALID_PROJECT');
    await this.host.requireRegisteredProject(projectId);
    if (this.layouts.has(projectId)) return this.layouts.get(projectId);
    const saved = await this.host.storage.getLocal(projectId, 'workspace:layout');
    const value = saved ? singleContentLayout(saved) : createLayout(projectId);
    if (value.projectId !== projectId) throw fail('INVALID_LAYOUT');
    this.layouts.set(projectId, value); return value;
  }
  async persist(layout) {
    await this.host.requireRegisteredProject(layout.projectId);
    validateLayout(layout);
    await this.host.storage.putLocal(layout.projectId, 'workspace:layout', layout);
  }
  serial(projectId, work) {
    const next = (this.queues.get(projectId) || Promise.resolve()).catch(() => {}).then(work);
    this.queues.set(projectId, next); return next.finally(() => { if (this.queues.get(projectId) === next) this.queues.delete(projectId); });
  }
  bootstrap(r) {
    if(r.role==='demo-controls')return this.demoControls.state();
    if(r.role==='demo-hint')return this.demoControls.hintState();
    if(r.role==='review-discussion')return this.reviewDiscussions.bootstrap(r);
    const descriptor=this.layouts.get(r.projectId)?.views[r.viewId];
    if (r.role === 'surface' && r.relPath && !descriptor?.readOnly) {
      const key = this.resource(r.projectId, r.relPath, r.documentSource), lease = this.leases.get(key);
      if (!lease || lease.viewId === r.viewId && lease.generation !== r.generation) this.leases.set(key, { resourceId: key, viewId: r.viewId, windowId: r.windowId, generation: r.generation, epoch: ++this.epoch });
      r.readOnly = this.leases.get(key)?.viewId !== r.viewId;
    }else if(descriptor?.readOnly)r.readOnly=true;
    let viewState=this.layouts.get(r.projectId)?.views[r.viewId]?.viewState;
    if(r.kind==='task-process'){
      viewState={...viewState};delete viewState.taskLocate;
      const taskLocate=this.taskLocations?.get(r.viewId);
      if(taskLocate)viewState.taskLocate=taskLocate;
    }
    const retained=r.treeColdCapsule?.recovery,retainedView=r.treeColdCapsule?{...r.treeColdCapsule.viewState,...retained?.viewState,...viewState,...(retained?.workspace?{workspace:retained.workspace}:{}),...(retained?.composerMaterials?{composerMaterials:retained.composerMaterials}:{})}:viewState;
    return { ...(r.kind==='task-process'?{workspace:r.taskWorkspace??{}}:{}), role: r.role, projectId: r.projectId, viewId: r.viewId, kind: r.kind, relPath: r.relPath, ...(r.kind==='web'?{url:descriptor?.url,title:descriptor?.title}:{}), ...(r.documentSource !== undefined ? { documentSource: structuredClone(r.documentSource) } : {}), resourceId: descriptor?.resourceId ?? null, documentKey: r.role === 'surface' && r.kind === 'document' ? this.resourceOfRecord(r) : null, windowId: r.windowId, generation: r.generation, readOnly: !!r.readOnly, recoveryHeld:recoveryHeld(r), treeRecovery:this.treeRecovery.current(r), draftOnly:viewState?.draftOnly===true, viewState:retainedView, lease: r.relPath ? this.leases.get(this.resource(r.projectId, r.relPath, r.documentSource)) : null, contentFailed: !!r.contentFailed, initError: r.initError ?? null };
  }
  async readDocument(record,payload) {
    if(record.role!=='surface'||record.kind!=='document'||payload.projectId!==record.projectId||payload.relPath!==record.relPath||!sameDocumentSource(this.payloadSource(payload),record.documentSource))throw fail('PROJECT_SCOPE_DENIED');
    await this.treeRecovery.journal.ensure(record);
    const retained=await this.treeRecovery.journal.read(record);
    if(retained)return retained;
    // An existing protected owner remains the source for its reading mirror,
    // even when an unrelated file now occupies the original pathname.
    if(record.readOnly){
      const owner=[...this.surfaces.values()].find(other=>other!==record&&!other.dead&&!other.readOnly&&this.resourceOfRecord(other)===this.resourceOfRecord(record));
      if(owner){await this.treeRecovery.journal.ensure(owner);const original=await this.treeRecovery.journal.read(owner);if(original)return original;}
    }
    return this.host.readFile(record.projectId,record.relPath,record.documentSource);
  }
  flush(records) {
    const selected=new Set(records);
    for(const owner of records)for(const row of this.reviewDiscussions?.workRowsForOwner(owner)??[])selected.add(row.record);
    return Promise.all([...selected].filter(r=>!r.dead&&!['demo-controls','demo-hint'].includes(r.role)&&!(r.discussionRow?.workMode&&!this.reviewDiscussions?.owns(r.discussionRow))).map(r=>this.flushOne(r))).then(async results=>{await this.host.settled();return results;});
  }
  async flushOne(record, channel = 'nozeli:flush', detail = {}) {
    // A terminally failed surface never becomes business-ready, yet it still owns
    // whatever it loaded: skip the readiness wait, never skip the retention flush.
    if(!record.ready&&record.role==='surface'&&!record.dead&&!record.contentFailed){await new Promise((resolve,reject)=>{const generation=record.generation,timer=setTimeout(()=>{for(const event of ['nozeli-content-ready','nozeli-init-settled'])record.wc.removeListener(event,settled);reject(fail('SURFACE_NOT_READY'));},10000);const settled=()=>{clearTimeout(timer);for(const event of ['nozeli-content-ready','nozeli-init-settled'])record.wc.removeListener(event,settled);record.dead||record.generation!==generation?reject(fail('SURFACE_CHANGED')):resolve();};record.wc.once('nozeli-content-ready',settled);record.wc.once('nozeli-init-settled',settled);});}
    if (!record.ready && !(channel === 'nozeli:flush' && record.role === 'surface' && record.contentFailed && !record.dead)) throw fail('SURFACE_NOT_READY');
    if(record.role!=='review-discussion'){const discussion=this.reviewDiscussions?.rowForOwner(record);if(discussion)await this.flushOne(discussion.record);}
    const requestId = randomUUID(), generation = record.generation;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.receipts.delete(requestId); reject(Object.assign(fail('FLUSH_TIMEOUT'),{requestId})); }, 10000);
      const lifecycleHold=this.host.storage.lifecycleHolds.get(record.projectId)??(this.lifecycle.get(record.projectId)??null);
      this.receipts.set(requestId, { record, generation, lifecycleHold, hold:channel==='nozeli:document-sync'&&detail.hold, resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer);error.requestId=requestId; reject(error); } });
      try {
        // Review-decision barrier flushes identify themselves so the renderer
        // persists candidate buffers and report opinions before the token
        // recompute; ordinary flushes keep the legacy bare requestId payload.
        const payload=channel!=='nozeli:flush'?{...detail,requestId}:detail.reviewBarrier===true
          ?{requestId,reviewBarrier:true,projectId:record.projectId,workId:detail.workId,objectId:detail.objectId}
          :detail.purpose==='project-switch'?{requestId,purpose:'project-switch'}:requestId;
        record.wc.send(channel,payload);
      }
      catch (error) { this.receipts.get(requestId)?.reject(error); this.receipts.delete(requestId); }
    });
  }
  lifecycleFlushOwner(record,requestId,op,payload={}){
    // Only the ops a pending lifecycle flush itself persists are admitted,
    // and only for the record that owns the open receipt under the current
    // hold — never a blanket lifecycle exemption.
    if(op==='workspace.command'){
      if(payload.projectId!==record.projectId||record.role!=='surface'||payload.command?.type!=='restoreViewState'||payload.command.viewId!==record.viewId)return null;
    }else if(op==='workspace.settings'){
      if(payload.projectId!==record.projectId||record.role!=='surface')return null;
    }else if(op==='state.write'){
      if(payload.projectId!==record.projectId||record.role!=='shell')return null;
    }else if(op==='managed.draft'){
      if(payload.projectId!==record.projectId||record.kind!=='conversation'||payload.target!=='frontdesk')return null;
    }else if(op==='workspace.reviewDiscussion.flush'){
      if(record.role!=='surface'||!['report','history'].includes(record.kind)||payload.projectId!==record.projectId)return null;
    }else if(!['workspace.displayView.write','workspace.recovery','file.draft','file.save','file.retain','managed.review.instruction.save','managed.review.save','workspace.reviewDiscussion.readingState.write'].includes(op))return null;
    const receipt=this.receipts.get(requestId);
    if(!receipt||receipt.record!==record||receipt.generation!==record.generation||record.dead||!receipt.lifecycleHold||this.host.storage.lifecycleHolds.get(record.projectId)!==receipt.lifecycleHold&&this.lifecycle.get(record.projectId)!==receipt.lifecycleHold)return null;
    return receipt.lifecycleHold;
  }

  // Host-verified export source: the exact bytes the host stands behind for
  // one document right now — the live published buffer (digest recomputed by
  // the host, never the renderer's claim) or, without one, the ordinary host
  // read chain (review adapter for review sources; project disk only for
  // project sources). Read-only; no writes anywhere.
  async documentExportRead(scope, payload = {}) {
    const source = this.payloadSource(payload);
    if (payload.projectId !== scope.projectId) throw fail('PROJECT_SCOPE_DENIED');
    if (scope.role === 'surface' && (payload.relPath !== scope.relPath || !sameDocumentSource(source, scope.documentSource))) throw fail('PROJECT_SCOPE_DENIED');
    const relPath = typeof payload.relPath === 'string' && payload.relPath ? payload.relPath : scope.relPath;
    if (!relPath) throw fail('INVALID_COMMAND');
    const buffer = this.buffers.get(this.resource(scope.projectId, relPath, source));
    if (buffer && typeof buffer.text === 'string') {
      const bytes = Buffer.from(buffer.text, 'utf8');
      const digest = createHash('sha256').update(bytes).digest('hex');
      return {
        relPath, documentSource: source, origin: 'buffer', text: buffer.text, bytes: null,
        digest, materialDigest: digest, byteLength: bytes.length,
        dirty: buffer.dirty === true, revision: buffer.revision,
      };
    }
    const file = scope.role==='surface'&&scope.kind==='document'?await this.readDocument(scope,{projectId:scope.projectId,relPath,documentSource:source}):await this.host.readFile(scope.projectId, relPath, source);
    if(file.treeRecoverySheetSnapshot)throw fail('SHEET_SNAPSHOT_EXPORT_REQUIRED','保留的表格包含完整编辑快照，请在本机恢复中导出完整表格编辑快照；未导出不完整的 XLSX。');
    const candidateDigest=file.treeRecoveryCandidateDigest;
    return {
      relPath, documentSource: source,
      origin: file.treeRecoveryRetained ? (candidateDigest?'retained-edit':'retained-source') : source.type === 'project' ? 'project-disk' : (file.review?.origin ?? 'review'),
      text: file.text ?? null,
      bytes: file.bytes ? Buffer.from(file.bytes).toString('base64') : null,
      digest: candidateDigest ?? file.digest ?? null, materialDigest: candidateDigest ?? file.materialDigest ?? null,
      byteLength: file.bytes?.byteLength ?? file.byteLength ?? 0,
      dirty: Boolean(candidateDigest),
      ...(file.treeRecoveryRetained?{sourceDigest:file.digest}:{}),
      ...(source.type !== 'project' ? { draftRevision: file.review?.draftRevision ?? 0, reviewVersion: file.review?.reviewVersion ?? null, readOnly: file.readOnly === true } : {}),
    };
  }
  assertRecoveryAdmission(record,op,payload){
    if(op==='workspace.recovery'&&this.host.storage.lifecycleHolds.has(record.projectId)&&!this.lifecycleFlushOwner(record,payload?.flushRequestId,op,payload))throw fail('PROJECT_LIFECYCLE_ACTIVE','项目停稳期间仅接受当前保存回执的恢复内容。');
  }
  acknowledge(record, payload, result = payload) {
    const p = this.receipts.get(payload?.requestId);
    if (!p || p.record !== record || p.generation !== record.generation) return { accepted: false };
    this.receipts.delete(payload.requestId);
    if (result?.ok && !result?.composing) {if(p.hold)(record.syncHolds??=new Set()).add(payload.requestId);p.resolve({...result,requestId:payload.requestId});}else p.reject(fail(result?.composing ? 'COMPOSITION_ACTIVE' : result?.error?.code || 'FLUSH_FAILED', result?.error?.message));
    return { accepted: true };
  }
  async syncDocument({ projectId, relPath, documentSource, hold, captureBuffer = false }) {
    const owner = [...this.surfaces.values()].find(r => r.projectId === projectId && r.relPath === relPath && sameDocumentSource(documentSource, r.documentSource) && this.leases.get(this.resource(projectId, relPath, r.documentSource))?.viewId === r.viewId);
    if (!owner) return () => {};
    let requestId;
    const release=()=>{if(requestId){owner.syncHolds?.delete(requestId);if(!owner.dead)owner.wc.send('nozeli:document-release',requestId);}};
    try{const result=await this.flushOne(owner,'nozeli:document-sync',{projectId,relPath,hold,captureBuffer});requestId=result.requestId;return release;}
    catch(error){requestId=error.requestId;release();throw error;}
  }

  reviewBarrierActive(projectId, source) {
    return source?.type === 'review' && [...this.reviewBarriers].some(barrier => barrier.projectId === projectId && barrier.workId === source.workId && barrier.objectId === source.objectId);
  }
  reviewReportOwns(record, objectId) {
    const view = this.layouts.get(record.projectId)?.views[record.viewId];
    return view?.resourceId === objectId || view?.viewState?.report?.objectId === objectId;
  }
  // Cross-document decision barrier: freeze every writer, mirror-holder and
  // report owner of this publication (plus project-source writers on the
  // reviewed paths), flush them durably, then run the token-checked decision
  // while their writes stay denied. Holds are always released, success or not.
  async runReviewBarrier(projectId, { workId, objectId, paths = [] }, run) {
    return this.serial(projectId, async () => {
      const barrier = { projectId, workId, objectId, at: Date.now() };
      this.reviewBarriers.add(barrier);
      this.broadcast('nozeli:workspace-control', { type: 'review-barrier', projectId, workId, objectId, held: true }, projectId);
      const reviewedPath = new Set(paths);
      const affected = this.projectRecords(projectId).filter(r => !r.dead && r.role === 'surface' && (
        r.kind === 'document' && (r.documentSource?.type === 'review' && r.documentSource.workId === workId && r.documentSource.objectId === objectId
          || isProjectDocumentSource(r.documentSource) && reviewedPath.has(r.relPath))
        || ['report', 'history'].includes(r.kind) && this.reviewReportOwns(r, objectId)));
      affected.push(...(this.reviewDiscussions?.workRecords(projectId,workId)??[]));
      let held = false;
      try {
        for (const r of affected) { r.transferring = true; if (!r.dead) r.wc.send('nozeli:workspace-control', { type: 'transfer-hold', held: true }); }
        try {
          await Promise.all(affected.map(r => this.flushOne(r, 'nozeli:flush', { reviewBarrier: true, workId, objectId })));
          await this.host.settled();
          held = true;
          for (const r of affected) r.held = true;
        } catch (error) {
          for (const r of affected) { r.transferring = false; if (!r.dead) r.wc.send('nozeli:workspace-control', { type: 'transfer-hold', held: recoveryHeld(r) }); }
          throw Object.assign(fail(error.code === 'COMPOSITION_ACTIVE' ? 'COMPOSITION_ACTIVE' : error.code === 'FLUSH_TIMEOUT' ? 'REVIEW_FLUSH_TIMEOUT' : error.code || 'REVIEW_FLUSH_FAILED', '决策前未能完整保存审校文档或意见；已取消，未做任何决定。'), { cause: error, requestId: error.requestId });
        }
        return await run();
      } finally {
        for (const r of affected) { r.transferring = false; r.held = recoveryHeld(r); if (!r.dead) r.wc.send('nozeli:workspace-control', { type: 'transfer-hold', held: r.held }); }
        this.reviewBarriers.delete(barrier);
        this.broadcast('nozeli:workspace-control', { type: 'review-barrier', projectId, workId, objectId, held: false }, projectId);
      }
    });
  }
  // Historical read-only transition for every document of a decided work: the
  // renderer keeps its buffer and undo, only the edit permission changes.
  emitReviewDocumentState(projectId, workId, { readOnly, reason }) {
    for (const r of this.projectRecords(projectId)) {
      if (r.role !== 'surface' || r.kind !== 'document' || r.documentSource?.type !== 'review' || r.documentSource.workId !== workId || r.dead) continue;
      try { r.wc.send('nozeli:workspace-control', { type: 'review-document-state', projectId, viewId: r.viewId, documentKey: this.resourceOfRecord(r), resourceId: r.resourceId, relPath: r.relPath, documentSource: structuredClone(r.documentSource), readOnly: readOnly === true, reason }); }
      catch (error) { this.onError?.(error); }
    }
  }
  projectRecords(projectId, windowId) { return [...this.surfaces.values()].filter(r => r.projectId === projectId && (windowId === undefined || r.windowId === windowId)); }
  broadcast(channel, payload, projectId) {
    for (const r of this.senders.values()) if (!r.dead && (!projectId || r.projectId === projectId)) {
      if(r.role==='review-discussion'&&channel==='nozeli:agent'){
        const row=r.discussionRow;
        if(!this.reviewDiscussions?.owns(row)||payload?.projectId!==row.projectId)continue;
        if(payload.workId&&payload.workId!==row.workId||payload.target&&!['frontdesk','orchestrator',row.workId].includes(payload.target))continue;
        // Notifications carry no project state, model events or other Work body.
        // The child refreshes through its original fixed-scope read capability.
        r.wc.send(channel,{kind:payload.kind,projectId:row.projectId,workId:row.workId});
      }else r.wc.send(channel, payload);
    }
  }
  changed(layout) {
    for (const r of this.windows.values()) if (r.projectId === layout.projectId && !r.dead) {
      try { r.wc.send('nozeli:workspace-changed', { layout, windowId: r.windowId }); }
      // A destroyed-but-not-yet-reaped recipient must not derail a committed
      // broadcast: retire it and surface the failure through the error channel.
      catch (error) { if(!r.wc.isDestroyed?.()&&!r.win.isDestroyed())throw error;r.dead = true; this.onError?.(error); }
    }
  }
  async mutateTree(payload, operation) {
    const cross = typeof payload?.sourceProjectId === 'string' && payload.sourceProjectId && payload.sourceProjectId !== payload.projectId;
    if (cross) return ['copy','cut'].includes(payload.action) ? this.mutateTreeCross(payload, operation) : operation();
    if(process.platform==='win32'&&['rename','cut','copy'].includes(payload.action))return this.mutateTreeSame(payload,operation);
    if(!['rename','cut','trash'].includes(payload.action))return operation();
    return this.serial(payload.projectId,async()=>{
      const layout=await this.layout(payload.projectId),inside=rel=>rel===payload.source||rel.startsWith(payload.source+'/');
      const affected=this.projectRecords(payload.projectId).filter(s=>s.relPath&&isProjectDocumentSource(s.documentSource)&&inside(s.relPath));
      if(affected.some(s=>recoveryHeld(s)||s.transferring||s.held))throw fail('TRANSFER_HELD','请先处理源文档的恢复保护。');
      for(const s of affected){s.transferring=true;s.wc.send('nozeli:workspace-control',{type:'transfer-hold',held:true});}
      let moved=false;
      const releases=[];
      try{
        await this.flush(affected);
        // Session flush retains recovery data. Rename and move must also write
        // the current editor buffer to its old path before changing identity.
        if(payload.action!=='trash'){
          for(const relPath of new Set(affected.map(s=>s.relPath))){
            releases.push(await this.syncDocument({projectId:payload.projectId,relPath,hold:true}));
          }
        }
        for(const s of affected)s.held=true;
        if(payload.action==='trash')for(const s of affected){
          const file=await this.host.readFile(s.projectId,s.relPath);
          if(file.diskPresent===false||typeof file.digest!=='string'||!file.digest)throw fail('RESOURCE_MISSING','Cannot verify the original file before moving it to trash.');
          s.missingDigest=file.digest;
        }
        const result=await operation();moved=true;
        let next=layout;
        if(payload.action==='trash'){
          for(const s of affected){s.recoveryHeld=true;s.wc.send('nozeli:workspace-control',{type:'document-missing',projectId:s.projectId,viewId:s.viewId,relPath:s.relPath});}
        }else if(result.from&&result.relPath)next=reduceLayout(layout,{type:'renameResource',from:result.from,to:result.relPath});
        for(const s of affected){
          const view=next.views[s.viewId];if(!view)continue;
          const old=s.relPath,key=this.resource(s.projectId,old),lease=this.leases.get(key);
          s.relPath=view.relPath;s.resourceId=view.resourceId;if(lease?.viewId===s.viewId){this.leases.delete(key);lease.resourceId=this.resource(s.projectId,s.relPath);this.leases.set(lease.resourceId,lease);}
          if(s.pendingViewState&&next.views[s.viewId]){next.views[s.viewId].viewState=s.pendingViewState;s.pendingViewState=null;}
          s.wc.send('nozeli:workspace-control',{type:'document-renamed',from:old,relPath:s.relPath,projectId:s.projectId,viewId:s.viewId});
        }
        this.layouts.set(payload.projectId,next);await this.persist(next);await this.reconcile(next);this.changed(next);return result;
      }catch(error){if(moved||error.committed||error.details?.committed||error.commitUnknown||error.code==='STORAGE_RESULT_UNKNOWN'){for(const s of affected)s.recoveryHeld=true;}throw error;}
      finally{
        for(const release of releases)release();
        for(const s of affected){s.transferring=false;s.held=recoveryHeld(s);if(!s.dead)s.wc.send('nozeli:workspace-control',{type:'transfer-hold',held:s.held});}
      }
    });
  }
  async mutateTreeSame(payload,operation){
    return this.serial(payload.projectId,async()=>{
      const layout=await this.layout(payload.projectId),inside=rel=>rel===payload.source||rel.startsWith(payload.source+'/');
      const affected=this.projectRecords(payload.projectId).filter(s=>s.relPath&&isProjectDocumentSource(s.documentSource)&&inside(s.relPath));
      if(affected.some(s=>recoveryHeld(s)||s.transferring||s.held))throw fail('TRANSFER_HELD','请先处理源文档的恢复保护。');
      for(const s of affected){s.transferring=true;s.wc.send('nozeli:workspace-control',{type:'transfer-hold',held:true});}
      let snapshots=[],result,relocationCommitted=false;const releases=[];
      try{
        await this.flush(affected);
        for(const s of affected)releases.push(await this.syncDocument({projectId:s.projectId,relPath:s.relPath,hold:true}));
        if(affected.length)snapshots=await this.treeRecovery.capture(payload,affected);
        result=await operation({descriptors:snapshots.map(entry=>entry.descriptor),beforeTreeEffect:async base=>{
          if(this.projectRecords(payload.projectId).some(s=>!affected.includes(s)&&s.relPath&&isProjectDocumentSource(s.documentSource)&&(s.relPath===base.destination||s.relPath.startsWith(base.destination+'/')))||[...this.buffers.keys()].some(key=>snapshots.some(entry=>key===this.resource(payload.projectId,base.destination+entry.relative.slice(base.source.length)))))throw fail('TREE_DESTINATION_OPEN','目标位置已有打开的文档或保留缓冲，请先处理并关闭。');
          await this.treeRecovery.journal.arm(snapshots,base);
        }});
        if(payload.action==='copy'||!result.from){await this.treeRecovery.completeCopy(snapshots);return result;}
        const next=reduceLayout(layout,{type:'renameResource',from:result.from,to:result.relPath});
        await this.serial('recovery:'+payload.projectId,async()=>{
          for(const entry of snapshots){
            const s=entry.record,rel=result.relPath+entry.relative.slice(result.from.length),key='workspace:'+s.viewId;
            const prior=await this.host.storage.readRecoveryRecord(s.projectId,key,{maxBytes:8*1024*1024,purpose:'tree-surface-relocate'});
            if(prior?.value){
              if(prior.value.relPath!==entry.relative||prior.value.projectId!==s.projectId||prior.value.viewId!==s.viewId)throw fail('TREE_SURFACE_CHANGED','原文档恢复内容已变化，原窗口保留。');
              await this.host.storage.putRecovery(s.projectId,key,{...prior.value,relPath:rel,resourceId:documentResourceId(s.projectId,s.documentSource,rel),treeRelocation:{operationId:entry.operationId,from:entry.relative,to:rel},treeSurfaceOperations:{...prior.value.treeSurfaceOperations,[entry.operationId]:createHash('sha256').update(JSON.stringify(entry.descriptor)).digest('hex')}},{expectedRevision:prior.revision});
              if(next.views[s.viewId])next.views[s.viewId].viewState={...next.views[s.viewId].viewState,...prior.value.viewState,...(prior.value.workspace?{workspace:prior.value.workspace}:{}),...(prior.value.composerMaterials?{composerMaterials:prior.value.composerMaterials}:{})};
            }
            if(s.pendingViewState&&next.views[s.viewId])next.views[s.viewId].viewState=s.pendingViewState;
          }
        });
        for(const s of affected){const view=next.views[s.viewId];if(!view)throw fail('TREE_SURFACE_CHANGED','原窗口布局已变化，编辑现场保留。');const newKey=this.resource(s.projectId,view.relPath);if(this.buffers.has(newKey)&&newKey!==this.resourceOfRecord(s))throw fail('TREE_SURFACE_CHANGED','目标缓冲已变化，原窗口保留。');}
        // Persist the new view identity before releasing its old protection.
        // A cold reader can verify a relocated protected view against the
        // terminal receipt even when this acknowledgement was lost.
        await this.persist(next);
        for(const entry of snapshots)await this.treeRecovery.journal.release(entry,{relocatedTo:next.views[entry.record.viewId].relPath});
        const relocated=new Set();
        for(const s of affected){
          const view=next.views[s.viewId];if(!view)continue;
          const old=s.relPath,key=this.resourceOfRecord(s),newKey=this.resource(s.projectId,view.relPath),lease=this.leases.get(key),buffer=this.buffers.get(key);
          if(!relocated.has(key)){
            if(this.buffers.has(newKey)&&newKey!==key)throw fail('TREE_SURFACE_CHANGED','目标缓冲已变化，原窗口保留。');
            if(buffer){this.buffers.delete(key);this.buffers.set(newKey,{...buffer,projectId:s.projectId,relPath:view.relPath,resourceId:view.resourceId});}
            if(lease){this.leases.delete(key);lease.resourceId=newKey;this.leases.set(newKey,lease);}
            relocated.add(key);
          }
          s.relPath=view.relPath;s.resourceId=view.resourceId;s.pendingViewState=null;
          if(result.operationId)s.treeRecoveryHolds?.delete(result.operationId);
          s.treeRenameEvent={type:'document-renamed',from:old,relPath:s.relPath,projectId:s.projectId,viewId:s.viewId};
        }
        this.layouts.set(payload.projectId,next);relocationCommitted=true;
        for(const s of affected){
          const event=s.treeRenameEvent;delete s.treeRenameEvent;
          try{if(!s.dead)s.wc.send('nozeli:workspace-control',event);}catch(error){this.onError(error);}
          this.treeRecovery.notify(s,s.treeRecoveryHolds?.values().next().value??null);
        }
        await this.reconcile(next);this.changed(next);return result;
      }catch(error){
        if(!relocationCommitted&&(result||snapshots.some(entry=>entry.journalKey)||error.committed||error.details?.committed||error.commitUnknown||error.code==='STORAGE_RESULT_UNKNOWN')){
          if(!this.treeRecovery.retain(snapshots,result??error.details))for(const s of affected)s.recoveryHeld=true;
        }
        throw error;
      }finally{
        for(const release of releases)release();
        for(const s of affected){s.transferring=false;s.held=recoveryHeld(s);if(!s.dead)s.wc.send('nozeli:workspace-control',{type:'transfer-hold',held:s.held});this.persistPendingViewState(s);}
      }
    });
  }
  // Cross-project paste: hold and flush the SOURCE project surfaces so the
  // operation snapshots their real buffers, never stale disk bytes; a surface
  // that cannot flush safely refuses the whole operation. Cut marks the moved
  // source documents missing only after the destination is durable.
  async mutateTreeCross(payload, operation) {
    const [first,second]=[payload.projectId,payload.sourceProjectId].sort();
    return this.serial(first, () => this.serial(second, async () => {
      this.host.storage.assertActive(payload.sourceProjectId);
      const destination=[payload.target,typeof payload.source==='string'?path.posix.basename(payload.source):''].filter(Boolean).join('/');
      if(destination&&this.projectRecords(payload.projectId).some(s=>s.relPath&&isProjectDocumentSource(s.documentSource)&&(s.relPath===destination||s.relPath.startsWith(destination+'/'))))throw fail('TREE_DESTINATION_OPEN','目标位置已有打开的工作面，请先处理其内容并关闭。');
      const inside = rel => rel === payload.source || rel.startsWith(payload.source + '/');
      const affected = this.projectRecords(payload.sourceProjectId).filter(s => s.relPath && isProjectDocumentSource(s.documentSource) && inside(s.relPath));
      if(affected.some(s=>recoveryHeld(s)||s.transferring||s.held))throw fail('TRANSFER_HELD','请先处理源文档的恢复保护。');
      for (const s of affected) { s.transferring = true; s.wc.send('nozeli:workspace-control', { type: 'transfer-hold', held: true }); }
      let moved = false, snapshots=[],result;
      try {
        await this.flush(affected);
        const releases = [];
        try {
          for (const s of affected) releases.push(await this.syncDocument({ projectId: s.projectId, relPath: s.relPath, hold: true }));
          if(process.platform==='win32'&&affected.length)snapshots=await this.treeRecovery.capture(payload,affected);
          result = await operation({descriptors:snapshots.map(entry=>entry.descriptor),beforeCrossEffect:base=>this.treeRecovery.journal.arm(snapshots,base)}); moved = true;
          if(payload.action==='copy')await this.treeRecovery.completeCopy(snapshots);
          if (payload.action === 'cut' && !(process.platform==='win32'&&this.treeRecovery.retain(snapshots,result,{settled:true}))) for (const s of affected) {
            s.recoveryHeld = true;
            s.wc.send('nozeli:workspace-control', { type: 'document-missing', projectId: s.projectId, viewId: s.viewId, relPath: s.relPath });
          }
          return result;
        } finally { for (const release of releases) release(); }
      } catch (error) {
        if (moved||snapshots.some(entry=>entry.journalKey)||error.committed||error.details?.committed||error.commitUnknown||error.code==='STORAGE_RESULT_UNKNOWN') {
          const facts=result??error.details;
          if(!(process.platform==='win32'&&snapshots.length===affected.length&&this.treeRecovery.retain(snapshots,facts)))for(const s of affected)s.recoveryHeld=true;
        }
        throw error;
      }
      finally { for (const s of affected) { s.transferring = false; s.held = recoveryHeld(s); if (!s.dead) s.wc.send('nozeli:workspace-control', { type: 'transfer-hold', held: s.held }); this.persistPendingViewState(s); } }
    }));
  }
  async closeProject(projectId, {operationId = randomUUID(), strictStop = false, discardState = false} = {}) {
    if (typeof operationId !== 'string' || !operationId || operationId.length > 160) throw fail('INVALID_OPERATION_ID');
    if(discardState){const hold=this.host.storage.lifecycleHolds.get(projectId);if(!hold||hold.action!=='reset-project'||hold.operationId!==operationId||this.host.storage.lifecycleOwner.getStore()!==hold)throw fail('RESET_DISCARD_DENIED','只有已确认重置的当前宿主令牌可丢弃项目状态。');}
    if(discardState)await this.discardProjectCapture?.(projectId);
    await this.guidedDemo?.pauseProject(projectId,'演示项目正在关闭，已暂停自动动作。');
    const input = JSON.stringify({action:'close-project',projectId,operationId,...(strictStop?{strictStop:true}:{}),...(discardState?{discardState:true}:{})});
    const previous = this.lifecycle.get(projectId);
    if (previous) {
      if (previous.operationId !== operationId || previous.input !== input) throw fail('PROJECT_LIFECYCLE_ACTIVE', '该项目已有不同的生命周期操作。');
      return previous.promise;
    }
    const operation = {operationId,input};
    operation.promise = (async () => {
      await this.host.requireRegisteredProject(projectId);
      if(!discardState)for(const owner of this.projectRecords(projectId).filter(s=>s.kind==='web')){const result=await this.onlineBrowser?.closeScope(owner);if(result?.cancelled||result?.closed===false)throw fail('WEB_CLOSE_CANCELLED','网页仍有未提交输入，项目保持打开。');}
      const key = `lifecycle:close:${operationId}`;
      const storage=this.host.storage,closeKey=projectId+':'+operationId;
      const readReceipt=()=>discardState?storage.db.request(storage.catalog,'get',{collection:'discard_closes',id:closeKey}):storage.getRecovery(projectId,key);
      const saveReceipt=value=>discardState?storage.db.request(storage.catalog,'put',{collection:'discard_closes',id:closeKey,value}):storage.putRecovery(projectId,key,value);
      const prior = await readReceipt();
      if (prior) {
        if (prior.input !== input) throw fail('OPERATION_ID_REUSED');
        if (prior.phase === 'complete') return prior.result;
        throw fail(prior.error?.code || 'PROJECT_CLOSE_PENDING', prior.error?.message || '已有关闭操作尚待核查；未重复冲刷。');
      }
      await saveReceipt({action:'close-project',projectId,operationId,input,phase:'preparing'});
      const records = this.projectRecords(projectId);
      records.push(...(this.reviewDiscussions?.workRecords(projectId)??[]));
      if (!discardState&&records.some(record => record.previewRecoveryFailed)) throw fail('TRANSFER_RECOVERY_REQUIRED', '报告恢复未确认，不能关闭项目。');
      const shell = this.shell?.projectId === projectId ? this.shell : null;
      // Hold input while capturing; restore it if any owner cannot persist.
      for (const record of [...records, ...(shell ? [shell] : [])]) record.wc.send('nozeli:workspace-control', {type:'lifecycle-hold', held:true, operationId});
      try {
        const results = discardState ? [] : await Promise.allSettled([...records, ...(shell ? [shell] : [])].map(record => this.flushOne(record)));
        const failures = results.flatMap((result, index) => result.status === 'rejected' ? [{viewId:records[index]?.viewId ?? 'shell', code:result.reason.code, message:result.reason.message}] : []);
        if (failures.length) throw Object.assign(fail('PROJECT_FLUSH_FAILED', '部分内容未能保存到本机，项目保持打开。'), {details:{failures:failures.slice(0,32)}});
        await this.host.settled();
        await saveReceipt({action:'close-project',projectId,operationId,input,phase:'captured',receipts:results.map((result,index)=>({owner:records[index]?.viewId??'shell',result:result.value}))});
        // A permanent reset cannot delete an unconfirmed interactive owner.
        if(strictStop)await this.projectTerminals.stopProject(projectId,'project-close');
        else await this.projectTerminals.stopProject(projectId,'project-close').catch(error=>{this.onError(error);});
        for (const record of records.filter(record=>record.role==='surface')){const key=this.resourceOfRecord(record);this.destroySurface(record,{discardState});if(discardState&&key)this.buffers.delete(key);}
        this.reviewDiscussions?.closeProject(projectId);
        if(discardState){for(const cache of [this.buffers,this.leases])for(const key of cache.keys())if(key.startsWith(projectId+'\0'))cache.delete(key);this.unavailableProjects?.delete(projectId);}
        for (const [id, root] of this.windows) if (id !== 'main' && root.projectId === projectId) { root.closing = true; root.win.destroy(); this.windows.delete(id); }
        if (shell) { this.isolatedPreview?.closeScope(shell); shell.projectId = null; shell.wc.send('nozeli:workspace-control', {type:'project-closed', projectId, operationId}); }
        if (this.activeProjectId === projectId) this.activeProjectId = null;
        const result = {closed:true, projectId, operationId};
        await saveReceipt({action:'close-project',projectId,operationId,input,phase:'complete',result});
        return result;
      } catch (error) {
        await saveReceipt({action:'close-project',projectId,operationId,input,phase:'needs-attention',error:{code:error.code||'ERROR',message:error.message,details:error.details??{}}}).catch(()=>{});
        for (const record of [...records, ...(shell ? [shell] : [])]) if (!record.dead) record.wc.send('nozeli:workspace-control', {type:'lifecycle-hold', held:false, operationId});
        throw error;
      }
    })();
    this.lifecycle.set(projectId, operation);
    try { return await operation.promise; } finally { if (this.lifecycle.get(projectId) === operation) this.lifecycle.delete(projectId); }
  }
  async saveRecovery(record, payload) {
    if (payload.projectId !== record.projectId || record.role === 'surface' && payload.viewId !== record.viewId) throw fail('PROJECT_SCOPE_DENIED');
    if (record.role === 'surface' && record.readOnly) throw fail('EDIT_LEASE_DENIED');
    await this.host.requireRegisteredProject(payload.projectId);
    if (!Number.isSafeInteger(payload.generation) || payload.generation < 0) throw fail('INVALID_RECOVERY_GENERATION');
    const key = `workspace:${record.viewId || record.role}`;
    const generation = record.generation;
    const {sheetSnapshot, ...capture}=payload;
    const snapshot=structuredClone(capture);
    delete snapshot.cleanOfficeBaseline;
    if(sheetSnapshot!==undefined){
      if(snapshot.kind!=='sheet'||!isProjectDocumentSource(record.documentSource)||record.role==='surface'&&(record.kind!=='document'||record.relPath!==snapshot.relPath||this.leases.get(this.resourceOfRecord(record))?.viewId!==record.viewId))throw fail('EDIT_LEASE_DENIED');
      const {recoveryPath}=await this.host.recoverSheet(record.projectId,snapshot.relPath,sheetSnapshot);
      snapshot.candidate={sheetRecoveryPath:recoveryPath};
    }else{
      try{snapshot.candidate=await normalizeOfficeRecovery(snapshot.kind,snapshot.candidate);}
      catch(error){if(snapshot.kind!=='sheet')throw error;throw fail('INVALID_SHEET_RECOVERY',error.message);}
      // Keep large workbooks out of the bounded recovery-details payload.
      if(snapshot.kind==='sheet'&&snapshot.candidate?.bytes?.data.length>7*1024*1024){
        const object=await this.host.storage.putRecoveryObject(record.projectId,decodeRecoveryBytes(snapshot.candidate.bytes));
        snapshot.candidate={sheetObject:object};
      }
    }
    // A byte-only PPT candidate is an original source read, never editing
    // proof. With unconfirmed edits reported, refusing keeps the live scene
    // instead of letting untouched source bytes masquerade as the retained
    // result (and replace the previous retained record for this surface).
    if (snapshot.kind === 'ppt' && snapshot.candidate?.sourceRead === true && snapshot.documentStatus?.dirty === true)
      throw fail('PPT_EDIT_UNPROVEN', 'PPTX 有未确认修改但缺少可保留的编辑模型；未用原件顶替，窗口保留，请重试。');
    // Never trust renderer-supplied operation bindings on retained input.
    snapshot.treeSurfaceOperations=Object.fromEntries([...(record.treeRecoveryHolds?.values()??[])].filter(hold=>hold.descriptor).map(hold=>[hold.operationId,createHash('sha256').update(JSON.stringify(hold.descriptor)).digest('hex')]));
    // Host-derived document identity travels with the retained input: recovery
    // for a review document keeps its publication source and never re-resolves
    // through the same-path project file after a restart.
    if(record.role==='surface'){if(record.documentSource!==undefined)snapshot.documentSource=structuredClone(record.documentSource);else delete snapshot.documentSource;if(record.resourceId)snapshot.resourceId=record.resourceId;}
    return this.serial(`recovery:${record.projectId}`, async () => {
      const prior = await this.host.storage.getRecovery(record.projectId, key);
      if (record.dead || record.generation !== generation) throw fail('SURFACE_CHANGED');
      const status=snapshot.documentStatus,buffer=record.role==='surface'&&record.relPath?this.buffers.get(this.resourceOfRecord(record)):null;
      const cleanOffice=!recoveryHeld(record)&&record.role==='surface'&&record.kind==='document'&&record.relPath===snapshot.relPath&&isProjectDocumentSource(record.documentSource)&&['word','sheet','ppt'].includes(snapshot.kind)&&(snapshot.candidate?.bytes||snapshot.candidate?.sheetObject)&&status&&['dirty','composing','conflict','missing','readOnly'].every(key=>status[key]===false)&&/^[a-f0-9]{64}$/.test(snapshot.sourceDigest||'')&&snapshot.baseDigest===snapshot.sourceDigest&&(!buffer||buffer.sourceViewId===record.viewId&&buffer.kind===snapshot.kind&&!buffer.dirty&&!buffer.missing&&!buffer.conflict&&buffer.digest===snapshot.sourceDigest);
      if(cleanOffice&&!snapshot.candidate?.sheetSnapshot)snapshot.cleanOfficeBaseline={schemaVersion:1,sourceDigest:snapshot.sourceDigest};
      const ownerGeneration = `${record.recoveryOwner}:${record.generation}`;
      if (prior?.ownerGeneration === ownerGeneration && prior.generation > payload.generation) return {retained:true, generation:prior.generation};
      if (prior && prior.ownerGeneration !== ownerGeneration) await this.host.storage.putRecovery(record.projectId, `${key}:retained:${prior.ownerGeneration}`, prior);
      await this.host.storage.putRecovery(record.projectId, key, {...snapshot, ownerGeneration, retainedAt:new Date().toISOString()});
      for(const hold of record.treeRecoveryHolds?.values()??[])if(hold.coldCapsule)hold.coldCapsule.recovery=snapshot;
      return {retained:true,generation:payload.generation,...(snapshot.candidate?.sheetRecoveryPath?{sheetRecoveryPath:snapshot.candidate.sheetRecoveryPath}:{})};
    });
  }
  async bindProject(r, projectId) {
    if (r.role !== 'shell') throw fail('IPC_DENIED');
    this.host.storage.assertActive(projectId);
    const work=async()=>{
      const generation=r.generation, previousProjectId=r.projectId;
      if(previousProjectId!==projectId)this.tooltips?.closeWindow(r.win);
      if(previousProjectId&&previousProjectId!==projectId)await this.guidedDemo?.pauseProject(previousProjectId,'离开演示项目，自动操作已暂停。');
      const owners=previousProjectId&&previousProjectId!==projectId?[r,...this.projectRecords(previousProjectId),...(this.reviewDiscussions?.workRecords(previousProjectId)??[])]:[];
      if(owners.some(owner=>owner.previewRecoveryFailed))throw fail('TRANSFER_RECOVERY_REQUIRED','报告恢复未确认，原项目保持打开。');
      const originalSurfaces=new Set(this.surfaces.values()), originalWindows=new Set(this.windows.values());
      try{
      for(const owner of owners)owner.wc.send('nozeli:workspace-control',{type:'lifecycle-hold',reason:'project-switch',held:true});
      // Each owner acknowledges only after its own durable retention completes.
      // Global host idleness also includes unrelated reads/imports/projects and
      // is neither a save receipt nor a navigation barrier.
      const saved=await Promise.allSettled(owners.map(owner=>owner===r?this.flushOne(owner,'nozeli:flush',{purpose:'project-switch'}):this.flushOne(owner)));
      const refused=saved.find(result=>result.status==='rejected');if(refused)throw refused.reason;
      // Target state is part of the staged receipt, not a cross-project renderer
      // read. A failed read leaves shell authorization and the source scene intact.
      const projectState=await this.host.readState(projectId);
      let layout=await this.layout(projectId);
      // Restoring a scene is not an Agent connection request. Resident owners
      // retain their admission; new conversation renderers restore the draft and
      // use the existing explicit prepare path before sending anything.
      let restoredConversation=false;
      for(const view of Object.values(layout.views))if(view.kind==='conversation'&&!view.viewState?.draftOnly&&findView(layout,view.id)&&!this.surfaces.has(view.id)){
        layout=reduceLayout(layout,{type:'restoreViewState',viewId:view.id,viewState:{...view.viewState,draftOnly:true}});
        restoredConversation=true;
      }
      if(restoredConversation){await this.persist(layout);this.layouts.set(projectId,layout);}
      if(r.dead||r.generation!==generation)throw fail('SHELL_CHANGED');
      this.host.storage.assertActive(projectId);
      // Stage destination views without changing the shell identity or destroying
      // source renderers. A failed native attachment leaves the entire A scene alive.
      await this.reconcile(layout,{binding:r});
      if(r.dead||r.generation!==generation||r.projectId!==previousProjectId)throw fail('SHELL_CHANGED');
      this.host.storage.assertActive(projectId);
      // Recovery receipts protect durability; keep the actual editing scene too.
      // Returning to A must reuse its unsaved editor, not reopen only disk bytes.
      for(const surface of this.surfaces.values())if(surface.windowId==='main'){
        surface.view.setVisible(false);
        for(const slot of this.isolatedPreview?.slots.values()??[])if(slot.scope===surface){slot.view.setVisible(false);slot.container.setVisible(false);}
        for(const slot of this.onlineBrowser?.slots.values()??[])if(slot.scope===surface)slot.view.setVisible(false);
      }
      if(previousProjectId!==projectId)this.isolatedPreview?.closeScope(r);
      r.projectId=projectId;
      try{
        this.projectVisibility(projectId);this.changed(layout);
      }catch(error){
        // The renderer retains its previous project on a failed binding receipt.
        // Roll the host scope back too, even if an earlier recipient saw a layout.
        if(r.projectId===projectId){
          r.projectId=previousProjectId;
          try{this.projectVisibility(previousProjectId);const previousLayout=this.layouts.get(previousProjectId);if(previousLayout)this.changed(previousLayout);}catch(restoreError){this.onError?.(restoreError);}
        }
        throw error;
      }
      return {layout,windowId:r.windowId,projectState};
      }catch(error){
        for(const surface of [...this.surfaces.values()])if(!originalSurfaces.has(surface))this.destroySurface(surface);
        for(const [id,root] of this.windows)if(!originalWindows.has(root)){root.closing=true;root.win.destroy();this.windows.delete(id);}
        throw error;
      }finally{
        for(const owner of owners)if(!owner.dead)try{owner.wc.send('nozeli:workspace-control',{type:'lifecycle-hold',reason:'project-switch',held:false});}catch(error){this.onError(error);}
      }
    };
    const pending=(r.bindPending||Promise.resolve()).catch(()=>{}).then(work);r.bindPending=pending;
    return pending.finally(()=>{if(r.bindPending===pending)r.bindPending=null;});
  }
  projectVisibility(projectId){this.activeProjectId=projectId;for(const root of this.windows.values()){if(root.windowId==='main'||root.dead||root.win.isDestroyed())continue;const visible=root.projectId===projectId;root.projectHidden=!visible;if(!visible)root.win.hide();else if(!this.hidden){if(typeof root.win.showInactive==='function')root.win.showInactive();else root.win.show();}}for(const surface of this.surfaces.values())this.reviewDiscussions?.refreshScope(surface);this.reviewDiscussions?.refreshWorkWindows();}
  currentWindowCount(){const projectId=this.shell&&!this.shell.dead?this.shell.projectId:this.activeProjectId;return [...this.windows.values()].filter(root=>!root.dead&&(root.windowId==='main'||!projectId||root.projectId===projectId)).length;}
  scheduleBounds(r) {
    if(r.closing||r.dead||!r.ready||r.win.isDestroyed())return;
    r.boundsDirty=true;
    clearTimeout(r.boundsTimer);
    r.boundsTimer=setTimeout(()=>{r.boundsTimer=null;void this.saveBounds(r).catch(this.onError);},150);
    r.boundsTimer.unref?.();
  }
  async saveBounds(r) {
    if(r.boundsSaving||!r.boundsDirty)return;
    r.boundsDirty=false;r.boundsSaving=true;
    try {
      await this.serial(r.projectId,async()=>{
        if(r.closing||r.dead||!r.ready||r.win.isDestroyed())return;
        const current=await this.layout(r.projectId),item=current.detached.find(w=>w.id===r.windowId);
        if(!item)return;
        const boundsDip=r.win.getBounds(),alwaysOnTop=r.win.isAlwaysOnTop();
        if(item.alwaysOnTop===alwaysOnTop&&['x','y','width','height'].every(key=>item.boundsDip?.[key]===boundsDip[key]))return;
        const next=reduceLayout(current,{type:'windowBounds',windowId:r.windowId,boundsDip,alwaysOnTop});
        await this.persist(next);this.layouts.set(r.projectId,next);this.changed(next);
      });
    } finally {
      r.boundsSaving=false;
      if(r.boundsDirty)this.scheduleBounds(r);
    }
  }
  async detached(layout, item) {
    const old = this.windows.get(item.id); if (old) return old;
    const win = new this.BrowserWindow({ ...restoreBounds(item.boundsDip, this.screen), frame:false, icon:this.icon, show: false, title: 'Nozeli', alwaysOnTop: !!item.alwaysOnTop, webPreferences: this.preferences });
    win.setMenu?.(null);win.setMenuBarVisibility?.(false);
    const r = this.register(win.webContents, { role: 'detached', projectId: layout.projectId, windowId: item.id, win });
    this.windows.set(item.id, r);
    this.setupWindow?.(r);
    win.on('close', event => { if (r.closing) return; event.preventDefault(); void this.closeWindow(r).catch(this.onError); });
    const saveBounds=()=>this.scheduleBounds(r);
    win.on('moved',saveBounds);win.on('resized',saveBounds);
    this.watchWindowGeometry(r);
    win.on('closed', () => { clearTimeout(r.boundsTimer); this.windows.delete(item.id); });
    let timer;
    const ready = new Promise((resolve, reject) => { r.readyResolve = resolve; timer = setTimeout(() => reject(fail('WINDOW_NOT_READY')), 10000); });
    try { await win.loadURL(this.origin); await ready; const active=this.shell&&!this.shell.dead?this.shell.projectId:layout.projectId;r.projectHidden=active!==layout.projectId;const committed=this.layouts.get(layout.projectId)?.detached.some(w=>w.id===item.id);if(committed&&!this.hidden&&!r.projectHidden)win.show();return r; }
    catch (error) { r.closing = true; win.destroy(); throw error; }
    finally { clearTimeout(timer); }
  }
  async reconcile(layout,{binding}={}) {
    // Binding admits a scene; layout commands own resident transfers and rollback.
    // Reject stale target parents before changing existing guests or visibility.
    if(binding)for(const surface of this.projectRecords(layout.projectId)){
      const found=findView(layout,surface.viewId);
      if(found&&surface.windowId!==found.windowId)throw fail('SURFACE_LOCATION_CHANGED','目标项目的工作面位置已变化，原项目保持打开；请重试切换。');
    }
    for (const item of layout.detached) await this.detached(layout, item);
    for (const view of Object.values(layout.views)) {
      const found = findView(layout, view.id);if(!found)continue;const destination = this.windows.get(found.windowId);
      if (!destination || destination.projectId !== layout.projectId && destination !== binding) continue;
      if(view.kind==='conversation'&&!view.viewState?.draftOnly&&!this.surfaces.has(view.id)){
        try{await this.requireConversation(layout.projectId,'frontdesk');}catch{continue;}
      }
      let r = this.surfaces.get(view.id);
      if (!r) {
        const nativeView = new this.WebContentsView({ webPreferences: this.preferences });
        r = this.register(nativeView.webContents, { role: 'surface', viewId: view.id, projectId: layout.projectId, kind: view.kind, relPath: view.relPath, ...(view.documentSource !== undefined ? { documentSource: structuredClone(view.documentSource) } : {}), resourceId: view.resourceId, windowId: found.windowId, win: destination.win, view: nativeView });
        if(view.kind==='conversation'){r.conversationAdmitted=!view.viewState?.draftOnly;r.conversationTarget='frontdesk';}
        r.loading=true;
        // Keep a full-sized initialization viewport without placing an attaching
        // guest over shell chrome. Only validated workspace.bounds admits it to
        // the client area; attachment may reset native visibility on some hosts.
        const [initialWidth,initialHeight]=destination.win.getContentSize(),width=Math.max(280,initialWidth),height=Math.max(180,initialHeight);
        nativeView.setBounds({x:-width,y:-height,width,height});
        this.surfaces.set(view.id, r); nativeView.setVisible(false);
        destination.win.contentView.addChildView(nativeView);
        nativeView.setVisible(false);
        void nativeView.webContents.loadURL(this.origin).catch(error=>{r.ready=false;this.onError(error);});
      } else if (r.windowId !== found.windowId) {
        const previousWindow=r.win;
        this.tooltips?.closeScope(r);
        r.view.setVisible(false); previousWindow.contentView.removeChildView(r.view); destination.win.contentView.addChildView(r.view);
        this.isolatedPreview?.reparentScope(r,destination.win);
        this.reviewDiscussions?.reparentScope(r,destination.win);
        this.onlineBrowser?.reparentScope(r,destination.win);
        r.win = destination.win; r.windowId = found.windowId;
        if(r.kind==='document'&&r.relPath){const lease=this.leases.get(this.resource(r.projectId,r.relPath,r.documentSource));if(lease?.viewId===r.viewId)lease.windowId=r.windowId;}
        r.wc.send('nozeli:workspace-control', { type: 'host', ...this.bootstrap(r) });
      }
    }
    if(binding)return;
    // Views pushed to a group's recent history stay resident (bounded) so switching back
    // reuses the same renderer; only closed or aged-out views release their surface.
    const residents=residentViewsByWindow(layout);
    for (const [id, r] of this.surfaces) if (r.projectId === layout.projectId && !r.previewRecoveryFailed && (!layout.views[id]||r.kind!=='web'&&!residents.get(r.windowId)?.has(id))) this.destroySurface(r);
    for (const [id, r] of this.windows) if (id !== 'main' && r.projectId === layout.projectId && !layout.detached.some(w => w.id === id) && !this.isolatedPreview?.holdsWindow(r.win)) { r.closing = true; r.win.destroy(); this.windows.delete(id); }
  }
  destroySurface(r,{discardState=false}={}) {
    if(r.previewRecoveryFailed&&!discardState)throw fail('TRANSFER_RECOVERY_REQUIRED','报告正文回滚未确认；不能销毁原生承载。');
    this.tooltips?.closeScope(r);
    this.isolatedPreview?.closeScope(r);
    this.reviewDiscussions?.closeScope(r);
    this.onlineBrowser?.forceCloseScope(r);
    r.view.setVisible(false); if (!r.win.isDestroyed()) r.win.contentView.removeChildView(r.view);
    r.wc.close(); this.surfaces.delete(r.viewId);
    const key = this.resourceOfRecord(r);
    if (key) {
      if (this.leases.get(key)?.viewId === r.viewId) this.leases.delete(key);
      if(!this.projectRecords(r.projectId).some(surface=>surface.relPath===r.relPath&&sameDocumentSource(surface.documentSource,r.documentSource))){const retained=this.buffers.get(key);if(!retained?.dirty)this.buffers.delete(key);}
    }
  }
  async command(r, payload, {taskOpen=false}={}) {
    if (r.role === 'surface' && payload.command?.type !== 'restoreViewState') throw fail('IPC_DENIED');
    if (payload.projectId !== r.projectId || r.role === 'surface' && payload.command.viewId !== r.viewId) throw fail('PROJECT_SCOPE_DENIED');
    if(payload.command?.type==='dock'){
      if(!this.shell||this.shell.dead)await this.restoreShell?.();
      if(!this.shell||this.shell.dead)throw fail('MAIN_WINDOW_UNAVAILABLE');
      if(this.shell.projectId!==payload.projectId){
        const shell=this.shell;
        // Do not hold serial(B) while the renderer restores B and writes its view.
        await new Promise((resolve,reject)=>{
          const activated=id=>{if(id===payload.projectId){clearTimeout(timer);shell.wc.removeListener('nozeli-project-activated',activated);resolve();}};
          const timer=setTimeout(()=>{shell.wc.removeListener('nozeli-project-activated',activated);reject(fail('PROJECT_SWITCH_UNCONFIRMED','原项目尚未确认保存与切换，未停靠。请检查主窗口保存提示后重试。'));},10000);
          shell.wc.on('nozeli-project-activated',activated);
          try{shell.wc.send('nozeli:workspace-control',{type:'project',projectId:payload.projectId});}catch(error){clearTimeout(timer);shell.wc.removeListener('nozeli-project-activated',activated);reject(error);}
        });
      }
    }
    let admission = null;
    const outcome = await this.serial(payload.projectId, async () => {
      let layout = await this.layout(payload.projectId);
      if(r.role==='surface'&&r.transferring&&payload.command?.type==='restoreViewState'){r.pendingViewState=payload.command.viewState;return {layout,windowId:r.windowId};}
      if (!payload.requestKey || typeof payload.requestKey !== 'string' || payload.requestKey.length > 160) throw fail('INVALID_REQUEST_KEY');
      const requestId = `${r.wc.id}:${r.generation}:${payload.requestKey}`;
      const previous = this.requests.get(requestId);
      if (previous) { if (previous.input !== JSON.stringify(payload)) throw fail('REQUEST_KEY_REUSED'); return previous.result; }
      if (payload.expectedRevision !== layout.revision && !(r.role==='surface'&&payload.command?.type==='restoreViewState'&&payload.expectedRevision===undefined)) throw fail('LAYOUT_STALE');
      const command = { ...payload.command };
      if(command.type==='openTask'&&!taskOpen||command.type==='open'&&command.view?.kind==='task-process')throw fail('IPC_DENIED');
      if(command.type==='webNavigate')throw fail('IPC_DENIED','网页导航信息只由隔离浏览宿主写入。');
      if(command.type==='restoreViewState'&&layout.views[command.viewId]?.kind==='conversation'){
        const saved=layout.views[command.viewId].viewState??{},incoming=command.viewState??{};
        command.viewState={...incoming,draftOnly:saved.draftOnly,conversationMaterials:{...incoming.conversationMaterials,frontdesk:mergeDrawingMaterials(incoming.conversationMaterials?.frontdesk,saved.conversationMaterials?.frontdesk)}};
      }
      if(command.type==='open'&&command.view?.kind==='document'){
        let openSource;try{openSource=validateDocumentSource(command.view.documentSource);}catch(error){throw fail('INVALID_DOCUMENT_SOURCE',error.message);}
        if(openSource.type!=='project'&&this.reviewBarrierActive(payload.projectId,openSource))throw fail('REVIEW_BARRIER_ACTIVE','此审校文档正在决策屏障中；请稍后重试打开。');
        const existing=Object.values(layout.views).find(v=>v.kind==='document'&&v.relPath===command.view.relPath&&sameDocumentSource(v.documentSource,openSource)&&Boolean(v.readOnly)===Boolean(command.view.readOnly));
        if(existing){const target=command.groupId;for(const key of Object.keys(command))delete command[key];command.type='activate';command.viewId=existing.id;command.groupId=target;const owner=this.surfaces.get(existing.id);if(owner){owner.win.show();owner.win.focus();}}
      }
      if(command.type==='floatOpen')command.type='detach';
      if (command.type === 'detach') command.windowId = randomUUID();
      let next;
      if(command.type==='restoreLayout'){
        if(r.role==='surface')throw fail('IPC_DENIED');
        next=singleContentLayout(command.layout);
        if(next.projectId!==layout.projectId)throw fail('PROJECT_SCOPE_DENIED');
        const currentViews=structuredClone(layout.views),byResource=new Map(Object.values(currentViews).filter(view=>!view.sourceViewId).map(view=>[view.resourceId,view])),remapped=new Map(),savedViews={};
        for(const [id,view]of Object.entries(next.views)){
          const current=currentViews[id]??(!view.sourceViewId?byResource.get(view.resourceId):null);
          remapped.set(id,current?.id??id);savedViews[current?.id??id]=current??view;
        }
        next.views={...savedViews,...currentViews};
        for(const windowId of ['main',...next.detached.map(window=>window.id)])for(const pane of layoutGroups(next,windowId)){pane.views=pane.views.map(id=>remapped.get(id)??id);pane.activeViewId=remapped.get(pane.activeViewId)??pane.activeViewId;if(pane.historyViewIds)pane.historyViewIds=[...new Set(pane.historyViewIds.map(id=>remapped.get(id)??id))].filter(id=>next.views[id]&&!pane.views.includes(id));}
        for(const view of Object.values(next.views))if(view.sourceViewId)view.sourceViewId=remapped.get(view.sourceViewId)??view.sourceViewId;
        next.closedViews=structuredClone(layout.closedViews??[]);
        next.revision=layout.revision+1;validateLayout(next);
      }else next=reduceLayout(layout, command);
      for(const view of Object.values(next.views))if(view.kind==='task-process'&&!layout.views[view.id])await this.taskSource(next.projectId,view.viewState.taskScope);
      for(const owner of this.projectRecords(layout.projectId).filter(s=>s.kind==='web'&&!next.views[s.viewId])){const closed=await this.onlineBrowser?.closeScope(owner);if(closed?.cancelled||closed?.closed===false)throw fail('WEB_CLOSE_CANCELLED','网页仍有未提交输入，已保留。');}
      if(command.type==='restoreViewState')next.revision=layout.revision;
      for(const view of Object.values(next.views))if(view.kind==='conversation'&&!view.viewState?.draftOnly&&findView(next,view.id)&&!findView(layout,view.id))await this.requireConversation(next.projectId,'frontdesk');
      const residents=residentViewsByWindow(next);
      const affected = this.projectRecords(layout.projectId).filter(s => {
        // Reading metadata cannot move or close a surface; flushing here can wait on the renderer that is awaiting this write.
        if(command.type==='restoreViewState')return false;
        const after = findView(next, s.viewId);
        // A hidden sheet does not need a successful export to share a pane with
        // chat; its iframe stays alive. Eviction/removal/reparenting still do.
        const hiddenResidentSheet=!after&&s.kind==='document'&&/\.xlsx$/i.test(s.relPath)&&residents.get(s.windowId)?.has(s.viewId);
        return command.type==='restoreLayout'||!hiddenResidentSheet&&after?.windowId!==s.windowId;
      });
      if(affected.some(s=>s.previewRecoveryFailed))throw fail('TRANSFER_RECOVERY_REQUIRED','报告正文迁移回滚尚未确认；保留窗口与阅读现场，禁止继续迁移。');
      for(const s of affected){s.transferring=true;s.wc.send('nozeli:workspace-control',{type:'transfer-hold',held:true});}
      const generations=new Map(affected.map(s=>[s,s.generation]));
      let retained;
      try { retained=await this.flush(affected);for(const s of affected)s.held=true; }
      catch(error){for(const s of affected){s.transferring=false;if(!s.dead)s.wc.send('nozeli:workspace-control',{type:'transfer-hold',held:recoveryHeld(s)});this.persistPendingViewState(s);}throw error;}
      const knownSurfaces = new Set(this.surfaces.keys());
      const prepared = [], staged = [], pendingStates=new Map();
      try {
        for (const item of next.detached) if (!this.windows.has(item.id)) { await this.detached(next, item); prepared.push(item.id); }
        for(const s of affected)if(s.pendingViewState&&next.views[s.viewId]){const state=s.pendingViewState;pendingStates.set(s,state);next.views[s.viewId].viewState=state;}
        if(r.dead||affected.some(s=>s.dead||s.generation!==generations.get(s)))throw fail('TRANSFER_SOURCE_CHANGED');
        for(const item of next.detached){const destination=this.windows.get(item.id);if(!destination||destination.dead||destination.win.isDestroyed())throw fail('TRANSFER_TARGET_CHANGED');}
        for(const s of affected){
          const location=findView(next,s.viewId);if(!location||location.windowId===s.windowId)continue;
          const destination=this.windows.get(location.windowId);
          if(!destination||destination.dead||destination.win.isDestroyed())throw fail('TRANSFER_TARGET_CHANGED');
          const move={surface:s,source:s.win,sourceWindowId:s.windowId,destination:destination.win,destinationWindowId:location.windowId,bounds:s.view.getBounds(),removed:false,attached:false};
          staged.push(move);destination.staging=(destination.staging||0)+1;
          this.tooltips?.closeScope(s);
          s.view.setVisible(false);s.win.contentView.removeChildView(s.view);move.removed=true;
          destination.win.contentView.addChildView(s.view);move.attached=true;this.isolatedPreview?.reparentScope(s,destination.win);this.onlineBrowser?.reparentScope(s,destination.win);move.previewMoved=true;
          this.reviewDiscussions?.reparentScope(s,destination.win);
        }
        await this.persist(next);
      } catch (error) {
        let rollbackFailed=error.previewRollbackFailed===true;const rollbackErrors=[];
        for(const move of staged.reverse()){
          const s=move.surface;
          try{
            if(move.removed){try{move.destination.contentView.removeChildView(s.view);}catch(removeError){if(move.attached)throw removeError;}
              move.source.contentView.addChildView(s.view);if(move.previewMoved){this.isolatedPreview?.reparentScope(s,move.source);this.onlineBrowser?.reparentScope(s,move.source);}}
              this.reviewDiscussions?.reparentScope(s,move.source);
            s.win=move.source;s.windowId=move.sourceWindowId;s.view.setBounds(move.bounds);
          }catch(rollbackError){rollbackFailed=true;s.recoveryHeld=true;this.isolatedPreview?.holdScope(s,[move.source,move.destination]);this.onlineBrowser?.holdScope(s,[move.source,move.destination]);rollbackErrors.push(rollbackError);this.onError(rollbackError);}
          const target=this.windows.get(move.destinationWindowId);if(target)target.staging=Math.max(0,(target.staging||1)-1);
        }
        // Never destroy a prepared parent if native rollback could not confirm that its live child returned.
        if(!rollbackFailed)for(const id of prepared){const w=this.windows.get(id);if(w&&!this.isolatedPreview?.holdsWindow(w.win)){w.closing=true;w.win.destroy();this.windows.delete(id);}}
        for(const s of affected){s.transferring=false;s.held=recoveryHeld(s);if(!s.dead)s.wc.send('nozeli:workspace-control',{type:'transfer-hold',held:s.held});this.persistPendingViewState(s);}
        this.changed(layout);if(rollbackErrors.length){const failure=new AggregateError([error,...rollbackErrors],'工作区迁移失败且回滚未确认；原生窗口和阅读现场已保留。原因：'+error.message,{cause:error});failure.code='TRANSFER_ROLLBACK_FAILED';throw failure;}throw error;
      }
      for(const [surface,state]of pendingStates)if(surface.pendingViewState===state)surface.pendingViewState=null;
      this.layouts.set(layout.projectId, next);
      this.projectTerminals.layoutChanged(next);
      for(const move of staged){
        const s=move.surface;s.win=move.destination;s.windowId=move.destinationWindowId;
        if(s.kind==='document'&&s.relPath){const lease=this.leases.get(this.resource(s.projectId,s.relPath,s.documentSource));if(lease?.viewId===s.viewId)lease.windowId=s.windowId;}
        const target=this.windows.get(move.destinationWindowId);if(target)target.staging=Math.max(0,(target.staging||1)-1);
        s.wc.send('nozeli:workspace-control',{type:'host',...this.bootstrap(s)});
      }
      const result = { layout: next, windowId: r.windowId };
      this.requests.set(requestId, { input: JSON.stringify(payload), result }); if (this.requests.size > 512) this.requests.delete(this.requests.keys().next().value);
      try{await this.reconcile(next);}finally{for(const s of affected){s.transferring=false;s.held=recoveryHeld(s);if(!s.dead)s.wc.send('nozeli:workspace-control',{type:'transfer-hold',held:s.held});this.persistPendingViewState(s);}}
      this.projectVisibility(this.shell&&!this.shell.dead?this.shell.projectId:this.activeProjectId??layout.projectId);
      this.changed(next);
      for(const receipt of retained??[])if(receipt.sheetRecovery){
        const root=this.windows.get(r.windowId)??this.shell;
        if(!root||root.dead)continue;
        const notice={type:'sheet-draft-retained',projectId:next.projectId,...receipt.sheetRecovery};
        root.wc.send('nozeli:workspace-control',notice);
        for(const group of layoutGroups(next,root.windowId)){
          const active=this.surfaces.get(group.activeViewId);
          if(!active||active.dead)continue;
          if(active.ready)active.wc.send('nozeli:workspace-control',notice);
          else (active.pendingControls??=[]).push(notice);
        }
      }
      if(command.type==='open'&&command.view?.kind==='document'){
        // Honest open admission, decided OUTSIDE the serial queue after this
        // block returns: a fresh surface's own boot round-trips workspace.command
        // (restoreViewState) on this same queue, so waiting for content init in
        // here would deadlock the ready signal the wait needs.
        const fresh=[...this.surfaces.values()].filter(s=>s.role==='surface'&&!s.readOnly&&s.relPath===command.view.relPath&&sameDocumentSource(s.documentSource,command.view?.documentSource)&&!knownSurfaces.has(s.viewId));
        if(fresh.length)admission={surfaces:fresh,requestId};
      }
      if(command.type==='closeContent'){
        const prior=findView(layout,command.viewId),group=prior&&layoutGroups(next,prior.windowId).find(group=>group.id===prior.group.id),owner=group?.activeViewId&&this.surfaces.get(group.activeViewId);
        if(owner){const focus=()=>{if(!owner.dead&&owner.ready&&owner.view.getVisible()&&findView(this.layouts.get(layout.projectId),owner.viewId)?.group.activeViewId===owner.viewId){owner.returnFocus=null;owner.wc.focus();owner.wc.send('nozeli:workspace-control',{type:'focus-content'});}};owner.returnFocus=focus;focus();}
      }
      for(const move of staged){const target=this.windows.get(move.destinationWindowId);if(target&&!target.dead){target.wc.send('nozeli:workspace-control',{type:'surface-focus',viewId:move.surface.viewId,projectId:next.projectId});if(command.type==='detach'&&!target.win.isDestroyed?.())target.win.focus();}}
      return result;
    });
    if(admission){
      // Settled outside the project serial queue, reusing the flush readiness
      // settle: nozeli-content-ready (ready, or a retained draft) admits the
      // open; a terminal init failure — or a surface that died or never settled —
      // fails it honestly instead of reporting success, and the request-key cache
      // is purged so a replay can never answer that failure with success. No file
      // bytes are re-read — the surface reports its own init.
      try{
        for(const surface of admission.surfaces){
          if(surface.dead)throw fail('SURFACE_NOT_READY');
          if(!(surface.ready||surface.contentFailed))await new Promise((resolve,reject)=>{const generation=surface.generation,timer=setTimeout(()=>{for(const event of ['nozeli-content-ready','nozeli-init-settled'])surface.wc.removeListener(event,settled);reject(fail('SURFACE_NOT_READY'));},10000);const settled=()=>{clearTimeout(timer);for(const event of ['nozeli-content-ready','nozeli-init-settled'])surface.wc.removeListener(event,settled);surface.dead||surface.generation!==generation?reject(fail('SURFACE_CHANGED')):resolve();};surface.wc.once('nozeli-content-ready',settled);surface.wc.once('nozeli-init-settled',settled);});
          if(!surface.ready)throw fail(surface.initError?.code||'SURFACE_INIT_FAILED',surface.initError?.message||'内容面初始化未完成');
        }
      }catch(error){this.requests.delete(admission.requestId);throw error;}
    }
    return outcome;
  }
  persistPendingViewState(surface) {
    if(surface.dead||!surface.pendingViewState||surface.pendingStateFlight)return;
    surface.pendingStateFlight=this.serial(surface.projectId,async()=>{
      if(surface.dead||surface.transferring||!surface.pendingViewState)return;
      const layout=await this.layout(surface.projectId),state=surface.pendingViewState;
      if(!layout.views[surface.viewId])return;
      const next=reduceLayout(layout,{type:'restoreViewState',viewId:surface.viewId,viewState:state});next.revision=layout.revision;
      await this.persist(next);this.layouts.set(surface.projectId,next);
      if(surface.pendingViewState===state)surface.pendingViewState=null;
      this.changed(next);
    }).catch(error=>this.onError(error)).finally(()=>{surface.pendingStateFlight=null;});
  }
  async deliverDrawing(session,event){
    const projectId=session.projectId;
    const question=typeof event.card?.message==='string'?event.card.message.trim():'';
    if(question)event={...event,attachment:{...event.attachment,frozenText:question,note:'涂鸦问题：'+question}};
    const liveOwner=this.projectRecords(projectId).find(s=>s.kind==='conversation'&&!s.dead);
    if(liveOwner?.ready)await this.flush([liveOwner]);
    let alreadyDelivered=false;
    await this.serial(projectId,async()=>{
      const layout=await this.layout(projectId);let conversation=Object.values(layout.views).find(v=>v.kind==='conversation');
      if(!conversation){const next=reduceLayout(layout,{type:'open',view:{kind:'conversation',viewState:{draftOnly:true}}});conversation=Object.values(next.views).find(v=>v.kind==='conversation');await this.persist(next);this.layouts.set(projectId,next);}
      if(!liveOwner){conversation.viewState={...conversation.viewState,draftOnly:true};}
      const current=await this.layout(projectId),descriptor=current.views[conversation.id],state=descriptor.viewState??={},materials=state.conversationMaterials??{},frontdesk=materials.frontdesk??{pending:[],quote:null};
      const key='drawing-'+event.deliveryId;
      const delivered=frontdesk.deliveredDrawingIds??[];
      alreadyDelivered=delivered.includes(event.deliveryId);
      if(!alreadyDelivered){
        descriptor.viewState={...state,conversationMaterials:{...materials,frontdesk:{...frontdesk,pending:[...(frontdesk.pending??[]),{...event.attachment,key,deliveryId:event.deliveryId,status:'ok'}],deliveredDrawingIds:[...delivered,event.deliveryId]}},conversationInput:state.conversationInput??{projectId,target:'frontdesk'}};
        await this.persist(current);
      }
    });
    const saved=await this.layout(projectId),recipient=Object.values(saved.views).find(v=>v.kind==='conversation');
    if(alreadyDelivered){
      const owner=recipient&&this.surfaces.get(recipient.id);
      if(owner?.ready)owner.wc.send('nozeli:workspace-control',event);else if(owner)(owner.pendingControls??=[]).push(event);
      return;
    }
    if(this.shell?.projectId!==projectId||recipient?.viewState?.conversationInput?.target!=='frontdesk'){this.broadcast('nozeli:workspace-control',{type:'drawing-saved',projectId},projectId);return;}
    const root=this.windows.get(session.window.windowId)??this.shell,layout=await this.layout(projectId),conversation=Object.values(layout.views).find(v=>v.kind==='conversation');
    await this.command(root,{projectId,expectedRevision:layout.revision,requestKey:'drawing-open-'+event.deliveryId,command:{type:'activate',viewId:conversation.id}});
    const owner=this.surfaces.get(conversation.id);if(!owner)throw fail('DRAFT_UNAVAILABLE');
    if(owner.ready)owner.wc.send('nozeli:workspace-control',event);else(owner.pendingControls??=[]).push(event);
    owner.win.show();owner.wc.focus();
  }
  async closeWindow(r) {
    if (r.closePending) return;
    if(this.isolatedPreview?.holdsWindow(r.win))throw fail('TRANSFER_RECOVERY_REQUIRED','此窗口仍承载尚未确认回滚的报告正文；现场已保留。');
    if(r.staging||[...this.surfaces.values()].some(s=>s.windowId===r.windowId&&s.transferring))throw fail('TRANSFER_IN_PROGRESS');
    r.closePending = true;
    try {
      if (this.currentWindowCount() === 1) { await this.onClose(r); return; }
      await this.flush([r, ...[...this.surfaces.values()].filter(s=>s.windowId===r.windowId)]);
      for(const owner of this.projectRecords(r.projectId,r.windowId).filter(s=>s.kind==='web')){const closed=await this.onlineBrowser?.closeScope(owner);if(closed?.cancelled||closed?.closed===false)throw fail('WEB_CLOSE_CANCELLED','网页仍有未提交输入，已保留窗口。');}
      if (r.windowId !== 'main') {
        await this.serial(r.projectId, async () => {
          let next = await this.layout(r.projectId);
          for (const group of layoutGroups(next,r.windowId)) next=reduceLayout(next,{type:next.singleContent?'closePane':'closeGroup',groupId:group.id});
          // The window removal is atomic with this persist: a reconcile of any
          // layout that still lists the window would recreate it and undo the close.
          next.detached=next.detached.filter(window=>window.id!==r.windowId);delete next.maximized[r.windowId];
          await this.persist(next); this.layouts.set(r.projectId, next); await this.reconcile(next); this.changed(next);
        });
        r.closing = true; this.windows.delete(r.windowId); r.win.destroy();
      } else {
        // The navigation shell may close independently; detached project windows remain alive.
        for (const s of [...this.surfaces.values()].filter(s=>s.windowId==='main')) this.destroySurface(s);
        r.closing = true; this.windows.delete('main'); r.win.destroy();
      }
    } finally { r.closePending = false; }
  }
  async invoke(r, op, p = {}, openDeadline) {
    if(r.role==='demo-controls')return this.demoControls.invoke(r,op,p);
    if(r.role==='demo-hint')return this.demoControls.invoke(r,op,p);
    if(op.startsWith('workspace.reviewDiscussion.'))return this.reviewDiscussions.invoke(r,op,p,openDeadline);
    if(op==='workspace.demoControls.update')return this.demoControls.update(r,p.model);
    if(op==='workspace.demoControls.readyForPlay')return this.demoControls.readyForPlay(r,p.sessionId);
    if(op==='workspace.demoHint.update')return this.demoControls.hintUpdate(r,p.hint);
    if(op==='workspace.tex.companion'){
      if(r.role!=='surface'||r.kind!=='document'||!isProjectDocumentSource(r.documentSource)||p.projectId!==r.projectId||p.sourcePath!==r.relPath||! /\.tex$/i.test(r.relPath))throw fail('PROJECT_SCOPE_DENIED');
      return this.host.readFile(r.projectId,r.relPath.replace(/\.tex$/i,'.pdf'));
    }
    if (op === 'workspace.bootstrap') {
      await this.treeRecovery.journal.ensure(r);
      if(r.kind==='task-process'){const workspace=(await this.host.readState(r.projectId)).state?.workspace;r.taskWorkspace={...(Number.isFinite(workspace?.conversationFontSize)?{conversationFontSize:workspace.conversationFontSize}:{})};}
      return this.bootstrap(r);
    }
    if (op === 'workspace.closeProject') {
      if (r.role !== 'shell') throw fail('IPC_DENIED');
      return this.closeProject(p.projectId, {operationId:p.operationId});
    }
    if (op === 'workspace.recovery.list') {
      if (r.role !== 'shell') throw fail('IPC_DENIED');
      const cursor=p.cursor??null,storage=this.host.storage;
      if(cursor&&(typeof cursor!=='object'||cursor.schema!==1))throw fail('RECOVERY_CURSOR_INVALID');
      let project,projectsCursor=cursor?.projectsCursor??null;
      if(cursor?.projectId){
        project=await storage.requireRegistered(cursor.projectId);
        if(project.instanceId!==cursor.instanceId)throw fail('RECOVERY_CURSOR_STALE');
      }else{
        const projectPage=await storage.registeredProjectPage({cursor:projectsCursor,limit:1,maxBytes:8192});
        const row=projectPage.entries[0];if(!row)return {entries:[],nextCursor:null};
        project={...(row.value??row),id:row.id};projectsCursor=projectPage.nextCursor;
      }
      const descriptor={id:project.id,name:String(project.name??'').slice(0,512),removed:project.removed===true||project.removed===1};
      const nextProject=projectsCursor?{schema:1,projectsCursor}:null;
      const binding={schema:1,projectId:project.id,instanceId:project.instanceId,projectsCursor};
      if(cursor?.phase==='lifecycle'){
        const hold=storage.lifecycleHolds.get(project.id);
        return {entries:hold?[{project:descriptor,id:'lifecycle:'+hold.operationId,value:{projectId:project.id,recoveryKind:'lifecycle',operationId:hold.operationId,action:hold.action,needsCheck:true}}]:[],nextCursor:nextProject};
      }
      const page=await storage.recoveryPage(project.id,{cursor:cursor?.recordsCursor??null,limit:30,maxBytes:48*1024,purpose:'recovery-ui',prefixes:['workspace:','tree-operation:','managed:pending:','managed:object-pending:','managed:publication:'],pendingOnly:true});
      return {entries:page.entries.map(item=>({...item,version:page.version,project:descriptor})),nextCursor:page.nextCursor?{...binding,recordsCursor:page.nextCursor}:storage.lifecycleHolds.has(project.id)?{...binding,phase:'lifecycle'}:nextProject};
    }
    if(op==='workspace.recovery.detail'||op==='workspace.recovery.object'){
      if(r.role!=='shell'||typeof p.id!=='string'||! /^(workspace:|tree-operation:|managed:(pending:|object-pending:|publication:))/.test(p.id)||!Number.isSafeInteger(p.revision)||p.revision<1||typeof p.version!=='string'||! /^[a-f0-9]{64}$/.test(p.version))throw fail('IPC_DENIED');
      await this.host.requireRegisteredProject(p.projectId);
      const record=await this.host.storage.readRecoveryRecord(p.projectId,p.id,{revision:p.revision,version:p.version,maxBytes:8*1024*1024,purpose:'recovery-ui'});
      if(!record)throw fail('RECOVERY_RECORD_MISSING');
      if(op==='workspace.recovery.detail')return record;
      // Renderer chooses a receipt identity, not a digest authority. Every
      // material read resolves through this exact retained record revision.
      const {recoveryReference}=await import('./recovery-export.mjs');
      const reference=recoveryReference(record.value,p);
      const bytes=await readManagedObject(this.host.storage,p.projectId,reference.digest,{maxBytes:1024*1024});
      return {bytes:{encoding:'base64',byteLength:bytes.length,data:bytes.toString('base64')}};
    }
    if (op === 'workspace.recovery') return this.saveRecovery(r, p);
    if(op.startsWith('workspace.layouts.')){
      if(r.role==='surface'||p.projectId!==r.projectId)throw fail('IPC_DENIED');
      if(op.endsWith('.list'))return this.namedLayouts.list(r.projectId);
      if(op.endsWith('.save')){await this.flush(this.projectRecords(r.projectId));return this.namedLayouts.save(r.projectId,p.name,await this.layout(r.projectId));}
      if(op.endsWith('.rename'))return this.namedLayouts.rename(r.projectId,p.name,p.newName);
      if(op.endsWith('.delete'))return this.namedLayouts.delete(r.projectId,p.name);
      if(op.endsWith('.load')){const saved=await this.namedLayouts.load(r.projectId,p.name),current=await this.layout(r.projectId);return this.command(r,{projectId:r.projectId,expectedRevision:current.revision,requestKey:randomUUID(),command:{type:'restoreLayout',layout:saved}});}
      throw fail('UNKNOWN_OP');
    }
    if(op==='workspace.document.snapshot'){
      if((r.treeRecoveryHolds?.size||r.readOnly)&&r.role==='surface'&&r.kind==='document'){
        const retained=await this.readDocument(r,p);
        if(retained.treeRecoveryRetained&&['word','sheet','ppt'].includes(retained.kind))return retained;
      }
      if(p.projectId!==r.projectId||r.role==='surface'&&(p.relPath!==r.relPath||!sameDocumentSource(this.payloadSource(p),r.documentSource)))throw fail('PROJECT_SCOPE_DENIED');const snapshotSource=this.payloadSource(p);return this.buffers.get(this.resource(r.projectId,p.relPath,snapshotSource))??(r.role==='surface'&&r.kind==='document'?await this.readDocument(r,p):await this.host.readFile(r.projectId,p.relPath,snapshotSource));
    }
    if(op==='workspace.document.publish'){
      const lease=this.leases.get(this.resource(r.projectId,r.relPath,r.documentSource));if(r.role!=='surface'||r.readOnly||p.projectId!==r.projectId||p.relPath!==r.relPath||!sameDocumentSource(this.payloadSource(p),r.documentSource)||lease?.viewId!==r.viewId||lease.generation!==r.generation)throw fail('EDIT_LEASE_DENIED');if(p.text!==undefined&&(typeof p.text!=='string'||Buffer.byteLength(p.text)>8*1024*1024))throw fail('INVALID_BUFFER');
      if(p.model!==undefined&&(!p.model||typeof p.model!=='object'||Buffer.byteLength(JSON.stringify(p.model))>32*1024*1024))throw fail('INVALID_BUFFER');
      const key=this.resource(r.projectId,r.relPath,r.documentSource),previous=this.buffers.get(key),value={projectId:r.projectId,relPath:r.relPath,...(r.documentSource!==undefined?{documentSource:structuredClone(r.documentSource)}:{}),resourceId:r.resourceId,text:p.text,model:p.model??previous?.model,dirty:p.dirty===true,missing:p.missing===true,digest:p.digest,kind:p.kind,revision:(previous?.revision??0)+1,sourceViewId:r.viewId};this.buffers.set(key,value);
      if(previous?.text!==value.text||previous?.missing!==value.missing||previous?.dirty!==value.dirty)for(const slot of this.isolatedPreview?.slots.values()??[])if(slot.projectId===r.projectId&&isProjectDocumentSource(r.documentSource)&&slot.profile==='offlineDevelopment')this.isolatedPreview.emit(slot,'buffers-changed',{relPath:r.relPath});
      const layout=this.layouts.get(r.projectId);if(layout?.views[r.viewId]){layout.views[r.viewId].viewState={...layout.views[r.viewId].viewState,documentStatus:{dirty:value.dirty,missing:value.missing,readOnly:false}};if(value.dirty)layout.views[r.viewId].preview=false;}
      for(const surface of this.projectRecords(r.projectId))if(surface.relPath===r.relPath&&sameDocumentSource(surface.documentSource,r.documentSource)&&surface.viewId!==r.viewId&&surface.readOnly&&!surface.dead)surface.wc.send('nozeli:workspace-control',{type:'document-buffer',...value,model:p.model});if(layout)this.changed(layout);return {revision:value.revision};
    }
    if(op==='workspace.settings')return this.serial('settings:'+r.projectId,async()=>{
      if(!r.projectId||p.projectId!==r.projectId||!p.workspace||typeof p.workspace!=='object'||Object.keys(p.workspace).some(key=>!['fontSize','conversationFontSize','readingWidth','confirmationSkips'].includes(key)))throw fail('INVALID_SETTINGS');
      const skips=p.workspace.confirmationSkips;
      if(Object.entries(p.workspace).some(([key,value])=>key!=='confirmationSkips'&&!Number.isFinite(value))||skips!==undefined&&(!skips||typeof skips!=='object'||Array.isArray(skips)||Object.entries(skips).some(([key,value])=>!['closeDocument','closeCompare','removeTag','deleteNote'].includes(key)||typeof value!=='boolean'))||p.projectSettings!==undefined&&(!p.projectSettings||Object.keys(p.projectSettings).some(key=>key!=='focusMode')||typeof p.projectSettings.focusMode!=='boolean'))throw fail('INVALID_SETTINGS');
      const prior=(await this.host.readState(r.projectId)).state??{};
      const value=await this.host.writeState(r.projectId,{...prior,workspace:{...prior.workspace,...p.workspace},projectSettings:p.projectSettings??prior.projectSettings});
      for(const record of this.projectRecords(r.projectId))if(record.kind==='task-process')record.taskWorkspace={conversationFontSize:value.state.workspace.conversationFontSize};
      this.broadcast('nozeli:workspace-control',{type:'settings',projectId:r.projectId,workspace:value.state.workspace,projectSettings:value.state.projectSettings},r.projectId);return value;
    });
    if (op === 'workspace.ready') {
      // Reapply after the renderer exists: a hidden WCV otherwise retains hidden
      // page visibility despite the constructor preference, blocking PDF.js rAF.
      if(r.role==='surface'&&p.contentReady!==true)r.wc.setBackgroundThrottling(false);
      if(p.contentReady===true&&p.contentFailed===true)throw fail('INVALID_READY','contentReady 与 contentFailed 不能同时为真。');
      const contentScoped=r.role==='surface'||r.role==='review-discussion';
      r.ready=!contentScoped||p.contentReady===true;
      // A terminal init failure keeps its error and stays business-not-ready;
      // it only unlocks the retention flush, never content readiness.
      if(contentScoped&&!r.ready&&p.contentFailed===true)r.contentFailed=true,r.initError={code:p.error?.code||'SURFACE_INIT_FAILED',message:String(p.error?.message||'工作面初始化未完成')};
      else if(contentScoped&&r.ready)r.contentFailed=false,r.initError=null;
      r.readyResolve?.();const result=this.bootstrap(r);const layout=this.layouts.get(r.projectId);
      if(r.ready)r.loading=false;
      if(r.ready)r.wc.emit('nozeli-content-ready');
      else if(r.contentFailed)r.wc.emit('nozeli-init-settled');
      if(r.ready)r.returnFocus?.();
      if(layout)this.changed(layout);if(r.ready){for(const control of r.pendingControls||[]){if(control.type==='tex-source-locate'&&(control.generation!==r.generation||control.projectId!==r.projectId||control.relPath!==r.relPath||!layout||findView(layout,r.viewId)?.group.activeViewId!==r.viewId))continue;r.wc.send('nozeli:workspace-control',control);}r.pendingControls=[];}return result;
    }
    if(op==='workspace.activated'){
      if(r.role!=='shell'||p.projectId!==r.projectId)throw fail('PROJECT_SCOPE_DENIED');
      r.wc.emit('nozeli-project-activated',r.projectId);return {activated:true};
    }
    if(op==='workspace.focus'){
      if(r.role==='surface')throw fail('IPC_DENIED');const layout=await this.layout(r.projectId),found=findView(layout,p.viewId);if(!found||found.windowId!==r.windowId)throw fail('IPC_DENIED');const surface=this.surfaces.get(p.viewId);if(!surface||surface.dead||surface.contentFailed)throw fail('SURFACE_NOT_READY');
      const documentTrigger=p.target==='document-layout-trigger'&&['document','diff'].includes(surface.kind);
      // closeContent-style lifecycle handoff: a freshly opened surface is often not
      // ready yet or still occluded by the asking dialog, so park the focus on the
      // record; the existing ready/bounds returnFocus hooks fire it once — and only
      // while — the surface is ready, visible and still its pane's active view. The
      // deadline drops a request nothing satisfied instead of firing it stale.
      const projectId=layout.projectId,deadline=Date.now()+15000;
      const focus=()=>{
        if(Date.now()>deadline||r.dead||surface.windowId!==r.windowId||r.projectId!==projectId){surface.returnFocus=null;return;}
        if(!surface.dead&&surface.ready&&surface.view.getVisible()&&findView(this.layouts.get(projectId),surface.viewId)?.group.activeViewId===surface.viewId){
          surface.returnFocus=null;
          surface.wc.focus();
          surface.wc.send('nozeli:workspace-control',{type:documentTrigger?'focus-document-layout-trigger':'focus-content'});
        }
      };
      surface.returnFocus=focus;focus();return {};
    }
    if (op === 'workspace.displayView.read' || op === 'workspace.displayView.write') {
      if (!r.projectId || p.projectId !== r.projectId) throw fail('PROJECT_SCOPE_DENIED');
      const projectId=r.projectId, project = await this.host.storage.requireRegistered(projectId), input = p.key;
      if(r.discussionRow?.workMode&&r.discussionRow.projectInstanceId!==project.instanceId)throw fail('PROJECT_SCOPE_DENIED');
      if (!input || !['annotation','snapshot','review','web','task-process'].includes(input.ownerKind) || typeof input.ownerId !== 'string' || !input.ownerId || input.ownerId.length > 16384 || typeof input.surfaceId !== 'string' || input.surfaceId !== (r.role==='review-discussion'?r.discussionRow.ownerSurfaceId:r.viewId || r.windowId || r.role)) throw fail('INVALID_DISPLAY_KEY');
      const key = {projectInstanceId:project.instanceId,ownerKind:input.ownerKind,ownerId:input.ownerId,surfaceId:input.surfaceId};
      const storageKey = 'display-view:' + JSON.stringify(key);
      this.displayViewWrites ||= new Map();
      const previous = this.displayViewWrites.get(storageKey) || Promise.resolve();
      const flight = previous.catch(() => {}).then(async () => {
        if(r.dead || r.projectId !== projectId)throw fail('PROJECT_SCOPE_DENIED');
        const record = await this.host.storage.getLocal(projectId, storageKey);
        const current = record ? record.state ?? record : null;
        if (op === 'workspace.displayView.read') return {key,state:current};
        const next = p.next;
        if (!next || !(next.schema === 1 || next.schema === 2 && next.placement?.space === 'source-page') || !Number.isSafeInteger(p.expectedRevision) || p.expectedRevision < 0 || !['auto','manual'].includes(next.placement?.mode) || next.placement.mode === 'manual' && ![next.placement.x,next.placement.y].every(Number.isFinite) || next.size !== null && (!next.size || ![next.size.width,next.size.height].every(n => Number.isFinite(n) && n > 0)) || typeof next.collapsed !== 'boolean' || typeof next.hidden !== 'boolean') throw fail('INVALID_DISPLAY_VIEW');
        if (current && (!(current.schema === 1 || current.schema === 2 && current.placement?.space === 'source-page') || !Number.isSafeInteger(current.revision) || current.revision < 0 || !['auto','manual'].includes(current.placement?.mode) || current.placement.mode === 'manual' && ![current.placement.x,current.placement.y].every(Number.isFinite) || current.size !== null && (!current.size || ![current.size.width,current.size.height].every(n => Number.isFinite(n) && n > 0)) || typeof current.collapsed !== 'boolean' || typeof current.hidden !== 'boolean')) throw fail('DISPLAY_SCHEMA_UNKNOWN','展示记录版本未知或损坏，原记录已保留。');
        if ((current?.revision || 0) !== p.expectedRevision) return {conflict:true,current};
        const state = {schema:next.schema,revision:p.expectedRevision+1,placement:next.placement,size:next.size,collapsed:next.collapsed,hidden:next.hidden};
        if(r.dead || r.projectId !== projectId)throw fail('PROJECT_SCOPE_DENIED');
        const sourcePageMigration=record?.sourcePageMigration??(current&&current.schema!==2&&next.schema===2?current:null);
        await this.host.storage.putLocal(projectId, storageKey, {key,state,legacy:record?.legacy ?? p.legacy ?? null,...(sourcePageMigration?{sourcePageMigration}:{})});
        return {revision:state.revision};
      });
      this.displayViewWrites.set(storageKey, flight);
      try { return await flight; } finally { if (this.displayViewWrites.get(storageKey) === flight) this.displayViewWrites.delete(storageKey); }
    }
    if (op === 'workspace.project') return this.bindProject(r, p.projectId);
    if (op === 'workspace.snapshot') return { layout: await this.layout(p.projectId), windowId: r.windowId };
    if(op==='workspace.resumeTreeSource')return this.treeRecovery.resume(r,p);
    if(op==='workspace.openTreeDestination')return this.treeRecovery.openDestination(r,p);
    if(op==='workspace.recoverResource'){
      if(r.role!=='surface'||p.projectId!==r.projectId||p.relPath!==r.relPath)throw fail('PROJECT_SCOPE_DENIED');
      return this.serial(r.projectId,async()=>{
        if(!r.recoveryHeld||!r.missingDigest||r.treeRecoveryHolds?.size||r.previewRecoveryFailed)throw fail('RECOVERY_UNAVAILABLE','This surface has no verified missing-resource baseline.');
        if(r.transferring||r.syncHolds?.size)throw fail('TRANSFER_IN_PROGRESS');
        const generation=r.generation,relPath=r.relPath,digest=r.missingDigest;
        const file=await this.host.readFile(r.projectId,relPath);
        if(r.dead||r.generation!==generation||r.relPath!==relPath)throw fail('SURFACE_CHANGED');
        if(file.diskPresent===false||typeof file.digest!=='string'||!file.digest)throw fail('RESOURCE_MISSING','Restore the original file before resuming editing.');
        if(file.digest!==digest)throw fail('CONFLICT','The restored path contains different content; the retained reader remains read-only.');
        r.recoveryHeld=false;r.held=false;delete r.missingDigest;
        r.wc.send('nozeli:workspace-control',{type:'transfer-hold',held:false});
        return file;
      });
    }
    if (op === 'workspace.command') {
      if(r.role==='surface'&&p.command?.type==='restoreViewState'&&r.transferring){if(p.command.viewId!==r.viewId)throw fail('IPC_DENIED');r.pendingViewState=p.command.viewState;return {layout:await this.layout(r.projectId),windowId:r.windowId};}
      return this.command(r,p);
    }
    if (op === 'workspace.bounds') {
      if (r.role === 'surface' || p.windowId !== r.windowId) throw fail('IPC_DENIED');
      const {projectId,generation}=r;
      // Electron can dispatch the outgoing document's IPC after did-start-navigation.
      if(p.navigationGeneration!==undefined&&p.navigationGeneration!==generation)return {stale:true};
      const layout = await this.layout(projectId), groups = layoutGroups(layout, r.windowId);
      // A previous document's pending bounds must not advance the new document's sequence.
      if(r.dead||r.generation!==generation||r.projectId!==projectId)return {stale:true};
      if(p.layoutRevision!==undefined&&p.layoutRevision!==layout.revision){this.changed(layout);return {stale:true};}
      if(p.sequence!==undefined){if(!Number.isSafeInteger(p.sequence)||p.sequence<1)throw fail('INVALID_BOUNDS');if(p.sequence<=(r.boundsSequence??0))return {stale:true};}
      const [currentWidth,currentHeight]=r.win.getContentSize();
      // DOM measurements are CSS pixels; WebContentsView bounds are native DIP.
      // Chromium page zoom is independent of both OS scale and document zoom.
      const zoom=r.wc.getZoomFactor?.()||1;
      const nativeRect=rect=>rect&&Object.fromEntries(['x','y','width','height'].map(key=>[key,rect[key]*zoom]));
      if(p.viewport&&(Math.abs(p.viewport.width*zoom-currentWidth)>zoom||Math.abs(p.viewport.height*zoom-currentHeight)>zoom)){
        r.wc.send('nozeli:workspace-control',{type:'viewport-changed',width:currentWidth,height:currentHeight});return {stale:true};
      }
      if(p.sequence!==undefined)r.boundsSequence=p.sequence;
      for (const surface of this.projectRecords(r.projectId, r.windowId)) {
        const item = p.groups?.find(item => item.viewId === surface.viewId && groups.some(g => g.id === item.groupId && g.activeViewId === surface.viewId));
        const rect = nativeRect(item?.rect);
        const [width, height] = r.win.getContentSize();
        const valid = rect && ['x','y','width','height'].every(k => Number.isFinite(rect[k])) && rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0 && rect.x + rect.width <= width + 1 && rect.y + rect.height <= height + 1;
        const occluded=valid&&Array.isArray(p.overlayRects)&&p.overlayRects.map(nativeRect).some(b=>b&&['x','y','width','height'].every(k=>Number.isFinite(b[k]))&&b.width>0&&b.height>0&&b.x<rect.x+rect.width&&b.x+b.width>rect.x&&b.y<rect.y+rect.height&&b.y+b.height>rect.y);
        const bounds=valid?Object.fromEntries(Object.entries(rect).map(([k,v])=>[k,Math.round(v)])):null;
        const visible=!!valid && !p.overlay && !occluded && (surface.ready || surface.contentFailed) && ![...this.drags.values()].some(d=>d.projectId===r.projectId&&d.source!==surface&&!(d.root.role==='detached'&&d.root.windowId===r.windowId));
        applyViewGeometry(surface.view,bounds,visible);
        for(const slot of this.isolatedPreview?.slots.values()??[])if(slot.scope===surface)this.isolatedPreview.bounds(slot,slot.bounds);
        this.onlineBrowser?.refreshScope(surface);
        this.reviewDiscussions?.refreshScope(surface);
        surface.returnFocus?.();
      }
      this.demoControls.raise();
      return {};
    }
    if (op === 'workspace.control') {
      if(r.kind==='task-process'&&['open-file','report'].includes(p.type))return this.taskMaterial(r,p);
      if(p.type==='task-workspace'){
        if(!(r.role==='shell'||r.role==='surface'&&['conversation','task-process'].includes(r.kind)))throw fail('IPC_DENIED');
        const validId=id=>typeof id==='string'&&id.length>0&&id.length<=512&&!/[\x00-\x1f]/.test(id);
        if(p.projectId!==r.projectId||!['process','overview','locate','inspect'].includes(p.action)||Object.keys(p).some(key=>!['type','action','projectId','workId','sourceJobId','section','messageId'].includes(key))||!validId(p.workId)&&!validId(p.sourceJobId)||p.workId!==undefined&&!validId(p.workId)||p.sourceJobId!==undefined&&!validId(p.sourceJobId)||p.messageId!==undefined&&(!validId(p.messageId)||p.action!=='process')||p.action==='inspect'&&!['details','report','control','versions','request'].includes(p.section)||p.action!=='inspect'&&p.section!==undefined)throw fail('INVALID_COMMAND');
        const projectId=r.projectId,generation=r.generation,taskScope={...(p.workId!==undefined?{workId:p.workId}:{}),...(p.sourceJobId!==undefined?{sourceJobId:p.sourceJobId}:{})};
        if(r.kind==='task-process'&&taskResourceId(projectId,taskScope)!==this.layouts.get(projectId)?.views[r.viewId]?.resourceId)throw fail('TIMELINE_SCOPE');
        await this.taskSource(projectId,taskScope);
        const assertSender=()=>{if(r.dead||r.projectId!==projectId||r.generation!==generation)throw fail('PROJECT_SCOPE_DENIED');};assertSender();
        if(['process','overview'].includes(p.action))return this.openTaskProcess(r,taskScope,p.messageId,p.action);
        const owner=p.action==='locate'?this.projectRecords(projectId).find(row=>!row.dead&&row.kind==='conversation'):this.shell;
        if(!owner)return {routed:false};
        if(owner.dead||owner.projectId!==projectId)throw fail('PROJECT_SCOPE_DENIED');
        if(p.action==='locate'){
          const layout=await this.layout(projectId),root=this.windows.get(owner.windowId);
          if(!layout.views[owner.viewId]||!root||root.dead)throw fail('NO_ACTIVE_VIEW');
          await this.command(root,{projectId,expectedRevision:layout.revision,requestKey:randomUUID(),command:{type:'activate',viewId:owner.viewId}});
        }
        assertSender();if(owner.dead||owner.projectId!==projectId)throw fail('PROJECT_SCOPE_DENIED');
        if(owner.ready)owner.wc.send('nozeli:workspace-control',p);else(owner.pendingControls??=[]).push(p);
        owner.win.show();owner.win.focus();if(owner.ready)owner.wc.focus();return {routed:true};
      }
      if(p.type==='open-settings'){
        if(!isSettingsSection(p.section))throw fail('INVALID_SETTINGS');
        if((!this.shell||this.shell.dead)&&this.restoreShell)await this.restoreShell();
        if(!this.shell||this.shell.dead)throw fail('MAIN_WINDOW_UNAVAILABLE');
        const control={type:'open-settings',section:p.section,projectId:r.projectId};if(this.shell.ready)this.shell.wc.send('nozeli:workspace-control',control);else(this.shell.pendingControls??=[]).push(control);this.shell.win.show();this.shell.win.focus();return {};
      }
      if(p.type==='document-window-toggle'){
        const root=this.windows.get(r.windowId);
        if(r.role!=='surface'||!['document','diff'].includes(r.kind)||!root||root.dead||root.projectId!==r.projectId||p.windowId!==r.windowId)throw fail('IPC_DENIED');
        const available=()=>!root.dead&&!root.projectHidden&&root.win.isVisible()&&!root.win.isMinimized()&&!r.dead&&!r.transferring&&!r.held&&r.windowId===p.windowId&&r.view.getVisible();
        if(!available())throw fail('IPC_DENIED');
        const layout=await this.layout(r.projectId);
        const location=findView(layout,r.viewId);
        if(!available()||location?.windowId!==r.windowId||location.group.activeViewId!==r.viewId)throw fail('LAYOUT_STALE');
        const mainGroups=r.windowId==='main'?null:layoutGroups(layout,'main');
        const command=mainGroups
          ? {type:'dock',windowId:r.windowId,targetGroupId:(mainGroups.find(group=>!group.activeViewId)||mainGroups.at(-1))?.id}
          : {type:'floatOpen',viewId:r.viewId};
        return this.command(root,{projectId:r.projectId,expectedRevision:layout.revision,requestKey:randomUUID(),command});
      }
      if(p.type==='conversation-layout-menu'||p.type==='document-layout-menu'){
        const root=this.windows.get(r.windowId);
        const allowed=p.type==='conversation-layout-menu'?r.kind==='conversation':['document','diff'].includes(r.kind);
        if(r.role!=='surface'||!allowed||!root||root.dead||root.projectId!==r.projectId||!r.view.getVisible()||!Number.isFinite(p.x)||!Number.isFinite(p.y))throw fail('IPC_DENIED');
        const b=r.view.getBounds(),zoom=r.wc.getZoomFactor?.()||1,rootZoom=root.wc.getZoomFactor?.()||1;
        root.wc.focus();root.wc.send('nozeli:workspace-control',{type:p.type,projectId:r.projectId,viewId:r.viewId,clientX:(b.x+Math.max(0,Math.min(b.width,p.x*zoom)))/rootZoom,clientY:(b.y+Math.max(0,Math.min(b.height,p.y*zoom)))/rootZoom});return {};
      }
      if(p.type==='pane-resize'){
        if(r.role==='surface')throw fail('IPC_DENIED');r.resizing=p.active===true;
        for(const surface of this.projectRecords(r.projectId,r.windowId))surface.wc.send('nozeli:workspace-control',{type:'pane-resize-session',active:r.resizing});return {};
      }
      if(p.type==='pane-pointer'){
        if(r.role!=='surface')throw fail('IPC_DENIED');const root=this.windows.get(r.windowId);if(!root||root.projectId!==r.projectId||!root.resizing)return {};
        if(!['pointermove','pointerup','pointercancel'].includes(p.eventType))throw fail('INVALID_COMMAND');const b=r.view.getBounds();
        if(p.eventType!=='pointercancel'&&(!Number.isFinite(p.clientX)||!Number.isFinite(p.clientY)))throw fail('INVALID_COMMAND');
        const rootZoom=root.wc.getZoomFactor?.()||1,surfaceZoom=r.wc.getZoomFactor?.()||1;
        root.wc.send('nozeli:workspace-control',{type:'pane-pointer',eventType:p.eventType,buttons:p.buttons,clientX:(b.x+(p.clientX??0)*surfaceZoom)/rootZoom,clientY:(b.y+(p.clientY??0)*surfaceZoom)/rootZoom});return {};
      }
      if(p.type==='window-control'){
        if(!['shell','detached','surface'].includes(r.role))throw fail('IPC_DENIED');
        if(p.action==='state'){
          const bounds=r.win.getBounds(),[width,height]=r.win.getContentSize(),chrome=this.windows.get(r.windowId)?.wc??r.wc;
          return {bounds:{...bounds,windowState:r.win.isFullScreen()?'fullscreen':r.win.isMaximized()?'maximized':r.win.isMinimized()?'minimized':'normal'},contentSize:{width,height},chromeZoomFactor:chrome.getZoomFactor?.()||1,workArea:this.screen.getDisplayMatching(bounds).workArea};
        }
        if(p.action==='minimize')r.win.minimize();
        else if(p.action==='maximize'){if(r.win.isMaximized())r.win.unmaximize();else r.win.maximize();}
        else if(p.action==='fullscreen')r.win.setFullScreen(typeof p.enabled==='boolean'?p.enabled:!r.win.isFullScreen());
        else if(p.action==='resize'){
          if(!Number.isSafeInteger(p.width)||!Number.isSafeInteger(p.height)||p.width<320||p.height<240||p.width>16384||p.height>16384)throw fail('INVALID_BOUNDS');
          r.win.setContentSize(p.width,p.height);
        }
        else if(p.action==='close')r.win.close();
        else throw fail('INVALID_COMMAND');
        return {};
      }
      const layout = await this.layout(r.projectId);
      if(p.type==='tex-source-open'){
        if(r.role!=='surface'||r.kind!=='document'||!isProjectDocumentSource(r.documentSource)||! /\.tex$/i.test(r.relPath)||p.projectId!==r.projectId)throw fail('PROJECT_SCOPE_DENIED');
        const {relPath,sourceDigest,line,column,selectLine}=p;
        const extension=selectLine===true?/\.(?:tex|sty|cls)$/i:/\.tex$/i;
        if(typeof relPath!=='string'||!extension.test(relPath)||typeof sourceDigest!=='string'||! /^[a-f0-9]{64}$/.test(sourceDigest)||!Number.isSafeInteger(line)||line<1||!Number.isSafeInteger(column)||column<1||(selectLine!==undefined&&selectLine!==true))throw fail('INVALID_COMMAND');
        const {projectId,generation}=r,source=findView(layout,r.viewId),root=source&&this.windows.get(source.windowId);
        if(!root||root.dead||r.dead||root.projectId!==projectId||source.group.activeViewId!==r.viewId)throw fail('NO_ACTIVE_VIEW');
        const result=await this.command(root,{projectId,expectedRevision:layout.revision,requestKey:randomUUID(),command:{type:'open',groupId:source.group.id,view:{kind:'document',relPath}}});
        if(r.dead||r.projectId!==projectId||r.generation!==generation)throw fail('PROJECT_SCOPE_DENIED');
        const viewId=Object.values(result.layout.views).find(view=>view.kind==='document'&&!view.readOnly&&view.relPath===relPath&&isProjectDocumentSource(view.documentSource))?.id;
        const target=this.surfaces.get(viewId),current=findView(this.layouts.get(projectId),viewId);
        if(!target||target.dead||target.projectId!==projectId||target.relPath!==relPath||!isProjectDocumentSource(target.documentSource)||current?.group.activeViewId!==viewId)throw fail('NO_ACTIVE_VIEW');
        const locator={type:'tex-source-locate',projectId,viewId,relPath,sourceDigest,line,column,selectLine:selectLine===true,generation:target.generation};
        if(target.ready)target.wc.send('nozeli:workspace-control',locator);else(target.pendingControls??=[]).push(locator);
        return {};
      }
      if(p.type==='focus-document-owner'){if(r.role==='surface'&&p.relPath!==r.relPath)throw fail('PROJECT_SCOPE_DENIED');const focusSource=this.payloadSource(p);if(r.role==='surface'&&!sameDocumentSource(focusSource,r.documentSource))throw fail('PROJECT_SCOPE_DENIED');const lease=this.leases.get(this.resource(r.projectId,p.relPath,focusSource)),owner=lease&&this.surfaces.get(lease.viewId);if(!owner)throw fail('NO_ACTIVE_VIEW');const root=this.windows.get(owner.windowId);if(!root)throw fail('NO_ROOT');await this.command(root,{projectId:r.projectId,expectedRevision:layout.revision,requestKey:randomUUID(),command:{type:'activate',viewId:owner.viewId}});owner.win.show();owner.win.focus();owner.wc.focus();owner.wc.send('nozeli:workspace-control',{type:'focus-content'});return {};}
      if(p.type==='conversation-action'){
        const projectId=r.projectId,generation=r.generation;
        // Frontdesk-only boundary: stale worker/orchestrator targets carried
        // from an older frame are refused before any target-specific startup
        // (no worker wake, no layout mutation); history and drafts stay put.
        if(p.target!==undefined&&p.target!=='frontdesk')throw fail('CONVERSATION_TARGET_REJECTED','主对话只连接前台；原 Worker 会话入口已关闭，历史与草稿保留在原处。');
        await this.requireConversation(projectId,'frontdesk',{notify:p.action!=='prepare'});
        if(r.dead||r.projectId!==projectId||r.generation!==generation)throw fail('PROJECT_SCOPE_DENIED');
        const current=await this.layout(projectId);
        const conversation=Object.values(current.views).find(v=>v.kind==='conversation');
        if(conversation?.viewState?.draftOnly){conversation.viewState={...conversation.viewState,draftOnly:false};await this.persist(current);const live=this.surfaces.get(conversation.id);if(live)live.wc.send('nozeli:workspace-control',{type:'drawing-connect',projectId});}
        if(conversation){const live=this.surfaces.get(conversation.id);if(live){live.conversationAdmitted=true;live.conversationDisconnected=false;live.conversationTarget='frontdesk';}}
        if(p.action==='prepare'){if(this.guidedDemo?.isDemo(projectId))return {projectId,target:'frontdesk',ready:true,demo:true,source:'demo-fixture'};r.drawingConversationProject=projectId;return {projectId,target:'frontdesk',ready:true};}
        const root=this.windows.get(r.windowId)||this.windows.get('main');if(!root)throw fail('NO_ROOT');
        const localGroups=layoutGroups(current,root.windowId),source=r.role==='surface'?findView(current,r.viewId)?.group:null;
        const target=p.groupId?localGroups.find(g=>g.id===p.groupId):source||localGroups[0];
        if(!target)throw fail('INVALID_GROUP');
        const found=conversation&&findView(current,conversation.id);
        const action=conversation?(p.groupId&&found&&found.group.id!==target.id?{type:'move',viewId:conversation.id,targetGroupId:target.id}:{type:'activate',viewId:conversation.id,groupId:target.id}):{type:'open',groupId:target.id,view:{kind:'conversation'}};
        const result=await this.command(root,{projectId,expectedRevision:current.revision,requestKey:randomUUID(),command:action});
        const owner=this.surfaces.get(Object.values(result.layout.views).find(v=>v.kind==='conversation').id);if(!owner)throw fail('NO_ACTIVE_VIEW');
        owner.conversationAdmitted=true;owner.conversationDisconnected=false;owner.conversationTarget='frontdesk';
        if(owner.ready)owner.wc.send('nozeli:workspace-control',p);else(owner.pendingControls??=[]).push(p);owner.win.show();owner.win.focus();return {};
      }
      if(r.role==='surface'){
        const root=this.windows.get(r.windowId)||this.windows.get('main');if(!root)throw fail('NO_ROOT');root.wc.send('nozeli:workspace-control',{...p,sourceViewId:r.viewId,projectId:r.projectId});return {};
      }
      // open-file is shell-routed navigation: the first document of a project
      // must open even when no content view is active yet. Non-surface
      // senders keep the request; surfaces already forwarded it above.
      if(p.type==='open-file'){
        if(r.role==='surface'){const root=this.windows.get(r.windowId)||this.windows.get('main');if(!root||root.dead)throw fail('NO_ROOT');root.wc.send('nozeli:workspace-control',{...p,sourceViewId:r.viewId,projectId:r.projectId});return {};}
        if(typeof p.relPath!=='string'||!p.relPath)throw fail('INVALID_COMMAND');
        this.payloadSource(p);
        r.wc.send('nozeli:workspace-control',{...p,projectId:r.projectId});return {};
      }
      const group=layoutGroups(layout,r.windowId).find(g=>g.activeViewId),surface=this.surfaces.get(p.viewId||group?.activeViewId);
      if(!surface||surface.projectId!==r.projectId)throw fail('NO_ACTIVE_VIEW');surface.wc.send('nozeli:workspace-control',p);return {};
    }
    if (op === 'workspace.windows.list') return [...this.windows.values()].filter(w => w.projectId === r.projectId).map(w => ({ id:w.windowId, nativeWindowId:w.win.id,projectId:w.projectId,visible:!w.projectHidden&&typeof w.win.isVisible==='function'?w.win.isVisible():!w.projectHidden,projectHidden:!!w.projectHidden,surfaces:this.projectRecords(w.projectId,w.windowId).map(s=>({viewId:s.viewId,webContentsId:s.wc.id,relPath:s.relPath,visible:s.view.getVisible?.()??null,bounds:s.view.getBounds()})) }));
    if (op === 'workspace.windows.focus' || op === 'workspace.windows.recall' || op === 'workspace.windows.topmost') {
      const w = this.windows.get(p.windowId); if (!w || w.projectId !== r.projectId) throw fail('IPC_DENIED');
      if (op.endsWith('recall')) w.win.setBounds(restoreBounds(w.win.getBounds(), this.screen));
      if (op.endsWith('topmost')) {
        if (w.windowId === 'main') throw fail('INVALID_WINDOW');
        const layout = await this.layout(r.projectId);
        await this.command(r, { projectId:r.projectId, expectedRevision:layout.revision, requestKey:randomUUID(), command:{type:'windowBounds',windowId:w.windowId,boundsDip:w.win.getBounds(),alwaysOnTop:!!p.value} });
        w.win.setAlwaysOnTop(!!p.value);
      }
      w.win.show(); w.win.focus(); return {};
    }
    if (op.startsWith('workspace.drag.')) return this.drag(r, op, p);
    throw fail('UNKNOWN_OP');
  }
  finishDrag(sessionId, d, cancelled = false) {
    if(this.drags.get(sessionId)!==d)return;
    clearTimeout(d.timer);
    this.drags.delete(sessionId);
    this.broadcast('nozeli:workspace-control',{type:'drag-ended',sessionId},d.projectId);
  }
  cancelDrags(record) {
    for(const [id,d] of this.drags){
      // Docking can destroy the source window; the ending command owns its final visibility broadcast.
      if(d.source===record){if(!d.ending)this.finishDrag(id,d,true);}
      else if(d.target?.record===record)d.target=null;
    }
  }
  dragPoint(d, p) {
    for(const r of this.windows.values())if(r.projectId===d.projectId&&!r.dead){
      const bounds=r.win.getContentBounds();
      r.wc.send('nozeli:workspace-control',{type:'drag',sessionId:p.sessionId,screenX:p.screenX,screenY:p.screenY,clientX:p.screenX-bounds.x,clientY:p.screenY-bounds.y});
    }
  }
  async drag(r, op, p) {
    const contentTitle=r.role==='surface'&&['conversation','document','diff'].includes(r.kind);
    if(r.role==='surface'&&(!contentTitle||!['workspace.drag.begin','workspace.drag.update','workspace.drag.end','workspace.drag.cancel'].includes(op)))throw fail('IPC_DENIED');
    const root=contentTitle?this.windows.get(r.windowId):r;
    if(!root||root.dead||root.projectId!==r.projectId)throw fail('IPC_DENIED');
    if (op === 'workspace.drag.begin') {
      const layout = await this.layout(r.projectId);
      if(contentTitle&&(p.viewId!==r.viewId||p.groupId||r.transferring||r.held||!r.view.getVisible()||findView(layout,r.viewId)?.group.activeViewId!==r.viewId))throw fail('IPC_DENIED');
      if (!!p.viewId === !!p.groupId) throw fail('INVALID_DRAG');
      if (p.viewId ? findView(layout,p.viewId)?.windowId !== r.windowId : !layoutGroups(layout,r.windowId).some(g => g.id === p.groupId)) throw fail('IPC_DENIED');
      for(const [id,d] of this.drags)if(d.projectId===r.projectId){if(d.ending)throw fail('INVALID_DRAG');this.finishDrag(id,d,true);}
      const sessionId = randomUUID();
      this.drags.set(sessionId,{source:r,root,projectId:r.projectId,viewId:p.viewId,groupId:p.groupId,revision:layout.revision,topology:topology(layout),generation:r.generation,expires:Date.now()+30000});
      const drag=this.drags.get(sessionId);drag.start={x:p.screenX,y:p.screenY,bounds:r.win.getBounds()};
      drag.timer=setTimeout(()=>this.finishDrag(sessionId,drag,true),30000);drag.timer.unref?.();
      for(const surface of this.projectRecords(r.projectId))if(surface!==r&&(root.role!=='detached'||surface.windowId!==r.windowId))surface.view.setVisible(false);
      this.broadcast('nozeli:workspace-control',{type:'drag-session',sessionId,projectId:r.projectId},r.projectId); return {sessionId};
    }
    const d = this.drags.get(p.sessionId);
    if (!d || d.projectId !== r.projectId) throw fail('INVALID_DRAG');
    if(d.expires<Date.now()||d.source.dead||d.source.generation!==d.generation){this.finishDrag(p.sessionId,d,true);throw fail('INVALID_DRAG');}
    if (op === 'workspace.drag.target') {
      const layout = await this.layout(r.projectId);
      if (p.targetGroupId && !layoutGroups(layout,r.windowId).some(g => g.id === p.targetGroupId)) throw fail('IPC_DENIED');
      if(p.targetGroupId){if(!d.target||r!==d.source||d.target.record===d.source)d.target={record:r,groupId:p.targetGroupId,axis:p.axis,side:p.side,index:p.index};}else if(d.target?.record===r)d.target=null;return {};
    }
    if (d.source !== r) throw fail('IPC_DENIED');
    if(op==='workspace.drag.cancel'||p.cancelled===true){if(d.ending)throw fail('INVALID_DRAG');this.finishDrag(p.sessionId,d,true);return {};}
    if(d.ending)throw fail('INVALID_DRAG');
    if(op==='workspace.drag.update'){
      if(!Number.isFinite(p.screenX)||!Number.isFinite(p.screenY))throw fail('INVALID_DRAG');
      d.target=null;d.screenX=p.screenX;d.screenY=p.screenY;
      this.dragPoint(d,p);return {};
    }
    try {
    if(op==='workspace.drag.end'&&p.cancelled===false){
      d.ending=true;clearTimeout(d.timer);
      if(Number.isFinite(d.screenX)&&Number.isFinite(d.screenY))p={...p,screenX:d.screenX,screenY:d.screenY};
      d.target=null;this.dragPoint(d,p);
      await new Promise(resolve=>setTimeout(resolve,60));
      if(this.drags.get(p.sessionId)!==d||d.source.dead)throw fail('INVALID_DRAG');
    }
    if (op !== 'workspace.drag.end' || p.cancelled !== false) throw fail('INVALID_DRAG');
    const target = d.groupId&&!layoutGroups(await this.layout(r.projectId),r.windowId).find(g=>g.id===d.groupId)?.activeViewId?null:d.target;
    if(!target&&root.role==='detached'&&Number.isFinite(p.screenX)&&Number.isFinite(p.screenY)&&Number.isFinite(d.start.x)&&Number.isFinite(d.start.y)){
      return {layout:await this.layout(r.projectId),windowId:r.windowId};
    }
    const command = target ? d.groupId ? {type:'moveGroup',groupId:d.groupId,targetGroupId:target.groupId,axis:target.axis,side:target.side} : target.axis ? {type:'split',groupId:target.groupId,axis:target.axis,side:target.side,moveViewId:d.viewId} : {type:'move',viewId:d.viewId,targetGroupId:target.groupId,index:target.index} : {type:'detach',viewId:d.viewId,groupId:d.groupId};
    if(command.type==='move'&&Number.isInteger(command.index)){
      const source=findView(await this.layout(r.projectId),d.viewId);
      if(source?.group.id===target.groupId&&source.group.views.indexOf(d.viewId)<command.index)command.index--;
    }
    const current=await this.layout(r.projectId);if(topology(current)!==d.topology)throw fail('LAYOUT_STALE');
    const result = await this.command(root,{projectId:r.projectId,expectedRevision:current.revision,requestKey:p.sessionId,command});
    if (!target && Number.isFinite(p.screenX) && Number.isFinite(p.screenY)) {
      const item = result.layout.detached.at(-1), window = this.windows.get(item?.id);
      if (window) window.win.setBounds(restoreBounds({x:p.screenX,y:p.screenY,width:1000,height:760},this.screen));
    }
    return result;
    } finally { this.finishDrag(p.sessionId,d); }
  }
}
