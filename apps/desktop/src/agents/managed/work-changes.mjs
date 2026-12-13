import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {ensureGit} from './git-runtime.mjs';
import {PassThrough} from 'node:stream';
import {createWorkChangesIO} from './work-changes-io.mjs';
import {ignoredTexEntry} from '../../main/tex-source-watcher.mjs';

// Only private evidence storage is writable. Git never receives renderer paths or refs.
const MAX_OUTPUT = 64 * 1024 * 1024;
const MAX_TEX_FILES = 3000;
export const WORK_CHANGES_LIMITS = Object.freeze({page: 200, bytes: 1024 * 1024, lines: 20000});
const hash = value => createHash('sha256').update(value).digest('hex');
const reject = (code, message) => { throw Object.assign(new Error(message), {code}); };
const env = () => {
 const value = {...process.env};
 for (const key of Object.keys(value)) if (key.startsWith('GIT_')) delete value[key];
 // Content-addressed ref names under a registered instance exceed MAX_PATH.
 // These settings belong only to this isolated child, never user Git config.
 return {...value, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform==='win32'?'NUL':'/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', LC_ALL: 'C',
  ...(process.platform==='win32'?{GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'core.longpaths',GIT_CONFIG_VALUE_0:'true'}:{})};
};
const argsFor = args => ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.commitGraph=false', '-c', 'core.fsync=all', ...args];
function child(cwd, args) {
 const command=ensureGit().then(runtime=>{const safe=env();for(const key of ['PATH','Path','PREFIX','GIT_EXEC_PATH','GIT_TEMPLATE_DIR','GIT_SSL_CAINFO'])if(runtime.env[key]!==undefined)safe[key]=runtime.env[key];return spawn(runtime.command,argsFor(args),{cwd,env:safe,stdio:['pipe','pipe','pipe'],shell:false,windowsHide:true});});
 return command;
}
async function collect(proc, input, limit = MAX_OUTPUT) {
 proc=await proc;
 return new Promise((resolve, rejectPromise) => {
  const chunks = [], errors = []; let size = 0, errorSize = 0, failure;
  if (limit !== null) proc.stdout.on('data', bytes => { size += bytes.length; if (size > limit) {failure = Object.assign(new Error('Git output budget exceeded'), {code: 'CHANGES_LIMIT'}); proc.kill();} else chunks.push(bytes); });
  proc.stderr.on('data', bytes => {if (errorSize < 8192) errors.push(bytes.subarray(0, 8192 - errorSize)); errorSize += bytes.length;});
  proc.on('error', rejectPromise);
  proc.on('close', code => code === 0 && !failure ? resolve(Buffer.concat(chunks)) : rejectPromise(failure || Object.assign(new Error('Evidence Git failed: ' + Buffer.concat(errors).toString()), {code: 'CHANGES_GIT'})));
  proc.stdin.on('error', () => {});
  if (input !== undefined) proc.stdin.end(input);
 });
}
const git = (cwd, args, input = '') => collect(child(cwd, args), input);
const text = async (cwd, args) => (await git(cwd, args)).toString().trim();
function integer(value, fallback, max, min = 0) {
 if (value === undefined) return fallback;
 if (!Number.isSafeInteger(value) || value < min || value > max) reject('CHANGES_ARGUMENT', 'Invalid bounded option');
 return value;
}
function identifier(value) {if (typeof value !== 'string' || !value || value.length > 512) reject('CHANGES_BINDING', 'Missing binding identity'); return value;}
function oid(value) {if (typeof value !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)) reject('CHANGES_BINDING', 'Full commit OID required'); return value;}
function setId(value) {if (!/^cs_[0-9a-f]{64}$/.test(value || '')) reject('CHANGES_ID', 'Invalid changeSetId'); return value;}
const idFor = binding => 'cs_' + hash(JSON.stringify(binding));
const tokens = bytes => bytes.subarray(0, bytes.length && bytes.at(-1) === 0 ? -1 : bytes.length).toString('binary').split('\0');
const pathBytes = value => Buffer.from(value, 'binary');
const displayPath = value => pathBytes(value).toString('utf8');
const zero = value => /^0+$/.test(value);
const fileIdFor = (id, before, after) => 'f_' + hash(id + '\0' + before + '\0' + after);
function manifestFile(record, fileId) {
 const file = record.files.find(value => value.fileId === fileId);
 if (!file) reject('CHANGES_FILE', 'File handle does not belong to change set');
 return file;
}

