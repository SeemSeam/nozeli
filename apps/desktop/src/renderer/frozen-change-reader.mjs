// Frozen result viewing never opens a live project file or replaces its editor.
// Inject the existing MergeView mount so this lifecycle can also run without Electron.
// onExit belongs to a dedicated host surface: awaiting it must not clear this
// overlay. The host closes content through pane history and owns its disposal.
// Omit onExit for a local overlay that restores the retained reader in place.
import {setActionButton} from './ui-actions.mjs';
import {mountContextMenu} from './context-menu.mjs';

function createPdfSide({ document, label, mountPdf, isCurrent }) {
  const pane = document.createElement('section');
  pane.className = 'frozen-change-pdf-side';
  pane.setAttribute('aria-label', label);
  const header = document.createElement('header');
  const title = document.createElement('strong');
  title.textContent = label;
  const root = document.createElement('span');
  root.className = 'frozen-change-pdf-root';
  root.hidden = true;
  const navigation = document.createElement('div');
  navigation.className = 'frozen-change-pdf-navigation';
  navigation.hidden = true;
  const previous = document.createElement('button'), next = document.createElement('button');
  previous.type = next.type = 'button';
  setActionButton(previous, 'previous', { label: `${label}上一页` });
  setActionButton(next, 'next', { label: `${label}下一页` });
  const count = document.createElement('span');
  count.setAttribute('role', 'status');
  navigation.append(previous, count, next);
  header.append(title, root, navigation);

  const scroll = document.createElement('div');
  scroll.className = 'frozen-change-pdf-scroll';
  scroll.tabIndex = 0;
  scroll.setAttribute('aria-label', `${label} PDF`);
  const status = document.createElement('p');
  status.className = 'frozen-change-pdf-status';
  status.setAttribute('role', 'status');
  scroll.style.position = 'relative';
  scroll.append(status);
  pane.append(header, scroll);

  let active = null;
  function showStatus(message) {
    if (!isCurrent()) return;
    status.textContent = message;
    status.hidden = !message;
  }
  async function turn(direction) {
    if (!active || !isCurrent()) return;
    try { await active.pdf.go(active.pdf.current() + direction); }
    catch (error) { showStatus(`PDF 翻页失败：${error.message}`); }
  }
  previous.addEventListener('click', () => turn(-1));
  next.addEventListener('click', () => turn(1));

  function updatePage(page, total) {
    count.textContent = `${page} / ${total}`;
    previous.disabled = page <= 1;
    next.disabled = page >= total;
    navigation.hidden = false;
  }

  return {
    pane,
    get hasPdf() { return Boolean(active); },
    async prepare(side) {
      if (side.error) return { error: side.error };
      const stage = document.createElement('div');
      stage.className = 'frozen-change-pdf-stage';
      Object.assign(stage.style, { position: 'absolute', inset: '0 0 auto', visibility: 'hidden' });
      stage.inert = true;
      scroll.append(stage);
      const candidate = { stage, root: side.root, page: 1, total: 1 };
      try {
        candidate.pdf = await mountPdf({ parent: stage, bytes: side.pdf, page: 1,
          onPage(page, total) {
            candidate.page = page;
            candidate.total = total;
            if (active === candidate && isCurrent()) updatePage(page, total);
          },
          onSelection(selection) { if (active === candidate && selection?.error) showStatus(selection.error); },
        });
        return candidate;
      } catch (error) {
        stage.remove();
        return { error: `无法打开 PDF：${error.message}` };
      }
    },
    commit(candidate) {
      if (candidate.error) {
        showStatus(active ? `刷新失败，保留上次 PDF：${candidate.error}` : candidate.error);
        return;
      }
      this.destroy();
      active = candidate;
      root.textContent = root.title = candidate.root;
      root.hidden = false;
      Object.assign(candidate.stage.style, { position: '', inset: '', visibility: '' });
      candidate.stage.inert = false;
      showStatus('');
      updatePage(candidate.page, candidate.total);
    },
    destroy() { discardPdf(active); active = null; },
  };
}

