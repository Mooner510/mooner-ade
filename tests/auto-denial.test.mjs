import assert from 'node:assert/strict';
import test from 'node:test';
import { autoDenialReason, pendingBlocked, retryText, rulesOf, sessionRules } from '../apps/local-server/src/auto-denial.js';

test('autoDenialReason: only the classifier refusal counts, with or without a stated reason', () => {
  assert.equal(autoDenialReason("Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Git Destructive]. If you have other tasks"), 'Git Destructive');
  assert.equal(autoDenialReason('Permission for this action was denied by the Claude Code auto mode classifier. Reason: The server-side auto mode classifier judged this action dangerous (it gave no explanation). If you'), '');
  assert.equal(autoDenialReason('Error: ENOENT'), null);
  assert.equal(autoDenialReason(undefined), null);
});

test('sessionRules: exact rules for a plain or compound command, an MCP tool or a host; nothing the CLI would read differently', () => {
  assert.deepEqual(sessionRules('Bash', { command: 'gh pr merge 13 --merge --delete-branch' }), ['Bash(gh pr merge 13 --merge --delete-branch)']);
  assert.deepEqual(sessionRules('PowerShell', { command: 'Get-Date' }), ['PowerShell(Get-Date)']);
  // A compound command is matched piece by piece: one rule per piece, quotes kept, a trailing 2>&1 or >/dev/null dropped, a repeated piece once.
  assert.deepEqual(sessionRules('Bash', { command: 'cd /tmp/x && gh pr merge 13 --merge --delete-branch 2>&1' }), ['Bash(cd /tmp/x)', 'Bash(gh pr merge 13 --merge --delete-branch)']);
  assert.deepEqual(sessionRules('Bash', { command: 'git push; echo "a && b" | tail -1\ngit push' }), ['Bash(git push)', 'Bash(echo "a && b")', 'Bash(tail -1)']);
  assert.deepEqual(sessionRules('Bash', { command: "git commit -m 'x; y' || true" }), ["Bash(git commit -m 'x; y')", 'Bash(true)']);
  for (const command of ['echo $(id)', 'echo `id`', 'echo "$HOME"', 'rm -rf *', 'echo "a*"', 'echo (x)', 'x > y', 'a & b', 'a && ', 'echo "a', "echo 'a", 'echo "a\\b"', 'cat <<EOF', '', 'a'.repeat(801), Array(10).fill('a').join(' && ')])
    assert.equal(sessionRules('Bash', { command }), null, command);
  assert.deepEqual(sessionRules('mcp__github__merge_pull_request', {}), ['mcp__github__merge_pull_request']);
  assert.deepEqual(sessionRules('WebFetch', { url: 'https://example.com/a?b=1' }), ['WebFetch(domain:example.com)']);
  assert.equal(sessionRules('WebFetch', { url: 'not a url' }), null);
  assert.equal(sessionRules('Write', { file_path: '/x' }), null);
  assert.deepEqual(rulesOf({ rule: 'Bash(a)' }), ['Bash(a)']); assert.deepEqual(rulesOf({ rules: ['x', 'y'] }), ['x', 'y']); assert.deepEqual(rulesOf({ rule: null }), []);
});

test('pendingBlocked: refusals since the last message, minus those retried; allowing alone leaves them open', () => {
  const denied = id => ({ kind: 'auto_denied', toolUseId: id, tool: 'Bash', input: {}, rules: [] });
  const events = [denied('old'), { kind: 'user' }, denied('a'), denied('b'), denied('c'), { kind: 'denial_allow', toolUseIds: ['a'], retry: true }, { kind: 'denial_allow', toolUseIds: ['b'], retry: false }];
  assert.deepEqual(pendingBlocked(events).map(event => event.toolUseId), ['b', 'c']);
  assert.deepEqual(pendingBlocked([...events, { kind: 'user' }]), []);
  assert.deepEqual(pendingBlocked([...events, { kind: 'divider' }]), []);
});

test('retryText names every action, with the command of a shell call', () => {
  const text = retryText([{ tool: 'Bash', input: { command: 'git push' } }, { tool: 'mcp__x__y', input: { a: 1 } }]);
  assert.match(text, /2개 작업을/); assert.match(text, /- Bash: `git push`/); assert.match(text, /- mcp__x__y: `\{"a":1\}`/);
});
