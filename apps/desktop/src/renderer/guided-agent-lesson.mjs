// Offline elective lesson: management assistant conversation + skill migration.
//
// API (wired by app.mjs): mountGuidedAgentLesson() -> {open(opener)}
//   Appends the singleton <dialog id="guided-agent-lesson"> to document.body.
//   The library opens an automatic walkthrough with a separate practice
//   action. Help opens the combined exercise. Closing restores launcher focus.
//
// Black-box contract (stable selectors for tests):
//   [data-agent-lesson-action="admin-send" | "migration" | "use-send" | "close" | "restart"]
//   textarea [data-agent-lesson-input="admin"], textarea [data-agent-lesson-input="use"]
//   select [data-agent-lesson-skill] (enabled skills only, placeholder value "")
//   Offline banner: [data-agent-lesson-offline]
//   Stage 2 reuses the real store-imports UI inside the dialog:
//   [data-import-action="sources"|"scan"|"analyze"|"install"|"enable"|"disable"],
//   checkboxes [data-import-source] / [data-import-analysis-candidate] /
//   [data-import-candidate] / [data-import-role].
//
// The standalone migration opens directly on Discover. In the combined
// lesson the management reply unlocks the transition to that same panel.
// Everything runs on an in-memory store: no IPC, no profile access, no models.
import './guided-agent-lesson.css';
import {bindComposerKeys,composerShortcutHint} from './conversation-composer-keys.mjs';
import {mountStoreImports} from './store-imports.mjs';
import {mountLessonPlayback} from './guided-agent-playback.mjs';

const roleNames={frontdesk:'前台',orchestrator:'主控',worker:'Worker'};
const lessonProjectId='guided-agent-lesson-project';
const skillRoles={frontdesk:'前台',orchestrator:'后台任务 · 主控',worker:'原 Worker'};
const configPrompt='请查看当前 Nozeli 的全局配置和模型状态，说明已配置内容与需要我处理的事项；只读，不修改。';
const adminReply='示例配置：全局助手和前台已指定默认模型，主控沿用原生默认模型。可在「默认模型」中核对。变更提案需要你确认后才会保存。';
const useReply='试验组平均用时比对照组短 2 分钟（示例材料：8 分钟与 10 分钟）。材料未说明样本量，无法判断差异是否显著。';

