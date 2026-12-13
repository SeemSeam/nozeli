import test from 'node:test';
import assert from 'node:assert/strict';
import {bindComposerKeys, composerShortcutHint} from '../src/renderer/conversation-composer-keys.mjs';

// A composer double with only what the key binding touches: a text value, a
// caret, and real EventTarget semantics so listener order and preventDefault
// behave as in the browser.
class Key extends Event {
  constructor(key, options = {}) {
    super('keydown', { bubbles: true, cancelable: true });
    this.key = key; this.repeat = Boolean(options.repeat); this.isComposing = Boolean(options.isComposing); this.keyCode = options.keyCode ?? 0;
    for (const modifier of ['shiftKey', 'ctrlKey', 'metaKey', 'altKey']) this[modifier] = Boolean(options[modifier]);
  }
}
class Input extends EventTarget {
  constructor(value = '') {
    super(); this.value = value; this.caret = value.length; this.readOnly = false; this.disabled = false; this.inputs = 0;
    this.addEventListener('input', () => { this.inputs++; this.caret = this.selectionStart; });
  }
  get selectionStart() { return this.caret; }
  get selectionEnd() { return this.caret; }
  setSelectionRange(start, end) { assert.equal(start, end); this.caret = start; }
  key(key, options = {}) { const event = new Key(key, options); this.dispatchEvent(event); return event.defaultPrevented; }
}
const setup = ({ sent = [], value = '', composing = false, ...rest } = {}) => {
  const input = new Input(value), calls = { send: [], queue: [] };
  bindComposerKeys(input, { isComposing: () => composing, send: () => calls.send.push(input.value), queue: () => calls.queue.push(input.value), history: () => sent, ...rest });
  return { input, calls };
};

test('↑ walks back through earlier sent texts and ↓ walks forward, one per key', () => {
  const { input } = setup({ sent: ['first', 'second', 'third'] });
  assert.equal(input.key('ArrowUp'), true); assert.equal(input.value, 'third');
  assert.equal(input.key('ArrowUp'), true); assert.equal(input.value, 'second');
  assert.equal(input.key('ArrowUp'), true); assert.equal(input.value, 'first');
  assert.equal(input.key('ArrowDown'), true); assert.equal(input.value, 'second');
  assert.equal(input.key('ArrowDown'), true); assert.equal(input.value, 'third');
});

test('↓ past the newest restores the draft that was being written', () => {
  const { input } = setup({ sent: ['earlier', 'latest'], value: 'unsent dra' });
  assert.equal(input.key('ArrowUp'), true); assert.equal(input.value, 'latest');
  assert.equal(input.key('ArrowUp'), true); assert.equal(input.value, 'earlier');
  assert.equal(input.key('ArrowDown'), true); assert.equal(input.value, 'latest');
  assert.equal(input.key('ArrowDown'), true); assert.equal(input.value, 'unsent dra');
  assert.equal(input.key('ArrowDown'), false, 'nothing more to recall: the key keeps its normal meaning');
});

test('↑ at the oldest keeps that text and swallows the key', () => {
  const { input } = setup({ sent: ['only', 'newest'] });
  input.key('ArrowUp'); input.key('ArrowUp'); assert.equal(input.value, 'only');
  input.caret = 0;
  assert.equal(input.key('ArrowUp'), true); assert.equal(input.value, 'only'); assert.equal(input.caret, 0, 'the text and the caret both stay, as in a shell');
});

test('an empty history leaves the arrows alone', () => {
  const { input } = setup({ sent: [] });
  assert.equal(input.key('ArrowUp'), false); assert.equal(input.key('ArrowDown'), false); assert.equal(input.value, '');
});

test('a multi-line draft only yields on its first line for ↑ and its last line for ↓', () => {
  const { input } = setup({ sent: ['sent before'], value: 'line one\nline two' });
  input.caret = 'line one\nline t'.length;
  assert.equal(input.key('ArrowUp'), false); assert.equal(input.value, 'line one\nline two');
  input.caret = 0;
  assert.equal(input.key('ArrowUp'), true); assert.equal(input.value, 'sent before');
  input.key('ArrowDown'); assert.equal(input.value, 'line one\nline two'); assert.equal(input.caret, 'line one\nline two'.length);
  input.caret = 3;
  assert.equal(input.key('ArrowDown'), false, 'the caret is not on the last line');
});

test('inside a recalled multi-line text ↑ keeps moving the caret until the first line', () => {
  const { input } = setup({ sent: ['older one', 'two\nlines'], value: 'start' });
  input.key('ArrowUp'); assert.equal(input.value, 'two\nlines'); assert.equal(input.caret, 'two\nlines'.length);
  assert.equal(input.key('ArrowUp'), false); assert.equal(input.value, 'two\nlines');
  input.caret = 0;
  assert.equal(input.key('ArrowUp'), true); assert.equal(input.value, 'older one');
});

