import {uiIcon} from './ui-icons.mjs';
import {setActionButton} from './ui-actions.mjs';
import './document-header.css';
import './panel-menu.css';
import {mountPopupMenu} from './popup-menu.mjs';
import {decorateFileTitle} from './file-icons.mjs';
import {panelButton, observePanelWidth} from './panel-menu.mjs';

export function mountDocumentHeader() {
  const reader = document.getElementById('reader');
  const header = reader.querySelector('.desk-header');
  const title = document.getElementById('subject-title');
  const path = document.getElementById('file-path');
  const bar = document.getElementById('reader-bar');
  const documents = document.getElementById('documents');
  const close = document.getElementById('close-subject');
  const status = document.getElementById('save-status');
  const mode = document.getElementById('text-mode-toggle');
  const tools = header.querySelector('.desk-tools');
  const nativeDocument = document.documentElement.dataset.workspaceKind === 'document';
  if(nativeDocument){
    bar.classList.add('workspace-pane-header','document-content-header');
    path.classList.add('workspace-pane-title');
    tools.insertBefore(panelButton('document-more'),close);
    for(const id of ['open-beside','toggle-focus','word-zoom','word-region'])document.getElementById(id)?.classList.add('document-menu-only');
    for(const id of ['pdf-outline-toggle','pdf-search-toggle','pdf-region','image-out','image-in','image-actual','image-pan','image-size','image-zoom-value'])document.getElementById(id)?.classList.add('document-menu-only');
    document.getElementById('pdf-fit').classList.add('panel-overflow-first');
    document.getElementById('pdf-toolbar').classList.add('panel-overflow-third');
    document.getElementById('markdown-preview-toggle').classList.add('panel-overflow-second');
    bar.dataset.sourceView=window.__workspaceScope.viewId;
    const updateDrag=()=>bar.classList.toggle('nozeli-draggable',window.__workspaceScope.windowId!=='main'&&window.nozeli.platform!=='darwin');
    window.nozeli.subscribe('workspace.control',()=>queueMicrotask(updateDrag));updateDrag();
  }
  const secondaryRow = document.getElementById('secondary-pane').querySelector('.reader-bar');
  secondaryRow.insertBefore(document.getElementById('secondary-tools'),document.getElementById('secondary-close'));
  secondaryRow.append(panelButton('secondary-more'));
  for(const id of ['code-jump','pdf-outline-toggle','pdf-prev','pdf-next','pdf-search-toggle','word-zoom-out','word-zoom-in','secondary-prev','secondary-next'])document.getElementById(id)?.classList.add('panel-overflow-first');
  for(const id of ['pdf-zoom-out','pdf-zoom-in','word-zoom-reset','secondary-zoom-out','secondary-zoom-in'])document.getElementById(id)?.classList.add('panel-overflow-second');
  document.getElementById('open-beside').classList.add('panel-overflow-first');
  observePanelWidth(header); observePanelWidth(bar); observePanelWidth(secondaryRow);
  const pdfTools = document.getElementById('pdf-toolbar');
  const imageTools=document.getElementById('image-toolbar');
  const fontControl=document.createElement('span');fontControl.id='font-control';
  const fontButton=document.createElement('button');fontButton.type='button';fontButton.id='font-settings';fontButton.title='字号与阅读行宽';
  fontButton.append(document.getElementById('font-size-label'),uiIcon('chevron-down'));fontControl.append(fontButton);
  if(nativeDocument)fontControl.classList.add('document-menu-only');
  tools.insertBefore(fontControl,document.getElementById('font-smaller'));
  const fontMenu=document.createElement('div');fontMenu.id='font-menu';fontMenu.className='surface-menu';
  const fontCaption=document.createElement('span');fontCaption.className='menu-caption';fontCaption.textContent='正文大小';
  const smaller=document.getElementById('font-smaller'),larger=document.getElementById('font-larger');
  fontMenu.append(fontCaption,smaller,larger);
  smaller.textContent='缩小字号';larger.textContent='增大字号';
  for(const size of [12,14,16,18]){const button=document.createElement('button');button.type='button';button.dataset.readerFont=String(size);button.textContent=size+'px';fontMenu.append(button);}
  const reset=document.createElement('button');reset.type='button';reset.id='font-reset';reset.textContent='恢复默认字号';fontMenu.append(reset);
  const widthCaption=document.createElement('span');widthCaption.className='menu-caption';widthCaption.textContent='Markdown 阅读行宽';fontMenu.append(widthCaption);
  for(const [value,label]of [[72,'舒适行宽'],[100,'较宽正文']]){const button=document.createElement('button');button.type='button';button.dataset.readingWidth=String(value);button.textContent=label;fontMenu.append(button);}
  document.body.append(fontMenu);mountPopupMenu(fontButton,fontMenu);
  const metadata = document.createElement('div');
  metadata.className = 'document-meta';
  // The status is the last item before the fixed window actions, even when
  // editing adds a mode switch or a format toolbar mounts asynchronously.
  if (nativeDocument) metadata.append(mode, status);
  else metadata.append(status, mode);
  // Shared command handlers and state stay available to the document menu.
  // A permanently hidden owner keeps these infrequent controls off the header.
  const viewCommands = document.createElement('div');
  viewCommands.id = 'document-view-commands'; viewCommands.hidden = true;
  if(nativeDocument)bar.append(document.getElementById('markdown-preview-toggle'));
  else viewCommands.append(document.getElementById('markdown-preview-toggle'));
  viewCommands.append(document.getElementById('markdown-sync'));
  document.body.append(viewCommands);
  const definitions = [
    ['open-beside', 'layout', '在旁边打开文件'],
    ['toggle-focus', 'maximize-content', null],
    ['close-subject', 'close-view', '关闭当前内容'],
  ];
  for (const [id, action, label] of definitions) {
    const button = document.getElementById(id);
    // Focus-mode naming stays owned by workspace.mjs runtime state.
    setActionButton(button, action, label ? { label, text: '' } : { text: '' });
  }
  reader.classList.add('document-header-unified');
  function render() {
    const dual = documents.classList.contains('dual');
    reader.classList.toggle('document-dual', dual);
    const parent = nativeDocument || dual ? bar : header;
    if(tools.parentElement!==parent)parent.append(tools);
    const texTools=document.getElementById('tex-toolbar');
    if(texTools){
      if(!texTools.dataset.panelObserved){texTools.dataset.panelObserved='true';observer.observe(texTools,{attributes:true,attributeFilter:['hidden']});}
      if(nativeDocument){
        if(texTools.parentElement!==bar)bar.insertBefore(texTools,tools);
        const feedback = document.getElementById('tex-status');
        if(feedback.parentElement===texTools)bar.after(feedback);
      }else if(document.documentElement.dataset.workspaceRole==='surface'){
        if(texTools.parentElement!==document.getElementById('primary-pane'))document.getElementById('reader-scroll').before(texTools);
      }else if(!texTools.hidden&&texTools.parentElement!==parent)parent.insertBefore(texTools,tools);
      else if(texTools.hidden&&texTools.parentElement!==document.getElementById('primary-pane'))document.getElementById('reader-scroll').before(texTools);
    }
    const pdf = !pdfTools.hidden;
    // Image navigation is a visible content toolbar, not part of hidden native pane chrome.
    if(nativeDocument){
      if(imageTools&&imageTools.parentElement!==bar)bar.insertBefore(imageTools,tools);
      if(pdfTools.parentElement!==bar)bar.insertBefore(pdfTools,tools);
    }else if (document.documentElement.dataset.workspaceRole==='surface') {
      if(imageTools&&imageTools.parentElement!==document.getElementById('primary-pane'))document.getElementById('reader-scroll').before(imageTools);
      const scroll=document.getElementById('reader-scroll');
      if(pdfTools.parentElement!==scroll.parentElement)scroll.before(pdfTools);
    } else {
      const pdfParent = pdf ? parent : document.getElementById('primary-pane');
      if (pdfTools.parentElement !== pdfParent) {
        if (pdf && !dual) header.insertBefore(pdfTools, tools);
        else if (pdf) bar.append(pdfTools);
        else pdfParent.insertBefore(pdfTools, document.getElementById('pdf-search'));
      }
    }
    if (nativeDocument) {
      // app creates this action next to the hidden legacy title on a mirror.
      const owner = header.querySelector('#document-owner-focus');
      if (owner) bar.insertBefore(owner, tools);
      if (metadata.nextElementSibling !== tools) bar.insertBefore(metadata, tools);
    } else {
      if (metadata.parentElement !== parent) {
        if (dual) bar.append(metadata);
        else header.insertBefore(metadata, tools);
      }
      if (parent.lastElementChild !== tools) parent.append(tools);
    }
    metadata.hidden = close.hidden;
    const markdown=/\.(md|markdown)$/i.test(path.textContent);
    for(const node of fontMenu.querySelectorAll('[data-reading-width]'))node.hidden=!markdown;
    widthCaption.hidden=!markdown;
    const fullPath = path.textContent;
    decorateFileTitle(title,fullPath,!close.hidden);
    decorateFileTitle(path,fullPath,!close.hidden);
    const secondary=document.getElementById('secondary-path');
    decorateFileTitle(secondary,secondary.dataset.iconPath||secondary.textContent.split(' · ')[0],dual);
    // A generated TeX preview reuses the comparison label, not its snapshot hint.
    if (dual && secondaryRow.querySelector('.compare-switch')?.hidden && secondary.title !== secondary.textContent) {
      secondary.title = secondary.textContent;
    }
    const caption = nativeDocument && title.textContent.startsWith(fullPath) ? title.textContent : fullPath;
    if (title.title !== caption) title.title = caption;
    if (path.title !== caption) path.title = caption;
    const label = status.textContent;
    if (status.title !== label) status.title = label;
    if (status.getAttribute('aria-label') !== label) status.setAttribute('aria-label', label);
    status.classList.toggle('quiet-saved',status.dataset.state==='saved');
    mode.setAttribute('aria-label', mode.dataset.action === 'edit' ? '切换到编辑模式' : '切换到阅读模式');
  }
  const observer = new MutationObserver(render);
  observer.observe(documents, { attributes: true, attributeFilter: ['class'] });
  observer.observe(document.getElementById('primary-pane'),{childList:true});
  observer.observe(close, { attributes: true, attributeFilter: ['hidden'] });
  observer.observe(pdfTools, { attributes: true, attributeFilter: ['hidden'] });
  if(imageTools)observer.observe(imageTools,{attributes:true,attributeFilter:['hidden']});
  observer.observe(status,{attributes:true,attributeFilter:['data-state']});
  for (const node of [title, path, status, mode]) observer.observe(node, { childList: true, characterData: true, subtree: true });
  observer.observe(document.getElementById('secondary-path'),{childList:true,characterData:true,subtree:true,attributes:true,attributeFilter:['data-icon-path']});
  const resize = new ResizeObserver(() => {
    const width = header.getBoundingClientRect().width;
    header.classList.toggle('document-header-compact', width < 560);
    header.classList.toggle('document-header-narrow', width < 320);
  });
  resize.observe(header);
  render();
}
