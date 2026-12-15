import {mountExternalOpen,mountExternalDisplay} from './external-open-view.mjs';
import {layoutGroups} from '../domain/workspace-layout.mjs';
import {encodeRecoveryBytes,decodeRecoveryBytes,recoveryPptModel} from '../domain/office-recovery.mjs';
import { mountContextMenu } from './context-menu.mjs';
import { captureReading, restoreReading } from './reading-position.mjs';
import {createDiscussionDrafts,ownsDiscussionReceipt} from './surface-identity-state.mjs';
import {mountRegionDrawing,compositeDrawing} from './region-drawing.mjs';
import {uiIcon} from './ui-icons.mjs';
import {mountLocalResourceStore} from './local-resource-store.mjs';
import {setActionButton} from './ui-actions.mjs';
import {setUiHint,getUiHint} from './ui-tooltip.mjs';
import {readFileAvailability} from './file-availability.mjs';
import {createFileIcon,updateFileIcon} from './file-icons.mjs';
import './file-icons.css';
import { mountDocumentAuthorship } from './document-authorship.mjs';
import { mountDocumentComparison, versionCaption } from './document-comparison.mjs';
import './document-comparison.css';
import {captureTextCopy,verifiedTextCopy,downloadTextCopy} from './document-export.mjs';
import { mountImage } from './image-view.mjs';
import { mountFileLabels } from './file-labels.mjs';
import { mountTexWorkspace } from './tex-workspace.mjs';
import { mountMarkdownWorkspace, isMarkdownPath } from './markdown-workspace.mjs';
import { mountWebWorkspace, closeIsolatedSurfaces, isWebEntry } from './isolated-surfaces.mjs';
import { mountPpt } from './ppt-view.mjs';
import { mountSheet } from './sheet-view.mjs';
import { mountWord } from './word-view.mjs';
import { tagDisplayOrdinals } from './tag-numbering.mjs';
import {createAnnotationNavigation} from './annotation-navigation.mjs';
import { mountFileNavigator } from './file-navigator.mjs';
import {mountSearchSurface} from './search-surface.mjs';
import { mountFileTreeActions } from './file-tree-actions.mjs';
import {mountProjectFileRefresh} from './project-file-refresh.mjs';
import { tagProjectionContent } from './tag-projection-state.mjs';
import { mountComposerMaterials } from './composer-materials.mjs';
import { mountDocumentContextMenu, formatEditor, findInReadingSurface, pdfPageReference } from './document-context-menu.mjs';
import './context-menu.css';
import { mountDocumentDiff } from './document-diff.mjs';
import { flushManagedReviews, applyManagedReviewBarrier, managedReviewComposing } from './managed-review.mjs';
import { createSaveDrain, createTextSaveSchedule } from './save-drain.mjs';
import { captureDocumentGuard, recoveryInputKey } from './recovery-input.mjs';
import './managed-review.css';
import { mountFrozenChangeReader, mountTexPdfComparison } from './frozen-change-reader.mjs';
import { openDiffSelectionDiscussion } from './diff-selection-discussion.mjs';
import {mountWorkspaceTitleDrag} from './workspace-title-drag.mjs';
import {usesNativeWindowChrome} from './window-chrome.mjs';
import { createTagSessionProjection } from './tag-session-projection.mjs';
import { mountPdf } from './pdf-view.mjs';
import { languageIdForPath, isCodePath } from './code-language.mjs';
import { mountText } from './text-view.mjs';
import { ChangeSet } from '@codemirror/state';
import { codeMirrorAdapter, remoteDocumentChange } from './editor-adapter.mjs';
import { rebaseDocumentEvent } from './document-collaboration.mjs';
import { openSearchPanel } from '@codemirror/search';
import { anchorText,anchorAdvisory,textChangeSet } from '../domain/tag-anchors.mjs';
import { mountWorkspace } from './workspace.mjs';
import { mountAgent } from './agent-panel.mjs';
import { makeAnchorTag, makeNoteTag, flushTagWindows, disposeTagWindows, updateDiscussionLocation } from './note-tag.mjs';
import './local-window.css';
import { managedWorkRecords } from '../domain/managed-work-records.mjs';
import {renderTagMarkdown} from './tag-markdown.mjs';
import {markdownSelection,markdownRange,markdownPoint,markdownPointRange} from './markdown-source.mjs';
import {mountAnnotationComposer,describeAnnotationSource} from './annotation-composer.mjs';
import './immersive-ui.css';
import {panelButton,observePanelWidth} from './panel-menu.mjs';
import {mountInterfaceAppearance,mountDrawingLauncher} from './interface-appearance.mjs';
import {mountWorkspaceSnapshot} from './workspace-snapshot.mjs';
import {mountWorkspaceGroups} from './workspace-groups.mjs';
import {mountGuidedDemo} from './guided-demo.mjs';
import {mountGuidedAgentLesson} from './guided-agent-lesson.mjs';
import {createProjectSwitches,requireProjectSwitch} from './project-switches.mjs';
import {mountDemoSurface} from './guided-demo-surface.mjs';
import {mountAutoUpdate} from './auto-update-view.mjs';
import {mountProjectAttention} from './project-attention.mjs';
import './project-attention.css';
import {mountAdminAgent} from './admin-agent.mjs';

