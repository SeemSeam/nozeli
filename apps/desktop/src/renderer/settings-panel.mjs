import './settings-panel.css';
import './management-presentation.css';
import {settingsGroups,isSettingsSection} from '../domain/settings-sections.mjs';
import {setActionButton} from './ui-actions.mjs';
import {uiIcon} from './ui-icons.mjs';
import {mountProviderSettings} from './provider-settings.mjs';
import {mountAppearanceSettings} from './settings-appearance.mjs';
import {mountAgentSettings} from './settings-agents.mjs';
import {mountProjectSettings} from './settings-project.mjs';
import './settings-appearance.css';

export function mountSettingsPanel({invoke,configuration,getProjectId=()=>null,isDemo=()=>false}) {
  const $=id=>document.getElementById(id);
  const dialog=$('settings-dialog'),trigger=$('open-settings'),error=$('settings-error');
  const content=dialog.querySelector('.settings-content'),subnav=dialog.querySelector('.settings-subnav');
  setActionButton(trigger,'settings');
  setActionButton($('settings-close'),'close-view',{label:'关闭设置'});
  const zenButton=$('settings-zen');
  function refreshZen(){const active=$('app').classList.contains('focus-mode');zenButton.querySelector('span').textContent=active?'退出 Zen 专注模式':'进入 Zen 专注模式';zenButton.setAttribute('aria-pressed',String(active));}
  zenButton.addEventListener('click',()=>{dialog.close();$('toggle-focus').click();});
  document.addEventListener('zen:change',refreshZen);
  let returnFocus=trigger,selected='settings-appearance';
  const appearance=mountAppearanceSettings({container:$('settings-appearance')});
  const agents=mountAgentSettings({invoke,container:$('settings-agents'),getProjectId,openFrontdesk:()=>select('settings-project-agents',{role:'frontdesk'})});
  const provider=mountProviderSettings({invoke,providers:$('settings-provider'),models:$('settings-models')});
  const projectSettings=mountProjectSettings({invoke,getProjectId});
  const display=$('settings-reading-display');display.innerHTML='<h3>阅读显示</h3><label><input type="checkbox" data-authorship-visible>显示修改者</label><p>影响支持来源标记的文本与 Word，不改变文档内容。</p><p role="status"></p>';
  const authorship=display.querySelector('input'),displayStatus=display.querySelector('[role="status"]');
  let authorshipRequest=0,savingDisplay=false;
  authorship.disabled=true;
  async function syncDisplay(save=false){
    if(savingDisplay)return;
    const request=++authorshipRequest;
    savingDisplay=save;authorship.disabled=true;
    displayStatus.textContent=save?'正在保存…':'正在读取…';
    try{
      const result=await invoke('view.authorship',save?{visible:authorship.checked}:{});
      if(request!==authorshipRequest)return;
      if(!result.ok)throw Error(result.error.message);
      authorship.checked=result.value.visible;authorship.disabled=false;
      displayStatus.textContent=save?'已保存，所有窗口生效。':'';
    }catch(error){
      if(request!==authorshipRequest)return;
      if(save){authorship.checked=!authorship.checked;authorship.disabled=false;}
      displayStatus.textContent=error.message;
    }finally{if(save)savingDisplay=false;}
  }
  authorship.onchange=()=>syncDisplay(true);
  window.nozeli.subscribe('workspace.control',event=>{
    if(event.type==='provider-catalog-changed'&&dialog.open&&!isDemo()&&['settings-provider','settings-models'].includes(selected))void provider.handleCatalogChanged();
    if(event.type!=='authorship-visibility')return;
    authorship.checked=event.visible;
    if(!savingDisplay){authorshipRequest++;authorship.disabled=false;displayStatus.textContent='';}
  });
  function identity(){
    const source=$('project-name'),hasProject=!!getProjectId();
    $('settings-project-name').textContent=hasProject?source.textContent:'未打开项目';
    $('settings-project-path').textContent=hasProject?source.title:'';
    $('settings-project-identity').querySelector('summary').textContent='项目路径 · '+source.textContent;
    $('settings-project-identity').hidden=!hasProject||!selected.startsWith('settings-project-');
    $('settings-copy-project-path').disabled=!hasProject;
  }
  $('settings-copy-project-path').onclick=()=>void invoke('document.clipboard',{action:'write',text:$('settings-project-path').textContent});

  // Both the manual install button and the host's idle/exit checks query this
  // synchronously. Closing the dialog never commits or clears a hidden editor.
  dialog.dirtySection=()=>provider.dirtySection()||agents.dirtySection()||projectSettings.dirtySection()||(savingDisplay?'settings-reading-display':null);
  dialog.otherDraftProject=projectSettings.otherProject;
  dialog.settingsVisit=0;
  const lastInput=new Map();
  dialog.discardProject=id=>{
    if(!id)return;
    projectSettings.discardProject(id);
    agents.discardProject(id);
    for(const [section,entry] of lastInput)if(entry.owner===id)lastInput.delete(section);
    // The reset handler clears related projects and the store in the same turn.
    queueMicrotask(()=>dialog.dispatchEvent(new Event('settings-dirty-change')));
  };
  content.addEventListener('focusin',event=>{
    if(!event.target.matches('input,select,textarea')||!$(selected).contains(event.target))return;
    const scoped=selected.startsWith('settings-project-')||selected==='settings-agents';
    lastInput.set(selected,{control:event.target,owner:scoped?getProjectId():null});
  });
  const groups=dialog.querySelectorAll('.settings-nav [data-settings-section]');
  for(const button of dialog.querySelectorAll('.settings-nav [data-icon]'))button.prepend(uiIcon(button.dataset.icon));
  const subpages=new Map();
  for(const group of settingsGroups){
    if(group.length===1)continue;
    for(const id of group){
      const button=document.createElement('button');button.type='button';button.hidden=true;
      button.textContent=$(id).getAttribute('aria-label').replace(/^当前项目/,'');
      button.setAttribute('aria-controls',id);
      if(id!==group[0])button.dataset.settingsSection=id;
      button.onclick=()=>select(id,{focus:false});subnav.append(button);subpages.set(id,button);
    }
  }
  for(const button of groups)button.onclick=()=>select(button.dataset.settingsSection,{focus:false});
  for(const button of dialog.querySelectorAll('[data-settings-jump]'))button.onclick=()=>select(button.dataset.settingsJump);
  function select(id,{focus=true,role}={}){
    const group=settingsGroups.find(items=>items.includes(id));
    selected=id;identity();error.textContent='';
    for(const button of groups){
      const landing=button.dataset.settingsSection;
      button.setAttribute('aria-controls',landing===group[0]?id:landing);
      if(landing===group[0]&&focus)button.scrollIntoView({block:'nearest'});
      button.setAttribute('aria-current',landing===id?'page':landing===group[0]?'location':'false');
    }
    subnav.hidden=group.length===1;
    for(const [page,button] of subpages){
      button.hidden=!group.includes(page);button.setAttribute('aria-current',page===id?'page':'false');
    }
    for(const section of content.querySelectorAll(':scope > section'))section.hidden=section.id!==id;
    content.scrollTop=0;
    const page=$(id);
    const demoLocked=isDemo()&&['settings-provider','settings-models','settings-agents','settings-initialization','settings-update'].includes(id);
    page.inert=demoLocked;
    if(demoLocked)error.textContent='演示期间只供查看。结束演示后可更改真实配置。';
    if(id.startsWith('settings-project-')&&projectSettings.dirtySection()===id){
      const owner=projectSettings.otherProject();
      if(owner)error.textContent=`项目「${owner}」有未完成的更改。请切回原项目处理。`;
    }
    if(id==='settings-appearance')appearance.refresh();
    if(id==='settings-reading-display')void syncDisplay();
    if(id==='settings-initialization'&&!demoLocked)void configuration.refresh();
    if(id==='settings-agents')void agents.refresh();
    if(id==='settings-models')void provider.refresh();
    if(id==='settings-provider')void provider.refreshProviders();
    if(id.startsWith('settings-project-'))void projectSettings.refresh(id,role);
    page.dispatchEvent(new Event('settings-selected'));
    if(focus){
      const previous=lastInput.get(id)?.control;
      if(previous?.isConnected&&!role)previous.focus();
      if(document.activeElement!==previous||role){page.tabIndex=-1;page.focus({preventScroll:true});}
    }
  }
  function admin(){if(dialog.open)dialog.close();window.dispatchEvent(new Event('nozeli-open-admin'));}
  async function open(section=selected,projectId){
    if(!isSettingsSection(section))section='settings-appearance';
    const scope=window.__workspaceScope;
    if(scope&&scope.role!=='shell'){
      const result=await invoke('workspace.control',{type:'open-settings',projectId:scope.projectId,section});
      if(!result.ok)throw Error(result.error?.message||'主窗口设置暂不可用');
      return;
    }
    if(section==='settings-admin')return admin();
    if(!dialog.open){returnFocus=document.activeElement;dialog.showModal();}
    refreshZen();
    if(projectId&&projectId!==getProjectId()&&(section.startsWith('settings-project-')||section==='settings-agents')){
      select('settings-appearance');error.textContent='项目已切换，请先回到原项目再打开设置。';return;
    }
    dialog.settingsVisit++;
    select(section);
  }
  trigger.addEventListener('click',()=>void open());
  $('settings-close').addEventListener('click',()=>dialog.close());
  let composing=false;
  dialog.addEventListener('compositionstart',()=>{composing=true;});
  dialog.addEventListener('compositionend',()=>{composing=false;});
  dialog.addEventListener('keydown',event=>{if(event.key==='Escape'&&(composing||event.isComposing||event.keyCode===229))event.preventDefault();});
  dialog.addEventListener('cancel',event=>{if(composing)event.preventDefault();});
  dialog.addEventListener('close',()=>{
    composing=false;
    if(dialog.open||document.querySelector('dialog[open]'))return;
    if(returnFocus?.isConnected&&!returnFocus.closest('[inert]'))returnFocus.focus({preventScroll:true});
  });
  function closeOnBackdrop(modal){
    modal.addEventListener('click',event=>{
      if(event.target!==modal)return;
      const r=modal.getBoundingClientRect();
      if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)modal.close();
    });
  }
  closeOnBackdrop(dialog);
  $('settings-initialize').onclick=()=>{if(!configuration.initialized&&!isDemo()){dialog.close();configuration.open();}};
  $('settings-open-admin').onclick=admin;
  const help=$('help-dialog');
  closeOnBackdrop(help);
  setActionButton($('open-help'),'open-help');
  setActionButton($('help-close'),'close-view',{label:'关闭帮助'});
  for(const button of help.querySelectorAll('.help-route'))button.append(uiIcon('chevron-right'));
  $('open-help').onclick=()=>help.showModal();
  $('help-close').onclick=()=>help.close();
  $('help-open-demo').onclick=()=>{help.close();window.dispatchEvent(new Event('nozeli-demo-start'));};
  $('help-shortcuts').onclick=()=>{help.close();void open('settings-general');};
  window.addEventListener('nozeli-open-settings',event=>{
    const detail=event.detail;
    void open(typeof detail==='string'?detail:detail?.section,detail?.projectId);
  });
  return {open,projectChanged(){identity();if(dialog.open)select(selected,{focus:false});}};
}
