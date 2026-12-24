// What waits on the user ("확인 필요": decisions) and the new results: inside the card of its topic, one line each, one opened in place as a card.
// A card says what it is about (the task, the runner and its project), the question or what happened, and what each button does; its buttons are the base
// buttons, the one the card is for filled (by what it does, not by where it sits), at most three, the rest behind "…". It says how long it has waited.
// What belongs to no topic (an orchestrator's own question) sits above the cards in the same shape.
import { memo, useCallback, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { api, basename } from '../api';
import { can } from '../transport';
import { ApprovalCard, CwdContext } from '../ChatPane';
import type { Settings } from '../Editor';
import { Icon, IconButton } from '../Icon';
import { ChatSurface } from '../ChatSurface';
import { useOrchSource } from './sources';
import { useFlip, usePresence, type Present } from './motion';
import { PurgeButton } from './Closed';
import { aboutTask, Command, Evidence, FactTiles, isTyping, LinkChips, Prose, Reply, speakAbout } from './Rich';
import { Pages, pagesOf } from './Pages';
import type { InboxApi, InboxApproval, InboxAsk } from './Inbox';
import type { LaterApi, useSeen } from './topics-data';
import { ago, checkOf, currentReport, gapsOf, outcomeOf, reportOf, resultCounts, taskName, type Turn, type TurnKind, type Topic } from './topics';
import type { Board, Orchestrator } from './store';

export type Looked = ReturnType<typeof useSeen>;
// What every card needs: where answers go, and the screen's ways to read a task or a runner.
export type DeckProps = { orch: Orchestrator; board: Board; inbox: InboxApi; later: LaterApi; looked: Looked; settings: Settings; onTask(id: string): void; onRunner(id: string): void };

export const TAG: Record<TurnKind, string> = { ask: '결정', review: '새 결과' };
const DOT: Record<TurnKind, DotKind> = { ask: 'ask', review: 'fresh' };
const minutes = (at: number | undefined) => at ? Math.max(0, Math.floor((Date.now() - at) / 60000)) : null;
export const waited = (at: number | undefined) => { const min = minutes(at); return min === null ? '' : min < 60 ? `${min}분째` : min < 1440 ? `${Math.floor(min / 60)}시간째` : `${Math.floor(min / 1440)}일째`; };

// A state as a filled circle with a glyph (? a decision, ✓ a new result), a muted ring with ✓ (finished, seen), a ring with a dot (work) or a
// dashed ring (wait): shape and word together, never a color alone.
export type DotKind = 'ask' | 'fresh' | 'done' | 'work' | 'wait' | 'skip';
export function Dot({ kind, size = 14 }: { kind: DotKind; size?: number }) {
  return <i className="tp-dot" data-k={kind} style={{ width: size, height: size }} aria-hidden="true" />;
}

// Text for the composer: the screen hands it what the user wants to say about something (the composer decides where it goes).
export const say = (orch: Orchestrator, text: string) => window.dispatchEvent(new CustomEvent('ade:ui-prefill', { detail: { chatId: orch.chatId, text } }));

const approvalLine = (approval: InboxApproval['approval']) => {
  const input = approval.input ?? {};
  return String(input.command ?? input.file_path ?? input.notebook_path ?? input.url ?? input.pattern ?? input.path ?? '') || JSON.stringify(input).slice(0, 400);
};
// The chips of a question: the asker's own, then a way to the whole report its pictures come from. A question that shows no evidence (asked before a decision
// about pictures had to show them, or about no picture at all) still leads to the newest reports of its task, so "the reference is nowhere" cannot happen.
export function askLinks(ask: Pick<InboxAsk, 'links' | 'evidence' | 'taskId'>, board: Pick<Board, 'reports'>) {
  const given = ask.links ?? [], linked = new Set(given.map(link => link.report));
  const more = ask.evidence ? board.reports.filter(report => report.id === ask.evidence!.report).map(report => ({ label: '보고서 전체 보기', report: report.id }))
    : ask.taskId ? board.reports.filter(report => report.taskId === ask.taskId).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 2).map(report => ({ label: `보고서: ${report.title.length > 24 ? `${report.title.slice(0, 23)}…` : report.title}`, report: report.id })) : [];
  return [...given, ...more.filter(link => !linked.has(link.report))];
}
const approvalName =(approval: InboxApproval['approval']) => approval.mcp ? `${approval.mcp.server} ${approval.mcp.tool}` : approval.tool;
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

