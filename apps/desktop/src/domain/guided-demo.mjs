// Shared offline tutorial catalog and semantic transport; no DOM or native runtime.
// Each step also stands alone when a topic starts here or the player seeks to it.
// The action caption precedes the reading phase; only the title and detail share its timer.
const lesson=(section,rows)=>rows.map(([id,caption,hintTitle,hintDetail,semantic,relPath])=>{
  const readMs=Math.max(6500,Math.min(12000,1500+(hintTitle.length+hintDetail.length)*150));
  return {id,section,caption,hintTitle,hintDetail,semantic,readMs,...(relPath?{relPath}:{})};
});
export const demoSteps=[
 ...lesson('01 · 认识工作台',[
  ['map-project','查看项目栏','先确认当前项目','从左侧项目栏切换项目。演示使用独立的示例副本，不会改动你的项目。','ui.map-project'],
  ['map-files','展开项目文件','按文件名或正文找材料','在左侧搜索框输入文件名、路径或文中的一句话。点击文件名打开文件，点击匹配的文字跳到原文。','ui.map-files'],
  ['map-workspace','查看中央工作区','在工作区阅读和编辑','打开的文件会显示在中央。审核任务时，也在这里查看报告和文件差异。','ui.map-workspace'],
  ['map-conversation','打开项目对话','写好问题再发送','在项目对话里输入问题，点「发送」才会提问。演示只用本地固定回复，不调用模型。','ui.map-conversation'],
  ['map-todos','展开工作与待办','区分进度和待办','右侧「工作追踪」显示任务进度。「待你决定」列出需要你回答的问题和审核的成果。','ui.map-todos'],
 ]),
 ...lesson('02 · 从 Markdown 开始',[
  ['open-notes','打开示例笔记','从「研究问题」读起','这份笔记比较固定测点和移动测点。先看开头的问题：两种方法的观测时段一致吗？','open','research-notes.md'],
  ['md-preview','打开实时预览','对照 Markdown 源码和排版','「实时预览」把标题和表格的排版显示在源码旁。打开预览不会改写笔记。','md-preview','research-notes.md'],
  ['human-edit','在笔记末尾补写并保存','这次改的是示例文件','笔记末尾已写入「我的补充」。这次编辑保存在本地，没有发送消息或提交任务。','human-edit','research-notes.md'],
 ]),
 ...lesson('03 · 批注与就地讨论',[
  ['local-note','保存位置备注','只记想法，用本地备注','在原文位置右键选「在此备注」，写好后保存。备注留在本机，不会发给 AI。','point-note','research-notes.md'],
  ['discuss-create','为选中文字创建讨论','先核对引用的原文','选中文字后点「讨论」，就能在原文旁写问题。此时只建了讨论标签，还没发送。','discussion-create','research-notes.md'],
  ['discuss-send','发送选区问题','带着选区提问','点「发送讨论」才会把问题和引用一起发出。这里用本地固定回复，不调用模型。','discussion-send','research-notes.md'],
  ['discuss-followup','在同一标签里追问','沿用原选区继续问','这次追问「为什么仍要检查样本量？」同一标签里保留了两轮问答。','discussion-followup','research-notes.md'],
  ['open-image','打开观测示意图','用框选指出图中位置','要标出 methods.png 的一部分，可用「区域选择」拖出范围，再选画笔。','open','methods.png'],
  ['draw-region','框选区域并保存涂鸦','笔迹保存在讨论标签里','完成涂鸦后，选区和笔迹一起保存在本地。原图没有改动，讨论也没有发送。','drawing','methods.png'],
 ]),
 ...lesson('04 · 从任务到审核闭环',[
  ['frontdesk-ask','在项目对话里提问','简短问题用「发送」','这里问的是观测时段是否一致。回复是本地固定示例，不是模型核查的结果。','frontdesk-ask'],
  ['task-a','提交方法比较任务','后台处理用「提交任务」','写明要整理哪些数据、生成什么报告，再点「提交任务」。演示离线运行，不启动真实任务。','task-submit'],
  ['task-a-done','从待办打开 V1 报告','收到报告不等于采纳','打开成果待办，就能查看《方法比较报告》V1。此时任务仍待审核，文件没有改动。','task-a-done'],
  ['review-open','查看 V1 报告','对照结论和依据','V1 建议先对齐采样时段。看「依据」里的笔记和测量记录，判断它们能否支持结论。','report'],
  ['view-diff','查看 V1 文件差异','核对 V1 的修改建议','「冻结交付 Diff」对比冻结的原文和 V1 候选稿。这里只看差异，不改当前文件。','diff'],
  ['review-continue','发送补充要求','需要修改时用「追加讨论」','在报告中写明要补充采样时段，再点「发送」。只写草稿不会提交，发送也不等于采纳。','decision-continue'],
  ['task-a-revised','从待办打开 V2 报告','认准同一任务的新版本','这份离线报告是原任务的 V2，不是新任务。V1 已转为只读历史。','task-a-revised'],
  ['review-revised','查看 V2 报告','核对采样时段的补充说明','看 V2 的「采样时段补充」：两种方法要按同一时段对齐，无法对齐的记录单独标注。','report-revised'],
  ['view-diff-revised','查看 V2 文件差异','检查候选稿末尾的「补充核对」','这里仍用同一份冻结的原文与 V2 对比，不是比较 V1 和 V2。','diff'],
  ['review-accept','确认接受演示结论','演示只记录采纳决定','点「接受演示结论」并确认后，只在本机记录对 V2 的采纳，不会把候选稿写入项目。','decision-accept'],
 ]),
 ...lesson('05 · 分屏与独立窗口',[
  ['layout-source','打开示例笔记','从笔记的标题栏调整布局','先找到显示 research-notes.md 的分区。布局操作在这个分区的标题栏里。','open','research-notes.md'],
  ['split','将笔记和项目对话并排','左边看笔记，右边看对话','在标题栏的「更多操作」里选「向右拆分」，再在右侧分区打开项目对话。','split'],
  ['detach','把笔记移到独立窗口','移动窗口，不复制文件','用笔记标题栏的「独立窗口」移出笔记。可以把窗口拖到另一块屏幕上。','detach'],
  ['dock','把笔记移回主工作区','在主窗口继续看同一份笔记','在独立窗口的标题栏点「返回主工作区」，就能移回笔记，不用重新打开文件。','dock'],
 ]),
 ...lesson('06 · 更多材料与自己的项目',[
  ['open-pdf','打开示例 PDF','用页码定位内容','在 paper.pdf 中可以逐页翻看，也可以直接输入页码，跳到指定页面。','open','paper.pdf'],
  ['pdf-page','翻到第 2 页并放大','放大看清文字','第 2 页对比了时间变化和地点差异。放大页面只改变显示大小，不改 PDF。','pdf-page','paper.pdf'],
  ['open-docx','打开 Word 文稿','查看文稿的初稿结论','看「初稿结论」里对采样条件的说明。本步只展示 Word 文稿，没有修改。','open','manuscript.docx'],
  ['open-pptx','打开演示文稿','查看幻灯片版面','看标题和正文在幻灯片上的位置。本步只展示版面，没有修改幻灯片。','open','presentation.pptx'],
  ['settings-tour','查看 AI 连接与模型','查看各角色的默认模型','前台、主控和工作助手可分别设置模型。未指定时，新会话使用原生默认。演示中仅供查看。','ui.settings'],
  ['finish','结束完整导览','示例和本地编辑会保留','导览结束后会自动返回原来的界面。要自己试试，可以打开项目文件夹，从一份笔记开始。','ui.finish'],
 ]),
];

