import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, definitions, requestOf } from '../apps/desktop/builtin-plugins/scheduler/tools.mjs';

// The scheduler's MCP tools for an agent (docs/SCHEDULER.md "AI 에이전트 도구"): each is one `sched/*` request.
test('every tool maps to its own request and has a schema', () => {
  assert.equal(new Set(TOOLS.map(tool => tool.name)).size, TOOLS.length);
  assert.equal(new Set(TOOLS.map(tool => tool.action)).size, TOOLS.length);
  for (const tool of definitions()) assert.equal(tool.inputSchema.type, 'object', tool.name);
});

test('an agent can place, move, order and remove quick-run buttons', () => {
  const placement = { kind: 'command', ref: 'abcdefgh-1', where: 'top' };
  assert.deepEqual(requestOf('sched_placement_upsert', { placement, extra: 1 }), { action: 'sched/placement/upsert', input: { placement } });
  assert.deepEqual(requestOf('sched_placement_delete', { id: 'abcdefgh-2' }), { action: 'sched/placement/delete', input: { id: 'abcdefgh-2' } });
  assert.deepEqual(requestOf('sched_placement_reorder', { where: 'top', ids: ['abcdefgh-2'] }), { action: 'sched/placement/reorder', input: { where: 'top', ids: ['abcdefgh-2'] } });
  const reorder = TOOLS.find(tool => tool.name === 'sched_placement_reorder');
  assert.deepEqual(reorder.inputSchema.properties.where.enum, ['top', 'status', 'sidebar', 'composer', 'pane', 'board', 'widget']);
  assert.throws(() => requestOf('sched_nothing', {}), /Unknown tool/);
});
