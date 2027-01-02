// Claude Code as a headless child: `claude -p` with stream-json in and out. The official binary is only spawned; its login,
// tokens and model calls stay entirely inside it. This file turns its JSONL into the events the chat tab draws.
// Control-request shapes follow the Agent SDK's stdio protocol; tests/fixtures/claude-stream.jsonl (scripts/record-claude-stream.mjs)
// is the real capture they should be checked against. Anything not recognised passes through as `raw`.

import { cleanChatTitle } from "./chat-title.js";

const titleEvent = (source, text) => {
  const cleaned = cleanChatTitle(text);
  return cleaned ? [{ kind: "title", source, text: cleaned }] : [];
};

export const PERMISSION_MODES = [
  "default",
  "acceptEdits",
  "plan",
  "auto",
  "bypassPermissions",
];
export const cliPermissionMode = (mode) =>
  !mode || mode === "default" ? "manual" : mode;
export const uiPermissionMode = (mode) =>
  mode === "manual" || mode === "defaultMode" ? "default" : mode;
// A plan answered with feedback: the model reads this as the tool error, so say what to do with it.
// A refusal with an instruction ("다르게 하기"), worded like Claude Code's own: as a bare tool result the model reads the words as untrusted tool
// output and may refuse to follow them; this way they are plainly the user's.
export const refusalWith = (instruction) => `The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:\n${instruction}`;
export const planRevision = (feedback) => `The user rejected this plan and asks for changes. Stay in plan mode, revise the plan to address the feedback, and present it again.\n\nUser feedback:\n${feedback}`;
// EnterWorktree / ExitWorktree move the CLI's folder and report it only in the tool's result text; the paths are quoted there.
export function worktreeMove(call, text) {
  if (call?.name === "EnterWorktree") {
    const made = /worktree at [“"]([^”"]+)[”"](?: on branch [“"]([^”"]+)[”"])?/.exec(text) ?? /[“"](\/[^”"]+|[A-Za-z]:[^”"]+)[”"]/.exec(text);
    return made ? { phase: "enter", path: made[1], ...(made[2] && { branch: made[2] }) } : null;
  }
  const back = /back in [“"]([^”"]+)[”"]/.exec(text);
  return call?.name === "ExitWorktree" && back ? { phase: "exit", path: back[1], removed: call.input?.action === "remove" } : null;
}
// The model a user picked ("haiku", "opus[1m]", a full id) against the one a reply came from: a reply from anything else was not the user's choice.
export const isPickedModel = (pick, id) => typeof pick === "string" && typeof id === "string" && id.toLowerCase().includes(pick.toLowerCase().replace(/\[.*\]$/, ""));
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"]; // `claude --effort`

export const validMessageUuid = (value) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
// `resumeAt` + `fork` start a new session holding the old one only up to that assistant message (Branch, Rewind); the old session stays untouched.
export function buildClaudeArgs({
  sessionId,
  model,
  effort,
  worktree,
  addDirs,
  permissionMode,
  settingsFile,
  mcpFile,
  promptFile,
  strictMcp,
  resumeAt,
  fork,
  chrome,
  suggestions,
} = {}) {
  const args = [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--include-partial-messages",
    "--verbose",
    "--permission-prompts",
    "host",
    "--permission-prompt-tool",
    "stdio",
    "--allow-dangerously-skip-permissions",
    "--replay-user-messages",
  ]; // echoes a queued (steering) message back with its uuid once the turn takes it in
  if (sessionId) {
    args.push("--resume", sessionId);
    if (validMessageUuid(resumeAt)) args.push("--resume-session-at", resumeAt);
    if (fork) args.push("--fork-session");
  }
  if (model) args.push("--model", model);
  if (effort) args.push("--effort", effort);
  // A new session can start in its own git worktree; a resumed one re-enters the worktree it was created in.
  if (worktree && !sessionId) args.push("--worktree");
  if (addDirs?.length) args.push("--add-dir", ...addDirs);
  // Only a mode the user picked in this chat is passed. Left out, the CLI follows its own settings (defaultMode), like a plain `claude`.
  // The CLI's own name for "ask me" is `manual` (its init event reports it as `default`).
  if (permissionMode) args.push("--permission-mode", cliPermissionMode(permissionMode));
  if (settingsFile) args.push("--settings", settingsFile);
  if (mcpFile) args.push("--mcp-config", mcpFile);
  // An orchestrator: only the servers in that file (chat-launch-files.js ORCHESTRATOR_DENY says why).
  if (strictMcp) args.push("--strict-mcp-config");
  if (promptFile) args.push("--append-system-prompt-file", promptFile);
  // Claude in Chrome (the browser extension's tools): `claude -p` leaves it off, so a chat that turned it on passes the flag at every (re)start.
  if (chrome === true) args.push("--chrome");
  if (suggestions === true) args.push("--prompt-suggestions", "true"); // after each turn the CLI sends its guess at the next message (chat.js noteSuggestion)
  return args;
}

