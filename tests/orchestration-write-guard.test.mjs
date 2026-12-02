// A Claude runner's write guard (docs/ORCHESTRATOR.md, "프로젝트 접근"): the hook that makes a file tool ask before it writes outside the folders
// the runner works in, the settings that carry it to the CLI, and who gets one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatFolder, openChatSession } from '../apps/local-server/src/chat.js';
import { chatLaunchFiles } from '../apps/local-server/src/chat-launch-files.js';
import { GUARD_TOOLS, guardDecision, guardSettings } from '../apps/local-server/src/orchestration/write-guard.js';
import { orchRig } from './orchestration-helpers.mjs';

const SCRIPT = fileURLToPath(new URL('../apps/local-server/src/orchestration/write-guard.js', import.meta.url));
async function folders(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ade-guard-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'project'), other = path.join(root, 'other'), config = path.join(root, 'claude-config'), scratch = path.join(root, 'scratch');
  for (const folder of [project, other, config, scratch]) await fs.mkdir(folder, { recursive: true });
  // The test's own folders lie in the OS temp folder, which the guard leaves alone: here the scratch space is a folder of the fixture.
  return { root, project, other, config, scratch, where: { env: { CLAUDE_CONFIG_DIR: config }, scratch: [scratch] } };
}
const until = async check => { for (let tries = 0; tries < 400 && !await check(); tries++) await new Promise(resolve => setTimeout(resolve, 20)); };

test('a write inside the runner\'s folders is left to the CLI; one outside asks', async t => {
  const { project, other, config, scratch, where } = await folders(t);
  const ask = (input, roots = [project]) => guardDecision(input, roots, where).then(answer => answer?.hookSpecificOutput.permissionDecision ?? null);
  assert.equal(await ask({ tool_name: 'Edit', cwd: project, tool_input: { file_path: path.join(project, 'src', 'a.js') } }), null);
  assert.equal(await ask({ tool_name: 'Write', cwd: project, tool_input: { file_path: 'new/folder/b.js' } }), null, 'a relative path is the runner\'s own folder; a file in a folder that does not exist yet is placed by its nearest real ancestor');
  assert.equal(await ask({ tool_name: 'Write', cwd: project, tool_input: { file_path: path.join(other, 'c.js') } }), 'ask');
  assert.equal(await ask({ tool_name: 'Write', cwd: project, tool_input: { file_path: '../other/c.js' } }), 'ask');
  assert.equal(await ask({ tool_name: 'NotebookEdit', cwd: project, tool_input: { notebook_path: path.join(other, 'n.ipynb') } }), 'ask');
  assert.equal(await ask({ tool_name: 'Write', cwd: project, tool_input: { file_path: path.join(other, 'c.js') } }, [project, other]), null, 'every folder the orchestrator may use counts');
  // A link out of the project is followed: what counts is where the file really is.
  if (await fs.symlink(other, path.join(project, 'link')).then(() => true, () => false)) {
    assert.equal(await ask({ tool_name: 'Edit', cwd: project, tool_input: { file_path: path.join(project, 'link', 'c.js') } }), 'ask');
  }
  // The CLI's own files (plans, memory) and scratch space ask nobody.
  assert.equal(await ask({ tool_name: 'Write', cwd: project, tool_input: { file_path: path.join(config, 'plans', 'p.md') } }), null);
  assert.equal(await ask({ tool_name: 'Write', cwd: project, tool_input: { file_path: path.join(scratch, 'try.txt') } }), null);
  // Nothing to judge: nothing said.
  for (const input of [null, {}, { tool_input: {} }, { tool_input: { file_path: 12 } }, { tool_input: { command: 'rm -rf /' } }]) assert.equal(await ask(input), null, JSON.stringify(input));
  const said = await guardDecision({ cwd: project, tool_input: { file_path: path.join(other, 'c.js') } }, [project], where);
  assert.deepEqual([said.hookSpecificOutput.hookEventName, said.hookSpecificOutput.permissionDecisionReason], ['PreToolUse', `ADE: ${path.join(other, 'c.js')} is outside the folders this runner works in.`]);
});

