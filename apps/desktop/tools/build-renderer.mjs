import fs from 'node:fs/promises';
import path from 'node:path';
import { build as esbuild } from 'esbuild';
import { writeBundledNotices } from './bundled-notices.mjs';

const metafiles = [];
async function build(options) {
  const result = await esbuild({...options, metafile: true});
  metafiles.push(result.metafile);
  return result;
}

const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'dist/renderer');
await fs.mkdir(output, { recursive: true });
await fs.rm(path.join(output,'bundled-resources.json'), {force:true}); // Remove the obsolete built-in catalog from incremental builds.
await fs.copyFile(path.join(root,'src/renderer/context-menu.css'),path.join(output,'context-menu.css'));
for (const name of ['index.html', 'styles.css', 'workspace.css']) await fs.copyFile(path.join(root, 'src/renderer', name), path.join(output, name));
await fs.copyFile(path.join(root,'src/renderer/native-tooltip.html'),path.join(output,'native-tooltip.html'));
await fs.copyFile(path.join(root,'assets/brand/nozeli-small-icon.png'),path.join(output,'nozeli-small-icon.png'));
await fs.cp(path.join(root,'assets/start-page'),path.join(output,'start-page'),{recursive:true});
await fs.copyFile(path.join(root, 'node_modules/katex/dist/katex.min.css'), path.join(output, 'katex.css'));
await fs.cp(path.join(root, 'node_modules/katex/dist/fonts'), path.join(output, 'fonts'), { recursive: true });
const pdf = path.join(root, 'node_modules/pdfjs-dist');
for (const name of ['pdf.mjs', 'pdf.worker.min.mjs']) await fs.copyFile(path.join(pdf, 'build', name), path.join(output, name));
for (const name of ['cmaps', 'standard_fonts', 'wasm']) await fs.cp(path.join(pdf, name), path.join(output, name), { recursive: true });
await fs.copyFile(path.join(pdf, 'LICENSE'), path.join(output, 'PDFJS-LICENSE'));
await fs.copyFile(path.join(root,'node_modules/monaco-editor/LICENSE'),path.join(output,'MONACO-CODICONS-LICENSE'));
await fs.copyFile(path.join(root,'assets/licenses/collab-web.LICENSE'),path.join(output,'COLLAB-WEB-LICENSE'));
for(const dependency of ['react','react-dom','scheduler'])await fs.copyFile(path.join(root,'node_modules',dependency,'LICENSE'),path.join(output,dependency.toUpperCase()+'-LICENSE'));
await build({ entryPoints: [path.join(root, 'node_modules/monaco-editor/esm/vs/editor/editor.worker.js')], bundle: true, format: 'esm', platform: 'browser', outfile: path.join(output, 'monaco-worker.js') });

