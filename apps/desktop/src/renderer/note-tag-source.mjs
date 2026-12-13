import './note-tag-source.css';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function previewText(quote) {
  let preview = '', count = 0;
  for (const { segment } of graphemes.segment(quote)) {
    if (count++ === 42) return preview + '…';
    preview += segment;
  }
  return preview;
}

// Offsets in the text editor are UTF-16, LF-normalized. Only use a document
// for line numbers if the given range actually matches it. Never search for a
// similar passage, or derive an original location from the current editor.
function textPosition(anchor, text) {
  const { start, end, quote } = anchor || {};
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) return '';
  if (text == null) return `字符偏移 ${start}–${end}`;
  if (!quote || end - start !== quote.length || !text.startsWith(quote, start)) return '';
  let line = 1, lineStart = 0;
  for (let i = 0; i < start; i++) {
    if (text.charCodeAt(i) === 10) { line++; lineStart = i + 1; }
  }
  return `第 ${line} 行第 ${start - lineStart + 1} 列`;
}

export function originalTextPosition(original, material) {
  return textPosition(original, material.materialText) || '原位置未知';
}

function span(className, text = '') {
  const node = document.createElement('span');
  node.className = className;
  node.textContent = text;
  return node;
}

// This is a view of the annotation reference, not a second material builder.
// The action passes one discussion tag to the host; neither the editor nor the
// preview here supplies the text of that tag to the send transaction.
export function createDiscussionBinding({ source, editor, toggleSource, sourceText }) {
  const preview = document.createElement('button');
  preview.type = 'button'; preview.className = 'tag-binding';
  preview.setAttribute('aria-controls', source.id);
  const action = span('tag-binding-action'), file = span('tag-binding-file');
  const warning = span('tag-binding-warning'), excerpt = span('tag-binding-excerpt');
  preview.append(action, file, warning, excerpt);
  preview.addEventListener('click', event => { event.stopPropagation(); toggleSource(); });
  const notice = span('tag-binding-notice');
  const draft = span('tag-draft-state', '草稿未发送，不写入原文件');
  notice.append(span('tag-binding-privacy', '本地备注不会自动附带'), draft);
  notice.id = source.id + '-notice';
  editor.setAttribute('aria-describedby', notice.id);
  const identity = span('tag-source-identity'), current = span('tag-source-current'), help = span('tag-source-help');
  const comparison = span('tag-source-comparison'), passage = span('tag-source-passage');
  const handoff = source.querySelector(':scope > .tag-source-handoff');
  source.insertBefore(comparison, handoff);
  source.insertBefore(passage, handoff);
  source.append(identity, current, help);
  let position, originalQuote, estimated, textSelection = false, state = '', needsGuidance = false;
  const updateCurrent = () => {
    if (!source.open || source.hidden || !textSelection) {
      comparison.hidden = passage.hidden = true;
      passage.textContent = '';
      return;
    }
    const live = position && sourceText();
    const here = live && textPosition(position, live);
    const same = here && position.quote === originalQuote;
    comparison.hidden = false;
    comparison.textContent = !here ? '现文无法核实，请在正文中核对位置' :
      (estimated ? '现文（位置可能偏移）' : '现文') + (same ? ' · 与原引文相同' : '');
    passage.hidden = !here || Boolean(same);
    passage.textContent = passage.hidden ? '' : position.quote;
    help.hidden = !needsGuidance && Boolean(here);
    current.textContent = [here ? `当前位置：${here}` : '当前位置未核实', state].filter(Boolean).join(' · ');
  };
  function render({ path, kind, point, original, quote, digest, resolution, projected, drift, readOnly }) {
    const wholeFile = kind === 'file';
    textSelection = kind === 'text-selection';
    const target = resolution?.targetDigest;
    const changed = digest && target && digest !== target;
    const lost = !wholeFile && (resolution?.anchor === null || ['unresolved', 'orphaned'].includes(resolution?.locationStatus));
    position = !lost && projected;
    const different = quote && position?.quote && quote !== position.quote;
    const moved = textSelection && Number.isInteger(position?.start) && Number.isInteger(original?.start) && original.start !== position.start;
    const advisory = lost ? '原位置未找到' : wholeFile ? '' : resolution?.advisory ||
      (drift || resolution?.locationStatus === 'estimated' ? '位置可能偏移' : '');
    originalQuote = quote;
    estimated = Boolean(advisory);
    const modification = !wholeFile && (different || resolution?.contentStatus === 'modified') ? '内容可能已变' : '';
    const version = !digest ? '原版本未知' : !target ? '当前版本未知' : changed ? '版本已变化' : '';
    const movement = moved ? '位置已变化' : '';
    warning.textContent = advisory || modification || version || movement || (textSelection && !position ? '当前位置未知' : '');
    warning.hidden = !warning.textContent;
    file.textContent = path.split(/[\\/]/).pop() || '来源文件未知';
    excerpt.textContent = wholeFile ? '绑定整个文件' : point ? '绑定文档位置，无文字摘录' :
      kind.endsWith('-region') ? '绑定所选区域' : quote ? `原引文：${previewText(quote)}` : '原引文未知';
    identity.textContent = [path ? `来源：${path}` : '来源文件未知', version, changed && `当前版本 ${target.slice(0, 8)}`].filter(Boolean).join(' · ');
    state = [advisory, modification, movement, resolution?.method === 'manual' && '已手动定位'].filter(Boolean).join(' · ');
    current.hidden = !textSelection;
    if (!textSelection) current.textContent = '';
    // Keep the recovery path available even for an exact projection when
    // the live buffer cannot verify it at disclosure time.
    needsGuidance = Boolean(state || version || !position || !quote);
    const guidance = [];
    if (textSelection) guidance.push('可在「文档对比 → 历史版本」核对；若找不到原版，请勿以现文代替。');
    if (!readOnly && !wholeFile) {
      if (lost) guidance.push('可在「未定位标签」中选择「重新定位」（可选）。');
      if (textSelection) guidance.push('要讨论现文，请重新选中文字，点「讨论」新建，不改变原讨论。');
    }
    help.hidden = !guidance.length;
    help.textContent = guidance.join('');
    updateCurrent();
  }
  function sync(collapsed) {
    preview.hidden = notice.hidden = collapsed;
    const expanded = source.open && !source.hidden;
    preview.setAttribute('aria-expanded', String(expanded));
    action.textContent = expanded ? '收起来源' : '查看来源';
    excerpt.hidden = expanded;
    updateCurrent();
  }
  function syncDraft() { draft.hidden = !editor.value; }
  return { preview, notice, render, sync, syncDraft };
}
