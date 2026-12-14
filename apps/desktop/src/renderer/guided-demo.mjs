import {setActionButton} from './ui-actions.mjs';
import './guided-demo.css';
import {demoChapters,demoIdentity,unwrapDemo,createDemoActions} from '../domain/guided-demo.mjs';
import {uiIcon} from './ui-icons.mjs';

export function createStartPage({project,start,browse,compact=false}){
  const root=document.createElement('section');root.className='guided-start'+(project?' guided-start-project':' guided-start-welcome')+(compact?' guided-start-compact':'');if(!compact)root.id='start-page';
  if(!project){
    const brand=document.createElement('div'),logo=document.createElement('img'),name=document.createElement('strong'),ideals=document.createElement('p');
    brand.className='guided-start-brand';logo.src=new URL('nozeli-small-icon.png',window.location.href).href;logo.alt='';
    name.textContent='Nozeli';ideals.className='guided-start-ideals';ideals.textContent='直观 · 专注 · 控制';
    brand.append(logo,name,ideals);root.append(brand);
  }
  if(project&&!browse){
    const heading=document.createElement('h2');heading.textContent='此分区暂无内容';
    const description=document.createElement('p');description.className='guided-start-description';description.textContent='从主窗口打开文件，在此继续阅读。';root.append(heading,description);
    return root;
  }
  const actions=document.createElement('div');actions.className='guided-start-actions';
  const button=(text,run,id,primary=false)=>{const b=document.createElement('button');b.type='button';b.textContent=text;if(id)b.id=id;if(primary)b.className='guided-start-primary';b.onclick=run;actions.append(b);return b;};
  if(project)button('查找项目文件',browse,undefined,true).dataset.startBrowse='true';
  else{
    const open=button('打开本地项目',()=>document.getElementById('pick-project')?.click(),undefined,true);
    open.autofocus=true;
    open.append(uiIcon('folder-open'));
    const demo=button('体验演示',start,compact?undefined:'start-demo-entry');
    demo.setAttribute('aria-haspopup','dialog');demo.append(uiIcon('chevron-right'));
  }
  root.append(actions);
  if(project)return root;
  const viewer=document.createElement('dialog');viewer.className='guided-start-viewer';viewer.setAttribute('aria-label','功能图片');
  const header=document.createElement('header'),title=document.createElement('strong'),close=document.createElement('button');close.type='button';setActionButton(close,'close-view',{label:'关闭图片',text:''});close.onclick=()=>viewer.close();header.append(title,close);
  const zoom=document.createElement('nav'),scroll=document.createElement('div'),large=document.createElement('img');scroll.className='guided-start-image-scroll';scroll.tabIndex=0;scroll.setAttribute('aria-label','图片滚动区域');scroll.append(large);
  for(const [label,mode]of [['适应窗口','fit'],['原始尺寸','original']]){const control=document.createElement('button');control.type='button';control.textContent=label;control.onclick=()=>{viewer.dataset.size=mode;};zoom.append(control);}
  viewer.append(header,zoom,scroll);
  const features=document.createElement('div');features.className='guided-start-features';
  const items=[
    ['01-annotation-closeup.png','批注与选区讨论','原处批注与讨论，明确发送才交给 Agent。'],
    ['02-task-loop-closeup.png','任务闭环','后台交付报告与差异，由你接受或反馈修改。'],
    ['03-split-reading-closeup.png','分屏阅读','材料、对话与报告并排查看。'],
    ['04-detached-window-closeup.png','独立窗口','移到独立窗口或返回，编辑与会话保留。']
  ];
  const preview=document.createElement('div'),picture=document.createElement('button'),image=document.createElement('img');
  preview.className='guided-start-preview';features.setAttribute('role','group');features.setAttribute('aria-label','功能预览');
  picture.type='button';picture.className='guided-start-picture';picture.setAttribute('aria-haspopup','dialog');
  image.width=1536;image.height=1024;picture.append(image,uiIcon('maximize'));
  const icons=['sticky-note','list-tree','layout','floating'];
  let selected;
  for(const [index,[file,label,text]]of items.entries()){
    const item=document.createElement('button'),heading=document.createElement('strong'),description=document.createElement('span');
    item.type='button';item.setAttribute('aria-pressed','false');heading.textContent=label;description.textContent=text;
    item.append(uiIcon(icons[index]),heading,description);features.append(item);
    item.onclick=()=>{
      if(selected===item)return;
      selected?.setAttribute('aria-pressed','false');selected=item;item.setAttribute('aria-pressed','true');
      title.textContent=label;picture.setAttribute('aria-label','放大查看'+label+'图片');
      image.src=new URL('start-page/'+file,window.location.href).href;image.alt=label+'功能示意';
    };
    if(!selected)item.onclick();
  }
  picture.onclick=()=>{large.src=image.src;large.alt=image.alt;viewer.dataset.size='fit';viewer.showModal();scroll.scrollTo(0,0);};
  preview.append(features,picture);root.append(preview,viewer);return root;
}

