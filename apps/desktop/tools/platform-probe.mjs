// Platform capability probe — plain Node, no Bash, no Electron required.
// Runnable unchanged on phase2 hosts (real Windows/macOS) to produce that
// platform's actual evidence.
//
//   node tools/platform-probe.mjs [--pretty] [--no-isolation]
//   Packaged Windows (from resources\app, no Pi overrides or Electron):
//   .\runtime\node\node.exe .\tools\platform-probe.mjs --pretty
//
// Emits machine-readable evidence (schema 1):
//   declaredCoverage — what the shared capability matrix DECLARES for this
//                       platform (implemented / not-run / unsupported); coverage
//                       alone is never a readiness verdict.
//   executedProbes    — what this run actually exercised on this host: real
//                       safe-chain file reads (incl. symlink rejection), a
//                       real durable atomic write + reopen, a real self
//                       process stamp, a real bwrap isolation availability
//                       probe (unless --no-isolation), real bundled Git
//                       resolution + self-identification, and full pinned Pi
//                       manifest digest verification. The bundled standalone
//                       Node is checked for real (executable + digest) only
//                       when the packaged layout exists; only a development
//                       tree without a bundle reports not-run.
//   windowsNativeProbes — scoped Windows evidence, not replacements for the
//                       shared contracts, an OS sandbox or a readiness grant.
//   managedExecution  — ready only when declared AND executed evidence agree;
//                       a declared-but-unexecuted or failed probe keeps it
//                       not ready. Exit code 0 only when ready.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { capabilitySnapshot, implementationCoverage } from '../src/platform/platform-capabilities.mjs';
import { runtimeExecutableName } from '../src/platform/shared/runtime-assets.mjs';

const appRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
// Bind to the tool's installation, never cwd or the presence of an intact
// manifest. A broken resources/app must not fall back to a checkout above it.
const packaged = path.basename(appRoot).toLowerCase() === 'app' &&
  path.basename(path.dirname(appRoot)).toLowerCase() === 'resources';
const pretty = process.argv.includes('--pretty');
const isolationGating = process.argv.includes('--no-isolation') ? 'not-requested' : 'required';
const evidence = {
  schema: 1,
  probe: 'nozeli-platform-probe',
  generatedAt: new Date().toISOString(),
  host: {
    platformRaw: process.platform,
    platform: { linux: 'linux', win32: 'windows', darwin: 'macos' }[process.platform] ?? process.platform,
    arch: process.arch,
    node: process.versions.node,
    electron: process.versions.electron ?? null,
    executable: process.execPath, appRoot, packaged,
    cwd: process.cwd(),
  },
  declaredCoverage: null,
  executedProbes: {},
  managedExecution: null,
};

async function fixture() {
  return fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'nozeli-platform-probe-'));
}

function failure(error) {
  const result = { status: 'failed', error: String(error.message), code: error.code ?? null };
  for (const key of ['win32Code', 'committed', 'durability']) {
    if (error[key] !== undefined) result[key] = error[key];
  }
  return result;
}

