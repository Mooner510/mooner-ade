import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { consumeEvents, createUsageLedger, turnIdentity } from '../apps/local-server/src/usage-ledger.js';
import { buildReport } from '../apps/local-server/src/usage-report.js';
import { dirAccountKey, identityFromProfile } from '../apps/local-server/src/usage-accounts.js';

const result = (over) => ({ kind: 'result', status: 'success', at: 1_700_000_000_000, seq: 1, sessionId: 'sess', ...over });

test('Claude result usage is the turn itself, Codex usage events are a running total', () => {
  const claude = consumeEvents([
    result({ usage: { input: 10, output: 2, cacheRead: 0, cacheCreate: 0 }, costUsd: 0.1, turnCostUsd: 0.1 }),
    result({ at: 1_700_000_000_000 + 1000, seq: 2, usage: { input: 4, output: 1, cacheRead: 3, cacheCreate: 0 }, costUsd: 0.2, turnCostUsd: 0.1 })
  ], {}, { projectId: 'p', chatId: 'c', provider: 'claude', accountKey: 'unknown:claude:x', auth: 'login', source: 'backfill', deviceId: 'd', projectLabel: 'app' });
  assert.equal(claude.turns[0].tokens.input, 10);
  assert.equal(claude.turns[1].tokens.input, 4);
  assert.equal(claude.turns[1].tokens.cacheRead, 3);
  assert.equal(claude.turns[0].turnCostUsd, 0.1);
  const codex = consumeEvents([
    { kind: 'usage', tokens: { input: 100, output: 0, cacheRead: 0, cacheCreate: 0 }, at: 1 },
    result({ at: 2, costUsd: null }),
    { kind: 'usage', tokens: { input: 140, output: 10, cacheRead: 0, cacheCreate: 0 }, at: 3 },
    result({ at: 4, seq: 2, costUsd: null })
  ], {}, { projectId: 'p', chatId: 'c', provider: 'codex', accountKey: 'codex:a', auth: 'login', source: 'live', deviceId: 'd', projectLabel: 'app' });
  assert.equal(codex.turns[0].tokens.input, 100);
  assert.equal(codex.turns[1].tokens.input, 40);
  assert.equal(codex.turns[1].tokens.output, 10);
  assert.equal(codex.turns[0].turnCostUsd, null);
});

test('a chat that went on with another tool: each turn counts for the tool that ran it, a session gone back to counts on', () => {
  const ctx = { projectId: 'p', chatId: 'c', provider: 'claude', accountKey: 'claude:me', auth: 'login', source: 'live', deviceId: 'd', projectLabel: 'app' }, total = input => ({ input, output: 0, cacheRead: 0, cacheCreate: 0 });
  const move = (from, agent, seq, more) => ({ kind: 'divider', reason: 'swap', from, agent, left: from === 'codex' ? 'codex:g' : from, slot: agent === 'codex' ? 'codex:g' : agent, seq, at: seq, ...more });
  const { turns } = consumeEvents([result({ usage: total(10), costUsd: 1, turnCostUsd: 1 }), move('claude', 'codex', 2), { kind: 'usage', tokens: total(100), at: 3 }, result({ at: 4, seq: 4, costUsd: null }), move('codex', 'claude', 5, { resumed: true }), result({ at: 6, seq: 6, usage: total(7), costUsd: 1.5 }),
    move('claude', 'codex', 7, { resumed: true }), { kind: 'usage', tokens: total(130), at: 8 }, result({ at: 9, seq: 9, costUsd: null }), move('codex', 'codex', 10, { slot: 'codex:h' }), { kind: 'usage', tokens: total(40), at: 11 }, result({ at: 12, seq: 12, costUsd: null })], {}, ctx);
  assert.deepEqual(turns.map(turn => [turn.provider, turn.tokens.input]), [['claude', 10], ['codex', 100], ['claude', 7], ['codex', 30], ['codex', 40]]);
  assert.deepEqual(turns.map(turn => turn.accountKey === 'claude:me'), [true, false, true, false, false]); assert.equal(turns[2].turnCostUsd, 0.5);
});

