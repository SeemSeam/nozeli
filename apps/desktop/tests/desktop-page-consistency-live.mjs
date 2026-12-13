// From apps/desktop after build:renderer:
// NOZELI_OZONE=x11 xvfb-run -a node tests/desktop-page-consistency-live.mjs
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import {prepareReading, waitForDesktopPage, waitForDocumentPage} from './reading-setup.fixture.mjs';
import {activateReadingProject, checkReadingWindow, presented, readingLaunch, waitForReadingViewport, windows, windowsReadingEnv} from './native-reading.fixture.mjs';
import {quitMacTest} from './macos-quit.fixture.mjs';
import {contentToolForPage, documentLayoutAction} from './native-content-tools.fixture.mjs';

const root = path.resolve(import.meta.dirname, '..');
const out = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'nozeli-page-consistency-'));
console.log('Evidence:', out);
const project = path.join(out, 'project'), home = path.join(out, 'home'), config = path.join(windows ? out : home, '.Nozeli');
const md = 'notes.md', code = 'layout-' + 'long-unbroken-filename-'.repeat(7) + 'sample.py';
const image = 'methods.png', pdf = 'paper.pdf';
const sources = new Map([
  [md, Buffer.from('# Field notes\n\nA short **reading** sample.\n')],
  [code, Buffer.from('def sample_width(columns):\n    return sum(columns)\n')],
]);
for (const name of [image, pdf]) sources.set(name, await fs.readFile(path.join(root, 'assets/guided-demo', name)));
await fs.mkdir(project);
if (!windows) await fs.mkdir(home);
for (const [name, bytes] of sources) await fs.writeFile(path.join(project, name), bytes);

const server = net.createServer().listen(0, '127.0.0.1');
await once(server, 'listening');
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const env = windows ? windowsReadingEnv(config) : {
  HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'),
  XDG_CACHE_HOME: path.join(home, '.cache'), XDG_STATE_HOME: path.join(home, '.local/state'), NOZELI_TEST_INSTANCE: '1',
  NOZELI_CONFIG_ROOT: config, NOZELI_USER_DATA: path.join(config, 'desktop'), NOZELI_HIDDEN: '0'};
Object.assign(env, {NOZELI_TEST_PICK: project, NOZELI_DEBUG_PORT: String(port)});
if (!windows) for (const key of ['PATH','LANG','LC_ALL','DISPLAY','XAUTHORITY','WAYLAND_DISPLAY','XDG_RUNTIME_DIR','SystemRoot','TEMP','TMP']) {
  if (process.env[key]) env[key] = process.env[key];
}
const mac = process.platform === 'darwin';
if (process.platform === 'linux') env.NOZELI_OZONE = process.env.NOZELI_OZONE || 'x11';
const {executable, args} = readingLaunch(root, {ozone:env.NOZELI_OZONE, inspectMac:true});
const child = spawn(executable, args, {cwd: root, env, stdio: ['ignore','ignore','pipe']});
const exit = once(child, 'exit');
let browser, shell, projectId, log = '';
child.stderr.on('data', chunk => { log = mac ? log + chunk : (log + chunk).slice(-3000); });
const errors = [], seen = new WeakSet();
function watch(page) {
  if (!seen.has(page)) page.on('pageerror', error => errors.push(error.message));
  seen.add(page);
}
async function call(op, payload = {}) {
  const result = await shell.evaluate((op, payload) => window.nozeli.invoke(op, payload), op, payload);
  assert(result.ok, `${op}: ${result.error?.message}`);
  return result.value;
}

