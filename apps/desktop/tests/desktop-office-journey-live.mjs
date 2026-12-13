// Permanent real-package Office journey: actual engines edit and explicitly
// save DOCX/XLSX, PPTX exports a copy while the original stays untouched, an
// external source change is refused with a retained recovery copy, and a cold
// restart reopens the saved DOCX, the saved XLSX and the exported PPTX copy.
//
// Mac real bundle (no Ozone switch is passed on darwin):
//   NOZELI_TEST_BINARY=/Users/bfly/nozeli/dist/macos-verified-20261106/Nozeli.app \
//     node apps/desktop/tests/desktop-office-journey-live.mjs
// Development tree (from apps/desktop; Linux may set NOZELI_OZONE=x11|wayland):
//   node tests/desktop-office-journey-live.mjs
// XLSX regression only, with the isolated native conversation fixture:
//   node tests/desktop-office-journey-live.mjs --xlsx-only
//
// Real app only: NOZELI_TEST_BINARY may point at the .app bundle or its inner
// executable. Profile and config root live outside the synthetic project, under
// a canonical temporary root. No credentials or model calls. The export test
// supplies a destination through a single-use native save-dialog override;
// actual edit, serialization, conflict handling and file publication stay real.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import puppeteer from 'puppeteer-core';
import JSZip from 'jszip';
import {DOMParser, XMLSerializer} from '@xmldom/xmldom';
import '../vendor/sheet-1.0.4/exceljs.js'; // UMD; used here outside the app as an XLSX reader.
import {MainObserver} from './post-install-startup-recovery-fixture.mjs';
import {contentToolForPage} from './native-content-tools.fixture.mjs';
import {configureNativeConversation} from './native-conversation-ready.fixture.mjs';
import {decodeRecoveryBytes} from '../src/domain/office-recovery.mjs';
import {DesktopHost} from '../src/main/host.mjs';

const root = path.resolve(import.meta.dirname, '..');
const tmp = await fs.realpath(os.tmpdir()); // macOS /tmp is a symlink; fixtures must sit on the real path.
const out = await fs.mkdtemp(path.join(tmp, 'nozeli-office-journey-'));
const project = path.join(out, 'project'), config = path.join(out, '.Nozeli'), profile = path.join(config, 'desktop');
await fs.mkdir(project, {recursive: true});

async function resolveBinary() {
  const requested = process.env.NOZELI_TEST_BINARY;
  if (!requested) return {binary: createRequire(import.meta.url)('electron'), packaged: false};
  const stat = await fs.stat(requested);
  if (stat.isDirectory()) {
    // macOS .app bundle: honor CFBundleExecutable instead of guessing a name.
    const plist = await fs.readFile(path.join(requested, 'Contents', 'Info.plist'), 'utf8');
    const name = plist.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/)?.[1] ?? 'Nozeli';
    const binary = path.join(requested, 'Contents', 'MacOS', name);
    await fs.access(binary, fs.constants.X_OK);
    return {binary, packaged: true};
  }
  await fs.access(requested, fs.constants.X_OK);
  return {binary: requested, packaged: true};
}
const {binary, packaged} = await resolveBinary();
const xlsxOnly = process.argv.includes('--xlsx-only');
const xlsxTimeout = 15000;

const fixtures = {
  word: {name: 'sample.docx', source: path.join(root, 'tests/fixtures/office/中文 文档.docx')},
  sheet: {name: 'sample.xlsx', source: path.join(root, 'tests/fixtures/office/中文 表格.xlsx')},
  ppt: {name: 'sample.pptx', source: path.join(root, 'tests/fixtures/ppt/compatibility.pptx')},
};
const originals = {};
for (const {name, source} of Object.values(fixtures)) {
  if (xlsxOnly && name !== fixtures.sheet.name) continue;
  originals[name] = await fs.readFile(source);
  await fs.writeFile(path.join(project, name), originals[name]);
}
if (xlsxOnly) {
  // This UI journey needs a real frontdesk session, not a project-map inference job.
  const seed = new DesktopHost(profile);
  try {
    const {project: entry} = await seed.pick(project);
    const registered = await seed.storage.requireRegistered(entry.id);
    registered.semanticInitializationEligible = false;
    await seed.storage.db.request(seed.storage.catalog, 'put', {collection:'instances',id:entry.id,value:registered});
  } finally { await seed.storage.db.close(); }
}

const port = await new Promise(resolve => {const server = net.createServer(); server.listen(0, '127.0.0.1', () => {const value = server.address().port; server.close(() => resolve(value));});});
const env = {...process.env};
for (const key of Object.keys(env)) if (key !== 'XAUTHORITY' && (/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)/.test(key) || /AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY|PRIVATE_?KEY/i.test(key) || ['NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE'].includes(key))) delete env[key];
const ozone = process.env.NOZELI_OZONE; // darwin never receives an Ozone switch.
Object.assign(env, {NOZELI_TEST_INSTANCE: '1', NOZELI_TEST_PICK: project, NOZELI_CONFIG_ROOT: config, NOZELI_USER_DATA: profile, NOZELI_DEBUG_PORT: String(port), NOZELI_HIDDEN: '0'});
const args = [...(packaged ? [] : [path.join(root, 'src/main/main.cjs')]), '--inspect=0',
  ...(process.platform === 'darwin' ? [] : ['--ozone-platform=' + (ozone || 'wayland')])];

