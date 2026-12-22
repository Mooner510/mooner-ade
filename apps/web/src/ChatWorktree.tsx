// A chat's git worktree on screen: the badge (pane header), the start-screen choice "worktree에서 시작", the
// worktree panel (where it is, go in or out, merge, let it go) and the merge flow ("원본으로 합치기"). The chat pane takes it through one hook
// (useChatWorktree) so its own file only gets a few insertions. The project-wide list of chat worktrees is WorktreeManager, opened from the palette.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Icon, SettingGlyph } from './Icon';
import { Modal } from './views';
import { copyText } from './toast';
import { readOnly } from './transport';
import { CodeBlock } from './Markdown';
import { usePlayedEntrance } from './QuestionCard';
import type { Item } from './chat-model';
import { defaultCommitMessage, portRange, setupWords, worktreeBadge, worktreeHelpPrompt, worktreeOf, type WorktreeInfo, type WorktreeMark } from './chat-worktree.ts';
import './chat-worktree.css';

type Call = <T = any>(action: string, input?: object) => Promise<T>;
type Preview = { status: NonNullable<WorktreeInfo['status']>; commits: { hash: string; short: string; subject: string }[]; changes: { path: string; added: number; deleted: number }[]; conflicts: string[]; fastForward: boolean };
type Blocked = { code: string; message: string; files: string[] };
export type MergeResult = { merged: boolean; reason?: string; fastForward?: boolean; into?: string; commit?: string; commits?: number; blocked?: Blocked; info?: WorktreeInfo | null };
export type WorktreeMergeRequest = { id: string; info: WorktreeInfo; closeAfter?: boolean; result?: MergeResult };
export type WorktreeMergeJob = WorktreeMergeRequest & { phase: 'running' | 'done' | 'closing' | 'closed'; closeError?: string };
export type StartWorktreeMerge = (request: WorktreeMergeRequest, message?: string) => void;

export function WorktreeMergeNotice({ job, canOpen, onOpen, onKeep, onDismiss }: { job: WorktreeMergeJob; canOpen: boolean; onOpen(): void; onKeep(): void; onDismiss(): void }) {
  const { phase, result, info, closeAfter, closeError } = job;
  const running = phase === 'running', closing = phase === 'closing';
  const pendingClose = closeAfter && (running || (phase === 'done' && result?.merged));
  const text = running ? 'worktree 합치는 중…' : closing ? '채팅을 닫는 중…' : result?.merged
    ? '원본 ' + (result.into ?? '') + '에 합쳤습니다'
    : result?.blocked ? 'worktree 합치기가 중단됐습니다' : '합칠 새 커밋이 없습니다';
  return <section className="wt-merge-notice" data-state={phase}>
    <div role="status">
      <strong>{text}</strong>
      <p><code>{info.branch}</code>{result?.commit && <> · <code>{result.commit.slice(0, 7)}</code></>}</p>
      {running && <progress aria-label="worktree 머지 진행 중" />}
      {phase === 'closed' && <p>채팅을 닫았습니다. worktree와 브랜치는 남아 있습니다.</p>}
      {!running && pendingClose && <p>잠시 후 채팅을 닫습니다.</p>}
      {closeError && <p>{closeError}</p>}
    </div>
    <div className="wt-merge-notice-actions">
      {pendingClose && <button type="button" onClick={onKeep}>채팅 유지</button>}
      {phase === 'done' && canOpen && !pendingClose && <button type="button" onClick={onOpen}>{result?.blocked ? '원인 보기 · AI 요청' : '결과 보기'}</button>}
      {!running && !closing && !pendingClose && <button type="button" onClick={onDismiss}>알림 닫기</button>}
    </div>
  </section>;
}

// The little branch mark (only while the chat works in its worktree): the branch, no counts. Its colour says the state, the tooltip says it in words.
// `compact` (pane header, a 22x20 button like its neighbours): just the glyph; the branch is in the tooltip.
export function WorktreeBadge({ info, compact = false, onClick }: { info: WorktreeInfo; compact?: boolean; onClick?(): void }) {
  const badge = worktreeBadge(info);
  const body = compact ? <SettingGlyph icon="account_tree" size={13} /> : <><SettingGlyph icon="account_tree" size={13} /><span className="wt-label">{badge.label}</span></>;
  return onClick
    ? <button type="button" className="wt-badge" data-tone={badge.tone} data-out={info.inside ? undefined : ''} data-compact={compact || undefined} title={badge.title} aria-label={`worktree ${badge.label}`} onClick={event => { event.stopPropagation(); onClick(); }}>{body}</button>
    : <span className="wt-badge" data-tone={badge.tone} data-out={info.inside ? undefined : ''} data-compact={compact || undefined} title={badge.title}>{body}</span>;
}

