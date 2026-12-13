// A transport failure does not say whether storage has accepted the request.
// Only pre-admission errors / explicit refusals can take the rejection path.
const refused=new Set(['INVALID_PAYLOAD','NATIVE_DRAFT_PENDING','HISTORICAL_SESSION_READ_ONLY','FRONTDESK_CONTEXT_CLEAR_BUSY','PROJECT_OFFLINE','PROJECT_STOPPING','PI_HANDOFF_CONFIRMATION_REQUIRED','WORK_CONTROL_HELD','SERVICE_FAULT_HELD','CHAT_FAULT_PAUSED']);
export function submissionReceipt({result,error,manual,requestKey},jobs,entries){
 if(result?.accepted===false||refused.has(error?.code))return {rejected:true};
 const key=(manual?'task:':'input:')+requestKey;
 const job=jobs?.find(row=>row.key===key&&row.target===(manual?'orchestrator':'frontdesk'));
 const acknowledged=result?.accepted===true&&typeof result.jobId==='string'&&result.jobId;
 if(job&&acknowledged&&job.id!==acknowledged)return {unknown:true,text:'结果待核对'};
 const jobId=job?.id||acknowledged;
 if(!jobId)return {unknown:true,text:'结果待核对'};
 const shown=entries.some(row=>row.speaker==='user'&&(row.jobId===jobId||manual&&row.taskRequestId===jobId));
 const queued=(job||jobs?.find(row=>row.id===jobId))?.status==='queued'||result?.queued===true;
 return {jobId,text:shown?'':manual?'任务已提交':queued?'排队中':'已接收'};
}

export function mountSubmissionReceipt({status,button,snapshot,reload}){
 let active=null,timer;
 function clear(){
  if(!active)return;
  if(active.anchor.parentNode===status)status.replaceChildren();
  clearTimeout(timer);active=null;
 }
 function update(){
  if(!active)return;
  const {anchor,input}=active;
  if(anchor.parentNode!==status){clear();return;}
  const {jobs,entries}=snapshot(),receipt=submissionReceipt(input,jobs,entries);
  if(!receipt.text){clear();return;}
  anchor.textContent=receipt.text;
  if(!receipt.unknown){
   if(!active.confirmed){
    active.confirmed=true;status.replaceChildren(anchor);
    active.input={...input,result:{accepted:true,jobId:receipt.jobId,queued:input.result?.queued}};
    timer=setTimeout(clear,3000);
   }
   return;
  }
  if(active.check)return;
  const owner=active;
  const check=button('核对记录',async()=>{
   if(active!==owner||check.disabled)return;
   check.disabled=true;
   try{
    await reload();if(active!==owner||owner.confirmed)return;
    update();
    if(active===owner&&!owner.confirmed)anchor.textContent='结果待核对 · 未查到明确回执，未重发';
   }catch(error){if(active===owner&&!owner.confirmed)anchor.textContent='结果待核对 · '+error.message;}
   finally{check.disabled=false;}
  });
  active.check=check;status.append(check);
 }
 return {clear,update,show(input){
  clear();const anchor=status.ownerDocument.createElement('span');
  active={input,anchor};status.replaceChildren(anchor);update();
 }};
}