function discardPdf(candidate) {
  candidate?.pdf?.destroy();
  candidate?.stage?.remove();
}

export function mountTexPdfComparison({ overlay, body, navigation, header, feedback, hasText = true, mountPdf,
  labels = ['输入版本', '候选版本'], loadComparison, isCurrent, isClosing = () => false }) {
  const document = overlay.ownerDocument;
  const ownsFeedback = !feedback;
  if (ownsFeedback) {
    feedback = document.createElement('div');
    feedback.className = 'frozen-change-feedback';
    overlay.insertBefore(feedback, body);
  }
  const controls = document.createElement('div');
  controls.className = 'frozen-change-pdf-controls';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '编译对比';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.hidden = true;
  const status = document.createElement('p');
  status.className = 'frozen-change-pdf-status';
  status.setAttribute('role', 'status');
  status.hidden = true;
  controls.append(button, toggle);
  header.prepend(controls);
  feedback.append(status);

  let pending = null, panel = null, sides = [], rendered = false;
  function showStatus(message) {
    status.textContent = message;
    status.hidden = !message;
  }
  function showPdf(show) {
    panel.hidden = !show;
    body.hidden = show;
    navigation.hidden = show || !hasText;
    toggle.textContent = show ? '源码 Diff' : 'PDF 对比';
  }
  toggle.addEventListener('click', () => showPdf(panel.hidden));
  function cancel() {
    if (!pending || pending.cancelled) return;
    // Cancel display only. The host's per-project build slot is held until it replies.
    pending.cancelled = true;
    button.disabled = true;
    button.textContent = rendered ? '刷新编译' : '编译对比';
    showStatus('已取消本次预览，等待后台编译结束。');
  }
  button.addEventListener('click', async () => {
    if (!isCurrent() || isClosing()) return;
    if (pending) { cancel(); return; }

    const request = pending = { cancelled: false };
    button.textContent = '取消 PDF 对比';
    showStatus('正在编译对比版本…');
    try {
      const result = await loadComparison();
      if (pending !== request || !isCurrent() || request.cancelled) return;
      if (!result.ok) {
        if (result.error?.code !== 'TEX_CANCELLED') showStatus(`无法编译对比版本：${result.error?.message || '请重试'}`);
        else showStatus('');
        return;
      }
      const inputs = [result.value.before, result.value.after];
      if (!panel && inputs.every(side => side.error)) {
        showStatus(inputs.map((side, index) => `${labels[index]}：${side.error}`).join('\n'));
        return;
      }
      if (!panel) {
        panel = document.createElement('div');
        panel.className = 'document-diff-body frozen-change-pdf';
        panel.hidden = true;
        sides = labels.map(label => createPdfSide({ document, label, mountPdf, isCurrent }));
        panel.append(...sides.map(side => side.pane));
        overlay.append(panel);
      }

      const stagingPanel = panel.hidden ? panel : null;
      if (stagingPanel) {
        Object.assign(stagingPanel.style, { position: 'absolute', inset: '0', visibility: 'hidden' });
        stagingPanel.inert = true;
        stagingPanel.hidden = false;
        toggle.disabled = true;
      }
      let candidates;
      try { candidates = await Promise.all(inputs.map((side, index) => sides[index].prepare(side))); }
      finally {
        if (stagingPanel) {
          stagingPanel.hidden = true;
          stagingPanel.inert = false;
          Object.assign(stagingPanel.style, { position: '', inset: '', visibility: '' });
          toggle.disabled = false;
        }
      }
      if (pending !== request || !isCurrent() || request.cancelled) { candidates.forEach(discardPdf); return; }
      if (!rendered && candidates.every(candidate => candidate.error)) {
        showStatus(candidates.map((side, index) => `${labels[index]}：${side.error}`).join('\n'));
        return;
      }
      if (sides.some((side, index) => side.hasPdf && candidates[index].error)) {
        candidates.forEach(discardPdf);
        const failures = candidates.flatMap((candidate, index) => candidate.error ? [`${labels[index]}：${candidate.error}`] : []);
        showStatus(`保留上次 PDF 对比。${failures.join('\n')}`);
        return;
      }
      candidates.forEach((candidate, index) => sides[index].commit(candidate));
      if (candidates.some(candidate => !candidate.error)) showPdf(true);
      rendered = true;
      toggle.hidden = false;
      showStatus('');
    } catch (error) {
      if (pending === request && isCurrent() && !request.cancelled) showStatus(`无法编译对比版本：${error.message}`);
    } finally {
      if (pending === request && isCurrent()) {
        pending = null;
        button.disabled = false;
        button.textContent = rendered ? '刷新编译' : '编译对比';
        if (request.cancelled) showStatus('已取消本次预览。');
      }
    }
  });

  return {
    cancel,
    destroy() {
      pending = null;
      panel?.remove(); panel = null;
      for (const side of sides) side.destroy();
      sides = [];
      controls.remove();
      if (ownsFeedback) feedback.remove();
      else status.remove();
      body.hidden = false;
      navigation.hidden = !hasText;
    },
  };
}

