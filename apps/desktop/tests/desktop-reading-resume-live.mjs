// From apps/desktop after build:renderer: NOZELI_OZONE=x11 xvfb-run -a node tests/desktop-reading-resume-live.mjs
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import {contentToolForPage} from './native-content-tools.fixture.mjs';
import {prepareReading, waitForDesktopPage, waitForDocumentPage} from './reading-setup.fixture.mjs';
import {activateReadingProject, checkReadingWindow, readingLaunch, waitForReadingViewport, windows, windowsReadingEnv} from './native-reading.fixture.mjs';

const root = path.resolve(import.meta.dirname, '..');
const out = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'nozeli-reading-resume-'));
console.log('Evidence:', out);
const config = path.join(out, '.Nozeli'), project = path.join(out, 'project'), name = 'reading.md';
const heading = '# Reading log';
const text = heading + '\n\n' + Array.from({length: 300}, (_, i) =>
  `Passage ${1000 + i}: ` + 'The path crosses a stream and winds through the forest. '.repeat(5 + i % 6)
).join('\n\n') + '\n';
await fs.mkdir(project);
await fs.writeFile(path.join(project, name), text);

const {executable, args} = readingLaunch(root, {ozone:process.env.NOZELI_OZONE});
const env = windows ? windowsReadingEnv(config) : {...process.env};
if (!windows) {
  for (const key of Object.keys(env)) {
    if (key !== 'XAUTHORITY' && /^(NOZELI_|CCB_|CODEX_|OMP_|PI_|NODE_OPTIONS|ELECTRON_RUN_AS_NODE)|AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY/i.test(key)) delete env[key];
  }
  Object.assign(env, {NOZELI_TEST_INSTANCE: '1', NOZELI_CONFIG_ROOT: config, NOZELI_USER_DATA: path.join(config, 'desktop'), NOZELI_HIDDEN: '0'});
}

