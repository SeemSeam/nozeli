const roles={frontdesk:'前台',orchestrator:'主控',worker:'Worker'};
const compatibility={compatible:'兼容',adaptation:'需要适配','analysis-only':'仅可分析',blocked:'已阻止'};
const sourcesStatus={installed:'已安装', 'skills-only':'仅发现技能目录',unverified:'未验证'};
function el(tag,text){const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;}
function button(parent,key,text,action){const b=el('button',text);b.type='button';b.dataset.importAction=key;b.onclick=action;parent.append(b);return b;}
function check(parent,key,value,text,checked,change){const label=el('label'),input=el('input');input.type='checkbox';input.dataset[key]=value;input.checked=checked;input.onchange=()=>change(input.checked);label.append(input,' '+text);parent.append(label);return input;}
function group(parent,title){const field=el('fieldset');field.append(el('legend',title));parent.append(field);return field;}
function previewText(parent,title,text){
  if(typeof text!=='string')return;
  const detail=el('details');detail.append(el('summary',title),el('pre',text));parent.append(detail);
}
const sendScope='仅向管理助手模型发送勾选技能的 SKILL.md 正文及来源、兼容性等信息。配套资源只统计数量和类型，不发送内容。';
const installable=row=>row.compatibility==='compatible'&&row.skillId&&row.version&&row.digest&&typeof row.preview==='string'&&row.preview.length>0;