// One stdin line for a user turn. `images` are { mime, data(base64) }.
export function userLine(text, images = [], uuid) {
  const content = [
    ...images.map(({ mime, data }) => ({
      type: "image",
      source: { type: "base64", media_type: mime, data },
    })),
    { type: "text", text },
  ];
  return (
    JSON.stringify({
      type: "user",
      message: { role: "user", content },
      ...(uuid && { uuid }),
    }) + "\n"
  );
}
// The Artifact tools cost ~12.9k tokens per request (measured, claude 2.1.322) and `claude -p` leaves them off, so a chat turns them on only
// once the user asks for one (or the setting says always). Starting a turn that mentions it is enough; the CLI takes the env from a flag-settings update.
// Not in a runner's chat (chat.js send): its orchestrator asks at runner_start (artifact), so a word in a task does not change the tool list that the cache of its model is keyed on.
export const wantsArtifact = (text) => /artifact|아티팩트/i.test(text);
export const ARTIFACT_FLAG_SETTINGS = { env: { CLAUDE_CODE_ARTIFACT: "1" } };
export const controlLine = (requestId, request) =>
  JSON.stringify({ type: "control_request", request_id: requestId, request }) +
  "\n";
// AskUserQuestion: the CLI asks its host to put 1-4 questions to the user (each with a header, 2-4 options with descriptions, optionally multi-select).
// They become the same `questions` every agent's question uses. The user may always type an answer of their own ("Other" in the CLI).
export function claudeQuestions(input) {
  if (!Array.isArray(input?.questions)) return null;
  const questions = input.questions.slice(0, 8).flatMap((item, index) => {
    if (!item || typeof item.question !== "string" || !item.question.trim()) return [];
    const options = (Array.isArray(item.options) ? item.options : []).slice(0, 16).flatMap((option) =>
      typeof option?.label === "string" && option.label
        ? [{ id: option.label, label: option.label, ...(typeof option.description === "string" && option.description && { description: option.description }) }]
        : [],
    );
    return [{ id: `q${index}`, prompt: item.question, ...(typeof item.header === "string" && item.header && { header: item.header }), allowMultiple: item.multiSelect === true, allowOther: true, options }];
  });
  return questions.length ? questions : null;
}
// The answer goes back inside the tool input: { answers: { "<question text>": "<label, or labels joined with ', ', or the user's own text>" } }.
export const askUserInput = (input, questions, answers) => ({
  ...input,
  answers: Object.fromEntries(questions.map((question) => [question.prompt, (answers[question.id] ?? []).join(", ")])),
});
export const ASK_SKIPPED = "The user chose not to answer these questions. Do not ask them again right away: continue with your best judgment, or ask in plain text if you cannot proceed without an answer.";
// "Always allow" sends back the CLI's own permission_suggestions. Some requests (an MCP tool a subagent calls) arrive with none, so the button would
// not exist; for an MCP tool a session-wide allow rule for exactly that tool stands in. Anything else without suggestions stays a one-time answer.
export const isMcpTool = (tool) => typeof tool === "string" && /^mcp__[^_].*__.+/.test(tool);
export const alwaysSuggestions = (tool, suggestions) =>
  suggestions?.length ? suggestions : isMcpTool(tool) ? [{ type: "addRules", rules: [{ toolName: tool }], behavior: "allow", destination: "session" }] : [];
// "Allow this tool, always": one allow rule for the whole tool whatever its input. Not for the plan and question tools, whose approval is an answer, not a permission.
export const toolAllowable = (tool) => typeof tool === "string" && tool.length > 0 && tool !== "ExitPlanMode" && tool !== "AskUserQuestion";
export const toolSuggestions = (tool) =>
  toolAllowable(tool) ? [{ type: "addRules", rules: [{ toolName: tool }], behavior: "allow", destination: "session" }] : [];
