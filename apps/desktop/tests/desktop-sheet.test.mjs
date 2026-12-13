import {prepareReading, waitForDesktopPage, waitForReadingProject, waitForDocumentPage} from './reading-setup.fixture.mjs';
import JSZip from 'jszip';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const root = path.resolve(import.meta.dirname, '..');
await mkdir(path.join(root,'.test-output'),{recursive:true});
const output = await mkdtemp(path.join(root, '.test-output', 'sheet-editor-'));
const project = path.join(output, 'project'); await mkdir(project);
const code = 'const first={a:1};\nconst second={b:2};\nconsole.log(first, second);\n';
await writeFile(path.join(project,'main.ts'),code);
await writeFile(path.join(project,'note.txt'),'Plain text selection\nSecond line');
await writeFile(path.join(project,'read.md'),'# Reading sample\n\nUnique reading sentence.\n\nOther paragraph.\n');
await writeFile(path.join(project,'test.cpp'),'int main(){return 0;}\n');
await writeFile(path.join(project,'sample.pdf'),await readFile(path.resolve(root,'tests/fixtures/pdf/nozeli-sample.zh.pdf')));
const original=await readFile(path.resolve(root,'tests/fixtures/office/中文 表格.xlsx'));
await writeFile(path.join(project,'sample.xlsx'),original);
// A real multi-sheet package: the first sheet has a hidden row, enough cells
// to cross the selection limit and a stacked chart. The second is protected.
const limited=await JSZip.loadAsync(original);
const sheetPart='xl/worksheets/sheet1.xml',secondPart='xl/worksheets/sheet2.xml',chartPart='xl/charts/chart1.xml';
limited.file(sheetPart,(await limited.file(sheetPart).async('string')).replace('</sheetData>','<row r="401" hidden="1"/></sheetData>'));
limited.file(secondPart,(await limited.file(secondPart).async('string')).replace('</sheetData>','</sheetData><sheetProtection sheet="1"/>'));
const complex=(await limited.file(chartPart).async('string')).replace('val="clustered"','val="stacked"');
limited.file(chartPart,complex);
await writeFile(path.join(project,'limited.xlsx'),await limited.generateAsync({type:'nodebuffer'}));
const port = await new Promise(resolve => { const server = net.createServer(); server.listen(0, '127.0.0.1', () => { const value = server.address().port; server.close(() => resolve(value)); }); });
const electron = createRequire(import.meta.url)('electron');
const ozone = process.env.NOZELI_OZONE || 'wayland';
const child = spawn(electron, ['--ozone-platform=' + ozone, path.join(root, 'src/main/main.cjs')], {
  cwd: root, env: { ...process.env, WAYLAND_DISPLAY:process.env.WAYLAND_DISPLAY||'wayland-0', XDG_RUNTIME_DIR:process.env.XDG_RUNTIME_DIR||'/run/user/1000', NOZELI_TEST_INSTANCE:'1', NOZELI_CONFIG_ROOT:path.join(output,'.Nozeli'), NOZELI_USER_DATA:path.join(output,'.Nozeli','desktop'), NOZELI_TEST_PICK:project, NOZELI_DEBUG_PORT:String(port), NOZELI_AGENT_FIXTURE:'1', NOZELI_HIDDEN:'0', NOZELI_OZONE:ozone }, stdio: ['ignore','pipe','pipe'],
});
let log=''; child.stdout.on('data',c=>{log+=c;});child.stderr.on('data',c=>{log+=c;});
const exited=new Promise(resolve=>child.once('exit',resolve));let browser,page;
const checks=[];
try {
  const deadline=Date.now()+20000;
  for (;;) { if(child.exitCode!==null)throw Error(log);try{if((await fetch(`http://127.0.0.1:${port}/json/version`)).ok)break;}catch{}if(Date.now()>deadline)throw Error('startup timeout\n'+log);await new Promise(r=>setTimeout(r,100)); }
  browser=await puppeteer.connect({browserURL:`http://127.0.0.1:${port}`,defaultViewport:null});page=await waitForDesktopPage(browser);
  const shell=page,errors=[],observed=new Set();
  function observe(owner){
    if(observed.has(owner))return;
    observed.add(owner);owner.on('pageerror',error=>errors.push(error.message));
  }
  observe(shell);
  await page.waitForFunction(()=>window.__nozeliReady);
  await prepareReading(page);await page.click('#pick-project');
  const projectId=await waitForReadingProject(page,project);
  const open=async rel=>{
    await shell.click(`#file-tree button[data-path="${rel}"]`);
    page=await waitForDocumentPage(browser,projectId,rel);observe(page);
    await page.waitForFunction(()=>document.querySelector('#save-status').dataset.state!=='loading');
  };
  const closeSheet=async selector=>{
    const id=await page.evaluate(()=>window.__workspaceScope.viewId);
    await page.click(selector);
    await shell.waitForFunction(async(projectId,id)=>!(await nozeli.invoke('workspace.snapshot',{projectId})).value.layout.views[id],{},projectId,id);
  };
  const menu='#sheet-context-menu:not([hidden])';
  const keyboardMenu=async frame=>{
    await frame.focus('.fortune-sheet-overlay');
    await page.keyboard.down('Shift');await page.keyboard.press('F10');await page.keyboard.up('Shift');
    await frame.waitForSelector(menu,{visible:true});
  };
  await open('sample.xlsx');
  await page.waitForSelector('#word-host iframe');
  await page.waitForFunction(()=>document.querySelector('#word-host iframe')?.contentWindow?.nozeliSheetEditor,{timeout:30000});
  const frame=page.frames().find(f=>f.url().endsWith('/sheet-frame.html'));
  await frame.waitForFunction(()=>!document.querySelector('#sheet').inert);
  await frame.waitForFunction(()=>window.nozeliSheetEditor.getCellValue(3,1)===30);
  await frame.evaluate(()=>nozeliSheetEditor.activateSheet({id:'2'}));
  await frame.waitForFunction(()=>nozeliSheetEditor.getSheet().id==='2');
  await frame.evaluate(()=>nozeliSheetEditor.activateSheet({id:'1'}));
  await frame.waitForFunction(()=>nozeliSheetEditor.getSheet().id==='1');

  assert.equal(await frame.evaluate(()=>nozeliSheetEditor.getCellValue(0,1)),'数值');
  await page.bringToFront();
  const selected=[{row:[1,2],column:[0,1]}];
  const select=async (target,ranges)=>{
    await target.evaluate(value=>nozeliSheetEditor.setSelection(value),ranges);
    await target.waitForFunction(value=>JSON.stringify(nozeliSheetEditor.getSelection())===JSON.stringify(value),{},ranges);
  };
  await select(frame,selected);
  await frame.click('#sheet canvas',{offset:{x:80,y:50},button:'right'});
  await frame.waitForSelector(menu,{visible:true});
  const commands=await frame.$$eval(`${menu} > button`,nodes=>nodes.map(n=>n.dataset.command));
  assert.ok(commands.length<=12);
  for(const name of ['undo','redo','copy','paste','clear','formula','find','format','insertChart','mergeGroup'])assert.ok(commands.includes(name),name);
  assert.deepEqual(await frame.evaluate(()=>nozeliSheetEditor.getSelection()),selected);
  await frame.focus(`${menu} [data-command="format"]`);await page.keyboard.press('ArrowRight');
  await frame.waitForSelector('.nozeli-submenu [data-command="bold"]:focus');
  await page.keyboard.press('End');
  assert.ok(await frame.evaluate(()=>{
    const b=document.activeElement.getBoundingClientRect();
    return b.left>=0&&b.right<=innerWidth&&b.top>=0&&b.bottom<=innerHeight&&document.activeElement.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));
  }));
  await page.keyboard.press('ArrowLeft');await frame.waitForSelector(`${menu} [data-command="format"]:focus`);
  await page.keyboard.press('Escape');
  await frame.waitForSelector(menu,{hidden:true});
  assert.ok(await frame.$eval('.fortune-sheet-overlay',grid=>{
    const {left,top}=grid.getBoundingClientRect();
    return grid.contains(document.elementFromPoint(left+80,top+50));
  }),'Escape must return the next pointer press to the grid');
  await frame.click('#sheet-format');await frame.click(`${menu} [data-command="fontSize"]`);
  await frame.locator('#sheet-format-dialog input').fill('90');await page.keyboard.press('Enter');
  assert.ok(await frame.$('#sheet-format-dialog[open] input:invalid'));
  await frame.click('#sheet-format-dialog button[type=button]');await frame.waitForSelector('#sheet-format:focus');
  await frame.waitForSelector('#sheet-format-dialog',{hidden:true});
  assert.deepEqual(await frame.evaluate(()=>nozeliSheetEditor.getSelection()),selected);
  await frame.click('#sheet-format');await frame.click(`${menu} [data-command="fontSize"]`);
  await frame.locator('#sheet-format-dialog input').fill('19');
  await select(frame,[{row:[3,3],column:[1,1]}]);
  await frame.focus('#sheet-format-dialog input');await page.keyboard.press('Enter');
  await frame.waitForFunction(()=>document.querySelector('#sheet-tool-hint').textContent.includes('选区已变化'));
  assert.ok(await frame.evaluate(()=>[1,2,3].every(r=>nozeliSheetEditor.getAllSheets()[0].data[r][1]?.fs!==19)));
  await select(frame,[{row:[0,0],column:[0,0]},{row:[2,2],column:[1,1]}]);
  await frame.waitForSelector('#sheet-format:disabled');
  await keyboardMenu(frame);
  for(const id of ['format','mergeGroup','insertChart','copy','paste'])assert.ok(await frame.$(`${menu} [data-command="${id}"]:disabled`));
  await page.keyboard.press('Escape');
  assert.ok(await frame.$('#sheet-insert-chart:disabled'));
  assert.deepEqual(await readFile(path.join(project,'sample.xlsx')),original);
  checks.push('physical in-range right click, grouped keyboard navigation, invalid/cancelled/stale formats and multiple selections preserve the workbook');
  // Real keyboard input through the grid's formula editor, not a mocked cell mutation.
  const gridCell=async (row,y)=>{
    await frame.waitForSelector(menu,{hidden:true});
    const overlay=await frame.waitForSelector('.fortune-sheet-overlay',{visible:true});
    await overlay.click({offset:{x:80,y}});
    await frame.waitForFunction(row=>{
      const selected=nozeliSheetEditor.getSelection();
      return selected?.length===1&&selected[0].row[0]===row&&selected[0].column[0]===0;
    },{},row);
  };
  await gridCell(1,50);await page.keyboard.press('ArrowRight');
  await frame.waitForFunction(()=>nozeliSheetEditor.getSelection()?.[0]?.row[0]===1&&nozeliSheetEditor.getSelection()?.[0]?.column[0]===1);
  await frame.click('#luckysheet-functionbox-cell');await page.keyboard.down('Control');await page.keyboard.press('a');await page.keyboard.up('Control');await page.keyboard.type('35');await frame.waitForFunction(()=>document.querySelector('#luckysheet-functionbox-cell').textContent==='35');await page.keyboard.press('Enter');
  await frame.waitForFunction(()=>Number(window.nozeliSheetEditor.getCellValue(1,1))===35);
  await gridCell(0,30);
  await frame.waitForFunction(()=>nozeliSheetEditor.getSelection()?.[0]?.row[0]===0&&nozeliSheetEditor.getSelection()?.[0]?.column[0]===0);
  await frame.click('#luckysheet-functionbox-cell');await page.keyboard.down('Control');await page.keyboard.press('a');await page.keyboard.up('Control');await page.keyboard.sendCharacter('中文桌面修改');await page.keyboard.press('Enter');
  await frame.waitForFunction(()=>window.nozeliSheetEditor.getCellValue(0,0)==='中文桌面修改');
  await frame.waitForFunction(()=>nozeliSheetEditor.getCellValue(3,1)===55);
  assert.equal(await frame.evaluate(()=>nozeliSheetEditor.getAllSheets()[1].data[0][1].v),55);
  await gridCell(3,88);await page.keyboard.press('ArrowRight');
  await frame.waitForFunction(()=>nozeliSheetEditor.getSelection()?.[0]?.row[0]===3&&nozeliSheetEditor.getSelection()?.[0]?.column[0]===1);
  await frame.waitForFunction(()=>document.querySelector('#luckysheet-functionbox-cell').textContent.includes('SUM'));
  await frame.click('#luckysheet-functionbox-cell');await page.keyboard.down('Control');await page.keyboard.press('a');await page.keyboard.up('Control');await page.keyboard.type('=SUM(B2:B3)*2');await frame.waitForFunction(()=>document.querySelector('#luckysheet-functionbox-cell').textContent==='=SUM(B2:B3)*2');await page.keyboard.press('Enter');
  await frame.waitForFunction(()=>Number(nozeliSheetEditor.getCellValue(3,1))===110);
  assert.deepEqual(await frame.evaluate(()=>[nozeliSheetEditor.getCellValue(1,0),nozeliSheetEditor.getCellValue(2,0),nozeliSheetEditor.getCellValue(2,1),nozeliSheetEditor.getCellValue(0,1),nozeliSheetEditor.getCellValue(0,3)]),['甲','乙',20,'数值','合并单元格']);
  const sheetPage=page;
  await open('read.md');
  await sheetPage.waitForFunction(()=>document.querySelector('#save-status').dataset.state==='saved');
  const disk=await readFile(path.join(project,'sample.xlsx'));
  const zip=await JSZip.loadAsync(disk);assert.match(await zip.file('xl/worksheets/sheet1.xml').async('string'),/中文桌面修改/);
  await open('sample.xlsx');
  await closeSheet('#close-subject');
  await open('sample.xlsx');
  await page.waitForFunction(()=>document.querySelector('#word-host iframe')?.contentWindow?.nozeliSheetEditor,{timeout:30000});
  const reopened=page.frames().find(f=>f.url().endsWith('/sheet-frame.html'));
  await reopened.waitForFunction(()=>!document.querySelector('#sheet').inert);
  assert.equal(await reopened.evaluate(()=>nozeliSheetEditor.getCellValue(1,1)),35);
  assert.equal(await reopened.evaluate(()=>nozeliSheetEditor.getCellValue(0,0)),'中文桌面修改');
  assert.equal(await reopened.evaluate(()=>nozeliSheetEditor.getCellValue(3,1)),110);
  const protectedDisk=await readFile(path.join(project,'sample.xlsx'));
  await reopened.evaluate(()=>nozeliSheetEditor.setCellFormat(1,0,'un',1));
  await page.waitForFunction(()=>document.querySelector('#save-error').textContent.includes('不支持'),{timeout:10000});
  assert.deepEqual(await readFile(path.join(project,'sample.xlsx')),protectedDisk);
  await reopened.evaluate(()=>nozeliSheetEditor.handleUndo());
  await page.waitForFunction(()=>document.querySelector('#save-failure').hidden,{timeout:10000});
  assert.deepEqual(errors,[]);
  await page.screenshot({path:path.join(output,'sheet-reopened.png')});
  await reopened.evaluate(()=>nozeliSheetEditor.setCellFormat(1,0,'un',1));
  await page.waitForFunction(()=>!document.querySelector('#save-failure').hidden);
  const originalBytes=await readFile(path.join(project,'sample.xlsx'));
  await closeSheet('#recover-sheet-close');
  assert.deepEqual(await readFile(path.join(project,'sample.xlsx')),originalBytes);
  await open('limited.xlsx');
  await page.waitForFunction(()=>document.querySelector('#word-host iframe')?.contentWindow?.nozeliSheetEditor);
  const restricted=page.frames().find(f=>f.url().endsWith('/sheet-frame.html'));
  await restricted.waitForFunction(()=>!document.querySelector('#sheet').inert);
  await restricted.waitForSelector('#sheet-format:enabled');
  assert.ok(await restricted.$('#sheet-insert-chart:disabled'));
  await restricted.waitForSelector('.nozeli-chart-overlay[data-readonly=true] p',{visible:true});
  assert.match(await restricted.$eval('.nozeli-chart-overlay[data-readonly=true] p',node=>node.textContent),/暂不支持编辑/);
  assert.equal(await restricted.$('.nozeli-chart-toolbar'),null);
  await keyboardMenu(restricted);
  assert.ok(await restricted.$(`${menu} [data-command="insertChart"]:disabled`));
  await page.keyboard.press('Escape');
  await select(restricted,[{row:[0,399],column:[0,24]}]);
  assert.ok(await restricted.$('#sheet-format:enabled'));
  await select(restricted,[{row:[0,399],column:[0,25]}]);
  await restricted.waitForSelector('#sheet-format:disabled');
  await keyboardMenu(restricted);
  for(const id of ['format','copy','paste','insertChart','mergeGroup'])assert.ok(await restricted.$(`${menu} [data-command="${id}"]:disabled`));
  await page.keyboard.press('Escape');
  await select(restricted,[{row:[0,0],column:[0,0]}]);
  await restricted.evaluate(()=>nozeliSheetEditor.activateSheet({id:'2'}));
  await restricted.waitForFunction(()=>nozeliSheetEditor.getSheet().id==='2'&&document.querySelector('#notice').hidden&&!document.querySelector('#luckysheet-functionbox-cell').isContentEditable);
  await keyboardMenu(restricted);
  assert.deepEqual(await restricted.$$eval(`${menu} > button`,nodes=>nodes.map(n=>n.dataset.command)),['copy','find']);
  await page.keyboard.press('End');await page.keyboard.press('Enter');
  await restricted.waitForSelector('#sheet-find[open] input');await page.keyboard.sendCharacter('未修改');await page.keyboard.press('Enter');
  await restricted.waitForFunction(()=>document.querySelector('#sheet-find [role=status]').textContent.includes('已定位'));
  await page.keyboard.press('Escape');
  await restricted.evaluate(()=>nozeliSheetEditor.activateSheet({id:'1'}));
  await restricted.waitForSelector('#notice:not([hidden]) #sheet-format:enabled');
  await restricted.evaluate(()=>nozeliSheetEditor.setCellValue(0,0,'PRESERVE_COMPLEX_CHART'));
  await restricted.waitForFunction(()=>nozeliSheetEditor.getCellValue(0,0)==='PRESERVE_COMPLEX_CHART');
  await page.waitForFunction(()=>['dirty','saving'].includes(document.querySelector('#save-status').dataset.state)||document.querySelector('#save-status').textContent==='文档已保存');
  await page.keyboard.down('Control');await page.keyboard.press('s');await page.keyboard.up('Control');
  await page.waitForFunction(()=>document.querySelector('#save-status').dataset.state==='saved');
  const savedLimited=await JSZip.loadAsync(await readFile(path.join(project,'limited.xlsx')));
  assert.match(await savedLimited.file(sheetPart).async('string'),/PRESERVE_COMPLEX_CHART/);
  assert.equal(await savedLimited.file(chartPart).async('string'),complex);
  assert.deepEqual(errors,[]);
  checks.push('hidden data and 10000-cell boundary, protected sheet find and return, complex chart explanation and unchanged OOXML');
  await open('read.md');

  console.log(JSON.stringify({ok:true,output,checks:[...checks,'formal XLSX route','real keyboard numeric input','SUM recalculation and cross-sheet dependency','unrelated header unchanged','actual Fortune engine cell edits','Chinese text','project file saved','switch file flush','reopen XLSX','keyboard formula edit and reopen','untouched neighboring cells preserved','unsupported format save blocked without source change','undo restores saving','sheet switch lazy data does not block saving','recovery copy and close then open another file'],errors}));

} catch(error) { console.log('GRID',await page?.evaluate(()=>{const w=document.querySelector('#word-host iframe')?.contentWindow;return JSON.stringify({data:w?.nozeliSheetEditor?.getAllSheets()?.[0]?.data?.slice(0,5)?.map(r=>r.slice(0,3)),input:w?.document.querySelector('#luckysheet-functionbox-cell')?.innerHTML,focus:w?.document.activeElement?.outerHTML?.slice(0,300)});}));console.log(await page?.evaluate(()=>({status:document.querySelector('#save-error')?.textContent,body:document.body.innerText.slice(-2500)}))); throw error; } finally {await browser?.disconnect();if(child.exitCode===null)child.kill('SIGTERM');await Promise.race([exited,new Promise(r=>setTimeout(r,3000))]);if(child.exitCode===null)child.kill('SIGKILL');}