export function mountFrozenChangeReader({ parent, invoke, mountDiff, mountPdf, currentProjectId, onExit, chrome }) {
  const document = parent.ownerDocument;
  let overlay = null, diff = null, diffIdentity = null, pdfComparison = null, menu = null, retained = [], focus = null, generation = 0;

  function restore({ focus: restoreFocus = true } = {}) {
    generation += 1;
    menu?.destroy(); menu = null;
    pdfComparison?.destroy(); pdfComparison = null;
    diff?.destroy(); diff = null; diffIdentity = null;
    overlay?.remove(); overlay = null;
    for (const entry of retained) {
      entry.node.style.visibility = entry.visibility;
      entry.node.inert = entry.inert;
      if (entry.ariaHidden === null) entry.node.removeAttribute('aria-hidden');
      else entry.node.setAttribute('aria-hidden', entry.ariaHidden);
    }
    retained = [];
    if (restoreFocus && focus?.isConnected) focus.focus({ preventScroll: true });
    focus = null;
  }

  async function open({ projectId, changeSetId, fileId, workId, objectId, relPath }, loaded) {
    if (projectId !== currentProjectId()) return { ok: false, error: { message: '项目已切换，原变更未打开。' } };
    if (!overlay) {
      focus = document.activeElement;
      retained = Array.from(parent.children, node => ({ node, visibility: node.style.visibility, inert: node.inert, ariaHidden: node.getAttribute('aria-hidden') }));
      for (const { node } of retained) {
        node.style.visibility = 'hidden'; node.inert = true; node.setAttribute('aria-hidden', 'true');
      }
      overlay = document.createElement('section');
      overlay.className = 'document-diff frozen-change-reader';
      overlay.setAttribute('aria-label', '冻结变更 · 只读');
      overlay.style.inset = '0';
      parent.append(overlay);
    }
    const token = ++generation;
    pdfComparison?.destroy(); pdfComparison = null;
    menu?.destroy(); menu = null;
    diff?.destroy(); diff = null; diffIdentity = null;
    overlay.replaceChildren();
    const head = document.createElement('div'); head.className = 'document-diff-head';
    const left = document.createElement('header'), right = document.createElement('header');
    const back = document.createElement('button'); back.type = 'button';
    setActionButton(back, 'close-view', { label: onExit ? '关闭对比' : '返回阅读', text: '' });
    const exitStatus = document.createElement('p'); exitStatus.className = 'frozen-change-exit-status'; exitStatus.setAttribute('role', 'status'); exitStatus.hidden = true;
    back.addEventListener('click', async () => {
      if (!onExit) { restore(); return; }
      if (back.disabled) return;
      back.disabled = true;
      pdfComparison?.cancel();
      try {
        const result = await onExit();
        if (result === false || result?.ok === false) throw new Error(result?.error?.message || '宿主未能关闭对比');
      } catch (error) {
        if (token !== generation) return;
        exitStatus.textContent = '关闭对比失败：' + (error?.message || '请重试'); exitStatus.hidden = false;
      } finally {
        if (token === generation) back.disabled = false;
      }
    });
    const title = document.createElement('span'); title.className = 'document-diff-title'; title.textContent = '冻结变更';
    const previous = document.createElement('button'), next = document.createElement('button'), count = document.createElement('span');
    previous.type = next.type = 'button';setActionButton(previous,'diff-previous',{text:''});setActionButton(next,'diff-next',{text:''});
    previous.disabled = next.disabled = true; count.setAttribute('role', 'status');
    previous.addEventListener('click', () => diff?.navigate(-1));
    next.addEventListener('click', () => diff?.navigate(1));
    const navigation = document.createElement('div'); navigation.className = 'diff-navigation'; navigation.append(previous, count, next);
    navigation.hidden = true;
    const mode = document.createElement('span'); mode.className = 'frozen-change-mode'; mode.hidden = true;
    const feedback = document.createElement('div'); feedback.className = 'frozen-change-feedback';
    feedback.append(exitStatus);
    const more = document.createElement('button'); more.type = 'button';
    setActionButton(more, 'more', {label:'更多操作',text:''});
    more.setAttribute('aria-haspopup','menu');
    more.setAttribute('aria-expanded','false');
    let collapsed = true, hasChanges = false;
    more.addEventListener('click', () => {
      const items = chrome?.items(more) ?? [];
      if (title.title) items.push({notice:title.title});
      if (hasChanges && !body.hidden) items.unshift({
        id:'unchanged',label:collapsed?'展开全部上下文':'折叠未修改内容',run:()=>{
          collapsed = !collapsed;
          diff.setCollapsed(collapsed);
        },
      });
      if (!navigation.hidden && !previous.getClientRects().length) {
        items.unshift({id:'previous',label:'上一处差异',enabled:!previous.disabled,run:()=>diff?.navigate(-1)},
          {id:'next',label:'下一处差异',enabled:!next.disabled,run:()=>diff?.navigate(1)});
      }
      if(!navigation.hidden&&!count.getClientRects().length&&count.textContent)items.push({notice:count.textContent});
      for(const button of right.querySelectorAll('.frozen-change-pdf-controls button:not([hidden])')){
        if(!button.getClientRects().length)items.push({id:button.dataset.action||button.textContent,label:button.textContent,enabled:!button.disabled,run:()=>button.click()});
      }
      if (!mode.hidden) items.push({id:'mode',label:mode.textContent,enabled:false});
      if (!items.length) return;
      menu ??= mountContextMenu({id:'frozen-diff-menu',label:'对比操作',onError:message=>{
        exitStatus.textContent=message;exitStatus.hidden=false;
      },onClose:()=>more.setAttribute('aria-expanded','false')});
      menu.open(items,{anchor:more.getBoundingClientRect(),focus:more,run:id=>items.find(item=>item.id===id)?.run?.()});
      more.setAttribute('aria-expanded','true');
    });
    left.append(title, mode); right.append(navigation, more, back); head.append(left, right);
    chrome?.decorate(head,right);
    const body = document.createElement('div'); body.className = 'document-diff-body';
    const status = document.createElement('p'); status.setAttribute('role', 'status'); status.textContent = '正在读取冻结版本…';
    body.append(status); overlay.append(head, body, feedback); back.focus({ preventScroll: true });
    let result;
    const target = { projectId, changeSetId, fileId };
    const canChoose = onExit && changeSetId && fileId;
    try { result = loaded ?? (changeSetId && fileId
      ? await invoke(canChoose ? 'managed.changes.compare' : 'managed.changes.read', target)
      : await readFrozenReviewComparison(invoke,{projectId,workId,objectId,relPath})); }
    catch (error) { result = { ok: false, error: { message: error.message } }; }
    if (token !== generation || projectId !== currentProjectId()) return { ok: false, stale: true };
    if (!result.ok) { status.textContent = '暂时无法读取冻结版本，原文件未被替代。可以关闭对比后重试。';const details=document.createElement('details'),summary=document.createElement('summary'),diagnostic=document.createElement('pre');summary.textContent='读取失败详情';diagnostic.textContent=result.error?.message||'读取失败';details.append(summary,diagnostic);body.append(details);return result; }
    const value = result.value;
    const presentation = frozenChangePresentation(value);
    const shortPath = path => path.split('/').pop() || path;
    title.textContent = presentation.leftPath === presentation.rightPath ? shortPath(presentation.rightPath) : shortPath(presentation.leftPath) + ' → ' + shortPath(presentation.rightPath);
    title.title = presentation.leftPath === presentation.rightPath ? presentation.rightPath : presentation.leftPath + ' → ' + presentation.rightPath;
    if(value.baseline){
      const candidate = `候选稿 V${value.binding.revision} · ${value.binding.candidateCommit.slice(0,7)}`;
      title.title += ` · ${value.baseline.label} → ${candidate}`;
      const select = document.createElement('select');
      select.className = 'frozen-diff-baseline';
      select.setAttribute('aria-label', '左侧对比版本');
      for(const {id,label} of value.choices){
        const option = document.createElement('option');
        option.value = id;
        option.textContent = label;
        select.append(option);
      }
      select.value = value.baseline.id;
      select.title = `左侧 ${value.baseline.label}，右侧 ${candidate}`;
      select.disabled = value.choices.length < 2;
      left.append(select);
      select.addEventListener('change', async () => {
        select.disabled = true;
        exitStatus.hidden = true;
        try {
          const next = await invoke('managed.changes.compare', {...target,baseline:select.value});
          if(token !== generation || projectId !== currentProjectId() || back.disabled)return;
          if(!next.ok)throw Error(next.error?.message || '无法读取所选版本');
          await open(target, next);
          overlay?.querySelector('.frozen-diff-baseline')?.focus({preventScroll:true});
        } catch(error) {
          if(token !== generation || projectId !== currentProjectId())return;
          select.value = value.baseline.id;
          exitStatus.textContent = error.message;
          exitStatus.hidden = false;
        } finally { select.disabled = false; }
      });
    }
    if (presentation.modeChange) { mode.textContent = '模式 ' + presentation.modeChange; mode.hidden = false; }
    if (mountPdf && changeSetId && fileId && [presentation.leftPath, presentation.rightPath].some(path => /\.tex$/i.test(path))) {
      pdfComparison = mountTexPdfComparison({ overlay, body, navigation, header: right, feedback, hasText:presentation.text, mountPdf,
        labels: value.baseline ? [value.baseline.label, `候选稿 V${value.binding.revision}`] : undefined,
        loadComparison: () => invoke('tex.frozenCompare', value.baseline ? {...target,baseline:value.baseline.id} : target),
        isCurrent: () => token === generation && projectId === currentProjectId(), isClosing: () => back.disabled,
      });
    }
    if (!presentation.text) { status.textContent = presentation.reason; return result; }
    navigation.hidden = false;
    diff = mountDiff({ parent: body, leftPath: presentation.leftPath, rightPath: presentation.rightPath,
      leftText: presentation.before, rightText: presentation.after, focusChanges: true,
      onNavigate(index, total) {
        hasChanges = total > 0;
        count.textContent = total ? index < 0 ? `${total} 处差异` : `${index + 1}/${total} 处差异` : '内容相同';
        previous.disabled = next.disabled = !total;
      },
    });
    const { leftPath, rightPath } = presentation;
    const version = (side, kind) => changeSetId && fileId
      ? { kind, changeSetId: side==='before' ? value.baseline?.changeSetId || changeSetId : changeSetId, fileId: side==='before' ? value.baseline?.fileId || fileId : fileId, oid: value[side]?.oid ?? null }
      : { kind, workId, objectId };
    diffIdentity = { diff, leftPath, rightPath, leftVersion: version('before', 'baseline'), rightVersion: version('after', 'candidate') };
    return result;
  }
  return { open, restore, get active() { return overlay !== null; }, get diffSelection() { return diffIdentity; } };
}

