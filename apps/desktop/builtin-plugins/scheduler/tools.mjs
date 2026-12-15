// The scheduler's MCP tools for a chat's agent (docs/SCHEDULER.md). Each one is one `sched/*` request of the local server, which marks what an agent
// saves as the agent's: an agent may not pick the Bypass mode for an AI node, nor change or delete a workflow that has one. What only a person does
// (answer a question, give an AI leave to write to Jira, edit or send a draft) has no tool here.
// Shared by the host (HTTP) and mcp.mjs (stdio).
export const NAME = 'scheduler';
export const VERSION = '0.2.0';
export const CALL_TIMEOUT_MS = 60_000;

const ID = { type: 'string', minLength: 8, maxLength: 64 };
const OBJECT = { type: 'object' };
const TEMPLATE_HELP = 'Text fields of nodes may use ${nodes.<name>.output|answer|exit|status} (a named node\'s result), ${vars.<name>}, ${state.<name>} (kept between runs), ${issue.<field>} (the run\'s issue: id, key, title, body, status, statusName, priority, due, next, url, fields.<id>, db), ${loop.item|index|count}, ${failure.node|type|error|output|at} (on the failure path), ${trigger}, ${trigger.note}, ${now}, with filters after a bar: trim, firstline, lastline, count, line:N, head:N, tail:N, after:text, json:path, except:text, default:text, join:sep, replace:a:b, upper, lower, urlencode, quote, add:N, date:format. A shell gets the same as environment variables (ADE_NODE_<NAME>_OUTPUT, ADE_VAR_<NAME>, ADE_ISSUE_TITLE, ADE_FAILURE_ERROR ...), and its script is run as written.';
const CONDITION_HELP = 'A condition: { mode: "and" | "or", items: [{ subject, op, value?, node?, var?, text?, path?, port?, host?, file? } | a nested condition] }; subject: node.status | node.exit | node.output | node.answer | node.json (path) | var | text (a template, e.g. ${issue.status}) | proc.on (a kept shell node) | port.open | file.exists | time (HH:MM) | weekday; op: eq ne contains regex gt gte lt lte in, or true/false for proc.on, port.open, file.exists.';
const AI_SPEC = 'agent: "claude" | "codex" | "cursor", model?, effort? ("low" ... "max", not cursor), mode: "plan" | "ask" (cursor only) | "auto" (never "bypass": only the user saves that), account?, folder (required in a global workflow), worktree?';
const WORKFLOW_HELP = `A workflow is the only thing the scheduler saves and runs (a button, a schedule, an issue event or sched_run start it). { id? (to change one), name, scope: { type: "global" } | { type: "project", root: "<absolute folder>" }, description?, notes? (up to 4000 characters for the AI agents that change it later: why it was made, what the user asked and when; read them before you change it and add a dated line), settings?: { concurrent (more than one run at a time), cooldownSec, timeoutSec (0 none), notifyFailure (default true) }, triggers?: { issue: [{ db, on: "created" | "status" | "answered", status? (with on "status": only a move to it) }] } (an issue event starts it with that issue; its own changes never start it again; one run per issue), vars?: [{ name, value }], nodes: [{ id, type, x, y, label?, memo?, ... }], edges: [{ id?, from, handle?, to, max? }] }.
Nodes. Every working node (ai, shell, ade, session, issue.*) and ask may have name ([A-Za-z][A-Za-z0-9_]*, to read its result later) and working nodes retry?: { count, delaySec }. An error anywhere (after its retries) stops every path and the run goes on from the failure node, or fails when there is none.
- start: exactly one; every run begins here. failure: at most one; where an error goes.
- ai: an instruction to an AI. target "session" with tag (a session node of this workflow opened it; sends wait their turn) or target "new" with ${AI_SPEC} (a chat of its own, closed after). prompt, timeoutMin? (default 30, 0 none), waitMin? (how long an approval may wait), noSubagents?. The AI ends its answer with an ade-result block; outcome "failed" is an error. Its answer is \${nodes.<name>.answer}.
- session: opens an AI chat for ai nodes: tag (unique), ${AI_SPEC}, keep? (the next run talks to the same chat again; sched_session_reset starts it over).
- shell: shell? ("" the terminal's, bash, zsh, sh, pwsh, powershell, cmd), script (any lines, run as written), cwd?, env?, timeoutSec? (default 600, 0 none), terminal? (in a terminal tab), keep? (start it and go on: a dev server; listed in sched_procs). Exit code other than 0 is an error.
- ade: one MCP tool call of the window: server, tool, args (sched_tools lists them), project? (a global workflow's window).
- branch: branches: [{ id, label, condition }]; handles are their ids and "else". ${CONDITION_HELP}
- loop: mode "each" (list: a JSON array, e.g. \${nodes.found.output}), "count" (count), "while" (condition); max (default 100, up to 1000). Handles "body" (one turn) and "done"; connect the body's end back to the loop node. \${loop.item}, \${loop.index}.
- wait: mode "delay" (delaySec), "until" (at "HH:MM"), "condition" (condition, intervalSec, timeoutSec; handles "out" and "timeout").
- ask: stops the run until the user answers on the scheduler's home: text, options: [{ id, label }], input? (they may write instead), timeoutSec? (0 waits). Handles: each option's id, "text", "timeout". The answer is \${nodes.<name>.answer}.
- notify: title?, text, phone?. set: assign: [{ var ("x" or "state.x"), op: "set" | "add" | "append" | "remove", value }]. join: mode "all" | "any". finish: status "success" | "failure", message? (a failure finish is meant: it does not go to the failure node).
- issue.find: db, query: { status?: [ids], mine?, open?, text?, key? }, sort?: { field, dir }, limit?; its output is a JSON list of issues for a loop.
- issue.save: db, match: "issue" (the run's issue) | "key" (the issue with this outside key, made when none has it) | "new", key?, set: { title?, body?, status? (id or name), priority? (none low normal high urgent), due? (YYYY-MM-DD), next?, sources? (JSON: [{ type: mail|teams|jira|confluence|calendar|link, label, url? }]), fields?: { id: value } }.
- issue.remove / issue.note (text) / issue.ask (text, options: [labels], input?): db, issue? (default \${issue.id}).
- issue.draft: db, issue?, channel: "mail" | "teams" | "jira-comment" | "jira-issue" | "other", title?, to?, subject?, body, target? (JSON: mail { "replyTo": "<message id>" } or { "messageId" }; teams { "args": { "chat_id" } }; jira-comment { "args": { "issue_key" } }; jira-issue { "args": { "project_key", "issue_type" } }).
${TEMPLATE_HELP}`;
const SCHEDULE_HELP = 'A schedule: { id? (to change one), workflowId, name?, enabled? (default true), cron: "<minute hour day month weekday>" or @daily/@hourly/@weekly/@monthly/@yearly, zone? (IANA, empty is this computer\'s), start?/end? (ISO date-time or ms), missed?: "skip" | "once" | "all" (times the app was off), limits?: { total? (stop after this many runs), windows?: [{ count, unit, mode: "calendar" | "sliding", size? }] } }.';
const DB_HELP = 'An issue DB: { name, template?: "mine" (the user\'s own work in eight steps: 아직 모름, 곧 하게 됨, 해야 하는 일, 진행 중, 확인 중, 조치 필요, 확인 필요, 완료) | "blank", icon?, description?, statuses?: [{ id, name, color (gray blue teal green amber orange red violet pink), mine? (the user\'s turn), done? }], fields?: [{ id, name, type: text|number|date|select|multi|link, options? }], views?: [view], workflows?: [{ id, label }] (buttons on each issue that run that workflow with it), askStatus? (where an issue with an open question shows), sentStatus? (where it goes once a draft is sent) }.';
const VIEW_HELP = 'A view: { id? (to change one), name, kind: "list" | "board", filter?: { status?: [ids], mine?, open?, priority?: [ids], due?: overdue|today|week|none, source?: [types], failed?, asked?, moved?, fields?: { id: value } }, search?, sort?: { field (updatedAt createdAt due priority title status key or a field id), dir }, group? (status, priority or a field id) }.';
const ISSUE_HELP = 'An issue: { id? (to change one), key? (an outside key such as a Jira key or a mail id: the same key is the same issue), title, body? (Markdown), status? (id or name), priority? (none low normal high urgent), due? (YYYY-MM-DD or YYYY-MM-DDTHH:mm), next? (the next step, one line), sources?: [{ type: mail|teams|jira|confluence|calendar|link, label, url? }], fields?: { id or name: value } }. A status the user moved by hand cannot be changed until you acknowledge it (sched_issue_ack).';
const DIGEST_HELP = 'output: by view, "digest" (default: for a run that did not end well, the lines that say what went wrong with a little context; then the last lines), "tail" (the last lines), "grep" (lines matching grep, a case-insensitive regex, with context), "none" (no output); with the line count and how many problem and warning lines there were. Each line has its line number.';
const WAIT = { type: 'integer', minimum: 0, maximum: 600 };
const VIEW_PROPS = {
  view: { type: 'string', enum: ['digest', 'tail', 'grep', 'none'] },
  lines: { type: 'integer', minimum: 1, maximum: 200, description: 'How many last lines (default 30).' },
  grep: { type: 'string', maxLength: 200 },
  context: { type: 'integer', minimum: 0, maximum: 5, description: 'Lines around each problem or match (default 2).' },
  chars: { type: 'integer', minimum: 500, maximum: 12000, description: 'The most text of output (default 6000).' }
};
const PLACE_WHERE = ['top', 'status', 'sidebar', 'composer', 'pane', 'board', 'widget'];
const PLACEMENT_HELP = `A quick-run button for a workflow: { id? (to move or resize one), ref (the workflow's id), where: ${PLACE_WHERE.map(name => `"${name}"`).join(' | ')}, order?, w?, h? (board tiles and widgets), x?, y?, corner?: "tl" | "tr" | "bl" | "br", folded? (widgets) }. Only when the user asks for a button.`;
const READ = { readOnlyHint: true };
const tool = (name, action, description, properties, required = [], extra = {}) => ({ name, action, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, ...extra });
const DRAFT_REF = { db: ID, issue: ID, id: ID };

