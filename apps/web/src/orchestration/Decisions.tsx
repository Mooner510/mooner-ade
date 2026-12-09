// What waits on the user ("확인 필요": decisions and problems) and the new results: inside the card of its topic, one line each, one opened in place as a card.
// A card says what it is about (the task, the runner and its project), the question or what happened, and what each button does; its buttons are the base
// buttons, the one the card is for filled (by what it does, not by where it sits), at most three, the rest behind "…". It says how long it has waited.
// What belongs to no topic (an orchestrator's own question) sits above the cards in the same shape.
import { memo, useCallback, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { api, basename } from '../api';
import { can } from '../transport';
import { ApprovalCard, CwdContext } from '../ChatPane';
import type { Settings } from '../Editor';
import { Icon, IconButton } from '../Icon';
import { Markdown } from '../Markdown';
import { useFlip, usePresence, type Present } from './motion';
import { PurgeButton } from './Closed';
import { aboutTask, Command, Evidence, FactTiles, LinkChips, Reply, speak } from './Rich';
import type { InboxApi, InboxApproval, InboxAsk, InboxNotice } from './Inbox';
import type { LaterApi, useSeen } from './topics-data';
import { ago, outcomeOf, reportOf, resultCounts, stepAt, stepWords, type Turn, type TurnKind, type Topic } from './topics';
import type { Board, Orchestrator } from './store';

export type Looked = ReturnType<typeof useSeen>;
// What every card needs: where answers go, and the screen's ways to read a task or a runner.
export type DeckProps = { orch: Orchestrator; board: Board; inbox: InboxApi; later: LaterApi; looked: Looked; settings: Settings; onTask(id: string): void; onRunner(id: string): void };

export const TAG: Record<TurnKind, string> = { ask: '결정', problem: '문제', review: '새 결과' };
const DOT: Record<TurnKind, DotKind> = { ask: 'ask', problem: 'problem', review: 'fresh' };
const minutes = (at: number | undefined) => at ? Math.max(0, Math.floor((Date.now() - at) / 60000)) : null;
const waited = (at: number | undefined) => { const min = minutes(at); return min === null ? '' : min < 60 ? `${min}분째` : min < 1440 ? `${Math.floor(min / 60)}시간째` : `${Math.floor(min / 1440)}일째`; };

// A state as a filled circle with a glyph (? a decision, ! a problem, ✓ a new result), a muted ring with ✓ (finished, seen), a ring with a dot (work) or a
// dashed ring (wait): shape and word together, never a color alone.
export type DotKind = 'ask' | 'problem' | 'fresh' | 'done' | 'work' | 'wait';
export function Dot({ kind, size = 14 }: { kind: DotKind; size?: number }) {
  return <i className="tp-dot" data-k={kind} style={{ width: size, height: size }} aria-hidden="true" />;
}

// Text for the composer: the screen hands it what the user wants to say about something (the composer decides where it goes).
export const say = (orch: Orchestrator, text: string) => window.dispatchEvent(new CustomEvent('ade:ui-prefill', { detail: { chatId: orch.chatId, text } }));

const noticeText = (notice: InboxNotice) => notice.type === 'outside' ? `프로젝트 밖의 폴더에서 파일 ${notice.count}개를 바꿨어요.`
  : `다른 러너${notice.holder ? `(${notice.orchestrator ? `${notice.orchestrator}, ` : ''}${notice.holder})` : ''}가 선점한 파일 ${notice.count}개를 바꿨어요.`;
const approvalLine = (approval: InboxApproval['approval']) => {
  const input = approval.input ?? {};
  return String(input.command ?? input.file_path ?? input.notebook_path ?? input.url ?? input.pattern ?? input.path ?? '') || JSON.stringify(input).slice(0, 400);
};
const approvalName = (approval: InboxApproval['approval']) => approval.mcp ? `${approval.mcp.server} ${approval.mcp.tool}` : approval.tool;
// Whether allowing can also switch the runner to auto mode, as the chat's own approval card offers (ChatPane: Claude at once, Codex from its next turn).
const autoOf = (item: InboxApproval) => item.modes.includes('auto') && item.permissionMode !== 'auto' ? item.runner.agent === 'claude' ? 'now' as const : item.runner.agent === 'codex' ? 'nextTurn' as const : undefined : undefined;
// An approval the decision card answers with allow or deny; the rest (a plan to approve, the agent's own questions) keep the chat's own card inside it.
const plainApproval = (approval: InboxApproval['approval']) => !approval.questions?.length && approval.tool !== 'ExitPlanMode';

// The task a card is about, by name: the task's title, else the runner's; none for the orchestrator's own question (the 시안 names no one there).
function jobOf(board: Board, turn: Turn, ask?: InboxAsk, approval?: InboxApproval) {
  const taskId = turn.task?.id ?? ask?.taskId ?? approval?.runner.taskId ?? board.runners.find(runner => runner.id === turn.runnerId)?.taskId;
  const task = taskId ? board.tasks.find(item => item.id === taskId) : undefined;
  return task?.title ?? ask?.task ?? (ask?.from.kind === 'runner' ? ask.from.title : approval?.runner.title) ?? '';
}

// The "…" of a card: what is used less (put off, remove), in the app's menu look; Esc or a click outside closes it.
export type MoreItem = { label: string; run(): void; danger?: boolean };
export function MoreMenu({ items, label = '더 보기' }: { items: MoreItem[]; label?: string }) {
  const id = `tp-more-${useId().replace(/:/g, '')}`, anchor = `--${id}`;
  if (!items.length) return null;
  return <>
    <button type="button" className="icon-btn" data-tip={label} aria-label={label} aria-haspopup="menu" popoverTarget={id} style={{ anchorName: anchor } as CSSProperties}><Icon name="more" size={16} /></button>
    <div id={id} popover="auto" className="tp-more" role="menu" style={{ positionAnchor: anchor } as CSSProperties}>
      {items.map(item => <button key={item.label} type="button" role="menuitem" data-danger={item.danger || undefined} onClick={event => { (event.currentTarget.closest('[popover]') as HTMLElement | null)?.hidePopover(); item.run(); }}>{item.label}</button>)}
    </div>
  </>;
}

// `main`: the action the card is for (allow, did it, look at the result): the one filled button. The rest are plain secondary buttons.
type Choice = { label: string; title?: string; main?: boolean; run(): void };
type CardProps = DeckProps & { turn: Turn; topicName?: string; onFold(): void };

// One card.
export const TurnCard = memo(function TurnCard(props: CardProps) {
  const { orch, board, inbox, later, looked, settings, onTask, onRunner, turn, topicName, onFold } = props;
  const [purge, setPurge] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const ask = turn.ask ? inbox.asks.find(item => item.id === turn.ask) : undefined, approval = turn.approval ? inbox.approvals.find(item => item.approval.requestId === turn.approval) : undefined;
  const job = jobOf(board, turn, ask, approval), runner = turn.runnerId ? board.runners.find(item => item.id === turn.runnerId) : undefined;
  const answer = (value: string[]) => { if (!ask) return; inbox.hide(ask.id); void api('orch/ask/answer', { id: orch.id, ask: ask.id, answer: value }).catch(cause => inbox.back(ask.id, cause)); };
  const dismiss = () => { if (!ask) return; inbox.hide(ask.id); void api('orch/ask/dismiss', { id: orch.id, ask: ask.id }).catch(cause => inbox.back(ask.id, cause)); };
  const approve = (allow: boolean, extra?: { mode: 'auto' }) => { if (!approval) return; const key = approval.approval.requestId; inbox.hide(key); void api('chat/approve', { projectId: approval.runner.projectId, id: approval.runner.chatId, requestId: key, allow, always: false, ...extra }).catch(cause => inbox.back(key, cause)); };
  const putLater = () => { later.put(turn.key, !turn.later); onFold(); };
  const fold = <span className="tp-fold"><IconButton icon="chevronDown" label="접기" onClick={onFold} /></span>;
  // `named`: the card's own title says what it is about (a result), so the head does not say it twice.
  const head = (word: string, tail: string, extra?: ReactNode, named?: boolean) => { const who = named ? '' : job; return <p className="tp-dec-head"><Dot kind={turn.done ? 'done' : DOT[turn.t]} /><b className="tp-dec-tag">{word}</b>{topicName && <span className="tp-dec-job">{topicName}</span>}{who && <span className="tp-dec-job">{who}</span>}{tail && <span>{tail}</span>}{extra}</p>; };
  // Who asks and where: the runner and its project, one click from its conversation.
  const whoLine = (title: string | undefined, root: string | undefined, agent?: string) => (title || root) ? <p className="tp-who">{agent && <Icon name={agent as 'claude'} size={12} />}{title && <b>{title}</b>}{root && <span>{basename(root)}</span>}</p> : null;
  const runnerLink = runner ? <button type="button" className="tp-btn ghost" onClick={() => onRunner(runner.id)}>러너 대화</button> : null;
  const laterItem: MoreItem = { label: turn.later ? '지금 보기' : '나중에 보기', run: putLater };
  const acts = (choices: Choice[], tail: ReactNode, more: MoreItem[] = [laterItem]) => <div className="tp-dec-acts">{choices.map(choice => <button key={choice.label} type="button" className={`tp-btn${choice.main ? ' pri' : ''}`} title={choice.title} onClick={choice.run}>{choice.label}</button>)}{tail}<span className="tp-later"><MoreMenu items={more} /></span></div>;
  // Removing a finished task asks once more in place of the buttons (Closed.tsx).
  const purgeRow = (task: { id: string }) => <div className="tp-dec-acts"><PurgeButton orch={orch} ids={[task.id]} start onCancel={() => setPurge(false)} /></div>;

  if (turn.t === 'review' && turn.task) {
    const task = turn.task, report = reportOf(board, task.id), links = [...(task.links ?? []), ...(report && !task.links?.some(link => link.report === report.id) ? [{ label: '보고서', report: report.id }] : [])];
    // What it was asked to do: the first words of the task its runner was given (the board keeps them while the runner is listed).
    const asked = task.runnerIds.map(id => board.runners.find(item => item.id === id)?.task).find(Boolean);
    const verdict = report?.verdict, long = (task.summary?.length ?? 0) > 320, counts = resultCounts(task);
    // The blocks that show it: the ones it named, else (written before results named them) its report's first numbers and picture.
    const shown = task.evidence ?? (report && report.blocks > 0 ? { report: report.id, blocks: 'auto' as const } : undefined);
    const redo = (words: string) => { speak(orch, `${aboutTask(task)}를 다시 해 주세요. 고칠 것: ${words}`); if (!turn.done) looked.ack(task.id); };
    const removable = can('orch/task/remove');
    return <article className="tp-qcard tp-res" data-t="review" data-done={turn.done || undefined}>
      {head(turn.done ? '확인함' : '새 결과', ago(task.closedAt ?? task.updatedAt), counts.map(word => <em key={word} className="tp-res-n" data-k={word.startsWith('못') ? 'gap' : word.endsWith('없음') ? 'none' : 'check'}>{word}</em>), true)}
      <div><h4 className="tp-res-title">{task.title}</h4>
        {asked && <p className="tp-res-ask" title={asked}><span>맡긴 일</span>{asked}</p>}
        {verdict && <p className="tp-res-verdict">{verdict}</p>}
        {task.summary && <p className={`tp-res-sum${long ? ' clamp' : ''}`}>{task.summary}</p>}</div>
      {task.check && <div className="tp-res-check" data-none={task.check.length ? undefined : ''}><small>확인할 것</small>{task.check.length ? <ul>{task.check.map((item, index) => <li key={index}>{item}</li>)}</ul> : <span>없어요. 따로 볼 것이 없다고 했어요</span>}</div>}
      {task.unverified?.length ? <div className="tp-res-gap"><small>확인하지 못한 것</small><ul>{task.unverified.map((item, index) => <li key={index}>{item}</li>)}</ul></div> : null}
      {shown && <Evidence board={board} orch={orch} evidence={shown} settings={settings} />}
      <LinkChips links={links} board={board} orch={orch} />
      {long && <details className="tp-dec-more"><summary>요약 전체 보기</summary><div className="tp-dec-md"><Markdown text={task.summary ?? ''} assistantReply /></div></details>}
      <Reply sendKey={settings.chatSendKey} label="이 결과에 대해 쓰기" placeholder="이 결과에 대해 묻거나 고칠 것을 쓰세요" actions={[{ label: '묻기', run: words => speak(orch, `${aboutTask(task)}에 대해 묻습니다: ${words}`) }, { label: '다시 시키기', run: redo }]} />
      {purge ? purgeRow(task) : turn.done
        ? acts([{ label: '작업 보기', run: () => onTask(task.id) }, { label: '새 결과로 되돌리기', run: () => { looked.unack(task.id); onFold(); } }], null, removable ? [{ label: '지우기', danger: true, run: () => setPurge(true) }] : [])
        : acts([{ label: '확인함', main: true, title: '확인한 결과로 옮겨요', run: () => { looked.ack(task.id); onFold(); } }, { label: '작업 보기', run: () => onTask(task.id) }], null, [laterItem, ...(removable ? [{ label: '지우기', danger: true, run: () => setPurge(true) }] : [])])}
      {fold}
    </article>;
  }
  if (turn.t === 'problem' && turn.sub) {
    const sub = turn.sub, report = sub.runners.find(item => item.report && item.report.status !== 'done')?.report, failed = sub.task?.status === 'failed' || report?.status === 'failed';
    const said = runner?.lastLine && runner.lastLine !== sub.line ? runner.lastLine : '';
    const stopped = stepAt(sub.task);
    return <article className="tp-qcard tp-dec" data-t="problem">
      {head('문제', failed ? '실패했어요' : '막혔어요')}
      {runner && whoLine(runner.title, runner.root, runner.agent)}
      <h4 className="tp-dec-q">{sub.title}{sub.line ? `: ${sub.line}` : ''}</h4>
      {/* Where in its work it stopped: the step it was on, so the user knows how much is done before deciding what to do. */}
      {stopped && <p className="tp-dec-why tp-dec-step">{stepWords(stopped)}에서 멈췄어요</p>}
      {said && <p className="tp-dec-why">마지막으로 한 말: “{said}”</p>}
      <Reply sendKey={settings.chatSendKey} label="이 일에 대해 쓰기" placeholder="어떻게 하면 좋을지 쓰면 오케스트레이터에게 가요" actions={[{ label: '보내기', run: words => speak(orch, `「${sub.title}」${sub.task ? `(작업 ${sub.task.id.slice(0, 8)})` : ''}에 대해: ${words}`) }]} />
      {/* A failed task stays a problem until it is removed (before the topic screens it went to the closed list): the card removes it, as a finished one's does. */}
      {purge && sub.task ? purgeRow(sub.task) : acts([...(sub.task ? [{ label: '작업 보기', run: () => onTask(sub.task!.id) }] : [])], runnerLink,
        [laterItem, ...(sub.task?.status === 'failed' && can('orch/task/remove') ? [{ label: '지우기', danger: true, run: () => setPurge(true) }] : [])])}{fold}
    </article>;
  }
  if (ask?.kind === 'notice' && ask.notice) {
    const notice = ask.notice;
    return <article className="tp-qcard tp-dec" data-t="problem">
      {head('문제', waited(ask.at))}
      <h4 className="tp-dec-q">{noticeText(notice)}</h4>
      {ask.from.kind === 'runner' && whoLine(ask.from.title, ask.from.root, ask.from.agent)}
      <details className="tp-dec-raw"><summary><Icon name="chevronRight" size={12} />바뀐 파일</summary><code className="tp-code">{notice.folder}</code><ul>{notice.files.map(file => <li key={file}>{file}</li>)}{notice.count > notice.files.length && <li>외 {notice.count - notice.files.length}개</li>}</ul></details>
      {acts(can('orch/ask/dismiss') ? [{ label: '확인함', main: true, run: dismiss }] : [], ask.from.kind === 'runner' && <button type="button" className="tp-btn ghost" onClick={() => { if (ask.from.kind === 'runner') onRunner(ask.from.id); }}>러너 대화</button>)}{fold}
    </article>;
  }
  if (approval) {
    const plain = plainApproval(approval.approval), auto = autoOf(approval);
    return <article className="tp-qcard tp-dec" data-t="ask">
      {head('결정', waited(turn.since) && `${waited(turn.since)} 기다려요`)}
      {whoLine(approval.runner.title || '러너', approval.runner.root, approval.runner.agent)}
      <h4 className="tp-dec-q">{plain ? `${approvalName(approval.approval)} 실행을 허용할까요?` : '러너가 승인을 기다려요'}</h4>
      {plain && (approvalLine(approval.approval).length > 240 ? <details className="tp-dec-raw"><summary><Icon name="chevronRight" size={12} />실행할 내용</summary><code className="tp-code">{approvalLine(approval.approval)}</code></details> : <code className="tp-code" aria-label="실행할 내용">{approvalLine(approval.approval)}</code>)}
      {plain ? acts([{ label: '허용', main: true, run: () => approve(true) }, { label: '거부', run: () => approve(false) }], runnerLink, [...(auto ? [{ label: '허용하고 자동 모드로 바꾸기', run: () => approve(true, { mode: 'auto' }) }] : []), laterItem])
        : <><CwdContext.Provider value={approval.runner.cwd}><ApprovalCard approval={approval.approval} modes={approval.modes} settings={settings} claude={approval.runner.agent === 'claude'} autoMode={auto}
          onAnswer={(allow, always, answers, extra) => { const key = approval.approval.requestId; inbox.hide(key); void api('chat/approve', { projectId: approval.runner.projectId, id: approval.runner.chatId, requestId: key, allow, always, answers, ...extra }).catch(cause => inbox.back(key, cause)); }}
          onInterrupt={() => { const key = approval.approval.requestId; inbox.hide(key); void api('chat/interrupt', { projectId: approval.runner.projectId, id: approval.runner.chatId }).catch(cause => inbox.back(key, cause)); }} /></CwdContext.Provider>
          {acts([], runnerLink)}</>}
      {fold}
    </article>;
  }
  if (!ask) return null;
  const allow = can('orch/ask/answer');
  // An orchestrator's request: a project, a rule, a chat to adopt, something the user does. Allowed or refused in one click.
  const request = ask.kind === 'project' ? { q: `${basename(ask.project ?? '')} 프로젝트에서도 일해도 될까요?`, raw: ask.project, yes: '허용', no: '거절' }
    : ask.kind === 'rule' && ask.rule ? { q: `규칙을 ${ask.rule.op === 'add' ? '추가할까요' : ask.rule.op === 'edit' ? '바꿀까요' : '지울까요'}?`, raw: undefined, yes: '반영', no: '거절' }
    : ask.kind === 'chat' ? { q: `${ask.chat?.title || '채팅'} 채팅을 가져와 지켜봐도 될까요?${ask.chat?.status === 'working' ? ' (지금 일하는 중)' : ''}`, raw: ask.project, yes: '가져오기', no: '거절' }
    : null;
  if (request) return <article className="tp-qcard tp-dec" data-t="ask">
    {head('결정', `${waited(ask.at)} 기다려요`)}
    <h4 className="tp-dec-q">{request.q}</h4>
    {ask.question && <p className="tp-dec-why">{ask.question}</p>}
    {ask.kind === 'rule' && ask.rule && <div className="tp-rule">{ask.rule.op !== 'add' && <p data-old={ask.rule.op === 'edit' || undefined}>{ask.rule.before || '(이미 없는 규칙)'}</p>}{ask.rule.op !== 'remove' && <p>{ask.rule.text}</p>}<small>반영하면 모든 오케스트레이터가 따라요. 설정의 오케스트레이션에서 되돌릴 수 있어요.</small></div>}
    {/* The folder is one line: shown, not folded behind a click. */}
    {request.raw && <p className="tp-path" title={request.raw}><Icon name="folder" size={12} /><span>{`\u200E${request.raw}\u200E`}</span></p>}
    {acts(allow ? [{ label: request.yes, main: true, run: () => answer(['allow']) }, { label: request.no, run: () => answer(['deny']) }] : [], null)}{fold}
  </article>;
  // What a card holds besides its title (orchestration/rich.js): one line of why, the numbers, pictures of a report, links, the background behind a press.
  const body = <>
    {ask.summary && <p className="tp-dec-sum">{ask.summary}</p>}
    <FactTiles facts={ask.facts} />
    {ask.evidence && <Evidence board={board} orch={orch} evidence={ask.evidence} settings={settings} />}
    <LinkChips links={ask.links} board={board} orch={orch} />
    {ask.steps?.length ? <ol className="tp-do">{ask.steps.map((step, index) => <li key={index}><span>{step.text}</span>{step.command && <Command text={step.command} />}</li>)}</ol> : null}
    {ask.then?.length ? <div className="tp-then"><small>이어서 하는 일</small><div>{ask.then.map((item, index) => <span key={index}>{item}</span>)}</div></div> : null}
  </>;
  const more = (ask.detail || ask.note) && <details className="tp-dec-more"><summary><Icon name="chevronRight" size={12} />{ask.detail ? '배경' : '참고'}</summary><div className="tp-dec-md"><Markdown text={ask.detail ?? ask.note ?? ''} assistantReply /></div></details>;
  if (ask.kind === 'action') return <article className="tp-qcard tp-dec" data-t="ask" data-k="action">
    {head('할 일', `${waited(ask.at)} 기다려요`)}
    <h4 className="tp-dec-q">{ask.question}</h4>
    {body}
    {ask.detail ? more : ask.note ? <details className="tp-dec-more"><summary><Icon name="chevronRight" size={12} />참고</summary><div className="tp-dec-md"><Markdown text={ask.note} assistantReply /></div></details> : null}
    {/* A thing to do ends with a click, but it may not work out: the outcome is told in words, always. */}
    {allow && <Reply sendKey={settings.chatSendKey} label="안 됐거나 달랐다면" placeholder="안 됐거나 달랐던 것을 쓰면 오케스트레이터에게 가요" actions={[{ label: '보내기', run: words => answer([`문제 있어요: ${words}`]) }]} />}
    {acts(allow ? [{ label: '했어요', main: true, title: '끝냈다고 알리고 작업을 이어 가요', run: () => answer(['done']) }] : [], null, [laterItem, ...(can('orch/ask/dismiss') ? [{ label: '닫기', run: dismiss }] : [])])}{fold}
  </article>;
  // A question: the title, why in a line, what decides it, then the choices with what each one means, and the background behind a press.
  const toggle = (label: string) => setPicked(now => now.includes(label) ? now.filter(item => item !== label) : [...now, label]);
  const recommended = (option: InboxAsk['options'][number]) => option.recommended === true || /\(권장\)\s*$/.test(option.label);
  const rows = ask.options.length > 0 && <ul className="tp-opts">{ask.options.map((option, index) => {
    const rec = recommended(option), name = option.label.replace(/\s*\(권장\)\s*$/, ''), on = picked.includes(option.label), first = rec && ask.options.findIndex(recommended) === index;
    // The whole row is the button (one choice: answers at once; several: ticks the row).
    const act = () => { if (ask.multiple) toggle(option.label); else answer([option.label]); };
    const live = allow ? { tabIndex: 0, role: ask.multiple ? 'checkbox' : 'button', 'aria-checked': ask.multiple ? on : undefined, onClick: act,
      onKeyDown: (event: KeyboardEvent) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); act(); } } } : {};
    return <li key={option.label} className="tp-opt" data-rec={rec || undefined} data-live={allow || undefined} data-on={on || undefined} data-first={first || undefined} {...live}>
      <span className="tp-opt-l">{name}{rec && <em>권장</em>}</span>{option.description && <span className="tp-opt-d">{option.description}</span>}
      {allow && ask.multiple && <span className="tp-opt-m" aria-hidden="true">{on ? '✓' : ''}</span>}
    </li>;
  })}</ul>;
  const tail = <>{ask.multiple && allow && ask.options.length > 0 && <button type="button" className="tp-btn pri" disabled={!picked.length} onClick={() => { if (picked.length) answer(picked); }}>{picked.length ? `${picked.length}개 보내기` : '골라 주세요'}</button>}{runnerLink}</>;
  // Always there beside the choices: the user's own words (a card without options is only this).
  const typed = allow && <Reply sendKey={settings.chatSendKey} label={ask.options.length ? '직접 답하기' : '답 쓰기'} placeholder={ask.options.length ? '선택지에 없는 답을 쓰세요' : '답을 쓰세요'} actions={[{ label: '보내기', kind: ask.options.length ? undefined : 'pri', run: words => answer([words]) }]} />;
  return <article className="tp-qcard tp-dec" data-t="ask">
    {head('결정', `${waited(ask.at)} 기다려요`)}
    {ask.from.kind === 'runner' && whoLine(ask.from.title, ask.from.root, ask.from.agent)}
    <h4 className="tp-dec-q">{ask.question}</h4>
    {body}
    {rows}
    {more}
    {typed}
    {acts([], tail)}
    {fold}
  </article>;
});

