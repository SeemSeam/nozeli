import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createProjectSwitches,requireProjectSwitch} from '../src/renderer/project-switches.mjs';

const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
function fixture(){
  let tail=Promise.resolve(),project='source',draft='source unsaved',ready=true;
  const log=[],saved=new Map(),pending=[],errors=[],gates=new Map(),started=new Map();
  const schedule=action=>{const result=tail.then(action);tail=result.catch(()=>{});return result;};
  const switches=createProjectSwitches({schedule,current:()=>project,ready:()=>ready,onPending:id=>pending.push(id),onError:error=>errors.push(error),
    async transition(id,intent){
      log.push(['start',id,project]);started.get(id)?.resolve();
      const source=project,sourceDraft=draft;
      const gate=gates.get(id);if(gate)await gate.promise;
      if(gate?.failure)return gate.failure;
      saved.set(source,sourceDraft);log.push(['save',source,sourceDraft]);
      if(!intent.isCurrent())return {ok:false,error:{code:'PROJECT_SWITCH_SUPERSEDED'}};
      project=id;draft=saved.get(id)||'';ready=true;
      log.push(['bind',id]);return {ok:true,projectId:id};
    }});
  return {switches,log,saved,pending,errors,schedule,
    block(id,failure){const gate=deferred();gate.failure=failure;gates.set(id,gate);const entry=deferred();started.set(id,entry);return {entered:entry.promise,release:gate.resolve};},
    get project(){return project;},get draft(){return draft;},set draft(value){draft=value;},set ready(value){ready=value;}};
}

test('rapid requests while a source save is blocked retain only latest destination',async()=>{
  const f=fixture(),gate=f.block('A');
  const a=f.switches.request('A');await gate.entered;
  const b=f.switches.request('B'),c=f.switches.request('C');
  assert.equal((await b).error.code,'PROJECT_SWITCH_SUPERSEDED');
  assert.deepEqual(f.log,[['start','A','source']]);
  assert.equal(f.pending.at(-1),'C');
  gate.release();
  assert.equal((await a).error.code,'PROJECT_SWITCH_SUPERSEDED');
  assert.deepEqual(await c,{ok:true,projectId:'C'});
  assert.equal(f.project,'C');assert.equal(f.saved.get('source'),'source unsaved');
  assert.deepEqual(f.log.filter(row=>row[0]==='bind'),[['bind','C']]);
  assert.equal(f.log.some(row=>row[1]==='B'),false);
  assert.equal(f.pending.at(-1),null);
});

test('requests queued before an action slot starts replace that slot without replay',async()=>{
  const f=fixture(),hold=deferred();
  void f.schedule(()=>hold.promise);
  const a=f.switches.request('A'),b=f.switches.request('B'),c=f.switches.request('C');
  hold.resolve();
  assert.equal((await a).error.code,'PROJECT_SWITCH_SUPERSEDED');
  assert.equal((await b).error.code,'PROJECT_SWITCH_SUPERSEDED');
  assert.equal((await c).ok,true);
  assert.deepEqual(f.log.filter(row=>row[0]==='start'),[['start','C','source']]);
});

test('unrelated edit slots retain ordering before the next destination',async()=>{
  const f=fixture(),gate=f.block('A');
  const a=f.switches.request('A');await gate.entered;
  const edit=f.schedule(()=>{f.draft='new source edit';f.log.push(['edit',f.project]);});
  const c=f.switches.request('C');gate.release();
  await a;await edit;await c;
  assert.equal(f.saved.get('source'),'new source edit');
  assert.deepEqual(f.log.filter(row=>['edit','bind'].includes(row[0])),[['edit','source'],['bind','C']]);
});

test('save failure cancels pending destination and allows an explicit writable-source retry',async()=>{
  const f=fixture(),failure={ok:false,error:{code:'COMPOSING',message:'composition still active'}},gate=f.block('A',failure);
  const a=f.switches.request('A');await gate.entered;
  const c=f.switches.request('C');gate.release();
  assert.equal((await a).error.code,'PROJECT_SWITCH_SUPERSEDED');
  assert.deepEqual(await c,failure);
  assert.equal(f.project,'source');assert.equal(f.draft,'source unsaved');
  assert.equal(f.pending.at(-1),null);
  f.draft='recoverable after failure';
  const retried=await f.switches.request('C');assert.equal(retried.ok,true);
  assert.equal(f.saved.get('source'),'recoverable after failure');
});

