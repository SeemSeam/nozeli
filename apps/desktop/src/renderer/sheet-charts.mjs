const chartTypes={column:'柱形图',bar:'条形图',line:'折线图',area:'面积图',pie:'饼图'};
const palette=['#326aa9','#bc582d','#30856d','#855eb1','#a98232'];
const rangePattern=/^(?:'((?:[^']|'')+)'|([^!]+))!\$?([A-Z]{1,3})\$?([1-9]\d*)(?::\$?([A-Z]{1,3})\$?([1-9]\d*))?$/i;
const number=value=>(typeof value==='number'||typeof value==='string'&&value.trim())&&Number.isFinite(Number(value))?Number(value):null;
const columnIndex=letters=>[...letters.toUpperCase()].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1;
const sheetRef=name=>`'${name.replaceAll("'","''")}'`;

function cellRef(row,column){
  let letters='';
  for(let n=column+1;n;n=Math.floor((n-1)/26))letters=String.fromCharCode(65+(n-1)%26)+letters;
  return `$${letters}$${row+1}`;
}
function cellReader(sheet){
  if(sheet.data)return (row,column)=>sheet.data[row]?.[column];
  const sparse=new Map((sheet.celldata||[]).map(item=>[`${item.r}:${item.c}`,item.v]));
  return (row,column)=>sparse.get(`${row}:${column}`);
}
export function resolveChartRange(ref,sheets){
  const match=rangePattern.exec(ref||'');
  if(!match)return null;
  const sheet=sheets.find(item=>item.name===(match[1]?.replaceAll("''", "'")||match[2]));
  if(!sheet||sheet.nozeliChartDataHidden)return null;
  const c=columnIndex(match[3]),r=Number(match[4])-1,lastC=columnIndex(match[5]||match[3]),lastR=Number(match[6]||match[4])-1;
  if(lastC<c||lastR<r||lastC>=sheet.column||lastR>=sheet.row||(lastC!==c&&lastR!==r)||lastC-c+lastR-r>=10000)return null;
  const cell=cellReader(sheet),result=[];
  for(let row=r;row<=lastR;row++)for(let column=c;column<=lastC;column++)result.push(cell(row,column)?.v??null);
  return result;
}
function seriesValues(source,sheets){return source?(resolveChartRange(source.ref,sheets)??source.values):[];}
function selectionSeries(sheet,{row:[top,bottom],column:[left,right]}){
  const cell=cellReader(sheet),value=(r,c)=>cell(r,c)?.v??null;
  const ref=(r,c,r2,c2)=>`${sheetRef(sheet.name)}!${cellRef(r,c)}${r===r2&&c===c2?'':`:${cellRef(r2,c2)}`}`;
  const numeric=values=>values.some(v=>number(v)!==null)&&values.every(v=>v==null||typeof v==='string'&&!v.trim()||number(v)!==null);
  const text=v=>typeof v==='string'&&v.trim()&&number(v)===null;
  const column=(from,c)=>Array.from({length:bottom-from+1},(_,i)=>value(from+i,c));
  if(top===bottom){
    const name=text(value(top,left))?value(top,left):'';
    const start=left+(name?1:0),values=Array.from({length:right-start+1},(_,i)=>value(top,start+i));
    return numeric(values)?[{name:name||'系列 1',categories:null,values:{ref:ref(top,start,top,right),values}}]:[];
  }
  let header=false;
  for(let c=left;c<=right&&!header;c++)header=Boolean(text(value(top,c))&&numeric(column(top+1,c)));
  const start=top+Number(header);
  const firstColumn=column(start,left);
  const firstLabel=String(value(top,left)??'').trim();
  const categoryColumn=left<right&&(!numeric(firstColumn)||header&&/^(?:名称|类别|日期|时间|年(?:份|度)?|月(?:份)?|季度|项目|编号|name|id|category|date|time|year|month|quarter)$/i.test(firstLabel));
  const categories=categoryColumn&&firstColumn.some(v=>v!=null&&v!=='')?{ref:ref(start,left,bottom,left),values:firstColumn}:null;
  const series=[];
  for(let c=left+Number(categoryColumn);c<=right;c++){
    const values=c===left?firstColumn:column(start,c);
    if(!numeric(values))continue;
    const name=header?String(value(top,c)??'').trim():'';
    series.push({name:name||`系列 ${series.length+1}`,categories,values:{ref:ref(start,c,bottom,c),values}});
  }
  return series;
}

