import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

const ttl=2*60*60*1000, retry=5*60*1000;
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=200&&id.trim()===id&&!id.startsWith('!')&&!/[\x00-\x1f\x7f]/.test(id);
const invalid=message=>{throw Object.assign(Error(message),{code:'SETTINGS_INVALID'});};
export const customId=id=>typeof id==='string'&&/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(id)&&!['constructor','prototype'].includes(id);
const descriptions={
 DISCOVERY_NETWORK:'模型列表请求超时或网络不可用。',DISCOVERY_MALFORMED:'模型列表格式异常。',
 DISCOVERY_TOO_LARGE:'模型列表超过大小限制。',DISCOVERY_TRUNCATED:'模型数量超过目录限制。',
 DISCOVERY_PAGINATION:'模型列表分页不完整。',DISCOVERY_UNAUTHORIZED:'模型列表访问未授权，请检查源认证。',
 DISCOVERY_RATE_LIMITED:'模型列表请求受限，请稍后重试。',DISCOVERY_LISTING_UNSUPPORTED:'服务不支持模型列表，请手动添加。',
 DISCOVERY_EMPTY:'服务返回空列表，保留上次结果；再次完整返回空列表将清空动态项。',
 DISCOVERY_ENDPOINT:'服务暂时无法提供模型列表。'
};
function failure(code){
 if(!Object.hasOwn(descriptions,code))code='DISCOVERY_ENDPOINT';
 return {status:code==='DISCOVERY_LISTING_UNSUPPORTED'?'unsupported':'failed',complete:false,models:[],error:{code,message:descriptions[code]}};
}
export function normalizeDiscoveryResult(result){
 const base={fetchedAt:new Date().toISOString(),protocol:result?.protocol};
 if(result?.status!=='succeeded')return {...base,...failure(result?.error?.code)};
 if(result.complete===false)return {...base,...failure('DISCOVERY_PAGINATION')};
 if(!Array.isArray(result.models)||result.models.length>1000)return {...base,...failure('DISCOVERY_MALFORMED')};
 const models=[];
 for(const row of result.models){
  if(!validId(row?.id))return {...base,...failure('DISCOVERY_MALFORMED')};
  const model={id:row.id,metadataSource:'service'};
  if(validId(row.name))model.name=row.name;
  for(const field of ['images','reasoning','nonChat'])if(typeof row[field]==='boolean')model[field]=row[field];
  for(const field of ['contextWindow','maxTokens'])if(Number.isInteger(row[field])&&row[field]>0&&row[field]<=10_000_000)model[field]=row[field];
  models.push(model);
 }
 return {...base,status:'succeeded',complete:true,models};
}
function fresh(time,limit){const age=Date.now()-Date.parse(time);return age>=0&&age<limit;}
function due(stored){
 if(!stored)return true;
 if(stored.status==='succeeded')return !fresh(stored.lastSucceededAt,ttl);
 if(stored.status==='unsupported'||stored.error?.code==='DISCOVERY_UNAUTHORIZED')return false;
 return !fresh(stored.fetchedAt,Math.min(ttl,retry*2**Math.min(5,(stored.failures??1)-1)));
}
export function currentSnapshot(stored,entry){
 if(!stored||stored.binding!==entry.binding||stored.protocol!==(entry.api??'openai-completions'))return null;
 if(!Array.isArray(stored.models)||stored.models.length>1000||stored.models.some(m=>!validId(m?.id)))return null;
 return stored.complete===true||!stored.models.length?stored:null;
}
export function discoveryDTO(stored,refreshing=false){
 if(!stored)return {status:'none',refreshing};
 const stale=stored.complete&&(stored.status!=='succeeded'||!fresh(stored.lastSucceededAt,ttl));
 return {status:stale?'stale':stored.status,refreshing,protocol:stored.protocol,fetchedAt:stored.lastSucceededAt??stored.fetchedAt,
  lastAttemptAt:stored.fetchedAt,models:stored.models,added:stored.added??[],removed:stored.removed??[],catalogRevision:stored.catalogRevision,
  ...(stored.error?{error:stored.error}:{})};
}
function snapshot(previous,result,identity){
 const {provider,instanceId,...key}=identity;
 const old=previous?.models??[];
 const catalogRevision=previous?.catalogRevision??0;
 if(result.complete&&!result.models.length&&old.length&&previous.error?.code!=='DISCOVERY_EMPTY')Object.assign(result,failure('DISCOVERY_EMPTY'));
 if(!result.complete)return {...key,...result,complete:previous?.complete===true,models:old,catalogRevision,
  lastSucceededAt:previous?.lastSucceededAt,failures:(previous?.failures??0)+1};
 const before=new Map(old.map(m=>[m.id,m])),after=new Map(result.models.map(m=>[m.id,m]));
 const added=[...after.keys()].filter(id=>!before.has(id)),removed=[...before.keys()].filter(id=>!after.has(id));
 const changed=added.length||removed.length||result.models.some(m=>!isDeepStrictEqual(m,before.get(m.id)));
 return {...key,...result,lastSucceededAt:result.fetchedAt,added,removed,catalogRevision:changed?catalogRevision+1:catalogRevision};
}

