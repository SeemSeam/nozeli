import { contentToolForPage } from './native-content-tools.fixture.mjs';
import {prepareReading,waitForDesktopPage,waitForDocumentPage,waitForReadingProject} from './reading-setup.fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { cp, mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const source = path.resolve(import.meta.dirname, '..');
await mkdir(path.join(source, '.test-output'), {recursive:true});
const output = await mkdtemp(path.join(source, '.test-output', 'action-confirmation-'));
const root = path.join(output, 'app');
await mkdir(root);
for (const item of ['src', 'tools', 'assets', 'package.json']) await cp(path.join(source, item), path.join(root, item), { recursive: true });
await symlink(path.join(source, 'node_modules'), path.join(root, 'node_modules'), 'dir');
await symlink(path.join(source, 'vendor'), path.join(root, 'vendor'), 'dir');
const build = spawn(process.execPath, [path.join(root, 'tools/build-renderer.mjs')], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
let buildLog = '';
build.stdout.on('data', chunk => { buildLog += chunk; }); build.stderr.on('data', chunk => { buildLog += chunk; });
assert.equal(await new Promise(resolve => build.once('exit', resolve)), 0, buildLog);
const project = path.join(output, 'project');
await mkdir(project);
await writeFile(path.join(project, 'sample.md'), '# Confirm me\n\nKeep this source.\n');
await writeFile(path.join(project, 'other.md'), '# Other\n');
const port = await new Promise(resolve => { const server = net.createServer(); server.listen(0, '127.0.0.1', () => { const p = server.address().port; server.close(() => resolve(p)); }); });
const require = createRequire(import.meta.url), ozone = process.env.NOZELI_OZONE || 'wayland';
const config = path.join(output, 'config');
const child = spawn(require('electron'), ['--ozone-platform=' + ozone, path.join(root, 'src/main/main.cjs')], { cwd: root, env: { ...process.env, NOZELI_TEST_INSTANCE: '1', NOZELI_CONFIG_ROOT: config, NOZELI_USER_DATA: path.join(config, 'desktop'), NOZELI_TEST_PICK: project, NOZELI_DEBUG_PORT: String(port), NOZELI_AGENT_FIXTURE: '1', NOZELI_HIDDEN: ozone === 'headless' ? '1' : '0', NOZELI_OZONE: ozone }, stdio: ['ignore', 'pipe', 'pipe'] });
const exited = new Promise(resolve => child.once('exit', resolve));
let log = '', browser, page;
child.stdout.on('data', chunk => { log += chunk; }); child.stderr.on('data', chunk => { log += chunk; });
const checks = [];
try {
  const deadline = Date.now() + 25000;
  for (;;) { if (child.exitCode !== null || child.signalCode) throw new Error(log); try { if ((await fetch('http://127.0.0.1:' + port + '/json/version')).ok) break; } catch {} if (Date.now() > deadline) throw new Error('Startup timeout: ' + log); await new Promise(resolve => setTimeout(resolve, 100)); }
  browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:' + port, defaultViewport:null });
  const shell = await waitForDesktopPage(browser);
  await prepareReading(shell);
  const launch = '#start-page .guided-start-actions';
  await shell.waitForSelector(launch, {visible:true});
  assert.deepEqual(await shell.$$eval(launch+' button',buttons=>buttons.map(n=>n.textContent)),['打开本地项目','体验演示']);
  const choices=await shell.$$('.guided-start-features button');
  assert.equal(choices.length,4);
  for(const choice of choices){
    await choice.click();
    const label=await choice.$eval('strong',node=>node.textContent);
    await shell.waitForFunction(label=>{const image=document.querySelector('.guided-start-picture img');return image.alt.startsWith(label)&&image.complete&&image.naturalWidth>0;},{},label);
    assert.equal(await choice.evaluate(n=>n.getAttribute('aria-pressed')),'true');
  }
  await shell.click('.guided-start-picture');
  await shell.click('.guided-start-viewer[open] nav button:last-child');
  assert.equal(await shell.$eval('.guided-start-image-scroll img',n=>n.width),1536);
  await shell.keyboard.press('Escape');
  await shell.waitForSelector('.guided-start-viewer[open]',{hidden:true});
  await shell.bringToFront();
  await shell.click('#start-page .guided-start-ideals');
  await shell.waitForFunction(()=>document.hasFocus()&&document.visibilityState==='visible'&&!document.querySelector(':modal'));
  await shell.focus('#start-demo-entry');
  await shell.waitForFunction(()=>document.activeElement?.id==='start-demo-entry');
  await shell.keyboard.press('Enter');
  await shell.waitForSelector('#demo-library[open] [data-demo-chapter="learn"]',{visible:true});
  await shell.keyboard.press('Escape');
  await shell.waitForSelector('#start-demo-entry:focus');
  await shell.keyboard.down('Shift');await shell.keyboard.press('Tab');await shell.keyboard.up('Shift');
  await shell.waitForSelector(launch+' .guided-start-primary:focus',{timeout:3000}).catch(async error=>{
    throw Error(JSON.stringify(await shell.evaluate(()=>({active:document.activeElement?.outerHTML.slice(0,220),focused:document.hasFocus(),modal:document.querySelector(':modal')?.id}))),{cause:error});
  });
  await shell.keyboard.press('Enter');
  const projectId = await waitForReadingProject(shell, project);
  await shell.waitForSelector('[data-start-browse]',{visible:true});
  assert.equal(await shell.$$eval('.guided-start-project .guided-start-actions button',buttons=>buttons.filter(n=>n.getClientRects().length).length),1);
  await shell.click('[data-start-browse]');await shell.waitForFunction(()=>document.activeElement?.id==='file-filter');
  checks.push('welcome actions are keyboard accessible; empty project leads to the file filter');
  // The project activation refresh may replace the virtual row after focus.
  await shell.locator('#file-tree button[data-path="sample.md"]').click();
  page = await waitForDocumentPage(browser,projectId,'sample.md');
  await page.waitForSelector('#text-preview p',{visible:true});
  const original = '# Confirm me\n\nKeep this source.\n';
  assert.equal(await readFile(path.join(project,'sample.md'),'utf8'),original);
  await contentToolForPage(page, ['history', 'compareFile']);
  await page.waitForSelector('#beside-dialog[open] #beside-file option[value="other.md"]');
  assert.deepEqual(await page.select('#beside-file', 'other.md'),['other.md']);
  await page.locator('#beside-open').click();
  await page.waitForSelector('#documents.dual #secondary-pane:not([hidden])',{visible:true,timeout:10000}).catch(async error=>{
    const state=await page.evaluate(()=>({dialog:document.querySelector('#beside-dialog').open,status:document.querySelector('#beside-status').textContent,focused:document.activeElement?.id,selected:document.querySelector('#beside-file').value,viewport:[innerWidth,innerHeight]}));
    throw Error('Comparison did not open: '+JSON.stringify(state),{cause:error});
  });
  assert.equal(await page.$eval('#secondary-path',node=>node.textContent),'other.md');
  await page.waitForSelector('#secondary-close',{visible:true});
  await page.click('#secondary-close');
  await page.waitForSelector('#secondary-pane[hidden]');
  assert.equal(await page.$('#action-confirmation[open]'),null);
  assert.equal(await readFile(path.join(project,'other.md'),'utf8'),'# Other\n');
  checks.push('read-only comparison closes without confirmation or modifying the comparison source');
  const id=await page.evaluate(()=>window.__workspaceScope.viewId);
  const closed=new Promise(resolve=>page.once('close',resolve));
  await page.click('#close-subject');
  await shell.waitForFunction(async(projectId,id)=>!(await nozeli.invoke('workspace.snapshot',{projectId})).value.layout.views[id],{timeout:10000},projectId,id);
  let closeTimer;
  try{await Promise.race([closed,new Promise((_,reject)=>{closeTimer=setTimeout(()=>reject(Error('clean surface remained open')),5000);})]);}finally{clearTimeout(closeTimer);}
  assert(page.isClosed());
  assert.equal(await readFile(path.join(project,'sample.md'),'utf8'),original);
  checks.push('clean surface closes through native workspace without confirmation or changing source');
  console.log(JSON.stringify({ output, checks })); await writeFile(path.join(output, 'report.json'), JSON.stringify({ checks }, null, 2));
} finally { await browser?.disconnect(); if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM'); let timer; const stopped = await Promise.race([exited.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 3000); })]); clearTimeout(timer); if (!stopped) { child.kill('SIGKILL'); await exited; } }
