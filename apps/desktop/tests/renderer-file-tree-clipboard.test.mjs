import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import {treeMenuItems} from '../src/main/file-tree-menu.mjs';

const source=(await readFile(new URL('../src/renderer/file-tree-actions.mjs',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'').replace('export function mountFileTreeActions','function mountFileTreeActions');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture({targets,openAt,platform='linux'}={}){
  class Node {
    constructor(){this.dataset={};this.listeners={};this.children=[];this.attrs={};this.classList={contains:name=>name==='dir'&&this.directory,toggle(){},remove(){},add(){}};}
    setAttribute(name,value){this.attrs[name]=value;}
    getAttribute(name){return this.attrs[name];}
    append(...nodes){this.children.push(...nodes);}
    before(){} focus(){} select(){} close(){this.open=false;} showModal(){this.open=true;}
    addEventListener(name,fn){this.listeners[name]=fn;}
    querySelectorAll(){return [];}
    getBoundingClientRect(){return {left:0,bottom:20};}
    closest(selector){return selector==='button[data-path]'&&this.dataset.path!==undefined?this:null;}
  }
  const tree=new Node(),filter=new Node(),body=new Node(),more=new Node(),paste=new Node();
  let popup,project='p',clipboard={kind:'empty',generation:'0'},reads=0,refreshes=0;
  const requests=[],notices=[],calls=[];
  const document={getElementById:id=>id==='file-tree'?tree:filter,createElement:()=>new Node(),body};
  const selection=[];
  const context=vm.createContext({document,window:{nozeli:{platform}},CSS:{escape:v=>v},panelButton:()=>more,panelMenuPosition:()=>({}),treeMenuItems,mountContextMenu:()=>popup={visible:false,menu:Object.assign(new Node(),{querySelector:()=>paste}),isOpen(){return this.visible;},open(items,options){this.visible=true;this.options=options;this.items=items;paste.disabled=items.find(item=>item.id==='paste')?.enabled===false;}}});
  vm.runInContext(source+';globalThis.mount=mountFileTreeActions;',context);
  context.mount({targets,openAt,projectId:()=>project,invoke:async(name,args)=>{calls.push({name,args});if(name==='tree.clipboard.mark'){clipboard={kind:'internal',generation:'mark'};return {ok:true,value:{generation:'mark'}};}reads++;return {ok:true,value:clipboard};},perform:async request=>{requests.push(request);return fixtureState.result;},refresh:async()=>{refreshes++;},toast:value=>notices.push(value),selection:()=>selection,visibility:()=>({showHidden:false})});
  const dialog=body.children[0],form=dialog.children[0],description=form.children[1];
  const fixtureState={tree,paste,popup,requests,notices,calls,dialog,description,result:{ok:true,value:{items:[{name:'file.txt',ok:true}],files:['file.txt']}},set clipboard(value){clipboard=value;},set project(value){project=value;},get reads(){return reads;},get refreshes(){return refreshes;},node(path,directory=true){const n=new Node();n.dataset.path=path;n.directory=directory;return n;},key(node,key,meta=false){tree.listeners.keydown({target:node,key,ctrlKey:!meta,metaKey:meta,preventDefault(){},stopPropagation(){}});},menu(node){tree.listeners.contextmenu({target:node,preventDefault(){},clientX:1,clientY:2});},confirm(){form.onsubmit({preventDefault(){}});}};
  fixtureState.selection=selection;
  return fixtureState;
}
const external=(ticket='one',names=['file.txt'])=>({kind:'external',ticket,generation:ticket,items:names.map(name=>({name}))});

test('parent and child remain a multi-selection for rename and trash shortcuts',async()=>{
  for(const key of ['F2','Delete']){
    const f=fixture(),target=f.node('dir');
    f.selection.push('dir','dir/child');
    const press=()=>f.tree.listeners.keydown({target,key,preventDefault(){},stopPropagation(){}});
    press();await tick();
    assert(!f.dialog.open);assert.deepEqual(f.requests,[]);
    f.selection.pop();press();await tick();
    assert.equal(f.dialog.open,true);
  }
});

test('menu reads clipboard asynchronously; paste rereads and confirms the actual ticket names',async()=>{
  const f=fixture(),folder=f.node('dest');f.clipboard=external();f.menu(folder);
  assert.equal(f.paste.disabled,true);await tick();assert.equal(f.paste.disabled,false);
  f.clipboard=external('two',['new folder','文档.txt']);f.popup.options.run('paste');await tick();
  assert.equal(f.reads,2);assert.match(f.description.textContent,/new folder、文档.txt → dest/);
  f.confirm();await tick();assert.deepEqual(JSON.parse(JSON.stringify(f.requests)),[{projectId:'p',action:'import',ticket:'two',target:'dest'}]);assert.equal(f.refreshes,1);
});

test('new external clipboard replaces a stale internal cut without deleting external sources',async()=>{
  const f=fixture(),file=f.node('source.txt',false);f.key(file,'x');await tick();
  assert.equal(f.calls[0].name,'tree.clipboard.mark');assert.equal(f.calls[0].args.projectId,'p');
  f.clipboard=external();f.key(f.tree,'v',true);await tick();f.confirm();await tick();
  assert.equal(f.requests[0].action,'import');assert.equal(f.requests[0].target,'');assert.equal(Object.hasOwn(f.requests[0],'source'),false);
});

test('internal cross-project cut remains a move when generation matches',async()=>{
  const f=fixture();f.result={ok:true,value:{}};f.key(f.node('source.txt',false),'x');await tick();f.project='other';f.key(f.node('dest'),'v');await tick();f.confirm();await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(f.requests)),[{projectId:'other',sourceProjectId:'p',action:'cut',source:'source.txt',target:'dest'}]);
});