const workspaceBootstrap = await window.nozeli.invoke('workspace.bootstrap', {});
if (!workspaceBootstrap.ok) throw new Error(workspaceBootstrap.error?.message || '工作区身份无法读取');
const workspaceScope = workspaceBootstrap.value;
window.__workspaceScope = workspaceScope;
document.documentElement.dataset.workspaceRole = workspaceScope.role;
document.documentElement.dataset.workspaceKind = workspaceScope.kind || '';
if(workspaceScope.role==='review-discussion'){
 const {mountNativeReviewDiscussion}=await import('./review-discussion.mjs');
 await mountNativeReviewDiscussion({root:document.getElementById('app'),scope:workspaceScope,invoke:window.nozeli.invoke,subscribe:window.nozeli.subscribe});
}else if(workspaceScope.role==='surface'&&workspaceScope.kind==='terminal'){
  // Retired terminal panes remain explicit instead of showing a fabricated view.
  // Keep the ready handshake so native window lifecycle remains observable.
  const root=document.createElement('section');root.className='work-terminal-removed';root.setAttribute('aria-label','终端工作面已移除');
  const note=document.createElement('p');note.setAttribute('role','status');
  note.textContent='此工作面来自旧版终端布局，当前没有可显示的真实终端画面，也不会伪造。请关闭本窗格，回到主窗口的对话与工作面板查看会话进展。';
  root.append(note);document.getElementById('app').replaceChildren(root);
  await invoke('workspace.ready',{});
  const ready=await invoke('workspace.ready',{contentReady:true});if(!ready.ok)throw Error(ready.error.message);
  window.__nozeliReady=true;
}else if(workspaceScope.role==='surface'&&workspaceScope.kind==='task-process'){
  const {mountTaskWorkspace}=await import('./task-workspace.mjs');
  await mountTaskWorkspace({root:document.getElementById('app'),scope:workspaceScope,invoke:window.nozeli.invoke,subscribe:window.nozeli.subscribe});
}else if(workspaceScope.role==='surface'&&workspaceScope.kind==='project-terminal'){
  const {mountProjectTerminal}=await import('./project-terminal-view.mjs');
  await mountProjectTerminal({root:document.getElementById('app'),scope:workspaceScope,invoke:window.nozeli.invoke,subscribe:window.nozeli.subscribe});
}else if(workspaceScope.role==='surface'&&workspaceScope.kind==='web'){
  const {mountOnlineBrowser}=await import('./online-browser-view.mjs');
  const online=mountOnlineBrowser({root:document.getElementById('app'),scope:workspaceScope,invoke:window.nozeli.invoke,subscribe:window.nozeli.subscribe});
  await online.ready;
}else{
const isSurface = workspaceScope.role === 'surface';
// What the last document open in this surface returned, and the restore to rerun when its failure is retried.
let restoredDocumentOpen = null, restoreRetry = null;
const isConversation = isSurface && workspaceScope.kind === 'conversation';
const isDocumentMirror = isSurface && workspaceScope.kind === 'document' && workspaceScope.readOnly === true;
const documentSource = workspaceScope.kind === 'document' ? workspaceScope.documentSource || {type:'project'} : {type:'project'};
const isReviewDocument = documentSource.type !== 'project';
const documentReadOnly = () => isDocumentMirror || documentSource.type === 'review-version' || ui.file?.readOnly === true || ui.file?.sourceReadOnly === true;
const ownsDocumentEvent = event => event.projectId === workspaceScope.projectId && event.relPath === workspaceScope.relPath && (isReviewDocument ? event.documentKey === workspaceScope.documentKey : !event.documentSource || event.documentSource.type === 'project');
let documentPublishTimer = 0;
let mirrorRevision = -1;
let pendingMirrorBuffer = null;
let publishedOfficeFile = null;
let publishedOfficeRevision = -1;
let workspaceGroups = null;
let guidedDemo = null;

const $ = (id) => document.getElementById(id);
let pptRecoveryControls=null;
function showPptRecovery(file,info){
  pptRecoveryControls?.remove();pptRecoveryControls=null;
  if(isReviewDocument||documentReadOnly()||!info?.sourceChanged&&!info?.recoverable?.length)return;
  const project=ui.project,box=document.createElement('section');box.id='ppt-source-recovery';box.setAttribute('role','status');
  const text=document.createElement('p');text.textContent=info.sourceChanged?'原 PPTX 已在外部更改；当前恢复的是旧版本保留草稿，原件未修改。':'其他源版本的 PPTX 草稿仍保留，可按需恢复。';box.append(text);
  const reopen=async choice=>{
    if(ui.file!==file||ui.project!==project)return;
    const saved=await flushNow();if(!saved.ok){workspace.toast(saved.error?.message||'草稿未保存，未切换版本');return;}
    if(ui.file!==file||ui.project!==project)return;
    await enqueue(()=>openFileNow(file.relPath,null,true,choice),true);
  };
  const disk=document.createElement('button');disk.type='button';disk.textContent='查看当前磁盘版（保留草稿）';disk.onclick=()=>void reopen({sourceOnly:true}).catch(error=>workspace.toast(error.message));box.append(disk);
  if(info.recoverable?.length){
    const select=document.createElement('select');select.setAttribute('aria-label','保留的 PPTX 草稿版本');
    for(const [index,record]of info.recoverable.entries()){const option=document.createElement('option');option.value=record.digest;option.textContent=record.updatedAt?'源版本保留稿 · '+new Date(record.updatedAt).toLocaleString():'源版本保留稿 '+(index+1);select.append(option);}
    const restore=document.createElement('button');restore.type='button';restore.textContent='恢复所选保留稿';restore.onclick=()=>void reopen({recoverDigest:select.value}).catch(error=>workspace.toast(error.message));box.append(select,restore);
  }
  $('reader-scroll').before(box);pptRecoveryControls=box;
}
const recoverResourceButton=document.createElement('button');recoverResourceButton.type='button';recoverResourceButton.textContent='已恢复原文件，继续编辑';recoverResourceButton.hidden=true;$('file-path-notice').append(recoverResourceButton);
const treeRecoveryNotice=document.createElement('section');treeRecoveryNotice.id='tree-recovery-notice';treeRecoveryNotice.setAttribute('role','status');treeRecoveryNotice.hidden=true;
const treeRecoveryMessage=document.createElement('span');treeRecoveryNotice.append(treeRecoveryMessage);$('work-surface').before(treeRecoveryNotice);
const treeDestinationButton=document.createElement('button');treeDestinationButton.type='button';treeDestinationButton.id='tree-recovery-open-destination';treeDestinationButton.textContent='打开目标文件';treeDestinationButton.hidden=true;treeRecoveryNotice.append(treeDestinationButton);
const treeResumeButton=document.createElement('button');treeResumeButton.type='button';treeResumeButton.id='tree-recovery-resume-source';treeResumeButton.textContent='核验原文件并继续编辑';treeResumeButton.hidden=true;treeRecoveryNotice.append(treeResumeButton);
let treeRecoveryState=null,treeTransferHeld=workspaceScope.recoveryHeld===true;
function applyTreeRecoveryState(state){
  treeRecoveryState=state;workspaceScope.treeRecovery=state;treeRecoveryNotice.hidden=!state;
  treeDestinationButton.hidden=!state?.canOpenDestination;treeResumeButton.hidden=!state?.canResume;
  if(state){
    window.clearTimeout(ui.timer);window.clearTimeout(ui.maxTimer);
    treeRecoveryMessage.textContent=state.message;
  }
  $('documents').inert=Boolean(ui.sourceMissing||state);
  $('app').inert=treeTransferHeld&&!ui.sourceMissing&&!state;
}
for(const [button,op]of [[treeDestinationButton,'workspace.openTreeDestination'],[treeResumeButton,'workspace.resumeTreeSource']])button.addEventListener('click',async()=>{
  if(!treeRecoveryState)return;button.disabled=true;
  try{const result=await invoke(op,{projectId:ui.project?.id,relPath:ui.file?.relPath,operationId:treeRecoveryState.operationId});if(!result.ok)throw Error(result.error.message);}
  catch(error){workspace.toast(error.message);}finally{button.disabled=false;}
});
recoverResourceButton.addEventListener('click',async()=>{recoverResourceButton.disabled=true;try{const result=await invoke('workspace.recoverResource',{projectId:ui.project?.id,relPath:ui.file?.relPath});if(!result.ok)throw Error(result.error.message);ui.sourceMissing=false;if(ui.file){ui.file.diskPresent=true;ui.file.sourceChanged=false;}recoverResourceButton.hidden=true;$('file-path-notice').hidden=true;workspace.toast('原文件已核验，编辑现场保留。');}catch(error){workspace.toast(error.message);}finally{recoverResourceButton.disabled=false;}});
const noteSource=document.createElement('details');noteSource.className='tag-source note-form-source';
const noteSourceLabel=document.createElement('summary'),noteSourceQuote=document.createElement('blockquote');
noteSource.append(noteSourceLabel,noteSourceQuote);$('note-input').before(noteSource);
const resumeDrawing=document.createElement('button');resumeDrawing.type='button';resumeDrawing.id='note-resume-drawing';setActionButton(resumeDrawing,'draw',{label:'继续涂鸦',text:''});resumeDrawing.hidden=true;noteSource.after(resumeDrawing);resumeDrawing.onclick=()=>startDrawing(ui.frozenNote);
const noteComposer=mountAnnotationComposer({root:$('note-form'),input:$('note-input')});
function updateNoteSource(){
  const draft=ui.frozenNote||captureLiveAnchor();noteSource.hidden=!draft;
  if(draft){noteSourceLabel.textContent=describeAnnotationSource({relPath:draft.relPath??ui.file?.relPath,materialDigest:draft.materialDigest,sourceDraftDigest:draft.sourceDraftDigest,anchor:draft.anchor,text:ui.editor?.adapter.getText()||'',displayLocation:draft.displayLocation});noteSourceQuote.textContent=draft.anchor?.quote||(draft.kind?.endsWith('-point')?'文档位置 · 无文字摘录':'已固定的区域选区');}
  resumeDrawing.hidden=!draft?.drawing;noteComposer.reset();positionNoteForm();
}
const imageToolbar=document.createElement('div');imageToolbar.id='image-toolbar';imageToolbar.hidden=true;
imageToolbar.setAttribute('role','group');imageToolbar.setAttribute('aria-label','图片查看工具');
imageToolbar.innerHTML='<button id="image-out" aria-label="缩小图片" title="缩小图片（−）">−</button><output id="image-zoom-value" aria-label="图片缩放比例"></output><button id="image-in" aria-label="放大图片" title="放大图片（+）">＋</button><button id="image-fit" title="适应窗口（F）" aria-pressed="true">适应</button><button id="image-actual" title="原始像素大小（0）" aria-pressed="false">100%</button><button id="image-pan" aria-label="拖动图片" title="拖动图片；空格临时拖动，也可按住中键" aria-pressed="true">拖动</button><button id="image-region" title="区域框选" aria-label="图片区域框选" aria-pressed="false">区域框选</button><span id="image-size"></span>';
$('reader-scroll').before(imageToolbar);
for(const [id,value] of [['image-out',1/1.2],['image-in',1.2],['image-fit',null],['image-actual','actual']])$(id).addEventListener('click',()=>ui.pdf?.zoom(value));
$('image-region').addEventListener('click',()=>ui.pdf?.region($('image-region').getAttribute('aria-pressed')!=='true'));
$('image-pan').addEventListener('click',()=>ui.pdf?.pan?.($('image-pan').getAttribute('aria-pressed')!=='true'));
const inputCompositions=new Set();
for(const input of [$('composer'),$('note-input')]){
  input.addEventListener('compositionstart',()=>inputCompositions.add(input));
  input.addEventListener('compositionend',()=>inputCompositions.delete(input));
}
const projectComposing=()=>ui.composing||inputCompositions.size>0||Boolean(ui.file?.kind==='sheet'&&ui.word?.isComposing());
let actions = Promise.resolve();
function enqueue(action, freeze = false) {
  const run = actions.then(async () => {
    if (freeze && !projectComposing()) $('text-host').inert = true;
    try { return await action(); }
    catch (error) { showFailure(error); return { ok: false, error: { code: error.code || 'UI_FAILED', message: error.message } }; }
    finally { if (freeze) $('text-host').inert = ui.documentHolds.size > 0; }
  });
  actions = run.catch(() => {});
  return run;
}
  const flushCurrent = () => enqueue(() => flushNow());
  const openFile = (relPath, view, source={type:'project'}) => isSurface
    ? invoke('workspace.control', {type:'open-file',projectId:ui.project?.id,relPath,documentSource:source,view})
    : workspaceGroups?.open({kind:'document',relPath,documentSource:source,viewState:view});
  let projectReady = false;
  const projectSwitches = createProjectSwitches({schedule:action=>enqueue(()=>holdProjectInput(action),true),transition:activateProjectNow,current:()=>ui.project?.id,ready:()=>projectReady&&!ui.viewBlocked,onPending:renderProjectPending,onError:error=>{showFailure(error);workspace.toast(error.message);setStatus('error',error.message);}});
  let pickingProject=false,navigationIntent=0;
  const activateProject = projectId => {navigationIntent++;return projectSwitches.request(projectId);};
  let projectNavigationHeldNodes=null;
  function holdProjectNavigation(held){
    if(held){
      // Inert-izing mid-IME strands compositionend; a stuck composition then
      // refuses every later save/close of this renderer as COMPOSING.
      if(projectNavigationHeldNodes||projectComposing()||managedReviewComposing())return;
      const recent=$('recent'),rail=recent.parentElement;
      const nodes=[...[...$('app').children].filter(node=>node!==rail),...[...rail.children].filter(node=>node!==recent)];
      projectNavigationHeldNodes=nodes.map(node=>({node,inert:node.inert}));
      for(const {node} of projectNavigationHeldNodes)node.inert=true;
    }else if(projectNavigationHeldNodes){
      for(const {node,inert} of projectNavigationHeldNodes)node.inert=inert;
      projectNavigationHeldNodes=null;
    }
  }
  async function holdProjectInput(action){
    // Keep the rail responsive but close the source-input window between its
    // last retention receipt and the binding commit. Restore on every failure.
    if(projectComposing())return action();
    const inputs=[$('composer'),$('note-input')],readOnly=inputs.map(input=>input.readOnly);
    inputs.forEach(input=>{input.readOnly=true;});
    try{return await action();}
    finally{inputs.forEach((input,index)=>{input.readOnly=readOnly[index];});}
  }
  function renderProjectPending(projectId=projectSwitches.pending()) {
    workspaceGroups?.setProjectPending(pickingProject||Boolean(projectId));
    for(const button of $('recent').querySelectorAll('[data-project-id]')){
      const pending=button.dataset.projectId===projectId;
      button.setAttribute('aria-busy',String(pending));
      const initial=button.querySelector('[data-project-initial]');
      if(initial)initial.textContent=pending?'…':button.dataset.projectLabel;
      projectAttention?.paint(button.dataset.projectId);
    }
  }
  let searchToken = 0;
  function cancelSearch() { searchToken += 1; }
  function materialVisible(file) {
    if (!file?.materialDigest || file.sourceChanged || ui.dirty) return false;
    if (ui.editor && ui.editor.adapter.getText() !== anchorText(file.draft?.status === 'saved' ? file.draft.text : file.text || '')) return false;
    if (!file.draft) return true;
    return file.draft.status === 'saved' && file.draft.baseDigest === file.materialDigest;
  }
  function visibleNotes(file, notes) {
    return notes.filter(note => !note.projection && note.resolution?.anchor && note.resolution.targetDigest === file.materialDigest).map((note, index) => {
      const projected = { ...note, anchor: note.resolution.anchor, anchorDrift: note.resolution.locationStatus !== 'exact' || note.resolution.contentStatus !== 'unchanged', ordinal: ui.noteDisplayOrdinals.get(note.id) || note.ordinal || index + 1 };
      // Point anchors carry display metadata only: the persisted anchor stays
      // schema-clean; label/context come from the host's frozen material.
      if (note.kind.endsWith('-point')) {
        projected.anchor = { ...projected.anchor, point: true, anchorKind: note.kind, pointLabel: note.information?.location?.label || '' };
        if (note.information?.location?.context) projected.anchor.pointContext = note.information.location.context;
      }
      return projected;
    });
  }
  function textMarks(file, notes) {
    return visibleNotes(file, notes).filter(note => ['text-selection','text-point'].includes(note.kind)).map((note, index) => ({ ...note.anchor, note, locationStatus: note.resolution.locationStatus, contentStatus: note.resolution.contentStatus }));
  }
  let relocationPoint = null;
  function rememberRelocationPoint(target) { relocationPoint = {...target, file: ui.file, revision: ui.wordRevision, text: ui.editor?.adapter.getText()}; return target; }
  function renderUnlocatedTags() {
    let layer = $('reader-discussion-tags');
    if (!layer) { layer = document.createElement('div'); layer.id = 'reader-discussion-tags'; layer.dataset.tagLayout = 'viewport'; $('reader-scroll').append(layer); }
    const notes = (ui.annotations || []).filter(note => !note.projection?.removed && !ui.threads.get(note.id)?.removed && (note.kind === 'file' || !note.resolution?.anchor));
    // A newly opened file discussion has no persisted annotation until its first
    // draft/view change. Project that same thread immediately, never a second one.
    const ids = new Set(notes.map(note => note.id));
    for (const thread of ui.threads.values()) {
      if (thread.anchorKind === 'file' && !thread.removed && thread.projectId === ui.project?.id && thread.relPath === ui.file?.relPath && !ids.has(thread.id)) {
        notes.push({ ...thread, kind: 'file', projection: true }); ids.add(thread.id);
      }
    }
    const unlocated = notes.filter(note => note.kind !== 'file');
    let panel = $('unlocated-tags');
    if (!panel && unlocated.length) { panel = document.createElement('details'); panel.id = 'unlocated-tags'; panel.open = true; $('reader-scroll').prepend(panel); }
    if (panel) {
      panel.hidden = !unlocated.length; panel.replaceChildren();
      const summary = document.createElement('summary'); summary.textContent = `未定位标签 · ${unlocated.length}（原文与历史保留，可继续讨论）`; panel.append(summary);
    }
    const previous = new Map(Array.from(layer.children, node => [node.dataset.annotation, node]));
    const readOnly = documentReadOnly() || isReviewDocument;
    for (const note of notes) {
      const thread = note.projection && ui.threads.get(note.id);
      const data = thread || { ...note, ordinal: ui.noteDisplayOrdinals.get(note.id) || note.ordinal };
      const version = tagProjectionContent(data);
      let root = previous.get(note.id);
      if (root && root._readOnly === readOnly && root._projectionVersion !== version && thread && root.updateConversation?.(thread)) root._projectionVersion = version;
      if (!root || root._readOnly !== readOnly || root._projectionVersion !== version) {
        root?.remove();
        root = thread ? makeAnchorTag(thread, { ...tagActions, readOnly, autoEdit: id => consumeInitialTagEdit(id, 'file') }) : makeNoteTag(data, { ...noteActions(ui.project.id), readOnly });
        root._projectionVersion = version; root._readOnly = readOnly;
        layer.append(root);
      }
      root.setOrdinal?.(ui.noteDisplayOrdinals.get(note.id) || note.ordinal);
      root.relayout?.(); previous.delete(note.id);
      if (note.kind === 'file') continue;
      const entry = document.createElement('div'); entry.className = 'unlocated-tag'; entry.dataset.annotation = note.id;
      const label = document.createElement('button'); label.type = 'button'; label.className = 'tag-open-unlocated'; label.textContent = `打开 #${ui.noteDisplayOrdinals.get(note.id) || note.ordinal} · 原位置未找到`;
      label.addEventListener('click', () => { root.querySelector('.note-index')?.click(); root.localWindow?.header.focus({preventScroll:true}); });
      const quote = document.createElement('blockquote'); quote.textContent = note.anchor?.quote || (note.kind.endsWith('-point') ? '文档位置（原文与备注保留）' : '原页面/区域');
      const relocate = document.createElement('button'); relocate.type = 'button'; relocate.className = 'tag-relocate'; relocate.textContent = note.kind.endsWith('-point') ? '重新定位（可选）到当前文档位置' : '重新定位（可选）到当前选区';
      relocate.disabled = readOnly;
      let captured = null;
      relocate.addEventListener('pointerdown', event => { if (event.button === 0) { captured = captureRelocation(note); event.preventDefault(); } });
      relocate.addEventListener('click', () => { const selection = captured || captureRelocation(note); captured = null; reanchorNote(note, selection); });
      entry.append(label, quote, relocate); panel.append(entry);
    }
    for (const root of previous.values()) root.remove();
    layer.hidden = !notes.length;
  }
  function captureRelocation(note) {
    if (!ui.project || !ui.file || ui.file.sourceChanged) return null;
    let selected;
    if (note.kind.endsWith('-point')) {
      if (relocationPoint?.anchorKind === note.kind && relocationPoint.file === ui.file && relocationPoint.projectId === ui.project.id && relocationPoint.relPath === ui.file.relPath && relocationPoint.digest === ui.materialDigest && relocationPoint.revision === ui.wordRevision && relocationPoint.text === ui.editor?.adapter.getText() && (note.kind !== 'ppt-point' || ui.word?.pointValid?.(relocationPoint.anchor))) selected = {kind: note.kind, anchor: relocationPoint.anchor};
    } else if (['word','ppt'].includes(ui.file.kind)) {
      selected = ui.wordSelection;
      if (ui.word?.selectionValid && selected && !ui.word.selectionValid(selected.anchor)) return null;
    } else selected = captureLiveAnchor();
    if (!selected || selected.kind !== note.kind) return null;
    return {kind: selected.kind, anchor: structuredClone(selected.anchor), file: ui.file, project: ui.project, digest: ui.materialDigest, revision: ui.wordRevision, text: ui.editor?.adapter.getText()};
  }
  function reanchorNote(note, selected) {
    if (documentReadOnly() || isReviewDocument) return;
    if (!selected) return workspace.toast(note.kind.endsWith('-point') ? '请先在当前文档目标位置右键定位，再点击绑定；位置标签不能改成文字或区域标签。' : `请先在当前文档重新选择同类型${note.kind.endsWith('-region') ? '区域' : note.kind === 'pdf-page' ? '页面' : '文字'}，再点击绑定；不会使用旧备注选区或改变标签类型。`);
    return enqueue(async () => {
      const unchanged = () => ui.file === selected.file && ui.project === selected.project && !ui.file.sourceChanged && ui.wordRevision === selected.revision && ui.editor?.adapter.getText() === selected.text;
      if (!unchanged() || ui.materialDigest !== selected.digest) return workspace.toast('文档或选区来源已变化，请重新选择后手动绑定。');
      if (!(await flushNow()).ok) return;
      if (!unchanged()) return workspace.toast('文档已变化，未绑定旧选区；请重新选择。');
      let sourceDraftDigest;
      if (selected.file.kind === 'ppt') {
        const source = await invoke('annotation.drawing.source', {projectId: selected.project.id, relPath: selected.file.relPath, materialDigest: ui.materialDigest});
        if (!source.ok) return workspace.toast(source.error.message);
        if (!unchanged()) return workspace.toast('幻灯片已变化，请重新选择后绑定。');
        sourceDraftDigest = source.value.digest;
      }
      const result = await invoke('tag.reanchor', { projectId: selected.project.id, relPath: selected.file.relPath, annotationId: note.id, kind: note.kind, expectedUpdatedAt: note.updatedAt, materialDigest: note.materialDigest, documentSource, targetDigest: ui.materialDigest, sourceDraftDigest, anchor: selected.anchor });
      if (!result.ok) return workspace.toast(result.error.message);
      relocationPoint = null;
      if (ui.file === selected.file && ui.project === selected.project) await refreshNotes();
    });
  }
  function sameNoteTarget(draft, file = ui.file) {
    return Boolean(draft && ui.project && file && draft.projectId === ui.project.id && draft.relPath === file.relPath && draft.materialDigest === file.materialDigest && !file.sourceChanged);
  }
  function captureLiveAnchor() {
    if (!ui.project || !ui.file || !ui.materialDigest || ui.file.sourceChanged) return null;
    if (ui.file.kind === 'text' && ui.editor) {
      if (ui.textMode === 'read' || ui.textSelectionSurface === 'preview') return ui.previewAnchor ? { kind: 'text-selection', anchor: structuredClone(ui.previewAnchor) } : null;
      const sel = ui.editor.adapter.getSelection();
      if ((sel.from === sel.to)) return null;
      return { kind: 'text-selection', anchor: { start: sel.from, end: sel.to, quote: ui.editor.adapter.getText().slice(sel.from, sel.to) } };
    }
    if (ui.file.kind === 'image') return ui.pdfSelection?.anchor ? {kind:'image-region',anchor:structuredClone(ui.pdfSelection.anchor)} : null;
    if (ui.file.kind === 'pdf') {
      if (ui.pdfSelection?.anchor) return { kind: ui.pdfSelection.kind || 'pdf-page', anchor: structuredClone(ui.pdfSelection.anchor) };
      return { kind: 'pdf-page', anchor: { page: ui.pdf?.current() || 1 } };
    }
    return null;
  }
  function textPointTarget(point, source, rect) {
    const line = source.slice(0, point.start).split('\n').length;
    return {
      anchorKind: 'text-point', kind: 'text', anchor: point, rect,
      label: `第 ${line} 行位置`,
      context: { before: source.slice(Math.max(0, point.start - 200), point.start), after: source.slice(point.start, Math.min(source.length, point.start + 200)) },
      // Exact identity frozen at menu-open: the full source string is compared
      // verbatim after any flush; no length/prefix heuristics that equal-length
      // interior edits could slip through.
      source,
    };
  }
  function positionNoteForm() {
    const form = $('note-form');
    if (!ui.selectionRect) {
      form.classList.remove('anchored');
      form.style.removeProperty('width');
      form.style.removeProperty('left');
      form.style.removeProperty('top');
      return;
    }
    form.classList.add('anchored');
    const bounds=markdownWorkspace.selectionViewport().getBoundingClientRect();
    const left=Math.max(8,bounds.left+8),right=Math.min(innerWidth-8,bounds.right-8);
    const width=Math.min(420,Math.max(120,right-left));
    form.style.width=width+'px';
    form.style.left=`${Math.max(left,Math.min(right-width,ui.selectionRect.left))}px`;
    const available=Math.max(80,Math.min(innerHeight,bounds.bottom)-bounds.top-16);
    form.style.maxHeight=available+'px';form.style.overflowY='auto';
    const height=Math.min(available,form.offsetHeight||220);
    const top=bounds.top+8,limit=Math.min(innerHeight,bounds.bottom)-height-8;
    const below=ui.selectionRect.bottom+8,above=ui.selectionRect.top-height-8;
    const preferred=ui.file?.kind==='text'&&below>limit&&above>=top?above:below;
    form.style.top=`${Math.max(top,Math.min(limit,preferred))}px`;
  }
  function beginNote({ anchored = false } = {}) {
    if (documentReadOnly()) return workspace.toast('当前文档只读，请回到可编辑文档添加备注。');
    const selected= ['word','ppt'].includes(ui.file?.kind) ? ui.wordSelection : captureLiveAnchor();
    if(anchored && selected?.anchor && sameNoteTarget(ui.frozenNote) && JSON.stringify(ui.frozenNote.anchor)!==JSON.stringify(selected.anchor)){
      rememberCurrentNote();ui.frozenNote=null;$('note-input').value='';
    }
    if(['word','ppt'].includes(ui.file?.kind)){
      const selected=ui.wordSelection;if(!selected)return workspace.toast('请先在文档内拖选文字或框选区域。');
      const file=ui.file,revision=ui.wordRevision;
      ui.selectionRect=selected.rect;$('note-label').textContent='选区备注';$('note-form').hidden=false;positionNoteForm();$('note-input').focus();
      return enqueue(async()=>{
        const saved=await flushNow();if(!saved.ok||ui.file!==file)return saved;
        if(ui.wordRevision!==revision)return workspace.toast('文字已变化，请重新选取。');
        let regionImage=null;if(selected.kind?.endsWith('-region')){regionImage=sameNoteTarget(ui.frozenNote)&&JSON.stringify(ui.frozenNote.anchor)===JSON.stringify(selected.anchor)?ui.frozenNote.regionImage:null;if(!regionImage){if(ui.file.kind==='ppt')regionImage=await ui.word.captureRegion(selected.anchor);else{const captured=await invoke('annotation.capture',{rect:selected.rect});if(!captured.ok)return workspace.toast(captured.error.message);regionImage=captured.value;}}}
        ui.frozenNote={...(sameNoteTarget(ui.frozenNote)?ui.frozenNote:{}),regionImage,displayLocation:selected.displayLocation,projectId:ui.project.id,relPath:file.relPath,materialDigest:ui.materialDigest,kind:selected.kind||'word-selection',anchor:structuredClone(selected.anchor),text:$('note-input').value};
        workspace.rememberNote(ui.frozenNote);updateNoteSource();
      });
    }
    if (!anchored) ui.selectionRect = null;
    if (!ui.file || !['text', 'pdf', 'image'].includes(ui.file.kind)) return workspace.toast('先打开 PDF 或文本文件。');
    if (anchored && ui.file.kind === 'text' && (ui.textMode === 'read' || ui.textSelectionSurface === 'preview') && !ui.previewAnchor) return workspace.toast('该选文无法唯一对应 Markdown 源文，请切换编辑模式后选中。');
    if (ui.file.sourceChanged) return workspace.toast('来源已变化，未把旧备注改绑到当前内容。');
    $('note-form').hidden = false;
    positionNoteForm();
    $('note-input').focus();
    if (sameNoteTarget(ui.frozenNote) && ui.frozenNote.anchor) {updateNoteSource();return;}
    const existing = workspace.noteFor(ui.project.id, ui.file.relPath, ui.materialDigest,anchored?selected?.anchor:null);
    if (existing?.anchor) {
      ui.frozenNote = { ...existing, projectId: ui.project.id };
      if(ui.file.kind==='image'&&!ui.frozenNote.regionImage)ui.frozenNote.regionImage=ui.pdf.captureRegion(existing.anchor);
      $('note-input').value = existing.text || '';
      updateNoteSource();
      return;
    }
    const live = captureLiveAnchor();
    if (!live) return;
    ui.frozenNote = { regionImage:ui.pdfSelection?.material?.imageDataUrl?{dataUrl:ui.pdfSelection.material.imageDataUrl,captureMode:ui.file.kind==='image'?'image-pixels':'pdf-canvas',clipped:false}:null,projectId: ui.project.id, relPath: ui.file.relPath, materialDigest: ui.materialDigest, kind: live.kind, anchor: live.anchor, text: $('note-input').value };
    workspace.rememberNote(ui.frozenNote);
    updateNoteSource();
  }
  function rememberCurrentNote() {
    if (!sameNoteTarget(ui.frozenNote)) return;
    ui.frozenNote = { ...ui.frozenNote, text: $('note-input').value };
    workspace.rememberNote(ui.frozenNote);
  }
  function applyPendingNote(file) {
    ui.frozenNote = null;
    ui.selectionRect = null;
    const form = $('note-form');
    form.classList.remove('anchored');
    form.style.removeProperty('left');
    form.style.removeProperty('top');
    if (!file || file.sourceChanged) { $('note-input').value = ''; form.hidden = true; return; }
    const pending = workspace.noteFor(ui.project.id, file.relPath, file.materialDigest);
    if ((!pending?.text && !pending?.drawing) || !pending.anchor) { $('note-input').value = ''; form.hidden = true; return; }
    ui.frozenNote = { ...pending, projectId: ui.project.id };
    $('note-input').value = pending.text;
    $('note-form').hidden = false;
    updateNoteSource();
    if (file.kind === 'pdf' && pending.kind !== 'pdf-page') ui.pdfSelection = { kind: pending.kind, anchor: pending.anchor };
  }

  // A document position is its own anchor kind: no quote, no screenshot, and
  // the source identity frozen at capture time is re-checked after every await.
  function openPointNote(target) {
    if (documentReadOnly()) return workspace.toast('当前文档只读，请回到可编辑文档添加备注。');
    if (!(sameNoteTarget(ui.frozenNote) && JSON.stringify(ui.frozenNote.anchor) === JSON.stringify(target.anchor))) {
      rememberCurrentNote();
      ui.frozenNote = { regionImage: null, projectId: ui.project.id, relPath: ui.file.relPath, materialDigest: ui.materialDigest, kind: target.anchorKind, anchor: structuredClone(target.anchor), text: $('note-input').value, displayLocation: target.displayLocation };
    }
    ui.selectionRect = target.rect;
    workspace.rememberNote(ui.frozenNote);
    $('note-label').textContent = '位置备注';
    $('note-form').hidden = false;
    updateNoteSource(); positionNoteForm(); $('note-input').focus();
  }
  function pointMaterial(target) {
    const file = ui.file;
    const label = target.label || (Number.isInteger(target.anchor.page) ? `第 ${target.anchor.page} 页位置` : '文档位置');
    const material = { relPath: file.relPath, documentSource, kind: target.anchorKind, anchor: structuredClone(target.anchor), excerpt: '', point: true, pointLabel: label, displayLocation: target.displayLocation };
    if (target.kind === 'text') { material.materialText = ui.editor?.adapter?.getText() || ''; if (target.context) material.pointContext = target.context; }
    else if (target.kind === 'pdf' && target.nearby) material.pointContext = { nearby: target.nearby };
    return material;
  }
  function actOnPoint(target, action) {
    if (!target?.anchor) return workspace.toast('此处不是文档位置，无法创建批注。');
    // Identity (project/file/digest/source) was frozen when the point was
    // captured at menu-open; the action click only replays that frozen target.
    const frozen = { ...target, anchor: structuredClone(target.anchor) };
    // persistTag enqueues itself, so the tag is created inside the queue with
    // persist:false and saved exactly once outside it; a nested enqueue would
    // wait on the very chain that is still running and deadlock.
    const prepared = enqueue(async () => {
      const flushed = await flushNow();
      if (!flushed.ok) return null;
      // Late validation against the frozen identity only; the pointer is never
      // re-read and a changed file/digest cannot adopt the old position.
      if (ui.project?.id !== frozen.projectId || ui.file?.relPath !== frozen.relPath) { workspace.toast('文档已切换，未在原位置创建批注。'); return null; }
      if (action === 'discuss') {
        const existing = (ui.annotations || []).find(note => note.kind === 'file' && note.projection && !note.projection.removed && !ui.threads.get(note.id)?.removed);
        const thread = existing && ui.threads.get(existing.id) || [...ui.threads.values()].find(tag => tag.anchorKind === 'file' && !tag.removed && tag.projectId === ui.project.id && tag.relPath === ui.file.relPath && tag.material?.documentSource && JSON.stringify(tag.material.documentSource) === JSON.stringify(documentSource));
        if (thread) {
          projectTags();
          const root = [...$('reader-discussion-tags').children].find(node => node.dataset.annotation === thread.id);
          const index = root?.querySelector('.note-index');
          index?.click();
          (root?.localWindow?.node || root)?.querySelector('.tag-editor')?.focus({ preventScroll: true });
          return thread;
        }
        if (!ui.file || ui.file.sourceChanged || !ui.materialDigest) { workspace.toast('来源已变化，请重新打开当前文件后创建文件讨论。'); return null; }
        return addTag({ relPath: ui.file.relPath, documentSource, kind: 'file', anchor: { scope: 'file' }, excerpt: '', file: true, ...(ui.file.kind === 'text' ? { materialText: ui.editor?.adapter?.getText() || '' } : {}) }, { text: '', persist: false });
      }
      if (!ui.file || ui.file.sourceChanged || !ui.materialDigest) { workspace.toast('来源已变化，未创建位置批注。'); return null; }
      if (frozen.kind === 'text') {
        const text = ui.editor?.adapter?.getText();
        if (typeof text !== 'string' || text !== frozen.source || frozen.anchor.start > text.length) { workspace.toast('正文已变化，未按旧位置创建批注；请重新右键定位。'); return null; }
      } else if (frozen.kind === 'ppt') {
        if (!ui.word?.pointValid?.(frozen.anchor)) { workspace.toast('幻灯片内容已变化，请重新右键定位。'); return null; }
      } else if (ui.materialDigest !== frozen.digest) { workspace.toast('文件版本已变化，请重新右键定位。'); return null; }
      if (action === 'note') { openPointNote(frozen); return null; }
      return addTag(pointMaterial(frozen), { text: '', persist: false });
    });
    return prepared.then(tag => tag ? persistTag(tag) : undefined);
  }
  function actOnPptSelection(action, frozen) {
    // Frozen-selection replay: identity and anchor are re-checked synchronously
    // against the live selection; drift rejects instead of acting on whatever
    // the surface holds now. Delegation stays with the existing toolbar flows
    // (their own flush/revision gates apply); nothing enqueues from here.
    if (ui.project?.id !== frozen.projectId || ui.file?.relPath !== frozen.relPath) return workspace.toast('文档已切换，未对旧选区执行操作。');
    const current = ui.wordSelection;
    if (!current || current.kind !== frozen.kind || !current.anchor || JSON.stringify(current.anchor) !== JSON.stringify(frozen.anchor) || !ui.word?.selectionValid?.(current.anchor)) return workspace.toast('选区已变化，未对旧选区执行操作。');
    if (action === 'note') return beginNote({ anchored: true });
    if (action === 'discuss') return $('selection-discuss').click();
    if ($('selection-explain').disabled) return workspace.toast(getUiHint($('selection-explain')) || '解释暂不可用，前台尚未就绪');
    return $('selection-explain').click();
  }

const ui = {
  documentHolds:new Set(),
  pendingDocumentEvents: [],
  project: null,
  file: null,
  editor: null,
  pdf: null,
  baseDigest: null,
  materialDigest: null,
  dirty: false,
  composing: false,
  compositionDispose: null,
  editorResizeObserver: null,
  editorLayoutFrame: 0,
  editorLayoutGeneration: 0,
  editorLayoutSchedule: null,
  timer: 0,
  maxTimer: 0,
  dirtySince: 0,
  lastSavedText: null,
  anchorTransactions: [],
  conflict: null,
  pdfSelection: null,
  selectionRect: null,
  previewAnchor: null,
  textSelectionSurface: 'text',
  threads: new Map(), initialTagId: null, initialTagSurface: null,
  noteOpenStates: new Map(),
  noteDisplayOrdinals: new Map(),
  frozenNote: null,
  viewBlocked: false,
  managedReport: null,
  textMode: 'edit',
  projectSettings: { focusMode: false },
};
const workspace = mountWorkspace({
  save: () => writeView(),
  saveProjectSettings: settings => { if (!ui.project) return; ui.projectSettings = { focusMode: settings?.focusMode === true }; return writeView({ projectSettings: ui.projectSettings }); },
  openProject: pickProject, addNote: options => beginNote(options), send: () => window.__agentSend?.(),
  canCloseDocumentSilently: () => Boolean(ui.file && !ui.dirty && !ui.wordDirty && !textSaves.pending() &&
    !projectComposing() && !ui.conflict && !ui.sourceMissing && !ui.file.sourceChanged && ui.file.diskPresent !== false &&
    !ui.viewBlocked && !ui.documentHolds.size && !regionDrawing.active() && !workspace.hasOverflowEdits(ui.project?.id)),
});
if (!isSurface) workspaceGroups = mountWorkspaceGroups({invoke,scope:workspaceScope,toast:workspace.toast});
let adminAgent=null;
if(workspaceScope.role==='shell'){
  adminAgent=mountAdminAgent({invoke,onOpenProject:id=>requireProjectSwitch(activateProject(id))});
  const agentLesson=mountGuidedAgentLesson();
  document.addEventListener('click',event=>{const opener=event.target.closest('[data-agent-lesson]');if(opener)agentLesson.open(opener);});
  guidedDemo=mountGuidedDemo({invoke,subscribe:window.nozeli.subscribe,openProject:id=>requireProjectSwitch(activateProject(id)),openFile:relPath=>openFile(relPath),getProjectId:()=>ui.project?.id,captureReturn:async()=>{const retained=await retainWorkspace();if(!retained.ok)throw Error(retained.error?.message||'当前编辑尚未保留');await writeView();return {projectId:ui.project?.id};},restoreReturn:async saved=>{if(saved?.projectId)await requireProjectSwitch(activateProject(saved.projectId));else if(ui.project?.demo){const id=ui.project.id,result=await invoke('workspace.closeProject',{projectId:id});if(!result.ok)throw Error(result.error.message);await clearProjectPage(id);}},onExit:async()=>{await renderRecent();},onError:message=>workspace.toast(message)});
  window.addEventListener('nozeli-demo-start',()=>guidedDemo.openLibrary());
  window.addEventListener('nozeli-demo-settings-close',()=>{const dialog=$('settings-dialog');if(dialog.open)dialog.close();});
}
const composerMaterials = isConversation ? mountComposerMaterials({
  invoke, toast: message => workspace.toast(message),
  openProjectFile: target => openFile(target.relPath),
  composerReady:update=>{if(update?.projectId===ui.project?.id&&update.target)workspaceScope.viewState={...workspaceScope.viewState,conversationMaterials:{...workspaceScope.viewState?.conversationMaterials,[update.target]:update.materials}};void writeView().catch(error=>workspace.toast('材料草稿保存失败：'+error.message));},
  getProjectFile: () => {
    if (!ui.file) return null;
    const root = ui.project?.rootDisplay || ui.project?.root || '';
    const absPath = root ? root.replace(/[\\/]$/, '') + '/' + ui.file.relPath : null;
    return { relPath: ui.file.relPath, absPath };
  },
  exposeProjectRoot: () => ui.project?.rootDisplay || ui.project?.root || '',
  // ↑/↓ recall what was typed into this conversation; the panel owns that list.
  sentHistory: () => agentPanel?.sentHistory?.() ?? [],
}) : null;
window.__composerMaterials = composerMaterials;
mountInterfaceAppearance();
for(const [id,action,label] of [['show-note','note','添加本地备注'],['cancel-note','close-view','收起备注编辑'],['add-note','save','保存本地备注，不发送'],['code-jump','jump-definition','跳转到当前符号定义'],['pdf-search-next','next','下一匹配页']]){
 const button=$(id);if(button)setActionButton(button,action,{label,text:''});
}
const pdfSearchButton=$('pdf-search')?.querySelector('button[type="submit"]');
if(pdfSearchButton)setActionButton(pdfSearchButton,'search',{label:'查找 PDF 文字',text:''});
const workspaceSnapshot=mountWorkspaceSnapshot({invoke,getProjectId:()=>ui.project?.id??workspaceScope.projectId,toast:message=>workspace.toast(message),
  openConversation:async()=>{const button=$('workspace-open-conversation');if(button&&!button.disabled&&!button.hidden){button.click();return;}const result=await invoke('workspace.control',{type:'conversation-action',projectId:ui.project?.id??workspaceScope.projectId,action:'open'});if(!result.ok)workspace.toast(result.error?.message||'打开对话失败');}});
const drawingLauncher=mountDrawingLauncher({activate:()=>workspaceSnapshot.open(),getProjectId:()=>ui.project?.id??workspaceScope.projectId,onError:message=>workspace.toast(message)});
window.addEventListener('nozeli-draw-current-window',()=>void workspaceSnapshot.open());
const authorship=mountDocumentAuthorship({current:()=>['text','word'].includes(ui.file?.kind)?{kind:ui.file.kind,projectId:ui.project.id,relPath:ui.file.relPath,digest:ui.file.digest,editor:ui.file.kind==='word'&&ui.word?{adapter:ui.word}:ui.editor,dirty:ui.dirty||ui.composing}:null,invoke,reload:relPath=>enqueue(()=>openFileNow(relPath,null,true),true),toast:text=>workspace.toast(text),onCompare:version=>void comparison.compareVersion(version)});
let openFilesState = { paths: [], active: null, dirty: false, collapsed: false };
function renderFileTabs(){openFilesState.active=ui.file?.relPath||null;openFilesState.dirty=Boolean(ui.dirty||ui.wordDirty);renderPathNotice();}
function renderTagPathNotices(){
  if(isReviewDocument)return;
  const file=ui.file,entry=file&&openFilesState.availability?.get(file.relPath);
  const caption=entry?.status==='missing'?'原路径不存在，可能已移动或删除。原标签与引文保留，未改绑新文件。':entry?.status==='unavailable'?'原路径暂不可用。原标签与引文保留。':file?.diskPresent===false?'当前标签仍对应保留副本，未绑定到重建的磁盘正文。':'';
  for(const node of document.querySelectorAll('#reader-scroll .note-anchor')){
    const projection = node.localWindow?.node || node;
    let notice=projection.querySelector('.tag-path-notice');
    if(!caption){notice?.remove();continue;}
    if(!notice){notice=document.createElement('span');notice.className='tag-path-notice';notice.setAttribute('role','status');const card=projection.querySelector('.note-projection');if(card)card.prepend(notice);else node.append(notice);}
    notice.textContent=caption;
  }
}
function renderPathNotice(){
  if(isReviewDocument){$('file-path-notice').hidden=true;$('retain-file-close').hidden=true;return;}
  const file=ui.file,entry=file&&openFilesState.availability?.get(file.relPath),missing=entry?.status==='missing'||!entry&&file?.diskPresent===false,unavailable=entry?.status==='unavailable',retained=entry?.status==='present'&&file?.diskPresent===false;
  $('file-path-notice').hidden=!file||(!missing&&!unavailable&&!retained);
  $('file-path-notice-text').textContent=missing?'原路径不存在，可能已移动或删除。当前显示保留正文；不会自动重建或改绑路径。':retained?'原路径现已存在，当前仍显示保留副本；磁盘正文未自动载入，也未被覆盖。':'原路径暂不可用。当前正文保留，请检查访问权限或文件类型。';
  $('retain-file-close').hidden=!file||file.kind!=='text'||(!missing&&!unavailable&&!retained);
  renderTagPathNotices();
}
async function refreshOpenFileAvailability(project){
  if(isReviewDocument)return;
  const paths=[...openFilesState.paths,...(ui.file?[ui.file.relPath]:[])];
  try{const availability=await readFileAvailability(invoke,project.id,paths);if(ui.project!==project)return;openFilesState.availability=availability;if(ui.file&&['missing','unavailable'].includes(availability.get(ui.file.relPath)?.status))ui.file.sourceChanged=true;renderFileTabs();}
  catch(error){if(ui.project===project)workspace.toast('文件路径检查失败：'+error.message);}
}
async function closeFileTab(path){
  if(isSurface)return closeCurrentSubject();
  const index=openFilesState.paths.indexOf(path);if(index<0)return true;
  if(ui.file?.relPath===path && !await closeCurrentSubject())return false;
  openFilesState.paths=openFilesState.paths.filter(p=>p!==path);
  if(!ui.file && openFilesState.paths.length)await openFileNow(openFilesState.paths[Math.min(index,openFilesState.paths.length-1)]);
  renderFileTabs();await writeView();return true;
}
window.addEventListener('nozeli-layout-change', () => {
  ui.editor?.adapter.setFontSize?.(workspace.snapshot().fontSize);
  ui.editorLayoutSchedule?.();
});
$('composer').disabled = true;
const beside = { editor: null, pdf: null, file: null, diff: null, diffHost: null };
const annotationNavigation = createAnnotationNavigation({
  toast:message => workspace.toast(message),
  current() {
    if (isReviewDocument || beside.diff || ui.file?.kind !== 'text' || !ui.editor) return null;
    const reading = ui.textMode === 'read';
    const host = $(reading ? 'text-preview' : 'text-host');
    if (host.hidden) return null;
    return {editor:ui.editor, ordinals:ui.noteDisplayOrdinals, reading, host,
      scroller:reading ? $('reader-scroll') : ui.editor.adapter.getScrollElement()};
  },
  readingStyle() {
    const style = $('app').style;
    return style.getPropertyValue('--reader-font') + ':' + style.getPropertyValue('--reading-width');
  },
});
const texWorkspace = mountTexWorkspace({ getContext: () => ui, beside, closeBeside, openFile, toast: message => workspace.toast(message) });
document.addEventListener('click', event => {
  const button = event.target.closest?.('.note-anchor .note-index');
  if (button) annotationNavigation.track(button);
}, true);
const markdownWorkspace = mountMarkdownWorkspace({ getContext: () => ui, render: renderTextPreview, project: projectPreviewTags, saveView: writeView, layout: () => window.dispatchEvent(new Event('nozeli-layout-change')) });
const webWorkspace = mountWebWorkspace({getContext:()=>ui,invoke,mountDiff:mountDocumentDiff,saveView:writeView,whenReady:()=>actions,layout:()=>window.dispatchEvent(new Event('nozeli-layout-change')),documentSource:()=>documentSource,documentReadOnly:()=>documentReadOnly()});
const comparison = mountDocumentComparison({current:()=>ui.project?{projectId:ui.project.id,relPath:ui.file?.relPath,documentSource,documentKey:workspaceScope.documentKey,kind:ui.file?.kind,dirty:ui.dirty||ui.composing}:null,invoke,openSnapshot:(file,diff,owner,left)=>enqueue(()=>{if(ui.project?.id===owner.projectId&&ui.file?.relPath===owner.relPath&&owner.documentKey===workspaceScope.documentKey)return openBesideSnapshot(file,diff,left);},true),toast:message=>workspace.toast(message)});
const diffSurface = isSurface && workspaceScope.kind === 'diff';
async function diffWorkspaceAction(command) {
  const {projectId,viewId}=workspaceScope;
  const result=await invoke('workspace.control',{type:'workspace-action',projectId,viewId,command});
  if(!result.ok)throw Error(result.error?.message||'工作区操作失败');
}
if(diffSurface||isSurface&&workspaceScope.kind==='document')mountWorkspaceTitleDrag({tree:$('documents'),call:async(op,payload)=>{
  const result=await invoke(op,{projectId:workspaceScope.projectId,...payload});
  if(!result.ok)throw Error(result.error?.message||'拖动失败');
  return result.value;
},toast:message=>workspace.toast(message)});
function updateDocumentWindowButton(button){
  const docked=workspaceScope.windowId==='main';
  setActionButton(button,docked?'float-view':'dock-view',{label:docked?'独立窗口':'返回主工作区'});
}
function documentWindowButton(){
  const button=document.createElement('button');
  button.type='button';
  button.id='document-window-toggle';
  updateDocumentWindowButton(button);
  button.addEventListener('click',async()=>{
    if(button.getAttribute('aria-disabled')==='true')return;
    const hadFocus=document.activeElement===button;
    button.setAttribute('aria-disabled','true');
    try{
      const result=await invoke('workspace.control',{type:'document-window-toggle',projectId:workspaceScope.projectId,windowId:workspaceScope.windowId});
      if(!result.ok)throw Error(result.error?.message||'切换窗口失败');
    }catch(error){
      workspace.toast(error.message);
      if(hadFocus&&document.hasFocus()&&document.activeElement===document.body&&button.getClientRects().length)button.focus({preventScroll:true});
    }
    finally{button.removeAttribute('aria-disabled');}
  });
  return button;
}
if(isSurface&&workspaceScope.kind==='document')$('document-more').before(documentWindowButton());
const frozenChangeReader = mountFrozenChangeReader({
  parent:$('documents'),invoke,mountDiff:mountDocumentDiff,mountPdf,currentProjectId:()=>ui.project?.id,
  ...(diffSurface?{
    onExit:()=>diffWorkspaceAction({type:'closeContent',viewId:workspaceScope.viewId}),
    chrome:{
      decorate(head,actions){
        actions.prepend(documentWindowButton());
        head.classList.add('workspace-pane-header');
        head.dataset.sourceView=workspaceScope.viewId;
        head.classList.toggle('nozeli-draggable',workspaceScope.windowId!=='main'&&!usesNativeWindowChrome());
      },
      items(trigger){
        return [{id:'layout',label:'分区与窗口…',run:()=>openDocumentLayout(trigger)}];
      },
    },
  }:{}),
});
const openFrozenChange = target => (!isSurface || workspaceScope.kind!=='diff')
  ? (isSurface?invoke('workspace.control',{type:'report',projectId:ui.project?.id,report:{id:crypto.randomUUID(),projectId:ui.project?.id,kind:'diff',target,title:'Diff'}}):workspaceGroups.open({kind:'diff',resourceId:crypto.randomUUID(),viewState:{target,title:'Diff'}}))
  : enqueue(() => {
  if(ui.composing||regionDrawing.active()){
    const message=ui.composing?'输入法组合尚未结束，请结束输入后查看变更。':'请先完成或取消当前涂鸦，再查看冻结变更。';
    workspace.toast(message);return {ok:false,error:{message}};
  }
  workspace.revealContent();
  $('selection-menu').hidden=true;
  return frozenChangeReader.open(target);
});
const comparisonChange=document.createElement('button');comparisonChange.type='button';comparisonChange.id='comparison-change';comparisonChange.className='comparison-change';setActionButton(comparisonChange,'choose-comparison',{label:'更换对照文件或历史版本',text:''});
$('secondary-pane').querySelector('.reader-bar').insertBefore(comparisonChange,$('secondary-pane').querySelector('.compare-switch'));
comparisonChange.addEventListener('click',()=>void comparison.open(beside.file?.version?'history':'file'));
function setDiffMode(enabled) {
  documentMenu.close();
  if (enabled && beside.diff) return;
  if (enabled && (!ui.editor || ui.file?.kind !== 'text' || beside.file?.kind !== 'text')) return;
  if (enabled) {
    beside.diffHost = document.createElement('div');
    beside.diffHost.className = 'document-diff';
    $('documents').append(beside.diffHost);
    const head=document.createElement('div');head.className='document-diff-head';const left=document.createElement('header'),right=document.createElement('header'),label=document.createElement('span');label.className='document-diff-title';
    label.textContent=beside.leftSnapshot?beside.leftSnapshot.relPath+' · '+versionCaption(beside.leftSnapshot.version):ui.file.relPath+' · 当前内容'+(ui.dirty||ui.composing?'（含草稿）':'');label.title=label.textContent+' · 进入对比时的快照';left.append(label);
    const navigation=document.createElement('div');navigation.className='diff-navigation';const previous=document.createElement('button'),next=document.createElement('button'),count=document.createElement('span');previous.type=next.type='button';previous.id='diff-previous';next.id='diff-next';count.id='diff-count';count.setAttribute('role','status');setActionButton(previous,'diff-previous',{label:'上一处差异',text:''});setActionButton(next,'diff-next',{label:'下一处差异',text:''});navigation.append(previous,count,next);left.append(navigation);
    if($('document-window-toggle')){
      head.classList.add('workspace-pane-header','document-comparison-header');
      head.dataset.sourceView=workspaceScope.viewId;
      head.classList.toggle('nozeli-draggable',workspaceScope.windowId!=='main'&&!usesNativeWindowChrome());
      label.classList.add('workspace-pane-title');
      left.append($('document-window-toggle'),$('document-more'),$('close-subject'));
    }else{
      const diffMore=panelButton('diff-primary-more');left.append(diffMore);
      diffMore.addEventListener('click',()=>documentMenu.openMore(beside.diff.merge.a.dom,diffMore));
    }
    beside.diffHeaderDisposers=[observePanelWidth(left),observePanelWidth(right)];
    right.append($('secondary-path'),comparisonChange,$('secondary-pane').querySelector('.compare-switch'),$('secondary-close'),$('secondary-more'));head.append(left,right);
    const body=document.createElement('div');body.className='document-diff-body';beside.diffHost.append(head,body);
    const leftFile=beside.leftSnapshot||ui.file,rightFile=beside.file;
    const leftPath=leftFile.relPath,rightPath=rightFile.relPath;
    const leftText=beside.leftSnapshot?leftFile.text:ui.editor.adapter.getText(),rightText=rightFile.text;
    const leftVersion=leftFile.version,rightVersion=rightFile.version;
    const host=beside.diffHost,projectId=ui.project.id;
    const compareVersionLabel=(version,fallback)=>version==null?fallback:typeof version==='number'?`v${version}`:versionCaption(version);
    beside.diff = mountDocumentDiff({ parent: body, leftPath, leftText, rightPath, rightText,onNavigate:(index,total)=>{count.textContent=total?(index<0?`${total}处差异`:`${index+1}/${total}处差异`):'内容相同';previous.disabled=next.disabled=!total;} });
    beside.diffSelection={diff:beside.diff,leftPath,rightPath,leftVersion:compareVersionLabel(leftVersion,'当前缓冲区快照'),rightVersion:compareVersionLabel(rightVersion,'对照文件快照')};
    beside.diffSelection.leftSource=JSON.stringify([leftFile.documentSource||documentSource,leftVersion??null]);
    beside.diffSelection.rightSource=JSON.stringify([rightFile.documentSource||(rightVersion!=null?documentSource:{type:'project'}),rightVersion??null]);
    if(/\.tex$/i.test(leftPath)&&/\.tex$/i.test(rightPath)){
      beside.pdfComparison=mountTexPdfComparison({overlay:host,body,navigation,header:right,invoke,mountPdf,labels:['左侧版本','右侧版本'],loadComparison:()=>invoke('tex.compare',{
        projectId,before:{relPath:leftPath,text:leftText,documentSource:leftFile.documentSource||documentSource,...(leftVersion!=null?{version:leftVersion}:{})},
        after:{relPath:rightPath,text:rightText,documentSource:rightFile.documentSource||(rightVersion!=null?documentSource:{type:'project'}),...(rightVersion!=null?{version:rightVersion}:{})},
      }),isCurrent:()=>beside.diffHost===host&&ui.project?.id===projectId});
    }
    previous.addEventListener('click',()=>beside.diff?.navigate(-1));next.addEventListener('click',()=>beside.diff?.navigate(1));
  } else {
    beside.pdfComparison?.destroy(); beside.pdfComparison=null;
    beside.diffSelection=null;
    beside.diffHeaderDisposers?.forEach(dispose=>dispose());beside.diffHeaderDisposers=null;
    if(beside.diffHost)$('secondary-pane').querySelector('.reader-bar').append($('secondary-path'),comparisonChange,beside.diffHost.querySelector('.compare-switch'),$('secondary-close'),$('secondary-more'));
    if(beside.diffHost?.contains($('document-window-toggle'))) $('reader-bar').querySelector('.desk-tools').append($('document-window-toggle'),$('document-more'),$('close-subject'));
    beside.diff?.destroy(); beside.diff = null;
    beside.diffHost?.remove(); beside.diffHost = null;
  }
  $('documents').classList.toggle('diff-mode', enabled);
  $('secondary-scroll').hidden = enabled;
  $('compare-mode').setAttribute('aria-pressed', String(!enabled));
  $('diff-mode').setAttribute('aria-pressed', String(enabled));
}
$('compare-mode').addEventListener('click', () => setDiffMode(false));
$('diff-mode').addEventListener('click', () => setDiffMode(true));
function invoke(op, payload={}) {
  if (documentReadOnly() && (/^(?:file\.(?:draft|save|retain)|annotation\.(?:add|update|remove|drawing|capture)|tag\.(?:put|reanchor|view)|document\.image\.put|(?:word|sheet)\.save|ppt\.export)$/.test(op)||op==='ppt.draft'&&payload.model!==undefined)) return Promise.resolve({ok:false,error:{code:'READ_ONLY',message:'当前文档只读，请回到可编辑的审核候选或原文件。'}});
  if (workspaceScope.kind === 'document' && /^(?:file\.|document\.|annotation\.|tag\.|workspace\.document\.|workspace\.recovery$)/.test(op)) payload={...payload,documentSource:payload.documentSource??documentSource};
  return window.nozeli.invoke(op, payload).then(result=>result?.error?.code==='IPC_DENIED'?{...result,error:{...result.error,message:`${op}: ${result.error.message}`}}:result);
}

function setStatus(state, text) {
  renderFileTabs();
  const node = $('save-status');
  node.dataset.state = state;
  const caption=isReviewDocument&&state==='saved'?(documentReadOnly()?'冻结审核版本 · 只读':ui.file?.review?.draftRevision>0?'人工审核稿已保存 · 项目原件未修改':'Worker 冻结候选 · 项目原件未修改'):text;
  node.textContent = isDocumentMirror ? '阅读副本 · ' + caption : caption;
  if (!isDocumentMirror && isSurface && ui.file) scheduleDocumentPublish();
}

function documentStatus() {
  return {dirty:Boolean(ui.dirty),missing:!isReviewDocument&&Boolean(ui.sourceMissing || ui.file?.diskPresent === false),readOnly:documentReadOnly()};
}
function scheduleDocumentPublish() {
  if (isDocumentMirror || !isSurface || workspaceScope.kind !== 'document' || !ui.file) return;
  if (documentPublishTimer) return;
  documentPublishTimer = setTimeout(() => { documentPublishTimer = 0; void publishDocumentBuffer(); }, ['word','sheet','ppt'].includes(ui.file.kind) ? 400 : 75);
}
async function publishDocumentBuffer() {
  if (isDocumentMirror || !ui.project || !ui.file) return;
  if(treeRecoveryState)return {ok:true,value:{retained:true}};
  const status = documentStatus();
  const file=ui.file,office=['word','sheet','ppt'].includes(file.kind),revision=ui.wordRevision||0;
  const changedModel=office&&ui.word&&(publishedOfficeFile!==file||publishedOfficeRevision!==revision);
  const model=changedModel?(ui.word.snapshotModel?.()??ui.word.snapshot?.()):undefined;
  const result = await invoke('workspace.document.publish', {projectId:ui.project.id,relPath:file.relPath,kind:file.kind,...(file.kind === 'text' && ui.editor ? {text:ui.editor.adapter.getText()} : {}),...(model===undefined?{}:{model}),dirty:status.dirty,missing:status.missing,digest:file.digest,documentStatus:status});
  if (!result.ok) workspace.toast(result.error?.message || '阅读副本同步失败');
  else if(changedModel){publishedOfficeFile=file;publishedOfficeRevision=revision;}
  await writeView();
  return result;
}
function applyMirrorBuffer(event) {
  if (!isDocumentMirror || !ownsDocumentEvent(event)) return;
  if (Number.isFinite(event.revision) && event.revision < mirrorRevision) return;
  pendingMirrorBuffer = pendingMirrorBuffer?.relPath === event.relPath ? {...pendingMirrorBuffer,...event,...(event.model===undefined&&pendingMirrorBuffer.model!==undefined?{model:pendingMirrorBuffer.model}:{})} : event;
  if (!ui.file || ui.file.relPath !== event.relPath) return;
  if (Number.isFinite(event.revision)) mirrorRevision = event.revision;
  if (ui.file.kind === 'text') {
    const adapter = ui.editor?.adapter;
    if (!adapter || typeof event.text !== 'string') return;
    const before = adapter.getText();
    if (before !== event.text) {
      const scrollTop = adapter.getScrollTop?.();
      adapter.applyRemoteChanges(textChangeSet(before,event.text));
      if (scrollTop !== undefined) adapter.setScrollTop(scrollTop);
    }
    ui.file.text = event.text;
  } else if (['word','sheet','ppt'].includes(ui.file.kind)) {
    if(!ui.word?.applyModel)return;
    if(event.model!==undefined){
      try{ui.word.applyModel(event.model);}
      catch(error){setStatus('error','正文同步失败：'+error.message);return;}
    }
  } else if (!event.dirty && event.digest && event.digest !== ui.file.digest) {
    void enqueue(() => openFileNow(event.relPath, { ...workspaceScope.viewState, scrollTop:$('reader-scroll').scrollTop }, true));
  }
  ui.dirty = Boolean(event.dirty);
  ui.sourceMissing = Boolean(event.missing);
  if (event.digest) ui.file.digest = event.digest;
  setStatus(ui.dirty ? 'dirty' : 'saved', ui.sourceMissing ? '原文件缺失 · 保留正文' : ui.dirty ? '编辑位置有未保存修改 · 正文已同步' : '与编辑位置同步');
  void writeView();
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

function renderTextPreview(text) {
  const preview=$('text-preview');
  const focusedAuthorship=preview.querySelector('.markdown-authorship')?.contains(document.activeElement)?document.activeElement:null;
  preview._markdownSourceText=text;
  preview._markdownRenderVersion=(preview._markdownRenderVersion||0)+1;
  renderTagMarkdown(preview,text,{
    mapSource:true,filePaths:ui.filePaths,basePath:ui.file?.relPath,images:true,
    retainNodes:[...preview.children].filter(node=>node.classList.contains('markdown-annotations')||node.classList.contains('markdown-authorship')),
    onFile:target=>void openMarkdownTarget(target),
    onAnchor:fragment=>{try{preview.querySelector('#'+CSS.escape(decodeURIComponent(fragment)))?.scrollIntoView({block:'start'});}catch{}},
    onExternal:url=>invoke('links.openExternal',{url}).then(result=>{if(!result.ok)workspace.toast(result.error.message);}),
    onCopyError:()=>workspace.toast('代码复制失败，请手动选择复制。'),
    onLayout:()=>{if(!preview.hidden && ui.file?.kind==='text'){projectPreviewTags();markdownWorkspace.layoutChanged();}},
  });
  resolvePreviewImages(preview);
  projectPreviewTags();
  authorship.projectMarkdown();
  if(focusedAuthorship?.isConnected&&document.activeElement===document.body)focusedAuthorship.focus({preventScroll:true});
}
function resolvePreviewImages(preview) {
  if (!ui.project?.id || !ui.file?.relPath) return;
  const pending = [...preview.querySelectorAll('img[data-image-ref]:not([data-image-state])')];
  for (const image of pending) {
    const ref = image.dataset.imageRef;
    image.dataset.imageState = 'loading';
    invoke('document.image.get', { projectId: ui.project.id, relPath: ui.file.relPath, ref })
      .then(result => {
        if (!result.ok || image.dataset.imageRef !== ref) { if (image.isConnected && image.dataset.imageRef === ref) image.dataset.imageState = 'error'; return; }
        image.dataset.imageState = 'loaded';
        image.src = `data:${result.value.mime};base64,${result.value.bytes}`;
      })
      .catch(() => { if (image.isConnected && image.dataset.imageRef === ref) image.dataset.imageState = 'error'; });
  }
}
async function openMarkdownTarget(target){
  const result=await openFile(target.relPath,undefined,documentSource);
  if(result?.ok===false)return result;
  if(ui.file?.relPath!==target.relPath)return;
  if(target.fragment){let id;try{id=decodeURIComponent(target.fragment);}catch{return;} $('text-preview').querySelector('#'+CSS.escape(id))?.scrollIntoView({block:'start'});}
  if(target.line && ui.editor?.adapter){setTextMode('edit');const source=ui.editor.adapter.getText(),offset=source.split('\n').slice(0,target.line-1).reduce((n,line)=>n+line.length+1,0);ui.editor.adapter.revealRange(Math.min(offset,source.length),Math.min(offset,source.length));}
}
async function navigateCode({ path: targetPath, sourcePath, projectRelative = false, targetRange }) {
  if (!ui.project || !targetPath || targetPath.startsWith('/') || targetPath.includes('\\')) { $('code-status').textContent = '跳转路径不在项目范围内。'; return; }
  const base = projectRelative ? [] : sourcePath.split('/').slice(0, -1);
  const parts = [...base, ...targetPath.split('/')];
  const normalized = [];
  for (const part of parts) { if (!part || part === '.') continue; if (part === '..') { if (!normalized.length) { $('code-status').textContent = '跳转路径不在项目范围内。'; return; } normalized.pop(); } else normalized.push(part); }
  const raw = normalized.join('/');
  const listing = await invoke(isReviewDocument?'managed.review.read':'project.list', { projectId: ui.project.id,...(isReviewDocument?{workId:documentSource.workId,objectId:documentSource.objectId}:{}) });
  if (!listing.ok) { $('code-status').textContent = '文档列表读取失败。'; return; }
  const files = new Set((isReviewDocument?listing.value.files:listing.value.entries).filter(entry => entry.kind !== 'dir').map(entry => entry.relPath));
  const extensions = ['.js', '.jsx', '.ts', '.tsx', '.py', '.json', '.css', '.html', '.sql', '.java', '.c', '.h', '.cpp', '.go', '.rs'];
  const candidates = [raw, ...extensions.map(ext => raw.endsWith(ext) ? null : raw + ext), ...extensions.map(ext => `${raw}/index${ext}`)].filter(Boolean);
  const target = candidates.find(candidate => files.has(candidate));
  if (!target) { $('code-status').textContent = `项目内未找到 ${targetPath}。`; return; }
  $('code-status').textContent = `跳转到 ${target}`;
  await openFile(target,undefined,documentSource);
  if (targetRange && ui.file?.relPath === target && ui.editor?.adapter) {
    const text = ui.editor.adapter.getText(), lines = text.split('\n');
    const offset = p => lines.slice(0,p.line).reduce((n,line)=>n+line.length+1,0)+p.character;
    ui.editor.adapter.revealRange(Math.min(text.length,offset(targetRange.start)),Math.min(text.length,offset(targetRange.end)));
    ui.editor.adapter.focus();
  }
}

function setTextMode(mode) {
  documentMenu.close();
  annotationNavigation.release();
  if(webWorkspace.active()){webWorkspace.setMode('source');return;}
  ui.previewAnchor = null;
  ui.selectionRect = null;
  $('selection-menu').hidden = true;
  ui.textMode = mode === 'split' && isMarkdownPath(ui.file?.relPath) ? 'split' : mode === 'read' && !isCodePath(ui.file?.relPath) ? 'read' : 'edit';
  if (ui.textMode === 'split') closeBeside();
  ui.textSelectionSurface = ui.textMode === 'read' ? 'preview' : 'text';
  $('text-host').hidden = ui.textMode === 'read';
  $('text-preview').hidden = ui.textMode === 'edit';
  markdownWorkspace.setMode(ui.textMode);
  const toggle = $('text-mode-toggle');
  setActionButton(toggle,ui.textMode === 'read' ? 'edit' : 'read',{label:ui.textMode === 'read'?'切换到编辑':'切换到阅读',text:''});
  toggle.setAttribute('aria-pressed', String(ui.textMode === 'read'));
  $('markdown-preview-toggle').hidden = !isMarkdownPath(ui.file?.relPath) || ui.textMode === 'read';
  $('markdown-preview-toggle').setAttribute('aria-pressed', String(ui.textMode === 'split'));
  if (ui.textMode !== 'edit') { renderTextPreview(ui.editor?.adapter.getText() || ''); markdownWorkspace.restoreScroll(); }
  if (ui.textMode !== 'read') projectTags();
}
$('code-jump').addEventListener('click', () => ui.editor?.jumpToDefinition?.());

$('text-mode-toggle').addEventListener('click', () => {
  if (!ui.editor || ui.file?.kind !== 'text') return;
  setTextMode(ui.textMode === 'read' ? (isMarkdownPath(ui.file.relPath) ? 'split' : 'edit') : 'read');
  void writeView();
});
$('markdown-preview-toggle').addEventListener('click', () => {
  if (!ui.editor || !isMarkdownPath(ui.file?.relPath)) return;
  setTextMode(ui.textMode === 'split' ? 'edit' : 'split');
  void writeView();
});

function showSelectionMenu(rect) {
  if (documentReadOnly()) return;
  if(!rect || !ui.file || documentMenu.isSuppressed() || documentMenu.isOpen() || document.body.classList.contains('provider-console-open') || !$('note-form').hidden){$('selection-menu').hidden=true;return;}
  const bounds=markdownWorkspace.selectionViewport().getBoundingClientRect();
  const left=Math.max(8,bounds.left+8),right=Math.min(innerWidth-8,bounds.right-8);
  const top=Math.max(8,bounds.top+4),bottom=Math.min(innerHeight-8,bounds.bottom-4);
  if(rect.bottom<top || rect.top>bottom || rect.right<left || rect.left>right || right-left<130){$('selection-menu').hidden=true;return;}
  ui.selectionRect={left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom};
  const menu=$('selection-menu');menu.classList.toggle('word-selection-menu',ui.file?.kind==='word');
  $('selection-draw').hidden=!/^(image|pdf|ppt)-region$/.test((ui.file.kind==='ppt'?ui.wordSelection:ui.pdfSelection)?.kind||'');
  if(regionDrawing.active()){menu.hidden=true;return;}
  menu.hidden=false;
  const width=menu.offsetWidth,height=menu.offsetHeight;
  menu.style.left=Math.max(left,Math.min(right-width,(rect.left+rect.right-width)/2))+'px';
  menu.style.top=Math.max(top,Math.min(bottom-height,rect.bottom+height+8<=bottom?rect.bottom+8:rect.top-height-8))+'px';
  menu.style.bottom='auto';menu.dataset.owner=ui.project.id+':'+ui.file.relPath;
}
function clearQuickSelection(){
  $('selection-menu').hidden=true;ui.previewAnchor=null;ui.selectionRect=null;
}
window.addEventListener('resize',clearQuickSelection);
window.addEventListener('nozeli-layout-change',clearQuickSelection);
document.addEventListener('scroll',event=>{
  // Editors scroll their hidden input to keep native selection/composition in
  // sync. That does not move the document or invalidate its action geometry.
  if(event.target instanceof Element&&event.target.matches('input,textarea'))return;
  if($('reader-scroll').contains(event.target))clearQuickSelection();
},true);
// Keep the reading selection stable while a pointer chooses its action.
$('selection-menu').addEventListener('pointerdown', event => event.preventDefault());
addEventListener('keydown',event=>{if(event.key==='Escape')$('selection-menu').hidden=true;},true);

function capturePreviewSelection() {
  if ($('text-preview').hidden || ui.file?.kind !== 'text') return;
  ui.textSelectionSurface = 'preview';
  const selection = window.getSelection();
  const text = selection?.toString();
  if (!text?.trim() || !selection.rangeCount || !selection.anchorNode || !selection.focusNode || !$('text-preview').contains(selection.anchorNode) || !$('text-preview').contains(selection.focusNode)) {
    ui.previewAnchor = null;
    $('selection-menu').hidden = true;
    return;
  }
  const source = ui.editor.adapter.getText();
  if ($('text-preview')._markdownSourceText !== source) { clearQuickSelection(); markdownWorkspace.refresh(); return; }
  ui.previewAnchor = markdownSelection($('text-preview'),selection.getRangeAt(0),source);
  if(!ui.previewAnchor){$('selection-menu').hidden=true;workspace.toast('此选区暂时无法对应原文位置，请切到编辑模式选取。');return;}
  showSelectionMenu(selection.getRangeAt(0).getBoundingClientRect());
}
$('text-preview').addEventListener('mouseup', event => {
  if (event.button !== 0 || event.target.closest('.note-anchor')) return;
  capturePreviewSelection();
});
// Native reading selections can move without another mouseup. Capture after
// navigation has updated the DOM range, before an explicit selection action.
document.addEventListener('keyup', event => {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return;
  if (event.target.closest('input,textarea,[contenteditable="true"],.note-anchor')) return;
  const selection = window.getSelection(), preview = $('text-preview');
  if (!selection?.anchorNode || !selection.focusNode || !preview.contains(selection.anchorNode) || !preview.contains(selection.focusNode)) return;
  capturePreviewSelection();
});

function showFailure(error, { caption = '保存失败', exportDraft = true } = {}) {
  const box = $('save-failure');
  box.hidden = false;
  const sheetDraft=ui.file?.kind==='sheet'&&ui.word&&ui.wordDirty;
  $('recover-sheet-close').hidden = !sheetDraft;
  $('export-sheet-draft').hidden = !sheetDraft;
  const conflict = error?.code === 'CONFLICT', office = ['word','sheet'].includes(ui.file?.kind);
  $('save-error').textContent = conflict
    ? '原文件已被其他操作修改，本次未覆盖原文件。你的编辑仍保留在当前工作区。' + (sheetDraft ? '可导出 XLSX 副本，也可关闭表格并保留本机恢复副本。' : office ? '请先保留恢复副本，再核对原文件。' : '可先“导出草稿”保留副本，再核对原文件；确认要替换时才选“仍用草稿写入”。')
    : error?.message || '保存失败，草稿仍在。';
  if(sheetDraft&&error?.code==='READONLY')$('save-error').textContent+=' 可导出 XLSX 副本，也可关闭表格并保留本机恢复副本。';
  let detail = $('save-error-detail');
  if (!detail) {
    detail = document.createElement('details');detail.id = 'save-error-detail';
    const summary = document.createElement('summary');summary.textContent = '技术详情';
    detail.append(summary,document.createElement('pre'));box.append(detail);
  }
  detail.hidden = !conflict;
  detail.lastElementChild.textContent = [error?.code,error?.message].filter(Boolean).join('\n');
  if (['word','sheet'].includes(ui.file?.kind) && error?.details?.recoveryPath) $('save-error').textContent += ` 恢复副本：${error.details.recoveryPath}`;
  $('overwrite-draft').hidden = ['word','sheet'].includes(ui.file?.kind) || !(error?.code === 'CONFLICT' || error?.code === 'DELETED');
  $('export-draft').hidden = !exportDraft || ['word','sheet'].includes(ui.file?.kind);
  ui.conflict = error;
  setStatus(error?.code === 'CONFLICT' || error?.code === 'DELETED' ? 'conflict' : 'error', error?.code === 'CONFLICT' || error?.code === 'DELETED' ? '保存失败' : caption);
}

function clearFailure() {
  $('save-failure').hidden = true;
  ui.conflict = null;
  restoreRetry = null;
}
let recoveryGeneration = 0;
let agentPanel;
const sheetRecoveryMessage=({sheetRecoveryPath,relPath})=>sheetRecoveryPath
  ? `未覆盖原文件。表格编辑快照已保留：${sheetRecoveryPath}`
  : `未覆盖原文件。${relPath} 的编辑副本已保留，可在“设置 → 本机恢复”中导出 XLSX。`;
const download=(name,bytes,type)=>{const url=URL.createObjectURL(new Blob([bytes],{type})),link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
async function flushConversationDrafts(){
 try{await flushTagWindows();await agentPanel?.flushDrafts();return {ok:true};}
 catch(error){return {ok:false,error:{code:error.code||'CONVERSATION_DRAFT_FAILED',message:'对话草稿未能持久化；原输入保留，请重试。'}};}
}
async function retainWorkspace() {
  const drafts=await flushConversationDrafts();if(!drafts.ok)return drafts;
  const reviewed=await flushManagedReviews();if(!reviewed.ok)return reviewed;
  if (isDocumentMirror) return {ok:true};
  if(isReviewDocument&&documentReadOnly()&&!ui.dirty&&!ui.wordDirty)return writeView();
  // Failed surfaces report honestly instead of writing an empty placeholder:
  // without a trusted project or the scoped document this renderer holds nothing
  // to retain, and the durable recovery already on the host stays authoritative.
  if (isSurface) {
    if (ui.project?.id !== workspaceScope.projectId) return {ok:true, retained:false, reason:'project-not-loaded'};
    if (workspaceScope.relPath && ui.file?.relPath !== workspaceScope.relPath) return {ok:true, retained:false, reason:'document-not-loaded'};
  } else if (!ui.project) return {ok:true};
  if (projectComposing()) return {ok:false,composing:true,error:{code:'COMPOSING',message:'输入法组合尚未结束，未关闭。'}};
  if(workspace.hasOverflowEdits(ui.project?.id)){
    const error={code:'NOTE_DRAFT_CAPACITY',message:'备注编辑草稿未持久化：请先保存或删除仅保留在内存中的备注编辑。'};
    showFailure(error);return {ok:false,error};
  }
  if(ui.file?.kind==='image'){const imageView=await writeView();if(!imageView.ok)return imageView;}
  if(ui.file?.kind==='sheet'&&ui.word&&(!ui.file.sourceReadOnly||ui.wordDirty)){
    try{await ui.word.flushEdit();}
    catch(error){
      if(error.code==='COMPOSING')return {ok:false,composing:true,error:{code:error.code,message:error.message}};
      showFailure(error);return {ok:false,error:{code:error.code||'SHEET_COMMIT_FAILED',message:error.message}};
    }
  }
  textSaves.cancel();
  const project = ui.project, file = ui.file, generation = ++recoveryGeneration;
  const baseDigest = ui.baseDigest, sourceDigest = file?.digest, baselineText = ui.lastSavedText;
  const captureStatus=()=>({dirty:Boolean(ui.dirty||ui.wordDirty),composing:projectComposing(),conflict:Boolean(ui.conflict),missing:Boolean(ui.sourceMissing||ui.file?.diskPresent===false),readOnly:documentReadOnly()});
  const {status:capturedDocumentStatus, unchanged} = captureDocumentGuard(ui, captureStatus);
  rememberConversationView();
  const workspaceSnapshot = workspace.snapshot(), materialsSnapshot = window.__composerMaterials?.snapshotPersist();
  const inputIdentity = recoveryInputKey(workspaceSnapshot, materialsSnapshot, ui.frozenNote, workspaceScope.viewState);
  let candidate, sheetSnapshot;
  const sheet=file?.kind==='sheet'&&ui.word;
  const captureSheetSnapshot=async()=>{
    sheetSnapshot=await sheet.snapshot();
    candidate=null;
    if(!sheetSnapshot.byteLength)throw Error('未能读取表格编辑快照。');
  };
  try {
    if(sheet&&(!file.sourceReadOnly||capturedDocumentStatus.dirty)){
      try{candidate={bytes:encodeRecoveryBytes(await sheet.export())};}
      catch(error){if(error.code==='COMPOSING')throw error;await captureSheetSnapshot();}
    }else candidate = file?.kind === 'text' && ui.editor ? {text:ui.editor.adapter.getText()}
      : file?.kind === 'ppt' && ui.word ? {model:recoveryPptModel(ui.word.snapshot()),bytes:encodeRecoveryBytes(await ui.word.export())}
      : file?.kind === 'ppt' && !ui.word ? (() => {
          // The initial import failed, so no editor exists. An original
          // source read is distinct from unsaved editing proof: without
          // unconfirmed edits the untouched bytes are the only honest
          // candidate, marked so the host demands no nonexistent model and
          // close/switch is not blocked. With unconfirmed edits nothing
          // honest can be retained — refuse, never replace with the
          // original, never invent a model.
          if (ui.dirty || ui.wordDirty) throw Object.assign(new Error('PPTX 有未确认修改但缺少可保留的编辑模型；未用原件顶替，窗口保留，请重试。'), {code:'PPT_EDIT_UNPROVEN'});
          if (!file.bytes) throw Object.assign(new Error('PPTX 编辑器未打开且原始内容不可用，未能保留；窗口保留，请重试。'), {code:'PPT_SOURCE_UNAVAILABLE'});
          return {bytes:encodeRecoveryBytes(new Uint8Array(file.bytes)), sourceRead:true};
        })()
      : file?.kind==='word' && ui.word ? {bytes:encodeRecoveryBytes(await ui.word.export())}
      : file?.bytes ? {bytes:encodeRecoveryBytes(file.bytes)} : null;
    if(file?.kind==='text'&&ui.editor&&documentSource.type==='project'&&!treeRecoveryState&&(ui.dirty||candidate.text!==baselineText)){
      const retained=await invoke('file.retain',{projectId:project.id,relPath:file.relPath,baseDigest,text:candidate.text});
      if(!retained.ok){showFailure(retained.error);return retained;}
    }
  } catch (error) {
    const result = {ok:false,error:{code:error.code || (file?.kind==='text'?'TEXT_RETENTION_FAILED':'OFFICE_RECOVERY_FAILED'),message:error.message}};
    if(error.code==='COMPOSING')return {...result,composing:true};
    showFailure(result.error); return result;
  }
  const changed={ok:false,error:{code:'RECOVERY_CHANGED',message:'有更新的编辑尚未保留，请重试；窗口仍保留。'}};
  if(!unchanged())return changed;
  const viewState = isSurface ? captureSurfaceView(workspaceSnapshot, materialsSnapshot) : workspaceScope.viewState;
  const persist=()=>invoke('workspace.recovery', {
    projectId:project.id, viewId:workspaceScope.viewId, relPath:file?.relPath, kind:file?.kind,
    baseDigest, sourceDigest, generation, candidate, baselineText,
    ...(sheetSnapshot?{sheetSnapshot}:{}),
    documentStatus:capturedDocumentStatus,
    ...(isReviewDocument?{expectedDraftRevision:file?.review?.draftRevision,reviewVersion:file?.review?.reviewVersion}:{}),
    workspace:workspaceSnapshot, composerMaterials:materialsSnapshot,
    viewState, frozenNote:ui.frozenNote,
    selection:isSurface ? viewState.fileView.selection : ui.editor?.adapter.getSelection?.(),
    scrollTop:isSurface ? viewState.scrollTop : ui.textMode === 'read' ? $('reader-scroll').scrollTop : ui.editor?.adapter.getScrollTop?.() ?? $('reader-scroll').scrollTop,
  });
  let result=await persist();
  if(sheet&&!sheetSnapshot&&(!file.sourceReadOnly||capturedDocumentStatus.dirty)&&result.error?.code==='INVALID_SHEET_RECOVERY'){
    if(!unchanged())return changed;
    try{await captureSheetSnapshot();}catch(error){
      if(error.code==='COMPOSING')return {ok:false,composing:true,error:{code:error.code,message:error.message}};
      showFailure(error);return {ok:false,error:{code:error.code||'OFFICE_RECOVERY_FAILED',message:error.message}};
    }
    if(!unchanged())return changed;
    result=await persist();
  }
  if (!result.ok) { showFailure(result.error); return result; }
  if(result.value?.generation!==generation)return changed;
  // Recovery protects the buffer; native surfaces bootstrap from the layout.
  if (isConversation || (file?.kind === 'text' && ui.editor)) {
    if (!unchanged()) return changed;
    const saved = await writeView();
    if (!saved.ok) return saved;
  }
  if (workspace.hasOverflowEdits(project.id) || inputIdentity !== recoveryInputKey(workspace.snapshot(), window.__composerMaterials?.snapshotPersist(), ui.frozenNote, workspaceScope.viewState)) {
    return {ok:false,error:{code:'RECOVERY_CHANGED',message:'有更新的输入尚未保留，请重试关闭。'}};
  }
  if(!unchanged()||candidate?.text!==undefined&&candidate.text!==ui.editor?.adapter.getText())return changed;
  if(sheet&&(capturedDocumentStatus.dirty||result.value?.sheetRecoveryPath)){
    setStatus('dirty','表格编辑已保留在本机 · 未写回原文件');
    return {...result,sheetRecovery:{relPath:file.relPath,sheetRecoveryPath:result.value?.sheetRecoveryPath}};
  }
  // Retaining a reading position or a discussion draft isn't a document edit.
  if (file && !sheet && capturedDocumentStatus.dirty && !capturedDocumentStatus.conflict && !capturedDocumentStatus.missing) {
    setStatus('dirty', isReviewDocument ? '审核编辑已在本机保留 · 原件未修改' : '文档编辑已在本机保留 · 未写回原文件');
  }
  return result;
}

  async function performFlushNow(confirmOverwrite = false, resolvingNoteEdit = false, scheduled) {
    const drafts=await flushConversationDrafts();if(!drafts.ok)return drafts;
    const reviewed=await flushManagedReviews();if(!reviewed.ok)return reviewed;
    if (scheduled && !scheduled()) return;
    if (documentReadOnly()) return {ok:true};
    if(ui.sourceMissing || treeRecoveryState || ui.project?.available === false)return retainWorkspace();
    if (!resolvingNoteEdit && workspace.hasOverflowEdits(ui.project?.id)) {
      const result = { ok: false, error: { code: 'NOTE_DRAFT_CAPACITY', message: '备注编辑草稿未持久化：已有 40 条草稿。请先明确保存或删除仅保留在内存中的备注编辑，再切换或关闭。' } };
      showFailure(result.error); return result;
    }
    if(ui.file?.kind==='ppt' && ui.word){
      try{ui.word.flushText();}catch(error){return {ok:false,error:{code:error.code||'PPT_COMMIT_FAILED',message:error.message}};}
      while(ui.wordDirty){const revision=ui.wordRevision;const result=await invoke('ppt.draft',{projectId:ui.project.id,relPath:ui.file.relPath,digest:ui.file.digest,model:ui.word.snapshot()});if(!result.ok){setStatus('error',result.error.message);return result;}ui.wordDirty=revision!==ui.wordRevision;if(result.value.sourceChanged){ui.file.sourceChanged=true;ui.conflict={code:'CONFLICT',message:'原 PPTX 已变化；旧版本草稿已保留，原件未覆盖'};}}
      ui.dirty=false;setStatus(ui.file.sourceChanged?'conflict':'saved',ui.file.sourceChanged?'原 PPTX 已变化 · 草稿保留，原件未覆盖':'PPTX 草稿已保存 · 原件未修改');return {ok:true};
    }
    if (['word','sheet'].includes(ui.file?.kind) && ui.word) {
      if(ui.file.kind==='sheet'){
        try{await ui.word.flushEdit();}
        catch(error){
          const result={ok:false,error:{code:error.code||'SHEET_COMMIT_FAILED',message:error.message}};
          if(error.code!=='COMPOSING')showFailure(result.error);
          return result;
        }
      }
      while (ui.wordDirty) {
        const revision = ui.wordRevision;
        try {
          const wordChanges=ui.wordChanges;
          const bytes = await ui.word.export();
          const saved = await invoke(ui.file.kind + '.save', { projectId: ui.project.id, relPath: ui.file.relPath, baseDigest: ui.baseDigest, bytes,...(ui.file.kind==='word'&&wordChanges&&revision===ui.wordRevision?{anchorChanges:wordChanges.toJSON()}: {}) });
          if (!saved.ok) { showFailure(saved.error); return saved; }
          ui.baseDigest = ui.file.digest = saved.value.digest;
          ui.materialDigest = ui.file.materialDigest = saved.value.materialDigest;
          ui.wordDirty = revision !== ui.wordRevision;
          if(ui.file.kind==='word'){
            ui.file.authorship=saved.value.authorship;ui.file.authorshipText=saved.value.authorshipText;
            ui.wordChanges=ChangeSet.empty(saved.value.authorshipText.length);
            authorship.saved(saved.value.authorship,saved.value.authorshipText);
            const currentText=ui.word.getText();
            if(ui.wordDirty&&currentText!==saved.value.authorshipText){ui.wordChanges=textChangeSet(saved.value.authorshipText,currentText);authorship.changed({before:saved.value.authorshipText,text:currentText,changes:ui.wordChanges});}
          }
          if (!ui.wordDirty) { ui.dirty = false; clearFailure(); setStatus('saved', '文档已保存'); if(ui.file.kind==='word')await refreshNotes(); }
        } catch (error) { const result = { ok: false, error: { code: error.code || (ui.file.kind==='sheet'?'SHEET_SAVE_FAILED':'WORD_SAVE_FAILED'), message: error.message } }; if(error.code!=='COMPOSING')showFailure(result.error); return result; }
      }
      return { ok: true };
    }
    while (true) {
    if (ui.composing && ui.editor) return { ok: false, error: { code: 'COMPOSING', message: '输入法组合尚未结束，未关闭。' } };
    if (!ui.project || !ui.file || ui.file.kind !== 'text' || !ui.editor) return { ok: true };
    const text = ui.editor.adapter.getText();
    const transactionCount = ui.anchorTransactions.length;
    const anchorChanges = ui.file.draft ? null : ui.anchorTransactions.reduce((changes, next) => changes.compose(next), ChangeSet.empty(anchorText(ui.lastSavedText || '').length)).toJSON();
    // Returning to the baseline still has to settle any durable draft from a
    // previous failed save; the host rechecks the source digest before saving.
    if (!confirmOverwrite && text === ui.lastSavedText && !ui.dirty && (!ui.file.draft || ui.file.draft.status === 'saved')) {
      ui.dirty = false;
      textSaves.cancel();
      clearFailure();setStatus('saved', '已保存');
      return { ok: true };
    }
    textSaves.cancel();
  const drafted = await invoke('file.draft', {
    projectId: ui.project.id,
    relPath: ui.file.relPath,
    baseDigest: ui.baseDigest,
    ...(isReviewDocument?{expectedDraftRevision:ui.file.review.draftRevision}:{}),
    text,
  });
  if (!drafted.ok) { showFailure(drafted.error); return drafted; }
  if(isReviewDocument)ui.file.review={...ui.file.review,draftRevision:drafted.value.draftRevision,reviewVersion:drafted.value.reviewVersion};
  // A draft acknowledgement is not a source write. If retention began while
  // waiting for it, the drain will now retain the latest editor text instead.
  if (scheduled && textSaves.retaining()) return drafted;
  const saved = await invoke('file.save', {
    projectId: ui.project.id,
    relPath: ui.file.relPath,
    baseDigest: ui.baseDigest,
    ...(isReviewDocument?{expectedDraftRevision:ui.file.review.draftRevision}:{}),
    text,
    confirmOverwrite,
    anchorChanges,
  });
  if (!saved.ok) {
    showFailure(saved.error);
    return saved;
  }
  ui.anchorTransactions.splice(0, transactionCount);
  ui.baseDigest = saved.value.digest;
  ui.materialDigest = saved.value.materialDigest;
  ui.lastSavedText = text;
  ui.dirty = ui.editor.adapter.getText() !== text;
  ui.file.digest = saved.value.digest;
  ui.file.materialDigest = saved.value.materialDigest;
  if(isReviewDocument){ui.file.review={...ui.file.review,draftRevision:saved.value.draftRevision,reviewVersion:saved.value.reviewVersion,textDigest:saved.value.digest};$('reader').dataset.reviewDraftRevision=String(saved.value.draftRevision);}
  ui.file.diskPresent = true;
  ui.file.sourceChanged = false;
  ui.file.text = text; ui.file.draft = null;
  openFilesState.availability?.set(ui.file.relPath,{relPath:ui.file.relPath,status:'present'});renderFileTabs();
  ui.file.authorship=saved.value.authorship;
  authorship.saved(saved.value.authorship,text);
  if(ui.dirty){const changes=ui.anchorTransactions.reduce((value,next)=>value.compose(next),ChangeSet.empty(text.length));authorship.changed({before:text,text:ui.editor.adapter.getText(),changes});}
  confirmOverwrite = false;
  // A timed save or Ctrl+S only committed `text`. Newer typing owns its
  // own deadline; a forced synchronization still needs the latest buffer.
  if (ui.dirty && scheduled) return saved;
  if (ui.dirty) continue;
  textSaves.cancel();
  clearFailure();
  setStatus('saved', '已保存');
  await refreshNotes();
  return saved;
  }
  }

  // Every save this renderer starts is tracked so a close-time retention can
  // drain in-flight saves first: racing them flips digests/dirty flags during
  // retention, reads as RECOVERY_CHANGED, and blocks exit behind a save that
  // actually succeeded.
  const saveDrain = createSaveDrain();
  const textSaves = createTextSaveSchedule(ui, enqueue, current => saveDrain.track(performFlushNow(false, false, current)));
  function flushNow(confirmOverwrite = false, resolvingNoteEdit = false) {
    return saveDrain.track(performFlushNow(confirmOverwrite, resolvingNoteEdit));
  }

function scheduleSave() {
  if (documentReadOnly()) return;
  if(ui.sourceMissing||treeRecoveryState)return;
  if (!ui.file || ui.file.kind !== 'text') return;
  ui.dirty = true;
  scheduleDocumentPublish();
  setStatus('dirty', ui.composing ? '输入中' : '未保存');
  textSaves.changed();
}

function rememberConversationView(){
  if(isConversation){const materials=window.__composerMaterials?.snapshotPersist(),identity=workspaceScope.viewState?.conversationInput;workspaceScope.viewState={...workspaceScope.viewState,conversationScroll:{top:$('conversation').scrollTop,tail:$('conversation').scrollHeight-$('conversation').scrollTop-$('conversation').clientHeight<=40},...(identity?.projectId===ui.project.id&&identity.target?{conversationMaterials:{...workspaceScope.viewState?.conversationMaterials,[identity.target]:materials}}:{})};}
}

function captureSurfaceView(workspaceSnapshot, composerMaterials) {
  const adapter = ui.editor?.adapter;
  const clean = !ui.dirty && !ui.conflict && !ui.sourceMissing && !ui.file?.sourceChanged && ui.file?.diskPresent !== false;
  const {scrollTop, readingPosition} = captureReading(adapter, ui.textMode, $('reader-scroll'), clean);
  return {...workspaceScope.viewState,documentStatus:documentStatus(),pdfPage:ui.pdf?.current()||1,scrollTop,
    fileView:{textMode:ui.textMode,selection:adapter?.getSelection(),materialDigest:ui.materialDigest,readingPosition,
      zoom:ui.pdf?.viewState?.(),...(ui.file&&isMarkdownPath(ui.file.relPath)?{markdownPreview:markdownWorkspace.snapshot()}:{}),
      ...(webWorkspace.active()?{webMode:webWorkspace.snapshot()}:{})},
    workspace:workspaceSnapshot,composerMaterials};
}

async function writeView(extra = {}) {
  if (ui.viewBlocked) return { ok: false, error: { code: 'VIEW_UNREADABLE', message: '视图未能读取，未写回已保存的工作区。' } };
  if (!ui.project) return { ok: true };
  if (isSurface) {
    const shared=workspace.snapshot(),settings={fontSize:shared.fontSize,conversationFontSize:shared.conversationFontSize,readingWidth:shared.readingWidth};
    const settingsKey=JSON.stringify([settings,extra.projectSettings??ui.projectSettings]);
    if(workspaceScope.settingsKey!==settingsKey){const saved=await invoke('workspace.settings',{projectId:ui.project.id,workspace:settings,projectSettings:extra.projectSettings??ui.projectSettings});if(!saved.ok)return saved;workspaceScope.settingsKey=settingsKey;}
    rememberConversationView();
    const viewState = captureSurfaceView(workspace.snapshot(), window.__composerMaterials?.snapshotPersist());
    workspaceScope.viewState=viewState;
    return invoke('workspace.command', {projectId:ui.project.id,requestKey:crypto.randomUUID(),command:{type:'restoreViewState',viewId:workspaceScope.viewId,viewState}});
  }
  const {draft,noteDrafts,noteOffsets,retainedNoteDrafts,fontSize,conversationFontSize,readingWidth,confirmationSkips,...navigation}=workspace.snapshot();
  const result = await invoke('state.write', {
    projectId: ui.project.id,
    state: {
      currentRelPath: workspaceGroups?.activeView()?.relPath ?? null,
      projectSettings: extra.projectSettings ?? ui.projectSettings,
      workspace: {...navigation, openFiles:openFilesState.paths, openFilesCollapsed:openFilesState.collapsed},
    },
  });
  if (!result.ok) showFailure(result.error);
  return result;
}
  document.addEventListener('nozeli-conversation-input-change',event=>{if(isConversation&&event.detail.projectId===ui.project?.id)event.detail.persist=writeView();});
function showRetained(workspace) {
  const retained = workspace?.retainedNoteDrafts || [];
  const node = $('retained-notice');
  node.hidden = retained.length === 0;
  node.textContent = retained.length ? retained.length + ' 条旧备注草稿无法安全恢复，原记录已保留，未改绑到当前正文。' : '';
}
async function retryViewRead() {
  if (!ui.project) return;
  const state = await invoke('state.read', { projectId: ui.project.id });
  if (!state.ok) {
    ui.viewBlocked = true;
    showFailure({ code: state.error?.code || 'VIEW_UNREADABLE', message: (state.error?.message || '视图未能读取') + ' 未覆盖已保存的工作区。可重试读取。' });
    return;
  }
  ui.viewBlocked = false;
  clearFailure();
  ui.projectSettings = { focusMode: state.value.state?.projectSettings?.focusMode === true };
  openFilesState={paths:[...(state.value.state?.workspace?.openFiles||[])],collapsed:state.value.state?.workspace?.openFilesCollapsed===true,active:null,dirty:false};
  renderFileTabs();
  workspace.restore(state.value.state?.workspace, ui.projectSettings);
  window.__composerMaterials?.restore(state.value.state?.composerMaterials);
  showRetained(state.value.state?.workspace);
}
    async function destroySurface() {
      await disposeTagWindows();
      webWorkspace.leave(); closeIsolatedSurfaces();
      frozenChangeReader.restore({focus:false});
      $('file-path-notice').hidden=true;
      regionDrawing.suspend();
      // Remember a TeX preview before closing its pane; leaving a file is not
      // the user's explicit choice to disable that preview.
      texWorkspace.leave();
      comparison.close();closeBeside();
      markdownWorkspace.leave();
      authorship.cleared();ui.documentHolds.clear();ui.pendingDocumentEvents.length=0;
      $('reader').classList.remove('document-word');
      $('word-zoom').hidden=true;$('word-region').hidden=true;$('word-region').setAttribute('aria-pressed','false');
      ui.word?.dispose(); ui.word = null; ui.wordDirty = false; ui.wordRevision = 0;ui.wordChanges=null;
      $('word-host').hidden = true;
      $('image-host').hidden=true;imageToolbar.hidden=true;$('reader').classList.remove('document-image');
      ui.wordSelection=null;$('selection-menu').classList.remove('word-selection-menu');
      documentMenu.close();
      $('close-subject').hidden = true;
      ui.composing = false;
      textSaves.cancel();
      ui.editorLayoutGeneration += 1;
      if (ui.editorLayoutFrame) cancelAnimationFrame(ui.editorLayoutFrame);
      ui.editorLayoutFrame = 0;
      ui.editorLayoutSchedule = null;
      annotationNavigation.release();
      ui.compositionDispose?.();
      ui.compositionDispose = null;
      ui.editorScrollDispose?.();
      ui.editorScrollDispose=null;
      ui.editorResizeObserver?.disconnect();
      ui.editorResizeObserver = null;
      try { ui.editor?.adapter.dispose(); } catch { /* editor already gone */ }
    ui.editor = null;
    try { ui.pdf?.destroy(); } catch { /* pdf worker may already be gone */ }
    ui.pdf = null;
    $('text-host').hidden = true;
    $('text-preview').hidden = true;
    $('markdown-preview-toggle').hidden = true;
    ui.previewAnchor = null; ui.textSelectionSurface = 'text';
    $('code-jump').hidden = true;
    $('code-status').textContent = '';
    $('text-preview').replaceChildren();
    for(const name of ['nozeli-md-note','nozeli-md-discuss'])CSS.highlights?.delete(name);
    $('managed-doc').hidden = true;
    ui.managedReport = null;
    $('pdf-host').hidden = true;
    $('pdf-toolbar').hidden = true;
    $('note-form').hidden = true;
    $('unsupported').hidden = true;
    $('unlocated-tags')?.remove();
    $('reader-discussion-tags')?.remove();
    ui.pdfSelection = null;
    $('pdf-region').setAttribute('aria-pressed', 'false');
    $('selection-menu').hidden = true;
    $('pdf-outline').hidden = true;
    $('pdf-outline-toggle').setAttribute('aria-expanded', 'false');
    $('pdf-search').hidden = true;
    $('pdf-query').value = '';
    $('pdf-search-status').textContent = '';
  }

function renderWordNotes(){
 if(ui.file?.kind==='ppt'){ui.word?.setNotes?.((ui.annotations||[]).filter(n=>n.kind?.startsWith('ppt-')&&!n.projection).map(n=>({...n,ordinal:ui.noteDisplayOrdinals.get(n.id)||n.ordinal})));return;}
 if(ui.file?.kind==='word')ui.word?.setNotes?.((ui.annotations||[]).filter(n=>['word-selection','word-region'].includes(n.kind)&&!n.projection&&n.resolution?.anchor).map(n=>({...n,ordinal:ui.noteDisplayOrdinals.get(n.id)||n.ordinal})));
}

async function refreshNotes() {
  if (!ui.project || !ui.file) return [];
  const project = ui.project, file = ui.file;
  const result = await invoke('annotation.list', { projectId: project.id, relPath: file.relPath });
  if (ui.project !== project || ui.file !== file) return [];
  if (!result.ok) { ui.annotations = []; showFailure(result.error); return []; }
  ui.annotations = result.value.annotations;
  for (const record of ui.annotations) {
    if (record.projection) {
      const old = ui.threads.get(record.id);
      const tag = { ...record.projection, ...old, id: record.id, ordinal: old?.ordinal || record.ordinal, anchorKind: record.kind, projectId: project.id, relPath: record.relPath, materialDigest: record.materialDigest, information:record.information,originAnchor: record.anchor, anchor: record.resolution.anchor || record.anchor, resolution: record.resolution,
        material: { excerpt: record.anchor.quote || (record.kind.endsWith('-region')?'所选区域，内容、笔迹与位置见冻结附件':''), fileRelPath: record.relPath, anchor: record.anchor, kind: record.kind, ...(record.kind.endsWith('-point') ? { point: true, pointLabel: record.information?.location?.label || '', ...(record.information?.location?.context ? { pointContext: record.information.location.context } : {}) } : {}) }, history: old?.history || record.projection.history, executeStatus: record.projection.execute?.jobId ? '已提交 · 见工作与待办' : '' };
      bindTagMessages(tag);
      ui.threads.set(record.id, tag);
    } else if (!ui.noteOpenStates.has(`${project.id}:${record.id}`)) ui.noteOpenStates.set(`${project.id}:${record.id}`, record.view?.collapsed !== true);
  }
  renumberTags(); syncExecuteLinks();
  applyAgentMessages();
  renderUnlocatedTags();
  renderWordNotes();
  const visible = visibleNotes(file, result.value.annotations);
  ui.pdf?.setNotes(visible);
  ui.editor?.setNotes?.(textMarks(file, result.value.annotations));
  projectTags();
  if (!$('text-preview').hidden && file.kind === 'text') projectPreviewTags();
  return result.value.annotations;
}

  let fileOpenGeneration = 0;
  async function openFileNow(relPath, view, force=false, pptChoice=null) {
    if (!isSurface) return workspaceGroups?.open({kind:'document',relPath,viewState:view});
    if (relPath !== workspaceScope.relPath) return invoke('workspace.control',{type:'open-file',projectId:ui.project?.id,relPath,documentSource,view});
    const generation = ++fileOpenGeneration, project = ui.project, previousFile = ui.file;
    const currentOpen = () => generation === fileOpenGeneration && ui.project === project;
    const staleOpen = () => ({ok:false,error:{code:'OPEN_SUPERSEDED',message:'打开目标已改变，未挂载过期编辑器。'}});
    frozenChangeReader.restore({focus:false});
    const checked=isReviewDocument?null:await invoke('file.availability',{projectId:ui.project.id,paths:[relPath]});
    if(checked?.ok){openFilesState.availability??=new Map();openFilesState.availability.set(relPath,checked.value.entries[0]);renderFileTabs();}
    if(ui.file?.relPath===relPath && !view && !force){if(checked?.value?.entries[0]?.status==='missing')workspace.toast('原路径不存在，当前显示保留正文。');return;}
    if (!currentOpen() || ui.file !== previousFile) return staleOpen();
    // Load before flushing or destroying the existing surface: a missing chunk
    // must leave its buffer, selection and undo history intact. The normal save
    // barrier below also captures edits/IME made while the module was loading.
    let mountMonaco;
    if (languageIdForPath(relPath)) {
      try { ({ mountMonaco } = await import('./monaco-adapter.mjs')); }
      catch (cause) {
        if (!currentOpen() || ui.file !== previousFile) return staleOpen();
        const error = {code:'EDITOR_LOAD_FAILED',message:`代码编辑器加载失败，当前内容保留：${cause.message || cause}`};
        window.__lastOpen = {relPath,step:'editor-load-failed',error};
        showFailure(error);
        return {ok:false,error};
      }
      if (!currentOpen() || ui.file !== previousFile) return staleOpen();
    }
    window.__lastOpen = { relPath, step: 'start' };
    rememberCurrentNote();
    const flushed = await flushNow();
    if (!flushed.ok) {
      window.__lastOpen = { relPath, step: 'flush-failed', error: flushed.error };
      if (flushed.error?.code === 'COMPOSING') setStatus('dirty', flushed.error.message);
      return;
    }
    const viewed = await writeView();
    if (!viewed.ok && viewed.error?.code !== 'VIEW_UNREADABLE') return;
    if (!view && !isReviewDocument) {
      const restored = await invoke('state.read', { projectId: ui.project.id });
      view = restored.ok ? restored.value.files?.[relPath] : null;
    }
    const result = await invoke('file.read', { projectId: ui.project.id, relPath });
    if (isDocumentMirror && result.ok) {
      const snapshot = await invoke('workspace.document.snapshot', {projectId:ui.project.id,relPath});
      if (!snapshot.ok) { workspace.toast(snapshot.error?.message || '阅读副本同步失败'); return snapshot; }
      const latest = pendingMirrorBuffer && pendingMirrorBuffer.relPath === relPath && (!Number.isFinite(snapshot.value?.revision) || pendingMirrorBuffer.revision >= snapshot.value.revision) ? {...snapshot.value,...pendingMirrorBuffer,...(pendingMirrorBuffer.model===undefined&&snapshot.value?.model!==undefined?{model:snapshot.value.model}:{})} : snapshot.value;
      if (latest) {
        pendingMirrorBuffer = {...latest,projectId:ui.project.id,relPath};
        if (result.value.kind === 'text' && typeof latest.text === 'string') { result.value.text = latest.text; result.value.draft = null; }
      }
    }
    if (!result.ok) {
      window.__lastOpen = { relPath, step: 'read-failed', error: result.error };
      const message=result.error.code==='NOT_FOUND'?'原路径不存在，文件可能已移动或删除。历史引用保留，当前阅读内容未切换。':result.error.message;
      workspace.toast(message);
      return {ok:false,error:{...result.error,message}};
    }
    if (!currentOpen() || ui.file !== previousFile) return staleOpen();
    window.__lastOpen = { relPath, step: 'read', kind: result.value.kind };
    cancelSearch();
    rememberCurrentNote();
    ui.pdfSelection = null;
    ui.selectionRect = null;
    $('selection-menu').hidden = true;
    await destroySurface();
    if (!currentOpen() || ui.file !== previousFile) return staleOpen();
    $('reader-scroll').scrollTop = $('reader-scroll').scrollLeft = 0;
    const file = result.value;
    ui.file = file;
    if(file.treeRecoveryRetained&&file.treeRecoverySnapshot){
      const retained=file.treeRecoverySnapshot;
      view={...view,...retained.viewState,fileView:{...view?.fileView,...retained.viewState?.fileView,...(retained.selection?{selection:retained.selection}:{})},...(Number.isFinite(retained.scrollTop)?{scrollTop:retained.scrollTop}:{})};
      if(retained.frozenNote?.projectId===ui.project.id&&retained.frozenNote.relPath===file.relPath&&retained.frozenNote.materialDigest===file.materialDigest)workspace.rememberNote(retained.frozenNote);
    }
    pptRecoveryControls?.remove();pptRecoveryControls=null;
    window.dispatchEvent(new Event('nozeli-content-file-opened'));
    $('reader').dataset.fileKind=file.kind;
    $('reader').dataset.documentSource=documentSource.type;
    $('reader').dataset.documentKey=workspaceScope.documentKey||workspaceScope.resourceId||'';
    if(isReviewDocument)$('reader').dataset.reviewDraftRevision=String(file.review.draftRevision);
    if(!openFilesState.paths.includes(relPath))openFilesState.paths.push(relPath);
    renderFileTabs();
    $('close-subject').hidden = false;
    workspace.revealContent();
    $('file-section-label').textContent = isReviewDocument ? (documentSource.type==='review-version'?'冻结审核版本':'审核候选 · 项目原件未修改') : '文件';
  ui.baseDigest = file.draft?.baseDigest ?? file.digest;
  ui.materialDigest = file.materialDigest;
  ui.anchorTransactions = [];
  ui.lastSavedText = anchorText(file.text || '');
  ui.dirty = Boolean(file.draft && file.draft.status !== 'saved'||file.treeRecoverySheetSnapshot||file.treeRecoveryCandidateDigest&&file.treeRecoveryCandidateDigest!==file.digest);
  if(['word','sheet','ppt'].includes(file.kind))ui.wordDirty=ui.dirty;
  $('file-path').textContent = file.relPath;
  $('subject-title').textContent = file.relPath;
  if(isReviewDocument){const origin=`${documentSource.type==='review-version'?'冻结版本':'审核候选'} · ${documentSource.workId} · ${documentSource.objectId}`;$('subject-title').textContent+=' · '+origin;$('file-path').title=origin;}
  if (isDocumentMirror) {
    $('subject-title').textContent += ' · 阅读副本';
    document.title = $('subject-title').textContent;
    if (!$('document-owner-focus')) {
      const button = document.createElement('button');button.id = 'document-owner-focus';button.type = 'button';setActionButton(button,'focus-editor',{label:'回到编辑位置',text:''});
      button.addEventListener('click', () => void invoke('workspace.control',{type:'focus-document-owner',projectId:workspaceScope.projectId,relPath:workspaceScope.relPath,documentSource}));
      $('subject-title').after(button);
    }
  }
  $('context-bar').textContent = ui.project.name + ' · ' + file.relPath;
  $('empty').hidden = true;
  $('empty').hidden = true;
  document.querySelectorAll('#file-tree button').forEach((button) => {
    button.setAttribute('aria-current', button.dataset.path === file.relPath ? 'true' : 'false');
  });
  if (file.pathUnavailable) showFailure({code:'PATH_UNAVAILABLE',message:'原路径暂不可用，已打开保留副本。可导出或保留后返回对话，不会替换目录或链接。'});
  else if (!file.diskPresent && !isReviewDocument) showFailure({ code: 'DELETED', message: '文件已删除。草稿可编辑、导出或明确重建，不会自动覆盖。' });
  else if (file.sourceChanged) showFailure({ code: 'CONFLICT', message: '磁盘内容与草稿基线不同。两边都保留着，没有覆盖。' });
  else { clearFailure(); if (!ui.dirty) setStatus('saved', '已保存'); else setStatus('dirty', '未保存'); }
  const notes = await refreshNotes();
  if (!currentOpen() || ui.file !== file) return staleOpen();
  if (file.kind === 'text') {
    const text = file.draft ? file.draft.text : file.text;
    const marks = textMarks(file, notes);
    const editorOptions = {
      parent: $('text-host'),
      relPath: file.relPath,
      text,
      readOnly: documentReadOnly(),
      marks,
      tagActions: { ...tagActions, autoEdit: id => consumeInitialTagEdit(id, 'text') },
      noteActions: noteActions(ui.project.id),
      onNavigate: navigateCode,
      onStatus: message => { $('code-status').textContent = message; },
      onChange: (view, update) => {
        if (documentReadOnly()) { if (ui.textMode !== 'edit') renderTextPreview(view.adapter.getText()); return; }
        const remote = update.transactions?.some(transaction => transaction.annotation(remoteDocumentChange));
        if (!remote) {
          authorship.changed({before:update.before??update.startState.doc.toString(),text:view.adapter.getText(),changes:update.changes});
          ui.anchorTransactions.push(update.changes);
        }
        for (const item of view.anchorItems()) {
          if (item.note) {
            const record = ui.annotations?.find(note => note.id === item.note.id);
            if(record){record.resolution={...record.resolution,anchor:item.locationStatus==='orphaned'||item.locationStatus==='unresolved'?null:{start:item.start,end:item.end,quote:item.quote},locationStatus:item.locationStatus||'exact',contentStatus:item.contentStatus||'unchanged'};record.resolution.advisory=anchorAdvisory(record.resolution,record.kind);}
          } else if (item.tag) {
            const tag = ui.threads.get(item.tag.id);
            if(tag){tag.resolution={...tag.resolution,anchor:item.locationStatus==='orphaned'||item.locationStatus==='unresolved'?null:{start:item.start,end:item.end,quote:item.quote},locationStatus:item.locationStatus||'exact',contentStatus:item.contentStatus||'unchanged'};tag.resolution.advisory=anchorAdvisory(tag.resolution,tag.anchorKind);if(tag.resolution.anchor)tag.anchor=tag.resolution.anchor;}
            if (tag?.anchorKind === 'text-selection') updateDiscussionLocation(file.relPath, tag.id, tag.resolution);
          }
        }
        clearQuickSelection(); ui.textSelectionSurface = 'text';
        renderUnlocatedTags(); if (!remote) scheduleSave(); texWorkspace.changed(); markdownWorkspace.changed();
        webWorkspace.changed();
        if (ui.textMode === 'read') renderTextPreview(view.adapter.getText());
      },
      onSelection: function onSelection(view) {
        if (ui.textMode === 'read') return;
        ui.textSelectionSurface = 'text'; ui.previewAnchor = null;
        if (searchSurface.isRevealing(view.adapter)) return;
        const selection = view.adapter?.getSelection?.() || { from: view.state.selection.main.from, to: view.state.selection.main.to };
        if ((selection.from === selection.to)) {
          ui.selectionRect = null;
          $('selection-menu').hidden = true;
          return;
        }
        const from = view.adapter?.coordsAtOffset(selection.from) ?? view.coordsAtPos(selection.from);
        const to = view.adapter?.coordsAtOffset(selection.to) ?? view.coordsAtPos(selection.to);
        if (!from || !to) {
          // A mode switch or fresh mount can select before CodeMirror measures
          // its layout; coordsAtPos then returns null and a single-shot menu
          // would silently vanish. Re-run on the next measure cycle instead.
          view.requestMeasure({ read: () => { const main = view.state.selection.main; if (!main.empty) onSelection(view); } });
          return;
        }
        showSelectionMenu({ left: Math.min(from.left, to.left), right: Math.max(from.right, to.right), top: Math.min(from.top, to.top), bottom: Math.max(from.bottom, to.bottom) });
      },
      onPasteImage: async ({ view, bytes, name = '' }) => {
        if (documentReadOnly()) return;
        const projectId = ui.project.id, relPath = ui.file.relPath;
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
          reader.onerror = () => reject(reader.error || Error('读取剪贴板图片失败。'));
          reader.readAsDataURL(new Blob([bytes]));
        });
        const result = await invoke('document.image.put', { projectId, relPath, bytes: base64 });
        if(!result.ok)throw Object.assign(Error(result.error?.message||'图片未保存，正文未插入引用。'),{code:result.error?.code});
        // The reference is inserted only after the host stored the bytes.
        const alt = (name || '粘贴图片').replace(/[[\]]/g, '');
        const ref = `![${alt}](${result.value.relRef})`;
        const position = view.state.selection.main.to;
        const atLineStart = position === 0 || view.state.doc.sliceString(position - 1, position) === '\n';
        view.dispatch({ changes: { from: position, insert: (atLineStart ? '' : '\n\n') + ref + '\n' }, selection: { anchor: position + (atLineStart ? 0 : 2) + ref.length } });
        return result.value;
      },
    };
    ui.editor = languageIdForPath(file.relPath)
      ? mountMonaco({ ...editorOptions, projectId: ui.project.id, documentSource, projectionActions: { ...tagActions }, noteActions: noteActions(ui.project.id) })
      : mountText(editorOptions);
    if(languageIdForPath(file.relPath))ui.editorScrollDispose=ui.editor.adapter.onScroll(()=>{
      clearQuickSelection();
      window.dispatchEvent(new Event('nozeli-editor-scroll'));
    });
    ui.editor.setTags?.(textTagMarks(activeTags()));
    $('code-jump').hidden = !languageIdForPath(file.relPath);
    $('text-mode-toggle').hidden = isCodePath(file.relPath) || isWebEntry(file.relPath) || /\.tex$/i.test(file.relPath);
    // Markdown opens as a rendered reading surface; editing remains an explicit choice.
    markdownWorkspace.restore(view?.fileView?.markdownPreview);
    setTextMode(!isCodePath(file.relPath) && view?.fileView?.textMode ? view.fileView.textMode : /\.(?:md|markdown)$/i.test(file.relPath) ? 'read' : 'edit');
    webWorkspace.opened(view?.fileView?.webMode);
    authorship.opened(file);
    const selection=view?.fileView?.selection;if(selection&&(!isReviewDocument||view.fileView.materialDigest===file.materialDigest)){const length=ui.editor.adapter.getText().length;ui.editor.adapter.setSelection(Math.min(selection.anchor??selection.from,length),Math.min(selection.head??selection.to,length));}
    ui.compositionDispose = ui.editor.adapter.onComposition({
      start: () => { texWorkspace.composing(); markdownWorkspace.composing(); ui.composing = true; window.clearTimeout(ui.timer); },
      end: () => {
        ui.composing = false; texWorkspace.changed(); markdownWorkspace.changed();
        if(isReviewDocument)ui.editor?.adapter.setReadOnly(documentReadOnly());
        webWorkspace.changed();
        const pending = ui.pendingDocumentEvents.splice(0);
        if (pending.length) void enqueue(async () => { for (const event of pending) await applyDocumentEvent(event); });
        if (ui.editor && ui.editor.adapter.getText() !== ui.lastSavedText) scheduleSave();
      },
    });
    const adapter = ui.editor.adapter;
    let layoutSerial = 0;
    const fitEditor = () => {
      if (ui.editor?.adapter !== adapter) return 0;
      const scroll = $('reader-scroll');
      const height = scroll ? Math.floor((ui.textMode === 'split' || webWorkspace.snapshot() === 'split' ? $('text-host') : scroll).getBoundingClientRect().height) : 0;
      if (height <= 0) return 0;
      adapter.setViewportHeight(height);
      return height;
    };
    const scheduleEditorLayout = () => {
      const serial = ++layoutSerial;
      if (ui.editorLayoutFrame) cancelAnimationFrame(ui.editorLayoutFrame);
      ui.editorLayoutFrame = requestAnimationFrame(() => {
        ui.editorLayoutFrame = 0;
        if (serial !== layoutSerial || ui.editor?.adapter !== adapter) return;
        fitEditor();
        // Conversation/composer changes can settle one frame after the reader.
        // Re-measure once more so Monaco never keeps a stale viewport height.
        requestAnimationFrame(() => {
          if (serial !== layoutSerial || ui.editor?.adapter !== adapter) return;
          fitEditor();
          annotationNavigation.layoutChanged();
        });
      });
    };
    ui.editorLayoutSchedule = scheduleEditorLayout;
    fitEditor();
    scheduleEditorLayout();
    if (typeof ResizeObserver === 'function') {
      ui.editorResizeObserver = new ResizeObserver(scheduleEditorLayout);
      ui.editorResizeObserver.observe($('reader-scroll'));
    }
    if (ui.textMode !== 'read') restoreReading(adapter, view, ui.materialDigest, !ui.dirty && !file.sourceChanged);
    $('note-label').textContent = '给选中文字添加备注';
    if(!isReviewDocument)void texWorkspace.enter();
    else if(/\.html?$/i.test(file.relPath))$('code-status').textContent=documentReadOnly()?(documentSource.type==='review-version'?'冻结审核版本':'只读审校内容')+' · 网页预览为只读离线快照，不读取、不保存项目源文件；批注与版本比较可用。':(file.review?.draftRevision>0?'人工审核稿':'Worker 冻结候选')+' · 网页预览基于当前编辑缓冲（含未保存修改），不保存文件、不读取项目源文件；原生编辑与批注可用。';
    else if(/\.tex$/i.test(file.relPath))$('code-status').textContent='冻结审核文档 · 原生编辑、批注与版本比较可用；项目编译和网页预览不适用。';
  } else if(file.kind==='ppt'){
    $('reader').classList.add('document-word');$('text-mode-toggle').hidden=true;$('note-form').hidden=true;
    setStatus('loading','正在打开 PPTX');
    try{
      const payload={projectId:ui.project.id,relPath:file.relPath,digest:file.digest};
      const draft=isReviewDocument?null:await invoke('ppt.draft',{...payload,...(pptChoice??{})});if(draft&&!draft.ok)throw Error(draft.error.message);
      const recovered=draft?.value;
      if(recovered?.sourceChanged&&recovered.sourceBytes){
        file.bytes=recovered.sourceBytes;file.digest=recovered.sourceDigest;file.materialDigest=recovered.sourceDigest;file.sourceChanged=true;ui.baseDigest=file.digest;ui.materialDigest=file.materialDigest;payload.digest=file.digest;
        ui.conflict={code:'CONFLICT',message:'原 PPTX 已变化；正在显示旧版本保留草稿，原件未修改'};
      }
      ui.word=await mountPpt({parent:$('word-host'),bytes:file.bytes,name:file.relPath.split('/').at(-1),draft:recovered?.model,readOnly:documentReadOnly()||isReviewDocument,
        onContextMenu:closer=>documentMenu.externalOpen('ppt',closer),onContextClose:()=>documentMenu.externalClosed('ppt'),onSelectionStart:()=>documentMenu.resumeSelection(),
        // Right-click inside an existing selection keeps it (hit-test in the
        // frame at contextmenu, before any menu mutation, against the frozen
        // selection rect/content and slide identity); outside it a fresh slide
        // point freezes the same way as the document menu. Chrome keeps the
        // native object menu untouched. Explain exists only as a row bound to
        // an actual selection plus frontdesk readiness.
        onPointItems:({clientX,clientY})=>{
          if(isDocumentMirror||!ui.project||ui.file!==file||ui.file.sourceChanged||!ui.materialDigest)return null;
          const identity={projectId:ui.project.id,relPath:file.relPath};
          const selection=ui.word?.selectionAt?.(clientX,clientY)||null;
          if(selection){
            const frozen={...selection,...identity};
            const explainReady=!$('selection-explain').disabled;
            return [
              {id:'note-here',label:'备注选区',run:()=>actOnPptSelection('note',frozen)},
              {id:'discuss-here',label:'讨论选区',run:()=>actOnPptSelection('discuss',frozen)},
              {id:'explain-selection',label:'解释选区',enabled:explainReady,hint:explainReady?'将选区材料发送给前台解释':(getUiHint($('selection-explain'))||'解释暂不可用，前台尚未就绪'),run:()=>actOnPptSelection('explain',frozen)},
            ];
          }
          const captured=ui.word?.pointAt?.(clientX,clientY);
          if(!captured)return null;
          const target=rememberRelocationPoint({...captured,anchorKind:'ppt-point',kind:'ppt',rect:{left:clientX-4,right:clientX+4,top:clientY-4,bottom:clientY+4},label:`第 ${captured.page} 张幻灯片位置`,digest:ui.materialDigest,...identity});
          return [
            {id:'note-here',label:'在此备注',run:()=>actOnPoint(target,'note')},
            {id:'discuss-here',label:'在此讨论',run:()=>actOnPoint(target,'discuss')},
            {id:'explain-selection',label:'解释选区',enabled:false,hint:'需先选中文字或区域',run:()=>{}},
          ];
        },
        noteActions:noteActions(ui.project.id),tagActions:{...tagActions,autoEdit:id=>consumeInitialTagEdit(id,'ppt')},
        onRegionMode:enabled=>$('word-region').setAttribute('aria-pressed',String(enabled)),
        onSelection:selected=>{if(ui.file!==file)return;ui.wordSelection=selected;if(!selected){$('selection-menu').hidden=true;return;}if(!$('note-form').hidden)return;showSelectionMenu(selected.rect);},
        onChange:()=>{ui.wordDirty=true;ui.dirty=true;ui.wordRevision=(ui.wordRevision||0)+1;setStatus('dirty','PPTX 草稿未保存');clearTimeout(ui.timer);ui.timer=setTimeout(()=>flushCurrent(),1200);},
        onExport:async bytes=>{const saved=await flushNow();if(!saved.ok)throw Error(saved.error.message);const result=await invoke('ppt.export',{...payload,bytes});if(!result.ok)throw Error(result.error.message);workspace.toast(result.value.cancelled?'已取消导出':'PPTX 副本已导出');}
      });$('word-region').hidden=documentReadOnly()||isReviewDocument;setUiHint($('word-region'),'拖动框选文档区域');if(!documentReadOnly()&&!isReviewDocument){ui.wordDirty=true;await flushNow();if(file.sourceChanged)ui.word.setNotes([]);else renderWordNotes();}setStatus(file.sourceChanged?'conflict':'saved',file.sourceChanged?'PPTX 原件已变化 · 旧版本草稿已恢复':documentReadOnly()||isReviewDocument?'PPTX · 只读冻结正文':recovered?.model?'PPTX · 已恢复草稿':'PPTX · 本地编辑');showPptRecovery(file,recovered);
    }catch(error){$('unsupported').hidden=false;$('unsupported').textContent=error.message;setStatus('error','PPTX 未能打开');}
  } else if (['word','sheet'].includes(file.kind)) {
    $('reader').classList.add('document-word');
    $('text-mode-toggle').hidden = true;
    $('note-form').hidden = true;
    const label = file.kind === 'word' ? 'Word' : '电子表格';
    setStatus('loading', '正在打开 ' + label);
    try {
      ui.word = await (file.kind === 'word' ? mountWord : mountSheet)({ parent: $('word-host'), bytes: file.bytes, recoverySheets:file.treeRecoverySheetSnapshot, name: file.relPath.split('/').at(-1), readOnly:documentReadOnly()||isReviewDocument,
        noteActions: noteActions(ui.project.id),
        tagActions: {...tagActions,autoEdit:id=>consumeInitialTagEdit(id,'word')},
        onZoom:state=>{$('word-zoom-reset').textContent=Math.round(state.value)+'%';$('word-zoom-out').disabled=state.value<=25;$('word-zoom-in').disabled=state.value>=200;$('word-fit').setAttribute('aria-pressed',String(state.mode==='fit-width'));},
        onRegionMode:enabled=>$('word-region').setAttribute('aria-pressed',String(enabled)),
        onSelection: selected=>{
          if(ui.file!==file)return;
          ui.wordSelection=selected;
          if(!selected){$('selection-menu').hidden=true;return;}
          if(!$('note-form').hidden)return;
          showSelectionMenu(selected.rect);
        },
        onSave: () => flushCurrent(),
        onContextMenu:()=>documentMenu.externalOpen(file.kind,()=>ui.word?.closeContextMenu?.()),
        onContextClose:()=>documentMenu.externalClosed(file.kind),
        onContextCommand:command=>{if(ui.file!==file)return;if(command==='authorship-toggle')return authorship.toggle();if(command==='authorship-history')return authorship.history();},
        onSelectionStart:()=>documentMenu.resumeSelection(),
        onChange: update => {
          if (ui.file!==file||isDocumentMirror) return;
          if(file.kind==='word'&&ui.word&&update?.before!==update?.text){
            let changes;
            try{
              if(!update.batches?.length||update.batches[0].before!==update.before||update.batches.at(-1).text!==update.text)throw Error('No matching Word transaction');
              changes=ChangeSet.empty(update.before.length);
              for(const batch of update.batches)changes=changes.compose(ChangeSet.of(batch.edits,batch.before.length));
              changes=textChangeSet(update.before,update.text,changes.toJSON());
            }catch{changes=textChangeSet(update.before,update.text);}
            if(ui.wordChanges)ui.wordChanges=ui.wordChanges.length===file.authorshipText.length&&ui.wordChanges.newLength===changes.length?ui.wordChanges.compose(changes):null;
            authorship.changed({...update,changes});
          }
          ui.wordDirty = true; ui.dirty = true; ui.wordRevision = (ui.wordRevision || 0) + 1;
          window.clearTimeout(ui.timer);
          if(file.sourceReadOnly){
            if(!ui.conflict)showFailure({code:'READONLY',message:'原文件已设为只读。未保存编辑仍在表格中。'});
            setStatus('readonly','原文件只读 · 未保存编辑已保留在窗口');return;
          }
          setStatus('dirty', label + ' 未保存');ui.timer = window.setTimeout(() => flushCurrent(), 1200);
        },
        onError: error => setStatus('error', error.message),
      });
      if(file.kind==='word'&&!isReviewDocument&&!file.draft&&!ui.file.sourceChanged&&ui.word.getText()===file.authorshipText){ui.wordDirty=false;ui.dirty=false;}
      if(file.kind==='sheet')ui.word.setReadOnly(documentReadOnly()||isReviewDocument);
      if(file.kind==='word'&&!isReviewDocument){
        ui.wordChanges=ChangeSet.empty(file.authorshipText.length);
        authorship.opened({...file,text:file.authorshipText});
        if(ui.word.getText()!==file.authorshipText){ui.wordChanges=null;workspace.toast('Word 引擎正文与记录位置不一致，修改者标记暂不显示。');}
      }
      $('word-zoom').hidden=file.kind!=='word';$('word-region').hidden=file.kind!=='word';
      setStatus(file.sourceReadOnly?'readonly':'saved', file.sourceReadOnly ? '原文件只读' : label + (documentReadOnly()||isReviewDocument ? ' · 冻结正文只读' : ' · 本地编辑'));
      renderWordNotes();
    } catch (error) { $('unsupported').hidden = false; $('unsupported').textContent = error.message; setStatus('error', label + ' 未能打开'); }
  } else if (file.kind === 'pdf') {
    setStatus('loading','正在打开 PDF');
    $('text-mode-toggle').hidden = true;
    $('text-preview').hidden = true;
    $('pdf-toolbar').hidden = false;
    $('note-form').hidden = true;
    $('note-label').textContent = '给当前页添加备注（页级）';
    try {
      ui.pdf = await mountPdf({
        parent: $('pdf-host'),
        bytes: file.bytes,
        page: view?.pdfPage || 1,
        noteActions: noteActions(ui.project.id),
        tagActions: { ...tagActions, autoEdit: id => consumeInitialTagEdit(id, 'pdf') },
        onSelection: selection => {
          if (selection?.error) { setStatus('error', selection.error); return; }
          if (!selection) { ui.pdfSelection = null; ui.selectionRect = null; $('selection-menu').hidden = true; return; }
          if (selection.kind === 'pdf-region') $('pdf-region').setAttribute('aria-pressed', 'false');
          ui.pdfSelection = selection;
          ui.selectionRect = selection.viewportRect || null;
          $('note-label').textContent = selection.kind === 'pdf-region' ? '给框选区域添加备注' : '给所选 PDF 文字添加备注';
          if (selection?.viewportRect) showSelectionMenu(selection.viewportRect);
        },
        onPage: (page, count) => {
          $('pdf-page').value = String(page);
          $('pdf-count').textContent = String(count);
          $('pdf-prev').disabled = page <= 1;
          $('pdf-next').disabled = page >= count;
          if (ui.pdfSelection && ui.pdfSelection.anchor.page !== page) { ui.pdfSelection = null; $('selection-menu').hidden = true; }
          writeView({ pdfPage: page });
        },
      });
      ui.pdf.setNotes(visibleNotes(file, notes));
    } catch (error) {
      $('unsupported').hidden = false;
      $('unsupported').textContent = `${error?.message || error}\n${error?.stack || ''}`;
      setStatus('error', 'PDF 未能打开');
      return;
    }
    setStatus('saved', '只读 PDF');
  } else if(file.kind==='image'){
    setStatus('loading','正在打开图片');
    $('text-mode-toggle').hidden=true;$('reader').classList.add('document-image');imageToolbar.hidden=false;
    try {
      ui.pdf=await mountImage({parent:$('image-host'),bytes:file.bytes,info:file.image,noteActions:noteActions(ui.project.id),tagActions:{...tagActions,autoEdit:id=>consumeInitialTagEdit(id,'image')},
        onZoom:state=>{$('image-size').textContent=`${state.width} × ${state.height}`;const percent=state.scale*100;$('image-zoom-value').textContent=`${percent<1?Number(percent.toPrecision(2)):Math.round(percent)}%`;$('image-zoom-value').title=`原图 ${state.width} × ${state.height}`;$('image-out').disabled=state.scale<=state.minScale;$('image-in').disabled=state.scale>=state.maxScale;$('image-fit').setAttribute('aria-pressed',String(state.mode==='fit'));$('image-actual').setAttribute('aria-pressed',String(state.mode==='manual'&&state.scale===1));},
        onRegion:enabled=>$('image-region').setAttribute('aria-pressed',String(enabled)),
        onPan:enabled=>$('image-pan').setAttribute('aria-pressed',String(enabled)),
        onSelection:selection=>{if(selection?.error)return workspace.toast(selection.error);ui.pdfSelection=selection;ui.selectionRect=selection?.viewportRect||null;if(!selection)$('selection-menu').hidden=true;else showSelectionMenu(selection.viewportRect);},
      });ui.pdf.setNotes(visibleNotes(file,notes));setStatus('saved','图片 · 只读静态预览');
    }catch(error){imageToolbar.hidden=true;$('unsupported').hidden=false;$('unsupported').textContent=error.message;setStatus('error','图片无法打开');}
  } else if(file.kind==='legacy-word'){
    const box=$('unsupported');box.hidden=false;box.textContent='旧版 DOC 需要导入。正文导入仅保留文字和段落，不保留图片、表格结构及原排版；原件不会修改。若实际内容已是 DOCX，则完整复制。';
    const button=document.createElement('button');button.id='import-doc';button.textContent='导入为 DOCX 副本并打开';
    button.addEventListener('click',()=>enqueue(async()=>{button.disabled=true;try{const result=await invoke('word.import',{projectId:ui.project.id,relPath:file.relPath,digest:file.digest});if(!result.ok){workspace.toast(result.error.message);return;}await renderTree();await openFileNow(result.value.relPath);workspace.toast(result.value.mode==='body-only'?'已打开正文导入副本；原排版和图片未导入。':'已打开 DOCX 副本，原件保持不变。');}finally{button.disabled=false;}}));box.append(document.createElement('br'),button);setStatus('idle','DOC · 导入副本');
  } else {
    $('unsupported').hidden = false;
    $('unsupported').textContent = isReviewDocument?(({'frozen-size':'冻结文件超出内联读取大小限制。','frozen-binary':'此冻结材料不是可编辑文本。'}[file.unsupportedReason]||file.unsupportedReason||'冻结材料不可内联读取。')+' 原报告与冻结材料仍保留；不会读取或修改同名项目源文件。'):(file.unsupportedReason || '此格式未迁移。');
    setStatus('idle', isReviewDocument?'冻结材料 · 无法内联读取':'未迁移');
  }
  projectTags();
  applyPendingNote(file);
  if(view?.fileView?.zoom)await ui.pdf?.restoreView?.(file.kind==='image'?{...view.fileView.zoom,scrollTop:Number.isFinite(view.scrollTop)?view.scrollTop:view.fileView.zoom.scrollTop}:view.fileView.zoom);
  if (!ui.editor || ui.textMode === 'read') {
    const top = ui.editor ? view?.fileView?.markdownPreview?.scrollTop ?? view?.scrollTop : view?.scrollTop;
    $('reader-scroll').scrollTop = Number.isFinite(top) ? top : 0;
  }
  renderFileTabs();
  if (isDocumentMirror && pendingMirrorBuffer) applyMirrorBuffer(pendingMirrorBuffer);
  if (!isDocumentMirror) scheduleDocumentPublish();
  await writeView();
}

const fileTreeStates = new Map();
function fileTreeState() {
  const id = ui.project?.id;
  if (!fileTreeStates.has(id)) fileTreeStates.set(id, { closed: new Set(), searchClosed: new Set(), hidden: new Set(), showHidden:false, loaded: false });
  return fileTreeStates.get(id);
}
async function persistTree() {
  if (!ui.project) return;
  const result = await invoke('tree.view', { projectId: ui.project.id, closed: [...fileTreeState().closed] });
  if (!result.ok) workspace.toast('目录状态未保存：' + result.error.message);
}
const fileLabels = mountFileLabels({ invoke, projectId: () => ui.project?.id, refresh: () => enqueue(renderTree), toast: message => workspace.toast(message) });
const treeActions = mountFileTreeActions({
  invoke, projectId: () => ui.project?.id, toast: message => workspace.toast(message),
  openExternal:ctx=>enqueue(async()=>{if(ctx.projectId!==ui.project?.id)return {ok:false,error:{message:'项目已切换'}};const saved=await flushNow();if(!saved.ok)return saved;return invoke('tree.path',{projectId:ctx.projectId,relPath:ctx.relPath,action:'openExternal'});}),
  open: openFile, refresh: () => enqueue(renderTree),
  openAt:(path,target)=>fileNavigator.openAt(path,target), quickOpen:()=>fileNavigator.search(), selection:()=>fileNavigator.selection(),
  targets:()=>{const layout=workspaceGroups?.snapshot();return layout?.projectId===ui.project?.id&&layout?layoutGroups(layout).map((group,index)=>({id:group.id,label:`分区 ${index+1}`})):[];},
  visibility:()=>fileTreeState(),
  changeVisibility:(action,ctx)=>enqueue(async()=>{
    if(ctx.projectId!==ui.project?.id)return;
    const state=fileTreeState(),hidden=new Set(state.hidden);
    if(action==='hide')for(const path of ctx.paths||[ctx.relPath])hidden.add(path);
    if(action==='unhide')for(const path of ctx.paths||[ctx.relPath])hidden.delete(path);
    const result=await invoke('tree.view',{projectId:ctx.projectId,hidden:[...hidden],showHidden:action==='toggleHidden'?!state.showHidden:state.showHidden});
    if(!result.ok)throw Error(result.error.message);
    if(ctx.projectId!==ui.project?.id)return;
    state.hidden=new Set(result.value.hidden);state.showHidden=result.value.showHidden;
    if(action==='toggleHidden'&&state.showHidden){$('file-filter').value='';state.searchClosed.clear();}
    await renderTree();
    workspace.toast(action==='hide'?'已在 Nozeli 文件栏隐藏；真实文件与已打开内容保持不变。':action==='unhide'?'已恢复显示。':state.showHidden?'正在显示已隐藏项；右键“显示”可恢复。':'已隐藏检查视图中的隐藏项。');
  }),
  label: ctx => fileLabels.edit(ctx),
  collapse: parent => fileNavigator.collapse(parent),
  perform: request => enqueue(async () => {
    if (request.projectId !== ui.project?.id) return {ok:false,error:{message:'项目已切换。'}};
    rememberCurrentNote();
    await texWorkspace.persist();
    const saved = await flushNow(); if (!saved.ok) return saved;
    const viewed = await writeView(); if (!viewed.ok) return viewed;
    const result = await invoke('tree.mutate', request); if (!result.ok) return result;
    const {from, relPath, removed} = result.value;
    const affected = rel => rel && ((from && (rel === from || rel.startsWith(from + '/'))) || (removed && (rel === removed || rel.startsWith(removed + '/'))));
    openFilesState.paths=openFilesState.paths.flatMap(p=>affected(p)?from?[relPath+p.slice(from.length)]:[]:[p]);
    renderFileTabs();
    if (affected(beside.file?.relPath)) closeBeside();
    const current = ui.file?.relPath;
    if (from) {
      workspace.remapFiles(from, relPath);
      for (const tag of ui.threads.values()) if (affected(tag.relPath)) {
        tag.relPath = relPath + tag.relPath.slice(from.length);
        if (tag.material?.relPath) tag.material.relPath = tag.relPath;
      }
      const state = fileTreeState();
      for (const key of ['closed','searchClosed']) state[key] = new Set([...state[key]].map(p => affected(p) ? relPath + p.slice(from.length) : p));
    }
    if (['createFile','createFolder','paste','import'].includes(request.action)) {
      const state = fileTreeState(), paths = request.action === 'import' ? result.value.files || [] : [relPath];
      for (const imported of paths) {
        const parts = imported.split('/'); parts.pop();
        while (parts.length) { const dir = parts.join('/'); state.closed.delete(dir); state.searchClosed.delete(dir); parts.pop(); }
      }
    }
    if (affected(current)) {
      await destroySurface(); ui.file = null; ui.dirty = false;
      if (from) { $('note-form').hidden = true; await openFileNow(relPath + current.slice(from.length)); }
      else {
        renderEmptyState();
        $('file-path').textContent = '选择文件开始阅读';
        $('close-subject').hidden = true; setStatus('idle', '未打开');
      }
    }
    await persistTree();
    await renderTree();
    if(['createFile','createFolder','paste','import'].includes(request.action)){
      const paths=request.action==='import'?result.value.files||[]:[relPath];
      for(const path of paths)if(path)await fileNavigator.locate(path);
    }
    if (['createFile','createFolder','paste'].includes(request.action)) document.querySelector(`#file-tree button[data-path="${CSS.escape(relPath)}"]`)?.scrollIntoView({block:'nearest'});
    if (request.action === 'createFile') await openFileNow(relPath);
    await writeView();
    return result;
  }, true),
});
async function renderTree() {
  const project=ui.project;if(!project)return;
  const id = project.id, state = fileTreeState();
  // Navigation state (tree persistence, labels, rendering) belongs to the project
  // navigation shell only; content surfaces keep link/availability data they need.
  const navigation = workspaceScope.role === 'shell';
  if (navigation && !state.loaded) {
    const result = await invoke('tree.view', { projectId: id });
    if (project !== ui.project) return;
    if (result.ok) { state.closed = new Set(result.value.closed);state.hidden=new Set(result.value.hidden||[]);state.showHidden=result.value.showHidden===true; state.loaded = true; }
    else workspace.toast(result.error.message);
  }
  if (navigation) await fileLabels.load(id);
  if(project!==ui.project)return;
  if (navigation) await fileNavigator.render();
  const tree = $('file-tree');
  // Link resolution is independent of lazy/hidden tree presentation.
  const links=await invoke('project.list',{projectId:id});
  if(project!==ui.project)return;
  if(links.ok)ui.filePaths=new Set(links.value.entries.filter(entry=>entry.kind!=='dir').map(entry=>entry.relPath));
  await refreshOpenFileAvailability(project);
  if(project!==ui.project)return;
  window.dispatchEvent(new CustomEvent('nozeli-project-files-refreshed',{detail:{projectId:id}}));
  // Search is host-backed; directory expansion is managed by the navigator.
  if (navigation) {
    treeActions.paint();
    for(const node of tree.querySelectorAll('button'))node.setAttribute('aria-current',String(node.dataset.path===ui.file?.relPath));
  }
}
const fileNavigator = mountFileNavigator({invoke, projectId:()=>ui.project?.id, open:relPath=>openFile(relPath), revealHit:hit=>invoke('project.search.reveal',{projectId:ui.project?.id,hit}), toast:message=>workspace.toast(message), workspaceGroups:()=>workspaceGroups, visibility:fileTreeState, onRendered:()=>{for(const b of document.querySelectorAll('#file-tree button[data-path]:not(.dir)'))fileLabels.decorate(b);treeActions.paint();}});
mountProjectFileRefresh({subscribe:fn=>window.nozeli.subscribe('agent',fn),getProject:()=>ui.project,
  refresh:project=>enqueue(async()=>{if(ui.project===project)await renderTree();}),onError:error=>workspace.toast('目录刷新失败：'+error.message)});
window.addEventListener('nozeli-report-exported',event=>{const project=ui.project;if(project?.id===event.detail?.projectId)void enqueue(async()=>{if(ui.project===project)await renderTree();}).catch(showFailure);});

const projectMenu = mountContextMenu({id:'project-context-menu',label:'项目操作',onError:message=>workspace.toast(message)});
function openProjectMenu(event,button) {
  event.preventDefault();
  const project=button._project, activeId=ui.project?.id, nativeMaintenance=window.nozeli.platform!=='win32';
  const navigation=[
    {id:'close',label:'关闭项目',hint:'保留项目与本机恢复内容'},
    {id:'remove',label:'从 Nozeli 移除项目',hint:'保留磁盘文件、草稿及工作记录'},
  ];
  const access=[
    {id:'retry',label:'重试原位置',hint:'只核验一次，不自动重连助手'},
    {id:'force-recover',label:'保留状态并强制恢复访问…',enabled:nativeMaintenance,hint:nativeMaintenance?'保留当前元数据与旧实例，不合并或重放任务':'Windows 尚未提供全事务原写入者排除证明；请保留恢复记录并核查原位置'},
  ];
  projectMenu.open([
    ...(project.available?navigation:access),{separator:true},...(project.available?access:navigation),{separator:true},
    {id:'clean-local',label:'清理本机项目数据…',hint:'不删除原文件，保留恢复区'},
    {id:'reset-project',label:'永久清除状态并重新打开…',enabled:nativeMaintenance,hint:nativeMaintenance?'删除全部关联 Nozeli 状态和恢复副本；保留实际文件与 Git':'Windows 原生状态重置尚不可用；不会删除 UNKNOWN 或恢复内容'},
    {separator:true},{id:'delete-project',label:'删除磁盘项目…',hint:'整个目录移到回收站，需再次确认'},
  ],{x:event.clientX,y:event.clientY,focus:button,run:async action=>{
    if(!button.isConnected || button._project.id!==project.id || ui.project?.id!==activeId || projectSwitches.pending()){
      return workspace.toast('项目已变化，请重新打开菜单。');
    }
    if(action==='retry'){
      const result=await invoke('project.retry',{projectId:project.id});
      if(!result.ok)return workspace.toast(result.error.message);
      await renderRecent();
    }else if(action==='close'){
      const result=await invoke('workspace.closeProject',{projectId:project.id,operationId:crypto.randomUUID()});
      if(!result.ok)return workspace.toast(result.error.message);
      await clearProjectPage(project.id);
    }else if(action==='remove')await removeProjectEntry(project.id);
    else await manageProjectStorage(project,action);
  }});
}
async function clearProjectPage(projectId) {
  if (ui.project?.id !== projectId) return;
  window.clearTimeout(ui.timer); window.clearTimeout(ui.maxTimer);
  window.dispatchEvent(new CustomEvent('nozeli-project-transition',{detail:{active:true}}));
  projectReady = false;
  ui.project = null; workspaceScope.projectId = null; ui.file = null; ui.sourceMissing = false;
  workspaceGroups?.clear();
  openFilesState = {paths:[],active:null,dirty:false,collapsed:false};
  closeBeside(); await destroySurface(); workspace.restore({});
  window.__composerMaterials?.setProject(null);
  await fileNavigator.render();
  $('project-name').textContent = 'Nozeli'; $('project-name').title = '';
  document.querySelector('[data-project-demo-badge]')?.remove();
  $('file-tree').replaceChildren(); $('file-path').textContent = '打开项目开始阅读';
  $('context-bar').textContent = '未打开项目'; $('composer').disabled = true;
  $('app').inert = false; $('documents').inert = false;
  document.title = 'Nozeli'; renderEmptyState(); refreshConversationLauncher(); drawingLauncher.refresh();
  window.dispatchEvent(new Event('nozeli-project-change'));
  window.dispatchEvent(new CustomEvent('nozeli-project-transition',{detail:{active:false}}));
  setStatus('idle','未打开项目'); await renderRecent();
}
async function removeProjectEntry(projectId) {
  const result = await invoke('project.remove', {projectId,operationId:crypto.randomUUID()});
  if (!result.ok) return workspace.toast(result.error.message);
  await clearProjectPage(projectId); await renderRecent();
}
async function manageProjectStorage(project,action){
  const reset=action==='reset-project',force=action==='force-recover';
  const preview=await invoke('project.lifecycle.preview',{projectId:project.id,action});if(!preview.ok)return workspace.toast(preview.error.message);
  const value=preview.value,dialog=document.createElement('dialog'),title=document.createElement('h2'),detail=document.createElement('pre'),cancel=document.createElement('button'),accept=document.createElement('button'),error=document.createElement('p');
  dialog.id='project-lifecycle-dialog';error.setAttribute('role','alert');
  title.textContent=force?'保留旧状态并强制恢复访问？':reset?'永久清除 Nozeli 项目状态并重新打开？':action==='delete-project'?'将整个项目移到回收站？':'重置本机项目视图？';
  const kinds={added:'新增文件','added-directory':'新增目录',modified:'已修改',missing:'已移除',link:'符号链接',special:'特殊文件',uninspected:'未完整核验'};
  const changes=value.demoChanges??[];
  detail.textContent=reset?[
    '项目：'+project.name,'目录：'+value.root,
    '保留：项目实际文件、Git、全局账号、API 源和模型设置。',
    '永久删除：该目录关联的当前及历史 Nozeli 项目状态，包括批注、讨论、原生会话、任务、草稿、记忆、版本、布局、本机执行状态和以前的重置归档。',
    '未保存编辑、未发送意见及尚未采纳的候选内容不会写入原文件；其 Nozeli 恢复副本也将删除。需要保留的内容请先导出或保存，再执行本操作。',
    '程序先停止并核验所有关联项目的任务、终端和写入者；明确丢弃的草稿/视图不再要求保存。停稳、存储关闭或所有权不明时拒绝清除，不强删锁。',
    '清除完成后在同一目录创建并打开全新的项目身份，不保留可恢复的旧项目副本、不继承会话、不重放任务。此操作不可撤销。',
    ...((value.relatedProjectIds||[]).length?['清除的项目身份：'+value.relatedProjectIds.join('、')]:[]),
    ...(value.removeDirectories||[]).map(directory=>'Nozeli 数据目录：'+directory),
  ].join('\n'):['项目：'+project.name,'原目录：'+value.root,...value.removeDirectories.map(p=>'目录：'+p),...value.removeFiles.map(p=>'文件：'+p),...(value.removeRecords??[]).map(key=>'视图记录：'+key),...changes.map(change=>(kinds[change.kind]||change.kind)+'：'+change.path),'将先停止该项目运行并关闭视图；保留恢复区、账号配置。',action==='delete-project'?'包含目录内原文件、批注、草稿与.nozeli；未保存内容先沿正常关闭协议保留。不会退回永久删除。':'仅重置列出的视图记录；先保留完整快照，不删除原文件、原生会话、执行关联或命名布局。'].join('\n');
  if(force)detail.textContent=['项目：'+project.name,'目录：'+value.root,'将当前 Nozeli 元数据及旧本机实例保留后，建立可打开的新登记。此操作恢复访问，不证明旧身份已恢复；不合并历史、草稿或任务，不自动重放。','保留：项目文件、Git、全局账号及旧草稿／会话。','保留位置：'+value.forceRecovery.backupDirectory,'若目录实体变化或写入者无法停稳，仍会拒绝；不会强删锁或强杀未知进程。'].join('\n');
  detail.style.whiteSpace='pre-wrap';detail.style.maxHeight='40vh';detail.style.overflow='auto';
  let consent=null,executing=false;
  cancel.textContent='取消';accept.textContent=force?'保留状态并恢复访问':reset?'永久清除并重新打开':action==='delete-project'?'移到回收站':'重置本机视图';dialog.append(title,detail,error);
  if(force){
    const label=document.createElement('label');consent=document.createElement('input');consent.type='checkbox';consent.id='project-force-recovery-consent';label.append(consent,'我理解这会建立新访问登记，旧草稿／历史保留但不自动合并或重放；确认强制恢复访问。');dialog.append(label);accept.disabled=true;consent.onchange=()=>{accept.disabled=!consent.checked;};
  }else if(reset){
    const label=document.createElement('label');consent=document.createElement('input');consent.type='checkbox';consent.id='project-reset-consent';
    label.append(consent,'我已导出需要保留的内容，确认永久删除上述全部 Nozeli 项目状态和恢复副本；保留实际文件、用户 Git 及全局账号配置。');dialog.append(label);accept.disabled=true;
    consent.onchange=()=>{accept.disabled=!consent.checked;};
  }else if(action==='delete-project'&&Array.isArray(value.demoChanges)){
    const label=document.createElement('label');consent=document.createElement('input');consent.type='checkbox';consent.id='demo-delete-consent';
    label.append(consent,'我已核对整个演示目录，包括上述变更、未发送草稿与批注，仍要移到回收站。');dialog.append(label);accept.disabled=true;
    consent.onchange=()=>{accept.disabled=!consent.checked;};
  }
  dialog.append(cancel,accept);document.body.append(dialog);
  cancel.onclick=()=>{dialog.close();dialog.remove();};
  accept.onclick=async event=>{
    if(consent&&(!event.isTrusted||!consent.checked)){error.textContent='请亲自核对操作范围并勾选确认；脚本不能代为授权。';return;}
    executing=true;accept.disabled=cancel.disabled=true;
    try{
      const result=await invoke('project.lifecycle.execute',{token:value.token,allowDemoChanges:Boolean(!reset&&!force&&consent?.checked),...(reset?{confirmPermanentDelete:consent?.checked===true}:{}),...(force?{confirmForceRecovery:consent?.checked===true}:{})});
      if(!result.ok){error.textContent=result.error.message+'；请关闭此窗口，核对后重新操作。';return;}
      if(reset){
        for(const id of new Set([project.id,...(value.relatedProjectIds||[])])){
          $('settings-dialog').discardProject?.(id);
          $('local-resource-store')?.discardProject?.(id);
        }
      }
      dialog.close();dialog.remove();
      await clearProjectPage(project.id);await renderRecent();
      if(force||reset){
        const loaded=await activateProject(result.value.newProjectId);
        if(loaded.ok)workspace.toast(force?'已恢复项目访问；旧状态已保留，不自动合并或重放。':'已永久清除旧 Nozeli 项目状态，并作为全新项目打开；实际文件、Git 和全局账号配置保留。');
      }
    }catch(failure){error.textContent=failure.message;}
    finally{executing=false;cancel.disabled=false;}
  };
  dialog.addEventListener('cancel',event=>{if(executing)event.preventDefault();else dialog.remove();});dialog.showModal();cancel.focus();
}
  const projectAttention=workspaceScope.role==='shell'?mountProjectAttention({document,window,invoke,subscribe:window.nozeli.subscribe,currentProject:()=>ui.project?.id}):null;
let recentSequence=0;
async function renderRecent() {
  const sequence=++recentSequence;
  const result = await invoke('project.recent');
  const host = $('recent');
  if (sequence!==recentSequence) return;
  workspaceGroups?.setRecentProjects(result.ok ? result.value.projects : [], activateProject);
  if (!result.ok) return;
  const existing=new Map([...host.querySelectorAll('[data-project-id]')].map(button=>[button.dataset.projectId,button]));
  const projects = [...result.value.projects].sort((a, b) => String(a.openedAt ?? '').localeCompare(String(b.openedAt ?? '')) || a.id.localeCompare(b.id));
  const segmenter = new Intl.Segmenter(undefined,{granularity:'grapheme'});
  const glyphs = text => [...segmenter.segment(text)].map(part=>part.segment);
  const labels = new Map(), usedLabels = new Set();
  for (const project of [...projects].sort((a,b)=>a.id.localeCompare(b.id))) {
    const words = (project.name || '').normalize('NFC').match(/[\p{L}\p{N}\p{M}]+/gu) || ['?'];
    const letters = glyphs(words[0]);
    const base = (letters[0] + (words.length>1 ? glyphs(words.at(-1))[0] : letters[1] || '')).toLocaleUpperCase();
    let label=base, suffix=1;
    while(usedLabels.has(label)) label=letters[0].toLocaleUpperCase()+suffix++;
    labels.set(project.id,label); usedLabels.add(label);
  }
  for (const [index,project] of projects.entries()) {
    let button=existing.get(project.id);
    if(!button){
      button=document.createElement('button');
      button.type='button';button.dataset.projectId=project.id;
      if(projectAttention)projectAttention.decorate(button);
      else {const initial=document.createElement('span');initial.dataset.projectInitial='';button.append(initial);}
      button.addEventListener('contextmenu', event => openProjectMenu(event,button));
      button.addEventListener('click',()=>{const project=button._project;if(project.available&&!projectSwitches.pending()&&projectAttention?.reveal(project.id,button))return;return activateProject(project.id);});
    }
    button._project=project;
    button.dataset.projectLabel=labels.get(project.id);
    // Uppercasing can expand graphemes (ß → SS); collision suffixes can also exceed two glyphs.
    button.style.setProperty('--project-label-size',Math.min(11,30/glyphs(button.dataset.projectLabel).length)+'px');
    button.dataset.projectTitle=project.available?project.name:window.nozeli.platform==='win32'?`${project.name}（点击核查原位置；原恢复记录保留，未知所有权不会强制解锁）`:`${project.name}（点击核查；右键可保留状态并强制恢复访问）`;
    button.setAttribute('aria-disabled','false');
    button.setAttribute('aria-current',String(project.id===ui.project?.id));
    if(host.children[index]!==button)host.insertBefore(button,host.children[index]||null);
    existing.delete(project.id);
  }
  for(const button of existing.values()){
    const focused=button===document.activeElement;
    const neighbor=button.nextElementSibling||button.previousElementSibling;
    button.remove();
    if(focused)(neighbor?.isConnected?neighbor:$('pick-project')).focus({preventScroll:true});
  }
  projectAttention?.sync(projects);
  renderProjectPending();
}

  async function activateProjectNow(projectId,{isCurrent=()=>true}={}) {
    if (isSurface && projectId !== workspaceScope.projectId) throw new Error('工作面绑定原项目，不能切换项目');
    if(projectComposing()){const error={code:'COMPOSING',message:'输入法组合尚未结束，未切换项目。'};workspace.toast(error.message);return {ok:false,error};}
    const drawingSaved=await workspaceSnapshot.flush();if(!drawingSaved.ok){workspace.toast(drawingSaved.error?.message||'涂鸦尚未保存，未切换项目。');return drawingSaved;}
    if(ui.project?.id!==projectId){const drawingClosed=await workspaceSnapshot.close();if(!drawingClosed.ok){workspace.toast(drawingClosed.error?.message||'涂鸦尚未保存，未切换项目。');return drawingClosed;}}
    frozenChangeReader.restore({focus:false});
    rememberCurrentNote();
    const flushed = await retainWorkspace();
    if (!flushed.ok) {
      workspace.toast(flushed.error?.message||'当前工作区尚未保留，未切换项目。');
      if (flushed.error?.code === 'COMPOSING') setStatus('dirty', flushed.error.message);
      return flushed;
    }
    const leaving = await writeView();
    if (!leaving.ok && leaving.error?.code !== 'VIEW_UNREADABLE') return leaving;
    if(!isCurrent())return {ok:false,error:{code:'PROJECT_SWITCH_SUPERSEDED',message:'项目切换已被新的选择取代。'}};
    if(!isSurface)await invoke('lsp.stop').catch(() => {});
    window.dispatchEvent(new CustomEvent('nozeli-project-transition',{detail:{active:true}}));
    let opened,state;
    try{
      opened=await invoke('project.open',{projectId});
      if(!opened.ok)throw Error(opened.error.message);
      if(workspaceScope.role==='shell'&&opened.value.project.id!==projectId)projectId=opened.value.project.id;
      // Content/detached windows already own this immutable project scope.
      // Shell destination state is staged by the native binding transaction;
      // reading it here under the source scope would violate scope isolation.
      if(workspaceScope.role!=='shell'){
        state=await invoke('state.read',{projectId});
        if(!state.ok)throw Object.assign(new Error(state.error?.message||'项目视图未能读取'),{code:state.error?.code||'VIEW_UNREADABLE'});
      }
      if(!isCurrent()){
        window.dispatchEvent(new CustomEvent('nozeli-project-transition',{detail:{active:false}}));
        return {ok:false,error:{code:'PROJECT_SWITCH_SUPERSEDED',message:'项目切换已被新的选择取代。'}};
      }
      if(!isSurface){
        const receipt=await workspaceGroups.bindProject(projectId);
        if(workspaceScope.role==='shell')state={ok:true,value:receipt.projectState};
      }
    }catch(error){
      // Keep the existing binding on failure; do not reopen an unavailable root.
      window.dispatchEvent(new CustomEvent('nozeli-project-transition',{detail:{active:false}}));
      const message='项目切换未完成，原项目保留：'+error.message;
      workspace.toast(message);setStatus('error',message);return {ok:false,error:{code:error.code||'PROJECT_SWITCH_FAILED',message}};
    }
  // No await between the host binding receipt and replacing source-owned input.
  // A host flush must never label the previous project's draft as the target.
  projectReady = false;
  closeBeside();await destroySurface();
  ui.project = opened.value.project;workspaceScope.projectId=projectId;
  ui.file=null;ui.dirty=false;ui.sourceMissing=false;
  ui.baseDigest=null;ui.materialDigest=null;ui.lastSavedText=null;
  ui.anchorTransactions=[];applyPendingNote(null);clearFailure();
  ui.viewBlocked = false;
  ui.projectSettings = { focusMode: state.value.state?.projectSettings?.focusMode === true };
  openFilesState={paths:[...(state.value.state?.workspace?.openFiles||[])],collapsed:state.value.state?.workspace?.openFilesCollapsed===true,active:null,dirty:false};
  workspace.restore(isSurface ? (workspaceScope.viewState?.workspace || (isReviewDocument?{}:{...state.value.state?.workspace,draft:isConversation?state.value.state?.workspace?.draft:''})) : state.value.state?.workspace, isSurface?{focusMode:false}:ui.projectSettings);
  workspace.inheritSettings({...state.value.state?.workspace,confirmationSkips:state.value.state?.workspace?.confirmationSkips||{}});
  if(isSurface){const shared=workspace.snapshot();workspaceScope.settingsKey=JSON.stringify([{fontSize:shared.fontSize,conversationFontSize:shared.conversationFontSize,readingWidth:shared.readingWidth},ui.projectSettings]);}
  window.__composerMaterials?.setProject(projectId);
  if(!isConversation)window.__composerMaterials?.restore(isSurface?workspaceScope.viewState?.composerMaterials:state.value.state?.composerMaterials);
  showRetained(isReviewDocument?workspaceScope.viewState?.workspace:state.value.state?.workspace);
  window.dispatchEvent(new Event('nozeli-project-change'));
  document.querySelector('[data-project-demo-badge]')?.remove();
  if(ui.project.demo||ui.project.source==='demo-fixture'){const badge=document.createElement('span');badge.dataset.demoBadge='true';badge.dataset.projectDemoBadge='true';badge.textContent='演示 · 离线';$('project-name').after(badge);}
  drawingLauncher.refresh();refreshConversationLauncher();
  $('project-name').textContent = ui.project.name;
  $('project-name').title = ui.project.root || ui.project.name;
  document.title = isSurface ? (workspaceScope.relPath || (isConversation?'对话':'工作区')) : ui.project.name+' — Nozeli';
  $('file-path').textContent = '选择文件开始阅读';renderEmptyState();
  $('context-bar').textContent = ui.project.name + ' · 项目对话';
  $('composer').disabled = false;$('file-filter').value = '';
  window.dispatchEvent(new CustomEvent('nozeli-project-transition',{detail:{active:false}}));
  // Cold content needs its positive native viewport before the next switch
  // can wait for that owner's ready/flush receipt. Do not leave this to a
  // timer that a replacement transition can suppress while transitioning.
  if(!isSurface)await workspaceGroups.flushBounds();
  await guidedDemo?.bindProject(projectId);
  if(!isSurface){await renderTree();await renderRecent();}
  await refreshOpenFileAvailability(ui.project);renderFileTabs();
  if (isSurface && workspaceScope.relPath) {
    // Keep the outcome for restoreLast: a view whose file is gone must not read as a project that never loaded.
    const opened = await openFileNow(workspaceScope.relPath, workspaceScope.viewState || (isReviewDocument?{}:state.value.files?.[workspaceScope.relPath]));
    restoredDocumentOpen = opened?.ok === false ? { relPath: workspaceScope.relPath, error: opened.error } : null;
  } else renderEmptyState();
  const agentLoading=window.__agentProject?.(ui.project.id,{input:isConversation?{projectId:ui.project.id,frame:workspaceScope.viewState||{}}:undefined});
  if(workspaceScope.role==='shell'){
    // Agent configuration/connection is not part of the file-workspace receipt.
    void agentLoading;
    const activated=await invoke('workspace.activated',{projectId});
    if(!activated.ok)return activated;
  }else await agentLoading;
  projectReady = true;
  return {ok:true,projectId};
}

async function pickProject() {
  if(pickingProject||projectSwitches.pending())return;
  const intent=++navigationIntent;
  pickingProject=true;renderProjectPending();
  try{
    const picked=await invoke('project.pick',{});
    if(intent!==navigationIntent){await renderRecent();return;}
    if(!picked.ok){setStatus('error',picked.error.message);return;}
    if(!picked.value.canceled)await activateProject(picked.value.project.id);
  }finally{pickingProject=false;renderProjectPending();}
}

$('pick-project').addEventListener('click', pickProject);
if (workspaceScope.role === 'shell') {
  mountAutoUpdate({root:$('settings-update'),invoke,subscribe:window.nozeli.subscribe});
  // Local recovery lives inside the settings dialog: no persistent toolbar
  // button; the nav entry carries a count badge while records are retained.
  const recoveryNav=document.querySelector('[data-settings-section="settings-recovery"]'),recoverySection=$('settings-recovery'),recoveryList=$('settings-recovery-list'),recoveryCount=$('settings-recovery-count');
  let recoveryGeneration=0,recoveryCursor=null,recoveryLoading=false,recoveryLoaded=0,recoveryRefresh=false,recoveryDetail=null,recoveryDetailToken=0;
  let recoveryDetailFlight=null,recoveryDetailPending=null;
  const binding=entry=>({projectId:entry.project.id,id:entry.id,revision:entry.revision,version:entry.version});
  const addButton=(parent,label,run)=>{const button=document.createElement('button');button.type='button';button.textContent=label;button.onclick=async()=>{button.disabled=true;try{await run();}catch(error){workspace.toast(error.message);}finally{button.disabled=false;}};parent.append(button);return button;};
  const checked=async(op,payload)=>{const result=await invoke(op,payload);if(!result.ok)throw Error(result.error.message);return result.value;};
  const showText=(parent,text)=>{
    const pre=document.createElement('pre'),controls=document.createElement('nav');pre.style.cssText='max-height:40vh;overflow:auto;white-space:pre-wrap';let offset=0,history=[];
    const paint=()=>{let end=Math.min(text.length,offset+16384);if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;pre.textContent=text.slice(offset,end);controls.replaceChildren();if(history.length)addButton(controls,'上一段预览',()=>{offset=history.pop();paint();});if(end<text.length)addButton(controls,'下一段预览',()=>{history.push(offset);offset=end;paint();});};
    parent.replaceChildren(pre,controls);paint();
  };
  const readDetails=async(entry,parent,generation,token)=>{
    if(generation!==recoveryGeneration||token!==recoveryDetailToken)return;
    const got=await checked('workspace.recovery.detail',binding(entry));
    if(generation!==recoveryGeneration||token!==recoveryDetailToken||!parent.isConnected)return;
    const value=got.value,body=document.createElement('div'),actions=document.createElement('div');parent.replaceChildren(body,actions);
    if(typeof value?.candidate?.text==='string')showText(body,value.candidate.text);
    else {const technical=document.createElement('details'),summary=document.createElement('summary'),raw=document.createElement('pre');summary.textContent='技术详情';raw.textContent=JSON.stringify({kind:value?.kind,status:value?.status,relPath:value?.relPath,sourceDigest:value?.sourceDigest,retainedAt:value?.retainedAt,byteLength:got.byteLength,hasModel:!!value?.candidate?.model,sourceRead:value?.candidate?.sourceRead===true,...(entry.id.startsWith('tree-operation:')?{phase:value?.phase,operationId:value?.operationId,destination:value?.destination,effect:value?.effect,error:value?.error,automaticReplay:false}:{})},null,2);technical.append(summary,raw);body.append(technical);}
    if(value?.candidate?.sheetRecoveryPath){const location=document.createElement('p');location.textContent='原文件未修改。完整表格编辑快照已保留：'+value.candidate.sheetRecoveryPath;body.append(location);}
    if(value?.candidate?.bytes)addButton(actions,'导出文档副本',()=>download((value.relPath||'recovery-document').split('/').pop(),decodeRecoveryBytes(value.candidate.bytes),'application/octet-stream'));
    if(value?.candidate?.sheetSnapshot)addButton(actions,'导出完整表格编辑快照',()=>download((value.relPath||'recovery-sheet').split('/').pop()+'.recovery.json',decodeRecoveryBytes(value.candidate.sheetSnapshot),'application/json'));
    if(value?.candidate?.sheetObject)addButton(actions,'导出 XLSX 副本',()=>checked('workspace.recovery.export',{...binding(entry),reference:'object'}));
    if(typeof value?.candidate?.text==='string')addButton(actions,'导出文本副本',()=>download((value.relPath||'recovery.txt').split('/').pop(),value.candidate.text,'text/plain;charset=utf-8'));
    const reports=value?.collections?.managed_receipts?.map(row=>({id:row.id,report:row.value?.report,reference:'receipt'}))??[];
    if(value?.report)reports.push({id:value.receiptId,report:value.report,reference:'report'});
    for(const receipt of reports){
      if(!receipt.report?.digest)continue;
      const payload={...binding(entry),reference:receipt.reference,receiptId:receipt.id};
      addButton(actions,'查看并导出保留报告',async()=>{const result=await checked('workspace.recovery.object',payload);if(token!==recoveryDetailToken||generation!==recoveryGeneration)return;const bytes=decodeRecoveryBytes(result.bytes);showText(body,new TextDecoder().decode(bytes));download('retained-'+(receipt.id||'report')+(receipt.report.format==='html-static'?'.html':'.md'),bytes,'application/octet-stream');});
      addButton(actions,'完整导出保留报告',()=>checked('workspace.recovery.export',payload));
    }
    const messages=value?.collections?.managed_messages?.map(row=>row.value).filter(message=>typeof message.text==='string')??[];
    if(messages.length)addButton(actions,'查看保留对话',()=>showText(body,messages.map(message=>`${message.speaker||message.target||'消息'}\n${message.text}`).join('\n\n')));
    if(value?.kind==='object'&&value.digest)addButton(actions,'导出保留对象',()=>checked('workspace.recovery.export',{...binding(entry),reference:'object'}));
  };
  const showDetails=(entry,parent)=>{
    if(recoveryDetail)recoveryDetail.replaceChildren();recoveryDetail=parent;parent.textContent='读取所选记录…';
    recoveryDetailPending={entry,parent,generation:recoveryGeneration,token:++recoveryDetailToken};
    if(!recoveryDetailFlight)recoveryDetailFlight=(async()=>{while(recoveryDetailPending){const item=recoveryDetailPending;recoveryDetailPending=null;try{await readDetails(item.entry,item.parent,item.generation,item.token);}catch(error){if(item.token===recoveryDetailToken){item.parent.textContent='未读取正文：'+error.message+'；原始记录保留，可完整导出。';workspace.toast(error.message);}}}})().finally(()=>{recoveryDetailFlight=null;if(recoveryDetailPending){const item=recoveryDetailPending;recoveryDetailPending=null;return showDetails(item.entry,item.parent);}});
    return recoveryDetailFlight;
  };
  const recordKinds=new Map(Object.entries({business:'项目记录',object:'成果对象',publication:'发布记录',record:'恢复记录','local-view-backup':'布局备份',workspace:'工作区',draft:'草稿',file:'文件'}));
  const recordStates=new Map(Object.entries({prepared:'已准备',pending:'待处理',committed:'已提交',reconciled:'已核对',discarded:'已放弃',complete:'已完成',interrupted:'处理中断',retained:'仅本机保留'}));
  const renderRecovery=async({reset=true}={})=>{
    if(recoveryLoading){if(reset){recoveryRefresh=true;recoveryGeneration++;}return;}
    recoveryLoading=true;const generation=++recoveryGeneration;
    recoveryDetailToken++;recoveryDetailPending=null;recoveryDetail?.replaceChildren();recoveryDetail=null;
    if(reset){recoveryCursor=null;recoveryLoaded=0;recoveryList.replaceChildren();}
    try{
      const result=await checked('workspace.recovery.list',{cursor:recoveryCursor});if(generation!==recoveryGeneration)return;
      recoveryCursor=result.nextCursor;recoveryLoaded+=result.entries.length;recoveryCount.textContent=String(recoveryLoaded)+(recoveryCursor?'…':'');recoveryCount.hidden=!recoveryLoaded;
      recoveryNav.title=recoveryLoaded?`已读取 ${recoveryLoaded} 条本机记录${recoveryCursor?'，还有更多':''}`:'查看及导出本机恢复记录';
      if(!recoveryLoaded&&!recoveryCursor){recoveryList.textContent='没有本机恢复记录。';return;}
      for(const entry of result.entries){
        const value=entry.value??{},section=document.createElement('section'),heading=document.createElement('h3'),preview=document.createElement('p'),detailBody=document.createElement('div');
        section.dataset.recoveryId=entry.id;
        section.dataset.recoveryProjectId=entry.project.id;
        const lifecycle=value.recoveryKind==='lifecycle';
        const operation=value.recoveryKind==='tree-operation';
        const name=lifecycle?'项目操作':value.relPath||recordKinds.get(value.kind)||'恢复记录';
        heading.textContent=`${entry.project.name||entry.project.id}${entry.project.removed?'（已移除）':''} · ${name}${value.relPathTruncated?'（路径预览）':''}`;
        const state=lifecycle?'需核查项目是否已停止':operation?'文件操作尚待核对，已保留现场；核对前暂停继续修改文件树，可查看详情和导出记录。':value.needsCheck?'原始记录保留，状态或格式需核查':recordStates.get(value.status)||'仅本机保留';
        const date=new Date(value.retainedAt??value.createdAt??NaN);
        preview.textContent=Number.isFinite(date.getTime())?`${state} · ${date.toLocaleString()}`:state;
        section.append(heading,preview,detailBody);
        if(value.recoveryKind==='lifecycle')addButton(section,'核查停稳状态',async()=>{const result=await checked('project.lifecycle.reconcile',{projectId:entry.project.id,operationId:value.operationId});showText(detailBody,JSON.stringify(result,null,2));});
        else{
          addButton(section,'查看完整详情',()=>showDetails(entry,detailBody));
          addButton(section,'导出完整恢复记录',()=>checked('workspace.recovery.export',binding(entry)));
          if(value.recoveryKind==='tree-operation'&&(value.clipboardImport===true||value.clipboardImport===1||value.crossTransfer===true||value.crossTransfer===1||value.sameProject===true||value.sameProject===1)){
            addButton(section,value.crossTransfer?'核对跨项目操作…':value.sameProject?'核对项目内操作…':'核对复制结果…',async()=>{
              const generation=recoveryGeneration,plan=await checked('workspace.recovery.tree.preview',binding(entry));
              if(generation!==recoveryGeneration||!$('settings-dialog').open)return;
              showText(detailBody,plan.message+(plan.stageRetained?' 暂存数据将继续保留。':''));
              addButton(detailBody,'确认保留并结束所选记录',async()=>{
                if(generation!==recoveryGeneration||!$('settings-dialog').open)return;
                if(!window.confirm(plan.message+' 文件、批注和草稿不会被此操作删除。是否确认？'))return;
                const result=await checked('workspace.recovery.tree.settle',{token:plan.token,confirmed:true});
                if(result.settled){workspace.toast('所选文件操作记录已结束，文件与暂存数据保留。');await renderRecovery();}
              });
            });
          }
          if(entry.id.startsWith('managed:')&&!value.needsCheck){
            const requestKey=crypto.randomUUID();
            addButton(section,'核对并恢复到项目…',async()=>{if(!window.confirm('先保留输入并停止该项目执行，再核对并恢复成果；不会重跑模型。是否继续？'))return;const result=await checked('workspace.recovery.settle',{projectId:entry.project.id,pendingId:entry.id,requestKey,confirmed:true});if(result.accepted)await renderRecovery();else showText(detailBody,JSON.stringify(result,null,2));});
          }
        }
        recoveryList.append(section);
      }
      if(recoveryCursor){const more=addButton(recoveryList,'加载更多',async()=>{more.remove();await renderRecovery({reset:false});});}
    }catch(error){
      if(generation===recoveryGeneration){
        const notice=document.createElement('p');notice.setAttribute('role','alert');
        notice.textContent='恢复记录读取失败：'+error.message;
        if(reset){recoveryCount.hidden=true;recoveryNav.title='恢复记录读取失败';}
        addButton(notice,'重新读取',()=>renderRecovery());recoveryList.append(notice);
      }
    }
    finally{recoveryLoading=false;if(recoveryRefresh){recoveryRefresh=false;if($('settings-dialog').open&&!recoverySection.hidden)void renderRecovery();}}
  };
  recoverySection.addEventListener('settings-selected',()=>void renderRecovery());
  $('settings-dialog').addEventListener('close',()=>{recoveryGeneration++;recoveryDetailToken++;recoveryDetailPending=null;recoveryDetail?.replaceChildren();recoveryDetail=null;recoveryRefresh=false;});
} else { for(const section of ['settings-recovery','settings-update']){document.querySelector('[data-settings-section="'+section+'"]')?.setAttribute('hidden','');$(section)?.setAttribute('hidden','');} }
window.__nozeliUpdateState=async()=>{
  const queued=actions;await queued;
  const admin=adminAgent?.getState();
  const note=!$('note-form')?.hidden&&$('note-input')?.value?.length;
  const pendingSettings=$('settings-dialog').dirtySection?.()||$('local-resource-store')?.dirtyProject?.();
  const dirtyReason=pendingSettings?'settings':projectComposing()||managedReviewComposing()?'composition':
    admin?.dirty?'admin':note?'note':$('composer')?.value?.length||composerMaterials?.hasUnsent()?'composer':
    ui.dirty||ui.wordDirty||textSaves.pending()?'editor':regionDrawing.active()?'drawing':projectSwitches.pending()?'switching':'';
  const blockReason=ui.conflict||ui.file?.sourceChanged?'conflict':ui.sourceMissing?'missing':
    ui.viewBlocked||ui.documentHolds.size?'holding':admin?.blocked?'admin':
    [...document.querySelectorAll('dialog[open],[aria-modal="true"]')].some(node=>node.getClientRects().length>0)?'modal':'';
  // A conflicting original must be resolved before suggesting a save.
  const reasonCode=blockReason==='modal'?dirtyReason||blockReason:blockReason||dirtyReason;
  return {ready:window.__nozeliReady===true,dirty:Boolean(dirtyReason),blocked:Boolean(blockReason),reasonCode};
};
$('pdf-prev').addEventListener('click', () => enqueue(async () => { await ui.pdf?.go((ui.pdf.current() || 1) - 1); }));
$('pdf-next').addEventListener('click', () => enqueue(async () => { await ui.pdf?.go((ui.pdf.current() || 1) + 1); }));
$('pdf-page').addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  $('pdf-page').blur(); // Commit through the same change path as clicking away.
});
$('pdf-page').addEventListener('change', () => {
  const reader = ui.pdf, value = $('pdf-page').value.trim(), page = value ? Number(value) : NaN;
  enqueue(async () => {
    if (!reader || reader !== ui.pdf) return;
    const current = await reader.go(page);
    if (reader === ui.pdf) $('pdf-page').value = String(current);
  });
});
  $('note-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const project = ui.project, file = ui.file;
    const note = $('note-input').value;
    const selected = ui.editor?.adapter.getSelection();
    const selection = selected ? { from: selected.from, to: selected.to, empty: selected.from === selected.to } : null;
    const selectedText = ui.editor?.adapter.getText();
    const selectedPage = ui.pdf?.current() || 1;
    const pdfSelection = ui.pdfSelection ? structuredClone(ui.pdfSelection) : null;
    enqueue(async () => {
    if (project !== ui.project || file !== ui.file) return;
    if (!ui.project || !ui.file) return;
    if (ui.file.kind === 'text') {
      const flushed = await flushNow();
      if (!flushed.ok) return;
    }
    if (!ui.materialDigest) return;
    if (ui.file.sourceChanged) { setStatus('error', '来源已变化，未把旧备注改绑到当前内容。'); return; }
    const frozen = sameNoteTarget(ui.frozenNote) ? ui.frozenNote : null;
    let anchor;
    let kind;
    if (ui.file.kind === 'text') {
      if (ui.editor && selectedText !== ui.editor.adapter.getText()) {
        setStatus('error', '选段在等待保存时已变化，请重新选择后保存备注。');
        return;
      }
      if (!(frozen?.anchor && ['text-selection','text-point'].includes(frozen.kind))) { setStatus('error', '先选中一段文字或在文档位置右键。'); return; }
      kind = frozen.kind;
      anchor = frozen.anchor;
    } else if (['word','ppt'].includes(ui.file.kind)) {
      if(ui.dirty || !frozen?.anchor || !['word-selection','word-region','ppt-selection','ppt-region','ppt-point'].includes(frozen.kind)){setStatus('error','内容已变化，请重新定位后添加备注。');return;}
      kind=frozen.kind;anchor=frozen.anchor;
    } else if (ui.file.kind === 'image') {
      const selection=frozen?.anchor&&['image-region','image-point'].includes(frozen.kind)?frozen:pdfSelection;if(!selection?.anchor)return;kind=selection.kind;anchor=selection.anchor;
    } else if (ui.file.kind === 'pdf') {
      if (frozen?.anchor && ['pdf-page', 'pdf-point', 'pdf-selection', 'pdf-region'].includes(frozen.kind)) {
        kind = frozen.kind;
        anchor = frozen.anchor;
      } else if (pdfSelection?.anchor) {
        kind = pdfSelection.kind || 'pdf-page';
        anchor = pdfSelection.anchor;
      } else { setStatus('error', '先选定页面或选区。'); return; }
    } else return;
    const result = await invoke('annotation.add', {
      projectId: ui.project.id,
      relPath: ui.file.relPath,
      materialDigest: ui.materialDigest,
      kind,
      anchor,
      note,
      regionImage:frozen?.regionImage,drawing:frozen?.drawing,sourceDraftDigest:frozen?.sourceDraftDigest,annotatedImage:frozen?.drawing?await compositeDrawing(frozen.regionImage.dataUrl,frozen.drawing):undefined,displayLocation:frozen?.displayLocation,
    });
    if (!result.ok) {
      setStatus('error', result.error.message);
      return;
    }
    const submitted = { projectId: ui.project.id, relPath: ui.file.relPath, materialDigest: ui.materialDigest, kind, anchor, text: note };
    if ($('note-input').value === note) {
      $('note-input').value = '';
      workspace.rememberNote({ ...submitted, text: '' });
      if (ui.frozenNote && ui.frozenNote.materialDigest === submitted.materialDigest && JSON.stringify(ui.frozenNote.anchor) === JSON.stringify(submitted.anchor)) ui.frozenNote = null;
      const form = $('note-form');
      form.hidden = true;
      form.classList.remove('anchored');
      form.style.removeProperty('left');
      form.style.removeProperty('top');
    } else rememberCurrentNote();
    $('selection-menu').hidden = true;
    ui.pdfSelection = null;
    await refreshNotes();
    }, true);
  });
  $('note-input').addEventListener('input', () => rememberCurrentNote());
