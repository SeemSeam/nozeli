import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import puppeteer from 'puppeteer-core';

const root = path.resolve(import.meta.dirname, '..');
const excerpt = '  旧版本 📝\n第二行  \n';
const selected = {projectId: 'p', relPath: 'notes.md', version: 'v1', sourceIdentity: 'digest-a', side: 'left', from: 7, to: 7 + excerpt.length, excerpt, bounds: {left: 150, right: 158, top: 160, bottom: 178}};
const left = '.diff-selection-window[aria-label="选区讨论 · 左侧"]';
const right = '.diff-selection-window[aria-label="选区讨论 · 右侧"]';

test('diff selection discussions keep independent drafts, source excerpts and frontdesk replies', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'nozeli-diff-discussion-'));
  let child, exited, browser;
  try {
    await build({absWorkingDir: root, stdin: {resolveDir: root, contents: `
      import './src/renderer/local-window.css';
      import './src/renderer/workspace.css';
      import {openDiffSelectionDiscussion} from './src/renderer/diff-selection-discussion.mjs';
      const calls = [];
      let rejected = false, reply;
      const invoke = async (op, payload) => {
        calls.push({op, payload});
        if (op === 'workspace.control') return {ok: true};
        if (op === 'managed.send' && !rejected) {
          rejected = true;
          return {ok: false, error: {message: '模拟发送失败'}};
        }
        if (op === 'managed.send') {
          reply = {id: 'reply-1', target: 'frontdesk', jobId: 'request-1', speaker: 'agent', sequence: 1, text: '这段引文仍属于原版本。', availability: 'readable'};
          return {ok: true, value: {accepted: true, jobId: 'request-1'}};
        }
        if (op === 'managed.status') return {ok: true, value: {state: {}}};
        if (op === 'managed.timeline.request') return {ok: true, value: {ids: reply?.jobId === payload.requestId ? [reply.id] : [], nextOffset: null}};
        if (op === 'managed.timeline.read' && reply?.id === payload.id) return {ok: true, value: {entry: reply}};
        throw Error('Unexpected operation ' + op);
      };
      window.fixture = {calls, async open(source) { await openDiffSelectionDiscussion({invoke, ...source}); }};
    `}, bundle: true, format: 'iife', platform: 'browser', outfile: path.join(directory, 'entry.js')});
    const html = path.join(directory, 'index.html');
    await writeFile(html, '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="entry.css"><style>body{margin:0}#app{height:100vh}</style><main id="app"></main><script src="entry.js"></script>');
    const entry = path.join(directory, 'main.cjs');
    await writeFile(entry, `const {app,BrowserWindow}=require('electron');app.whenReady().then(()=>{const win=new BrowserWindow({width:1100,height:800,webPreferences:{backgroundThrottling:false}});win.loadFile(${JSON.stringify(html)});});app.on('window-all-closed',()=>app.quit());`);
    const port = await new Promise(resolve => {
      const server = createServer().listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        server.close(() => resolve(port));
      });
    });
    const ozone = process.env.NOZELI_OZONE || (process.env.DISPLAY ? 'x11' : 'headless');
    child = spawn(createRequire(import.meta.url)('electron'), [entry, `--remote-debugging-port=${port}`, `--ozone-platform=${ozone}`, `--user-data-dir=${path.join(directory, 'profile')}`], {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
    exited = new Promise(resolve => child.once('exit', resolve));
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log += data; });
    for (let attempt = 0; attempt < 80 && child.exitCode === null; attempt++) {
      try {
        browser = await puppeteer.connect({browserURL: `http://127.0.0.1:${port}`, defaultViewport: null});
        break;
      } catch {
        await new Promise(resolve => setTimeout(resolve, 75));
      }
    }
    assert.ok(browser, log);
    const target = await browser.waitForTarget(target => target.type() === 'page' && target.url().endsWith('/index.html'), {timeout: 5000});
    const page = await target.page();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => window.fixture, {timeout: 5000});
    const open = source => page.evaluate(source => fixture.open(source), source);
    const click = selector => page.$eval(selector, node => node.click());
    const wait = selector => page.waitForSelector(selector, {timeout: 5000});
    const text = selector => page.$eval(selector, node => node.textContent);
    const draft = selector => page.$eval(selector + ' textarea', node => node.value);
    const type = (selector, value) => page.$eval(selector + ' textarea', (node, value) => {
      node.value = value;
      node.dispatchEvent(new Event('input', {bubbles: true}));
    }, value);
    const rect = selector => page.$eval(selector, node => {
      const {left, top, width, height} = node.getBoundingClientRect();
      return {left, top, width, height};
    });

    await open(selected);
    assert.equal(await text(left + ' .diff-selection-excerpt'), excerpt);
    const start = await rect(left);
    assert.equal(start.left, selected.bounds.right + 12);
    assert.equal(start.top, selected.bounds.top);
    await page.$eval(left + ' [data-local-window-header]', node => node.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight'})));
    await page.$eval(left + ' [data-local-window-resize]', node => node.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowDown'})));
    const moved = await rect(left);
    assert.equal(moved.left, start.left + 10);
    assert.equal(moved.height, start.height + 10);
    await type(left, '为什么会改这一行？');
    await click(left + ' [data-local-window-collapse]');
    await wait(left + '.is-collapsed');

    await open({...selected, side: 'right', sourceIdentity: 'digest-b'});
    assert.equal(await draft(right), '');
    await type(right, '右侧的新草稿');
    await click(left + ' [data-local-window-collapse]');
    await page.waitForSelector(left + '.is-collapsed', {hidden: true, timeout: 5000});
    assert.equal(await draft(left), '为什么会改这一行？');
    assert.deepEqual(await page.evaluate(() => fixture.calls), [], 'opening, moving, and expanding do not contact frontdesk');

    await click(left + ' .tag-send');
    await page.waitForFunction(selector => document.querySelector(selector + ' .diff-selection-status').textContent.includes('模拟发送失败'), {timeout: 5000}, left);
    assert.equal(await draft(left), '为什么会改这一行？');
    await click(left + ' [data-local-window-hide]');
    await page.waitForFunction(selector => !document.querySelector(selector), {timeout: 5000}, left);
    await open({...selected, sourceIdentity: 'digest-c'});
    assert.equal(await draft(left), '', 'same label, range and excerpt from another snapshot have a separate draft');
    await click(left + ' [data-local-window-hide]');
    await page.waitForFunction(selector => !document.querySelector(selector), {timeout: 5000}, left);
    await open(selected);
    assert.equal(await draft(left), '为什么会改这一行？');
    assert.deepEqual(await rect(left), moved);
    await click(left + ' .tag-send');
    await wait(left + ' .tag-message-assistant');
    assert.match(await text(left + ' .tag-message-assistant'), /这段引文仍属于原版本/);
    assert.equal(await draft(right), '右侧的新草稿');
    const sends = await page.evaluate(() => fixture.calls.filter(call => call.op === 'managed.send').map(call => call.payload));
    assert.equal(sends.length, 2);
    assert.deepEqual(sends[0], sends[1], 'explicit retry reuses the same frozen question and idempotency key');
    assert.equal(sends[1].target, 'frontdesk');
    assert.equal(sends[1].projectId, selected.projectId);
    assert.equal(sends[1].preserveDraft, true);
    assert.match(sends[1].text, /"side":"left","relPath":"notes.md","version":"v1","sourceIdentity":"digest-a"/);
    assert.ok(sends[1].text.endsWith('\n' + excerpt + '\n（引用结束）'), 'the dispatch preserves selected whitespace and Unicode');
    await click(left + ' [data-local-window-hide]');
    await page.waitForFunction(selector => !document.querySelector(selector), {timeout: 5000}, left);
    const longExcerpt = 'a'.repeat(31_999);
    await open({...selected, sourceIdentity: 'long', from: 0, to: longExcerpt.length, excerpt: longExcerpt});
    await type(left, '?');
    const beforeLongSend = await page.evaluate(() => fixture.calls.length);
    await click(left + ' .tag-send');
    await page.waitForFunction(selector => document.querySelector(selector + ' .diff-selection-status').textContent.includes('原文未发送'), {timeout: 5000}, left);
    assert.equal(await draft(left), '?');
    assert.equal(await page.evaluate(() => fixture.calls.length), beforeLongSend, 'overlong combined payload never reaches the host');
    assert.deepEqual(errors, []);
  } finally {
    await browser?.disconnect();
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
    await rm(directory, {recursive: true, force: true});
  }
});
