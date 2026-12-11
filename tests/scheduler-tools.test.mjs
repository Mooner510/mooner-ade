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

test('an agent can make, read, change and delete an inline plugin', () => {
  const plugin = { name: '배포 단추', html: '<b>hi</b>' };
  assert.deepEqual(requestOf('sched_inline_upsert', { plugin, extra: 1 }), { action: 'sched/inline/upsert', input: { plugin } });
  assert.deepEqual(requestOf('sched_inline_get', { id: 'abcdefgh-1' }), { action: 'sched/inline/get', input: { id: 'abcdefgh-1' } });
  assert.deepEqual(requestOf('sched_inline_delete', { id: 'abcdefgh-1' }), { action: 'sched/inline/delete', input: { id: 'abcdefgh-1' } });
  assert.equal(requestOf('sched_inline_list', {}).action, 'sched/inline/list');
  assert.equal(requestOf('sched_inline_starter', {}).action, 'sched/inline/starter');
  assert.match(TOOLS.find(tool => tool.name === 'sched_inline_upsert').description, /window\.ade/);
});

// Every tool reaches the server with all of its fields: the built-in scheduler plugin's allow-list (chat-worktree-routes.js BUILTIN.scheduler) must
// name each tool's action and its input fields, or the call fails as "not supported" (sched_command_patch and sched_inbox once did, always).
test('every scheduler tool is allowed through with all its fields', async () => {
  const { builtinWorkspaceRequest } = await import('../apps/local-server/src/chat-worktree-routes.js');
  for (const tool of TOOLS) {
    const args = Object.fromEntries(Object.keys(tool.inputSchema.properties).map(key => [key, `v-${key}`]));
    const { action, input } = requestOf(tool.name, args);
    assert.deepEqual(builtinWorkspaceRequest('scheduler', action, input), input, tool.name);
  }
});