test('the hook as the CLI runs it: a decision on stdout, or nothing at all (also for input it cannot read)', async t => {
  const { project, where } = await folders(t);
  // A place that is in no project, not the CLI's and not scratch space on any OS (nothing is written: the hook only decides).
  const nowhere = path.join(path.parse(project).root, 'ade-guard-nowhere', 'x.txt');
  const run = input => new Promise(resolve => {
    const child = spawn(process.execPath, [SCRIPT, project], { env: { ...process.env, ...where.env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; child.stdout.on('data', chunk => { out += chunk; });
    child.on('exit', code => resolve({ code, out }));
    child.stdin.end(input);
  });
  const outside = await run(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Write', cwd: project, tool_input: { file_path: nowhere, content: 'x' } }));
  assert.deepEqual([outside.code, JSON.parse(outside.out).hookSpecificOutput.permissionDecision], [0, 'ask']);
  assert.deepEqual(await run(JSON.stringify({ tool_name: 'Write', cwd: project, tool_input: { file_path: path.join(project, 'x.txt') } })), { code: 0, out: '' });
  assert.deepEqual(await run('not json'), { code: 0, out: '' }, 'a guard that cannot judge never breaks the call');
});

test('the settings carry the hook for the file tools only, quoted for the shell the CLI uses', async t => {
  assert.deepEqual(guardSettings(undefined), {});
  assert.deepEqual(guardSettings([]), {});
  assert.deepEqual(guardSettings(['relative', 7]), {}, 'only real folders');
  const made = guardSettings(['/work/it\'s here', '/work/it\'s here', 'C:\\Users\\me\\repo'.replace(/^C:/, process.platform === 'win32' ? 'C:' : '/c')], { node: '/bin/node', script: '/app/write-guard.js' });
  const [entry] = made.hooks.PreToolUse;
  assert.equal(entry.matcher, GUARD_TOOLS);
  assert.equal(GUARD_TOOLS, 'Edit|Write|MultiEdit|NotebookEdit');
  assert.equal(entry.hooks[0].type, 'command');
  assert.ok(entry.hooks[0].command.startsWith(`'/bin/node' '/app/write-guard.js' '/work/it'"'"'s here' `), entry.hooks[0].command);
  assert.equal(entry.hooks[0].command.split('/work/it').length, 2, 'a folder named twice is passed once');
  assert.ok(!entry.hooks[0].command.includes('\\'), 'forward slashes for Git Bash');

  // In the chat's settings file, beside what every chat gets.
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-guard-launch-'));
  t.after(() => fs.rm(data, { recursive: true, force: true }));
  const prepare = chatLaunchFiles(data), root = path.join(data, 'chat'); await fs.mkdir(root, { recursive: true });
  const guarded = JSON.parse(await fs.readFile((await prepare(root, { chatId: 'a', projectId: 'p', agent: 'claude', guardRoots: ['/work/project'] })).settingsFile, 'utf8'));
  const plain = JSON.parse(await fs.readFile((await prepare(root, { chatId: 'b', projectId: 'p', agent: 'claude' })).settingsFile, 'utf8'));
  assert.equal(guarded.hooks.PreToolUse[0].matcher, GUARD_TOOLS);
  assert.ok(guarded.hooks.PreToolUse[0].hooks[0].command.endsWith(` '/work/project'`));
  assert.equal(plain.hooks, undefined, 'an ordinary chat has no guard');
});

test('a chat keeps its guard, hands it over with its own folders when the agent starts, and restarts to change it', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-guard-chat-')), folder = chatFolder(directory, 'g');
  await fs.mkdir(folder, { recursive: true });
  const launches = [];
  const session = await openChatSession({ directory, id: 'g', cwd: directory, executable: process.execPath, executableArgs: [fileURLToPath(new URL('./fixtures/fake-claude-stream.mjs', import.meta.url))],
    prepare: async (root, context) => { launches.push(context.guardRoots); return {}; }, spawnProcess: (command, args, options) => spawn(command, args, options) });
  t.after(async () => { await session.close(); await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  assert.equal(session.writeGuard(), null);
  for (const wrong of ['x', ['relative'], [7], Array.from({ length: 65 }, (_, index) => `/p/${index}`)]) await assert.rejects(session.setWriteGuard(wrong), { code: 'INVALID_INPUT' }, JSON.stringify(wrong).slice(0, 40));
  assert.deepEqual(await session.setWriteGuard(['/work/a', '/work/a', '/work/b']), { writeGuard: ['/work/a', '/work/b'] });
  await session.send('hello'); await until(() => session.state().status === 'idle');
  assert.deepEqual(launches, [['/work/a', '/work/b', directory]], 'the chat\'s own folder is always inside');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(folder, 'meta.json'), 'utf8')).writeGuard, ['/work/a', '/work/b'], 'kept with the chat');
  // The same folders again change nothing; others replace the running agent once it is quiet.
  await session.setWriteGuard(['/work/a', '/work/b']);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(launches.length, 1);
  await session.setWriteGuard(['/work/c']);
  await session.send('again'); await until(() => session.state().status === 'idle' && launches.length >= 2);
  assert.deepEqual(launches.at(-1), ['/work/c', directory]);
  assert.deepEqual(await session.setWriteGuard(null), { writeGuard: null });
  await session.send('plain'); await until(() => session.state().status === 'idle' && launches.length >= 3);
  assert.equal(launches.at(-1), undefined, 'taken away, the agent starts without one');
});

test('every Claude runner gets the folders its orchestrator may use, again when it is continued', async t => {
  const r = await orchRig(t);
  const made = await r.call('runner_start', { project: r.allowed, task: '파일 하나 만들기' });
  const chat = r.projectAt(r.allowed).chats.get(made.runner);
  assert.deepEqual(chat.writeGuard, [r.allowed], 'manual access: the projects the user gave');
  // Parked, the user adds a project, continued: the guard follows.
  await r.call('runner_close', { runner: made.runner });
  await r.store.setConfig(r.entry.id, { projects: [r.allowed, r.other] });
  await r.call('runner_send', { runner: made.runner, message: '이어서' });
  assert.deepEqual(r.projectAt(r.allowed).chats.get(made.runner).writeGuard, [r.allowed, r.other]);

  // Automatic access: the dev folders too.
  const auto = await orchRig(t, { access: 'auto' });
  const second = await auto.call('runner_start', { project: auto.allowed, task: '자동' });
  assert.deepEqual(auto.projectAt(auto.allowed).chats.get(second.runner).writeGuard, [auto.allowed, auto.dev]);
});
