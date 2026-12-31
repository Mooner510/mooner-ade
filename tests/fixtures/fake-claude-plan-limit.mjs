// Fake `claude -p` for the plan limit and the next-message guess. A line holding "limit" is refused like the CLI does it (rate_limit_event, then a failed result);
// anything else is answered (FAKE_TOKEN_ENDED: refused as a token that ended; "hang": after 2.5 s; "background": a background task goes on for 400 ms after the turn), and followed by the CLI's guess at the next message when it was started with --prompt-suggestions.
import readline from 'node:readline';
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const suggest = process.argv.includes('--prompt-suggestions');
const resetsAt = Math.floor(Date.now() / 1000) + Number(process.env.FAKE_RESET_IN ?? 3600);
send({ type: 'system', subtype: 'init', session_id: 'plan-session', model: 'fake-model', permissionMode: 'default', slash_commands: [], tools: [] });
readline.createInterface({ input: process.stdin }).on('line', async line => {
  let message; try { message = JSON.parse(line); } catch { return; }
  if (message.type !== 'user') return;
  const said = message.message?.content?.find?.(part => part.type === 'text')?.text ?? '';
  if (message.uuid) send({ type: 'user', uuid: message.uuid, isReplay: true, message: message.message });
  if (said.includes('background')) {
    send({ type: 'system', subtype: 'task_started', task_id: 't1', tool_use_id: 'toolu_bg', description: 'build', task_type: 'local_bash' });
    setTimeout(() => send({ type: 'system', subtype: 'task_notification', task_id: 't1', tool_use_id: 'toolu_bg', status: 'completed', summary: 'done' }), 400);
  }
  if (process.env.FAKE_TOKEN_ENDED === '1') { // as the real CLI ends a turn whose token was refused
    const text = 'Failed to authenticate. API Error: 401 OAuth access token is invalid.';
    send({ type: 'assistant', error: 'authentication_failed', message: { id: `m${Date.now()}`, model: '<synthetic>', content: [{ type: 'text', text }] } });
    send({ type: 'result', is_error: true, subtype: 'success', terminal_reason: 'api_error', api_error_status: 401, api_error_type: 'authentication_error', result: text, session_id: 'plan-session', total_cost_usd: 0, duration_ms: 5, num_turns: 1 });
    return;
  }
  if (said.includes('limit') || process.env.FAKE_ALWAYS_LIMIT === '1') {
    send({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt, ...(said.includes('extra') && { isUsingOverage: true }) } });
    send({ type: 'result', is_error: true, subtype: 'success', result: "You've hit your limit", session_id: 'plan-session', total_cost_usd: 0, duration_ms: 5, num_turns: 1 });
    return;
  }
  if (said.includes('hang')) await new Promise(resolve => setTimeout(resolve, 2500));
  send({ type: 'assistant', message: { id: `m${Date.now()}`, content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } } });
  send({ type: 'result', is_error: false, result: 'ok', session_id: 'plan-session', total_cost_usd: 0.01, duration_ms: 5, num_turns: 1 });
  if (suggest) setTimeout(() => send({ type: 'prompt_suggestion', suggestion: ' 테스트도 돌려줘 ', uuid: 'x', session_id: 'plan-session' }), 20);
});