function coordinate(sheet,axis,index){
  const row=axis==='row',config=sheet.config?.[row?'rowlen':'columnlen']||{};
  const size=sheet[row?'defaultRowHeight':'defaultColWidth']??(row?19:73);
  let result=index*size;
  for(const [key,length] of Object.entries(config))if(Number(key)<index)result+=length-size;
  return result;
}
function rect(chart,sheet){
  const {from,to,x,y,width,height}=chart.anchor;
  const left=x??(from?coordinate(sheet,'col',from.col)+from.offsetX/9525:0);
  const top=y??(from?coordinate(sheet,'row',from.row)+from.offsetY/9525:0);
  return {x:left,y:top,width:Math.max(1,width??(to?coordinate(sheet,'col',to.col)+to.offsetX/9525-left:320)),height:Math.max(1,height??(to?coordinate(sheet,'row',to.row)+to.offsetY/9525-top:200))};
}
function viewport(parent){
  const grid=parent.querySelector('#luckysheet-cell-flow_0');
  if(!grid)return null;
  return {bounds:grid.getBoundingClientRect(),x:parent.querySelector('.luckysheet-scrollbar-x')?.scrollLeft||0,y:parent.querySelector('.luckysheet-scrollbar-y')?.scrollTop||0};
}
function initialAnchor(sheet,range,view){
  const zoom=sheet.zoomRatio||1,left=(view?.x||0)/zoom,top=(view?.y||0)/zoom;
  const visibleWidth=(view?.bounds.width||450)/zoom,visibleHeight=(view?.bounds.height||270)/zoom;
  const width=Math.min(410,Math.max(160,visibleWidth-16)),height=Math.min(240,Math.max(120,visibleHeight-16));
  const right=left+visibleWidth-width-8,bottom=top+visibleHeight-height-8;
  const beside=coordinate(sheet,'col',range.column[1]+1)+10,before=coordinate(sheet,'col',range.column[0])-width-10;
  const x=Math.max(left+8,Math.min(beside<=right?beside:before>=left+8?before:right,right));
  const y=Math.max(top+8,Math.min(coordinate(sheet,'row',range.row[0]),bottom));
  return {x,y,width,height};
}

