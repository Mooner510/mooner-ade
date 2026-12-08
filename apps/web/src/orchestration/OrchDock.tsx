// The orchestrator's dock at the bottom of the screen (7차 시안 입력 영역): the board ends above it and nothing of it covers the board.
// From the top: one line (after a send, the receipt of what was sent; otherwise the conversation's last message, which opens the conversation),
// the status line, the composer. The composer and most of the status line are the orchestrator's own chat (ChatPane `orchDock`); this file
// adds the status line's first chip (what waits on the user, the runners) and its cost chip, each with a modeless window (시안 52~57, 65),
// and the receipt line (시안 69). The conversation itself opens in a sheet (OrchestrationView).
import { memo, useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { api } from '../api';
import { can } from '../transport';
import { compact, contextGauge, contextReported, displayCost, displayModel, duration, permissionLabel, type ChatState, type OrchGroup } from '../chat-model';
import { costKinds, costSplit, type CostKind } from '../cost-split';
import { Icon } from '../Icon';
import { placePopover } from '../popover-place';
import { subscribeUsageChanges } from '../Usage';
import type { OrchLast, OrchRoute } from '../chat-last';
import type { OrchItemView, OrchStatusRow } from '../ChatStatus';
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

// ---- 67 and 52: each item of the line opens a small window that says what it is (시안 `plain`, `ctx`, `tok`); ⋯ at the end has every item of
// the line in one window (a narrow screen leaves some out of the line), and a row opens that item's window in its place ----
const ITEM_NOTES: Record<string, { title: string; note: string }> = {
  model: { title: '모델', note: '오케스트레이터가 쓰는 모델이에요. 러너는 일마다 다른 모델을 써요.' },
  mode: { title: '권한 모드', note: '러너가 파일을 고치거나 명령을 실행할 때 묻는 방식이에요.' },
  context: { title: '컨텍스트', note: '오케스트레이터 대화가 기억에 쓴 양이에요. 가득 차기 전에 자동으로 줄여요.' },
  tokens: { title: '토큰', note: '오케스트레이터 토큰에는 하위 러너의 토큰이 들어 있어요.' },
  turns: { title: '턴', note: '이 대화에서 주고받은 횟수예요.' },
  duration: { title: '소요 시간', note: '이 채팅이 일한 시간을 모두 더한 값이에요.' },
  session: { title: '세션', note: '문제를 알릴 때 이 번호를 같이 주면 찾기 쉬워요.' }
};
const meterTone = (percent: number) => percent >= 90 ? 'err' : percent >= 70 ? 'warn' : 'ok';
export function itemWindow(id: string, state: ChatState): { title: string; width: number; body: ReactNode } | null {
  const known = ITEM_NOTES[id]; if (!known) return null;
  const note = <p className="orch-pop-note">{known.note}</p>, big = (value: ReactNode, rest?: ReactNode) => <p className="orch-pop-big"><b>{value}</b>{rest && <> <span>{rest}</span></>}</p>;
  if (id === 'context') {
    const gauge = contextGauge(state), shown = Math.min(100, gauge.percent);
    return { title: known.title, width: 320, body: <>{big(`${gauge.percent}%`, `${compact(gauge.used)} / ${compact(gauge.basis)}`)}<span className="orch-bar orch-gauge" data-tone={meterTone(gauge.percent)}><i style={{ width: `${shown}%` }} /></span>{note}</> };
  }
  if (id === 'tokens') {
    const rows = state.group ? state.group.models.map(row => ({ name: modelName(row), tokens: row.tokens })) : [{ name: displayModel(state.model, state.agent), tokens: state.tokens }];
    const sum = rows.reduce((all, row) => ({ input: all.input + row.tokens.input, output: all.output + row.tokens.output, cacheRead: all.cacheRead + row.tokens.cacheRead, cacheCreate: all.cacheCreate + row.tokens.cacheCreate }), { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 });
    const total = (tokens: typeof sum) => tokens.input + tokens.output + tokens.cacheRead + tokens.cacheCreate;
    const cells = (tokens: typeof sum) => [tokens.input, tokens.output, tokens.cacheRead, tokens.cacheCreate, total(tokens)].map((value, at) => <td key={at} className="r">{compact(value)}</td>);
    return { title: known.title, width: 460, body: <>
      {big(`↑ ${compact(sum.input + sum.cacheRead + sum.cacheCreate)} ↓ ${compact(sum.output)}`, '입력 · 출력 (캐시 포함)')}
      <table className="orch-pt"><thead><tr><th scope="col">모델</th>{['입력', '출력', '캐시 읽기', '캐시 쓰기', '합계'].map(name => <th key={name} scope="col" className="r">{name}</th>)}</tr></thead><tbody>
        {rows.map(row => <tr key={row.name}><th scope="row">{row.name}</th>{cells(row.tokens)}</tr>)}
        <tr className="tot"><th scope="row">합계</th>{cells(sum)}</tr>
      </tbody></table>
      {note}
    </> };
  }
  const value = id === 'model' ? displayModel(state.model, state.agent) : id === 'mode' ? permissionLabel(state.permissionMode, state.agent) : id === 'turns' ? `${state.turns}턴` : id === 'duration' ? duration(state.durationMs) : <span className="mono">{state.sessionId ?? ''}</span>;
  return { title: known.title, width: 300, body: <>{big(value)}{note}</> };
}
const RIGHT_ITEMS = new Set(['turns', 'duration', 'session']);
// An item of the line, in the mockup's words (`sline`: words only, the context as "컨텍스트 N%", the tokens with the cache in), that opens its window.
export function itemWords(id: string, view: Pick<OrchItemView, 'text'>, state: ChatState): string {
  if (id === 'context') return contextReported(state) ? `컨텍스트 ${contextGauge(state).percent}%` : view.text;
  if (id === 'tokens') { const tokens = state.group?.tokens ?? state.tokens; return `↑${compact(tokens.input + tokens.cacheRead + tokens.cacheCreate)} ↓${compact(tokens.output)}`; }
  return view.text;
}
export function itemChip(id: string, view: OrchItemView, state: ChatState) {
  const win = itemWindow(id, state);
  if (!win) return null;
  const words = itemWords(id, view, state);
  return <PopChip key={id} title={win.title} width={win.width} align={RIGHT_ITEMS.has(id) ? 'right' : 'left'} buttonClass={`stat chat-stat chat-stat-${id}`} className="orch-item"
    label={`${words.startsWith(win.title) ? '' : `${win.title} `}${words}, 자세히`} chip={<span className={id === 'session' ? 'mono' : 'num'}>{words}</span>}>{() => itemWindow(id, state)?.body}</PopChip>;
}
// The usage and the limit keep their own windows on the line (the account switch, the limit form): their rows open those.
const LINE_BUTTON: Record<string, string> = { share: '.chat-stat-share', limit: '.chat-stat-limit' };
const MorePop = memo(function MorePop({ rows, state }: { rows: OrchStatusRow[]; state: ChatState }) {
  const [at, setAt] = useState<string | null>(null), shown = at ? itemWindow(at, state) : null;
  const go = (id: string, from: HTMLElement) => {
    const line = LINE_BUTTON[id];
    if (!line) { setAt(id); return; }
    const button = from.closest('.orch-sline')?.querySelector<HTMLElement>(line);
    (from.closest('[popover]') as HTMLElement | null)?.hidePopover();
    if (button) requestAnimationFrame(() => button.click());
  };
  return <PopChip title={shown?.title ?? '채팅 상태'} width={shown?.width ?? 340} className="orch-chip-more" align="right" label="채팅 상태 모두 보기" chip={<span aria-hidden="true">⋯</span>} onClose={() => setAt(null)}>{() => shown ? shown.body
    : <ul className="orch-kv orch-links">{rows.map(row => <li key={row.id}><button type="button" className="orch-link" onClick={event => go(row.id, event.currentTarget)}><span>{row.label}</span><b>{row.value}</b><Icon name="chevronRight" size={14} /></button></li>)}</ul>}</PopChip>;
});
export const moreChip = (rows: OrchStatusRow[], state: ChatState) => <MorePop key="orch-more" rows={rows} state={state} />;

// ---- 69, 72 and 5: the one line above the status line ----
// After a send: what was sent and where the orchestrator took it (the topic of the runner it started or sent it to, found on the board), its answer when
// it answered by itself or started a new topic; "잘못 갔어요" tells it, in words, which topic the message belongs to. Otherwise the last message, a click
// away from the whole conversation. The conversation itself never shows on the screen by itself.
// `known`: the topics there were at the send (a topic that was not is new); `mine`: the message is in the conversation; `moved`: the "잘못 갔어요" message.
export type Sent = { text: string; at: number; known: string[]; mine?: boolean; past?: boolean; answer?: string; routes?: OrchRoute[]; moved?: { id: string; text: string; mine?: boolean; done?: boolean } };
// The receipt follows the conversation (each change of its last message, chat-last.ts `lastSaid`): the sent message shows up in it (`mine`), the
// orchestrator's answer and where it took it follow; another message of the user's ends that (`past`). After "잘못 갔어요" only the move is followed.
const flatWords = (text: string) => text.replace(/\s+/g, ' ').trim();
const sameWords = (sent: string, said: string) => flatWords(said).startsWith(flatWords(sent).slice(0, 30));
export function sentStep(sent: Sent, said: OrchLast): Sent {
  if (sent.past) return sent;
  if (sent.moved) {
    const moved = sent.moved;
    // The same message comes again as the calls after it change; another one of the user's ends the receipt.
    if (said.from === 'me') return sameWords(moved.text, said.text) ? moved.mine ? sent : { ...sent, moved: { ...moved, mine: true } } : moved.mine ? { ...sent, past: true } : sent;
    return moved.mine && !moved.done ? { ...sent, moved: { ...moved, done: true } } : sent;
  }
  if (said.from === 'me') {
    if (!sent.mine) return sameWords(sent.text, said.text) ? { ...sent, mine: true, routes: said.routes } : sent;
    if (!sameWords(sent.text, said.text)) return { ...sent, past: true };
  }
  if (!sent.mine) return sent;
  const answer = said.from === 'orch' ? said.text : sent.answer;
  return answer === sent.answer && JSON.stringify(said.routes ?? []) === JSON.stringify(sent.routes ?? []) ? sent : { ...sent, answer, routes: said.routes };
}
export type Receipt = { kind: 'wait' | 'ask' | 'to' | 'new' | 'moving' | 'moved'; topics: Pick<Topic, 'id' | 'title'>[] };
// The particle after a title: "으로" after a final consonant other than ㄹ, else "로" (the mockup's `ro`).
export function ro(title: string) {
  const code = title.replace(/[\s」』)\]…·.,!?]+$/, '').slice(-1).charCodeAt(0), coda = code >= 0xAC00 && code <= 0xD7A3 ? (code - 0xAC00) % 28 : 0;
  return coda === 0 || coda === 8 ? '로' : '으로';
}
const LOOSE = '~loose';
export function receiptOf(sent: Sent, topics: Pick<Topic, 'id' | 'title' | 'subs'>[], working: boolean): Receipt {
  if (sent.moved) { const topic = topics.find(item => item.id === sent.moved!.id); return { kind: sent.moved.done && !working ? 'moved' : 'moving', topics: topic ? [topic] : [] }; }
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
type LineProps = { sent: Sent | null; last: OrchLast | null; working: boolean; topics: Topic[]; onOpen(): void; onClear(): void; onTopic(id: string): void; onMove(topic: Topic): void };
export const DockLine = memo(function DockLine({ sent, last, working, topics, onOpen, onClear, onTopic, onMove }: LineProps) {
  if (sent) {
    const text = sent.text.length > 40 ? `${sent.text.slice(0, 40)}…` : sent.text, receipt = receiptOf(sent, topics, working), first = receipt.topics[0];
    const names = titled(receipt.topics), end = receipt.topics.at(-1)?.title ?? '';
    const to = receipt.kind === 'ask' ? <>오케스트레이터가 바로 답했어요</>
      : receipt.kind === 'new' ? <><b>→ 새 대주제 {names}</b>{ro(end)} 시작했어요</>
      : receipt.kind === 'moved' && first ? <><b>→ {names}</b>{ro(end)} 옮겼어요</>
      : receipt.kind === 'moving' && first ? <><b>→ {names}</b>{ro(end)} 옮기는 중이에요</>
      : receipt.kind === 'to' ? <><b>→ {names}</b>에 전달했어요</>
      : working ? <><b>→ 오케스트레이터</b>가 맞는 대주제로 나누는 중이에요</> : <><b>→ 오케스트레이터</b>에게 보냈어요</>;
    const others = first ? topics.filter(topic => topic.id !== LOOSE && !receipt.topics.some(item => item.id === topic.id)) : [];
    return <div className="orch-rcpt" role="status">
      <span className="rc-k">보냄</span><span className="rc-t">“{text}”</span>
      <span className="rc-to">{to}</span>
      <span className="rc-b">
        {first && <button type="button" className="ghost" onClick={() => onTopic(first.id)}>보기</button>}
        {first && receipt.kind !== 'moving' && others.length > 0 && <PopChip title="어느 대주제로 옮길까요?" width={320} buttonClass="ghost" className="rc-move" align="right" label="잘못 갔어요" chip="잘못 갔어요">{() => <>
          <div className="orch-radios" role="menu">{others.map(topic => <button key={topic.id} type="button" role="menuitem" className="orch-radio" onClick={event => { (event.currentTarget.closest('[popover]') as HTMLElement | null)?.hidePopover(); onMove(topic); }}><i className="orch-r" aria-hidden="true" /><span><b>{topic.title}</b></span></button>)}</div>
          <p className="orch-pop-note">오케스트레이터가 알아서 나눈 것이 틀렸을 때만 쓰는 길이에요.</p>
        </>}</PopChip>}
        <button type="button" className="ghost rc-x" aria-label="닫기" onClick={onClear}><Icon name="x" size={14} /></button>
      </span>
      {(receipt.kind === 'ask' || receipt.kind === 'new') && sent.answer && <span className="rc-out">{sent.answer}</span>}
    </div>;
  }
  if (!last) return null;
  return <button type="button" className="orch-last" onClick={onOpen} aria-label="오케스트레이터와의 대화 열기"><span className="lw">{last.from === 'me' ? '나' : '오케스트레이터'}</span><span className="lt">{last.text}</span></button>;
});
// "잘못 갔어요": what is said to the orchestrator in the user's words (it moves the work; the receipt shows it once it answers).
export const moveWords = (sent: string, topic: string) => `방금 보낸 “${sent.length > 60 ? `${sent.slice(0, 60)}…` : sent}”는 「${topic}」 일이에요. 「${topic}」${ro(topic)} 옮겨 주세요.`;

// ---- 4: the questions the user asks most, inside the composer's box (a wide screen only): a click sends one ----
export const ASK_CHIPS = ['지금 어디까지 했어?', '내 결정만 알려줘', '끝난 것만 알려줘'];
export const AskChips = memo(function AskChips({ onAsk }: { onAsk(text: string): void }) {
  return <div className="orch-kc-chips" role="group" aria-label="자주 묻는 말">{ASK_CHIPS.map(text => <button key={text} type="button" className="orch-kc-chip" onClick={() => onAsk(text)}>{text}</button>)}</div>;
});
