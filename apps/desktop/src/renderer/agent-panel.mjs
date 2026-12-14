import {createImportedSkillPicker} from './imported-skill-picker.mjs';
import {mountConfiguration} from './configuration-setup.mjs';
import {mountManagedAgent} from './managed-agent-panel.mjs';
import { renderTagMarkdown } from './tag-markdown.mjs';
import './conversation-rendering.css';
import {mountDemoConversation} from './guided-demo-conversation.mjs';
import {setActionButton} from './ui-actions.mjs';
import {setUiHint,getUiHint} from './ui-tooltip.mjs';
const $ = (id) => document.getElementById(id);


import {mountSettingsPanel} from './settings-panel.mjs';
export function mountAgent({ invoke, toast, attachment, getProjectId, isDemoProject, openManaged, openProjectFile, openExternal, openFrozenChange, onMessages = () => {}, subscribe = window.nozeli.subscribe }) {
  // Selection-menu tools and the composer send button are unified actions here;
  // later hint/disabled updates only carry state and never rewrite the icon.
  for(const [id,action] of [['selection-draw','draw'],['selection-note','note'],['selection-discuss','discuss'],['selection-explain','explain'],['send-message','send']]){
    const button=$(id);if(button)setActionButton(button,action);
  }
  const managed = mountManagedAgent({invoke,toast,onMessages,openManaged,openProjectFile,openExternal,openFrozenChange});
  const scope=window.__workspaceScope;
  const ownsConversation=!scope||(scope.role==='surface'&&scope.kind==='conversation');
  let projectId = null;
  let generation = 0;
  let restoredInput;
  const demo=mountDemoConversation({invoke,getProjectId:()=>projectId,onMessages,subscribe,toast});
  const skillPickers=new Map();
  const skillDialog=ownsConversation?document.createElement('dialog'):null;
  if(skillDialog){
    skillDialog.id='conversation-skill-dialog';skillDialog.hidden=true;
    skillDialog.setAttribute('aria-labelledby','conversation-skill-title');
    const title=document.createElement('h2');title.id='conversation-skill-title';title.textContent='本次发送使用的技能';
    const close=document.createElement('button');close.type='button';close.textContent='完成';close.onclick=()=>skillDialog.close();
    skillDialog.append(title);
    for(const role of ['frontdesk','orchestrator']){
      const picker=createImportedSkillPicker({invoke,role,target:role});
      skillDialog.append(picker.root);skillPickers.set(role,picker);
    }
    skillDialog.append(close);document.body.append(skillDialog);
    window.addEventListener('nozeli-conversation-skills',()=>{if(!skillDialog.hidden&&!skillDialog.open)skillDialog.showModal();});
  }
  let filePaths = new Set();
  const legacyArchive = document.createElement('details');
  legacyArchive.id = 'legacy-conversation-history';
  legacyArchive.hidden = true;
  $('conversation').before(legacyArchive);
  async function loadLegacyHistory(id, gen) {
    const [messages, reports, listing] = await Promise.all([
      invoke('agents.messages', {projectId:id}),
      invoke('agents.reports', {projectId:id}),
      invoke('project.list', {projectId:id}),
    ]);
    if (id !== projectId || gen !== generation) return;
    if (listing.ok) filePaths = new Set(listing.value.entries.filter(entry => entry.kind !== 'dir').map(entry => entry.relPath));
    legacyArchive.replaceChildren();
    const summary = document.createElement('summary');
    summary.textContent = '旧版会话与报告（只读，不会重连或重放）';
    legacyArchive.append(summary);
    if (messages.ok) for (const message of messages.value.messages) {
      const article = document.createElement('article');
      article.dataset.legacyMessage = message.id;
      const label = document.createElement('strong'); label.textContent = message.role === 'user' ? '你' : '历史 Agent';
      const body = document.createElement('div');
      renderTagMarkdown(body,String(message.text ?? ''),{filePaths,onFile:target=>openProjectFile?.({projectId:id,...target}),onExternal:openExternal});
      article.append(label,body);legacyArchive.append(article);
    }
    if (reports.ok) for (const report of reports.value.reports) {
      const button = document.createElement('button');button.type='button';button.textContent=report.title;
      button.onclick=()=>openReport(report.id);legacyArchive.append(button);
    }
    legacyArchive.hidden = legacyArchive.childElementCount === 1;
  }


  function setAi(text, state) {
    const node = $('ai-status');
    node.dataset.state = state;
    node.textContent = text;
  }



  async function openReport(reportId) {
    const id = projectId;
    const gen = generation;
    const result = await invoke('agents.report.read', { projectId: id, reportId });
    if (!result.ok) { toast(result.error.message); return; }
    if (id !== projectId || gen !== generation) return;
    if (openManaged) { await openManaged({...result.value,history:true,title:result.value.title+' · 旧版只读报告'}); return; }
    const report = result.value;
    $('empty').hidden = true;
    $('text-host').hidden = true;
    $('pdf-host').hidden = true;
    $('pdf-toolbar').hidden = true;
    $('managed-doc').hidden = false;
    $('managed-doc').textContent = report.text;
    $('file-path').textContent = report.writtenBack === false ? '报告 · 未写回源文件' : report.writtenBack === true ? '报告 · 已检测到源文件变化' : '报告 · 写回未核验';
    $('subject-title').textContent = report.title;
    $('save-status').dataset.state = 'idle';
    $('save-status').textContent = report.writtenBack === false ? '未写回源文件' : report.writtenBack === true ? '源文件有变化' : '写回未核验';
  }

  const configuration = mountConfiguration({document, invoke, autoOpen:false, onError: error => setAi(error.message, 'failed'), onInitialized: async () => {
    if (projectId) await loadProjectSettings(projectId, generation);
  }});

  async function loadProjectSettings(id, gen) {
    try {
      if(await demo.bind(id)){
        if(id!==projectId||gen!==generation)return;
        managed.observeFixture(id,demo.state);
        $('composer').readOnly=false;$('send-message').disabled=false;setUiHint($('send-message'),'发送到离线演示源，不使用模型');
        if(ownsConversation){$('submit-background').disabled=false;$('submit-background').title='提交到离线演示源，不使用模型。';}
        $('selection-explain').disabled=false;setUiHint($('selection-explain'),'演示选区解释 · 固定回复');
        setAi('离线演示 · 非原生 Agent','demo');return;
      }
      const initialized = await configuration.ready;
      if (id !== projectId || gen !== generation) return;
      for(const picker of skillPickers.values())picker.bind(id);
      if(skillDialog)skillDialog.hidden=false;
      void loadLegacyHistory(id, gen).catch(error => {
        if (id === projectId && gen === generation) toast('旧版只读历史加载失败：' + error.message);
      });
      const connect = !scope?.viewState?.draftOnly && !scope?.draftOnly && (initialized || configuration.initialized);
      const ownsConnection = scope?.role === 'shell' || ownsConversation;
      const loaded = await managed.load(id, {connect:ownsConnection&&connect, observe:!ownsConnection, ...(ownsConversation?{input:restoredInput}:{})});
      if (id !== projectId || gen !== generation) return;
      if(!loaded&&connect&&scope?.role==='shell')await managed.enable(id);
      if (!connect) setAi('请完成 Nozeli 配置初始化；仍可阅读项目和历史记录。', 'unavailable');
    } catch (error) {
      if (id === projectId && gen === generation) setAi(error.message, 'failed');
    }
  }
  subscribe('workspace.control', event => {
    if (event.type !== 'drawing-connect' || !ownsConversation || event.projectId !== projectId) return;
    if (scope) { scope.draftOnly = false; scope.viewState = {...scope.viewState, draftOnly:false}; }
    void loadProjectSettings(projectId, generation);
  });
  // The project is already known while its offline conversation is still binding.
  const settingsPanel=mountSettingsPanel({invoke,getProjectId,configuration,isDemo:()=>isDemoProject()||demo.active});
  window.__setProjectView = view => { if (view !== 'reading') window.dispatchEvent(new CustomEvent('project-view-change',{detail:'reading'})); };
  $('quit-stay').addEventListener('click', async () => {
    $('quit-choice').close();
    await invoke('session.quitChoice', { choice: 'stay' });
  });
  $('quit-cancel').addEventListener('click', async () => {
    $('quit-cancel').disabled = true;
    $('quit-error').textContent = '正在取消任务；如等待过久，可以强制退出。';
    try {
      const result = await invoke('session.quitChoice', { choice: 'cancel' });
      if (!result.ok) $('quit-error').textContent = result.error.message;
    } catch (error) {
      $('quit-error').textContent = error.message;
    } finally {
      $('quit-cancel').disabled = false;
    }
  });
  $('quit-force').addEventListener('click', async () => {
    $('quit-force').disabled = true;
    $('quit-error').textContent = '正在强制退出，不等待任务收尾…';
    try {
      const result = await invoke('session.quitChoice', { choice: 'force' });
      if (!result.ok) { $('quit-error').textContent = result.error.message; $('quit-force').disabled = false; }
    } catch (error) {
      $('quit-error').textContent = error.message;
      $('quit-force').disabled = false;
    }
  });
  subscribe('quit.confirm', () => {
    $('quit-error').textContent = '';
    if (!$('quit-choice').open) $('quit-choice').showModal();
  });
  if(ownsConversation)$('composer').addEventListener('input',()=>{if(projectId)restoredInput={projectId,frame:{...scope?.viewState,workspace:{...scope?.viewState?.workspace,draft:$('composer').value},composerMaterials:window.__composerMaterials?.snapshotPersist()}};});
  window.__agentProject = (id, {input} = {}) => {
    void invoke('managed.project.active',{projectId:id||null}).then(result=>{if(!result?.ok)toast(result?.error?.message||'更新活跃项目失败');}).catch(error=>toast(error.message));
    managed.clear({rememberDraft:false});
    demo.clear();
    // The workspace supplies its restored draft explicitly; never infer it from the old composer.
    if (projectId !== id) {
      legacyArchive.replaceChildren();legacyArchive.hidden=true;
    }
    filePaths = new Set();
    projectId = id;
    if(skillDialog){if(skillDialog.open)skillDialog.close();skillDialog.hidden=true;}
    for(const picker of skillPickers.values())picker.bind(null);
    settingsPanel.projectChanged();
    restoredInput = input;
    $('send-message').disabled = true;
    $('submit-background').disabled=true;
    $('selection-discuss').disabled = false;
    $('selection-explain').disabled = true;
    setUiHint($('selection-explain'), '请先完成配置并连接前台 Agent');
    setUiHint($('send-message'), '前台尚未就绪');
    setAi(id ? '正在加载项目会话；草稿不会自动发送。' : '尚未打开项目。', id ? 'pending' : 'unavailable');
    generation += 1;
    const gen = generation;
    if(ownsConversation)$('composer').readOnly=true;
    $('managed-doc').hidden = true;
    const loading=id?loadProjectSettings(id, gen):Promise.resolve();
    return loading;
  };
  // Shared send gate (discussion-thread layer): file-tag discussions and the
 // workspace-snapshot thread card join the same readiness contract.
  const agentSendGate = () => {
    const id = projectId;
    const gated = $('send-message').disabled;
    if (!id || gated || (!managed.active&&!demo.active)) return { ok: false, message: '发送未发出：' + (!id ? '尚未打开项目。' : getUiHint($('send-message')) || 'Agent 尚未就绪或当前内容只读。') };
    return { ok: true, projectId: id };
  };
  window.__agentSelectionAction = async ({ action, excerpt, relPath, materialText, annotationRef, comment = '', background = false }) => {
    const id = projectId;
    const gate = agentSendGate();
    if (!gate.ok) { toast(gate.message); return false; }
    // Point-anchored discussions carry no excerpt by design; their material
    // arrives through the host-verified annotation reference instead.
    if (!excerpt?.trim() && !annotationRef) return false;
    const prompt = annotationRef
      ? action==='explain'?'请解释这处选区。':comment
      : action==='explain'?`请解释：\n${excerpt}`:`${comment}\n\n选区：\n${excerpt}`;
    const context = annotationRef ? { tags: [annotationRef], preserveDraft:true, surface:'discussion', ...(background ? { background: true } : {}) } : { relPath, materialText, preserveDraft:true, surface:'discussion', ...(background ? { background: true } : {}) };
    const result = await (demo.active?demo.send(prompt,context):managed.send(prompt, context)).then(value => ({ ok: true, value }), error => ({ ok: false, error }));
    if (!result.ok) { toast(result.error.message); return false; }
    return { ...result.value, requestId: result.value.requestId ?? result.value.jobId };
  };
  let lastSubmissionNotice='';
  let composerSending=false;
  window.__agentSend = async ({background=false,lane='next'}={}) => {
    if(!ownsConversation||composerSending)return false;
    const id = projectId;
    const materialsApi = window.__composerMaterials;
    const rawText = $('composer').value;
    const reject = reason => { lastSubmissionNotice='发送未发出：'+reason+'；草稿与材料仍保留';$('compose-status').textContent=lastSubmissionNotice;toast(lastSubmissionNotice);return false; };
    if (!id) return reject('尚未打开项目');
    if (!managed.active&&!demo.active) return reject('Agent 尚未启用或连接，请完成配置并重试连接');
    const sendButton=$('send-message');
    const canQueue=sendButton.dataset.canQueue;
    if ((!demo.active&&!background&&lane==='normal'&&canQueue!==undefined)?canQueue!=='true':sendButton.disabled) return reject(getUiHint(sendButton)||'Agent 尚未就绪或当前内容只读');
    if (materialsApi?.blocked()) return reject('有材料未就绪（失败/读取中），请先移除或重新添加再发送');
    const snap = materialsApi?.snapshot();
    const text = rawText;
    const textMaterials = snap?.textMaterials || [];
    if (!text.trim() && !snap?.attachments?.length && !textMaterials.length) return;
    if (textMaterials.length > 20) return reject('文本材料超过 20 项上限');
    const externals = (snap?.attachments || []).filter(a => a.digest);
    // Registered digest refs split into two host-verified classes: explicit
    // drawing PNGs (unchanged contract) and ordinary local files, which travel
    // as fileAttachments for host-side UTF-8 verification and native delivery.
    const drawings = externals.filter(a => a.source === 'drawing');
    const images = drawings.filter(a => a.storage === 'recovery' && a.mime === 'image/png');
    if (images.length !== drawings.length) return reject('涂鸦材料仅支持显式发送的 PNG 截图');
    const files = externals.filter(a => a.source !== 'drawing');
    if (files.length > 20) return reject('文件材料超过 20 项上限');
    if (files.some(a => a.size > 8 * 1024 * 1024)) return reject('单个文件材料超过 8 MiB 上限');
    if (files.reduce((sum, a) => sum + a.size, 0) > 24 * 1024 * 1024) return reject('文件材料合计超过 24 MiB 上限');
    if (images.length > 8 || images.reduce((sum, a) => sum + a.size, 0) > 24 * 1024 * 1024) return reject('图片超过 8 张或 24 MiB 上限');
    // Digest-carrying refs ride fileAttachments with their frozen bytes; the
    // legacy live file-material path stays reserved for digest-less references.
    const relPath = $('attach-file').checked ? attachment() : (snap?.attachments || []).find(a => a.relPath && !a.digest && a.source !== 'selection')?.relPath || null;
    const materialText = relPath && typeof window.__nozeliInput?.text === 'function' ? window.__nozeliInput.text() : null;
    const send=demo.active?demo.send:managed.send;
    const input = text.trim() ? text : images.length ? '请查看附带的涂鸦截图。' : '请查看附带的引用材料。';
    if (!text.trim()) materialsApi?.statusNote('本次附材料发送提示：'+input);
    if(lastSubmissionNotice&&$('toast').textContent===lastSubmissionNotice)$('toast').hidden=true;
    lastSubmissionNotice='';
    const picker=skillPickers.get(background?'orchestrator':'frontdesk');
    const importedSkill=!demo.active&&picker?.selection(id);
    composerSending=true;
    const result = await send(input,{relPath,materialText,background,composerText:rawText,...(importedSkill?{importedSkill}:{}),...(!background&&!demo.active?{lane}:{}),...(textMaterials.length?{textMaterials}:{}),imageAttachments:images.map(a=>({digest:a.digest,mime:a.mime,source:a.source,storage:a.storage,projectId:a.projectId,instanceId:a.instanceId,deliveryId:a.deliveryId})),fileAttachments:files.map(a=>({digest:a.digest,mime:a.mime,source:a.source,storage:a.storage,projectId:a.projectId,instanceId:a.instanceId}))}).then(value=>({ok:true,value}),error=>({ok:false,error})).finally(()=>{composerSending=false;});
    if (projectId!==id) return false;
    if (!result.ok) return reject(result.error.message);
    if (result.value===false) return false;
    picker?.accepted(id,importedSkill);
    if(demo.active&&projectId===id&&$('composer').value===rawText){$('composer').value='';$('composer').dispatchEvent(new Event('input',{bubbles:true}));}
    return result.value;
  };
  return {flushDrafts:()=>managed.flushDrafts(),sentHistory:()=>managed.sentHistory()};
}
