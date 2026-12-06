// Handing a chat to an orchestrator (docs/ORCHESTRATOR.md "채팅에서 넘기기"): a card at the end of the conversation, proposed by ADE (state.orchSuggest)
// or opened from the chat's header. It says why, the other chats of the project are ticked, and the user picks: hand them all over (then the
// orchestration mode shows) or keep working here (ADE's proposal does not come back to this chat).
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { OrchSuggest } from '../chat-model';
import { Icon } from '../Icon';
import './orchestration.css';

const why = (shown: OrchSuggest, manual: boolean) => manual ? '이 채팅을 오케스트레이터에게 넘길까요? 넘긴 뒤에도 이 탭에서 계속 볼 수 있어요.'
  : shown.reason === 'together' ? `이 프로젝트에서 채팅 ${shown.working ?? 3}개가 동시에 일하고 있어요. 오케스트레이터에게 모으면 나눠 맡기고 겹치는 파일을 조율해요.`
  : '이 채팅에서 서로 다른 일을 차례로 하고 있어요. 오케스트레이터에게 넘기면 이런 일을 동시에 나눠 맡아요.';

export const openOrchestration = (orchId: string) => dispatchEvent(new CustomEvent('ade:orch-open', { detail: orchId }));

type Props = { projectId: string; chatId: string; proposal?: OrchSuggest; manual: boolean; onClose(): void; report(cause: unknown): void };
export function SuggestCard({ projectId, chatId, proposal, manual, onClose, report }: Props) {
  // Opened by the user: the other chats are read now. Proposed by ADE: they came with it.
  const [shown, setShown] = useState<OrchSuggest | null>(manual ? null : proposal ?? null), [busy, setBusy] = useState(false);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set()), [picked, setPicked] = useState<string | null>(null); // picked: the user's own choice ('' a new orchestrator); null follows ADE's
  const offered = manual ? '' : JSON.stringify(proposal ?? null); // the chat's state is published often: only a changed proposal counts
  useEffect(() => { if (!manual) setShown(proposal ?? null); }, [offered]);
  useEffect(() => {
    if (!manual) return;
    let live = true;
    void api<OrchSuggest>('orch/promote/preview', { projectId, chatId }).then(next => { if (live) setShown(next); }, cause => { if (live) { report(cause); onClose(); } });
    return () => { live = false; };
  }, [manual, projectId, chatId]);
  // Opened from the header, the card may sit below what the user reads: it comes into view once.
  const card = useRef<HTMLElement>(null), seen = Boolean(shown);
  useEffect(() => { if (manual && seen) card.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [manual, seen]);
  if (!shown) return null;
  const close = () => { if (!manual) void api('orch/suggest/dismiss', { projectId, chatId }).catch(report); onClose(); };
  const target = picked ?? shown.orchId ?? '', targetTitle = shown.orchestrators?.find(item => item.id === target)?.title ?? shown.orchTitle;
  const hand = () => {
    setBusy(true);
    const attach = shown.candidates.map(item => item.chatId).filter(id => !off.has(id));
    void api<{ orchId: string }>('orch/promote', { projectId, chatId, attach, ...(target && { orchId: target }) })
      .then(done => { onClose(); openOrchestration(done.orchId); }, report).finally(() => setBusy(false));
  };
  return <section ref={card} className="orch-suggest" aria-label="오케스트레이터로 넘기기" aria-busy={busy || undefined}>
    <p className="orch-suggest-text"><Icon name="hub" size={14} /><span>{why(shown, manual)}</span></p>
    {shown.candidates.length > 0 && <div className="orch-suggest-chats" role="group" aria-label="같이 넘길 채팅">
      <span className="orch-suggest-caption">같이 넘길 채팅</span>
      {shown.candidates.map(item => <label key={item.chatId} className="orch-suggest-chip" data-working={item.status === 'working' || undefined}>
        <input type="checkbox" checked={!off.has(item.chatId)} onChange={event => setOff(previous => { const next = new Set(previous); if (event.target.checked) next.delete(item.chatId); else next.add(item.chatId); return next; })} />
        {item.status === 'working' && <i className="orch-dot" aria-hidden="true" />}<span>{item.title}</span>
      </label>)}
    </div>}
    {(shown.orchestrators?.length ?? 0) > 0 && <label className="orch-suggest-pick"><span className="orch-suggest-caption">보낼 곳</span>
      <select value={target} disabled={busy} onChange={event => setPicked(event.target.value)} aria-label="보낼 오케스트레이터">
        <option value="">새 오케스트레이터</option>
        {shown.orchestrators!.map(item => <option key={item.id} value={item.id}>{item.title}{item.here ? '' : ' (프로젝트 추가)'}</option>)}
      </select></label>}
    <div className="orch-suggest-actions">
      <button type="button" disabled={busy} onClick={close}>{manual ? '취소' : '직접 할게요'}</button>
      <button type="button" className="primary" disabled={busy} onClick={hand}>{target ? `${targetTitle ?? '오케스트레이터'}에 넘기기` : '새 오케스트레이터로 넘기기'}</button>
    </div>
  </section>;
}
