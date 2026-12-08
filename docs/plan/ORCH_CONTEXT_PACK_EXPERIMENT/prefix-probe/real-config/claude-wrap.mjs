// stands in for the claude executable of a rig chat: the same arguments plus PROBE_EXTRA (space separated), stdio passed through.
// PROBE_LEADIN=<text>: the first user line of stdin gets a constant first content block with its own cache marker (the text, ttl 1h) in front of ADE's blocks; every other line passes unchanged.
import { spawn } from 'node:child_process';
import readline from 'node:readline';
const extra = (process.env.PROBE_EXTRA || '').split(' ').filter(Boolean);
const leadin = process.env.PROBE_LEADIN;
const child = spawn(process.env.PROBE_CLAUDE, [...process.argv.slice(2), ...extra], { stdio: [leadin ? 'pipe' : 'inherit', 'inherit', 'inherit'], env: process.env });
if (leadin) {
  let done = false;
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', line => {
    if (!done) { try { const m = JSON.parse(line); if (m.type === 'user' && Array.isArray(m.message?.content)) { done = true; m.message.content = [{ type: 'text', text: leadin, cache_control: { type: 'ephemeral', ttl: '1h' } }, ...m.message.content]; line = JSON.stringify(m); } } catch {} }
    child.stdin.write(line + '\n');
  });
  rl.on('close', () => child.stdin.end());
}
child.on('exit', code => process.exit(code ?? 0));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => child.kill(sig));
