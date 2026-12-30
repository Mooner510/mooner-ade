// What the chat tab knows about one conversation, built from the events the local server streams (apps/local-server/src/chat-claude.js).
// Pure functions only, so tests/chat-model.test.mjs can load this file through Node's type stripping.
import { applyFileRewind, attachTurnChanges, type FileRewindData, type TurnChanges } from './turn-changes.ts';
import { worktreeLine } from './chat-worktree.ts';
import { toolMediaKind } from './tool-media.ts';
import type { ChatAgent } from './api';

/** An orchestrator's figures with all its runners (local-server orchestration/group.js): cost and tokens over every model, and per model. */
export type OrchGroup = { costUsd: number; ownCostUsd?: number; runnersCostUsd?: number; tokens: Tokens; runners: number; models: { agent: string; model: string | null; tokens: Tokens; costUsd: number; chats: number }[] };
export type Tokens = { input: number; output: number; cacheRead: number; cacheCreate: number };
export type ModelConfigOption = { id: string; name: string; description?: string; category?: string; type: 'select'; currentValue: string; options: { value: string; name: string; description?: string }[] };
export type ChatCapabilities = { configOptions?: ModelConfigOption[]; images: boolean; steer: boolean; cancelSteer: boolean; branch: boolean; rewind: boolean; worktree: boolean; addDirs: boolean; terminal: boolean; terminalToChat: boolean; cost: boolean; tokens: boolean; context: boolean; permissionModes: string[]; planFlow?: boolean; sandboxes?: string[]; runEverything?: boolean; efforts: string[]; catalog: CatalogModel[]; limitations: Record<string, string> };
export type IdleCompactInfo = { chat: boolean | null; on: boolean; forced?: boolean; scheduler?: boolean; minK?: number };
export type AutoCompact = { window: number; maxWindow: number; auto: boolean; source?: string };
export type ChatSegmentTitles = { custom?: string; ai?: string; agent?: string; first?: string }; // first: the conversation's first real prompt, which a long chat's page no longer holds
/** This chat's limit (the status line's 제한 button, server chat-limit.js): the rules, the rule that stopped the chat (null: not stopped) and the last numbers. */
export type LimitWindow = 'session' | 'weekly';
export type ChatLimit = { cost?: number; share?: { window: LimitWindow; percent: number }; usage?: { window: LimitWindow; percent: number }; compact: boolean; stop: string | null; now: { cost?: number; share?: number; usage?: number } };
/** The model that builds an approved plan, in a new chat (server chat-plan.js): a Provider and a model of it. */
export type ChatTodo = { text: string; state: 'todo' | 'doing' | 'done' };
/** The call that sets the steps (server chat-todos.js isTodoTool): the strip shows them, so the thread does not repeat each update as a card. */
export const isTodoTool = (name: string) => /(?:^|[^A-Za-z])todo_?write$/i.test(name.trim());
/** What the one line says. `paused`: the turn is over with steps left, and nothing runs in the background that would go on with them. */
export function todoLine(todos: ChatTodo[] | null | undefined, status: ChatState['status'], background = 0) {
  if (!todos?.length) return null;
  const total = todos.length, done = todos.filter(item => item.state === 'done').length, left = total - done;
  const running = status === 'working' || status === 'attention';
  if (!left) return running ? { phase: 'done' as const, done, total, at: -1, count: `${total}/${total}`, text: '모두 마쳤어요' } : null;
  const doing = todos.findIndex(item => item.state === 'doing'), at = doing >= 0 ? doing : todos.findIndex(item => item.state !== 'done');
  if (!running && !background) return { phase: 'paused' as const, done, total, at, count: '멈춤', text: `${left}개 남음` };
  return { phase: status === 'working' ? 'running' as const : 'waiting' as const, done, total, at, count: `${Math.min(done + 1, total)}/${total}`, text: todos[at].text };
}
export type WorkLine = { tone: 'running' | 'waiting' | 'paused' | 'done' | 'stopped' | 'approval' | 'error'; head: string; text: string;
  agents: number; jobs: number; // running beside what the line names, as small counts at its end
  steps: ReturnType<typeof todoLine> };
/** The one line over the composer (ChatWork.tsx). What needs a look comes first: a subagent waiting for an approval, then one that failed and was not looked at yet
 * (`seen`); otherwise the step in hand; with no steps, the subagents and jobs themselves. Null: nothing to say. */
export function workLine(steps: ReturnType<typeof todoLine>, agents: { id: string; status: string; description: string; job?: true }[], waiting: ReadonlySet<string>, seen: ReadonlySet<string>): WorkLine | null {
  const live = agents.filter(item => item.status === 'running'), jobs = live.filter(item => item.job).length, counts = { agents: live.length - jobs, jobs, steps };
  const named = (list: typeof agents) => `${list[0].description || '서브에이전트'}${list.length > 1 ? ` 외 ${list.length - 1}개` : ''}`;
  const asking = live.filter(item => waiting.has(item.id)), failed = agents.filter(item => item.status === 'error' && !seen.has(item.id));
  if (asking.length) return { tone: 'approval', head: '승인 대기', text: named(asking), ...counts };
  if (failed.length) return { tone: 'error', head: '오류', text: named(failed), ...counts };
  if (steps) return { tone: steps.phase, head: steps.count, text: steps.text, ...counts };
  if (!agents.length) return null;
  const list = live.length ? live : agents, bots = list.filter(item => !item.job).length, head = [bots && `에이전트 ${bots}개`, list.length - bots && `터미널 ${list.length - bots}개`].filter(Boolean).join(', ');
  if (live.length) return { tone: 'running', head, text: live.length === 1 ? named(live) : '실행 중', agents: 0, jobs: 0, steps };
  const count = (status: string) => agents.filter(item => item.status === status).length, done = count('done');
  if (done === agents.length) return { tone: 'done', head, text: '모두 완료', agents: 0, jobs: 0, steps };
  return { tone: count('error') ? 'error' : 'stopped', head, text: [done && `완료 ${done}`, count('error') && `오류 ${count('error')}`, count('stopped') && `중단 ${count('stopped')}`].filter(Boolean).join(', '), agents: 0, jobs: 0, steps };
}
// Grok Build is driven over ACP: its model picker, permission modes and the way a message is sent while a reply runs.
export const isAcpAgent = (agent?: string) => agent === 'grok';
export type PlanHandoff = { agent: ChatAgent; model: string; effort?: string };
/** What the hand-over card offers (server orchestration/suggest.js proposal): the other chats of the project and where they go. */
export type OrchSuggest = { candidates: { chatId: string; title: string; status: string }[]; orchestrators?: { id: string; title: string; here: boolean }[]; orchId?: string; orchTitle?: string };
export type ChatState = {
  agent?: ChatAgent; capabilities?: ChatCapabilities;
  status: 'idle' | 'working' | 'attention' | 'closed'; model: string | null; effort: string | null; worktree: boolean; worktreeStarting?: boolean; addDirs: string[]; permissionMode: string; autoPlan?: boolean; planHandoff?: PlanHandoff | null; chrome?: boolean; sandbox?: string | null; network?: boolean; runEverything?: boolean; configuring?: boolean; restartPending?: boolean; sessionId: string | null; costUsd: number | null; turns: number; durationMs: number;
  contextTokens: number | null; contextWindow: number | null; contextUsageSource?: 'acp' | 'store'; autoCompact?: AutoCompact | null; tokens: Tokens; slashCommands: string[]; commandInfo?: { name: string; description: string; hint?: string }[]; tools: string[]; pending: number; error: string | null; recoverable?: boolean; startedAt: number;
  segmentTitles?: ChatSegmentTitles; chatTitle?: string;
  // The orchestration mode (docs/ORCHESTRATOR.md): its role, `adopted` when the user handed this chat over, and ADE's proposal to hand it over.
  role?: 'orchestrator' | 'runner'; orch?: string; group?: OrchGroup; adopted?: boolean;
  // Side chats (SideChat.tsx): `side` in one of them, `sides` in the chat they belong to. One without a title has not been asked anything yet. A chat that does work for
  // another one (a role of 여러 계정, server account-roles.js) is kept among them: `helper` there names the role, in the helper itself the chat it works for too.
  side?: boolean; sides?: ChatSide[]; helper?: { main: string; role: string; name: string };
  turnStartedAt?: number | null;
  liveTasks?: string[]; // Claude: the Agent calls whose subagent runs in the current child process
  codexReviews?: Record<string, string>; // review details from the connected app-server, keyed by review ID
  handoff?: boolean; // a handoff_wait call waits for the user to run a server script (local server chat.js fold)
  cwd?: string; // the folder the CLI runs in (file paths under it are shown relative)
  limit?: ChatLimit | null; limitOptions?: { cost: boolean; windows: LimitWindow[] }; // what this chat can be limited by: cost where dollars are reported, plan windows on a plan login
  suggestion?: string; // the next message the agent proposes, while the chat rests
  todos?: ChatTodo[] | null; // the steps of the work in hand, as the agent last gave them (server chat-todos.js)
  limitWait?: LimitWait | null; // the last turn was cut off by the provider's plan limit (server chat-resume.js)
  idleCompact?: IdleCompactInfo; // Claude: whether ADE compacts this chat before its 1h prompt cache goes cold (chat: this chat's own choice, null = the setting's value)
  apiKey?: boolean; // the CLI runs on an API key, not its login: usage is billed to the API, so there is no plan share to show
  auth?: 'login' | 'key'; // the login this chat starts on: kept by /clear, switched from the usage button
  mcpServers?: { name: string; disabledTools: string[]; autoApprove: boolean }[]; // ADE-attached servers, including tools the user turned off
  lastAuth?: 'login' | 'key' | null; // the login its last turn ran on: a message that would change it asks first
  // 여러 계정 돌려쓰기, in a Claude or Codex chat that can use it: this chat's own choice (null = the setting's), whether it is on, the accounts there are to use, first one first,
  // whichever tool they belong to (server account-rotation.js). roleAccounts: the accounts this chat hands work to, one per role.
  rotation?: { chat: boolean | null; on: boolean; accounts: ChatAccount[] }; roleAccounts?: (ChatAccount & { role: string })[];
  account?: ChatAccount | null; // the account this chat runs on (agent-accounts.js), the same one until the chat itself switches; kind 'missing' when it was removed
  lastAccount?: string | null; lastAccountLabel?: string | null; // the account its last turn ran on (id and name): a message on another one asks first
  apiCostUsd?: number; // what the turns that ran on the API key cost: real money (a plan's turns are not)
  liveCostUsd?: number; // public list-price estimate for Claude usage awaiting a result
  costSessions?: { previous: number; session: number; fresh: boolean } | null; // costUsd split at the last /clear; fresh: nothing sent since, so session is the cleared one
  // Claude: the prompt cache clock read from the session's transcript (same shape as the terminal's ClaudeCache); null before the first reply.
  cache?: { at: number; ttl: number; tokens: number; model: string; compactAt?: number; compacted?: { at: number; trigger: 'auto' | 'manual'; before?: number; after?: number } } | null;
};
// `key` keeps a block's React identity from its first streamed character to the stored message (so nothing remounts or replays its entrance);
// `partial` marks a block that is still streaming. `slot` is a streamed tool's content-block index, `partialJson` its input so far.
/** `owed`: since when an answer of its is due to the chat; `asks`: it waits for the user. */
export type ChatSide = { id: string; title: string; agent?: ChatAgent; helper?: { role: string; name: string }; owed?: number; asks?: boolean };
/** `agent`: the tool it belongs to, where accounts of several tools stand together. */
export type ChatAccount = { id: string; agent?: 'claude' | 'codex'; kind: 'key' | 'token' | 'claude-login' | 'codex-login' | 'grok-login' | 'env' | 'missing'; label: string; hint: string; org?: string; signedOut?: boolean };
type BlockBase = { key?: string; partial?: boolean };
export type AsyncQuestion = { title: string; options?: string[] | null };
// A device that saves data (server lazy-output.js) gets a tool's input cut to its summary (`lazyInput: true`) or, in a finished turn, none of it
// (`lazyInput: 'stub'`), and thinking as its size (`lazy`); the card or the opened process fetches the rest.
export type Block = BlockBase & ({ type: 'text'; text: string; questions?: AsyncQuestion[] } | { type: 'thinking'; text: string; lazy?: number } | { type: 'tool_use'; id: string; name: string; input: any; slot?: number; partialJson?: string; lazyInput?: true | 'stub' } | { type: 'other'; original: string });
/** A block whose content this device has not fetched yet (a folded process's tool or thought). */
export const isStub = (block: Block) => (block.type === 'tool_use' && block.lazyInput === 'stub') || (block.type === 'thinking' && !block.text && Number(block.lazy) > 0);
/** A tool call the auto-mode classifier refused, as the server recorded it. `rule` is the exact session allow rule it can offer (null: only "allow and retry" by message). `allowed`: the user allowed it without a retry. */
export type BlockedAction = { toolUseId: string; tool: string; input: Record<string, unknown>; reason: string; rules: string[]; allowed?: boolean };
export type Approval = { requestId: string; tool: string; input: any; toolUseId?: string; suggestions: unknown[]; questions?: ChatQuestion[]; exists?: boolean; mcp?: { server: string; tool: string } };
export type ChatQuestion = { id: string; prompt: string; header?: string; secret?: boolean; allowMultiple?: boolean; allowOther?: boolean; options?: { id: string; label: string; description?: string }[] };
// `fresh`: created by a live event (not a replay), so it plays its entrance animation once.
// `pending`: drawn by this device before the server confirmed it (a sent message, /clear's divider): the id of that send. The server's own item takes its place.
type ItemBase = { key: string; fresh?: boolean; pending?: string };
/** What /usage shows of the chat itself, frozen at the moment it was asked (the plan limits are read when the card opens). */
export type UsageSnap = {
  at: number; agent: ChatAgent; model: string; apiKey: boolean;
  context: { used: number; basis: number; max: number; percent: number; autoCompact: boolean } | null;
  costUsd: number | null; liveCostUsd?: number; turns: number; tokens: Tokens | null; share: string | null;
};
/** The part of a system line that names what changed (a model, an Effort, a permission mode) and the colour it is drawn in elsewhere in the UI. */
export type Tone = { value: string; color: string; icon?: string; bars?: number };
/** What the user switched with /model, /effort and /permissions since the last thing said in the thread. */
export type SettingsChange = { model?: Tone; effort?: Tone; mode?: Tone; compact?: Tone; title?: Tone };
const previewsOf = (event: { previews?: unknown }) => Array.isArray(event.previews) ? event.previews.filter((url): url is string => typeof url === 'string' && url.startsWith('data:image/')) : undefined;
/** How a turn ended, kept on its last answer: when, how long it took and the tokens it used (no tokens for a CLI that does not report them). */
export type TurnDone = { at: number; ms: number | null; tokens?: Tokens; costUsd?: number };
export type Item = ItemBase & (
  | { kind: 'user'; text: string; images: number; previews?: string[]; shells?: number; noRecall?: true }
  | { kind: 'peer_message'; sender: string; text: string }
  | { kind: 'assistant'; id: string; uuid?: string; blocks: Block[]; sub: boolean; plan?: true; parent?: string; model?: string; done?: TurnDone; changes?: TurnChanges } // changes: files the turn this answer closed changed (turn-changes.ts)
  | { kind: 'divider' }
  | { kind: 'compact'; trigger: 'auto' | 'manual' | 'idle'; preTokens: number | null; postTokens: number | null }
  | { kind: 'error'; message: string; recoverable?: boolean }
  | { kind: 'command'; text: string; isError: boolean } // what a slash command printed (or that it finished with no output)
  | { kind: 'note'; text: string; tones?: Tone[]; change?: SettingsChange; rev?: number; local?: boolean; fold?: boolean } // client-only system line (settings changes, /help): never stored
  | { kind: 'plan_flow'; phase: 'auto' | 'handoff'; plan: string; at?: number; mode?: string; target?: PlanHandoff; chatId?: string } // a plan approved by itself (자동 계획) or handed to another model (계획서 전달): the plan stays here to read
  | { kind: 'agent_end'; toolUseId: string; run?: number } // a background subagent/job ended: marks that point in the thread, so its report is not mistaken for a plain message
  | { kind: 'btw'; question: string; status: 'pending' | 'done' | 'error'; answer?: string; error?: string; costUsd?: number | null; tokens?: Tokens; local?: boolean } // /btw: a side question and its answer, client-only (never enters the agent's context)
  | { kind: 'mcp'; local?: boolean } // /mcp: the MCP server list with its controls, client-only
  | { kind: 'usage'; snap: UsageSnap; local?: boolean } // /usage: the report card (context, cost, plan limits), client-only
  | { kind: 'shell'; id: string; command: string; cwd: string; shell?: string; status: ShellStatus; startedAt: number; lastOutputAt?: number; ms?: number; exitCode?: number | null; signal?: string | null; stdout: string; stderr: string; lazy?: LazySizes; needsTerminal?: boolean; error?: string; sent?: boolean; skipped?: boolean; setup?: boolean } // `!command`: a shell command the user ran from the composer (not an agent tool call); stored with its whole output (a remote device gets it left out: `lazy` holds the sizes, the card fetches the text)
  | { kind: 'worktree_setup'; requestId: string; commands: string[]; file: string; changed?: boolean; answer?: string } // a worktree's setup command waiting for the user's yes (chat.js askSetup); `answer` once given: remember, once, skip, expired
  | { kind: 'info'; text: string; local?: boolean } // a reply shown as a chat message (markdown): /cost /status /usage /context, whether ADE or the CLI answers
  | ({ kind: 'file_rewind' } & FileRewindData)); // Rewind put the work folder's files back (or an undo of that), turn-changes.ts
/** How a `!command` run stands: still running, or how it ended (stopped: by the user, interrupted: the app closed under it, limit: it printed too much and was stopped). */
// Output a remote device did not get in the event (server lazy-output.js): how much there is; the card asks for the text when it is opened.
export type LazySizes = { stdout: number; stderr: number; stdoutLines: number; stderrLines: number };
export type ToolResultValue = { content: string; isError: boolean; lazy?: { size: number; lines: number }; ms?: number }; // ms: how long the call took (the server times it)
export type ShellStatus = 'running' | 'done' | 'failed' | 'stopped' | 'timeout' | 'limit' | 'interrupted' | 'error';
export type AssistantItem = Extract<Item, { kind: 'assistant' }>;

export function turnsOf(items: Item[], busy: boolean) {
  const turns: Item[][] = [];
  let current: Item[] = [], ended = false;
  const startsTurn = (item: Item) => item.kind === 'user' || item.kind === 'peer_message' || item.kind === 'divider';
  const isLocal = (entry?: Item) => entry?.kind === 'shell' || (entry?.kind === 'note' || entry?.kind === 'info' || entry?.kind === 'usage' || entry?.kind === 'btw' || entry?.kind === 'mcp') && entry.local === true;
  // An ADE line typed while the answer is still going (a setting, /cost) stays inside that answer.
  const insideRunning = (at: number) => { let next = at + 1; while (isLocal(items[next])) next++; const after = items[next]; return after ? !startsTurn(after) : busy; };
  items.forEach((item, at) => {
    const mainReply = item.kind === 'assistant' && !item.sub;
    // A scheduled wakeup can start with a reply and no user message. The previous result still ends its turn.
    const newReply = ended && mainReply;
    const localGroup = isLocal(item) && !isLocal(current.at(-1)) && (ended || !(current.some(entry => entry.kind === 'user' || entry.kind === 'peer_message' || entry.kind === 'assistant') && insideRunning(at)));
    if (current.length && (startsTurn(item) || newReply || localGroup)) { turns.push(current); current = []; ended = false; }
    current.push(item);
    if (mainReply && item.done) ended = true;
  });
  if (current.length) turns.push(current);
  // Busy can arrive before the new reply. Keep the last completed turn settled in that interval.
  return { turns, workingTurn: busy && !ended ? turns.at(-1) : undefined };
}

