// Keep each row (and its input) alive. A successful mutation updates only the
// submitted row, even when its project is temporarily in a detached fragment.
export function mountLayoutEditor({container,status,page,layouts,call,guarded,button,node,field}){
  const name=field(container,'布局名称',node('input'));name.maxLength=80;
  const list=node('div'),rows=new Map();
  const discard=button('放弃布局名称更改',()=>{
    name.value='';for(const row of rows.values())row.input.value='';
    changed();status.textContent='';
  });
  discard.dataset.layoutDiscard='';
  function changed(){
    page.dirty=Boolean(name.value)||Array.from(rows.values()).some(row=>row.input.value);
    discard.hidden=!page.dirty;
  }
  function action(label,op,payload,apply,lock){
    const control=button(label,()=>guarded(async()=>{
      if(page.saving)return;
      const data=payload();
      page.saving=true;
      if(lock)lock.disabled=true;
      const controls=container.querySelectorAll('button');
      for(const item of controls)item.disabled=true;
      status.textContent='正在处理布局…';
      try{
        const result=await call('workspace.layouts.'+op,{projectId:page.id,...data});
        apply(result,data);changed();
        status.textContent=op==='load'?'布局已载入；正文与草稿保留。':page.dirty?'布局已更新，其他名称输入尚未保存。':'布局已更新。';
      }finally{
        if(lock)lock.disabled=false;
        page.saving=false;for(const item of controls)item.disabled=false;
      }
    }));
    return control;
  }
  const save=action('保存当前布局','save',()=>{
    if(!name.value.trim())throw Error('请输入布局名称。');
    return {name:name.value};
  },(result,data)=>{
    if(name.value===data.name)name.value='';
    if(!rows.has(result.name))addRow(result.name);
  });
  name.oninput=changed;
  container.append(save,discard,node('p','命名布局保存项目导航与分区，不保存正文副本。同名保存将更新该布局。'),list);
  function addRow(initialName){
    const card=node('div'),title=node('strong',initialName),actions=node('div');
    card.className='settings-card settings-layout-row';actions.className='settings-actions';card.append(title);
    const input=field(card,'新名称',node('input'));input.dataset.layoutRename='';input.maxLength=80;input.oninput=changed;
    const row={input};rows.set(initialName,row);
    const target=()=>({name:title.textContent});
    const load=action('载入','load',target,()=>{});
    const rename=action('重命名','rename',()=>{
      if(!input.value.trim())throw Error('请在这条布局中输入新名称。');
      return {...target(),newName:input.value};
    },(result,data)=>{
      rows.delete(data.name);rows.set(result.name,row);title.textContent=result.name;
      input.setAttribute('aria-label',result.name+' 的新名称');
      if(input.value===data.newName)input.value='';
    });
    const remove=action('删除布局记录','delete',()=>{
      if(input.value)throw Error('此布局有未保存的新名称，请先重命名或清空该行输入。');
      return target();
    },(_,data)=>{rows.delete(data.name);card.remove();},input);
    input.setAttribute('aria-label',initialName+' 的新名称');
    rename.dataset.layoutCommit='';remove.dataset.layoutDelete='';
    actions.append(load,rename,remove);card.append(actions);list.append(card);
  }
  for(const layout of layouts)addRow(layout.name);
  changed();
}
