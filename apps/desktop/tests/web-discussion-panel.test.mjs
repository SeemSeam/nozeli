import test from 'node:test';
import assert from 'node:assert/strict';
import {mountWebDiscussion} from '../src/renderer/web-discussion-panel.mjs';

class Element {
 constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.listeners=new Map();this.selectionStart=this.selectionEnd=0;this._value='';const classes=new Set();
  this.classList={add:(...names)=>names.forEach(name=>classes.add(name)),remove:(...names)=>names.forEach(name=>classes.delete(name)),toggle:(name,force)=>force===undefined?(classes.has(name)?(classes.delete(name),false):(classes.add(name),true)):(force?classes.add(name):classes.delete(name),force),contains:name=>classes.has(name)};}
 set value(value){this._value=value;this.selectionStart=this.selectionEnd=value.length;}get value(){return this._value;}
 setAttribute(){}removeAttribute(){}querySelector(selector){const match=/^:scope > \.([\w-]+)$/.exec(selector);if(!match)throw Error('Unsupported fixture selector: '+selector);return this.children.find(node=>node.classList?.contains(match[1]))??null;}
 append(...nodes){this.children.push(...nodes);}replaceChildren(...nodes){this.children=[...nodes];}
 addEventListener(type,fn){this.listeners.set(type,fn);}focus(){}setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;}
}

test('reopening the same committed webpage retains unsent text selection and node identity',async t=>{
 const previous=globalThis.document;const doc={createElement:tag=>{const node=new Element(tag);node.ownerDocument=doc;return node;},createElementNS:(_namespace,tag)=>{const node=new Element(tag);node.ownerDocument=doc;return node;},addEventListener(){},removeEventListener(){}};globalThis.document=doc;t.after(()=>{globalThis.document=previous;});
 const url='https://example.test/material',other='https://example.test/other';let saved='';
 const panel=mountWebDiscussion({identity:{},call:async(_op,request)=>{if(request.action==='draft')saved=request.text;return {draft:saved,messages:[]};}});t.after(()=>panel.dispose());
 panel.setPage(url);await panel.open({url,token:'original'});const input=panel.node.children.find(n=>n.tagName==='textarea'),send=panel.node.children.at(-1).children[0];
 input.value='未发送的具体问题';input.setSelectionRange(2,6);await panel.flush();await panel.open({url,token:'renewed'});
 assert.equal(panel.node.children.find(n=>n.tagName==='textarea'),input);assert.equal(input.value,'未发送的具体问题');assert.deepEqual([input.selectionStart,input.selectionEnd],[2,6]);assert.equal(send.disabled,false);
 panel.setPage(other);assert.equal(send.disabled,true);assert.equal(input.value,'未发送的具体问题');panel.setPage(url);assert.equal(send.disabled,false);
 input.listeners.get('compositionstart')();await assert.rejects(panel.flush());assert.equal(saved,'未发送的具体问题');assert.equal(input.value,saved);input.listeners.get('compositionend')();await panel.flush();
});

test('navigation during save blocks dispatch and old replies keep their own source',async t=>{
 const previous=globalThis.document,doc={createElement:tag=>Object.assign(new Element(tag),{ownerDocument:doc}),createElementNS:(_,tag)=>doc.createElement(tag),addEventListener(){},removeEventListener(){}};
 globalThis.document=doc;t.after(()=>{globalThis.document=previous;});
 const url='https://example.test/original',calls=[];
 const panel=mountWebDiscussion({identity:{},call:async(_,request)=>{
  calls.push(request.action);
  return {draft:'问题',messages:[{role:'user',text:'历史问题',material:{url,title:'原网页',quote:'原文'},delivery:{truncated:true,textCharacters:5,snapshotTextCharacters:10}}]};
 }});t.after(()=>panel.dispose());
 panel.setPage(url,{loading:true});await panel.open({url,token:'origin',quotePreview:'今天的引用'});
 const [header,,history,input,actions]=panel.node.children,[send,task]=actions.children;
 assert.match(header.textContent,/今天的引用/);assert.equal(send.disabled,true);assert.equal(task.disabled,true);
 panel.setPage(url,{error:'offline'});await send.onclick();assert.deepEqual(calls,['read']);
 panel.setPage(url);const submitting=task.onclick();panel.setPage('https://example.test/next');await submitting;
 assert.deepEqual(calls,['read','draft']);assert.equal(input.value,'问题');
 const source=history.children[0].children[2].textContent;
 assert.ok(source.includes(url));assert.match(source,/原选区：原文/);assert.match(source,/5\/10/);
});
