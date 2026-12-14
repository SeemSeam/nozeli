import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {mountDocumentComparison} from '../src/renderer/document-comparison.mjs';
import {mountLocalWindow,defaultLocalWindowView} from '../src/renderer/local-window.mjs';
import {nativeDiscussionEnvironment} from '../src/renderer/review-discussion-environment.mjs';
import {startReviewDOM} from './native-review-dom.fixture.mjs';

// Match the shared transcript fixture: bundle renderer/CSS dependencies before
// installing the DOM double so browser capability detection stays isolated.
const rendererRoot=path.resolve(import.meta.dirname,'../src/renderer');
const bundleDir=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-review-renderer-'));
let reviewDOM;
after(async()=>{await reviewDOM?.close();await fs.rm(bundleDir,{recursive:true,force:true});});
function browserTest(name,run,viewport){test(name,async()=>{reviewDOM??=await startReviewDOM(bundleDir);await reviewDOM.run(run,viewport);});}
browserTest('Worker platform shortcuts send once and preserve Tab, Esc and IME',async t=>{
 for(const platform of ['Linux','macOS']){
 Object.defineProperty(navigator,'userAgentData',{configurable:true,value:{platform}});
 const f=report(t,{options:{discussionHost:true,workMode:true},handle:async op=>op==='managed.review.discussion.send'?{ok:true,value:{accepted:true}}:op==='managed.review.discussion.read'?{ok:true,value:{...reviewReading(),canQueue:true}}:null});await f.surface.ready;
 const input=f.root.querySelector('[data-review-instruction]');const sends=()=>f.calls.filter(([op])=>op==='managed.review.discussion.send');
 const enter=platform==='macOS'?'Return':'Enter';
 const press=(key,options)=>input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...options}));
 const fill=text=>{input.value=text;input.dispatchEvent(new Event('input',{bubbles:true}));};
 assert.ok(input.matches(':placeholder-shown'));
 assert.equal(input.placeholder,`${enter} 发送 · Shift + ${enter} 换行 · ↑↓ 历史 · Tab 排队 · Esc 后按 Tab 移焦`);
 fill('Original Worker question');
 assert.equal(f.surface.updateState().dirty,true);
 assert.equal(press('Enter',{shiftKey:true}),true);assert.equal(press('Enter',{ctrlKey:true}),true);assert.equal(press('Enter',{metaKey:true}),true);assert.equal(press('Enter',{altKey:true}),true);
 input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
 assert.equal(f.surface.updateState().reasonCode,'composition');
 assert.equal(press('Enter'),true);input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
 assert.equal(press('Enter',{keyCode:229}),true);assert.equal(press('Enter',{repeat:true}),false);
 assert.equal(press('Tab',{shiftKey:true}),true);assert.equal(press('Escape'),false);assert.equal(press('Tab'),true);
 await paintReview();assert.equal(sends().length,0);assert.equal(input.value,'Original Worker question');
 assert.equal(press('Enter'),false);
 for(let i=0;i<30&&input.value;i++)await paintReview();
 assert.equal(sends().length,1);assert.equal(sends()[0]?.[1].text,'Original Worker question');assert.equal(sends()[0]?.[1].lane,'next');assert.ok(input.matches(':placeholder-shown'));
 assert.equal(f.surface.updateState().dirty,false);
 fill('Ordinary queue draft');const send=f.root.querySelector('[data-review-action=send]');
 for(let i=0;i<30&&send.disabled;i++)await paintReview();
 assert.equal(press('Tab'),false);
 for(let i=0;i<30&&input.value;i++)await paintReview();
 assert.deepEqual(sends().map(([,request])=>[request.text,request.lane]),[['Original Worker question','next'],['Ordinary queue draft','normal']]);
 f.surface.destroy();f.root.remove();
 }
});

browserTest('Worker discussion recalls its own sent inputs with the arrow keys and keeps the draft',async t=>{
 const older={id:'older-input',jobId:'round-a',sequence:1,speaker:'user',source:'host',target:'work-a',text:'First question asked here'};
 const newer={id:'newer-input',jobId:'round-b',sequence:2,speaker:'user',source:'host',target:'work-a',text:'Second question asked here'};
 const f=report(t,{options:{discussionHost:true,workMode:true},handle:async op=>op==='managed.review.discussion.read'?{ok:true,value:reviewReading([older,newer])}:null});
 await f.surface.ready;await f.surface.show();
 const input=f.surface.localWindow.node.querySelector('[data-review-instruction]');
 const press=key=>input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
 input.value='unsent draft';input.dispatchEvent(new Event('input',{bubbles:true}));await paintReview();
 assert.equal(press('ArrowUp'),false);assert.equal(input.value,'Second question asked here');assert.equal(input.selectionStart,input.value.length,'the caret follows the recalled text');
 press('ArrowUp');assert.equal(input.value,'First question asked here');
 press('ArrowDown');assert.equal(input.value,'Second question asked here');
 press('ArrowDown');assert.equal(input.value,'unsent draft');
 assert.ok(input.placeholder.includes('↑↓ 历史'));
 assert.equal(f.calls.filter(([op])=>op.endsWith('.send')).length,0,'recalling never sends anything');
 f.surface.destroy();f.root.remove();
});

browserTest('a draft save failure leaves Tab available for keyboard navigation',async t=>{
 const f=report(t,{options:{discussionHost:true,workMode:true},handle:async op=>{
  if(op==='managed.review.discussion.read')return {ok:true,value:{...reviewReading(),canQueue:true}};
  if(op==='managed.review.instruction.save')return {ok:false,error:{code:'REVIEW_DRAFT_CONFLICT',message:'conflict'}};
 }});
 await f.surface.ready;
 const input=by(f.root)('reviewInstruction');input.value='Keep this draft';input.dispatchEvent(new Event('input'));
 await assert.rejects(f.surface.save(),{code:'REVIEW_DRAFT_CONFLICT'});
 assert.equal(input.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true})),true);
 assert.equal(input.value,'Keep this draft');
 assert.equal(f.calls.some(([op])=>op.endsWith('.send')),false);
});

browserTest('Worker next-turn input stays retractable during host maintenance',async t=>{
 window.__workspaceScope={role:'review-discussion',viewId:'review-window',generation:1,geometry:{bounds:{x:0,y:0,width:innerWidth,height:innerHeight},origin:{x:0,y:0},zoomFactor:1,epoch:1}};
 let queueItems=[{id:'next-1',lane:'next',text:'My waiting message'}],latestObjectId='publication-a',revision=1;
 const f=report(t,{options:{discussionHost:true,workMode:true},handle:async(op,payload)=>{
  if(op==='workspace.reviewDiscussion.bounds')return {ok:true,value:{sequence:payload.sequence}};
  if(op==='managed.work.chat.read'||op==='managed.review.discussion.read')return {ok:true,value:{...reviewReading(),latestObjectId,revision,queued:queueItems.length,queueItems,canSend:false,canQueue:true,canDispatch:revision===2,reasons:revision===1?['HOST_MAINTENANCE']:[]}};
  if(op==='managed.work.chat.retract'){assert.equal(payload.queueId,'next-1');assert.equal(payload.revision,2);queueItems=[];return {ok:true,value:{}};}
 }});
 await f.surface.ready;
 await f.surface.show();
 const action='[data-review-action="queue-retract"]',retract=f.surface.localWindow.node.querySelector(action);
 assert.equal(retract.disabled,false);assert.equal(retract.getAttribute('aria-label'),'撤回：My waiting message');
 latestObjectId='publication-b';revision=2;queueItems=[{...queueItems[0],bindingStale:true}];await f.surface.refresh();
 const root=f.surface.localWindow.node,staleRetract=root.querySelector(action);
 assert.equal(staleRetract.disabled,false);assert.match(staleRetract.parentElement.textContent,/待重新确认/);
 assert.equal(root.querySelector('[data-review-action="queue-dispatch"]'),null);
 await staleRetract.onclick();assert.equal(root.querySelector(action),null);
delete window.__workspaceScope;
});

browserTest('Worker chat keeps sending while report handback waits and rechecks after confirmation',async t=>{
 window.__workspaceScope={role:'review-discussion',viewId:'review-window',generation:1,geometry:{bounds:{x:0,y:0,width:innerWidth,height:innerHeight},origin:{x:0,y:0},zoomFactor:1,epoch:1}};
 const value=structuredClone(review);value.files[0].draft={revision:7,textDigest:'human-digest'};
 let canHandBackDrafts=false;
 const f=report(t,{value,options:{discussionHost:true,workMode:true,confirm:async()=>{canHandBackDrafts=false;return true;}},handle:async(op,payload)=>{
  if(op==='workspace.reviewDiscussion.bounds')return {ok:true,value:{sequence:payload.sequence}};
  if(op==='managed.work.chat.read'||op==='managed.review.discussion.read')return {ok:true,value:{...reviewReading(),revision:1,canSubmit:true,canHandBackDrafts}};
 }});
 await f.surface.ready;
 await f.surface.show();
 const buttons=all(f.surface.localWindow.node),input=buttons.find(node=>Object.hasOwn(node.dataset,'reviewInstruction'));
 input.value='Preserve my instructions';input.dispatchEvent(new Event('input'));
 const handback=buttons.find(node=>node.dataset.reviewAction==='return-drafts');
 assert.equal(buttons.find(node=>node.dataset.reviewAction==='send').disabled,false);assert.equal(handback.disabled,true);
 canHandBackDrafts=true;await f.surface.refresh();assert.equal(handback.disabled,false);
 await handback.onclick();assert.equal(input.value,'Preserve my instructions');
 assert.equal(f.calls.some(([op])=>op.endsWith('.send')),false);
delete window.__workspaceScope;
});

browserTest('task chat restores Enter after recovery and leaves parked input for explicit dispatch',async t=>{
 window.__workspaceScope={role:'review-discussion',viewId:'review-window',generation:1,geometry:{bounds:{x:0,y:0,width:innerWidth,height:innerHeight},origin:{x:0,y:0},zoomFactor:1,epoch:1}};
 let blocked=true;
 const f=report(t,{options:{discussionHost:true,workMode:true},handle:async(op,payload)=>{
  if(op==='workspace.reviewDiscussion.bounds')return {ok:true,value:{sequence:payload.sequence}};
  if(op==='managed.work.chat.read')return {ok:true,value:{...reviewReading(),revision:3,canSubmit:!blocked,canSend:!blocked,canQueue:true,canDispatch:!blocked,
   queued:1,queueItems:[{id:'waiting',lane:'normal',text:'保留的输入'}],reasons:blocked?['CHAT_EFFECT_UNKNOWN']:[]}};
  if(op==='managed.work.chat.send')return {ok:true,value:{accepted:true}};
  return null;
 }});
 await f.surface.ready;await f.surface.show();await paintReview();
 const root=f.surface.localWindow.node,input=root.querySelector('[data-review-instruction]'),status=root.querySelector('[data-review-queue]');
 const dispatch=()=>root.querySelector('[data-review-action=queue-dispatch]');
 assert.equal(dispatch(),null);assert.match(status.textContent,/上轮执行效果待核对/);assert.match(input.placeholder,/^(Enter|Return) 排队/);
 blocked=false;await f.surface.refresh();await paintReview();
 assert.equal(dispatch().disabled,false);assert.match(input.placeholder,/^(Enter|Return) 发送/);assert.match(input.placeholder,/Tab 排队/);
 assert.equal(/待核对|任务恢复前/.test(status.textContent),false);
 for(const key of ['Enter','Tab']){
  input.value='输入 '+key;input.dispatchEvent(new Event('input',{bubbles:true}));
  input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  for(let i=0;i<30&&input.value;i++)await paintReview();
  assert.equal(input.value,'');
 }
 assert.deepEqual(f.calls.filter(([op])=>op==='managed.work.chat.send').map(([,p])=>[p.text,p.lane]),[['输入 Enter','next'],['输入 Tab','normal']]);
 assert.equal(f.calls.some(([op])=>op==='managed.work.chat.dispatch'),false);
 delete window.__workspaceScope;
});