// The session allow rules among some suggestions, as rule strings ("Bash(ls:*)", "mcp__a__b"). A session rule lives only in the CLI process, which the chat
// replaces after 10 idle minutes or a setting change, so the chat keeps these and hands them to every new child (like the rules for blocked actions).
export const sessionRuleStrings = (suggestions) =>
  (suggestions ?? []).flatMap((item) =>
    item?.type === "addRules" && item.behavior === "allow" && item.destination === "session"
      ? (item.rules ?? []).flatMap((rule) =>
          typeof rule?.toolName === "string" && rule.toolName ? [typeof rule.ruleContent === "string" && rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName] : [])
      : [],
  );
export function approvalLine(
  requestId,
  { allow, input, message, suggestions, mode },
) {
  const response = allow
    ? {
        behavior: "allow",
        updatedInput: input ?? {},
        ...((suggestions?.length || mode) && { updatedPermissions: [...(suggestions ?? []), ...(mode ? [{ type: "setMode", mode: cliPermissionMode(mode), destination: "session" }] : [])] }),
      }
    : { behavior: "deny", message: message || "사용자가 거부했습니다." };
  return (
    JSON.stringify({
      type: "control_response",
      response: { subtype: "success", request_id: requestId, response },
    }) + "\n"
  );
}

const blocks = (content) =>
  typeof content === "string"
    ? [{ type: "text", text: content }]
    : Array.isArray(content)
      ? content
      : [];
const usageOf = (usage) =>
  usage
    ? {
        input: usage.input_tokens ?? 0,
        output: usage.output_tokens ?? 0,
        cacheRead: usage.cache_read_input_tokens ?? 0,
        cacheCreate: usage.cache_creation_input_tokens ?? 0,
      }
    : null;

const compactEvent = (meta, at) => ({
  kind: "compact",
  trigger: meta?.trigger === "auto" ? "auto" : "manual",
  preTokens: Number.isFinite(meta?.pre_tokens ?? meta?.preTokens) ? (meta.pre_tokens ?? meta.preTokens) : null,
  postTokens: Number.isFinite(meta?.post_tokens ?? meta?.postTokens) ? (meta.post_tokens ?? meta.postTokens) : null,
  ...(at && { at }),
});

// What ScheduleWakeup, CronCreate and CronDelete answered, as data (chat-waits.js); told apart by its fields, for the row does not name the tool.
function scheduleResult(raw, content) {
  const result = raw.tool_use_result;
  if (!result || typeof result !== "object" || Array.isArray(result)) return [];
  const made = typeof result.id === "string" && (typeof result.humanSchedule === "string" || Object.keys(result).length === 1);
  if (typeof result.scheduledFor !== "number" && !made) return [];
  const toolUseId = blocks(content).find(block => block.type === "tool_result" && !block.is_error)?.tool_use_id;
  return typeof toolUseId === "string" ? [{ kind: "schedule", toolUseId, result }] : [];
}

const TASK_PHASES = { task_started: "start", task_progress: "progress", task_notification: "end" };
function taskEvent(raw) {
  const phase = TASK_PHASES[raw.subtype], usage = raw.usage ?? {};
  return {
    kind: "task",
    phase,
    toolUseId: raw.tool_use_id,
    ...(typeof raw.task_id === "string" && { taskId: raw.task_id }), // stop_task names this, not the tool_use_id
    ...(typeof raw.run_id === "string" && { runId: raw.run_id }),
    ...(phase === "start" && { description: raw.description ?? "", agentType: raw.subagent_type ?? "", background: raw.is_backgrounded === true }),
    // A progress `description` is what it is doing now ("Running …"), not its name.
    ...(phase === "progress" && { activity: raw.description ?? "", lastTool: raw.last_tool_name ?? "" }),
    ...(phase === "end" && { status: raw.status ?? "completed", report: String(raw.handback_report?.text ?? raw.summary ?? "").slice(0, 64_000) }),
    ...(Number.isFinite(usage.total_tokens) && { tokens: usage.total_tokens, toolUses: usage.tool_uses ?? 0, durationMs: usage.duration_ms ?? 0 }),
  };
}