test('external partial completion reports failures and refreshes completed items',async()=>{
  const f=fixture();f.clipboard=external('partial',['good','bad']);f.result={ok:true,value:{items:[{name:'good',ok:true},{name:'bad',ok:false,error:{message:'already exists'}}],files:['good']}};
  f.key(f.tree,'v');await tick();f.confirm();await tick();assert.equal(f.refreshes,1);assert.match(f.notices.at(-1),/1\/2.*bad.*already exists/);assert.match(f.notices.at(-1),/源文件未删除/);
});

test('project switch during confirmation cancels paste; busy ignores duplicate shortcuts',async()=>{
  const f=fixture();f.clipboard=external();f.key(f.tree,'v');await tick();f.key(f.tree,'v');assert.equal(f.reads,1);f.project='other';f.confirm();await tick();assert.equal(f.requests.length,0);assert.match(f.notices.at(-1),/项目已切换/);
});

test('failed import refreshes without claiming success and releases busy',async()=>{
  const f=fixture();f.clipboard=external();f.result={ok:false,error:{message:'clipboard changed'}};f.key(f.tree,'v');await tick();f.confirm();await tick();assert.equal(f.refreshes,1);assert.equal(f.notices.at(-1),'clipboard changed');f.key(f.tree,'v');await tick();assert.equal(f.reads,2);
});

test('editable controls keep their native paste behavior',async()=>{
  const f=fixture();let prevented=false;
  f.tree.listeners.keydown({target:{closest:selector=>selector.startsWith('input')?{}:null},key:'v',ctrlKey:true,preventDefault(){prevented=true;},stopPropagation(){}});
  await tick();assert.equal(prevented,false);assert.equal(f.calls.length,0);assert.equal(f.requests.length,0);
});

test('mixed cut uses top-level roots once, reports partial failure and retries only remaining files',async()=>{
  const f=fixture();f.selection.push('dir/child','a.txt','dir','dir','dir/nested/file');
  f.menu(f.node('dir/child',false));
  assert(!f.popup.items.some(item=>['trash','rename','label','permissions'].includes(item.id)));
  f.selection.length=0;
  f.popup.options.run('cut');await tick();
  assert.deepEqual([...f.calls[0].args.paths],['a.txt','dir']);
  f.key(f.node('dest'),'v');await tick();
  Object.defineProperty(f,'result',{get:()=>f.requests.length===2?{ok:false,error:{message:'同名冲突'}}:{ok:true}});
  f.confirm();await tick();assert.match(f.notices.at(-1),/1\/2.*dir.*同名冲突.*不会回滚/);
  f.key(f.node('dest'),'v');await tick();f.confirm();await tick();
  assert.deepEqual(f.requests.map(request=>request.source),['a.txt','dir','dir']);
});

test('only the root exposes Quick Open; file and folder commands fit their target',()=>{
  const f=fixture();
  const menu=node=>{f.menu(node);return f.popup.items.map(item=>item.id);};
  const root=menu(f.tree);assert(root.includes('quickOpen'));assert(!root.includes('trash'));
  const file=menu(f.node('a',false));assert(file.includes('permissions'));assert(!file.includes('quickOpen'));
  for(const id of ['open','openWith','label'])assert(file.includes(id));
  const placements=f.popup.items.find(item=>item.id==='openWith').children;
  for(const id of ['right','bottom','window','openExternal'])assert(placements.some(item=>item.id===id));
  const dir=menu(f.node('folder'));assert(dir.includes('createFile'));assert(!dir.includes('permissions'));
});

test('opening in a designated group keeps the original project and file',async()=>{
  const opened=[];
  const f=fixture({targets:()=>[{id:'g2',label:'阅读'}],openAt:(path,target)=>opened.push({path,target})});
  f.menu(f.node('dir/a.txt',false));
  const location=f.popup.items.find(item=>item.id==='openWith').children.find(item=>item.label?.includes('阅读'));
  await f.popup.options.run(location.id);
  assert.deepEqual(opened,[{path:'dir/a.txt',target:'group:g2'}]);
  f.project='another';await f.popup.options.run(location.id);
  assert.equal(opened.length,1);
});

test('a selected folder with a selected descendant still confirms hiding its one effective root',async()=>{
  const f=fixture();f.selection.push('dir','dir/note.txt');f.menu(f.node('dir'));
  assert.match(f.popup.menu.getAttribute('aria-label'),/2 项/);
  const action=f.popup.options.run('hide');
  assert(f.dialog.open);assert.match(f.description.textContent,/dir → 当前项目/);
  f.dialog.oncancel({preventDefault(){}});await action;
  assert.deepEqual(f.notices,[]);assert.deepEqual(f.calls,[]);
});

test('a single-item menu cannot acquire additional clipboard sources while open',async()=>{
  const f=fixture();f.menu(f.node('one.txt',false));
  f.selection.push('one.txt','two.txt');await f.popup.options.run('copy');
  assert.deepEqual([...f.calls.find(call=>call.name==='tree.clipboard.mark').args.paths],['one.txt']);
});

test('Windows Delete cannot bypass disabled trash',async()=>{
  const f=fixture({platform:'win32'}),target=f.node('test.txt',false);
  f.tree.listeners.keydown({target,key:'Delete',preventDefault(){},stopPropagation(){}});
  await tick();assert(!f.dialog.open);assert.deepEqual(f.requests,[]);
});
