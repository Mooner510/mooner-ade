// Fake claude child that emits streaming usage before the final assistant + result.
import readline from 'node:readline';
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
send({ type: 'system', subtype: 'init', session_id: 'usage-session', model: 'fake-model', permissionMode: 'default', slash_commands: [], tools: [] });
// Live token updates reach the screen at most every 150ms (chat.js publishSoon), so each step waits past that window to be seen on its own.
const later = () => new Promise(resolve => setTimeout(resolve, 200));
readline.createInterface({ input: process.stdin }).on('line', async line => {
  let message; try { message = JSON.parse(line); } catch { return; }
  if (message.type !== 'user') return;
  if (message.uuid) send({ type: 'user', uuid: message.uuid, isReplay: true, message: message.message }); // --replay-user-messages: the CLI acknowledges a line it takes in
  send({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 80 }); await later();
  const id = message.uuid || 'm-live';
  send({ type: 'stream_event', event: { type: 'message_start', message: { id, model: 'claude-fable-5-2', usage: { input_tokens: 120, output_tokens: 0 } } } }); await later();
  send({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x'.repeat(80) } } }); await later(); // ~20 tokens before the API reports any
  send({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: 35 } } }); await later();
  send({ type: 'assistant', message: { id, model: 'claude-fable-5-2', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 120, output_tokens: 35 } } });
  // the real CLI restores the session total on --resume, so a replaced child reports the running total
  send({ type: 'result', is_error: false, result: 'ok', session_id: 'usage-session', total_cost_usd: process.argv.includes('--resume') ? 0.06 : 0.03, duration_ms: 8, num_turns: 1, usage: { input_tokens: 120, output_tokens: 35 } });
});
