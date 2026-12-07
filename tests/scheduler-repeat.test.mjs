import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repeatable, repeatedCommands, repeatName, splitCommand } from '../apps/web/src/scheduler/repeat.ts';

const bash = (command, key = Math.random().toString(36)) => ({ kind: 'assistant', key, id: key, sub: false, blocks: [{ type: 'tool_use', id: key, name: 'Bash', input: { command } }] });
const shell = (command, cwd = '/p') => ({ kind: 'shell', key: Math.random().toString(36), id: 'x', command, cwd, status: 'done', startedAt: 0, stdout: '', stderr: '' });

test('a command line splits where each command ends, not inside quotes', () => {
  assert.deepEqual(splitCommand(`./check.sh > /tmp/a.log 2>&1; echo "exit=$?"; grep -v '^\\[' /tmp/a.log | grep -v 'a;b'`), ['./check.sh > /tmp/a.log 2>&1', 'echo "exit=$?"', "grep -v '^\\[' /tmp/a.log", "grep -v 'a;b'"]);
  assert.deepEqual(splitCommand('pnpm build &&\\\n pnpm test || true'), ['pnpm build', 'pnpm test', 'true']);
});

test('only commands worth a button count: no looking around, no changes outside the project, no secrets', () => {
  assert.equal(repeatable('./check.sh > /tmp/check1.log 2>&1'), './check.sh');
  assert.equal(repeatable('CI=1  pnpm   test'), 'CI=1 pnpm test');
  for (const part of ['cat check.sh', 'ls -la', 'git status', 'git push origin x', 'pnpm install', 'npm publish', 'curl https://x', 'rm -rf build', 'API_TOKEN=abc ./deploy.sh', 'npx prettier .', 'echo hi'])
    assert.equal(repeatable(part), '', part);
});

test('the commands a chat ran three times or more, by the agent or by the user, with a cd in front kept', () => {
  const items = [
    bash('./check.sh; echo "exit=$?"'), bash('./check.sh > /tmp/c2.log 2>&1; grep -v x /tmp/c2.log'), shell('./check.sh'),
    bash('pnpm typecheck && pnpm test'), bash('pnpm typecheck'),
    bash('cd web && pnpm build'), bash('cd web && pnpm build'), bash('cd web && pnpm build'),
    bash('cd /elsewhere && make'), bash('cd /elsewhere && make'), bash('cd /elsewhere && make'),
    bash('./check.sh && ./check.sh'), // one call counts once
    { ...bash('./check.sh'), sub: true } // a subagent's call is not the chat's
  ];
  assert.deepEqual(repeatedCommands(items), [{ command: './check.sh', count: 4, cwd: '/p' }, { command: 'cd web && pnpm build', count: 3, cwd: '' }]);
  assert.deepEqual(repeatedCommands(items.slice(0, 2)), []);
});

test('a short name for the Command', () => {
  assert.equal(repeatName('./scripts/check.sh --fast'), 'check.sh');
  assert.equal(repeatName('pnpm run build:web --filter x'), 'pnpm run build:web');
  assert.equal(repeatName('CI=1 pnpm test'), 'pnpm test');
  assert.equal(repeatName('cd web && make build'), 'make build');
});
