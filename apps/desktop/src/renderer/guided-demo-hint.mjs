import './settings-appearance.css';
import './guided-demo-hint.css';

const $=id=>document.getElementById(id),root=$('guided-demo-hint'),bar=$('hint-timer-bar'),live=$('hint-live');
const invoke=async(op,payload={})=>{const result=await window.nozeli.invoke(op,payload);if(!result.ok)throw Error(result.error?.message||'演示提示未就绪');return result.value;};
let measured=0,model=null,frame=0,updatedAt=0,announced='',lastPaused=null,lastPhase='';
// The owner (playback driver) is the only countdown authority; this view only
// interpolates the last published remainingMs between pushes, freezes on pause
// and never restarts a countdown by itself.
// Match the 8px native-surface padding without measuring the clipped viewport.
function measure(){if(root.hidden)return;const height=Math.ceil(root.getBoundingClientRect().height)+16;if(height===measured)return;measured=height;void invoke('workspace.demoHint.size',{height}).catch(error=>console.error(error));}
function announce(text){if(text===announced)return;announced=text;live.textContent=text;}
function tick(){
  frame=0;if(!model?.visible)return;
  // Only the reading phase counts down: preparation has no clock, and pause
  // freezes whatever is left.
  const frozen=model.paused||model.phase!=='reading';
  const remaining=Math.max(0,model.remainingMs-(frozen?0:performance.now()-updatedAt));
  bar.style.transform=`scaleX(${Math.min(1,remaining/model.durationMs)})`;
  const seconds=Math.ceil(remaining/1000);
  $('hint-phase').textContent=model.paused?(model.phase==='reading'?`已暂停 · 剩余 ${seconds} 秒`:'已暂停')
    :model.phase==='acting'?'正在演示操作':`${seconds} 秒后自动${model.endsDemo?'结束':'继续'}`;
  if(!model.paused&&model.phase==='reading'&&remaining>0)frame=requestAnimationFrame(tick);
}
function render(next){
  const changed=next?.key!==model?.key;model=next;updatedAt=performance.now();
  cancelAnimationFrame(frame);frame=0;root.hidden=!next?.visible;if(root.hidden)return;
  document.documentElement.dataset.theme=next.theme==='dark'?'dark':'light';document.documentElement.dataset.palette=next.palette||'sage';
  root.dataset.phase=next.phase||'acting';
  $('hint-chip').textContent=`${next.stepIndex+1} / ${next.stepTotal}`;
  $('hint-title').textContent=next.title;$('hint-detail').textContent=next.detail;
  $('hint-section').textContent=next.section||'自动教程';
  $('hint-target').textContent=next.targetLabel?`位置 · ${next.targetLabel}`:'';$('hint-target').hidden=!next.targetLabel;
  $('hint-result').textContent=next.result?`结果 · ${next.result}`:'';$('hint-result').hidden=!next.result;
  // Reading is skippable while playing; preparation offers nothing to skip.
  $('hint-dismiss').hidden=next.phase!=='reading'||next.paused;
  if(changed){document.body.scrollTop=0;root.classList.remove('hint-in');void root.offsetWidth;root.classList.add('hint-in');announce([next.section,next.title,next.detail,next.result].filter(Boolean).join('。'));}
  else if(lastPhase!=='acting'&&next.phase==='acting'&&!next.paused)announce('正在演示这一步');
  else if(lastPaused!==null&&lastPaused!==!!next.paused)announce(next.paused?'演示已暂停，说明保留':'继续演示');
  lastPaused=!!next.paused;lastPhase=next.phase||'acting';
  tick();measure();
}
$('hint-dismiss').onclick=()=>{if(model)void invoke('workspace.demoHint.dismiss',{key:model.key}).catch(error=>console.error(error));};
window.nozeli.subscribe('workspace.control',event=>{if(event.type==='demo-hint-state')render(event.hint);});
new ResizeObserver(measure).observe(root);
render((await invoke('workspace.bootstrap')).model);
await invoke('workspace.demoHint.ready');window.__nozeliReady=true;
