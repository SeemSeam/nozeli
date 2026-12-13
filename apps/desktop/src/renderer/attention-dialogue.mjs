import {appendFrontdeskRouteContext} from './frontdesk-routes.mjs';
import {mergeConsentBindingFields,sameDispositionBinding,sameMergeConsentBinding,mergeConsentBinding} from '../domain/work-disposition.mjs';

// The inbox identifies a duty, never an approval object. Read that object anew
// on every snapshot, and never combine an old binding with a new request.
function consentTodo(todo,disposition){
 const consent=disposition?.mergeConsent,request=consent?.request,b=consent?.binding;
 if(!consent?.required||consent.status!=='pending'||request?.pending!==true||!request.id||!Number.isSafeInteger(request.version)||request.version<1||!/^[a-f0-9]{64}$/.test(request.effectHash)||
    !sameMergeConsentBinding(b,mergeConsentBinding(b))||!sameDispositionBinding(b,disposition.binding)||b.workId!==todo.workId||b.revision!==todo.revision||
    ![b.objectId,b.candidateCommit,b.repo,b.targetRef,b.targetHead].every(value=>typeof value==='string'&&value.trim()))throw Error('批准请求、候选或目标未核实，请重新核对。');
 return {...todo,destination:{kind:'merge-consent',workId:todo.workId,requestId:request.id,expectedVersion:request.version,question:{method:'merge-consent',effectHash:request.effectHash,binding:b,candidateCommit:b.candidateCommit,reviewVersion:b.reviewVersion,repo:b.repo,targetRef:b.targetRef}}};
}
export function mountMergeConsentDialogue(container,{readDisposition,...options}){
 const {document,todo,current,onRefresh}=options;
 const note=document.createElement('p'),retry=document.createElement('button'),body=document.createElement('div');
 note.setAttribute('role','status');retry.type='button';retry.dataset.attentionRecheck='';
 retry.onclick=()=>{
  if(!current()||retry.hidden)return;
  if(replacement)return update(replacement,true);
  return Promise.resolve().then(onRefresh).catch(error=>unavailable(error.message));
 };
 container.replaceChildren(note,retry,body);
 let serial=0,ui=null,replacement=null;
 function unavailable(message){
  ++serial;if(!current())return;
  ui?.update(null);note.hidden=false;note.textContent=message;retry.hidden=Boolean(ui);retry.textContent='重新核对';replacement=null;
 }
 async function update(next,reopen=false){
  if(!current())return;
  if(!next||next.status!=='open'||next.id!==todo.id||next.kind!==todo.kind||next.workId!==todo.workId||next.revision!==todo.revision){unavailable('原合入请求已结束或版本已变化。');return;}
  const ticket=++serial;
  ui?.update(null);retry.hidden=true;note.hidden=false;note.textContent='正在核对原合入请求…';
  try{
   const disposition=await readDisposition();if(ticket!==serial||!current())return;
   const enriched=consentTodo(next,disposition);
   note.hidden=true;
   replacement=null;
   if(ui&&!ui.matches(enriched)){
    if(!reopen){
     ui.update(enriched);replacement=next;retry.hidden=false;retry.textContent='重新核对新请求';return;
    }
    body.replaceChildren();ui=null;
   }
   if(ui)ui.update(enriched);
   else{
    let view;
    view=mountAttentionDialogue(body,{...options,todo:enriched,current:()=>current()&&ui===view});
    ui=view;ui.update(enriched);
   }
  }catch(error){if(ticket===serial&&current())unavailable('合入批准待核对：'+error.message);}
 }
 return {update,unavailable};
}

