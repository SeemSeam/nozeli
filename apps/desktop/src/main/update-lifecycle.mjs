import {recoveryHeld} from './workspace-recovery-state.mjs';

const surfaces={document:'文档',conversation:'对话',report:'报告',history:'历史版本',diff:'文件对比','task-process':'任务过程','project-terminal':'项目终端','review-discussion':'任务讨论',web:'网站'};
const reasons={
  settings:'请先保存设置或资源商店中的更改。',admin:'请打开管理助手，确认草稿已保存且操作已完成。',
  editor:'有未保存的编辑，请先保存。',note:'有未保存的批注，请先保存批注。',
  composer:'有未发送的文字、材料或引用，请先处理对话输入。',composition:'请先完成输入法选字。',
  drawing:'请先完成或取消区域绘制。',switching:'请等待项目切换完成。',
  conflict:'原文件有变动，请先处理冲突，确认要保留的修改。',missing:'找不到原文件，请先处理文件恢复提示。',
  holding:'请等待文档同步或恢复完成。',modal:'请先处理打开的对话框。',
  discussion:'请检查任务讨论中的草稿保存和发送结果，等待操作完成。',
  reading:'请等待任务过程读取完成。',terminal:'请确认终端输入已送达、命令已结束，再关闭项目终端。',
};
function surfaceName(record){
  if(record.role==='shell')return '主窗口';
  if(record.role==='detached')return '独立窗口';
  return Object.hasOwn(surfaces,record.kind)?surfaces[record.kind]:'工作面';
}

// Update restarts are stricter than ordinary close: never save over a dirty
// original or cancel a business task just to make an update installable.
export function createUpdateLifecycle({workspace,host,managedAgents,agents,adminAgent,powerMonitor,isClosing,freeze,quit,idleSeconds=60}){
  let frozen=false;
  async function canInstall({manual=false}={}){
    if(isClosing())return {ready:false,reason:'正在关闭或处理其他生命周期操作'};
    if(workspace.onlineBrowser?.slots.size)return {ready:false,reason:'请先关闭网站工作面，避免自动更新丢失网页表单输入'};
    if(!manual&&powerMonitor.getSystemIdleTime()<idleSeconds)return {ready:false,reason:'等待系统空闲至少一分钟'};
    if(workspace.projectTerminals?.blocksUpdate())return {ready:false,reason:reasons.terminal};
    if(host.active||workspace.receipts.size||workspace.lifecycle.size||workspace.drags.size)return {ready:false,reason:'等待文件操作与保存回执完成'};
    if(agents?.busy()||managedAgents?.busy()||adminAgent?.lifecycleBusy())return {ready:false,reason:'等待Agent任务或配置保存结束'};
    for(const c of managedAgents?.controllers.values()||[]){
      if(c.store.commitUnknown||c.store.nativeCommitUnknown||c.store.state.storageBlocked||c.store.state.works?.some(work=>work.status==='closing'))return {ready:false,reason:'后台仍有未知提交结果或未完成的工作收尾，不能切换程序版本'};
      if(c.starting?.size||c.closures?.size||c.running?.size||c.nativeDraftTargets?.size||c.externalTerminalTargets?.size||c.store.state.jobs.some(j=>['queued','running','unknown','cancelling'].includes(j.status)))return {ready:false,reason:'后台仍有待执行任务、未确认操作或终端输入'};
    }
    const records=[...workspace.senders.values()].filter(r=>!r.dead&&!['demo-controls','demo-hint'].includes(r.role));
    if(!records.length)return {ready:false,reason:'等待主窗口就绪'};
    for(const r of records){
      const decline=reason=>({ready:false,reason:surfaceName(r)+'：'+reason});
      if(r.kind==='web')return decline('请保留网页输入并关闭网站工作面。');
      if(r.contentFailed)return decline('加载失败，请检查并处理恢复提示后重试。');
      if(!r.ready||r.transferring)return decline('正在加载或移动，请稍后重试。');
      if(r.held||recoveryHeld(r)||r.syncHolds?.size)return decline(reasons.holding);
      if(r.kind==='terminal')continue;
      let state,timer;
      try{
        state=await Promise.race([r.wc.executeJavaScript('window.__nozeliUpdateState?.()'),new Promise(resolve=>{
          timer=setTimeout(()=>resolve(null),3000);timer.unref?.();
        })]);
      }catch{return decline('无法读取保存状态，请检查窗口后重试。');}finally{clearTimeout(timer);}
      if(state===null)return decline('未及时响应，请稍后重试。');
      if(typeof state?.ready!=='boolean'||typeof state.dirty!=='boolean'||typeof state.blocked!=='boolean')return decline('无法确认保存状态，请保存工作并关闭该窗口或窗格后重试。');
      if(!state.ready)return decline('尚未就绪，请稍后重试。');
      if(state.dirty||state.blocked){
        // Update status can be persisted. Never include arbitrary renderer text.
        if(typeof state.reasonCode==='string'&&Object.hasOwn(reasons,state.reasonCode))return decline(reasons[state.reasonCode]);
        return decline(state.dirty?'请先保存未保存的编辑。':'有待处理操作，请检查后重试。');
      }
    }
    if(workspace.projectTerminals?.blocksUpdate())return {ready:false,reason:reasons.terminal};
    if(host.active||agents?.busy()||managedAgents?.busy()||adminAgent?.lifecycleBusy()||(!manual&&powerMonitor.getSystemIdleTime()<idleSeconds))return {ready:false,reason:'检测期间出现新的活动，稍后再更新'};
    return {ready:true,reason:''};
  }
  async function prepareShutdown(mode,onDecline){
    const check=async()=>{
      const result=await canInstall(mode);
      if(!result.ready)onDecline?.(result.reason);
      return result.ready;
    };
    if(!await check())return false;
    frozen=true;freeze(true);
    try{
      await workspace.flush([...workspace.senders.values()]);
      await host.settled();
      if(!await check()){resumeShutdown();return false;}
      return true;
    }
    catch(error){resumeShutdown();throw error;}
  }
  function resumeShutdown(){if(!frozen)return;frozen=false;freeze(false);}
  async function finish(mode){
    if(!frozen)throw Error('出现新活动，已取消重启');
    const result=await canInstall(mode);
    if(!result.ready)throw Error('已取消重启：'+result.reason);
    // Only idle services reach this point; do not cancel running work.
    await adminAgent?.stop();await managedAgents?.stop();await agents?.stopIdle?.();await host.settled();
    await quit();
  }
  return {canInstall,prepareShutdown,resumeShutdown,quit:finish};
}
