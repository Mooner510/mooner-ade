// The orchestrator's dock at the bottom of the screen (7차 시안 입력 영역): the board ends above it and nothing of it covers the board.
// Only the composer and the status line are drawn. The composer and most of the status line are the orchestrator's own chat (ChatPane `orchDock`);
// this file adds the status line's first chip (what waits on the user, the runners), its cost chip and the conversation button, the chips with a
// modeless window, and where a sent message went (for the stream above the composer, HudStream.tsx). The conversation itself opens in a sheet (OrchestrationView).
import { memo, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { api } from '../api';
import { can } from '../transport';
import { displayCost, displayModel, type ChatState, type OrchGroup } from '../chat-model';
import { costKinds, costSplit, type CostKind } from '../cost-split';
import { chatItemView } from '../ChatStatus';
import { Icon } from '../Icon';
import { placePopover } from '../popover-place';
import type { OrchLast, OrchRoute } from '../chat-last';
import { accountRunners, accountUse, runnerCounts } from './status-model';
import { useOrchUsage } from './StatusBar';
import type { Board, Orchestrator } from './store';
import type { Topic } from './topics';

// ---- a chip that opens a modeless window above itself: Esc or a click outside closes it, the composer stays usable ----
type PopChipProps = { title: string; width: number; className?: string; buttonClass?: string; align?: 'left' | 'right'; label: string; chip: ReactNode; style?: CSSProperties; onClose?(): void; children(): ReactNode };
export function PopChip({ title, width, className, buttonClass = 'stat orch-chip', align = 'left', label, chip, style, onClose, children }: PopChipProps) {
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
// `need`: what waits on the user, counted as everywhere else (topic-nav.ts needOf).
// `talking`: the orchestrator itself is answering (work goes on even with no runner busy).
type RunProps = { orch: Orchestrator; board: Board | null; topics: Topic[]; need: number; max: number; active: boolean; talking?: boolean; onOpen(id: string, tab?: string): void };
export const RunChip = memo(function RunChip({ orch, board, topics, need, max, active, talking, onOpen }: RunProps) {
  const counts = runnerCounts(board, max), { usage } = useOrchUsage(orch.id, active);
  const first = topics.find(topic => topic.asks > 0) ?? topics.find(topic => topic.fresh.length > 0);
  const chip = <>{need ? <><i className="orch-sdot ask" aria-hidden="true" /><b>확인 필요 {need}</b></> : <><i className={`orch-sdot ${counts.working || talking ? 'work' : 'rest'}`} aria-hidden="true" /><span>{counts.working || talking ? '진행 중' : '쉬는 중'}</span></>}<span className="orch-chip-sub">러너 {counts.working}/{max}</span></>;
  return <PopChip title="러너" width={320} className="orch-chip-run" label={`일하는 러너 ${counts.working}/${max}${need ? `, 확인 필요 ${need}` : ''}`} chip={chip}>{() => {
    const accounts = usage?.accounts ?? [], use = accountUse(accounts, board), shown = accounts.filter(account => accountRunners(use, account) > 0);
    return <>
      <ul className="orch-kv">
        <li><span>일하는 중</span><b>{counts.working} / {max}</b></li>
        <li><span>답을 기다리는 러너</span><b>{counts.asking}</b></li>
        <li><span>대기 중</span><b>{counts.waiting}</b></li>
        <li><span className={need ? 'orch-warn' : undefined}>확인 필요</span><b>{need}</b></li>
      </ul>
      {counts.held >= max && counts.working < max && <p className="orch-pop-note">대기 중인 러너도 한 자리씩 차지해서 새 러너는 자리가 날 때까지 기다려요. 일이 끝난 러너를 쉬게 하면 자리가 나요.</p>}
      {shown.length > 0 && <><h4 className="orch-pop-h">계정별 러너</h4><ul className="orch-kv">{shown.map(account => <li key={`${account.agent}:${account.account}`}><span>{account.name}</span><b>{accountRunners(use, account)}</b></li>)}</ul></>}
      {first && <button type="button" className="secondary orch-pop-go" onClick={event => { (event.currentTarget.closest('[popover]') as HTMLElement | null)?.hidePopover(); onOpen(first.id, 'turn'); }}>확인 필요 보기</button>}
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
const modelName = (row: OrchGroup['models'][number]) => row.model ? displayModel(row.model, row.agent as ChatState['agent']) : '기본 모델';
// The last hour and a usual hour (orch/spend, read when the window opens): what the mockup says above "추정치". A device whose link has no such request
// (a remote one: the plugin API is frozen) says only that it is an estimate.
export type Spend = { lastHour: number; usual: number | null; hours: number };
export const spendWords = (spend: Spend | null) => spend ? { hour: `+${displayCost(spend.lastHour)}`, usual: spend.usual === null ? null : `평소 ${displayCost(spend.usual)} 안팎` } : null;
function SpendNote({ orchId }: { orchId: string }) {
  const [spend, setSpend] = useState<Spend | null>(null);
  useEffect(() => { if (!orchId || !can('orch/spend')) return; let live = true; api<Spend>('orch/spend', { id: orchId }).then(value => { if (live) setSpend(value); }, () => {}); return () => { live = false; }; }, [orchId]);
  const words = spendWords(spend);
  return <p className="orch-pop-note">{words && <>지난 1시간 <b className="num">{words.hour}</b>{words.usual && <>, {words.usual}</>}. </>}추정치라 청구서와 다를 수 있어요.</p>;
}
export function costChip(state: ChatState, topicsOf: () => Topic[], orchId = '') {
  const group = state.group, total = group ? group.costUsd : state.costUsd ?? 0;
  // It looks like any chat's cost item (the same icon and place on the line); pressed, it opens the orchestration's window.
  return <PopChip key="orch-cost" title="비용" width={400} buttonClass="stat chat-stat chat-stat-cost" className="orch-cost-stat" label={`비용 ${displayCost(total, state.liveCostUsd)}`} chip={<><span className="icon material-symbols-outlined" style={{ fontSize: 15 }} aria-hidden="true">payments</span>{displayCost(total, state.liveCostUsd)}</>}>{() => {
    const rows = costRows(group, state.costUsd ?? 0, topicsOf()), kinds = kindCosts(state), sum = kinds ? costKinds.reduce((all, [kind]) => all + kinds[kind], 0) : 0;
    const models = (group?.models ?? []).filter(row => row.costUsd > 0).sort((a, b) => b.costUsd - a.costUsd);
    return <>
      <p className="orch-pop-big"><b>{displayCost(rows.total, state.liveCostUsd)}</b> <span>누적{group ? `, 러너 ${rows.count}개 포함` : ''}</span></p>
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
      {tokenRows(state).length > 0 && <><h4 className="orch-pop-h">토큰</h4><ul className="orch-kv">{tokenRows(state).map(([name, value]) => <li key={name}><span>{name}</span><b className="num">{value}</b></li>)}</ul></>}
      <SpendNote orchId={orchId} />
    </>;
  }}</PopChip>;
}
// The orchestrator's own tokens, cache and context: off its status line (kept short), here in the cost window, in the words of the chat status items.
function tokenRows(state: ChatState): [string, string][] {
  return (['tokens', 'context'] as const).flatMap(id => {
    const view = chatItemView(id, { state });
    if (!view) return [];
    const rows: [string, string][] = [[id === 'tokens' ? '토큰 (↑ 입력, ↓ 출력)' : '컨텍스트', view.text]];
    if (view.extra) rows.push(['캐시 (↑ 쓰기, ↓ 읽기)', view.extra.text]);
    return rows;
  });
}

// ---- where a message went ----
// After a send the stream above the composer (HudStream.tsx) names where the orchestrator took the message (the topic of the runner it started or sent
// it to, found on the board). `known`: the topics there were at the send (a topic that was not is new); `mine`: the message is in the conversation.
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
// Where the orchestrator took a message, as the stream says it beside the message (HudStream.tsx): the topic it went to, or the new topic it started.
export function receiptWords(receipt: Receipt) {
  const names = receipt.topics.map(topic => `「${topic.title}」`).join(', ');
  return receipt.kind === 'new' ? `새 작업 ${names}` : receipt.kind === 'to' ? `${names}에 이어서 맡김` : '';
}

// The status line's button for the conversation: it opens the whole exchange with the orchestrator.
export const HistoryChip = memo(function HistoryChip({ open, controls, onClick }: { open: boolean; controls: string; onClick(): void }) {
  return <button type="button" className="stat orch-chip orch-chip-talk" aria-label={open ? '오케스트레이터와의 대화 닫기' : '오케스트레이터와의 대화 열기'} aria-expanded={open} aria-controls={controls} onClick={onClick}><Icon name="chat" size={14} /><span>대화</span></button>;
});
