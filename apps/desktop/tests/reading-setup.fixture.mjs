import {setTimeout as delay} from 'node:timers/promises';
import {installFileTreeClicks} from './file-tree-clicks.fixture.mjs';

export async function waitForWorkspacePage(browser, expected) {
  const deadline = Date.now() + 30_000;
  do {
    for (const page of await browser.pages()) {
      const matches = await page.evaluate(expected => {
        const scope = window.__workspaceScope;
        return window.__nozeliReady === true && scope &&
          Object.entries(expected).every(([key, value]) => scope[key] === value);
      }, expected).catch(() => false);
      if (matches) return page;
    }
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for workspace page ${JSON.stringify(expected)}`);
}

export function waitForDesktopPage(browser) {
  return waitForWorkspacePage(browser, {role: 'shell'});
}

export function waitForDocumentPage(browser, projectId, relPath) {
  return waitForWorkspacePage(browser, {role: 'surface', kind: 'document', projectId, relPath, readOnly: false});
}

export async function waitForReadingDocument(browser, projectId, relPath) {
  const deadline = Date.now() + 30000;
  do {
    for (const target of browser.targets()) {
      if (target.type() !== 'page' || !target.url().startsWith('http://127.0.0.1:')) continue;
      const page = await target.page().catch(() => null);
      if (!page) continue;
      const ready = await page.evaluate(({projectId, relPath}) => {
        const scope = window.__workspaceScope;
        return scope?.kind === 'document' && scope.projectId === projectId && scope.relPath === relPath &&
          window.__nozeliReady && document.querySelector('#file-path')?.textContent === relPath;
      }, {projectId, relPath}).catch(() => false);
      if (ready) return page;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new Error(`Document surface did not become ready: ${relPath}`);
}

// Call only after a pick that the fixture expects to succeed, never after cancel.
export async function waitForReadingProject(page, directory) {
  const ready = await page.waitForFunction(async directory => {
    const result = await window.nozeli.invoke('project.recent', {});
    if (!result.ok) throw new Error(result.error.message);
    const project = result.value.projects.find(project => project.rootDisplay === directory);
    if (!project) return false;
    const active = document.querySelector('#recent button[aria-current="true"]');
    return active?.dataset.projectId === project.id && document.querySelector('#project-name').textContent === project.name ? project.id : false;
  }, {}, directory);
  const id = await ready.jsonValue();
  await ready.dispose();
  return id;
}

export async function prepareReading(page) {
  await page.waitForFunction(() => window.__nozeliReady === true);
  // Configuration now opens only through an explicit entry. Dismiss an open
  // dialog without opening it or configuring a provider for reading tests.
  if (await page.evaluate(() => document.querySelector('#configuration-setup')?.open === true)) {
    await page.locator('#configuration-cancel').click();
    await page.waitForSelector('#configuration-setup[open]', {hidden: true});
  }
  installFileTreeClicks(page,message=>console.log('reading smoke: '+message));
}
