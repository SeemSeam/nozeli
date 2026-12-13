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
function modelBrowser(rows,origin,attrs){
 const box=node('div',null,{class:'provider-model-browser'});
 const search=field(box,'搜索模型',node('input',null,{type:'search',placeholder:'按模型 ID 或名称筛选','data-provider-model-search':origin}));
 const count=node('p','',{role:'status'}),items=node('ul',null,{...attrs,class:'provider-model-list',tabindex:'0','aria-label':origin+'模型列表'});
 const entries=rows.map(row=>({text:row.id+(row.name&&row.name!==row.id?' · '+row.name:''),match:(row.id+' '+(row.name||'')).toLowerCase()}));
 function filter(){
  const query=search.value.trim().toLowerCase(),visible=query?entries.filter(entry=>entry.match.includes(query)):entries;
  items.replaceChildren(...visible.map(entry=>node('li',entry.text)));
  count.textContent=!visible.length?'没有匹配的模型':query?`${origin} · 匹配 ${visible.length} 个`:origin;
 }
 search.oninput=filter;box.append(count,items);filter();return box;
}
// Only forward writable model fields, never the read DTO's metadata or unknown capability flags.
function writeModel(m){
 const name=typeof m.name==='string'&&m.name.length<=200&&m.name.trim()===m.name?m.name:'';
 return {id:m.id,...(name?{name}:{}),...(typeof m.reasoning==='boolean'?{reasoning:m.reasoning}:{}),...(typeof m.images==='boolean'?{images:m.images}:{})};
}
function parseModelLines(value,source){
 const originals=new Map((source?.models??[]).map(m=>[m.id,m]));
 return value.split(/[\n,]+/).map(line=>line.trim()).filter(Boolean).map(line=>{
  const suffix=line.match(/(?:\s*\[(?:thinking|image)\])+$/)?.[0]||'';
  const id=(suffix?line.slice(0,-suffix.length):line).trim(),original=originals.get(id);
  return writeModel({id,name:original?.name,reasoning:suffix.includes('[thinking]')?true:original?.reasoning===false?false:undefined,images:suffix.includes('[image]')?true:original?.images===false?false:undefined});
 });
}
const formatModelLines=source=>(source?.models??[]).map(m=>m.id+(m.reasoning?' [thinking]':'')+(m.images?' [image]':'')).join('\n');
const sameSource=(a,b)=>!!a&&!!b&&a.provider===b.provider&&a.revision===b.revision&&a.baseUrl===b.baseUrl&&a.api===b.api&&a.type===b.type;