let child, browser, exited, log = '';
const logs = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, timeout = xlsxOnly ? xlsxTimeout : 90000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (child.exitCode !== null || child.signalCode) throw Error(label + ' aborted: main exited ' + JSON.stringify(await exited) + '\n' + log);
    let value;
    try { value = await check(); } catch {}
    if (value) return value;
    if (Date.now() > deadline) throw Error(label + ' timeout\n' + log.slice(-8000));
    await pause(150);
  }
}
function launch() {
  child = spawn(binary, args, {cwd: out, env, stdio: ['ignore', 'pipe', 'pipe']});
  const session = {text: ''};
  logs.push(session);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => {session.text += bytes; log = session.text;});
  exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({code, signal})));
}
async function connect() {
  await until(async () => {try {browser = await puppeteer.connect({browserURL: `http://127.0.0.1:${port}`, defaultViewport: null}); return true;} catch {return false;}}, 'Electron debug endpoint');
}
async function scope(predicate) {
  return until(async () => {
    for (const page of await browser.pages()) {
      const state = await page.evaluate(async () => (await window.nozeli.invoke('workspace.bootstrap', {})).value).catch(() => null);
      if (state && predicate(state)) {
        if (xlsxOnly) page.setDefaultTimeout(xlsxTimeout);
        await page.waitForFunction(() => window.__nozeliReady);
        return page;
      }
    }
  }, 'Workspace scope');
}
async function call(page, op, payload = {}) {
  const result = await page.evaluate((op, payload) => window.nozeli.invoke(op, payload), op, payload);
  assert.equal(result.ok, true, op + ': ' + JSON.stringify(result.error));
  return result.value;
}
async function dismiss(page) {
  if (await page.$eval('#configuration-setup', node => node.open).catch(() => false)) await page.click('#configuration-cancel');
}
// Bounded teardown: SIGTERM, bounded wait, SIGKILL; never an unbounded exit await.
async function stop(signal = 'SIGTERM') {
  inspector?.close(); inspector = null;
  try { await browser?.disconnect(); } catch {}
  browser = null;
  if (!child || child.exitCode !== null) return child ? await exited : null;
  child.kill(signal);
  let exit = await Promise.race([exited, pause(8000).then(() => null)]);
  if (!exit && child.exitCode === null) {
    child.kill('SIGKILL');
    exit = await Promise.race([exited, pause(3000).then(() => null)]) ?? {code: child.exitCode, signal: child.signalCode, forced: true};
  }
  return exit;
}
const saveShortcut = async page => {await page.bringToFront(); const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'; await page.keyboard.down(modifier); await page.keyboard.press('s'); await page.keyboard.up(modifier);};
// Use the real native shortcut. A failed save must stay observable; do not
// dispatch synthetic key events or retry a possibly admitted write.
async function explicitSave(page, effect) {
  await saveShortcut(page);
  await effect();
  return 'keyboard';
}

const worksheet = 'xl/worksheets/sheet1.xml';
const stylesPart = 'xl/styles.xml';
const parsePart = async (zip, name) => new DOMParser().parseFromString(await zip.file(name).async('string'), 'application/xml').documentElement;
const serializer = new XMLSerializer();
const serialize = node => serializer.serializeToString(node);
const children = node => [...node.childNodes].filter(child => child.nodeType === 1);
const withRef = (xml, tag, ref) => [...xml.getElementsByTagName(tag)].find(node => node.getAttribute('r') === ref);

async function readExcelSheet(bytes) {
  // ExcelJS cannot load the fixture's chart-only drawing. Strip just that
  // drawing from the reader's private ZIP; assert its preservation separately.
  const zip = await JSZip.loadAsync(bytes);
  const sheet = await parsePart(zip, worksheet);
  const drawing = sheet.getElementsByTagName('drawing').item(0);
  assert.ok(drawing, 'the chart drawing link must survive in the saved worksheet');
  drawing.parentNode.removeChild(drawing);
  zip.file(worksheet, serialize(sheet));
  zip.remove('xl/worksheets/_rels/sheet1.xml.rels');
  zip.remove('xl/drawings');
  const book = new globalThis.ExcelJS.Workbook();
  await book.xlsx.load(await zip.generateAsync({type: 'uint8array'}));
  return book.getWorksheet('数据表');
}

async function assertPreservedXlsx(original, saved) {
  const before = await JSZip.loadAsync(original), after = await JSZip.loadAsync(saved);
  const names = zip => Object.values(zip.files).filter(entry => !entry.dir).map(entry => entry.name).sort();
  assert.deepEqual(names(after), names(before), 'editing must not replace or remove the workbook parts');
  for (const name of names(before)) {
    if (name === worksheet || name === stylesPart) continue;
    if (name==='xl/workbook.xml') {
      const left=await parsePart(before,name),right=await parsePart(after,name);
      const calc=right.getElementsByTagName('calcPr').item(0);
      assert.equal(calc.getAttribute('fullCalcOnLoad'),'1');
      assert.equal(calc.getAttribute('forceFullCalc'),'1');
      for(const workbook of [left,right]){const node=workbook.getElementsByTagName('calcPr').item(0);if(node)workbook.removeChild(node);}
      assert.equal(serialize(right),serialize(left));
      continue;
    }
    assert.deepEqual(await after.file(name).async('nodebuffer'), await before.file(name).async('nodebuffer'), `unedited part ${name}`);
  }
  const beforeStyles = await parsePart(before, stylesPart), afterStyles = await parsePart(after, stylesPart);
  for (const section of children(beforeStyles)) {
    const savedSection = afterStyles.getElementsByTagName(section.localName).item(0);
    assert.ok(savedSection, `original style section ${section.localName} must remain`);
    if (['cellXfs', 'fonts', 'fills', 'numFmts', 'borders'].includes(section.localName)) {
      const existing = children(section);
      assert.deepEqual(children(savedSection).slice(0, existing.length).map(serialize), existing.map(serialize), `original entries in ${section.localName}`);
    } else assert.equal(serialize(savedSection), serialize(section), `unmodified style section ${section.localName}`);
  }
  const beforeSheet = await parsePart(before, worksheet), afterSheet = await parsePart(after, worksheet);
  for (const tag of ['sheetPr', 'sheetViews', 'sheetFormatPr', 'pageMargins', 'drawing']) {
    assert.equal(serialize(afterSheet.getElementsByTagName(tag).item(0)), serialize(beforeSheet.getElementsByTagName(tag).item(0)), `unmodified worksheet node ${tag}`);
  }
  for (const ref of ['B1', 'A2', 'A3', 'B3', 'B4', 'D1']) {
    assert.equal(serialize(withRef(afterSheet, 'c', ref)), serialize(withRef(beforeSheet, 'c', ref)), `unmodified worksheet cell ${ref}`);
  }
  return afterSheet;
}

async function keyboardSheetMenu(frame) {
  await sheetPage.keyboard.down('Shift');
  await sheetPage.keyboard.press('F10');
  await sheetPage.keyboard.up('Shift');
  await frame.waitForSelector('#sheet-context-menu:not([hidden])',{visible:true});
}

async function sheetCommand(frame, command, value) {
  report.activeSheetCommand=command;
  const rootMenu='#sheet-context-menu:not([hidden])';
  if(command==='bold'){
    await frame.focus('#sheet-format');
    await sheetPage.keyboard.press('ArrowDown');
    await frame.waitForSelector(`${rootMenu} [data-command="bold"]:focus`);
    await sheetPage.keyboard.press('Enter');
    await frame.waitForSelector('#sheet-format:focus');
    return;
  }
  await keyboardSheetMenu(frame);
  const group=['merge','unmerge'].includes(command)?'mergeGroup':'format';
  await frame.focus(`${rootMenu} [data-command="${group}"]`);
  await sheetPage.keyboard.press('ArrowRight');
  const selector = `.nozeli-submenu [data-command="${command}"]`;
  await frame.waitForSelector(selector, {visible: true});
  if (value === false) {
    assert.ok(await frame.$eval(selector, node => node.disabled), `${command} must be unavailable for this selection`);
    await frame.click(selector);
    await sheetPage.keyboard.press('Escape');
    return;
  }
  await frame.locator(selector).click();
  if (value === undefined) return;
  const dialog = '#sheet-format-dialog[open]';
  await frame.waitForSelector(dialog, {visible: true}).catch(async error=>{
    const hint=await frame.$eval('#sheet-tool-hint',node=>node.textContent);
    throw Error(`${command}: ${hint} ${await sheetPage.$eval('#save-status',node=>node.textContent)}`,{cause:error});
  });
  if (['numberFormat', 'horizontal', 'vertical', 'border'].includes(command)) await frame.select(`${dialog} select`, value);
  else await frame.locator(`${dialog} input`).fill(value);
  const validity=await frame.$eval(`${dialog} input, ${dialog} select`,node=>({value:node.value,valid:node.checkValidity(),message:node.validationMessage}));
  assert.ok(validity.valid,`${command}: ${JSON.stringify(validity)}`);
  await frame.focus(`${dialog} form button[type="submit"]`);
  await sheetPage.keyboard.press('Enter');
  await frame.waitForFunction(() => !document.querySelector('#sheet-format-dialog'));
}

// Select exact cells through Fortune; formatting still runs through native menus and dialogs.
async function selectSheetRange(frame, top, left, right = left, bottom = top) {
  const range = {row: [top, bottom], column: [left, right]};
  await frame.evaluate(rect => nozeliSheetEditor.setSelection([{...rect, row_focus: rect.row[0], column_focus: rect.column[0]}]), range);
  await frame.waitForFunction(rect => {
    const ranges = nozeliSheetEditor.getSelection();
    return ranges?.length === 1 && ['row', 'column'].every(axis => ranges[0][axis][0] === rect[axis][0] && ranges[0][axis][1] === rect[axis][1]);
  }, {}, range);
}

async function exerciseSheetFormatting(frame, source, waitSaved) {
  await frame.click('canvas', {offset: {x: 80, y: 30}});
  const beforeUnsafeMerge = await fs.readFile(source);
  await selectSheetRange(frame, 1, 0, 1); // A2:B2 both contain data; B2 must not be discarded.
  await sheetCommand(frame, 'merge', false);
  assert.deepEqual(await frame.evaluate(() => [nozeliSheetEditor.getCellValue(1, 0), nozeliSheetEditor.getCellValue(1, 1)]), ['甲', 10]);
  await explicitSave(sheetPage, () => waitSaved(sheetPage));
  assert.deepEqual(await fs.readFile(source), beforeUnsafeMerge, 'refusing an unsafe merge must preserve the original package bytes');

  await selectSheetRange(frame, 1, 1); // B2 is numeric, to distinguish format changes from text replacement.
  for (const [command, value] of [
    ['bold'], ['italic'], ['fontSize', '18'], ['fontColor', '#275fa8'], ['fillColor', '#f7d676'],
    ['numberFormat', '0.00'], ['horizontal', 'right'], ['vertical', 'top'], ['wrap'], ['border', 'border-all'],
    ['rowHeight', '90'], ['columnWidth', '140'],
  ]) {
    await sheetCommand(frame, command, value);
    // Neither menu focus nor a hidden dialog proves that Fortune committed B2.
    await frame.waitForFunction((command, value) => {
      const {data, config} = nozeliSheetEditor.getAllSheets()[0];
      const cell = data[1][1];
      switch (command) {
        case 'bold': return cell.bl === 1;
        case 'italic': return cell.it === 1;
        case 'fontSize': return cell.fs === Number(value);
        case 'fontColor': return cell.fc === value;
        case 'fillColor': return cell.bg === value;
        case 'numberFormat': return cell.ct?.fa === value;
        case 'horizontal': return cell.ht === 2; // right
        case 'vertical': return cell.vt === 1; // top
        case 'wrap': return cell.tb === 2;
        case 'border': {
          const border = config.borderInfo?.at(-1);
          return border?.borderType === value && border.range.some(({row, column}) => row[0] === 1 && row[1] === 1 && column[0] === 1 && column[1] === 1);
        }
        case 'rowHeight': return config.rowlen?.[1] === Number(value) && config.customHeight?.[1] === 1;
        case 'columnWidth': return config.columnlen?.[1] === Number(value) && config.customWidth?.[1] === 1;
        default: throw Error(`Missing format check for ${command}`);
      }
    }, {}, command, value);
  }
  await frame.evaluate(() => nozeliSheetEditor.setCellValue(1, 2, 'Merge anchor'));
  await frame.waitForFunction(() => nozeliSheetEditor.getCellValue(1, 2) === 'Merge anchor');
  await selectSheetRange(frame, 1, 2, 3); // C2:D2 has a populated anchor and an empty follower.
  await sheetCommand(frame, 'merge');
  await frame.waitForFunction(() => nozeliSheetEditor.getSheet().config?.merge?.['1_2']?.cs === 2);
  await explicitSave(sheetPage, () => waitSaved(sheetPage));
}

const report = {ok: false, out, project, config, profile, binary, packaged, platform: process.platform, port, xlsxOnly, markers: {}, checks: [], saves: {}, exits: {}};
let shell, wordPage, sheetPage, pptPage, inspector, cleanupConversation;
async function runXlsxJourney(openDoc, projectId, waitSaved) {
  const name = fixtures.sheet.name;
  const source = path.join(project, name);
  const posix = process.platform !== 'win32';
  const richEditor = '#luckysheet-rich-text-editor';
  const original = originals[name];
  const openSheet = async () => {
    sheetPage = await openDoc(name);
    const frame = await until(() => sheetPage.frames().find(item => item.url().endsWith('/sheet-frame.html')), 'Sheet frame');
    await frame.waitForFunction(() => window.nozeliSheetEditor?.getAllSheets()?.length && document.querySelector('#sheet')?.inert === false);
    const {viewId} = await call(sheetPage, 'workspace.bootstrap');
    return {frame, viewId};
  };
  const waitClosed = viewId => until(async () => {
    const {layout} = await call(shell, 'workspace.snapshot', {projectId});
    return !layout.views[viewId];
  }, 'XLSX document closed');
  const closeSheet = async (viewId, expectConfirmation=false) => {
    if(!expectConfirmation)await waitSaved(sheetPage);
    await sheetPage.locator('#close-subject').click();
    if(expectConfirmation)await sheetPage.locator('#action-confirmation[open] #action-confirmation-accept').click();
    await waitClosed(viewId);
  };
  const chatRoundTrip = async () => {
    await shell.locator('#workspace-open-conversation').click();
    const chat = await scope(state => state.kind === 'conversation' && state.projectId === projectId);
    await chat.waitForSelector('#conversation-head', {visible: true});
    await chat.waitForFunction(() => !document.querySelector('#composer')?.disabled && document.querySelector('#composer')?.checkVisibility());
    await chat.locator('[data-chat-window-action="chat-workspace-close"]').click();
    await shell.waitForSelector('#workspace-open-conversation.conversation-minimized', {visible: true});
  };
  const returnToSheet = async viewId => {
    const owner = sheetPage;
    const active = await openDoc(name);
    assert.equal(active, owner, 'conversation navigation must retain the live XLSX renderer');
    assert.equal((await call(active, 'workspace.bootstrap')).viewId, viewId);
  };
  const failingSave = async message => {
    await sheetPage.waitForFunction(text => {
      const failure = document.querySelector('#save-failure');
      return !failure?.hidden && document.querySelector('#save-error')?.textContent.includes(text);
    }, {timeout: xlsxTimeout}, message);
    const error = await sheetPage.$eval('#save-error', node => node.textContent);
    const recovery = error.match(/恢复副本：(.+)$/)?.[1];
    assert.ok(recovery, 'save failure must report the retained recovery path: ' + error);
    return recovery;
  };
  const assertWorksheetEdit = async (bytes, value) => {
    const xml = await (await JSZip.loadAsync(bytes)).file(worksheet).async('string');
    const a1 = xml.match(/<c\b[^>]*\br="A1"[^>]*>[\s\S]*?<\/c>/)?.[0];
    assert.ok(a1?.includes(value), 'A1 in the XLSX must contain the exact edit');
  };
  const editCell = async (frame, value) => {
    await frame.evaluate(text => nozeliSheetEditor.setCellValue(0, 0, text), value);
    await frame.waitForFunction(text => nozeliSheetEditor.getCellValue(0, 0) === text, {}, value);
  };
  const recoverAndClose = async ({frame, viewId, value, onDisk, recovery}) => {
    await chatRoundTrip();
    await returnToSheet(viewId);
    assert.equal(await frame.evaluate(() => nozeliSheetEditor.getCellValue(0, 0)), value, 'the failed XLSX edit must survive opening and closing chat');
    assert.deepEqual(await fs.readFile(source), onDisk);

    await closeSheet(viewId,true);
    // The save failure's XLSX copy and the close recovery record are separate guarantees.
    const database = path.resolve(path.dirname(recovery), '..', 'recovery.sqlite');
    const db = new DatabaseSync(database, {readOnly: true});
    let candidate;
    try {
      const row = db.prepare("SELECT value FROM records WHERE collection='recovery' AND id=?").get(`workspace:${viewId}`);
      candidate = row && JSON.parse(row.value).candidate;
    } finally {
      db.close();
    }
    assert.ok(candidate?.bytes, 'close must durably retain the edited XLSX');
    await assertWorksheetEdit(decodeRecoveryBytes(candidate.bytes), value);
    assert.deepEqual(await fs.readFile(source), onDisk, 'recovery and close must preserve the current original bytes');
  };

  cleanupConversation = await configureNativeConversation(shell);
  await until(async () => (await call(shell, 'managed.status', {projectId})).ready, 'native conversation ready');

  let sheet;
  if (posix) {
    await fs.chmod(source, 0o644);
    const changeWritePermission = async (from,apply=true,beforeApply) => {
      await shell.locator(`#file-tree button[data-path="${name}"]`).click({button:'right'});
      await shell.locator('#file-tree-menu [data-command="permissions"]').click();
      const checkbox='#file-tree-dialog[open] #file-tree-owner-write';
      await shell.waitForSelector(checkbox,{visible:true,timeout:xlsxTimeout});
      assert.equal(await shell.$eval(checkbox,node=>node.checked),from);
      await shell.locator(checkbox).click();
      if(apply) {
        await beforeApply?.();
        await shell.locator('#file-tree-dialog button[type="submit"]').click();
        await until(async()=>((await fs.stat(source)).mode&0o777)===(from?0o444:0o644),'file permissions applied');
      } else await shell.keyboard.press('Escape');
      await shell.waitForSelector('#file-tree-dialog[open]',{hidden:true,timeout:xlsxTimeout});
    };
    await changeWritePermission(true,false);
    assert.equal((await fs.stat(source)).mode&0o777,0o644);
    await changeWritePermission(true);
    sheet=await openSheet();
    const {frame,viewId}=sheet;
    assert.equal(await frame.evaluate(() => nozeliSheetEditor.getCellValue(0, 0)), '原始单元格');
    await sheetPage.waitForFunction(() => {
      const status = document.querySelector('#save-status');
      return status?.dataset.state === 'readonly' && status.textContent.includes('原文件只读') && status.checkVisibility();
    });
    await sheetPage.bringToFront();
    await frame.waitForSelector('.nozeli-chart-overlay[data-readonly="true"]');
    assert.equal(await frame.$('#notice:not([hidden]), .nozeli-chart-toolbar'),null);
    await frame.focus('.fortune-sheet-overlay');
    await keyboardSheetMenu(frame);
    assert.deepEqual(await frame.$$eval('#sheet-context-menu > button',items=>items.map(node=>node.dataset.command)),['copy','find']);
    await sheetPage.keyboard.press('Escape');
    await chatRoundTrip();
    await returnToSheet(viewId);
    assert.deepEqual(await fs.readFile(source), original, 'reading and chat must preserve a workbook opened as 0444');
    assert.equal((await fs.stat(source)).mode & 0o777, 0o444);
    const selection=await frame.evaluate(()=>nozeliSheetEditor.getSelection());
    await changeWritePermission(false);
    await frame.waitForFunction(()=>document.querySelector('#luckysheet-functionbox-cell').isContentEditable);
    await frame.waitForSelector('#notice:not([hidden]) #sheet-insert-chart:enabled',{visible:true});
    assert.deepEqual(await frame.evaluate(()=>nozeliSheetEditor.getSelection()),selection);
    const pending='PERMISSION_REVOKED_EDIT';
    await changeWritePermission(true,true,()=>editCell(frame,pending));
    await frame.waitForSelector('#notice[hidden]');
    await frame.waitForFunction(()=>!document.querySelector('#luckysheet-functionbox-cell').isContentEditable);
    await sheetPage.waitForFunction(()=>document.querySelector('#save-status').textContent.includes('未保存编辑'));
    assert.equal(await frame.evaluate(()=>nozeliSheetEditor.getCellValue(0,0)),pending);
    assert.deepEqual(await fs.readFile(source),original);
    await changeWritePermission(false);
    await frame.waitForFunction(()=>document.querySelector('#luckysheet-functionbox-cell').isContentEditable);
    await frame.waitForSelector('#notice:not([hidden]) #sheet-format:enabled',{visible:true});
    await until(async()=>!(await fs.readFile(source)).equals(original),'draft saves after granting write again');
    await waitSaved(sheetPage);
    await assertWorksheetEdit(await fs.readFile(source),pending);
    assert.equal((await call(sheetPage,'workspace.bootstrap')).viewId,viewId);
    report.checks.push('Right-click permission changes update the same XLSX editor and keep its selection; revoking write retains unsaved cells, regranting saves them without closing the tab');
  } else sheet=await openSheet();
  const beforeMultiline=await fs.readFile(source);
  const savedText = 'JOURNEY_XLSX_AUTOSAVE_中文';
  const multiline = savedText + '\n' + 'Styled cell text for the second line. '.repeat(5).trimEnd();
  await sheetPage.bringToFront();
  await sheet.frame.click('canvas', {offset: {x: 80, y: 30}});
  await sheet.frame.waitForFunction(() => {
    const selected = nozeliSheetEditor.getSelection()?.[0];
    return selected?.row[0] === 0 && selected?.column[0] === 0;
  });
  await sheet.frame.locator('#luckysheet-functionbox-cell').click();
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await sheetPage.keyboard.down(modifier);
  await sheetPage.keyboard.press('a');
  await sheetPage.keyboard.up(modifier);
  await sheetPage.keyboard.sendCharacter(multiline);
  // Leave the real formula editor focused without pressing Enter or clicking out.
  const formulaSaved = await until(async () => {
    const bytes = await fs.readFile(source);
    return !bytes.equals(beforeMultiline) && bytes;
  }, 'XLSX autosave while the formula input is still open');
  await waitSaved(sheetPage);
  await assertWorksheetEdit(formulaSaved, multiline);
  report.saves.sheet = 'autosave';
  await closeSheet(sheet.viewId);
  sheet = await openSheet();
  assert.equal(await sheet.frame.evaluate(() => nozeliSheetEditor.getCellValue(0, 0)), multiline);
  report.checks.push('XLSX autosaves pending multiline formula-bar text in styled A1 without Enter and reopens with the exact value and original style');

  // Unlike the formula-bar test above, enter the multiline value physically
  // in the in-grid editor. No synthetic newline or editor API mutation.
  const firstLine = 'JOURNEY_XLSX_GRID_中文', secondLine = 'Second line from Alt+Enter';
  const gridText = `${firstLine}\n${secondLine}`;
  await sheetPage.bringToFront();
  await sheet.frame.click('canvas', {offset: {x: 80, y: 30}});
  await sheetPage.keyboard.press('Enter');
  await sheet.frame.waitForFunction(selector => document.activeElement?.matches(selector) && document.activeElement.isContentEditable, {}, richEditor);
  await sheet.frame.$eval(richEditor,node=>getSelection().selectAllChildren(node));
  await sheetPage.keyboard.sendCharacter(firstLine);
  await sheet.frame.waitForFunction((selector,text)=>document.querySelector(selector).innerText===text,{},richEditor,firstLine);
  await sheetPage.keyboard.down('Alt');
  await sheetPage.keyboard.press('Enter');
  await sheetPage.keyboard.up('Alt');
  await sheet.frame.waitForFunction(selector => document.activeElement?.matches(selector), {}, richEditor);
  await sheetPage.keyboard.sendCharacter(secondLine);
  await sheet.frame.waitForFunction((selector,text)=>document.querySelector(selector).innerText.replace(/\r/g,'')===text,{},richEditor,gridText);
  await sheetPage.keyboard.press('Enter');
  const {bytes: gridSaved, xml: gridXml} = await until(async () => {
    const bytes = await fs.readFile(source);
    const xml = await parsePart(await JSZip.loadAsync(bytes), worksheet);
    return withRef(xml, 'c', 'A1')?.textContent === gridText && {bytes, xml};
  }, 'physical Alt+Enter persists both lines with a single LF');
  const originalA1Style=(await readExcelSheet(original)).getCell('A1').style;
  const multilineStyle={...originalA1Style,alignment:{...originalA1Style.alignment,wrapText:true}};
  assert.deepEqual((await readExcelSheet(formulaSaved)).getCell('A1').style,multilineStyle);
  await waitSaved(sheetPage);
  await assertWorksheetEdit(gridSaved, gridText);
  const rowOne = withRef(gridXml, 'row', '1');
  assert.ok(!rowOne.hasAttribute('ht') && !rowOne.hasAttribute('customHeight'), 'automatic multiline height must not become a manually sized row');
  const gridCell=(await readExcelSheet(gridSaved)).getCell('A1');
  assert.equal(gridCell.value,gridText);
  assert.deepEqual(gridCell.style,multilineStyle);
  report.checks.push('Physical Alt+Enter in the grid saves exactly one LF and keeps automatic row height and original A1 style');

  await exerciseSheetFormatting(sheet.frame, source, waitSaved);
  const formatted = await fs.readFile(source);
  const formattedXml = await assertPreservedXlsx(original, formatted);
  const formattedSheet = await readExcelSheet(formatted);
  const originalSheet = await readExcelSheet(original);
  const numeric = formattedSheet.getCell('B2');
  assert.equal(numeric.value, 10);
  assert.equal(numeric.numFmt, '0.00');
  assert.equal(numeric.font.bold, true);
  assert.equal(numeric.font.italic, true);
  assert.equal(numeric.font.size, 18);
  assert.equal(numeric.font.color.argb.slice(-6).toUpperCase(), '275FA8');
  assert.equal(numeric.fill.pattern, 'solid');
  assert.equal(numeric.fill.fgColor.argb.slice(-6).toUpperCase(), 'F7D676');
  assert.equal(numeric.alignment.horizontal, 'right');
  assert.equal(numeric.alignment.vertical, 'top');
  assert.equal(numeric.alignment.wrapText, true);
  for (const side of ['top', 'right', 'bottom', 'left']) assert.equal(numeric.border[side].style, 'thin');
  assert.equal(formattedSheet.getColumn('A').width, originalSheet.getColumn('A').width);
  assert.equal(formattedSheet.getColumn('B').width, 20); // 140 px / 7 px per character.
  assert.equal(formattedSheet.getRow(2).height, 67.5); // 90 px * 0.75 pt/px.
  assert.equal(withRef(formattedXml, 'row', '2').getAttribute('customHeight'), '1');
  assert.ok([...formattedXml.getElementsByTagName('col')].some(col => +col.getAttribute('min') === 2 && +col.getAttribute('max') === 2 && col.getAttribute('customWidth') === '1'), 'B must be persisted as a custom-width column');
  assert.equal(formattedSheet.getCell('A1').value, gridText);
  assert.deepEqual(formattedSheet.getCell('A1').style, multilineStyle);
  assert.equal(formattedSheet.getCell('C2').value, 'Merge anchor');
  assert.equal(formattedSheet.getCell('D2').master.address, 'C2');
  assert.equal(formattedSheet.getCell('E1').master.address, 'D1');

  await closeSheet(sheet.viewId);
  sheet = await openSheet();
  assert.deepEqual(await fs.readFile(source), formatted, 'reopening the formatted workbook must not rewrite it');
  await sheet.frame.waitForFunction(expected => {
    const current = nozeliSheetEditor.getAllSheets()[0];
    return nozeliSheetEditor.getCellValue(0, 0) === expected && current.data?.[1]?.[1]?.bl === 1 && current.config?.merge?.['1_2']?.cs === 2;
  }, {}, gridText);
  await sheetPage.bringToFront();
  await sheet.frame.click('canvas', {offset: {x: 80, y: 30}});
  await selectSheetRange(sheet.frame, 1, 2, 3);
  await sheetCommand(sheet.frame, 'unmerge');
  await sheet.frame.waitForFunction(() => !nozeliSheetEditor.getSheet().config?.merge?.['1_2']);
  await saveShortcut(sheetPage);
  let saved = await until(async()=>{const bytes=await fs.readFile(source);return !bytes.equals(formatted)&&bytes;},'unmerge saved to disk');
  await waitSaved(sheetPage);
  const unmerged = await readExcelSheet(saved);
  assert.equal(unmerged.getCell('D2').isMerged, false);
  assert.equal(unmerged.getCell('C2').value, 'Merge anchor');
  assert.equal(unmerged.getCell('E1').master.address, 'D1');
  assert.deepEqual(unmerged.getCell('B2').style, numeric.style);
  assert.equal(unmerged.getRow(2).height, 67.5);
  assert.equal(unmerged.getColumn('B').width, 20);
  await sheet.frame.evaluate(()=>nozeliSheetEditor.setCellFormat(1,1,'un',1));
  await sheetPage.waitForFunction(()=>!document.querySelector('#save-failure').hidden&&document.querySelector('#save-error').textContent.includes('不支持'));
  assert.deepEqual(await fs.readFile(source),saved,'unsupported format must not modify the workbook');
  await sheet.frame.evaluate(()=>nozeliSheetEditor.handleUndo());
  await sheetPage.waitForFunction(()=>document.querySelector('#save-failure').hidden);
  const beforeUndo=await JSZip.loadAsync(saved);
  saved=await fs.readFile(source);
  const afterUndo=await JSZip.loadAsync(saved);
  assert.deepEqual(Object.keys(afterUndo.files).sort(),Object.keys(beforeUndo.files).sort());
  for(const name of Object.keys(beforeUndo.files))if(!beforeUndo.files[name].dir)assert.deepEqual(await afterUndo.file(name).async('nodebuffer'),await beforeUndo.file(name).async('nodebuffer'),name);
  report.checks.push('Unsupported formatting cannot alter the workbook, and undo restores normal saving');
  report.checks.push('Native XLSX formatting, manual sizing and safe merge/unmerge survive save and reopen; unsafe merge is disabled; unedited sheets, original styles and chart parts are preserved');

  if (posix) {
    const value = 'JOURNEY_XLSX_READONLY_DRAFT_中文';
    await fs.chmod(source, 0o444);
    await editCell(sheet.frame, value);
    const recovery = await failingSave('只读');
    await assertWorksheetEdit(await fs.readFile(recovery), value);
    await recoverAndClose({...sheet, value, onDisk: saved, recovery});
    assert.equal((await fs.stat(source)).mode & 0o777, 0o444);
    await fs.chmod(source, 0o644);
    sheet = await openSheet();
    report.checks.push('chmod after XLSX open causes an autosave failure, preserves the live edit across native chat, and lets explicit close retain the edited workbook');
  }

  const externalZip = await JSZip.loadAsync(saved);
  const externalMarker = 'JOURNEY_XLSX_EXTERNAL_CELL';
  const xml = await externalZip.file(worksheet).async('string');
  externalZip.file(worksheet, xml.replace(/<c\b[^>]*\br="B1"[^>]*>[\s\S]*?<\/c>/, `<c r="B1" t="inlineStr"><is><t>${externalMarker}</t></is></c>`));
  const external = await externalZip.generateAsync({type: 'nodebuffer'});
  const externalPath = path.join(out, 'external.xlsx');
  await fs.writeFile(externalPath, external);
  const value = 'JOURNEY_XLSX_CONFLICT_DRAFT_中文';
  await sheet.frame.evaluate(text => nozeliSheetEditor.setCellValue(0, 0, text), value);
  await fs.rename(externalPath, source);
  const recovery = await failingSave('原文件已被其他操作修改');
  await assertWorksheetEdit(await fs.readFile(recovery), value);
  await recoverAndClose({...sheet, value, onDisk: external, recovery});
  sheet = await openSheet();
  assert.deepEqual(await sheet.frame.evaluate(() => [nozeliSheetEditor.getCellValue(0, 0), nozeliSheetEditor.getCellValue(0, 1)]), [gridText, externalMarker]);
  const chartSelector='.nozeli-chart-overlay';
  await sheet.frame.waitForSelector(`${chartSelector} canvas`,{visible:true});
  await sheet.frame.locator(`${chartSelector} header`).click();
  await sheet.frame.locator(`${chartSelector} [data-chart-action="edit"]`).click();
  const chartTitle='JOURNEY_CHART_TITLE';
  const chartDialog='dialog[aria-label="编辑图表"][open]';
  await sheet.frame.locator(`${chartDialog} input[maxlength="250"]`).fill(chartTitle);
  const rangeInput=`${chartDialog} input[maxlength="255"]`;
  await sheet.frame.locator(rangeInput).fill('[other.xlsx]Sheet!A1');
  await sheet.frame.locator(`${chartDialog} [data-chart-action="apply"]`).click();
  await sheet.frame.waitForFunction(selector=>document.querySelector(`${selector} [role="alert"]`)?.textContent.includes('有效'),{},chartDialog);
  await sheet.frame.locator(rangeInput).fill("'数据表'!$B$2:$B$4");
  await sheet.frame.$eval(`${chartDialog} input[type="color"]`,input=>{input.value='#e8effc';});
  await sheet.frame.locator(`${chartDialog} [data-chart-action="apply"]`).click();
  await sheet.frame.waitForFunction((selector,title)=>document.querySelector(`${selector} header`)?.textContent===title,{},chartSelector,chartTitle);
  await saveShortcut(sheetPage);
  const chartSaved=await until(async()=>{
    const bytes=await fs.readFile(source);
    const zip=await JSZip.loadAsync(bytes);
    return (await zip.file('xl/charts/chart1.xml').async('string')).includes(chartTitle)&&zip;
  },'edited chart title saved into XLSX');
  const chartXml=await parsePart(chartSaved,'xl/charts/chart1.xml');
  assert.ok([...chartXml.getElementsByTagName('f')].some(node=>node.textContent==="'数据表'!$B$2:$B$4"));
  assert.ok([...chartXml.getElementsByTagName('a:srgbClr')].some(node=>node.getAttribute('val')==='E8EFFC'));
  assert.deepEqual([...chartXml.getElementsByTagName('pt')].map(node=>node.textContent),['10','20','30']);
  const previous=await JSZip.loadAsync(external);
  for(const name of Object.keys(previous.files))if(!previous.files[name].dir&&name!=='xl/charts/chart1.xml')assert.equal(await chartSaved.file(name).async('string'),await previous.file(name).async('string'),name);
  await closeSheet(sheet.viewId);
  sheet=await openSheet();
  await sheet.frame.waitForFunction((selector,title)=>document.querySelector(`${selector} header`)?.textContent===title,{},chartSelector,chartTitle);
  const position=()=>sheet.frame.$eval(chartSelector,node=>({left:parseFloat(node.style.left),width:parseFloat(node.style.width)}));
  const start=await position();
  const drag=async(selector, dx)=>{
    const handle=await sheet.frame.$(selector),box=await handle.boundingBox();
    assert.ok(box);
    const x=box.x+Math.min(12,box.width/2),y=box.y+box.height/2;
    await sheetPage.mouse.move(x,y);await sheetPage.mouse.down();await sheetPage.mouse.move(x+dx,y,{steps:4});await sheetPage.mouse.up();
  };
  await drag(`${chartSelector} header`,-250);
  await until(async()=>(await position()).left<start.left-100,'chart moves with the pointer');
  await drag(`${chartSelector} [data-chart-action="resize"]`,-26);
  const resized=await until(async()=>{const box=await position();return box.width<start.width-10&&box;},'chart width updated');
  await sheet.frame.locator(`${chartSelector} [data-chart-action="undo"]`).click();
  await until(async()=>Math.abs((await position()).width-start.width)<1,'chart resize undo');
  await sheet.frame.locator(`${chartSelector} [data-chart-action="redo"]`).click();
  await until(async()=>Math.abs((await position()).width-resized.width)<1,'chart resize redo');
  await saveShortcut(sheetPage);
  const drawingSaved=await until(async()=>{
    const zip=await JSZip.loadAsync(await fs.readFile(source));
    const xml=await parsePart(zip,'xl/drawings/drawing1.xml');
    return xml.getElementsByTagName('absoluteAnchor').length>0&&zip;
  },'chart move and resize saved');
  assert.equal(await drawingSaved.file('xl/charts/chart1.xml').async('string'),await chartSaved.file('xl/charts/chart1.xml').async('string'));
  await closeSheet(sheet.viewId);
  sheet=await openSheet();
  await sheet.frame.waitForSelector(`${chartSelector} canvas`,{visible:true});
  assert.ok(Math.abs((await position()).left-resized.left)<1);
  assert.ok(Math.abs((await position()).width-resized.width)<1);
  await sheetPage.screenshot({path:path.join(out,'chart-reopened.png')});
  report.checks.push('Native XLSX chart title, series range, fill, move, resize, undo and redo survive save and reopen; adjacent OOXML parts remain intact');
  await sheet.frame.click('canvas', {offset:{x:80,y:30}});
  await selectSheetRange(sheet.frame,0,0,1,2); // A1:B3
  const beforeCreate=await fs.readFile(source);
  const selectedRange=await sheet.frame.evaluate(()=>nozeliSheetEditor.getSelection());
  // Insert Chart is a top-level grid action, not a Format submenu item.
  report.activeSheetCommand='insertChart';
  await sheet.frame.focus('.fortune-sheet-overlay');
  await keyboardSheetMenu(sheet.frame);
  await sheet.frame.focus('#sheet-context-menu:not([hidden]) > button[data-command="insertChart"]:enabled');
  await sheetPage.keyboard.press('Enter');
  const createDialog='dialog[aria-label="创建图表"][open]';
  await sheet.frame.waitForSelector(createDialog,{visible:true});
  assert.match(await sheet.frame.$eval(`${createDialog} [data-chart-field="value-range"]`,input=>input.value),/\$B\$2:\$B\$3$/);
  await sheetPage.keyboard.press('Escape');
  await sheet.frame.waitForFunction(()=>!document.querySelector('.nozeli-chart-dialog'));
  assert.deepEqual(await sheet.frame.evaluate(()=>nozeliSheetEditor.getSelection()),selectedRange);
  await sheet.frame.focus('#sheet-format');
  await sheetPage.keyboard.press('Tab');
  await sheet.frame.waitForSelector('#sheet-insert-chart:focus');
  await sheetPage.keyboard.press('Enter');
  await sheet.frame.waitForSelector(createDialog,{visible:true});
  const previews=new Set();
  for(const type of ['column','bar','line','area','pie']){
    await sheet.frame.select(`${createDialog} [data-chart-field="type"]`,type);
    previews.add(await sheet.frame.$eval(`${createDialog} canvas`,canvas=>canvas.toDataURL()));
    assert.equal(await sheet.frame.$eval(`${createDialog} .nozeli-chart-axes`,node=>node.hidden&&node.disabled),type==='pie');
  }
  assert.equal(previews.size,5,'each supported type renders a distinct preview');
  await sheet.frame.locator(`${createDialog} [data-chart-action="cancel"]`).click();
  await sheet.frame.waitForSelector('#sheet-insert-chart:focus');
  await sheet.frame.waitForFunction(()=>!document.querySelector('.nozeli-chart-dialog'));
  assert.deepEqual(await fs.readFile(source),beforeCreate,'cancel must not publish the preview');
  assert.equal(await sheet.frame.$$eval(chartSelector,nodes=>nodes.length),1);
  await sheet.frame.locator('#sheet-insert-chart').click();
  await sheet.frame.waitForSelector(createDialog,{visible:true});
  assert.deepEqual(await sheet.frame.$$eval(`${createDialog} .nozeli-chart-fields > fieldset > legend`,nodes=>nodes.map(n=>n.textContent).sort()),['数据','外观','元素'].sort());
  report.sheetViewports=[];
  for(const target of [601,599,390]){
    const height=target===390?430:640;
    await sheetPage.setViewport({width:target,height});
    const inset=await sheetPage.evaluate(()=>innerWidth-document.querySelector('#word-host iframe').clientWidth);
    if(inset)await sheetPage.setViewport({width:target+inset,height});
    await sheet.frame.waitForFunction(width=>innerWidth===width,{},target);
    await sheet.frame.focus(`${createDialog} [data-chart-field="title"]`);
    assert.ok(await sheetPage.$eval('#word-host iframe',node=>node.getBoundingClientRect().bottom<=innerHeight+1),'host must not crop the iframe footer');
    await sheet.frame.focus(`${createDialog} [data-chart-field="value-axis"]`);
    const metrics=await sheet.frame.$eval(createDialog,modal=>{
      const visible=selector=>{
        const node=modal.querySelector(selector),b=node.getBoundingClientRect();
        return b.width>0&&b.height>0&&b.left>=0&&b.right<=innerWidth&&b.top>=0&&b.bottom<=innerHeight&&node.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));
      };
      const fields=modal.querySelector('.nozeli-chart-fields');
      return {width:innerWidth,height:innerHeight,preview:visible('canvas'),apply:visible('[data-chart-action="apply"]'),cancel:visible('[data-chart-action="cancel"]'),axes:visible('[data-chart-field="value-axis"]'),overflow:fields.scrollWidth-fields.clientWidth};
    });
    report.sheetViewports.push(metrics);
    assert.ok(metrics.preview&&metrics.apply&&metrics.cancel&&metrics.axes&&metrics.overflow<=1,JSON.stringify(metrics));
    await sheetPage.screenshot({path:path.join(out,`chart-${target}.png`)});
  }
  await sheetPage.setViewport(null);
  const newTitle='JOURNEY_NEW_CHART';
  await sheet.frame.locator(`${createDialog} input[maxlength="250"]`).fill(newTitle);
  await sheet.frame.select(`${createDialog} [data-chart-field="type"]`,'line');
  await sheet.frame.locator(`${createDialog} [data-chart-field="category-axis"]`).fill('类别');
  await sheet.frame.locator(`${createDialog} [data-chart-field="value-axis"]`).fill('数量');
  for(const option of ['legend','labels']){
    const selector=`${createDialog} [data-chart-field="${option}"]`;
    if(!await sheet.frame.$eval(selector,node=>node.checked))await sheet.frame.locator(selector).click();
  }
  await sheet.frame.locator(`${createDialog} [data-chart-action="add-series"]`).click();
  await sheet.frame.locator(`${createDialog} .nozeli-chart-series-row:last-child [data-chart-field="series-name"]`).fill('合计系列');
  await sheet.frame.locator(`${createDialog} .nozeli-chart-series-row:last-child [data-chart-field="value-range"]`).fill('B3:B4');
  await sheet.frame.select(`${createDialog} [data-chart-field="type"]`,'pie');
  await sheet.frame.locator(`${createDialog} [data-chart-action="apply"]`).click();
  await sheet.frame.waitForFunction(()=>document.querySelector('.nozeli-chart-dialog[open] [role="alert"]')?.textContent.includes('饼图'));
  await sheet.frame.select(`${createDialog} [data-chart-field="type"]`,'line');
  await sheetPage.screenshot({path:path.join(out,'chart-create-preview.png')});
  await sheet.frame.locator(`${createDialog} [data-chart-action="apply"]`).click();
  const created=`${chartSelector}[aria-label="${newTitle}"]`;
  await sheet.frame.waitForSelector(created);
  const readDrawing=async()=>parsePart(await JSZip.loadAsync(await fs.readFile(source)),'xl/drawings/drawing1.xml');
  await until(async()=>(await readDrawing()).getElementsByTagNameNS('*','graphicFrame').length===2,'second chart saved');
  const createdZip=await JSZip.loadAsync(await fs.readFile(source));
  const chartParts=Object.keys(createdZip.files).filter(name=>/^xl\/charts\/[^/]+\.xml$/.test(name));
  let newPart;
  for(const name of chartParts)if((await createdZip.file(name).async('string')).includes(newTitle))newPart=name;
  assert.ok(newPart,'new chart has an OOXML part');
  const nativeChart=await parsePart(createdZip,newPart);
  for(const tag of ['lineChart','legend','dLbls'])assert.equal(nativeChart.getElementsByTagNameNS('*',tag).length,1,tag);
  for(const title of ['类别','数量'])assert.ok([...nativeChart.getElementsByTagNameNS('*','t')].some(node=>node.textContent===title));
  assert.equal(nativeChart.getElementsByTagNameNS('*','ser').length,2);
  await waitSaved(sheetPage);
  const chartBytes=await fs.readFile(source);
  await chatRoundTrip();await returnToSheet(sheet.viewId);
  await sheet.frame.waitForSelector(created);
  assert.deepEqual(await fs.readFile(source),chartBytes,'the chart and native formatting survive chat without another write');
  assert.ok(await sheetPage.$eval('#save-failure',node=>node.hidden));
  report.checks.push('One-action and keyboard chart creation use the selected rectangle; cancel, five previews, invalid pie, narrow controls and chat round-trip');
  await closeSheet(sheet.viewId);
  sheet=await openSheet();
  await sheet.frame.waitForSelector(created);
  await sheet.frame.focus(created);
  await sheet.frame.focus(`${created} [data-chart-action="edit"]`);
  await sheetPage.keyboard.press('Enter');
  const editDialog='dialog[aria-label="编辑图表"][open]';
  await sheet.frame.select(`${editDialog} [data-chart-field="type"]`,'column');
  await sheet.frame.locator(`${editDialog} .nozeli-chart-series-row:last-child [data-chart-action="remove-series"]`).click();
  await sheet.frame.locator(`${editDialog} [data-chart-action="apply"]`).click();
  await until(async()=>{
    const zip=await JSZip.loadAsync(await fs.readFile(source));
    const xml=zip.file(newPart)&&await parsePart(zip,newPart);
    return xml&&xml.getElementsByTagNameNS('*','barChart').length===1&&xml.getElementsByTagNameNS('*','ser').length===1;
  },'modified chart type saved');
  const chartPixels=()=>sheet.frame.$eval(`${created} canvas`,node=>node.toDataURL());
  const beforeCellChange=await chartPixels();
  await sheet.frame.evaluate(()=>nozeliSheetEditor.setCellValue(1,1,42));
  await until(async()=>(await chartPixels())!==beforeCellChange,'chart preview follows edited cells');
  await until(async()=>{
    const zip=await JSZip.loadAsync(await fs.readFile(source));
    const xml=await parsePart(zip,newPart);
    return [...xml.getElementsByTagNameNS('*','numCache')].some(cache=>[...cache.getElementsByTagNameNS('*','pt')].some(point=>point.textContent==='42'));
  },'chart cache follows saved cell data');
  for(const [type,width,height,tag] of [['bar',120,90,'barChart'],['area',1600,900,'areaChart'],['pie',320,180,'pieChart']]){
    await sheet.frame.focus(created);await sheetPage.keyboard.press('Enter');
    await sheet.frame.waitForSelector(editDialog,{visible:true});
    await sheet.frame.select(`${editDialog} [data-chart-field="type"]`,type);
    for(const [field,value] of Object.entries({width,height}))await sheet.frame.locator(`${editDialog} [data-chart-field="${field}"]`).fill(String(value));
    await sheet.frame.locator(`${editDialog} [data-chart-action="apply"]`).click();
    await until(async()=>{
      const xml=await parsePart(await JSZip.loadAsync(await fs.readFile(source)),newPart);
      return xml.getElementsByTagNameNS('*',tag).length===1&&(type!=='bar'||xml.getElementsByTagNameNS('*','barDir')[0]?.getAttribute('val')==='bar');
    },`${type} chart saved`);
    await sheet.frame.focus(created);
    assert.ok(await sheet.frame.$eval(created,node=>{
      const title=node.querySelector('header').getBoundingClientRect();
      const buttons=[...node.querySelectorAll('.nozeli-chart-toolbar button')];
      return buttons.length===4&&buttons.every(button=>{
        const box=button.getBoundingClientRect();
        return box.width&&box.height&&(box.bottom<=title.top||box.top>=title.bottom)&&button===document.elementFromPoint(box.left+box.width/2,box.top+box.height/2);
      });
    }),`${width} × ${height} chart actions must not overlap the title or clip outside the grid`);
  }
  await sheet.frame.focus(created);
  await sheet.frame.focus(`${created} [data-chart-action="delete"]`);
  await sheetPage.keyboard.press('Enter');
  await sheet.frame.waitForSelector(created,{hidden:true});
  await until(async()=>(await readDrawing()).getElementsByTagNameNS('*','graphicFrame').length===1,'deleted chart detached');
  const retainedChart=`${chartSelector}[aria-label="${chartTitle}"]`;
  const chartHistory=async action=>{
    await sheet.frame.focus(retainedChart);
    await sheet.frame.focus(`${retainedChart} [data-chart-action="${action}"]`);
    await sheetPage.keyboard.press('Enter');
  };
  await chartHistory('undo');
  await sheet.frame.waitForSelector(created);
  await until(async()=>(await readDrawing()).getElementsByTagNameNS('*','graphicFrame').length===2,'chart deletion undone on disk');
  await chartHistory('redo');
  await sheet.frame.waitForSelector(created,{hidden:true});
  await until(async()=>(await readDrawing()).getElementsByTagNameNS('*','graphicFrame').length===1,'chart deletion redone on disk');
  await closeSheet(sheet.viewId);
  sheet=await openSheet();
  await sheet.frame.waitForSelector(`${chartSelector}[aria-label="${chartTitle}"]`);
  assert.equal(await sheet.frame.$(created),null);
  report.checks.push('Native XLSX chart creation from selection, multi-series configuration, legend, labels, axis titles, type conversion, live and saved source data, deletion, undo, redo and reopen preserve the neighboring chart');
  await closeSheet(sheet.viewId);
  report.checks.push('External XLSX digest conflict preserves original bytes, allows native chat, retains the draft on explicit close, and reopens the externally edited source');
}

