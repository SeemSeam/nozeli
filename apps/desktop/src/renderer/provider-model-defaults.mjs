import {fieldRow, disclosure} from './management-presentation.mjs';

const roles={frontdesk:'前台',orchestrator:'主控',worker:'工作助手'};
const entries=fn=>Object.fromEntries(Object.keys(roles).map(role=>[role,fn(role)]));
const selection=entry=>({model:entry?.model?.mode==='explicit'?entry.model.selector:'',effort:entry?.thinking?.mode==='explicit'?entry.thinking.level:''});
const writeSelection=({model,effort})=>({model:model?{mode:'explicit',selector:model}:{mode:'native-default'},thinking:effort?{mode:'explicit',level:effort}:{mode:'native-default'}});
const equal=(a,b)=>a.model===b.model&&a.effort===b.effort;
const describe=value=>[value?.model||'原生默认',value?.effort].filter(Boolean).join(' · ');

const origins={configured:'手动配置',discovered:'服务发现',native:'内置目录'};

export function mountModelDefaults({models,node,call,refreshCatalog}){
 const status=attr=>node('p','',{role:'status',[attr]:''});
 const button=(text,attr,submit=false)=>node('button',text,{[attr]:'',type:submit?'submit':'button',...(submit?{class:'ui-action','data-ui-action':'primary'}:{})});
 const actions=(...buttons)=>{const bar=node('div',null,{class:'settings-actions'});bar.append(...buttons);return bar;};
 const refreshButton=button('刷新模型目录','data-model-refresh'),configure=button('管理连接','data-model-configure-source');
 configure.onclick=()=>window.dispatchEvent(new CustomEvent('nozeli-open-settings',{detail:'settings-provider'}));
 refreshButton.onclick=()=>refreshCatalog({scope:'all'});
 const nativeWarning=node('p','',{role:'alert','data-model-native-warning':''});
 const catalogMessage=status('data-model-catalog-status');catalogMessage.textContent='正在读取目录模型…';
 models.append(node('h2','默认模型'),actions(refreshButton,configure),catalogMessage,nativeWarning,
  node('p','所有项目 · 三个角色一起保存。运行中的回合不变。'),
  disclosure({key:'model-defaults-effect',label:'何时生效',content:node('p','在线会话在空闲时切换，休眠会话恢复时应用。清除模型和档位后，新会话使用原生默认；已有会话只取消排队的切换，不强制改回。不覆盖会话内的选择。')}));
 const form=node('form',null,{'data-role-model-form':''}),save=button('保存三角色默认模型','data-default-save',true),discard=button('放弃三角色修改','data-default-discard');
 const receipt=status('data-model-status'),details=node('div',null,{'data-model-sync-details-body':''});
 const sync=disclosure({key:'model-sync-details',label:'会话生效情况',content:details});sync.hidden=true;
 const conflict=node('p','',{role:'alert','data-model-conflict':''}),review=button('已核对，保留我的修改','data-default-review');
 const adminForm=node('form',null,{'data-admin-default-form':''}),adminSave=button('保存全局助手模型','data-admin-default-save',true),adminDiscard=button('放弃助手修改','data-admin-default-discard');
 const adminMessage=status('data-admin-default-status');adminMessage.textContent='正在读取全局助手配置…';
 let catalog=[],providers=[],saved=null,version,refreshing=null,saving=false,conflicted=false;
 let providerBusy=false,needsRefresh=false,lastSync,sourceNames=new Map();
 const saveWaiters=[];
 function notifySaved(){if(!saving&&!adminSaving)for(const resolve of saveWaiters.splice(0))resolve();}
 let admin=null,adminFlight=null,adminSaving=false;

 function fill(select,items,value){
  if(items.length!==select.options.length||items.some(([id,text,disabled],i)=>{
   const item=select.options[i];return item.value!==id||item.textContent!==text||item.disabled!==!!disabled;
  }))select.replaceChildren(...items.map(([value,text,disabled])=>{const option=node('option',text,{value});option.disabled=!!disabled;return option;}));
  if(select.value!==value)select.value=value;
  select.title=items.find(([id])=>id===value)?.[1]??'';
 }
 // A native popup owns its options and the revision it opened on until blur.
 // Defer the whole model + effort pair, not just the focused control.
 function picker(role){
  const label=roles[role],row=node('div',null,{class:'role-default-row',...(role?{'data-role-default-row':role}:{})});
  const source=role?node('select',null,{'data-default-provider':role,name:role+'-source'}):null;
  const model=node('select',null,role?{'data-default-role':role,name:role}:{'data-admin-default-model':'',name:'admin-model'});
  const effort=node('select',null,role?{'data-default-thinking':role,name:role+'-thinking'}:{'data-admin-default-effort':'',name:'admin-effort'});
  const controls=source?[source,model,effort]:[model,effort];
  let browsing='',draft=null,base=null,pending=false,options=[];
  if(source)row.append(fieldRow({label:label+'源（仅浏览）',control:source}));
  row.append(fieldRow({label:'模型',control:model}),fieldRow({label:'思考档位',control:effort}));
  for(const [control,title]of [[model,'模型'],[effort,'思考档位']])control.setAttribute('aria-label',(label||'全局助手')+title);
  for(const control of controls){
   control.disabled=true;control.append(node('option','正在读取…',{value:''}));
   control.addEventListener('blur',()=>{if(pending)render();});
  }
  const current=()=>role?saved?.[role]:admin;
  const available=()=>role?catalog:admin.models;
  function thinking(value){
   const levels=options.find(row=>row.selector===value.model)?.thinking?.levels;
   const choices=[['',levels?.length||!value.model?'原生默认':'原生默认（档位待核实）'],...(levels??[]).map(level=>[level,level])];
   if(value.effort&&!levels?.includes(value.effort))choices.push([value.effort,value.effort+'（未列出，保留）',true]);
   fill(effort,choices,value.effort);
  }
  function render(browse=false){
   if(!current())return;
   if(!browse&&controls.includes(document.activeElement)){pending=true;return;}
   if(!browse){pending=false;base=current();options=available();}
   const value=draft??base,provider=browsing||value.model.split('/')[0]||providers[0]||'';
   if(source&&!browse){
    const choices=providers.map(id=>[id,sourceNames.get(id)||id]);
    if(provider&&!providers.includes(provider))choices.push([provider,provider+'（目录不可见）',true]);
    if(!choices.length)choices.push(['','暂无源']);
    fill(source,choices,provider);
   }
   const choices=[['',role?'原生默认（清除覆盖）':'请选择独立模型']];
   let included=false;
   for(const m of options){
    if(source&&m.provider!==provider)continue;
    const name=m.name||m.id||m.selector;
    const origin=origins[m.catalogSource];
    const id=m.provider||m.selector.split('/')[0];
    const text=[m.pinned&&'置顶',name,sourceNames.get(id)||id,origin,m.images&&'图片',m.thinking?.supported&&'思考'].filter(Boolean).join(' · ');
    choices.push([m.selector,text]);if(m.selector===value.model)included=true;
   }
   if(choices.length===1)choices.push(['','暂无目录模型',true]);
   if(value.model&&!included){
    const reason=source&&options.some(row=>row.selector===value.model)?'其他源':'目录不可见';
    choices.push([value.model,`${value.model}（${reason}，保留）`,true]);
   }
   fill(model,choices,value.model);thinking(value);
   const disabled=role?saving||(!options.length&&!value.model&&!value.effort):adminSaving||admin.busy;
   for(const control of controls)control.disabled=!!disabled;
  }
  function change(){
   const value={model:model.value,effort:effort.value};
   const originalRevision=draft?.configRevision??base.configRevision;
   draft=equal(value,current())?null:value;
   if(role){
    if(draft&&!equal(base,current()))conflicted=true;
    renderSync(lastSync);
   }else{
    if(draft)draft.configRevision=originalRevision;
    showAdminStatus();
   }
   syncButtons();
  }
  if(source)source.onchange=()=>{browsing=source.value;render(true);};
  model.onchange=()=>{effort.value='';thinking({model:model.value,effort:''});change();};
  effort.onchange=change;
  return {row,render,get draft(){return draft;},get value(){return draft??current();},
   reset(){draft=null;browsing='';render();},
   freeze(){for(const control of controls)control.disabled=true;}};
 }
 const rows=entries(role=>picker(role)),all=Object.values(rows),assistant=picker();
 for(const {row}of all)form.append(row);
 form.append(conflict,actions(save,review,discard),receipt,sync);
 adminForm.append(node('h3','nozeli 全局助手'),node('p','应用独立配置与上下文，不继承项目，不改变三角色。'),assistant.row,actions(adminSave,adminDiscard),adminMessage);
 models.append(form,adminForm);
 const dirty=()=>all.some(row=>row.draft);
 function syncButtons(){
  if(!dirty())conflicted=false;
  const anySelection=all.some(row=>row.value?.model||row.value?.effort);
  save.disabled=providerBusy||saving||conflicted||needsRefresh||(!catalog.length&&!anySelection&&!dirty());
  refreshButton.disabled=providerBusy||saving||adminSaving||!!refreshing;
  discard.hidden=!dirty();discard.disabled=saving;review.hidden=!conflicted||needsRefresh;review.disabled=!!refreshing||saving;
  conflict.textContent=conflicted?'三角色默认已在别处修改。请重新核对后再保存。最新设置：'+Object.entries(roles).map(([role,label])=>label+' '+describe(saved[role])).join('；'):'';
  adminDiscard.hidden=!assistant.draft;adminDiscard.disabled=adminSaving;
  adminSave.disabled=!!(providerBusy||refreshing||adminSaving||adminFlight||admin?.busy||!assistant.value?.model);
 }
 syncButtons();
 function renderSync(value,{persisted=false}={}){
  lastSync=value;
  const summary=[],lines=[],current=new Set();
  if(persisted)summary.push('默认设置已保存');
  else if(needsRefresh)summary.push('配置已变化，请刷新并重新核对');
  else if(dirty())summary.push('三角色选择尚未保存');
  for(const row of value?.sessions??[]){
   if(row.effective?.model)current.add(row.effective.model);
   const target=roles[row.target]||'工作助手 '+row.target.slice(0,6);
   const state=row.cleared?'已取消排队切换':row.override?'保留会话选择':
    {pending:'待当前回合结束',applied:'已切换',failed:'切换失败',unchanged:'未改变'}[row.state]??'待核对';
   const next=row.desired&&row.state==='pending'?'；下次目标 '+describe(row.desired):
    row.desired&&row.state==='failed'?'；未切换到 '+describe(row.desired):'';
   lines.push(`${target} · 当前 ${row.effective?.model?describe(row.effective):'未确认'}${next}（${state}${row.clamped?'，原生收窄为 '+row.clamped.effective:''}）`);
  }
  if(current.size===1)summary.push('当前 '+current.values().next().value);
  else if(current.size>1)summary.push('当前使用多个模型，详见会话生效情况');
  if(value?.applied)summary.push(`${value.applied} 个已切换`);
  if(value?.pending)summary.push(`${value.pending} 个待当前回合结束后切换`);
  if(value?.failed?.length)summary.push(`${value.failed.length} 个失败：`+[...new Set(value.failed.map(item=>item.message||'请核对连接后重试。'))].join('；'));
  if(persisted&&!lines.length&&!value?.applied&&!value?.pending&&!value?.failed?.length)summary.push('暂无在线切换回执');
  receipt.textContent=summary.join('；');sync.hidden=!lines.length;details.replaceChildren(...lines.map(line=>node('p',line)));
 }
 function acceptCatalog(value){
  catalog=value.models??[];providers=[...new Set([...catalog.map(model=>model.provider),...(value.sources??[]).map(row=>row.provider)])];
  sourceNames=new Map((value.sources??[]).filter(row=>row.displayName).map(row=>[row.provider,`${row.displayName} · ${row.provider}`]));
  const next=entries(role=>selection(value.defaults?.[role]));
  if(dirty()&&(needsRefresh||version!==value.defaultsVersion||Object.keys(rows).some(role=>!equal(saved[role],next[role]))))conflicted=true;
  needsRefresh=false;
  saved=next;version=value.defaultsVersion;
  for(const row of all)row.render();
  catalogMessage.textContent=catalog.length?`目录模型 ${catalog.length} 个 · 列出不代表推理授权。`:'尚无目录模型，请检查连接后刷新。';
  renderSync(value.modelSync);syncButtons();
 }
 function setRefresh(flight){
  refreshing=flight;
  if(flight)catalogMessage.textContent=saved?'正在刷新目录…':'正在读取目录模型…';
  syncButtons();
 }
 function catalogFailure(error){catalogMessage.textContent='目录读取失败，选择保留。'+error.message;}
 review.onclick=()=>{conflicted=false;syncButtons();save.focus();};
 discard.onclick=()=>{for(const row of all)row.reset();syncButtons();renderSync(lastSync);save.focus();};
 form.addEventListener('submit',async event=>{
  event.preventDefault();if(save.disabled)return;
  const snapshot=entries(role=>rows[role].value),expectedVersion=version;
  saving=true;for(const row of all)row.freeze();syncButtons();receipt.textContent='正在保存默认模型…';
  try{
   await refreshing;
   if(conflicted||expectedVersion!==version||Object.keys(rows).some(role=>!equal(snapshot[role],rows[role].value))){receipt.textContent='默认设置已变化，未保存。请重新核对。';return;}
   const payload=entries(role=>writeSelection(snapshot[role]));
   if(version!==undefined)payload.expectedVersion=version;
   const result=await call('settings.models.save',payload);
   saved=snapshot;version=result.defaultsVersion;
   for(const row of all)row.reset();
   renderSync(result.modelSync,{persisted:true});
  }catch(error){
   if(error.code==='SETTINGS_CONFLICT')needsRefresh=true;
   receipt.textContent='三角色设置未保存，请刷新并重新核对。'+error.message;
  }finally{
   saving=false;for(const row of all)row.render();syncButtons();
   notifySaved();
  }
 });
 function showAdminStatus(){
  adminMessage.textContent=admin.busy?'全局助手正在运行，请在回合结束后刷新再保存。':assistant.draft?.configRevision!=null&&assistant.draft.configRevision!==admin.configRevision?
   '配置已变化，请重新核对。最新设置：'+describe(admin):assistant.draft?'助手选择尚未保存。':'';
 }
 function acceptAdmin(value){
  if(!Number.isSafeInteger(value?.configRevision)||value.configRevision<0||!Array.isArray(value.models))throw Error('全局助手配置无效。');
  admin={model:value.model??'',effort:value.effort??'',busy:value.busy,configRevision:value.configRevision,models:value.models};
  assistant.render();showAdminStatus();
 }
 function refreshAdmin(){
  if(adminFlight||adminSaving)return adminFlight;
  adminFlight=call('admin.status').then(acceptAdmin).catch(error=>{adminMessage.textContent='全局助手配置读取失败；选择保留。'+error.message;})
   .finally(()=>{adminFlight=null;syncButtons();});syncButtons();return adminFlight;
 }
 adminDiscard.onclick=()=>{assistant.reset();showAdminStatus();syncButtons();adminSave.focus();};
 adminForm.addEventListener('submit',async event=>{
  event.preventDefault();if(adminSave.disabled)return;
  const {model,effort,configRevision}=assistant.value;
  adminSaving=true;assistant.freeze();syncButtons();adminMessage.textContent='正在保存全局助手模型…';
  try{
   acceptAdmin(await call('admin.configure',{model,effort:effort||null,expectedRevision:configRevision}));
   assistant.reset();adminMessage.textContent='全局助手模型已保存，下次管理回合使用。';
  }catch(error){
   let note='请刷新后重新核对。';
   try{
    acceptAdmin(await call('admin.status'));
    if(assistant.draft)assistant.draft.configRevision=admin.configRevision;
    note='最新设置：'+describe(admin)+'。请重新核对后再保存。';
   }catch(readError){note+=' '+readError.message;}
   adminMessage.textContent='全局助手模型未保存；选择保留。'+error.message+' '+note;
  }finally{adminSaving=false;assistant.render();syncButtons();notifySaved();}
 });
 return {acceptCatalog,setRefresh,catalogFailure,refreshAdmin,get saving(){return saving||adminSaving;},
  setNativeWarning(text){nativeWarning.textContent=text;},
  setProviderBusy(value){providerBusy=value;syncButtons();},
  waitForSave(){if(saving||adminSaving)return new Promise(resolve=>saveWaiters.push(resolve));},
  dirty:()=>!!(saving||adminSaving||dirty()||assistant.draft)};
}
