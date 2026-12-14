import {bindComposerKeys,composerShortcutHint} from './conversation-composer-keys.mjs';
import {messageRole} from './session-presentation.mjs';
import './local-window.css';
import {createReviewDraft} from './managed-review-draft.mjs';
import {reviewVersionAvailable,reviewReportOutdated} from './managed-review-availability.mjs';
import {nativeDiscussionEnvironment} from './review-discussion-environment.mjs';
import {mountTaskReader,createTaskReadingMemory} from './session-timeline.mjs';
import {mountLocalWindow,ensureLocalWindowLayer,viewportWindowEnvironment} from './local-window.mjs';
import {createLocalWindowView} from './local-window-view.mjs';
import {mountFrozenMaterialViewer} from './frozen-material-viewer.mjs';
import { setActionButton } from './ui-actions.mjs';
import {uiIcon} from './ui-icons.mjs';
import {mountCollaborationStatus} from './collaboration-status.mjs';
import {mountWorkControl} from './managed-work-control.mjs';

const discussionReasons={WORK_ENDED:'工作已结束',HISTORICAL_SESSION_READ_ONLY:'历史会话只读',REVIEW_CANDIDATE_STALE:'当前显示旧报告，请查看最新报告',REVIEW_CONTINUE_PENDING:'人工稿正在交回AI助手核对',WORK_BUSY:'工作处理中，请等待当前回合',WORK_STATE:'当前工作状态不可发送',WORK_DEVIATION_HELD:'工作偏离问题尚待处理',RECOVERY_REQUIRED:'原会话需要恢复',WORK_CONTROL_HELD:'工作已暂停或正在控制操作',CANDIDATE_REQUIRED:'冻结候选尚不可用'};
Object.assign(discussionReasons,{CHAT_EFFECT_UNKNOWN:'上轮执行效果待核对',HOST_MAINTENANCE:'系统故障处理尚未完成',SERVICE_FAULT_HELD:'模型服务故障尚未解除',WORK_PROBLEM_PENDING:'请先处理原任务的问题待办',NATIVE_DRAFT_PENDING:'原生会话仍有未发送草稿'});
const surfaces=new Set();
export async function flushManagedReviews(){
 try{for(const surface of surfaces)await surface.save();return {ok:true};}
 catch(error){return {ok:false,error:{code:error.code||'REVIEW_SAVE_FAILED',message:error.message}};}
}
export function applyManagedReviewBarrier(event){for(const surface of surfaces)surface.barrier(event);}
export function managedReviewComposing(){return [...surfaces].some(surface=>surface.composing);}

export function mountReviewDetail(parent,title,{inline=false}={}){
 if(inline){
  const detail=document.createElement('details');detail.className='managed-review-file-section';
  const trigger=document.createElement('summary');trigger.textContent=title;
  const body=document.createElement('div');body.className='managed-review-files';
  detail.append(trigger,body);parent.append(detail);
  return {trigger,body,open(){detail.open=true;}};
 }
 const trigger=document.createElement('button');trigger.type='button';trigger.textContent=title;
 const dialog=document.createElement('dialog');dialog.className='managed-review-detail';dialog.setAttribute('aria-label',title);
 const close=document.createElement('button');close.type='button';setActionButton(close,'close-view',{label:'关闭'});
 const heading=document.createElement('h3');heading.textContent=title;
 const body=document.createElement('div');body.className='managed-review-detail-body';
 dialog.append(close,heading,body);parent.append(trigger,dialog);
 trigger.setAttribute('aria-haspopup','dialog');trigger.onclick=()=>dialog.showModal();close.onclick=()=>dialog.close();
 return {trigger,dialog,body,open(){if(!dialog.open)dialog.showModal();}};
}

