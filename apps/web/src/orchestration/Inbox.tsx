// What waits on the user (docs/ORCHESTRATOR.md, "확인 필요"): the approvals and tool questions of the orchestrator's runners, the questions asked with ask_user,
// an orchestrator's requests (a project that is not its own, a change of the standing rules, a chat to adopt), a task's wait for the user, and a notice of
// something ADE saw. This reads them from the server and answers them; the topic screens draw them as decision cards inside the card of their topic (Decisions.tsx).
// An approval goes to the runner's own chat (`chat/approve` with its project), an answer to the server, which hands it to whoever asked.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { Approval } from '../chat-model';
import type { Fact, Link, OrchState, Orchestrator } from './store';
import type { ChatAgent } from '../api';

type Agent = ChatAgent;
export type InboxApproval = { runner: { id: string; title: string; agent: Agent; projectId: string; chatId: string; root: string; cwd: string; taskId?: string; topicId?: string }; permissionMode: string; modes: string[]; approval: Approval };
export type InboxNotice = { type: 'outside' | 'claimed'; folder: string; files: string[]; count: number; holder?: string; orchestrator?: string };
// `task` is the title of the task a card is about; `taskId` and `topicId` say where it sits on the board (inbox.js placeOf).
export type InboxAsk = { id: string; kind?: 'question' | 'project' | 'chat' | 'notice' | 'action' | 'rule'; task?: string; taskId?: string; topicId?: string; rule?: { op: 'add' | 'edit' | 'remove'; id: string; text: string; before: string }; project?: string; chat?: { title: string; agent: Agent; status: string; lastRequest?: string }; notice?: InboxNotice; from: { kind: 'orchestrator' } | { kind: 'runner'; id: string; title: string; agent: Agent; root: string }; question: string; summary?: string; detail?: string; links?: Link[]; facts?: Fact[]; evidence?: { report: string; blocks: number[] }; steps?: { text: string; command?: string }[]; then?: string[]; note?: string; options: { label: string; description?: string; recommended?: boolean }[]; multiple: boolean; at: number };
// `queued`: questions that wait for a place among the cards (the server turns them into cards as places free up).
type InboxData = { approvals: InboxApproval[]; asks: InboxAsk[]; queued?: number };
const EMPTY: InboxData = { approvals: [], asks: [], queued: 0 };
const HIDDEN_MS = 30_000;

// The cards waiting on the user, read from the server and answered here. One reading serves every place that shows cards (the topics' cards, a topic's 내 차례 tab).
export function useInbox(orch: Orchestrator | undefined, state: OrchState | null, report: (cause: unknown) => void) {
  const [data, setData] = useState<InboxData>(EMPTY), turn = useRef(0), [readFor, setReadFor] = useState('');
  // Answered here: gone at once, and gone until the server itself no longer lists it. A reading that was asked before the answer reached the server (the board
  // changes every few seconds while runners work, and each change reads the cards again) still lists it, and must not bring the card back. A card the server
  // still lists long after (a word that never took effect) comes back: it is still waiting.
  const [gone, setGone] = useState<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    const mine = ++turn.current;
    if (!orch?.needs) { setData(EMPTY); setGone(previous => previous.size ? new Map() : previous); setReadFor(orch?.id ?? ''); return; }
    void api<InboxData>('orch/inbox', { id: orch.id }).then(next => { if (turn.current === mine) { setReadFor(orch.id); const approvals = next.approvals ?? [], asks = next.asks ?? [], listed = new Set([...approvals.map(item => item.approval.requestId), ...asks.map(item => item.id)]);
      setData({ approvals, asks, queued: next.queued ?? 0 }); setGone(previous => { const now = Date.now(), kept = [...previous].filter(([key, at]) => listed.has(key) && now - at < HIDDEN_MS); return kept.length === previous.size ? previous : new Map(kept); }); } }, cause => { if (turn.current === mine) report(cause); });
  }, [orch?.id, orch?.needs, state, report]);
  const hide = (key: string) => setGone(previous => new Map(previous).set(key, Date.now()));
  const back = (key: string, cause: unknown) => { setGone(previous => { const next = new Map(previous); next.delete(key); return next; }); report(cause); };
  const approvals = useMemo(() => data.approvals.filter(item => !gone.has(item.approval.requestId)), [data, gone]), asks = useMemo(() => data.asks.filter(item => !gone.has(item.id)), [data, gone]);
  // Folded to its one line by the user; a new card opens it again.
  // `ready`: the cards of the orchestrator in front have been read once (the screen opens its first card only then, not on a half list).
  return { approvals, asks, hide, back, count: approvals.length + asks.length, queued: data.queued ?? 0, ready: Boolean(orch) && readFor === orch?.id };
}
export type InboxApi = ReturnType<typeof useInbox>;

// The runner a card comes from (null: the orchestrator's own question or a notice about the whole).
export const cardRunner = (entry: { ask?: InboxAsk; approval?: InboxApproval }) => entry.approval?.runner.id ?? (entry.ask?.from.kind === 'runner' ? entry.ask.from.id : null);