test('a copied /clear transcript is one turn, and deleting the chat folder keeps the ledger', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-ledger-'));
  const data = path.join(root, 'data');
  const project = path.join(data, 'proj');
  const write = async (id, at) => {
    const dir = path.join(project, 'chat', id);
    await fs.mkdir(dir, { recursive: true });
    const event = { kind: 'result', status: 'success', at, seq: 1, sessionId: 'same', usage: { input: 3, output: 1, cacheRead: 0, cacheCreate: 0 }, turnCostUsd: 0.2, auth: 'login' };
    await fs.writeFile(path.join(dir, 'events.jsonl'), JSON.stringify(event) + '\n');
    await fs.writeFile(path.join(dir, 'meta.json'), JSON.stringify({ agent: 'claude', cwd: '/work/app', configDir: '/acc', sessionId: 'same', auth: 'login' }));
  };
  await write('chat-a', 1_700_000_100_000);
  await write('chat-b', 1_700_000_100_000);
  const ledger = createUsageLedger({ root: path.join(data, 'usage-ledger'), deviceId: 'device-1', keyOf: () => 'claude:abc' });
  await ledger.backfill(data);
  await fs.rm(project, { recursive: true, force: true });
  const review = await ledger.review({});
  assert.equal(review.turns, 1);
  assert.equal(review.tokens.input, 3);
  assert.equal(review.costUsd, 0.2);
  const again = await ledger.backfill(data);
  assert.equal(again, undefined);
  assert.equal((await ledger.review({})).turns, 1);
  const text = await fs.readFile(path.join(data, 'usage-ledger', 'turns.jsonl'), 'utf8');
  assert.match(text, /"source":"backfill"/);
  assert.equal(await ledger.dayCacheFresh(), true);
  await fs.writeFile(path.join(data, 'usage-ledger', 'days', 'index.json'), JSON.stringify({ sourceBytes: 1, days: [] }));
  assert.equal(await ledger.dayCacheFresh(), false);
  await ledger.review({});
  assert.equal(await ledger.dayCacheFresh(), true);
});

test('snapshots stay per device and a repeated reading inside 15 minutes is skipped', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-ledger-'));
  let clock = 1_000_000;
  const ledger = createUsageLedger({ root, deviceId: 'local-device', now: () => clock });
  const resetsAt = 90_000_000;
  const reading = (percent, at) => ({ provider: 'claude', at, plan: 'Max', account: { dir: '/acc' }, windows: [{ key: 'weekly', label: '주간', percent, resetsAt }], identity: identityFromProfile('claude', { organization: { id: 'org-1', plan_display_name: 'Max' } }, '/acc') });
  assert.equal(await ledger.observeSnapshot(reading(10, clock)), true);
  clock += 60_000;
  assert.equal(await ledger.observeSnapshot(reading(10, clock)), false);
  clock += 16 * 60_000;
  assert.equal(await ledger.observeSnapshot(reading(10, clock)), true);
  clock += 1000;
  assert.equal(await ledger.observeSnapshot(reading(40, clock)), true);
  await ledger.importRemote({ batches: [{ localId: 'other-device', name: '다른 PC', platform: 'darwin', records: [{ id: 'remote-turn', kind: 'turn', at: 1_500_000, payload: { projectId: 'p2', chatId: 'c2', provider: 'codex', accountKey: 'codex:acc', auth: 'login', model: 'gpt', tokens: { input: 8, output: 0, cacheRead: 0, cacheCreate: 0 }, turnCostUsd: null, status: 'success', durationMs: 0, toolCalls: 0, toolErrors: 0, tools: [], compactions: 0, projectLabel: 'other' } }, { id: 'remote-snap', kind: 'snapshot', at: clock, payload: { provider: 'codex', accountKey: 'codex:acc', plan: 'plus', windows: [{ key: 'weekly', label: '주간', percent: 3, resetsAt: null }], deviceName: '다른 PC' } }] }] });
  const combined = await ledger.review({ device: 'all' });
  assert.equal(combined.turns, 1);
  assert.equal(combined.providers.some(row => row.key === 'codex'), true);
  assert.ok(combined.snapshots.some(shot => shot.deviceId === 'local-device'));
  assert.ok(combined.snapshots.some(shot => shot.deviceId === 'other-device' && shot.provider === 'codex'));
  const local = await ledger.review({ device: 'local' });
  assert.equal(local.turns, 0);
  const other = await ledger.review({ device: 'other-device' });
  assert.equal(other.turns, 1);
  assert.equal(other.snapshots.every(shot => shot.deviceId === 'other-device'), true);
});

