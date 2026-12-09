// The orchestrator's dock at the bottom of the screen (7차 시안 입력 영역): the board ends above it and nothing of it covers the board.
// Only the composer and the status line are drawn. The composer and most of the status line are the orchestrator's own chat (ChatPane `orchDock`);
// this file adds the status line's first chip (what waits on the user, the runners), its cost chip and the conversation button, the chips with a
// modeless window (시안 52~57, 65), and the toast after a send (시안 69). The conversation itself opens in a sheet (OrchestrationView).
import { memo, useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { api } from '../api';
import { can } from '../transport';
import { displayCost, displayModel, type ChatState, type OrchGroup } from '../chat-model';
import { costKinds, costSplit, type CostKind } from '../cost-split';
import { Icon } from '../Icon';
import { placePopover } from '../popover-place';
import { subscribeUsageChanges } from '../Usage';
import type { OrchLast, OrchRoute } from '../chat-last';
import { accountRunners, accountUse, runnerCounts, type OrchUsage } from './status-model';
import type { Board, Orchestrator } from './store';
import type { Topic } from './topics';

// ---- a chip that opens a modeless window above itself: Esc or a click outside closes it, the composer stays usable ----
type PopChipProps = { title: string; width: number; className?: string; buttonClass?: string; align?: 'left' | 'right'; label: string; chip: ReactNode; style?: CSSProperties; onClose?(): void; children(): ReactNode };
function PopChip({ title, width, className, buttonClass = 'stat orch-chip', align = 'left', label, chip, style, onClose, children }: PopChipProps) {
  const id = `orch-pop-${useId().replace(/:/g, '')}`, button = useRef<HTMLButtonElement>(null), [open, setOpen] = useState(false);
  return <>
    <button ref={button} type="button" className={`${buttonClass} ${className ?? ''}`} style={style} popoverTarget={id} aria-haspopup="dialog" aria-expanded={open} aria-label={label}>{chip}</button>
    <section id={id} popover="auto" className="orch-pop" role="dialog" aria-label={title} style={{ width: `min(${width}px, calc(100vw - 16px))` }}
      onToggle={event => { const now = (event as unknown as { newState: string }).newState === 'open'; setOpen(now); if (now && button.current) placePopover(event.currentTarget, button.current, { align, gap: 6 }); if (!now) onClose?.(); }}>
      <header><h3>{title}</h3><button type="button" className="orch-pop-x" aria-label="닫기" onClick={event => (event.currentTarget.closest('[popover]') as HTMLElement | null)?.hidePopover()}><Icon name="x" size={14} /></button></header>
      {open && <div className="orch-pop-body">{children()}</div>}
    </section>
  </>;
}

// ---- 65: what waits on the user and the runners, first on the line ----
// The accounts and how many runners each carries: read when the window opens and when a provider reports new limits.
export function useOrchUsage(orchId: string, active: boolean) {
  const [usage, setUsage] = useState<OrchUsage | null>(null), latest = useRef(0);
  const load = useCallback(() => { const request = ++latest.current; api<OrchUsage>('orch/usage', { id: orchId }).then(value => { if (request === latest.current) setUsage(value); }, () => {}); }, [orchId]);
  useEffect(() => { if (!active) return; load(); return subscribeUsageChanges(() => { if (!document.hidden) load(); }); }, [load, active]);
  return usage;
}
type RunProps = { orch: Orchestrator; board: Board | null; topics: Topic[]; asks: number; max: number; active: boolean; onOpen(id: string, tab?: string): void };
export const RunChip = memo(function RunChip({ orch, board, topics, asks, max, active, onOpen }: RunProps) {
  const counts = runnerCounts(board, max), need = asks, usage = useOrchUsage(orch.id, active);
  const first = topics.find(topic => topic.asks > 0);
  const chip = <>{need ? <><i className="orch-sdot ask" aria-hidden="true" /><b>내 결정 {asks}</b></> : <><i className="orch-sdot work" aria-hidden="true" /><span>{counts.working ? '진행 중' : '쉬는 중'}</span></>}<span className="orch-chip-sub">러너 {counts.working}/{max}</span></>;
  return <PopChip title="러너" width={340} className="orch-chip-run" label={`일하는 러너 ${counts.working}/${max}${need ? `, 확인 필요 ${need}` : ''}, 자세히`} chip={chip}>{() => {
    const accounts = usage?.accounts ?? [], use = accountUse(accounts, board), shown = accounts.filter(account => accountRunners(use, account) > 0);
    return <>
      <ul className="orch-kv">
        <li><span>일하는 중</span><b>{counts.working} / {max}</b></li>
        <li><span>내 결정을 기다림</span><b>{counts.asking}</b></li>
        <li><span>대기 중</span><b>{counts.waiting}</b></li>
        <li><span className={need ? 'orch-warn' : undefined}>확인 필요</span><b>{need}</b></li>
      </ul>
      {counts.held >= max && counts.working < max && <p className="orch-pop-note">대기 중인 러너도 한 자리씩 차지해서 새 러너는 자리가 날 때까지 기다려요. 일이 끝난 러너를 쉬게 하면 자리가 나요.</p>}
      {shown.length > 0 && <><h4 className="orch-pop-h">계정별 러너</h4><ul className="orch-kv">{shown.map(account => <li key={`${account.agent}:${account.account}`}><span>{account.name}</span><b>{accountRunners(use, account)}</b></li>)}</ul></>}
      {first && <button type="button" className="secondary orch-pop-go" onClick={event => { (event.currentTarget.closest('[popover]') as HTMLElement | null)?.hidePopover(); onOpen(first.id, 'turn'); }}>내 결정 보기</button>}
    </>;
  }}</PopChip>;
});

// ---- 53/54: the cost, first in weight on the line; its window splits it by who spent it, by topic, by model and by kind (an estimate) ----
// The cost by token kind over every model (each model priced on its own), or null when nothing was spent.
export function kindCosts(state: Pick<ChatState, 'group' | 'tokens' | 'costUsd' | 'model'>): Record<CostKind, number> | null {
  const parts = state.group ? state.group.models.map(row => costSplit(row.tokens, row.costUsd, row.model)) : [costSplit(state.tokens, state.costUsd, state.model)];
  const out: Record<CostKind, number> = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 };
  let any = false;
  for (const part of parts) if (part) { any = true; for (const [kind] of costKinds) out[kind] += part[kind]; }
  return any ? out : null;
}
// The rows of the "구분" table: the orchestrator's own chat, its runners, each topic's share under them, the total.
export function costRows(group: OrchGroup | undefined, own: number, topics: Pick<Topic, 'id' | 'title' | 'cost'>[]) {
  const total = group ? group.costUsd : own, mine = group ? group.ownCostUsd ?? 0 : own, runners = group ? group.runnersCostUsd ?? Math.max(0, total - mine) : 0;
  return { total, mine, runners, count: group?.runners ?? 0, topics: topics.filter(topic => topic.cost > 0).sort((a, b) => b.cost - a.cost) };
}
const modelName = (row: OrchGroup['models'][number]) => row.model ? displayModel(row.model, row.agent as ChatState['agent']) : `${row.agent} 기본 모델`;
// The last hour and a usual hour (orch/spend, read when the window opens): what the mockup says above "추정치". A device whose link has no such request
// (a remote one: the plugin API is frozen) says only that it is an estimate.
export type Spend = { lastHour: number; usual: number | null; hours: number };
export const spendWords = (spend: Spend | null) => spend ? { hour: `+${displayCost(spend.lastHour)}`, usual: spend.usual === null ? null : `평소 ${displayCost(spend.usual)} 안팎` } : null;
function SpendNote({ orchId }: { orchId: string }) {
  const [spend, setSpend] = useState<Spend | null>(null);
  useEffect(() => { if (!orchId || !can('orch/spend')) return; let live = true; api<Spend>('orch/spend', { id: orchId }).then(value => { if (live) setSpend(value); }, () => {}); return () => { live = false; }; }, [orchId]);
  const words = spendWords(spend);
  return <p className="orch-pop-note">{words && <>지난 1시간 <b className="num">{words.hour}</b>{words.usual && <> · {words.usual}</>}. </>}추정치라 청구서와 다를 수 있어요.</p>;
}
export function costChip(state: ChatState, topicsOf: () => Topic[], orchId = '') {
  const group = state.group, total = group ? group.costUsd : state.costUsd ?? 0;
  return <PopChip key="orch-cost" title="비용" width={400} className="orch-chip-cost" label={`비용 ${displayCost(total, state.liveCostUsd)}, 자세히`} chip={<><span className="orch-chip-k">비용</span> <b>{displayCost(total, state.liveCostUsd)}</b></>}>{() => {
    const rows = costRows(group, state.costUsd ?? 0, topicsOf()), kinds = kindCosts(state), sum = kinds ? costKinds.reduce((all, [kind]) => all + kinds[kind], 0) : 0;
    const models = (group?.models ?? []).filter(row => row.costUsd > 0).sort((a, b) => b.costUsd - a.costUsd);
    return <>
      <p className="orch-pop-big"><b>{displayCost(rows.total, state.liveCostUsd)}</b> <span>누적{group ? ` · 하위 러너 ${rows.count}개 포함` : ''}</span></p>
      <table className="orch-pt"><thead><tr><th scope="col">구분</th><th scope="col" className="r">비용</th></tr></thead><tbody>
        <tr><th scope="row">오케스트레이터 <small>{displayModel(state.model, state.agent)}</small></th><td className="r">{displayCost(rows.mine)}</td></tr>
        {group && <tr><th scope="row">러너 {rows.count}개</th><td className="r">{displayCost(rows.runners)}</td></tr>}
        {rows.topics.map(topic => <tr key={topic.id} className="sub"><th scope="row">「{topic.title}」</th><td className="r">{displayCost(topic.cost)}</td></tr>)}
        <tr className="tot"><th scope="row">합계</th><td className="r">{displayCost(rows.total, state.liveCostUsd)}</td></tr>
      </tbody></table>
      {models.length > 0 && <><h4 className="orch-pop-h">모델별</h4><table className="orch-pt"><thead><tr><th scope="col">모델</th><th scope="col" className="r">비용</th></tr></thead><tbody>
        {models.map(row => <tr key={`${row.agent}:${row.model}`}><th scope="row">{modelName(row)}</th><td className="r">{displayCost(row.costUsd)}</td></tr>)}
      </tbody></table></>}
      {kinds && sum > 0 && <><h4 className="orch-pop-h">비용 구성 <small>추정</small></h4><div className="orch-kinds">{costKinds.map(([kind, name]) => { const share = Math.round(kinds[kind] / sum * 100); return <div key={kind} className="orch-kind"><span>{name}</span><span className="orch-bar"><i style={{ width: `${share}%` }} /></span><span className="num">{displayCost(kinds[kind])} <small>({share}%)</small></span></div>; })}</div></>}
      <SpendNote orchId={orchId} />
    </>;
  }}</PopChip>;
}

