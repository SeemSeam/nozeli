import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import {platformPersistence} from '../../platform/shared/persistence.mjs';
import {createWindowsDesktopProfileIO} from '../../platform/windows/desktop-profile.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {isDeepStrictEqual} from 'node:util';
import {ProviderCatalog,customId,currentSnapshot,discoveryDTO,normalizeDiscoveryResult} from './provider-catalog.mjs';

const roles=['frontdesk','orchestrator','worker'];
// Native SDK thinking vocabulary (input syntax only). Per-model support and
// clamping stay with the native session; the host never fabricates levels.
export const THINKING_LEVELS=['off','minimal','low','medium','high','xhigh'];
const fail=message=>{throw Object.assign(new Error(message),{code:'SETTINGS_INVALID'});};
const text=(value,max=200)=>typeof value==='string'&&value.length>0&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
const unavailable=()=>Object.assign(new Error('Nozeli 私有 Pi 运行环境不可用，设置未变更。'),{code:'PI_RUNTIME_UNAVAILABLE'});
const originOf=value=>{try{const url=new URL(value);return ['http:','https:'].includes(url.protocol)?url.origin:null;}catch{return null;}};
const sourceFields=['operation','provider','expectedRevision','baseUrl','api','credential','models','discoveryMode','displayName','hidden','pinned'];
const modelFields=['id','name','reasoning','images','contextWindow'];

export function validateApiSource(p){
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k=>!sourceFields.includes(k)))fail('源配置字段无效。');
 const {operation}=p;
 if(!['create','update','preferences'].includes(operation))fail('请选择新增或更新源。');
 if(operation==='create'&&p.discoveryMode==='auto'){
  const generated=p.provider===undefined||p.provider==='';
  p={...p,models:p.models===undefined?[]:p.models,provider:generated?'custom-'+randomUUID():p.provider};
 }
 if(!customId(p.provider))fail('源 ID 必须以小写字母或数字开头，只能含小写字母、数字、点、横线和下划线。');
 const preferences={};
 if(p.discoveryMode!==undefined){
  if(!['auto','manual'].includes(p.discoveryMode))fail('模型同步策略无效。');
  preferences.discoveryMode=p.discoveryMode;
 }
 if(p.displayName!==undefined){
  if(p.displayName!==''&&!text(p.displayName,100))fail('源名称无效。');
  preferences.displayName=p.displayName.trim();
 }
 for(const field of ['pinned','hidden'])if(p[field]!==undefined){
  if(!Array.isArray(p[field])||p[field].length>1100||p[field].some(id=>!text(id)))fail('模型偏好无效。');
  preferences[field]=[...new Set(p[field])];
 }
 if(operation!=='create'&&!(Number.isInteger(p.expectedRevision)&&p.expectedRevision>=1))fail('缺少源修订号；请刷新源列表后重试。');
 if(operation==='preferences'){
  if(!('pinned' in preferences||'hidden' in preferences)||Object.keys(p).some(k=>!['operation','provider','expectedRevision','pinned','hidden'].includes(k)))fail('模型偏好字段无效。');
  return {operation,provider:p.provider,expectedRevision:p.expectedRevision,preferences};
 }
 if(operation==='create'&&p.expectedRevision!==undefined)fail('新增源不需要修订号。');
 let url;try{url=new URL(p.baseUrl);}catch{fail('请输入有效API地址。');}
 if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||!text(p.baseUrl,2048))fail('API地址须为无凭据和查询参数的HTTP(S)地址。');
 if(!['openai-completions','openai-responses','anthropic-messages'].includes(p.api))fail('请选择支持的API协议。');
 if(!Array.isArray(p.models)||p.models.length>100)fail('手动模型最多 100 个。');
 if(!p.models.length&&operation==='create'&&p.discoveryMode!=='auto')fail('请提供模型或启用自动同步。');
 const models=p.models.map(m=>{
  if(!m||typeof m!=='object'||Array.isArray(m)||Object.keys(m).some(k=>!modelFields.includes(k)))fail('模型配置字段无效。');
  if(!text(m.id,200)||m.id.trim()!==m.id||m.id.startsWith('!'))fail('请输入有效模型ID。');
  if(m.name!==undefined&&(!text(m.name,200)||m.name.trim()!==m.name))fail('模型名称无效。');
  if(m.reasoning!==undefined&&typeof m.reasoning!=='boolean')fail('模型思考能力声明无效。');
  if(m.images!==undefined&&typeof m.images!=='boolean')fail('模型图片能力声明无效。');
  if(m.contextWindow!==undefined&&(!Number.isInteger(m.contextWindow)||m.contextWindow<1024||m.contextWindow>10000000))fail('模型上下文窗口无效。');
  return {id:m.id,...(m.name?{name:m.name}:{}),...(m.reasoning!==undefined?{reasoning:m.reasoning}:{}),...(m.images!==undefined?{images:m.images}:{}),...(m.contextWindow?{contextWindow:m.contextWindow}:{})};
 });
 const seen=new Set();for(const m of models){if(seen.has(m.id))fail('模型ID重复：'+m.id);seen.add(m.id);}
 const credential=p.credential;
 if(!credential||typeof credential!=='object'||Array.isArray(credential)||Object.keys(credential).some(k=>!['action','value','confirmNewOrigin'].includes(k)))fail('凭据操作无效。');
 if(credential.action==='replace'){
  if(!text(credential.value,16384)||credential.value.trim()!==credential.value)fail('请输入有效API密钥。');
 }else if(credential.action==='keep'){
  if(credential.value!==undefined)fail('保留密钥时不能同时提交新密钥；替换请清空后输入。');
  if(operation==='create')fail('新增源必须输入API密钥。');
 }else fail('凭据操作无效。');
 return {operation,provider:p.provider,baseUrl:url.href.replace(/\/+$/,''),api:p.api,...(p.expectedRevision!==undefined?{expectedRevision:p.expectedRevision}:{}),credential:{action:credential.action,...(credential.action==='replace'?{value:credential.value}:{}),...(credential.confirmNewOrigin===true?{confirmNewOrigin:true}:{})},models,preferences};
}

