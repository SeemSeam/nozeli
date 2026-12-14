// Drive only the lesson's isolated, in-memory controls. Rewinding rebuilds
// this example, never a live assistant conversation or a real import.
function scenes(mode,body){
  const find=selector=>{
    const node=body.querySelector(selector);
    if(!node||node.matches(':disabled')||node.closest('[hidden]'))throw Error('示例控件未就绪：'+selector);
    return node;
  };
  const action=id=>find(`[data-agent-lesson-action="${id}"]`);
  const field=id=>find(`[data-agent-lesson-input="${id}"]`);
  const store=id=>find(`[data-import-action="${id}"]`);
  const result=()=>find('.lesson-stage:not([hidden]) .lesson-message:last-child');
  if(mode==='admin')return [
    {title:'打开全局助手',detail:'从设置进入「管理助手」。这是独立会话，不会自动带入项目材料。',target:()=>action('config')},
    {title:'查看配置，先生成草稿',detail:'点「查看配置」只会填入请求。这里要求只读检查，不修改配置。',run:()=>action('config').click(),target:()=>field('admin')},
    {title:'核对后再发送',detail:'可以先改写请求。点「发送给全局助手」才会提交，这里用离线样例演示。',target:()=>action('admin-send')},
    {title:'查看配置说明',detail:'这条示例回复区分了已指定的模型和原生默认。实际变更需要另行确认。',run:()=>action('admin-send').click(),target:result},
  ];
  const source=()=>find('[data-import-source="lesson-drafts"]');
  const candidate=()=>find('[data-import-analysis-candidate="lesson-candidate-reading"]');
  const install=()=>find('[data-import-candidate="lesson-candidate-reading"]');
  const preview=()=>install().closest('fieldset').querySelector('details:last-of-type');
  const skill=()=>find('[data-agent-lesson-skill]');
  return [
    {title:'发现技能来源',detail:'从「资源商店 → 发现 → 技能」开始。这里只展示示例来源，不访问本机。',target:()=>store('sources')},
    {title:'只选需要的来源',detail:'选中来源 A，再扫描所选来源。未选中的旧脚本包不会纳入扫描。',run:()=>{store('sources').click();},after:()=>source().click(),target:()=>source().closest('label')},
    {title:'选择要分析的技能',detail:'只选「示例文献速读」。实际分析会发送所选技能正文等信息，不发送配套资源的内容。',run:()=>store('scan').click(),after:()=>candidate().click(),target:()=>candidate().closest('label')},
    {title:'核对安装正文',detail:'模拟分析完成。展开拟安装的完整文本，先检查它要求助手做什么。',run:()=>store('analyze').click(),after:()=>{preview().open=true;},target:preview},
    {title:'限定使用角色',detail:'勾选「安装此技能」，只授权前台。主控和 Worker 不会自动获得授权。',run:()=>{preview().open=false;install().click();find('[data-import-role="frontdesk"]').click();},target:()=>find('[data-import-role="frontdesk"]').closest('.store-meta')},
    {title:'安装后还要启用',detail:'已模拟安装。授权不等于启用，还需在「已安装」中为当前项目启用。',run:()=>store('install').click(),target:()=>store('enable')},
    {title:'为这一次发送选技能',detail:'已为示例项目启用。在项目对话的「更多操作」里选择本次发送使用的技能。',run:()=>store('enable').click(),after:()=>{
      const select=skill();select.value='lesson-skill-reading::frontdesk';
      select.dispatchEvent(new Event('change',{bubbles:true}));
    },target:skill},
    {title:'写明要处理的内容',detail:'选好技能不会自动执行。写好请求，点「发送」才把本次材料交给前台。',run:()=>{
      const input=field('use');input.value='请用一句话概括示例材料，指出还缺少什么信息。';
      input.dispatchEvent(new Event('input',{bubbles:true}));
    },target:()=>field('use')},
    {title:'核对结果与依据',detail:'示例回答给出用时差，也指出缺少样本量。下次发送不会自动沿用这次的技能。',run:()=>action('use-send').click(),target:result},
  ];
}