browserTest('an accepted but disconnected queue reports the hold without suggesting a resend',async t=>{
 window.__workspaceScope={role:'review-discussion',viewId:'review-window',generation:1,geometry:{bounds:{x:0,y:0,width:innerWidth,height:innerHeight},origin:{x:0,y:0},zoomFactor:1,epoch:1}};
 const f=report(t,{options:{discussionHost:true,workMode:true},handle:async(op,payload)=>{
  if(op==='workspace.reviewDiscussion.bounds')return {ok:true,value:{sequence:payload.sequence}};
  if(op==='managed.work.chat.read')return {ok:true,value:{...reviewReading(),revision:3,canDispatch:true,queued:1,queueItems:[{id:'waiting',lane:'normal',text:'Waiting'}]}};
  if(op==='managed.work.chat.dispatch')return {ok:true,value:{accepted:true,executionDisposition:{kind:'connection-required'}}};
  return null;
 }});
 await f.surface.ready;await f.surface.show();await paintReview();
 const root=f.surface.localWindow.node;await root.querySelector('[data-review-action=queue-dispatch]').onclick();await paintReview();
 const status=root.querySelector('[data-review-instruction-status]');assert.equal(status.hidden,false);assert.match(status.textContent,/无需重新发送/);
 assert.ok(root.querySelector('[data-review-action=queue-retract]'));delete window.__workspaceScope;
});

browserTest('task chat after a failed turn shows no review reminder and sends a new round directly',async t=>{
 window.__workspaceScope={role:'review-discussion',viewId:'review-window',generation:1,geometry:{bounds:{x:0,y:0,width:innerWidth,height:innerHeight},origin:{x:0,y:0},zoomFactor:1,epoch:1}};
 const f=report(t,{options:{discussionHost:true,workMode:true,confirm:async()=>true},handle:async(op,payload)=>{
 if(op==='workspace.reviewDiscussion.bounds')return {ok:true,value:{sequence:payload.sequence}};
  if(op==='managed.work.chat.read')return {ok:true,value:{...reviewReading(),revision:1,canSubmit:true,canSend:true,canQueue:true,discussionOnly:false,fault:{code:'CHAT_EFFECT_UNKNOWN'},reasons:['CHAT_EFFECT_UNKNOWN'],recoveryTodo:{todoId:'effects',revision:1,sourceJob:'failed-provider'}}};
 }});
 await f.surface.ready;await f.surface.show();
 const root=f.surface.localWindow.node,status=root.querySelector('[data-review-queue]');
 assert.equal(/待核对|核查/.test(status.textContent),false);
 assert.equal(root.querySelector('[data-review-action="verify-effects"]').hidden,false);
 all(root).find(node=>Object.hasOwn(node.dataset,'reviewInstruction')).value='这处为什么改？';
 all(root).find(node=>Object.hasOwn(node.dataset,'reviewInstruction')).dispatchEvent(new Event('input',{bubbles:true}));
 await paintReview();
 assert.equal(all(root).find(node=>node.dataset.reviewAction==='send').disabled,false);
delete window.__workspaceScope;
});

browserTest('Report footer explains disabled acceptance and clears the reason after recovery',async t=>{
 const value={...review,capabilities:{canAccept:false,canContinue:true,reasons:[{code:'TURN_UNSETTLED',message:'执行失败，请核对后重新发布结果报告。'}]}};
 let queued=0;
 const f=report(t,{value,options:{onDiscard:async()=>{},getDiscardState:()=>({allowed:true})},handle:async op=>op==='managed.review.discussion.read'?{ok:true,value:{...reviewReading(),queued}}:null});
 await f.surface.ready;f.root.style.width='320px';await paintReview();
 const accept=f.root.querySelector('[data-review-action=accept]'),hint=document.getElementById(accept.getAttribute('aria-describedby'));
 assert.equal(accept.disabled,true);assert.equal(f.root.querySelector('[data-review-action=discard]').disabled,false);
 assert.ok(hint.getBoundingClientRect().height>0);assert.ok(hint.getBoundingClientRect().right<=f.root.getBoundingClientRect().right+1);
 assert.match(hint.innerText,/采纳并结束暂不可用.*执行失败.*重新发布/);
 value.capabilities=review.capabilities;queued=1;await f.surface.refresh();
 assert.equal(accept.disabled,true);assert.match(hint.innerText,/排队/);
 queued=0;await f.surface.refresh();assert.equal(accept.disabled,false);
 assert.match(hint.innerText,/采纳后将申请写入项目/);assert.equal(hint.innerText.includes('暂不可用'),false);
});

browserTest('Report footer keeps discussion feedback and decisions separate at wide and narrow widths',async t=>{
 const f=report(t,{value:{...review,publicationNumber:7},options:{onDiscard:async()=>{},getDiscardState:()=>({allowed:true})},handle:async op=>op==='workspace.reviewDiscussion.show'?{ok:true,value:{shown:false,reason:'geometry'}}:null});await f.surface.ready;
 const open=f.root.querySelector('[data-review-action=open-discussion]'),accept=f.root.querySelector('[data-review-action=accept]'),discard=f.root.querySelector('[data-review-action=discard]');
 const opening=f.root.querySelector('.managed-review-opening-status'),decision=f.root.querySelector('.managed-review-decision');
 assert.equal(accept.innerText,'采纳并结束');assert.equal(accept.getAttribute('aria-label'),'采纳并结束');
 assert.equal(f.root.querySelector('[data-review-versions] p').innerText,'报告 V7 · 工作修订 1\n审核版本：token-a\n目标引用：refs/heads/topic\n文件差异基于冻结候选；人工稿保留在文档工作区。\nAI助手：原 Worker（原工作线程）；任务安排：主控交接。采用后由主控完成合入与收尾。');
 assert.equal(open.parentElement,opening.parentElement);assert.ok(decision.contains(accept)&&decision.contains(discard));assert.equal(decision.contains(open),false);
 assert.equal(opening.hidden,true);await f.surface.show();assert.equal(opening.hidden,false);assert.match(opening.innerText,/可再次点击/);
 assert.equal(f.root.querySelector('[data-review-decision-status]').hidden,true);
 for(const width of [700,320,250]){
  f.root.style.width=width+'px';await paintReview();const footer=f.root.querySelector('.managed-review'),bounds=footer.getBoundingClientRect();
  assert.equal(Math.abs(open.getBoundingClientRect().left-accept.getBoundingClientRect().left)<1,width<=440,'narrow footer stacks discussion and decisions');
  for(const button of [open,accept,discard]){const rect=button.getBoundingClientRect();assert.ok(rect.width>0&&rect.right<=bounds.right+1);}
 }
});
const bundlePath=path.join(bundleDir,'review.mjs');
await build({absWorkingDir:rendererRoot,entryPoints:[path.join(rendererRoot,'managed-review.mjs')],bundle:true,format:'esm',platform:'browser',outfile:bundlePath,logLevel:'silent'});
const {mountManagedReview,mountReviewDetail,flushManagedReviews,applyManagedReviewBarrier}=await import(pathToFileURL(bundlePath).href);
const overviewPath=path.join(bundleDir,'overview.mjs');
await build({absWorkingDir:rendererRoot,entryPoints:[path.join(rendererRoot,'managed-work-overview.mjs')],bundle:true,format:'esm',platform:'browser',outfile:overviewPath,logLevel:'silent'});
const {renderWorkOverview}=await import(pathToFileURL(overviewPath).href);