export function validateRoleDefaults(payload){
 if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).some(k=>!roles.includes(k))||roles.some(role=>!payload[role]||typeof payload[role]!=='object'||Array.isArray(payload[role])))fail('三角色默认配置无效。');
 const value={};
 for(const role of roles){
  const entry=payload[role];
  if(Object.keys(entry).some(k=>!['model','thinking'].includes(k)))fail('三角色默认配置无效。');
  const model=entry.model??{mode:'native-default'};
  if(model.mode==='explicit'){
   if(Object.keys(model).some(k=>!['mode','selector'].includes(k))||!text(model.selector,300)||!model.selector.includes('/'))fail('所选模型无效。');
  }else if(model.mode!=='native-default'||Object.keys(model).some(k=>!['mode','selector'].includes(k)))fail('模型默认模式无效。');
  const thinking=entry.thinking??{mode:'native-default'};
  if(thinking.mode==='explicit'){
   if(Object.keys(thinking).some(k=>!['mode','level'].includes(k))||!THINKING_LEVELS.includes(thinking.level))fail('思考档位须为原生档位：'+THINKING_LEVELS.join('、')+'。');
  }else if(thinking.mode!=='native-default'||Object.keys(thinking).some(k=>!['mode','level'].includes(k)))fail('思考默认模式无效。');
  value[role]={model:{mode:model.mode,...(model.mode==='explicit'?{selector:model.selector}:{})},thinking:{mode:thinking.mode,...(thinking.mode==='explicit'?{level:thinking.level}:{})}};
 }
 return value;
}
const nativeDefaultEntry=()=>({model:{mode:'native-default'},thinking:{mode:'native-default'}});
function migrateRoleDefaults(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))fail('全局模型配置无效，原文件已保留。');
 if(raw.schema===1){
  // schema 1 stored bare selector strings ('' meant "use Pi native default").
  const migrated={};
  const source=raw.roles&&typeof raw.roles==='object'&&!Array.isArray(raw.roles)?raw.roles:{};
  for(const role of roles){
   const legacy=source[role];
   migrated[role]=typeof legacy==='string'&&legacy?{model:{mode:'explicit',selector:legacy},thinking:{mode:'native-default'}}:nativeDefaultEntry();
  }
  return migrated;
 }
 if(raw.schema!==2||!raw.roles||typeof raw.roles!=='object'||Array.isArray(raw.roles))fail('全局模型配置无效，原文件已保留。');
 const value={};
 for(const role of roles)value[role]=raw.roles[role]??nativeDefaultEntry();
 return value;
}
async function optional(file,fallback){try{return await fs.readFile(file,'utf8');}catch(e){if(e.code==='ENOENT')return fallback;throw e;}}
async function readJson(file,fallback){try{return JSON.parse(await optional(file,fallback));}catch{return null;}}

