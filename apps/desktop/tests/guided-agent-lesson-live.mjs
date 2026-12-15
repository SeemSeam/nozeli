// Live evidence: the demo library autoplays each isolated example before practice;
// 关于与帮助 runs both in sequence. Verify the fixed management
// reply and the local skill-import view (source → scan → explicit
// analysis → per-role grant → install kept separate from project enable), keep the
// installed skill unusable until the explicit project enable, answer the first
// explicit use from a fixed offline sample, reset honestly, never touch the real
// skill store or start models/network, and leave the app closing normally with
// exit 0. Usage: node apps/desktop/tests/guided-agent-lesson-live.mjs
// (Linux-only live evidence; see guided-demo-live-helper.mjs for isolation.)
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createGuidedDemoHarness} from './guided-demo-live-helper.mjs';

process.env.NOZELI_TEST_BINARY ??= (await import('node:module')).createRequire(import.meta.url)('electron');
process.env.NOZELI_GUIDED_DEMO_ROOT ??= await fs.mkdtemp(path.join((await import('node:os')).tmpdir(), 'nozeli-agent-lesson-'));
const harness = await createGuidedDemoHarness({kind: 'agent-lesson'});
const {report} = harness;
let shell;
console.log('EVIDENCE_ROOT=' + harness.root);
const mark = (name, evidence = {}) => report.checks.push({name, ...evidence});
const settle = ms => new Promise(resolve => setTimeout(resolve, ms));

const DIALOG = '#guided-agent-lesson';
const library = '#demo-library';
const adminLauncher = `${library} [data-agent-lesson="admin"]`;
const migrationLauncher = `${library} [data-agent-lesson="migration"]`;
const helpLauncher = '#help-dialog[open] [data-agent-lesson]';
const skills = `${DIALOG} [data-agent-lesson-skill]`;
const action = key => `${DIALOG} [data-agent-lesson-action="${key}"]`;
const input = key => `${DIALOG} [data-agent-lesson-input="${key}"]`;
const sources = `${DIALOG} [data-import-action="sources"]`;
const storeAction = async key => {
  const selector = `${DIALOG} [data-import-action="${key}"]`;
  await shell.waitForSelector(selector + ':not([disabled])', {visible: true});
  await shell.click(selector);
};
const dialogText = () => shell.$eval(DIALOG, node => node.innerText);
const dialogOpen = () => shell.$eval(DIALOG, node => node.open === true);
const focusIs = selector => shell.evaluate(selector => document.activeElement === document.querySelector(selector), selector);
const realSkillStore = () => harness.invoke(shell, 'store.imports.list', {}); // read-only app query, never a scan or install
const realStoreFile = path.join(harness.root, 'config', 'desktop', 'local-skill-imports.json');
const realStoreFileState = async () => fs.access(realStoreFile).then(() => 'present', error => error.code);

const control=key=>`${DIALOG} [data-lesson-control="${key}"]`;
async function watchLesson(mode){
  const player=`${DIALOG} .lesson-player`,seek=`${player} input[type=range]`;
  const admin=mode==='admin';
  const at=async index=>shell.waitForFunction((selector,index)=>{
    const node=document.querySelector(selector);
    return Number(node.value)===index&&node.getAttribute('aria-valuetext')?.startsWith(`${index+1} / `);
  },{},seek,index);
  await at(0);
  assert.equal(await shell.$eval(control('play'),node=>node.innerText),'暂停');
  await shell.hover(`${DIALOG} .lesson-body`);
  await at(1);
  await shell.click(control('play'));
  assert.equal(await shell.$eval(control('play'),node=>node.innerText),'继续');
  if(admin){
    assert.match(await shell.$eval(input('admin'),node=>node.value),/全局配置和模型状态/);
    assert.doesNotMatch(await dialogText(),/全局助手（离线固定回复）/);
  }else assert(await shell.$eval(`${DIALOG} [data-import-source="lesson-drafts"]`,node=>node.checked));
  await harness.capture(shell,`watch-${mode}-paused`);
  await shell.click(control('play'));
  await at(2);
  await shell.click(control('play'));
  await shell.click(control('previous'));await at(1);
  await shell.focus(seek);await shell.keyboard.press('End');
  const last=Number(await shell.$eval(seek,node=>node.max));
  await at(last);
  assert.match(await dialogText(),admin?/全局助手（离线固定回复）/:/试验组平均用时比对照组短/);
  await harness.capture(shell,`watch-${mode}-result`);
  await shell.click(control('play'));
  await shell.waitForFunction(s=>document.querySelector(s).innerText==='重播',{},control('play'));
  await shell.click(control('play'));await at(0);
  assert.equal(await shell.$(`${DIALOG} .lesson-message`),null);
  if(!admin){
    for(let i=1;i<last;i++){
      await shell.click(control('next'));await at(i);
      assert(await shell.$eval(`${DIALOG} [data-lesson-target]`,node=>{
        const box=node.getBoundingClientRect(),body=node.closest('.lesson-body').getBoundingClientRect();
        return box.height>0&&box.top>=body.top-1&&box.bottom<=body.bottom+1;
      }),`migration ${i}: highlighted operation visible`);
      if(i===3||i===4||i===6)await harness.capture(shell,`watch-migration-${i}`);
    }
  }
  await shell.click(control('practice'));
  await shell.waitForSelector(player,{hidden:true});
  mark(`${mode}: automatic advance, pause, single resume, rewind, seek, end, replay and clean practice`);
}

