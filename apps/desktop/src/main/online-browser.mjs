import {recoveryHeld} from './workspace-recovery-state.mjs';
import {applyViewGeometry} from './view-geometry.mjs';
import {intersectRect} from '../domain/web-window-clip.mjs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {webPageCaptureScript} from './web-page-capture.mjs';
import {normalizeWebUrl, webTitle} from '../domain/web-url.mjs';

const denied = message => Object.assign(new Error(message), {code:'WEB_BROWSER_DENIED'});
const identity = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x20\x7f]/.test(value);

export class OnlineBrowserManager {
  constructor({View, WebContentsView, session, workspace, dialog, hostdialog, onNavigate, downloadDirectory, Menu, discussion}) {
    Object.assign(this, {View, WebContentsView, session, workspace, dialog:dialog ?? hostdialog, onNavigate, downloadDirectory, Menu, discussion});
    this.slots = new Map();
    this.generations = new Map();
    this.recoveryScopes = new Set();
  }
  owner(scope, payload) {
    if (!scope || scope.dead || scope.wc.isDestroyed() || scope.role !== 'surface' || scope.kind !== 'web' || payload.viewId !== scope.viewId || !identity(payload.key)) throw denied('网站页面身份无效。');
    const descriptor = this.workspace.layouts.get(scope.projectId)?.views[scope.viewId];
    if (descriptor?.kind !== 'web') throw denied('网站页面已关闭。');
    return `${scope.wc.id}:${payload.key}`;
  }
  require(scope, payload) {
    const slot = this.slots.get(this.owner(scope, payload));
    if (!slot || !this.alive(slot) || slot.generation !== payload.generation) throw denied('网站页面版本已失效。');
    return slot;
  }
  alive(slot) {
    return !slot.closed && !slot.scope.dead && !slot.scope.wc.isDestroyed() && slot.scope.generation === slot.ownerGeneration && slot.scope.projectId === slot.projectId && this.slots.get(slot.id) === slot;
  }
  allowed(raw, socket = false) {
    try {
      const url = new URL(raw);
      if (!(socket ? ['http:','https:','ws:','wss:'] : ['http:','https:']).includes(url.protocol) || url.username || url.password) return false;
      // WebSockets share the HTTP origin's trust boundary, including loopback.
      if (url.protocol === 'ws:') url.protocol = 'http:';
      if (url.protocol === 'wss:') url.protocol = 'https:';
      const app = this.workspace.origin && new URL(this.workspace.origin);
      if (!app) return true;
      const loopback = host => host === 'localhost' || host.endsWith('.localhost') || /^127(?:\.\d+){3}$/.test(host) || host === '[::1]' || /^\[::ffff:(?:127\.|7f[\da-f]{2}:)/i.test(host);
      const port = value => value.port || (value.protocol === 'https:' ? '443' : '80');
      return url.origin !== app.origin && !(loopback(url.hostname) && loopback(app.hostname) && port(url) === port(app));
    } catch { return false; }
  }
  resourceAllowed(raw) {
    try {
      const url = new URL(raw);
      if (url.protocol === 'data:') return true;
      if (url.protocol === 'blob:') return this.allowed(url.pathname);
      return this.allowed(raw, true);
    } catch { return false; }
  }
  browserSession() {
    if (this.onlineSession) return this.onlineSession;
    const ses = this.session.fromPartition('persist:nozeli-online-web');
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
    ses.webRequest.onBeforeRequest((details, callback) => callback({cancel:!(details.resourceType === 'mainFrame' ? this.allowed(details.url) : this.resourceAllowed(details.url))}));
    ses.on('will-download', (event, item, wc) => {
      const slot = [...this.slots.values()].find(s => s.view.webContents === wc && this.alive(s));
      if (!slot || typeof item?.setSaveDialogOptions !== 'function') {
        event.preventDefault();
        if (slot) this.emit(slot, {error:'下载已阻止：原生文件另存对话框不可用。', download:'blocked'});
        return;
      }
      // Suggested names never become paths, and no file is written until the
      // user explicitly accepts Electron's native Save As dialog.
      const safeName = String(item.getFilename() || 'download').split(/[\\/]/).pop().replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_').replace(/[. ]+$/g, '').slice(0, 180) || 'download';
      item.setSaveDialogOptions({title:'下载网站文件', defaultPath:this.downloadDirectory ? path.join(this.downloadDirectory, safeName) : safeName, properties:['showOverwriteConfirmation']});
      item.once('done', (_event, state) => {
        if (state === 'completed') this.emit(slot, {download:'completed', message:'文件已保存。'});
        else if (state === 'cancelled') this.emit(slot, {download:'cancelled', message:'已取消下载。'});
        else this.emit(slot, {download:'error', error:'网站文件下载失败：' + state});
      });
    });
    this.onlineSession = ses;
    return ses;
  }
  snapshot(slot) {
    const wc = slot.view.webContents, history = wc.navigationHistory;
    return {viewId:slot.scope.viewId, key:slot.key, generation:slot.generation, url:slot.url, title:slot.title, loading:!!wc.isLoading?.(), canGoBack:!!(history?.canGoBack?.() ?? wc.canGoBack?.()), canGoForward:!!(history?.canGoForward?.() ?? wc.canGoForward?.()), error:slot.error ?? null};
  }
  emit(slot, detail = {}) {
    if (!this.alive(slot)) return;
    slot.scope.wc.send('nozeli:web-state', {...this.snapshot(slot), ...detail});
  }
  committed(slot, raw) {
    if (!this.alive(slot) || !this.allowed(raw)) return;
    slot.url = normalizeWebUrl(raw);
    slot.committed = true;
    // A refresh or return to this exact committed address retains its thread.
    // Never move another page's binding, draft, or history to the new address.
    for (const binding of slot.discussionBindings?.values() ?? []) if (binding.url === slot.url) binding.epoch = slot.navigationEpoch;
    slot.title = webTitle(slot.url);
    slot.error = null;
    // Only host-observed committed URLs cross back into trusted layout state.
    slot.persist = (slot.persist ?? Promise.resolve()).then(() => {
      if (this.alive(slot)) return this.onNavigate?.(slot.scope, this.snapshot(slot));
    }).catch(error => this.emit(slot, {error:'网站地址保存失败：' + error.message}));
    this.emit(slot);
  }
  open(scope, payload) {
    const id = this.owner(scope, payload);
    if (!Number.isSafeInteger(payload.generation) || payload.generation < 1 || payload.generation <= (this.generations.get(id) ?? 0)) throw denied('网站页面版本已失效。');
    // An existing live guest must be explicitly closed; never discard its forms.
    if ([...this.slots.values()].some(s => s.scope === scope && !s.closed)) throw denied('请先关闭现有网站页面。');
    const url = normalizeWebUrl(this.workspace.layouts.get(scope.projectId).views[scope.viewId].url);
    if (!this.allowed(url)) throw denied('不能在网站页面中打开 Nozeli 内部地址。');
    const view = new this.WebContentsView({webPreferences:{session:this.browserSession(), sandbox:true, contextIsolation:true, javascript:true, nodeIntegration:false, nodeIntegrationInWorker:false, nodeIntegrationInSubFrames:false, webviewTag:false, webSecurity:true, allowRunningInsecureContent:false, devTools:false, navigateOnDragDrop:false, safeDialogs:true}});
    const slot = {id, scope, key:payload.key, generation:payload.generation, ownerGeneration:scope.generation, projectId:scope.projectId, url, title:webTitle(url), view, container:null, bounds:{x:0,y:0,width:0,height:0}, boundsSequence:-1, clip:null, parentWindow:scope.previewWindow ?? scope.win};
    this.generations.set(id, payload.generation);
    this.slots.set(id, slot);
    const wc = view.webContents;
    view.setVisible(false);
    wc.setWindowOpenHandler(({url}) => {
      if (this.alive(slot) && this.allowed(url)) this.load(slot, url);
      else this.emit(slot, {error:'已阻止非 HTTP(S) 弹出地址。'});
      return {action:'deny'};
    });
    wc.on('will-attach-webview', event => event.preventDefault());
    wc.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame) { slot.navigationEpoch = (slot.navigationEpoch ?? 0) + 1; slot.navigating = true; } });
    wc.on('did-stop-loading', () => { slot.navigating = false; });
    wc.on('context-menu', (_event, params) => {
      if (!this.alive(slot) || !slot.committed || slot.navigating) return;
      const epoch = slot.navigationEpoch, url = slot.url;
      this.Menu?.buildFromTemplate([{label:'加入网页讨论…', click:() => {
        if (!this.alive(slot) || slot.navigationEpoch !== epoch || slot.url !== url || slot.navigating) return;
        const quote = !params.isEditable && params.inputFieldType !== 'password' ? String(params.selectionText ?? '').trim().slice(0,16000) : '';
        slot.discussionBinding = {token:randomUUID(), url, epoch, quote};
        slot.discussionBindings ??= new Map();
        slot.discussionBindings.set(slot.discussionBinding.token,slot.discussionBinding);
        this.emit(slot, {discussionOpen:{token:slot.discussionBinding.token,url,quotePreview:quote.slice(0,120)+(quote.length>120?'…':'')}});
      }}]).popup({window:slot.parentWindow});
    });
    const gate = (event, raw) => {
      const url = typeof raw === 'string' ? raw : event.url;
      const allowed = event.isMainFrame === false ? this.resourceAllowed(url) : this.allowed(url);
      if (!allowed) { event.preventDefault(); this.emit(slot, {error:'已阻止非网站地址或 Nozeli 内部地址。'}); }
    };
    wc.on('will-navigate', gate);
    wc.on('will-frame-navigate', gate);
    wc.on('will-redirect', gate);
    wc.on('will-prevent-unload', event => {
      const leave = this.dialog?.showMessageBoxSync?.(slot.parentWindow, {type:'warning', title:'离开网站？', message:'网站可能有尚未保存的内容。', detail:'离开或关闭后，网站中的未提交表单可能丢失。', buttons:['留在此页','离开'], defaultId:0, cancelId:0}) === 1;
      // Electron's preventDefault here means ignore the site's cancellation.
      if (leave) event.preventDefault();
      else { slot.closeResolve?.({closed:false,cancelled:true}); slot.closeResolve = null; this.emit(slot, {error:'已保留网站中尚未保存的内容。'}); }
    });
    wc.on('did-navigate', (_event, raw) => this.committed(slot, raw));
    wc.on('did-navigate-in-page', (_event, raw, isMainFrame) => { if (isMainFrame) this.committed(slot, raw); });
    for (const name of ['did-start-loading','did-stop-loading','page-title-updated']) wc.on(name, () => this.emit(slot));
    wc.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) { slot.error = description || '网站加载失败'; this.emit(slot); }
    });
    wc.on('render-process-gone', (_event, detail) => { slot.error = '网站进程已退出：' + detail.reason; this.emit(slot); });
    wc.once('destroyed', () => this.release(slot));
    try {
      // Clip-parent model (isolated-preview pattern): the container View is
      // the moving clip mask; the guest WCV lives INSIDE it at full-viewport
      // bounds with a negative offset. The guest's real setBounds then never
      // changes when the mask moves — no guest reflow, no innerWidth jump and
      // no mid-drag capture loss from the renderer resizing under the pointer.
      slot.container = new this.View();
      slot.container.setBorderRadius?.(0);
      slot.container.addChildView(view);
      slot.parentWindow.contentView.addChildView(slot.container);
      this.bounds(scope, {...payload, rect:payload.rect ?? payload.bounds ?? slot.bounds, sequence:0});
      this.load(slot, url);
      return this.snapshot(slot);
    } catch (error) { this.dispose(slot); throw error; }
  }
  load(slot, url) {
    slot.error = null;
    void slot.view.webContents.loadURL(url).catch(error => {
      if (error.code !== 'ERR_ABORTED' && error.errno !== -3) { slot.error = error.message; this.emit(slot); }
    });
  }
  navigate(scope, payload) {
    const slot = this.require(scope, payload), url = normalizeWebUrl(payload.url);
    if (!this.allowed(url)) throw denied('不能打开 Nozeli 内部地址。');
    this.load(slot, url);
    return this.snapshot(slot);
  }
  action(scope, payload) {
    const slot = this.require(scope, payload), wc = slot.view.webContents, history = wc.navigationHistory ?? wc;
    switch (payload.action) {
      case 'back': if (history.canGoBack()) history.goBack(); break;
      case 'forward': if (history.canGoForward()) history.goForward(); break;
      case 'reload': wc.reload(); break;
      case 'stop': wc.stop(); break;
      default: throw denied('未知浏览器操作。');
    }
    return this.snapshot(slot);
  }
  async discussionAction(scope, payload) {
    const slot = this.require(scope, payload), binding = slot.discussionBindings?.get(payload.token);
    if (!binding || payload.token !== binding.token || payload.url !== binding.url) throw denied('网页讨论身份已失效，请从网页菜单重新打开。');
    if (!['read','draft','send','task'].includes(payload.action)) throw denied('未知网页讨论操作。');
    if (typeof this.discussion !== 'function') throw denied('网页讨论服务不可用。');
    const request = {action:payload.action,url:binding.url};
    if (payload.action !== 'read') {
      if (typeof payload.text !== 'string' || payload.text.length > 100000) throw denied('讨论内容无效。');
      request.text = payload.text;
      if (payload.action !== 'draft') {
        if (!identity(payload.messageId) || !payload.text.trim()) throw denied('讨论消息身份或内容无效。');
        request.messageId = payload.messageId;
        const captureEpoch = slot.navigationEpoch;
        const wc = slot.view.webContents;
        const valid = () => this.alive(slot) && slot.committed && !slot.error && !slot.navigating && !wc.isLoading() && slot.navigationEpoch === captureEpoch && binding.epoch === captureEpoch && slot.url === binding.url && normalizeWebUrl(wc.getURL()) === binding.url;
        if (!valid()) throw denied('网页已导航或未加载完成；请返回原网页并确认加载成功后再发送。');
        const captured = await wc.executeJavaScriptInIsolatedWorld(999, [{code:`navigator.onLine ? ${webPageCaptureScript} : null`}]);
        if (!captured) throw denied('网页离线，未发送。请联网后重新加载。');
        if (!valid() || captured?.url !== binding.url) throw denied('提取网页时发生导航，未发送讨论。');
        request.assertLive = () => { if (!valid()) throw denied('网页在发送前已导航，未派发讨论。'); };
        const text = typeof captured.text === 'string' ? captured.text.slice(0,200000) : '';
        if (!text.trim()) throw denied('未提取到网页正文，未发送。请检查原网页。');
        // The capture joins text nodes with newlines, whereas Chromium's
        // selection uses rendered whitespace. Keep the original quote intact.
        const quote = binding.quote;
        if (quote && !text.includes(quote)) {
          const normalized = quote.replace(/\s+/g,' ');
          if (!text.replace(/\s+/g,' ').includes(normalized) && !text.replace(/\n/g,'').replace(/\s+/g,' ').includes(normalized)) {
            throw denied('提取的正文中未找到原选区，未发送。请重新选择并加入网页讨论。');
          }
        }
        request.material = {url:binding.url,title:String(captured.title ?? '').slice(0,2000),text,quote,capturedAt:new Date().toISOString()};
      }
    }
    return this.discussion(slot.projectId, request);
  }
  bounds(scope, payload) {
    const slot = this.require(scope, payload), rect = payload.rect ?? payload.bounds;
    if (!rect || !['x','y','width','height'].every(k => Number.isFinite(rect[k])) || rect.width < 0 || rect.height < 0) throw denied('网站区域无效。');
    // Monotonic layout sequence: a late occlusion/bounds receipt from a previous
    // layout of this same live guest must never move or reclip the new one.
    if (!Number.isSafeInteger(payload.sequence) || payload.sequence <= slot.boundsSequence) throw denied('网站区域布局已过期。');
    // clip is the largest unobstructed portion of the SAME full-viewport rect
    // (CSS px, same space as rect). The guest's layout viewport stays `rect`;
    // only the painted/hit region is clipped, so dragging a discussion window
    // never reflows the page or shrinks the guest bounds.
    const clip = payload.clip ?? null;
    if (clip && (!['x','y','width','height'].every(k => Number.isFinite(clip[k])) || clip.width < 0 || clip.height < 0)) throw denied('网站区域裁切无效。');
    slot.bounds = {...rect}; slot.clip = clip ? {...clip} : null; slot.overlay = !!payload.overlay; slot.boundsSequence = payload.sequence;
    this.refreshScope(scope);
    return {updated:true};
  }
  refreshScope(scope) {
    for (const slot of this.slots.values()) {
      if (slot.scope !== scope || slot.closed) continue;
      const parent = scope.view.getBounds(), zoom = scope.wc.getZoomFactor?.() ?? 1, b = slot.bounds;
      // Isolated-preview clip pattern: the CONTAINER is the moving mask; the
      // guest WCV keeps its full-viewport bounds at a negative offset, so the
      // page layout/innerWidth never change and the guest's real setBounds
      // never happens under a live pointer drag (no capture loss, no reflow).
      const region = slot.clip ? intersectRect(b, slot.clip) : b;
      const x = Math.min(parent.width, Math.max(0, Math.round(region.x * zoom))), y = Math.min(parent.height, Math.max(0, Math.round(region.y * zoom)));
      const width = Math.max(0, Math.min(Math.round(region.width * zoom), parent.width - x)), height = Math.max(0, Math.min(Math.round(region.height * zoom), parent.height - y));
      const visible = this.alive(slot) && !scope.transferring && !recoveryHeld(scope) && !scope.previewRecoveryFailed && !slot.overlay && scope.view.getVisible() && width > 0 && height > 0;
      const fullWidth = Math.round(b.width * zoom), fullHeight = Math.round(b.height * zoom);
      if (fullWidth > 0 && fullHeight > 0) applyViewGeometry(slot.view,{x:Math.round(b.x*zoom)-x,y:Math.round(b.y*zoom)-y,width:fullWidth,height:fullHeight},visible);
      else slot.view.setVisible(false);
      applyViewGeometry(slot.container,{x:parent.x+x,y:parent.y+y,width,height},visible);
    }
  }
  release(slot) {
    if (slot.closed) return;
    slot.closed = true;
    try { slot.parentWindow?.contentView.removeChildView(slot.container);slot.container?.removeChildView(slot.view); } catch {}
    if (this.slots.get(slot.id) === slot) this.slots.delete(slot.id);
    slot.closeResolve?.({closed:true}); slot.closeResolve = null;
  }
  dispose(slot) {
    this.release(slot);
    if (!slot.view.webContents.isDestroyed()) slot.view.webContents.close({waitForBeforeUnload:false});
  }
  close(scope, payload) {
    const slot = this.require(scope, payload);
    if (slot.closing) return slot.closing;
    const promise = new Promise(resolve => { slot.closeResolve = resolve; });
    slot.closing = promise;
    slot.view.webContents.close({waitForBeforeUnload:true});
    if (slot.view.webContents.isDestroyed()) this.release(slot);
    return promise.finally(() => { slot.closing = null; });
  }
  async closeScope(scope) {
    for (const slot of [...this.slots.values()]) {
      if (slot.scope !== scope) continue;
      if (!this.alive(slot)) this.dispose(slot);
      else if (!(await this.close(scope, {viewId:scope.viewId,key:slot.key,generation:slot.generation})).closed) return {closed:false,cancelled:true};
    }
    this.recoveryScopes.delete(scope);
    return {closed:true};
  }
  // Only for an irrecoverable wrapper crash/navigation/destruction. Normal
  // user close must await closeScope so website beforeunload can retain forms.
  forceCloseScope(scope) {
    for (const slot of [...this.slots.values()]) if (slot.scope === scope) this.dispose(slot);
    this.recoveryScopes.delete(scope);
    return {closed:true};
  }
  async closeAll() {
    for (const scope of new Set([...this.slots.values()].map(slot => slot.scope))) {
      if (!(await this.closeScope(scope)).closed) return {closed:false,cancelled:true};
    }
    return {closed:true};
  }
  reparentScope(scope, destination) {
    const moved = [];
    try {
      for (const slot of this.slots.values()) {
        if (slot.scope !== scope || slot.closed || slot.parentWindow === destination) continue;
        const source = slot.parentWindow;
        slot.container?.setVisible(false);
        source.contentView.removeChildView(slot.container); slot.parentWindow = null;
        moved.push({slot,source});
        destination.contentView.addChildView(slot.container); slot.parentWindow = destination;
      }
    } catch (error) {
      const failures = [];
      for (const {slot,source} of moved.reverse()) try {
        slot.parentWindow?.contentView.removeChildView(slot.container); slot.parentWindow = null;
        source.contentView.addChildView(slot.container); slot.parentWindow = source;
      } catch (failure) { failures.push(failure); }
      if (failures.length) { this.holdScope(scope, [destination,...moved.map(m => m.source)]); throw Object.assign(new AggregateError([error,...failures], '网站迁移回滚失败；已保留窗口。'), {previewRollbackFailed:true}); }
      throw error;
    }
  }
  holdScope(scope, parents) {
    scope.recoveryHeld = true;
    scope.previewRecoveryFailed = true;
    scope.previewRecoveryParents ??= new Set();
    for (const parent of parents) if (parent) scope.previewRecoveryParents.add(parent);
    this.recoveryScopes.add(scope);
    for (const slot of this.slots.values()) if (slot.scope === scope) slot.container?.setVisible(false);
  }
  holdsWindow(win) {
    return [...this.recoveryScopes].some(scope => scope.previewRecoveryParents.has(win));
  }
}