export type ChatView = {
  items: Item[]; results: Record<string, ToolResultValue>;
  // Streamed output grows inside `items` (the assistant item of its message id), so the stored message lands on the same item.
  // `live`: message ids streaming in this turn and whether they belong to a subagent; `liveId` takes deltas that name no message.
  live: Record<string, { sub: boolean; parent?: string }>; liveId: string | null;
  tasks: Record<string, TaskInfo>; // what the CLI reported about each subagent, by its Agent call's tool_use id
  activeTaskCalls?: AssistantItem[]; // calls outside the loaded transcript, used by the tracker
  blocked?: Record<string, BlockedAction>; // auto mode's refusals since the user's last message that they have not retried yet
  denied?: Record<string, true>; // tool calls the user refused at their approval card (their error result is a refusal, not a failure)
  thinkingTokens: number; compacting: boolean; steers: { uuid: string; text: string; images: number; previews?: string[]; pending?: true; held?: string }[]; approvals: Approval[]; seq: number; state: ChatState; ready: boolean;
};
export const emptyState = (): ChatState => ({ status: 'idle', model: null, effort: null, worktree: false, addDirs: [], permissionMode: 'default', sessionId: null, costUsd: 0, turns: 0, durationMs: 0, contextTokens: 0, contextWindow: null, autoCompact: null,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 }, slashCommands: [], tools: [], pending: 0, error: null, startedAt: Date.now(), segmentTitles: {}, chatTitle: '' });
const PASTE = /<\/?.?pasted_content(?:\s[^>]*)?>/gi;
export const cleanChatTitle = (text: string) => text.replace(PASTE, ' ').replace(/\s+/g, ' ').trim();
// A chat started by another agent is named after what it was asked, not the bus header (same as the server's chat-title.js).
const asked = (text: string) => { if (!text.startsWith('[ADE agent bus')) return text; const body = text.split('\n\n=====\n\n')[0], at = body.indexOf('\n---\n'); return at < 0 ? text : body.slice(at + 5); };
const titleUsersFromItems = (items: Item[]) => {
  const since = lastIndexWhere(items, item => item.kind === 'divider');
  return items.slice(since + 1).filter((item): item is Extract<Item, { kind: 'user' }> => item.kind === 'user').map(item => ({ kind: 'user' as const, text: item.text }));
};
export const resolveChatTitle = (titles: ChatSegmentTitles = {}, users: { kind: 'user'; text: string }[] = []): string => {
  for (const source of ['custom', 'ai', 'agent', 'first'] as const) {
    const value = cleanChatTitle(titles[source] ?? '');
    if (value) return value.slice(0, 80);
  }
  for (const event of users) {
    const text = cleanChatTitle(asked(event.text));
    if (text && !isChatSlashCommand(text)) return text.slice(0, 80);
  }
  const first = users.map(event => cleanChatTitle(asked(event.text))).find(Boolean);
  return first ? first.slice(0, 80) : '';
};
const refreshViewTitle = (view: ChatView, segmentTitles: ChatSegmentTitles) => ({ ...view, state: { ...view.state, segmentTitles, chatTitle: resolveChatTitle(segmentTitles, titleUsersFromItems(view.items)) } });
export const emptyView = (): ChatView => ({ items: [], results: {}, live: {}, liveId: null, tasks: {}, thinkingTokens: 0, compacting: false, steers: [], approvals: [], seq: 0, state: emptyState(), ready: false });

const MAX_ITEMS = 2000, MAX_TOOL_JSON = 8192;
// Array#findLastIndex without the ES2023 lib.
export function lastIndexWhere<T>(list: readonly T[], test: (value: T) => boolean) { for (let at = list.length - 1; at >= 0; at--) if (test(list[at])) return at; return -1; }
const blockText = (block: Block) => block.type === 'text' || block.type === 'thinking' ? block.text.trim() : '';
export const isPartial = (item: Item) => item.kind === 'assistant' && item.blocks.some(block => block.partial);

// ---- "process" and "result" inside one turn ----
// A turn can run: tools and short remarks, a result with a question, more tools, the final answer. Only the tool/thinking stretches fold under a "과정"
// header; every result stays plain text where it was said. A text is a result (not a remark) when it is the turn's closing text, long, structured
// (heading, table, code, list), spans paragraphs, or asks something.
const STRUCTURED = /^\s*(?:#{1,6}\s|\|.*\||```|(?:[-*]|\d+\.)\s.+\n\s*(?:[-*]|\d+\.)\s)/m;
/** A tool call the Claude Code auto-mode classifier refused: not a tool failure, so it is drawn apart from errors. Returns the classifier's reason (may be empty), or null when the text is anything else. */
export const autoDenial = (text: string): { reason: string } | null => /denied by the Claude Code auto mode classifier/i.test(text) ? { reason: /Reason:\s*\[([^\]]+)\]/.exec(text)?.[1] ?? '' } : null;
export const isResultText = (text: string) => { const value = text.trim(); return value.length > 240 || (value.length > 120 && /\n\s*\n/.test(value)) || STRUCTURED.test(value) || /[?？]$/.test(value); };
export type ProcessGroup = { start: number; end: number; steps: number; tools: number; answered: boolean; plan?: true }; // blocks [start, end) of the turn; `answered`: a result follows
// `blocks` are the turn's visible blocks in order. `plain[i]` is true for the ones drawn as plain text; each group is one unbroken stretch of the rest.
// `plan` marks what was said in Plan mode (or EnterPlanMode itself): that stretch is its own group (`plan: true`, the "계획" box), never joined with the work around it.
// `breakAfter` ends the process at a result card rendered between blocks.
export const isPlanBlock = (entry: { block: Block; plan?: boolean }) => entry.plan === true || (entry.block.type === 'tool_use' && entry.block.name === 'EnterPlanMode');
export function processGroups(blocks: { block: Block; sub: boolean; plan?: boolean; breakAfter?: boolean }[]): { plain: boolean[]; groups: ProcessGroup[] } {
  let cut = blocks.length;
  while (cut > 0 && blocks[cut - 1].block.type === 'text' && !blocks[cut - 1].sub) cut -= 1; // the closing text
  const isStep = (entry: { block: Block; sub: boolean }) => entry.block.type !== 'text' || entry.sub; // a sub-agent's text is process by nature
  // An Agent call is a card of its own (its subagent is tracked apart), so it never folds away under "과정". In Plan mode it is part of the exploration the plan
  // is built on, so it stays inside the "계획" box: the box runs from the first plan remark through the subagents' exploration up to the approval request.
  const plain = blocks.map((entry, at) => at >= cut || (entry.block.type === 'text' && !entry.sub && !isPlanBlock(entry) && isResultText(entry.block.text)) || (entry.block.type === 'tool_use' && ((isAgentTool(entry.block.name) && !isPlanBlock(entry)) || isMessageTool(entry.block.name, entry.block.input) || isHandoffWait(entry.block.name) || isRoleWork(entry.block.name) || isImageMaker(entry.block.name))));
  const groups: ProcessGroup[] = [];
  for (let at = 0; at < blocks.length;) {
    if (plain[at]) { at += 1; continue; }
    let end = at + 1;
    while (end < blocks.length && !blocks[end - 1].breakAfter && !plain[end] && isPlanBlock(blocks[end]) === isPlanBlock(blocks[at])) end += 1;
    const steps = blocks.slice(at, end).filter(isStep);
    // Remarks with no tool or thought among them are just text: nothing to fold.
    if (!steps.length) for (let i = at; i < end; i++) plain[i] = true;
    else groups.push({ start: at, end, steps: steps.length, tools: steps.filter(entry => entry.block.type === 'tool_use').length, answered: end < blocks.length || blocks[end - 1].breakAfter === true, ...(isPlanBlock(blocks[at]) && { plan: true as const }) });
    at = end;
  }
  return { plain, groups };
}
// "Summary" tool display: a run of consecutive tools (thoughts in between belong to it; any text ends it) inside one process group is shown as a single
// bundle once it holds at least `min` tools. Returns blocks [start, end) of the same flat list `processGroups` took.
export type ToolRun = { start: number; end: number; tools: number };
// A thought drawn as plain text (`plainThinking`) has content of its own, so like a text it ends the run instead of hiding inside the bundle.
export function toolRuns(blocks: { block: Block; sub: boolean }[], groups: ProcessGroup[], min = 3, plainThinking = false): ToolRun[] {
  const runs: ToolRun[] = [], breaks = (block: Block) => block.type === 'text' || (block.type === 'tool_use' && (isAgentTool(block.name) || isHandoffWait(block.name) || isRoleWork(block.name) || isImageMaker(block.name))) || (plainThinking && block.type === 'thinking');
  for (const group of groups) {
    for (let at = group.start; at < group.end;) {
      if (breaks(blocks[at].block)) { at += 1; continue; }
      let end = at, tools = 0;
      while (end < group.end && !breaks(blocks[end].block)) { if (blocks[end].block.type === 'tool_use') tools += 1; end += 1; }
      // A run that starts or ends on a thought keeps only the tools' span, so a bundle never opens or closes with a lone "생각" row.
      let from = at, to = end;
      while (from < to && blocks[from].block.type !== 'tool_use') from += 1;
      while (to > from && blocks[to - 1].block.type !== 'tool_use') to -= 1;
      if (tools >= min) runs.push({ start: from, end: to, tools });
      at = end;
    }
  }
  return runs;
}
const settle = (block: Block): Block => {
  if (!block.partial) return block;
  const { partial: _partial, ...rest } = block as Block & { partialJson?: string };
  if ('partialJson' in rest) delete (rest as { partialJson?: string }).partialJson;
  return rest as Block;
};
// A turn ended (or the conversation moved on): nothing is streaming any more.
const settleItems = (items: Item[]) => {
  let out = items;
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at];
    if (item.kind !== 'assistant' || !item.blocks.some(block => block.partial)) continue;
    if (out === items) out = [...items];
    out[at] = { ...item, blocks: item.blocks.map(settle) };
  }
  return out;
};
const findAssistant = (items: Item[], id: string) => { for (let at = items.length - 1; at >= 0; at--) { const item = items[at]; if (item.kind === 'assistant' && item.id === id) return at; } return -1; };
// While a replay runs its items array belongs to the replay alone (replayOwned) and is added to in place: copying up to MAX_ITEMS items for every event was quadratic.
const append = (view: ChatView, item: Item): ChatView => {
  if (replayOwned.has(view.items)) { view.items.push(item); if (view.items.length > MAX_ITEMS) view.items.splice(0, view.items.length - MAX_ITEMS); return { ...view }; }
  return { ...view, items: [...view.items, item].slice(-MAX_ITEMS) };
};

// What a tool's input says so far, while its JSON is still arriving (`input_json_delta`): the whole object once it parses, else the string fields the card summary uses.
const PARTIAL_KEYS = /"(command|description|file_path|notebook_path|pattern|url|query|path|prompt|subagent_type)"\s*:\s*"((?:[^"\\]|\\.)*)/g;
export function partialToolInput(json: string): Record<string, any> {
  try { const value = JSON.parse(json); if (value && typeof value === 'object' && !Array.isArray(value)) return value; } catch { /* still arriving */ }
  const out: Record<string, string> = {};
  for (const match of json.matchAll(PARTIAL_KEYS)) {
    if (match[1] in out) continue;
    const raw = match[2].replace(/\\(u[0-9a-fA-F]{0,3})?$/, '');
    try { out[match[1]] = JSON.parse(`"${raw}"`); } catch { out[match[1]] = raw; }
  }
  return out;
}

// One live delta into the blocks of its message. Blocks are found by key, so a delta never lands on another block's text.
function applyDelta(blocks: Block[], event: any): Block[] {
  const index = Number(event.index) || 0;
  if (event.phase === 'text' || event.phase === 'thinking') {
    const type: 'text' | 'thinking' = event.phase, key = `d${index}:${type}`, chunk = String(event.text ?? '');
    if (!chunk) return blocks;
    const at = blocks.findIndex(block => block.key === key);
    if (at < 0) return [...blocks, { type, text: chunk, key, partial: true }];
    const prev = blocks[at] as Extract<Block, { type: 'text' | 'thinking' }>, next = [...blocks];
    next[at] = { ...prev, text: prev.text + chunk, partial: true };
    return next;
  }
  if (event.phase === 'tool') {
    const id = String(event.id ?? ''), input = event.input && typeof event.input === 'object' ? event.input : undefined;
    const at = blocks.findIndex(block => block.type === 'tool_use' && block.id === id);
    if (at >= 0) { if (!input) return blocks; const next = [...blocks]; next[at] = { ...(blocks[at] as Extract<Block, { type: 'tool_use' }>), input }; return next; }
    return [...blocks, { type: 'tool_use', id, name: String(event.name ?? ''), input: input ?? {}, slot: index, key: `t:${id}`, partial: true }];
  }
  if (event.phase === 'toolInput') {
    const at = lastIndexWhere(blocks, block => block.type === 'tool_use' && Boolean(block.partial) && block.slot === index);
    if (at < 0) return blocks;
    const prev = blocks[at] as Extract<Block, { type: 'tool_use' }>;
    if ((prev.partialJson?.length ?? 0) >= MAX_TOOL_JSON) return blocks;
    const partialJson = ((prev.partialJson ?? '') + String(event.text ?? '')).slice(0, MAX_TOOL_JSON), next = [...blocks];
    next[at] = { ...prev, partialJson, input: partialToolInput(partialJson) };
    return next;
  }
  return blocks;
}

// A stored message into the blocks already there. Claude sends one event per content block under one message id, and the streamed block it
// completes is replaced in place (same key). A later block never erases the text said before it.
function absorb(existing: Block[], incoming: Block[]): Block[] {
  const blocks = [...existing];
  for (const raw of incoming) {
    if (!raw || typeof raw !== 'object') continue;
    const { key: _key, partial: _partial, ...block } = raw as Block;
    if (block.type === 'tool_use') {
      const at = blocks.findIndex(item => item.type === 'tool_use' && item.id === block.id);
      if (at >= 0) blocks[at] = { ...block, key: blocks[at].key ?? `t:${block.id}` }; else blocks.push({ ...block, key: `t:${block.id}` });
      continue;
    }
    if (block.type !== 'text' && block.type !== 'thinking') { blocks.push({ ...block, key: `b${blocks.length}` } as Block); continue; }
    if (isStub(block as Block)) { blocks.push({ ...block, key: `b${blocks.length}` } as Block); continue; } // a thought known only by its size
    const next = blockText(block as Block), streamed = blocks.findIndex(item => item.type === block.type && item.partial);
    if (streamed >= 0) {
      const prev = blockText(blocks[streamed]);
      if (!next) { blocks[streamed] = settle(blocks[streamed]); continue; }
      // Stored thinking is the whole of that message's thinking (Codex joins its parts differently than they streamed): it always replaces.
      if (block.type === 'thinking' || !prev || next.startsWith(prev) || prev.startsWith(next)) { blocks[streamed] = { ...block, key: blocks[streamed].key } as Block; continue; }
      blocks[streamed] = settle(blocks[streamed]); // a different text: the streamed one stays and the stored one follows it
    }
    const last = blocks.at(-1);
    if (last?.type === block.type && !last.partial) {
      const previous = blockText(last);
      if (!next || !previous || next.startsWith(previous) || previous.startsWith(next)) { if (next) blocks[blocks.length - 1] = { ...block, key: last.key } as Block; continue; }
    }
    if (!next || blocks.some(item => item.type === block.type && blockText(item) === next)) continue;
    blocks.push({ ...block, key: `b${blocks.length}` } as Block);
  }
  return blocks;
}

// Commands whose answer is a report to read, so it is shown as a chat message instead of a one-line system note or a monospaced card.
export const CHAT_FORMAT = new Set(['cost', 'context', 'status', 'usage']);
// The name of the slash command the current turn started with ('' when it did not start with one).
function lastSlashName(view: ChatView): string {
  for (let at = view.items.length - 1; at >= 0; at--) {
    const item = view.items[at];
    if (item.kind === 'user') return parseChatSlashCommand(item.text)?.name ?? '';
    if (item.kind === 'divider') return '';
  }
  return '';
}

const ranLine = (name?: string) => name === 'compact' ? '컨텍스트 압축 완료를 확인하지 못했습니다.' : name ? `/${name} 명령을 실행했습니다.` : '명령을 실행했습니다.';
// A finished turn that showed nothing (a slash command answered only in `result`, or not at all) still gets a line under its command.
function commandFallback(view: ChatView, event: any, key: string): ChatView {
  let user = -1;
  for (let at = view.items.length - 1; at >= 0; at--) { const kind = view.items[at].kind; if (kind === 'user') { user = at; break; } if (kind === 'divider') return view; }
  if (user < 0 || view.items.slice(user + 1).some(item => item.kind === 'assistant' || item.kind === 'command' || item.kind === 'info' || item.kind === 'compact' || item.kind === 'error')) return view;
  const text = typeof event.text === 'string' ? event.text.trim() : '', lead = view.items[user] as Extract<Item, { kind: 'user' }>;
  if (text) return append(view, CHAT_FORMAT.has(parseChatSlashCommand(lead.text)?.name ?? '') ? { kind: 'info', key, text, fresh: view.ready } : { kind: 'command', key, text, isError: false, fresh: view.ready });
  return isChatSlashCommand(lead.text) ? append(view, { kind: 'command', key, text: ranLine(parseChatSlashCommand(lead.text)?.name), isError: false, fresh: view.ready }) : view;
}

// The turn's last answer remembers when the turn ended, its duration and tokens (the info icon beside the copy / branch / rewind icons).
function stampDone(view: ChatView, event: any): ChatView {
  let at = -1;
  for (let i = view.items.length - 1; i >= 0; i--) {
    const item = view.items[i];
    if (item.kind === 'user' || item.kind === 'divider') break;
    if (item.kind === 'assistant' && !item.sub) { if (item.done) return view; at = i; break; }
  }
  if (at < 0) return view;
  const usage = event.usage, tokens = usage && ['input', 'output', 'cacheRead', 'cacheCreate'].every(key => Number.isFinite(usage[key])) ? usage as Tokens : undefined;
  const items = [...view.items];
  items[at] = { ...items[at] as AssistantItem, done: { at: Number(event.at) || Date.now(), ms: Number.isFinite(event.durationMs) ? event.durationMs : null, ...(tokens && { tokens }), ...(Number.isFinite(event.turnCostUsd) && event.turnCostUsd > 0 && { costUsd: event.turnCostUsd }) } };
  return { ...view, items };
}