// Native receipts and replay protection use these original IDs, not chapter offsets.
const byId=new Map(demoSteps.map(step=>[step.id,step]));
const chapter=(id,title,ids)=>({id,title,steps:ids.map(key=>{
  const step=byId.get(key);
  if(!step)throw Error('未知演示步骤：'+key);
  return step;
})});
export const demoChapters=[
  {id:'learn',title:'Nozeli 入门教学',steps:demoSteps},
  chapter('workspace','认识工作台',['map-project','map-files','map-workspace','map-conversation','map-todos']),
  chapter('markdown','Markdown 编辑',['open-notes','md-preview','human-edit']),
  chapter('annotation','批注与讨论',['open-notes','local-note','discuss-create','discuss-send','discuss-followup']),
  chapter('drawing','图片涂鸦',['open-image','draw-region']),
  chapter('review','任务与审核',['frontdesk-ask','task-a','task-a-done','review-open','view-diff','review-continue','task-a-revised','review-revised','view-diff-revised','review-accept']),
  chapter('split','分屏对照',['layout-source','split']),
  chapter('window','独立窗口',['layout-source','detach','dock']),
  chapter('materials','PDF 与 Office',['open-pdf','pdf-page','open-docx','open-pptx']),
  chapter('settings','模型设置',['settings-tour']),
];

