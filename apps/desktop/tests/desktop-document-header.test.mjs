// Run against the source app after npm run build:renderer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { createLayout, reduceLayout } from '../src/domain/workspace-layout.mjs';
import { DesktopHost } from '../src/main/host.mjs';
import { contentToolForPage } from './native-content-tools.fixture.mjs';

const source = path.resolve(import.meta.dirname, '..');
const outputRoot = path.join(source, '.test-output');
await mkdir(outputRoot, { recursive: true });
const output = await mkdtemp(path.join(outputRoot, 'document-header-'));
const config = path.join(output, '.Nozeli');
const profile = path.join(config, 'desktop');
const project = path.join(output, 'project');
const directory = '中文 目录';
const name = '较长的文件标题用于验证不会重复显示或挤压操作按钮.md';
const relPath = directory + '/' + name;
await mkdir(path.join(project, directory), { recursive: true });
const documentPath = path.join(project, relPath);
const savedText = '# Updated\n\nReal saved edit.\n';
const externalText = '# External change\n';
const draftText = '# My unsaved change\n';
const conversationDraft = 'Preserved question';
await writeFile(documentPath, '# Header sample\n\nDocument text.\n');
await writeFile(path.join(project, 'other.md'), '# Other\n\nDifferent contents.\n');
await copyFile(path.join(source, 'tests/fixtures/pdf/nozeli-sample.zh.pdf'), path.join(project, 'sample.pdf'));

const host = new DesktopHost(profile);
const { project: { id: projectId } } = await host.pick(project);
// Restore a real conversation without admitting a model connection.
const initial = reduceLayout(createLayout(projectId), { type: 'open', view: { kind: 'conversation' } });
const conversationId = initial.mainRoot.activeViewId;
initial.views[conversationId].viewState = { draftOnly: true, conversationInput: { projectId, target: 'frontdesk' } };
await host.storage.putLocal(projectId, 'workspace:layout', initial);
await host.storage.db.close();

const port = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(error => error ? reject(error) : resolve(port));
  });
});
const browserURL = `http://127.0.0.1:${port}`;
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (key !== 'XAUTHORITY' && (/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)/.test(key) || /AUTH|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY/i.test(key) || ['NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE'].includes(key))) delete env[key];
}
const ozone = process.env.NOZELI_OZONE || (process.env.WAYLAND_DISPLAY ? 'wayland' : process.env.DISPLAY ? 'x11' : 'headless');
const linux = process.platform === 'linux';
Object.assign(env, {
  NOZELI_TEST_INSTANCE: '1', NOZELI_CONFIG_ROOT: config, NOZELI_USER_DATA: profile,
  NOZELI_DEBUG_PORT: String(port), NOZELI_HIDDEN: linux && ozone === 'headless' ? '1' : '0',
});
if (linux) env.NOZELI_OZONE = ozone;
const child = spawn(createRequire(import.meta.url)('electron'), [source, ...(linux ? ['--ozone-platform=' + ozone] : [])], { cwd: source, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '', launchError, browser, shell, page;
const exited = new Promise(resolve => {
  child.once('error', error => { launchError = error; resolve(); });
  child.once('exit', resolve);
});
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk; });
const report = { checks: [], errors: [] };
const watched = new WeakSet();

async function until(check, label) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (launchError) throw launchError;
    if (child.exitCode !== null || child.signalCode) throw new Error('Electron exited: ' + log);
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}: ${log}`);
}

async function nativePage(role, kind, relPath) {
  return until(async () => {
    for (const candidate of await browser.pages()) {
      const scope = await candidate.evaluate(() => window.__nozeliReady && window.__workspaceScope).catch(() => null);
      if (scope?.role !== role) continue;
      if (kind && (scope.kind !== kind || scope.projectId !== projectId || scope.readOnly)) continue;
      if (relPath !== undefined && scope.relPath !== relPath) continue;
      if (!watched.has(candidate)) {
        watched.add(candidate);
        candidate.on('pageerror', error => report.errors.push(error.message));
      }
      return { page: candidate, scope };
    }
  }, relPath ?? kind ?? role);
}

async function call(op, payload) {
  const result = await shell.evaluate((op, payload) => window.nozeli.invoke(op, payload), op, payload);
  assert.equal(result.ok, true, `${op}: ${JSON.stringify(result.error)}`);
  return result.value;
}

async function resize(width) {
  const height = 900;
  await call('workspace.control', { type: 'window-control', action: 'resize', width, height });
  await shell.waitForFunction(([width, height]) => Math.abs(innerWidth - width) <= 2 && Math.abs(innerHeight - height) <= 2, {}, [width, height]);
}

async function openFile(relPath) {
  await shell.locator(`#file-tree [data-path=${JSON.stringify(relPath)}]`).click();
  return nativePage('surface', 'document', relPath);
}

