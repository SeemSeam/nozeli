import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mountFrozenChangeReader, frozenChangePresentation, mountTexPdfComparison } from '../src/renderer/frozen-change-reader.mjs';

// Match the action-button primitives in surface-identity-state's DOM fixture;
// MergeView remains injected, while action SVGs and accessibility stay real.
const previousDocument = globalThis.document;
after(() => { if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument; });
class Node {
  constructor(document, tag = 'div', namespaceURI) {
    this.ownerDocument = document; this.tagName = tag; this.namespaceURI = namespaceURI; this.children = []; this.style = { visibility: '' };
    this.attributes = new Map(); this.listeners = new Map(); this.inert = false; this.isConnected = true; this.dataset = {};
    const classes = new Set();
    this.classList = {
      add: (...names) => names.forEach(name => classes.add(name)),
      remove: (...names) => names.forEach(name => classes.delete(name)),
      contains: name => classes.has(name),
      toggle(name, force) { if (force) classes.add(name); else classes.delete(name); return Boolean(force); },
    };
  }
  append(...children) { for (const child of children) { if (typeof child === 'object') child.parent = this; this.children.push(child); } }
  prepend(child) { child.parent = this; this.children.unshift(child); }
  insertBefore(child, next) { child.parent = this; this.children.splice(this.children.indexOf(next), 0, child); }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); this.isConnected = false; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(name, fn) { this.listeners.set(name, fn); }
  querySelector(selector) {
    const match = /^:scope > \.([\w-]+)$/.exec(selector);
    assert(match, 'Unsupported fixture selector: ' + selector);
    return this.children.find(child => child.classList?.contains(match[1]) || String(child.className || '').split(' ').includes(match[1])) ?? null;
  }
  click() { return this.listeners.get('click')?.(); }
  focus(options) { this.ownerDocument.activeElement = this; this.focusOptions = options; }
}
function fixture(invoke, onExit) {
  const document = {
    createElement(tag) { return new Node(this, tag); },
    createElementNS(namespaceURI, tag) { return new Node(this, tag, namespaceURI); },
    addEventListener() {},
  };
  // uiIcon resolves the same global document as the fixture's ownerDocument.
  globalThis.document = document;
  const parent = new Node(document), reading = new Node(document), comparison = new Node(document);
  const editor = { buffer: 'unsaved draft', undo: ['original'], selection: { anchor: 2, head: 5 } };
  reading.editor = editor; reading.scrollTop = 712; reading.append(new Node(document));
  comparison.inert = true; comparison.style.visibility = 'visible'; comparison.setAttribute('aria-hidden', 'false');
  parent.append(reading, comparison); reading.focus();
  const mounts = [], navigation = []; let destroyed = 0, projectId = 'p';
  const reader = mountFrozenChangeReader({ parent, invoke, onExit, currentProjectId: () => projectId, mountDiff(options) {
    mounts.push(options); options.parent.replaceChildren(new Node(document)); options.onNavigate(-1, 2);
    return { navigate: direction => navigation.push(direction), destroy() { destroyed++; options.parent.replaceChildren(); } };
  } });
  return { reader, parent, reading, comparison, editor, mounts, navigation, document,
    destroyed: () => destroyed, switchProject: () => { projectId = 'other'; } };
}
const target = { projectId: 'p', changeSetId: 'frozen', fileId: 'opaque-id' };
const available = { availability: 'available', file: { path: '中文\nname.ts' }, before: { text: 'before\n' }, after: { text: 'after' } };

test('opens exact immutable before/after, navigates hunks and returns the retained editor unchanged', async () => {
  const calls = [], f = fixture(async (...args) => { calls.push(args); return { ok: true, value: available }; });
  const selection = f.editor.selection, undo = f.editor.undo;
  assert.equal((await f.reader.open(target)).ok, true);
  assert.deepEqual(calls, [['managed.changes.read', target]]);
  assert.equal(f.mounts[0].leftText, 'before\n'); assert.equal(f.mounts[0].rightText, 'after');
  assert.equal(f.reading.inert, true); assert.equal(f.reading.style.visibility, 'hidden');
  assert.equal(f.parent.children[0], f.reading);
  const overlay = f.parent.children[2], head = overlay.children[0];
  const navigation = head.children[1].children[0];
  assert.deepEqual([navigation.children[0].dataset.action, navigation.children[2].dataset.action], ['diff-previous', 'diff-next']);
  for (const button of [navigation.children[0], navigation.children[2]]) {
    assert(button.getAttribute('aria-label'));
    assert(button.querySelector(':scope > .ui-icon'));
  }
  navigation.children[0].click(); navigation.children[2].click();
  assert.deepEqual(f.navigation, [-1, 1]);
  head.children[1].children.at(-1).click();
  assert.equal(f.reader.active, false); assert.equal(f.destroyed(), 1);
  assert.deepEqual(f.parent.children, [f.reading, f.comparison]);
  assert.equal(f.reading.editor, f.editor); assert.equal(f.editor.buffer, 'unsaved draft');
  assert.equal(f.editor.selection, selection); assert.equal(f.editor.undo, undo); assert.equal(f.reading.scrollTop, 712);
  assert.equal(f.reading.inert, false); assert.equal(f.reading.style.visibility, ''); assert.equal(f.reading.getAttribute('aria-hidden'), null);
  assert.equal(f.comparison.inert, true); assert.equal(f.comparison.style.visibility, 'visible'); assert.equal(f.comparison.getAttribute('aria-hidden'), 'false');
  assert.equal(f.document.activeElement, f.reading); assert.deepEqual(f.reading.focusOptions, { preventScroll: true });
});

