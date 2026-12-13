import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { TexBuildManager } from '../src/main/tex-build-manager.mjs';

const exec = promisify(execFile);
const digest = text => createHash('sha256').update(text).digest('hex');
const textAt = (side, relPath) => side.files.find(file => file.relPath === relPath)?.bytes.toString();

async function fixture(t, readVersion) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nozeli-tex-compare-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project');
  await fs.mkdir(root);
  const host = {
    async requireProject() { return { root }; },
    async resolveFile(project, relPath) { return { abs: path.join(project.root, relPath) }; },
    documentVersion: readVersion,
  };
  const manager = new TexBuildManager({ host });
  t.mock.method(manager, 'compileFrozenPair', (_projectId, loadInputs) => loadInputs());
  return { manager, dir, root, write: (rel, text) => fs.writeFile(path.join(root, rel), text) };
}

const side = (relPath, text, version) => ({ relPath, text, version });
const compare = (manager, before, after) => manager.compare({ projectId: 'p', before, after }, {});

test('each current TeX side overlays its own captured text and reads other inputs from the current tree', async t => {
  const { manager, write } = await fixture(t);
  await Promise.all([write('left.tex', 'left on disk'), write('right.tex', 'right on disk')]);
  const { before, after } = await compare(manager, side('left.tex', 'left in editor'), side('right.tex', 'right as displayed'));
  assert.equal(textAt(before, 'left.tex'), 'left in editor');
  assert.equal(textAt(before, 'right.tex'), 'right on disk');
  assert.equal(textAt(after, 'left.tex'), 'left on disk');
  assert.equal(textAt(after, 'right.tex'), 'right as displayed');
});

test('a historical side uses its authenticated Git subtree or reports source-only without falling back', async t => {
  let commit;
  const historical = '\\input{chapter}';
  const { manager, dir, write } = await fixture(t, async (_projectId, _relPath, version) => ({
    kind: 'text', text: historical, version: { digest: digest(historical), ...(version.revision === 1 ? { commit } : {}) },
  }));
  const git = async (...args) => (await exec('git', ['-C', dir, ...args])).stdout.trim();
  await git('init', '-q');
  await Promise.all([write('main.tex', historical), write('chapter.tex', 'Historical dependency'), fs.writeFile(path.join(dir, 'outside.tex'), 'outside project')]);
  await git('add', '.');
  await git('-c', 'user.name=Nozeli Test', '-c', 'user.email=nozeli@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'historical fixture');
  commit = await git('rev-parse', 'HEAD');
  await write('chapter.tex', 'Current dependency');
  const live = side('main.tex', 'Live buffer');

  const withHistory = await compare(manager, live, side('main.tex', historical, { revision: 1 }));
  assert.equal(textAt(withHistory.before, 'chapter.tex'), 'Current dependency');
  assert.equal(textAt(withHistory.after, 'chapter.tex'), 'Historical dependency');
  assert.equal(textAt(withHistory.after, 'outside.tex'), undefined);

  const withoutRef = await compare(manager, live, side('main.tex', historical, { revision: 0 }));
  assert.match(withoutRef.after.error, /仅显示源码/);
  assert.equal(textAt(withoutRef.before, 'chapter.tex'), 'Current dependency');

  const wrongText = await compare(manager, live, side('main.tex', 'Wrong displayed source', { revision: 1 }));
  assert.match(wrongText.after.error, /历史正文与所选版本不一致/);
});
