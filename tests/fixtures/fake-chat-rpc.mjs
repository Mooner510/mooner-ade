import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { acpMessageText } from '../../apps/local-server/src/chat-prompt.js';

if (process.env.FAKE_CODEX_MCP_LOGOUT_FILE && process.argv.includes('mcp') && process.argv.includes('logout')) {
  fs.writeFileSync(process.env.FAKE_CODEX_MCP_LOGOUT_FILE, process.argv.at(-1));
  process.exit(0);
}

// The ACP flavour is Grok Build (the only ACP agent left); Codex is the app-server flavour.
const grok = process.argv.includes('grok'), acp = grok, send = value => process.stdout.write(JSON.stringify(value) + '\n');
const reply = (id, result) => send({ id, result });
let steerLate = null;
const notify = (method, params) => send({ method, params });
let sessionId = randomUUID(), turnId, promptId, requestId, count = 0;
let acpMode = 'agent', planAccepted = false, compactPrompt;
const acpPlan = '# 계획\n테스트 파일을 작성합니다.';
const queuedSteers = [], guardianApprovals = [];
const cliThread = { id: '12345678-1234-4234-8234-123456789001', cwd: process.cwd(), name: 'Codex CLI 대화', model: 'codex-test', createdAt: 10, updatedAt: 20,
  turns: [{ id: 'saved-turn', status: 'completed', items: [{ id: 'saved-user', type: 'userMessage', content: [{ type: 'text', text: 'terminal question' }] }, { id: 'saved-answer', type: 'agentMessage', text: 'terminal answer' }] }] };
