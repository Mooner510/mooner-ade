import { fault } from './files.js';
import { acpMcp, codexMcp, isTrusted } from './mcp-trust.js';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { cleanChatTitle } from './chat-title.js';
import { codexLimitEvent } from './chat-resume.js';
import { codexDeniedReview } from './codex-guardian.js';
import { acpPromptText } from './chat-prompt.js';
import { mergeAcpCommands } from './slash-commands.js';
import { ASK_SKIPPED, planRevision } from './chat-claude.js';
import { PLAN_HANDED_OFF } from './chat-plan.js';
import { mcpHttpHeaders, mcpHttpServer } from './terminal-sessions.js';
import { acpMcpCall, MCP_TOOL_TIMEOUT_SEC, mcpResultText, mcpToolName } from './mcp-call.js';

const mcpFilter = fileURLToPath(new URL('./mcp-filter.js', import.meta.url));
// ACP session/new takes a whole server. A server with tools turned off is started through mcp-filter.js, which hides those names.
// A server that answers over HTTP on this PC is given as a URL when the agent says it takes HTTP servers (`canHttp`); the tools turned off go in a header the
// endpoint filters by. Everything else starts as a command, through the stdio filter when tools are hidden.
export function acpMcpServers(servers, canHttp = false) {
  return servers.map(server => {
    if (canHttp && mcpHttpServer(server)) return { type: 'http', name: server.name, url: server.http.url, headers: Object.entries(mcpHttpHeaders(server)).map(([name, value]) => ({ name, value })) };
    const env = Object.entries(server.env ?? {}).map(([name, value]) => ({ name, value: String(value) }));
    if (!server.disabledTools?.length) return { name: server.name, command: server.command, args: server.args, env };
    return { name: server.name, command: process.execPath, args: [mcpFilter, server.command, ...server.args], env: [...env, { name: 'ADE_MCP_HIDE', value: server.disabledTools.join('\n') }] };
  });
}
// What the refused call shows as its result; the page tells it from a failure by these words (autoDenial in chat-model.ts).
export const autoReviewDenied = reason => `Denied by the Codex auto review.${reason ? ` Reason: [${reason.replace(/[[\]]/g, '')}]` : ''}`;
const finiteCount = value => Number.isFinite(value) && value >= 0 ? value : null;

export const chatAgents = ['claude', 'codex', 'grok'];
// Cursor is no longer supported: its stored chats open for reading only (chat.js `retired`), and nothing can start with it.
export const retiredAgents = ['cursor'];
export const isRetiredAgent = agent => retiredAgents.includes(agent);
// Grok Build is driven over ACP by the client code below (it also speaks Cursor's ACP extensions: cursor/ask_question, cursor/create_plan).
export const isAcpAgent = agent => agent === 'grok';
export function chatCapabilities(agent) {
  // A chat of a retired agent can only be read: nothing is on offer, and `retired` tells the page to show the notice instead of the composer.
  if (isRetiredAgent(agent)) return { retired: true, images: false, steer: false, cancelSteer: false, branch: false, rewind: false, worktree: false, addDirs: false, terminal: false, terminalToChat: false, cost: false, tokens: false, context: false,
    permissionModes: ['default'], planFlow: false, sandboxes: [], runEverything: false, efforts: [], catalog: [], configOptions: [], limitations: {} };
  const acp = isAcpAgent(agent), name = 'Grok Build';
  return { images: true, steer: true, cancelSteer: agent === 'claude', branch: !acp, rewind: !acp, worktree: true, addDirs: !acp,
    terminal: true, terminalToChat: true, cost: agent === 'claude', tokens: true, context: true,
    permissionModes: acp ? ['default', 'ask', 'plan'] : ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'],
    planFlow: true,
    sandboxes: agent === 'codex' ? SANDBOXES : [], runEverything: acp, efforts: agent === 'claude' ? ['low', 'medium', 'high', 'xhigh', 'max'] : [], catalog: [], configOptions: [],
    limitations: { branch: '완료된 응답의 분기 기록을 저장한 뒤 사용할 수 있습니다.', rewind: '완료된 응답의 복원 기록을 저장한 뒤 사용할 수 있습니다.',
      cancelSteer: 'CLI가 받은 지시는 개별 취소할 수 없습니다.',
      addDirs: `${name} ACP는 추가 작업 폴더를 제공하지 않습니다.`, terminalToChat: '세션과 완전한 대기 상태를 확인할 수 없어 전환할 수 없습니다.' } };
}

const usage = value => ({ input: Math.max(0, (value?.inputTokens ?? 0) - (value?.cachedInputTokens ?? 0) - (value?.cacheWriteInputTokens ?? 0)), output: value?.outputTokens ?? 0,
  cacheRead: value?.cachedInputTokens ?? 0, cacheCreate: value?.cacheWriteInputTokens ?? 0 });
