import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createGuidedDemoHarness, stepIndex} from './guided-demo-live-helper.mjs';
process.env.NOZELI_TEST_BINARY??=(await import('node:module')).createRequire(import.meta.url)('electron');
process.env.NOZELI_GUIDED_DEMO_ROOT??=await fs.mkdtemp(path.join((await import('node:os')).tmpdir(),'nozeli-demo-exit-'));
const h=await createGuidedDemoHarness({kind:'demo-exit'}),r=h.report;let shell,controls,projectId,exampleRoot;console.log('EVIDENCE_ROOT='+h.root);
const active=async()=>(await h.invoke(shell,'workspace.bootstrap')).projectId;
async function launch(){await h.launch();({page:shell}=await h.scope(s=>s.role==='shell'));}
async function start(){controls=await h.startLearning(shell);const id=await active(),state=await h.invoke(shell,'demo.state',{projectId:id});if(projectId){assert.equal(id,projectId,'A second learning run must reuse the same project');assert.equal(state.session.stepIndex,0,'A new learning run must start from the beginning');assert.equal(state.messages.length,0,'A new learning run must reset the tutorial conversation');}projectId=id;exampleRoot=state.project.rootDisplay;return state;}
async function stop(expected=null){await controls.click('[data-demo-control="stop"]');await h.until(async()=>await active()===expected&&!(await h.invoke(controls,'workspace.bootstrap')).visible,'exit restores origin and hides controls');await h.until(async()=>(await h.invoke(shell,'demo.state',{})).projects.length===0,'demo removed from registry projection');assert.equal(await shell.$('[data-project-id="'+projectId+'"]'),null,'Removed demo must leave the project sidebar');assert.equal((await fs.stat(exampleRoot)).isDirectory(),true,'Exit must preserve example bytes and exploration');}
async function finishByProgress(){
  if((await h.invoke(controls,'workspace.bootstrap')).model.status==='playing')await controls.click('[data-demo-control="play"]');
  await h.until(async()=>{const v=await h.invoke(controls,'workspace.bootstrap');return v.model.status==='paused'&&v.model.seekable?true:null;},'paused before final seek');
  await h.seek(controls,stepIndex('finish'),'seek to the final step');
  await controls.click('[data-demo-control="play"]');
  await h.until(async()=>await active()===null&&!(await h.invoke(controls,'workspace.bootstrap')).visible,'finished flow exits by itself',90000);
  await h.until(async()=>(await h.invoke(shell,'demo.state',{})).projects.length===0,'finished flow removes the demo entry');
}
try{
 await launch();await start();await fs.writeFile(path.join(exampleRoot,'my-note.txt'),'PRESERVE EXPLORATION');await stop();await shell.waitForSelector('#start-demo-entry',{visible:true});r.checks.push({name:'exit during playback removes the project entry and restores the usable demo entry'});await shell.screenshot({path:h.root+'/after-exit.png'});
 await start();assert.equal(await fs.readFile(path.join(exampleRoot,'my-note.txt'),'utf8'),'PRESERVE EXPLORATION');await finishByProgress();assert.equal((await fs.stat(exampleRoot)).isDirectory(),true,'Finish must preserve exploration');r.checks.push({name:'same project reused, exploration preserved, completed tutorial exits'});
 await h.closeNormally(shell);await launch();assert.equal(await active(),null);assert.equal((await h.invoke(shell,'demo.state',{})).projects.length,0);r.checks.push({name:'normal restart does not resurrect the exited demo'});
 const original=path.join(h.root,'original');await fs.mkdir(original);await fs.writeFile(path.join(original,'original.txt'),'ORIGINAL\n'+Array.from({length:100},(_,i)=>'Line '+i).join('\n'));await h.setPickDirectory(original);await h.closeNormally(shell);await launch();await shell.click('#pick-project');await h.until(async()=>await active()!==null,'original project');const originalId=await active();await shell.waitForSelector('#file-tree button[data-path="original.txt"]',{visible:true});await shell.click('#file-tree button[data-path="original.txt"]');let doc=await h.scope(s=>s.projectId===originalId&&s.relPath==='original.txt');await doc.page.click('#text-host .cm-content');await doc.page.keyboard.type('UNSAVED ORIGINAL ');const viewId=doc.scope.viewId;
 const entry=await h.openDemoHelp(shell);
 controls=await h.startLearning(shell,'annotation',entry);
 assert.equal(await active(),projectId);
 assert.equal((await h.invoke(shell,'demo.state',{projectId})).returnProjectId,originalId);
 await stop(originalId);
 assert.equal(await shell.$('#help-dialog[open], #demo-library[open]'),null,'the original editor is not covered after exit');
 doc=await h.scope(s=>s.projectId===originalId&&s.relPath==='original.txt');
 assert.equal(doc.scope.viewId,viewId);
 assert((await doc.page.$eval('#text-host .cm-content',node=>node.textContent)).includes('UNSAVED ORIGINAL '));
 assert(!(await fs.readFile(path.join(original,'original.txt'),'utf8')).includes('UNSAVED ORIGINAL '));
 r.checks.push({name:'Help reuses the demo project and ending restores the original live unsaved editor'});
 assert.equal((await fs.readdir(path.join(h.root,'examples'))).filter(name=>name.startsWith('Nozeli-demo-')).length,1);assert.deepEqual(r.errors,[]);await h.auditIsolation();await h.closeNormally(shell);r.ok=true;
}catch(e){r.failure=e.stack;console.log(r.failure);if(shell){await shell.screenshot({path:h.root+'/failure.png'}).catch(()=>{});console.log(await shell.evaluate(()=>document.body.innerText.slice(-2500)).catch(()=>null));}if(controls)console.log('CONTROLS',JSON.stringify(await h.invoke(controls,'workspace.bootstrap').catch(()=>null)));await h.cleanupAfterFailure();process.exitCode=1;}finally{await h.save();console.log(JSON.stringify({ok:r.ok,root:h.root,checks:r.checks,errors:r.errors,failure:r.failure},null,2));}