export function mountProviderSettings({invoke,providers=document.getElementById('settings-provider'),models=document.getElementById('settings-models')}){
 async function call(op,payload={}){
  const response=await invoke(op,payload);
  if(response?.ok===false)throw Object.assign(Error(response.error?.message||'设置操作未完成'),{code:response.error?.code});
  return response?.ok===true?response.value:response;
 }
 const defaults=mountModelDefaults({models,node,call,refreshCatalog});
 const message=node('p','',{role:'status','data-provider-status':''}),list=node('div',null,{'data-provider-list':''});
 const refreshButton=button('刷新源与官方模型目录',{'data-provider-refresh':''});
 const toolbar=node('div',null,{class:'settings-actions provider-toolbar'});toolbar.append(refreshButton);
 const setup=node('div',null,{class:'provider-setup'});
 const nativeSection=node('details',null,{'data-provider-native-section':''}),nativeSummary=node('summary','添加内置源 · API 密钥');
 const apiSection=node('details',null,{'data-provider-api-section':''}),apiSummary=node('summary','添加自定义 API 源');
 const loginSection=node('details',null,{'data-provider-login-section':''}),loginSummary=node('summary','浏览器登录');
 const help=node('details',null,{class:'provider-help'});
 help.append(node('summary','凭据与模型说明'),node('p','密钥仅存于本机，不回显。刷新目录不发送对话或推理请求；发现与试查只请求模型列表，列出不代表推理授权。'));
 nativeSection.append(nativeSummary);apiSection.append(apiSummary);loginSection.append(loginSummary);
 setup.append(nativeSection,apiSection,loginSection);providers.append(node('h2','连接与账号'),toolbar,list,setup,message,help);
 let sources=[],refreshFlight=null,busy=false,pendingRemoval=null,wasEmpty=null;
 const findSource=id=>sources.find(source=>source.provider===id);
 const isCurrent=source=>sameSource(source,findSource(source.provider));
 function ensureCurrent(source){if(!isCurrent(source))throw Error('连接已变化，请刷新并重新核对目标。');}
 async function run(action,output=message){
  if(busy)return;
  busy=true;defaults.setProviderBusy(true);output.textContent='';
  const controls=providers.querySelectorAll('input,select,textarea,button');
  for(const control of controls)control.disabled=true;
  try{await refreshFlight;await defaults.waitForSave();await action();}
  catch(error){output.textContent=error.message;}
  finally{
   busy=false;for(const control of providers.querySelectorAll('input,select,textarea,button'))control.disabled=false;
   syncNative();syncLogin();syncEditor();refreshButton.disabled=!!refreshFlight;defaults.setProviderBusy(false);
  }
 }

 // API drafts live only in this mounted settings page. The current form owns
 // its fields; the map holds only other, edited targets. Consent is never cached.
 const drafts=new Map(),draftLinks=node('div',null,{class:'settings-actions','data-provider-drafts':''});
 const form=node('form',null,{'data-provider-api-form':''});
 const provider=field(form,'源 ID（保存后不可改名）',input('provider'));
 const url=field(form,'API 地址',input('baseUrl','url'));
 const api=field(form,'API 协议',node('select',null,{name:'api'}));
 const defaultProtocol='openai-completions';
 for(const value of [defaultProtocol,'openai-responses','anthropic-messages'])api.append(node('option',value,{value}));
 api.value=defaultProtocol;
 const lines=field(form,'模型 ID（每行一个；图片加 [image]，思考加 [thinking]）',node('textarea',null,{name:'models',rows:'3','data-provider-models':''}));
 const key=field(form,'API 密钥',input('key','password'));key.placeholder='新增必填';
 const consent=node('label','', {class:'provider-consent'}),check=input('confirmNewOrigin','checkbox'),destination=node('span');
 consent.append(check,destination);consent.hidden=true;
 const submit=button('添加 API 源',{type:'submit',class:'ui-action','data-ui-action':'primary'});
 const cancel=button('放弃草稿',{'data-provider-cancel-edit':''}),probe=button('试查草稿地址（不保存）',{'data-provider-draft-discover':''});
 const probeResult=node('div',null,{'data-provider-discovery':'draft'}),editorMessage=node('p','',{role:'status'}),sourceConflict=node('p','',{role:'alert'});
 const rebase=button('已核对新配置，保留草稿',{'data-provider-review':''});rebase.hidden=true;
 form.append(consent,sourceConflict,rebase,actions(submit,probe,cancel),editorMessage,probeResult);apiSection.append(draftLinks,form);
 let editing=null,originalLines='',confirmedAddress='';
 const changed=()=>!!(key.value||provider.value!==(editing?.provider??'')||url.value!==(editing?.baseUrl??'')||api.value!==(editing?.api||defaultProtocol)||lines.value!==originalLines);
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
  submit.disabled=busy||!!stale;rebase.hidden=!stale||!current?.baseUrl;
  if(stale){
   resetConsent();sourceConflict.textContent=current?.baseUrl?
    `连接已修改，保存前请重新核对。现在：${current.baseUrl} · ${current.api||defaultProtocol} · ${formatModelLines(current)}`:'原连接已移除或类型已变化，不能覆盖。草稿保留，可复制后放弃。';
  }else sourceConflict.textContent='';
  apiSummary.textContent=(editing?'编辑 '+editing.provider:'添加自定义 API 源')+(changed()||drafts.size?' · 未保存':'');
  cancel.textContent=changed()?'放弃当前草稿':'取消';
 }
 function switchEditor(source,{discard=false}={}){
  if(!discard&&changed())drafts.set(editing?.provider??'',{source:editing,provider:provider.value,url:url.value,api:api.value,lines:lines.value,key:key.value});
  const id=source?.provider??'',draft=drafts.get(id);drafts.delete(id);
  editing=draft?.source??source;originalLines=formatModelLines(editing);
  provider.value=draft?.provider??id;provider.readOnly=!!editing;url.value=draft?.url??editing?.baseUrl??'';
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
 cancel.onclick=()=>{if(!busy){switchEditor(null,{discard:true});apiSummary.focus();}};
 form.addEventListener('input',event=>{
  if([url,key,api,provider].includes(event.target)){probeResult.replaceChildren();resetConsent();}
  syncEditor();
 });
 url.addEventListener('change',resetConsent);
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
  if(!models.length){editorMessage.textContent='请至少填写一个模型 ID。';return;}
  const reuse=editing&&!key.value;
  const confirmNewOrigin=!consent.hidden&&check.checked&&confirmedAddress===url.value;
  if(reuse&&!consent.hidden&&!confirmNewOrigin){editorMessage.textContent='请确认新地址或填写新密钥。';return;}
  const payload={...(editing?{operation:'update',provider:editing.provider,expectedRevision:editing.revision}:{operation:'create',provider:provider.value}),
   baseUrl:url.value,api:api.value,models,credential:reuse?{action:'keep',...(confirmNewOrigin?{confirmNewOrigin:true}:{})}:{action:'replace',value:key.value}};
  resetConsent();
  return run(async()=>{
   if(editing)ensureCurrent(editing);
   const result=await call('settings.providers.save',payload);
   switchEditor(null,{discard:true});await refresh(true);saveMessage(payload.provider,result);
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
 function showDiscovery(source,area){
  const state=source.discovery,id=source.provider,box=node('div',null,{'data-discovery-box':id});
  const title={succeeded:'服务端列表（不代表推理授权）',stale:'上次结果 · 已过期，不代表当前可用',unsupported:'此源不支持模型列表查询',failed:'模型列表请求失败'}[state.status];
  box.append(node('h3',id+' · '+title));
  if(state.fetchedAt)box.append(node('p','获取时间 '+state.fetchedAt));
  if(state.error)box.append(node('p',(state.error.code||'请求失败')+' · 请核对密钥或地址后重试。'));
  if(state.models?.length){
   box.append(modelBrowser(state.models,'服务发现',{'data-discovery-models':id}));
   if(state.status==='succeeded'&&source.baseUrl){
    const add=button('加入该源模型目录',{'data-discovery-add':id});box.append(add);
    add.onclick=()=>run(async()=>{
     ensureCurrent(source);
     if(!add.isConnected||source.discovery!==state)throw Error('发现结果已变化，请重新核对后再加入。');
     if(hasDraft(id))throw Error('此源有编辑草稿。请先保存或放弃，再加入发现模型。');
     const merged=new Map((source.models??[]).map(m=>[m.id,writeModel(m)]));
     for(const model of state.models)if(!merged.has(model.id))merged.set(model.id,writeModel(model));
     const result=await call('settings.providers.save',{operation:'update',provider:id,expectedRevision:source.revision,baseUrl:source.baseUrl,api:source.api||defaultProtocol,credential:{action:'keep'},models:[...merged.values()]});
     await refresh(true);saveMessage(id,result);
    });
   }
  }
  area.replaceChildren(box);
 }
 function sourceRow(source,catalog){
  const id=source.provider,row=node('div',null,{'data-provider-row':id}),info=node('div',null,{class:'provider-info'});
  const entries=source.baseUrl?source.models:catalog.filter(model=>model.provider===id);
  const type=source.type==='oauth'?'账号登录':source.baseUrl?'自定义 API':'内置源密钥';
  info.append(node('strong',id),node('p',type+' · '+(source.credential?.configured?'凭据已配置':'未配置凭据'),{'data-provider-summary':''}));
  if(source.baseUrl)info.append(node('p',source.baseUrl,{class:'provider-address'}));
  const panel=node('details',null,{'data-provider-model-panel':id}),area=node('div',null,{'data-provider-discovery':id});
  const summary=node('summary',`查看模型（${entries.length}）`);panel.append(summary,area);
  panel.addEventListener('toggle',()=>{
   if(!panel.open||panel.querySelector(':scope > .provider-model-browser'))return;
   summary.after(modelBrowser(entries,source.baseUrl?'已配置':'内置目录',{'data-provider-model-list':id}));
   if(source.discovery?.status&&source.discovery.status!=='none'&&!area.childNodes.length)showDiscovery(source,area);
  });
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
   const discover=button('发现已保存源的模型',{'data-provider-discover':id});bar.append(discover);
   discover.onclick=()=>run(async()=>{
    ensureCurrent(source);
    if(!panel.isConnected)throw Error('连接已刷新，请重新查询。');
    panel.open=true;area.replaceChildren(node('p','正在查询已保存的 '+id+'…'));
    const previous=source.discovery;
    let result;
    try{result=await call('settings.providers.discover',{provider:id,expectedRevision:source.revision});}
    catch(error){result={status:'failed',error:{message:error.message}};}
    source.discovery=result.status!=='succeeded'&&previous?.models?.length?{...previous,status:'stale',error:result.error}:result;
    showDiscovery(source,area);
   });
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
  list.replaceChildren(...sources.map(source=>sourceRow(source,value.models??[])));
  syncEditor();
 }
 function refreshCatalog(online=false,duringAction=false){
  if(refreshFlight)return refreshFlight;
  if((busy&&!duringAction)||defaults.saving)return;
  const loginAtStart=login;
  refreshButton.disabled=true;
  refreshFlight=call(online?'settings.providers.refresh':'settings.providers.status').then(value=>{
   defaults.acceptCatalog(value);renderSources(value);
   if(value.login&&loginAtStart===login&&(!login||login.id!==value.login.id||login.state==='running'))renderLogin(value.login);
   const failed=value.officialCatalog?.filter(row=>!row.updated).map(row=>row.provider)??[];
   if(failed.length){
    const warning=failed.join('、')+' 官方目录暂未更新，已保留本机目录。';
    message.textContent=warning;models.querySelector('[data-model-catalog-status]').textContent+=' '+warning;
   }else if(online)message.textContent='目录已刷新。';
  }).catch(error=>{defaults.catalogFailure(error);message.textContent='目录读取失败，草稿保留。'+error.message;})
   .finally(()=>{refreshFlight=null;refreshButton.disabled=busy;defaults.setRefresh(null);});
  defaults.setRefresh(refreshFlight);return refreshFlight;
 }
 function refresh(duringAction=false){return Promise.all([refreshCatalog(false,duringAction),defaults.refreshAdmin()]);}
 function refreshProviders(online=false){if(!busy)return Promise.all([loadInventories(),refreshCatalog(online),defaults.refreshAdmin()]);}
 refreshButton.onclick=()=>refreshProviders(true);
 function dirtySection(){
  if(busy||changed()||drafts.size||nativeKey.value||login?.state==='running')return 'settings-provider';
  return defaults.dirty()?'settings-models':null;
 }
 return {refresh:()=>refresh(),refreshProviders:()=>refreshProviders(),dirtySection};
}