$('recover-sheet-close').addEventListener('click',()=>enqueue(()=>ui.file?.kind==='sheet'&&closeFileTab(ui.file.relPath),true));
$('export-sheet-draft').addEventListener('click',()=>enqueue(async()=>{
  const file=ui.file,sheet=ui.word;
  if(file?.kind!=='sheet'||!sheet)return;
  try{
    const bytes=await sheet.export();
    download(file.relPath.split('/').at(-1).replace(/\.xlsx$/i,'-恢复副本.xlsx'),bytes,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    workspace.toast('已请求导出当前表格副本；原文件未修改。');
  }catch(error){workspace.toast('无法导出 XLSX：'+error.message+'；编辑仍保留在表格中。');}
}));
// After a failed restore, "重试" runs the whole restore again; a save flush would reload nothing.
$('retry-save').addEventListener('click', () => {
  if (!restoreRetry) { if (ui.viewBlocked) retryViewRead(); else flushCurrent(); return; }
  const run = restoreRetry;
  restoreRetry = null;
  projectReady = false;
  clearFailure();
  void run();
});
async function exportCurrentTextCopy(){
  if(ui.composing)throw Error('输入法组合尚未结束，请结束输入后导出副本。');
  const file=ui.file,editor=ui.editor;if(file?.kind!=='text'||!editor)throw Error('当前文档没有可导出的文本。');
  const local=await captureTextCopy({text:editor.adapter.getText(),relPath:file.relPath,documentKey:workspaceScope.documentKey,documentSource,frozen:isReviewDocument&&(documentSource.type==='review-version'||file.readOnly===true)});
  if(ui.composing||ui.file!==file||ui.editor!==editor)throw Error('文档或输入状态已变化，未导出副本。');
  if(!documentReadOnly()){const published=await publishDocumentBuffer();if(!published?.ok)throw Error(published?.error?.message||'当前正文尚未同步至宿主，未导出副本。');}
  const result=await invoke('document.export.read',{projectId:ui.project.id,relPath:file.relPath});
  if(!result.ok)throw Error(result.error?.message||'宿主无法读取当前文档副本。');
  const snapshot=await verifiedTextCopy(local,result.value);
  downloadTextCopy(snapshot);
  workspace.toast(`已请求导出 ${snapshot.filename} · 点击时的正文副本（SHA-256 ${snapshot.digest.slice(0,12)}）；项目原件未修改。`);
}
$('export-draft').addEventListener('click', () => {void exportCurrentTextCopy().catch(error=>workspace.toast(error.message));});
$('overwrite-draft').addEventListener('click', () => enqueue(() => flushNow(true), true));

function filterTree() {
  // Only already loaded tree nodes are affected; Quick Open performs bounded host search.
  if(typeof fileNavigator!=='undefined')fileNavigator.applyClosed(fileTreeState().closed);
}
function settleNoteEdit(projectId, id, submitted, text, saved) {
  if (!submitted || ui.project?.id !== projectId) return;
  const current = workspace.editDraft(projectId, id);
  if (current === submitted && current.text === text) workspace.clearEdit(current);
  else if (current && current.baselineUpdatedAt === submitted.baselineUpdatedAt) workspace.rememberEdit({ ...current, baselineUpdatedAt: saved.updatedAt });
}
function noteActions(projectId) {
  return {
    annotationNavigation,
    filePath: () => ui.file?.relPath || '', sourceText: () => ui.editor?.adapter.getText() || '',
    draw: id => editSavedDrawing(id),
    legacyView: workspace.legacyTagView,
    draft: id => { const draft = ui.project?.id === projectId && workspace.editDraft(projectId, id); return draft ? { value: draft.text } : null; },
    onDraft: (id, text, origin) => {
      if (ui.project?.id !== projectId || !origin || origin.id !== id || ui.file?.relPath !== origin.relPath) return;
      const previous = workspace.editDraft(projectId, id);
      const draft = previous || { projectId, annotationId: id, baselineUpdatedAt: origin.updatedAt, relPath: origin.relPath, materialDigest: origin.materialDigest, kind: origin.kind, anchor: structuredClone(origin.anchor) };
      const retained = workspace.rememberEdit({ ...draft, text, updatedAt: Date.now() });
      if (!retained) workspace.toast('备注编辑草稿未持久化：已有 40 条草稿；输入仍保留在内存。请明确保存或删除此备注编辑，切换和关闭已阻止。');
      return writeView().then(result => { if (!result.ok) workspace.toast(`备注编辑草稿未持久化，输入仍保留在内存；请勿关闭并处理保存错误：${result.error?.message || '工作区无法写入'}`);return retained?result:{ok:false,error:{code:'NOTE_DRAFT_OVERFLOW',message:'备注草稿尚未持久化，请先保存或删除此备注编辑。'}}; });
    },
    open: id => ui.noteOpenStates.get(`${projectId}:${id}`) ?? true,
    onOpen: (id, open) => { ui.noteOpenStates.set(`${projectId}:${id}`, open); },
    execute: (note, text) => enqueue(async () => {
      if (ui.project?.id !== projectId || ui.file?.relPath !== note.relPath) { workspace.toast('来源已变化，未执行；备注仍保留。'); return; }
    if (note.execute?.jobId || (ui.executeSent || new Set()).has(note.id)) { setExecuteDisplay(note.id, '已提交 · 见工作与待办'); workspace.toast('这条备注已发送过执行，状态见标签与工作栏。'); return; }
      const instruction = String(text ?? note.note ?? '').trim();
      if (!instruction) { workspace.toast('备注内容为空，未执行。'); return; }
      setExecuteDisplay(note.id, '保存并发送…');
      // Reliable save first: a failed save must never dispatch.
      const editDraft = workspace.editDraft(projectId, note.id);
      if (!(await flushNow(false, true)).ok) { setExecuteDisplay(note.id, ''); workspace.toast('文档保存失败，未发送执行。'); return; }
      const savedNote = await invoke('annotation.update', { projectId, annotationId: note.id, materialDigest: editDraft?.materialDigest ?? note.materialDigest, expectedUpdatedAt: editDraft?.baselineUpdatedAt ?? note.updatedAt, note: instruction });
      if (!savedNote.ok) { setExecuteDisplay(note.id, ''); workspace.toast(`备注保存失败，未发送执行：${savedNote.error.message}`); return; }
      const saved = savedNote.value?.annotation || savedNote.annotation;
      settleNoteEdit(projectId, note.id, editDraft, text, saved);
      await writeView();
      const result = await window.__agentSelectionAction?.({ action:'task', excerpt: note.anchor?.quote || '（区域备注，材料与位置见随附冻结附件）', documentSource, relPath: note.relPath, annotationRef: { relPath: note.relPath, annotationId: note.id, documentSource }, comment: instruction, background: true });
      if(!result?.accepted){setExecuteDisplay(note.id,'提交未确认，要求已保留');return null;}
      const linked = await invoke('annotation.update', { projectId, annotationId: note.id, materialDigest: note.materialDigest, expectedUpdatedAt: saved.updatedAt, note: instruction, execute: { jobId: result.requestId } });
      if (!linked.ok) workspace.toast('执行已提交，但执行状态链接保存失败；可在工作栏查看该任务。');
      if (linked.ok) {
        const current = workspace.editDraft(projectId, note.id);
        const linkedNote = linked.value?.annotation || linked.annotation;
        if (current && linkedNote && current.baselineUpdatedAt === saved.updatedAt) {
          workspace.rememberEdit({ ...current, baselineUpdatedAt: linkedNote.updatedAt });
          await writeView();
        }
      }
      (ui.executeLinks ||= new Map()).set(note.id, { jobId: result.requestId, projectId });
      setExecuteDisplay(note.id, '已接收 · 排队中');
      await refreshNotes();
      return result;
    }, true),
    update: (note, text) => enqueue(async () => {
      if (ui.project?.id !== projectId || ui.file?.relPath !== note.relPath ) {
        workspace.toast('来源已变化，备注草稿仍保留。'); return null;
      }
      const editDraft = workspace.editDraft(projectId, note.id);
      if (!(await flushNow(false, true)).ok) return null;
      const result = await invoke('annotation.update', { projectId, annotationId: note.id, materialDigest: editDraft?.materialDigest ?? note.materialDigest, expectedUpdatedAt: editDraft?.baselineUpdatedAt ?? note.updatedAt, note: text });
      if (!result.ok) { workspace.toast(result.error.code === 'UNKNOWN_OP' ? '备注更新接口尚未接通；修改草稿仍在当前标签中。' : result.error.message); return null; }
      const saved = result.annotation || result.value?.annotation;
      if (!saved) { workspace.toast('备注更新未返回持久记录；修改草稿仍在当前标签中。'); return null; }
      settleNoteEdit(projectId, note.id, editDraft, text, saved);
      await writeView();
      await refreshNotes();
      return { ...saved, text: saved.note ?? text };
    }, true),
    remove: id => {
      const file = ui.file;
      return enqueue(async () => {
        if (documentReadOnly() || isReviewDocument || ui.project?.id !== projectId || ui.file !== file) return;
        const editDraft = workspace.editDraft(projectId, id);
        if (!(await flushNow(false, true)).ok) return;
        if (ui.project?.id !== projectId || ui.file !== file) return;
        const result = await invoke('annotation.remove', {projectId,annotationId:id});
        if (!result.ok) return workspace.toast(result.error.message);
        await disposeTagWindows(id);
        if (editDraft && workspace.editDraft(projectId, id) === editDraft) { workspace.clearEdit(editDraft); await writeView(); }
        ui.noteOpenStates.delete(`${projectId}:${id}`);
        if (ui.project?.id === projectId && ui.file === file) await refreshNotes();
      },true);
    },
  };
}
for(const [id,value] of [['word-zoom-out','out'],['word-zoom-in','in'],['word-zoom-reset','reset'],['word-fit','fit']])$(id).addEventListener('click',()=>ui.word?.zoom?.(value));
$('word-region').addEventListener('click',()=>ui.word?.region?.($('word-region').getAttribute('aria-pressed')!=='true'));
$('pdf-region').addEventListener('click', () => {
  const enabled = $('pdf-region').getAttribute('aria-pressed') !== 'true';
  $('pdf-region').setAttribute('aria-pressed',String(enabled)); ui.pdf?.region(enabled);
});
function activeTags() {
  if (!ui.project || !ui.file) return [];
  return [...ui.threads.values()].filter(tag => !tag.removed && tag.projectId === ui.project.id && tag.relPath === ui.file.relPath && tag.resolution?.anchor && tag.resolution.targetDigest === ui.materialDigest);
}
function textTagMarks(tags) {
  return tags.filter(tag => ['text-selection','text-point'].includes(tag.anchorKind)).map(tag => ({
    ...tag.resolution.anchor, tag, point:tag.anchorKind === 'text-point',
    locationStatus:tag.resolution.locationStatus, contentStatus:tag.resolution.contentStatus,
  }));
}
function renumberTags() {
  if (!ui.file || !ui.project) return;
  const conversations = [...ui.threads.values()].filter(tag => tag.projectId === ui.project.id && tag.relPath === ui.file.relPath);
  ui.noteDisplayOrdinals = tagDisplayOrdinals(ui.annotations || [], conversations);
  for (const tag of conversations) if (!tag.removed) tag.ordinal = ui.noteDisplayOrdinals.get(tag.id);
}
function updateDisplayedOrdinals() {
  for (const node of document.querySelectorAll('#text-host .note-anchor,#text-preview .note-anchor,#pdf-host .note-anchor,#image-host .note-anchor,#word-host .note-anchor')) {
    const ordinal = ui.noteDisplayOrdinals.get(node.dataset.annotation);
    if (ordinal) node.setOrdinal?.(ordinal);
  }
}
function projectTags() {
  renumberTags();
  const focused = document.activeElement;
  const editingId = focused?.classList?.contains('tag-editor') ? focused.closest('[data-annotation]')?.dataset.annotation : null;
  const selection = editingId ? [focused.selectionStart, focused.selectionEnd] : null;
  const tags = activeTags();
  ui.editor?.setTags?.(textTagMarks(tags));
  ui.pdf?.setTags?.(tags.filter(tag => ['pdf-selection','pdf-point','pdf-region','image-region','image-point'].includes(tag.anchorKind)));
  ui.word?.setTags?.(tags.filter(tag=>['word-selection','word-region','ppt-selection','ppt-region','ppt-point'].includes(tag.anchorKind)));
  if (!$('text-preview').hidden && ui.file?.kind === 'text') projectPreviewTags();
  updateDisplayedOrdinals();
  renderTagPathNotices();
  renderUnlocatedTags();
  if (editingId) {
    const editor = [...document.querySelectorAll('.local-window[data-annotation]')].find(node => node.dataset.annotation === editingId)?.querySelector('.tag-editor') || (focused?.isConnected ? focused : null);
    if (editor && !editor.hidden) { editor.focus({ preventScroll: true }); editor.setSelectionRange(...selection); }
  }
}
function consumeInitialTagEdit(id, surface) {
  if (ui.initialTagId !== id || ui.initialTagSurface !== surface) return false;
  ui.initialTagId = null; ui.initialTagSurface = null;
  return true;
}
function projectPreviewTags() {
  if(!ui.file || $('text-preview').hidden || !ui.editor || $('text-preview')._markdownSourceText!==ui.editor.adapter.getText())return;
  const seen=new Set();
  const projections=[
    ...visibleNotes(ui.file,ui.annotations||[]).filter(note=>['text-selection','text-point'].includes(note.kind)).map(note=>({note,anchor:note.anchor,point:note.kind==='text-point'})),
    ...activeTags().filter(tag=>['text-selection','text-point'].includes(tag.anchorKind)).map(tag=>({tag,anchor:tag.resolution.anchor,point:tag.anchorKind==='text-point'})),
  ].filter(p=>{const id=p.tag?.id||p.note?.id;if(!id||seen.has(id))return false;seen.add(id);return true;});
  const preview=$('text-preview');
  let layer=preview.querySelector('.markdown-annotations');
  // Projection ownership follows the mode: in split the interactive cards live
  // only on the left source editor; the preview keeps marks without mounting a
  // second editor copy (and stale read-mode cards must not survive the switch).
  if(ui.textMode!=='read'){layer?.replaceChildren();if(CSS.highlights&&typeof Highlight==='function')previewTagHighlights(projections,preview);}
  if(ui.textMode!=='read'){authorship.projectMarkdown();return;}
  if(!layer){layer=document.createElement('div');layer.className='markdown-annotations';preview.append(layer);}
  const previous=new Map(Array.from(layer.children,node=>[node.dataset.annotation,node]));
  const retained=new Set();
  const highlights={note:[],discuss:[]},base=preview.getBoundingClientRect(),positions=new Map();
  for(const projection of projections){
    const range=projection.point?markdownPointRange(preview,projection.anchor):markdownRange(preview,projection.anchor);if(!range)continue;
    if(!projection.point)highlights[projection.tag?'discuss':'note'].push(range);
    const start=range.cloneRange();start.collapse(true);
    const rect=start.getBoundingClientRect();if(!rect.height&&!rect.width)continue;
    const data=projection.tag||projection.note;
    // Layout/font changes reposition the same interactive projection. Retain
    // its input, focus, selection and any open menu until its content changes.
    const version=tagProjectionContent({...data,anchor:projection.anchor});
    let root=previous.get(data.id);
    if(root&&root._projectionVersion!==version&&projection.tag&&root.updateConversation?.(projection.tag))root._projectionVersion=version;
    if(!root||root._projectionVersion!==version){root?.remove();root=projection.tag?makeAnchorTag(projection.tag,{...tagActions,autoEdit:id=>consumeInitialTagEdit(id,'preview')}):makeNoteTag(projection.note,{...noteActions(ui.project.id),autoEdit:()=>false});root._projectionVersion=version;layer.append(root);}
    root.updateAnchor?.(projection.anchor);
    root.quoteBounds=()=>range.getBoundingClientRect();
    retained.add(data.id);
    const positionKey=Math.round(rect.left)+':'+Math.round(rect.top),slot=positions.get(positionKey)||0;positions.set(positionKey,slot+1);
    root.style.left=(rect.left-base.left+slot*20)+'px';root.style.top=(rect.top-base.top)+'px';root.relayout?.();
  }
  for(const [id,node]of previous)if(!retained.has(id))node.remove();
  if(CSS.highlights && typeof Highlight==='function')for(const [kind,ranges]of Object.entries(highlights))CSS.highlights.set('nozeli-md-'+kind,new Highlight(...ranges));
  authorship.projectMarkdown();
}
function previewTagHighlights(projections,preview){
  const highlights={note:[],discuss:[]};
  for(const projection of projections){const range=markdownRange(preview,projection.anchor);if(range)highlights[projection.tag?'discuss':'note'].push(range);}
  for(const [kind,ranges]of Object.entries(highlights))CSS.highlights.set('nozeli-md-'+kind,new Highlight(...ranges));
}
function addTag(material, { autoEdit = true, status = 'draft', text = '', persist = true } = {}) {
  const relPath = material.relPath || material.fileRelPath;
  if (!material.anchor || !ui.materialDigest) {
    workspace.toast('此选区没有可靠原文锚点，未创建标签。'); return null;
  }
  const tag = { id: crypto.randomUUID(), ordinal: 1, kind: 'discuss', drawing:material.drawing,anchorKind: material.kind, kindLabel: '对话', status, text, open: true, anchor: structuredClone(material.anchor), projectId: ui.project.id, relPath, materialDigest: ui.materialDigest, material, originAnchor: structuredClone(material.anchor), resolution: { targetDigest: ui.materialDigest, anchor: structuredClone(material.anchor), locationStatus: 'exact', contentStatus: 'unchanged' } };
  bindTagMessages(tag);
  ui.threads.set(tag.id, tag);
  if(persist)persistTag(tag);
  if (autoEdit) {
    ui.initialTagId = tag.id;
    ui.initialTagSurface = material.kind==='file'?'file':ui.file.kind === 'image' ? 'image' : ui.file.kind === 'word' ? 'word' : ui.file.kind === 'ppt' ? 'ppt' : ui.file.kind === 'pdf' ? 'pdf' : ui.textSelectionSurface === 'preview' && ui.textMode !== 'split' ? 'preview' : 'text';
  }
  projectTags();
  if(material.kind!=='file')queueMicrotask(() => { if (ui.initialTagId === tag.id) { ui.initialTagId = null; ui.initialTagSurface = null; } });
  return tag;
}
function persistTag(tag) {
  const payload = { projectId: tag.projectId, relPath: tag.relPath, tagId: tag.id, regionImage:tag.material?.imageDataUrl?{dataUrl:tag.material.imageDataUrl,captureMode:tag.material.captureMode||'image-pixels',clipped:false}:undefined,drawing:tag.material?.drawing,annotatedImage:tag.material?.annotatedImage,sourceDraftDigest:tag.material?.sourceDraftDigest, displayLocation:tag.material?.displayLocation, materialDigest: tag.materialDigest, kind: tag.anchorKind, anchor: structuredClone(tag.originAnchor || tag.material.anchor), projection: { kind: tag.kind === 'explain' ? 'explain' : 'discuss', text: tag.text || '', draftText: tag.draftText || '', open: tag.open !== false, removed: tag.removed === true, status: tag.status, requestId: tag.requestId, messageId: tag.messageId,messageIds:tag.messageIds||[], history: (tag.history || []).map(entry => ({ question: entry.question, status: entry.status, requestId: entry.requestId, messageId: entry.messageId,messageIds:entry.messageIds||[] })), execute: tag.execute || null } };
  return enqueue(async () => { const result = await invoke('tag.put', payload); if (!result.ok) workspace.toast(`标签保存失败：${result.error.message}`); else tag.information=result.value?.annotation?.information||tag.information;return result; }).then(async result=>{if(result.ok&&tag.anchorKind==='file'&&ui.project?.id===tag.projectId&&ui.file?.relPath===tag.relPath&&!(ui.annotations||[]).some(note=>note.id===tag.id))await refreshNotes();return result;});
}
const discussionDrafts = createDiscussionDrafts();
const tagTaskSubmissions = new Map();
const tagActions = {
  annotationNavigation,
  draw: id => editSavedDrawing(id),
  filePath: () => ui.file?.relPath || '', sourceText: () => ui.editor?.adapter.getText() || '',
  legacyView: workspace.legacyTagView,
  remove: async id => {
    const tag = ui.threads.get(id), file = ui.file, project = ui.project;
    if (documentReadOnly() || isReviewDocument || !tag || tag.projectId !== project?.id || tag.relPath !== file?.relPath) return;
    // Retain the card and its draft until projection removal is persisted.
    // The original request, frozen material and transcript remain untouched.
    const result = await persistTag({...tag, removed: true});
    if (!result?.ok) return;
    await disposeTagWindows(id);
    tag.removed = true;
    discussionDrafts.delete(tag.projectId,id);
    if (ui.project !== project || ui.file !== file || ui.threads.get(id) !== tag) return;
    if (ui.initialTagId === id) { ui.initialTagId = null; ui.initialTagSurface = null; }
    projectTags(); renderUnlocatedTags();
  },
  onDraft: (id, text) => {
    const tag = ui.threads.get(id);
    if (!tag || tag.projectId !== ui.project?.id) return;
    const previous = discussionDrafts.get(tag.projectId,id) || { version: 0, text: '' };
    discussionDrafts.set(tag.projectId,id, { ...previous, version: previous.version + 1, text });
    if (tag) { tag.draftText = text; if (tag.status === 'draft') tag.text = text; return persistTag(tag); }
  },
  save: async (id, text) => {
    const tag = ui.threads.get(id);
    if (!tag || tag.kind !== 'discuss') return null;
    if (!text.trim() || tag.projectId !== ui.project?.id || tag.relPath !== ui.file?.relPath ) {
      workspace.toast('选区来源已变化或问题为空；草稿仍保留。'); return null;
    }
    if (tag.status === 'pending' || tag.status === 'accepted-awaiting-reply') return null;
    if (!['draft', 'completed', 'failed'].includes(tag.status)) return null;
    const projectId = tag.projectId;
    const before = discussionDrafts.get(projectId,id) || { version: 0, text: tag.text || '' };
    if (before.pending) return before.pending;
    const submittedVersion = before.version;
    const submittedText = text;
    const requestToken = Symbol(id);
    const state = { ...before, pendingToken: requestToken };
    const request = (async () => {
      try {
        const saved=await persistTag(tag);
        if(!saved?.ok)return null;
        if (ui.project?.id !== projectId || ui.threads.get(id) !== tag) return null;
        const result = await window.__agentSelectionAction?.({ action:'discuss', ...tag.material, documentSource, annotationRef:{relPath:tag.relPath,annotationId:tag.id,documentSource}, comment: submittedText });
        if (!result?.accepted) return null;
        const current = discussionDrafts.get(projectId,id);
        if (!ownsDiscussionReceipt({projectId,currentProjectId:ui.project?.id,tag,currentTag:ui.threads.get(id),state:current,token:requestToken})) return null;
        const accepted = { requestId: result.requestId, text: submittedText, status: 'accepted-awaiting-reply' };
        const draftChanged = current.version !== submittedVersion || current.text !== submittedText;
        discussionDrafts.set(projectId,id, { ...current, pending: null, pendingToken: null, accepted });
        tag.acceptedRequestId = accepted.requestId;
        tag.acceptedText = accepted.text;
        const previousRequestId=tag.requestId,previousMessageId=tag.messageId,previousMessageIds=tag.messageIds||[];
        tag.requestId = accepted.requestId;
        tag.messageId = null;tag.messageIds=[];
        tag.history = [...(tag.history?.length ? tag.history : (previousRequestId ? [{ question: tag.text, status: 'completed', requestId: previousRequestId, messageId: previousMessageId,messageIds:previousMessageIds }] : [])), { question: submittedText, status: 'accepted-awaiting-reply', requestId: accepted.requestId }];
        if (draftChanged) { tag.status = 'draft'; tag.text = current.text; persistTag(tag); projectTags(); bindTagMessages(tag); return null; }
        tag.status = 'accepted-awaiting-reply'; tag.text = submittedText; tag.draftText = ''; persistTag(tag); projectTags(); bindTagMessages(tag);
        return { text: submittedText };
      } finally {
        const current = discussionDrafts.get(projectId,id);
        if (current?.pendingToken === requestToken) discussionDrafts.set(projectId,id, { ...current, pending: null, pendingToken: null });
      }
    })();
    state.pending = request;
    discussionDrafts.set(projectId,id, state);
    return request;
  },

  execute: async (id, text) => {
    const tag=ui.threads.get(id);
    if(!tag||tag.kind!=='discuss'||tag.projectId!==ui.project?.id||tag.relPath!==ui.file?.relPath){workspace.toast('标签来源已变化，任务要求仍保留。');return null;}
    if(tagTaskSubmissions.has(id))return tagTaskSubmissions.get(id);
    const instruction=String(text??'').trim();
    if(!instruction){workspace.toast('先写下要提交的任务要求。');return null;}
    const submittedDraft=discussionDrafts.get(tag.projectId,id);
    const request=(async()=>{
      setExecuteDisplay(id,'保存并发送…');
      const saved=await persistTag(tag);
      if(!saved?.ok){setExecuteDisplay(id,'');return null;}
      const result=await window.__agentSelectionAction?.({action:'task',...tag.material,documentSource,annotationRef:{relPath:tag.relPath,annotationId:tag.id,documentSource},comment:instruction,background:true});
      if(!result?.accepted){setExecuteDisplay(id,'提交未确认，要求已保留');return null;}
      tag.execute={jobId:result.requestId};
      (ui.executeLinks||=new Map()).set(id,{jobId:result.requestId,projectId:tag.projectId});
      await persistTag(tag);
      setExecuteDisplay(id,'已接收 · 排队中');
      const currentDraft=discussionDrafts.get(tag.projectId,id);
      return {...result,clearDraft:ui.project?.id===tag.projectId&&currentDraft?.version===submittedDraft?.version&&currentDraft?.text===String(text??'')};
    })();
    tagTaskSubmissions.set(id,request);
    try{return await request;}finally{if(tagTaskSubmissions.get(id)===request)tagTaskSubmissions.delete(id);}
  },
};
const {bind:bindTagMessages,apply:applyAgentMessages}=createTagSessionProjection({
  currentProjectId:()=>ui.project?.id,tags:()=>ui.threads.values(),persistTag,renderTags:projectTags,
});

// Execute entries reuse the managed work chain; the tag only ever displays
// status derived from the program's own work records (never model wording).
const executeLabels = { pending:'已接收 · 排队中', queued:'已接收 · 排队中', transferring:'转入后台执行…', clarify:'需补充：请在对话中补充说明', failed:'执行失败 · 可从待办恢复', interrupted:'已中断 · 重启后可恢复', running:'执行中…', paused:'已暂停 · 见待办说明', review:'待你审查结果', closing:'历史结束处理中…', ended:'已结束 · 成果处置与技术收尾见工作记录' };
function setExecuteDisplay(annotationId, label) {
  for (const node of document.querySelectorAll(`[data-annotation="${CSS.escape(annotationId)}"]`)) node.updateExecuteStatus?.(label || '');
}
function syncExecuteLinks() {
  ui.executeLinks ||= new Map();
  for (const tag of ui.threads.values()) if (tag.execute?.jobId) ui.executeLinks.set(tag.id, { jobId: tag.execute.jobId, projectId: tag.projectId });
  for (const note of ui.annotations || []) if (note.execute?.jobId) ui.executeLinks.set(note.id, { jobId: note.execute.jobId, projectId: ui.project?.id });
}
function updateExecuteStatuses(state, projectId) {
  ui.executeLinks ||= new Map();
  if (!state || projectId !== ui.project?.id || !ui.executeLinks.size) return;
  const records = managedWorkRecords(state);
  for (const [annotationId, link] of ui.executeLinks) {
    if (link.projectId !== ui.project?.id) continue;
    const record = records.find(item => item.id === 'request:' + link.jobId || (item.jobIds || []).includes(link.jobId));
    setExecuteDisplay(annotationId, record ? (executeLabels[record.status] || '已提交 · 见工作与待办') : '已提交 · 见工作与待办');
  }
}
globalThis.window?.nozeli?.subscribe?.('agent', event => { if (event?.kind === 'managed-state') updateExecuteStatuses(event.state, event.projectId); });
function selectedMaterial() {
  if (!ui.project || !ui.file || !materialVisible(ui.file)) return null;
  if(sameNoteTarget(ui.frozenNote)&&ui.frozenNote.drawing){const d=ui.frozenNote;return {excerpt:'所选区域及其中的笔迹，文件和位置见随附材料',relPath:d.relPath,kind:d.kind,anchor:structuredClone(d.anchor),imageDataUrl:d.regionImage.dataUrl,captureMode:d.regionImage.captureMode,sourceDraftDigest:d.sourceDraftDigest,drawing:d.drawing};}
  if (ui.file.kind === 'text' && ui.editor) {
    const excerpt = ui.textMode === 'read' || ui.textSelectionSurface === 'preview' ? ui.previewAnchor?.quote : (() => {
      const selection = ui.editor.adapter.getSelection();
      return (selection.from === selection.to) ? '' : ui.editor.adapter.getText().slice(selection.from, selection.to);
    })();
    return excerpt?.trim() ? { excerpt, documentSource, relPath: ui.file.relPath, materialText: ui.editor.adapter.getText(), anchor: captureLiveAnchor()?.anchor, kind: 'text-selection' } : null;
  }
  if(['word','ppt'].includes(ui.file.kind)){
    const selected=ui.wordSelection;if(!selected?.anchor)return null;
    return {excerpt:selected.anchor.quote||(selected.kind.endsWith('-region')?'所选区域，文件和位置见附件':''),relPath:ui.file.relPath,displayLocation:selected.displayLocation,anchor:structuredClone(selected.anchor),kind:selected.kind||'word-selection'};
  }
  const selection = ui.pdfSelection;
  if (!selection?.anchor) return null;
  const excerpt = selection.anchor.quote || (selection.kind.endsWith('-region') ? `图片 ${ui.file.relPath} 的所选区域（${selection.anchor.width}×${selection.anchor.height}，坐标见附件）` : '');
  return { excerpt, relPath: ui.file.relPath, anchor: structuredClone(selection.anchor), kind: selection.kind || 'pdf-selection', imageDataUrl: selection.anchor.imageDataUrl || selection.material?.imageDataUrl || '' };
}
const regionDriver=()=>ui.file?.kind==='ppt'?ui.word:ui.pdf;
const drawingDiscussionTags=new WeakMap();
const regionDrawing=mountRegionDrawing({
 getRect:d=>sameNoteTarget(d)?regionDriver()?.regionRect(d.anchor):null,
 getViewport:()=>{const frame=ui.file?.kind==='ppt'?$('ppt-frame'):null;return (frame||$('reader-scroll')).getBoundingClientRect();},
 onOwnership:value=>{regionDriver()?.drawingActive?.(value);$('selection-menu').hidden=true;},
 onError:message=>workspace.toast(message),
 onChange:drawing=>{if(!ui.frozenNote)return;ui.frozenNote={...ui.frozenNote,drawing};workspace.rememberNote(ui.frozenNote);writeView();},
 onCancel:(target,previous)=>{const {drawingEdit,...selection}=target;ui.frozenNote={...selection,drawing:previous};workspace.rememberNote(ui.frozenNote);writeView();const r=regionDriver()?.regionRect(target.anchor);if(r){if(ui.file.kind==='ppt')ui.wordSelection={kind:target.kind,anchor:target.anchor,rect:r};else ui.pdfSelection={kind:target.kind,anchor:target.anchor,viewportRect:r,material:{imageDataUrl:target.regionImage.dataUrl}};showSelectionMenu(r);}},
 onFinish:async(target,drawing,annotatedImage)=>{
  if(!sameNoteTarget(target))throw Error('涂鸦来源已变化，笔迹仍保留，请返回原文件。');
  ui.frozenNote={...target,drawing,annotatedImage};workspace.rememberNote(ui.frozenNote);const retained=await writeView();if(!retained?.ok)throw Error(retained?.error?.message||'涂鸦草稿尚未保存。');
  if(target.drawingEdit){const result=await invoke('annotation.drawing',{projectId:target.projectId,relPath:target.relPath,annotationId:target.drawingEdit.id,materialDigest:target.materialDigest,expectedUpdatedAt:target.drawingEdit.updatedAt,regionImage:target.regionImage,drawing,annotatedImage});if(!result.ok){workspace.toast(result.error.message);$('note-form').hidden=false;updateNoteSource();return;}consumeDrawingDraft();await refreshNotes();return;}
  // Drawing completion activates the position-anchored discussion directly:
  // the annotated image and exact anchor become a discuss tag whose card opens
  // at the drawn position. Sending stays explicit from the card.
  const material={relPath:target.relPath,kind:target.kind,anchor:target.anchor,imageDataUrl:target.regionImage.dataUrl,captureMode:target.regionImage.captureMode,drawing,annotatedImage,sourceDraftDigest:target.sourceDraftDigest};
  // Seed a new tag before consuming its selection draft. A cached tag keeps
  // its current input on retry, including an intentionally cleared question.
  let tag=drawingDiscussionTags.get(target);
  if(!tag){tag=addTag(material,{persist:false,text:target.text||''});if(tag)drawingDiscussionTags.set(target,tag);}
  if(!tag)throw Error('无法建立原选区讨论，涂鸦仍保留。');
  tag.material=material;tag.drawing=drawing;
  const saved=await persistTag(tag);if(!saved?.ok)throw Error(saved?.error?.message||'讨论标签尚未保存，涂鸦仍保留。');
  if(!sameNoteTarget(target))throw Error('涂鸦已保存到原文件，当前页面已变化。');
  consumeDrawingDraft();$('selection-menu').hidden=true;
 }
});
function consumeDrawingDraft(){if(!sameNoteTarget(ui.frozenNote)||!ui.frozenNote.drawing)return;workspace.rememberNote({...ui.frozenNote,text:'',drawing:null});ui.frozenNote=null;$('note-form').hidden=true;writeView();}
async function startDrawing(existing){
 const source=ui.file;if(!source||!['image','pdf','ppt'].includes(source.kind))return;
 try{
  if(!(await flushCurrent()).ok||ui.file!==source)return;
  let draft=existing;
  if(!draft){const selection=ui.file.kind==='ppt'?ui.wordSelection:ui.pdfSelection;if(!selection?.kind.endsWith('-region'))return;
   if(sameNoteTarget(ui.frozenNote)&&JSON.stringify(ui.frozenNote.anchor)===JSON.stringify(selection.anchor))draft=ui.frozenNote;
   else{rememberCurrentNote();let sourceDraftDigest;if(ui.file.kind==='ppt'){const r=await invoke('annotation.drawing.source',{projectId:ui.project.id,relPath:source.relPath,materialDigest:ui.materialDigest});if(!r.ok)throw Error(r.error.message);sourceDraftDigest=r.value.digest;}const regionImage=ui.file.kind==='ppt'?await ui.word.captureRegion(selection.anchor):{dataUrl:selection.material.imageDataUrl,captureMode:ui.file.kind==='image'?'image-pixels':'pdf-canvas',clipped:false};if(ui.file!==source)return;draft={projectId:ui.project.id,relPath:source.relPath,materialDigest:ui.materialDigest,kind:selection.kind,anchor:structuredClone(selection.anchor),regionImage,sourceDraftDigest,text:''};}
  }
  if(draft.kind==='ppt-region'){if(!(await flushCurrent()).ok||ui.file!==source)return;const r=await invoke('annotation.drawing.source',{projectId:draft.projectId,relPath:draft.relPath,materialDigest:draft.materialDigest});if(!r.ok||r.value.digest!==draft.sourceDraftDigest)throw Error('PPT草稿已变化；旧涂鸦保留，请重新框选');}
  if(!sameNoteTarget(draft)||!regionDriver()?.regionRect(draft.anchor))return workspace.toast('原页面或内容已变化，请回到原页；草稿仍保留。');
  ui.frozenNote=draft;$('note-input').value=draft.text||'';$('note-form').hidden=true;await regionDrawing.start(draft);
 }catch(error){workspace.toast(error.message);}
}
async function editSavedDrawing(id){
 const record=ui.annotations.find(n=>n.id===id);if(!record?.information?.drawing)return;
 try{const result=await invoke('annotation.drawing.read',{projectId:ui.project.id,relPath:ui.file.relPath,annotationId:id});if(!result.ok)throw Error(result.error.message);const v=result.value;await startDrawing({projectId:ui.project.id,relPath:record.relPath,materialDigest:record.materialDigest,kind:record.kind,anchor:record.anchor,text:'',regionImage:v.regionImage,sourceDraftDigest:v.sourceDraftDigest,drawing:record.information.drawing,drawingEdit:{id,updatedAt:record.updatedAt}});}catch(error){workspace.toast(error.message);}
}
$('selection-draw').onclick=()=>startDrawing();
async function preparedMaterial(){
 const material=selectedMaterial();if(!material)return null;
 if(/^(image|pdf|ppt)-region$/.test(material.kind)){
  if(!material.imageDataUrl&&material.kind==='ppt-region'){const image=await ui.word.captureRegion(material.anchor);material.imageDataUrl=image.dataUrl;material.captureMode=image.captureMode;}
  material.captureMode||=material.kind==='pdf-region'?'pdf-canvas':'image-pixels';
  if(material.drawing)material.annotatedImage=await compositeDrawing(material.imageDataUrl,material.drawing);
 }
 return material;
}
$('selection-discuss').addEventListener('click', async () => {
  const source = ui.file;
  if (!(await flushCurrent()).ok || ui.file !== source) return;
  const material = await preparedMaterial();
  if (!material) return workspace.toast('请选中可读取的文字或 PDF 区域。');
  if (material.kind==='word-region') return workspace.toast('当前模型未验证图片发送能力，区域已冻结并保留，未发送。');
  const tag=addTag(material);if(tag){const saved=await persistTag(tag);if(saved?.ok)consumeDrawingDraft();$('selection-menu').hidden = true;}
});
$('selection-explain').addEventListener('click', async () => {
  const source = ui.file;
  if (!(await flushCurrent()).ok || ui.file !== source) return;
  const selected = await preparedMaterial();
  if (!selected) return workspace.toast('请选中可读取的文字或 PDF 区域。');
  if (selected.kind==='word-region') return workspace.toast('当前模型未验证图片发送能力，区域已冻结并保留，未发送。');
  const question = '请解释这处选区。';
  const tag = addTag(selected, { autoEdit: false, status: 'pending', text: question });
  if (!tag) return;
  $('selection-menu').hidden = true;
  const saved=await persistTag(tag);
  if(!saved?.ok){tag.status='failed';projectTags();return;}
  consumeDrawingDraft();
  const result = await window.__agentSelectionAction?.({ action:'explain', ...selected, documentSource, annotationRef:{relPath:tag.relPath,annotationId:tag.id,documentSource} });
  tag.requestId = result?.requestId || null;
  tag.acceptedRequestId = result?.accepted ? result.requestId : null;
  tag.acceptedText = result?.accepted ? question : null;
  tag.status = result?.accepted ? 'accepted-awaiting-reply' : 'failed';
  tag.text = question;
  persistTag(tag); projectTags(); bindTagMessages(tag);
});
document.addEventListener('pointerdown', event => {
  if (event.button === 2 && event.target.closest('#documents')) return;
  if (event.target.closest('#unlocated-tags,#reader-discussion-tags,.nozeli-context-menu,#selection-menu,#note-form,#region-drawing,.textLayer,.region-selecting,#text-host')) return;
  $('selection-menu').hidden = true;
  if ($('note-form').hidden) { ui.pdfSelection = null; ui.pdf?.clearSelection(); }
});
// Selecting text inside todo/status buttons must not trigger their action.
document.addEventListener('click', event => {
  if (event.defaultPrevented || event.button !== 0) return;
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount || !String(selection).trim()) return;
  const range = selection.getRangeAt(0);
  const holder = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  if (holder && (holder === event.target || holder.contains(event.target))) {
    event.preventDefault(); event.stopPropagation();
  }
}, true);
const documentMenu = mountDocumentContextMenu({
  root: $('documents'),
  hideQuickActions: () => { $('selection-menu').hidden = true; },
  status: message => workspace.toast(message),
  surfaceAt(target) {
    if (target.closest('.document-diff')) {
      const getComparison=()=>target.closest('.frozen-change-reader')?frozenChangeReader.diffSelection:beside.diffSelection;
      const comparison=getComparison();
      const diff=comparison?.diff;
      const left=diff?.merge.a.dom.contains(target);
      const editor=left?diff.merge.a:diff?.merge.b.dom.contains(target)?diff.merge.b:null;
      if (!editor) return null;
      const adapter = codeMirrorAdapter(editor, { readOnly: true });
      adapter.offsetAtPoint = (x, y) => editor.posAtCoords({ x, y });
      adapter.command = () => openSearchPanel(editor);
      const editorSelection=adapter.getSelection.bind(adapter);
      adapter.getSelection=()=>{
        let selection=editorSelection();
        const native=document.getSelection();
        if(native&&!native.isCollapsed&&editor.contentDOM.contains(native.anchorNode)&&editor.contentDOM.contains(native.focusNode)){
          const anchor=editor.posAtDOM(native.anchorNode,native.anchorOffset),head=editor.posAtDOM(native.focusNode,native.focusOffset);
          selection={anchor,head,from:Math.min(anchor,head),to:Math.max(anchor,head)};
        }
        return selection;
      };
      return { adapter, snapshot: () => {
        const selection=adapter.getSelection();
        const excerpt=editor.state.sliceDoc(selection.from,selection.to);
        const projectId=ui.project?.id;
        const bounds=editor.coordsAtPos(selection.to);
        const quote=projectId&&excerpt.trim()?{projectId,side:left?'left':'right',relPath:left?comparison.leftPath:comparison.rightPath,version:left?comparison.leftVersion:comparison.rightVersion,from:selection.from,to:selection.to,excerpt,bounds}:null;
        const local=diff===beside.diff;
        if(quote){quote.sourceDocument=editor.state.doc;quote.sourceNamespace=left?comparison.leftSource:comparison.rightSource;}
        return {kind:'text',secondary:true,editable:false,adapter,selection,copyText:excerpt,selected:selection.from!==selection.to,diffQuote:quote,fontSize:workspace.snapshot().fontSize,canChangeComparison:local,diffVisible:true,current:()=>getComparison()?.diff===diff&&ui.project?.id===projectId};
      } };
    }
    const secondary = Boolean(target.closest('#secondary-text,#secondary-pdf,#secondary-scroll'));
    const file = secondary ? (beside.tex ? beside.texFile : beside.file) : ui.file;
    if (!file || target.closest('.document-diff')) return null;
    let element = target.closest('#text-host,#text-preview,#pdf-host,#secondary-text,#secondary-pdf,#image-host,#word-host,#unsupported');
    if (!element && target.closest('#markdown-preview-scroll')) element = $('text-preview');
    if (!element && secondary && target.closest('#secondary-scroll')) element = beside.pdf ? $('secondary-pdf') : $('secondary-text');
    if (!element || element.hidden || !['text', 'pdf','image','word','sheet','ppt','unsupported','legacy-word'].includes(file.kind)) return null;
    const editor = secondary ? beside.editor : ui.editor;
    const reading = ['pdf','image'].includes(file.kind) || element.id === 'text-preview';
    const adapter = !reading ? editor?.adapter : null;
    const projectId = ui.project.id;
    const sourceAtOpen = ui.file;
    // Recompilation replaces an artifact, not the source document owning its
    // preview controls. Keep that menu usable while a new PDF is published.
    const current = () => ui.project?.id === projectId && (secondary && file.generated
      ? beside.tex && ui.file === sourceAtOpen && beside.texFile?.relPath === file.relPath
      : (secondary ? beside.file : ui.file) === file) && element.isConnected && !element.hidden;
    return {
      adapter, reading, selectionRect: !secondary && ui.pdfSelection?.kind?.endsWith('-region') ? ui.selectionRect : null,
      clearSelection() { window.getSelection()?.removeAllRanges(); if (!secondary) { ui.previewAnchor = null; ui.pdfSelection = null; ui.selectionRect = null; ui.pdf?.clearSelection(); } },
      snapshot() {
        let selection = adapter?.getSelection(), text = adapter?.getText();
        const dom = window.getSelection();
        const domText = dom?.rangeCount && dom.anchorNode && dom.focusNode && element.contains(dom.anchorNode) && element.contains(dom.focusNode) ? dom.toString() : '';
        if (!secondary && reading && file.kind === 'text') {
          ui.textSelectionSurface = 'preview';
          const source = editor.adapter.getText();
          ui.previewAnchor = domText && element._markdownSourceText === source ? markdownSelection(element, dom.getRangeAt(0), source) : null;
        }
        const selected = adapter ? selection.from !== selection.to : Boolean(domText || (!secondary && ui.pdfSelection?.kind === 'pdf-region'));
        const anchor = secondary ? null : captureLiveAnchor();
        if (selected && reading) {
          const rect = dom?.rangeCount && !dom.isCollapsed ? dom.getRangeAt(0).getBoundingClientRect() : ui.selectionRect;
          if (rect && !secondary) ui.selectionRect = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        }
        return { kind: ['legacy-word','unsupported'].includes(file.kind)?'unsupported':file.kind, secondary, reading, editable: file.kind==='text'&&!secondary&&!reading&&!documentReadOnly(), code: Boolean(languageIdForPath(file.relPath)), selected,
          relPath: file.relPath, buildId:file.buildId, projectId, adapter, editor, element, current, selection, text,link:element.id==='text-preview'?target.closest('a[href],.conversation-file-link'):null,
          panel:true,generated:file.generated,fontSize:file.kind==='text'?workspace.snapshot().fontSize:null,
          canZoom:!['word','ppt','sheet'].includes(file.kind)||typeof ui.word?.zoom==='function',
          canZoomOut:file.kind!=='word'||!$('word-zoom-out').disabled,canZoomIn:file.kind!=='word'||!$('word-zoom-in').disabled,
          canOpenBeside:!secondary&&['text','pdf','image'].includes(file.kind),
          canExportTextCopy:!secondary&&file.kind==='text'&&isReviewDocument,
          exportTextCopyLabel:documentSource.type==='review-version'||file.readOnly===true?'导出冻结审核版本副本…':'导出当前审核稿副本…',
          readingWidth:file.kind==='text'&&isMarkdownPath(file.relPath)?workspace.snapshot().readingWidth:null,
          canMode:!secondary&&file.kind==='text'&&!isCodePath(file.relPath)&&!/\.tex$/i.test(file.relPath),
          region:$(file.kind==='image'?'image-region':['word','ppt'].includes(file.kind)?'word-region':'pdf-region').getAttribute('aria-pressed')==='true',canRegion:!isDocumentMirror&&!secondary&&(!['word','ppt'].includes(file.kind)||typeof ui.word?.region==='function'),
          outline:$('pdf-outline-toggle').getAttribute('aria-expanded')==='true',canExport:file.kind==='ppt'&&!isDocumentMirror,
          canLog:!$('tex-diagnostics').hidden,logVisible:$('tex-diagnostics').open,
          canChangeComparison:secondary&&!beside.tex&&Boolean(beside.file),canDiff:secondary&&ui.file?.kind==='text'&&file.kind==='text',diffVisible:Boolean(beside.diff),
          texOptions:!$('tex-toolbar').hidden&&(!secondary||beside.tex)?{roots:Array.from($('tex-root').options,n=>n.value).filter(Boolean),root:$('tex-root').value,engines:Array.from($('tex-engine').options,n=>n.value).filter(Boolean),engine:$('tex-engine').value,building:!$('tex-cancel').hidden}:null,
          copyText: adapter ? text.slice(selection.from, selection.to) : domText,
          canAuthorship: !secondary && ['text','word'].includes(file.kind),authorshipVisible:authorship.isVisible(),
          canFind:['text','pdf'].includes(file.kind),canCompare:!secondary&&file.kind==='text',wordWrap:adapter?.isWrapped?.(),
          canFold:typeof adapter?.foldAll==='function'&&typeof adapter?.unfoldAll==='function',
          preview: !secondary && file.kind==='text' && isMarkdownPath(file.relPath) ? {
            kind:'markdown',visible:ui.textMode==='split',linked:markdownWorkspace.snapshot().linked,
          } : (secondary && beside.tex || !secondary && file.kind==='text' && /\.(tex|sty|cls)$/i.test(file.relPath) && !$('tex-toolbar').hidden) ? {
            kind:'tex',visible:beside.tex&&$('tex-preview').getAttribute('aria-pressed')==='true',linked:$('tex-sync').getAttribute('aria-pressed')==='true',
            available:$('tex-sync').dataset.state!=='unavailable',hint:$('tex-sync').title,
          } : null,
          canAnnotate: !documentReadOnly() && !secondary && !file.sourceChanged && (file.kind === 'pdf' || Boolean(anchor)),
          canDiscuss: !secondary && selected && Boolean(anchor) && !ui.pdfSelection?.kind?.includes('region'),
          canExplain: !secondary && !$('selection-explain').disabled && selected && Boolean(anchor) && !ui.pdfSelection?.kind?.includes('region'),
          annotateMenu: !documentReadOnly() && !secondary && !file.sourceChanged && Boolean(ui.project) && ['text','pdf','image'].includes(file.kind),
          pointSelected: !secondary && selected && Boolean(anchor) && !ui.pdfSelection?.kind?.includes('region'),
          selectionKey: selected && anchor && !secondary ? JSON.stringify([anchor.kind, anchor.anchor, adapter ? [selection.from, selection.to, text.length] : null]) : null,
          page: (secondary ? beside.pdf : ui.pdf)?.current() || 1,
          pages:(secondary ? beside.pdf : ui.pdf)?.pageCount?.(),
        };
      },
      // Point capture runs once per menu-open on the frozen pointer position;
      // surfaces without a real document point return null and the menu items
      // stay disabled with a reason instead of guessing a location.
      pointAt(x, y) {
        if (secondary || documentReadOnly() || !ui.project || file.sourceChanged) return null;
        const identity = { projectId: ui.project?.id, relPath: file.relPath, digest: ui.materialDigest };
        if (file.kind === 'text') {
          const source = editor?.adapter?.getText();
          // An empty editor document is still a document: offset 0 is a valid
          // zero-length anchor (host accepts start<=length). The rendered
          // preview keeps rejecting blank chrome — no reliable leaf exists.
          if (typeof source !== 'string') return null;
          const at = { left: x - 4, right: x + 4, top: y - 4, bottom: y + 4 };
          if (reading || element.id === 'text-preview') {
            if (element._markdownSourceText !== source) return null;
            const point = markdownPoint(element, x, y, source);
            if (!point) return null;
            return rememberRelocationPoint({ ...textPointTarget(point, source, at), ...identity });
          }
          const pos = adapter?.offsetAtPoint?.(x, y);
          if (!Number.isInteger(pos) || pos < 0 || pos > source.length) return null;
          return rememberRelocationPoint({ ...textPointTarget({ start: pos, end: pos, quote: '' }, source, at), ...identity });
        }
        if ((file.kind === 'pdf' || file.kind === 'image') && typeof ui.pdf?.pointAt === 'function') {
          const captured = ui.pdf.pointAt(x, y);
          if (!captured) return null;
          return rememberRelocationPoint({ ...identity, anchorKind: `${file.kind}-point`, kind: file.kind, anchor: captured.anchor, rect: ui.pdf.pointRect?.(captured.anchor) || { left: x - 4, right: x + 4, top: y - 4, bottom: y + 4 }, nearby: captured.nearby || '', label: file.kind === 'pdf' ? `第 ${captured.anchor.page} 页位置` : '图片位置' });
        }
        return null;
      },
    };
  },
  async run(command, s) {
    if (command.startsWith('annotation-open:')) return annotationNavigation.run(command);
    if(command==='discuss-diff-selection'&&s.diffQuote){
      const {sourceDocument,sourceNamespace,version,...quote}=s.diffQuote;
      const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`${sourceNamespace??JSON.stringify(version)}\n${sourceDocument.toString()}`));
      if(!s.current())return;
      const sourceIdentity=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
      return openDiffSelectionDiscussion({invoke:window.nozeli.invoke,subscribe:window.nozeli.subscribe,sourceIdentity,version:typeof version==='string'?version:JSON.stringify(version),...quote});
    }
    if (documentReadOnly() && ['cut','paste','undo','redo','format','annotate','exportPpt'].includes(command)) return;
    if(command==='exportTextCopy'){if(s.current())await exportCurrentTextCopy();return;}
    if (command === 'note-here' || command === 'discuss-here' || command === 'explain-selection') {
      // An effective selection at the pointer wins; otherwise the frozen
      // document point becomes the anchor. Explain never runs on a point.
      // Selection actions replay only the exact selection the menu froze:
      // the live signature is re-read synchronously here, and any drift —
      // including equal-length interior edits — rejects instead of acting on
      // whatever the surface happens to hold now.
      const liveSelectionKey = () => {
        const live = captureLiveAnchor();
        if (!live) return null;
        const sel = s.adapter ? s.adapter.getSelection() : null;
        return JSON.stringify([live.kind, live.anchor, sel ? [sel.from, sel.to, s.adapter.getText().length] : null]);
      };
      if (command === 'explain-selection') {
        if (!s.pointSelected) return workspace.toast('需先选中文字或区域，位置点不能直接解释。');
        if (!s.selectionKey || liveSelectionKey() !== s.selectionKey) return workspace.toast('选区已变化，未对旧选区执行解释。');
        return $('selection-explain').click();
      }
      if (s.pointSelected) {
        if (!s.selectionKey || liveSelectionKey() !== s.selectionKey) return workspace.toast('选区已变化，未对旧选区执行操作。');
        return (command === 'note-here' ? $('selection-note') : $('selection-discuss')).click();
      }
      return actOnPoint(s.pointTarget, command === 'note-here' ? 'note' : 'discuss');
    }
    if(command.startsWith('document-font-')) {
      const control={'document-font-larger':'font-larger','document-font-smaller':'font-smaller','document-font-reset':'font-reset'}[command];
      return (control?$(control):document.querySelector('[data-reader-font="'+command.slice(14)+'"]'))?.click();
    }
    if(command.startsWith('reading-width-'))return document.querySelector('[data-reading-width="'+command.slice(14)+'"]')?.click();
    if(command==='text-mode')return $('text-mode-toggle').click();
    if(command==='openBeside')return $('open-beside').click();
    if(command==='comparison-change')return comparisonChange.click();
    if(command.startsWith('tex-diff-control-'))return beside.diffHost?.querySelectorAll('.frozen-change-pdf-controls button')[Number(command.at(-1))]?.click();
    if(command==='comparison-diff')return setDiffMode(!s.diffVisible);
    if(command==='exportPpt')return $('ppt-export')?.click();
    if(command==='document-layout')return openDocumentLayout($('document-more'));
    if(command==='diff-previous'||command==='diff-next')return $(command).click();
    if(command==='image-pan')return $('image-pan').click();
    if(command==='tex-log'){ $('tex-diagnostics').open=!$('tex-diagnostics').open; return; }
    if(command==='tex-cancel')return $('tex-cancel').click();
    if(command.startsWith('tex-root-')||command.startsWith('tex-engine-')){
      const root=command.startsWith('tex-root-'),control=$(root?'tex-root':'tex-engine');
      control.value=(root?s.texOptions.roots:s.texOptions.engines)[Number(command.split('-').at(-1))];
      control.dispatchEvent(new Event('change'));return;
    }
    if(command==='pdf-outline')return $('pdf-outline-toggle').click();
    if(command==='region')return $(s.kind==='image'?'image-region':['word','ppt'].includes(s.kind)?'word-region':'pdf-region').click();
    if(command==='zoom-in'||command==='zoom-out')return $(s.secondary?'secondary-zoom-'+(command==='zoom-in'?'in':'out'):s.kind==='image'?'image-'+(command==='zoom-in'?'in':'out'):s.kind==='word'?'word-'+command:'pdf-'+command).click();
    if(command==='page-prev'||command==='page-next')return $(s.secondary?'secondary-'+(command==='page-prev'?'prev':'next'):'pdf-'+(command==='page-prev'?'prev':'next')).click();
    if(command==='authorship-toggle')return authorship.toggle();
    if(command==='authorship-history')return authorship.history();
    if(command==='compareFile'||command==='compareHistory')return comparison.open(command==='compareFile'?'file':'history');
    if(command==='texBuild')return $('tex-build').click();
    if(command==='preview-toggle')return $(s.preview.kind==='markdown'?'markdown-preview-toggle':'tex-preview').click();
    if(command==='preview-link')return $(s.preview.kind==='markdown'?'markdown-sync':'tex-sync').click();
    if(command==='linkOpen')return s.link?.click();
    if(command==='linkCopy')return invoke('document.clipboard',{action:'write',text:s.link?.getAttribute('href')||s.link?.dataset.path||s.link?.textContent||''});
    if(['openExternal','reveal','relativePath'].includes(command)){
      if(command==='openExternal'&&!s.secondary){const saved=await flushNow();if(!saved.ok||!s.current())return;}
      const result=await invoke('tree.path',{projectId:s.projectId,relPath:s.relPath,action:command});if(!result.ok)throw Error(result.error.message);return result;
    }
    if(command==='imageInfo')return workspace.toast($('image-size').textContent+' · '+s.relPath);
    if(command==='wordWrap')return s.adapter?.command('wordWrap');
    if(command==='foldAll'||command==='unfoldAll')return s.adapter?.[command]();
    if(command==='page') {
      let dialog=$('document-page-dialog');
      if(!dialog){
        dialog=document.createElement('dialog');dialog.id='document-page-dialog';
        dialog.innerHTML='<form><label>跳转到 PDF 页面 <input name="page" aria-label="PDF 页码" type="number" min="1" required></label><button type="submit">跳转</button><button type="button">取消</button></form>';
        document.body.append(dialog);
        dialog.querySelector('button[type="button"]').onclick=()=>dialog.close();
      }
      const input=dialog.querySelector('input');input.value=String(s.page);
      if(s.pages)input.max=String(s.pages);else input.removeAttribute('max');
      dialog.querySelector('form').onsubmit=event=>{
        event.preventDefault();if(!s.current()){dialog.close();return;}
        const page=Number(input.value);dialog.close();
        enqueue(async()=>{if(s.current())await (s.secondary?beside.pdf:ui.pdf)?.go(page);});
      };
      dialog.showModal();input.focus();input.select();return;
    }
    const adapter = s.adapter;
    const stillSame = () => s.current() && (!adapter || (adapter.getText() === s.text && adapter.getSelection().anchor===s.selection.anchor && adapter.getSelection().head===s.selection.head));
    const clipboard = async (action, text) => { const result = await invoke('document.clipboard', { action, text }); if (!result.ok) throw new Error(result.error.message); return result.value; };
    if (command === 'copy') return clipboard('write', s.copyText);
    if (command === 'pageReference') {
      if (s.generated && s.buildId !== beside.texFile?.buildId) return workspace.toast('预览已更新，请重新选择要引用的页面。');
      return clipboard('write', pdfPageReference(s));
    }
    if (command === 'cut' || command === 'paste') {
      const insert = command === 'paste' ? await clipboard('read') : (await clipboard('write', s.copyText), '');
      if (!stillSame()) return workspace.toast('文档内容已变化，未应用剪贴板操作。');
      adapter.applyEdit({ from: s.selection.from, to: s.selection.to, insert }); adapter.setSelection(s.selection.from + insert.length); adapter.focus(); return;
    }
    if (command === 'undo' || command === 'redo') { adapter[command](); adapter.focus(); return; }
    if (command === 'selectAll') { adapter.setSelection(0, adapter.getText().length); adapter.focus(); return; }
    if (command === 'format' || command === 'formatSelection') return formatEditor({ ...s, status: message => { $('code-status').textContent = message; } }, command === 'formatSelection');
    if (command === 'definition') return s.editor.jumpToDefinition?.();
    if (command === 'comment' || command === 'replace' || (command === 'find' && adapter)) return adapter.command(command);
    if (command === 'find') {
      if (s.kind === 'pdf' && !s.secondary) { $('pdf-search').hidden = false; $('pdf-query').focus(); return; }
      return findInReadingSurface(s.element, message => workspace.toast(message));
    }
    if (command === 'edit') { setTextMode(isMarkdownPath(s.relPath)?'split':'edit'); return writeView(); }
    if(['fit','fitPage','actual'].includes(command)){if(s.kind==='word')return ui.word?.zoom?.(command==='fit'?'fit':'reset');const view=s.secondary?beside.pdf:ui.pdf;await view?.zoom(command==='fit'?'width':command==='fitPage'?'page':'actual');if(s.preview?.kind==='tex')await texWorkspace.persist();return;}
  },
});

