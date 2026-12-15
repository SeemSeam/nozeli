import './settings-update.css';
import {uiIcon} from './ui-icons.mjs';

const phases={checking:'正在检查更新',downloading:'正在下载更新',staging:'正在校验与准备更新',ready:'更新已就绪','waiting-idle':'更新已下载，等待空闲',installing:'正在安全退出并安装更新',current:'已是当前通道最新版本',error:'更新失败，当前版本保留',unsupported:'当前安装仅支持检查更新',stopped:'自动更新已暂停'};
const platforms={darwin:'macOS',win32:'Windows',linux:'Linux'};
export function mountAutoUpdate({root,invoke,subscribe}){
  const dialog=root.closest('dialog');
  const node=(tag,text='')=>{const el=document.createElement(tag);el.textContent=text;return el;};
  const heading=node('h3','版本与更新');
  const card=node('div'),identity=node('div'),product=node('div'),platform=node('span');
  card.className='update-card';identity.className='update-identity';platform.className='update-platform';
  const version=node('strong'),available=node('p');
  version.className='update-version';available.className='update-available';
  product.append(node('strong','Nozeli'),version,available);
  identity.append(uiIcon('book-open'),product,platform);

  const summary=node('div'),state=node('p','正在读取更新状态…'),detail=node('p');
  summary.className='update-summary';state.className='update-state';detail.className='update-detail';
  state.setAttribute('role','status');
  const progress=node('progress'),amount=node('span'),transfer=node('div');
  progress.setAttribute('aria-label','更新下载进度');
  transfer.className='update-transfer';transfer.append(progress,amount);transfer.hidden=progress.hidden=true;
  const actions=node('div');actions.className='dialog-actions';
  const check=node('button','立即检查更新'),cancel=node('button','取消本次下载'),install=node('button','安装并重启');
  const draft=node('p'),back=node('button');draft.setAttribute('role','status');
  back.dataset.updateBack='';draft.className='update-warning';
  check.className=install.className='update-primary';check.disabled=true;
  for(const button of [check,cancel,install,back])button.type='button';
  cancel.hidden=install.hidden=back.hidden=draft.hidden=true;
  actions.append(check,install,cancel);
  summary.append(state,actions);
  card.append(identity,summary,transfer,detail,draft,back);

  const label=node('label'),enabled=node('input'),preference=node('span'),description=node('span');
  label.className='auto-update-toggle';enabled.type='checkbox';enabled.disabled=true;
  preference.append(node('strong','自动更新'),description);label.append(preference,enabled);
  const support=node('div'),policy=node('p');
  support.className='update-support';support.append(node('h4','更新说明'),policy);support.hidden=true;
  root.append(heading,card,label,support);
  let busy=false,lastValue,revision=0,declined;
  const installable=value=>value?.supported&&['ready','waiting-idle'].includes(value.phase);
  function guard(){
    const section=dialog.dirtySection?.();
    const storeProject=document.getElementById('local-resource-store')?.dirtyProject?.();
    const blocked=Boolean(section||storeProject);
    back.hidden=!section;draft.hidden=!blocked;
    let warning='';
    if(section){
      const name=document.getElementById(section).getAttribute('aria-label');
      const owner=section.startsWith('settings-project-')&&dialog.otherDraftProject();
      warning=`「${name}」有更改尚未保存或仍在提交。${owner?'请先切回项目「'+owner+'」处理。':'请先返回处理。'}`;
      back.textContent=`返回${name}`;
    }
    if(storeProject)warning+='资源商店有未保存的更改，请回到对应项目的资源商店保存或放弃更改。';
    draft.textContent=blocked?warning+'更新不会代为保存或放弃更改。':'';
    install.disabled=busy||blocked||!dialog.dirtySection||!installable(lastValue);
    return blocked;
  }
  function render(value){
    const previous=lastValue;
    lastValue=value;
    // Update capability is a host fact: an installation without an update
    // channel only reports that state and never offers a download.
    const unavailable=value.checksSupported===false;
    if(previous?.currentVersion!==value.currentVersion)version.textContent='当前版本：'+value.currentVersion;
    if(previous?.availableVersion!==value.availableVersion)available.textContent=value.availableVersion?'可用版本：'+value.availableVersion:'';
    if(previous?.platform!==value.platform||previous?.arch!==value.arch){
      const system=platforms[value.platform]||value.platform;
      platform.textContent=[system,value.arch].filter(Boolean).join(' ');
    }
    enabled.checked=value.enabled===true;
    description.textContent=unavailable?'无更新渠道，无法开启自动更新。':value.supported
      ?'自动检查并下载更新，空闲时安装并重启。':'仅自动检查更新，新版本需手动安装。';
    if(previous?.policy!==value.policy){policy.textContent=value.policy||'';support.hidden=!value.policy;}
    const cancelled=value.message==='Update cancelled';
    const current=value.message==='No newer applicable release';
    let status=phases[value.phase]||'自动更新待检查';
    if(unavailable)status='此平台暂不支持应用更新';
    else if(cancelled)status='已取消本次下载';
    else if(value.phase==='current'&&!current)status='等待检查更新';
    let message=cancelled||current||value.message===value.policy?'':value.message||'';
    if(current&&value.phase==='unsupported'&&!unavailable)message='当前通道未发现可用的新版本。';
    card.dataset.phase=unavailable?'unsupported':value.phase;
    // Automatic idle checks do not describe the outcome of a manual request.
    if(declined&&(!installable(value)||declined.version!==value.availableVersion||declined.visit!==dialog.settingsVisit))declined=null;
    if(declined){
      status='本次未重启，更新已保留';
      message=declined.message+' 处理后可再次点击“安装并重启”。';
    }
    // Progress events should not repeatedly announce the same live status.
    if(state.textContent!==status)state.textContent=status;
    if(detail.textContent!==message)detail.textContent=message;
    const downloading=value.phase==='downloading';
    transfer.hidden=progress.hidden=cancel.hidden=!downloading;
    if(downloading){
      const {received=0,total=0}=value.progress||{};
      if(total>0){
        progress.max=total;progress.value=received;
        amount.textContent=Math.floor(progress.value*100/total)+'%';
      }else{
        progress.removeAttribute('value');
        amount.textContent=received?'已下载 '+received.toLocaleString('zh-CN')+' 字节':'';
      }
    }
    check.disabled=unavailable||busy||['checking','downloading','staging','installing'].includes(value.phase);
    check.textContent=value.phase==='error'?'重试检查更新':'立即检查更新';
    enabled.disabled=unavailable||busy||value.phase==='installing';
    install.hidden=unavailable||!installable(value);
    check.classList.toggle('update-primary',install.hidden);
    guard();
  }
  function showFailure(message){
    card.dataset.phase='error';
    state.textContent=lastValue?'更新操作失败':'无法读取更新状态';
    detail.textContent=message;
    if(!lastValue){check.textContent='重试读取状态';check.disabled=false;}
  }
  // A subscribed status may overtake the initial read or another IPC reply.
  async function request(op,payload={}){
    const started=++revision;
    const result=await invoke(op,payload);
    if(!result.ok)throw Error(result.error?.message||'更新操作失败');
    if(started===revision)render(result.value);
    return result.value;
  }
  async function run(op,payload){
    if(busy)return;
    busy=true;check.disabled=enabled.disabled=true;
    declined=null;
    if(lastValue)render(lastValue);
    const visit=dialog.settingsVisit,version=lastValue?.availableVersion;
    let failure,result;
    try{result=await request(op,payload);}catch(error){failure=error.message;}
    finally{
      busy=false;
      if(op==='update.install'&&visit===dialog.settingsVisit&&(failure||installable(result)&&result.availableVersion===version)){
        declined={visit,version,message:failure||result.message||'请确认所有窗口均已保存。'};
      }
      if(lastValue)render(lastValue);else check.disabled=false;
      if(failure&&op!=='update.install')showFailure(failure);
    }
  }
  check.onclick=()=>run(lastValue?'update.check':'update.status');
  enabled.onchange=()=>run('update.preferences',{enabled:enabled.checked});
  cancel.onclick=()=>void request('update.cancel').catch(error=>showFailure(error.message));
  back.onclick=()=>{
    const section=dialog.dirtySection();
    if(section)window.dispatchEvent(new CustomEvent('nozeli-open-settings',{detail:section}));else guard();
  };
  install.onclick=async()=>{
    if(!dialog.open||root.hidden||guard()||install.disabled)return;
    const content=root.parentElement,scroll=content.scrollTop,opened=dialog.settingsVisit;
    // Only suspend this clean modal. The host still queries all windows and
    // coordinates document, task and shutdown guards before any restart.
    dialog.close();
    await run('update.install');
    if(lastValue.phase==='installing'||dialog.open||root.hidden||dialog.settingsVisit!==opened||document.querySelector('dialog[open]'))return;
    dialog.showModal();content.scrollTop=scroll;
    (install.hidden||install.disabled?check:install).focus({preventScroll:true});
  };
  function selected(){if(lastValue)render(lastValue);else guard();}
  root.addEventListener('settings-selected',selected);
  dialog.addEventListener('settings-dirty-change',guard);
  const unsubscribe=subscribe('update',value=>{revision++;render(value);});
  const refresh=()=>request('update.status');
  void refresh().catch(error=>{if(!lastValue)showFailure(error.message);});
  return {refresh,destroy(){unsubscribe();root.removeEventListener('settings-selected',selected);dialog.removeEventListener('settings-dirty-change',guard);root.replaceChildren();}};
}