// Fixed in-memory catalog behind the injected store invoke. The compatible
// skill lives in the first source; the second source only yields a blocked
// candidate, so selection itself is part of the exercise.
function createLessonStore(){
  const catalog={
    'lesson-drafts':[{id:'lesson-candidate-reading',name:'示例文献速读',sourceId:'lesson-drafts',compatibility:'compatible',resources:[{kind:'file',count:3},{kind:'directory',count:1}],skillId:'lesson-skill-reading',version:'1.0.0',digest:'lesson-offline-reading',description:'概括材料并标注依据',analysis:'模拟分析：仅含文本指导',preview:'# 示例文献速读\n\n1. 先用一句话概括材料。\n2. 列出至多三个关键点，并标注依据位置。\n3. 不确定的内容明确标注，不编造。'}],
    'lesson-archive':[{id:'lesson-candidate-legacy',name:'示例旧脚本包',sourceId:'lesson-archive',compatibility:'blocked',reason:'缺少 SKILL.md，宿主验证不通过',resources:[{kind:'file',count:7}]}]
  };
  const scans=new Map(),proposals=new Map(),entries=new Map();
  let scanSeq=0,proposalSeq=0;
  const snapshot=()=>[...entries.values()].map(entry=>({...entry,roles:entry.roles.map(role=>({...role}))}));
  function handle(channel,params={}){
    if(channel==='store.imports.sources')return [{id:'lesson-drafts',name:'示例来源 A · 文献速读',status:'skills-only'},{id:'lesson-archive',name:'示例来源 B · 旧脚本包',status:'unverified'}];
    if(channel==='store.imports.scan'){
      const ids=params.sourceIds;
      if(!Array.isArray(ids)||!ids.length)throw Error('请先勾选至少一个来源。');
      const candidates=[];
      for(const id of ids)for(const row of catalog[id]??[])candidates.push({
        id:row.id,name:row.name,sourceId:row.sourceId,compatibility:row.compatibility,reason:row.reason,resources:row.resources,
        ...(row.compatibility==='blocked'?{}:{originalPreview:row.preview})
      });
      const scanId='lesson-scan-'+ ++scanSeq;
      scans.set(scanId,{candidates});
      return {scanId,candidates};
    }
    if(channel==='store.imports.analyze'){
      const scan=scans.get(params.scanId);
      if(!scan)throw Error('扫描结果已失效，请重新扫描。');
      const ids=params.candidateIds;
      if(!Array.isArray(ids)||!ids.length)throw Error('请先勾选要分析的技能。');
      const rows=ids.map(id=>scan.candidates.find(row=>row.id===id));
      if(rows.some(row=>!row))throw Error('所选技能不在本次扫描结果中。');
      const proposalId='lesson-proposal-'+ ++proposalSeq;
      const proposal={proposalId,candidates:rows.map(row=>{const full=catalog[row.sourceId].find(entry=>entry.id===row.id);return {...row,skillId:full.skillId,version:full.version,digest:full.digest,description:full.description,analysis:full.analysis,preview:full.preview};})};
      proposals.set(proposalId,proposal);
      return proposal;
    }
    if(channel==='store.imports.install'){
      const proposal=proposals.get(params.proposalId);
      if(!proposal)throw Error('分析结果已失效，请重新分析。');
      const grants=params.grants;
      if(!Array.isArray(grants)||!grants.length)throw Error('请先授权要安装的技能与角色。');
      for(const grant of grants){
        const row=proposal.candidates.find(candidate=>candidate.id===grant.candidateId);
        if(!row||!row.skillId||!row.version||!row.digest)throw Error('存在不可安装的技能，请重新核对授权。');
        const roles=grant.roles;
        if(!Array.isArray(roles)||!roles.length||roles.some(role=>!(role in roleNames)))throw Error('每个技能至少需要授权一个有效角色。');
        const previous=new Map(entries.get(row.skillId)?.roles.map(role=>[role.id,role.enabled]));
        entries.set(row.skillId,{id:row.skillId,name:row.name,description:row.description,version:row.version,sourceId:row.sourceId,roles:roles.map(id=>({id,name:roleNames[id],enabled:previous.get(id)===true}))});
      }
      return {installed:grants.length};
    }
    if(channel==='store.imports.list')return snapshot();
    if(channel==='store.imports.enable'||channel==='store.imports.disable'){
      const entry=entries.get(params.id);
      if(!entry)throw Error('未找到该已安装技能。');
      const role=entry.roles.find(item=>item.id===params.role);
      if(!role)throw Error('该角色未被授权，无法更改启用状态。');
      role.enabled=channel==='store.imports.enable';
      return snapshot();
    }
    throw Error('离线教学不提供「'+channel+'」样例。');
  }
  return {
    async invoke(channel,params={}){try{return {ok:true,value:handle(channel,params)};}catch(error){return {ok:false,error:{message:error?.message||String(error)}};}},
    reset(){scans.clear();proposals.clear();entries.clear();scanSeq=proposalSeq=0;},
    snapshot
  };
}