let projectId;
async function session(check) {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  const child = spawn(executable, args, {cwd: root, stdio: ['ignore', 'ignore', 'pipe'],
    env: {...env, NOZELI_DEBUG_PORT: String(port), ...(!projectId && {NOZELI_TEST_PICK: project})}});
  let browser, log = '';
  child.stderr.on('data', chunk => { log = (log + chunk).slice(-3000); });
  const exit = once(child, 'exit');
  const errors = [];
  try {
    const startupLimit = Promise.race([exit, delay(20000, null, {ref: false})]).then(result => {
      throw Error(result ? `Electron exited during startup: ${result}` : 'Timed out connecting to Electron');
    });
    while (!browser) {
      browser = await Promise.race([
        puppeteer.connect({browserURL: `http://127.0.0.1:${port}`, defaultViewport: null, protocolTimeout: 10000}).catch(() => null),
        startupLimit,
      ]);
      if (!browser) await delay(100);
    }
    const shell = await waitForDesktopPage(browser);
    shell.on('pageerror', error => errors.push(error.message));
    await prepareReading(shell);
    if (windows) {
      // Establish the same real viewport before each cold document is created.
      const resized = await shell.evaluate(() => window.nozeli.invoke('workspace.control',
        {type:'window-control', action:'resize', width:1440, height:900}));
      assert(resized.ok, resized.error?.message);
      await shell.waitForFunction(() => innerWidth === 1440 && innerHeight === 900 && !document.querySelector('#app.narrow-layout'));
    }
    await checkReadingWindow(shell);
    if (!projectId) {
      projectId = await activateReadingProject(shell, '#pick-project', project);
      await shell.click(`#file-tree button[data-path="${name}"]`);
    } else {
      // Never open the file or touch the document to help restore it.
      await activateReadingProject(shell, '[data-start-resume]', project, projectId);
    }
    const page = await waitForDocumentPage(browser, projectId, name);
    page.on('pageerror', error => errors.push(error.message));
    if (windows) await waitForReadingViewport(shell, page, name, {saved:true});
    await check(page);
    assert(await page.evaluate(original => window.__nozeliInput.text() === original &&
      document.querySelector('#save-status').dataset.state === 'saved', text), 'Unexpected editor change');
    // Clean workspaces have recovery receipts too. Inspect the actual
    // retained buffer and dirty flag, not the existence of a receipt.
    let cursor = null;
    do {
      const recovery = await shell.evaluate(cursor => window.nozeli.invoke('workspace.recovery.list', {cursor}), cursor);
      assert(recovery.ok, recovery.error?.message);
      for (const row of recovery.value.entries) {
        if (row.project.id !== projectId || row.value.relPath !== name) continue;
        const {id, revision, version} = row;
        const detail = await shell.evaluate(payload => window.nozeli.invoke('workspace.recovery.detail', payload), {projectId,id,revision,version});
        assert(detail.ok, detail.error?.message);
        const snapshot = detail.value.value;
        assert.equal(snapshot.documentStatus.dirty, false, 'Unexpected reading draft');
        assert(snapshot.candidate.text === text && snapshot.baselineText === text, 'Retained content differs from disk');
      }
      cursor = recovery.value.nextCursor;
    } while (cursor);
    const managed = await shell.evaluate(projectId => window.nozeli.invoke('managed.status', {projectId}), projectId);
    assert(managed.ok && !managed.value.state?.jobs?.length, 'Reading must not dispatch work');
    const close = await shell.evaluate(() => window.nozeli.invoke('session.requestClose', {}));
    assert(close.ok, 'Window close refused');
    assert.deepEqual(await Promise.race([exit, delay(15000, null, {ref: false})]), [0, null], 'Normal window exit');
    assert.deepEqual(errors, []);
    assert((await fs.readFile(path.join(project, name))).equals(Buffer.from(text)), 'Markdown bytes changed');
  } catch (error) {
    console.error(out, log, errors);
    throw error;
  } finally {
    if (child.pid && child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    await browser?.disconnect();
  }
}

const source = '#text-host .cm-scroller', reader = '#reader-scroll';
const selection = {anchor: 0, head: heading.length, from: 0, to: heading.length};

// CodeMirror virtualizes lines. Identify a wrapped line by its unique text, not
// its DOM index or the estimated scroll height, and wait out late layout shifts.
async function position(page, scroller, previous, split = false) {
  const editing = scroller === source;
  await page.waitForSelector(editing ? '#text-host .cm-line' : `${scroller} > #text-preview p`, {visible: true});
  if (split) await page.waitForSelector('#reader-scroll.markdown-split #markdown-divider', {visible:true});
  else await page.waitForSelector(editing ? '#text-preview[hidden]' : '#text-host[hidden]');
  if (windows) await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const box = await page.$eval(scroller, node => ({...node.getBoundingClientRect().toJSON(), start: node.scrollTop}));
  assert(box.height > 0 && box.width > 0);
  const minimumTop = (previous ? 0 : box.start) + 5 * box.height;
  assert.deepEqual(await page.evaluate(() => window.__nozeliInput.selection()), selection);
  if (!previous) {
    await page.mouse.move(box.left + box.width / 2, box.top + box.height / 2);
    for (let step = 0; step < 10; step++) {
      await page.mouse.wheel({deltaY: Math.floor(box.height * .85)});
      if (windows) await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
    }
  }
  let last, stableSince;
  const deadline = Date.now() + 10000;
  do {
    const current = await page.$eval(scroller, (view, editing, target) => {
      const {top, height} = view.getBoundingClientRect();
      let line;
      for (const node of view.querySelectorAll(editing ? '.cm-content .cm-line' : '#text-preview p')) {
        const rect = node.getBoundingClientRect(), y = rect.top - top;
        if (y < 0 || y > height - 32 || (line && Math.abs(y - height / 2) >= Math.abs(line.y - height / 2))) continue;
        const marker = node.textContent.match(/^Passage \d+:/)?.[0];
        if (!marker || (target && marker !== target)) continue;
        line = {marker, y, wrapped: rect.height > 2 * parseFloat(getComputedStyle(node).fontSize)};
      }
      return {scrollTop: view.scrollTop, height, ...line};
    }, editing, previous?.marker);
    if (!current.marker || current.scrollTop < minimumTop || current.marker !== last?.marker || current.y !== last.y) {
      stableSince = Date.now();
    }
    last = current;
    if (Date.now() - stableSince >= 500) {
      console.log(scroller, previous ? 'resumed' : 'before close', current);
      assert(current.wrapped, 'Reading line must actually wrap');
      if (previous) assert(Math.abs(current.y - previous.y) <= 32, `${previous.marker} moved from ${previous.y} to ${current.y}px`);
      assert.deepEqual(await page.evaluate(() => window.__nozeliInput.selection()), selection);
      return current;
    }
    await delay(80);
  } while (Date.now() < deadline);
  assert.fail(`${scroller}: no stable visible reading line: ${JSON.stringify({previous, last})}`);
}

let edited, rendered;
await session(async page => {
  await contentToolForPage(page, ['view', 'text-mode']);
  await page.waitForSelector('#markdown-divider', {visible: true});
  await contentToolForPage(page, ['view', 'preview-toggle']);
  await page.waitForSelector('#text-preview[hidden]');
  await page.click('#text-host .cm-content .cm-line');
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.keyboard.up('Shift');
  edited = await position(page, source);
});
await session(async page => {
  await position(page, source, edited);
  await contentToolForPage(page, ['view', 'text-mode']);
  rendered = await position(page, reader);
});
const preview = '#markdown-preview-scroll';
let left, right;
await session(async page => {
  await position(page, reader, rendered);
  await contentToolForPage(page, ['view', 'text-mode']);
  await page.waitForSelector('#markdown-divider', {visible:true});
  await contentToolForPage(page, ['view', 'preview-link']);
  await page.waitForSelector('#markdown-sync[aria-pressed="false"]');
  left = await position(page, source, null, true);
  right = await position(page, preview, null, true);
  assert.notEqual(left.marker, right.marker);
  assert.equal(await page.$eval(source, node => node.scrollTop), left.scrollTop);
});
await session(async page => {
  assert.equal(await page.$eval('#markdown-sync', node => node.getAttribute('aria-pressed')), 'false');
  await position(page, source, left, true);
  const restored = await position(page, preview, right, true);
  assert(Math.abs(restored.scrollTop - right.scrollTop) < 2);
});
console.log('PASS: cold resume preserves wrapped Markdown source, reading and independent split positions, selection and bytes', out);
