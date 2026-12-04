// Handing a chat to an orchestrator (docs/ORCHESTRATOR.md "채팅에서 넘기기"): a card above the chat's composer, proposed by ADE (state.orchSuggest)
// or opened from the chat's header. The other chats of the project are ticked, one click hands them all over and shows the orchestration mode.
import { useEffect, useState } from 'react';
import { api } from '../api';
import type { OrchSuggest } from '../chat-model';
import { Icon, IconButton } from '../Icon';
import './orchestration.css';

export const openOrchestration = (orchId: string) => dispatchEvent(new CustomEvent('ade:orch-open', { detail: orchId }));

type Props = { projectId: string; chatId: string; proposal?: OrchSuggest; manual: boolean; onClose(): void; report(cause: unknown): void };
export function SuggestCard({ projectId, chatId, proposal, manual, onClose, report }: Props) {
  // Opened by the user: the other chats are read now. Proposed by ADE: they came with it.
  const [shown, setShown] = useState<OrchSuggest | null>(manual ? null : proposal ?? null), [busy, setBusy] = useState(false);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const offered = manual ? '' : JSON.stringify(proposal ?? null); // the chat's state is published often: only a changed proposal counts
  useEffect(() => { if (!manual) setShown(proposal ?? null); }, [offered]);
  useEffect(() => {
    if (!manual) return;
    let live = true;
    void api<OrchSuggest>('orch/promote/preview', { projectId, chatId }).then(next => { if (live) setShown(next); }, cause => { if (live) { report(cause); onClose(); } });
    return () => { live = false; };
  }, [manual, projectId, chatId]);
  if (!shown) return null;
  const close = () => { if (!manual) void api('orch/suggest/dismiss', { projectId, chatId }).catch(report); onClose(); };
  const hand = () => {
    setBusy(true);
    const attach = shown.candidates.map(item => item.chatId).filter(id => !off.has(id));
    void api<{ orchId: string }>('orch/promote', { projectId, chatId, attach, ...(shown.orchId && { orchId: shown.orchId }) })
      .then(done => { onClose(); openOrchestration(done.orchId); }, report).finally(() => setBusy(false));
  };
  return <section className="orch-suggest" aria-label="오케스트레이터로 넘기기" aria-busy={busy || undefined}>
    <header><Icon name="hub" size={14} /><strong>{shown.orchTitle ? `${shown.orchTitle}에 넘기기` : '오케스트레이터로 넘기기'}</strong><IconButton icon="x" label="닫기" onClick={close} /></header>
    {!manual && shown.why && <p className="orch-suggest-why">{shown.why.kind === 'parallel'
      ? `채팅 ${shown.why.count}개가 동시에 일하고 있어요. 넘기면 한 화면에서 나눠 맡기고 겹치는 파일을 조율해요`
      : `이 채팅이 서로 다른 일 ${shown.why.count}가지를 차례로 했어요. 넘기면 이런 일을 동시에 나눠 맡아요`}</p>}
    <div className="orch-suggest-body">
    {shown.candidates.length > 0 && <div className="orch-suggest-chats" role="group" aria-label="같이 넘길 채팅">
      {shown.candidates.map(item => <label key={item.chatId} className="orch-suggest-chip" data-working={item.status === 'working' || undefined}>
        <input type="checkbox" checked={!off.has(item.chatId)} onChange={event => setOff(previous => { const next = new Set(previous); if (event.target.checked) next.delete(item.chatId); else next.add(item.chatId); return next; })} />
        {item.status === 'working' && <i className="orch-dot" aria-hidden="true" />}<span>{item.title}</span>
      </label>)}
    </div>}
    <div className="orch-suggest-actions"><button type="button" className="primary" disabled={busy} onClick={hand}>넘기기</button></div>
    </div>
  </section>;
}
