// Both CLIs of a chat that goes from one to the other, as far as such a chat uses them: `claude` (stream-json) and `codex` (app-server). Each keeps its conversations where the
// real one looks for them and answers with what it knows of the conversation, so a test sees what was carried. What they were given goes to FAKE_LOG, one JSON line each.
//   FAKE_FULL: names of accounts whose plan is used up; FAKE_BROKEN: names of accounts that do not start; FAKE_ENDED: names of accounts whose token is refused (codex); FAKE_ACCOUNT: the one this process runs on
//   words: "tool" uses a tool first; "background" (claude) leaves a task running for 400 ms; "hang" answers after 1.5 s; "hold" (codex) answers once the file FAKE_HOLD is there;
//     "handed" (codex) shows a call of ADE's role tool first, named the way the app-server names it
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const tool = process.argv[2], account = process.env.FAKE_ACCOUNT ?? '', named = list => (process.env[list] ?? '').split(',').includes(account);
const send = value => process.stdout.write(JSON.stringify(value) + '\n'), wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const log = value => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ tool, account, ...value }) + '\n');
const resetsAt = Math.floor(Date.now() / 1000) + 3600, lines = readline.createInterface({ input: process.stdin });
if (named('FAKE_BROKEN')) { process.stderr.write('cannot start\n'); process.exit(3); }

