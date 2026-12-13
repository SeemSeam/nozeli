// project-search.mjs sends at most 100 UTF-16 units before the match and
// 200 from its start. The same line may contain several identical matches.
export function searchPreview({preview, column, matchText}, expanded=false) {
  const start=Math.min(column-1,100);
  const left=preview.slice(0,start).replace(/^[\uDC00-\uDFFF]/,'');
  const right=preview.slice(start+matchText.length).replace(/[\uD800-\uDBFF]$/,'');
  if(expanded)return {before:left,match:matchText,after:right};

  // Reserve space for the actual match first. Slice in code points only
  // after mapping the host's column; regex matches may exceed the preview.
  const limit=18;
  const points=Array.from(matchText.slice(0,2*limit));
  if(points.length>limit)return {before:'',match:points.slice(0,limit).join(''),after:'…'};
  const room=limit-points.length,lead=Math.min(5,Math.ceil(room/2));
  const prefix=lead?Array.from(left.slice(-2*lead)).slice(-lead):[];
  const before=prefix.join(''),match=matchText;
  const after=Array.from(right.slice(0,2*room)).slice(0,room-prefix.length).join('');
  return {before:(before.length<column-1?'…':'')+before,match,after:after+(after.length<right.length?'…':'')};
}

export function searchFeedback({count,files,done,stopped,failure,incomplete,mode}) {
  if(failure)return `搜索失败：${failure}`;
  if(stopped)return `搜索已停止 · ${count} 个部分匹配`;
  if(!done)return `搜索中… ${count} 个匹配`;
  if(count)return `${count} 个匹配 · ${files} 个文件`;
  if(incomplete)return '覆盖受限 · 已返回 0 个匹配';
  return mode==='files'?'文件名或路径未找到匹配':'正文未找到匹配';
}

// Keep the query identity beyond the final poll, even with zero results.
// A replacement invalidates every old row immediately, before its debounce.
export function createSearchQueue({projectId,canSearch,invoke,run}) {
  let session=null,timer=null;
  const current=token=>token===session&&token.projectId===projectId()&&canSearch();
  function stop(){
    clearTimeout(timer);timer=null;
    if(!session)return;
    session.stopped=true;
    if(session.running){
      session.running=false;
      void invoke('project.search.cancel',{projectId:session.projectId,requestId:session.requestId}).catch(()=>{});
    }
  }
  function clear(){stop();session=null;}
  function flush(){
    if(timer===null)return;
    clearTimeout(timer);timer=null;
    if(!current(session))return;
    session.requestId=crypto.randomUUID();session.running=true;
    void run(session);
  }
  function schedule(options,delay=150){
    clear();
    session={options,projectId:projectId(),running:false,stopped:false};
    timer=setTimeout(flush,delay);
  }
  function refresh(detail){
    if(!session||session.stopped||session.options.mode!=='content'||!current(session)||
       detail?.projectId!==session.projectId||typeof detail.relPath!=='string'||!detail.relPath)return false;
    // Never filter by existing results: a write can introduce the first hit.
    schedule(session.options,300);
    return true;
  }
  return {schedule,refresh,flush,stop,clear,current,get session(){return session;},get busy(){return timer!==null||!!session?.running;}};
}