const utf8Path = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const deviceName = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i;
// An explicit DOS short name can alias a different, longer sibling on NTFS.
const dosAlias = /^(?=[^.]{2,8}(?:\.|$))[^.]+~\d+(?:\.[^.]{1,3})?$/;
function portableTexPath(raw, paths) {
 let relPath;
 try {relPath = utf8Path.decode(pathBytes(raw));} catch {reject('TEX_PATH', '冻结 TeX 文件路径不是有效的 UTF-8');}
 if (raw.length > 1024) reject('TEX_PATH', '冻结 TeX 文件路径过长');
 let prefix = '', folded = '';
 const parts = relPath.split('/');
 for (let index = 0; index < parts.length; index++) {
  const part = parts[index];
  if (!part || Buffer.byteLength(part) > 255 || /[<>:"\\|?*\x00-\x1f\x7f]|[. ]$/.test(part) || deviceName.test(part.split('.')[0].replace(/ +$/, '')) || dosAlias.test(part)) {
   reject('TEX_PATH', '冻结 TeX 文件路径无法跨平台使用：' + relPath);
  }
  const directory = index < parts.length - 1;
  prefix += '/' + part;
  folded += '/' + part.normalize('NFC').toUpperCase().toLowerCase().normalize('NFC');
  const known = paths.get(folded);
  if (known && (!directory || !known.directory || known.prefix !== prefix)) reject('TEX_PATH', '冻结 TeX 文件路径冲突：' + relPath);
  if (!known) paths.set(folded, {prefix, directory});
 }
 return relPath;
}

export class WorkChanges {
 constructor(options) {
  const root = options?.runtimeRoot;
  if (typeof root !== 'string' || !path.isAbsolute(root)) reject('CHANGES_ARGUMENT', 'Absolute private runtimeRoot required');
  if (!options.storage || ['putObject', 'readObject', 'getProject', 'putProject', 'listProject'].some(key => typeof options.storage[key] !== 'function')) reject('CHANGES_ARGUMENT', 'Project storage authority required');
  this.storage = options.storage; this.projectId = identifier(options.projectId);
  this.io = createWorkChangesIO(options);
  this.readState = options.readState || (() => typeof options.state === 'function' ? options.state() : options.state);
  this.root = path.join(root, 'work-changes'); this.evidenceRepo = path.join(this.root, 'objects.git'); this.pending = Promise.resolve();
 }
 locked(fn) {const result = this.pending.then(fn); this.pending = result.catch(() => {}); return result;}
 file(id, intent = false) {return path.join(this.root, intent ? 'intents' : 'sets', setId(id) + '.json');}
 evidenceText(args){return this.evidenceGit(args).then(bytes=>bytes.toString().trim());}
 evidenceGit(args,input=''){return this.withRepository(()=>git(this.evidenceRepo,args,input));}
 withRepository(fn){return this.io.withRepository?this.io.withRepository(this.evidenceRepo,fn):fn();}
 async identity() {
  return this.withRepository(async()=>{
  if (await fs.realpath(this.evidenceRepo) !== this.evidenceRepo || (await this.evidenceGit(['rev-parse', '--is-bare-repository'])).toString().trim() !== 'true') reject('CHANGES_IDENTITY', 'Evidence repository identity changed');
  for (const name of ['alternates', 'http-alternates']) {
   if (await fs.lstat(path.join(this.evidenceRepo, 'objects', 'info', name)).catch(error => {if (error.code === 'ENOENT') return null; throw error;})) reject('CHANGES_ALTERNATES', 'Evidence must not borrow external objects');
  }
  });
 }
 async initialize(format) {
  // This bundled Git cannot initialize/discover an overlong repository cwd,
  // even with core.longpaths. Ref/blob paths inside a qualified cwd may be long.
  // Retain candidates before allocating any archive directory or intent.
  if(process.platform==='win32'&&Buffer.byteLength(this.evidenceRepo,'utf8')>=248)
   reject('CHANGES_PATH_UNSUPPORTED','当前随包 Git 尚不支持此长度的本机成果仓库目录；原任务、候选和草稿保留，未分配归档。');
  await this.io.ensureDirectory(this.root);
  const initialize=()=>git(this.root, ['init', '--bare', '--template=', '--object-format=' + format, this.evidenceRepo]);
  if(this.io.ensureRepository)await this.io.ensureRepository(this.evidenceRepo,format,initialize);
  else if (!await fs.lstat(this.evidenceRepo).catch(error => {if (error.code === 'ENOENT') return null; throw error;})) await initialize();
  await this.identity();
  if (await this.evidenceText(['rev-parse', '--show-object-format']) !== format) reject('CHANGES_FORMAT', 'Object format mismatch');
 }
 async binding(input) {
  const repo = await fs.realpath(identifier(input.repo)), commonDir = await fs.realpath(identifier(input.commonDir));
  for (const userRoot of [repo, commonDir]) {
   const relative = path.relative(userRoot, this.root);
   if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) reject('CHANGES_BINDING', 'Evidence storage must be outside the user repository');
  }
  const actual = await fs.realpath(path.resolve(repo, await text(repo, ['rev-parse', '--git-common-dir'])));
  if (actual !== commonDir || await fs.realpath(await text(repo, ['rev-parse', '--show-toplevel'])) !== repo) reject('CHANGES_BINDING', 'Project repository mismatch');
  if (input.projectId !== undefined && input.projectId !== this.projectId) reject('CHANGES_BINDING', 'Project storage ownership mismatch');
  const binding = {projectId: this.projectId, workId: identifier(input.workId), revision: integer(input.revision, undefined, Number.MAX_SAFE_INTEGER), jobId: identifier(input.jobId), receiptId: identifier(input.receiptId), repo, commonDir, inputCommit: oid(input.inputCommit), candidateCommit: oid(input.candidateCommit)};
  if (binding.revision === undefined) reject('CHANGES_BINDING', 'Revision required');
  for (const commit of [binding.inputCommit, binding.candidateCommit]) if (await text(repo, ['cat-file', '-t', commit]) !== 'commit') reject('CHANGES_BINDING', 'Commit object required');
  binding.inputTree = await text(repo, ['rev-parse', binding.inputCommit + '^{tree}']);
  binding.candidateTree = await text(repo, ['rev-parse', binding.candidateCommit + '^{tree}']);
  binding.objectFormat = await text(repo, ['rev-parse', '--show-object-format']);
  return binding;
 }
 async archive(binding) {
  return this.withRepository(async()=>{
  const producer = await child(binding.repo, ['pack-objects', '--stdout', '--revs', '--no-reuse-delta', '--no-reuse-object']);
  const consumer = await child(this.evidenceRepo, ['index-pack', '--stdin', '--strict']);
  const produced = collect(producer, binding.inputCommit + '\n' + binding.candidateCommit + '\n', null);
  const consumed = collect(consumer, undefined, 1024);
  producer.stdout.pipe(consumer.stdin);
  try {await Promise.all([produced, consumed]);} catch (error) {producer.kill(); consumer.kill(); throw error;}
  });
 }
 async refs(binding, id) {
  const prefix = 'refs/nozeli/changes/' + id;
  if(this.io.prepareRefs)await this.io.prepareRefs(this.evidenceRepo,id);
  await this.evidenceGit(['update-ref', '--stdin'], 'start\nupdate ' + prefix + '/input ' + binding.inputCommit + '\nupdate ' + prefix + '/candidate ' + binding.candidateCommit + '\nprepare\ncommit\n');
 }
 async closure(binding) {
  await this.identity();
  await this.evidenceGit(['fsck', '--full', '--strict', '--no-reflogs', '--no-dangling', binding.inputCommit, binding.candidateCommit]);
  for (const [commit, tree] of [[binding.inputCommit, binding.inputTree], [binding.candidateCommit, binding.candidateTree]]) {
   if (await this.evidenceText(['cat-file', '-t', commit]) !== 'commit' || await this.evidenceText(['rev-parse', commit + '^{tree}']) !== tree) reject('CHANGES_CORRUPT', 'Archived tree mismatch');
  }
 }
 async manifest(binding, id) {
  const options = ['--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=none', binding.inputCommit, binding.candidateCommit];
  // Rename detection is deliberately bounded by Git's rename limit; exact matches remain reliable.
  options.splice(2, 1, '--find-renames=100%', '-l1000');
  const raw = tokens(await this.evidenceGit(['diff', '--raw', '--no-abbrev', '-z', ...options]));
  const stats = tokens(await this.evidenceGit(['diff', '--numstat', '-z', ...options]));
  const files = []; let statAt = 0;
  for (let at = 0; at < raw.length && raw[at];) {
   const match = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])(\d*)$/.exec(raw[at++]);
   if (!match) reject('CHANGES_CORRUPT', 'Invalid Git raw diff');
   const [, beforeMode, afterMode, beforeOid, afterOid, status, score] = match;
   const old = raw[at++], current = status === 'R' || status === 'C' ? raw[at++] : old;
   const stat = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(stats[statAt++]);
   if (!stat) reject('CHANGES_CORRUPT', 'Invalid Git numstat');
   const statOld = stat[3] || stats[statAt++], statNew = stat[3] || stats[statAt++];
   if (statOld !== old || statNew !== current) reject('CHANGES_CORRUPT', 'Diff statistics identity mismatch');
   const side = async (mode, object) => {
    if (zero(object)) return null;
    if (mode === '160000') return {oid: object, mode, type: 'gitlink', bytes: null};
    return this.withRepository(async()=>{
    const type = await this.evidenceText(['cat-file', '-t', object]);
    if (type !== 'blob') reject('CHANGES_CORRUPT', 'File object is not a blob');
    const size=Number(await this.evidenceText(['cat-file','-s',object]));
    if(!Number.isSafeInteger(size)||size<0)reject('CHANGES_CORRUPT','Invalid blob size');
    const proc=await child(this.evidenceRepo,['cat-file','blob',object]);
    // ChildProcess drains stdout on exit. Attach a backpressured consumer before
    // storage's asynchronous directory setup, including for tiny fast blobs.
    const output=new PassThrough({highWaterMark:256*1024});proc.stdout.pipe(output);
    const completed=collect(proc,'',null);
    let reference;
    try{[reference]=await Promise.all([this.storage.putObjectStream(this.projectId,output),completed]);}
    catch(error){proc.kill();output.destroy();await completed.catch(()=>{});throw error;}
    if(reference.byteLength!==size)reject('CHANGES_CORRUPT','Published blob size mismatch');
    return {oid:object,mode,type:mode==='120000'?'symlink':'blob',bytes:size,object:reference};
    });
   };
   const before = await side(beforeMode, beforeOid), after = await side(afterMode, afterOid), binary = stat[1] === '-';
   const unsupported = [before, after].some(value => value && value.type !== 'blob');
   files.push({fileId: fileIdFor(id, old, current), path: displayPath(current), oldPath: status === 'R' || status === 'C' ? displayPath(old) : null, pathBase64: pathBytes(current).toString('base64'), oldPathBase64: pathBytes(old).toString('base64'), status, similarity: score ? Number(score) : null, before, after, binary, added: binary ? null : Number(stat[1]), deleted: binary ? null : Number(stat[2]), availability: unsupported ? 'unsupported' : binary ? 'unsupported' : 'available', reason: unsupported ? 'special-file' : binary ? 'binary' : null});
  }
  return files;
 }
 async capture(input) {return this.locked(async () => {
  const binding = await this.binding(input), id = idFor(binding);
  await this.initialize(binding.objectFormat);
  const prior = await this.storage.getProject(this.projectId, 'managed_change_sets', id);
  if (prior) return this.verifyInner(id);
  await this.io.writeJson(this.file(id, true), {version: 1, binding, changeSetId: id, status: 'archiving'});
  return this.complete(binding, id);
 });}
 async discardUnpublished(changeSetId,expectedBinding){return this.locked(async()=>{
  const id=setId(changeSetId),record=await this.record(id,expectedBinding);await this.verifyInner(id,expectedBinding);
  const state=await this.readState();
  if(!state||!Array.isArray(state.receipts))reject('CHANGES_RECOVERY_HELD','Publication state cannot be confirmed; evidence retained');
  if(state.receipts.some(receipt=>receipt.changeSetId===id))reject('CHANGES_REFERENCED','Published evidence cannot be discarded');
  const manifest=await this.io.openRemoval(this.file(id)),removed=[];let intentLease;
  try{
  intentLease=await this.io.openRemoval(this.file(id,true),{optional:true});const manifestBytes=manifest.bytes,intent=intentLease?JSON.parse(intentLease.bytes.toString()):null;
  if(JSON.stringify(JSON.parse(manifestBytes.toString()))!==JSON.stringify(record)||intent&&(intent.changeSetId!==id||JSON.stringify(intent.binding)!==JSON.stringify(record.binding)))reject('CHANGES_RECOVERY_HELD','Evidence ownership changed; retained');
  await this.evidenceGit(['update-ref','--stdin'],'start\ndelete refs/nozeli/changes/'+id+'/input '+record.binding.inputCommit+'\ndelete refs/nozeli/changes/'+id+'/candidate '+record.binding.candidateCommit+'\nprepare\ncommit\n');
  await manifest.remove();removed.push('manifest');if(intentLease){await intentLease.remove();removed.push('intent');}
  // Portable manifests and their immutable objects are retained; only unpublished local evidence is released.
  return {changeSetId:id,discarded:true};
  }catch(error){if(removed.length){error.committed=true;error.durability='uncertain';error.archiveCleanup={changeSetId:id,removed};}throw error;}finally{try{intentLease?.close();}finally{manifest.close();}}
 });}
 async complete(binding, id) {
  if (binding.projectId !== this.projectId) reject('CHANGES_BINDING', 'Project storage ownership mismatch');
  // A complete orphan pack/ref from a crash can recover even after source GC.
  try {await this.closure(binding);} catch {
   if (JSON.stringify(await this.binding(binding)) !== JSON.stringify(binding)) reject('CHANGES_BINDING', 'Recovery source identity changed');
   await this.archive(binding); await this.closure(binding);
  }
  await this.refs(binding, id);
  if(this.io.syncRepository){const localQualification=await this.io.syncRepository(this.evidenceRepo);await this.io.writeJson(this.file(id,true),{version:1,binding,changeSetId:id,status:'archived',localQualification});}
  const files = await this.manifest(binding, id);
  const record = {version: 2, binding, changeSetId: id, status: 'verified', files};
  const bytes = Buffer.from(JSON.stringify(record)), reference = await this.storage.putObject(this.projectId, bytes);
  if (reference.digest !== hash(bytes) || reference.byteLength !== bytes.length) reject('CHANGES_CORRUPT', 'Published manifest digest mismatch');
  const prior = await this.storage.getProject(this.projectId, 'managed_change_sets', id);
  if (prior && (prior.digest !== reference.digest || prior.byteLength !== reference.byteLength)) reject('CHANGES_CORRUPT', 'Immutable change set already published with different content');
  await this.io.writeJson(this.file(id), record);
  if (!prior) await this.storage.putProject(this.projectId, 'managed_change_sets', id, reference);
  return this.verifyInner(id);
 }
 async recover(changeSetId) {return this.locked(async () => {
  const id = setId(changeSetId);
  if (await this.storage.getProject(this.projectId, 'managed_change_sets', id)) return this.verifyInner(id);
  const intent = await this.io.readJson(this.file(id, true));
  if (!intent || intent.version !== 1 || intent.changeSetId !== id || idFor(intent.binding) !== id) reject('CHANGES_UNAVAILABLE', 'Valid archive intent required');
  await this.initialize(intent.binding.objectFormat);
  return this.complete(intent.binding, id);
 });}
 async record(id, expectedBinding) {
  const reference = await this.storage.getProject(this.projectId, 'managed_change_sets', id);
  if (!reference) reject('CHANGES_UNAVAILABLE', 'No verified archive receipt');
  const bytes = await this.objectBytes(reference);
  let record; try {record = JSON.parse(bytes.toString('utf8'));} catch {reject('CHANGES_CORRUPT', 'Invalid published manifest');}
  if (record.version !== 2 || record.status !== 'verified' || !Array.isArray(record.files)) reject('CHANGES_CORRUPT', 'Invalid published manifest');
  if (record.changeSetId !== id || idFor(record.binding) !== id || record.binding.projectId !== this.projectId) reject('CHANGES_CORRUPT', 'Archive binding mismatch');
  if (expectedBinding) for (const [key, value] of Object.entries(expectedBinding)) if (!(key in record.binding) || record.binding[key] !== value) reject('CHANGES_BINDING', 'Change set ownership mismatch: ' + key);
  return record;
 }
 summary(record) {return {changeSetId: record.changeSetId, binding: record.binding, verified: true, total: record.files.length, added: record.files.some(file => file.binary) ? null : record.files.reduce((sum, file) => sum + file.added, 0), deleted: record.files.some(file => file.binary) ? null : record.files.reduce((sum, file) => sum + file.deleted, 0)};}
 async objectBytes(reference) {
  if (!reference || !/^[0-9a-f]{64}$/.test(reference.digest || '') || !Number.isSafeInteger(reference.byteLength) || reference.byteLength < 0) reject('CHANGES_CORRUPT', 'Invalid object reference');
  const value = await this.storage.readObject(this.projectId, reference.digest);
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (bytes.length !== reference.byteLength || hash(bytes) !== reference.digest) reject('CHANGES_CORRUPT', 'Published object digest mismatch');
  return bytes;
 }
 async sideBytes(metadata, binding) {
  const bytes = await this.objectBytes(metadata.object);
  if (bytes.length !== metadata.bytes || createHash(binding.objectFormat).update('blob ' + bytes.length + '\0').update(bytes).digest('hex') !== metadata.oid) reject('CHANGES_CORRUPT', 'Blob digest mismatch');
  return bytes;
 }
 async verifySide(metadata,binding){
  await this.storage.withObject(this.projectId,metadata.object.digest,async file=>{
   if(file.stat.size!==metadata.bytes||metadata.object.byteLength!==metadata.bytes)reject('CHANGES_CORRUPT','Blob size mismatch');
   const hash=createHash(binding.objectFormat).update('blob '+metadata.bytes+'\0');
   for await(const chunk of file.stream())hash.update(chunk);
   if(hash.digest('hex')!==metadata.oid)reject('CHANGES_CORRUPT','Blob digest mismatch');
  });
 }
 async verifyInner(id, expectedBinding) {
  const record = await this.record(id, expectedBinding);
  for (const file of record.files) for (const side of ['before', 'after']) if (file[side] && file[side].type !== 'gitlink') await this.verifySide(file[side], record.binding);
  return this.summary(record);
 }
 async verify(id) {return this.locked(() => this.verifyInner(setId(id)));}
 async list({changeSetId, offset, limit, expectedBinding} = {}) {return this.locked(async () => {
  setId(changeSetId);
  const record = await this.record(changeSetId, expectedBinding), start = integer(offset, 0, Number.MAX_SAFE_INTEGER), count = integer(limit, 100, WORK_CHANGES_LIMITS.page, 1);
  return {changeSetId, binding: record.binding, files: record.files.slice(start, start + count), total: record.files.length, nextOffset: start + count < record.files.length ? start + count : null};
 });}
 async read({changeSetId, fileId, maxBytes, maxLines, expectedBinding} = {}) {return this.locked(async () => {
  const byteBudget = integer(maxBytes, WORK_CHANGES_LIMITS.bytes, WORK_CHANGES_LIMITS.bytes, 1), lineBudget = integer(maxLines, WORK_CHANGES_LIMITS.lines, WORK_CHANGES_LIMITS.lines, 1);
  setId(changeSetId);
  const record = await this.record(changeSetId, expectedBinding), file = manifestFile(record, fileId);
  const result = {changeSetId, binding: record.binding, file, before: null, after: null, availability: file.availability, reason: file.reason};
  if (file.availability !== 'available') return result;
  // Check both sizes before allocating either side. No partial text is presented as complete.
  if ((file.before?.bytes || 0) + (file.after?.bytes || 0) > byteBudget) return {...result, availability: 'unavailable', reason: 'byte-budget'};
  let lines = 0;
  for (const side of ['before', 'after']) {
   const metadata = file[side]; if (!metadata) continue;
   const bytes = await this.sideBytes(metadata, record.binding);
   let content; try {content = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);} catch {return {...result, before: null, after: null, availability: 'unsupported', reason: 'non-utf8'};}
   if (content.includes('\0')) return {...result, before: null, after: null, availability: 'unsupported', reason: 'binary'};
   lines += bytes.length ? 1 + bytes.reduce((sum, byte) => sum + (byte === 10 ? 1 : 0), 0) - (bytes.at(-1) === 10 ? 1 : 0) : 0;
   if (lines > lineBudget) return {...result, before: null, after: null, availability: 'unavailable', reason: 'line-budget'};
   result[side] = {...metadata, text: content, noFinalNewline: bytes.length > 0 && bytes.at(-1) !== 10};
  }
  return result;
 });}
 async texTree(tree, selectedPath, selected) {
  const rows = tokens(await git(this.evidenceRepo, ['ls-tree', '-r', '-l', '-z', tree]));
  const files = [], paths = new Map();
  let total = 0, selectedFound = !selected, rootHint = null;
  for (const row of rows) {
   if (!row) continue;
   const tab = row.indexOf('\t');
   const entry = /^(\d{6}) (blob|commit) ([0-9a-f]+) +([0-9]+|-)$/.exec(row.slice(0, tab));
   if (!entry || tab < 0) reject('CHANGES_CORRUPT', 'Invalid archived tree entry');
   const [, mode, kind, object, sizeText] = entry, rawPath = row.slice(tab + 1);
   const matches = selected && rawPath === selectedPath;
   if (matches) {
    if (selected.mode !== mode || selected.oid !== object) reject('CHANGES_CORRUPT', 'Archived file identity mismatch');
    selectedFound = true;
   }
   if ((mode !== '100644' && mode !== '100755') || rawPath.split('/').some(ignoredTexEntry)) continue;
   const size = Number(sizeText);
   if (kind !== 'blob' || !Number.isSafeInteger(size) || size < 0 || object.length !== tree.length) reject('CHANGES_CORRUPT', 'Invalid archived blob entry');
   total += size;
   if (total > MAX_OUTPUT || files.length === MAX_TEX_FILES) reject('TEX_LIMIT', '冻结 TeX 快照超过 64 MiB 或 3000 个编译资源');
   const relPath = portableTexPath(rawPath, paths);
   if (matches) rootHint = relPath;
   files.push({relPath, object, size});
  }
  if (!selectedFound) reject('CHANGES_CORRUPT', 'Archived file path is missing from its tree');
  return {files, total, rootHint};
 }

 async texBlobs({files, total}, objectFormat) {
  if (!files.length) return [];
  const headers = files.map(({object, size}) => Buffer.from(`${object} blob ${size}\n`));
  const limit = headers.reduce((size, header) => size + header.length + 1, total);
  const input = files.map(({object}) => object).join('\n') + '\n';
  const output = await collect(child(this.evidenceRepo, ['cat-file', '--batch']), input, limit);
  if (output.length !== limit) reject('CHANGES_CORRUPT', 'Archived blob response size mismatch');
  let offset = 0;
  return files.map(({relPath, object, size}, index) => {
   const header = headers[index], start = offset + header.length, end = start + size;
   if (!output.subarray(offset, start).equals(header) || output[end] !== 10) reject('CHANGES_CORRUPT', 'Archived blob response mismatch');
   const bytes = output.subarray(start, end);
   if (createHash(objectFormat).update('blob ' + size + '\0').update(bytes).digest('hex') !== object) reject('CHANGES_CORRUPT', 'Archived blob digest mismatch');
   offset = end + 1;
   return {relPath, bytes};
  });
 }

 async frozenTexInputs({changeSetId, fileId, expectedBinding} = {}, baseline) {return this.locked(async () => {
  const record = await this.record(setId(changeSetId), expectedBinding), file = manifestFile(record, fileId);
  const {binding} = record;
  const oidLength = binding.objectFormat === 'sha1' ? 40 : binding.objectFormat === 'sha256' ? 64 : 0;
  if (![binding.inputCommit, binding.candidateCommit, binding.inputTree, binding.candidateTree].every(value => oid(value).length === oidLength)) reject('CHANGES_CORRUPT', 'Invalid archived object format');
  const beforeRaw = Buffer.from(file.oldPathBase64, 'base64').toString('binary');
  const afterRaw = Buffer.from(file.pathBase64, 'base64').toString('binary');
  if (fileIdFor(changeSetId, beforeRaw, afterRaw) !== fileId) reject('CHANGES_CORRUPT', 'Invalid archived file handle');
  await this.closure(binding);
  let before;
  if(baseline){
   const origin=await this.record(baseline.changeSetId,baseline.expectedBinding),entry=manifestFile(origin,baseline.fileId);
   const candidate=baseline.side==='after';
   await this.closure(origin.binding);
   const raw=Buffer.from(candidate?entry.pathBase64:entry.oldPathBase64,'base64').toString('binary');
   before=await this.texTree(candidate?origin.binding.candidateTree:origin.binding.inputTree,raw,entry[baseline.side]);
  }else before=await this.texTree(binding.inputTree,beforeRaw,file.before);
  const after = await this.texTree(binding.candidateTree, afterRaw, file.after);
  return {before: await this.texBlobs(before, binding.objectFormat), after: await this.texBlobs(after, binding.objectFormat), beforePath: before.rootHint, afterPath: after.rootHint};
 });}
}
