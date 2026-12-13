// From apps/desktop on Linux: NOZELI_OZONE=x11 xvfb-run -a node tests/desktop-single-document-header-live.mjs
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import puppeteer from 'puppeteer-core';

const source = path.resolve(import.meta.dirname, '..');
const appRoot = path.resolve(process.env.NOZELI_TEST_APP_ROOT || source);
const binary = process.env.NOZELI_TEST_BINARY || createRequire(import.meta.url)('electron');
const out = await fs.mkdtemp(path.join(os.tmpdir(), 'nozeli-single-document-header-'));
const project = path.join(out, 'project');
const config = path.join(out, '.Nozeli');
const files = [
  {name: 'paper.pdf', content: '.pdf-page canvas', toolbar: '#pdf-toolbar', controls: '#pdf-page,#pdf-zoom-in', command: 'page'},
  {name: 'methods.png', content: '.image-page canvas', toolbar: '#image-toolbar', controls: '#image-fit', command: 'imageInfo'},
  {name: 'long document title for narrow header truncation and filename tooltip.md', fixture: 'research-notes.md', content: '#text-preview', controls: '#text-mode-toggle', command: 'view', longTitle: true},
  {name: 'sample.tex', content: '#text-host', toolbar: '#tex-toolbar', controls: '#tex-build,#tex-preview', command: 'texBuild'},
  {name: 'manuscript.docx', content: '#word-host iframe', frame: '/word-frame.html', command: 'file'},
  {name: 'measurements.xlsx', content: '#word-host iframe', frame: '/sheet-frame.html', command: 'file'},
  {name: 'presentation.pptx', content: '#ppt-frame', command: 'file'},
];
await fs.mkdir(project);
await Promise.all(files.map(({name, fixture = name}) => fs.copyFile(path.join(source, 'assets/guided-demo', fixture), path.join(project, name))));
const texSource = (word, count) => String.raw`\documentclass{article}
\renewcommand{\bfseries}{\mdseries}
\renewcommand{\Large}{\normalsize}
\begin{document}
\begin{abstract}
${`${word} `.repeat(count)}
\end{abstract}
\section{Introduction}
Body of the article.
${Array.from({length: 160}, (_, index) => `% Source comment ${index + 1}`).join('\n')}
\end{document}
`;
await fs.writeFile(path.join(project,'baseline.tex'),texSource('Baseline',120));
await fs.writeFile(path.join(project,'sample.tex'),texSource('Candidate',11));
await fs.copyFile(path.join(project,'paper.pdf'),path.join(project,'sample.pdf'));

const port = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const {port} = server.address();
    server.close(error => error ? reject(error) : resolve(port));
  });
});
const env = {...process.env};
for (const key of Object.keys(env)) {
  if (key !== 'XAUTHORITY' && (/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)/.test(key) || /AUTH|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY/i.test(key) || ['NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE'].includes(key))) delete env[key];
}
Object.assign(env, {
  NOZELI_TEST_INSTANCE: '1', NOZELI_CONFIG_ROOT: config, NOZELI_USER_DATA: path.join(config, 'desktop'),
  NOZELI_TEST_PICK: project, NOZELI_DEBUG_PORT: String(port), NOZELI_HIDDEN: '0',
});
if (process.platform === 'linux') env.NOZELI_OZONE = process.env.NOZELI_OZONE || (process.env.DISPLAY ? 'x11' : 'wayland');

const report = {ok: false, out, files: [], errors: []};
let child, browser, shell, launchError;
let log = '';

async function until(check, label, timeout = 45000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (launchError) throw launchError;
    if (child.exitCode !== null || child.signalCode) throw Error('Electron exited while waiting for ' + label);
    const value = await check();
    if (value) return value;
    await delay(100);
  }
  throw Error('Timed out waiting for ' + label);
}

async function nativePage(role, relPath) {
  return until(async () => {
    for (const page of await browser.pages()) {
      const scope = await page.evaluate(() => window.__nozeliReady && window.__workspaceScope).catch(() => null);
      if (scope?.role === role && (relPath === undefined || (scope.kind === 'document' && scope.relPath === relPath && !scope.readOnly))) {
        page.on('pageerror', error => report.errors.push({role, relPath, message: error.message}));
        return {page, scope};
      }
    }
  }, relPath ?? role);
}