/** How long ago, as the turn's end time shows it: under a minute `방금`, under an hour `n분 전`, under a day `n시간 전`, else `n일 전`. */
export function agoText(elapsedMs: number): string {
  const minutes = Math.floor(Math.max(0, elapsedMs) / 60_000);
  if (minutes < 1) return '방금';
  if (minutes < 60) return `${minutes}분 전`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}시간 전`;
  return `${Math.floor(minutes / 1440)}일 전`;
}

/** Shown right after the info icon at all times, one piece each: how long the turn took, then when it ended (the date only when it was not today). */
export function turnDoneParts(done: TurnDone, now = Date.now()): string[] {
  const at = new Date(done.at), hour = at.getHours(), minute = at.getMinutes(), today = at.toDateString() === new Date(now).toDateString();
  const time = `${today ? '' : `${at.getMonth() + 1}월 ${at.getDate()}일 `}${hour < 12 ? '오전' : '오후'} ${hour % 12 || 12}시${minute ? ` ${minute}분` : ''} (${agoText(now - done.at)})`;
  return done.ms != null ? [`${duration(done.ms)} 소요`, time] : [time];
}

/** The info icon's tooltip rows, as the status line has them: `token` (↑ input, ↓ output), then `database` for the cache (↑ written, ↓ read; only when there is any). */
export type TurnTokenRow = { icon: 'token' | 'database'; label: string; up: { label: string; value: string }; down: { label: string; value: string } };
export function turnTokenRows({ tokens }: TurnDone): TurnTokenRow[] {
  if (!tokens) return [];
  return [{ icon: 'token', label: '토큰', up: { label: '입력', value: compact(tokens.input) }, down: { label: '출력', value: compact(tokens.output) } },
    ...(tokens.cacheRead + tokens.cacheCreate > 0 ? [{ icon: 'database' as const, label: '캐시', up: { label: '쓰기', value: compact(tokens.cacheCreate) }, down: { label: '읽기', value: compact(tokens.cacheRead) } }] : [])];
}

// `!command` runs: `start` opens a card, `output` (live only) grows it, `end` settles it with the whole output the server kept, `sent` marks runs handed to the agent.
const SHELL_STATUSES = new Set(['done', 'failed', 'stopped', 'timeout', 'limit', 'interrupted', 'error']);
function reduceShell(view: ChatView, event: any, key: string, fresh: boolean): ChatView {
  const id = typeof event.id === 'string' ? event.id : '';
  const patch = (change: (item: Extract<Item, { kind: 'shell' }>) => Partial<Extract<Item, { kind: 'shell' }>>) => ({ ...view, items: view.items.map(item => item.kind === 'shell' && item.id === id ? { ...item, ...change(item), fresh: false } : item) });
  const known = view.items.some(item => item.kind === 'shell' && item.id === id);
  switch (event.phase) {
    case 'start': return known || !id ? view : append(view, { kind: 'shell', key: `shell:${id}`, id, command: String(event.command ?? ''), cwd: String(event.cwd ?? ''), ...(event.shell && { shell: String(event.shell) }), ...(event.setup === true && { setup: true }), status: 'running', startedAt: Number(event.at) || Date.now(), stdout: '', stderr: '', fresh });
    case 'output': {
      if (!known) return view;
      const text = String(event.text ?? ''), stream = event.stream === 'stderr' ? 'stderr' : 'stdout';
      return patch(item => ({ [stream]: item[stream] + text, lastOutputAt: Date.now() }));
    }
    case 'end': {
      const status = SHELL_STATUSES.has(event.status) ? event.status as ShellStatus : 'failed';
      const change = { status, ms: typeof event.ms === 'number' ? event.ms : undefined, exitCode: typeof event.exitCode === 'number' ? event.exitCode : null, signal: typeof event.signal === 'string' ? event.signal : null, stdout: String(event.stdout ?? ''), stderr: String(event.stderr ?? ''), lazy: Number.isFinite(event.lazy?.stdout) ? { stdout: event.lazy.stdout, stderr: Number(event.lazy.stderr) || 0, stdoutLines: Number(event.lazy.stdoutLines) || 0, stderrLines: Number(event.lazy.stderrLines) || 0 } : undefined, needsTerminal: event.needsTerminal === true, ...(typeof event.error === 'string' && { error: event.error }) };
      // An end whose start is gone (cut off the stored tail) still shows what it printed.
      return known ? patch(() => change) : append(view, { kind: 'shell', key: `shell:${id || key}`, id: id || key, command: '', cwd: '', startedAt: Number(event.at) || Date.now(), ...change, fresh });
    }
    case 'sent': { const ids = new Set(Array.isArray(event.ids) ? event.ids : []); return ids.size ? { ...view, items: view.items.map(item => item.kind === 'shell' && ids.has(item.id) ? { ...item, sent: true, fresh: false } : item) } : view; }
    // What a run printed before this device started watching it (the answer to `chat/shell-watch`), made by the card itself: never stored, never from the server.
    case 'snapshot': return known ? patch(() => ({ stdout: String(event.stdout ?? ''), stderr: String(event.stderr ?? ''), lastOutputAt: Date.now() })) : view;
    case 'skip': return { ...view, items: view.items.map(item => item.kind === 'shell' && item.id === event.id ? { ...item, skipped: event.on === true } : item) };
    default: return view;
  }
}

// Applies one server event. Stored events carry `seq` (a replayed or doubly delivered one is ignored); `delta` events are live-only.
export function reduce(view: ChatView, event: any): ChatView {
  if (!event || typeof event !== 'object') return view;
  if (typeof event.seq === 'number') { if (event.seq <= view.seq) return view; view = { ...view, seq: event.seq }; }
  const key = `e${event.seq ?? Math.random()}`, fresh = view.ready;
  switch (event.kind) {
    case 'user': {
      // The server's message takes the place of the one this device drew when it sent (the oldest waiting one; a steer the server sent as a new turn instead).
      const shown = view.items.findIndex(item => item.kind === 'user' && item.pending), steer = shown < 0 ? view.steers.findIndex(item => item.pending) : -1;
      const base = shown >= 0 ? { ...view, items: view.items.filter((_, at) => at !== shown) } : steer >= 0 ? { ...view, steers: view.steers.filter((_, at) => at !== steer) } : view;
      return refreshViewTitle(append({ ...base, thinkingTokens: 0, blocked: {} }, { kind: 'user', key, text: String(event.text ?? ''), images: Number(event.images) || 0, previews: previewsOf(event), shells: Number(event.shells) || undefined, fresh: fresh && shown < 0 && steer < 0 }), view.state.segmentTitles ?? {});
    }
    // Drawn by this device the moment the user acted (never stored, never from the server): a sent message, a steer, /clear's divider. `pending-drop` takes it back
    // (the call failed, or the server's answer never brought its own item).
    case 'pending': {
      const id = String(event.id), images = Number(event.images) || 0, previews = previewsOf(event);
      if (event.action === 'steer') return { ...view, steers: [...view.steers, { uuid: id, text: String(event.text ?? ''), images, previews, pending: true }] };
      if (event.action === 'clear') return { ...append({ ...view, items: settleItems(view.items) }, { kind: 'divider', key: `p:${id}`, pending: id, fresh }), blocked: {}, live: {}, liveId: null, steers: [], thinkingTokens: 0 };
      return append(view, { kind: 'user', key: `p:${id}`, text: String(event.text ?? ''), images, previews, pending: id, fresh });
    }
    case 'pending-drop': {
      const id = String(event.id), items = view.items.filter(item => item.pending !== id), steers = view.steers.filter(item => !(item.pending && item.uuid === id));
      return items.length === view.items.length && steers.length === view.steers.length ? view : { ...view, items, steers };
    }
    case 'peer_message': {
      const item: Item = { kind: 'peer_message', key, sender: String(event.sender), text: String(event.text), fresh };
      const at = event.beforeMessageId ? findAssistant(view.items, event.beforeMessageId) : event.beforeSeq ? view.items.findIndex(item => item.key === `e${event.beforeSeq}`) : -1;
      if (at < 0) return append(view, item);
      const items = view.items.slice(); items.splice(at, 0, item);
      return { ...view, items: items.slice(-MAX_ITEMS) };
    }
    // A running Monitor/job reported a line (or a job ended, in a transcript that kept no end event) and woke the CLI: a rule says why the reply under it appears (it is not something the user wrote).
    case 'job_notice': {
      const text = String(event.text ?? '').trim();
      if (!text) return view;
      const noteKey = typeof event.uuid === 'string' && event.uuid ? `job-notice-${event.uuid}` : key;
      if (view.items.some(item => item.key === noteKey)) return view;
      const name = String(event.description ?? '').trim(), message = name ? `${name}: ${text}` : text;
      return append(view, { kind: 'note', key: noteKey, text: `알림: ${message}`, tones: [{ value: '알림', color: 'var(--accent)', icon: 'notifications' }, ...(name ? [{ value: name, color: 'var(--fg)' }] : [])], fold: true, fresh });
    }
    // A line the CLI wrote for the user between turns (a refusal fallback, a recap of what happened while the user was away).
    case 'agent_notice': {
      const text = String(event.text ?? '').trim();
      if (!text) return view;
      const label = event.subtype === 'away_summary' ? '요약' : '안내';
      return append(view, { kind: 'note', key, text: `${label}: ${text}`, tones: [{ value: label, color: 'var(--accent)', icon: event.subtype === 'away_summary' ? 'history' : 'info' }], fresh });
    }
    case 'title': {
      const source = event.source === 'custom' || event.source === 'ai' ? event.source : 'agent';
      const text = cleanChatTitle(String(event.text ?? ''));
      if (!text) return view;
      const segmentTitles = { ...view.state.segmentTitles, [source]: text };
      return refreshViewTitle(view, segmentTitles);
    }
    case 'message': {
      const messageId = String(event.id ?? key), incoming: Block[] = Array.isArray(event.blocks) ? event.blocks : [];
      const uuid = typeof event.uuid === 'string' ? { uuid: event.uuid } : {}, at = findAssistant(view.items, messageId);
      if (at < 0) {
        // After /compact the CLI re-sends earlier synthetic messages (what /context or /mcp printed) under a fresh id but the same uuid: a repeat, not a new reply.
        if (typeof event.uuid === 'string' && view.items.some(item => item.kind === 'assistant' && item.uuid === event.uuid)) return view;
      }
      const prev = at < 0 ? undefined : view.items[at] as AssistantItem;
      const sub = Boolean(prev?.sub || event.parentToolUseId);
      // Main-thread output ends the estimate's thinking phase, including replies received without deltas.
      if (view.thinkingTokens && !sub && incoming.some(block => block?.type === 'text' || block?.type === 'tool_use')) view = { ...view, thinkingTokens: 0 };
      if (!prev) return append(view, { kind: 'assistant', key, id: messageId, ...uuid, blocks: absorb([], incoming), sub, ...(event.plan && { plan: true as const }), ...parentOf(event), ...(event.model && { model: String(event.model) }), fresh });
      const items = [...view.items];
      items[at] = { ...prev, ...uuid, sub, ...(event.plan && { plan: true as const }), ...(prev.parent ? {} : parentOf(event)), ...(event.model && { model: String(event.model) }), blocks: absorb(prev.blocks, incoming) };
      return { ...view, items };
    }
    case 'task': {
      let id = typeof event.toolUseId === 'string' ? event.toolUseId : '', base = view.tasks;
      if (!id) return view;
      // A finished subagent woken by SendMessage starts a task under that call but with the same task id: it is the original Agent call's again (events stored before the server renamed them too).
      const first = event.phase === 'start' && event.taskId ? Object.keys(base).find(key => key !== id && base[key].taskId === event.taskId) : undefined;
      if (first) base = { ...base, [id]: { alias: first } };
      id = base[id]?.alias ?? id;
      const prev = base[id] ?? {}, at = Number(event.at) || Date.now(), { kind: _k, phase, toolUseId: _t, seq: _s, at: _a, ...info } = event;
      // A new run clears what the last one ended with, so the card reads "running" again.
      const next: TaskInfo = { ...prev, ...info, ...(phase === 'start' && { startedAt: at, status: undefined, endedAt: undefined, report: '' }), ...(phase === 'end' && { endedAt: at, activity: '' }) };
      const tasks = { ...base, [id]: next };
      // Only background subagents get a marker: a foreground one's result is already right under its own card, and a shell/Monitor ends quietly (its chip just goes away).
      const ownsJob = (item: Item): item is AssistantItem => item.kind === 'assistant' && item.blocks.some(block => block.type === 'tool_use' && block.id === id && isJobTool(block, next));
      const owner = view.items.find(ownsJob) ?? view.activeTaskCalls?.find(ownsJob);
      const isJob = Boolean(owner);
      // A job a subagent started is that subagent's to hear about (its end answers the subagent, not the main thread), so only a main-thread job gets the rule.
      const mainJob = Boolean(owner) && !owner!.sub;
      // A shell/Monitor that ends by itself makes the CLI start a turn on its own: a rule says why that reply appears (one the user stopped stays quiet).
      if (phase === 'end' && mainJob && next.status !== 'stopped' && !view.items.some(item => item.kind === 'note' && item.key === `job-end-${id}`)) {
        const status = next.status === 'failed' || next.status === 'error' ? '실패' : '끝남';
        const message = `${next.description || '백그라운드 작업'} ${status}`;
        return append({ ...view, tasks }, { kind: 'note', key: `job-end-${id}`, text: `알림: ${message}`, tones: [{ value: '알림', color: 'var(--accent)', icon: 'notifications' }, { value: message, color: 'var(--fg)' }], fresh });
      }
      if (phase === 'end' && prev.background && !isJob && !view.items.some(item => item.kind === 'agent_end' && item.toolUseId === id && item.run === next.startedAt)) return append({ ...view, tasks }, { kind: 'agent_end', key, toolUseId: id, run: next.startedAt, fresh }); // one marker per run: a resumed agent ends again
      return { ...view, tasks };
    }
    case 'tool_result': {
      const value: ToolResultValue = { content: String(event.content ?? ''), isError: event.isError === true, ...(Number.isFinite(event.lazy?.size) && { lazy: { size: event.lazy.size, lines: Number(event.lazy.lines) || 0 } }), ...(Number.isFinite(event.ms) && { ms: event.ms }) };
      if (replayOwned.has(view.results)) { view.results[event.toolUseId] = value; return { ...view }; }
      return { ...view, results: { ...view.results, [event.toolUseId]: value } };
    }
    case 'shell': return reduceShell(view, event, key, fresh);
    case 'command_output': {
      const text = String(event.text ?? ''), isError = event.isError === true;
      // The CLI confirms a model switch itself; the line ADE writes (with the model's colour) already says so.
      if (!isError && /^Set model to /.test(text)) return view;
      // A command that printed nothing is not shown as an empty result: one line says it ran.
      if (!isError && !text.trim()) return append(view, { kind: 'command', key, text: ranLine(lastSlashName(view)), isError: false, fresh });
      return !isError && text.trim() && CHAT_FORMAT.has(lastSlashName(view)) ? append(view, { kind: 'info', key, text, fresh }) : append(view, { kind: 'command', key, text, isError, fresh });
    }
    case 'delta': {
      if (event.phase === 'start') {
        const messageId = String(event.messageId ?? `live-${view.items.length}`), sub = Boolean(event.parentToolUseId);
        return { ...view, live: { ...view.live, [messageId]: { sub, ...parentOf(event) } }, liveId: messageId, thinkingTokens: sub ? view.thinkingTokens : 0 };
      }
      if (event.phase === 'thinkingTokens') return { ...view, thinkingTokens: Number(event.tokens) || 0 };
      if (event.phase === 'compacting') return { ...view, compacting: event.active === true };
      if (!['text', 'thinking', 'tool', 'toolInput'].includes(event.phase)) return view;
      const messageId = String(event.messageId ?? view.liveId ?? 'live-0'), at = findAssistant(view.items, messageId);
      const base: AssistantItem = at >= 0 ? view.items[at] as AssistantItem
        : { kind: 'assistant', key: `m:${messageId}`, id: messageId, blocks: [], sub: view.live[messageId]?.sub ?? Boolean(event.parentToolUseId), ...(event.plan && { plan: true as const }), ...(view.live[messageId]?.parent ? { parent: view.live[messageId].parent } : parentOf(event)), fresh };
      const blocks = applyDelta(base.blocks, event);
      if (blocks === base.blocks) return view;
      if (view.thinkingTokens && !base.sub && event.phase !== 'thinking') view = { ...view, thinkingTokens: 0 };
      const item = { ...base, blocks };
      if (at < 0) return { ...append(view, item), liveId: messageId };
      const items = [...view.items]; items[at] = item;
      return { ...view, items, liveId: messageId };
    }
    case 'auto_denied': return typeof event.toolUseId === 'string' && typeof event.tool === 'string'
      ? { ...view, blocked: { ...view.blocked, [event.toolUseId]: { toolUseId: event.toolUseId, tool: event.tool, input: event.input && typeof event.input === 'object' ? event.input : {}, reason: String(event.reason ?? ''), rules: Array.isArray(event.rules) ? event.rules.filter((rule: unknown) => typeof rule === 'string') : typeof event.rule === 'string' ? [event.rule] : [] } } } : view;
    case 'denial_allow': {
      const blocked = { ...view.blocked };
      for (const id of Array.isArray(event.toolUseIds) ? event.toolUseIds : []) if (blocked[id]) { if (event.retry === false) blocked[id] = { ...blocked[id], allowed: true }; else delete blocked[id]; }
      return { ...view, blocked };
    }
    case 'approval': {
      if (event.phase === 'request') return { ...view, approvals: [...view.approvals.filter(item => item.requestId !== event.requestId), { requestId: event.requestId, tool: event.tool, input: event.input, toolUseId: event.toolUseId, questions: event.questions, suggestions: event.suggestions ?? [], ...(typeof event.exists === 'boolean' && { exists: event.exists }), ...(typeof event.mcp?.server === 'string' && typeof event.mcp?.tool === 'string' && { mcp: { server: event.mcp.server, tool: event.mcp.tool } }) }] };
      const answered = view.approvals.find(item => item.requestId === event.requestId);
      const denied = event.allow === false && answered?.toolUseId && !answered.questions?.length ? { denied: { ...view.denied, [answered.toolUseId]: true as const } } : {};
      return { ...view, ...denied, approvals: view.approvals.filter(item => item.requestId !== event.requestId) };
    }
    case 'result': {
      let results = view.results;
      if (event.status === 'interrupted' || event.status === 'failed') {
        const text = event.status === 'interrupted' ? '응답을 중단했습니다.' : '응답에 실패했습니다.';
        for (const item of view.items) if (item.kind === 'assistant') for (const block of item.blocks) if (block.type === 'tool_use' && !results[block.id]) { if (results === view.results && !replayOwned.has(results)) results = { ...results }; results[block.id] = { content: text, isError: true }; }
      }
      view = { ...view, items: settleItems(view.items), results, compacting: false, live: {}, liveId: null, thinkingTokens: 0 };
      if (event.status === 'interrupted') return { ...append(stampDone(view, event), { kind: 'note', key, text: '응답을 중단했습니다.', fresh }), approvals: [] };
      if (event.status === 'failed') {
        // The CLI also says the failure as a synthetic reply in the same words ("Invalid API key · …"); the error card says it once.
        const last = view.items[view.items.length - 1], said = String(event.text ?? '').trim();
        if (said && last?.kind === 'assistant' && !last.sub && !last.done && last.blocks.length === 1 && last.blocks[0].type === 'text' && last.blocks[0].text.trim() === said) view = { ...view, items: view.items.slice(0, -1) };
        view = stampDone(view, event);
        // Codex says it once as an error and once more as the turn's end (with the plan limit's line in between when that is why).
        const before = view.items.slice(-4).reverse().find(item => !item.key.startsWith('limit:'));
        if (said && before?.kind === 'error' && before.message.trim() === said) return view;
        return append(view, { kind: 'error', key, message: event.text || '응답에 실패했습니다.', fresh });
      }
      return commandFallback(stampDone(view, event), event, key);
    }
    case 'error': return { ...append(view, { kind: 'error', key, message: String(event.message ?? '오류'), recoverable: event.recoverable === true, fresh }), state: { ...view.state, error: String(event.message ?? '오류'), recoverable: event.recoverable === true || view.state.recoverable } };
    // The agent changed its own permission mode (EnterPlanMode, ...): a line says so, in the words and colour of the line a user's own switch gets.
    case 'settings': {
      if (event.by !== 'agent') return view;
      if (typeof event.model === 'string') {
        const name = shortModel(event.model), why = event.reason === 'highRiskCyberActivity' ? ', 보안 정책' : '';
        return append(view, { kind: 'note', key, text: `${name} 모델로 자동 전환되었습니다.${why}`, tones: [{ value: name, color: modelColor(event.model) ?? 'var(--fg)' }], fresh });
      }
      if (typeof event.permissionMode !== 'string') return view;
      const mode = event.permissionMode, label = `${permissionLabel(mode, view.state.agent)} 모드`;
      return append(view, { kind: 'note', key, text: `AI가 ${label}로 변경했습니다.`, tones: [{ value: label, color: permissionModeColor(mode), icon: modeIcons[mode] ?? 'tune' }], fresh });
    }
    // The agent moved the session into a worktree or back out: file paths and the branch it works on differ from here on.
    // Also the user's own moves, commits, merges and the worktree let go (chat-worktree.ts).
    case 'worktree': {
      // The setup question is a card of its own (ChatWorktree.tsx WorktreeSetupCard); its answer settles that card.
      if (event.phase === 'setup-ask' && typeof event.requestId === 'string') return append(view, { kind: 'worktree_setup', key, requestId: event.requestId, commands: Array.isArray(event.commands) ? event.commands.map(String) : [], file: String(event.file ?? ''), ...(event.changed === true && { changed: true }), fresh });
      if (event.phase === 'setup-answer') return { ...view, items: view.items.map(item => item.kind === 'worktree_setup' && item.requestId === event.requestId ? { ...item, answer: String(event.choice ?? 'skip'), fresh: false } : item) };
      const line = worktreeLine(event); return line ? append(view, { kind: 'note', key, ...line, fresh }) : view;
    }
    case 'limit': {
      // The CLI reports again whenever the rounded share moves, so one window keeps one line that follows the latest reading (not a new line per percent, and not the first reading for good).
      const line = limitLine(event), id = `limit:${event.limit}:${event.status}:${event.resetsAt}:${event.overage}`, at = view.items.findIndex(item => item.key === id);
      if (at < 0) return append(view, { kind: 'note', key: id, ...line, fresh });
      const old = view.items[at];
      if (old.kind === 'note' && old.text === line.text) return view;
      return { ...view, items: view.items.map((item, index) => index === at ? { ...item, ...line, key: id } as Item : item) };
    }
    // A limit stopped the chat: a line in the style of the compact divider, the rule named in it.
    case 'limit_stop': { const rule = String(event.rule ?? ''); return append(view, { kind: 'note', key, text: `제한 규칙(${rule})에 따라 중지되었습니다`, tones: [{ value: rule, color: 'var(--warn)' }], fresh }); }
    // 자동 계획 / 계획서 전달: the plan was decided without a card, so this line is the record: what happened, when, and the plan itself.
    case 'plan_flow': {
      const plan = String(event.plan ?? '').trim();
      if (!plan || (event.phase !== 'auto' && event.phase !== 'handoff')) return view;
      const target = event.target && typeof event.target === 'object' && typeof event.target.model === 'string' ? event.target as PlanHandoff : undefined;
      return append(view, { kind: 'plan_flow', key, phase: event.phase, plan, ...(Number.isFinite(event.at) && { at: Number(event.at) }), ...(typeof event.mode === 'string' && { mode: event.mode }), ...(target && { target }), ...(typeof event.chatId === 'string' && { chatId: event.chatId }), fresh });
    }
    case 'compact': return append(view, { kind: 'compact', key, trigger: event.trigger === 'auto' || event.trigger === 'idle' ? event.trigger : 'manual', preTokens: Number.isFinite(event.preTokens) ? event.preTokens : null, postTokens: Number.isFinite(event.postTokens) ? event.postTokens : null, fresh });
    case 'divider': {
      // The chat went on with an account of another tool (server chat-cross.js): one conversation, with a line where the tool changed.
      if (event.reason === 'swap' && typeof event.agent === 'string') return { ...append({ ...view, items: settleItems(view.items) }, { kind: 'note', key, text: String(event.text ?? ''), tones: event.agent === 'claude' || event.agent === 'codex' ? [{ value: event.agent === 'codex' ? 'Codex' : 'Claude', color: 'var(--fg)', icon: event.agent }] : [], fresh }), blocked: {}, live: {}, liveId: null, approvals: [], steers: [], thinkingTokens: 0 };
      // ADE started the orchestrator's next CLI session itself (orchestration/thin.js): the conversation on screen goes on, with a line where it happened.
      if (event.reason === 'swap') return { ...append({ ...view, items: settleItems(view.items) }, { kind: 'note', key, text: 'ADE가 이 대화의 세션을 가볍게 새로 시작했습니다. 대화는 그대로 이어지고, 진행 상황은 ADE의 기록으로 다시 채웁니다.', tones: [{ value: '세션 교체', color: 'var(--accent)', icon: 'history' }], fresh }), blocked: {}, live: {}, liveId: null, approvals: [], steers: [], thinkingTokens: 0 };
      const drawn = view.items.some(item => item.kind === 'divider' && item.pending);
      return refreshViewTitle({ ...append({ ...view, items: settleItems(drawn ? view.items.filter(item => !(item.kind === 'divider' && item.pending)) : view.items) }, { kind: 'divider', key, fresh: fresh && !drawn }), blocked: {}, live: {}, liveId: null, approvals: [], steers: [], thinkingTokens: 0 }, {});
    }
    // A steering message waits below the running reply until the turn takes it in. The applied message remains in the transcript.
    case 'steer': {
      // The drawn steer gives way by its client id; an event that lost the id on the way (an older PC, a filtered remote link) takes the oldest drawn one with the same text.
      const byId = view.steers.some(item => item.pending && item.uuid === event.clientMessageId), sameText = !event.clientMessageId && !byId && event.phase === 'queued' ? view.steers.findIndex(item => item.pending && item.text === String(event.text ?? '')) : -1;
      const rest = view.steers.filter((item, at) => item.uuid !== event.uuid && !(item.pending && item.uuid === event.clientMessageId) && at !== sameText);
      if (event.phase === 'queued') return { ...view, steers: [...rest, { uuid: String(event.uuid), text: String(event.text ?? ''), images: Number(event.images) || 0, previews: previewsOf(event), ...(typeof event.held === 'string' && event.held && { held: event.held }) }] };
      if (event.phase === 'applied') return { ...append(view, { kind: 'user', key, text: String(event.text ?? ''), images: Number(event.images) || 0, previews: previewsOf(event), shells: Number(event.shells) || undefined, ...(event.noRecall === true && { noRecall: true as const }), fresh }), steers: rest };
      return { ...view, steers: rest };
    }
    // What `chat/blocks` returned for an opened process (made by the page, never stored): the messages' blocks with their tools and thinking filled in.
    case 'fill': {
      const byId = new Map<string, Block[]>();
      for (const stored of Array.isArray(event.events) ? event.events : []) if (stored?.kind === 'message' && Array.isArray(stored.blocks)) byId.set(String(stored.id), [...(byId.get(String(stored.id)) ?? []), ...stored.blocks]);
      if (!byId.size) return view;
      return { ...view, items: view.items.map(item => item.kind === 'assistant' && byId.has(item.id) ? { ...item, blocks: absorb([], byId.get(item.id)!) } : item) };
    }
    // Files changed during a turn and a file restore (chat-snapshots.js on the server, turn-changes.ts here).
    case 'turn_changes': return attachTurnChanges(view, event);
    case 'file_rewind': return applyFileRewind(view, event, key, fresh);
    // Rewind: everything after that assistant message is gone (a replayed transcript lands on the same view).
    case 'rewind': {
      const at = view.items.findIndex(item => item.kind === 'assistant' && item.uuid === event.uuid);
      return at < 0 ? view : { ...view, items: [...settleItems(view.items.slice(0, at + 1)), { kind: 'note', key, text: event.files ? '여기까지 되돌렸습니다. 이후 대화는 이어지지 않습니다.' : '여기까지 되돌렸습니다. 이후 대화는 이어지지 않습니다. 에이전트가 이미 바꾼 파일은 그대로입니다.', fresh }], live: {}, liveId: null, approvals: [], thinkingTokens: 0 };
    }
    default: return view;
  }
}

// Older turns a device that saves data fetched as it scrolled up (`chat/history`): their items go in front of the view's, their results and
// tasks join the view's. Pages are whole turns, so no message is split between two of them.
export function prependPage(view: ChatView, page: { events?: any[] }): ChatView {
  const older = fromReplay({ events: page.events ?? [] }), known = new Set(view.items.map(item => item.key));
  return { ...view, items: [...older.items.filter(item => !known.has(item.key)), ...view.items],
    results: { ...older.results, ...view.results }, tasks: { ...older.tasks, ...view.tasks } };
}

// Rebuilds a view from `chat/open`'s replay: stored events in order, then the server's current state and pending approvals.
// While a replay runs, its results map belongs to the replay alone and is filled in place: copying it for every result made opening a long chat quadratic.
const replayOwned = new WeakSet<object>();
export function fromReplay(replay: { events?: any[]; activeTaskEvents?: any[]; seq?: number; state?: ChatState; approvals?: any[] }): ChatView {
  let view = emptyView();
  if (replay.activeTaskEvents?.length) {
    const context = replay.activeTaskEvents.reduce(reduce, emptyView());
    view = { ...view, tasks: context.tasks, activeTaskCalls: context.items.filter((item: Item): item is AssistantItem => item.kind === 'assistant') };
  }
  replayOwned.add(view.results); replayOwned.add(view.items);
  for (const event of replay.events ?? []) view = reduce(view, event);
  view = { ...view, items: [...view.items], results: { ...view.results } };
  // A request the log still holds as waiting that the server no longer has: the app (or its server) ended while the agent waited, and the agent's process with it.
  // Without a line the thread just stops after the request, with no card to answer.
  for (const lost of view.approvals.filter(item => !(replay.approvals ?? []).some(live => live.requestId === item.requestId)))
    view = append(view, { kind: 'note', key: `approval-lost-${lost.requestId}`, text: `${lost.tool === 'ExitPlanMode' ? '계획 승인' : lost.tool === 'AskUserQuestion' ? '질문 답변' : `${lost.tool} 실행 승인`}을 기다리던 중 앱이 종료되어 요청이 사라졌습니다. 에이전트에게 다시 요청해 주세요.`, fresh: false });
  return { ...view, seq: Math.max(view.seq, replay.seq ?? 0), state: replay.state ?? view.state, ready: true,
    approvals: (replay.approvals ?? []).map(item => ({ requestId: item.requestId, tool: item.tool, input: item.input, toolUseId: item.toolUseId, questions: item.questions, suggestions: item.suggestions ?? [] })) };
}


// ---- numbers shown in the status line ----
// The CLI reports the real window on each result's modelUsage. Until that arrives, the model catalog's max input
// tokens is the window (Sonnet 5.5 is 1M with no [1m] suffix). A [1m] id is 1M when the catalog has no row.
// With no catalog row at all (a restored chat before the catalog arrives), a model line that defaults to 1M (Fable 5+, Opus 4.7+, Sonnet 5+, Haiku 5.5+) is 1M too; anything else is 200k.
// An alias ("opus") has no catalog row of its own: the family's first (newest) row stands in, as on the server.
type CatalogRow = { id: string; family?: string; window?: number };
const defaultsTo1m = (model: string) => {
  const match = /(mythos|fable|opus|sonnet|haiku)-(\d+(?:-\d+)?)/i.exec(model);
  if (!match) return false;
  const family = match[1].toLowerCase(), version = modelVersion(match[2].replace('-', '.'));
  return family === 'fable' || family === 'mythos' ? versionAtLeast(version, [5]) : family === 'opus' ? versionAtLeast(version, [4, 7]) : family === 'sonnet' ? versionAtLeast(version, [5]) : versionAtLeast(version, [5, 5]);
};
export const contextWindow = (model: string | null, reported?: number | null, catalog?: CatalogRow[]) =>
  reported || (model && /\[1m\]|-1m\b/i.test(model) ? 1_000_000 : (catalog?.find(item => item.id === model) ?? catalog?.find(item => item.family === model))?.window)
  || (model && defaultsTo1m(model) ? 1_000_000 : 0) || 200_000;
export type ContextGauge = { percent: number; used: number; basis: number; max: number; autoCompact: boolean };
export const contextGauge = (state: Pick<ChatState, 'contextTokens' | 'model' | 'autoCompact'> & { contextWindow?: number | null; capabilities?: { catalog?: CatalogRow[] } }): ContextGauge => {
  const max = contextWindow(state.model, state.contextWindow, state.capabilities?.catalog);
  const compact = state.autoCompact && state.autoCompact.window > 0 && state.autoCompact.window < max ? state.autoCompact : null;
  const basis = compact?.window ?? max;
  // Not capped: a gauge stuck at 100% hid that the context had already outgrown the window.
  const used = state.contextTokens ?? 0;
  return { percent: Math.round(used * 100 / basis), used, basis, max, autoCompact: Boolean(compact) };
};
export const contextPercent = (state: Parameters<typeof contextGauge>[0]) => contextGauge(state).percent;
// Each model family has its own color (CSS variables --model-*, defined per theme in style.css); unknown models stay uncolored.
export const modelFamilies = ['mythos', 'fable', 'opus', 'sonnet', 'haiku', 'astra', 'sol', 'terra', 'luna'];
export const modelFamily = (model: string | null | undefined) => (model && /(?:^|[^a-z])(mythos|fable|opus|sonnet|haiku|astra|sol|terra|luna)(?![a-z])/i.exec(model)?.[1].toLowerCase()) || undefined;
export const modelColor = (model: string | null | undefined) => {
  const family = modelFamily(model);
  return family ? `var(--model-${family})` : undefined;
};
// Grok's own models (and its Auto) are First Party, the rest of its catalog Third Party.
export function modelProvider(model: string | null | undefined) {
  if (!model) return undefined;
  const providers = [
    ['anthropic', 'Anthropic', /(?:^|[^a-z])(?:claude|mythos|fable|opus|sonnet|haiku)(?![a-z])/i],
    ['openai', 'OpenAI', /(?:^|[^a-z])(?:openai|gpt|codex|o[134]|astra|sol|terra|luna)(?![a-z])/i],
    ['google', 'Google', /(?:^|[^a-z])(?:google|gemini)(?![a-z])/i],
    ['xai', 'xAI', /(?:^|[^a-z])(?:xai|grok|auto)(?![a-z])/i],
    ['deepseek', 'DeepSeek', /(?:^|[^a-z])deepseek(?![a-z])/i],
    ['moonshot', 'Moonshot', /(?:^|[^a-z])(?:moonshot|kimi)(?![a-z])/i],
    ['alibaba', 'Alibaba', /(?:^|[^a-z])(?:alibaba|qwen)(?![a-z])/i],
    ['zai', 'Z.ai', /(?:^|[^a-z])(?:glm|zai)(?![a-z])/i],
    ['meta', 'Meta', /(?:^|[^a-z])(?:muse|llama)(?![a-z])/i],
    ['mistral', 'Mistral', /(?:^|[^a-z])(?:mistral|codestral|devstral)(?![a-z])/i],
    ['nvidia', 'NVIDIA', /(?:^|[^a-z])(?:nvidia|nemotron)(?![a-z])/i],
    ['minimax', 'MiniMax', /(?:^|[^a-z])minimax(?![a-z])/i],
  ] as const;
  const provider = providers.find(([, , pattern]) => pattern.test(model));
  return provider ? { id: provider[0], name: provider[1], party: provider[0] === 'xai' ? 'First Party' : 'Third Party' } : undefined;
}
export function modelAppearance(model: string | null | undefined, agent?: string) {
  const provider = modelProvider(model);
  return isAcpAgent(agent) ? { color: provider ? `var(--provider-${provider.id})` : undefined,
    hint: provider ? `${provider.party}, ${provider.name}` : 'Provider 미확인' }
    : { color: modelColor(model), hint: undefined };
}
// Keep parameterized IDs for requests; names are only for display.
export function modelDisplayName(model: string | null | undefined): string {
  if (!model) return '모델 미정';
  const names: Record<string, string> = { claude: 'Claude', gpt: 'GPT', glm: 'GLM', grok: 'Grok', composer: 'Composer', gemini: 'Gemini',
    muse: 'Muse', deepseek: 'DeepSeek', kimi: 'Kimi', qwen: 'Qwen', minimax: 'MiniMax', auto: 'Auto', smart: 'Smart',
    opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fable: 'Fable', mythos: 'Mythos', codex: 'Codex', astra: 'Astra', sol: 'Sol', terra: 'Terra', luna: 'Luna' };
  return model.replace(/\[.*\]$/, '').trim().replace(/(\d{1,2})-(?=\d{1,2}(?:-|$))/g, '$1.')
    .split(/[-\s]+/).map(part => names[part.toLowerCase()] ?? (/^[a-z]/i.test(part) ? part[0].toUpperCase() + part.slice(1) : part)).join(' ');
}
export const displayModel = (model: string | null | undefined, agent?: string) => isAcpAgent(agent) ? modelDisplayName(model) : shortModel(model ?? null);
export function acpModelGroups(rows: ModelRow[], party: string, query = '') {
  const groups = new Map<string, ModelRow[]>();
  for (const row of rows) {
    const provider = modelProvider(row.id);
    if ((provider?.party ?? 'Third Party') !== party) continue;
    const name = provider?.name ?? '기타 Provider';
    const label = modelDisplayName(row.label);
    if (!`${name} ${row.id} ${label}`.toLowerCase().includes(query.trim().toLowerCase())) continue;
    groups.set(name, [...(groups.get(name) ?? []), { ...row, label }]);
  }
  const family = (row: ModelRow) => row.label.toLowerCase().split(' ').find(part => FAMILY_ORDER.includes(part)) ?? '';
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([provider, models]) => ({ provider, models: models.sort((a, b) =>
    familyRank(family(a)) - familyRank(family(b)) || a.label.replace(/\d.*$/, '').localeCompare(b.label.replace(/\d.*$/, '')) || compareVersion(modelVersion(a.label), modelVersion(b.label)) || a.label.localeCompare(b.label)) }));
}
// ---- the model list ----
export type CatalogModel = { id: string; name: string; family: string; window: number; main: boolean; efforts?: string[]; images?: boolean };
export type ModelRow = { value: string; label: string; family: string; id: string; oneM: boolean; main: boolean; version: number[]; cvp: boolean };
const ALIASES = ['opus', 'sonnet', 'haiku'], FAMILY_ORDER = ['mythos', 'fable', 'opus', 'sonnet', 'haiku'];
export const modelVersion = (name: string) => (/(\d+(?:\.\d+)*)/.exec(name)?.[1] ?? '0').split('.').map(Number);
const compareVersion = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const diff = (b[i] ?? 0) - (a[i] ?? 0); if (diff) return diff; } return 0; };
const familyRank = (family: string) => { const at = FAMILY_ORDER.indexOf(family); return at < 0 ? FAMILY_ORDER.length : at; };
const CODEX_FAMILY_ORDER = ['astra', 'sol', 'terra', 'luna', 'other'];
const codexFamily = (row: ModelRow) => /(?:^|[^a-z])(astra|sol|terra|luna)(?![a-z])/i.exec(`${row.id} ${row.label}`)?.[1].toLowerCase() ?? 'other';
const codexFamilyRank = (row: ModelRow) => CODEX_FAMILY_ORDER.indexOf(codexFamily(row));
const versionAtLeast = (version: number[], min: number[]) => compareVersion(min, version) >= 0;
const versionBelow = (version: number[], max: number[]) => compareVersion(version, max) > 0;
// Opus 4.6 / Sonnet 4.x (before 5) still need `--model …[1m]` for 1M; newer lines default to 1M (Fable 5+, Opus 4.7+, Sonnet 5+, Haiku 5.5). Older families do not support 1M.
export function needsExplicit1mRow(family: string, version: number[]): boolean {
  if (family === 'opus') return versionAtLeast(version, [4, 6]) && versionBelow(version, [4, 7]);
  if (family === 'sonnet') return versionAtLeast(version, [4, 6]) && versionBelow(version, [5, 0]);
  return false;
}
// CVP (Cyber Verification Program): Anthropic documents no API or model-list field that says an account is enrolled (only the Verification Portal / Console settings show it),
// so the one observable sign is the account's own model list offering a Mythos model, which only CVP-enrolled accounts reach. Only then the models CVP covers
// (every Mythos, Opus and Sonnet from 5.5 on; Anthropic's CVP pages, checked 2026-12-07) carry the CVP tag. Rows from other providers have no `family`, so they never match.
export const cvpActive = (catalog: CatalogModel[]) => catalog.some(model => model.family === 'mythos');
const cvpCovered = (family: string, version: number[]) => family === 'mythos' || ((family === 'opus' || family === 'sonnet') && versionAtLeast(version, [5, 5]));
// Mythos sits above Fable, Fable above the rest.
const topRank = (family: string) => family === 'mythos' ? 0 : family === 'fable' ? 1 : 2;
// One row per model, plus a "(1M)" row right behind Opus/Sonnet only when `[1m]` is still required (so Opus sits with Opus). Rows are grouped by family (Mythos, Fable, Opus,
// Sonnet, Haiku), newest version first inside a family (5.6 before 5.5), then the plain row before its 1M row; providers without a family keep newest version first. A row's value is what `--model` gets: always the
// full id. Not the alias even when it points at this model: the aliases come from the catalog file, and a CLI started before its own update resolves `opus` to the
// older model (Opus 5.5 under 2.1.353 while the catalog already said 5.6), so the pick quietly fell back.
export function modelRows(catalog: CatalogModel[], _aliases: Record<string, string> = {}): ModelRow[] {
  const cvp = cvpActive(catalog);
  const rows = catalog.flatMap(model => {
    const value = model.id, label = modelDisplayName(model.name);
    const version = modelVersion(model.name);
    const base: ModelRow = { value, label, family: model.family, id: model.id, oneM: false, main: model.main, version, cvp: cvp && cvpCovered(model.family, version) };
    return needsExplicit1mRow(model.family, version) ? [base, { ...base, value: `${value}[1m]`, label: `${label} (1M)`, oneM: true }] : [base];
  });
  return rows.sort((a, b) => topRank(a.family) - topRank(b.family) || familyRank(a.family) - familyRank(b.family) || a.family.localeCompare(b.family) || compareVersion(a.version, b.version) || codexFamilyRank(a) - codexFamilyRank(b) || Number(a.oneM) - Number(b.oneM));
}
// Until the CLI answers (or when it has no list), the three aliases and Fable stand in for the Claude models.
export const baseCatalog = (aliases: Record<string, string> = {}): CatalogModel[] => [
  ...['opus', 'sonnet', 'haiku'].map(alias => ({ id: aliases[alias] ?? alias, name: aliases[alias] ? shortModel(aliases[alias]) : alias[0].toUpperCase() + alias.slice(1), family: alias, window: 1_000_000, main: true })),
  { id: 'claude-fable-5-2', name: 'Fable 5.2', family: 'fable', window: 1_000_000, main: true }];
const rowNewestFirst = (a: ModelRow, b: ModelRow) => compareVersion(a.version, b.version) || familyRank(a.family) - familyRank(b.family) || Number(a.oneM) - Number(b.oneM) || a.label.localeCompare(b.label);
const pickTopPerGroup = (rows: ModelRow[], group: (row: ModelRow) => string, keepAll?: (row: ModelRow) => boolean) => {
  const fixed: ModelRow[] = [], groups = new Map<string, ModelRow[]>();
  for (const row of rows) {
    if (keepAll?.(row)) { fixed.push(row); continue; }
    const key = group(row); groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...fixed, ...[...groups.values()].map(group => group.sort(rowNewestFirst)[0])];
};
// The CLI lists the previous release of a family as `main` too (Opus 5.5 beside 5.6), so only the newest version of each family stays pinned; older ones are the user's choice.
const newestPerFamily = (rows: ModelRow[]) => {
  const best = new Map<string, number[]>();
  for (const row of rows) { const top = best.get(row.family); if (!top || compareVersion(row.version, top) < 0) best.set(row.family, row.version); }
  return rows.filter(row => compareVersion(row.version, best.get(row.family)!) === 0);
};
// Quick menu: Claude keeps CLI `main` rows; Codex one top model per family; Grok Build one top per provider plus every xAI model.
export function modelQuickDefaults(rows: ModelRow[], agent: ChatAgent): ModelRow[] {
  if (agent === 'claude') return newestPerFamily(rows.filter(row => row.main));
  if (agent === 'codex') return pickTopPerGroup(rows, codexFamily);
  return pickTopPerGroup(rows, row => modelProvider(row.id)?.id ?? 'other', row => modelProvider(row.id)?.id === 'xai');
}
export function modelQuickRows(rows: ModelRow[], agent: ChatAgent, pins: string[] = []): ModelRow[] {
  const byValue = new Map(rows.map(row => [row.value, row])), defaults = modelQuickDefaults(rows, agent), seen = new Set<string>();
  const push = (list: ModelRow[]) => list.filter(row => { if (seen.has(row.value)) return false; seen.add(row.value); return true; });
  const order = new Map(rows.map((row, index) => [row.value, index]));
  return push([...defaults, ...pins.map(value => byValue.get(value)).filter((row): row is ModelRow => Boolean(row))])
    .sort((a, b) => (order.get(a.value) ?? 0) - (order.get(b.value) ?? 0));
}
// The row a model belongs to. Rows carry full ids, so an alias picked earlier (a chat, the default model or a pin saved as `opus`) is shown as the id it resolves to.
export function modelValue(model: string | null, aliases: Record<string, string>): string {
  if (!model) return '';
  const one = /\[1m\]$/i.test(model), base = model.replace(/\[1m\]$/i, ''), alias = base.toLowerCase();
  return `${(ALIASES.includes(alias) && aliases[alias]) || base}${one ? '[1m]' : ''}`;
}
// The menu row a chat is on: the model it has, else the one its CLI starts with. '' while neither is known (the button then says so): the first row of the menu
// (Fable) used to stand there, as if somebody had chosen it.
export const modelOnMenu = (models: (string | null | undefined)[], rows: string[], aliases: Record<string, string>): string =>
  models.map(model => modelValue(model ?? null, aliases)).find(value => value && rows.includes(value)) ?? '';
export const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
// `extra-high` is the same step as `xhigh`; Thinking is a separate switch and must not be treated as Effort.
export const effortLevel = (value: string | null | undefined) => {
  const level = (value ?? '').toLowerCase().replace(/[\s_]+/g, '-');
  return level === 'extra-high' || level === 'x-high' ? 'xhigh' : level;
};
export const isAcpEffort = (option: { id: string }) => /^(effort|reasoning|reasoning_effort)$/i.test(option.id);
export const isAcpMax = (option: { id: string }) => /^max([_-]?mode)?$/i.test(option.id);
export const isAcpSwitch = (option: { id: string; options: { value: string }[] }) => !isAcpEffort(option) && !isAcpMax(option) && option.options.length === 2 && option.options.every(item => item.value === 'true' || item.value === 'false');
const contextRank = (value: string) => { const match = /^(\d+(?:\.\d+)?)([km])$/i.exec(value.trim()); return match ? Number(match[1]) * (match[2].toLowerCase() === 'm' ? 1_000_000 : 1_000) : 0; };
export const parseContextSetting = (value: string | null | undefined) => contextRank((value ?? '').trim());
// Claude reports from the first turn; Codex/Grok Build only after usage_update or a known window from config.
export const contextReported = (state: Pick<ChatState, 'agent' | 'contextTokens' | 'contextWindow'>) =>
  state.contextTokens !== null && (state.agent === 'claude' || state.contextTokens > 0 || (state.contextWindow ?? 0) > 0);
export const contextPendingText = '다음 응답에서 컨텍스트가 갱신됩니다';
// The largest advertised context window is what MAX selects. ACP has no separate max-mode flag.
export function contextEnds(option: { options: { value: string }[] }) {
  const ranked = option.options.map(item => ({ value: item.value, rank: contextRank(item.value) })).filter(item => item.rank > 0).sort((a, b) => a.rank - b.rank);
  return ranked.length < 2 || ranked[0].rank === ranked[ranked.length - 1].rank ? null : { off: ranked[0].value, on: ranked[ranked.length - 1].value };
}
export const acpSettingName = (option: { id: string; name: string }) => ({ context: '컨텍스트', optimize_for: '최적화' } as Record<string, string>)[option.id] ?? option.name;
export const maxOnValue = (option: { options: { value: string }[] }) => option.options.find(item => /^(true|on|max)$/i.test(item.value))?.value ?? option.options.at(-1)?.value ?? '';
export const maxOffValue = (option: { options: { value: string }[] }) => option.options.find(item => item.value !== maxOnValue(option))?.value ?? option.options[0]?.value ?? '';
export const maxSelected = (option: { currentValue: string; options: { value: string }[] }) => option.currentValue === maxOnValue(option);
// Effort level -> color + glyph, cool and calm at the bottom, hot at the top. The two highest levels get rising particles (EffortSparks in ChatPane.tsx).
export const effortStyle: Record<string, { color: string; icon?: string; bars?: number }> = {
  none: { color: '#8b93a0', icon: 'remove' }, minimal: { color: '#7fb8a4', bars: 1 },
  low: { color: '#5ec9a0', bars: 1 }, medium: { color: '#6fa8f0', bars: 2 },
  high: { color: '#b58cf0', bars: 3 }, xhigh: { color: '#f0a04b', bars: 4 },
  max: { color: '#f2566e', icon: 'local_fire_department' }, ultra: { color: '#f2566e', icon: 'local_fire_department' },
  persistent: { color: '#7c9cff', icon: 'all_inclusive' }
};
export const effortLabels: Record<string, string> = { low: '낮음', medium: '보통', high: '높음', xhigh: '매우 높음', max: '최대', minimal: '최소', none: '없음', ultra: '최상', persistent: '지속' };
export const effortLabel = (value: string) => effortLabels[value] ?? effortLabels[effortLevel(value)] ?? value;
// "claude-sonnet-5-5" -> "Sonnet 5.5", "opus[1m]" -> "Opus (1M)"; ids that do not look like that are shown trimmed.
export function shortModel(model: string | null): string {
  if (!model) return '모델 미정';
  const million = /\[1m\]$/i.test(model) ? ' (1M)' : '';
  const gpt = /^gpt-(\d+(?:\.\d+)?)-(astra|sol|terra|luna)(?=$|[\[-])/i.exec(model);
  if (gpt) return `GPT ${gpt[1]} ${gpt[2][0].toUpperCase()}${gpt[2].slice(1).toLowerCase()}${million}`;
  if (/^gpt-\d/i.test(model)) return modelDisplayName(model) + million; // gpt-6, gpt-6.1-codex …: no codename, still not shown raw
  const match = /(?:^|[^a-z])(mythos|fable|opus|sonnet|haiku|astra|sol|terra|luna)(?:-(\d{1,2})(?!\d)(?:-(\d{1,2})(?!\d))?)?/i.exec(model);
  if (!match) return model.replace(/^claude-/, '').replace(/-\d{8}$/, '').replace(/\[1m\]$/i, '') + million;
  return `${match[1][0].toUpperCase()}${match[1].slice(1).toLowerCase()}${match[2] ? ` ${match[2]}${match[3] ? `.${match[3]}` : ''}` : ''}${million}`;
}
export function compact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 100_000 ? 0 : 1).replace(/\.0$/, '')}k`;
  return String(value);
}
export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds >= 3600 ? `${Math.floor(seconds / 3600)}시간 ${Math.floor(seconds % 3600 / 60)}분 ${seconds % 60}초` : seconds >= 60 ? `${Math.floor(seconds / 60)}분 ${seconds % 60}초` : `${seconds}초`;
}
/** duration() for a card's elapsed time: under a second it is ms ("420ms"), so a quick agent does not read "0초". */
export const briefDuration = (ms: number) => ms < 1000 ? `${Math.max(0, Math.round(ms))}ms` : duration(ms);
// `seven_day_overage_included` is the CLI's own Fable window (its label table reads "Fable limit"), not the account's weekly one (`seven_day`).
const limitNames: Record<string, string> = { five_hour: '5시간', seven_day: '주간', seven_day_opus: '주간 Opus', seven_day_sonnet: '주간 Sonnet', seven_day_overage_included: 'Fable', overage: '추가 사용량' };
// moving: the work goes on with another account in a moment (after its background tasks). all: every account the chat may use is used up; resetsAt is the first to have room again.
export type LimitWait = { limit: string | null; resetsAt: number; on: boolean; moving?: boolean; all?: boolean };
export const limitName = (limit?: string | null) => `${limitNames[limit ?? ''] ?? '사용'} 한도`;
export const dayClock = (at: Date) => `${at.toDateString() === new Date().toDateString() ? '' : `${at.getMonth() + 1}/${at.getDate()} `}${at.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
// A plan limit the CLI warned about or hit: which one, how far, and when it starts over (a time of day, with the date when it is not today).
// `utilization` is the CLI's own reading (a 0-1 fraction of the window, from the anthropic-ratelimit-unified-*-utilization header). `threshold` is only the warning line it
// has passed (0.9, 0.75 ...), so without a reading the line says "at least that much" instead of passing the line off as the usage. `at` is when the CLI reported it.
export function limitLine(event: { status?: string; limit?: string | null; utilization?: number | null; threshold?: number | null; resetsAt?: number | null; overage?: boolean; at?: number | null }): { text: string; tones: Tone[] } {
  const name = limitName(event.limit), hit = event.status === 'rejected';
  const reading = typeof event.utilization === 'number' && Number.isFinite(event.utilization) ? `${Math.round(event.utilization * 100)}%를 사용했습니다` : typeof event.threshold === 'number' && Number.isFinite(event.threshold) ? `${Math.round(event.threshold * 100)}% 이상 사용했습니다` : '대부분을 사용했습니다';
  const seen = !hit && typeof event.at === 'number' && event.at > 0 && typeof event.utilization === 'number' ? `, ${dayClock(new Date(event.at))} 기준` : '';
  const at = event.resetsAt ? new Date(event.resetsAt * 1000) : null, when = at ? `, ${dayClock(at)}에 초기화` : '';
  const text = hit ? `${name}에 도달했습니다${event.overage ? ', 추가 사용량으로 이어서 진행합니다' : ''}${when}` : `${name}의 ${reading}${seen}${when}`;
  return { text, tones: [{ value: name, color: hit ? 'var(--del)' : 'var(--warn)', icon: 'speed' }] };
}
export const permissionLabels: Record<string, string> = { default: '기본', acceptEdits: '편집 허용', plan: '계획', auto: '자동', bypassPermissions: 'Bypass', ask: '질문' };
// An ACP agent's default mode is the Agent mode (ACP id `agent`, stored as `default`). Claude and Codex keep "기본".
const acpPermissionLabels: Record<string, string> = { default: '에이전트' };
export const permissionLabel = (mode: string, agent?: string) => (isAcpAgent(agent) ? acpPermissionLabels[mode] : undefined) ?? permissionLabels[mode] ?? mode;
// 설정 › 채팅 › 권한 모드: which modes the picker offers, per Provider. Plan, Auto (the ACP agent mode), Bypass and Ask (ACP only) always stay; only these can be hidden.
// The mode a chat is in is always listed, so the picker never shows a value it cannot name.
export const hideableModes = (agent?: string) => isAcpAgent(agent) ? [] : ['default', 'acceptEdits'];
// The simplified picker (설정 › AI 도구 › Claude·Codex › 모드 간소화, on by default): Auto, Plan, Bypass in that order. Grok Build has no Auto mode,
// so it always lists Agent, Ask, Plan (its ACP offers exactly these three).
export const simpleModeOrder = (agent?: string) => isAcpAgent(agent) ? ['default', 'ask', 'plan'] : ['auto', 'plan', 'bypassPermissions'];
export const shownModes = (offered: string[], agent: string | undefined, off: readonly string[] | undefined, current?: string, simple = false) => {
  const order = simpleModeOrder(agent), acp = isAcpAgent(agent);
  // A mode outside the order (the one a Claude or Codex chat is in, or one a future ACP adds) goes first for Claude and Codex and last for ACP, in its own order.
  const rank = (mode: string) => order.includes(mode) ? order.indexOf(mode) : acp ? order.length : -1;
  const sort = (list: string[]) => list.map((mode, index) => ({ mode, index })).sort((a, b) => rank(a.mode) - rank(b.mode) || a.index - b.index).map(item => item.mode);
  if (acp) return sort(offered);
  const hidden = new Set(simple ? offered.filter(mode => !order.includes(mode)) : (off ?? []).filter(mode => hideableModes(agent).includes(mode)));
  const shown = offered.filter(mode => !hidden.has(mode) || mode === current);
  return shown.length ? (simple ? sort(shown) : shown) : offered;
};
// The plan card's approvals: "auto" (the CLI decides), "edits allowed" and Bypass. Each shows only while the picker lists its mode, so the simplified
// picker (모드 간소화) leaves two: auto and Bypass. Without auto mode the edit choice stays, as the primary one. The buttons and the keys use this same answer.
export const planApprovals = (modes: readonly string[]) => { const auto = modes.includes('auto'); return { auto, edits: modes.includes('acceptEdits') || !auto, bypass: modes.includes('bypassPermissions') }; };
export const modeIcons: Record<string, string> = { default: 'front_hand', acceptEdits: 'edit_note', plan: 'assignment', auto: 'bolt', bypassPermissions: 'lock_open', ask: 'help' };
// Resolved on the chat pane via agent-scoped `--mode-*` vars in style.css (Claude Code theme.ts, Codex TUI).
export const permissionModeColor = (mode: string) => `var(--mode-${mode}, var(--muted))`;
export const statusLabelsKo: Record<ChatState['status'], string> = { idle: '대기 중', working: '응답 중', attention: '승인 대기', closed: '종료' };

// "{model} · {ctx}" style templates; unknown tokens stay as typed so a typo is visible.
export const fillFormat = (format: string, values: Record<string, string>) => format.replace(/\{(\w+)\}/g, (whole, name) => name in values ? values[name] : whole);

// The particle "-(으)로" for a word: 로 after a vowel or ㄹ, 으로 after any other final consonant. Digits are read aloud ("5" is 오); for anything else (Latin
// letters, symbols) the pronunciation is unknown, so the neutral "(으)로" is returned.
export function ro(word: string): string {
  const last = word.trim().slice(-1), code = last.charCodeAt(0);
  if (code >= 0xAC00 && code <= 0xD7A3) { const final = (code - 0xAC00) % 28; return final === 0 || final === 8 ? '로' : '으로'; }
  if (/[0-9]/.test(last)) return '036'.includes(last) ? '으로' : '로';
  return '(으)로';
}

// The line that says what was switched. Model and Effort share one kind of line ("이제부터 Sonnet 5.5, 높음으로 작업합니다."), a permission mode has its own
// ("계획 모드로 변경했습니다."). The particle after an Effort follows its last sound.
export function settingsLine(change: SettingsChange): { text: string; tones: Tone[] } {
  const { model, effort, mode, compact, title } = change;
  if (title) return { text: `채팅 이름을 ${title.value}${ro(title.value)} 바꿨습니다.`, tones: [title] };
  if (compact) return { text: `Auto Compact 창을 ${compact.value}${ro(compact.value)} 설정했습니다.`, tones: [compact] };
  if (mode) return { text: `${mode.value}로 변경했습니다.`, tones: [mode] };
  if (model && effort) return { text: `이제부터 ${model.value}, ${effort.value}${ro(effort.value)} 작업합니다.`, tones: [model, effort] };
  if (model) return { text: `이제부터 ${model.value} 모델로 작업합니다.`, tones: [model] };
  if (effort) return { text: `이제부터 ${effort.value} 추론 강도로 작업합니다.`, tones: [effort] };
  return { text: '', tones: [] };
}

/** Whether anything was said in this chat yet. Before that, a model, Effort or mode picked is simply what the first message uses: no line, no tip about it. */
// After /clear the old thread stays above a divider; only what comes after the last divider counts as this chat.
export const hasStarted = (items: Item[]) => items.slice(lastIndexWhere(items, item => item.kind === 'divider') + 1).some(item => item.kind === 'user' || item.kind === 'assistant' || item.kind === 'compact');

// Switching again right after a switch edits that line instead of adding another one, as long as the line just above is the same kind (a model/Effort line for a
// model or Effort, a mode line for a mode). A model and an Effort switched back to back share one line, and a setting that was changed once stays on its line even
// when it is switched back to what it was. Anything in between (a message, an answer, the other kind of line) means the next switch gets a line of its own.
export function withSettingChange(items: Item[], change: SettingsChange, key: string): Item[] {
  const { mode, compact, title, ...rest } = change;
  // Each kind of switch keeps its own line: repeating /autocompact or /rename edits the one just above instead of adding another.
  const kindOf = (value: SettingsChange) => value.title ? 'title' : value.compact ? 'compact' : value.mode ? 'mode' : 'model';
  const upsert = (list: Item[], next: SettingsChange, id: string): Item[] => {
    const last = list.at(-1);
    if (last?.kind === 'note' && last.local && last.change && kindOf(last.change) === kindOf(next)) {
      const merged = { ...last.change, ...next };
      return [...list.slice(0, -1), { ...last, change: merged, ...settingsLine(merged), rev: (last.rev ?? 0) + 1, fresh: false }];
    }
    return [...list, { kind: 'note', key: id, local: true, change: next, ...settingsLine(next), fresh: true }];
  };
  let result = items;
  // Before anything was said there is nothing to announce: a model, Effort or mode picked on an empty chat is simply what the first message uses.
  const started = hasStarted(items);
  if ((rest.model || rest.effort) && started) result = upsert(result, rest, key);
  if (mode && started) result = upsert(result, { mode }, `${key}m`);
  if (compact) result = upsert(result, { compact }, `${key}c`);
  if (title) result = upsert(result, { title }, `${key}t`);
  return result;
}

// ---- subagents (Claude's Agent/Task calls) ----
export const isAgentTool = (name: string) => name === 'Agent' || name === 'Task';
export type TaskInfo = { description?: string; agentType?: string; background?: boolean; activity?: string; lastTool?: string; status?: string; report?: string; tokens?: number; toolUses?: number; durationMs?: number; startedAt?: number; endedAt?: number; taskId?: string; alias?: string };
export type AgentStatus = 'starting' | 'running' | 'done' | 'error' | 'stopped' | 'unknown';
export type SubAgent = { id: string; type: string; description: string; prompt: string; background: boolean; status: AgentStatus; startedAt?: number; endedAt?: number; durationMs?: number;
  tokens?: number; model?: string; effort?: string; toolCount: number; now: string; report: string; items: AssistantItem[]; job?: true };
type ToolUse = Extract<Block, { type: 'tool_use' }>;
// Work that keeps running after its tool call returns: a Monitor, or a shell started with run_in_background. It is tracked like a background
// subagent (the CLI reports its start and end the same way), shown as a job: its command instead of a prompt, no steps of its own.
// A shell the CLI moved to the background while it ran (its task says so) is one too, though its call did not ask for it.
export const isJobTool = (block: { name: string; input?: any }, task?: { background?: boolean }) => block.name === 'Monitor' || ((block.name === 'Bash' || block.name === 'PowerShell') && (block.input?.run_in_background === true || task?.background === true));
// Every Agent call in `items`, in order, with what its subagent did (its own messages are the items whose `parent` is the call), and every job.
// Status: the CLI's end report wins; a background one without it runs while its child lives (`liveTasks`); a foreground one is over once its result is in.
export function agentsOf(items: Item[], results: ChatView['results'], tasks: ChatView['tasks'], busy: boolean, liveTasks?: string[], sessionEffort?: string | null, activeTaskCalls?: AssistantItem[]): SubAgent[] {
  const children = new Map<string, AssistantItem[]>();
  for (const item of items) if (item.kind === 'assistant' && item.parent) { const list = children.get(item.parent); if (list) list.push(item); else children.set(item.parent, [item]); }
  const agents: SubAgent[] = [];
  const sources = activeTaskCalls?.length ? [...items, ...activeTaskCalls] : items;
  const seen = new Set<string>();
  const turnEdge = busy ? lastIndexWhere(items, item => item.kind === 'user' || item.kind === 'divider' || (item.kind === 'assistant' && Boolean(item.done))) : items.length;
  for (const [index, item] of sources.entries()) {
    if (item.kind !== 'assistant') continue;
    for (const block of item.blocks) {
      if (block.type !== 'tool_use') continue;
      if (index >= items.length && (!liveTasks?.includes(block.id) || seen.has(block.id))) continue;
      seen.add(block.id);
      const input = block.input ?? {}, task = tasks[block.id], result = results[block.id], kids = children.get(block.id) ?? [];
      const starting = !task && item.fresh && index > turnEdge && index < items.length;
      const backgroundStatus = (): AgentStatus => liveTasks?.includes(block.id) ? 'running' : starting ? 'starting'
        : task ? (liveTasks === undefined ? 'unknown' : 'stopped') : result ? 'done' : 'unknown';
      if (isJobTool(block, task)) {
        const command = String(input.command ?? ''), status: AgentStatus = task?.status ? (task.status === 'completed' ? 'done' : task.status === 'failed' ? 'error' : 'stopped')
          : result?.isError ? 'error' : backgroundStatus();
        agents.push({ id: block.id, job: true, type: block.name === 'Monitor' ? 'Monitor' : '백그라운드 셸', description: String(task?.description || input.description || command), prompt: command ? `\`\`\`${block.name === 'PowerShell' ? 'powershell' : 'shell'}\n${command}\n\`\`\`` : '',
          background: true, status, startedAt: task?.startedAt, endedAt: task?.endedAt, durationMs: task?.durationMs, toolCount: 0, now: status === 'running' ? task?.activity || command : '', report: task?.report || '', items: [] });
        continue;
      }
      if (!isAgentTool(block.name)) continue;
      const background = task?.background ?? input.run_in_background === true;
      const tools = kids.flatMap(kid => kid.blocks.filter((child): child is ToolUse => child.type === 'tool_use'));
      const work = tools.filter(tool => tool.name !== 'SubagentHandback'), last = work.at(-1), handback = tools.filter(tool => tool.name === 'SubagentHandback').at(-1);
      let status: AgentStatus;
      if (task?.status) status = task.status === 'completed' ? 'done' : task.status === 'failed' ? 'error' : 'stopped';
      else if (result?.isError) status = 'error';
      else if (background) status = backgroundStatus();
      else status = result ? 'done' : busy ? 'running' : 'stopped';
      agents.push({
        id: block.id, type: String(task?.agentType || input.subagent_type || 'general-purpose'), description: String(task?.description || input.description || ''), prompt: String(input.prompt ?? ''), background, status,
        startedAt: task?.startedAt, endedAt: task?.endedAt, durationMs: task?.durationMs, tokens: task?.tokens,
        // Model: what its own messages report, else the Agent call's pick. Effort is not reported by the CLI: the call's own, else the session's (what it inherits unless its definition sets one).
        model: kids.find(kid => kid.model)?.model || (typeof input.model === 'string' ? input.model : undefined), effort: typeof input.effort === 'string' ? input.effort : sessionEffort || undefined,
        toolCount: Math.max(work.length, task?.toolUses ?? 0),
        now: status !== 'running' ? '' : task?.activity || (last ? `${toolLabel(last.name)} ${toolSummary(last.name, last.input ?? {})}`.trim() : task?.lastTool ?? ''),
        report: task?.report || (!background && result && !result.isError ? result.content : '') || (handback ? String(handback.input?.message ?? '') : ''),
        items: kids
      });
    }
  }
  return agents;
}