async function documentPage(name, click = true) {
  if (click) {
    await shell.click(`#file-tree button[data-path="${name}"]`);
    if (await shell.$('#app.drawer-files-open')) await shell.click('#file-toggle');
  }
  const page = await waitForDocumentPage(browser, projectId, name);
  watch(page);
  await waitForReadingViewport(shell, page, name, {saved:true});
  // First mount and reactivation can both predate the final native bounds.
  // Zoom must be measured against a page fitted to this pane, not the previous one.
  // Fit sizes the bordered page box to the pane's content box less the viewer's
  // inset, and the canvas fills that box's content box. Compare the page box, not
  // the bare canvas: its border is 1 CSS px at 100% scale but snaps to 0.667 px at
  // a fractional scale, which would otherwise move the bare canvas by a pixel.
  if (name === pdf) {
    await page.waitForSelector('#pdf-host .pdf-page .textLayer');
    await contentToolForPage(page, ['fit']);
    await page.waitForFunction(() => {
      const host = document.querySelector('#pdf-host'), css = getComputedStyle(host);
      const wrap = host.querySelector('.pdf-page'), box = getComputedStyle(wrap), canvas = wrap.querySelector('canvas');
      const available = host.parentElement.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
      const sheet = wrap.getBoundingClientRect().width, inner = sheet - parseFloat(box.borderLeftWidth) - parseFloat(box.borderRightWidth);
      return host.querySelector('.textLayer') && Math.abs(sheet - available) <= 3 && Math.abs(canvas.getBoundingClientRect().width - inner) <= 1;
    });
  }
  return page;
}

// Document chrome lives inside its WebContentsView; the empty project workspace
// owns its chrome in the shell. Use each pane's inner edges, never screen X/Y.
async function measure({empty, required}) {
  await document.fonts.ready;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const pane = document.querySelector(empty ? '.workspace-pane.is-focused' : '#primary-pane');
  const bar = pane.querySelector(':scope > .workspace-pane-header');
  const title = bar.querySelector('.workspace-pane-title');
  const body = pane.querySelector(empty ? '.workspace-pane-empty' : '#reader-scroll');
  const box = pane.getBoundingClientRect(), row = bar.getBoundingClientRect();
  const left = box.left + pane.clientLeft, right = left + pane.clientWidth, top = box.top + pane.clientTop;
  const visible = node => node.checkVisibility({opacityProperty: true, visibilityProperty: true});
  const problems = [];
  const check = (ok, message) => { if (!ok) problems.push(message); };
  const headers = (empty ? pane : document.querySelector('#reader')).querySelectorAll('.workspace-pane-header,.reader-bar,.desk-header');
  check([...headers].filter(visible).length === 1, 'duplicate or missing header');
  check(row.height > 0 && Math.abs(row.left-left) <= 1 && Math.abs(row.right-right) <= 1 && Math.abs(row.top-top) <= 1, 'header detached from pane');
  check(row.left >= -1 && row.right <= innerWidth+1 && row.top >= -1 && row.bottom <= innerHeight+1, 'header outside viewport');
  check(bar.scrollWidth <= bar.clientWidth+1 && bar.scrollHeight <= bar.clientHeight+1 && document.documentElement.scrollWidth <= innerWidth+1, 'chrome overflow');
  check(Math.abs(body.getBoundingClientRect().top-row.bottom) <= 1, 'body gap or overlap');
  check(title.textContent.trim() && (empty || title.title === title.textContent), 'missing full title');
  const clipped = title.scrollWidth > title.clientWidth+1;
  if (clipped) check(getComputedStyle(title).textOverflow === 'ellipsis' && getComputedStyle(title).overflowX === 'hidden', 'unsafe title clipping');
  const controls = [...bar.querySelectorAll('button,input,select')].filter(visible);
  const name = n => n.id || n.dataset.workspaceCommand;
  for (const id of required) check(controls.filter(n => name(n) === id && !n.disabled && n.getAttribute('aria-disabled') !== 'true').length === 1, `missing or disabled ${id}`);
  const nodes = [title, ...controls, ...bar.querySelectorAll('#save-status')].filter(visible);
  check(nodes.includes(title), 'invisible title');
  const positions = {};
  for (const node of nodes) {
    const r = node.getBoundingClientRect(), x = r.left+r.width/2, y = r.top+r.height/2, id = name(node) || 'title';
    check(r.width > 0 && r.height > 0 && r.left >= row.left-1 && r.right <= row.right+1 && r.top >= row.top-1 && r.bottom <= row.bottom+1, `clipped ${id}`);
    check(Math.abs(y-(row.top+row.height/2)) <= 1.5, `off baseline ${id}`);
    if (controls.includes(node) && !node.disabled) {
      check(node.contains(document.elementFromPoint(x,y)), `obstructed ${id}`);
      check(node.clientWidth >= node.scrollWidth-1 && node.clientHeight >= node.scrollHeight-1, `overflowing action ${id}`);
    }
    positions[id] = {left:r.left-left, right:right-r.right, y:y-top, height:r.height};
  }
  const sorted = Object.values(positions).sort((a,b) => a.left-b.left);
  for (let i=1; i<sorted.length; i++) check(pane.clientWidth-sorted[i-1].right <= sorted[i].left+1, 'title/control overlap');
  const first = positions[empty ? 'title' : 'file-path'], last = positions[empty ? 'pane-more' : 'close-subject'];
  return {problems, width:pane.clientWidth, clipped, positions, anchors:{top:row.top-top, height:row.height,
    titleLeft:first?.left, titleY:first?.y, trailing:last?.right, actionY:last?.y}};
}

