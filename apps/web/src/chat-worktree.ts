// A chat's git worktree as the screen shows it: the badge (branch, commits ahead, uncommitted files), its tooltip, and the lines the thread
// gets when the chat goes in or out, commits, merges, integrates or lets the worktree go. Pure functions (tests/chat-worktree-view.test.mjs).
// The server side is apps/local-server/src/chat-worktree.js; the state arrives as `worktreeInfo` in the chat state.

export type WorktreeStatus = {
  exists: boolean; at: number; branch?: string; head?: string; ahead?: number; behind?: number; merged?: boolean; dirty?: number;
  files?: { path: string; status: string }[]; conflicted?: string[]; midMerge?: boolean;
  originBranch?: string; originHead?: string; originDirty?: number; originFiles?: string[]; originBusy?: boolean;
};
export type WorktreeInfo = {
  path: string; cwd: string; branch: string; origin: string; originCwd?: string; base?: string; baseBranch?: string; createdAt?: number | null;
  chatId?: string; kind: 'ade' | 'claude' | 'other'; inside: boolean; managed: boolean; status: WorktreeStatus | null;
  setup?: WorktreeSetupResult; // how the repository's setup command went when the worktree was made (.ade/worktree.json)
  ports?: { port: number; count: number }; // its block of TCP ports (ADE_PORT, ADE_PORT_COUNT), server worktree-ports.js
};
// "21000-21009": the worktree's ports as the panel shows them.
export const portRange = (ports?: WorktreeInfo['ports']) => ports && ports.count > 0 ? ports.count === 1 ? String(ports.port) : `${ports.port}-${ports.port + ports.count - 1}` : '';
export type WorktreeSetupResult = { status: string; exitCode?: number; error?: string; at?: number };
// The setup's result in a few words, for the panel; '' when it went fine. `failed` marks the ones the badge shows.
export function setupWords(setup?: WorktreeSetupResult) {
  if (!setup) return { text: '', failed: false };
  const text: Record<string, string> = { done: '완료', skipped: '건너뜀', failed: `실패${typeof setup.exitCode === 'number' ? ` (종료 코드 ${setup.exitCode})` : ''}`, timeout: '시간 초과로 중단됨', limit: '출력이 너무 많아 중단됨', stopped: '중단됨', interrupted: '앱이 종료되어 중단됨', error: '실행하지 못함', invalid: '설정 파일 오류' };
  return { text: text[setup.status] ?? setup.status, failed: !['done', 'skipped'].includes(setup.status) };
}
export type WorktreeTone = { value: string; color: string; icon?: string };

export function worktreeNeedsAttention(status: WorktreeStatus | null) {
  return !status || Boolean(status.exists && (status.ahead || status.dirty || status.midMerge || status.conflicted?.length));
}

// What /clear asks first when the chat works in, or keeps, a worktree: a new conversation is a new tab, so the chat lets go of it (the worktree, its branch and its
// changes stay on disk; the worktree list shows it as left over). null: nothing to ask.
export function clearWorktreeQuestion(info: WorktreeInfo | null): string | null {
  if (!info || !(info.managed || info.inside)) return null;
  const left: string[] = [];
  if (info.status?.dirty) left.push(`커밋하지 않은 변경 ${info.status.dirty}개`);
  if (info.status?.ahead) left.push(`합치지 않은 커밋 ${info.status.ahead}개`);
  return ['새 대화를 시작하면 worktree에서 나가요',
    `이 채팅은 ${info.branch ? `${info.branch} ` : ''}worktree와 연결이 끊기고, 새 탭을 연 것처럼 프로젝트 폴더에서 시작해요.`,
    `${left.length ? `${left.join(', ')}도 ` : ''}worktree와 브랜치는 지워지지 않아요. worktree 목록에서 합치거나 정리할 수 있어요.`].join('\n');
}

