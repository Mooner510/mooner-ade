// What waits on the user (내 차례), drawn the way the 7차 시안 draws it (docs/plan/orchestration-redesign): inside the card of its topic, one line each, the first
// one opened in place as a card. A decision card has the question, why it is asked, its choices as buttons that answer in one click (only the first thing
// to look at on the screen has a filled one), "직접 답하기", and "나중에" on the right; it says how long it has waited. A problem card and a new result card
// share the shape. What belongs to no topic (an orchestrator's own question) sits above the cards in the same shape, with no section of its own.
import { memo, useState, type ReactNode } from 'react';
import { api, basename } from '../api';
import { can } from '../transport';
import { ApprovalCard, CwdContext } from '../ChatPane';
import type { Settings } from '../Editor';
import { Icon } from '../Icon';
import type { InboxApi, InboxApproval, InboxAsk, InboxNotice } from './Inbox';
import type { LaterApi, useSeen } from './topics-data';
import { ago, type Turn, type TurnKind, type Topic } from './topics';
import type { Board, Orchestrator } from './store';

export type Looked = ReturnType<typeof useSeen>;
// What every card needs: where answers go, and the screen's ways to read a task or a runner.
export type DeckProps = { orch: Orchestrator; board: Board; inbox: InboxApi; later: LaterApi; looked: Looked; settings: Settings; onTask(id: string): void; onRunner(id: string): void };

export const TAG: Record<TurnKind, string> = { ask: '내 결정', problem: '문제', review: '새 결과' };
const DOT: Record<TurnKind, 'ask' | 'problem' | 'done'> = { ask: 'ask', problem: 'problem', review: 'done' };
const minutes = (at: number | undefined) => at ? Math.max(0, Math.floor((Date.now() - at) / 60000)) : null;
const waited = (at: number | undefined) => { const min = minutes(at); return min === null ? '' : min < 60 ? `${min}분째` : min < 1440 ? `${Math.floor(min / 60)}시간째` : `${Math.floor(min / 1440)}일째`; };