// Only identity capture and publication share the settings transaction. The
// list RPC and the concurrency queue must never hold the configuration lock.
export class ProviderCatalog {
 constructor(settings,notify){
  this.settings=settings;this.notify=notify;this.pending=new Map();this.slots=3;this.waiting=[];
 }
 async limited(fn){
  if(this.slots)this.slots--;else await new Promise(resolve=>this.waiting.push(resolve));
  try{if(!this.stopped)return await fn();}
  finally{if(this.waiting.length)this.waiting.shift()();else this.slots++;}
 }
 start(){
  const tick=()=>{void this.background().catch(()=>{});};
  this.timer=setInterval(tick,retry);this.timer.unref();tick();
 }
 stop(){this.stopped=true;clearInterval(this.timer);}
 async background(){
  const {sources}=await this.settings.readRevisions();
  if(this.stopped||!Object.values(sources).some(s=>s.discoveryMode==='auto'))return;
  const cache=await this.settings.readDiscovery();
  this.schedule(sources,cache.sources);
 }
 schedule(sources,cache,providers){
  if(this.stopped)return;
  for(const [provider,source] of Object.entries(sources)){
   if(source.discoveryMode!=='auto'||this.pending.has(provider))continue;
   const entry=providers?.find(p=>p.provider===provider);
   if(providers&&!entry||!due(entry?currentSnapshot(cache[provider],entry):cache[provider]))continue;
   void this.discover(provider,source.revision,true).catch(()=>{});
  }
 }
 async discover(provider,expectedRevision,conditional=false){
  if(!customId(provider)||!Number.isSafeInteger(expectedRevision))invalid('发现请求无效。');
  const host=this.settings;
  const key=await host.serial(async()=>{
   const revisions=await host.readRevisions();
   const current=revisions.sources[provider];
   if((current?.revision??1)!==expectedRevision)invalid('此源已被其他修改更新；请刷新后重试。');
   if(conditional===true&&current?.discoveryMode!=='auto')return;
   const entry=(await host.requireWorker().request('providerList')).providers.find(p=>p.provider===provider);
   if(!entry)invalid('此源尚未保存；请先保存源后再发现模型。');
   if(!current?.instanceId){
    revisions.sources[provider]={...current,revision:expectedRevision,instanceId:randomUUID()};
    await host.writeRevisions(revisions);
   }
   const previous=currentSnapshot((await host.readDiscovery()).sources[provider],entry);
   if(conditional&&!due(previous))return;
   return {provider,revision:expectedRevision,instanceId:revisions.sources[provider].instanceId,binding:entry.binding,protocol:entry.api??'openai-completions'};
  });
  if(!key||this.stopped)return;
  const flight=this.pending.get(provider);
  if(flight&&isDeepStrictEqual(flight.key,key))return flight.promise;
  const promise=this.limited(()=>this.fetch(key)).finally(()=>{
   if(this.pending.get(provider)?.promise===promise){this.pending.delete(provider);if(!this.stopped)this.notify();}
  });
  this.pending.set(provider,{key,promise});
  return promise;
 }
 async fetch(key){
  const host=this.settings,worker=host.requireWorker();
  const {provider,revision,instanceId,binding,protocol}=key;
  // A queued request may have been cancelled, edited or recreated while
  // waiting for a network slot. The worker checks the binding again at send.
  const active=(await host.readRevisions()).sources[provider];
  if(this.stopped||active?.revision!==revision||active.instanceId!==instanceId)invalid('源已变更，已取消旧的发现请求。');
  let raw;
  try{raw=await worker.request('providerDiscover',{provider,binding},{timeoutMs:40000});}
  catch{raw=failure('DISCOVERY_NETWORK');}
  const result=normalizeDiscoveryResult(raw);
  if(result.complete&&result.protocol!==protocol)Object.assign(result,failure('DISCOVERY_MALFORMED'));
  result.protocol=protocol;
  return host.serial(async()=>{
   const current=(await host.readRevisions()).sources[provider];
   if(this.stopped||current?.revision!==revision||current.instanceId!==instanceId)invalid('源已变更，已丢弃旧的发现结果。');
   const entry=(await worker.request('providerList')).providers.find(p=>p.provider===provider);
   if(!entry||entry.binding!==binding)invalid('源认证已变更，请重新刷新。');
   const cache=await host.readDiscovery();
   cache.sources[provider]=snapshot(currentSnapshot(cache.sources[provider],entry),result,key);
   await host.writeDiscovery(cache);
   if(result.complete)await host.resumeSource(provider,result.models);
   return {...result,entitlement:'unknown',provider,sourceRevision:revision};
  });
 }
 async refresh({scope='all',provider,strategy='online'}={}){
  if(!['all','source','native'].includes(scope)||!['online','online-if-uncached'].includes(strategy)||(scope==='source'&&!customId(provider)))invalid('模型刷新范围无效。');
  const host=this.settings,worker=host.requireWorker();
  const [{providers},{credentials},revisions]=await Promise.all([worker.request('providerList'),worker.request('authList'),host.readRevisions()]);
  const jobs=[];
  if(scope!=='native')for(const entry of providers){
   const source=revisions.sources[entry.provider];
   if(scope==='source'?provider!==entry.provider:source?.discoveryMode!=='auto')continue;
   const conditional=strategy==='online'?false:scope==='source'?'explicit':true;
   const job=this.discover(entry.provider,source?.revision??1,conditional);
   jobs.push(scope==='source'?job:job.catch(error=>{
    if(error.code!=='SETTINGS_INVALID')throw error;
    // A concurrent edit supersedes this request, not the rest of the batch.
    return host.readRevisions().then(latest=>{
     const current=latest.sources[entry.provider];
     if(current?.revision===source?.revision&&current?.instanceId===source?.instanceId)throw error;
    });
   }));
  }
  const native=credentials.filter(c=>c.hasAuth===true&&!providers.some(p=>p.provider===c.provider)).map(c=>c.provider);
  let nativeRefreshError;
  if(scope==='source'&&!jobs.length)invalid('此自定义源不存在。');
  if(scope!=='source'&&native.length&&strategy==='online'){
   this.nativeFlight??=this.limited(()=>worker.request('nativeCatalogRefresh',{providers:native},{timeoutMs:40000})).finally(()=>{this.nativeFlight=null;});
   jobs.push(this.nativeFlight.then(response=>{
    if(response.providers.some(row=>row.status==='failed'))nativeRefreshError='部分内置源刷新失败，已保留本地目录。';
    this.notify();
   }).catch(()=>{nativeRefreshError='内置源刷新失败，已保留本地目录。';}));
  }
  await Promise.all(jobs);
  return {...await host.status(),...(nativeRefreshError?{nativeRefreshError}:{})};
 }
}
