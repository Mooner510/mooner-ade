// Handing a chat to an orchestrator (docs/ORCHESTRATOR.md "채팅에서 넘기기"): a card at the end of the conversation, opened only by the user from the
// chat's header (ADE never proposes it). The other chats of the project are ticked, and the user hands them over (then the orchestration mode shows) or cancels.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { OrchSuggest } from '../chat-model';
import { Icon } from '../Icon';
import './orchestration.css';


export const openOrchestration = (orchId: string) => dispatchEvent(new CustomEvent('ade:orch-open', { detail: orchId }));

type Props = { projectId: string; chatId: string; onClose(): void; report(cause: unknown): void };
export function SuggestCard({ projectId, chatId, onClose, report }: Props) {
  // The other chats of the project are read when the card opens.
  const [shown, setShown] = useState<OrchSuggest | null>(null), [busy, setBusy] = useState(false);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set()), [picked, setPicked] = useState<string | null>(null); // picked: the user's own choice ('' a new orchestrator); null follows the default
  useEffect(() => {
    let live = true;
    void api<OrchSuggest>('orch/promote/preview', { projectId, chatId }).then(next => { if (live) setShown(next); }, cause => { if (live) { report(cause); onClose(); } });
    return () => { live = false; };
  }, [projectId, chatId]);
  // The card may sit below what the user reads: it comes into view once.
  const card = useRef<HTMLElement>(null), seen = Boolean(shown);
  useEffect(() => { if (seen) card.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [seen]);
  if (!shown) return null;
  const target = picked ?? shown.orchId ?? '', targetTitle = shown.orchestrators?.find(item => item.id === target)?.title ?? shown.orchTitle;
  const hand = () => {
    setBusy(true);
    const attach = shown.candidates.map(item => item.chatId).filter(id => !off.has(id));
    void api<{ orchId: string }>('orch/promote', { projectId, chatId, attach, ...(target && { orchId: target }) })
      .then(done => { onClose(); openOrchestration(done.orchId); }, report).finally(() => setBusy(false));
  };
  return <section ref={card} className="orch-suggest" aria-label="오케스트레이터로 넘기기" aria-busy={busy || undefined}>
    <p className="orch-suggest-text"><Icon name="hub" size={14} /><span>이 채팅을 오케스트레이터에게 넘길까요? 넘긴 뒤에도 이 탭에서 계속 볼 수 있어요.</span></p>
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
      <button type="button" disabled={busy} onClick={onClose}>취소</button>
      <button type="button" className="primary" disabled={busy} onClick={hand}>{target ? `${targetTitle ?? '오케스트레이터'}에 넘기기` : '새 오케스트레이터로 넘기기'}</button>
    </div>
  </section>;
}
