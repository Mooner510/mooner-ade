// The scheduler's MCP tools for a chat's agent (docs/SCHEDULER.md). Each one is one `sched/*` request of the local server, which marks what an agent
// saves as the agent's: an agent may not pick the Bypass mode for an AI chat Command, nor change or delete one that has it.
// Shared by the host (HTTP) and mcp.mjs (stdio).
export const NAME = 'scheduler';
export const VERSION = '0.1.0';
export const CALL_TIMEOUT_MS = 60_000;

const ID = { type: 'string', minLength: 8, maxLength: 64 };
const COMMAND_HELP = `A Command: { id? (to change one), name, kind: "shell" | "service" | "ade" | "chat" | "workflow", scope: { type: "global" } | { type: "project", root: "<absolute folder>" }, description?, notes? (up to 4000 characters, for the AI agents that read or change it later: why it was made, what the user asked for and when, what to keep as it is; write them when you make a Command, read them before you change one, and add a dated line to them when you do), notify?: { success, failure, attention (an AI chat run reported something to look at; on by default) }, once?: { concurrent, cooldownSec } (every kind but service), and by kind:
- shell: { source: "inline", script } or { source: "file", file: "<absolute path>", args? }, plus shell? (a shell id; empty is the terminal's), cwd?, env?, timeoutSec? (0 none, default 600), terminal? (run in a terminal tab)
- service: the same as shell under "service", plus multi? (several instances), restart?: { on, delaySec, max }, on?/off?: { confirm, confirmText, notify, notifyText }
- ade: { project? (the window's project for a global Command; empty is the active one), steps: [{ server: "ade_control" | "agent_bus" | <a plugin's MCP server>, tool, args, waitMs?, onFail?: "stop" | "continue" }] }
- chat: { agent: "claude" | "codex" | "cursor", model?, effort?, mode: "plan" | "ask" (cursor) | "auto", account?, folder (required for a global Command), worktree?, prompt, session?: "new" | "reuse", waitMin?, timeoutMin? }. The Bypass mode is the user's to pick.
- workflow: { nodes: [{ id, type, x, y, label?, ... }], edges: [{ from, handle?, to, max? }], vars?: [{ name, value }], timeoutSec? }. Node types: start (exactly one), failure and finally (entry points, at most one each), command { name (step name, [A-Za-z][A-Za-z0-9_]*), commandId, action?: "on" | "off" (a service), retry?: { count, delaySec } } with handles ok and fail, wait { mode: "delay" (delaySec) | "until" (at "HH:MM") | "condition" (condition, intervalSec, timeoutSec; handles ok and fail) }, branch { branches: [{ id, label, condition }] } with each branch id and else as handles, parallel, join { mode: "all" | "any" }, notify { text, phone? }, set { assign: [{ var, op: "set" | "add", value }] }, end { status: "success" | "failure" }. A condition is { mode: "and" | "or", items: [{ subject, op, ... } | group] }; subjects step.status|step.exit|step.output|step.answer|step.json (path)|var|service.on (commandId)|port.open (port, host)|file.exists (file)|time (HH:MM)|weekday (0-6), ops eq ne contains regex gt gte lt lte in true false. An edge that closes a loop needs max. Values pass on as ADE_STEP_<NAME>_OUTPUT/_EXIT/_STATUS and ADE_VAR_<NAME> env in shell steps and \${steps.<name>.output|exit|status|answer} / \${vars.<name>} in prompts, ade arguments, notify and set values.`;

const SCHEDULE_HELP = `A schedule: { id? (to change one), commandId, name?, enabled? (default true), cron: "<minute hour day month weekday>" or @daily/@hourly/@weekly/@monthly/@yearly (names like MON, JAN allowed; day and weekday both set means either), zone? (IANA, empty is this computer's), start?/end? (ISO date-time or ms), missed?: "skip" | "once" | "all" (times the app was off), action?: "on" | "off" (a service Command only), limits?: { total? (0 none; reached ends the schedule), windows?: [{ count, unit: "minute" | "hour" | "day" | "week" | "month", mode: "calendar" | "sliding", size? (sliding: how many units) }], count?: the results that use up a run (default ["done","failed","timeout"]; also "stopped", "skipped", "interrupted") } }. resetCount: forget how many times it ran. A Bypass chat Command's schedules are the user's.`;

// What sched_run, sched_wait and sched_run_log give of a run's output: a digest by default, so a long log never lands in the agent's context.
const DIGEST_HELP = 'output: by view, "digest" (default: for a run that did not end well, the lines that say what went wrong with a little context; then the last lines), "tail" (the last lines), "grep" (lines matching grep, a case-insensitive regex, with context), "none" (no output); with the line count and how many problem and warning lines there were. Each line has its line number.';
const WAIT = { type: 'integer', minimum: 0, maximum: 600 };
const VIEW_PROPS = {
  view: { type: 'string', enum: ['digest', 'tail', 'grep', 'none'] },
  lines: { type: 'integer', minimum: 1, maximum: 200, description: 'How many last lines (default 30).' },
  grep: { type: 'string', maxLength: 200 },
  context: { type: 'integer', minimum: 0, maximum: 5, description: 'Lines around each problem or match (default 2).' },
  chars: { type: 'integer', minimum: 500, maximum: 12000, description: 'The most text of output (default 6000).' }
};