class Node {
 constructor(tag='div'){this.tagName=tag;this.children=[];this.dataset={};this.listeners=new Map();this.attributes=new Map();this.value='';this.isConnected=true;this.open=false;this.style={setProperty(){}};this.hidden=false;this.className='';this.tabIndex=-1;
  this.classList={contains:name=>String(this.className).split(/\s+/).includes(name),add:name=>{if(!this.classList.contains(name))this.className=(this.className+' '+name).trim();},remove:name=>{this.className=String(this.className).split(/\s+/).filter(part=>part!==name).join(' ');},toggle:(name,force)=>{const on=force===undefined?!String(this.className).split(/\s+/).includes(name):force;this.classList[on?'add':'remove'](name);return on;}};}
 append(...nodes){for(const child of nodes){const node=typeof child==='string'?Object.assign(new Node('#text'),{textContent:child}):child;if(node.parent)node.parent.children=node.parent.children.filter(child=>child!==node);node.parent=this;this.children.push(node);}}
 replaceChildren(...nodes){for(const node of this.children)node.parent=null;this.children=[];this.value='';this.append(...nodes);}
 insertBefore(node,before){if(node===before)return;if(node.parent)node.parent.children=node.parent.children.filter(child=>child!==node);const index=before?this.children.indexOf(before):this.children.length;node.parent=this;this.children.splice(index,0,node);}
 get firstElementChild(){return this.children[0]??null;}
 get nextElementSibling(){return this.parent?.children[this.parent.children.indexOf(this)+1]??null;}
 get childElementCount(){return this.children.length;}
 get childNodes(){return this.children;}
 contains(node){return this===node||this.children.some(child=>child.contains(node));}
 remove(){this.isConnected=false;if(this.parent)this.parent.children=this.parent.children.filter(node=>node!==this);}
 setAttribute(key,value){this.attributes.set(key,value);}
 getAttribute(key){return this.attributes.get(key)??null;}
 removeAttribute(key){this.attributes.delete(key);}
 addEventListener(key,listener){this.listeners.set(key,listener);}
 removeEventListener(key,listener){this.listeners.delete(key);}
 showModal(){this.open=true;}
 close(){this.open=false;this.listeners.get('close')?.();}
 focus(){document.activeElement=this;}
 setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;}
 setPointerCapture(id){this.pointerId=id;}
 releasePointerCapture(){this.pointerId=null;}
 hasPointerCapture(){return this.pointerId!=null;}
 getClientRects(){return this.isConnected?[{}]:[];}
 get clientWidth(){return globalThis.window?.innerWidth??1024;}
 get clientHeight(){return globalThis.window?.innerHeight??768;}
 matches(selector){return selector.split(',').some(part=>{const value=part.trim(),attribute=/\[([^\]]+)\]/.exec(value);if(value==='button')return this.tagName==='button';if(value.startsWith('.')&&!this.className?.split(' ').includes(value.slice(1)))return false;if(value.startsWith('dialog')&&this.tagName!=='dialog')return false;if(attribute){if(attribute[1]==='open')return this.open;const name=attribute[1].replace(/^data-/,'').replace(/-([a-z])/g,(_,c)=>c.toUpperCase());return Object.hasOwn(this.dataset,name);}return value.startsWith('.')||value==='dialog';});}
 querySelectorAll(selector){const direct=selector.startsWith(':scope > '),value=direct?selector.slice(9):selector;return (direct?this.children:this.children.flatMap(child=>all(child))).filter(node=>node.matches(value));}
 querySelector(selector){return this.querySelectorAll(selector)[0]??null;}
 closest(selector){return this.matches(selector)?this:this.parent?.closest(selector)??null;}
}
function dom(t){
 const previous=Object.fromEntries(['document','window','ResizeObserver','MutationObserver','getComputedStyle','Option'].map(key=>[key,globalThis[key]]));
 const ids=new Map(),window=new Node(),cleanup=[];
 window.innerWidth=1024;window.innerHeight=768;
 window.requestAnimationFrame=callback=>{queueMicrotask(()=>callback());return 1;};
 window.getComputedStyle=()=>({visibility:'visible'});
 const documentState={activeElement:null};
 const doc={createElement:tag=>{const node=new Node(tag);node.ownerDocument=doc;return node;},getElementById:id=>{if(!ids.has(id))ids.set(id,new Node());return ids.get(id);},
  body:new Node(),documentElement:new Node(),defaultView:window,head:new Node(),
  addEventListener(type,listener){(doc.listeners??=(doc.listeners=new Map())).set(type,listener);},
  removeEventListener(type){doc.listeners?.delete(type);},
  querySelector(){return null;},querySelectorAll(){return [];},
  get activeElement(){return documentState.activeElement;},set activeElement(value){documentState.activeElement=value;}};
 doc.createElementNS=(namespace,tag)=>{const node=doc.createElement(tag);node.namespaceURI=namespace;return node;};
 doc.body.ownerDocument=doc;doc.documentElement.ownerDocument=doc;doc.head.ownerDocument=doc;doc.body.className='';
 globalThis.document=doc;
 globalThis.Option=class extends Node{constructor(text,value){super('option');this.textContent=text;this.value=value;}};
 globalThis.getComputedStyle=()=>({fontSize:'13px'});globalThis.ResizeObserver=globalThis.MutationObserver=class{observe(){}disconnect(){}};
 globalThis.window=window;t.after(()=>{for(const dispose of cleanup)dispose();Object.assign(globalThis,previous);});return {ids,cleanup,node:id=>doc.getElementById(id)};
}
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
const all=root=>[root,...root.children.flatMap(all)];
const by=root=>key=>all(root).find(node=>Object.hasOwn(node.dataset,key));
const file={relPath:'same.md',change:'modified',candidateText:'worker',baselineText:'source',candidateDigest:'candidate',baselineDigest:'baseline',added:2,deleted:1,draft:null};
const review={workId:'work-a',objectId:'publication-a',revision:1,reviewVersion:'token-a',status:'waiting',files:[file],capabilities:{canAccept:true,canContinue:true},candidate:{targetRef:'refs/heads/topic'}};
function report(t,{value=review,handle,options={},subscribe}={}){
 const d=dom(t),calls=[],root=new Node(),opinions={text:'',revision:0};
 if(subscribe)window.nozeli={subscribe};
 // Minimal display-view host: in-memory CAS per window key, matching the
 // workspace.displayView.read/write contract the shell persists through.
 const views=new Map();
 const invoke=async(op,payload)=>{calls.push([op,payload]);if(handle){const result=await handle(op,payload);if(result)return result;}
  if(op==='managed.review.read')return {ok:true,value};
  if(op==='managed.review.discussion.read')return {ok:true,value:{workId:payload.workId,objectId:payload.objectId,taskScope:{workId:payload.workId,sourceJobId:null},readingObject:{workId:payload.workId,objectId:payload.objectId,revision:value.revision},taskFrame:{version:1,entries:[],deltas:[],hasMore:false,nextCursor:null},taskState:{works:[{id:payload.workId,name:'Task',status:value.status,revision:value.revision}],jobs:[],receipts:[],todos:[],agents:[]},latestObjectId:payload.objectId,active:false,queued:0,canSend:!['running','ended'].includes(value.status)&&!value.stale&&Boolean(value.reviewVersion),reasons:[]}};
  if(op==='managed.review.instruction.read')return {ok:true,value:{...opinions}};
  if(op==='managed.review.instruction.save'){assert.equal(payload.expectedRevision,opinions.revision);opinions.text=payload.text;opinions.revision++;return {ok:true,value:{...opinions}};}
  if(op==='workspace.displayView.read'){const id=payload.projectId+':'+JSON.stringify(payload.key);return {ok:true,value:{key:payload.key,state:views.get(id)??null}};}
  if(op==='workspace.displayView.write'){const id=payload.projectId+':'+JSON.stringify(payload.key),current=views.get(id);
   if(current&&current.revision!==payload.expectedRevision)return {ok:true,value:{conflict:true,current}};
   const next={...payload.next,revision:(current?.revision??-1)+1};views.set(id,next);return {ok:true,value:{revision:next.revision}};}
  if(op==='workspace.control')return {ok:true,value:{ready:true}};
  if(op==='workspace.reviewDiscussion.show')return {ok:true,value:{shown:true}};
  if(op.startsWith('workspace.reviewDiscussion.'))return {ok:true,value:{saved:true}};
  throw Error('unexpected '+op);
 };
 const surface=mountManagedReview(root,{invoke,projectId:'p',workId:'work-a',objectId:'publication-a',confirm:async()=>true,...options});
 d.cleanup.push(()=>surface.destroy());return {surface,calls,root,opinions};
}


test('the report owns no opinion store and cold refresh never opens a child',async t=>{
 const f=report(t);await f.surface.ready;await f.surface.refresh();await f.surface.save();
 assert.equal(by(f.root)('reviewInstruction'),undefined);assert.equal(f.surface.localWindow,null);
 assert.equal(f.calls.some(([op])=>op==='managed.review.instruction.read'||op==='managed.review.instruction.save'||op==='workspace.reviewDiscussion.show'),false);
 assert.equal(f.calls.some(([op])=>op==='workspace.reviewDiscussion.flush'),true);
});

test('failed initial review read retries only the bound reads and resumes observation',async t=>{
 let attempts=0,release;
 const value=structuredClone(review);
 value.files[0].draft={revision:3,textDigest:'human',text:'Keep the human draft'};
 const f=report(t,{value,handle:async op=>{
  if(op!=='managed.review.read')return;
  if(++attempts===1)throw Error('工作区正由另一个宿主使用');
  if(attempts===2)return {ok:false,error:{code:'WORKSPACE_HOST_BUSY',message:'工作区仍被占用'}};
  if(attempts===3)await new Promise(resolve=>{release=resolve;});
 }});
 const action=key=>all(f.root).find(node=>node.dataset.reviewAction===key);
 const status=by(f.root)('reviewStatus'),warning=by(f.root)('reviewWarning'),retry=action('retry-review');
 await f.surface.ready;f.surface.updateAvailability();
 assert.match(status.textContent,/审核版本读取失败/);assert.doesNotMatch(status.textContent,/正在读取/);
 assert.match(warning.textContent,/工作区正由另一个宿主使用.*原报告和未发送意见保留/);
 assert.equal(retry.hidden,false);assert.equal(action('accept').disabled,true);assert.equal(action('discard').disabled,true);
 assert.equal(f.surface.updateState().ready,false);
 await retry.onclick();assert.match(warning.textContent,/仍被占用/);assert.equal(retry.disabled,false);
 const recovering=retry.onclick();await tick();assert.equal(retry.disabled,true);
 await retry.onclick();release();await recovering;
 assert.equal(retry.hidden,true);assert.equal(warning.textContent,'');assert.equal(status.textContent,'');
 assert.equal(f.surface.updateState().ready,true);assert.equal(action('accept').disabled,false);
 assert.match(by(f.root)('reviewReportOutdated').textContent,/人工稿/);
 value.workRevision=2;await f.surface.observe();
 assert.equal(status.textContent,'历史只读');assert.equal(action('accept').disabled,true);
 assert.deepEqual(f.calls.map(([op])=>op),['managed.review.read','managed.review.read','managed.review.read','managed.review.discussion.read','managed.review.read','managed.review.discussion.read']);
 for(const [,payload]of f.calls)assert.deepEqual([payload.projectId,payload.workId,payload.objectId],['p','work-a','publication-a']);
});

test('observation recovers a failed initial read and a late rejection cannot restore the warning',async t=>{
 let rejectRead,attempts=0;
 const f=report(t,{handle:async op=>{
  if(op!=='managed.review.read')return;
  if(++attempts===1)throw Error('initial failure');
  if(attempts===2)await new Promise((_,reject)=>{rejectRead=reject;});
 }});
 await f.surface.ready;
 const retry=all(f.root).find(node=>node.dataset.reviewAction==='retry-review');
 const pending=retry.onclick();await tick();await f.surface.observe();
 rejectRead(Error('late failure'));await pending;
 assert.equal(f.surface.updateState().ready,true);assert.equal(retry.hidden,true);
 assert.equal(by(f.root)('reviewWarning').textContent,'');assert.equal(by(f.root)('reviewStatus').textContent,'');
});

for(const [code,cause] of [['HOST_MAINTENANCE','系统故障'],['CHAT_EFFECT_UNKNOWN','执行效果待核对']]){
 test(`current paused report explains ${code} without inventing a manual pause`,async t=>{
  const value={...review,status:'paused',capabilities:{canAccept:false}};
  const f=report(t,{value,handle:async op=>op==='managed.review.discussion.read'?{ok:true,value:{latestObjectId:value.objectId,active:false,queued:0,canSend:false,reasons:[code]}}:null});
  await f.surface.ready;
  const notice=by(f.root)('reviewCurrentState');
  assert.equal(notice.hidden,false);assert.ok(notice.textContent.includes(cause));
  assert.match(notice.textContent,/暂停.*发送与采纳.*不会自动恢复/);assert.doesNotMatch(notice.textContent,/人工暂停/);
  value.status='review';await f.surface.refresh();assert.equal(notice.hidden,true);
  value.status='paused';value.workRevision=2;await f.surface.refresh();assert.equal(notice.hidden,true);
 });
}


