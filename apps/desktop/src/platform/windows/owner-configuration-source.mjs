// Copy only explicit Nozeli configuration into each owner, never ambient homes.
// Each target update is CAS against the last copied bytes; owner/external edits
// are retained as conflicts. Source HANDLEs stay verified through publication.
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createWindowsDesktopProfileIO} from './desktop-profile.mjs';
import {createExperimentalWindowsPersistence,openExperimentalPersistenceParent} from './experimental-persistence.mjs';
import {experimentalPrivateDirectoryComponents} from './experimental-directories.mjs';

const legacyNames=['models.json','auth.json','models-store.json','settings.json'];
const discovery='nozeli-source-discovery.json';
const names=[...legacyNames,discovery];
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=()=>Object.assign(Error('Private owner configuration changed independently; source and owner versions retained'),{code:'PI_CONFIGURATION_CONFLICT'});
export function createOwnerConfigurationSource({sourceRoot,sourceDirectory,targetRoot,home,agentDir}){
 const sourceRelative=experimentalPrivateDirectoryComponents(sourceRoot,sourceDirectory).join('/');
 const io=createWindowsDesktopProfileIO(targetRoot),persistence=createExperimentalWindowsPersistence(targetRoot);
 const manifestFile=path.join(home,'configuration-source.json');
 let pending;
 const synchronize=async()=>{
  const previous=await io.read(manifestFile,{maxBytes:65536});
  let state=null;
  if(previous.bytes){try{state=JSON.parse(previous.bytes.toString('utf8'));}catch{throw fail();}
   const members=state?.schema===1?legacyNames:state?.schema===2?names:null;
   if(!members||state.sourceDirectory!==sourceDirectory||!state.files||Object.keys(state.files).length!==members.length)throw fail();
   for(const name of members){
    const hash=state.files[name]?.sha256;
    if(hash!==null&&(typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash)))throw fail();
   }
  }
  const next={schema:2,sourceDirectory,files:{}};
  // The discovery catalog is a read-only projection, not owner state. A v1
  // manifest has never published it, so migration requires an absent target.
  // Check this before changing any other member of the configuration.
  const discoveryBase=state?.files[discovery]?.sha256??null;
  if((await io.read(path.join(agentDir,discovery),{maxBytes:8*1024*1024})).sha256!==discoveryBase)throw fail();
  for(const name of names){
   let parent,file;
   try{
    parent=openExperimentalPersistenceParent(sourceRoot,sourceRelative+'/'+name);
    try{file=parent.openPrivateObjectRead(name);}catch(error){if(error.code!=='WIN32_IO_ERROR'||error.win32Code!==2)throw error;}
    let bytes=null,identity=null;
    if(file){const stat=file.stat();if(stat.size>8n*1024n*1024n)throw Object.assign(Error('Private configuration exceeds 8 MiB'),{code:'PI_CONFIGURATION_LIMIT'});
     const chunks=[];let offset=0;while(offset<Number(stat.size)){const chunk=file.readAt(offset,Math.min(262144,Number(stat.size)-offset));if(!chunk.length)throw fail();chunks.push(chunk);offset+=chunk.length;}bytes=Buffer.concat(chunks,offset);identity=stat.identity;file.verify();}
    const sourceSha256=bytes===null?null:sha(bytes),target=path.join(agentDir,name),current=await io.read(target,{maxBytes:8*1024*1024});
    const expected=state?.files[name]?.sha256??null;
    // Never adopt an unknown pre-existing owner file, even if its bytes happen
    // to equal the source: an independently written auth version has authority.
    if(current.sha256!==expected&&(name===discovery||!state||sourceSha256!==expected))throw fail();
    const verify=()=>{if(file)file.verify();else if(parent.inspectEntry(name))throw fail();parent.verify();};
    verify();
    if(sourceSha256!==expected){
     if(bytes===null)await persistence.removeVersioned(experimentalPrivateDirectoryComponents(targetRoot,target).join('/'),{expectedSha256:expected});
     else await persistence.writeStream(experimentalPrivateDirectoryComponents(targetRoot,target).join('/'),[bytes],{expectedSha256:expected,expectedNewSha256:sourceSha256,beforePublish:verify});
    }
    verify();next.files[name]={sha256:sourceSha256,sourceIdentity:identity,sourceParentIdentity:parent.identity()};
   }finally{file?.close();parent?.close();}
  }
  await io.write(manifestFile,Buffer.from(JSON.stringify(next)),{expectedSha256:previous.sha256});
 };
 // An explicit selection arriving during a sync must see changes made after
 // that sync opened its source handles. Serialize, never share the old read.
 return Object.freeze({synchronize(){
  const operation=pending?pending.then(synchronize,synchronize):synchronize();
  pending=operation;
  return operation.finally(()=>{if(pending===operation)pending=null;});
 }});
}