// `previous` itself when `next` says the same (same agents, same fields, same child items): agentsOf rebuilds the list on every streamed token,
// and the pane's agent context (read by every tool card) should only change when an agent did.
export function keepAgents(previous: SubAgent[], next: SubAgent[]): SubAgent[] {
  const same = (a: SubAgent, b: SubAgent) => Object.keys(a).length === Object.keys(b).length
    && (Object.keys(a) as (keyof SubAgent)[]).every(key => a[key] === b[key] || (key === 'items' && a.items.length === b.items.length && a.items.every((item, at) => item === b.items[at])));
  return previous.length === next.length && next.every((agent, at) => same(previous[at], agent)) ? previous : next;
}

// ---- a plan (ExitPlanMode) cut into its `##` sections, so a long one can be skimmed ----
// The leading `# ` line is the plan's title. Text before the first `##` is a section with no title. Fenced code is never split.
export type PlanSection = { title: string; body: string; items: number };
export function planSections(plan: string): { title: string; sections: PlanSection[] } {
  const lines = plan.replace(/\r\n?/g, '\n').split('\n'), first = lines.findIndex(line => line.trim());
  let title = '';
  if (first >= 0 && /^#\s/.test(lines[first])) { title = lines[first].replace(/^#\s+/, '').trim(); lines.splice(first, 1); }
  const sections: PlanSection[] = [];
  let current = { title: '', rows: [] as string[] }, fence = false;
  const flush = () => { const body = current.rows.join('\n').trim(); if (current.title || body) sections.push({ title: current.title, body, items: current.rows.filter(row => /^\s*(?:[-*+]|\d+\.)\s/.test(row)).length }); };
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) fence = !fence;
    if (!fence && /^##\s/.test(line)) { flush(); current = { title: line.replace(/^##\s+/, '').replace(/\s*#+\s*$/, '').trim(), rows: [] }; } else current.rows.push(line);
  }
  flush();
  return { title, sections };
}