test('absent sides differ from unavailable text and empty files are valid', () => {
  for (const [before, after] of [[null, { text: '' }], [{ text: '' }, null], [{ text: '' }, { text: '' }]]) {
    assert.deepEqual(frozenChangePresentation({ ...available, before, after }), { path: available.file.path, leftPath: available.file.path, rightPath: available.file.path, beforeMode:null, afterMode:null, modeChange:null, text: true, before: '', after: '' });
  }
  for (const side of [undefined, {}, { bytes: 100 }]) {
    assert.equal(frozenChangePresentation({ ...available, before: side }).text, false);
  }
});

test('binary, symlink/gitlink, non-UTF8 and oversized evidence show truthful reasons and never mount a diff', async () => {
  for (const reason of ['binary', 'special-file', 'non-utf8', 'byte-budget', 'line-budget']) {
    const f = fixture(async () => ({ ok: true, value: { ...available, availability: 'unsupported', reason } }));
    await f.reader.open(target);
    assert.equal(f.mounts.length, 0);
    const status = f.parent.children[2].children[1].children[0];
    assert.equal(status.textContent, frozenChangePresentation({ ...available, availability: 'unsupported', reason }).reason);
    assert.match(status.textContent, /不会读取当前文件/);
    f.reader.restore(); assert.equal(f.reading.inert, false);
  }
});

test('restoring while evidence is pending prevents late mounting', async () => {
  let resolve;
  const f = fixture(() => new Promise(done => { resolve = done; }));
  const pending = f.reader.open(target); f.reader.restore({ focus: false });
  resolve({ ok: true, value: available });
  assert.deepEqual(await pending, { ok: false, stale: true });
  assert.equal(f.mounts.length, 0); assert.equal(f.parent.children.length, 2);
});

test('a newer change supersedes older pending evidence without replacing retained DOM', async () => {
  const pending = [];
  const f = fixture(() => new Promise(resolve => pending.push(resolve)));
  const first = f.reader.open(target), second = f.reader.open({ ...target, fileId: 'second' });
  pending[1]({ ok: true, value: { ...available, after: { text: 'second' } } }); await second;
  pending[0]({ ok: true, value: available }); assert.equal((await first).stale, true);
  assert.equal(f.mounts.length, 1); assert.equal(f.mounts[0].rightText, 'second');
  f.reader.restore(); assert.equal(f.parent.children[0], f.reading);
});

test('cross-project requests and late replies do not mount evidence', async () => {
  let calls = 0, resolve;
  const f = fixture(() => { calls++; return new Promise(done => { resolve = done; }); });
  assert.equal((await f.reader.open({ ...target, projectId: 'other' })).ok, false); assert.equal(calls, 0);
  const pending = f.reader.open(target); f.switchProject(); f.reader.restore({ focus: false });
  resolve({ ok: true, value: available }); assert.equal((await pending).stale, true); assert.equal(f.mounts.length, 0);
});

test('missing/corrupt evidence remains a visible error, never a live-file fallback', async () => {
  for (const mode of ['throws', 'envelope']) {
    const calls = [], f = fixture(async (method) => {
      calls.push(method);
      if (mode === 'throws') throw Error('retained object missing');
      return { ok: false, error: { message: 'retained object missing' } };
    });
    assert.equal((await f.reader.open(target)).ok, false); assert.equal(f.mounts.length, 0);
    assert.deepEqual(calls, ['managed.changes.read']);
    const diagnostic=f.parent.children[2].children[1].children[1];assert.equal(diagnostic.tagName,'details');assert.equal(diagnostic.children[1].textContent,'retained object missing');
    f.reader.restore(); assert.equal(f.reading.editor, f.editor);
  }
});

