import {treeMenuItems} from '../main/file-tree-menu.mjs';
import {mountContextMenu} from './context-menu.mjs';
import {panelButton,panelMenuPosition} from './panel-menu.mjs';
export function mountFileTreeActions({ invoke, projectId, perform, open, openAt, targets=()=>[], quickOpen, selection=()=>[], openExternal, label, collapse, refresh, toast, visibility, changeVisibility,dropFiles=files=>window.nozeli.fileDrop(files) }) {
  const tree = document.getElementById('file-tree');
  tree.tabIndex = 0;
  let buffer = null, busy = false, menuVersion = 0;
  const more=panelButton('file-tree-more','项目文件更多操作，也可在文件树右键');
  const filter=document.getElementById('file-filter');
  const row=document.createElement('div');row.className='file-navigation';filter.before(row);row.append(filter,more);
  let contextRow;
  const popup=mountContextMenu({id:'file-tree-menu',label:'文件操作',onError:toast,onClose:()=>{
    more.setAttribute('aria-expanded','false');
    contextRow?.classList.remove('tree-context-target');contextRow=null;
  }});
  more.setAttribute('aria-controls','file-tree-menu');
  const dialog = document.createElement('dialog'); dialog.id = 'file-tree-dialog';
  const form = document.createElement('form');
  const title = document.createElement('h2'); title.id = 'file-tree-dialog-title'; dialog.setAttribute('aria-labelledby',title.id);
  const description = document.createElement('p');
  description.id='file-tree-dialog-description';dialog.setAttribute('aria-describedby',description.id);
  const input = document.createElement('input'); input.id='file-tree-name';input.required=true; input.setAttribute('aria-label','名称');
  const writeLabel=document.createElement('label');writeLabel.hidden=true;
  const ownerWrite=document.createElement('input');ownerWrite.type='checkbox';ownerWrite.id='file-tree-owner-write';
  writeLabel.append(ownerWrite,' 允许文件所有者写入');
  const buttons = document.createElement('div');
  const cancel = document.createElement('button'); cancel.type='button';cancel.textContent='取消';
  const accept = document.createElement('button'); accept.type='submit';accept.textContent='确定';
  cancel.className=accept.className='ui-action';
  buttons.append(cancel,accept);form.append(title,description,input,writeLabel,buttons);dialog.append(form);document.body.append(dialog);
  const ask = (label, value, deletion=false, permissions=null) => new Promise(resolve=>{
    title.textContent=label;description.textContent=permissions ? `“${value}” · 只更改所有者的写入权限。` : deletion ? `将“${value}”移至系统回收站。文件夹包含的所有文件也会移入；标签恢复资料会保留。` : '同名文件不会被覆盖。';
    input.hidden=input.disabled=deletion||!!permissions;input.value=value;accept.textContent=permissions?'应用':deletion?'移至回收站':'确定';
    accept.dataset.uiAction=deletion?'danger':'primary';
    writeLabel.hidden=!permissions;ownerWrite.checked=!!permissions?.ownerWritable;
    const finish=value=>{form.onsubmit=null;cancel.onclick=null;dialog.oncancel=null;dialog.close();resolve(value);};
    form.onsubmit=e=>{e.preventDefault();finish(permissions?ownerWrite.checked:deletion?true:input.value);};cancel.onclick=()=>finish(null);dialog.oncancel=e=>{e.preventDefault();finish(null);};
    dialog.showModal();if(permissions)ownerWrite.focus();else if(deletion)cancel.focus();else {input.focus();input.select();}
  });
  const confirmBatch = (label,paths,destination='') => new Promise(resolve=>{
    const effect=destination?'不会覆盖同名文件；逐项执行，发生错误立即停止，已完成项不会回滚。':'只更改项目文件栏中的显示状态，不移动或删除实际文件。';
    title.textContent=label;description.textContent=`${paths.join('、')} → ${destination||'当前项目'}。${effect}`;writeLabel.hidden=true;input.hidden=true;input.disabled=true;accept.textContent='确认执行';
    accept.dataset.uiAction='primary';
    const finish=value=>{form.onsubmit=null;cancel.onclick=null;dialog.oncancel=null;dialog.close();resolve(value);};form.onsubmit=e=>{e.preventDefault();finish(true);};cancel.onclick=()=>finish(false);dialog.oncancel=e=>{e.preventDefault();finish(false);};dialog.showModal();cancel.focus();
  });
  function topLevel(paths){
    const chosen=new Set(paths);
    return [...chosen].filter(path=>{
      for(let i=path.indexOf('/');i!==-1;i=path.indexOf('/',i+1))if(chosen.has(path.slice(0,i)))return false;
      return !!path;
    });
  }
  function captureSelection(ctx){
    if(!ctx.relPath)return;
    const chosen=selection();
    if(chosen.length>1&&chosen.includes(ctx.relPath)){
      ctx.selectionCount=chosen.length;
      ctx.paths=topLevel(chosen);
    }
  }
  const sources=ctx=>ctx.paths||[ctx.relPath];
  const parent = rel => rel.split('/').slice(0,-1).join('/');
  const target = node => ({
    projectId:projectId(), relPath:node?.dataset.path || '', directory:!node || node.classList.contains('dir'),
    hidden:node?.dataset.hiddenRoot==='true', expanded:node?.getAttribute('aria-expanded')==='true',
  });
  const paint = () => {
    more.disabled=!projectId();
    const cuts=buffer?.projectId===projectId()&&buffer?.action==='cut'?buffer.sources:null;
    for(const node of tree.querySelectorAll('button[data-path]')){
      const path=node.dataset.path;
      node.classList.toggle('tree-cut',!!cuts?.some(source=>path===source||path.startsWith(source+'/')));
    }
  };
  const readClipboard = async ctx => {
    const original=buffer;
    const result=await invoke('tree.clipboard.read',{projectId:ctx.projectId});
    if(!result.ok)throw Error(result.error.message);
    const clip=result.value;
    if(ctx.projectId!==projectId()||buffer!==original)return null;
    if(buffer&&(clip.kind!=='internal'||clip.generation!==buffer.generation)){buffer=null;paint();}
    return clip.kind==='external'?clip:clip.kind==='internal'?buffer:null;
  };
  async function execute(action, ctx, dropped=null) {
    if(!action || busy || !ctx.projectId || ctx.projectId!==projectId()) return;
    if(action==='trash'&&window.nozeli.platform==='win32')return;
    if(action==='rename'||action==='trash'){
      const chosen=selection();
      if(!ctx.relPath||ctx.paths||(chosen.length>1&&chosen.includes(ctx.relPath)))return;
    }
    if(action==='searchOptions'){filter.dispatchEvent(new Event('nozeli-search-options'));return;}
    const source=ctx.relPath, destination=ctx.directory?source:parent(source);
    busy=true;
    try {
      if(action==='copy'||action==='cut'){
        if(!source)return;
        const paths=sources(ctx),marked=await invoke('tree.clipboard.mark',{projectId:ctx.projectId,paths,action});
        if(!marked.ok)throw Error(marked.error.message);
        if(ctx.projectId!==projectId())return;
        buffer={projectId:ctx.projectId,sources:paths,action,generation:marked.value.generation};paint();return;
      }
      if(action==='open'){if(ctx.directory) tree.querySelector(`[data-path="${CSS.escape(source)}"]`)?.click();else await open(source);return;}
      if(action==='quickOpen'){quickOpen();return;}
      if(['right','bottom','window'].includes(action)||action.startsWith('group:')){if(!ctx.directory)await openAt(source,action);return;}
      if(action==='openExternal'){const r=await openExternal(ctx);if(!r.ok)throw Error(r.error.message);return;}
      if(action==='refresh'){await refresh();paint();return;}
      if(['hide','unhide','toggleHidden'].includes(action)){
        const paths=action==='toggleHidden'?[]:sources(ctx);
        if(ctx.paths&&paths.length&&!await confirmBatch(action==='hide'?'批量隐藏':'批量恢复',paths))return;
        if(ctx.projectId!==projectId())return;
        await changeVisibility(action,{...ctx,paths});paint();return;
      }
      if(action==='collapse'){await collapse(source);return;}
      if(action==='label'){await label(ctx);return;}
      if(action==='permissions'){
        const payload={projectId:ctx.projectId,relPath:source};
        const read=await invoke('tree.permissions',payload);if(!read.ok)throw Error(read.error.message);
        if(ctx.projectId!==projectId())return;
        const ownerWritable=await ask('文件权限',source,false,read.value);
        if(ownerWritable===null||ownerWritable===read.value.ownerWritable)return;
        if(ctx.projectId!==projectId())throw Error('项目已切换，请重新选择操作。');
        const updated=await invoke('tree.permissions',{...payload,ownerWritable,expectedVersion:read.value.version});
        if(!updated.ok)throw Error(updated.error.message);
        if(ctx.projectId!==projectId())return;
        if(updated.value.ownerWritable!==ownerWritable)throw Error('所有者写入权限未按预期更新，请重新检查。');
        toast('文件权限已更新。');return;
      }
      if(['relativePath','absolutePath','reveal'].includes(action)){
        const r=await invoke('tree.path',{projectId:ctx.projectId,relPath:source,action});if(!r.ok)throw Error(r.error.message);
        if(action!=='reveal'&&ctx.projectId===projectId())toast(action==='relativePath'?'已复制相对路径':'已复制完整路径');
        return;
      }
      let request={projectId:ctx.projectId,action,source};
      if(action==='paste'){
        const clip=dropped||await readClipboard(ctx);
        if(ctx.projectId!==projectId())throw Error('项目已切换，请重新选择操作。');
        if(!clip){toast('剪贴板中没有可粘贴的文件');return;}
        if(clip.kind==='external'){
          const names=clip.items.map(item=>item.name);
          if(!await confirmBatch(clip.origin==='drop'?'复制拖入的文件':'从系统剪贴板复制文件',names,destination||'项目根目录'))return;
          if(ctx.projectId!==projectId())throw Error('项目已切换，请重新选择操作。');
          let result;
          try {result=await perform({projectId:ctx.projectId,action:'import',ticket:clip.ticket,target:destination});}
          finally {if(ctx.projectId===projectId())await refresh();}
          if(!result.ok)throw Error(result.error.message);
          const items=result.value.items,completed=items.filter(item=>item.ok),failed=items.filter(item=>!item.ok);
          if(failed.length)throw Error(`已完成 ${completed.length}/${items.length} 项；未完成：${failed.map(item=>`${item.name}（${item.error?.message||item.error||'复制失败'}）`).join('、')}。已完成项保留，源文件未删除。`);
          toast(`已复制 ${completed.length} 项，源文件未删除`);return;
        }
        const paths=clip.sources,cross=clip.projectId!==ctx.projectId;
        if(!await confirmBatch((cross?'跨项目':'')+(clip.action==='cut'?'移动':'复制')+'文件',paths,destination||'项目根目录'))return;
        const move=clip.action==='cut';
        for(let i=0;i<paths.length;i++){
          try{
            if(ctx.projectId!==projectId())throw Error('项目已切换');
            const r=await perform({projectId:ctx.projectId,...(cross?{sourceProjectId:clip.projectId}:{}),action:clip.action,source:paths[i],target:destination});
            if(!r.ok)throw Error(r.error.message);
          }catch(error){
            const remaining=paths.slice(i);
            if(move&&buffer===clip){clip.sources=remaining;paint();}
            throw Error(`已完成 ${i}/${paths.length} 项；未完成：${remaining.join('、')}。${error.message}；已完成项不会回滚。`);
          }
        }
        if(move&&buffer===clip)buffer=null;
        paint();toast(`已${move?'移动':'复制'} ${paths.length} 项`);return;
      }
      else if(action==='rename'||action==='createFile'||action==='createFolder'){
        const name=await ask(action==='rename'?'重命名':action==='createFile'?'新建文件':'新建文件夹',action==='rename'?source.split('/').at(-1):'');
        if(name===null)return;request={...request,name,target:destination};
      } else if(action==='trash'){if(!source||!await ask('移至回收站？',source,true))return;}
      if(ctx.projectId!==projectId())throw Error('项目已切换，请重新选择操作。');
      const result=await perform(request);
      if(!result.ok)throw Error(result.error.message);
      paint();toast('操作完成');
    }catch(e){toast(e.message||'文件操作失败');}finally{busy=false;}
  }
  function menuItems(ctx,panel){
    captureSelection(ctx);
    const root=!ctx.relPath,multiple=!!ctx.paths;
    const locations=ctx.directory||multiple?[]:[
      {label:'右侧分屏',id:'right'},{label:'下方分屏',id:'bottom'},{label:'新窗口',id:'window'},
      ...targets().map(group=>({label:`在${group.label}打开`,id:'group:'+group.id})),
    ];
    return treeMenuItems({
      directory:ctx.directory,expanded:ctx.expanded,root,locations,multiple,selectionCount:ctx.selectionCount,
      quickOpen:root,searchOptions:panel,submenus:true,platform:window.nozeli.platform,
      permissions:true,visibility:true,hidden:ctx.hidden,showHidden:visibility().showHidden,
    });
  }
  function showMenu(ctx,position,panel=false){
    const version=++menuVersion;
    const items=menuItems(ctx,panel);
    if(panel)items.push({notice:'右键文件或文件夹可查看对应操作'});
    const scope=ctx.paths?`已选 ${ctx.selectionCount} 项`:ctx.relPath||'项目根目录';
    popup.menu.setAttribute('aria-label',scope+' · 文件操作');
    popup.open(items,{...position,run:action=>execute(action,ctx)});
    if(panel)more.setAttribute('aria-expanded','true');
    if(ctx.paths)return;
    void readClipboard(ctx).then(clip=>{
      if(version!==menuVersion||ctx.projectId!==projectId()||!popup.isOpen())return;
      const paste=popup.menu.querySelector('[data-command="paste"]');if(paste)paste.disabled=busy||!clip;
    }).catch(error=>{if(version===menuVersion&&ctx.projectId===projectId()&&popup.isOpen())toast(error.message);});
  }
  function menu(node,event){
    const ctx=target(node);if(!ctx.projectId)return;
    const focus=node||tree;
    focus.focus({preventScroll:true});
    const b=focus.getBoundingClientRect();
    showMenu(ctx,{focus,x:event?.clientX??b.left+20,y:event?.clientY??(node?b.bottom:b.top+20),onDismiss:()=>{
      // A directory refresh can replace a virtual row while its menu is open.
      if(node&&!node.isConnected&&ctx.projectId===projectId()){
        (tree.querySelector(`[data-path="${CSS.escape(ctx.relPath)}"]`)||tree).focus({preventScroll:true});
      }
    }});
    contextRow=node;node?.classList.add('tree-context-target');
  }
  function panelMenu(){
    const ctx=target();if(!ctx.projectId)return;
    const position=panelMenuPosition(more);
    if(position.focus===document.body||position.focus?.closest('.nozeli-context-menu'))position.focus=more;
    showMenu(ctx,position,true);
  }
  more.addEventListener('click',panelMenu);
  more.addEventListener('keydown',e=>{
    if(e.key==='ArrowDown'||e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){
      e.preventDefault();e.stopPropagation();panelMenu();
    }
  });
  tree.addEventListener('contextmenu',e=>{
    if(e.defaultPrevented||e.target.closest('input,textarea,[contenteditable="true"]'))return;
    e.preventDefault();menu(e.target.closest('button[data-path]'),e);
  });
  tree.addEventListener('keydown',e=>{
    if(e.defaultPrevented||e.isComposing||e.target.closest('input,textarea,[contenteditable="true"]'))return;
    if(e.key==='Escape' && buffer?.action==='cut'){buffer=null;paint();return;}
    const node=e.target.closest('button[data-path]');let action;
    if(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')){e.preventDefault();e.stopPropagation();menu(node);return;}
    if(e.ctrlKey||e.metaKey)action=({c:'copy',x:'cut',v:'paste'})[e.key.toLowerCase()];
    else action=({F2:'rename',Delete:'trash',F5:'refresh'})[e.key];
    if(action){
      e.preventDefault();e.stopPropagation();
      const ctx=target(node);
      if(action==='copy'||action==='cut')captureSelection(ctx);
      void execute(action,ctx);
    }
  });
  tree.addEventListener('dragstart',event=>{const node=event.target.closest('button[data-path]');if(!node)return;const ctx=target(node);captureSelection(ctx);event.dataTransfer.setData('application/x-nozeli-files',JSON.stringify({projectId:ctx.projectId,paths:sources(ctx)}));event.dataTransfer.effectAllowed='copyMove';});
  tree.addEventListener('dragover',event=>{event.preventDefault();for(const b of tree.querySelectorAll('.tree-drop-target'))b.classList.remove('tree-drop-target');event.target.closest('button.dir')?.classList.add('tree-drop-target');if(event.dataTransfer)event.dataTransfer.dropEffect=Array.from(event.dataTransfer.types).includes('application/x-nozeli-files')?event.ctrlKey||event.metaKey?'copy':'move':'copy';});
  tree.addEventListener('dragleave',event=>event.target.closest('.tree-drop-target')?.classList.remove('tree-drop-target'));
  tree.addEventListener('drop',event=>{event.preventDefault();for(const b of tree.querySelectorAll('.tree-drop-target'))b.classList.remove('tree-drop-target');const ctx=target(event.target.closest('button[data-path]'));void(async()=>{try{const raw=event.dataTransfer.getData('application/x-nozeli-files');if(!raw){const result=await dropFiles([...event.dataTransfer.files]);if(!result.ok)throw Error(result.error.message);await execute('paste',ctx,result.value);return;}const data=JSON.parse(raw);if(data.projectId!==projectId())throw Error('不能跨项目拖动文件。');if(!Array.isArray(data.paths)||!data.paths.length||data.paths.some(p=>typeof p!=='string'||!p||p.startsWith('/')||p.split('/').includes('..')))throw Error('无效拖动路径');const paths=topLevel(data.paths);const dropped={projectId:data.projectId,source:paths[0],sources:paths,action:event.ctrlKey||event.metaKey?'copy':'cut'};await execute('paste',ctx,dropped);}catch(error){toast(error.message);}})();});
  paint();return {paint};
}