async function call(page, op, payload = {}) {
  const result = await page.evaluate((op, payload) => window.nozeli.invoke(op, payload), op, payload);
  assert.equal(result.ok, true, op + ' ' + JSON.stringify(result.error));
  return result.value;
}

const wide = 1180;
const narrow = 320;
async function resize(width) {
  const height = 680;
  await call(shell, 'workspace.control', {type: 'window-control', action: 'resize', width, height});
  await shell.waitForFunction(([width, height]) => Math.abs(innerWidth - width) <= 2 && Math.abs(innerHeight - height) <= 2, {}, [width, height]);
  await shell.waitForFunction(width => document.querySelector('#app').classList.contains('narrow-layout') === (width <= 1000), {}, width);
  for (const [flag, button] of [['drawer-side-open', '#toggle-sidebar'], ['drawer-files-open', '#file-toggle']]) {
    if (await shell.$eval('#app', (app, name) => app.classList.contains(name), flag)) await shell.locator(button).click();
  }
  await shell.waitForSelector('#app:not(.drawer-side-open):not(.drawer-files-open)');
}

async function waitForContent(page, file) {
  await page.waitForSelector(file.content, {visible: true});
  if (file.frame) {
    const frame = await until(() => page.frames().find(frame => frame.url().endsWith(file.frame)), file.frame);
    await frame.waitForFunction(framePath => framePath === '/word-frame.html'
      ? Boolean(window.nozeliWordEditor?.activeEditor?.state?.doc)
      : Boolean(window.nozeliSheetEditor?.getAllSheets()?.length), {}, file.frame);
  }
  if (file.name.endsWith('.pptx')) {
    await page.waitForFunction(() => document.querySelector('#ppt-frame')?.contentWindow?.__nozeliPptist?.ready === true);
  }
}

async function measureHeader(page, file, compact) {
  await page.waitForFunction(compact => {
    const row = document.querySelector('#reader-bar');
    if (!row) return false;
    const {width} = row.getBoundingClientRect();
    return compact ? width > 0 && width < 340 && row.classList.contains('panel-narrow') : width >= 480 && !row.classList.contains('panel-compact');
  }, {timeout: 5000}, compact).catch(async error => {
    const state = await page.$eval('#reader-bar', row => ({viewport: innerWidth, width: row.getBoundingClientRect().width, classes: row.className, display: getComputedStyle(row).display}));
    state.shell=await shell.evaluate(()=>({viewport:[innerWidth,innerHeight],classes:document.querySelector('#app').className,rects:[...document.querySelectorAll('#app,#reader,[data-workspace-content]')].map(el=>[el.id,el.getBoundingClientRect().toJSON()])}));
    state.windows=await call(shell,'workspace.windows.list');
    await shell.screenshot({path:path.join(out,'shell-failure.png')});
    throw new Error(`${file.name} ${compact ? 'narrow' : 'wide'} header: ${JSON.stringify(state)}`, {cause: error});
  });
  return page.evaluate(controls => {
    const bar = document.querySelector('#reader-bar');
    const title = document.querySelector('#file-path');
    const visible = node => node?.getClientRects().length && getComputedStyle(node).visibility === 'visible';
    const metrics = node => {
      const rect = node.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return {id: node.id, rect: rect.toJSON(), inBar: bar.contains(node), hit: node.contains(hit)};
    };
    const matching = selector => [...document.querySelectorAll(selector)].filter(visible).map(metrics);
    return {
      row: bar.getBoundingClientRect().toJSON(), overflow: bar.scrollWidth - bar.clientWidth,
      title: {...metrics(title), name: title.title, text: title.textContent.trim(), clipped: title.scrollWidth > title.clientWidth},
      chrome: matching('#reader .desk-header,#reader .reader-bar'),
      close: matching('#close-subject,#secondary-close'), more: matching('#document-more'),
      toolbars: matching('#pdf-toolbar,#image-toolbar,#tex-toolbar'),
      mountedToolbar: [...bar.querySelectorAll('#pdf-toolbar:not([hidden]),#image-toolbar:not([hidden]),#tex-toolbar:not([hidden])')].map(node => '#' + node.id),
      required: controls ? matching(controls) : [],
      controls: matching('#reader-bar button,#reader-bar input,#reader-bar select'),
      bodyTop: document.querySelector('#reader-scroll').getBoundingClientRect().top,
    };
  }, file.controls ?? null);
}

