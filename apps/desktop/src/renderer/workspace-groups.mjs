import {layoutGroups} from '../domain/workspace-layout.mjs';
import {normalizeWebUrl} from '../domain/web-url.mjs';
import './workspace-groups.css';
import {usesNativeWindowChrome,windowBrand,windowControls} from './window-chrome.mjs';
import {mountContextMenu} from './context-menu.mjs';
import {setActionButton} from './ui-actions.mjs';
import {mountWorkspaceTitleDrag} from './workspace-title-drag.mjs';
import {createStartPage,mountStartResume} from './guided-demo.mjs';
import {localWindowOcclusions,subscribeLocalWindowOcclusions} from './local-window.mjs';

// Renders the layout tree as single-content panes. The layout/domain owns assignment;
// this module deliberately never invents tabs or group UI.
export function mountWorkspaceGroups({invoke,scope,toast=()=>{}}){
  let layout=null, windowId=scope.windowId||'main', activeGroup=null, queue=Promise.resolve(), frame=0;
  const resizing=new Set();
  let resizeInput=null;
  let boundsSequence=0;
  let transitioning=false,transitionGeneration=0;
  let resume=null,projectPending=false,demoTransition=false;
  const syncStart=()=>resume?.setBusy(projectPending||transitioning||demoTransition);
  function setProjectPending(pending){projectPending=pending;syncStart();}
  function setRecentProjects(projects,activateProject){resume?.setRecentProjects(projects,activateProject);}
  window.addEventListener('nozeli-demo-transition',event=>{demoTransition=event.detail.active;syncStart();});
  window.addEventListener('nozeli-project-transition',event=>{transitioning=event.detail.active;transitionGeneration++;syncStart();if(!transitioning)scheduleBounds();});
  const host=document.createElement('section');host.id='workspace-groups';host.setAttribute('aria-label','工作区');
  const tree=document.createElement('div');tree.className='workspace-tree';
  if(scope.role==='shell'){
    const toolbar=document.getElementById('app').querySelector('.topbar');

    if(!usesNativeWindowChrome())toolbar.prepend(windowBrand());toolbar.append(windowControls(invoke));
  }
  host.append(tree);document.getElementById('reader').append(host);
  const call=async(op,payload={})=>{const r=await invoke(op,payload);if(!r.ok)throw Object.assign(new Error(r.error?.message||'工作区操作失败'),{code:r.error?.code});return r.value;};
  const titleMenu=mountContextMenu({id:'workspace-title-menu',label:'工作区操作',onError:toast,onOpen:()=>scheduleBounds(),onClose:()=>{for(const b of tree.querySelectorAll('[aria-haspopup="menu"]'))b.setAttribute('aria-expanded','false');scheduleBounds();}});
  mountWorkspaceTitleDrag({tree,call,toast});
  const groups=()=>layout?layoutGroups(layout,windowId):[];const group=()=>groups().find(g=>g.id===activeGroup)||groups()[0];
  const viewTitle=v=>v?.kind==='web'?(v.title||new URL(v.url).host):v?.viewState?.title||({conversation:'对话',report:'报告',diff:'Diff',history:'历史',terminal:'Terminal 预览','project-terminal':'终端','task-process':'任务过程'}[v?.kind])||v?.relPath?.split('/').pop()||'文档';
  function receive(value){if(transitioning||!value?.layout)return;if(scope.role==='shell'&&layout&&value.layout.projectId!==layout.projectId)return;layout=value.layout;windowId=value.windowId||windowId;if(!groups().some(g=>g.id===activeGroup))activeGroup=groups()[0]?.id;render();}
  function command(request){const projectId=layout?.projectId;const run=queue.then(async()=>{if(!projectId||layout?.projectId!==projectId)throw new Error('项目已切换，原布局操作未执行。');const action=request.type==='dock'?{...request,windowId:request.windowId||windowId,targetGroupId:request.targetGroupId||layoutGroups(layout,'main')[0]?.id}:request;const value=await call('workspace.command',{projectId,expectedRevision:layout.revision,requestKey:crypto.randomUUID(),command:action});if(layout?.projectId===projectId)receive(value);return layout;});queue=run.catch(e=>toast(e.message));return run;}
  const button=(label,key,run)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.dataset.workspaceCommand=key;b.onpointerdown=event=>event.preventDefault();b.onclick=()=>Promise.resolve(run()).catch(e=>toast(e.message));return b;};
  let namedLayouts=[],namedProject=null,namedSequence=0;
  async function refreshNamedLayouts(){
    const projectId=layout?.projectId;if(!projectId)return;
    const sequence=++namedSequence;
    try{
      const value=await call('workspace.layouts.list',{projectId});
      if(sequence!==namedSequence||layout?.projectId!==projectId)return;
      namedProject=projectId;namedLayouts=value.layouts;
    }catch(error){if(sequence===namedSequence&&layout?.projectId===projectId)toast(error.message);}
  }
  function namedAction(op,payload,projectId){
    const run=queue.then(async()=>{
      if(layout?.projectId!==projectId)throw new Error('项目已切换，请重新选择布局。');
      const value=await call('workspace.layouts.'+op,{projectId,...payload});
      if(layout?.projectId===projectId)receive(value);
      await refreshNamedLayouts();
    });
    queue=run.catch(()=>{});return run;
  }
  function nameDialog(label,initial,submit){
    const projectId=layout?.projectId;if(!projectId)return;
    const dialog=document.createElement('dialog');dialog.className='workspace-name-dialog';dialog.setAttribute('aria-label',label);
    const form=document.createElement('form'),heading=document.createElement('h2'),field=document.createElement('label'),input=document.createElement('input'),error=document.createElement('p'),accept=document.createElement('button'),cancel=document.createElement('button');
    heading.textContent=label;field.textContent='布局名称 ';input.required=true;input.maxLength=80;input.value=initial;field.append(input);
    error.setAttribute('role','alert');accept.type='submit';accept.textContent='确定';cancel.type='button';cancel.textContent='取消';
    form.append(heading,field,error,accept,cancel);dialog.append(form);document.body.append(dialog);
    const close=()=>{dialog.close();dialog.remove();scheduleBounds();};let pending=false;
    cancel.onclick=close;dialog.addEventListener('cancel',event=>{event.preventDefault();if(!pending)close();});
    form.onsubmit=async event=>{
      event.preventDefault();if(pending)return;
      pending=true;accept.disabled=true;cancel.disabled=true;error.textContent='';
      try{await submit(input.value,projectId);close();}
      catch(e){error.textContent=e.message;pending=false;accept.disabled=false;cancel.disabled=false;}
    };
    dialog.showModal();input.focus();input.select();scheduleBounds();
  }
  async function openPaneMenu(event,node,view){
    event.preventDefault();titleMenu.close();activeGroup=node.id;
    if(scope.role==='shell')await refreshNamedLayouts();
    const actions=new Map(),items=[],add=(id,label,run)=>{actions.set(id,run);items.push({id,label});};
    const otherViews=Object.values(layout.views).filter(v=>v.id!==view?.id);
    if(otherViews.length)add('switch-content','切换已打开内容…',()=>titleMenu.open(otherViews.map(v=>({id:v.id,label:viewTitle(v)})),{x:event.clientX,y:event.clientY,run:id=>activate(id,node.id)}));
    if(view&&['report','history'].includes(view.kind))add('report-tools','报告全部操作',()=>call('workspace.control',{type:'content-command',projectId:layout.projectId,viewId:view.id,command:'report-tools'}));
    if(view&&!['conversation','document','diff'].includes(view.kind))add('closeContentView',view.kind==='project-terminal'?'关闭终端并结束 Shell':'关闭当前内容',()=>command({type:'close',viewId:view.id}));
    if(view&&['document','diff'].includes(view.kind)&&scope.role!=='detached')add('float','打开独立窗口',()=>command({type:'floatOpen',viewId:view.id}));
    for(const [axis,label]of [['x','向右拆分'],['y','向下拆分']])add('split-'+axis,label,()=>command({type:'split',groupId:node.id,axis,side:'after'}));
    if(scope.role==='detached'){
      add('drawing','涂鸦当前窗口',async()=>{await bounds();window.dispatchEvent(new Event('nozeli-draw-current-window'));});
      add('dock','返回主窗口',()=>command({type:'dock',windowId,targetGroupId:layoutGroups(layout,'main').find(g=>!g.activeViewId)?.id||layoutGroups(layout,'main').at(-1)?.id}));
      if(!usesNativeWindowChrome())for(const [action,label]of [['minimize','最小化'],['maximize','最大化／还原'],['close','关闭窗口']])add(action,label,()=>call('workspace.control',{type:'window-control',action}));
    }else{
      add('closePane','关闭当前分区',()=>command({type:'closePane',groupId:node.id}));
      add('layout-save','保存当前布局…',()=>nameDialog('保存当前布局','',(name,projectId)=>namedAction('save',{name},projectId)));
      for(const [index,saved]of (namedProject===layout.projectId?namedLayouts:[]).entries()){
        const projectId=layout.projectId;
        add('layout-load-'+index,'载入布局 · '+saved.name,()=>namedAction('load',{name:saved.name},projectId));
        add('layout-rename-'+index,'重命名布局 · '+saved.name,()=>nameDialog('重命名布局',saved.name,(newName,id)=>namedAction('rename',{name:saved.name,newName},id)));
        add('layout-delete-'+index,'删除布局 · '+saved.name,()=>namedAction('delete',{name:saved.name},projectId));
      }
    }
    titleMenu.open(items,{x:event.clientX,y:event.clientY,run:id=>actions.get(id)?.(),onDismiss:event.onDismiss});
  }
  function activate(viewId,groupId){return command({type:'activate',viewId,groupId:groupId||group()?.id});}
  const minimum=node=>{if(!node||node.kind==='group')return {width:280,height:180};const a=minimum(node.first),b=minimum(node.second);return node.axis==='x'?{width:a.width+b.width+6,height:Math.max(a.height,b.height)}:{width:Math.max(a.width,b.width),height:a.height+b.height+6};};
  function paneHeader(node,view){
    const bar=document.createElement('header');bar.className='workspace-pane-header';bar.dataset.sourceGroup=node.id;if(view)bar.dataset.sourceView=view.id;
    const label=document.createElement('strong');label.className='workspace-pane-title';label.textContent=(view?viewTitle(view):'工作区')+(view?.viewState?.documentStatus?.dirty?' · 未保存':'');label.title=view?.relPath||label.textContent;bar.append(label);
    const actions=document.createElement('div');actions.className='workspace-pane-actions';actions.setAttribute('role','group');actions.setAttribute('aria-label','当前分区操作');
    if(view){const floating=button(windowId==='main'?'独立窗口':'返回主工作区',windowId==='main'?'floatOpen':'dock',()=>command(windowId==='main'?{type:'floatOpen',viewId:view.id}:{type:'dock',windowId,targetGroupId:layoutGroups(layout,'main').find(g=>!g.activeViewId)?.id||layoutGroups(layout,'main').at(-1)?.id}));floating.dataset.workspaceFloatOpen=view.id;setActionButton(floating,windowId==='main'?'float-view':'dock-view',{label:windowId==='main'?'独立窗口':'返回主工作区'});actions.append(floating);}
    const more=button('更多操作','pane-more',()=>{const rect=more.getBoundingClientRect();void openPaneMenu({preventDefault(){},clientX:rect.left,clientY:rect.bottom},node,view).then(()=>more.setAttribute('aria-expanded','true')).catch(error=>toast(error.message));});setActionButton(more,'more',{label:'更多操作'});more.setAttribute('aria-haspopup','menu');more.setAttribute('aria-expanded','false');actions.append(more);
    if(view&&view.kind!=='project-terminal'){
      const close=button('关闭当前内容','close-content',()=>command({type:'close',viewId:view.id}));
      setActionButton(close,'close-view',{text:''});actions.append(close);
    }
    bar.append(actions);
    bar.addEventListener('contextmenu',event=>void openPaneMenu(event,node,view).catch(error=>toast(error.message)));return bar;
  }
  function updateHeader(){
    if(scope.role!=='shell')return;
    const narrow=host.classList.contains('workspace-narrow'),focused=group();
    const isConversation=node=>layout?.views[node?.activeViewId]?.kind==='conversation';
    const node=isConversation(focused)?(narrow?null:groups().find(g=>g.activeViewId&&!isConversation(g))):focused;
    const view=layout?.views[node?.activeViewId];
    const target=node&&tree.querySelector(`[data-workspace-group="${CSS.escape(node.id)}"]`);
    if(!node||!target||['diff','document'].includes(view?.kind)){tree.querySelector('.workspace-pane-header')?.remove();return;}
    const key=JSON.stringify([node.id,view?.id,view&&viewTitle(view),view?.viewState?.documentStatus?.dirty]);
    let header=tree.querySelector('.workspace-pane-header');
    if(header?.dataset.controlKey!==key){header?.remove();header=paneHeader(node,view);header.dataset.controlKey=key;}
    if(header.parentElement!==target)target.prepend(header);
  }
  function pane(node){
    const el=document.createElement('section');el.className='workspace-pane';el.dataset.workspaceGroup=node.id;el.classList.toggle('is-focused',node.id===activeGroup);
    el.addEventListener('pointerdown',event=>{if(event.target.closest('.workspace-pane-header'))return;activeGroup=node.id;for(const p of tree.querySelectorAll('[data-workspace-group]'))p.classList.toggle('is-focused',p===el);scheduleBounds();});
    const view=node.activeViewId&&layout.views[node.activeViewId];
    if(scope.role==='detached'&&!['conversation','diff','document'].includes(view?.kind))el.append(paneHeader(node,view));
    const content=document.createElement('div');content.className='workspace-content';content.dataset.workspaceContent=node.id;
    if(view)content.dataset.viewId=view.id;
    else{
      content.classList.add('workspace-pane-empty');
      const projectId=layout.projectId;
      content.append(createStartPage({project:{id:projectId},compact:groups().length>1,browse:scope.role==='shell'?()=>{
        if(transitioning||layout?.projectId!==projectId)return;
        activeGroup=node.id;
        for(const pane of tree.querySelectorAll('[data-workspace-group]'))pane.classList.toggle('is-focused',pane.dataset.workspaceGroup===node.id);
        document.getElementById('empty-browse').click();
        scheduleBounds();
      }:undefined}));
    }
    el.append(content);return el;
  }
  function build(node){
    if(node.kind==='group')return pane(node);
    const el=document.createElement('div');el.className='workspace-split';el.dataset.axis=node.axis;el.dataset.splitId=node.id;el.style.setProperty('--ratio',node.ratio);
    const divider=document.createElement('div');divider.className='workspace-divider';divider.tabIndex=0;divider.setAttribute('role','separator');divider.setAttribute('aria-orientation',node.axis==='x'?'vertical':'horizontal');divider.setAttribute('aria-valuenow',Math.round(node.ratio*100));
    divider.onpointerdown=event=>{
      resizeInput?.cancel();
      if(event.button!==0)return;event.preventDefault();divider.setPointerCapture(event.pointerId);
      void call('workspace.control',{type:'pane-resize',active:true}).catch(error=>toast(error.message));
      resizing.add(node.id);
      const rect=el.getBoundingClientRect(),dim=node.axis==='x'?'width':'height',size=rect[dim],start=node.axis==='x'?event.clientX:event.clientY,initial=Number(el.style.getPropertyValue('--ratio'))||node.ratio;
      const a=minimum(node.first)[dim],b=minimum(node.second)[dim],low=Math.max(.05,Math.min(.5,(a+3)/size)),high=Math.min(.95,Math.max(.5,1-(b+3)/size));
      let value=initial,changed=false,draw=0,ended=false;
      const paint=()=>{draw=0;el.style.setProperty('--ratio',value);divider.setAttribute('aria-valuenow',Math.round(value*100));scheduleBounds();};
      const move=e=>{const point=node.axis==='x'?e.clientX:e.clientY;if(!changed&&Math.abs(point-start)<3)return;changed=true;value=Math.max(low,Math.min(high,initial+(point-start)/size));if(!draw)draw=requestAnimationFrame(paint);};
      const end=(e,cancelled=false)=>{
        if(ended)return;ended=true;
        divider.removeEventListener('pointermove',move);divider.removeEventListener('pointerup',up);divider.removeEventListener('pointercancel',cancel);document.removeEventListener('keydown',key);resizeInput=null;
        resizing.delete(node.id);
        void call('workspace.control',{type:'pane-resize',active:false}).catch(error=>toast(error.message));
        if(draw)cancelAnimationFrame(draw);if(cancelled)value=initial;paint();if(divider.hasPointerCapture(event.pointerId))divider.releasePointerCapture(event.pointerId);
        if(changed&&!cancelled&&Math.abs(value-initial)>1e-6)void command({type:'resize',splitId:node.id,ratio:value}).catch(error=>toast(error.message));
      };
      const up=e=>end(e),cancel=e=>end(e,true),key=e=>{if(e.key==='Escape'){e.preventDefault();end(e,true);}};
      resizeInput={move,up,cancel};
      divider.addEventListener('pointermove',move);divider.addEventListener('pointerup',up);divider.addEventListener('pointercancel',cancel);document.addEventListener('keydown',key);
    };
    el.append(build(node.first),divider,build(node.second));return el;
  }
  window.nozeli.subscribe('workspace.control',event=>{if(event.type!=='pane-pointer'||!resizeInput)return;const point={clientX:event.clientX,clientY:event.clientY};if(event.eventType==='pointermove'&&event.buttons)resizeInput.move(point);else if(event.eventType==='pointerup')resizeInput.up(point);else if(event.eventType==='pointercancel')resizeInput.cancel(point);});
  window.addEventListener('pointerup',event=>resizeInput?.up(event),true);
  window.addEventListener('blur',()=>resizeInput?.cancel());
  let renderedKey='',renderedPanes=new Map();
  function updateRatios(node){if(node?.kind!=='split')return;const el=tree.querySelector('[data-split-id="'+CSS.escape(node.id)+'"]');if(!resizing.has(node.id)){el?.style.setProperty('--ratio',node.ratio);el?.querySelector(':scope>.workspace-divider')?.setAttribute('aria-valuenow',Math.round(node.ratio*100));}updateRatios(node.first);updateRatios(node.second);}
  // Only the topology key rebuilds the tree; switching a pane's active view swaps that
  // pane in place so other panes keep their headers, menus and measured bounds.
  function render(){if(!layout)return;resume=null;const root=windowId==='main'?layout.mainRoot:layout.detached.find(w=>w.id===windowId)?.root;const shape=node=>!node?null:node.kind==='group'?[node.id]:[node.id,node.axis,shape(node.first),shape(node.second)];const key=JSON.stringify(shape(root));if(key!==renderedKey){tree.replaceChildren();if(root)tree.append(build(root));renderedKey=key;renderedPanes.clear();for(const el of tree.querySelectorAll('[data-workspace-group]'))renderedPanes.set(el.dataset.workspaceGroup,el.querySelector('[data-view-id]')?.dataset.viewId||'');}
    for(const g of groups()){let el=tree.querySelector('[data-workspace-group="'+CSS.escape(g.id)+'"]');const viewId=g.activeViewId||'';
      if(el&&renderedPanes.get(g.id)!==viewId){const next=pane(g);next.dataset.renderedView=viewId;el.replaceWith(next);renderedPanes.set(g.id,viewId);el=next;}
      else if(!el){const next=pane(g);next.dataset.renderedView=viewId;renderedPanes.set(g.id,viewId);}
      if(!el)continue;el.classList.toggle('is-focused',g.id===activeGroup);
      const v=viewId?layout.views[viewId]:null,label=el.querySelector('.workspace-pane-title');
      if(scope.role==='detached'&&v&&label){label.textContent=viewTitle(v)+(v.viewState?.documentStatus?.dirty?' · 未保存':'');label.title=v.relPath||viewTitle(v);}}
    updateHeader();
    geometryObserver.disconnect();geometryObserver.observe(host);geometryObserver.observe(tree);
    for(const content of tree.querySelectorAll('[data-workspace-content]'))geometryObserver.observe(content);
    scheduleBounds();}
  function overlays(){const modal=[...document.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden]), .nozeli-context-menu:not([hidden]), #provider-console:not([hidden]), #local-resource-store:not([hidden])')].filter(n=>n.getClientRects().length).map(n=>{const r=n.getBoundingClientRect();return {x:r.left,y:r.top,width:r.width,height:r.height};});return [...modal,...localWindowOcclusions(document).map(row=>row.rect)];}
  function bounds(strict=false){
    frame=0;if(transitioning||!layout)return;
    const root=windowId==='main'?layout.mainRoot:layout.detached.find(w=>w.id===windowId)?.root,min=minimum(root),narrow=host.clientWidth<min.width||tree.clientHeight<min.height;
    if(narrow&&!group()?.activeViewId){const occupied=groups().find(g=>g.activeViewId);if(occupied){activeGroup=occupied.id;for(const pane of tree.querySelectorAll('[data-workspace-group]'))pane.classList.toggle('is-focused',pane.dataset.workspaceGroup===activeGroup);}}
    host.classList.toggle('workspace-narrow',narrow);
    updateHeader();
    const boxes=[];for(const el of tree.querySelectorAll('[data-workspace-content]')){const r=el.getBoundingClientRect();if(el.dataset.viewId&&r.width>0&&r.height>0)boxes.push({groupId:el.dataset.workspaceContent,viewId:el.dataset.viewId,rect:{x:r.left,y:r.top,width:r.width,height:r.height}});}
    const overlayRects=overlays(),drawer=document.getElementById('app')?.classList.contains('drawer-files-open')||document.getElementById('app')?.classList.contains('drawer-side-open');
    const generation=transitionGeneration;return call('workspace.bounds',{projectId:layout.projectId,windowId,navigationGeneration:scope.generation,layoutRevision:layout.revision,sequence:++boundsSequence,viewport:{width:innerWidth,height:innerHeight},groups:boxes,overlay:Boolean(drawer),overlayRects}).catch(e=>{if(strict)throw e;if(!transitioning&&generation===transitionGeneration)toast(e.message);});
  }
  function scheduleBounds(){if(!frame)frame=setTimeout(bounds,0);}
  async function flushBounds(){
    const projectId=layout?.projectId,generation=transitionGeneration;
    const unchanged=()=>projectId&&layout?.projectId===projectId&&!transitioning&&transitionGeneration===generation;
    const changed=()=>Object.assign(new Error('项目或布局切换已变化，未确认工作面视口。'),{code:'WORKSPACE_BOUNDS_CHANGED'});
    for(let attempt=0;attempt<3;attempt++){
      clearTimeout(frame);frame=0;
      if(!unchanged())throw changed();
      const receipt=await bounds(true);
      if(!unchanged())throw changed();
      if(receipt&&!receipt.stale)return receipt;
      if(attempt===2)break;
      const snapshot=await call('workspace.snapshot',{projectId});
      if(!unchanged()||snapshot.layout?.projectId!==projectId)throw changed();
      layout=snapshot.layout;windowId=snapshot.windowId||windowId;
      if(!groups().some(group=>group.id===activeGroup))activeGroup=groups()[0]?.id;
      render();
    }
    throw Object.assign(new Error('工作面视口持续变化，项目切换未完成；请重试。'),{code:'WORKSPACE_BOUNDS_STALE'});
  }
  async function bindProject(projectId){const value=await call(scope.role==='detached'?'workspace.snapshot':'workspace.project',{projectId});layout=value.layout;windowId=value.windowId||windowId;activeGroup=groups()[0]?.id;try{render();}catch(error){toast('项目已切换，布局显示失败：'+error.message);}return value;}
  const open=async value=>{const view=value.kind==='web'?{...value,url:normalizeWebUrl(value.url),resourceId:'web:'+normalizeWebUrl(value.url)}:value;const existing=Object.values(layout?.views||{}).find(v=>v.kind===view.kind&&(view.kind==='document'?v.relPath===view.relPath&&!v.readOnly:view.kind==='conversation'||v.resourceId===view.resourceId));if(!existing)return command({type:'open',groupId:group()?.id,view});if(view.kind==='history'&&view.viewState?.report){await command({type:'restoreViewState',viewId:existing.id,viewState:view.viewState});await activate(existing.id,group()?.id);await call('workspace.control',{type:'history-refresh',projectId:layout.projectId,viewId:existing.id,report:view.viewState.report});return;}return activate(existing.id,group()?.id);};
  const geometryObserver=new ResizeObserver(scheduleBounds);geometryObserver.observe(host);geometryObserver.observe(tree);new MutationObserver(records=>{if(records.some(r=>!host.contains(r.target)))scheduleBounds();}).observe(document.body,{subtree:true,attributes:true,attributeFilter:['hidden','open','class']});window.addEventListener('nozeli-layout-change',scheduleBounds);
  const unsubscribeLocalWindows=subscribeLocalWindowOcclusions(document,scheduleBounds);window.addEventListener('pagehide',unsubscribeLocalWindows,{once:true});
  window.addEventListener('resize',scheduleBounds);window.visualViewport?.addEventListener('resize',scheduleBounds);window.nozeli.subscribe('workspace.changed',receive);
  window.nozeli.subscribe('workspace.control',event=>{if(event.type==='report-tools-closed'&&event.projectId===layout?.projectId){const content=[...tree.querySelectorAll('[data-workspace-content]')].find(n=>n.dataset.viewId===event.sourceViewId||n.dataset.viewId===event.viewId);content?.closest('.workspace-pane')?.querySelector('[data-workspace-command="more"]')?.focus({preventScroll:true});}});
  window.nozeli.subscribe('workspace.control',event=>{if(event.type==='viewport-changed')scheduleBounds();});
  window.nozeli.subscribe('workspace.changed',()=>{const root=windowId==='main'?layout?.mainRoot:layout?.detached.find(w=>w.id===windowId)?.root;updateRatios(root);});
  window.nozeli.subscribe('workspace.changed',()=>{if(scope.role!=='shell'||!layout)return;const chat=Object.values(layout.views).find(v=>v.kind==='conversation'),shown=chat&&['main',...layout.detached.map(w=>w.id)].some(id=>layoutGroups(layout,id).some(g=>g.activeViewId===chat.id));document.getElementById('workspace-open-conversation').classList.toggle('conversation-minimized',Boolean(chat&&!shown));});
  tree.addEventListener('keydown',event=>{const divider=event.target.closest('.workspace-divider');if(!divider||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home'].includes(event.key))return;event.preventDefault();const split=divider.parentElement,current=Number(split.style.getPropertyValue('--ratio'))||.5;void command({type:'resize',splitId:split.dataset.splitId,ratio:event.key==='Home'?.5:Math.max(.05,Math.min(.95,current+(['ArrowLeft','ArrowUp'].includes(event.key)?-.05:.05)))});});
  // workspace.focus parks the request on the surface record (closeContent-style
  // returnFocus handoff; fired by the ready/bounds hooks) so a direct call needs
  // no retry loop here.
  async function focusView(viewId){
    if(!layout?.projectId||!viewId)return;
    await call('workspace.focus',{projectId:layout.projectId,viewId});
  }

  window.nozeli.subscribe('workspace.control',event=>{
    if(!['conversation-layout-menu','document-layout-menu'].includes(event.type)||event.projectId!==layout?.projectId)return;
    const node=groups().find(g=>g.activeViewId===event.viewId);
    if(!node)return;
    const onDismiss=event.type==='document-layout-menu'?()=>{
      void call('workspace.focus',{projectId:event.projectId,viewId:event.viewId,target:'document-layout-trigger'}).catch(e=>toast(e.message));
    }:undefined;
    void openPaneMenu({preventDefault(){},clientX:event.clientX,clientY:event.clientY,onDismiss},node,layout.views[event.viewId]).catch(e=>toast(e.message));
  });
  async function focusPane(event={}){const all=groups();if(!all.length)return;const current=event.viewId?all.findIndex(g=>g.activeViewId===event.viewId):all.findIndex(g=>g.id===activeGroup),index=Number.isInteger(event.index)?event.index:(Math.max(0,current)+(event.direction||1)+all.length)%all.length,target=all[index];if(!target)return;activeGroup=target.id;render();if(target.activeViewId){await activate(target.activeViewId,target.id);await call('workspace.focus',{projectId:layout.projectId,viewId:target.activeViewId});}}
  window.nozeli.subscribe('workspace.control',event=>{if(event.type==='group-focus')void focusPane(event).catch(e=>toast(e.message));if(event.type==='surface-focus'&&layout){const target=groups().find(g=>g.activeViewId===event.viewId);if(target){activeGroup=target.id;render();}}if(event.type==='workspace-action'){const target=groups().find(g=>g.activeViewId===event.viewId),request={...event.command};if(!request.viewId&&request.type!=='dock')request.groupId??=target?.id;void command(request).catch(e=>toast(e.message));}});
  document.addEventListener('workspace-action',event=>{const request={...event.detail.command};if(!request.viewId&&request.type!=='dock')request.groupId??=group()?.id;void command(request).catch(e=>toast(e.message));});
  document.addEventListener('keydown',event=>{const numbered=(event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&/^[1-9]$/.test(event.key);if(event.key==='F6'||numbered){event.preventDefault();void focusPane(numbered?{index:Number(event.key)-1}:{direction:event.shiftKey?-1:1}).catch(e=>toast(e.message));}});
  function clear(){
    layout=null;activeGroup=null;renderedKey='';renderedPanes.clear();tree.replaceChildren();
    if(scope.role!=='shell')return;
    const page=createStartPage({start:()=>window.dispatchEvent(new Event('nozeli-demo-start'))});
    tree.append(page);resume=mountStartResume(page,{scope,toast});syncStart();
  }
  clear();
  const api={snapshot:()=>layout,clear,setRecentProjects,setProjectPending,command,bindProject,flushBounds,open,activate,focusView,activeGroup:()=>group()?.id,activeView:()=>layout?.views[group()?.activeViewId]};window.__workspaceGroups=api;return api;
}