test('rename and copy retain both syntax paths, title and exact frozen modes', async () => {
  for (const status of ['R100','C100']) {
    const value={...available,file:{path:'new/module.ts',oldPath:'old/module.py',status},before:{text:'same',mode:'100644'},after:{text:'same',mode:'100755'}};
    const f=fixture(async()=>({ok:true,value}));await f.reader.open(target);
    assert.equal(f.mounts[0].leftPath,'old/module.py');assert.equal(f.mounts[0].rightPath,'new/module.ts');
    const head=f.parent.children[2].children[0];
    assert.equal(head.children[0].children[0].textContent,'module.py → module.ts');
    assert.equal(head.children[0].children.some(child=>child.tagName==='details'),false);
    assert.equal(head.children[0].children[1].textContent,'模式 100644 → 100755');
    f.mounts[0].onNavigate(-1,0);
    assert.equal(head.children[1].children[0].children[1].textContent,'内容相同');
    assert.equal(head.children[1].children[0].children[0].disabled,true);
    f.reader.restore();
  }
});

test('unsupported files retain exact modes from the frozen file manifest',()=>{
 const value={availability:'unsupported',reason:'special-file',file:{path:'link',before:{mode:'100644'},after:{mode:'120000'}},before:null,after:null};
 const presentation=frozenChangePresentation(value);
 assert.equal(presentation.text,false);assert.equal(presentation.modeChange,'100644 → 120000');
});

test('dedicated exit awaits the host without removing its overlay or restoring a nonexistent reader', async () => {
  let finish, exits = 0;
  const f = fixture(async () => ({ok:true,value:available}), () => { exits++; return new Promise(resolve => { finish = resolve; }); });
  await f.reader.open(target);
  const overlay = f.parent.children[2], back = overlay.children[0].children[1].children.at(-1);
  assert.equal(back.getAttribute('aria-label'), '关闭对比');
  const closing = back.click(); assert.equal(back.disabled, true);
  await back.click(); assert.equal(exits, 1);
  assert.equal(f.reader.active, true); assert.equal(f.destroyed(), 0); assert.equal(f.reading.inert, true);
  finish({ok:true}); await closing;
  assert.equal(f.reader.active, true); assert.equal(f.parent.children[2], overlay);
  assert.equal(f.document.activeElement, back);
  f.reader.restore({focus:false});
});

test('host exit failures retain normal and unreadable evidence with an announced retryable error', async () => {
  for (const readable of [true, false]) {
    for (const failure of ['throw', 'envelope', 'false']) {
      const f = fixture(async () => readable ? {ok:true,value:available} : {ok:false,error:{message:'retained object missing'}}, async () => {
        if (failure === 'throw') throw Error('host close failed');
        return failure === 'false' ? false : {ok:false,error:{message:'host close failed'}};
      });
      await f.reader.open(target);
      const overlay = f.parent.children[2], back = overlay.children[0].children[1].children.at(-1), feedback = overlay.children[2].children[0];
      await back.click();
      assert.equal(f.reader.active, true); assert.equal(f.parent.children[2], overlay);
      assert.equal(f.reading.inert, true); assert.equal(back.disabled, false);
      assert.equal(feedback.hidden, false); assert.match(feedback.textContent, /关闭对比失败/);
      assert.equal(feedback.getAttribute('role'), 'status');
      f.reader.restore({focus:false});
    }
  }
});

const legacyTarget={projectId:'p',workId:'work',objectId:'publication',relPath:'report.html'};
function legacyInvoke(calls,file={},versions={}){
 return async(method,args)=>{
  calls.push([method,args]);
  if(method==='managed.review.read')return {ok:true,value:{workId:'work',objectId:'publication',files:[{relPath:'report.html',baselineDigest:'input-digest',candidateDigest:'published-digest',draft:{text:'HUMAN DRAFT MUST NOT APPEAR'},...file}]}};
  if(method==='document.version'){
   if(args.documentSource?.type!=='review'||args.documentSource?.workId!=='work'||args.documentSource?.objectId!=='publication')return {ok:true,value:{kind:'text',digest:'other-source',text:'OTHER SOURCE'}};
   const kind=args.version.kind;
   return {ok:true,value:versions[kind]||{kind:'text',digest:kind==='baseline'?'input-digest':'published-digest',text:kind==='baseline'?'INPUT FROZEN HTML':'PUBLISHED FROZEN HTML'}};
  }
  throw Error('Unexpected live file access: '+method);
 };
}
test('legacy report opens document.version input and published candidate, never human draft or same-path project',async()=>{
 const calls=[],f=fixture(legacyInvoke(calls));await f.reader.open(legacyTarget);
 assert.equal(f.mounts.length,1);assert.equal(f.mounts[0].leftText,'INPUT FROZEN HTML');assert.equal(f.mounts[0].rightText,'PUBLISHED FROZEN HTML');
 f.reader.restore();assert.equal(f.editor.buffer,'unsaved draft');
});
test('legacy missing baseline, binary and oversized material never produce fake empty diffs',async()=>{
 for(const reason of ['baseline-unavailable','binary','size']){
  const calls=[],file=reason==='baseline-unavailable'?{baselineUnavailable:true}:{},versions={baseline:{kind:'unsupported',digest:'input-digest',text:null,unavailable:reason}};
  const f=fixture(legacyInvoke(calls,file,versions));await f.reader.open(legacyTarget);
  assert.equal(f.mounts.length,0);assert.match(f.parent.children[2].children[1].children[0].textContent,/不会读取当前文件代替/);
 }
});
test('legacy real added file alone permits an absent baseline; version identity mismatch stays unavailable',async()=>{
 const calls=[],added=fixture(legacyInvoke(calls,{baselineDigest:null}));await added.reader.open(legacyTarget);
 assert.equal(added.mounts[0].leftText,'');assert.equal(added.mounts[0].rightText,'PUBLISHED FROZEN HTML');
 const mismatch=fixture(legacyInvoke([],{},{candidate:{kind:'text',digest:'wrong-publication',text:'WRONG'}}));await mismatch.reader.open(legacyTarget);
 assert.equal(mismatch.mounts.length,0);
});

