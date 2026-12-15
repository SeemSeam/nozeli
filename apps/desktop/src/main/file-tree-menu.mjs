export function treeMenuItems({
  directory, root, expanded, canPaste=false, permissions=false, visibility=false,
  hidden=false, showHidden=false, locations=[], multiple=false, selectionCount=0, quickOpen=false,
  searchOptions=false, submenus=false,
  platform=globalThis.nozeli?.platform??(typeof process!=='undefined'?process.platform:undefined),
}) {
  const items=[];
  const separator={type:'separator'};
  function group(...commands){
    if(items.length)items.push(separator);
    items.push(...commands);
  }
  // The native tree.menu bridge binds callbacks only to top-level leaves.
  function secondary(id,label,children){
    if(submenus)items.push({id,label,children});
    else group(...children);
  }
  const count=multiple&&selectionCount?` ${selectionCount} 项`:'';
  const cut={label:'剪切'+count,id:'cut',accelerator:'CmdOrCtrl+X'};
  const copy={label:'复制'+count,id:'copy',accelerator:'CmdOrCtrl+C'};
  const toggle={label:'显示隐藏项',id:'toggleHidden',checked:showHidden};
  const hide=hidden?{label:'恢复显示',id:'unhide'}:{label:'在文件树中隐藏',id:'hide'};
  if(multiple){
    group(cut,copy);
    if(visibility)group({...hide,label:hide.label+'…'},toggle);
    return items;
  }

  if(root||directory){
    if(root){
      if(searchOptions)items.push({label:'搜索选项…',id:'searchOptions'});
      if(quickOpen)items.push({label:'快速打开',id:'quickOpen',accelerator:'CmdOrCtrl+P'});
    }else{
      group({label:expanded===undefined?'打开':expanded?'折叠':'展开',id:'open',enabled:!hidden,
        hint:hidden?'请先在“文件树”中恢复显示':undefined});
    }
    group({label:'新建文件…',id:'createFile'},{label:'新建文件夹…',id:'createFolder'});
  }else{
    group({label:'打开',id:'open'});
    const external={label:'用系统默认应用打开',id:'openExternal'};
    if(locations.length)secondary('openWith','打开方式',[...locations,separator,external]);
    else items.push(external);
  }

  const paste={label:root?'粘贴到根目录':directory?'粘贴':'粘贴到所在文件夹',id:'paste',enabled:canPaste,accelerator:'CmdOrCtrl+V'};
  if(root)group(paste);
  else group(cut,copy,paste,{label:'重命名…',id:'rename',accelerator:'F2'});
  if(!root&&!directory){
    group({label:'标签与备注…',id:'label'});
    if(permissions&&platform!=='win32')items.push({label:'文件权限…',id:'permissions'});
  }else if(!root&&submenus)items.push(separator);
  secondary('paths','路径与位置',[
    {label:'复制相对路径',id:'relativePath'},{label:'复制完整路径',id:'absolutePath'},
    {label:'在文件管理器中显示',id:'reveal'},
  ]);
  const view=[];
  if(visibility){
    if(!root)view.push(hide);
    view.push(toggle);
  }
  if(root||directory)view.push({label:root?'全部折叠':'折叠此目录及子目录',id:'collapse'});
  view.push({label:'刷新',id:'refresh',shortcut:'F5'});
  if(root||view.length===1)group(...view);
  else secondary('treeView','文件树',view);

  // Windows has no Nozeli trash bridge. Keep the explanation visible.
  if(!root)group(platform==='win32'
    ?{label:'移至回收站（请用资源管理器）',id:'trash',enabled:false}
    :{label:'移至回收站…',id:'trash',shortcut:'Delete'});
  return items;
}