export function mountStoreImports(host,{invoke,getProjectId,search,openAnalysis}){
  let mode='',projectId=null,ticket=0,busy='',error='',notice='';
  let sources=null,scan=null,proposal=null,library=null,enable=false,reviewed=null,capacityConfig;
  let editingSources=false,advancedOpen=false,openingAnalysis=false;
  const sourceIds=new Set(),analysisIds=new Set(),grants=new Map();
  // Memory only. Never merge these edits into project parameters or the saved
  // record. Leaving the project invalidates even a previously checked grant.
  const connections=new Map();
  const dirtyProject=()=>connections.keys().next().value??null;
  // Only the host's successful permanent reset may invalidate an in-flight
  // save. Removing its entry detaches it even if the project ID is reused.
  function discardProject(id){
    connections.delete(id);
    if(id===projectId){reset();render(false);}
  }
  function setProposal(value){proposal=value;grants.clear();enable=false;}
  function setScan(value){scan=value;analysisIds.clear();setProposal(null);}
  function reset(){
    ++ticket;busy='';error=notice='';sources=library=reviewed=null;capacityConfig=undefined;
    advancedOpen=editingSources=openingAnalysis=false;sourceIds.clear();setScan(null);
  }
  async function run(action,params,apply){
    if(busy)return;
    if((getProjectId()||null)!==projectId){setMode(mode);return;}
    const request=++ticket;busy=action;openingAnalysis=action==='analyze';error=notice='';render();
    let finishAnalysis;
    try{
      if(action==='analyze'||action==='prepareMigration'){
        finishAnalysis=await openAnalysis?.();
        if(request!==ticket||(getProjectId()||null)!==projectId){finishAnalysis?.('已离开原选择，未提交请求。');return;}
        if(openingAnalysis){openingAnalysis=false;render();}
      }
      const result=await invoke('store.imports.'+action,{...(projectId?{projectId}:{}),...params});
      if(request!==ticket||(getProjectId()||null)!==projectId){finishAnalysis?.('已离开原导入页，请在原项目核对结果。');return;}
      if(!result.ok)throw Error(result.error.message);
      apply(result.value);
      finishAnalysis?.(action==='prepareMigration'?'迁移开发交接已准备。请在管理助手核对目标项目后确认；尚未派工。':'分析完成。返回资源商店选择技能和开放角色；尚未安装。');
    }catch(failure){finishAnalysis?.(failure.message);if(request===ticket)error=failure.message;}
    finally{if(request===ticket){busy='';openingAnalysis=false;if((getProjectId()||null)!==projectId)setMode(mode);else render();}}
  }
  const loadLibrary=()=>run('list',{},value=>{library=value;});
  function setMode(next,projectChanged=false){
    const id=getProjectId()||null;
    if(projectChanged||id!==projectId){
      const draft=connections.get(projectId)?.draft;if(draft)draft.allowJobWrites=false;
    }else if(next===mode)return;
    reset();mode=next;projectId=id;render(false);if(mode==='library')void loadLibrary();
  }
  // A save belongs to the project and edit revision, not the current page's
  // request ticket. One write per project; typing may advance the revision.
  async function saveConnection(id,entry,config){
    if(entry.saving||busy||id!==projectId||id!==getProjectId())return;
    const submitted=entry.revision;
    entry.saving=true;entry.failure='';connections.set(id,entry);error=notice='';render();
    let value;
    try{
      const result=await invoke('store.imports.saveCapacityConfig',{projectId:id,config});
      if(!result.ok)throw Error(result.error.message);
      value=result.value;
    }catch(failure){entry.failure=failure.message||'保存连接失败。';}
    if(connections.get(id)!==entry)return;
    entry.saving=false;
    if(!entry.failure){
      if(entry.revision===submitted)entry.draft=null;
      else Object.assign(entry.draft,{savedAlias:value?.sshAlias,savedPartition:value?.partition,savedWrites:value?.allowJobWrites});
    }
    if(!entry.draft)connections.delete(id);
    if(id!==projectId||id!==getProjectId())return;
    if(!entry.failure)capacityConfig=value;
    if(!host.querySelector('.store-advanced'))return;
    if(entry.failure&&!entry.draft)error=entry.failure;
    else if(!entry.failure&&!entry.draft)notice=value?(value.allowJobWrites?'已保存连接并授权写操作。':'已保存连接，未授权写操作。'):'已移除 ParaCloud 连接。';
    render();
  }
  function renderConnection(parent,summary){
    const id=projectId,entry=connections.get(id)??{revision:0};
    const discardDraft=()=>{
      if(entry.saving)return;
      connections.delete(id);error=notice='';render();
      (host.querySelector('[data-capacity-alias]')??host.querySelector('[data-import-action="capacityConfig"]'))?.focus();
    };
    if(entry.saving)parent.append(el('p','正在保存本项目连接，完成前不能放弃或再次保存。'));
    if(entry.failure){const alert=el('p',entry.failure);alert.setAttribute('role','alert');parent.append(alert);}
    if(capacityConfig===undefined){
      if(entry.saving)return;
      button(parent,'capacityConfig',entry.draft?'继续编辑本项目连接草稿':'配置当前项目 ParaCloud 连接',()=>run('capacityConfig',{},value=>{
        capacityConfig=value;
        const draft=entry.draft;
        if(draft&&(draft.savedAlias!==value?.sshAlias||draft.savedPartition!==value?.partition||draft.savedWrites!==value?.allowJobWrites))draft.allowJobWrites=false;
      }));
      if(entry.draft)button(parent,'discardCapacityDraft','放弃本项目未保存的连接编辑',discardDraft);
      return;
    }
    const fields=group(parent,'现有 OpenSSH 别名与 Slurm 分区');
    const draft=entry.draft??{
      sshAlias:capacityConfig?.sshAlias??'',partition:capacityConfig?.partition??'',allowJobWrites:capacityConfig?.allowJobWrites===true,
      savedAlias:capacityConfig?.sshAlias,savedPartition:capacityConfig?.partition,savedWrites:capacityConfig?.allowJobWrites
    };
    const input=(label,value,key)=>{const wrap=el('label',label+' '),node=el('input');node.value=value;node.maxLength=64;node.autocomplete='off';node.dataset[key]='';wrap.append(node);fields.append(wrap);return node;};
    const alias=input('SSH 别名',draft.sshAlias,'capacityAlias'),partition=input('分区',draft.partition,'capacityPartition');
    fields.append(el('p',capacityConfig?`已保存：${capacityConfig.sshAlias} · ${capacityConfig.partition} · ${capacityConfig.allowJobWrites?'已授权写操作':'未授权写操作'}`:'本项目尚未保存连接。'));
    fields.append(el('p','不填写密码或密钥。保存仅更新本项目配置，不连接或执行作业。只有选择已审安装的技能并明确发送后，才能使用连接。'));
    const allow=check(fields,'capacityAllowWrites','yes','另行授权本项目通过此连接上传、提交和取消作业',draft.allowJobWrites,on=>{draft.allowJobWrites=on;changed();});
    const state=el('p');state.setAttribute('role','status');fields.append(state);
    function changed(){
      entry.draft=draft;entry.revision++;connections.set(id,entry);showDraft();
    }
    function showDraft(){
      summary.textContent='ParaCloud 连接与开发交接 · 有未保存编辑';
      state.textContent='编辑尚未生效，仅在当前窗口保留。更改连接或切换项目后需重新勾选写授权。';
      discard.hidden=false;
      if(remove){remove.disabled=true;state.textContent+=' 移除连接前请先保存或放弃编辑。';}
    }
    alias.oninput=partition.oninput=()=>{
      draft.sshAlias=alias.value;draft.partition=partition.value;
      draft.allowJobWrites=allow.checked=false;changed();
    };
    const save=config=>saveConnection(id,entry,config);
    button(fields,'saveCapacityConfig','保存连接',()=>save({sshAlias:draft.sshAlias.trim(),partition:draft.partition.trim(),allowJobWrites:draft.allowJobWrites})).disabled=Boolean(entry.saving);
    const discard=button(fields,'discardCapacityDraft','放弃本项目未保存的连接编辑',discardDraft);
    discard.disabled=Boolean(entry.saving);
    const remove=capacityConfig&&button(fields,'removeCapacityConfig','移除连接及写授权',()=>save(null));
    if(remove)remove.disabled=Boolean(entry.saving);
    discard.hidden=true;if(entry.draft)showDraft();
  }
  function renderAdvanced(body){
    const entry=connections.get(projectId);
    const panel=el('details'),summary=el('summary','ParaCloud 连接与开发交接'+(entry?.saving?' · 正在保存':entry?.draft?' · 有未保存编辑':''));
    panel.className='store-advanced';panel.open=advancedOpen;panel.append(summary);body.append(panel);
    renderConnection(panel,summary);
    panel.append(el('p','请先切换到目标开发项目。准备迁移请求不会派工，仍需在管理助手中核对项目并确认。'));
    button(panel,'prepareMigration','为当前项目准备迁移开发',()=>run('prepareMigration',{},()=>{notice='已准备开发交接，等待管理助手中的独立确认。';}));
    button(body,'reviewedList','查找当前项目已审成果',()=>run('reviewedList',{},value=>{reviewed=value;}));
    if(reviewed&&!reviewed.length)body.append(el('p','没有已接受并合入的 ParaCloud 技能成果。'));
    for(const {workId,objectId,relPath,name} of reviewed??[]){
      const open=button(body,'reviewed',`预览已审技能：${name||'ParaCloud 容量'}`,()=>run('reviewed',{workId,objectId,relPath},setProposal));open.dataset.workId=workId;
    }
  }
  function renderSources(body){
    if(scan&&!editingSources){
      const names=sources.filter(source=>sourceIds.has(source.id)).map(source=>source.name);
      const line=el('div');line.className='store-step-summary';line.append(el('span','来源：'+names.join('、')));body.append(line);
      button(line,'editSources','修改来源',()=>{editingSources=true;render();host.querySelector('[data-import-source]')?.focus();});
      return;
    }
    const sourceBox=group(body,'1. 选择要扫描的来源');
    if(!sources.length)sourceBox.append(el('p','没有发现本地技能来源。'));
    for(const source of sources)check(sourceBox,'importSource',source.id,`${source.name} · ${sourcesStatus[source.status]||source.status}`,sourceIds.has(source.id),on=>{
      if(on)sourceIds.add(source.id);else sourceIds.delete(source.id);
      setScan(null);error=notice='';render();host.querySelectorAll('[data-import-source]')[sources.indexOf(source)]?.focus();
    });
    if(scan)button(sourceBox,'keepSources','返回原选择',()=>{editingSources=false;render();host.querySelector('[data-import-action="editSources"]')?.focus();});
    button(sourceBox,'scan',scan?'重新扫描并清除后续选择':'扫描所选来源',()=>{
      setScan(null);return run('scan',{sourceIds:[...sourceIds]},value=>{setScan(value);editingSources=false;});
    }).disabled=!sourceIds.size;
  }
  function render(preserveDisclosure=true){
    if(preserveDisclosure){const advanced=host.querySelector('.store-advanced');if(advanced)advancedOpen=advanced.open;}
    host.replaceChildren();host.hidden=!mode;if(!mode)return;
    const body=el('fieldset');body.className='store-imports';body.disabled=busy;host.append(body);
    body.append(el('legend',mode==='library'?'已导入的本地技能':'从本机导入技能'));
    const message=el('p',error||(openingAnalysis?'正在打开管理助手，尚未发送。':busy==='analyze'?'管理助手正在分析，可在助手窗口停止生成。':busy?'正在处理…':notice));message.setAttribute('role',error?'alert':'status');host.append(message);
    if(openingAnalysis)button(host,'cancelAnalysis','取消发送',()=>{++ticket;openingAnalysis=false;busy='';notice='已取消，未发送。';render();});
    if(mode==='library'){
      if(!library){if(!busy)button(body,'list','读取已安装技能',loadLibrary);return;}
      if(!library.length)body.append(el('p','尚未导入本地技能。'));
      const query=search.value.trim().toLowerCase();
      const matches=library.filter(row=>!query||[row.name,row.description,row.id,row.sourceId,row.version,...row.roles.flatMap(role=>[role.name,role.id])].some(value=>String(value).toLowerCase().includes(query)));
      if(library.length&&!matches.length)body.append(el('p','没有匹配的已导入技能。'));
      for(const row of matches){
        const card=group(body,`${row.name} · ${row.version}`);card.append(el('p',`${row.sourceId} · ${row.description}`));
        for(const role of row.roles){
          const line=el('div');line.className='store-meta';card.append(line);
          line.append(el('span',`${role.name} · ${!projectId?'已授权':role.enabled?'本项目已启用':'本项目未启用'}`));
          if(projectId){const action=role.enabled?'disable':'enable';const control=button(line,action,role.enabled?'在本项目停用':'在本项目启用',()=>run(action,{id:row.id,version:row.version,role:role.id},value=>{library=value;notice='项目角色设置已更新。';}));control.dataset.skill=row.id;control.dataset.version=row.version;control.dataset.role=role.id;}
        }
      }
      return;
    }
    const fromReview=proposal?.candidates.some(row=>row.isPreview);
    if(!sources&&!proposal)button(body,'sources','发现本地技能来源',()=>run('sources',{},value=>{sources=value;}));
    if(sources&&!fromReview)renderSources(body);
    if(projectId&&!proposal)renderAdvanced(body);
    if(!fromReview&&(!scan||editingSources))return;
    if(!proposal){
      const preview=group(body,'2. 选择要分析的技能');
      preview.append(el('p','默认不选。'+sendScope));
      const selection=el('p');selection.setAttribute('role','status');
      for(const row of scan.candidates){
        const line=el('div');preview.append(line);
        const label=`${row.name} · ${row.sourceId} · ${compatibility[row.compatibility]||row.compatibility}${row.bytes?` · ${row.bytes} 字节`:''}${row.reason?' · '+row.reason:''}`;
        const input=check(line,'importAnalysisCandidate',row.id,label,analysisIds.has(row.id),on=>{if(on)analysisIds.add(row.id);else analysisIds.delete(row.id);sync();});
        input.disabled=row.compatibility==='blocked';
        if(!input.disabled)previewText(line,'查看将发送的 SKILL.md 正文',row.originalPreview);
        if(row.resources?.length)line.append(el('p',`配套资源 ${row.resources.reduce((n,r)=>n+r.count,0)} 项（未读取内容）`));
      }
      preview.append(selection);
      const send=button(preview,'analyze','发送所选技能给模型分析',()=>run('analyze',{scanId:scan.scanId,candidateIds:[...analysisIds]},setProposal));
      function sync(){send.disabled=!analysisIds.size;selection.textContent=scan.candidates.length?`已选 ${analysisIds.size} 项`:'所选来源中没有发现技能。';}
      sync();return;
    }
    const choices=group(body,fromReview?'核对已审成果并授权角色':'3. 选择技能，并逐项授权角色');
    button(choices,'reselect',fromReview?'返回已审成果':'重新选择要分析的技能',()=>{
      setProposal(null);error=notice='';render();
      host.querySelector(fromReview?'[data-import-action="reviewed"]':'[data-import-analysis-candidate]:not(:disabled)')?.focus();
    });
    if(fromReview)choices.append(el('p','安装时将再次核对原项目已接受并合入的成果，内容变化需重新预览。'));
    else choices.append(el('p',`本次分析已发送 ${analysisIds.size} 项。${sendScope}`));
    const count=proposal.candidates.filter(installable).length;
    choices.append(el('p',`宿主验证通过 ${count} 项；其余 ${proposal.candidates.length-count} 项尚不可安装。`));
    choices.append(el('p','Pi 适配范围：原角色会话中的文本指导、阅读与摘要；配套程序与扩展尚未验证，不会自动安装或执行。'));
    const update=(grantsChanged=false)=>{
      install.disabled=!grants.size||[...grants.values()].some(set=>!set.size);
      if(grantsChanged||install.disabled)enable=false;
      if(enableControl){enableControl.disabled=install.disabled;enableControl.checked=enable;}
    };
    for(const row of proposal.candidates){
      const card=group(choices,row.name);card.append(el('p',[row.sourceId,row.description,compatibility[row.compatibility]||row.compatibility,row.reason,typeof row.analysis==='string'?row.analysis:'',row.version].filter(Boolean).join(' · ')));
      if(row.resources?.length)card.append(el('p','配套资源（仅结构检查，未读取）：'+row.resources.map(({kind,count})=>`${({file:'文件',directory:'目录',link:'链接',special:'特殊条目'})[kind]||kind} ${count} 项`).join('、')));
      if(!fromReview)previewText(card,'查看已发送的 SKILL.md 正文',scan.candidates.find(item=>item.id===row.id)?.originalPreview);
      if(!installable(row)){if(!row.reason)card.append(el('p','缺少通过验证的完整安装正文或版本，不能安装。'));continue;}
      previewText(card,'查看将安装的完整文本',row.preview);
      const roleBox=el('div');roleBox.className='store-meta';
      check(card,'importCandidate',row.id,'安装此技能',grants.has(row.id),on=>{
        if(on)grants.set(row.id,new Set());else grants.delete(row.id);
        for(const input of roleBox.querySelectorAll('input'))input.checked=false;
        roleBox.hidden=!on;update(true);
      });
      for(const [id,name] of Object.entries(roles))check(roleBox,'importRole',id,name,grants.get(row.id)?.has(id)===true,on=>{const set=grants.get(row.id);if(on)set.add(id);else set.delete(id);update(true);});
      roleBox.hidden=!grants.has(row.id);card.append(roleBox);
    }
    const enableControl=projectId?check(body,'importEnable','', '同时为当前项目启用以上角色（更改选择需重新确认）',enable,on=>{enable=on;}):null;
    const install=button(body,'install','安装所选技能',()=>run('install',{proposalId:proposal.proposalId,grants:[...grants].map(([candidateId,set])=>({candidateId,roles:[...set]})),enable},()=>{
      sources=null;sourceIds.clear();setScan(null);notice='安装完成，可在「已安装」管理项目启用状态。';
    }));
    update();
  }
  search.addEventListener('input',()=>{if(mode==='library')render();});
  return {setMode,dirtyProject,discardProject};
}
