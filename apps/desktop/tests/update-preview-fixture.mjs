import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';

// Launch the isolated test instance with NOZELI_TEST_PICK pointing at this project.
export async function openUpdatePreview({browser, page, project}) {
  const entry = 'update-preview.html', marker = `Update preview ${randomUUID()}`;
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, entry), `<!doctype html><meta charset="utf-8"><title>Update preview</title><h1>${marker}</h1>`);

  await page.waitForSelector('#configuration-setup[open]', {hidden: true});
  await page.locator('#pick-project:enabled').click();
  const current = '#recent button[aria-current="true"][aria-busy="false"]';
  await page.waitForSelector(current);
  const projectId = await page.$eval(current, button => button.dataset.projectId);
  await page.locator(`#file-tree button[data-path="${entry}"]`).click();

  const shellOrigin = new URL(page.url()).origin;
  const deadline = Date.now() + 30000;
  let owner;
  while (!owner && Date.now() < deadline) {
    for (const candidate of await browser.pages()) {
      if (candidate === page || !candidate.url().startsWith(shellOrigin + '/')) continue;
      if (await candidate.evaluate((id, file) => {
        const scope = window.__workspaceScope;
        return window.__nozeliReady === true && scope?.kind === 'document' && scope.projectId === id && scope.relPath === file;
      }, projectId, entry)) {
        owner = candidate;
        break;
      }
    }
    if (!owner) await pause(100);
  }
  assert(owner, `No document surface for ${projectId}/${entry}`);

  // Only the owning renderer can identify the guest for this exact preview.
  const status = await owner.waitForSelector('#web-preview-pane .isolated-status:is([data-state="ready"], [data-state="error"])');
  const {state, message} = await status.evaluate(node => ({state: node.dataset.state, message: node.textContent}));
  assert.equal(state, 'ready', message);
  const reply = await owner.$eval('#web-preview-pane .isolated-viewport', node =>
    window.nozeli.invoke('isolated-preview.snapshot', {key: node.dataset.previewKey}));
  assert(reply.ok, JSON.stringify(reply.error));
  const snapshot = reply.value;
  assert.equal(snapshot.projectId, projectId);
  assert.equal(snapshot.entryPath, entry);
  assert.equal(snapshot.profile, 'offlineDevelopment');
  assert.match(snapshot.origin, /^https:\/\/[a-f0-9-]+\.invalid$/);

  const target = await browser.waitForTarget(t => t.type() === 'page' && t.url() === `${snapshot.origin}/${entry}`);
  const guest = await target.page();
  await guest.waitForFunction(text => document.readyState === 'complete' && document.visibilityState === 'visible' &&
    document.querySelector('h1')?.innerText === text, {}, marker);
  return target;
}
