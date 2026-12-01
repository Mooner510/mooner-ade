import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { recentJobNotices } from '../apps/local-server/src/job-notice.js';

test('the notice that woke an idle child is read from the session transcript, once', async () => {
  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-job-notice-')), cwd = '/work/app.one', sessionId = '32d1557e-decb-4633-b589-51b1f2c337b3';
  try {
    const folder = path.join(configDir, 'projects', '-work-app-one');
    await fs.mkdir(folder, { recursive: true });
    const row = (uuid, at, body) => JSON.stringify({ type: 'user', uuid, timestamp: new Date(at).toISOString(), origin: { kind: 'task-notification' }, message: { content: body } });
    const monitor = line => `<task-notification>\n<task-id>b1</task-id>\n<summary>Monitor event: "watch"</summary>\n<event>${line}</event>\n</task-notification>`;
    const ended = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>done</summary>\n</task-notification>';
    const now = Date.now();
    await fs.writeFile(path.join(folder, `${sessionId}.jsonl`), [
      '{"torn',
      row('fa000000-0000-4000-8000-000000000001', now - 3_600_000, monitor('old')),
      row('fa000000-0000-4000-8000-000000000002', now - 1000, monitor('tick1')),
      row('fa000000-0000-4000-8000-000000000003', now - 500, ended), // the task's own end event reports it
    ].join('\n'));
    const seen = new Set(), ask = () => recentJobNotices({ configDir, cwd, sessionId, since: now - 15_000, seen });
    const found = await ask();
    assert.deepEqual(found.map(notice => [notice.description, notice.text]), [['watch', 'tick1']]);
    seen.add(found[0].uuid);
    assert.deepEqual(await ask(), []);
    assert.deepEqual(await recentJobNotices({ configDir, cwd, sessionId: 'a'.repeat(8) + '-0000-4000-8000-000000000000', since: 0, seen }), []);
  } finally { await fs.rm(configDir, { recursive: true, force: true }); }
});