// What a request card says (a project, a rule, a chat to take over): its title, what it is about, why, and what each answer does.
type Request = { title: string; target?: ReactNode; why?: string; yes: string; no: string; ifYes: string; ifNo: string };
export function requestOf(ask: InboxAsk): Request | null {
  if (ask.kind === 'project' && ask.project) return { title: `${basename(ask.project)} 프로젝트 추가`, target: <><b>{basename(ask.project)}</b> <code className="tp-code tp-req-path">{ask.project}</code></>, why: ask.question,
    yes: '허용', no: '거절', ifYes: '이 오케스트레이터의 러너가 이 프로젝트에서 일할 수 있어요. 설정에서 언제든 뺄 수 있어요.', ifNo: '이 프로젝트에는 손대지 않아요.' };
  if (ask.kind === 'rule' && ask.rule) return { title: `규칙 ${ask.rule.op === 'add' ? '추가' : ask.rule.op === 'edit' ? '변경' : '삭제'}`, why: ask.question,
    yes: '반영', no: '거절', ifYes: '모든 오케스트레이터가 이 규칙을 따라요. 설정의 오케스트레이터에서 되돌릴 수 있어요.', ifNo: '규칙은 지금 그대로예요.' };
  if (ask.kind === 'chat') {
    const chat = ask.chat, name = chat?.title || '채팅', working = chat?.status === 'working';
    // A card from before chat_adopt took a title has only the reason, in `question`.
    const title = ask.summary ? ask.question : `열린 채팅 「${name}」 넘겨받기`, why = ask.summary ?? ask.question;
    return { title, why,
      target: <span className="tp-req-chat">{chat?.agent && <Icon name={chat.agent} size={13} />}<b>{name}</b><em data-on={working || undefined}>{working ? '일하는 중' : '쉬는 중'}</em>
        {ask.project && <span className="tp-req-dim">{basename(ask.project)}</span>}{chat?.lastRequest && <span className="tp-req-last">마지막 요청: {chat.lastRequest}</span>}</span>,
      yes: '가져오기', no: '거절', ifYes: `이 채팅이 러너가 되어 작업이 보드에 올라와요. 채팅은 지금 탭에서 그대로 이어져요.${working ? ' 하던 일도 멈추지 않아요.' : ''}`, ifNo: '채팅은 지금처럼 사용자의 것으로 남아요.' };
  }
  return null;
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
const Card = memo(function Card(props: CardProps) {
  const { orch, board, inbox, later, looked, settings, onTask, onRunner, turn, topicName, onFold } = props;
  const [purge, setPurge] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const ask = turn.ask ? inbox.asks.find(item => item.id === turn.ask) : undefined, approval = turn.approval ? inbox.approvals.find(item => item.approval.requestId === turn.approval) : undefined;
  const job = jobOf(board, turn, ask, approval), runner = turn.runnerId ? board.runners.find(item => item.id === turn.runnerId) : undefined;
  // The card leaves the moment the answer is sent; a failed send brings it back (and `false` tells a Reply to keep the words it was given).
  const answer = (value: string[]) => { if (!ask) return Promise.resolve(true); inbox.hide(ask.id); return api('orch/ask/answer', { id: orch.id, ask: ask.id, answer: value }).then(() => true, cause => { inbox.back(ask.id, cause); return false; }); };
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
    // A result reads as a decision does: its name, what is in place now in one line, what the worker said in one more, then only what the user acts on (what
    // to check, what could not be checked) and the numbers or pictures that show it. What the orchestrator told the runner ("맡긴 일"), an earlier round's
    // report, and the lines that only say what was not to be done or prove the worker's own step stay on the task's page ("결과 보기").
    const task = turn.task, report = reportOf(board, task.id), now = currentReport(board, task), links = [...(task.links ?? []), ...(report && !task.links?.some(link => link.report === report.id) ? [{ label: '보고서', report: report.id }] : [])];
    // The headline: what is in place, else this round's report conclusion, else the summary itself; the summary under it only when it says more.
    const line = task.outcome || now?.verdict || task.summary, summary = task.summary && task.summary.trim() !== line?.trim() ? task.summary : undefined;
    const check = checkOf(task), gaps = gapsOf(task), counts = resultCounts(task);
    // The blocks that show it: the ones it named, else (written before results named them) this result's report's first numbers and picture.
    const shown = task.evidence ?? (now && now.blocks > 0 ? { report: now.id, blocks: 'auto' as const } : undefined);
    // Words about a result go to the orchestrator, and the result leaves the new ones at once (checked, nothing deleted); a send that did not take brings it back.
    const tell = async (text: string) => {
      const fresh = !turn.done && !turn.past;
      if (fresh) looked.ack(task.id); onFold();
      const sent = await speakAbout(orch, task.id, text);
      if (!sent && fresh) looked.unack(task.id);
      return sent;
    };
    const redo = (words: string) => tell(`${aboutTask(task)}를 다시 해 주세요. 고칠 것: ${words}`);
    const removable = can('orch/task/remove');
    return <article className="tp-qcard tp-res" data-t="review" data-done={turn.done || undefined}>
      {head(turn.done ? '확인함' : '새 결과', ago(task.closedAt ?? task.updatedAt), counts.map(word => <em key={word} className="tp-res-n" data-k={word.startsWith('못') ? 'gap' : word.endsWith('없음') ? 'none' : 'check'}>{word}</em>), true)}
      <div><h4 className="tp-res-title">{taskName(task.title)}</h4>
        {line && <Prose className="tp-res-verdict" text={line} />}
        {summary && <Prose className="tp-res-sum" text={summary} />}</div>
      {check?.length ? <div className="tp-res-check"><small>확인할 것</small><ul>{check.map((item, index) => <li key={index}><Prose text={item} /></li>)}</ul></div> : null}
      {gaps?.length ? <div className="tp-res-gap"><small>확인하지 못한 것</small><ul>{gaps.map((item, index) => <li key={index}><Prose text={item} /></li>)}</ul></div> : null}
      <Pages pages={pagesOf([task])} />
      {shown && <Evidence board={board} orch={orch} evidence={shown} settings={settings} noText />}
      <LinkChips links={links} board={board} orch={orch} />
      <Reply sendKey={settings.chatSendKey} draft={turn.key} label="이 결과에 대해 쓰기" placeholder="이 결과에 대해 묻거나 고칠 것을 쓰세요" actions={[{ label: '묻기', run: words => tell(`${aboutTask(task)}에 대해 묻습니다: ${words}`) }, { label: '다시 시키기', run: redo }]} />
      {/* An earlier result of a task that opened again is only read; removing (irreversible) is not beside the check of a new one: it is on the checked result. */}
      {purge ? purgeRow(task) : turn.past ? acts([{ label: '결과 보기', run: () => onTask(task.id) }], null, [])
        : turn.done ? acts([{ label: '결과 보기', run: () => onTask(task.id) }, { label: '새 결과로 되돌리기', run: () => { looked.unack(task.id); onFold(); } }], null, removable ? [{ label: '지우기', danger: true, run: () => setPurge(true) }] : [])
        : acts([{ label: '확인함', main: true, title: '확인한 결과로 옮겨요', run: () => looked.ack(task.id) }, { label: '결과 보기', run: () => onTask(task.id) }], null, [laterItem])}
      {fold}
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
  // An orchestrator's request: a project, a rule, a chat to adopt. Allowed or refused in one click, and the card says what it is about, why, and what each
  // button does: the user did not follow the orchestrator's thinking, so a bare "may I?" over a raw path or a chat's first message said nothing.
  const request = requestOf(ask);
  if (request) return <article className="tp-qcard tp-dec" data-t="ask" data-k={`req-${ask.kind}`}>
    {head('결정', `${waited(ask.at)} 기다려요`)}
    <h4 className="tp-dec-q">{request.title}</h4>
    <dl className="tp-req">
      {request.target && <><dt>대상</dt><dd>{request.target}</dd></>}
      {request.why && <><dt>이유</dt><dd>{request.why}</dd></>}
      {ask.kind === 'rule' && ask.rule && <><dt>규칙</dt><dd><div className="tp-rule">{ask.rule.op !== 'add' && <p data-old={ask.rule.op === 'edit' || undefined}>{ask.rule.before || '(이미 없는 규칙)'}</p>}{ask.rule.op !== 'remove' && <p>{ask.rule.text}</p>}</div></dd></>}
      <dt>{request.yes}</dt><dd>{request.ifYes}</dd>
      <dt>{request.no}</dt><dd>{request.ifNo}</dd>
    </dl>
    {acts(allow ? [{ label: request.yes, main: true, run: () => answer(['allow']) }, { label: request.no, run: () => answer(['deny']) }] : [], null)}{fold}
  </article>;
  // What a card holds besides its title (orchestration/rich.js): one line of why, the numbers, pictures of a report, links.
  // One explanation, always shown: the one line of why, then what the asker added (detail, or a note); anything too long for a card is a report or a task, linked.
  const explain = [ask.summary, ask.detail, ask.note].filter(Boolean).join(String.fromCharCode(10, 10));
  const body = <>
    {explain && <Prose className="tp-dec-sum" text={explain} />}
    <FactTiles facts={ask.facts} />
    {ask.evidence && <Evidence board={board} orch={orch} evidence={ask.evidence} settings={settings} />}
    <LinkChips links={askLinks(ask, board)} board={board} orch={orch} />
    {ask.steps?.length ? <ol className="tp-do">{ask.steps.map((step, index) => <li key={index}><Prose text={step.text} />{step.command && <Command text={step.command} />}</li>)}</ol> : null}
    {ask.then?.length ? <div className="tp-then"><small>이어서 하는 일</small><div>{ask.then.map((item, index) => <span key={index}>{item}</span>)}</div></div> : null}
  </>;
  if (ask.kind === 'action') return <article className="tp-qcard tp-dec" data-t="ask" data-k="action">
    {head('할 일', `${waited(ask.at)} 기다려요`)}
    <h4 className="tp-dec-q">{ask.question}</h4>
    {body}
    {/* A thing to do ends with a click, but it may not work out: the outcome is told in words, always. */}
    {allow && <Reply sendKey={settings.chatSendKey} draft={`a:${ask.id}`} label="안 됐거나 달랐다면" placeholder="안 됐거나 달랐던 것을 쓰면 오케스트레이터에게 가요" actions={[{ label: '보내기', run: words => answer([`문제 있어요: ${words}`]) }]} />}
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
  const typed = allow && <Reply sendKey={settings.chatSendKey} draft={`a:${ask.id}`} label={ask.options.length ? '직접 답하기' : '답 쓰기'} placeholder={ask.options.length ? '선택지에 없는 답을 쓰세요' : '답을 쓰세요'} actions={[{ label: '보내기', kind: ask.options.length ? undefined : 'pri', run: words => answer([words]) }]} />;
  return <article className="tp-qcard tp-dec" data-t="ask">
    {head('결정', `${waited(ask.at)} 기다려요`)}
    {ask.from.kind === 'runner' && whoLine(ask.from.title, ask.from.root, ask.from.agent)}
    <h4 className="tp-dec-q">{ask.question}</h4>
    {body}
    {rows}
    {typed}
    {acts([], tail)}
    {fold}
  </article>;
});

// One line: its state as shape and word, the topic when it is shown outside its card, what it is, how long it waited, and a down arrow (it opens in place, as a
// fold in the 확인한 결과 list does; a right arrow would say it goes to another page). A decision and a new result are this same line.
function TurnLine({ board, inbox, turn, topicName, onOpen }: { board: Board; inbox: InboxApi; turn: Turn; topicName?: string; onOpen(): void }) {
  const ask = turn.ask ? inbox.asks.find(item => item.id === turn.ask) : undefined, approval = turn.approval ? inbox.approvals.find(item => item.approval.requestId === turn.approval) : undefined;
  const title = turn.t === 'review' ? taskName(turn.task?.title ?? '') : ask ? (requestOf(ask)?.title ?? ask.question) : approval ? `${approvalName(approval.approval)} 실행을 허용할까요?` : jobOf(board, turn);
  const when = turn.later ? '나중에' : turn.t === 'review' ? (turn.since ? ago(turn.since) : '') : waited(turn.since);
  // A result's line says how it came out and what is left for the user, so it can be cleared or picked out without opening it.
  const outcome = turn.t === 'review' && turn.task ? outcomeOf(board, turn.task) : '', counts = turn.t === 'review' && turn.task ? resultCounts(turn.task) : [];
  return <button type="button" className="tp-line" data-t={turn.done ? 'done' : turn.t} aria-expanded="false" onClick={onOpen}>
    <Dot kind={turn.done ? 'done' : DOT[turn.t]} /><span className="tp-line-tag">{turn.done ? '확인함' : TAG[turn.t]}</span>{topicName && <span className="tp-line-g">{topicName}</span>}<span className="tp-line-t">{title}{outcome && <span className="tp-line-o">  {outcome}</span>}</span>
    {counts.map(word => <em key={word} className="tp-res-n" data-k={word.startsWith('못') ? 'gap' : word.endsWith('없음') ? 'none' : 'check'}>{word}</em>)}{when && <span className="tp-line-w">{when}</span>}<Icon name="chevronDown" size={12} />
  </button>;
}

// What one question row of the side list (AskPanel.tsx) says: the kind of question, what it asks, who it is for, and the answers it takes, so a row is read without opening it.
export type AskRow = { tag: string; title: string; who: string; choices: string[]; more: number; hint: string };
const ROW_CHOICES = 3;
export function askRowOf(board: Board, inbox: InboxApi, turn: Turn, topicName?: string): AskRow {
  const ask = turn.ask ? inbox.asks.find(item => item.id === turn.ask) : undefined, approval = turn.approval ? inbox.approvals.find(item => item.approval.requestId === turn.approval) : undefined;
  const who = topicName || jobOf(board, turn, ask, approval) || '오케스트레이터';
  const row = (tag: string, title: string, choices: string[], hint = ''): AskRow => ({ tag, title, who, choices: choices.slice(0, ROW_CHOICES), more: Math.max(0, choices.length - ROW_CHOICES), hint });
  if (approval) return plainApproval(approval.approval) ? row('승인', `${approvalName(approval.approval)} 실행을 허용할까요?`, ['허용', '거부']) : row('승인', '러너가 승인을 기다려요', [], '열어서 답하기');
  if (!ask) return row('결정', '질문', []);
  const request = requestOf(ask);
  if (request) return row('결정', request.title, [request.yes, request.no]);
  if (ask.kind === 'action') return row('할 일', ask.question, ['했어요']);
  const names = ask.options.map(option => option.label.replace(/\s*\(권장\)\s*$/, ''));
  return row('결정', ask.question, names, names.length ? (ask.multiple ? '여러 개 고를 수 있어요' : '') : '직접 답하기');
}

// A list of turns: the open one as a card, the rest as lines; what was put off for later under its own small heading.
// Which cards are open: exactly one at first, the first of `candidates` (they come in priority order: what waits on the user before a result, the oldest first)
// that is neither put off ("나중에 보기") nor already checked. Opening another folds the one before it (an accordion: the screen shows one card at a time),
// except a card the user is writing an answer in: that one stays open, so folding never loses typed words. The user's own fold or unfold wins while the
// screen is up; a card that comes in later is a line, and the card first opened stays where it is (nothing swaps under the user's eyes).
const turnKey = (turn: Turn) => turn.key;
export type Folds = { isOpen(turn: Turn): boolean; set(key: string, open: boolean): void };
export function useFolds(candidates: readonly Turn[]): Folds {
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const auto = useRef<string | null>(null), list = useRef(candidates), now = useRef(chosen);
  list.current = candidates; now.current = chosen;
  // The first card is picked once and kept while it stands; when it is gone (answered), the next one is picked unless the user opened one of their own.
  if (!auto.current || !candidates.some(turn => turn.key === auto.current)) {
    const mine = candidates.some(turn => chosen[turn.key]);
    auto.current = mine ? null : candidates.find(turn => !turn.later && !turn.done)?.key ?? null;
  }
  const first = auto.current;
  // `set` keeps its identity, so a screen may run it from an effect.
  const set = useCallback((key: string, open: boolean) => setChosen(before => {
    const next = { ...before, [key]: open };
    if (open) for (const turn of list.current) {
      if (turn.key === key || isTyping(turn.key)) continue;
      const shown = before[turn.key] ?? (turn.key === auto.current);
      if (shown) next[turn.key] = false;
    }
    return Object.keys(next).length === Object.keys(before).length && Object.keys(next).every(name => next[name] === before[name]) ? before : next;
  }), []);
  return useMemo<Folds>(() => ({ isOpen: turn => chosen[turn.key] ?? turn.key === first, set }), [chosen, first, set]);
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

// A card reads files like a chat does: the chat whose files it names (the runner's, else the orchestrator's) lets a path open and choose its editor.
export const TurnCard = memo(function TurnCard(props: CardProps) {
  const { orch, board, inbox, settings, turn } = props;
  const ask = turn.ask ? inbox.asks.find(item => item.id === turn.ask) : undefined;
  // A result has no runner of its own on the turn: its task's last runner wrote it (the orchestrator's home project may not read files: `ide/resolve` is refused there).
  const taskRunner = [...(turn.task?.runnerIds ?? [])].reverse().find(id => board.runners.some(item => item.id === id));
  const runnerId = turn.runnerId ?? (ask?.from.kind === 'runner' ? ask.from.id : undefined) ?? taskRunner, runner = runnerId ? board.runners.find(item => item.id === runnerId) : undefined;
  const home = useOrchSource(orch), source = runner ? { projectId: runner.projectId, chatId: runner.chatId } : home;
  return <ChatSurface source={source} settings={settings} sendTo={orch.chatId}><Card {...props} /></ChatSurface>;
});
