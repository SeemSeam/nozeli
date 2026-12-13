import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {runtimeExecutableName,sha256File} from '../src/platform/shared/runtime-assets.mjs';
import {capabilityStatus, implementationCoverage} from '../src/platform/platform-capabilities.mjs';

const probe=fileURLToPath(new URL('../tools/platform-probe.mjs',import.meta.url));
const appRoot=path.resolve(import.meta.dirname,'..');
function run(args=[],entry=probe,env=process.env){
  const result=spawnSync(process.execPath,[entry,...args],{encoding:'utf8',timeout:30000,windowsHide:true,env});
  assert.ifError(result.error);
  assert.ok([0,1].includes(result.status),result.stderr);
  const report=JSON.parse(result.stdout);
  assert.equal(report.host.platformRaw,process.platform);
  assert.equal(report.host.arch,process.arch);
  return {result,report};
}

test('the native CLI reports unavailable mechanisms without using another platform implementation',()=>{
  const {result,report}=run();
  assert.deepEqual(report.declaredCoverage,implementationCoverage());
  for(const [capability,name] of [['safe-file-io','safeFileIo'],['durable-persistence','durablePersistence'],['verified-process-ownership','processOwnership'],['execution-isolation','executionIsolation']]){
    const status=capabilityStatus(capability).status;
    if(status!=='implemented')assert.equal(report.executedProbes[name].status,status);
  }
  if(!implementationCoverage().complete){assert.equal(report.managedExecution.ready,false);assert.equal(result.status,1);}
  if(process.platform!=='linux')assert.notEqual(report.executedProbes.processOwnership.code,'ENOENT');
  if(process.platform!=='win32')assert.equal(report.windowsNativeProbes,undefined);
  else if(process.arch==='x64'){
    const {anchoredRead,versionedPublication,processIdentity,processJob}=report.windowsNativeProbes;
    for(const check of [anchoredRead,versionedPublication,processIdentity,processJob])assert.equal(check.status,'ok',JSON.stringify(check));
    assert.equal(anchoredRead.symlinkDirectoryRejected.code,'FS_REPARSE_REJECTED');
    assert.deepEqual(versionedPublication.receipts.map(r=>r.durability),['namespace-not-qualified','namespace-not-qualified']);
    assert.equal(processIdentity.treeExitVerified,false);
    assert.equal(processJob.jobEmptyObserved,true);
    assert.equal(processJob.ownerRegistrationVerified,false);
    assert.equal(report.executedProbes.safeFileIo.code,'FS_PLATFORM_UNSUPPORTED');
    assert.equal(report.executedProbes.durablePersistence.code,'PERSISTENCE_UNSUPPORTED');
    assert.equal(report.executedProbes.processOwnership.status,'unsupported');
    assert.equal(report.executedProbes.executionIsolation.status,'unsupported');
    for(const id of ['bundled-pi-runtime','bundled-node-runtime','bundled-git'])assert.equal(report.capabilities[id].status,'not-run');
  }
});

test('opting out of the isolation probe records not-run and cannot complete missing coverage',()=>{
  const {result,report}=run(['--no-isolation']);
  assert.equal(report.executedProbes.executionIsolation.status,'not-run');
  assert.equal(report.executedProbes.executionIsolation.gating,'not-requested');
  assert.deepEqual(report.managedExecution.declaredCoverageMissing,implementationCoverage().missing);
  if(!implementationCoverage().complete){assert.equal(report.managedExecution.ready,false);assert.equal(result.status,1);}
});

test('extracted Windows package verifies its own Pi and standalone Node without promoting managed readiness',{
  skip:process.platform!=='win32'||process.arch!=='x64'||path.basename(path.dirname(appRoot)).toLowerCase()!=='resources',
},async()=>{
  const {result,report}=run(['--pretty']);
  const {bundledPiRuntime:pi,bundledNodeRuntime:node,bundledGit:git}=report.executedProbes;
  const integration=path.join(appRoot,'integrations/pi');
  const manifest=JSON.parse(await fs.readFile(path.join(integration,'runtime-manifest.json'),'utf8'));
  assert.equal(pi.status,'ok',pi.error);assert.equal(pi.packagedNode,true);
  assert.equal(pi.entry,path.join(integration,'src/owner.mjs'));
  assert.equal(pi.manifestFilesVerified,Object.keys(manifest.files).length);
  assert.equal(node.status,'ok',node.error);assert.equal(node.sha256Verified,true);
  assert.equal(pi.command,path.join(appRoot,'runtime/node/node.exe'));assert.equal(node.executable,pi.command);
  assert.equal(git.status,'ok',git.error);assert.equal(git.source,'bundled');
  assert.equal(report.managedExecution.ready,false);assert.equal(result.status,1);
});