// One line: its state as shape and word, the topic when it is shown outside its card, what it is, how long it waited, and an arrow that opens it in place.
function TurnLine({ board, inbox, turn, topicName, onOpen }: { board: Board; inbox: InboxApi; turn: Turn; topicName?: string; onOpen(): void }) {
  const ask = turn.ask ? inbox.asks.find(item => item.id === turn.ask) : undefined, approval = turn.approval ? inbox.approvals.find(item => item.approval.requestId === turn.approval) : undefined;
  const title = turn.t === 'review' ? turn.task?.title : turn.sub ? `${turn.sub.title}${turn.sub.line ? `: ${turn.sub.line}` : ''}` : ask ? (ask.notice ? noticeText(ask.notice) : ask.question) : approval ? `${approvalName(approval.approval)} 실행을 허용할까요?` : jobOf(board, turn);
  const when = turn.later ? '나중에' : turn.t === 'review' ? (turn.since ? ago(turn.since) : '') : waited(turn.since);
  // A result's line says how it came out and what is left for the user, so it can be cleared or picked out without opening it.
  const outcome = turn.t === 'review' && turn.task ? outcomeOf(board, turn.task) : '', counts = turn.t === 'review' && turn.task ? resultCounts(turn.task) : [];
  return <button type="button" className="tp-line" data-t={turn.done ? 'done' : turn.t} aria-expanded="false" onClick={onOpen}>
    <Dot kind={turn.done ? 'done' : DOT[turn.t]} /><span className="tp-line-tag">{turn.done ? '확인함' : TAG[turn.t]}</span>{topicName && <span className="tp-line-g">{topicName}</span>}<span className="tp-line-t">{title}{outcome && <span className="tp-line-o">  {outcome}</span>}</span>
    {counts.map(word => <em key={word} className="tp-res-n" data-k={word.startsWith('못') ? 'gap' : word.endsWith('없음') ? 'none' : 'check'}>{word}</em>)}{when && <span className="tp-line-w">{when}</span>}<Icon name="chevronRight" size={12} />
  </button>;
}