test('binding refusal cancels pending work without treating it as a completed switch',async()=>{
  const f=fixture(),failure={ok:false,error:{code:'FLUSH_FAILED',message:'native source refused'}},gate=f.block('A',failure);
  const a=f.switches.request('A');await gate.entered;
  const b=f.switches.request('B'),c=f.switches.request('C');gate.release();
  await a;await b;assert.deepEqual(await c,failure);
  assert.equal(f.project,'source');assert.equal(f.saved.size,0);
  assert.equal(f.pending.at(-1),null);
  assert.deepEqual(f.log,[['start','A','source']]);
});

test('duplicate active destination shares completion and returning to current cancels pending',async()=>{
  const f=fixture(),gate=f.block('A');
  const a=f.switches.request('A');await gate.entered;
  const duplicate=f.switches.request('A');
  const b=f.switches.request('B');
  const back=f.switches.request('source');
  gate.release();
  assert.equal((await a).error.code,'PROJECT_SWITCH_SUPERSEDED');
  assert.equal((await duplicate).error.code,'PROJECT_SWITCH_SUPERSEDED');
  assert.equal((await b).error.code,'PROJECT_SWITCH_SUPERSEDED');
  assert.equal((await back).ok,true);assert.equal(f.project,'source');
  assert.equal(f.draft,'source unsaved');
  assert.equal(f.log.filter(row=>row[0]==='start').length,1);
});

test('current is a no-op only after ready and failed same-project load remains retryable',async()=>{
  const f=fixture();
  await f.switches.request('source');assert.equal(f.log.length,0);
  f.ready=false;
  await f.switches.request('source');assert.equal(f.log.filter(row=>row[0]==='start').length,1);
});

test('programmatic consumers cannot continue target tasks after supersession',async()=>{
  const f=fixture(),gate=f.block('A'),tasks=[];
  const action=requireProjectSwitch(f.switches.request('A')).then(()=>tasks.push('play A'));
  // Attach the rejection assertion before releasing asynchronous work.
  const cancelled=assert.rejects(action,{code:'PROJECT_SWITCH_SUPERSEDED'});
  await gate.entered;const c=f.switches.request('C');gate.release();
  await cancelled;await c;assert.deepEqual(tasks,[]);
});

test('draft identities remain isolated over repeated destination visits',async()=>{
  const f=fixture();
  await f.switches.request('A');assert.equal(f.draft,'');f.draft='A draft';
  await f.switches.request('C');assert.equal(f.draft,'');f.draft='C draft';
  await f.switches.request('source');assert.equal(f.draft,'source unsaved');
  await f.switches.request('A');assert.equal(f.draft,'A draft');
  assert.equal(f.saved.get('C'),'C draft');
});

test('successful committed receipt cannot replay delayed target tasks after a newer rail intent',async()=>{
  const f=fixture(),hold=deferred(),tasks=[];
  const receipt=await requireProjectSwitch(f.switches.request('A'));
  assert.deepEqual(receipt,{ok:true,projectId:'A'});
  // The consumer already has success, but its queued work is delayed by an
  // unrelated operation. A new rail intent must invalidate that work now,
  // even though A remains the committed project until B gets its action slot.
  void f.schedule(()=>hold.promise);
  const consumer=f.schedule(()=>{
    if(f.project!=='A'||f.switches.pending())return;
    tasks.push('open A file/report');
  });
  const b=f.switches.request('B');
  assert.equal(f.project,'A');assert.equal(f.switches.pending(),'B');
  hold.resolve();await consumer;await b;
  assert.deepEqual(tasks,[]);assert.equal(f.project,'B');
});

test('unknown storage outcome reports the source retention failure without switching or replaying pending work',async()=>{
  const f=fixture(),failure={ok:false,error:{code:'STORAGE_RESULT_UNKNOWN',message:'storage outcome requires reconciliation'}},gate=f.block('A',failure);
  const a=f.switches.request('A');await gate.entered;
  const latest=f.switches.request('C');gate.release();
  assert.equal((await a).error.code,'PROJECT_SWITCH_SUPERSEDED');
  assert.deepEqual(await latest,failure);
  assert.equal(f.project,'source');assert.equal(f.draft,'source unsaved');
  assert.deepEqual(f.log,[['start','A','source']]);
  assert.deepEqual(f.errors,[failure.error]);assert.equal(f.switches.pending(),null);
});