export function frozenChangePresentation(value) {
  const rightPath = value.file?.path || value.file?.oldPath || '冻结文件';
  const leftPath = value.file?.oldPath || rightPath;
  const path = leftPath === rightPath ? rightPath : leftPath + ' → ' + rightPath;
  const beforeMode = value.before?.mode ?? value.file?.before?.mode ?? null;
  const afterMode = value.after?.mode ?? value.file?.after?.mode ?? null;
  const modeChange = beforeMode !== afterMode ? `${beforeMode ?? '不存在'} → ${afterMode ?? '不存在'}` : null;
  const identity = {path,leftPath,rightPath,beforeMode,afterMode,modeChange};
  const reasons = {
    binary: '二进制文件，不能显示文本差异。',
    'special-file': '符号链接或 Git 子模块等特殊文件，不能显示文本差异。',
    'non-utf8': '文件不是 UTF-8 文本，不能显示文本差异。',
    'byte-budget': '冻结文件超过文本大小限制，未截断或加载正文。',
    'line-budget': '冻结文件超过文本行数限制，未截断或加载正文。',
  };
  reasons['baseline-unavailable']='输入基线未冻结，无法显示差异。';
  reasons.size='冻结文件超过文本大小限制，未截断或加载正文。';
  reasons.unavailable='冻结正文缺失，无法显示差异。';
  if (value.availability !== 'available') return { ...identity, text: false, reason: (reasons[value.reason] || value.reason || '冻结版本不可用。') + ' 不会读取当前文件代替。' };
  if (![value.before, value.after].every(side => side === null || typeof side?.text === 'string')) {
    return { ...identity, text: false, reason: '冻结文本不完整，无法显示差异。不会读取当前文件代替。' };
  }
  return { ...identity, text: true, before: value.before === null ? '' : value.before.text, after: value.after === null ? '' : value.after.text };
}

