import { MergeView } from '@codemirror/merge';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { markdown } from '@codemirror/lang-markdown';
import { languageSupportForPath } from './code-language.mjs';
import { readerEditorTheme } from './text-view.mjs';
import { basicSetup } from 'codemirror';
import { StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { classHighlighter } from '@lezer/highlight';
import { diffTexSections } from './tex-section-diff.mjs';

const unchangedContext = {margin: 3, minSize: 5};

const texSource = StreamLanguage.define({
  name: 'tex-source',
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.eat('%')) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match(/\\(?:[a-zA-Z@]+\*?|.)/u)) return 'keyword';
    if (stream.match(/\$\$?|[{}\[\]&_^]/)) return 'punctuation';
    stream.eatWhile(/[^\s\\%${}\[\]&_^]/);
    // A trailing backslash has no following control symbol.
    if (stream.pos === stream.start) stream.next();
    return null;
  },
});

export function mountDocumentDiff({ parent, leftPath, leftText, rightPath, rightText, leftLabel = '基线（只读）', rightLabel = '候选版本（只读）', onNavigate = () => {}, focusChanges = false }) {
  const language = path => /\.(tex|sty|cls)$/i.test(path) ? texSource
    : /\.(md|markdown)$/i.test(path) ? markdown() : languageSupportForPath(path);
  const nonce = document.querySelector('meta[name="nozeli-style-nonce"]').content;
  const makeState = (path, doc, label) => ({
    doc,
    extensions: [basicSetup, readerEditorTheme(), syntaxHighlighting(classHighlighter), language(path), EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.lineWrapping, EditorView.contentAttributes.of({'aria-label':`${path} · ${label}`}), EditorView.cspNonce.of(nonce), ...(focusChanges ? [EditorState.phrases.of({'$ unchanged lines':'展开 $ 行未修改内容'})] : [])],
  });
  parent.replaceChildren();
  const merge = new MergeView({
    a: makeState(leftPath, leftText, leftLabel),
    b: makeState(rightPath, rightText, rightLabel),
    parent,
    highlightChanges: true,
    gutter: true,
    collapseUnchanged: false,
    diffConfig: /\.tex$/i.test(leftPath) && /\.tex$/i.test(rightPath)
      ? { override: diffTexSections } : { scanLimit: 5000 },
  });
  let index = -1;
  function selectChange(nextIndex) {
    index = nextIndex;
    const chunk = merge.chunks[index];
    if (!chunk) return;
    const reveal = chunk.fromA === chunk.toA ? merge.b : merge.a;
    for (const [view, from] of [[merge.a, chunk.fromA], [merge.b, chunk.fromB]]) {
      const position = Math.min(from, view.state.doc.length);
      view.dispatch({selection:{anchor:position}, effects:view === reveal ? EditorView.scrollIntoView(position,{y:'center'}) : []});
    }
    onNavigate(index, merge.chunks.length);
  }
  if (focusChanges && merge.chunks.length) {
    merge.reconfigure({collapseUnchanged: unchangedContext});
    selectChange(0);
  } else {
    onNavigate(index, merge.chunks.length);
  }
  return {
    merge,
    navigate(direction) {
      if(!merge.chunks.length)return;
      selectChange(index<0?(direction>0?0:merge.chunks.length-1):(index+direction+merge.chunks.length)%merge.chunks.length);
    },
    setCollapsed(collapsed) {
      merge.reconfigure({collapseUnchanged: collapsed ? unchangedContext : false});
      if (index >= 0) selectChange(index);
    },
    destroy() {
      merge.destroy();
      parent.replaceChildren();
    },
  };
}
