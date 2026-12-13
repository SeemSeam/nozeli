// Shared only by the three native reading journeys. A packaged executable is
// the entry point, not an Electron shim taking main.cjs as an external file.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {waitForReadingProject} from './reading-setup.fixture.mjs';

export const windows = process.platform === 'win32';
const scale = process.env.NOZELI_TEST_SCALE;

export function readingLaunch(root, {ozone, inspectMac = false} = {}) {
  const binary = process.env.NOZELI_TEST_BINARY;
  if (windows && binary) assert(path.isAbsolute(binary), 'Set NOZELI_TEST_BINARY to the absolute Nozeli.exe path');
  const args = binary ? [] : [path.join(root, 'src/main/main.cjs')];
  if (process.platform === 'darwin' && inspectMac) args.push('--inspect=0');
  if (process.platform === 'linux') args.push('--ozone-platform=' + (ozone || 'x11'));
  if (scale !== undefined) {
    assert(['1', '1.0', '1.5'].includes(scale), 'NOZELI_TEST_SCALE must be 1 or 1.5');
    args.push('--force-device-scale-factor=' + scale);
  }
  return {executable: binary || createRequire(import.meta.url)('electron'), args};
}

// A synthetic HOME/USERPROFILE crashes packaged Windows Electron at startup.
// Resolve the OS profile normally; isolate only the application's own roots.
export function windowsReadingEnv(config) {
  const env = {NOZELI_TEST_INSTANCE: '1', NOZELI_CONFIG_ROOT: config,
    NOZELI_USER_DATA: path.join(config, 'desktop'), NOZELI_HIDDEN: '0'};
  for (const key of ['PATH','SystemRoot','WINDIR','SystemDrive','ComSpec','PATHEXT','TEMP','TMP','LANG','LC_ALL']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

export async function checkReadingWindow(shell) {
  const actual = await shell.evaluate(() => ({width: innerWidth, height: innerHeight, scale: devicePixelRatio}));
  console.log('Native reading window:', actual);
  if (scale !== undefined) assert.equal(actual.scale, Number(scale), 'Unexpected native display scale');
}

// A cold Windows activation can outlive one CDP Runtime.callFunctionOn. Do not
// keep that command pending or hammer project.recent during the transition.
// Observe the actual rail commit, then verify the registered root, id and title.
export async function activateReadingProject(shell, selector, project, expectedId) {
  if (windows) {
    const committed = Promise.withResolvers();
    await shell.exposeFunction('__readingProjectCommitted', committed.resolve);
    await shell.evaluate(() => {
      const rail = document.querySelector('#recent');
      const observer = new MutationObserver(() => {
        const active = rail.querySelector('button[aria-current="true"][aria-busy="false"]');
        if (!active) return;
        observer.disconnect();
        void window.__readingProjectCommitted(active.dataset.projectId);
      });
      observer.observe(rail, {subtree:true, childList:true, attributeFilter:['aria-current','aria-busy']});
    });
    await shell.waitForSelector(selector, {visible:true});
    await shell.click(selector);
    const id = await Promise.race([committed.promise, delay(shell.getDefaultTimeout(), null, {ref:false})]);
    assert(id, `Project activation did not finish: ${project}`);
    assert.equal(id, await waitForReadingProject(shell, project));
    if (expectedId) assert.equal(id, expectedId);
    return id;
  }
  await shell.locator(selector).click();
  return expectedId || waitForReadingProject(shell, project);
}

// A retained background page can still have a perfectly measurable DOM. Require
// the focused shell slot and the one visible native view to agree before sampling.
export async function presented(shell, viewId) {
  const ready = await shell.waitForFunction(async id => {
    const pane = document.querySelector('.workspace-pane.is-focused');
    const slot = pane?.querySelector('[data-workspace-content]');
    if (!slot || (slot.dataset.viewId || null) !== id) return false;
    const result = await window.nozeli.invoke('workspace.windows.list', {});
    if (!result.ok) throw Error(result.error.message);
    const main = result.value.find(w => w.id === 'main');
    if (!main?.visible) return false;
    const visible = main.surfaces.filter(s => s.visible);
    if (!id) return !visible.length && slot.classList.contains('workspace-pane-empty');
    const rect = slot.getBoundingClientRect();
    return !pane.querySelector('.workspace-pane-header') && visible.length === 1 && visible[0].viewId === id &&
      ['x','y','width','height'].every(k => Math.abs(rect[k] - visible[0].bounds[k]) <= 1) && visible[0].bounds;
  }, {polling: 100}, viewId);
  const bounds = await ready.jsonValue();
  await ready.dispose();
  return bounds;
}

export async function waitForReadingViewport(shell, page, name, {saved = false} = {}) {
  const bounds = await presented(shell, await page.evaluate(() => window.__workspaceScope.viewId));
  await page.waitForFunction((name, bounds, saved) => innerWidth === bounds.width && innerHeight === bounds.height &&
    innerWidth > 0 && innerHeight > 0 && document.querySelector('#file-path').textContent === name &&
    (!saved || document.querySelector('#save-status').dataset.state === 'saved'), {}, name, bounds, saved);
  if (scale !== undefined) assert.equal(await page.evaluate(() => devicePixelRatio), Number(scale), name);
}