// A state as a filled circle with a glyph (?, !, ✓), a ring with a dot (work) or a dashed ring (wait): shape and word together, never a color alone.
export function Dot({ kind, size = 16 }: { kind: 'ask' | 'problem' | 'done' | 'work' | 'wait'; size?: number }) {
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
const approvalName = (approval: InboxApproval['approval']) => approval.mcp ? `${approval.mcp.server} · ${approval.mcp.tool}` : approval.tool;
// An approval the decision card answers with allow or deny; the rest (a plan to approve, the agent's own questions) keep the chat's own card inside it.
const plainApproval = (approval: InboxApproval['approval']) => !approval.questions?.length && approval.tool !== 'ExitPlanMode';

// The task a card is about, by name: the task's title, else the runner's; none for the orchestrator's own question (the 시안 names no one there).
function jobOf(board: Board, turn: Turn, ask?: InboxAsk, approval?: InboxApproval) {
  const taskId = turn.task?.id ?? ask?.taskId ?? approval?.runner.taskId ?? board.runners.find(runner => runner.id === turn.runnerId)?.taskId;
  const task = taskId ? board.tasks.find(item => item.id === taskId) : undefined;
  return task?.title ?? ask?.task ?? (ask?.from.kind === 'runner' ? ask.from.title : approval?.runner.title) ?? '';
}

type Choice = { label: string; title?: string; run(): void };
type CardProps = DeckProps & { turn: Turn; pri: boolean; topicName?: string; onFold(): void };

// One card. `pri`: this is the first thing to look at on the screen, so its first choice is the one filled button.
export const TurnCard = memo(function TurnCard(props: CardProps) {
  const { orch, board, inbox, later, looked, settings, onTask, onRunner, turn, pri, topicName, onFold } = props;
  const [typing, setTyping] = useState(false), [text, setText] = useState(''), [picked, setPicked] = useState<string[]>([]);
  const ask = turn.ask ? inbox.asks.find(item => item.id === turn.ask) : undefined, approval = turn.approval ? inbox.approvals.find(item => item.approval.requestId === turn.approval) : undefined;
  const job = jobOf(board, turn, ask, approval), runner = turn.runnerId ? board.runners.find(item => item.id === turn.runnerId) : undefined;
  const answer = (value: string[]) => { if (!ask) return; inbox.hide(ask.id); void api('orch/ask/answer', { id: orch.id, ask: ask.id, answer: value }).catch(cause => inbox.back(ask.id, cause)); };
  const dismiss = () => { if (!ask) return; inbox.hide(ask.id); void api('orch/ask/dismiss', { id: orch.id, ask: ask.id }).catch(cause => inbox.back(ask.id, cause)); };
  const approve = (allow: boolean) => { if (!approval) return; const key = approval.approval.requestId; inbox.hide(key); void api('chat/approve', { projectId: approval.runner.projectId, id: approval.runner.chatId, requestId: key, allow, always: false }).catch(cause => inbox.back(key, cause)); };
  // "직접 답하기": the composer takes the answer when it can (it says so by handling the event); otherwise the answer is written here, in the card.
  const reply = () => { const event = new CustomEvent('ade:orch-reply', { cancelable: true, detail: { orchId: orch.id, chatId: orch.chatId, ask: ask?.id, question: ask?.question ?? '' } }); window.dispatchEvent(event); if (!event.defaultPrevented) setTyping(true); };
  const putLater = () => { later.put(turn.key, !turn.later); onFold(); };
  const fold = <button type="button" className="tp-fold" aria-label="접기" aria-expanded="true" onClick={onFold}><Icon name="chevronDown" size={14} /></button>;
  const head = (word: string, tail: string, extra?: ReactNode) => <p className="tp-dec-head"><Dot kind={DOT[turn.t]} /><b className="tp-dec-tag">{word}</b>{topicName && <span className="tp-dec-job">{topicName}</span>}{job && <span className="tp-dec-job">{topicName ? `· ${job}` : job}</span>}{tail && <span>{job || topicName ? '· ' : ''}{tail}</span>}{extra}</p>;
  const runnerLink = runner && <button type="button" className="tp-btn ghost" onClick={() => onRunner(runner.id)}>대화 보기</button>;
  const laterBtn = <button type="button" className="tp-btn ghost tp-later" onClick={putLater}>{turn.later ? '지금 보기' : '나중에'}</button>;
  const buttons = (choices: Choice[], tail: ReactNode) => <div className="tp-dec-acts">{choices.map((choice, index) => <button key={choice.label} type="button" className={`tp-btn${index === 0 ? pri ? ' pri' : ' rec' : ''}`} title={choice.title} onClick={choice.run}>{choice.label}</button>)}{tail}{laterBtn}</div>;
  const typed = typing && <form className="tp-dec-type" onSubmit={event => { event.preventDefault(); if (text.trim()) answer([text.trim()]); }}>
    <textarea value={text} autoFocus rows={2} aria-label="내 답" placeholder="답을 직접 써 주세요" onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); if (text.trim()) answer([text.trim()]); } }} />
    <span><button type="submit" className="tp-btn rec" disabled={!text.trim()}>보내기</button><button type="button" className="tp-btn ghost" onClick={() => setTyping(false)}>취소</button></span>
  </form>;

  if (turn.t === 'review' && turn.task) {
    const task = turn.task;
    return <article className="tp-qcard tp-res" data-t="review">
      {head(turn.done ? '끝남' : '새 결과', ago(task.closedAt ?? task.updatedAt))}
      <div><h4 className="tp-res-title">{task.title}</h4>{task.summary && <p className="tp-res-sum">{task.summary}</p>}</div>
      <div className="tp-dec-acts">
        <button type="button" className={`tp-btn ${pri ? 'pri' : 'rec'}`} onClick={() => onTask(task.id)}>결과 보기</button>
        <button type="button" className="tp-btn" onClick={() => say(orch, `「${task.title}」 결과를 이렇게 고쳐 줘: `)}>고쳐 달라고 말하기</button>
        {!turn.done && <><button type="button" className="tp-btn ghost" onClick={() => { looked.ack(task.id); onFold(); }}>확인했어요</button>{laterBtn}</>}
      </div>{fold}
    </article>;
  }
  if (turn.t === 'problem' && turn.sub) {
    const sub = turn.sub, report = sub.runners.find(item => item.report && item.report.status !== 'done')?.report, failed = sub.task?.status === 'failed' || report?.status === 'failed';
    const said = runner?.lastLine && runner.lastLine !== sub.line ? runner.lastLine : '';
    return <article className="tp-qcard tp-dec" data-t="problem">
      {head('문제', failed ? '실패했어요' : '막혔어요')}
      <h4 className="tp-dec-q">{sub.title}{sub.line ? `: ${sub.line}` : ''}</h4>
      {said && <p className="tp-dec-why">마지막으로 한 말: “{said}”</p>}
      {buttons([{ label: '이 일에 대해 물어보기', run: () => say(orch, `「${sub.title}」 `) }, ...(sub.task ? [{ label: '일 자세히', run: () => onTask(sub.task!.id) }] : [])], runnerLink)}{fold}
    </article>;
  }
  if (ask?.kind === 'notice' && ask.notice) {
    const notice = ask.notice;
    return <article className="tp-qcard tp-dec" data-t="problem">
      {head('문제', waited(ask.at))}
      <h4 className="tp-dec-q">{noticeText(notice)}</h4>
      <details className="tp-dec-raw"><summary>바뀐 파일 <Icon name="chevronRight" size={12} /></summary><code className="tp-code">{notice.folder}</code><ul>{notice.files.map(file => <li key={file}>{file}</li>)}{notice.count > notice.files.length && <li>외 {notice.count - notice.files.length}개</li>}</ul></details>
      {buttons(can('orch/ask/dismiss') ? [{ label: '확인', run: dismiss }] : [], ask.from.kind === 'runner' && <button type="button" className="tp-btn ghost" onClick={() => { if (ask.from.kind === 'runner') onRunner(ask.from.id); }}>대화 보기</button>)}{fold}
    </article>;
  }
  if (approval) {
    const plain = plainApproval(approval.approval);
    return <article className="tp-qcard tp-dec" data-t="ask">
      {head('내 결정', waited(turn.since) && `${waited(turn.since)} 기다려요`)}
      <h4 className="tp-dec-q">{plain ? `${approvalName(approval.approval)}을(를) 실행해도 될까요?` : `${approval.runner.title || '러너'}가 승인을 기다려요`}</h4>
      {plain && <details className="tp-dec-raw"><summary>실행할 내용 <Icon name="chevronRight" size={12} /></summary><code className="tp-code">{approvalLine(approval.approval)}</code></details>}
      {plain ? buttons([{ label: '허용', run: () => approve(true) }, { label: '거부', run: () => approve(false) }], runnerLink)
        : <><CwdContext.Provider value={approval.runner.cwd}><ApprovalCard approval={approval.approval} modes={approval.modes} settings={settings} claude={approval.runner.agent === 'claude'}
          onAnswer={(allow, always, answers, extra) => { const key = approval.approval.requestId; inbox.hide(key); void api('chat/approve', { projectId: approval.runner.projectId, id: approval.runner.chatId, requestId: key, allow, always, answers, ...extra }).catch(cause => inbox.back(key, cause)); }}
          onInterrupt={() => { const key = approval.approval.requestId; inbox.hide(key); void api('chat/interrupt', { projectId: approval.runner.projectId, id: approval.runner.chatId }).catch(cause => inbox.back(key, cause)); }} /></CwdContext.Provider>
          <div className="tp-dec-acts">{runnerLink}{laterBtn}</div></>}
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
    {head('내 결정', `${waited(ask.at)} 기다려요`)}
    <h4 className="tp-dec-q">{request.q}</h4>
    {ask.question && <p className="tp-dec-why">{ask.question}</p>}
    {ask.kind === 'rule' && ask.rule && <div className="tp-rule">{ask.rule.op !== 'add' && <p data-old={ask.rule.op === 'edit' || undefined}>{ask.rule.before || '(이미 없는 규칙)'}</p>}{ask.rule.op !== 'remove' && <p>{ask.rule.text}</p>}<small>반영하면 모든 오케스트레이터가 따라요. 설정의 오케스트레이션에서 되돌릴 수 있어요.</small></div>}
    {request.raw && <details className="tp-dec-raw"><summary>경로 <Icon name="chevronRight" size={12} /></summary><code className="tp-code">{request.raw}</code></details>}
    {buttons(allow ? [{ label: request.yes, run: () => answer(['allow']) }, { label: request.no, run: () => answer(['deny']) }] : [], null)}{fold}
  </article>;
  if (ask.kind === 'action') return <article className="tp-qcard tp-dec" data-t="ask">
    {head('내 결정', `${waited(ask.at)} 기다려요`)}
    <h4 className="tp-dec-q">{ask.question}</h4>
    {buttons(allow ? [{ label: '했어요', title: '끝냈다고 오케스트레이터에게 알리고 작업을 이어 가요', run: () => answer(['done']) }, ...(can('orch/ask/dismiss') ? [{ label: '닫기', run: dismiss }] : [])] : [], null)}{fold}
  </article>;
  // A question. A question with several answers at once is answered by picking them, then sending.
  const choices: Choice[] = !allow ? [] : ask.multiple ? [] : ask.options.map(option => ({ label: option.label, title: option.description, run: () => answer([option.label]) }));
  return <article className="tp-qcard tp-dec" data-t="ask">
    {head('내 결정', `${waited(ask.at)} 기다려요`)}
    <h4 className="tp-dec-q">{ask.question}</h4>
    {ask.detail && <p className="tp-dec-why">{ask.detail}</p>}
    {ask.multiple && ask.options.length > 0 && <div className="tp-dec-multi" role="group" aria-label="여러 개 고르기">{ask.options.map(option => <button key={option.label} type="button" className="tp-chip" aria-pressed={picked.includes(option.label)} title={option.description} onClick={() => setPicked(now => now.includes(option.label) ? now.filter(item => item !== option.label) : [...now, option.label])}>{option.label}</button>)}</div>}
    {typed || buttons(ask.multiple && allow ? [{ label: picked.length ? `${picked.length}개 골라 보내기` : '골라 주세요', run: () => { if (picked.length) answer(picked); } }] : choices, <>{allow && <button type="button" className="tp-btn ghost" onClick={reply}>직접 답하기</button>}{runnerLink}</>)}
    {fold}
  </article>;
});