// Legacy publications still use the established review document version adapter.
// Neither side is the editable human draft or a same-path project document.
export async function readFrozenReviewComparison(invoke,{projectId,workId,objectId,relPath}){
 if(!workId||!objectId||!relPath)return {ok:false,error:{message:'冻结报告文件身份不完整；未读取项目文件。'}};
 const review=await invoke('managed.review.read',{projectId,workId,objectId});if(!review.ok)return review;
 const file=review.value.files?.find(entry=>entry.relPath===relPath);
 if(!file||review.value.workId!==workId||review.value.objectId!==objectId)return {ok:false,error:{message:'冻结报告文件身份不匹配；未读取项目文件。'}};
 const value={file:{path:relPath,oldPath:file.oldPath||undefined},availability:'unsupported',before:null,after:null};
 if(file.baselineUnavailable)return {ok:true,value:{...value,reason:'baseline-unavailable'}};
 const payload={projectId,relPath,documentSource:{type:'review',workId,objectId}};
 const sides=[];
 for(const kind of ['baseline','candidate']){
  const digest=file[kind+'Digest'];
  if(digest===null){sides.push(null);continue;}
  if(typeof digest!=='string')return {ok:true,value:{...value,reason:kind+'-identity-unavailable'}};
  const result=await invoke('document.version',{...payload,version:{kind}});if(!result.ok)return result;
  const side=result.value;
  if(side.digest!==digest)return {ok:false,error:{message:'冻结版本摘要不匹配；未显示替代文本。'}};
  if(side.kind!=='text'||typeof side.text!=='string')return {ok:true,value:{...value,reason:side.unavailable||side.unsupportedReason||(side.kind==='unsupported'?'unavailable':'binary')}};
  sides.push({text:side.text});
 }
 return {ok:true,value:{...value,availability:'available',before:sides[0],after:sides[1]}};
}
