import {resolveChartRange} from './sheet-charts.mjs';
// Browser-only OOXML adapter. Preserve untouched ZIP members; never rebuild a source workbook.
const NS='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CHART='http://schemas.openxmlformats.org/drawingml/2006/chart';
const CHART_EX='http://schemas.microsoft.com/office/drawing/2014/chartex';
const CHART_EX_REL='http://schemas.microsoft.com/office/2014/relationships/chartEx';
const DRAW='http://schemas.openxmlformats.org/drawingml/2006/main';
const SHEET_DRAW='http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const PACKAGE_REL='http://schemas.openxmlformats.org/package/2006/relationships';
const WORKBOOK='xl/workbook.xml', WORKBOOK_RELS='xl/_rels/workbook.xml.rels', CONTENT_TYPES='[Content_Types].xml';
const xml=text=>{if(/<!DOCTYPE|<!ENTITY/i.test(text))throw Error('不支持 XML 实体');const doc=new DOMParser().parseFromString(text,'application/xml');if(doc.querySelector('parsererror'))throw Error('无效 XML');return doc;};
const elements=(node,name)=>Array.from(node.getElementsByTagNameNS('*',name));
const children=(node,name)=>Array.from(node?.children||[]).filter(el=>el.namespaceURI===node.namespaceURI&&(!name||el.localName===name));
const child=(node,name)=>children(node,name)[0];
const serialize=node=>new XMLSerializer().serializeToString(node);
const writePart=(zip,name,doc)=>zip.file(name,serialize(doc));
const readPart=async(zip,name)=>xml(await zip.file(name).async('string'));
const add=(parent,name,attrs={},before=null)=>{
 const doc=parent.ownerDocument, node=doc.createElementNS(parent.namespaceURI,name);
 for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
 return parent.insertBefore(node,before);
};
const address=(r,c)=>{let s='';for(c++;c;c=Math.floor((c-1)/26))s=String.fromCharCode(65+(c-1)%26)+s;return s+(r+1);};
const position=ref=>{
 const parts=/^\$?([A-Z]+)\$?([1-9]\d*)$/.exec(ref||'');
 if(!parts)throw Error('无效的单元格地址');
 let c=0;for(const letter of parts[1])c=c*26+letter.charCodeAt(0)-64;
 return {r:Number(parts[2])-1,c:c-1};
};
const rectangle=ref=>{
 const [first,last=first]=ref.split(':'), {r,c}=position(first), end=position(last);
 return {r,c,rs:end.r-r+1,cs:end.c-c+1};
};
const rangeRef=m=>`${address(m.r,m.c)}:${address(m.r+m.rs-1,m.c+m.cs-1)}`;
const overlaps=(a,b)=>a.r<b.r+b.rs&&b.r<a.r+a.rs&&a.c<b.c+b.cs&&b.c<a.c+a.cs;
const inside=(m,r,c)=>r>=m.r&&r<m.r+m.rs&&c>=m.c&&c<m.c+m.cs;
const mergeKey=m=>`${m.r}_${m.c}`;
const flag=value=>value===true||value===1||value==='1'||value==='true';
const rowPixels=points=>Math.round(points*4/3);
// SpreadsheetML column widths are measured in maximum digit widths (7 px in the standard font).
const columnPixels=width=>Math.round(width*7);
const hAlign=['center','left','right'], vAlign=['middle','top','bottom'];
const borderSides={l:'left',r:'right',t:'top',b:'bottom'};
const borderStyles=['none','thin','hair','dotted','dashed','dashDot','dashDotDot','double','medium','mediumDashed','mediumDashDot','mediumDashDotDot','slantDashDot','thick'];
const specialFormula=formula=>['array','shared','dataTable'].includes(formula?.getAttribute('t'));
const relationship=(rels,type)=>children(rels.documentElement,'Relationship').find(el=>el.getAttribute('Type')?.endsWith(`/${type}`));
function partName(rel){
 const target=rel?.getAttribute('Target');
 if(!target||rel.getAttribute('TargetMode')==='External'||target.split('/').includes('..'))throw Error('不支持的表格文件路径');
 return target.startsWith('/')?target.slice(1):`xl/${target.replace(/^\.\//,'')}`;
}
const normalizePart=(base,target)=>{
 if(!target||/[\\?#]/.test(target))return null;
 const parts=target.startsWith('/')?[]:base.split('/').slice(0,-1);
 for(const part of target.split('/')){
  if(!part||part==='.')continue;
  if(part==='..'){if(!parts.length)return null;parts.pop();}else parts.push(part);
 }
 return parts.join('/');
};
const relsPart=name=>name.replace(/([^/]+)$/,'_rels/$1.rels');
const relationById=(rels,id)=>children(rels?.documentElement,'Relationship').find(el=>el.getAttribute('Id')===id);
const internalTarget=(rel,base)=>rel&&rel.getAttribute('TargetMode')!=='External'?normalizePart(base,rel.getAttribute('Target')):null;
const textValue=node=>node?Array.from(node.getElementsByTagNameNS('*','t')).map(t=>t.textContent||'').join(''):null;
const cachedValues=node=>{
 const count=Math.min(10000,Number(child(node,'ptCount')?.getAttribute('val'))||0), points=Array.from({length:count},()=>null);
 for(const pt of children(node,'pt')){
  const index=Number(pt.getAttribute('idx'));
  if(Number.isInteger(index)&&index>=0&&index<10000)points[index]=child(pt,'v')?.textContent??null;
 }
 return Array.from(points,value=>value??null);
};
const chartRef=node=>{
 const ref=child(node,'numRef')||child(node,'strRef');
 const literal=child(node,'numLit')||child(node,'strLit');
 return ref||literal?{ref:child(ref,'f')?.textContent||null,values:cachedValues(literal||child(ref,'numCache')||child(ref,'strCache'))}:null;
};
const anchorPoint=(node,name)=>{const point=child(node,name);if(!point)return null;return {row:Number(child(point,'row')?.textContent||0),col:Number(child(point,'col')?.textContent||0),offsetX:Number(child(point,'colOff')?.textContent||0),offsetY:Number(child(point,'rowOff')?.textContent||0)};};
const chartKinds={column:'barChart',bar:'barChart',line:'lineChart',area:'areaChart',pie:'pieChart'};
const chartType=plot=>{
 const kinds=children(plot).filter(item=>item.localName.endsWith('Chart'));
 const element=kinds.length===1?kinds[0]:null;
 const grouping=child(element,'grouping')?.getAttribute('val'), dir=child(element,'barDir')?.getAttribute('val');
 const type=element?.localName.replace(/Chart$/,'');
 const supported=Object.hasOwn(chartKinds,type)&&(!grouping||grouping===(type==='bar'?'clustered':'standard'))&&(type!=='bar'||['bar','col'].includes(dir));
 return {type:supported?(type==='bar'&&dir==='col'?'column':type):'unsupported',element};
};
const chartTitle=chart=>{const title=child(chart,'title');return textValue(title)||chartRef(child(title,'tx'))?.values[0]||'';};
const chartStyle=chart=>{const sp=child(child(chart,'plotArea'),'spPr'),solid=elementsSafe(sp,'solidFill')[0],rgb=elementsSafe(solid,'srgbClr')[0];return rgb?.getAttribute('val')?{fill:'#'+rgb.getAttribute('val')}:{};};
const elementsSafe=(node,name)=>node?elements(node,name):[];
const emu=9525;
const hasHiddenChartData=sheet=>children(child(sheet,'sheetData'),'row').some(row=>flag(row.getAttribute('hidden')))||children(child(sheet,'cols'),'col').some(col=>flag(col.getAttribute('hidden')));
const chartAxes=plot=>({category:child(plot,'catAx')||child(plot,'dateAx'),value:child(plot,'valAx')});
const chartFlag=(node,name)=>{const item=child(node,name);return !!item&&flag(item.getAttribute('val')??'1');};
const onlyChildren=(node,allowed)=>!node||Array.from(node.children).every(item=>item.namespaceURI===node.namespaceURI&&allowed.includes(item.localName));
const labelFlags=['showLegendKey','showVal','showCatName','showSerName','showPercent','showBubbleSize'];
const simpleTitle=title=>{
 if(!title)return true;
 const rich=child(child(title,'tx'),'rich');
 return onlyChildren(title,['tx','layout','overlay','spPr','txPr'])&&!!rich&&Array.from(rich.children).every(node=>node.namespaceURI===DRAW&&['bodyPr','lstStyle','p'].includes(node.localName))&&
  rich.getElementsByTagNameNS(DRAW,'p').length===1&&rich.getElementsByTagNameNS(DRAW,'t').length===1&&!rich.getElementsByTagNameNS(DRAW,'fld').length;
};
const chartCacheNode=ref=>child(ref,'numCache')||child(ref,'strCache');
const simpleSource=(source,kinds)=>{
 if(!source)return true;
 if(source.children.length!==1||!onlyChildren(source,kinds))return false;
 const data=source.firstElementChild;
 if(data.localName==='v')return true;
 if(data.localName.endsWith('Lit'))return onlyChildren(data,['formatCode','ptCount','pt']);
 return !!child(data,'f')&&onlyChildren(data,['f','numCache','strCache'])&&onlyChildren(chartCacheNode(data),['formatCode','ptCount','pt']);
};
const simplePlotFill=style=>onlyChildren(style,[])||style.children.length===1&&style.firstElementChild.namespaceURI===DRAW&&style.firstElementChild.localName==='solidFill'&&
 style.firstElementChild.children.length===1&&style.firstElementChild.firstElementChild.localName==='srgbClr'&&!style.firstElementChild.firstElementChild.children.length;
const simpleAxis=(axis,category)=>!axis||!!child(axis,'axId')&&!!child(axis,'axPos')&&onlyChildren(axis,['axId','scaling','delete','axPos','majorGridlines','title','numFmt','majorTickMark','minorTickMark','tickLblPos','crossAx','crosses','crossBetween',...(category?['auto','lblAlgn','lblOffset','noMultiLvlLbl']:[])])&&
 onlyChildren(child(axis,'scaling'),['orientation'])&&!chartFlag(axis,'delete')&&onlyChildren(child(axis,'majorGridlines'),[])&&simpleTitle(child(axis,'title'));
const chartRootOrder=['title','autoTitleDeleted','plotArea','legend','plotVisOnly','dispBlanksAs','showDLblsOverMax','extLst'];
function simpleChart(doc,chart,plot,element,type,series){
 if(type==='unsupported'||!element||!series.length||series.some(item=>!item.values)||(type==='pie'&&series.length!==1))return false;
 const {category,value}=chartAxes(plot), labels=child(element,'dLbls'),legend=child(chart,'legend');
 return onlyChildren(doc.documentElement,['date1904','lang','roundedCorners','style','chart','spPr','txPr','printSettings'])&&
  onlyChildren(chart,chartRootOrder.filter(name=>name!=='extLst'))&&simpleTitle(child(chart,'title'))&&
  onlyChildren(legend,['legendPos','layout','overlay','spPr','txPr'])&&onlyChildren(child(legend,'layout'),[])&&!chartFlag(legend,'overlay')&&
  onlyChildren(plot,['layout',element.localName,'catAx','valAx','spPr'])&&onlyChildren(child(plot,'layout'),[])&&simplePlotFill(child(plot,'spPr'))&&
  children(plot,'catAx').length===(type==='pie'?0:1)&&children(plot,'valAx').length===(type==='pie'?0:1)&&simpleAxis(category,true)&&simpleAxis(value,false)&&
  onlyChildren(element,['barDir','grouping','varyColors','ser','dLbls','gapWidth','overlap','marker','smooth','firstSliceAng','axId'])&&
  !chartFlag(element,'marker')&&!chartFlag(element,'smooth')&&!Number(child(element,'overlap')?.getAttribute('val')||0)&&!Number(child(element,'firstSliceAng')?.getAttribute('val')||0)&&
  onlyChildren(labels,labelFlags)&&labelFlags.filter(name=>name!=='showVal').every(name=>!chartFlag(labels,name))&&
  children(element,'ser').every(ser=>onlyChildren(ser,['idx','order','tx','spPr','invertIfNegative','cat','val','smooth'])&&
   !chartFlag(ser,'invertIfNegative')&&!chartFlag(ser,'smooth')&&simpleSource(child(ser,'tx'),['v','strRef'])&&
   simpleSource(child(ser,'cat'),['numRef','strRef','numLit','strLit'])&&simpleSource(child(ser,'val'),['numRef','numLit']));
}
async function sheetDrawing(zip,filename,sheet){
 const link=child(sheet,'drawing'),relsName=relsPart(filename);
 if(!link)return null;
 const rels=zip.file(relsName)?await readPart(zip,relsName):null;
 const rel=relationById(rels,link.getAttributeNS(REL,'id'));
 const name=rel?.getAttribute('Type')===REL+'/drawing'?internalTarget(rel,filename):null;
 return name&&zip.file(name)?{link,rels,rel,name}:null;
}
async function readSheetCharts(zip,filename,sheet){
 const drawingLink=await sheetDrawing(zip,filename,sheet);if(!drawingLink)return [];
 const {name:drawingName}=drawingLink, drawingRelName=relsPart(drawingName);
 if(!zip.file(drawingRelName))return [];
 const drawing=await readPart(zip,drawingName), drawingRels=await readPart(zip,drawingRelName), out=[];
 const hidden=hasHiddenChartData(sheet), protectedSheet=child(sheet,'sheetProtection');
 for(const [index,slot] of Array.from(drawing.documentElement.children).entries()){
  const chartNodes=elements(slot,'chart').filter(node=>[CHART,CHART_EX].includes(node.namespaceURI));
  const chartRefNode=chartNodes[0], rid=chartRefNode?.getAttributeNS(REL,'id');
  const rel=relationById(drawingRels,rid), relType=rel?.getAttribute('Type');
  const chartName=[REL+'/chart',CHART_EX_REL].includes(relType)?internalTarget(rel,drawingName):null;
  if(!chartName||!zip.file(chartName))continue;
  const anchorKinds=['twoCellAnchor','oneCellAnchor','absoluteAnchor'];
  const anchor=anchorKinds.includes(slot.localName)?slot:chartRefNode.closest(anchorKinds.join(','))||slot;
  const doc=await readPart(zip,chartName),chart=child(doc.documentElement,'chart'),plot=child(chart,'plotArea'),{type,element}=chartType(plot);
  const seriesNodes=children(element,'ser');
  const series=seriesNodes.map(ser=>{
   const tx=child(ser,'tx');
   return {name:chartRef(tx)?.values[0]||child(tx,'v')?.textContent||'',categories:chartRef(child(ser,'cat')),values:chartRef(child(ser,'val'))};
  });
  const nameRefs=seriesNodes.map(ser=>chartRef(child(ser,'tx'))?.ref??null);
  const axes=chartAxes(plot), axisTitles={category:chartTitle(axes.category),value:chartTitle(axes.value)};
  const extent=child(anchor,'ext'),pos=child(anchor,'pos'), frame=child(anchor,'graphicFrame');
  const simpleAnchor=anchor===slot&&anchor.namespaceURI===SHEET_DRAW&&anchorKinds.includes(anchor.localName)&&
   onlyChildren(anchor,['from','to','pos','ext','graphicFrame','clientData'])&&chartNodes.length===1&&frame?.contains(chartRefNode);
  const editable=simpleAnchor&&relType===REL+'/chart'&&doc.documentElement.namespaceURI===CHART&&!zip.file(relsPart(chartName))&&simpleChart(doc,chart,plot,element,type,series);
  const error=!editable?'图表类型或数据结构暂不支持编辑':hidden?'工作表含隐藏行列，图表按原件保留':protectedSheet?'工作表受保护':'';
  out.push({id:`${drawingName}:${index}`,type,title:chartTitle(chart),style:chartStyle(chart),series,legend:!!child(chart,'legend'),labels:chartFlag(child(element,'dLbls'),'showVal'),
   ...(axisTitles.category||axisTitles.value?{axisTitles}:{}),readOnly:Boolean(error),error,
   anchor:{from:anchorPoint(anchor,'from'),to:anchorPoint(anchor,'to'),x:pos?Number(pos.getAttribute('x'))/emu:null,y:pos?Number(pos.getAttribute('y'))/emu:null,width:extent?Number(extent.getAttribute('cx'))/emu:null,height:extent?Number(extent.getAttribute('cy'))/emu:null},
   _part:chartName,_drawing:drawingName,_index:index,_nameRefs:nameRefs,_hasCaches:seriesNodes.some(ser=>elementsSafe(ser,'numCache').length||elementsSafe(ser,'strCache').length)});
 }
 return out;
}
async function packageParts(zip){
 const book=await readPart(zip,WORKBOOK), rels=await readPart(zip,WORKBOOK_RELS);
 const names=new Map(children(rels.documentElement,'Relationship').map(rel=>[rel.getAttribute('Id'),rel]));
 const sheets=children(child(book.documentElement,'sheets'),'sheet').flatMap(sheet=>{
  const rel=names.get(sheet.getAttributeNS(REL,'id')||sheet.getAttribute('r:id'));
  return rel?.getAttribute('Type')?.endsWith('/worksheet')?[[sheet.getAttribute('name'),partName(rel)]]:[];
 });
 return {book,rels,sheets:new Map(sheets)};
}
const sourceCellHasData=cell=>cell.hasAttribute('cm')||cell.hasAttribute('vm')||!!(child(cell,'f')||child(cell,'is')||child(cell,'v'));
function importedLayout(sheet){
 let rowLimit=100,columnLimit=26;
 const config={merge:{},rowlen:{},columnlen:{},customHeight:{},customWidth:{},borderInfo:[]};
 const layoutReadOnly=!!child(sheet,'sheetProtection');let contentReadOnly=layoutReadOnly;
 const mergeBlocked={all:layoutReadOnly||['tableParts','legacyDrawing'].some(name=>child(sheet,name)),ranges:[],cells:{}};
 for(const el of children(child(sheet,'mergeCells'),'mergeCell')){
  const m=rectangle(el.getAttribute('ref'));config.merge[mergeKey(m)]=m;
  rowLimit=Math.max(rowLimit,m.r+m.rs);columnLimit=Math.max(columnLimit,m.c+m.cs);
 }
 for(const el of children(child(sheet,'hyperlinks'),'hyperlink'))mergeBlocked.ranges.push(rectangle(el.getAttribute('ref')));
 const cells=[];
 for(const row of children(child(sheet,'sheetData'),'row')){
  const r=Number(row.getAttribute('r'))-1;
  rowLimit=Math.max(rowLimit,r+1);
  if(row.hasAttribute('ht'))config.rowlen[r]=rowPixels(Number(row.getAttribute('ht')));
  if(flag(row.getAttribute('customHeight')))config.customHeight[r]=1;
  for(const cell of children(row,'c')){
   const {r,c}=position(cell.getAttribute('r'));
   rowLimit=Math.max(rowLimit,r+1);columnLimit=Math.max(columnLimit,c+1);
   if(cell.hasAttribute('s'))cells.push({r,c});
   const formula=child(cell,'f');
   if(formula||sourceCellHasData(cell))(mergeBlocked.cells[r]??=[]).push(c);
   if(specialFormula(formula))contentReadOnly=true;
   if(formula?.hasAttribute('ref'))mergeBlocked.ranges.push(rectangle(formula.getAttribute('ref')));
  }
 }
 const columns=children(child(sheet,'cols'),'col');
 for(const col of columns){
  const last=Number(col.getAttribute('max'));
  if(col.hasAttribute('width')&&last<=1000)columnLimit=Math.max(columnLimit,last);
 }
 for(const col of columns){
  if(!col.hasAttribute('width'))continue;
  const width=columnPixels(Number(col.getAttribute('width'))), manual=flag(col.getAttribute('customWidth'));
  for(let c=Number(col.getAttribute('min'))-1;c<Math.min(Number(col.getAttribute('max')),columnLimit,1000);c++){
   config.columnlen[c]=width;
   if(manual)config.customWidth[c]=1;
  }
 }
 const format=child(sheet,'sheetFormatPr');
 const defaults={};
 if(format?.hasAttribute('defaultRowHeight'))defaults.defaultRowHeight=rowPixels(Number(format.getAttribute('defaultRowHeight')));
 if(format?.hasAttribute('defaultColWidth'))defaults.defaultColWidth=columnPixels(Number(format.getAttribute('defaultColWidth')));
 return {config,mergeBlocked,cells,rowLimit,columnLimit,defaults,layoutReadOnly,contentReadOnly};
}
const themeNames=['lt1','dk1','lt2','dk2','accent1','accent2','accent3','accent4','accent5','accent6','hlink','folHlink'];
const basicColors=['000000','FFFFFF','FF0000','00FF00','0000FF','FFFF00','FF00FF','00FFFF'];
async function readTheme(zip,rels){
 const rel=relationship(rels,'theme');if(!rel)return [];
 const name=partName(rel);if(!zip.file(name))return [];
 const scheme=elements(await readPart(zip,name),'clrScheme')[0];
 return themeNames.map(key=>{
  const color=child(child(scheme,key));
  return color?.getAttribute(color.localName==='sysClr'?'lastClr':'val');
 });
}
function previewColor(color,theme){
 if(!color)return;
 const hex=color.argb?.slice(-6)||theme[color.theme]||(color.indexed<16?basicColors[color.indexed%8]:null);
 if(!/^[\da-f]{6}$/i.test(hex))return;
 if(!color.tint)return '#'+hex;
 const [r,g,b]=hex.match(/../g).map(channel=>parseInt(channel,16)/255);
 const min=Math.min(r,g,b),max=Math.max(r,g,b),diff=max-min,l=(min+max)/2;
 const saturation=diff?diff/(1-Math.abs(2*l-1)):0;
 const hue=diff?60*(max===r?(g-b)/diff+6:max===g?(b-r)/diff+2:(r-g)/diff+4):0;
 const light=color.tint>0?l+(1-l)*color.tint:l*(1+color.tint), amplitude=saturation*Math.min(light,1-light);
 return '#'+[0,8,4].map(n=>{
  const k=(n+hue/30)%12;
  return Math.round(255*(light-amplitude*Math.max(-1,Math.min(k-3,9-k,1)))).toString(16).padStart(2,'0');
 }).join('');
}
async function unzip(bytes){if(bytes.length>32*1024*1024)throw Error('表格超过 32 MiB');const z=await JSZip.loadAsync(bytes);const files=Object.values(z.files);if(files.length>10000||files.reduce((n,f)=>n+(f._data?.uncompressedSize||0),0)>128*1024*1024)throw Error('表格解压尺寸过大');return z;}
export async function openPackage(bytes){
 const preview=await unzip(bytes), {rels,sheets}=await packageParts(preview), source=new Map(), theme=await readTheme(preview,rels);
 // ExcelJS cannot parse chart-only drawings. Remove drawing links from the parse-only copy.
 // Export always patches the untouched original package; charts remain intact there.
 for(const [name,filename] of sheets){
  const doc=await readPart(preview,filename),sheet=doc.documentElement;
  const charts=await readSheetCharts(preview,filename,sheet);
  source.set(name,{...importedLayout(sheet),charts,nozeliChartDataHidden:hasHiddenChartData(sheet)});
  const drawings=children(doc.documentElement,'drawing');
  if(drawings.length){for(const el of drawings)el.remove();writePart(preview,filename,doc);}
 }
 for(const name of Object.keys(preview.files)){
  if(name.startsWith('xl/drawings/'))preview.remove(name);
  else if(/^xl\/worksheets\/_rels\//.test(name)&&name.endsWith('.rels')){const d=xml(await preview.file(name).async('string'));for(const el of elements(d,'Relationship'))if(el.getAttribute('Type')?.endsWith('/drawing'))el.remove();preview.file(name,new XMLSerializer().serializeToString(d));}
 }
 const book=new ExcelJS.Workbook();await book.xlsx.load(await preview.generateAsync({type:'uint8array'}));
 const result=book.worksheets.map((ws,index)=>{
  const original=source.get(ws.name);
  if(!original)throw Error('不支持的工作表类型');
  const {config,mergeBlocked,cells,rowLimit,columnLimit,defaults,layoutReadOnly,contentReadOnly}=original;
  if(rowLimit>10000||columnLimit>1000)throw Error('当前表格超出已验证范围（10000 行 / 1000 列）');
  const data=new Map(), borders=new Map();
  const visit=(cell,r,c)=>{
   const ref=address(r-1,c-1);if(data.has(ref))return;
   if(cell.border){
    let sides;
    for(const [key,name] of Object.entries(borderSides)){
     const side=cell.border[name], style=borderStyles.indexOf(side?.style);
     if(style>0)(sides??={row_index:r-1,col_index:c-1})[key]={style:String(style),color:previewColor(side.color,theme)||'#000000'};
    }
    if(sides)borders.set(ref,{rangeType:'cell',value:sides});
   }
   if(cell.type===ExcelJS.ValueType.Merge)return;
   let value=cell.value, f;
   if(value&&typeof value==='object'){
    if(value.formula||value.sharedFormula){f='='+cell.formula;value=cell.result??null;}
    else if(value.richText)value=value.richText.map(x=>x.text).join('');
    else if(value.text!==undefined)value=value.text;
    else if(value instanceof Date)value=(value.getTime()-(book.properties.date1904?Date.UTC(1904,0,1):Date.UTC(1899,11,30)))/86400000;
    else if(value.error)value=value.error;
    else throw Error('尚不支持的单元格类型 '+cell.address);
   }
   const v={v:value,m:cell.text,ct:{fa:cell.numFmt||'General',t:typeof value==='number'?'n':'g'}};
   if(f)v.f=f;if(cell.font?.bold)v.bl=1;if(cell.font?.italic)v.it=1;if(cell.font?.size)v.fs=cell.font.size;
   const fc=previewColor(cell.font?.color,theme), bg=cell.fill?.pattern==='solid'&&previewColor(cell.fill.fgColor,theme);
   if(fc)v.fc=fc;if(bg)v.bg=bg;
   const h=hAlign.indexOf(cell.alignment?.horizontal), vert=vAlign.indexOf(cell.alignment?.vertical==='center'?'middle':cell.alignment?.vertical);
   if(h!==-1)v.ht=h;if(vert!==-1)v.vt=vert;if(cell.alignment?.wrapText)v.tb=2;
   if(!f&&typeof value==='string'&&/[\r\n]/.test(value)){
    const text=value.replace(/\r\n?/g,'\n'), run={v:text};
    for(const font of ['bl','it','fs','fc'])if(v[font]!=null)run[font]=v[font];
    v.ct.t='inlineStr';v.ct.s=[run];v.v=text;
    if(!config.customHeight[r-1]){
     const fit=text.split('\n').length*Math.ceil((v.fs||11)*4/3+4)+2;
     config.rowlen[r-1]=Math.max(fit,config.rowlen[r-1]??defaults.defaultRowHeight??19);
    }
   }
   data.set(ref,{r:r-1,c:c-1,v});
  };
  ws.eachRow((row,r)=>row.eachCell((cell,c)=>visit(cell,r,c)));
  for(const {r,c} of cells)visit(ws.getCell(r+1,c+1),r+1,c+1);
  for(const m of Object.values(config.merge))for(let r=m.r;r<m.r+m.rs;r++)for(let c=m.c;c<m.c+m.cs;c++){
   const ref=address(r,c);let cell=data.get(ref);
   if(!cell){cell={r,c,v:{}};data.set(ref,cell);}
   cell.v.mc=r===m.r&&c===m.c?{...m}:{r:m.r,c:m.c};
  }
  const celldata=[...data.values()];
  config.borderInfo=[...borders.values()];
  return {id:String(ws.id),name:ws.name,order:index,status:index===0?1:0,luckysheet_select_save:[{row:[0,0],column:[0,0],row_focus:0}],row:rowLimit,column:columnLimit,...defaults,celldata,calcChain:celldata.filter(c=>c.v.f).map(c=>({r:c.r,c:c.c,id:String(ws.id)})),config,nozeliMergeBlocked:mergeBlocked,nozeliLayoutReadOnly:layoutReadOnly,nozeliContentReadOnly:contentReadOnly,nozeliChartDataHidden:original.nozeliChartDataHidden,charts:original.charts};
 });
 const dataSheets=new Map(result.map(sheet=>[sheet.name,sheet]));
 const allowedRange=ref=>{
  const range=chartRangeAddress(ref), sheet=dataSheets.get(range?.sheet);
  return sheet&&!sheet.nozeliChartDataHidden&&range.r+range.rs<=sheet.row&&range.c+range.cs<=sheet.column;
 };
 for(const sheet of result)for(const chart of sheet.charts)for(const [index,series] of chart.series.entries()){
  const ref=chart._nameRefs[index];
  if(ref&&!series.name){
   const name=resolveChartRange(ref,result)?.[0];
   if(name!==undefined&&name!==null)series.name=String(name);
  }
  if(!chart.readOnly&&[series.categories,series.values].some(source=>source?.ref&&!allowedRange(source.ref))){
   chart.readOnly=true;chart.error='图表含外部、隐藏或暂不支持的数据范围';
  }
 }
 return result;
}
const matrix=sheet=>{const out=new Map();if(sheet.data)sheet.data.forEach((row,r)=>row?.forEach((v,c)=>{if(v)out.set(address(r,c),v);}));else for(const {r,c,v} of sheet.celldata||[])out.set(address(r,c),v);return out;};
export const cellValue = cell => cell?.ct?.t === 'inlineStr'
 ? (cell.ct.s || []).map(run => run.v ?? '').join('').replace(/\r\n?/g,'\n')
 : cell?.v ?? null;
const content=v=>{
 if(v?.f)return {f:v.f.replace(/^=/,'')};
 let value=cellValue(v);
 if(v?.ct?.t==='n'&&typeof value==='string'&&value.trim()&&Number.isFinite(Number(value)))value=Number(value);
 return {v:value};
};
function drawingElement(parent,name,attrs={}){
 const node=parent.ownerDocument.createElementNS(DRAW,'a:'+name);
 for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
 return parent.appendChild(node);
}
function chartTitleText(parent,text,order){
 const title=child(parent,'title');
 if(!text){title?.remove();return;}
 const existing=title?.getElementsByTagNameNS(DRAW,'t')[0];
 if(existing){existing.textContent=text;return;}
 const rich=add(add(ordered(parent,order,'title'),'tx'),'rich');
 drawingElement(rich,'bodyPr');drawingElement(rich,'lstStyle');
 drawingElement(drawingElement(drawingElement(rich,'p'),'r'),'t').textContent=text;
}
function setPlotFill(plot,color){
 const old=child(plot,'spPr');
 if(!color){old?.remove();return;}
 if(!/^#[\da-f]{6}$/i.test(color))throw Error('图表颜色无效');
 const style=old||add(plot,'spPr');
 style.replaceChildren();
 drawingElement(drawingElement(style,'solidFill'),'srgbClr',{val:color.slice(1).toUpperCase()});
}
const seriesOrder=['idx','order','tx','spPr','invertIfNegative','cat','val','smooth'];
const axisOrder=['axId','scaling','delete','axPos','majorGridlines','minorGridlines','title','numFmt','majorTickMark','minorTickMark','tickLblPos','spPr','txPr','crossAx','crosses','crossesAt','crossBetween','auto','lblAlgn','lblOffset','noMultiLvlLbl','extLst'];
const chartElementOrder=['barDir','grouping','varyColors','ser','dLbls','gapWidth','overlap','marker','smooth','firstSliceAng','axId','extLst'];
const chartVal=(parent,name,val)=>add(parent,name,{val});
const cachePoint=(cache,index,value,before=null)=>{add(add(cache,'pt',{idx:index},before),'v').textContent=String(value);};
const numericPoint=value=>(typeof value==='number'||typeof value==='string'&&value.trim())&&Number.isFinite(Number(value));
const blankPoint=value=>value==null||value==='';
const validPoint=(value,numeric)=>!blankPoint(value)&&(numeric?numericPoint(value):['string','number','boolean'].includes(typeof value));
function replaceSeriesSource(ser,tag,source,sheets){
 const old=child(ser,tag);
 if(!source){old?.remove();return;}
 const points=source.ref?resolveChartRange(source.ref,sheets):source.values;
 if(!points?.length||points.length>10000)throw Error('图表数据范围无效');
 const numeric=tag==='val'||points.every(value=>blankPoint(value)||typeof value==='number'&&numericPoint(value));
 const kind=numeric?'num':'str';
 const parent=old||ordered(ser,seriesOrder,tag);
 const format=child(chartCacheNode(child(parent,'numRef'))||child(parent,'numLit'),'formatCode')?.textContent;
 parent.replaceChildren();
 const data=add(parent,kind+(source.ref?'Ref':'Lit'));
 if(source.ref)add(data,'f').textContent=source.ref;
 const cache=source.ref?add(data,kind+'Cache'):data;
 if(numeric)add(cache,'formatCode').textContent=format||'General';
 chartVal(cache,'ptCount',points.length);
 for(const [index,value] of points.entries())if(validPoint(value,numeric))cachePoint(cache,index,numeric?Number(value):value);
}
const sameSeriesSource=(a,b)=>a&&b?(a.ref||b.ref)?a.ref===b.ref:same(a.values,b.values):!a&&!b;
function writeSeries(element,previousNodes,before,after,sheets){
 const exact=(a,b)=>a.name===b.name&&sameSeriesSource(a.categories,b.categories)&&sameSeriesSource(a.values,b.values);
 const unused=new Set(before.keys());
 const matching=after.map((series,index)=>{
  const oldIndex=unused.has(index)&&exact(before[index],series)?index:[...unused].find(i=>exact(before[i],series));
  unused.delete(oldIndex);return oldIndex;
 });
 let nextIndex=previousNodes.reduce((max,node)=>Math.max(max,Number(child(node,'idx')?.getAttribute('val')||0)+1),0);
 const orderChanged=before.length!==after.length||matching.some((oldIndex,index)=>oldIndex!==undefined&&oldIndex!==index);
 const insertBefore=children(element).find(node=>chartElementOrder.indexOf(node.localName)>chartElementOrder.indexOf('ser'))||null;
 for(const [index,next] of after.entries()){
  const oldIndex=matching[index]??(unused.has(index)?index:unused.values().next().value);
  unused.delete(oldIndex);
  const previous=before[oldIndex], old=previousNodes[oldIndex];
  const ser=old||add(element,'ser',{},insertBefore);
  if(old){if(orderChanged||old.parentNode!==element)element.insertBefore(old,insertBefore);}
  else {chartVal(ser,'idx',nextIndex++);chartVal(ser,'order',index);}
  if(orderChanged)child(ser,'order')?.setAttribute('val',index);
  if(element.localName!=='barChart')child(ser,'invertIfNegative')?.remove();
  if(element.localName!=='lineChart')child(ser,'smooth')?.remove();
  if(previous?.name!==next.name){
   const tx=child(ser,'tx');
   if(next.name){const name=tx||ordered(ser,seriesOrder,'tx');name.replaceChildren();add(name,'v').textContent=next.name;}
   else tx?.remove();
  }
  if(!sameSeriesSource(previous?.categories,next.categories))replaceSeriesSource(ser,'cat',next.categories,sheets);
  if(!sameSeriesSource(previous?.values,next.values))replaceSeriesSource(ser,'val',next.values,sheets);
 }
 for(const oldIndex of unused)previousNodes[oldIndex].remove();
}
function chartAxis(plot,tag,id,crossId,pos){
 const axis=add(plot,tag,{},child(plot,'spPr')||null);
 chartVal(axis,'axId',id);
 chartVal(add(axis,'scaling'),'orientation','minMax');
 chartVal(axis,'axPos',pos);
 if(tag==='valAx')add(axis,'majorGridlines');
 chartVal(axis,'tickLblPos','nextTo');
 chartVal(axis,'crossAx',crossId);
 chartVal(axis,'crosses','autoZero');
 if(tag==='valAx')chartVal(axis,'crossBetween','between');
 return axis;
}
const chartProps=chart=>({type:chart.type,title:chart.title||'',fill:chart.style?.fill||'',legend:!!chart.legend,labels:!!chart.labels,categoryTitle:chart.axisTitles?.category||'',valueTitle:chart.axisTitles?.value||'',
 series:chart.series.map(ser=>({name:ser.name||'',categories:ser.categories?.ref?{ref:ser.categories.ref}:ser.categories||null,values:ser.values?.ref?{ref:ser.values.ref}:ser.values||null}))});
function writeChartModel(doc,previous,next,sheets){
 const prior=previous&&chartProps(previous), props=chartProps(next);
 if(!Object.hasOwn(chartKinds,props.type)||!next.series.length||next.series.some(ser=>!ser.values)||(props.type==='pie'&&next.series.length!==1))throw Error('图表类型或数据结构无效');
 const space=doc.documentElement;
 const chart=child(space,'chart')||add(space,'chart');
 const plot=child(chart,'plotArea')||ordered(chart,chartRootOrder,'plotArea');
 const old=chartType(plot).element;
 const previousNodes=children(old,'ser');
 let element=old;
 const typeChanged=prior?.type!==props.type;
 if(typeChanged){
  element=add(plot,chartKinds[props.type],{},old||null);
  old?.remove();
  const isBar=props.type==='bar'||props.type==='column';
  if(isBar){chartVal(element,'barDir',props.type==='bar'?'bar':'col');chartVal(element,'grouping','clustered');}
  else if(props.type==='pie')chartVal(element,'varyColors',1);
  else chartVal(element,'grouping','standard');
  const axes=chartAxes(plot);
  if(props.type==='pie'){axes.category?.remove();axes.value?.remove();}
  else {
   const sideways=props.type==='bar', categoryPos=sideways?'l':'b', valuePos=sideways?'b':'l';
   const category=axes.category||chartAxis(plot,'catAx',10,100,categoryPos);
   const value=axes.value||chartAxis(plot,'valAx',100,10,valuePos);
   child(category,'axPos').setAttribute('val',categoryPos);
   child(value,'axPos').setAttribute('val',valuePos);
   if(isBar)chartVal(element,'gapWidth',child(old,'gapWidth')?.getAttribute('val')??150);
   for(const axis of [category,value])chartVal(element,'axId',child(axis,'axId').getAttribute('val'));
  }
 }
 writeSeries(element,previousNodes,previous?.series||[],next.series,sheets);
 if(typeChanged||prior.labels!==props.labels){
  child(element,'dLbls')?.remove();
  if(props.labels){
   const labels=ordered(element,chartElementOrder,'dLbls');
   for(const name of labelFlags)chartVal(labels,name,name==='showVal'?1:0);
  }
 }
 if(prior?.legend!==props.legend){
  if(props.legend)chartVal(ordered(chart,chartRootOrder,'legend'),'legendPos','r');
  else child(chart,'legend')?.remove();
 }
 if(prior?.title!==props.title){
  chartTitleText(chart,props.title,chartRootOrder);
  const auto=child(chart,'autoTitleDeleted');
  if(!props.title)(auto||ordered(chart,chartRootOrder,'autoTitleDeleted')).setAttribute('val','1');
  else auto?.remove();
 }
 const axes=chartAxes(plot);
 if(axes.category&&prior?.categoryTitle!==props.categoryTitle)chartTitleText(axes.category,props.categoryTitle,axisOrder);
 if(axes.value&&prior?.valueTitle!==props.valueTitle)chartTitleText(axes.value,props.valueTitle,axisOrder);
 if(prior?.fill!==props.fill)setPlotFill(plot,props.fill);
 if(!previous){chartVal(chart,'plotVisOnly',1);chartVal(chart,'dispBlanksAs','gap');}
}
function chartRangeAddress(ref){
 const match=/^(?:'((?:[^']|'')+)'|([^'!\[\]]+))!(\$?[A-Z]{1,3}\$?[1-9]\d*)(?::(\$?[A-Z]{1,3}\$?[1-9]\d*))?$/i.exec(ref||'');
 if(!match)return null;
 const range=rectangle(`${match[3]}:${match[4]||match[3]}`.toUpperCase());
 if(range.rs<1||range.cs<1||(range.rs>1&&range.cs>1)||!(range.rs*range.cs<=10000))return null;
 return {sheet:match[1]?.replaceAll("''", "'")??match[2],...range};
}
function cachedPointEdits(ref,cellEdits){
 const range=chartRangeAddress(ref), edits=cellEdits.get(range?.sheet);
 if(!edits?.length)return null;
 return {count:range.rs*range.cs,points:edits.filter(({r,c})=>inside(range,r,c)).map(({r,c,value})=>[(r-range.r)*range.cs+c-range.c,value.v])};
}
function refreshChartCaches(doc,cellEdits){
 const plot=child(child(doc.documentElement,'chart'),'plotArea');
 let changed=false;
 for(const ser of children(chartType(plot).element,'ser'))for(const tag of ['tx','cat','val']){
  const parent=child(ser,tag), ref=child(parent,'numRef')||child(parent,'strRef');
  let cache=chartCacheNode(ref);
  // Cache-free inputs and formula result caches are left for the workbook reader to populate.
  if(!cache)continue;
  const formula=child(ref,'f'), edits=cachedPointEdits(formula?.textContent,cellEdits);
  if(!edits?.points.length)continue;
  let numeric=ref.localName==='numRef';
  const count=child(cache,'ptCount'), points=children(cache,'pt');
  if(count&&Number(count.getAttribute('val'))!==edits.count)continue;
  const format=child(cache,'formatCode')?.textContent;
  if(numeric&&tag==='cat'&&(!format||format==='General')&&edits.points.some(([,value])=>validPoint(value,false)&&!numericPoint(value))){
   const stringRef=add(parent,'strRef',{},ref);
   stringRef.append(formula);
   cache=add(stringRef,'strCache');
   if(count)cache.append(count);
   for(const point of points)cache.append(point);
   ref.remove();numeric=false;changed=true;
  }
  for(const [index,raw] of edits.points){
   const old=points.find(node=>Number(node.getAttribute('idx'))===index), existing=child(old,'v');
   if(validPoint(raw,numeric)){
    const value=numeric?Number(raw):raw;
    if(existing?.textContent===String(value))continue;
    if(old)(existing||add(old,'v')).textContent=String(value);
    else cachePoint(cache,index,value,children(cache,'pt').find(node=>Number(node.getAttribute('idx'))>index)||null);
   }else if(old&&(tag!=='cat'||blankPoint(raw)))old.remove();
   else continue;
   if(!child(cache,'ptCount'))add(cache,'ptCount',{val:edits.count},child(cache,'pt')||null);
   changed=true;
  }
 }
 return changed;
}
const relationshipDoc=()=>xml(`<Relationships xmlns="${PACKAGE_REL}"/>`);
function allocatePart(zip,types,stem){
 const overrides=new Set(children(types.documentElement,'Override').map(el=>el.getAttribute('PartName')));
 let i=1,name;
 do{name=`${stem}${i++}.xml`;}while(zip.file(name)||zip.file(relsPart(name))||overrides.has('/'+name));
 return name;
}
function addPartType(types,name,type){
 const subtype=type==='chart'?'drawingml.chart':'drawing';
 add(types.documentElement,'Override',{PartName:'/'+name,ContentType:`application/vnd.openxmlformats-officedocument.${subtype}+xml`});
}
function addPartRelationship(doc,type,name){
 let i=1;while(relationById(doc,`rId${i}`))i++;
 return add(doc.documentElement,'Relationship',{Id:`rId${i}`,Type:REL+'/'+type,Target:'/'+name}).getAttribute('Id');
}
function freshAnchor(drawing,position,before=null){
 const {x,y,width,height}=position||{};
 if(![x,y,width,height].every(v=>Number.isFinite(v)&&v>=0&&v<1000000)||width<1||height<1)throw Error('图表位置或尺寸无效');
 const anchor=add(drawing,'absoluteAnchor',{},before);
 add(anchor,'pos',{x:Math.round(x*emu),y:Math.round(y*emu)});
 add(anchor,'ext',{cx:Math.round(width*emu),cy:Math.round(height*emu)});
 return anchor;
}
function addChartFrame(drawing,position,rid,title){
 const ids=new Set(elements(drawing,'cNvPr').map(node=>Number(node.getAttribute('id'))));
 let id=1;while(ids.has(id))id++;
 const anchor=freshAnchor(drawing,position);
 const frame=add(anchor,'graphicFrame',{macro:''});
 const nv=add(frame,'nvGraphicFramePr');
 add(nv,'cNvPr',{id,name:title||`Chart ${id}`});add(nv,'cNvGraphicFramePr');
 const transform=add(frame,'xfrm');
 drawingElement(transform,'off',{x:0,y:0});drawingElement(transform,'ext',{cx:0,cy:0});
 const data=drawingElement(drawingElement(frame,'graphic'),'graphicData',{uri:CHART});
 const link=data.appendChild(data.ownerDocument.createElementNS(CHART,'c:chart'));
 link.setAttributeNS(REL,'r:id',rid);
 add(anchor,'clientData');
}
function usesRelationship(drawing,rid){
 for(const node of elements(drawing,'*'))for(const attr of node.attributes)if(attr.namespaceURI===REL&&attr.value===rid)return true;
 return false;
}
const partKey=name=>name?.replace(/%([\da-f]{2})/gi,(escape,code)=>{
 const char=String.fromCharCode(parseInt(code,16));return /[a-z\d._~-]/i.test(char)?char:escape;
}).toLowerCase();
async function incomingParts(zip){
 const counts=new Map();
 for(const part of Object.keys(zip.files)){
  const match=/^(.*\/)?_rels\/(.*)\.rels$/.exec(part);
  if(!match)continue;
  const base=(match[1]||'')+match[2], doc=await readPart(zip,part);
  for(const rel of children(doc.documentElement,'Relationship')){
   if(rel.getAttribute('TargetMode')==='External')continue;
   const name=partKey(normalizePart(base,rel.getAttribute('Target')?.split('#')[0]));
   if(name)counts.set(name,(counts.get(name)||0)+1);
  }
 }
 return counts;
}
async function patchCharts(zip,before,after,sheets,cellEdits,getTypes){
 let changed=false;
 let counts;
 const incoming=name=>counts.get(partKey(name))||0;
 const countChange=(name,delta)=>counts.set(partKey(name),incoming(name)+delta);
 for(const [index,sheet] of before.entries()){
  const previous=sheet.charts||[], next=after[index].charts||[], nextById=new Map(next.map(chart=>[chart.id,chart]));
  const previousIds=new Set(previous.map(chart=>chart.id));
  const added=next.filter(chart=>!previousIds.has(chart.id));
  if(nextById.size!==next.length)throw Error('图表身份重复');
  const updates=[];
  for(const old of previous){
   const chart=nextById.get(old.id);
   const modelChanged=chart&&!same(chartProps(old),chartProps(chart));
   const moved=chart&&!same(old.anchor,chart.anchor);
   if(!chart||modelChanged||moved){if(old.readOnly)throw Error(old.error||'图表只读');}
   else if(old.readOnly||!old._hasCaches||!cellEdits.size)continue;
   let doc=null;
   if(chart&&(modelChanged||old._hasCaches&&cellEdits.size)){
    const original=await readPart(zip,old._part);
    const cacheChanged=cellEdits.size&&refreshChartCaches(original,cellEdits);
    if(modelChanged)writeChartModel(original,old,chart,after);
    if(modelChanged||cacheChanged)doc=original;
   }
   if(!chart||moved||doc)updates.push({old,chart,moved,doc});
  }
  if(!added.length&&!updates.length)continue;
  changed=true;
  const filename=sheets.get(sheet.name), sheetDoc=await readPart(zip,filename), root=sheetDoc.documentElement;
  if(child(root,'sheetProtection')||hasHiddenChartData(root))throw Error('工作表受保护或含隐藏行列，无法编辑图表');
  const drawingLink=await sheetDrawing(zip,filename,root);
  if(!drawingLink&&root.getElementsByTagNameNS(NS,'drawing').length)throw Error('工作表的绘图关系暂不支持编辑');
  const drawingName=drawingLink?.name;
  const drawingDoc=drawingName?await readPart(zip,drawingName):xml(`<wsDr xmlns="${SHEET_DRAW}"/>`);
  const drawing=drawingDoc.documentElement;
  if(drawing.namespaceURI!==SHEET_DRAW||drawing.localName!=='wsDr')throw Error('工作表的绘图格式暂不支持编辑');
  const anchors=Array.from(drawing.children);
  const drawingRelPath=drawingName&&relsPart(drawingName);
  const drawingRels=drawingRelPath&&zip.file(drawingRelPath)?await readPart(zip,drawingRelPath):relationshipDoc();
  let types, targetDrawing=drawingName, drawingDirty=false, drawingRelsDirty=false, sheetRelsDirty=false, sheetDirty=false;
  const sheetRelPath=relsPart(filename);
  const sheetRels=drawingLink?.rels||(zip.file(sheetRelPath)?await readPart(zip,sheetRelPath):relationshipDoc());
  const discarded=new Set();
  const addType=async(name,type)=>{types??=await getTypes();addPartType(types,name,type);};
  counts??=await incomingParts(zip);
  const discardRelationship=(rel,base)=>{
   const target=internalTarget(rel,base);
   if(target){countChange(target,-1);discarded.add(target);}
   rel.remove();
  };
  const removePart=async name=>{
   if(!zip.file(name)&&!types)return;
   types??=await getTypes();
   children(types.documentElement,'Override').find(el=>el.getAttribute('PartName')==='/'+name)?.remove();
   zip.remove(name);
  };
  const writeRels=async (name,doc)=>{
   if(!zip.file(name)){
    types??=await getTypes();
    const root=types.documentElement;
    if(!children(root,'Default').some(el=>el.getAttribute('Extension')?.toLowerCase()==='rels')){
     add(root,'Default',{Extension:'rels',ContentType:'application/vnd.openxmlformats-package.relationships+xml'},child(root,'Override')||null);
    }
   }
   writePart(zip,name,doc);
  };
  // Fork drawings and chart parts with multiple owners before writing changes.
  const sharedDrawing=incoming(drawingName)>1;
  if(!drawingName||sharedDrawing){
   types??=await getTypes();
   const stem=sharedDrawing?drawingName.replace(/[^/]+$/,'drawing-nozeli'):'xl/drawings/drawing';
   targetDrawing=allocatePart(zip,types,stem);
   await addType(targetDrawing,'drawing');
   if(sharedDrawing){
    countChange(drawingName,-1);
    drawingLink.rel.setAttribute('Target','/'+targetDrawing);
    for(const childRel of children(drawingRels.documentElement,'Relationship')){
     const target=internalTarget(childRel,drawingName);if(target)countChange(target,1);
    }
    drawingRelsDirty=true;
   }else{
    const rid=addPartRelationship(sheetRels,'drawing',targetDrawing);
    ordered(root,worksheetOrder,'drawing').setAttributeNS(REL,'r:id',rid);
    sheetDirty=true;
   }
   countChange(targetDrawing,1);sheetRelsDirty=true;drawingDirty=true;
  }
  const writeNewChart=async doc=>{
   types??=await getTypes();
   const name=allocatePart(zip,types,'xl/charts/chart');
   await addType(name,'chart');writePart(zip,name,doc);
   const rid=addPartRelationship(drawingRels,'chart',name);
   countChange(name,1);drawingRelsDirty=true;
   return rid;
  };
  const unusedIds=new Set();
  for(const {old,chart,moved,doc} of updates){
   const anchor=anchors[old._index];
   const link=anchor?.getElementsByTagNameNS(CHART,'chart')[0], rid=link?.getAttributeNS(REL,'id');
   if(!rid)throw Error('原图表关系无效');
   if(!chart){anchor.remove();drawingDirty=true;unusedIds.add(rid);continue;}
   if(doc){
    const sharedId=Array.from(drawing.children).some(other=>other!==anchor&&usesRelationship(other,rid));
    if(sharedId||incoming(old._part)>1){
     link.setAttributeNS(REL,'r:id',await writeNewChart(doc));drawingDirty=true;unusedIds.add(rid);
    }else writePart(zip,old._part,doc);
   }
   if(moved){
    const replacement=freshAnchor(drawing,chart.anchor,anchor);
    for(const node of Array.from(anchor.children))if(!['from','to','pos','ext'].includes(node.localName))replacement.append(node);
    anchor.remove();drawingDirty=true;
   }
  }
  for(const rid of unusedIds)if(!usesRelationship(drawing,rid)){
   discardRelationship(relationById(drawingRels,rid),targetDrawing);drawingRelsDirty=true;
  }
  for(const chart of added){
   const doc=xml(`<chartSpace xmlns="${CHART}"/>`);
   writeChartModel(doc,null,chart,after);
   addChartFrame(drawing,chart.anchor,await writeNewChart(doc),chart.title);drawingDirty=true;
  }
  if(!drawing.children.length&&!drawingRels.documentElement.children.length){
   const link=child(root,'drawing');
   discardRelationship(relationById(sheetRels,link.getAttributeNS(REL,'id')),filename);
   link.remove();sheetDirty=true;sheetRelsDirty=true;
   await removePart(relsPart(targetDrawing));
  }else{
   if(drawingDirty)writePart(zip,targetDrawing,drawingDoc);
   if(drawingRelsDirty)await writeRels(relsPart(targetDrawing),drawingRels);
  }
  for(const name of discarded)if(!incoming(name))await removePart(name);
  if(sheetDirty)writePart(zip,filename,sheetDoc);
  if(sheetRelsDirty){
   if(sheetRels.documentElement.children.length)await writeRels(sheetRelPath,sheetRels);
   else await removePart(sheetRelPath);
  }
 }
 return changed;
}
const merges=sheet=>Object.values(sheet.config?.merge||{});
const supportedConfig=new Set(['merge','rowlen','columnlen','customHeight','customWidth','borderInfo']);
const unsupported=()=>Error('当前不支持保存此格式或布局变更，请撤销该操作后再保存。');
const same=(a,b)=>{
 if(a===b)return true;
 if(a==null&&b&&typeof b==='object')return !Object.keys(b).length;
 if(b==null&&a&&typeof a==='object')return !Object.keys(a).length;
 if(!a||!b||typeof a!=='object'||typeof b!=='object')return false;
 const keys=Object.keys(a);return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&same(a[k],b[k]));
};
function checkSheetLayout(a,b){
 const previous=a.config||{}, next=b.config||{};
 for(const key of new Set([...Object.keys(previous),...Object.keys(next)]))if(!supportedConfig.has(key)&&!same(previous[key],next[key]))throw unsupported();
 for(const key of ['frozen','hide','defaultColWidth','defaultRowHeight','showGridLines','dataVerification'])if(!same(a[key],b[key]))throw unsupported();
}
const unsupportedCellStyle=['ff','un','cl','tr','rt','ps'];
function checkCellStyle(a,b){
 const normalize=value=>value===0||value==='0'?null:value??null;
 for(const key of unsupportedCellStyle)if(!same(normalize(a?.[key]),normalize(b?.[key])))throw unsupported();
 if((Number(a?.tb)===1)!==(Number(b?.tb)===1))throw unsupported();
}
const hasContent=cell=>!!cell?.f||cellValue(cell)!==null;
const validRange=(sheet,{r,c,rs,cs})=>[r,c,rs,cs].every(Number.isInteger)&&r>=0&&c>=0&&rs>0&&cs>0&&rs*cs>1&&r+rs<=sheet.row&&c+cs<=sheet.column;
const mergeError=()=>Error('仅可合并未合并的区域，并且只有左上角可含内容；请选择不含表格、链接、备注或特殊公式的区域。');
const covered=(m,r,c)=>inside(m,r,c)&&(r!==m.r||c!==m.c);
function sourceHasCoveredData(source,m){
 const cells=source.nozeliMergeBlocked?.cells;
 if(!cells)return false;
 for(let r=m.r;r<m.r+m.rs;r++)if(cells[r]?.some(c=>covered(m,r,c)))return true;
 return false;
}
const sourceAllowsMerge=(source,m)=>{
 const blocked=source.nozeliMergeBlocked;
 return !blocked?.all&&!blocked?.ranges.some(range=>overlaps(range,m))&&!sourceHasCoveredData(source,m);
};
const unmergeError=()=>Error('合并区域含有原文件中隐藏的单元格内容，当前不支持取消合并。');
export function canMergeRange(source,current,{row:[r,lastRow],column:[c,lastCol]}){
 const m={r,c,rs:lastRow-r+1,cs:lastCol-c+1};
 if(!validRange(current,m)||merges(source).some(range=>overlaps(range,m))||merges(current).some(range=>overlaps(range,m))||!sourceAllowsMerge(source,m))return false;
 if(current.data){
  for(let rr=r;rr<=lastRow;rr++)for(let cc=c;cc<=lastCol;cc++)if(covered(m,rr,cc)&&hasContent(current.data[rr]?.[cc]))return false;
 }else if(current.celldata?.some(cell=>covered(m,cell.r,cell.c)&&hasContent(cell.v)))return false;
 return true;
}
export function canUnmergeRange(source,current,{row:[r,lastRow],column:[c,lastCol]}){
 const m=current.config?.merge?.[`${r}_${c}`];
 return !!m&&!source.nozeliLayoutReadOnly&&(lastRow===r&&lastCol===c||lastRow===r+m.rs-1&&lastCol===c+m.cs-1)&&!sourceHasCoveredData(source,m);
}
const richRunDefaults={bl:0,it:0,fs:10,ff:0,fc:'#000000',cl:0,un:0};
function checkInlineText(cell){
 for(const run of cell.ct.s||[]){
  if(typeof run.v!=='string')throw unsupported();
  for(const key of Object.keys(run)){
   if(key==='v')continue;
   if(Object.hasOwn(richRunDefaults,key)){
    const previous=cell[key]??richRunDefaults[key];
    if(key==='fc'?normalizedColor(run[key])===normalizedColor(previous):Number(run[key])===Number(previous))continue;
   }
   throw Error('当前不支持富文本单元格编辑，请使用纯文本粘贴。');
  }
 }
}
const styleKeys=['bl','it','fs','fc','bg','numberFormat','ht','vt','tb'];
function normalizedColor(value){
 const hex=/^#([\da-f]{3}|[\da-f]{6})$/i.exec(value)?.[1];
 if(hex)return '#'+(hex.length===3?[...hex].map(d=>d+d).join(''):hex).toUpperCase();
 const rgb=/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*1(?:\.0+)?\s*)?\)$/i.exec(value);
 if(rgb&&rgb.slice(1).every(c=>Number(c)<=255))return '#'+rgb.slice(1).map(c=>Number(c).toString(16).padStart(2,'0')).join('').toUpperCase();
 return value;
}
function styleValue(cell,key){
 const value=key==='numberFormat'?cell?.ct?.fa:cell?.[key];
 if(key==='bl'||key==='it')return flag(value);
 if(key==='tb')return Number(value)===2;
 if(key==='numberFormat')return !value||/^general$/i.test(value)?'General':value;
 if(value==null||value==='')return null;
 if(key==='fc'||key==='bg')return normalizedColor(value);
 return Number(value);
}
function styleChanges(before,after){
 let result;
 for(const key of styleKeys){
  // Inline text may replace ct during ordinary content input without changing its format.
  if(key==='numberFormat'&&!after?.ct?.fa)continue;
  const value=styleValue(after,key);
  if(value!==styleValue(before,key))(result??={})[key]=value;
 }
 return result;
}
const borderModes=new Set(['all','outside','inside','horizontal','vertical','top','bottom','left','right','none']);
function borderChanges(start,end){
 const previous=start.config?.borderInfo||[], next=end.config?.borderInfo||[], result=new Map();
 if(previous.length>next.length||previous.some((entry,i)=>!same(entry,next[i])))throw unsupported();
 if(previous.length===next.length)return result;
 const merged=merges(end);
 for(let i=previous.length;i<next.length;i++){
  const entry=next[i], mode=entry.borderType?.replace(/^border-/,'');
  if(entry.rangeType!=='range'||!borderModes.has(mode)||!Array.isArray(entry.range))throw unsupported();
  const style=Number(entry.style), color=normalizedColor(entry.color);
  if(mode!=='none'&&(!Number.isInteger(style)||!borderStyles[style]||style<1||!/^#[\dA-F]{6}$/.test(color)))throw unsupported();
  const edge=mode==='none'?null:{color,style:borderStyles[style]};
  for(const {row:[r0,r1],column:[c0,c1]} of entry.range){
   const area={r:r0,c:c0,rs:r1-r0+1,cs:c1-c0+1};
   if(![r0,r1,c0,c1].every(Number.isInteger)||r0<0||c0<0||r1<r0||c1<c0||r1>=end.row||c1>=end.column||area.rs*area.cs>10000||merged.some(m=>overlaps(m,area)))throw unsupported();
   for(let r=r0;r<=r1;r++)for(let c=c0;c<=c1;c++){
    const ref=address(r,c);
    const sides=result.get(ref)||{};
    for(const [key,name] of Object.entries(borderSides)){
     const outer=key==='l'?c===c0:key==='r'?c===c1:key==='t'?r===r0:r===r1;
     if(mode==='all'||mode==='none'||outer&&(mode==='outside'||mode===name)||!outer&&(mode==='inside'||mode===(key==='t'||key==='b'?'horizontal':'vertical')))sides[key]=edge;
    }
    if(Object.keys(sides).length)result.set(ref,sides);
   }
  }
 }
 return result;
}
function* cellKeys(a,b,styles){
 yield* a.keys();
 for(const key of b.keys())if(!a.has(key))yield key;
 for(const key of styles.keys())if(!a.has(key)&&!b.has(key))yield key;
}
const styleOrder=['numFmts','fonts','fills','borders','cellStyleXfs','cellXfs','cellStyles','dxfs','tableStyles','colors','extLst'];
function ordered(parent,order,name,attrs){
 const index=order.indexOf(name);
 return add(parent,name,attrs,children(parent).find(el=>order.indexOf(el.localName)>index)||null);
}
function styleEditor(doc){
 const root=doc.documentElement, lists=new Map();
 const sig=node=>serialize(node);
 function list(group,tag){
  if(lists.has(group))return lists.get(group);
  const container=child(root,group)||ordered(root,styleOrder,group);
  const nodes=children(container,tag), signatures=new Map(nodes.map((node,i)=>[sig(node),i]));
  const entry={nodes,append(node){
   // Use the same namespace context for both existing and candidate records.
   const signature=sig(node);
   if(signatures.has(signature))return signatures.get(signature);
   const id=nodes.length;
   container.append(node);nodes.push(node);signatures.set(signature,id);container.setAttribute('count',nodes.length);
   return id;
  }};
  lists.set(group,entry);return entry;
 }
 const xfs=list('cellXfs','xf'), numFmts=child(root,'numFmts');
 const numberFormats=new Map();let nextFormat=164;
 for(const item of children(numFmts,'numFmt')){
  const id=Number(item.getAttribute('numFmtId'));numberFormats.set(item.getAttribute('formatCode'),id);nextFormat=Math.max(nextFormat,id+1);
 }
 for(const xf of xfs.nodes)nextFormat=Math.max(nextFormat,Number(xf.getAttribute('numFmtId'))+1);
 function formatId(code){
  if(code==='General')return 0;
  if(typeof code!=='string'||!code.trim()||code.length>255)throw Error('无效的数字格式');
  if(numberFormats.has(code))return numberFormats.get(code);
  const id=nextFormat++, container=child(root,'numFmts')||ordered(root,styleOrder,'numFmts');
  add(container,'numFmt',{numFmtId:id,formatCode:code});container.setAttribute('count',children(container,'numFmt').length);
  numberFormats.set(code,id);return id;
 }
 const create=name=>doc.createElementNS(root.namespaceURI,name), cache=new Map();
 const color=value=>{if(!/^#[\dA-F]{6}$/.test(value))throw Error('无效的单元格颜色');return 'FF'+value.slice(1);};
 return (base,change)=>{
  const key=base+JSON.stringify(change);if(cache.has(key))return cache.get(key);
  const xf=xfs.nodes[base]?.cloneNode(true)||xfs.nodes[0]?.cloneNode(true)||create('xf');
  if(['bl','it','fs','fc'].some(prop=>prop in change)){
   const fonts=list('fonts','font');
   const font=fonts.nodes[Number(xf.getAttribute('fontId'))]?.cloneNode(true)||create('font');
   for(const [prop,name] of [['bl','b'],['it','i'],['fs','sz'],['fc','color']])if(prop in change){
    const value=change[prop];for(const item of children(font,name))item.remove();
    if(prop==='fs'&&value!==null&&(!Number.isFinite(value)||value<1||value>409))throw Error('无效的字号');
    if(value)add(font,name,prop==='fs'?{val:value}:prop==='fc'?{rgb:color(value)}:{});
   }
   xf.setAttribute('fontId',fonts.append(font));xf.setAttribute('applyFont','1');
  }
  if('bg' in change){
   const fills=list('fills','fill');let id=0;
   if(change.bg){
    const fill=create('fill'), pattern=add(fill,'patternFill',{patternType:'solid'});
    add(pattern,'fgColor',{rgb:color(change.bg)});add(pattern,'bgColor',{indexed:64});id=fills.append(fill);
   }
   xf.setAttribute('fillId',id);xf.setAttribute('applyFill','1');
  }
  if('numberFormat' in change){xf.setAttribute('numFmtId',formatId(change.numberFormat));xf.setAttribute('applyNumberFormat','1');}
  if(change.border){
   const borders=list('borders','border');
   const border=borders.nodes[Number(xf.getAttribute('borderId'))]?.cloneNode(true)||create('border');
   for(const [key,edge] of Object.entries(change.border)){
    const name=borderSides[key];
    let side=child(border,name);
    if(!side&&!edge)continue;
    side??=ordered(border,['start','end','left','right','top','bottom','diagonal','vertical','horizontal'],name);
    for(const item of children(side,'color'))item.remove();
    if(edge){side.setAttribute('style',edge.style);add(side,'color',{rgb:color(edge.color)});}
    else side.removeAttribute('style');
   }
   xf.setAttribute('borderId',borders.append(border));xf.setAttribute('applyBorder','1');
  }
  if('ht' in change||'vt' in change||'tb' in change){
   const alignment=child(xf,'alignment')||ordered(xf,['alignment','protection','extLst'],'alignment');
   for(const [key,name,values] of [['ht','horizontal',hAlign],['vt','vertical',vAlign]])if(key in change){
    if(change[key]===null)alignment.removeAttribute(name);
    else if(values[change[key]])alignment.setAttribute(name,values[change[key]]==='middle'?'center':values[change[key]]);
    else throw Error('无效的对齐方式');
   }
   if('tb' in change)alignment.setAttribute('wrapText',change.tb?'1':'0');
   xf.setAttribute('applyAlignment','1');
  }
  const id=xfs.append(xf);cache.set(key,id);return id;
 };
}
const initialStyles=`<styleSheet xmlns="${NS}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
function registerStyles(zip,rels,types){
 let name='styles.xml';for(let suffix=1;zip.file('xl/'+name);suffix++)name=`styles-nozeli-${suffix}.xml`;
 const root=rels.documentElement, ids=new Set(children(root,'Relationship').map(rel=>rel.getAttribute('Id')));
 let id=1;while(ids.has('rId'+id))id++;
 add(root,'Relationship',{Id:'rId'+id,Type:REL+'/styles',Target:name});
 add(types.documentElement,'Override',{PartName:'/xl/'+name,ContentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml'});
 return 'xl/'+name;
}
function dimensionChanges(before,after,lengthName,flagName,limit,max){
 const a=before.config||{},b=after.config||{}, changes=[];
 for(const key of new Set([...Object.keys(a[flagName]||{}),...Object.keys(b[flagName]||{})])){
  const previous=flag(a[flagName]?.[key])?Number(a[lengthName]?.[key]):null;
  const next=flag(b[flagName]?.[key])?Number(b[lengthName]?.[key]):null;
  if(Object.is(previous,next))continue;
  const index=Number(key);
  if(!Number.isInteger(index)||index<0||index>=limit||next!==null&&(!Number.isFinite(next)||next<=0||next>max))throw Error('行高或列宽超出支持范围');
  changes.push([index,next]);
 }
 return changes.sort((a,b)=>a[0]-b[0]);
}
function columnChanges(sheet,sheetData,changes){
 let cols=child(sheet,'cols');
 for(const [index,px] of changes){
  if(!cols){if(px===null)continue;cols=add(sheet,'cols',{},sheetData);}
  const n=index+1, columns=children(cols,'col');
  const containing=columns.find(col=>Number(col.getAttribute('min'))<=n&&Number(col.getAttribute('max'))>=n);
  if(!containing&&px===null)continue;
  let column;
  if(containing){
   const min=Number(containing.getAttribute('min')), max=Number(containing.getAttribute('max'));
   column=containing;
   if(min!==n||max!==n){
    column=containing.cloneNode(true);cols.insertBefore(column,containing);
    if(min<n){const left=containing.cloneNode(true);left.setAttribute('max',n-1);cols.insertBefore(left,column);}
    if(max>n)containing.setAttribute('min',n+1);else containing.remove();
    column.setAttribute('min',n);column.setAttribute('max',n);
   }
  }else column=add(cols,'col',{min:n,max:n},columns.find(col=>Number(col.getAttribute('min'))>n)||null);
  column.removeAttribute('bestFit');
  if(px!==null){column.setAttribute('width',Math.round(px*256/7)/256);column.setAttribute('customWidth','1');}
  else {column.removeAttribute('width');column.removeAttribute('customWidth');if(column.attributes.length===2&&!column.children.length)column.remove();}
 }
 if(cols&&!cols.children.length)cols.remove();
}
const worksheetOrder=['sheetPr','dimension','sheetViews','sheetFormatPr','cols','sheetData','sheetCalcPr','sheetProtection','protectedRanges','scenarios','autoFilter','sortState','dataConsolidate','customSheetViews','mergeCells','phoneticPr','conditionalFormatting','dataValidations','hyperlinks','printOptions','pageMargins','pageSetup','headerFooter','rowBreaks','colBreaks','customProperties','cellWatches','ignoredErrors','smartTags','drawing','legacyDrawing','legacyDrawingHF','picture','oleObjects','controls','webPublishItems','tableParts','extLst'];
function mergeChanges(sheet,removed,added){
 let container=child(sheet,'mergeCells');
 if(removed.size)for(const item of children(container,'mergeCell'))if(removed.has(rangeRef(rectangle(item.getAttribute('ref')))))item.remove();
 if(added.length){
  container??=ordered(sheet,worksheetOrder,'mergeCells');
  for(const m of added)add(container,'mergeCell',{ref:rangeRef(m)});
 }
 if(container){
  const count=children(container,'mergeCell').length;
  if(count)container.setAttribute('count',count);else if(!container.children.length)container.remove();
 }
}
function writeContent(cell,value){
 for(const node of children(cell))if(['f','v','is'].includes(node.localName))node.remove();
 cell.removeAttribute('t');
 const before=cell.firstElementChild;
 if(value.f!==undefined)add(cell,'f',{},before).textContent=value.f;
 else if(value.v!==null){
  if(typeof value.v==='number'){
   if(!Number.isFinite(value.v))throw Error('无效数字');add(cell,'v',{},before).textContent=value.v;
  }else if(typeof value.v==='boolean'){
   cell.setAttribute('t','b');add(cell,'v',{},before).textContent=value.v?1:0;
  }else{
   cell.setAttribute('t','inlineStr');const text=add(add(cell,'is',{},before),'t');text.textContent=value.v;
   text.setAttributeNS('http://www.w3.org/XML/1998/namespace','xml:space','preserve');
  }
 }
}
export async function patchPackage(bytes,before,after,initial=before){
 if(after.length!==before.length||initial.length!==before.length||after.some((s,i)=>s.id!==before[i].id||s.name!==before[i].name||s.row!==initial[i].row||s.column!==initial[i].column))throw Error('当前保存不支持工作表或行列结构变更');
 const z=await unzip(bytes), {book,rels,sheets}=await packageParts(z);
 let changed=false, contentChanged=false, formulaChanged=false, styles, stylesPath, editStyle, types, relationsChanged=false;
 const chartCellEdits=new Map();
 for(let i=0;i<before.length;i++){
  const source=before[i], start=initial[i], end=after[i], a=matrix(start), b=matrix(end);
  checkSheetLayout(start,end);
  const past=new Map(merges(start).map(m=>[rangeRef(m),m])), next=merges(end);
  const removed=new Map(past), added=[];
  for(const m of next){
   const ref=rangeRef(m);removed.delete(ref);
   if(!past.has(ref)){
    if(!validRange(end,m)||merges(source).some(other=>overlaps(m,other))||next.some(other=>other!==m&&overlaps(m,other))||!sourceAllowsMerge(source,m))throw mergeError();
    added.push(m);
   }
  }
  for(const m of removed.values())if(sourceHasCoveredData(source,m))throw unmergeError();
  const rowsToChange=dimensionChanges(start,end,'rowlen','customHeight',end.row,409*4/3);
  const colsToChange=dimensionChanges(start,end,'columnlen','customWidth',end.column,255*7);
  const borders=borderChanges(start,end);
  const edits=[];
  for(const ref of cellKeys(a,b,borders)){
   const old=a.get(ref), cell=b.get(ref), previous=content(old), value=content(cell);
   const contentEdit=previous.f!==value.f||previous.v!==value.v;
   checkCellStyle(old,cell);
   if(!same(old?.mc,cell?.mc)){
    const {r,c}=position(ref), previousMerge=old?.mc&&start.config?.merge?.[mergeKey(old.mc)], currentMerge=cell?.mc&&end.config?.merge?.[mergeKey(cell.mc)];
    if(cell?.mc?(!currentMerge||!inside(currentMerge,r,c)):(!previousMerge||!removed.has(rangeRef(previousMerge))))throw unsupported();
   }
   if(contentEdit&&cell?.mc&&!('rs' in cell.mc))throw mergeError();
   if(cell?.ct?.t==='inlineStr'&&(contentEdit||!same(old?.ct?.s,cell.ct.s)))checkInlineText(cell);
   let change=styleChanges(old,cell);
   if(change?.fs===10&&contentEdit&&cell?.ct?.t==='inlineStr'&&old?.fs==null){delete change.fs;if(!Object.keys(change).length)change=undefined;}
   if(contentEdit&&typeof value.v==='string'&&value.v.includes('\n')&&cell?.tb==null&&!(typeof previous.v==='string'&&previous.v.includes('\n')))(change??={}).tb=true;
   if(borders.has(ref))(change??={}).border=borders.get(ref);
   if(contentEdit||change){edits.push({ref,...position(ref),contentEdit,value,change});if(contentEdit&&(previous.f!==undefined||value.f!==undefined))formulaChanged=true;}
  }
  const literalEdits=edits.filter(edit=>edit.contentEdit&&edit.value.f===undefined);
  if(literalEdits.length&&!end.nozeliChartDataHidden)chartCellEdits.set(end.name,literalEdits);
  if(!edits.length&&!rowsToChange.length&&!colsToChange.length&&!removed.size&&!added.length)continue;
  const filename=sheets.get(source.name);
  if(!filename)throw Error('不支持的工作表类型');
  const doc=await readPart(z,filename), sheet=doc.documentElement, sheetData=child(sheet,'sheetData');
  if(child(sheet,'sheetProtection'))throw Error('此工作表已受保护，当前不支持修改。');
  const rows=new Map(), cells=new Map();let hasSpecialFormula=false;
  for(const row of children(sheetData,'row')){
   rows.set(Number(row.getAttribute('r'))-1,row);
   for(const cell of children(row,'c')){
    const ref=cell.getAttribute('r');cells.set(ref,cell);
    if(specialFormula(child(cell,'f')))hasSpecialFormula=true;
    if((added.length||removed.size)&&sourceCellHasData(cell)){
     const {r,c}=position(ref);if(added.some(m=>covered(m,r,c)))throw mergeError();
     for(const m of removed.values())if(covered(m,r,c))throw unmergeError();
    }
   }
  }
  if(hasSpecialFormula&&edits.some(edit=>edit.contentEdit))throw Error('此工作表含共享、数组或数据表公式，当前不支持修改其内容。');
  // Validate the complete previous/current grids, not just cells Fortune marked as merged.
  if(added.length)for(const grid of [a,b])for(const [ref,cell] of grid)if(hasContent(cell)){
   const {r,c}=position(ref);if(added.some(m=>covered(m,r,c)))throw mergeError();
  }
  const rowAt=r=>{
   if(!rows.has(r))rows.set(r,add(sheetData,'row',{r:r+1},children(sheetData,'row').find(row=>Number(row.getAttribute('r'))>r+1)||null));
   return rows.get(r);
  };
  let bounds=child(sheet,'dimension');bounds=bounds?rectangle(bounds.getAttribute('ref')):null;
  function extend(r,c){
   if(!bounds||inside(bounds,r,c))return;
   const top=Math.min(bounds.r,r), left=Math.min(bounds.c,c);
   bounds={r:top,c:left,rs:Math.max(bounds.r+bounds.rs,r+1)-top,cs:Math.max(bounds.c+bounds.cs,c+1)-left};
   child(sheet,'dimension').setAttribute('ref',rangeRef(bounds));
  }
  for(const [r,px] of rowsToChange){
   const row=px===null?rows.get(r):rowAt(r);if(!row)continue;
   if(px===null){row.removeAttribute('ht');row.removeAttribute('customHeight');}
   else {row.setAttribute('ht',px*0.75);row.setAttribute('customHeight','1');}
  }
  if(colsToChange.length)columnChanges(sheet,sheetData,colsToChange);
  const columns=children(child(sheet,'cols'),'col');
  for(const {ref,r,c,contentEdit,value,change} of edits){
   let cell=cells.get(ref);
   if(!cell&&!change&&value.v===null)continue;
   const row=rowAt(r);
   if(!cell){
    const following=children(row,'c').find(el=>position(el.getAttribute('r')).c>c)||children(row).find(el=>el.localName!=='c')||null;
    cell=add(row,'c',{r:ref},following);extend(r,c);
   }
   if(contentEdit){writeContent(cell,value);contentChanged=true;}
   if(change){
    if(!editStyle){
     const rel=relationship(rels,'styles');
     if(rel){stylesPath=partName(rel);styles=await readPart(z,stylesPath);}
     else {types??=await readPart(z,CONTENT_TYPES);stylesPath=registerStyles(z,rels,types);relationsChanged=true;styles=xml(initialStyles);}
     editStyle=styleEditor(styles);
    }
    const column=columns.find(col=>Number(col.getAttribute('min'))<=c+1&&Number(col.getAttribute('max'))>=c+1);
    const base=Number(cell.getAttribute('s')??(flag(row.getAttribute('customFormat'))?row.getAttribute('s'):null)??column?.getAttribute('style')??0);
    cell.setAttribute('s',editStyle(base,change));
   }
  }
  if(removed.size||added.length){
   mergeChanges(sheet,removed,added);
   for(const m of added){extend(m.r,m.c);extend(m.r+m.rs-1,m.c+m.cs-1);}
  }
  writePart(z,filename,doc);changed=true;
 }
 changed=await patchCharts(z,before,after,sheets,chartCellEdits,async()=>types??=await readPart(z,CONTENT_TYPES))||changed;
 if(!changed)return bytes;
 if(styles)writePart(z,stylesPath,styles);
 // Leave untouched cached values visible; ask Office to recompute dependencies after content edits.
 if(contentChanged){
  if(formulaChanged){
   const chain=relationship(rels,'calcChain');
   if(chain){
    const name=partName(chain);z.remove(name);chain.remove();relationsChanged=true;
    types??=await readPart(z,CONTENT_TYPES);
    for(const item of children(types.documentElement,'Override'))if(item.getAttribute('PartName')==='/'+name)item.remove();
   }
  }
  const root=book.documentElement;
  const calc=child(root,'calcPr')||ordered(root,['calcPr','oleSize','customWorkbookViews','pivotCaches','smartTagPr','smartTagTypes','webPublishing','fileRecoveryPr','webPublishObjects','extLst'],'calcPr');
  calc.setAttribute('fullCalcOnLoad','1');calc.setAttribute('forceFullCalc','1');writePart(z,WORKBOOK,book);
 }
 if(relationsChanged)writePart(z,WORKBOOK_RELS,rels);
 if(types)writePart(z,CONTENT_TYPES,types);
 return z.generateAsync({type:'uint8array',compression:'DEFLATE'});
}
