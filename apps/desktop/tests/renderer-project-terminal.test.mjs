import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import xterm from '@xterm/xterm';
import {setActionButton} from '../src/renderer/ui-actions.mjs';

const source=await readFile(new URL('../src/renderer/project-terminal-view.mjs',import.meta.url),'utf8');
const create=new Function('Terminal','FitAddon','ResizeObserver','setActionButton',source.split('\n').filter(line=>!line.startsWith('import ')).join('\n').replace('export async function','async function')+';return mountProjectTerminal;');
const tick=()=>new Promise(resolve=>setTimeout(resolve,2));
async function until(check){for(let i=0;i<500;i++){if(check())return;await tick();}assert.fail('Timed out waiting for terminal controller');}

async function harness(t,{cold=false,read}={}){
  const calls=[],events=new Map(),windowEvents=new Map(),timers=new Set();let terminal,sendInput;
  const win={matchMedia:()=>({matches:true}),navigator:{clipboard:{writeText:async()=>{}}},
    setTimeout(fn,ms){const id=setTimeout(()=>{timers.delete(id);fn();},ms);timers.add(id);return id;},
    requestAnimationFrame:()=>1,cancelAnimationFrame(){},addEventListener:(name,fn)=>windowEvents.set(name,fn),removeEventListener(){}};
  const doc={defaultView:win,hidden:false,querySelector:()=>null,hasFocus:()=>false,addEventListener(){},removeEventListener(){}};
  doc.createElement=()=>{const classes=new Set();return {ownerDocument:doc,dataset:{},clientWidth:640,clientHeight:480,children:[],classList:{add:(...names)=>names.forEach(name=>classes.add(name)),remove:(...names)=>names.forEach(name=>classes.delete(name)),toggle:(name,force)=>force===undefined?(classes.has(name)?(classes.delete(name),false):(classes.add(name),true)):(force?classes.add(name):classes.delete(name),force),contains:name=>classes.has(name)},setAttribute(){},removeAttribute(){},querySelector(selector){const match=/^:scope > \.([\w-]+)$/.exec(selector);if(!match)throw Error('Unsupported fixture selector: '+selector);return this.children.find(node=>node.classList?.contains(match[1]))??null;},append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},addEventListener(){},focus(){}};};
  doc.createElementNS=(_namespace,tag)=>doc.createElement(tag);
  const previousDocument=globalThis.document;globalThis.document=doc;
  const root=doc.createElement();
  class Terminal extends xterm.Terminal{
    constructor(options){super(options);terminal=this;}
    open(){}
    onData(fn){sendInput=fn;return super.onData(fn);}
    attachCustomKeyEventHandler(){}
  }
  class FitAddon{activate(){}fit(){}dispose(){}}
  class ResizeObserver{observe(){}disconnect(){}}
  t.after(()=>{windowEvents.get('beforeunload')?.();for(const timer of timers)clearTimeout(timer);globalThis.document=previousDocument;});
  const mount=create(Terminal,FitAddon,ResizeObserver,setActionButton);
  await mount({root,scope:{projectId:'project',viewId:'view'},subscribe:(name,fn)=>{events.set(name,fn);return()=>{};},invoke:async(op,args)=>{
    calls.push({op,args});let value={};
    if(op==='project-terminal.attach')value=cold&&!args.restart?{instanceId:null,status:'not-started'}:{instanceId:'shell-1',status:'running',shell:{name:'sh'}};
    if(op==='project-terminal.read'&&read)return read(args);
    if(op==='project-terminal.read')value={instanceId:'shell-1',status:'running',nextSeq:1,frames:args.afterSeq?[]:[{seq:1,data:'\x1b[32mREAL ANSI\x1b[0m\r\n'}]};
    return {ok:true,value};
  }});
  return {calls,root,events,terminal,input:sendInput,win,host:root.children[0]};
}