async function openLesson(launcher, mode) {
  await shell.waitForSelector(launcher, {visible: true});
  await shell.click(launcher);
  await harness.until(dialogOpen, `${mode} opens`);
  const warning = await shell.$eval(`${DIALOG} [data-agent-lesson-offline]`, node => node.innerText);
  assert.match(warning, /离线.*不连接模型/);
  assert.match(warning, mode === 'admin' ? /不读取或修改本机配置/ : /不扫描本机.*不安装/);
  const parent = mode === 'combined' ? '#help-dialog' : library;
  assert(await shell.$eval(parent, node => node.open), `${parent} must stay open beneath the lesson`);
  assert.equal(await shell.$('#settings-dialog[open]'), null, 'lessons do not open settings');
  assert.equal(await shell.$eval(action('close'), node => node.innerText.trim()), mode === 'combined' ? '返回帮助' : '返回目录');
  if(mode!=='combined')await watchLesson(mode);
  await checkStart(mode);
  await harness.capture(shell, `lesson-open-${mode}`, {launcher});
}

async function checkStart(mode) {
  const migrationOnly = mode === 'migration';
  assert(await focusIs(migrationOnly ? sources : input('admin')), `${mode}: focus begins at the first exercise`);
  const text = await dialogText();
  if (migrationOnly) {
    assert.doesNotMatch(text, /管理对话|发送给全局助手|查看配置/);
    assert.match(text, /资源商店.*发现.*技能/);
  }
  if (mode === 'admin') assert.doesNotMatch(text, /技能移植|试用技能|资源商店/);
  if (mode === 'combined') assert.match(text, /管理助手与技能移植/);
  await shell.waitForSelector(migrationOnly ? input('admin') : action('migration'), {hidden: true});
  await shell.waitForSelector(input('use'), {hidden: true});
  for (const key of ['admin','use']) assert.equal(await shell.$eval(input(key), node => node.value), '');
  assert.deepEqual(await shell.$$eval(`${DIALOG} [data-import-action]`, nodes => nodes.map(node => node.dataset.importAction)), migrationOnly ? ['sources'] : [], 'no previous imports');
  assert.equal(await shell.$(`${DIALOG} .lesson-message`), null, 'no previous conversation');
  assert.deepEqual(await shell.$$eval(`${skills} option`, nodes => nodes.map(node => node.value)), [''], 'no prior project enablement');
}

async function restartLesson(mode) {
  await shell.click(action('restart'));
  await checkStart(mode);
  await harness.capture(shell, `lesson-after-restart-${mode}`);
  mark(`${mode}: restart clears drafts and grants and restores the correct first step`);
}

async function closeLesson(launcher, escape = false) {
  if (escape) await shell.keyboard.press('Escape');
  else await shell.click(action('close'));
  await harness.until(async () => !(await dialogOpen()) && await focusIs(launcher), `close restores focus to ${launcher}`);
  assert(await shell.$eval(launcher, node => node.closest('dialog').open), 'only the lesson closes');
  mark(`lesson ${escape ? 'Escape' : 'close'} restores ${launcher}`);
}

async function insertNewline() {
  await shell.keyboard.down('Shift');
  await shell.keyboard.press('Enter');
  await shell.keyboard.up('Shift');
}