// One line: its state as shape and word, the topic when it is shown outside its card, what it is, how long it waited, and an arrow that opens it in place.
function TurnLine({ board, inbox, turn, topicName, onOpen }: { board: Board; inbox: InboxApi; turn: Turn; topicName?: string; onOpen(): void }) {
  const ask = turn.ask ? inbox.asks.find(item => item.id === turn.ask) : undefined, approval = turn.approval ? inbox.approvals.find(item => item.approval.requestId === turn.approval) : undefined;
  const title = turn.t === 'review' ? turn.task?.title : turn.sub ? `${turn.sub.title}${turn.sub.line ? ` — ${turn.sub.line}` : ''}` : ask ? (ask.notice ? noticeText(ask.notice) : ask.question) : approval ? `${approvalName(approval.approval)}을(를) 실행해도 될까요?` : jobOf(board, turn);
  const when = turn.later ? '나중에' : turn.t === 'review' ? (turn.since ? ago(turn.since) : '') : waited(turn.since);
  return <button type="button" className="tp-line" data-t={turn.done ? 'done' : turn.t} aria-expanded="false" onClick={onOpen}>
    <Dot kind={DOT[turn.t]} /><span className="tp-line-tag">{turn.done ? '끝남' : TAG[turn.t]}</span>{topicName && <span className="tp-line-g">{topicName}</span>}<span className="tp-line-t">{title}</span>{when && <span className="tp-line-w">{when}</span>}<Icon name="chevronRight" size={12} />
  </button>;
}