test('native comparison reads frozen pair and never opens a project source implicitly',async t=>{
 const d=dom(t),calls=[],opened=[],source={type:'review',workId:'work-a',objectId:'publication-a'};
 const current={projectId:'p',relPath:'same.md',documentSource:source,documentKey:'review-a',kind:'text',dirty:true};
 const comparison=mountDocumentComparison({current:()=>current,toast:message=>assert.fail(message),openSnapshot:(...args)=>opened.push(args),invoke:async(op,payload)=>{
  calls.push([op,payload]);if(op==='document.versions')return {ok:true,value:{versions:[{kind:'baseline'},{kind:'candidate'},{kind:'draft',revision:1}],cursor:null}};
  if(op==='document.version')return {ok:true,value:{kind:'text',relPath:'same.md',text:payload.version.kind,version:payload.version}};
  throw Error('unexpected '+op);
 }});
 await comparison.open();assert.equal(calls[0][0],'document.versions');assert.deepEqual(calls[0][1].documentSource,source);
 d.node('beside-version').value='baseline-candidate:';
 await d.node('beside-form').listeners.get('submit')({preventDefault(){},submitter:{id:'beside-diff'}});
 assert.deepEqual(calls.slice(1).map(([op,p])=>[op,p.version.kind,p.documentSource]),[['document.version','baseline',source],['document.version','candidate',source]]);
 assert.equal(opened[0][0].text,'candidate');assert.equal(opened[0][3].text,'baseline');assert.equal(opened[0][1],true);
});

test('late comparison responses cannot cross same-path work identities',async t=>{
 dom(t);let finish,opened=0,current={projectId:'p',relPath:'same.md',documentKey:'review-a',documentSource:{type:'review',workId:'a',objectId:'report'},kind:'text'};
 const comparison=mountDocumentComparison({current:()=>current,toast:()=>{},openSnapshot:()=>{opened++;},invoke:()=>new Promise(resolve=>{finish=resolve;})});
 const pending=comparison.compareVersion({kind:'baseline'});current={...current,documentKey:'review-b',documentSource:{type:'review',workId:'b',objectId:'report'}};
 finish({ok:true,value:{kind:'text',text:'old'}});await pending;assert.equal(opened,0);
});

test('report discard respects host permission and keeps version details read-only',async t=>{
 let allowed=false,discarded=0;
 const f=report(t,{options:{onDiscard:async()=>{discarded++;},getDiscardState:()=>({allowed,message:'host permission'})}});await f.surface.ready;
 const discard=all(f.root).find(node=>node.dataset.reviewAction==='discard');
 assert.equal(discard.disabled,true);assert.equal(by(f.root)('reviewDiscardReason').hidden,false);assert.match(by(f.root)('reviewDiscardReason').textContent,/host permission/);allowed=true;f.surface.updateAvailability();assert.equal(discard.disabled,false);assert.equal(by(f.root)('reviewDiscardReason').hidden,true);
 await discard.onclick();assert.equal(discarded,1);assert.equal(f.calls.some(([op])=>op==='workspace.review.decide'),false);
 assert.equal(all(f.root).some(node=>node.dataset.reviewFilesPanel!==undefined||node.dataset.reviewDiffPanel!==undefined),false);
 await f.surface.openDetails();assert.equal(by(f.root)('reviewVersions').open,true);
});

test('child flush failure blocks accept and discard without confirming or deciding',async t=>{
 let confirmations=0,discards=0;
 const f=report(t,{options:{confirm:async()=>{confirmations++;return true;},onDiscard:async()=>{discards++;},getDiscardState:()=>({allowed:true})},handle:async op=>op==='workspace.reviewDiscussion.flush'?{ok:false,error:{code:'COMPOSING',message:'Finish IME'}}:null});
 await f.surface.ready;const action=key=>all(f.root).find(node=>node.dataset.reviewAction===key);
 await action('accept').onclick();await action('discard').onclick();
 assert.equal(confirmations,0);assert.equal(discards,0);assert.equal(f.calls.some(([op])=>op==='workspace.review.decide'),false);
 await assert.rejects(f.surface.save(),{code:'COMPOSING'});
});

test('native show hide and bind use exact owner binding and never create a second draft writer',async t=>{
 const f=report(t);await f.surface.ready;await f.surface.show();await f.surface.hide();await f.surface.bind('publication-next');
 const requests=f.calls.filter(([op])=>op.startsWith('workspace.reviewDiscussion.'));
 assert.deepEqual(requests.map(([op])=>op.split('.').at(-1)),['show','hide','flush','bind']);
 for(const [,payload]of requests){assert.equal(payload.projectId,'p');assert.equal(payload.workId,'work-a');assert.equal(payload.objectId,'publication-a');}
 assert.equal(requests.at(-1)[1].nextObjectId,'publication-next');
 assert.equal(f.calls.some(([op])=>op==='managed.review.instruction.read'),false);
});

test('report deduplicates a pending open and native visibility wins over an older show receipt',async t=>{
 let notify,resolveShow,started;
 const entered=new Promise(resolve=>{started=resolve;});
 const f=report(t,{subscribe:(topic,handler)=>{if(topic==='workspace.control')notify=handler;return ()=>{};},handle:async op=>{
  if(op!=='workspace.reviewDiscussion.show')return null;
  started();return new Promise(resolve=>{resolveShow=resolve;});
 }});
 await f.surface.ready;
 const button=all(f.root).find(node=>node.dataset.reviewAction==='open-discussion');
 const opening=button.onclick();
 assert.equal(button.getAttribute('aria-busy'),'true');
 assert.equal(button.getAttribute('aria-expanded'),'false');
 const duplicate=button.onclick();await entered;
 assert.equal(f.calls.filter(([op])=>op==='workspace.reviewDiscussion.show').length,1);
 const visible=shown=>({type:'review-discussion-visibility',projectId:'p',workId:'work-a',objectId:'publication-a',shown});
 notify({...visible(true),objectId:'different-publication'});assert.equal(button.getAttribute('aria-expanded'),'false');
 notify(visible(true));assert.equal(button.getAttribute('aria-expanded'),'true');
 notify(visible(false));resolveShow({ok:true,value:{shown:true}});await Promise.all([opening,duplicate]);
 assert.equal(button.getAttribute('aria-expanded'),'false');assert.equal(button.getAttribute('aria-busy'),null);
 const retry=f.surface.show();await tick();resolveShow({ok:true,value:{shown:false}});await retry;
 assert.equal(button.getAttribute('aria-expanded'),'false');assert.equal(button.getAttribute('aria-busy'),null);
 assert.equal(f.calls.filter(([op])=>op==='workspace.reviewDiscussion.show').length,2);
 assert.equal(f.calls.some(([op])=>op.endsWith('.send')),false);
});

test('accept keeps exact token and receipt is not successful merge',async t=>{
 const f=report(t,{handle:async op=>op==='workspace.review.decide'?{ok:true,value:{accepted:true}}:null});await f.surface.ready;
 await all(f.root).find(node=>node.dataset.reviewAction==='accept').onclick();
 assert.match(by(f.root)('reviewStatus').textContent,/尚未确认应用成功/);
 const decision=f.calls.find(([op])=>op==='workspace.review.decide');assert.equal(decision[1].reviewVersion,'token-a');assert.equal(decision[1].action,'accept');
 assert.ok(f.calls.findIndex(([op])=>op==='workspace.reviewDiscussion.flush')<f.calls.indexOf(decision));
});

test('a version observed during confirmation cannot be silently adopted',async t=>{
 const value=structuredClone(review);let f;
 f=report(t,{value,options:{confirm:async()=>{value.reviewVersion='another-draft';await f.surface.refresh();return true;}}});
 await f.surface.ready;await all(f.root).find(node=>node.dataset.reviewAction==='accept').onclick();
 assert.equal(f.calls.some(([op])=>op==='workspace.review.decide'),false);
 assert.match(by(f.root)('reviewDecisionStatus').textContent,/重新核对/);
});

browserTest('superseded report keeps its identity and latest path without current decisions',async t=>{
 let opened=false;
 const f=report(t,{options:{onOpenLatest:()=>{opened=true;}},handle:async op=>op==='managed.review.discussion.read'?{ok:true,value:{...reviewReading(),latestObjectId:'another-version'}}:null});
 await f.surface.ready;await paintReview();
 assert.match(f.root.innerText,/历史只读/);
 assert.equal(f.root.querySelector('[data-review-action=accept]').getClientRects().length,0);
 assert.equal(f.root.querySelector('[data-review-action=discard]').getClientRects().length,0);
 f.root.querySelector('[data-review-action=latest]').click();assert.equal(opened,true);
 assert.equal(f.calls.some(([op])=>op==='workspace.review.decide'),false);
});

browserTest('narrow frozen files retain full paths, focused comparison and updated exact objects',async()=>{
 const parent=document.createElement('section');parent.className='managed-frozen-artifacts';parent.style.width='225px';document.body.append(parent);
 const actions=[];
 const list=mountReviewFiles(parent,{openFile:file=>actions.push(['diff',file.relPath,file.digest]),openMaterial:file=>actions.push(['file',file.relPath,file.digest]),onError:error=>{throw error;}});
 const files=['added','removed','modified','unchanged','unknown','modified'].map((change,i)=>({change,relPath:'目录'+i+'/'+'同名文件'.repeat(25)+'.md',digest:'old',binary:i===4,baselineUnavailable:i===5,draftRevision:i===2?2:0,draftDigest:i===2?'draft':null}));
 list.update(files);await paintReview();
 const rows=[...parent.querySelectorAll('[data-review-file-row]')];
 for(const [index,row] of rows.entries()){
  const path=row.querySelector('strong');
  assert.equal(path.textContent,files[index].relPath.split('/')[1]);
  assert.ok(path.scrollWidth<=path.clientWidth+1&&path.scrollHeight<=path.clientHeight+1,'path wraps instead of truncating');
  assert.equal(row.querySelector('[data-review-diff]').textContent,index===4?'版本信息':'查看差异');
  assert.ok(row.scrollWidth<=row.clientWidth+1);
 }
 assert.match(rows[2].innerText,/已保存人工稿/);assert.match(rows[5].innerText,/无法比较/);
 const button=rows[5].querySelector('[data-review-diff]');button.focus();
 list.update(files.map(file=>({...file,digest:'new'})).reverse());
 assert.equal(document.activeElement,button);button.click();rows[5].querySelector('[data-review-file]').click();
 assert.deepEqual(actions,[['diff',files[5].relPath,'new'],['file',files[5].relPath,'new']]);
},{width:320,height:500});