export const TOOLS = [
  { name: 'sched_list', action: 'sched/list', description: 'The scheduler Commands the user has, with what runs now, how each last run ended, and their schedules with the next time each fires.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'sched_command_upsert', action: 'sched/command/upsert', description: `Make a scheduler Command or change one (give its id). ${COMMAND_HELP}`, inputSchema: { type: 'object', properties: { command: { type: 'object' } }, required: ['command'], additionalProperties: false } },
  { name: 'sched_command_delete', action: 'sched/command/delete', description: 'Delete a scheduler Command (what runs of it is stopped first).', inputSchema: { type: 'object', properties: { id: ID }, required: ['id'], additionalProperties: false } },
  { name: 'sched_run', action: 'sched/run', description: `Run a Command now (a service: turn on one more instance). Without wait it answers once the run started (its end comes in sched_runs). With wait (seconds) it answers when the run ends, with how it ended and ${DIGEST_HELP} If the wait is over first, ended is false: call sched_wait. Keep wait under your MCP client's tool-call timeout. The Command's rules hold: no second run while one runs unless it allows it, none during its cooldown.`, inputSchema: { type: 'object', properties: { id: ID, note: { type: 'string', maxLength: 120 }, wait: WAIT, ...VIEW_PROPS }, required: ['id'], additionalProperties: false } },
  { name: 'sched_wait', action: 'sched/wait', description: `Wait up to wait seconds for a run (runId from sched_run or sched_runs) to end. Ended: how, and ${DIGEST_HELP} Still running: ended is false with its last line, so call again.`, inputSchema: { type: 'object', properties: { id: ID, runId: ID, wait: WAIT, ...VIEW_PROPS }, required: ['id', 'runId', 'wait'], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'sched_stop', action: 'sched/stop', description: 'Stop a Command\'s running runs (a service: turn it off). runId: only that one (an instance from sched_instances).', inputSchema: { type: 'object', properties: { id: ID, runId: ID }, required: ['id'], additionalProperties: false } },
  { name: 'sched_instances', action: 'sched/instances', description: 'What of a Command runs now: each run or service instance with its start, pid and last output line.', inputSchema: { type: 'object', properties: { id: ID }, required: ['id'], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'sched_runs', action: 'sched/runs', description: 'A Command\'s recent runs, newest first: status (running, done, failed, timeout, stopped, skipped, interrupted), trigger, times, exit code, error; an AI chat run also has result { outcome: done | failed | attention, title, actions } from its answer\'s ade-result block.', inputSchema: { type: 'object', properties: { id: ID, limit: { type: 'integer', minimum: 1, maximum: 200 } }, required: ['id'], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'sched_schedule_upsert', action: 'sched/schedule/upsert', description: `Make a schedule (when a Command runs by itself) or change one (give its id). ${SCHEDULE_HELP}`, inputSchema: { type: 'object', properties: { schedule: { type: 'object' }, resetCount: { type: 'boolean' } }, required: ['schedule'], additionalProperties: false } },
  { name: 'sched_schedule_delete', action: 'sched/schedule/delete', description: 'Delete a schedule.', inputSchema: { type: 'object', properties: { id: ID }, required: ['id'], additionalProperties: false } },
  { name: 'sched_cron_preview', action: 'sched/cron/preview', description: 'Check a cron expression: its next times (ms since the epoch) and what it means in Korean, or why it cannot be read.', inputSchema: { type: 'object', properties: { cron: { type: 'string', maxLength: 200 }, zone: { type: 'string', maxLength: 80 }, count: { type: 'integer', minimum: 1, maximum: 20 } }, required: ['cron'], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'sched_run_log', action: 'sched/run-log', defaults: { view: 'digest' }, description: `One run and what it printed. ${DIGEST_HELP} view "full" gives the whole output (up to 1 MB: the start and the end); read it only when the digest is not enough.`, inputSchema: { type: 'object', properties: { id: ID, runId: ID, view: { ...VIEW_PROPS.view, enum: ['digest', 'tail', 'grep', 'full'] }, lines: VIEW_PROPS.lines, grep: VIEW_PROPS.grep, context: VIEW_PROPS.context, chars: VIEW_PROPS.chars }, required: ['id', 'runId'], additionalProperties: false }, annotations: { readOnlyHint: true } }
];
// Read by every agent in every chat, so short. When an agent may save a Command by itself: only where it clearly pays off (docs/SCHEDULER.md).
export const INSTRUCTIONS = [
  'Tools for the ADE scheduler: Commands the user runs from buttons or on a schedule (scripts, services, ADE tool steps, AI chat prompts). Make, change, delete or schedule one only when the user asks, with one exception.',
  'Before running a project\'s build, typecheck, test or lint by shell more than once, look in sched_list once: if a Command already does it, run that with sched_run and wait, and read the digest instead of the whole output.',
  'The exception, only when it clearly pays off: if none does and you are about to run the same build, typecheck, test or check command by shell a third time in this chat (a fix-and-retry loop), or the user keeps running a command or dev server (a service) by hand, save it first (scope: this project, a short Korean name), tell the user in one line, and use it from then on.',
  'Never save on your own: a one-off command, a quick one with little output, anything with a secret, or anything that changes what is outside the project (deploy, push, delete, install). Never add a schedule unasked.'
].join('\n');

// What an agent reads as the tool's result: the server's value as JSON text.
export const toolResult = value => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value ?? null) }] });
// The local server request for one call; a call with unknown arguments is refused here rather than half sent.
export function requestOf(name, args) {
  const tool = TOOLS.find(item => item.name === name);
  if (!tool) throw Object.assign(new Error(`Unknown tool: ${name}`), { code: 'INVALID_INPUT' });
  const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const allowed = Object.keys(tool.inputSchema.properties);
  return { action: tool.action, input: { ...tool.defaults, ...Object.fromEntries(Object.entries(input).filter(([key]) => allowed.includes(key))) } };
}
// How long one call may take: a call that waits for a run gets its wait on top.
export const timeoutOf = input => CALL_TIMEOUT_MS + Math.min(Math.max(Number(input?.wait) || 0, 0), 600) * 1000;
export const definitions = () => TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, ...(annotations && { annotations }) }));
