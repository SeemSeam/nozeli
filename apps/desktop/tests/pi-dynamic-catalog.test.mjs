// Real desktop settings worker + pinned Pi sessions. Only the synthetic model
// listing is served; neither session submits a prompt.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {PiSettingsWorker} from '../src/agents/managed/pi-auth.mjs';
import {createNozeliPiSource} from '../src/agents/managed/pi-source.mjs';
import {ProviderSettings} from '../src/agents/managed/provider-settings.mjs';

const integration=process.env.NOZELI_TEST_PI_ROOT??path.resolve(import.meta.dirname,'../../../integrations/pi');
const provider='catalog-fixture',api='openai-completions',key='synthetic-catalog-key-only';
const manual={id:'local-choice',name:'Manual choice',contextWindow:65536,reasoning:true};
const local={id:'manual-only',name:'Private deployment'};
const definitions=[manual,local];
const common=[manual.id,...Array.from({length:16},(_,i)=>`fixture-${i}`)];
const first=[...common,'retired'],second=[...common,'replacement'];
const selector=id=>`${provider}/${id}`;
const ids=models=>models.map(model=>model.id).sort();

// Use a fresh process for each owner: no shared SDK module cache, ambient Pi
// home, provider keys, proxy configuration or inherited test-runner options.
async function runOwner(baseUrl,resume){
  globalThis.fetch=async()=>{throw Error('Unexpected network request from a native session');};
  const {OwnerRuntime}=await import(pathToFileURL(path.join(integration,'src/bridge.mjs')));
  const {providerHttpObserverSeq}=await import(pathToFileURL(path.join(integration,'src/http-observer.mjs')));
  const owner=new OwnerRuntime({send:()=>{}});
  const root=process.cwd(),agentDir=process.env.PI_CODING_AGENT_DIR;
  try{
    const started=await owner.start({cwd:path.join(root,'project'),home:path.join(root,'owner'),agentDir,
      role:'worker',rolePackageRoot:root,roleSkillCatalog:[],tools:[],nativeTools:'none',
      ...(resume??{model:selector('fixture-1')})});
    const session=owner.nativeRuntime.session;
    const checkSelection=(result,id)=>{
      assert.equal(result.effective.model,selector(id));
      for(const model of [session.modelRuntime.getModel(provider,id),session.model]){
        assert.equal(model?.provider,provider);
        assert.equal(model.id,id);
        assert.equal(model.api,api);
        assert.equal(model.baseUrl,baseUrl);
      }
    };
    assert.equal(started.resume,!!resume);
    assert.equal(started.hasPrompted,false);
    if(resume){
      assert.equal(started.sessionId,resume.sessionId);
      assert.equal(started.sessionFile,resume.sessionFile);
      checkSelection(started,'replacement');
    }else{
      checkSelection(started,'fixture-1');
      assert.equal(session.modelRuntime.getModel(provider,'retired')?.id,'retired');
      assert.equal(session.modelRuntime.getModel(provider,'replacement'),undefined);
      // Keep this same session open while the desktop replaces the catalog.
      const refreshed=once(process,'message');
      process.send('ready');
      await refreshed;
      // Pi restores a branch selection only for nonempty context. Add a local
      // journal marker, not a user turn or a fabricated assistant response.
      session.sessionManager.appendCustomMessageEntry('catalog-fixture','Local restore marker',false);
      const switched=await owner.model({selector:selector('replacement'),refreshProvider:true});
      checkSelection(switched,'replacement');
      assert.equal(owner.nativeRuntime.session,session);
    }
    assert.equal(session.modelRuntime.getModel(provider,'retired'),undefined);
    assert.equal(session.modelRuntime.getModel(provider,local.id)?.name,local.name);
    const configured=session.modelRuntime.getModel(provider,manual.id);
    assert.equal(configured.name,manual.name);
    assert.equal(configured.contextWindow,manual.contextWindow);
    assert.equal(configured.reasoning,true);
    assert.ok(!JSON.stringify([configured,session.model,started]).includes(key));
    return {sessionId:started.sessionId,sessionFile:started.sessionFile};
  }finally{
    await owner.stop();
    assert.equal(providerHttpObserverSeq(),0,'model selection and restore must not initiate HTTP');
  }
}

