// What waits on the user (docs/ORCHESTRATOR.md, "확인 필요"): the approvals and tool questions of the orchestrator's runners, and the questions asked
// with ask_user, as the same cards a chat shows (ApprovalCard, QuestionCard). The user answers here without opening a runner's conversation:
// an approval goes to the runner's own chat (`chat/approve` with its project), an ask_user answer to the server, which hands it to whoever asked.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { api, basename } from '../api';
import { ApprovalCard, CwdContext } from '../ChatPane';
import { QuestionCard } from '../QuestionCard';
import type { Approval, ChatQuestion } from '../chat-model';
import type { Settings } from '../Editor';
import { Icon } from '../Icon';
import type { OrchState, Orchestrator } from './store';

type Agent = 'claude' | 'codex' | 'cursor';
export type InboxApproval = { runner: { id: string; title: string; agent: Agent; projectId: string; chatId: string; root: string; cwd: string }; permissionMode: string; modes: string[]; approval: Approval };
export type InboxAsk = { id: string; from: { kind: 'orchestrator' } | { kind: 'runner'; id: string; title: string; agent: Agent; root: string }; question: string; detail?: string; options: { label: string; description?: string }[]; multiple: boolean; at: number };
type InboxData = { approvals: InboxApproval[]; asks: InboxAsk[] };
const EMPTY: InboxData = { approvals: [], asks: [] };
const folder = (root: string) => basename(root);

// One question as the card reads it. An option's id is its label: what the user picked reaches the agent as the words they saw.
const asQuestions = (ask: InboxAsk): ChatQuestion[] => [{ id: 'answer', prompt: ask.question, allowOther: true, ...(ask.multiple && { allowMultiple: true }), ...(ask.options.length && { options: ask.options.map(option => ({ id: option.label, label: option.label, ...(option.description && { description: option.description }) })) }) }];

// `state`: the orchestration state as last read; the server says when it is stale (`orch/changed`), and the cards are read again with it.
export const Inbox = memo(function Inbox({ orch, state, settings, report }: { orch: Orchestrator; state: OrchState | null; settings: Settings; report(cause: unknown): void }) {
  const [data, setData] = useState<InboxData>(EMPTY), turn = useRef(0);
  // Answered here: gone at once, before the server's own word arrives.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const mine = ++turn.current;
    if (!orch.needs) { setData(EMPTY); setGone(new Set()); return; }
    void api<InboxData>('orch/inbox', { id: orch.id }).then(next => { if (turn.current === mine) { setData({ approvals: next.approvals ?? [], asks: next.asks ?? [] }); setGone(new Set()); } }, cause => { if (turn.current === mine) report(cause); });
  }, [orch.id, orch.needs, state, report]);
  const hide = (key: string) => setGone(previous => new Set([...previous, key]));
  const back = (key: string, cause: unknown) => { setGone(previous => { const next = new Set(previous); next.delete(key); return next; }); report(cause); };
  const approvals = useMemo(() => data.approvals.filter(item => !gone.has(item.approval.requestId)), [data, gone]), asks = useMemo(() => data.asks.filter(item => !gone.has(item.id)), [data, gone]);
  if (!approvals.length && !asks.length) return null;

  return <section className="orch-inbox" aria-label="확인 필요">
    <header><Icon name="bell" size={14} /><strong>확인 필요</strong><em className="mode-count">{approvals.length + asks.length}</em></header>
    <div className="orch-needs">
      {asks.map(ask => <article key={ask.id} className="orch-need" data-kind="ask" data-agent={ask.from.kind === 'runner' ? ask.from.agent : orch.agent}>
        {ask.from.kind === 'runner' && <p className="orch-need-from"><b>{ask.from.title || '러너'}</b><span>{folder(ask.from.root)}</span></p>}
        {ask.detail && <p className="orch-need-detail">{ask.detail}</p>}
        <QuestionCard questions={asQuestions(ask)} onAnswer={(allow, _always, answers) => {
          hide(ask.id);
          void (allow ? api('orch/ask/answer', { id: orch.id, ask: ask.id, answer: answers?.answer ?? [] }) : api('orch/ask/dismiss', { id: orch.id, ask: ask.id })).catch(cause => back(ask.id, cause));
        }} />
      </article>)}
      {approvals.map(({ runner, approval, modes, permissionMode }) => {
        const to = { projectId: runner.projectId, id: runner.chatId }, key = approval.requestId;
        return <article key={key} className="orch-need" data-kind="approval" data-agent={runner.agent}>
          <p className="orch-need-from"><b>{runner.title || '러너'}</b><span>{folder(runner.root)}</span></p>
          <CwdContext.Provider value={runner.cwd}>
            <ApprovalCard approval={approval} modes={modes} settings={settings} claude={runner.agent === 'claude'}
              autoMode={modes.includes('auto') && permissionMode !== 'auto' ? runner.agent === 'claude' ? 'now' : runner.agent === 'codex' ? 'nextTurn' : undefined : undefined}
              onAnswer={(allow, always, answers, extra) => { hide(key); void api('chat/approve', { ...to, requestId: key, allow, always, answers, ...extra }).catch(cause => back(key, cause)); }}
              onInterrupt={() => { hide(key); void api('chat/interrupt', to).catch(cause => back(key, cause)); }} />
          </CwdContext.Provider>
        </article>;
      })}
    </div>
  </section>;
});