async function exerciseAdmin(mode) {
  // Explicit send in the management exercise: typing alone must not send anything.
  assert(await shell.$eval(action('admin-send'), node => node.disabled));
  if (mode === 'admin') {
    await shell.click(action('config'));
    assert(await focusIs(input('admin')));
    assert.match(await shell.$eval(input('admin'), node => node.value), /全局配置和模型状态.*只读/);
  }
  await shell.type(input('admin'), '请列出需要核对的配置');
  await insertNewline();
  assert.match(await shell.$eval(input('admin'), node => node.value), /请列出需要核对的配置\n$/, 'Shift+Enter edits the draft');
  const beforeAdminSend = await dialogText();
  await settle(700);
  assert.equal(await dialogText(), beforeAdminSend, 'typing in the management composer must not send by itself');
  assert.doesNotMatch(beforeAdminSend, /离线固定回复/);
  if (mode === 'admin') await shell.keyboard.press('Enter');
  else await shell.click(action('admin-send'));
  const adminReply = await harness.until(async () => {
    const text = await dialogText();
    return text.includes('离线固定回复') ? text : null;
  }, 'fixed offline management reply appears only after the explicit send');
  report.adminReplySample = adminReply.slice(-400);
  assert.match(adminReply, /不读取当前项目材料/);
  assert.match(adminReply, /全局助手（离线固定回复）/);
  assert.match(adminReply, /默认模型.*确认/);
  assert.equal(await shell.$eval(input('admin'), node => node.value), '');
  if (mode === 'admin') {
    assert.doesNotMatch(adminReply, /技能移植|试用技能|资源商店/);
    assert(await focusIs(action('restart')));
  } else assert(await focusIs(action('migration')));
  mark(`${mode}: explicit admin send receives a fixed offline reply`, {replyTail: adminReply.slice(-160)});
}