let mounted=null;
export function mountGuidedAgentLesson(){
  if(mounted)return mounted;
  const el=(tag,text,attrs={})=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);return node;};
  const dialog=el('dialog',null,{id:'guided-agent-lesson','aria-labelledby':'guided-agent-lesson-title'});
  const heading=el('header',null,{class:'lesson-heading'});
  const title=el('h2',null,{id:'guided-agent-lesson-title'});
  heading.append(title);
  const close=el('button',null,{type:'button','data-agent-lesson-action':'close'});
  heading.append(close);
  const offline=el('p',null,{class:'lesson-offline',role:'note','data-agent-lesson-offline':''});
  dialog.append(heading,offline);

  // Like the global assistant's quick action, 查看配置 writes an editable
  // draft. The practice never opens settings or reads the real configuration.
  const stage1=el('section',null,{class:'lesson-stage','aria-labelledby':'lesson-admin-title'});
  const adminTitle=el('h3','nozeli 全局助手',{id:'lesson-admin-title'});
  const adminHint=el('p','管理助手使用独立会话，不读取当前项目材料。',{class:'lesson-hint'});
  const adminTranscript=el('div',null,{class:'lesson-transcript',role:'log','aria-live':'polite','aria-label':'全局助手练习记录'});
  const adminComposer=el('div',null,{class:'lesson-composer'});
  const quick=el('div',null,{class:'lesson-row'});
  const config=el('button','查看配置',{type:'button','data-agent-lesson-action':'config'});
  quick.append(config,el('span','填入示例草稿，也可以自己写。',{class:'lesson-hint'}));
  const adminInput=el('textarea',null,{class:'lesson-input','data-agent-lesson-input':'admin',rows:'2','aria-label':'全局助手草稿',placeholder:'例如：请查看全局配置和模型状态。'});
  const adminSend=el('button','发送给全局助手',{type:'button','data-agent-lesson-action':'admin-send'});
  const adminActions=el('div',null,{class:'lesson-row'});
  adminActions.append(el('span',composerShortcutHint(false),{class:'lesson-hint'}),adminSend);
  adminComposer.append(quick,adminInput,adminActions);
  const migration=el('button','继续练习技能移植',{type:'button','data-agent-lesson-action':'migration'});
  stage1.append(adminTitle,adminHint,adminTranscript,adminComposer,migration);

  // Stage 2: skill migration through the real store-imports UI.
  const stage2=el('section',null,{class:'lesson-stage','aria-labelledby':'lesson-migration-title'});
  const migrationTitle=el('h3',null,{id:'lesson-migration-title'});
  const migrationStatus=el('p',null,{class:'lesson-hint',role:'status'});
  const storeHost=el('div',null,{class:'store-import-panel',hidden:''});
  stage2.append(migrationTitle,migrationStatus,storeHost);

  // Stage 3: first use of an enabled skill in a project conversation.
  const stage3=el('section',null,{class:'lesson-stage','aria-labelledby':'lesson-use-title'});
  const useTitle=el('h3','试用技能',{id:'lesson-use-title'});
  const material=el('p','示例材料：试验组平均用时 8 分钟，对照组 10 分钟。',{class:'lesson-material'});
  const useComposer=el('div',null,{class:'lesson-composer'});
  const skillLabel=el('label','本次发送使用的技能',{for:'lesson-use-skill'});
  const skillSelect=el('select',null,{id:'lesson-use-skill',class:'lesson-select','data-agent-lesson-skill':'','aria-describedby':'lesson-use-hint'});
  const usePlaceholderOption=el('option','不使用',{value:''});
  const useHint=el('p',null,{id:'lesson-use-hint',class:'lesson-hint',role:'status'});
  const useInput=el('textarea',null,{class:'lesson-input','data-agent-lesson-input':'use',rows:'2','aria-label':'试用技能草稿','aria-describedby':'lesson-use-shortcut',placeholder:'例如：请用一句话概括示例材料。'});
  const useSend=el('button',null,{type:'button','data-agent-lesson-action':'use-send'});
  const useActions=el('div',null,{class:'lesson-row'});
  const useShortcut=el('span',null,{id:'lesson-use-shortcut',class:'lesson-hint'});
  useActions.append(useShortcut,useSend);
  useComposer.append(skillLabel,skillSelect,useHint,useInput,useActions);
  const useTranscript=el('div',null,{class:'lesson-transcript',role:'log','aria-live':'polite','aria-label':'技能试用记录'});
  stage3.append(useTitle,material,useComposer,useTranscript);

  const footer=el('footer',null,{class:'lesson-footer'});
  const restart=el('button','重新开始',{type:'button','data-agent-lesson-action':'restart'});
  const progress=el('p','',{class:'lesson-progress',role:'status'});
  footer.append(progress,restart);
  const body=el('div',null,{class:'lesson-body'});
  body.append(stage1,stage2,stage3);
  dialog.append(body,footer);
  document.body.append(dialog);

  const store=createLessonStore();
  let projectScope=false,adminDone=false,migrationStarted=false,useDone=false,openerElement=null;
  let mode;
  const playback=mountLessonPlayback({dialog,body,el,reset,practice:()=>{
    footer.hidden=false;
    title.textContent=lessonName()+' · 离线练习';
    reset();focusStep();
  }});
  const lessonName=()=>mode==='admin'?'管理助手':mode==='migration'?'技能移植':'管理助手与技能移植';
  function appendMessage(container,speaker,text){
    const article=el('article',null,{class:'lesson-message'});
    article.append(el('strong',speaker),el('div',text,{class:'lesson-message-body'}));
    container.append(article);
    container.scrollTop=container.scrollHeight;
  }

  // No real assistant handoff, subscription, search field or project. Use
  // project scope only in the library, so a grant can never imply enablement.
  const imports=mountStoreImports(storeHost,{
    invoke:store.invoke,
    getProjectId:()=>projectScope?lessonProjectId:null,
    search:el('input')
  });
  const inStore=selector=>storeHost.querySelector(selector);
  const storeAction=key=>inStore(`[data-import-action="${key}"]`);
  function setSkills(entries){
    const previous=skillSelect.value;
    skillSelect.replaceChildren(usePlaceholderOption);
    for(const entry of entries)for(const role of entry.roles)if(role.enabled){
      const option=el('option',`${skillRoles[role.id]}技能 · ${entry.name} · ${entry.version}`,{value:entry.id+'::'+role.id,'data-role':role.id});
      skillSelect.append(option);
    }
    skillSelect.value=previous;
    if(skillSelect.selectedIndex<0)skillSelect.value='';
  }
  // The shared panel replaces its direct children on each transition. Wait
  // for its settled fieldset before moving focus or switching to 已安装.
  // Only annotate this lesson's copy; never change the public store.
  new MutationObserver(()=>{
    const panel=inStore('.store-imports');
    if(!panel)return;
    const notice=inStore(':scope > [role="status"]');
    if(notice)notice.hidden=true;
    if(panel.disabled)return;
    if(!projectScope)panel.querySelector(':scope > legend').textContent='模拟从本机导入技能';
    const entries=store.snapshot();
    if(entries.length&&!projectScope){
      projectScope=true;
      imports.setMode('library');
      return;
    }
    if(projectScope){
      setSkills(entries);
      render();
      migrationStatus.textContent=stage3.hidden?'模拟安装完成。请为已授权的角色点击「在本项目启用」。':'仅在示例项目中启用。选好角色后，在下方试用。';
    }else if(storeAction('install')){
      const review=storeAction('reselect').closest('fieldset');
      review.querySelector(':scope > p').textContent='模拟分析完成，未向模型发送数据。';
      const [original,proposed]=review.querySelectorAll('details > summary');
      original.textContent='查看模拟分析的 SKILL.md 正文';
      proposed.textContent='查看模拟安装的完整文本';
      progress.textContent='授权角色';
      migrationStatus.textContent='核对正文，勾选「安装此技能」后会显示可授权的角色。先选「前台」，再模拟安装。';
    }else if(storeAction('analyze')){
      const disclosure=storeAction('analyze').closest('fieldset').querySelector(':scope > p');
      disclosure.prepend('实际导入时：');
      progress.textContent='选择技能';
      migrationStatus.textContent=inStore('[data-import-analysis-candidate]:enabled')
        ?'勾选「示例文献速读」并模拟分析。实际使用时，在全局助手中查看进度，再点「返回资源商店」。'
        :'没有可分析的技能。点「修改来源」，勾选示例来源 A 后重新扫描。';
    }else{
      progress.textContent='选择来源';
      migrationStatus.textContent=storeAction('sources')?'点「发现本地技能来源」查看示例来源，不会扫描本机。':'勾选「示例来源 A · 文献速读」，再扫描所选来源。';
    }
    for(const control of panel.querySelectorAll('[data-import-action]')){
      if(['sources','scan','analyze','install','enable','disable'].includes(control.dataset.importAction))control.textContent+='（模拟）';
    }
    if(dialog.open&&!playback.active()&&!storeHost.contains(document.activeElement))focusStep();
  }).observe(storeHost,{childList:true});

  const selectedRole=()=>skillSelect.selectedOptions[0]?.dataset.role;
  function updateUse(){
    const role=selectedRole();
    const workerOnly=skillSelect.options.length===2&&skillSelect.options[1].dataset.role==='worker';
    useHint.textContent=role==='worker'||workerOnly?'原 Worker 不在主对话的技能菜单中。这里仅展示该角色的离线样例。'
      :'项目对话 → 更多操作 → 本次发送使用的技能。选择仅用于这次发送。';
    useShortcut.textContent=!role?'请先选择已启用的技能。':role==='orchestrator'?'请点「提交任务」，Enter 不会提交后台任务。':role==='worker'?'不派发任务':composerShortcutHint(false);
    useSend.textContent=role==='orchestrator'?'提交任务（模拟）':role==='worker'?'查看 Worker 样例':'发送';
    updateSendButtons();
  }
  function updateSendButtons(){
    adminSend.disabled=stage1.hidden||adminDone||!adminInput.value.trim();
    useSend.disabled=stage3.hidden||useDone||!skillSelect.value||!useInput.value.trim();
  }
  function render(){
    stage1.hidden=migrationStarted;
    adminComposer.hidden=adminDone;
    migration.hidden=mode!==''||!adminDone;
    stage2.hidden=!migrationStarted||useDone;
    migrationTitle.textContent=projectScope?'资源商店 → 已安装 → 技能 · 示例项目':'资源商店 → 发现 → 技能';
    stage3.hidden=!useDone&&skillSelect.options.length===1;
    useComposer.hidden=useDone;
    updateUse();
    progress.textContent=useDone||(mode==='admin'&&adminDone)?'练习完成'
      :!migrationStarted?(adminDone?'管理对话完成':'管理对话')
      :!projectScope?'选择来源':stage3.hidden?'为项目启用':'试用技能';
  }
  function bindDraft(input,send){
    let composing=false;
    input.addEventListener('compositionstart',()=>{composing=true;});
    input.addEventListener('compositionend',()=>{composing=false;});
    input.addEventListener('input',updateSendButtons);
    bindComposerKeys(input,{isComposing:()=>composing,send});
  }
  bindDraft(adminInput,()=>adminSend.click());
  config.addEventListener('click',()=>{
    adminInput.value+=(adminInput.value?'\n\n':'')+configPrompt;
    updateSendButtons();
    adminInput.focus();
  });
  adminSend.addEventListener('click',()=>{
    if(adminSend.disabled)return;
    appendMessage(adminTranscript,'你',adminInput.value);
    appendMessage(adminTranscript,'全局助手（离线固定回复）',adminReply);
    adminInput.value='';
    adminDone=true;
    render();
    focusStep();
  });
  migration.addEventListener('click',()=>{
    if(migration.hidden||migrationStarted)return;
    migrationStarted=true;
    projectScope=false;
    imports.setMode('discover');
    render();
    focusStep();
  });
  skillSelect.addEventListener('change',updateUse);
  bindDraft(useInput,()=>{
    // Enter in the real project composer sends to the front desk. Never
    // teach it as a shortcut for submitting a background task.
    if(selectedRole()==='frontdesk')useSend.click();
  });
  useSend.addEventListener('click',()=>{
    if(useSend.disabled)return;
    const label=skillSelect.selectedOptions[0].textContent;
    appendMessage(useTranscript,'你',useInput.value);
    appendMessage(useTranscript,label+'（离线样例输出）',useReply);
    skillSelect.value='';
    useInput.value='';
    useDone=true;
    render();
    if(!playback.active())restart.focus();
  });
  close.addEventListener('click',()=>dialog.close());
  function reset(){
    store.reset();
    projectScope=adminDone=useDone=false;
    migrationStarted=mode==='migration';
    imports.setMode(migrationStarted?'discover':'',true);
    migrationStatus.textContent='';
    setSkills([]);
    adminInput.value='';
    useInput.value='';
    adminTranscript.replaceChildren();
    useTranscript.replaceChildren();
    render();
    body.scrollTop=0;
    dialog.scrollTop=0;
  }
  function focusStep(){
    if(playback.active())return;
    if(!stage1.hidden&&!adminDone)return adminInput.focus();
    if(mode==='admin'||useDone)return restart.focus();
    if(!migrationStarted)return migration.focus();
    if(!stage3.hidden)return (skillSelect.value?useInput:skillSelect).focus();
    const next=inStore('[data-import-source], [data-import-analysis-candidate]:enabled, [data-import-candidate], [data-import-action="enable"]')
      ??inStore('button:enabled');
    next?.focus();
  }
  restart.addEventListener('click',()=>{reset();focusStep();});
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    openerElement?.focus?.();
    openerElement=null;
  });
  function open(opener){
    const choice=opener?.dataset?.agentLesson;
    const next=choice==='admin'||choice==='migration'?choice:'';
    if(mode!==next){
      mode=next;
      close.textContent=mode?'返回目录':'返回帮助';
      if(!mode)title.textContent=lessonName()+' · 离线练习';
      offline.textContent=mode==='admin'?'离线固定样例，不连接模型，不读取或修改本机配置。'
        :'离线固定样例，不连接模型，不扫描本机，不安装文件。授权和启用仅在样例中生效。';
      if(!mode)reset();
    }
    openerElement=opener;
    footer.hidden=!!mode;
    if(!dialog.open)dialog.showModal();
    if(mode){title.textContent=lessonName()+' · 自动演示';playback.start(mode);}
    else focusStep();
  }
  mounted={open};
  return mounted;
}