test('skipping PDF preview ignores the result without promising to stop compilation', async () => {
  const { document } = fixture();
  const overlay = document.createElement('section'), body = document.createElement('div');
  const header = document.createElement('header'), navigation = document.createElement('nav');
  overlay.append(header, body); header.append(navigation);
  const {promise, resolve} = Promise.withResolvers();
  const preview = mountTexPdfComparison({overlay, body, navigation, header, labels:['左侧','右侧'],
    isCurrent:()=>true, loadComparison:()=>promise, mountPdf:()=>assert.fail('skipped result rendered')});
  const [compile] = header.children[0].children;
  const waiting = compile.click();
  assert.equal(compile.textContent, '跳过本次预览');
  await compile.click();
  assert.equal(compile.disabled, true);
  assert.match(overlay.children[1].children[0].textContent, /等待后台处理结束/);
  resolve({ok:true, value:{before:{pdf:'left'},after:{pdf:'right'}}});
  await waiting;
  assert.equal(compile.disabled, false);
  assert.equal(overlay.children[1].children[0].textContent, '已跳过本次预览。');
  preview.destroy();
});

test('a PDF render failure preserves the previously rendered side and its page navigation', async () => {
  const { document } = fixture();
  const overlay = document.createElement('section'), body = document.createElement('div');
  const header = document.createElement('header'), navigation = document.createElement('nav');
  overlay.append(header, body); header.append(navigation);
  const disposed = [], pageTurns = [];
  let result;
  const preview = mountTexPdfComparison({ overlay, body, navigation, header, labels: ['左侧', '右侧'],
    isCurrent: () => true, loadComparison: async () => ({ ok: true, value: result }),
    async mountPdf({ parent, bytes, onPage }) {
      if (bytes === 'unreadable') throw Error('unreadable PDF');
      parent.append(document.createElement('canvas'));
      const count = 3;
      let page = 1;
      onPage(page, count);
      return {
        current: () => page,
        go(next) { page = next; pageTurns.push([bytes, page]); onPage(page, count); },
        destroy() { disposed.push(bytes); },
      };
    },
  });
  const [compile, toggle] = header.children[0].children;
  result = { before: { pdf: 'old left', root: 'left.tex' }, after: { pdf: 'old right', root: 'right.tex' } };
  await compile.click();
  const panel = overlay.children.at(-1), [left, right] = panel.children;
  const nextPage = left.children[0].children[2].children[2];
  await nextPage.click();
  const previousStage = left.children[1].children[1];
  assert.equal(body.hidden, true);

  result = { before: { pdf: 'unreadable', root: 'failed.tex' }, after: { pdf: 'new right', root: 'new-right.tex' } };
  await compile.click();
  assert.deepEqual(disposed, ['new right']);
  assert.equal(left.children[1].children[1], previousStage);
  assert.match(overlay.children[1].children[0].textContent, /保留上次 PDF/);
  assert.equal(left.children[0].children[1].textContent, 'left.tex');
  assert.equal(right.children[0].children[1].textContent, 'right.tex');
  await nextPage.click();
  assert.deepEqual(pageTurns, [['old left', 2], ['old left', 3]]);

  toggle.click();
  assert.equal(body.hidden, false);
  preview.destroy();
  assert.deepEqual(disposed, ['new right', 'old left', 'old right']);
});
