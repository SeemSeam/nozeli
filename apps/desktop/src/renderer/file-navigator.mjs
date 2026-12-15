import {createFileIcon} from './file-icons.mjs';
import './file-navigator.css';
import {readFileAvailability} from './file-availability.mjs';
import {mountContextMenu} from './context-menu.mjs';
import {uiIcon} from './ui-icons.mjs';
import {bindOpenMenu,createOpenRow,createOpenSection,setOpenAvailability} from './open-files.mjs';
import {mountProjectSearchView} from './project-search-view.mjs';
import {findView,layoutGroups} from '../domain/workspace-layout.mjs';

export const isProjectDocument = view => view?.kind === 'document' && (!view.documentSource || view.documentSource.type === 'project');

export function mountFileNavigator({invoke, projectId, open, revealHit, toast=()=>{}, workspaceGroups=()=>null, visibility=()=>({}), onRendered=()=>{}, rowHeight=32, overscan=8}){
  const tree=document.getElementById('file-tree'), filter=document.getElementById('file-filter');
  const canvas=document.createElement('div');canvas.className='tree-virtual-canvas';tree.replaceChildren(canvas);
  const editorMenu=mountContextMenu({id:'navigator-editor-menu',label:'已打开文件',onError:toast});
  const {section:editors,entries:editorList,replace:replaceEditors}=createOpenSection('workspace-open-editors','workspace-open-editor-list');
  const projectHeading=document.createElement('h2');
  projectHeading.id='file-tree-heading';projectHeading.className='navigator-heading';projectHeading.textContent='项目文件';projectHeading.hidden=true;
  tree.setAttribute('aria-labelledby',projectHeading.id);
  tree.addEventListener('contextmenu',()=>editorMenu.close());
  const directories=new Map(), expanded=new Set(), selected=new Set(), sessions=new Map(), requests=new Map(), pendingLoads=new Map();
  let owner=null, revision=0, anchor=null, focusedPath=null, visible=[], frame=0, paintedStart=-1, paintedEnd=-1, paintedVisible=null;
  let transitioning=false,transitionGeneration=0;
  let editorFrame=0,editorPathRequest=0,editorPathPending=null,editorPathFlight=null;
  let currentEditorId;
  const unavailable = new Set();
  window.nozeli?.subscribe?.('workspace.control', event => {
    if (event.type === 'project-unavailable') unavailable.add(event.projectId);
    if (['project-unavailable','project-closed'].includes(event.type) && event.projectId === owner) {
      revision++; transitionGeneration++; searchView.invalidate(); directories.clear(); visible=[]; selected.clear();
      resetEditors();projectHeading.hidden=true;
      tree.replaceChildren(); tree.textContent = event.type === 'project-unavailable' ? '项目目录不可用；可关闭或移除入口。' : '';
    }
  });
  window.addEventListener('nozeli-project-transition',event=>{
    transitioning=event.detail.active;transitionGeneration++;searchView.invalidate();
    if(transitioning)editorMenu.close();
    else{paintEditors();void checkEditorPaths();}
  });
  rowHeight=Math.max(20,Number(rowHeight)||32);overscan=Math.max(0,Math.min(20,Number(overscan)||8));
  tree.style.setProperty('--tree-row-height',`${rowHeight}px`);
  tree.setAttribute('aria-multiselectable','true');
  const rows=()=>[...tree.querySelectorAll('button[data-path]')];
  const paintSelection=()=>rows().forEach(b=>b.setAttribute('aria-selected',String(selected.has(b.dataset.path))));
  function select(path,event){const all=visible.filter(v=>v.entry).map(v=>v.entry.relPath);if(event.shiftKey&&anchor&&all.includes(anchor)){if(!event.ctrlKey&&!event.metaKey)selected.clear();const a=all.indexOf(anchor),b=all.indexOf(path);all.slice(Math.min(a,b),Math.max(a,b)+1).forEach(p=>selected.add(p));}else if(event.ctrlKey||event.metaKey){if(selected.has(path))selected.delete(path);else selected.add(path);anchor=path;}else{selected.clear();selected.add(path);anchor=path;}paintSelection();}
  function persistExpanded(){sessions.set(owner,[...expanded]);const id=owner;if(id)void invoke('tree.view',{projectId:id,expanded:[...expanded]}).then(r=>{if(!r.ok&&id===owner)toast('目录状态未保存：'+(r.error?.message||'未知错误'));}).catch(e=>toast(e.message));}
  function watch(path){if(window.__workspaceScope?.role==='surface')return;// Directory watching belongs to project navigation only; surfaces must not raise it.
    if(owner)void invoke('project.watch',{projectId:owner,parentRelPath:path}).then(result=>{if(!result.ok)toast('外部变更监听失败：'+(result.error?.message||'未知错误'));else if(result.value?.overflow)toast('目录监听已达上限，请手动刷新未覆盖目录。');}).catch(e=>toast(e.message));}
  tree.addEventListener('click',e=>{const b=e.target.closest('button[data-path]');if(!b)return;focusedPath=b.dataset.path;select(b.dataset.path,e);if(e.ctrlKey||e.metaKey||e.shiftKey){e.preventDefault();e.stopImmediatePropagation();}},true);
  function focusIndex(index){const item=visible[index];if(!item)return;const top=index*rowHeight,bottom=top+rowHeight;if(top<tree.scrollTop)tree.scrollTop=top;else if(bottom>tree.scrollTop+tree.clientHeight)tree.scrollTop=bottom-tree.clientHeight;focusedPath=item.entry?.relPath||null;paint();const node=item.entry?rows().find(b=>b.dataset.path===focusedPath):tree.querySelector(`button[data-index="${index}"]`);node?.focus({preventScroll:true});}
  tree.addEventListener('focusin',e=>{if(e.target.dataset.path)focusedPath=e.target.dataset.path;});
  tree.addEventListener('keydown',e=>{const i=Number(e.target.dataset.index);if(!Number.isInteger(i))return;if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){e.preventDefault();const n=e.key==='Home'?0:e.key==='End'?visible.length-1:Math.max(0,Math.min(visible.length-1,i+(e.key==='ArrowDown'?1:-1)));focusIndex(n);if(e.shiftKey&&visible[n]?.entry)select(visible[n].entry.relPath,e);}if(e.key==='ArrowRight'&&e.target.classList.contains('dir')&&e.target.getAttribute('aria-expanded')!=='true'){e.preventDefault();e.target.click();}if(e.key==='ArrowLeft'){if(e.target.getAttribute('aria-expanded')==='true'){e.preventDefault();e.target.click();}else{const parent=e.target.dataset.path?.split('/').slice(0,-1).join('/'),n=visible.findIndex(v=>v.entry?.relPath===parent);if(n>=0){e.preventDefault();focusIndex(n);}}}});
  async function load(path,append=false){
    if (!projectId() || unavailable.has(projectId()) || transitioning) return false;
    const id=projectId(),token=revision,old=directories.get(path);
    if(pendingLoads.get(path)?.token===token)return false;
    const request=(requests.get(path)||0)+1,pending={token,request};requests.set(path,request);pendingLoads.set(path,pending);
    try{const r=await invoke('project.children',{projectId:id,parentRelPath:path,cursor:append?old?.nextCursor:undefined,limit:100,treeView:true});if(id!==projectId()||token!==revision||requests.get(path)!==request)return false;if(!r.ok){toast('目录读取失败：'+(r.error?.message||'未知错误'));return false;}directories.set(path,{...r.value,entries:append?[...(old?.entries||[]),...(r.value.entries||[])]:r.value.entries||[]});if(!path||expanded.has(path))watch(path);return true;}finally{if(pendingLoads.get(path)===pending)pendingLoads.delete(path);}
  }
  function flatten(){visible=[];const draw=(path,depth)=>{const page=directories.get(path);if(!page)return;for(const entry of page.entries){visible.push({entry,depth});if(entry.kind==='dir'&&expanded.has(entry.relPath)&&!entry.hiddenRoot)draw(entry.relPath,depth+1);}if(page.nextCursor)visible.push({parent:path,depth,more:true});else if(page.truncated)visible.push({parent:path,depth,incomplete:true});};draw('',0);}
  function paint(){
    if (!projectId() || unavailable.has(projectId())) return;
    const active=tree.contains(document.activeElement)?document.activeElement:null,hadFocus=!!active,activeIndex=active?.dataset.index;
    const start=Math.max(0,Math.floor(tree.scrollTop/rowHeight)-overscan),count=Math.min(100,Math.ceil((tree.clientHeight||400)/rowHeight)+overscan*2),end=Math.min(visible.length,start+count),fragment=document.createDocumentFragment();
    if(paintedVisible===visible&&paintedStart===start&&paintedEnd===end)return;
    paintedVisible=visible;paintedStart=start;paintedEnd=end;
    const mounted=new Map([...tree.querySelectorAll('button[data-index]')].map(node=>[Number(node.dataset.index),node]));
    canvas.style.height=`${visible.length*rowHeight}px`;if(canvas.parentNode!==tree)tree.replaceChildren(canvas);
    for(let index=start;index<end;index++){
      const retained=mounted.get(index);if(retained?._treeItem===visible[index]){fragment.append(retained);continue;}
      const {entry,depth,parent,more}=visible[index],b=document.createElement('button');
      b.type='button';b.dataset.index=String(index);b.style.setProperty('--tree-indent',`${depth*12}px`);b.className='tree-virtual-row';
      b._treeItem=visible[index];
      b.style.position='absolute';b.style.top=`${index*rowHeight}px`;b.style.left='0';
      if(!entry){b.dataset.parent=parent;b.classList.add('tree-load-more');b.textContent=more?'加载更多…':'目录不完整，请刷新后重试。';b.disabled=!more||pendingLoads.get(parent)?.token===revision;b.onclick=async()=>{b.disabled=true;if(await load(parent,true))render();else b.disabled=pendingLoads.get(parent)?.token===revision;};fragment.append(b);continue;}
      b.dataset.path=entry.relPath;b.dataset.hiddenRoot=String(entry.hiddenRoot===true);b.dataset.kind=entry.kind;b.draggable=true;b.setAttribute('role','treeitem');b.setAttribute('aria-level',String(depth+1));b.setAttribute('aria-selected',String(selected.has(entry.relPath)));b.title=entry.relPath;
      const arrow=document.createElement('span');arrow.className='tree-expander';arrow.setAttribute('aria-hidden','true');
      if(entry.kind==='dir'&&!entry.hiddenRoot)arrow.append(uiIcon(expanded.has(entry.relPath)?'chevron-down':'chevron-right'));
      const label=document.createElement('span');label.className='tree-label';label.textContent=entry.name;
      b.append(arrow,createFileIcon(entry.relPath,{directory:entry.kind==='dir',expanded:expanded.has(entry.relPath)}),label);
      if(entry.hidden){b.classList.add('tree-hidden-item');const badge=document.createElement('span');badge.className='tree-hidden-label';badge.textContent='已隐藏';b.append(badge);}
      if(entry.kind==='dir'){
        b.classList.add('dir');
        b.setAttribute('aria-expanded',String(expanded.has(entry.relPath)));
        b.onclick=async()=>{
          if(entry.hiddenRoot){toast('隐藏文件夹不展开；请先恢复显示。');return;}
          if(expanded.has(entry.relPath)) expanded.delete(entry.relPath);
          else {
            if(!await load(entry.relPath))return;
            expanded.add(entry.relPath);
            watch(entry.relPath);
          }
          persistExpanded();render();
        };
      }else b.onclick=()=>open(entry.relPath);
      fragment.append(b);
    }
    canvas.replaceChildren(fragment);
    markCurrentFile(workspaceGroups()?.activeView?.());
    if(hadFocus){const node=focusedPath?rows().find(b=>b.dataset.path===focusedPath):tree.querySelector(`button[data-index="${activeIndex}"]`);node?.focus({preventScroll:true});}onRendered();
  }
  function render(){flatten();tree.scrollTop=Math.min(tree.scrollTop,Math.max(0,visible.length*rowHeight-tree.clientHeight));paint();}
  tree.addEventListener('scroll',()=>{if(!frame)frame=requestAnimationFrame(()=>{frame=0;paint();});},{passive:true});
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(()=>paint()).observe(tree);
  async function refresh(){
    const id=projectId(),switching=id!==owner;
    projectHeading.hidden=!id||unavailable.has(id);
    if(switching){
      revision++;if(owner)sessions.set(owner,[...expanded]);owner=id;
      expanded.clear();selected.clear();directories.clear();visible=[];anchor=null;focusedPath=null;tree.scrollTop=0;
      searchView.invalidate();resetEditors();tree.replaceChildren();
      if(id&&!unavailable.has(id)){
        const state=await invoke('tree.view',{projectId:id});if(id!==projectId())return;
        for(const path of sessions.get(id)||state.value?.expanded||[])expanded.add(path);
      }
    }
    if(unavailable.has(id))return;
    if(!id){render();return;}
    if(directories.has(''))await refreshDirectory('');else if(!await load(''))return;
    for(const path of expanded){if(id!==projectId())return;if(directories.has(path))await refreshDirectory(path);else await load(path);}
    if(id!==projectId())return;render();paintEditors();await checkEditorPaths();
  }
  async function refreshDirectory(parentRelPath=''){
    if (!projectId() || unavailable.has(projectId()) || transitioning) return;
    if(!directories.has(parentRelPath)||(parentRelPath&&!expanded.has(parentRelPath)))return;
    const id=owner,token=revision,target=Math.max(1,directories.get(parentRelPath).entries.length),request=(requests.get(parentRelPath)||0)+1;requests.set(parentRelPath,request);let cursor,page,entries=[];
    do{const r=await invoke('project.children',{projectId:id,parentRelPath,cursor,limit:100,treeView:true});if(id!==projectId()||token!==revision||requests.get(parentRelPath)!==request)return;if(!r.ok){toast('目录读取失败：'+(r.error?.message||'未知错误'));return;}page=r.value;entries.push(...(page.entries||[]));cursor=page.nextCursor;}while(cursor&&entries.length<target);
    directories.set(parentRelPath,{...page,entries});render();
  }
  async function openAt(path,where='current'){
    const id=projectId(),generation=transitionGeneration,api=workspaceGroups();
    const current=()=>id&&id===projectId()&&!transitioning&&generation===transitionGeneration&&(!api||api.snapshot()?.projectId===id);
    try{
      if(!current())throw Error('项目已切换或暂不可用，文件未打开。');
      if(!api){const result=await open(path);if(result?.ok===false)throw Error(result.error?.message||'文件打开失败');return true;}
      const existing=Object.values(api.snapshot()?.views||{}).find(v=>isProjectDocument(v)&&v.relPath===path&&!v.readOnly);
      if(where.startsWith('group:')){
        const layout=api.snapshot(),target=layoutGroups(layout).find(group=>group.id===where.slice(6));
        if(!target)throw Error('工作区分区已变化，文件未打开。');
        const present=target.views.map(id=>layout.views[id]).find(view=>isProjectDocument(view)&&view.relPath===path);
        const retained=existing&&(target.historyViewIds??[]).map(id=>layout.views[id]).find(view=>
          isProjectDocument(view)&&view.relPath===path&&(view.id===existing.id||view.sourceViewId===existing.id)&&!findView(layout,view.id));
        if(present)await api.activate(present.id,target.id);
        else if(retained)await api.activate(retained.id,target.id);
        else if(existing&&findView(layout,existing.id))await api.command({type:'duplicate',viewId:existing.id,targetGroupId:target.id});
        else if(existing)await api.activate(existing.id,target.id);
        else await api.command({type:'open',groupId:target.id,view:{kind:'document',relPath:path,documentSource:{type:'project'}}});
        return true;
      }
      if(where==='current'){
        if(existing){
          await api.activate(existing.id,api.activeGroup?.());
          // Retry honesty: a retained surface whose init terminally failed must not be
          // re-reported as a successful open. workspace.focus refuses such surfaces
          // with SURFACE_NOT_READY; other focus refusals (e.g. the writer already
          // living in another window) say nothing against the open itself.
          try{await api.focusView(existing.id);}catch(error){if(error?.code==='SURFACE_NOT_READY')throw error;}
        }else await api.open({kind:'document',relPath:path,documentSource:{type:'project'}});
        return true;
      }
      let viewId=existing?.id;
      if(!viewId){await api.open({kind:'document',relPath:path,documentSource:{type:'project'}});if(!current())throw Error('项目已切换，后续布局操作未执行。');viewId=Object.values(api.snapshot()?.views||{}).find(v=>isProjectDocument(v)&&v.relPath===path&&!v.readOnly)?.id;}
      if(!viewId)throw Error('打开的视图不可用');
      if(where==='right'||where==='bottom')await api.command({type:'splitOpen',viewId,groupId:api.activeGroup?.(),axis:where==='right'?'x':'y',side:'after'});
      else if(where==='window')await api.command({type:'floatOpen',viewId});
      else throw Error('未知的文件打开位置');
      return true;
    }catch(e){toast(e.message||'文件打开失败');return false;}
  }
  const searchView=mountProjectSearchView({invoke,projectId,filter,tree,openAt,revealHit,toast,canSearch:()=>!transitioning&&!unavailable.has(projectId()),focusOpened:async path=>{
    const api=workspaceGroups(),writer=Object.values(api?.snapshot()?.views||{}).find(view=>isProjectDocument(view)&&view.relPath===path&&!view.readOnly);
    if(writer)await api.focusView(writer.id);
  }});
  const showSearch=searchView.search;
  // Keep headings out of the canvas: row indices, scroll offsets and drag
  // targets are exclusively relative to the virtualized project entries.
  tree.before(editors,projectHeading);
  let editorProjection;
  function resetEditors(){
    editorProjection=undefined;
    currentEditorId=undefined;editorMenu.close();replaceEditors(document.createDocumentFragment());
  }
  function markCurrentFile(view){
    const path=isProjectDocument(view)?view.relPath:null;
    for(const button of tree.querySelectorAll('button[data-path]')){
      const active=String(button.dataset.path===path);
      if(button.getAttribute('aria-current')!==active)button.setAttribute('aria-current',active);
    }
  }
  function markCurrentEditor(){
    const current=workspaceGroups()?.activeView?.();
    markCurrentFile(current);
    for(const button of editorList.querySelectorAll('[data-editor-view]')){
      const active=button.dataset.editorView===current?.id;
      if(button.getAttribute('aria-current')===String(active))continue;
      button.setAttribute('aria-current',String(active));button.parentElement.dataset.active=String(active);
      if(active&&current.id!==currentEditorId&&editors.open&&!editorList.contains(document.activeElement)){
        button.scrollIntoView({block:'nearest'});
      }
    }
    currentEditorId=current?.id;
  }
  function paintEditors(){
    const api=workspaceGroups(),layout=api?.snapshot(),project=projectId();
    if(!project||unavailable.has(project)||layout?.projectId!==project){resetEditors();return;}
    const hiddenPaths=Array.from(visibility().hidden||[]);
    // Workspace updates include cursor/scroll changes. Keep buttons connected
    // between pointerdown and click when none of their displayed data changed.
    const entries=Object.entries(layout.views||{}).filter(([,view])=>view.kind!=='conversation');
    const projection=JSON.stringify([project,hiddenPaths,entries.map(([id,v])=>{
      const status=v.viewState?.documentStatus;
      return [id,v.kind,v.relPath,v.viewState?.title,v.title,v.documentSource,
        !!(v.readOnly||status?.readOnly),!!status?.dirty,!!status?.missing];
    })]);
    if(projection===editorProjection){markCurrentEditor();return;}
    const fragment=document.createDocumentFragment();
    const focused=editorList.contains(document.activeElement)?document.activeElement.dataset:null;
    let restore;
    for(const [id,view] of entries){
      const status=view.viewState?.documentStatus||{},review=view.documentSource&&view.documentSource.type!=='project'?view.documentSource:null;
      const origin=review?`${review.type==='review-version'?'冻结版本':'审核候选'} · ${review.workId} · ${review.objectId}`:'';
      const path=view.relPath,parts=path?.split('/');
      const name=parts?.pop()||view.viewState?.title||view.title||({report:'报告',diff:'Diff',history:'历史',terminal:'终端预览','project-terminal':'终端','task-process':'任务过程',web:'网页'}[view.kind])||view.kind;
      const hidden=isProjectDocument(view)&&hiddenPaths.some(p=>path===p||path?.startsWith(p+'/'));
      const {row,button,close}=createOpenRow({path,name,detail:[origin,parts?.join('/')].filter(Boolean).join(' · '),origin,
        dirty:status.dirty,readOnly:view.readOnly||status.readOnly,hidden,terminal:view.kind==='project-terminal'});
      row.classList.add('workspace-open-editor-row');
      button.dataset.editorView=id;button.dataset.documentSource=view.documentSource?.type||'project';
      if(status.missing&&!review)setOpenAvailability(button,'missing');
      button.onclick=()=>void api.command({type:'activate',viewId:id,groupId:api.activeGroup?.()}).catch(e=>toast(e.message));
      close.dataset.editorClose=id;
      close.onclick=()=>void api.command({type:'close',viewId:id}).catch(e=>toast(e.message));
      if(focused?.editorView===id)restore=button;
      if(focused?.editorClose===id)restore=close;
      fragment.append(row);
    }
    replaceEditors(fragment);editorProjection=projection;markCurrentEditor();
    if(editors.hidden)editorMenu.close();
    restore?.focus({preventScroll:true});
  }
  bindOpenMenu(editorList,(button,position)=>{
    const viewId=button.dataset.editorView,api=workspaceGroups(),layout=api?.snapshot(),id=projectId();
    const view=layout?.views[viewId];
    if(!view||layout.projectId!==id||transitioning)return;
    const items=[];
    if(isProjectDocument(view)&&view.relPath)items.push({id:'locate',label:'在文件树中定位'},{separator:true});
    if(view.kind!=='project-terminal'||!findView(layout,viewId))items.push(
      {id:'split-x',label:'在右侧分屏打开'},{id:'split-y',label:'在下方分屏打开'});
    items.push({id:'float',label:'在独立窗口打开'},{separator:true},
      {id:'close',label:view.kind==='project-terminal'?'关闭终端并结束 Shell':'关闭'});
    // A layout update may have replaced the button while its menu had focus.
    editorMenu.open(items,{...position,onDismiss:()=>{
      if(position.focus.isConnected||id!==projectId())return;
      const key=position.focus===button?'editorView':'editorClose';
      for(const node of editorList.querySelectorAll('button')){
        if(node.dataset[key]===viewId){node.focus();break;}
      }
    },run:key=>{
      const latest=api.snapshot(),target=latest?.views[viewId];
      if(transitioning||id!==projectId()||latest?.projectId!==id||!target)return;
      if(key==='locate')return isProjectDocument(target)&&target.relPath&&locate(target.relPath);
      if(key==='split-x'||key==='split-y')return api.command({type:'splitOpen',viewId,groupId:api.activeGroup?.(),axis:key==='split-x'?'x':'y',side:'after'});
      if(key==='float')return api.command({type:'floatOpen',viewId});
      if(key==='close')return api.command({type:'close',viewId});
    }});
  });
  function checkEditorPaths(){
    const request=++editorPathRequest,id=projectId(),generation=transitionGeneration,layout=workspaceGroups()?.snapshot();
    editorPathPending=null;
    if(transitioning||!id||unavailable.has(id)||!layout||layout.projectId!==id)return editorPathFlight||Promise.resolve();
    editorPathPending={request,id,generation,layout};
    if(!editorPathFlight)editorPathFlight=drainEditorPaths().finally(()=>{editorPathFlight=null;if(editorPathPending)return checkEditorPaths();});
    return editorPathFlight;
  }
  async function drainEditorPaths(){
    while(editorPathPending){
      const {request,id,generation,layout}=editorPathPending;editorPathPending=null;
      const current=()=>request===editorPathRequest&&!transitioning&&generation===transitionGeneration&&id===projectId()&&!unavailable.has(id);
      const paths=[...new Set(Object.values(layout.views||{}).filter(v=>isProjectDocument(v)&&v.relPath).map(v=>v.relPath))];
      try{
        const availability=await readFileAvailability(invoke,id,paths);
        if(!current())continue;
        const latest=workspaceGroups()?.snapshot();if(latest?.projectId!==id)continue;
        for(const node of editorList.querySelectorAll('[data-editor-view]')){
          const view=layout.views[node.dataset.editorView],next=latest.views[node.dataset.editorView];
          if(!isProjectDocument(next)||!isProjectDocument(view)||view.relPath!==next.relPath)continue;
          const entry=availability.get(view.relPath);
          setOpenAvailability(node,next.viewState?.documentStatus?.missing?'missing':entry?.status);
        }
      }catch(e){if(current())toast(e.message);}
    }
  }
  function scheduleEditors(){
    editorPathRequest++;editorPathPending=null;
    if(editorFrame)return;
    editorFrame=requestAnimationFrame(()=>{editorFrame=0;if(transitioning||unavailable.has(projectId()))return;paintEditors();void checkEditorPaths();});
  }
  window.nozeli?.subscribe?.('workspace.control',event=>{
    if(event.projectId!==projectId())return;
    if(event.type==='quick-open')showSearch();
    else if(event.type==='content-search')searchView.searchContent();
  });
  if(document.documentElement.dataset.workspaceRole==='shell'){
    // Pane focus can move without a layout revision or an availability read.
    window.nozeli?.subscribe?.('workspace.control',event=>{
      if(event.type==='surface-focus'||event.type==='group-focus')markCurrentEditor();
    });
    document.getElementById('workspace-groups')?.addEventListener('pointerdown',markCurrentEditor);
    window.nozeli?.subscribe?.('workspace.changed',scheduleEditors);
    window.nozeli?.subscribe?.('workspace.control',event=>{if(event.type==='file-tree-changed'&&event.projectId===projectId())void refreshDirectory(event.parentRelPath||'');if(event.type==='file-tree-watch-error'&&event.projectId===projectId())toast('目录监听不可用：'+event.message+'；可手动刷新。');});
  }
  function collapse(parent=''){for(const path of expanded)if(!parent||path===parent||path.startsWith(parent+'/'))expanded.delete(path);persistExpanded();render();}
  async function locate(path){
    const id=projectId(),parts=path.split('/');
    for(let i=0;i<parts.length;i++){const parent=parts.slice(0,i).join('/'),child=parts.slice(0,i+1).join('/');if(!directories.has(parent)&&!await load(parent))return;while(!directories.get(parent)?.entries.some(e=>e.relPath===child)&&directories.get(parent)?.nextCursor){if(!await load(parent,true))return;}if(id!==projectId())return;if(i<parts.length-1){expanded.add(child);}}
    persistExpanded();render();const index=visible.findIndex(v=>v.entry?.relPath===path);if(index>=0)focusIndex(index);
  }
  return {render:refresh,refreshDirectory,search:showSearch,searchContent:searchView.searchContent,openAt,selection:()=>[...selected],paintEditors,collapse,locate};
}
