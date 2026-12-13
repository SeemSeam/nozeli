// Real Electron, private Pi owners, a disposable project and the loopback model fixture.
// From apps/desktop: npm run build:pi && npm run build:renderer && node tests/desktop-frontdesk-chat-recovery-live.mjs
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import {recoverPiProvider} from '../src/agents/managed/pi-process-ownership.mjs';
import {serve} from './pi-provider.fixture.mjs';

const appRoot = path.resolve(import.meta.dirname, '..');
const out = await fs.mkdtemp(path.join(os.tmpdir(), 'nozeli-frontdesk-chat-'));
const config = path.join(out, '.Nozeli');
const home = path.join(out, 'home');
const profile = path.join(config, 'desktop');
const project = path.join(out, 'project');
await fs.mkdir(home);
await fs.mkdir(project);
await fs.writeFile(path.join(project, 'reading.txt'), 'Synthetic frontdesk recovery project.\n');

const skipInput = 'Ordinary clarification regression';
const interruptedInput = 'Interrupted clarification regression';
const queuedInput = '  Later queued message\n\nKeep the original spacing.  ';
const askOnlyInput = 'Ask-only interrupted clarification regression';
const autoQueuedInput = 'Queued message for automatic recovery';
const skipQuestion = 'Which scope should the live frontdesk use?';
const interruptedQuestion = 'Which scope should the interrupted frontdesk use?';
const skippedReply = 'The live clarification was skipped.';
const queuedReply = 'The later queued message was delivered.';
const askOnlyQuestion = 'Which scope should the ask-only turn use?';
const autoQueuedReply = 'Automatic recovery delivered the later message.';
const skipCall = 'live-clarification';
const interruptedCall = 'interrupted-clarification';
const progressCall = 'progress-before-clarification';
const askOnlyCall = 'ask-only-clarification';
const question = (id, text) => ({tool: 'ask', id, args: {
  i: 'Clarify the scope',
  questions: [{id: 'scope', question: text, options: [{label: 'Section'}, {label: 'Whole project'}]}],
}});
const textOf = content => typeof content === 'string' ? content : content?.filter(part => part.type === 'text').map(part => part.text).join('');
const users = request => request.messages.filter(message => message.role === 'user').map(message => textOf(message.content));
const toolResult = (request, id) => request.messages.find(message => message.role === 'tool' && message.tool_call_id === id);
let recovering = false;
let frontdeskRound = 0;
const initialization = request => users(request).at(-1)?.includes('"event":"project-initialization"');
const provider = await serve(request => {
  const input = users(request).at(-1);
  if (initialization(request)) return {text: 'Fixture project initialized.'};
  const round = ++frontdeskRound;
  switch (round) {
    case 1:
      assert.equal(input, skipInput);
      assert(request.tools.some(tool => tool.function?.name === 'ask'));
      return question(skipCall, skipQuestion);
    case 2:
      assert.equal(input, skipInput);
      assert.deepEqual(JSON.parse(textOf(toolResult(request, skipCall)?.content)), {kind: 'chat'});
      return {text: skippedReply};
    case 3:
      assert.equal(input, interruptedInput);
      assert(request.tools.some(tool => tool.function?.name === 'nozeli_project_progress'));
      return {tool: 'nozeli_project_progress', id: progressCall, args: {action: 'list'}};
    case 4:
      assert.equal(input, interruptedInput);
      assert(toolResult(request, progressCall), 'Pi ran the preceding tool in the interrupted turn');
      return question(interruptedCall, interruptedQuestion);
    case 5:
      assert(recovering, 'Opening the project must not admit the queued input before the user recovers');
      assert.equal(input, queuedInput);
      assert.equal(users(request).filter(text => text === queuedInput).length, 1);
      return {text: queuedReply};
    case 6:
      assert.equal(input, askOnlyInput);
      return question(askOnlyCall, askOnlyQuestion);
    case 7:
      assert.equal(input, autoQueuedInput);
      assert.equal(users(request).filter(text => text === autoQueuedInput).length, 1);
      return {text: autoQueuedReply};
    default:
      assert.fail('Unexpected model request ' + round + ' for ' + JSON.stringify(input));
  }
});
const modelRequests = () => provider.requests.filter(request => !request.listing && !initialization(request));

