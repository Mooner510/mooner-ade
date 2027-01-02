// Fake `claude -p` for what a chat waits for (chat-waits.test.mjs), in the shapes of 2.1.358. Every start and every message it gets goes into ADE_TEST_WAITS_LOG.
// 'wait' runs a silent background command, 'wakeup <ms>' and 'once <ms>' set a time, 'cron' a repeating job, 'crash' dies a moment after its turn, anything else is answered at once.
import readline from 'node:readline';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const log = (...entry) => appendFileSync(process.env.ADE_TEST_WAITS_LOG, JSON.stringify(entry) + '\n');
const send = message => process.stdout.write(JSON.stringify({ ...message, session_id: 'waits-session' }) + '\n');
const say = text => send({ type: 'assistant', uuid: crypto.randomUUID(), message: { id: `m${Date.now()}${Math.random()}`, content: [{ type: 'text', text }] } });
const result = () => send({ type: 'result', is_error: false, result: 'ok', total_cost_usd: 0.01, duration_ms: 5, num_turns: 1 });
const use = (name, input, answer) => {
  const id = `toolu_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  send({ type: 'assistant', uuid: crypto.randomUUID(), message: { id: `m${id}`, content: [{ type: 'tool_use', id, name, input }] } });
  send({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'set' }] }, tool_use_result: answer });
};
const fire = source => { init(); send({ type: 'command_lifecycle', state: 'started', wakeup_source: source }); say(`fired ${source}`); result(); };
// The CLI's own state file says idle while a background command runs, as the real one does.
if (process.env.CLAUDE_CONFIG_DIR) {
  const sessions = path.join(process.env.CLAUDE_CONFIG_DIR, 'sessions'); mkdirSync(sessions, { recursive: true });
  writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'waits-session', cwd: process.cwd(), startedAt: Date.now(), status: 'idle' }));
}
log('start', process.pid, process.argv.includes('--resume'));
const init = () => send({ type: 'system', subtype: 'init', model: 'fake-model', permissionMode: 'default', slash_commands: [], tools: ['Bash'] }); // with each turn, as the real one: none at the start
readline.createInterface({ input: process.stdin }).on('line', line => {
  let message; try { message = JSON.parse(line); } catch { return; }
  if (message.type === 'control_request') { send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id } }); return; }
  if (message.type !== 'user') return;
  if (message.uuid) send({ type: 'user', uuid: message.uuid, isReplay: true, message: message.message });
  const text = message.message?.content?.find?.(part => part.type === 'text')?.text ?? '', [word, ms] = text.split(' ');
  log('say', process.pid, text);
  init();
  if (word === 'wait' || word === 'crash') {
    send({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'bwait', run_id: 'r1', task_type: 'local_bash', description: 'wait for CI' }] });
    send({ type: 'system', subtype: 'task_started', tool_use_id: 'toolu_wait', task_id: 'bwait', run_id: 'r1', description: 'wait for CI', is_backgrounded: true, task_type: 'local_bash' });
    if (word === 'crash') setTimeout(() => process.exit(3), 200);
  }
  if (word === 'wakeup') {
    const at = Date.now() + Number(ms);
    use('ScheduleWakeup', { delaySeconds: 60, reason: 'later', prompt: 'look at CI again' }, { scheduledFor: at, clampedDelaySeconds: 60, wasClamped: false, outsideLoop: true });
    setTimeout(() => fire('loop_wakeup'), Number(ms));
  }
  if (word === 'once') use('CronCreate', { cron: '1 2 3 4 *', prompt: 'one-time job', recurring: false }, { id: 'aaaaaaaa', humanSchedule: '1 2 3 4 *', recurring: false, durable: false, nextFireAt: Date.now() + Number(ms) });
  if (word === 'cron') use('CronCreate', { cron: '0 */2 * * *', prompt: 'report', recurring: true }, { id: 'bbbbbbbb', humanSchedule: 'Every 2 hours', recurring: true, durable: false, nextFireAt: Date.now() + 7200_000, maxAgeMs: 2592000000 });
  if (word === 'uncron') use('CronDelete', { id: 'bbbbbbbb' }, { id: 'bbbbbbbb' });
  say(`said ${text}`);
  result();
});
