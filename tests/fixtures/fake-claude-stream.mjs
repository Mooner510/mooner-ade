// Minimal fake `claude -p` stream-json child: prints init, then answers every user line with one text message and a result.
import readline from 'node:readline';
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
let subTimer = null, seenUser = false;
const stopSub = () => { clearInterval(subTimer); subTimer = null; };
const usage = { input_tokens: 1, output_tokens: 1 };
const result = (text, cost = 0.01) => send({ type: 'result', is_error: false, result: text, session_id: 'fake-session', total_cost_usd: cost, duration_ms: 5, num_turns: 1 });
send({ type: 'system', subtype: 'init', session_id: 'fake-session', model: process.env.FAKE_MODEL || 'fake-model', permissionMode: 'default', slash_commands: ['compact'], tools: ['Bash'] });
readline.createInterface({ input: process.stdin }).on('line', line => {
  let message; try { message = JSON.parse(line); } catch { return; }
  if (message.type === 'control_request' && message.request?.subtype === 'set_permission_mode') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { permissionMode: message.request.mode } } });
    return;
  }
  // `get_context_usage`: what the CLI says its Auto Compact window is. FAKE_CONTEXT_USAGE is the answer before the first user line, FAKE_CONTEXT_USAGE_AFTER the one after it
  // (the real CLI reports its model's whole window until the first reply, then the window an experiment sets).
  if (message.type === 'control_request' && message.request?.subtype === 'get_context_usage') {
    const raw = (seenUser && process.env.FAKE_CONTEXT_USAGE_AFTER) || process.env.FAKE_CONTEXT_USAGE;
    send({ type: 'control_response', response: raw ? { subtype: 'success', request_id: message.request_id, response: JSON.parse(raw) } : { subtype: 'error', request_id: message.request_id, error: 'unsupported' } });
    return;
  }
  // The CLI hands a question to its host as a can_use_tool request and continues once the host's control_response comes back.
  if (message.type === 'control_response') {
    const reply = message.response?.response ?? {};
    send({ type: 'assistant', message: { id: 'ask-reply-' + Date.now(), content: [{ type: 'text', text: reply.behavior === 'allow' ? 'answers=' + JSON.stringify(reply.updatedInput?.answers) : 'denied: ' + reply.message }], usage: { input_tokens: 1, output_tokens: 1 } } });
    send({ type: 'result', is_error: false, result: 'asked', session_id: 'fake-session', total_cost_usd: 0.01, duration_ms: 5, num_turns: 1 });
    return;
  }
  if (message.type !== 'user') return;
  seenUser = true;
  const said = message.message?.content?.find?.(part => part.type === 'text')?.text;
  // A subagent that keeps emitting after the main turn has ended, until the next user line. The main thread is idle the whole time.
  if (said === 'subrun') {
    stopSub();
    if (message.uuid) send({ type: 'user', uuid: message.uuid, isReplay: true, message: message.message });
    send({ type: 'assistant', message: { id: 'main-sub', content: [{ type: 'tool_use', id: 'toolu_agent', name: 'Agent', input: {} }], usage } });
    result('waiting');
    let n = 0;
    subTimer = setInterval(() => {
      n += 1;
      send({ type: 'assistant', parent_tool_use_id: 'toolu_agent', message: { id: `live${n}`, content: [{ type: 'tool_use', id: `toolu_live_${n}`, name: 'Bash', input: {} }], usage } });
      // The first result omits parent_tool_use_id; it still belongs to the subagent because the call did.
      send({ type: 'user', ...(n > 1 ? { parent_tool_use_id: 'toolu_agent' } : {}), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_live_${n}`, content: 'tick' }] } });
    }, 40);
    return;
  }
  stopSub();
  // A main-thread hand-back that arrives after the user's turn, then goes quiet, then speaks again. Not a subagent.
  if (said === 'reopen') {
    if (message.uuid) send({ type: 'user', uuid: message.uuid, isReplay: true, message: message.message });
    send({ type: 'assistant', message: { id: 'r0', content: [{ type: 'text', text: 'ok' }], usage } });
    result('ok');
    setTimeout(() => send({ type: 'assistant', message: { id: 'later1', content: [{ type: 'text', text: 'back' }], usage } }), 30);
    setTimeout(() => send({ type: 'assistant', message: { id: 'later2', content: [{ type: 'text', text: 'again' }], usage } }), 300);
    setTimeout(() => result('done', 0.02), 340);
    return;
  }
  // The same hand-back, but the CLI auto-compacts before it answers: silent far longer than the test's quietMs, then the boundary and the rest of the turn.
  if (said === 'reopen-compact') {
    if (message.uuid) send({ type: 'user', uuid: message.uuid, isReplay: true, message: message.message });
    send({ type: 'assistant', message: { id: 'r0', content: [{ type: 'text', text: 'ok' }], usage } });
    result('ok');
    setTimeout(() => send({ type: 'assistant', message: { id: 'before', content: [{ type: 'text', text: 'back' }], usage } }), 30);
    setTimeout(() => send({ type: 'system', subtype: 'status', status: 'compacting', session_id: 'fake-session' }), 60);
    setTimeout(() => send({ type: 'system', subtype: 'status', status: null, compact_result: 'success', session_id: 'fake-session' }), 400);
    setTimeout(() => send({ type: 'assistant', message: { id: 'after', content: [{ type: 'text', text: 'again' }], usage } }), 420);
    setTimeout(() => result('done', 0.02), 440);
    return;
  }
  // The same hand-back, but it runs a tool the turn waits on (a long test run) that is silent far longer than the test's quietMs. `reopen-bg-tool`: the tool is backgrounded.
  if (said === 'reopen-tool' || said === 'reopen-bg-tool') {
    const background = said === 'reopen-bg-tool';
    if (message.uuid) send({ type: 'user', uuid: message.uuid, isReplay: true, message: message.message });
    send({ type: 'assistant', message: { id: 'r0', content: [{ type: 'text', text: 'ok' }], usage } });
    result('ok');
    setTimeout(() => send({ type: 'assistant', message: { id: 'tool-use', content: [{ type: 'tool_use', id: 'toolu_slow', name: 'Bash', input: { command: 'sleep' } }], usage } }), 30);
    setTimeout(() => send({ type: 'system', subtype: 'task_started', tool_use_id: 'toolu_slow', task_id: 'slow1', description: 'slow', is_backgrounded: background, session_id: 'fake-session' }), 40);
    setTimeout(() => send({ type: 'system', subtype: 'task_notification', tool_use_id: 'toolu_slow', status: 'completed', session_id: 'fake-session' }), 400);
    setTimeout(() => send({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_slow', content: 'done' }] } }), 410);
    setTimeout(() => send({ type: 'assistant', message: { id: 'after-tool', content: [{ type: 'text', text: 'finished' }], usage } }), 430);
    setTimeout(() => result('done', 0.02), 450);
    return;
  }
  // A resumed child whose first turn (an old-task notice) ends empty while the user's line is lost; the resend is answered normally.
  if (message.message?.content?.some(part => part.text === 'swallow') && !globalThis.swallowed) {
    globalThis.swallowed = true;
    send({ type: 'result', is_error: false, result: '', session_id: 'fake-session', total_cost_usd: 0, duration_ms: 1, num_turns: 1 });
    return;
  }
  // The same, but the startup turn answers with text of its own (a resumed child that reports the old tasks): only the missing echo shows the line was lost.
  if (message.message?.content?.some(part => part.text === 'swallowtext') && !globalThis.swallowedText) {
    globalThis.swallowedText = true;
    send({ type: 'assistant', message: { id: 'notice-' + Date.now(), content: [{ type: 'text', text: 'old task notice' }], usage: { input_tokens: 1, output_tokens: 1 } } });
    send({ type: 'result', is_error: false, result: 'old task notice', session_id: 'fake-session', total_cost_usd: 0, duration_ms: 1, num_turns: 1 });
    return;
  }
  if (message.uuid) send({ type: 'user', uuid: message.uuid, isReplay: true, message: message.message }); // --replay-user-messages: the CLI acknowledges a line it takes in
  if (message.message?.content?.some(part => part.text === 'ask')) {
    send({ type: 'control_request', request_id: 'ask-' + Date.now(), request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_q', input: { questions: [{ question: '고르세요', header: '선택', multiSelect: false, options: [{ label: 'A', description: '첫째' }, { label: 'B', description: '둘째' }] }] } } });
    return;
  }
  // Background sub-agents: the main turn ends with a result, the sub-agent keeps working, then its hand-back opens another turn (as the real CLI does).
  if (message.message?.content?.some(part => part.text === 'background')) {
    const sub = (id, content) => send({ type: 'assistant', parent_tool_use_id: 'toolu_agent', message: { id, content, usage: { input_tokens: 1, output_tokens: 1 } } });
    send({ type: 'assistant', message: { id: 'main1', content: [{ type: 'tool_use', id: 'toolu_agent', name: 'Agent', input: {} }], usage: { input_tokens: 1, output_tokens: 1 } } });
    send({ type: 'result', is_error: false, result: 'waiting', session_id: 'fake-session', total_cost_usd: 0.01, duration_ms: 5, num_turns: 1 });
    setTimeout(() => {
      send({ type: 'stream_event', parent_tool_use_id: 'toolu_agent', event: { type: 'message_start', message: { id: 'sub1', usage } } });
      sub('sub1', [{ type: 'tool_use', id: 'toolu_sub', name: 'Bash', input: {} }]);
      send({ type: 'stream_event', parent_tool_use_id: 'toolu_agent', event: { type: 'message_delta', usage: { output_tokens: 17 } } });
    }, 150);
    setTimeout(() => send({ type: 'user', parent_tool_use_id: 'toolu_agent', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_sub', content: 'done' }] } }), 300);
    setTimeout(() => {
      send({ type: 'assistant', message: { id: 'main2', content: [{ type: 'text', text: 'all done' }], usage } });
      send({ type: 'result', is_error: false, result: 'all done', session_id: 'fake-session', total_cost_usd: 0.02, duration_ms: 5, num_turns: 1,
        usage, modelUsage: { 'fake-model': { inputTokens: 3, outputTokens: 19 } } });
    }, 450);
    return;
  }
  send({ type: 'assistant', message: { id: `m${Date.now()}`, content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } } });
  send({ type: 'ai-title', aiTitle: 'AI가 붙인 제목' });
  send({ type: 'result', is_error: false, result: 'ok', session_id: 'fake-session', total_cost_usd: 0.01, duration_ms: 5, num_turns: 1 });
});