async function exerciseMigration(mode) {
  // Skill migration inside the lesson reuses the local skill-import controls.
  if (mode === 'combined') {
    assert(await focusIs(action('migration')));
    await shell.keyboard.press('Enter');
  }
  assert(await focusIs(sources));
  assert.match(await shell.$eval(sources, node => node.innerText), /模拟/);
  await storeAction('sources');
  await shell.waitForSelector(`${DIALOG} [data-import-source]`, {visible: true});
  assert.match(await shell.$eval(`${DIALOG} [data-import-action="scan"]`, node => node.innerText), /模拟/);
  const sourceIds = await shell.$$eval(`${DIALOG} [data-import-source]`, nodes => nodes.map(node => node.dataset.importSource));
  report.lessonSources = sourceIds;
  if (mode === 'migration') {
    await shell.click(`${DIALOG} [data-import-source="lesson-archive"]`);
    await storeAction('scan');
    assert(await shell.$eval(`${DIALOG} [data-import-analysis-candidate]`, node => node.disabled));
    assert(await shell.$eval(`${DIALOG} [data-import-action="analyze"]`, node => node.disabled));
    assert(await focusIs(`${DIALOG} [data-import-action="editSources"]`));
    await storeAction('editSources');
  }
  await shell.click(`${DIALOG} [data-import-source]`);
  await storeAction('scan');
  const candidateId = await harness.until(async () => shell.$eval(`${DIALOG} [data-import-analysis-candidate]:not(:disabled)`, node => node.dataset.importAnalysisCandidate), 'scan lists analysable candidates');
  assert(await shell.$eval(`${DIALOG} [data-import-action="analyze"]`, node => node.disabled), 'analysis must wait for an explicit candidate choice');
  assert.match(await dialogText(), /实际导入时：.*SKILL\.md.*来源.*兼容性.*不发送内容/, 'explain real analysis scope before consent');
  await shell.click(`${DIALOG} [data-import-analysis-candidate]:not(:disabled)`);
  await storeAction('analyze');
  await shell.waitForSelector(`${DIALOG} [data-import-candidate]`, {visible: true});
  assert(await focusIs(`${DIALOG} [data-import-candidate]`));
  assert.match(await dialogText(), /模拟分析完成.*未向模型发送/);
  assert.doesNotMatch(await dialogText(), /本次分析已发送|安装的正是/);
  await harness.capture(shell, `lesson-analysis-proposal-${mode}`, {candidateId});
  const preview = `${DIALOG} fieldset:has(> label > [data-import-candidate]) > details`;
  const summaries = await shell.$$(`${preview} > summary`);
  assert.equal(summaries.length, 2, 'both the original and proposed text can be inspected');
  for (const summary of summaries) await summary.click();
  for (const text of await shell.$$eval(`${preview} > pre`, nodes => nodes.map(node => node.innerText))) assert.match(text,/先用一句话概括材料/);

  // Grant roles before the simulated install. Project enablement comes later.
  assert(await shell.$eval(`${DIALOG} [data-import-action="install"]`,node=>node.disabled));
  await shell.click(`${DIALOG} [data-import-candidate="${candidateId}"]`);
  assert(await shell.$eval(`${DIALOG} [data-import-action="install"]`,node=>node.disabled),'checking install is not role authorization');
  const role = mode === 'migration' ? 'frontdesk' : 'orchestrator';
  const grant = `${DIALOG} fieldset:has(> label > [data-import-candidate="${candidateId}"]) [data-import-role="${role}"]`;
  await shell.click(grant);
  if (mode === 'migration') {
    const candidate = `${DIALOG} [data-import-candidate="${candidateId}"]`;
    await shell.click(candidate);
    await shell.click(candidate);
    assert(await shell.$eval(grant, node => !node.checked), 'removing a skill revokes its role grant');
    assert(await shell.$eval(`${DIALOG} [data-import-action="install"]`, node => node.disabled));
    await shell.click(grant);
  }
  const roleGranted = await shell.$eval(`${grant}:checked`, node => node.dataset.importRole);
  report.lessonRole = roleGranted;
  assert.equal(await shell.$(`${DIALOG} [data-import-enable]`), null, 'project enablement must be a separate decision');
  await storeAction('install');
  await shell.waitForSelector(`${DIALOG} [data-import-action="enable"]:enabled`, {visible: true});
  assert(await focusIs(`${DIALOG} [data-import-action="enable"]`));
  assert.match(await dialogText(), /模拟安装完成/);
  assert.deepEqual(await shell.$$eval(`${DIALOG} [data-import-action="enable"]`, nodes => nodes.map(node => node.dataset.role)), [roleGranted], 'only granted roles may be enabled');
  mark(`${mode}: source, scan, explicit analysis, role grant and install run inside the lesson`, {sourceIds, candidateId, roleGranted});

  // No use until the explicit project enable: the use composer cannot run yet.
  const blocked = await shell.evaluate(() => {
    const dialog = document.querySelector('#guided-agent-lesson');
    const send = dialog?.querySelector('[data-agent-lesson-action="use-send"]');
    const skill = dialog?.querySelector('[data-agent-lesson-skill]');
    return {sendDisabled: send ? send.disabled : null, skillOptions: skill ? skill.options.length : null};
  });
  report.useBlocked = blocked;
  assert.deepEqual(blocked, {sendDisabled: true, skillOptions: 1}, 'before project enable only the placeholder is available');
  await shell.waitForSelector(input('use'), {hidden: true});
  await harness.capture(shell, `lesson-use-blocked-before-enable-${mode}`);

  // The explicit project enable is its own step in the reused store controls.
  await storeAction('enable');
  await shell.waitForSelector(skills, {visible: true});
  assert(await focusIs(skills));
  assert.match(await dialogText(), /本次发送使用的技能.*仅用于这次发送/s);
  const skillValue = await shell.$eval(skills, node => node.options[1].value);
  assert.equal(skillValue.split('::')[1], roleGranted);
  if (mode === 'migration') {
    await shell.select(skills, skillValue);
    await storeAction('disable');
    await shell.waitForSelector(skills, {hidden: true});
    await storeAction('enable');
    await shell.waitForSelector(skills, {visible: true});
    assert.equal(await shell.$eval(skills, node => node.value), '', 're-enabling requires a fresh selection');
  }
  mark(`${mode}: explicit enable makes the authorized skill selectable`, {skillValue});

  // First explicit use: typing alone must still not send anything.
  if (mode === 'combined') await shell.select(skills, skillValue);
  await shell.type(input('use'), '请概括试验组和对照组的用时差异');
  await insertNewline();
  assert.match(await shell.$eval(input('use'), node => node.value), /\n$/);
  if (mode === 'migration') {
    assert(await shell.$eval(action('use-send'), node => node.disabled), 'text without a skill choice cannot send');
    await shell.select(skills, skillValue);
  }
  const beforeUseSend = await dialogText();
  await settle(700);
  assert.equal(await dialogText(), beforeUseSend, 'typing in the use composer must not send by itself');
  assert.doesNotMatch(beforeUseSend, /离线样例输出）/);
  if (mode === 'migration') {
    await shell.focus(input('use'));
    await shell.keyboard.press('Enter');
  } else {
    assert.match(await shell.$eval(action('use-send'), node => node.innerText), /提交任务/);
    await shell.keyboard.press('Enter');
    assert(await focusIs(input('use')), 'Enter cannot arm the background submit button');
    assert.doesNotMatch(await dialogText(), /离线样例输出）/, 'Enter cannot submit a background task');
    await shell.click(action('use-send'));
  }
  const useReply = await harness.until(async () => {
    const text = await dialogText();
    return text.includes('离线样例输出）') ? text : null;
  }, 'fixed offline use sample appears only after the first explicit use');
  report.useReplySample = useReply.slice(-400);
  assert.match(useReply, /示例文献速读.*离线样例输出/s);
  assert.match(useReply, /短 2 分钟/);
  assert.equal(await shell.$eval(skills, node => node.value), '', 'skill selection is consumed by this send');
  assert(await shell.$eval(action('use-send'), node => node.disabled), 'the first use cannot be sent twice');
  assert(await focusIs(action('restart')));
  if (mode === 'migration') assert.doesNotMatch(useReply, /管理对话|发送给全局助手|第三步/);
  else assert.match(useReply, /后台任务 · 主控技能/);
  mark(`${mode}: first explicit use answers from the fixed offline sample`, {replyTail: useReply.slice(-160)});
  await harness.capture(shell, `lesson-use-reply-${mode}`);
  // The elective is a simulation: the real store stays empty and unpersisted.
  assert.deepEqual(await realSkillStore(), [], 'the lesson must not install into the real skill store');
  assert.equal(await realStoreFileState(), 'ENOENT', 'the lesson must not persist a real skill store file');
}