// Add the Nozeli document nonce to Monaco dynamic stylesheets.
const monacoStylesheetNonce = {
  name: 'monaco-word-highlighter-cancellation',
  setup(builder) {
    builder.onLoad({ filter: /monaco-editor.*\.js$/ }, async ({ path: file }) => {
      const source = await fs.readFile(file, 'utf8');
      const patched = source.replace(/([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.createElement\((['"])style\2\)/g, 'Object.assign($1.createElement($2style$2), { nonce: document.querySelector(\'meta[name="nozeli-style-nonce"]\')?.content || \'\' })');
      return { contents: patched, loader: 'js' };
    });

  },
};
// Monaco carries a vendored sanitizer, so npm overrides alone are insufficient.
// Resolve that browser import to the reviewed, locked npm patch instead.
const monacoSanitizer = {
  name: 'monaco-pinned-sanitizer',
  setup(builder) {
    builder.onResolve({filter: /(?:^|\/)dompurify\/dompurify\.js$/}, async args => {
      if (!args.importer.split(path.sep).includes('monaco-editor')) return;
      return builder.resolve('dompurify', {kind: 'import-statement', resolveDir: root});
    });
  },
};
// Keep chunks alongside app.js: Monaco resolves monaco-worker.js relative to
// import.meta.url. esbuild includes dynamic-import CSS in the entry app.css,
// already linked by index.html; importing the JS chunk alone does not load CSS.
await build({ plugins: [monacoStylesheetNonce, monacoSanitizer], entryPoints: { app: path.join(root, 'src/renderer/app.mjs') }, bundle: true, splitting: true, format: 'esm', platform: 'browser', outdir: output, chunkNames: '[name]-[hash]', loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file' }, assetNames: 'assets/[name]-[hash]' });
await fs.copyFile(path.join(root,'src/renderer/guided-demo-controls.html'),path.join(output,'guided-demo-controls.html'));
await build({entryPoints:[path.join(root,'src/renderer/guided-demo-controls.mjs')],bundle:true,format:'esm',platform:'browser',outfile:path.join(output,'guided-demo-controls.js')});
await fs.copyFile(path.join(root,'src/renderer/guided-demo-hint.html'),path.join(output,'guided-demo-hint.html'));
await build({entryPoints:[path.join(root,'src/renderer/guided-demo-hint.mjs')],bundle:true,format:'esm',platform:'browser',outfile:path.join(output,'guided-demo-hint.js')});
// E0 comparison harness is generated only for explicit development tests.
if (process.env.NOZELI_EDITOR_LAB === '1') {
  await build({ plugins: [monacoStylesheetNonce, monacoSanitizer], entryPoints: [path.join(root, 'src/renderer/editor-lab.mjs')], bundle: true, format: 'esm', platform: 'browser', outfile: path.join(output, 'editor-lab.js'), loader: { '.ttf': 'file' } });
  await fs.copyFile(path.join(root, 'src/renderer/editor-lab.html'), path.join(output, 'editor-lab.html'));
}

// Pinned AGPL Word editor, served locally with no CDN or document service.
await fs.cp(path.join(root, 'vendor/superdoc-1.47.1'), path.join(output, 'word-vendor'), { recursive: true });
for (const name of ['word-frame.html', 'word-frame.css']) await fs.copyFile(path.join(root, 'src/renderer', name), path.join(output, name));
await build({entryPoints:[path.join(root,'src/renderer/word-frame.js')],bundle:true,format:'iife',platform:'browser',outfile:path.join(output,'word-frame.js')});

await fs.cp(path.join(root, 'vendor/sheet-1.0.4'), path.join(output, 'sheet-vendor'), { recursive: true });
// Fortune 1.0.4 records history inside React updaters. React can replay an
// updater against the same state even without StrictMode, duplicating undo
// entries and native operations. Memoize each updater by its input state so
// replay returns its original result without repeating side effects. Recompute
// formula values inside undo/redo without creating a separate history entry.
// Only the generated copy changes; exact guards preserve the pinned vendor.
const fortuneFile=path.join(output,'sheet-vendor/fortune.js');
let fortune=await fs.readFile(fortuneFile,'utf8');
const updaterStart='var setContextWithProduce = React.useCallback';
if(fortune.split(updaterStart).length!==2)throw Error('Recheck Fortune history updater compatibility after dependency change.');
fortune=fortune.replace(updaterStart,`function memoizeWorkbookUpdater(update){
      var results=new WeakMap();
      return function(state){if(results.has(state))return results.get(state);var next=update(state);results.set(state,next);return next;};
    }
    ${updaterStart}`);
for(const [start,end,tail] of [
  [updaterStart,'var handleUndo = React.useCallback','return result;'],
  ['var handleUndo = React.useCallback','var handleRedo = React.useCallback','return newContext;'],
  ['var handleRedo = React.useCallback','React.useEffect(function ()','return newContext;'],
]){
  const begin=fortune.indexOf(start),finish=fortune.indexOf(end,begin+start.length);
  let section=fortune.slice(begin,finish);
  const head='setContext(function (ctx_) {',foot=tail+'\n        });';
  // The edit updater has a different indentation level from undo/redo.
  const closing=section.includes(foot)?foot:tail+'\n      });';
  if(begin<0||finish<0||section.split(head).length!==2||section.split(closing).length!==2)throw Error('Recheck Fortune native history compatibility after dependency change.');
  section=section.replace(head,'setContext(memoizeWorkbookUpdater(function (ctx_) {').replace(closing,closing.replace('});','}));'));
  fortune=fortune.slice(0,begin)+section+fortune.slice(finish);
}
for(const direction of ['undo','redo']){
  const original=`newContext.formulaCache.updateFormulaCache(newContext, history, "${direction}");\n          return newContext;`;
  if(fortune.split(original).length!==2)throw Error('Recheck Fortune formula undo/redo compatibility after dependency change.');
  fortune=fortune.replace(original,`newContext.formulaCache.updateFormulaCache(newContext, history, "${direction}");\n          return fn(newContext,function(draftCtx){calculateFormula(draftCtx);triggerGroupValuesRefresh(draftCtx);});`);
}
const imperativeApi='return generateAPIs(context, setContextWithProduce, handleUndo, handleRedo, mergedSettings, cellInput.current, scrollbarX.current, scrollbarY.current);';
if(fortune.split(imperativeApi).length!==2)throw Error('Recheck Fortune active cell commit after dependency change.');
fortune=fortune.replace(imperativeApi,`const api=generateAPIs(context, setContextWithProduce, handleUndo, handleRedo, mergedSettings, cellInput.current, scrollbarX.current, scrollbarY.current);
      const identity = ctx => ctx.luckysheetCellUpdate.length ? JSON.stringify([ctx.currentSheetId, ...ctx.luckysheetCellUpdate]) : null;
      api.editingCell = () => identity(context);
      api.commitCellInput = (input, cell) => setContextWithProduce(draftCtx => {
        if (!draftCtx.allowEdit || !cell || identity(draftCtx) !== cell) return;
        const [row, column] = draftCtx.luckysheetCellUpdate;
        updateCell(draftCtx,row,column,input);
      });
      return api;`);
// Permission changes update the existing context, not the imported workbook.
const editSetting='draftCtx.allowEdit = mergedSettings.allowEdit;';
const imperativeHook='React.useImperativeHandle(ref, function () {\n      const api=generateAPIs';
if(fortune.split(editSetting).length!==2||fortune.split(imperativeHook).length!==2)throw Error('Recheck live Fortune permission compatibility.');
fortune=fortune.replace(editSetting,'draftCtx.allowEdit = (liveAllowEdit.current ?? mergedSettings.allowEdit) && !draftCtx.luckysheetfile.find(sheet => sheet.id === draftCtx.currentSheetId)?.nozeliContentReadOnly;')
 .replace(imperativeHook,'const liveAllowEdit = React.useRef(null);\n    '+imperativeHook)
 .replace('      api.editingCell =','      api.setEditable = editable => {\n        liveAllowEdit.current = editable;\n        setContextWithProduce(draftCtx => { draftCtx.allowEdit = editable && !draftCtx.luckysheetfile.find(sheet => sheet.id === draftCtx.currentSheetId)?.nozeliContentReadOnly; }, { noHistory: true });\n      };\n      api.editingCell =');
const formulaEditDeps=`isHidenRC]);\n    return /*#__PURE__*/React__default['default'].createElement("aside", null`;
if(fortune.split(formulaEditDeps).length!==2)throw Error('Recheck Fortune formula bar permission compatibility.');
fortune=fortune.replace(formulaEditDeps,`isHidenRC, context.allowEdit]);\n    return /*#__PURE__*/React__default['default'].createElement("aside", null`);
// Multiline plain text uses Fortune's inline-string representation; keep the original font size.
const inlineFont='var fontSize=curv.fs||10;';
const multilineRun='curv.ct.s=[{v:inputText,fs:fontSize}];';
if(fortune.split(inlineFont).length!==2||fortune.split(multilineRun).length!==2)throw Error('Recheck Fortune plain multiline cell conversion after dependency change.');
fortune=fortune.replace(inlineFont,'var noOriginalFont=isCopyVal&&curv.fs===undefined;'+inlineFont).replace(multilineRun,multilineRun+'if(noOriginalFont)delete curv.fs;');
// Nozeli preflights the merge. Fortune must only update its merge projection,
// not relocate a value or copy the anchor's style to other cells.
const mergeAnchor='if(_cell3!=null&&(isInlineStringCT(_cell3.ct)||!lodash.isEmpty(_cell3.v)||_cell3.f!=null)&&!isfirst){_fv2=lodash.cloneDeep(_cell3)||{};isfirst=true;}d[_r9][_c9]={mc:{r:_r7,c:_c7}};';
const splitFollower='var cell_clone=lodash.cloneDeep(fv["".concat(mc_r,"_").concat(mc_c)]);delete cell_clone.v;delete cell_clone.m;delete cell_clone.ct;delete cell_clone.f;delete cell_clone.spl;d[r][c]=cell_clone;';
if(fortune.split(mergeAnchor).length!==2||fortune.split(splitFollower).length!==2)throw Error('Recheck Fortune merge projection compatibility.');
fortune=fortune.replace(mergeAnchor,'if(_r9===_r7&&_c9===_c7){_fv2=lodash.cloneDeep(_cell3)||{};}else{d[_r9][_c9]={..._cell3,mc:{r:_r7,c:_c7}};}')
 .replace(splitFollower,'delete cell.mc;');
for(const [needle,replacement] of [
 ['cfg.rowlen[r]=Math.ceil(size/ctx.zoomRatio);','cfg.rowlen[r]=Math.ceil(size/ctx.zoomRatio);cfg.customHeight[r]=1;'],
 ['_cfg.columnlen[r]=Math.ceil(_size/ctx.zoomRatio);','_cfg.columnlen[r]=Math.ceil(_size/ctx.zoomRatio);_cfg.customWidth[r]=1;'],
 ['delete cell.m;delete cell.v;if(cell.f!=null){delete cell.f;delFunctionGroup(ctx,row,column,sheet.id);','delete cell.m;delete cell.v;if(cell.ct?.t==="inlineStr"){cell.ct.t="g";delete cell.ct.s;}if(cell.f!=null){delete cell.f;delFunctionGroup(ctx,row,column,sheet.id);'],
 ['draggable: context.allowEdit && !editing,','draggable: false,'],
 ['onDoubleClick: function onDoubleClick() {\n        return setEditing(true);\n      },\n      onBlur: onBlur,','onBlur: onBlur,'],
 ['styleStr,"\x27>").concat(strObj.v,"</span>");','styleStr,"\x27>").concat(lodash.escape(strObj.v),"</span>");'],
 ['value = getInlineStringHTML(row_index, col_index, flowdata);','value = cell.ct.s?.length === 1 ? lodash.escape(cell.ct.s[0].v) : getInlineStringHTML(row_index, col_index, flowdata);'],
 ['allowEdit: edit ? !isHidenRC : edit','allowEdit: context.allowEdit !== false && edit && !isHidenRC'],
]){
 if(fortune.split(needle).length!==2)throw Error('Recheck Fortune dimension and sheet tab compatibility.');
 fortune=fortune.replace(needle,replacement);
}
// Keep Fortune's hit testing and selection, but never mount a second menu
// and its click-blocking backdrop behind the Nozeli menu.
for(const area of ['cell','rowHeader','columnHeader']){
 const select=`handleContextMenu(draftCtx, settings, nativeEvent, refs.workbookContainer.current, refs.cellArea.current, "${area}");`;
 if(fortune.split(select).length!==2)throw Error('Recheck Fortune context menu selection compatibility.');
 fortune=fortune.replace(select,select+'\n        draftCtx.contextMenu = {};');
}
await fs.writeFile(fortuneFile,fortune);
for (const name of ['sheet-frame.html', 'sheet-frame.css', 'sheet-frame.mjs', 'sheet-readiness.mjs', 'sheet-charts.mjs', 'xlsx-package.mjs','context-menu.mjs','ui-icons.mjs','ui-tooltip.mjs','ui-icons.LICENSE','workspace-conversation-controls.LICENSE']) await fs.copyFile(path.join(root, 'src/renderer', name), path.join(output, name));

// Pinned PPTist (AGPL-3.0), local-only, with separate Nozeli draft persistence.
await fs.cp(path.join(root,'vendor/pptist/dist'),path.join(output,'ppt-vendor'),{recursive:true});
await writeBundledNotices(metafiles, output);
