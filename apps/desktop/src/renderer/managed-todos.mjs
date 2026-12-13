import { mountContextMenu } from './context-menu.mjs';
import { sidebarScroller, revealSidebarItem } from './sidebar-layout.mjs';
import { setActionButton } from './ui-actions.mjs';
import { setUiHint, hideUiTooltip } from './ui-tooltip.mjs';
import { managedInboxTodos, userTodoEligible, resultSettlementIssue } from '../domain/managed-work-records.mjs';
import { todoCapabilities } from '../domain/todo-management.mjs';
import { createMessageAttentionPresentation, occurrenceKey } from '../domain/attention-presentation.mjs';
import { taskIdentityKey, taskIdentityTone } from '../domain/task-identity.mjs';
import './task-identity.css';
import './managed-todos.css';

const kindNames = { attention:'后台待处理', 'frontdesk-route':'处理方式决定', 'cross-project-permission':'跨项目访问授权', 'effect-permission':'提权/敏感执行授权', 'effect-grant':'执行授权·可撤销', 'merge-consent':'一次性合入批准', 'merge-constraint':'合并策略', 'cross-project-migrated':'授权迁移通知', deviation:'任务偏离决定', result:'结果', problem:'待回答', routing:'澄清', recovery:'恢复', git:'Git', closure:'收尾', system:'系统' };
export function mountManagedTodos({ document, invoke, openTodo, viewWork, recover, refresh, toast }) {
  const $ = id => document.getElementById(id);
  let state = null, projectId = null, filter = 'open', count = 50, epoch = 0, paintSignature = '';
  const pending = new Set(), requests = new Map();
  const readOccurrences = new Set();
  const messageAttention=createMessageAttentionPresentation();
  const detailSignatures=new WeakMap();
  let selectedId = null, loading = false, stale = false, attentionSignature = '';
  const unread = todo => todo.pending && !readOccurrences.has(occurrenceKey(projectId,todo));
  const severityOf = todo => todo.kind==='result'&&resultSettlementIssue(state,state?.works?.find(work=>work.id===todo.workId)) ? 'unknown' : todo.interrupted || ['recovery','git','closure','system'].includes(todo.kind) ? 'danger' : todo.kind === 'result' ? 'review' : 'decision';
  function publishAttention(current = rows().filter(todo=>todo.pending)) {
    const severity = ['danger','unknown','decision','review'].find(value=>current.some(todo=>severityOf(todo)===value)) || (loading||stale?'unknown':'none');
    const todoUnread=current.some(unread),messageUnread=messageAttention.hasUnread(projectId);
    const detail = {projectId,pendingCount:current.length,severity,hasUnread:todoUnread||messageUnread,unreadKind:todoUnread&&messageUnread?'both':messageUnread?'message':todoUnread?'todo':null,loading,stale};
    const signature = JSON.stringify(detail);
    if(signature!==attentionSignature){attentionSignature=signature;if(!window.__workspaceScope||window.__workspaceScope.role==='shell')document.dispatchEvent(new CustomEvent('nozeli-sidebar-attention',{detail}));}
  }
  const presented=event=>{if(messageAttention.presented({...event.detail,threadId:event.detail?.threadId||event.detail?.sessionId})){paintSignature='';paint();document.dispatchEvent(new CustomEvent('nozeli-attention-read-change',{detail:{projectId}}));}};
  document.addEventListener('nozeli-attention-presented',presented);
  window.addEventListener('nozeli-attention-presented',presented);
  const filters = document.createElement('nav'); filters.id = 'managed-todo-filters'; filters.setAttribute('aria-label','待办状态'); filters.hidden = true;
  const list = $('inbox-reports'); list.before(filters);
  const header = list.closest('.inbox-panel')?.querySelector('h2');
  if(header)header.append(filters);
  if(header){header.id='managed-todo-heading';header.tabIndex=-1;}
  const positions = new Map();
  function focusItem(node){
    if(!node || !node.getClientRects().length)return;
    node.focus({preventScroll:true});
    revealSidebarItem(node);
  }
  function filterBy(value){
    if(value===filter)return;
    const scroller=sidebarScroller(list);
    positions.set(filter,{count,top:scroller.scrollTop,short:scroller.id==='sidebar-body'});
    filter=value;
    const saved=positions.get(value);
    count=saved?.count??50;
    paint();
    const selected=list.querySelector('[aria-current="true"]');
    if(selected)focusItem(selected);
    else if(scroller.id==='sidebar-body')focusItem(filters.querySelector('[aria-pressed="true"]'));
    else scroller.scrollTop=saved&&!saved.short?saved.top:0;
  }
  document.addEventListener('nozeli-reveal-project-todos',event=>{
    if(event.detail?.projectId!==projectId)return;
    positions.clear();selectedId=null;filter='open';count=50;paintSignature='';paint();
    sidebarScroller(list).scrollTop=0;
    focusItem(header);
  });
  const summary=document.createElement('p');summary.id='managed-todo-summary';summary.hidden=true;list.before(summary);
  const failure=document.createElement('div');failure.id='managed-todo-failure';failure.hidden=true;
  const error=document.createElement('span');error.setAttribute('role','status');
  const retry=document.createElement('button');retry.type='button';retry.textContent='重试读取';
  failure.append(error,retry);list.closest('.sidebar-list').before(failure);
  retry.onclick=async()=>{
    if(loading)return;
    const source=projectId,token=epoch;
    loading=true;retry.setAttribute('aria-disabled','true');error.textContent='正在重新读取待办…';
    publishAttention();
    try{await refresh();}catch(err){if(source===projectId&&token===epoch&&loading)unavailable(source);}
  };
  function unavailable(id){
    if(id!==projectId)return;
    loading=false;stale=true;paintSignature='';filters.hidden=false;summary.hidden=true;failure.hidden=false;
    retry.setAttribute('aria-disabled','false');
    error.textContent=state?'读取待办失败，已保留上次列表。':'暂时无法读取待办。';
    $('inbox-empty').hidden=true;publishAttention();
  }
  const hideName=()=>hideUiTooltip(document);
  for (const [value,label] of [['open','待处理'],['completed','历史']]) {
    const b = document.createElement('button'); b.type='button'; b.textContent=label; b.dataset.todoFilter=value;
    b.onclick=()=>filterBy(value); filters.append(b);
  }
  const menu = mountContextMenu({id:'managed-todo-menu',label:'待办操作',onOpen:()=>filterMore.setAttribute('aria-expanded',String(document.activeElement===filterMore)),onClose:()=>filterMore.setAttribute('aria-expanded','false'),onError:message=>toast(message)});
  const filterMore=document.createElement('button');filterMore.type='button';filterMore.id='managed-todo-filter-more';filterMore.setAttribute('aria-haspopup','menu');filterMore.setAttribute('aria-expanded','false');filters.append(filterMore);
  filterMore.onclick=()=>{filterMore.focus({preventScroll:true});const box=filterMore.getBoundingClientRect();menu.open([{id:'closed',label:'已关闭提醒',checked:filter==='closed'},{id:'all',label:'全部用户事项',checked:filter==='all'}],{x:box.left,y:box.bottom,run:filterBy});};
  const confirm = document.createElement('dialog'); confirm.id='managed-todo-confirm';
  const heading=document.createElement('h2');heading.id='managed-todo-confirm-title';heading.textContent='删除这条历史提醒？';
  const warning=document.createElement('p');warning.id='managed-todo-confirm-warning';warning.textContent='仅删除这条提醒的正文和处理历史，无法恢复。不会删除原任务、对话、报告、论文、材料、草稿或 Git 检查点，也不会启动任务。系统仅保留无正文去重标记；备份和源记录不在删除范围内。';
  confirm.setAttribute('aria-labelledby',heading.id);confirm.setAttribute('aria-describedby',warning.id);
  const cancel=document.createElement('button');cancel.type='button';cancel.textContent='取消';cancel.dataset.todoCancel='';
  const accept=document.createElement('button');accept.type='button';accept.textContent='仅删除此提醒';accept.dataset.todoConfirm='';
  confirm.append(heading,warning,cancel,accept);document.body.append(confirm);
  let confirmResolve=null;
  const finish=value=>{const resolve=confirmResolve;confirmResolve=null;if(confirm.open)confirm.close();resolve?.(value);};
  cancel.onclick=()=>finish(false);confirm.oncancel=e=>{e.preventDefault();finish(false);};accept.onclick=()=>finish(true);
  function confirmRemove(){if(confirmResolve)return Promise.resolve(false);return new Promise(resolve=>{confirmResolve=resolve;confirm.showModal();cancel.focus();});}
  function rows(){return managedInboxTodos(state||{});}
  function text(todo){const work=state?.works?.find(w=>w.id===todo.workId);return [todo.title,todo.versionLabel,todo.editLabel,todo.statusLabel,'类型：'+(kindNames[todo.kind]||todo.kind),'关联任务：'+(work?.name||todo.workId||'无'),'时间：'+(todo.closedAt||todo.settledAt||todo.updatedAt||todo.createdAt||'旧记录未记录'),todo.excerpt,todo.reason?'关闭原因：'+todo.reason:''].filter(Boolean).join('\n');}
  async function act(action,todo,source=projectId){
    const key=source+':'+todo.id, token=epoch;
    if(source!==projectId||pending.has(key))return;
    const actionFocus=document.activeElement,actionRow=actionFocus?.closest?.('[data-todo-row]'),actionIndex=actionRow?[...list.children].indexOf(actionRow):-1;
    pending.add(key);paint();
    try {
      if(action==='remove'&&!await confirmRemove())return;
      if(source!==projectId||token!==epoch)return;
      const identity=[source,todo.id,todo.managementRevision||0,action].join(':');
      const requestKey=requests.get(identity)||crypto.randomUUID();requests.set(identity,requestKey);
      const r=await invoke('managed.todo.manage',{projectId:source,todoId:todo.id,expectedRevision:todo.managementRevision||0,action,requestKey,...(action==='close'?{reason:'用户关闭此提醒（不代表故障已修复）'}:{})});
      if(!r.ok)throw Error(r.error?.message||'待办处理失败，原记录保留');
      if(!r.value?.accepted)throw Error('宿主未返回成功回执，原记录保留');
      if(source!==projectId||token!==epoch)return;
      // The host receipt is authoritative even if the subsequent snapshot fails.
      if(action==='remove')state.todos=state.todos.filter(t=>t.id!==todo.id);
      else{const current=state.todos.find(t=>t.id===todo.id);if(current){current.status=r.value.status;current.managementRevision=r.value.managementRevision;if(action==='close'){current.closedBy='user:local';current.reason='用户关闭此提醒（不代表故障已修复）';}else current.reopenedAt=new Date().toISOString();}}
      paint();
      try{await refresh();requests.delete(identity);}catch(error){if(source===projectId&&token===epoch)toast('操作已持久化，但刷新失败：'+error.message);}
      if(source!==projectId||token!==epoch)return;
      const detail=document.querySelector('[data-todo-detail="'+CSS.escape(todo.id)+'"]');
      if(detail){if(action==='remove'){detail.replaceChildren();detail.textContent='提醒已删除；原报告与任务保留。';delete detail.dataset.todoDetail;}else details(detail,todo.id);}
      toast(action==='close'?'提醒已关闭，不表示故障已修复':action==='reopen'?'已重开提醒；未启动或重放任务':'待办记录已彻底移除；原任务和报告保留');
    } catch(error){if(source===projectId&&token===epoch)toast(error.message);}
    finally{pending.delete(key);if(source===projectId&&token===epoch){paint();if(document.activeElement===document.body){const next=actionFocus?.isConnected&&!actionFocus.disabled?actionFocus:actionIndex>=0?list.children[Math.min(actionIndex,list.children.length-1)]?.querySelector('button'):null;focusItem(next||filters.querySelector('[aria-pressed="true"]'));}}}
  }
  async function openItem(id){
    selectedId=id;paint();
    try{const result=await openTodo(id);if(result?.ok===false)toast(result.error?.message||'待办未打开，请重试。');}
    catch(err){toast(err.message);}
  }
  function actions(todo){
    const source=projectId,cap=todoCapabilities(state,todo),work=state.works?.find(w=>w.id===todo.workId);
    const items=[{id:'detail',label:'查看详情',run:()=>openItem(todo.id)},{id:'copy',label:'复制待办内容',run:async()=>{const r=await invoke('document.clipboard',{action:'write',text:text(todo)});if(!r.ok)throw Error(r.error?.message||'复制失败');}}];
    if(unread(todo))items.push({id:'read',label:'标记此事项已读（仍未处理）',run:()=>{if(source!==projectId)return;readOccurrences.add(occurrenceKey(source,todo));paintSignature='';paint();}});
    if(work)items.push({id:'work',label:work.status==='ended'?'查看关联任务历史':'查看关联任务',run:()=>viewWork(work.id)});
    if(!userTodoEligible(todo))return items.filter(item=>item.id!=='detail');
    if(todo.status==='open'&&todo.kind==='merge-constraint')items.push({id:'choose-merge',label:'选择合并策略（never-commit / hold / none）',run:()=>openItem(todo.id)});
    if(todo.status==='open'&&work&&['paused','review'].includes(work.status)&&['recovery','git'].includes(todo.kind)&&todo.sourceJobId&&Number.isInteger(todo.revision))items.push({id:'recover',label:todo.kind==='git'?'重查并重试原 Git 检查点':'回到原线程核查（不重放）',run:()=>recover(todo,source)});
    if(cap.close)items.push({id:'close',label:'关闭此提醒',run:()=>act('close',todo,source)});
    if(cap.reopen&&work?.status!=='ended')items.push({id:'reopen',label:'重新打开待办（仅提醒）',run:()=>act('reopen',todo,source)});
    if(cap.remove)items.push({id:'remove',label:'删除此提醒…',run:()=>act('remove',todo,source)});
    return items;
  }
  function showMenu(todo,event,anchor){
    event?.preventDefault();event?.stopPropagation();
    if(pending.has(projectId+':'+todo.id))return;
    anchor.focus({preventScroll:true});hideName();
    const b=anchor.getBoundingClientRect(),items=actions(todo);
    const source=projectId,token=epoch;
    requestAnimationFrame(()=>{if(source===projectId&&token===epoch)menu.open(items.map(({run,...item})=>item),{x:event?.clientX??b.left,y:event?.clientY??b.bottom,run:id=>items.find(item=>item.id===id)?.run()});});
  }
  function details(container,id){
    const todo=rows().find(t=>t.id===id),signature=JSON.stringify([projectId,id,todo,todo&&todoCapabilities(state,todo),todo&&unread(todo),pending.has(projectId+':'+id)]);
    if(container.firstChild&&detailSignatures.get(container)===signature)return;
    const focused=container.contains(document.activeElement)?document.activeElement:null,action=focused?.dataset?.todoAction;
    detailSignatures.set(container,signature);container.replaceChildren();container.dataset.todoDetail=id;
    if(!todo){container.textContent='该待办记录已移除。';if(focused){container.tabIndex=-1;container.focus({preventScroll:true});}return;}
    const rawTime=todo.closedAt||todo.settledAt||todo.updatedAt||todo.createdAt;
    const info=document.createElement('p');info.className='managed-todo-meta';info.textContent=[todo.versionLabel,todo.statusLabel,rawTime?new Date(rawTime).toLocaleString(undefined,{timeZoneName:'short'}):'旧记录未记录时间',todo.reason||'',todo.reopenedAt?'重开仅恢复提醒，不自动执行':''].filter(Boolean).join(' · ');container.append(info);
    if(todo.source==='demo-fixture'){const notice=document.createElement('p');notice.dataset.demoBadge='true';notice.textContent='演示内容：决定仅更新本地固定样本；不写入论文、不启动真实工作。';container.append(notice);}
    if(rawTime){const original=document.createElement('details'),label=document.createElement('summary'),value=document.createElement('pre');label.textContent='原始时间（可选中复制）';value.textContent=rawTime;original.append(label,value);container.append(original);}
    for(const item of actions(todo).filter(i=>i.id!=='detail')){const b=document.createElement('button');b.type='button';b.textContent=item.label;b.dataset.todoAction=item.id;b.disabled=item.enabled===false||pending.has(projectId+':'+id);b.onclick=()=>Promise.resolve(item.run()).catch(e=>toast(e.message));container.append(b);}
    const cap=todoCapabilities(state,todo);if(cap.reason){const note=document.createElement('p');note.textContent=cap.reason;container.append(note);}
    if(todo.managementHistory?.length){const history=document.createElement('details'),summary=document.createElement('summary');summary.textContent='待办处理历史';history.append(summary);for(const event of todo.managementHistory){const p=document.createElement('p');p.textContent=[event.at,event.action==='close'?'用户关闭提醒':'用户重开提醒',event.reason||''].filter(Boolean).join(' · ');history.append(p);}container.append(history);}
    if(focused&&!focused.isConnected){const next=[...container.querySelectorAll('button:not(:disabled)')].find(button=>button.dataset.todoAction===action)||container.querySelector('button:not(:disabled)');if(next)next.focus({preventScroll:true});else{container.tabIndex=-1;container.focus({preventScroll:true});}}
  }
  function paint(){
    const signature=JSON.stringify([projectId,filter,count,selectedId,loading,stale,[...readOccurrences],state?.todos,state?.receipts?.map(r=>[r.objectId,r.report,r.text]),state?.works?.map(w=>[w.id,w.status,w.revision,w.name,w.request,w.outcome,w.result,w.review?.drafts,w.closure?.binding,w.closureHistory,w.readOnly]),state?.jobs?.map(j=>[j.id,j.status,j.target,j.context?.boundWorkId]),[...pending]]);
    if(signature===paintSignature)return;
    paintSignature=signature;
    if(!state||!projectId){filters.hidden=true;summary.hidden=true;return;}
    filters.hidden=false;summary.hidden=false;
    for(const b of filters.querySelectorAll('[data-todo-filter]'))b.setAttribute('aria-pressed',String(b.dataset.todoFilter===filter));
    const viewLabel={open:'待处理',completed:'历史',closed:'已关闭',all:'全部'}[filter];
    setActionButton(filterMore,'more',{label:'更多待办视图，当前：'+viewLabel});filterMore.setAttribute('aria-pressed',String(filter==='closed'||filter==='all'));
    const all=rows(),current=all.filter(t=>t.pending),visible=all.filter(t=>filter==='all'||filter==='open'&&t.pending||filter==='closed'&&t.historical&&t.status==='closed'||filter==='completed'&&t.historical).reverse();
    const scroller=sidebarScroller(list),scroll=scroller.scrollTop,focused=document.activeElement;
    const focusedRow=focused?.closest?.('[data-todo-row]'),focusedMore=focused?.id==='managed-todo-more';
    const focusedIndex=focusedRow||focusedMore?[...list.children].indexOf(focusedRow||focused):-1;
    const existing=new Map([...list.querySelectorAll('[data-todo-row]')].map(row=>[row.dataset.todoRow,row])),moreButton=list.querySelector('#managed-todo-more');hideName();
    const anchor=focusedRow?.dataset.todoRow||selectedId;
    if(anchor&&visible.length>count){
      const index=visible.findIndex(todo=>todo.id===anchor);
      if(index>=count)count=50*Math.ceil((index+1)/50);
    }
    summary.hidden=stale||filter==='open'&&!loading;
    summary.textContent=loading?'正在读取待办…':filter==='completed'?'包含已关闭提醒；删除提醒不会删除原报告。':filter==='closed'?'已关闭的提醒；原任务和报告仍保留。':'仅显示用户事项，不包含后台运行日志。';
    const shown=visible.slice(0,count),shownIds=new Set(shown.map(todo=>todo.id));
    for(const [id,row] of existing)if(!shownIds.has(id))row.remove();
    for(const [position,todo] of shown.entries()){
      let row=existing.get(todo.id);
      if(!row){
        row=document.createElement('article');row.dataset.todoRow=todo.id;row.className='managed-todo-row';
        const open=document.createElement('button');open.type='button';open.dataset.managedTodo=todo.id;
        const marker=document.createElement('span');marker.className='managed-todo-marker';marker.setAttribute('aria-hidden','true');
        const content=document.createElement('span');content.className='managed-todo-content';
        const title=document.createElement('strong');title.className='managed-todo-title';
        const secondary=document.createElement('span');secondary.className='managed-todo-secondary';
        const version=document.createElement('span'),chip=document.createElement('span'),action=document.createElement('span');version.className='managed-todo-version';chip.className='managed-todo-chip';action.className='managed-todo-action';secondary.append(version,chip,action);content.append(title,secondary);open.append(marker,content);
        const more=document.createElement('button');more.type='button';setActionButton(more,'more');more.dataset.todoMore=todo.id;more.setAttribute('aria-haspopup','menu');
        row.append(open,more);
      }
      row.dataset.state=todo.status;row.dataset.kind=todo.kind;
      const open=row.querySelector('[data-managed-todo]');open.dataset.todoKind=todo.kind;open.disabled=pending.has(projectId+':'+todo.id);open.onclick=()=>openItem(todo.id);
      open.setAttribute('aria-current',String(selectedId===todo.id));
      row.dataset.severity=todo.pending?severityOf(todo):'none';
      const identity=todo.workId?taskIdentityKey(projectId,state,{workId:todo.workId,sourceJobId:todo.sourceJobId}):null;
      if(identity)row.dataset.taskTone=taskIdentityTone(identity);else delete row.dataset.taskTone;
      const title=todo.title;
      row.querySelector('.managed-todo-title').textContent=title;
      row.dataset.category=todo.historical?'history':todo.kind==='result'?'read':'answer';
      // Each obligation keeps its own row; only the associated task supplies tone.
      const secondary=[todo.versionLabel,todo.editLabel,todo.statusLabel,todo.actionLabel].filter(Boolean).join(' · ');
      row.querySelector('.managed-todo-version').textContent=[todo.versionLabel,todo.editLabel].filter(Boolean).join(' · ');
      row.querySelector('.managed-todo-chip').textContent=todo.statusLabel;
      row.querySelector('.managed-todo-action').textContent=todo.actionLabel;
      open.setAttribute('aria-label',title+' · '+secondary);
      setUiHint(open, open.getAttribute('aria-label'));
      const more=row.querySelector('[data-todo-more]');setActionButton(more,'more',{label:'更多操作：'+[title,todo.versionLabel].filter(Boolean).join(' · ')});more.disabled=open.disabled;more.onclick=()=>showMenu(todo,null,more);
      row.oncontextmenu=e=>showMenu(todo,e,e.target.closest('button')||open);row.onkeydown=e=>{if(e.key==='ContextMenu'||e.key==='Menu'||e.shiftKey&&e.key==='F10'){e.preventDefault();showMenu(todo,null,e.target.closest('button')||open);}};
      if(list.children[position]!==row)list.insertBefore(row,list.children[position]||null);
    }
    if(visible.length>count){
      const more=moreButton||document.createElement('button');more.id='managed-todo-more';more.type='button';more.textContent='加载更多';
      more.onclick=()=>{const first=count;count+=50;paint();focusItem(list.children[first]?.querySelector('[data-managed-todo]'));};
      if(!moreButton)list.append(more);
    }else moreButton?.remove();
    scroller.scrollTop=scroll;
    if(focusedIndex>=0){
      const next=focused.isConnected?focused:list.children[Math.min(focusedIndex,list.children.length-1)]?.querySelector('button');
      if(document.activeElement!==focused||!focused.isConnected)focusItem(next||filters.querySelector('[aria-pressed="true"]'));
      else if(focusedRow&&list.children[focusedIndex]!==focusedRow)revealSidebarItem(focused);
    }
    $('inbox-empty').hidden=visible.length>0||loading||stale;$('inbox-empty').textContent=filter==='open'?'暂无待处理事项':filter==='closed'?'没有已关闭的提醒。':filter==='completed'?'暂无历史提醒。已结束的事项会保留在这里供查阅。':'暂无用户事项。';
    publishAttention(current);
    $('reading-inbox').replaceChildren();$('reading-inbox').hidden=true;
    for(const detail of document.querySelectorAll('[data-todo-detail]'))details(detail,detail.dataset.todoDetail);
  }
  function reset(){
    epoch++;filter='open';count=50;selectedId=null;positions.clear();finish(false);menu.close();
    state=null;list.replaceChildren();paintSignature='';failure.hidden=true;
  }
  return { render(next,id){
      if(projectId!==id)reset();
      const restore=document.activeElement===retry;
      failure.hidden=true;
      const version=messageAttention.version;state=next;projectId=id;loading=false;stale=false;messageAttention.observe(id,next?.timeline?.entries);if(version!==messageAttention.version)paintSignature='';paint();
      if(restore)focusItem(list.querySelector('[aria-current="true"]')||header);
    },details,
    messages(entries,id){if(id!==projectId)return;const version=messageAttention.version;messageAttention.observe(id,entries);if(version!==messageAttention.version){paintSignature='';paint();}else publishAttention();},
    workUnread(workId){return messageAttention.forWork(projectId,workId);},
    loading(id){if(projectId!==id)reset();projectId=id;loading=true;stale=false;filters.hidden=false;failure.hidden=true;summary.hidden=false;summary.textContent='正在读取待办…';$('inbox-empty').hidden=true;paintSignature='';publishAttention();},
    unavailable,
    clear(){reset();projectId=null;loading=false;stale=false;filters.hidden=true;summary.hidden=true;publishAttention([]);hideName();} };
}
