import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repeatable, repeatedCommands, repeatName, repeatWhy, splitCommand } from '../apps/web/src/scheduler/repeat.ts';

const bash = (command, key = Math.random().toString(36)) => ({ kind: 'assistant', key, id: key, sub: false, blocks: [{ type: 'tool_use', id: key, name: 'Bash', input: { command } }] });
const shell = (command, cwd = '/p', extra = {}) => ({ kind: 'shell', key: Math.random().toString(36), id: 'x', command, cwd, status: 'done', startedAt: 0, stdout: '', stderr: '', ...extra });
const lines = n => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');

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

test('the heavy commands a chat ran three times or more, by the agent or by the user, with a cd in front kept', () => {
  const results = {};
  const run = (command, result) => { const item = bash(command); results[item.blocks[0].id] = result; return item; };
  const slow = { content: 'ok', isError: false, ms: 12_000 }, long = { content: lines(300), isError: false, ms: 400 }, quick = { content: 'ok', isError: false, ms: 300 };
  const items = [
    run('./check.sh; echo "exit=$?"', slow), run('./check.sh > /tmp/c2.log 2>&1; grep -v x /tmp/c2.log', quick), shell('./check.sh', '/p', { ms: 9000 }),
    run('pnpm test', long), run('pnpm test', { content: '', isError: false, lazy: { size: 90_000, lines: 2000 } }), run('pnpm test', quick),
    run('cd web && pnpm build', slow), run('cd web && pnpm build', slow), run('cd web && pnpm build', slow),
    run('cd /elsewhere && make', slow), run('cd /elsewhere && make', slow), run('cd /elsewhere && make', slow),
    run('./check.sh && ./check.sh', slow), // one call counts once
    { ...bash('./check.sh'), sub: true } // a subagent's call is not the chat's
  ];
  assert.deepEqual(repeatedCommands(items, results).map(item => [item.command, item.count, item.heavy]), [['./check.sh', 4, 3], ['pnpm test', 3, 2], ['cd web && pnpm build', 3, 3]]);
  assert.equal(repeatedCommands(items, results).find(item => item.command === './check.sh').cwd, '/p');
  assert.deepEqual(repeatedCommands(items.slice(0, 2), results), []);
});

test('a quick look run again and again is not offered: it needs two heavy runs', () => {
  const results = {};
  const run = (command, result) => { const item = bash(command); results[item.blocks[0].id] = result; return item; };
  const quick = { content: 'ok', isError: false, ms: 200 };
  assert.deepEqual(repeatedCommands([run('node scripts/peek.mjs', quick), run('node scripts/peek.mjs', quick), run('node scripts/peek.mjs', quick), run('node scripts/peek.mjs', quick)], results), []);
  assert.deepEqual(repeatedCommands([run('make', { ...quick, ms: 6000 }), run('make', quick), run('make', quick)], results), [], 'one slow run by chance is not enough');
  assert.deepEqual(repeatedCommands([shell('./big.sh', '/p', { stdout: lines(150) }), shell('./big.sh', '/p', { lazy: { stdout: 20_000, stderr: 0, stdoutLines: 150, stderrLines: 0 } }), shell('./big.sh')]).map(item => item.command), ['./big.sh'], 'a lot of output counts like time');
  assert.deepEqual(repeatedCommands([bash('make'), bash('make'), bash('make')]), [], 'no result, no size: not heavy');
  assert.equal(repeatedCommands([shell('./big.sh', '/p', { stdout: `${lines(150)}\n` }), shell('./big.sh', '/p', { stdout: `${lines(150)}\n` }), shell('./big.sh')])[0].lines, 150, 'a trailing new line is not a line');
});

test('why it is offered', () => {
  assert.equal(repeatWhy({ command: 'x', count: 3, cwd: '', heavy: 3, ms: 12_400, lines: 40 }), '한 번에 최대 12초');
  assert.equal(repeatWhy({ command: 'x', count: 3, cwd: '', heavy: 3, ms: 150_000, lines: 2400 }), '한 번에 최대 3분, 출력 최대 2,400줄');
  assert.equal(repeatWhy({ command: 'x', count: 3, cwd: '', heavy: 2, ms: 300, lines: 120 }), '출력 최대 120줄');
});

test('a short name for the Command', () => {
  assert.equal(repeatName('./scripts/check.sh --fast'), 'check.sh');
  assert.equal(repeatName('pnpm run build:web --filter x'), 'pnpm run build:web');
  assert.equal(repeatName('CI=1 pnpm test'), 'pnpm test');
  assert.equal(repeatName('cd web && make build'), 'make build');
});

test('a heredoc body and script fragments are not commands: `done`, `c.clear()` and `EOF` never get offered', () => {
  const script = `node - <<'EOF'\nconst c = await connect();\nc.clear()\ndone\nEOF\nfor f in a b; do\n  ./check.sh $f\ndone`;
  assert.deepEqual(splitCommand(script), ["node - <<'EOF'", 'for f in a b', 'do', './check.sh $f', 'done']);
  for (const part of ["node - <<'EOF'", 'cat <<-EOF', 'done', 'fi', 'EOF', 'c.clear()', 'then', '}']) assert.equal(repeatable(part), '', part);
  assert.equal(splitCommand('cat <<<"a b" && ./check.sh').length, 2);
  const results = {}, slow = { content: 'ok', isError: false, ms: 12_000 };
  const items = [1, 2, 3].map(() => { const item = bash(script); results[item.blocks[0].id] = slow; return item; });
  assert.deepEqual(repeatedCommands(items, results).map(item => item.command), ['./check.sh $f']);
});