browserTest('row 51 survives filter and short board, retaining prior rows on failed refresh',async()=>{
 document.body.innerHTML=`<button id="file-toggle"></button><aside id="side" style="display:block;width:290px"><button id="toggle-sidebar"></button>
 <div id="sidebar-body" style="height:640px"><section class="inbox-panel"><h2>待办</h2><div class="sidebar-list"><div id="inbox-reports"></div><p id="inbox-empty"></p></div></section>
 <section class="workflow-panel"><h2>任务</h2><div class="sidebar-list"><div id="work-items"><button style="height:70px">任务</button></div><p id="work-empty" hidden></p></div></section></div></aside><div id="reading-inbox"></div>`;
 const opened=[],snapshot={works:[],jobs:[],receipts:[],todos:Array.from({length:54},(_,i)=>({id:'t'+i,kind:'result',status:i===0?'resolved':'open',title:'同名事项',workId:'w'+i,objectId:'o'+i,revision:1}))};
 const ui=mountManagedTodos({document,openTodo:id=>opened.push(id),refresh:async()=>ui.render(snapshot,'p')});
 ui.render(snapshot,'p');mountSidebarLayout(document);await paintReview();
 const board=document.getElementById('sidebar-body');
 const assertSelected=()=>{
  const node=document.activeElement,box=node.getBoundingClientRect(),viewport=sidebarScroller(node).getBoundingClientRect();
  assert.equal(node.dataset.managedTodo,'t3');assert.ok(box.top>=viewport.top-1&&box.bottom<=viewport.bottom+1,'selected row remains visible');
 };
 document.querySelector('#managed-todo-more').click();await paintReview();assertSelected();document.activeElement.click();
 document.querySelector('[data-todo-filter=completed]').click();assert.equal(document.querySelector('[data-managed-todo]').dataset.managedTodo,'t0');
 board.style.height='205px';await paintReview();await paintReview();
 document.querySelector('[data-todo-filter=open]').click();await paintReview();await paintReview();
 assert.equal(sidebarScroller(document.activeElement),board);assertSelected();
 board.style.height='640px';await paintReview();await paintReview();assertSelected();
 ui.unavailable('p');await paintReview();assert.ok(document.querySelector('[data-managed-todo=t3]'));
 const retry=document.querySelector('#managed-todo-failure button');retry.focus();retry.click();await paintReview();await paintReview();assertSelected();
 assert.deepEqual(opened,['t3']);
 document.dispatchEvent(new CustomEvent('nozeli-reveal-project-todos',{detail:{projectId:'p'}}));
 assert.equal(document.activeElement.id,'managed-todo-heading');assert.equal(sidebarScroller(document.getElementById('inbox-reports')).scrollTop,0);
});

test('token change requires a fresh human confirmation',async t=>{
 const f=report(t,{handle:async op=>op==='workspace.review.decide'?{ok:false,error:{code:'REVIEW_TOKEN_CHANGED',message:'changed'}}:null});await f.surface.ready;
 await all(f.root).find(node=>node.dataset.reviewAction==='accept').onclick();
 assert.equal(f.calls.filter(([op])=>op==='workspace.review.decide').length,1);
 assert.match(by(f.root)('reviewDecisionStatus').textContent,/重新核对文档并再次确认/);
 assert.equal(by(f.root)('reviewWarning').textContent,'');
});

browserTest('only the trusted discussion body holds durable unsent opinions and composition rejects flush',async t=>{
 const f=report(t,{options:{discussionHost:true}});await f.surface.ready;const input=by(f.root)('reviewInstruction');
 input.value='Retain my exact unsent opinion';input.dispatchEvent(new Event('input'));input.dispatchEvent(new CompositionEvent('compositionstart'));
 assert.equal((await flushManagedReviews()).ok,false);assert.equal(f.surface.destroy(),false);
 input.dispatchEvent(new CompositionEvent('compositionend'));await f.surface.save();assert.equal(f.opinions.text,input.value);
 assert.equal(f.calls.some(([op])=>op==='workspace.reviewDiscussion.flush'||op==='managed.review.discussion.send'),false);
});

browserTest('retrying the fixed review in an open discussion keeps the same unsent draft',async t=>{
 let unavailable=true;
 const f=report(t,{options:{discussionHost:true,earlyDiscussion:true},handle:async op=>{
  if(op==='managed.review.read'&&unavailable)throw Error('工作区暂不可用');
  if(op==='managed.review.instruction.read')return {ok:true,value:{text:'Keep my unsent opinion',revision:0}};
 }});
 await f.surface.ready;await f.surface.show();await paintReview();
 const root=f.surface.localWindow.node,input=by(root)('reviewInstruction'),retry=root.querySelector('[data-review-action=retry-review]');
 assert.match(root.innerText,/工作区暂不可用/);assert.ok(retry.getClientRects().length);
 unavailable=false;await retry.onclick();
 assert.equal(root.innerText.includes('工作区暂不可用'),false);assert.equal(retry.hidden,true);
 assert.equal(by(root)('reviewInstruction'),input);assert.equal(input.value,'Keep my unsent opinion');assert.equal(input.readOnly,false);
 assert.deepEqual(f.calls.filter(([op])=>op.startsWith('managed.review.')).map(([op])=>op),['managed.review.instruction.read','managed.review.discussion.read','managed.review.read','managed.review.read']);
});

browserTest('the child replays the same pending send envelope across publication rebinding',async t=>{
 let attempts=0;
 const f=report(t,{options:{discussionHost:true},handle:async op=>{if(op==='managed.review.discussion.send'){if(++attempts===1)throw Error('transport interrupted');return {ok:true,value:{accepted:true,duplicate:true}};}}});await f.surface.ready;
 const input=by(f.root)('reviewInstruction');input.value='Explain without duplicate work';input.dispatchEvent(new Event('input'));
 const send=all(f.root).find(node=>node.dataset.reviewAction==='send');await send.onclick();await f.surface.bind('publication-next');await send.onclick();
 const sends=f.calls.filter(([op])=>op==='managed.review.discussion.send'||op==='workspace.reviewDiscussion.receipt');assert.equal(sends.length,2);assert.deepEqual(sends[0][1],sends[1][1]);assert.equal(sends[1][0],'workspace.reviewDiscussion.receipt');assert.equal(sends[1][1].objectId,'publication-a');assert.equal(input.value,'');
});

browserTest('the child keeps FIFO admission and historical read-only boundaries',async t=>{
 const value={...review};const f=report(t,{value,options:{discussionHost:true},handle:async op=>op==='managed.review.discussion.read'?{ok:true,value:{taskScope:{workId:'work',sourceJobId:null},taskFrame:{version:1,entries:[],deltas:[],hasMore:false,nextCursor:null},taskState:{works:[],jobs:[],receipts:[],todos:[],agents:[]},canSend:true,active:true,queued:2,latestObjectId:'publication-a'}}:null});await f.surface.ready;
 const input=by(f.root)('reviewInstruction');input.value='Queue next';input.dispatchEvent(new Event('input'));const send=all(f.root).find(node=>node.dataset.reviewAction==='send');assert.equal(send.disabled,false);
 value.stale={code:'SUPERSEDED'};await f.surface.refresh();assert.equal(input.readOnly,true);assert.equal(send.disabled,true);assert.equal(input.value,'Queue next');await f.surface.save();
});

browserTest('barrier freezes child input but still persists its draft',async t=>{
 const f=report(t,{options:{discussionHost:true}});await f.surface.ready;const input=by(f.root)('reviewInstruction');input.value='Barrier draft';input.dispatchEvent(new Event('input'));
 const event={projectId:'p',workId:'work-a',objectId:'publication-a',held:true};applyManagedReviewBarrier(event);assert.equal(input.disabled,true);await f.surface.save();assert.equal(f.opinions.text,'Barrier draft');
 applyManagedReviewBarrier({...event,held:false});assert.equal(input.disabled,false);
});
browserTest('close then immediate reopen waits for the same body draft save and finishes visible',async t=>{
 let release,held=false;const gate=new Promise(resolve=>{release=resolve;});
 const f=report(t,{options:{discussionHost:true},handle:async op=>{if(op==='managed.review.instruction.save'&&!held){held=true;await gate;}return null;}});
 await f.surface.ready;await f.surface.show();const win=f.surface.localWindow,input=all(win.node).find(node=>node.dataset.reviewInstruction!==undefined);
 input.value='Do not hide after reopen';input.dispatchEvent(new Event('input'));
 const hiding=f.surface.hide();await Promise.resolve();const showing=f.surface.show();release();await Promise.all([hiding,showing]);
 assert.equal(f.surface.localWindow,win);assert.equal(win.node.hidden,false);assert.equal(win.snapshot().hidden,false);assert.equal(f.opinions.text,input.value);
 await f.surface.save();
});
browserTest('a rejected composing close does not poison saves after composition ends',async t=>{
 const f=report(t,{options:{discussionHost:true}});await f.surface.ready;await f.surface.show();
 const input=all(f.surface.localWindow.node).find(node=>node.dataset.reviewInstruction!==undefined);input.dispatchEvent(new CompositionEvent('compositionstart'));
 await assert.rejects(f.surface.hide(),{code:'COMPOSING'});input.dispatchEvent(new CompositionEvent('compositionend'));await f.surface.save();await f.surface.localWindow.flush();assert.equal(f.surface.localWindow.node.hidden,false);
});
test('the close button recovers after a failed business save without clearing geometry failures',async t=>{
 dom(t);const layer=document.createElement('div');document.body.append(layer);let rejectSave=true;const errors=[];
 const environment={measure:()=>({bounds:{x:0,y:0,width:900,height:700},defaultRect:{x:40,y:40,width:380,height:380},epoch:1}),toLocal:(x,y)=>({x,y})};
 const win=mountLocalWindow({layer,key:{ownerKind:'review',ownerId:'work',surfaceId:'report'},body:document.createElement('div'),environment,beforeHide:async()=>{if(rejectSave)throw Object.assign(Error('opinion save refused'),{code:'DRAFT_SAVE_FAILED'});},commitView:async({expectedRevision})=>({revision:expectedRevision+1}),onError:error=>errors.push(error)});
 await win.flush();const close=all(win.node).find(node=>node.dataset.localWindowHide!==undefined),notice=all(win.node).find(node=>node.className==='local-window-error');
 close.listeners.get('click')();await tick();assert.equal(win.node.hidden,false);assert.equal(notice.hidden,false);assert.equal(notice.children[2].hidden,true);assert.equal(errors.at(-1).code,'DRAFT_SAVE_FAILED');
 rejectSave=false;await win.hide();assert.equal(win.node.hidden,true);assert.equal(notice.hidden,true);await win.show();await win.flush();assert.equal(win.node.hidden,false);
 const geometryError=Object.assign(Error('position acknowledgement unknown'),{code:'POSITION_UNKNOWN'});win.update({error:geometryError});await assert.rejects(win.hide(),{code:'POSITION_UNKNOWN'});assert.equal(win.node.hidden,false);assert.equal(notice.hidden,false);assert.equal(notice.children[2].hidden,false);
});
browserTest('autosaving a discussion draft does not move the composer',async t=>{
 let release,entered;
 const saving=new Promise(resolve=>{entered=resolve;});
 const gate=new Promise(resolve=>{release=resolve;});
 const f=report(t,{options:{discussionHost:true},handle:async op=>{
  if(op==='managed.review.instruction.save'){entered();await gate;}
  return null;
 }});
 await f.surface.ready;await f.surface.show();await paintReview();
 const win=f.surface.localWindow.node,input=win.querySelector('[data-review-instruction]');
 const notice=win.querySelector('[data-review-instruction-status]');
 const position=()=>input.getBoundingClientRect().top;
 const before=position();
 input.value='A short unsent opinion';input.dispatchEvent(new Event('input'));
 const save=f.surface.save();
 try{
  await saving;await paintReview();
  assert.equal(notice.getClientRects().length,0);
  assert.equal(position(),before);
 }finally{release();await save;}
 await paintReview();
 assert.equal(notice.getClientRects().length,0);
 assert.equal(position(),before);
 assert.equal(f.opinions.text,input.value);
},{width:390,height:540});

