// The cost window of the orchestration screen: what the orchestrator and its runners spent in the last hour, and a usual hour (orch/spend).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hourlySpend, SPEND_WEEK } from '../apps/local-server/src/orchestration/spend.js';
import { createUsageLedger } from '../apps/local-server/src/usage-ledger.js';

const HOUR = 3_600_000, now = 1_800_000_000_000 - 1_800_000; // half past some hour

test('the last hour sums the last 60 minutes; a usual hour is the median of the clock hours of the week that spent anything', () => {
  const at = hoursAgo => now - hoursAgo * HOUR;
  const rows = [
    { at: at(0.2), costUsd: 0.5 }, { at: at(0.9), costUsd: 0.25 }, // the last hour (one of them in the hour before this one)
    { at: at(3), costUsd: 1 }, { at: at(3.1), costUsd: 1 }, // one clock hour: $2
    { at: at(30), costUsd: 4 }, // $4
    { at: at(50), costUsd: 0 }, // nothing spent: not a working hour
    { at: now - SPEND_WEEK - HOUR, costUsd: 100 }, // older than the week
    { at: now + HOUR, costUsd: 9 } // not yet
  ];
  const spend = hourlySpend(rows, now);
  assert.equal(spend.lastHour, 0.75);
  // The hour now is left out: $0.25 (the hour before), $2, $4: the median is $2.
  assert.deepEqual({ usual: spend.usual, hours: spend.hours }, { usual: 2, hours: 3 });
  // An even count: the mean of the middle two.
  assert.equal(hourlySpend([...rows, { at: at(80), costUsd: 3 }], now).usual, 2.5);
  // Nothing in the week: no usual hour.
  assert.deepEqual(hourlySpend([{ at: now - 60_000, costUsd: 1 }], now), { lastHour: 1, usual: null, hours: 0 });
  assert.deepEqual(hourlySpend([], now), { lastHour: 0, usual: null, hours: 0 });
});

test('the ledger gives the turns of the chats asked for, since a time, with a known cost', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-spend-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const ledger = createUsageLedger({ root: path.join(root, 'ledger'), deviceId: 'd' });
  const line = (seq, at, turnCostUsd) => JSON.stringify({ kind: 'result', status: 'success', at, seq, sessionId: 's', usage: { input: 1, output: 0, cacheRead: 0, cacheCreate: 0 }, ...(turnCostUsd !== undefined && { turnCostUsd }) });
  const write = async (name, lines) => { const file = path.join(root, `${name}.jsonl`); await fs.writeFile(file, `${lines.join('\n')}\n`); return file; };
  const meta = { agent: 'claude', cwd: '/work', auth: 'login' };
  await ledger.ingestFile({ file: await write('orch', [line(1, now - 10 * HOUR, 0.5), line(2, now - 60_000, 0.25), line(3, now - 30_000)]), projectId: 'home', chatId: 'orch', meta });
  await ledger.ingestFile({ file: await write('runner', [line(1, now - 2 * HOUR, 1)]), projectId: 'app', chatId: 'runner', meta });
  await ledger.ingestFile({ file: await write('other', [line(1, now - 60_000, 7)]), projectId: 'app', chatId: 'other', meta });
  const rows = await ledger.spend({ chats: [{ projectId: 'home', chatId: 'orch' }, { projectId: 'app', chatId: 'runner' }], from: now - 5 * HOUR });
  assert.deepEqual(rows.sort((a, b) => a.at - b.at), [{ at: now - 2 * HOUR, costUsd: 1 }, { at: now - 60_000, costUsd: 0.25 }]);
  assert.deepEqual(await ledger.spend({}), []);
});