function userMessage(input, clientId) {
  const item = { type: 'userMessage', id: randomUUID(), clientId, content: input };
  notify('item/started', { threadId: sessionId, turnId, item });
  notify('item/completed', { threadId: sessionId, turnId, item });
}
const catalog = [{ modelId: 'acp-test[effort=high,fast=false]', name: 'ACP test' }];
let currentModel = catalog[0].modelId, values = {};
const configOptions = () => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: currentModel, options: [...catalog, { modelId: 'composer-test', name: 'Composer test' }].map(item => ({ value: item.modelId, name: item.name })) },
  ...(currentModel === 'composer-test' ? [] : [
    { id: 'thinking', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: values.thinking ?? 'true', options: [{ value: 'false', name: 'Off' }, { value: 'true', name: 'On' }] },
    { id: 'context', name: 'Context', category: 'model_config', type: 'select', currentValue: values.context ?? '300k', options: [{ value: '300k', name: '300K' }, { value: '1m', name: '1M' }] },
    { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: values.effort ?? 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }, { value: 'max', name: 'Max' }] },
    { id: 'max_mode', name: 'Max Mode', category: 'model_config', type: 'boolean', currentValue: values.max_mode === 'true' },
    { id: 'future_option', name: 'Future Option', category: 'model_config', type: 'select', currentValue: values.future_option ?? 'a', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] },
  ]),
  { id: 'fast', name: 'Fast', category: 'model_config', type: 'select', currentValue: values.fast ?? 'false', options: [{ value: 'false', name: 'Off' }, { value: 'true', name: 'Fast' }] },
];
const acpInfo = () => ({ sessionId, models: { currentModelId: currentModel, availableModels: catalog }, configOptions: configOptions(), modes: { availableModes: [{ id: 'agent' }, { id: 'plan' }, { id: 'ask' }] } });
function finish(status = 'completed') {
  const steers = queuedSteers.splice(0);
  requestId = undefined;
  if (acp) {
    notify('session/update', { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '안녕' } } });
    const size = values.context === '1m' ? 1_000_000 : 300_000;
    notify('session/update', { sessionId, update: { sessionUpdate: 'usage_update', used: 12_000 + count * 2_000, size, ...(process.env.FAKE_ACP_USAGE === '1' && { cost: { amount: 0, currency: 'USD' } }) } });
    notify('session/update', { sessionId, update: { sessionUpdate: 'session_info_update', title: `ACP 테스트 ${count}` } });
    reply(promptId, { stopReason: status === 'interrupted' ? 'cancelled' : 'end_turn', ...(process.env.FAKE_ACP_USAGE === '1' && { usage: { inputTokens: 10, outputTokens: 2, cachedReadTokens: 100, cachedWriteTokens: 5 } }) });
  } else {
    if (status === 'completed') for (const steer of steers) userMessage(steer.input, steer.clientUserMessageId);
    notify('item/agentMessage/delta', { threadId: sessionId, turnId, itemId: `m${count}`, delta: '안녕' });
    notify('item/completed', { threadId: sessionId, turnId, item: { id: `m${count}`, type: 'agentMessage', text: '안녕' } });
    notify('thread/tokenUsage/updated', { threadId: sessionId, turnId, tokenUsage: { total: { inputTokens: count * 10, cachedInputTokens: count, cacheWriteInputTokens: count * 3, outputTokens: count * 2 }, last: { totalTokens: 12 }, modelContextWindow: 1000 } });
    if (process.env.FAKE_CODEX_LIMITS === '1') notify('account/rateLimits/updated', { rateLimits: { limitId: 'codex', primary: { usedPercent: count, windowDurationMins: 300, resetsAt: 1796580000 } } });
    notify('thread/name/updated', { threadId: sessionId, threadName: `Codex 테스트 ${count}` });
    notify('turn/completed', { threadId: sessionId, turn: { id: turnId, status } });
  }
}
readline.createInterface({ input: process.stdin }).on('line', line => {
  const raw = JSON.parse(line), p = raw.params ?? {};
  if (process.env.HISTORY_ONLY === '1' && !['initialize', 'initialized', 'thread/read', 'thread/turns/list'].includes(raw.method)) throw new Error('history must not start or resume a writer');
  if (!raw.method) {
    if (raw.id !== requestId) return;
    if (process.env.FAKE_ANSWER_LOG) fs.appendFileSync(process.env.FAKE_ANSWER_LOG, JSON.stringify(raw.result) + '\n');
    if (requestId?.startsWith('plan-')) {
      const decision = raw.result?.outcome?.outcome;
      if (!['accepted', 'rejected'].includes(decision)) throw new Error('invalid plan decision');
      planAccepted = decision === 'accepted';
    } else if (process.env.EXPECT_REJECT === '1' && raw.result?.decision !== 'decline' && raw.result?.outcome?.optionId !== 'deny') throw new Error('approval was not rejected');
    finish();
    return;
  }
  if (acp && raw.method === 'initialize' && p.clientCapabilities?._meta?.parameterizedModelPicker !== true) throw new Error('parameterized model picker must be advertised');
  if (acp && raw.method === 'initialize' && p.clientCapabilities?._meta?.subagents !== true) throw new Error('subagents must be advertised');
  if (raw.method === 'initialize') reply(raw.id, acp ? { agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } : {});
  else if (raw.method === 'initialized') {}
  else if (raw.method === 'thread/read') {
    const thread = process.env.FAKE_CODEX_HISTORY === '1' ? p.threadId === cliThread.id ? cliThread : { ...cliThread, id: p.threadId, cwd: path.dirname(process.cwd()) }
      : { id: p.threadId, cwd: process.cwd(), createdAt: 1, updatedAt: 2, turns: [] };
    reply(raw.id, { thread });
  }
  else if (raw.method === 'thread/turns/list') reply(raw.id, { data: [{ id: 'history-turn', status: 'completed', items: [{ type: 'userMessage', content: [{ type: 'text', text: 'history question' }] }, { type: 'agentMessage', id: 'history-answer', text: 'history answer' }] }], nextCursor: null });
  else if (raw.method === 'session/set_config_option') {
    const option = configOptions().find(item => item.id === p.configId);
    const choices = option?.type === 'boolean' ? ['false', 'true'] : option?.options?.map(item => item.value);
    if (!choices?.includes(p.value)) { send({ id: raw.id, error: { code: -32602, message: 'Unsupported config value' } }); return; }
    if (process.env.HOLD_CONFIG === '1' && p.configId === 'model') {
      fs.writeFileSync(path.join(process.cwd(), '.hold-config'), '1');
      notify('session/update', { sessionId, update: { sessionUpdate: 'current_model_update', currentModelId: catalog[0].modelId } });
      while (!fs.existsSync(path.join(process.cwd(), '.hold-config-go'))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    }
    if (p.configId === 'model') { currentModel = p.value; values = {}; } else values[p.configId] = p.value;
    reply(raw.id, { configOptions: configOptions() });
  }
  else if (raw.method === 'session/set_mode') {
    if (requestId?.startsWith('plan-')) throw new Error('planning prompt is still running');
    acpMode = p.modeId === 'default' ? 'agent' : p.modeId; reply(raw.id, {});
  }
  else if (raw.method === 'authenticate' || raw.method.startsWith('session/set_')) reply(raw.id, {});
  else if (raw.method === 'model/list') reply(raw.id, { data: [{ model: 'codex-test', displayName: 'Codex test', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] }] });
  else if (process.env.FAKE_CODEX_HISTORY === '1' && raw.method === 'thread/list') reply(raw.id, { data: [cliThread, { ...cliThread, id: '12345678-1234-4234-8234-123456789002', cwd: path.dirname(process.cwd()), name: 'outside' }] });
  else if (process.env.FAKE_CODEX_HISTORY === '1' && raw.method === 'thread/search') reply(raw.id, { data: [{ thread: cliThread, snippet: 'terminal answer' }] });
  else if (raw.method === 'mcpServerStatus/list') {
    const logoutFile = process.env.FAKE_CODEX_MCP_LOGOUT_FILE, loggedOut = logoutFile && fs.existsSync(logoutFile);
    reply(raw.id, { data: [{ name: 'example', authStatus: loggedOut ? 'notLoggedIn' : logoutFile ? 'oAuth' : 'unsupported', runtimeStatus: loggedOut ? 'authenticationRequired' : 'connected', tools: { lookup: { name: 'lookup', description: 'Find a record' } }, httpUrl: 'https://example.invalid/?token=must-not-leave' }] });
  }
  else if (raw.method === 'thread/approveGuardianDeniedAction') {
    const event = p.event;
    const expected = process.env.EXPECT_GUARDIAN_ID ?? 'review-3';
    if (p.threadId !== sessionId || event.id !== expected || event.turn_id !== turnId
      || event.status !== 'denied' || event.decision_source !== 'agent' || guardianApprovals.length) throw new Error('expected one approval for the selected review in the original thread');
    if (event.action.type !== 'execve' || event.action.source !== 'unified_exec' || event.action.cwd !== process.cwd()
      || event.action.program !== 'printf' || JSON.stringify(event.action.argv) !== JSON.stringify(['printf', '%s', 'one argument'])) throw new Error('the re-review action changed');
    guardianApprovals.push(event.id);
    reply(raw.id, {});
  }
  else if (raw.method === 'config/read') reply(raw.id, { config: { model_provider: process.env.FAKE_PROVIDER ?? null } });
  else if (raw.method === 'thread/start' || raw.method === 'thread/resume' || raw.method === 'thread/fork') {
    if (process.env.EXPECT_COLOR_CHIPS !== undefined && (p.developerInstructions?.includes('# Color chips') ?? false) !== (process.env.EXPECT_COLOR_CHIPS === 'yes')) throw new Error('unexpected color chip instructions');
    if (process.env.EXPECT_PROVIDER !== undefined && raw.method !== 'thread/start' && p.modelProvider !== process.env.EXPECT_PROVIDER) throw new Error(`resume must use provider ${process.env.EXPECT_PROVIDER}, got ${p.modelProvider}`);
    if (raw.method === 'thread/fork' && Boolean(p.lastTurnId) === (process.env.EXPECT_WHOLE_FORK === '1')) throw new Error('a branch forks through an exact turn, a side chat the whole thread');
    compactPrompt = p.config?.compact_prompt;
    sessionId = raw.method === 'thread/resume' ? p.threadId : randomUUID(); reply(raw.id, { thread: { id: sessionId }, model: p.model ?? 'codex-test', ...(process.env.FAKE_CODEX_EFFORT && { reasoningEffort: p.config?.model_reasoning_effort ?? process.env.FAKE_CODEX_EFFORT }) });
  } else if (raw.method === 'session/new' || raw.method === 'session/load') { sessionId = p.sessionId ?? sessionId; reply(raw.id, acpInfo()); }
  else if (raw.method === 'turn/start' || raw.method === 'session/prompt') {
    if (!acp && process.env.EXPECT_CODEX_COMPACT_PROMPT && compactPrompt) throw new Error('manual compaction instructions leaked into the next turn');
    turnId = `turn-${++count}`; promptId = raw.id;
    const sentText = (p.input ?? p.prompt).find(item => item.type === 'text').text;
    if (process.env.FAKE_CHAT_PROMPT_LOG) fs.writeFileSync(process.env.FAKE_CHAT_PROMPT_LOG, sentText);
    const text = acp ? acpMessageText(sentText) : sentText;
    // What each Codex turn was started with, one JSON line per turn.
    if (process.env.FAKE_TURN_LOG) fs.appendFileSync(process.env.FAKE_TURN_LOG, JSON.stringify({ text: sentText, texts: (p.input ?? p.prompt).filter(item => item.type === 'text').map(item => item.text), mode: p.collaborationMode?.mode ?? null, settings: p.collaborationMode?.settings ?? null, sandbox: p.sandboxPolicy?.type }) + '\n');
    if (!acp) {
      if (process.env.EXPECT_AUTO_REVIEW === '1') {
        const reviewer = text === 'approval' ? 'user' : 'auto_review';
        if (p.approvalsReviewer !== reviewer) throw new Error(`expected reviewer ${reviewer}`);
      }
      reply(raw.id, { turn: { id: turnId } });
      notify('turn/started', { threadId: sessionId, turn: { id: turnId } });
      userMessage(p.input, null);
    }
    if (text === '방금 재시도에 동의한 작업만 다시 시도해 주세요.' && guardianApprovals.length !== 1) throw new Error('native approval must precede retry');
    if (text === 'hold') return;
    // Plan mode (the thread keeps it until a turn names another): the turn ends with a plan item. `plan-fail` presents one and then fails.
    if (!acp && (/^plan(-fail)?$/.test(text) || text.startsWith('The user rejected this plan'))) {
      if (p.collaborationMode?.mode !== 'plan' || p.sandboxPolicy.type !== 'readOnly') throw new Error('planning requires Plan mode and a read-only sandbox');
      const item = { type: 'plan', id: `${turnId}-plan`, text: `# 계획 ${count}\n\n## 단계\n1. 구현` };
      notify('item/started', { threadId: sessionId, turnId, item: { ...item, text: '' } });
      notify('item/plan/delta', { threadId: sessionId, turnId, itemId: item.id, delta: '# 계획' });
      notify('item/completed', { threadId: sessionId, turnId, item });
      notify('turn/completed', { threadId: sessionId, turn: { id: turnId, status: text === 'plan-fail' ? 'failed' : 'completed', ...(text === 'plan-fail' && { error: { message: '한도' } }) } });
      return;
    }
    if (!acp && text.startsWith('The user approved your plan')) {
      if (p.collaborationMode?.mode !== 'default' || p.sandboxPolicy.type === 'readOnly') throw new Error('building a plan requires Default mode and a sandbox that writes');
      fs.writeFileSync(path.join(process.cwd(), 'built.txt'), 'done');
    }
    // A model that has only the async question tool: it asks and its turn ends (`async-two` asks twice, and once more the same).
    if (!acp && (text === 'async-ask' || text === 'async-two')) {
      const ask = (id, title) => notify('item/completed', { threadId: sessionId, turnId, item: { id: `${turnId}-${id}`, type: 'agentMessage', delivery: 'async', text: title, questions: [{ title, options: ['A', 'B'] }] } });
      ask('a', '첫 질문?'); if (text === 'async-two') { ask('b', '둘째 질문?'); ask('c', '첫 질문?'); }
      notify('turn/completed', { threadId: sessionId, turn: { id: turnId, status: 'completed' } });
      return;
    }
    if (acp && text === 'plan') {
      if (acpMode !== 'plan') throw new Error('planning requires plan mode');
      requestId = `plan-${count}`;
      send({ id: requestId, method: 'cursor/create_plan', params: { toolCallId: 'create-plan', plan: acpPlan, todos: [] } });
      return;
    }
    if (acp && text.endsWith(acpPlan)) {
      if (!planAccepted || acpMode !== 'agent' || p.sessionId !== sessionId) throw new Error('implementation requires approval in the same session in Agent mode');
      fs.writeFileSync(path.join(process.cwd(), 'built.txt'), 'done');
      planAccepted = false;
    }
    if (!acp && /^async-(question|refused|unread)$/.test(text)) {
      if (text !== 'async-question') steerLate = text.slice(6);
      const title = '어느 쪽에서 검증할까요?', options = ['실기기', '에뮬레이터'];
      const body = [title, ...options.map(option => `- ${option}`)].join('\n');
      const id = 'async-q1';
      // Codex writes this item itself, from the tool call: it starts and completes at once and streams nothing.
      notify('item/started', { threadId: sessionId, turnId, item: { id, type: 'agentMessage', delivery: 'async', text: body, questions: [{ title, options }] } });
      notify('item/completed', { threadId: sessionId, turnId, item: { id, type: 'agentMessage', delivery: 'async', text: body, questions: [{ title, options }] } });
      return;
    }
    if (!acp && (text === 'auto-denial' || text === 'auto-denial-held')) {
      const action = { type: 'command', source: 'shell', command: 'pwd', cwd: process.cwd() };
      const denied = { threadId: sessionId, turnId, reviewId: 'review-1', targetItemId: 'command-1', action, startedAtMs: 1, completedAtMs: 2, decisionSource: 'agent', review: { status: 'denied', rationale: '작업 검토에서 차단했습니다.' } };
      notify('item/autoApprovalReview/completed', { ...denied, reviewId: 'review-2', review: { status: 'approved' } });
      notify('item/autoApprovalReview/completed', denied);
      notify('item/autoApprovalReview/completed', { ...denied, reviewId: 'review-3', action: { type: 'execve', source: 'unifiedExec', program: 'printf', argv: ['printf', '%s', 'one argument'], cwd: process.cwd() } });
      if (text === 'auto-denial-held') return;
    }
    if (acp && text === 'empty') { reply(promptId, { stopReason: 'end_turn' }); return; }
    if (!acp && text === 'handoffretry') { // the agent's wait runs out twice and it waits again each time; the third one sees the script end
      const about = { threadId: sessionId, turnId };
      const step = at => {
        const item = { id: `hr-${at}`, type: 'mcpToolCall', server: 'mooner_server', tool: 'handoff_wait', status: 'inProgress', arguments: { name: 'deploy' }, result: null, error: null };
        notify('item/started', { ...about, item });
        setTimeout(() => {
          notify('item/completed', { ...about, item: at < 3 ? { ...item, status: 'failed', error: { message: 'timed out awaiting tools/call after 300s' } } : { ...item, status: 'completed', result: { content: [{ type: 'text', text: 'deploy: 성공\n\n--- 실행 출력의 끝 ---\n' }] } } });
          setTimeout(() => at < 3 ? step(at + 1) : finish(), 400);
        }, 400);
      };
      step(1); return;
    }
    if (text === 'handoffwait') { // the mooner server's handoff_wait holds the turn until the user runs the script; each agent reports the call in its own shape
      const id = `hw-${count}`, about = { threadId: sessionId, turnId };
      const call = { sessionUpdate: 'tool_call', toolCallId: id, title: 'mooner_server__handoff_wait', kind: 'other', status: 'in_progress', rawInput: { variant: 'MCPTool', tool_name: 'mooner_server__handoff_wait', tool_input: { name: 'deploy' } } };
      const item = { id, type: 'mcpToolCall', server: 'mooner_server', tool: 'handoff_wait', status: 'inProgress', arguments: { name: 'deploy' }, result: null, error: null };
      if (acp) notify('session/update', { sessionId, update: call }); else notify('item/started', { ...about, item });
      setTimeout(() => {
        if (acp) notify('session/update', { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'deploy: ok' } }] } });
        else notify('item/completed', { ...about, item: { ...item, status: 'completed', result: { content: [{ type: 'text', text: 'deploy: ok' }], structuredContent: null } } });
        finish();
      }, 600);
      return;
    }
    if (text === 'crash') { process.exit(2); return; }
    if (text === 'retry-once') {
      const flag = path.join(process.cwd(), '.ade-retry-once');
      if (!fs.existsSync(flag)) { fs.writeFileSync(flag, '1'); process.exit(2); }
      finish();
      return;
    }
    if (text === 'approval' || text === 'question') {
      requestId = `approval-${count}`;
      if (text === 'question') send({ id: requestId, method: acp ? 'cursor/ask_question' : 'item/tool/requestUserInput', params: { threadId: sessionId, ...(!acp && { itemId: `ask-${count}`, isBlocking: false, autoResolutionMs: 10 }), questions: acp ? [{ id: 'q1', prompt: '선택', options: [{ id: 'a', label: 'A' }] }] : [{ id: 'q1', question: '선택', options: [{ label: 'A' }] }] } });
      else send({ id: requestId, method: acp ? 'session/request_permission' : 'item/commandExecution/requestApproval', params: acp ? { sessionId, toolCall: { title: 'Bash', rawInput: { command: 'pwd' } }, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'always', kind: 'allow_always' }, { optionId: 'deny', kind: 'reject_once' }] } : { threadId: sessionId, itemId: 'tool-1', command: 'pwd', availableDecisions: process.env.FAKE_CODEX_CHOICES ? JSON.parse(process.env.FAKE_CODEX_CHOICES) : ['accept', 'acceptForSession', 'decline'] } });
    } else finish();
  } else if (raw.method === 'thread/compact/start') {
    if (process.env.EXPECT_CODEX_COMPACT_PROMPT && !compactPrompt?.includes(process.env.EXPECT_CODEX_COMPACT_PROMPT)) throw new Error('manual compaction did not receive the user instructions');
    turnId = `compact-${++count}`; reply(raw.id, {}); notify('turn/started', { threadId: sessionId, turn: { id: turnId } });
    notify('item/started', { threadId: sessionId, turnId, item: { id: 'compact', type: 'contextCompaction' } });
    setTimeout(() => { notify('item/completed', { threadId: sessionId, turnId, item: { id: 'compact', type: 'contextCompaction' } }); setTimeout(() => notify('turn/completed', { threadId: sessionId, turn: { id: turnId, status: 'completed' } }), 100); }, 100);
  } else if (raw.method === 'turn/steer') {
    if (p.threadId !== sessionId || p.expectedTurnId !== turnId) throw new Error('steer must target the running turn');
    // The turn is just ending: the line is refused after its end was announced, or taken and never read.
    if (steerLate) {
      const refused = steerLate === 'refused'; steerLate = null;
      if (!refused) reply(raw.id, { turnId });
      notify('turn/completed', { threadId: sessionId, turn: { id: turnId, status: 'completed' } });
      if (refused) send({ id: raw.id, error: { code: -32600, message: 'no active turn to steer' } });
      return;
    }
    reply(raw.id, { turnId });
    if (process.env.FAKE_TURN_LOG) fs.appendFileSync(process.env.FAKE_TURN_LOG, JSON.stringify({ steer: p.input[0].text }) + '\n');
    if (requestId) queuedSteers.push(p);
    else {
      userMessage(p.input, p.clientUserMessageId);
      if (p.input.some(part => part.text === '방금 재시도에 동의한 작업만 다시 시도해 주세요.')) {
        if (guardianApprovals.length !== 1) throw new Error('native approval must precede steering a retry');
        finish();
      }
    }
  }
  else if (raw.method === '_x.ai/interject') {
    if (!grok || p.sessionId !== sessionId) throw new Error('interject must name the session of a Grok chat');
    notify('_x.ai/session/interjection', { sessionId, text: p.text }); reply(raw.id, { result: { status: 'queued' } });
  }
  else if (raw.method === 'turn/interrupt') { reply(raw.id, {}); finish('interrupted'); }
  else if (raw.method === 'session/cancel') finish('interrupted');
  else reply(raw.id, {});
});