async function checkHeader(page, scope, file, compact, measurements) {
  const geometry = await measureHeader(page, file, compact);
  measurements[compact ? 'narrow' : 'wide'] = geometry;
  const {row, title, chrome, close, more, toolbars, required, controls, bodyTop} = geometry;
  const label = file.name + ' ' + (compact ? 'narrow' : 'wide');
  const parentPane = `.workspace-pane:has([data-view-id=${JSON.stringify(scope.viewId)}])`;
  assert.equal(await shell.$$eval(parentPane, nodes => nodes.length), 1, label + ' native parent pane');
  assert.equal(await shell.$$eval(`${parentPane} > .workspace-pane-header`, nodes => nodes.length), 0, label + ' parent header');
  assert.deepEqual(chrome.map(node => node.id), ['reader-bar'], label + ' visible content headers');
  assert(row.height > 0 && row.height <= 48, label + ' one-row height');
  assert(geometry.overflow <= 1, label + ' header fits horizontally');
  assert(bodyTop >= row.bottom - 1, label + ' content starts after header');
  assert.equal(title.name, file.name, label + ' full name');
  assert(title.text.includes(file.name), label + ' displayed name');
  if (file.longTitle) assert.equal(title.clipped, compact, label + ' filename truncation');
  assert.deepEqual(close.map(item => item.id), ['close-subject'], label + ' unique close');
  assert.deepEqual(more.map(item => item.id), ['document-more'], label + ' unique more button');
  assert.deepEqual(geometry.mountedToolbar, file.toolbar ? [file.toolbar] : [], label + ' active format toolbar is mounted in the row');
  if (!compact) assert.deepEqual(toolbars.map(item => '#' + item.id), geometry.mountedToolbar, label + ' visible wide toolbar');
  if (!compact && file.controls) assert.deepEqual(required.map(item => '#' + item.id).sort(), file.controls.split(',').sort(), label + ' wide controls');
  const [closeButton] = close;
  const [moreButton] = more;
  for (const {id, rect, inBar} of [title, closeButton, moreButton, ...controls]) {
    assert(inBar && rect.width > 0 && rect.height > 0, label + ' control is in row ' + id);
    assert(rect.left >= row.left - 1 && rect.right <= row.right + 1 && rect.top >= row.top - 1 && rect.bottom <= row.bottom + 1,
      label + ' control fits inside row ' + id);
  }
  const centers = [title, ...controls].map(({rect}) => rect.top + rect.height / 2);
  assert(Math.max(...centers) - Math.min(...centers) <= 8, label + ' controls share one baseline');
  assert(closeButton.hit && moreButton.hit, label + ' close and more can receive pointer input');
  const windowButton = controls.find(item => item.id === 'document-window-toggle');
  assert(windowButton?.hit, label + ' direct window button can receive pointer input');
  assert.equal(await page.$eval('#document-window-toggle', button => button.getAttribute('aria-label')), '独立窗口');
  if (!compact) assert(required.every(item => item.hit), label + ' visible format controls can receive pointer input');

  const trigger = await page.$eval('#document-more', button => ({
    nativeButton: button instanceof HTMLButtonElement, label: button.getAttribute('aria-label'),
    popup: button.getAttribute('aria-haspopup'), expanded: button.getAttribute('aria-expanded'), tabIndex: button.tabIndex,
  }));
  assert(trigger.nativeButton && trigger.label?.trim() && trigger.tabIndex === 0, label + ' named focusable more button');
  assert.equal(trigger.popup, 'menu', label);
  assert.equal(trigger.expanded, 'false', label);
  await page.focus('#document-more');
  await page.keyboard.press('Enter');
  const menu = '#document-context-menu[role="menu"]:not([hidden])';
  await page.waitForSelector(`${menu} [data-command="${file.command}"]`, {visible: true});
  assert.equal(await page.$eval('#document-more', button => button.getAttribute('aria-expanded')), 'true', label);
  assert(await page.$eval(menu, node => node.contains(document.activeElement) && document.activeElement.matches('[role^="menuitem"]')), label + ' keyboard focus enters menu');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#document-context-menu').hidden &&
    document.activeElement?.id === 'document-more' && document.activeElement.getAttribute('aria-expanded') === 'false');
  if (!compact) {
    await page.click('#document-more');
    await page.waitForSelector(menu, {visible: true});
    await page.keyboard.press('Escape');
    await page.waitForSelector(menu, {hidden: true});
  }
}