// A list of turns: the open one as a card, the rest as lines; what was put off for later under its own small heading.
// `open`: the key opened by the user ('' when they folded it, null when they did nothing: then `fallback` is open).
export const TurnList = memo(function TurnList(props: DeckProps & { turns: Turn[]; open: string | null; fallback?: string; pri?: string; topics?: Topic[]; onOpen(key: string): void }) {
  const { turns, open, fallback, pri, topics, onOpen, ...deck } = props;
  if (!turns.length) return null;
  const shown = open === null ? fallback : open, live = turns.filter(turn => !turn.later), put = turns.filter(turn => turn.later);
  const name = (turn: Turn) => topics ? topics.find(topic => topic.id === turn.topicId)?.title : undefined;
  const one = (turn: Turn) => turn.key === shown
    ? <TurnCard key={turn.key} {...deck} turn={turn} pri={turn.key === pri} topicName={name(turn)} onFold={() => onOpen('')} />
    : <TurnLine key={turn.key} board={deck.board} inbox={deck.inbox} turn={turn} topicName={name(turn)} onOpen={() => onOpen(turn.key)} />;
  return <div className="tp-qlist">{live.map(one)}{put.length > 0 && <><span className="tp-qlater">나중으로 미룬 것 {put.length}개</span>{put.map(one)}</>}</div>;
});
