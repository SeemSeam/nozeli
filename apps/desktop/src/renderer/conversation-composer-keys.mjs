import {menuShortcut} from './context-menu.mjs';

export function isPlainComposerKey(event, composing) {
  return !event.defaultPrevented && !composing && !event.isComposing && event.keyCode !== 229 &&
    !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
}

// The hint names only what this input really does.
export function composerShortcutHint(queue, history = false, action = '发送') {
  const enter = menuShortcut('CmdOrCtrl') === '⌘' ? 'Return' : 'Enter';
  return `${enter} ${action} · Shift + ${enter} 换行${history ? ' · ↑↓ 历史' : ''}${queue ? ' · Tab 排队 · Esc 后按 Tab 移焦' : ''}`;
}

// CLI-style recall for one composer: ↑ shows an earlier sent text, ↓ a later
// one, and ↓ past the newest restores the draft the user was writing. A
// multi-line text only yields when the caret sits on its first (↑) or last (↓)
// line, so the arrows keep moving the caret inside the text otherwise. The
// list is read on every key, so newly sent texts appear on their own.
function bindInputHistory(input, read) {
  let position = null, draft = '';
  const items = () => {
    const list = [];
    for (const value of read()) { const text = String(value ?? ''); if (text.trim() && list.at(-1) !== text) list.push(text); }
    return list;
  };
  const show = text => {
    input.value = text;
    input.setSelectionRange?.(text.length, text.length);
    // Autosave, autosize and mention pickers all listen to `input`.
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const resync = list => {
    // A sent text is cleared by its sender, never by a key: that ends browsing.
    if (position !== null && (position >= list.length || input.value === '' && list[position] !== '')) { position = null; draft = ''; }
  };
  return {
    reset() { position = null; draft = ''; },
    up() {
      const { value } = input, start = input.selectionStart, end = input.selectionEnd, firstBreak = value.indexOf('\n');
      if (start !== end || firstBreak !== -1 && start > firstBreak) return false;
      const list = items();
      resync(list);
      if (!list.length) return position !== null;
      if (position === null) { draft = value; position = list.length - 1; }
      else if (position === 0) return true;
      else position--;
      show(list[position]);
      return true;
    },
    down() {
      const { value } = input, start = input.selectionStart, end = input.selectionEnd, lastBreak = value.lastIndexOf('\n');
      if (start !== end || lastBreak !== -1 && end <= lastBreak) return false;
      const list = items();
      resync(list);
      if (position === null) return false;
      if (position < list.length - 1) { position++; show(list[position]); }
      else { position = null; show(draft); }
      return true;
    },
  };
}

export function bindComposerKeys(input, {root = input, isComposing, send, canQueue, queue, onLeaveTab, keepEscape = false, history: readHistory = null}) {
  let leaveWithTab = false;
  const history = readHistory ? bindInputHistory(input, readHistory) : null;
  const clear = () => {
    if (!leaveWithTab) return;
    leaveWithTab = false;
    onLeaveTab?.(false);
  };
  input.addEventListener('blur', clear);
  root.addEventListener('keydown', event => {
    if (event.target !== input || !isPlainComposerKey(event, isComposing())) return;
    const editable = !input.readOnly && !input.disabled;
    if (event.key === 'Escape' && queue && editable && input.value.trim()) {
      leaveWithTab = true;
      onLeaveTab?.(true);
      if (keepEscape) { event.preventDefault(); event.stopPropagation(); }
    } else if (event.key === 'Tab') {
      if (leaveWithTab) { clear(); return; }
      if (!editable || !input.value.trim() || !queue || !canQueue()) return;
      event.preventDefault();
      if (!event.repeat) { history?.reset(); queue(); }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (editable && !event.repeat) { history?.reset(); send(); }
    } else if (history && editable && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      // A mention or skill picker handles its own arrows first and prevents
      // the default; `isPlainComposerKey` has already yielded to it.
      if (event.key === 'ArrowUp' ? history.up() : history.down()) event.preventDefault();
    }
  });
}
