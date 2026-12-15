import {applyViewGeometry} from './view-geometry.mjs';
import {randomUUID, createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {parser as htmlParser} from '@lezer/html';
import {parser as javascriptParser} from '@lezer/javascript';
import {parser as cssParser} from '@lezer/css';
import { withReportReaderStyle, upgradeReportReaderStyle, reportAccentCss } from '../agents/managed/report-reader-style.mjs';
import {validateDocumentSource,sameDocumentSource} from '../domain/document-source.mjs';

export const PREVIEW_LIMITS=Object.freeze({files:128,fileBytes:8*1024*1024,totalBytes:32*1024*1024});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=message=>Object.assign(Error(message),{code:'PREVIEW_DENIED'});
const types={'.html':'text/html','.htm':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.svg':'image/svg+xml'};
export function previewPath(value){
  if(typeof value!=='string'||value.length>1024||/[\\\x00-\x1f\x7f:%?#]/.test(value)||value.startsWith('/')||value.split('/').some(p=>!p||p==='.'||p==='..'||/[. ]$/.test(p)||/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)))throw fail('预览路径无效。');
  if(!types[path.posix.extname(value).toLowerCase()]||value.split('/').some(p=>p.startsWith('.')))throw fail('不支持的预览资源。');
  return value;
}
// A reference either resolves to a capturable project file or is left to the
// runtime member/CSP/proxy gates: external hyperlinks and remote resources
// stay inert (blocked in the guest, never fetched by the host) instead of
// failing the whole snapshot. Only a path that still tries to escape the
// project root after URL-style normalization rejects the capture.
function local(base,value){
  if(typeof value!=='string')return null;
  value=value.replace(/[\t\n\r]/g,'').replace(/^[\x00-\x20]+|[\x00-\x20]+$/g,'');
  if(!value||value.startsWith('#')||value.startsWith('data:'))return null;
  if(/[\\\x00-\x1f\x7f]/.test(value)||/^[a-z][a-z\d+.-]*:/i.test(value)||value.startsWith('//'))return null;
  const raw=value.split(/[?#]/)[0];
  if(!raw||/%(?:2e|2f|5c)/i.test(raw))return null;
  let decoded;try{decoded=decodeURIComponent(raw);}catch{return null;}
  const rooted=value.startsWith('/'),joined=path.posix.normalize(rooted?'/'+decoded:path.posix.join(path.posix.dirname(base),decoded));
  if(joined==='..'||joined.startsWith('../'))throw fail('离线预览不允许逃逸项目目录：'+value.slice(0,100));
  try{return previewPath(rooted?joined.slice(1):joined);}catch{return null;}
}
function checkedSyntax(parser,text,label){const tree=parser.parse(text);let count=0;tree.iterate({enter(node){if(node.type.isError)throw fail('预览 '+label+' 语法不受支持或无效。');if(++count>200000)throw fail('预览语法复杂度超过预算。');}});return tree;}
function jsLiteral(text,node){
  if(!node||!['String','TemplateString'].includes(node.name)||node.getChild('Interpolation'))throw fail('离线预览 import/fetch 路径必须是无插值的字面量。');
  const raw=text.slice(node.from+1,node.to-1);let value='';
  for(let i=0;i<raw.length;i++){
    if(raw[i]!=='\\'){value+=raw[i];continue;}
    const char=raw[++i];if(char==='\n')continue;if(char==='\r'){if(raw[i+1]==='\n')i++;continue;}
    if(char==='x'||char==='u'){
      const braced=char==='u'&&raw[i+1]==='{',start=i+(braced?2:1),end=braced?raw.indexOf('}',start):start+(char==='x'?2:4),hex=raw.slice(start,end);
      if(end<start||!hex||!/^[\da-f]+$/i.test(hex)||parseInt(hex,16)>0x10ffff)throw fail('预览路径字符串转义无效。');
      value+=String.fromCodePoint(parseInt(hex,16));i=braced?end:end-1;continue;
    }
    if(/[0-9]/.test(char))throw fail('预览路径不支持旧式八进制转义。');
    value+=({n:'\n',r:'\r',t:'\t',b:'\b',f:'\f',v:'\v'})[char]??char;
  }
  return value;
}
const cssUnescape=value=>value.replace(/\\([\da-f]{1,6})(?:\r\n|[\t\n\r\f ])?|\\([^\n\r\f\da-f])/gi,(_,hex,char)=>hex?String.fromCodePoint(Math.min(parseInt(hex,16)||0xfffd,0x10ffff)):char);
export function previewDependencies(name,text){
  const result=new Set(),add=(value,navigable=false)=>{const rel=local(name,value);if(rel&&!(navigable&&!/\.html?$/i.test(rel)))result.add(rel);};
  const css=(input,inline=false)=>{
    const text=inline?'x{'+input+'}':input;
    checkedSyntax(cssParser,text,'CSS').iterate({enter(ref){
      const node=ref.node;
      if(node.name==='ImportStatement'){const literal=node.getChild('StringLiteral');if(literal)add(cssUnescape(text.slice(literal.from+1,literal.to-1)));}
      if(node.name==='CallLiteral'||node.name==='CallExpression'){
        const callee=node.getChild('CallTag')??node.getChild('Callee');if(!callee||cssUnescape(text.slice(callee.from,callee.to)).toLowerCase()!=='url')return;
        const literal=node.getChild('StringLiteral'),content=node.getChild('ParenthesizedContent'),args=node.getChild('ArgList');
        let value=literal?text.slice(literal.from+1,literal.to-1):content?text.slice(content.from,content.to):args?text.slice(args.from+1,args.to-1).trim():'';
        if(args&&/^['"]/.test(value))value=value.slice(1,-1);if(value)add(cssUnescape(value));
      }
    }});
  };
  const js=text=>checkedSyntax(javascriptParser,text,'JavaScript').iterate({enter(ref){
    const node=ref.node;
    if(node.name==='ImportDeclaration'||node.name==='ExportDeclaration'){
      const strings=node.getChildren('String');if(strings.length&&(node.name==='ImportDeclaration'||node.getChild('from')))add(jsLiteral(text,strings[strings.length-1]));
    }
    if(node.name==='DynamicImport')add(jsLiteral(text,node.getChild('String')??node.getChild('TemplateString')));
    if(node.name==='CallExpression'){
      const callee=node.firstChild,member=callee?.name==='MemberExpression',base=member?callee.firstChild:null,property=member?callee.getChild('PropertyName'):null;
      const fetch=callee?.name==='VariableName'&&text.slice(callee.from,callee.to)==='fetch'||member&&base?.name==='VariableName'&&['window','globalThis','self'].includes(text.slice(base.from,base.to))&&property&&text.slice(property.from,property.to)==='fetch';
      if(fetch){const args=node.getChild('ArgList');let first=args?.firstChild;while(first&&['(','LineComment','BlockComment'].includes(first.name))first=first.nextSibling;add(jsLiteral(text,first));}
    }
  }});
  if(/\.html?$/i.test(name)){
    const decode=value=>value.replace(/&(?:amp|quot|apos|lt|gt|#\d+|#x[\da-f]+);/gi,entity=>{const known={'&amp;':'&','&quot;':'"','&apos;':"'",'&lt;':'<','&gt;':'>'};return known[entity.toLowerCase()]??String.fromCodePoint(entity[2].toLowerCase()==='x'?parseInt(entity.slice(3,-1),16):parseInt(entity.slice(2,-1),10));});
    htmlParser.parse(text).iterate({enter(node){
      if(node.name==='TagName'&&text.slice(node.from,node.to).toLowerCase()==='base')throw fail('离线预览不支持 base。');
      if(node.name==='Attribute'){
        const attr=node.node,nameNode=attr.getChild('AttributeName'),valueNode=attr.getChild('AttributeValue')??attr.getChild('UnquotedAttributeValue');if(!nameNode||!valueNode)return;
        const key=text.slice(nameNode.from,nameNode.to).toLowerCase(),raw=text.slice(valueNode.from,valueNode.to),value=decode(/^['"]/.test(raw)?raw.slice(1,-1):raw);
        // Navigable hrefs (a/area) may only settle on captured safe HTML; every other src/href is a resource.
        // srcset uses a two-state character scanner per the HTML spec: URL state consumes
        // through ASCII whitespace and keeps commas except a trailing separator comma
        // (empty descriptors, next candidate resumes immediately); descriptor state ends
        // at its separator comma even without whitespace between candidates.
        const tagNode=attr.parent?.getChild('TagName'),tag=tagNode?text.slice(tagNode.from,tagNode.to).toLowerCase():'';
        if(key==='src')add(value);
        if(key==='href')add(value,tag==='a'||tag==='area');
        if(key==='srcset'){
          const space=char=>char==='\t'||char==='\n'||char==='\f'||char==='\r'||char===' ';
          for(let i=0;i<value.length;){
            while(i<value.length&&(space(value[i])||value[i]===','))i++;
            if(i>=value.length)break;
            let url='';
            while(i<value.length&&!space(value[i]))url+=value[i++];
            const separator=url.endsWith(',');
            url=url.replace(/,+$/,'');
            if(url)add(url);
            if(!separator)while(i<value.length&&value[i]!==',')i++;
          }
        }
        if(key==='style')css(value,true);
      }
      if(node.name==='StyleText')css(text.slice(node.from,node.to));
      if(node.name==='ScriptText'){
        const attrs=node.node.parent?.getChild('OpenTag')?.getChildren('Attribute')??[];let type='',external=false;
        for(const attr of attrs){const keyNode=attr.getChild('AttributeName'),valueNode=attr.getChild('AttributeValue')??attr.getChild('UnquotedAttributeValue'),key=keyNode?text.slice(keyNode.from,keyNode.to).toLowerCase():'';if(key==='src')external=true;if(key==='type'&&valueNode){const raw=text.slice(valueNode.from,valueNode.to);type=decode(/^['"]/.test(raw)?raw.slice(1,-1):raw).toLowerCase();}}
        if(!['','module','text/javascript','application/javascript','application/json','application/ld+json'].includes(type))throw fail('预览不支持此脚本类型：'+type);
        if(!external&&!['application/json','application/ld+json'].includes(type))js(text.slice(node.from,node.to));
      }
    }});
  }else if(/\.css$/i.test(name))css(text);else if(/\.[mc]?js$/i.test(name))js(text);
  return [...result];
}
async function diskRead(host,project,rel){
  const located=await host.resolveFile(project,rel);if(located.missing)throw fail('预览依赖缺失：'+rel);
  const entry=await fs.lstat(located.abs,{bigint:true});if(!entry.isFile()||entry.isSymbolicLink()||entry.nlink!==1n||entry.size>BigInt(PREVIEW_LIMITS.fileBytes))throw fail('预览资源不是有界普通文件。');
  const handle=await fs.open(located.abs,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0));
  try{const before=await handle.stat({bigint:true});if(before.ino!==entry.ino||before.dev!==entry.dev||before.size!==entry.size)throw fail('预览资源已变化。');const bytes=Buffer.alloc(Number(before.size)+1);let count=0;while(count<bytes.length){const r=await handle.read(bytes,count,bytes.length-count,count);if(!r.bytesRead)break;count+=r.bytesRead;}const after=await handle.stat({bigint:true}),current=await fs.lstat(located.abs,{bigint:true});if(count!==Number(before.size)||['dev','ino','size','mtimeNs','ctimeNs','nlink'].some(k=>before[k]!==after[k]||after[k]!==current[k]))throw fail('预览资源已变化。');await host.resolveFile(project,rel);return bytes.subarray(0,count);}finally{await handle.close();}
}
export async function capturePreview({host,workspace,projectId,entryPath,buffers=[],documentSource}){
  let source={type:'project'};try{source=validateDocumentSource(documentSource);}catch(error){throw fail('预览来源无效：'+error.message);}
  const review=source.type!=='project',project=await host.requireProject(projectId),entry=previewPath(entryPath);if(!/\.html?$/i.test(entry))throw fail('请选择 HTML 入口。');
  // Review captures read every body through the review adapter — the exact
  // frozen candidate, saved human draft or pinned version this publication
  // presents — keyed by the source-scoped buffer. The same-path project file
  // is never read and never a fallback.
  const reviewDocuments=review?host.requireReviewDocuments():null;
  const reviewBytes=async rel=>{
    const record=await reviewDocuments.read({projectId,source,relPath:rel});
    const bytes=record.text!=null?Buffer.from(record.text,'utf8'):record.bytes??await reviewDocuments.currentBytes({projectId,source,relPath:rel});
    if(bytes==null)throw fail('预览依赖缺失：'+rel+(record.unsupportedReason?'（'+record.unsupportedReason+'）':''));
    if(record.digest&&record.digest!==hash(bytes))throw fail('审校文档内容与登记摘要不一致：'+rel);
    return bytes;
  };
  const releases=[];
  try{
    const frozenBaseline=source.type==='review-version'&&source.version.kind==='baseline';
    if(!frozenBaseline)for(const owner of workspace.projectRecords(projectId).filter(r=>!r.dead&&r.relPath&&types[path.posix.extname(r.relPath).toLowerCase()]&&sameDocumentSource(source,r.documentSource)))releases.push(await workspace.syncDocument({projectId,relPath:owner.relPath,documentSource:source,hold:true,captureBuffer:true}));
    const saved=new Map(frozenBaseline?[]:[...workspace.buffers].filter(([,v])=>v.projectId===projectId).map(([k,v])=>[k,{...v}]));
    for(const assertion of buffers){const value=saved.get(workspace.resource(projectId,assertion.path,source));if(!value||value.revision!==assertion.version)throw fail('编辑缓冲版本已变化。');}
    const files=new Map(),pending=[entry];let total=0;
    while(pending.length){const rel=pending.shift();if(files.has(rel))continue;if(files.size>=PREVIEW_LIMITS.files)throw fail('预览依赖超过 128 项。');const buffer=saved.get(workspace.resource(projectId,rel,source));if(buffer?.missing)throw fail('预览依赖已删除：'+rel);const bytes=typeof buffer?.text==='string'?Buffer.from(buffer.text):review?await reviewBytes(rel):await diskRead(host,project,rel);total+=bytes.length;if(bytes.length>PREVIEW_LIMITS.fileBytes||total>PREVIEW_LIMITS.totalBytes)throw fail('预览快照超过资源预算。');const mediaType=types[path.posix.extname(rel).toLowerCase()];files.set(rel,{bytes,mediaType,digest:hash(bytes),version:buffer?.revision??null,dirty:buffer?.dirty===true});if(/\.(html?|css|m?js)$/i.test(rel))pending.push(...previewDependencies(rel,bytes.toString('utf8')));}
    for(const [rel,file]of files){const current=frozenBaseline?undefined:workspace.buffers.get(workspace.resource(projectId,rel,source)),savedValue=saved.get(workspace.resource(projectId,rel,source));if(current?.revision!==savedValue?.revision&&(current?.text!==savedValue?.text||current?.missing!==savedValue?.missing||current?.digest!==savedValue?.digest))throw fail('捕获期间编辑缓冲已变化。');if(file.version===null){const fresh=review?await reviewDocuments.currentBytes({projectId,source,relPath:rel}):await diskRead(host,project,rel);if(fresh===null||hash(fresh)!==file.digest)throw fail(review?'捕获期间审校文档已变化。':'捕获期间磁盘依赖已变化。');}}
    if((await host.requireProject(projectId)).root!==project.root)throw fail('项目目录已变化。');return {entry,files,projectId};
  }finally{for(const release of releases.reverse())release();}
}

export function previewCsp(profile,origin="'self'"){const development=profile==='offlineDevelopment';return `default-src 'none'; sandbox${development?' allow-scripts':''}; base-uri 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; form-action 'none'; frame-ancestors 'none'; script-src ${development?origin+" 'unsafe-inline'":"'none'"}; style-src ${origin} 'unsafe-inline'; img-src ${origin} data:; font-src 'none'; media-src 'none'; connect-src ${development?origin:"'none'"}; manifest-src 'none'`;}
// This is the first parser-executed script, not a preload and has no host bridge.
// CSP sandbox omits allow-same-origin: fresh about:blank/srcdoc realms cannot
// be synchronously borrowed to recover constructors. CORS is snapshot-only.
export const OFFLINE_BOOTSTRAP=`(()=>{'use strict';for(const name of ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','WebSocket','WebTransport','Worker','SharedWorker','open','alert','confirm','prompt','showOpenFilePicker','showSaveFilePicker','showDirectoryPicker'])Object.defineProperty(globalThis,name,{value:undefined,writable:false,configurable:false});Object.defineProperty(Navigator.prototype,'serviceWorker',{value:undefined,writable:false,configurable:false});})();`;
export function previewUrlMember(raw,origin,files){try{const url=new URL(raw);if(url.origin!==origin||url.username||url.password||url.search||/%(?:2e|2f|5c|25)/i.test(url.pathname))return null;const rel=previewPath(decodeURIComponent(url.pathname.slice(1)));return files.has(rel)?rel:null;}catch{return null;}}
// Served-only host end matter: a fixed, script-free footer at the report's true
// content bottom. Anchors are per-slot unguessable same-origin URLs that never
// load — will-navigate intercepts them and routes one explicit event to the
// owning scope. No decisions live in the guest; frozen object bytes stay intact.
const endMatterEscape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const END_MATTER_STYLE=`<style id="nozeli-end-style">
.nozeli-end{--line:light-dark(#d5dcd8,#465363);display:block;container-type:inline-size;margin:2.6rem 0 0;padding:1.45rem 0 0;border-top:1px solid var(--line);font:14px/1.55 system-ui,sans-serif;overflow-wrap:anywhere}
.nozeli-end .nozeli-end-bar{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:4px 14px;margin:0 0 10px}
.nozeli-end h2,.nozeli-end h3{margin:0;padding:0;border:0;line-height:1.45}
.nozeli-end h2{font-size:1.55em}.nozeli-end h3{font-size:1.08em}
.nozeli-end h2+span,.nozeli-end time{font-size:12px;font-variant-numeric:tabular-nums}
.nozeli-end p{font:inherit;margin:6px 0}.nozeli-end p.nozeli-muted{font-size:13px}
.nozeli-end ul{list-style:none;margin:0 0 12px;padding:0}
.nozeli-end a{max-width:100%;overflow-wrap:anywhere;text-underline-offset:.2em}
.nozeli-end .nozeli-end-files{border:1px solid var(--line);border-radius:12px}
.nozeli-end-files>li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px;align-items:center;padding:9px 14px;margin:0;break-inside:avoid}
.nozeli-end-files>li+li{border-top:1px solid var(--line)}
.nozeli-end-files a{font-size:13px;line-height:1.5;font-weight:550;border-radius:7px;min-width:0}
.nozeli-end-files [data-nozeli-endmatter-action=diff]{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 12px;align-items:center}
.nozeli-end-files .nozeli-end-path{display:block;padding:0;border:0;min-width:0;font:600 14px/1.5 system-ui,sans-serif;white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:isolate}
.nozeli-end-files small{display:flex;flex-wrap:wrap;align-items:center;gap:3px 9px;font:400 12px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums}
.nozeli-end-files small b{font-weight:550;padding:1px 6px;border-radius:5px}
.nozeli-end-files small ins,.nozeli-end-files small del{text-decoration:none;font-weight:550}
.nozeli-end-files a>span,.nozeli-end-files [data-nozeli-endmatter-action=file]{display:flex;align-items:center;justify-content:center;min-height:34px;padding:0 10px;white-space:nowrap}
.nozeli-end-files a>span{grid-column:2;grid-row:1/3}
.nozeli-end .nozeli-end-refs{margin:18px 0 6px}.nozeli-end-refs li{display:flex;gap:12px;margin:5px 0}
.nozeli-end-refs li>span{font-size:13px;flex:none}
.nozeli-end .nozeli-end-version{margin:18px 0 0;padding:14px 0 0;border-top:1px solid var(--line);font-size:13px}
@container (max-width:480px){
 .nozeli-end-files>li{grid-template-columns:repeat(2,minmax(0,1fr));gap:5px 8px;padding:10px 12px}
 .nozeli-end-files [data-nozeli-endmatter-action=diff]{display:contents}
 .nozeli-end-files .nozeli-end-path,.nozeli-end-files small{grid-column:1/-1}
 .nozeli-end-files a>span{grid-column:1;grid-row:3;border:1px solid var(--line);border-radius:7px}
 .nozeli-end-files a>span,.nozeli-end-files [data-nozeli-endmatter-action=file]{min-height:42px;padding:0 4px;white-space:normal;text-align:center}
 .nozeli-end-files a:focus-visible>span{outline:2px solid currentColor;outline-offset:2px}
}
</style>`;
const changeNames={added:'新增',modified:'修改',removed:'删除',renamed:'重命名',copied:'复制','type-changed':'类型变化',unchanged:'未修改',unknown:'修改类型未核实'};
function fileSummary(file){
  const parts=['<b>'+changeNames[file.change]+'</b>'];
  if(file.baselineUnavailable)parts.push('输入基线未冻结，无法比较');
  else if(file.binary)parts.push('二进制文件，不支持文本比较');
  else if(file.availability&&file.availability!=='available')parts.push(file.reason==='special-file'?'特殊文件，不支持文本比较':'文本差异不可用');
  else if(file.change!=='unknown'&&Number.isSafeInteger(file.added)&&file.added>=0&&Number.isSafeInteger(file.deleted)&&file.deleted>=0){
    parts.push('<ins aria-label="新增 '+file.added+' 行">+'+file.added+'</ins><del aria-label="删除 '+file.deleted+' 行">−'+file.deleted+'</del>');
  }
  if(file.oldPath)parts.push('<span>原路径：'+endMatterEscape(file.oldPath)+'</span>');
  if(file.change==='removed')parts.push('<span>查看成果显示删除前的基线</span>');
  if(file.draftRevision>0&&file.draftDigest)parts.push('<span>有已保存人工稿</span>');
  return '<small>'+parts.join(' ')+'</small>';
}
function appendReportEndMatter(text,slot){
  const metadata=slot.endMetadata,byPath=new Map((metadata.files||[]).map(row=>[row.relPath,row]));
  const link=(action,index,label,description='')=>'<a data-nozeli-endmatter-action="'+action+'" href="'+slot.endBase+action+(index===undefined?'':'/'+index)+'"'+(description?' aria-label="'+endMatterEscape(description)+'"':'')+'>'+label+'</a>';
  const items=slot.endFiles.map(({relPath,digest},index)=>{
    const row=byPath.get(relPath);
    const known=row&&row.candidateDigest===digest&&Object.hasOwn(changeNames,row.change)?row:{change:'unknown'};
    const comparison=known.binary?'版本信息':'查看差异';
    const name='<code class="nozeli-end-path">'+endMatterEscape(relPath)+'</code><span>'+comparison+'</span>';
    return '<li data-nozeli-endmatter-change="'+known.change+'">'+link('diff',index,name+fileSummary(known))+link('file',index,'查看成果','查看成果：'+relPath)+'</li>';
  }).join('');
  const references=(slot.manifest?.references||[]).map(ref=>'<li><span class="nozeli-muted">'+(ref.kind==='external'?'外部链接':'冻结文件')+'</span><a href="'+slot.origin+'/__nozeli_report_reference__/'+encodeURIComponent(ref.id)+'">'+endMatterEscape(ref.href||ref.relPath||ref.url||ref.id)+'</a></li>').join('');
  const version=Number.isSafeInteger(metadata.publicationNumber)?'报告 V'+metadata.publicationNumber+(metadata.historical?' · 历史版本':' · 打开时为当前版本'):'';
  const date=new Date(metadata.generatedAt);
  const time=metadata.generatedAt&&Number.isFinite(date.getTime())?'<time class="nozeli-muted" datetime="'+date.toISOString()+'">打开于 '+date.toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})+'</time>':'';
  const warning=metadata.metadataError||items&&metadata.metadataState!=='verified'?'<p>文件变更或人工稿状态未完全核实。</p>':'';
  const section='<section class="nozeli-end" data-nozeli-report-endmatter aria-label="成果与依据">'+END_MATTER_STYLE+
    '<div class="nozeli-end-bar"><h2>成果与依据</h2><span class="nozeli-muted">应用附录 · 不改变报告原件</span></div>'+
    '<div class="nozeli-end-bar"><h3>成果文件（'+slot.endFiles.length+'）</h3>'+time+'</div>'+warning+
    (items?'<ul class="nozeli-end-files">'+items+'</ul><p class="nozeli-muted">差异范围：冻结输入 → 本次发布候选，不含人工稿。</p><p class="nozeli-muted">清单和人工稿状态不会自动刷新，未保存的改动请看审核栏。</p>':'<p>本报告未提供独立成果文件。</p>')+
    (references?'<div class="nozeli-end-refs"><h3>正文引用（未分类）</h3><ul>'+references+'</ul></div>':'')+
    '<p class="nozeli-muted">未单独提供方法材料或数据材料，请参阅正文。</p>'+
    '<div class="nozeli-end-bar nozeli-end-version"><span>'+version+'</span>'+link('details',undefined,'版本与技术详情')+'</div></section>';
  const at=text.toLowerCase().lastIndexOf('</body>');
  return at<0?text+section:text.slice(0,at)+section+text.slice(at);
}

export class IsolatedPreviewManager{
  constructor({View,WebContentsView,session,workspace,host,managedAgents,dialog}){Object.assign(this,{View,WebContentsView,session,workspace,host,managedAgents,dialog});this.slots=new Map();this.pending=new Map();this.generations=new Map();this.recoveryScopes=new Set();}
  id(scope,key){if(typeof key!=='string'||key.length<1||key.length>256||/[\x00-\x1f\x7f]/.test(key))throw fail('预览身份无效。');return `${scope.wc.id}:${key}`;}
  emit(slot,type,detail={}){if(slot.closed||slot.scope.dead||slot.scope.wc.isDestroyed())return;slot.scope.wc.send('nozeli:isolated-preview',{key:slot.key,generation:slot.generation,type,...detail});}
  closeScope(scope){for(const slot of new Set([...this.slots.values(),...this.pending.values()]))if(slot.scope===scope)this.close(slot);this.recoveryScopes.delete(scope);for(const key of this.generations.keys())if(key.startsWith(scope.wc.id+':'))this.generations.set(key,this.generations.get(key)+1);}
  reparentScope(scope, destination) {
    const previous = scope.previewWindow ?? scope.win;
    const moved = [];
    try {
      for (const slot of this.slots.values()) {
        if (slot.scope !== scope || slot.closed || !slot.view || !slot.parentWindow || slot.parentWindow===destination) continue;
        const entry = {slot, source:slot.parentWindow};
        moved.push(entry);
        slot.view.setVisible(false);slot.container.setVisible(false);
        entry.source.contentView.removeChildView(slot.container);slot.parentWindow=null;
        destination.contentView.addChildView(slot.container);slot.parentWindow=destination;
      }
      scope.previewWindow=destination;
    } catch (error) {
      const failures=[];
      for (const entry of moved.reverse()) {
        try {
          if(entry.slot.parentWindow===entry.source)continue;
          if(entry.slot.parentWindow){entry.slot.parentWindow.contentView.removeChildView(entry.slot.container);entry.slot.parentWindow=null;}
          entry.source.contentView.addChildView(entry.slot.container);entry.slot.parentWindow=entry.source;
        } catch (rollbackError) {
          failures.push(rollbackError);
        }
      }
      scope.previewWindow=previous;
      if(failures.length){this.holdScope(scope,[previous,destination,...moved.map(entry=>entry.source)]);const failure=new AggregateError([error,...failures],'报告正文迁移失败，部分回滚尚未确认；原生窗口与阅读现场已保留。',{cause:error});failure.code='PREVIEW_ROLLBACK_FAILED';failure.previewRollbackFailed=true;throw failure;}
      throw error;
    }
  }
  holdScope(scope,parents){scope.recoveryHeld=true;scope.previewRecoveryFailed=true;scope.previewRecoveryParents??=new Set();for(const parent of parents)if(parent)scope.previewRecoveryParents.add(parent);this.recoveryScopes.add(scope);}
  holdsWindow(win){for(const scope of this.recoveryScopes)if(scope.previewRecoveryParents.has(win))return true;return false;}
  close(slot){
    if(slot.closed)return;slot.closed=true;slot.cancel?.(fail('预览请求已取消。'));
    if(this.slots.get(slot.id)===slot)this.slots.delete(slot.id);if(this.pending.get(slot.id)===slot)this.pending.delete(slot.id);
    if(slot.container){try{slot.parentWindow?.contentView.removeChildView(slot.container);if(slot.view)slot.container.removeChildView(slot.view);}catch{}}
    // On app quit Electron can release the guest before its owning workspace.
    const wc=slot.view?.webContents;
    if(wc&&!wc.isDestroyed())wc.close({waitForBeforeUnload:false});
    if(slot.protocolHandled)slot.session.protocol.unhandle('https');slot.files.clear();
  }
  bounds(slot,bounds){
    const rectangle=value=>value&&['x','y','width','height'].every(key=>Number.isFinite(value[key]));
    if(!rectangle(bounds)||bounds.clip!==undefined&&!rectangle(bounds.clip))throw fail('预览区域无效。');
    slot.bounds={x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height,...(bounds.clip?{clip:{...bounds.clip}}:{})};
    const parent=slot.scope.role==='surface'?slot.scope.view.getBounds():{x:0,y:0,width:slot.scope.win.getContentSize()[0],height:slot.scope.win.getContentSize()[1]};
    const [windowWidth,windowHeight]=(slot.parentWindow??slot.scope.previewWindow??slot.scope.win).getContentSize();
    const full={x:Math.round(bounds.x),y:Math.round(bounds.y),width:Math.max(0,Math.min(Math.round(bounds.width),windowWidth)),height:Math.max(0,Math.min(Math.round(bounds.height),windowHeight))},clip=bounds.clip??bounds;
    const x=Math.max(0,full.x,Math.round(clip.x)),y=Math.max(0,full.y,Math.round(clip.y)),width=Math.max(0,Math.min(full.x+full.width,Math.round(clip.x+clip.width),parent.width)-x),height=Math.max(0,Math.min(full.y+full.height,Math.round(clip.y+clip.height),parent.height)-y);
    const visible=!slot.scope.transferring&&!slot.scope.previewRecoveryFailed&&width>0&&height>0&&(slot.scope.role!=='surface'||slot.scope.view.getVisible());
    // The parent clips; the actual HTML viewport keeps its full reading width.
    // A negative child offset preserves page coordinates while the mask moves.
    if(full.width>0&&full.height>0)applyViewGeometry(slot.view,{x:full.x-x,y:full.y-y,width:full.width,height:full.height},visible);else slot.view.setVisible(false);
    applyViewGeometry(slot.container,{x:parent.x+x,y:parent.y+y,width,height},visible);
  }
  snapshot(slot){const unsaved=[...slot.files.values()].some(f=>f.dirty);return {key:slot.key,generation:slot.generation,profile:slot.profile,projectId:slot.projectId,entryPath:slot.entry,origin:slot.origin,files:[...slot.files].map(([path,f])=>({path,digest:f.digest,version:f.version,dirty:f.dirty})),dirty:unsaved,unsaved};}
  // Static report screen colors are host-owned; publication and export bytes
  // stay untouched. Never apply this user stylesheet to development previews.
  setAppearance(value) {
    this.appearance = { palette: value?.palette === 'slate' ? 'slate' : 'sage', mode: value?.mode === 'dark' ? 'dark' : 'light' };
    for (const slot of this.slots.values()) if (slot.profile === 'staticReport' && slot.view && !slot.closed) void this.injectReportAppearance(slot);
  }
  injectReportAppearance(slot) {
    // Serialize per slot: concurrent did-finish-load and setAppearance callers must
    // not race key removal/insertion or only the last key would be tracked.
    slot.accentChain = (slot.accentChain ?? Promise.resolve()).then(async () => {
      const wc = slot.view?.webContents;
      if (slot.closed || !wc || wc.isDestroyed()) return;
      const css = reportAccentCss(this.appearance?.palette ?? 'sage', this.appearance?.mode ?? 'light');
      for (const key of slot.accentKeys ?? []) await wc.removeInsertedCSS(key).catch(() => {});
      try { slot.accentKeys = [await wc.insertCSS(css, { cssOrigin: 'user' })]; }
      catch (error) { slot.accentKeys = [];if(!slot.closed&&!wc.isDestroyed())this.emit(slot,'error',{message:'报告配色更新失败：'+error.message}); }
    });
    return slot.accentChain;
  }
  async invoke(scope,op,p){
    const id=this.id(scope,p.key),old=this.slots.get(id);
    if(op==='isolated-preview.close'){this.generations.set(id,(this.generations.get(id)||0)+1);const pending=this.pending.get(id);if(pending)this.close(pending);if(old)this.close(old);return {closed:true};}
    if(!['isolated-preview.open','isolated-preview.update'].includes(op)){
      if(!old||p.generation!==undefined&&p.generation!==old.generation)throw fail('预览版本已失效。');
      if(op==='isolated-preview.bounds'){
        const epoch=String(scope.generation??0)+':'+String(scope.windowId??'main');
        if(p.windowId!==undefined&&p.windowId!==scope.windowId||p.surfaceGeneration!==undefined&&p.surfaceGeneration!==scope.generation)return {updated:false,stale:true};
        if(p.boundsSequence!==undefined){
          if(!Number.isSafeInteger(p.boundsSequence)||p.boundsSequence<1)throw fail('预览布局序号无效。');
          if(old.boundsEpoch===epoch&&p.boundsSequence<=old.boundsSequence)return {updated:false,stale:true,boundsSequence:old.boundsSequence};
        }
        this.bounds(old,p.bounds);old.boundsEpoch=epoch;old.boundsSequence=p.boundsSequence??0;
        return {updated:true,applied:true,windowId:scope.windowId,surfaceGeneration:scope.generation,boundsSequence:old.boundsSequence};
      }
      if(op==='isolated-preview.focus'){if(old.closed||old.scope.dead||!old.view.getVisible?.())throw fail('报告当前不可聚焦。');old.view.webContents.focus();return {focused:true};}
      if(op==='isolated-preview.snapshot')return this.snapshot(old);
      if(op==='isolated-preview.reference.save'){
        const reference=old.manifest?.references?.find(ref=>String(ref.id)===String(p.referenceId));
        if(old.profile!=='staticReport'||p.generation!==old.generation||reference?.kind!=='artifact'||typeof old.source.copyReference!=='function'||!this.dialog)throw fail('冻结工件另存不可用。');
        const choice=await this.dialog.showSaveDialog(scope.win,{title:'另存完整冻结工件（不会覆盖已有文件）',defaultPath:path.posix.basename(reference.relPath)});
        if(choice.canceled||!choice.filePath)return {cancelled:true};
        if(this.slots.get(id)!==old||scope.dead)throw fail('冻结引用已过期。');
        return old.source.copyReference(String(p.referenceId),choice.filePath);
      }
      if(op==='isolated-preview.reference'){
        if(old.profile!=='staticReport'||p.generation!==old.generation||!old.manifest.references.some(ref=>String(ref.id)===String(p.referenceId)))throw fail('冻结引用无效。');
        const reference=await old.source.readReference(String(p.referenceId));if(this.slots.get(id)!==old)throw fail('冻结引用已过期。');
        if(reference.kind==='external')return reference;
        if(!reference.bytes)return {...reference,bytes:undefined,text:'此冻结文件为 '+reference.byteLength+' 字节，超出内嵌预览预算；摘要与完整不可变工件已验证，接受成果不受预览限制。'};
        let text;
        const textReference=reference.mediaType?.startsWith('text/')||reference.mediaType==='application/json'||reference.mediaType==='application/octet-stream'&&/\.(?:[cm]?[jt]sx?|json|md|txt|css|html?|ya?ml|toml|xml|csv|tex|bib|py|rs|go|[ch](?:pp)?|sh)$/i.test(reference.relPath||'');
        if(textReference){try{const decoded=new TextDecoder('utf-8',{fatal:true}).decode(reference.bytes);if(!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(decoded))text=decoded;}catch{}}
        return {...reference,bytes:undefined,text,dataUrl:reference.mediaType?.startsWith('image/')?'data:'+reference.mediaType+';base64,'+reference.bytes.toString('base64'):undefined};
      }
      if(op==='isolated-preview.print'){if(old.profile==='offlineDevelopment'&&!/\.html?$/i.test(old.entry))throw fail('仅 HTML 预览支持打印。');return new Promise((resolve,reject)=>old.view.webContents.print({silent:p.silent===true,printBackground:true},(ok,reason)=>ok?resolve({printed:true}):reject(fail(reason))));}
      throw fail('未知预览操作。');
    }
    if(p.projectId!==scope.projectId||!['staticReport','offlineDevelopment'].includes(p.profile)||!Number.isSafeInteger(p.generation)||p.generation<1||p.generation<=(this.generations.get(id)||0)||(p.endMatter!==undefined&&p.endMatter!==true&&p.endMatter!=='files'))throw fail('预览项目、配置或版本无效。');
    // Preserve exact-source capture; the only additional grant is the frozen
    // baseline sibling of this review publication's owning HTML entry.
    const ownerSource=scope.role==='surface'&&scope.kind==='document'?validateDocumentSource(scope.documentSource):{type:'project'};
    let documentSource=ownerSource;
    if(p.documentSource!==undefined){
      let proposed;try{proposed=validateDocumentSource(p.documentSource);}catch(error){throw fail('预览来源无效：'+error.message);}
      const baselineSibling=ownerSource.type!=='project'&&proposed.type==='review-version'&&proposed.version.kind==='baseline'&&proposed.workId===ownerSource.workId&&proposed.objectId===ownerSource.objectId&&p.profile==='offlineDevelopment'&&p.entryPath===scope.relPath;
      if(!sameDocumentSource(proposed,ownerSource)&&!baselineSibling)throw fail('预览来源与当前文档不一致。');
      documentSource=proposed;
    }
    if(p.profile==='offlineDevelopment'&&ownerSource.type!=='project'&&p.entryPath!==scope.relPath)throw fail('预览入口与当前审校文档不一致。');
    const generation=p.generation;this.generations.set(id,generation);const ownerGeneration=scope.generation;
    const previousPending=this.pending.get(id);if(previousPending)this.close(previousPending);
    const alive=()=>!scope.dead&&scope.generation===ownerGeneration&&scope.projectId===p.projectId&&this.generations.get(id)===generation;
    let snapshot,source,manifest,endFiles,endMetadata;
    try{
      const endMatter=p.profile==='staticReport'?(p.endMatter===true?'contents':p.endMatter==='files'?'files':null):null;
      if(p.profile==='staticReport'){
        const readReport=async binding=>{
          source=await this.managedAgents.reportSource(p.projectId,p.objectId,binding);
          if(source.report?.format!=='html-static')throw fail('此报告不是静态 HTML。');
          const bytes=await source.read();
          manifest=await source.readManifest();
          endFiles=endMatter?(await source.listArtifacts()).files.map(file=>Object.freeze({...file})):[];
          endMetadata=endMatter&&typeof source.readEndMatter==='function'?await source.readEndMatter():{metadataState:'unverified',files:[]};
          snapshot={entry:'report.html',projectId:p.projectId,files:new Map([['report.html',{bytes,mediaType:'text/html',digest:hash(bytes),version:null,dirty:false}]])};
        };
        try{await readReport();}
        catch(error){
          if(!alive()||!error.sourceMoved||!error.identity||!error.projectInstanceId)throw error;
          await readReport({expectedIdentity:error.identity,projectInstanceId:error.projectInstanceId});
        }
      }
      else snapshot=await capturePreview({host:this.host,workspace:this.workspace,projectId:p.projectId,entryPath:p.entryPath,buffers:p.buffers,documentSource});
      endFiles??=[];
      endMetadata??={metadataState:'unverified',files:[]};
      if(!alive())throw fail('预览请求已过期。');
      const ses=this.session.fromPartition('isolated-preview-'+randomUUID(),{cache:false}),origin='https://'+randomUUID()+'.invalid',nonce=randomUUID().replaceAll('-','');
      if(endMetadata.objectId!==undefined&&(endMetadata.objectId!==p.objectId||endMetadata.projectId!==p.projectId))throw fail('报告附录来源不一致。');
      // Artifact snapshots contain explicit report references; review metadata
      // also contains unreferenced additions/modifications/deletions. Keep the
      // full frozen union rather than narrowing delivery to report hyperlinks.
      if(endMetadata.metadataState==='verified'){
        const seen=new Set(endFiles.map(file=>file.relPath));
        for(const file of endMetadata.files||[])if(!seen.has(file.relPath)){endFiles.push(Object.freeze({relPath:file.relPath,digest:file.candidateDigest}));seen.add(file.relPath);}
      }
      if(!alive())throw fail('预览请求已过期。');
      const slot={...snapshot,id,key:p.key,profile:p.profile,generation,scope,session:ses,origin,nonce,source,manifest,endMatter,endFiles:Object.freeze(endFiles),endMetadata,endBase:endMatter?origin+'/__nozeli_report_end__/'+nonce+'/':null};
      const endTargets=new Map();
      if(endMatter){endTargets.set(slot.endBase+'details',Object.freeze({action:'details'}));for(const [index,file]of endFiles.entries())for(const action of ['file','diff'])endTargets.set(slot.endBase+action+'/'+index,Object.freeze({action,relPath:file.relPath}));}
      const referenceTargets=new Map((manifest?.references||[]).map(ref=>[origin+'/__nozeli_report_reference__/'+encodeURIComponent(ref.id),ref]));
      slot.cancelled=new Promise(resolve=>slot.cancel=resolve);this.pending.set(id,slot);
      const cancellable=operation=>Promise.race([operation,slot.cancelled.then(error=>{throw error;})]);
      try{
      ses.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));ses.setPermissionCheckHandler(()=>false);ses.setDevicePermissionHandler(()=>false);ses.setDisplayMediaRequestHandler((_request,callback)=>callback({}));ses.on('will-download',event=>event.preventDefault());await cancellable(ses.setProxy({mode:'fixed_servers',proxyRules:'http=127.0.0.1:9;https=127.0.0.1:9',proxyBypassRules:'<-loopback>'}));if(!alive()||slot.closed)throw fail('预览请求已过期。');ses.setSpellCheckerEnabled(false);
      const member=url=>previewUrlMember(url,origin,slot.files);
      ses.webRequest.onBeforeRequest((details,callback)=>{const rel=member(details.url),dataImage=details.resourceType==='image'&&/^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,/i.test(details.url)&&details.url.length<=12*1024*1024,allowed=dataImage||!!rel&&['GET','HEAD'].includes(details.method)&&!['webSocket','other','subFrame'].includes(details.resourceType);callback({cancel:!allowed});if(!allowed)this.emit(slot,'resource-error',{url:details.url.slice(0,500),message:'未登记或禁止的离线资源请求'});});
      ses.protocol.handle('https',request=>{
        const rel=member(request.url);if(!rel||!['GET','HEAD'].includes(request.method))return new Response(null,{status:403});
        const file=slot.files.get(rel);let bytes=file.bytes;
        if(slot.profile==='offlineDevelopment'&&file.mediaType==='text/html'){
          const text=bytes.toString('utf8'),doctype=/^\s*<!doctype\s+html\s*>/i.exec(text),offset=doctype?.[0].length??0;
          bytes=Buffer.from(text.slice(0,offset)+`<script nonce="${nonce}">${OFFLINE_BOOTSTRAP}</script>`+text.slice(offset));
        }
        if(slot.profile==='staticReport'&&file.mediaType==='text/html'){
          // Only served bytes change: use an intercepted same-origin navigation,
          // not a custom external protocol blocked by CSP sandbox.
          let text=upgradeReportReaderStyle(withReportReaderStyle(bytes.toString('utf8')));
          for(const [target,ref]of referenceTargets)text=text.replaceAll('href="nozeli-report-ref:'+ref.id+'"','href="'+target+'"');
          if(slot.endMatter)text=appendReportEndMatter(text,slot);
          bytes=Buffer.from(text);
        }
        return new Response(request.method==='HEAD'?null:bytes,{headers:{'content-type':file.mediaType+'; charset=utf-8','content-security-policy':previewCsp(slot.profile,origin),'x-content-type-options':'nosniff','cache-control':'no-store','cross-origin-resource-policy':'cross-origin','access-control-allow-origin':'*','permissions-policy':'camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), serial=(), bluetooth=(), payment=()'}});
      });
      slot.protocolHandled=true;
        slot.view=new this.WebContentsView({webPreferences:{session:ses,javascript:p.profile==='offlineDevelopment',nodeIntegration:false,nodeIntegrationInWorker:false,nodeIntegrationInSubFrames:false,contextIsolation:true,sandbox:true,webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,disableDialogs:true,safeDialogs:true,devTools:false,navigateOnDragDrop:false}});
        slot.container=new this.View();slot.container.setBorderRadius(0);slot.container.addChildView(slot.view);
        const wc=slot.view.webContents;wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');wc.setWindowOpenHandler(()=>({action:'deny'}));wc.on('will-attach-webview',e=>e.preventDefault());wc.on('will-redirect',e=>e.preventDefault());
        // Development previews keep their explicit theme pin. Static reports
        // get the host screen palette without changing their print stylesheet.
        if(slot.profile==='offlineDevelopment'&&['light','dark'].includes(p.theme))wc.on('did-finish-load',()=>{void wc.insertCSS(':root{color-scheme:'+p.theme+'!important}',{cssOrigin:'user'}).catch(error=>this.emit(slot,'error',{message:error.message}));});
        if(slot.profile==='staticReport')wc.on('did-finish-load',()=>{void this.injectReportAppearance(slot);});
        const navigation=(event,url)=>{
          const target=typeof url==='string'?url:url?.url??event.url;
          if(slot.profile==='offlineDevelopment'&&member(target)&&slot.files.get(member(target)).mediaType==='text/html')return;
          if(slot.profile==='staticReport'&&target?.startsWith(origin+'/report.html#'))return;
          event.preventDefault();
          if(slot.profile!=='staticReport')return;
          const current=this.slots.get(id),valid=alive()&&!slot.closed&&current===slot&&slot.scope.projectId===p.projectId;
          if(!valid){if(current)this.emit(current,'error',{message:'报告内容入口已过期；请在当前报告重试。'});return;}
          const ref=referenceTargets.get(target);if(ref){this.emit(slot,'reference',{reference:ref,referenceId:String(ref.id),objectId:p.objectId});return;}
          const content=endTargets.get(target);
          if(content){this.emit(slot,'end-matter',content);return;}
          if(typeof target==='string'&&target.includes('/__nozeli_report_end__/'))this.emit(slot,'error',{message:'报告内容入口无效、越界或已过期。'});
        };
        wc.on('will-navigate',navigation);wc.on('will-frame-navigate',(event,url,_inPlace,legacyMainFrame)=>{const mainFrame=event.isMainFrame??legacyMainFrame;if(!mainFrame)event.preventDefault();else navigation(event,url??event.url);});
        wc.on('console-message',(_event,details,...legacy)=>this.emit(slot,'console',{level:details?.level??details,message:String(details?.message??legacy[0]??'').slice(0,2000)}));wc.on('render-process-gone',(_e,details)=>this.emit(slot,'error',{message:'预览进程已退出：'+details.reason}));wc.on('unresponsive',()=>this.emit(slot,'error',{message:'预览无响应；可关闭或刷新，编辑缓冲保留。'}));
        await cancellable(wc.loadURL(origin+'/'+slot.entry.split('/').map(encodeURIComponent).join('/')));if(!alive()||slot.closed)throw fail('预览请求已过期。');slot.parentWindow=scope.previewWindow??scope.win;slot.parentWindow.contentView.addChildView(slot.container);this.bounds(slot,p.bounds??old?.bounds??{x:0,y:0,width:0,height:0});this.workspace.demoControls?.raise();this.pending.delete(id);this.slots.set(id,slot);if(old)this.close(old);this.emit(slot,'ready',this.snapshot(slot));return this.snapshot(slot);
      }catch(error){this.close(slot);throw error;}
    }catch(error){if(alive())scope.wc.send('nozeli:isolated-preview',{key:p.key,generation,type:'error',message:error.message,previousPreserved:!!old});throw error;}
  }
}
