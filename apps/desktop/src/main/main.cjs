if (process.argv.includes('--nozeli-terminal-client')) { require('../agents/system-terminal-entry.cjs'); return; }
// Packaged helper dispatch must precede profile and singleton initialization.
if (process.argv.includes('--nozeli-handoff')) {
  require('../agents/handoff-entry.cjs');
  return;
}
if (process.argv.includes('--nozeli-document')) {
  require('../agents/document-entry.cjs');
  return;
}
const { app, BrowserWindow, BaseWindow, View, WebContentsView, webContents, screen, ipcMain, Menu, shell, clipboard, ClipboardItem, nativeTheme, powerMonitor } = require('electron');
if (process.platform === 'linux') app.setDesktopName('io.nozeli.Nozeli.desktop');
const {WorkspaceWindow} = require('./workspace-window.cjs');
const {buildApplicationMenuTemplate, createMenuDispatcher} = require('./app-menu.cjs');
const {staysResidentAfterLastWindow, quitIntentIsStale, resolveQuitVehicle, decideWindowAllClosed, retainedDuringHold, createCloseAdmission, createWindowCloseStop, requiresQuitWindow, createQuitCleanup} = require('./app-lifecycle.cjs');
let dialog, session;
let DesktopHost, HostError, ops, agents, managedAgents, adminAgent, agentHandlers, lspManager, formatterService, texManager, texLanguage, guidedDemo;
const http = require('node:http');
const { randomUUID, randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {serveStaticAsset} = require('./static-assets.cjs');
const {WindowRecovery,forWindow:windowRecovery} = require('./window-recovery.cjs');
const {createForceQuit} = require('./force-quit.cjs');
let forceQuitting = false;
const forceQuit = createForceQuit({app});
let autoUpdater, acknowledgeUpdateHealth, updateLifecycle, updateFrozen=false, exportClipboardFiles;
const updateFlushWrites=new Set(['workspace.displayView.write','workspace.recovery','file.draft','file.save','file.retain','managed.review.instruction.save','managed.review.save','workspace.reviewDiscussion.flush','workspace.reviewDiscussion.readingState.write']);
let onlineBrowser;
async function closeOnlineBrowsers(){for(const scope of new Set([...onlineBrowser?.slots.values()||[]].map(slot=>slot.scope))){const result=await onlineBrowser.closeScope(scope);if(result?.cancelled||result?.closed===false)throw Object.assign(Error('网站仍有未提交输入，已保留窗口。'),{code:'WEB_CLOSE_CANCELLED'});}}

const APP_ROOT = path.resolve(__dirname, '../..');
const RENDERER_ROOT = path.join(APP_ROOT, 'dist/renderer');
const HIDDEN = process.env.NOZELI_HIDDEN === '1';
const FORCE_VISIBLE = process.env.NOZELI_FORCE_VISIBLE === '1';
const DEBUG_PORT = process.env.NOZELI_DEBUG_PORT || '';
const earlyExternal=[];
let externalRouting,refusedExternal=0;
function receiveExternal(paths,source){
  const bounded=paths.filter(file=>typeof file==='string'&&Buffer.byteLength(file)<=16*1024&&!file.includes('\0'));
  const refused=paths.length-bounded.length;
  if(externalRouting){externalRouting.refused+=refused;void externalRouting.admit(bounded,source).then(()=>revealNavigation()).catch(error=>console.error('external open routing failed',error));}
  else{refusedExternal+=refused;for(const absolutePath of bounded){if(earlyExternal.length<128)earlyExternal.push({absolutePath,source});else refusedExternal++;}}
}
app.on('open-file',(event,file)=>{event.preventDefault();receiveExternal([path.resolve(file)],'open-file');});
const ISOLATED_TEST_INSTANCE = process.env.NOZELI_TEST_INSTANCE === '1';
let installedUpdateTest=false,usingInstalledProfile=false;
if (HIDDEN) {
  app.commandLine.appendSwitch('ozone-platform', process.env.NOZELI_OZONE || 'headless');
  app.disableHardwareAcceleration();
}
if (DEBUG_PORT) app.commandLine.appendSwitch('remote-debugging-port', DEBUG_PORT);
// Wayland + this Electron's Vulkan backend crashes the GPU process during
// startup (exit 133), which kills renderer module evaluation before the shell
// reports ready; --disable-vulkan alone does not stop the cascade. Composite in
// software on Wayland, matching Chromium's own post-crash fallback.
if (process.platform === 'linux' && app.commandLine.getSwitchValue('ozone-platform')==='wayland') app.commandLine.appendSwitch('disable-gpu');
// Speculative DNS has no resource request to fence in an isolated session.
app.commandLine.appendSwitch('dns-prefetch-disable');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.pfb': 'application/octet-stream',
  '.icc': 'application/octet-stream',
};

function startStatic() {
  const styleNonce = randomBytes(24).toString('base64');
  const root = path.resolve(RENDERER_ROOT);
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405).end();
          return;
        }
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        let rel = decodeURIComponent(url.pathname);
        if (rel === '/' || rel === '') rel = process.env.NOZELI_EDITOR_LAB === '1' && ISOLATED_TEST_INSTANCE ? '/editor-lab.html' : '/index.html';
        if (rel.startsWith('/editor-lab')) { if (process.env.NOZELI_EDITOR_LAB !== '1' || !ISOLATED_TEST_INSTANCE) { res.writeHead(404).end(); return; } }
        if (rel.includes('\0') || rel.includes('\\') || !rel.startsWith('/')) {
          res.writeHead(400).end();
          return;
        }
        const abs = path.resolve(root, rel.slice(1));
        if (abs !== root && !abs.startsWith(root + path.sep)) {
          res.writeHead(403).end();
          return;
        }
        await serveStaticAsset(req, res, abs, {
          'content-type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          // The pptist entry page suppresses its own context menu with one
          // inline script; allow exactly that hash (no unsafe-inline).
          ...(rel.startsWith('/ppt-vendor/') ? {'content-security-policy': "default-src 'self'; script-src 'self' 'sha256-WKmn6REn6//A+1yCOLGMpXcVL/noe7RAT/ez0nAAXd4='; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob: data:; media-src 'self' blob: data:; object-src 'none'; frame-src 'none'"} : {}),
        }, {styleNonce, template: rel === '/index.html' || rel === '/editor-lab.html'});
      } catch (error) {
        if (res.headersSent) { if (!res.destroyed) res.destroy(); }
        else res.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
    server.on('error', reject);
  });
}

let host, fileTreeOps, treeMenuItems, nativeFileClipboard, importClipboardFiles, treeRecovery;
let workspaceNative, isolatedPreview, workspaceCapture, projectLifecycle;
let storeSkills, contextTransfer, localSkillImports;
async function finishDrawing({windowId,projectId}={}){
  const active=workspaceCapture?.active;
  if(windowId&&active?.windowId!==windowId||projectId&&active?.projectId!==projectId)return;
  if(active){const owner=workspaceNative.senders.get(active.ownerWc.id);if(owner&&!owner.dead)await workspaceNative.flush([owner]);}
  await workspaceCapture?.shutdown();
}
let projectWatcher;
let allowClose = false;
let quitting = false;
let quitPending=false;
// Explicit quit intent (Cmd+Q / menu Quit / auto-update / forced). It must
// survive the async close barrier that before-quit hands off to; quitPending
// cannot, because that handoff resets it immediately.
let quitIntent = false;
let windowlessQuit = false;      // our own windowless app.quit() re-entry guard
let quitCleanupStarted = false;  // will-quit final cleanup runs exactly once
const closeAdmission = createCloseAdmission();
const quitState = () => ({ quitting, quitIntent, forceQuitting });
// macOS: a close not driven by a quit request keeps the app resident.
const residentClose = () => staysResidentAfterLastWindow(process.platform, quitState());
function resetStaleQuitIntent(recovery) {
  if (!quitIntent) return;
  const snapshot = recovery && typeof recovery.snapshot === 'function' ? recovery.snapshot() : null;
  if (quitIntentIsStale(quitState(), snapshot ? { pending: Boolean(snapshot.pending), prompt: Boolean(snapshot.prompt) } : null)) quitIntent = false;
}
// A resident close keeps the idle runtime reusable; a real quit stops it.
// The shared stop step checks the live close generation before freezing input.
const stopForWindowClose=createWindowCloseStop({residentClose,closeOnlineBrowsers,stopManaged:async()=>{await adminAgent?.stop();await managedAgents?.stop();},stopIdle:()=>agents?.stopIdle?.(),admission:closeAdmission});
// The close barrier finished: every window closes without further guards.
// Only a real quit request commits the process to teardown; on macOS the app
// stays resident for Dock activation over the same server and controllers.
function finalizeWindowClose() {
  const previousQuitting=quitting;
  allowClose = true;
  if (!residentClose()) quitting = true;
  try{
    for (const s of [...workspaceNative.surfaces.values()]) workspaceNative.destroySurface(s);
    for (const r of workspaceNative.windows.values()) { r.closing = true; r.win.close(); }
  }catch(error){allowClose=false;if(!quitCleanupStarted)quitting=previousQuitting;for(const r of workspaceNative.windows.values())if(!r.dead)r.closing=false;throw error;}
  finally{closeAdmission.release();}
}
function forceQuitApplication(){forceQuitting=true;quitting=true;forceQuit();}
let origin = '';
async function syncDocument(payload) {
  if (!workspaceNative) throw new HostError('NOT_READY','编辑界面尚未就绪。');
  return workspaceNative.syncDocument(payload);
}
let restoringNavigation=null;
// The single deduplicated shell-recreation path: the Dock-activate branch,
// external file opens and windowless menu actions all reuse it.
async function ensureShell(){
  if(!workspaceNative||quitting||quitIntent||windowlessQuit||quitCleanupStarted||closeAdmission.held())return null;
  let root=workspaceNative.windows.get('main');
  if(root&&!root.dead)return root;
  restoringNavigation??=Promise.resolve().then(()=>workspaceNative.restoreShell?.()).finally(()=>{restoringNavigation=null;});
  await restoringNavigation;
  return workspaceNative.windows.get('main');
}
async function revealNavigation(){
  if(!workspaceNative)return;
  const root=await ensureShell();
  if(root&&!root.dead){revealWindow(root.win);root.wc.send('nozeli:open-request');}
}

function revealWindow(win) {
  if (!win || HIDDEN || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (typeof win.moveTop === 'function') win.moveTop();
  if (FORCE_VISIBLE) {
    win.setAlwaysOnTop(true, 'floating');
    setTimeout(() => {
      if (!win.isDestroyed()) win.setAlwaysOnTop(false);
    }, 2500).unref?.();
  }
}

function trusted(event, op, payload) {
  return workspaceNative.authorize(event, op, payload);
}

  function testPickPaths() {
    if(usingInstalledProfile&&!installedUpdateTest)return [];
    return (process.env.NOZELI_TEST_PICK || '').split('\n').filter(Boolean);
  }
  function showDirectoryDialog(owner, options) {
    // Native Wayland parent export can stall before the portal receives a request.
    // The unparented overload avoids xdg-foreign; other backends retain modality.
    const ozone=app.commandLine.getSwitchValue('ozone-platform');
    const wayland=process.platform==='linux'&&(ozone==='wayland'||(!ozone&&Boolean(process.env.WAYLAND_DISPLAY)));
    return wayland ? dialog.showOpenDialog(options) : dialog.showOpenDialog(owner, options);
  }
  async function pickDirectory(win, requested) {
    const picks = testPickPaths();
    if (picks.length) return picks.includes(requested) ? requested : picks[0];
    const result = await showDirectoryDialog(win, { properties: ['openDirectory'], title: '选择项目目录' });
    if (result.canceled || !result.filePaths?.[0]) return null;
    return result.filePaths[0];
  }

function respond(error) {
  return {
    ok: false,
    error: {
      code: error.code || 'ERROR',
      message: error.message || String(error),
      details: error.details || {},
    },
  };
}

async function createWindow(server) {
  const address = server.address();
  origin = `http://127.0.0.1:${address.port}/`;
  const win = new WorkspaceWindow({
    centeredProjectTitle: true,
    width: 1440,
    height: 900,
    show: !HIDDEN,
    frame: false,
    title: process.platform==='darwin'?'Nozeli':'选择项目',
    icon: path.join(APP_ROOT,'assets/nozeli.png'),
    backgroundColor: '#f3f4f0',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      preload: path.join(APP_ROOT, 'src/preload/preload.cjs'),
    },
  });
  // Menu actions route to the live navigation shell, never a captured window:
  // a resident macOS app may have no shell at all, so 打开项目… first reopens
  // it through the same Dock-activate path and then delivers the action.
  const menuAction=createMenuDispatcher({shellOf:()=>workspaceNative.windows.get('main'),ensureShell,onError:error=>console.error('menu shell reopen failed',error)});
  const textEdit = action => workspaceNative.editFocusedText(action, webContents.getFocusedWebContents());
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildApplicationMenuTemplate({ menuAction, textEdit })));
  if(process.platform !== 'darwin'){win.setMenu(null);win.setMenuBarVisibility(false);}
  win.webContents.once('did-finish-load', () => revealWindow(win));
  const scope = workspaceNative.registerShell(win);
  externalRouting?.observe(scope);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(origin)) event.preventDefault();
  });
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  const recovery=new WindowRecovery(win,{
    prepareClose:()=>finishDrawing(),
    dialog,settle:async()=>{await workspaceNative.flush([...workspaceNative.senders.values()].filter(r=>r.role==='surface'||r.discussionRow?.workMode));await host.settled();},busy:()=>agents?.busy()||managedAgents?.busy()||adminAgent?.lifecycleBusy(),
    stop:stopForWindowClose,
    forceQuit:forceQuitApplication,
    reveal:()=>revealWindow(win),onClose:finalizeWindowClose,
  });
  win.webContents.on('did-start-navigation',(_event,_url,_inPlace,isMainFrame)=>{if(isMainFrame)recovery.navigation();});
  win.webContents.on('render-process-gone',(_event,details)=>{console.error('renderer gone',details);recovery.rendererGone(details);});
  win.on('closed',()=>recovery.destroyed());
  win.on('close',event=>{
    if(allowClose||quitting||scope.closing)return;
    event.preventDefault();
    resetStaleQuitIntent(recovery);
    if(workspaceNative.currentWindowCount()>1)void finishDrawing({windowId:scope.windowId}).then(()=>workspaceNative.closeWindow(scope)).catch(error=>{console.error('window close failed',error);recovery.offer('save-failed',error,true);});
    else recovery.requestClose();
  });
  win.webContents.on('did-finish-load', () => {
    recovery.loaded();
    revealWindow(win);
    console.log(`NOZELI_DESKTOP_READY ${origin} hidden=${HIDDEN} debugPort=${DEBUG_PORT || 'none'}`);
  });
  await win.loadURL(origin);
  return win;
}