export function mountLessonPlayback({dialog,body,el,reset,practice}){
  const player=el('section',null,{class:'lesson-player',hidden:'','aria-label':'演示播放控制'});
  const caption=el('div',null,{'aria-live':'polite','aria-atomic':'true'});
  const title=el('strong'),detail=el('p');caption.append(title,detail);
  const seek=el('input',null,{type:'range',min:'0',step:'1','aria-label':'演示进度'});
  const controls=el('div',null,{class:'lesson-controls'});
  const button=(id,label)=>el('button',label,{type:'button','data-lesson-control':id});
  const previous=button('previous','上一步'),play=button('play','暂停'),next=button('next','下一步');
  const status=el('span'),tryIt=button('practice','自己试试');
  controls.append(previous,play,next,status,tryIt);player.append(caption,seek,controls);dialog.append(player);
  let steps=[],index=-1,timer,deadline,remaining,target,playing=false,ended=false,failed=false;
  const active=()=>!player.hidden;
  function update(){
    play.textContent=ended?'重播':playing?'暂停':'继续';
    previous.disabled=index<=0;next.disabled=index>=steps.length-1||failed;
    status.textContent=failed?'播放失败':ended?'播放完毕':!playing?'已暂停':`${Math.ceil(remaining/1000)} 秒后${next.disabled?'结束':'继续'}`;
  }
  function pause(){
    resumeAfter=false;
    if(!playing)return;
    clearTimeout(timer);playing=false;remaining=Math.max(0,deadline-performance.now());update();
  }
  function tick(){
    if(!dialog.open||!playing)return;
    remaining=deadline-performance.now();
    if(remaining<=0){
      if(index<steps.length-1)void show(index+1,true);
      else{ended=true;playing=false;update();}
      return;
    }
    update();timer=setTimeout(tick,Math.min(remaining,500));
  }
  function resume(){
    playing=true;deadline=performance.now()+remaining;tick();
  }
  // The lesson store, including the installed-list refresh, settles in
  // microtasks. Yield once before reading the replaced panel. A new seek
  // must discard a partially replayed scene, not continue its old actions.
  let generation=0,transitioning=false,resumeAfter=false;
  async function show(to,autoplay){
    const current=++generation;
    pause();ended=false;failed=false;resumeAfter=autoplay;
    const rebuild=transitioning||to<=index;
    transitioning=true;
    previous.disabled=play.disabled=next.disabled=true;
    target?.removeAttribute('data-lesson-target');target=null;
    const stale=()=>current!==generation||!dialog.open;
    try{
      if(rebuild){reset();index=-1;}
      while(index<to){
        const scene=steps[index+1];
        scene.run?.();
        if(scene.run)await new Promise(resolve=>setTimeout(resolve,0));
        if(stale())return;
        scene.after?.();
        index++;
      }
      const step=steps[index];target=step.target();
      target.setAttribute('data-lesson-target','');
      title.textContent=`${index+1} / ${steps.length}　${step.title}`;detail.textContent=step.detail;
      seek.value=String(index);seek.setAttribute('aria-valuetext',title.textContent);
      target.scrollIntoView({block:'center',behavior:'instant'});
      remaining=Math.max(5500,(step.title.length+step.detail.length)*150);
      transitioning=play.disabled=false;
      if(resumeAfter)resume();else update();
    }catch(error){
      if(stale())return;
      transitioning=play.disabled=false;
      failed=ended=true;index=-1;reset();title.textContent='演示未能继续';detail.textContent=error.message;update();
    }
  }
  function stop(){
    ++generation;pause();player.hidden=true;index=-1;
    transitioning=play.disabled=false;
    target?.removeAttribute('data-lesson-target');target=null;
    for(const stage of body.children)stage.inert=false;
  }
  function start(mode){
    steps=scenes(mode,body);seek.max=String(steps.length-1);
    player.hidden=false;
    for(const stage of body.children)stage.inert=true;
    reset();void show(0,true);play.focus();
  }
  play.onclick=()=>{if(ended)void show(0,true);else if(playing)pause();else resume();};
  previous.onclick=()=>void show(index-1,playing);
  next.onclick=()=>void show(index+1,playing);
  seek.oninput=()=>void show(seek.valueAsNumber,false);
  tryIt.onclick=()=>{stop();practice();};
  body.addEventListener('pointerdown',pause);
  body.addEventListener('wheel',pause,{passive:true});
  dialog.addEventListener('keydown',event=>{
    if(!active())return;
    if(event.key===' '&&event.target===seek){event.preventDefault();if(!event.repeat)play.click();}
    if(['PageUp','PageDown','ArrowUp','ArrowDown'].includes(event.key)&&event.target!==seek)pause();
  });
  dialog.addEventListener('close',()=>{if(!dialog.open&&active())stop();});
  return {start,active};
}
