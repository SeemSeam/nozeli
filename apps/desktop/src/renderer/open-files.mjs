import {setActionButton} from './ui-actions.mjs';
import {createFileIcon} from './file-icons.mjs';
import {mountContextMenu} from './context-menu.mjs';
import {uiIcon} from './ui-icons.mjs';
import {setUiHint} from './ui-tooltip.mjs';

// Both the workspace and the path-only list use the same disclosure, row and
// keyboard behavior. Only their drivers know about layout or save transactions.
export function createOpenSection(id, listClass) {
  const section=document.createElement('details'), summary=document.createElement('summary');
  const count=document.createElement('span'), entries=document.createElement('div');
  section.id=id;section.className='navigator-open';section.open=true;section.hidden=true;
  summary.className='navigator-heading';count.className='navigator-count';
  summary.append(uiIcon('chevron-right'),'已打开 ',count);
  entries.className=listClass;section.append(summary,entries);
  function replace(fragment) {
    entries.replaceChildren(fragment);
    const size=entries.childElementCount;
    section.hidden=!size;count.textContent=String(size);
  }
  return {section,entries,replace};
}

export function createOpenRow({path,name,detail,dirty,readOnly,hidden,origin,terminal}) {
  const row=document.createElement('div'), button=document.createElement('button'), close=document.createElement('button');
  row.className='open-file-item';button.type=close.type='button';
  button.className='open-file-select';close.className='open-file-close';
  const caption=document.createElement('span'), label=document.createElement('span');
  caption.className='open-file-caption';label.className='open-file-name';label.textContent=name;
  const meta=document.createElement('small'), availability=document.createElement('span');
  meta.className='open-file-detail';availability.className='open-file-availability';
  meta.append(availability,[readOnly&&'只读',hidden&&'已隐藏',detail].filter(Boolean).join(' · '));
  caption.append(label,meta);button.append(createFileIcon(path),caption);
  if(dirty){
    const mark=document.createElement('span');mark.className='open-file-dirty';mark.setAttribute('aria-hidden','true');
    button.append(mark);
  }
  const identity=[path||name,origin,readOnly&&'只读'].filter(Boolean).join(' · ');
  const description=[identity,dirty&&'未保存',hidden&&'已隐藏'].filter(Boolean).join(' · ');
  button.setAttribute('aria-label',description);setUiHint(button,description);
  setActionButton(close,'close-view',{label:terminal?'关闭终端并结束 Shell':'关闭 '+identity,text:''});
  row.append(button,close);
  return {row,button,close};
}

export function setOpenAvailability(button, status) {
  const note=button.querySelector('.open-file-availability');
  const text=status==='missing'?'原路径不存在':status==='unavailable'?'暂不可用':'';
  if(text===note.textContent)return;
  note.textContent=text;
  if(text)button.dataset.missing=status==='missing'?'true':'unavailable';
  else delete button.dataset.missing;
  const hint=[button.getAttribute('aria-label'),text].filter(Boolean).join(' · ');
  setUiHint(button,hint);
  if(text)button.setAttribute('aria-description',text);else button.removeAttribute('aria-description');
}

export function bindOpenMenu(entries, show) {
  function menu(event) {
    const row=event.target.closest('.open-file-item');if(!row)return;
    event.preventDefault();event.stopPropagation();
    const button=row.querySelector('.open-file-select'),focus=event.target.closest('button')||button;
    const position=event.type==='keydown'?{anchor:row.getBoundingClientRect()}:{x:event.clientX,y:event.clientY};
    show(button,{...position,focus});
  }
  entries.addEventListener('contextmenu',menu);
  entries.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing)return;
    if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10'))return menu(event);
    if(event.shiftKey||event.ctrlKey||event.metaKey||event.altKey)return;
    const row=event.target.closest('.open-file-item');if(!row)return;
    let next;
    switch(event.key){
      case 'ArrowDown':next=row.nextElementSibling;break;
      case 'ArrowUp':next=row.previousElementSibling;break;
      case 'Home':next=entries.firstElementChild;break;
      case 'End':next=entries.lastElementChild;break;
      default:return;
    }
    event.preventDefault();event.stopPropagation();next?.querySelector('.open-file-select').focus();
  });
}

// Presentation only: all mutations go through the app's serialized save/close path.
export function mountOpenFiles({state,open,close,reorder,batch,persist,projectId=()=>null,manage=()=>{},toast=()=>{}}){
 const {section:list,entries,replace}=createOpenSection('open-files','open-file-entries');
 (document.getElementById('file-tree-heading')||document.getElementById('file-tree')).before(list);
 const popup=mountContextMenu({id:'file-tab-menu',label:'已打开文件',onError:toast});
 let dragging=null,signature='';
 list.addEventListener('toggle',()=>{if(state().collapsed!==!list.open){state().collapsed=!list.open;persist();}});
 bindOpenMenu(entries,(button,position)=>{
  const path=button.parentElement.dataset.path,identity=projectId(),paths=state().paths;
  popup.open([
   {id:'locate',label:'在文件树中定位'},{id:'openExternal',label:'使用系统默认应用打开'},
   {separator:true},{id:'relativePath',label:'复制相对路径'},{id:'absolutePath',label:'复制完整路径'},
   {separator:true},{id:'one',label:'关闭'},{id:'others',label:'关闭其他',enabled:paths.length>1},
   {id:'right',label:'关闭下方',enabled:path!==paths.at(-1)},{id:'all',label:'关闭全部'}
  ],{...position,run:action=>{
   if(identity!==projectId()||!state().paths.includes(path))return;
   if(action==='one')return close(path);
   if(['others','right','all'].includes(action))return batch(action,path);
   return manage(action,path);
  }});
 });
 function render(){
  const s=state(),key=JSON.stringify([projectId(),s.paths,s.active,s.dirty,s.collapsed,s.paths.map(p=>s.availability?.get(p)?.status)]);
  if(key===signature)return;
  signature=key;list.open=!s.collapsed;
  const fragment=document.createDocumentFragment();
  for(const path of s.paths){
   const parts=path.split('/'),name=parts.pop(),active=path===s.active;
   const {row,button,close:x}=createOpenRow({path,name,detail:parts.join('/'),dirty:active&&s.dirty});
   row.dataset.path=path;row.dataset.active=String(active);row.draggable=true;
   row.dataset.availability=s.availability?.get(path)?.status||'unknown';
   setOpenAvailability(button,row.dataset.availability);
   button.setAttribute('aria-current',String(active));button.onclick=()=>open(path);x.onclick=()=>close(path);
   row.onauxclick=e=>{if(e.button===1){e.preventDefault();close(path);}};
   row.ondragstart=e=>{dragging=path;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',path);};
   row.ondragover=e=>{if(dragging)e.preventDefault();};
   row.ondrop=e=>{e.preventDefault();if(dragging&&dragging!==path)reorder(dragging,path);dragging=null;};
   row.ondragend=()=>dragging=null;fragment.append(row);
  }
  replace(fragment);
  if(!s.paths.length)popup.close();
  if(list.open)entries.querySelector('[data-active=true]')?.scrollIntoView({block:'nearest'});
 }
 return {render};
}