try {
  const switches = process.platform === 'linux' ? ['--ozone-platform=' + env.NOZELI_OZONE] : [];
  child = spawn(binary, [...(process.env.NOZELI_TEST_BINARY ? [] : [appRoot]), ...switches], {cwd: appRoot, env, stdio: ['ignore', 'pipe', 'pipe']});
  child.once('error', error => { launchError = error; });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk; });
  browser = await until(() => puppeteer.connect({browserURL: 'http://127.0.0.1:' + port, defaultViewport: null}).catch(() => null), 'CDP');
  ({page: shell} = await nativePage('shell'));
  if (await shell.$eval('#configuration-setup', dialog => dialog.open)) await shell.locator('#configuration-cancel').click();
  await resize(wide);
  await shell.locator('#pick-project').click();
  for (const file of process.env.NOZELI_TEST_TEX_ONLY==='1' ? files.filter(file=>file.name==='sample.tex') : files) {
    await shell.locator(`#file-tree [data-path=${JSON.stringify(file.name)}]`).click();
    const {page, scope} = await nativePage('surface', file.name);
    await waitForContent(page, file);
    const measurements = {name: file.name};
    report.files.push(measurements);
    await checkHeader(page, scope, file, false, measurements);
    if (file.name === 'paper.pdf') {
      await page.screenshot({path: path.join(out, 'pdf-wide.png')});
      await page.locator('#document-more').click();
      await page.locator('#document-context-menu [data-command="document-layout"]').click();
      await shell.waitForSelector('#workspace-title-menu:not([hidden])',{visible:true});
      await shell.keyboard.press('Escape');
      await page.waitForFunction(() => document.hasFocus() && document.activeElement?.id === 'document-more', {timeout:7000});
      await page.locator('#document-window-toggle').click();
      await until(async () => (await call(page, 'workspace.bootstrap')).windowId !== 'main', 'float PDF from header');
      await page.waitForSelector('#document-window-toggle[aria-label="返回主工作区"]:not([aria-disabled="true"])', {visible:true});
      await page.locator('#document-window-toggle').click();
      await until(async () => (await call(page, 'workspace.bootstrap')).windowId === 'main', 'dock PDF back to workspace');
      await page.waitForSelector('#document-window-toggle[aria-label="独立窗口"]:not([aria-disabled="true"])', {visible:true});
      await until(async () => {
        const windows = await call(shell, 'workspace.windows.list');
        return windows.find(window => window.id === 'main')?.surfaces.some(surface => surface.viewId === scope.viewId && surface.visible);
      }, 'PDF is visible in the main window after docking', 5000);
    }
    await resize(narrow);
    await checkHeader(page, scope, file, true, measurements);
    if (file.name === 'paper.pdf') await page.screenshot({path: path.join(out, 'pdf-narrow.png')});
    if(file.longTitle){
      await resize(wide);
      const menu='#document-context-menu:not([hidden])';
      await page.locator('#document-more').setTimeout(7000).click();
      await page.locator(`${menu} [data-command="history"]`).setTimeout(7000).click();
      await page.locator('.nozeli-submenu [data-command="compareFile"]').setTimeout(7000).click();
      await page.waitForSelector('#beside-dialog[open]');
      await page.select('#beside-file','sample.tex');
      await page.locator('#beside-form button[type="submit"]').click();
      await page.waitForFunction(() => !document.querySelector('#diff-mode').disabled, {timeout:7000});
      await page.locator('#diff-mode').click();
      await page.waitForSelector('.document-comparison-header #document-window-toggle',{visible:true});
      await resize(narrow);
      await page.waitForFunction(() => innerWidth < 240, {timeout:7000});
      assert(await page.$eval('.document-comparison-header', row => [...row.querySelectorAll('button')].filter(button=>button.getClientRects().length).every(button=>{
        const bounds=button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(bounds.x+bounds.width/2,bounds.y+bounds.height/2));
      })), 'narrow comparison controls can receive clicks');
      await page.locator('#compare-mode').click();
      await page.waitForSelector('#reader-bar #document-window-toggle',{visible:true});
    }
    if(file.name==='sample.tex'){
      await resize(wide);
      await page.locator('#tex-preview').click();
      await page.waitForSelector('#secondary-pdf canvas',{visible:true});
      await page.locator('#secondary-more').click();
      await page.locator('#document-context-menu [data-command="pageReference"]').click();
      await until(async()=>await call(page,'document.clipboard',{action:'read'})==='sample.pdf · 第 1 页','cite an existing PDF without a fabricated build');
      measurements.existingPdfReference=true;
      await page.locator('#secondary-close').click();
      await page.waitForSelector('#secondary-pane',{hidden:true});
      await page.locator('#document-more').click();
      await page.locator('#document-context-menu [data-command="history"]').click();
      await page.locator('.nozeli-submenu [data-command="compareFile"]').click();
      await page.waitForSelector('#beside-dialog[open]');
      await page.select('#beside-file','baseline.tex');
      await page.locator('#beside-form button[type="submit"]').click();
      await page.waitForFunction(()=>!document.querySelector('#diff-mode').disabled);
      await page.locator('#diff-mode').click();
      const sourceDiff='.document-comparison-header';
      await page.waitForSelector(sourceDiff);
      const compareSelector='.document-diff-body .cm-mergeView';
      const readColors = () => page.$$eval(`${compareSelector} .cm-mergeViewEditor`, columns => columns.map(column => {
        const command = [...column.querySelectorAll('.tok-keyword')].find(node => node.textContent === '\\documentclass');
        const comment = [...column.querySelectorAll('.tok-comment')].find(node => node.textContent.startsWith('% Source comment'));
        const prose = [...column.querySelectorAll('.cm-line')].find(node => node.textContent === 'Body of the article.');
        return [command, comment, prose].map(node => node && getComputedStyle(node).color);
      }));
      const assertColors = colors => {
        assert.equal(colors.length, 2);
        for (const column of colors) {
          assert(column.every(Boolean), 'both TeX panes highlight commands and comments');
          assert.equal(new Set(column).size, 3, 'commands, comments and prose use distinct colors');
        }
      };
      for (const theme of ['light','dark']) {
        await page.emulateMediaFeatures([{name:'prefers-color-scheme', value:theme}]);
        await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme, {timeout:5000}, theme);
        assertColors(await readColors());
      }
      const aligned = selector => {
        const host=document.querySelector(selector);
        if(!host)return false;
        const positions=[...host.querySelectorAll('.cm-mergeViewEditor')].map(editor=>[...editor.querySelectorAll('.cm-line')].find(line=>line.textContent.includes('section{Introduction}'))?.getBoundingClientRect().top);
        return positions.length===2&&positions.every(Number.isFinite)&&Math.abs(positions[0]-positions[1])<=1;
      };
      await page.waitForFunction(aligned,{timeout:7000},compareSelector);
      const scrollTop = () => page.$eval(compareSelector, node => node.scrollTop);
      for(const side of ['.cm-merge-a','.cm-merge-b']){
        const before = await scrollTop();
        const x=await page.$eval(`${compareSelector} ${side}`,node=>{const bounds=node.getBoundingClientRect();return bounds.x+bounds.width/2;});
        const y=await page.$eval(compareSelector,node=>node.getBoundingClientRect().top+50);
        await page.mouse.move(x,y);
        await page.mouse.wheel({deltaY:100});
        await page.waitForFunction((selector, before) => document.querySelector(selector).scrollTop > before, {timeout:3500}, compareSelector, before).catch(async error => {
          const state = await page.$eval(compareSelector, (node, {x, y}) => ({ hit: document.elementFromPoint(x,y)?.className, elements: [node, ...node.querySelectorAll('.cm-mergeViewEditor,.cm-scroller')].map(el=>[el.className, getComputedStyle(el).overflowY, el.clientHeight, el.scrollHeight, el.scrollTop]) }), {x,y});
          throw new Error(`${side} wheel did not scroll from ${before}: ${JSON.stringify(state)}`,{cause:error});
        });
        await page.waitForFunction(aligned,{timeout:7000},compareSelector);
      }
      const scrollbar = await page.$eval(compareSelector, node => {
        node.scrollTop = 0;
        const bounds = node.getBoundingClientRect();
        return {gutter: node.offsetWidth - node.clientWidth, x: bounds.right - 6, y: bounds.top + 10, max: node.scrollHeight - node.clientHeight};
      });
      assert(scrollbar.gutter >= 8 && scrollbar.max > 500, 'long source has a usable scrollbar');
      await page.mouse.move(scrollbar.x, scrollbar.y);
      await page.mouse.down();
      await page.mouse.move(scrollbar.x, scrollbar.y + 70, {steps: 12});
      await page.mouse.up();
      await page.waitForFunction(selector => document.querySelector(selector).scrollTop > 200, {timeout:7000}, compareSelector);
      await page.$eval(compareSelector,node=>{node.scrollTop=0;});
      await page.waitForFunction(aligned,{timeout:7000},compareSelector);
      await page.screenshot({path:path.join(out,'tex-structural-diff.png')});
      for(const [side,word] of [['a','Candidate'],['b','Baseline']]){
        const selector=`${compareSelector} .cm-merge-${side} .cm-line`;
        const line = await page.$$eval(selector,(nodes,word)=>{
          const line=nodes.find(node=>node.textContent.startsWith(word));
          if(!line)return null;
          const walker=document.createTreeWalker(line,NodeFilter.SHOW_TEXT),first=walker.nextNode();
          if(!first)return null;
          const range=document.createRange();range.setStart(first,0);range.setEnd(first,Math.min(first.length,word.length));
          return range.getBoundingClientRect().toJSON();
        },word);
        assert(line,`${side} has an abstract line`);
        const x=line.x+1,y=line.y+line.height/2;
        await page.mouse.move(x,y);await page.mouse.down();
        await page.mouse.move(line.right-1,y,{steps:8});await page.mouse.up();
        await page.mouse.click(line.x+line.width/2,y,{button:'right'});
        await page.locator('#document-context-menu [data-command="discuss-diff-selection"]').setTimeout(3000).click().catch(async error=>{
          const detail=await page.evaluate(()=>({selection:document.getSelection()?.toString(),active:document.activeElement?.className,menu:[...document.querySelectorAll('#document-context-menu:not([hidden]) button')].map(button=>button.textContent),toast:document.querySelector('#toast')?.textContent}));
          throw Error(`${side} selection ${JSON.stringify({line,detail})}`,{cause:error});
        });
        await page.waitForFunction(word=>[...document.querySelectorAll('.diff-selection-excerpt')].some(node=>node.textContent.trim()===word),{timeout:7000},word);
        await page.screenshot({path:path.join(out,`tex-diff-discussion-${side}.png`)});
        await page.locator('.diff-selection-window [data-local-window-hide]').click();
        await page.waitForSelector('.diff-selection-window',{hidden:true});
      }
      if(process.env.NOZELI_TEST_TEX_PDF==='1'){
        await page.locator('.frozen-change-pdf-controls button:first-child').click();
        await page.waitForFunction(()=>[...document.querySelectorAll('.frozen-change-pdf-side')].filter(side=>side.querySelector('canvas')?.getClientRects().length).length===2,{timeout:12000}).catch(async error=>{
          const status=await page.$$eval('.frozen-change-pdf-status',nodes=>nodes.map(node=>node.textContent).filter(Boolean));
          throw Error(`Two PDFs did not render: ${status.join(' | ')}`,{cause:error});
        });
        await page.screenshot({path:path.join(out,'tex-pdf-pair.png')});
        await page.locator('.frozen-change-pdf-controls button:nth-child(2)').click();
        await page.waitForFunction(aligned,{timeout:7000},compareSelector);
      }
      await page.locator('#compare-mode').click();
    }
    await page.focus('#close-subject');
    await page.keyboard.press('Enter');
    await until(async () => {
      const {layout} = await call(shell, 'workspace.snapshot', {projectId: scope.projectId});
      return !layout.views[scope.viewId];
    }, `close ${file.name} from its native header`, 10000).catch(async error => {
      const state = () => ({active: document.activeElement?.id, dialogs: [...document.querySelectorAll('dialog[open]')].map(node => node.textContent.trim()), toast: document.querySelector('#toast')?.textContent});
      throw new Error(`${error.message}: ${JSON.stringify(await Promise.all([shell.evaluate(state), page.evaluate(state).catch(() => null)]))}`);
    });
    await resize(wide);
  }
  assert.deepEqual(report.errors, []);
  report.ok = true;
} catch (error) {
  report.failure = error.stack;
  process.exitCode = 1;
} finally {
  await browser?.disconnect().catch(() => {});
  if (child?.exitCode === null) child.kill('SIGTERM');
  await fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  await fs.writeFile(path.join(out, 'electron.log'), log);
  console.log(JSON.stringify({ok: report.ok, out, formats: report.files.map(file => file.name), failure: report.failure}, null, 2));
}
