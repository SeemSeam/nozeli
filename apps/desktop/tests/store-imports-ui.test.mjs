import test from 'node:test';
import assert from 'node:assert/strict';
import {mountStoreImports} from '../src/renderer/store-imports.mjs';

// The real import controller builds its entire subtree with DOM methods.
function element(tag){
 const node={tag,dataset:{},children:[],hidden:false,disabled:false,open:false,
  setAttribute(key,value){this[key]=value;},focus(){document.activeElement=this;},
  append(...children){for(const child of children){if(typeof child!=='string')child.parent=this;this.children.push(child);}},
  replaceChildren(){this.children=[];},
  get textContent(){return this.children.map(c=>typeof c==='string'?c:c.textContent).join('');},
  set textContent(value){this.children=[String(value)];},
  matches(selector){
   if(selector.startsWith('.'))return this.className===selector.slice(1);
   const attr=/^\[data-([\w-]+)(?:="([^"]*)")?\](:not\(:disabled\))?$/.exec(selector);
   if(!attr)return tag===selector;
   const value=this.dataset[attr[1].replace(/-([a-z])/g,(_,c)=>c.toUpperCase())];
   return value!==undefined&&(attr[2]===undefined||value===attr[2])&&(!attr[3]||!this.disabled);
  },
  querySelectorAll(selector){return this.children.flatMap(c=>typeof c==='string'?[]:[...(c.matches(selector)?[c]:[]),...c.querySelectorAll(selector)]);},
  querySelector(selector){return this.querySelectorAll(selector)[0]??null;}
 };
 return node;
}
const source={id:'local',name:'本地示例',status:'skills-only'};
const reading={id:'read',name:'阅读',sourceId:'local',compatibility:'compatible',originalPreview:'原文：逐段阅读。'};
const companion={id:'extra',name:'带附件',sourceId:'local',compatibility:'analysis-only',resources:[{kind:'file',count:1}],reason:'有配套资源，仅可分析。',originalPreview:'原文：参见附表。'};
const blocked={id:'large',name:'超限',sourceId:'local',compatibility:'blocked',reason:'超过大小限制'};
const portable={id:'read',sourceId:'local',name:'阅读',compatibility:'compatible',skillId:'reader',version:'v1',digest:'digest',preview:'拟安装：摘要附出处。'};
const locator={workId:'work',objectId:'accepted',relPath:'deliverable/SKILL.md'};
const library=enabled=>[{id:'reader',name:'阅读',version:'v1',sourceId:'local',description:'摘要',roles:[{id:'worker',name:'Worker',enabled}]}];
const ok=value=>({ok:true,value});
function fixture(t,{project='A',openAnalysis,beforeSave}={}){
 const previous=globalThis.document;
 globalThis.document={createElement:element};
 t.after(()=>{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;});
 const host=element('section'),calls=[],messages=[];
 const saved=new Map([['A',{sshAlias:'old',partition:'base',allowJobWrites:true}]]);
 const handlers={
  sources:()=>[source,{id:'other',name:'其他来源',status:'unverified'}],
  scan:()=>({scanId:'s1',candidates:[reading,companion,blocked]}),
  analyze:({candidateIds})=>({proposalId:'p1',candidates:candidateIds.map(id=>id==='read'?portable:companion)}),
  list:()=>library(false),enable:()=>library(true),install:()=>library(false),
  capacityConfig:({projectId})=>saved.get(projectId)??null,
  saveCapacityConfig:({projectId,config})=>{saved.set(projectId,config);return config;},
  prepareMigration:()=>({}),reviewedList:()=>[locator],reviewed:()=>({proposalId:'accepted',candidates:[{...portable,isPreview:true}]})
 };
 const failures=new Map();
 const invoke=async(channel,params)=>{
  calls.push([channel,structuredClone(params)]);
  const action=channel.slice('store.imports.'.length);
  if(action==='saveCapacityConfig'&&beforeSave)await beforeSave(params);
  if(failures.has(action))return {ok:false,error:{message:failures.get(action)}};
  return ok(handlers[action](params));
 };
 const controller=mountStoreImports(host,{invoke,getProjectId:()=>project,openAnalysis:openAnalysis??(async()=>message=>messages.push(message)),search:{value:'',addEventListener(){}}});
 const mode=next=>controller.setMode(next);
 const change=id=>{project=id;controller.setMode('',true);mode('discover');};
 const find=(key,value)=>host.querySelector(`[data-${key}${value===undefined?'':`="${value}"`}]`);
 const button=action=>find('import-action',action);
 const active=node=>{
  assert(node,'control must be present');
  for(let parent=node;parent;parent=parent.parent){assert(!parent.hidden&&!parent.disabled,`unavailable ${parent.tag}`);if(parent.tag==='details')assert(parent.open);}
  return node;
 };
 const click=action=>active(button(action)).onclick();
 const toggle=(key,value)=>{const node=active(find(key,value));node.checked=!node.checked;node.onchange();};
 const enter=(key,value)=>{const node=active(find(key));node.value=value;node.oninput();};
 const connection=async()=>{host.querySelector('.store-advanced').open=true;await click('capacityConfig');assert(host.querySelector('.store-advanced').open);};
 const scan=async()=>{await click('sources');toggle('import-source','local');await click('scan');};
 mode('discover');
 return {host,calls,messages,failures,mode,change,find,button,click,toggle,enter,connection,scan,dirtyProject:controller.dirtyProject,discardProject:controller.discardProject};
}