// Which Agent tool call a subagent's message belongs to (its tool_use id), so parallel subagents stay apart.
const parentOf = (event: any): { parent?: string } => typeof event.parentToolUseId === 'string' && event.parentToolUseId ? { parent: event.parentToolUseId } : {};

// A session's cost: under $0.1 five decimals (small turns still show), from $0.1 two.
// Enough digits to see a cheap turn move (a Haiku reply is a fraction of a cent), without five zeros for nothing.
const limitWindowName = { session: '5시간', weekly: '주간' };
/** One rule of the limit as the chip and the panel say it: `now` and `max` in the rule's own unit ("$0.50" / "$1.00", "61" / "80%"), `ratio` how close the chat is (0..1). */
export type LimitRule = { name: string; label: string; now: string | null; max: string; ratio: number };
/** The status line's limit chip: every rule as "now/max" (how far the chat is from it; the cost rule says only its max when the cost item beside the chip already shows the amount, `costShown`) and `ratio`, the closest rule's share of its max; `stopped` once a rule has stopped the chat. null when no limit is set. */
export function limitChip(limit?: ChatLimit | null, costShown = false): { text: string; stop: string | null; stopped: boolean; ratio: number; rules: LimitRule[] } | null {
  if (!limit) return null;
  const rules: LimitRule[] = [];
  const add = (name: string, label: string, now: number | undefined, max: number, nowText: string, maxText: string) => rules.push({ name, label, now: now !== undefined ? nowText : null, max: maxText, ratio: now !== undefined ? Math.min(1, now / max) : 0 });
  if (limit.cost !== undefined) add('비용', '', limit.now.cost, limit.cost, `$${(limit.now.cost ?? 0).toFixed(2)}`, `$${limit.cost.toFixed(2)}`);
  if (limit.usage) add(`${limitWindowName[limit.usage.window]} 사용량`, `${limitWindowName[limit.usage.window]} `, limit.now.usage, limit.usage.percent, String(limit.now.usage), `${limit.usage.percent}%`);
  if (limit.share) add(`${limitWindowName[limit.share.window]} 할당(추정)`, `${limitWindowName[limit.share.window]} 할당 `, limit.now.share, limit.share.percent, String(limit.now.share), `${limit.share.percent}%`);
  const said = (rule: LimitRule) => `${rule.label}${rule.now !== null && !(costShown && rule.name === '비용') ? `${rule.now}/` : ''}${rule.max}`;
  return { text: limit.stop ? '제한 도달' : `제한 ${rules.map(said).join(', ')}`, stop: limit.stop, stopped: Boolean(limit.stop), ratio: limit.stop ? 1 : Math.max(0, ...rules.map(rule => rule.ratio)), rules };
}
export const dollars = (value: number) => value === 0 ? '0.00' : value < 1 ? value.toFixed(4) : value.toFixed(2);
export const displayCost = (confirmed: number, live = 0) => `${live > 0 ? '≈' : ''}$${dollars(confirmed + live)}`;

