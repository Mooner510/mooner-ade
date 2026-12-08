// The start gate measured (docs/plan/ORCH_CONTEXT_PACK_20261208.md 10.6): N sessions of one topic start together, with the gate off (G0) and on (G1), on REAL `claude` chats
// (Haiku 5.5, effort low, the tests' own config folder ~/.ade-test/agents/claude). Every run has its own project notes with a random block in them, so the shared prefix is cold
// for that run (the part before the block is Claude Code's own and may be cached from before: the part this measures is the one after it). It measures, per session, the tokens its
// first request wrote to the cache and read from it, and the time from its runner_start to its first output.
//   node scripts/verify/orch-gate-compare.mjs <new output folder>      N=3 sessions per run (env N), RUNS=2 per method (env RUNS), MAXUSD=1
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const HERE = fileURLToPath(import.meta.url);
if (process.argv[2] === '--stub-mcp') {
  const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  readline.createInterface({ input: process.stdin }).on('line', line => {
    let message; try { message = JSON.parse(line); } catch { return; }
    if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: message.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'agent_bus', version: '0' } } });
    else if (message.method === 'tools/list') send({ id: message.id, result: { tools: [] } });
    else if (message.id !== undefined) send({ id: message.id, result: {} });
  });
} else await main();

async function main() {
  const { orchRig } = await import('../../tests/orchestration-helpers.mjs');
  const { createStartGate } = await import('../../apps/local-server/src/orchestration/start-gate.js');
  const { openChatSession } = await import('../../apps/local-server/src/chat.js');
  const { chatLaunchFiles } = await import('../../apps/local-server/src/chat-launch-files.js');
  const { setAgentMcpServers } = await import('../../apps/local-server/src/terminal-sessions.js');
  const OUT = path.resolve(process.argv[2] ?? ''), N = Number(process.env.N ?? 3), RUNS = Number(process.env.RUNS ?? 2), MAXUSD = Number(process.env.MAXUSD ?? 1);
  const CONFIG = path.join(os.homedir(), '.ade-test', 'agents', 'claude'), MODEL = process.env.MODEL ?? 'claude-haiku-5-5', EFFORT = process.env.EFFORT ?? 'low';
  if (!process.argv[2]) { console.error('give a new output folder'); process.exit(2); }
  if (!process.env.ADE_GATE_CHILD && await fs.stat(OUT).then(() => true, () => false)) { console.error(`${OUT} exists: give a new folder (nothing is deleted)`); process.exit(2); }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), round = (value, digits = 2) => value === null || value === undefined ? null : Math.round(value * 10 ** digits) / 10 ** digits;
  await fs.mkdir(OUT, { recursive: true });
  setAgentMcpServers([{ name: 'agent_bus', command: process.execPath, args: [HERE, '--stub-mcp'], chatOnly: true, autoApprove: true }]);

  async function run(method, index) {
    const after = [], t = { after: fn => after.push(fn) }, data = path.join(OUT, `${method}${index}`);
    await fs.mkdir(data, { recursive: true });
    const chats = new Map(), firstOut = new Map(), opener = async (project, id, { cwd }, { onEvent }) => {
      await fs.mkdir(project.directory, { recursive: true });
      const chat = await openChatSession({ directory: project.directory, id, projectId: project.id, cwd, agent: 'claude', env: { CLAUDE_CONFIG_DIR: CONFIG, FORCE_PROMPT_CACHING_5M: '1' }, prepare: chatLaunchFiles(data), tagInMessage: () => true, defaults: { model: MODEL, effort: EFFORT },
        onEvent: event => { if (!firstOut.has(id) && (event.kind === 'delta' ? event.phase !== 'compacting' : event.kind === 'message' && event.role !== 'user')) firstOut.set(id, Date.now()); onEvent(event); } });
      await chat.set({ permissionMode: 'bypassPermissions' });
      chats.set(id, chat);
      return chat;
    };
    // G0: a gate that lets everything through (the behaviour before). G1: the real one.
    const off = { enter: async () => null, output() { return false; }, abandon() {}, view: () => ({}) };
    const r = await orchRig(t, { contextMode: 'pack', openReal: opener, gate: method === 'G0' ? off : createStartGate({ now: Date.now }) });
    const sync = () => r.tick(Math.max(0, Date.now() - r.now()));
    r.settings.runnerModel = { ...r.settings.runnerModel, claude: { model: MODEL, effort: EFFORT } };
    // The notes with a block of random words that this run alone has: about 5k tokens of prefix that nothing has cached.
    const words = Array.from({ length: 700 }, () => randomBytes(4).toString('hex')).join(' ');
    await r.notes.set(r.allowed, `# Project notes\n- run ${method}${index} ${randomBytes(6).toString('hex')}\n${words}\n`);
    await fs.writeFile(path.join(r.allowed, 'package.json'), '{ "name": "tiny", "private": true }\n');
    const result = { method, run: index, n: N, sessions: [] };
    // The N that are measured: started together, with the same task text and the same topic.
    const began = Date.now();
    const calls = Array.from({ length: N }, (_, i) => { const at = Date.now(); sync(); return r.call('runner_start', { project: r.allowed, task: 'Reply with exactly the word ready and nothing else.', new_task: { title: `s${i + 1}`, steps: [] }, topic: 'gate measure' }).then(made => ({ at, startedMs: Date.now() - at, runner: made.runner })).catch(error => ({ at, error: error.message })); });
    const made = await Promise.all(calls);
    for (const item of made) if (item.runner) { const deadline = Date.now() + 90_000; while (Date.now() < deadline && !(r.chatAt('p-allowed', item.runner)?.state().status === 'idle' && firstOut.has(item.runner))) await sleep(500); }
    const journal = await r.store.readJournal(r.entry.id, 2000);
    for (const item of made) {
      if (!item.runner) { result.sessions.push({ error: item.error }); continue; }
      const first = journal.find(line => line.kind === 'first_request' && line.runner === item.runner), gate = journal.find(line => line.kind === 'start_gate' && line.runner === item.runner);
      result.sessions.push({ runner: item.runner.slice(0, 8), startCallMs: item.startedMs, firstOutputMs: firstOut.has(item.runner) ? firstOut.get(item.runner) - item.at : null, write: first?.write ?? null, read: first?.read ?? null, input: first?.input ?? null, hit: first?.hit ?? null, gate: gate ? { role: gate.role, waitedMs: gate.waitedMs } : null });
    }
    result.totalMs = Date.now() - began;
    result.cost = round([...chats.values()].reduce((sum, chat) => sum + (chat.state().costUsd ?? 0), 0), 4);
    for (const chat of chats.values()) await chat.close().catch(() => {});
    for (const fn of after.reverse()) await Promise.resolve(fn()).catch(() => {});
    await fs.writeFile(path.join(OUT, `${method}${index}.json`), JSON.stringify(result, null, 2));
    console.log(`${method}${index}: $${result.cost}, writes ${result.sessions.map(item => item.write).join('/')}, first output ms ${result.sessions.map(item => item.firstOutputMs).join('/')}`);
    return result;
  }

  if (process.env.ADE_GATE_ONE) { const [method, index] = process.env.ADE_GATE_ONE.split(':'); await run(method, Number(index)); process.exit(0); }
  const { spawn } = await import('node:child_process');
  await Promise.all(['G0', 'G1'].flatMap(method => Array.from({ length: RUNS }, (_, i) => new Promise(resolve => {
    const child = spawn(process.execPath, [HERE, OUT], { env: { ...process.env, ADE_GATE_ONE: `${method}:${i + 1}`, ADE_GATE_CHILD: '1' }, stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('close', resolve);
  }))));
  const all = await Promise.all(['G0', 'G1'].flatMap(method => Array.from({ length: RUNS }, (_, i) => fs.readFile(path.join(OUT, `${method}${i + 1}.json`), 'utf8').then(JSON.parse, () => null)))).then(list => list.filter(Boolean));
  const mean = list => list.length ? round(list.reduce((a, b) => a + b, 0) / list.length) : null;
  const summary = Object.fromEntries(['G0', 'G1'].map(method => {
    const sessions = all.filter(item => item.method === method).flatMap(item => item.sessions).filter(item => !item.error);
    const writes = all.filter(item => item.method === method).map(item => item.sessions.reduce((sum, s) => sum + (s.write ?? 0), 0));
    return [method, { runs: all.filter(item => item.method === method).length, sessions: sessions.length, writePerRun: mean(writes), writePerSession: mean(sessions.map(s => s.write).filter(Number.isFinite)), firstOutputMeanMs: mean(sessions.map(s => s.firstOutputMs).filter(Number.isFinite)), firstOutputMaxMs: sessions.length ? Math.max(...sessions.map(s => s.firstOutputMs ?? 0)) : null, hitMean: mean(sessions.map(s => s.hit).filter(Number.isFinite)), cost: mean(all.filter(item => item.method === method).map(item => item.cost)) }];
  }));
  await fs.writeFile(path.join(OUT, 'summary.json'), JSON.stringify({ at: new Date().toISOString(), model: MODEL, effort: EFFORT, n: N, summary }, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  if (all.reduce((sum, item) => sum + (item.cost ?? 0), 0) > MAXUSD) console.error(`spent more than MAXUSD (${MAXUSD})`);
  process.exit(0);
}
