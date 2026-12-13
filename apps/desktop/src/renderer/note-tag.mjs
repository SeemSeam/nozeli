import {mountLocalWindow,ensureLocalWindowLayer,viewportWindowEnvironment,defaultLocalWindowView} from './local-window.mjs';
import {createLocalWindowView} from './local-window-view.mjs';
import {sourcePageWindowEnvironment} from './source-page-window-environment.mjs';
const tagWindows = new Set();
const tagSessions = new Map();
function sessionId(path, id) {
  return JSON.stringify([window.__workspaceScope?.projectId,window.__workspaceScope?.viewId,path,id]);
}
// Floating discussions outlive virtualized text widgets. Refresh location
// without replacing the transcript or touching the draft.
export function updateDiscussionLocation(path, id, resolution) {
  tagSessions.get(sessionId(path, id))?.root.updateLocation(resolution);
}
const tagMounts = new Set();
function sourceMarker(key,fallback){
  const session=tagSessions.get(key);
  if(!session)return fallback;
  const visible=node=>node?.isConnected&&node.querySelector('.note-index')?.getBoundingClientRect().width>0;
  if(visible(session.marker))return session.marker;
  for(const marker of session.markers)if(visible(marker))return marker;
  return session.marker?.isConnected?session.marker:fallback;
}
export async function disposeTagWindows(annotationId) {
  await Promise.all([...tagMounts]);
  for (const [key, session] of tagSessions) {
    if (annotationId && session.id !== annotationId) continue;
    await session.root.localWindow?.dispose();
    session.dispose();tagSessions.delete(key);
  }
}
export async function flushTagWindows() { await Promise.all([...tagMounts]); await Promise.all([...tagWindows].map(window => window.flush())); }
import {setActionButton} from './ui-actions.mjs';
import { renderTagMarkdown, tagMarkdownSummary } from './tag-markdown.mjs';
import { mountAnnotationComposer, describeAnnotationSource } from './annotation-composer.mjs';
import { mountThreadTranscript, threadRounds } from './discussion-thread.mjs';
import { mountCollaborationStatus } from './collaboration-status.mjs';
import { panelButton, panelMenuPosition, observePanelWidth } from './panel-menu.mjs';
import { mountContextMenu } from './context-menu.mjs';
import { bindComposerKeys, composerShortcutHint } from './conversation-composer-keys.mjs';
import { createDiscussionBinding, originalTextPosition } from './note-tag-source.mjs';
// Tags are persistent view projections with two display states: open and closed-summary.
// Compact card contract: ~28px header (number/title/more/collapse, no local font
// control — conversation size stays a global setting), short discussion binding
// with the full source behind <details>, a bounded composer with
// discussion and task actions, status lines only when they carry state, and
// secondary actions (including removal behind confirmation) in the more menu.
const mountedTagCleanups = new Map();
let tagRemovalObserver = null;
function watchTagRemoval(root, cleanup) {
  if (typeof MutationObserver !== 'function' || !document.body) return;
  mountedTagCleanups.set(root, cleanup);
  if (tagRemovalObserver) return;
  tagRemovalObserver = new MutationObserver(() => {
    for (const [tag, dispose] of mountedTagCleanups) {
      if (tag.isConnected) continue;
      mountedTagCleanups.delete(tag);
      dispose();
    }
    if (!mountedTagCleanups.size) {
      tagRemovalObserver.disconnect();
      tagRemovalObserver = null;
    }
  });
  tagRemovalObserver.observe(document.body, { childList: true, subtree: true });
}

// One card-action menu per document, built on the shared context-menu shell.
// Triggers carry [data-tag-more]; the conversation-wide right-click menu
// (conversation-font.mjs) keeps its own [data-chat-more]/[data-chat-font] path.
let cardMenu = null;
function tagCardMenu(doc = globalThis.document) {
  if (!cardMenu) cardMenu = mountContextMenu({
    id: 'tag-card-menu', label: '标签操作',
    onClose: () => doc.querySelectorAll('[data-tag-more]').forEach(button => button.setAttribute('aria-expanded', 'false')),
    onError: error => console.warn('标签操作失败：', error?.message || error),
  });
  return cardMenu;
}

// Per-instance ids: the same annotation can project into several cards.
let tagSourceSeq = 0;


