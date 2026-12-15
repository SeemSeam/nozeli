import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {atomicJson, ownedDirectory, readJson, semver, compareVersions, detectInstallation, extractPackage, validatePackage, downloadFile, processIdentity, MAX_ARCHIVE} from './auto-update-files.mjs';
import {archiveResponse} from './auto-update-download.mjs';
import {acquireInstallLock} from './auto-update-helper.mjs';
import {updatePlatformSupport, requireUpdatePlatform} from './auto-update-platform.mjs';
import {prepareMacHelper} from './auto-update-macos.mjs';
export {detectInstallation} from './auto-update-files.mjs';
export {acknowledgeUpdateHealth} from './auto-update-helper.mjs';

const FEED = 'https://api.github.com/repos/SeemSeam/nozeli/releases';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const safeMessage = error => String(error?.message || error).replace(/https?:\/\/[^\s]+/g, '[release endpoint]').slice(0, 300);
export function selectRelease(releases, currentVersion, platform = process.platform, arch = process.arch) {
  if (!Array.isArray(releases)) throw Error('Invalid release feed');
  const prereleases=semver(currentVersion)?.pre.length>0;
  return releases.filter(release => !release.draft && semver(release.tag_name) && (prereleases||!release.prerelease&&!semver(release.tag_name).pre.length) && compareVersions(release.tag_name, currentVersion) > 0).map(release => {
    const version = semver(release.tag_name).version;
    const suffix = platform === 'darwin' && arch === 'arm64' ? 'macos-arm64.zip' : platform === 'linux' && arch === 'x64' ? 'linux-x64.tar.gz' : platform === 'win32' && arch === 'x64' ? 'windows-x64.zip' : null;
    if (!suffix) return null;
    const name = 'Nozeli-' + version + '-' + suffix;
    const assets = release.assets || [];
    const archives = assets.filter(asset => asset.name === name);
    const manifests = assets.filter(asset => asset.name === 'SHA256SUMS.txt');
    if (archives.length !== 1 || manifests.length !== 1 || archives[0].size > MAX_ARCHIVE || manifests[0].size > 256 * 1024) return null;
    return {version, tag: release.tag_name, name, archive: archives[0].browser_download_url, manifest: manifests[0].browser_download_url};
  }).filter(Boolean).sort((a, b) => compareVersions(b.version, a.version))[0] || null;
}
export function manifestChecksum(text, name) {
  const matches = text.split(/\r?\n/).map(line => /^([a-fA-F0-9]{64}) [ *](.+)$/.exec(line)).filter(match => match?.[2] === name);
  if (matches.length !== 1) throw Error('Checksum manifest must contain exactly one matching archive');
  return matches[0][1].toLowerCase();
}