const env = {...process.env};
for (const key of Object.keys(env)) {
  if (key !== 'XAUTHORITY' && (/^(NOZELI_|CCB_|CODEX_|OMP_|PI_)/.test(key) ||
    /AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY|NODE_OPTIONS|ELECTRON_RUN_AS_NODE/i.test(key))) delete env[key];
}
const ozone = process.env.NOZELI_OZONE || (process.env.DISPLAY ? 'x11' : process.env.WAYLAND_DISPLAY ? 'wayland' : 'headless');
Object.assign(env, {
  HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'),
  XDG_CACHE_HOME: path.join(home, '.cache'), XDG_STATE_HOME: path.join(home, '.local/state'),
  NOZELI_CONFIG_ROOT: config, NOZELI_USER_DATA: profile, NOZELI_TEST_INSTANCE: '1',
  NOZELI_TEST_PICK: project, NOZELI_HIDDEN: '0', NOZELI_OZONE: ozone,
});

let child, exit, browser, shell, chat, projectId, runtimeRoot, log = '';
const errors = [];
const owners = new Map();
async function until(observe, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (provider.errors.length) throw provider.errors[0];
    const found = await observe();
    if (found) return found;
    await pause(100);
  }
  throw Error('Timed out waiting for ' + label);
}
async function call(op, payload = {}) {
  const result = await shell.evaluate(({op, payload}) => window.nozeli.invoke(op, payload), {op, payload});
  assert.equal(result.ok, true, op + ': ' + JSON.stringify(result.error));
  return result.value;
}
async function launch() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  const {port} = listener.address();
  await new Promise(resolve => listener.close(resolve));
  const binary = process.env.NOZELI_TEST_BINARY;
  child = spawn(binary || createRequire(import.meta.url)('electron'), [
    ...(binary ? [] : [path.join(appRoot, 'src/main/main.cjs')]), '--ozone-platform=' + ozone,
  ], {cwd: project, env: {...env, NOZELI_DEBUG_PORT: String(port)}, stdio: ['ignore', 'pipe', 'pipe']});
  exit = new Promise(resolve => {
    child.once('error', error => resolve({error}));
    child.once('exit', (code, signal) => resolve({code, signal}));
  });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk; });
  browser = await until(() => puppeteer.connect({browserURL: 'http://127.0.0.1:' + port, defaultViewport: null}).catch(() => null), 'Electron CDP');
  shell = await surface('shell');
  chat = undefined;
}
async function surface(kind, open) {
  if (open) {
    const current = await findSurface(kind);
    if (current) return current;
    await shell.locator('#workspace-open-conversation:not([disabled])').click();
  }
  const page = await until(() => findSurface(kind), kind + ' surface');
  page.on('pageerror', error => errors.push(error.message));
  return page;
}
async function findSurface(kind) {
  for (const page of await browser.pages()) {
    if (await page.evaluate(kind => window.__nozeliReady &&
      (kind === 'shell' ? window.__workspaceScope?.role === kind : window.__workspaceScope?.kind === kind), kind).catch(() => false)) return page;
  }
}
const readChat = () => call('managed.chat.read', {projectId});
async function state() {
  const status = await call('managed.status', {projectId});
  runtimeRoot = status.runtimeRoot;
  for (const provider of Object.values(status.state?.providers || {})) {
    if (provider.kind === 'pi-node') owners.set(provider.ownerId, provider);
  }
  return status.state;
}
async function waitJob(input, desired) {
  return until(async () => {
    const job = (await state()).jobs.find(row => row.target === 'frontdesk' && row.text === input);
    if (job?.status === 'failed') assert.fail(JSON.stringify(job));
    return job?.status === desired && job;
  }, desired + ' frontdesk job for ' + JSON.stringify(input));
}
const confirmation = 'dialog[data-confirmation-dialog][open] [data-confirmation-confirm]';
async function compose(text, key, {confirm = false} = {}) {
  await chat.waitForSelector('#composer:not([readonly]):not([disabled])', {visible: true});
  await chat.focus('#composer');
  await chat.keyboard.sendCharacter(text);
  assert.equal(await chat.$eval('#composer', node => node.value), text);
  await chat.keyboard.press(key);
  if (confirm) await chat.locator(confirmation).click();
  await chat.waitForFunction(() => document.querySelector('#composer')?.value === '');
}
async function visibleText(selector, text) {
  await chat.waitForFunction((selector, text) => [...document.querySelectorAll(selector)].some(node =>
    node.getClientRects().length && getComputedStyle(node).visibility === 'visible' && node.innerText.includes(text)), {}, selector, text);
}
async function requireExit(expected) {
  assert.deepEqual(await Promise.race([exit, pause(15000, null, {ref: false})]), expected);
  await browser.disconnect();
  browser = undefined;
}

