const phases={checking:'正在检查更新',downloading:'正在下载更新',staging:'正在校验与准备更新',ready:'更新已就绪','waiting-idle':'更新已下载，等待空闲',installing:'正在安全退出并安装更新',current:'已是当前通道最新版本',error:'更新失败，当前版本保留',unsupported:'当前安装仅支持检查更新',stopped:'自动更新已暂停'};
export function mountAutoUpdate({root,invoke,subscribe}){
  const dialog=root.closest('dialog');
  const node=(tag,text='')=>{const el=document.createElement(tag);el.textContent=text;return el;};
  const heading=node('h3','应用更新'),version=node('p'),state=node('p','正在读取更新状态…'),detail=node('p'),policy=node('p');
  state.setAttribute('role','status');detail.className=policy.className='settings-hint';
  const progress=node('progress');progress.hidden=true;progress.setAttribute('aria-label','更新下载进度');
  const label=node('label'),enabled=node('input');label.className='auto-update-toggle';enabled.type='checkbox';label.append(enabled,document.createTextNode(' 自动更新'));
  const actions=node('div');actions.className='dialog-actions';
  const check=node('button','立即检查更新'),cancel=node('button','取消本次下载'),install=node('button','安装并重启');
  const draft=node('p'),back=node('button');draft.setAttribute('role','status');
  back.dataset.updateBack='';
  for(const button of [check,cancel,install,back])button.type='button';
  cancel.hidden=install.hidden=back.hidden=draft.hidden=true;
  actions.append(check,install,cancel,back);
  root.append(heading,version,label,state,detail,progress,policy,draft,actions);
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
    lastValue=value;
    // Update capability is a host fact: an installation without an update
    // channel only reports that state and never offers a download.
    const unavailable=value.checksSupported===false;
    if(value.policy)policy.textContent=value.policy;
    version.textContent='当前版本：'+value.currentVersion+(value.availableVersion?' · 可用版本：'+value.availableVersion:'')+(unavailable?' · 无更新渠道':'');
    enabled.checked=value.enabled===true;
    label.lastChild.textContent=value.supported?' 自动检查、下载并在空闲时安装重启':unavailable?' 自动更新':' 自动检查更新';
    if(!value.policy)policy.textContent=value.supported?'更新包含 Alpha / Beta 预发行。安装并重启只跳过空闲等待，仍会检查未保存编辑和在途任务。':'当前安装环境不支持自动替换，请手动下载安装新版。';
    const cancelled=value.message==='Update cancelled';
    const current=value.message==='No newer applicable release';
    state.textContent=cancelled?'已取消本次下载':unavailable?'此平台暂不支持应用更新':value.phase==='current'&&!current?'等待检查更新':phases[value.phase]||'自动更新待检查';
    detail.textContent=cancelled||current?'':value.message||'';
    // Automatic idle checks do not describe the outcome of a manual request.
    if(declined&&(!installable(value)||declined.version!==value.availableVersion||declined.visit!==dialog.settingsVisit))declined=null;
    if(declined){
      state.textContent='本次未重启，更新已保留';
      detail.textContent=declined.message+' 处理后可再次点击“安装并重启”。';
    }
    const downloading=value.phase==='downloading';progress.hidden=cancel.hidden=!downloading;
    if(downloading){const bytes=value.progress?.received||0,total=value.progress?.total||0;if(total>0){progress.max=total;progress.value=bytes;}else progress.removeAttribute('value');}
    check.disabled=unavailable||busy||['checking','downloading','staging','installing'].includes(value.phase);
    check.textContent=value.phase==='error'?'重试检查更新':'立即检查更新';
    enabled.disabled=unavailable||busy||value.phase==='installing';
    install.hidden=unavailable||!installable(value);
    guard();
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
      if(failure&&op!=='update.install')state.textContent=failure;
    }
  }
  check.onclick=()=>run(lastValue?'update.check':'update.status');
  enabled.onchange=()=>run('update.preferences',{enabled:enabled.checked});
  cancel.onclick=()=>void request('update.cancel').catch(error=>{state.textContent=error.message;});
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
  void refresh().catch(error=>{if(!lastValue){state.textContent=error.message;check.textContent='重试读取状态';}});
  return {refresh,destroy(){unsubscribe();root.removeEventListener('settings-selected',selected);dialog.removeEventListener('settings-dirty-change',guard);root.replaceChildren();}};
}