test('cold restore mounts a ready disconnected pane without explicit restart or commands',async t=>{
  const h=await harness(t,{cold:true});
  assert.equal(h.host.dataset.terminalState,'not-started');assert.equal(h.win.__nozeliReady,true);
  assert.equal(h.win.__nozeliUpdateState().blocked,false);
  assert.equal(h.calls.filter(c=>c.op==='project-terminal.attach').length,1);
  assert.equal(h.calls.find(c=>c.op==='project-terminal.attach').args.restart,undefined);
  assert.equal(h.calls.some(c=>c.op==='project-terminal.write'||c.op==='project-terminal.open'),false);
  assert.equal(h.host.children[0].children[2].dataset.terminalAction,'start');
  h.host.children[0].children[2].onclick();
  await until(()=>h.host.dataset.terminalState==='running');
  assert.equal(h.win.__nozeliUpdateState().blocked,true);
  assert.equal(h.calls.filter(c=>c.op==='project-terminal.attach').at(-1).args.restart,true);
});

test('real ANSI parser and bounded ordered input use exact terminal instance identity',async t=>{
  const h=await harness(t);await until(()=>h.terminal.buffer.active.getLine(0)?.translateToString(true)==='REAL ANSI');
  const text='汉😀'.repeat(5000);h.input(text);await h.events.get('session.flush')();
  const writes=h.calls.filter(c=>c.op==='project-terminal.write');assert.ok(writes.length>1);
  assert.equal(writes.map(c=>c.args.data).join(''),text);
  for(const {args} of writes){assert.equal(args.projectId,'project');assert.equal(args.viewId,'view');assert.equal(args.instanceId,'shell-1');assert.ok(Buffer.byteLength(args.data)<=16384);assert.equal('cwd' in args,false);assert.equal('command' in args,false);}
  h.events.get('workspace.control')({type:'transfer-hold',held:true});h.input('must-not-send');
  await h.events.get('session.flush')();assert.equal(h.calls.filter(c=>c.op==='project-terminal.write').length,writes.length);
  h.events.get('workspace.control')({type:'transfer-hold',held:false});
  assert.equal(h.calls.filter(c=>c.op==='project-terminal.attach').length,1);
});

test('exited shell drains its final page before offering a new shell',async t=>{
  const h=await harness(t,{read:({afterSeq})=>({ok:true,value:{instanceId:'shell-1',status:'exited',exitCode:7,nextSeq:2,frames:[{seq:afterSeq+1,data:afterSeq?'last':'first\r\n'}]}})});
  await until(()=>h.host.dataset.terminalState==='exited');
  assert.equal(h.win.__nozeliUpdateState().blocked,false);
  const [,status,action]=h.host.children[0].children;
  assert.equal(h.terminal.buffer.active.getLine(1).translateToString(true),'last');assert.match(status.textContent,/退出码 7/);
  assert.equal(action.dataset.terminalAction,'start');assert.ok(action.children.some(node=>node.textContent==='启动新 Shell'));
  action.onclick();await until(()=>h.calls.filter(c=>c.op==='project-terminal.attach').length===2);
  assert.equal(h.calls.filter(c=>c.op==='project-terminal.attach').at(-1).args.restart,true);
});

test('retrying a lost connection never requests replacement of the original shell',async t=>{
  let failed=false;
  const h=await harness(t,{read:()=>{
    if(!failed){failed=true;return {ok:false,error:{message:'连接已断开'}};}
    return {ok:true,value:{instanceId:'shell-1',status:'running',nextSeq:0,frames:[]}};
  }});
  await until(()=>h.host.dataset.terminalState==='error');const [,status,action]=h.host.children[0].children;
  assert.equal(action.dataset.terminalAction,'reconnect');action.onclick();await until(()=>h.host.dataset.terminalState==='running');
  assert.equal(h.calls.filter(c=>c.op==='project-terminal.attach').at(-1).args.restart,undefined);
  assert.equal(status.textContent,'');assert.equal(action.hidden,true);
});

test('loss of the live instance leaves the terminal waiting for explicit startup',async t=>{
  const h=await harness(t,{read:()=>({ok:true,value:{instanceId:null,status:'not-started',frames:[],nextSeq:0}})});
  await until(()=>h.host.dataset.terminalState==='not-started');
  assert.equal(h.terminal.options.disableStdin,true);
  assert.equal(h.host.children[0].children[2].hidden,false);
  assert.equal(h.calls.filter(c=>c.op==='project-terminal.attach').length,1);
});