test('a thrown retention error is presented once and does not strand the next explicit switch',async()=>{
  let project='source',fail=true;const errors=[];
  const switches=createProjectSwitches({schedule:action=>Promise.resolve().then(action),current:()=>project,ready:()=>true,onError:error=>errors.push(error),transition:async id=>{
    if(fail)throw Object.assign(Error('source cannot be retained'),{code:'FLUSH_FAILED'});
    project=id;return {ok:true,projectId:id};
  }});
  assert.equal((await switches.request('A')).error.code,'FLUSH_FAILED');
  assert.equal(project,'source');assert.equal(errors.length,1);assert.equal(switches.pending(),null);
  fail=false;assert.equal((await switches.request('B')).ok,true);assert.equal(project,'B');assert.equal(errors.length,1);
});

for(const rejected of [false,true])test(`unentered scheduling slot (${rejected?'rejection':'refusal'}) settles the latest request without replay`,{timeout:1000},async()=>{
  let project='source',first=true;
  let release;const gate=new Promise((resolve,reject)=>{release=rejected?reject:resolve;});
  const error={code:'UI_FAILED',message:'cannot hold input'},failure={ok:false,error},errors=[],transitions=[];
  const switches=createProjectSwitches({schedule:action=>{if(!first)return action();first=false;return gate;},current:()=>project,ready:()=>true,onError:e=>errors.push(e),transition:async id=>{transitions.push(id);project=id;return {ok:true,projectId:id};}});
  const a=switches.request('A'),b=switches.request('B'),duplicate=switches.request('B');
  release(rejected?Object.assign(Error(error.message),error):failure);
  assert.equal((await a).error.code,'PROJECT_SWITCH_SUPERSEDED');
  assert.deepEqual(await Promise.all([b,duplicate]),[failure,failure]);
  assert.deepEqual(errors,[error]);assert.equal(switches.pending(),null);assert.equal(project,'source');assert.deepEqual(transitions,[]);
  assert.equal((await switches.request('B')).ok,true);assert.deepEqual(transitions,['B']);
});

// Load the actual welcome renderer under Node, omitting the stylesheet only.
const startUrl=new URL('../src/renderer/guided-demo.mjs',import.meta.url);
const startSource=(await readFile(startUrl,'utf8')).replace("import './guided-demo.css';",'')
  .replace(/from '(\.[^']+)'/g,(_,path)=>'from '+JSON.stringify(new URL(path,startUrl).href));
const {createStartPage,mountStartResume}=await import('data:text/javascript;base64,'+Buffer.from(startSource).toString('base64'));

function welcome(t){
  const previous={document:globalThis.document,window:globalThis.window};
  t.after(()=>{for(const [key,value] of Object.entries(previous))if(value===undefined)delete globalThis[key];else globalThis[key]=value;});
  function element(tag){
    return {tag,ownerDocument:document,dataset:{},children:[],attributes:{},className:'',classList:{add(){},toggle(){}},
      append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}},
      replaceChildren(...nodes){this.children=[];this.append(...nodes);},
      after(node){node.parent=this.parent;this.parent.children.splice(this.parent.children.indexOf(this)+1,0,node);},
      remove(){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;},
      get isConnected(){return this===document.body||Boolean(this.parent?.isConnected);},
      setAttribute(key,value){this.attributes[key]=String(value);},removeAttribute(key){delete this.attributes[key];},
      querySelector(selector){
        for(const node of this.children){
          if('#'+node.id===selector||'.'+node.className===selector)return node;
          const child=node.querySelector(selector);if(child)return child;
        }
        return null;
      }};
  }
  globalThis.window={location:{href:'file:///renderer/index.html'}};
  globalThis.document={createElement:element,createElementNS:(_,tag)=>element(tag),addEventListener(){}};
  document.body=element('body');
  const scope={role:'shell',projectId:null},page=createStartPage({start:()=>assert.fail('unexpected demo')});
  document.body.append(page);
  const resume=mountStartResume(page,{scope,toast:assert.fail});
  const actions=page.querySelector('.guided-start-actions');
  return {scope,page,resume,actions,entries:()=>actions.children.filter(node=>'startResume' in node.dataset)};
}

