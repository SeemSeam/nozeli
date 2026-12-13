import fs from 'node:fs/promises';
import path from 'node:path';
import {platformPersistence} from '../../platform/shared/persistence.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {resolveTextReplacements} from '../../domain/document-collaboration.mjs';
import {git,str,read,repository,qualifyWorktreePaths,commitTree,fail,acceptanceCommit,gitStream,gitRecords,gitEntries,blobDigest,blobFile,blobFiles,blobStream,updateIndexRows,gitEnv} from './git-service.mjs';
import {runGit,assertGitDirectory} from './git-runtime.mjs';
import {createFileStream,writablePath,capturePath,TEXT_MAX_BYTES,defaultFilesystemAdapter} from './file-stream.mjs';
import {Readable,Writable} from 'node:stream';
import {provisionWorktreeDependencies} from './worktree-dependencies.mjs';
import {createExecutionWorkspaceIO} from './execution-workspace-io.mjs';
export const byteDigest=bytes=>bytes===null?null:createHash('sha256').update(bytes).digest('hex');
const workPath=writablePath;
// Whole-body reads are reserved for bounded document/review text APIs; every
// capture and anchored write flows through the injected file-safety boundary.
async function copyToHandle(file,handle){const source=await fs.open(file,'r');try{await handle.writeFile(source.createReadStream({autoClose:false}));}finally{await source.close();}}
function documentText(bytes){if(bytes===null)return '';let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{fail('UNSUPPORTED','文档操作仅支持UTF-8文本');}if(text.includes('\0'))fail('UNSUPPORTED','文档操作不支持二进制文件');return text.replace(/\r\n?/g,'\n');}
const names=buffer=>buffer.toString().split('\0').filter(Boolean);
// A gitlink is an opaque commit pointer, not a file or a directory of
// deliverables. Only paths absent from the parent tree need an ancestor check.
function atGitlink(tracked,rel){
 const entry=tracked.get(rel);
 if(entry)return entry[0]==='160000';
 for(let end=rel.indexOf('/');end!==-1;end=rel.indexOf('/',end+1)){
  if(tracked.get(rel.slice(0,end))?.[0]==='160000')return true;
 }
 return false;
}
const repositoryQueues=new Map();
export class ExecutionWorkspace {
 // Explicit platform filesystem adapter injection: anchored captures and
 // write parents run on the selected adapter; platforms without a verified
 // adapter reject with structured FS_PLATFORM_UNSUPPORTED evidence before
 // any managed read or write.
 constructor(store,{filesystem,experimentalWindowsRoot,windowsRootForPath,publicDirectory}={}){
  this.store=store;
  this.io=createExecutionWorkspaceIO({experimentalWindowsRoot,windowsRootForPath,publicDirectory});
  this.filesystem=filesystem===undefined?defaultFilesystemAdapter:filesystem;
  this.files=createFileStream({filesystem:this.filesystem});
  this.serial=new Map();this.handles=new Map();
 }
 async indexDigest(file){return (await this.files.inspectFile(path.dirname(file),path.basename(file)))?.digest??null;}
 // The persisted manifest path is authoritative for an existing work: return
 // it verbatim (either the historical '<root>/execution/<id>' layout or the
 // Windows short '<root>/<id>' layout), never remap or move directories. A
 // fresh work keeps upstream's '<root>/execution/<id>' everywhere except
 // Windows, which starts directly in the execution area to keep the bundled
 // MinGit's worktree '.git' pointer under its compiled 220-byte limit.
 directory(id){
  if(!/^[a-zA-Z0-9_-]+$/.test(id))fail('WORK_ID','非法工作标识');
  const legacy=path.join(this.store.root,'execution',id),fresh=process.platform==='win32'?path.join(this.store.root,id):legacy;
  const persisted=this.store.find?.(id)?.execution?.directory;
  if(typeof persisted!=='string')return fresh;
  if(persisted!==legacy&&persisted!==fresh)fail('WORK_ID','已登记执行目录与当前布局不符；未移动或改写任何目录。');
  return persisted;
 }
 manifest(id){this.directory(id);return path.join(this.store.root,'evidence','execution-'+id+'.json');}
 async readManifest(id){return this.io.readJson(this.manifest(id));}
 async save(m){await this.io.ensureDirectory(path.dirname(this.manifest(m.workId)));await this.io.writeJson(this.manifest(m.workId),m);const work=this.store.state?.works?.find(w=>w.id===m.workId);if(work)work.execution={repo:m.repo,commonDir:m.commonDir,directory:m.directory,branchRef:m.branchRef,baseCommit:m.baseCommit,targetRef:m.targetRef,targetHead:m.targetHead,candidate:m.candidate};}
 locked(id,fn){const action=(this.serial.get(id)||Promise.resolve()).then(fn);this.serial.set(id,action.catch(()=>{}));return action;}
 repositoryLocked(fn){const key=this.store.content,action=(repositoryQueues.get(key)||Promise.resolve()).then(fn);repositoryQueues.set(key,action.catch(()=>{}));return action;}
 async reconcileTarget(m){
  if(m.finishIntent)return;const head=await str(m.repo,['rev-parse',m.targetRef]);if(head===m.targetHead)return;
  const known=new Map();for(const work of this.store.state?.works||[]){const other=await this.readManifest(work.id);if(other?.repo===m.repo&&other.targetRef===m.targetRef&&other.finishIntent?.status==='integrated')known.set(other.finishIntent.commit,other);}
  let cursor=head;const chain=[];while(cursor!==m.targetHead){const other=known.get(cursor);if(!other)fail('HEAD_DRIFT','目标分支有非受管提交，未自动猜测合入');chain.push(other);cursor=other.targetHead;if(chain.length>known.size)fail('HEAD_DRIFT','受管提交证明链无效');}
  const changed=new Set(await gitRecords(m.repo,['diff','--name-only','-z',m.targetHead,head]));if(m.candidate?.files.some(rel=>changed.has(rel)))fail('TARGET_OVERLAP','其他工作修改了同一文件，请核对候选');
  m.targetHistory??=[];m.targetHistory.push({from:m.targetHead,to:head,managedWorks:chain.map(row=>row.workId)});m.targetHead=head;await this.save(m);
 }
 async identity(m,{target=true,worker=true}={}){
  if(worker&&this.io.directoryIdentity){if(!m.workerDirectoryIdentity)fail('IDENTITY_CHANGED','执行目录缺少已记录的原生身份');await this.io.directoryIdentity(m.directory,m.workerDirectoryIdentity);}
  if(worker){const directory=await fs.lstat(m.directory),pointer=await fs.lstat(path.join(m.directory,'.git'));if(directory.isSymbolicLink()||!directory.isDirectory()||pointer.isSymbolicLink()||!pointer.isFile()||await fs.realpath(m.directory)!==m.directory)fail('IDENTITY_CHANGED','执行目录或Git指针被替换');}
  const repo=await repository(m.repo);for(const key of ['repo','gitDir','commonDir','targetRef'])if(repo[key]!==m[key])fail('IDENTITY_CHANGED','仓库身份或目标分支变化：'+key);
  if(target&&repo.targetHead!==m.targetHead&&repo.targetHead!==m.finishIntent?.commit)fail('HEAD_DRIFT','目标HEAD已变化；请保留候选并核对');
  if(worker){if((await read(path.join(m.directory,'.git')))?.toString()!==m.gitPointer)fail('IDENTITY_CHANGED','Worker Git指针变化');
   if(await fs.realpath(await str(m.directory,['rev-parse','--absolute-git-dir']))!==m.workerGitDir||await fs.realpath(path.resolve(m.directory,await str(m.directory,['rev-parse','--git-common-dir'])))!==m.commonDir||await str(m.directory,['symbolic-ref','HEAD'])!==m.branchRef)fail('IDENTITY_CHANGED','Worker Git身份变化');
   const registered=await gitRecords(m.repo,['worktree','list','--porcelain','-z']);if(!registered.some(row=>row.startsWith('worktree ')&&path.resolve(row.slice(9))===m.directory)||!registered.includes('branch '+m.branchRef))fail('IDENTITY_CHANGED','受管worktree注册变化');
   if(await str(m.repo,['rev-parse',m.branchRef])!==(m.candidate?.commit||m.inputCommit||m.baseCommit))fail('WORKER_REF_CHANGED','Worker分支被外部修改');
   const reverse=(await read(path.join(m.workerGitDir,'gitdir')))?.toString().trim();if(!reverse||path.resolve(reverse)!==path.join(m.directory,'.git'))fail('IDENTITY_CHANGED','Worker反向注册变化');
  }return repo;
 }
 async blob(cwd,bytes){return (await runGit(cwd,['hash-object','-w','--no-filters','--stdin'],{env:gitEnv(),input:Readable.from([bytes])})).toString().trim();}
 // 全量树捕获（已跟踪∪未忽略未跟踪∪显式声明）：只写临时索引与树对象，
 // 不建提交、不动任何ref。快照/漂移检测共用。
 async captureTree(m,root,parent,explicitFiles=[]){
  const index=path.join(this.store.root,'evidence','index-'+randomUUID()),env={GIT_INDEX_FILE:index};await this.io.ensureDirectory(path.dirname(index));
  try{
   await git(m.repo,['read-tree',parent],env);
   const tracked=await gitEntries(m.repo,['ls-tree','-r','-z',parent]),explicit=new Set(explicitFiles.map(rel=>workPath(rel))),selected=new Set([...tracked.keys(),...await gitRecords(root,['ls-files','-co','--exclude-standard','-z']),...explicit]),files={},batch=[],rows=[],format=await str(m.repo,['rev-parse','--show-object-format']);
   const flush=async()=>{if(!batch.length)return;const captured=await blobFiles(m.repo,root,batch,tracked,format,{filesystem:this.filesystem});for(const rel of batch){const file=captured.get(rel);if(file){files[rel]=file;const old=tracked.get(rel);if(old?.[0]===file.mode&&old?.[2]===file.oid)continue;rows.push({rel,...file});}else if(tracked.has(rel))rows.push({rel,oid:null});}batch.length=0;};
   for(const rel of [...selected].sort()){
    if(!explicit.has(rel)){try{capturePath(rel);}catch{continue;}}
    // Leave read-tree's original mode and OID intact even without a checkout.
    if(atGitlink(tracked,rel)){
     if(explicit.has(rel))fail('PATH_REJECTED','不能发布 Git 子模块或其内部文件：'+rel);
     continue;
    }
    if(explicit.has(rel)&&!tracked.has(rel)&&!await this.files.inspectFile(root,rel))fail('ARTIFACT_UNAVAILABLE','声明的交付文件不存在：'+rel);
    batch.push(rel);if(batch.length===16)await flush();
   }
   await flush();await updateIndexRows(m.repo,index,rows);
   const tree=await str(m.repo,['write-tree'],env);return {tree,files};
  }finally{await fs.rm(index,{force:true});}
 }
 async snapshot(m,root,parent,label,explicitFiles=[]){
  const {tree,files}=await this.captureTree(m,root,parent,explicitFiles);
  const commit=await commitTree(m.repo,tree,[parent],label,path.dirname(this.manifest(m.workId)));
  return {tree,commit,files};
 }
 // 审校漂移检测（接受门）：当前执行目录全量树 vs 冻结候选树。新增/删除/
 // 改名/内容变化/未发布提交都判为漂移。回执有候选树但执行身份不可核对时
 // 返回null（fail-closed由调用方处理），绝不把未核实当作干净。
 async reviewDrift(work,candidateTree){
  if(!candidateTree)return null;
  return this.locked(work.id,async()=>{
   const m=await this.readManifest(work.id);
   if(!m?.repo||!m.directory||!m.inputCommit)return null;
   const {tree}=await this.captureTree(m,m.directory,m.inputCommit,m.candidate?.explicitFiles||[]);
   return tree!==candidateTree;
  });
 }
 async prepare(id){return this.locked(id,()=>this.repositoryLocked(()=>this.prepareInner(id)));}
 async installInitialIndex(targetIndex,source){
  if(this.io.initializeIndex)return this.io.initializeIndex(targetIndex,source);
  const lock=targetIndex+'.lock',h=await fs.open(lock,'wx',0o600);
  try{if(await fs.stat(targetIndex).catch(()=>null))fail('INDEX_CHANGED','初始化期间索引出现，未覆盖');await copyToHandle(source,h);await platformPersistence.syncFileHandle(h);await h.close();await fs.rename(lock,targetIndex);}
  catch(error){await h.close().catch(()=>{});await fs.rm(lock,{force:true});throw error;}
 }
 async initializeRepository(){
  const root=await fs.realpath(this.store.content);let top=await str(root,['rev-parse','--show-toplevel']).catch(()=>null);
  if(top&&await fs.realpath(top)!==root)fail('REPO_BOUNDARY','所选项目位于另一个仓库内，请选择仓库根目录');
  const evidence=path.join(this.store.root,'evidence');await this.io.ensureDirectory(evidence);
  const intentFile=path.join(evidence,'repository-init.json');
  if(!top){await this.io.writeJson(intentFile,{repo:root,created:true,status:'requested'});await git(root,['init','--initial-branch=main']);}
  const prior=await this.io.readJson(intentFile),existingHead=await str(root,['rev-parse','--verify','HEAD']).catch(()=>null);
  if(existingHead){if(prior?.status==='ready'&&prior.commit===existingHead&&(prior.created||prior.publishIndex)){const targetIndex=path.resolve(root,await str(root,['rev-parse','--git-path','index'])),saved=path.join(evidence,'initial.index');if(!await fs.stat(saved).catch(()=>null))fail('INIT_RECOVERY','初始索引恢复材料缺失');if(!await fs.stat(targetIndex).catch(()=>null)){await this.installInitialIndex(targetIndex,saved);}await this.io.writeJson(intentFile,{...prior,status:'complete'});}return;}
  const ref=await str(root,['symbolic-ref','HEAD']),index=path.join(evidence,'initial.index'),env={GIT_INDEX_FILE:index};
  const created=!top||prior?.created===true,targetIndex=path.resolve(root,await str(root,['rev-parse','--git-path','index'])),publishIndex=await this.indexDigest(targetIndex)===null;await this.io.writeJson(intentFile,{repo:root,ref,created,publishIndex,status:'baseline-requested'});await git(root,['read-tree','--empty'],env);
  const batch=[],rows=[],format=await str(root,['rev-parse','--show-object-format']);const flush=async()=>{if(!batch.length)return;const captured=await blobFiles(root,root,batch,new Map(),format,{filesystem:this.filesystem});for(const [rel,file] of captured)if(file)rows.push({rel,...file});batch.length=0;};
  for(const rel of await gitRecords(root,['ls-files','-co','--exclude-standard','-z'])){try{capturePath(rel);}catch{continue;}batch.push(rel);if(batch.length===16)await flush();}await flush();await updateIndexRows(root,index,rows);
  const tree=await str(root,['write-tree'],env),commit=await commitTree(root,tree,[],'Nozeli project baseline',evidence);await this.io.writeJson(intentFile,{repo:root,ref,commit,created,publishIndex,status:'ready'});
  await git(root,['update-ref',ref,commit,'0'.repeat(commit.length)]);
  if(publishIndex){await this.installInitialIndex(targetIndex,index);}
  await this.io.writeJson(intentFile,{repo:root,ref,commit,status:'complete'});await fs.rm(index,{force:true});
 }
 async prepareInner(id){
  await this.store.storage.requireOnline(this.store.projectId);
  assertGitDirectory(this.store.content);
  assertGitDirectory(this.directory(id),{worktree:true});
  await qualifyWorktreePaths(this.store.content,this.directory(id));
  let m=await this.readManifest(id);
 if(m?.schema>=2&&m.preparation==='complete'){await this.reconcilePublication(m);await this.reconcileFreeze(m);await this.identity(m,{target:false});await this.reconcileDocument(m);await this.provisionDependencies(m);await this.save(m);return m;}
  if(!m||m.schema<2){
   await this.initializeRepository();const legacy=m,dir=this.directory(id),repo=await repository(this.store.content),branchRef='refs/heads/nozeli/work-'+id+'-'+randomUUID();
   const exists=await fs.lstat(dir).catch(()=>null);if(exists&&!legacy)fail('BASELINE_MISSING','执行目录已有内容但缺少基线，已保留');
   m={schema:2,workId:id,...repo,directory:dir,branchRef,baseCommit:repo.targetHead,preparation:'requested',legacy:legacy?{manifest:legacy,directory:dir+'.legacy-'+randomUUID()}:undefined};await this.save(m);
  }
  if(m.preparation==='requested'){
   await this.identity(m,{worker:false});
   if(m.legacy&&!await fs.lstat(m.legacy.directory).catch(()=>null))await fs.rename(m.directory,m.legacy.directory);
   if(!await read(path.join(m.directory,'.git'))){await qualifyWorktreePaths(m.repo,m.directory);await this.io.ensureDirectory(path.dirname(m.directory));const exists=await str(m.repo,['rev-parse','--verify',m.branchRef]).catch(()=>null);if(exists&&exists!==m.baseCommit)fail('WORKER_REF_CHANGED','准备中的分支已变化');await git(m.repo,['worktree','add',...(exists?[]:['-b',m.branchRef.slice(11)]),m.directory,exists?m.branchRef:m.baseCommit]);}
   m.gitPointer=(await fs.readFile(path.join(m.directory,'.git'))).toString();m.workerGitDir=await fs.realpath(await str(m.directory,['rev-parse','--absolute-git-dir']));if(this.io.directoryIdentity){m.workerDirectoryIdentity=await this.io.directoryIdentity(m.directory);m.persistenceQualification=this.io.qualification;}m.preparation='registered';await this.save(m);
  }
  if(m.preparation==='registered'){
   await this.identity(m);const input=await this.snapshot(m,m.repo,m.baseCommit,'Nozeli input baseline');m.inputCommit=input.commit;m.inputTree=input.tree;m.files=input.files;m.inputProvenance={kind:'disk',head:m.baseCommit,at:new Date().toISOString(),indexDigest:await this.indexDigest(m.index)};m.preparation='input-frozen';await this.save(m);
  }
  if(m.preparation==='input-frozen'){
   if((await read(path.join(m.directory,'.git')))?.toString()!==m.gitPointer)fail('IDENTITY_CHANGED','执行目录Git指针变化');
   const head=await str(m.repo,['rev-parse',m.branchRef]);if(![m.baseCommit,m.inputCommit].includes(head))fail('WORKER_REF_CHANGED','准备中的分支变化');
   await git(m.directory,['reset','--hard',m.inputCommit]);m.preparation='input-installed';await this.save(m);
  }
  await this.provisionDependencies(m);
  if(m.preparation==='input-installed'&&m.legacy){
   const source=m.legacy.directory,selected=new Set(Object.keys(m.legacy.manifest.files||{}));
   const visit=async(dir,rel='')=>{for(const row of await fs.readdir(dir,{withFileTypes:true})){const name=rel?rel+'/'+row.name:row.name;workPath(name);if(row.isDirectory())await visit(path.join(dir,row.name),name);else{if(!row.isFile()||row.isSymbolicLink())fail('LEGACY_UNSAFE','旧候选含特殊文件，已保留：'+name);selected.add(name);}}};await visit(source);
   for(const rel of selected){workPath(rel);const file=await blobFile(m.repo,source,rel,{filesystem:this.filesystem}),before=await this.files.inspectFile(m.directory,rel);await this.installFile({...m,repo:m.directory},{rel,before:before?.digest??null,after:file?.digest??null,mode:file?.mode??null,oid:file?.oid??null},false);}m.legacy.importedPaths=[...selected];
  }
  m.preparation='complete';await this.save(m);return m;
 }
 // Worker依赖供给：被忽略的node_modules不随worktree迁移。源项目模块与冻结
 // 输入的package.json/package-lock.json字节一致时，向执行目录独立拷贝一份
 // （reflink优先，绝不符号链接到可写源端）；已有模块一律保留。缺失/不匹配
 // 把可读原因记入manifest.dependencies，绝不伪造依赖可用。
 reconcileDependencies(id){
  return this.locked(id,async()=>{
   await this.store.storage.requireOnline(this.store.projectId);
   const m=await this.readManifest(id);if(!m?.files||!m.inputCommit)fail('WORKER_MISSING','没有可协调的冻结执行清单');
   await this.identity(m,{target:false});await this.provisionDependencies(m,{reconcile:true});return m.dependencies;
  });
 }
 async provisionDependencies(m,{reconcile=false}={}){
  if(!m||!m.files)return null;
  const journal=this.filesystem.provisioning?.durable?{
   read:async key=>structuredClone(m.provisioning?.operations?.[key]??null),
   pending:async()=>structuredClone(Object.values(m.provisioning?.operations??{}).filter(row=>row.phase!=='done')),
   write:async(key,value)=>{
    const previous=m.provisioning;
    m.provisioning={schema:1,operations:{...previous?.operations,[key]:value}};
    try{if(Buffer.byteLength(JSON.stringify(m,null,2))>16*1024*1024)fail('EXECUTION_EVIDENCE_LIMIT','供给恢复清单超出16MiB界限，已保留现场');await this.save(m);}
    catch(error){m.provisioning=previous;throw error;}
   },
  }:undefined;
  const report=await provisionWorktreeDependencies({workId:m.workId,sourceRoot:m.repo,worktreeRoot:m.directory,frozenFiles:m.files,previous:m.dependencies??null},{filesystem:this.filesystem,journal,reconcile});
  if(report!==m.dependencies){m.dependencies=report;await this.save(m);}
  return report;
 }
 async reconcileFreeze(m){if(!m.freezeIntent)return;const head=await str(m.repo,['rev-parse',m.branchRef]);if(head===m.freezeIntent.commit){m.candidate=m.freezeIntent.candidate;delete m.freezeIntent;await this.save(m);}else if(head===m.freezeIntent.before){await git(m.repo,['update-ref',m.branchRef,m.freezeIntent.commit,head]);m.candidate=m.freezeIntent.candidate;delete m.freezeIntent;await this.save(m);}else fail('WORKER_REF_CHANGED','冻结意图与分支不一致');}
 async reconcileDocument(m){
  const intent=m.documentIntent;if(!intent)return;workPath(intent.value.relPath);const digest=byteDigest(await this.files.safeBytes(m.directory,intent.value.relPath));
  const cleanup=async()=>{if(intent.kind==='versioned')return;const rel=path.relative(m.directory,intent.temp).split(path.sep).join('/');workPath(rel);if(path.posix.dirname(rel)!==path.posix.dirname(intent.value.relPath))fail('DOCUMENT_RECOVERY','编辑临时文件路径不属于原目录');const parent=await this.files.openWriteParent(m.directory,rel);try{await parent.remove(path.posix.basename(rel));}finally{await parent.close();}};
  if(digest===intent.value.digest){m.documentCalls??={};if(intent.callId)m.documentCalls[intent.callId]={fingerprint:intent.fingerprint,value:intent.value};await cleanup();delete m.documentIntent;await this.save(m);}
  else if(digest===intent.value.beforeDigest){await cleanup();delete m.documentIntent;await this.save(m);}
  else fail('DOCUMENT_RECOVERY','执行文件与持久化编辑意图不一致，已保留现场');
 }
 async publicationCommitted(intent){
  const row=await this.store.storage.getProject(this.store.projectId,'managed_receipts',intent.receiptId);if(!row)return false;
  if(row.workId!==intent.workId||row.revision!==intent.candidate.revision||row.snapshot?.candidate?.commit!==intent.candidate.commit)fail('PUBLICATION_RECOVERY_HELD','报告提交身份冲突');return true;
 }
 async restorePublication(m,intent,committed){
  const head=await str(m.repo,['rev-parse',m.branchRef]),desired=committed?intent.candidate.commit:intent.before;
  if(head!==desired){const expected=committed?intent.before:intent.candidate.commit;if(head!==expected)fail('PUBLICATION_RECOVERY_HELD','候选分支已变化；保留报告提交意图');await git(m.repo,['update-ref',m.branchRef,desired,expected]);}
  if(committed)m.candidate=intent.candidate;else if(intent.previousCandidate)m.candidate=intent.previousCandidate;else delete m.candidate;
  delete m.publicationIntent;try{await this.save(m);}catch(error){m.publicationIntent=intent;throw error;}
 }
 async reconcilePublication(m){if(!m.publicationIntent)return;const intent=m.publicationIntent;await this.identity(m,{target:false,worker:false});await this.restorePublication(m,intent,await this.publicationCommitted(intent));}
 async publish(work,job,isActive=()=>true,retainCandidate=null,{receiptId,explicitFiles=[]}={}){return this.locked(work.id,async()=>{
  const m=await this.prepareInner(work.id);await this.identity(m,{target:false});if(!isActive())fail('WORK_STOPPED','工作已停止');
  const candidate=await this.snapshot(m,m.directory,m.inputCommit,'Nozeli Worker checkpoint '+work.id,explicitFiles);candidate.explicitFiles=[...new Set(explicitFiles)];candidate.revision=work.revision;candidate.jobId=job?.id;
  candidate.fileDigests=Object.fromEntries(Object.entries(candidate.files).map(([rel,file])=>[rel,file.digest]));
  candidate.files=await gitRecords(m.repo,['diff-tree','--no-commit-id','--name-only','-r','-z',m.inputCommit,candidate.commit]);
  if(receiptId){
   const intent={receiptId,workId:work.id,before:m.candidate?.commit||m.inputCommit,previousCandidate:structuredClone(m.candidate||null),candidate};m.publicationIntent=intent;await this.save(m);
   try{await git(m.repo,['update-ref',m.branchRef,candidate.commit,intent.before]);m.candidate=candidate;await this.save(m);if(!isActive())fail('WORK_STOPPED','工作已停止');const retained=retainCandidate?await retainCandidate(m,candidate):null;await this.restorePublication(m,intent,true);return {applied:[],conflicts:[],candidate,...(retained?{changeSet:retained}:{})};}
   catch(error){let committed;try{committed=await this.publicationCommitted(intent);if(!committed)await this.restorePublication(m,intent,false);}catch(recoveryError){throw Object.assign(new AggregateError([error,recoveryError],'报告提交无法确认；保留候选和恢复意图'),{code:'PUBLICATION_RECOVERY_HELD'});}if(committed)throw Object.assign(new Error('报告已持久化但候选提交收尾失败；保留恢复意图',{cause:error}),{code:'PUBLICATION_COMMIT_UNKNOWN'});throw error;}
  }
  m.freezeIntent={commit:candidate.commit,before:m.candidate?.commit||m.inputCommit,candidate};await this.save(m);
  await git(m.repo,['update-ref',m.branchRef,candidate.commit,m.freezeIntent.before]);m.candidate=candidate;delete m.freezeIntent;await this.save(m);const retained=retainCandidate?await retainCandidate(m,candidate):null;return {applied:[],conflicts:[],candidate,...(retained?{changeSet:retained}:{})};
 });}
 // ── 人工审校（managed.review）：不可变版本读取 + 受控worktree写入 ──────────
 // 基线=候选的父提交（即Worker输入基线inputCommit）；候选=冻结发布提交。
 // 读取只走Git对象，正文与发布快照摘要一致，永不把live磁盘当作版本。
 async reviewSnapshot(m,receipt){
  if(!m?.repo)fail('CANDIDATE_REQUIRED','缺少冻结候选，无法审校');
  // 历史读取以回执冻结的候选提交为准：不随当前候选/后续发布漂移，worktree
  // 清理后对象仍在主仓库，读取身份稳定。
  const candidateCommit=receipt?.snapshot?.candidate?.commit||m.candidate?.commit;
  if(!candidateCommit)fail('CANDIDATE_REQUIRED','缺少冻结候选，无法审校');
  const baselineCommit=await str(m.repo,['rev-parse','--verify',candidateCommit+'^']);
  const treeOf=async commit=>gitEntries(m.repo,['ls-tree','-r','-l','-z',commit]);
  const [base,cand]=await Promise.all([treeOf(baselineCommit),treeOf(candidateCommit)]);
  const changed=await gitRecords(m.repo,['diff-tree','--no-commit-id','--name-only','-r','-z',baselineCommit,candidateCommit]);
  const rels=[...new Set([...changed,...(receipt?.snapshot?.files||[]).map(f=>f.relPath)])].filter(rel=>base.has(rel)||cand.has(rel)).sort();
  const digestBlob=async row=>row?blobDigest(m.repo,row[2]):null;
  const out=[];
  for(const rel of rels){
   const b=base.get(rel),c=cand.get(rel);
   out.push({relPath:rel,baselineDigest:await digestBlob(b),candidateDigest:await digestBlob(c),baselineMode:b?b[0]:null,candidateMode:c?c[0]:null,baselineSize:b?Number(b[3]):null,candidateSize:c?Number(c[3]):null});
  }
  return {baselineCommit,candidateCommit,targetRef:m.targetRef??null,files:out};
 }
 async reviewBlob(m,commit,relPath){
  workPath(relPath);const row=(await gitEntries(m.repo,['ls-tree','-r','-l','-z',commit,'--',relPath])).get(relPath);
  if(!row||Number(row[3])>2*1024*1024)return null;
  return runGit(m.repo,['cat-file','blob',row[2]],{env:gitEnv(),maxBuffer:2*1024*1024});
 }
 // 受控应用人工草稿：先验证整个计划（任一文件drift即整体拒绝，零写入），
 // 再逐文件写入——文件边界openWriteParent逐级O_NOFOLLOW固定父目录（父目录
 // 不可被换成symlink逃逸），原子temp+sync+rename+复核，残留temp始终清理。
 async applyReviewedFiles(m,plan){
  if(!plan||!plan.length)return;
  const steps=[];
  for(const item of plan){
   workPath(item.relPath);
   this.files.validateWritePath(item.relPath);
   let captured;
   try{captured=await this.files.inspectFile(m.directory,item.relPath);}
   catch(error){fail('WORKTREE_DRIFT','执行文件不可安全读取：'+item.relPath);}
   const current=captured?.digest??null;
   if(current!==item.toDigest&&current!==item.fromDigest)fail('WORKTREE_DRIFT','执行目录与冻结候选不一致，未写入人工审校：'+item.relPath);
   steps.push({item,captured,current});
  }
  const versionedPublished=[];
  for(const {item,captured,current} of steps){
   if(current===item.toDigest)continue;   // 幂等重放
   if(this.filesystem.capabilities?.versionedWrite===true){
    let published=false;
    try{
     await this.files.writeVersioned(m.directory,item.relPath,item.bytes,{expectedSha256:captured?.digest??null,expectedNewSha256:item.toDigest});published=true;
     versionedPublished.push({relPath:item.relPath,candidateDigest:item.toDigest});
     if((await this.files.inspectFile(m.directory,item.relPath))?.digest!==item.toDigest)fail('WORKTREE_DRIFT','人工审校写入校验失败：'+item.relPath);
    }catch(error){
     if(error.committed&&!published)versionedPublished.push({relPath:item.relPath,candidateDigest:item.toDigest});
     if(versionedPublished.length){error.committed=true;error.durability='uncertain';error.appliedFiles=[...versionedPublished];}
     if(error.code==='FS_VERSION_CONFLICT'){error.code='WORKTREE_DRIFT';error.message='执行文件在版本化发布前变化：'+item.relPath;}
     throw error;
    }
    continue;
   }
   const parent=await this.files.openWriteParent(m.directory,item.relPath);
   const tempName=path.posix.basename(item.relPath)+'.nozeli-review-'+randomUUID();
   try{
    const handle=await parent.openExclusive(tempName,{mode:captured?parseInt(captured.mode,8)&0o777:0o644});
    try{await handle.writeFile(item.bytes);await platformPersistence.syncFileHandle(handle);}finally{await handle.close();}
    if((await this.files.inspectFile(m.directory,item.relPath))?.digest!==captured?.digest)fail('WORKTREE_DRIFT','写入期间执行文件变化：'+item.relPath);
    await parent.renameOver(tempName,path.posix.basename(item.relPath));
    if((await this.files.inspectFile(m.directory,item.relPath))?.digest!==item.toDigest)fail('WORKTREE_DRIFT','人工审校写入校验失败：'+item.relPath);
   }finally{await parent.remove(tempName);await parent.close();}
  }
 }
 async refresh(){fail('INPUT_FROZEN','输入基线已冻结；继续工作会保留原工作目录，不自动覆盖Worker文件');}
 async documentOperation({work,op,arguments:a,callId,isActive=()=>true}){return this.locked(work.id,async()=>{try{
  const m=await this.prepareInner(work.id);await this.identity(m,{target:false});
  const fingerprint=byteDigest(Buffer.from(JSON.stringify({threadId:work.threadId,op,arguments:a}))),prior=m.documentCalls?.[callId];if(op!=='read'&&prior){if(prior.fingerprint!==fingerprint)fail('CONFLICT','调用标识已用于不同编辑');return {ok:true,continueTurn:true,value:{...prior.value,duplicate:true}};}
  if(op==='read'){const rel=workPath(a.relPath);let bytes=await this.files.safeBytes(m.directory,rel),source='worktree';if(bytes===null){let excluded=false;try{capturePath(rel);}catch{excluded=true;}if(excluded){bytes=await this.files.safeBytes(m.repo,rel);if(bytes!==null)source='project-source';}}const text=documentText(bytes),digest=byteDigest(bytes),handle=source==='worktree'?randomUUID():null;if(handle)this.handles.set(handle,{workId:work.id,threadId:work.threadId,rel,digest});return {ok:true,readOnly:true,continueTurn:true,value:{relPath:rel,text,digest,version:{digest},readHandle:handle,provenance:{kind:source,root:source==='worktree'?m.directory:m.repo,frozen:false},editable:!!handle}};}
  const h=this.handles.get(a.readHandle);if(!h||h.workId!==work.id||h.threadId!==work.threadId)fail('READ_HANDLE_REJECTED','需要当前Worker的读取凭据');
  const before=await this.files.safeBytes(m.directory,h.rel);if(byteDigest(before)!==h.digest)fail('STALE_VERSION','执行文件已变化，请重新读取');
  // Same model contract as the frontdesk: quote exact text, host resolves offsets.
  const original=documentText(before),{edits}=resolveTextReplacements(original,a.replacements);
  const ordered=edits.sort((x,y)=>y.from-x.from);
  let text=original;for(const e of ordered){if(Buffer.byteLength(text)-Buffer.byteLength(text.slice(e.from,e.to))+Buffer.byteLength(e.insert)>TEXT_MAX_BYTES)fail('TEXT_LIMIT','文档编辑超过32MiB文本边界');text=text.slice(0,e.from)+e.insert+text.slice(e.to);}
  if(!isActive())fail('WORK_STOPPED','工作已停止');
  if(this.filesystem.capabilities?.versionedWrite===true){
   const bytes=Buffer.from(text),value={relPath:h.rel,beforeDigest:h.digest,digest:byteDigest(bytes),eventId:callId,version:{digest:byteDigest(bytes)}};
   m.documentIntent={kind:'versioned',callId,fingerprint,value};await this.save(m);
   if(!isActive())fail('WORK_STOPPED','工作已停止');
   await this.files.writeVersioned(m.directory,h.rel,bytes,{expectedSha256:h.digest,expectedNewSha256:value.digest});
   if((await this.files.inspectFile(m.directory,h.rel))?.digest!==value.digest)fail('DOCUMENT_RECOVERY','已发布编辑的版本待核对，保留原意图');
   m.documentCalls??={};if(callId)m.documentCalls[callId]={fingerprint,value};delete m.documentIntent;await this.save(m);this.handles.delete(a.readHandle);
   return {ok:true,continueTurn:true,value};
  }
  const parent=await this.files.openWriteParent(m.directory,h.rel),name=path.posix.basename(h.rel),tempName=name+'.'+randomUUID();
  try{const captured=await this.files.readSafeBytes(m.directory,h.rel);if(byteDigest(captured?.bytes??null)!==h.digest)fail('STALE_VERSION','文件已变化');await parent.writeExclusive(tempName,text,{mode:captured?parseInt(captured.mode,8)&0o777:0o644});if(!isActive())fail('WORK_STOPPED','工作已停止');if(byteDigest(await this.files.safeBytes(m.directory,h.rel))!==h.digest)fail('STALE_VERSION','文件已变化');const value={relPath:h.rel,beforeDigest:h.digest,digest:byteDigest(Buffer.from(text)),eventId:callId,version:{digest:byteDigest(Buffer.from(text))}};m.documentIntent={callId,fingerprint,value,temp:path.join(m.directory,path.posix.dirname(h.rel),tempName),file:path.join(m.directory,h.rel)};await this.save(m);if(!isActive())fail('WORK_STOPPED','工作已停止');if(byteDigest(await this.files.safeBytes(m.directory,h.rel))!==h.digest)fail('STALE_VERSION','文件已变化');await parent.renameOver(tempName,name);m.documentCalls??={};if(callId)m.documentCalls[callId]={fingerprint,value};delete m.documentIntent;await this.save(m);this.handles.delete(a.readHandle);return {ok:true,continueTurn:true,value};}finally{await parent.remove(tempName);await parent.close();}
 }catch(e){return {ok:false,continueTurn:true,error:{code:e.code||'DOCUMENT_FAILED',message:e.message}};}});}
 async finish(work,{decision,reportPersisted,isActive=()=>false,validateAcceptance,reviewed=null,mergeAuthorization=null}={}){return this.locked(work.id,()=>this.repositoryLocked(async()=>{
  await this.store.storage.requireOnline(this.store.projectId);
  if(!['accept','discard'].includes(decision))fail('DECISION_REQUIRED','需要用户明确选择接受或放弃');if(!reportPersisted)fail('REPORT_REQUIRED','报告必须先持久化');if(isActive())fail('WORK_ACTIVE','必须先停止Worker');
  let m=await this.readManifest(work.id);
  if(!m&&decision==='discard'&&work.revision===0&&!await fs.lstat(this.directory(work.id)).catch(e=>{if(e.code==='ENOENT')return null;throw e;})){
   const refs=await str(this.store.content,['for-each-ref','--format=%(refname)','refs/heads/nozeli/work-'+work.id+'-']).catch(()=>null);if(refs)fail('OWNERSHIP_UNKNOWN','未启动工作仍有分支，保留资源待核对');
   m={schema:2,workId:work.id,preparation:'never-started',directory:this.directory(work.id),finishIntent:{decision,status:'authorized'},receipt:{status:'discarded',cleaned:true,reason:'never-started'}};await this.save(m);return m.receipt;
  }
  if(!m||m.schema<2)fail('LEGACY_DISPOSITION','旧执行副本必须先安全迁移并发布候选；旧force不授权删除');
  if(m.receipt){if(m.receipt.status!==(decision==='accept'?'merged':'discarded'))fail('DECISION_CHANGED','已完成的用户决定不可更改');return m.receipt;}
  if(m.finishIntent&&m.finishIntent.decision!==decision)fail('DECISION_CHANGED','已保存的用户决定不可更改');
  if(decision==='accept'&&!m.cleanupStarted)await this.reconcileTarget(m);
  if(!m.cleanupStarted)await this.identity(m,{target:decision==='accept'});
  if(decision==='accept'){if(validateAcceptance)await validateAcceptance(work,[...new Set([...(m.candidate?.files||[]),...(reviewed?.files||[]).map(f=>f.relPath)])]);if(!m.cleanupStarted){const current=await this.snapshot(m,m.directory,m.inputCommit,'Nozeli acceptance verification',m.candidate?.explicitFiles||[]);if(current.tree!==m.candidate?.tree)fail('UNPUBLISHED_CHANGES','执行目录有报告后变更，必须先发布当前候选');}await this.integrate(m,work,reviewed,mergeAuthorization);}
  else if(!m.finishIntent){m.finishIntent={decision:'discard',status:'authorized',at:new Date().toISOString()};await this.save(m);}
  if(isActive())fail('WORK_ACTIVE','Worker仍在运行，未清理');
  m.cleanupStarted=true;await this.save(m);await this.removeOwned(m);
  m.receipt={status:decision==='accept'?'merged':'discarded',cleaned:true,...(decision==='accept'?{commit:m.finishIntent.commit,files:m.finishIntent.files.map(f=>f.rel),operations:m.finishIntent.files.map(f=>({relPath:f.rel,beforeDigest:f.before,afterDigest:f.after,workId:work.id,commit:m.finishIntent.commit}))}:{})};await this.save(m);return m.receipt;
 }));}
 async integrate(m,work,reviewed=null,mergeAuthorization=null){
  if(!m.candidate||m.candidate.revision!==work.revision)fail('CANDIDATE_REQUIRED','缺少当前版本的冻结候选');
  // 结构化合入授权门（取代旧的原始文本永久veto）：接受路径强制要求与决定
  // 同事务落账的完整类型化授权——精确候选/审校版本令牌/objectId/仓库/
  // commonDir/目标ref/targetHead，缺字段或null不允许跳过（无授权不合入）；
  // never-commit覆盖未批准时零写入阻断；身份不匹配（含篡改）拒绝。
  if(!mergeAuthorization||typeof mergeAuthorization!=='object'||Array.isArray(mergeAuthorization))fail('MERGE_AUTHORIZATION_REQUIRED','缺少与接受决定同事务落账的合入授权；不合入，资源保留');
  if(mergeAuthorization.consentRequired&&mergeAuthorization.consent?.status!=='approved')fail('MERGE_CONSENT_REQUIRED','此工作带有明确的“不提交Git”约束；本地合入需在专门待办中一次性批准（绑定当前候选），原请求未改写');
  {
   const exact={workId:work.id,revision:work.revision,objectId:work.result?.objectId??null,candidateCommit:m.candidate.commit,reviewVersion:reviewed?.version??null,repo:m.repo,commonDir:m.commonDir,targetRef:m.targetRef};
   for(const [key,value] of Object.entries(exact)){
    const bound=mergeAuthorization[key];
    if(key==='reviewVersion'){if(bound!==value)fail('MERGE_AUTHORIZATION_STALE','合入授权审校版本令牌与当前人工版本集不一致；未合入，保留现场待核对');continue;}
    if(key==='revision'){if(!Number.isSafeInteger(bound)||bound!==value)fail('MERGE_AUTHORIZATION_STALE','合入授权与当前候选不一致（revision无效）；未合入，保留现场待核对');continue;}
    if(typeof bound!=='string'||!bound||bound!==value)fail('MERGE_AUTHORIZATION_STALE','合入授权与当前候选不一致（'+key+(bound==null?'缺失':typeof bound!=='string'?'类型错误':'不匹配')+'）；未合入，保留现场待核对');
   }
   // targetHead：接受时绑定。之后目标分支的受管推进（reconcileTarget已验证的
   // 其他工作整合链，receipt chain）是唯一允许的合法漂移——沿m.targetHistory
   // 从授权head逐步可证推进到当前head才放行；任何不可证漂移拒绝。
   if(mergeAuthorization.targetHead!==m.targetHead){
    let cursor=mergeAuthorization.targetHead,guard=0;
    if(typeof cursor==='string'&&cursor){
     let advanced=true;
     while(cursor!==m.targetHead&&advanced&&guard++<=((m.targetHistory||[]).length)){
      advanced=false;
      for(const step of m.targetHistory||[])if(step.from===cursor){cursor=step.to;advanced=true;break;}
     }
    }
    if(cursor!==m.targetHead)fail('MERGE_AUTHORIZATION_STALE','合入授权targetHead与当前目标不符且无受管推进链可证；未合入，保留现场待核对');
   }
   m.mergeAuthorization??=structuredClone(mergeAuthorization);await this.save(m);
  }
  let intent=m.finishIntent;
  if(!intent){
   // 人工审校文件并入整合集合：未被Worker修改的候选文件也可被人工修订并合入。
   const reviewedFiles=reviewed&&Array.isArray(reviewed.files)?new Map(reviewed.files.map(f=>[f.relPath,f])):null;
   const files=[],base=await gitEntries(m.repo,['ls-tree','-r','-z',m.baseCommit]),input=await gitEntries(m.repo,['ls-tree','-r','-z',m.inputCommit]),candidate=await gitEntries(m.repo,['ls-tree','-r','-z',m.candidate.commit]),staged=await gitEntries(m.repo,['ls-files','--stage','-z']);
   for(const rel of [...new Set([...m.candidate.files,...(reviewedFiles?[...reviewedFiles.keys()]:[])])]){workPath(rel);const b=base.get(rel),i=input.get(rel),c=candidate.get(rel),s=staged.get(rel);
    const attrs=names(await git(m.repo,['check-attr','-z','filter','working-tree-encoding','text','eol','--',rel]));for(let at=2;at<attrs.length;at+=3)if(!['unspecified','unset',''].includes(attrs[at]))fail('FILTER_UNSUPPORTED','受管文件有转换属性：'+rel);
    const reconciliation=reviewed?.reconciliation?.find(row=>row.relPath===rel);
    const approvedReconciliation=reconciliation&&reconciliation.candidateCommit===m.candidate.commit&&reconciliation.inputCommit===m.inputCommit&&reconciliation.targetHead===m.targetHead&&reviewedFiles?.has(rel);
    // Exact authorization above approves input -> candidate, not base -> candidate
    // or new disk edits. The real index must still match base; disk must match
    // frozen input (or the explicitly reconciled target) including its mode.
    if((s?.[0]??null)!==(b?.[0]??null)||(s?.[1]??null)!==(b?.[2]??null)||s&&s[2]!=='0')fail('USER_STAGED','Worker文件有用户暂存：'+rel);
    const captured=await this.files.inspectFile(m.repo,rel),before=approvedReconciliation?(captured?.digest??null):await blobDigest(m.repo,i?.[2]),after=await blobDigest(m.repo,c?.[2]);
    const beforeMode=approvedReconciliation?(captured?.mode??null):(i?.[0]??null);
    if((captured?.mode??null)!==beforeMode)fail('USER_DIRTY','Worker文件权限有用户修改：'+rel);
    if(approvedReconciliation&&before!==reconciliation.targetDigest)fail('USER_DIRTY','用户核对后的目标正文再次变化：'+rel);
    if((captured?.digest??null)!==before)fail('USER_DIRTY','Worker文件有用户修改：'+rel);
    if([b,i,c].some(row=>row&&!['100644','100755'].includes(row[0])))fail('PATH_REJECTED','受管文件不是普通Git文件：'+rel);
    const reviewedEntry=reviewedFiles?.get(rel)||null;
    const reconciledBlob=approvedReconciliation?await blobFile(m.repo,m.repo,rel,{filesystem:this.filesystem}):null;if(approvedReconciliation&&(reconciledBlob?.digest??null)!==before)fail('USER_DIRTY','用户核对后的目标正文再次变化：'+rel);
    files.push({rel,before,after:reviewedEntry?reviewedEntry.digest:after,beforeMode,beforeOid:approvedReconciliation?(reconciledBlob?.oid??null):(i?.[2]??null),mode:reviewedEntry?(reviewedEntry.mode??(c?.[0]||beforeMode)):(c?.[0]||beforeMode),oid:reviewedEntry?reviewedEntry.oid:c?.[2]||null});
   }
const directory=path.join(this.store.root,'evidence','integration-'+work.id);await this.io.ensureDirectory(directory);const beforeIndex=path.join(directory,'before.index');
   const indexAbsent=await this.indexDigest(m.index)===null;
   // A missing index is a valid Git state, not an empty baseline index. Preserve
   // absence for report-only acceptance; file deltas still require staged checks.
   if(!indexAbsent)await this.io.copyFile(m.index,beforeIndex);
   else if(files.length)fail('INDEX_CHANGED','主索引缺失，文件合入需先核实索引状态；原文件与候选保留');
   const index=path.join(directory,'tree.index'),env={GIT_INDEX_FILE:index};await git(m.repo,['read-tree',m.targetHead],env);
   await updateIndexRows(m.repo,index,files);const tree=await str(m.repo,['write-tree'],env);if(m.acceptancePreparation&&(m.acceptancePreparation.tree!==tree||m.acceptancePreparation.parent!==m.targetHead||m.acceptancePreparation.candidate!==m.candidate.commit))fail('HOOK_BASELINE_CHANGED','原钩子执行基线变化，已保留恢复现场');m.acceptancePreparation??={directory,tree,parent:m.targetHead,candidate:m.candidate.commit,status:'hooks-requested'};await this.save(m);const commit=files.length?await acceptanceCommit(m.repo,tree,m.targetHead,'Nozeli accepted Work '+work.id,directory,m.acceptancePreparation,async attempt=>{m.acceptancePreparation=attempt;await this.save(m);},{filesystem:this.filesystem}):m.targetHead;
   const afterIndex=path.join(directory,'after.index');if(!indexAbsent){await this.io.copyFile(beforeIndex,afterIndex);await updateIndexRows(m.repo,afterIndex,files);}
   intent={decision:'accept',status:'prepared',directory,commit,files,beforeIndexDigest:indexAbsent?null:await this.indexDigest(beforeIndex),afterIndexDigest:indexAbsent?null:await this.indexDigest(afterIndex),token:'nozeli:'+randomUUID()};m.finishIntent=intent;await this.save(m);
  }
  if(intent.status==='integrated')return;
  await this.identity(m);const currentIndex=await this.indexDigest(m.index);if(![intent.beforeIndexDigest,intent.afterIndexDigest].includes(currentIndex))fail('INDEX_CHANGED','用户索引已变化，保留恢复意图');
  const format=await str(m.repo,['rev-parse','--show-ref-format']).catch(()=>'files');if(!['files','--show-ref-format'].includes(format))fail('REF_FORMAT','仅支持Git files引用后端');
  const refFile=path.join(m.commonDir,m.targetRef),refLock=refFile+'.lock',lock=m.index+'.lock',headLock=m.headFile+'.lock',owned=[];let published=false,nativeLocks;
  try{
   if(this.io.acquireIntegrationLocks)nativeLocks=await this.io.acquireIntegrationLocks(m,intent,()=>this.save(m));
   else{await fs.mkdir(path.dirname(refFile),{recursive:true});for(const file of [refLock,lock,headLock]){const prior=await read(file);if(prior){const stat=await fs.lstat(file),saved=intent.locks?.[file];if(prior.toString()!==intent.token&&!(file===refLock&&prior.toString()===intent.commit+'\n'&&saved?.ino===stat.ino&&saved?.dev===stat.dev))fail('GIT_LOCKED','Git锁不属于本次整合：'+file);}else{const h=await fs.open(file,'wx',0o600);await h.writeFile(intent.token);await platformPersistence.syncFileHandle(h);const stat=await h.stat();intent.locks??={};intent.locks[file]={ino:stat.ino,dev:stat.dev};await h.close();}owned.push(file);}await this.save(m);}
   await this.identity(m);if(![intent.beforeIndexDigest,intent.afterIndexDigest].includes(await this.indexDigest(m.index)))fail('INDEX_CHANGED','加锁期间用户索引变化');
   const head=await str(m.repo,['rev-parse',m.targetRef]);if(head!==m.targetHead&&head!==intent.commit)fail('HEAD_DRIFT','目标分支变化');published=head===intent.commit;
   for(const f of intent.files){const disk=await this.files.inspectFile(m.repo,f.rel),digest=disk?.digest??null;if(digest!==f.before&&digest!==f.after)fail('SOURCE_CHANGED','文件在恢复/整合时变化：'+f.rel);if(disk&&![f.beforeMode,f.mode].includes(disk.mode))fail('SOURCE_CHANGED','文件权限在整合时变化：'+f.rel);}
   if(!published){intent.status='applying';await this.save(m);}
   for(const f of intent.files)await this.io.ensureDirectory(path.dirname(path.join(m.repo,f.rel)));
   for(const f of intent.files)await this.installFile(m,f,false);
   if(await this.indexDigest(m.index)===intent.beforeIndexDigest){if(intent.afterIndexDigest!==null){if(nativeLocks)await nativeLocks.installIndex(path.join(intent.directory,'after.index'),intent.beforeIndexDigest,intent.afterIndexDigest);else{const temp=m.index+'.nozeli-'+randomUUID();await fs.copyFile(path.join(intent.directory,'after.index'),temp);await fs.rename(temp,m.index);}}}else if(await this.indexDigest(m.index)!==intent.afterIndexDigest)fail('INDEX_CHANGED','发布后索引变化；未覆盖');
   if(!published){intent.status='files-installed';await this.save(m);if(nativeLocks)await nativeLocks.publishRef();else{const h=await fs.open(refLock,'r+');await h.truncate(0);await h.writeFile(intent.commit+'\n');await platformPersistence.syncFileHandle(h);await h.close();await fs.rename(refLock,refFile);await platformPersistence.syncDirectory(path.dirname(refFile));}published=true;}
   intent.status='ref-published';await this.save(m);intent.status='integrated';await this.save(m);
  }catch(error){
   // A cold intent may already describe installed files. Without every Git
   // lock, neither forward effects nor rollback are authorized by this attempt.
   if(this.io.acquireIntegrationLocks&&!nativeLocks){
    error.executionRecovery={workId:m.workId,status:intent.status,files:intent.files.map(file=>file.rel),locks:structuredClone(intent.locks??{})};throw error;
   }
   if(nativeLocks&&(error.committed||error.transactionOutcome==='unknown'||error.code==='EXECUTION_COMMIT_UNKNOWN')){
    intent.status='recovery-held';intent.error={code:error.code,message:error.message,committed:error.committed??false,durability:error.durability??null,transactionOutcome:error.transactionOutcome??null};
    try{await this.save(m);}catch(checkpoint){error.recoveryCheckpointError=checkpoint;}
    error.executionRecovery={workId:m.workId,status:intent.status,files:intent.files.map(file=>file.rel),locks:structuredClone(intent.locks??{})};throw error;
   }
   if(!published&&await str(m.repo,['rev-parse',m.targetRef]).catch(()=>null)===intent.commit)published=true;
   if(!published&&['applying','files-installed'].includes(intent.status)){
    try{for(const f of [...intent.files].reverse())await this.installFile(m,f,true);const digest=await this.indexDigest(m.index);if(digest===intent.afterIndexDigest){if(nativeLocks)await nativeLocks.installIndex(path.join(intent.directory,'before.index'),intent.afterIndexDigest,intent.beforeIndexDigest);else{const temp=m.index+'.rollback-'+randomUUID();await fs.copyFile(path.join(intent.directory,'before.index'),temp);await fs.rename(temp,m.index);}}else if(digest!==intent.beforeIndexDigest)fail('INDEX_CHANGED','回滚遇到外部索引变化');intent.status='prepared';await this.save(m);}catch(rollback){intent.status='rollback-blocked';intent.error=rollback.message;await this.save(m);throw Object.assign(Error('整合失败且回滚被外部变化阻止：'+rollback.message),{code:'ROLLBACK_BLOCKED'});}
   }throw error;
  }finally{if(nativeLocks)await nativeLocks.close({retain:['rollback-blocked','recovery-held'].includes(intent.status)});else if(intent.status!=='rollback-blocked')for(const file of owned){const bytes=await read(file);if(bytes?.toString()===intent.token||file===refLock&&bytes?.toString()===intent.commit+'\n'&&(await fs.lstat(file)).ino===intent.locks?.[file]?.ino)await fs.unlink(file);}}
 }
 async installFile(m,f,rollback){
  this.files.validateWritePath(f.rel);
  const oid=rollback?f.beforeOid:f.oid,mode=rollback?f.beforeMode:f.mode,expected=rollback?f.after:f.before,wanted=rollback?f.before:f.after,disk=await this.files.inspectFile(m.repo,f.rel),digest=disk?.digest??null;
  if(digest===wanted&&(!disk||disk.mode===mode))return;if(digest!==expected&&digest!==wanted)fail('SOURCE_CHANGED','文件在替换前变化：'+f.rel);
  if(this.filesystem.capabilities?.versionedWrite===true){
   if(oid?typeof wanted!=='string'||!/^[a-f0-9]{64}$/.test(wanted):wanted!==null)fail('SOURCE_CHANGED','Git安装意图缺少匹配的批准摘要：'+f.rel);
   let published=false;
   try{
    if(oid)await this.files.writeVersionedStream(m.repo,f.rel,blobStream(m.repo,oid),{expectedSha256:digest,expectedNewSha256:wanted,mode});
    else if(disk)await this.files.removeVersioned(m.repo,f.rel,{expectedSha256:digest});
    else fail('SOURCE_CHANGED','删除目标与批准版本不一致：'+f.rel);
    published=true;
    const after=await this.files.inspectFile(m.repo,f.rel);
    if((after?.digest??null)!==wanted||(after&&after.mode!==mode))fail('SOURCE_CHANGED','版本化安装后文件变化：'+f.rel);
    return;
   }catch(error){
    if(['FS_VERSION_CONFLICT','FS_CANDIDATE_CONFLICT'].includes(error.code)){error.nativeCode=error.code;error.code='SOURCE_CHANGED';}
    error.relPath=f.rel;
    if(published||error.committed){error.committed=true;error.durability='uncertain';}
    throw error;
   }
  }
  const name=path.posix.basename(f.rel),tempName=name+'.nozeli-'+randomUUID(),parent=await this.files.openWriteParent(m.repo,f.rel);
  try{
   if(!oid){if((await this.files.inspectFile(m.repo,f.rel))?.digest!==disk?.digest)fail('SOURCE_CHANGED','删除前文件变化：'+f.rel);if(disk)await parent.remove(name);return;}
   const handle=await parent.openExclusive(tempName,{mode:parseInt(mode,8)&0o777});
   try{await gitStream(m.repo,['cat-file','blob',oid],{output:new Writable({write(chunk,encoding,done){handle.writeFile(chunk).then(()=>done(),done);}})});await handle.chmod(parseInt(mode,8)&0o777);await platformPersistence.syncFileHandle(handle);}finally{await handle.close();}
   const temporary=await this.files.inspectFile(m.repo,path.posix.join(path.posix.dirname(f.rel),tempName));if(temporary?.digest!==wanted)fail('SOURCE_CHANGED','Git对象写入校验失败：'+f.rel);
   if((await this.files.inspectFile(m.repo,f.rel))?.digest!==disk?.digest)fail('SOURCE_CHANGED','写入前文件变化：'+f.rel);await parent.renameOver(tempName,name);
  }finally{await parent.remove(tempName);await parent.close();}
 }
 async removeOwned(m){
  const exists=await fs.lstat(m.directory).catch(e=>{if(e.code==='ENOENT')return null;throw e;});if(exists){await this.identity(m,{target:false});if(m.finishIntent.decision==='accept'){const current=await this.snapshot(m,m.directory,m.inputCommit,'Nozeli cleanup verification',m.candidate.explicitFiles||[]);if(current.tree!==m.candidate.tree)fail('UNPUBLISHED_CHANGES','接受后执行目录又变化，未删除候选');}await git(m.repo,['worktree','remove','--force',m.directory]);}
  const ref=await str(m.repo,['rev-parse','--verify',m.branchRef]).catch(()=>null);if(ref){const expected=m.candidate?.commit||m.inputCommit||m.baseCommit;if(ref!==expected)fail('WORKER_REF_CHANGED','分支不再属于受管候选，未删除');await git(m.repo,['update-ref','-d',m.branchRef,expected]);}
 }
 async recoverOperations(){
  // Cold open only reconciles durable evidence; it never infers a user decision.
  for(const work of this.store.state?.works||[]){const m=await this.readManifest(work.id);if(m?.freezeIntent){await this.identity(m,{target:false,worker:false});const head=await str(m.repo,['rev-parse',m.branchRef]);if(head===m.freezeIntent.commit){m.candidate=m.freezeIntent.candidate;delete m.freezeIntent;await this.save(m);}else if(head!==m.freezeIntent.before)fail('WORKER_REF_CHANGED','冻结意图与分支不一致');}}
  return [];
 }
}
