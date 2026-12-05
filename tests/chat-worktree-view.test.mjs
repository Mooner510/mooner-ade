import test from 'node:test';
import assert from 'node:assert/strict';
import { clearWorktreeQuestion, defaultCommitMessage, worktreeBadge, worktreeHelpPrompt, worktreeLine, worktreeNeedsAttention, worktreeOf } from '../apps/web/src/chat-worktree.ts';

const info = (status = {}, extra = {}) => ({ path: '/data/p/worktrees/chat-ab12', cwd: '/data/p/worktrees/chat-ab12', branch: 'ade/chat-ab12', origin: '/repo', kind: 'ade', inside: true, managed: true, status: { exists: true, at: 0, ahead: 0, behind: 0, dirty: 0, originBranch: 'main', ...status }, ...extra });

test('closing checks unpublished work and keeps an unknown Git state out of the clean path', () => {
  for (const status of [{ ahead: 1 }, { dirty: 1 }, { midMerge: true }, { conflicted: ['a.txt'] }]) {
    assert.equal(worktreeNeedsAttention(info(status).status), true);
  }
  assert.equal(worktreeNeedsAttention(null), true);
  assert.equal(worktreeNeedsAttention(info({ behind: 1, merged: true }).status), false);
  assert.equal(worktreeNeedsAttention(info({ exists: false }).status), false);
});

test('AI handoff includes the blocker and protects the origin', () => {
  const dirty = worktreeHelpPrompt(info(), 'ORIGIN_DIRTY', '원본 변경이 남아 있습니다.', ['src/main.ts']);
  assert.match(dirty, /원본 변경이 남아 있습니다.*원본: \/repo.*src\/main\.ts.*Git 상태를 읽어서.*먼저 내 확인/s);
  const conflict = worktreeHelpPrompt(info(), 'MERGE_CONFLICT', '충돌이 있습니다.', ['a.txt']);
  assert.match(conflict, /worktree 안에서 main 브랜치를 merge해 충돌을 해결하고.*검증.*먼저 내 확인/s);
});

test('the badge says the branch and the state in words, with no counts and no path', () => {
  const badge = worktreeBadge(info({ ahead: 3, dirty: 2, behind: 1 }));
  assert.deepEqual([badge.label, badge.tone, badge.title], ['ade/chat-ab12', 'dirty', 'ade/chat-ab12\n커밋 안 한 변경이 있습니다']);
  assert.doesNotMatch(badge.title, /\d+개|\/data\//);
  assert.equal(worktreeBadge(info({ ahead: 1 })).tone, 'ahead');
  assert.equal(worktreeBadge(info({ merged: true })).tone, 'merged');
  assert.equal(worktreeBadge(info({ conflicted: ['a'] })).tone, 'conflict');
  assert.equal(worktreeBadge(info({ exists: false })).tone, 'missing');
  assert.equal(worktreeOf({ worktreeInfo: info() })?.branch, 'ade/chat-ab12');
  assert.equal(worktreeOf({ worktreeInfo: null }), null); assert.equal(worktreeOf(null), null);
});

test('thread lines: the user\'s moves, commits, merges, integration and release; the agent\'s own moves keep their wording', () => {
  assert.equal(worktreeLine({ phase: 'enter', path: '/w/chat-ab12', branch: 'ade/chat-ab12', by: 'user' }).text, 'worktree 진입 · ade/chat-ab12');
  assert.equal(worktreeLine({ phase: 'exit', path: '/repo', from: '/w/chat-ab12', by: 'user' }).text, 'worktree에서 나옴 · 원본 repo');
  assert.equal(worktreeLine({ phase: 'create', branch: 'ade/chat-ab12', by: 'user' }).text, '새 worktree를 만들었습니다 · ade/chat-ab12');
  assert.equal(worktreeLine({ phase: 'create', branch: 'ade/chat-ab12', by: 'user', entered: true }).text, 'worktree에서 시작 (ade/chat-ab12)');
  assert.equal(worktreeLine({ phase: 'commit', subject: '작업\n본문', by: 'user' }).text, 'worktree에 커밋했습니다 · 작업');
  assert.equal(worktreeLine({ phase: 'merge', branch: 'ade/chat-ab12', into: 'main', fastForward: true, commits: 2, by: 'user' }).text, 'ade/chat-ab12을(를) 원본 main에 합쳤습니다 (fast-forward, 커밋 2개)');
  assert.equal(worktreeLine({ phase: 'merge', branch: 'b', into: 'main', fastForward: false, by: 'agent' }).text, 'AI가 b을(를) 원본 main에 합쳤습니다 (merge 커밋)');
  assert.equal(worktreeLine({ phase: 'integrate', branches: ['x', 'y'], stopped: 'z', by: 'agent' }).text, 'AI가 다른 채팅의 브랜치를 이 worktree로 통합했습니다 · x, y · z에서 충돌, 해결 필요');
  assert.equal(worktreeLine({ phase: 'remove', branch: 'b', branchDeleted: true, by: 'user' }).text, 'worktree를 해제했습니다 · b · 브랜치 삭제');
  assert.equal(worktreeLine({ phase: 'remove', branch: 'b', discarded: true, by: 'user' }).text, 'worktree를 해제했습니다 · b · 변경을 버림 · 브랜치 유지');
  assert.equal(worktreeLine({ phase: 'enter', path: '/p/.claude/worktrees/a', branch: 'worktree-a' }).text, 'AI가 워크트리로 이동했습니다, a (worktree-a)');
  assert.equal(worktreeLine({ phase: 'enter', path: '/p/.claude/worktrees/a', branch: 'worktree-a', by: 'agent' }).text, 'AI가 워크트리로 이동했습니다, a (worktree-a)');
  assert.equal(worktreeLine({ phase: 'unknown' }), null);
});

test('the default commit message is the chat title and the files', () => {
  assert.equal(defaultCommitMessage('  로그인 오류   고치기 ', [{ path: 'a.ts' }, { path: 'b.ts' }]), '로그인 오류 고치기\n\n- a.ts\n- b.ts');
  assert.equal(defaultCommitMessage('', []), '채팅 작업');
  assert.match(defaultCommitMessage('t', Array.from({ length: 15 }, (_, i) => ({ path: `f${i}` }))), /- 외 3개$/);
});

test('/clear asks first only when the chat works in or keeps a worktree, and says what stays', () => {
  assert.equal(clearWorktreeQuestion(null), null);
  assert.equal(clearWorktreeQuestion(info({}, { inside: false, managed: false })), null, 'not its own and not inside: nothing to let go of');
  const clean = clearWorktreeQuestion(info({ exists: true }));
  assert.match(clean, /^새 대화를 시작하면 worktree에서 나가요\n/);
  assert.match(clean, /ade\/chat-ab12/);
  assert.doesNotMatch(clean, /커밋하지 않은/);
  assert.match(clearWorktreeQuestion(info({ exists: true, dirty: 2, ahead: 3 }, { inside: false })), /커밋하지 않은 변경 2개, 합치지 않은 커밋 3개도 worktree와 브랜치는 지워지지 않아요/);
});