// Exercise the real CLI, production resolver and pinned launcher's digest loop
// in an isolated layout. No host emulation or execution of a synthetic owner.
test('package resolution ignores ambient Pi selectors and never falls back on damaged assets',async t=>{
  const base=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'nozeli probe '));
  t.after(()=>fs.rm(base,{recursive:true,force:true}));
  const app=path.join(base,'resources/app'),entry=path.join(app,'tools/platform-probe.mjs');
  for(const file of ['tools/platform-probe.mjs','src/platform/platform-capabilities.mjs','src/platform/shared/runtime-assets.mjs',
    'src/agents/managed/pi-runtime.mjs','src/agents/managed/omp-credentials.mjs','src/agents/managed/shell-runtime.mjs']){
    await fs.mkdir(path.dirname(path.join(app,file)),{recursive:true});
    await fs.copyFile(path.join(appRoot,file),path.join(app,file));
  }
  const integration=path.join(app,'integrations/pi');
  const origin=path.basename(path.dirname(appRoot)).toLowerCase()==='resources'?appRoot:path.resolve(appRoot,'../..');
  const files={};
  for(const file of ['src/launch.mjs','src/owner.mjs','dist/vendor/pi-gui/packages/pi-sdk-driver/index.js','node_modules/@earendil-works/pi-coding-agent/package.json']){
    const target=path.join(integration,file);
    await fs.mkdir(path.dirname(target),{recursive:true});
    if(file==='src/launch.mjs')await fs.copyFile(path.join(origin,'integrations/pi',file),target);
    else await fs.writeFile(target,'{}\n');
    files[file]=await sha256File(target);
  }
  await fs.writeFile(path.join(integration,'runtime-manifest.json'),JSON.stringify({schema:1,sdk:'@earendil-works/pi-coding-agent@1.4.0',files}));
  const executable=path.join(app,'runtime/node',runtimeExecutableName());
  const manifest=path.join(app,'runtime/node/NODE-RUNTIME.json');
  await fs.mkdir(path.dirname(executable),{recursive:true});
  const bytes=Buffer.from('synthetic executable asset');
  await fs.writeFile(executable,bytes,{mode:0o755});
  await fs.writeFile(manifest,JSON.stringify({schema:1,platform:process.platform,arch:process.arch,executable:runtimeExecutableName(),
    sha256Executable:createHash('sha256').update(bytes).digest('hex')}));
  const env={...process.env,NOZELI_PI_INTEGRATION_ROOT:path.join(base,'absent'),NOZELI_PI_NODE:process.execPath};
  const observe=()=>run(['--no-isolation'],entry,env).report.executedProbes;
  const good=observe();
  assert.equal(good.bundledPiRuntime.status,'ok',good.bundledPiRuntime.error);
  assert.equal(good.bundledPiRuntime.entry,path.join(integration,'src/owner.mjs'));
  assert.equal(good.bundledPiRuntime.command,executable);assert.equal(good.bundledPiRuntime.packagedNode,true);
  assert.equal(good.bundledNodeRuntime.sha256Verified,true);
  await fs.appendFile(path.join(integration,'src/owner.mjs'),'changed');
  const damaged=observe();
  assert.match(damaged.bundledPiRuntime.error,/integrity mismatch: src\/owner\.mjs/);
  assert.equal(damaged.bundledNodeRuntime.status,'ok');
  await fs.writeFile(path.join(integration,'src/owner.mjs'),'{}\n');
  await fs.appendFile(executable,'changed');
  const corrupt=observe();
  assert.equal(corrupt.bundledPiRuntime.status,'failed');assert.equal(corrupt.bundledNodeRuntime.status,'failed');
  await fs.unlink(manifest);
  const missing=observe();
  assert.equal(missing.bundledPiRuntime.status,'failed');assert.equal(missing.bundledNodeRuntime.status,'failed');
});
