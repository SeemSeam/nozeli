import {canMergeRange,canUnmergeRange,cellValue,openPackage,patchPackage} from './xlsx-package.mjs';
import {mountSheetCharts} from './sheet-charts.mjs';
import {mountContextMenu} from './context-menu.mjs';
import {initializeWorkbook} from './sheet-readiness.mjs';
let channel,original,baseline,initial,editor,ready=false,root,lastContent,lastLayout,readOnly=false,recoveredSnapshot=false;
const contents=sheets=>JSON.stringify(sheets.map(s=>({id:s.id,cells:(s.data||[]).map(row=>row.map(c=>c?.f?{f:c.f}:{v:cellValue(c)}))})));
const send=(type,extra={})=>parent.postMessage({nozeliSheet:channel,type,...extra},location.origin);
let revision=0;
const tools=document.querySelector('#notice'),formatButton=document.querySelector('#sheet-format'),chartButton=document.querySelector('#sheet-insert-chart'),hint=document.querySelector('#sheet-tool-hint');
const originalSheet=id=>baseline.find(sheet=>sheet.id===id);
function activeSheetReadOnly(id){return readOnly||deferredReadOnly===true||originalSheet(id)?.nozeliContentReadOnly!==false;}
function protectGridClipboard(event){
 if(ready&&event.target.closest?.('#sheet')&&activeSheetReadOnly(editor.getSheet().id)){
  event.preventDefault();event.stopPropagation();
 }
}
for(const event of ['paste','cut'])addEventListener(event,protectGridClipboard,true);
// Track semantic formatting changes separately from displayed cell values.
function shape(sheets){return sheets.map(s=>{
 const cells=[];const add=(r,c,cell)=>{if(!cell)return;const style={};for(const key of ['bl','it','ff','fs','fc','bg','un','cl','ht','vt','tb','tr','mc'])if(cell[key]!==undefined)style[key]=cell[key];const format=cell.ct?.fa||'General';if(format!=='General')style.numberFormat=format;if(Object.keys(style).length)cells.push({r,c,style});};
 if(s.data)s.data.forEach((row,r)=>row?.forEach((cell,c)=>add(r,c,cell)));else for(const cell of s.celldata||[])add(cell.r,cell.c,cell.v);
 cells.sort((a,b)=>a.r-b.r||a.c-b.c);return {id:s.id,name:s.name,row:s.row,column:s.column,config:s.config||{},cells};
});}
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;
const layout=sheets=>JSON.stringify(canonical(shape(sheets)));
const announceChanges=data=>{if(!ready||readOnly)return;const next=contents(data),structure=layout(data);if(next!==lastContent||structure!==lastLayout){lastContent=next;lastLayout=structure;revision++;send('changed');}};
const chartSurface=mountSheetCharts(document.querySelector('#sheet'),{
 getSheet:()=>editor?.getSheet(),getSheets:()=>editor?.getAllSheets()||[],
 canEdit:sheet=>ready&&!activeSheetReadOnly(sheet.id)&&!originalSheet(sheet.id).nozeliChartDataHidden,onChange:()=>send('changed'),
});
const workbookChanged=data=>{announceChanges(data);chartSurface.refresh();};
const cellInputSelector='#luckysheet-functionbox-cell,#luckysheet-rich-text-editor';
let pendingInput, composingInput, deferredReadOnly;
function onCellInput(event){
 const input=event.target.closest?.(cellInputSelector);
 if(!ready||readOnly||!input||event.isComposing||composingInput)return;
 const cell=editor.editingCell();if(!cell)return;
 pendingInput={input,cell};send('changed');
}
addEventListener('compositionstart',event=>{composingInput=event.target.closest?.(cellInputSelector);},true);
addEventListener('compositionend',event=>{
 if(!composingInput)return;
 composingInput=null;onCellInput(event);
 if(deferredReadOnly!==undefined)queueMicrotask(()=>{if(deferredReadOnly!==undefined)setReadOnly(deferredReadOnly);});
},true);
addEventListener('input',onCellInput,true);
addEventListener('keydown',event=>{if(event.key==='Escape'&&!event.isComposing&&!composingInput&&event.target.closest?.(cellInputSelector))pendingInput=null;},true);
function flushCell(){
 if(!ready)throw Error('电子表格尚未就绪');
 if(composingInput)throw Object.assign(Error('输入法组合尚未结束，当前单元格未提交。'),{code:'COMPOSING'});
 if(pendingInput){
  const {input,cell}=pendingInput;
  if(input.isConnected)ReactDOM.flushSync(()=>editor.commitCellInput(input,cell));
  pendingInput=null;
 }
 announceChanges(editor.getAllSheets());
}
function setReadOnly(next){
 const deferred=deferredReadOnly!==undefined;deferredReadOnly=undefined;
 if(next===readOnly){if(deferred)syncTools(editor.getSheet().id);return;}
 if(composingInput){deferredReadOnly=next;syncTools(editor.getSheet().id);return;}
 if(next)flushCell();
 sheetMenu.close();
 revision++;
 document.querySelector('#sheet-format-dialog[open]')?.close();
 readOnly=next;
 ReactDOM.flushSync(()=>editor.setEditable(!next));
 syncTools(editor.getSheet().id);
 chartSurface.refresh();
}
let workbookKey=0;
let initialization;
// Fortune's first mount always rebuilds its matrix from celldata, even when
// supplied a saved runtime data matrix. Convert every retained cell explicitly.
function recoveryInput(sheets){return structuredClone(sheets).map(sheet=>{
 if(Array.isArray(sheet.data)){
  sheet.celldata=[];sheet.data.forEach((row,r)=>row?.forEach((v,c)=>{if(v!==null&&v!==undefined)sheet.celldata.push({r,c,v});}));delete sheet.data;
 }
 return sheet;
});}
function renderWorkbook(sheets,restore=null){
 const firstMount=!ready;
 root.render(React.createElement(react.Workbook,{key:workbookKey,data:structuredClone(sheets),allowEdit:!readOnly,showToolbar:false,cellContextMenu:['copy'],headerContextMenu:['copy'],sheetTabContextMenu:[],hooks:{beforeAddSheet:()=>false,afterSelectionChange:syncTools},onChange:workbookChanged,ref:ref=>{
  if(!ref)return;editor=ref;window.nozeliSheetEditor=editor;chartSurface.refresh();
  // Fortune exposes its ref before its passive initialization has materialized
  // the active sheet; timer ordering alone cannot establish that it is ready.
  if(firstMount&&!ready&&!initialization)initialization=initializeWorkbook({current:()=>editor,expected:sheets,onReady:snapshot=>{if(ready)return;initial=snapshot;lastContent=contents(initial);lastLayout=layout(initial);ready=true;syncTools(editor.getSheet().id);chartSurface.refresh();document.querySelector('#sheet').inert=false;send('ready');}});
  if(restore){const saved=restore;restore=null;requestAnimationFrame(()=>restoreSheetReadingPosition(saved,true));}
 }}));
}
function restoreSheetReadingPosition(saved,restoreTab=false){
 if(!restoreTab&&editor.getSheet().id!==saved.id)return;
 if(editor.getAllSheets().some(sheet=>sheet.id===saved.id)){
  if(editor.getSheet().id!==saved.id)editor.activateSheet({id:saved.id});
  // updateSheet freezes its input; setSelection normalizes ranges in place.
  if(saved.selection?.length)editor.setSelection(structuredClone(saved.selection));
 }
 requestAnimationFrame(()=>{if(editor.getSheet().id!==saved.id)return;for(const {selector,top,left} of saved.scroll){const node=document.querySelector(selector);if(node){node.scrollTop=top;node.scrollLeft=left;}}});
}
window.nozeliSheetModels={
 isComposing:()=>Boolean(composingInput),
 setReadOnly,
 snapshotModel(){if(!ready)throw Error('电子表格尚未就绪');return structuredClone(chartSurface.project(editor.getAllSheets()));},
 applyModel(model){
  if(!ready||!readOnly)throw Error('只有就绪的阅读副本可接收表格');
  revision++;sheetMenu.close();
  chartSurface.load(model);
  const saved={id:editor.getSheet().id,selection:structuredClone(editor.getSelection()),scroll:['.luckysheet-scrollbar-x','.luckysheet-scrollbar-y'].map(selector=>{const node=document.querySelector(selector);return {selector,top:node?.scrollTop||0,left:node?.scrollLeft||0};})};
  const local=editor.getAllSheets(),next=structuredClone(model).map(sheet=>{
   const previous=local.find(item=>item.id===sheet.id);
   for(const key of ['scrollTop','scrollLeft','luckysheet_select_save','luckysheet_select_status']){delete sheet[key];if(previous?.[key]!==undefined)sheet[key]=structuredClone(previous[key]);}
   if(sheet.id===saved.id){sheet.scrollTop=saved.scroll.find(item=>item.selector.endsWith('-y')).top;sheet.scrollLeft=saved.scroll.find(item=>item.selector.endsWith('-x')).left;sheet.luckysheet_select_save=saved.selection;}
   sheet.status=sheet.id===saved.id?1:0;return sheet;
  });
  if(local.some(sheet=>!next.some(item=>item.id===sheet.id))){workbookKey++;renderWorkbook(next,saved);}
  else {editor.updateSheet(next);requestAnimationFrame(()=>restoreSheetReadingPosition(saved));}
 }
};
 function applyAppearance(theme,palette){document.documentElement.dataset.theme=theme==='dark'?'dark':'light';document.documentElement.dataset.palette=palette==='slate'?'slate':'sage';}
 
addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();if(ready)send('save');}},true);
addEventListener('message',async event=>{
 if(event.source!==parent||event.origin!==location.origin||!event.data?.nozeliSheet)return;const data=event.data;
 try{
  if(data.type==='open'&&!channel){
   readOnly=data.readOnly===true;
   channel=data.nozeliSheet;applyAppearance(data.theme,data.palette);original=data.bytes;baseline=await openPackage(original);root=ReactDOM.createRoot(document.querySelector('#sheet'));
   recoveredSnapshot=Array.isArray(data.recoverySheets)&&data.recoverySheets.length>0;
   const opening=recoveredSnapshot?recoveryInput(data.recoverySheets):baseline;
   chartSurface.load(opening);
   renderWorkbook(opening);
  }else if(data.nozeliSheet===channel&&data.type==='appearance'){
   applyAppearance(data.theme,data.palette);
  }else if(data.nozeliSheet===channel&&data.type==='context-close'){
   sheetMenu.close();
  }else if(data.nozeliSheet===channel&&data.type==='clipboard-result'){
   const request=clipboardRequests.get(data.requestId);if(request){clipboardRequests.delete(data.requestId);data.error?request.reject(Error(data.error)):request.resolve(data.value);}
  }else if(data.nozeliSheet===channel&&data.type==='commit'){
   flushCell();send('exported',{requestId:data.requestId});
  }else if(data.nozeliSheet===channel&&data.type==='snapshot'){
   flushCell();
   send('exported',{requestId:data.requestId,bytes:new TextEncoder().encode(JSON.stringify({schema:'nozeli-sheet-recovery-v1',name:data.name,sheets:chartSurface.project(editor.getAllSheets()),original:Array.from(original)}))});
  }else if(data.nozeliSheet===channel&&data.type==='export'){
   if(recoveredSnapshot)throw Error('当前显示完整表格恢复快照；请在本机恢复中导出完整表格编辑快照，尚不支持将全部格式写回 XLSX。');
   flushCell();const current=chartSurface.project(editor.getAllSheets());
   const bytes=await patchPackage(original,baseline,current,initial);send('exported',{requestId:data.requestId,bytes});
  }
 }catch(error){send('error',{requestId:data.requestId,code:error.code,message:error.message});}
});