export const TOOLS = [
  tool('sched_home', 'sched/home', 'What waits for the user: workflow runs stopped at an ask node, open questions on issues, the issues on the user\'s turn in every DB (with failed-run marks), and failed runs of the last day nobody looked at.', {}, [], { annotations: READ }),
  tool('sched_list', 'sched/list', 'The workflows (with what runs now and how each last ended), their schedules with the next time each fires, the quick-run buttons, the issue DBs and the processes shell nodes left running.', {}, [], { annotations: READ }),
  tool('sched_workflow_get', 'sched/workflow/get', 'One workflow in full (its nodes and edges).', { id: ID }, ['id'], { annotations: READ }),
  tool('sched_workflow_upsert', 'sched/workflow/upsert', `Make or replace a workflow, only when the user asks. ${WORKFLOW_HELP}`, { workflow: OBJECT }, ['workflow']),
  tool('sched_workflow_patch', 'sched/workflow/patch', 'Change part of a workflow without sending all of it. set: the fields to change; nodes and edges by id (a node { id, ...fields } changes or adds one, { id, remove: true } takes it away); null takes a field away. The whole is checked again.', { id: ID, set: OBJECT }, ['id', 'set']),
  tool('sched_workflow_delete', 'sched/workflow/delete', 'Delete a workflow (its schedules, buttons, runs and kept values go with it), only when the user asks.', { id: ID }, ['id']),
  tool('sched_run', 'sched/run', `Run a workflow now. issue?: { db, id } runs it about that issue (\${issue.*}). Without wait it answers once the run started. With wait (seconds) it answers when the run ends, with how it ended and ${DIGEST_HELP} If the wait is over first, ended is false: call sched_wait. Its rules hold: no second run while one runs unless it allows it, none during its cooldown, one run per issue.`, { id: ID, note: { type: 'string', maxLength: 120 }, issue: OBJECT, wait: WAIT, ...VIEW_PROPS }, ['id']),
  tool('sched_wait', 'sched/wait', `Wait up to wait seconds for a run to end. Ended: how, and ${DIGEST_HELP} Still running: ended is false and its last line.`, { id: ID, runId: ID, wait: WAIT, ...VIEW_PROPS }, ['id', 'runId']),
  tool('sched_stop', 'sched/stop', 'Stop a workflow\'s runs, or one of them (runId).', { id: ID, runId: ID }, ['id']),
  tool('sched_runs', 'sched/runs', 'A workflow\'s recent runs, newest first: status, trigger, each node\'s status, error, the failure it went to the failure node with, the issue it was about.', { id: ID, limit: { type: 'integer', minimum: 1, maximum: 200 } }, ['id'], { annotations: READ }),
  { ...tool('sched_run_log', 'sched/run-log', `One run and what it printed (node: one node's own output). ${DIGEST_HELP} view "full" gives the whole output (up to 1 MB: the start and the end); read it only when the digest is not enough.`, { id: ID, runId: ID, node: { type: 'string', maxLength: 40 }, view: { ...VIEW_PROPS.view, enum: ['digest', 'tail', 'grep', 'full'] }, lines: VIEW_PROPS.lines, grep: VIEW_PROPS.grep, context: VIEW_PROPS.context, chars: VIEW_PROPS.chars }, ['id', 'runId'], { annotations: READ }), defaults: { view: 'digest' } },
  tool('sched_state', 'sched/state', 'The values a workflow keeps between runs (what set nodes wrote to state.<name>).', { id: ID }, ['id'], { annotations: READ }),
  tool('sched_state_clear', 'sched/state/clear', 'Forget one kept value (key) or all of them.', { id: ID, key: { type: 'string', maxLength: 40 } }, ['id']),
  tool('sched_sessions', 'sched/sessions', 'The AI chats a workflow\'s session nodes keep for its next run, by tag.', { id: ID }, ['id'], { annotations: READ }),
  tool('sched_session_reset', 'sched/session/reset', 'Start a kept AI session over (one tag, or all): the next run opens a new chat.', { id: ID, tag: { type: 'string', maxLength: 40 } }, ['id']),
  tool('sched_procs', 'sched/procs', 'Processes shell nodes left running (keep), of one workflow or all.', { id: ID }, [], { annotations: READ }),
  tool('sched_proc_stop', 'sched/proc/stop', 'Turn off a process a shell node left running.', { id: ID, procId: ID }, ['id', 'procId']),
  tool('sched_schedule_upsert', 'sched/schedule/upsert', `Make or change a schedule, only when the user asks. ${SCHEDULE_HELP}`, { schedule: OBJECT, resetCount: { type: 'boolean' } }, ['schedule']),
  tool('sched_schedule_delete', 'sched/schedule/delete', 'Delete a schedule.', { id: ID }, ['id']),
  tool('sched_cron_preview', 'sched/cron/preview', 'Check a cron expression: its next times and what it means in Korean, or why it cannot be read.', { cron: { type: 'string', maxLength: 200 }, zone: { type: 'string', maxLength: 60 }, count: { type: 'integer', minimum: 1, maximum: 20 } }, ['cron'], { annotations: READ }),
  tool('sched_tools', 'sched/tools', 'The MCP tools an ade node can call in a project\'s window, with their arguments.', { root: { type: 'string', maxLength: 4096 } }, [], { annotations: READ }),
  tool('sched_placement_upsert', 'sched/placement/upsert', PLACEMENT_HELP, { placement: OBJECT }, ['placement']),
  tool('sched_placement_delete', 'sched/placement/delete', 'Remove a quick-run button.', { id: ID }, ['id']),
  tool('sched_placement_reorder', 'sched/placement/reorder', 'Order the buttons of one place.', { where: { type: 'string', enum: PLACE_WHERE }, ids: { type: 'array', items: ID } }, ['where', 'ids']),

  tool('sched_db_list', 'sched/db/list', 'The issue DBs, with how many issues each has, how many are on the user\'s turn, asked and failed.', {}, [], { annotations: READ }),
  tool('sched_db_get', 'sched/db/get', 'One issue DB: its statuses, fields, views and linked workflows.', { id: ID }, ['id'], { annotations: READ }),
  tool('sched_db_create', 'sched/db/create', `Make an issue DB, only when the user asks. ${DB_HELP}`, { db: OBJECT }, ['db']),
  tool('sched_db_update', 'sched/db/update', `Change an issue DB (set: the fields to change; statuses, fields and views are replaced whole). A status issues still use goes only with moveTo (where they go). ${DB_HELP}`, { id: ID, set: OBJECT, moveTo: { type: 'string', maxLength: 40 } }, ['id', 'set']),
  tool('sched_db_delete', 'sched/db/delete', 'Delete an issue DB (it is kept aside, not erased), only when the user asks. Refused while a workflow uses it.', { id: ID }, ['id']),
  tool('sched_db_view_upsert', 'sched/db/view/upsert', `Make or change a named view of a DB. ${VIEW_HELP}`, { db: ID, view: OBJECT }, ['db', 'view']),
  tool('sched_db_view_delete', 'sched/db/view/delete', 'Delete a view of a DB.', { db: ID, id: { type: 'string', maxLength: 40 } }, ['db', 'id']),

  tool('sched_issue_find', 'sched/issue/find', `Issues of a DB: by a view (its id or name), a filter, words to search (title, body, key) and a sort. ${VIEW_HELP}`, { db: ID, view: { type: 'string', maxLength: 40 }, filter: OBJECT, search: { type: 'string', maxLength: 200 }, sort: OBJECT, limit: { type: 'integer', minimum: 1, maximum: 5000 } }, ['db'], { annotations: READ }),
  tool('sched_issue_get', 'sched/issue/get', 'One issue in full: body, sources, drafts, its history (who changed what), the user\'s moves and whether you acknowledged them, its open question, the runs about it now.', { db: ID, id: ID }, ['db', 'id'], { annotations: READ }),
  tool('sched_issue_save', 'sched/issue/save', `Make or change an issue. ${ISSUE_HELP}`, { db: ID, issue: OBJECT }, ['db', 'issue']),
  tool('sched_issue_remove', 'sched/issue/remove', 'Delete an issue and its drafts.', { db: ID, id: ID }, ['db', 'id']),
  tool('sched_issue_note', 'sched/issue/note', 'Add a line to an issue\'s history (what you found, did or decided).', { db: ID, id: ID, text: { type: 'string', maxLength: 4000 } }, ['db', 'id', 'text']),
  tool('sched_issue_ask', 'sched/issue/ask', 'Ask the user something about an issue (they answer on the issue; in the 내 일감 DB it shows under 확인 필요 until then). options: up to 6 short labels; input: whether they may write instead (default true).', { db: ID, id: ID, text: { type: 'string', maxLength: 2000 }, options: { type: 'array', items: { type: 'string', maxLength: 60 }, maxItems: 6 }, input: { type: 'boolean' } }, ['db', 'id', 'text']),
  tool('sched_issue_ack', 'sched/issue/ack', 'Acknowledge the user\'s moves of an issue\'s status after you looked at them: text says why the move holds (or what you found). Only then may you change its status. If you cannot tell why they moved it, ask with sched_issue_ask instead.', { db: ID, id: ID, text: { type: 'string', maxLength: 1000 } }, ['db', 'id', 'text']),
  tool('sched_issue_draft', 'sched/draft/save', 'Put a draft on an issue for the user to check and send: a new version of the draft with this id (draft) or the same channel and title, kept apart so the user can go back to it; text the user edited is not overwritten. A mail draft also goes into Outlook\'s Drafts (never sent; mark where files go as [[파일 링크: name]]). channel: "mail" | "teams" | "jira-comment" | "jira-issue" | "other"; target: mail { replyTo: "<message id>" } or { messageId }, teams { args: { chat_id } }, jira-comment { args: { issue_key } }, jira-issue { args: { project_key, issue_type } }.', { db: ID, issue: ID, draft: ID, channel: { type: 'string', enum: ['mail', 'teams', 'jira-comment', 'jira-issue', 'other'] }, title: { type: 'string', maxLength: 200 }, to: { type: 'string', maxLength: 1000 }, subject: { type: 'string', maxLength: 500 }, body: { type: 'string', maxLength: 100000 }, target: OBJECT }, ['db', 'issue', 'channel', 'body']),
  tool('sched_draft_get', 'sched/draft/get', 'One draft: its text now (with the user\'s edits), the AI\'s latest version, or an older version.', { ...DRAFT_REF, version: { type: 'integer', minimum: 1 } }, ['db', 'issue', 'id'], { annotations: READ }),
  tool('sched_draft_exec', 'sched/draft/exec', 'Post a Jira draft (comment or new issue) yourself, only on an issue whose user gave you leave (allowAi) and only after the user asked for it. Teams and mail drafts are always the user\'s to send. confirm must be true.', { ...DRAFT_REF, confirm: { type: 'boolean' } }, ['db', 'issue', 'id', 'confirm']),
  tool('sched_draft_remove', 'sched/draft/remove', 'Delete a draft and its versions.', DRAFT_REF, ['db', 'issue', 'id'])
];
// Read by every agent in every chat, so short.
export const INSTRUCTIONS = [
  'Tools for the ADE scheduler: workflows (the only thing it saves and runs, from buttons, schedules, issue events or sched_run) and issue DBs (boards and lists of issues). Make, change, delete or schedule a workflow, and make or delete a DB, only when the user asks.',
  'Working on issues: never send a mail, a Teams message or a Jira comment yourself; put a draft on the issue (sched_issue_draft). Post to Jira yourself only on an issue the user gave leave (allowAi). When the user moved an issue by hand, acknowledge it (sched_issue_ack) or ask them why (sched_issue_ask) before you change its status.'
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
