import test,{after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import { createTagSessionProjection } from '../src/renderer/tag-session-projection.mjs';
import { tagProjectionContent } from '../src/renderer/tag-projection-state.mjs';

// The renderer graph ships CSS now (tag-markdown → markdown-code.css), which
// Node cannot import directly. Bundle the production modules with esbuild
// (convention: tests/discussion-thread-transcript.test.mjs) and import the
// bundle BEFORE the DOM double is installed, so module-scope capability
// probes (Codemirror) fall back to their no-document stubs. Each component
// test then receives its own browser workspace identity below.
const root=path.resolve(import.meta.dirname,'..'),bundleOut=await fs.mkdtemp(path.join(os.tmpdir(),'nozeli-tag-draft-'));
await build({absWorkingDir:root,stdin:{resolveDir:root,contents:`
import * as noteTag from './src/renderer/note-tag.mjs';
import * as textView from './src/renderer/text-view.mjs';
export {noteTag,textView};
`},bundle:true,format:'esm',platform:'browser',outfile:path.join(bundleOut,'entry.mjs'),loader:{'.css':'empty'},logLevel:'silent'});
const rendererBundle=await import(pathToFileURL(path.join(bundleOut,'entry.mjs')).href);
const {projectTextAnchor}=rendererBundle.textView;
// These synchronous component tests exercise the inline card, whose collapse
// control belongs to its header. Floating-window placement/drag/resize is owned
// by local-window.test.mjs and the native tag UI tests, not a detached DOM double.
const noteTag = {
  makeAnchorTag: (data, actions = {}) => rendererBundle.noteTag.makeAnchorTag(data, { inline: true, ...actions }),
};
after(async()=>{await fs.rm(bundleOut,{recursive:true,force:true});});
// Match surface-identity-state and frozen-change-reader: action buttons use the
// production SVG/tooltip APIs against their owning document, not UI shims.
const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
class Element {
  constructor(tag = 'span') { this.tag = tag; this.children = []; this.handlers = {}; this.style = {}; this.dataset = {}; this.hidden = false; this.value = ''; this.textContent = ''; this.attributes = new Map(); const classes = new Set(); this.classList = { add: (...items) => items.forEach(item => classes.add(item)), remove: (...items) => items.forEach(item => classes.delete(item)), toggle: (item, force) => force === undefined ? (classes.has(item) ? (classes.delete(item), false) : (classes.add(item), true)) : (force ? classes.add(item) : classes.delete(item), force), contains: item => classes.has(item) }; }
  // SVG descendants and delegated tooltip registration share this document.
  ownerDocument = globalThis.document;
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  getBoundingClientRect() { return {left:0,top:0,right:420,bottom:42,width:420,height:42}; }
  removeEventListener(type, fn) { this.handlers[type]=(this.handlers[type]||[]).filter(handler=>handler!==fn); }
  closest() { return null; }
  querySelector(selector) { const match=/^:scope > \.([\w-]+)$/.exec(selector);if(!match)throw Error('Unsupported fixture selector: '+selector);return this.children.find(node=>node.classList.contains(match[1])||String(node.className||'').split(' ').includes(match[1]))||null; }
  querySelectorAll() { return []; }
  append(...nodes) { this.children.push(...nodes); for(const node of nodes) node.parentElement=this; }
  insertBefore(node, reference) { const index=reference==null?this.children.length:this.children.indexOf(reference);if(index<0)throw Error('reference is not a child');this.children.splice(index,0,node);node.parentElement=this; }
  before(node) { const p=this.parentElement;p.children.splice(p.children.indexOf(this),0,node);node.parentElement=p; }
  after(node) { const p=this.parentElement;p.children.splice(p.children.indexOf(this)+1,0,node);node.parentElement=p; }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  focus() { this.emit('focus'); }
  emit(type, props = {}) { const event = { target: this, propagationStopped: false, preventDefault(){}, stopPropagation(){ this.propagationStopped = true; }, ...props }; for (const fn of this.handlers[type] ?? []) fn(event); return event; }
  addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
  async emitAsync(type, props = {}) {
    const event = { target: this, preventDefault() {}, stopPropagation() {}, ...props };
    await Promise.all((this.handlers[type] ?? []).map(handler => handler(event)));
  }
}
globalThis.document = {
  createElement: tag => new Element(tag),
  createElementNS: (namespaceURI, tag) => Object.assign(new Element(tag), { namespaceURI }),
  elementFromPoint: () => null,
  addEventListener() {},
};
// A real renderer always has window and a workspace identity. Keep identities
// separate between tests, since annotation sessions are keyed by project/view/id.
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
let workspaceSequence = 0;
beforeEach(() => {
  globalThis.window = { __workspaceScope: { projectId: 'tag-draft-project', viewId: `tag-draft-view-${++workspaceSequence}` } };
});
after(() => {
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
  else delete globalThis.window;
  if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
  else delete globalThis.document;
});
globalThis.ResizeObserver = class {
  constructor(callback) { this.callback=callback; this.targets=new Set(); }
  observe(target) { this.targets.add(target); this.callback([{target,contentRect:target.getBoundingClientRect()}],this); }
  disconnect() { this.targets.clear(); }
};

// The composer exposes discussion and task submission; secondary actions live
// in .tag-menu-actions. The head retains number/title/summary/drift/more/collapse.
const composerOf = card => card.children.find(node => node.className.split(' ').includes('tag-composer'));
const editorOf = card => composerOf(card).children.find(node => node.className === 'tag-editor');
const actionsOf = card => composerOf(card).children.find(node => node.className === 'discussion-composer-actions');
const sendOf = card => actionsOf(card).children.find(node => node.className === 'tag-send');
const menuActionsOf = card => card.children.find(node => node.className === 'tag-menu-actions');
const summaryOf = head => head.children[2];

test('unlocated inline cards keep explicit view, edit and removal actions when collapsed', () => {
  let removed = 0;
  const root = noteTag.makeAnchorTag({id:'unlocated-local',ordinal:3,kind:'note',text:'preserved',open:false}, {inline:true,remove:()=>removed++});
  const card=root.children[1], actions=menuActionsOf(card);
  assert.equal(root.classList.contains('tag-inline'),true);
  assert.equal(actions.children.find(node=>node.className==='tag-view').textContent,'查看原文与备注');
  const edit=actions.children.find(node=>node.className==='tag-edit');
  assert.equal(edit.hidden,false);
  edit.emit('click');
  assert.equal(editorOf(card).hidden,false);
  actions.children.find(node=>node.className==='tag-delete').emit('click');
  assert.equal(removed,1);
  const send = sendOf(card);
  assert.ok(send.querySelector(':scope > .ui-icon'), 'render the production action glyph');
  assert.equal(send.getAttribute('aria-label'), '保存本地备注，不发送');
  assert.equal(send.getAttribute('title'), null, 'the themed hint must not duplicate a native tooltip');
});

test('collapsed inline discussions expose removal without sending or erasing history', () => {
  let sent=0,removed=0;
  const history=[{question:'original question',reply:'preserved reply',status:'completed'}];
  const root=noteTag.makeAnchorTag({id:'orphan-thread',ordinal:5,kind:'discuss',text:'original question',status:'completed',history,open:false}, {inline:true,remove:()=>removed++,save:()=>sent++});
  const card=root.children[1],actions=menuActionsOf(card);
  assert.equal(editorOf(card).hidden,true);
  const remove=actions.children.find(node=>node.className==='tag-remove');
  assert.equal(remove.dataset.action,'remove-tag');
  remove.emit('click');
  assert.equal(removed,1); assert.equal(sent,0);
  assert.deepEqual(history,[{question:'original question',reply:'preserved reply',status:'completed'}]);
});

test('readonly inline cards cannot edit, send or remove preserved content', () => {
  let removed=0;
  const root=noteTag.makeAnchorTag({id:'readonly-unlocated',ordinal:4,kind:'note',text:'frozen'}, {inline:true,readOnly:true,remove:()=>removed++});
  const card=root.children[1],actions=menuActionsOf(card);
  const edit=actions.children.find(node=>node.className==='tag-edit'),remove=actions.children.find(node=>node.className==='tag-delete');
  assert.equal(edit.disabled,true); assert.equal(remove.disabled,true);
  edit.emit('click'); remove.emit('click');
  assert.equal(editorOf(card).hidden,true); assert.equal(sendOf(card).disabled,true); assert.equal(removed,0);
});

test('note and discussion drafts update summaries and survive collapse/re-expansion', () => {
  for (const kind of ['note', 'discuss']) {
    let draft = 'OLD';
    const root = noteTag.makeAnchorTag({ id: kind, ordinal: 1, kind, text: 'OLD', status: kind === 'note' ? {value: 'OLD'} : 'draft' }, { autoEdit: () => true, onDraft: (_id, value) => { draft = value; } });
    const card = root.children[1];
    const head = card.children[0];
    const summary = summaryOf(head);
    const editor = editorOf(card);
    editor.value = 'NEW_TYPED';
    editor.emit('input');
    assert.equal(draft, 'NEW_TYPED');
    assert.equal(summary.textContent, 'NEW_TYPED');
    head.children.find(node => node.className === 'tag-close').emit('click');
    assert.equal(summary.hidden, false);
    assert.equal(summary.textContent, 'NEW_TYPED');
    assert.equal(editor.hidden, true);
    head.children.find(node => node.className === 'tag-close').emit('click');
    assert.equal(summary.textContent, 'NEW_TYPED');
    assert.equal(editor.hidden, kind === 'note');
    if (kind === 'note') menuActionsOf(card).children.find(e => e.className === 'tag-edit').emit('click');
    assert.equal(editor.hidden, false);
  }
});

test('closing keeps tags visible as summaries and explicit opening restores the card', () => {
  for (const kind of ['note', 'discuss']) {
    let removed = 0;
    const root = noteTag.makeAnchorTag({ id: kind, ordinal: 2, kind, text: 'SUMMARY_START and more detail', status: kind === 'note' ? '' : 'completed', open: true }, { remove: () => { removed += 1; } });
    const index = root.children[0], card = root.children[1], head = card.children[0], close = head.children.find(node=>node.className==='tag-close');
    close.emit('click');
    assert.equal(card.hidden, false);
    assert.equal(card.classList.contains('is-collapsed'), true);
    assert.equal(index.getAttribute('aria-expanded'), 'false');
    assert.match(summaryOf(head).textContent, /^SUMMARY_START/);
    assert.equal(removed, 0);
    index.emit('click');
    assert.equal(card.hidden, false);
    assert.equal(card.classList.contains('is-collapsed'), false);
    assert.equal(index.getAttribute('aria-expanded'), 'true');
  }
});

test('header gestures preserve collapse until an explicit collapse or index action', () => {
  for (const kind of ['note', 'discuss']) {
    const root = noteTag.makeAnchorTag({ id: kind, ordinal: 3, kind, text: 'CLICK_SUMMARY', status: kind === 'note' ? '' : 'completed', open: true });
    const index = root.children[0], card = root.children[1], head = card.children[0], summary = summaryOf(head), close = head.children.find(node=>node.className==='tag-close');
    const closed = close.emit('click');
    assert.equal(closed.propagationStopped, true);
    assert.equal(card.classList.contains('is-collapsed'), true);
    summary.emit('click');
    assert.equal(card.classList.contains('is-collapsed'), true);
    head.emit('click', { detail: 1 });
    head.emit('click', { detail: 2 });
    assert.equal(card.classList.contains('is-collapsed'), true);
    head.emit('dblclick');
    assert.equal(card.classList.contains('is-collapsed'), true);
    close.emit('click');
    assert.equal(card.classList.contains('is-collapsed'), false);
    index.emit('click');
    assert.equal(card.classList.contains('is-collapsed'), false);
  }
});

test('text projections clamp stale note and discussion anchors without rewriting persistence', () => {
  for (const kind of ['note', 'discuss']) {
    const anchor = { start: 20, end: 30, quote: '原始引文' };
    const projected = projectTextAnchor(anchor, 4);
    assert.deepEqual(projected.mark, [3, 4]);
    assert.equal(projected.start, 4);
    assert.equal(projected.drifted, true);
    assert.deepEqual(anchor, { start: 20, end: 30, quote: '原始引文' });
    const root = noteTag.makeAnchorTag({ id: kind, ordinal: 8, kind, text: '旧标签', status: kind === 'note' ? '' : 'completed', anchorDrift: true, open: false }, {});
    const index = root.children[0];
    const card = root.children[1];
    assert.equal(card.hidden, false);
    card.children[0].children.find(node => node.className === 'tag-close').emit('click');
    assert.equal(card.hidden, false);
    assert.equal(index.getAttribute('aria-expanded'), 'true');
    card.children[0].children.find(node => node.className === 'tag-close').emit('click');
    assert.equal(card.hidden, false);
    assert.equal(index.getAttribute('aria-expanded'), 'false');
    index.emit('click');
    assert.equal(index.getAttribute('aria-expanded'), 'true');
  }
});

test('local note deletion is an explicit expanded-card action', () => {
  let removed = 0;
  const root = noteTag.makeAnchorTag({ id: 'note', ordinal: 3, kind: 'note', text: 'KEEP', open: true }, { remove: () => { removed += 1; } });
  const card = root.children[1], close = card.children[0].children.find(node=>node.className==='tag-close');
  close.emit('click');
  assert.equal(removed, 0);
  close.emit('click');
  menuActionsOf(card).children.find(node => node.className === 'tag-delete').emit('click');
  assert.equal(removed, 1);
});

test('conversation removal is available in both states and distinct from collapse', () => {
  for (const open of [true, false]) {
    const removed = [];
    const root = noteTag.makeAnchorTag({ id: 'thread', ordinal: 7, kind: 'discuss', text: 'Question', status: 'completed', open }, { remove: id => removed.push(id) });
    const card = root.children[1], head = card.children[0];
    const remove = menuActionsOf(card).children.find(node => node.className === 'tag-remove');
    assert.ok(remove);
    assert.equal(remove.hidden, false);
    head.children.find(node=>node.className==='tag-close').emit('click');
    assert.deepEqual(removed, [], 'collapse must not remove a projection');
    const event = remove.emit('click');
    assert.equal(event.propagationStopped, true);
    assert.deepEqual(removed, ['thread']);
  }
});


test('floating annotation remounts reuse the live composer without erasing its draft', async () => {
  for (const kind of ['note', 'discuss']) {
    const data = { id: `remount-${kind}`, ordinal: 1, kind, text: 'original', status: kind === 'note' ? '' : 'draft' };
    const first = rendererBundle.noteTag.makeAnchorTag(data);
    const editor = editorOf(first.children[1]);
    editor.value = 'unsent newer draft'; editor.emit('input');
    const remount = rendererBundle.noteTag.makeAnchorTag({ ...data, text: 'stale projection' });
    assert.notEqual(remount, first);
    assert.equal(remount.children.length, 1, 'remount adds a source marker, not a second composer');
    assert.equal(editorOf(first.children[1]), editor);
    assert.equal(editor.value, 'unsent newer draft');
    remount.setOrdinal(7);
    assert.equal(first.children[0].textContent, '7');
    assert.equal(remount.children[0].textContent, '7');
  }
  await rendererBundle.noteTag.flushTagWindows();
});

test('send acknowledgement preserves explicit collapse', async () => {
  let resolve;
  const root = noteTag.makeAnchorTag({ id: 'pending-collapse', ordinal: 1, kind: 'discuss', text: '问题', status: 'draft', open: true }, { save: () => new Promise(r => { resolve = r; }) });
  editorOf(root.children[1]).value = '问题';
  const send = sendOf(root.children[1]);
  const sent = send.emitAsync('click');
  root.children[1].children[0].children.find(node=>node.className==='tag-close').emit('click');
  assert.equal(root.children[0].getAttribute('aria-expanded'), 'false');
  resolve({ text: '问题' });
  await sent;
  assert.equal(root.children[0].getAttribute('aria-expanded'), 'false');
});

test('discussion send keys ignore IME and held keys and share click submission', async () => {
  let calls=0,settle;
  const root=noteTag.makeAnchorTag({id:'keyboard',ordinal:1,kind:'discuss',text:'keep draft',status:'draft',open:true},{save:()=>{calls++;return new Promise(resolve=>{settle=resolve;});}});
  const card=root.children[1],editor=editorOf(card),send=sendOf(card);
  send.click=()=>send.emit('click');
  editor.value='keep draft';
  // Same rule as the main conversation and the Worker window: plain Enter
  // sends, Shift+Enter breaks the line, modifiers and IME never send.
  for(const extra of [{isComposing:true},{keyCode:229},{repeat:true},{shiftKey:true},{ctrlKey:true},{metaKey:true},{altKey:true},{defaultPrevented:true}])editor.emit('keydown',{key:'Enter',...extra});
  editor.emit('keydown',{key:'Enter'});
  assert.equal(calls,1,'plain Enter sends once');
  editor.emit('keydown',{key:'Enter'});
  assert.equal(calls,1,'pending submission cannot dispatch again');
  assert.match(editor.placeholder,/^Enter 发送 · Shift \+ Enter 换行 · ↑↓ 历史$/);
  settle(false);await new Promise(resolve=>queueMicrotask(resolve));
  assert.equal(editor.value,'keep draft');
  assert.equal(send.disabled,false);
  const pending=send.emitAsync('click');assert.equal(calls,2);settle({text:'keep draft'});await pending;
  assert.equal(editor.value,'');
});
test('completed conversation opens with full history and a follow-up editor', () => {
  const root = noteTag.makeAnchorTag({ id: 'completed', ordinal: 9, kind: 'discuss', text: '完整问题', status: 'completed', replyText: '完整回复第一行\n完整回复第二行', open: true });
  const card = root.children[1];
  assert.match(summaryOf(card.children[0]).textContent, /完整问题/);
  assert.match(summaryOf(card.children[0]).textContent, /完整回复第一行/);
  assert.equal(editorOf(card).hidden, false);
  assert.equal(composerOf(card).hidden, false);
  editorOf(card).value = '续问内容';
  editorOf(card).emit('input');
  assert.equal(editorOf(card).value, '续问内容');
  card.children[0].children.find(node=>node.className==='tag-close').emit('click');
  assert.equal(card.classList.contains('is-collapsed'), true);
  assert.match(summaryOf(card.children[0]).textContent, /完整回复第一行/);
});
test('completed replies remain visible on their original tag', () => {
  const root = noteTag.makeAnchorTag({ id: 'reply', ordinal: 3, kind: 'discuss', text: '为什么？', status: 'completed', replyText: '因为它保持同一锚点。' });
  assert.ok(summaryOf(root.children[1].children[0]).textContent.includes('为什么？'));
  assert.ok(summaryOf(root.children[1].children[0]).textContent.includes('因为它保持同一锚点。'));
});

test('pending conversations retain their follow-up editor and legacy labels remain readable', () => {
  const conversation = noteTag.makeAnchorTag({ id: 'conversation', ordinal: 1, kind: 'discuss', text: '请解释', status: 'accepted-awaiting-reply', open: true });
  assert.equal(conversation.children[1].hidden, false);
  assert.equal(editorOf(conversation.children[1]).hidden, false);
  const legacyExplain = noteTag.makeAnchorTag({ id: 'legacy', ordinal: 2, kind: 'explain', text: '解释', status: 'completed', replyText: '回答' });
  assert.equal(legacyExplain.children[0].textContent, '2');
});




test('inline label types share complete collapse behavior', () => {
  for (const kind of ['note', 'discuss', 'explain']) {
    const root = noteTag.makeAnchorTag({ id: kind, ordinal: 3, kind, text: 'text', status: 'completed' });
    const card=root.children[1],head=card.children[0];
    assert.ok(card.classList.contains('tag-chat-window'));
    for(let i=0;i<4;i++) {
      const before=card.classList.contains('is-collapsed');
      head.emit('click',{detail:1});head.emit('click',{detail:2});
      assert.equal(card.classList.contains('is-collapsed'),before);
      head.children.find(node => node.className === 'tag-close').emit('click');
      assert.equal(card.classList.contains('is-collapsed'),!before);
      if(!before) for(const child of card.children.slice(1)) if(child.className!=='tag-menu-actions') assert.equal(child.hidden,true,'collapsed hides '+child.className);
    }
  }
});

// DOM callbacks only: host admission and app lifecycle races require Electron.
function discussion(data = {}, actions = {}) {
  const root = noteTag.makeAnchorTag({ id: 'thread', ordinal: 1, kind: 'discuss',
    text: 'FIRST', status: 'draft', open: true, ...data }, actions);
  const card = root.children[1];
  return { root, card, editor: editorOf(card),
    send: sendOf(card) };
}

test('late acknowledgements preserve newer edits and leave another tag draft untouched', async () => {
  let accept;
  const drafts = new Map();
  const first = discussion({}, { save: () => new Promise(resolve => { accept = resolve; }),
    onDraft: (id, value) => drafts.set(id, value) });
  const other = discussion({ id: 'other' }, { onDraft: (id, value) => drafts.set(id, value) });
  first.editor.value = 'FIRST';
  const pending = first.send.emitAsync('click');
  first.editor.value = 'SECOND'; first.editor.emit('input');
  other.editor.value = 'OTHER EDIT'; other.editor.emit('input');
  accept({ text: 'FIRST' }); await pending;
  assert.equal(first.editor.value, 'SECOND');
  assert.equal(other.editor.value, 'OTHER EDIT');
  assert.deepEqual([...drafts], [['thread', 'SECOND'], ['other', 'OTHER EDIT']]);
  assert.equal(first.send.disabled, false);
});

test('rejection or provider exception retains component input and releases send', async () => {
  for (const outcome of ['rejected', 'exception']) {
    const view = discussion({}, { save: async () => {
      if (outcome === 'exception') throw new Error('controlled failure');
      return null;
    } });
    view.editor.value = 'UNSENT'; view.editor.emit('input');
    await view.send.emitAsync('click');
    assert.equal(view.editor.value, 'UNSENT');
    assert.equal(view.editor.hidden, false);
    assert.equal(view.send.disabled, false);
  }
});

test('repeated component sends reserve once until the receipt settles', async () => {
  let calls = 0, accept;
  const view = discussion({}, { save: () => {
    calls++;
    return new Promise(resolve => { accept = resolve; });
  } });
  view.editor.value = 'FIRST';
  const first = view.send.emitAsync('click');
  await view.send.emitAsync('click');
  assert.equal(calls, 1);
  accept({ text: 'FIRST' }); await first;
  assert.equal(view.editor.value, '');
  assert.equal(view.send.disabled, false);
});

function projectionFixture(values) {
  let projectId = 'P', messages = [];
  const persisted = [];
  const projection = createTagSessionProjection({ currentProjectId: () => projectId,
    tags: () => values.values(), persistTag: tag => persisted.push(tag.id), renderTags() {} });
  return { persisted, apply: () => projection.apply([], { projectId,
    getMessages: () => messages, ensureMessage: async () => {} }),
    messages: next => { messages = next; }, project: next => { projectId = next; } };
}

test('historical replies cannot complete the current request or overwrite an unsent draft', () => {
  const tag = { id: 'T', projectId: 'P', requestId: 'B', status: 'draft', text: 'NEW DRAFT',
    draftText: 'NEW DRAFT', history: [{ requestId: 'A', question: 'OLD' }, { requestId: 'B', question: 'SENT' }] };
  const f = projectionFixture(new Map([[tag.id, tag]]));
  f.messages([{ id: 'A-message', requestId: 'A', role: 'qa', text: 'OLD REPLY' }]); f.apply();
  assert.equal(tag.status, 'draft'); assert.equal(tag.text, 'NEW DRAFT');
  assert.equal(tag.replyText, ''); assert.equal(tag.history[0].reply, 'OLD REPLY');
  f.messages([{ id: 'A-message', requestId: 'A', role: 'qa', text: 'OLD REPLY' },
    { id: 'B-message', requestId: 'B', role: 'qa', text: 'NEW REPLY' }]); f.apply();
  assert.equal(tag.status, 'draft'); assert.equal(tag.draftText, 'NEW DRAFT');
  assert.equal(tag.replyText, 'NEW REPLY');
  assert.deepEqual(tag.history.map(entry => entry.reply), ['OLD REPLY', 'NEW REPLY']);
  const writes = f.persisted.length;
  f.apply();
  assert.equal(f.persisted.length, writes, 'unchanged identities do not rewrite tag persistence');
});

test('project switching isolates colliding request identities and local drafts', () => {
  const first = { id: 'first', projectId: 'P', requestId: 'R', status: 'accepted-awaiting-reply' };
  const second = { id: 'second', projectId: 'Q', requestId: 'R', status: 'draft', draftText: 'Q DRAFT' };
  const f = projectionFixture(new Map([[first.id, first], [second.id, second]]));
  f.messages([{ id: 'P-message', requestId: 'R', role: 'qa', text: 'P REPLY' }]); f.apply();
  assert.equal(first.replyText, 'P REPLY'); assert.equal(second.messageId, undefined);
  f.project('Q'); f.messages([]); f.apply();
  assert.equal(first.replyText, ''); assert.equal(second.replyText, '');
  f.messages([{ id: 'Q-message', requestId: 'R', role: 'qa', text: 'Q REPLY' }]); f.apply();
  assert.equal(second.replyText, 'Q REPLY'); assert.equal(second.draftText, 'Q DRAFT');
  assert.equal(first.messageId, 'P-message'); assert.equal(first.replyText, '');
});

test('projection invalidation ignores draft typing and anchor movement but notices replies', () => {
  const tag = { id: 'T', kind: 'discuss', status: 'draft', text: 'FIRST',
    anchor: { start: 1, end: 5, quote: 'QUOTE' } };
  const before = tagProjectionContent(tag);
  tag.text = 'SECOND'; tag.draftText = 'SECOND'; tag.anchor.start = 10; tag.anchor.end = 14;
  assert.equal(tagProjectionContent(tag), before, 'draft and coordinate changes retain interactive roots');
  tag.replyText = 'CANONICAL REPLY';
  assert.notEqual(tagProjectionContent(tag), before);
});

test('drift is advisory and task receipts preserve newer discussion input', async () => {
  let accept, calls=0;
  const drafts=[];
  const root=noteTag.makeAnchorTag({id:'drift-task',ordinal:1,kind:'discuss',anchorKind:'text-selection',text:'old question',draftText:'new task',resolution:{anchor:null,advisory:'原位置未找到'}}, {
    confirmTask:()=>true,
    execute:async(_id,text)=>{calls++;assert.equal(text,'new task');return new Promise(resolve=>{accept=resolve;});},
    onDraft:(_id,text)=>drafts.push(text),
  });
  const card=root.children[1],editor=editorOf(card),button=actionsOf(card).children.find(node=>node.className==='tag-execute');
  const advisory=card.children[0].children.find(node=>node.className==='note-source-change');
  assert.equal(advisory.textContent,'原位置未找到');assert.equal(button.disabled,false);
  const pending=button.emitAsync('click');
  await Promise.resolve();
  assert.equal(sendOf(card).disabled,true);assert.equal(button.disabled,true);
  await button.emitAsync('click');assert.equal(calls,1);
  editor.value='newer input';editor.emit('input');accept({accepted:true});await pending;
  assert.equal(editor.value,'newer input');assert.equal(drafts.at(-1),'newer input');
  editor.value='';await button.emitAsync('click');assert.equal(calls,1,'empty task must not resend historical question');
});

test('drift retains the captured page, file version and quotation rather than similar live text',()=>{
  const root=noteTag.makeAnchorTag({id:'frozen-origin',ordinal:1,kind:'discuss',relPath:'project/chapter/report.pdf',anchorKind:'pdf-selection',anchor:{page:9,quote:'similar'},material:{anchor:{page:3,quote:'original'}},information:{source:{digest:'a1b2c3d4'.repeat(8)},location:{label:'第 3 页'}},resolution:{anchor:null}},{});
  const card=root.children[1],source=card.children.find(node=>node.className==='tag-source');
  assert.match(source.children[0].textContent,/report\.pdf.*第 3 页.*a1b2c3d4/);
  assert.doesNotMatch(source.children[0].textContent,/project\/chapter/);
  assert.equal(source.children[1].textContent,'original');
  assert.equal(card.children[0].children.find(node=>node.className==='note-source-change').textContent,'原位置未找到');
});

test('file discussion hides positional advisory and only confirmed acceptance clears its composer', async () => {
  let receipt={accepted:false};
  const root=noteTag.makeAnchorTag({id:'whole-file',ordinal:2,kind:'discuss',anchorKind:'file',draftText:'task',resolution:{advisory:'原位置未找到'},anchor:{scope:'file'},relPath:'whole.txt'}, {confirmTask:()=>true,execute:async()=>receipt});
  const card=root.children[1],editor=editorOf(card),button=actionsOf(card).children.find(node=>node.className==='tag-execute');
  assert.equal(card.children[0].children.find(node=>node.className==='note-source-change').hidden,true);
  await button.emitAsync('click');assert.equal(editor.value,'task');
  receipt={accepted:true,clearDraft:false};await button.emitAsync('click');assert.equal(editor.value,'task');
  receipt={accepted:true};await button.emitAsync('click');assert.equal(editor.value,'');
});

test('cancelling a background task or editing while its confirmation is open does not submit', async () => {
  let confirm, calls=0;
  const root=noteTag.makeAnchorTag({id:'task-confirm',ordinal:1,kind:'discuss',text:'prior question',draftText:'original draft',open:true}, {confirmTask:()=>new Promise(resolve=>{confirm=resolve;}),execute:async()=>{calls++;return {accepted:true};}});
  const card=root.children[1],editor=editorOf(card),button=actionsOf(card).children.find(node=>node.className==='tag-execute');
  const cancelled=button.emitAsync('click');confirm(false);await cancelled;
  assert.equal(editor.value,'original draft');assert.equal(calls,0);
  const stale=button.emitAsync('click');editor.value='new draft';editor.emit('input');confirm(true);await stale;
  assert.equal(editor.value,'new draft');assert.equal(calls,0);
});

test('advisory changes invalidate projected tag content without changing its origin', () => {
  const tag={id:'advisory',kind:'discuss',material:{anchor:{quote:'original'}},resolution:{advisory:null,locationStatus:'exact',contentStatus:'unchanged'}};
  const before=tagProjectionContent(tag);
  tag.resolution={advisory:'原位置未找到',locationStatus:'unresolved',contentStatus:'unknown'};
  assert.notEqual(tagProjectionContent(tag),before);
  assert.equal(tag.material.anchor.quote,'original');
});

const part = (parent, name) => parent.children.find(node => node.className === name);

test('discussion preview and full disclosure follow the original reference, not the changed selection or a neighboring note', () => {
  const quote = '原'.repeat(41) + '𠀀\n  **不是 Markdown**\n末行';
  const original = {start: 0, end: quote.length, quote};
  const live = {start: 2, end: 4, quote: '改写'};
  const calls = [];
  const {card, editor} = discussion({anchorKind:'text-selection', originAnchor:original, anchor:live,
    material:{anchor:{quote:'unrelated'},excerpt:'excerpt only'},relPath:'章节/资料.md',materialDigest:'12345678'.repeat(8),
    information:{location:{label:'第 1 行第 1 列'}}, resolution:{anchor:live,locationStatus:'exact',contentStatus:'modified',targetDigest:'abcdefab'.repeat(8)}},
    {sourceText:()=> '首\n改写',onDraft:()=>calls.push('draft'),save:()=>calls.push('send'),execute:()=>calls.push('task'),onOpen:()=>calls.push('open')});
  const preview = part(card,'tag-binding'), details = part(card,'tag-source');
  assert.equal(part(preview,'tag-binding-excerpt').textContent,`原引文：${'原'.repeat(41)}𠀀…`);
  assert.equal(part(preview,'tag-binding-file').textContent,'资料.md');
  assert.match(part(card,'tag-binding-notice').children[0].textContent,/本地备注不会自动附带/);
  preview.emit('click');
  assert.equal(preview.getAttribute('aria-expanded'),'true');
  assert.equal(part(details,'tag-source-quote').textContent,quote);
  assert.match(part(details,'tag-source-summary').textContent,/第 1 行.*12345678/);
  assert.match(part(details,'tag-source-identity').textContent,/章节\/资料.md.*版本已变化.*abcdefab/);
  assert.match(part(details,'tag-source-current').textContent,/当前位置：第 2 行.*内容可能已变/);
  assert.equal(part(details,'tag-source-passage').textContent,'改写');
  assert.match(part(details,'tag-source-help').textContent,/历史版本.*重新选中.*讨论.*新建/);
  part(card.children[0],'tag-ordinal').emit('click');
  assert.equal(preview.getAttribute('aria-expanded'),'false');
  assert.equal(editor.value,'FIRST'); assert.deepEqual(calls,[]);
});

test('even an exact live projection cannot fill a missing original or old version; unresolved guidance respects read-only', () => {
  const anchor = {start:0,end:2,quote:'现文'};
  const {card,root} = discussion({anchorKind:'text-selection',anchor,material:{excerpt:'现文'},
    resolution:{anchor,locationStatus:'exact',contentStatus:'unchanged'}}, {sourceText:()=> '现文'});
  const preview = part(card,'tag-binding'), details = part(card,'tag-source');
  preview.emit('click');
  assert.match(part(preview,'tag-binding-excerpt').textContent,/原引文未知/);
  assert.match(part(details,'tag-source-summary').textContent,/原位置未知/);
  assert.match(part(details,'tag-source-identity').textContent,/原版本未知/);
  assert.doesNotMatch(part(details,'tag-source-quote').textContent,/现文/);
  root.updateConversation({status:'draft',anchor,resolution:{anchor:null},material:{anchor:{quote:'旧文'}}});
  assert.equal(part(details,'tag-source-quote').textContent,'旧文');
  assert.match(part(details,'tag-source-current').textContent,/原位置未找到/);
  assert.equal(part(details,'tag-source-passage').textContent,'');
  assert.match(part(details,'tag-source-comparison').textContent,/无法核实/);
  assert.match(part(details,'tag-source-help').textContent,/未定位标签.*重新定位/);
  root.updateReadOnly(true);
  assert.doesNotMatch(part(details,'tag-source-help').textContent,/重新定位|新建/);
});

test('draft notice distinguishes unsent follow-ups from document writes and tracks late receipts',async()=>{
  let accept;
  const {card,editor,send}=discussion({status:'completed',draftText:'恢复的续问'}, {save:()=>new Promise(resolve=>{accept=resolve;})});
  const badge=part(part(card,'tag-binding-notice'),'tag-draft-state');
  assert.equal(badge.hidden,false); assert.match(badge.textContent,/未发送.*不写入原文件/);
  assert.doesNotMatch(badge.textContent,/已保存/);
  const sent=send.emitAsync('click'); editor.value='新的草稿'; editor.emit('input'); accept({text:'恢复的续问'}); await sent;
  assert.equal(badge.hidden,false); assert.equal(editor.value,'新的草稿');
  const next=send.emitAsync('click'); accept({text:'新的草稿'}); await next;
  assert.equal(badge.hidden,true);
});

test('moving an unchanged quote updates only the current location, even before the annotation package arrives', () => {
  const origin = {start:2,end:4,quote:'原文'};
  let buffer = '甲\n原文';
  const {card,root} = discussion({anchorKind:'text-selection',anchor:origin,originAnchor:origin,
    relPath:'笔记.txt',material:{anchor:origin,materialText:buffer},materialDigest:'a'.repeat(64),
    resolution:{anchor:origin,targetDigest:'a'.repeat(64),locationStatus:'exact',contentStatus:'unchanged'}}, {sourceText:()=>buffer});
  const source=part(card,'tag-source');
  part(card,'tag-binding').emit('click');
  buffer='乙\n'+buffer;
  root.updateAnchor({...origin,start:4,end:6});
  assert.match(part(source,'tag-source-summary').textContent,/第 2 行/);
  assert.match(part(source,'tag-source-current').textContent,/第 3 行.*位置已变化/);
  assert.match(part(source,'tag-source-comparison').textContent,/与原引文相同/);
  assert.equal(part(source,'tag-source-passage').hidden,true);
  assert.equal(part(source,'tag-source-quote').textContent,'原文');
  buffer='乙\n甲\n别处';
  root.updateAnchor({...origin,start:4,end:6});
  assert.match(part(source,'tag-source-current').textContent,/当前位置未核实/);
  assert.equal(part(source,'tag-source-quote').textContent,'原文');
});

test('file, point and region previews do not present context or a display excerpt as selected text', () => {
  for (const anchorKind of ['file','text-point','pdf-region']) {
    const {card}=discussion({anchorKind,material:{excerpt:'区域说明',pointContext:{before:'附近文字'}},anchor:{quote:'现文'}});
    const preview=part(card,'tag-binding');
    assert.doesNotMatch(part(preview,'tag-binding-excerpt').textContent,/现文|原引文|区域说明|附近文字/);
    preview.emit('click');
    const source=part(card,'tag-source');
    assert.equal(part(source,'tag-source-quote').hidden,true);
    if(anchorKind==='text-point')assert.match(part(source,'tag-source-context').textContent,/附近原文：附近文字/);
  }
});

test('a recorded context quote survives a version change and an empty current document', () => {
  const anchor = {start:0,end:2,quote:'旧文'};
  let current = anchor.quote;
  const {card,root}=discussion({anchorKind:'text-selection',anchor,originAnchor:{start:0,end:2},
    materialDigest:'a'.repeat(64),information:{location:{context:{quote:'旧文'},label:'第 1 行第 1 列'}},
    resolution:{anchor,locationStatus:'exact',contentStatus:'unchanged',targetDigest:'b'.repeat(64)}}, {sourceText:()=>current});
  const preview=part(card,'tag-binding'),source=part(card,'tag-source');
  assert.equal(part(preview,'tag-binding-warning').textContent,'版本已变化');
  preview.emit('click');
  assert.equal(part(source,'tag-source-quote').textContent,'旧文');
  assert.match(part(source,'tag-source-current').textContent,/当前位置：第 1 行/);
  current='';
  root.updateAnchor({...anchor});
  assert.match(part(source,'tag-source-current').textContent,/当前位置未核实/);
  assert.equal(part(source,'tag-source-help').hidden,false);
  assert.equal(part(source,'tag-source-quote').textContent,'旧文');
  assert.equal(part(source,'tag-source-passage').textContent,'');
});

test('an open disclosure follows changes, loss and undo without replacing its original or draft', () => {
  const origin={start:0,end:2,quote:'原文'};
  let current='原文';
  const {root,card,editor}=discussion({anchorKind:'text-selection',originAnchor:origin,anchor:origin,
    resolution:{anchor:origin,locationStatus:'exact'}}, {sourceText:()=>current});
  const source=part(card,'tag-source');
  part(card,'tag-binding').emit('click');
  editor.value='仍在输入';
  current='新内容';
  root.updateLocation({anchor:{start:0,end:3,quote:current},locationStatus:'estimated',contentStatus:'modified'});
  assert.match(part(source,'tag-source-comparison').textContent,/位置可能偏移/);
  assert.equal(part(source,'tag-source-passage').textContent,current);
  current='';
  root.updateLocation({anchor:null,locationStatus:'orphaned'});
  assert.equal(part(source,'tag-source-passage').textContent,'');
  assert.match(part(source,'tag-source-comparison').textContent,/无法核实/);
  current=origin.quote;
  root.updateLocation({anchor:origin,locationStatus:'exact'});
  assert.match(part(source,'tag-source-comparison').textContent,/与原引文相同/);
  assert.equal(part(source,'tag-source-quote').textContent,origin.quote);
  assert.equal(editor.value,'仍在输入');
});