test('a folder with one confirmed login is grouped, and a second login is not', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-ledger-'));
  const data = path.join(root, 'data');
  const dir = path.join(data, 'proj', 'chat', 'c');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'events.jsonl'), JSON.stringify({ kind: 'result', status: 'success', at: 1_700_000_300_000, seq: 1, sessionId: 's', usage: { input: 1, output: 0, cacheRead: 0, cacheCreate: 0 } }) + '\n');
  await fs.writeFile(path.join(dir, 'meta.json'), JSON.stringify({ agent: 'claude', cwd: '/work/app', configDir: '/acc', auth: 'login' }));
  const ledger = createUsageLedger({ root: path.join(data, 'usage-ledger'), deviceId: 'd' });
  await ledger.backfill(data);
  const dirKey = dirAccountKey('claude', '/acc');
  await ledger.observeLogin(identityFromProfile('claude', { organization: { id: 'org-1', plan_display_name: 'Max' } }, '/acc'), '/acc');
  const grouped = await ledger.review({});
  assert.equal(grouped.aliasedTurns, 1);
  assert.equal(grouped.accounts.length, 1);
  assert.equal(grouped.accounts[0].key.startsWith('claude:org-1'), true);
  await ledger.observeLogin(identityFromProfile('claude', { organization: { id: 'org-2' } }, '/acc'), '/acc');
  const split = await ledger.review({});
  assert.equal(split.aliasedTurns, 0);
  assert.equal(split.accounts[0].key, dirKey);
});

test('the same turn id is stable and a provider filter drops the other agents', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-ledger-'));
  const ledger = createUsageLedger({ root, deviceId: 'd' });
  const file = path.join(root, 'one.jsonl');
  await fs.mkdir(path.dirname(file), { recursive: true });
  const line = (seq, provider) => JSON.stringify({ kind: 'result', status: 'failed', at: 1_700_000_400_000 + seq, seq, sessionId: `s${seq}`, usage: { input: 1, output: 0, cacheRead: 0, cacheCreate: 0 } });
  await fs.writeFile(file, `${line(1, 'claude')}\n`);
  await fs.writeFile(path.join(root, 'meta.json'), JSON.stringify({ agent: 'grok', cwd: '/work/app' }));
  await ledger.ingestFile({ file, projectId: 'p', chatId: 'c', meta: { agent: 'grok', cwd: '/work/app', auth: 'login' } });
  await ledger.ingestFile({ file, projectId: 'p', chatId: 'c', meta: { agent: 'grok', cwd: '/work/app', auth: 'login' } });
  const id = turnIdentity({ projectId: 'p', chatId: 'c', seq: 1, at: 1, provider: 'grok', sessionId: 's1', status: 'failed', tokens: { input: 1, output: 0, cacheRead: 0, cacheCreate: 0 } });
  const review = await ledger.review({ providers: ['claude'] });
  assert.equal(review.turns, 0);
  const grok = await ledger.review({ providers: ['grok'] });
  assert.equal(grok.turns, 1);
  assert.equal(grok.failed, 1);
  const pending = await ledger.pending();
  assert.equal(pending.records[0].id, id.id);
  assert.equal(pending.records[0].payload.text, undefined);
  await ledger.ack(pending.upto);
  assert.equal((await ledger.pending()).records.length, 0);
});

