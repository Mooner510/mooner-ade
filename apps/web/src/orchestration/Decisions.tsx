// What waits on the user (내 차례), drawn the way the 7차 시안 draws it (docs/plan/orchestration-redesign): inside the card of its topic, one line each, the first
// one opened in place as a card. A decision card has the question, why it is asked, its choices as buttons that answer in one click (only the first thing
// to look at on the screen has a filled one), "직접 답하기", and "나중에" on the right; it says how long it has waited. A problem card and a new result card
// share the shape. What belongs to no topic (an orchestrator's own question) sits above the cards in the same shape, with no section of its own.
import { memo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { api, basename } from '../api';
import { can } from '../transport';
import { ApprovalCard, CwdContext } from '../ChatPane';
import type { Settings } from '../Editor';
import { Icon } from '../Icon';
import { Markdown } from '../Markdown';
import { PurgeButton } from './Closed';
import { aboutTask, Command, Evidence, FactTiles, LinkChips, Reply, speak, speakAbout } from './Rich';
import type { InboxApi, InboxApproval, InboxAsk, InboxNotice } from './Inbox';
import type { LaterApi, useSeen } from './topics-data';
import { ago, outcomeOf, reportOf, resultCounts, stepAt, stepWords, type Turn, type TurnKind, type Topic } from './topics';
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
  const [picked, setPicked] = useState<string[]>([]);
  const ask = turn.ask ? inbox.asks.find(item => item.id === turn.ask) : undefined, approval = turn.approval ? inbox.approvals.find(item => item.approval.requestId === turn.approval) : undefined;
  const job = jobOf(board, turn, ask, approval), runner = turn.runnerId ? board.runners.find(item => item.id === turn.runnerId) : undefined;
  // The card leaves the moment the answer is sent; a failed send brings it back (and `false` tells a Reply to keep the words it was given).
  const answer = (value: string[]) => { if (!ask) return Promise.resolve(true); inbox.hide(ask.id); return api('orch/ask/answer', { id: orch.id, ask: ask.id, answer: value }).then(() => true, cause => { inbox.back(ask.id, cause); return false; }); };
  const dismiss = () => { if (!ask) return; inbox.hide(ask.id); void api('orch/ask/dismiss', { id: orch.id, ask: ask.id }).catch(cause => inbox.back(ask.id, cause)); };
  const approve = (allow: boolean) => { if (!approval) return; const key = approval.approval.requestId; inbox.hide(key); void api('chat/approve', { projectId: approval.runner.projectId, id: approval.runner.chatId, requestId: key, allow, always: false }).catch(cause => inbox.back(key, cause)); };
  const putLater = () => { later.put(turn.key, !turn.later); onFold(); };
  const fold = <button type="button" className="tp-fold" aria-label="접기" aria-expanded="true" onClick={onFold}><Icon name="chevronDown" size={14} /></button>;
  // `named`: the card's own title says what it is about (a result), so the head does not say it twice.
  const head = (word: string, tail: string, extra?: ReactNode, named?: boolean) => { const who = named ? '' : job; return <p className="tp-dec-head"><Dot kind={DOT[turn.t]} /><b className="tp-dec-tag">{word}</b>{topicName && <span className="tp-dec-job">{topicName}</span>}{who && <span className="tp-dec-job">{topicName ? `· ${who}` : who}</span>}{tail && <span>{who || topicName ? '· ' : ''}{tail}</span>}{extra}</p>; };
  const runnerLink = runner && <button type="button" className="tp-btn ghost" onClick={() => onRunner(runner.id)}>대화 보기</button>;
  const laterBtn = <button type="button" className="tp-btn ghost tp-later" onClick={putLater}>{turn.later ? '지금 보기' : '나중에'}</button>;
  const buttons = (choices: Choice[], tail: ReactNode) => <div className="tp-dec-acts">{choices.map((choice, index) => <button key={choice.label} type="button" className={`tp-btn${index === 0 ? pri ? ' pri' : ' rec' : ''}`} title={choice.title} onClick={choice.run}>{choice.label}</button>)}{tail}{laterBtn}</div>;

  if (turn.t === 'review' && turn.task) {
    const task = turn.task, report = reportOf(board, task.id), links = [...(task.links ?? []), ...(report && !task.links?.some(link => link.report === report.id) ? [{ label: '보고서', report: report.id }] : [])];
    // What it was asked to do: the first words of the task its runner was given (the board keeps them while the runner is listed).
    const asked = turn.asked ?? task.runnerIds.map(id => board.runners.find(item => item.id === id)?.task).find(Boolean);
    const verdict = report?.verdict, long = (task.summary?.length ?? 0) > 320, counts = resultCounts(task);
    // The blocks that show it: the ones it named, else (written before results named them) its report's first numbers and picture.
    const shown = task.evidence ?? (report && report.blocks > 0 ? { report: report.id, blocks: 'auto' as const } : undefined);
    // Words about a result go to the orchestrator, and the result leaves the new ones at once (checked, nothing deleted); a send that did not take brings it back.
    const tell = async (text: string) => {
      const fresh = !turn.done && !turn.past;
      if (fresh) looked.ack(task.id); onFold();
      const sent = await speakAbout(orch, task.id, text);
      if (!sent && fresh) looked.unack(task.id);
      return sent;
    };
    const redo = (words: string) => tell(`${aboutTask(task)}를 다시 해 주세요. 고칠 것: ${words}`);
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
      <Reply sendKey={settings.chatSendKey} draft={turn.key} label="이 결과에 대해 쓰기" placeholder="이 결과에 대해 묻거나, 고칠 것을 써 주세요" actions={[{ label: '묻기', title: '오케스트레이터에게 이 결과에 대한 질문으로 보내요', run: words => tell(`${aboutTask(task)}에 대해 묻습니다: ${words}`) }, { label: '다시 시키기', title: '이 결과를 고쳐 다시 하라고 보내요', run: redo }]} />
      <div className="tp-dec-acts">
        {/* A new result is read here in full, so clearing it is the main button and the way to its task a plain one. Removing (irreversible) is not offered beside the
            check: it stays on the result once checked (확인한 결과, 결과물). */}
        {turn.past || turn.done ? <button type="button" className={`tp-btn ${pri ? 'pri' : 'rec'}`} onClick={() => onTask(task.id)}>결과 보기</button> : null}
        {turn.past ? null : turn.done ? <><button type="button" className="tp-btn ghost" title="확인한 것에서 새 결과로 되돌려요" onClick={() => { looked.unack(task.id); onFold(); }}>다시 열기</button><PurgeButton orch={orch} ids={[task.id]} /></>
          : <><button type="button" className={`tp-btn ${pri ? 'pri' : 'rec'}`} title="확인한 결과로 옮겨요(지워지지 않아요)" onClick={() => { looked.ack(task.id); onFold(); }}>확인하고 치우기</button><button type="button" className="tp-btn ghost" title="이 일의 결과 화면으로 가요(요약·증거는 여기서 다 보여요)" onClick={() => onTask(task.id)}>결과 화면으로</button>{laterBtn}</>}
      </div>{fold}
    </article>;
  }
  if (turn.t === 'problem' && turn.sub) {
    const sub = turn.sub, report = sub.runners.find(item => item.report && item.report.status !== 'done')?.report, failed = sub.task?.status === 'failed' || report?.status === 'failed';
    const said = runner?.lastLine && runner.lastLine !== sub.line ? runner.lastLine : '';
    const stopped = stepAt(sub.task);
    return <article className="tp-qcard tp-dec" data-t="problem">
      {head('문제', failed ? '실패했어요' : '막혔어요')}
      <h4 className="tp-dec-q">{sub.title}{sub.line ? `: ${sub.line}` : ''}</h4>
      {/* Where in its work it stopped: the step it was on, so the user knows how much is done before deciding what to do. */}
      {stopped && <p className="tp-dec-why tp-dec-step">{stepWords(stopped)}에서 멈췄어요</p>}
      {said && <p className="tp-dec-why">마지막으로 한 말: “{said}”</p>}
      <Reply sendKey={settings.chatSendKey} draft={turn.key} label="이 일에 대해 쓰기" placeholder="무엇을 하면 좋을지, 또는 궁금한 것을 쓰세요" actions={[{ label: '묻기', run: words => { const text = `「${sub.title}」${sub.task ? `(작업 ${sub.task.id.slice(0, 8)})` : ''}에 대해: ${words}`; return sub.task ? speakAbout(orch, sub.task.id, text) : speak(orch, text); } }]} />
      {/* A failed task stays a problem until it is removed (before the topic screens it went to the closed list): the card removes it, as a finished one's does. */}
      {buttons([...(sub.task ? [{ label: '일 자세히', run: () => onTask(sub.task!.id) }] : [])], <>{runnerLink}{sub.task?.status === 'failed' && <PurgeButton orch={orch} ids={[sub.task.id]} title="실패한 작업의 기록을 지워요. 되돌릴 수 없어요" />}</>)}{fold}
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
      {plain && (approvalLine(approval.approval).length > 240 ? <details className="tp-dec-raw"><summary>실행할 내용 <Icon name="chevronRight" size={12} /></summary><code className="tp-code">{approvalLine(approval.approval)}</code></details> : <code className="tp-code" aria-label="실행할 내용">{approvalLine(approval.approval)}</code>)}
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
  // What a card holds besides its title (orchestration/rich.js): one line of why, the numbers, pictures of a report, links, the background behind a press.
  const body = <>
    {ask.summary && <p className="tp-dec-sum">{ask.summary}</p>}
    <FactTiles facts={ask.facts} />
    {ask.evidence && <Evidence board={board} orch={orch} evidence={ask.evidence} settings={settings} />}
    <LinkChips links={ask.links} board={board} orch={orch} />
    {ask.steps?.length ? <ol className="tp-do">{ask.steps.map((step, index) => <li key={index}><span>{step.text}</span>{step.command && <Command text={step.command} />}</li>)}</ol> : null}
    {ask.then?.length ? <div className="tp-then"><small>이어서 하는 일</small><div>{ask.then.map((item, index) => <span key={index}>{item}</span>)}</div></div> : null}
  </>;
  const more = (ask.detail || ask.note) && <details className="tp-dec-more"><summary>{ask.detail ? '배경 더 보기' : '참고'}</summary><div className="tp-dec-md"><Markdown text={ask.detail ?? ask.note ?? ''} assistantReply /></div></details>;
  if (ask.kind === 'action') return <article className="tp-qcard tp-dec" data-t="ask" data-k="action">
    {head('내 할 일', `${waited(ask.at)} 기다려요`)}
    <h4 className="tp-dec-q">{ask.question}</h4>
    {body}
    {ask.detail ? more : ask.note ? <details className="tp-dec-more"><summary>참고</summary><div className="tp-dec-md"><Markdown text={ask.note} assistantReply /></div></details> : null}
    {/* A thing to do ends with a click, but it may not work out: the outcome is told in words, always. */}
    {allow && <Reply sendKey={settings.chatSendKey} draft={`a:${ask.id}`} label="결과가 다르거나 못 했다면" placeholder="안 됐거나 달랐던 것, 못 한 이유를 써 주세요" actions={[{ label: '문제 있어요', title: '했는데 문제가 있었다고 알려요', run: words => answer([`문제 있어요: ${words}`]) }, { label: '다른 말로 답하기', run: words => answer([words]) }]} />}
    {buttons(allow ? [{ label: '했어요', title: '문제 없이 끝냈다고 알리고 작업을 이어 가요', run: () => answer(['done']) }, ...(can('orch/ask/dismiss') ? [{ label: '닫기', run: dismiss }] : [])] : [], null)}{fold}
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
  const tail = <>{ask.multiple && allow && ask.options.length > 0 && <button type="button" className="tp-btn pri" disabled={!picked.length} onClick={() => { if (picked.length) answer(picked); }}>{picked.length ? `${picked.length}개 골라 보내기` : '골라 주세요'}</button>}{runnerLink}</>;
  // Always there beside the choices: the user's own words (a card without options is only this).
  const typed = allow && <Reply sendKey={settings.chatSendKey} draft={`a:${ask.id}`} label={ask.options.length ? '또는 직접 쓰기' : '답 쓰기'} placeholder="선택지에 없는 답도 여기에 쓰면 그대로 전달돼요" actions={[{ label: '이 답으로 보내기', kind: ask.options.length ? undefined : 'pri', run: words => answer([words]) }]} />;
  return <article className="tp-qcard tp-dec" data-t="ask">
    {head('내 결정', `${waited(ask.at)} 기다려요`)}
    <h4 className="tp-dec-q">{ask.question}</h4>
    {body}
    {rows}
    {more}
    {typed}
    <div className="tp-dec-acts">{tail}{laterBtn}</div>
    {fold}
  </article>;
});