const formatNumber=new Intl.NumberFormat(undefined,{notation:'compact',maximumFractionDigits:2});
function plot(canvas,chart,sheets){
  const context=canvas.getContext('2d'),{width,height}=canvas;
  const paper=chart.style.fill||'#ffffff';
  const rgb=Number.parseInt(paper.slice(1),16);
  const ink=.299*(rgb>>16)+.587*(rgb>>8&255)+.114*(rgb&255)<128?'#f2f5f9':'#243142';
  context.fillStyle=paper;context.fillRect(0,0,width,height);
  context.font='11px system-ui';context.textAlign='left';context.textBaseline='middle';
  const pie=chart.type==='pie',series=pie?chart.series.slice(0,1):chart.series;
  const all=series.map(s=>seriesValues(s.values,sheets).map(number));
  const categories=seriesValues(series[0]?.categories,sheets);
  let low=0,high=0,count=0,hasNumbers=false;
  for(const values of all){
    count=Math.max(count,values.length);
    for(const value of values)if(value!==null){hasNumbers=true;low=Math.min(low,value);high=Math.max(high,value);}
  }
  if(!hasNumbers||pie&&low===0&&high===0){context.fillStyle=ink;context.fillText('没有可显示的数值',20,24);return;}
  const legendCount=pie?count:series.length,legendColumns=3,legendRows=chart.legend?Math.min(2,Math.ceil(legendCount/legendColumns)):0;
  const legendHeight=legendRows*17;
  if(legendRows){
    const limit=Math.min(legendCount,legendRows*legendColumns),slot=(width-20)/legendColumns;
    for(let i=0;i<limit;i++){
      const x=10+i%legendColumns*slot,y=height-legendHeight+Math.floor(i/legendColumns)*17+8;
      if(i===limit-1&&limit<legendCount){context.fillStyle=ink;context.fillText(`+${legendCount-limit+1} 项`,x,y);break;}
      context.fillStyle=palette[i%palette.length];context.fillRect(x,y-4,9,9);
      context.fillStyle=ink;
      context.fillText(String((pie?categories[i]:series[i].name)||`系列 ${i+1}`),x+14,y,slot-18);
    }
  }
  const magnitude=Math.max(Math.abs(low),Math.abs(high))||1;
  if(pie){
    const values=all[0],total=values.reduce((sum,value)=>sum+Math.abs(value??0)/magnitude,0);
    const x=width/2,y=(height-legendHeight)/2,radius=Math.min(width,height-legendHeight)*.43;
    let angle=-Math.PI/2;
    for(const [i,value] of values.entries()){
      const fraction=Math.abs(value??0)/magnitude/total;
      if(!fraction)continue;
      const end=angle+fraction*Math.PI*2;
      context.fillStyle=palette[i%palette.length];context.beginPath();context.moveTo(x,y);context.arc(x,y,radius,angle,end);context.closePath();context.fill();
      if(chart.labels&&fraction>=.025){
        const middle=(angle+end)/2;context.fillStyle='#fff';context.textAlign='center';
        context.fillText(formatNumber.format(value),x+radius*.7*Math.cos(middle),y+radius*.7*Math.sin(middle));
      }
      angle=end;
    }
    return;
  }
  const horizontal=chart.type==='bar',axis=chart.axisTitles;
  const xTitle=horizontal?axis?.value:axis?.category,yTitle=horizontal?axis?.category:axis?.value;
  const left=(horizontal?76:48)+(yTitle?17:0),right=width-20,top=16,bottom=height-24-legendHeight-(xTitle?17:0);
  const w=right-left,h=bottom-top,step=(horizontal?h:w)/count,band=step*.8/all.length;
  const min=low/magnitude,max=high/magnitude,span=max-min||1;
  const scaled=value=>(value/magnitude-min)/span;
  const origin=horizontal?left+w*scaled(0):bottom-h*scaled(0);
  context.strokeStyle=ink;context.beginPath();
  if(horizontal){context.moveTo(origin,top);context.lineTo(origin,bottom);}else{context.moveTo(left,origin);context.lineTo(right,origin);}context.stroke();
  context.fillStyle=ink;
  if(horizontal){context.textAlign='center';context.fillText(formatNumber.format(low),left,bottom+9,42);context.fillText(formatNumber.format(high),right,bottom+9,42);}
  else{context.textAlign='right';context.fillText(formatNumber.format(high),left-4,top,40);if(high!==low)context.fillText(formatNumber.format(low),left-4,bottom,40);}
  context.textAlign=horizontal?'right':'center';
  const labelCount=Math.min(count,categories.length),interval=Math.max(1,Math.ceil(count/(horizontal?9:8)));
  for(let i=0;i<labelCount;i+=interval){
    const pos=step*(i+.5),label=String(categories[i]??'');
    if(horizontal)context.fillText(label,left-4,top+pos,70);else context.fillText(label,left+pos,bottom+9,step*interval-3);
  }
  context.textAlign='center';
  if(xTitle)context.fillText(xTitle,left+w/2,bottom+25,w);
  if(yTitle){context.save();context.translate(9,top+h/2);context.rotate(-Math.PI/2);context.fillText(yTitle,0,0,h);context.restore();}
  const dataLabel=(value,x,y)=>{
    if(!chart.labels)return;
    context.save();context.fillStyle=ink;context.textAlign='center';
    context.fillText(formatNumber.format(value),Math.min(width-18,Math.max(18,x)),Math.min(height-8,Math.max(8,y)),46);
    context.restore();
  };
  all.forEach((values,j)=>{
    context.fillStyle=context.strokeStyle=palette[j%palette.length];
    if(chart.type==='line'||chart.type==='area'){
      let start=-1;
      for(let i=0;i<=values.length;i++){
        const value=values[i];
        if(value==null){
          if(start<0)continue;
          if(chart.type==='area'){
            context.lineTo(left+step*(i-.5),origin);context.lineTo(left+step*(start+.5),origin);context.closePath();
            context.globalAlpha=.35;context.fill();context.globalAlpha=1;
          }else context.stroke();
          for(let k=start;k<i;k++){
            const x=left+step*(k+.5),y=bottom-h*scaled(values[k]);
            context.beginPath();context.arc(x,y,2.5,0,Math.PI*2);context.fill();dataLabel(values[k],x,y-9);
          }
          start=-1;continue;
        }
        const x=left+step*(i+.5),y=bottom-h*scaled(value);
        if(start<0){start=i;context.beginPath();context.moveTo(x,y);}else context.lineTo(x,y);
      }
    }else values.forEach((value,i)=>{
      if(value===null)return;
      const offset=step*(i+.1)+j*band;
      if(horizontal){
        const x=left+w*scaled(value),y=top+offset;
        context.fillRect(Math.min(x,origin),y,Math.abs(x-origin),band);dataLabel(value,x+(value<0?-12:12),y+band/2);
      }else{
        const x=left+offset,y=bottom-h*scaled(value);
        context.fillRect(x,Math.min(y,origin),band,Math.abs(y-origin));dataLabel(value,x+band/2,y+(value<0?9:-9));
      }
    });
  });
}