test('an imported record keeps counts and drops message text', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-ledger-'));
  const ledger = createUsageLedger({ root, deviceId: 'local-device' });
  await ledger.importRemote({ batches: [{ localId: 'other-device', name: '다른 PC', platform: 'darwin', records: [{ id: 't1', kind: 'turn', at: 1_700_000_000_000, payload: { projectId: 'p', chatId: 'c', provider: 'claude', accountKey: 'unknown:claude:abc', auth: 'login', model: 'opus', tokens: { input: 3, output: 1, cacheRead: 0, cacheCreate: 0 }, turnCostUsd: null, status: 'success', text: '비밀 본문', tools: [{ name: 'Bash', count: 2, errors: 1, input: 'rm -rf' }] } }] }] });
  const session = await ledger.session({ projectId: 'p', chatId: 'c', deviceId: 'other-device' });
  const dumped = JSON.stringify(session);
  assert.equal(dumped.includes('비밀'), false);
  assert.equal(dumped.includes('rm -rf'), false);
  assert.equal(session.turns[0].tools[0].name, 'Bash');
  assert.equal(session.turns[0].tools[0].count, 2);
  assert.equal(session.summary.turns, 1);
});

test('quota uses the latest measured window per account, with no extrapolation', () => {
  const now = Date.parse('2026-12-02T00:00Z'), hour = 3_600_000;
  const shot = (at, percent, resetsAt = now + hour, accountKey = 'a') => ({
    at, provider: 'claude', accountKey, windows: [{ key: 'weekly', label: '주간', percent, resetsAt }]
  });
  const quota = (snapshots, scope) => buildReport({ snapshots, timeZone: 'Asia/Seoul', ...scope }, now).suggestions;
  const shots = [shot(now, 19.8), shot(now - 600_000, 80), shot(now - 1000, 9, now + hour, 'b')];
  const [item] = quota(shots);
  assert.equal(item.metric, '80.2% 남음');
  assert.match(item.text, /09:00.*19\.8%.*10:00/);
  assert.deepEqual(quota([shot(now - hour - 1, 20), shot(now + 1, 90)]), []);
  assert.deepEqual(quota([shot(now - 1, 90), shot(now, 10, now)]), []);
  assert.deepEqual(quota([shot(now, null)]), []);
  assert.match(quota([shot(now, 19.8, now + 4 * 24 * hour)])[0].text, /하루 평균 약 20\.1%p/);
  assert.deepEqual(quota(shots, { projectFilter: 'p' }), []);
  assert.deepEqual(quota(shots, { authFilter: 'key' }), []);
});

test('review measures cache mix and immediately reflects concentrated writes within the selected scope', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-ledger-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const ledger = createUsageLedger({ root, deviceId: 'd' });
  const at = 1_700_000_000_000;
  const file = path.join(root, 'one.jsonl');
  const ctx = { file, projectId: 'p', chatId: 'c', meta: { agent: 'claude' } };
  const turn = (seq, input, cacheRead, cacheCreate) => JSON.stringify(result({ seq, at: at + seq, usage: { input, cacheRead, cacheCreate } }));
  await fs.writeFile(file, turn(1, 1000, 99_000, 0) + '\n');
  await ledger.ingestFile(ctx);
  const findings = async filters => (await ledger.review(filters)).report.suggestions;
  assert.equal((await findings({}))[0].metric, '99.0%');
  await fs.appendFile(file, [
    JSON.stringify({ kind: 'title', text: '테스트 세션', at }),
    turn(2, 2, 7000, 9999), turn(3, 30_000, 0, 20_000),
    turn(4, 10_000, 0, 10_000), turn(5, 10_000, 0, 50_000),
    turn(6, 10_000, 0, 30_000), turn(7, 10_000, 0, 40_000)
  ].join('\n') + '\n');
  await ledger.ingestFile(ctx);
  const [cache, writes] = await findings({});
  assert.equal(cache.parts[0].tokens, 106_000);
  assert.equal(cache.metric, '31.5%');
  assert.equal(writes.metric, '4턴');
  assert.deepEqual(writes.examples.map(row => row.written), [50_000, 40_000, 30_000]);
  assert.equal(writes.examples[0].at, at + 5);
  assert.equal(writes.examples[0].title, '테스트 세션');
  assert.deepEqual(await findings({ projectId: 'other' }), []);
  assert.equal((await findings({ from: at + 7 }))[1].metric, '1턴');
  assert.equal((await findings({ to: at + 3 }))[1].metric, '0턴');
  const session = await ledger.session({ projectId: 'p', chatId: 'c' });
  assert.deepEqual(session.report.suggestions, [cache, writes]);
});