test('a selected range is left to the arrow keys', () => {
  const input = new Input('abc');
  bindComposerKeys(input, { isComposing: () => false, send() {}, history: () => ['older'] });
  input.caret = 1; Object.defineProperty(input, 'selectionEnd', { value: 3, configurable: true });
  assert.equal(input.key('ArrowUp'), false); assert.equal(input.value, 'abc');
});

test('recalled text is announced through an input event so autosave, autosize and pickers follow', () => {
  const { input } = setup({ sent: ['saved text'] });
  const before = input.inputs;
  input.key('ArrowUp');
  assert.equal(input.inputs, before + 1); assert.equal(input.value, 'saved text'); assert.equal(input.caret, 'saved text'.length);
});

test('consecutive duplicates and empty entries are skipped', () => {
  const { input } = setup({ sent: ['go', 'go', '', '  ', 'go on', 'go on', 'stop'] });
  const seen = [];
  for (let index = 0; index < 5; index++) { input.key('ArrowUp'); seen.push(input.value); }
  assert.deepEqual(seen, ['stop', 'go on', 'go', 'go', 'go']);
});

test('newly sent texts join the recall list without rebinding', () => {
  const sent = ['first'], { input } = setup({ sent });
  sent.push('second');
  input.key('ArrowUp'); assert.equal(input.value, 'second');
});

test('sending or queueing ends browsing; a cleared composer does not resume it', () => {
  const sent = ['first'], { input, calls } = setup({ sent, canQueue: () => true });
  input.value = 'typed'; input.caret = 5;
  input.key('Enter'); assert.deepEqual(calls.send, ['typed']);
  sent.push('typed'); input.value = ''; input.caret = 0;
  input.key('ArrowUp'); assert.equal(input.value, 'typed');
  input.value = 'typed'; input.caret = 5; input.key('Tab'); assert.deepEqual(calls.queue, ['typed']);
});

test('an edited recall keeps its place: ↑ still goes earlier and ↓ returns to the saved draft', () => {
  const { input } = setup({ sent: ['one', 'two'], value: 'my draft' });
  input.key('ArrowUp'); input.value = 'two changed'; input.caret = 11;
  input.key('ArrowUp'); assert.equal(input.value, 'one');
  input.key('ArrowDown'); assert.equal(input.value, 'two', 'an edit of a recalled text is not kept, as in a shell');
  input.key('ArrowDown'); assert.equal(input.value, 'my draft');
});

test('a history that shrank below the browsing position restarts from the draft', () => {
  const sent = ['a', 'b', 'c'], { input } = setup({ sent });
  input.key('ArrowUp'); input.key('ArrowUp'); assert.equal(input.value, 'b');
  sent.splice(0, 3, 'x'); input.value = ''; input.caret = 0;
  input.key('ArrowUp'); assert.equal(input.value, 'x');
});

test('arrows are ignored while composing, with modifiers, on a read-only input or when a picker already used them', () => {
  const composing = setup({ sent: ['x'], composing: true }).input;
  assert.equal(composing.key('ArrowUp'), false); assert.equal(composing.value, '');
  for (const options of [{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
    const { input } = setup({ sent: ['x'] });
    assert.equal(input.key('ArrowUp', options), false); assert.equal(input.value, '');
  }
  const readOnly = setup({ sent: ['x'] }).input; readOnly.readOnly = true;
  assert.equal(readOnly.key('ArrowUp'), false); assert.equal(readOnly.value, '');
  // The main composer's pickers listen on the input itself and the shared keys
  // on its form, so a picker always handles its arrows first. A listener that
  // runs first and prevents the default stands in for that order here.
  const picked = new Input('');
  picked.addEventListener('keydown', event => event.preventDefault());
  bindComposerKeys(picked, { isComposing: () => false, send() {}, history: () => ['x'] });
  assert.equal(picked.key('ArrowUp'), true, 'the picker owns the key'); assert.equal(picked.value, '', 'and no history is recalled');
});

test('an input without a history source keeps plain arrows and the shorter hint', () => {
  const input = new Input('');
  bindComposerKeys(input, { isComposing: () => false, send() {} });
  assert.equal(input.key('ArrowUp'), false); assert.equal(input.value, '');
  const enter = composerShortcutHint().split(' ')[0];
  assert.equal(composerShortcutHint(), `${enter} 发送 · Shift + ${enter} 换行`);
  assert.equal(composerShortcutHint(false, true), `${enter} 发送 · Shift + ${enter} 换行 · ↑↓ 历史`);
  assert.equal(composerShortcutHint(true, true), `${enter} 发送 · Shift + ${enter} 换行 · ↑↓ 历史 · Tab 排队 · Esc 后按 Tab 移焦`);
});
