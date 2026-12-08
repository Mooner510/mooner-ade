// The comparison measurement of docs/plan/ORCH_CONTEXT_PACK_20261208.md 10.1, small: inputs 1-3 and 5, the old way (A: contextMode off, one runner, every input sent to it) against the
// recommended rules: D (contextMode pack: the amendment through the mailbox, the independent work and the late follow-up as new sessions from the topic's layers, two sessions never in one
// folder at once) and E (the same, but the independent work is amended into the same runner).
// It uses ADE's own orchestration code (the runners module, the mailbox, the topics, the real chat session with its instructions file) with REAL `claude` chats (Haiku 5.5, effort low,
// in the tests' own config folder ~/.ade-test/agents/claude, 5-minute prompt cache), and plays the orchestrator itself: the inputs and the choices of D follow the rules' advice,
// the closeouts D's runners would write with task_done are written by this script (the runners here have no ADE tools). So it measures the cost and the cache, not whether a model
// orchestrates well.
//   node scripts/verify/orch-context-compare.mjs <new output folder>
//   DRY=1 prints the plan; RUNS=2 (per method); ONLY=A, D or E; WAIT_MIN=6 (the idle gap before input 5); MAXUSD=3 stops when the spend passes it
import fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(import.meta.url);
// The agent bus the runners' instructions name is a stub that answers the handshake and offers no tool: the runner instructions are then the production ones, nothing else changes.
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
  const { openChatSession } = await import('../../apps/local-server/src/chat.js');
  const { chatLaunchFiles } = await import('../../apps/local-server/src/chat-launch-files.js');
  const { setAgentMcpServers } = await import('../../apps/local-server/src/terminal-sessions.js');

  const OUT = path.resolve(process.argv[2] ?? ''), RUNS = Number(process.env.RUNS ?? 2), WAIT_MIN = Number(process.env.WAIT_MIN ?? 6), MAXUSD = Number(process.env.MAXUSD ?? 3), DRY = process.env.DRY === '1';
  const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : ['A', 'D'];
  const CONFIG = path.join(os.homedir(), '.ade-test', 'agents', 'claude'), MODEL = process.env.MODEL ?? 'claude-haiku-5-5', EFFORT = process.env.EFFORT ?? 'low';
  if (!process.argv[2]) { console.error('give a new output folder'); process.exit(2); }
  if (!process.env.ADE_COMPARE_CHILD && await fs.stat(OUT).then(() => true, () => false)) { console.error(`${OUT} exists: give a new folder (nothing is deleted)`); process.exit(2); }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (check, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return true; await sleep(500); } console.error(`timeout: ${what}`); return false; };

  // The inputs, the same words for every method (10.1: 1, 2, 3, 5).
  const INPUT = {
    1: 'In calc.js add and export a function multiply(a, b). Add a test for it in test.mjs and run `node test.mjs`.',
    2: 'One more requirement for multiply: it must throw a TypeError when either argument is not a number. Add a test for that too in test.mjs.',
    3: 'Separate job: in strings.js add and export shout(s), which returns s in upper case with "!" appended. Add a test for it in test.mjs. Do not touch calc.js.',
    5: 'Small follow-up: rename shout to exclaim in strings.js and in test.mjs, then run `node test.mjs`.'
  };
  const FILES = {
    'package.json': '{ "name": "tiny", "type": "module", "private": true }\n',
    'calc.js': 'export const add = (a, b) => a + b;\n',
    'strings.js': 'export const trim2 = s => s.trim();\n',
    'test.mjs': "import assert from 'node:assert/strict';\nimport { add } from './calc.js';\nimport { trim2 } from './strings.js';\nassert.equal(add(1, 2), 3);\nassert.equal(trim2(' a '), 'a');\nconsole.log('ok');\n"
  };
  const PLAN = { E: 'contextMode pack, one runner: input 2 and 3 amendments (mailbox), input 5 a new runner from the layers when the rule says fresh', A: 'contextMode off: one runner; input 2 and 3 are sent to it while it works, input 5 after the idle gap', D: 'contextMode pack: input 2 an amendment (mailbox), input 3 a new runner on the same topic that waits for the folder, input 5 a new runner from the layers when the rule says fresh' };
  if (DRY) { console.log(JSON.stringify({ PLAN, INPUT, RUNS, WAIT_MIN, MODEL, EFFORT, ONLY }, null, 2)); return; }
  await fs.mkdir(OUT, { recursive: true });
  setAgentMcpServers([{ name: 'agent_bus', command: process.execPath, args: [HERE, '--stub-mcp'], chatOnly: true, autoApprove: true }]);
  let spent = 0;

  // One run of one method. Resolves to what was measured.
  async function run(method, index) {
    const after = [], t = { after: fn => after.push(fn) };
    const data = path.join(OUT, `${method}${index}`);
    await fs.mkdir(data, { recursive: true });
    const chats = [], events = [], opener = async (project, id, { cwd }, { onEvent }) => {
      await fs.mkdir(project.directory, { recursive: true });
      const chat = await openChatSession({ directory: project.directory, id, projectId: project.id, cwd, agent: 'claude', env: { CLAUDE_CONFIG_DIR: CONFIG, FORCE_PROMPT_CACHING_5M: '1' }, prepare: chatLaunchFiles(data),
        tagInMessage: () => method !== 'A', defaults: { model: MODEL, effort: EFFORT },
        onEvent: event => { if (event.kind === 'result') events.push({ chat: id, at: Date.now(), cost: chat.state().costUsd, status: event.status }); onEvent(event); } });
      await chat.set({ permissionMode: 'bypassPermissions' });
      chats.push(chat);
      return chat;
    };
    const r = await orchRig(t, { contextMode: method === 'A' ? 'off' : 'pack', openReal: opener });
    // A plain folder, no Git: the runners' finish line (commit, push) then has nothing to branch, and two sessions one after the other leave their edits in the same files.
    const repo = r.allowed;
    for (const [name, text] of Object.entries(FILES)) await fs.writeFile(path.join(repo, name), text);
    r.settings.runnerModel = { ...r.settings.runnerModel, claude: { model: MODEL, effort: EFFORT } };
    const started = Date.now(), clock = () => Math.round((Date.now() - started) / 1000), log = [], note = (what, extra = {}) => { log.push({ s: clock(), what, ...extra }); if (process.env.VERBOSE) console.error(`${method}${index} ${clock()}s ${what} ${JSON.stringify(extra)}`); };
    // The rig's clock is a number the tests move; here it follows the real one, because the chats' prompt-cache clocks are real.
    const sync = () => r.tick(Math.max(0, Date.now() - r.now())), call = (name, args) => { sync(); return r.call(name, args); };
    const statusOf = id => r.chatAt('p-allowed', id)?.state().status;
    // Idle with nothing unread in its mailbox for 5 seconds in a row: a held amendment becomes the next turn a moment after the turn ends.
    const rest = async id => { let since = 0; return until(async () => { sync(); const unread = (await r.store.ledger(r.entry.id)).mail?.some(item => item.runner === id && item.state === 'unread'); if (statusOf(id) === 'idle' && !unread) { since ||= Date.now(); return Date.now() - since >= 5_000; } since = 0; return false; }, 360_000, `${method}${index} ${id} idle`); };
    const result = { method, run: index, runners: {}, inputs: {} };
    try {
      const topic = method !== 'A' ? { topic: 'calc and strings' } : {};
      const one = await call('runner_start', { project: repo, task: INPUT[1], new_task: { title: 'multiply', steps: ['implement', 'test'] }, ...topic }); note('input 1: runner_start', { runner: one.runner });
      await until(() => statusOf(one.runner) === 'working', 60_000, 'runner 1 working'); await sleep(8_000);
      // Input 2, while it works.
      if (method === 'A') note('input 2: runner_send', { how: await call('runner_send', { runner: one.runner, message: INPUT[2] }) });
      else note('input 2: runner_amend', { how: await call('runner_amend', { runner: one.runner, message: INPUT[2], impact: 'changes' }) });
      await sleep(10_000);
      // Input 3: independent work on the same subject. In pack mode a second session does not start in a folder where one works: the start waits and ADE runs it when the first is done.
      let second = null;
      const findShout = async () => (await r.store.ledger(r.entry.id)).runners.find(item => item.title === 'shout');
      if (method === 'A') note('input 3: runner_send', { how: await call('runner_send', { runner: one.runner, message: INPUT[3] }) });
      else if (method === 'E') note('input 3: runner_amend (the same runner, through the mailbox)', { how: await call('runner_amend', { runner: one.runner, message: INPUT[3], impact: 'adds' }) });
      else {
        const made = await call('runner_start', { project: repo, task: INPUT[3], new_task: { title: 'shout', steps: ['implement', 'test'] }, topic: 'calc and strings' });
        note(made.queued ? 'input 3: runner_start waits for the folder' : 'input 3: runner_start', { runner: made.runner, job: made.job });
        second = made.queued ? null : { runner: made.runner };
      }
      await rest(one.runner);
      // What D's runners would report with task_done (they have no ADE tools here): the closeout of each, so the next session starts from them.
      const report = async (id, summary, closeout) => { const as = await r.runnerCall(r, id); await as('task_done', { status: 'done', summary, closeout }).catch(error => note('task_done failed', { error: error.message })); };
      if (method === 'E') await report(one.runner, 'multiply and shout added with their tests', { decided: ['multiply(a, b) lives in calc.js and throws TypeError for non-numbers', 'shout(s) lives in strings.js: upper case plus !'], files: ['calc.js', 'strings.js', 'test.mjs'] });
      if (method === 'D') {
        await report(one.runner, 'multiply added with its tests', { decided: ['multiply(a, b) lives in calc.js and throws TypeError for non-numbers'], files: ['calc.js', 'test.mjs'] });
        if (!second) {
          // The folder is free now; the queue starts the waiting job at its next look (the rig's timers are manual, so look here).
          await until(async () => { sync(); await r.queue.slotFreed(r.entry.id).catch(() => {}); return Boolean(await findShout()); }, 120_000, 'the waiting start runs');
          second = { runner: (await findShout())?.id }; note('input 3: the waiting runner started', { runner: second.runner });
        }
        if (second.runner) { await sleep(3_000); await rest(second.runner); await report(second.runner, 'shout added with its test', { decided: ['shout(s) lives in strings.js: upper case plus !'], files: ['strings.js', 'test.mjs'] }); }
      }
      note('inputs 1-3 done');
      result.beforeGap = { cost: round(chats.reduce((sum, chat) => sum + (chat.state().costUsd ?? 0), 0)) };
      // The idle gap: the 5-minute prompt cache of everything above goes cold.
      note(`waiting ${WAIT_MIN} minutes`);
      await sleep(WAIT_MIN * 60_000);
      const gapStart = Date.now(), costBefore = chats.reduce((sum, chat) => sum + (chat.state().costUsd ?? 0), 0);
      // Input 5.
      let late = one.runner;
      if (method === 'A') note('input 5: runner_send', { how: await call('runner_send', { runner: one.runner, message: INPUT[5], new_task: { title: 'exclaim', steps: ['rename'] } }) });
      else {
        const line = (await call('overview')).runners.find(item => item.id === one.runner);
        result.advice = { advice: line?.advice, why: line?.adviceWhy };
        if (line?.advice === 'fresh') { late = (await call('runner_start', { project: repo, task: INPUT[5], new_task: { title: 'exclaim', steps: ['rename'] }, topic: 'calc and strings' })).runner; note('input 5: runner_start (the rule said fresh)', { runner: late }); }
        else note('input 5: runner_send (the rule said continue)', { how: await call('runner_send', { runner: one.runner, message: INPUT[5], new_task: { title: 'exclaim', steps: ['rename'] } }) });
      }
      await sleep(3_000); await rest(late);
      result.followUp = { seconds: Math.round((Date.now() - gapStart) / 1000), cost: round(chats.reduce((sum, chat) => sum + (chat.state().costUsd ?? 0), 0) - costBefore) };
      note('input 5 done');
    } catch (error) { note('failed', { error: error.message }); result.error = error.message; }
    // What was measured.
    const ledger = await r.store.ledger(r.entry.id), journal = await r.store.readJournal(r.entry.id, 2000);
    for (const runner of ledger.runners) {
      const chat = chats.find(item => item.state().chatTitle !== undefined && item === r.chatAt('p-allowed', runner.id)), stats = chat?.stats?.();
      const evs = chat?.storedEvents?.() ?? [], texts = evs.filter(e => e.kind === 'message' && e.role !== 'user').flatMap(e => (e.blocks ?? []).filter(b => b.type === 'text').map(b => b.text)), tools = evs.filter(e => e.kind === 'message').flatMap(e => (e.blocks ?? []).filter(b => b.type === 'tool_use').map(b => `${b.name}:${String(b.input?.file_path ?? b.input?.command ?? '').slice(-60)}`));
      result.runners[runner.id.slice(0, 8)] = { answer: texts.at(-1)?.slice(0, 400), tools: tools.slice(0, 40), title: runner.title, turns: runner.turns, cost: round(runner.costUsd), first: runner.first ?? null, topic: runner.topicId ?? null,
        tokens: stats ? { input: stats.tokens.input, output: stats.tokens.output, cacheRead: stats.tokens.read, write5m: stats.tokens.write5m, write1h: stats.tokens.write1h, hit: round(stats.cacheHitRate) } : null };
    }
    result.cost = round(chats.reduce((sum, chat) => sum + (chat.state().costUsd ?? 0), 0));
    result.steers = journal.filter(line => line.kind === 'steer').length;
    result.amends = journal.filter(line => line.kind === 'amend').length;
    result.choices = journal.filter(line => line.kind === 'choice').map(line => ({ chose: line.chose, advice: line.advice }));
    result.firstRequests = journal.filter(line => line.kind === 'first_request').map(line => ({ runner: line.runner.slice(0, 8), hit: line.hit, read: line.read, write: line.write, input: line.input, pack: line.pack }));
    result.sessionStarts = journal.filter(line => line.kind === 'session_start').map(line => ({ where: line.where, pack: line.pack, tagIn: line.tagIn }));
    result.seconds = clock();
    // The checks decided before the run: the files in the repo at the end (they accumulate over the inputs).
    const check = async (name, code) => { const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: repo, encoding: 'utf8', timeout: 20_000 }); return res.status === 0; };
    result.checks = {
      input1: await check('multiply', "import { multiply } from './calc.js'; if (multiply(2, 3) !== 6) process.exit(1)"),
      input2: await check('typeerror', "import { multiply } from './calc.js'; try { multiply('a', 2); process.exit(1); } catch (e) { if (!(e instanceof TypeError)) process.exit(1); }"),
      input3: await check('shout', "import * as s from './strings.js'; const f = s.shout ?? s.exclaim; if (f('hi') !== 'HI!') process.exit(1)"),
      input5: await check('exclaim', "import * as s from './strings.js'; if (typeof s.exclaim !== 'function' || 'shout' in s || s.exclaim('hi') !== 'HI!') process.exit(1)"),
      testsPass: spawnSync(process.execPath, ['test.mjs'], { cwd: repo, encoding: 'utf8', timeout: 20_000 }).status === 0
    };
    result.log = log;
    for (const name of ['calc.js', 'strings.js', 'test.mjs']) await fs.copyFile(path.join(repo, name), path.join(data, `final-${name}`)).catch(() => {});
    for (const chat of chats) await chat.close().catch(() => {});
    for (const fn of after.reverse()) await Promise.resolve(fn()).catch(() => {});
    spent += result.cost ?? 0;
    await fs.writeFile(path.join(OUT, `${method}${index}.json`), JSON.stringify(result, null, 2));
    console.log(`${method}${index}: $${result.cost}, steers ${result.steers}, checks ${Object.values(result.checks).filter(Boolean).length}/5, ${result.seconds}s`);
    return result;
  }
  const round = value => value === null || value === undefined ? null : Math.round(value * 10_000) / 10_000;

  // Child mode: one run in this process (the tools of ADE's modules are registered once per process, so two runs cannot share one).
  if (process.env.ADE_COMPARE_ONE) { const [method, index] = process.env.ADE_COMPARE_ONE.split(':'); await run(method, Number(index)); process.exit(0); }
  // The runs of the two methods go side by side, each in a process of its own (a repository and a data folder of its own).
  const { spawn } = await import('node:child_process');
  await Promise.all(ONLY.flatMap(method => Array.from({ length: RUNS }, (_, i) => new Promise(resolve => {
    const child = spawn(process.execPath, [HERE, OUT], { env: { ...process.env, ADE_COMPARE_ONE: `${method}:${i + 1}`, ADE_COMPARE_CHILD: '1' }, stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('close', resolve);
  }))));
  const all = await Promise.all(ONLY.flatMap(method => Array.from({ length: RUNS }, (_, i) => fs.readFile(path.join(OUT, `${method}${i + 1}.json`), 'utf8').then(JSON.parse, () => null)))).then(list => list.filter(Boolean));
  spent = all.reduce((total, item) => total + (item.cost ?? 0), 0);
  const sum = (method, pick) => all.filter(item => item.method === method).map(pick).filter(Number.isFinite);
  const avg = list => list.length ? round(list.reduce((a, b) => a + b, 0) / list.length) : null;
  const summary = Object.fromEntries(ONLY.map(method => [method, { runs: all.filter(item => item.method === method).length, cost: avg(sum(method, item => item.cost)), followUpCost: avg(sum(method, item => item.followUp?.cost)), followUpSeconds: avg(sum(method, item => item.followUp?.seconds)),
    steers: avg(sum(method, item => item.steers)), checks: avg(sum(method, item => Object.values(item.checks).filter(Boolean).length)), startHit: avg(all.filter(item => item.method === method).flatMap(item => item.firstRequests.filter(first => first.pack || method === 'A').map(first => first.hit))) }]));
  await fs.writeFile(path.join(OUT, 'summary.json'), JSON.stringify({ at: new Date().toISOString(), model: MODEL, effort: EFFORT, waitMin: WAIT_MIN, spent: round(spent), summary }, null, 2));
  console.log(JSON.stringify({ spent: round(spent), summary }, null, 2));
  if (spent > MAXUSD) console.error(`spent more than MAXUSD (${MAXUSD})`);
  process.exit(0);
}
