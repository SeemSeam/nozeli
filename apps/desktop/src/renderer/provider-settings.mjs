import {setActionButton} from './ui-actions.mjs';
import {mountModelDefaults} from './provider-model-defaults.mjs';

function node(tag,text,attrs={}){
 const el=document.createElement(tag);if(text)el.textContent=text;
 for(const [key,value]of Object.entries(attrs))el.setAttribute(key,value);
 return el;
}
function button(label,attrs={}){return node('button',label,{type:'button',...attrs});}
function actions(...buttons){const bar=node('div',null,{class:'settings-actions'});bar.append(...buttons);return bar;}
function field(form,label,control){const wrap=node('label',label);wrap.append(control);form.append(wrap);return control;}
function input(name,type='text'){return node('input',null,{name,type,autocomplete:'off'});}
function modelBrowser(rows,origin,attrs,{query='',decorate}={}){
 const box=node('div',null,{class:'provider-model-browser'});
 const search=field(box,'搜索模型',node('input',null,{type:'search',placeholder:'按模型 ID 或名称筛选','data-provider-model-search':origin}));
 search.value=query;
 const count=node('p','',{role:'status'}),items=node('ul',null,{...attrs,class:'provider-model-list',tabindex:'0','aria-label':origin+'模型列表'});
 const entries=rows.map(row=>({row,match:(row.id+' '+(row.name||'')).toLowerCase()}));
 function item(entry){
  if(entry.item)return entry.item;
  const {row}=entry;
  const li=node('li'),label=node('div',null,{class:'provider-model-label'});
  label.append(node('span',row.id,{'data-provider-model-id':''}));
  if(row.name&&row.name!==row.id)label.append(node('span',' · '+row.name));
  li.append(label);decorate?.(row,li,label);entry.item=li;return li;
 }
 function filter(){
  const query=search.value.trim().toLowerCase(),visible=query?entries.filter(entry=>entry.match.includes(query)):entries;
  items.replaceChildren(...visible.map(item));
  count.textContent=!entries.length?'尚无模型':!visible.length?'没有匹配的模型':`${origin} · ${query?'匹配 ':''}${visible.length} 个`;
 }
 search.oninput=filter;box.append(count,items);filter();return box;
}
// Only forward writable model fields, never the read DTO's metadata or unknown capability flags.
function writeModel(m){
 const name=typeof m.name==='string'&&m.name.length<=200&&m.name.trim()===m.name?m.name:'';
 return {id:m.id,...(name?{name}:{}),...(typeof m.reasoning==='boolean'?{reasoning:m.reasoning}:{}),...(typeof m.images==='boolean'?{images:m.images}:{}),...(Number.isInteger(m.contextWindow)?{contextWindow:m.contextWindow}:{})};
}
// Escape delimiters in literal model IDs.
function modelLine(m){
 const flag=(value,name)=>typeof value==='boolean'?` [${value?'':'no-'}${name}]`:'';
 return m.id.replace(/[\\,\[]/g,'\\$&')+flag(m.reasoning,'thinking')+flag(m.images,'image')+(m.contextWindow?` [context=${m.contextWindow}]`:'');
}
const formatModelLines=source=>(source?.models??[]).map(modelLine).join('\n');
function parseModelLines(value,source){
 const originals=new Map((source?.models??[]).map(m=>[m.id,m]));
 return (value.match(/(?:\\[^\n]|[^,\n\\]|\\(?=\n|$))+/g)??[]).map(line=>line.trim()).filter(Boolean).map(line=>{
  const suffix=line.match(/(?:\s*\[(?:(?:no-)?(?:thinking|image)|context=\d+)\])+$/)?.[0]||'';
  const id=line.slice(0,line.length-suffix.length).trim().replace(/\\([\\,\[])/g,'$1');
  const flag=name=>suffix.includes(`[${name}]`)?true:suffix.includes(`[no-${name}]`)?false:undefined;
  return writeModel({id,name:originals.get(id)?.name,reasoning:flag('thinking'),images:flag('image'),contextWindow:Number(suffix.match(/\[context=(\d+)\]/)?.[1])});
 });
}
const discoveryMode=source=>source?(source.discoveryMode??'manual'):'auto';
const preferences=source=>({pinned:source?.pinned??[],hidden:source?.hidden??[]});
function discoverySummary(state={}){
 const status={none:'尚未查询',succeeded:'已更新',stale:'上次结果 · 已过期',unsupported:'不支持查询，请手动添加',failed:'查询失败'};
 const parts=[state.refreshing?'正在刷新…':'',status[state.status??'none']];
 if(state.fetchedAt)parts.push(new Date(state.fetchedAt).toLocaleString());
 if(state.lastAttemptAt&&state.lastAttemptAt!==state.fetchedAt)parts.push('最近尝试 '+new Date(state.lastAttemptAt).toLocaleString());
 if(state.status==='succeeded')parts.push(`新增 ${state.added?.length??0} · 移出 ${state.removed?.length??0}`);
 if(state.error)parts.push(state.error.message||state.error.code);
 return parts.filter(Boolean).join(' · ');
}
function sourceModels(source){
 const state=source.discovery??{},dynamic=state.status==='succeeded'||state.status==='stale';
 const local=new Map(source.models.map(m=>[m.id,m]));
 const current=dynamic?new Map(state.models.map(m=>[m.id,m])):local;
 const pinned=new Set(source.pinned),hidden=new Set(source.hidden),added=new Set(state.added);
 function entry(id){
  const model=current.get(id);
  return {id,name:local.get(id)?.name||model?.name,nonChat:model?.nonChat,missing:!model,
   pinned:pinned.has(id),hidden:hidden.has(id),added:added.has(id)};
 }
 const visible=[];
 for(const id of current.keys())if(!hidden.has(id))visible.push(entry(id));
 if(pinned.size)visible.sort((a,b)=>Number(b.pinned)-Number(a.pinned));
 return {visible,blocked:Array.from(hidden,entry),origin:dynamic?'服务目录':'本地配置'};
}
const sameSource=(a,b)=>!!a&&!!b&&a.provider===b.provider&&a.revision===b.revision&&a.baseUrl===b.baseUrl&&a.api===b.api&&a.type===b.type;

export function mountProviderSettings({invoke,providers=document.getElementById('settings-provider'),models=document.getElementById('settings-models')}){
 async function call(op,payload={}){
  const response=await invoke(op,payload);
  if(response?.ok===false)throw Object.assign(Error(response.error?.message||'设置操作未完成'),{code:response.error?.code});
  return response?.ok===true?response.value:response;
 }
 const defaults=mountModelDefaults({models,node,call,refreshCatalog});
 const message=node('p','',{role:'status','data-provider-status':''}),list=node('div',null,{'data-provider-list':''});
 const refreshButton=button('刷新全部自动源与内置目录',{'data-provider-refresh':''});
 const nativeWarning=node('p','',{role:'alert','data-provider-native-warning':''});
 const toolbar=node('div',null,{class:'settings-actions provider-toolbar'});toolbar.append(refreshButton);
 const setup=node('div',null,{class:'provider-setup'});
 const nativeSection=node('details',null,{'data-provider-native-section':''}),nativeSummary=node('summary','添加内置源 · API 密钥');
 const apiSection=node('details',null,{'data-provider-api-section':''}),apiSummary=node('summary','添加自定义 API 源');
 const loginSection=node('details',null,{'data-provider-login-section':''}),loginSummary=node('summary','浏览器登录');
 const help=node('details',null,{class:'provider-help'});
 help.append(node('summary','凭据与模型说明'),node('p','密钥仅存于本机，不回显。刷新与试查只请求模型列表，不发送对话。列出不代表推理授权。手动刷新源需单独刷新。'));
 nativeSection.append(nativeSummary);apiSection.append(apiSummary);loginSection.append(loginSummary);
 setup.append(nativeSection,apiSection,loginSection);providers.append(node('h2','连接与账号'),toolbar,nativeWarning,message,list,setup,help);
 let sources=[],refreshFlight=null,busy=false,pendingRemoval=null,wasEmpty=null,actionFlight=null,pendingChange=null;
 const findSource=id=>sources.find(source=>source.provider===id);
 const isCurrent=source=>sameSource(source,findSource(source.provider));
 function ensureCurrent(source){if(!isCurrent(source))throw Error('连接已变化，请刷新并重新核对目标。');}
 async function run(action,output=message){
  if(busy)return;
  let finish;actionFlight=new Promise(resolve=>{finish=resolve;});
  busy=true;defaults.setProviderBusy(true);output.textContent='';
  const controls=providers.querySelectorAll('input,select,textarea,button');
  for(const control of controls)control.disabled=true;
  try{await refreshFlight;await defaults.waitForSave();await action();}
  catch(error){output.textContent=error.message;}
  finally{
   busy=false;for(const control of providers.querySelectorAll('input,select,textarea,button'))control.disabled=false;
   syncNative();syncLogin();syncEditor();refreshButton.disabled=!!refreshFlight;defaults.setProviderBusy(false);
   actionFlight=null;finish();
  }
 }

 // API drafts live only in this mounted settings page. The current form owns
 // its fields; the map holds only other, edited targets. Consent is never cached.
 const drafts=new Map(),draftLinks=node('div',null,{class:'settings-actions','data-provider-drafts':''});
 const form=node('form',null,{'data-provider-api-form':''});
 const provider=field(form,'源 ID（自动刷新时可留空，保存后不可改名）',input('provider'));
 const displayName=field(form,'显示名称（可选）',input('displayName'));displayName.maxLength=100;
 const url=field(form,'API 地址',input('baseUrl','url'));
 const api=field(form,'API 协议',node('select',null,{name:'api'}));
 const defaultProtocol='openai-completions';
 for(const value of [defaultProtocol,'openai-responses','anthropic-messages'])api.append(node('option',value,{value}));
 api.value=defaultProtocol;
 const mode=field(form,'模型列表更新方式',node('select',null,{name:'discoveryMode','data-provider-mode':''}));
 mode.append(node('option','自动刷新（推荐）',{value:'auto'}),node('option','仅手动刷新',{value:'manual'}));mode.value='auto';
 const modeHelp=node('p');form.append(modeHelp);
 const lines=field(form,'本地模型与能力设置（每行一个 ID）',node('textarea',null,{name:'models',rows:'3','data-provider-models':''}));
 lines.placeholder='例如：model-id [thinking] [image] [context=128000]';
 form.append(node('p','首次取得完整目录前使用本地列表，之后仅补充同名 ID 的能力。行末可标注 [thinking]、[image] 或 [context=128000]；用 [no-thinking]、[no-image] 关闭能力。'));
 const key=field(form,'API 密钥',input('key','password'));key.placeholder='新增必填';
 const consent=node('label','', {class:'provider-consent'}),check=input('confirmNewOrigin','checkbox'),destination=node('span');
 consent.append(check,destination);consent.hidden=true;
 const submit=button('添加 API 源',{type:'submit',class:'ui-action','data-ui-action':'primary'});
 const cancel=button('放弃草稿',{'data-provider-cancel-edit':''}),probe=button('试查草稿地址（不保存）',{'data-provider-draft-discover':''});
 const probeResult=node('div',null,{'data-provider-discovery':'draft'}),editorMessage=node('p','',{role:'status'}),sourceConflict=node('p','',{role:'alert'});
 const rebase=button('已核对新配置，保留草稿',{'data-provider-review':''});rebase.hidden=true;
 form.append(consent,sourceConflict,rebase,actions(submit,probe,cancel),editorMessage,probeResult);apiSection.append(draftLinks,form);
 let editing=null,originalLines='',confirmedAddress='';
 const changed=()=>!!(key.value||provider.value!==(editing?.provider??'')||displayName.value!==(editing?.displayName??'')||mode.value!==discoveryMode(editing)||url.value!==(editing?.baseUrl??'')||api.value!==(editing?.api||defaultProtocol)||lines.value!==originalLines);
 const hasDraft=id=>drafts.has(id)||(editing?.provider===id&&changed());
 function resetConsent(){
  confirmedAddress='';check.checked=false;consent.hidden=true;
  if(!editing||key.value)return;
  let from,to;
  try{from=new URL(editing.baseUrl).origin;to=new URL(url.value).origin;}catch{return;}
  if(from===to)return;
  destination.textContent=`确认将 ${from} 的原密钥用于 ${to}`;consent.hidden=false;
 }
 check.onchange=()=>{confirmedAddress=check.checked?url.value:'';};
 function syncEditor(){
  const current=editing&&findSource(editing.provider),stale=editing&&!sameSource(current,editing);
  modeHelp.textContent=mode.value==='auto'?'保存后自动查询模型列表，可不填写模型 ID。':'仅在点击此源的刷新按钮时查询；已有发现结果仍可用。没有发现结果时请填写模型 ID。';
  submit.disabled=busy||!!stale;rebase.hidden=!stale||!current?.baseUrl;
  if(stale){
   resetConsent();sourceConflict.textContent=current?.baseUrl?
    `连接已修改，保存前请重新核对。现在：${current.displayName||current.provider} · ${current.baseUrl} · ${current.api||defaultProtocol} · ${discoveryMode(current)==='auto'?'自动刷新':'手动刷新'} · ${formatModelLines(current)}`:'原连接已移除或类型已变化，不能覆盖。草稿保留，可复制后放弃。';
  }else sourceConflict.textContent='';
  apiSummary.textContent=(editing?'编辑 '+editing.provider:'添加自定义 API 源')+(changed()||drafts.size?' · 未保存':'');
  cancel.textContent=changed()?'放弃当前草稿':'关闭';
 }
 function switchEditor(source,{discard=false}={}){
  if(!discard&&changed())drafts.set(editing?.provider??'',{source:editing,provider:provider.value,displayName:displayName.value,mode:mode.value,url:url.value,api:api.value,lines:lines.value,key:key.value});
  const id=source?.provider??'',draft=drafts.get(id);drafts.delete(id);
  editing=draft?.source??source;originalLines=formatModelLines(editing);
  provider.value=draft?.provider??id;provider.readOnly=!!editing;url.value=draft?.url??editing?.baseUrl??'';
  displayName.value=draft?.displayName??editing?.displayName??'';mode.value=draft?.mode??discoveryMode(editing);
  api.value=draft?.api??editing?.api??defaultProtocol;lines.value=draft?.lines??originalLines;key.value=draft?.key??'';
  key.placeholder=editing?'留空保留原密钥':'新增必填';submit.textContent=editing?'保存修改':'添加 API 源';
  editorMessage.textContent='';probe.hidden=!!editing;probeResult.replaceChildren();resetConsent();syncEditor();
  draftLinks.replaceChildren();
  function link(label,target){const b=button(label);b.onclick=()=>{if(!busy)switchEditor(target);};draftLinks.append(b);}
  if(editing)link(drafts.has('')?'返回新增草稿':'新增自定义源',null);
  for(const [id,draft]of drafts)if(id)link('返回草稿 · '+id,draft.source);
  apiSection.open=!discard||!!draft||!!drafts.size;
  if(!discard){closeRemoval(false);provider.focus();apiSection.scrollIntoView({block:'nearest'});}
 }
 rebase.onclick=()=>{
  const current=findSource(editing.provider);
  if(!current?.baseUrl||busy)return;
  editing=current;originalLines=formatModelLines(editing);resetConsent();syncEditor();
 };
 cancel.onclick=()=>{
  if(busy)return;
  if(changed())switchEditor(null,{discard:true});else apiSection.open=false;
  apiSummary.focus();
 };
 form.addEventListener('input',event=>{
  if([url,key,api,provider].includes(event.target)){probeResult.replaceChildren();resetConsent();}
  syncEditor();
 });
 url.addEventListener('change',resetConsent);
 syncEditor();
 function saveMessage(id,result){
  const app=result.application,notes=[id+' 已保存'];
  if(app?.applied)notes.push(`已同步 ${app.applied} 个会话`);
  if(app?.pending)notes.push(`${app.pending} 个待回合结束`);
  if(app?.failed?.length)notes.push(`${app.failed.length} 个在线会话未确认刷新，原会话保留，请核对后重试`);
  message.textContent=notes.join('；');
 }
 form.addEventListener('submit',event=>{
  event.preventDefault();if(submit.disabled)return;
  const models=parseModelLines(lines.value,editing);
  if(!models.length&&mode.value==='manual'&&!findSource(editing?.provider)?.discovery?.models?.some(m=>!m.nonChat)){
   editorMessage.textContent='手动刷新且尚无发现结果，请填写至少一个模型 ID 或改用自动刷新。';lines.focus();return;
  }
  const reuse=editing&&!key.value;
  const confirmNewOrigin=!consent.hidden&&check.checked&&confirmedAddress===url.value;
  if(reuse&&!consent.hidden&&!confirmNewOrigin){editorMessage.textContent='请确认新地址或填写新密钥。';return;}
  const payload={...(editing?{operation:'update',provider:editing.provider,expectedRevision:editing.revision}:{operation:'create',provider:provider.value}),
   displayName:displayName.value.trim(),discoveryMode:mode.value,...preferences(editing),
   baseUrl:url.value,api:api.value,models,credential:reuse?{action:'keep',...(confirmNewOrigin?{confirmNewOrigin:true}:{})}:{action:'replace',value:key.value}};
  resetConsent();
  return run(async()=>{
   if(editing)ensureCurrent(editing);
   const result=await call('settings.providers.save',payload);
   switchEditor(null,{discard:true});await refresh(true);saveMessage(result.source.provider,result);
  },editorMessage);
 });
 probe.onclick=()=>run(async()=>{
  probeResult.replaceChildren(node('p','仅用本次输入的密钥试查模型列表，不保存。'));
  const result=await call('settings.providers.discover',{baseUrl:url.value,api:api.value,credential:{action:'replace',value:key.value}});
  const box=node('div',null,{'data-discovery-box':'draft'});
  box.append(node('h3','草稿 · '+(result.status==='succeeded'?'服务端列表（不代表推理授权）':result.status==='unsupported'?'此地址不支持查询':'列表请求失败')));
  if(result.error?.code)box.append(node('p',result.error.code));
  if(result.status==='succeeded'&&result.models.length)box.append(modelBrowser(result.models,'草稿试查',{'data-discovery-models':'draft'}));
  probeResult.replaceChildren(box);
 },probeResult);

 const nativeForm=node('form',null,{'data-provider-native-key-form':''});
 const native=field(nativeForm,'内置源',node('select',null,{name:'provider','data-native-key-provider':'',required:''}));
 const nativeHelp=node('p','',{'data-native-key-help':''});nativeForm.append(nativeHelp);
 const nativeKey=field(nativeForm,'API 密钥',input('key','password'));
 const nativeSave=button('保存内置源密钥',{type:'submit'}),nativeDiscard=button('放弃密钥',{'data-native-key-discard':''});
 const nativeStatus=node('p','',{role:'status'});nativeForm.append(actions(nativeSave,nativeDiscard),nativeStatus);nativeSection.append(nativeForm);
 const loginForm=node('form',null,{'data-provider-login-form':''}),loginArea=node('div',null,{'data-provider-login':''});
 const account=field(loginForm,'账号源',node('select',null,{name:'provider','data-login-provider':'',required:''}));
 const loginStart=button('登录所选账号',{type:'submit'}),loginMessage=node('p','',{role:'status'}),loginNote=node('p');
 loginForm.append(loginNote,loginStart);loginSection.append(loginForm,loginArea,loginMessage);
 let nativeRows=[],loginRows=[],login=null,polling=null,nativeTarget='';
 const inventories=new Map();
 function syncNative(){
  const current=nativeRows.find(row=>row.id===native.value);
  if(!nativeKey.value)nativeTarget='';
  native.disabled=busy||!!nativeKey.value||!nativeRows.length;
  nativeKey.disabled=busy||(!nativeKey.value&&(!current||current.credential==='oauth'));
  nativeSave.disabled=busy||!current||current.credential==='oauth'||!nativeKey.value||nativeTarget!==native.value;
  nativeDiscard.hidden=!nativeKey.value;
  nativeSummary.textContent=nativeKey.value?'内置源 · '+native.value+' · 未保存':'添加内置源 · API 密钥';
  nativeHelp.textContent=current?.credential==='oauth'?'此源已订阅登录，请先退出登录再改用密钥。':nativeKey.value?'此密钥只用于 '+native.value+'，保存或放弃后可切换。':native.value==='zai'?'请使用 Z.AI GLM Coding Plan 套餐密钥，普通按量密钥不代表套餐额度。':'地址、协议与模型由内置目录提供。';
 }
 function syncLogin(){
  const running=login?.state==='running';
  account.disabled=busy||running||!loginRows.length;
  loginStart.disabled=account.disabled||!loginRows.some(row=>row.id===account.value);
  loginSummary.textContent=running?'浏览器登录 · 等待授权':'浏览器登录';
  loginNote.textContent=account.value==='zai'?'已有套餐密钥可直接添加内置源。浏览器授权会创建或复用专用密钥“nozeli”，不改 ZCode 密钥或接管回调。':'';
 }
 native.onchange=()=>{if(nativeTarget)native.value=nativeTarget;resetConsent();syncNative();};
 account.onchange=()=>{resetConsent();syncLogin();};
 nativeKey.oninput=()=>{if(!nativeTarget)nativeTarget=native.value;syncNative();};
 nativeDiscard.onclick=()=>{nativeKey.value='';nativeStatus.textContent='';syncNative();native.focus();};
 nativeForm.addEventListener('submit',event=>{
  event.preventDefault();if(nativeSave.disabled)return;
  const payload={provider:native.value,key:nativeKey.value};
  return run(async()=>{
   await call('settings.providers.nativeKey',payload);nativeKey.value='';
   await Promise.all([refresh(true),loadInventories()]);nativeStatus.textContent=payload.provider+' 密钥已保存到本机。';
  },nativeStatus);
 });
 syncNative();syncLogin();
 async function inventory(select,op,placeholder,output){
  const request=call(op);inventories.set(select,request);
  try{
   const rows=await request;
   if(inventories.get(select)!==request)return;
   function apply(){
    if(inventories.get(select)!==request)return;
    const selected=select.value;
    const options=rows.map(row=>{
     const name=select===native&&row.id==='zai'?'Z.AI · GLM Coding Plan':row.name;
     const suffix=row.credential==='oauth'?' · 已订阅登录':row.configured?' · 已存密钥':'';
     return node('option',name+suffix,{value:row.id});
    });
    if(selected&&!rows.some(row=>row.id===selected))options.push(node('option',selected+'（目录不可见）',{value:selected,disabled:''}));
    select.replaceChildren(node('option',placeholder,{value:''}),...options);select.value=selected;
    if(select===native){nativeRows=rows;syncNative();}else{loginRows=rows;syncLogin();}
   }
   if(document.activeElement===select)select.onblur=()=>{select.onblur=null;apply();};else apply();
  }catch(error){if(inventories.get(select)===request)output.textContent='目录读取失败，输入保留。'+error.message;}
 }
 function loadInventories(){return Promise.all([
  inventory(native,'settings.providers.nativeKeyProviders','请选择内置源',nativeStatus),
  inventory(account,'settings.login.providers','请选择账号源',loginMessage),
 ]);}
 function renderLogin(value){
  clearTimeout(polling);
  const same=value&&value.id===login?.id&&value.state===login.state;
  login=value;syncLogin();
  if(!login){loginArea.replaceChildren();return;}
  const {id,state}=login;
  if(!same){
   const states={running:'等待授权',complete:'登录完成',failed:'登录未完成',cancelled:'已取消',expired:'已过期'};
   loginArea.replaceChildren(node('p',states[state]),node('pre','',{'data-login-output':''}));
   if(state==='running'){
    loginSection.open=true;
    const inputForm=node('form',null,{'data-login-input-form':''});
    const code=field(inputForm,'验证码或回调地址',input('text'));
    const cancelLogin=button('取消登录',{'data-login-cancel':''});
    inputForm.append(actions(button('提交登录输入',{type:'submit'}),cancelLogin));loginArea.append(inputForm);
    inputForm.addEventListener('submit',event=>{
     event.preventDefault();const text=code.value;
     return run(async()=>{await call('settings.login.input',{id,text});code.value='';},loginMessage);
    });
    cancelLogin.onclick=()=>run(async()=>{
     if(login?.id!==id||login.state!=='running')return;
     const cancelled=await call('settings.login.cancel',{id});
     if(login?.id===id)renderLogin(cancelled);
    },loginMessage);
   }
  }
  const output=loginArea.querySelector('[data-login-output]');
  if(output.textContent!==login.output)output.textContent=login.output||'请按所选源的官方流程继续。';
  if(state==='running')polling=setTimeout(async()=>{
   try{
    const next=await call('settings.login.status');
    if(value!==login||next?.id!==id)return;
    renderLogin(next);if(next?.state==='complete')await refreshProviders();
   }catch(error){if(value===login)loginMessage.textContent='登录状态读取失败，请刷新。'+error.message;}
  },1000);
 }
 loginForm.addEventListener('submit',event=>{
  event.preventDefault();if(loginStart.disabled)return;
  const provider=account.value;
  return run(async()=>{const value=await call('settings.login.start',{provider});renderLogin(value);if(value.state==='complete')await refresh(true);},loginMessage);
 });

 function closeRemoval(restore=true){
  if(!pendingRemoval)return;
  const {trigger,box}=pendingRemoval;pendingRemoval=null;box.remove();trigger.setAttribute('aria-expanded','false');
  if(restore&&trigger.isConnected)trigger.focus();
 }
 function requestRemoval(source,trigger,row){
  if(busy)return;
  if(pendingRemoval?.source.provider===source.provider){pendingRemoval.cancel.focus();return;}
  closeRemoval(false);
  const id=source.provider,box=node('div',null,{'data-provider-removal':id,class:'provider-removal'});
  const error=node('p','',{role:'alert','data-provider-removal-error':''});
  const confirm=button('确认移除',{'data-ui-action':'danger','data-provider-confirm-remove':id}),cancel=button('取消',{'data-provider-cancel-remove':''});
  box.append(node('p',`移除 ${id} ${source.baseUrl||''}？将禁用其凭据；默认模型或会话仍引用时无法移除。`),error,actions(cancel,confirm));
  pendingRemoval={source,box,trigger,cancel};trigger.setAttribute('aria-expanded','true');row.append(box);cancel.focus();
  cancel.onclick=()=>closeRemoval();
  confirm.onclick=async()=>{
   await run(async()=>{
    ensureCurrent(source);
    if(pendingRemoval?.box!==box)throw Error('连接已刷新，请重新确认移除目标。');
    if(hasDraft(id)||(native.value===id&&nativeKey.value))throw Error('此源有未保存的修改，请先保存或放弃。');
    await call('settings.providers.remove',{provider:id,confirm:id});closeRemoval(false);
    if(editing?.provider===id)switchEditor(null,{discard:true});
    await Promise.all([refresh(true),loadInventories()]);message.textContent='已移除 '+id+'。';
   },error);
   if(error.isConnected){error.tabIndex=-1;error.focus();}else if(!providers.hidden)refreshButton.focus();
  };
 }
 function modelActions(source,entry,li,label,feedback){
  const {id,nonChat,missing,pinned,hidden,added}=entry;
  const tags=[missing&&'当前未列出',nonChat&&'非对话',!hidden&&added&&'新增',!hidden&&pinned&&'已置顶'].filter(Boolean);
  if(tags.length)label.append(node('small',tags.join(' · ')));
  const bar=actions();li.append(bar);
  function action(text,attr,fn){
   const control=button(text,{[attr]:id,'aria-label':text+' '+id});bar.append(control);
   control.onclick=()=>{
    if(busy)return;
    if(refreshFlight){feedback.textContent='模型目录正在刷新，请稍后重试。';return;}
    feedback.textContent='';
    if(hasDraft(source.provider)){feedback.textContent='此源有未保存的草稿，请先保存或放弃。';return;}
    return fn(control);
   };
  }
  function toggle(field,active,caption,attr){
   action(caption,attr,control=>run(async()=>{
    ensureCurrent(source);
    if(!control.isConnected)throw Error('目录已刷新，请重新核对。');
    const values=source[field]??[];
    const result=await call('settings.providers.save',{operation:'preferences',provider:source.provider,expectedRevision:source.revision,
     [field]:active?values.filter(value=>value!==id):[...values,id]});
    if(sameSource(editing,source))editing=result.source;
    await refresh(true);saveMessage(source.provider,result);
    // Return keyboard users to the same action even when pinning reordered the list.
    const panel=Array.from(list.querySelectorAll('[data-provider-model-panel]')).find(el=>el.dataset.providerModelPanel===source.provider);
    if(panel?.open){
     const blocked=panel.querySelector('[data-provider-blocked]');
     if(field==='hidden'&&!active&&blocked)blocked.open=false;
     const next=field==='hidden'&&!active?blocked?.querySelector('summary'):
      Array.from(panel.querySelectorAll(`[data-provider-model-list] [${attr}]`)).find(el=>el.getAttribute(attr)===id);
     (next??panel.querySelector('input')).focus();
    }
   },feedback));
  }
  if(!hidden&&(!nonChat||pinned))toggle('pinned',pinned,pinned?'取消置顶':'置顶','data-provider-pin');
  toggle('hidden',hidden,hidden?'解除屏蔽':'屏蔽','data-provider-hide');
 }
 function sourceRow(source,catalog,view){
  const id=source.provider,row=node('div',null,{'data-provider-row':id}),info=node('div',null,{class:'provider-info'});
  const entries=source.baseUrl?null:catalog.filter(model=>model.provider===id);
  const type=source.type==='oauth'?'账号登录':source.baseUrl?`自定义 API · ${discoveryMode(source)==='auto'?'自动刷新':'手动刷新'}`:'内置源密钥';
  info.append(node('strong',source.displayName?`${source.displayName} · ${id}`:id),node('p',type+' · '+(source.credential?.configured?'凭据已配置':'未配置凭据'),{'data-provider-summary':''}));
  if(source.baseUrl)info.append(node('p',source.baseUrl,{class:'provider-address'}),node('p',discoverySummary(source.discovery),{'data-provider-discovery':id}));
  const panel=node('details',null,{'data-provider-model-panel':id}),feedback=node('p','',{role:'status','data-provider-model-feedback':''});
  const models=entries?null:sourceModels(source);
  const summary=node('summary',entries?`查看模型（${entries.length}）`:`管理模型（${models.visible.length}）`+(models.blocked.length?` · 已屏蔽 ${models.blocked.length}`:''));
  panel.append(summary);
  function expand(){
   if(!panel.open||panel.querySelector('.provider-model-browser'))return;
   const decorate=entries?null:(entry,li,label)=>modelActions(source,entry,li,label,feedback);
   if(models)panel.append(node('p','屏蔽后不再列入选模菜单，不影响已有选择。'),feedback);
   panel.append(modelBrowser(entries??models.visible,entries?'内置目录':models.origin,{'data-provider-model-list':id},{query:view?.query,decorate}));
   if(models?.blocked.length){
    const blocked=node('details',null,{'data-provider-blocked':id});
    blocked.append(node('summary',`已屏蔽（${models.blocked.length}）`));
    function showBlocked(){
     if(blocked.open&&!blocked.querySelector('ul'))blocked.append(modelBrowser(models.blocked,'已屏蔽',{'data-provider-blocked-list':id},{query:view?.blocked?.query,decorate}));
    }
    blocked.addEventListener('toggle',showBlocked);panel.append(blocked);
    if(view?.blocked?.open){blocked.open=true;showBlocked();}
   }
  }
  panel.addEventListener('toggle',expand);
  if(view?.open){panel.open=true;expand();}
  const edit=button(source.baseUrl?'编辑':source.type==='oauth'?'重新登录':'更新密钥',{'data-provider-edit':id});
  if(source.baseUrl)setActionButton(edit,'edit',{label:'编辑 API 源 '+id,text:''});
  edit.onclick=()=>{
   if(busy)return;
   if(source.baseUrl){switchEditor(source);return;}
   closeRemoval(false);resetConsent();
   const oauth=source.type==='oauth',select=oauth?account:native;
   (oauth?loginSection:nativeSection).open=true;
   if(select.disabled){message.textContent='请先完成或放弃当前输入，或刷新源目录。';return;}
   select.value=id;select.onchange();select.focus();
  };
  const remove=button('移除',{'data-ui-action':'danger','data-provider-remove':id,'aria-expanded':'false'});
  remove.onclick=()=>requestRemoval(source,remove,row);
  const bar=actions(edit);bar.className='settings-actions provider-row-actions';
  if(source.baseUrl){
   const discover=button('刷新模型',{'data-provider-refresh-source':id,'aria-label':'刷新 '+id+' 的模型'});bar.append(discover);
   discover.onclick=()=>{
    if(busy||refreshFlight||defaults.saving)return;
    panel.open=true;
    return refreshCatalog({scope:'source',provider:id});
   };
  }
  bar.append(remove);row.append(info,bar,panel);return row;
 }
 function renderSources(value){
  sources=value.sources??[];
  // A confirmation belongs to the displayed row, not to a reusable provider ID.
  const empty=!sources.length;
  if(empty!==wasEmpty&&(!nativeKey.value&&!native.value))nativeSection.open=empty;
  wasEmpty=empty;
  if(pendingRemoval)closeRemoval(false);
  const views=new Map();
  function capture(panel){
   const search=panel.querySelector('input');
   return {open:panel.open,query:search?.value,scroll:panel.querySelector('ul')?.scrollTop,
    selection:search&&search===document.activeElement?[search.selectionStart,search.selectionEnd]:null};
  }
  for(const panel of list.querySelectorAll('[data-provider-model-panel]')){
   const blocked=panel.querySelector('[data-provider-blocked]');
   views.set(panel.dataset.providerModelPanel,{...capture(panel),blocked:blocked&&capture(blocked)});
  }
  list.replaceChildren(...sources.map(source=>sourceRow(source,value.models??[],views.get(source.provider))));
  function restore(panel,view){
   if(!panel?.open||!view?.open)return;
   if(view.scroll)panel.querySelector('ul').scrollTop=view.scroll;
   if(view.selection){const search=panel.querySelector('input');search.focus({preventScroll:true});search.setSelectionRange(...view.selection);}
  }
  for(const panel of list.querySelectorAll('[data-provider-model-panel]')){
   const view=views.get(panel.dataset.providerModelPanel);
   restore(panel,view);restore(panel.querySelector('[data-provider-blocked]'),view?.blocked);
  }
  syncEditor();
 }
 function refreshCatalog(request=null,duringAction=false){
  if(refreshFlight)return refreshFlight;
  if((busy&&!duringAction)||defaults.saving)return;
  const loginAtStart=login;
  refreshButton.disabled=true;
  for(const control of list.querySelectorAll('[data-provider-refresh-source]'))control.disabled=true;
  if(request)message.textContent=request.provider?`正在刷新 ${request.provider}…`:'正在刷新自动源与内置目录…';
  refreshFlight=(request?call('settings.providers.refresh',request):call('settings.providers.status')).then(value=>{
   defaults.acceptCatalog(value);renderSources(value);
   if(value.login&&loginAtStart===login&&(!login||login.id!==value.login.id||login.state==='running'))renderLogin(value.login);
   if(request?.scope==='all'||value.nativeRefreshError){
    nativeWarning.textContent=value.nativeRefreshError||'';defaults.setNativeWarning(nativeWarning.textContent);
   }
   if(request)message.textContent='刷新完成，请查看各源的更新状态。';
  }).catch(error=>{defaults.catalogFailure(error);message.textContent='目录读取失败，草稿保留。'+error.message;})
   // Admin candidates must be read after publication, never in parallel with online refresh.
   .then(defaults.refreshAdmin).finally(()=>{
    refreshFlight=null;refreshButton.disabled=busy;defaults.setRefresh(null);
    for(const control of list.querySelectorAll('[data-provider-refresh-source]'))control.disabled=busy;
   });
  defaults.setRefresh(refreshFlight);return refreshFlight;
 }
 function refresh(duringAction=false){return refreshCatalog(null,duringAction);}
 function refreshProviders(request){if(!busy)return Promise.all([loadInventories(),refreshCatalog(request)]);}
 refreshButton.onclick=()=>refreshProviders({scope:'all'});
 // Events can arrive inside a save or after a status read captured its snapshot.
 // Coalesce those notifications into one fresh local read when writers settle.
 function handleCatalogChanged(){
  return pendingChange??=(async()=>{
   do{await Promise.all([refreshFlight,actionFlight,defaults.waitForSave()]);}while(refreshFlight||busy||defaults.saving);
   pendingChange=null;return refresh();
  })();
 }
 function dirtySection(){
  if(busy||changed()||drafts.size||nativeKey.value||login?.state==='running')return 'settings-provider';
  return defaults.dirty()?'settings-models':null;
 }
 return {refresh:()=>refresh(),refreshProviders:()=>refreshProviders(),handleCatalogChanged,dirtySection};
}
