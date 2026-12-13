import {setActionButton} from './ui-actions.mjs';
import './managed-work-control.css';
const make=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
const labels={pause:'暂停后续调度','stop-current':'停止当前回合','resume':'恢复调度'};
const reasons={'already-held':'已暂停调度','not-held':'没有人工暂停','work-ended':'工作已结束','work-closing':'工作正在收尾','owner-unavailable':'原运行时不可核实','lifecycle-held':'生命周期暂不允许','storage-unknown':'存储结果待核实','unknown-target':'原任务不存在'};
const dispositions={'held':'后续调度已暂停；已准入回合仍可完成','eligible':'原输入具备继续资格，不代表执行成功','waiting-capacity':'等待运行资源','review':'仍待审核，不会自动接受结果','needs-decision':'仍需处理原用户决定','needs-reconciliation':'原执行效果待核查，未重放','unsupported-cold-recovery':'冷开记录不能自动重放','stale':'原绑定已变化，请重新核对','ended':'工作已结束','no-pending-input':'没有可安全续作的原输入，未生成新任务','stopped-unconfirmed':'停止未确认，原运行资源仍保留'};
function nextAction({kind,reason}){
 if(kind==='needs-decision')return ({deviation:'确认任务范围','open-decision':'查看原待办','service-fault-held':'查看服务故障'})[reason]||'查看原任务';
 if(kind==='review')return '查看原成果';
 if(kind==='needs-reconciliation')return '核查执行结果';
 if(['unsupported-cold-recovery','no-pending-input','stopped-unconfirmed','stale'].includes(kind))return '查看原任务';
 return '';
}
export function mountWorkControl({call,current,toast=()=>{},onInspect,confirmStop=()=>window.confirm('停止当前回合？\n先暂停后续调度，再等待原任务保存停稳并核对当前回合退出。\n已保存成果保留。')}){
 const dialog=make('dialog');dialog.className='managed-control-dialog';dialog.setAttribute('aria-label','任务执行控制');const title=make('h2'),facts=make('p'),actions=make('div'),status=make('p'),refresh=make('button','重新核对'),close=make('button');setActionButton(close,'close-view',{label:'关闭'});actions.className='managed-control-actions';status.setAttribute('role','status');refresh.type=close.type='button';dialog.append(title,facts,actions,status,refresh,close);document.body.append(dialog);
 const inspect=make('button');inspect.type='button';inspect.hidden=true;inspect.dataset.workControlNext='';dialog.insertBefore(inspect,refresh);
 const buttons=new Map();for(const action of Object.keys(labels)){const b=make('button',labels[action]);b.type='button';b.dataset.workControlAction=action;b.onclick=()=>void submit(action);actions.append(b);buttons.set(action,b);}
 let selection=null,frame=null,serial=0,reading=false,pending=false,stale=true;const keys=new Map();
 const context=()=>JSON.stringify(current());
 const still=(ticket,identity)=>serial===ticket&&context()===identity&&dialog.open;
 function paint(){
  for(const [action,b]of buttons){const cap=frame?.[action==='stop-current'?'stopCurrent':action];b.disabled=reading||pending||stale||!cap?.allowed;b.title=cap?.reason?(reasons[cap.reason]||cap.reason):'';}
  inspect.disabled=refresh.disabled=reading||pending;
  facts.textContent=frame?(frame.paused?'后续调度已暂停':'当前未人工暂停')+(frame.stop?' · 停止状态：'+({'requested':'等待保存停稳','confirming':'正在核对退出','confirmed':'已确认停稳','unknown':'停止未确认','stale-owner':'原运行身份已变化'}[frame.stop.state]||frame.stop.state):'')+(frame.live?'':' · 本机记录；不会自动连接'):reading?'正在核对原任务…':'原任务状态待核对';
 }
 async function read(){if(!selection)return;const ticket=serial,identity=context(),target=selection;reading=true;stale=true;paint();try{const value=await call('work.control.status',target.workId?{workId:target.workId}:{jobId:target.jobId},current().projectId);if(!still(ticket,identity))return;if(value.schema!==1||value.projectId!==current().projectId||typeof value.projectInstanceId!=='string'||!value.projectInstanceId||(target.workId?value.workId!==target.workId:value.jobId!==target.jobId)||!Number.isSafeInteger(value.controlVersion)||target.workId&&!Number.isSafeInteger(value.workRevision))throw Error('原任务身份或控制版本未核实');frame=value;stale=false;}catch(error){if(still(ticket,identity))status.textContent='读取未确认：'+error.message+'；未连接或重放。';}finally{if(still(ticket,identity)){reading=false;paint();}}}
 async function submit(action){
  if(pending||reading||stale||!frame)return;const cap=frame[action==='stop-current'?'stopCurrent':action];if(!cap?.allowed)return;
  const opening=serial,identityBeforeConfirm=context();
  if(action==='stop-current'){
   pending=true;paint();
   let approved;
   try{approved=await confirmStop();}finally{if(still(opening,identityBeforeConfirm)){pending=false;paint();}}
   if(!approved||!still(opening,identityBeforeConfirm))return;
  }
  const ticket=serial,identity=context(),captured=frame,target=selection,projectId=current().projectId;
  const intent={...(target.workId?{workId:target.workId}:{jobId:target.jobId}),action,expectedProjectInstanceId:captured.projectInstanceId,expectedControlVersion:captured.controlVersion,...(captured.workRevision!=null?{expectedWorkRevision:captured.workRevision}:{}),...(action==='stop-current'&&captured.binding?{ownerId:captured.binding.ownerId,ownerGeneration:captured.binding.ownerGeneration,...(captured.binding.currentJobId==null?{}:{currentJobId:captured.binding.currentJobId})}:{})};
  const signature=JSON.stringify([projectId,intent]),requestKey=keys.get(signature)||crypto.randomUUID();keys.set(signature,requestKey);
  pending=true;paint();status.textContent='正在提交原版本控制请求…';
  inspect.hidden=true;
  try{
   const value=await call('work.control',{...intent,requestKey},projectId);if(!still(ticket,identity))return;
   if(value.projectId!==projectId||value.requestKey!==requestKey||value.projectInstanceId!==captured.projectInstanceId||value.action!==action||
      (target.workId?value.workId!==target.workId:value.jobId!==target.jobId)||value.controlApplied?.applied!==true||value.controlApplied.paused!==(action!=='resume'))throw Error('控制回执身份或结果未核实，请重新核对');
   keys.delete(signature);
   const disposition=value.executionDisposition||{},next=nextAction(disposition);
   const message=action==='stop-current'?(value.controlApplied.stop?.state==='confirmed'?'当前回合已停止。':'当前回合停止待核对。'):action==='resume'?'已解除人工暂停。':'';
   status.textContent=message+({'service-fault-held':'仍受服务故障阻塞。',deviation:'仍需确认任务范围。','open-decision':'原待办尚未决定。'}[disposition.reason]||dispositions[disposition.kind]||'请核对原执行状态。');
   stale=true;await read();if(!still(ticket,identity))return;
   if(next&&onInspect){
    inspect.hidden=false;inspect.textContent=next;
    inspect.onclick=async()=>{
     if(!still(ticket,identity)||pending||reading)return;
     dialog.close();
     try{await onInspect(target,{...value,workRevision:value.workRevision??captured.workRevision});}
     catch(error){if(context()===identity)toast(error.message);}
    };
   }
  }
  catch(error){if(still(ticket,identity)){stale=true;status.textContent='控制未确认：'+error.message+'；未自动重发，请重新核对。';}}
  finally{if(still(ticket,identity)){pending=false;paint();}}
 }
 close.onclick=()=>dialog.close();refresh.onclick=()=>{inspect.hidden=true;status.textContent='';void read();};
 dialog.addEventListener('close',()=>{if(!dialog.open){serial++;selection=null;frame=null;reading=false;pending=false;}});
 return {open(target){if(!current()?.projectId){toast('请先选择项目');return;}serial++;selection=target;frame=null;pending=false;reading=false;stale=true;inspect.hidden=true;title.textContent=target.name+' · 执行控制';status.textContent='暂停不停止当前回合；恢复只解除人工暂停，不代答、不自动采纳成果。';if(!dialog.open)dialog.showModal();void read();},clear(){serial++;selection=null;frame=null;stale=true;pending=false;reading=false;if(dialog.open)dialog.close();}};
}