// Only the shell welcome page owns this shortcut. project.recent already
// orders by lastOpenedAt; the rail's creation order is not a usage history.
export function mountStartResume(page,{scope,toast}){
  const open=page.querySelector('.guided-start-primary'),demo=page.querySelector('#start-demo-entry');
  let button=null,currentId=null,busy=false,opening=false;
  function removeEntry(){button?.remove();button=null;currentId=null;}
  function sync(){
    open.disabled=demo.disabled=busy||opening;
    if(!button)return;
    button.disabled=busy||opening;
    button.setAttribute('aria-busy',String(opening));
  }
  function setRecentProjects(projects,activateProject){
    const project=scope.role==='shell'&&!scope.projectId&&typeof activateProject==='function'&&Array.isArray(projects)&&projects.find(p=>
      p?.available===true&&p.lastOpenedAt!==''&&!p.removed&&!p.demo&&p.source!=='demo-fixture'&&
      typeof p.id==='string'&&p.id.trim()&&typeof p.name==='string'&&p.name.trim());
    if(!project){removeEntry();return;}
    const {id,name}=project;
    // Preserve keyboard focus on refresh, but never retarget a focused
    // button to a different project (even one with the same display name).
    if(id!==currentId||opening){
      removeEntry();currentId=id;
      button=document.createElement('button');button.type='button';button.dataset.startResume='';
      open.after(button);
    }
    const entry=button;
    const path=project.rootDisplay||'';
    const duplicate=path&&projects.some(p=>p&&p.id!==id&&p.name===name);
    entry.textContent='继续项目：'+name+(duplicate?' · '+path:'');
    entry.title=path;
    entry.onclick=async()=>{
      if(entry!==button||!entry.isConnected||busy||opening||scope.projectId||scope.role!=='shell')return;
      opening=true;sync();
      try{
        const result=await activateProject(id);
        // If the root disappeared after the snapshot, leave recovery to the
        // rail. Never retry a different project, or remove a newer shortcut.
        const code=result?.error?.code;
        if(entry===button&&code?.startsWith('PROJECT_')&&code!=='PROJECT_SWITCH_SUPERSEDED')removeEntry();
      }catch(error){
        if(entry===button&&entry.isConnected){removeEntry();toast(error.message);}
      }finally{opening=false;sync();}
    };
    sync();
  }
  return {setRecentProjects,setBusy(value){busy=value;sync();}};
}

function mountDemoLibrary(start,onError){
  const dialog=document.getElementById('demo-library');
  const icons={learn:'book-open',workspace:'panel-top',markdown:'square-pen',annotation:'sticky-note',drawing:'pencil',review:'list-tree',split:'layout',window:'floating',materials:'folder-open',settings:'settings'};
  const goals={
    workspace:'找文件、对话和待办',markdown:'对照预览，补写并保存',annotation:'从本地备注到追问',
    drawing:'框选并标记图片区域',review:'从提交任务到审核第二版',split:'并排看笔记与对话',
    window:'将笔记移出再移回',materials:'翻看 PDF、文稿与幻灯片',settings:'查看连接与默认模型',
  };
  const close=dialog.querySelector('[data-close-library]');
  setActionButton(close,'close-view',{label:'关闭体验演示',text:''});close.onclick=()=>dialog.close();
  for(const chapter of demoChapters){
    const full=chapter.id==='learn',button=document.createElement('button'),label=document.createElement('strong'),count=document.createElement('span');
    button.type='button';button.dataset.demoChapter=chapter.id;
    label.textContent=full?'完整导览':chapter.title;count.textContent=chapter.steps.length+' 步';
    button.append(uiIcon(icons[chapter.id]),label,count);
    if(full)button.append(uiIcon('chevron-right'));
    else{const goal=document.createElement('small');goal.textContent=goals[chapter.id];button.append(goal);}
    button.onclick=()=>{dialog.close();void start(chapter.id).catch(error=>onError(error.message));};
    dialog.querySelector(full?'.demo-full':'.demo-topics').append(button);
  }
  for(const button of dialog.querySelectorAll('[data-agent-lesson]'))button.prepend(uiIcon(button.dataset.agentLesson==='admin'?'message-square':'plug-zap'));
  return dialog;
}