if(process.argv[2]==='--catalog-owner'){
  const identity=await runOwner(process.argv[3],JSON.parse(process.argv[4]));
  process.send(identity);
  process.disconnect();
}else test('automatic Pi catalog replaces IDs at equal count, preserves manual metadata and restores offline',{timeout:90000},async t=>{
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'nozeli-dynamic-catalog-'));
  const source=createNozeliPiSource({root});
  const env={HOME:root,USERPROFILE:root,PATH:process.env.PATH,PI_OFFLINE:'1',
    PI_CODING_AGENT_DIR:source.agentDir,NOZELI_PI_HOME:source.agentDir,NOZELI_TEST_PI_ROOT:integration,
    ...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot,TEMP:root,TMP:root}:{})};
  const runtime={command:process.execPath,args:[path.join(integration,'src/owner.mjs')],env};
  const openSettings=()=>new ProviderSettings({source,worker:new PiSettingsWorker({runtime,source,idleMs:0})});
  let settings=openSettings(),listing=first;
  const requests=[];
  const gate=Promise.withResolvers();
  const server=http.createServer(async(req,res)=>{
    requests.push([req.method,req.url,req.headers.authorization===`Bearer ${key}`]);
    if(!listing||req.method!=='GET'||req.url!=='/v1/models?limit=100')return res.writeHead(503).end();
    const data=listing.map(id=>({id,name:`Service ${id}`,context_window:32768,reasoning:false,
      apiKey:key,headers:{authorization:`Bearer ${key}`}}));
    await gate.promise;
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({object:'list',data,has_more:false}));
  });
  t.after(async()=>{
    gate.resolve();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    try{await settings.worker.stop();}finally{await fs.rm(root,{recursive:true,force:true});}
  });
  await Promise.all(['project','owner'].map(dir=>fs.mkdir(path.join(root,dir))));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const baseUrl=`http://127.0.0.1:${server.address().port}/v1`;
  const input={provider,api,baseUrl,discoveryMode:'auto'};
  const configFile=path.join(source.agentDir,'models.json');
  const checkPrivateConfig=async models=>{
    const bytes=await fs.readFile(configFile,'utf8');
    const config=JSON.parse(bytes).providers[provider];
    // Only the original private provider key, never a copy on model rows.
    assert.equal(config.apiKey,key);
    assert.equal(bytes.split(key).length,2);
    assert.deepEqual(config.models,models);
    return bytes;
  };
  const checkCatalog=async(expected,revision,configured,hidden=[])=>{
    const status=await settings.status();
    const row=status.sources.find(s=>s.provider===provider);
    assert.equal(row.revision,revision);
    assert.equal(row.credential.configured,true);
    assert.equal(row.discoveryMode,'auto');
    assert.deepEqual(ids(row.models),ids(configured));
    assert.equal(row.discovery.status,'succeeded');
    assert.deepEqual(ids(row.discovery.models),[...expected].sort());
    const models=status.models.filter(m=>m.provider===provider);
    assert.deepEqual(row.hidden,hidden);
    const candidates=expected.filter(id=>!hidden.includes(id)).map(selector).sort();
    assert.deepEqual(models.map(m=>m.selector).sort(),candidates);
    assert.deepEqual((await settings.models()).filter(m=>m.provider===provider).map(m=>m.selector).sort(),candidates);
    for(const model of models){
      const override=configured.find(m=>m.id===model.id);
      assert.equal(model.catalogSource,'discovered');
      assert.equal(model.entitlement,'unknown');
      if(override){assert.equal(model.name,override.name);assert.equal(model.thinking.source,'configured-metadata');}
    }
    const cache=await fs.readFile(settings.discoveryFile,'utf8');
    const record=JSON.parse(cache).sources[provider];
    assert.equal(record.complete,true);
    assert.deepEqual(ids(record.models),[...expected].sort());
    assert.ok(!cache.includes(key));
    assert.ok(!JSON.stringify(status).includes(key));
    assert.ok(!JSON.stringify(status).includes(record.binding));
    return row.discovery;
  };

  // Hold the first HTTP response until save has returned. Observe the automatic
  // request before joining it so an explicit refresh cannot mask a missing one.
  const requested=once(server,'request');
  const saved=await settings.saveApi({...input,operation:'create',models:[],credential:{action:'replace',value:key}});
  assert.equal(saved.saved,true);
  assert.deepEqual(saved.source.models,[]);
  assert.ok(!JSON.stringify(saved).includes(key));
  await requested;
  const pending=settings.discover({provider,expectedRevision:saved.revision});
  gate.resolve();
  const initial=await pending;
  assert.equal(initial.status,'succeeded');
  assert.deepEqual(ids(initial.models),[...first].sort());
  assert.ok(!JSON.stringify(initial).includes(key));
  await checkPrivateConfig([]);
  await checkCatalog(first,saved.revision,[]);
  assert.equal(requests.length,1);

  const edited=await settings.saveApi({...input,operation:'update',expectedRevision:saved.revision,
    models:definitions,credential:{action:'keep'}});
  assert.equal(edited.saved,true);
  const refresh={provider,expectedRevision:edited.revision};
  assert.equal((await settings.discover(refresh)).status,'succeeded');
  const before=await checkCatalog(first,edited.revision,definitions);
  const config=await checkPrivateConfig(definitions);
  assert.equal(requests.length,2);

  const launch=async(resume,replace)=>{
    const child=fork(import.meta.filename,['--catalog-owner',baseUrl,JSON.stringify(resume)],
      {cwd:root,env,execArgv:[],timeout:30000,signal:t.signal});
    const exited=once(child,'exit');
    let identity;
    child.on('message',message=>{if(message!=='ready')identity=message;});
    try{
      if(replace){
        const [event]=await Promise.race([once(child,'message'),exited]);
        assert.equal(event,'ready','native session must start against the original catalog');
        await replace();
        child.send('refreshed');
      }
      const [code,signal]=await exited;
      assert.equal(code,0,`Pi owner exited unexpectedly (${signal??code})`);
      assert.ok(identity?.sessionId&&identity.sessionFile);
      return identity;
    }finally{
      if(child.exitCode===null&&child.signalCode===null){child.kill();await exited;}
    }
  };
  const hidden=['fixture-0'];
  const identity=await launch(null,async()=>{
    // No source edit between the two 18-entry listings. A count-only cache
    // would keep the retired selector and lose the replacement.
    listing=second;
    assert.equal((await settings.discover(refresh)).status,'succeeded');
    listing=null; // Offline, but keep counting even unsuccessful attempts.
    const after=await checkCatalog(second,edited.revision,definitions);
    assert.ok(after.catalogRevision>before.catalogRevision);
    assert.deepEqual(after.added,['replacement']);
    assert.deepEqual(after.removed,['retired']);
    await settings.saveApi({operation:'preferences',provider,expectedRevision:edited.revision,hidden});
    await settings.stop();
  });
  settings=openSettings();
  await checkCatalog(second,edited.revision+1,definitions,hidden);
  assert.deepEqual(await launch(identity),identity);
  await settings.stop();
  assert.equal(await checkPrivateConfig(definitions),config,'discovery and sessions must not rewrite models.json');
  for(const name of await fs.readdir(source.agentDir)){
    if(name.endsWith('.json')&&name!=='models.json'){
      assert.ok(!(await fs.readFile(path.join(source.agentDir,name),'utf8')).includes(key),`credential copied to ${name}`);
    }
  }
  assert.ok(!(await fs.readFile(identity.sessionFile,'utf8')).includes(key));
  assert.deepEqual(requests,Array(3).fill(['GET','/v1/models?limit=100',true]));
});