try {
  launch(); await connect();
  shell = await scope(state => state.role === 'shell'); await dismiss(shell);
  const picked = await call(shell, 'project.pick'); const projectId = picked.project.id; report.projectId = projectId;
  await shell.reload({waitUntil: 'domcontentloaded'}); await shell.waitForFunction(() => window.__nozeliReady); await dismiss(shell);
  await shell.locator(`#recent [data-project-id="${projectId}"]`).click();

  const openDoc = async name => {
    await shell.locator(`#file-tree button[data-path="${name}"]`).click();
    return until(async () => {
      for (const page of await browser.pages()) {
        const state = await page.evaluate(async () => (await window.nozeli.invoke('workspace.bootstrap', {})).value).catch(() => null);
        if (state && state.kind === 'document' && state.relPath === name) {
          if (xlsxOnly) page.setDefaultTimeout(xlsxTimeout);
          await page.waitForFunction(() => window.__nozeliReady);
          return page;
        }
      }
    }, 'document page for ' + name);
  };
  const waitSaved = page => page.waitForFunction(() => document.querySelector('#save-status')?.dataset?.state === 'saved', {timeout: xlsxOnly ? xlsxTimeout : 25000, polling: 200});

  if (xlsxOnly) await runXlsxJourney(openDoc, projectId, waitSaved);
  else await runFullJourney(openDoc, projectId, waitSaved);

  // ---- Graceful quit with an exact exit receipt. ----
  if (xlsxOnly || process.platform === 'darwin') {
    inspector = await MainObserver.connect(await until(() => log.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/)?.[1], 'main inspector'));
    await inspector.evaluate('setTimeout(()=>process.mainModule.require("electron").app.quit(),0);true');
    inspector.close(); inspector = null;
  } else await call(shell, 'session.requestClose');
  const gracefulTimeout = xlsxOnly ? xlsxTimeout : 20000;
  const graceful = await Promise.race([exited, pause(gracefulTimeout).then(() => null)]);
  if (!graceful) {
    report.exits.session2 = await stop();
    throw Error(`Graceful close did not exit in ${gracefulTimeout / 1000}s; forced exit receipt ${JSON.stringify(report.exits.session2)}`);
  }
  report.exits.session2 = graceful;
  assert.deepEqual(graceful, {code: 0, signal: null}, 'graceful close must exit cleanly');
  report.ok = true;
} catch (error) {
  report.error = error.stack;
  process.exitCode = 1;
  report.documentStates = {};
  if(browser)report.openPages=await Promise.all((await browser.pages()).map(page=>page.evaluate(()=>({url:location.pathname,status:document.querySelector('#save-status')?.textContent,unsupported:document.querySelector('#unsupported')?.textContent,toast:document.querySelector('#toast')?.textContent})).catch(()=>null)));
  for (const [kind, page] of [['word', wordPage], ['sheet', sheetPage], ['ppt', pptPage]]) {
    if (!page) continue;
    report.documentStates[kind] = await page.evaluate(() => {const status = document.querySelector('#save-status');return {status: status?.dataset?.state, message: status?.textContent, error: document.querySelector('#save-error')?.textContent, focused: document.hasFocus(), active: document.activeElement?.tagName};}).catch(() => null);
  }
  await sheetPage?.screenshot({path: path.join(out, 'failure-sheet.png')}).catch(() => {});
  await wordPage?.screenshot({path: path.join(out, 'failure.png')}).catch(() => {});
  if (pptPage) {
    await pptPage.screenshot({path: path.join(out, 'failure-ppt.png')}).catch(() => {});
    const frame = pptPage.frames().find(item => item.url().includes('/ppt-vendor/'));
    report.pptGeometry = await frame?.evaluate(() => ({viewport: {width: innerWidth, height: innerHeight}, titles: [...document.querySelectorAll('.editable-element .ProseMirror')].filter(node => node.textContent.includes('NOZELI_PPTIST_TITLE')).map(node => {const rect = node.getBoundingClientRect();return {connected: node.isConnected, visible: node.checkVisibility(), rect: {x: rect.x, y: rect.y, width: rect.width, height: rect.height}};})})).catch(() => null);
  }
} finally {
  if (cleanupConversation) {
    try { await cleanupConversation(); } catch (error) { report.ok = false; report.error ??= error.stack; process.exitCode = 1; }
  }
  try { await inspector?.close(); } catch {}
  if (process.exitCode && child.exitCode === null) report.exits.forced = await stop();
  else if (child.exitCode === null) await stop();
  await fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  await fs.writeFile(path.join(out, 'electron-session-logs.json'), JSON.stringify(logs.map(session => session.text), null, 2));
  console.log(JSON.stringify(report));
}