const sheetMenu=mountContextMenu({id:'sheet-context-menu',label:'单元格操作',onOpen:()=>send('context-menu'),onClose:()=>{
 formatButton.setAttribute('aria-expanded','false');send('context-close');
},onError:message=>send('error',{message})});
// The shared menu deliberately focuses without scrolling the document. Scroll
// just the menu panel when navigating beyond the last visible row instead.
document.addEventListener('focusin',event=>{
 const panel=event.target.closest('.nozeli-context-menu');
 if(panel&&panel.scrollHeight>panel.clientHeight)event.target.scrollIntoView({block:'nearest'});
});
sheetMenu.menu.addEventListener('pointerenter',event=>{
 // If the panel has to cover its trigger, require a click, not just hover.
 if(!event.target.matches('button[aria-haspopup]'))return;
 const box=event.target.getBoundingClientRect();
 if(Math.max(box.left,innerWidth-box.right)<sheetMenu.menu.offsetWidth+9)event.stopPropagation();
},true);
const clipboardRequests=new Map();
function clipboard(action,text){return new Promise((resolve,reject)=>{
 const requestId=crypto.randomUUID(),timer=setTimeout(()=>{clipboardRequests.delete(requestId);reject(Error('剪贴板操作超时'));},10000);
 clipboardRequests.set(requestId,{resolve:value=>{clearTimeout(timer);resolve(value);},reject:error=>{clearTimeout(timer);reject(error);}});send('clipboard',{requestId,action,text});
});}
const formatFields={
 fontSize:{label:'字号',type:'number',min:6,max:72,value:11},
 fontColor:{label:'文字颜色',type:'color',value:'#000000'},
 fillColor:{label:'填充颜色',type:'color',value:'#ffffff'},
 numberFormat:{label:'数字格式',options:[['General','常规'],['0','整数'],['0.00','两位小数'],['0.00%','百分比'],['yyyy-mm-dd','日期'],['@','文本']]},
 horizontal:{label:'水平对齐',options:[['left','左对齐'],['center','居中'],['right','右对齐']]},
 vertical:{label:'垂直对齐',options:[['top','顶部'],['middle','居中'],['bottom','底部']]},
 border:{label:'边框',options:[['border-all','所有边框'],['border-outside','外边框'],['border-top','上边框'],['border-bottom','下边框'],['border-left','左边框'],['border-right','右边框'],['border-none','无边框']]},
 rowHeight:{label:'行高（像素）',type:'number',min:12,max:545,value:24},
 columnWidth:{label:'列宽（像素）',type:'number',min:16,max:1790,value:100},
};
function chooseFormat(field,value){
 const dialog=document.createElement('dialog'),form=document.createElement('form'),label=document.createElement('label');
 dialog.id='sheet-format-dialog';dialog.setAttribute('aria-label',field.label);
 const input=document.createElement(field.options?'select':'input');
 if(field.options){for(const [key,text] of field.options)input.add(new Option(text,key));}
 else {input.type=field.type;if(field.min!==undefined){input.min=field.min;input.max=field.max;}input.required=true;}
 input.value=value??field.value??field.options[0][0];if(input.tagName==='SELECT'&&!input.value)input.selectedIndex=0;
 label.append(field.label,input);
 const cancel=document.createElement('button'),accept=document.createElement('button'),actions=document.createElement('div');
 cancel.type='button';cancel.textContent='取消';accept.type='submit';accept.textContent='应用';actions.append(cancel,accept);
 form.append(label,actions);dialog.append(form);document.body.append(dialog);
 return new Promise(resolve=>{
  // close() clears [open] now, but dispatches close in a later task. Resolve
  // the user's choice now so the next menu cannot snapshot the previous format.
  const finish=value=>{dialog.onclose=null;if(dialog.open)dialog.close();dialog.remove();resolve(value);};
  dialog.onclose=()=>finish(null); // External close (e.g. permission revoked).
  const apply=()=>{if(input.reportValidity())finish(input.type==='number'?input.valueAsNumber:input.value);};
  accept.addEventListener('click',event=>{event.preventDefault();apply();});
  dialog.addEventListener('keydown',event=>{
   event.stopPropagation();
   if(event.key==='Enter'&&!event.isComposing&&event.keyCode!==229&&event.target!==cancel&&event.target!==accept){event.preventDefault();apply();}
  });
  cancel.onclick=()=>finish(null);dialog.oncancel=event=>{event.preventDefault();finish(null);};
  dialog.showModal();input.focus();
 });
}
function setRangeFormat(range,cells,attr,value){
 if(!['bl','it','fs','fc'].includes(attr)||!cells.some(row=>row.some(cell=>cell?.ct?.t==='inlineStr'))){
  editor.setCellFormatByRange(attr,value,range);return;
 }
 const calls=[];
 for(let r=range.row[0];r<=range.row[1];r++)for(let c=range.column[0];c<=range.column[1];c++){
  const cell=cells[r-range.row[0]]?.[c-range.column[0]];
  calls.push({name:'setCellFormat',args:[r,c,attr,value]});
  if(cell?.ct?.t==='inlineStr')calls.push({name:'setCellFormat',args:[r,c,'ct',{...cell.ct,s:cell.ct.s.map(run=>({...run,[attr]:value}))}]});
 }
 editor.batchCallApis(calls);
}
// The selection hook is hot: checking the controls must not expand celldata,
// copy a rectangle or serialize the workbook on every arrow key.
function selectionState(id){
 const active=editor.getAllSheets().find(sheet=>sheet.id===id),ranges=editor.getSelection()||[];
 const candidate=ranges.length===1?ranges[0]:null;
 const inBounds=(axis,limit)=>axis?.length===2&&axis.every(Number.isInteger)&&axis[0]>=0&&axis[0]<=axis[1]&&axis[1]<limit;
 let reason='';
 if(!active||!inBounds(candidate?.row,active.row)||!inBounds(candidate?.column,active.column))reason='请选择一个连续区域';
 else if((candidate.row[1]-candidate.row[0]+1)*(candidate.column[1]-candidate.column[0]+1)>10000)reason='选区不能超过 10000 格';
 const writable=Boolean(active&&!activeSheetReadOnly(id));
 const chartReason=reason||(writable&&!chartSurface.editable(active)?'工作表含隐藏行列，不能插入图表':'');
 return {active,ranges,range:reason?null:candidate,writable,reason,chartReason,format:writable&&!reason,insertChart:writable&&!chartReason};
}
function syncTools(id){
 if(!ready)return;
 const state=selectionState(id);
 tools.hidden=!state.writable;
 formatButton.disabled=!state.format;chartButton.disabled=!state.insertChart;
 formatButton.title=state.reason;chartButton.title=state.chartReason;
 if(hint.textContent!==state.chartReason)hint.textContent=hint.title=state.chartReason;
}
function openSheetMenu(x,y,trigger){
 if(!ready||composingInput||document.querySelector('dialog[open]'))return;
 if(pendingInput)flushCell();
 const id=editor.getSheet().id,state=selectionState(id);
 const {active,ranges,writable,format,insertChart}=state;
 // Fortune freezes selection arrays; API calls must own their range.
 const range=state.range&&structuredClone(state.range);
 const selection=JSON.stringify(ranges),version=revision;
 const current=()=>ready&&revision===version&&!composingInput&&editor.getSheet().id===id&&
  JSON.stringify(editor.getSelection()||[])===selection&&(!writable||!activeSheetReadOnly(id));
 const stale=()=>{hint.textContent=hint.title='表格或选区已变化，请重新选择。';};
 const createChart=()=>insertChart&&chartSurface.create(range,current);
 if(trigger===chartButton)return createChart();
 if(trigger&&!format)return;
 const cells=range?editor.getCellsByRange(range):[],first=cells[0]?.[0];
 const source=originalSheet(id);
 const merge=!trigger&&format&&active.config?.merge?.[`${range.row[0]}_${range.column[0]}`];
 const fullMerge=merge&&canUnmergeRange(source,active,range);
 const mergeAllowed=!trigger&&format&&canMergeRange(source,active,range);
 const toggles={bold:first?.bl===1,italic:first?.it===1,wrap:first?.tb===2};
 const formats=format?[
  ...Object.entries({bold:'加粗',italic:'斜体',wrap:'自动换行'}).map(([id,label])=>({id,label,checked:toggles[id],
   enabled:id!=='wrap'||!cells.some(row=>row.some(cell=>Number(cell?.tb)===1))})),{separator:true},
  ...Object.entries(formatFields).map(([id,field])=>({id,label:field.label+'…',enabled:id!=='border'||!cells.some(row=>row.some(cell=>cell?.mc))}))
 ]:[];
 const copy={id:'copy',label:'复制',enabled:Boolean(range),shortcut:'Ctrl/Cmd+C'},find={id:'find',label:'查找单元格…',shortcut:'Ctrl/Cmd+F'};
 const items=trigger?formats:!writable?[copy,find]:[
  {id:'undo',label:'撤销',shortcut:'Ctrl/Cmd+Z'},{id:'redo',label:'重做',shortcut:'Ctrl/Cmd+Shift+Z'},{separator:true},
  copy,{id:'paste',label:'粘贴内容',enabled:format,shortcut:'Ctrl/Cmd+V'},{id:'clear',label:'清空内容',enabled:format},
  {id:'formula',label:'编辑内容 / 公式',enabled:format&&range.row[0]===range.row[1]&&range.column[0]===range.column[1]},find,{separator:true},
  {id:'insertChart',label:'插入图表…',enabled:insertChart,hint:state.chartReason},
  {id:'format',label:'格式',enabled:format,hint:state.reason,children:formats},
  {id:'mergeGroup',label:'合并',enabled:format,hint:state.reason,children:[
   {id:'merge',label:'合并单元格',enabled:mergeAllowed},{id:'unmerge',label:'取消合并',enabled:Boolean(fullMerge)}]},
 ];
 if(trigger){const box=trigger.getBoundingClientRect();x=box.left;y=box.bottom+3;}
 sheetMenu.menu.setAttribute('aria-label',trigger?'单元格格式':'单元格操作');
 sheetMenu.open(items,{x,y,focus:trigger||document.activeElement,run:async command=>{
  if(!current())return stale();
  if(command==='copy')return clipboard('write',cells.map(row=>row.map(cell=>{
   const text=String(cell?.m??cellValue(cell)??'');
   return /[\t\n\r"]/.test(text)?'"'+text.replaceAll('"','""')+'"':text;
  }).join('\t')).join('\n'));
  if(command==='find')return findCell();
  if(!writable)return;
  if(command==='undo')return editor.handleUndo();if(command==='redo')return editor.handleRedo();
  if(command==='formula'){const input=document.querySelector('#luckysheet-functionbox-cell');input.focus();getSelection()?.selectAllChildren(input);return;}
  if(command==='insertChart')return createChart();
  if(command==='merge'){if(mergeAllowed)editor.mergeCells([range],'merge-all');return;}
  if(command==='unmerge'){if(fullMerge)editor.cancelMerge([{row:[merge.r,merge.r+merge.rs-1],column:[merge.c,merge.c+merge.cs-1]}]);return;}
  const toggle={bold:['bl',first?.bl===1?0:1],italic:['it',first?.it===1?0:1],wrap:['tb',first?.tb===2?0:2]}[command];
  // Fortune schedules React state; commit the new editor ref and onChange
  // revision together before another menu can capture cells and revision.
  if(toggle)return ReactDOM.flushSync(()=>setRangeFormat(range,cells,...toggle));
  const field=formatFields[command];
  if(field){
   const values={fontSize:first?.fs,fontColor:first?.fc,fillColor:first?.bg,numberFormat:first?.ct?.fa,
    horizontal:['center','left','right'][first?.ht],vertical:['middle','top','bottom'][first?.vt],
    rowHeight:active?.config?.rowlen?.[range.row[0]],columnWidth:active?.config?.columnlen?.[range.column[0]]};
   const value=await chooseFormat(field,values[command]);
   if(value===null)return;
   if(!current())return stale();
   return ReactDOM.flushSync(()=>{
    if(command==='rowHeight'||command==='columnWidth'){
     const axis=command==='rowHeight'?range.row:range.column, sizes={};
     for(let i=axis[0];i<=axis[1];i++)sizes[i]=value;
     if(command==='rowHeight')editor.setRowHeight(sizes,{},true);else editor.setColumnWidth(sizes,{},true);
    }else if(command==='border'){
     editor.setCellFormat(range.row[0],range.column[0],'bd',{rangeType:'range',borderType:value,color:'#000000',style:'1',range:[{row:range.row,column:range.column}]});
    }else if(command==='numberFormat'){
     const calls=[];
     for(let r=range.row[0];r<=range.row[1];r++)for(let c=range.column[0];c<=range.column[1];c++){
      const cell=cells[r-range.row[0]]?.[c-range.column[0]];
      calls.push({name:'setCellFormat',args:[r,c,'ct',{...cell?.ct,fa:value,t:cell?.ct?.t??'g'}]});
     }
     editor.batchCallApis(calls);
    }else{
     const [attr,format]={fontSize:['fs',value],fontColor:['fc',value],fillColor:['bg',value],horizontal:['ht',['center','left','right'].indexOf(value)],vertical:['vt',['middle','top','bottom'].indexOf(value)]}[command];
     setRangeFormat(range,cells,attr,format);
    }
   });
  }
  if(command==='clear'){
   const calls=[];
   for(let r=range.row[0];r<=range.row[1];r++)for(let c=range.column[0];c<=range.column[1];c++)calls.push({name:'clearCell',args:[r,c]});
   editor.batchCallApis([...calls,{name:'calculateFormula',args:[]}]);return;
  }
  let data;
  if(command==='paste'){
   const text=await clipboard('read');if(!current())return stale();
   data=parseTabular(text);if(!data.length)return;
  }else return;
  const target={row:[range.row[0],range.row[0]+data.length-1],column:[range.column[0],range.column[0]+data[0].length-1]};
  const sheet=editor.getSheet();if(data.length*data[0].length>10000||target.row[1]>=sheet.row||target.column[1]>=sheet.column)throw Error('粘贴范围过大或超出当前表格，未修改。');
  // Fortune's public batch API keeps the edit and dependent recalculation in
  // one native undo transaction. Separate calls require two undos for one paste.
  const calls=[];
  for(let r=target.row[0];r<=target.row[1];r++)for(let c=target.column[0];c<=target.column[1];c++)calls.push({name:'clearCell',args:[r,c]});
  editor.batchCallApis([...calls,{name:'setCellValuesByRange',args:[data,target,document.querySelector('#luckysheet-rich-text-editor')]},{name:'calculateFormula',args:[]}]);
 }});
 if(trigger)trigger.setAttribute('aria-expanded','true');
}
for(const button of [formatButton,chartButton]){
 // Keep Fortune's selection and pending editor intact through pointerdown.
 button.addEventListener('mousedown',event=>event.preventDefault());
 button.addEventListener('click',()=>{
  if(composingInput)return;
  if(pendingInput)flushCell();
  button.focus({preventScroll:true});openSheetMenu(0,0,button);
 });
}
formatButton.addEventListener('keydown',event=>{
 if(event.key==='ArrowDown'){event.preventDefault();formatButton.click();}
});
function parseTabular(text){
 const rows=[[]];let field='',quoted=false;
 for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'&&(quoted||!field)){if(quoted&&text[i+1]==='"'){field+='"';i++;}else quoted=!quoted;}else if(!quoted&&(c==='\t'||c==='\n'||c==='\r')){rows.at(-1).push(field);field='';if(c!=='\t'){if(c==='\r'&&text[i+1]==='\n')i++;rows.push([]);}}else field+=c;}
 rows.at(-1).push(field);if(rows.length>1&&rows.at(-1).length===1&&rows.at(-1)[0]==='')rows.pop();const width=Math.max(...rows.map(r=>r.length));return rows.map(row=>Array.from({length:width},(_,i)=>row[i]||''));
}
function findCell(){
 let dialog=document.querySelector('#sheet-find');if(!dialog){dialog=document.createElement('dialog');dialog.id='sheet-find';dialog.innerHTML='<form><label>查找单元格 <input required aria-label="查找单元格"></label><button>查找下一处</button><button type="button">关闭</button><p role="status"></p></form>';document.body.append(dialog);dialog.querySelector('[type=button]').onclick=()=>dialog.close();}
 const input=dialog.querySelector('input');
 let last='',offset=0;const status=dialog.querySelector('p');status.textContent='';
 const find=()=>{
  if(!input.reportValidity())return;
  const query=input.value.toLowerCase();if(query!==last)offset=0;last=query;
  const {data,column}=editor.getSheet(),size=data.length*column;
  for(let i=0;i<size;i++){
   const index=(offset+i)%size,r=Math.floor(index/column),c=index%column,cell=data[r]?.[c];
   if(!cell||![cell.f,cell.m,cellValue(cell)].some(text=>text!=null&&String(text).toLowerCase().includes(query)))continue;
   offset=index+1;editor.setSelection([{row:[r,r],column:[c,c]}]);
   status.textContent=`已定位 · 第 ${r+1} 行，第 ${c+1} 列`;return;
  }
  status.textContent='未找到';
 };
 // This iframe is sandboxed without allow-forms.
 dialog.querySelector('button').onclick=event=>{event.preventDefault();find();};
 input.onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing&&event.keyCode!==229){event.preventDefault();find();}};
 dialog.showModal();input.focus();
}
// Fortune resolves frozen/scrolled grid coordinates and retains an in-range
// selection. Its stock menu is hidden; supported content APIs use our shell.
addEventListener('contextmenu',event=>{if(!ready||event.target.closest('input,textarea,[contenteditable],.nozeli-context-menu,.luckysheet-sheets-item'))return;if(!event.target.closest('#sheet'))return;event.preventDefault();const{x,y}=event;requestAnimationFrame(()=>openSheetMenu(x,y));},true);
addEventListener('keydown',event=>{
 if(!ready||event.isComposing||event.keyCode===229||composingInput||event.target.closest('.nozeli-context-menu,dialog,#nozeli-chart-overlay,input,textarea')||event.target.closest(cellInputSelector)&&editor.editingCell())return;
 if((event.ctrlKey||event.metaKey)&&['z','y'].includes(event.key.toLowerCase())&&activeSheetReadOnly(editor.getSheet().id)){
  // Fortune handles history before its normal allowEdit check.
  event.preventDefault();event.stopPropagation();return;
 }
 if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){
  event.preventDefault();event.stopPropagation();findCell();return;
 }
 if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10'){
  event.preventDefault();event.stopPropagation();const b=document.querySelector('#sheet canvas')?.getBoundingClientRect();openSheetMenu((b?.left||0)+80,(b?.top||0)+50);
 }
},true);