// Header menus inspect the current surface without moving its live caret.
function primaryMenuTarget(){return [$('text-host'),$('text-preview'),$('pdf-host'),$('image-host'),$('word-host'),$('unsupported')].find(node=>!node.hidden);}
async function openDocumentLayout(trigger){
  const rect=trigger.getBoundingClientRect();
  const result=await invoke('workspace.control',{type:'document-layout-menu',projectId:workspaceScope.projectId,x:rect.left,y:rect.bottom});
  if(!result.ok)throw Error(result.error?.message||'分区菜单未打开');
}
function openContentTools(trigger) {
  const target=beside.diff?.merge.a.dom||primaryMenuTarget();
  if(!target)return;
  const extra=[{id:'document-layout',label:'分区与窗口…'}];
  extra.push(...annotationNavigation.directory());
  if(beside.diff){
    if(!$('diff-count').parentElement.hidden){
      for(const [id,label] of [['diff-previous','上一处差异'],['diff-next','下一处差异']])extra.push({id,label,enabled:!$(id).disabled});
      extra.push({notice:$('diff-count').textContent});
    }
    beside.diffHost.querySelectorAll('.frozen-change-pdf-controls button').forEach((button,index)=>{
      if(!button.hidden&&!button.getClientRects().length)extra.push({id:`tex-diff-control-${index}`,label:button.textContent,enabled:!button.disabled});
    });
  }
  documentMenu.openMore(target,trigger,extra);
}
$('document-more')?.addEventListener('click',event=>openContentTools(event.currentTarget));
$('secondary-more').addEventListener('click',()=>{const target=beside.diff?.merge.b.dom||(beside.pdf?$('secondary-pdf'):$('secondary-text'));documentMenu.openMore(target,$('secondary-more'));});
// A driver can notify the host asynchronously after its own menu is visible.
// Close the current native menu directly when any host menu takes ownership.
window.addEventListener('project-view-change',event=>{if(event.detail==='terminal')regionDrawing.suspend();});
window.addEventListener('nozeli-context-menu-open',event=>{if(['word','sheet','ppt'].includes(ui.file?.kind)&&event.detail!==ui.file.kind)ui.word?.closeContextMenu?.();});

