// What waits on the user (docs/ORCHESTRATOR.md, "확인 필요"): the approvals and tool questions of the orchestrator's runners, and the questions asked
// with ask_user, as the same cards a chat shows (ApprovalCard, QuestionCard). The user answers here without opening a runner's conversation:
// an approval goes to the runner's own chat (`chat/approve` with its project), an ask_user answer to the server, which hands it to whoever asked.
// More cards share the list: an orchestrator's request to use a project that is not its own (allowed or refused here), its proposal to change the
// user's standing rules (applied or refused here; taking an applied one back is in the settings, Rules.tsx), and a notice of something ADE saw
// (a runner changed files outside the projects or in another runner's claim), which is only read and closed.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { api, basename } from '../api';
import { can } from '../transport';
import { ApprovalCard, CwdContext } from '../ChatPane';
import { QuestionCard } from '../QuestionCard';
import type { Approval, ChatQuestion } from '../chat-model';
import type { Settings } from '../Editor';
import { Icon } from '../Icon';
import { LTR } from './digest';
import { usePresence } from './motion';
import type { OrchState, Orchestrator } from './store';
import type { ChatAgent } from '../api';

type Agent = ChatAgent;
export type InboxApproval = { runner: { id: string; title: string; agent: Agent; projectId: string; chatId: string; root: string; cwd: string }; permissionMode: string; modes: string[]; approval: Approval };
export type InboxNotice = { type: 'outside' | 'claimed'; folder: string; files: string[]; count: number; holder?: string; orchestrator?: string };
export type InboxAsk = { id: string; kind?: 'question' | 'project' | 'chat' | 'notice' | 'action' | 'rule'; task?: string; rule?: { op: 'add' | 'edit' | 'remove'; id: string; text: string; before: string }; project?: string; chat?: { title: string; agent: Agent; status: string }; notice?: InboxNotice; from: { kind: 'orchestrator' } | { kind: 'runner'; id: string; title: string; agent: Agent; root: string }; question: string; detail?: string; options: { label: string; description?: string }[]; multiple: boolean; at: number };
// `queued`: questions that wait for a place among the cards (the server turns them into cards as places free up).
type InboxData = { approvals: InboxApproval[]; asks: InboxAsk[]; queued?: number };
type Entry = { key: string; ask?: InboxAsk; approval?: InboxApproval };
const entryKey = (entry: Entry) => entry.key;
const EMPTY: InboxData = { approvals: [], asks: [], queued: 0 };
const folder = (root: string) => basename(root);

// One question as the card reads it. An option's id is its label: what the user picked reaches the agent as the words they saw.
const noticeText = (notice: InboxNotice) => notice.type === 'outside' ? `프로젝트 밖의 폴더에서 파일 ${notice.count}개를 바꿨습니다.`
  : `다른 러너${notice.holder ? `(${notice.orchestrator ? `${notice.orchestrator}, ` : ''}${notice.holder})` : ''}가 선점한 파일 ${notice.count}개를 바꿨습니다.`;
const asQuestions = (ask: InboxAsk): ChatQuestion[] => [{ id: 'answer', prompt: ask.question, allowOther: true, ...(ask.multiple && { allowMultiple: true }), ...(ask.options.length && { options: ask.options.map(option => ({ id: option.label, label: option.label, ...(option.description && { description: option.description }) })) }) }];