// Use exactly the same read, digest and trap fixture for both contracts.
async function probeSafeFileIo({ filesystem } = {}) {
  let root;
  try {
    const { createFileStream } = await import('../src/agents/managed/file-stream.mjs');
    const { inspectFile } = createFileStream({ filesystem });
    root = await fixture();
    const content = 'nozeli-probe-safe-io\n';
    const nested = path.join(root, 'documents', 'papers');
    await fs.mkdir(nested, { recursive: true });
    const file = path.join(nested, 'evidence.txt');
    await fs.writeFile(file, content, { mode: 0o644 });
    const digest = createHash('sha256').update(content).digest('hex');
    const read = await inspectFile(root, 'documents/papers/evidence.txt');
    if (!read || read.digest !== digest || read.size !== Buffer.byteLength(content)) return { status: 'failed', error: 'safe read digest/size mismatch', root };
    await fs.mkdir(path.join(root, 'linked'));
    await fs.writeFile(path.join(root, 'linked', 'evidence.txt'), content);
    await fs.symlink(path.join(root, 'linked'), path.join(root, 'documents', 'trap'), process.platform === 'win32' ? 'junction' : 'dir');
    try {
      await inspectFile(root, 'documents/trap/evidence.txt');
      return { status: 'failed', error: 'safe chain followed a symlinked directory component', root };
    } catch (enforced) {
      if (filesystem ? enforced.code !== 'FS_REPARSE_REJECTED' : !['ELOOP', 'ENOTDIR', 'PATH_REJECTED'].includes(enforced.code)) throw enforced;
      return { status: 'ok', digest, symlinkDirectoryRejected: { code: enforced.code ?? null }, root };
    }
  } catch (error) {
    const unsupported = !filesystem && ['SAFE_OPEN_UNSUPPORTED', 'FS_PLATFORM_UNSUPPORTED'].includes(error.code);
    return { ...failure(error), status: unsupported ? error.details?.status ?? 'unsupported' : 'failed', root };
  } finally {
    if (root) await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

// Real durable atomic publication through the production adapter, verified by
// reopening the published bytes and confirming no temporary remnants.
async function probeDurablePersistence() {
  let root;
  try {
    const { platformPersistence } = await import('../src/platform/shared/persistence.mjs');
    root = await fixture();
    const file = path.join(root, 'record.json');
    const bytes = Buffer.from('{"probe":"durable"}\n');
    const receipt = await platformPersistence.writeAtomic(file, bytes);
    const reopened = await fs.readFile(file);
    const leftovers = (await fs.readdir(root)).filter(name => name.includes('.tmp'));
    if (receipt.state !== 'durable' || !reopened.equals(bytes) || leftovers.length) {
      return { status: 'failed', error: 'atomic publication did not reopen intact without remnants', receipt: receipt.state, leftovers, root };
    }
    return { status: 'ok', receipt: receipt.state, publishedBytes: bytes.length, root };
  } catch (error) {
    return { ...failure(error), status: error.code === 'PERSISTENCE_UNSUPPORTED' ? 'unsupported' : 'failed', root };
  } finally {
    if (root) await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

// These are the narrower W1/W2 adapters used by the Windows desktop. Exercise
// them independently: one absent/broken addon must not hide other observations.
async function probeWindowsRead() {
  const { experimentalWindowsReadFilesystem: filesystem } = await import('../src/platform/windows/experimental-filesystem.mjs');
  return { adapter: filesystem.id, ...await probeSafeFileIo({ filesystem }) };
}

async function probeWindowsPublication() {
  const { createExperimentalWindowsPersistence } = await import('../src/platform/windows/experimental-persistence.mjs');
  const root = await fixture();
  try {
    const adapter = createExperimentalWindowsPersistence(root);
    const name = 'record.json';
    let expectedSha256 = null;
    const receipts = [];
    for (const bytes of [Buffer.from('{"version":1}\n'), Buffer.from('{"version":2}\n')]) {
      const expectedNewSha256 = createHash('sha256').update(bytes).digest('hex');
      const receipt = await adapter.writeAtomic(name, bytes, { expectedSha256, expectedNewSha256 });
      receipts.push(receipt);
      const reopened = await fs.readFile(path.join(root, name));
      const leftovers = (await fs.readdir(root)).filter(entry => entry !== name);
      if (receipt.state !== 'barriers-completed' || receipt.published !== true || receipt.durability !== 'namespace-not-qualified' ||
          receipt.barriers?.file !== 'flushed' || receipt.barriers.directory !== 'flushed' || !reopened.equals(bytes) || leftovers.length) {
        return { status: 'failed', error: 'Windows publication, barriers or reopen mismatch', receipts, leftovers };
      }
      expectedSha256 = expectedNewSha256;
    }
    return { status: 'ok', receipts };
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function probeWindowsIdentity() {
  const { openExperimentalProcessIdentity } = await import('../src/platform/windows/experimental-process-identity.mjs');
  const pin = openExperimentalProcessIdentity(process.pid);
  try {
    const { pid, state, stamp, creationTime100ns, inheritable, scope, treeExitVerified } = pin.snapshot();
    if (pid !== process.pid || state !== 'running' || inheritable !== false || !/^\d+$/.test(creationTime100ns) ||
        stamp !== `win32:${pid}:${creationTime100ns}` || scope !== 'single-process-observation-only' || treeExitVerified !== false) {
      throw new Error('Windows process HANDLE did not verify this incarnation');
    }
    return { status: 'ok', pid, stamp, scope, treeExitVerified };
  } finally { pin.close(); }
}

async function probeWindowsJob() {
  const { createExperimentalProcessJob, waitExperimentalJobEmpty } = await import('../src/platform/windows/experimental-process-job.mjs');
  const env = [`SystemRoot=${process.env.SystemRoot}`];
  if (process.versions.electron) env.push('ELECTRON_RUN_AS_NODE=1');
  // A distinctive exit code proves our child ran after resume. This is Job
  // lifetime evidence only, never proof of owner registration or isolation.
  const job = createExperimentalProcessJob({ command: process.execPath, args: ['-e', 'process.exitCode=37'], cwd: appRoot, env });
  try {
    const before = job.snapshot();
    if (before.state !== 'prepared' || before.resumed !== false || before.activeProcesses !== 1 ||
        before.killOnJobClose !== true || before.breakawayAllowed !== false || before.ownerRegistrationVerified !== false) {
      throw new Error('Windows child was not prepared under suspended Job custody');
    }
    job.resume();
    const after = await waitExperimentalJobEmpty(job);
    if (after.state !== 'exited' || after.activeProcesses !== 0 || after.leaderExitCode !== 37 || !after.jobEmptyObserved) {
      throw new Error('Windows child exit or Job emptiness not confirmed');
    }
    return { status: 'ok', launchMode: before.launchMode, ownerRegistrationVerified: before.ownerRegistrationVerified,
      leaderExitCode: after.leaderExitCode, jobEmptyObserved: after.jobEmptyObserved };
  } finally {
    if (!job.snapshot().jobEmptyObserved) {
      job.terminate();
      await waitExperimentalJobEmpty(job);
    }
    job.close();
  }
}

async function probeWindowsNative() {
  const results = {};
  const probes = { anchoredRead: probeWindowsRead, versionedPublication: probeWindowsPublication,
    processIdentity: probeWindowsIdentity, processJob: probeWindowsJob };
  for (const [name, probe] of Object.entries(probes)) {
    if (process.arch !== 'x64') results[name] = { status: 'unsupported', reason: 'Native Windows x64 required' };
    else results[name] = await probe().catch(failure);
  }
  return results;
}

// Exercise the selected native service. A platform without one must report
// its actual capability state, not try Linux /proc paths on the host drive.
async function probeProcessOwnership() {
  try {
    const { hostProcessTree, ownerAlive } = await import('../src/agents/managed/process-ownership.mjs');
    const service = hostProcessTree();
    if (!service.verified) return { status: service.status === 'not-run' ? 'not-run' : 'unsupported', reason: service.reason, capability: service.capability };
    const stamp = await service.stamp(process.pid);
    if (!stamp || !await ownerAlive({ pid: process.pid, stamp })) return { status: 'failed', error: 'native service could not verify its own process incarnation' };
    if (service.platform === 'linux') {
      const { bootId } = await import('../src/platform/linux/process-ownership.mjs');
      const boot = await bootId();
      if (!stamp.startsWith(boot + ':')) return { status: 'failed', error: 'self process stamp is not bound to the current boot id' };
      return { status: 'ok', pid: process.pid, stampFormat: 'bootId:starttime', bootIdLength: boot.length };
    }
    return { status: 'ok', pid: process.pid, mechanisms: service.mechanisms };
  } catch (error) {
    return failure(error);
  }
}

// Real bwrap availability probe (the production cached check runs true(1)
// inside the actual sandbox profile).
async function probeIsolation() {
  if (isolationGating === 'not-requested') return { status: 'not-run', gating: isolationGating, reason: 'isolation probe explicitly not requested' };
  try {
    const { isolationAvailable, isolationCapability } = await import('../src/agents/managed/process-isolation.mjs');
    const capability = isolationCapability();
    if (capability.state !== 'available') return { status: capability.status === 'not-run' ? 'not-run' : 'unsupported', available: false, gating: isolationGating, reason: capability.reason };
    const available = await isolationAvailable();
    return { status: available ? 'ok' : 'failed', available, gating: isolationGating };
  } catch (error) {
    return { ...failure(error), gating: isolationGating };
  }
}

async function probeBundledGit() {
  try {
    const { ensureGit } = await import('../src/agents/managed/git-runtime.mjs');
    const runtime = await ensureGit();
    return { status: 'ok', source: runtime.source, command: runtime.command, version: runtime.version, execPath: runtime.env.GIT_EXEC_PATH ?? null };
  } catch (error) {
    return failure(error);
  }
}

async function probePiRuntime() {
  let piHome;
  try {
    const { resolveBundledPiRuntime } = await import('../src/agents/managed/pi-runtime.mjs');
    piHome = await fixture();
    // Do not let ambient selectors redirect the integrity check to another
    // integration or executable. Preserve normal Windows shell discovery.
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^NOZELI_PI_(INTEGRATION_ROOT|NODE)$/i.test(key)) delete env[key];
    const runtime = await resolveBundledPiRuntime({ appRoot, packaged, piHome, env });
    const node = packaged ? nodeEvidence(runtime.command, runtime.manifest.node) : null;
    const files = runtime.manifest.pi?.files;
    if (!files?.['src/owner.mjs'] || !files['src/launch.mjs'] || runtime.args[0] !== runtime.entry) {
      throw new Error('Private Pi manifest or launch entry incomplete');
    }
    return {
      status: 'ok', command: runtime.command, entry: runtime.entry, packagedNode: packaged,
      sdk: runtime.manifest.pi.sdk, manifestFilesVerified: Object.keys(files).length, node,
    };
  } catch (error) {
    return failure(error);
  } finally {
    if (piHome) await fs.rm(piHome, { recursive: true, force: true }).catch(() => {});
  }
}

// Both production resolvers check regular-file identity, platform, arch,
// executable access and the recorded digest. Require that digest and bind the
// selected command to the actual package layout, not an arbitrary path.
function nodeEvidence(executable, manifest) {
  const expected = path.join(appRoot, 'runtime', 'node', runtimeExecutableName());
  if (executable !== expected || !/^[a-f0-9]{64}$/.test(manifest?.sha256Executable)) {
    throw new Error('Bundled Node executable path or SHA-256 missing or invalid');
  }
  return { status: 'ok', platform: manifest.platform, arch: manifest.arch, executable, sha256Verified: true };
}

async function probeBundledNode() {
  try {
    if (!packaged) {
      const directory = await fs.lstat(path.join(appRoot, 'runtime', 'node')).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (!directory) return { status: 'not-run', reason: 'development tree has no runtime/node bundle' };
    }
    const { readBundledNode } = await import('../src/agents/managed/pi-runtime.mjs');
    const { executable, manifest } = await readBundledNode(appRoot);
    return nodeEvidence(executable, manifest);
  } catch (error) {
    return failure(error);
  }
}

evidence.executedProbes.safeFileIo = await probeSafeFileIo();
evidence.executedProbes.durablePersistence = await probeDurablePersistence();
evidence.executedProbes.processOwnership = await probeProcessOwnership();
evidence.executedProbes.executionIsolation = await probeIsolation();
if (process.platform === 'win32') evidence.windowsNativeProbes = await probeWindowsNative();
evidence.executedProbes.bundledGit = await probeBundledGit();
// Avoid hashing the same Node binary twice on success; still check it
// independently when the Pi tree is damaged or unavailable.
const { node, ...pi } = await probePiRuntime();
evidence.executedProbes.bundledPiRuntime = pi;
evidence.executedProbes.bundledNodeRuntime = node ?? await probeBundledNode();

const snapshot = capabilitySnapshot();
evidence.declaredCoverage = implementationCoverage();
evidence.capabilities = snapshot.capabilities;
evidence.residualBoundaries = snapshot.residualBoundaries;

const required = ['safeFileIo', 'durablePersistence', 'processOwnership', 'bundledGit', 'bundledPiRuntime'];
if (packaged) required.push('bundledNodeRuntime');
if (isolationGating === 'required') required.push('executionIsolation');
const failures = required.filter(name => evidence.executedProbes[name]?.status !== 'ok')
  .map(name => ({ probe: name, status: evidence.executedProbes[name]?.status ?? 'missing' }));
if (!packaged && evidence.executedProbes.bundledNodeRuntime.status === 'failed') failures.push({ probe: 'bundledNodeRuntime', status: 'failed' });
const requiredCoverageMissing = evidence.declaredCoverage.missing;
evidence.managedExecution = {
  platform: evidence.host.platformRaw,
  declaredCoverageComplete: requiredCoverageMissing.length === 0, declaredCoverageMissing: requiredCoverageMissing,
  isolationGating,
  requiredProbes: required,
  failed: failures,
  ready: requiredCoverageMissing.length === 0 && failures.length === 0,
  note: 'Readiness requires declared shared contracts AND executed host evidence. Skipping isolation cannot fill missing coverage. Scoped Windows desktop observations do not qualify shared file safety, durability, process ownership or sandboxing.',
};

process.stdout.write(JSON.stringify(evidence, null, pretty ? 2 : 0) + '\n');
if (!evidence.managedExecution.ready) process.exitCode = 1;