// What a local slash command printed (/compact, /context, /cost, /mcp, ...): the CLI echoes it as a user message wrapped in these tags.
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g;
const LOCAL_OUTPUT = /<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>/g;
export function localCommandOutput(text) {
  if (typeof text !== "string" || !text.includes("<local-command-")) return [];
  return [...text.matchAll(LOCAL_OUTPUT)].flatMap((match) => {
    const output = match[2].replace(ANSI, "").replace(/\r\n?/g, "\n").trim().slice(0, 64_000);
    return output || match[1] === "stdout" ? [{ kind: "command_output", text: output, isError: match[1] === "stderr" }] : [];
  });
}
const textOf = (content) =>
  blocks(content)
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("\n");

// Window of the chat's own model from a result's modelUsage, which also lists helper models (Haiku 4.5 at 200k, ...) in any order.
// `mainModel` is the model the chat runs (alias or id; a `[1m]` suffix is ignored). With no match the largest window stands, since helpers are the smaller ones.
export function resultContextWindow(modelUsage, mainModel) {
  const bare = (id) => String(id).replace(/\[1m\]$/i, "").toLowerCase();
  const rows = Object.entries(modelUsage ?? {}).map(([id, item]) => [bare(id), item?.contextWindow]).filter(([, window]) => Number.isFinite(window) && window > 0);
  const wanted = mainModel ? bare(mainModel) : "";
  const own = wanted && rows.find(([id]) => id === wanted || id.includes(wanted) || wanted.includes(id));
  return own ? own[1] : rows.length ? Math.max(...rows.map(([, window]) => window)) : null;
}

const PEER_PREFIX = /^(?:Another Claude session|A peer session) sent a message(?: while you were working)?:\s*/;
const PEER_ENVELOPE = /^<cross-session-message\s+(from="[^"\r\n]+"[^<>\r\n]*)>\r?\n([\s\S]*?)\r?\n<\/cross-session-message>(?=\s|$)/;
export function claudePeerMessage(raw) {
  if (raw?.type !== 'user' || !validMessageUuid(raw.uuid) || raw.parent_tool_use_id || raw.isSidechain || raw.isCompactSummary) return null;
  const origin = raw.origin;
  // Claude also uses peer origin for subagent hand-backs.
  if (origin && (origin.kind !== 'peer' || origin.handback || origin.senderTaskId)) return null;
  const content = textOf(raw.message?.content).replace(PEER_PREFIX, '');
  const envelope = PEER_ENVELOPE.exec(content);
  const attrs = envelope?.[1] ?? '';
  const from = origin?.from || /\bfrom="([^"]+)"/.exec(attrs)?.[1];
  const sender = origin?.name || /\b(?:from-name|name)="([^"]+)"/.exec(attrs)?.[1] || from;
  const members = Array.isArray(origin?.members) ? origin.members.flatMap(member => typeof member?.body === 'string' ? [member.body] : []) : [];
  const text = typeof origin?.body === 'string' ? origin.body : members.length ? members.join('\n\n---\n\n') : envelope?.[2];
  return typeof sender === 'string' && text?.trim() ? { kind: 'peer_message', uuid: raw.uuid, sender, text, receivedAt: Date.parse(raw.timestamp) || undefined } : null;
}

// A running Monitor (or any job that reports as it goes) wakes the CLI with a user message the CLI itself wrote:
// `<task-notification><task-id>..</task-id><summary>Monitor event: "name"</summary><event>one output line</event></task-notification>`.
// It is not something the user typed, so it becomes its own event (a rule saying why the reply that follows appears), never a user bubble.
// The end of a job carries `<status>` instead of `<event>`. Live, the task's own `end` event already reports it, so only a transcript (which keeps no such event) asks for it with `ended`.
const TASK_DONE = new Set(['completed', 'failed', 'killed', 'stopped', 'cancelled']);
const JOB_NOTICE = /^\s*<task-notification>([\s\S]*?)<\/task-notification>\s*$/;
// The text between the first `<name>` and the next `</name>` (no dynamic RegExp: the tag name is a parameter).
const noticeTag = (body, name) => {
  const open = `<${name}>`, start = body.indexOf(open);
  if (start < 0) return '';
  const end = body.indexOf(`</${name}>`, start + open.length);
  return end < 0 ? '' : body.slice(start + open.length, end).trim();
};
const oneLine = (text, max) => text.replace(/\s+/g, ' ').trim().slice(0, max);
export function claudeJobNotice(raw, { ended = false } = {}) {
  if (raw?.type !== 'user' || raw.parent_tool_use_id || raw.isSidechain || raw.isCompactSummary) return null;
  if (raw.origin && raw.origin.kind !== 'task-notification') return null;
  const body = JOB_NOTICE.exec(textOf(raw.message?.content))?.[1];
  if (!body) return null;
  const line = oneLine(noticeTag(body, 'event'), 500), status = noticeTag(body, 'status').slice(0, 40), summary = noticeTag(body, 'summary');
  if (!line && !(ended && summary)) return null;
  const at = Date.parse(raw.timestamp);
  return {
    kind: 'job_notice',
    ...(validMessageUuid(raw.uuid) && { uuid: raw.uuid }),
    taskId: noticeTag(body, 'task-id').slice(0, 100),
    description: line ? oneLine(summary.replace(/^[^:\n]{1,40} event:\s*/, '').replace(/^"([\s\S]*)"$/, '$1'), 200) : '',
    text: line || oneLine(summary, 500),
    ...(status && { status }),
    ...(at && { receivedAt: at }),
  };
}

