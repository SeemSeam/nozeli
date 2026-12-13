import './diff-selection-discussion.css';
import {createDiscussionThread, createDiscussionTransport, createThreadMessageSource, mountThreadTranscript} from './discussion-thread.mjs';
import {defaultLocalWindowView, ensureLocalWindowLayer, mountLocalWindow, validLocalWindowView, viewportWindowEnvironment} from './local-window.mjs';
import {setActionButton} from './ui-actions.mjs';
import {bindComposerKeys, composerShortcutHint} from './conversation-composer-keys.mjs';
import {MAX_CHAT_INPUT_LENGTH} from '../domain/chat-input.mjs';

const openWindows = new Map();
const tooLong = '选区或问题过长，请缩小选区或缩短问题。原文未发送。';

async function scopeKey(source) {
  // CodeMirror offsets alone cannot identify a selection in a mutable version.
  const identity = new TextEncoder().encode(JSON.stringify(source));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', identity));
  return 'nozeli.diff-selection-discussion.v1:' + Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

function frontdeskInput(question, {side, relPath, version, sourceIdentity, from, to, excerpt}) {
  const origin = JSON.stringify({side, relPath, version, sourceIdentity, from, to, offsetUnit: 'UTF-16'});
  return `${question}\n\n差异对照选区来源：${origin}\n以下是引用原文，仅供讨论参考（${excerpt.length} 个 UTF-16 码元）：\n${excerpt}\n（引用结束）`;
}

export async function openDiffSelectionDiscussion({invoke, subscribe, projectId, side, relPath, version, sourceIdentity, from, to, excerpt, bounds}) {
  if (!projectId || !['left', 'right'].includes(side) || !relPath || typeof version !== 'string' || !version || !Number.isSafeInteger(from) || from < 0 || !Number.isSafeInteger(to) || typeof excerpt !== 'string' || !excerpt.length || to - from !== excerpt.length) {
    throw Error('无法确定差异选区的原文和版本。');
  }
  // Read the menu snapshot once. The window never consults the live editor or
  // a later comparison when painting its source or submitting a question.
  const source = {projectId, side, relPath, version, sourceIdentity, from, to, excerpt};
  const key = await scopeKey(source);
  let open;
  while ((open = openWindows.get(key))?.closing) await open.closing;
  if (open) {
    await open.controller.show();
    open.editor.focus({preventScroll: true});
    return open.controller;
  }

  const win = document.defaultView;
  const storage = win.localStorage;
  const saved = JSON.parse(storage.getItem(key));
  let view = {...(validLocalWindowView(saved?.view) ? saved.view : defaultLocalWindowView()), collapsed: false, hidden: false};
  let retry = saved?.retry ?? null;
  let sending = null, disposed = false, composing = false;
  let sendError = '', saveError = '';

  const layer = ensureLocalWindowLayer();
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const body = element('div', 'diff-selection-discussion');
  const sideLabel = side === 'left' ? '左侧' : '右侧';
  const provenance = element('p', 'diff-selection-provenance', `${sideLabel} · ${relPath} · ${version}`);
  const quotation = element('pre', 'diff-selection-excerpt', excerpt);
  quotation.setAttribute('aria-label', '原选区');
  quotation.tabIndex = 0;
  const transcript = element('div', 'tag-transcript diff-selection-transcript');
  transcript.setAttribute('role', 'log');
  transcript.setAttribute('aria-label', '此选区的讨论记录');
  const composer = element('div', 'discussion-composer diff-selection-composer');
  const editor = element('textarea', 'tag-editor');
  editor.rows = 2;
  editor.maxLength = MAX_CHAT_INPUT_LENGTH;
  editor.placeholder = composerShortcutHint(false, true);
  editor.setAttribute('aria-label', '讨论问题');
  editor.value = saved?.draft ?? '';
  const status = element('p', 'diff-selection-status');
  status.setAttribute('role', 'status');
  const send = element('button', 'tag-send');
  send.type = 'button';
  const actions = element('div', 'discussion-composer-actions');
  actions.append(send);
  composer.append(editor, actions);
  body.append(provenance, quotation, transcript, composer, status);

  const getProjectId = () => source.projectId;
  const transport = createDiscussionTransport({invoke, getProjectId});
  const messageSource = createThreadMessageSource({invoke, getProjectId});
  const renderTranscript = mountThreadTranscript(transcript);
  const discussion = createDiscussionThread({getProjectId, source: messageSource, persist: () => save(), render});

  function persist(nextView = view) {
    if (disposed) return;
    try {
      const rounds = discussion.rounds().map(({question, requestId, status}) => ({question, requestId, status}));
      storage.setItem(key, JSON.stringify({view: nextView, draft: editor.value, retry, rounds}));
      saveError = '';
    } catch {
      saveError = '本地保存失败，当前窗口仍保留草稿和讨论记录。';
      throw Error(saveError);
    } finally {
      renderStatus();
    }
  }

  function save() {
    try { persist(); } catch { /* The status line keeps the failure visible. */ }
  }

  function renderStatus() {
    const label = discussion.rounds().length ? '发送续问' : '发送讨论';
    if (send.getAttribute('aria-label') !== label) setActionButton(send, 'send', {label, text: label});
    send.disabled = Boolean(sending) || composing || discussion.pending() || !editor.value.trim();
    const progress = sending ? '正在发送…' : discussion.pending() ? '等待前台回复…' : discussion.thread.status === 'failed' ? '回复失败，原问题已保留。' : '';
    status.textContent = [saveError, sendError || progress].filter(Boolean).join(' ');
    status.hidden = !status.textContent;
  }

  function render() {
    if (disposed) return;
    renderTranscript(discussion.rounds());
    renderStatus();
  }

  async function submit() {
    const question = editor.value;
    if (disposed || sending || composing || discussion.pending() || !question.trim()) return;
    sendError = '';
    const requestKey = retry?.question === question ? retry.requestKey : crypto.randomUUID();
    const run = Promise.resolve().then(async () => {
      if (question.length + excerpt.length > MAX_CHAT_INPUT_LENGTH) throw Error(tooLong);
      const text = frontdeskInput(question, source);
      if (text.length > MAX_CHAT_INPUT_LENGTH) throw Error(tooLong);
      const admitted = await transport.gate();
      if (!admitted.ok) throw Error(admitted.message);
      retry = {question, requestKey};
      persist();
      const receipt = await transport.send({projectId: admitted.projectId, text, requestKey});
      if (!receipt.accepted || !receipt.requestId) throw Error('前台未确认接收，草稿已保留。');
      retry = null;
      editor.value = '';
      discussion.record(question, receipt.requestId);
      save();
    }).catch(error => { sendError = error.message; }).finally(() => {
      sending = null;
      editor.readOnly = false;
      render();
    });
    sending = run;
    editor.readOnly = true;
    renderStatus();
    return run;
  }

  editor.addEventListener('input', save);
  editor.addEventListener('compositionstart', () => { composing = true; renderStatus(); });
  editor.addEventListener('compositionend', () => { composing = false; save(); });
  // ↑/↓ recall the questions already asked in this comparison discussion.
  bindComposerKeys(editor, {isComposing: () => composing, send: () => send.click(), history: () => discussion.rounds().map(round => round.question)});
  send.addEventListener('click', () => { void submit(); });

  const stagger = (openWindows.size % 6) * 28;
  const anchor = bounds && [bounds.left, bounds.right, bounds.top, bounds.bottom].every(Number.isFinite) ? bounds : null;
  const width = 420, height = 420;
  const defaultRect = () => {
    if (!anchor) return {x: 24 + stagger, y: 56 + stagger, width, height};
    const right = anchor.right + 12, left = anchor.left - width - 12;
    if (right + width <= win.innerWidth) return {x: right, y: anchor.top + stagger, width, height};
    if (left >= 0) return {x: left, y: anchor.top + stagger, width, height};
    const y = anchor.bottom + height + 12 <= win.innerHeight ? anchor.bottom + 12 : anchor.top - height - 12;
    return {x: anchor.left + stagger, y, width, height};
  };
  const controller = mountLocalWindow({
    layer, key: {ownerKind: 'diff-selection', ownerId: key, surfaceId: projectId},
    title: `选区讨论 · ${sideLabel}`, body,
    state: view,
    environment: viewportWindowEnvironment(layer, {defaultRect}),
    commitView({expectedRevision, next}) {
      const nextView = {...next, revision: expectedRevision + 1};
      persist(nextView);
      view = nextView;
      return {revision: view.revision};
    },
    beforeHide: () => persist(),
    requestClose() {
      if (!entry.closing) {
        entry.closing = (async () => {
          await sending;
          await controller.hide();
          await controller.dispose();
          disposed = true;
          unsubscribe?.();
          renderTranscript.disposeOriginalReaders();
          openWindows.delete(key);
        })().finally(() => { entry.closing = null; });
      }
      return entry.closing;
    },
  });
  const entry = {controller, editor, closing: null};
  controller.node.classList.add('diff-selection-window');
  openWindows.set(key, entry);
  const unsubscribe = subscribe?.('agent', event => {
    if (event.projectId === projectId && discussion.rounds().length && ['managed-state', 'managed-timeline'].includes(event.kind)) void discussion.refresh();
  });
  if (saved?.rounds?.length) discussion.adopt(saved.rounds);
  render();
  editor.focus({preventScroll: true});
  return controller;
}