test('connection edits survive steps and failed save, but only explicit save applies them to the original project',async t=>{
 const {host,calls,failures,mode,change,find,button,click,toggle,enter,connection,scan}=fixture(t);
 const values=()=>[find('capacity-alias').value,find('capacity-partition').value,find('capacity-allow-writes').checked];
 assert(!host.querySelector('.store-advanced').open);await connection();assert.deepEqual(values(),['old','base',true]);
 enter('capacity-alias',' new ');assert.equal(find('capacity-allow-writes').checked,false);
 toggle('capacity-allow-writes');enter('capacity-partition',' queue ');assert.equal(find('capacity-allow-writes').checked,false);
 toggle('capacity-allow-writes');assert(button('removeCapacityConfig').disabled);assert.match(host.textContent,/编辑尚未生效/);
 await scan();assert.deepEqual(values(),[' new ',' queue ',true]);
 toggle('import-analysis-candidate','read');await click('analyze');await click('reselect');assert.deepEqual(values(),[' new ',' queue ',true]);
 mode('library');await new Promise(resolve=>setImmediate(resolve));mode('discover');
 assert.match(button('capacityConfig').textContent,/继续编辑/);await connection();assert.deepEqual(values(),[' new ',' queue ',true]);
 assert(!calls.some(([op])=>op==='store.imports.saveCapacityConfig'));
 failures.set('saveCapacityConfig','保存失败');await click('saveCapacityConfig');assert.match(host.textContent,/保存失败/);assert.deepEqual(values(),[' new ',' queue ',true]);
 assert.match(host.textContent,/已保存：old · base/);failures.clear();
 mode('');change('B');await connection();assert.deepEqual(values(),['','',false]);assert.doesNotMatch(host.textContent,/有未保存编辑/);
 enter('capacity-alias','b-only');change('A');await connection();assert.deepEqual(values(),[' new ',' queue ',false]);
 await click('saveCapacityConfig');assert.deepEqual(calls.at(-1),['store.imports.saveCapacityConfig',{projectId:'A',config:{sshAlias:'new',partition:'queue',allowJobWrites:false}}]);
 assert.deepEqual(values(),['new','queue',false]);assert(!button('removeCapacityConfig').disabled);
 enter('capacity-alias','discard');await click('discardCapacityDraft');assert.deepEqual(values(),['new','queue',false]);
 change('B');await connection();assert.deepEqual(values(),['b-only','',false]);
});

test('a successful save settles after leaving the store without clearing another project’s draft',async t=>{
 let release;const wait=new Promise(resolve=>{release=resolve;});
 const f=fixture(t,{beforeSave:()=>wait});await f.connection();f.enter('capacity-alias','new-a');
 const saving=f.click('saveCapacityConfig');f.mode('');assert.equal(f.dirtyProject(),'A');
 f.change('B');await f.connection();f.enter('capacity-alias','new-b');assert.equal(f.dirtyProject(),'A');
 release();await saving;assert.equal(f.dirtyProject(),'B');assert.equal(f.find('capacity-alias').value,'new-b');
 f.change('A');await f.connection();assert.equal(f.find('capacity-alias').value,'new-a');assert(f.button('discardCapacityDraft').hidden);
 f.change('B');f.host.querySelector('.store-advanced').open=true;
 await f.click('discardCapacityDraft');assert.equal(f.dirtyProject(),null);await f.connection();assert.equal(f.find('capacity-alias').value,'');
});