export function formatResetTime(epochSeconds) {
  const date = new Date(epochSeconds * 1000), pad = value => String(value).padStart(2, '0');
  const offset = -date.getTimezoneOffset(), minutes = Math.abs(offset);
  const zone = 'UTC' + (offset < 0 ? '-' : '+') + pad(Math.floor(minutes / 60)) + (minutes % 60 ? ':' + pad(minutes % 60) : '');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds()) + ' ' + zone;
}
export function releaseRequestError(response) {
  const base = 'Release request failed: HTTP ' + response?.status;
  if (response?.status !== 403 && response?.status !== 429) return Error(base);
  // Only throttling confirmed by present, numeric GitHub headers is explained — a missing
  // header must never parse as 0 — and every other 403/429 keeps the bare status so
  // unrelated causes are not mislabeled as rate limiting.
  const count = name => {
    let value = null;
    try { value = response.headers?.get?.(name); } catch { return null; }
    if (typeof value !== 'string' || !/^\d{1,12}$/.test(value = value.trim())) return null;
    return Number(value);
  };
  const remaining = count('x-ratelimit-remaining'), reset = count('x-ratelimit-reset'), retryAfter = count('retry-after');
  if (remaining === 0 && reset !== null && reset >= 1577836800 && reset < 4102444800) return Error(base + ': GitHub anonymous rate limit exhausted (shared per-network quota); quota resets at ' + formatResetTime(reset));
  if (retryAfter !== null && retryAfter <= 86400) return Error(base + ': GitHub rate limit engaged; retry after ' + retryAfter + ' seconds');
  return Error(base);
}
export function trustedRedirectTarget(href) {
  try {
    const url = new URL(href);
    return url.protocol === 'https:' && !url.username && !url.password && ['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname);
  } catch { return false; }
}
export function trustedUpdaterRequest(href, {allowLoopback = false} = {}) {
  try {
    const url = new URL(href);
    if (url.username || url.password) return false;
    if (allowLoopback && url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) return true;
    return trustedRedirectTarget(url.href);
  } catch { return false; }
}
async function boundedText(response, max, signal) {
  if (!response.ok || !response.body) throw releaseRequestError(response);
  const chunks = []; let received = 0;
  for await (const chunk of response.body) {
    signal?.throwIfAborted(); received += chunk.length;
    if (received > max) { await response.body.cancel?.().catch(() => {}); throw Error('Release response exceeds size limit'); }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}
export class AutoUpdater {
  constructor({currentVersion, appRoot, stateDir, canInstall, prepareShutdown, resumeShutdown, quit, onStatus = () => {}, enabled = true, checkInterval = 6 * 60 * 60 * 1000, idleInterval = 30000, dependencies = {}}) {
    if (!semver(currentVersion) || !path.isAbsolute(appRoot) || !path.isAbsolute(stateDir)) throw Error('Invalid updater configuration');
    this.options = {currentVersion, appRoot, stateDir, canInstall, prepareShutdown, resumeShutdown, quit, onStatus, checkInterval, idleInterval};
    this.fetch = dependencies.fetch || globalThis.fetch;
    this.feed = dependencies.feed || FEED;
    this.tagApiBase = dependencies.tagApiBase || 'https://api.github.com/repos/SeemSeam/nozeli';
    // Test endpoints are constructor-only, never supplied by renderer IPC.
    this.testEndpoint = dependencies.allowLoopback === true;
    this.spawn = dependencies.spawn || spawn;
    this.clock = dependencies.now || Date.now;
    this.platformSupport = updatePlatformSupport();
    this.state = {phase: this.platformSupport.checksSupported ? 'stopped' : 'unsupported', currentVersion, availableVersion: null, progress: null, message: this.platformSupport.checksSupported ? '' : this.platformSupport.policy, enabled: this.platformSupport.checksSupported && enabled, supported: false, ...this.platformSupport};
    this.initialized = false; this.running = null; this.installing = false; this.timer = null; this.idleTimer = null;
  }
  status() { return structuredClone(this.state); }
  installationNotice() {
    // detectInstallation collapses marker-less, marker-mismatched, and foreign-platform
    // layouts into null; broken real installations throw their own precise error instead.
    // None of the null cases is necessarily a source checkout, so never claim one.
    if(process.platform==='win32'&&process.arch==='x64')return this.installation&&!this.installation.updater?'当前已登记安装不包含原生健康确认更新协议，仅检查更新；首次须手动安装支持该协议的版本':'当前为源码或未绑定原生安装所有权，仅检查 Windows 更新；通过正式独立安装入口安装支持更新的版本后重试';
    if (!(process.platform === 'linux' && process.arch === 'x64') && !(process.platform === 'darwin' && process.arch === 'arm64')) return '当前平台 ' + process.platform + '/' + process.arch + ' 暂不支持自动安装；保留当前版本，仅执行更新检查';
    return '当前平台或安装布局/权限不支持自动安装；保留当前版本；通过正式安装入口安装后重试';
  }
  async initialize() {
    if (this.initialized) return;
    if (!this.platformSupport.checksSupported) { this.initialized = true; this.installation = null; return; }
    if(process.platform!=='win32')await fs.mkdir(this.options.stateDir,{recursive:true,mode:0o700});
    await ownedDirectory(this.options.stateDir);
    const preferences = await readJson(path.join(this.options.stateDir, 'preferences.json')).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (preferences && typeof preferences.enabled === 'boolean') this.state.enabled = preferences.enabled;
    this.installation = await detectInstallation(this.options.appRoot);
    this.state.supported=Boolean(this.installation&&(this.installation.kind!=='windows'||this.installation.updater===true));
    if(process.platform!=='win32')this.initialized = true;
    // Persisted status is informational only. Candidates are never trusted across restarts.
    if(process.platform==='win32'){
      const recovered=await (await import('./auto-update-windows.mjs')).recoverWindowsUpdate({appRoot:this.options.appRoot,stateDir:this.options.stateDir});
      if(recovered?.failedVersion){this.quarantinedVersion=recovered.failedVersion;this.state.failedVersion=recovered.failedVersion;}
      if(recovered?.message)this.state.message=recovered.message;
      this.windowsPending=recovered?.pending===true;
      this.windowsRecoveryBlocked=recovered?.phase==='error'||recovered?.phase==='recovery-blocked';
      this.windowsAwaitingAcknowledgment=recovered?.awaitingAcknowledgment===true;
      if(recovered?.phase==='error'||recovered?.phase==='recovery-blocked')this.state.phase='error';
      this.initialized = true;
      return;
    }
    const prior = await readJson(path.join(this.options.stateDir, 'handoff.json')).catch(() => null);
    if (prior?.phase === 'rolled-back' && semver(prior.version)) {
      this.quarantinedVersion = prior.version;
      this.state.failedVersion = prior.version;
      this.state.message = 'Update ' + prior.version + ' failed startup and was rolled back; automatic retry is paused. Check manually to retry.';
    }
    if (prior && (['promoting', 'awaiting-health'].includes(prior.phase) || (prior.recovery === true && ['prepared', 'helper-ready', 'recovery-blocked'].includes(prior.phase))) && prior.installation?.root === this.installation?.root) {
      const helper = prior.helperIdentity && await processIdentity(prior.helperIdentity.pid);
      const parent = prior.parent && await processIdentity(prior.parent.pid);
      if ((!helper || helper.start !== prior.helperIdentity.start) && (!parent || parent.start !== prior.parent.start)) {
        const owner = await readJson(path.join(prior.installation.root, '.installer-lock/owner.json'));
        if (owner.token !== prior.token || owner.identity.uid !== process.getuid()) throw Error('Interrupted updater lock identity mismatch');
        this.recovery = prior;
        this.candidate = {path: prior.candidate, version: prior.version};
        this.state.message = 'Interrupted update requires safe idle rollback';
        this.state.availableVersion = prior.version;
      }
    }
  }
  async refreshWindowsRecovery(){
    if(process.platform!=='win32'||!this.initialized)return;
    const recovered=await (await import('./auto-update-windows.mjs')).recoverWindowsUpdate({appRoot:this.options.appRoot,stateDir:this.options.stateDir});
    this.windowsPending=recovered?.pending===true;
    this.windowsRecoveryBlocked=['error','recovery-blocked'].includes(recovered?.phase);
    this.windowsAwaitingAcknowledgment=recovered?.awaitingAcknowledgment===true;
    if(recovered?.failedVersion){this.quarantinedVersion=recovered.failedVersion;this.state.failedVersion=recovered.failedVersion;}
    if(recovered?.message)this.state.message=recovered.message;
  }
  update(fields) {
    Object.assign(this.state, fields);
    if (!this.platformSupport.checksSupported) {
      Object.assign(this.state, {phase: 'unsupported', enabled: false, supported: false, progress: null, availableVersion: null, message: this.platformSupport.policy, ...this.platformSupport});
      this.options.onStatus(this.status());
      return;
    }
    this.options.onStatus(this.status());
    if(this.windowsInitializationFailed)return;
    // Queue state persistence to prevent an older progress write winning a newer phase.
    const snapshot = this.status();
    this.persist = (this.persist || Promise.resolve()).catch(() => {}).then(() => atomicJson(path.join(this.options.stateDir, 'status.json'), snapshot)).catch(() => {});
  }
  async setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw Error('enabled must be boolean');
    if(this.windowsInitializationFailed)return this.status();
    await this.initialize();
    if (!this.platformSupport.checksSupported) return this.status();
    await atomicJson(path.join(this.options.stateDir, 'preferences.json'), {enabled});
    this.update({enabled});
    if (!enabled) this.cancel();
    else if (this.timer) void this.check({automatic: true});
    return this.status();
  }
  async start() {
    if (!this.platformSupport.checksSupported) { await this.initialize(); this.update({}); return this.status(); }
    if(this.windowsInitializationFailed)return this.status();
    try {
      await this.initialize();
    } catch (error) {
      // Optional update storage must not prevent the core workspace from opening.
      // Preserve damaged/unsafe state for inspection; never reset preferences or
      // turn network access back on while initialization is failing.
      clearInterval(this.timer); clearInterval(this.idleTimer);
      this.timer = this.idleTimer = null;
      this.controller?.abort();
      if(process.platform==='win32')this.windowsInitializationFailed=true;
      this.update({phase: 'error', enabled: false, progress: null, message: 'Automatic updates disabled: ' + safeMessage(error)});
      return this.status();
    }
    if (this.timer) return this.status();
    this.update({phase:this.windowsPending?'installing':this.windowsRecoveryBlocked?'error':this.recovery?'ready':this.state.supported?'current':'unsupported',message:this.state.supported?this.state.message:this.installationNotice()});
    this.timer = setInterval(() => { if (this.state.enabled) void this.check({automatic: true}); }, this.options.checkInterval); this.timer.unref?.();
    this.idleTimer = setInterval(() => { if (this.state.enabled) void this.installIfIdle(); }, this.options.idleInterval); this.idleTimer.unref?.();
    if (this.state.enabled) void this.check({automatic: true});
    return this.status();
  }
  stop() {
    clearInterval(this.timer); clearInterval(this.idleTimer); this.timer = this.idleTimer = null;
    this.cancel();
    if (!this.installing) this.update({phase: 'stopped'});
  }
  cancel() { if (!this.installing) this.controller?.abort(); }
  url(value, kind) {
    const url = new URL(value);
    if (this.testEndpoint && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) && url.protocol === 'http:' && !url.username && !url.password) return url.href;
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw Error('Untrusted release URL');
    if (kind === 'feed' && url.origin === 'https://api.github.com' && url.pathname === '/repos/SeemSeam/nozeli/releases') return url.href;
    if (kind === 'asset' && url.origin === 'https://github.com' && url.pathname.startsWith('/SeemSeam/nozeli/releases/download/') && !url.pathname.includes('%')) return url.href;
    throw Error('Untrusted release URL');
  }
  async request(url, kind, signal, range) {
    requireUpdatePlatform();
    const value = this.url(url, kind);
    // GitHub assets redirect to an HTTPS object store; fetch never carries credentials.
    // The production wiring installs a session guard that allowlists the host of every
    // request and redirect hop before it is sent (session.fetch reports no final URL);
    // the final-URL check below still runs on stacks that report one.
    const headers = {'User-Agent': 'Nozeli-updater', 'Accept': kind === 'feed' ? 'application/vnd.github+json' : 'application/octet-stream'};
    if (range) headers.Range = range;
    const response = await this.fetch(value, {signal, credentials: 'omit', headers, redirect: 'follow'});
    if (response.url) {
      const final = new URL(response.url);
      const loopback = this.testEndpoint && final.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(final.hostname);
      if (!loopback && !trustedRedirectTarget(final.href)) throw Error('Unsafe release redirect');
    }
    return response;
  }
  async resolveTagCommit(tag, signal) {
    requireUpdatePlatform();
    const base = new URL(this.tagApiBase);
    const loopback = this.testEndpoint && base.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname);
    if ((!loopback && base.href !== 'https://api.github.com/repos/SeemSeam/nozeli') || base.username || base.password || base.search || base.hash) throw Error('Untrusted tag API');
    const get = async suffix => {
      const response = await this.fetch(base.href.replace(/\/$/, '') + suffix, {signal, credentials: 'omit', headers: {'User-Agent': 'Nozeli-updater', Accept: 'application/vnd.github+json'}, redirect: 'error'});
      return JSON.parse(await boundedText(response, 65536, signal));
    };
    const reference = await get('/git/ref/tags/' + encodeURIComponent(tag));
    if (reference.ref !== 'refs/tags/' + tag) throw Error('GitHub tag reference does not match release');
    let object = reference.object;
    const seen = new Set();
    for (let depth = 0; depth < 8; depth++) {
      if (!object || !/^[a-f0-9]{40}$/.test(object.sha) || seen.has(object.sha)) throw Error('Invalid or cyclic GitHub tag identity');
      if (object.type === 'commit') return object.sha;
      if (object.type !== 'tag') throw Error('Release tag does not resolve to a commit');
      seen.add(object.sha);
      const annotated = await get('/git/tags/' + object.sha);
      if (annotated.sha !== object.sha) throw Error('Annotated tag identity mismatch');
      object = annotated.object;
    }
    throw Error('Annotated release tag exceeds peeling limit');
  }
  async check({automatic = false} = {}) {
    if (!this.platformSupport.checksSupported) return this.status();
    if(this.windowsInitializationFailed)return this.status();
    if (this.running) return this.running;
    if (this.installing) return this.status();
    this.running = this.performCheck({automatic}).finally(() => { this.running = null; });
    const checked=this.running;
    if(process.platform==='win32')void checked.then(status=>{if(status.phase==='ready'&&this.state.enabled)return this.installIfIdle();}).catch(()=>{});
    return checked;
  }
  async performCheck({automatic = false} = {}) {
    if (!this.platformSupport.checksSupported) return this.status();
    let staging, archive, timeout;
    try {
      await this.initialize();
      await this.refreshWindowsRecovery();
      if(this.windowsPending||this.windowsRecoveryBlocked){this.update({phase:'error',message:this.state.message||'原生更新交接尚待核验，未开始另一更新'});return this.status();}
      // Only an explicit host/user check opts into retrying a rolled-back release.
      if (!automatic) this.quarantinedVersion = null;
      if (this.recovery && this.candidate) { this.update({phase: 'ready', message: 'Interrupted update requires safe idle rollback'}); await this.installIfIdle(); return this.status(); }
      this.controller = new AbortController();
      const signal = this.controller.signal;
      timeout = setTimeout(() => this.controller?.abort(Error('Update request timed out')), 30 * 60 * 1000); timeout.unref?.();
      this.update({phase: 'checking', progress: null, message: ''});
      // Bound API enumeration; GitHub's release list is newest-first. Fetch all pages up to
      // 1,000 releases rather than using /latest, which excludes alpha prereleases.
      const releases = [];
      for (let page = 1; page <= 10; page++) {
        const url = new URL(this.url(this.feed, 'feed'));
        url.searchParams.set('per_page', '100'); url.searchParams.set('page', String(page));
        const response = await this.fetch(url, {signal, credentials: 'omit', headers: {'User-Agent': 'Nozeli-updater', Accept: 'application/vnd.github+json'}, redirect: 'error'});
        const items = JSON.parse(await boundedText(response, 8 * 1024 * 1024, signal));
        if (!Array.isArray(items)) throw Error('Invalid releases response');
        releases.push(...items);
        if (items.length < 100) break;
        if (page === 10) throw Error('Release feed exceeds bounded enumeration');
      }
      const applicable = this.quarantinedVersion ? releases.filter(item => !semver(item.tag_name) || compareVersions(item.tag_name, this.quarantinedVersion) !== 0) : releases;
      const release = selectRelease(applicable, this.options.currentVersion);
      if (!release) {
        this.update(this.quarantinedVersion ? {phase: 'error', availableVersion: this.quarantinedVersion, message: 'Update ' + this.quarantinedVersion + ' failed startup and was rolled back; automatic retry is paused. Check manually to retry.'} : {phase: this.state.supported ? 'current' : 'unsupported', availableVersion: null, message: 'No newer applicable release'});
        return this.status();
      }
      this.update({availableVersion: release.version});
      if (!this.state.supported) { this.update({phase: 'unsupported', message: '新版本 ' + release.version + ' 可用；' + this.installationNotice()}); return this.status(); }
      const expectedCommit = await this.resolveTagCommit(release.tag, signal);
      if (this.candidate?.version === release.version && this.candidate.commit === expectedCommit) {
        const validated=await validatePackage(this.candidate.path, release.version, expectedCommit);
        if(this.installation.kind==='windows'&&validated.candidateDigest!==this.candidate.digest)throw Error('Staged Windows candidate changed');
        this.update({phase: 'ready', progress: null, message: 'Verified staged update reused; waiting for safe idle restart'});
        await this.installIfIdle();
        return this.status();
      }
      const manifest = await boundedText(await this.request(release.manifest, 'asset', signal), 256 * 1024, signal);
      const expected = manifestChecksum(manifest, release.name);
      const nonce = crypto.randomUUID();
      if(this.installation.kind==='windows'){
        // The archive's retained read lease excludes writers to its immediate
        // parent. Keep concurrent status and preference writes one level up.
        const {openExperimentalPersistenceParent}=await import('../platform/windows/experimental-persistence.mjs');
        const name='download-'+nonce;
        const parent=openExperimentalPersistenceParent(this.options.stateDir,name);
        let directory;
        try{
          signal.throwIfAborted();
          directory=parent.createPrivateTreeRootExclusive(name);
          directory.syncDirectory();parent.syncDirectory();
        }finally{try{directory?.close();}finally{parent.close();}}
        archive=path.join(this.options.stateDir,name,'update.zip');
      }else archive=path.join(this.options.stateDir,'download-'+nonce+(this.installation.kind==='macos'?'.zip':'.tar.gz'));
      this.update({phase: 'downloading', progress: {received: 0, total: 0}});
      let lastProgress = 0;
      const response = await archiveResponse((transfer, range) => this.request(release.archive, 'asset', transfer, range), signal);
      await downloadFile({response, file: archive, expected, signal, onProgress: progress => {
        if (this.clock() - lastProgress > 200 || progress.received === progress.total) { lastProgress = this.clock(); this.update({progress}); }
      }});
      this.update({phase: 'staging', progress: null});
      const base = this.installation.kind === 'managed' ? path.join(this.installation.root, 'releases') : this.installation.root;
      staging = path.join(base, '.nozeli-staging-' + nonce);
      const extracted = await extractPackage(archive, staging, release.version, signal, expectedCommit, expected);
      const candidate = path.join(base, '.nozeli-update-' + release.version + '-' + nonce + (this.installation.kind === 'macos' ? '.app' : ''));
      let digest;
      if(this.installation.kind==='windows'){
        const before=await validatePackage(extracted,release.version,expectedCommit);
        if(before.autoUpdate!=='native-windows-health-v1')throw Error('Target Windows candidate does not implement update health acknowledgment');
        await (await import('./auto-update-windows-package.mjs')).promoteWindowsUpdatePackage(extracted,candidate,this.installation.root,{signal});
        const after=await validatePackage(candidate,release.version,expectedCommit);
        if(after.candidateDigest!==before.candidateDigest)throw Error('Windows candidate changed during same-volume promotion');
        digest=after.candidateDigest;
      }else{await fs.rename(extracted,candidate);await fs.rmdir(staging);staging=null;}
      this.candidate = {path: candidate, version: release.version, commit: expectedCommit, ...(digest?{digest}:{})};
      this.update({phase: 'ready', message: 'Update downloaded and verified; waiting for safe idle restart'});
      await this.installIfIdle();
    } catch (error) {
      this.update({phase: this.controller?.signal.aborted ? 'current' : 'error', message: this.controller?.signal.aborted ? 'Update cancelled' : safeMessage(error), progress: null});
    } finally {
      clearTimeout(timeout); this.controller = null;
      // A native private staging allocation is retained on cancellation/error;
      // pathname-only recursive deletion cannot prove ownership after drift.
      if(process.platform!=='win32'){
        if (archive) await fs.rm(archive, {force: true}).catch(() => {});
        if (staging) await fs.rm(staging, {recursive: true, force: true}).catch(() => {});
      }
    }
    return this.status();
  }
  async installIfIdle({manual=false} = {}) {
    if (!this.platformSupport.checksSupported) return this.status();
    if(this.windowsInitializationFailed)return this.status();
    if (this.installing || (process.platform==='win32'&&this.running)) {
      const status=this.status();
      if(manual&&status.phase!=='installing')status.message='正在检查更新或确认能否重启，请稍后重试。';
      return status;
    }
    if(this.windowsPending||this.windowsRecoveryBlocked)return this.status();
    if (!this.candidate) {
      if (manual) this.update({message: this.installation ? '请先检查更新，等待下载和校验完成后再安装' : this.installationNotice()});
      return this.status();
    }
    if (!manual && !this.state.enabled) return this.status();
    const mode = {manual};
    const {canInstall, prepareShutdown, quit} = this.options;
    if (![canInstall, prepareShutdown, quit].every(callback => typeof callback === 'function')) { this.update({phase: 'waiting-idle', message: '无法确认应用能否安全退出，请保存工作后重试。'}); return this.status(); }
    this.installing = true;
    let lock, helper, helperRuntime, shutdownAttempted = false;
    const prepare=async()=>{
      shutdownAttempted=true;
      let message='退出前检测到新活动，请处理后重试。';
      if(await prepareShutdown(mode,reason=>{message=reason;})===true)return true;
      this.update({phase:'waiting-idle',message});
      return false;
    };
    try {
      if(process.platform==='win32'){
        await this.refreshWindowsRecovery();
        if(this.windowsPending||this.windowsRecoveryBlocked){this.update({phase:this.windowsPending?'installing':'error',message:this.state.message||'原生更新交接尚待核验'});return this.status();}
      }
      const readiness = await canInstall(mode);
      if (!readiness?.ready) { this.update({phase: 'waiting-idle', message: readiness?.reason || '请确认所有工作已保存后重试。'}); return this.status(); }
      // Revalidate installation identity immediately before taking the shared installer lock.
      const current = await detectInstallation(this.options.appRoot);
      if (!current || current.release !== this.installation.release || current.root !== this.installation.root) throw Error('Installation identity changed');
      const token = crypto.randomBytes(32).toString('hex');
      if(current.kind==='windows'){
        if(!await prepare())return this.status();
        const final=await canInstall(mode);if(!final?.ready){this.update({phase:'waiting-idle',message:final?.reason||'退出前检测到新活动，请处理后重试。'});return this.status();}
        const handoff=await (await import('./auto-update-windows.mjs')).startWindowsUpdateHelper({installation:current,candidate:this.candidate,version:this.candidate.version,expectedCommit:this.candidate.commit,stateDir:this.options.stateDir,token,parent:await processIdentity(process.pid),spawnProcess:this.spawn,clock:this.clock});
        if(handoff?.token!==token||typeof handoff.cancel!=='function')throw Error('Windows helper did not retain the original update authority');
        try{
          const ready=await canInstall(mode);if(!ready?.ready){await handoff.cancel();this.update({phase:'waiting-idle',message:ready?.reason||'交接期间出现新活动，未退出更新'});return this.status();}
          this.update({phase:'installing',message:'原生更新交接已确认，正在正常退出以切换版本'});await quit(mode);
        }catch(error){await handoff.cancel();throw error;}
        return this.status();
      }
      if (!this.recovery) lock = await acquireInstallLock(current.root, token, {macos: current.kind === 'macos'});
      if(!await prepare())return this.status();
      const finalReadiness = await canInstall(mode);
      if (!finalReadiness?.ready) { this.update({phase: 'waiting-idle', message: finalReadiness?.reason || '退出前检测到新活动，请处理后重试。'}); return this.status(); }
      if (this.recovery) {
        const staleLock = path.join(current.root, '.installer-lock');
        const stale = await readJson(path.join(staleLock, 'owner.json'));
        const live = this.recovery.helperIdentity && await processIdentity(this.recovery.helperIdentity.pid);
        if (stale.token !== this.recovery.token || live?.start === this.recovery.helperIdentity?.start) throw Error('Recovery installer still active');
        await fs.rm(staleLock, {recursive: true});
        lock = await acquireInstallLock(current.root, token, {macos: current.kind === 'macos'});
      }
      const journal = path.join(this.options.stateDir, 'handoff.json');
      const handoff = {...(this.recovery || {}), token, installation: this.recovery?.installation || current, candidate: this.candidate.path, version: this.candidate.version, expectedCommit: this.candidate.commit ?? this.recovery?.expectedCommit, parent: await processIdentity(process.pid), phase: 'prepared', recovery: Boolean(this.recovery)};
      await atomicJson(journal, handoff);
      if (this.recovery) this.recovery = handoff;
      const script = fileURLToPath(new URL('./auto-update-helper.mjs', import.meta.url));
      if (current.kind === 'macos') helperRuntime = await prepareMacHelper(current, token);
      const helperEnv = {...process.env};
      for (const key of Object.keys(helperEnv)) if (key.startsWith('NOZELI_UPDATE_') || key === 'NOZELI_DARWIN_PROCINFO') delete helperEnv[key];
      if (current.kind === 'macos') delete helperEnv.ELECTRON_RUN_AS_NODE;
      else helperEnv.ELECTRON_RUN_AS_NODE = '1';
      const diagnosticFile=path.join(this.options.stateDir,'helper-'+token+'.log');
      const diagnostic=current.kind==='macos'?await fs.open(diagnosticFile,'wx',0o600):null;
      try{helper = this.spawn(helperRuntime?.command || path.join(current.release, 'nozeli'), [helperRuntime?.script || script, journal], {env: helperEnv, cwd: current.root, detached: true, stdio: diagnostic ? ['ignore','ignore',diagnostic.fd] : 'ignore'});}finally{await diagnostic?.close();}
      let helperError, helperExit;
      const helperDiagnostic=async()=>diagnostic?(await fs.readFile(diagnosticFile,'utf8')).slice(-4096):'';
      helper.once('error', error => { helperError = error; });helper.once('exit',(code,signal)=>{helperExit={code,signal};});helper.unref?.();
      const deadline = this.clock() + 15000;
      while (this.clock() < deadline) {
        if (helperError) throw helperError;
        if(helperExit)throw Error('Update helper exited before handoff: '+JSON.stringify(helperExit)+' '+await helperDiagnostic());
        const handoff = await readJson(journal);
        if (handoff.token !== token) throw Error('Helper handoff identity changed');
        if (handoff.phase === 'helper-ready') {
          this.update({phase: 'installing', message: 'Restarting to install verified update'});
          await quit(mode);
          lock = null; // helper owns cleanup only after the host accepted quit
          return this.status();
        }
        await sleep(50);
      }
      throw Error('Update helper did not become ready: '+await helperDiagnostic());
    } catch (error) {
      this.update({phase: 'error', message: safeMessage(error)});
    } finally {
      if (lock) {
        if (helper?.pid) { try { process.kill(helper.pid, 'SIGTERM'); } catch {} }
        if (!this.recovery) {
          await fs.rm(lock, {recursive: true, force: true});
          if (helperRuntime) await fs.rm(helperRuntime.directory, {recursive: true, force: true});
        }
      }
      if (this.state.phase !== 'installing' || !shutdownAttempted) {
        this.installing = false;
        if (shutdownAttempted) await this.options.resumeShutdown?.();
      }
    }
    return this.status();
  }
}