// Only deliberate selection input can reactivate the annotation toolbar.
$('documents').addEventListener('pointerdown',event=>{if(event.button===0&&!event.target.closest('.tag-window,.note-anchor,#note-form,input,button,a')&&event.target.closest('#text-host,#text-preview,#pdf-host,#image-host,#secondary-text,#secondary-pdf'))documentMenu.resumeSelection();},true);
$('documents').addEventListener('keydown',event=>{if((event.shiftKey&&/^(Arrow|Home|End)/.test(event.key))||((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='a'))documentMenu.resumeSelection();},true);

$('file-filter').addEventListener('input', () => { fileTreeState().searchClosed.clear(); filterTree(); });
// The empty workspace is its own base layer under files and reports; it never
// forces the conversation layout and keeps whatever the user last arranged.
function renderEmptyState() {
  const project = ui.project;
  $('empty-title').textContent = project ? '工作区暂无打开的文件' : '从一份材料开始';
  $('empty-desc').textContent = project ? '从左侧选择文件继续阅读，或打开对话讨论。关闭文件不会结束后台任务。' : '打开项目，阅读论文，留下想法。';
  if(!$('empty-demo-entry')){const demoEntry=document.createElement('button');demoEntry.id='empty-demo-entry';demoEntry.type='button';demoEntry.textContent='体验演示';demoEntry.setAttribute('aria-haspopup','dialog');demoEntry.onclick=()=>window.dispatchEvent(new Event('nozeli-demo-start'));$('empty').append(demoEntry);}
  // The workspace start page owns the no-project surface; keep the in-reader
  // empty card for project-with-no-content and surface roles only.
  if(!project&&!isSurface&&workspaceGroups)$('empty').hidden=true;
  $('welcome-open').hidden = Boolean(project);
  $('empty-browse').hidden = !project;
  $('empty-hint').hidden = Boolean(project);
  $('empty').hidden = false;
  if (project) { $('subject-title').textContent = '未打开文件'; $('file-section-label').textContent = '文件'; }
}
$('empty-browse').addEventListener('click', () => {
  if ($('file-toggle').getAttribute('aria-expanded') !== 'true') $('file-toggle').click();
  $('file-filter').focus();
});
async function closeCurrentSubject(preserveDraft=false) {
  if(isSurface&&!preserveDraft)return invoke('workspace.control',{type:'workspace-action',projectId:workspaceScope.projectId,viewId:workspaceScope.viewId,command:{type:'close',viewId:workspaceScope.viewId}}).then(result=>result.ok);
  if (workspace.hasOverflowEdits(ui.project?.id)) { await flushNow(); return false; }
  frozenChangeReader.restore({focus:false});
  if(preserveDraft){
    if(ui.file?.kind!=='text'||!ui.editor)return false;
    if(ui.composing){workspace.toast('输入法组合尚未结束，未关闭。');return false;}
    window.clearTimeout(ui.timer);
    const saved=await invoke('file.retain',{projectId:ui.project.id,relPath:ui.file.relPath,baseDigest:ui.baseDigest,text:ui.editor.adapter.getText(),...(isReviewDocument?{expectedDraftRevision:ui.file.review.draftRevision}:{})});
    if(!saved.ok){showFailure(saved.error);return false;}
  }else if(ui.file?.kind!=='sheet'&&!(await flushNow()).ok)return false;
  const closeDocument=async()=>{
    if(!(await writeView()).ok)return false;
    await destroySurface();return true;
  };
  if(ui.file?.kind==='sheet'){
    if(projectComposing()){workspace.toast('输入法组合尚未结束，未关闭。');return false;}
    const app=$('app'),wasInert=app.inert;
    app.inert=true;
    try{
      rememberCurrentNote();
      const retained=await retainWorkspace();
      if(!retained.ok){workspace.toast(retained.error?.message||'表格未关闭；编辑仍保留。');return false;}
      if(!await closeDocument())return false;
      if(retained.sheetRecovery)workspace.toast(sheetRecoveryMessage(retained.sheetRecovery));
    }finally{app.inert=wasInert;}
  }else if(!await closeDocument())return false;
  closeBeside(); ui.file = null; ui.dirty = false;
  clearFailure();
  window.dispatchEvent(new Event('nozeli-content-closed'));
  ui.managedReport = null;
  await invoke('lsp.stop').catch(() => {});
  renderEmptyState();
  $('file-path').textContent = '选择文件开始阅读';
  $('context-bar').textContent = ui.project?.name || '项目对话';
  document.querySelectorAll('#file-tree button').forEach(b => b.setAttribute('aria-current', 'false'));
  projectTags();
  setStatus('idle', '未打开'); await writeView(); return true;
}
$('close-subject').addEventListener('click', () => enqueue(()=>ui.file?closeFileTab(ui.file.relPath):closeCurrentSubject(), true));
$('retain-file-close').addEventListener('click',()=>enqueue(async()=>{if(ui.file?.kind==='text'&&await closeCurrentSubject(true)){renderFileTabs();workspace.toast('文本副本已保留，仍可从已打开列表查看；未重建原路径。');}},true));
document.addEventListener('keydown',event=>{if(!(event.ctrlKey||event.metaKey)||document.body.classList.contains('provider-console-open')||document.querySelector('dialog[open]'))return;if(event.key.toLowerCase()==='w'&&ui.file){event.preventDefault();enqueue(()=>closeFileTab(ui.file.relPath),true);}});
document.addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
  event.preventDefault();
  if ($('guided-agent-lesson')?.open || $('demo-library')?.open || $('help-dialog').open) return;
  if (ui.file?.kind === 'text') textSaves.request();
  else flushCurrent();
});
for (const [id, factor] of [['pdf-zoom-in', 1.2], ['pdf-zoom-out', 1/1.2], ['pdf-fit', 'width']]) $(id).addEventListener('click', () => enqueue(() => ui.pdf?.zoom(factor)));
setUiHint($('pdf-fit'),'适应宽度');
setUiHint($('secondary-fit'),'适应整页');
$('pdf-outline-toggle').addEventListener('click', () => enqueue(async () => {
  if (!ui.pdf) return;
  const opening = $('pdf-outline').hidden;
  $('pdf-outline').hidden = !opening; $('pdf-outline-toggle').setAttribute('aria-expanded', String(opening));
  if (!opening) return;
  const entries = await ui.pdf.outline(); $('pdf-outline').replaceChildren();
  if (!entries.length) $('pdf-outline').textContent = '此 PDF 没有内置目录。';
  for (const entry of entries) {
    const b = document.createElement('button'); b.textContent = entry.title; b.style.paddingLeft = (entry.depth * 12 + 4) + 'px';
    b.addEventListener('click', () => enqueue(() => ui.pdf?.go(entry.page))); $('pdf-outline').append(b);
  }
  }));
  $('pdf-search-toggle').addEventListener('click', () => { $('pdf-search').hidden = !$('pdf-search').hidden; if (!$('pdf-search').hidden) $('pdf-query').focus(); });
  async function searchPdf(next = false) {
    const pdf = ui.pdf;
    if (!pdf) return;
    const token = ++searchToken;
    $('pdf-search-status').textContent = '查找中…';
    try {
      const result = await pdf.search($('pdf-query').value, next, () => token !== searchToken || ui.pdf !== pdf);
      if (!result || result.cancelled || token !== searchToken || ui.pdf !== pdf) return;
      $('pdf-search-status').textContent = result.total ? (result.index + 1) + ' / ' + result.total + ' 页匹配' : '未找到（扫描页需要 OCR）';
    } catch {
      if (token !== searchToken || ui.pdf !== pdf) return;
      $('pdf-search-status').textContent = '搜索已中断';
    }
  }
  $('pdf-search').addEventListener('submit', event => { event.preventDefault(); searchPdf(); });
  $('pdf-search-next').addEventListener('click', () => searchPdf(true));
