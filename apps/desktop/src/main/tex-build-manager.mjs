import { inferTex } from './tex-inference.mjs';
import fs from 'node:fs/promises';
import { TexSourceWatcher, ignoredTexEntry } from './tex-source-watcher.mjs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import {spawnTool, stopTool} from './tool-process.mjs';
import {decodeWindowsAnsi} from '../platform/windows/experimental-process-job.mjs';
import { normalizedTexText, parseSynctexResults, syncSourcePath } from './tex-synctex.mjs';
import { validateDocumentSource } from '../domain/document-source.mjs';
import { readTexGitTree, unavailableTexTree } from './tex-comparison-tree.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = (code, message) => Object.assign(new Error(message), { code });
const engines = ['xelatex', 'pdflatex', 'lualatex', 'tectonic'];
const MAX_BYTES = 64 * 1024 * 1024;
function relPath(value) { if (typeof value !== 'string' || !value || path.posix.isAbsolute(value) || value.includes('\\') || value.split('/').some(p => !p || p === '..' || p === '.' || p.startsWith('.')) || /[\x00-\x1f:]/.test(value)) throw fail('TEX_PATH', 'TeX 文件路径必须位于项目内，且不能是隐藏文件。'); return value; }

async function walk(root, rel = '', result = [], discover = false) {
  for (const entry of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
    if (ignoredTexEntry(entry.name)) continue;
    const file = rel ? rel + '/' + entry.name : entry.name;
    if (entry.isSymbolicLink() && discover) continue;
    if (entry.isSymbolicLink()) throw fail('TEX_SYMLINK', `编译快照不跟随符号链接：${file}`);
    if (entry.isDirectory()) await walk(root, file, result, discover);
    else if (entry.isFile() && (!discover || /\.tex$/i.test(file))) { result.push(file); if (result.length > 3000) throw fail('TEX_LIMIT', '项目超过 3000 个编译资源，请为论文选择独立项目目录。'); }
  }
  return result;
}
async function diskUsage(dir) {
  let bytes = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) bytes += await diskUsage(file);
    else if (entry.isFile()) bytes += (await fs.stat(file)).size;
  }
  return bytes;
}
async function executable(name) {
  const home = os.homedir();
  const platformRoot = process.platform === 'win32' ? (process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')) : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : path.join(home, '.local', 'share');
  const managed = path.join(platformRoot, 'nozeli', 'toolchains', '.TinyTeX', 'bin');
  const directories = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  try { for (const entry of await fs.readdir(managed, { withFileTypes: true })) if (entry.isDirectory()) directories.push(path.join(managed, entry.name)); } catch {}
  directories.push(path.join(home, '.local', 'bin'));
  for (const directory of directories) for (const suffix of process.platform === 'win32' ? ['.exe', '.bat', '.cmd', ''] : ['']) {
    // Batch launchers require a shell; this adapter intentionally supports native executables only.
    if (suffix === '.bat' || suffix === '.cmd') continue;
    const file = path.join(directory, name + suffix);
    try { await fs.access(file, process.platform === 'win32' ? 0 : 1); return file; } catch {}
  }
  return null;
}
async function run(exe, args, options = {}, job = {}, spawnImpl = spawnTool) {
  return new Promise((resolve, reject) => {
    const { syncProtocol, ...spawnOptions } = options;
    let output = '', timedOut = false;
    const child = spawnImpl(exe, args, { ...spawnOptions, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    job.child = child;
    if (process.platform === 'win32') child.stdin.end();
    // The SyncTeX protocol is ASCII except for filenames. Keep its stdout bytes
    // reversible across arbitrary pipe chunks; diagnostics are not protocol.
    const capture = bytes => { output = (output + bytes.toString(syncProtocol ? 'latin1' : 'utf8')).slice(-512 * 1024); };
    child.stdout.on('data', capture);
    child.stderr.on('data', syncProtocol ? () => {} : capture);
    const timer = setTimeout(() => { timedOut = true; try { terminate(child); } catch (error) { reject(error); } }, options.timeout || 120000);
    child.on('error', error => {
      clearTimeout(timer);
      if (process.platform !== 'win32') { job.child = null; reject(error); return; }
      job.error ??= error;
      // A runtime transport error does not prove the original Job exited.
      // Failed output cannot produce a preview; discard it only after the
      // original kernel Job is confirmed empty, otherwise retain custody.
      if (job.handlingError) return; job.handlingError = true;
      void stopTool(child).then(() => { try { child.close(); job.child = null; reject(job.error); } catch (cleanup) { job.cleanupUnconfirmed = true; reject(cleanup); } }, cleanup => { job.cleanupUnconfirmed = true; reject(cleanup); });
    });
    child.on('close', code => { clearTimeout(timer); if (process.platform !== 'win32' || !job.cleanupUnconfirmed) job.child = null; if (job.error) reject(job.error); else resolve({ code, output, timedOut }); });
    if (job.cancelled) terminate(child);
  });
}
function terminate(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') { child.requestStop(); }
  else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
}
export function parseTexDiagnostics(log, files, work, cwd) {
  const diagnostics = [];
  for (const line of log.split(/\r?\n/)) {
    const match = line.match(/^(.+?\.(?:tex|sty|cls)):(\d+):\s*(.+)$/i);
    if (match) {
      const rel = syncSourcePath(match[1], work, cwd, files)
        ?? (files.some(file => file.relPath === match[1]) ? match[1] : null);
      if (rel) diagnostics.push({ relPath: rel, line: Number(match[2]), message: match[3] });
    }
  }
  return diagnostics.slice(0, 100);
}
export class TexBuildManager {
  constructor({ host, onEvent = () => {}, timeout = 120000, findSynctex = () => executable('synctex'), findExecutable = executable, spawnImpl = spawnTool } = {}) { this.host = host; this.onEvent = onEvent; this.slots = new Map(); this.watchers = new Map(); this.watchEpochs = new Map(); this.syncJobs = new Set(); this.timeout = timeout; this.stopping = false; this.findSynctex = findSynctex; this.findExecutable = findExecutable; this.spawnImpl = spawnImpl; }
  frozenJobs = new Set();
  async dir(projectId) { return path.join(await this.host.storage.localDirectory(projectId), 'tex'); }
  async slot(projectId) {
    await this.host.storage.requireRegistered(projectId);
    if (!this.slots.has(projectId)) this.slots.set(projectId, this.host.storage.getRecovery(projectId, 'tex:last-success').then(lastSuccess => ({ sequence: 0, state: { phase: 'idle', lastSuccess }, pending: null, job: null })));
    return this.slots.get(projectId);
  }
  publish(projectId, slot, patch) { slot.state = { ...slot.state, ...patch, projectId, sequence: slot.sequence }; this.onEvent(structuredClone(slot.state)); return structuredClone(slot.state); }
  async config(projectId) {
    const stored = await this.host.storage.getProject(projectId, 'settings', 'tex');
    const value = { ...(stored ?? { root: '', engine: 'xelatex' }), automatic: false };
    // Retain the wire/storage field, but migrate legacy opt-ins to manual-only.
    if (stored && stored.automatic !== false) await this.host.storage.putProject(projectId, 'settings', 'tex', value);
    return value;
  }
  async configure({ projectId, root, engine, automatic }) {
    const project = await this.host.requireProject(projectId);
    if (root && /["'`$;&|<>!]/.test(root)) throw fail('TEX_ROOT', '入口文件名含编译器不支持的特殊字符。');
    if (!engines.includes(engine) || typeof automatic !== 'boolean') throw fail('TEX_CONFIG', '不支持的 TeX 引擎或自动编译设置。');
    if (root) { relPath(root); if (!/\.tex$/i.test(root)) throw fail('TEX_ROOT', '入口必须是 .tex 文件。'); const file = await this.host.resolveFile(project, root); if (file.missing) throw fail('TEX_ROOT', '入口文件不存在。'); }
    await this.cancel({ projectId });
    const value = { root: root || '', engine, automatic: false }; await this.host.storage.putProject(projectId, 'settings', 'tex', value); return value;
  }
  async inspect({ projectId, relPath: current }) {
    const watchEpoch = this.watchEpochs.get(projectId);
    const project = await this.host.requireProject(projectId), config = await this.config(projectId);
    if (!this.stopping && this.watchEpochs.get(projectId) === watchEpoch && !this.watchers.has(projectId)) {
      const watcher = new TexSourceWatcher(project.root, () => this.onEvent({ projectId, sourceChanged: true }));
      this.watchers.set(projectId, watcher);
    }
    await this.watchers.get(projectId)?.ready;
    const configuredRoot = config.root;
    const files = await walk(project.root, '', [], true), roots = [], texts = new Map();
    for (const rel of files.filter(p => /\.tex$/i.test(p))) {
      const located = await this.host.resolveFile(project, rel), stat = await fs.stat(located.abs);
      if (stat.size > 4 * 1024 * 1024) continue;
      const text = await fs.readFile(located.abs, 'utf8'); texts.set(rel,text);
      if (/^[^%\n]*\\documentclass(?:\[|\{)/m.test(text)) roots.push(rel);
    }
    const tools = {};
    for (const engine of engines) tools[engine] = Boolean(await this.findExecutable(engine) && (engine === 'tectonic' || await this.findExecutable('latexmk')));
    const hasConfig = Boolean(await this.host.storage.getProject(projectId,'settings','tex'));
    const inference = inferTex({texts,current,config,tools,hasConfig});
    config.root = inference.root; config.engine = inference.engine;
    return { inference, config, configuredRoot, view: config.root ? await this.view({ projectId, root: config.root }) : null, roots, texFiles: files.filter(p => /\.tex$/i.test(p)), tools, syncTool: Boolean(await this.findSynctex()), state: structuredClone((await this.slot(projectId)).state) };
  }
  async view({ projectId, root, view }) {
    relPath(root);
    const key = 'tex:view:' + hash(root);
    const defaults = { preview: true, page: 1, zoom: 1, scrollTop: 0, linked: true };
    if (view === undefined) {
      await this.host.storage.requireRegistered(projectId);
      return await this.host.storage.getLocal(projectId, key) ?? defaults;
    }
    if (!view || typeof view.preview !== 'boolean' || !Number.isInteger(view.page) || view.page < 1 || view.page > 100000 || !Number.isFinite(view.zoom) || view.zoom < .4 || view.zoom > 3 || !Number.isFinite(view.scrollTop) || view.scrollTop < 0 || view.scrollTop > 1e7 || (view.linked !== undefined && typeof view.linked !== 'boolean')) throw fail('TEX_VIEW', '无效预览位置。');
    return this.host.track(this.host.metaLock(async () => {
      await this.host.storage.requireRegistered(projectId);
      const prior = await this.host.storage.getLocal(projectId, key);
      // A retained sibling editor can have an older copy of this root's preference.
      const next = { preview: view.preview, page: view.page, zoom: view.zoom, scrollTop: view.scrollTop, linked: view.linked ?? (prior?.linked !== false) };
      await this.host.storage.putLocal(projectId, key, next);
      return next;
    }));
  }
  async status({ projectId }) { return structuredClone((await this.slot(projectId)).state); }
  async request({ projectId, buffers = [] }) {
    if (this.stopping) throw fail('TEX_STOPPED', '应用正在退出。');
    const config = await this.config(projectId);
    if (!config.root) throw fail('TEX_ROOT', '请先选择 TeX 根文档。');
    if (!Array.isArray(buffers) || buffers.length > 40) throw fail('TEX_BUFFER', '编译草稿数量超过限制。');
    for (const b of buffers) { relPath(b.relPath); if (typeof b.text !== 'string' || Buffer.byteLength(b.text) > 8 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(b.baseDigest)) throw fail('TEX_BUFFER', '编译草稿或原件基线无效。'); }
    const slot = await this.slot(projectId);
    if (slot.job?.cleanupUnconfirmed) throw fail('PROCESS_JOB_EXIT_UNCONFIRMED', '原编译进程尚未确认退出，已保留归属记录；请先停止原任务。');
    const sequence = ++slot.sequence;
    slot.pending = { projectId, config, buffers: structuredClone(buffers), sequence };
    this.publish(projectId, slot, { phase: slot.job ? 'queued' : 'building', message: slot.job ? '已合并为最新编译请求' : '准备编译', diagnostics: [] });
    if (!slot.job) slot.running = this.drain(projectId, slot);
    return { sequence };
  }
  async cancel({ projectId }) {
    const slot = await this.slot(projectId); slot.sequence++; slot.pending = null;
    let treeExitVerified;
    if (slot.job) {
      const job = slot.job, child = job.child;
      job.cancelled = true;
      if (process.platform === 'win32' && child) {
        treeExitVerified = (await stopTool(child)).treeExitVerified === true;
        if (job.cleanupUnconfirmed) { child.close(); if (slot.job === job) slot.job = null; }
      }
      else terminate(child);
    }
    return this.publish(projectId, slot, { phase: 'cancelled', message: '已取消；保留上次成功结果', ...(treeExitVerified === undefined ? {} : {treeExitVerified}) });
  }
  async drain(projectId, slot) {
    if (slot.job) return;
    while (slot.pending && !this.stopping) {
      const request = slot.pending; slot.pending = null;
      const job = { cancelled: false }; slot.job = job;
      try {
        const result = await this.build(request, job);
        if (request.sequence === slot.sequence && !job.cancelled) {
          await this.host.storage.putRecovery(projectId, 'tex:last-success', result);
          if (request.sequence !== slot.sequence || job.cancelled) {
            await this.host.storage.putRecovery(projectId, 'tex:last-success', slot.state.lastSuccess ?? null);
            continue;
          }
          this.publish(projectId, slot, { phase: 'success', lastSuccess: result, diagnostics: result.diagnostics, message: `已更新 · ${(result.durationMs / 1000).toFixed(1)} 秒`, log: result.log });
        }
      } catch (error) {
        if (request.sequence === slot.sequence && !job.cancelled) this.publish(projectId, slot, { phase: 'error', message: slot.state.lastSuccess ? error.message : error.message.replace('显示上次成功结果', '尚无成功预览'), code: error.code, diagnostics: error.diagnostics || [], log: error.log || '' });
      } finally { if (process.platform === 'win32' && job.child) job.cleanupUnconfirmed = true; else slot.job = null; }
      if (job.cleanupUnconfirmed) return;
    }
  }
  async build({ projectId, config, buffers, sequence }, job) {
    const start = Date.now(), project = await this.host.requireProject(projectId);
    const engine = await this.findExecutable(config.engine), compiler = config.engine === 'tectonic' ? engine : await this.findExecutable('latexmk');
    if (!engine || !compiler) throw fail('TEX_TOOL_MISSING', `未检测到 ${config.engine === 'tectonic' ? 'Tectonic' : 'latexmk 和 ' + config.engine}。请安装 TeX 工具链后重试。`);
    const environment = { ...process.env, PATH: path.dirname(engine) + path.delimiter + path.dirname(compiler) + path.delimiter + (process.env.PATH || ''), openin_any: 'p', openout_any: 'p', shell_escape: 'f' };
    const version = await run(engine, ['--version'], { env: environment, timeout: 10000 }, job, this.spawnImpl);
    if (job.cancelled) throw fail('TEX_CANCELLED', '编译已取消。');
    const cache = await this.dir(projectId), builds = path.join(cache, 'builds'); await fs.mkdir(builds, { recursive: true });
    const old = await fs.readdir(builds);
    const used = await diskUsage(builds);
    if (old.length >= 100 || used + 3 * MAX_BYTES > 512 * 1024 * 1024) throw fail('TEX_CACHE_LIMIT', 'TeX 历史缓存已达上限；请保留所需历史后清理应用 TeX 缓存。');
    const buildId = randomUUID(), buildDir = path.join(builds, buildId), input = path.join(buildDir, 'input'), workKey = hash(config.engine + ':' + config.root).slice(0, 16), work = path.join(cache, 'work', workKey);
    await fs.mkdir(input, { recursive: true });
    const files = await walk(project.root), manifest = [], overlays = new Map(buffers.map(b => [b.relPath, b])); let total = 0;
    for (const rel of files) {
      if (job.cancelled) throw fail('TEX_CANCELLED', '编译已取消。');
      const located = await this.host.resolveFile(project, rel), stat = await fs.stat(located.abs);
      if (stat.size > MAX_BYTES || total + stat.size > MAX_BYTES) throw fail('TEX_LIMIT', '编译资源超过 64 MiB 限制。');
      const disk = await fs.readFile(located.abs), diskDigest = hash(disk);
      const overlay = overlays.get(rel);
      const draft = overlay || await this.host.readDraftRecord(projectId, rel);
      if (draft?.draftError) throw fail('TEX_DRAFT', `草稿无法读取：${rel}`);
      let active = Boolean(draft && draft.status !== 'saved');
      let bytes = disk;
      if (active) {
        const candidate = Buffer.from(draft.text, 'utf8');
        if (draft.baseDigest === diskDigest) bytes = candidate;
        // A save can land before capture. Use disk only if it is already
        // byte-for-byte the explicit request; never rebase an overlay.
        else if (overlay && disk.equals(candidate)) active = false;
        else throw fail('TEX_CONFLICT', `原件与草稿版本冲突，未编译：${rel}`);
      }
      total += bytes.length; if (total > MAX_BYTES) throw fail('TEX_LIMIT', '编译资源超过 64 MiB 限制。');
      const target = path.join(input, rel); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, bytes);
      await this.host.storage.putRecoveryObject(projectId, bytes);
      manifest.push({ relPath: rel, diskDigest, digest: hash(bytes), draft: Boolean(active), bytes: bytes.length });
    }
    if (!manifest.some(f => f.relPath === config.root) || buffers.some(b => !manifest.some(f => f.relPath === b.relPath))) throw fail('TEX_ROOT', '入口或草稿文件已移除。');
    const base = { schemaVersion: 1, projectId, sequence, buildId, root: config.root, engine: config.engine, engineVersion: version.output.split('\n')[0], files: manifest, snapshotBytes: total, createdAt: new Date().toISOString() };
    await this.host.storage.putRecovery(projectId, 'tex:build:' + buildId, {...base,status:'building'});
    // Preserve aux between serialized builds; remove inputs deleted since the previous snapshot.
    const previous = await this.host.storage.getRecovery(projectId, 'tex:work:' + workKey) ?? [];
    await fs.mkdir(work, { recursive: true });
    for (const rel of previous) if (!files.includes(rel)) await fs.rm(path.join(work, rel), { force: true });
    await fs.cp(input, work, { recursive: true }); await this.host.storage.putRecovery(projectId, 'tex:work:' + workKey, files);
    const cwdRel = path.posix.dirname(config.root), cwd = path.join(work, cwdRel), filename = path.posix.basename(config.root), stem = filename.replace(/\.tex$/i, '');
    const out = path.join(cwd, stem + '.pdf'), syncFile = path.join(cwd, stem + '.synctex.gz');
    // Aux files may survive a build; published artifacts must come from this invocation.
    await fs.rm(out, { force: true });
    await fs.rm(syncFile, { force: true });
    const args = config.engine === 'tectonic'
      ? ['-X', 'compile', '--only-cached', '--untrusted', '--synctex', '--keep-logs', '--keep-intermediates', './' + filename]
      : ['-norc', config.engine === 'xelatex' ? '-xelatex' : config.engine === 'lualatex' ? '-lualatex' : '-pdf', '-interaction=nonstopmode', '-halt-on-error', '-file-line-error', '-synctex=1', '-no-shell-escape', './' + filename];
    const executed = await run(compiler, args, { cwd, env: environment, timeout: this.timeout }, job, this.spawnImpl);
    const log = executed.output; await fs.writeFile(path.join(buildDir, 'build.log'), log);
    const diagnostics = parseTexDiagnostics(log, manifest, work, cwd);
    const diagnosticDigests = new Map();
    for (const diagnostic of diagnostics) {
      const { relPath } = diagnostic;
      if (!diagnosticDigests.has(relPath)) {
        const bytes = await fs.readFile(path.join(input, relPath));
        const entry = manifest.find(file => file.relPath === relPath);
        if (hash(bytes) !== entry.digest) throw fail('TEX_INTEGRITY', '编译源码快照校验失败。');
        diagnosticDigests.set(relPath, hash(normalizedTexText(new TextDecoder().decode(bytes))));
      }
      diagnostic.sourceDigest = diagnosticDigests.get(relPath);
    }
    if (job.cancelled) throw fail('TEX_CANCELLED', '编译已取消。');
    if (executed.code !== 0 || executed.timedOut) throw Object.assign(fail(executed.timedOut ? 'TEX_TIMEOUT' : 'TEX_COMPILE', executed.timedOut ? '编译超时，显示上次成功结果' : '编译失败，显示上次成功结果；请查看诊断'), { diagnostics, log });
    const pdf = await fs.readFile(out); if (pdf.length > MAX_BYTES || !pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw fail('TEX_PDF', '编译未产生有效 PDF。');
    const after = await walk(project.root);
    if (JSON.stringify([...after].sort()) !== JSON.stringify([...files].sort())) throw fail('TEX_CONFLICT', '编译期间项目文件已增删，请重新编译。');
    for (const entry of manifest) {
      const located = await this.host.resolveFile(project, entry.relPath);
      const currentDigest = hash(await fs.readFile(located.abs));
      // An ordinary autosave of exactly the frozen draft is not a concurrent conflict.
      if (currentDigest !== entry.diskDigest && currentDigest !== entry.digest) throw fail('TEX_CONFLICT', `编译期间原件变化：${entry.relPath}；旧预览保留，请重新编译。`);
    }
    await this.host.storage.putRecoveryObject(projectId, pdf);
    await fs.writeFile(path.join(buildDir, 'preview.pdf'), pdf);
    let synctexDigest = null;
    try { if ((await fs.stat(syncFile)).size > MAX_BYTES) throw fail('TEX_LIMIT', 'SyncTeX 产物超过体积限制。'); const data = await fs.readFile(syncFile); await this.host.storage.putRecoveryObject(projectId,data); await fs.writeFile(path.join(buildDir, 'preview.synctex.gz'), data); synctexDigest = hash(data); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const result = { ...base, durationMs: Date.now() - start, pdfDigest: hash(pdf), synctexDigest, diagnostics, log };
    await this.host.storage.putRecovery(projectId, 'tex:build:' + buildId, result); return result;
  }
  async frozenCompare(projectId, loadInputs) {
    if (this.stopping) throw fail('TEX_STOPPED', '应用正在退出。');
    if (this.frozenJobs.size >= 2 || [...this.frozenJobs].some(job => job.projectId === projectId)) throw fail('TEX_BUSY', '同一项目已有 PDF 对比正在编译，请稍候。');
    const job = {projectId, cancelled: false};
    this.frozenJobs.add(job);
    job.completion = this.compileFrozenPair(projectId, loadInputs, job);
    try { return await job.completion; }
    finally { this.frozenJobs.delete(job); }
  }

  compare({ projectId, before, after }, { scope, readReview, readArchive }) {
    const sides = [before, after].map(side => {
      if (!side || typeof side !== 'object' || Array.isArray(side) || Object.keys(side).some(key => !['relPath', 'text', 'version', 'documentSource'].includes(key))) throw fail('INVALID_PAYLOAD', 'PDF 对比文件身份无效。');
      const current = relPath(side.relPath);
      if (!/\.tex$/i.test(current) || typeof side.text !== 'string' || Buffer.byteLength(side.text) > 8 * 1024 * 1024) throw fail('INVALID_PAYLOAD', 'PDF 对比需要两个有效的 TeX 源码版本。');
      return { ...side, relPath: current, documentSource: validateDocumentSource(side.documentSource) };
    });
    const source = sides[0].documentSource;
    const context = validateDocumentSource(scope?.documentSource);
    const samePublication = (a, b) => a.type !== 'project' && b.type !== 'project' && a.workId === b.workId && a.objectId === b.objectId;
    const isOwner = scope?.relPath === sides[0].relPath && (context.type === 'project' ? source.type === 'project' : samePublication(context, source));
    const sameContext = source.type === 'project' ? sides[1].documentSource.type === 'project' : samePublication(source, sides[1].documentSource) && sides[0].relPath === sides[1].relPath;
    if (!sameContext || scope && !isOwner) throw fail('IPC_DENIED', 'PDF 对比文件不属于当前阅读面。');

    return this.frozenCompare(projectId, async () => {
      const project = await this.host.requireProject(projectId);
      let projectFiles;
      const archives = new Map();
      const load = async ({ relPath: current, text, documentSource, version }) => {
        if (documentSource.type === 'project' && version == null) {
          const located = await this.host.resolveFile(project, current);
          if (located.missing) throw fail('TEX_ROOT', '当前项目文件已移除。');
          projectFiles ??= this.comparisonProjectFiles(project);
          const snapshot = await projectFiles;
          const original = snapshot.files.find(file => file.relPath === current);
          if (!original) throw fail('TEX_ROOT', '对比文件不在当前项目的编译文件树中。');
          const bytes = Buffer.from(text, 'utf8');
          if (snapshot.total - original.bytes.length + bytes.length > MAX_BYTES) throw fail('TEX_LIMIT', '编译资源超过 64 MiB 限制。');
          const files = snapshot.files.map(file => file === original ? { relPath: current, bytes } : file);
          return { files, current, live: true };
        }

        if (documentSource.type === 'project') {
          const snapshot = await this.host.documentVersion(projectId, current, version, documentSource);
          if (snapshot.kind !== 'text' || normalizedTexText(snapshot.text) !== normalizedTexText(text)) throw fail('TEX_SNAPSHOT_MISMATCH', '历史正文与所选版本不一致，请重新打开对比。');
          return readTexGitTree(project.root, { commit: snapshot.version?.commit, selectedPath: current, selectedDigest: snapshot.version?.digest, checkPath: relPath, maxBytes: MAX_BYTES });
        }

        const ref = version ?? documentSource.version ?? { kind: 'candidate' };
        const requested = { kind: ref.kind, ...(ref.kind === 'draft' ? { revision: ref.revision } : {}) };
        const snapshot = await this.host.documentVersion(projectId, current, requested, documentSource);
        if (snapshot.kind !== 'text' || normalizedTexText(snapshot.text) !== normalizedTexText(text)) {
          if (version == null && !documentSource.version) throw unavailableTexTree();
          throw fail('TEX_SNAPSHOT_MISMATCH', '冻结正文与所选版本不一致，请重新打开对比。');
        }
        if (ref.digest != null && ref.digest !== snapshot.version?.digest) throw fail('TEX_SNAPSHOT_MISMATCH', '冻结正文摘要与所选版本不一致，请重新打开对比。');
        if (requested.kind === 'draft') throw unavailableTexTree();
        const review = await readReview({ projectId, workId: documentSource.workId, objectId: documentSource.objectId, relPath: current });
        const file = review.files.find(file => file.relPath === current);
        const baseline = requested.kind === 'baseline';
        const selectedDigest = baseline ? file?.baselineDigest : file?.candidateDigest;
        if (!selectedDigest || selectedDigest !== snapshot.version.digest) throw unavailableTexTree();
        if (review.changeSetId && file.changeFileId) {
          const key = `${review.changeSetId}:${file.changeFileId}`;
          if (!archives.has(key)) archives.set(key, readArchive(projectId, { changeSetId: review.changeSetId, fileId: file.changeFileId }));
          const archive = await archives.get(key).catch(() => null);
          if (archive) {
            const files = baseline ? archive.before : archive.after;
            const selected = baseline ? archive.beforePath : archive.afterPath;
            const entry = files.find(file => file.relPath === selected);
            if (entry && hash(entry.bytes) === selectedDigest) return { files, current: selected };
          }
        }
        const selectedPath = baseline ? file.oldPath || current : current;
        const commit = baseline ? review.baselineCommit : file.versions?.find(version => version.kind === 'candidate')?.commit;
        return readTexGitTree(project.root, { commit, selectedPath, selectedDigest, checkPath: relPath, maxBytes: MAX_BYTES });
      };

      const inputs = {};
      for (const [index, side] of ['before', 'after'].entries()) {
        try { inputs[side] = await load(sides[index]); }
        catch (error) { inputs[side] = { error: error.message }; }
      }
      return inputs;
    });
  }

  async comparisonProjectFiles(project) {
    const files = [];
    let total = 0;
    for (const rel of await walk(project.root)) {
      const located = await this.host.resolveFile(project, rel);
      // The selected document on each side gets that side's captured text.
      // For every dependency, including the other selected file, use disk.
      const stat = await fs.stat(located.abs);
      if (stat.size > MAX_BYTES || total + stat.size > MAX_BYTES) throw fail('TEX_LIMIT', '编译资源超过 64 MiB 限制。');
      const bytes = await fs.readFile(located.abs);
      total += bytes.length;
      if (total > MAX_BYTES) throw fail('TEX_LIMIT', '编译资源超过 64 MiB 限制。');
      files.push({ relPath: rel, bytes });
    }
    return { files, total };
  }

  async compileFrozenPair(projectId, loadInputs, job) {
    const inputs = await loadInputs();
    if (job.cancelled) throw fail('TEX_CANCELLED', '编译已取消。');
    if (inputs.before.error && inputs.after.error) return inputs;
    const configured = await this.host.storage.getProject(projectId, 'settings', 'tex');
    const supported = ['xelatex', 'pdflatex', 'tectonic'];
    const tools = Object.fromEntries(await Promise.all(supported.map(async engine => [engine, await executable(engine)])));
    const latexmk = await executable('latexmk');
    if (job.cancelled) throw fail('TEX_CANCELLED', '编译已取消。');
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'nozeli-frozen-tex-'));
    try {
      const compile = async side => {
        try {
          if (job.cancelled) throw fail('TEX_CANCELLED', '编译已取消。');
          const source = inputs[side];
          if (source.error) return source;
          const { files, current } = Array.isArray(source)
            ? { files: source, current: inputs[`${side}Path`] ?? inputs[side === 'before' ? 'afterPath' : 'beforePath'] }
            : source;
          const texts = new Map(files.filter(file => /\.tex$/i.test(file.relPath)).map(file => [file.relPath, file.bytes.toString('utf8')]));
          const config = { engine: configured?.engine };
          const inferred = inferTex({ texts, current, config, tools, hasConfig: Boolean(config.engine), requireReachableRoot: true });
          const root = inferred.root;
          if (!root) throw fail('TEX_ROOT', '无法确定此版本的 TeX 主文档。');
          if (/["'`$;&|<>!]/.test(root)) throw fail('TEX_ROOT', '入口文件名含编译器不支持的特殊字符。');
          if (!supported.includes(inferred.engine)) throw fail('TEX_ENGINE', 'PDF 对比支持 XeLaTeX、pdfLaTeX 和 Tectonic。请在项目中选择其中一种编译引擎。');
          const engine = tools[inferred.engine];
          const compiler = inferred.engine === 'tectonic' ? engine : latexmk;
          if (!engine || !compiler) throw fail('TEX_TOOL_MISSING', `找不到 ${inferred.engine} 的编译工具。`);
          const directory = path.join(temp, side);
          await fs.mkdir(directory);
          for (const file of files) {
            if (job.cancelled) throw fail('TEX_CANCELLED', '编译已取消。');
            const target = path.join(directory, relPath(file.relPath));
            await fs.mkdir(path.dirname(target), {recursive:true});
            await fs.writeFile(target, file.bytes, {flag:'wx'});
          }
          const cwd = path.join(directory, path.posix.dirname(root));
          const filename = path.posix.basename(root);
          const output = path.join(cwd, filename.replace(/\.tex$/i, '.pdf'));
          await fs.rm(output, {force:true});
          const args = inferred.engine === 'tectonic'
            ? ['-X','compile','--only-cached','--untrusted','./'+filename]
            : ['-norc','-bibtex-', inferred.engine === 'xelatex' ? '-xelatex' : '-pdf','-interaction=nonstopmode','-halt-on-error','-file-line-error','-no-shell-escape','./'+filename];
          const env = Object.fromEntries(['SystemRoot','WINDIR','LANG','LC_ALL','USERPROFILE','LOCALAPPDATA','APPDATA','XDG_CACHE_HOME','HOME'].filter(key=>process.env[key]).map(key=>[key,process.env[key]]));
          Object.assign(env,{PATH:[path.dirname(engine),path.dirname(compiler),process.env.PATH].filter(Boolean).join(path.delimiter),TMPDIR:directory,TMP:directory,TEMP:directory,openin_any:'p',openout_any:'p',shell_escape:'f'});
          const result = await run(compiler,args,{cwd,env,timeout:this.timeout},job);
          if (job.cancelled) throw fail('TEX_CANCELLED', '编译已取消。');
          if (result.timedOut) throw fail('TEX_TIMEOUT', '对比版本编译超时。');
          if (result.code !== 0) {
            const diagnostic = parseTexDiagnostics(result.output,files.map(file=>file.relPath),path.posix.dirname(root))[0];
            throw fail('TEX_COMPILE', diagnostic ? `${diagnostic.relPath}:${diagnostic.line} ${diagnostic.message}` : '对比版本编译失败。'+result.output.trim().slice(-1200));
          }
          const stat = await fs.lstat(output);
          if (!stat.isFile() || stat.size > MAX_BYTES) throw fail('TEX_PDF', '编译产物无效或超过 64 MiB。');
          const pdf = await fs.readFile(output);
          if (pdf.toString('ascii',0,5) !== '%PDF-') throw fail('TEX_PDF', '编译未产生有效 PDF。');
          return {pdf, root};
        } catch (error) {
          if (job.cancelled) throw fail('TEX_CANCELLED', '编译已取消。');
          return {error:error.message};
        }
      };
      const before = await compile('before');
      const after = await compile('after');
      return {before, after};
    } finally { await fs.rm(temp,{recursive:true,force:true}); }
  }

  async artifact({ projectId, buildId }) {
    await this.host.storage.requireRegistered(projectId);
    if (typeof buildId !== 'string' || !/^[0-9a-f-]{36}$/.test(buildId)) throw fail('TEX_BUILD', '无效编译版本。');
    const metadata = await this.host.storage.getRecovery(projectId, 'tex:build:' + buildId);
    if (!metadata?.pdfDigest) throw fail('TEX_BUILD', '编译结果不存在。');
    const bytes = await this.host.storage.readRecoveryObject(projectId, metadata.pdfDigest);
    if (hash(bytes) !== metadata.pdfDigest) throw fail('TEX_INTEGRITY', '编译产物校验失败。');
    return { bytes, metadata };
  }
  async sync({ projectId, buildId, relPath: source, text, direction, line, column = 0, page, x, y }) {
    if (this.stopping) throw fail('TEX_STOPPED', '应用正在退出。');
    const project = await this.host.requireProject(projectId); relPath(source);
    if (!['forward', 'inverse'].includes(direction) || typeof text !== 'string' || Buffer.byteLength(text) > 8 * 1024 * 1024 || !/\.(?:tex|sty|cls)$/i.test(source)) throw fail('TEX_SYNC_INPUT', '无效的源码定位请求。');
    if (direction === 'forward' ? !Number.isInteger(line) || line < 1 || line > text.split('\n').length || !Number.isInteger(column) || column < 0 || column > 100000 : !Number.isInteger(page) || page < 1 || page > 100000 || ![x, y].every(n => Number.isFinite(n) && n >= 0 && n <= 20000)) throw fail('TEX_SYNC_INPUT', '无效的源码行或PDF坐标。');
    const { bytes: pdfBytes, metadata } = await this.artifact({ projectId, buildId });
    if (metadata.projectId !== projectId || metadata.buildId !== buildId || !engines.includes(metadata.engine)) throw fail('TEX_BUILD', '构建不属于当前项目。');
    relPath(metadata.root);
    const entry = metadata.files.find(file => file.relPath === source);
    const buildDir = path.join(await this.dir(projectId), 'builds', buildId);
    if (!entry) throw fail('TEX_SYNC_SOURCE', '当前源码不属于此编译结果。');
    const frozen = await this.host.storage.readRecoveryObject(projectId, entry.digest);
    if (hash(frozen) !== entry.digest) throw fail('TEX_INTEGRITY', '编译源码快照校验失败。');
    if (normalizedTexText(text) !== normalizedTexText(frozen.toString('utf8'))) throw fail('TEX_SYNC_STALE', '源码已有修改，等待对应的新编译结果后恢复联动。');
    if (!metadata.synctexDigest) throw fail('TEX_SYNC_MISSING', '此编译结果没有位置映射，无法联动。');
    await fs.mkdir(buildDir,{recursive:true});
    const syncFile = path.join(buildDir, 'preview.synctex.gz');
    const syncBytes = await this.host.storage.readRecoveryObject(projectId,metadata.synctexDigest);
    await fs.writeFile(syncFile,syncBytes);
    await fs.writeFile(path.join(buildDir,'preview.pdf'),pdfBytes);
    const tool = await this.findSynctex();
    if (!tool) throw fail('TEX_SYNC_TOOL', '未安装SyncTeX定位工具；预览可独立阅读。');
    if (this.syncJobs.size >= 4) throw fail('TEX_SYNC_BUSY', '定位请求正在处理。');
    const workRoot = path.join(await this.dir(projectId), 'work', hash(metadata.engine + ':' + metadata.root).slice(0, 16)), cwd = path.join(workRoot, path.posix.dirname(metadata.root));
    for (const file of metadata.files) {
      relPath(file.relPath);
      const target = path.join(workRoot,file.relPath);
      await fs.mkdir(path.dirname(target),{recursive:true});
      await fs.writeFile(target,await this.host.storage.readRecoveryObject(projectId,file.digest));
    }
    const pdf = path.join(buildDir, 'preview.pdf');
    const args = direction === 'forward' ? ['view', '-i', `${line}:${column}:${path.join(workRoot, source)}`, '-o', pdf] : ['edit', '-o', `${page}:${x}:${y}:${pdf}`];
    if (this.stopping) throw fail('TEX_STOPPED', '应用正在退出。');
    const job = { cancelled: false, projectId }; this.syncJobs.add(job);
    try {
      job.completion = run(tool, args, { cwd, timeout: 2000, syncProtocol: true }, job, this.spawnImpl);
      const result = await job.completion;
      if (result.code !== 0 || result.timedOut || job.cancelled) throw fail('TEX_SYNC_QUERY', '位置查询未完成，请稍后重试。');
      const records = parseSynctexResults(result.output);
      if (direction === 'forward') {
        const points = records.filter(r => Number.isInteger(r.Page) && r.Page > 0 && [r.x, r.y].every(n => Number.isFinite(n) && n >= 0 && n <= 20000)).map(r => ({ page: r.Page, x: r.x, y: r.y }));
        return { buildId, relPath: source, points };
      }
      for (const r of records) {
        if (typeof r.Input !== 'string') continue;
        const raw = Buffer.from(r.Input, 'latin1');
        const names = [];
        try { names.push(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)); } catch {}
        if (process.platform === 'win32' && /[^\x00-\x7f]/.test(r.Input)) names.push(decodeWindowsAnsi(raw));
        const candidates = new Set(names.map(name => syncSourcePath(name, workRoot, cwd, metadata.files)).filter(Boolean));
        const target = candidates.size === 1 ? candidates.values().next().value : null;
        if (!target || !Number.isInteger(r.Line) || r.Line < 1) continue;
        const targetEntry = metadata.files.find(file => file.relPath === target), bytes = await this.host.storage.readRecoveryObject(projectId,targetEntry.digest);
        if (hash(bytes) !== targetEntry.digest) throw fail('TEX_INTEGRITY', '定位源码快照校验失败。');
        const frozenText = normalizedTexText(bytes.toString('utf8'));
        if (r.Line > frozenText.split('\n').length) continue;
        // Never route a PDF location into a newer draft or concurrent disk change.
        if (target !== source) {
          const current = await this.host.readFile(projectId, target);
          const draft = await this.host.readDraftRecord(projectId, target);
          const currentText = draft && draft.status !== 'saved' ? draft.text : current.text;
          if (current.sourceChanged || draft?.draftError || draft && draft.status !== 'saved' && draft.baseDigest !== current.digest || normalizedTexText(currentText) !== frozenText) throw fail('TEX_SYNC_STALE', '目标源码已变化，请重新编译后定位。');
        } else await this.host.resolveFile(project, target);
        return { buildId, relPath: target, line: r.Line, column: Number.isInteger(r.Column) && r.Column > 0 ? r.Column : null, sourceDigest: hash(Buffer.from(frozenText)) };
      }
      return { buildId, relPath: null };
    } finally { if (!job.child) this.syncJobs.delete(job); }
  }
  async stopProject(projectId) {
    this.watchEpochs.set(projectId, Symbol()); this.watchers.get(projectId)?.close(); this.watchers.delete(projectId);
    const pending=this.slots.get(projectId);
    if(pending){await this.cancel({projectId});await (await pending).running;}
    const jobs=[...this.syncJobs,...this.frozenJobs].filter(job=>job.projectId===projectId);
    for(const job of jobs){job.cancelled=true;if(process.platform==='win32')await stopTool(job.child);else terminate(job.child);}
    await Promise.allSettled(jobs.map(job=>job.completion)); this.slots.delete(projectId);
  }
  async stopAll() {
    this.stopping=true;
    const syncJobs=[...this.syncJobs,...this.frozenJobs];
    for(const job of syncJobs){job.cancelled=true;if(process.platform==='win32')await stopTool(job.child);else terminate(job.child);}
    for(const watcher of this.watchers.values())watcher.close();this.watchers.clear();
    for(const [projectId] of this.slots)await this.cancel({projectId});
    await Promise.allSettled([...syncJobs.map(job=>job.completion),...[...this.slots.values()].map(async slot=>(await slot).running)]);
  }
}
