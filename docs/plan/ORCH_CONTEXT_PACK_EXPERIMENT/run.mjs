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
  if (!DRY) { if (existsSync(OUT)) throw new Error('output folder already exists: ' + OUT); mkdirSync(WORK, { recursive: true }); }
  else mkdirSync(WORK, { recursive: true });
  const pair = async (k, make) => { if (want(k)) { guard(); await make(); } };
  const timers = [];   // time-gap cases: A now, B later

  const F = {};
  const one = (k, o = {}) => ({ cwd: repo(k), f: file(`${k}.md`, shared(k)), ...o });

  // p7-p9: time gaps. A first, the B sessions wait for their gap while the other cases run. Fixed scratchpad so only the TTL differs.
  const gap = (k, gapMs, env) => { if (!want(k)) return; const cwd = repo(k), f = file(`${k}.md`, shared(k)); timers.push((async () => {
    const a = await session(`${k}.A`, { cwd, appendFile: f, env: { ...F, ...env } }); await sleep(a.endedAt + gapMs - Date.now()); const b = await session(`${k}.B`, { cwd, appendFile: f, env: { ...F, ...env } }); if (!DRY) console.log(`  ${k}: gap ${Math.round((b.startedAt - a.endedAt) / 1000)}s`); })()); };
  gap('p7', 120_000, { FORCE_PROMPT_CACHING_5M: '1' });   // 5-minute cache, B inside it
  gap('p8', 360_000, { FORCE_PROMPT_CACHING_5M: '1' });   // 5-minute cache, B outside it
  gap('p9', 360_000, {});                                // default TTL (subscription: 1 hour?), B after 6 min

  // ① same folder, same prefix: p1 as ADE runs today, p1x with --exclude-dynamic-system-prompt-sections
  await pair('p1', async () => { const { cwd, f } = one('p1'); await session('p1.A', { cwd, appendFile: f }); await session('p1.B', { cwd, appendFile: f }); });
  await pair('p1x', async () => { const { cwd, f } = one('p1x'); for (const t of ['A', 'B']) await session(`p1x.${t}`, { cwd, appendFile: f, env: F, args: EXD }); });
  // ① with the git state different at B's start (an untracked file appeared)
  await pair('p1b', async () => { const { cwd, f } = one('p1b'); await session('p1b.A', { cwd, appendFile: f, env: F }); writeFileSync(join(cwd, 'new.txt'), 'x'); await session('p1b.B', { cwd, appendFile: f, env: F }); });
  // ② different folder: a git worktree of the first (what ADE runners use) and an independent copy at another path. p2 default, p2x with --exclude-dynamic-system-prompt-sections
  for (const [k, env, args] of [['p2', {}, []], ['p2x', F, EXD]]) await pair(k, async () => { const { cwd, f } = one(k); await session(`${k}.A`, { cwd, appendFile: f, env, args });
    const wt = join(WORK, `${k}-worktree`); git(cwd, 'worktree', 'add', '-q', '-b', `wt-${k}`, wt); await session(`${k}.B-wt`, { cwd: wt, appendFile: f, env, args });
    const copy = join(WORK, `${k}-copy`); cpSync(cwd, copy, { recursive: true }); await session(`${k}.B-copy`, { cwd: copy, appendFile: f, env, args }); });
  // ③ a per-session tag at the START of the system addition (what ADE does today: the tag sits in the bus instructions before the role text)
  await pair('p3', async () => { const cwd = repo('p3'); const body = shared('p3'); for (const t of ['A', 'B']) await session(`p3.${t}`, { cwd, env: F, appendFile: file(`p3-${t}.md`, `ADE-TAG: tag-${t}-${t.repeat(8)}\n${body}`) }); });
  // ④a the varying tag moved AFTER the shared text, still in the system addition
  await pair('p4', async () => { const cwd = repo('p4'); const body = shared('p4'); for (const t of ['A', 'B']) await session(`p4.${t}`, { cwd, env: F, appendFile: file(`p4-${t}.md`, `${body}\nADE-TAG: tag-${t}-${t.repeat(8)}`) }); });
  // ④b the tag moved out of the system prompt into the first user message
  await pair('p5', async () => { const { cwd, f } = one('p5'); for (const t of ['A', 'B']) await session(`p5.${t}`, { cwd, env: F, appendFile: f, prompt: `ADE-TAG: tag-${t}-${t.repeat(8)}\nReply with exactly the single word OK.` }); });
  // ④c the shared context lives in the first user message instead of the system prompt, the task differs at the end
  await pair('p6', async () => { const cwd = repo('p6'), body = shared('p6'); for (const t of ['A', 'B']) await session(`p6.${t}`, { cwd, env: F, prompt: `${body}\n\n## Task\nTask ${t}: reply with exactly the single word OK.` }); });
  // ⑥ continue the SAME session in a new process (what runner_send after a pause does)
  await pair('p10', async () => { const { cwd, f } = one('p10'); const a = await session('p10.A', { cwd, appendFile: f, env: F }); await session('p10.cont', { cwd, appendFile: f, env: F, resume: a.session_id, prompt: 'Reply with exactly the single word YES.' }); });
  // ⑥ --fork-session from the first session (the reference session approach)
  await pair('p11', async () => { const { cwd, f } = one('p11'); const a = await session('p11.A', { cwd, appendFile: f, env: F }); await session('p11.fork', { cwd, appendFile: f, env: F, resume: a.session_id, fork: true, prompt: 'Reply with exactly the single word YES.' }); });
  // three new sessions started at the same moment, same prefix
  await pair('p12', async () => { const { cwd, f } = one('p12'); await Promise.all(['A', 'B', 'C'].map(t => session(`p12.${t}`, { cwd, appendFile: f, env: F }))); });
  // the session id sits in the environment message; what if a second new session reuses the same --session-id (no transcript is kept)?
  await pair('p14', async () => { const { cwd, f } = one('p14'); const id = 'bbbbbbbb-0000-4000-8000-000000000014'; for (const t of ['A', 'B']) await session(`p14.${t}`, { cwd, appendFile: f, args: ['--session-id', id, '--no-session-persistence'] }); });
  // ⑥ a subagent. 13a ordinary subagent, 13b fork-type subagent (CLAUDE_CODE_FORK_SUBAGENT=1)
  const sub = 'Use the Agent tool exactly once with a subagent whose whole job is to reply with the single word OK. Then reply with exactly the single word DONE yourself.';
  await pair('p13a', async () => { const { cwd, f } = one('p13a'); await session('p13a', { cwd, appendFile: f, env: F, prompt: sub }); });
  await pair('p13b', async () => { const { cwd, f } = one('p13b'); await session('p13b', { cwd, appendFile: f, env: { ...F, CLAUDE_CODE_FORK_SUBAGENT: '1' }, prompt: sub }); });

  await Promise.all(timers);
  console.log("done, total $%s", spent.toFixed(3), 'log', LOG);
}
main().catch(e => { console.error(e); process.exit(1); });
