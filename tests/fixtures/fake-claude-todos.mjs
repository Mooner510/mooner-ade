// A `claude` whose turn is the JSON in the message: a list of blocks to send, each { todos?, parent?, name? } or { say }.
import readline from 'node:readline';
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
send({ type: 'system', subtype: 'init', session_id: 'todo-session', model: 'm', slash_commands: [], tools: [] });
let n = 0;
readline.createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  if (m.type === 'control_request') { send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } }); return; }
  if (m.type !== 'user') return;
  const text = m.message.content.find(part => part.type === 'text').text;
  for (const step of text.startsWith('[') ? JSON.parse(text) : []) send({ type: 'assistant', ...(step.parent && { parent_tool_use_id: step.parent }), message: { id: `m${++n}`, content: [{ type: 'tool_use', id: `t${n}`, name: step.name ?? 'mcp__ade_todo__todo_write', input: { todos: step.todos } }], usage: { input_tokens: 1, output_tokens: 1 } } });
  send({ type: 'assistant', message: { id: `m${++n}`, content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } } });
  send({ type: 'result', is_error: false, result: 'ok', session_id: 'todo-session', total_cost_usd: 0, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 } });
});