// Lines the CLI writes for the user between turns: a refusal fallback, a recap after the user was away. Not part of any message, so they were dropped.
const SYSTEM_NOTICES = new Set(["informational", "model_refusal_fallback", "away_summary"]);
export function claudeSystemNotice(raw) {
  if (raw?.type !== "system" || !SYSTEM_NOTICES.has(raw.subtype) || typeof raw.content !== "string") return null;
  const text = raw.content.replace(/\s*\(turn off recaps in \/config\)\s*$/, "").trim().slice(0, 2000);
  return text ? { kind: "agent_notice", subtype: raw.subtype, text } : null;
}

const mcpProblems = servers => (Array.isArray(servers) ? servers : []).filter(server => typeof server?.name === "string" && (server.status === "failed" || server.status === "needs-auth")).map(server => ({ name: server.name.slice(0, 100), status: server.status }));

// raw JSON object from stdout -> list of events. `delta` events are live-only; the rest are stored in the transcript.
export function normalizeClaude(raw, mainModel = null) {
  if (!raw || typeof raw !== "object") return [];
  if (raw.type === "custom-title" && raw.customTitle) return titleEvent("custom", raw.customTitle);
  if (raw.type === "ai-title" && raw.aiTitle) return titleEvent("ai", raw.aiTitle);
  if (raw.type === "system" && raw.subtype === "init") {
    return [
      {
        kind: "session",
        sessionId: raw.session_id,
        model: raw.model,
        permissionMode: raw.permissionMode,
        cwd: raw.cwd,
        tools: Array.isArray(raw.tools) ? raw.tools : [],
        slashCommands: Array.isArray(raw.slash_commands)
          ? raw.slash_commands
          : [],
        // The servers the CLI could not connect (or that want a sign-in) when it started; absent when all is well.
        ...(mcpProblems(raw.mcp_servers).length && { mcpProblems: mcpProblems(raw.mcp_servers) }),
      },
    ];
  }
  // The CLI reports no thinking text for current models, only a running token estimate; it is the one "what is it doing" signal there is.
  if (raw.type === "system" && raw.subtype === "thinking_tokens")
    return Number.isFinite(raw.estimated_tokens)
      ? [
          {
            kind: "delta",
            phase: "thinkingTokens",
            tokens: raw.estimated_tokens,
          },
        ]
      : [];
  // /compact and auto compact: the CLI says when it starts and ends (status), then reports the boundary with the sizes before and after.
  if (raw.type === "system" && raw.subtype === "status" && (raw.status === "compacting" || raw.compact_result))
    return [{ kind: "delta", phase: "compacting", active: raw.status === "compacting" }];
  // The CLI changes its own permission mode (EnterPlanMode, ExitPlanMode, an "allow all edits this session" answer, a hook) and says so only here.
  if (raw.type === "system" && raw.subtype === "status" && typeof raw.permissionMode === "string") {
    const mode = uiPermissionMode(raw.permissionMode);
    return PERMISSION_MODES.includes(mode) ? [{ kind: "settings", permissionMode: mode, by: "agent" }] : [];
  }
  if (raw.type === "system" && raw.subtype === "compact_boundary")
    return [compactEvent(raw.compact_metadata)];
  if (raw.type === "system" && SYSTEM_NOTICES.has(raw.subtype)) { const notice = claudeSystemNotice(raw); return notice ? [notice] : []; }
  // A plan limit the CLI warns about (past 90%) or has hit. Every turn repeats the plain "allowed" report; only the two that matter become a limit event.
  // That report also lists every window the turn's response headers carried (unifiedWindows): it goes out on its own as a `windows` event for the usage reading.
  if (raw.type === "rate_limit_event") {
    const info = raw.rate_limit_info ?? {};
    const out = info.unifiedWindows && typeof info.unifiedWindows === "object" && !Array.isArray(info.unifiedWindows) ? [{ kind: "windows", unified: info.unifiedWindows }] : [];
    if (info.status !== "allowed_warning" && info.status !== "rejected") return out;
    return [...out, { kind: "limit", status: info.status, limit: info.rateLimitType ?? null, utilization: Number.isFinite(info.utilization) ? info.utilization : null, threshold: Number.isFinite(info.surpassedThreshold) ? info.surpassedThreshold : null, resetsAt: Number.isFinite(info.resetsAt) ? info.resetsAt : null, overage: info.isUsingOverage === true }];
  }
  // A subagent (Agent/Task call) started, made progress (live only) or ended. Keyed by its Agent call's tool_use id, which the pane tracks it by.
  if (raw.type === "system" && raw.subtype === "background_tasks_changed" && Array.isArray(raw.tasks) && raw.tasks.every(task => typeof task?.task_id === "string"))
    return [{ kind: "background_tasks", tasks: raw.tasks.map(task => [task.task_id, typeof task.run_id === "string" ? task.run_id : null]) }];
  // A command or subagent that ran in the foreground was moved to the background (it outlived its time limit, or the user sent it there).
  if (raw.type === "system" && raw.subtype === "task_updated" && raw.patch?.is_backgrounded === true && typeof raw.task_id === "string")
    return [{ kind: "task", phase: "background", taskId: raw.task_id, ...(typeof raw.run_id === "string" && { runId: raw.run_id }), background: true }];
  if (raw.type === "system" && TASK_PHASES[raw.subtype] && (typeof raw.tool_use_id === "string" || (raw.subtype === "task_notification" && typeof raw.task_id === "string")))
    return [taskEvent(raw)];
  if (raw.type === "stream_event") {
    // Every live event names its subagent (null for the main thread), so the server can keep parallel streams apart.
    const event = raw.event ?? {},
      parentToolUseId = raw.parent_tool_use_id ?? null;
    if (event.type === "message_start") {
      const started = [
        {
          kind: "delta",
          phase: "start",
          messageId: event.message?.id,
          parentToolUseId,
        },
      ];
      const usage = usageOf(event.message?.usage);
      if (
        usage &&
        (usage.input || usage.output || usage.cacheRead || usage.cacheCreate)
      )
        started.push({ kind: "delta", phase: "usage", usage, parentToolUseId });
      return started;
    }
    if (event.type === "message_delta") {
      const usage = usageOf(event.usage);
      if (
        usage &&
        (usage.input || usage.output || usage.cacheRead || usage.cacheCreate)
      )
        return [{ kind: "delta", phase: "usage", usage, parentToolUseId, final: true }]; // the message's real output_tokens
      return [];
    }
    if (event.type === "content_block_delta") {
      if (event.delta?.type === "text_delta")
        return [
          {
            kind: "delta",
            phase: "text",
            index: event.index,
            text: event.delta.text,
            parentToolUseId,
          },
        ];
      if (event.delta?.type === "thinking_delta")
        return [
          {
            kind: "delta",
            phase: "thinking",
            index: event.index,
            text: event.delta.thinking,
            parentToolUseId,
          },
        ];
      // A tool's input arrives as JSON pieces; the card shows the command or path from them before the call is complete.
      if (event.delta?.type === "input_json_delta" && typeof event.delta.partial_json === "string" && event.delta.partial_json)
        return [
          {
            kind: "delta",
            phase: "toolInput",
            index: event.index,
            text: event.delta.partial_json,
            parentToolUseId,
          },
        ];
    }
    if (
      event.type === "content_block_start" &&
      event.content_block?.type === "tool_use"
    ) {
      return [
        {
          kind: "delta",
          phase: "tool",
          index: event.index,
          id: event.content_block.id,
          name: event.content_block.name,
          parentToolUseId,
        },
      ];
    }
    return [];
  }
  if (raw.type === "assistant") {
    const message = raw.message ?? {};
    return [
      {
        kind: "message",
        role: "assistant",
        id: message.id ?? raw.uuid,
        ...(typeof raw.uuid === "string" && { uuid: raw.uuid }),
        model: message.model,
        parentToolUseId: raw.parent_tool_use_id ?? null,
        blocks: blocks(message.content).map((block) =>
          block.type === "tool_use"
            ? {
                type: "tool_use",
                id: block.id,
                name: block.name,
                input: block.input,
              }
            : block.type === "thinking"
              ? { type: "thinking", text: block.thinking ?? "" }
              : block.type === "text"
                ? { type: "text", text: block.text ?? "" }
                : { type: "other", original: block.type },
        ),
        usage: usageOf(message.usage),
      },
    ];
  }
  if (raw.type === "user") {
    const peer = claudePeerMessage(raw);
    if (peer) return [peer];
    const notice = claudeJobNotice(raw);
    if (notice) return [notice];
    // A job's end: the task event normally says it. A notice can identify the call or just the CLI's task.
    if (raw.origin?.kind === 'task-notification') {
      const body = JOB_NOTICE.exec(textOf(raw.message?.content))?.[1] ?? '', toolUseId = noticeTag(body, 'tool-use-id'), status = noticeTag(body, 'status');
      const taskId = noticeTag(body, 'task-id');
      if (!TASK_DONE.has(status)) return [];
      const run = typeof raw.origin.runId === 'string' ? { runId: raw.origin.runId } : {};
      const id = /^[\w-]{1,100}$/.test(taskId) ? { taskId } : {};
      if (/^toolu_[\w-]{1,100}$/.test(toolUseId)) return [{ kind: 'task_gone', toolUseId, status, ...id, ...run }];
      return !raw.isReplay && id.taskId ? [{ kind: 'task_gone', taskId, status, ...run }] : [];
    }
    // Tool results come back as user messages; plain user text is already recorded by the server when it is sent. A local command's output is kept.
    const content = raw.message?.content;
    return blocks(content)
      .filter((block) => block.type === "tool_result")
      .map((block) => ({
        kind: "tool_result",
        toolUseId: block.tool_use_id,
        isError: block.is_error === true,
        // A subagent's own tool result names its Agent call. The main thread stays idle while that runs.
        ...(raw.parent_tool_use_id ? { parentToolUseId: raw.parent_tool_use_id } : {}),
        content:
          typeof block.content === "string"
            ? block.content
            : blocks(block.content)
                .map((part) =>
                  part.type === "text" ? part.text : `[${part.type}]`,
                )
                .join("\n"),
      }))
      .concat(localCommandOutput(textOf(content)), scheduleResult(raw, content));
  }
  // A turn the CLI's own scheduler starts (ScheduleWakeup, CronCreate): 2.1.358 says so, but not which one fired.
  if (raw.type === "command_lifecycle" && raw.state === "started" && (raw.wakeup_source === "loop_wakeup" || raw.wakeup_source === "schedule_wakeup"))
    return [{ kind: "schedule", fired: raw.wakeup_source }];
  if (raw.type === "result") {
    return [
      {
        kind: "result", // An interrupt ends the turn with is_error and terminal_reason `aborted_*`; that is the user's own stop, not a failure.
        status: !raw.is_error
          ? "success"
          : /^aborted/.test(raw.terminal_reason ?? "")
            ? "interrupted"
            : "failed",
        // The account's sign-in was refused (a token that has ended or was taken back).
        ...(raw.is_error &&
          (raw.api_error_status === 401 ||
            raw.api_error_type === "authentication_error") && {
            authFailed: true,
          }),
        text: typeof raw.result === "string" ? raw.result : "",
        sessionId: raw.session_id,
        costUsd: raw.total_cost_usd ?? null,
        usage: usageOf(raw.usage),
        contextWindow: resultContextWindow(raw.modelUsage, mainModel),
        durationMs: raw.duration_ms ?? null,
        turns: raw.num_turns ?? null,
      },
    ];
  }
  if (
    raw.type === "control_request" &&
    raw.request?.subtype === "can_use_tool"
  ) {
    const request = raw.request;
    const questions = request.tool_name === "AskUserQuestion" ? claudeQuestions(request.input) : null;
    return [
      {
        kind: "approval",
        phase: "request",
        requestId: raw.request_id,
        tool: request.tool_name,
        input: request.input ?? {},
        ...(questions && { questions }),
        toolUseId: request.tool_use_id,
        suggestions: Array.isArray(request.permission_suggestions)
          ? request.permission_suggestions
          : [],
      },
    ];
  }
  if (raw.type === "control_cancel_request")
    return [{ kind: "approval", phase: "cancel", requestId: raw.request_id }];
  if (raw.type === "control_response" || raw.type === "keep_alive") return [];
  return [{ kind: "raw", original: raw.type ?? null }];
}