test('a pending write blocks update even without edits; its receipt does not erase later input',async t=>{
 let release;const wait=new Promise(resolve=>{release=resolve;});
 const f=fixture(t,{beforeSave:()=>wait});await f.connection();assert.equal(f.dirtyProject(),null);
 const saving=f.click('saveCapacityConfig');assert.equal(f.dirtyProject(),'A');assert(f.button('saveCapacityConfig').disabled);
 f.enter('capacity-alias','next');assert(f.button('discardCapacityDraft').disabled);release();await saving;
 assert.equal(f.dirtyProject(),'A');assert.equal(f.find('capacity-alias').value,'next');assert.match(f.host.textContent,/已保存：old · base/);
 await f.click('saveCapacityConfig');assert.equal(f.dirtyProject(),null);assert.match(f.host.textContent,/已保存：next · base/);
});

test('failed save on another page remains recoverable and can be discarded without a successful reload',async t=>{
 let release;const wait=new Promise(resolve=>{release=resolve;});
 const f=fixture(t,{beforeSave:()=>wait});await f.connection();f.enter('capacity-partition','queue');
 f.failures.set('saveCapacityConfig','无法保存连接');const saving=f.click('saveCapacityConfig');f.mode('library');release();await saving;
 assert.equal(f.dirtyProject(),'A');f.mode('discover');assert.match(f.host.textContent,/无法保存连接/);
 await f.connection();assert.equal(f.find('capacity-partition').value,'queue');
 f.mode('');f.mode('discover');f.failures.set('capacityConfig','无法加载连接');await f.connection();
 await f.click('discardCapacityDraft');assert.equal(f.dirtyProject(),null);
});

test('permanent reset detaches an old receipt and preserves unrelated and replacement drafts',async t=>{
 let release;const wait=new Promise(resolve=>{release=resolve;});
 const f=fixture(t,{beforeSave:()=>wait});await f.connection();f.enter('capacity-alias','old-a');
 const saving=f.click('saveCapacityConfig');f.change('B');await f.connection();f.enter('capacity-alias','keep-b');
 f.discardProject('A');assert.equal(f.dirtyProject(),'B');assert.equal(f.find('capacity-alias').value,'keep-b');
 f.change('A');await f.connection();f.enter('capacity-alias','replacement');release();await saving;
 assert.equal(f.find('capacity-alias').value,'replacement');assert.doesNotMatch(f.host.textContent,/已保存：old-a/);
 f.discardProject('B');assert.equal(f.dirtyProject(),'A');f.discardProject('A');assert.equal(f.dirtyProject(),null);
 assert.equal(f.find('capacity-alias'),null);assert.doesNotMatch(f.host.textContent,/有未保存编辑/);
});

