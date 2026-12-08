// Does a constant first message let the environment block (user MCP lists, skills) be read from the cache?
// X: one volatile first message (as ADE sends it today). Y: a constant opener, then the volatile message as the second one.
//   node opener-test.mjs <cfg dir> <append file> <work dir> [sessions=3]
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync, readFileSync } from 'node:fs';
const [cfg, base, cwd, n = '3'] = process.argv.slice(2);
const claude = 'C:/Users/hsung/.local/bin/claude.exe';
const words = k => Array.from({ length: k }, () => randomBytes(3).toString('hex')).join(' ');
function session(file, turns, extra = []) {
  return new Promise(done => {
    const c = spawn(claude, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', 'claude-haiku-5-5', '--effort', 'low', '--append-system-prompt-file', file, ...(process.env.MCPFILE ? ['--mcp-config', process.env.MCPFILE] : []), ...extra], { cwd, env: { ...process.env, CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_ARTIFACT: '0' }, stdio: ['pipe', 'pipe', 'ignore'] });
    const line = t => c.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: t }] } }) + '\n');
    let buf = '', results = 0; const byId = new Map(); let tools = 0;
    c.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(l);
      if (m.type === 'system' && m.subtype === 'init') tools = m.tools.length;
      if (m.type === 'assistant' && m.message?.usage && !m.parent_tool_use_id) byId.set(m.message.id, m.message.usage);
      if (m.type === 'result') { results++; if (results < turns.length) line(turns[results]); else c.stdin.end(); } } catch {} } });
    c.on('close', () => done({ tools, reqs: [...byId.values()].map(u => ({ read: u.cache_read_input_tokens, write: u.cache_creation_input_tokens, in: u.input_tokens })) }));
    line(turns[0]);
    setTimeout(() => c.kill(), 120000);
  });
}
const pct = r => (r.read / (r.read + r.write + r.in)).toFixed(3);
for (const arm of (process.env.ARMS || 'X,Y').split(',')) {
  const file = `${cwd}/append-${arm}.md`; writeFileSync(file, readFileSync(base, 'utf8') + `\n\nnonce ${arm} ${randomBytes(6).toString('hex')}\n`);
  for (let s = 1; s <= Number(n); s++) {
    const task = `${words(700)}\n\nReply with exactly the word ready and nothing else.`;
    const turns = arm === 'X' ? [task] : arm === 'Z' ? [process.env.LOCALCMD || '/context', task] : ['Session opener. Reply with exactly the word ok and nothing else.', task];
    const r = await session(file, turns);
    console.log(arm, 's' + s, 'tools', r.tools, r.reqs.map((q, k) => `req${k + 1}: read ${q.read} write ${q.write} (${pct(q)})`).join(' | '));
  }
}