function actionButton(label,action,handler){
  const node=document.createElement('button');node.type='button';node.textContent=label;node.dataset.chartAction=action;
  if(handler)node.addEventListener('click',handler);
  return node;
}
function field(label,node){const row=document.createElement('label');row.append(label,node);return row;}
function input(key,value,type='text'){
  const node=document.createElement('input');node.type=type;node.dataset.chartField=key;
  if(type==='checkbox')node.checked=Boolean(value);else node.value=value??'';
  return node;
}
function preview(){
  const canvas=document.createElement('canvas');canvas.width=480;canvas.height=240;canvas.dataset.chartPreview='';
  canvas.setAttribute('role','img');canvas.setAttribute('aria-label','图表预览');return canvas;
}

export function mountSheetCharts(parent,{getSheet,getSheets,canEdit,onChange}){
  const overlay=document.createElement('div');overlay.id='nozeli-chart-overlay';parent.after(overlay);
  const bySheet=new Map();
  let drag=null,scheduled=false,dialog=null,dialogSheet,restoreFocus=false;
  function stateFor(sheet){
    let state=bySheet.get(sheet.id);
    if(!state){state={charts:sheet.charts||[],history:[],future:[],selected:null};bySheet.set(sheet.id,state);}
    return state;
  }
  function editable(sheet){return Boolean(sheet&&canEdit(sheet)&&!sheet.nozeliContentReadOnly&&!sheet.nozeliChartDataHidden);}
  function active(sheet){return getSheet()?.id===sheet.id&&editable(sheet);}
  const emit=()=>{refresh();onChange();};
  function setChart(state,index,old,next){
    const charts=state.charts.slice();
    charts.splice(index,old?1:0,...(next?[next]:[]));
    state.charts=charts;state.selected=next?.id??null;
  }
  function apply(sheet,old,next){
    if(!active(sheet))return false;
    const state=stateFor(sheet),index=old?state.charts.indexOf(old):state.charts.length;
    if(index<0)return false;
    state.history.push({index,old,next});if(state.history.length>100)state.history.shift();state.future.length=0;
    setChart(state,index,old,next);emit();return true;
  }
  function navigate(undo){
    const sheet=getSheet();if(!editable(sheet))return false;
    const state=stateFor(sheet),{history,future}=state,entry=(undo?history:future).pop();
    if(!entry)return false;
    (undo?future:history).push(entry);
    setChart(state,entry.index,undo?entry.next:entry.old,undo?entry.old:entry.next);emit();return true;
  }
  function historyButtons(state){
    const undo=actionButton('撤销','undo',()=>navigate(true)),redo=actionButton('重做','redo',()=>navigate(false));
    undo.disabled=!state.history.length;redo.disabled=!state.future.length;
    undo.setAttribute('aria-label','撤销图表操作');redo.setAttribute('aria-label','重做图表操作');
    return [undo,redo];
  }
  function historyKeys(event){
    if(!(event.ctrlKey||event.metaKey)||event.key.toLowerCase()!=='z')return;
    event.preventDefault();event.stopPropagation();navigate(!event.shiftKey);
  }
  function edit(sheet,chart,selectionCurrent){
    const creating=Boolean(selectionCurrent);
    if(dialog||!active(sheet))return false;
    const editor=document.createElement('dialog');dialog=editor;dialogSheet=sheet.id;
    editor.id='sheet-format-dialog';editor.className='nozeli-chart-dialog';editor.setAttribute('aria-label',creating?'创建图表':'编辑图表');
    const form=document.createElement('form');form.className='nozeli-chart-form';
    const fields=document.createElement('section');fields.className='nozeli-chart-fields';
    const heading=document.createElement('h2');heading.textContent=editor.getAttribute('aria-label');
    const title=input('title',chart.title);title.maxLength=250;
    const color=input('fill',chart.style.fill||'#ffffff','color');
    const type=document.createElement('select');type.dataset.chartField='type';
    for(const [value,label] of Object.entries(chartTypes))type.add(new Option(label,value));type.value=chart.type;
    const dimensions=rect(chart,sheet),width=input('width',Math.round(dimensions.width),'number'),height=input('height',Math.round(dimensions.height),'number');
    for(const node of [width,height]){node.min='1';node.max='999999';node.step='any';node.required=true;}
    const legend=input('legend',chart.legend,'checkbox'),labels=input('labels',chart.labels,'checkbox');
    const categoryAxis=input('category-axis',chart.axisTitles?.category),valueAxis=input('value-axis',chart.axisTitles?.value);
    function section(name,kind){
      const group=document.createElement('fieldset'),legend=document.createElement('legend');
      group.className=`nozeli-chart-${kind}`;legend.textContent=name;group.append(legend);return group;
    }
    const appearance=section('外观','appearance'),elements=section('元素','elements'),data=section('数据','data');
    appearance.append(field('图表类型',type),field('标题',title),field('绘图区填充',color),field('宽度（像素）',width),field('高度（像素）',height));
    for(const [label,node] of [['显示图例',legend],['显示数据标签',labels]]){
      const row=field(label,node);row.className='nozeli-chart-toggle';elements.append(row);
    }
    const axes=section('坐标轴标题','axes');
    axes.append(field('类别轴',categoryAxis),field('数值轴',valueAxis));elements.append(axes);
    const rows=document.createElement('div');rows.className='nozeli-chart-series';
    const hints=document.createElement('p');hints.id='nozeli-chart-range-hint';hints.textContent='输入单行或单列范围，例如 B2:B8 或 数据表!B2:B8。类别范围可留空。';
    const error=document.createElement('p');error.setAttribute('role','alert');
    const add=actionButton('添加系列','add-series',()=>{const row=addSeries({name:`系列 ${seriesRows.length+1}`,categories:null,values:null});updatePreview();row.name.focus();});
    data.append(hints,rows,add);fields.append(appearance,data,elements);
    const figure=document.createElement('figure');figure.className='nozeli-chart-preview';
    const caption=document.createElement('figcaption'),canvas=preview();figure.append(caption,canvas);
    const controls=document.createElement('footer');controls.className='nozeli-chart-dialog-actions';
    const applyButton=actionButton(creating?'创建':'应用','apply',applyDraft);
    controls.append(error,actionButton('取消','cancel',()=>editor.close()),applyButton);
    form.append(fields,figure,controls);editor.append(heading,form);
    const seriesRows=[];
    function addSeries(original){
      const group=document.createElement('fieldset');group.className='nozeli-chart-series-row';
      const heading=document.createElement('legend');
      const name=input('series-name',original.name),category=input('category-range',original.categories?.ref),value=input('value-range',original.values?.ref);
      value.maxLength=255;
      for(const [node,source] of [[category,original.categories],[value,original.values]]){
        node.setAttribute('aria-describedby',hints.id);
        if(source&&!source.ref)node.placeholder='保留原有数据';
      }
      const row={group,heading,name,category,value,original,keepLiteralCategories:Boolean(original.categories&&!original.categories.ref)};
      row.clear=actionButton('清除类别','clear-category',()=>{
        category.value='';category.placeholder='';row.keepLiteralCategories=false;updatePreview();category.focus();
      });
      row.remove=actionButton('移除系列','remove-series',()=>{
        const index=seriesRows.indexOf(row);seriesRows.splice(index,1);group.remove();updatePreview();
        (seriesRows[Math.min(index,seriesRows.length-1)]?.name??add).focus();
      });
      group.append(heading,field('名称',name),field('类别范围',category),field('数值范围',value),row.clear,row.remove);
      rows.append(group);seriesRows.push(row);return row;
    }
    for(const item of chart.series)addSeries(item);
    if(!seriesRows.length)addSeries({name:'系列 1',categories:null,values:null});
    function sourceFrom(node,original,sheets,optional){
      const typed=node.value.trim();
      if(!typed)return original&&!original.ref?original:optional?null:undefined;
      if(typed===original?.ref)return original;
      const ref=/^\$?[a-z]{1,3}\$?[1-9]\d*(?::\$?[a-z]{1,3}\$?[1-9]\d*)?$/i.test(typed)?`${sheetRef(sheet.name)}!${typed}`:typed;
      const values=resolveChartRange(ref,sheets);
      return values?{ref,values}:undefined;
    }
    function draft(sheets){
      let invalid;
      const series=seriesRows.map(({original,name,category,value,keepLiteralCategories})=>{
        const categories=sourceFrom(category,original.categories?.ref||keepLiteralCategories?original.categories:null,sheets,true);
        const values=sourceFrom(value,original.values,sheets,false);
        invalid??=categories===undefined?category:values===undefined?value:undefined;
        return name.value===original.name&&categories===original.categories&&values===original.values?original:{name:name.value,categories:categories??null,values:values??null};
      });
      const pie=type.value==='pie';
      const axisTitles=!pie&&(categoryAxis.value||valueAxis.value)?{category:categoryAxis.value,value:valueAxis.value}:undefined;
      const resized=width.valueAsNumber!==Math.round(dimensions.width)||height.valueAsNumber!==Math.round(dimensions.height);
      const next={...chart,type:type.value,title:title.value,legend:legend.checked,labels:labels.checked,series,
        style:color.value.toUpperCase()===(chart.style.fill||'#ffffff').toUpperCase()?chart.style:{...chart.style,fill:color.value},
        anchor:resized?{...dimensions,width:width.valueAsNumber,height:height.valueAsNumber}:chart.anchor};
      if(axisTitles)next.axisTitles=axisTitles;else delete next.axisTitles;
      return {next,invalid,pie};
    }
    function updatePreview(){
      const sheets=getSheets(),{next,pie}=draft(sheets);
      axes.hidden=pie;axes.disabled=pie;add.disabled=pie&&seriesRows.length>=1;
      seriesRows.forEach((row,index)=>{
        row.heading.textContent=`系列 ${index+1}`;row.remove.disabled=seriesRows.length<=1;
        row.clear.disabled=!row.category.value.trim()&&!row.keepLiteralCategories;
        row.clear.setAttribute('aria-label',`清除系列 ${index+1} 的类别`);
        row.remove.setAttribute('aria-label',`移除系列 ${index+1}`);
      });
      error.textContent=pie&&seriesRows.length>1?'饼图只支持一个数据系列，请移除其余系列。':'';
      caption.textContent=next.title||'图表预览';
      canvas.setAttribute('aria-label',`${chartTypes[next.type]}预览，${pie?1:next.series.length} 个系列`);
      plot(canvas,next,sheets);
    }
    form.addEventListener('input',updatePreview);
    function applyDraft(){
      if(!active(sheet)){editor.close();return;}
      if(creating&&!selectionCurrent()){error.textContent='表格或选区已变化，请取消后重新选择。';return;}
      if(!form.reportValidity())return;
      const {next,invalid,pie}=draft(getSheets());
      if(pie&&seriesRows.length!==1){error.textContent='饼图只支持一个数据系列，请移除其余系列。';seriesRows.at(-1)?.remove.focus();return;}
      if(invalid){error.textContent='请输入工作簿内有效的单行或单列范围，例如 数据表!B2:B8。';invalid.focus();return;}
      const changed=creating||next.title!==chart.title||next.type!==chart.type||next.anchor!==chart.anchor||next.style!==chart.style||
        next.legend!==Boolean(chart.legend)||next.labels!==Boolean(chart.labels)||
        (next.axisTitles?.category||'')!==(chart.axisTitles?.category||'')||(next.axisTitles?.value||'')!==(chart.axisTitles?.value||'')||
        next.series.length!==chart.series.length||next.series.some((item,index)=>item!==chart.series[index]);
      if(changed&&apply(sheet,creating?null:chart,next))restoreFocus=true;
      editor.close();
    }
    // The sheet's sandbox intentionally does not grant allow-forms.
    form.addEventListener('keydown',event=>{
      if(event.key!=='Enter'||event.isComposing||event.keyCode===229||!event.target.matches('input[type=text],input[type=number]'))return;
      event.preventDefault();applyDraft();
    });
    editor.addEventListener('keydown',event=>event.stopPropagation());
    const opener=document.activeElement;
    editor.addEventListener('close',()=>{
      if(dialog===editor){dialog=null;dialogSheet=null;}editor.remove();
      // A resize can replace the selected chart while its modal is open.
      if(!creating&&!opener.isConnected&&active(sheet)&&document.activeElement===document.body){
        overlay.querySelector('.is-selected')?.focus({preventScroll:true});
      }
    },{once:true});
    updatePreview();document.body.append(editor);editor.showModal();title.focus();return true;
  }
  function create(range,selectionCurrent){
    const sheet=getSheet();if(!editable(sheet)||!range||dialog||!selectionCurrent())return false;
    const source=getSheets().find(item=>item.id===sheet.id)??sheet;
    return edit(sheet,{id:crypto.randomUUID(),type:'column',title:'',style:{},anchor:initialAnchor(sheet,range,viewport(parent)),series:selectionSeries(source,range),legend:true,labels:false},selectionCurrent);
  }
  function render(){
    scheduled=false;
    const sheet=getSheet();if(!sheet)return;
    if(dialog&&(dialogSheet!==sheet.id||!editable(sheet)))dialog.close();
    if(drag){if(active(drag.sheet))return;drag=null;}
    const view=viewport(parent);if(!view)return;
    const {bounds,x:scrollX,y:scrollY}=view,zoom=sheet.zoomRatio||1;
    Object.assign(overlay.style,{left:`${bounds.left}px`,top:`${bounds.top}px`,width:`${bounds.width}px`,height:`${bounds.height}px`});
    const visibleWidth=Math.min(bounds.width,innerWidth-bounds.left),visibleHeight=Math.min(bounds.height,innerHeight-bounds.top);
    const position=(node,box)=>{
      const left=box.x*zoom-scrollX,top=box.y*zoom-scrollY,width=box.width*zoom,height=box.height*zoom;
      Object.assign(node.style,{left:`${left}px`,top:`${top}px`,width:`${width}px`,height:`${height}px`});
      if(node.dataset.readonly==='true')return;
      // Keep all four actions together outside the title, even when a tiny
      // chart is narrower than the row or a huge chart extends off screen.
      const actionsWidth=Math.max(0,Math.min(196,visibleWidth-8));
      const x=Math.max(3,Math.min(left,visibleWidth-actionsWidth-3));
      const below=top+height+4,above=top-36;
      let y=Math.max(2,Math.min(top+28,visibleHeight-34));
      if(below+34<=visibleHeight&&below>=0)y=below;
      else if(above>=0&&above+34<=visibleHeight)y=above;
      node.style.setProperty('--actions-width',`${actionsWidth}px`);
      node.style.setProperty('--actions-left',`${x-left}px`);
      node.style.setProperty('--actions-top',`${y-top}px`);
    };
    const focused=document.activeElement,hadFocus=restoreFocus||overlay.contains(focused),focusedAction=focused?.dataset.chartAction;
    const state=stateFor(sheet),sheets=getSheets(),allowEdit=editable(sheet),boxes=[];
    let selectedNode,chartHistory;
    for(const chart of state.charts){
      const box=rect(chart,sheet),canChange=allowEdit&&!chart.readOnly;
      const node=document.createElement('section');node.className='nozeli-chart-overlay';node.dataset.chartId=chart.id;node.dataset.readonly=String(!canChange);node.tabIndex=0;
      node.setAttribute('aria-label',chart.title||chartTypes[chart.type]||'图表');position(node,box);
      if(canChange&&state.selected===chart.id){node.classList.add('is-selected');selectedNode=node;}
      const heading=document.createElement('header');heading.textContent=heading.title=chart.title||'图表';node.append(heading);
      if(chart.readOnly){const note=document.createElement('p');note.textContent=chart.error;node.title=chart.error;node.append(note);}
      else{const canvas=preview();plot(canvas,chart,sheets);node.append(canvas);}
      if(canChange){
        const toolbar=document.createElement('div');toolbar.className='nozeli-chart-toolbar';toolbar.setAttribute('role','group');toolbar.setAttribute('aria-label','图表操作');
        toolbar.append(actionButton('编辑','edit',()=>edit(sheet,chart)),...historyButtons(state),actionButton('删除','delete',()=>apply(sheet,chart,null)));node.append(toolbar);
        const handle=document.createElement('span');handle.className='nozeli-chart-resize';handle.dataset.chartAction='resize';handle.setAttribute('aria-hidden','true');node.append(handle);
        function select(){
          if(state.selected===chart.id)return;
          state.selected=chart.id;overlay.querySelector('.is-selected')?.classList.remove('is-selected');node.classList.add('is-selected');
          overlay.querySelector('#nozeli-chart-history')?.remove();
        }
        node.addEventListener('focusin',select);
        node.addEventListener('pointerdown',event=>{
          if(event.button!==0||event.target.closest('.nozeli-chart-toolbar')||!active(sheet))return;
          select();node.focus({preventScroll:true});node.setPointerCapture(event.pointerId);
          drag={sheet,node,box,startX:event.clientX,startY:event.clientY,resize:event.target===handle,next:box};event.preventDefault();
        });
        node.addEventListener('pointermove',event=>{
          if(drag?.node!==node)return;
          const dx=(event.clientX-drag.startX)/zoom,dy=(event.clientY-drag.startY)/zoom;
          drag.next=drag.resize?{...box,width:Math.max(120,box.width+dx),height:Math.max(90,box.height+dy)}:{...box,x:Math.max(0,box.x+dx),y:Math.max(0,box.y+dy)};
          position(node,drag.next);
        });
        node.addEventListener('pointerup',()=>{
          if(drag?.node!==node)return;
          const {next}=drag;drag=null;
          if(Object.keys(box).some(key=>next[key]!==box[key])&&apply(sheet,chart,{...chart,anchor:next}))return;
          refresh();
        });
        node.addEventListener('lostpointercapture',()=>{if(drag?.node===node){drag=null;refresh();}});
        node.addEventListener('keydown',event=>{
          if(event.isComposing||event.keyCode===229)return;
          historyKeys(event);
          if(event.key==='Enter'&&event.target===node){event.preventDefault();edit(sheet,chart);}
          if(event.key==='Escape'){event.preventDefault();parent.querySelector('.fortune-sheet-overlay')?.focus({preventScroll:true});}
          if(event.key==='Delete'&&event.target===node){event.preventDefault();event.stopPropagation();apply(sheet,chart,null);}
        });
      }
      boxes.push(node);
    }
    if(allowEdit&&state.selected===null&&(state.history.length||state.future.length)){
      chartHistory=document.createElement('div');chartHistory.id='nozeli-chart-history';
      chartHistory.setAttribute('role','group');chartHistory.setAttribute('aria-label','图表历史');
      chartHistory.append(...historyButtons(state));chartHistory.addEventListener('keydown',historyKeys);boxes.push(chartHistory);
    }
    overlay.replaceChildren(...boxes);
    if(hadFocus&&!dialog?.open){
      const target=(focusedAction&&selectedNode?.querySelector(`[data-chart-action="${focusedAction}"]:enabled`))||selectedNode||chartHistory?.querySelector('button:enabled');
      target?.focus({preventScroll:true});restoreFocus=false;
    }
  }
  function refresh(){if(!scheduled){scheduled=true;requestAnimationFrame(render);}}
  function deselect(){
    const node=overlay.querySelector('.is-selected');if(!node)return;
    // null is reserved for removal/undo: only those need standalone history.
    stateFor(getSheet()).selected=undefined;node.classList.remove('is-selected');
  }
  parent.addEventListener('focusin',deselect);parent.addEventListener('pointerdown',deselect,true);
  parent.addEventListener('scroll',refresh,true);new ResizeObserver(refresh).observe(parent);
  return {
    create,editable,refresh,undo:()=>navigate(true),redo:()=>navigate(false),
    load(sheets){
      dialog?.close();drag=null;restoreFocus=false;bySheet.clear();
      for(const sheet of sheets)stateFor(sheet);
      refresh();
    },
    project(sheets){return sheets.map(sheet=>({...sheet,charts:bySheet.get(sheet.id)?.charts??sheet.charts??[]}));},
  };
}
