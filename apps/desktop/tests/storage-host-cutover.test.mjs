import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {DesktopHost} from '../src/main/host.mjs';
async function setup(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'storage-host-cutover-'));const root=path.join(dir,'project');await fs.mkdir(root);await fs.writeFile(path.join(root,'paper.md'),'original');const host=new DesktopHost(path.join(dir,'profile'));t.after(async()=>{await host.storage.db.close();await fs.rm(dir,{recursive:true,force:true});});return {host,root,dir};}
test('UUID and automatic Git stay stable; copied duplicate UUID cannot silently fork',async t=>{const {host,root,dir}=await setup(t);const a=await host.registerDirectory(root);assert.match(a.id,/^[a-f0-9-]{36}$/);const again=await host.registerDirectory(root);assert.equal(again.id,a.id);assert((await fs.readFile(path.join(root,'.gitignore'),'utf8')).includes('/.nozeli/'));await host.storage.putProject(a.id,'notes','n',{id:'n',projectId:a.id,text:'portable'});const copy=path.join(dir,'copy');await fs.cp(root,copy,{recursive:true});await assert.rejects(host.registerDirectory(copy),{code:'PROJECT_IDENTITY_CONFLICT'});assert.equal((await host.storage.getProject(a.id,'notes','n')).projectId,a.id);assert.equal(await fs.readFile(path.join(root,'paper.md'),'utf8'),'original');});
test('missing root cannot prevent view recovery or removal and is never recreated',async t=>{const {host,root,dir}=await setup(t);const p=await host.registerDirectory(root);await host.writeState(p.id,{workspace:{draft:'retained'}});await fs.rename(root,path.join(dir,'gone'));await assert.rejects(host.requireProject(p.id),{code:'PROJECT_ROOT_MISSING'});await host.writeState(p.id,{workspace:{draft:'newer'}});assert.equal((await host.readState(p.id)).state.workspace.draft,'newer');await host.removeProject(p.id);assert.equal((await host.recent()).projects.length,0);assert.equal(await fs.access(root).then(()=>true,()=>false),false);});
test('overlapping picks share a single Git journal and do not block recent behind the project writer',async t=>{
 const {host,root}=await setup(t);
 const {id}=await host.storage.register(root,{deferVisit:true});
 const put=host.storage.putRecovery.bind(host.storage);
 let prepared=0;
 host.storage.putRecovery=async(projectId,key,value,...rest)=>{
  const result=await put(projectId,key,value,...rest);
  if(key==='git-init'&&value.phase==='prepared'){
   prepared++;
   const {projects}=await host.recent();
   assert.equal(projects.find(project=>project.id===id)?.available,true);
  }
  return result;
 };
 const results=await Promise.all([host.pick(root,{deferVisit:true}),host.pick(root,{deferVisit:true})]);
 assert.equal(prepared,1);
 assert.deepEqual(results.map(result=>result.project.id),[id,id]);
 const journal=await host.storage.getRecovery(id,'git-init');
 assert.equal(journal.phase,'complete');
 assert.equal(await fs.readFile(path.join(root,'.git','nozeli-initialization'),'utf8'),journal.operationId);
});