// One accepted layout operation may settle after pause, never in another project.
export async function runDemoLayout(groups,projectId,semantic){
  if(!groups)throw Error('此动作需要项目主工作区');
  const current=()=>{if(groups.snapshot()?.projectId!==projectId)throw Object.assign(Error('原布局项目已切换'),{code:'DEMO_SCOPE_CHANGED'});};
  current();
  if(semantic==='split'){
    await groups.command({type:'split',groupId:groups.activeGroup(),axis:'x',side:'after'});current();
    const root=groups.snapshot().mainRoot;
    if(root.kind==='split'){
      await groups.command({type:'resize',splitId:root.id,ratio:.56});current();
      const findEmpty=node=>node.kind==='group'?(!node.activeViewId?node:null):findEmpty(node.first)||findEmpty(node.second),empty=findEmpty(groups.snapshot().mainRoot);
      if(!empty)throw Error('分屏后没有可打开参考材料的分区');
      await groups.command({type:'open',groupId:empty.id,view:{kind:'conversation'}});
    }
  }else if(semantic==='detach'){
    const view=Object.values(groups.snapshot().views).find(view=>view.kind==='document'&&view.relPath==='research-notes.md');
    if(!view)throw Error('研究笔记未打开，不能脱离其他文档');
    await groups.command({type:'floatOpen',viewId:view.id});current();
  }else if(semantic==='dock'){
    const layout=groups.snapshot(),note=Object.values(layout.views).find(view=>view.kind==='document'&&view.relPath==='research-notes.md');
    const contains=(node,id)=>node.kind==='group'?node.views.includes(id):contains(node.first,id)||contains(node.second,id);
    const detached=note&&layout.detached.find(window=>contains(window.root,note.id));
    if(!detached)throw Error('研究笔记的独立窗口已不在原位置');
    await groups.command({type:'dock',windowId:detached.id});current();
  }else throw Error('未知布局动作');
  return {layout:groups.snapshot()};
}
const chapterIds=new Set(demoChapters.map(chapter=>chapter.id));
export const isDemoChapterId=value=>chapterIds.has(value);

export function demoIdentity(session){return {projectId:session.projectId,sessionId:session.id??session.sessionId,epoch:session.epoch};}
export const demoCommands={open:'file.open','point-note':'annotation.point','pdf-page':'pdf.page',drawing:'drawing.stroke','discussion-create':'annotation.discuss','discussion-send':'discussion.send','discussion-followup':'discussion.send','frontdesk-ask':'conversation.ask','text-edit':'document.edit','human-edit':'document.edit','diff':'diff.open','md-preview':'md.preview','task-submit':'notification.show','task-a':'notification.show','task-b':'notification.show',progress:'notification.show','task-a-done':'notification.show','task-a-revised':'notification.show','task-b-done':'notification.show',report:'report.open','report-revised':'report.open','decision-continue':'notification.show','decision-accept':'notification.show','decision-discard':'notification.show',split:'workspace.split',detach:'workspace.detach',dock:'workspace.dock'};
export function unwrapDemo(result){if(!result?.ok)throw Object.assign(Error(result?.error?.message||'演示操作未完成'),{code:result?.error?.code});return result.value;}
export function createDemoActions({invoke}){
  return async function runAction(session,step){
    return unwrapDemo(await invoke('demo.perform',{...demoIdentity(session),chapterId:session.chapterId,stepIndex:session.stepIndex,command:demoCommands[step.semantic],args:{semantic:step.semantic,stepId:step.id},relPath:step.relPath}));
  };
}