// One name for what a tool is called in the UI (internal ones read as what they do).
// The server handoff wait (mooner server): the agent has left a script for the user to run with sudo and waits for the run. That is a request to the
// user, so it is drawn as a card of its own (HandoffWaitCard) with the line to run, never folded away under "과정" or into a bundle.
// The server gives every agent's call the name `mcp__<server>__handoff_wait` (mcp-call.js). Older records: Codex had the bare tool name, Grok Build `<server>__handoff_wait` with
// the arguments in `tool_input`.
// A picture a tool made is what the user asked for, so its card stays in the reply instead of folding away under "과정".
export const isImageMaker = (name: string) => toolMediaKind(name) === 'image';
// Work handed to an account that has a role (server account-roles.js): someone else is at work, so it is a card like a subagent's.
export const roleTool = (name: string) => /^(?:mcp__)?ade_roles__(role_work|role_wait)$/.exec(name)?.[1];
export const isRoleWork = (name: string) => roleTool(name) === 'role_work';
/** The helper a role_work call is about: the one it names, the one its result names, or, while it is on its way, the one of that role that was given this very task. */
export function roleWorkSide(input: Record<string, unknown>, result: ToolResultValue | undefined, sides: ChatSide[]): ChatSide | undefined {
  const args = handoffArgs(input), helpers = sides.filter(side => side.helper), named = typeof args.helper === 'string' && args.helper ? args.helper : /도우미 ID: ([\w-]+)/.exec(result?.content ?? '')?.[1];
  if (named) return helpers.find(side => side.id === named);
  const task = typeof args.task === 'string' ? args.task.replace(/\s+/g, ' ').trim() : '', role = String(args.role ?? '').trim();
  return helpers.filter(side => (side.helper!.name === role || side.helper!.role === role) && (!result || result.lazy) && side.title !== '' && task.includes(side.title)).at(-1); // the newest one
}
export const isHandoffWait = (name: string) => /^(?:[^\s]+__)?handoff_wait$/.test(name);
// A wait that ended without the script having ended (server mcp-call.js handoffExpired).
export const handoffExpired = (result: ToolResultValue) => !/--- 실행 출력의 끝 ---/.test(result.content) && (result.isError || /실행이 시작되지 않았습니다|안에 끝나지 않았습니다/.test(result.content));
/** How one handoff_wait of a turn is drawn. `card`: the user must run the script (`renewing`: that wait ran out and the agent, who has done nothing else since, is likely to wait again);
 * `row`: over, `ended` says how when the script did not end; `hidden`: a later wait for the same script took its place. */