export function makeAnchorTag({ id, ordinal, kind, text, replyText = '', replyAvailability, readReply, replyEntries = [], status = '', open = true, anchorDrift = false, resolution, history = [], draftText = '', anchor = {}, originAnchor, material = {}, relPath = '', displayLocation, information, materialDigest, executeStatus = '', anchorKind = '', projectId: tagProjectId = '' }, { draw, filePath = () => '', sourceText = () => '', remove, save, execute = null, confirmTask = message => window.confirm(message), legacyView = () => null, onDraft, onOpen, autoEdit = () => false, inline = false, readOnly = false, annotationNavigation } = {}) {
  const sessionKey = sessionId(relPath || filePath(), id);
  const existing = !inline && tagSessions.get(sessionKey);
  if (existing) {
    existing.root.updateReadOnly(readOnly);
    const marker = document.createElement('span');marker.className=existing.root.className;marker.dataset.annotation=id;
    if(existing.root.dataset.anchorKind)marker.dataset.anchorKind=existing.root.dataset.anchorKind;
    const button=document.createElement('button');button.type='button';button.className='note-index';button.textContent=String(ordinal);button.setAttribute('aria-label',`打开标签 ${ordinal}`);
    button.addEventListener('click',()=>{existing.marker=marker;existing.root.openWindow(button);});marker.append(button);existing.marker=marker;
    existing.markers = new Set([...existing.markers].filter(node=>node.isConnected));existing.markers.add(marker);
    for (const method of ['updateAnchor','updateConversation','relayout','fitConversation','updateExecuteStatus','refreshNote']) marker[method]=(...args)=>existing.root[method]?.(...args);
    marker.setOrdinal=value=>{button.textContent=String(value);existing.root.setOrdinal(value);};
    Object.defineProperty(marker,'localWindow',{get:()=>existing.root.localWindow});
    if(kind!=='note')existing.root.updateConversation?.({text,replyText,replyAvailability,readReply,replyEntries,status,history,anchor,originAnchor,material,anchorKind,resolution,anchorDrift,information,materialDigest,displayLocation});
    return marker;
  }
  const conversation = kind !== 'note';
  let pending = status === 'pending' || status === 'accepted-awaiting-reply';
  const root = document.createElement('span');
  root.className = `note-anchor tag-${kind}${status === 'followup' ? ' tag-followup' : ''}`;
  root.classList.toggle('tag-inline', inline);
  root.dataset.annotation = id;
  const index = document.createElement('button');
  index.type = 'button'; index.className = 'note-index';
  index.textContent = String(ordinal);
  index.setAttribute('aria-label', `打开${kind === 'note' ? '备注' : '对话'} ${ordinal}`);
  const card = document.createElement('span'); card.className = 'note-projection'; card.hidden = false;
  card.classList.add('tag-chat-window');
  card.classList.toggle('tag-discussion', conversation);
  let collapsed = !open, controller = null, layoutDisposed = false, requestedOpen = false;
  let composer = null;
  const scope = globalThis.window?.__workspaceScope || {};
  const key = {projectId:scope.projectId,projectInstanceId:scope.projectId,ownerKind:'annotation',ownerId:JSON.stringify({id,relPath:relPath || filePath(),documentSource:scope.documentSource || {type:'project'}}),surfaceId:scope.viewId || scope.windowId || scope.role || 'shell'};
  const oldView = legacyView(id);
  card.classList.toggle('is-collapsed', collapsed);
  index.setAttribute('aria-expanded', String(open));
  const head = document.createElement('span'); head.className = 'note-projection-head';
  const disposeHeader = observePanelWidth(head);
  const initialDraft = kind === 'note' && status && typeof status === 'object' ? status.value : conversation && status !== 'draft' ? draftText : text || '';
  // The number, menu and discussion preview share one disclosure.
  const sourceId = `tag-source-${String(id).replace(/[^\w-]/g, '')}-${++tagSourceSeq}`;
  const cardNumber = document.createElement('button');
  cardNumber.type = 'button'; cardNumber.className = 'tag-ordinal';
  cardNumber.textContent = String(ordinal);
  cardNumber.title = '查看来源';
  cardNumber.setAttribute('aria-label', `查看${kind === 'note' ? '备注' : '对话'} ${ordinal} 的来源`);
  cardNumber.setAttribute('aria-controls', sourceId);
  cardNumber.setAttribute('aria-expanded', 'false');
  const content = document.createElement('span'); content.className = 'note-projection-content';
  const sourceChange=document.createElement('span');sourceChange.className='note-source-change';
  const renderAdvisory=()=>{const label=anchorKind==='file'?'':resolution?.advisory||(resolution?.anchor===null?'原位置未找到':anchorDrift?'位置可能偏移':'');sourceChange.textContent=label;sourceChange.hidden=!label;sourceChange.title=label?'查看来源以核对原位置；重新定位为可选。':'';};
  renderAdvisory();
  const displayText = () => {
    if (kind === 'note') return initialDraft || '（无文字）';
    const entries = history.length ? history : [{ question: text, reply: replyText, status }];
    return entries.map(entry => {
      const question = entry.question || '（未填写）';
      if (entry.reply) return `问题：${question}\n回复：${entry.reply}`;
      if (entry.status === 'pending' || entry.status === 'accepted-awaiting-reply') return `问题：${question}\n等待前台回复…`;
      if (entry.status === 'failed') return `问题：${question}\n回复失败，请重试。`;
      return question;
    }).join('\n\n');
  };
  content.textContent = tagMarkdownSummary(displayText());
  const close = document.createElement('button'); close.type = 'button'; close.className = 'tag-close';
  close.setAttribute('aria-label', `关闭${kind === 'note' ? '备注' : '对话'} ${ordinal}`);
  const focusCard = () => {
    const scope = root.closest('.cm-scroller, #markdown-preview-scroll, .reader-scroll, .monaco-editor') || root.parentElement;
    scope?.querySelectorAll('.note-anchor.is-focused').forEach(node => node.classList.remove('is-focused'));
    root.classList.add('is-focused');
  };
  const disposeLayout = () => {
    if (layoutDisposed) return;
    layoutDisposed = true; windowWatch?.disconnect(); windowWatch = null; disposeAgentModel(); renderThread?.disposeOriginalReaders?.(); composer?.dispose(); disposeHeader(); tagWindows.delete(controller);
  };
  const fitConversation = () => { if (!layoutDisposed) { autoGrow(); controller?.update(); } };
  // Content-sized composer: empty is one ~32px row, real multiline text grows
  // the textarea (bounded by CSS at ~4 lines, then it scrolls). Height follows
  // only actual content, so an async reply re-render never shrinks a draft.
  const editor = document.createElement('textarea'); editor.className = 'tag-editor'; editor.rows = 1;
  editor.setAttribute('aria-label', kind === 'note' ? '编辑本地备注' : '继续讨论');
  // scrollHeight is 0 while detached — never pin a bogus height then.
  const autoGrow = () => { binding?.syncDraft(); editor.style.height = 'auto'; const box = editor.scrollHeight; if (box > 0) editor.style.height = box + 'px'; };
  let editing = false, draftValue = initialDraft;
  editor.addEventListener('input', () => {
    draftValue = editor.value;
    autoGrow();
    if (kind === 'note' || status === 'draft') content.textContent = tagMarkdownSummary(draftValue || (kind === 'note' ? '（无文字）' : '（未发送）'));
    if (!conversation) renderTagMarkdown(noteBody, draftValue || '（无文字）');
    onDraft?.(id, draftValue);
  });
  const focusEditor = () => { if (editor.isConnected) editor.focus(); else queueMicrotask(() => { if (editor.isConnected && editing) editor.focus(); }); };
  const canFollowup = conversation && status !== 'draft';
  const composerRow = document.createElement('span'); composerRow.className = 'tag-composer discussion-composer';
  const composerStatus = document.createElement('span'); composerStatus.className = 'discussion-composer-status';
  const composerActions = document.createElement('span'); composerActions.className = 'discussion-composer-actions';
  const submit = document.createElement('button'); submit.type = 'button'; submit.className = 'tag-send';
  setActionButton(submit, kind === 'note' ? 'save' : 'send', {label: kind === 'note' ? '保存本地备注，不发送' : (canFollowup ? '发送续问' : '发送讨论')});
  submit.disabled = readOnly || (conversation && pending);
  composerRow.append(editor, composerStatus, composerActions);
  const delivery = document.createElement('span'); delivery.className = 'tag-delivery'; delivery.setAttribute('role', 'status'); delivery.hidden = true;
  const executeStatusLine = document.createElement('span'); executeStatusLine.className = 'tag-execute-status'; executeStatusLine.setAttribute('role', 'status'); executeStatusLine.hidden = !executeStatus;
  composerStatus.append(delivery, executeStatusLine);
  const syncComposerVisibility = () => {
    composerStatus.hidden = delivery.hidden && executeStatusLine.hidden;
    composerRow.hidden = composerActions.hidden && composerStatus.hidden;
  };
  const setDelivery = value => { delivery.textContent = value || ''; delivery.hidden = !delivery.textContent; syncComposerVisibility(); };
  // Same footer as the Worker window: the frontdesk model entry sits on the
  // left, send on the right, and transient status owns its own line. Opening a
  // tag only READS state and never connects an Agent; a switch is admitted by
  // the host only for this existing discussion tag on this document.
  const composerProject = () => tagProjectId || window.__workspaceScope?.projectId || '';
  let agentModel = null, stopAgentEvents = null, windowWatch = null;
  const disposeAgentModel = () => { stopAgentEvents?.(); stopAgentEvents = null; agentModel?.dispose(); agentModel = null; };
  // The window shell collapses or hides without a callback; its own marks on
  // the node are the source of truth for "shown".
  const agentWindowShown = () => { const node=controller?.node; return Boolean(node) && !node.hidden && !node.classList.contains('is-collapsed'); };
  // The host decides read-only for a whole surface (document lease, review or
  // historical documents). Its mark in the scope keeps the entry in step with
  // what the host will actually admit.
  const surfaceReadOnly = () => window.__workspaceScope?.readOnly === true;
  // One watcher per tag window, alive as long as the window: removing the entry
  // must not stop it from noticing that the window is shown again.
  const watchAgentWindow = () => {
    if (windowWatch || inline || !controller || typeof MutationObserver !== 'function') return;
    windowWatch = new MutationObserver(() => {
      // One collapsed state drives transcript, composer and entry. The shell's
      // own control changes only the shell, so the tag follows it here.
      const shellExpanded=!controller.node.classList.contains('is-collapsed');
      if (!shellExpanded || controller.node.hidden) annotationNavigation?.closed(id);
      if(shellExpanded!==!collapsed){ if(layoutDisposed)return; setOpen(shellExpanded,false); if(!readOnly)onOpen?.(id,shellExpanded); return; }
      const want=!readOnly&&!collapsed&&agentWindowShown()&&!surfaceReadOnly();
      if(want!==Boolean(agentModel)) syncAgentModel();
    });
    windowWatch.observe(controller.node, {attributes:true, attributeFilter:['hidden','class']});
  };
  // The entry exists only while this tag window is shown and writable. It
  // follows the tag's own project and host state changes, like the Worker.
  const syncAgentModel = () => {
    if (inline || layoutDisposed || !controller) return;
    if (!conversation || readOnly || surfaceReadOnly() || collapsed || !agentWindowShown()) { disposeAgentModel(); return; }
    if (agentModel) { agentModel.update({model:true}); return; }
    // The entry needs the real host channel; stub pages carry only identity.
    if (!composerProject() || typeof window.nozeli?.invoke !== 'function') return;
    agentModel = mountCollaborationStatus({
      root: composerActions, workTarget: 'frontdesk',
      current: () => ({ projectId: composerProject() }),
      call: async (op, p, projectId) => {
        // The host verifies this tag on every switch; nothing is stored here.
        const result = await window.nozeli.invoke('managed.' + op, { ...p, projectId, ...(op === 'model.set' ? { annotationId: id } : {}) });
        if (!result.ok) throw Object.assign(Error(result.error.message), { code: result.error.code });
        return result.value;
      },
    });
    // Same placement as the Worker window: the entry leads the action row and
    // the remaining actions (task, send) stay together on the right.
    const entry=composerActions.querySelector('.collaboration-single-agent');
    if(entry)composerActions.insertBefore(entry,composerActions.firstElementChild);
    stopAgentEvents = typeof window.nozeli?.subscribe === 'function' ? window.nozeli.subscribe('agent', event => { if (event?.projectId === composerProject() && event.kind === 'managed-state') agentModel?.update({model:true}); }) : null;
    agentModel.update({model:true});
  };
  setDelivery(pending ? '等待前台回复…' : status === 'failed' ? '回复失败 · 原问题已保留' : '');
  // Keep secondary actions as real buttons for shared menu dispatch.
  // Discussion/task submission stays visible next to the composer.
  const menuActions = document.createElement('span'); menuActions.className = 'tag-menu-actions';
  const executeButton = document.createElement('button'); executeButton.type = 'button'; executeButton.className = 'tag-execute'; executeButton.textContent = '后台任务';
  executeButton.title = '把当前要求与材料直接提交后台；保存备注和打开小窗不派工';
  executeButton.setAttribute('aria-label', `标签 ${ordinal} 的后台任务`);
  executeButton.disabled=readOnly;
  let executing = false;
  executeButton.addEventListener('click', async () => {
    if (readOnly || executeButton.disabled || executing) return;
    if (!execute) { executeStatusLine.textContent = '当前会话不支持后台执行。'; executeStatusLine.hidden = false; syncComposerVisibility(); return; }
    executing = true; executeButton.disabled = true; submit.disabled = true;
    const submitted = conversation ? editor.value : draftValue;
    try {
      if (!submitted.trim()) { setDelivery('请先填写任务要求；不会重复发送上一条内容。'); return; }
      if (conversation) {
        const source = { anchor, material, path: relPath || filePath(), projectId: scope.projectId, generation: scope.generation };
        const connected = card.isConnected;
        if (!await confirmTask('将此标签绑定的材料和当前草稿提交为后台任务？不会另外发送讨论。')) return;
        if (layoutDisposed || readOnly || collapsed || (connected && !card.isConnected) || editor.value !== submitted || anchor !== source.anchor || material !== source.material || (relPath || filePath()) !== source.path || scope.projectId !== source.projectId || scope.generation !== source.generation) {
          setDelivery('来源或草稿已变化，未提交后台任务。');
          return;
        }
      }
      const accepted = await execute(id, submitted);
      if (!accepted?.accepted) { setDelivery('任务未确认接收，输入已保留。'); return; }
      setDelivery('任务已接收，进展与成果见工作栏。');
      if (conversation && accepted.clearDraft!==false && editor.value === submitted) { draftValue='';editor.value='';autoGrow();onDraft?.(id,''); }
    } catch(error) { setDelivery(error?.message || '提交失败，输入已保留'); }
    finally { executing=false;executeButton.disabled=readOnly;submit.disabled=readOnly||(conversation&&pending); }
  });
  const removeButton = document.createElement('button'); removeButton.type = 'button';
  removeButton.className = conversation ? 'tag-remove' : 'tag-delete';
  const paintRemoveButton = (value = ordinal) => {
    if (conversation) { setActionButton(removeButton, 'remove-tag', {label: `移除对话标签 ${value}，保留对话历史`, ...(inline ? {text: '移除标签（保留历史）'} : {})}); removeButton.classList.add('ui-danger'); }
    else setActionButton(removeButton, 'delete', {label: `删除备注 ${value}`});
  };
  paintRemoveButton();
  removeButton.disabled = readOnly;
  removeButton.addEventListener('click', event => { event.stopPropagation(); if (!readOnly) remove?.(id); });
  const editButton = document.createElement('button'); editButton.type = 'button'; editButton.className = 'tag-edit'; setActionButton(editButton, 'edit', {label: '编辑备注'});
  editButton.addEventListener('click', () => openEdit());
  editButton.disabled = readOnly;
  const drawingButton = information?.drawing && draw ? document.createElement('button') : null;
  if (drawingButton) { drawingButton.type = 'button'; drawingButton.className = 'tag-drawing-edit'; setActionButton(drawingButton, 'draw', {label: '编辑涂鸦'}); drawingButton.onclick = () => draw(id); }
  if(conversation&&execute)composerActions.append(executeButton);else menuActions.append(executeButton);
  composerActions.append(submit);
  menuActions.append(editButton);
  if (drawingButton) menuActions.append(drawingButton);
  if (remove) menuActions.append(removeButton);
  const source = document.createElement('details'); source.className = 'tag-source'; source.id = sourceId;
  source.open = false; source.hidden = true;
  const sourceLabel = document.createElement('summary'); sourceLabel.className = 'tag-source-summary';
  const quote = document.createElement('blockquote'); quote.className = 'tag-source-quote';
  const pointNote = document.createElement('span'); pointNote.className = 'tag-source-point';
  const pointContext = document.createElement('blockquote'); pointContext.className = 'tag-source-context';
  source.append(sourceLabel, quote, pointNote, pointContext);
  let projected = resolution?.anchor;
  const handoff = conversation ? document.createElement('span') : null;
  if (handoff) {
    handoff.className = 'tag-source-handoff';
    handoff.textContent = '发送时按这条讨论的原选区取材。文件变化时，材料还可能包含当前定位和对应文字。';
    source.append(handoff);
  }
  // Position anchors never fake a quote: the host's verified label leads, the
  // optional nearby source text is context (clearly labeled), never an excerpt.
  const renderSource = () => {
    const location = information?.location;
    const type = anchorKind || material.kind || location?.kind || '';
    const point = Boolean(material.point || anchor.point || type.endsWith('-point'));
    const fileDiscussion = type === 'file';
    // tag.put binds originAnchor (or material.anchor), never the mapped widget.
    // A display excerpt may even be a region description, not a quotation.
    const original = conversation ? originAnchor || material.anchor || location?.anchor : location?.anchor || material.anchor;
    const path = relPath || (conversation ? material.relPath || material.fileRelPath || '' : filePath());
    const position = fileDiscussion ? {label:'文件讨论'} : location?.label ? location : point && material.pointLabel ? {label:material.pointLabel} : displayLocation || material.displayLocation;
    const textRange = conversation && (type === 'text-selection' || type === 'text-point');
    const digest = conversation ? materialDigest || information?.source?.digest : information?.source?.digest || materialDigest;
    const label = describeAnnotationSource({
      relPath:path, anchor:original || (conversation ? {} : anchor),
      displayLocation:position || (textRange ? {label:originalTextPosition(original, material)} : undefined),
      text:conversation || position || anchorDrift || resolution?.anchor===null ? '' : sourceText(),
      materialDigest:digest,
      sourceDraftDigest:information?.draft?.digest || material.sourceDraftDigest,
    });
    sourceLabel.textContent=conversation && type==='text-selection' ? `原引文 · ${label}` : label;
    if (handoff) handoff.hidden = type !== 'text-selection';
    sourceLabel.title=path;
    cardNumber.title='查看来源：'+label;
    const recorded = original?.quote || location?.context?.quote || location?.anchor?.quote || '';
    quote.hidden=point||fileDiscussion||(conversation && type.endsWith('-region'));
    quote.textContent=quote.hidden?'':recorded || (conversation ? '原引文未知，无法核对原文。' : (!anchorDrift&&resolution?.anchor!==null&&anchor.quote)||'原选区无文字摘录');
    binding?.render({path,kind:type,point,original,quote:recorded,digest,resolution,projected,drift:anchorDrift,readOnly});
    pointNote.hidden=!point&&!fileDiscussion;
    pointNote.textContent=fileDiscussion?'绑定整个文件；每次发送独立冻结材料，不依赖正文位置':point?'文档位置 · 无文字摘录':'';
    const context = point && material.pointContext ? material.pointContext : null;
    const nearby = typeof context?.nearby === 'string' ? context.nearby : '';
    const around = context && (context.before || context.after) ? context : null;
    pointContext.hidden = !context || (!nearby && !around);
    pointContext.textContent = around ? `附近原文：${around.before || ''}⟨位置⟩${around.after || ''}` : nearby ? `附近文字：${nearby}` : '';
    const image = !point && !fileDiscussion && (material.imageDataUrl || (conversation ? original : anchor)?.imageDataUrl);
    sourceImage.hidden = !image;
    if (image) sourceImage.src = image;
    else sourceImage.removeAttribute('src');
  };
  const sourceImage = document.createElement('img'); sourceImage.alt = '选区截图'; source.append(sourceImage);
  const syncSource = () => {
    cardNumber.setAttribute('aria-expanded', String(!source.hidden && source.open));
    binding?.sync(collapsed);
  };
  const toggleSource = () => {
    if (collapsed) return;
    source.open = !source.open;
    source.hidden = !source.open;
    syncSource();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fitConversation);
  };
  const binding = conversation ? createDiscussionBinding({ source, editor, toggleSource, sourceText }) : null;
  renderSource();
  cardNumber.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); focusCard(); toggleSource(); });
  source.addEventListener('toggle', () => {
    source.hidden = collapsed || !source.open;
    syncSource();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fitConversation);
  });
  const setOpen = (next, notify = true, opener = index) => {
    if (notify) requestedOpen = Boolean(next);
    open = Boolean(next);
    collapsed = !open;
    card.classList.toggle('is-collapsed', collapsed);
    content.hidden = false;
    if (collapsed) editing = false;
    const composing = !readOnly && !collapsed && (conversation || editing);
    composerActions.hidden = editor.hidden = !composing;
    syncComposerVisibility();
    card.classList.toggle('editing-note', !conversation && editing && !collapsed);
    if (!composing) composer?.hide(); else { composer?.reset(); autoGrow(); }
    transcript.hidden = collapsed;
    source.hidden = collapsed || !source.open;
    syncSource();
    editButton.hidden = conversation || editing;
    setActionButton(close, collapsed ? 'expand-window' : 'collapse-window', {label: `${collapsed ? '展开' : '收起'}${conversation ? '对话' : '备注'} ${ordinal}`});
    close.setAttribute('aria-expanded', String(open));
    index.setAttribute('aria-expanded', String(open));
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fitConversation);
    if (notify && controller) void (open ? controller.show(opener) : controller.collapse(true)).catch(error => setDelivery(error.message));
    if (notify && !readOnly) onOpen?.(id, open);
    syncAgentModel();
  };
  root.openWindow = opener => setOpen(true, true, opener);
  const toggle = () => setOpen(!open);
  const edit = () => {
    if (readOnly) return;
    setOpen(true);
    focusCard(); editing = true;
    card.classList.toggle('editing-note', !conversation);
    editor.value = draftValue;
    composerRow.hidden = composerActions.hidden = editor.hidden = false;
    editButton.hidden = true;
    composer?.reset(); autoGrow(); focusEditor();
  };
  const openEdit = () => { focusCard(); edit(); };
  content.addEventListener('click', event => { event.stopPropagation(); focusCard(); });
  editor.addEventListener('focus', focusCard);
  editor.addEventListener('dblclick', event => event.stopPropagation());
  submit.addEventListener('click', async () => {
    if (submit.disabled || executing) return;
    submit.disabled = true;
    const submitted = editor.value;
    try {
      const accepted = await save?.(id, editor.value);
      if (!accepted) { setDelivery('发送未被确认，输入已保留；请检查会话状态后手动发送。'); return; }
      if (editor.value === submitted) {
        if (conversation) {
          draftValue = '';
          editor.value = '';
          autoGrow();
          onDraft?.(id, '');
          editing = true;
          if (!collapsed) { composerRow.hidden = composerActions.hidden = editor.hidden = false; }
        } else {
          draftValue = accepted.text;
          content.textContent = tagMarkdownSummary(accepted.text || '（无文字）');
          editing = false;
          composerActions.hidden = editor.hidden = true;
          syncComposerVisibility();
          composer?.hide(); card.classList.remove('editing-note'); content.hidden = false; editButton.hidden = false;
          renderTagMarkdown(noteBody, accepted.text || '（无文字）');
        }
      }
    } catch (error) { setDelivery(error?.message || '发送失败，输入已保留'); }
    finally { submit.disabled = readOnly || (conversation && pending); }
  });
  const more = panelButton(); more.dataset.tagMore = '';
  const cardMenuItems = () => {
    const items = [], isCollapsed = controller?.snapshot().collapsed ?? collapsed;
    if (controller && (anchorKind === 'text-selection' || anchorKind === 'text-point') && annotationNavigation) {
      const navigation = annotationNavigation.cardItems(id);
      if (navigation.length) items.push(...navigation, {separator:true});
    }
    if (execute && !readOnly && !conversation) items.push({ id: 'card-execute', label: '后台任务', enabled: !executeButton.disabled });
    if (drawingButton && !readOnly) items.push({ id: 'card-drawing', label: '编辑涂鸦' });
    if (!conversation && !readOnly) items.push({ id: 'card-edit', label: '编辑备注', enabled: !editing });
    items.push({ id: 'card-source', label: source.open ? '收起来源' : '查看来源', enabled: !isCollapsed });
    items.push({ id: 'card-collapse', label: isCollapsed ? `展开${conversation ? '对话' : '备注'}` : `折叠${conversation ? '对话' : '备注'}` });
    if (remove && !readOnly) items.push({ separator: true }, { id: 'card-remove', label: conversation ? '移除标签，保留对话历史…' : '删除备注…' });
    return items;
  };
  const runCardMenu = command => {
    if (command.startsWith('annotation-')) return annotationNavigation.run(command, id, controller);
    if (command === 'card-collapse') return controller ? controller.collapse(!controller.snapshot().collapsed).catch(error=>setDelivery(error.message)) : toggle();
    if (command === 'card-source') return toggleSource();
    // Removal clicks the retained button so the shared destructive-action
    // confirmation (#action-confirmation) intercepts and validates it.
    if (command === 'card-remove') return removeButton.click();
    if (command === 'card-execute') return executeButton.click();
    if (command === 'card-drawing') return drawingButton.click();
    if (command === 'card-edit') return openEdit();
  };
  more.addEventListener('click', event => {
    event.stopPropagation();
    more.setAttribute('aria-expanded', 'true');
    tagCardMenu(document).open(cardMenuItems(), { ...panelMenuPosition(more), focus: more, run: runCardMenu });
  });
  head.addEventListener('click', () => focusCard());
  close.addEventListener('click', event => { event.stopPropagation(); toggle(); });
  index.addEventListener('click', event => {
    event.preventDefault();event.stopPropagation();
    const session=tagSessions.get(sessionKey);if(session)session.marker=root;
    focusCard();setOpen(true);
  });
  const isPoint = () => Boolean(material.point || anchor.point);
  const title = document.createElement('span'); title.className = 'tag-window-title';
  const renderTitle = () => { title.textContent = anchorKind==='file'?'文件讨论':!conversation ? (isPoint() ? '位置备注' : '本地备注') : isPoint() ? '位置讨论' : '选区对话'; };
  renderTitle();
  if (anchorKind) root.dataset.anchorKind = anchorKind;
  const transcript = document.createElement('span'); transcript.className = 'tag-transcript'; transcript.setAttribute('role', 'log'); transcript.setAttribute('aria-label', '此标签的完整对话');
  const renderThread = mountThreadTranscript(transcript);
  const renderConversation = () => renderThread(threadRounds({ text, replyText, replyEntries, replyAvailability, readReply, status, history }));
  if (conversation) {
    renderConversation();
    editor.value = draftValue || '';
    editor.placeholder = composerShortcutHint(false, true);
    let composing = false;
    editor.addEventListener('compositionstart', () => { composing = true; });
    editor.addEventListener('compositionend', () => { composing = false; });
    // ↑/↓ recall the questions already asked in this tag.
    bindComposerKeys(editor, {isComposing: () => composing, send: () => submit.click(), history: () => history.map(round => round?.question)});
  }
  const noteBody = document.createElement('span'); noteBody.className = 'tag-markdown tag-note-body';
  if (!conversation) { renderTagMarkdown(noteBody, initialDraft || '（无文字）'); transcript.append(noteBody); editor.placeholder = '用 Markdown 记录你的理解…'; }
  head.append(cardNumber, title, content, sourceChange, more);
  if (inline) head.append(close);
  card.append(head, source, transcript, composerRow, menuActions);
  if (binding) { source.before(binding.preview); composerRow.before(binding.notice); binding.syncDraft(); }
  if (inline) {
    if (conversation) paintRemoveButton();
    const view = document.createElement('button'); view.type = 'button'; view.className = 'tag-view'; view.textContent = '查看原文与备注';
    view.addEventListener('click', () => { setOpen(true); if (!source.open) toggleSource(); });
    menuActions.append(view);
    executeButton.hidden = readOnly || !execute;
    if (drawingButton) drawingButton.hidden = readOnly;
  }
  if (!conversation) {
    composer = mountAnnotationComposer({ root: card, input: editor });
    // The note's input/preview tabs are above the composer; the preview
    // replaces the textarea and leaves the local Save action below it.
    const tabs = composerRow.querySelector(':scope > .composer-tabs');
    const previewBody = composerRow.querySelector(':scope > .composer-preview');
    if (tabs) composerRow.before(tabs);
    if (previewBody) composerRow.before(previewBody);
  }
  root.append(index, card);
  setOpen(open, false);
  const mounting = Promise.resolve().then(async () => {
    if (layoutDisposed || !sourceMarker(sessionKey,root).isConnected) return;
    renderThread.attachOriginalReaders?.();
    if (inline) { watchTagRemoval(root, disposeLayout); autoGrow(); return; }
    const pageAnchored=Boolean(root.closest('.word-note-overlay')&&anchor?.space?.startsWith('docx-'));
    const initial = {...defaultLocalWindowView(),hidden:!open,...(pageAnchored?{schema:2,placement:{mode:'auto',space:'source-page'}}:{})};
    const offset = oldView?.noteOffset, marker = index.getBoundingClientRect();
    const pane = root.closest('.cm-scroller, #markdown-preview-scroll, .reader-scroll, .monaco-editor');
    const paneRect = pane?.getBoundingClientRect();
    // A one-shot legacy measurement, never a second positioning listener. Hidden,
    // clipped Office overlays and missing sources retain their original migration record.
    const measurable = open && paneRect?.width > 0 && paneRect.height > 0 && !root.closest('[data-tag-layout="viewport"],.word-note-overlay') && marker.width > 0 && marker.bottom > paneRect.top && marker.top < paneRect.bottom;
    if (Array.isArray(offset) && offset.length === 2 && offset.every(Number.isFinite) && measurable) {
      let left=Math.max(0,paneRect.left+pane.clientLeft),top=Math.max(0,paneRect.top+pane.clientTop),right=Math.min(document.documentElement.clientWidth,paneRect.left+pane.clientLeft+pane.clientWidth),bottom=Math.min(document.documentElement.clientHeight,paneRect.top+pane.clientTop+pane.clientHeight);
      const gutter=pane.querySelector(':scope > .cm-gutters')?.getBoundingClientRect();if(gutter&&gutter.left<=left)left=Math.max(left,gutter.right);
      for(let ancestor=pane.parentElement;ancestor;ancestor=ancestor.parentElement){if(/(auto|scroll|hidden|clip)/.test(getComputedStyle(ancestor).overflowY)){const box=ancestor.getBoundingClientRect();top=Math.max(top,box.top+ancestor.clientTop);bottom=Math.min(bottom,box.top+ancestor.clientTop+ancestor.clientHeight);}}
      left+=8;right-=8;top+=8;bottom-=8;
      if(right>left&&bottom>top){
        Object.assign(card.style,{position:'relative',left:'0px',top:'0px',width:'420px',height:'430px',maxWidth:`${right-left}px`,maxHeight:`${bottom-top}px`,transform:`translate(${offset[0]}px,${offset[1]}px)`});
        const oldRect=card.getBoundingClientRect();
        if(oldRect.width>0&&oldRect.height>0)initial.placement={mode:'manual',x:Math.max(left,Math.min(oldRect.x+18,right-oldRect.width)),y:Math.max(top,Math.min(oldRect.y+8,bottom-oldRect.height))};
        card.removeAttribute('style');
      }
    }
    card.hidden=true;
    const store = createLocalWindowView({invoke:(...args)=>window.nozeli.invoke(...args),key,initial,legacy:oldView});
    const parent = sourceMarker(sessionKey,root).closest('#documents') || document.body;
    const layer = ensureLocalWindowLayer(parent);
    const environment = pageAnchored ? sourcePageWindowEnvironment(layer,()=>sourceMarker(sessionKey,root).sourcePageGeometry,{epoch:()=>scope.generation || 0}) : viewportWindowEnvironment(layer, {epoch:()=>scope.generation || 0,defaultRect:()=>{
      const source = sourceMarker(sessionKey,root);
      const marker = source.querySelector('.note-index').getBoundingClientRect();
      const visible = marker.width > 0 && marker.bottom > 0 && marker.top < document.documentElement.clientHeight;
      const top = visible ? marker.top : (layer.parentElement.querySelector('#reader-bar')?.getBoundingClientRect().bottom ?? 16) + 8;
      const rect = {x:visible ? marker.right+8 : 24,y:top,width:380,height:380};
      if (visible && source.quoteBounds) {
        const quote = source.quoteBounds()||marker;
        const top = Math.min(quote.top,marker.top)-4;
        rect.avoid = {x:0,y:top,width:document.documentElement.clientWidth,height:Math.max(marker.bottom,quote.bottom)-top+4};
      }
      return rect;
    }});
    let state = initial, loadError = null;
    try { state = await store.load(); } catch (error) { loadError = error; setDelivery(error.message); }
    if (layoutDisposed) return;
    if (requestedOpen) state = {...state,hidden:false,collapsed:false};
    setOpen(!state.collapsed, false);
    card.hidden=false;
    controller = mountLocalWindow({layer,key,title:head,body:card,state,environment,commitView:store.commitView,beforeHide:async()=>{if(readOnly||!conversation&&!editing)return;const result=await onDraft?.(id,draftValue);if(result?.ok===false)throw Error(result.error?.message || '草稿尚未保存，窗口保留。');},onError:error=>setDelivery(error.message)});
    controller.node.dataset.annotation = id;
    controller.node.classList.add(`tag-${kind}`);
    card.localWindow = controller;
    controller.node.classList.add('tag-chat-window');
    if (loadError) controller.update({error:loadError});
    tagWindows.add(controller);
    root.localWindow = controller;
    autoGrow();
    watchAgentWindow(); syncAgentModel();
  });
  tagMounts.add(mounting);
  mounting.finally(()=>tagMounts.delete(mounting)).catch(error=>setDelivery(error.message));
  root.updateLocation = value => {
    resolution = value;
    projected = value.anchor;
    renderAdvisory();
    renderSource();
  };
  root.updateAnchor = value => {
    // Widgets can move without refreshing the transcript. A null resolution
    // has no current position even if the marker still carries the origin.
    if (resolution?.anchor && value !== anchor) projected = value;
    anchor = value || {};
    renderSource();
  };
  root.updateConversation = value => {
    if (!conversation || value.kind === 'note') return false;
    ({ text, replyText = '', replyAvailability, readReply, replyEntries = [], status = '', history = [] } = value);
    if (value.material) material = value.material;
    if (value.anchorKind) { anchorKind = value.anchorKind; root.dataset.anchorKind = anchorKind; }
    if ('originAnchor' in value) originAnchor = value.originAnchor;
    if ('information' in value) information = value.information;
    if ('materialDigest' in value) materialDigest = value.materialDigest;
    if ('displayLocation' in value) displayLocation = value.displayLocation;
    if ('resolution' in value) resolution = value.resolution;
    if (value.anchorDrift !== undefined) anchorDrift = value.anchorDrift;
    projected = resolution?.anchor;
    renderTitle();
    renderAdvisory();
    pending = status === 'pending' || status === 'accepted-awaiting-reply';
    submit.disabled = readOnly || pending;
    setDelivery(pending ? '等待前台回复…' : status === 'failed' ? '回复失败 · 原问题已保留' : '');
    content.textContent = tagMarkdownSummary(displayText());
    agentModel?.update({model:true});
    renderConversation(); anchor = value.anchor || {}; renderSource(); return true;
  };
  root.relayout = fitConversation;
  root.setOrdinal = value => {
    ordinal = value;
    index.textContent = String(value); cardNumber.textContent = String(value);
    index.setAttribute('aria-label', `打开${conversation ? '对话' : '备注'} ${value}`);
    cardNumber.setAttribute('aria-label', `查看${conversation ? '对话' : '备注'} ${value} 的来源`);
    setActionButton(close, collapsed ? 'expand-window' : 'collapse-window', {label: `${collapsed ? '展开' : '收起'}${conversation ? '对话' : '备注'} ${value}`});
    executeButton.setAttribute('aria-label', `标签 ${value} 的后台任务`);
    paintRemoveButton(value);
  };
  root.fitConversation = fitConversation;
  root.updateExecuteStatus = value => { executeStatusLine.textContent=value||'';executeStatusLine.hidden=!executeStatusLine.textContent;executeButton.disabled=readOnly||executing;syncComposerVisibility(); };
  root.updateReadOnly = value => {
    const changed = readOnly !== Boolean(value);
    readOnly=Boolean(value);editor.readOnly=readOnly;submit.disabled=readOnly||pending;executeButton.disabled=readOnly||executing;removeButton.disabled=readOnly;editButton.disabled=readOnly;if(drawingButton)drawingButton.disabled=readOnly;syncAgentModel();
    if (changed && binding) renderSource();
  };
  root.updateReadOnly(readOnly);
  root.acceptNoteProjection = value => {
    if(conversation)return false;
    information=value.information??information;resolution=value.resolution??resolution;
    materialDigest=value.materialDigest??materialDigest;anchorDrift=value.anchorDrift??anchorDrift;
    anchor=value.anchor||anchor;renderAdvisory();renderSource();
    if(editing||status&&typeof status==='object')return false;
    draftValue=value.note||'';editor.value=draftValue;content.textContent=tagMarkdownSummary(draftValue||'（无文字）');renderTagMarkdown(noteBody,draftValue||'（无文字）');return true;
  };
  executeStatusLine.textContent = executeStatus || '';
  if (((kind === 'discuss' && status === 'draft') || (kind === 'note' && typeof status === 'object')) && autoEdit(id)) openEdit();
  if (!inline) tagSessions.set(sessionKey,{id,root,marker:root,markers:new Set([root]),dispose:disposeLayout});
  return root;
}