test('welcome offers one explicitly named real recent project, without replaying or replacing the welcome page',async t=>{
  const {page,resume,actions,entries,scope}=welcome(t),calls=[];
  const activate=id=>{calls.push(id);return {ok:true};};
  const project={id:'real',name:'课题 <A>',available:true};
  const excluded=[null,{...project,id:' '},{...project,name:''},{...project,available:undefined},
    {...project,lastOpenedAt:''},{...project,available:false},{...project,removed:true},{...project,demo:true},{...project,source:'demo-fixture'}];
  const pictures=page.querySelector('.guided-start-features');
  for(const rows of [undefined,[],excluded]){resume.setRecentProjects(rows,activate);assert.equal(entries().length,0);}
  resume.setRecentProjects([project],undefined);assert.equal(entries().length,0);
  scope.role='detached';resume.setRecentProjects([project],activate);assert.equal(entries().length,0);
  scope.role='shell';resume.setRecentProjects([...excluded,project,{...project,id:'older',name:'旧项目'}],activate);
  const [entry]=entries();
  assert.equal(entries().length,1);assert.equal(entry.textContent,'继续项目：课题 <A>');
  assert.equal(actions.children[0].autofocus,true);assert.equal(actions.children[1],entry);
  assert.equal(page.querySelector('.guided-start-features'),pictures);assert.equal(pictures.children.length,4);
  resume.setRecentProjects([project],activate);assert.equal(entries()[0],entry);assert.deepEqual(calls,[]);
  await entry.onclick();assert.deepEqual(calls,['real']);
  resume.setRecentProjects([{...project,available:false}],activate);assert.equal(entries().length,0);
  await entry.onclick();assert.deepEqual(calls,['real']);
});

test('welcome cannot replace a pending switch or open twice; stale failures cannot remove a newer same-name choice',async t=>{
  const {scope,page,resume,entries}=welcome(t),f=fixture(),calls=[];
  const a={id:'A',name:'同名',available:true,rootDisplay:'/甲/同名'},b={...a,id:'B',rootDisplay:'/乙/同名'};
  const activate=id=>{calls.push(id);return f.switches.request(id);};
  resume.setBusy(true);resume.setRecentProjects([a,b],activate);
  const [first]=entries();assert.equal(first.disabled,true);await first.onclick();assert.deepEqual(calls,[]);
  assert.match(first.textContent,/甲\/同名/);assert.equal(first.title,a.rootDisplay);
  assert.equal(page.querySelector('.guided-start-primary').disabled,true);
  resume.setBusy(false);
  const failure={ok:false,error:{code:'PROJECT_ROOT_MISSING'}},gate=f.block('A',failure);
  const flight=first.onclick();await gate.entered;
  assert.equal(first.disabled,true);assert.equal(page.querySelector('#start-demo-entry').disabled,true);
  await first.onclick();resume.setRecentProjects([b],activate);
  const [second]=entries();assert.notEqual(first,second);assert.equal(second.disabled,true);await second.onclick();
  gate.release();await flight;
  assert.deepEqual(calls,['A']);assert.equal(entries()[0],second);assert.equal(second.disabled,false);
  await first.onclick();scope.projectId='bound';await second.onclick();scope.projectId=null;
  assert.deepEqual(calls,['A']);await second.onclick();assert.equal(f.project,'B');assert.deepEqual(calls,['A','B']);
  page.remove();await second.onclick();assert.deepEqual(calls,['A','B']);
});

test('a project lost since refresh is not silently retried or replaced with the next project',async t=>{
  const {entries,resume}=welcome(t),calls=[];
  resume.setRecentProjects(['A','B'].map(id=>({id,name:id,available:true})),id=>{
    calls.push(id);return {ok:false,error:{code:'PROJECT_SWITCH_FAILED'}};
  });
  const [entry]=entries();await entry.onclick();await entry.onclick();
  assert.deepEqual(calls,['A']);assert.equal(entries().length,0);
});

test('empty project offers file search only where browsing is supported',t=>{
  welcome(t);let focused=0;
  for(const compact of [false,true]){
    const project={id:'A'},pane=createStartPage({project,compact,browse:()=>focused++});
    const buttons=pane.querySelector('.guided-start-actions').children;
    assert.deepEqual(buttons.map(node=>node.textContent),['查找项目文件']);buttons[0].onclick();
    assert.equal(createStartPage({project,compact}).querySelector('.guided-start-actions'),null);
  }
  assert.equal(focused,2);
});
