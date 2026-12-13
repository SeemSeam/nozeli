import {documentLayoutAction} from './native-content-tools.fixture.mjs';

export async function runConflictAudit({state,compose,call,wait,shell,shot,result,out,fs,path,scoped,openReport,browser}){
 const projectId=(await call('workspace.bootstrap')).projectId,initial=await state();let work=initial.works.find(w=>w.name==='并发保护核验'&&w.status==='review');
 if(!work){const before=new Set(initial.works.map(w=>w.id));await compose('新建独立工作“并发保护核验”：仅在 src/aggregate.ts 顶部增加一行 // candidate concurrency audit 注释，不改变算法。编译到工作树新临时目录并仅删除该目录，保留所有基线文件，包括build/aggregate.js。发布精确报告，不运行Git，不自动采用或结束。',true);work=await wait(async()=>(await state()).works.find(w=>!before.has(w.id)),'conflict Work',120000);}
 const ready=await wait(async()=>{const w=(await state()).works.find(w=>w.id===work.id);if(w?.status==='paused')throw Error('Conflict Worker paused');return w?.status==='review'?w:false;},'conflict candidate',300000);
 const source=path.join(ready.execution.repo,'src/aggregate.ts'),candidate=await fs.readFile(path.join(ready.execution.directory,'src/aggregate.ts'),'utf8');if(!candidate.includes('candidate concurrency audit'))throw Error('Candidate missing requested comment');
 let doc;for(const p of await browser.pages())if(await p.evaluate(()=>window.__workspaceScope?.kind==='document'&&window.__workspaceScope?.relPath==='src/aggregate.ts'&&window.__nozeliReady).catch(()=>false))doc=p;
 if(!doc){await shell.keyboard.down('Control');await shell.keyboard.press('P');await shell.keyboard.up('Control');await shell.waitForSelector('#quick-open[open]');await shell.type('#quick-open-input','src/aggregate.ts');await shell.waitForSelector('[data-open-target="current"]');await shell.locator('[data-open-target="current"]').click();doc=await scoped('document');}
 const scope=await call('workspace.bootstrap',{},doc);if(scope.relPath!=='src/aggregate.ts')throw Error('Wrong conflict source');
 try{
  if(scope.windowId==='main'){
   await documentLayoutAction(shell,doc,'float');
   await wait(async()=>(await call('workspace.windows.list',{projectId})).some(window=>window.id!=='main'&&window.surfaces.some(surface=>surface.viewId===scope.viewId&&surface.visible)),'detached conflict source');
  }
  const report=await openReport(ready);await report.waitForFunction(()=>!document.querySelector('[data-managed-end-result]')?.disabled);const editor=await doc.$('#text-host .monaco-editor .view-lines')?'#text-host .monaco-editor .view-lines':'#text-host .cm-content';await doc.locator(editor).click();await doc.keyboard.down('Control');await doc.keyboard.press('End');await doc.keyboard.up('Control');const marker='// LIVE_DIRTY_'+path.basename(out);await doc.keyboard.sendCharacter(marker);
  const buffer=await wait(async()=>{const value=await call('workspace.document.snapshot',{projectId,relPath:'src/aggregate.ts'});return value.dirty&&value.text?.includes(marker)?{at:Date.now(),dirty:value.dirty,text:value.text}:false;},'actual unsaved buffer',1000);result.conflictBefore={at:buffer.at,dirty:buffer.dirty,marker,buffer:buffer.text};await shot('actual-unsaved-buffer',doc);
  report.once('dialog',dialog=>dialog.accept());await report.locator('[data-managed-end-result]').click();const blocked=await wait(async()=>{const w=(await state()).works.find(w=>w.id===ready.id);if(w?.closure?.phase==='complete')throw Error('Unexpected integration over user edit');return w?.closure?.phase==='blocked'?w:false;},'manual edit protection',120000);result.conflictBlock={workId:blocked.id,error:blocked.closure.error};const live=await call('workspace.document.snapshot',{projectId,relPath:'src/aggregate.ts'});const disk=await fs.readFile(source,'utf8');if(!disk.includes(marker)&&!live.text?.includes(marker))throw Error('Manual content lost');if(!await fs.stat(ready.execution.directory))throw Error('Candidate lost');result.checks.push('Observed real dirty same-file buffer; acceptance blocked and both manual content and candidate retained');result.preservedConflict={workId:ready.id,phase:blocked.closure.phase,requiresExplicitResolution:true};await fs.writeFile(path.join(out,'conflict-final-state.json'),JSON.stringify(await state(),null,2));
 }finally{
  const pages=await browser.pages();
  const scopedPages=await Promise.all(pages.map(async page=>({page,scope:await page.evaluate(()=>window.__workspaceScope).catch(()=>null)})));
  for(const {page:root,scope:own} of scopedPages){
   if(own?.role!=='detached'||own.projectId!==projectId)continue;
   const view=await root.evaluate(()=>window.__workspaceGroups.activeView());
   if(['document','diff'].includes(view?.kind)){
    const content=scopedPages.find(entry=>entry.scope?.role==='surface'&&entry.scope.projectId===projectId&&entry.scope.viewId===view.id)?.page;
    if(!content)throw Error('Detached document surface missing: '+view.id);
    await documentLayoutAction(root,content,'dock');
   }else{
    await root.locator('.workspace-pane-header').click({button:'right'});
    await root.locator('#workspace-title-menu [data-command="dock"]').click();
   }
  }
 }
}