async function runFullJourney(openDoc, projectId, waitSaved) {
  // ---- DOCX: real engine edit, explicit save, ZIP XML on disk. ----
  const wordMarker = 'JOURNEY_WORD_中文_7401'; report.markers.word = wordMarker;
  wordPage = await openDoc('sample.docx');
  let frame = await until(() => wordPage.frames().find(f => f.url().endsWith('/word-frame.html')), 'Word frame');
  await frame.waitForFunction(() => window.nozeliWordEditor?.activeEditor, {timeout: 90000});
  await frame.evaluate(() => {const editor = window.nozeliWordEditor.activeEditor; editor.commands.setTextSelection(1); editor.view.focus();});
  await wordPage.keyboard.type(wordMarker + ' ');
  await wordPage.keyboard.sendCharacter('中文旅程编辑 ');
  await frame.waitForFunction(marker => window.nozeliWordEditor.activeEditor.state.doc.textContent.includes(marker), {timeout: 30000}, wordMarker);
  await wordPage.waitForFunction(() => document.querySelector('#save-status')?.dataset?.state === 'dirty', {timeout: 20000});
  report.saves.word = await explicitSave(wordPage, () => waitSaved(wordPage));
  const docxSaved = await fs.readFile(path.join(project, 'sample.docx'));
  const wordXml = await (await JSZip.loadAsync(docxSaved)).file('word/document.xml').async('string');
  assert.match(wordXml, new RegExp(wordMarker), 'saved DOCX must contain the edited marker');
  assert.match(wordXml, /中文旅程编辑/, 'saved DOCX must contain the Chinese edit');
  assert.equal(wordXml.split(wordMarker).length - 1, 1, 'marker must occur exactly once in word/document.xml');
  await wordPage.screenshot({path: path.join(out, 'word-saved.png')});
  report.checks.push('DOCX actual engine edit + explicit save + saved ZIP word/document.xml verified');

  // ---- XLSX: engine cell edits, explicit save, ZIP worksheet values. ----
  const sheetMarker = 'JOURNEY_SHEET_中文_7402'; report.markers.sheet = sheetMarker;
  // A slow renderer used to publish ready while its baseline was still [].
  // Throttle the real new document target before Fortune's initialization.
  const slowSheetSessions = [];
  const slowSheetTarget = target => {
    if (target.type() !== 'page') return;
    slowSheetSessions.push((async () => {
      const session = await target.createCDPSession();
      await session.send('Emulation.setCPUThrottlingRate', {rate: 8});
      return session;
    })().then(session => ({session}), error => ({error})));
  };
  browser.on('targetcreated', slowSheetTarget);
  let sheetFrame;
  try {
    sheetPage = await openDoc('sample.xlsx');
    sheetFrame = await until(() => sheetPage.frames().find(f => f.url().endsWith('/sheet-frame.html')), 'Sheet frame');
    await sheetFrame.waitForFunction(() => window.nozeliSheetEditor?.getAllSheets()?.length, {timeout: 90000});
    await sheetFrame.waitForFunction(() => !document.querySelector('#sheet')?.inert, {timeout: 90000});
  } finally {
    browser.off('targetcreated', slowSheetTarget);
    const results = await Promise.all(slowSheetSessions);
    for (const {session} of results) if (session) {
      await session.send('Emulation.setCPUThrottlingRate', {rate: 1});
      await session.detach();
    }
    const failed = results.find(result => result.error);
    if (failed) throw failed.error;
  }
  await sheetPage.bringToFront();
  await sheetFrame.locator('#sheet').click();
  report.sheetOriginalA1 = await sheetFrame.evaluate(() => nozeliSheetEditor.getCellValue(0, 0));
  await sheetFrame.evaluate(marker => nozeliSheetEditor.setCellValue(0, 0, marker), sheetMarker);
  await sheetFrame.waitForFunction(marker => nozeliSheetEditor.getCellValue(0, 0) === marker, {timeout: 30000}, sheetMarker);
  await sheetFrame.evaluate(() => nozeliSheetEditor.setCellValue(1, 1, 47012));
  await sheetFrame.waitForFunction(() => Number(nozeliSheetEditor.getCellValue(1, 1)) === 47012, {timeout: 30000});
  await sheetPage.waitForFunction(() => document.querySelector('#save-status')?.dataset?.state === 'dirty', {timeout: 20000});
  report.saves.sheet = await explicitSave(sheetPage, () => waitSaved(sheetPage));
  const xlsxSaved = await fs.readFile(path.join(project, 'sample.xlsx'));
  const xzip = await JSZip.loadAsync(xlsxSaved);
  const sheetXml = await xzip.file('xl/worksheets/sheet1.xml').async('string');
  const sharedEntry = xzip.file('xl/sharedStrings.xml');
  const sharedXml = sharedEntry ? await sharedEntry.async('string') : null;
  assert.match(sheetXml + ' ' + (sharedXml ?? ''), new RegExp(sheetMarker), 'saved XLSX must store the edited cell value');
  assert.match(sheetXml, /47012/, 'saved XLSX must store the edited numeric cell');
  await sheetPage.screenshot({path: path.join(out, 'sheet-saved.png')});
  report.checks.push('XLSX slow renderer initialization + engine edits + native save + saved ZIP worksheet values verified');
  await sheetFrame.evaluate(() => nozeliSheetEditor.setCellFormat(1, 0, 'un', 1));
  await sheetFrame.waitForFunction(() => nozeliSheetEditor.getAllSheets()[0].data[1][0].un === 1);
  await explicitSave(sheetPage, () => sheetPage.waitForFunction(() => document.querySelector('#save-status')?.dataset?.state === 'error' && document.querySelector('#save-error')?.textContent.includes('不支持'), {timeout: 15000}));
  assert.deepEqual(await fs.readFile(path.join(project, 'sample.xlsx')), xlsxSaved, 'unsupported formatting must not overwrite the saved workbook');
  await sheetFrame.evaluate(() => nozeliSheetEditor.handleUndo());
  await sheetFrame.waitForFunction(() => nozeliSheetEditor.getAllSheets()[0].data[1][0].un !== 1);
  await explicitSave(sheetPage, () => waitSaved(sheetPage));
  report.checks.push('XLSX unsupported formatting refuses native save without changing source; undo restores saving');

  // ---- PPTX: engine text edit, exported copy via real export path, original untouched. ----
  const pptMarker = 'JOURNEY_PPT_中文_7403'; report.markers.ppt = pptMarker;
  await call(shell, 'workspace.control', {type: 'window-control', action: 'resize', width: 1024, height: 800});
  pptPage = await openDoc('sample.pptx');
  let pptFrame = await until(() => pptPage.frames().find(f => f.url().includes('/ppt-vendor/')), 'PPT frame');
  await pptFrame.waitForFunction(() => window.__nozeliPptist?.store?.slides?.length === 3, {timeout: 90000});
  await pptFrame.waitForSelector('.pptist-editor[data-nozeli-ppt-layout="compact"]', {visible: true});
  await pptFrame.waitForFunction(() => document.querySelector('.canvas')?.getBoundingClientRect().width >= innerWidth * .9 && document.querySelector('.canvas .viewport-wrapper')?.getBoundingClientRect().width >= 150);
  const layoutBaseline = await pptFrame.evaluate(() => {
    window.__ciPptCanvas = document.querySelector('.canvas');
    const canvas = window.__ciPptCanvas.getBoundingClientRect();
    const viewport = document.querySelector('.canvas .viewport-wrapper').getBoundingClientRect();
    return {model: JSON.stringify(window.__nozeliPptist.store.$state), width: innerWidth, canvasWidth: canvas.width, viewportWidth: viewport.width};
  });
  assert(layoutBaseline.width <= 900, 'exercise the actual narrow document viewport');
  assert(layoutBaseline.canvasWidth >= layoutBaseline.width * .9, 'sidebars must not squeeze the editable canvas');
  assert(layoutBaseline.viewportWidth >= 150, 'the fitted slide must not collapse into a tiny strip');
  for (const [panel, selector] of [['tools', '.layout-content-right'], ['slides', '.layout-content-left']]) {
    await pptFrame.locator(`.nozeli-ppt-panel-controls [data-panel="${panel}"]`).click();
    await pptFrame.waitForFunction(selector => document.querySelector(selector)?.checkVisibility(), {}, selector);
    await pptPage.keyboard.press('Escape');
    await pptFrame.waitForFunction(panel => document.querySelector(`.nozeli-ppt-panel-controls [data-panel="${panel}"]`)?.getAttribute('aria-expanded') === 'false', {}, panel);
    const retained = await pptFrame.evaluate(() => ({sameCanvas: window.__ciPptCanvas === document.querySelector('.canvas'), model: JSON.stringify(window.__nozeliPptist.store.$state)}));
    assert.equal(retained.sameCanvas, true, 'opening tools must not replace the live editor');
    assert.equal(retained.model, layoutBaseline.model, 'panel layout must not edit or reset the document');
  }
  report.pptLayout = {width: layoutBaseline.width, canvasWidth: layoutBaseline.canvasWidth, viewportWidth: layoutBaseline.viewportWidth};
  await pptPage.screenshot({path: path.join(out, 'ppt-narrow-canvas.png')});
  report.checks.push('narrow PPT retains a usable canvas and both original tool panels without replacing the editor or changing its model');
  const title = pptFrame.locator(() => [...document.querySelectorAll('.editable-element .ProseMirror')].find(node => {
    const rect = node.getBoundingClientRect();
    return node.textContent.includes('NOZELI_PPTIST_TITLE') && node.checkVisibility({checkOpacity: true, checkVisibilityCSS: true}) && rect.width > 0 && rect.height > 0;
  }));
  await title.click({clickCount: 2}); // Fresh, visible, stable DOM; still physical keyboard editing, never a store write.
  await pptPage.keyboard.press('End');
  await pptPage.keyboard.type(' ' + pptMarker);
  await pptFrame.waitForFunction(marker => JSON.stringify(window.__nozeliPptist.store.slides).includes(marker), {timeout: 30000}, pptMarker);
  // PPT drafts also auto-flush on a 1200ms debounce; dirty is observational
  // only, the explicit accelerator still runs the same production flush.
  await pptPage.waitForFunction(() => document.querySelector('#save-status')?.dataset?.state === 'dirty', {timeout: 5000}).catch(() => {});
  report.saves.pptDraft = await explicitSave(pptPage, () => waitSaved(pptPage));
  // Single-use native save-dialog override through the real main inspector;
  // the export itself runs the production flush + IPC + exclusive file write.
  const inspectorUrl = await until(() => log.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/)?.[1], 'main inspector');
  inspector = await MainObserver.connect(inspectorUrl);
  const evaluateMain = expression => inspector.evaluate(expression);
  const exportedPath = path.join(project, 'exported.pptx');
  const overridden = await evaluateMain(`(() => {const dialog = process.mainModule.require('electron').dialog; const original = dialog.showSaveDialog;
    dialog.showSaveDialog = async () => {dialog.showSaveDialog = original; return {canceled: false, filePath: ${JSON.stringify(exportedPath)}};}; return true;})()`);
  assert.equal(overridden, true, 'save dialog override');
  await contentToolForPage(pptPage,['file','exportPpt']);
  const exported = await until(() => fs.readFile(exportedPath).catch(() => null), 'exported PPTX copy', 60000);
  assert.deepEqual(await fs.readFile(path.join(project, 'sample.pptx')), originals['sample.pptx'], 'PPTX original must stay byte-identical after export');
  const ezip = await JSZip.loadAsync(exported);
  const exportedSlide = await ezip.file('ppt/slides/slide1.xml').async('string');
  assert.match(exportedSlide, new RegExp(pptMarker), 'exported copy must contain the edited text');
  assert.match(exportedSlide, /NOZELI_PPTIST_TITLE/, 'appending text must preserve the existing title');
  await pptPage.screenshot({path: path.join(out, 'ppt-exported.png')});
  report.checks.push('PPTX engine text edit + exported copy through real export path + original byte-identical');

  // ---- External modification conflict: explicit save refused, original kept, recovery copy retained. ----
  const conflictMarker = 'JOURNEY_CONFLICT_中文_7404'; report.markers.conflict = conflictMarker;
  await frame.evaluate(() => {const editor = window.nozeliWordEditor.activeEditor; editor.commands.setTextSelection(editor.state.doc.content.size); editor.view.focus();});
  await wordPage.keyboard.type(conflictMarker + ' ');
  await frame.waitForFunction(marker => window.nozeliWordEditor.activeEditor.state.doc.textContent.includes(marker), {timeout: 30000}, conflictMarker);
  await wordPage.waitForFunction(() => document.querySelector('#save-status')?.dataset?.state === 'dirty', {timeout: 20000});
  const externalZip = await JSZip.loadAsync(await fs.readFile(path.join(project, 'sample.docx')));
  externalZip.file('docProps/external-change.xml', '<external>journey conflict probe</external>');
  const externalBytes = await externalZip.generateAsync({type: 'nodebuffer'});
  await fs.writeFile(path.join(project, 'sample.docx'), externalBytes); // third-party editor writes the source
  const conflictEffect = () => wordPage.waitForSelector('#save-failure:not([hidden])', {timeout: 25000, polling: 200});
  report.saves.conflictAttempt = await explicitSave(wordPage, conflictEffect);
  const saveError = await wordPage.$eval('#save-error', node => node.textContent);
  assert.match(saveError, /原文件已被其他操作修改/, 'conflict must surface the no-overwrite message');
  const recoveryPath = saveError.match(/恢复副本：(\S+)/)?.[1];
  assert.ok(recoveryPath, 'conflict UI must surface the retained recovery copy path: ' + saveError);
  assert.deepEqual(await fs.readFile(path.join(project, 'sample.docx')), externalBytes, 'externally modified source must not be overwritten');
  const recoveryBytes = await fs.readFile(recoveryPath);
  const recoveryXml = await (await JSZip.loadAsync(recoveryBytes)).file('word/document.xml').async('string');
  assert.match(recoveryXml, new RegExp(conflictMarker), 'retained recovery copy must hold the unsaved edit');
  assert.match(recoveryXml, new RegExp(wordMarker), 'retained recovery copy must hold the earlier saved edit');
  await wordPage.screenshot({path: path.join(out, 'word-conflict.png')});
  report.checks.push('external DOCX modification: explicit save refused, source preserved, unsaved edit retained in recovery copy');

  // ---- Cold restart: same profile, reopen saved DOCX, saved XLSX and the exported PPTX copy. ----
  report.exits.session1 = await stop();
  launch(); await connect();
  shell = await scope(state => state.role === 'shell'); await dismiss(shell);
  await shell.waitForSelector(`#recent [data-project-id="${projectId}"]`, {timeout: 60000});
  await shell.locator(`#recent [data-project-id="${projectId}"]`).click();

  const reopenedWord = await openDoc('sample.docx');
  const reopenedWordFrame = await until(() => reopenedWord.frames().find(f => f.url().endsWith('/word-frame.html')), 'reopened Word frame');
  await reopenedWordFrame.waitForFunction(() => window.nozeliWordEditor?.activeEditor, {timeout: 90000});
  await reopenedWordFrame.waitForFunction(markers => {const text = window.nozeliWordEditor.activeEditor.state.doc.textContent;
    return text.includes(markers[0]) && !text.includes(markers[1]);}, {timeout: 60000}, [wordMarker, conflictMarker]);
  assert.deepEqual(await fs.readFile(path.join(project, 'sample.docx')), externalBytes, 'reopen must not rewrite the externally modified source');
  await reopenedWord.screenshot({path: path.join(out, 'restart-docx.png')});
  report.checks.push('cold restart reopens saved DOCX content without adopting the unsaved conflict edit');

  const reopenedSheet = await openDoc('sample.xlsx');
  const reopenedSheetFrame = await until(() => reopenedSheet.frames().find(f => f.url().endsWith('/sheet-frame.html')), 'reopened Sheet frame');
  await reopenedSheetFrame.waitForFunction(() => window.nozeliSheetEditor?.getAllSheets()?.length, {timeout: 90000});
  await reopenedSheetFrame.waitForFunction(marker => nozeliSheetEditor.getCellValue(0, 0) === marker, {timeout: 60000}, sheetMarker);
  assert.equal(Number(await reopenedSheetFrame.evaluate(() => nozeliSheetEditor.getCellValue(1, 1))), 47012, 'reopened XLSX numeric cell');
  await reopenedSheet.screenshot({path: path.join(out, 'restart-xlsx.png')});
  report.checks.push('cold restart reopens saved XLSX cell values');

  const reopenedExport = await openDoc('exported.pptx');
  const reopenedExportFrame = await until(() => reopenedExport.frames().find(f => f.url().includes('/ppt-vendor/')), 'reopened export frame');
  await reopenedExportFrame.waitForFunction(marker => window.__nozeliPptist?.store?.slides?.length === 3 && JSON.stringify(window.__nozeliPptist.store.slides).includes(marker), {timeout: 90000}, pptMarker);
  assert.deepEqual(await fs.readFile(path.join(project, 'sample.pptx')), originals['sample.pptx'], 'PPTX original must still be byte-identical after restart');
  assert.deepEqual(await fs.readFile(exportedPath), exported, 'exported copy must stay byte-identical after reopen');
  await reopenedExport.screenshot({path: path.join(out, 'restart-exported-pptx.png')});
  report.checks.push('cold restart reopens the exported PPTX copy with the edited text; original still pristine');
}
