import {createFileIcon} from './file-icons.mjs';

export function appendReviewFileIdentity(entry,relPath,description){
 entry.title=relPath+' · '+description;entry.setAttribute('aria-label',entry.title);
 const path=relPath.replaceAll('\\','/'),split=path.lastIndexOf('/');
 const name=document.createElement('strong');name.textContent=path.slice(split+1);
 const directory=document.createElement('span');directory.className='managed-review-directory';directory.textContent=split<0?'':path.slice(0,split);
 const names=document.createElement('span');names.className='managed-review-file-path';names.append(name,directory);entry.append(createFileIcon(relPath),names);
}

export function reviewDiffUnavailable(file){
 const reason=file.baselineUnavailable?'baseline-unavailable':file.binary?'binary':file.unsupportedReason&&file.unsupportedReason!=='change-set-unavailable'?file.unsupportedReason:file.textOmitted||file.baselineOmitted||file.candidateOmitted;
 const issue=reason||(file.availability&&file.availability!=='available'&&(file.reason||file.availability));
 return ({binary:'二进制文件，不能显示文本差异',size:'文件列表未载入完整正文；可打开只读 Diff 核对可用范围','byte-budget':'冻结文件超过文本大小限制','line-budget':'冻结文件超过文本行数限制','non-utf8':'文件不是 UTF-8 文本','special-file':'特殊文件不能显示文本差异','baseline-unavailable':'输入基线未冻结，无法比较'})[issue]||(issue?'冻结差异不可用':'');
}

// Keyed rows keep keyboard focus across host observations.
export function mountReviewFiles(parent,{openFile,openMaterial,onError}){
 const rows=new Map();
 const list=document.createElement('div');list.className='managed-review-files';list.tabIndex=-1;parent.append(list);
 function create(file){
  const root=document.createElement('section');root.className='managed-review-file';root.dataset.reviewFileRow=file.relPath;
  const header=document.createElement('div');header.className='managed-review-file-header';
  const entry=document.createElement('button');entry.type='button';entry.dataset.reviewAction='file';entry.dataset.reviewFile=file.relPath;entry.className='managed-review-file-name';
  appendReviewFileIdentity(entry,file.relPath,openMaterial?'查看成果内容与实际效果':'查看输入基线 → 发布冻结候选的只读差异');
  const meta=document.createElement('span');meta.className='managed-review-file-meta';meta.dataset.reviewFileStatus='';
  const counts=document.createElement('span');counts.className='managed-review-file-counts';counts.dataset.reviewCounts='';counts.title='输入基线 → Worker 冻结候选；不含人工稿';
  const comparison=document.createElement('button');comparison.type='button';comparison.dataset.reviewAction='diff';comparison.dataset.reviewDiff=file.relPath;comparison.className='managed-review-material';comparison.hidden=!openMaterial;
  const reason=document.createElement('p');reason.className='managed-review-diff-unavailable';reason.dataset.reviewDiffUnavailable='';
  header.append(entry,meta,counts,comparison);root.append(header,reason);
  const row={root,entry,meta,counts,comparison,reason,file};
  entry.onclick=()=>Promise.resolve((openMaterial||openFile)(row.file)).catch(onError);
  comparison.onclick=()=>Promise.resolve(openFile(row.file)).catch(onError);
  return row;
 }
 return {
  update(files){
   const keep=new Set(files.map(file=>file.relPath));
   const focused=document.activeElement;
   for(const [path,row]of rows)if(!keep.has(path)){if(row.root.contains(focused))list.focus({preventScroll:true});row.root.remove();rows.delete(path);}
   let previous=null;
   for(const file of files){
    let row=rows.get(file.relPath);if(!row){row=create(file);rows.set(file.relPath,row);}row.file=file;
    const expected=previous?previous.nextElementSibling:list.firstElementChild;
    if(expected!==row.root){
     const restore=row.root.contains(focused);
     list.insertBefore(row.root,expected);
     if(restore)focused.focus();
    }
    previous=row.root;
    row.meta.textContent=({added:'新增',removed:'删除',deleted:'删除',modified:'修改',unchanged:'引用',renamed:'重命名',copied:'复制','type-changed':'类型变化',unknown:'未知'}[file.status||file.change]||'未知');
    const human=Boolean(file.draft||file.draftRevision>0&&file.draftDigest);
    if(human)row.meta.textContent+=' · 已保存人工稿；冻结差异不含人工改动';
    row.meta.title=(file.oldPath?'原路径：'+file.oldPath+' · ':'')+(human?'有已保存人工稿；计数不含人工稿':'Worker 冻结候选');
    row.meta.dataset.humanDraft=String(human);
    row.reason.textContent=[reviewDiffUnavailable(file),file.change==='removed'?'查看成果显示删除前的基线':''].filter(Boolean).join(' · ');
    row.reason.hidden=!row.reason.textContent;
    row.counts.title='只读差异 · 输入基线 → 发布冻结候选；不含人工稿';
    row.counts.replaceChildren();
    const change=file.status||file.change,binary=file.binary===true||file.unsupportedReason==='binary'||file.candidateOmitted==='binary'||file.baselineOmitted==='binary';
    row.comparison.textContent=binary?'版本信息':'查看差异';
    row.comparison.setAttribute('aria-label',row.comparison.textContent+'：'+file.relPath);
    row.comparison.title=binary?'查看二进制文件的冻结版本信息':'只读差异：输入基线 → 发布冻结候选；不含人工稿。HTML 的前后效果可在成果工作面切换。';
    row.counts.removeAttribute('aria-label');
    if(binary){row.counts.textContent='二进制';row.counts.setAttribute('aria-label','二进制材料，不显示文本增删行数');}
    else if(change==='unchanged'){row.counts.textContent='未修改';}
    else if(change==='unknown'||!change){row.counts.textContent='—';row.counts.setAttribute('aria-label','变更状态未知，增删行数不可用');}
    else if(Number.isInteger(file.added)&&file.added>=0&&Number.isInteger(file.deleted)&&file.deleted>=0){
     const added=document.createElement('span'),separator=document.createElement('span'),deleted=document.createElement('span');added.className='review-added';separator.className='review-count-separator';deleted.className='review-deleted';added.textContent='+'+file.added;separator.textContent=' / ';deleted.textContent='−'+file.deleted;row.counts.append(added,separator,deleted);
    }else{row.counts.textContent='—';row.counts.setAttribute('aria-label','增删行数不可用');}
   }
  },
  destroy(){rows.clear();list.remove();}
 };
}