// The repository's setup command for a new worktree (.ade/worktree.json), asked in the thread the first time its content is seen or after it changed. The
// answer goes back as an approval (chat/approve), so a remote window answers it the same way. It is the thread's approval card (ChatPane ApprovalCard:
// same classes, buttons in the same order, the yes last and primary). Answered, it goes like an approval does: the run's own cards (ShellCard) or the
// "건너뛰었습니다" line tell what happened.
export type SetupChoice = 'remember' | 'once' | 'skip';
// The status row's words while the first message waits for the setup (the agent has not started, so "생각하는 중" would be wrong). Both are near the end.
export function setupActivity(items: readonly Item[]) {
  for (let index = items.length - 1; index >= Math.max(0, items.length - 30); index--) {
    const item = items[index];
    if (item.kind === 'worktree_setup' && !item.answer) return '준비 명령 승인을 기다리는 중';
    if (item.kind === 'shell' && item.setup && item.status === 'running') return '준비 명령 실행 중';
  }
  return '';
}
export function WorktreeSetupCard({ item, onAnswer }: { item: Extract<Item, { kind: 'worktree_setup' }>; onAnswer(choice: SetupChoice): void }) {
  const played = usePlayedEntrance(), [sent, setSent] = useState(false);
  // An answer that did not reach the server (the error is shown by the pane) can be given again.
  useEffect(() => { if (!sent) return; const timer = window.setTimeout(() => setSent(false), 4000); return () => window.clearTimeout(timer); }, [sent]);
  if (item.answer) return null;
  const answer = (choice: SetupChoice) => { setSent(true); onAnswer(choice); };
  return <div className="chat-approval" {...played} role="alertdialog" aria-label="worktree 준비 명령 실행 승인">
    <header className="chat-approval-head"><Icon name="alert" size={15} /><strong className="chat-approval-tool">worktree 준비 명령</strong><span className="chat-approval-note">{item.file}</span></header>
    <div className="chat-approval-body">
      <p className="chat-approval-desc">{item.changed ? '이전에 허용한 명령과 다릅니다. 새 worktree에서 실행할까요?' : '새 worktree에서 실행할까요?'}</p>
      <CodeBlock code={item.commands.join('\n')} lang="bash" />
    </div>
    <footer>
      <button type="button" disabled={sent} onClick={() => answer('skip')}>건너뛰기</button>
      <button type="button" disabled={sent} onClick={() => answer('once')}>이번만 실행</button>
      <button type="button" className="primary" disabled={sent} onClick={() => answer('remember')}>실행하고 기억</button>
    </footer>
  </div>;
}

// The sidebar's mark for a tab or pane whose chat holds a worktree (main.tsx): only the icon (its colour is the state), the counts are in the tooltip.
export function WorktreeRowMark({ mark }: { mark: WorktreeMark }) {
  return <span className="wt-badge" data-tone={mark.tone} data-out={mark.inside ? undefined : ''} title={mark.title} aria-label={`worktree ${mark.label}`}><SettingGlyph icon="account_tree" size={11} /></span>;
}