// Report/files stay in the workspace. Only the Work discussion floats; hiding it
// retains its DOM, selection, draft, scroll position and durable queue identity.
export function mountManagedReview(parent,{invoke,projectId,workId,sourceJobId,objectId,workName='',current=()=>true,confirm,onChanged=()=>{},onAvailability=()=>{},onOpenLatest,onDiscard,getDiscardState=()=>({allowed:false}),discussionHost=false,discussionReadOnly=false,workMode=false,earlyDiscussion=false}){
 const taskChat=discussionHost&&workMode&&window.__workspaceScope?.role==='review-discussion';
 const node=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text)el.textContent=text;return el;};
 const root=node('footer','managed-review');root.dataset.managedReview=objectId;
 const heading=node('header','managed-review-heading');
 const taskName=workName||'当前工作';
 const status=node('p','managed-review-status');status.dataset.reviewStatus='';status.setAttribute('role','status');
 const warning=node('p','managed-review-warning');warning.dataset.reviewWarning='';warning.setAttribute('role','alert');
 const button=(text,key,action)=>{const el=node('button','',text);el.type='button';el.dataset.reviewAction=key;el.onclick=()=>Promise.resolve().then(action).catch(fail);return el;};
 const retryReview=button('重试读取审核版本','retry-review',async()=>{
  if(!live()||binding||retryReview.hidden||retryReview.disabled)return;
  retryReview.disabled=true;
  try{await refresh(!earlyDiscussion);}finally{retryReview.disabled=false;}
 });retryReview.hidden=true;
 const reopen=button('追加讨论','open-discussion',show);reopen.onclick=()=>show().catch(()=>{});
 reopen.setAttribute('aria-expanded','false');setActionButton(reopen,'discuss',{text:'追加讨论',label:'打开追加讨论窗口'});
 const openingStatus=node('p','managed-review-opening-status');openingStatus.setAttribute('role','status');openingStatus.hidden=true;
 const latest=node('a','','查看最新报告');latest.dataset.reviewAction='latest';latest.href='#';latest.hidden=true;latest.onclick=event=>{event?.preventDefault();return Promise.resolve(onOpenLatest?.()).catch(fail);};
 heading.append(status,latest);
 const outdated=node('p','managed-review-warning');outdated.dataset.reviewReportOutdated='';outdated.hidden=true;
 const versions=node('dialog','managed-review-detail');versions.dataset.reviewVersions='';versions.setAttribute('aria-label','版本与技术详情');const closeDetails=button('关闭','close-details',()=>versions.close());setActionButton(closeDetails,'close-view',{label:'关闭'});versions.append(closeDetails,node('h3','','版本与技术详情'));
 const versionText=node('p');versions.append(versionText);
 const actions=node('div','managed-review-actions');
 const discussionActions=node('div','managed-review-discussion-actions');
 const decision=node('div','managed-review-decision');const decisionButtons=node('div','managed-review-decision-buttons');
 root.append(heading,outdated,warning,actions,versions);parent.append(root);
 const discussionBody=node('div','note-projection tag-chat-window managed-review-discussion');
 const caption=node('span','tag-window-title',taskName);caption.title=taskName;
 const compactTitle=discussionHost&&!sourceJobId?node('span','discussion-strip'):null;
 const compactKind=compactTitle&&node('span','discussion-strip-kind');
 const compactState=compactTitle&&node('span','discussion-strip-state');
 if(compactTitle){
  const name=node('span','discussion-strip-name',taskName.trim());
  name.hidden=!name.textContent||['当前工作','任务对话','审核讨论','追加讨论'].includes(name.textContent);
  compactTitle.append(uiIcon('message-square'),compactKind,name,compactState);
 }
 const discussionMeta=node('p','managed-review-discussion-meta','追加讨论');
 if(discussionHost)discussionBody.append(discussionMeta,retryReview);else heading.append(retryReview);
 const latestChat=button('查看最新报告','latest-discussion',()=>onOpenLatest?.());latestChat.hidden=true;latestChat.className='managed-review-latest';
 const readingResult=button('查看此版成果','reading-result',()=>navigate('report',objectId));
 const sources=node('details','managed-review-sources');sources.append(node('summary','','版本与来源'));const sourceText=node('p');sources.append(sourceText);
 const queue=node('p','tag-delivery');queue.setAttribute('role','status');queue.dataset.reviewQueue='';
 // U3-02：当前状态区。历史消息（如“系统已接管…无需重复提交”）不改写；
 // 这里按真实的 canSend/canAccept 补一条当前的暂停/不可继续说明。
 const currentState=node('p','managed-review-current-state');currentState.setAttribute('role','status');currentState.dataset.reviewCurrentState='';currentState.hidden=true;
 const transcript=node('div','session-timeline');transcript.setAttribute('aria-label','固定Task原始记录与讨论');
 const more=button('读取更早任务记录','history-more',()=>loadDiscussion(true));more.hidden=true;
 const locationStatus=node('p','managed-review-instruction-status');locationStatus.setAttribute('role','status');locationStatus.hidden=true;
 const history=node('div','managed-review-history session-surface');history.dataset.reviewDiscussionHistory='';const latestRange=button('返回最新范围／从最新连续翻页','history-latest',async()=>{if(composing||document.getSelection()?.isCollapsed===false)throw Error('请先完成输入法组合或取消选区');historyPage=null;await loadDiscussion(false,true);});latestRange.hidden=true;history.append(more,latestRange,locationStatus,transcript);
 const readingScroller=()=>{const body=history.closest('.local-window-body');return body&&getComputedStyle(history).overflowY==='visible'?body:history;};
 const readingProtected=()=>composing||document.getSelection?.()?.isCollapsed===false;
 let interaction=0,scrollGeneration=0,followSent=null;
 for(const type of ['wheel','pointerdown','keydown','compositionstart'])discussionBody.addEventListener(type,()=>{interaction++;},{capture:true,passive:true});
 function captureReading(){
  const scroll=readingScroller(),top=scroll.getBoundingClientRect().top;
  const anchor=[...transcript.querySelectorAll('[data-message],[data-host-delta]')].find(el=>el.getClientRects().length&&el.getBoundingClientRect().bottom>top);
  return {scrollTop:scroll.scrollTop,anchor,id:anchor?.dataset.message,delta:anchor?.dataset.hostDelta,offset:anchor?.getBoundingClientRect().top-top};
 }
 function restoreReading(scroll,view){
  let anchor=view?.anchor;
  if(!anchor||!transcript.contains(anchor)||!anchor.getClientRects().length)anchor=view&&(view.id||view.delta)&&[...transcript.querySelectorAll('[data-message],[data-host-delta]')].find(el=>(view.id?el.dataset.message===view.id:el.dataset.hostDelta===view.delta)&&el.getClientRects().length);
  if(anchor)scroll.scrollTop+=anchor.getBoundingClientRect().top-scroll.getBoundingClientRect().top-view.offset;
  else if(view)scroll.scrollTop=view.scrollTop;
 }
 function applyScroll(intent){
  if(!live()||intent.generation!==scrollGeneration||intent.interaction!==interaction||readingProtected()||!history.getClientRects().length)return;
  const scroll=readingScroller();
  if(intent.publication){
   const target=[...transcript.querySelectorAll('[data-publication-object]')].find(el=>el.dataset.publicationObject===intent.publication&&el.getClientRects().length);
   if(!target){locationStatus.textContent=cursor?'当前页未包含此版发布事件；可读取更早任务记录。':'当前任务记录范围未包含此版发布事件。';locationStatus.hidden=false;return;}
   const rect=target.getBoundingClientRect(),viewport=scroll.getBoundingClientRect();
   if(rect.top<viewport.top||rect.height>viewport.height)scroll.scrollTop+=rect.top-viewport.top;
   else if(rect.bottom>viewport.bottom)scroll.scrollTop+=rect.bottom-viewport.bottom;
  }else if(intent.latest)scroll.scrollTop=scroll.scrollHeight;
  else restoreReading(scroll,intent.view);
 }
 const composer=node('div','tag-composer discussion-composer');const composerActions=node('div','discussion-composer-actions');
 const instruction=node('textarea','tag-editor');instruction.rows=2;instruction.maxLength=8000;instruction.dataset.reviewInstruction='';instruction.placeholder=composerShortcutHint(workMode,true);
 const inputId='review-instruction-'+crypto.randomUUID();instruction.id=inputId;
 const inputLabel=node('label','managed-review-input-label','给原 Worker 的问题或修改要求');inputLabel.htmlFor=inputId;
 const sendReason=node('p','managed-review-send-reason discussion-composer-status');sendReason.id=inputId+'-reason';
 const send=button('发送','send',sendDiscussion);send.className='tag-send';send.setAttribute('aria-describedby',inputId+'-reason');instruction.setAttribute('aria-describedby',inputId+'-reason '+inputId+'-save');
 const controls=taskChat&&!discussionReadOnly?mountWorkControl({
  current:()=>live()&&!held&&!binding?{projectId,workId}:null,
  toast:error=>fail(Error(error)),
  onInspect:async()=>{
   if(!live()||held||binding)return;
   try{
    const result=await invoke('workspace.control',{type:'task-workspace',action:'inspect',section:'details',projectId,workId});
    if(!result.ok)throw Error(result.error?.message||'无法打开原任务概览');
   }catch(error){fail(error);}
  },
  confirmStop:()=>confirm('暂停后续调度并停止当前回合。已保存成果保留。','停止当前执行',{confirmLabel:'确认停止'}),
  call:async(op,p)=>{
   if(op==='work.control')await saveAll();
   const result=await invoke('managed.'+op,{projectId,...p});
   if(!result.ok)throw Object.assign(Error(result.error.message),{code:result.error.code});
   if(op==='work.control')observe();
   return result.value;
  },
 }):null;
 const controlButton=controls?button('','work-control',()=>controls.open({workId,name:taskName})):null;
 if(controlButton){setActionButton(controlButton,'more',{label:'任务执行控制'});composerActions.append(controlButton);}
 const verifyEffects=button('核查上轮执行','verify-effects',async()=>{
  const todo=discussion?.recoveryTodo;
  if(!todo||!confirm||busy||held)return;
  const approved=await confirm('请核对上轮执行记录和已交付文件。确认后此前的修改生效，AI助手可继续修改和发布成果；原请求不会重放。','确认已核查上轮执行',{confirmLabel:'已核查，恢复修改'});
  if(!approved||!live()||discussion?.recoveryTodo?.todoId!==todo.todoId)return;
  busy=true;paint();
  try{
   await saveAll();
   const result=await invoke('managed.recovery.resolve',{projectId,workId,...todo,confirmEffects:true,requestKey:crypto.randomUUID()});
   if(!result.ok||!result.value?.accepted)throw Error(result.error?.message||result.value?.error?.message||'核查确认失败');
   await loadDiscussion();
  }finally{busy=false;paint();}
 });
 const unbound=()=>workMode&&!objectId;
 let leaveWithTab=false;
 const accept=button('采纳并结束','accept',acceptReview);setActionButton(accept,'accept',{text:'采纳并结束',label:'采纳并结束'});
 const discard=button('放弃并结束','discard',discardReview);
 const discardReason=node('p','managed-review-discard-reason');discardReason.dataset.reviewDiscardReason='';discardReason.setAttribute('role','status');discardReason.hidden=true;
 const decisionHint=node('p','managed-review-accept-hint');decisionHint.id=inputId+'-accept';decisionHint.setAttribute('role','status');accept.setAttribute('aria-describedby',decisionHint.id);
 const decisionStatus=node('p','managed-review-decision-status');decisionStatus.setAttribute('role','alert');decisionStatus.hidden=true;
 decisionStatus.dataset.reviewDecisionStatus='';
 accept.onclick=()=>acceptReview().catch(failDecision);discard.onclick=()=>discardReview().catch(failDecision);
 const instructionStatus=node('p','managed-review-instruction-status');instructionStatus.setAttribute('role','status');instructionStatus.dataset.reviewInstructionStatus='';
 instructionStatus.hidden=true;
 instructionStatus.id=inputId+'-save';
 const retry=button('重试保存','retry-instruction',async()=>{if(draft)await draft.retry();else {instructionReady=loadInstruction();await instructionReady;}});retry.hidden=true;
 const returnDrafts=button('交回人工稿并发送','return-drafts',()=>sendDiscussion({applyDrafts:true}));returnDrafts.hidden=true;
 composerActions.append(send);composer.append(inputLabel,instruction,sendReason,verifyEffects,composerActions);discussionBody.append(readingResult,sources,latestChat,history,queue,composer,instructionStatus,retry);sources.append(returnDrafts);discussionBody.hidden=true;root.insertBefore(currentState,actions);
 let modelAllowed=false,modelShown=false;
 const agentModel=discussionHost&&!sourceJobId&&!discussionReadOnly&&window.__workspaceScope?.role==='review-discussion'?mountCollaborationStatus({
  root:composerActions,workTarget:workId,current:()=>modelAllowed&&modelShown?{projectId,target:workId}:null,
  call:async(op,p)=>{const result=await invoke('managed.'+op,{...p,projectId});if(!result.ok)throw Object.assign(Error(result.error.message),{code:result.error.code});return result.value;}
 }):null;
 if(agentModel)composerActions.prepend(composerActions.lastElementChild);
 if(sourceJobId)composer.hidden=true;
 if(sourceJobId)discussionBody.classList.add('managed-intake-discussion');
 const waiting=node('div','managed-review-waiting');waiting.hidden=true;if(workMode)discussionBody.insertBefore(waiting,composer);
 const scopeDecision=node('section','managed-review-waiting');scopeDecision.hidden=true;scopeDecision.setAttribute('aria-label','确认任务范围');
 if(discussionHost&&workMode&&!sourceJobId)discussionBody.insertBefore(scopeDecision,composer);
 let scopeSignature='',scopePending=false;
 function paintScopeDecision(readOnly){
  if(!scopeDecision.isConnected)return;
  const work=discussion?.taskState?.works?.find(row=>row.id===workId);
  const decision=work?.deviation;
  const actionable=!readOnly&&!held&&!binding&&!work?.readOnly&&work?.status==='paused'&&decision?.id&&['pending','replanned'].includes(decision.status);
  const signature=JSON.stringify([actionable,work?.revision,decision?.id,decision?.version]);
  if(signature===scopeSignature)return;
  scopeSignature=signature;scopeDecision.replaceChildren();scopeDecision.hidden=!actionable;
  if(!actionable)return;
  const actions=node('div','discussion-composer-actions');
  const resume=decision.status==='replanned';
  scopeDecision.append(node('strong','','确认任务范围'),node('p','',resume?'新请求已交给主控。原任务仍暂停。':(decision.changedGoal||decision.sourceText)),actions);
  if(!resume&&decision.reason){
   const details=node('details');details.append(node('summary','','为什么需要确认'),node('p','',decision.reason));
   scopeDecision.insertBefore(details,actions);
  }
  const choose=async(action,label)=>{
   if(scopePending||!live()||scopeSignature!==signature)return;
   scopePending=true;
   try{
    if(!await confirm?.(resume?'恢复原任务。':decision.sourceText,label)||!live()||scopeSignature!==signature)return;
    const result=await invoke('managed.deviation.resolve',{projectId,workId,deviationId:decision.id,expectedRevision:work.revision,expectedVersion:decision.version,action,requestKey:crypto.randomUUID()});
    if(!result.ok)throw Error(result.error?.message||'范围决定未保存');
    await refresh();
   }finally{scopePending=false;}
  };
  const label=resume?'恢复原任务':'确认并继续';
  actions.append(button(label,'scope-continue',()=>choose('continue',label)));
  if(!resume)actions.append(button('交给主控','scope-replan',()=>choose('replan','交给主控重新规划')));
 }
 let waitingSignature='',queueOperation=false;
 function showConnectionHold(receipt){
  if(receipt?.executionDisposition?.kind!=='connection-required'||!live())return;
  instructionStatus.hidden=false;instructionStatus.dataset.state='error';
  instructionStatus.textContent='请求已登记，尚未启动。请在「连接与历史」中恢复连接，无需重新发送。';
 }
 function paintWaiting(historical,closed){
  if(!workMode)return;
  const items=discussion?.queueItems||[],total=discussion?.queued??items.length,revision=discussion?.workRevision??discussion?.revision;
  const locked=discussionReadOnly||closed||(!taskChat&&historical)||held||busy||queueOperation||!Number.isInteger(revision);
  const startAllowed=!locked&&!historical&&!discussion?.active&&discussion?.canDispatch===true;
  const signature=JSON.stringify([items,total,locked,startAllowed,revision]);if(signature===waitingSignature)return;waitingSignature=signature;
  const focused=waiting.contains(document.activeElement),focusId=document.activeElement?.dataset.queueId;
  waiting.hidden=!items.length;waiting.replaceChildren();if(!items.length){if(focused)instruction.focus({preventScroll:true});return;}
  const change=async (method,args)=>{
   if(locked||queueOperation||(method==='dispatch'&&!startAllowed))return;
   queueOperation=true;
   try{const receipt=await workCall(method,{revision,...args});await refresh();showConnectionHold(receipt);}
   finally{queueOperation=false;paint();}
  };
  const list=node('ol');
  for(const item of items){
   const label=item.bindingStale?'待重新确认':item.lane==='normal'?'普通':'下一回合';
   const row=node('li','',label+'：'+item.text);
   const retract=button('撤回','queue-retract',()=>change('retract',{queueId:item.id}));
   retract.dataset.queueId=item.id;retract.setAttribute('aria-label','撤回：'+item.text);retract.disabled=locked||item.retractable===false;
   row.append(retract);list.append(row);
  }
  waiting.append(node('strong','','待发队列 · '+total+(total>items.length?'（显示前 '+items.length+' 条）':'')),list);if(startAllowed)waiting.append(button('开始处理队列','queue-dispatch',()=>change('dispatch',{})));
  if(items.some(item=>item.bindingStale))waiting.append(node('p','','待重新确认的补充不会执行。如需继续，请撤回原条目并在当前报告中发送。'));
  if(focused)([...waiting.querySelectorAll('button:not(:disabled)')].find(b=>b.dataset.queueId===focusId)??waiting.querySelector('button:not(:disabled)')??instruction).focus({preventScroll:true});
 }
 if(discussionHost){root.hidden=true;root.append(discussionBody);}else{
  discussionActions.append(reopen,openingStatus);decisionButtons.append(accept,discard);decision.append(decisionHint,decisionButtons,discardReason,decisionStatus);actions.append(discussionActions,decision);
 }
 const navigate=async(kind,target,messageId)=>{const result=await invoke('workspace.reviewDiscussion.navigate',{projectId,workId,...(kind==='report'?{objectId:target||objectId}:{}),...(messageId?{messageId}:{}),kind});if(!result.ok)throw Error(result.error?.message||'固定任务阅读面暂不可打开');if(messageId&&result.value?.locationSupported===false)throw Error(result.value.reason||'过程面尚未支持原消息定位');return result.value;};
 const materials=discussionHost?mountFrozenMaterialViewer({read:async(_attachment,entry)=>{const result=await invoke('workspace.reviewDiscussion.materialRead',{projectId,workId,messageId:entry.id,index:entry.attachmentIndex});if(!result.ok)throw Error(result.error?.message||'冻结材料不可读取');return result.value;}}):null;
 let readingValues={},readingQueue=Promise.resolve(),readingError=null,readingLoaded=false,readingMemory=null;
 const readingDirty=new Map();
 const readingStatus=node('p','managed-review-instruction-status');readingStatus.setAttribute('role','status');readingStatus.dataset.reviewReadingStatus='';readingStatus.hidden=true;
 const readingRetry=button('重试任务阅读状态','retry-reading',async()=>{readingRetry.disabled=true;try{if(!readingLoaded)await loadReading();await persistReading();if(readingError)throw readingError;await loadDiscussion();}finally{readingRetry.disabled=false;}});readingRetry.hidden=true;discussionBody.append(readingStatus,readingRetry);
 const readingFailure=error=>{readingError=error;readingStatus.hidden=false;readingStatus.dataset.state='error';readingStatus.textContent=error.message+'；阅读选择与未发送草稿保留，请重试。';readingRetry.hidden=false;};
 const readingCall=async(action,payload)=>{const result=await invoke('workspace.reviewDiscussion.readingState.'+action,{projectId,workId,...payload});if(!result.ok)throw Error(result.error?.message||'任务阅读状态未保存');return result.value;};
 const loadReading=async()=>{try{const result=await readingCall('read',{});readingValues=result.state?.disclosures||{};readingMemory=null;readingLoaded=true;readingError=null;readingStatus.hidden=true;readingRetry.hidden=true;}catch(error){readingFailure(error);throw error;}};
 const readingReady=discussionHost?loadReading().catch(()=>{}):Promise.resolve();
 const persistReading=()=>{readingQueue=readingQueue.catch(()=>{}).then(async()=>{await readingReady;if(!readingLoaded)throw readingError||Error('任务阅读状态尚未读取');if(!readingDirty.size)return;for(let attempt=0;attempt<4;attempt++){const current=await readingCall('read',{}),state=current.state||{schema:1,revision:0,disclosures:{}},pending=new Map(readingDirty),disclosures={...state.disclosures};for(const [key,change] of pending){if(change.deleted)delete disclosures[key];else disclosures[key]=change.value;}const result=await readingCall('write',{expectedRevision:state.revision,disclosures});if(!result.conflict){for(const [key,change] of pending)if(readingDirty.get(key)===change)readingDirty.delete(key);readingError=null;readingStatus.hidden=true;readingRetry.hidden=true;return;}}throw Error('任务阅读状态发生并发更新，请重试');}).catch(readingFailure);return readingQueue;};
 const saveReading=values=>{for(const key of new Set([...Object.keys(readingValues),...Object.keys(values)])){if(JSON.stringify(readingValues[key])!==JSON.stringify(values[key]))readingDirty.set(key,Object.hasOwn(values,key)?{value:values[key]}:{deleted:true});}readingValues=values;if(readingLoaded)void persistReading();};
 const persistentReading={get:key=>(readingMemory??=createTaskReadingMemory(readingValues,saveReading)).get(key),has:key=>(readingMemory??=createTaskReadingMemory(readingValues,saveReading)).has(key),set(key,value){return (readingMemory??=createTaskReadingMemory(readingValues,saveReading)).set(key,value);},delete(key){return (readingMemory??=createTaskReadingMemory(readingValues,saveReading)).delete(key);}};
 const reader=discussionHost?mountTaskReader(transcript,{projectId,workId:sourceJobId?undefined:workId,sourceJobId,readingMemory:persistentReading,context:{copyText:text=>navigator.clipboard.writeText(text),onError:fail,onMaterial:(attachment,entry,index)=>materials.open(attachment,{...entry,attachmentIndex:index}),onQuote:sourceJobId?undefined:quote=>{if(instruction.disabled||instruction.readOnly||composing)return;instruction.value+=(instruction.value?'\n\n':'')+quote.text.split('\n').map(line=>'> '+line).join('\n')+'\n';draft?.setText(instruction.value);instruction.focus({preventScroll:true});paint();},filePaths:new Set()},call:async(method,args)=>{
  const routes={'timeline.read':'managed.timeline.read','timeline.page':'workspace.reviewDiscussion.processRead','timeline.export':'workspace.reviewDiscussion.exportOriginal'},op=routes[method];if(!op)throw Error('阅读体无写权限');
  const {sourceJobId:ignored,workId:ignoredWork,...params}=args;
  const result=await invoke(op,{...params,projectId,...(method!=='timeline.read'?{workId}:{})});if(!result.ok)throw Error(result.error?.message||'原文暂不可读取');return result.value;
 },onResult:receipt=>navigate('report',receipt.objectId)}):null;
 let data=null,discussion=null,draft=null,disposed=false,busy=false,held=false,composing=false,timer=null,observing=false,observeAgain=false,readGeneration=0,discussionGeneration=0,loadingHistory=false;
 let entries=new Map(),deltas=new Map(),cursor=null,latestPage=null,historyPage=null,retainedView=null,reviewWindow=null,reviewWindowReady=null;
 let opening=null,visibilityRevision=0,bindingGeneration=0,transitioning=false,binding=false,initialized=false,childVisibility=Promise.resolve(),opened=false,showFailed=false;
 let reviewReadError=null;
 function setExpanded(shown){reopen.setAttribute('aria-expanded',String(shown));}
 function setOpening(pending){
  if(pending){reopen.setAttribute('aria-busy','true');reopen.setAttribute('aria-disabled','true');}
  else{reopen.removeAttribute('aria-busy');reopen.removeAttribute('aria-disabled');}
  setActionButton(reopen,'discuss',pending?{text:'正在打开…',label:'正在打开讨论窗口'}:{text:'追加讨论',label:'打开追加讨论窗口'});
 }
 const presented=new Set();
 function presentVisibleMessages(){
  if(sourceJobId)return;
  if(!discussionHost||disposed||document.visibilityState!=='visible'||!document.hasFocus()||discussionBody.hidden||!history.getClientRects().length||document.getSelection()?.isCollapsed===false)return;
  const viewport=readingScroller().getBoundingClientRect();
  for(const element of transcript.querySelectorAll('[data-message]')){
   const entry=entries.get(element.dataset.message),threadId=entry?.sessionId;
   if(!threadId||!entry.id||entry.availability==='read-required'||entry.streaming||entry.speaker!=='agent'||!element.getClientRects().length)continue;
   const rect=element.getBoundingClientRect();if(rect.top<viewport.top||rect.bottom>viewport.bottom||rect.left<viewport.left||rect.right>viewport.right)continue;
   const key=JSON.stringify([projectId,threadId,entry.id,objectId]);if(presented.has(key))continue;presented.add(key);
   void invoke('workspace.attention.presented',{projectId,sessionId:threadId,messageId:entry.id,objectId,revision:entry.revision}).then(result=>{if(!result?.ok)presented.delete(key);}).catch(()=>presented.delete(key));
  }
 }
 history.addEventListener('scroll',presentVisibleMessages);
 let accepted=false;
 const idleWaiters=new Set();
 const pendingKey='nozeli:review-discussion-send:'+projectId+':'+workId;
 let pendingSend=null,persistenceError=null;
 try{pendingSend=JSON.parse(window.localStorage?.getItem(pendingKey)||'null');}catch(error){persistenceError=error;}
 async function persistSend(envelope){
  // Work-scoped local persistence survives report replacement, tab closure
  // and restart; layout navigation state intentionally strips payload fields.
  if(envelope)window.localStorage?.setItem(pendingKey,JSON.stringify(envelope));else window.localStorage?.removeItem(pendingKey);
  pendingSend=envelope;
 }
 const keys=new Map();
 const live=()=>!disposed&&current();
 async function call(method,args={}){const op=discussionHost&&method==='discussion.send'&&args.objectId!==objectId?'workspace.reviewDiscussion.receipt':'managed.review.'+method;const result=await invoke(op,{projectId,workId,objectId,...args});if(!result.ok)throw Object.assign(Error(result.error?.message||'审核请求失败'),{code:result.error?.code});return result.value;}
 async function workCall(method,args={}){const result=await invoke('managed.work.chat.'+method,{projectId,workId,...args});if(!result.ok)throw Object.assign(Error(result.error?.message||'任务对话暂不可用'),{code:result.error?.code});return result.value;}
 function warn(message){warning.textContent=message+'；原报告和未发送意见保留。';}
 function fail(error){if(live()){warn(error.message);if(discussionHost){instructionStatus.hidden=false;instructionStatus.dataset.state='error';instructionStatus.textContent='⚠ '+error.message+'；内容仍保留在当前窗口。';}paint();}}
 function failDecision(error){if(live()){decisionStatus.textContent=error.message+'；原报告和未发送意见保留。';decisionStatus.hidden=false;}}
 // Lazy shell mount: the window is created on first show so an unopened review
 // costs no display-view read; cold restore stays hidden per contract. The
 // same body node keeps transcript, draft and selection identity across
 // show/hide/collapse — only geometry ever changes.
 async function nativeCall(action,args={}){const binding=action==='intakeRead'?{projectId,workId}:{projectId,workId,objectId,workName:taskName};const result=await invoke('workspace.reviewDiscussion.'+action,{...binding,...args});if(!result.ok)throw Object.assign(Error(result.error?.message||'讨论窗口操作失败'),{code:result.error?.code});return result.value;}
 function retainReading(){
  ++scrollGeneration;
  if(history.getClientRects().length)retainedView=captureReading();
 }
 function restoreExpandedReading(intent){
  applyScroll(intent);
  // The native resize can change the short-window scroller after the IPC reply.
  window.requestAnimationFrame(()=>applyScroll(intent));
 }
 function ensureDiscussionWindow(){
  if(reviewWindowReady)return reviewWindowReady;
  if(!discussionHost){reviewWindow={show:()=>nativeCall('show'),hide:()=>nativeCall('hide'),flush:()=>nativeCall('flush'),dispose:()=>nativeCall('release')};reviewWindowReady=Promise.resolve(reviewWindow);return reviewWindowReady;}
  const layer=ensureLocalWindowLayer();
  const windowKey={projectId,ownerKind:'review',ownerId:workId,surfaceId:window.__workspaceScope?.ownerSurfaceId||'shell'};
  const initial={schema:1,revision:0,placement:{mode:'auto'},size:null,collapsed:false,hidden:true};
  const store=createLocalWindowView({invoke,key:windowKey,initial});
  reviewWindowReady=(async()=>{
   const state=await store.load();if(disposed)return null;
   const compact=compactTitle?{name:'讨论',title:compactTitle,beforeCollapse:retainReading,afterExpand(){
    if(transitioning)return;
    restoreExpandedReading({generation:++scrollGeneration,interaction,view:retainedView});retainedView=null;
   }}:null;
   const defaultRect=b=>({x:b.x+b.width-432,y:b.y+b.height-512,width:420,height:460,collapsedWidth:compact?288:undefined});
   const environment=window.__workspaceScope?.role==='review-discussion'?nativeDiscussionEnvironment({invoke,scope:window.__workspaceScope,defaultRect,measureBounds:b=>({x:b.x+8,y:b.y+8,width:Math.max(0,b.width-16),height:Math.max(0,b.height-16)})}):viewportWindowEnvironment(layer,{defaultRect:()=>defaultRect({x:0,y:0,width:window.innerWidth,height:window.innerHeight})});
   const requestClose=window.__workspaceScope?.role==='review-discussion'?async()=>{const result=await invoke('workspace.reviewDiscussion.requestHide',{});if(!result.ok)throw Error(result.error?.message||'讨论窗口未能关闭');}:undefined;
   const win=mountLocalWindow({layer,key:windowKey,title:caption,compact,body:discussionBody,state:{...state,hidden:true},environment,commitView:store.commitView,requestClose,beforeHide:async()=>{await saveAll();retainReading();},onError:fail});
   win.node.addEventListener('scroll',presentVisibleMessages,true);
   win.node.dataset.reviewDiscussion='';win.node.setAttribute('role','region');win.node.setAttribute('aria-label',caption.textContent);
   discussionBody.hidden=false;reviewWindow=win;return win;
  })().catch(error=>{reviewWindowReady=null;throw error;});return reviewWindowReady;
 }
 function show(options={}){
  if(discussionHost)return childTransition(()=>showDiscussion(options));
  if(!live())return Promise.resolve();
  if(opening)return opening;
  const generation=bindingGeneration,revision=visibilityRevision;
  setOpening(true);openingStatus.hidden=true;
  const stillCurrent=()=>live()&&generation===bindingGeneration;
  const request=(async()=>{
   const win=await ensureDiscussionWindow();if(!stillCurrent()||!win)return;
   const result=await win.show();
   if(!stillCurrent())return result;
   if(typeof result?.shown!=='boolean')throw Error('讨论窗口未返回显示状态');
   if(revision===visibilityRevision){
    setExpanded(result.shown);
   }
   if(!result.shown&&reopen.getAttribute('aria-expanded')==='false'){
    openingStatus.textContent=({inactive:'应用已不在前台。',geometry:'窗口位置尚未确认。','launcher-hidden':'原报告当前不可见。',superseded:'已切换到另一个讨论入口。','native-not-shown':'系统未显示讨论窗口。'}[result.reason]||'讨论窗口未显示。')+' 可再次点击「追加讨论」。';openingStatus.hidden=false;
   }
   return result;
  })().catch(error=>{
   if(!stillCurrent())return;
   openingStatus.textContent='讨论窗口未打开：'+error.message+' 可再次点击「追加讨论」。';openingStatus.hidden=false;
   throw error;
  }).finally(()=>{
   if(opening===request){opening=null;setOpening(false);}
  });
  opening=request;return request;
 }
 function childTransition(action){const next=childVisibility.catch(()=>{}).then(action);childVisibility=next;return next;}
 async function showDiscussion({locatePublication=false}={}){
  const intent={generation:++scrollGeneration,interaction,publication:locatePublication?objectId:null};
  transitioning=true;
  try{
   await ready;
   const win=await ensureDiscussionWindow();if(!live()||!win)throw Error('讨论窗口已失效');
   const state=win.snapshot(),shown=!win.node.hidden&&!state.hidden,folded=Boolean(compactTitle&&state.collapsed);
   if(!shown||showFailed)await win.show();
   else if(folded)await win.collapse(false);
   else if(window.__workspaceScope?.role==='review-discussion'){
    // The host bypasses this command for a pure activation. A delivered
    // command may require geometry for a new viewport epoch, even when the
    // local body is already unhidden.
    win.update();await win.flush();
   }
   showFailed=false;
   if(intent.publication)locationStatus.hidden=true;
   if(folded)restoreExpandedReading({...intent,view:retainedView,latest:!opened&&!retainedView});
   else if(intent.publication)applyScroll(intent);
   else if(!shown)applyScroll({...intent,view:retainedView,latest:!opened&&!retainedView});
   if(!shown||folded)retainedView=null;
   opened=true;
   modelShown=true;agentModel?.update();
   if(earlyDiscussion&&objectId&&!data)void refresh(false).catch(fail);
  }catch(error){showFailed=true;throw error;}
  finally{transitioning=false;}
 }
 async function hide(){
  if(discussionHost)return childTransition(async()=>{
   controls?.clear();
   ++scrollGeneration;transitioning=true;
   try{await reviewWindow?.hide();modelShown=false;agentModel?.clear();}finally{transitioning=false;}
  });
  if(!reviewWindow)return;
  const generation=bindingGeneration;
  await reviewWindow.hide();
  if(live()&&generation===bindingGeneration){++visibilityRevision;setExpanded(false);}
 }
 const canQueueInput=()=>!send.disabled&&!pendingSend&&discussion?.canQueue===true;
 const canHandBackDrafts=()=>reviewVersionAvailable(data)&&discussion?.canHandBackDrafts===true&&(!taskChat||discussion.latestObjectId===objectId);
 function paint(){
  const state=draft?.snapshot(),unavailable=!unbound()&&!reviewVersionAvailable(data);
  const differentLatest=Boolean(discussion?.latestObjectId&&discussion.latestObjectId!==objectId);
  const staleCode=data?.stale?.code||data?.stale?.reason||data?.stale?.detail?.reason;
  const historical=discussionReadOnly||!unbound()&&(differentLatest||staleCode==='SUPERSEDED'||(Number.isInteger(data?.workRevision)&&data.workRevision!==data.revision));
  const closed=accepted||['closing','ended'].includes(data?.status)||data?.accepted;
  const chatReadOnly=discussionReadOnly||!taskChat&&(historical||unavailable);
  const allowModel=!historical&&!closed&&!held&&!binding;
  if(controlButton){controlButton.disabled=closed||held||binding||busy||composing;if(closed||held||binding)controls.clear();}
  if(agentModel&&modelAllowed!==allowModel){modelAllowed=allowModel;if(modelShown)agentModel.update();}
  const canSubmit=taskChat?discussion?.canSubmit??discussion?.canSend:discussion?.canSend;
  const queueOnly=workMode&&!canSubmit&&discussion?.canQueue;
  send.disabled=chatReadOnly||Boolean(persistenceError)||busy||held||composing||!draft||Boolean(state?.error)||(!pendingSend&&(closed||!(canSubmit||queueOnly)||!instruction.value.trim()));
  const hostBlock=!data?.capabilities?.canAccept&&data?.capabilities?.reasons?.find(reason=>reason.message)?.message;
  const acceptBlock=persistenceError?'无法读取发送凭据，请先在追加讨论中核对上次发送。':
   pendingSend?'上次发送尚无回执，请在追加讨论中点「核对上次发送」。':
   busy||held?'正在处理审核操作，请等待完成。':composing?'请先完成输入法输入。':
   state?.error?'审核意见未保存，请先重试保存。':
   discussion?.active?'讨论正在进行，请等本轮结束后再决定。':discussion?.queued>0?'讨论消息正在排队，请等队列处理完毕。':
   hostBlock?hostBlock:unavailable?'无法读取审核版本，请重试读取。':!discussion?'尚未取得讨论状态，请稍后重新打开报告。':
   !data?.capabilities?.canAccept?'请在任务对话中核对执行状态，并打开最新结果报告。':'';
  accept.disabled=discussionHost||historical||closed||Boolean(acceptBlock);
  decisionHint.textContent=acceptBlock?'采纳并结束暂不可用：'+acceptBlock:'采纳后将申请写入项目并结束任务。关闭报告不会采纳或放弃。';
  const discardState=getDiscardState();discard.disabled=discussionHost||!onDiscard||!discardState?.allowed||busy||held||historical||closed||unavailable;discard.title=discardState?.message||'';
  decisionButtons.hidden=!data||historical||Boolean(closed);
  decisionHint.hidden=decisionButtons.hidden;
  discardReason.hidden=discussionHost||!data||historical||closed||!discard.disabled;
  discardReason.textContent=discardReason.hidden?'':'放弃并结束暂不可用：'+(held?'正在保存或核对审核决定，请等待当前操作完成。':busy?'当前审核操作尚未完成。':discardState?.message||(!onDiscard?'此报告没有可用的工作结束入口。':'正在核实当前工作处置条件。'));
  instruction.disabled=(!draft||held)&&!composing;instruction.readOnly=Boolean(busy||pendingSend||chatReadOnly||closed||!workMode&&discussion&&!discussion.canSend)&&!composing;
  paintScopeDecision(historical||closed);
  latest.hidden=latestChat.hidden=!differentLatest||!onOpenLatest;
  retryReview.hidden=!reviewReadError;
  const readStatus=reviewReadError?'审核版本读取失败':'正在读取审核版本…';
  status.textContent=!data?readStatus:historical?'历史只读':data.merge?.status==='merged'?'已应用到项目 · '+(data.merge.targetRef||'工作绑定分支'):data.merge?.status==='blocked'?'应用受阻 · '+(data.merge.message||data.merge.blockedCode||'请查看后台处理状态'):accepted||data.accepted?'采纳已记录 · 尚未确认应用成功':closed?'审核已决定':'';
  heading.hidden=!status.textContent&&latest.hidden;
  const versionLabel=data?.publicationNumber?`报告 V${data.publicationNumber} · 工作修订 ${data.revision}`:`工作修订 ${data?.revision}`;
  discussionMeta.textContent=sourceJobId?'主控 Orchestrator · 此请求的只读对话':unbound()?'原 Worker · 任务对话':data?`当前查看：${versionLabel} · ${historical?'历史只读':closed?'审核已决定':'当前候选'}`:reviewReadError?readStatus+'：'+reviewReadError:'正在读取固定报告版本…';
  if(reviewWindow?.node)reviewWindow.node.setAttribute('aria-label',taskName+' · '+discussionMeta.textContent);
  if(compactTitle){
   compactKind.textContent=objectId?'追加讨论':'任务对话';
   const issue=state?.error||persistenceError||pendingSend;
   compactState.textContent=issue?'待核对':instruction.value.trim()?'草稿':discussion?.active?'进行中':'';
   compactState.hidden=!compactState.textContent;
   compactState.classList.toggle('needs-attention',Boolean(issue));
  }
  readingResult.hidden=!objectId;
  readingResult.textContent=data?.publicationNumber?`查看报告 V${data.publicationNumber}`:'查看此版成果';sources.hidden=!objectId;
  versionText.textContent=data?`${versionLabel}\n审核版本：${data.reviewVersion||'不可用'}\n目标引用：${data.candidate?.targetRef||'项目目标分支'}\n文件差异基于冻结候选；人工稿保留在文档工作区。\nAI助手：原 Worker（原工作线程）；任务安排：主控交接。采用后由主控完成合入与收尾。`:'';
  sourceText.textContent=data?`当前阅读对象：${objectId}\n${versionLabel}\n后续发布事实不会替换此版正文或升级发送／决定版本。`:readStatus;
  const reasons=discussion?.reasons||[];
  const needsReport=reasons.some(reason=>(typeof reason==='string'?reason:reason?.code)==='REVIEW_BINDING_REQUIRED');
  const visibleReasons=reasons.map(reason=>{
   const code=typeof reason==='string'?reason:reason?.code;
   return code==='REVIEW_BINDING_REQUIRED'||taskChat&&canSubmit&&code==='CHAT_EFFECT_UNKNOWN'?null:typeof reason==='string'?(discussionReasons[reason]||reason):reason?.message;
  }).filter(Boolean);
  queue.textContent=sourceJobId?(discussion?.phase||'正在读取主控对话…'):discussion?[discussion.active?'AI助手正在处理':'',...visibleReasons].filter(Boolean).join(' · '):reviewReadError?'原报告和未发送意见保留。':'正在读取原始工作记录…';
  if(queueOnly)queue.textContent+=(queue.textContent?' · ':'')+'新消息可排队，任务恢复前不会执行';
  if(taskChat&&discussion?.queued&&!discussion?.queueItems?.length)queue.textContent+=(queue.textContent?' · ':'')+'消息已保存，等待原会话接续';
  if(discussion?.discussionOnly)queue.textContent+=(queue.textContent?' · ':'')+'可以继续讨论，相关修改和发布等待待办决定';
  if(reviewReportOutdated(data?.files||[]))queue.textContent+=' · 已保存人工改稿；原报告未包含这些修改。';
  outdated.hidden=!reviewReportOutdated(data?.files||[]);
  outdated.textContent=outdated.hidden?'':historical||closed?'此版有已保存人工稿；冻结报告及差异不含人工改动。':'采纳时将使用已保存人工稿。冻结报告及差异不含人工改动；如需 AI 助手核对，请在讨论中选择交回人工稿。';
  if(pendingSend)queue.textContent+=' · 上次发送回执待核对；重试只核对同一请求，不另派新任务。';
  if(persistenceError)queue.textContent+=' · 发送凭据无法读取；为避免重复派工，已暂停发送与接受。';
  queue.dataset.severity=persistenceError?'danger':!discussion?'unknown':discussion.active?'running':discussion.queued?'queued':historical||closed||unavailable||!discussion.canSend?'unknown':'review';
  if(data?.merge?.status==='blocked'){queue.dataset.severity='danger';queue.textContent='审核已决定 · 应用受阻：'+(data.merge.message||data.merge.blockedCode||'请查看后台处理状态');}
  // 当前状态区的暂停/不可继续说明：只在发送/采用确因任务状态被拦、且当前
  // 报告就是最新报告时出现；正常审阅、历史只读与已决定路径不受影响。
  const heldCauses={WORK_CONTROL_HELD:'当前任务处于人工暂停或控制操作中',WORK_STATE:'当前任务已暂停',RECOVERY_REQUIRED:'原会话有待处理的恢复决定，任务暂不能继续',WORK_DEVIATION_HELD:'工作偏离问题尚待处理，任务暂不能继续'};
  // Maintenance and uncertain effects can also occur without a pause. Only
  // describe a pause when the bound report confirms the Work state.
  if(data?.status==='paused'&&!discussionHost){
    heldCauses.HOST_MAINTENANCE='当前任务已暂停，系统故障尚未处理完毕';
    heldCauses.CHAT_EFFECT_UNKNOWN='当前任务已暂停，上轮执行效果待核对';
  }
  const heldCode=(discussion?.reasons||[]).map(reason=>typeof reason==='string'?reason:reason?.code).find(code=>Object.prototype.hasOwnProperty.call(heldCauses,code));
  const heldNotice=Boolean(data&&discussion&&heldCode&&(!discussion.canSend||!data.capabilities?.canAccept)&&!pendingSend&&!persistenceError&&!historical&&!closed&&!unavailable&&!discussion.active&&!discussion.queued);
  currentState.hidden=!heldNotice;
  if(heldNotice){
    const blocked=[!discussion.canSend&&'发送',!data?.capabilities?.canAccept&&'采纳'].filter(Boolean);
    currentState.textContent=heldCauses[heldCode]+'；'+(blocked.length>1?blocked.join('与')+'当前都不可用':blocked[0]+'当前不可用')+'，任务不会自动恢复。已发布的报告和文件仍可查看；未发送的意见保留。';
    if(discussionHost)queue.dataset.severity=heldCode==='RECOVERY_REQUIRED'||heldCode==='WORK_DEVIATION_HELD'?'decision':'paused';
  }
  const onlyDiscuss=discussion?.discussionOnly===true;
  const sendLabel=pendingSend?'核对上次发送':queueOnly?'排队':onlyDiscuss?'仅讨论':'发送';
  if(workMode){
    const hint=composerShortcutHint(!pendingSend,true,sendLabel);
    if(instruction.placeholder!==hint)instruction.placeholder=hint;
  }
  setActionButton(send,'send',{text:sendLabel,label:pendingSend?'核对或重试上次发送':queueOnly?'排队等待任务恢复':onlyDiscuss?'仅讨论，修改与发布等待待办决定':'发送给原 Worker，可按意见修改和发布成果'});
  if(objectId&&!send.disabled&&!pendingSend&&!queueOnly&&!onlyDiscuss&&!historical&&!closed)queue.textContent+=(queue.textContent?' · ':'')+'原 Worker 可按意见修改并发布新版，不会自动采纳。';
  sendReason.textContent=!send.disabled?'':busy?'正在发送…':held?'正在保存或核对审核决定，请等待':composing?'请先完成输入法组合':persistenceError?'发送凭据无法读取，已暂停发送':state?.error?'草稿保存失败，请先重试保存':!draft?'正在读取本地草稿':discussionReadOnly||historical?'当前历史版本只读':closed?'审核已决定，不能继续发送':!pendingSend&&unavailable?'当前审核版本不可用':!pendingSend&&!discussion?.canSend&&!visibleReasons.length&&!needsReport&&!queueOnly?'当前线程暂不可发送':'';
  if(leaveWithTab&&!sendReason.textContent)sendReason.textContent='下一次 Tab 移动焦点，不排队';
  sendReason.hidden=!sendReason.textContent;
  verifyEffects.hidden=chatReadOnly||closed||!confirm||!discussion?.recoveryTodo;
  verifyEffects.disabled=busy||held||composing;
  returnDrafts.hidden=!(data?.files||[]).some(file=>file.draft&&file.draft.textDigest!==file.candidateDigest);
  returnDrafts.disabled=send.disabled||Boolean(pendingSend)||historical||!canHandBackDrafts();
  more.hidden=!cursor;more.disabled=loadingHistory;
  if(!busy&&!held&&!composing){for(const resolve of idleWaiters)resolve();idleWaiters.clear();}
  paintWaiting(historical,closed);
 }
 async function loadInstruction(){
  const saved=await call('instruction.read');if(disposed)return;
  instruction.value=saved.text||pendingSend?.text||'';
  draft=createReviewDraft({
   text:saved.text,revision:saved.revision,
   save:({text,revision})=>call('instruction.save',{text,expectedRevision:revision}),
   onState:({error})=>{
    instructionStatus.hidden=!error;
    instructionStatus.dataset.state=error?'error':'';
    instructionStatus.textContent=error?'⚠ 草稿保存失败，内容仍保留在当前窗口：'+(error.message||error):'';
    retry.hidden=!error;
    paint();
   },
  });
  paint();
 }
 let instructionReady=discussionHost&&!sourceJobId?loadInstruction().catch(error=>{retry.hidden=false;fail(error);throw error;}):Promise.resolve();void instructionReady.catch(()=>{});
 instruction.addEventListener('compositionstart',()=>{composing=true;paint();});instruction.addEventListener('compositionend',()=>{composing=false;paint();});
 bindComposerKeys(instruction,{
  isComposing:()=>composing,
  send:()=>{if(!send.disabled)send.click();},
  canQueue:canQueueInput,
  queue:workMode?()=>void sendDiscussion({lane:'normal'}).catch(fail):undefined,
  keepEscape:true,onLeaveTab:armed=>{leaveWithTab=armed;paint();},
  // ↑/↓ recall what the user typed into this discussion. The original task
  // request routed here from the main conversation was not typed in this input.
  history:()=>{
   const list=reader?[...entries.values()]:discussion?.taskFrame?.entries||[];
   return list.filter(entry=>entry.speaker==='user'&&typeof entry.text==='string'&&entry.text.trim()&&messageRole(entry,discussion?.taskState)==='user').sort((a,b)=>(a.sequence??0)-(b.sequence??0)||a.id.localeCompare(b.id)).map(entry=>entry.text);
  },
 });
 instruction.addEventListener('input',()=>{draft?.setText(instruction.value);paint();clearTimeout(timer);timer=setTimeout(()=>void saveAll().catch(fail),600);});
 async function saveAll(){if(!discussionHost){await nativeCall('flush');return;}await instructionReady;if(composing)throw Object.assign(Error('请先完成输入法组合。'),{code:'COMPOSING'});clearTimeout(timer);await draft?.flush();await readingQueue;if(readingError)throw readingError;}
 async function loadDiscussion(append=false,latestRequested=false){
  if(append&&(!cursor||loadingHistory))return;
  if(append&&readingProtected())throw Error('请先取消原文选区或完成输入法组合；当前阅读页未被淘汰。');
  const generation=++discussionGeneration,scrollIntent={generation:scrollGeneration,interaction,latest:latestRequested};
  const scroll=reader&&!transitioning&&!binding&&history.getClientRects().length?readingScroller():null,scrollTop=scroll?.scrollTop;
  loadingHistory=true;paint();
  try{
   await readingReady;if(discussionHost&&!readingLoaded)throw readingError||Error('任务阅读状态尚未读取');
   const args={limit:100,...(append?{cursor}:{})};
   const next=await (sourceJobId?nativeCall('intakeRead',args):taskChat||unbound()?workCall('read',args):call('discussion.read',args));if(!live()||generation!==discussionGeneration)return;
   if(!reader){discussion=next;return;}
   const frame=next.taskFrame;if(frame?.version!==1||!next.taskState)throw Error('宿主尚未提供统一Task阅读记录');
   // A selection/IME pins the visible page even if it began during the read.
   if(latestPage&&readingProtected()){
    if(binding)throw Error('请先取消原文选区或完成输入法组合；报告绑定未切换。');
    refreshAfterReading=true;return;
   }
   discussion=next;
   const scroller=readingScroller(),visible=history.getClientRects().length>0;
   const atBottom=visible&&scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<=40;
   const sent=followSent;
   if(sent&&(sent.interaction!==interaction||sent.generation!==scrollGeneration))followSent=null;
   const follow=Boolean(followSent&&visible&&!transitioning&&!binding&&(!sent.jobId||frame.entries?.some(entry=>entry.jobId===sent.jobId&&entry.speaker==='user')));
   if(follow){followSent=null;scrollIntent.latest=true;locationStatus.hidden=true;}
   if(!latestRequested&&!append&&!atBottom&&latestPage&&!historyPage)historyPage=latestPage;
   // The committed frame gets at most one scroll intent. A transition or an
   // intervening user scroll makes this read's intent ineligible.
   const canScroll=visible&&!transitioning&&!binding&&scroll===scroller&&scroller.scrollTop===scrollTop;
   if(canScroll&&!latestRequested&&!follow){
    if(!append&&atBottom)scrollIntent.latest=true;
    else scrollIntent.view=captureReading();
   }
   if(append)historyPage=next;else latestPage=next;
   cursor=(historyPage||latestPage).taskFrame.nextCursor;
   const previous=entries;entries=new Map();deltas=new Map();
   for(const page of [historyPage,latestPage].filter(Boolean)){
    for(const entry of page.taskFrame.entries||[]){const old=entries.get(entry.id)||previous.get(entry.id);if(old&&!old.streaming&&entry.streaming){entries.set(old.id,old);continue;}if(entry.replacesId)entries.delete(entry.replacesId);entries.set(entry.id,entry);}
    for(const delta of page.taskFrame.deltas||[])deltas.set(delta.id,delta);
   }
   const snapshot={...frame,entries:[...entries.values()].sort((a,b)=>(a.sequence??0)-(b.sequence??0)||a.id.localeCompare(b.id)),deltas:[...deltas.values()]},taskState={...latestPage.taskState};
   for(const field of ['jobs','receipts','todos','agents'])taskState[field]=[...new Map([...(historyPage?.taskState[field]||[]),...(latestPage.taskState[field]||[])].map(item=>[item.id,item])).values()];
   latestRange.hidden=!historyPage;
   reader.render({snapshot,state:taskState,pinnedObjectId:objectId,returnToChat:follow?sent:null,range:historyPage?'仅保留当前历史页与最新页（每页最多100条）；中间范围未常驻。更早沿原游标读取，或从最新范围连续翻页。':cursor?'当前为最新100条范围；更早原文沿固定任务游标可达。':'已读取当前宿主提供的任务范围。'});
   if(canScroll||follow)applyScroll(scrollIntent);
   presentVisibleMessages();
   more.textContent='读取更早任务记录';
  }finally{if(generation===discussionGeneration){loadingHistory=false;paint();}}
 }
 async function refresh(withDiscussion=true){
  const generation=++readGeneration;
  let next;
  try{next=sourceJobId||unbound()?null:await call('read');}
  catch(error){
   if(!live()||generation!==readGeneration)return;
   if(data||binding)throw error;
   // Keep a cold read failure separate from the discussion's draft/save notice.
   reviewReadError=error?.message||'审核请求失败';
   warn(reviewReadError);paint();return;
  }
  if(!live()||generation!==readGeneration)return;
  if(!next){data=null;await loadDiscussion();return;}
  data=next;
  reviewReadError=null;
  if(!discussionHost)initialized=true;
  warning.textContent='';
  onAvailability(Boolean(data.files?.length),root);paint();if(withDiscussion)await loadDiscussion();
 }
 async function sendDiscussion({applyDrafts=false,lane}={}){
  if(workMode&&!applyDrafts&&lane===undefined)lane=(taskChat&&discussion?.canSubmit||discussion?.canSend)?'next':'normal';
  if(send.disabled||(lane==='normal'&&!canQueueInput())||(applyDrafts&&returnDrafts.disabled))return;
  busy=true;paint();let received=false;
  const sendIntent={interaction,generation:scrollGeneration};
  try{
   await saveAll();
   const workMessage=!applyDrafts&&(taskChat||unbound());
   const binding={objectId:workMessage?null:objectId,reviewVersion:workMessage?null:data?.reviewVersion,text:instruction.value,draftRevision:draft.snapshot().revision,...(workMessage?{revision:discussion?.revision}:{})};
   if(applyDrafts&&!pendingSend){const files=(data?.files||[]).filter(file=>file.draft&&file.draft.textDigest!==file.candidateDigest).map(file=>({relPath:file.relPath,revision:file.draft.revision,digest:file.draft.textDigest}));if(!files.length)throw Error('没有可交回的已保存人工稿');const text=`固定报告：${binding.objectId}\n审核版本：${binding.reviewVersion}\n`+files.map(file=>`${file.relPath} · 人工稿修订 ${file.revision} · 摘要 ${file.digest}`).join('\n')+'\n将这些确切已保存人工稿交回AI助手执行核对；不会因此合入项目，也不代表采纳或结束。';if(!confirm||!await confirm(text,'交回人工稿并发送',{cancelLabel:'保留原稿',confirmLabel:'确认交回并发送'}))return;}
   if(!pendingSend){
    if(workMessage?binding.revision!==discussion?.revision:binding.objectId!==objectId||binding.reviewVersion!==data?.reviewVersion)throw Object.assign(Error('任务版本已变化，请重新核对；未自动改绑。'),{code:'REVIEW_TOKEN_CHANGED'});
    if(applyDrafts){
     const admission=await call('discussion.read',{limit:1});
     if(!live()||binding.objectId!==objectId||binding.reviewVersion!==data?.reviewVersion)throw Object.assign(Error('任务版本已变化，请重新核对；未自动改绑。'),{code:'REVIEW_TOKEN_CHANGED'});
     if(!admission.canHandBackDrafts)throw Error('当前回合尚未结束或报告状态已变化，人工稿和意见均已保留。');
    }
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([projectId,workId,binding.objectId,binding.reviewVersion,binding.revision,binding.text,binding.draftRevision,applyDrafts===true,lane])));
    const requestKey='review-discussion:'+Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
    await persistSend({projectId,workId,...binding,requestKey,applyDrafts:applyDrafts===true,lane});
   }
   const {objectId:sentObjectId,reviewVersion,revision,requestKey,text,applyDrafts:confirmedDrafts,lane:sentLane}=pendingSend;
   const envelope={requestKey,text,...(sentLane?{lane:sentLane}:{}),...(pendingSend.importedSkill?{importedSkill:pendingSend.importedSkill}:{})};
   let receipt;
   if(!sentObjectId&&objectId&&!taskChat){receipt=await nativeCall('receipt',{...envelope,objectId:null,revision});if(!receipt?.accepted)throw Object.assign(Error('原任务未登记此输入；草稿保留，请核对当前版本后重新发送。'),{code:'WORK_REVISION_STALE'});}
   else if(!sentObjectId)receipt=await workCall('send',{...envelope,revision});
   else receipt=await call('discussion.send',{...envelope,objectId:sentObjectId,reviewVersion,...(confirmedDrafts===true?{applyDrafts:true}:{})});
   if(reader&&sentLane!=='normal')followSent={...sendIntent,jobId:receipt?.jobId};
   received=true;
   ++discussionGeneration;discussion=null;loadingHistory=false;
   // Clear only the accepted text, not a later IME/input draft.
   if(instruction.value===text){
    const saved=draft.snapshot();
    if(saved.revision===pendingSend.draftRevision){draft.setText('');await draft.flush();instruction.value='';}
    else if(saved.text==='')instruction.value='';
   }
   await persistSend(null);
   busy=false;paint();await onChanged();await refresh();
   showConnectionHold(receipt);
  }catch(error){
   const stale=['WORK_REVISION_STALE','REVIEW_TOKEN_CHANGED','REVIEW_VERSION_STALE','REVIEW_CANDIDATE_STALE'].includes(error.code);
   const rejected=stale||['HOST_MAINTENANCE','WORK_CONTROL_HELD','NATIVE_DRAFT_PENDING','SERVICE_FAULT_HELD','REVIEW_BINDING_REQUIRED','WORK_PROBLEM_PENDING','RECOVERY_REQUIRED','WORK_DEVIATION_HELD','REVIEW_CONTINUE_PENDING'].includes(error.code)||/^(INVALID_|BAD_|CHAT_|WORK_BUSY$|WORK_STATE$|WORK_ENDED$|CANDIDATE_REQUIRED$|IPC_DENIED$)/.test(error.code||'')||/_DENIED$|_PAUSED$/.test(error.code||'');
   if(!received&&pendingSend?.importedSkill&&/SKILL/.test(error.code||''))await persistSend(null);
   if(!received&&rejected){await persistSend(null);await refresh();if(stale)throw Object.assign(Error('审核版本已变化，请重新核对最新报告与人工稿后再次发送；本次未自动重发。'),{code:error.code});}
   throw error;
  }
  finally{busy=false;paint();}
 }
 async function discardReview(){
  if(discard.disabled)return;
  decisionStatus.hidden=true;await saveAll();await nativeCall('modal',{held:true});try{await onDiscard?.();}finally{await nativeCall('modal',{held:false});}
 }
 async function acceptReview(){
  if(accept.disabled)return;decisionStatus.hidden=true;busy=true;paint();
  const generation=bindingGeneration,reviewVersion=data.reviewVersion;
  const checkVersion=()=>{
   if(generation!==bindingGeneration||data?.reviewVersion!==reviewVersion||!data?.capabilities?.canAccept||decisionButtons.hidden||!reviewVersionAvailable(data))throw Error('审核版本或状态已变化，请重新核对文档并再次确认。');
  };
  try{
   await saveAll();await nativeCall('modal',{held:true});if(!live())return;checkVersion();
   const fileCount=data.files?.length||0,target=(data.candidate?.targetRef||'项目目标分支').replace(/^refs\/heads\//,'');
   const summary=[taskName,data.publicationNumber?`报告 V${data.publicationNumber}`:`工作修订 ${data.revision}`,`${fileCount} 个文件`].join(' · ');
   const paths=(data.files||[]).map(file=>`${file.relPath}${file.draft&&file.draft.textDigest!==file.candidateDigest?'（采用人工改稿）':''}`).join('\n');
   const unsent='\n未发送的意见不会交给AI，也不会用于修改本次采纳的文件；保留在本工作。';
   if(!await confirm(`${summary}\n${paths}${unsent}\n将当前审核稿写入项目（${target}），并结束这项工作。应用和后台清理完成后才显示已结束；完整审核版本可在“版本与技术详情”查看。`,taskName+' · 采纳并结束',{cancelLabel:'返回审阅',confirmLabel:'采纳并结束'})||!live())return;
   checkVersion();
   const key='accept:'+reviewVersion,requestKey=keys.get(key)||crypto.randomUUID();keys.set(key,requestKey);
   const response=await invoke('workspace.review.decide',{projectId,workId,objectId,action:'accept',reviewVersion,requestKey});
   if(!response.ok){if(response.error?.code==='REVIEW_TOKEN_CHANGED'){await refresh();throw Object.assign(Error('跨文档保存后审核版本已变化，请重新核对文档并再次确认。'),{code:response.error.code});}throw Object.assign(Error(response.error?.message||'审核决定失败'),{code:response.error?.code});}
   accepted=true;keys.delete(key);await onChanged();await refresh();
  }finally{try{await nativeCall('modal',{held:false});}finally{busy=false;paint();}}
 }
 async function observe(){
  // A report can recover its first read on focus or a host update. Only the
  // discussion window must wait for its independent draft/reader setup.
  if(!live()||!root.isConnected||(discussionHost&&!initialized)||binding)return;
  if(observing||busy){observeAgain=true;return;}observing=true;
  try{do{observeAgain=false;await refresh();}while(observeAgain&&!busy&&!binding&&live());}catch(error){fail(error);}finally{observing=false;}
 }
 let refreshAfterReading=false;
 function resumeRefresh(){
  if(!refreshAfterReading||readingProtected())return;
  refreshAfterReading=false;
  void observe();
 }
 async function bind(nextObjectId){
  if(nextObjectId===objectId)return;
  await saveAll();if(!live())return;
  if(!discussionHost){await nativeCall('bind',{nextObjectId});if(!live())return;}
  const previous={objectId,data,discussion,accepted,reviewReadError};
  ++readGeneration;++discussionGeneration;++scrollGeneration;++bindingGeneration;
  reviewReadError=null;
  if(!discussionHost){opening=null;setOpening(false);setExpanded(false);openingStatus.hidden=true;}
  binding=true;objectId=nextObjectId;root.dataset.managedReview=objectId;accepted=false;data=null;discussion=null;paint();
  decisionStatus.hidden=true;
  try{await (earlyDiscussion?loadDiscussion():refresh());locationStatus.hidden=true;}
  catch(error){
   if(discussionHost){({objectId,data,discussion,accepted,reviewReadError}=previous);root.dataset.managedReview=objectId;paint();}
   throw error;
  }finally{binding=false;paint();}
 }
 const onFocus=()=>void observe();window.addEventListener('focus',onFocus);
 const readingEvents=new AbortController();
 document.addEventListener('selectionchange',resumeRefresh,{signal:readingEvents.signal});
 instruction.addEventListener('compositionend',resumeRefresh,{signal:readingEvents.signal});
 let viewportFrame=0,viewportRefreshing=false,viewportAgain=false;
 async function refreshNativeViewport(){if(disposed||discussionHost||!reviewWindow)return;if(viewportRefreshing){viewportAgain=true;return;}viewportRefreshing=true;try{do{viewportAgain=false;await nativeCall('refresh');}while(viewportAgain&&!disposed);}catch(error){fail(error);}finally{viewportRefreshing=false;}}
 const onViewportChanged=()=>{if(!discussionHost&&reviewWindow&&!viewportFrame)viewportFrame=window.requestAnimationFrame(()=>{viewportFrame=0;void refreshNativeViewport();});};window.addEventListener('resize',onViewportChanged);
 const beforeUnload=event=>{if(composing||readingDirty.size||draft?.snapshot().dirty||draft?.snapshot().pending){void saveAll().catch(fail);event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',beforeUnload);
 const unsubscribe=window.nozeli?.subscribe('agent',event=>{if(event.projectId!==projectId)return;if(event.kind==='managed-state'&&modelShown&&modelAllowed)agentModel?.update({model:true});if(['managed-state','managed-timeline'].includes(event.kind))void observe();});
 const onStorage=event=>{if(event.key!==pendingKey)return;try{pendingSend=JSON.parse(event.newValue||'null');persistenceError=null;}catch(error){persistenceError=error;}paint();};window.addEventListener('storage',onStorage);
 const unsubscribeControl=window.nozeli?.subscribe('workspace.control',event=>{
  if(discussionHost||disposed||event.projectId!==projectId||event.workId!==workId)return;
  if(event.type==='review-discussion-latest'&&live())void Promise.resolve(onOpenLatest?.()).catch(fail);
  if(event.type==='review-discussion-visibility'&&event.objectId===objectId&&typeof event.shown==='boolean'){
   ++visibilityRevision;setExpanded(event.shown);if(event.shown)openingStatus.hidden=true;
  }
 });
 versions.addEventListener('close',()=>void nativeCall('modal',{held:false}).catch(fail));
 if(!discussionHost)paint();
 const ready=discussionHost?Promise.all([instructionReady,earlyDiscussion?loadDiscussion():refresh()]).then(()=>{initialized=true;}).catch(error=>{fail(error);throw error;}):refresh().catch(fail);
 void ready.catch(()=>{});
 const surface={root,ready,save:saveAll,observe,refresh,show,hide,bind,updateAvailability:paint,async openDetails(){if(versions.open)return;await nativeCall('modal',{held:true});versions.showModal();},get composing(){return composing;},get processing(){return busy||held||composing;},get localWindow(){return reviewWindow;},barrier(event){if(event.projectId!==projectId||event.workId!==workId||event.objectId!==objectId)return;held=event.held===true;paint();},get retained(){return busy||held||composing||readingDirty.size>0||draft?.snapshot().dirty||draft?.snapshot().pending;},destroy(){if(surface.retained)return false;disposed=true;readingEvents.abort();agentModel?.dispose();if(reviewWindow)void reviewWindow.dispose().catch(fail);unsubscribe?.();unsubscribeControl?.();clearTimeout(timer);if(viewportFrame)window.cancelAnimationFrame(viewportFrame);reader?.destroy();materials?.destroy();surfaces.delete(surface);window.removeEventListener('resize',onViewportChanged);window.removeEventListener('storage',onStorage);window.removeEventListener('focus',onFocus);window.removeEventListener('beforeunload',beforeUnload);root.remove();return true;}};
 surface.updateState=()=>{
  const saved=draft?.snapshot();
  const dirty=Boolean(composing||readingDirty.size||saved?.dirty||saved?.pending||saved?.error);
  const modal=[...document.querySelectorAll('dialog[open],[aria-modal="true"]')].some(node=>node.getClientRects().length>0);
  const blocked=Boolean(modal||busy||held||binding||transitioning||pendingSend||persistenceError||readingError);
  return {ready:initialized&&!disposed,dirty,blocked,reasonCode:composing?'composition':modal?'modal':dirty||blocked?'discussion':''};
 };
 surface.whenIdle=()=>{if(!surface.processing)return Promise.resolve();queue.textContent+=' · 已记录查看最新报告，将在当前保存完成后切换。';return new Promise(resolve=>idleWaiters.add(resolve));};
 surfaces.add(surface);return surface;
}