try {
  browser = await until(() => puppeteer.connect({ browserURL, defaultViewport: null }).catch(() => null), 'CDP');
  ({ page: shell } = await nativePage('shell'));
  page = shell;
  if (await shell.$eval('#configuration-setup', dialog => dialog.open)) await shell.locator('#configuration-cancel').click();
  await resize(1440);
  await shell.locator(`#recent [data-project-id=${JSON.stringify(projectId)}]`).click();

  const { page: chat } = await nativePage('surface', 'conversation');
  await chat.locator('#composer:not([readonly]):not([disabled])').fill(conversationDraft);
  await shell.locator(`#file-tree [data-path=${JSON.stringify(directory)}][aria-expanded="false"]`).click();
  const { page: document, scope: documentScope } = await openFile(relPath);
  page = document;
  await document.waitForSelector('#text-preview', { visible: true });
  await contentToolForPage(document, ['view', 'text-mode']);
  await document.waitForSelector('#text-host', { visible: true });
  await document.evaluate(text => window.__nozeliInput.replace(text), savedText);
  await document.waitForSelector('#save-status[data-state="saved"]');
  assert.equal(await readFile(documentPath, 'utf8'), savedText);
  await contentToolForPage(document, ['view', 'text-mode']);
  await document.waitForSelector('#text-preview', { visible: true });
  await document.waitForSelector('#text-host', { hidden: true });
  report.checks.push('content menu switches reading/editing while real saved edits persist');

  await contentToolForPage(document, ['history', 'compareFile']);
  await document.waitForSelector('#beside-dialog[open] #beside-file option[value="other.md"]');
  await document.select('#beside-file', 'other.md');
  await document.locator('#beside-open').click();
  await document.waitForSelector('#documents.dual #secondary-pane:not([hidden])', { visible: true });
  await document.screenshot({ path: path.join(output, 'dual-1440.png') });
  await document.locator('#diff-mode:not([disabled])').click();
  await document.waitForSelector('.document-diff-body .cm-mergeView', { visible: true });
  await document.locator('#compare-mode').click();
  await document.waitForSelector('.document-diff-body', { hidden: true });
  await document.locator('#secondary-close').click();
  await document.waitForSelector('#secondary-pane', { hidden: true });

  const { layout } = await call('workspace.snapshot', { projectId });
  await call('workspace.command', {
    projectId, expectedRevision: layout.revision, requestKey: crypto.randomUUID(),
    command: { type: 'activate', viewId: conversationId },
  });
  ({ page } = await nativePage('surface', 'conversation'));
  await page.waitForSelector('#composer:not([readonly]):not([disabled])', { visible: true });
  assert.equal(await page.$eval('#composer', node => node.value), conversationDraft);
  await page.locator('#chat-workspace-close').click();
  await shell.waitForSelector(`[data-workspace-content][data-view-id=${JSON.stringify(documentScope.viewId)}]`);
  ({ page } = await nativePage('surface', 'document', relPath));
  report.checks.push('comparison and Diff remain usable without losing the conversation draft');

  await contentToolForPage(page, ['view', 'text-mode']);
  await page.waitForSelector('#text-host', { visible: true });
  await writeFile(documentPath, externalText);
  await page.evaluate(text => window.__nozeliInput.replace(text), draftText);
  await page.waitForSelector('#save-status[data-state="conflict"][title="保存失败"]');
  assert.equal(await readFile(documentPath, 'utf8'), externalText);
  assert.equal(await page.evaluate(() => window.__nozeliInput.text()), draftText);
  await resize(800);
  await page.waitForFunction(() => innerWidth <= 802);
  await page.waitForSelector('#save-status[data-state="conflict"]', { visible: true });
  await page.waitForSelector('#save-failure', { visible: true });
  await page.screenshot({ path: path.join(output, 'conflict-800.png') });
  await writeFile(documentPath, savedText);
  await page.locator('#retry-save').click();
  await page.waitForSelector('#save-status[data-state="saved"]');
  assert.equal(await readFile(documentPath, 'utf8'), draftText);
  report.checks.push('real concurrent file change remains protected; compact conflict indicator and retry work');

  await resize(1440);
  const { page: pdf, scope: pdfScope } = await openFile('sample.pdf');
  page = pdf;
  await page.waitForSelector('#pdf-host canvas', { visible: true });
  await page.screenshot({ path: path.join(output, 'pdf-1440.png') });
  report.checks.push('PDF still renders after switching from text');

  await page.focus('#close-subject');
  await page.keyboard.press('Enter');
  await until(async () => !(await call('workspace.snapshot', { projectId })).layout.views[pdfScope.viewId], 'PDF view to close');
  await shell.waitForSelector(`[data-workspace-content][data-view-id=${JSON.stringify(documentScope.viewId)}]`);
  ({ page } = await nativePage('surface', 'document', relPath));
  await page.waitForFunction(name => document.querySelector('#file-path').textContent.includes(name), {}, name);
  report.checks.push('closing the current file switches to the remaining document');

  await page.focus('#close-subject');
  await page.keyboard.press('Enter');
  await until(async () => !(await call('workspace.snapshot', { projectId })).layout.views[documentScope.viewId], 'text view to close');
  await shell.waitForSelector('.workspace-pane-empty', { visible: true });
  report.checks.push('closing the last file restores the empty workspace');
  assert.deepEqual(report.errors, []);
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, ...report }));
} catch (error) {
  report.failure = error.stack;
  await (page?.isClosed() ? shell : page)?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.error('Evidence: ' + output); throw error;
} finally {
  await browser?.disconnect();
  if (!launchError && child.exitCode === null && !child.signalCode) child.kill('SIGTERM');
  let timer; const stopped = await Promise.race([exited.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 3000); })]); clearTimeout(timer);
  if (!stopped) { child.kill('SIGKILL'); await exited; }
}