const common = ['document-window-toggle','document-more','close-subject'];
let reference, size;
async function capture(page, label, content, required = []) {
  const empty = page === shell, tag = `${size}-${label}`;
  await page.waitForSelector(content, {visible:true});
  const sample = await page.evaluate(measure, {empty, required:empty ? ['pane-more'] : [...common,...required]});
  await page.screenshot({path:path.join(out, tag+'.png')});
  console.log(tag, JSON.stringify(sample));
  assert.deepEqual(sample.problems, [], tag);
  reference ??= sample;
  // The empty pane's sole action occupies the trailing slot. Compare the slot,
  // not button identities. One CSS pixel allows independent native rounding.
  for (const [key, value] of Object.entries(reference.anchors)) {
    assert(Math.abs(sample.anchors[key]-value) <= 1, `${tag}: ${key} drift from reading`);
  }
  if (!empty) for (const id of common) for (const key of ['right','y','height']) {
    assert(Math.abs(sample.positions[id][key]-reference.positions[id][key]) <= 1, `${tag}: ${id}.${key} drift`);
  }
  // Status text can change width (or collapse to a marker). Its trailing edge
  // and baseline must not follow type-specific tools or the filename.
  const status = sample.positions['save-status'];
  if (/^(read|edit|code|return)/.test(label)) {
    assert(status, `${tag}: missing save status`);
    for (const key of ['right','y']) {
      assert(Math.abs(status[key]-reference.positions['save-status'][key]) <= 1, `${tag}: status.${key} drift`);
    }
  } else assert(!status, `${tag}: unexpected save status`);
  return sample;
}

async function zoom(page, label, selector, required) {
  const text = label === 'read' || label === 'code';
  const before = await page.$eval(selector, (node, text) => text ? parseFloat(getComputedStyle(node).fontSize) : node.getBoundingClientRect().width, text);
  if (label === 'pdf' && size === 'regular') await page.locator('#pdf-zoom-in').click();
  else await contentToolForPage(page, text ? ['view','document-font','document-font-larger'] : ['view','zoom-in']);
  await page.waitForFunction((selector, text, before) => {
    const node = document.querySelector(selector);
    return node && (text ? parseFloat(getComputedStyle(node).fontSize) : node.getBoundingClientRect().width) > before;
  }, {timeout:6000}, selector, text, before).catch(async error => {
    console.error(label, 'before', before, 'after', await page.$eval(selector,n=>[n.getBoundingClientRect().width,n.style.width,getComputedStyle(n).fontSize,innerWidth,document.activeElement.id]));
    throw error;
  });
  if (label === 'pdf') await page.waitForSelector('.pdf-page .textLayer');
  await capture(page, label+'-zoom', selector, required);
}

