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
  const placement = { ref: 'abcdefgh-1', where: 'top' };
  assert.deepEqual(requestOf('sched_placement_upsert', { placement, extra: 1 }), { action: 'sched/placement/upsert', input: { placement } });
  assert.deepEqual(requestOf('sched_placement_delete', { id: 'abcdefgh-2' }), { action: 'sched/placement/delete', input: { id: 'abcdefgh-2' } });
  assert.deepEqual(requestOf('sched_placement_reorder', { where: 'top', ids: ['abcdefgh-2'] }), { action: 'sched/placement/reorder', input: { where: 'top', ids: ['abcdefgh-2'] } });
  const reorder = TOOLS.find(tool => tool.name === 'sched_placement_reorder');
  assert.deepEqual(reorder.inputSchema.properties.where.enum, ['top', 'status', 'sidebar', 'composer', 'pane', 'board', 'widget']);
  assert.throws(() => requestOf('sched_nothing', {}), /Unknown tool/);
});

test('workflows, issue DBs, issues and drafts each have their tools; what only a person does has none', () => {
  const names = new Set(TOOLS.map(tool => tool.name));
  for (const name of ['sched_workflow_upsert', 'sched_workflow_patch', 'sched_run', 'sched_run_log', 'sched_db_create', 'sched_db_view_upsert', 'sched_issue_find', 'sched_issue_save', 'sched_issue_ack', 'sched_issue_draft', 'sched_draft_exec']) assert.ok(names.has(name), name);
  const actions = new Set(TOOLS.map(tool => tool.action));
  for (const action of ['sched/ask/answer', 'sched/issue/answer', 'sched/issue/allow-ai', 'sched/issue/move', 'sched/draft/edit', 'sched/draft/revert', 'sched/draft/sent', 'sched/run/seen']) assert.ok(!actions.has(action), action);
  for (const gone of ['sched_command_upsert', 'sched_jobs', 'sched_inbox', 'sched_inline_upsert']) assert.ok(!names.has(gone), gone);
  assert.deepEqual(requestOf('sched_run_log', { id: 'abcdefgh-1', runId: 'abcdefgh-2' }).input.view, 'digest', 'a log is a digest unless asked');
  assert.deepEqual(requestOf('sched_issue_draft', { db: 'abcdefgh-1', issue: 'abcdefgh-2', channel: 'teams', body: 'x' }).action, 'sched/draft/save');
  assert.match(TOOLS.find(tool => tool.name === 'sched_workflow_upsert').description, /issue\.draft/);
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

test('the tools a scheduler run\'s AI session loads with its session are real scheduler tools', async () => {
  const { SESSION_PRELOAD } = await import('../apps/local-server/src/scheduler/executor.js');
  const names = new Set(TOOLS.map(tool => tool.name));
  assert.deepEqual(Object.keys(SESSION_PRELOAD), ['scheduler']);
  for (const name of SESSION_PRELOAD.scheduler) assert.ok(names.has(name), name);
  assert.match(TOOLS.find(tool => tool.name === 'sched_list').description, /sched_workflow_get/);
});