// Whether a new chat of the project starts in a worktree: 'always', 'ask' (the start screen's checkbox), 'never' (no checkbox). undefined: being asked;
// null: not known (not asked, or this window cannot ask). `load`: ask the server now.
export type WorktreeDefault = 'always' | 'ask' | 'never';
function useWorktreeDefault(call: Call, load: boolean) {
  const [value, setValue] = useState<WorktreeDefault | null | undefined>(load ? undefined : null);
  useEffect(() => {
    if (!load) { setValue(null); return; }
    let live = true;
    setValue(current => current ?? undefined);
    void call<{ value: WorktreeDefault }>('chat/worktree/default').then(answer => { if (live) setValue(answer.value); }, () => { if (live) setValue(null); });
    return () => { live = false; };
  }, [call, load]);
  const change = useCallback(async (next: WorktreeDefault) => {
    try { const answer = await call<{ value: WorktreeDefault }>('chat/worktree/default', { value: next }); setValue(answer.value); } catch { /* the choice stays as it was */ }
  }, [call]);
  return [value, change] as const;
}
const DEFAULT_CHOICES: [WorktreeDefault, string][] = [['always', '항상'], ['ask', '매번 고름'], ['never', '쓰지 않음']];
// The three-way choice, in the worktree panel and the list of chat worktrees.
function WorktreeDefaultChoice({ call }: { call: Call }) {
  const [value, change] = useWorktreeDefault(call, true);
  if (!value) return null;
  return <div className="wt-default" role="radiogroup" aria-label="새 채팅을 worktree에서 시작">
    {DEFAULT_CHOICES.map(([key, label]) => <button key={key} type="button" role="radio" aria-checked={value === key} disabled={readOnly} onClick={() => void change(key)}>{label}</button>)}
  </div>;
}

type WorktreeView = 'panel' | 'merge' | 'release';
type Hook = { id: string; state: unknown; call: Call; busy: boolean; fresh: boolean; title: string; fail(cause: unknown): void; prefill(text: string): void; visible: boolean; ready: boolean; mergeRequest?: WorktreeMergeRequest | null; dismissMergeRequest?(id: string): void; startMerge?: StartWorktreeMerge };
// Everything the chat pane shows for its worktree. `fresh`: the chat has said nothing yet (the start screen).
export function useChatWorktree({ id, state, call, busy, fresh, title, fail, prefill, visible, ready, mergeRequest, dismissMergeRequest, startMerge }: Hook) {
  const info = worktreeOf(state);
  const [open, setOpen] = useState<WorktreeView | null>(null), [working, setWorking] = useState(false), [actionError, setActionError] = useState('');
  const requested = mergeRequest?.id === id ? mergeRequest : null;
  const changeView = (next: WorktreeView | null) => {
    if (requested) dismissMergeRequest?.(id);
    setActionError('');
    setOpen(next);
  };
  const act = useCallback(async (action: string, input: object = {}) => {
    setWorking(true);
    setActionError('');
    try { return await call(action, { id, ...input }); }
    catch (cause) { setActionError(cause instanceof Error ? cause.message : String(cause)); fail(cause); return null; }
    finally { setWorking(false); }
  }, [call, id, fail]);
  const enter = () => void act('chat/worktree/enter');
  // Picked on the start screen, the worktree is not made yet: the first message makes it (the server's `worktree` setting), so nothing waits here.
  const flags = state as { worktree?: boolean; worktreeStarting?: boolean } | null, picked = flags?.worktree === true;
  // The project's choice for new chats (chat/worktree/default, kept on this PC; changed in the panel and the list of chat worktrees): "never" hides the
  // checkbox, "always" has it arrive ticked (the server's chat/open). Not shown until known, so "never" does not flash it; a window that cannot ask keeps it.
  const [projectDefault] = useWorktreeDefault(call, fresh && !info);
  const startChoice = fresh && !info && projectDefault !== undefined && projectDefault !== 'never'
    ? <button type="button" className="wt-start" aria-pressed={picked} disabled={working || busy} title="첫 메시지를 보낼 때 이 채팅만의 브랜치와 폴더에서 시작합니다"
      onClick={() => void act('chat/set', { worktree: !picked })}>
      <SettingGlyph icon={picked ? 'check_box' : 'check_box_outline_blank'} size={16} />worktree에서 시작</button>
    : null;
  const dialogView = requested ? 'merge' : open, dialogInfo = info ?? requested?.info;
  const view = visible && dialogView && dialogInfo ? <WorktreePanel
    info={dialogInfo} view={dialogView} title={title} busy={busy || working} working={working} actionError={actionError} ready={ready}
    request={requested} call={call} id={id} act={act} onView={changeView} onClose={() => changeView(null)}
    onMerge={startMerge && (message => { startMerge({ id, info: dialogInfo, closeAfter: requested?.closeAfter }, message); changeView(null); })}
    onPrefill={text => { prefill(text); changeView(null); }} onEnter={enter} /> : null;
  return {
    info,
    // The header badge is the only mark: the branch while the chat works in its worktree, a small spinner while the first message is still making it.
    head: info?.inside ? <WorktreeBadge info={info} compact onClick={() => changeView('panel')} />
      : flags?.worktreeStarting === true ? <span className="wt-badge" data-compact title="worktree 만드는 중" role="status"><span className="icon-spin" aria-hidden="true" /></span> : null,
    start: startChoice,
    dialogs: view
  };
}