// `state`: the orchestration state as last read; the server says when it is stale (`orch/changed`), and the cards are read again with it.
export const Inbox = memo(function Inbox({ orch, state, settings, report, onRunner }: { orch: Orchestrator; state: OrchState | null; settings: Settings; report(cause: unknown): void; onRunner?(id: string): void }) {
  const [data, setData] = useState<InboxData>(EMPTY), turn = useRef(0);
  // Answered here: gone at once, before the server's own word arrives.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const mine = ++turn.current;
    if (!orch.needs) { setData(EMPTY); setGone(new Set()); return; }
    void api<InboxData>('orch/inbox', { id: orch.id }).then(next => { if (turn.current === mine) { setData({ approvals: next.approvals ?? [], asks: next.asks ?? [], queued: next.queued ?? 0 }); setGone(new Set()); } }, cause => { if (turn.current === mine) report(cause); });
  }, [orch.id, orch.needs, state, report]);
  const hide = (key: string) => setGone(previous => new Set([...previous, key]));
  const back = (key: string, cause: unknown) => { setGone(previous => { const next = new Set(previous); next.delete(key); return next; }); report(cause); };
  const approvals = useMemo(() => data.approvals.filter(item => !gone.has(item.approval.requestId)), [data, gone]), asks = useMemo(() => data.asks.filter(item => !gone.has(item.id)), [data, gone]);
  // Folded to its one line by the user; a new card opens it again.
  const count = approvals.length + asks.length, [folded, setFolded] = useState(false), seen = useRef(count);
  useEffect(() => { if (count > seen.current) setFolded(false); seen.current = count; }, [count]);
  // One list for both kinds, so an answered card fades where it was (motion.ts) instead of vanishing, and the list itself fades out after the last.
  const entries = useMemo<Entry[]>(() => [...asks.map(ask => ({ key: ask.id, ask })), ...approvals.map(item => ({ key: item.approval.requestId, approval: item }))], [asks, approvals]);
  const cards = usePresence(entries, entryKey);
  if (!cards.length) return null;
  // The runner's own conversation, read beside the card (RunnerDrawer.tsx).
  const open = (id: string) => onRunner && <button type="button" className="orch-need-open" onClick={() => onRunner(id)}>대화 보기</button>;

  return <section className="orch-inbox" aria-label="확인 필요" data-folded={folded || undefined}>
    <header><button type="button" aria-expanded={!folded} title={folded ? '펼치기' : '접기'} onClick={() => setFolded(value => !value)}><Icon name="bell" size={14} /><strong>확인 필요</strong><em className="mode-count">{count}</em><Icon name={folded ? 'chevronRight' : 'chevronDown'} size={13} /></button>{!!data.queued && <span className="orch-queued">대기 중인 질문 {data.queued}건</span>}</header>
    <div className="orch-needs-fold" data-folded={folded || undefined} inert={folded || undefined}><div className="orch-needs">
      {cards.map(({ item, key: cardKey, leaving }) => { const ask = item.ask; if (!ask) return null; const fade = leaving || undefined; return ask.kind === 'notice' && ask.notice ? <article key={cardKey} data-leaving={fade} inert={fade} className="orch-need" data-kind="notice" data-agent={ask.from.kind === 'runner' ? ask.from.agent : orch.agent}>
        {ask.from.kind === 'runner' && <p className="orch-need-from"><b>{ask.from.title || '러너'}</b><span>{folder(ask.from.root)}</span></p>}
        <div className="orch-notice" role="group" aria-label="알림">
          <p><Icon name="alert" size={14} />{noticeText(ask.notice)}</p>
          <code title={ask.notice.folder}>{ask.notice.folder}</code>
          <ul>{ask.notice.files.map(file => <li key={file}>{file}</li>)}{ask.notice.count > ask.notice.files.length && <li>외 {ask.notice.count - ask.notice.files.length}개</li>}</ul>
          <div className="orch-actions">
            {ask.from.kind === 'runner' && onRunner && <button type="button" className="secondary" onClick={() => { if (ask.from.kind === 'runner') onRunner(ask.from.id); }}>대화 보기</button>}
            {can('orch/ask/dismiss') && <button type="button" className="primary" onClick={() => { hide(ask.id); void api('orch/ask/dismiss', { id: orch.id, ask: ask.id }).catch(cause => back(ask.id, cause)); }}>확인</button>}
          </div>
        </div>
      </article> : ask.kind === 'project' ? <article key={cardKey} data-leaving={fade} inert={fade} className="orch-need" data-kind="project" data-agent={orch.agent}>
        <div className="orch-notice orch-project-ask" role="group" aria-label="프로젝트 추가 요청">
          <p><Icon name="folderPlus" size={14} /><span>오케스트레이터가 <b>{basename(ask.project ?? '')}</b> 프로젝트에서도 일하려고 해요</span></p>
          <code title={ask.project}>{LTR + (ask.project ?? '')}</code>
          {ask.question && <p className="orch-need-detail">{ask.question}</p>}
          {can('orch/ask/answer') && <div className="orch-actions">
            <span className="spacer" />
            <button type="button" className="secondary" onClick={() => { hide(ask.id); void api('orch/ask/answer', { id: orch.id, ask: ask.id, answer: ['deny'] }).catch(cause => back(ask.id, cause)); }}>거절</button>
            <button type="button" className="primary" title="이 폴더를 오케스트레이터의 프로젝트에 넣습니다" onClick={() => { hide(ask.id); void api('orch/ask/answer', { id: orch.id, ask: ask.id, answer: ['allow'] }).catch(cause => back(ask.id, cause)); }}>허용</button>
          </div>}
        </div>
      </article> : ask.kind === 'rule' && ask.rule ? <article key={cardKey} data-leaving={fade} inert={fade} className="orch-need" data-kind="project" data-agent={orch.agent}>
        <div className="orch-notice orch-project-ask" role="group" aria-label="규칙 변경 제안">
          <p><Icon name="book" size={14} /><span>오케스트레이터가 규칙을 {ask.rule.op === 'add' ? '추가' : ask.rule.op === 'edit' ? '바꾸' : '지우'}려고 해요</span></p>
          <div className="orch-rule-diff">
            {ask.rule.op !== 'add' && <p data-old={ask.rule.op === 'edit' || undefined}>{ask.rule.before || '(이미 없는 규칙)'}</p>}
            {ask.rule.op !== 'remove' && <p>{ask.rule.text}</p>}
          </div>
          {ask.question && <p className="orch-need-detail">{ask.question}</p>}
          <p className="orch-need-detail">반영하면 모든 오케스트레이터가 따릅니다. 설정의 오케스트레이션에서 되돌릴 수 있어요.</p>
          {can('orch/ask/answer') && <div className="orch-actions">
            <span className="spacer" />
            <button type="button" className="secondary" onClick={() => { hide(ask.id); void api('orch/ask/answer', { id: orch.id, ask: ask.id, answer: ['deny'] }).catch(cause => back(ask.id, cause)); }}>거절</button>
            <button type="button" className="primary" onClick={() => { hide(ask.id); void api('orch/ask/answer', { id: orch.id, ask: ask.id, answer: ['allow'] }).catch(cause => back(ask.id, cause)); }}>반영</button>
          </div>}
        </div>
      </article> : ask.kind === 'chat' ? <article key={cardKey} data-leaving={fade} inert={fade} className="orch-need" data-kind="project" data-agent={ask.chat?.agent ?? orch.agent}>
        <div className="orch-notice orch-project-ask" role="group" aria-label="채팅 가져오기 요청">
          <p><Icon name="hub" size={14} /><span>오케스트레이터가 <b>{ask.chat?.title || '채팅'}</b> 채팅을 가져와 지켜보려고 해요{ask.chat?.status === 'working' ? ' (지금 일하는 중)' : ''}</span></p>
          <code title={ask.project}>{LTR + (ask.project ?? '')}</code>
          {ask.question && <p className="orch-need-detail">{ask.question}</p>}
          {can('orch/ask/answer') && <div className="orch-actions">
            <span className="spacer" />
            <button type="button" className="secondary" onClick={() => { hide(ask.id); void api('orch/ask/answer', { id: orch.id, ask: ask.id, answer: ['deny'] }).catch(cause => back(ask.id, cause)); }}>거절</button>
            <button type="button" className="primary" title="이 채팅은 그 탭에서 계속 이어지고 오케스트레이터의 러너가 됩니다" onClick={() => { hide(ask.id); void api('orch/ask/answer', { id: orch.id, ask: ask.id, answer: ['allow'] }).catch(cause => back(ask.id, cause)); }}>가져오기</button>
          </div>}
        </div>
      </article> : ask.kind === 'action' ? <article key={cardKey} data-leaving={fade} inert={fade} className="orch-need" data-kind="project" data-agent={orch.agent}>
        <div className="orch-notice orch-project-ask" role="group" aria-label="직접 할 일">
          <p><Icon name="person" size={14} /><span>{ask.task && <b>{ask.task}</b>}{ask.question}</span></p>
          {can('orch/ask/answer') && <div className="orch-actions">
            <span className="spacer" />
            {can('orch/ask/dismiss') && <button type="button" className="secondary" onClick={() => { hide(ask.id); void api('orch/ask/dismiss', { id: orch.id, ask: ask.id }).catch(cause => back(ask.id, cause)); }}>닫기</button>}
            <button type="button" className="primary" title="끝냈다고 오케스트레이터에게 알리고 작업을 이어 갑니다" onClick={() => { hide(ask.id); void api('orch/ask/answer', { id: orch.id, ask: ask.id, answer: ['done'] }).catch(cause => back(ask.id, cause)); }}>했어요</button>
          </div>}
        </div>
      </article> : <article key={cardKey} data-leaving={fade} inert={fade} className="orch-need" data-kind="ask" data-agent={ask.from.kind === 'runner' ? ask.from.agent : orch.agent}>
        {ask.from.kind === 'runner' && <p className="orch-need-from"><b>{ask.from.title || '러너'}</b><span>{folder(ask.from.root)}</span>{open(ask.from.id)}</p>}
        {ask.task && ask.from.kind !== 'runner' && <p className="orch-need-from"><b>{ask.task}</b></p>}
        {ask.detail && <p className="orch-need-detail">{ask.detail}</p>}
        <QuestionCard questions={asQuestions(ask)} onAnswer={(allow, _always, answers) => {
          hide(ask.id);
          void (allow ? api('orch/ask/answer', { id: orch.id, ask: ask.id, answer: answers?.answer ?? [] }) : api('orch/ask/dismiss', { id: orch.id, ask: ask.id })).catch(cause => back(ask.id, cause));
        }} />
      </article>; })}
      {cards.map(({ item, key: cardKey, leaving }) => {
        if (!item.approval) return null;
        const { runner, approval, modes, permissionMode } = item.approval, fade = leaving || undefined;
        const to = { projectId: runner.projectId, id: runner.chatId }, key = approval.requestId;
        return <article key={cardKey} data-leaving={fade} inert={fade} className="orch-need" data-kind="approval" data-agent={runner.agent}>
          <p className="orch-need-from"><b>{runner.title || '러너'}</b><span>{folder(runner.root)}</span>{open(runner.id)}</p>
          <CwdContext.Provider value={runner.cwd}>
            <ApprovalCard approval={approval} modes={modes} settings={settings} claude={runner.agent === 'claude'}
              autoMode={modes.includes('auto') && permissionMode !== 'auto' ? runner.agent === 'claude' ? 'now' : runner.agent === 'codex' ? 'nextTurn' : undefined : undefined}
              onAnswer={(allow, always, answers, extra) => { hide(key); void api('chat/approve', { ...to, requestId: key, allow, always, answers, ...extra }).catch(cause => back(key, cause)); }}
              onInterrupt={() => { hide(key); void api('chat/interrupt', to).catch(cause => back(key, cause)); }} />
          </CwdContext.Provider>
        </article>;
      })}
    </div></div>
  </section>;
});
