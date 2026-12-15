import test from 'node:test';
import assert from 'node:assert/strict';
import {createSearchQueue,searchFeedback,searchPreview} from '../src/renderer/project-search-view-state.mjs';

test('重复中文命中按当前 UTF-16 列切摘要，正则高亮实际匹配而非第一次出现的文字',()=>{
  const matchText='本地42备注';
  const left='序'.repeat(135)+matchText+'章节甲😀乙';
  const hit=Object.freeze({column:left.length+1,preview:left.slice(-100)+matchText+'第二处的说明'.repeat(20),matchText});
  const {before,match,after}=searchPreview(hit);
  assert.ok(before.endsWith('甲😀乙'));
  assert.equal(match,matchText);
  assert.ok(after.startsWith('第二处'));
  assert.ok([...before+match+after].length<=20);
  const expanded=searchPreview(hit,true);
  assert.equal(expanded.before,left.slice(-100));
  assert.equal(expanded.before+expanded.match+expanded.after,hit.preview);
});

test('两端预览截到代理对中间、首列、零宽与超过预览长度的实际匹配',()=>{
  const hit={column:102,preview:'😀'.slice(1)+'甲'.repeat(99)+'🙂'+'乙'.repeat(197)+'😀'.slice(0,1),matchText:'🙂'};
  for(const expanded of [false,true]){
    const {before,match,after}=searchPreview(hit,expanded);
    assert.ok(before.isWellFormed()&&after.isWellFormed());
    assert.equal(match,'🙂');
  }
  assert.deepEqual(searchPreview({column:1,preview:'开头',matchText:''}),{before:'',match:'',after:'开头'});
  const long='甲'+'😀'.repeat(150);
  const regex={column:1,preview:long.slice(0,200),matchText:long};
  const short=searchPreview(regex);
  assert.ok(short.match.isWellFormed()&&long.startsWith(short.match));
  assert.equal(short.after,'…');
  assert.deepEqual(searchPreview(regex,true),{before:'',match:long,after:''});
});

test('失败、覆盖不足、停止或进行中均不报完整零命中',()=>{
  const empty={count:0,files:0,done:true,mode:'files'};
  assert.match(searchFeedback(empty),/未找到匹配/);
  for(const state of [{failure:'无效表达式'},{incomplete:true},{stopped:true},{done:false}]){
    assert.doesNotMatch(searchFeedback({...empty,...state}),/未找到匹配/);
  }
  assert.match(searchFeedback({...empty,count:22,files:13,incomplete:true}),/22 个匹配 · 13 个文件/);
});

const options={query:'本地.+备注',mode:'content',include:'*.md',exclude:'备份/**',regex:true,caseSensitive:true,wholeWord:false};
const write={projectId:'A',relPath:'笔记.md'};
function fixture(t,initial=options){
  t.mock.timers.enable({apis:['setTimeout']});
  const state={projectId:'A',available:true,requests:[],cancellations:[]};
  state.queue=createSearchQueue({projectId:()=>state.projectId,canSearch:()=>state.available,
    invoke:async(op,payload)=>state.cancellations.push({op,...payload}),run:token=>state.requests.push(token)});
  state.queue.schedule(initial);state.queue.flush();
  return state;
}

for(const mode of ['all','content'])test(`${mode} 写回立即废止旧请求，连续通知只重发一次，零命中后重加仍可刷新`,t=>{
  const {queue,requests,cancellations}=fixture(t,{...options,mode});
  const [old]=requests;
  assert.equal(queue.refresh({...write,projectId:'B'}),false);
  assert.equal(queue.refresh({projectId:'A'}),false);
  assert.ok(queue.current(old));
  assert.equal(queue.refresh(write),true);
  assert.equal(queue.current(old),false);
  assert.deepEqual(cancellations,[{op:'project.search.cancel',projectId:'A',requestId:old.requestId}]);
  t.mock.timers.tick(200);
  queue.refresh({...write,relPath:'新增.md'});
  t.mock.timers.tick(150);
  assert.equal(requests.length,1);
  t.mock.timers.tick(500);
  assert.equal(requests.length,2);
  assert.deepEqual(requests[1].options,{...options,mode});
  requests[1].running=false; // Last poll completed without any matches.
  assert.equal(queue.busy,false);
  assert.equal(queue.refresh(write),true);
  t.mock.timers.tick(500);
  assert.equal(requests.length,3);
  assert.notEqual(requests[2].requestId,requests[1].requestId);
  assert.equal(queue.current(requests[1]),false);
  assert.ok(queue.current(requests[2]));
});

test('停止、清空、变更项目或暂不可用均不让待刷新查询重启',t=>{
  const state=fixture(t),{queue,requests}=state;
  for(const action of [()=>queue.stop(),()=>queue.clear(),()=>{state.projectId='B';},()=>{state.available=false;}]){
    state.projectId='A';state.available=true;
    queue.schedule(options);
    assert.equal(queue.refresh(write),true);
    action();
    assert.equal(queue.refresh(write),false);
    t.mock.timers.tick(500);
  }
  assert.equal(requests.length,1);
});

test('文件或快速打开替换待刷新正文；立即 Enter 后同词重查也不接纳旧结果',t=>{
  const {queue,requests}=fixture(t);
  queue.refresh(write);
  queue.schedule({query:'笔记',mode:'files'});
  queue.flush();
  assert.equal(queue.refresh(write),false);
  t.mock.timers.tick(500);
  assert.deepEqual(requests.map(r=>r.options.mode),['content','files']);
  queue.schedule(options);queue.flush();
  assert.equal(queue.current(requests[0]),false);
  assert.equal(queue.current(requests[1]),false);
  assert.ok(queue.current(requests[2]));
});
