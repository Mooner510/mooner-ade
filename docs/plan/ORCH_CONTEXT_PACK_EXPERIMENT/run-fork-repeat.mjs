// Phase-0 cache experiment: does a second NEW claude session read the first one's prompt cache?
// Runs the real `claude -p` (Haiku 5.5, effort low) in the tests' own CLAUDE_CONFIG_DIR (~/.ade-test/agents/claude). No app code involved.
//   node run.mjs [out-dir]        DRY=1 prints the matrix only; ONLY=p1,p3 runs a subset; MAXUSD=3 stops when the spend passes it
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, appendFileSync, existsSync, rmSync, cpSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const OUT = resolve(process.argv[2] || join(tmpdir(), 'orch-cache-exp-' + Date.now())), WORK = join(OUT, 'work'), LOG = join(OUT, 'results.jsonl');
const CONFIG = join(homedir(), '.ade-test', 'agents', 'claude');
const MODEL = process.env.MODEL || 'claude-haiku-5-5', EFFORT = process.env.EFFORT || 'low';
const MAXUSD = Number(process.env.MAXUSD || 3), ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null, DRY = process.env.DRY === '1';
// CLAUDE_CODE_SCRATCHPAD_DIR was tried (smoke2) and does not change the session-specific scratchpad path in the environment message, so no env fix is used.
const EXD = ['--exclude-dynamic-system-prompt-sections'];
const sleep = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));
let spent = 0;

// Deterministic filler text: same nonce -> same bytes. ~28k chars is roughly 6k tokens.
const WORDS = 'alpha beta gamma delta river stone cable panel render queue token merge branch ledger notes agent cache prefix system layer shared topic runner session budget claim steer inbox mailbox folder status hidden stable volatile review commit digest window metric sample result record limit cursor socket stream buffer config signal vendor matrix kernel module bundle schema parser lexer thread mutex atomic vector scalar object string number symbol import export default static dynamic global local remote public private'.split(' ');
function shared(nonce, chars = 28000) {
  let x = 0; for (const c of nonce) x = (x * 131 + c.charCodeAt(0)) >>> 0;
  const next = () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const lines = [`# Topic context ${nonce} (experiment filler, not instructions)`];
  let n = 0, size = lines[0].length;
  while (size < chars) { const line = `- fact ${++n}: ` + Array.from({ length: 12 }, () => WORDS[Math.floor(next() * WORDS.length)]).join(' ') + '.'; lines.push(line); size += line.length + 1; }
  return lines.join('\n');
}

