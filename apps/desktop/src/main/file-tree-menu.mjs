export function treeMenuItems({directory,root,canPaste=false,permissions=false,visibility=false,hidden=false,showHidden=false,locations=[],multiple=false,quickOpen=false,searchOptions=false,platform=globalThis.nozeli?.platform??(typeof process!=='undefined'?process.platform:undefined)}) {
  const items=[];
  function group(...commands){
    if(items.length)items.push({type:'separator'});
    items.push(...commands);
  }
  if(searchOptions||quickOpen){
    if(searchOptions)items.push({label:'搜索选项…',id:'searchOptions'});
    if(quickOpen)items.push({label:'快速打开',id:'quickOpen',accelerator:'CmdOrCtrl+P'});
  }
  if(!multiple){
    if(root||directory){
      if(!root)group({label:'打开',id:'open'});
      group({label:'新建文件…',id:'createFile'},{label:'新建文件夹…',id:'createFolder'});
    }else{
      group({label:'打开',id:'open'},...locations,{label:'使用系统默认应用打开',id:'openExternal'});
      group({label:'颜色标签与备注…',id:'label'});
      if(permissions)items.push({label:'文件权限…',id:'permissions'});
    }
  }
  const paste={label:'粘贴',id:'paste',enabled:canPaste,accelerator:'CmdOrCtrl+V'};
  if(root)group(paste);
  else{
    group({label:'剪切',id:'cut',accelerator:'CmdOrCtrl+X'},{label:'复制',id:'copy',accelerator:'CmdOrCtrl+C'});
    if(!multiple)items.push(paste,{label:'重命名…',id:'rename',accelerator:'F2'});
  }
  if(!multiple)group({label:'复制相对路径',id:'relativePath'},{label:'复制完整路径',id:'absolutePath'},{label:'在系统文件管理器中显示',id:'reveal'});
  if(visibility){
    const toggle={label:'显示已隐藏',id:'toggleHidden',checked:showHidden};
    if(root)group(toggle);
    else group({label:hidden?'显示':'隐藏',id:hidden?'unhide':'hide'},toggle);
  }
  if(!multiple){
    const refresh={label:'刷新',id:'refresh'};
    if(root||directory)group({label:'折叠所有子目录',id:'collapse'},refresh);
    else group(refresh);
    // Windows has no Nozeli trash bridge: keep the entry, disabled, as before.
    if(!root)group({label:platform==='win32'?'移至回收站（请在资源管理器操作）':'移至回收站…',id:'trash',enabled:platform!=='win32'});
  }
  return items;
}