export function makeNoteTag(note, actions = {}) {
  const save = async (_, text) => {
    const saved = await actions.update?.(note, text);
    // An unchanged-text save can retain this projection while advancing the host
    // revision. Subsequent drafts/saves must use that confirmed record, not the
    // original closure snapshot; failed saves retain their conflict baseline.
    if (saved) note = saved;
    return saved;
  };
  const tag = makeAnchorTag({ id: note.id, ordinal: note.ordinal, kind: 'note', relPath: note.relPath, displayLocation: note.displayLocation,information:note.information,resolution:note.resolution, materialDigest:note.materialDigest,anchorDrift:note.anchorDrift,anchorKind: note.anchor?.anchorKind || note.anchorKind || note.kind || '', text: note.note, status: actions.draft?.(note.id) ?? '', open: actions.open?.(note.id) ?? true, anchor: note.anchor || {}, material: { imageDataUrl: note.anchor?.imageDataUrl || '', point: Boolean(note.anchor?.point), pointLabel: note.anchor?.pointLabel || '', pointContext: note.anchor?.pointContext || null }, executeStatus: note.execute?.jobId ? (note.execute.status || '已提交 · 见工作与待办') : '' }, { ...actions, onDraft: (id, text) => actions.onDraft?.(id, text, note), save, execute: (id, text) => actions.execute?.(note, text) });
  if(tag.refreshNote)tag.refreshNote(note);else tag.refreshNote=value=>{if(tag.acceptNoteProjection(value))note=value;};
  return tag;
}
