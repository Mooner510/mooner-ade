import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentsOf, emptyView, reduce } from '../apps/web/src/chat-model.ts';
import { normalizeClaude } from '../apps/local-server/src/chat-claude.js';
import { activeTaskEvents } from '../apps/local-server/src/chat-replay.js';

test('a command the CLI moved to the background while it ran is a running job, and its end closes it', () => {
  const frame = { type: 'system', subtype: 'task_updated', task_id: 'b1', run_id: 'r1', patch: { is_backgrounded: true } };
  const [moved] = normalizeClaude(frame);
  assert.deepEqual(moved, { kind: 'task', phase: 'background', taskId: 'b1', runId: 'r1', background: true });
  assert.equal(normalizeClaude({ ...frame, patch: { status: 'completed' } })[0].kind, 'raw');
  const events = [
    { kind: 'message', id: 'm', blocks: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'node --test' } }] },
    { kind: 'task', phase: 'start', toolUseId: 't', taskId: 'b1', description: '전체 테스트', background: false },
    { ...moved, toolUseId: 't' },
    { kind: 'tool_result', toolUseId: 't', content: 'moved to the background' }
  ].map((event, seq) => ({ ...event, seq: seq + 1 }));
  const view = events.reduce(reduce, emptyView());
  const [job] = agentsOf(view.items, view.results, view.tasks, false, ['t']);
  assert.equal(job.status, 'running');
  assert.equal(job.description, '전체 테스트');
  const done = reduce(view, { kind: 'task', phase: 'end', toolUseId: 't', status: 'completed', seq: 9 });
  assert.equal(agentsOf(done.items, done.results, done.tasks, false, [])[0].status, 'done');
  // A page that starts after the call still learns the command moved.
  assert.deepEqual(activeTaskEvents(events, 4, ['t']).map(event => event.phase ?? event.kind), ['message', 'start', 'background']);
});
