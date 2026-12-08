import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findSaved, preferDecision, preferSettings, savedLines, sequence } from '../apps/local-server/src/scheduler/prefer-hook.js';

const ROOT = path.resolve('/work/app');
const shell = (id, script, extra = {}) => ({ id, name: `c-${id}`, kind: 'shell', scope: { type: 'project', root: ROOT }, shell: { source: 'inline', script, ...extra.shell }, ...extra.command });
const find = (commands, line, cwd = ROOT) => findSaved(line, cwd, savedLines(commands));

test('the same line, with filters, redirections and a cd in front, is the saved Command', () => {
  const commands = [shell('a1', '# check\npnpm typecheck && pnpm test'), shell('b1', 'pnpm build')];
  assert.equal(find(commands, 'pnpm build')?.id, 'b1');
  assert.equal(find(commands, 'pnpm build 2>&1 | tail -30')?.id, 'b1', 'output filters at the end are not a different command');
  assert.equal(find(commands, 'pnpm build > /tmp/out.txt 2>&1 | grep -i error | head -5')?.id, 'b1');
  assert.equal(find(commands, '  pnpm   build  ')?.id, 'b1');
  assert.equal(find(commands, 'cd /work/app && pnpm build')?.id, 'b1', 'a cd to the same folder changes nothing');
  assert.equal(find(commands, 'pnpm build; echo "exit=$?"')?.id, 'b1', 'a note printed after the line is not a different command');
  assert.equal(find(commands, 'pnpm build 2>&1 | tail -5; echo "exit=${PIPESTATUS[0]}"')?.id, 'b1');
  assert.equal(find(commands, 'echo start && pnpm build'), null, 'a note in front is more than the saved line');
  assert.equal(find(commands, 'pnpm typecheck && pnpm test')?.id, 'a1');
  assert.equal(find(commands, 'pnpm typecheck;\npnpm test'), null, 'another separator is another line');
});

test('what is not the saved line is left alone', () => {
  const commands = [shell('a1', 'pnpm typecheck && pnpm test'), shell('b1', 'pnpm build')];
  assert.equal(find(commands, 'pnpm test'), null, 'a part of a saved line');
  assert.equal(find(commands, 'pnpm build --filter web'), null, 'other arguments');
  assert.equal(find(commands, 'pnpm build | xargs echo'), null, 'a pipe into something that is not a filter');
  assert.equal(find(commands, 'pnpm build && git push'), null, 'more than the saved line');
  assert.equal(find(commands, 'echo pnpm build'), null);
  assert.equal(find(commands, 'pnpm build', '/work/app/.claude/worktrees/x'), null, 'a worktree is not the folder the Command runs in');
  assert.equal(find(commands, 'cd packages/web && pnpm build'), null, 'another folder');
  assert.equal(find([shell('f1', 'make', { shell: { cwd: path.join(ROOT, 'sub') } })], 'cd sub && make')?.id, 'f1', 'the Command\'s own folder');
  assert.equal(find([shell('f1', 'make', { shell: { cwd: path.join(ROOT, 'sub') } })], 'make'), null);
});

test('only shell and service Commands of a project, a file by its path and arguments', () => {
  const commands = [
    { id: 'g1', name: 'g', kind: 'shell', scope: { type: 'global' }, shell: { source: 'inline', script: 'pnpm lint' } },
    { id: 'c1', name: 'c', kind: 'chat', scope: { type: 'project', root: ROOT }, chat: { prompt: 'pnpm lint' } },
    { id: 's1', name: 'dev', kind: 'service', scope: { type: 'project', root: ROOT }, service: { source: 'inline', script: 'pnpm dev', timeoutSec: 0 } },
    { id: 'f1', name: 'file', kind: 'shell', scope: { type: 'project', root: ROOT }, shell: { source: 'file', file: './check.sh', args: ['--fast'] } }
  ];
  assert.deepEqual(savedLines(commands).map(item => item.id), ['s1', 'f1']);
  assert.equal(find(commands, 'pnpm lint'), null);
  assert.equal(find(commands, 'pnpm dev')?.service, true);
  assert.equal(find(commands, './check.sh --fast')?.id, 'f1');
  assert.deepEqual(savedLines('nope'), []);
});

test('a line with nothing but cd has no key', () => {
  assert.equal(sequence('cd /x', ROOT), null);
  assert.equal(sequence('# only a comment', ROOT), null);
});

async function setup(commands) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ade-prefer-'));
  await fs.writeFile(path.join(dir, 'commands.json'), JSON.stringify(commands));
  return dir;
}
const call = (command, extra = {}) => ({ session_id: 's-1', cwd: ROOT, tool_name: 'Bash', tool_input: { command }, ...extra });

test('a saved line is refused once per session, with the Command to run; the second time goes through', async () => {
  const dir = await setup([shell('b1', 'pnpm build', { shell: { timeoutSec: 120 } })]);
  try {
    let clock = 1_000;
    const options = { now: () => clock };
    const first = await preferDecision(call('pnpm build 2>&1 | tail -5'), dir, options);
    assert.equal(first.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(first.hookSpecificOutput.permissionDecisionReason, /"c-b1" \(id b1\)[\s\S]*sched_run \{ id: "b1", wait: 120 \}/);
    assert.equal(await preferDecision(call('pnpm build 2>&1 | tail -5'), dir, options), null, 'the same line again');
    assert.equal((await preferDecision(call('pnpm build', { session_id: 's-2' }), dir, options)).hookSpecificOutput.permissionDecision, 'deny', 'another chat session is asked again');
    assert.equal(await preferDecision(call('pnpm test'), dir, options), null, 'another line is not touched');
    clock += 11 * 60_000;
    assert.equal((await preferDecision(call('pnpm build 2>&1 | tail -5'), dir, options)).hookSpecificOutput.permissionDecision, 'deny', 'after the window it is refused once more');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('a missing or broken Commands file, a bad input and another project say nothing', async () => {
  const dir = await setup([shell('b1', 'pnpm build')]);
  try {
    assert.equal(await preferDecision(call('pnpm build', { cwd: '/elsewhere' }), dir), null);
    assert.equal(await preferDecision({ tool_input: {} }, dir), null);
    assert.equal(await preferDecision(call('pnpm build', { cwd: '' }), dir), null);
    await fs.writeFile(path.join(dir, 'commands.json'), '{ not json');
    assert.equal(await preferDecision(call('pnpm build'), dir), null);
    await fs.rm(path.join(dir, 'commands.json'));
    assert.equal(await preferDecision(call('pnpm build'), dir), null);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('the settings fragment runs through a shell that starts node only when a shell or service Command exists', async () => {
  const dir = await setup([]);
  try {
    const { hooks } = preferSettings(dir);
    const [{ matcher, hooks: [hook] }] = hooks.PreToolUse;
    assert.equal(matcher, 'Bash');
    assert.ok(hook.timeout <= 5);
    const input = JSON.stringify(call('pnpm build'));
    const run = () => spawnSync('sh', ['-c', hook.command], { input, encoding: 'utf8' });
    assert.deepEqual([run().status, run().stdout], [0, ''], 'no Command: the shell stops at grep');
    await fs.writeFile(path.join(dir, 'commands.json'), JSON.stringify([shell('b1', 'pnpm build'), { ...shell('x', 'x'), kind: 'chat' }]));
    const out = run();
    assert.equal(out.status, 0);
    assert.equal(JSON.parse(out.stdout).hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(run().stdout, '', 'the second time it goes through');
    assert.deepEqual(preferSettings('relative/dir'), {});
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