// ---- 69: the toast after a send ----
// After a send a short notice shows what was sent and where the orchestrator took it (the topic of the runner it started or sent it to, found on the
// board), then goes by itself. The conversation is not on the screen: a button on the status line opens it.
// `known`: the topics there were at the send (a topic that was not is new); `mine`: the message is in the conversation.
export type Sent = { text: string; at: number; known: string[]; mine?: boolean; past?: boolean; answer?: string; routes?: OrchRoute[] };
// The receipt follows the conversation (each change of its last message, chat-last.ts `lastSaid`): the sent message shows up in it (`mine`), the
// orchestrator's answer and where it took it follow; another message of the user's ends that (`past`).
const flatWords = (text: string) => text.replace(/\s+/g, ' ').trim();
const sameWords = (sent: string, said: string) => flatWords(said).startsWith(flatWords(sent).slice(0, 30));
export function sentStep(sent: Sent, said: OrchLast): Sent {
  if (sent.past) return sent;
  if (said.from === 'me') {
    if (!sent.mine) return sameWords(sent.text, said.text) ? { ...sent, mine: true, routes: said.routes } : sent;
    if (!sameWords(sent.text, said.text)) return { ...sent, past: true };
  }
  if (!sent.mine) return sent;
  const answer = said.from === 'orch' ? said.text : sent.answer;
  return answer === sent.answer && JSON.stringify(said.routes ?? []) === JSON.stringify(sent.routes ?? []) ? sent : { ...sent, answer, routes: said.routes };
}
export type Receipt = { kind: 'wait' | 'ask' | 'to' | 'new'; topics: Pick<Topic, 'id' | 'title'>[] };
// The particle after a title: "으로" after a final consonant other than ㄹ, else "로" (the mockup's `ro`).
export function ro(title: string) {
  const code = title.replace(/[\s」』)\]…·.,!?]+$/, '').slice(-1).charCodeAt(0), coda = code >= 0xAC00 && code <= 0xD7A3 ? (code - 0xAC00) % 28 : 0;
  return coda === 0 || coda === 8 ? '로' : '으로';
}
const LOOSE = '~loose';
export function receiptOf(sent: Sent, topics: Pick<Topic, 'id' | 'title' | 'subs'>[], working: boolean): Receipt {
  const found: Pick<Topic, 'id' | 'title'>[] = [];
  for (const route of sent.routes ?? []) {
    const topic = topics.find(item => item.id !== LOOSE && item.subs.some(sub => (route.task && sub.task?.id === route.task) || (route.runner && sub.runners.some(runner => runner.id === route.runner))));
    if (topic && !found.some(item => item.id === topic.id)) found.push(topic);
  }
  if (found.length) return { kind: found.length === 1 && !sent.known.includes(found[0].id) ? 'new' : 'to', topics: found };
  // No runner took it: the orchestrator answered by itself, once its turn is over.
  return { kind: !sent.routes?.length && sent.answer && !working ? 'ask' : 'wait', topics: [] };
}
const titled = (topics: Receipt['topics']) => topics.map(topic => `「${topic.title}」`).join(', ');
// How long the toast stays: after the orchestrator has taken the message (it went somewhere, or answered by itself), then it goes; a send nothing answers goes after the cap.
export const TOAST_DONE_MS = 4000, TOAST_CAP_MS = 20000;
export const toastDone = (receipt: Receipt, working: boolean) => receipt.kind === 'to' || receipt.kind === 'new' || (receipt.kind === 'ask' && !working);
type ToastProps = { sent: Sent | null; working: boolean; topics: Topic[]; onGone(): void };
export const SentToast = memo(function SentToast({ sent, working, topics, onGone }: ToastProps) {
  const receipt = sent ? receiptOf(sent, topics, working) : null, done = receipt ? toastDone(receipt, working) : false, at = sent?.at ?? 0;
  const gone = useRef(onGone); gone.current = onGone;
  useEffect(() => {
    if (!sent) return;
    const timer = window.setTimeout(() => gone.current(), done ? TOAST_DONE_MS : Math.max(0, TOAST_CAP_MS - (Date.now() - at)));
    return () => window.clearTimeout(timer);
  }, [sent === null, at, done]);
  if (!sent || !receipt) return null;
  const text = flatWords(sent.text), cut = text.length > 40 ? `${text.slice(0, 40)}…` : text, names = titled(receipt.topics), end = receipt.topics.at(-1)?.title ?? '';
  const to = receipt.kind === 'ask' ? <>오케스트레이터가 바로 답했어요</>
    : receipt.kind === 'new' ? <><b>→ 새 작업 {names}</b>{ro(end)} 시작했어요</>
    : receipt.kind === 'to' ? <><b>→ {names}</b>에 이어서 맡겼어요</>
    : working ? <>처리 중… 맞는 작업에 나누는 중이에요</> : <>처리 중… 오케스트레이터에게 보냈어요</>;
  return <div className="orch-toast" role="status" data-done={done || undefined}><span className="rc-t">“{cut}”</span><span className="rc-to">{to}</span></div>;
});

// The status line's button for the conversation: it opens the whole exchange with the orchestrator.
export const HistoryChip = memo(function HistoryChip({ open, onClick }: { open: boolean; onClick(): void }) {
  return <button type="button" className="stat orch-chip orch-chip-talk" aria-label="오케스트레이터와의 대화 열기" aria-expanded={open} onClick={onClick}><Icon name="chat" size={14} /><span>대화</span></button>;
});
