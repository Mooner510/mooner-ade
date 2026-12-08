// The orchestrator's dock at the bottom of the screen (7차 시안 입력 영역): the board ends above it and nothing of it covers the board.
// From the top: one line (after a send, the receipt of what was sent; otherwise the conversation's last message, which opens the conversation),
// the status line, the composer. The composer and most of the status line are the orchestrator's own chat (ChatPane `orchDock`); this file
// adds the status line's first chip (what waits on the user, the runners) and its cost chip, each with a modeless window (시안 52~57, 65),
// and the receipt line (시안 69). The conversation itself opens in a sheet (OrchestrationView).
import { memo, useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { displayCost, displayModel, type ChatState, type OrchGroup } from '../chat-model';
import { costKinds, costSplit, type CostKind } from '../cost-split';
import { Icon } from '../Icon';
import { placePopover } from '../popover-place';
import { subscribeUsageChanges } from '../Usage';
import type { OrchLast } from '../chat-last';
import type { OrchStatusRow } from '../ChatStatus';
import { accountRunners, accountUse, runnerCounts, type OrchUsage } from './status-model';
import type { Board, Orchestrator } from './store';
import type { Topic } from './topics';

// ---- a chip that opens a modeless window above itself: Esc or a click outside closes it, the composer stays usable ----
function PopChip({ title, width, className, label, chip, children }: { title: string; width: number; className?: string; label: string; chip: ReactNode; children(): ReactNode }) {
  const id = `orch-pop-${useId().replace(/:/g, '')}`, button = useRef<HTMLButtonElement>(null), [open, setOpen] = useState(false);
  return <>
    <button ref={button} type="button" className={`stat orch-chip ${className ?? ''}`} popoverTarget={id} aria-haspopup="dialog" aria-expanded={open} aria-label={label}>{chip}</button>
    <section id={id} popover="auto" className="orch-pop" role="dialog" aria-label={title} style={{ width: `min(${width}px, calc(100vw - 16px))` }}
      onToggle={event => { const now = (event as unknown as { newState: string }).newState === 'open'; setOpen(now); if (now && button.current) placePopover(event.currentTarget, button.current, { align: 'left', gap: 6 }); }}>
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
  const counts = runnerCounts(board, max), problems = topics.reduce((sum, topic) => sum + topic.problems, 0), need = asks + problems, usage = useOrchUsage(orch.id, active);
  const first = topics.find(topic => topic.asks > 0) ?? topics.find(topic => topic.problems > 0);
  const chip = <>{need ? <><i className="orch-sdot ask" aria-hidden="true" /><b>내 결정 {asks}{problems ? ` · 문제 ${problems}` : ''}</b></> : <><i className="orch-sdot work" aria-hidden="true" /><span>{counts.working ? '진행 중' : '쉬는 중'}</span></>}<span className="orch-chip-sub">러너 {counts.live}/{max}</span></>;
  return <PopChip title="러너" width={340} className="orch-chip-run" label={`러너 ${counts.live}/${max}${need ? `, 확인 필요 ${need}` : ''}, 자세히`} chip={chip}>{() => {
    const accounts = usage?.accounts ?? [], use = accountUse(accounts, board), shown = accounts.filter(account => accountRunners(use, account) > 0);
    return <>
      <ul className="orch-kv">
        <li><span>러너 동시 실행</span><b>{counts.live} / {max}</b></li>
        <li><span>일하는 중</span><b>{counts.working}</b></li>
        <li><span>내 결정을 기다림</span><b>{counts.asking}</b></li>
        <li><span className={need ? 'orch-warn' : undefined}>확인 필요</span><b>{need}</b></li>
      </ul>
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
export function costChip(state: ChatState, topicsOf: () => Topic[]) {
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
      <p className="orch-pop-note">추정치라 청구서와 다를 수 있어요.</p>
    </>;
  }}</PopChip>;
}

// ---- 67: ⋯ at the end of the line, every item of it in one window (a narrow screen leaves some out of the line) ----
export function moreChip(rows: OrchStatusRow[]) {
  return <PopChip key="orch-more" title="채팅 상태" width={340} className="orch-chip-more" label="채팅 상태 모두 보기" chip={<span aria-hidden="true">⋯</span>}>{() =>
    <ul className="orch-kv">{rows.map(row => <li key={row.id}><span>{row.label}</span><b>{row.value}</b></li>)}</ul>}</PopChip>;
}

// ---- 69 and 5: the one line above the status line ----
// After a send: what was sent and that it went (the orchestrator splits it among the topics), then its answer once it comes. Otherwise the last message,
// a click away from the whole conversation. The conversation itself never shows on the screen by itself.
export type Sent = { text: string; at: number; answer?: string };
export const DockLine = memo(function DockLine({ sent, last, working, onOpen, onClear }: { sent: Sent | null; last: OrchLast | null; working: boolean; onOpen(): void; onClear(): void }) {
  if (sent) {
    const text = sent.text.length > 40 ? `${sent.text.slice(0, 40)}…` : sent.text;
    return <div className="orch-rcpt" role="status">
      <span className="rc-k">보냄</span><span className="rc-t">“{text}”</span>
      <span className="rc-to">{sent.answer ? <><b>→ 오케스트레이터</b>가 받았어요</> : working ? <><b>→ 오케스트레이터</b>가 맞는 대주제로 나누는 중이에요</> : <><b>→ 오케스트레이터</b>에게 보냈어요</>}</span>
      <span className="rc-b"><button type="button" className="ghost" onClick={onOpen}>보기</button><button type="button" className="ghost rc-x" aria-label="닫기" onClick={onClear}><Icon name="x" size={14} /></button></span>
      {sent.answer && <span className="rc-out">{sent.answer}</span>}
    </div>;
  }
  if (!last) return null;
  return <button type="button" className="orch-last" onClick={onOpen} aria-label="오케스트레이터와의 대화 열기"><span className="lw">{last.from === 'me' ? '나' : '오케스트레이터'}</span><span className="lt">{last.text}</span></button>;
});

// ---- 4: the questions the user asks most, inside the composer's box (a wide screen only): a click sends one ----
export const ASK_CHIPS = ['지금 어디까지 했어?', '내 결정만 알려줘', '끝난 것만 알려줘'];
export const AskChips = memo(function AskChips({ onAsk }: { onAsk(text: string): void }) {
  return <div className="orch-kc-chips" role="group" aria-label="자주 묻는 말">{ASK_CHIPS.map(text => <button key={text} type="button" className="orch-kc-chip" onClick={() => onAsk(text)}>{text}</button>)}</div>;
});
