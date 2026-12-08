// The rest of the comparison measurement of docs/plan/ORCH_CONTEXT_PACK_20261208.md 10.1 (orch-context-compare.mjs did inputs 1, 2, 3 and 5): input 4 (the same instruction twice), input 6 (two jobs that
// change the same file), a long flow of five inputs on one topic, and compaction. Same harness: ADE's own orchestration code with REAL `claude` chats (Haiku 5.5, effort low, the tests' own
// config folder ~/.ade-test/agents/claude, 5-minute prompt cache); the script plays the orchestrator (the inputs and the choices), so it measures cost, cache, steers and checks, not whether a model
// orchestrates well. Several bundles are run one after the other (the methods of one scenario side by side, as the first measurement did), because what a bundle costs depends on whether the shared
// prefix is warm in the cache: the spread over bundles is part of the result.
//   node scripts/verify/orch-context-compare2.mjs <new output folder>
//   SCENARIOS=dup,same,long  BUNDLES=3 (per scenario)  RUNS=2 (per method in a bundle)  WAIT_MIN=6  MAXUSD=5 (stops starting bundles past it)  DRY=1 prints the plan
//   dup:  A one runner, the duplicate is sent to it | D pack, the duplicate is an amendment (the runner carries both) | F pack, every input a new runner (the second does the same job again)
//   same: A one runner gets both jobs | D pack, a new runner per job, one after the other | P no pack, two runners at once in one folder (what happens without the rule)
//   long: A one runner for all five inputs | AC the same, compacted before the cache goes cold | F pack, a new runner for every input
import fs from 'node:fs/promises';
import { spawnSync, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(import.meta.url);
const METHODS = { dup: ['A', 'D', 'F'], same: ['A', 'D', 'P'], long: ['A', 'AC', 'F'] };
const OFF = new Set(['A', 'AC', 'P']);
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

  if (!process.argv[2]) { console.error('give a new output folder'); process.exit(2); }
  const OUT = path.resolve(process.argv[2]), RUNS = Number(process.env.RUNS ?? 2), BUNDLES = Number(process.env.BUNDLES ?? 3), WAIT_MIN = Number(process.env.WAIT_MIN ?? 6), MAXUSD = Number(process.env.MAXUSD ?? 5), DRY = process.env.DRY === '1';
  const SCENARIOS = process.env.SCENARIOS ? process.env.SCENARIOS.split(',') : ['dup', 'same', 'long'];
  const CONFIG = path.join(os.homedir(), '.ade-test', 'agents', 'claude'), MODEL = process.env.MODEL ?? 'claude-haiku-5-5', EFFORT = process.env.EFFORT ?? 'low';
  if (!process.env.ADE_COMPARE_CHILD && await fs.stat(OUT).then(() => true, () => false)) { console.error(`${OUT} exists: give a new folder (nothing is deleted)`); process.exit(2); }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (check, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return true; await sleep(500); } console.error(`timeout: ${what}`); return false; };
  const round = value => value === null || value === undefined ? null : Math.round(value * 10_000) / 10_000;

  const TEXT = {
    base: 'In calc.js add and export a function multiply(a, b). Add a test for it in test.mjs and run `node test.mjs`.',
    shout: 'Separate job: in strings.js add and export shout(s), which returns s in upper case with "!" appended. Add a test for it in test.mjs. Do not touch calc.js.',
    whisper: 'Separate job: in strings.js add and export whisper(s), which returns s in lower case with "..." appended. Add a test for it in test.mjs. Do not touch calc.js.',
    long: n => `In lib.js add and export f${n}(x), which returns x + ${n}. Add a test for it in test.mjs and run \`node test.mjs\`.`
  };
  const FILES = {
    'package.json': '{ "name": "tiny", "type": "module", "private": true }\n',
    'calc.js': 'export const add = (a, b) => a + b;\n',
    'lib.js': 'export const zero = () => 0;\n',
    'strings.js': 'export const trim2 = s => s.trim();\n',
    'test.mjs': "import assert from 'node:assert/strict';\nimport { add } from './calc.js';\nimport { trim2 } from './strings.js';\nassert.equal(add(1, 2), 3);\nassert.equal(trim2(' a '), 'a');\nconsole.log('ok');\n"
  };
  if (DRY) { console.log(JSON.stringify({ METHODS, TEXT: { ...TEXT, long: TEXT.long(1) }, RUNS, BUNDLES, WAIT_MIN, MODEL, EFFORT, SCENARIOS }, null, 2)); return; }
  setAgentMcpServers([{ name: 'agent_bus', command: process.execPath, args: [HERE, '--stub-mcp'], chatOnly: true, autoApprove: true }]);

  async function run(scenario, method, index, dir) {
    const after = [], t = { after: fn => after.push(fn) };
    const data = path.join(dir, `${scenario}-${method}${index}`);
    await fs.mkdir(data, { recursive: true });
    const chats = [], opener = async (project, id, { cwd }, { onEvent }) => {
      await fs.mkdir(project.directory, { recursive: true });
      const chat = await openChatSession({ directory: project.directory, id, projectId: project.id, cwd, agent: 'claude', env: { CLAUDE_CONFIG_DIR: CONFIG, FORCE_PROMPT_CACHING_5M: '1' }, prepare: chatLaunchFiles(data),
        tagInMessage: () => !OFF.has(method), defaults: { model: MODEL, effort: EFFORT }, onEvent });
      await chat.set({ permissionMode: 'bypassPermissions' });
      chats.push(chat);
      return chat;
    };
    const r = await orchRig(t, { contextMode: OFF.has(method) ? 'off' : 'pack', openReal: opener });
    const repo = r.allowed;
    for (const [name, text] of Object.entries(FILES)) await fs.writeFile(path.join(repo, name), text);
    r.settings.runnerModel = { ...r.settings.runnerModel, claude: { model: MODEL, effort: EFFORT } };
    const started = Date.now(), clock = () => Math.round((Date.now() - started) / 1000), log = [], note = (what, extra = {}) => { log.push({ s: clock(), what, ...extra }); if (process.env.VERBOSE) console.error(`${scenario}-${method}${index} ${clock()}s ${what} ${JSON.stringify(extra)}`); };
    const sync = () => r.tick(Math.max(0, Date.now() - r.now())), call = (name, args) => { sync(); return r.call(name, args); };
    const statusOf = id => r.chatAt('p-allowed', id)?.state().status;
    const rest = async id => { let since = 0; return until(async () => { sync(); const unread = (await r.store.ledger(r.entry.id)).mail?.some(item => item.runner === id && item.state === 'unread'); if (statusOf(id) === 'idle' && !unread) { since ||= Date.now(); return Date.now() - since >= 5_000; } since = 0; return false; }, 360_000, `${scenario}-${method}${index} ${id} idle`); };
    const report = async (id, summary, closeout) => { const as = await r.runnerCall(r, id); await as('task_done', { status: 'done', summary, closeout }).catch(error => note('task_done failed', { error: error.message })); };
    const spend = () => chats.reduce((sum, chat) => sum + (chat.state().costUsd ?? 0), 0);
    const byTitle = async title => (await r.store.ledger(r.entry.id)).runners.find(item => item.title === title);
    const topic = OFF.has(method) ? {} : { topic: 'calc and strings' };
    // Pack mode: a start in a folder where one works waits; run each waiting one when the folder is free, report its closeout.
    const drain = async titles => { for (const title of titles) { await until(async () => { sync(); await r.queue.slotFreed(r.entry.id).catch(() => {}); return Boolean(await byTitle(title)); }, 120_000, `the waiting start "${title}" runs`); const runner = await byTitle(title); note(`started "${title}"`, { runner: runner?.id }); if (runner) { await sleep(3_000); await rest(runner.id); await report(runner.id, `${title} done`, { decided: [`${title} lives in the file the task named`], files: [] }); } } };
    const result = { scenario, method, run: index, inputs: {} };
    try {
      if (scenario === 'dup') {
        const one = await call('runner_start', { project: repo, task: TEXT.base, new_task: { title: 'multiply', steps: ['implement', 'test'] }, ...topic });
        await until(() => statusOf(one.runner) === 'working', 60_000, 'runner 1 working'); await sleep(8_000);
        const give = async (title, text, again) => {
          if (method === 'A') note(`runner_send ${title}`, { how: await call('runner_send', { runner: one.runner, message: text }) });
          else if (method === 'D') note(`runner_amend ${title}`, { how: await call('runner_amend', { runner: one.runner, message: text, impact: 'adds' }) });
          else note(`runner_start ${title}`, { queued: (await call('runner_start', { project: repo, task: text, new_task: { title, steps: ['implement', 'test'] }, topic: 'calc and strings' })).queued });
        };
        await give('shout', TEXT.shout); await sleep(10_000);
        await give('shout again', TEXT.shout);
        await rest(one.runner);
        if (!OFF.has(method)) await report(one.runner, 'multiply added with its tests', { decided: ['multiply(a, b) lives in calc.js'], files: ['calc.js', 'test.mjs'] });
        if (method === 'F') await drain(['shout', 'shout again']);
        await rest(one.runner);
      } else if (scenario === 'same') {
        const one = await call('runner_start', { project: repo, task: TEXT.base, new_task: { title: 'multiply', steps: ['implement', 'test'] }, ...topic });
        await until(() => statusOf(one.runner) === 'working', 60_000, 'runner 1 working'); await sleep(8_000);
        if (method === 'A') { note('runner_send shout', { how: await call('runner_send', { runner: one.runner, message: TEXT.shout }) }); await sleep(5_000); note('runner_send whisper', { how: await call('runner_send', { runner: one.runner, message: TEXT.whisper }) }); }
        else {
          const a = await call('runner_start', { project: repo, task: TEXT.shout, new_task: { title: 'shout', steps: ['implement', 'test'] }, ...topic }); note('runner_start shout', { queued: a.queued });
          await sleep(5_000);
          const b = await call('runner_start', { project: repo, task: TEXT.whisper, new_task: { title: 'whisper', steps: ['implement', 'test'] }, ...topic }); note('runner_start whisper', { queued: b.queued });
          result.parallel = !a.queued && !b.queued;
        }
        await rest(one.runner);
        if (method === 'D') { await report(one.runner, 'multiply added with its tests', { decided: ['multiply(a, b) lives in calc.js'], files: ['calc.js', 'test.mjs'] }); await drain(['shout', 'whisper']); }
        if (method === 'P') for (const title of ['shout', 'whisper']) { await until(async () => Boolean(await byTitle(title)), 60_000, title); const runner = await byTitle(title); if (runner) await rest(runner.id); }
      } else {
        // long: five inputs on one topic; the gap (cache cold) comes before the fourth.
        let runner = (await call('runner_start', { project: repo, task: TEXT.long(1), new_task: { title: 'f1', steps: ['implement'] }, ...topic })).runner;
        for (let n = 2; n <= 5; n++) {
          await sleep(3_000); await rest(runner);
          if (!OFF.has(method)) await report(runner, `f${n - 1} added`, { decided: [`f${n - 1}(x) lives in lib.js`], files: ['lib.js', 'test.mjs'] });
          if (n === 4) {
            result.beforeGap = round(spend());
            if (method === 'AC') note('runner_compact', { how: await call('runner_compact', { runner }).catch(error => ({ error: error.message })) }), await sleep(3_000), await rest(runner), result.afterCompact = round(spend());
            note(`waiting ${WAIT_MIN} minutes`); await sleep(WAIT_MIN * 60_000); result.gapStartCost = round(spend());
          }
          if (OFF.has(method)) note(`runner_send f${n}`, { how: await call('runner_send', { runner, message: TEXT.long(n), new_task: { title: `f${n}`, steps: ['implement'] } }) });
          else runner = (await call('runner_start', { project: repo, task: TEXT.long(n), new_task: { title: `f${n}`, steps: ['implement'] }, topic: 'calc and strings' })).runner;
        }
        await sleep(3_000); await rest(runner);
        result.followUp = round(spend() - result.gapStartCost);
      }
    } catch (error) { note('failed', { error: error.message }); result.error = error.message; }
    const ledger = await r.store.ledger(r.entry.id), journal = await r.store.readJournal(r.entry.id, 2000);
    result.runners = ledger.runners.length;
    result.cost = round(spend());
    result.steers = journal.filter(line => line.kind === 'steer').length;
    result.firstHits = journal.filter(line => line.kind === 'first_request').map(line => ({ hit: line.hit, write: line.write, pack: line.pack }));
    result.seconds = clock();
    const sh = (code) => spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: repo, encoding: 'utf8', timeout: 20_000 }).status === 0;
    const text = name => fs.readFile(path.join(repo, name), 'utf8').catch(() => '');
    const strings = await text('strings.js'), count = word => (strings.match(new RegExp(`export\\s+(const|function)\\s+${word}\\b`, 'g')) ?? []).length;
    result.checks = { tests: spawnSync(process.execPath, ['test.mjs'], { cwd: repo, encoding: 'utf8', timeout: 20_000 }).status === 0 };
    if (scenario !== 'long') result.checks.multiply = sh("import { multiply } from './calc.js'; if (multiply(2, 3) !== 6) process.exit(1)");
    if (scenario === 'dup') { result.checks.shout = sh("import { shout } from './strings.js'; if (shout('hi') !== 'HI!') process.exit(1)"); result.checks.once = count('shout') === 1; }
    if (scenario === 'same') { result.checks.shout = sh("import { shout } from './strings.js'; if (shout('hi') !== 'HI!') process.exit(1)"); result.checks.whisper = sh("import { whisper } from './strings.js'; if (whisper('Hi') !== 'hi...') process.exit(1)"); }
    if (scenario === 'long') for (let n = 1; n <= 5; n++) result.checks[`f${n}`] = sh(`import * as m from './lib.js'; if (m.f${n}?.(1) !== ${1 + n}) process.exit(1)`);
    result.log = log;
    for (const chat of chats) await chat.close().catch(() => {});
    for (const fn of after.reverse()) await Promise.resolve(fn()).catch(() => {});
    await fs.writeFile(path.join(dir, `${scenario}-${method}${index}.json`), JSON.stringify(result, null, 2));
    console.log(`${scenario}-${method}${index}: $${result.cost}, runners ${result.runners}, steers ${result.steers}, checks ${Object.values(result.checks).filter(Boolean).length}/${Object.keys(result.checks).length}, ${result.seconds}s`);
    return result;
  }

  if (process.env.ADE_COMPARE_ONE) { const [scenario, method, index, dir] = process.env.ADE_COMPARE_ONE.split('|'); await run(scenario, method, Number(index), dir); process.exit(0); }
  await fs.mkdir(OUT, { recursive: true });
  const mean = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
  let spent = 0;
  const summary = {};
  for (const scenario of SCENARIOS) {
    summary[scenario] = [];
    for (let bundle = 1; bundle <= BUNDLES; bundle++) {
      if (spent > MAXUSD) { console.error(`stopped: spent $${round(spent)} passed MAXUSD ${MAXUSD}`); break; }
      const dir = path.join(OUT, `${scenario}-b${bundle}`);
      await fs.mkdir(dir, { recursive: true });
      await Promise.all(METHODS[scenario].flatMap(method => Array.from({ length: RUNS }, (_, i) => new Promise(resolve => {
        const child = spawn(process.execPath, [HERE, OUT], { env: { ...process.env, ADE_COMPARE_ONE: [scenario, method, i + 1, dir].join('|'), ADE_COMPARE_CHILD: '1' }, stdio: ['ignore', 'inherit', 'inherit'] });
        child.on('close', resolve);
      }))));
      const all = (await Promise.all(METHODS[scenario].flatMap(method => Array.from({ length: RUNS }, (_, i) => fs.readFile(path.join(dir, `${scenario}-${method}${i + 1}.json`), 'utf8').then(JSON.parse, () => null))))).filter(Boolean);
      const per = Object.fromEntries(METHODS[scenario].map(method => { const mine = all.filter(item => item.method === method); return [method, { runs: mine.length, cost: round(mean(mine.map(item => item.cost))), followUp: round(mean(mine.map(item => item.followUp).filter(Number.isFinite))), steers: round(mean(mine.map(item => item.steers))), runners: round(mean(mine.map(item => item.runners))), passed: mine.filter(item => Object.values(item.checks).every(Boolean)).length, firstHit: round(mean(mine.flatMap(item => item.firstHits.filter(first => first.pack).map(first => first.hit)))) }]; }));
      for (const method of METHODS[scenario]) per[method].ratioToA = per.A?.cost ? round(per[method].cost / per.A.cost) : null;
      summary[scenario].push(per);
      spent += all.reduce((sum, item) => sum + (item.cost ?? 0), 0);
      console.log(JSON.stringify({ scenario, bundle, spent: round(spent), per }));
    }
  }
  await fs.writeFile(path.join(OUT, 'summary.json'), JSON.stringify({ at: new Date().toISOString(), model: MODEL, effort: EFFORT, waitMin: WAIT_MIN, spent: round(spent), summary }, null, 2));
  console.log(JSON.stringify({ spent: round(spent) }));
  process.exit(0);
}