export function worktreeHelpPrompt(info: WorktreeInfo, code: string, reason: string, files: string[] = []) {
  const guidance = code === 'MERGE_CONFLICT' && info.status?.originBranch
    ? `worktree 안에서 ${info.status.originBranch} 브랜치를 merge해 충돌을 해결하고, 검증 후 worktree에 merge 커밋을 남겨 줘. rebase와 squash는 하지 마.`
    : code === 'WORKTREE_BUSY'
      ? 'worktree 안에서 진행 중인 merge와 충돌을 확인하고, 해결과 검증을 마친 뒤 worktree에 커밋해 줘.'
      : '먼저 Git 상태를 읽어서 원인과 안전하게 다시 시도할 방법을 알려 줘.';
  return [
    `채팅 worktree를 원본으로 합치다가 멈췄어. ${reason}`,
    `worktree: ${info.path} (${info.branch})`,
    `원본: ${info.origin}`,
    ...(files.length ? ['관련 파일:', ...files.slice(0, 30).map(file => `- ${file}`)] : []),
    guidance,
    '원본 작업 트리와 브랜치의 변경을 보존해 줘. 원본에서 커밋, stash, 브랜치 전환, merge 같은 변경이 필요하면 먼저 내 확인을 받아 줘.'
  ].join('\n');
}

// The chat state carries it under its own key (not part of ChatState's type, so other changes to that type never meet this one).
export const worktreeOf = (state: unknown): WorktreeInfo | null => {
  const info = (state as { worktreeInfo?: WorktreeInfo | null } | null)?.worktreeInfo;
  return info && typeof info.path === 'string' ? info : null;
};
const folder = (value: unknown) => typeof value === 'string' ? value.split(/[\\/]/).filter(Boolean).at(-1) ?? '' : '';

// What the badge says: the branch, coloured by `tone` (what the colour should tell at a glance). No counts: the tooltip is two short lines
// (branch, state in words); path and origin are in the worktree panel.
export function worktreeBadge(info: WorktreeInfo) {
  const status = info.status, ahead = status?.ahead ?? 0, dirty = status?.dirty ?? 0;
  const setupFailed = setupWords(info.setup).failed;
  const tone: 'conflict' | 'setup' | 'dirty' | 'ahead' | 'merged' | 'clean' | 'missing' = status && !status.exists ? 'missing' : status?.conflicted?.length || status?.midMerge ? 'conflict' : setupFailed && !ahead && !dirty ? 'setup' : dirty ? 'dirty' : ahead ? 'ahead' : status?.merged ? 'merged' : 'clean';
  const state = { missing: 'worktree 폴더가 없습니다', conflict: '충돌을 풀어야 합니다', setup: '준비 명령이 끝나지 못했습니다', dirty: '커밋 안 한 변경이 있습니다', ahead: '원본에 합치지 않은 커밋이 있습니다', merged: '원본에 모두 합쳐졌습니다', clean: '변경 없음' }[tone];
  return { label: info.branch || folder(info.path), tone, title: [info.branch || folder(info.path), state, ...(setupFailed && tone !== 'setup' ? ['준비 명령이 끝나지 못했습니다'] : [])].join('\n') };
}

// What a sidebar row needs (main.tsx): small enough to travel in the workspace status on every render.
export type WorktreeMark = { label: string; tone: ReturnType<typeof worktreeBadge>['tone']; title: string; inside: boolean };
export function worktreeMark(info: WorktreeInfo): WorktreeMark { const badge = worktreeBadge(info); return { label: badge.label, tone: badge.tone, title: badge.title, inside: info.inside }; }

// The default commit message in the merge flow: the chat's title, then the files that change.
export function defaultCommitMessage(title: string, files: { path: string }[] = []) {
  const head = (title.trim() || '채팅 작업').replace(/\s+/g, ' ').slice(0, 72);
  const list = files.slice(0, 12).map(file => `- ${file.path}`);
  return [head, ...(list.length ? ['', ...list, ...(files.length > 12 ? [`- 외 ${files.length - 12}개`] : [])] : [])].join('\n');
}