// One line: its state as shape and word, the topic when it is shown outside its card, what it is, how long it waited, and a down arrow (it opens in place, as a
// fold in the 확인한 결과 list does; a right arrow would say it goes to another page). A decision, a problem and a new result are this same line.
function TurnLine({ board, inbox, turn, topicName, onOpen }: { board: Board; inbox: InboxApi; turn: Turn; topicName?: string; onOpen(): void }) {
  const ask = turn.ask ? inbox.asks.find(item => item.id === turn.ask) : undefined, approval = turn.approval ? inbox.approvals.find(item => item.approval.requestId === turn.approval) : undefined;
  const title = turn.t === 'review' ? turn.task?.title : turn.sub ? `${turn.sub.title}${turn.sub.line ? ` — ${turn.sub.line}` : ''}` : ask ? (ask.notice ? noticeText(ask.notice) : ask.question) : approval ? `${approvalName(approval.approval)}을(를) 실행해도 될까요?` : jobOf(board, turn);
  const when = turn.later ? '나중에' : turn.t === 'review' ? (turn.since ? ago(turn.since) : '') : waited(turn.since);
  // A result's line says how it came out and what is left for the user, so it can be cleared or picked out without opening it.
  const outcome = turn.t === 'review' && turn.task ? outcomeOf(board, turn.task) : '', counts = turn.t === 'review' && turn.task ? resultCounts(turn.task) : [];
  return <button type="button" className="tp-line" data-t={turn.done ? 'done' : turn.t} aria-expanded="false" title="누르면 이 자리에서 펼쳐져요" onClick={onOpen}>
    <Dot kind={DOT[turn.t]} /><span className="tp-line-tag">{turn.done ? '끝남' : TAG[turn.t]}</span>{topicName && <span className="tp-line-g">{topicName}</span>}<span className="tp-line-t">{title}{outcome && <span className="tp-line-o"> · {outcome}</span>}</span>
    {counts.map(word => <em key={word} className="tp-res-n" data-k={word.startsWith('못') ? 'gap' : word.endsWith('없음') ? 'none' : 'check'}>{word}</em>)}{when && <span className="tp-line-w">{when}</span>}<Icon name="chevronDown" size={12} />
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