function closeBeside() {
  if (beside.tex) texWorkspace.paneClosed();
  beside.tex = false; beside.texBuildId = null; beside.texFile = null;
  setDiffMode(false);
  $('secondary-pane').querySelector('.compare-switch').hidden = false;
  $('secondary-pane').classList.remove('tex-stale');
  $('secondary-pane').setAttribute('aria-label', '对照文档，只读');
  documentMenu.close();
  beside.editor?.destroy(); beside.editor = null; beside.pdf?.destroy(); beside.pdf = null; beside.file = null;
  beside.leftSnapshot=null;
  $('diff-mode').disabled = true; $('diff-mode').title = '需要两侧都打开文本文件';
  $('secondary-pane').hidden = true; $('pane-divider').hidden = true; $('documents').classList.remove('dual');
  beside.previousMode=null;
}
$('secondary-close').addEventListener('click', () => {const previous=beside.previousMode;closeBeside();if(previous==='split'&&ui.editor)setTextMode(previous);});
$('secondary-prev').addEventListener('click', () => enqueue(() => beside.pdf?.go(beside.pdf.current() - 1)));
$('secondary-next').addEventListener('click', () => enqueue(() => beside.pdf?.go(beside.pdf.current() + 1)));
$('secondary-zoom-out').addEventListener('click', () => enqueue(async () => { await beside.pdf?.zoom(1 / 1.15); await texWorkspace.persist(); }));
$('secondary-zoom-in').addEventListener('click', () => enqueue(async () => { await beside.pdf?.zoom(1.15); await texWorkspace.persist(); }));
$('secondary-fit').addEventListener('click', () => enqueue(async () => { await beside.pdf?.zoom('page'); $('secondary-scroll').scrollTop = 0; $('secondary-scroll').scrollLeft = 0; await texWorkspace.persist(); }));
async function openBesideSnapshot(file, diff=false, left=null) {
    if(!ui.project)return;
    const previousMode=beside.previousMode||ui.textMode;
    if (ui.textMode === 'split') setTextMode('edit');
    closeBeside();beside.previousMode=previousMode;const relPath=file.relPath;
    beside.leftSnapshot=left;
    beside.file = { ...file, text: file.draft?.text ?? file.text };
    $('secondary-text').hidden = true; $('secondary-pdf').hidden = true; $('secondary-tools').hidden = true; $('secondary-message').hidden = true;
    $('secondary-pane').hidden = false; $('pane-divider').hidden = false; $('documents').classList.add('dual'); $('secondary-path').dataset.iconPath=relPath; $('secondary-path').textContent = relPath+(file.version?' · '+versionCaption(file.version):'');$('secondary-path').title=$('secondary-path').textContent+(file.draft?' · 草稿快照':' · 只读快照');
    $('secondary-pane').setAttribute('aria-label',file.version?'历史版本，只读':'对照文档，只读');
    $('diff-mode').disabled = ui.file?.kind !== 'text' || file.kind !== 'text';
    $('diff-mode').title = $('diff-mode').disabled ? 'Diff 仅支持两侧文本文件' : '比较当前文本与右侧打开时的快照';
    if (file.kind === 'text') beside.editor = mountText({ parent: $('secondary-text'), relPath, text: beside.file.text, readOnly: true });
    else if (file.kind === 'pdf') {
      $('secondary-tools').hidden = false;
      beside.pdf = await mountPdf({ parent: $('secondary-pdf'), bytes: file.bytes, page: 1, onPage: (p, count) => { $('secondary-page').textContent = p + ' / ' + count; } });
    } else { $('secondary-message').hidden = false; $('secondary-message').textContent = file.unsupportedReason || '此格式尚未迁移。'; }
    if(diff)setDiffMode(true);
}

  window.__nozeliInput = {
    text: () => ui.editor?.adapter.getText() ?? '',
    selection: () => ui.editor?.adapter.getSelection() ?? null,
    focus: () => ui.editor?.adapter.focus?.(),
    insert(text) {
      const view = ui.editor;
      if (!view) return '';
      view.adapter.applyEdit({ from: view.adapter.getText().length, insert: text });
      return view.adapter.getText();
    },
    selectAll() {
      const view = ui.editor;
      if (!view) return;
      view.adapter.setSelection(0, view.adapter.getText().length);
    },
    select(from, to) {
      const view = ui.editor;
      if (!view) return;
      view.adapter.setSelection(from, to);
    },
    replace(text) {
      const view = ui.editor;
      if (!view) return '';
      view.adapter.applyEdit({ from: 0, to: view.adapter.getText().length, insert: text });
      return view.adapter.getText();
    },
  };
  const searchSurface = mountSearchSurface({
    current:()=>({projectId:ui.project?.id,file:ui.file,editor:ui.editor,pdf:ui.pdf,office:ui.word,review:isReviewDocument,
      readOnly:documentReadOnly(),dirty:ui.dirty||ui.wordDirty,composing:ui.composing||projectComposing(),
      blocked:ui.conflict||ui.sourceMissing||ui.viewBlocked||ui.file?.sourceChanged}),
    setTextMode,
    showSearchSelection(rect) {
      if (documentMenu.isOpen()) return;
      documentMenu.resumeSelection();
      showSelectionMenu(rect);
    },
  });
  mountDemoSurface({invoke,subscribe:window.nozeli.subscribe,scope:workspaceScope,getCurrent:()=>({project:ui.project,file:ui.file,editor:ui.editor,pdf:ui.pdf,office:ui.word,officeRevision:ui.wordRevision||0,annotations:ui.annotations??[],tags:[...ui.threads.values()]}),setTextMode,flush:flushCurrent,beginNote,addTag,persistTag,tagActions,regionDrawing,startDrawing,workspaceGroups:()=>workspaceGroups});
  window.nozeli.subscribe('session.flush', detail => textSaves.retain(async () => {
    // The global assistant retains its own draft across project bindings.
    if(adminAgent&&detail?.purpose!=='project-switch'){const saved=await adminAgent.flush();if(!saved.ok)return saved;}
    const drawingSaved=await workspaceSnapshot.flush();if(!drawingSaved.ok)return drawingSaved;
    // Detached roots own layout chrome only; their content surfaces flush separately.
    if(workspaceScope.role==='detached')return Promise.resolve({ok:true});
    if(projectComposing())return Promise.resolve({ok:false,composing:true,error:{code:'COMPOSING',message:'输入法组合尚未结束，未移动工作面。'}});
    // Only drain renderer-started saves, never the action queue: an action
    // can itself be awaiting the host barrier that requested this flush.
    window.clearTimeout(ui.timer);
    await saveDrain.drain();
    // Retention captures and validates its source identity across every await.
    rememberCurrentNote();
    if(isReviewDocument){const saved=await flushNow();if(!saved.ok)return saved;}
    return retainWorkspace();
  }));
  window.nozeli.subscribe('document.sync',request=>{
    void enqueue(async()=>{
      if(!ownsDocumentEvent(request))return {ok:true};
      if(request.captureBuffer){
        if(ui.composing)return {ok:false,error:{code:'COMPOSING',message:'输入法组合尚未结束，当前编辑未预览。'}};
        if(request.hold)ui.documentHolds.add(request.requestId);
        return await publishDocumentBuffer()||{ok:false,error:{code:'BUFFER_UNAVAILABLE',message:'编辑缓冲不可用。'}};
      }
      // Reject synchronization before making the surface inert: taking focus
      // away here would terminate an in-flight native IME composition.
      if(ui.composing)return flushNow();
      // 持锁期间不再 inert：Agent 合入的串行化由宿主文件锁保证，用户键入经
      // flushNow 冲刷，合成事件经 rebased.pending 保留；阻断键入会丢字。
      if(request.hold)ui.documentHolds.add(request.requestId);
      return flushNow();
    }).then(result=>invoke('document.synced',{requestId:request.requestId,result}));
  });
  window.nozeli.subscribe('document.release',requestId=>{ui.documentHolds.delete(requestId);$('text-host').inert=ui.documentHolds.size>0;});
  window.nozeli.subscribe('workspace.control', event => {
    if (event.type==='search-write' && workspaceScope.role==='shell' && event.projectId===ui.project?.id) {
      window.dispatchEvent(new CustomEvent('nozeli-search-write',{detail:event}));
      return;
    }
    if(event.type==='file-permissions-changed'){
      const file=ui.file;
      if(event.projectId!==ui.project?.id||file?.kind!=='sheet'||file.relPath!==event.relPath||isDocumentMirror||isReviewDocument||documentSource.type!=='project')return;
      const readOnly=event.sourceReadOnly===true;
      if(Boolean(file.sourceReadOnly)===readOnly)return;
      file.sourceReadOnly=readOnly;
      window.clearTimeout(ui.timer);
      ui.word?.setReadOnly(documentReadOnly());
      if(readOnly){
        if(ui.wordDirty&&!ui.conflict)showFailure({code:'READONLY',message:'原文件已设为只读。未保存编辑仍在表格中。'});
        setStatus('readonly',ui.wordDirty?'原文件只读 · 未保存编辑已保留在窗口':'原文件只读');
      }else{
        if(ui.conflict?.code==='READONLY')clearFailure();
        if(ui.wordDirty){setStatus('dirty','电子表格 未保存');void flushCurrent();}
        else if(!ui.conflict)setStatus('saved','电子表格 · 本地编辑');
      }
      return;
    }
    if(event.type==='sheet-draft-retained'&&event.projectId===ui.project?.id){workspace.toast(sheetRecoveryMessage(event));return;}
    if(event.type==='review-barrier'){applyManagedReviewBarrier(event);return;}
    if(event.type==='review-document-state'&&isReviewDocument&&ownsDocumentEvent(event)&&ui.file){
      // A permission change must not replace the buffer, selection or undo.
      ui.file.readOnly=event.readOnly===true;
      if(!ui.composing)ui.editor?.adapter.setReadOnly(documentReadOnly());
      setStatus(ui.dirty?'dirty':'saved',ui.dirty?'未保存输入仍保留':'已保存');return;
    }
    if(event.type==='lifecycle-hold'){
      if(event.reason==='project-switch'&&workspaceScope.role==='shell'){holdProjectNavigation(Boolean(event.held));return;}
      // Composer/note compositions strand the same way an editor one does.
      if(!projectComposing()&&!managedReviewComposing()||!event.held)$('app').inert=Boolean(event.held);return;
    }
    if(event.type==='project-closed'&&!isSurface){void clearProjectPage(event.projectId);return;}
    if(event.type==='project-unavailable'&&event.projectId===ui.project?.id){ui.project.available=false;ui.sourceMissing=true;window.clearTimeout(ui.timer);window.clearTimeout(ui.maxTimer);$('file-tree').replaceChildren();$('file-tree').textContent='项目目录不可用；未保存内容可保留在本机。';setStatus('error','项目不可用 · 可关闭或移除入口');return;}
    if(event.type === 'document-buffer') { applyMirrorBuffer(event); return; }
    if(event.type==='content-command'&&event.command!=='report-tools'&&isSurface&&!isConversation&&event.projectId===workspaceScope.projectId&&event.viewId===workspaceScope.viewId){void documentMenu.execute(event.command,beside.diff?.merge.a.dom||primaryMenuTarget());return;}
    if(event.type==='tex-source-locate'&&isSurface&&!isReviewDocument&&event.viewId===workspaceScope.viewId){void texWorkspace.revealSource(event).catch(showFailure);return;}
    if(event.type==='focus-content'&&isSurface){if(isConversation)$('composer').focus({preventScroll:true});else if(ui.editor&&!$('text-host').hidden)ui.editor.adapter.focus();else{$('reader-scroll').tabIndex=-1;$('reader-scroll').focus({preventScroll:true});}}
    if(event.type==='focus-document-layout-trigger'&&isSurface){
      const trigger=diffSurface?document.querySelector('.frozen-change-reader .document-diff-head [aria-haspopup="menu"]'):$('document-more');
      trigger?.focus({preventScroll:true});
    }
    if(event.type==='settings'&&event.projectId===ui.project?.id){
      workspace.inheritSettings(event.workspace);
      {const shared=workspace.snapshot();workspaceScope.settingsKey=JSON.stringify([{fontSize:shared.fontSize,conversationFontSize:shared.conversationFontSize,readingWidth:shared.readingWidth},event.projectSettings??ui.projectSettings]);}
      if(event.projectSettings)ui.projectSettings={focusMode:event.projectSettings.focusMode===true};
    }
    if(event.type==='project'&&!isSurface&&workspaceScope.role==='shell')void activateProject(event.projectId);
    if(event.type==='open-settings'&&workspaceScope.role==='shell')window.dispatchEvent(new CustomEvent('nozeli-open-settings',{detail:event.section}));
    if(event.type==='tree-recovery-state'&&event.projectId===ui.project?.id&&event.viewId===workspaceScope.viewId){applyTreeRecoveryState(event.state);return;}
    if(event.type==='document-missing'&&event.projectId===ui.project?.id&&event.viewId===workspaceScope.viewId){
      window.clearTimeout(ui.timer);window.clearTimeout(ui.maxTimer);ui.sourceMissing=true;
      scheduleDocumentPublish();
      if(ui.file){ui.file.diskPresent=false;ui.file.sourceChanged=true;}
      $('file-path-notice').hidden=false;$('file-path-notice-text').textContent='文件已移到回收站。当前编辑器和未发送备注保留，只读；恢复原文件后点击继续编辑。';recoverResourceButton.hidden=false;
    }
    if(event.type==='document-renamed'&&event.projectId===ui.project?.id&&event.viewId===workspaceScope.viewId){
      const from=ui.file?.relPath;
      workspaceScope.relPath=event.relPath;
      workspaceScope.resourceId='document:'+event.relPath;workspaceScope.documentKey=ui.project.id+'\0'+workspaceScope.resourceId;
      $('reader').dataset.documentKey=workspaceScope.documentKey;
      if(ui.file&&from){ui.file.relPath=event.relPath;openFilesState.paths=openFilesState.paths.map(path=>path===from?event.relPath:path);workspace.remapFiles(from,event.relPath);if(ui.frozenNote?.relPath===from)ui.frozenNote.relPath=event.relPath;$('file-path').textContent=event.relPath;$('subject-title').textContent=event.relPath.split('/').pop();document.title=event.relPath;renderFileTabs();}
    }
    if(event.type==='transfer-hold'){
      if(event.held && (projectComposing()||managedReviewComposing()))return;
      treeTransferHeld=Boolean(event.held);
      $('app').inert=treeTransferHeld&&!ui.sourceMissing&&!treeRecoveryState;
      $('documents').inert=Boolean(ui.sourceMissing||treeRecoveryState);
    }
    if(event.windowId){
      workspaceScope.windowId=event.windowId;
      const windowButton=$('document-window-toggle');
      if(windowButton)updateDocumentWindowButton(windowButton);
      if(diffSurface)document.querySelector('.frozen-change-reader .document-diff-head')?.classList.toggle('nozeli-draggable',event.windowId!=='main'&&!usesNativeWindowChrome());
      beside.diffHost?.querySelector('.document-comparison-header')?.classList.toggle('nozeli-draggable',event.windowId!=='main'&&!usesNativeWindowChrome());
    }
    if(event.type==='open-file' && !isSurface && event.projectId){
      void (async()=>{
        await requireProjectSwitch(activateProject(event.projectId));
        return enqueue(async()=>{
          if(ui.project?.id!==event.projectId||projectSwitches.pending())return {ok:false,error:{code:'PROJECT_SWITCH_SUPERSEDED',message:'项目已切换，文件未打开。'}};
          const layout=workspaceGroups.snapshot(),find=node=>node?.kind==='group'?(node.activeViewId===event.sourceViewId?node.id:null):node?.kind==='split'?(find(node.first)||find(node.second)):null,groupId=find(layout?.mainRoot)||layout?.detached.map(w=>find(w.root)).find(Boolean)||workspaceGroups.activeGroup();
          return workspaceGroups.command({type:'open',groupId,view:{kind:'document',relPath:event.relPath,documentSource:event.documentSource||{type:'project'},viewState:event.view}});
        });
      })().catch(showFailure);
    }
    if(event.type==='history-refresh'&&isSurface&&workspaceScope.kind==='history'&&event.projectId===ui.project?.id){void window.__workspaceOpenHistory?.(event.report);}
    if(event.type==='report' && !isSurface){
      const report=event.report||event;
      const projectId=report.projectId||ui.project?.id;
      void (async()=>{
        if(projectId)await requireProjectSwitch(activateProject(projectId));
        return enqueue(()=>{
          if(ui.project?.id!==projectId||projectSwitches.pending())return {ok:false,error:{code:'PROJECT_SWITCH_SUPERSEDED',message:'项目已切换，报告未打开。'}};
          return workspaceGroups.open({kind:report.kind==='diff'?'diff':report.history?'history':'report',resourceId:report.id||report.objectId||crypto.randomUUID(),viewState:report.kind==='diff'?{target:report.target,title:report.title}:{report}});
        });
      })().catch(showFailure);
    }
  });
  if(isSurface)document.addEventListener('keydown',event=>{if(event.defaultPrevented||event.isComposing)return;const numbered=(event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&/^[1-9]$/.test(event.key),cycle=event.key==='F6'&&!event.ctrlKey&&!event.metaKey&&!event.altKey;if(!numbered&&!cycle)return;event.preventDefault();event.stopImmediatePropagation();void invoke('workspace.control',{type:'group-focus',projectId:workspaceScope.projectId,viewId:workspaceScope.viewId,...(numbered?{index:Number(event.key)-1}:{direction:event.shiftKey?-1:1})});},true);
  if(isSurface)document.addEventListener('workspace-action',event=>{const command={...event.detail.command};if(['split','maximize','closeGroup'].includes(command.type))command.groupId=workspaceScope.groupId;if(['detach','close','closeContent'].includes(command.type))command.viewId=workspaceScope.viewId;void invoke('workspace.control',{type:'workspace-action',projectId:workspaceScope.projectId,viewId:workspaceScope.viewId,command});});
  let relayPaneInput=false;
  if(isSurface){window.nozeli.subscribe('workspace.control',event=>{if(event.type==='pane-resize-session')relayPaneInput=event.active===true;});for(const type of ['pointermove','pointerup','pointercancel','keydown'])window.addEventListener(type,event=>{if(!relayPaneInput||type==='pointermove'&&!event.buttons||type==='keydown'&&event.key!=='Escape')return;void invoke('workspace.control',{type:'pane-pointer',projectId:workspaceScope.projectId,eventType:type==='keydown'?'pointercancel':type,buttons:event.buttons,clientX:event.clientX,clientY:event.clientY});},true);}
  async function applyDocumentEvent(event) {
    if (isDocumentMirror) return;
    if (!ownsDocumentEvent(event) || ui.file?.relPath !== event.relPath || ui.file.kind !== 'text') return;
    if (!event.changes || typeof event.text !== 'string' || !event.authorship || !ui.editor?.adapter.applyRemoteChanges) return;
    if (ui.composing) { ui.pendingDocumentEvents.push(event); return; }
    if (event.digest === ui.baseDigest) return;
    if (event.beforeDigest !== ui.baseDigest) {
      workspace.toast('文档版本与当前工作面不一致；已保留你的输入，请查看修改记录。');
      return;
    }
    const adapter = ui.editor.adapter;
    let rebased;
    try { rebased = rebaseDocumentEvent({ before: ui.lastSavedText, current: adapter.getText(), transactions: ui.anchorTransactions, event }); }
    catch (error) { workspace.toast('Agent 修改未覆盖当前输入：' + error.message); return; }
    adapter.applyRemoteChanges(rebased.remote);
    ui.baseDigest = ui.file.digest = event.digest;
    ui.materialDigest = ui.file.materialDigest = event.materialDigest;
    ui.lastSavedText = ui.file.text = event.text;
    ui.file.draft = null; ui.file.sourceChanged = false; ui.file.diskPresent = true;
    ui.file.authorship = event.authorship;
    ui.anchorTransactions = rebased.pending.empty ? [] : [rebased.pending];
    ui.dirty = !rebased.pending.empty;
    authorship.saved(event.authorship, event.text);
    if (ui.dirty) authorship.changed({ before: event.text, text: adapter.getText(), changes: rebased.pending });
    else {
      textSaves.cancel();
      clearFailure(); setStatus('saved', '已保存 · Agent 修改已合入');
    }
    renderFileTabs();
    markdownWorkspace.refresh();
    await refreshNotes();
  }
  window.nozeli.subscribe('document', event => { void enqueue(() => applyDocumentEvent(event)); });
  async function openManaged(report) {
    if (!isSurface) { const {isCurrent,...material}=report;return workspaceGroups?.open({kind:report.history?'history':'report',resourceId:report.id||report.objectId||crypto.randomUUID(),viewState:{report:material}}); }
    if (workspaceScope.kind === 'conversation' || (workspaceScope.kind === 'report' && report.history)) {
      const {isCurrent,...material}=report;
      if((isCurrent&&!isCurrent())||(report.projectId&&report.projectId!==ui.project?.id))return {ok:false,error:{message:'项目已切换，原报告未打开。'}};
      return invoke('workspace.control',{type:'report',projectId:ui.project?.id,report:{...material,projectId:ui.project?.id}});
    }
    return enqueue(async () => {
      if(report.projectId&&report.projectId!==ui.project?.id)return {ok:false,error:{message:'项目已切换，原报告未打开。'}};
      if(report.isCurrent&&!report.isCurrent())return {ok:false};
      const flushed = await flushNow();
      if (!flushed.ok) return flushed;
      if(report.projectId&&report.projectId!==ui.project?.id||report.isCurrent&&!report.isCurrent())return {ok:false};
      await destroySurface();
      ui.file = null;
      const {isCurrent,...material}=report;ui.managedReport = material;
      renderFileTabs();
      $('close-subject').hidden = false;
      workspace.revealContent();
      $('file-section-label').textContent = report.attention ? '待办' : '文件';
      $('empty').hidden = true;
      $('managed-doc').hidden = false;
      $('managed-doc').textContent = report.text || '';
      $('file-path').textContent = report.attention ? '待办详情 · 仅处理原事项' : report.history ? (report.historyMode==='offline'?'离线历史':'历史报告')+' · 原版本只读 · 原件保留' : report.objectId ? '外置报告 · 原件保留' : '报告';
      $('subject-title').textContent = report.title || '报告';
      $('save-status').dataset.state = 'idle';
      $('save-status').textContent = report.attention ? '不修改主对话草稿' : report.historyError ? '读取失败 · 原记录保留' : report.history ? '只读 · 可另存到项目目录' : report.objectId ? '可另存到项目目录' : report.writtenBack === false ? '未写回源文件' : report.writtenBack === true ? '源文件有变化' : '写回未核验';
    });
  }
  if(workspaceScope.role!=='detached')agentPanel=mountAgent({invoke,getProjectId:()=>ui.project?.id??null,isDemoProject:()=>ui.project?.demo||ui.project?.source==='demo-fixture',toast:text=>workspace.toast(text),attachment:()=>ui.managedReport || ui.file?.kind!=='text'?null:ui.file.relPath,openManaged,openFrozenChange,onMessages:applyAgentMessages,
    openProjectFile:target=>target.projectId===ui.project?.id?openMarkdownTarget(target):null,
    openExternal:url=>invoke('links.openExternal',{url}).then(result=>{if(!result.ok)workspace.toast(result.error.message);}),
  });
  const conversationErrors=new Map();
  function refreshConversationLauncher(){const button=$('workspace-open-conversation'),error=conversationErrors.get(ui.project?.id),hint=error?'对话 · 连接异常：'+(error.message||''):(ui.project?.id?'打开当前项目对话':'请先打开项目');button.disabled=!ui.project?.id;button.dataset.state=error?'error':'';setUiHint(button,hint);button.setAttribute('aria-label',hint);}
  const terminalButton=$('workspace-open-terminal');
  let openingTerminal=false;
  setActionButton(terminalButton,'terminal',{label:'终端',text:''});
  function refreshTerminalLauncher(){terminalButton.disabled=!ui.project?.id||openingTerminal;}
  terminalButton.hidden=workspaceScope.role!=='shell';
  window.addEventListener('nozeli-project-change',refreshTerminalLauncher);
  terminalButton.addEventListener('click',async()=>{
    const projectId=ui.project?.id;if(!projectId||openingTerminal)return;
    openingTerminal=true;refreshTerminalLauncher();
    try{const result=await invoke('project-terminal.open',{projectId,groupId:workspaceGroups.activeGroup()});if(!result.ok)throw Error(result.error?.message||'无法打开终端');}
    catch(error){workspace.toast(error.message);}
    finally{openingTerminal=false;refreshTerminalLauncher();}
  });
  refreshTerminalLauncher();
  if(workspaceScope.role==='shell')mountLocalResourceStore($('workspace-store'),{invoke,getProjectId:()=>ui.project?.id,openAnalysis:()=>adminAgent.openSkillAnalysis()});
  const websiteButton=$('workspace-open-website');
  setActionButton(websiteButton,'web',{label:'打开网站',text:''});
  if(workspaceScope.role==='shell')websiteButton.addEventListener('click',()=>{if(!ui.project?.id){workspace.toast('请先打开项目，再打开网站。');return;}const projectId=ui.project.id,dialog=document.createElement('dialog'),form=document.createElement('form'),heading=document.createElement('h2'),input=document.createElement('input'),error=document.createElement('p'),cancel=document.createElement('button'),open=document.createElement('button');heading.textContent='打开网站';input.type='text';input.placeholder='https://example.org';input.setAttribute('aria-label','网站地址');input.required=true;input.style.width='100%';cancel.type='button';cancel.textContent='取消';open.type='submit';open.textContent='打开';error.setAttribute('role','alert');form.append(heading,input,error,cancel,open);dialog.append(form);document.body.append(dialog);const finish=()=>{dialog.close();dialog.remove();};cancel.onclick=finish;dialog.oncancel=event=>{event.preventDefault();finish();};form.onsubmit=async event=>{event.preventDefault();if(ui.project?.id!==projectId){error.textContent='项目已切换，请重新打开网址。';return;}open.disabled=true;try{await workspaceGroups.open({kind:'web',url:input.value});finish();}catch(failure){error.textContent=failure.message;open.disabled=false;}};dialog.showModal();input.focus();});
  else websiteButton.hidden=true;
  setActionButton($('workspace-open-conversation'),'discuss',{label:'打开当前项目对话',text:''});
  const conversationFailure=document.createElement('dialog');conversationFailure.setAttribute('aria-label','对话连接异常');conversationFailure.id='conversation-connection-error';
  const connectionTitle=document.createElement('h2'),connectionReason=document.createElement('p'),retryConversation=document.createElement('button'),connectionDetails=document.createElement('button'),closeConnection=document.createElement('button');
  connectionTitle.textContent='暂时无法打开对话';connectionReason.setAttribute('role','alert');retryConversation.textContent='重试连接';connectionDetails.textContent='连接与历史…';closeConnection.textContent='关闭';
  conversationFailure.append(connectionTitle,connectionReason,retryConversation,connectionDetails,closeConnection);document.body.append(conversationFailure);
  closeConnection.onclick=()=>conversationFailure.close();retryConversation.onclick=()=>{conversationFailure.close();$('workspace-open-conversation').click();};connectionDetails.onclick=()=>{conversationFailure.close();window.dispatchEvent(new Event('nozeli-agent-details'));};
  function showConversationFailure(error){if(workspaceScope.role!=='shell')return;connectionReason.textContent=error?.message||'会话连接不可用，草稿保留。';if(!conversationFailure.open)conversationFailure.showModal();}
  window.nozeli.subscribe('workspace.control',event=>{if(event.type==='conversation-unavailable'){conversationErrors.set(event.projectId,event.error);if(event.projectId===ui.project?.id){refreshConversationLauncher();if(isConversation&&!event.retained){$('composer').disabled=true;$('send-message').disabled=true;}else if(!isConversation&&!event.retained)showConversationFailure(event.error);}}});
  $('workspace-open-conversation').addEventListener('click',async()=>{const projectId=ui.project?.id;if(!projectId)return;const button=$('workspace-open-conversation');button.disabled=true;try{const result=await invoke('workspace.control',{type:'conversation-action',projectId,action:'open',groupId:workspaceGroups.activeGroup()});if(!result.ok)showConversationFailure(result.error);else conversationErrors.delete(projectId);}catch(error){showConversationFailure(error);}finally{refreshConversationLauncher();}});
      const externalOpen=workspaceScope.role==='shell'?mountExternalOpen({invoke,subscribe:window.nozeli.subscribe,ready:()=>window.__nozeliReady===true,toast:message=>workspace.toast(message),openTarget:async target=>{
        await actions;
        if(projectComposing()||managedReviewComposing()||projectSwitches.pending())throw Object.assign(Error('当前输入或项目切换尚未完成，已保留请求。'),{code:'OPEN_INPUT_BUSY'});
        if(ui.project?.id!==target.projectId){const result=await activateProject(target.projectId);if(!result?.ok)throw Object.assign(Error(result?.error?.message||'项目切换未完成。'),{code:result?.error?.code||'OPEN_PROJECT_BLOCKED'});}
        if(ui.project?.id!==target.projectId||!projectReady)throw Object.assign(Error('原项目尚未就绪。'),{code:'OPEN_PROJECT_BLOCKED'});
        if(target.relPath){const result=await openFile(target.relPath);if(result?.ok===false)throw Object.assign(Error(result.error?.message||'文件未能打开。'),{code:result.error?.code||'OPEN_NOT_DISPLAYABLE'});}
        await workspaceGroups.flushBounds();
      }}):null;
      mountExternalDisplay({invoke,subscribe:window.nozeli.subscribe,snapshot:async()=>{
        await actions;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const blocked=projectComposing()||managedReviewComposing()||projectSwitches.pending()||ui.viewBlocked||ui.sourceMissing||ui.conflict||ui.documentHolds.size||ui.file?.treeRecoveryRetained||[...document.querySelectorAll('dialog[open],[aria-modal="true"]')].some(node=>node.getClientRects().length>0);
        if(!window.__nozeliReady||!projectReady||blocked)throw Object.assign(Error('文档输入、恢复保护或窗口显示尚未完成。'),{code:'OPEN_UNCONFIRMED'});
        if(workspaceScope.role==='shell')return {ready:true,projectId:ui.project?.id,relPath:null};
        const file=ui.file,mounted=file?.kind==='text'?ui.editor:['word','sheet','ppt'].includes(file?.kind)?ui.word:['pdf','image'].includes(file?.kind)?ui.pdf:null;
        if(!isSurface||workspaceScope.kind!=='document'||isReviewDocument||isDocumentMirror||!file?.diskPresent||!mounted||!$('unsupported').hidden)throw Object.assign(Error('原文件尚未成功挂载到实际文档面。'),{code:'OPEN_NOT_DISPLAYABLE'});
        const sha=async text=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
        const editor=ui.editor,projectId=ui.project?.id,text=file.kind==='text'?editor.adapter.getText():null;
        const draftDigest=file.draft?await sha(file.draft.text):null,textDigest=text===null?null:await sha(text);
        if(file!==ui.file||projectId!==ui.project?.id||file.kind==='text'&&(editor!==ui.editor||text!==ui.editor.adapter.getText())||projectComposing()||ui.viewBlocked||ui.documentHolds.size)throw Object.assign(Error('生成显示确认期间内容已变化，已保留原编辑。'),{code:'OPEN_DISPLAY_CHANGED'});
        return {ready:true,projectId,relPath:file.relPath,kind:file.kind,digest:file.digest,materialDigest:file.materialDigest??null,draftDigest,textDigest,dirty:Boolean(ui.dirty||ui.wordDirty)};
      }});
      window.__nozeliReady = false;
      async function restoreLast() {
        await authorship.ready;
        if(workspaceScope.treeRecovery)applyTreeRecoveryState(workspaceScope.treeRecovery);
        await invoke('workspace.ready', {});
        if(workspaceScope.role==='detached'){const opened=await invoke('project.open',{projectId:workspaceScope.projectId});if(!opened.ok)throw Error(opened.error.message);ui.project=opened.value.project;await workspaceGroups.bindProject(workspaceScope.projectId);return;}
        if(isSurface){
          const activated = await activateProject(workspaceScope.projectId);
          // Say what failed. "Content never loaded" alone gives the user nothing to act on.
          const notLoaded = (reason, code) => Object.assign(new Error('原项目内容未能载入：' + reason), { code });
          if (!activated?.ok) throw notLoaded(activated?.error?.message || '项目未能激活。', activated?.error?.code || 'PROJECT_SWITCH_FAILED');
          if (ui.project?.id !== workspaceScope.projectId) throw notLoaded('项目未能激活。', 'PROJECT_NOT_LOADED');
          if (ui.viewBlocked) throw notLoaded('视图未能读取，未覆盖已保存的工作区。', 'VIEW_UNREADABLE');
          if (workspaceScope.kind === 'document' && ui.file?.relPath !== workspaceScope.relPath) {
            const failure = restoredDocumentOpen?.relPath === workspaceScope.relPath ? restoredDocumentOpen.error : null;
            throw notLoaded(failure?.code === 'NOT_FOUND' ? '上次打开的文件已不存在（' + workspaceScope.relPath + '）。' : failure?.message || '上次打开的文档未能打开（' + workspaceScope.relPath + '）。', failure?.code || 'DOCUMENT_NOT_LOADED');
          }
          const snapshot=await invoke('workspace.snapshot',{projectId:workspaceScope.projectId});
          const view=snapshot.ok?snapshot.value.layout.views[workspaceScope.viewId]:null;
          if(view?.viewState?.report&&!view.viewState.report.todoId){if(view.kind==='history'&&window.__workspaceOpenHistory)await window.__workspaceOpenHistory(view.viewState.report);else await openManaged(view.viewState.report);}
          if(view?.viewState?.report?.todoId)await window.__workspaceOpenTodo?.(view.viewState.report.todoId);
          if(view?.kind==='diff'&&view.viewState?.target)await openFrozenChange(view.viewState.target);
          if(workspaceScope.treeRecovery)applyTreeRecoveryState(workspaceScope.treeRecovery);
          const ready=await invoke('workspace.ready', {contentReady:true});
          if(!ready.ok)throw new Error(ready.error?.message||'工作面初始化未完成');
          return;
        }
        // Starting without an active project is intentional; never reconnect implicitly.
        await renderRecent();
        $('composer').disabled = true;
        $('context-bar').textContent = '未打开项目';
        refreshConversationLauncher();
      }
      const runRestore = () => restoreLast()
        .catch(async (error) => {
          // A load failure is not a save failure: keep the real reason, and leave a way out.
          showFailure(error, { caption: '载入失败', exportDraft: Boolean(ui.file) });
          if (!isSurface) return;
          restoreRetry = runRestore;
          if (workspaceScope.kind === 'document') $('close-subject').hidden = false;
          if(diffSurface&&!frozenChangeReader.active){
            const close=document.createElement('button');close.type='button';close.textContent='关闭对比';
            close.addEventListener('click',()=>void diffWorkspaceAction({type:'closeContent',viewId:workspaceScope.viewId}).catch(showFailure));
            $('documents').prepend(close);
          }
          // Terminal init failure: the host keeps the error and this surface stays
          // business-not-ready, while session.flush can still retain real content.
          try {
            const reported = await invoke('workspace.ready', {contentFailed:true, error:{code:error?.code || 'SURFACE_INIT_FAILED', message:error?.message || '工作面初始化未完成'}});
            if (!reported.ok) workspace.toast('初始化失败状态未登记：' + (reported.error?.message || error?.message));
          } catch (reportError) { workspace.toast('初始化失败状态未登记：' + (reportError?.message || error?.message)); }
        })
        .finally(() => { window.__nozeliReady = true; if(externalOpen)void externalOpen.drain(); });
      runRestore();
}