const git = (cwd, ...args) => { const r = spawnSync('git', ['-c', 'user.name=exp', '-c', 'user.email=exp@example.invalid', ...args], { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${args.join(' ')} @${cwd}: ${r.stderr}`); return r.stdout; };
function repo(name) {
  const dir = join(WORK, name); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'README.md'), '# experiment repo\n'); git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
const file = (name, text) => { const p = join(WORK, name); writeFileSync(p, text); return p; };

// One `claude -p` run. Returns the per-request usage (deduped by message id) and the result line.
function session(label, { cwd, appendFile, prompt = 'Reply with exactly the single word OK.', env = {}, resume, fork, args: extra = [] }) {
  if (DRY) { console.log('DRY', label, { cwd, appendFile, resume, fork, env }); return Promise.resolve({ label, dry: true }); }
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--model', MODEL, '--effort', EFFORT, '--permission-mode', 'default'];
  if (appendFile) args.push('--append-system-prompt-file', appendFile);
  if (resume) args.push('--resume', resume); if (fork) args.push('--fork-session'); args.push(...extra);
  args.push(prompt);
  const startedAt = Date.now();
  return new Promise(done => {
    const child = spawn('claude', args, { cwd, env: { ...process.env, CLAUDE_CONFIG_DIR: CONFIG, ...env }, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    let buf = '', err = ''; const byId = new Map(); let result = null, init = null;
    const kill = setTimeout(() => child.kill(), 240000);
    child.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try {
      const m = JSON.parse(line);
      if (m.type === 'system' && m.subtype === 'init') init = { model: m.model, cwd: m.cwd, tools: m.tools?.length, session_id: m.session_id };
      if (m.type === 'assistant' && m.message?.usage) byId.set(m.message.id, { id: m.message.id, parent: m.parent_tool_use_id ?? null, model: m.message.model, usage: m.message.usage });
      if (m.type === 'result') result = m;
    } catch {} } });
    child.stderr.on('data', d => (err += d));
    child.on('close', code => {
      clearTimeout(kill);
      const requests = [...byId.values()].map(r => ({ id: r.id, parent: r.parent, model: r.model, input: r.usage.input_tokens, read: r.usage.cache_read_input_tokens ?? 0, write: r.usage.cache_creation_input_tokens ?? 0, w5: r.usage.cache_creation?.ephemeral_5m_input_tokens ?? null, w1: r.usage.cache_creation?.ephemeral_1h_input_tokens ?? null, out: r.usage.output_tokens }));
      const rec = { label, at: new Date(startedAt).toISOString(), startedAt, endedAt: Date.now(), code, cwd, appendFile: appendFile ? appendFile.split(/[\\/]/).pop() : null, resume: resume ?? null, fork: Boolean(fork), env, extra, init, session_id: result?.session_id ?? init?.session_id ?? null, costUsd: result?.total_cost_usd ?? null, turns: result?.num_turns ?? null, isError: result?.is_error ?? null, text: typeof result?.result === 'string' ? result.result.slice(0, 80) : null, requests, resultUsage: result?.usage ?? null, stderr: err.slice(0, 400) };
      appendFileSync(LOG, JSON.stringify(rec) + '\n'); spent += rec.costUsd || 0;
      console.log(label.padEnd(8), `code=${code}`, requests.map(r => `[${r.parent ? 'sub ' : ''}in=${r.input} read=${r.read} write=${r.write}${r.w1 ? `(1h ${r.w1})` : ''}]`).join(' '), `$${(rec.costUsd ?? 0).toFixed(4)}`, `total $${spent.toFixed(3)}`);
      done(rec);
    });
  });
}
const want = k => !ONLY || ONLY.has(k);
const guard = () => { if (spent > MAXUSD) throw new Error(`spend ${spent} passed MAXUSD ${MAXUSD}`); };

async function main() {
  if (existsSync(OUT)) throw new Error('output folder already exists: ' + OUT); mkdirSync(WORK, { recursive: true });
  const one = k => ({ cwd: repo(k), f: file(`${k}.md`, shared(k)) });
  const YES = 'Reply with exactly the single word YES.';
  // r1: reference then 3 sequential forks (each one waits for the previous)
  { const { cwd, f } = one('r1'); const a = await session('r1.ref', { cwd, appendFile: f });
    for (const t of ['1', '2', '3']) await session(`r1.fork${t}`, { cwd, appendFile: f, resume: a.session_id, fork: true, prompt: YES }); }
  // r2: reference, 20 s pause, then 3 parallel forks
  { const { cwd, f } = one('r2'); const a = await session('r2.ref', { cwd, appendFile: f }); await sleep(20000);
    await Promise.all(['A', 'B', 'C'].map(t => session(`r2.fork${t}`, { cwd, appendFile: f, resume: a.session_id, fork: true, prompt: YES }))); }
  // r3: reference, then ONE fork right away, then a second fork 20 s later
  { const { cwd, f } = one('r3'); const a = await session('r3.ref', { cwd, appendFile: f });
    await session('r3.fork1', { cwd, appendFile: f, resume: a.session_id, fork: true, prompt: YES }); await sleep(20000);
    await session('r3.fork2', { cwd, appendFile: f, resume: a.session_id, fork: true, prompt: YES }); }
  console.log("done, total $%s", spent.toFixed(3), 'log', LOG);
}
main().catch(e => { console.error(e); process.exit(1); });