async function queueDuringAsk(input, questionText, later, expectedRequests) {
  await chat.waitForSelector('#frontdesk-clarification-skip:not([disabled])', {visible: true});
  await visibleText('.managed-frontdesk-clarification', questionText);
  await compose(later, 'Tab');
  const queued = await waitJob(later, 'queued');
  const {original, identity} = await until(async () => {
    const snapshot = await state();
    const job = snapshot.jobs.find(row => row.target === 'frontdesk' && row.text === input);
    if (job?.status !== 'running') return;
    const attempts = promptIdentity(job);
    assert.equal(attempts.length, 1);
    const [attempt] = attempts;
    const nativeUser = snapshot.timeline.entries.find(entry => entry.source === 'native' && entry.speaker === 'user' &&
      entry.ownership === 'verified' && !entry.streaming && entry.jobId === job.id &&
      entry.sessionId === attempt.sessionId && entry.requestId === attempt.requestId && entry.text === input);
    if (attempt.nativeEntryId || nativeUser?.entryId) {
      return {original: job, identity: [{...attempt, nativeEntryId: attempt.nativeEntryId ?? nativeUser.entryId}]};
    }
  }, 'durable native admission before the crash');
  assert(owners.size, 'Real Pi processes must own the turn');
  assert.deepEqual((await readChat()).queueItems, [{id: queued.id, text: later, lane: 'normal'}]);
  assert.equal(modelRequests().length, expectedRequests);
  return {original, identity, queued};
}

const promptIdentity = job => job.collabAttempts.filter(attempt => attempt.kind === 'prompt')
  .map(({requestId, sessionId, nativeEntryId}) => ({requestId, sessionId, nativeEntryId}));

async function crashAndReopen() {
  // Kill the isolated main process while the native ask is unresolved.
  assert(child.kill('SIGKILL'));
  await requireExit({code: null, signal: 'SIGKILL'});
  await launch();
  await shell.locator('[data-project-id="' + projectId + '"]').click();
  chat = await surface('conversation', true);
}

async function assertRecovered({original, identity, queued}, reply, disposition) {
  const completed = await waitJob(queued.text, 'completed');
  assert.equal(completed.id, queued.id, 'Resume dispatches the original queued input');
  await visibleText('#conversation-panel', reply);
  await chat.waitForSelector('#frontdesk-recover', {hidden: true});
  await chat.waitForSelector('#frontdesk-clarification-skip', {hidden: true});
  const recovered = await readChat();
  assert.equal(recovered.recovery, null);
  assert.equal(recovered.canSend, true);
  assert.deepEqual(recovered.queueItems, []);
  const jobs = (await state()).jobs;
  const archived = jobs.find(job => job.id === original.id);
  assert.equal(archived.status, 'interrupted');
  assert.equal(archived.restartRecovery.disposition, disposition);
  assert.deepEqual(promptIdentity(archived), identity, 'The original request keeps its native identity');
  assert.deepEqual(jobs.filter(job => job.text === queued.text).map(job => job.id), [queued.id]);
  assert.equal(promptIdentity(completed).length, 1);
}

