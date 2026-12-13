import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { gitEnv } from '../agents/managed/git-service.mjs';
import { runGit } from '../agents/managed/git-runtime.mjs';
import { ignoredTexEntry } from './tex-source-watcher.mjs';

const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceOnly = message => Object.assign(new Error(`仅显示源码：${message}`), { code: 'TEX_SOURCE_ONLY' });
const missingTree = () => sourceOnly('无法取得此版本对应的 Git 文件树。');
const limit = () => sourceOnly('历史文件树超过 64 MiB 或 3000 个编译资源。');
export const unavailableTexTree = missingTree;

// Read only the registered project's subtree from the immutable object store.
// Git plumbing bypasses checkout filters, replacement objects and lazy fetches.
export async function readTexGitTree(root, { commit, selectedPath, selectedDigest, checkPath, maxBytes }) {
  if (!objectId.test(commit ?? '') || !selectedDigest) throw missingTree();
  const env = gitEnv({ GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1' });
  const git = (args, options) => runGit(root, args, { env, timeout: 10000, ...options });
  let listing;
  try { listing = await git(['ls-tree', '-r', '-l', '-z', `${commit}^{commit}`], { maxBuffer: 4 * 1024 * 1024 }); }
  catch (error) { throw error.code === 'GIT_OUTPUT_LIMIT' ? limit() : missingTree(); }
  const rows = [], keys = new Set();
  let total = 0, selectedIndex = -1;
  for (const row of listing.toString('latin1').split('\0')) {
    if (!row) continue;
    const entry = /^([0-9]{6}) (blob|commit) ([a-f0-9]+) +([0-9]+|-)\t([\s\S]+)$/.exec(row);
    if (!entry || !objectId.test(entry[3])) throw missingTree();
    const [, mode, , oid, sizeText, encoded] = entry;
    if (mode !== '100644' && mode !== '100755') continue;
    const raw = Buffer.from(encoded, 'latin1');
    const rel = raw.toString('utf8');
    if (rel.split('/').some(ignoredTexEntry)) continue;
    if (!raw.equals(Buffer.from(rel))) throw sourceOnly('历史文件树包含无法读取的 UTF-8 路径。');
    checkPath(rel);
    const key = rel.normalize('NFC').toLowerCase();
    if (keys.has(key)) throw sourceOnly('历史文件树包含跨平台冲突的路径。');
    keys.add(key);
    const size = Number(sizeText);
    if (!Number.isSafeInteger(size) || size < 0) throw missingTree();
    if (rel === selectedPath) selectedIndex = rows.length;
    const header = Buffer.from(`${oid} blob ${size}\n`);
    rows.push({ relPath: rel, oid, size, header });
    total += size + header.length + 1;
    if (total > maxBytes || rows.length > 3000) throw limit();
  }
  if (selectedIndex === -1) throw missingTree();
  let packed;
  try { packed = await git(['cat-file', '--batch'], { input: Readable.from([rows.map(row => row.oid).join('\n') + '\n']), maxBuffer: total }); }
  catch { throw missingTree(); }
  if (packed.length !== total) throw missingTree();
  let start = 0;
  const files = rows.map(({ relPath, size, header }) => {
    const from = start + header.length, to = from + size;
    if (!packed.subarray(start, from).equals(header) || packed[to] !== 10) throw missingTree();
    start = to + 1;
    return { relPath, bytes: packed.subarray(from, to) };
  });
  if (digest(files[selectedIndex].bytes) !== selectedDigest) throw missingTree();
  return { files, current: selectedPath };
}