function Files({ items, max = 12 }: { items: string[]; max?: number }) {
  if (!items.length) return null;
  return <ul className="wt-files">{items.slice(0, max).map(file => <li key={file}><code>{file}</code></li>)}{items.length > max && <li className="wt-more">외 {items.length - max}개</li>}</ul>;
}

type PanelProps = {
  info: WorktreeInfo; view: WorktreeView; title: string; busy: boolean; working: boolean; actionError: string; ready: boolean; request: WorktreeMergeRequest | null; onMerge?(message?: string): void;
  call: Call; id: string; act(action: string, input?: object): Promise<any>;
  onView(view: WorktreeView): void; onClose(): void; onPrefill(text: string): void; onEnter(): void;
};

function WorktreePanel({ info, view, title, busy, working, actionError, ready, request, onMerge, call, id, act, onView, onClose, onPrefill, onEnter }: PanelProps) {
  // 상태 is the git state: the setup's result has its own row (준비 명령), so it is left out here.
  const status = info.status, badge = worktreeBadge({ ...info, setup: undefined });
  const [preview, setPreview] = useState<Preview | null>(null), [message, setMessage] = useState(''), [result, setResult] = useState<MergeResult | null>(request?.result ?? null);
  const [previewError, setPreviewError] = useState(false), [previewAttempt, setPreviewAttempt] = useState(0);
  const [deleteBranch, setDeleteBranch] = useState(true), [discard, setDiscard] = useState(false), [confirm, setConfirm] = useState('');
  useEffect(() => {
    if (!ready || (view !== 'merge' && view !== 'release') || working || result) return;
    let live = true;
    setPreviewError(false);
    void call<{ preview?: Preview }>('chat/worktree/status', { id, detail: true }).then(value => {
      if (!live) return;
      setPreview(value.preview ?? null);
      setPreviewError(!value.preview);
      if (value.preview?.status.files?.length) setMessage(current => current || defaultCommitMessage(title, value.preview!.status.files!));
    }, () => { if (live) { setPreview(null); setPreviewError(true); } });
    return () => { live = false; };
  }, [ready, view, call, id, title, status?.head, status?.dirty, status?.originHead, working, result, previewAttempt]);
  const retryPreview = () => { setResult(null); setPreview(null); setPreviewAttempt(attempt => attempt + 1); };
  const dismiss = () => { if (!working) onClose(); };
  const back = () => { setResult(null); setPreview(null); onView('panel'); };
  const errorMessage = actionError && <p className="wt-callout" role="alert" data-tone="warn">{actionError}</p>;
  const dirty = preview?.status.dirty ?? status?.dirty ?? 0;
  const checked = preview?.status;
  const previewBlock = !checked ? null
    : checked.midMerge || checked.conflicted?.length ? { code: 'WORKTREE_BUSY', message: 'worktree에서 merge가 진행 중입니다. 해결해 커밋한 뒤 합치세요.', files: checked.conflicted ?? [] }
    : checked.originBusy ? { code: 'ORIGIN_BUSY', message: '원본 저장소에서 merge나 rebase가 진행 중입니다.', files: [] }
    : checked.originDirty ? { code: 'ORIGIN_DIRTY', message: `원본 작업 트리에 커밋하지 않은 변경 ${checked.originDirty}개가 있어 합칠 수 없습니다.`, files: checked.originFiles ?? [] }
    : checked.exists && !checked.originBranch ? { code: 'ORIGIN_DETACHED', message: '원본 저장소에서 브랜치가 체크아웃되어 있지 않습니다.', files: [] }
    : preview?.conflicts.length ? { code: 'MERGE_CONFLICT', message: '원본에 합치면 충돌하는 파일이 있습니다.', files: preview.conflicts }
    : null;
  const blocked = result?.blocked ?? (actionError && !result?.merged ? { code: 'MERGE_FAILED', message: actionError, files: [] }
    : previewError ? { code: 'STATUS_FAILED', message: 'worktree 상태를 읽지 못했습니다.', files: [] } : !result ? previewBlock : null);

  const release = async () => {
    const dropping = view === 'release' && discard;
    const value = await act('chat/worktree/remove', { deleteBranch: dropping || deleteBranch, discard: dropping, ...(dropping && { confirm }), ...(view === 'release' && !dropping && dirty && message.trim() && { message }) });
    if (value) onClose();
  };

  const head = <header><h2 id="wt-title"><SettingGlyph icon="account_tree" size={17} /> worktree <span className="wt-branch">{info.branch || '(detached)'}</span></h2><button type="button" className="models-close" aria-label="닫기" disabled={working} onClick={dismiss}><Icon name="x" size={16} /></button></header>;
  const facts = <dl className="wt-facts">
    <dt>위치</dt><dd>{info.inside ? <b className="wt-here">이 채팅은 worktree에서 작업 중</b> : <span>이 채팅은 원본에서 작업 중 (worktree는 남아 있음)</span>}{info.kind === 'claude' && <span className="wt-tag">에이전트가 만든 worktree</span>}</dd>
    <dt>경로</dt><dd className="wt-path"><code title={info.path}>{info.path}</code><button type="button" className="wt-icon" aria-label="경로 복사" title="경로 복사" onClick={() => copyText(info.path)}><Icon name="copy" size={13} /></button></dd>
    <dt>원본</dt><dd className="wt-path"><code title={info.origin}>{info.origin}</code>{status?.originBranch && <span className="wt-tag">{status.originBranch}</span>}</dd>
    <dt>상태</dt><dd>{status?.exists === false ? '폴더가 없습니다' : badge.title.split('\n').at(-1)}</dd>
    {info.ports && <><dt>포트</dt><dd><code>{portRange(info.ports)}</code><span className="wt-hint">ADE_PORT</span></dd></>}
    {info.setup && <><dt>준비 명령</dt><dd data-tone={setupWords(info.setup).failed ? 'warn' : undefined}>{setupWords(info.setup).text}{info.setup.error && <span className="wt-hint">{info.setup.error}</span>}</dd></>}
    {view === 'panel' && <><dt>새 채팅</dt><dd><WorktreeDefaultChoice call={call} /></dd></>}
  </dl>;

  if (view === 'merge') return <Modal className={`models-modal wt-modal${request?.closeAfter && !request.result ? ' wt-from-close' : ''}`} labelledBy="wt-title" region="worktree 합치기" onClose={dismiss} animateExit={false}>
    {head}
    <div className="wt-body">
      {!result && <>
        <p className="wt-lead"><b>{info.branch}</b>을(를) 원본 <b>{preview?.status.originBranch ?? status?.originBranch ?? '…'}</b>에 합칩니다. {preview ? preview.fastForward ? 'fast-forward로 합쳐집니다.' : '원본도 그사이 바뀌어 merge 커밋을 만듭니다.' : ''} squash·rebase는 하지 않습니다.</p>
        {!preview && !blocked && <p className="wt-hint" role="status">변경 내용을 읽는 중…</p>}
        {preview && <>
          {preview.commits.length > 0 && <section><h3>커밋 {preview.status.ahead}개</h3><ul className="wt-commits">{preview.commits.map(commit => <li key={commit.hash}><code>{commit.short}</code> {commit.subject}</li>)}</ul></section>}
          {preview.changes.length > 0 && <section><h3>바뀐 파일 {preview.changes.length}개</h3><ul className="wt-files">{preview.changes.slice(0, 30).map(change => <li key={change.path}><code>{change.path}</code> <span className="wt-add">+{change.added}</span> <span className="wt-del">−{change.deleted}</span></li>)}</ul></section>}
          {dirty > 0 && <section><h3>커밋하지 않은 변경 {dirty}개 — 먼저 이 메시지로 커밋합니다</h3><Files items={(preview.status.files ?? []).map(file => `${file.status} ${file.path}`)} /><textarea className="wt-message" rows={4} value={message} onChange={event => setMessage(event.target.value)} aria-label="커밋 메시지" /></section>}
          {!preview.commits.length && !dirty && <p className="wt-callout">원본에 합칠 새 커밋이 없습니다{preview.status.merged ? ' (이미 모두 합쳐짐)' : ''}.</p>}
        </>}
      </>}
      {result?.merged && <div className="wt-callout" data-tone="ok" role="status"><p><Icon name="check" size={14} /> 원본 <b>{result.into}</b>에 합쳤습니다 ({result.fastForward ? 'fast-forward' : 'merge 커밋'}{result.commits ? `, 커밋 ${result.commits}개` : ''}).</p>
        {result.commit && <p className="wt-hint">원본 HEAD <code>{result.commit.slice(0, 7)}</code></p>}
        <p className="wt-hint">worktree를 해제하거나 이 worktree에서 계속 작업할 수 있습니다.</p></div>}
      {result && !result.merged && result.reason === 'nothing' && <p className="wt-callout">합칠 새 커밋이 없습니다.</p>}
      {blocked && <div className="wt-callout" data-tone={blocked.code === 'MERGE_CONFLICT' ? 'conflict' : 'warn'}>
        <p><Icon name="alert" size={14} /> {blocked.message}</p><Files items={blocked.files} />
        <button type="button" disabled={working} onClick={() => onPrefill(worktreeHelpPrompt({ ...info, status: result?.info?.status ?? checked ?? status }, blocked.code, blocked.message, blocked.files))}>
          <SettingGlyph icon="smart_toy" size={15} />AI에게 해결 요청…
        </button>
      </div>}
      {result?.merged && errorMessage}
    </div>
    <footer className="wt-actions">
      {result?.merged ? <>
        <label className="wt-check"><input type="checkbox" checked={deleteBranch} onChange={event => setDeleteBranch(event.target.checked)} /> 브랜치도 삭제</label>
        <span className="drag-space" />
        <button type="button" disabled={working} onClick={dismiss}>계속 worktree에서 작업</button>
        <button type="button" className="wt-primary" disabled={busy} title={busy ? '응답이 끝난 뒤 해제할 수 있습니다' : undefined} onClick={() => void release()}><SettingGlyph icon="logout" size={15} />worktree 해제</button>
      </> : <>
        <span className="drag-space" />
        <button type="button" disabled={working} onClick={back}>뒤로</button>
        {(result || previewError) && <button type="button" disabled={working} onClick={retryPreview}>다시 확인</button>}
        <button type="button" className="wt-primary" disabled={busy || !onMerge || Boolean(result) || !preview || previewBlock?.code === 'WORKTREE_BUSY' || (!preview.commits.length && !dirty) || (dirty > 0 && !message.trim())} title={busy && !working ? '응답이 끝난 뒤 합칠 수 있습니다' : undefined} onClick={() => onMerge?.(dirty ? message : undefined)}><Icon name="merge" size={15} />{request?.closeAfter ? dirty ? '커밋하고 합친 뒤 닫기' : '합치고 닫기' : dirty ? '커밋하고 합치기' : '합치기'}</button>
      </>}
    </footer>
  </Modal>;

  if (view === 'release') return <Modal className="models-modal wt-modal" labelledBy="wt-title" region="worktree 해제" onClose={dismiss}>
    {head}
    <div className="wt-body">
      <p className="wt-lead">worktree 폴더를 지우고 채팅을 원본 폴더로 돌려놓습니다. 대화 기록은 그대로 남습니다.</p>
      {facts}
      <label className="wt-choice"><input type="radio" name="wt-release" checked={!discard} onChange={() => setDiscard(false)} /><span><b>합치지 않고 해제</b> — 브랜치 <code>{info.branch}</code>는 남겨 나중에 합치거나 볼 수 있습니다.</span></label>
      {!discard && dirty > 0 && <section><h3>커밋하지 않은 변경 {dirty}개를 브랜치에 커밋하고 해제합니다</h3><textarea className="wt-message" rows={3} value={message} onChange={event => setMessage(event.target.value)} aria-label="커밋 메시지" /></section>}
      {!discard && <label className="wt-check"><input type="checkbox" checked={deleteBranch} onChange={event => setDeleteBranch(event.target.checked)} /> 원본에 이미 합쳐졌다면 브랜치도 삭제 (합쳐지지 않은 브랜치는 남깁니다)</label>}
      <label className="wt-choice" data-tone="danger"><input type="radio" name="wt-release" checked={discard} onChange={() => setDiscard(true)} /><span><b>버리기</b> — 커밋하지 않은 변경과 합치지 않은 커밋을 모두 지우고 브랜치도 삭제합니다. 되돌릴 수 없습니다.</span></label>
      {discard && <label className="wt-confirm">확인을 위해 브랜치 이름 <code>{info.branch}</code>을(를) 입력하세요<input value={confirm} onChange={event => setConfirm(event.target.value)} aria-label="브랜치 이름 확인" spellCheck={false} /></label>}
      {errorMessage}
    </div>
    <footer className="wt-actions"><span className="drag-space" /><button type="button" disabled={working} onClick={back}>뒤로</button>
      <button type="button" className={discard ? 'wt-danger' : 'wt-primary'} disabled={busy || (discard ? confirm !== info.branch : dirty > 0 && !message.trim())} title={busy ? '응답이 끝난 뒤 해제할 수 있습니다' : undefined} onClick={() => void release()}>{discard ? <><Icon name="trash" size={15} />버리고 해제</> : <><SettingGlyph icon="logout" size={15} />해제</>}</button></footer>
  </Modal>;

  // The panel: where the chat is, and what can be done from here.
  const conflicted = status?.conflicted ?? [];
  return <Modal className="models-modal wt-modal" labelledBy="wt-title" region="worktree" onClose={dismiss}>
    {head}
    <div className="wt-body">
      {facts}
      {(conflicted.length > 0 || status?.midMerge) && <div className="wt-callout" data-tone="conflict"><p>worktree에서 merge가 진행 중입니다{conflicted.length ? ` (충돌 ${conflicted.length}개)` : ''}.</p><Files items={conflicted} />
        <button type="button" className="wt-primary" onClick={() => onPrefill(`이 worktree에서 진행 중인 merge의 충돌을 해결하고 커밋해 줘(rebase·squash 금지).${conflicted.length ? `\n${conflicted.map(file => `- ${file}`).join('\n')}` : ''}`)}><SettingGlyph icon="smart_toy" size={15} />에이전트에게 충돌 해결 맡기기</button></div>}
      {!info.managed && info.inside && <p className="wt-hint">에이전트가 스스로 만든 worktree입니다. 나가기와 정리는 에이전트에게 맡기세요(Claude: ExitWorktree). 원본으로 합치기는 여기서 할 수 있습니다.</p>}
      {busy && <p className="wt-hint" role="status">응답이 끝나면 worktree를 옮기거나 합칠 수 있습니다.</p>}
      {errorMessage}
    </div>
    <footer className="wt-actions">
      {info.managed && (info.inside
        ? <button type="button" disabled={busy} onClick={() => void act('chat/worktree/leave').then(value => { if (value) onClose(); })}><SettingGlyph icon="logout" size={15} />worktree에서 나가기</button>
        : <button type="button" disabled={busy || status?.exists === false} onClick={() => { onEnter(); onClose(); }}><SettingGlyph icon="login" size={15} />다시 들어가기</button>)}
      {!info.managed && info.inside && <button type="button" onClick={() => onPrefill('ExitWorktree 도구로 지금 worktree에서 나와 줘(action: keep, 변경과 브랜치는 남기기).')}><SettingGlyph icon="smart_toy" size={15} />에이전트에게 나오라고 요청</button>}
      {info.managed && <button type="button" disabled={busy} onClick={() => onView('release')}><SettingGlyph icon="link_off" size={15} />해제…</button>}
      <span className="drag-space" />
      <button type="button" className="wt-primary" disabled={busy || status?.exists === false} onClick={() => onView('merge')}><Icon name="merge" size={15} />원본으로 합치기…</button>
    </footer>
  </Modal>;
}

