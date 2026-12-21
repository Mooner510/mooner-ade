// Fake `claude -p` for interrupts and approvals: 'slow' runs until interrupted (the interrupt's result comes a moment after its control answer, like the
// real CLI), 'approve' asks for a tool and then crashes while the approval is open, anything else is answered at once.
import readline from 'node:readline';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const sessionId = process.env.ADE_TEST_CLAUDE_SESSION ?? 'control-session';
const result = (extra = {}) => send({ type: 'result', is_error: false, result: 'ok', session_id: sessionId, total_cost_usd: 0.01, duration_ms: 5, num_turns: 1, ...extra });
const taskSnapshot = (...entries) => send({ type: 'system', subtype: 'background_tasks_changed', tasks: entries.map(([id, runId]) => ({ task_id: id, run_id: runId, task_type: 'local_bash', description: id })), session_id: sessionId });
send({ type: 'system', subtype: 'init', session_id: sessionId, model: 'fake-model', permissionMode: 'default', slash_commands: [], tools: ['Bash'], ...(process.env.ADE_TEST_REPORT_CWD && { cwd: process.env.ADE_TEST_REPORT_CWD }) });
let running = false, askx = 0, allow = [], mcpAnswer = 'grants'; // allow: the permissions.allow the host put into the flag settings
readline.createInterface({ input: process.stdin }).on('line', line => {
  let message; try { message = JSON.parse(line); } catch { return; }
  if (message.type === 'control_request' && message.request?.subtype === 'interrupt') {
    if (process.env.ADE_TEST_INTERRUPT_LOG) appendFileSync(process.env.ADE_TEST_INTERRUPT_LOG, JSON.stringify(message.request) + '\n');
    send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id } });
    setTimeout(() => { running = false; result({ is_error: true, terminal_reason: 'aborted_streaming', result: '' }); }, 150);
    return;
  }
  if (message.type === 'control_request' && message.request?.subtype === 'cancel_async_message') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { cancelled: true } } });
    return;
  }
  if (message.type === 'control_request' && message.request?.subtype === 'stop_task') { // the CLI reports the stopped task itself, after its control reply
    if (message.request.task_id === 'task-missing') {
      send({ type: 'control_response', response: { subtype: 'error', request_id: message.request_id, error: 'No task found with ID task-missing' } });
      return;
    }
    send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id } });
    send({ type: 'system', subtype: 'task_notification', tool_use_id: 'toolu_bg', task_id: message.request.task_id, status: 'stopped', session_id: 'control-session' });
    return;
  }
  if (message.type === 'control_request' && message.request?.subtype === 'apply_flag_settings') {
    allow = message.request.settings?.permissions?.allow ?? allow;
    send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id } });
    return;
  }
  if (message.type === 'control_response' && String(message.response?.request_id).startsWith('req-x')) { // the answer to 'askx:': decision and what the host asked the CLI to remember
    send({ type: 'assistant', message: { id: `m${Date.now()}`, content: [{ type: 'text', text: `x=${message.response.response?.behavior} grants=${JSON.stringify(message.response.response?.updatedPermissions ?? [])}` }] } });
    result();
    return;
  }
  if (message.type === 'control_response' && message.response?.request_id === 'req-mcp' && mcpAnswer === 'grants') { // the host's answer to 'askmcp': what it asked the CLI to remember
    send({ type: 'assistant', message: { id: `m${Date.now()}`, content: [{ type: 'text', text: `grants=${JSON.stringify(message.response.response?.updatedPermissions ?? [])}` }] } });
    result();
    return;
  }
  if (message.type === 'control_response' && String(message.response?.request_id).startsWith('req-plan')) { // the answer to 'planask': decision, the mode it asked for, and the refusal's words
    const answer = message.response.response;
    send({ type: 'assistant', message: { id: `p${Date.now()}`, content: [{ type: 'text', text: `plan=${answer?.behavior}|${JSON.stringify(answer?.updatedPermissions ?? [])}|${answer?.message ?? ''}` }] } });
    result();
    return;
  }
  if (message.type === 'control_response') { // the host's answer to a can_use_tool request: what it decided is the next assistant text
    const answer = message.response?.response;
    send({ type: 'assistant', message: { id: `a${Date.now()}`, content: [{ type: 'text', text: `${message.response?.request_id}=${answer?.behavior}` }] } });
    result();
    return;
  }
  if (message.type !== 'user') return;
  if (message.uuid && running) return; // a steering line is held behind the running turn
  if (message.uuid) send({ type: 'user', uuid: message.uuid, isReplay: true, message: message.message });
  const text = message.message?.content?.find?.(part => part.type === 'text')?.text ?? '';
  if (text === 'peer-messages' && process.env.ADE_TEST_PEER_TRANSCRIPT) {
    const timestamp = new Date().toISOString();
    const live = { type: 'user', uuid: 'a0000000-0000-4000-8000-000000000001', timestamp, origin: { kind: 'peer', from: 'uds:/tmp/live.sock', name: 'wave-3e', body: '테스트를 재실행했어요.' }, message: { role: 'user', content: 'wrapped message' } };
    const fileOnly = { type: 'user', uuid: 'a0000000-0000-4000-8000-000000000002', timestamp, message: { role: 'user', content: 'Another Claude session sent a message while you were working:\n<cross-session-message from="uds:/tmp/file.sock" from-name="wave-ac">\n남은 검수를 이어서 실행했어요.\n</cross-session-message>' } };
    send({ ...live, isReplay: true });
    appendFileSync(process.env.ADE_TEST_PEER_TRANSCRIPT, [live, fileOnly].map(row => JSON.stringify(row) + '\n').join(''));
    send({ type: 'assistant', uuid: 'a0000000-0000-4000-8000-000000000003', message: { id: 'peer-reply', content: [{ type: 'text', text: '두 세션의 답을 받았습니다.' }] } });
    result();
    return;
  }
  if (text.endsWith('whereami')) { send({ type: 'assistant', message: { id: `m${Date.now()}`, content: [{ type: 'text', text: `cwd=${process.cwd()}|note=${text.startsWith('[ADE]')}|port=${process.env.ADE_PORT ?? ''}:${process.env.ADE_PORT_COUNT ?? ''}` }] } }); result(); return; }
  if (text === 'slow') { running = true; return; }
  if (text === 'bgnotice') { // a background subagent whose end only shows up as the task-notification user row (no task_notification event)
    send({ type: 'system', subtype: 'task_started', tool_use_id: 'toolu_bn', task_id: 'task-bn', description: 'short', subagent_type: 'general-purpose', is_backgrounded: true, session_id: sessionId });
    setTimeout(() => send({ type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user', content: '<task-notification>\n<task-id>task-bn</task-id>\n<status>completed</status>\n<summary>Agent "short" finished</summary>\n</task-notification>' } }), 150);
  }
  if (text === 'bgidonly') { // feedback #66: a background shell whose end names only the CLI's task (no tool_use_id, no run_id); beta21 kept it "running"
    send({ type: 'system', subtype: 'task_started', tool_use_id: 'toolu_io', task_id: 'task-io', description: 'bunx next start', is_backgrounded: true, session_id: sessionId });
    setTimeout(() => send({ type: 'system', subtype: 'task_notification', task_id: 'task-io', status: 'completed', session_id: sessionId }), 150);
  }
  if (text === 'bgmissing') send({ type: 'system', subtype: 'task_started', tool_use_id: 'toolu_missing', task_id: 'task-missing', description: 'lost', is_backgrounded: true, session_id: sessionId });
  if (text === 'bgsnapshot') {
    for (const [id, background] of [['gone', true], ['watch', true], ['foreground', false]]) {
      send({ type: 'system', subtype: 'task_started', tool_use_id: `toolu_${id}`, task_id: id, description: id, is_backgrounded: background, session_id: sessionId });
    }
    taskSnapshot(['gone'], ['watch']);
    taskSnapshot(['watch']);
  }
  if (text === 'bgrestart') {
    const calls = ['gone', 'watch'].map(id => ({ type: 'tool_use', id: `toolu_${id}`, name: 'Bash', input: { command: `bunx next start # ${id}`, run_in_background: true } }));
    send({ type: 'assistant', message: { id: 'm-background', content: calls } });
    for (const id of ['gone', 'watch']) send({ type: 'system', subtype: 'task_started', tool_use_id: `toolu_${id}`, task_id: id, run_id: '001', is_backgrounded: true, session_id: sessionId });
    taskSnapshot(['gone', '001'], ['watch', '001']);
  }
  if (text === 'bgrestore') {
    taskSnapshot(['watch', '001']); // gone ended while the app held its earlier live.json
    send({ type: 'system', subtype: 'task_started', tool_use_id: 'toolu_watch_again', task_id: 'watch', run_id: '002', is_backgrounded: true, session_id: sessionId });
    taskSnapshot(); // previous run's removal arrived before the first list for run 002
    taskSnapshot(['watch', '002']);
    taskSnapshot(['watch', '001']); // a frame from the earlier run
    send({ type: 'system', subtype: 'task_notification', task_id: 'watch', run_id: '001', status: 'completed', session_id: sessionId });
  }
  if (text === 'bgfinish') {
    send({ type: 'system', subtype: 'task_notification', task_id: 'watch', run_id: '002', status: 'completed', session_id: sessionId });
    taskSnapshot();
  }
  if (text === 'bgnoid') send({ type: 'system', subtype: 'task_started', task_id: 'task-noid', description: 'no id', is_backgrounded: true, session_id: sessionId });
  if (text === 'bgstale' && process.env.CLAUDE_CONFIG_DIR) { // a task the CLI itself already reports as finished: its state file says idle
    send({ type: 'system', subtype: 'task_started', tool_use_id: 'toolu_st', task_id: 'task-st', description: 'lost', is_backgrounded: true, session_id: sessionId });
    mkdirSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'sessions'), { recursive: true });
    writeFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, status: 'idle', sessionId }));
  }
  if (text === 'bgtask') { // a background subagent that outlives its turn: it ends only by stop_task (or with the child)
    send({ type: 'system', subtype: 'task_started', tool_use_id: 'toolu_bg', task_id: 'task-bg', description: 'long', subagent_type: 'general-purpose', is_backgrounded: true, session_id: 'control-session' });
  }
  if (text === 'blocked' || text === 'blockedcompound') { // auto mode refuses the call: only the error result's text says so
    const command = text === 'blocked' ? 'git push origin main' : 'echo $(git push)';
    send({ type: 'assistant', message: { id: 'm-blocked', content: [{ type: 'tool_use', id: 'toolu_blk', name: 'Bash', input: { command } }] } });
    send({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_blk', is_error: true, content: "Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Merge Without Review]. If you have other tasks that don't depend on this action, continue working on those." }] } });
    send({ type: 'assistant', message: { id: 'm-blocked-2', content: [{ type: 'text', text: 'blocked' }] } });
    result();
    return;
  }
  if (text === 'handoffwait') { // a handoff_wait call holds the turn until the user runs the script: the chat asks for the user meanwhile
    send({ type: 'assistant', message: { id: 'm-hw', content: [{ type: 'tool_use', id: 'toolu_hw', name: 'mcp__mooner_server__handoff_wait', input: { name: 'deploy' } }] } });
    setTimeout(() => {
      send({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_hw', content: 'done' }] } });
      send({ type: 'assistant', message: { id: 'm-hw-2', content: [{ type: 'text', text: 'ran' }] } });
      result();
    }, 600);
    return;
  }
  if (text.includes('다시 실행해')) { send({ type: 'assistant', message: { id: `m${Date.now()}`, content: [{ type: 'text', text: `allow=${JSON.stringify(allow)}` }] } }); result(); return; }
  if (text.startsWith('askx:')) { // server_exec-like MCP tool whose input differs every time, with the CLI's own session-rule suggestion; the CLI here never honours an allow rule (an `ask` rule in settings beats it)
    send({ type: 'control_request', request_id: `req-x${++askx}`, request: { subtype: 'can_use_tool', tool_name: 'mcp__mooner_server__server_exec', input: { command: text.slice(5) }, tool_use_id: `toolu_x${askx}`,
      permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'mcp__mooner_server__server_exec' }], behavior: 'allow', destination: 'session' }] } });
    return;
  }
  if (text === 'limits') { // the CLI reports a plan limit whenever its rounded share moves: 91% twice, then 96%, and a plain allowed report that is not worth a line
    const limit = (status, utilization) => send({ type: 'rate_limit_event', rate_limit_info: { status, rateLimitType: 'five_hour', utilization, surpassedThreshold: status === 'allowed' ? undefined : 0.9, resetsAt: 1794808800 } });
    limit('allowed', 0.2); limit('allowed_warning', 0.91); limit('allowed_warning', 0.91); limit('allowed_warning', 0.96);
    send({ type: 'assistant', message: { id: `m${Date.now()}`, content: [{ type: 'text', text: 'ok' }] } }); result(); return;
  }
  if (text === 'askmcp') { // an MCP tool the CLI offers no suggestions for
    mcpAnswer = 'grants';
    send({ type: 'control_request', request_id: 'req-mcp', request: { subtype: 'can_use_tool', tool_name: 'mcp__srv__run', input: { command: 'x' }, tool_use_id: 'toolu_mcp' } });
    return;
  }
  if (text.startsWith('planfile:')) { // a Write of one file (the plan file in Plan mode); the answer comes back as the generic `req-pf<n>=allow|deny` text
    send({ type: 'control_request', request_id: `req-pf${++askx}`, request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: text.slice(9), content: '# 계획' }, tool_use_id: `toolu_pf${askx}` } });
    return;
  }
  if (text === 'planask') { // the end of planning: ExitPlanMode asks for the plan to be approved
    send({ type: 'assistant', message: { id: 'm-plan', content: [{ type: 'tool_use', id: 'toolu_read', name: 'Read', input: { file_path: 'src/a.js' } }, { type: 'text', text: 'a.js를 읽었습니다.' }] } });
    send({ type: 'control_request', request_id: `req-plan${++askx}`, request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '# 계획\n\n## 단계\n1. 구현' }, tool_use_id: 'toolu_plan' } });
    return;
  }
  if (text === 'bypass') { send({ type: 'system', subtype: 'status', permissionMode: 'bypassPermissions', session_id: 'control-session' }); result(); return; }
  if (text === 'mcpask') { mcpAnswer = 'behavior'; send({ type: 'control_request', request_id: 'req-mcp', request: { subtype: 'can_use_tool', tool_name: 'mcp__srv__tool', input: { a: 1 }, tool_use_id: 'toolu_m' } }); return; }
  if (text === 'plainask') { send({ type: 'control_request', request_id: 'req-ask', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_q', input: { questions: [{ question: '고르세요', header: '선택', multiSelect: false, options: [{ label: 'A', description: '첫째' }, { label: 'B', description: '둘째' }] }] } } }); return; }
  if (text === 'approve') {
    send({ type: 'control_request', request_id: 'req-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'toolu_1' } });
    setTimeout(() => process.exit(1), 150);
    return;
  }
  send({ type: 'assistant', message: { id: `m${Date.now()}`, content: [{ type: 'text', text: 'ok' }] } });
  result();
});
