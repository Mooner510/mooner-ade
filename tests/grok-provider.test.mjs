import test from 'node:test';
import assert from 'node:assert/strict';
import { chatAgents, chatCapabilities, createChatProtocol, isAcpAgent, isRetiredAgent } from '../apps/local-server/src/chat-rpc.js';
import { validateAppState } from '../apps/local-server/src/ui-state.js';

const app = settings => ({ openProjects: [], activeProjectId: '', settings });

test('Grok Build is the only ACP agent; Cursor is retired and offers nothing', () => {
  assert.deepEqual(chatAgents, ['claude', 'codex', 'grok']);
  assert.deepEqual(['claude', 'codex', 'cursor', 'grok'].map(isAcpAgent), [false, false, false, true]);
  assert.deepEqual(['claude', 'cursor'].map(isRetiredAgent), [false, true]);
  const grok = JSON.stringify(chatCapabilities('grok'));
  assert.ok(grok.includes('Grok Build'));
  assert.ok(!grok.includes('Cursor'));
  assert.deepEqual(chatCapabilities('grok').sandboxes, []);
  const retired = chatCapabilities('cursor');
  assert.equal(retired.retired, true);
  assert.deepEqual([retired.sandboxes, retired.efforts, retired.steer, retired.runEverything], [[], [], false, false], 'a retired agent offers nothing');
});

test('saved app state keeps grok in per-provider lists and refuses unknown providers', () => {
  const good = { chatModelPins: { grok: ['grok-4.7'] }, agentsOff: ['grok'] };
  assert.deepEqual(validateAppState(app(good)).settings, good);
  assert.throws(() => validateAppState(app({ chatModelPins: { bogus: [] } })));
});

// A Grok Build ACP agent as the wire shows it: its own auth method, models that name their context window, and the turn's usage in the answer's _meta.
function grokWire(promptMeta) {
  const events = [], sent = [];
  let protocol;
  const models = { currentModelId: 'grok-4.7', availableModels: [
    { modelId: 'grok-4.7', name: 'Grok 4.7', _meta: { totalContextTokens: 256000 } },
    { modelId: 'composer-2.5', name: 'Composer 2.5', _meta: { totalContextTokens: 200000 } }] };
  const configOptions = [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'grok-4.7', options: models.availableModels.map(item => ({ value: item.modelId, name: item.name })) },
    { id: 'reasoning_effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'high', options: ['low', 'high'].map(value => ({ value, name: value })) },
    { id: 'fast', name: 'Speed', type: 'select', currentValue: 'false', options: [{ value: 'false', name: 'Standard' }, { value: 'true', name: 'Fast' }] }];
  const write = async line => {
    const message = JSON.parse(line); sent.push(message);
    queueMicrotask(() => {
      if (message.method === 'initialize') protocol.handle({ id: message.id, result: { authMethods: [{ id: 'grok.com' }, { id: 'cached_token' }], agentCapabilities: { loadSession: true } } });
      else if (message.method === 'session/new') protocol.handle({ id: message.id, result: { sessionId: 's1', models, configOptions, modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }, { id: 'ask' }] } } });
      else if (message.method === 'session/prompt') protocol.handle({ id: message.id, result: { stopReason: 'end_turn', _meta: promptMeta } });
      else if (message.id !== undefined) protocol.handle({ id: message.id, result: {} });
    });
  };
  protocol = createChatProtocol('grok', { write, emit: event => events.push(event) });
  return { protocol, events, sent };
}

test('Grok Build: signs in with the cached token, reads effort, fast and each model\'s window from the session', async () => {
  const { protocol, events, sent } = grokWire({});
  await protocol.initialize({ permissionMode: 'default' }, '/repo');
  assert.equal(sent.find(message => message.method === 'authenticate').params.methodId, 'cached_token');
  assert.equal(sent.find(message => message.method === 'session/new').params.cwd, '/repo');
  const caps = events.findLast(event => event.kind === 'capabilities').capabilities;
  assert.deepEqual(caps.efforts, ['low', 'high']);
  assert.deepEqual(caps.catalog.map(item => [item.id, item.window]), [['grok-4.7', 256000], ['composer-2.5', 200000]]);
  assert.ok(caps.configOptions.some(option => option.id === 'fast'));
  assert.equal(caps.tokens, true);
  assert.equal(events.findLast(event => event.kind === 'usage' && event.contextWindow).contextWindow, 256000);
  protocol.dispose();
});

test('Grok Build: a turn adds its tokens (cached part split out) and sets what the context holds now', async () => {
  const { protocol, events } = grokWire({ totalTokens: 20902, usage: { inputTokens: 41415, outputTokens: 260, cachedReadTokens: 41059, cacheCreationTokens: 350 } });
  await protocol.initialize({ permissionMode: 'default' }, '/repo');
  await protocol.send('hi', []);
  await new Promise(resolve => setTimeout(resolve, 20));
  const usage = events.findLast(event => event.kind === 'usage' && event.tokens);
  assert.deepEqual(usage.tokens, { input: 6, output: 260, cacheRead: 41059, cacheCreate: 350 });
  assert.equal(usage.contextTokens, 20902);
  assert.equal(usage.contextWindow, 256000);
  protocol.dispose();
});

test('Grok Build usage: the plan limit from `grok usage --json` becomes one window, and a failed read keeps the message', async () => {
  const { createUsage, parseGrokUsage } = await import('../apps/local-server/src/usage.js');
  const body = { status: 'ok', plan: 'Premium', period: 'weekly', usedPercent: 7.6056, resetsAt: '2026-12-11T04:49:22Z', payAsYouGo: { mode: 'noPersonalLimit', usedCents: 0 } };
  assert.deepEqual(parseGrokUsage(body), [{ key: 'weekly', label: '주간', percent: 8, resetsAt: Date.parse('2026-12-11T04:49:22Z') }]);
  assert.deepEqual(parseGrokUsage({ status: 'error' }), []);
  const calls = [];
  const usage = createUsage({ grokUsage: async options => { calls.push(options.env); return body; } });
  const reading = await usage.status('grok', { force: true });
  assert.equal(reading.provider, 'grok'); assert.equal(reading.plan, 'Premium'); assert.equal(reading.windows[0].key, 'weekly');
  assert.equal(reading.identity.label, 'Grok Build (Premium)');
  const broken = createUsage({ grokUsage: async () => { throw new Error('grok 명령을 찾지 못했습니다.'); } });
  assert.match((await broken.status('grok', { force: true })).error, /grok 명령/);
});

test('Grok Build terminal: opens `grok`, and a chat handed over resumes by its session id', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { terminalAgentCommand, seedTerminalSession } = await import('../apps/local-server/src/terminal-sessions.js');
  const directory = await mkdtemp(join(tmpdir(), 'ade-grok-term-'));
  try {
    assert.equal(await terminalAgentCommand(directory, 't1', 'grok'), 'grok');
    assert.equal(await terminalAgentCommand(directory, 't1', 'grok', 'chat-1'), 'grok', 'no saved session: a new one');
    const id = 'f80e6d95-530e-45bb-9696-80ed5f4180e1';
    await seedTerminalSession(directory, 'chat-1', id, 'grok');
    assert.equal(await terminalAgentCommand(directory, 't2', 'grok', 'chat-1'), `grok --resume ${id}`);
    await assert.rejects(terminalAgentCommand(directory, 't3', 'bogus'), /잘못된 에이전트/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