browserTest('review business retry preserves CAS and restores hide show after host save rejection',async t=>{
 let rejectSave=true;
 const f=report(t,{options:{discussionHost:true},handle:async op=>op==='managed.review.instruction.save'&&rejectSave?{ok:false,error:{code:'QA_SAVE_FAILED',message:'host save rejected'}}:null});
 await f.surface.ready;await f.surface.show();const win=f.surface.localWindow,input=all(win.node).find(node=>node.dataset.reviewInstruction!==undefined),retry=all(win.node).find(node=>node.dataset.reviewAction==='retry-instruction');
 input.value='Retain exact draft during host failure';input.dispatchEvent(new Event('input'));
 await assert.rejects(f.surface.hide(),{code:'QA_SAVE_FAILED'});assert.equal(win.node.hidden,false);assert.equal(retry.hidden,false);assert.equal(win.node.contains(retry),true);
 const notice=win.node.querySelector('[data-review-instruction-status]');
 assert.match(notice.innerText,/host save rejected/);assert.ok(notice.getClientRects().length);
 rejectSave=false;await assert.rejects(f.surface.hide(),{code:'QA_SAVE_FAILED'});assert.equal(f.calls.filter(([op])=>op==='managed.review.instruction.save').length,1);
 await retry.onclick();assert.equal(retry.hidden,true);assert.equal(f.opinions.text,input.value);
 assert.equal(notice.getClientRects().length,0);
 const saves=f.calls.filter(([op])=>op==='managed.review.instruction.save');assert.equal(saves.length,2);assert.deepEqual(saves.map(([,p])=>[p.expectedRevision,p.text]),[[0,input.value],[0,input.value]]);
 await f.surface.hide();assert.equal(win.node.hidden,true);await f.surface.show();await f.surface.save();await win.flush();assert.equal(win.node.hidden,false);assert.equal(all(win.node).find(node=>node.dataset.reviewInstruction!==undefined),input);assert.equal(f.surface.localWindow,win);
 assert.equal(f.calls.some(([op])=>op==='workspace.review.decide'||op==='managed.end'||op==='managed.review.discussion.send'),false);
});

browserTest('review explicit retry never advances a rejected CAS token or silently overwrites another draft',async t=>{
 const f=report(t,{options:{discussionHost:true},handle:async op=>op==='managed.review.instruction.save'?{ok:false,error:{code:'REVIEW_DRAFT_CONFLICT',message:'other owner changed revision'}}:null});
 await f.surface.ready;await f.surface.show();const win=f.surface.localWindow,input=all(win.node).find(node=>node.dataset.reviewInstruction!==undefined),retry=all(win.node).find(node=>node.dataset.reviewAction==='retry-instruction');
 input.value='Keep my conflicting draft';input.dispatchEvent(new Event('input'));await assert.rejects(f.surface.save(),{code:'REVIEW_DRAFT_CONFLICT'});await retry.onclick();await assert.rejects(f.surface.hide(),{code:'REVIEW_DRAFT_CONFLICT'});
 assert.equal(input.value,'Keep my conflicting draft');assert.equal(win.node.hidden,false);assert.equal(retry.hidden,false);assert.deepEqual(f.calls.filter(([op])=>op==='managed.review.instruction.save').map(([,p])=>p.expectedRevision),[0,0]);assert.equal(f.opinions.revision,0);
});
test('a superseded native epoch repaints once and waits for the new visible receipt',async t=>{
 dom(t);const layer=document.createElement('div');document.body.append(layer);let epoch=1,failNext=false;const receipts=[];
 const environment={measure:()=>({bounds:{x:0,y:0,width:900,height:700},defaultRect:{x:40,y:40,width:400,height:420},epoch}),toLocal:(x,y)=>({x,y}),async publishOcclusion(row){receipts.push(row);if(failNext){failNext=false;epoch++;throw Object.assign(Error('superseded'),{code:'REVIEW_GEOMETRY_STALE'});}}};
 const win=mountLocalWindow({layer,key:{ownerKind:'review',ownerId:'work',surfaceId:'report'},body:document.createElement('div'),state:{...defaultLocalWindowView(),hidden:true},environment,commitView:async({expectedRevision})=>({revision:expectedRevision+1})});
 await win.flush();failNext=true;await win.show();assert.equal(receipts.length,3);assert.equal(receipts.at(-1).epoch,2);assert.equal(receipts.at(-1).visible,true);assert.equal(win.node.hidden,false);await win.dispose();
});
// Synthetic pointer events prove adapter parity only; OS/client bounds and
// actual pointer hit/capture remain separate native acceptance requirements.
test('tag and native adapters share resize deltas capture and collapsed preferred size',async t=>{
 dom(t);window.nozeli={subscribe:()=>()=>{}};
 const bounds={x:0,y:0,width:1000,height:800},defaultRect=()=>({x:40,y:40,width:380,height:380}),requests=[];
 const scope={generation:1,geometry:{bounds,origin:{x:200,y:100},zoomFactor:1.5,epoch:1}};
 const identity={measure:()=>({bounds,defaultRect:defaultRect(),epoch:1}),toLocal:(x,y)=>({x,y})};
 const native=nativeDiscussionEnvironment({scope,defaultRect,invoke:async(_op,payload)=>{requests.push(payload);return {ok:true,value:{sequence:payload.sequence}};}});
 async function exercise(environment){
  const layer=document.createElement('div');document.body.append(layer);
  const win=mountLocalWindow({layer,key:{ownerKind:'review',ownerId:'work',surfaceId:environment===identity?'tag':'native'},body:document.createElement('div'),environment,commitView:async({expectedRevision})=>({revision:expectedRevision+1})});await win.flush();
  const grip=all(win.node).find(node=>node.dataset.localWindowResize!==undefined);
  const pointer=(x,y)=>({button:0,isPrimary:true,currentTarget:grip,target:grip,pointerId:1,clientX:x,clientY:y,screenX:200+x*1.5,screenY:100+y*1.5,composedPath:()=>[grip],preventDefault(){}});
  for(const [dx,dy]of [[80,60],[-50,-40]]){grip.listeners.get('pointerdown')(pointer(100,100));assert.equal(grip.hasPointerCapture(1),true);document.listeners.get('pointermove')(pointer(100+dx,100+dy));await tick();document.listeners.get('pointerup')(pointer(100+dx,100+dy));await win.flush();assert.equal(grip.hasPointerCapture(1),false);}
  const preferred=win.snapshot().size;await win.collapse(true);assert.equal(win.node.style.height,'36px');await win.collapse(false);assert.deepEqual(win.snapshot().size,preferred);
  const result={preferred,width:win.node.style.width,height:win.node.style.height};await win.dispose();return result;
 }
 const tag=await exercise(identity),review=await exercise(native);assert.deepEqual(review,tag);assert.deepEqual(review.preferred,{width:410,height:400});
 assert.ok(requests.some(row=>row.rect.width===615&&row.rect.height===54));
});

test('inline file index opens without an overlay while other review details retain modal behavior',t=>{
 dom(t);const root=new Node(),index=mountReviewDetail(root,'成果文件',{inline:true});
 index.open();assert.equal(index.trigger.parent.tagName,'details');assert.equal(index.trigger.parent.open,true);
 assert.equal(all(root).some(node=>node.tagName==='dialog'),false);
 const closure=mountReviewDetail(root,'收尾状态详情');closure.open();assert.equal(closure.dialog.open,true);
});

test('queued task overview retains expanded diagnostics and opens the exact slot holder',t=>{
 dom(t);const opened=[],diagnostic=new Node('p');diagnostic.textContent='Preserved execution facts';
 const view=renderWorkOverview({document,work:{id:'queued',name:'等候核对',status:'queued',revision:0,request:'原始请求'},phase:'等待其他工作结束',waitingOn:[{workId:'holder',name:'方法核对',status:'review'}],technicalSections:[diagnostic],technicalOpen:true,onInspectWork:id=>opened.push(id)});
 const detail=view.querySelector('[data-work-overview-technical]');assert.equal(detail.open,true);assert.equal(detail.contains(diagnostic),true);
 const link=view.querySelector('[data-work-waiting-open]');link.listeners.get('click')();assert.deepEqual(opened,['holder']);
});

browserTest('draft handback cancellation preserves the exact saved bytes and never sends',async t=>{
 const value=structuredClone(review);value.files[0].draft={revision:7,textDigest:'human-digest',text:'exact human bytes'};let confirmation='';
 const f=report(t,{value,options:{discussionHost:true,confirm:async text=>{confirmation=text;return false;}}});await f.surface.ready;
 const input=by(f.root)('reviewInstruction');input.value='Check these exact drafts';input.dispatchEvent(new Event('input'));
 await all(f.root).find(node=>node.dataset.reviewAction==='return-drafts').onclick();
 assert.equal(input.value,'Check these exact drafts');assert.equal(f.opinions.text,input.value);assert.equal(value.files[0].draft.text,'exact human bytes');
 assert.match(confirmation,/publication-a/);assert.match(confirmation,/same.md/);assert.match(confirmation,/7/);assert.match(confirmation,/human-digest/);
 assert.equal(f.calls.some(([op])=>op==='managed.review.discussion.send'),false);
});

browserTest('explicit draft handback keeps applyDrafts true in the same pending envelope after rebind',async t=>{
 const value=structuredClone(review);value.files[0].draft={revision:7,textDigest:'human-digest'};let attempts=0;
 const f=report(t,{value,options:{discussionHost:true,confirm:async()=>true},handle:async op=>{if(op==='managed.review.discussion.send'){if(++attempts===1)throw Error('unknown transport receipt');return {ok:true,value:{accepted:true}};}}});await f.surface.ready;
 const input=by(f.root)('reviewInstruction');input.value='Execute the explicitly listed drafts';input.dispatchEvent(new Event('input'));
 await all(f.root).find(node=>node.dataset.reviewAction==='return-drafts').onclick();await f.surface.bind('publication-next');await all(f.root).find(node=>node.dataset.reviewAction==='send').onclick();
 const sends=f.calls.filter(([op])=>op==='managed.review.discussion.send'||op==='workspace.reviewDiscussion.receipt');assert.equal(sends.length,2);assert.equal(sends[0][1].applyDrafts,true);assert.deepEqual(sends[0][1],sends[1][1]);assert.equal(sends[1][1].objectId,'publication-a');assert.equal(input.value,'');
});

browserTest('a token change during handback confirmation rejects without constructing a send',async t=>{
 const value=structuredClone(review);value.files[0].draft={revision:7,textDigest:'human-digest'};let f;
 f=report(t,{value,options:{discussionHost:true,confirm:async()=>{value.reviewVersion='changed-during-confirm';await f.surface.refresh();return true;}}});await f.surface.ready;
 const input=by(f.root)('reviewInstruction');input.value='Keep my original instruction';input.dispatchEvent(new Event('input'));await all(f.root).find(node=>node.dataset.reviewAction==='return-drafts').onclick();
 assert.equal(f.calls.some(([op])=>op==='managed.review.discussion.send'||op==='workspace.reviewDiscussion.receipt'),false);assert.equal(input.value,'Keep my original instruction');assert.equal(f.opinions.text,input.value);assert.equal(localStorage.getItem('nozeli:review-discussion-send:p:work-a'),null);
});