const contextWindowOf = value => { const match = /^(\d+(?:\.\d+)?)([km])$/i.exec(String(value ?? '').trim()); return match ? Number(match[1]) * (match[2].toLowerCase() === 'm' ? 1_000_000 : 1_000) : 0; };
const agentTitle = value => { const text = cleanChatTitle(value); return text ? { kind: 'title', source: 'agent', text } : null; };
const modeOf = (mode, agent) => mode === 'default' && agent !== 'grok' ? 'agent' : mode;
// ACP sends boolean parameters and select groups. Thinking shares the thought_level category with Effort, so Effort is identified by id.
export function normalizeAcpOptions(options = []) {
  return options.flatMap(option => {
    if (!option || typeof option !== 'object') return [];
    if (option.type === 'boolean') return [{ id: option.id, name: option.name, description: option.description, category: option.category, type: 'select', currentValue: option.currentValue === true || option.currentValue === 'true' ? 'true' : 'false', options: [{ value: 'false', name: 'Off' }, { value: 'true', name: 'On' }] }];
    if (option.type !== 'select' || !Array.isArray(option.options)) return [];
    return [{ ...option, options: option.options.flatMap(item => Array.isArray(item?.options) ? item.options : [item]) }];
  });
}
export const acpEffortOption = (options = []) => options.find(option => /^(effort|reasoning|reasoning_effort)$/i.test(option.id ?? ''));
// What a Codex turn runs with. The permission mode picks the approval behaviour, and the sandbox (read-only / workspace-write / danger-full-access, plus
// network access for workspace-write) is a separate choice: `sandbox` null follows the mode. Plan is always read-only. `auto` asks Codex's own reviewer
// (approvalsReviewer "auto_review") to decide instead of the user; bypassPermissions never asks.
export const SANDBOXES = ['read-only', 'workspace-write', 'danger-full-access'];
// An orchestrator (docs/ORCHESTRATOR.md) hands the work to its runners: whatever was picked, its shell only reads, without network.
export const sandboxOf = chat => chat.role === 'orchestrator' ? ['read-only', false] : [chat.sandbox, chat.network];
export const codexPermissions = (mode, cwd, addDirs = [], sandbox = null, network = false) => {
  const level = mode === 'plan' ? 'read-only' : SANDBOXES.includes(sandbox) ? sandbox : mode === 'bypassPermissions' ? 'danger-full-access' : 'workspace-write';
  return {
    approvalPolicy: mode === 'bypassPermissions' ? 'never' : mode === 'default' ? 'untrusted' : 'on-request',
    approvalsReviewer: mode === 'auto' ? 'auto_review' : 'user',
    sandboxMode: level,
    sandboxPolicy: level === 'danger-full-access' ? { type: 'dangerFullAccess' } : level === 'read-only' ? { type: 'readOnly', networkAccess: false }
      : { type: 'workspaceWrite', writableRoots: [cwd, ...addDirs], networkAccess: network === true, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
  };
};

// An approval-tagged elicitation is a permission prompt. A server's own form is a question the user answers.
export const mcpApprovalElicitation = raw => raw.method === 'mcpServer/elicitation/request' && Object.keys(raw.params?._meta ?? {}).some(key => /approval/i.test(key));
const elicitationSchema = params => params?.requestedSchema ?? params?.request?.requestedSchema ?? {};
export function elicitationQuestions(params) {
  const schema = elicitationSchema(params);
  const properties = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const message = typeof params?.message === 'string' ? params.message : typeof params?.request?.message === 'string' ? params.request.message : '';
  const questions = [];
  for (const [id, spec] of Object.entries(properties)) {
    if (!spec || typeof spec !== 'object' || spec.type === 'object' || spec.type === 'array') continue;
    const prompt = [spec.title || id, spec.description].filter(value => typeof value === 'string' && value).join('\n');
    if (spec.type === 'boolean') questions.push({ id, prompt, options: [{ id: 'true', label: '예' }, { id: 'false', label: '아니오' }] });
    else if (Array.isArray(spec.enum) && spec.enum.every(item => ['string', 'number', 'boolean'].includes(typeof item))) questions.push({ id, prompt, options: spec.enum.map(item => ({ id: String(item), label: String(item) })) });
    else if (spec.type === 'number' || spec.type === 'integer' || spec.type === 'string' || spec.type === undefined) questions.push({ id, prompt, allowOther: true, ...(spec.format === 'password' && { secret: true }) });
  }
  if (!questions.length && message) questions.push({ id: 'answer', prompt: message, allowOther: true });
  else if (message && questions.length && !questions[0].prompt.startsWith(message)) questions[0] = { ...questions[0], prompt: `${message}\n\n${questions[0].prompt}` };
  return questions;
}
export function elicitationContent(params, answers) {
  const properties = elicitationSchema(params).properties;
  if (!properties || typeof properties !== 'object' || !Object.keys(properties).length) {
    const text = answers?.answer?.[0] ?? '';
    return text ? { answer: text } : {};
  }
  const content = {};
  for (const [id, spec] of Object.entries(properties)) {
    const raw = answers?.[id]?.[0];
    if (raw == null || raw === '') continue;
    if (spec?.type === 'boolean') content[id] = raw === 'true';
    else if (spec?.type === 'number' || spec?.type === 'integer') { const number = Number(raw); content[id] = Number.isFinite(number) ? number : raw; }
    else if (Array.isArray(spec?.enum)) { const match = spec.enum.find(item => String(item) === raw); content[id] = match === undefined ? raw : match; }
    else content[id] = raw;
  }
  return content;
}

// A Codex question as Claude's AskUserQuestion: the same card, and the same record in the thread (the web's askedAnswers reads the answer sentence back).
const askedInput = questions => ({ questions: questions.map(q => ({ question: q.prompt, ...(q.header && { header: q.header }), options: (q.options ?? []).map(o => ({ label: o.label, ...(o.description && { description: o.description }) })), multiSelect: false })) });
const pairsOf = (questions, answers, shown = q => (answers?.[q.id] ?? []).join(', ')) => questions.map(q => `"${q.prompt}"="${shown(q)}"`).join(', ');
const answeredText = (questions, answers) => `Your questions have been answered: ${pairsOf(questions, answers, q => q.secret ? '(비공개)' : (answers?.[q.id] ?? []).join(', '))}. You can now continue with the user's answers in mind.`;
const PLAN_APPROVED = 'User has approved your plan. You can now start coding.';
const PLAN_REFUSED = "The user doesn't want to proceed with this plan.";
/** What Codex is told once an approved plan may be built: its turn ended with the plan, so this starts the next one. */
export const PLAN_BUILD = 'The user approved your plan. Implement it now.';

// JSON-RPC transport is shared; the agents retain ownership of authentication, tools and model calls.
// Codex's generated picture as a file in the chat's media folder, which /chat-media can read. Its base64 in the log was megabytes per picture.
const IMAGE_TYPES = [['\x89PNG', 'png'], ['\xff\xd8\xff', 'jpg'], ['RIFF', 'webp']];
export function keepGeneratedImage(item, mediaDir) {
  if (!mediaDir || typeof item.id !== 'string' || !/^[\w.-]+$/.test(item.id)) return null;
  try {
    const bytes = typeof item.result === 'string' && item.result ? Buffer.from(item.result, 'base64')
      : typeof item.savedPath === 'string' && /\.(png|jpe?g|webp)$/i.test(item.savedPath) ? readFileSync(item.savedPath) : null;
    if (!bytes?.length) return null;
    const head = bytes.subarray(0, 4).toString('latin1'), ext = IMAGE_TYPES.find(([magic]) => head.startsWith(magic))?.[1];
    if (!ext) return null;
    const file = path.join(mediaDir, `${item.id}.${ext}`);
    if (!existsSync(file)) writeFileSync(file, bytes, { mode: 0o600 });
    return file;
  } catch { return null; }
}

// Codex names a refused sign-in outright, or passes on the HTTP status of the request that failed for it.
const codexAuthFailed = turn => {
  const info = turn.status === 'failed' ? turn.error?.codexErrorInfo : null;
  return info === 'unauthorized' || (info && typeof info === 'object' && Object.values(info).some(value => value?.httpStatusCode === 401));
};

export function createChatProtocol(agent, { write, emit, fail, trusted = () => [], acpInstructions, mediaDir } = {}) {
  let acpTokens = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 };
  // Grok Build names each model's context window in session/new (`_meta.totalContextTokens`); the model in use decides the ring's size.
  const modelWindows = new Map(); let acpModel = null;
  const grokWindow = () => agent === 'grok' ? (modelWindows.get(acpModel) ?? 0) : 0;
  let nextId = 0, sessionId, turnId, startedAt = 0, textSerial = 0, said = false, config, capabilities = chatCapabilities(agent), compacting = false, disposed = false, runEverything = false, autoServers = [];
  let promptId = null; // ACP: the session/prompt request whose answer ends the running turn
  // Grok Build answers session/load by replaying the whole conversation as session/update notifications (that is how history is read, cli-conversations.js).
  // The chat already holds that history, so while the load is pending those updates are dropped: taken as live output they would stream the old text onto the last reply again.
  let loadingSession = false;
  const REPLAYED_UPDATES = new Set(['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan', 'subagent_spawned', 'subagent_state_update']);
  let acpPlan = null;
  // Codex: whether the running turn was started in Plan mode, and the plan it has presented so far ({ id, text }).
  let planTurn = false, turnPlan = null;
  // Codex ends its turn on a plan or an async question; Claude's turn waits for the user. So the end of such a turn is held back (`held`): the chat stays in the one turn
  // until the last card is decided, and then the next Codex turn goes on inside it (goOn). `owed`: the decisions Codex has not heard yet; `lines`: what was steered in meanwhile;
  // `telling`: decisions steered into the running turn. A turn that is just ending may refuse them, or take them and end unread: only their echo says they were heard.
  let held = false, owed = [], lines = [], telling = null;
  const codexAgents = new Map(); // the subagents of this chat, by thread
  const mcpCalls = new Map(), refusals = new Map(); // Codex: the running MCP call by `server/tool` (its approval does not name it), and why the auto review refused an item
  const codexReviews = new Map(), usedCodexReviews = new Set(); // what the auto review refused in this turn, as Codex takes it back (codex-guardian.js)
  let codexReviewTurn;
  const pending = new Map(), approvals = new Map(), chunks = new Map(), skills = new Map();
  const send = value => write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
  // ACP agents report a missing session as -32602 "Invalid params"; the useful text is data.message ("Session … not found").
  const agentFault = error => {
    const detail = typeof error?.data?.message === 'string' ? error.data.message : '';
    const message = typeof error?.message === 'string' && error.message ? error.message : '에이전트 요청이 실패했습니다.';
    return Object.assign(fault('AGENT_PROTOCOL', detail && !message.includes(detail) ? `${message}: ${detail}` : message, 502), { data: error?.data });
  };
  const request = (method, params = {}, timeoutMs = 30_000) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = timeoutMs ? setTimeout(() => { pending.delete(id); reject(fault('AGENT_TIMEOUT', `${agent}: ${method} 응답 시간이 초과되었습니다.`, 504)); }, timeoutMs) : null;
    pending.set(id, { resolve, reject, timer });
    void send({ id, method, params }).catch(error => { clearTimeout(timer); pending.delete(id); reject(error); });
  });
  const publishCapabilities = () => emit({ kind: 'capabilities', capabilities });
  const result = (status = 'success', text = '', extra = {}) => {
    if (disposed) return;
    acpPlan = null;
    withdraw('답변하지 않고 끝난 질문입니다.');
    // A subagent works on after the main turn: what it asks still waits for the user, unless they stopped.
    for (const [id, raw] of [...approvals]) if (status === 'interrupted' || !codexAgents.has(raw.params?.threadId)) {
      if (codexAgents.has(raw.params?.threadId)) void send({ id: raw.id, ...(raw.method.endsWith('/requestApproval') && raw.method !== 'item/permissions/requestApproval' ? { result: { decision: 'decline' } } : { error: { code: -32000, message: 'The user stopped.' } }) }).catch(() => {});
      approvals.delete(id); emit({ kind: 'approval', phase: 'cancel', requestId: id });
    }
    turnId = null; planTurn = false; turnPlan = null; held = false; lines = [];
    const durationMs = startedAt ? Date.now() - startedAt : 0; startedAt = 0;
    emit({ kind: 'result', status, text, costUsd: null, durationMs, ...extra });
  };
  // `role` as Claude's messages have it: whoever reads the events tells the agent's messages by it.
  const message = (id, blocks, extra = {}) => emit({ kind: 'message', role: 'assistant', id, blocks, ...extra });
  const approval = (raw, tool, input, extra = {}) => {
    const id = String(raw.id); approvals.set(id, raw);
    emit({ kind: 'approval', phase: 'request', requestId: id, tool, input, suggestions: [], ...(codexAgents.has(raw.params?.threadId) && { asker: codexAgents.get(raw.params.threadId).toolUseId }), ...extra });
  };
  // The two cards ADE raises for Codex itself: no request of the app-server waits behind them, so the decision is recorded here and Codex hears it with goOn.
  // The event says so (`ade`): such a card can still be decided after the chat was closed and opened again (adopt).
  function raise(kind, itemId, tool, input, params, extra) {
    approval({ id: `${kind}:${itemId}`, ade: kind, params: { ...params, itemId } }, tool, input, { toolUseId: itemId, ade: kind, ...extra });
  }
  const cardsWait = () => [...approvals.values()].some(raw => raw.ade);
  const settleTool = (toolUseId, content, isError = false) => emit({ kind: 'tool_result', toolUseId, isError, content });
  function withdraw(reason) {
    for (const [id, raw] of [...approvals]) if (raw.ade) { approvals.delete(id); emit({ kind: 'approval', phase: 'cancel', requestId: id }); settleTool(raw.params.itemId, reason, true); }
  }
  // A question of an async tool: Codex already went on (or ended its turn), so its answer goes out with goOn. A model that asks the same again gets no second card.
  function askLater(item) {
    const questions = item.questions.flatMap((q, index) => typeof q?.title === 'string' && q.title.trim() ? [{ id: `q${index}`, prompt: q.title, allowOther: true, options: (q.options ?? []).map(label => ({ id: label, label })) }] : []);
    if (!questions.length) return false;
    const input = askedInput(questions), same = JSON.stringify(input);
    if ([...approvals.values()].some(raw => raw.ade === 'ask' && raw.params.same === same)) return true;
    message(item.id, [{ type: 'tool_use', id: item.id, name: 'AskUserQuestion', input }]);
    raise('ask', item.id, 'AskUserQuestion', input, { questions, same }, { questions });
    return true;
  }
  async function startTurn(input) {
    turnPlan = null; planTurn = config.permissionMode === 'plan' && !config.side;
    // Named with every turn: a thread keeps the mode of its last one, so the turn that builds an approved plan has to leave Plan mode. The settings beat `model` and
    // `effort` below, and null instructions are Codex's own for the mode. A chat taken over from an older server does not know its model: only then it is left out.
    const model = config.model ?? config.threadModel, collaborationMode = model && { mode: planTurn ? 'plan' : 'default', settings: { model, reasoning_effort: config.effort ?? config.threadEffort ?? null, developer_instructions: null } };
    if (!collaborationMode) planTurn = false;
    const response = await request('turn/start', { threadId: sessionId, input, ...(collaborationMode && { collaborationMode }), ...codexPermissions(config.permissionMode, config.cwd, config.addDirs, ...sandboxOf(config)), ...(config.model && { model: config.model }), ...(config.effort && { effort: config.effort }) }); turnId = response.turn.id;
  }
  // Codex hears what the user decided: in the running turn when there is one, else in a turn that carries the held one on. Nothing goes out while a card still waits;
  // with nothing to say (a plan refused without a word, or handed to another model) the held turn ends here. `model` and `effort`: what the user picked while the card waited.
  async function goOn({ model, effort } = {}) {
    if (disposed || cardsWait() || (!held && !(owed.length && turnId))) return;
    const words = owed, steered = held ? lines : [];
    if (held && !words.length && !steered.length) { result(); return; }
    const told = words.map(text => ({ type: 'text', text })); owed = [];
    if (!held) {
      telling = [...(telling ?? []), ...words];
      await request('turn/steer', { threadId: sessionId, expectedTurnId: turnId, input: told }).catch(() => {}); // refused: told again when the turn ends
      return;
    }
    held = false; lines = [];
    if (model && model !== (config.model ?? config.threadModel)) config.threadEffort = undefined;
    if (model) config.model = model;
    if (effort) config.effort = effort;
    try {
      await startTurn([...told, ...steered.flatMap(line => line.input)]);
      for (const line of steered) emit({ kind: 'codex_user_echo', clientId: line.clientId, text: line.text, images: line.images });
    } catch (error) { owed = [...words, ...owed]; result('failed', `결정한 내용을 Codex에 전하지 못했습니다. 다음 메시지와 함께 전합니다. ${error.message ?? ''}`.trim()); }
  }
  function acpModeUpdate(modeId) {
    const permissionMode = modeId === 'agent' ? 'default' : modeId;
    if (config) config.permissionMode = permissionMode;
    emit({ kind: 'settings', permissionMode });
  }
  function acpInfo(info) {
    if (info.models) {
      for (const item of info.models.availableModels ?? []) if (Number.isSafeInteger(item._meta?.totalContextTokens) && item._meta.totalContextTokens > 0) modelWindows.set(item.modelId, item._meta.totalContextTokens);
      capabilities.catalog = (info.models.availableModels ?? []).map(item => ({ id: item.modelId, name: item.name, family: '', window: modelWindows.get(item.modelId) ?? 0, main: true }));
      if (info.models.currentModelId) { acpModel = info.models.currentModelId; emit({ kind: 'session', sessionId, model: info.models.currentModelId }); }
    }
    if (info.modes) {
      capabilities.permissionModes = (info.modes.availableModes ?? []).map(item => item.id === 'agent' ? 'default' : item.id);
      if (info.modes.currentModeId) acpModeUpdate(info.modes.currentModeId);
    }
    if (info.configOptions) {
      capabilities.configOptions = normalizeAcpOptions(info.configOptions);
      const model = capabilities.configOptions.find(option => option.id === 'model' || option.category === 'model');
      if (model) {
        capabilities.modelConfigId = model.id;
        capabilities.catalog = model.options.map(item => ({ id: item.value, name: item.name, family: '', window: modelWindows.get(item.value) ?? 0, main: true }));
        acpModel = model.currentValue;
        emit({ kind: 'session', sessionId, model: model.currentValue });
      }
      const effort = acpEffortOption(capabilities.configOptions);
      capabilities.efforts = effort?.options.map(item => item.value) ?? [];
      capabilities.effortConfigId = effort?.id;
      emit({ kind: 'settings', effort: effort?.currentValue ?? null });
    }
    const window = grokWindow();
    if (window > 0) emit({ kind: 'usage', contextWindow: window });
    publishCapabilities();
  }
  // An item is stored once, when it completes. A started tool is shown live (it may wait for an approval meanwhile); started text and reasoning
  // arrive as deltas. Storing both phases wrote every item twice.
  function codexAgentActivity(thread, { status, report, path, prompt, model, effort } = {}) {
    if (typeof thread !== 'string' || !thread || thread === sessionId) return;
    let entry = codexAgents.get(thread);
    const toolUseId = `codex-agent:${thread}`;
    if (!entry || (prompt && !entry.prompt)) {
      entry = { ...entry, toolUseId, prompt: prompt ?? entry?.prompt };
      codexAgents.set(thread, entry);
      message(toolUseId, [{ type: 'tool_use', id: toolUseId, name: 'Agent', input: { description: path?.replace(/^\/root\//, '') || 'Codex 서브에이전트', prompt, model, effort, run_in_background: true } }]);
    }
    if (!status || status === entry.status) return;
    const running = ['running', 'pendingInit'].includes(status), wasRunning = ['running', 'pendingInit'].includes(entry.status);
    entry.status = status;
    if (running) {
      if (!wasRunning) emit({ kind: 'task', phase: 'start', toolUseId, taskId: thread, background: true });
      return;
    }
    emit({ kind: 'task', phase: 'end', toolUseId, taskId: thread, status: status === 'completed' ? 'completed' : status === 'errored' ? 'failed' : 'stopped', report: typeof report === 'string' ? report : '' });
  }
  function codexItem(item, completed, atTurn, parentToolUseId) {
    const parent = parentToolUseId ? { parentToolUseId } : {};
    const show = (id, blocks, extra) => message(id, blocks, { ...extra, ...parent });
    const extra = completed && item.type === 'agentMessage' ? { uuid: item.id, turnId: atTurn } : {};
    // The plan of a Plan mode turn is Claude's ExitPlanMode: the same card and record. Its approval is asked when the turn has ended (turn/completed).
    if (item.type === 'plan' && planTurn && !parentToolUseId) {
      if (!completed) { emit({ kind: 'delta', phase: 'tool', messageId: item.id, index: 0, id: item.id, name: 'ExitPlanMode', input: {} }); return; }
      if (!item.text?.trim()) return;
      turnPlan = { id: item.id, text: item.text };
      message(item.id, [{ type: 'tool_use', id: item.id, name: 'ExitPlanMode', input: { plan: item.text } }]);
    }
    else if (item.type === 'agentMessage' || item.type === 'plan') {
      const questions = item.type === 'agentMessage' && item.delivery === 'async' && Array.isArray(item.questions) ? item.questions : null;
      if (questions && config && !parentToolUseId && (!completed || askLater(item))) return;
      if (completed) show(item.id, [{ type: 'text', text: item.text ?? '', ...(questions?.length && !parentToolUseId && { questions }) }], extra);
    }
    else if (item.type === 'reasoning') { if (completed) show(item.id, [{ type: 'thinking', text: [...(item.summary ?? []), ...(item.content ?? [])].join('\n') }]); }
    else if (item.type === 'subAgentActivity') {
      if (completed) codexAgentActivity(item.agentThreadId, { status: { started: 'running', completed: 'completed', interrupted: 'interrupted' }[item.kind], path: item.agentPath, model: item.model, effort: item.reasoningEffort });
    } else if (!parentToolUseId && item.type === 'collabAgentToolCall') {
      if (completed) for (const thread of new Set([...(item.receiverThreadIds ?? []), ...Object.keys(item.agentsStates ?? {})])) {
        const known = item.agentsStates?.[thread];
        if (item.tool === 'spawnAgent' || codexAgents.has(thread)) codexAgentActivity(thread, { status: known?.status ?? (item.tool === 'spawnAgent' ? item.status === 'failed' ? 'errored' : 'pendingInit' : undefined), report: known?.message,
          ...(item.tool === 'spawnAgent' && { prompt: item.prompt, model: item.model, effort: item.reasoningEffort }) });
      }
      if (completed && (item.tool !== 'spawnAgent' || !item.receiverThreadIds?.length)) {
        const input = item.prompt ? { description: item.prompt } : {};
        show(item.id, [{ type: 'tool_use', id: item.id, name: item.tool, input }]);
        emit({ kind: 'tool_result', toolUseId: item.id, isError: item.status === 'failed', content: Object.values(item.agentsStates ?? {}).map(state => state.message || state.status).join('\n') || '완료' });
      }
    } else if (item.type === 'contextCompaction') { if (completed && !parentToolUseId) emit({ kind: 'compact', trigger: compacting ? 'manual' : 'auto', preTokens: finiteCount(item.preTokens), postTokens: finiteCount(item.postTokens) }); }
    else if (item.type === 'userMessage') {
      if (completed && !parentToolUseId && telling) { const heard = (item.content ?? []).map(part => part.text); telling = telling.filter(words => !heard.includes(words)); if (!telling.length) telling = null; }
      if (completed && !parentToolUseId) emit({ kind: 'codex_user_echo', clientId: item.clientId,
        text: (item.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n'),
        images: (item.content ?? []).filter(part => /image/i.test(part.type)).length });
    } else if (item.type === 'imageGeneration') {
      const input = typeof item.revisedPrompt === 'string' && item.revisedPrompt ? { prompt: item.revisedPrompt } : {};
      if (!completed) { emit({ kind: 'delta', phase: 'tool', messageId: item.id, index: 0, id: item.id, name: 'imageGeneration', input, ...parent }); return; }
      show(item.id, [{ type: 'tool_use', id: item.id, name: 'imageGeneration', input }]);
      const failed = item.status === 'failed' || item.status === 'declined' || Boolean(item.failure);
      const content = failed ? (item.failure?.type === 'usageLimitExceeded' ? '이미지 생성 한도를 넘었습니다.' : '이미지를 만들지 못했습니다.')
        : keepGeneratedImage(item, mediaDir) ?? (item.result || item.savedPath || '완료');
      emit({ kind: 'tool_result', toolUseId: item.id, isError: failed, content });
    } else {
      if (item.type === 'mcpToolCall') { const key = `${item.server}/${item.tool}`; if (completed) mcpCalls.delete(key); else mcpCalls.set(key, item.id); }
      const refusal = completed && item.status === 'declined' ? refusals.get(item.id) : undefined; refusals.delete(item.id);
      // An MCP call carries the name Claude gives it and its plain answer as text, so the cards and marks that go by the tool work here too (mcp-call.js).
      const mcp = item.type === 'mcpToolCall';
      const name = item.type === 'commandExecution' ? 'Bash' : item.type === 'fileChange' ? 'Patch'
        : mcp && item.server && item.tool ? mcpToolName(item.server, item.tool) : item.tool ?? item.type;
      const input = item.type === 'commandExecution' ? { command: item.command, cwd: item.cwd } : item.type === 'fileChange' ? { changes: item.changes }
        : item.arguments ?? { query: item.query, path: item.path, description: item.prompt ?? item.review };
      if (!completed) { emit({ kind: 'delta', phase: 'tool', messageId: item.id, index: 0, id: item.id, name, input, ...parent }); return; }
      show(item.id, [{ type: 'tool_use', id: item.id, name, input }]);
      const output = item.result ?? item.error ?? item.changes ?? item.results ?? '완료';
      if (completed) emit({ kind: 'tool_result', toolUseId: item.id, isError: item.status === 'failed' || item.status === 'declined' || item.result?.isError === true || (item.exitCode != null && item.exitCode !== 0),
        content: refusal !== undefined ? autoReviewDenied(refusal) : item.status === 'declined' ? '승인되지 않아 실행하지 않았습니다.' : mcp ? mcpResultText(item.result, item.error, item.server) : item.aggregatedOutput ?? (typeof output === 'string' ? output : JSON.stringify(output)) });
    }
  }
  // An ACP agent streams a turn's text as one run per stretch between tools: `<turn>-text-<n>` (and `-thinking-<n>`).
  // A subagent's text uses its own serial so it is not glued onto the parent turn.
  const acpChildren = new Map(); // subagent session id -> { toolUseId, serial }
  const acpTextId = (phase, child) => child ? `${child.toolUseId}-${phase}-${child.serial}` : `${turnId}-${phase}-${textSerial}`;
  function acpFlush(child) {
    let stored = false;
    for (const phase of ['thinking', 'text']) {
      const id = acpTextId(phase, child), content = chunks.get(id);
      if (typeof content === 'string' && content.trim()) { message(id, [{ type: phase, text: content }], { ...(phase === 'text' && { uuid: id }), ...(child && { parentToolUseId: child.toolUseId }) }); stored = true; if (phase === 'text' && !child) said = true; }
      chunks.delete(id);
    }
    return stored;
  }
  // Parent text and every subagent's buffered text. A turn can end while a child still holds a chunk.
  function flushAcpOutput() {
    let stored = acpFlush();
    if (stored) textSerial += 1;
    for (const child of acpChildren.values()) if (acpFlush(child)) { child.serial += 1; stored = true; }
    return stored;
  }
  const acpTaskStatus = state => state === 'completed' ? 'completed' : state === 'failed' ? 'failed' : 'stopped';
  const acpSubagentDone = state => /^(completed|failed|cancelled|canceled|stopped|error)$/i.test(String(state ?? ''));
  function acpToolShape(item) {
    const mcp = acpMcpCall(item);
    if (mcp) return mcp;
    const raw = item.rawInput && typeof item.rawInput === 'object' ? item.rawInput : {};
    const task = raw._toolName === 'task' || /^Task:/.test(item.title ?? '');
    const name = item.kind === 'execute' ? 'Bash' : item.kind === 'edit' ? 'Patch' : task ? 'Task' : item.title ?? item.kind ?? 'Tool';
    if (name !== 'Task') return { name, input: { ...raw, description: item.title, content: item.content, locations: item.locations } };
    const description = typeof raw.description === 'string' && raw.description.trim() ? raw.description.trim() : String(item.title ?? '').replace(/^Task:\s*/, '').trim() || '서브에이전트';
    return { name, input: { description, prompt: typeof raw.prompt === 'string' ? raw.prompt : '', subagent_type: typeof raw.subagentType === 'string' && raw.subagentType ? raw.subagentType : 'subagent', ...(typeof raw.model === 'string' && raw.model && { model: raw.model }) } };
  }
  const codexWindows = {}; // the plan windows as last reported: a refused turn names no window of its own
  function requestResolved({ requestId }) {
    const id = String(requestId), raw = approvals.get(id); approvals.delete(id);
    if (raw?.asked) settleTool(raw.params.itemId, '답변하지 않고 끝난 질문입니다.', true);
    emit({ kind: 'approval', phase: 'cancel', requestId: id });
  }
  function notification(method, params) {
    if (agent === 'codex') {
      if (params.threadId && params.threadId !== sessionId) {
        const worker = codexAgents.get(params.threadId);
        if (!worker) return;
        if (method === 'item/completed') codexItem(params.item, true, params.turnId, worker.toolUseId);
        if (method === 'serverRequest/resolved') requestResolved(params);
        if (method === 'turn/started') { worker.turnId = params.turn.id; codexAgentActivity(params.threadId, { status: 'running' }); }
        if (method === 'turn/completed') {
          worker.turnId = null;
          codexAgentActivity(params.threadId, { status: params.turn.status === 'failed' ? 'errored' : params.turn.status, report: params.turn.error?.message });
        }
        return;
      }
      if (method === 'thread/name/updated') { const event = agentTitle(params.threadName ?? params.thread_name ?? params.name); if (event) emit(event); return; }
      if (method === 'account/rateLimits/updated') {
        for (const key of ['primary', 'secondary']) if (params.rateLimits?.[key]) codexWindows[key] = params.rateLimits[key];
        emit({ kind: 'windows', rateLimits: params.rateLimits });
      }
      else if (method === 'thread/prediction/updated') { if (params.result?.type === 'completed' && typeof params.result.text === 'string') emit({ kind: 'suggestion', text: params.result.text }); }
      else if (method === 'turn/plan/updated') emit({ kind: 'todos', list: params.plan });
      else if (method === 'turn/started') {
        turnId = params.turn.id; startedAt ||= Date.now();
        if (params.threadId === sessionId && turnId !== codexReviewTurn) {
          codexReviewTurn = turnId;
          codexReviews.clear(); usedCodexReviews.clear();
        }
      }
      else if (method === 'model/rerouted') emit({ kind: 'settings', model: params.toModel, from: params.fromModel, reason: params.reason, by: 'agent' });
      else if (method === 'item/autoApprovalReview/completed') {
        const review = codexDeniedReview(params);
        if (review && params.targetItemId) refusals.set(params.targetItemId, review.event.reason);
        if (!review || usedCodexReviews.has(params.reviewId)) return;
        if (review.payload && params.threadId === sessionId && params.turnId === codexReviewTurn) {
          codexReviews.delete(params.reviewId);
          codexReviews.set(params.reviewId, review);
          if (codexReviews.size > 10) codexReviews.delete(codexReviews.keys().next().value);
        }
        emit(review.event);
      }
      else if (method === 'item/started' || method === 'item/completed') codexItem(params.item, method === 'item/completed', params.turnId);
      else if (method === 'item/agentMessage/delta' || method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta' || method === 'item/plan/delta') {
        if (method === 'item/plan/delta' && planTurn) return; // the card shows the plan whole
        const key = params.itemId, phase = method.includes('reasoning') ? 'thinking' : 'text';
        if (!chunks.has(key)) { chunks.set(key, method); emit({ kind: 'delta', phase: 'start', messageId: key }); }
        // Reasoning summary and reasoning text share one thinking block; a switch between them starts a new paragraph instead of gluing words together.
        const switched = chunks.get(key) !== method; chunks.set(key, method);
        emit({ kind: 'delta', phase, index: 0, messageId: key, text: (switched ? '\n\n' : '') + (params.delta ?? '') });
      } else if (method === 'thread/tokenUsage/updated') {
        const value = params.tokenUsage;
        emit({ kind: 'usage', tokens: usage(value.total), contextTokens: value.last.totalTokens, contextWindow: value.modelContextWindow });
      } else if (method === 'turn/completed') {
        chunks.clear(); compacting = false;
        if (telling) { owed = [...telling, ...owed]; telling = null; }
        if (params.turn.status === 'failed' && params.turn.error?.codexErrorInfo === 'usageLimitExceeded') { const limit = codexLimitEvent(codexWindows, { message: params.turn.error.message }); if (limit) emit(limit); }
        if (params.turn.status === 'completed' && (turnPlan || cardsWait() || owed.length)) {
          const plan = turnPlan; held = true; turnId = null; planTurn = false; turnPlan = null;
          if (plan) raise('plan', plan.id, 'ExitPlanMode', { plan: plan.text }, {});
          else void goOn(); // an answer the ended turn no longer took
          return;
        }
        result(params.turn.status === 'interrupted' ? 'interrupted' : params.turn.status === 'failed' ? 'failed' : 'success', params.turn.error?.message ?? '', codexAuthFailed(params.turn) ? { authFailed: true } : {}); }
      else if (method === 'error' && !params.willRetry) emit({ kind: 'error', message: params.error?.message ?? 'Codex 오류' });
      else if (method === 'serverRequest/resolved') requestResolved(params);
      return;
    }
    // Grok says when it takes an interjected line into the running turn: the card of that steer becomes a message of the thread.
    if (agent === 'grok' && method === '_x.ai/session/interjection' && (!params.sessionId || params.sessionId === sessionId)) { emit({ kind: 'steer_echo', text: String(params.text ?? '') }); return; }
    if (method !== 'session/update') return;
    const update = params.update ?? {}, type = update.sessionUpdate;
    if (loadingSession && REPLAYED_UPDATES.has(type)) return;
    // Subagent steps arrive on their own session id. Anything else for a session we do not know is not this chat.
    const child = params.sessionId && params.sessionId !== sessionId ? acpChildren.get(params.sessionId) : null;
    // Spawn and the terminal state name the child session themselves, so they are accepted before that session is known.
    const subagentNotice = type === 'subagent_spawned' || type === 'subagent_state_update';
    if (params.sessionId && sessionId && params.sessionId !== sessionId && !child && !subagentNotice) return;
    const parent = child ? { parentToolUseId: child.toolUseId } : {};
    if (type === 'subagent_spawned') {
      const toolUseId = update._meta?.cursor?.toolCallId || update.subagentSessionId;
      if (update.subagentSessionId && toolUseId) acpChildren.set(update.subagentSessionId, { toolUseId, serial: 0 });
      if (!toolUseId) return;
      const description = typeof update.task === 'string' && update.task.trim() ? update.task.trim() : (typeof update.name === 'string' && update.name.trim() ? update.name.trim() : '서브에이전트');
      const agentType = typeof update.name === 'string' && update.name.trim() ? update.name.trim() : 'subagent';
      emit({ kind: 'task', phase: 'start', toolUseId, description, agentType, background: false });
      if (!chunks.has(toolUseId)) message(toolUseId, [{ type: 'tool_use', id: toolUseId, name: 'Task', input: { description, prompt: typeof update.task === 'string' ? update.task : '', subagent_type: agentType } }]);
      chunks.set(toolUseId, { ...(chunks.get(toolUseId) ?? {}), spawned: true });
      return;
    }
    if (type === 'subagent_state_update') {
      if (!acpSubagentDone(update.state)) return;
      const known = acpChildren.get(update.subagentSessionId);
      if (known) acpFlush(known);
      const toolUseId = known?.toolUseId || update._meta?.cursor?.toolCallId || update.subagentSessionId;
      if (toolUseId) emit({ kind: 'task', phase: 'end', toolUseId, status: acpTaskStatus(update.state), report: '' });
      return;
    }
    if (type === 'agent_message_chunk' || type === 'agent_thought_chunk') {
      const phase = type === 'agent_thought_chunk' ? 'thinking' : 'text', messageId = acpTextId(phase, child);
      const text = update.content?.text ?? '';
      const old = chunks.get(messageId) ?? '';
      const combined = old + text;
      chunks.set(messageId, combined);
      emit({ kind: 'delta', phase, index: 0, messageId, text, ...parent });
    } else if (type === 'tool_call' || type === 'tool_call_update') {
      // Text and thoughts said before this tool are stored under the id they streamed with (so the screen keeps the same item) and later text starts a new one.
      if (child) { if (acpFlush(child)) child.serial += 1; }
      else if (acpFlush()) textSerial += 1;
      const old = chunks.get(update.toolCallId) ?? {}, item = { ...old, ...update };
      const shape = acpToolShape(item);
      const block = { type: 'tool_use', id: update.toolCallId, name: shape.name, input: shape.input };
      // Updates repeat the call many times over; only a change is stored (status-only updates change nothing that is drawn).
      const shown = JSON.stringify(block);
      if (shown !== old.shown) message(update.toolCallId, [block], parent);
      const finished = item.status === 'completed' || item.status === 'failed';
      if (finished && !old.finished) {
        const parts = Array.isArray(item.content) ? item.content : [];
        emit({ kind: 'tool_result', toolUseId: update.toolCallId, isError: item.status === 'failed', ...parent,
          content: typeof item.content === 'string' ? item.content : parts.map(part => part.type === 'content' ? (part.content?.type === 'image' && typeof part.content.data === 'string' ? `data:${part.content.mimeType || 'image/png'};base64,${part.content.data}` : part.content?.text ?? `[${part.content?.type}]`) : part.type === 'diff' ? `${part.path}\n${part.newText}` : JSON.stringify(part)).join('\n') });
      }
      chunks.set(update.toolCallId, { ...item, shown, finished: finished || old.finished });
    } else if (type === 'plan') { if (!child) emit({ kind: 'todos', list: update.entries }); }
    else if (type === 'available_commands_update') {
      const commands = mergeAcpCommands((update.availableCommands ?? []).flatMap(item => {
        if (!item || typeof item.name !== 'string') return [];
        const hint = typeof item.input?.hint === 'string' ? item.input.hint : '';
        return [{ name: item.name, description: typeof item.description === 'string' ? item.description : '', ...(hint ? { hint } : {}) }];
      }));
      emit({ kind: 'session', sessionId, slashCommands: commands.map(item => item.name), commands });
    }
    else if (type === 'config_option_update') acpInfo({ configOptions: update.configOptions });
    else if (type === 'current_model_update') { acpModel = update.currentModelId; emit({ kind: 'session', sessionId, model: update.currentModelId }); if (grokWindow() > 0) emit({ kind: 'usage', contextWindow: grokWindow() }); }
    else if (type === 'current_mode_update' && !child) acpModeUpdate(update.currentModeId);
    else if (type === 'usage_update') emit({ kind: 'usage', contextTokens: update.used, contextWindow: update.size, contextSource: 'acp',
      ...(update.cost?.currency === 'USD' && Number.isFinite(update.cost.amount) && update.cost.amount >= 0 && { costUsd: update.cost.amount }) });
    else if (type === 'session_info_update') { const event = agentTitle(update.title); if (event) emit(event); }
  }
  // Bypass answers command, file-change and permission requests itself. Questions (requestUserInput) are never answered for the user.
  // An MCP tool's approval comes either as a question whose ids are `mcp_tool_call_approval_*` or as an elicitation tagged with an approval kind in _meta;
  // both are permission prompts, not questions for the user. A server's own form (an elicitation without that tag) still reaches the user.
  const mcpApprovalQuestions = raw => raw.method === 'item/tool/requestUserInput' && Array.isArray(raw.params?.questions) && raw.params.questions.length > 0 && raw.params.questions.every(q => /^mcp_tool_call_approval/i.test(String(q.id)));
  const mcpApprovalElicitation = raw => raw.method === 'mcpServer/elicitation/request' && Object.keys(raw.params?._meta ?? {}).some(key => /approval/i.test(key));
  const autoAcceptable = raw => agent === 'codex' && config?.permissionMode === 'bypassPermissions' && (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval'].includes(raw.method) || mcpApprovalQuestions(raw) || mcpApprovalElicitation(raw));
  // The plain "allow" choice (once), not "always"/"session" ones: bypass decides again for each request.
  const allowOption = options => (options ?? []).find(o => /^(allow|accept|yes|approve)\b/i.test(o.label) && !/always|session|forever/i.test(o.label)) ?? (options ?? []).find(o => /allow|accept|approve/i.test(o.label) && !/always|deny|decline|cancel/i.test(o.label)) ?? options?.[0];
  async function autoAccept(id, announced = true) {
    const raw = approvals.get(id); if (!raw || !autoAcceptable(raw)) return;
    const p = raw.params ?? {};
    const response = raw.method === 'item/permissions/requestApproval' ? { permissions: p.permissions, scope: 'turn' }
      : raw.method === 'item/tool/requestUserInput' ? { answers: Object.fromEntries(p.questions.map(q => [q.id, { answers: [allowOption(q.options)?.label].filter(Boolean) }])) }
      : raw.method === 'mcpServer/elicitation/request' ? { action: 'accept', content: null }
      : { decision: 'accept' };
    approvals.delete(id); if (announced) emit({ kind: 'approval', phase: 'cancel', requestId: id });
    await send({ id: raw.id, result: response });
  }
  // A built-in plugin's MCP tool (the agent bus) needs no prompt. An ACP agent names an MCP tool in the request's title; shell, file and fetch kinds never match.
  const autoApprovedTool = toolCall => autoServers.length > 0 && [undefined, 'other'].includes(toolCall?.kind) && typeof toolCall?.title === 'string' && autoServers.some(name => toolCall.title.includes(name));
  // Run Everything: accept once (never "always", so turning it off takes effect on the next request). Some builds sometimes label the once choice `allow` instead of `allow_once`.
  const acpAllowOnceOption = options => {
    const list = options ?? [];
    return list.find(o => o.kind === 'allow_once')
      ?? list.find(o => o.kind === 'allow')
      ?? list.find(o => typeof o.kind === 'string' && o.kind.startsWith('allow') && o.kind !== 'allow_always')
      ?? list.find(o => o.kind !== 'reject_once' && o.kind !== 'allow_always');
  };
  function autoAllowAcp(raw, { required = false } = {}) {
    const option = acpAllowOnceOption(raw.params?.options);
    if (!option) {
      if (!required) return false;
      void send({ id: raw.id, error: { code: -32602, message: '허용 선택지가 없습니다.' } });
      return true;
    }
    void send({ id: raw.id, result: { outcome: { outcome: 'selected', optionId: option.optionId } } });
    return true;
  }
  function acpPrompt(text, images = []) {
    // The agent interprets leading slash commands itself, so send those verbatim.
    const instructions = /^\s*\/[^\s/]+(?:\s|$)/.test(text) ? undefined : acpInstructions?.();
    const prompt = [...images.map(image => ({ type: 'image', mimeType: image.mime, data: image.data })),
      { type: 'text', text: instructions ? acpPromptText(text, instructions) : text }];
    promptId = nextId + 1;
    void request('session/prompt', { sessionId, prompt }, 0).then(promptDone, promptFailed);
  }
  async function setAcpMode(permissionMode) {
    const info = await request('session/set_mode', { sessionId, modeId: modeOf(permissionMode, agent) });
    config.permissionMode = permissionMode;
    return info;
  }
  async function buildAcpPlan(plan) {
    plan.starting = true;
    try {
      await setAcpMode('default');
      if (disposed) return;
      emit({ kind: 'session', sessionId, permissionMode: 'default' });
      if (acpPlan !== plan) { result('interrupted'); return; }
      acpPlan = null;
      turnId = `acp-${randomUUID()}`; textSerial = 0; said = false; chunks.clear();
      emit({ kind: 'delta', phase: 'start', messageId: acpTextId('text') });
      acpPrompt(`사용자가 아래 계획을 승인했습니다. 이 계획대로 구현을 시작하세요.\n\n${plan.text}`);
    } catch (error) {
      if (acpPlan !== plan) result('interrupted');
      else result('failed', `계획 실행을 시작하지 못했습니다. ${error.message}`);
    }
  }
  function promptDone(response) {
    if (disposed) return;
    promptId = null;
    const flushed = flushAcpOutput();
    const hasOutput = said || flushed || [...chunks.values()].some(value => typeof value === 'object');
    const status = response.stopReason === 'cancelled' ? 'interrupted' : response.stopReason === 'end_turn' && hasOutput ? 'success' : 'failed';
    const u = response.usage;
    // Grok Build reports the whole turn in the answer's _meta: inputTokens counts the cached part too, and totalTokens is what the context holds now.
    const g = agent === 'grok' ? response._meta : null;
    if (g?.usage && [g.usage.inputTokens, g.usage.outputTokens].every(value => Number.isSafeInteger(value) && value >= 0)) {
      const read = Math.max(0, g.usage.cachedReadTokens ?? 0), write = Math.max(0, g.usage.cacheCreationTokens ?? 0);
      acpTokens.input += Math.max(0, g.usage.inputTokens - read - write); acpTokens.output += g.usage.outputTokens; acpTokens.cacheRead += read; acpTokens.cacheCreate += write;
      emit({ kind: 'usage', tokens: { ...acpTokens }, ...(Number.isSafeInteger(g.totalTokens) && g.totalTokens > 0 && { contextTokens: g.totalTokens, contextSource: 'acp' }), ...(grokWindow() > 0 && { contextWindow: grokWindow() }) });
    }
    else if (u && ['inputTokens', 'outputTokens'].every(key => Number.isSafeInteger(u[key]) && u[key] >= 0)
      && ['cachedReadTokens', 'cachedWriteTokens'].every(key => Number.isSafeInteger(u[key] ?? 0) && (u[key] ?? 0) >= 0)) {
      const tokens = { input: u.inputTokens, output: u.outputTokens, cacheRead: u.cachedReadTokens ?? 0, cacheCreate: u.cachedWriteTokens ?? 0 };
      for (const key of Object.keys(tokens)) acpTokens[key] += Math.max(0, tokens[key]);
      emit({ kind: 'usage', tokens: { ...acpTokens } });
    }
    // The approval only completes the agent's plan tool. Start implementation after the planning prompt returns.
    if (acpPlan && response.stopReason === 'end_turn') { void buildAcpPlan(acpPlan); return; }
    result(status, status === 'failed' ? `${hasOutput ? 'Grok Build 응답이 완료되지 않았습니다' : 'Grok Build가 표시할 응답 없이 종료되었습니다'} (${response.stopReason}). 다시 시도하세요.` : '');
  }
  function promptFailed(error) {
    if (disposed) return;
    promptId = null;
    result('failed', error?.message ?? ''); fail?.(error);
  }
  function serverRequest(raw) {
    const p = raw.params ?? {};
    if (agent === 'codex') {
      if (p.threadId && p.threadId !== sessionId && !codexAgents.has(p.threadId)) { void send({ id: raw.id, error: { code: -32602, message: 'Unknown thread' } }); return; }
      if (autoAcceptable(raw)) { approvals.set(String(raw.id), raw); void autoAccept(String(raw.id), false); return; }
      if (raw.method === 'item/commandExecution/requestApproval' || raw.method === 'item/fileChange/requestApproval') {
        const choices = p.availableDecisions;
        approval(raw, raw.method.includes('commandExecution') ? 'Bash' : 'Patch', { command: p.command, description: p.reason, changes: p.changes },
          { suggestions: !choices || choices.includes('acceptForSession') ? ['session'] : [], toolUseId: p.itemId });
      } else if (raw.method === 'item/tool/requestUserInput') {
        const own = !mcpApprovalQuestions(raw), questions = p.questions.map(q => ({ id: q.id, prompt: q.question, ...(q.header && { header: q.header }), allowOther: own || q.isOther === true, secret: q.isSecret, options: (q.options ?? []).map(o => ({ id: o.label, label: o.label, description: o.description })) }));
        // An MCP tool's permission prompt is not a question of the agent. `autoResolutionMs` is not applied: like Claude's, a question waits for the user.
        if (!own || !p.itemId) approval(raw, '질문', {}, { questions });
        else {
          const input = askedInput(questions); raw.asked = questions;
          message(p.itemId, [{ type: 'tool_use', id: p.itemId, name: 'AskUserQuestion', input }]);
          approval(raw, 'AskUserQuestion', input, { questions, toolUseId: p.itemId });
        }
      }
      else if (raw.method === 'item/permissions/requestApproval') approval(raw, '추가 권한', p.permissions, { suggestions: ['session'] });
      else if (raw.method === 'mcpServer/elicitation/request' && !mcpApprovalElicitation(raw)) {
        const questions = elicitationQuestions(p);
        if (questions.length) approval(raw, '질문', {}, { questions });
        else void send({ id: raw.id, error: { code: -32602, message: '이 입력 요청은 채팅에서 답할 수 없습니다.' } });
      } else if (raw.method === 'mcpServer/elicitation/request') {
        // Permission for one MCP tool. One the user trusts in the settings is allowed once per request, like Claude's.
        const mcp = codexMcp(p), persist = [p._meta?.persist].flat();
        if (isTrusted(trusted(), mcp)) { void send({ id: raw.id, result: { action: 'accept', content: {} } }); return; }
        approval(raw, mcp ? `mcp__${mcp.server}__${mcp.tool}` : 'MCP 도구', p._meta?.tool_params ?? { description: p.message },
          { suggestions: persist.includes('session') ? ['session'] : [], ...(mcp && { mcp, toolUseId: mcpCalls.get(`${mcp.server}/${mcp.tool}`) }) });
      } else void send({ id: raw.id, error: { code: -32601, message: `Unsupported client request: ${raw.method}` } });
    } else if (p.sessionId && p.sessionId !== sessionId && !acpChildren.has(p.sessionId)) void send({ id: raw.id, error: { code: -32602, message: 'Unknown session' } });
    else if (raw.method === 'session/request_permission' && runEverything) { autoAllowAcp(raw, { required: true }); return; }
    else if (raw.method === 'session/request_permission' && autoApprovedTool(p.toolCall) && autoAllowAcp(raw)) return;
    // An MCP tool the user trusted in the settings is allowed once per request; every other request waits on the card, which offers to trust an MCP tool.
    else if (raw.method === 'session/request_permission' && isTrusted(trusted(), acpMcp(p.toolCall)) && autoAllowAcp(raw)) return;
    else if (raw.method === 'session/request_permission') approval(raw, p.toolCall?.title ?? '도구 실행', p.toolCall?.rawInput ?? {}, { suggestions: p.options?.some(o => o.kind === 'allow_always') ? ['session'] : [], ...(acpMcp(p.toolCall) && { mcp: acpMcp(p.toolCall) }) });
    else if (raw.method === 'cursor/ask_question') approval(raw, p.title ?? '질문', {}, { questions: p.questions });
    else if (raw.method === 'cursor/create_plan') {
      acpPlan = null;
      approval(raw, '계획 승인', { description: p.overview, plan: p.plan });
    }
    else if (raw.method === 'cursor/task' || raw.method === 'cursor/update_todos' || raw.method === 'cursor/generate_image') void send({ id: raw.id, result: {} });
    else void send({ id: raw.id, error: { code: -32601, message: `Unsupported client request: ${raw.method}` } });
  }
  return {
    request,
    replayCodex(thread) {
      emit({ kind: 'session', sessionId: thread.id, model: thread.model });
      for (const turn of thread.turns ?? []) {
        for (const item of turn.items ?? []) {
          if (item.type === 'userMessage') emit({ kind: 'user', text: (item.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n'), images: (item.content ?? []).filter(part => /image/i.test(part.type)).length });
          else codexItem(item, true, turn.id);
        }
        if (turn.status !== 'inProgress') emit({ kind: 'result', status: turn.status === 'completed' ? 'success' : turn.status === 'interrupted' ? 'interrupted' : 'failed', costUsd: null, durationMs: turn.durationMs ?? 0 });
      }
    },
    handle(raw) {
      if (raw.method) { if (raw.id !== undefined) serverRequest(raw); else notification(raw.method, raw.params ?? {}); }
      else if (raw.id !== undefined) {
        const item = pending.get(raw.id); if (!item) return;
        pending.delete(raw.id); clearTimeout(item.timer);
        raw.error ? item.reject(agentFault(raw.error)) : item.resolve(raw.result);
      }
    },
    // What a server that stops hands to the next one, which goes on with the same running agent (chat.js `detach`). Answers to our own
    // requests other than the running prompt are dropped: the next server never waits for them.
    snapshot: () => ({ nextId, sessionId, turnId, startedAt, textSerial, said, config, capabilities, compacting, runEverything, autoServers,
      acpPlan, planTurn, turnPlan, held, owed, lines, telling, codexAgents: [...codexAgents],
      approvals: [...approvals], chunks: [...chunks], skills: [...skills], acpChildren: [...acpChildren], acpTokens, promptId: promptId !== null && pending.has(promptId) ? promptId : null }),
    restore(saved) {
      ({ nextId, sessionId, turnId, startedAt, textSerial, said, config, capabilities, compacting, runEverything, autoServers } = saved);
      acpTokens = saved.acpTokens ?? acpTokens;
      acpPlan = saved.acpPlan ?? null; planTurn = saved.planTurn === true; turnPlan = saved.turnPlan ?? null; held = saved.held === true; owed = saved.owed ?? []; lines = saved.lines ?? []; telling = saved.telling ?? null;
      for (const [id, worker] of saved.codexAgents ?? []) codexAgents.set(id, worker);
      for (const [map, entries] of [[approvals, saved.approvals], [chunks, saved.chunks], [skills, saved.skills], [acpChildren, saved.acpChildren]]) { map.clear(); for (const [key, value] of entries ?? []) map.set(key, value); }
      promptId = saved.promptId ?? null;
      if (promptId !== null) pending.set(promptId, { resolve: promptDone, reject: promptFailed, timer: null });
      // The new server attaches the process immediately after restore; reapply the mode once it can write.
      else if (acpPlan?.starting) queueMicrotask(() => { if (acpPlan?.starting && !disposed) void buildAcpPlan(acpPlan); });
    },
    dispose() { disposed = true; for (const item of pending.values()) { clearTimeout(item.timer); item.reject(fault('AGENT_UNAVAILABLE', '에이전트 연결이 종료되었습니다.', 503)); } pending.clear(); approvals.clear(); },
    async initialize(meta, cwd, servers = [], instructions) {
      config = { ...meta, cwd };
      if (isAcpAgent(agent) && meta.tokens) acpTokens = { ...acpTokens, ...meta.tokens };
      if (agent === 'codex') {
        await request('initialize', { clientInfo: { name: 'mooner_ade', title: 'Mooner ADE', version: '0.5.1' }, capabilities: { experimentalApi: true } });
        await send({ method: 'initialized' });
        const models = await request('model/list', { limit: 100 });
        capabilities.catalog = (models.data ?? []).map(item => ({ id: item.model, name: item.displayName, family: '', window: 0, main: true,
          efforts: (item.supportedReasoningEfforts ?? []).map(e => e.reasoningEffort), images: !item.inputModalities || item.inputModalities.includes('image') }));
        const selected = capabilities.catalog.find(item => item.id === meta.model) ?? capabilities.catalog.find(item => item.id === models.data?.find(m => m.isDefault)?.model);
        capabilities.efforts = selected?.efforts ?? []; capabilities.images = selected?.images !== false;
        if (config.effort && capabilities.efforts.length && !capabilities.efforts.includes(config.effort)) { config.effort = undefined; emit({ kind: 'settings', effort: null }); }
        publishCapabilities();
        if (meta.discoverOnly) { emit({ kind: 'session', model: selected?.id }); return; }
        const availableSkills = await request('skills/list', { cwds: [cwd], forceReload: false }).catch(() => ({ data: [] }));
        for (const group of availableSkills.data ?? []) for (const skill of group.skills ?? []) if (skill.enabled !== false) skills.set(skill.name, skill);
        const permissions = codexPermissions(meta.permissionMode, cwd, meta.addDirs, ...sandboxOf(meta));
        const disabledMcp = new Set((Array.isArray(meta.mcpDisabled) ? meta.mcpDisabled : []).filter(name => typeof name === 'string' && /^[\w-]{1,128}$/.test(name)));
        const params = { cwd, model: meta.model ?? null, approvalPolicy: permissions.approvalPolicy, approvalsReviewer: permissions.approvalsReviewer, sandbox: permissions.sandboxMode,
          // Default mode offers `request_user_input` (the question that waits, chat-prompt.js) only with this feature on; Plan mode always has it.
          config: { 'features.default_mode_request_user_input': true, ...(config.effort && { model_reasoning_effort: config.effort }), ...(meta.compactWindow > 0 && { model_auto_compact_token_limit: meta.compactWindow }), ...(meta.compactPrompt && { compact_prompt: meta.compactPrompt }), 'sandbox_workspace_write.writable_roots': [cwd, ...meta.addDirs], 'sandbox_workspace_write.network_access': meta.network === true,
            ...Object.fromEntries(servers.map(s => [`mcp_servers.${s.name}`, { ...(mcpHttpServer(s) ? { url: s.http.url, http_headers: mcpHttpHeaders(s) } : { command: s.command, args: s.args, ...(s.env && { env: s.env }) }), ...(s.autoApprove && { default_tools_approval_mode: 'approve' }), tool_timeout_sec: s.toolTimeoutSec ?? MCP_TOOL_TIMEOUT_SEC, ...(s.disabledTools?.length && { disabled_tools: s.disabledTools }), ...(disabledMcp.has(s.name) && { enabled: false }) }])),
            ...Object.fromEntries([...disabledMcp].filter(name => !servers.some(server => server.name === name)).map(name => [`mcp_servers.${name}.enabled`, false])) } };
        // A thread keeps the provider it was started with and resumes with it, so switching between the login and an API key (Settings > AI 툴) would not
        // reach an existing chat, and a chat started with the key could not resume once its provider is gone. Resume with the provider configured now.
        const provider = meta.resumeAt || meta.sessionId ? await request('config/read', { includeLayers: false }).then(result => result?.config?.model_provider || 'openai', () => null) : null;
        const response = await request(meta.resumeAt || meta.fork ? 'thread/fork' : meta.sessionId ? 'thread/resume' : 'thread/start', { // a side chat (chat-side.js) forks the whole thread: no lastTurnId
          ...params, ...(provider && { modelProvider: provider }), ...(instructions && { developerInstructions: instructions }), ...(meta.sessionId && { threadId: meta.sessionId }), ...(meta.resumeAt && { lastTurnId: meta.resumeAt }), ...(meta.sessionId && { excludeTurns: true }) });
        sessionId = response.thread.id;
        config.threadModel = response.model ?? meta.model ?? selected?.id; config.threadEffort = response.reasoningEffort; // what a turn's collaboration mode names when the chat picked none
        if (response.reasoningEffort !== undefined) emit({ kind: 'settings', effort: response.reasoningEffort });
        const resumed = agentTitle(response.thread?.name);
        if (resumed) emit(resumed);
        const commands = [{ name: 'compact', description: '대화 컨텍스트를 압축합니다' }, ...[...skills.values()].flatMap(skill => typeof skill?.name === 'string' ? [{ name: skill.name, description: typeof skill.description === 'string' ? skill.description : '' }] : [])];
        const named = agentTitle(response.thread?.name);
        if (named) emit(named);
        emit({ kind: 'session', sessionId, model: response.model ?? meta.model, slashCommands: commands.map(item => item.name), commands });
      } else {
        // `_meta.subagents` is what the agent reads to publish subagent_spawned / subagent_state_update. Without it the task still runs, but ADE never hears about it.
        const init = await request('initialize', { protocolVersion: 1, clientCapabilities: { _meta: { parameterizedModelPicker: true, subagents: true } }, clientInfo: { name: 'mooner_ade', version: '0.5.1' } });
        capabilities.images = init.agentCapabilities?.promptCapabilities?.image === true;
        capabilities.resume = init.agentCapabilities?.loadSession === true;
        if (meta.sessionId && !capabilities.resume) throw fault('CHAT_UNSUPPORTED', '이 Grok Build 버전은 세션 복원을 지원하지 않습니다.', 409);
        // Grok Build lists what it accepts: the token its `grok login` cached, or another sign-in of its own.
        const methods = Array.isArray(init.authMethods) ? init.authMethods.map(item => item?.id).filter(Boolean) : [];
        await request('authenticate', { methodId: methods.includes('cached_token') ? 'cached_token' : methods[0] ?? 'cached_token' });
        const mcpServers = acpMcpServers(servers, init.agentCapabilities?.mcpCapabilities?.http === true);
        const opened = method => request(method, { cwd, ...(method === 'session/load' && { sessionId: meta.sessionId }), mcpServers });
        let response;
        try { loadingSession = Boolean(meta.sessionId); response = await opened(meta.sessionId ? 'session/load' : 'session/new'); }
        catch (error) {
          // The id is saved as soon as session/new returns, but the agent may write no store until a turn runs. A process that exits before that
          // answers the next load with -32602 Invalid params ("Session … not found"), and every later message dies the same way.
          if (!meta.sessionId || !/not found/i.test(String(error.data?.message ?? ''))) throw error;
          response = await opened('session/new');
        } finally { loadingSession = false; }
        autoServers = servers.filter(s => s.autoApprove).map(s => s.name);
        sessionId = response.sessionId ?? meta.sessionId; acpInfo(response); runEverything = meta.runEverything === true;
        let modelApplied = null, modelRejected = false;
        if (meta.model) {
          try { modelApplied = meta.model; await this.configure({ model: modelApplied }); }
          catch (error) {
            if (error?.code === 'AGENT_UNAVAILABLE' || error?.code === 'AGENT_TIMEOUT') throw error;
            modelApplied = null; modelRejected = true;
          }
        }
        if (meta.permissionMode !== 'default') await setAcpMode(meta.permissionMode);
        for (const [configId, value] of Object.entries(meta.configValues ?? {})) {
          const option = capabilities.configOptions.find(item => item.id === configId);
          if (option?.options.some(item => item.value === value)) await this.configure({ configOption: { configId, value } });
        }
        const effortOption = acpEffortOption(capabilities.configOptions);
        if (!modelRejected && meta.effort && effortOption?.options.some(item => item.value === meta.effort)) await this.configure({ configOption: { configId: effortOption.id, value: meta.effort } });
        const commands = mergeAcpCommands([]);
        emit({ kind: 'session', sessionId, slashCommands: commands.map(item => item.name), commands }); publishCapabilities();
        return { modelApplied, modelRejected };
      }
    },
    // What was said before this session joined the chat (chat-cross.js codexTalk): kept in the thread's history without a turn.
    async inject(items) { if (agent === 'codex' && sessionId && items.length) await request('thread/inject_items', { threadId: sessionId, items }); },
    // The thread's own name (what `codex resume` lists). Only a live thread can take it; the chat keeps the name either way.
    async rename(name) { if (agent === 'codex' && sessionId) await request('thread/name/set', { threadId: sessionId, name }); },
    hasCompactPrompt: () => Boolean(config?.compactPrompt),
    async codexMcp({ action, server }) {
      if (action === 'reconnect') {
        await request('config/mcpServer/reload', {});
        return { result: null };
      }
      if (action === 'auth') {
        const { authorizationUrl } = await request('mcpServer/oauth/login', { name: server, threadId: sessionId }, 60_000);
        if (typeof authorizationUrl !== 'string' || !/^https?:\/\//i.test(authorizationUrl)) throw fault('CHAT_MCP', 'MCP 로그인 주소를 확인할 수 없습니다.', 409);
        return { result: { authUrl: authorizationUrl } };
      }
      const servers = [], cursors = new Set(), disabled = new Set(config.mcpDisabled ?? []);
      let cursor;
      do {
        const page = await request('mcpServerStatus/list', { threadId: sessionId, detail: 'toolsAndAuthOnly', limit: 100, ...(cursor && { cursor }) });
        for (const row of page.data ?? []) {
          if (disabled.has(row.name)) continue;
          const tools = Object.entries(row.tools ?? {}).map(([name, tool]) => ({ name: tool.name ?? name, description: tool.description }));
          const runtime = { notStarted: 'inactive', starting: 'pending', connected: 'connected', authenticationRequired: 'needs-auth', failed: 'failed', cancelled: 'inactive', disabled: 'disabled' };
          const status = runtime[row.runtimeStatus] ?? (row.authStatus === 'notLoggedIn' ? 'needs-auth' : row.toolsError ? 'failed' : row.serverInfo || tools.length ? 'connected' : 'unknown');
          const actions = status === 'disabled' ? [] : ['reconnect', 'auth', ...(/^[\w-]{1,128}$/.test(row.name) ? ['toggle'] : []), ...(row.authStatus === 'oAuth' && !row.pluginId ? ['clearAuth'] : [])];
          servers.push({ name: row.name, status, tools, actions });
        }
        cursor = page.nextCursor;
        if (!cursor || cursors.has(cursor) || servers.length >= 500) break;
        cursors.add(cursor);
      } while (cursor);
      return { servers: [...servers, ...[...disabled].map(name => ({ name, status: 'disabled', tools: [], actions: ['toggle'] }))] };
    },
    codexReviewDetails: () => config?.permissionMode === 'auto' ? Object.fromEntries([...codexReviews].map(([id, review]) => [id, review.details])) : {},
    canApproveCodexDenials: ids => !disposed && Boolean(sessionId) && config?.permissionMode === 'auto' && ids.every(id => codexReviews.has(id)),
    async approveCodexDenial(id) {
      const review = codexReviews.get(id);
      if (!review || disposed || !sessionId || config?.permissionMode !== 'auto') throw fault('NOT_FOUND', '현재 자동 모드에서 승인할 수 없는 차단 기록입니다.', 404);
      // A failed or timed-out response can arrive after Codex has already accepted the approval.
      // Never resubmit it automatically or let the same notification re-arm it.
      codexReviews.delete(id); usedCodexReviews.add(id);
      await request('thread/approveGuardianDeniedAction', { threadId: sessionId, event: review.payload });
    },
    async stopCodexAgent(thread) {
      const turnId = codexAgents.get(thread)?.turnId;
      if (!turnId) throw fault('CHAT_TASK', '이 서브에이전트가 실행 중인 턴을 확인할 수 없습니다.', 409);
      await request('turn/interrupt', { threadId: thread, turnId });
    },
    // Codex takes the approval policy, reviewer and sandbox with every turn/start, so changing them needs no restart. A bypass switch also settles what is
    // already waiting: the running turn keeps the policy it started with (and would keep asking), so its requests are accepted here instead.
    async setPermissions({ permissionMode, sandbox, network }) {
      if (agent !== 'codex' || !config) return;
      if (permissionMode !== undefined) config.permissionMode = permissionMode;
      if (sandbox !== undefined) config.sandbox = sandbox;
      if (network !== undefined) config.network = network;
      if (config.permissionMode === 'bypassPermissions') for (const id of [...approvals.keys()]) await autoAccept(id);
    },
    async setRunEverything(on) {
      if (!isAcpAgent(agent)) return;
      runEverything = on === true;
      if (runEverything) for (const [id, raw] of [...approvals]) if (raw.method === 'session/request_permission') { autoAllowAcp(raw, { required: true }); approvals.delete(id); emit({ kind: 'approval', phase: 'cancel', requestId: id }); }
    },
    async configure({ model, configOption, permissionMode }) {
      if (!isAcpAgent(agent)) throw fault('CHAT_UNSUPPORTED', 'Grok Build 설정만 지원합니다.', 409);
      if (model !== undefined) {
        const selected = model ?? capabilities.catalog[0]?.id;
        if (!selected) throw fault('INVALID_INPUT', '선택할 모델이 없습니다.');
        if (capabilities.modelConfigId) acpInfo(await request('session/set_config_option', { sessionId, configId: capabilities.modelConfigId, value: selected }));
        else { acpInfo(await request('session/set_model', { sessionId, modelId: selected })); emit({ kind: 'session', sessionId, model: selected }); }
      }
      if (configOption) {
        const option = capabilities.configOptions.find(item => item.id === configOption.configId);
        if (!option || ['model', 'mode'].includes(option.category) || !option.options.some(item => item.value === configOption.value)) throw fault('INVALID_INPUT', '지원하지 않는 모델 옵션입니다.');
        acpInfo(await request('session/set_config_option', { sessionId, configId: option.id, value: configOption.value }));
      }
      if (permissionMode !== undefined) { acpInfo(await setAcpMode(permissionMode)); emit({ kind: 'settings', permissionMode }); }
    },
    async send(text, images, { steer = false, clientUserMessageId } = {}) {
      if (images.length && !capabilities.images) throw fault('CHAT_UNSUPPORTED', '선택한 모델은 이미지 입력을 지원하지 않습니다.', 409);
      if (agent === 'codex') {
        if (/^\/compact(?:\s|$)/.test(text)) { startedAt = Date.now(); compacting = true; await request('thread/compact/start', { threadId: sessionId }); return; }
        const command = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(text), skill = command && skills.get(command[1]);
        if (command && !skill) throw fault('CHAT_UNSUPPORTED', '이 Codex 명령은 터미널에서 사용하세요. 채팅에서는 /compact, 스킬과 ADE 명령을 지원합니다.', 409);
        const input = [...images.map(image => ({ type: 'image', url: `data:${image.mime};base64,${image.data}` })), { type: 'text', text }];
        if (skill) input.push({ type: 'skill', name: skill.name, path: skill.path });
        if (steer && held) { lines.push({ input, text, images: images.length, clientId: clientUserMessageId }); return; } // like Claude's, it waits for the card
        if (steer) { if (!turnId) throw fault('CHAT_BUSY', '실행 중인 턴이 없습니다.', 409); await request('turn/steer', { threadId: sessionId, expectedTurnId: turnId, input, clientUserMessageId }); }
        else {
          startedAt = Date.now();
          const left = owed; owed = []; // decided, but its turn never came (it failed to start)
          await startTurn([...left.map(words => ({ type: 'text', text: words })), ...input]);
        }
      } else {
        if (steer) {
          // Grok Build folds a line into the running turn (`_x.ai/interject`, answered `queued`), the way Claude Code steers.
          if (images.length) throw fault('CHAT_UNSUPPORTED', 'Grok Build는 응답 중 끼워 넣는 지시에 이미지를 붙일 수 없습니다.', 409);
          const answer = await request('_x.ai/interject', { sessionId, text }), status = String(answer?.result?.status ?? answer?.status ?? 'queued');
          if (/reject|fail|error|^no_|not_/i.test(status)) throw fault('CHAT_BUSY', `Grok Build가 지시를 받지 못했습니다(${status}).`, 409);
          return;
        }
        startedAt = Date.now(); turnId = `acp-${randomUUID()}`; textSerial = 0; said = false; chunks.clear(); emit({ kind: 'delta', phase: 'start', messageId: acpTextId('text') });
        acpPrompt(text, images);
      }
    },
    async approve(id, answer) {
      const raw = approvals.get(id); if (!raw) throw fault('NOT_FOUND', '이미 처리된 승인입니다.', 404);
      const p = raw.params ?? {}; let response;
      if (raw.ade) {
        approvals.delete(id);
        if (raw.ade === 'plan') {
          settleTool(p.itemId, answer.allow ? PLAN_APPROVED : answer.handedOff === true ? PLAN_HANDED_OFF : answer.message ? planRevision(answer.message) : PLAN_REFUSED, !answer.allow);
          if (answer.allow) owed.push(PLAN_BUILD); else if (answer.message && answer.handedOff !== true) owed.push(planRevision(answer.message));
        } else {
          settleTool(p.itemId, answer.allow ? answeredText(p.questions, answer.answers) : ASK_SKIPPED, !answer.allow);
          owed.push(answer.allow ? `The user answered your question: ${pairsOf(p.questions, answer.answers)}. Continue from this answer.` : ASK_SKIPPED);
        }
        return;
      }
      if (agent === 'codex') {
        if (raw.method === 'mcpServer/elicitation/request') response = !answer.allow ? { action: 'decline', content: null } : mcpApprovalElicitation(raw) ? { action: 'accept', content: {}, ...(answer.always && { _meta: { persist: 'session' } }) } : { action: 'accept', content: elicitationContent(p, answer.answers) };
        // Skipped: Codex hears what Claude does, not an empty answer.
        else if (raw.asked && !answer.allow) response = { answers: Object.fromEntries(p.questions.map((q, index) => [q.id, { answers: index ? [] : [ASK_SKIPPED] }])) };
        else if (raw.method === 'item/tool/requestUserInput') response = { answers: Object.fromEntries(p.questions.map(q => [q.id, { answers: answer.allow ? answer.answers?.[q.id] ?? [] : [] }])) };
        else if (raw.method === 'item/permissions/requestApproval') response = { permissions: answer.allow ? p.permissions : {}, scope: answer.always ? 'session' : 'turn' };
        // Codex names the approvals it takes; of refusals it names only "cancel" (which ends the turn) and takes "decline" all the same, so a refusal always goes out.
        else { const decision = answer.allow ? answer.always ? 'acceptForSession' : 'accept' : 'decline'; if (answer.allow && p.availableDecisions && !p.availableDecisions.includes(decision)) throw fault('INVALID_INPUT', '이 요청은 해당 승인 선택지를 지원하지 않습니다.'); response = { decision }; }
      } else if (p.sessionId && p.sessionId !== sessionId) {
        // A request for another session gets one error answer, not that and then an empty result as well.
        approvals.delete(id); await send({ id: raw.id, error: { code: -32602, message: 'Unknown session' } }); return;
      } else if (raw.method === 'session/request_permission') {
        const kind = answer.allow ? answer.always ? 'allow_always' : 'allow_once' : 'reject_once', option = p.options?.find(o => o.kind === kind);
        if (answer.allow && !option) throw fault('INVALID_INPUT', '이 요청은 해당 승인 선택지를 지원하지 않습니다.');
        response = { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } };
      } else if (raw.method === 'cursor/ask_question') response = { outcome: answer.allow ? { outcome: 'answered', answers: p.questions.map(q => ({ questionId: q.id, selectedOptionIds: answer.answers?.[q.id] ?? [] })) } : { outcome: 'skipped' } };
      else response = { outcome: { outcome: answer.allow ? 'accepted' : 'rejected' } };
      const plan = raw.method === 'cursor/create_plan' && answer.allow && config?.permissionMode === 'plan' && typeof p.plan === 'string' && p.plan.trim() ? { text: p.plan } : null;
      if (plan) acpPlan = plan;
      try { await send({ id: raw.id, result: response }); }
      catch (error) { if (plan && acpPlan === plan) acpPlan = null; throw error; }
      approvals.delete(id);
      if (raw.asked) settleTool(p.itemId, answer.allow ? answeredText(raw.asked, answer.answers) : ASK_SKIPPED, !answer.allow);
    },
    /** Called once everything a decision changes (the mode after a plan) is in place: Codex goes on with it. */
    goOn,
    /** Cards of a chat that was closed while they waited: this process goes on from them. */
    adopt(events) {
      for (const event of events) approvals.set(event.requestId, { id: event.requestId, ade: event.ade, params: { itemId: event.toolUseId, questions: event.questions } });
      held = true; startedAt = Date.now();
    },
    async interrupt() {
      if (agent === 'codex') { withdraw('결정하지 않고 중단했습니다.'); if (held) result('interrupted'); else if (turnId) await request('turn/interrupt', { threadId: sessionId, turnId }); }
      else { acpPlan = null; await send({ method: 'session/cancel', params: { sessionId } }); }
    }
  };
}
