// Web discussion body only. Window chrome (title drag, collapse, close, resize)
// lives in the shared local-window shell mounted by online-browser-view; this
// module keeps the business: project + committed-URL binding, draft persistence,
// explicit send/task identity, retry receipts and IME guard. Nothing here ever
// injects into the guest page or auto-sends.
import {setActionButton} from './ui-actions.mjs';
export function mountWebDiscussion({call,identity,onError,isHidden=()=>false}) {
  const doc=document,panel=doc.createElement('div');panel.className='web-discussion';panel.setAttribute('role','group');panel.setAttribute('aria-label','网页讨论');
  const url=doc.createElement('p'),notice=doc.createElement('p'),history=doc.createElement('div'),input=doc.createElement('textarea'),actions=doc.createElement('footer');url.className='web-discussion-url';notice.className='web-discussion-notice';history.className='web-discussion-history';history.setAttribute('role','log');input.setAttribute('aria-label','网页讨论内容');input.maxLength=100000;
  const send=doc.createElement('button'),task=doc.createElement('button');send.type=task.type='button';setActionButton(send,'send',{label:'发送网页材料与问题给前台'});task.textContent='提交任务';task.title='将网页材料和要求直接提交后台';actions.append(send,task);panel.append(url,notice,history,input,actions);
  notice.setAttribute('role','status');
  let binding=null,thread=null,timer=0,queue=Promise.resolve(),busy=false,composing=false,retry=null,liveUrl='',held=false,pageIssue='',errorText='';
  const invoke=({token,url},action,extra={})=>call('web.discussionAction',{...identity,token,url,action,...extra});
  const fail=error=>{errorText=error.message;paint();onError?.(error);};
  const statusLabels={pending:'正在提交',accepted:'已接收',unknown:'接收结果待确认，原输入已保留',queued:'排队中',running:'处理中',transferring:'正在转交后台',completed:'已完成',failed:'失败，原输入已保留；请核对后再发送',cancelled:'已取消',interrupted:'已中断，原输入已保留'};
  function blocked(){return busy||held||!thread||!binding||binding.url!==liveUrl||!!pageIssue;}
  function paint(){
    url.textContent=binding?`网页来源：${binding.url}${binding.quotePreview?'\n选区：'+binding.quotePreview:''}`:'';
    const changed=binding&&binding.url!==liveUrl;
    notice.textContent=changed?'当前网页已改变；请返回原网页继续讨论。':pageIssue||errorText||thread?.projectionError||'仅在发送或提交时提取网页正文，过长时截取。问题限 16000 字符。';
    send.disabled=task.disabled=blocked();input.disabled=busy||held||!thread;
  }
  function showThread(value){
    thread=value;history.replaceChildren();
    for(const message of thread?.messages??[]){
      const article=doc.createElement('article'),label=doc.createElement('strong'),text=doc.createElement('p');
      label.textContent=message.role==='agent'?'Agent':message.action==='task'?'你 · 任务':'你';text.textContent=message.text;article.append(label,text);
      if(message.requestId)article.dataset.requestId=message.requestId;
      if(message.material){
        const source=doc.createElement('p'),{title,url,quote,capturedAt}=message.material,delivery=message.delivery;
        source.className='web-discussion-source';
        const excerpt=quote?'原选区：'+quote.slice(0,120)+(quote.length>120?'…':''):'';
        const range=delivery?.truncated?`发送时已截取 · 正文 ${delivery.textCharacters}/${delivery.snapshotTextCharacters} 字符${quote?.length>2000?' · 选区 2000/'+quote.length+' 字符':''}`:'';
        source.textContent=[title,url,capturedAt,excerpt,range].filter(Boolean).join('\n');
        article.append(source);
      }
      if(message.status){const state=doc.createElement('small');state.textContent=statusLabels[message.status]??message.status;article.dataset.status=message.status;article.append(state);}
      history.append(article);
    }
    paint();
  }
  function save(){clearTimeout(timer);timer=0;if(!binding||!thread)return queue;const bound=binding,text=input.value;const run=queue.catch(()=>{}).then(()=>invoke(bound,'draft',{text}));queue=run;return run;}
  async function open(next){
    await flush();errorText='';
    if(binding?.url===next.url&&thread){binding={...next};paint();return;}
    binding={...next};retry=null;input.value='';showThread(null);
    const bound=binding,value=await invoke(bound,'read');if(binding!==bound)return;
    input.value=value.draft??'';const pending=value.messages?.filter(m=>m.role==='user'&&!m.requestId).at(-1);
    if(pending&&pending.text===input.value)retry={id:pending.id,text:pending.text,action:pending.action};
    showThread(value);input.focus();
  }
  async function submit(action){
    if(blocked()||composing||!input.value.trim())return;
    busy=true;errorText='';const bound=binding,text=input.value;
    retry=retry&&retry.text===text&&retry.action===action?retry:{id:crypto.randomUUID(),text,action};
    paint();
    try{
      await save();
      if(held||binding!==bound||binding.url!==liveUrl||pageIssue)return;
      const value=await invoke(bound,action,{text,messageId:retry.id});if(binding!==bound)return;
      if(input.value===text)input.value=value.draft??'';retry=null;showThread(value);
    }catch(error){fail(error);}finally{busy=false;paint();}
  }
  async function flush(){if(composing)throw Error('网页讨论输入尚未结束。');if(busy)throw Error('正在提交网页讨论，请稍后再试。');await save();}
  input.addEventListener('compositionstart',()=>{composing=true;});input.addEventListener('compositionend',()=>{composing=false;});input.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(()=>void save().catch(fail),250);});
  send.onclick=()=>submit('send');task.onclick=()=>submit('task');
  return {node:panel,open:next=>open(next).catch(fail),setPage(value,{loading,error}={}){
    liveUrl=value;pageIssue=error?'网页不可用，请检查网络并重新加载。':loading?'网页加载中，请稍候。':'';paint();
  },setHeld(value){held=value;paint();},async refresh(){
    if(!thread||busy||isHidden())return;
    const bound=binding,before=input.value,prior=thread;
    try{const value=await invoke(bound,'read');if(binding===bound&&!busy&&thread===prior){if(!composing&&input.value===before&&before===prior.draft&&before!==value.draft)input.value=value.draft??before;showThread(value);}}catch(error){if(binding===bound)fail(error);}
  },flush,dispose(){clearTimeout(timer);}};
}