async function main() {
  const {acquireApplicationSingleton}=require('./application-singleton.cjs');
  const {selectedWindowsInstallProfile,verifyWindowsInstallProfile}=await import('../platform/windows/install-profile.mjs');
  const installedProfile=selectedWindowsInstallProfile();
  const installedBinding=installedProfile?await verifyWindowsInstallProfile(installedProfile):null;
  usingInstalledProfile=Boolean(installedBinding);
  const pendingLaunches=[];
  let routeLaunch=null;
  app.on('second-instance',(_event,argv,cwd,additionalData)=>{
    const launch=additionalData?.nozeliLaunch;
    const original=launch?.schema===1&&Array.isArray(launch.argv)&&launch.argv.length<=1024&&launch.argv.every(arg=>typeof arg==='string')&&typeof launch.cwd==='string'&&path.isAbsolute(launch.cwd)&&typeof launch.packaged==='boolean';
    if(ISOLATED_TEST_INSTANCE&&process.env.NOZELI_TEST_SINGLETON_ROOT)console.log('NOZELI_TEST_SINGLETON_LAUNCH '+JSON.stringify({deliveredArgv:argv,deliveredCwd:cwd,original:original?launch:null}));
    const packaged=typeof launch?.packaged==='boolean'?launch.packaged:app.isPackaged;
    if(original){argv=launch.argv;cwd=launch.cwd;}
    if(routeLaunch)routeLaunch(argv,cwd,packaged);else if(pendingLaunches.length<128)pendingLaunches.push({argv,cwd,packaged});else refusedExternal+=Math.max(1,argv.length-(packaged?1:2));
  });
  // No profile resolution, migration, host or Agent creation before this lock.
  // Isolated test instances run synthetic profiles in parallel; they must not
  // kill each other over the OS-account singleton, which guards real launches.
  // Explicit synthetic account scope exercises the real Electron lock without
  // touching this OS account's product singleton or personal profile. Ambient
  // overrides remain ignored outside an isolated test instance.
  const singletonTestRoot=ISOLATED_TEST_INSTANCE?process.env.NOZELI_TEST_SINGLETON_ROOT:null;
  const useSingleton=!ISOLATED_TEST_INSTANCE||singletonTestRoot!=null;
  const singletonRoot=installedProfile?path.join(installedProfile,'application-singleton'):singletonTestRoot;
  if(useSingleton&&!await acquireApplicationSingleton(app,singletonRoot!=null?{root:singletonRoot}:{})){app.exit(0);return;}
  const {parseExternalArguments}=await import('./external-open.mjs');
  routeLaunch=(argv,cwd,packaged=app.isPackaged,source='second-instance')=>{
    const parsed=parseExternalArguments(argv,{packaged,cwd});
    if(externalRouting)externalRouting.refused+=parsed.errors.length;else refusedExternal+=parsed.errors.length;
    receiveExternal(parsed.paths.filter(file=>file!==__filename&&file!==APP_ROOT),source);
  };
  routeLaunch(process.argv,process.cwd(),app.isPackaged,'argv');
  for(const launch of pendingLaunches)routeLaunch(launch.argv,launch.cwd,launch.packaged);
  const {resolveNozeliPaths,initializeNozeliConfiguration,readNozeliConfiguration,completeNozeliConfiguration}=await import('../agents/managed/nozeli-config.mjs');
  const {requireProjectInitializationSupport,projectInitializationSupported}=await import('../agents/managed/project-initialization.mjs');
  const nozeliPaths=resolveNozeliPaths();
  await initializeNozeliConfiguration(nozeliPaths);
  // The temporary lock path was already restored synchronously. Chromium's
  // session must now use the initialized profile, never the lock directory.
  app.setPath('userData',nozeliPaths.desktop);
  app.setPath('sessionData',nozeliPaths.desktop);
  await app.whenReady();
  app.setName('Nozeli');
  if (process.platform === 'darwin') app.dock.setIcon(path.join(APP_ROOT, 'assets/nozeli.png'));
  ({ dialog, session } = require('electron'));
  ({ DesktopHost, HostError, ops } = await import('./host.mjs'));
  const { LanguageServiceManager } = await import('./language-service-manager.mjs');
  const { FormatterService } = await import('./formatter-service.mjs');
  const { AgentRuntime } = await import('../agents/runtime.mjs');
  const { agentOps } = await import('../agents/ipc.mjs');
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => callback(workspaceNative?.allowClipboardWrite(contents, permission, details) === true));
  session.defaultSession.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    if (!workspaceNative || requestingOrigin !== new URL(workspaceNative.origin).origin) return false;
    return workspaceNative.allowClipboardWrite(contents, permission, details);
  });
  host = new DesktopHost(app.getPath('userData'),{onDocumentChange:payload=>workspaceNative?.broadcast('nozeli:document',payload,payload.projectId)});
  const { FileTreeOps } = await import('./file-tree-ops.mjs');
  const {NativeFileClipboard}=await import('./file-clipboard.mjs');
  ({importClipboardFiles}=await import('./file-clipboard-import.mjs'));
  const nativeFiles=process.platform==='win32'?(await import('../platform/windows/file-clipboard.mjs')).createWindowsFileClipboard():undefined;
  nativeFileClipboard=new NativeFileClipboard(clipboard,{ClipboardItem,nativeFiles});
  ({exportClipboardFiles}=await import('./file-clipboard-export.mjs'));
  ({ treeMenuItems } = await import('./file-tree-menu.mjs'));
  fileTreeOps = new FileTreeOps(host, { trash: p => shell.trashItem(p) });
  formatterService = new FormatterService({ host });
  const { TexLanguageService } = await import('./tex-language-service.mjs');
  texLanguage = new TexLanguageService({host, onEvent: payload => workspaceNative?.broadcast('nozeli:lsp',payload,payload.projectId)});
  const { TexBuildManager } = await import('./tex-build-manager.mjs');
  texManager = new TexBuildManager({ host, onEvent: payload => workspaceNative?.broadcast('nozeli:tex',payload,payload.projectId) });
  lspManager = new LanguageServiceManager({ host, userDataDir: app.getPath('userData'), appRoot:APP_ROOT,packaged:app.isPackaged,onEvent: payload => workspaceNative?.broadcast('nozeli:lsp',payload,payload.projectId) });
  // Previous two-slot transcripts are read-only records, never another backend.
  agents = new AgentRuntime({userDataDir:app.getPath('userData')});
  agents.onEvent(event => workspaceNative?.broadcast('nozeli:agent',event,event.projectId));
  agentHandlers = agentOps(agents);
  const {ManagedProjects}=await import('../agents/managed-projects.mjs');
  const {StoreSkills,contextTransfer:transferSkill}=await import('../agents/managed/store-skills.mjs');
  contextTransfer=transferSkill;
  storeSkills=new StoreSkills(path.join(app.getPath('userData'),'store-skills.json'));
  const {LocalSkillImports}=await import('../agents/managed/local-skill-imports.mjs');
  localSkillImports=new LocalSkillImports(path.join(app.getPath('userData'),'local-skill-imports.json'));
  const {capacitySkillPath,capacityConfigKey,reviewedCapacityIdentity,readReviewedCapacity}=await import('../agents/managed/paracloud-migration.mjs');
  const {validateCapacityConfig}=await import('../agents/managed/paracloud-capacity.mjs');
  const {resolveBundledPiRuntime}=await import('../agents/managed/pi-runtime.mjs');
  const {createNozeliPiSource}=await import('../agents/managed/pi-source.mjs');
  const {PiSettingsWorker}=await import('../agents/managed/pi-auth.mjs');
  const piSource=createNozeliPiSource(nozeliPaths);
  let piRuntime=null,piRuntimeError=null;
  try{piRuntime=await resolveBundledPiRuntime({appRoot:APP_ROOT,packaged:app.isPackaged,piHome:piSource.agentDir});}
  catch(error){console.error('Pi runtime resolution',error.message);piRuntimeError=new HostError('PI_RUNTIME_UNAVAILABLE','Nozeli私有Pi运行环境缺失或校验失败；本地阅读和历史仍可用，不会切换系统运行环境。');}
  const piAuth=piRuntime?new PiSettingsWorker({runtime:piRuntime,source:piSource}):null;
  const {ProviderSettings,hasProviderReferences}=await import('../agents/managed/provider-settings.mjs');
  const providerSettings=new ProviderSettings({source:piSource,worker:piAuth,
    onCatalogChanged:()=>workspaceNative?.broadcast('nozeli:workspace-control',{type:'provider-catalog-changed'}),
    onDefaultsSaved:next=>managedAgents.applyModelDefaults(next),getModelSync:()=>managedAgents.modelSync(),onSourceSaved:(provider,info)=>managedAgents.applyProviderUpdate(provider,info),isReferenced:async provider=>{
    if(adminAgent?.referencesProvider(provider))return true;
    for(const controller of managedAgents?.controllers?.values()??[]){
      if(controller.starting?.size)return true;
      for(const session of controller.sessions.values())if(!session.model||session.model.startsWith(provider+'/'))return true;
    }
    return hasProviderReferences({storage:host.storage,agentDir:piSource.agentDir},provider);
  }});
  const {createPrivilegeBroker}=await import('./privilege-broker.mjs');
  // 特权执行代理：真实 OS 机制专用子进程（Linux pkexec+可信系统 python 内联 launcher）；
  // sessionId 只是宿主准入状态，每次执行各自经 OS 提权机制启动，不声明持久 root；
  // capabilities 如实上报可用性（机制缺失/解释器不可信→unavailable，不伪称）。
  const privilegeBroker=createPrivilegeBroker({appRoot:APP_ROOT});
  piSource.modelFor=role=>providerSettings.modelFor(role);
  piSource.roleDefaultsFor=role=>providerSettings.roleDefaultsFor(role);
  const piSessionRuntime=piRuntime?{...piRuntime,args:piRuntime.args.filter(value=>value!==piRuntime.entry)}:null;
  managedAgents=new ManagedProjects({userDataDir:app.getPath('userData'),host,legacy:agents,beforeDocumentOperation:syncDocument,piSource,piRuntime:piSessionRuntime,piAuth,privilegeBroker,modelCatalog:()=>providerSettings.models(),terminalAppRoot:app.isPackaged?APP_ROOT:null});
  managedAgents.localSkillImports=localSkillImports;
  const {AdminAgent}=await import('../agents/admin-agent.mjs');
  const {adminOperation}=await import('./admin-operations.mjs');
  const {AdminMaintenance}=await import('../agents/admin-maintenance.mjs');
  const {AdminDevelopment}=await import('../agents/admin-development.mjs');
  adminAgent=new AdminAgent({userDataDir:app.getPath('userData'),host,providerSettings,piSource,piRuntime:piSessionRuntime,processBudget:managedAgents.processBudget,development:new AdminDevelopment({host,managed:managedAgents}),maintenance:new AdminMaintenance({host,managed:managedAgents,recovery:{preview:payload=>projectLifecycle.preview(payload),execute:payload=>projectLifecycle.execute(payload)}})});
  try{await adminAgent.start();}catch(error){console.error('Admin state unavailable',error.code??'ADMIN_STATE_UNAVAILABLE');}
  // Review-candidate documents reuse the managed controller as their sole
  // content authority; ordinary file.* operations dispatch through it.
  const {createReviewDocumentAdapter,runReviewDecision,stripFlushEnvelope}=await import('./review-documents.mjs');
  host.reviewDocuments=createReviewDocumentAdapter({host,managed:managedAgents});
  managedAgents.onEvent(event=>{workspaceNative?.broadcast('nozeli:agent',event,event.projectId);if(event.kind==='managed-state'&&workspaceNative?.shell&&!workspaceNative.shell.dead&&workspaceNative.shell.projectId!==event.projectId)workspaceNative.shell.wc.send('nozeli:agent',event);if(event.kind==='managed-state'&&(managedAgents.activeProjectId===null||managedAgents.activeProjectId===event.projectId))void workspaceNative?.conversationState(event.projectId,event.state).catch(error=>console.error('conversation connection state',error));});
  const server = await startStatic();
  const {WorkspaceNative}=await import('./workspace-native.mjs');
  const {ProjectWatcher}=await import('./project-watcher.mjs');
  projectWatcher=new ProjectWatcher({onChange:event=>workspaceNative?.broadcast('nozeli:workspace-control',{type:'file-tree-changed',...event},event.projectId),onError:error=>workspaceNative?.broadcast('nozeli:workspace-control',{type:'file-tree-watch-error',...error},error.projectId)});
  const address=server.address();origin=`http://127.0.0.1:${address.port}/`;
  workspaceNative=new WorkspaceNative({BrowserWindow:WorkspaceWindow,WebContentsView,screen,origin,preload:path.join(APP_ROOT,'src/preload/preload.cjs'),icon:path.join(APP_ROOT,'assets/nozeli.png'),userDataDir:app.getPath('userData'),host,hidden:HIDDEN,onClose:async r=>{const recovery=windowRecovery(r.win);if(recovery){resetStaleQuitIntent(recovery);recovery.requestClose();return;}await workspaceNative.flush([...workspaceNative.senders.values()]);if(agents?.busy()||managedAgents?.busy()||adminAgent?.lifecycleBusy()){r.wc.send('nozeli:quit-confirm');return;}await adminAgent?.stop();await managedAgents?.stop();await agents?.stopIdle?.();r.closing=true;for(const s of workspaceNative.projectRecords(r.projectId,r.windowId))workspaceNative.destroySurface(s);r.win.close();}});
  const {ExternalOpenRouting}=await import('./external-open-routing.mjs');
  externalRouting=new ExternalOpenRouting({host,workspace:workspaceNative,notify:()=>{const root=workspaceNative.shell;if(root&&!root.dead)root.wc.send('nozeli:open-request');}});
  externalRouting.refused=refusedExternal;
  for(const row of earlyExternal.splice(0))await externalRouting.admit([row.absolutePath],row.source);
  treeRecovery = new (await import('./tree-recovery.mjs')).TreeRecovery(host,{workspace:workspaceNative});
  workspaceNative.managedAgents=managedAgents;
  const {NativeTooltip}=await import('./native-tooltip.mjs');
  workspaceNative.tooltips=new NativeTooltip({workspace:workspaceNative,BrowserWindow,screen,appRoot:APP_ROOT});
  const {IsolatedPreviewManager}=await import('./isolated-preview.mjs');
  isolatedPreview=new IsolatedPreviewManager({View,WebContentsView,session,workspace:workspaceNative,host,managedAgents,dialog});
  const {NativeReviewDiscussionManager,runReviewDiscard}=await import('./native-review-discussion.mjs');
  workspaceNative.reviewDiscussions=new NativeReviewDiscussionManager({workspace:workspaceNative,BrowserWindow,preload:path.join(APP_ROOT,'src/preload/review-discussion.cjs'),managed:managedAgents,dialog});
  try{const saved=await host.readProfileRecord(path.join(app.getPath('userData'),'appearance.json'),{maxBytes:65536});if(saved){if(['light','dark'].includes(saved.theme))nativeTheme.themeSource=saved.theme;isolatedPreview.setAppearance({palette:saved.palette,mode:nativeTheme.shouldUseDarkColors?'dark':'light'});}}catch(error){console.error('appearance load failed',error.code||'INVALID_RECORD');}
  nativeTheme.on('updated',()=>{isolatedPreview.setAppearance({palette:isolatedPreview.appearance?.palette??'sage',mode:nativeTheme.shouldUseDarkColors?'dark':'light'});});
  workspaceNative.isolatedPreview=isolatedPreview;
  const {OnlineBrowserManager}=await import('./online-browser.mjs');
  const {WebDiscussions}=await import('./web-discussion.mjs');
  const webDiscussions=new WebDiscussions({host,managedAgents});
  const {reduceLayout}=await import('../domain/workspace-layout.mjs');
  onlineBrowser=new OnlineBrowserManager({View,WebContentsView,session,workspace:workspaceNative,dialog,Menu,discussion:(projectId,request)=>webDiscussions.invoke(projectId,request),downloadDirectory:app.getPath('downloads'),onNavigate:async(scope,update)=>{await workspaceNative.serial(scope.projectId,async()=>{if(scope.dead||workspaceNative.senders.get(scope.wc.id)!==scope)return;const layout=await workspaceNative.layout(scope.projectId);if(layout.views[scope.viewId]?.kind!=='web')return;const next=reduceLayout(layout,{type:'webNavigate',viewId:scope.viewId,url:update.url,title:update.title});await workspaceNative.persist(next);workspaceNative.layouts.set(scope.projectId,next);scope.resourceId=next.views[scope.viewId].resourceId;workspaceNative.changed(next);});}});
  workspaceNative.onlineBrowser=onlineBrowser;
  const {WorkspaceCapture}=await import('./workspace-capture.mjs');
  workspaceCapture=new WorkspaceCapture({workspace:workspaceNative,host,deliver:async(session,event)=>{await workspaceNative.deliverDrawing(session,event);}});
  workspaceNative.discardProjectCapture=async projectId=>{if(workspaceCapture?.active?.projectId===projectId)await workspaceCapture.shutdown();};
  const {ProjectLifecycle}=await import('./project-lifecycle.mjs');
  const {reconcileManagedPending}=await import('../agents/managed/managed-storage.mjs');
  projectLifecycle=new ProjectLifecycle({host,workspace:workspaceNative,managed:managedAgents,reconcileManaged:(id,options)=>reconcileManagedPending(host.storage,id,options),trashItem:target=>shell.trashItem(target),beforeStop:async id=>{projectWatcher?.unwatchProject(id);await workspaceNative.projectTerminals.stopProject(id,'project-stop');await texManager?.stopProject(id);await texLanguage?.stopProject(id);await lspManager?.stopProject(id);},protectedRoots:[APP_ROOT,path.dirname(APP_ROOT),nozeliPaths.root]});
  const {createGuidedDemo}=await import('./guided-demo.mjs');
  guidedDemo=await createGuidedDemo({host,workspace:workspaceNative,userDataDir:app.getPath('userData'),appRoot:APP_ROOT,examplesRoot:process.env.NOZELI_GUIDED_DEMO_ROOT||path.join(app.getPath('documents'),'Nozeli Examples')});
  guidedDemo.lifecycle=projectLifecycle;workspaceNative.guidedDemo=guidedDemo;host.guidedDemo=guidedDemo;managedAgents.guidedDemo=guidedDemo;
  const stopManagedUnavailable=host.storage.onUnavailable;
  host.storage.onUnavailable=(id,error)=>{workspaceNative.unavailableProjects??=new Set();if(workspaceNative.unavailableProjects.has(id))return;workspaceNative.unavailableProjects.add(id);const stopped=stopManagedUnavailable(id,error);void Promise.allSettled([stopped,projectLifecycle.beforeStop(id)]).then(results=>{if(results.some(result=>result.status==='rejected'))workspaceNative.broadcast('nozeli:workspace-control',{type:'project-stop-pending',projectId:id,error:{code:'OMP_EXIT_UNCONFIRMED',message:'原生停稳尚未确认，未允许继续执行或清理。'}},id);});workspaceNative.broadcast('nozeli:workspace-control',{type:'project-unavailable',projectId:id,error:{code:error.code,message:error.message}},id);};
  workspaceNative.restoreShell=()=>{if(quitting||quitIntent||windowlessQuit||quitCleanupStarted||closeAdmission.held())throw new HostError('APP_CLOSING','应用正在关闭，未创建新窗口。');allowClose=false;return createWindow(server);};
  workspaceNative.ensureConversation=async(projectId,target)=>{
    if(guidedDemo.isDemo(projectId)){await guidedDemo.verify(projectId);return;}
    // Main chat is frontdesk-only: admitting a conversation must never wake a
    // Worker session. Backend controller Worker tools and explicit review
    // decisions keep their own execution paths.
    if(target!=='frontdesk')throw Object.assign(Error('主对话只连接前台；原 Worker 会话入口已关闭。'),{code:'CONVERSATION_TARGET_REJECTED'});
    try{
    const configuration=await readNozeliConfiguration(nozeliPaths);if(configuration.choiceRequired)throw Object.assign(Error('请先完成 Agent 配置，再打开对话。'),{code:'CONFIG_SETUP_REQUIRED'});
    let status=await managedAgents.connect(projectId,{enable:true});
    if(status.handoff)throw Object.assign(Error('原会话需要确认接手，请在连接与历史中处理。'),{code:'AGENT_HANDOFF_REQUIRED'});
    const starting=managedAgents.controllers.get(projectId)?.starting?.get('frontdesk');if(starting){await starting;status=await managedAgents.status(projectId);}
    const agent=status.state?.agents?.find(a=>a.target==='frontdesk');
    if(!status.ready||!agent||agent.closed||agent.restarting||!['ready','idle','prompt-inflight'].includes(agent.phase))throw Object.assign(Error(status.connectionError?.message||'当前 Agent 会话尚未就绪，请重试连接。'),{code:'AGENT_NOT_READY'});
    }catch(error){await managedAgents.reportConnectionError(projectId,error);throw error;}
  };
  workspaceNative.setupWindow=r=>{
    const recovery=new WindowRecovery(r.win,{dialog,prepareClose:()=>finishDrawing(),settle:async()=>{await workspaceNative.flush([...workspaceNative.senders.values()].filter(record=>record.role==='surface'||record.discussionRow?.workMode));await host.settled();},busy:()=>agents?.busy()||managedAgents?.busy()||adminAgent?.lifecycleBusy(),stop:stopForWindowClose,forceQuit:forceQuitApplication,reveal:()=>revealWindow(r.win),onClose:finalizeWindowClose});
    r.wc.on('did-start-navigation',(_e,_url,_inPlace,isMain)=>{if(isMain)recovery.navigation();});
    r.wc.on('did-finish-load',()=>recovery.loaded());r.wc.on('render-process-gone',(_e,details)=>recovery.rendererGone(details));r.win.on('closed',()=>recovery.destroyed());
  };
  workspaceNative.recover=async(r,details)=>{
    if(r.role!=='surface'||r.recovering)return;r.recovering=true;
    try{const choice=await dialog.showMessageBox(r.win,{type:'warning',title:'内容页面恢复',message:'内容页面已退出，已持久化的文件和草稿保留。',detail:'原因：'+String(details.reason||'未知')+'。重新加载可能丢失尚未收讫的输入，不会重放任务或发送消息。',buttons:['保留现场','重新加载…'],defaultId:0,cancelId:0});if(choice.response!==1||r.dead)return;const confirm=await dialog.showMessageBox(r.win,{type:'warning',message:'确认重新加载内容？未保存的输入可能丢失。',buttons:['取消','重新加载'],defaultId:0,cancelId:0});if(confirm.response===1&&!r.dead){await host.settled();r.wc.reload();}}
    finally{r.recovering=false;}
  };
  app.on('before-quit',event=>{
    if(quitting||quitCleanupStarted)return;
    if(windowlessQuit)return; // our own windowless app.quit() re-entry
    const records=[...workspaceNative.windows.values()];
    const recovery=resolveQuitVehicle(records,windowRecovery);
    resetStaleQuitIntent(recovery);
    if(quitIntent){event.preventDefault();return;} // a live barrier already carries this quit
    const live=records.find(r=>r.win&&!r.dead&&!(typeof r.win.isDestroyed==='function'&&r.win.isDestroyed()));
    if(!live){
      event.preventDefault();
      if(quitPending)return;
      if(requiresQuitWindow({platform:process.platform,hasLiveWindow:false,busy:agents?.busy()||managedAgents?.busy()||adminAgent?.lifecycleBusy()})){
        quitPending=true;
        void ensureShell().then(root=>{quitPending=false;if(!root||root.dead)throw Error('退出确认窗口尚未就绪，应用已保留。');app.quit();}).catch(error=>{quitPending=false;console.error('quit confirmation reopen failed',error);});
        return;
      }
      quitIntent=true;windowlessQuit=true;app.quit();return;
    }
    event.preventDefault();
    if(quitPending)return;
    quitPending=true;
    quitIntent=true; // this barrier must end in a real quit, not a resident close
    if(recovery){
      recovery.requestClose();
      quitPending=false;
      return;
    }
    // Live window without a recovery vehicle: keep the flush/confirm path so
    // the quit never stalls against the window close guards.
    void workspaceNative.onClose(live).catch(error=>console.error('quit failed',error)).finally(()=>{quitPending=false;});
  });
  const {AutoUpdater,acknowledgeUpdateHealth:health,trustedUpdaterRequest}=await import('./auto-update.mjs');acknowledgeUpdateHealth=health;
  const {createUpdateLifecycle}=await import('./update-lifecycle.mjs');
  if(installedBinding&&process.env.NOZELI_TEST_UPDATE_INSTALLATION===installedBinding.installationId&&process.env.NOZELI_TEST_UPDATE_FEED){
    try{
      const url=new URL(process.env.NOZELI_TEST_UPDATE_FEED);
      if(url.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(url.hostname)&&!url.username&&!url.password){
        const {createWindowsDesktopProfileIO}=await import('../platform/windows/desktop-profile.mjs');
        const record=await createWindowsDesktopProfileIO(installedBinding.installRoot).read(path.join(installedBinding.installRoot,'WINDOWS-UPDATE-TEST.json'),{maxBytes:16384});
        if(record.bytes){const proof=JSON.parse(record.bytes.toString('utf8'));installedUpdateTest=proof.schema===1&&proof.synthetic===true&&proof.installationId===installedBinding.installationId&&proof.feed===url.href;}
      }
    }catch(error){console.error('Windows update test authority rejected:',error.code||error.name);}
  }
  const updateTest=installedUpdateTest||ISOLATED_TEST_INSTANCE&&process.env.NOZELI_TEST_UPDATE_FEED&&process.env.NOZELI_CONFIG_ROOT&&process.env.NOZELI_USER_DATA;
  const updateTestOptions=updateTest?{idleInterval:100,dependencies:{feed:process.env.NOZELI_TEST_UPDATE_FEED,tagApiBase:new URL(process.env.NOZELI_TEST_UPDATE_FEED).origin,allowLoopback:true}}:{};
  if(piAuth)providerSettings.catalog.start();
  // Updater traffic uses a dedicated non-persistent session on Chromium's network stack:
  // Node's global fetch ignores the OS proxy and its direct TLS to GitHub's asset CDN is
  // reset (ECONNRESET) here. session.fetch reports no final URL after redirects, so a
  // blocking webRequest guard allowlists the host of every request and redirect hop
  // before it is sent (loopback http only for isolated test instances). Browser cookies
  // are never reused and credentials stay omitted on every request.
  const updateSession=session.fromPartition('nozeli-updater');
  updateSession.webRequest.onBeforeRequest((details,callback)=>callback(trustedUpdaterRequest(details.url,{allowLoopback:updateTest})?{}:{cancel:true}));
  const updateDependencies={...(updateTestOptions.dependencies||{}),fetch:(input,init)=>updateSession.fetch(String(input),{...init,credentials:'omit'})};
  updateLifecycle=createUpdateLifecycle({workspace:workspaceNative,host,managedAgents,agents,adminAgent,powerMonitor,idleSeconds:updateTest?0:60,isClosing:()=>quitting||quitPending||forceQuitting||Boolean(workspaceCapture?.active),freeze:held=>{updateFrozen=held;workspaceNative.broadcast('nozeli:workspace-control',{type:'lifecycle-hold',held});},quit:async()=>{allowClose=true;quitting=true;autoUpdater.stop();app.quit();}});
  autoUpdater=new AutoUpdater({currentVersion:require(path.join(APP_ROOT,'package.json')).version,appRoot:APP_ROOT,stateDir:path.join(app.getPath('userData'),'updates'),enabled:!ISOLATED_TEST_INSTANCE||Boolean(updateTest),...updateLifecycle,...updateTestOptions,dependencies:updateDependencies,onStatus:status=>workspaceNative.broadcast('nozeli:update',status)});
  const {ProjectSearchEngine}=await import('./project-search.mjs');
  const {ProjectSearchSessions}=await import('./project-search-sessions.mjs');
  const {createSearchDocumentReader}=await import('./search-document-process.mjs');
  const searchEnv={};for(const key of ['SystemRoot','WINDIR','TEMP','TMP','HOME','XDG_CACHE_HOME'])if(process.env[key])searchEnv[key]=process.env[key];
  if(piRuntime?.env?.ELECTRON_RUN_AS_NODE)searchEnv.ELECTRON_RUN_AS_NODE=piRuntime.env.ELECTRON_RUN_AS_NODE;
  const readSearchDocument=piRuntime?createSearchDocumentReader({command:piRuntime.command,env:searchEnv}):async()=>{throw new HostError('SEARCH_RUNTIME','独立文档提取运行时不可用，文本搜索不受影响。');};
  const projectSearch=new ProjectSearchSessions({host,workspace:workspaceNative,engine:new ProjectSearchEngine({
    host,readDocument:readSearchDocument,readLabels:async projectId=>(await fileTreeOps.labels({projectId})).labels,
  }),readDocument:readSearchDocument});
  ipcMain.handle('nozeli:file-drop',async(event,paths)=>{
    try{
      const scope=trusted(event,'tree.mutate',{}),projectId=scope.projectId,generation=scope.generation;
      if(scope.role!=='shell'||!projectId||quitting||updateFrozen)throw new HostError('PROJECT_SCOPE_DENIED','只能向当前打开的项目拖入文件。');
      await host.requireProject(projectId);const value=await nativeFileClipboard.drop(paths,event.sender.id,projectId);
      if(scope.dead||scope.projectId!==projectId||scope.generation!==generation){nativeFileClipboard.tickets.delete(value.ticket);throw new HostError('PROJECT_SCOPE_DENIED','项目已切换，请重新拖入。');}
      return {ok:true,value};
    }catch(error){return respond(error);}
  });
  ipcMain.handle('nozeli:invoke', async (event, op, payload) => {
    try {
      const scope=trusted(event,'workspace.bootstrap',{});
      const scopeGeneration=scope.generation;
      if (payload != null && (typeof payload !== 'object' || Array.isArray(payload))) {
        throw new HostError('INVALID_PAYLOAD', 'Payload must be an object.');
      }
      if(typeof op!=='string')throw new HostError('UNKNOWN_OP','Unknown host operation.');
      const boundsScope=op==='workspace.bounds'?{generation:scope.generation,projectId:scope.projectId}:null;
      if(op.startsWith('admin.'))return {ok:true,value:await adminOperation({scope,op,payload:payload??{},admin:adminAgent,prepareSend:()=>managedAgents.initializeResources(),frozen:updateFrozen||quitting||quitPending})};
      if(op==='workspace.tooltip.show'||op==='workspace.tooltip.hide'){
        trusted(event,op,payload??{});
        return {ok:true,value:await workspaceNative.tooltips[op.endsWith('.show')?'show':'hide'](scope,payload??{})};
      }
      if(op==='session.takeOpen'){trusted(event,op,payload??{});throw new HostError('OPEN_PROTOCOL_REQUIRED','外部打开必须通过持久队列与实际显示确认，未移除任何请求。');}
      if(op.startsWith('session.external.')||op==='workspace.externalDisplayed'){
        trusted(event,op,payload??{});
        if(op==='session.external.begin'&&(updateFrozen||quitting||forceQuitting))throw new HostError('UPDATE_RESTART_PENDING','应用正在保留并关闭，打开请求已保留，请稍后重试。');
        return {ok:true,value:await externalRouting.invoke(scope,op,payload??{})};
      }
      // Force quit is a trusted renderer control, not a storage operation. It
      // must remain reachable while another quit invocation awaits flush/stop.
      if (op === 'session.quitChoice' && payload?.choice === 'force') {
        trusted(event, op, payload);
        forceQuitApplication();
        return {ok:true,value:{closing:true,forced:true}};
      }
      await workspaceNative.treeRecovery.journal.ensure(scope);
      payload=await workspaceNative.resolvePayload(scope,op,payload??{});
      if(scope.role==='surface'&&scope.kind==='task-process'&&op.startsWith('managed.')&&op!=='managed.timeline.export')return {ok:true,value:await workspaceNative.taskManagedRead(scope,op,payload)};
      if(['project.search.start','project.search.poll','project.search.cancel','project.search.reveal'].includes(op)){
        trusted(event,op,payload);
        if(scope.role!=='shell')throw new HostError('IPC_DENIED','搜索会话只允许来自当前项目主窗口。');
        return {ok:true,value:await projectSearch[op.slice('project.search.'.length)](scope,payload)};
      }
      if(op==='project.attention.summary'){
        if(scope.role!=='shell')throw new HostError('IPC_DENIED','项目待办摘要仅允许主窗口读取。');
        return {ok:true,value:await managedAgents.projectAttentionSummary(payload)};
      }
      if(op==='workspace.attention.presented'){
        trusted(event,op,payload);
        const generation=scope.generation,projectId=scope.projectId;
        const present=()=>!scope.dead&&scope.generation===generation&&scope.projectId===projectId&&scope.wc.isFocused()&&scope.win.isVisible()&&!scope.win.isMinimized()&&(scope.role==='review-discussion'?workspaceNative.reviewDiscussions.visible(scope.discussionRow):scope.role==='surface'&&scope.kind==='conversation'&&scope.view.getVisible());
        if(!present()||typeof payload.messageId!=='string'||typeof (payload.sessionId||payload.threadId)!=='string'||payload.projectId!==projectId)throw new HostError('PRESENTATION_SCOPE_DENIED','消息尚未在所属前台工作面呈现。');
        const {entry}=await managedAgents.timelineQuery(projectId,'timeline.read',{id:payload.messageId});
        if(!present()||!entry||entry.id!==payload.messageId||entry.sessionId!==(payload.sessionId||payload.threadId)||entry.speaker!=='agent'||entry.streaming||entry.availability==='read-required'||typeof entry.text!=='string'||!entry.text.trim())throw new HostError('PRESENTATION_IDENTITY_DENIED','消息身份或完整内容尚未确认。');
        if(scope.role==='review-discussion'&&!scope.discussionRow.originalIds?.has(entry.id))throw new HostError('PRESENTATION_SCOPE_DENIED','消息不属于当前讨论。');
        if(scope.role==='surface'&&entry.target!=='frontdesk')throw new HostError('PRESENTATION_SCOPE_DENIED','消息不属于当前主对话。');
        const shell=workspaceNative.shell;
        if(shell&&!shell.dead&&shell.projectId===projectId)shell.wc.send('nozeli:workspace-control',{type:'attention-presented',projectId,sessionId:entry.sessionId,threadId:entry.sessionId,messageId:entry.id,revision:entry.revision,objectId:scope.role==='review-discussion'?scope.discussionRow.objectId:entry.objectId});
        return {ok:true,value:{presented:true}};
      }
      if(op.startsWith('update.')){
        if(scope.role!=='shell')throw new HostError('IPC_DENIED','更新操作只允许来自主窗口设置。');
        if(op==='update.preferences'){if(!payload||Object.keys(payload).some(k=>k!=='enabled')||typeof payload.enabled!=='boolean')throw new HostError('INVALID_PAYLOAD','自动更新设置无效。');return {ok:true,value:await autoUpdater.setEnabled(payload.enabled)};}
        if(Object.keys(payload).length)throw new HostError('INVALID_PAYLOAD','更新操作不接受路径或发布源参数。');
        if(op==='update.status')return {ok:true,value:autoUpdater.status()};
        if(op==='update.check')return {ok:true,value:await autoUpdater.check()};
        if(op==='update.install')return {ok:true,value:await autoUpdater.installIfIdle({manual:true})};
        if(op==='update.cancel'){autoUpdater.cancel();return {ok:true,value:autoUpdater.status()};}
        throw new HostError('UNKNOWN_OP','未知更新操作。');
      }
      const heldRetained=(op,payload)=>{const receipt=workspaceNative.receipts.get(payload?.flushRequestId),owned=updateFlushWrites.has(op)&&receipt?.record===scope&&receipt.generation===scope.generation;return retainedDuringHold(op,payload,owned);};
      if(updateFrozen&&!heldRetained(op,payload))throw new HostError('UPDATE_RESTART_PENDING','应用正在保留现场以安装更新，请稍候。');
      if(closeAdmission.held()&&!heldRetained(op,payload))throw new HostError('WORKSPACE_CLOSING','最后一个窗口正在关闭，新输入已暂停；保存与确认仍然允许。');
      if(op.startsWith('web.')){
        trusted(event,op,payload);if(scope.role!=='surface'||scope.kind!=='web'||payload.viewId!==scope.viewId)throw new HostError('IPC_DENIED','网站操作不属于当前网页工作面。');
        const method=op.slice(4);if(!['open','bounds','navigate','action','close','discussionAction'].includes(method))throw new HostError('UNKNOWN_OP','未知网站操作。');
        const dispatch=method==='discussionAction'&&['send','task'].includes(payload.action);
        if(dispatch&&workspaceNative.lifecycle.has(scope.projectId))throw new HostError('PROJECT_LIFECYCLE_ACTIVE','项目正在保留并关闭，问题与草稿已保留。');
        const run=()=>onlineBrowser[method](scope,payload);
        return {ok:true,value:await (dispatch?host.storage.withProjectOperation(scope.projectId,run):run())};
      }
      if(op.startsWith('project-terminal.')){
        trusted(event,op,payload);
        return {ok:true,value:await workspaceNative.projectTerminals.invoke(scope,op,payload??{})};
      }
      if(['material.attach','material.attachPath'].includes(op))payload={...payload,projectId:scope.projectId};
      if(op==='material.read'&&payload.projectId!==scope.projectId)throw new HostError('PROJECT_SCOPE_DENIED','附件不属于当前项目');
      if(scope.role==='shell'&&['project.open','project.retry','workspace.project'].includes(op)&&payload?.projectId){
        try{const available=await projectLifecycle.ensureProjectAvailable(payload.projectId);payload={...payload,projectId:available.projectId};}
        catch(error){void managedAgents.diagnoseProject(payload.projectId,error).catch(()=>{});throw error;}
      }
      const admissionProject=payload?.projectId??scope.projectId;
      const openDeadline=op==='workspace.reviewDiscussion.show'?performance.now()+15000:undefined;
      let admissionTimer;
      const execute=async()=>{
      if(boundsScope&&(scope.dead||scope.generation!==boundsScope.generation||scope.projectId!==boundsScope.projectId))return {ok:true,value:{stale:true}};
      if(openDeadline!==undefined){
        clearTimeout(admissionTimer);
        if(performance.now()>=openDeadline)throw new HostError('REVIEW_OPEN_TIMEOUT','打开讨论超时：等待项目准入。请重试');
      }
      trusted(event,op,payload??{});
      if(boundsScope&&!Number.isSafeInteger(payload?.navigationGeneration))throw new HostError('INVALID_BOUNDS','工作面视口缺少导航代次。');
      if(op.startsWith('workspace.demoControls.'))return {ok:true,value:await workspaceNative.invoke(scope,op,payload??{})};
      // Admission is established before asynchronous business work begins.
      // Business payloads stay strict: the admission envelope is consumed by
      // authorize/assertRecoveryAdmission/lifecycleFlushOwner above and never
      // reaches managed.review.* or other controllers.
      const businessPayload=stripFlushEnvelope(payload??{});
      if(op==='ppt.draft'&&payload.model===undefined&&scope.role==='surface'&&(scope.treeRecoveryHolds?.size||scope.readOnly)){
        const retained=await workspaceNative.readDocument(scope,{projectId:scope.projectId,relPath:scope.relPath,documentSource:scope.documentSource});
        if(retained.treeRecoveryRetained)return {ok:true,value:{model:retained.treeRecoverySnapshot?.candidate?.model??null,sourceChanged:false}};
        if(scope.treeRecoveryHolds?.size)throw new HostError('TRANSFER_HELD','原演示文稿仍在恢复保护中。');
      }
      const intakeRead=op==='managed.intake.reconcile',intakeWithdraw=op==='managed.intake.withdraw';
      if((intakeRead||intakeWithdraw)&&(scope.role!=='shell'||!scope.projectId||payload.projectId!==scope.projectId||workspaceNative.activeProjectId!==scope.projectId||guidedDemo.isDemo(scope.projectId)))throw new HostError('IPC_DENIED','仅当前真实项目的主窗口可以核对或撤销请求。');
      if(op.startsWith('managed.frontdesk.memory.'))throw new HostError('IPC_DENIED','请从项目前台对话的技能列表发起交接。');
      if(op.startsWith('demo.'))return {ok:true,value:await guidedDemo.invoke(scope,op,payload??{})};
      if(admissionProject&&guidedDemo.isDemo(admissionProject)){
        await guidedDemo.verify(admissionProject);
        if(op==='config.status')return {ok:true,value:{choiceRequired:false,source:'demo-fixture',demo:true}};
        if(op.startsWith('managed.'))return {ok:true,value:await guidedDemo.managed(op,{...payload,projectId:admissionProject})};
        if(op.startsWith('agents.')&&!['agents.messages','agents.reports'].includes(op))throw new HostError('DEMO_NATIVE_DISABLED','演示副本禁止原生 Agent、模型及终端启动。');
        if(['report.copySource','report.export','report.artifact.export'].includes(op))throw new HostError('DEMO_NATIVE_DISABLED','演示报告请从示例项目文件读取或另存。');
      }
      // A stuck lifecycle hold must not dead-lock the remove entry itself:
      // project.remove alone bypasses this blanket assertActive and is then
      // validated by ProjectLifecycle.removeProject's conservative guard;
      // ordinary writes stay blocked while any hold exists.
      if(admissionProject&&!['managed.collaboration.status','managed.model.options','managed.fault.status','managed.fault.results','managed.work.control.status','workspace.recovery','workspace.recovery.list','workspace.recovery.detail','workspace.recovery.object','workspace.recovery.export','workspace.recovery.tree.preview','workspace.recovery.tree.settle','session.flushed','workspace.bootstrap','project.lifecycle.preview','project.lifecycle.execute','project.lifecycle.reconcile','project.remove','project.open','project.retry'].includes(op)&&!workspaceNative.lifecycleFlushOwner(scope,payload?.flushRequestId,op,payload))host.storage.assertActive(admissionProject);
      if(op.startsWith('store.')){
        const {projectId}=businessPayload;
        const isMemory=/^store\.memory\.(available|list|sources|prepare|adopt)$/.test(op),action=op.split('.').at(-1);
        const conversationOwner=()=>isMemory&&scope.role==='surface'&&scope.kind==='conversation'&&scope.conversationTarget==='frontdesk'&&Boolean(projectId)&&['available','sources','prepare'].includes(action);
        const assertCurrent=()=>{
          if((scope.role!=='shell'&&!conversationOwner())||scope.dead||scope.generation!==scopeGeneration||scope.held||scope.transferring||scope.recoveryHeld||scope.syncHolds?.size||workspaceNative.senders.get(scope.wc.id)!==scope)throw new HostError('IPC_DENIED','此窗口不能执行该技能操作。');
          if(projectId!==undefined){
            if(!projectId||scope.projectId!==projectId||workspaceNative.activeProjectId!==projectId||guidedDemo.isDemo(projectId))throw new HostError('PROJECT_SCOPE_DENIED','资源商店操作不属于当前真实项目。');
            host.storage.assertActive(projectId);
          }
        };
        assertCurrent();
        if(op.startsWith('store.imports.')){
          const project=projectId===undefined?null:await host.requireRegisteredProject(projectId);
          assertCurrent();
          if(['prepareMigration','reviewedList','capacityConfig','saveCapacityConfig'].includes(action)){
            const fields=action==='saveCapacityConfig'?['projectId','config']:['projectId'];
            if(!project||Object.keys(businessPayload).some(key=>!fields.includes(key)))throw new HostError('INVALID_PAYLOAD','请在明确选定的项目中操作。');
            if(action==='prepareMigration')return {ok:true,value:await adminOperation({scope,op:'admin.prepareSkillMigration',payload:{projectId},admin:adminAgent,frozen:updateFrozen||quitting||quitPending})};
            if(action==='reviewedList'){
              const {state}=await managedAgents.projectionSource(projectId);assertCurrent();
              return {ok:true,value:state.works.slice().reverse().flatMap(work=>{const objectId=work.closure?.binding?.objectId;return reviewedCapacityIdentity(state,work.id,objectId)?[{workId:work.id,objectId,relPath:capacitySkillPath,name:work.name}]:[];}).slice(0,32)};
            }
            if(action==='saveCapacityConfig'){
              const {config}=businessPayload;
              if(config!==null&&(!validateCapacityConfig(config)||Object.keys(config).some(key=>!['sshAlias','partition','allowJobWrites'].includes(key))||!Object.hasOwn(config,'sshAlias')||!Object.hasOwn(config,'partition')||config.allowJobWrites!==undefined&&typeof config.allowJobWrites!=='boolean'))throw new HostError('INVALID_PAYLOAD','ParaCloud 连接或作业授权无效。');
              assertCurrent();await host.storage.putLocal(projectId,capacityConfigKey,config);
            }
            const row=await host.storage.getLocalRecord(projectId,capacityConfigKey);assertCurrent();return {ok:true,value:row?.value??null};
          }
          const value=await localSkillImports.invoke(action,businessPayload,{project,assertCurrent,analyze:async input=>{await managedAgents.initializeResources();assertCurrent();return adminAgent.analyzeSkills(input);},readReviewed:async ref=>{
            assertCurrent();const {state}=await managedAgents.projectionSource(projectId);
            return readReviewedCapacity({state,project,...ref});
          }});
          if(projectId&&['enable','disable','install'].includes(action)){
            try{workspaceNative.broadcast('nozeli:workspace-control',{type:'imported-skills-changed',projectId},projectId);}catch(error){console.error('Local skill refresh notification',error.code??'IPC_UNAVAILABLE');}
          }
          return {ok:true,value};
        }
        if(!isMemory&&!/^store\.skills\.(list|install|uninstall|enable|disable)$/.test(op))throw new HostError('UNKNOWN_OP','未知商店操作。');
        const project=projectId===undefined?null:await host.requireRegisteredProject(projectId);
        if(isMemory&&action==='available'){
          if(!project||Object.keys(businessPayload).some(key=>key!=='projectId'))throw new HostError('INVALID_PAYLOAD','技能项目参数无效。');
          try{await storeSkills.use(contextTransfer,'frontdesk',project,assertCurrent,()=>null);}
          catch(error){if(error.code==='STORE_SKILL_NOT_ENABLED')return {ok:true,value:false};throw error;}
          assertCurrent();return {ok:true,value:true};
        }
        const value=isMemory?await storeSkills.use(contextTransfer,'frontdesk',project,assertCurrent,()=>managedAgents.frontdeskMemory(op,businessPayload,assertCurrent)):
          await storeSkills.invoke(action,businessPayload,{project,assertCurrent,active:(id,role)=>id===contextTransfer&&role==='frontdesk'&&[...managedAgents.controllers.values()].some(c=>c.store.state.jobs.some(j=>(j.type==='frontdesk-memory'||['work-handoff','handoff-dispatch'].includes(j.context?.restrictedMode))&&['queued','running','transferring'].includes(j.status)))});
        assertCurrent();return {ok:true,value};
      }
      if(['project.lifecycle.preview','project.lifecycle.execute','project.lifecycle.reconcile'].includes(op)){
        if(scope.role!=='shell')throw new HostError('IPC_DENIED','只能在主窗口管理项目');
        const projectId=op==='project.lifecycle.execute'?projectLifecycle.tokens.get(payload.token)?.projectId:payload.projectId;
        const reset=op.endsWith('preview')?payload.action==='reset-project':op.endsWith('execute')?projectLifecycle.tokens.get(payload.token)?.action==='reset-project':false;
        if(reset&&op.endsWith('execute')&&workspaceCapture?.active?.projectId===projectId)await workspaceCapture.shutdown();
        if(projectId&&!reset)await finishDrawing({projectId});
        if(op.endsWith('preview'))return {ok:true,value:await projectLifecycle.preview(payload)};
        if(op.endsWith('reconcile'))return {ok:true,value:await projectLifecycle.reconcile(payload)};
        return {ok:true,value:await projectLifecycle.execute(payload)};
      }
      if(op==='project.retry'){if(scope.role!=='shell')throw new HostError('IPC_DENIED','仅主窗可重试项目');await managedAgents.stopProject(payload.projectId);const value=await host.storage.retry(payload.projectId);workspaceNative.unavailableProjects?.delete(payload.projectId);return {ok:true,value};}
      if(op==='workspace.recovery.settle'){if(scope.role!=='shell')throw new HostError('IPC_DENIED','仅主窗可明确结算保留成果');return {ok:true,value:await projectLifecycle.settleManaged(payload)};}
      if(['workspace.recovery.tree.preview','workspace.recovery.tree.settle'].includes(op)){
        if(scope.role!=='shell')throw new HostError('IPC_DENIED','仅主窗口可核对文件操作');
        const generation=scope.generation,owner=String(event.sender.id)+':'+generation;
        const guard=()=>{if(scope.dead||scope.generation!==generation||event.sender.isDestroyed())throw new HostError('IPC_DENIED','核对窗口已变化，请重新查看。');};
        return {ok:true,value:await treeRecovery[op.endsWith('.preview')?'preview':'settle'](payload,owner,guard)};
      }
      if(op==='workspace.recovery.export'){
        if(scope.role!=='shell'||!payload||Object.keys(payload).some(key=>!['projectId','id','revision','version','reference','receiptId'].includes(key))||typeof payload.id!=='string'||! /^(workspace:|tree-operation:|managed:(pending:|object-pending:|publication:))/.test(payload.id)||!Number.isSafeInteger(payload.revision)||payload.revision<1||typeof payload.version!=='string'||! /^[a-f0-9]{64}$/.test(payload.version)||payload.reference!==undefined&&!['object','report','receipt'].includes(payload.reference))throw new HostError('IPC_DENIED','仅主窗口可导出其登记项目的恢复记录');
        const {exportRecoveryRecord}=await import('./recovery-export.mjs');
        return {ok:true,value:await exportRecoveryRecord({storage:host.storage,dialog,scope,...payload})};
      }
      if(op==='workspace.capture.begin')return {ok:true,value:await workspaceCapture.begin(scope,payload??{})};
      if(op.startsWith('workspace.capture.'))return {ok:true,value:await workspaceCapture.invoke(event,op.slice('workspace.capture.'.length),payload??{})};
      if(op==='settings.appearance.read'||op==='settings.appearance.save'){
        return await host.metaLock(async()=>{
        const file=path.join(app.getPath('userData'),'appearance.json');
        if(op==='settings.appearance.read'){
          return {ok:true,value:await host.readProfileRecord(file,{maxBytes:65536})};
        }
        if(!payload||Object.keys(payload).some(k=>!['theme','palette','font','size'].includes(k))||!['system','light','dark'].includes(payload.theme)||(Object.hasOwn(payload,'palette')&&!['sage','slate'].includes(payload.palette))||!['system','sans','serif','mono'].includes(payload.font)||!Number.isInteger(payload.size)||payload.size<12||payload.size>20)throw new HostError('INVALID_PAYLOAD','外观配置无效。');
        if(!Object.hasOwn(payload,'palette')){
          let palette='sage';
          const previous=await host.readProfileRecord(file,{maxBytes:65536});if(['sage','slate'].includes(previous?.palette))palette=previous.palette;
          payload={...payload,palette};
        }
        await host.writeProfileRecord(file,payload);
        workspaceNative.broadcast('nozeli:workspace-control',{type:'appearance',value:payload});
        // The explicit appearance choice is also Chromium's preferred scheme:
        // every renderer (including isolated report views) then resolves
        // prefers-color-scheme and light-dark() consistently with the app
        // theme, and live setting changes propagate without per-page work.
        if(nativeTheme.themeSource!==payload.theme)nativeTheme.themeSource=payload.theme;
        isolatedPreview?.setAppearance({palette:payload.palette,mode:nativeTheme.shouldUseDarkColors?'dark':'light'});
        return {ok:true,value:payload};
        });
      }
      if(['workspace.review.prepareDiscard','workspace.review.discard'].includes(op))return {ok:true,value:await runReviewDiscard({workspace:workspaceNative,managed:managedAgents,scope,payload:payload??{},prepare:op==='workspace.review.prepareDiscard'})};
      if(op==='workspace.review.decide'){
        if(scope.role!=='shell'&&!(scope.role==='surface'&&['report','history'].includes(scope.kind)))throw new HostError('IPC_DENIED','只有报告面或主窗口能执行审核决定。');
        if(!['accept','continue'].includes(payload?.action))throw new HostError('INVALID_PAYLOAD','审核决定只能是接受或继续；讨论使用审批专用入口。');
        return {ok:true,value:await runReviewDecision({workspace:workspaceNative,managed:managedAgents,host,payload:payload??{}})};
      }
      // Review documents fail closed for services that are not source-aware:
      // office/media editors, language servers, formatters and TeX operate on
      // project files only, never on frozen candidate bodies.
      if(payload?.documentSource&&payload.documentSource.type!=='project'&&['word.import','word.save','sheet.save','sheet.recover','lsp.sync','lsp.request','formatter.format','document.image.put','document.image.get'].includes(op))throw new HostError('UNSUPPORTED','此操作不支持审校文档。');
      if(payload?.documentSource&&payload.documentSource.type!=='project'&&op.startsWith('tex.'))throw new HostError('UNSUPPORTED','审校文档不支持 TeX 构建。');
      // Host-verified export source for native save-a-copy (read-only).
      if(op==='document.export.read')return {ok:true,value:await workspaceNative.documentExportRead(scope,payload??{})};
      if(op.startsWith('workspace.')){
        const priorProject=scope.projectId;
        const value=await workspaceNative.invoke(scope,op,payload??{},openDeadline);
        if(op==='workspace.project'){
          if(priorProject&&priorProject!==scope.projectId)projectWatcher?.unwatchProject(priorProject);
          const activatedProjectId=scope.projectId;
          // Checking a candidate isn't a visit. Only the native binding receipt
          // commits recency. A catalog failure cannot undo that binding.
          if(!guidedDemo.isDemo(activatedProjectId))await host.open(activatedProjectId).catch(error=>workspaceNative.onError(error));
          if(!guidedDemo.isDemo(activatedProjectId))void managedAgents.setActiveProject(activatedProjectId).catch(error=>workspaceNative.broadcast('nozeli:agent',{projectId:activatedProjectId,kind:'managed-error',text:'Agent 资源状态未能更新，文件仍可打开：'+error.message},activatedProjectId));
          if(projectInitializationSupported()&&activatedProjectId&&!guidedDemo.isDemo(activatedProjectId))void managedAgents.initializeProject(activatedProjectId).catch(error=>workspaceNative.broadcast('nozeli:agent',{projectId:activatedProjectId,kind:'initialization-status',text:'项目资料尚未整理：'+error.message},activatedProjectId));
        }
        return {ok:true,value};
      }
      if(op.startsWith('isolated-preview.'))return {ok:true,value:await isolatedPreview.invoke(scope,op,payload??{})};
      if(op==='project.watch'){if(scope.role==='surface')throw new HostError('IPC_DENIED','Only project navigation can watch directories.');const project=await host.requireProject(scope.projectId);return {ok:true,value:await projectWatcher.watch(scope.projectId,project.root,payload.parentRelPath??'')};}
      if(op==='project.unwatch'){if(scope.role==='surface')throw new HostError('IPC_DENIED','Only project navigation can unwatch directories.');projectWatcher.unwatchProject(scope.projectId);return {ok:true,value:{unwatched:true}};}
      if(op==='project.open'){
        const id=scope.role==='shell'?payload.projectId:scope.projectId;
        return {ok:true,value:{project:host.publicProject(await host.requireProject(id))}};
      }
      if(op==='state.write'&&scope.role!=='shell')throw new HostError('IPC_DENIED','Surface state is owned by the workspace host.');
      if(op==='state.write'){
        const projectId=scope.projectId;
        return workspaceNative.serial('settings:'+projectId,async()=>{
          const previous=(await host.readState(projectId)).state??{},incoming=payload?.state??{};
          const workspace={...(previous.workspace??{}),...(incoming.workspace??{})};
          for(const key of ['draft','noteDrafts','noteOffsets','retainedNoteDrafts','composerMaterials','confirmationSkips'])if(Object.hasOwn(previous.workspace??{},key))workspace[key]=previous.workspace[key];else delete workspace[key];
          const value=await host.writeState(projectId,{...previous,...incoming,workspace});
          workspaceNative.broadcast('nozeli:workspace-control',{type:'settings',projectId,projectSettings:value.state.projectSettings,workspace:value.state.workspace},projectId);
          return {ok:true,value};
        });
      }
      if(op==='config.status')return {ok:true,value:await readNozeliConfiguration(nozeliPaths)};
      if(op==='config.initialize'){
        if(!payload||Object.keys(payload).some(key=>!['mode','includeApiKeys'].includes(key))||payload.mode!=='independent'||payload.includeApiKeys===true)throw new HostError('INVALID_PAYLOAD','Pi 使用独立配置；旧 OMP 配置与凭据不会导入，请在 AI 设置中添加服务或重新登录。');
        const value=await completeNozeliConfiguration(nozeliPaths,{choice:payload.mode,includeApiKeys:payload.includeApiKeys===true});
        await managedAgents.configurationReady();
        return {ok:true,value};
      }
      if(op==='settings.agents.status'){
        if(payload&&Object.keys(payload).some(key=>key!=='projectId'))throw new HostError('INVALID_PAYLOAD','Agent额度查询无效。');
        return {ok:true,value:await managedAgents.resourceStatus(payload?.projectId)};
      }
      if(op==='settings.agents.save')return {ok:true,value:await managedAgents.saveResourceLimits(payload)};
      if(op==='managed.project.active'){
        if(!payload||Object.keys(payload).some(key=>key!=='projectId')||(payload.projectId!==null&&typeof payload.projectId!=='string'))throw new HostError('INVALID_PAYLOAD','当前项目无效。');
        return {ok:true,value:await managedAgents.setActiveProject(payload.projectId)};
      }
      if(typeof op==='string'&&op.startsWith('settings.')){
        if(piRuntimeError)throw piRuntimeError;
        try {
          let value;
          if(op==='settings.providers.status')value=await providerSettings.status();
          else if(op==='settings.providers.refresh')value=await providerSettings.refreshCatalog(payload??{});
          else if(op==='settings.providers.save')value=await providerSettings.saveApi(payload);
          else if(op==='settings.providers.remove')value=await providerSettings.remove(payload);
          else if(op==='settings.providers.discover')value=await providerSettings.discover(payload);
          else if(op==='settings.providers.nativeKeyProviders')value=await providerSettings.nativeKeyProviders();
          else if(op==='settings.providers.nativeKey')value=await providerSettings.saveNativeKey(payload);
          else if(op==='settings.models.save'){
            const {expectedVersion,...roles}=payload;
            value=await providerSettings.saveDefaults(roles,{expectedVersion});
          }
          else if(op==='settings.login.providers')value=await providerSettings.loginProviders();
          else if(op==='settings.login.start')value=await providerSettings.startLogin(payload);
          else if(op==='settings.login.status')value=providerSettings.loginStatus();
          else if(op==='settings.login.input')value=providerSettings.inputLogin(payload);
          else if(op==='settings.login.cancel')value=await providerSettings.cancelLogin(payload);
          else throw new HostError('UNKNOWN_OPERATION','未知设置操作。');
          return {ok:true,value};
        } catch(error){
          if(error.code==='SETTINGS_INVALID'||error.code==='SETTINGS_CONFLICT')throw error;
          throw new HostError('SETTINGS_FAILED','Pi设置操作未完成；原有会话保持不变。请检查私有运行环境或源配置。');
        }
      }
      if (op==='document.synced') return {ok:true,value:workspaceNative.acknowledge(scope,payload,{...payload?.result,requestId:payload?.requestId})};
      if(op==='view.authorship'){const value=await host.viewAuthorship(payload?.visible);const item=Menu.getApplicationMenu()?.getMenuItemById('view.authorship');if(item)item.checked=value.visible;if(payload?.visible!==undefined)workspaceNative.broadcast('nozeli:workspace-control',{type:'authorship-visibility',visible:value.visible});return {ok:true,value};}
      if(op==='annotation.capture'){
        const r=payload.rect;if(!r||!['left','top','right','bottom'].every(k=>Number.isFinite(r[k]))||r.right<=r.left||r.bottom<=r.top)throw Error('区域截图坐标无效');
        const {width:w,height:h}=scope.role==='surface'?scope.view.getBounds():{width:scope.win.getContentSize()[0],height:scope.win.getContentSize()[1]};
        const x=Math.max(0,Math.floor(r.left)),y=Math.max(0,Math.floor(r.top)),right=Math.min(w,Math.ceil(r.right)),bottom=Math.min(h,Math.ceil(r.bottom));
        if(right<=x||bottom<=y)throw Error('选区不在可见窗口，请重新框选');
        const image=await event.sender.capturePage({x,y,width:right-x,height:bottom-y});
        return {ok:true,value:{dataUrl:image.toDataURL(),captureMode:'visible-window-region',clipped:r.left<0||r.top<0||r.right>w||r.bottom>h}};
      }
      if (op === 'links.openExternal') {
        const url = new URL(payload?.url);
        if (!['https:', 'http:', 'mailto:'].includes(url.protocol)) throw new HostError('INVALID_LINK', '此链接类型不支持外部打开。');
        await shell.openExternal(url.href);
        return {ok:true,value:{opened:true}};
      }
      if (op === 'session.requestClose') {
        scope.win.close();
        return { ok: true, value: { closing: true } };
      }
      if (op === 'material.pickDirectory') {
        const owner = scope.win;
        if (!owner) throw new Error('当前窗口不可用，无法选择目录。');
        const picks = testPickPaths();
        if (picks.length) return { ok: true, value: { path: picks[0] } };
        const result = await showDirectoryDialog(owner, { title: '选择引用文件所在目录', properties: ['openDirectory'], ...(typeof payload?.path === 'string' && path.isAbsolute(payload.path) ? { defaultPath: payload.path } : {}) });
        return { ok: true, value: result.canceled || !result.filePaths?.[0] ? { canceled: true } : { path: result.filePaths[0] } };
      }
      if (op === 'material.pickFiles') {
        const owner = scope.win;
        if (!owner) throw new Error('当前窗口不可用，无法选择文件。');
        const picks = testPickPaths();
        if (picks.length) return { ok: true, value: { paths: picks, canceled: false } };
        const result = await showDirectoryDialog(owner, { title: '选择要引用的文件', properties: ['openFile', 'multiSelections'] });
        return { ok: true, value: result.canceled ? { paths: [], canceled: true } : { paths: result.filePaths || [], canceled: false } };
      }
      if (op === 'session.capture' && process.env.NOZELI_SHOT_DIR) {
        const name = typeof payload?.name === 'string' && /^[a-z0-9-]+$/.test(payload.name) ? payload.name : 'shot';
        const image = await event.sender.capturePage();
        await fs.mkdir(process.env.NOZELI_SHOT_DIR, { recursive: true });
        await fs.writeFile(path.join(process.env.NOZELI_SHOT_DIR, `${name}.png`), image.toPNG());
        return { ok: true, value: { name } };
      }
      if (op === 'session.resize' && process.env.NOZELI_SHOT_DIR) {
        const width = Number(payload?.width);
        const height = Number(payload?.height);
        if (width >= 320 && width <= 1920 && height >= 480 && height <= 1400) {
          scope.win.setContentSize(width, height);
        }
        return { ok: true, value: { width, height } };
      }
      if (op === 'session.flushed') {
        if(workspaceNative.receipts.has(payload?.requestId))return {ok:true,value:workspaceNative.acknowledge(scope,payload)};
        const recovery=windowRecovery(scope.win);
        return {ok:true,value:recovery?await recovery.acknowledge(event.sender,payload):{accepted:false}};
      }
      if (op === 'project.pick') {
        const selected = await pickDirectory(scope.win, payload?.directory);
        const value = await host.pick(selected,{deferVisit:true,confirmRecovery:async()=>{
          const answer=await dialog.showMessageBox(scope.win,{type:'warning',title:'重新登记已移除的项目',message:'此目录的 Nozeli 身份已被另一实例替换。是否在当前位置建立新的项目身份？',detail:'旧本机实例、草稿与恢复记录及当前项目元数据副本会保留，不合并旧待处理工作。请先正常退出使用此目录的其他 Nozeli 实例。本机核验仅限同用户 Linux 实例，不能排除其他用户或不合作进程；取消不会改动项目。',buttons:['取消','建立新身份并打开'],defaultId:0,cancelId:0,noLink:true});
          return answer.response===1;
        }});
        return { ok: true, value };
      }
      if (op === 'session.quitChoice') {
        if (payload?.choice === 'stay') {
          allowClose = false; quitIntent = false; quitPending = false;
          return { ok: true, value: { stayed: true } };
        }
        if (payload?.choice === 'cancel') {
          try {
            await workspaceNative.flush([...workspaceNative.senders.values()]);
            if (forceQuitting) return {ok:true,value:{closing:true,forced:true}};
            await adminAgent?.stop();
            await managedAgents?.stop();
            if (forceQuitting) return {ok:true,value:{closing:true,forced:true}};
            await agents.cancelAllAndStop();
            if (forceQuitting) return {ok:true,value:{closing:true,forced:true}};
            allowClose = true;
            quitting = true;
            for(const s of [...workspaceNative.surfaces.values()])workspaceNative.destroySurface(s);
            for(const r of workspaceNative.windows.values()){r.closing=true;r.win.close();}
            return { ok: true, value: { closing: true } };
          } catch (error) {
            allowClose = false;
            return respond(error);
          }
        }
        throw new HostError('INVALID_PAYLOAD', 'Quit choice must be stay, cancel or force.');
      }
      if (op === 'tree.labels') return { ok:true, value:await fileTreeOps.labels(payload ?? {}) };
      if (op === 'tree.label') return { ok:true, value:await fileTreeOps.setLabel(payload ?? {}) };
      if (op === 'tree.view') return { ok:true, value:await fileTreeOps.view(payload ?? {}) };
      if (op === 'tree.clipboard.read' || op === 'tree.clipboard.mark') {
        if(scope.role!=='shell'||payload?.projectId!==scope.projectId)throw new HostError('PROJECT_SCOPE_DENIED','只能在当前打开的项目中读取文件剪贴板。');
        const owner=event.sender.id;
        if(op==='tree.clipboard.read')return {ok:true,value:await nativeFileClipboard.read(owner,scope.projectId)};
        if(Object.keys(payload).some(key=>!['projectId','paths','action'].includes(key)))throw new HostError('INVALID_PAYLOAD','文件复制参数无效。');
        const projectId=scope.projectId,generation=scope.generation;
        const guard=async()=>{
          if(scope.dead||scope.projectId!==projectId||scope.generation!==generation||workspaceNative.senders.get(owner)!==scope)throw new HostError('PROJECT_SCOPE_DENIED','项目已切换，请重新复制文件。');
          if(payload.action==='cut')return;
          const affected=workspaceNative.projectRecords(projectId).filter(r=>r.relPath&&(!r.documentSource||r.documentSource.type==='project')&&payload.paths?.some(rel=>r.relPath===rel||r.relPath.startsWith(rel+'/')));
          for(const r of affected){
            if(!r.ready||r.dead||r.held||r.transferring||r.recoveryHeld||r.treeRecoveryHolds?.size||r.contentFailed)throw new HostError('SOURCE_UNSAVED','请先保存并确认源文件状态。');
            let timer;try{const state=await Promise.race([r.wc.executeJavaScript('window.__nozeliUpdateState?.()'),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('源文件仍在处理编辑')),3000);})]);if(!state?.ready||state.dirty||state.blocked)throw new HostError('SOURCE_UNSAVED','源文件存在未保存编辑或待处理操作，请先保存后再复制。');}finally{clearTimeout(timer);}
          }
          if(scope.dead||scope.projectId!==projectId||scope.generation!==generation)throw new HostError('PROJECT_SCOPE_DENIED','项目已切换，请重新复制文件。');
        };
        return {ok:true,value:await exportClipboardFiles(fileTreeOps,nativeFileClipboard,{owner,projectId,paths:payload.paths,action:payload.action,guard})};
      }
      if (op === 'tree.mutate') {
        const request = payload ?? {};
        if(request.action==='import'){
          if(scope.role!=='shell'||request.projectId!==scope.projectId||Object.keys(request).some(key=>!['projectId','action','ticket','target'].includes(key)))throw new HostError('PROJECT_SCOPE_DENIED','只能在当前打开的目标项目中粘贴。');
          const items=await nativeFileClipboard.take(request.ticket,event.sender.id,scope.projectId);
          const sources=(await host.storage.list()).filter(project=>!project.removed&&items.some(item=>{const rel=path.relative(project.root,item.source);return rel===''||rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);}));
          for(const source of sources){
            await host.requireProject(source.id);
            const affected=workspaceNative.projectRecords(source.id).filter(record=>record.relPath&&(!record.documentSource||record.documentSource.type==='project')&&items.some(item=>{const rel=path.relative(item.source,path.join(source.root,record.relPath));return rel===''||rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);}));
            for(const record of affected){
              if(!record.ready||record.dead||record.held||record.transferring||record.recoveryHeld||record.treeRecoveryHolds?.size||record.contentFailed)throw new HostError('SOURCE_UNSAVED','源文件尚未保存或处于恢复状态，请先处理。');
              const state=await record.wc.executeJavaScript('window.__nozeliUpdateState?.()');
              if(!state?.ready||state.dirty||state.blocked)throw new HostError('SOURCE_UNSAVED','源文件有未保存编辑，请先保存后再复制。');
            }
          }
          return {ok:true,value:await importClipboardFiles(fileTreeOps,items,request)};
        }
        if (request.sourceProjectId !== undefined) {
          if (typeof request.sourceProjectId !== 'string' || !request.sourceProjectId) throw new HostError('INVALID_PAYLOAD', '跨项目源项目无效。');
          // Cross-project paste runs on behalf of the shell into its active
          // (destination) project only; the global authorize stays untouched.
          if (scope.role !== 'shell' || request.projectId !== scope.projectId) throw new HostError('PROJECT_SCOPE_DENIED', '只能在当前打开的目标项目中粘贴。');
        }
        const perform=()=>workspaceNative.mutateTree(request,context=>fileTreeOps.run(request,context));
        const cross=request.sourceProjectId&&request.sourceProjectId!==request.projectId;
        return { ok:true, value:await (cross?host.storage.withProjectOperation(request.sourceProjectId,perform):perform()) };
      }
      if(op==='ppt.draft'||op==='ppt.export'){
        const project=await host.requireProject(payload?.projectId);
        const abs=await fileTreeOps.locate(project,payload?.relPath,false);
        if(path.extname(abs).toLowerCase()!=='.pptx'||!/^[a-f0-9]{64}$/.test(payload?.digest||''))throw Error('PPTX 参数无效');
        if(op==='ppt.draft'){
          const {readPptDraft,savePptDraft}=await import('./ppt-drafts.mjs');
          const input={host,projectId:project.id,relPath:payload.relPath,digest:payload.digest,absolute:abs};
          if(payload.model!==undefined)return {ok:true,value:await savePptDraft({...input,model:payload.model})};
          return {ok:true,value:await readPptDraft({...input,sourceOnly:payload.sourceOnly===true,recoverDigest:payload.recoverDigest})};
        }
        const bytes=Buffer.from(payload.bytes||[]);if(bytes.length<4||bytes.length>128*1024*1024||bytes.readUInt32LE(0)!==0x04034b50)throw Error('PPTX 导出数据无效');
        const choice=await dialog.showSaveDialog(scope.win,{title:'导出 PPTX 副本（格式可能变化）',defaultPath:abs.replace(/\.pptx$/i,'-Nozeli.pptx'),filters:[{name:'PowerPoint',extensions:['pptx']}]});
        if(choice.canceled||!choice.filePath)return {ok:true,value:{cancelled:true}};
        // Also reject symlink/hardlink aliases of the source.
        const sourceStat=await fs.stat(abs);let destStat;try{destStat=await fs.stat(choice.filePath);}catch(e){if(e.code!=='ENOENT')throw e;}
        if(path.resolve(choice.filePath)===path.resolve(abs)||(destStat&&destStat.dev===sourceStat.dev&&destStat.ino===sourceStat.ino))throw Error('请另存副本，不能覆盖 PPTX 原件');
        // Exclusive creation avoids overwriting another document or a raced symlink.
        await fs.writeFile(choice.filePath,bytes,{flag:'wx'});return {ok:true,value:{path:choice.filePath}};
      }
      if (op === 'tree.permissions') {
        const generation=scope.generation;
        const assertScope=()=>{
          if(scope.dead||scope.role!=='shell'||scope.generation!==generation||scope.projectId!==payload.projectId)throw new HostError('PROJECT_SCOPE_DENIED','只能修改当前项目中的文件权限。');
        };
        assertScope();
        const value=await fileTreeOps.permissions(payload,assertScope);
        if(payload.ownerWritable!==undefined)workspaceNative.broadcast('nozeli:workspace-control',{type:'file-permissions-changed',projectId:payload.projectId,relPath:payload.relPath,sourceReadOnly:value.sourceReadOnly},payload.projectId);
        return {ok:true,value};
      }
      if (op === 'tree.menu' || op === 'tree.path') {
        const generation=scope.generation;
        const project = await host.requireProject(payload?.projectId);
        const rel = payload?.relPath ?? '';
        const abs = await fileTreeOps.locate(project, rel, true);
        if (op === 'tree.path') {
          if (payload.action === 'openExternal') {
            // The file tree lives in the shell, not in the document's writer.
            const release=scope.role==='shell'?await syncDocument({projectId:project.id,relPath:rel,hold:true}):null;
            try{
              const current=await fileTreeOps.locate(project,rel,true);
              if(current!==abs||!(await fs.lstat(current)).isFile())throw new Error('请选择一个现有文件。');
              if(scope.dead||scope.generation!==generation||scope.projectId!==project.id)throw new HostError('PROJECT_SCOPE_DENIED','项目已切换。');
              const error=await shell.openPath(current);if(error)throw new Error('系统默认应用未能打开文件：'+error);
            }finally{release?.();}
          }
          else if (payload.action === 'reveal') shell.showItemInFolder(abs);
          else if (payload.action === 'relativePath') await clipboard.writeText(rel || '.');
          else if (payload.action === 'absolutePath') await clipboard.writeText(abs);
          else throw new Error('不支持的路径操作。');
          return {ok:true,value:{}};
        }
        const stat = await fs.lstat(abs);
        const value = await new Promise(resolve => {
          let selected = null;
          const template = treeMenuItems({directory:stat.isDirectory(), root:rel === '', canPaste:payload.canPaste === true});
          const menu = Menu.buildFromTemplate(template.map(item => item.id ? {...item, click:()=>{selected=item.id;}} : item));
          menu.popup({window:scope.win, callback:()=>resolve(selected)});
        });
        return {ok:true,value};
      }
      if (op === 'lsp.sync') return { ok: true, value: await (/\.(tex|bib|sty|cls)$/i.test(payload?.relPath) ? texLanguage : lspManager).sync(payload ?? {}) };
      if (op === 'lsp.request') return { ok: true, value: await (/\.(tex|bib|sty|cls)$/i.test(payload?.relPath) ? texLanguage : lspManager).request(payload ?? {}) };
      if (op === 'lsp.status') return { ok: true, value: lspManager.status() };
      if (op === 'lsp.stop') { await texLanguage.stopAll(); await lspManager.stopAll(); return { ok: true, value: { stopped: true } }; }
      if (op === 'tex.frozenCompare' || op === 'managed.changes.compare') {
        const {projectId,changeSetId,fileId,baseline}=businessPayload;
        const target=workspaceNative.layouts.get(scope.projectId)?.views[scope.viewId]?.viewState?.target;
        if(scope.role!=='surface'||scope.kind!=='diff'||projectId!==scope.projectId||target?.changeSetId!==changeSetId||target?.fileId!==fileId||baseline!==undefined&&typeof baseline!=='string'||Object.keys(businessPayload).some(key=>!['projectId','changeSetId','fileId','baseline'].includes(key)))throw new HostError('IPC_DENIED','仅对应冻结 Diff 可以读取对比版本。');
        const pair={changeSetId,fileId,baseline};
        return {ok:true,value:op==='tex.frozenCompare'
          ? await texManager.frozenCompare(projectId,()=>managedAgents.frozenTexInputs(projectId,pair))
          : await managedAgents.frozenComparisonText(projectId,pair,baseline)};
      }
      if (op === 'tex.compare') {
        const {projectId,before,after}=businessPayload;
        const documentSurface=scope.role==='surface'&&scope.kind==='document';
        if (!projectId || projectId!==scope.projectId || !(scope.role==='shell'||documentSurface) || Object.keys(businessPayload).some(key=>!['projectId','before','after'].includes(key))) throw new HostError('IPC_DENIED','仅项目文档的 Diff 可以编译对比版本。');
        return {ok:true,value:await texManager.compare({projectId,before,after},{
          scope:documentSurface ? {relPath:scope.relPath,documentSource:scope.documentSource} : null,
          readReview: target=>managedAgents.invoke('managed.review.read',target),
          readArchive: (id,target)=>managedAgents.frozenTexInputs(id,target),
        })};
      }
      if (op.startsWith('tex.')) {
        const method = { 'tex.inspect':'inspect', 'tex.view':'view', 'tex.configure':'configure', 'tex.build':'request', 'tex.status':'status', 'tex.cancel':'cancel', 'tex.artifact':'artifact', 'tex.sync':'sync' }[op];
        if (!method) throw new HostError('UNKNOWN_OP', 'Unknown TeX operation.');
        const value=await texManager[method](payload??{});if(op==='tex.configure')workspaceNative.broadcast('nozeli:workspace-control',{type:'tex-configuration',projectId:payload.projectId,config:value},payload.projectId);return {ok:true,value};
      }
      if (op === 'formatter.format') return { ok: true, value: await formatterService.format(payload ?? {}) };
      if (op === 'document.clipboard') {
        if(payload?.action==='readRich'){
          const items=await clipboard.read();let text='',html='';
          for(const item of items){
            for(const type of ['text/plain','text/html'])if(item.types.includes(type)){
              const blob=await item.getType(type);if(blob.size>8*1024*1024)throw new HostError('INVALID_PAYLOAD','剪贴板内容过大。');
              const content=await blob.text();if(type==='text/plain'&&!text)text=content;if(type==='text/html'&&!html)html=content;
            }
          }
          if(Buffer.byteLength(text)+Buffer.byteLength(html)>8*1024*1024)throw new HostError('INVALID_PAYLOAD','Clipboard content exceeds 8 MB.');
          return {ok:true,value:{text,html}};
        }
        if (payload?.action === 'read') { const text=String((await clipboard.readText())||'');if(Buffer.byteLength(text)>8*1024*1024)throw new HostError('INVALID_PAYLOAD','剪贴板内容过大。');return {ok:true,value:text}; }
        if (payload?.action !== 'write' || typeof payload.text !== 'string' || payload.text.length > 8 * 1024 * 1024) throw new HostError('INVALID_PAYLOAD', 'Invalid clipboard text.');
        await clipboard.writeText(payload.text); return { ok: true, value: null };
      }
      if(op==='report.copySource'){
        if(Object.keys(payload).some(key=>!['projectId','objectId'].includes(key))||typeof payload.projectId!=='string'||typeof payload.objectId!=='string')throw new HostError('INVALID_PAYLOAD','报告身份无效。');
        const source=await managedAgents.reportSource(payload.projectId,payload.objectId);
        const bytes=await source.read();
        let text;try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw new HostError('REPORT_INVALID','报告不是有效的UTF-8源文件。');}
        await clipboard.writeText(text);
        return {ok:true,value:{copied:true,byteLength:bytes.length,format:source.report.format}};
      }
      if(op==='report.export'){
        const {ManagedReportExporter}=await import('./managed-report-export.mjs');
        return {ok:true,value:await new ManagedReportExporter({host,managedAgents,beforeOperation:syncDocument}).export(payload??{})};
      }
      if(op==='report.artifact.export'){
        const {ManagedReportExporter}=await import('./managed-report-export.mjs');
        return {ok:true,value:await new ManagedReportExporter({host,managedAgents,beforeOperation:syncDocument}).exportArtifact(payload??{})};
      }
      if(op==='managed.timeline.export'){
        if(!payload||Object.keys(payload).some(key=>!['projectId','id','version'].includes(key))||payload.projectId!==scope.projectId||!['shell','surface'].includes(scope.role)||scope.role==='surface'&&!['conversation','task-process'].includes(scope.kind)||typeof payload.id!=='string'||payload.id.length>512||typeof payload.version!=='string'||! /^[a-f0-9]{64}$/.test(payload.version))throw new HostError('IPC_DENIED','原生历史导出不属于当前可信会话或任务');
        if(scope.role==='surface'&&scope.kind==='task-process')await workspaceNative.authorizeTaskExport(scope,payload);
        await host.requireRegisteredProject(payload.projectId);
        const {exportTimelineOriginal}=await import('./timeline-export.mjs');
        return {ok:true,value:await exportTimelineOriginal({managed:managedAgents,dialog,scope,...payload})};
      }
      if(typeof op==='string'&&op.startsWith('managed.')){
        if(op==='managed.initialization.retry'){await host.requireRegisteredProject(payload.projectId);requireProjectInitializationSupport();}
        const historyOnly=['managed.chat.read','managed.work.chat.read','managed.initialization.status','managed.initialization.read','managed.initialization.cancel','managed.collaboration.status','managed.model.options','managed.status','managed.maintenance.status','managed.fault.status','managed.fault.results','managed.work.control.status','managed.work.progress.read','managed.history.list','managed.history.read','managed.artifact.read','managed.artifact.list','managed.timeline.page','managed.timeline.read','managed.timeline.request','managed.timeline.locate','managed.changes.list','managed.changes.read','managed.worker.history','managed.resident.history','managed.draft','managed.disposition','managed.terminal.screen','managed.review.read','managed.review.instruction.read','managed.review.discussion.read'].includes(op);
        // Local disposition still passes sender/project/mutation authorization above.
        const localDisposition=['managed.work.control','managed.chat.retract','managed.work.chat.retract','managed.end','managed.retry','managed.merge.consent','managed.merge.constraint','managed.deviation.resolve','managed.problem.resolve','managed.effect.response','managed.todo.manage','managed.attention.ack','managed.attention.respond','managed.attention.draft.read','managed.attention.draft.write','managed.review.save','managed.review.accept','managed.review.instruction.save'].includes(op);
        const needsRuntime=!historyOnly&&!localDisposition&&!intakeRead&&!intakeWithdraw&&op!=='managed.recovery.resolve';
        let blocked=needsRuntime?piRuntimeError:null;
        if(!blocked&&needsRuntime&&(await readNozeliConfiguration(nozeliPaths)).choiceRequired)blocked=new HostError('CONFIG_SETUP_REQUIRED','请先完成Nozeli独立配置初始化；本地阅读不受影响。');
        if(blocked){if(payload.projectId){await host.requireRegisteredProject(payload.projectId);await managedAgents.reportConnectionError(payload.projectId,blocked);}throw blocked;}
        // One cross-project release action per click: main window only, so a
        // stray surface cannot act across project boundaries.
        if(op==='managed.fault.release'&&scope.role!=='shell')throw new HostError('IPC_DENIED','跨项目故障解除仅允许主窗口。');
        if((op==='managed.skill.options'||businessPayload.importedSkill!==undefined)&&scope.role!=='shell'&&scope.role!=='review-discussion'&&!(scope.role==='surface'&&scope.kind==='conversation'&&scope.projectId===businessPayload.projectId))throw new HostError('IPC_DENIED','技能选择仅可从对应角色工作面发起。');
        if(businessPayload.importedSkill!==undefined&&!['managed.send','managed.task','managed.work.chat.send','managed.review.discussion.send','workspace.reviewDiscussion.receipt'].includes(op))throw new HostError('INVALID_PAYLOAD','该操作不接受本地技能。');
        if(op==='managed.skill.options'&&scope.role==='surface'&&!['frontdesk','orchestrator'].includes(businessPayload.target))throw new HostError('IPC_DENIED','工作助手的技能只从所属讨论窗读取。');
        if(op==='managed.skill.options')return {ok:true,value:await managedAgents.invoke(op,businessPayload)};
        if(op==='managed.review.discussion.send')return {ok:true,value:await runReviewDecision({workspace:workspaceNative,managed:managedAgents,host,payload:{...businessPayload,action:'discuss'}})};
        const options=scope.role==='review-discussion'?{assertModelScope:op==='managed.model.set'?()=>trusted(event,op,payload):undefined,assertControlScope:op==='managed.work.control'?()=>trusted(event,op,payload):undefined}:undefined;
        const value=await managedAgents.invoke(op,businessPayload,null,options);workspaceNative.reviewDiscussions?.capture(scope,op,value);return {ok:true,value};
      }
      if (Object.hasOwn(agentHandlers, op)) return { ok: true, value: await agentHandlers[op](businessPayload) };
      const handler = Object.hasOwn(ops, op) ? ops[op] : null;
      if (!handler || op === 'project.pick') throw new HostError('UNKNOWN_OP', 'Unknown host operation.');
      if(op==='project.remove'){await finishDrawing({projectId:payload.projectId});return {ok:true,value:await projectLifecycle.removeProject(payload.projectId,{operationId:payload.operationId})};}
      const retainedAnnotations=op==='annotation.list'&&scope.role==='surface'&&scope.kind==='document'?[...(scope.treeRecoveryHolds?.values()??[])].findLast(hold=>Array.isArray(hold.coldCapsule?.annotations?.annotations))?.coldCapsule.annotations:undefined;
      const value = retainedAnnotations!==undefined?structuredClone(retainedAnnotations):op==='file.read'&&scope.role==='surface'&&scope.kind==='document'?await workspaceNative.readDocument(scope,businessPayload):await handler(host, businessPayload);
      if (['file.save','word.save','sheet.save'].includes(op) && (!businessPayload.documentSource || businessPayload.documentSource.type === 'project')) {
        const shell = workspaceNative.shell;
        const {projectId, relPath} = businessPayload;
        // A workspace closing after a successful write cannot invalidate its receipt.
        if (shell && !shell.dead && shell.projectId === projectId && !shell.wc.isDestroyed()) {
          try { shell.wc.send('nozeli:workspace-control', {type:'search-write', projectId, relPath}); }
          catch (error) { workspaceNative.onError(error); }
        }
      }
      if(['file.save','word.save','sheet.save'].includes(op)&&guidedDemo.isDemo(payload.projectId))await guidedDemo.recordTutorialSave(scope,op,payload,value);
      return { ok: true, value };
      };
      const flushOwner=workspaceNative.lifecycleFlushOwner(scope,payload?.flushRequestId,op,payload);
      // Only a genuine registered storage hold enters withLifecycleOwner; a
      // workspace-close receipt owner was already authorized precisely above.
      if(flushOwner&&host.storage.lifecycleHolds.get(scope.projectId)===flushOwner)return await host.storage.withLifecycleOwner(scope.projectId,flushOwner,execute);
      const control=op==='demo.create'||op==='demo.exit'||op.startsWith('session.')||op.startsWith('project.lifecycle.')||['managed.collaboration.status','managed.model.options','project.pick','project.remove','project.retry','project.recent','workspace.closeProject','workspace.recovery.settle','workspace.bootstrap','workspace.recovery','workspace.recovery.list','workspace.recovery.detail','workspace.recovery.object','workspace.recovery.export','workspace.recovery.tree.preview','workspace.recovery.tree.settle'].includes(op);
      if(openDeadline!==undefined&&admissionProject){
        const waiting=new Promise((_,reject)=>{admissionTimer=setTimeout(()=>reject(new HostError('REVIEW_OPEN_TIMEOUT','打开讨论超时：等待项目准入。请重试')),Math.max(0,openDeadline-performance.now()));});
        try{return await Promise.race([waiting,host.storage.withProjectOperation(admissionProject,execute)]);}
        finally{clearTimeout(admissionTimer);}
      }
      return admissionProject&&!control ? await host.storage.withProjectOperation(admissionProject,execute) : await execute();
    } catch (error) {
      if(['PROJECT_ROOT_MISSING','PROJECT_METADATA_MISSING','PROJECT_METADATA_CONFLICT','PROJECT_IDENTITY_CONFLICT'].includes(error.code)&&payload?.projectId)host.storage.onUnavailable(payload.projectId,error);
      return respond(error);
    }
  });
  const initialWindow=await createWindow(server);
  await autoUpdater.start();
  const startupConfiguration=await readNozeliConfiguration(nozeliPaths);
  // Confirmed local dispositions must finish even before AI setup is complete.
  void managedAgents.resumeUnfinishedProjects({hostOnly:!!piRuntimeError||startupConfiguration.choiceRequired}).catch(error=>console.error('Task restart recovery',error.message));
  if(process.platform==='win32'&&!installedBinding&&process.env.NOZELI_UPDATE_RECEIPT){
    delete process.env.NOZELI_UPDATE_RECEIPT;
    delete process.env.NOZELI_UPDATE_TOKEN;
    console.error('Windows update health handoff rejected: original installation unavailable');
  }
  if((process.env.NOZELI_UPDATE_RECEIPT||autoUpdater.windowsAwaitingAcknowledgment)&&autoUpdater.status().checksSupported){
    await initialWindow.webContents.executeJavaScript('new Promise((resolve,reject)=>{const deadline=Date.now()+20000;const timer=setInterval(()=>{if(window.__nozeliReady){clearInterval(timer);resolve(true);}else if(Date.now()>deadline){clearInterval(timer);reject(Error("应用工作面尚未就绪"));}},50);})');
    if(autoUpdater.windowsAwaitingAcknowledgment){
      try{
        const {acknowledgeWindowsUpdateRecoveryHealth}=await import('./auto-update-windows.mjs');
        await acknowledgeWindowsUpdateRecoveryHealth({appRoot:APP_ROOT,stateDir:path.join(app.getPath('userData'),'updates')});
        await autoUpdater.refreshWindowsRecovery();
      }catch(error){console.error('Windows update recovery health acknowledgment rejected:',error.message);}
    }
    else await acknowledgeUpdateHealth({appRoot:APP_ROOT});
  }
  const shutdownForQuit=async()=>{
    autoUpdater?.stop();
    await projectSearch.stop();
    await texManager?.stopAll();
    await texLanguage?.stopAll();
    await lspManager?.stopAll();
    await externalRouting?.settled();
    await workspaceNative.projectTerminals.stopAll().catch(error=>console.error('project terminal cleanup failed',error.message));
    await host.settled();
    await adminAgent?.stop().catch(error=>console.error('admin cleanup failed',error.message));
    await managedAgents?.stop().catch(error=>console.error('managed cleanup failed',error.message));
    projectWatcher?.close();
    await providerSettings.stop();
    await piAuth?.stop().catch(error=>console.error('Pi settings worker stop failed',error.message));
    server.close();
  };
  app.on('activate', async () => {
    if (closeAdmission.held()) return;
    if (quitting || windowlessQuit || quitCleanupStarted) return;
    resetStaleQuitIntent(resolveQuitVehicle(workspaceNative.windows.values(),windowRecovery));
    if (quitIntent) return; // never race an in-flight quit with a new window
    if (BaseWindow.getAllWindows().length > 0) return;
    allowClose = false;
    await ensureShell();
  });
  app.on('window-all-closed', () => {
    const decision=decideWindowAllClosed({platform:process.platform,state:quitState(),forceQuitting});
    if (decision.resident) {
      // macOS stays resident after a plain last-window close: the barrier
      // already settled saves and window-scoped work; Dock activation
      // reopens the shell over the same server and live controllers.
      return;
    }
    if (decision.quit) app.quit();
  });
  // The one-shot final cleanup: the handlers above only decide; teardown of
  // server, providers and managed runtime runs here exactly once, after the
  // last window is gone, on every quit path.
  app.on('will-quit',createQuitCleanup({cleanup:shutdownForQuit,quit:()=>app.quit(),onStart:()=>{quitCleanupStarted=true;quitting=true;},onError:error=>console.error('quit cleanup failed',error)}));
}

main().catch((error) => {
  const code=error?.code||'STARTUP_FAILED';
  console.error('desktop host failed:',code,error?.message);
  if(!ISOLATED_TEST_INSTANCE){
    const message=String(code).startsWith('MIGRATION_')
      ? 'Nozeli 数据迁移尚未完成。请先正常退出旧版 Nozeli，再重新打开；原项目与草稿没有被丢弃。若仍失败，请保留迁移记录并报告错误代码。'
      : 'Nozeli 初始化失败，原配置和项目已保留。请报告错误代码，不要删除用户数据。';
    require('electron').dialog.showErrorBox('Nozeli 未能启动',message+'\n错误代码：'+code);
  }
  app.exit(1);
});