const BRANCH = (value: string): WorktreeTone => ({ value, color: 'var(--accent)', icon: 'account_tree' });
// The thread's line for a worktree event. Lines without `by` (older transcripts) and `by: 'agent'` are the agent's own moves (Claude's
// EnterWorktree/ExitWorktree, or a resumed CLI found in another folder); the rest the user did from ADE, or an agent through the agent bus.
export function worktreeLine(event: Record<string, unknown>): { text: string; tones: WorktreeTone[] } | null {
  const phase = event.phase, by = event.by, branch = typeof event.branch === 'string' ? event.branch : '', ai = by === 'agent' ? 'AI가 ' : '';
  if ((phase === 'enter' || phase === 'exit') && by !== 'user') {
    const enter = phase === 'enter', name = folder(enter ? event.path : event.from);
    const tail = enter ? (branch && branch !== name ? ` (${branch})` : '') : name ? ` ${event.removed ? '삭제됨' : '유지됨'}` : '';
    return { text: `AI가 워크트리${enter ? '로 이동했습니다' : '에서 나왔습니다'}${name ? `, ${name}` : ''}${tail}`, tones: name ? [BRANCH(name)] : [] };
  }
  if (phase === 'enter') return { text: `worktree 진입 · ${branch || folder(event.path)}`, tones: [BRANCH(branch || folder(event.path))] };
  if (phase === 'exit') { const name = folder(event.path); return { text: `worktree에서 나옴 · 원본 ${name}`, tones: [{ value: name, color: 'var(--fg)', icon: 'folder' }] }; }
  if (phase === 'create') {
    // What `.worktreeinclude` brought over from the original checkout (chat-worktree.js copyIncluded): said only when there was something to say.
    const copied = Number(event.copied) || 0, passed = Number(event.copySkipped) || 0;
    // Each phrase is kept whole (word joiners, no-break spaces): Korean may break between any two syllables, and a narrow pane split "파일 1개 복사".
    const whole = (phrase: string) => [...phrase].join('\u2060').replaceAll('\u2060 \u2060', '\u00a0');
    const copy = event.copyError ? `, ${whole('파일 복사 실패')}` : copied || passed ? `, ${whole(`파일 ${copied}개 복사`)}${passed ? `, ${whole(`${passed}개 건너뜀`)}` : ''}` : '';
    return { text: `${event.entered === true ? `worktree에서 시작 (${branch})` : `새 worktree를 만들었습니다 · ${branch}`}${copy}`, tones: [BRANCH(branch)] };
  }
  // The setup command's own line: only when no card tells it (skipped, a bad file, out of time).
  if (phase === 'setup') {
    const why = event.status === 'skipped' ? '준비 명령을 건너뛰었습니다' : event.status === 'invalid' ? `준비 명령을 읽지 못했습니다${typeof event.error === 'string' ? `: ${event.error}` : ''}` : event.status === 'timeout' ? '준비 명령이 시간 초과로 중단됐습니다' : '';
    return why ? { text: why, tones: event.status === 'skipped' ? [] : [{ value: '준비 명령', color: 'var(--warn)', icon: 'warning' }] } : null;
  }
  if (phase === 'commit') { const subject = typeof event.subject === 'string' ? event.subject.split('\n')[0].slice(0, 80) : ''; return { text: `${ai}worktree에 커밋했습니다${subject ? ` · ${subject}` : ''}`, tones: subject ? [{ value: subject, color: 'var(--fg)', icon: 'commit' }] : [] }; }
  if (phase === 'merge') {
    const into = typeof event.into === 'string' ? event.into : '원본', how = event.fastForward ? 'fast-forward' : 'merge 커밋', count = Number(event.commits) || 0;
    return { text: `${ai}${branch}을(를) 원본 ${into}에 합쳤습니다 (${how}${count ? `, 커밋 ${count}개` : ''})`, tones: [BRANCH(branch), { value: into, color: 'var(--ok, var(--accent))', icon: 'merge' }] };
  }
  if (phase === 'integrate') {
    const done = Array.isArray(event.branches) ? event.branches.filter((item): item is string => typeof item === 'string') : [];
    const stopped = typeof event.stopped === 'string' ? event.stopped : '';
    const text = `${ai}다른 채팅의 브랜치를 이 worktree로 통합했습니다${done.length ? ` · ${done.join(', ')}` : ''}${stopped ? ` · ${stopped}에서 충돌, 해결 필요` : ''}`;
    return { text, tones: [...done.map(BRANCH), ...(stopped ? [{ value: stopped, color: 'var(--warn)', icon: 'warning' }] : [])] };
  }
  if (phase === 'remove') {
    const name = branch || folder(event.path);
    return { text: `${ai}worktree를 해제했습니다 · ${name}${event.discarded ? ' · 변경을 버림' : ''}${event.branchDeleted ? ' · 브랜치 삭제' : ' · 브랜치 유지'}`, tones: [BRANCH(name)] };
  }
  return null;
}