export type HandoffWait = { show: 'card' | 'row' | 'hidden'; name: string; last: boolean; renewing?: true; ended?: '만료됨' | '중단됨' };
/** The waits of one turn by call id. A script has one card at most, whatever number of times the agent waited for it, and a wait that ran out is no request any more. */
export function handoffWaits(blocks: Block[], results: Record<string, ToolResultValue>, working: boolean): Map<string, HandoffWait> {
  const tools = blocks.filter((block): block is Extract<Block, { type: 'tool_use' }> => block.type === 'tool_use'), out = new Map<string, HandoffWait>();
  const nameOf = (block: { input: Record<string, any> }) => { const name = handoffArgs(block.input ?? {}).name; return typeof name === 'string' ? name : ''; };
  const latest = new Map<string, string>();
  for (const tool of tools) if (isHandoffWait(tool.name) && nameOf(tool)) latest.set(nameOf(tool), tool.id);
  const other = lastIndexWhere(tools, tool => !/(?:^|__)handoff_\w+$/.test(tool.name) && !isTodoTool(tool.name));
  tools.forEach((tool, at) => {
    if (!isHandoffWait(tool.name)) return;
    const name = nameOf(tool), result = results[tool.id], last = latest.get(name) === tool.id, over = result ? handoffExpired(result) : !working;
    if (!name) { out.set(tool.id, { show: tool.partial && working && !result ? 'hidden' : 'row', name, last: false }); return; } // its input is still arriving: no row that turns into a card a moment later
    if (result && !over) out.set(tool.id, { show: 'row', name, last });
    else if (!last) out.set(tool.id, { show: 'hidden', name, last });
    else if (!over) out.set(tool.id, { show: 'card', name, last });
    else if (working && result && at > other) out.set(tool.id, { show: 'card', name, last, renewing: true });
    else out.set(tool.id, { show: 'row', name, last, ended: result ? '만료됨' : '중단됨' });
  });
  return out;
}
// The line handoff_write (or handoff_read) gave for this script: it checks the saved script's SHA-256 before it runs. The newest one counts.
const HANDOFF_LINE = /sudo bash -c 'echo "[0-9a-f]{64}  \$0" \| sha256sum -c --quiet && exec bash "\$0" "\$@"' \/home\/ai\/handoff\/([a-z0-9][a-z0-9-]{1,48})\.sh/g;
export function handoffVerifiedLine(view: Pick<ChatView, 'items' | 'results'>, name: unknown): string | null {
  for (let at = view.items.length - 1; at >= 0; at--) {
    const item = view.items[at];
    if (item.kind !== 'assistant') continue;
    for (const block of [...item.blocks].reverse()) {
      if (block.type !== 'tool_use' || !/(?:^|__)handoff_(?:write|read)$/.test(block.name)) continue;
      // A Codex chat recorded before its answers were kept as text has them as JSON.
      const said = (view.results[block.id]?.content ?? '').replace(/\\"/g, '"');
      for (const hit of said.matchAll(HANDOFF_LINE)) if (hit[1] === name) return hit[0];
    }
  }
  return null;
}
// The tool's own arguments: an ACP agent puts them under `tool_input`, the others pass them as the input.
export const handoffArgs = (input: Record<string, unknown>): Record<string, unknown> => input.tool_input && typeof input.tool_input === 'object' ? input.tool_input as Record<string, unknown> : input;
// The line the user runs: the script lives at /home/ai/handoff/<name>.sh (names are lowercase letters, digits and "-"); anything else is not shown as a command.
export const handoffRunLine = (name: unknown) => typeof name === 'string' && /^[a-z0-9][a-z0-9-]{1,48}$/.test(name) ? `sudo bash /home/ai/handoff/${name}.sh` : null;
const isMessageTool = (name: string, input: any) => (name === 'SendMessage' || name === 'mcp__agent_bus__send_message') && typeof input?.message === 'string' && (typeof input.to === 'string' || Array.isArray(input.to));
export const toolLabel = (name: string) => name === 'imageGeneration' ? '이미지 생성' : name === 'SendMessage' || name === 'mcp__agent_bus__send_message' ? '메시지 전송' : name === 'SubagentHandback' ? '보고' : roleTool(name) ? roleTool(name) === 'role_work' ? '역할에 맡기기' : '맡긴 일 기다리기' : artifactTool(name) !== name ? artifactTool(name) : mcpTool(name) ? `${mcpTool(name)!.server}: ${mcpTool(name)!.tool}` : name;

// An MCP tool is called `mcp__<server>__<tool>` (an ACP agent drops the prefix: `<server>__<tool>`): shown as the server ("Claude Docs") and the tool
// ("sched list"), not the raw id. A name with a space is a plain title ("Read File"), never an MCP id.
const spaced = (value: string) => value.replace(/[_-]+/g, ' ').trim();
export function mcpTool(name: string): { server: string; tool: string } | null {
  const hit = /^mcp__(.+?)__(.+)$/.exec(name) ?? /^([A-Za-z0-9][^\s_]*(?:_[^\s_]+)*?)__([^\s_].*)$/.exec(name);
  if (!hit || /\s/.test(name)) return null;
  const server = spaced(hit[1].replace(/^claude_ai_/, '')) || hit[1];
  return { server: server.charAt(0).toUpperCase() + server.slice(1), tool: spaced(hit[2]) || hit[2] };
}

// What an MCP call is about, from its input: the first readable field (title, name, query, path …) found up to six levels deep (Claude Docs nests the text in payload.ops[].with.from.content), else a few key=value pairs.
// A string list (guide topics) joins; markdown heading marks are dropped, so an inline "## 개요 …" reads as 개요 ….
const MCP_KEYS = ['title', 'name', 'query', 'q', 'url', 'path', 'description', 'text', 'content', 'message', 'command', 'topic', 'items', 'id'];
export function mcpSummary(input: any): string {
  const clean = (value: string) => value.replace(/^[\s#>*-]+/, '').replace(/\s+/g, ' ').trim().slice(0, 140);
  const find = (value: any, key: string, depth: number): string => {
    if (!value || typeof value !== 'object' || depth > 6) return '';
    const own = value[key];
    if (typeof own === 'string' && own.trim()) return clean(own);
    if (Array.isArray(own) && own.length && own.every(item => typeof item === 'string')) return clean(own.join(', '));
    for (const child of Array.isArray(value) ? value : Object.values(value)) { const hit = find(child, key, depth + 1); if (hit) return hit; }
    return '';
  };
  for (const key of MCP_KEYS) { const hit = find(input, key, 0); if (hit) return hit; }
  const pairs = Object.entries(input ?? {}).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value)).slice(0, 3).map(([key, value]) => `${key}: ${value}`);
  return pairs.length ? clean(pairs.join(', ')) : '';
}

// A document / page the agent published on claude.ai (the Artifact tool, or the Claude Docs connector): the link comes back in the tool's result.
// Only `https://claude.ai/artifact/<id>` is a page worth opening. A preview host, localhost, `claude.ai/code`, a bare `/artifact` path,
// or an id that is itself a segment name (`preview`, `artifact`, …) is a temporary address: the card explains it instead of navigating.
export type ArtifactRef = { url: string; title: string; toolUseId: string; problem?: 'temporary' | 'invalid' | 'expired'; preview?: string };
export type ArtifactUrlKind = 'durable' | 'temporary' | 'invalid';
const RESERVED_ARTIFACT_ID = /^(?:preview|temp|temporary|code|artifact|draft|new)$/i;
const ARTIFACT_PATH = /^\/artifact\/([A-Za-z0-9_-]+)\/?$/;
const FAILURE_KEYS = ['error', 'status', 'reason', 'detail'];
const FAILURE_WRAP = new Set(['frame', 'result', 'data', 'artifact', 'error']);

function artifactUrlOf(raw: string): URL | null {
  try { return new URL(raw.trim()); } catch { return null; }
}
function artifactPath(url: URL): string {
  return url.pathname.replace(/\/{2,}/g, '/');
}
// `https://claude.ai/artifact/` joined with `artifact/<id>` (a doubled segment). The real page is the id after the extra segment.
function repairDoubledArtifactUrl(raw: string): string | null {
  const url = artifactUrlOf(raw);
  if (!url || url.protocol !== 'https:' || url.hostname !== 'claude.ai' || url.search || url.hash) return null;
  const id = /^\/artifact\/artifact\/([A-Za-z0-9_-]+)\/?$/.exec(artifactPath(url))?.[1] ?? '';
  if (!id || RESERVED_ARTIFACT_ID.test(id)) return null;
  return `https://claude.ai/artifact/${id}`;
}
export function classifyArtifactUrl(raw: string): ArtifactUrlKind {
  const text = raw.trim();
  if (!text) return 'invalid';
  const url = artifactUrlOf(text);
  if (!url) return /^\/artifact(?:\/|$)/i.test(text) || /localhost|127\.0\.0\.1|claude\.ai\/code|preview/i.test(text) ? 'temporary' : 'invalid';
  const host = url.hostname.toLowerCase(), path = artifactPath(url), id = ARTIFACT_PATH.exec(path)?.[1] ?? '';
  const local = host === 'localhost' || host === '127.0.0.1';
  const onClaude = host === 'claude.ai' || host.endsWith('.claude.ai');
  const preview = host.startsWith('preview.') || url.searchParams.has('preview') || /\/preview(?:\/|$)/i.test(path);
  const code = host === 'claude.ai' && /^\/code(?:\/|$)/.test(path);
  if (url.protocol === 'https:' && host === 'claude.ai' && id && !RESERVED_ARTIFACT_ID.test(id) && !url.search && !url.hash && !code) return 'durable';
  if (local || preview || code || /\/artifact(?:\/|$)/i.test(path) || onClaude) return 'temporary';
  return 'invalid';
}
function canonicalArtifactUrl(raw: string): string {
  const id = ARTIFACT_PATH.exec(artifactPath(artifactUrlOf(raw)!))![1];
  return `https://claude.ai/artifact/${id}`;
}
function stripHtml(value: string): string {
  return value
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:39|x27);|&apos;/gi, "'");
}
function plainPiece(raw: string, cap: number): string {
  const text = stripHtml(raw).replace(/\s+/g, ' ').trim().replace(/[<>]/g, '');
  if (!text || /^https?:\/\//i.test(text) || /^\/artifact(?:\/|$)/i.test(text) || /javascript:/i.test(text)) return '';
  return text.length > cap ? `${text.slice(0, cap - 1).trimEnd()}…` : text;
}
// An error line, not a document that happens to mention a date. `expired` alone, or next to link/artifact/url.
function failureText(value: string): 'expired' | 'invalid' | null {
  const text = value.trim();
  if (!text || text.length > 240) return null;
  if (/^(?:expired|gone|link_expired|not found)$/i.test(text)) return 'expired';
  if (/^(?:invalid|invalid_url|bad_url)$/i.test(text)) return 'invalid';
  if (/(?:artifact|link|url|주소|링크).{0,40}(?:expir|만료|invalid|잘못)|(?:expir|만료|invalid|잘못).{0,40}(?:artifact|link|url|주소|링크)/i.test(text) || /no longer available/i.test(text))
    return /invalid|잘못/.test(text) && !/expir|만료/.test(text) ? 'invalid' : 'expired';
  return null;
}
function structuredFailure(value: unknown, depth = 0): 'expired' | 'invalid' | null {
  if (!value || typeof value !== 'object' || depth > 2) return null;
  const bag = value as Record<string, unknown>;
  if (bag.expired === true || bag.isExpired === true) return 'expired';
  for (const key of FAILURE_KEYS) {
    if (typeof bag[key] !== 'string') continue;
    const hit = failureText(bag[key] as string);
    if (hit) return hit;
  }
  if (depth >= 2) return null;
  for (const [key, child] of Object.entries(bag)) {
    if (!FAILURE_WRAP.has(key)) continue;
    const hit = structuredFailure(child, depth + 1);
    if (hit) return hit;
  }
  return null;
}
function parsedResult(content: string): unknown {
  const text = content.trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return null;
  try { return unwrapText(JSON.parse(text)); } catch { return null; }
}
// MCP results arrive as `[{ type: 'text', text: '<json>' }]`: read the json inside, so its fields (not the wrapper's `text`) are the result.
function unwrapText(value: unknown): unknown {
  if (!Array.isArray(value) || !value.length || !value.every(item => item && typeof item === 'object' && (item as any).type === 'text' && typeof (item as any).text === 'string')) return value;
  const inner = (value as { text: string }[]).map(item => parsedResult(item.text)).find(item => item && typeof item === 'object' && !Array.isArray(item));
  return inner ?? value;
}
function collectUrls(value: unknown, out: string[], depth = 0): void {
  if (depth > 6 || value == null) return;
  if (typeof value === 'string') {
    for (const match of value.matchAll(/https?:\/\/[^\s"'<>\\]+/g)) {
      const url = match[0].replace(/[),.;]+$/, '');
      if (url) out.push(url);
    }
    const trimmed = value.trim();
    if (/^\/artifact(?:\/|$)/i.test(trimmed)) out.push(trimmed);
    return;
  }
  if (typeof value !== 'object') return;
  for (const child of Array.isArray(value) ? value : Object.values(value as Record<string, unknown>)) collectUrls(child, out, depth + 1);
}
const PREVIEW_KEYS = ['body', 'html', 'snippet', 'markdown', 'description', 'text', 'preview', 'content'];
function nestedPreview(value: unknown, depth: number): string {
  if (!value || typeof value !== 'object' || depth > 6) return '';
  const bag = value as Record<string, unknown>;
  for (const key of PREVIEW_KEYS) {
    if (typeof bag[key] !== 'string') continue;
    const text = plainPiece(bag[key] as string, 200);
    if (text) return text;
  }
  for (const child of Array.isArray(value) ? value : Object.values(bag)) {
    const hit = nestedPreview(child, depth + 1);
    if (hit) return hit;
  }
  return '';
}
function resultTitle(value: unknown, depth = 0): string {
  if (!value || typeof value !== 'object' || depth > 5) return '';
  const bag = value as Record<string, unknown>;
  for (const key of ['title', 'name']) {
    if (typeof bag[key] !== 'string') continue;
    const text = plainPiece(bag[key] as string, 140);
    if (text) return text;
  }
  for (const child of Object.values(bag)) {
    const hit = resultTitle(child, depth + 1);
    if (hit) return hit;
  }
  return '';
}
function previewOf(data: unknown, content: string, title: string): string {
  const fromTree = data ? nestedPreview(data, 0) : '';
  let text = fromTree;
  if (!text && !data) {
    const prose = plainPiece(content.replace(/https?:\/\/\S+/g, ' '), 200);
    text = !prose || /^(?:preview|url|link|artifact|see|created)$/i.test(prose) || failureText(prose) ? '' : prose;
  }
  return text && text !== title ? text : '';
}
function durableIn(content: string): boolean {
  const urls: string[] = [];
  collectUrls(content, urls);
  return urls.some(url => classifyArtifactUrl(url) === 'durable' || repairDoubledArtifactUrl(url) !== null);
}
// A call that writes a page: the Artifact tool (its quickstart / guide / list / read actions only describe types and quote their example links),
// the claude-artifacts server's publish / edit calls, or the Docs connector's create / batch / update.
const ARTIFACT_READ_ACTION = /^(?:quickstart|guide|list|types?|read|get|describe|status|comments?|watch|unwatch)/i;
const ARTIFACT_WRITE_TOOL = /^mcp__.+__(?:batch|create|update|publish|publish_version|publish_files|edit_version|create_from_type|copy_file)$/;
// The same tool when artifacts are kept on another account than the chat's (server artifact-account.js): shown and read as the CLI's own.
const artifactTool = (name: string) => /^mcp__ade_artifacts__(Artifact(?:Comments|Data)?)$/.exec(name)?.[1] ?? name;
function isArtifactWrite(name: string, input: any): boolean {
  if (artifactTool(name) === 'Artifact') return !(typeof input?.action === 'string' && ARTIFACT_READ_ACTION.test(input.action));
  return ARTIFACT_WRITE_TOOL.test(name);
}
export function artifactsOf(blocks: Block[], results: Record<string, ToolResultValue>): ArtifactRef[] {
  const found = new Map<string, ArtifactRef>();
  for (const block of blocks) {
    if (block.type !== 'tool_use' || !isArtifactWrite(block.name, block.input)) continue; // read / guide / quickstart results quote example links that are not this chat's page
    const result = results[block.id];
    if (!result) continue;
    const data = parsedResult(result.content);
    const input = block.input ?? {}, title = String(input.title ?? input.name ?? input.container?.create?.name ?? input.container?.create?.title ?? '').trim() || resultTitle(data);
    const preview = previewOf(data, result.content, title);
    const plain = data ? null : failureText(result.content);
    const marked = structuredFailure(data) || (plain && !durableIn(result.content) ? plain : null);
    const put = (ref: ArtifactRef, key: string) => {
      if (preview) ref.preview = preview;
      const prev = found.get(key);
      if (!prev) found.set(key, ref);
      else {
        if (!prev.title && ref.title) prev.title = ref.title;
        if (!prev.preview && ref.preview) prev.preview = ref.preview;
      }
    };
    // A failed call with no expired/invalid marker stays hidden (a quoted url in an error is not a page). A marker becomes a card the UI can explain.
    if (marked) { put({ url: '', title, toolUseId: block.id, problem: marked }, `problem:${block.id}`); continue; }
    if (result.isError) continue;
    const urls: string[] = [];
    collectUrls(data ?? result.content, urls);
    let durable = '', bad = '';
    for (const candidate of urls) {
      const repaired = repairDoubledArtifactUrl(candidate);
      if (repaired) { durable = repaired; break; }
      const kind = classifyArtifactUrl(candidate);
      if (kind === 'durable') { durable = canonicalArtifactUrl(candidate); break; }
      if (!bad && kind === 'temporary') bad = candidate;
    }
    if (durable) put({ url: durable, title, toolUseId: block.id }, durable);
    else if (bad) put({ url: bad, title, toolUseId: block.id, problem: 'temporary' }, `bad:${block.id}`);
  }
  return [...found.values()];
}

// A one-line summary of a tool call for its collapsed card.
// A path under the chat's folder, relative to it ("src/b.ts"); anything else as given. Windows paths compare without case and with either slash.
export function relativePath(file: string, root = ''): string {
  if (!root || !file) return planFile(file);
  const norm = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, ''), base = norm(root), full = norm(file);
  const windows = /^[a-z]:\//i.test(base), same = (a: string, b: string) => windows ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (full.length > base.length && full[base.length] === '/' && same(full.slice(0, base.length), base)) return full.slice(base.length + 1);
  return planFile(file);
}
export function toolSummary(name: string, input: any, root = ''): string {
  if (isMessageTool(name, input)) return `${Array.isArray(input.to) ? input.to.join(', ') : input.to}, ${input.message.replace(/\s+/g, ' ').trim()}`.slice(0, 140);
  const text = (value: unknown) => typeof value === 'string' ? value : '';
  const line = (value: string) => value.replace(/\s+/g, ' ').trim().slice(0, 140);
  switch (name) {
    case 'Bash': case 'PowerShell': case 'Monitor': return line(text(input?.description) || text(input?.command));
    case 'imageGeneration': return line(text(input?.prompt));
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': return line(relativePath(text(input?.file_path) || text(input?.notebook_path), root));
    case 'Glob': case 'Grep': return line(text(input?.pattern));
    case 'WebFetch': return line(text(input?.url));
    case 'WebSearch': return line(text(input?.query));
    // "select:WebSearch,WebFetch" loads those tools by name; anything else is a keyword search for tools.
    case 'ToolSearch': { const query = text(input?.query); return query.startsWith('select:') ? `${query.slice(7).split(',').map(name => name.trim()).filter(Boolean).join(', ')} 불러오기` : line(query); }
    case 'Task': case 'Agent': return line(text(input?.description) || text(input?.prompt));
    case 'AskUserQuestion': { const asked = Array.isArray(input?.questions) ? input.questions : []; return line(text(asked[0]?.question)) + (asked.length > 1 ? ` 외 ${asked.length - 1}개` : ''); }
    case 'ExitPlanMode': return line(text(input?.plan)) || '계획 승인 요청';
    case 'SubagentHandback': return line(text(input?.message));
    case 'TodoWrite': return `${Array.isArray(input?.todos) ? input.todos.length : 0}개 항목`;
    // Scheduling: the cron line and what it will say ("57 8 * * * · 테스트 알림 · 반복"); a job is named by its id.
    case 'CronCreate': return line([text(input?.cron), text(input?.prompt), input?.recurring ? '반복' : ''].filter(Boolean).join(', '));
    case 'CronDelete': case 'TaskStop': return line(text(input?.id) || text(input?.task_id) || text(input?.shell_id));
    // A Codex patch (changes) or an ACP edit (description, locations): what it changes, by file.
    case 'Patch': { const files: string[] = Array.isArray(input?.changes) ? input.changes.map((item: any) => text(item?.path)) : Array.isArray(input?.locations) ? input.locations.map((item: any) => text(item?.path)) : [];
      return line(text(input?.description) || files.filter(Boolean).map(file => relativePath(file, root)).join(', ')); }
    case 'NotebookEdit': return line([relativePath(text(input?.notebook_path), root), text(input?.edit_mode) === 'insert' ? '셀 추가' : text(input?.edit_mode) === 'delete' ? '셀 삭제' : ''].filter(Boolean).join(', '));
    // An ACP agent wraps an MCP call as { variant: 'MCPTool', tool_name, tool_input, description: <the raw id> }: the summary reads the call's own input, never the id again.
    default: if (mcpTool(name)) { const hit = mcpSummary(input?.tool_input && typeof input.tool_input === 'object' ? input.tool_input : input); return hit === name ? '' : hit; }
      // A tool called with no input (CronList, ListAgents, EnterPlanMode) has nothing to summarize: no "{}".
      return line(text(input?.description) || text(input?.command) || text(input?.path) || text(input?.query) || (input && Object.keys(input).length ? JSON.stringify(input) : ''));
  }
}

// ---- a decided plan (ExitPlanMode) in the record ----
// Plans are saved under ~/.claude/plans; the home part of that path is noise in a narrow card.
export const planFile = (path: string) => path.replace(/^.*?[\\/](\.claude[\\/]plans[\\/].+)$/, (_, rest: string) => `~/${rest.replace(/\\/g, '/')}`);
// The CLI answers an approval with "User has approved your plan…" and the whole plan again; a revision request (sent as planRevision on
// the server) carries the user's words after "User feedback:". Only the decision and those words are worth showing.
export function planVerdict(content: string, isError: boolean): { approved: boolean; feedback?: string; handedOff?: true } {
  if (!isError) return { approved: true };
  // 계획서 전달: approved, but another model builds it (the refusal sentence of the server's chat-plan.js PLAN_HANDED_OFF).
  if (/handed it off to another model/.test(content)) return { approved: true, handedOff: true };
  const feedback = /User feedback:\n([\s\S]*)$/.exec(content)?.[1].trim();
  return feedback ? { approved: false, feedback } : { approved: false };
}

// Claude's WebSearch result: 'Web search results for query: "…"', then one or more "Links: [{title, url}, …]" JSON arrays, then the
// model's own notes on what it found. Split into the links (deduplicated, for a clickable list) and the notes; null if it is not that shape.
export type WebLink = { title: string; url: string; host: string };
export function webSearchResult(text: string): { links: WebLink[]; notes: string } | null {
  const links: WebLink[] = [], seen = new Set<string>();
  let notes = text.replace(/^Web search results for query: .*\n*/, ''), at: number;
  while ((at = notes.indexOf('Links: [')) >= 0) {
    // Find the array's closing bracket, skipping brackets inside JSON strings (a title may contain "]").
    let depth = 0, end = -1, quoted = false;
    for (let i = at + 7; i < notes.length; i++) {
      const ch = notes[i];
      if (quoted) { if (ch === '\\') i += 1; else if (ch === '"') quoted = false; continue; }
      if (ch === '"') quoted = true; else if (ch === '[') depth += 1; else if (ch === ']' && --depth === 0) { end = i; break; }
    }
    if (end < 0) break;
    try {
      for (const item of JSON.parse(notes.slice(at + 7, end + 1))) {
        const url = typeof item?.url === 'string' ? item.url : '';
        if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
        seen.add(url);
        let host = url; try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { /* keep the url */ }
        const title = typeof item.title === 'string' ? item.title.replace(/^[>#\s]+/, '').trim() : '';
        links.push({ title: title || host, url, host });
      }
    } catch { return null; }
    notes = notes.slice(0, at) + notes.slice(end + 1);
  }
  return links.length ? { links, notes: notes.trim() } : null;
}

// "+N −M" for a chat diff's header: the lines between the common head and tail (an Edit's old/new strings are short, so this is the
// changed block, not a full line diff).
export function lineChanges(from: string, to: string) {
  const a = from ? from.split('\n') : [], b = to ? to.split('\n') : [];
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  return { added: b.length - head - tail, removed: a.length - head - tail };
}

// Tools held at an approval prompt: they have not run yet, so their rows say "승인 대기" instead of spinning. Claude names the tool call in
// the request; an agent that does not is matched to the newest unanswered call of the same tool.
// With nothing pending both return one shared empty value: they feed contexts that every tool card reads, and a fresh empty Set per streamed
// token would re-render every card in the history.
const NO_IDS: ReadonlySet<string> = new Set(), NO_AGENTS: ReadonlyMap<string, string> = new Map();
export function awaitingTools(items: readonly Item[], approvals: readonly Approval[], results: Readonly<Record<string, unknown>>): ReadonlySet<string> {
  if (!approvals.length) return NO_IDS;
  const ids = new Set<string>();
  const open = items.flatMap(item => item.kind === 'assistant' ? item.blocks.flatMap(block => block.type === 'tool_use' && !results[block.id] ? [block] : []) : []);
  for (const approval of approvals) {
    if (approval.toolUseId) { ids.add(approval.toolUseId); continue; }
    const at = lastIndexWhere(open, block => block.name === approval.tool && !ids.has(block.id));
    if (at >= 0) ids.add(open[at].id);
  }
  return ids;
}

// Which subagent asked for each pending approval (requestId -> the subagent's Agent tool call id): the approved tool call sits in one of that
// subagent's messages. Approvals from the main conversation are not in the map.
export function approvalAgents(items: readonly Item[], approvals: readonly Approval[]): ReadonlyMap<string, string> {
  if (!approvals.some(approval => approval.toolUseId)) return NO_AGENTS;
  const out = new Map<string, string>();
  const owner = new Map<string, string>();
  for (const item of items) if (item.kind === 'assistant' && item.parent) for (const block of item.blocks) if (block.type === 'tool_use') owner.set(block.id, item.parent);
  for (const approval of approvals) { const agent = approval.toolUseId ? owner.get(approval.toolUseId) : undefined; if (agent) out.set(approval.requestId, agent); }
  return out;
}

// A tool's input as labelled fields for its opened card ("패턴 export · 경로 src"), instead of raw JSON. Known keys get a Korean label and
// readable values; paths under the chat's folder become relative. Unknown keys keep their own name. A value that is a list of objects
// (TodoWrite's todos, MultiEdit's edits) is only counted; the raw JSON stays one click away under the fields.
const INPUT_LABELS: Record<string, string> = {
  pattern: '패턴', path: '경로', file_path: '파일', notebook_path: '노트북', glob: '파일 필터', type: '파일 형식', output_mode: '출력',
  '-i': '대소문자 무시', '-n': '줄 번호', '-A': '뒤 줄', '-B': '앞 줄', '-C': '앞뒤 줄', context: '앞뒤 줄', multiline: '여러 줄', head_limit: '최대 개수',
  offset: '시작', limit: '개수', pages: '페이지', url: 'URL', prompt: '요청', query: '검색어', allowed_domains: '허용 도메인', blocked_domains: '제외 도메인',
  description: '설명', command: '명령', timeout: '제한 시간', run_in_background: '백그라운드', replace_all: '모두 바꾸기', cell_id: '셀', cell_type: '셀 종류', edit_mode: '편집 방식',
  subagent_type: '에이전트', model: '모델', skill: '스킬', args: '인자', todos: '할 일', edits: '편집', max_results: '최대 개수', mode: '모드',
};
const OUTPUT_MODES: Record<string, string> = { files_with_matches: '파일 목록', content: '일치하는 줄', count: '개수' };
const PATH_KEYS = new Set(['path', 'file_path', 'notebook_path', 'cwd', 'directory', 'dir']);
export type ToolField = { key: string; label: string; value: string; mono: boolean; long: boolean };
export function toolInputFields(input: unknown, root = ''): ToolField[] {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return [];
  return Object.entries(input as Record<string, unknown>).flatMap(([key, raw]): ToolField[] => {
    if (raw === undefined || raw === null || raw === '') return [];
    const label = INPUT_LABELS[key] ?? key;
    let value: string, mono = true;
    if (typeof raw === 'boolean') { value = raw ? '예' : '아니오'; mono = false; }
    else if (typeof raw === 'number') value = key === 'timeout' && raw >= 1000 ? `${Math.round(raw / 1000)}초` : String(raw);
    else if (typeof raw === 'string') {
      value = PATH_KEYS.has(key) ? (relativePath(`${raw.replace(/[\\/]+$/, '')}/.`, root).replace(/\/?\.$/, '') || '.') : key === 'output_mode' ? OUTPUT_MODES[raw] ?? raw : raw;
      mono = !['description', 'prompt', 'query'].includes(key) && !(key === 'output_mode' && raw in OUTPUT_MODES);
    } else if (Array.isArray(raw)) {
      if (raw.some(item => item && typeof item === 'object')) { value = `${raw.length}개`; mono = false; }
      else value = raw.join(', ');
    } else { value = JSON.stringify(raw); }
    return [{ key, label, value, mono, long: value.length > 80 || value.includes('\n') }];
  });
}

// ---- answering a question (Claude's AskUserQuestion, Codex's requestUserInput, the ACP ask_question) ----
// A person's picks for one question: the options chosen, and their own wording ("직접 입력"; null = not used, '' = chosen but still empty).
export type QuestionPick = { options: string[]; other: string | null };
export const emptyPick = (question: ChatQuestion): QuestionPick => ({ options: [], other: question.options?.length ? null : '' }); // a question with no options is only a text box
export function pickOption(question: ChatQuestion, pick: QuestionPick, id: string): QuestionPick {
  if (!question.allowMultiple) return { options: [id], other: null };
  return { ...pick, options: pick.options.includes(id) ? pick.options.filter(item => item !== id) : [...pick.options, id] };
}
export function pickOther(question: ChatQuestion, pick: QuestionPick, other: string | null): QuestionPick {
  return question.allowMultiple || !question.options?.length ? { ...pick, other } : { options: other === null ? pick.options : [], other };
}
// The answers the server takes: per question id, the chosen option ids followed by the typed text.
export function questionAnswers(questions: ChatQuestion[], picks: Record<string, QuestionPick>): Record<string, string[]> {
  return Object.fromEntries(questions.map(question => { const pick = picks[question.id] ?? emptyPick(question), typed = pick.other?.trim(); return [question.id, [...pick.options, ...(typed ? [typed] : [])]]; }));
}
// Claude's AskUserQuestion result is one sentence: `Your questions have been answered: "Q1"="A1", "Q2"="A2". You can now continue ...`. Split it back per question
// (matched on the known question texts, since answers may hold commas and quotes) and tell the options picked from the person's own wording.
export type AskedAnswer = { picked: number[]; other: string };
export function askedAnswers(questions: any[], text: string): AskedAnswer[] | null {
  const marks = questions.map(question => { const mark = `"${String(question?.question ?? '')}"="`, at = text.indexOf(mark); return { at, end: at + mark.length }; });
  if (!marks.length || marks.some((mark, index) => mark.at < 0 || (index > 0 && mark.at <= marks[index - 1].at))) return null;
  return questions.map((question, index) => {
    let answer = text.slice(marks[index].end, marks[index + 1]?.at ?? text.length).replace(/"(?:,\s*|\.(?:\s+You can[\s\S]*)?\s*)?$/, '');
    const options: string[] = Array.isArray(question?.options) ? question.options.map((option: any) => String(option?.label ?? '')) : [], picked: number[] = [];
    // The longest label first, so "포함" does not claim part of "포함 (권장)".
    [...options.keys()].sort((a, b) => options[b].length - options[a].length).forEach(at => {
      // A label counts only as a whole comma-separated piece: at the start or after ", ", and at the end or before ", ".
      const label = options[at];
      for (let from = label ? answer.indexOf(label) : -1; from >= 0; from = answer.indexOf(label, from + 1)) {
        const end = from + label.length;
        if ((from > 0 && answer.slice(from - 2, from) !== ', ') || (end < answer.length && answer.slice(end, end + 2) !== ', ')) continue;
        picked.push(at); answer = answer.slice(0, from > 0 ? from - 2 : 0) + answer.slice(end); break;
      }
    });
    return { picked: picked.sort((a, b) => a - b), other: answer.replace(/^,\s*/, '').trim() };
  });
}
export const questionsAnswered = (questions: ChatQuestion[], answers: Record<string, string[]>) => questions.length > 0 && questions.every(question => (answers[question.id]?.length ?? 0) > 0);

export function pendingAsyncQuestions(items: Item[], dismissed: ReadonlySet<string>): ChatQuestion[] {
  const lastInput = lastIndexWhere(items, item => item.kind === 'user' || item.kind === 'divider');
  const questions: ChatQuestion[] = [];
  for (const item of items.slice(lastInput + 1)) {
    if (item.kind !== 'assistant') continue;
    for (const block of item.blocks) {
      if (block.type !== 'text' || !block.questions) continue;
      block.questions.forEach(({ title, options }, index) => {
        const id = `${item.id}:${block.key ?? 'question'}:${index}`;
        if (!dismissed.has(id)) questions.push({ id, prompt: title, allowOther: true, options: options?.map(label => ({ id: label, label })) });
      });
    }
  }
  return questions;
}

// Chat-composer shortcuts. A combo is "ctrl+alt+shift+key" (key from event.code, so Option+P on a Mac is "p", not "π"); the user's overrides live in settings.chatKeys.
export const chatKeyDefs = [
  { id: 'effortUp', label: 'Effort 올리기', keys: 'ctrl+alt+arrowup' }, { id: 'effortDown', label: 'Effort 내리기', keys: 'ctrl+alt+arrowdown' },
  { id: 'modelNext', label: '다음 모델로 전환', keys: 'ctrl+alt+arrowright' }, { id: 'modelPrev', label: '이전 모델로 전환', keys: 'ctrl+alt+arrowleft' }, { id: 'stash', label: '입력 임시 보관 / 복원', keys: 'ctrl+s' },
  // Chat-wide keys (chat-keys.ts): the approval/plan/question card while one waits, and moving through the conversation. Matched with shortcuts.ts `matches`, so `mod` is ⌘ on a Mac.
  { id: 'cardAllow', label: '카드: 허용 / 승인 / 답변 보내기', keys: 'mod+enter' }, { id: 'cardAllowMore', label: '카드: 이 세션에서 허용 / 편집 허용으로 승인', keys: 'mod+alt+enter' }, { id: 'cardMore', label: '카드: 허용 방식 메뉴 / 계획 수정 요청', keys: 'alt+enter' },
  { id: 'turnPrev', label: '이전 요청으로 이동', keys: '' }, { id: 'turnNext', label: '다음 요청으로 이동', keys: '' }, { id: 'threadTop', label: '대화 맨 위로', keys: 'mod+home' }, { id: 'threadBottom', label: '대화 맨 아래로', keys: 'mod+end' },
  { id: 'find', label: '대화 안 찾기', keys: 'mod+f' }, { id: 'copyAnswer', label: '마지막 답변 복사', keys: 'mod+shift+c' }, { id: 'copyCode', label: '마지막 코드 블록 복사', keys: 'alt+shift+c' },
  { id: 'sideChat', label: '사이드 채팅 열기/닫기 (선택한 글이 있으면 그 글에 대해 묻기)', keys: 'mod+;' }
] as const;
export type ChatKeyId = typeof chatKeyDefs[number]['id'];
export const chatKey = (overrides: Record<string, string> | undefined, id: ChatKeyId) => overrides?.[id] || chatKeyDefs.find(def => def.id === id)!.keys;
export function comboOf(event: { code: string; key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): string {
  const code = event.code, key = code.startsWith('Key') ? code.slice(3).toLowerCase() : code.startsWith('Digit') ? code.slice(5) : (code || event.key).toLowerCase();
  if (/^(meta|control|alt|shift)(left|right)?$/.test(key)) return '';
  return [event.metaKey && 'meta', event.ctrlKey && 'ctrl', event.altKey && 'alt', event.shiftKey && 'shift', key].filter(Boolean).join('+');
}
// Bare keys (and Shift+letter) would swallow typing, so a binding needs Ctrl/Alt/⌘ or Shift with a non-character key.
export const validCombo = (combo: string) => { const parts = combo.split('+'), key = parts.at(-1)!; return parts.length > 1 && (parts.some(part => ['meta', 'ctrl', 'alt'].includes(part)) || key.startsWith('arrow') || ['home', 'end', 'pageup', 'pagedown'].includes(key) || /^f\d{1,2}$/.test(key)); };
export function showCombo(combo: string): string {
  if (!combo) return ''; // a command with no key
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const names: Record<string, string> = mac ? { meta: '⌘', ctrl: '⌃', alt: '⌥', shift: '⇧', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→' } : { meta: 'Win', ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→' };
  const keyNames: Record<string, string> = { backquote: '`', backslash: '\\', comma: ',', period: '.', slash: '/', semicolon: ';', quote: "'", equal: '=', minus: '-', bracketleft: '[', bracketright: ']' };
  combo = combo.replace(/(^|\+)mod(?=\+)/, mac ? '$1meta' : '$1ctrl'); // a default bound with `mod` shows as this platform's key
  return combo.split('+').map(part => names[part] ?? keyNames[part] ?? (part.length === 1 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1))).join(mac ? '' : '+');
}

const greetings = {
  any: ['다음엔 무엇을 해 볼까요?', '무엇을 도와드릴까요?', '오늘은 어떤 작업을 해 볼까요?', '어디서부터 시작할까요?', '어떤 작업이 필요하세요?', '무엇부터 살펴볼까요?', '이번엔 어떤 걸 만들어 볼까요?', '같이 해결할 일이 있나요?'],
  morning: ['좋은 아침이에요. 오늘은 무엇부터 할까요?', '좋은 아침이에요. 어떤 작업으로 시작할까요?', '오늘 첫 작업은 무엇인가요?', '아침이네요. 가볍게 하나 시작해 볼까요?'],
  noon: ['오후에는 어떤 작업을 해 볼까요?', '점심 이후엔 무엇부터 할까요?', '오늘 작업은 잘 되어 가고 있나요? 이어서 무엇을 할까요?', '오후도 이어서 달려 볼까요? 무엇을 할까요?'],
  evening: ['오늘 마무리하기 전에 할 일이 더 있나요?', '저녁이네요. 남은 작업을 같이 볼까요?', '오늘 작업은 어디까지 진행됐나요?', '하루 끝이 보이네요. 마지막으로 무엇을 할까요?'],
  night: ['늦은 시간이네요. 무엇을 도와드릴까요?', '늦었는데 급한 작업이 있나요?', '오늘은 하나만 끝내 볼까요? 무엇부터 할까요?', '밤늦게까지 고생이 많네요. 무엇을 할까요?'],
};

const SLASH_COMMAND = /^\/[^\s/]*(?:\s|$)/;
const SLASH_PARTS = /^\/([\w:-]*)(?:\s+([\s\S]*))?$/;

/** Slash-command user input in chat (not a Unix path like `/usr/bin/env`). */
export function isChatSlashCommand(text: string): boolean {
  const trimmed = text.trim();
  return Boolean(trimmed) && SLASH_COMMAND.test(trimmed);
}

export function parseChatSlashCommand(text: string): { name: string; args: string } | null {
  const trimmed = text.trim();
  if (!isChatSlashCommand(trimmed)) return null;
  const match = SLASH_PARTS.exec(trimmed);
  if (!match) return null;
  return { name: match[1], args: (match[2] ?? '').trim() };
}

const inferenceBlock = (block: Block) => block.type === 'tool_use' || (block.type === 'thinking' && Boolean(block.text.trim()));

/** Copy / branch / rewind apply to real agent turns; local slash output is usually text-only (no tools, no thinking). */
export function turnAllowsMessageActions(turn: Item[]): boolean {
  const user = turn.find(item => item.kind === 'user');
  if (!user || !isChatSlashCommand(user.text)) return true;
  const assistants = turn.filter((item): item is Extract<Item, { kind: 'assistant' }> => item.kind === 'assistant' && !item.sub);
  if (!assistants.length) return true;
  return assistants.some(item => item.blocks.some(inferenceBlock));
}

// Grok Build cannot fold a picture into the running turn. Enter queues it ahead of Follow-ups already waiting, and behind any earlier "send now" lines.
export function enqueueSendNow<T extends { now?: boolean }>(items: T[], item: T): T[] {
  const at = items.findIndex(entry => !entry.now);
  const index = at < 0 ? items.length : at;
  return [...items.slice(0, index), item, ...items.slice(index)];
}

/** 시간대별 문구와 공통 문구를 섞어 무작위로 하나 고른다. */
export function pickGreeting(user = '', now = new Date(), random = Math.random): string {
  const h = now.getHours(), part = h < 5 ? 'night' : h < 11 ? 'morning' : h < 17 ? 'noon' : h < 22 ? 'evening' : 'night';
  const pool = [...greetings.any, ...greetings[part]], text = pool[Math.floor(random() * pool.length)];
  return user ? `${user}님, ${text}` : text;
}

/** The thread's divider for a finished compaction: `idle` is ADE's own compact before the prompt cache expires (idle auto-compact, /idlecompact). */
export const compactLabel = (trigger: 'auto' | 'manual' | 'idle') => trigger === 'idle' ? '캐시 만료 전 자동 압축' : trigger === 'auto' ? '자동 압축' : '컨텍스트 압축';
/** What /idlecompact prints without an argument. */
export const idleCompactNote = (info: IdleCompactInfo | undefined, minK = info?.minK ?? 110) => info?.forced
  ? `캐시 만료 전 자동 Compact: 켜짐 (${info.scheduler ? '스케줄러는 항상' : '오케스트레이터는 항상'}), 1시간 캐시, 컨텍스트 ${minK}K 이상일 때만.`
  : `캐시 만료 전 자동 Compact: ${info?.on ? '켜짐' : '꺼짐'} (${info && info.chat !== null ? '이 채팅 설정' : '설정의 값'}), 1시간 캐시, 컨텍스트 ${minK}K 이상일 때만. 변경: /idlecompact on|off|auto`;