try {
  const startup = Promise.race([exit, delay(20000, null, {ref:false})]).then(result => {
    throw Error(result ? `Electron exited during startup: ${result}` : 'Electron debug endpoint timeout');
  });
  while (!browser) {
    browser = await Promise.race([startup, puppeteer.connect({browserURL:`http://127.0.0.1:${port}`, defaultViewport:null, protocolTimeout:10000}).catch(() => null)]);
    if (!browser) await delay(100);
  }
  shell = await waitForDesktopPage(browser);
  watch(shell);
  await prepareReading(shell);
  await checkReadingWindow(shell);
  projectId = await activateReadingProject(shell, '#pick-project', project);
  let firstId;
  for (const [mode, width] of [['regular',1180],['narrow',540]]) {
    size = mode;
    await call('workspace.control', {type:'window-control', action:'resize', width, height:720});
    await shell.waitForFunction(w => Math.abs(innerWidth-w) <= 1 && Math.abs(innerHeight-720) <= 1 &&
      document.querySelector('#app').classList.contains('narrow-layout') === (w <= 1000), {}, width);
    if (await shell.$('#app.drawer-side-open')) await shell.click('#toggle-sidebar');
    const reading = await documentPage(md, !firstId);
    firstId ??= await reading.evaluate(() => window.__workspaceScope.viewId);
    const start = await capture(reading, 'read', '#text-preview h1', ['text-mode-toggle']);
    if (size === 'narrow') assert(start.width < reference.width, 'native pane did not narrow');
    await zoom(reading, 'read', '#text-preview h1', ['text-mode-toggle']);
    await reading.click('#text-mode-toggle');
    await reading.waitForSelector('#markdown-divider', {visible:true});
    await capture(reading, 'edit-split', '#text-host .cm-content', ['text-mode-toggle','markdown-preview-toggle']);
    await reading.click('#markdown-preview-toggle');
    await reading.waitForSelector('#text-preview[hidden]');
    await capture(reading, 'edit', '#text-host .cm-content[contenteditable="true"] .cm-line', ['text-mode-toggle']);
    await reading.click('#text-mode-toggle');
    await reading.waitForSelector('#text-host[hidden]');

    for (const [name, label, selector, keys] of [
      [code, 'code', '#text-host .monaco-editor .view-line', size === 'regular' ? ['code-jump'] : []],
      [image, 'image', '#image-host .image-page canvas', ['image-fit']],
      [pdf, 'pdf', '#pdf-host .pdf-page canvas', size === 'regular' ? ['pdf-page','pdf-zoom-in'] : ['pdf-page']],
    ]) {
      const page = await documentPage(name);
      if (name === pdf) await page.waitForSelector('.pdf-page .textLayer');
      const current = await capture(page, label, selector, keys);
      if (name === code && size === 'narrow') assert(current.clipped, 'long title did not exercise truncation');
      await zoom(page, label, selector, keys);
      if (name === image) {
        await page.click('#image-fit');
        await page.waitForSelector('#image-fit[aria-pressed="true"]');
      }
      if (name === pdf) await documentLayoutAction(shell, page, 'closePane');
    }
    // Closing the single pane keeps opened resources. Exercise the real project
    // start surface and its own switcher without a provider or terminal.
    await presented(shell, null);
    await capture(shell, 'workspace', '.workspace-pane-empty [data-start-browse]');
    await shell.click('[data-workspace-command="pane-more"]');
    await shell.locator('#workspace-title-menu [data-command="switch-content"]').click();
    await shell.locator(`#workspace-title-menu [data-command="${firstId}"]`).click();
    const back = await documentPage(md, false);
    assert.equal(await back.evaluate(() => window.__workspaceScope.viewId), firstId);
    await back.waitForSelector('#text-host[hidden]');
    const end = await capture(back, 'return', '#text-preview h1', ['text-mode-toggle']);
    assert(Math.abs(start.width-end.width) <= 1, 'return changed pane width');
    const managed = await call('managed.status', {projectId});
    assert.equal(managed.enabled, false);
    assert.deepEqual(managed.state.jobs, [], 'unexpected work');
  }
  if (mac) await quitMacTest(child, log);
  else await call('session.requestClose');
  assert.deepEqual(await Promise.race([exit, delay(15000, null, {ref:false})]), [0,null], 'normal window exit');
  for (const [name, bytes] of sources) assert((await fs.readFile(path.join(project,name))).equals(bytes), `${name} changed`);
  assert.deepEqual(errors, []);
  console.log('PASS: consistent native headers, unchanged sources, 0 jobs, clean exit', out);
} catch (error) {
  console.error(out, log, errors);
  throw error;
} finally {
  if (child.pid && child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
  await browser?.disconnect();
}
