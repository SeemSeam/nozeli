import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createCatalogRuntime, DISCOVERY_FILE, refreshNativeCatalog, sourceBinding} from '../src/model-catalog.mjs';

const provider = 'synthetic-service';
const raw = {piGuiCustomEndpoint: true, api: 'openai-completions', baseUrl: 'https://source.invalid/v1/', apiKey: 'synthetic-original', models: []};
const listed = {id: 'explicit', images: true, reasoning: true, contextWindow: 4096, maxTokens: 1024,
  baseUrl: 'https://ignored.invalid', headers: {'X-Ignore': 'never'}, api: 'wrong', apiKey: 'ignored'};
const source = {complete: true, binding: sourceBinding(provider, raw), protocol: raw.api, status: 'failed', stale: true,
  revision: 3, catalogRevision: 2, models: [listed, {id: 'embedding', nonChat: true}, {id: 'reflected', name: raw.apiKey}]};
const serialize = value => JSON.stringify({schema: 2, sources: {[provider]: value}});

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-catalog-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const configure = async config => {
    const text = '\uFEFF// local fixture\n' + JSON.stringify({providers: {[provider]: config}});
    await writeFile(path.join(dir, 'models.json'), text);
    return text;
  };
  const publish = value => writeFile(path.join(dir, DISCOVERY_FILE), serialize(value));
  await configure(raw);
  await publish(source);
  return {dir, configure, publish};
}

test('complete last good catalog is explicitly selectable, not an implicit default or a transport authority', async t => {
  const {dir, configure, publish} = await fixture(t);
  const runtime = await createCatalogRuntime(dir);
  const model = runtime.getModel(provider, listed.id);
  assert.equal(model.baseUrl, raw.baseUrl);
  assert.equal(model.api, raw.api);
  assert.equal(model.headers, undefined);
  assert.equal(model.maxTokens, listed.maxTokens);
  assert.deepEqual(model.input, ['text', 'image']);
  assert.deepEqual(runtime.getModels(provider).map(m => m.id), ['explicit']);
  assert.ok((await runtime.getAvailable(provider)).some(m => m.id === listed.id));
  assert.ok(!runtime.getAvailableSnapshot().some(m => m.provider === provider));
  const rotated = {...raw, apiKey: 'synthetic-replacement'};
  const bytes = await configure(rotated);
  await runtime.refresh({allowNetwork: false, providers: [provider]});
  assert.equal(runtime.getModel(provider, listed.id), undefined);
  await assert.rejects(runtime.prepareRequest(model), {code: 'PI_NO_MODEL'});
  await publish({...source, binding: sourceBinding(provider, rotated)});
  await runtime.refresh({allowNetwork: false, providers: [provider]});
  const recovered = runtime.getModel(provider, listed.id);
  assert.equal((await runtime.prepareRequest(recovered)).options.apiKey, rotated.apiKey);
  assert.equal(await readFile(path.join(dir, 'models.json'), 'utf8'), bytes);
});

test('manual fields win while incomplete or mismatched data contributes nothing', async t => {
  const {dir, configure, publish} = await fixture(t);
  await configure({...raw, models: [{id: listed.id, name: 'Manual', reasoning: false, input: ['text']}]});
  const runtime = await createCatalogRuntime(dir);
  const current = () => runtime.getModel(provider, listed.id);
  assert.equal(current().name, 'Manual');
  assert.equal(current().reasoning, false);
  assert.deepEqual(current().input, ['text']);
  assert.equal(current().contextWindow, 4096);
  assert.ok(runtime.getAvailableSnapshot().some(m => m.provider === provider && m.id === listed.id));
  for (const change of [{complete: false}, {protocol: 'anthropic-messages'}, {binding: sourceBinding('other-provider', raw)}]) {
    await publish({...source, ...change, models: [{...listed, contextWindow: 7777}, {id: 'untrusted'}]});
    await runtime.refresh({allowNetwork: false, providers: [provider]});
    assert.equal(current().name, 'Manual');
    assert.notEqual(current().contextWindow, 7777);
    assert.equal(runtime.getModel(provider, 'untrusted'), undefined);
  }
});

test('an absent trusted snapshot cannot fall through to filesystem discovery', async t => {
  const {dir} = await fixture(t);
  let snapshot;
  const runtime = await createCatalogRuntime(dir, {refreshOnCreate: false}, {
    readModels: () => JSON.stringify({providers: {[provider]: raw}}), readDiscovery: () => snapshot,
  });
  assert.equal(runtime.getModel(provider, listed.id), undefined);
  snapshot = serialize(source);
  await runtime.refresh({allowNetwork: false, providers: [provider]});
  assert.equal(runtime.getModel(provider, listed.id).contextWindow, 4096);
  snapshot = undefined;
  await runtime.refresh({allowNetwork: false, providers: [provider]});
  assert.equal(runtime.getModel(provider, listed.id), undefined);
});

test('native refresh excludes arbitrary sources and returns no remote diagnostics', async t => {
  const offline = process.env.PI_OFFLINE;
  delete process.env.PI_OFFLINE;
  t.after(() => { if (offline !== undefined) process.env.PI_OFFLINE = offline; });
  const requests = [];
  const runtime = {
    getProvider: id => ({id, refreshModels: true}),
    hasConfiguredAuth: id => id !== 'google',
    refresh: async options => {
      requests.push(options.providers);
      return {aborted: false, errors: new Map([['openai', Error('synthetic-private-diagnostic')]])};
    },
  };
  const result = await refreshNativeCatalog(['openai', provider, 'anthropic', 'google', 'openai'], async () => runtime, () => {});
  assert.deepEqual(requests, [['openai', 'anthropic', 'google']]);
  assert.deepEqual(result.providers.map(row => row.status), ['failed', 'unsupported', 'succeeded', 'failed']);
  assert.ok(!JSON.stringify(result).includes('synthetic-private-diagnostic'));
});

test('a cached native addition is selectable but cannot displace a shipped fallback', async t => {
  const {dir} = await fixture(t);
  const runtime = await createCatalogRuntime(dir, {refreshOnCreate: false});
  const [baseline] = runtime.getModels('openai');
  const extra = {...baseline, id: 'synthetic-native-addition'};
  await writeFile(path.join(dir, 'auth.json'), JSON.stringify({openai: {type: 'api_key', key: 'synthetic-native-key'}}));
  await writeFile(path.join(dir, 'models-store.json'), JSON.stringify({
    openai: {models: [extra], lastModified: Number.MAX_SAFE_INTEGER, checkedAt: 1},
  }));
  await runtime.refresh({providers: ['openai'], allowNetwork: false});
  assert.equal(runtime.getModel('openai', extra.id)?.id, extra.id);
  assert.ok((await runtime.getAvailable('openai')).some(m => m.id === extra.id));
  const automatic = runtime.getAvailableSnapshot().filter(m => m.provider === 'openai');
  assert.ok(automatic.some(m => m.id === baseline.id));
  assert.ok(!automatic.some(m => m.id === extra.id));
});