type ListItem = { path: string; branch: string; origin: string; kind: string; chatId: string; title: string; open: boolean; inside: boolean; orphan: boolean; status?: WorktreeInfo['status'] };
// Every chat worktree of the project: which chat holds it (or none: left over after its chat was forgotten), how far it is ahead, and a way to clean up.
export function WorktreeManager({ call, onClose, onOpenChat, fail }: { call: Call; onClose(): void; onOpenChat?(chatId: string): void; fail(cause: unknown): void }) {
  const [items, setItems] = useState<ListItem[] | null>(null), [confirming, setConfirming] = useState<{ item: ListItem; text: string } | null>(null), [working, setWorking] = useState(false);
  const load = useCallback(() => { setItems(null); void call<{ items: ListItem[] }>('chat/worktree/list').then(value => setItems(value.items), cause => { fail(cause); setItems([]); }); }, [call, fail]);
  useEffect(load, [load]);
  const clean = async (item: ListItem, discard: boolean, confirm = '') => {
    setWorking(true);
    try { await call('chat/worktree/cleanup', { path: item.path, deleteBranch: true, discard, ...(discard && { confirm }) }); setConfirming(null); load(); }
    catch (cause) { fail(cause); } finally { setWorking(false); }
  };
  const describe = (item: ListItem): ReactNode => {
    const status = item.status;
    if (!status?.exists) return '폴더 없음';
    return [status.ahead ? `↑${status.ahead} 커밋` : status.merged ? '원본에 합쳐짐' : '변경 없음', status.dirty ? `●${status.dirty} 미커밋` : '', status.originBranch ? `원본 ${status.originBranch}` : ''].filter(Boolean).join(' · ');
  };
  return <Modal className="models-modal wt-modal wt-manager" labelledBy="wt-manager-title" region="채팅 worktree 관리" onClose={onClose}>
    <header><h2 id="wt-manager-title"><SettingGlyph icon="account_tree" size={17} /> 채팅 worktree</h2><button type="button" className="models-close" aria-label="닫기" onClick={onClose}><Icon name="x" size={16} /></button></header>
    <div className="wt-body">
      <p className="wt-hint">채팅이 쓰는 worktree와, 채팅을 잊어 남은 worktree입니다. 열린 채팅의 worktree는 그 채팅의 worktree 표시를 눌러 합치거나 해제하세요.</p>
      <dl className="wt-facts"><dt>새 채팅</dt><dd><WorktreeDefaultChoice call={call} /></dd></dl>
      {items === null && <p className="wt-hint" role="status">불러오는 중…</p>}
      {items?.length === 0 && <p className="wt-callout">이 프로젝트에 채팅 worktree가 없습니다.</p>}
      <ul className="wt-list">{items?.map(item => <li key={item.path} data-orphan={item.orphan || undefined}>
        <div className="wt-row-head"><SettingGlyph icon="account_tree" size={14} /><b>{item.branch || '(detached)'}</b>
          <span className="wt-tag">{item.orphan ? '남은 worktree' : item.open ? '열린 채팅' : '닫힌 채팅'}</span>{item.kind === 'claude' && <span className="wt-tag">에이전트가 만듦</span>}</div>
        <div className="wt-row-sub">{item.title ? `“${item.title}” · ` : ''}{describe(item)}</div>
        <div className="wt-row-sub"><code title={item.path}>{item.path}</code></div>
        <div className="wt-row-actions">
          <button type="button" className="wt-icon" title="경로 복사" aria-label="경로 복사" onClick={() => copyText(item.path)}><Icon name="copy" size={13} /></button>
          {item.open && onOpenChat && <button type="button" onClick={() => { onOpenChat(item.chatId); onClose(); }}>채팅으로 가기</button>}
          {!item.open && !item.inside && <button type="button" disabled={working || Boolean(item.status?.dirty)} title={item.status?.dirty ? '커밋하지 않은 변경이 있어 버리기만 할 수 있습니다' : '폴더를 지우고, 원본에 합쳐진 브랜치면 브랜치도 지웁니다'} onClick={() => void clean(item, false)}>정리</button>}
          {!item.open && !item.inside && <button type="button" className="wt-danger" disabled={working} onClick={() => setConfirming({ item, text: '' })}>버리기…</button>}
          {!item.open && item.inside && <span className="wt-hint">채팅을 다시 열어 worktree에서 나온 뒤 정리하세요</span>}
        </div>
        {confirming?.item === item && <label className="wt-confirm">변경과 브랜치를 모두 지웁니다. 브랜치 이름 <code>{item.branch}</code>을(를) 입력하세요
          <span className="wt-confirm-row"><input value={confirming.text} onChange={event => setConfirming({ item, text: event.target.value })} aria-label="브랜치 이름 확인" spellCheck={false} /><button type="button" className="wt-danger" disabled={working || confirming.text !== item.branch} onClick={() => void clean(item, true, confirming.text)}>버리기</button></span></label>}
      </li>)}</ul>
    </div>
    <footer><span>{items ? `${items.length}개` : ''}</span><button type="button" className="wt-icon" onClick={load} aria-label="새로고침" title="새로고침"><Icon name="refresh" size={13} /></button></footer>
  </Modal>;
}