// Native answers stay bound to one source interaction, separate from conversation input.
export function mountAttentionDialogue(container,{document,projectId,todo,invoke,current,onRefresh,openSettings,recover,drafts,confirm:confirmDialog,skipClarification,meta={}}){
 const destination=todo.destination||{},question=destination.question,isRoute=destination.kind==='frontdesk-route',isPermission=destination.kind==='effect-permission',isGrantRevoke=destination.kind==='effect-grant',isMergeConsent=destination.kind==='merge-consent',isDecision=isRoute||isPermission||isGrantRevoke||isMergeConsent,attentionId=isRoute?destination.proposalId:destination.requestId??destination.grantId;
 const isNativeApproval=destination.kind==='conversation'&&question?.method==='approve';
 const binding=entry=>{const d=entry?.destination||{},q=d.question||{};return JSON.stringify([projectId,entry?.id,d.kind,d.target,d.ownerId,d.threadId,d.interactionId,q.method,...(['frontdesk-route','effect-permission','effect-grant','merge-consent'].includes(d.kind)?[d.proposalId??d.requestId??d.grantId,d.expectedVersion,d.sourceJobId]:[]),...(d.kind==='effect-permission'?[q.command,q.args,q.cwd,q.elevation,q.effectHash]:[]),...(d.kind==='effect-grant'?[q.command,q.effectHash,q.grantedAt,q.expiresAt]:[]),...(d.kind==='merge-consent'?[d.workId,q.effectHash,...mergeConsentBindingFields.map(key=>q.binding?.[key])]:[])]);};
 const identity=binding(todo);
 const storageKey='nozeli-attention:'+identity;
 // An approval choice lives only on this page. A new binding or reopening
 // starts with no selection, even if this request has appeared previously.
 let saved=isMergeConsent?{}:drafts.get(identity);
 if(!saved){try{saved=JSON.parse(sessionStorage.getItem(storageKey)||'{}');}catch{saved={};}drafts.set(identity,saved);}
 let pending=false,latest=todo,phase='answering';
 const node=(tag,text)=>Object.assign(document.createElement(tag),text===undefined?{}:{textContent:text});
 const section=node('section');section.className='managed-attention-dialogue';section.setAttribute('aria-label','待办对话');
 section.dataset.attentionConversation=todo.id;
 if(isDecision){section.dataset.attentionKind=destination.kind;section.dataset.attentionId=attentionId;}
 // Compact header: the question title appears once; live status sits beside it; raw
 // identities collapse behind human names that are only shown when actually known.
 const header=node('header');header.className='managed-attention-header';header.dataset.attentionHeader='';
 const heading=node('h2',isRoute?'处理方式决定':isPermission?'提权/敏感执行授权':isGrantRevoke?'任务执行授权（可撤销）':isMergeConsent?'一次性本地合入批准':isNativeApproval?'原生操作授权':question?.method==='askDialog'?'待回答':(question?.title||todo.title||'待办对话'));heading.dataset.attentionTitle='';
 const status=node('p');status.dataset.attentionStatus='';status.setAttribute('role','status');
 const names=[meta.projectName,meta.sourceName].filter(value=>typeof value==='string'&&value.trim());
 header.append(heading);
 if(names.length){const line=node('p','来源 '+names.join(' · '));line.className='managed-attention-names';line.dataset.attentionNames='';header.append(line);}
 header.append(status);
 const source=node('details');source.dataset.attentionSource='';
 const ids=['项目 '+projectId,'待办 '+todo.id,destination.target?'会话 '+destination.target:null,destination.ownerId?'所有者 '+destination.ownerId:null,destination.threadId?'线程 '+destination.threadId:null,destination.interactionId?'交互 '+destination.interactionId:null,isDecision?'决定 '+attentionId:null,isDecision?'版本 '+destination.expectedVersion:null,isDecision?'来源请求 '+destination.sourceJobId:null].filter(Boolean).join(' · ');
 const idsLine=node('p',ids);idsLine.className='managed-attention-ids';
 source.append(node('summary','来源详情'),idsLine);header.append(source);
 const explanation=node('p');explanation.className='managed-attention-explanation';
 explanation.textContent=isDecision||isNativeApproval?'':destination.kind==='conversation'&&question?[question.detail].filter(value=>typeof value==='string'&&value).join('\n'):(todo.text||'');
 const form=node('form'),fields=node('fieldset'),actions=node('div');actions.className='managed-attention-actions';
 form.append(fields,actions);section.append(header,...(explanation.textContent?[explanation]:[]),form);container.append(section);
 const retain=()=>{if(isMergeConsent)return;drafts.set(identity,saved);try{sessionStorage.setItem(storageKey,JSON.stringify(saved));}catch{}};
 const setStatus=(text,state='')=>{status.textContent=text;if(state)status.dataset.state=state;else delete status.dataset.state;};
 const control=(text,run,variant)=>{const b=node('button',text);b.type='button';b.className='ui-action';if(variant)b.dataset.uiAction=variant;b.onclick=()=>Promise.resolve().then(run).catch(error=>{setStatus(error.message,'error');});return b;};
 const paragraph=text=>{const p=node('p',text);fields.append(p);return p;};
 const textInput=(key,label,{value='',placeholder='',multiline=false}={})=>{const wrap=node('label',label);wrap.className='attention-text';const input=node(multiline?'textarea':'input');if(!multiline)input.type='text';input.dataset.attentionInput=key;input.value=saved[key]??value;input.placeholder=placeholder;input.oninput=()=>{saved[key]=input.value;retain();};wrap.append(input);fields.append(wrap);return input;};
 // Optional fields stay collapsed until used; a nonempty draft reopens them and
 // closing the toggle never discards what was typed (the input keeps its value).
 const collapsible=(key,summaryText,{multiline=false,placeholder=''}={})=>{const wrap=node('details');wrap.className='attention-extra';wrap.dataset.attentionExtra=key;const input=node(multiline?'textarea':'input');if(!multiline)input.type='text';input.dataset.attentionInput=key;input.setAttribute('aria-label',summaryText);input.value=saved[key]??'';input.placeholder=placeholder;input.oninput=()=>{saved[key]=input.value;retain();};wrap.append(node('summary',summaryText),input);if(String(saved[key]??'').length>0)wrap.open=true;fields.append(wrap);return input;};
 // Whole choice cards keep the native radio/checkbox focusable inside the label, so
 // keyboard focus, space and arrow keys keep working; selecting never submits.
 const choice=(key,label,options,{multi=false,recommended=null}={})=>{const group=node('fieldset');group.dataset.attentionChoices='';const legend=node('legend',label);group.append(legend);const inputs=[],cards=[];let matched=false;
  // Markers are recomputed for every card in the group, so a formerly selected
  // radio never keeps a stale data-attention-selected flag.
  const markAll=()=>{for(let i=0;i<inputs.length;i++){if(inputs[i].checked)cards[i].dataset.attentionSelected='true';else delete cards[i].dataset.attentionSelected;}};
  options.forEach((option,index)=>{const labelText=typeof option==='string'?option:option.label;if(typeof labelText!=='string')return;
   const card=node('div');card.className='attention-choice';card.dataset.attentionOption=labelText;
   const row=node('label');const input=node('input');input.type=multi?'checkbox':'radio';input.name=key;input.value=labelText;input.checked=multi?(saved[key]||[]).includes(labelText):saved[key]===labelText;
   input.onchange=()=>{saved[key]=multi?inputs.filter(i=>i.checked).map(i=>i.value):input.value;retain();markAll();};
   row.append(input);const body=node('span');body.className='attention-choice-body';const text=node('span',labelText);text.className='attention-choice-label';body.append(text);
   if(typeof option==='object'&&option.description){const description=node('small',option.description);description.className='attention-choice-desc';body.append(description);}
   row.append(body);
   if((typeof recommended==='number'&&recommended===index)||(typeof recommended==='string'&&recommended===labelText)){matched=true;const badge=node('span','推荐');badge.className='attention-choice-badge';badge.dataset.attentionRecommended='';row.append(badge);}
   card.append(row);
   if(typeof option==='object'&&option.preview!=null){const preview=node('details');preview.className='attention-choice-preview';preview.dataset.attentionPreview=labelText;const pre=node('pre',typeof option.preview==='string'?option.preview:JSON.stringify(option.preview,null,2));preview.append(node('summary','展开预览'),pre);card.append(preview);}
   group.append(card);inputs.push(input);cards.push(card);});
  if(!matched&&recommended!=null&&recommended!==false){const note=node('span','推荐：'+(typeof recommended==='string'?recommended:JSON.stringify(recommended)));note.dataset.attentionRecommendation='';legend.append(note);}
  markAll();fields.append(group);return ()=>multi?inputs.filter(i=>i.checked).map(i=>i.value):inputs.find(i=>i.checked)?.value;};
 let readAnswer=null,allowCancel=!skipClarification&&question?.capability?.cancel!==false,draftPair=null,settingsButton=null,recoverButton=null;
 const method=question?.method;
 if(isRoute){
  allowCancel=false;
  appendFrontdeskRouteContext(fields,{document,route:question||{}});
  const options=[{label:'送到后台',action:'background',description:'只继续原任务尚未完成的动作，不扩大授权范围。'},{label:'继续前台',action:'continue',description:'在前台已有能力范围内继续；不增加 shell 或其他权限。'},{label:'暂不继续',action:'cancel',description:'暂停本请求，保留已完成修改，不自动重试。'}];
  const read=choice('route','请选择处理方式',options);
  for(const input of fields.querySelectorAll('input')){const option=options.find(option=>option.label===input.value);if(option)input.dataset.attentionRouteAction=option.action;}
  readAnswer=()=>{const option=options.find(option=>option.label===read());if(!option)throw Error('请明确选择处理方式。');return option.action;};
 }else if(isPermission){
  allowCancel=false;
  const technical=node('details');technical.dataset.attentionPermissionTechnical='';technical.append(node('summary','核对完整命令与原任务'));
  const detail=(key,label,text,{collapsed=false}={})=>{const block=node('section');block.dataset.attentionPermissionDetail=key;block.append(node('h3',label),node('p',text||'未提供'));(collapsed?technical:fields).append(block);};
  const elevated=question?.elevation==='admin';
  detail('type','申请权限',elevated?'root / 管理员执行':'当前用户敏感执行');
  detail('scope','操作与范围',String(question?.command??'')+' · '+String(question?.cwd??'')+'；仅原任务、此冻结命令及参数');
  detail('purpose','申请原因',question?.purpose);
  detail('risk','具体风险',question?.risk||(elevated?'管理员命令可能影响系统与目录外文件，不能保证可回滚。':'命令可影响当前用户可访问的文件与资源，不能保证可回滚。'));
  detail('original','原任务',question?.originalText,{collapsed:true});
  const args=(Array.isArray(question?.args)?question.args:[]).map(value=>JSON.stringify(String(value))).join(' ');
  detail('command','完整命令',String(question?.command??'')+' '+args,{collapsed:true});
  detail('cwd','工作目录',question?.cwd,{collapsed:true});
  if(question?.remainingActions)detail('remaining','批准后继续的剩余动作',question.remainingActions,{collapsed:true});
  if(question?.completedOperations?.length){const receipts=node('section');receipts.dataset.attentionPermissionDetail='receipts';receipts.append(node('h3','已完成操作回执（保留，不重放）'),node('pre',JSON.stringify(question.completedOperations,null,2)));technical.append(receipts);}
  detail('hash','冻结效果哈希',String(question?.effectHash??''),{collapsed:true});
  technical.append(node('p',elevated?'工作目录不是文件访问沙箱。提权仍须逐次系统认证；认证取消、失败或执行结果未知，不自动重放。':'仅按明确决定执行并留回执，不扩大到其他任务。'));
  fields.append(technical);
  // The host normalized and validated the frozen DTO (OS-absolute cwd per
  // platform); the renderer only checks shape, never POSIX-only patterns that
  // would strand Windows paths without authorization controls.
  const valid=typeof question?.command==='string'&&question.command.trim()&&typeof question?.cwd==='string'&&question.cwd.trim()&&typeof question?.effectHash==='string'&&/^[a-f0-9]{64}$/.test(question.effectHash)&&Array.isArray(question.args)&&question.args.every(v=>typeof v==='string');
  if(valid){
   const options=[{label:'仅允许执行这一次',action:'approve-once'},{label:'本任务内允许该冻结命令',action:'approve-task',description:'仅相同命令、参数和目录；撤销、到期、任务结束或重启失效。'},{label:'拒绝此执行',action:'deny'},{label:'暂不授权',action:'cancel'}];
   const read=choice('permission',(elevated?'请选择提权执行授权决定':'请选择敏感执行授权决定'),options);
   for(const input of fields.querySelectorAll('input')){const option=options.find(option=>option.label===input.value);if(option)input.dataset.attentionPermissionAction=option.action;}
   readAnswer=()=>{const option=options.find(option=>option.label===read());if(!option)throw Error('请明确选择授权决定。');return option.action;};
  }else paragraph('请求未提供可核对的命令、工作目录或冻结哈希；请刷新核对，不会默认授权。');
 }else if(isGrantRevoke){
  allowCancel=false;
  const technical=node('details');technical.dataset.attentionPermissionTechnical='';technical.append(node('summary','核对授权命令与有效期'));
  const detail=(key,label,text,{collapsed=false}={})=>{const block=node('section');block.dataset.attentionPermissionDetail=key;block.append(node('h3',label),node('p',text||'未提供'));(collapsed?technical:fields).append(block);};
  detail('type','授权类型','本任务冻结命令执行授权');
  detail('scope','操作与范围',String(question?.command??'')+' · '+String(question?.cwd??'')+'；仅原任务，不覆盖其他命令');
  detail('risk','具体风险',question?.risk||'保留后可继续准入同一冻结命令；撤销不逆转已执行效果，结果未知的执行需单独核对。');
  detail('command','已授权的冻结命令',String(question?.command??'')+' '+(question?.args||[]).map(value=>JSON.stringify(String(value))).join(' '),{collapsed:true});
  detail('cwd','工作目录',question?.cwd,{collapsed:true});
  detail('window','授权窗口','自 '+String(question?.grantedAt??'')+(question?.expiresAt?' 至 '+question.expiresAt:'（任务结束或重启失效）'),{collapsed:true});
  detail('hash','冻结效果哈希',String(question?.effectHash??''),{collapsed:true});
  if(question?.originalText)detail('original','原任务',question.originalText,{collapsed:true});
  if(question?.completedOperations?.length){const receipts=node('section');receipts.dataset.attentionPermissionDetail='receipts';receipts.append(node('h3','已完成操作回执'),node('pre',JSON.stringify(question.completedOperations,null,2)));technical.append(receipts);}
  fields.append(technical);
  const options=[{label:'撤销本任务的执行授权',action:'revoke',description:'之后同一冻结命令需重新申请；已执行效果不受影响。'},{label:'保留授权',action:'keep',description:'不撤销；此待办可稍后再看。'}];
  const read=choice('grant','请选择',options);
  for(const input of fields.querySelectorAll('input')){const option=options.find(option=>option.label===input.value);if(option)input.dataset.attentionGrantAction=option.action;}
  readAnswer=()=>{const option=options.find(option=>option.label===read());if(!option)throw Error('请明确选择。');if(option.action==='keep'){phase='cancelled';throw Error('已选择保留授权；未提交任何决定，可关闭此视图。');}return option.action;};
 }else if(isMergeConsent){
  allowCancel=false;
  const detail=(key,label,text)=>{const block=node('section');block.dataset.attentionPermissionDetail=key;block.append(node('h3',label),node('p',text||'未提供'));fields.append(block);};
  detail('candidate','本地合入候选',String(question?.candidateCommit??'').slice(0,12));
  detail('review','版本','任务第 '+question?.binding?.revision+' 版 · 审校 '+(question?.reviewVersion??'未绑定')+' · 请求第 '+destination.expectedVersion+' 版');
  detail('repo','仓库 / 目标分支',[question?.repo,question?.targetRef].filter(Boolean).join(' · ')||'未提供');
  const hash=node('details');hash.dataset.attentionPermissionDetail='hash';hash.append(node('summary','核对完整标识'),node('pre',JSON.stringify({...question?.binding,effectHash:question?.effectHash},null,2)));fields.append(hash);
  const valid=question?.candidateCommit&&question?.repo&&question?.targetRef&&question?.binding?.workId===destination.workId&&sameMergeConsentBinding(question?.binding,mergeConsentBinding(question?.binding))&&/^[a-f0-9]{64}$/.test(question.effectHash)&&destination.requestId&&Number.isSafeInteger(destination.expectedVersion);
  if(valid){
   const options=[{label:'仅此一次：批准该候选本地合入',action:'approve',description:'按原队列合入上方目标，不重放任务、不改写原请求。'},{label:'拒绝本次合入',action:'deny',description:'保持阻断，保留成果和现场。'}];
   const read=choice('mergeConsent','请选择合入批准决定',options);
   for(const input of fields.querySelectorAll('input')){const option=options.find(option=>option.label===input.value);if(option)input.dataset.attentionMergeConsentAction=option.action;}
   readAnswer=()=>{const option=options.find(option=>option.label===read());if(!option)throw Error('请明确选择合入批准决定。');return option.action;};
  }else paragraph('待办缺少可核对的候选提交、请求版本或绑定身份；请刷新核对，不会默认授权。');
 }else if(destination.kind==='conversation'&&question){
  if(question.capability?.respond===false){
   allowCancel=false;paragraph('原生会话当前不支持响应此交互：'+(question.capability.reason||method||'未知方法')+'。不会生成替代答案、发送普通消息或跳转终端。');
  }else if(method==='select'&&Array.isArray(question.options)){
   const read=choice('selection','请选择',question.options);readAnswer=()=>{const answer=read();if(answer===undefined)throw Error('请选择一个选项。');return answer;};
  }else if(method==='confirm'){
   if(question.message)paragraph(question.message);const read=choice('confirm','确认决定',[{label:'确认'},{label:'拒绝'}]);readAnswer=()=>{const value=read();if(!value)throw Error('请明确选择确认或拒绝。');return value==='确认';};
  }else if(method==='input'||method==='editor'){
   const input=textInput('text','回答',{value:question.prefill??'',placeholder:question.placeholder??'',multiline:method==='editor'});readAnswer=()=>input.value;
  }else if(method==='askDialog'&&Array.isArray(question.questions)){
   const readers=question.questions.map((q,index)=>{if(q.header)paragraph(q.header);const recommended=q.recommended!=null&&q.recommended!==false?q.recommended:null;const selected=choice('question:'+index,q.question||q.id,q.options||[],{multi:q.multi===true,recommended});const custom=collapsible('custom:'+index,'其他回答（可选）',{multiline:true}),note=collapsible('note:'+index,'备注（可选）');return ()=>({id:q.id,selectedOptions:q.multi?selected():(selected()===undefined?[]:[selected()]),...(custom.value?{customInput:custom.value}:{}),...(note.value?{note:note.value}:{})});});
   readAnswer=()=>({kind:'submit',results:readers.map(read=>read())});
  }else if(method==='approve'){
   const detail=(key,label,text)=>{const block=node('section');block.dataset.attentionPermissionDetail=key;block.append(node('h3',label),node('p',text));fields.append(block);};
   detail('type','申请权限','原生会话操作授权');
   detail('scope','操作与范围',question.prompt?.compact||question.title||'来源未提供简要操作范围，请展开原始请求核对。');
   detail('risk','风险说明',question.risk||question.detail||'来源未提供具体风险说明；请核对原始请求，不能据此认定操作安全。');
   if(question.prompt?.full){const technical=node('details');technical.dataset.attentionPermissionTechnical='';technical.append(node('summary','核对原始授权请求'),node('pre',question.prompt.full));fields.append(technical);}
   const options=[{label:'仅允许本次',value:'once'},{label:'拒绝',value:'deny'}];if(question.prompt?.session)options.push({label:'允许本会话',value:'session'});
   for(const grant of question.prompt?.grants||[])if(['folder','target'].includes(grant.scope)){options.push({label:grant.label,value:{grant:grant.scope,always:false}});options.push({label:grant.alwaysLabel,value:{grant:grant.scope,always:true}});}
   const read=choice('approval','授权决定',options);readAnswer=()=>{const label=read(),selected=label===undefined?null:options.find(option=>option.label===label);if(!selected)throw Error('请选择授权决定。');return selected.value;};
  }else if(method==='plan'&&Array.isArray(question.options)){
   allowCancel=false;if(question.planContent){const pre=node('pre',question.planContent);fields.append(pre);}if(question.planFilePath)paragraph(question.planFilePath);
   const options=question.options.filter(option=>!option.disabled&&['execute','compact','keep','refine','save'].includes(option.id));const read=choice('plan','计划决定',options),feedback=collapsible('feedback','反馈（可选；选择“细化计划”时必填）',{multiline:true});
   const tiers=question.tiers||[],role=tiers.length?choice('role','执行角色（可选）',tiers.map(tier=>({label:[tier.role,tier.provider,tier.model,tier.thinkingLevel].filter(Boolean).join(' · ')}))):null;
   readAnswer=()=>{const label=read(),selected=label===undefined?null:options.find(option=>option.label===label);if(!selected)throw Error('请选择计划操作。');if(selected.id==='refine'&&!feedback.value.trim())throw Error('细化计划需要填写反馈。');const tier=role?tiers.find(tier=>[tier.role,tier.provider,tier.model,tier.thinkingLevel].filter(Boolean).join(' · ')===role()):null;return {choice:selected.id,...(feedback.value?{feedback:feedback.value}:{}),...(tier&&['execute','compact','keep'].includes(selected.id)?{role:tier.role}:{})};};paragraph('原生计划界面不支持取消；只有明确提交所选操作才会响应。');
  }else{allowCancel=false;paragraph('当前工作区不支持原生交互方法：'+(method||'未知')+'。未生成替代答案，也不会跳转终端或发送普通消息。');}
 }else if(destination.kind==='native-draft'){
  allowCancel=false;
  paragraph('读取并编辑来源原生会话的未发送文字。保存前宿主保留原文；图片保持不变，保存不会自动发送，也不会改动主对话草稿。');
  const editor=textInput('nativeDraft','原生未发送文字',{multiline:true});editor.dataset.attentionNativeDraft='';
  const load=control('读取原生草稿',()=>draftOperation(async()=>{
   const result=await invoke('managed.attention.draft.read',{projectId,todoId:todo.id});if(!result.ok)throw Error(result.error?.message||'原生草稿读取失败');if(!same())throw Error('原生会话已变化，读取结果未应用。');
   saved.nativeOriginal=result.value.text;if(saved.nativeDraft===undefined){saved.nativeDraft=result.value.text;editor.value=result.value.text;}retain();setStatus('已读取来源草稿。编辑后需明确保存，不会自动发送。');
  }));load.dataset.attentionDraftRead='';
  const save=control('保存原生草稿（不发送）',()=>draftOperation(async()=>{
   if(typeof saved.nativeOriginal!=='string')throw Error('请先读取原生草稿，确认来源原文。');
   const result=await invoke('managed.attention.draft.write',{projectId,todoId:todo.id,expectedText:saved.nativeOriginal,text:editor.value});if(!result.ok)throw Error(result.error?.message||'原生草稿保存失败');saved.nativeOriginal=editor.value;saved.nativeDraft=editor.value;retain();setStatus('原生文字已保存；图片未改动，未自动发送。');try{await onRefresh();}catch{status.textContent+=' 状态刷新失败，可点击“刷新状态”重试。';}
  }),'primary');save.dataset.attentionDraftWrite='';
  draftPair={load,save};
 async function draftOperation(run){if(pending||!same())throw Error('来源待办已变化，编辑保留。');pending=true;fields.disabled=true;for(const b of actions.querySelectorAll('button'))b.disabled=true;try{await run();}catch(error){setStatus(error.message+'；编辑内容保留。','error');}finally{pending=false;update(latest);}}
 }else{
  allowCancel=false;
  paragraph(destination.kind==='settings'?'此事项需要配置账号、服务或 Agent 资源。设置完成后请刷新核对；不会自动发送对话草稿。':'此事项需要恢复或核对原会话。恢复不代表重放旧任务，也不会发送未提交草稿。');
  settingsButton=control('打开相关设置',()=>openSettings(destination.section||'settings-provider'));settingsButton.dataset.attentionSettings='';
  if(destination.kind==='connection'&&recover){recoverButton=control('查看并恢复原会话（不重放）',recover);recoverButton.dataset.attentionRecover='';}
 }
 const same=()=>current()&&latest?.status==='open'&&binding(latest)===identity;
 async function respond(answer,cancel=false){
 if(pending||!same())throw Error('来源待办或会话已变化；答案草稿保留，请重新核对。');if(phase!=='answering')throw Error('本次请求已处理，不再重复提交；请刷新核对。');pending=true;fields.disabled=true;for(const b of actions.querySelectorAll('button'))b.disabled=true;section.setAttribute('aria-busy','true');setStatus(isDecision?'正在提交决定…':cancel?'正在向原生会话发送取消…':'正在提交给原生会话…','busy');
 try{
  const payload=isMergeConsent?{projectId,workId:destination.workId,requestId:destination.requestId,expectedVersion:destination.expectedVersion,decision:answer,requestKey:'attention:'+destination.requestId+':'+destination.expectedVersion+':'+answer,binding:question.binding}:isDecision?{projectId,attentionKind:destination.kind,attentionId,expectedVersion:destination.expectedVersion,action:answer,sourceJobId:destination.sourceJobId,requestKey:'attention:'+attentionId+':'+destination.expectedVersion+':'+answer}:{projectId,todoId:todo.id,answer,...(cancel?{cancel:true}:{})};
  const result=await invoke(isMergeConsent?'managed.merge.consent':'managed.attention.respond',payload);if(!result.ok)throw Object.assign(Error(result.error?.message||'回答未受理'),{code:result.error?.code});
  if(isMergeConsent?(result.value?.workId!==destination.workId||result.value.action!==answer||result.value.status!==(answer==='approve'?'approved':'denied')):isDecision&&result.value?.accepted!==true)throw Error('宿主尚未确认本次决定。');
  phase=cancel||isDecision&&['cancel','deny'].includes(answer)?'cancelled':'submitted';
  setStatus(isMergeConsent?(answer==='approve'?'已批准该候选的一次性本地合入；宿主按原队列继续，不重放 Worker。此批准不涉及任何提权执行。':'已拒绝本次合入；保持阻断并保留现场，未执行合入。'):isPermission?(answer==='approve-once'?'已批准执行一次；宿主将以真实系统认证执行该冻结命令，不扩大到其他命令或新任务。':answer==='approve-task'?'已批准本任务内该冻结命令；可再次执行同一条命令，随时可撤销，不覆盖未来命令。':'本次执行未授权；不执行该命令，不自动重试。'):isGrantRevoke?(answer==='revoke'?'已撤销本任务的执行授权；未来准入关闭，已执行效果不受影响。':'已保留授权；未提交撤销。'):isRoute?(answer==='cancel'?'已暂停本请求；保留已完成修改，不自动重试。':'处理方式决定已受理；只继续原范围剩余工作。'):cancel?'已向原生会话发送取消，本次请求已中断。':'回答已提交给原生会话。','ok');
  if(!cancel&&answer?.kind!=='chat'){drafts.delete(identity);try{sessionStorage.removeItem(storageKey);}catch{}}else retain();if(current())try{await onRefresh();}catch{status.textContent+=' 状态刷新失败，可点击“刷新状态”重试。';}
 }
  catch(error){if(isMergeConsent)latest=null;setStatus((error.code?error.code+'：':'')+error.message+(isMergeConsent?'；决定待核对，未自动重交。':'；未提交草稿保留。'),'error');}
  finally{pending=false;section.setAttribute('aria-busy','false');update(latest);}
 }
 if(readAnswer){const submit=node('button',isRoute?'提交处理方式':isPermission||isGrantRevoke||isNativeApproval||isMergeConsent?'提交授权决定':'提交回答');submit.type='submit';submit.className='ui-action';submit.dataset.uiAction='primary';submit.dataset.attentionSubmit='';actions.append(submit);}
 if(allowCancel){const cancel=control('取消本次请求',async()=>{
  if(pending||!same())throw Error('来源待办或会话已变化；请刷新核对。');
  if(confirmDialog&&!await confirmDialog('取消会向原生会话发送中断，结束正在等待的本次请求；已填写的回答不再提交。仅关闭此视图不会取消请求。','确认取消本次请求'))return;
  if(!same())throw Error('确认期间原待办或会话已变化；未发送取消，请刷新核对。');
  await respond(undefined,true);
 },'danger');cancel.dataset.attentionCancel='';actions.append(cancel);}
 if(method==='askDialog'&&readAnswer){
  if(skipClarification){
   const skip=control('跳过此问题',async()=>{
    if(pending||!same())throw Error('来源待办或会话已变化；请刷新核对。');
    pending=true;update(latest);section.setAttribute('aria-busy','true');
    try{
     if(!await skipClarification())return;
     phase='submitted';retain();setStatus('已跳过此问题。','ok');
     await onRefresh();
    }finally{pending=false;section.setAttribute('aria-busy','false');update(latest);}
   });
   skip.id='frontdesk-clarification-skip';actions.append(skip);
  }else{
   const more=node('details');more.className='attention-more';more.dataset.attentionMore='';const chat=control('转为原生对话',async()=>{if(pending||!same())throw Error('来源待办或会话已变化；请刷新核对。');await respond({kind:'chat'});});chat.dataset.attentionChat='';const note=node('p','转为原生对话：按“转为原生对话”提交本次交互；原生不再等待结构化答案，原会话转为自由对话，已选内容不会作为答案提交。');note.className='attention-more-note';more.append(node('summary','更多操作'),note,chat);actions.append(more);
  }
 }
 if(draftPair)actions.append(draftPair.load,draftPair.save);
 if(settingsButton)actions.append(settingsButton);
 if(recoverButton)actions.append(recoverButton);
 const refresh=control('刷新状态',onRefresh);refresh.dataset.attentionRefresh='';actions.append(refresh);
 form.onsubmit=event=>{event.preventDefault();if(!readAnswer||pending||phase!=='answering'||!same())return;try{void respond(readAnswer()).catch(error=>{setStatus(error.message,'error');});}catch(error){setStatus(error.message,'error');}};
 setStatus(isRoute?'等待明确选择；此决定不授予额外安全权限。':isPermission?'等待明确决定；批准前不执行，拒绝或暂不授权不自动重试。':isGrantRevoke?'此授权生效中；可撤销未来准入或保留。':isMergeConsent?'请核对候选提交与审校版本后明确决定；这是本地 Git 合入授权，不是提权执行授权。':destination.kind==='conversation'?(readAnswer?'等待明确回答；选择或输入不会自动提交。':'此原生交互不支持在工作区结构化回答。'):destination.kind==='native-draft'?'先读取来源原生草稿，再明确保存；不会自动发送。':destination.kind==='settings'?'打开相关设置完成配置后刷新核对。':destination.kind==='connection'?'查看并恢复原会话后刷新核对。':destination.kind==='terminal'?'原生会话被外部占用；等待释放后刷新核对。':'请核对来源状态后刷新。');
 const initialStatus=status.textContent;
 function update(next){
  latest=next;const available=same(),settled=phase!=='answering';fields.disabled=pending||!available||settled;
  for(const b of actions.querySelectorAll('button'))b.disabled=pending||b!==refresh&&(!available||settled);
  if(pending||settled)return;
  if(!available){
   if(isMergeConsent&&!next&&status.dataset.state==='error')return;
   setStatus(isMergeConsent?(next?'合入请求或候选已变化，请重新核对新请求，不会沿用旧决定。':'原授权未核实，不能提交。'):'原待办已结束或来源已变化；未发送的回答仍保留，不会交给其他会话。','stale');
  }else if(status.dataset.state==='stale'||isMergeConsent&&status.dataset.state==='error')setStatus(initialStatus);
 }
 update(todo);return {update,matches:entry=>binding(entry)===identity};
}