browserTest('queued A B inputs and later A B replies retain one stable disclosure per exact job',async t=>{
 const native={target:'work-a',source:'native',speaker:'agent'},user={target:'work-a',source:'host',speaker:'user'};
 let entries=[{...user,id:'user-a',jobId:'round-a',sequence:2,text:'A exact input',at:'2026-11-09T10:00:00Z'},{...user,id:'user-b',jobId:'round-b',sequence:3,text:'B exact input',at:'2026-11-09T10:01:00Z'},{...native,id:'reply-a',jobId:'round-a',sequence:4,text:'A exact reply',at:'2026-11-09T10:02:00Z'},{...native,id:'reply-b',jobId:'round-b',sequence:5,text:'B exact reply',at:'2026-11-09T10:03:00Z'}];
 const facts=['review-decision-registered','review-application-blocked','review-application-completed','review-cleanup-completed'].map((kind,index)=>({id:'host-'+index,kind,workId:'work-a',objectId:'publication-a',sequence:6+index,text:kind,source:'host'}));
 const f=report(t,{options:{discussionHost:true},handle:async op=>op==='managed.review.discussion.read'?{ok:true,value:reviewReading(entries,facts)}:null});await f.surface.ready;await f.surface.show();await paintReview();const root=f.surface.localWindow.node;
 const roundA=root.querySelector('[data-message="user-a"]').closest('details'),roundB=root.querySelector('[data-message="user-b"]').closest('details');assert.equal(roundA===roundB,false);assert.equal(roundA.contains(root.querySelector('[data-message="reply-a"]')),true);assert.equal(roundB.contains(root.querySelector('[data-message="reply-b"]')),true);
 assert.deepEqual([...roundA.querySelectorAll('.session-message')].map(node=>node.dataset.message),['user-a','reply-a']);assert.equal(root.querySelector('[data-message="user-b"] time').dateTime,'2026-11-09T10:01:00Z');
 assert.deepEqual([...root.querySelectorAll('.session-task-conversation>[data-host-delta]')].map(node=>node.dataset.hostDelta),['host-0','host-1','host-2','host-3'],'same-object approval facts are never publication-deduplicated');
 roundA.querySelector('summary').click();entries=[{...user,id:'earlier-a',jobId:'round-a',sequence:1,text:'Earlier A original record'},...entries];await f.surface.refresh();await paintReview();assert.equal(root.querySelector('[data-message="user-a"]').closest('details'),roundA);assert.equal(roundA.open,true,'manual disclosure survives a first-message change across a page boundary');
});

browserTest('selection and IME beginning during an in-flight read defer committing the new frame',async t=>{
 const old={id:'old-input',jobId:'root',taskRequestId:'root',sequence:1,speaker:'user',source:'host',target:'frontdesk',text:'Preserve this selected original text'};let blocking=false,release,entered,replyId;
 const f=report(t,{options:{discussionHost:true},handle:async op=>{if(op!=='managed.review.discussion.read')return null;if(blocking){entered();await new Promise(resolve=>{release=resolve;});}return {ok:true,value:reviewReading(replyId?[old,{id:replyId,jobId:'round-a',sequence:2,target:'work-a',speaker:'agent',source:'native',text:'New reply'}]:[old])};}});await f.surface.ready;await f.surface.show();await paintReview();const root=f.surface.localWindow.node,node=root.querySelector('[data-message="old-input"]'),text=node.querySelector('.session-markdown');
 replyId='new-reply';
 blocking=true;let started=new Promise(resolve=>{entered=resolve;});let reading=f.surface.refresh();await started;const range=document.createRange();range.selectNodeContents(text);document.getSelection().removeAllRanges();document.getSelection().addRange(range);const selected=document.getSelection().toString();release();await reading;await paintReview();
 assert.equal(root.querySelector('[data-message="old-input"]'),node);assert.equal(root.querySelector('[data-message="new-reply"]'),null);assert.equal(document.getSelection().toString(),selected);assert.equal(root.querySelector('[data-review-action="new-content"]'),null);
 blocking=false;document.getSelection().removeAllRanges();
 for(let i=0;i<30&&!root.querySelector('[data-message="new-reply"]');i++)await paintReview();
 assert.ok(root.querySelector('[data-message="new-reply"]'));
 replyId='after-ime';blocking=true;started=new Promise(resolve=>{entered=resolve;});reading=f.surface.refresh();await started;const input=root.querySelector('textarea');input.dispatchEvent(new CompositionEvent('compositionstart'));release();await reading;await paintReview();assert.equal(root.querySelector('[data-message="after-ime"]'),null);
 blocking=false;input.dispatchEvent(new CompositionEvent('compositionend'));
 for(let i=0;i<30&&!root.querySelector('[data-message="after-ime"]');i++)await paintReview();
 assert.ok(root.querySelector('[data-message="after-ime"]'));
 await f.surface.save();
});

browserTest('running status and waiting input appear beneath task history',async t=>{
 const f=report(t,{options:{discussionHost:true,workMode:true},handle:async op=>op==='managed.review.discussion.read'?{ok:true,value:{...reviewReading(),active:true,queued:1,queueItems:[{id:'waiting',text:'Queued question',lane:'next'}]}}:null});
 await f.surface.ready;await f.surface.show();await paintReview();
 const root=f.surface.localWindow.node,history=root.querySelector('.managed-review-history'),status=root.querySelector('[data-review-queue]'),queued=root.querySelector('[data-queue-id="waiting"]'),input=root.querySelector('textarea');
 assert.match(status.textContent,/正在处理/);
 assert.match(queued.parentElement.textContent,/Queued question/);
 assert.ok(history.getBoundingClientRect().bottom<=status.getBoundingClientRect().top+1);
 assert.ok(status.getBoundingClientRect().bottom<=queued.getBoundingClientRect().top+1);
 assert.ok(queued.getBoundingClientRect().bottom<=input.getBoundingClientRect().top+1);
 assert.equal(root.querySelector('[data-review-action="discussion-details"]'),null);
});

browserTest('compact review footer keeps model and send on one row and exposes recovery actions only when blocked',async t=>{
 document.documentElement.dataset.workspaceRole='review-discussion';
 document.documentElement.dataset.theme='dark';
 window.__workspaceScope={role:'review-discussion',viewId:'review-window',generation:1,geometry:{bounds:{x:0,y:0,width:innerWidth,height:innerHeight},origin:{x:0,y:0},zoomFactor:1,epoch:1}};
 let blocked=false;
 const f=report(t,{options:{discussionHost:true,workMode:true},handle:async (op,payload)=>{
  if(op==='workspace.reviewDiscussion.bounds')return {ok:true,value:{sequence:payload.sequence}};
  if(op==='managed.collaboration.status')return {ok:true,value:{projectId:'p',schema:1,revision:1,agents:[{target:'work-a',role:'worker',primaryState:'review',stateLabel:'结果待审阅'}]}};
  if(op==='managed.work.chat.read')return {ok:true,value:{...reviewReading(),revision:1,canSend:!blocked,canQueue:true,discussionOnly:!blocked,recoveryTodo:blocked?{todoId:'recovery',revision:1,sourceJob:'failed'}:null,reasons:blocked?['HOST_MAINTENANCE','CHAT_EFFECT_UNKNOWN']:[]}};
  if(op==='managed.work.chat.send')return {ok:true,value:{accepted:true}};
  return null;
 }});
 await f.surface.ready;await f.surface.show();await paintReview();
 const root=f.surface.localWindow.node;
 const footer=root.querySelector('.discussion-composer-actions');
 const send=footer.querySelector('[data-review-action=send]');
 const recovery=root.querySelector('[data-review-action=verify-effects]');
 const model=footer.querySelector('.collaboration-chip');
 assert.ok(model,'Worker model selection is available');
 assert.equal(model.innerText,'模型');
 assert.ok(model.querySelector('.collaboration-dot').getBoundingClientRect().width>0);
 assert.ok(Math.abs((model.getBoundingClientRect().top+model.getBoundingClientRect().bottom)-(send.getBoundingClientRect().top+send.getBoundingClientRect().bottom))<=2);
 assert.equal(footer.querySelector('[data-skill-role]'),null);
 assert.equal(recovery.hidden,true);
 const input=root.querySelector('[data-review-instruction]');
 input.value='待办期间先讨论方案';input.dispatchEvent(new Event('input',{bubbles:true}));
 assert.equal(send.disabled,false);send.click();
 for(let i=0;i<30&&input.value;i++)await paintReview();
 assert.equal(input.value,'');
 blocked=true;await f.surface.refresh();await paintReview();
 input.value='故障期间的补充';input.dispatchEvent(new Event('input',{bubbles:true}));
 assert.equal(send.disabled,false);assert.equal(send.innerText,'排队');assert.equal(recovery.hidden,false);
 assert.match(input.placeholder,/^(Enter|Return) 排队/);
 input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 for(let i=0;i<30&&input.value;i++)await paintReview();
 assert.deepEqual(f.calls.filter(([op])=>op==='managed.work.chat.send').map(([,p])=>[p.text,p.lane,p.revision]),[['待办期间先讨论方案','next',1],['故障期间的补充','normal',1]]);
},{width:390,height:540});

browserTest('compact discussion fits the parent, retains the draft and recovers a rejected resize',async t=>{
 document.documentElement.dataset.workspaceRole='review-discussion';
 const bounds={x:0,y:0,width:720,height:600};
 window.__workspaceScope={role:'review-discussion',viewId:'review-window',generation:1,geometry:{bounds,origin:{x:0,y:0},zoomFactor:1,epoch:1}};
 let refuse=false;
 const f=report(t,{options:{discussionHost:true,workName:'A very long task name '.repeat(8)},handle:async(op,p)=>{
  if(op==='workspace.reviewDiscussion.bounds')return refuse?{ok:false,error:{message:'resize rejected'}}:{ok:true,value:{sequence:p.sequence}};
  return null;
 }});
 await f.surface.ready;await f.surface.show();await paintReview();
 const win=f.surface.localWindow,root=win.node,header=win.header,fold=root.querySelector('[data-local-window-collapse]'),input=root.querySelector('textarea');
 const expanded=root.getBoundingClientRect(),preferred=win.snapshot().size;
 input.value='Private draft';input.dispatchEvent(new Event('input'));input.setSelectionRange(2,6);
 refuse=true;await assert.rejects(win.collapse());refuse=false;
 assert.equal(root.querySelector('.local-window-body').hidden,false);assert.equal(win.snapshot().collapsed,false);
 assert.equal(root.getBoundingClientRect().height,expanded.height);
 fold.click();await paintReview();await win.flush();
 const bar=root.getBoundingClientRect();assert.equal(bar.height,36);assert.ok(bar.width<expanded.width);
 assert.equal(fold.getAttribute('aria-expanded'),'false');assert.equal(fold.innerText.trim(),'展开');
 assert.match(header.innerText,/追加讨论/);assert.match(header.innerText,/草稿/);assert.equal(header.innerText.includes(input.value),false);
 assert.equal(root.querySelector('.local-window-body').hidden,true);assert.equal(root.querySelector('[data-local-window-resize]').hidden,true);
 assert.deepEqual(win.snapshot().size,preferred);
 bounds.width=176;win.update();await win.flush();
 const narrow=root.getBoundingClientRect();assert.ok(narrow.width<=160);
 for(const control of header.querySelectorAll('button')){
  const r=control.getBoundingClientRect();assert.ok(r.width>=26&&r.height>=26&&r.left>=narrow.left&&r.right<=narrow.right&&r.top>=narrow.top&&r.bottom<=narrow.bottom);
 }
 bounds.width=720;header.focus();header.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await paintReview();await win.flush();
 assert.equal(root.getBoundingClientRect().width,expanded.width);assert.equal(root.getBoundingClientRect().height,expanded.height);
 assert.equal(root.querySelector('textarea'),input);assert.equal(input.value,'Private draft');assert.equal(input.selectionStart,2);assert.equal(input.selectionEnd,6);
 assert.equal(f.calls.some(([op])=>op.endsWith('.send')),false);
});

