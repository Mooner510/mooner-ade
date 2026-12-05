// The scheduler's MCP tools for a chat's agent (docs/SCHEDULER.md). Each one is one `sched/*` request of the local server, which marks what an agent
// saves as the agent's: an agent may not pick the Bypass mode for an AI chat Command, nor change or delete one that has it.
// Shared by the host (HTTP) and mcp.mjs (stdio).
export const NAME = 'scheduler';
export const VERSION = '0.1.0';
export const CALL_TIMEOUT_MS = 60_000;

const ID = { type: 'string', minLength: 8, maxLength: 64 };
const COMMAND_HELP = `A Command: { id? (to change one), name, kind: "shell" | "service" | "ade" | "chat", scope: { type: "global" } | { type: "project", root: "<absolute folder>" }, description?, notify?: { success, failure }, once?: { concurrent, cooldownSec } (every kind but service), and by kind:
- shell: { source: "inline", script } or { source: "file", file: "<absolute path>", args? }, plus shell? (a shell id; empty is the terminal's), cwd?, env?, timeoutSec? (0 none, default 600), terminal? (run in a terminal tab)
- service: the same as shell under "service", plus multi? (several instances), restart?: { on, delaySec, max }, on?/off?: { confirm, confirmText, notify, notifyText }
- ade: { project? (the window's project for a global Command; empty is the active one), steps: [{ server: "ade_control" | "agent_bus" | <a plugin's MCP server>, tool, args, waitMs?, onFail?: "stop" | "continue" }] }
- chat: { agent: "claude" | "codex" | "cursor", model?, effort?, mode: "plan" | "ask" (cursor) | "auto", account?, folder (required for a global Command), worktree?, prompt, session?: "new" | "reuse", waitMin?, timeoutMin? }. The Bypass mode is the user's to pick.`;

const SCHEDULE_HELP = `A schedule: { id? (to change one), commandId, name?, enabled? (default true), cron: "<minute hour day month weekday>" or @daily/@hourly/@weekly/@monthly/@yearly (names like MON, JAN allowed; day and weekday both set means either), zone? (IANA, empty is this computer's), start?/end? (ISO date-time or ms), missed?: "skip" | "once" | "all" (times the app was off), action?: "on" | "off" (a service Command only), limits?: { total? (0 none; reached ends the schedule), windows?: [{ count, unit: "minute" | "hour" | "day" | "week" | "month", mode: "calendar" | "sliding", size? (sliding: how many units) }], count?: the results that use up a run (default ["done","failed","timeout"]; also "stopped", "skipped", "interrupted") } }. resetCount: forget how many times it ran. A Bypass chat Command's schedules are the user's.`;

export const TOOLS = [
  { name: 'sched_list', action: 'sched/list', description: 'The scheduler Commands the user has, with what runs now, how each last run ended, and their schedules with the next time each fires.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'sched_command_upsert', action: 'sched/command/upsert', description: `Make a scheduler Command or change one (give its id). ${COMMAND_HELP}`, inputSchema: { type: 'object', properties: { command: { type: 'object' } }, required: ['command'], additionalProperties: false } },
  { name: 'sched_command_delete', action: 'sched/command/delete', description: 'Delete a scheduler Command (what runs of it is stopped first).', inputSchema: { type: 'object', properties: { id: ID }, required: ['id'], additionalProperties: false } },
  { name: 'sched_run', action: 'sched/run', description: 'Run a Command now (a service: turn on one more instance). It answers once the run started; its end comes in sched_runs. The Command\'s rules hold: no second run while one runs unless it allows it, none during its cooldown.', inputSchema: { type: 'object', properties: { id: ID, note: { type: 'string', maxLength: 120 } }, required: ['id'], additionalProperties: false } },
  { name: 'sched_stop', action: 'sched/stop', description: 'Stop a Command\'s running runs (a service: turn it off). runId: only that one (an instance from sched_instances).', inputSchema: { type: 'object', properties: { id: ID, runId: ID }, required: ['id'], additionalProperties: false } },
  { name: 'sched_instances', action: 'sched/instances', description: 'What of a Command runs now: each run or service instance with its start, pid and last output line.', inputSchema: { type: 'object', properties: { id: ID }, required: ['id'], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'sched_runs', action: 'sched/runs', description: 'A Command\'s recent runs, newest first: status (running, done, failed, timeout, stopped, skipped, interrupted), trigger, times, exit code, error.', inputSchema: { type: 'object', properties: { id: ID, limit: { type: 'integer', minimum: 1, maximum: 200 } }, required: ['id'], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'sched_schedule_upsert', action: 'sched/schedule/upsert', description: `Make a schedule (when a Command runs by itself) or change one (give its id). ${SCHEDULE_HELP}`, inputSchema: { type: 'object', properties: { schedule: { type: 'object' }, resetCount: { type: 'boolean' } }, required: ['schedule'], additionalProperties: false } },
  { name: 'sched_schedule_delete', action: 'sched/schedule/delete', description: 'Delete a schedule.', inputSchema: { type: 'object', properties: { id: ID }, required: ['id'], additionalProperties: false } },
  { name: 'sched_cron_preview', action: 'sched/cron/preview', description: 'Check a cron expression: its next times (ms since the epoch) and what it means in Korean, or why it cannot be read.', inputSchema: { type: 'object', properties: { cron: { type: 'string', maxLength: 200 }, zone: { type: 'string', maxLength: 80 }, count: { type: 'integer', minimum: 1, maximum: 20 } }, required: ['cron'], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'sched_run_log', action: 'sched/run-log', description: 'One run and what it printed (up to 1 MB: the start and the end).', inputSchema: { type: 'object', properties: { id: ID, runId: ID }, required: ['id', 'runId'], additionalProperties: false }, annotations: { readOnlyHint: true } }
];
export const INSTRUCTIONS = 'Tools for the ADE scheduler: Commands the user runs from buttons or on a schedule (scripts, services, ADE tool steps, AI chat prompts). Make or change one only when the user asks for it, and tell them what you saved.';

// What an agent reads as the tool's result: the server's value as JSON text.
export const toolResult = value => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value ?? null) }] });
// The local server request for one call; a call with unknown arguments is refused here rather than half sent.
export function requestOf(name, args) {
  const tool = TOOLS.find(item => item.name === name);
  if (!tool) throw Object.assign(new Error(`Unknown tool: ${name}`), { code: 'INVALID_INPUT' });
  const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const allowed = Object.keys(tool.inputSchema.properties);
  return { action: tool.action, input: Object.fromEntries(Object.entries(input).filter(([key]) => allowed.includes(key))) };
}
export const definitions = () => TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, ...(annotations && { annotations }) }));