// A list of turns: the open one as a card, the rest as lines; what was put off for later under its own small heading.
// `open`: the key opened by the user ('' when they folded it, null when they did nothing: then `fallback` is open).
// Which cards are open: every one that waits is open as it comes (no click to read what is asked); one the user put off ("나중에 보기") or already checked
// (a result marked 확인함) is a line. The user's own fold or unfold of a card wins while the screen is up.
const turnKey = (turn: Turn) => turn.key;
export type Folds = { isOpen(turn: Turn): boolean; set(key: string, open: boolean): void };
export function useFolds(): Folds {
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  // `set` keeps its identity, so a screen may run it from an effect.
  const set = useCallback((key: string, open: boolean) => setChosen(now => now[key] === open ? now : { ...now, [key]: open }), []);
  return useMemo<Folds>(() => ({ isOpen: turn => chosen[turn.key] ?? (!turn.later && !turn.done), set }), [chosen, set]);
}
export const TurnList = memo(function TurnList(props: DeckProps & { turns: Turn[]; folds: Folds; topics?: Topic[] }) {
  const { turns, folds, topics, ...deck } = props;
  // Motion (motion.ts): an answered card stays a moment and fades (`data-leaving`), the ones under it glide up into its place; a new or unfolded one
  // rises in (CSS). Nothing of it when the user asked for reduced motion.
  const box = useRef<HTMLDivElement>(null), shown = usePresence(turns, turnKey);
  useFlip(box, '.tp-qlist > [data-flip]');
  if (!shown.length) return null;
  const live = shown.filter(entry => !entry.item.later), put = shown.filter(entry => entry.item.later);
  const name = (turn: Turn) => topics ? topics.find(topic => topic.id === turn.topicId)?.title : undefined;
  const one = ({ item: turn, leaving }: Present<Turn>) => <div key={turn.key} className="tp-turn" data-flip={turn.key} data-leaving={leaving || undefined} inert={leaving || undefined}>
    {folds.isOpen(turn)
      ? <TurnCard {...deck} turn={turn} topicName={name(turn)} onFold={() => folds.set(turn.key, false)} />
      : <TurnLine board={deck.board} inbox={deck.inbox} turn={turn} topicName={name(turn)} onOpen={() => folds.set(turn.key, true)} />}</div>;
  return <div ref={box} className="tp-qlist">{live.map(one)}{put.length > 0 && <><span className="tp-qlater">나중에 볼 것 {put.length}</span>{put.map(one)}</>}</div>;
});