browserTest('short-window hide and reopen preserve the active outer single scroller',async t=>{
 document.documentElement.dataset.workspaceRole='review-discussion';const entry={id:'long-input',jobId:'root',taskRequestId:'root',sequence:1,speaker:'user',source:'host',target:'frontdesk',text:'Long original paragraph. '.repeat(300)};
 const f=report(t,{options:{discussionHost:true},handle:async op=>op==='managed.review.discussion.read'?{ok:true,value:reviewReading([entry])}:null});await f.surface.ready;await f.surface.show();await paintReview();const root=f.surface.localWindow.node,history=root.querySelector('.managed-review-history'),outer=root.querySelector('.local-window-body');
 assert.equal(getComputedStyle(history).overflowY,'visible');assert.ok(outer.scrollHeight>outer.clientHeight);outer.scrollTop=80;const retained=outer.scrollTop;assert.ok(retained>0);await f.surface.hide();await f.surface.show();await paintReview();assert.equal(outer.scrollTop,retained);assert.equal(history.scrollTop,0,'short window does not maintain a second nested scroll position');
 await f.surface.localWindow.collapse();await f.surface.localWindow.collapse(false);await paintReview();assert.equal(outer.scrollTop,retained);
 outer.scrollTop=outer.scrollHeight;assert.ok(root.querySelector('[data-review-action="send"]').getBoundingClientRect().bottom<=outer.getBoundingClientRect().bottom+1,'the existing composer remains reachable as the last single-scroll segment');
},{width:390,height:400});

browserTest('the first report scroll uses the committed publication, while warm reopen keeps the message offset and draft',async t=>{
 const original={id:'original',jobId:'root',taskRequestId:'root',sequence:1,speaker:'user',source:'host',target:'work-a',text:'Original task. '.repeat(50)};
 const publication={id:'publication-record',jobId:'round-a',sequence:2,speaker:'agent',source:'host',target:'work-a',publication:'result',objectId:'publication-a'};
 const tail={id:'after',kind:'review-note',workId:'work-a',objectId:'publication-a',sequence:3,text:'Later host fact. '.repeat(700),source:'host'};
 const f=report(t,{options:{discussionHost:true},handle:async op=>op==='managed.review.discussion.read'?{ok:true,value:reviewReading([original,publication],[tail])}:null});
 await f.surface.ready;await f.surface.show({locatePublication:true});
 const win=f.surface.localWindow.node,history=win.querySelector('.managed-review-history'),target=win.querySelector('[data-publication-object="publication-a"]');
 assert.equal(target?.dataset.message,'publication-record');
 assert.equal(target.getBoundingClientRect().bottom<=history.getBoundingClientRect().bottom+1,true);
 assert.ok(history.scrollTop+100<history.scrollHeight-history.clientHeight,'first show did not follow the tail');
 const input=win.querySelector('textarea');input.value='Keep this draft';input.dispatchEvent(new Event('input'));input.setSelectionRange(3,8);
 history.scrollTop+=90;const before=target.getBoundingClientRect().top-history.getBoundingClientRect().top;
 await f.surface.localWindow.collapse();await f.surface.show();await paintReview();
 assert.equal(win.querySelector('.local-window-body').hidden,false);assert.ok(Math.abs(target.getBoundingClientRect().top-history.getBoundingClientRect().top-before)<=1);
 await f.surface.hide();await f.surface.show();
 assert.ok(Math.abs(target.getBoundingClientRect().top-history.getBoundingClientRect().top-before)<=1);
 assert.equal(input.value,'Keep this draft');assert.equal(input.selectionStart,3);assert.equal(input.selectionEnd,8);
 assert.equal(f.calls.some(([op])=>op.endsWith('.send')),false);
});

browserTest('sending from an open execution history returns to the visible conversation bubbles',async t=>{
 const previous={id:'old-reply',jobId:'round-a',sequence:1,speaker:'agent',source:'native',target:'work-a',text:'Old reply. '.repeat(300)};
 const question={id:'new-question',jobId:'round-b',sequence:2,speaker:'user',source:'host',target:'work-a',text:'Which version?'};
 const answer={id:'new-answer',jobId:'round-b',sequence:3,speaker:'agent',source:'native',target:'work-a',text:'The revised version.'};
 let sent=false;
 const f=report(t,{options:{discussionHost:true,workMode:true},handle:async op=>{
  if(op==='managed.review.discussion.read')return {ok:true,value:reviewReading(sent?[previous,question,answer]:[previous])};
  if(op==='managed.review.discussion.send'){sent=true;return {ok:true,value:{accepted:true,jobId:'round-b'}};}
  if(op==='workspace.reviewDiscussion.processRead')return {ok:true,value:reviewReading([previous]).taskFrame};
 }});
 await f.surface.ready;await f.surface.show();
 const win=f.surface.localWindow.node,history=win.querySelector('.managed-review-history'),process=win.querySelector('[data-task-inline-process]');
 win.querySelector('[data-task-action=process]').click();await paintReview();assert.equal(process.hidden,false);
 const input=win.querySelector('textarea');input.value=question.text;input.dispatchEvent(new Event('input',{bubbles:true}));
 const send=win.querySelector('[data-review-action=send]');
 for(let i=0;i<30&&send.disabled;i++)await paintReview();
 send.click();
 for(let i=0;i<30&&!process.hidden;i++)await paintReview();
 assert.equal(process.hidden,true);
 const user=win.querySelector('[data-message=new-question]'),agent=win.querySelector('[data-message=new-answer]');
 assert.match(user.innerText,/Which version/);assert.match(agent.innerText,/revised version/);
 assert.ok(user.getBoundingClientRect().left>agent.getBoundingClientRect().left);
 assert.ok(getComputedStyle(user).backgroundColor!==getComputedStyle(agent).backgroundColor);
 assert.ok(agent.getBoundingClientRect().bottom<=history.getBoundingClientRect().bottom+1);
 const parent=document.createElement('div');parent.style.width='300px';document.body.append(parent);
 for(const [hostClass,threadClass] of [['tag-chat-window','tag-transcript'],['snapshot-discussion-window','tag-transcript snapshot-card-thread']]){
  const host=document.createElement('div'),thread=document.createElement('div');host.className=hostClass;thread.className=threadClass;host.append(thread);parent.append(host);
  const render=mountThreadTranscript(thread);render([{key:'test',question:'Which version?',reply:'The revised version.'}]);
  const tagUser=thread.querySelector('.tag-message-user'),tagAgent=thread.querySelector('.tag-message-assistant');
  for(const [theme,palette] of [['light','sage'],['dark','sage'],['light','slate'],['dark','slate']]){
   document.documentElement.dataset.theme=theme;document.documentElement.dataset.palette=palette;
   assert.equal(getComputedStyle(tagUser).backgroundColor,getComputedStyle(user).backgroundColor);
   assert.equal(getComputedStyle(tagAgent).backgroundColor,getComputedStyle(agent).backgroundColor);
   assert.ok(tagUser.getBoundingClientRect().left>tagAgent.getBoundingClientRect().left);
  }
  render.disposeOriginalReaders();
 }
 parent.remove();
});

browserTest('task action uses the active discussion job original tool and output records',async t=>{
 let entry={id:'live-activity',jobId:'round-a',sequence:1,target:'work-a',speaker:'agent',source:'native',streaming:true,toolCalls:[{id:'live-read',name:'read',input:{path:'frozen.md'}}]};
 const f=report(t,{options:{discussionHost:true},handle:async op=>{if(op!=='managed.review.discussion.read')return null;const value=reviewReading([entry]);Object.assign(value.taskState.jobs.find(job=>job.id==='round-a'),{status:'running',revision:1,context:{reviewDiscussion:true}});return {ok:true,value};}});await f.surface.ready;await f.surface.show();await paintReview();const root=f.surface.localWindow.node;
 assert.match(root.querySelector('.session-task-detail').textContent,/工具/);
 entry={id:'live-activity',jobId:'round-a',sequence:1,target:'work-a',speaker:'agent',source:'native',text:'Actual streamed output',streaming:true};await f.surface.refresh();await paintReview();assert.match(root.querySelector('.session-task-detail').textContent,/输出/);
});

browserTest('action hints follow later caller routing state without losing other descriptions',async()=>{
 const dialog=document.createElement('dialog'),button=document.createElement('button'),other=document.createElement('input');
 const reason=document.createElement('p');reason.id='routing-reason';reason.textContent='Current route evidence';
 button.title='Legacy hint';setActionButton(button,'send');assert.equal(button.hasAttribute('title'),false);button.setAttribute('aria-describedby',reason.id);dialog.append(button,other,reason);document.body.append(dialog);dialog.showModal();await paintReview();other.focus();other.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true}));button.focus();await paintReview();
 assert.equal(button.getAttribute('aria-describedby').split(/\s+/).includes(reason.id),true);
 const liveRoute='Offline preview: no model request will be made';setUiHint(button,liveRoute);await paintReview();
 assert.equal(document.getElementById('ui-tooltip').textContent,liveRoute);assert.equal(getUiHint(button),liveRoute);assert.equal(button.hasAttribute('title'),false);assert.equal(document.activeElement,button);
 other.focus();assert.equal(document.getElementById('ui-tooltip'),null);assert.equal(button.getAttribute('aria-describedby'),reason.id);dialog.close();dialog.remove();
});

test('overview keeps the full request and embedded progress without calling an old work revision a report edition',t=>{
 dom(t);
 const section=document.createElement('details'),summary=document.createElement('summary');summary.textContent='保留的进展';section.append(summary);
 const view=renderWorkOverview({document,work:{id:'w',name:'同名任务',status:'paused',revision:11,request:'原始请求全文'},publication:{revision:9,objectId:'immutable'},progressSection:section});
 assert.ok(view.contains(section));assert.equal(Boolean(section.open),false);
 const text=all(view).map(node=>node.textContent).join(' ');
 assert.match(text,/原始请求全文/);assert.match(text,/不是本轮最终交付/);
 assert.doesNotMatch(text,/第 9 版报告/);
});