if (tool === 'claude') {
  const option = name => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
  const folder = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-')), resumed = option('--resume'), id = resumed ?? randomUUID(), file = path.join(folder, `${id}.jsonl`);
  const read = () => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  // Like the real one: from the newest line back through its parents.
  const known = () => { const all = new Map(read().filter(line => line.uuid).map(line => [line.uuid, line])), out = []; for (let line = [...all.values()].filter(item => !item.isSidechain).at(-1); line; line = all.get(line.parentUuid)) out.unshift(line); return out; };
  const words = line => typeof line.message.content === 'string' ? line.message.content : line.message.content.map(part => part.text ?? part.name ?? part.content).join(' ');
  if (resumed && !read().length) { process.stderr.write(`No conversation found with session ID: ${resumed}\n`); process.exit(1); }
  const add = (type, message) => { fs.mkdirSync(folder, { recursive: true }); fs.appendFileSync(file, JSON.stringify({ parentUuid: known().at(-1)?.uuid ?? null, isSidechain: false, type, message, uuid: randomUUID(), sessionId: id, version: '2.1.300' }) + '\n'); };
  log({ start: resumed ? 'resume' : 'new', id, model: option('--model') ?? null, mode: option('--permission-mode') ?? null, knows: known().map(words) });
  send({ type: 'system', subtype: 'init', session_id: id, model: 'claude-fake', permissionMode: 'default', slash_commands: [], tools: [] });
  let cost = 0;
  lines.on('line', async line => {
    const message = JSON.parse(line);
    if (message.type === 'control_request') return send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: {} } });
    if (message.type !== 'user') return;
    const said = message.message.content.find(part => part.type === 'text')?.text ?? '';
    if (message.uuid) send({ type: 'user', uuid: message.uuid, isReplay: true, message: message.message });
    log({ said });
    if (said.includes('background')) {
      send({ type: 'system', subtype: 'task_started', task_id: 't1', tool_use_id: 'toolu_bg', description: 'build', task_type: 'local_bash' });
      setTimeout(() => send({ type: 'system', subtype: 'task_notification', task_id: 't1', tool_use_id: 'toolu_bg', status: 'completed', summary: 'done' }), 400);
    }
    add('user', { role: 'user', content: said }); // the real one keeps a refused message too
    if (named('FAKE_FULL')) {
      send({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt } });
      return send({ type: 'result', is_error: true, subtype: 'success', result: "You've hit your limit", session_id: id, total_cost_usd: cost, duration_ms: 5, num_turns: 1 });
    }
    if (said.includes('hang')) await wait(1500);
    if (said.includes('tool')) {
      const use = { type: 'tool_use', id: `toolu_${randomUUID().slice(0, 8)}`, name: 'Read', input: { file_path: 'plan.md' } }, result = [{ type: 'tool_result', tool_use_id: use.id, content: 'the plan says blue' }];
      send({ type: 'assistant', message: { id: `m${Date.now()}t`, content: [use], usage: { input_tokens: 1, output_tokens: 1 } } }); add('assistant', { role: 'assistant', content: [use] });
      send({ type: 'user', message: { role: 'user', content: result } }); add('user', { role: 'user', content: result });
    }
    const answer = `claude heard: ${said}`; cost += 0.01;
    send({ type: 'assistant', message: { id: `m${Date.now()}`, content: [{ type: 'text', text: answer }], usage: { input_tokens: 1000, output_tokens: 1 } } }); add('assistant', { role: 'assistant', content: [{ type: 'text', text: answer }] });
    send({ type: 'result', is_error: false, result: answer, session_id: id, total_cost_usd: cost, duration_ms: 5, num_turns: 1 });
  });
} else {
  const home = process.env.CODEX_HOME, reply = (id, result) => send({ id, result }), notify = (method, params) => send({ method, params });
  let thread = null, turn = 0;
  const file = () => path.join(home, `${thread}.thread`), known = () => fs.existsSync(file()) ? fs.readFileSync(file(), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  const add = item => { fs.mkdirSync(home, { recursive: true }); fs.appendFileSync(file(), JSON.stringify(item) + '\n'); };
  const words = item => item.type === 'function_call' ? `${item.name} ${item.arguments}` : item.type === 'function_call_output' ? item.output : item.content.map(part => part.text).join(' ');
  lines.on('line', async line => {
    const { id, method, params: p = {} } = JSON.parse(line);
    if (method === 'initialize') return reply(id, {});
    if (method === 'model/list') return reply(id, { data: [{ model: 'gpt-fake', displayName: 'GPT fake', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] }] });
    if (method === 'config/read') return reply(id, { config: {} });
    if (method === 'thread/start' || method === 'thread/resume') {
      thread = method === 'thread/resume' ? p.threadId : randomUUID();
      if (method === 'thread/resume' && !known().length) return send({ id, error: { code: -32600, message: `no rollout found for thread id ${thread}` } });
      log({ start: method === 'thread/resume' ? 'resume' : 'new', id: thread, model: p.model ?? null, mode: p.approvalPolicy ?? null, knows: known().map(words) });
      return reply(id, { thread: { id: thread }, model: p.model ?? 'gpt-fake', reasoningEffort: 'low' });
    }
    if (method === 'thread/inject_items') { for (const item of p.items) add(item); log({ injected: p.items.map(words) }); return reply(id, {}); }
    if (method === 'turn/start') {
      const said = p.input.find(item => item.type === 'text')?.text ?? '', turnId = `turn-${++turn}`, about = { threadId: thread, turnId };
      reply(id, { turn: { id: turnId } }); notify('turn/started', { threadId: thread, turn: { id: turnId } }); log({ said });
      add({ type: 'message', role: 'user', content: [{ type: 'input_text', text: said }] });
      if (named('FAKE_ENDED')) return notify('turn/completed', { threadId: thread, turn: { id: turnId, status: 'failed', error: { message: 'token revoked', codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 401 } } } } });
      if (named('FAKE_FULL')) {
        notify('account/rateLimits/updated', { rateLimits: { limitId: 'codex', primary: { usedPercent: 100, windowDurationMins: 300, resetsAt } } });
        return notify('turn/completed', { threadId: thread, turn: { id: turnId, status: 'failed', error: { message: 'usage limit', codexErrorInfo: 'usageLimitExceeded' } } });
      }
      if (said.includes('hang')) await wait(1500);
      if (said.includes('hold')) while (!fs.existsSync(process.env.FAKE_HOLD)) await wait(20);
      if (said.includes('handed')) for (const phase of ['started', 'completed']) notify(`item/${phase}`, { ...about, item: { id: `r${turn}`, type: 'mcpToolCall', server: 'ade_roles', tool: 'role_work', status: phase === 'started' ? 'inProgress' : 'completed', arguments: { role: '글', task: '다듬어 줘' }, result: phase === 'started' ? null : { content: [{ type: 'text', text: '다듬었습니다.\n\n[역할: 글 · 도우미 ID: h-1]' }], structuredContent: null } } });
      const answer = `codex heard: ${said}`; add({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] });
      notify('item/completed', { ...about, item: { id: `m${turn}`, type: 'agentMessage', text: answer } });
      notify('thread/tokenUsage/updated', { ...about, tokenUsage: { total: { inputTokens: turn * 100, cachedInputTokens: 0, outputTokens: turn * 2 }, last: { totalTokens: 500 }, modelContextWindow: 200_000 } });
      return notify('turn/completed', { threadId: thread, turn: { id: turnId, status: 'completed' } });
    }
    if (id !== undefined) reply(id, {});
  });
}