try {
  await harness.launch();
  ({page:shell}=await harness.scope(scope=>scope.role==='shell','lesson shell'));
  if (await shell.$eval('#configuration-setup', element => element.open).catch(() => false)) await shell.click('#configuration-cancel');
  assert.deepEqual(await realSkillStore(), [], 'real skill store must start empty');
  assert.equal(await realStoreFileState(), 'ENOENT', 'no real skill store file may exist');

  await shell.waitForSelector('#start-demo-entry', {visible: true});
  assert.equal(await shell.$('#start-page [data-agent-lesson=""]'), null, 'no combined lesson on the start page');
  await shell.click('#start-demo-entry');
  await shell.waitForSelector(`${library}[open]`, {visible: true});
  assert.equal(await shell.$(`${library} [data-agent-lesson=""]`), null, 'combined lesson is available through Help only');
  await harness.capture(shell, 'lesson-launcher-library');

  await openLesson(adminLauncher, 'admin');
  await exerciseAdmin('admin');
  await restartLesson('admin');
  await shell.type(input('admin'), '仅属于管理助手的草稿');
  await closeLesson(adminLauncher);

  await openLesson(migrationLauncher, 'migration');
  await exerciseMigration('migration');
  await restartLesson('migration');
  await closeLesson(migrationLauncher, true);
  await shell.keyboard.press('Escape');
  await shell.waitForSelector(library, {hidden: true});
  assert(await focusIs('#start-demo-entry'), 'the next Escape closes the library and restores the homepage launcher');
  mark('Escape closes one dialog at a time');

  // The combined elective stays over Help; both close paths return to its launcher.
  await shell.locator('#open-help').click();
  await openLesson(helpLauncher, 'combined');
  report.bannerSample = (await dialogText()).split('\n').slice(0, 3);
  await exerciseAdmin('combined');
  await exerciseMigration('combined');
  await restartLesson('combined');
  await closeLesson(helpLauncher);
  await shell.click(helpLauncher);
  await harness.until(dialogOpen, 'combined lesson reopens after reset');
  await checkStart('combined');
  await closeLesson(helpLauncher, true);
  await shell.keyboard.press('Escape');
  await shell.waitForSelector('#help-dialog[open]', {hidden: true});
  await harness.until(() => focusIs('#open-help'), 'Escape returns from Help to the rail');
  assert.equal(await shell.$('#settings-dialog[open], #demo-library[open]'), null);
  mark('combined lesson returns to Help; the next Escape restores the rail launcher');
  assert.equal(await shell.$$eval(DIALOG, nodes => nodes.length), 1, 'all three entrances reuse the same dialog');

  await harness.auditIsolation();
  assert.deepEqual(report.errors, [], 'renderer errors occurred');
  await harness.closeNormally(shell);
  report.ok = true;
} catch (error) {
  report.failure = error.stack || String(error);
  console.log(report.failure);
  if (shell) {
    await shell.screenshot({path: path.join(harness.root, 'failure.png')}).catch(() => {});
    report.visible = await shell.evaluate(() => document.querySelector('#guided-agent-lesson')?.innerText.slice(-4000) ?? document.body.innerText.slice(-4000)).catch(() => null);
  }
  await harness.auditIsolation().catch(error => report.auditFailure = String(error));
  await harness.cleanupAfterFailure();
  process.exitCode = 1;
} finally {
  await harness.save();
  console.log(JSON.stringify({ok: report.ok, root: harness.root, checks: report.checks, errors: report.errors, failure: report.failure}, null, 2));
}