export function mountGuidedDemo({invoke,subscribe,openProject,openFile,captureReturn,restoreReturn,onExit=async()=>{},getProjectId,onError=()=>{}}){
  const library=mountDemoLibrary(start,onError);
  let flow,executedSteps=new Set();
  let session=null,busy=false,flight=null,token=0,returnState=null,disposed=false,transitionQueue=Promise.resolve(),failureMessage='',stopBeforeStep=null,creating=false,exiting=false,cleanupReceipt=null,captionOverride='',publishedUi='',lastSemantic='',demoSettingsOpen=false,demoSettingsSeenOpen=false;
  const runAction=createDemoActions({invoke}),controls=[],actions=new Map();
  const add=(id,label,run,primary=false)=>{const control={id,label,disabled:false,primary};controls.push(control);actions.set(id,run);return control;};
  const play=add('play','继续',async intent=>{
    if(intent==='pause'){if(session.status==='playing')await transition('pause');return;}
    if(intent!=='play')throw Error('未知播放操作');
    if(getProjectId()!==session.projectId)await openProject(session.projectId);
    stopBeforeStep=null;await transition('play');
  },true);
  async function pauseForNavigation(){if(!session||flight)throw Error('当前操作正在收尾，请稍候');if(session.status!=='removed'){if(getProjectId()!==session.projectId)await openProject(session.projectId);await transition('pause');}}
  // One atomic seek: the authoritative playback status lives in the main
  // session, so the jump commits with (not before) the user's resume intent.
  // Reading a mirrored status here and replaying pause/play as two commands
  // was the pause-after-seek race.
  async function seekTo(index,resume=false){
    if(exiting||creating||!session)return;
    if(!Number.isSafeInteger(index)||index<0||index>=flow.steps.length)throw Error('演示位置无效');
    if(demoSettingsOpen)closeTourSettings();
    hideHint();stopBeforeStep=null;captionOverride='';failureMessage='';
    await transition('seek',{chapterId:flow.id,stepIndex:index,...(resume?{resume:true}:{})});
    const step=flow.steps[index];
    // A seek never publishes the target step's explanation: only the neutral
    // preparation state. The explanation waits for that step's own receipt.
    if(session&&session.stepIndex===index&&step&&session.status!=='removed')prepareHint(step);
  }
  async function exitDemo(){
    if(exiting||!session)return;
    const owner=session;exiting=true;hideHint();demoSettingsOpen=false;demoSettingsSeenOpen=false;window.dispatchEvent(new Event('nozeli-demo-settings-close'));paint();
    try{
      if(!['stopped','removed'].includes(owner.status))await transition('stop',{},true);
      await restoreReturn(returnState);
      unwrapDemo(await invoke('demo.exit',demoIdentity(owner)));
      await onExit(owner.projectId);
      if(session?.id===owner.id){token++;session=null;stopBeforeStep=null;paint();}
    }finally{exiting=false;paint();}
  }
  const end=add('stop','结束演示',exitDemo,true);
  function fail(error){failureMessage=error.message;onError(error.message);void transition('pause').catch(()=>{});paint();}
  let demoTransition=false;
  function paint(){
    if(disposed)return;
    // Preparing the fixture and restoring home both extend beyond project.open.
    if(demoTransition!==(creating||exiting)){
      demoTransition=creating||exiting;
      window.dispatchEvent(new CustomEvent('nozeli-demo-transition',{detail:{active:demoTransition}}));
    }
    if(currentHint&&currentHint.stepIndex===session?.stepIndex)publishHint();
    let model=null;
    if(session){
      const step=flow.steps[session.stepIndex||0];
      const settling=flight&&session.status!=='playing';
      play.label=exiting?'退出中':creating?'准备中':settling?'收尾中':session.status==='playing'?'暂停':'继续';
      play.disabled=creating||exiting||['finished','removed'].includes(session.status)||Boolean(flight&&session.status!=='playing');
      end.disabled=creating||exiting;
      const terminal=['finished','stopped','removed'].includes(session.status);
      const cleanup=terminal&&(cleanupReceipt?.trashed?'已移至回收站。':cleanupReceipt?.removed?'已移除入口，文件保留。':cleanupReceipt?.complete&&cleanupReceipt.action==='clean-local'?'本机视图已重置，原文件保留。':'');
      const caption=exiting?'正在退出演示，保留示例与编辑…':creating?'正在准备独立示例副本…':flight&&session.status!=='playing'?'当前操作正在收尾；不会继续下一步。':cleanup||(terminal?'演示已结束，示例文件保留。':failureMessage?'演示已暂停：'+failureMessage:session.error?.message?'演示已暂停：'+session.error.message:captionOverride||step?.caption||'本章已完成。');
      const notice=creating||exiting||settling||failureMessage||session.error||captionOverride?caption:
        session.status==='paused'&&session.reason?'操作已暂停演示，点「继续」恢复。':'';
      // The settings dialog the tour itself opens must not hide the playback
      // controls: pause/end stay reachable while the visitor reads the
      // sections. The flag survives paints before showModal() lands and only
      // clears after the dialog has actually been seen open and then closed.
      if(demoSettingsOpen){const settingsOpen=document.getElementById('settings-dialog')?.open;if(settingsOpen)demoSettingsSeenOpen=true;else if(demoSettingsSeenOpen)demoSettingsOpen=false;}
      const modal=[...document.querySelectorAll('dialog[open],[aria-modal="true"]:not([hidden]),.nozeli-context-menu:not([hidden])')].some(node=>(node.id==='settings-dialog'&&demoSettingsOpen?false:node.getClientRects().length&&getComputedStyle(node).visibility!=='hidden'));
      // The controls title is the step explanation, so it follows the same
      // rule as the big hint: neutral until this step's action receipt has
      // landed (reading phase), never the upcoming step's promise.
      const earned=currentHint?.phase==='reading'&&currentHint.stepIndex===(session.stepIndex||0);
      model={visible:!modal,projectId:session.projectId,sessionId:session.id,epoch:session.epoch,status:session.status,chapterId:session.chapterId,section:flow.id==='learn'?step?.section:flow.title,stepIndex:session.stepIndex||0,stepTotal:flow.steps.length,title:earned?currentHint.title:flow.title,caption,notice,progress:`${Math.min((session.stepIndex||0)+1,flow.steps.length)} / ${flow.steps.length}`,seekable:flow.steps.length>1&&!creating&&!exiting&&!flight,buttons:controls.map(control=>({...control})),theme:document.documentElement.dataset.theme,palette:document.documentElement.dataset.palette};
    }
    const key=JSON.stringify(model);if(key===publishedUi)return;publishedUi=key;
    void invoke('workspace.demoControls.update',{model}).then(result=>{if(!result.ok){onError(result.error.message);if(session?.status==='playing')void transition('pause').catch(onError);}}).catch(onError);
  }
  function accept(value){
    const next=value?.session??value;
    if(!next?.projectId)return;
    if(session&&next.id===session.id&&Number(next.epoch)<Number(session.epoch))return;
    const chapter=demoChapters.find(item=>item.id===next.chapterId);
    if(!chapter)throw Error('找不到演示内容：'+next.chapterId);
    const newSession=next.id!==session?.id;
    const changed=newSession||next.epoch!==session.epoch||next.status!==session.status||chapter!==flow||next.stepIndex!==session.stepIndex;
    if(newSession){executedSteps.clear();failureMessage='';stopBeforeStep=null;lastSemantic='';cleanupReceipt=null;}
    if(Object.hasOwn(value,'cleanup'))cleanupReceipt=value.cleanup;
    flow=chapter;session=next;
    if(changed)token++;
    paint();if(session.status==='playing')void pump();
  }
  function transition(action,extra={},urgent=false){token++;captionOverride='';if(action==='play')failureMessage='';const owner=session&&{id:session.id,projectId:session.projectId};const task=(urgent?Promise.resolve():transitionQueue).then(async()=>{if(!session||session.id!==owner?.id||session.projectId!==owner.projectId)return;if(action==='play'){paint();unwrapDemo(await invoke('workspace.demoControls.readyForPlay',{sessionId:session.id}));}const value=unwrapDemo(await invoke('demo.transition',{...demoIdentity(session),action,...extra}));if(session.id===owner.id&&session.projectId===owner.projectId)accept(value);return value;});transitionQueue=task.catch(()=>{});return task;}

  // One big hint per step on its own always-on-top native view; never covered
  // by document surfaces. The explanation FOLLOWS the content: a neutral
  // preparation state while the real action runs, the step's explanation only
  // after that action's receipt (and a visible content surface), held for a
  // readable, skippable duration. Stays on screen while paused.
  let currentHint=null,hintRevision=0;
  // Hint identity carries the hint generation (bumped on every hide/seek):
  // a stale skip for a previous visit of the same step must not skip the
  // fresh countdown of a re-entered step. Preparation and reading carry
  // distinct keys so the reading card re-announces itself.
  const hintKey=(id,step,revision,phase)=>id+':'+step.id+':'+revision+':'+phase;
  const hintView=hint=>void invoke('workspace.demoHint.update',{hint}).then(result=>{if(!result.ok)onError(result.error.message);}).catch(error=>onError(error.message));
  function hideHint(){hintRevision++;currentHint=null;for(const node of document.querySelectorAll('[data-demo-guide-target]'))delete node.dataset.demoGuideTarget;hintView(null);}
  function publishHint(){if(currentHint)hintView({...currentHint,paused:session?.status==='paused',theme:document.documentElement.dataset.theme,palette:document.documentElement.dataset.palette});}
  const HINT_READ_MS=6000,PREP_DETAIL='操作完成后会自动显示说明。';
  // Neutral preparation state: names the action in progress, never the
  // explanation, so no label can lead or cover content that is not there yet.
  function prepareHint(step){
    if(disposed||!session||!step)return;
    for(const node of document.querySelectorAll('[data-demo-guide-target]'))delete node.dataset.demoGuideTarget;
    const durationMs=step.readMs||HINT_READ_MS;currentHint={key:hintKey(session.id,step,hintRevision,'go'),section:flow.id==='learn'?step.section:flow.title,title:(session.status==='playing'?'正在演示：':'待演示：')+(step.caption||flow.title),detail:PREP_DETAIL,visible:true,stepIndex:session.stepIndex||0,stepTotal:flow.steps.length,phase:'acting',durationMs,remainingMs:durationMs};
    publishHint();
  }
  // The step explanation, published only after its action receipt: readable
  // for a bounded duration, skippable via the hint card's dismiss, frozen
  // while paused, abandoned on seek/exit. Playback advances only after it.
  async function readingPhase(step,settingsPage){
    if(disposed||!session||!step.hintTitle)return true;
    const id=session.id,index=session.stepIndex,revision=hintRevision;
    const durationMs=step.readMs||HINT_READ_MS;
    const targetLabel=settingsPage?document.getElementById(settingsPage).getAttribute('aria-label'):mapAreas[step.semantic]?.label;
    const endsDemo=index===flow.steps.length-1&&settingsPage!=='settings-provider';
    currentHint={key:hintKey(id,step,revision,settingsPage||'read'),section:flow.id==='learn'?step.section:flow.title,title:step.hintTitle,detail:step.hintDetail,...(targetLabel?{targetLabel}:{}),...(mapAreas[step.semantic]?{region:step.semantic.slice('ui.map-'.length)}:{}),visible:true,stepIndex:index,stepTotal:flow.steps.length,endsDemo,phase:'reading',durationMs,remainingMs:durationMs};
    paint();
    let presentedEpoch=session.epoch;
    let last=performance.now(),published=0;
    while(!disposed&&!exiting&&session?.id===id&&session.stepIndex===index&&hintRevision===revision){
      if(settingsPage&&session.status==='playing'&&presentedEpoch!==session.epoch){
        presentSettings(settingsPage);presentedEpoch=session.epoch;
      }
      const now=performance.now();
      if(session.status==='playing')currentHint.remainingMs=Math.max(0,currentHint.remainingMs-(now-last));
      else if(session.status!=='paused')return false;
      last=now;
      if(now-published>=150){publishHint();published=now;}
      if(currentHint.remainingMs===0&&session.status==='playing')return true;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    return false;
  }

  // Steps that carry a relPath act on a real file surface: open/activate that
  // file first (the same path a user takes), then wait bounded for the driver.
  // For 'open' this IS the step; for content actions (edit/annotation/diff…)
  // it is only the activation prelude — the action itself runs once, visibly.
  async function openStep(original,step){
    if(step.relPath)await openFile(step.relPath);
    for(let attempt=0;attempt<8;attempt++){
      if(session?.epoch!==original.epoch||session.status!=='playing'||getProjectId()!==original.projectId)throw Object.assign(Error('原演示动作已停止'),{code:'DEMO_ACTION_CANCELLED'});
      try{return await runAction(original,step);}
      catch(error){if(error.code!=='DEMO_SURFACE_NOT_READY')throw error;await new Promise(r=>setTimeout(r,700));}
    }
    throw Error('真实内容面未就绪：'+(step.relPath||'本章来源材料'));
  }
  // Frontdesk and background-notice steps must be SEEN in the conversation:
  // open/activate the real conversation view through the same workspace
  // control a user triggers, wait until its surface is visible, and only then
  // run the action (whose receipt requires the message text on screen).
  async function conversationStep(original,step){
    const opened=await invoke('workspace.control',{type:'conversation-action',projectId:original.projectId,action:'open'});
    if(!opened.ok)throw Object.assign(Error(opened.error?.message||'前台对话未能打开'),{code:opened.error?.code});
    const deadline=Date.now()+10000;
    while(Date.now()<deadline){
      if(session?.epoch!==original.epoch||session.status!=='playing'||getProjectId()!==original.projectId)throw Object.assign(Error('原演示动作已停止'),{code:'DEMO_ACTION_CANCELLED'});
      const snapshot=await invoke('workspace.snapshot',{projectId:original.projectId});
      const conversation=snapshot.ok?Object.values(snapshot.value.layout.views).find(view=>view.kind==='conversation'):null;
      const windows=conversation?await invoke('workspace.windows.list',{projectId:original.projectId}):null;
      if(conversation&&windows?.ok&&windows.value.some(window=>window.surfaces.some(surface=>surface.viewId===conversation.id&&surface.visible))){
        if(step.semantic==='ui.map-conversation')return;
        for(let attempt=0;attempt<8;attempt++){
          if(session?.epoch!==original.epoch||session.status!=='playing'||getProjectId()!==original.projectId)throw Object.assign(Error('原演示动作已停止'),{code:'DEMO_ACTION_CANCELLED'});
          try{return await runAction(original,step);}
          catch(error){if(error.code!=='DEMO_SURFACE_NOT_READY')throw error;await new Promise(r=>setTimeout(r,700));}
        }
        throw Error('真实对话内容面未就绪');
      }
      await new Promise(r=>setTimeout(r,150));
    }
    throw Error('真实对话内容面未就绪');
  }
  const mapAreas={
    'ui.map-project':{selector:'.rail',label:'项目栏'},
    'ui.map-files':{selector:'#files',label:'项目文件'},
    'ui.map-workspace':{selector:'#workspace-groups',label:'中央工作区'},
    'ui.map-conversation':{selector:'#workspace-open-conversation',label:'项目栏 → 对话'},
    'ui.map-todos':{selector:'#side',label:'工作与待办'},
  };
  function presentSettings(page){
    demoSettingsOpen=true;demoSettingsSeenOpen=false;
    window.dispatchEvent(new CustomEvent('nozeli-open-settings',{detail:page}));
    const section=document.getElementById(page);
    if(!document.getElementById('settings-dialog').open||!section.inert||!section.getClientRects().length)throw Error('未能显示只读设置页面');
    paint();
  }
  function closeTourSettings(){
    window.dispatchEvent(new Event('nozeli-demo-settings-close'));
    demoSettingsOpen=false;demoSettingsSeenOpen=false;
  }
  async function readSettings(step){
    // Two visible pages, one seek position. Each page has its own pause and skip key.
    const provider={...step,hintTitle:'在哪里添加连接？',hintDetail:'在「AI 连接与模型」中添加连接或登录账号。这里仅供查看，不会发起登录。',readMs:7000};
    if(!await readingPhase(provider,'settings-provider'))return false;
    presentSettings('settings-models');
    if(!await readingPhase(step,'settings-models'))return false;
    closeTourSettings();return true;
  }
  async function clientStep(original,step){
    const area=mapAreas[step.semantic];
    if(area){
      const part=step.semantic.slice('ui.map-'.length);
      if(part==='files'&&document.getElementById('file-toggle').getAttribute('aria-expanded')!=='true')document.getElementById('file-toggle').click();
      if(part==='todos')document.dispatchEvent(new CustomEvent('nozeli-reveal-work-sidebar'));
      if(part==='conversation')await conversationStep(original,step);
      const deadline=Date.now()+8000;
      while(true){
        if(session?.epoch!==original.epoch||session.status!=='playing'||getProjectId()!==original.projectId)throw Error('演示已中断');
        const node=document.querySelector(area.selector),rect=node?.getBoundingClientRect();
        if(rect?.width&&rect.height&&rect.bottom>0&&rect.right>0&&rect.top<innerHeight&&rect.left<innerWidth&&getComputedStyle(node).visibility==='visible'){
          node.dataset.demoGuideTarget=part;break;
        }
        if(Date.now()>deadline)throw Error('未能显示'+area.label);
        await new Promise(r=>setTimeout(r,80));
      }
      return {ok:true,client:true,region:part};
    }
    if(step.semantic==='ui.settings'){
      presentSettings('settings-provider');
      return {ok:true,client:true};
    }
    if(step.semantic==='ui.finish')return {ok:true,client:true};
    return runAction(session,step);
  }
 function runStep(original,step){
  const conversationSemantics=new Set(['frontdesk-ask','task-submit']);
  return conversationSemantics.has(step.semantic)?conversationStep(original,step):step.relPath?openStep(original,step):clientStep(original,step);
 }
  // A receipt says the action ran; it does not prove the visitor can see the
  // result (main activates views lazily and only gates on readiness). Poll
  // the real native surface list until this step's source is actually
  // visible before any explanation is published — a state observation, not
  // a timed wait, and never inside the main project serial.
  async function confirmContentPresent(original,step){
    if(!step.relPath)return;
    const deadline=Date.now()+15000;
    while(Date.now()<deadline){
      if(session?.epoch!==original.epoch||session.status!=='playing'||getProjectId()!==original.projectId)throw Object.assign(Error('原演示动作已停止'),{code:'DEMO_ACTION_CANCELLED'});
      const snapshot=await invoke('workspace.windows.list',{projectId:original.projectId});
      if(snapshot.ok&&snapshot.value.some(window=>window.visible&&window.surfaces.some(surface=>surface.relPath===step.relPath&&surface.visible)))return;
      await new Promise(resolve=>setTimeout(resolve,120));
    }
    throw Object.assign(Error('真实内容面尚未显示：'+step.relPath),{code:'DEMO_SURFACE_NOT_VISIBLE'});
  }
  async function pump(){
    if(busy||disposed||exiting||session?.status!=='playing')return;
    busy=true;
    let original=null,restartAfterFlight=false;
    try{
      while(session?.status==='playing'&&!disposed&&!exiting){
        if(getProjectId()!==session.projectId){await transition('pause');break;}
        original={...session};
        if(stopBeforeStep!==null&&original.stepIndex>=stopBeforeStep){stopBeforeStep=null;await transition('pause');break;}
        const step=flow.steps[original.stepIndex||0];
        if(!step){await transition('finish');break;}
        if(lastSemantic==='ui.settings'&&step.semantic!=='ui.settings'&&demoSettingsOpen)closeTourSettings();
        // A narrow drawer hides the next lesson's native content surface.
        const app=document.getElementById('app');
        if(app.classList.contains('drawer-files-open')&&step.semantic!=='ui.map-files')document.getElementById('file-toggle').click();
        if(app.classList.contains('drawer-side-open')&&step.semantic!=='ui.map-todos')document.getElementById('toggle-sidebar').click();
        lastSemantic=step.semantic;
        let generation=token;
        // Neutral preparation first: the explanation must never lead its content.
        prepareHint(step);
        if(session?.status!=='playing'||session.id!==original.id||session.stepIndex!==original.stepIndex||getProjectId()!==original.projectId){restartAfterFlight=session?.status==='playing';break;}
        original={...session};generation=token;
        if(executedSteps.has(step.id)&&!step.semantic.startsWith('ui.map-')&&!['open','report','report-revised','diff','ui.settings','ui.finish'].includes(step.semantic)){
          // Already demonstrated once with its content-aligned explanation:
          // no second edit, and no label replayed over whatever is on screen
          // now — the caption alone records the skip.
          captionOverride='此步已演示过，未重复执行。';paint();
          await transition('advance',{stepIndex:original.stepIndex+1,stepId:step.id});
          if(session?.status==='playing')await new Promise(resolve=>setTimeout(resolve,400));
          continue;
        }
        flight=runStep(original,step);
        paint();
        const receipt=await flight;
        flight=null;
        if(token!==generation||session?.epoch!==original.epoch||session?.status!=='playing'||getProjectId()!==original.projectId){
          const reason=session?.status==='paused'?session.error:null;
          if(reason){
            // The flight was superseded and the session recorded a refusal.
            // Report it and stay put: never advance a step or resume playback
            // on the host's behalf as if the interrupted action had succeeded.
            failureMessage=reason.message;
          }
          paint();
          restartAfterFlight=session?.status==='playing'&&getProjectId()===session.projectId;break;
        }
        if(receipt?.ok===false)throw Error(receipt.error?.message||'真实动作未完成');
        executedSteps.add(step.id);
        // Content-present gate before the label: the receipt alone does not
        // prove the surface is on screen; only then may reading start.
        await confirmContentPresent(original,step);
        // The explanation only now, readable and skippable; the step index
        // advances after it, so pause/resume/seek keep this visit's identity.
        const read=step.semantic==='ui.settings'?await readSettings(step):await readingPhase(step);
        if(!read){restartAfterFlight=session?.status==='playing';break;}
        await transition('advance',{stepIndex:original.stepIndex+1,stepId:step.id});
        if(session?.status==='playing')await new Promise(resolve=>setTimeout(resolve,150));
      }
    }catch(error){
      flight=null;
      if(original&&(session?.epoch!==original.epoch||session?.status!=='playing'||getProjectId()!==original.projectId)){
        paint();restartAfterFlight=session?.status==='playing'&&getProjectId()===session.projectId;
      }else fail(error);
    }finally{
      busy=false;
      if(session?.status==='finished'&&!exiting&&!disposed)void exitDemo();
      else if(restartAfterFlight&&!disposed)queueMicrotask(()=>void pump());
    }
  }
  async function start(chapterId='learn'){
    if(creating||exiting||flight)throw Error('当前示例操作尚在收尾，请稍候');
    creating=true;paint();
    try{
      const saved=await captureReturn();if(!session||saved?.projectId&&saved.projectId!==session.projectId)returnState=saved;
      if(session&&session.status!=='removed'&&getProjectId()===session.projectId)await transition('stop');
      const created=unwrapDemo(await invoke('demo.create',{confirmed:true,chapterId}));
      accept(created);returnState={projectId:created.returnProjectId};
      await openProject(created.project.id);await transition('play');
    }finally{creating=false;paint();}
  }
  const inputs=['pointerdown','keydown','beforeinput','wheel'];
  const interrupt=event=>{
    if(!event.isTrusted||exiting||session?.status!=='playing')return;
    const owner=session;token++;
    void invoke('demo.interrupt',{...demoIdentity(owner),reason:event.type}).then(result=>{if(result.ok&&session?.id===owner.id)accept(result.value);}).catch(onError);
  };
  for(const name of inputs)window.addEventListener(name,interrupt,true);
  const off=subscribe('demo.changed',value=>{if(session&&(value?.session??value)?.id===session.id)accept(value);});
  const offHint=subscribe('workspace.control',event=>{
    if(event.type!=='demo-hint-dismiss'||event.key!==currentHint?.key)return;
    currentHint.remainingMs=0;publishHint();
  });
  const offControls=subscribe('workspace.control',event=>{
    if(event.type!=='demo-controls-action'||exiting||!session||event.sessionId!==session.id)return;
    const safe=event.controlId==='stop'||event.controlId==='seek'||event.controlId==='play'&&event.intent==='pause';
    if(event.epoch!==session.epoch&&!safe)return;
    if(event.controlId==='seek'){void seekTo(event.stepIndex,event.resume===true).catch(fail);return;}
    const run=actions.get(event.controlId),control=controls.find(control=>control.id===event.controlId);
    if(!run||control?.disabled&&!safe)return;
    void Promise.resolve(run(event.intent)).catch(fail);
  });
  const visibilityObserver=new MutationObserver(()=>paint());visibilityObserver.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open','hidden','aria-modal']});
  document.addEventListener('appearance:change',paint);
  return {start,openLibrary(){library.showModal();library.scrollTop=0;},
    async bindProject(projectId){
      if(session&&session.projectId!==projectId){token++;const previous=unwrapDemo(await invoke('demo.state',{projectId:session.projectId}));if(previous.demo)accept(previous);}
      const state=unwrapDemo(await invoke('demo.state',{projectId}));
      if(state.demo&&!['stopped','removed'].includes(state.session.status)){returnState={projectId:state.returnProjectId};accept(state);}
    },
    dispose(){
      disposed=true;token++;library.remove();hideHint();off?.();offHint?.();offControls?.();visibilityObserver.disconnect();document.removeEventListener('appearance:change',paint);
      void invoke('workspace.demoControls.update',{model:null});void invoke('workspace.demoHint.update',{hint:null});
      for(const name of inputs)window.removeEventListener(name,interrupt,true);
    }
  };
}