// Claude Code's own transcript (<config>/projects/<slug>/<session>.jsonl) -> the events a chat stores, so a terminal conversation can continue as a chat.
// Assistant and tool_result lines already have the stream-json shape. Skipped: subagent lines, meta/compact-summary users, hook/command noise.
// ponytail: abandoned branches of the transcript tree (after a CLI rewind) are not pruned; walk parentUuid from the last line if that shows up.
const NOISE =
  /^<(?:local-command-caveat|local-command-stdout|system-reminder|command-message)\b/;
export function transcriptEvents(text) {
  const events = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    let raw;
    try {
      raw = JSON.parse(line);
    } catch {
      continue;
    } // torn first line of a tail, or a line being written
    if (!raw || raw.isSidechain) continue;
    const at = Date.parse(raw.timestamp) || undefined;
    if (raw.type === "custom-title" && raw.customTitle) {
      events.push(...titleEvent("custom", raw.customTitle).map(event => ({ ...event, at })));
      continue;
    }
    if (raw.type === "ai-title" && raw.aiTitle) {
      events.push(...titleEvent("ai", raw.aiTitle).map(event => ({ ...event, at })));
      continue;
    }
    if (raw.type === "system" && raw.subtype === "compact_boundary")
      events.push(compactEvent(raw.compactMetadata, at));
    else if (raw.type === "system" && SYSTEM_NOTICES.has(raw.subtype)) {
      const notice = claudeSystemNotice(raw);
      if (notice) events.push({ ...notice, at });
    }
    // What the user typed while the agent was working never gets a user row: the CLI keeps it (and a job notice that arrived mid-turn) only as a queued_command attachment.
    else if (raw.type === "attachment" && raw.attachment?.type === "queued_command") {
      const queued = raw.attachment, prompt = queued.prompt, text = typeof prompt === "string" ? prompt : textOf(prompt);
      const notice = claudeJobNotice({ type: "user", uuid: raw.uuid, timestamp: raw.timestamp, origin: queued.origin, message: { content: text } }, { ended: true });
      if (notice) events.push({ ...notice, at });
      else if (!queued.isMeta && (!queued.origin || queued.origin.kind === "human") && (!queued.commandMode || queued.commandMode === "prompt") && text.trim() && !NOISE.test(text.trim()))
        events.push({ kind: "user", text: text.trim(), images: typeof prompt === "string" ? 0 : blocks(prompt).filter((part) => part.type === "image").length, at });
    }
    else if (raw.type === "assistant")
      for (const event of normalizeClaude(raw)) events.push({ ...event, at });
    else if (raw.type === "user") {
      const notice = claudeJobNotice(raw, { ended: true });
      if (notice) { events.push({ ...notice, at }); continue; }
      const parts = blocks(raw.message?.content),
        results = normalizeClaude(raw);
      if ((raw.isMeta || raw.isCompactSummary) && results[0]?.kind !== 'peer_message') continue;
      if (raw.origin?.kind === 'task-notification' && !results.length) continue;
      if (results.length) {
        for (const event of results) events.push({ ...event, at });
        continue;
      }
      const command = textOf(raw.message?.content).trim();
      const name = /<command-name>\s*([^<]+?)\s*<\/command-name>/.exec(
          command,
        )?.[1],
        args = /<command-args>([^<]*)<\/command-args>/
          .exec(command)?.[1]
          ?.trim();
      const shown = name ? `${name} ${args ?? ""}`.trim() : command;
      if (shown && !NOISE.test(shown))
        events.push({
          kind: "user",
          text: shown,
          images: parts.filter((part) => part.type === "image").length,
          at,
        });
    }
  }
  return events;
}