try {
  await launch();
  await call('config.initialize', {mode: 'independent'});
  if (await shell.$eval('#configuration-setup', node => node.open).catch(() => false)) await shell.click('#configuration-cancel');
  await call('settings.providers.save', {operation: 'create', provider: 'chat-local', baseUrl: provider.url,
    api: 'openai-completions', models: [{id: 'scripted'}], credential: {action: 'replace', value: 'local-nonsecret'}});
  await call('settings.models.save', Object.fromEntries(['frontdesk', 'orchestrator', 'worker'].map(role => [role, {
    model: {mode: 'explicit', selector: 'chat-local/scripted'}, thinking: {mode: 'native-default'},
  }])));
  await shell.locator('#pick-project').click();
  projectId = await until(async () => (await call('workspace.bootstrap')).projectId, 'the fixture project');
  await call('managed.enable', {projectId});
  await until(async () => (await call('managed.status', {projectId})).ready, 'managed Pi startup');
  chat = await surface('conversation', true);

  await compose(skipInput, 'Enter');
  await chat.waitForSelector('#frontdesk-clarification-skip:not([disabled])', {visible: true});
  await visibleText('.managed-frontdesk-clarification', skipQuestion);
  assert.equal(modelRequests().length, 1);
  await chat.locator('#frontdesk-clarification-skip').click();
  await chat.waitForSelector(confirmation, {visible: true});
  assert.equal(modelRequests().length, 1, 'Opening the skip confirmation leaves the Pi ask pending');
  await chat.locator(confirmation).click();
  await waitJob(skipInput, 'completed');
  await visibleText('#conversation-panel', skippedReply);
  await chat.waitForSelector('#frontdesk-clarification-skip', {hidden: true});
  assert.equal((await state()).agents.find(agent => agent.target === 'frontdesk').interactions.length, 0);
  assert.equal(modelRequests().length, 2);

  await compose(interruptedInput, 'Enter', {confirm: true});
  const manual = await queueDuringAsk(interruptedInput, interruptedQuestion, queuedInput, 4);
  await crashAndReopen();
  const blocked = await until(async () => {
    const snapshot = await readChat();
    return snapshot.recovery && snapshot;
  }, 'the explicit recovery projection');
  assert.deepEqual(blocked.recovery, {jobId: manual.original.id});
  assert.equal(blocked.canSend, false);
  assert.equal(blocked.canQueue, true);
  assert(blocked.reasons.includes('CHAT_EFFECT_UNKNOWN'));
  assert.deepEqual(blocked.queueItems, [{id: manual.queued.id, text: queuedInput, lane: 'normal'}]);
  await chat.waitForSelector('#frontdesk-recover:not([disabled])', {visible: true});
  await chat.waitForSelector('.managed-chat-waiting [data-queue-id="' + manual.queued.id + '"]', {visible: true});
  assert.equal(modelRequests().length, 4, 'Restart and navigation must issue no inference');

  await chat.locator('#frontdesk-recover').click();
  await chat.waitForSelector(confirmation, {visible: true});
  assert.equal(modelRequests().length, 4, 'Opening the recovery confirmation does not release the queue');
  recovering = true;
  await chat.locator(confirmation).click();
  await assertRecovered(manual, queuedReply, 'user-reviewed');

  await compose(askOnlyInput, 'Enter');
  const automatic = await queueDuringAsk(askOnlyInput, askOnlyQuestion, autoQueuedInput, 6);
  await crashAndReopen();
  await assertRecovered(automatic, autoQueuedReply, 'clarification-interrupted');

  await call('session.requestClose');
  const needsConfirmation = shell.waitForSelector('#quit-choice[open]', {visible: true}).then(() => true, () => false);
  if (await Promise.race([exit.then(() => false), needsConfirmation])) await shell.locator('#quit-cancel').click();
  await requireExit({code: 0, signal: null});
  assert.equal(modelRequests().length, 7, 'Both recovered queues produce exactly one provider call each through shutdown');
  assert.deepEqual(provider.errors, []);
  assert.deepEqual(errors, []);
  console.log('Frontdesk live skip and restart recovery passed: ' + out);
} catch (error) {
  console.error(error);
  console.error('Frontdesk live evidence: ' + out);
  process.exitCode = 1;
  if (chat && !chat.isClosed()) await Promise.race([chat.screenshot({path: path.join(out, 'failure.png')}).catch(() => {}), pause(2000)]);
} finally {
  await browser?.disconnect();
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await exit;
  }
  await provider.close();
  if (runtimeRoot?.startsWith(profile + path.sep)) {
    for (const owner of owners.values()) await recoverPiProvider(owner, runtimeRoot).catch(error => {
      console.error('Pi owner cleanup failed:', error);
      process.exitCode = 1;
    });
  }
  await fs.writeFile(path.join(out, 'electron.log'), log);
  await fs.writeFile(path.join(out, 'model-requests.json'), JSON.stringify(provider.requests, null, 2));
}
