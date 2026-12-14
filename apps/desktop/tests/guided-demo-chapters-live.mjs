import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {demoChapters} from '../src/domain/guided-demo.mjs';
import {createGuidedDemoHarness} from './guided-demo-live-helper.mjs';

process.env.NOZELI_TEST_BINARY ??= createRequire(import.meta.url)('electron');
process.env.NOZELI_GUIDED_DEMO_ROOT ??= await mkdtemp(path.join(tmpdir(),'nozeli-demo-chapters-'));
const h=await createGuidedDemoHarness({kind:'independent-chapters'}),{report}=h;
let shell,controls;
let discussionReplies;
const bootstrap=page=>h.invoke(page,'workspace.bootstrap');
const home='#start-demo-entry:enabled';
async function inspectHome(theme,width,height){
  await h.invoke(shell,'session.resize',{width,height});
  await h.invoke(shell,'settings.appearance.save',{theme,palette:'sage',font:'system',size:14});
  await shell.waitForFunction(({theme,width})=>document.documentElement.dataset.theme===theme&&Math.abs(innerWidth-width)<3&&document.querySelector('.guided-start-picture img')?.naturalWidth>0,{}, {theme,width});
  for(const [selector,name] of [['#start-page','home'],['#demo-library','library']]){
    if(name==='library')await shell.click(home);
    const box=await shell.$eval(selector,n=>({width:n.clientWidth,height:n.clientHeight,contents:n.scrollWidth,scroll:n.scrollHeight}));
    assert(box.width>0&&box.contents<=box.width,`${name} at ${width}: ${JSON.stringify(box)}`);
    if(width>=1200)assert(box.scroll<=box.height,`${name} should fit: ${JSON.stringify(box)}`);
    await h.capture(shell,`${name}-${theme}-${width}`,box);
  }
  assert.equal((await bootstrap(shell)).projectId,null,'browsing should not enter an example');
  await shell.keyboard.press('Escape');
  await shell.waitForSelector('#demo-library[open]',{hidden:true});
}
const play='[data-demo-control="play"]';
async function resumeOnce(hint,reading){
  await controls.waitForSelector(`${play}:enabled[aria-label="继续"]`);
  const paused=await h.until(async()=>{const {model}=await bootstrap(hint);return model?.paused&&model;},'paused reading');
  assert.equal(paused.key,reading.key);
  await shell.mouse.move(450,300,{steps:8});
  await new Promise(resolve=>setTimeout(resolve,350));
  assert.equal((await bootstrap(hint)).model.remainingMs,paused.remainingMs);
  await controls.click(play);
  await h.until(async()=>{
    const {model}=await bootstrap(hint);
    return model?.key===paused.key&&!model.paused&&model.remainingMs<paused.remainingMs;
  },'one continue click resumes the same countdown',5000);
  await shell.mouse.move(250,210,{steps:8});
}
async function playChapter(id,fromSettings=false){
  const chapter=demoChapters.find(item=>item.id===id);
  if(fromSettings){
    await shell.click('#open-settings');
    await shell.waitForSelector('#settings-dialog[open] #settings-open-demo',{visible:true});
    assert(await shell.$eval('#settings-open-demo',node=>{const b=node.getBoundingClientRect();return document.elementFromPoint(b.x+8,b.y+8)===node;}));
    await h.capture(shell,'settings-entry');
  }
  controls=await h.startLearning(shell,id,fromSettings?'#settings-open-demo':home);
  const {page:hint}=await h.scope(s=>s.role==='demo-hint');
  const first=(await bootstrap(controls)).model;
  assert.equal(first.stepIndex,0);
  assert(!report.chapters.some(item=>item.sessionId===first.sessionId));
  for(const [index,step] of chapter.steps.entries()){
    if(step.semantic==='ui.settings'){
      const provider=await h.until(async()=>{
        const {model}=await bootstrap(hint);
        return model?.phase==='reading'&&model.stepIndex===index&&model.targetLabel==='AI 连接与账号'&&model;
      },'provider explanation on real settings page');
      await shell.waitForSelector('#settings-dialog[open] #settings-provider[inert]',{visible:true});
      if(id==='settings'){
        await hint.waitForFunction(()=>document.getElementById('hint-phase').innerText.includes('自动继续'));
        await h.capture(shell,'settings-provider');await h.capture(hint,'settings-provider-hint');
        await controls.click(play);await resumeOnce(hint,provider);
      }
      await h.invoke(hint,'workspace.demoHint.dismiss',{key:provider.key});
      await shell.waitForSelector('#settings-dialog[open] #settings-models[inert]',{visible:true});
      await h.until(async()=>(await bootstrap(hint)).model?.targetLabel==='默认模型','model explanation on second page');
      if(id==='settings'){
        await hint.waitForFunction(()=>document.getElementById('hint-phase').innerText.includes('自动结束'));
        assert.equal(await hint.$eval('#hint-chip',node=>node.innerText),'1 / 1');
        await h.capture(shell,'settings-models');await h.capture(hint,'settings-models-hint');
      }
    }
    const reading=await h.until(async()=>{
      const value=await bootstrap(hint);
      return value.visible&&value.model?.phase==='reading'&&value.model.stepIndex===index&&value.model;
    },`${id} / ${step.id}: action and explanation`,30000);
    const model=(await bootstrap(controls)).model;
    assert.equal(model.sessionId,first.sessionId);
    assert.equal(model.chapterId,id);
    assert.equal(model.stepIndex,index);
    assert.equal(model.stepTotal,chapter.steps.length);
    assert.equal(reading.title,step.hintTitle);
    assert.equal(reading.stepTotal,chapter.steps.length);
    assert.equal(model.status,'playing');
    if(id==='workspace'){
      const region=step.semantic.slice('ui.map-'.length);
      assert.equal(await shell.$eval('[data-demo-guide-target]',n=>n.dataset.demoGuideTarget),region);
      if(index===0){
        await hint.waitForFunction(()=>document.getElementById('hint-phase').innerText.includes('自动继续'));
        assert.equal(await hint.$eval('#hint-dismiss',node=>node.innerText),'跳过等待');
        await h.capture(shell,fromSettings?'settings-workspace':'home-workspace');
        await controls.mouse.move(25,15);await shell.mouse.move(155,120,{steps:12});
      }
      if(index===1){await controls.click(play);await resumeOnce(hint,reading);}
      if(region==='conversation'){
        const {page}=await h.scope(s=>s.projectId===model.projectId&&s.kind==='conversation');
        await page.mouse.move(100,120,{steps:8});
        await h.until(async()=>(await bootstrap(hint)).model.remainingMs<reading.remainingMs-300,'moving over content keeps playing',3000);
        if(fromSettings){
          await page.focus('#composer');await page.keyboard.type('x');
          await controls.waitForSelector(`${play}:enabled[aria-label="继续"]`);
          assert.equal(await page.$eval('#composer',n=>n.value),'x');
          assert.equal((await h.invoke(shell,'demo.state',{projectId:model.projectId})).messages.length,0);
          await page.keyboard.press('Backspace');await resumeOnce(hint,reading);
        }
      }
    }
    if(id==='annotation'&&step.id==='discuss-followup'){
      const {projectId}=await bootstrap(shell);
      const {messages}=await h.invoke(shell,'demo.state',{projectId});
      const linked=messages.filter(m=>m.materialSources?.some(s=>s.annotationId)).map(m=>m.requestId);
      discussionReplies=messages.filter(m=>m.speaker==='agent'&&linked.includes(m.requestId));
      assert.equal(discussionReplies.length,2,'initial question and follow-up have separate original replies');
      assert.match(discussionReplies[0].text,/固定地点.*移动采样/,'first reply compares the two methods in the note');
      assert.match(discussionReplies[1].text,/样本太少.*平均值/,'the follow-up answers the sample-size question');
    }
    if(id==='drawing'&&index===0){
      const {projectId}=await bootstrap(shell);
      for(const reply of discussionReplies){
        const {ids}=await h.invoke(shell,'managed.timeline.request',{projectId,requestId:reply.requestId});
        assert.deepEqual(ids,[reply.id]);
        const {entry}=await h.invoke(shell,'managed.timeline.read',{projectId,id:reply.id});
        assert.deepEqual(entry,reply);
      }
      assert.deepEqual((await h.invoke(shell,'managed.timeline.page',{projectId})).entries,[]);
      assert.deepEqual((await h.invoke(shell,'demo.state',{projectId})).messages,[]);
    }
    if(id==='annotation'&&step.id==='discuss-create'){
      await h.capture(controls,'annotation-controls');await h.capture(hint,'annotation-hint');
    }
    report.checks.push({id,step:step.id});
    // The first two steps must advance on their own, including after a single resume.
    if(id!=='workspace'||index>1)await h.invoke(hint,'workspace.demoHint.dismiss',{key:reading.key});
  }
  await shell.waitForSelector(home,{visible:true});
  assert.equal((await bootstrap(shell)).projectId,null);
  assert(!(await bootstrap(controls)).visible);
  report.chapters.push({id,fromSettings,sessionId:first.sessionId});
  console.log('Completed',id);
}
try{
  console.log('EVIDENCE_ROOT='+h.root);
  await h.launch();({page:shell}=await h.scope(s=>s.role==='shell'));
  if(await shell.$eval('#configuration-setup',n=>n.open))await shell.click('#configuration-cancel');
  await shell.waitForSelector(home);
  await playChapter('workspace');
  await h.invoke(shell,'session.resize',{width:780,height:700});
  await playChapter('workspace',true);
  await inspectHome('light',390,740);
  await inspectHome('light',1280,800);
  await inspectHome('dark',1568,833);
  // Repeat split before opening a separate window: neither should inherit the previous layout.
  for(const id of ['annotation','drawing','review','split','split','window','materials','settings','markdown','learn'])await playChapter(id);
  await h.auditIsolation();assert.deepEqual(report.errors,[]);await h.closeNormally(shell);report.ok=true;
}catch(error){
  report.failure=error.stack;process.exitCode=1;
  if(shell)await h.capture(shell,'failure').catch(()=>{});
  if(controls)report.controlState=await bootstrap(controls).catch(()=>null);
  await h.cleanupAfterFailure();
}finally{
  await h.save();console.log(JSON.stringify({root:h.root,ok:report.ok,checks:report.checks.length,failure:report.failure,control:report.controlState?.model,errors:report.errors}));
}
