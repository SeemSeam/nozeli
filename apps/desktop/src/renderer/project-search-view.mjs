import './project-search-view.css';
import {createSearchQueue,searchFeedback,searchPreview} from './project-search-view-state.mjs';

// Both launchers share one host search session; the renderer never reads file content.
export function mountProjectSearchView({invoke, projectId, filter, tree, openAt, revealHit, focusOpened=()=>{}, toast, canSearch=()=>true}) {
  const make=(tag,className,text)=>{const node=document.createElement(tag);if(className)node.className=className;if(text)node.textContent=text;return node;};
  const panel=make('section','project-search');panel.id='project-search';panel.setAttribute('aria-label','项目搜索');
  const controls=make('div','project-search-controls');
  const modes=make('div','project-search-modes');modes.setAttribute('role','group');modes.setAttribute('aria-label','搜索范围');
  const files=make('button','','文件'),content=make('button','','内容');files.type=content.type='button';files.dataset.searchMode='files';content.dataset.searchMode='content';modes.append(files,content);
  const inline=make('div','project-search-inline');inline.setAttribute('role','group');inline.setAttribute('aria-label','搜索范围');
  const scopeButtons=[files,content];
  for(const [value,label,title] of [['files','文件','搜索文件名或路径'],['content','正文','搜索文件内容']]){
    const button=make('button','',label);button.type='button';button.dataset.searchScope=value;button.title=title;
    button.setAttribute('aria-label',title);inline.append(button);scopeButtons.push(button);
  }
  filter.before(inline);
  const options=make('div','project-search-options');
  const toggles={};for(const [name,label,title] of [['caseSensitive','Aa','区分大小写'],['wholeWord','词','全词匹配'],['regex','.*','正则表达式']]){const button=make('button','',label);button.type='button';button.title=title;button.setAttribute('aria-label',title);button.setAttribute('aria-pressed','false');button.dataset.searchOption=name;toggles[name]=button;options.append(button);}
  const details=make('details','project-search-scope'),summary=make('summary','','包含 / 排除');details.append(summary);
  const scopes={};for(const [name,label] of [['include','包含路径'],['exclude','排除路径']]){const wrapper=make('label','',label),input=make('input');input.dataset.searchScope=name;input.placeholder='例如 src/**, *.md';input.autocomplete='off';wrapper.append(input);details.append(wrapper);scopes[name]=input;}
  controls.append(modes,options,details);controls.id='project-search-options';controls.setAttribute('popover','auto');controls.setAttribute('aria-label','搜索选项');document.body.append(controls);
  const feedback=make('div','project-search-feedback'),status=make('p');status.id='project-search-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const stop=make('button','','停止');stop.type='button';stop.dataset.searchStop='';stop.hidden=true;feedback.append(status,stop);
  const tryContent=make('button','project-search-try-content','改搜正文');tryContent.type='button';tryContent.hidden=true;
  const issues=make('details','project-search-issues'),issueHeading=make('summary','','搜索覆盖提示'),issueList=make('ul');issues.append(issueHeading,issueList);issues.hidden=true;
  const results=make('div','project-search-results');results.id='project-search-results';results.setAttribute('role','list');results.setAttribute('aria-label','项目搜索结果');
  panel.append(feedback,tryContent,issues,results);tree.before(panel);
  const dialog=make('dialog');dialog.id='quick-open';dialog.setAttribute('aria-label','快速打开项目文件');
  const quick=make('input');quick.id='quick-open-input';quick.placeholder='搜索项目文件…';quick.setAttribute('aria-label','搜索项目文件');quick.maxLength=256;
  const close=make('button','','关闭');close.type='button';close.onclick=()=>dialog.close();dialog.append(quick,close);document.body.append(dialog);
  filter.placeholder='搜索…';filter.setAttribute('aria-label','搜索项目文件或内容');filter.setAttribute('aria-controls',results.id);filter.maxLength=256;filter.removeAttribute('aria-haspopup');
  function positionOptions(){
    const anchor=document.getElementById('file-tree-more')||filter,r=anchor.getBoundingClientRect();
    const {width,height}=controls.getBoundingClientRect();
    controls.style.top=Math.max(8,Math.min(r.bottom+6,innerHeight-height-8))+'px';
    controls.style.left=Math.max(8,Math.min(r.right-width,innerWidth-width-8))+'px';
  }
  const bounds=new ResizeObserver(()=>{if(controls.matches(':popover-open'))positionOptions();});
  bounds.observe(controls);
  window.addEventListener('resize',()=>{if(controls.matches(':popover-open'))positionOptions();});
  filter.addEventListener('nozeli-search-options',()=>{
    controls.showPopover();positionOptions();(mode==='files'?files:content).focus();
  });
  let mode='files',composing=false,target=filter,opening=null,hits=[],rendered=0,done=false,truncated=false,problem=[],failure='',returnFocus=null;
  let quickFocus=null,enterIntent=null,stopped=false,openFailure='';
  const sections=new Map(),counts=new Map();
  const queue=createSearchQueue({invoke,projectId,canSearch,run}),current=queue.current;
  const availableHit='.project-search-file[open] [data-open-target="current"]:not(.project-search-extra:not([open]) *)';
  const expandedPreviews=new Set();
  let resume=null,previousCoverage=null;
  const visible=()=>!!target.value.trim();
  const enabled=button=>button.getAttribute('aria-pressed')==='true';
  function conditions(input,compact=false){
    const labels=[];
    if(input===filter&&mode==='content')labels.push('内容');
    for(const button of Object.values(toggles))if(enabled(button))labels.push(compact?button.textContent:button.getAttribute('aria-label'));
    for(const [key,label] of [['include','包含'],['exclude','排除']]){
      const path=scopes[key].value.trim();if(path)labels.push(compact?label:`${label} ${path}`);
    }
    return labels.join(' · ');
  }
  function layout(){
    const searching=visible();
    tree.closest('#files')?.classList.toggle('project-search-active',target===filter&&searching);
    panel.dataset.active=String(searching);results.hidden=feedback.hidden=!searching;issues.hidden=!searching||!problem.length;
    for(const button of scopeButtons)button.setAttribute('aria-pressed',String((button.dataset.searchMode||button.dataset.searchScope)===mode));
    for(const input of [filter,quick]){
      const options=conditions(input),active=!!options;
      const name=input===quick?'搜索项目文件':mode==='files'?'搜索文件名或路径':'搜索文件内容';
      const label=active?`${name} · ${options}`:name;
      input.setAttribute('aria-label',label);input.title=input===quick?label:`${label} · 在“…”中调整搜索选项`;
      input.dataset.searchFiltered=String(active);
    }
    summary.textContent=scopes.include.value.trim()||scopes.exclude.value.trim()?'包含 / 排除（已设置）':'包含 / 排除';
  }
  function notify(){
    const count=hits.length,scope=target===quick?'files':mode;
    const incomplete=truncated||problem.length>0;
    const progress=searchFeedback({count,files:counts.size,done,stopped,failure,incomplete,mode:scope});
    tryContent.hidden=target!==filter||mode!=='files'||!done||stopped||!!failure||incomplete||!!count;
    const warnings=problem.length?problem:previousCoverage?.problem||problem;
    const cutoff=truncated?'结果已截断，请缩小搜索范围':previousCoverage?.truncated?'上次结果已截断':'';
    status.textContent=[openFailure,progress,cutoff,warnings.length?`${warnings===problem?'':'上次 '}${warnings.length} 项未完整搜索`:'',conditions(target,true)].filter(Boolean).join(' · ');
    stop.hidden=!queue.busy;issues.hidden=!warnings.length;
    issueList.replaceChildren(...warnings.map(issue=>make('li','',`${issue.relPath?issue.relPath+'：':''}${issue.message}`)));
  }
  function reset(refreshing=false){
    if(!refreshing){queue.clear();resume=previousCoverage=null;expandedPreviews.clear();}
    enterIntent=opening=null;stop.hidden=tryContent.hidden=true;results.removeAttribute('aria-busy');
    hits=[];rendered=0;sections.clear();counts.clear();results.replaceChildren();
    problem=[];failure=openFailure=status.textContent='';done=truncated=stopped=false;issueList.replaceChildren();layout();
  }
  function mark(node,text,needle){if(!needle){node.textContent=text;return;}const index=text.indexOf(needle);if(index<0){node.textContent=text;return;}node.append(document.createTextNode(text.slice(0,index)));const highlight=make('mark','',needle);node.append(highlight,document.createTextNode(text.slice(index+needle.length)));}
  async function activate(hit,where,token,button){
    if(opening||!current(token))return;
    opening=token;results.setAttribute('aria-busy','true');
    try{
      const opened=await openAt(hit.relPath,where);
      if(!current(token))return;
      if(!opened)throw Error('文件未打开，请查看错误提示后重试。');
      if(hit.kind!=='file'){
        if(!revealHit)throw Error('内容定位不可用。');
        const response=await revealHit({...hit,requestId:token.requestId});
        if(!current(token))return;
        if(response?.ok===false)throw Error(response.error?.message||'无法定位搜索匹配');
      }
      if(dialog.open){returnFocus=null;quickFocus=where==='current'?{path:hit.relPath,token}:null;dialog.close();}
      else{
        results.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
        button.setAttribute('aria-current','true');
        if(openFailure){openFailure='';notify();}
      }
    }catch(error){
      if(current(token)){openFailure='打开失败：'+(error.message||'未知错误');notify();toast(error.message||'打开失败');}
    }finally{if(opening===token){opening=null;results.removeAttribute('aria-busy');}}
  }
  function contentRow(row,button,hit){
    const where=`${hit.page?`第 ${hit.page} 页 · `:''}${hit.line}:${hit.column}${hit.source==='buffer'?' · 编辑缓冲':''}`;
    const position=make('small','',where),preview=make('span','project-search-preview');
    button.title=`${hit.relPath}:${hit.line}:${hit.column}`;button.append(position,preview);
    const toggle=make('button','project-search-expand');toggle.type='button';
    const key=JSON.stringify([hit.relPath,hit.digest,hit.from,hit.to]);
    function paint(expanded){
      const {before,match,after}=searchPreview(hit,expanded);
      const mark=make('mark','',match||'│');
      if(!match)mark.setAttribute('aria-label','零宽匹配');
      preview.replaceChildren(document.createTextNode(before),mark,document.createTextNode(after));
      position.textContent=expanded?`${hit.relPath} · ${where}`:where;
      toggle.textContent=expanded?'收起':'展开';toggle.setAttribute('aria-expanded',String(expanded));
      toggle.setAttribute('aria-label',`${toggle.textContent} ${button.title} 摘要`);
    }
    paint(expandedPreviews.has(key));
    toggle.onclick=()=>{if(!expandedPreviews.delete(key))expandedPreviews.add(key);paint(expandedPreviews.has(key));};
    row.classList.add('project-search-content-hit');row.append(toggle);
  }
  function updateCount(path,group){
    const count=counts.get(path);
    group.firstChild.lastChild.textContent=` (${count})`;
    const extra=group.querySelector('.project-search-extra');
    if(extra)extra.firstChild.textContent=`其余 ${count-2} 处匹配`;
  }
  function renderMore(){
    results.querySelector('[data-search-more]')?.remove();
    const end=Math.min(hits.length,Math.max(rendered+80,resume?.limit||0));
    for(;rendered<end;rendered++){
      const hit=hits[rendered];let group=sections.get(hit.relPath);
      if(!group){
        group=make('details','project-search-file');group.open=resume?.files.get(hit.relPath)?.open??true;
        const heading=make('summary'),path=make('span','project-search-path'),name=make('bdi','',hit.relPath);
        name.dir='ltr';path.append(name);heading.title=hit.relPath;heading.append(path,make('span','',` (${counts.get(hit.relPath)})`));
        group.append(heading);sections.set(hit.relPath,group);
        const item=make('div');item.setAttribute('role','listitem');item.append(group);results.append(item);
      }
      const row=make('div','project-search-hit'),button=make('button','project-search-open');
      button.type='button';button.dataset.openTarget='current';button.dataset.path=hit.relPath;button.dataset.hitIndex=String(rendered);
      const token=queue.session;
      if(hit.kind==='file')mark(button,hit.relPath,target.value.trim());
      else contentRow(row,button,hit);
      button.onclick=()=>void activate(hit,'current',token,button);row.prepend(button);
      if(hit.kind==='file'){
        const actions=make('details','project-search-open-options'),summary=make('summary','','打开…');actions.append(summary);
        for(const [label,where] of [['右侧','right'],['下方','bottom'],['新窗口','window']]){
          const alternate=make('button','',label);alternate.type='button';alternate.dataset.openTarget=where;alternate.setAttribute('aria-label',`${label}打开 ${hit.relPath}`);alternate.onclick=()=>void activate(hit,where,token,button);actions.append(alternate);
        }
        row.append(actions);
      }
      // Show two hits up front so a single verbose file cannot fill the sidebar.
      if(group.childElementCount<=2)group.append(row);
      else{
        let extra=group.lastElementChild;
        if(!extra.classList.contains('project-search-extra')){
          extra=make('details','project-search-extra');extra.open=resume?.files.get(hit.relPath)?.more??false;
          extra.append(make('summary'));group.append(extra);updateCount(hit.relPath,group);
        }
        extra.append(row);
      }
    }
    if(rendered<hits.length){const more=make('button','','显示更多结果');more.type='button';more.dataset.searchMore='';more.onclick=renderMore;results.append(more);}
    if(enterIntent&&current(enterIntent)&&enterIntent.options.query===target.value.trim()){
      const first=results.querySelector(availableHit);
      if(first){enterIntent=null;first.click();}
    }
  }
  function restoreScroll(){
    if(!resume?.pending||!results.clientHeight)return;
    results.scrollTop=resume.top;
    if(done||results.scrollTop>=resume.top)resume.pending=false;
  }
  // A write can complete while the drawer or sidebar is hidden.
  new ResizeObserver(restoreScroll).observe(results);
  results.addEventListener('scroll',()=>{if(results.scrollHeight-results.scrollTop-results.clientHeight<100&&rendered<hits.length)renderMore();},{passive:true});
  async function run(token){
    if(target.value.trim()!==token.options.query){reset();return;}
    notify();
    const request={projectId:token.projectId,requestId:token.requestId};
    try{
      const response=await invoke('project.search.start',{...request,...token.options});
      if(!current(token)||!token.running){void invoke('project.search.cancel',request).catch(()=>{});return;}
      if(!response.ok)throw Error(response.error?.message||'无法开始搜索');
      while(current(token)&&token.running){
        const response=await invoke('project.search.poll',request);
        if(!current(token)||!token.running)return;
        if(!response.ok)throw Error(response.error?.message||'无法读取搜索结果');
        const value=response.value;
        if(value.requestId!==token.requestId)throw Error('搜索响应标识不一致');
        for(const batch of value.batches||[])for(const hit of batch.matches||[]){
          if(hits.length>=1000){truncated=true;break;}
          hits.push({...hit,requestId:token.requestId});
          counts.set(hit.relPath,(counts.get(hit.relPath)||0)+1);
        }
        if(value.batches?.length)for(const [path,group] of sections)updateCount(path,group);
        truncated=truncated||!!value.truncated;
        for(const issue of value.issues||[])if(!problem.some(p=>p.relPath===issue.relPath&&p.message===issue.message))problem.push(issue);
        if(value.error)failure=typeof value.error==='string'?value.error:value.error.message||'搜索失败';
        done=!!value.done||!!value.cancelled||!!value.error;
        if(value.cancelled&&!failure)failure='搜索已取消，以上为部分结果';
        if(done){token.running=false;if(!failure)previousCoverage=null;}
        if(failure)enterIntent=null;
        if(rendered<Math.max(80,resume?.limit||0)||rendered<hits.length&&!results.querySelector('[data-search-more]'))renderMore();
        notify();restoreScroll();
        if(done)return;
        await new Promise(resolve=>setTimeout(resolve,80));
      }
    }catch(error){if(current(token)&&token.running){enterIntent=null;token.running=false;done=true;failure=error.message||'搜索失败';notify();}}
  }
  function schedule(){
    reset();if(!visible()||composing)return;
    if(!projectId()||!canSearch()){failure='请先打开可用项目';notify();return;}
    status.textContent='等待搜索…';
    queue.schedule({query:target.value.trim(),mode:target===quick?'files':mode,
      caseSensitive:enabled(toggles.caseSensitive),wholeWord:enabled(toggles.wholeWord),regex:enabled(toggles.regex),include:scopes.include.value,exclude:scopes.exclude.value});
  }
  window.addEventListener('nozeli-search-write',event=>{
    if(target!==filter||composing||failure||filter.value.trim()!==queue.session?.options.query||!queue.refresh(event.detail))return;
    if(!resume)resume={files:new Map(),top:0,limit:0};
    for(const [path,group] of sections)resume.files.set(path,{open:group.open,more:!!group.querySelector('.project-search-extra')?.open});
    if(!resume.pending&&rendered){resume.top=results.scrollTop;resume.limit=rendered;}
    resume.pending=true;
    if(truncated||problem.length)previousCoverage={truncated,problem};
    reset(true);notify();
  });
  function clear(){reset();filter.value='';quick.value='';layout();}
  for(const input of [filter,quick,...Object.values(scopes)]){
    input.addEventListener('compositionstart',()=>{composing=true;reset();});
    input.addEventListener('compositionend',()=>{composing=false;schedule();});
    input.addEventListener('input',event=>{if(input===filter)event.stopImmediatePropagation();schedule();},true);
  }
  function selectMode(value){
    mode=value;schedule();if(controls.matches(':popover-open'))controls.hidePopover();filter.focus();
  }
  for(const button of scopeButtons)button.onclick=()=>selectMode(button.dataset.searchMode||button.dataset.searchScope);
  tryContent.onclick=()=>selectMode('content');
  for(const button of Object.values(toggles))button.onclick=()=>{button.setAttribute('aria-pressed',String(button.getAttribute('aria-pressed')!=='true'));schedule();};
  stop.onclick=()=>{
    queue.stop();
    enterIntent=null;stopped=done=true;notify();
  };
  function keys(event){
    if(event.isComposing||composing||event.defaultPrevented)return;
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(dialog.open)dialog.close();else{clear();filter.focus();}return;}
    if(!['ArrowDown','ArrowUp','Enter'].includes(event.key))return;
    const all=[...results.querySelectorAll(availableHit)];
    if(event.key==='Enter'){
      if(event.target===target){event.preventDefault();if(all[0])all[0].click();else if(visible()&&!hits.length){
        if(done||!queue.session)schedule();
        enterIntent=queue.session;queue.flush();
      }}return;
    }
    if(!all.length)return;
    event.preventDefault();
    const index=all.indexOf(document.activeElement),next=index<0?(event.key==='ArrowDown'?0:all.length-1):Math.max(0,Math.min(all.length-1,index+(event.key==='ArrowDown'?1:-1)));
    all[next].focus();if(next===all.length-1&&rendered<hits.length)renderMore();
  }
  filter.addEventListener('keydown',keys);panel.addEventListener('keydown',keys);dialog.addEventListener('keydown',keys);
  function restoreSidebar(){reset();target=filter;(document.getElementById('workspace-open-editors')||tree).before(panel);quick.value='';filter.value='';layout();}
  function finishQuickClose(restoreFocus=true){
    if(dialog.open||target!==quick)return;
    const focus=returnFocus,opened=quickFocus;returnFocus=quickFocus=null;
    const restore=opened&&current(opened.token);
    restoreSidebar();
    if(!restoreFocus)return;
    if(restore)void Promise.resolve(focusOpened(opened.path)).catch(error=>toast(error.message));
    else if(focus?.isConnected)focus.focus({preventScroll:true});
  }
  dialog.addEventListener('close',()=>finishQuickClose());
  function showSearch(){if(window.__workspaceScope?.role==='surface')return false;if(!projectId()||!canSearch()){toast('请先打开可用项目');return false;}if(!dialog.open){
    // Chromium queues `close`; finish the previous session before reusing its dialog.
    finishQuickClose(false);reset();quickFocus=null;returnFocus=document.activeElement;target=quick;quick.value='';dialog.insertBefore(panel,close);dialog.showModal();layout();
  }quick.focus();quick.select();return true;}
  function contentSearch(){
    if(window.__workspaceScope?.role==='surface')return;
    if(target===quick)dialog.close();
    finishQuickClose(false);
    const toggle=document.getElementById('file-toggle'),app=document.getElementById('app');
    // The drawer is independent of desktop collapse and aria-expanded can lag a resize.
    const closed=innerWidth<=1000?!app?.classList.contains('drawer-files-open'):app?.classList.contains('files-collapsed');
    if(closed)toggle?.click();
    mode='content';target=filter;schedule();filter.focus();filter.select();
  }
  document.addEventListener('keydown',event=>{
    if(!(event.ctrlKey||event.metaKey)||event.altKey||event.isComposing||event.defaultPrevented)return;
    const key=event.key.toLowerCase(),contentShortcut=event.shiftKey&&key==='f',fileShortcut=!event.shiftKey&&key==='p';
    if(!contentShortcut&&!fileShortcut)return;
    const scope=window.__workspaceScope;
    if(scope?.role==='surface'){
      if(['terminal','project-terminal'].includes(scope.kind))return;
      event.preventDefault();
      void invoke('workspace.control',{type:contentShortcut?'content-search':'quick-open',projectId:projectId()}).then(response=>{if(response?.ok===false)toast(response.error?.message||'无法打开项目搜索');}).catch(error=>toast(error.message||'无法打开项目搜索'));
      return;
    }
    event.preventDefault();
    if(contentShortcut)contentSearch();else showSearch();
  });
  function invalidate(){
    returnFocus=quickFocus=null;composing=false;
    if(controls.matches(':popover-open'))controls.hidePopover();
    if(target===quick){dialog.close();restoreSidebar();}else clear();
  }
  layout();return {search:showSearch,searchContent:contentSearch,invalidate};
}
