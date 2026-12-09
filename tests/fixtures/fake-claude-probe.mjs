// Fake `claude -p` that logs what it was started with (--model, CLAUDE_CODE_ARTIFACT) and every control request to the file named by PROBE_LOG, answers control requests with success and echoes user lines.
import readline from 'node:readline';
import { appendFileSync, readFileSync } from 'node:fs';
const tokens = () => { try { return Number(readFileSync(process.env.PROBE_LOG + '.tokens', 'utf8')); } catch { return 1; } }; // the size of the conversation the next answer reports
const log = line => appendFileSync(process.env.PROBE_LOG, JSON.stringify(line) + '\n');
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const at = process.argv.indexOf('--model');
log({ start: true, model: at >= 0 ? process.argv[at + 1] : null, resume: process.argv.includes('--resume'), artifact: process.env.CLAUDE_CODE_ARTIFACT ?? null });
send({ type: 'system', subtype: 'init', session_id: 'probe-session', model: 'fake-model', permissionMode: 'default', slash_commands: [], tools: [] });
readline.createInterface({ input: process.stdin }).on('line', line => {
  let message; try { message = JSON.parse(line); } catch { return; }
  if (message.type === 'control_request') { log({ control: message.request?.subtype, model: message.request?.model, settings: message.request?.settings }); send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: {} } }); return; }
  if (message.type !== 'user') return;
  const said = message.message?.content?.find?.(part => part.type === 'text')?.text ?? '';
  setTimeout(() => {
  send({ type: 'assistant', message: { id: 'echo-' + Date.now(), content: [{ type: 'text', text: said }], usage: { input_tokens: tokens(), output_tokens: 1 } } });
  send({ type: 'result', is_error: false, result: said, session_id: 'probe-session', total_cost_usd: 0.01, duration_ms: 5, num_turns: 1 });
  }, Number(process.env.PROBE_DELAY ?? 0));
});