export function loginDisplay(output){
 return output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').split('\n').filter(line=>{
  const value=line.trim();
  if(/^(?:https?:\/\/)/.test(value))return !/[\s"<>]/.test(value)&&value.length<8192;
  if(/token|secret|password|api.?key|credentials saved|logged in to/i.test(value))return false;
  return /^(?:Select a provider:|\d+\. |Enter number|Open this URL|Local shortcut|Paste the authorization|Enter |Please |Visit |User code|Code:|Waiting|Opening|You can|To authenticate|请确认)/i.test(value);
 }).join('\n');
}
export async function hasProviderReferences({storage,agentDir},provider){
 if(!storage||!text(provider,64))fail('Provider reference scan requires project storage and a provider ID');
 const matches=value=>typeof value==='string'&&value.startsWith(provider+'/');
 const bindingUses=value=>value?.provider===provider||matches(value?.model);
 async function walk(directory){
  const stat=await fs.lstat(directory).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(!stat)return false;if(stat.isSymbolicLink()||!stat.isDirectory())return true;
  for(const entry of await fs.readdir(directory,{withFileTypes:true})){
   if(entry.isSymbolicLink())return true;
   const file=path.join(directory,entry.name);
   if(entry.isDirectory()){if(await walk(file))return true;}
   else if(entry.isFile()&&entry.name.endsWith('.jsonl')){
    const stream=createReadStream(file,{encoding:'utf8'}),lines=createInterface({input:stream,crlfDelay:Infinity});
    try{for await(const line of lines){if(!line.trim())continue;let row;try{row=JSON.parse(line);}catch{return true;}
     if(matches(row.model)||row.provider===provider||row.model?.provider===provider||row.message?.provider===provider||matches(row.message?.model))return true;
    }}finally{lines.close();stream.destroy();}
   }
  }
  return false;
 }
 // Missing/corrupt project authority cannot prove that a credential is unused.
 try{
  for(const project of await storage.list()){
   await storage.requireOnline(project.id);
   const roles=await storage.getLocal(project.id,'managed:bindings')??{};
   if(Object.values(roles).some(bindingUses))return true;
   for(const row of await storage.listProject(project.id,'managed_works')){
    if(bindingUses(row.value.binding)||bindingUses((await storage.getLocal(project.id,'managed:works:'+row.id))?.binding))return true;
   }
   if(await walk(path.join(await storage.localDirectory(project.id),'execution','agents')))return true;
  }
  if(agentDir&&await walk(path.join(agentDir,'sessions')))return true;
  return false;
 }catch{return true;}
}
const sanitizeLine=value=>String(value??'').replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim().slice(0,200);
function renderInteraction(interaction){
 const lines=[];
 if(interaction.kind==='url'&&text(interaction.url,8192)&&/^https?:\/\//.test(interaction.url))lines.push('Open this URL in your browser:',interaction.url);
 else if(interaction.kind==='select'&&Array.isArray(interaction.options)&&interaction.options.length){
  // Only the Nozeli-authored Z.AI consent select carries a trusted message
  // (it must be shown: it names the dedicated nozeli key); arbitrary provider
  // select text stays unrendered because it is not under our control.
  const message=sanitizeLine(interaction.message??'');
  if(message.startsWith('请确认'))lines.push(message);
  lines.push('Select a provider:');
  interaction.options.slice(0,20).forEach((option,index)=>lines.push(index+1+'. '+sanitizeLine(option.label??option.name??option.id)));
 }else{lines.push(sanitizeLine(interaction.message??interaction.prompt??'Continue the authorization flow in the official app.'));}
 return lines.join('\n');
}
export class ProviderSettings {
 constructor({source,worker=null,isReferenced=async()=>false,onDefaultsSaved=async()=>({applied:0,pending:0,failed:[],sessions:[]}),getModelSync=()=>({applied:0,pending:0,failed:[],sessions:[]}),onSourceSaved=null,onCatalogChanged=()=>{}}={}){
  if(!source)throw Error('ProviderSettings requires the private Pi source.');
  Object.assign(this,{source,worker,isReferenced,onDefaultsSaved,getModelSync,onSourceSaved});this.queue=Promise.resolve();this.login=null;
  this.catalog=new ProviderCatalog(this,onCatalogChanged);
  this.recordVersions=new Map();
  this.recordTransaction=new AsyncLocalStorage();
  this.nativeRecords=process.platform==='win32'?createWindowsDesktopProfileIO(source.root):null;
 }
 async readRecord(file,fallback){
  if(!this.nativeRecords)return readJson(file,fallback);
  await this.nativeRecords.ensureDirectory(this.source.agentDir);
  const record=await this.nativeRecords.read(file);(this.recordTransaction.getStore()??this.recordVersions).set(file,record.sha256);
  try{return JSON.parse(record.bytes?.toString('utf8')??fallback);}catch{throw Object.assign(Error('Private provider record is invalid; original bytes retained'),{code:'SETTINGS_INVALID'});}
 }
 async writeRecord(file,value){
  if(!this.nativeRecords){await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});return platformPersistence.writeAtomic(file,value);}
  const versions=this.recordTransaction.getStore()??this.recordVersions;
  if(!versions.has(file))await this.readRecord(file,'null');
  const receipt=await this.nativeRecords.write(file,Buffer.from(value),{expectedSha256:versions.get(file)});versions.set(file,receipt.sha256);return receipt;
 }
 async recordVersion(){
  // Version is the digest of the raw record content: the SHA-256 of empty
  // content when absent, identical to the non-native reading below.
  if(this.nativeRecords){await this.nativeRecords.ensureDirectory(this.source.agentDir);return (await this.nativeRecords.read(this.file)).sha256??createHash('sha256').update('').digest('hex');}
  return createHash('sha256').update(await optional(this.file,'')).digest('hex');
 }
 serial(fn){const result=this.queue.then(()=>this.recordTransaction.run(new Map(),fn));this.queue=result.catch(()=>{});return result;}
 get file(){return path.join(this.source.agentDir,'nozeli-role-defaults.json');}
 get revisionsFile(){return path.join(this.source.agentDir,'nozeli-source-revisions.json');}
 get discoveryFile(){return path.join(this.source.agentDir,'nozeli-source-discovery.json');}
 async defaults(){const raw=await this.readRecord(this.file,'{"schema":2,"roles":{}}');return validateRoleDefaults(migrateRoleDefaults(raw));}
 async defaultsSnapshot(){return this.serial(async()=>({defaults:await this.defaults(),version:await this.recordVersion()}));}
 async adminSummary(){
  const {defaults,version}=await this.defaultsSnapshot();
  let sources=[];
  if(this.worker){
   const [providers,auth]=await Promise.all([this.worker.request('providerList'),this.worker.request('authList')]);
   const revisions=await this.readRevisions();const rows=new Map();
   for(const row of providers?.providers??[])if(text(row.provider,64))rows.set(row.provider,{provider:row.provider,configured:row.hasApiKey===true,kind:row.hasApiKey===true?'api-key':'none'});
   for(const row of auth?.credentials??[])if(text(row.provider,64))rows.set(row.provider,{provider:row.provider,configured:row.hasAuth===true,kind:row.type==='oauth'?'oauth':row.hasAuth===true?'api-key':'none'});
   sources=[...rows.values()].map(row=>({provider:row.provider,revision:revisions.sources[row.provider]?.revision??1,credential:{configured:row.configured,kind:row.kind}}));
  }
  return {defaults,version,sources};
 }
 async modelFor(role){if(!roles.includes(role))throw Error('unknown role');const entry=(await this.defaults())[role];return entry.model.mode==='explicit'?entry.model.selector:null;}
 async roleDefaultsFor(role){
  if(!roles.includes(role))throw Error('unknown role');
  const entry=(await this.defaults())[role];
  return {selector:entry.model.mode==='explicit'?entry.model.selector:null,effort:entry.thinking.mode==='explicit'?entry.thinking.level:null};
 }
 async readRevisions(){const value=await this.readRecord(this.revisionsFile,'{"schema":1,"sources":{}}');if(!value||value.schema!==1||!value.sources||typeof value.sources!=='object')return {schema:1,sources:{}};return value;}
 async writeRevisions(value){await this.writeRecord(this.revisionsFile,JSON.stringify(value,null,2)+'\n');}
 async resumeSource(provider,models){
  const waiting=this.rebind?.get(provider);
  if(!waiting)return;
  const resumeCatalog=new Set();
  for(const {id,nonChat} of models)if(!nonChat&&waiting.delete(id))resumeCatalog.add(id);
  if(!waiting.size)this.rebind.delete(provider);
  // Complete only the interrupted credential change, never a general model
  // selection. Consume first: an unconfirmed native submission isn't replayed.
  if(resumeCatalog.size)await this.onSourceSaved(provider,{resumeCatalog});
 }
 async readDiscovery(){
  // Schema 1 lacked a verified account binding. Never promote it to runtime input.
  const value=await this.readRecord(this.discoveryFile,'null').catch(error=>{
   if(error.code!=='SETTINGS_INVALID')throw error;
   return null;
  });
  return value?.schema===2&&value.sources&&typeof value.sources==='object'&&!Array.isArray(value.sources)?value:{schema:2,sources:{}};
 }
 async writeDiscovery(value){
  const data=JSON.stringify(value)+'\n';
  if(Buffer.byteLength(data)>8*1024*1024)fail('模型目录总大小超过限制，已保留上次结果。');
  await this.writeRecord(this.discoveryFile,data);
 }
 requireWorker(){if(!this.worker)throw unavailable();return this.worker;}
 safeUrl(value){try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password&&!u.search&&!u.hash?u.href:'';}catch{return '';}}
 async models(){
  // Catalog entries carry provenance and native capability metadata. A listed
  // model is never claimed to be inference-entitled: credential configuration
  // only means a key exists, and SDK availability is an offline status.
  const worker=this.requireWorker();
  const [catalog,providers,revisions,discovery]=await Promise.all([worker.request('models'),worker.request('providerList'),this.readRevisions(),this.readDiscovery()]);
  return this.projectModels(catalog,providers,revisions,discovery);
 }
 projectModels(catalog,providers,revisions,discovery){
  const custom=new Map();
  for(const entry of providers?.providers??[]){
   const prefs=revisions.sources[entry.provider];
   const stored=currentSnapshot(discovery.sources[entry.provider],entry);
   custom.set(entry.provider,{hasApiKey:entry.hasApiKey,manual:new Map(entry.models.map(m=>[m.id,m])),
    listed:stored?.complete===true?new Map(stored.models.map(m=>[m.id,m])):null,hidden:new Set(prefs?.hidden),pinned:new Set(prefs?.pinned)});
  }
  const list=new Map();
  for(const m of catalog?.models??[]){
   if(!text(m.provider,64)||!text(m.modelId,200))continue;
   const entry=custom.get(m.provider);
   const credentialConfigured=entry?entry.hasApiKey===true:m.authed===true;
   if(!credentialConfigured||entry?.hidden.has(m.modelId))continue;
   // Even an empty complete snapshot supersedes local membership, not local capabilities.
   const manual=entry?.manual.get(m.modelId),listed=entry?.listed?.get(m.modelId);
   if(entry&&((entry.listed?!listed:!manual)||listed?.nonChat))continue;
   const selector=m.provider+'/'+m.modelId;
   const levels=Array.isArray(m.thinkingLevels)&&m.thinkingLevels.length?m.thinkingLevels:null;
   const declared=manual?.reasoning??listed?.reasoning;
   list.set(selector,{selector,provider:m.provider,id:m.modelId,name:text(m.name,300)?m.name:m.modelId,credentialConfigured,
    catalogSource:entry?(listed?'discovered':'configured'):'native',entitlement:'unknown',pinned:entry?.pinned.has(m.modelId)??false,
    images:entry?(manual?.images??listed?.images??null):m.supportsImages===true,
    thinking:{supported:entry&&declared==null?null:m.reasoning===true,levels:entry&&declared==null?null:levels,
     source:!entry?'native-model-definition':manual?.reasoning!=null?'configured-metadata':listed?.reasoning!=null?'service':'unknown'}});
  }
  return [...list.values()].sort((a,b)=>Number(b.pinned)-Number(a.pinned));
 }
 sourceSummary(entry,credential,prefs,storedDiscovery){
  const models=(entry.models??[]).map(m=>m&&text(m.id,200)?{id:m.id,...(text(m.name,200)?{name:m.name}:{}),...(m.contextWindow?{contextWindow:m.contextWindow}:{}),reasoning:m.reasoning===true?true:m.reasoning===false?false:null,images:typeof m.images==='boolean'?m.images:null,metadataSource:'configured'}:null).filter(Boolean);
  const oauth=credential?.type==='oauth'&&credential.hasAuth!==false;
  const keyConfigured=entry.hasApiKey===true||credential?.hasAuth===true;
  return {provider:entry.provider,revision:prefs?.revision??1,type:oauth?'oauth':'api',baseUrl:this.safeUrl(entry.baseUrl),...(entry.api?{api:entry.api}:{}),
   discoveryMode:prefs?.discoveryMode??'manual',displayName:prefs?.displayName??'',pinned:prefs?.pinned??[],hidden:prefs?.hidden??[],
   credential:{configured:keyConfigured,kind:oauth?'oauth':keyConfigured?'api-key':'none'},models,
   discovery:discoveryDTO(currentSnapshot(storedDiscovery,entry),this.catalog.pending.has(entry.provider))};
 }
 async status(){await this.queue;const worker=this.requireWorker();
  const [credentials,providers,catalog,defaults,defaultsVersion,revisions,discovery]=await Promise.all([worker.request('authList'),worker.request('providerList'),worker.request('models'),this.defaults(),this.recordVersion(),this.readRevisions(),this.readDiscovery()]);
  const models=this.projectModels(catalog,providers,revisions,discovery);
  this.catalog.schedule(revisions.sources,discovery.sources,providers.providers);
  const credentialBy=new Map((credentials?.credentials??[]).map(c=>[c.provider,c]));
  const sources=new Map();
  for(const entry of providers?.providers??[]){if(!text(entry.provider,64))continue;sources.set(entry.provider,this.sourceSummary(entry,credentialBy.get(entry.provider),revisions.sources[entry.provider],discovery.sources[entry.provider]));}
  for(const [provider,credential] of credentialBy){
   if(credential.hasAuth===false||sources.has(provider))continue;
   sources.set(provider,{provider,revision:revisions.sources[provider]?.revision??1,type:credential.type==='oauth'?'oauth':'api',baseUrl:'',credential:{configured:true,kind:credential.type==='oauth'?'oauth':'api-key'},models:[],discovery:discoveryDTO(discovery.sources[provider])});
  }
  const configured=models.length;
  return {sources:[...sources.values()],models,defaults,defaultsVersion,modelSync:await this.getModelSync(),login:this.loginStatus(),notice:configured?`目录模型 ${models.length} 个（自动发现、手动配置和内置目录均不代表推理授权）。保存默认模型后同步在线角色；忙会话在当前回合结束后应用，原会话身份保持。`:'尚无已配置凭据的目录模型：请登录账号、配置API源或刷新。凭据可用不代表服务端授权任何模型。'};
 }
 saveApi(payload){const p=validateApiSource(payload);return this.serial(async()=>{
  this.refuseMutationDuringLogin(p.provider);
  const worker=this.requireWorker();
  // Revision validation, credential resolution and the revision bump all live
  // inside this serialized section; the trusted worker resolves a retained
  // key against the very record it replaces.
  const revisions=await this.readRevisions();
  const [credentials,providers]=await Promise.all([worker.request('authList'),worker.request('providerList')]);
  const existing=(providers?.providers??[]).find(e=>e.provider===p.provider);
  if(p.operation==='create'){
   if(existing)fail('此Provider已有配置；请使用编辑或新的源ID，避免覆盖现有会话。');
   if((credentials?.credentials??[]).some(e=>e.provider===p.provider&&e.hasAuth!==false))fail('此Provider已有凭据；请使用新的源ID。');
  }else{
   if(!existing)fail('此源不存在；请刷新源列表后重试。');
   let current=revisions.sources[p.provider]?.revision;
   if(!Number.isInteger(current)){
    // Sources created before revisions existed adopt the revision status()
    // already reports, inside this same serialized boundary; later saves
    // advance from that initialized value.
    current=1;
    revisions.sources[p.provider]={revision:1,updatedAt:new Date().toISOString(),initializedFrom:'pre-existing-source'};
   }
   if(p.expectedRevision!==current)fail('此源已被其他修改更新；请刷新后重试，不覆盖他人改动。');
   if(p.operation==='update'&&p.credential.action==='keep'&&originOf(existing.baseUrl)!==originOf(p.baseUrl)&&p.credential.confirmNewOrigin!==true)fail('API地址来源已变化；保留原密钥复用到新地址需明确确认，或改为输入新密钥。');
  }
  const previous=revisions.sources[p.provider];
  const revision=(previous?.revision??0)+1;
  const modelPreferences=p.operation==='preferences';
  const identityChanged=!modelPreferences&&(!existing||p.credential.action==='replace'||existing.baseUrl.replace(/\/+$/,'')!==p.baseUrl||(existing.api??'openai-completions')!==p.api);
  const preferencesOnly=modelPreferences||(!identityChanged&&Object.keys(p.preferences).length>0&&isDeepStrictEqual(existing.models,p.models));
  const discovery=await this.readDiscovery();
  const priorCatalog=existing&&currentSnapshot(discovery.sources[p.provider],existing);
  const mode=p.preferences.discoveryMode??previous?.discoveryMode??'manual';
  if(!modelPreferences&&!p.models.length&&mode==='manual'&&(identityChanged||!priorCatalog?.models.some(m=>!m.nonChat)))fail('请提供模型或启用自动同步。');
  if(!preferencesOnly)await worker.request('providerUpsert',{provider:p.provider,baseUrl:p.baseUrl,api:p.api,...(p.credential.action==='replace'?{apiKey:p.credential.value}:{preserveApiKey:true,...(p.credential.confirmNewOrigin===true?{confirmNewOrigin:true}:{})}),models:p.models});
  const next={...previous,instanceId:previous?.instanceId??randomUUID(),revision,updatedAt:new Date().toISOString(),...p.preferences};
  next.sourceRevision=preferencesOnly?(previous.sourceRevision??previous.revision):revision;
  revisions.sources[p.provider]=next;
  await this.writeRevisions(revisions);
  if(modelPreferences){
   this.catalog.notify();
   return {saved:true,revision,source:this.sourceSummary(existing,credentials.credentials.find(c=>c.provider===p.provider),next,priorCatalog)};
  }
  if(identityChanged&&discovery.sources[p.provider]){
   delete discovery.sources[p.provider];await this.writeDiscovery(discovery);
  }
  let application={applied:0,pending:0,failed:[],sessions:[]};
  if(!preferencesOnly&&this.onSourceSaved){
   let awaitCatalog=this.rebind?.get(p.provider);
   if(identityChanged&&existing&&priorCatalog?.complete){
    awaitCatalog??=new Set();
    for(const model of priorCatalog.models)if(!model.nonChat)awaitCatalog.add(model.id);
   }
   if(awaitCatalog){
    for(const model of p.models)awaitCatalog.delete(model.id);
    if(awaitCatalog.size)(this.rebind??=new Map()).set(p.provider,awaitCatalog);
    else this.rebind?.delete(p.provider);
   }
   try{application=await this.onSourceSaved(p.provider,{revision,...(awaitCatalog?.size?{awaitCatalog}:{})})??application;}
   catch{
    // Persistence succeeded; report that live application could not be
    // confirmed instead of swallowing it behind saved:true.
    application={applied:0,pending:0,failed:[{message:'源已保存，但未能确认在线Agent已刷新；原会话保持，可重试保存源。',code:'PI_PROVIDER_APPLY_UNKNOWN'}],sessions:[]};
   }
  }
  const [afterProviders,afterCredentials]=await Promise.all([worker.request('providerList'),worker.request('authList')]);
  const saved=(afterProviders?.providers??[]).find(e=>e.provider===p.provider);
  if(!saved)fail('源保存后未出现在私有目录中；请刷新。');
  if(next.discoveryMode==='auto'&&(identityChanged||previous?.discoveryMode!=='auto'||!discovery.sources[p.provider])){
   void this.catalog.discover(p.provider,revision,true).catch(()=>{});
  }
  this.catalog.notify();
  return {saved:true,revision,source:this.sourceSummary(saved,(afterCredentials?.credentials??[]).find(c=>c.provider===p.provider),next,discovery.sources[p.provider]),application};
 });}
 saveDefaults(payload,options={}){
  const value=validateRoleDefaults(payload);
  return this.serial(async()=>{
   const version=await this.recordVersion();
   if(options.expectedVersion!==undefined&&options.expectedVersion!==version)throw Object.assign(Error('全局默认配置已变更，请刷新并重新核对。'),{code:'SETTINGS_CONFLICT'});
   const models=await this.models();
   const current=await this.defaults();
   for(const role of roles){
    const model=value[role].model;
    // Only changed selections are validated against the live catalog; an
    // unchanged stored default stays preservable even when the catalog
    // currently cannot list it.
    if(model.mode==='explicit'&&model.selector!==current[role].model.selector&&!models.some(m=>m.selector===model.selector))fail('所选模型不在当前已配置Pi目录中，请刷新。');
   }
   // Version is the digest of the raw record on every platform (see recordVersion).
   const serialized=JSON.stringify({schema:2,revision:randomUUID(),roles:value},null,2)+'\n';
   await this.writeRecord(this.file,serialized);
   let modelSync;
   try{modelSync=await this.onDefaultsSaved(value);}
   catch{modelSync={applied:0,pending:0,failed:[{code:'PI_DEFAULTS_APPLY_UNKNOWN',message:'默认配置已保存，在线应用结果未知。'}],sessions:[]};}
   return {saved:true,defaultsVersion:createHash('sha256').update(serialized).digest('hex'),modelSync};
  });
 }
 refreshCatalog(payload){return this.catalog.refresh(payload);}
 async discover(payload){
  if(!payload||typeof payload!=='object'||Array.isArray(payload))fail('发现请求无效。');
  if(payload.provider!==undefined){
   return this.catalog.discover(payload.provider,payload.expectedRevision);
  }
  // Draft discovery: the key is write-only for this one bounded listing
  // request and is never stored or echoed.
  if(Object.keys(payload).some(k=>!['baseUrl','api','credential'].includes(k))||!text(payload.baseUrl,2048))fail('草稿发现请求无效。');
  const credential=payload.credential;
  if(!credential||typeof credential!=='object'||credential.action!=='replace'||!text(credential.value,16384))fail('草稿发现需要一次性API密钥。');
  let url;try{url=new URL(payload.baseUrl);}catch{fail('请输入有效API地址。');}
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)fail('API地址须为无凭据和查询参数的HTTP(S)地址。');
  if(!['openai-completions','openai-responses','anthropic-messages'].includes(payload.api??'openai-completions'))fail('请选择支持的API协议。');
  const worker=this.requireWorker();
  const normalized=normalizeDiscoveryResult(await this.catalog.limited(()=>worker.request('providerDiscover',{baseUrl:url.href.replace(/\/+$/,''),api:payload.api??'openai-completions',apiKey:credential.value},{timeoutMs:40000})));
  return {...normalized,entitlement:'unknown',draftToken:randomUUID()};
 }
 remove(payload){if(!payload||Object.keys(payload).some(k=>!['provider','confirm'].includes(k))||!text(payload.provider,64)||payload.confirm!==payload.provider)fail('请输入完整源ID确认移除。');return this.serial(async()=>{
  this.refuseMutationDuringLogin(payload.provider);
  const provider=payload.provider;const defaults=await this.defaults();
  if(Object.values(defaults).some(s=>s.model.mode==='explicit'&&s.model.selector.startsWith(provider+'/'))||await this.isReferenced(provider))fail('此源仍被全局默认或已有会话引用，未移除。请先解除引用。');
  const worker=this.requireWorker();
  const credentials=await worker.request('authList');
  if((credentials?.credentials??[]).some(e=>e.provider===provider))await worker.request('authDisable',{provider});
  await worker.request('providerRemove',{provider});
  const [revisions,discovery]=await Promise.all([this.readRevisions(),this.readDiscovery()]);
  delete revisions.sources[provider];delete discovery.sources[provider];
  await Promise.all([this.writeRevisions(revisions),this.writeDiscovery(discovery)]);
  this.catalog.notify();
  return {removed:true};});}
 loginStatus(){if(!this.login)return null;const {id,state,output}=this.login;return {id,state,output};}
 /** Serialized-boundary guard: an active login may be about to store a
  * credential, so a queued native-key write, custom-source credential save or
  * removal for that provider (or any provider while the login's chooser is
  * open) must not race or clobber it. The worker re-checks independently. */
 refuseMutationDuringLogin(provider){
  const login=this.login;
  if(!login||login.state!=='running')return;
  if(login.provider&&provider!==undefined&&login.provider!==provider)return;
  fail('账号登录进行中；为避免覆盖登录刚保存的凭据，请先完成或取消登录，再修改源或密钥。');
 }
 async loginProviders(){
  const worker=this.requireWorker();
  const credentials=await worker.request('authList');
  return (credentials?.credentials??[]).filter(row=>row.oauthSupported===true).map(row=>({id:row.provider,name:text(row.name,200)?row.name:row.provider}));
 }

 /** Native Pi providers whose model definitions ship with the runtime and
  * accept desktop API-key setup (worker-derived capability, not a fixed list).
  * A stored OAuth subscription blocks a key write so a login is never
  * silently clobbered. */
 async nativeKeyProviders(){
  const worker=this.requireWorker();
  const credentials=await worker.request('authList');
  return (credentials?.credentials??[]).filter(row=>row.apiKeySetupSupported===true).map(row=>({id:row.provider,name:text(row.name,200)?row.name:row.provider,configured:row.hasAuth===true,credential:row.type==='oauth'?'oauth':row.type==='api_key'?'api-key':'none'}));
 }
 saveNativeKey(payload){
  if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).some(k=>!['provider','key'].includes(k))||!text(payload.provider,64)||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(payload.provider))fail('内置源密钥请求无效。');
  if(!text(payload.key,16384)||payload.key.trim()!==payload.key||/[\x00-\x1f\x7f]/.test(payload.key))fail('请输入有效API密钥。');
  const {provider,key}=payload;
  return this.serial(async()=>{
   this.refuseMutationDuringLogin(provider);
   const worker=this.requireWorker();
   const credentials=await worker.request('authList');
   const existing=(credentials?.credentials??[]).find(row=>row.provider===provider);
   if(existing?.type==='oauth')fail('此账号源已保存订阅登录；如需改用API密钥，请先在登录管理中退出该登录。');
   await worker.request('authSetKey',{provider,apiKey:key},{timeoutMs:60000});
   return {saved:true,provider,type:'api_key'};
  });
 }
 async startLogin(payload){
  if(!payload||Object.keys(payload).some(k=>k!=='provider')||payload.provider!==undefined&&(!text(payload.provider,64)||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(payload.provider)))fail('登录Provider无效。');
  if(this.login?.state==='running')fail('已有登录流程，请完成或取消。');
  const worker=this.requireWorker();await worker.acquire();
  const login={id:randomUUID(),state:'running',output:'',provider:payload.provider??null,pending:null,cleanup:null};
  this.login=login;
  login.timer=setTimeout(()=>{if(login.state!=='running')return;login.state='expired';login.pending=null;login.output='登录超时，已取消。';void worker.request('cancel',{}).catch(()=>{});},10*60*1000); // cleanup runs via the authLogin settlement below
  const onInteraction=interaction=>{
   if(login.state!=='running')return;
   if(login.provider&&interaction.provider&&interaction.provider!==login.provider)return;
   if(!interaction||typeof interaction.id!=='string')return;
   login.pending=interaction.kind==='url'?null:{...interaction};
   login.output=loginDisplay(renderInteraction(interaction))||'Waiting for authorization…';
  };
  const onStatus=status=>{
   if(login.state!=='running')return;
   if(status?.state==='done'){login.state='complete';login.pending=null;login.output=login.output||'登录完成。';}
   else if(status?.state==='error'){login.state='failed';login.pending=null;login.output='登录未完成。请重试；凭据和错误详情未回传。';}
   else return;
   login.cleanup?.();login.cleanup=null;
  };
  worker.events.on('interaction',onInteraction);worker.events.on('authStatus',onStatus);
  login.cleanup=()=>{clearTimeout(login.timer);worker.events.off('interaction',onInteraction);worker.events.off('authStatus',onStatus);};
  void worker.request('authLogin',login.provider?{provider:login.provider}:{},{timeoutMs:10*60*1000+15000})
   .then(()=>{if(login.state==='running'){login.state='complete';login.pending=null;login.output=login.output||'登录完成。';}})
   .catch(()=>{if(login.state==='running'){login.state='failed';login.pending=null;login.output='登录未完成。请重试；凭据和错误详情未回传。';}})
   .finally(()=>{login.cleanup?.();login.cleanup=null;});
  return this.loginStatus();
 }
 inputLogin(p){
  if(!p||Object.keys(p).some(k=>!['id','text'].includes(k))||p.id!==this.login?.id||this.login.state!=='running'||typeof p.text!=='string'||p.text.length>8192||/[\x00-\x1f\x7f]/.test(p.text))fail('登录输入无效或流程已结束。');
  const pending=this.login.pending;
  if(!pending||pending.kind==='url')fail('登录输入无效或流程已结束。');
  let value=p.text;
  if(pending.kind==='select'&&Array.isArray(pending.options)&&pending.options.length){
   const index=Number(p.text);
   const option=Number.isInteger(index)&&index>=1&&index<=pending.options.length?pending.options[index-1]:pending.options.find(option=>option.id===p.text);
   if(!option||typeof option.id!=='string')fail('请输入列表序号或选项ID。');
   value=option.id;
  }
  this.login.pending=null;
  void this.worker.respond(pending.id,{text:value}).catch(()=>{});
  return {sent:true};
 }
 async cancelLogin(p){
  if(!p||Object.keys(p).some(k=>k!=='id')||p.id!==this.login?.id)fail('登录流程无效。');
  this.login.state='cancelled';this.login.pending=null;this.login.output='登录已取消。';
  this.login.cleanup?.();this.login.cleanup=null;clearTimeout(this.login.timer);
  await this.worker.request('cancel',{}).catch(()=>{});
  return this.loginStatus();
 }
 async stop(){
  this.catalog.stop();
  if(this.login){
   this.login.cleanup?.();this.login.cleanup=null;clearTimeout(this.login.timer);
   this.login.state='cancelled';this.login=null;
  }
  await this.worker?.stop();
 }
}