test('only selected originals are sent by ID; role changes revoke project enablement, a no-change return preserves it',async t=>{
 const {host,calls,failures,find,button,click,toggle,scan}=fixture(t);
 await scan();assert.equal(find('import-source'),null);assert.match(host.textContent,/来源：本地示例/);
 assert.match(host.textContent,/只统计数量和类型，不发送内容/);assert(find('import-analysis-candidate','large').disabled);assert(button('analyze').disabled);
 assert.deepEqual(host.querySelectorAll('pre').map(n=>n.textContent),[reading.originalPreview,companion.originalPreview]);
 toggle('import-analysis-candidate','read');toggle('import-analysis-candidate','extra');await click('analyze');
 assert.deepEqual(calls.at(-1),['store.imports.analyze',{projectId:'A',scanId:'s1',candidateIds:['read','extra']}]);
 assert.deepEqual(host.querySelectorAll('pre').map(n=>n.textContent),[reading.originalPreview,portable.preview,companion.originalPreview]);
 assert.equal(find('import-candidate','extra'),null);assert.match(host.textContent,/有配套资源，仅可分析/);
 toggle('import-candidate','read');assert(button('install').disabled);assert(find('import-enable').disabled);
 toggle('import-role','worker');toggle('import-enable');await click('editSources');await click('keepSources');
 assert(find('import-role','worker').checked);assert(find('import-enable').checked);
 toggle('import-role','frontdesk');assert.equal(find('import-enable').checked,false);
 toggle('import-enable');failures.set('install','写入被拒绝');await click('install');assert.match(host.textContent,/写入被拒绝/);assert(find('import-enable').checked);
 assert.deepEqual(calls.at(-1),['store.imports.install',{projectId:'A',proposalId:'p1',grants:[{candidateId:'read',roles:['worker','frontdesk']}],enable:true}]);
 await click('reselect');assert(find('import-analysis-candidate','read').checked);await click('analyze');
 assert.equal(find('import-candidate','read').checked,false);assert(button('install').disabled);assert.equal(find('import-enable').checked,false);
 toggle('import-candidate','read');toggle('import-role','worker');toggle('import-enable');await click('editSources');toggle('import-source','other');
 assert.equal(button('keepSources'),null);assert.equal(button('install'),null);assert.equal(find('import-analysis-candidate'),null);
 await click('scan');assert.deepEqual(calls.at(-1),['store.imports.scan',{projectId:'A',sourceIds:['local','other']}]);
 assert(button('analyze').disabled);assert.equal(find('import-analysis-candidate','read').checked,false);
});

for(const leave of ['cancel','change project'])test(`pending assistant open cannot send after ${leave}`,async t=>{
 let release;const pending=new Promise(resolve=>{release=resolve;});
 const {calls,host,click,toggle,change,scan}=fixture(t,{openAnalysis:()=>pending});
 await scan();toggle('import-analysis-candidate','read');const sending=click('analyze');assert.match(host.textContent,/尚未发送/);
 if(leave==='cancel'){await click('cancelAnalysis');assert.match(host.textContent,/已取消，未发送/);}else change('B');
 release(()=>{});await sending;assert(!calls.some(([op])=>op==='store.imports.analyze'));
});

test('no-project import grants only a role; enabling it later targets the chosen project and version',async t=>{
 const {host,calls,find,button,click,toggle,mode,change,scan}=fixture(t,{project:null});
 assert.equal(button('capacityConfig'),null);assert.equal(button('reviewedList'),null);
 await scan();toggle('import-analysis-candidate','read');await click('analyze');
 assert.equal(find('import-enable'),null);toggle('import-candidate','read');toggle('import-role','worker');await click('install');
 assert.deepEqual(calls.at(-1),['store.imports.install',{proposalId:'p1',grants:[{candidateId:'read',roles:['worker']}],enable:false}]);
 change('lesson');mode('library');await new Promise(resolve=>setImmediate(resolve));assert.match(host.textContent,/本项目未启用/);
 await click('enable');assert.deepEqual(calls.at(-1),['store.imports.enable',{projectId:'lesson',id:'reader',version:'v1',role:'worker'}]);assert.match(host.textContent,/本项目已启用/);
});

test('migration preparation sends no draft or job, and reviewed installation requires its own preview and grants',async t=>{
 const {host,calls,messages,connection,enter,click,button,toggle}=fixture(t);
 await connection();enter('capacity-alias','not-saved');await click('prepareMigration');
 assert.deepEqual(calls,[['store.imports.capacityConfig',{projectId:'A'}],['store.imports.prepareMigration',{projectId:'A'}]]);
 assert.match(messages.at(-1),/尚未派工/);await click('reviewedList');await click('reviewed');
 assert.deepEqual(calls.at(-1),['store.imports.reviewed',{projectId:'A',...locator}]);assert.match(host.textContent,/安装时将再次核对/);
 assert.equal(host.querySelector('pre').textContent,portable.preview);assert(button('install').disabled);
 toggle('import-candidate','read');toggle('import-role','worker');await click('reselect');await click('reviewed');assert(button('install').disabled);
 toggle('import-candidate','read');toggle('import-role','worker');await click('install');
 assert.deepEqual(calls.at(-1),['store.imports.install',{projectId:'A',proposalId:'accepted',grants:[{candidateId:'read',roles:['worker']}],enable:false}]);
 assert.match(host.textContent,/有未保存编辑/);
});
