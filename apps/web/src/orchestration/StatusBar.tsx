// The orchestration mode's status bar (docs/ORCHESTRATOR.md): what is left to spend on each account (the reading the orchestrator's own `usage`
// tool uses, orch/usage), how many runners are live out of how many are allowed and what they are doing, and what they cost. The ADE mode's bar
// (branch, changes, clock, CPU, path) says nothing about this screen, so it is not shown here.
import { memo, useCallback, useEffect, useId, useRef, useState } from 'react';
import { api } from '../api';
import { Icon } from '../Icon';
import { placePopover } from '../popover-place';
import { StatusMore, StatusSlot, useStatusFit } from '../StatusFit';
import { subscribeUsageChanges, untilReset, usageHueStyle, usageStatusShort, type UsageStyle } from '../Usage';
import type { Settings } from '../Editor';
import { money } from './Board';
import { accountRunners, accountUse, chipAccounts, chipWindows, runnerCounts, type OrchUsage, type UsageAccount, type UsageWindowLine } from './status-model';
import type { Board, OrchState, Orchestrator } from './store';

const resetText = (line: UsageWindowLine) => line.resetsAt ? untilReset(Date.parse(line.resetsAt)) : '';
const windowName = (line: UsageWindowLine) => (line.key && usageStatusShort[line.key]) || line.window;

// Read when a provider reports new limits. Poll as a fallback for sessions without a stream.
export function useOrchUsage(orchId: string, active: boolean) {
  const [usage, setUsage] = useState<OrchUsage | null>(null), [loading, setLoading] = useState(false);
  const latest = useRef(0);
  const load = useCallback((fresh = false) => {
    const request = ++latest.current;
    setLoading(true);
    return api<OrchUsage>('orch/usage', { id: orchId, fresh }).then(value => {
      if (request === latest.current) setUsage(value);
    }, () => {}).finally(() => { if (request === latest.current) setLoading(false); });
  }, [orchId]);
  useEffect(() => {
    if (!active) return;
    void load();
    const refresh = () => { if (!document.hidden) void load(); };
    const timer = setInterval(refresh, 60_000), unsubscribe = subscribeUsageChanges(refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(timer); unsubscribe(); document.removeEventListener('visibilitychange', refresh); };
  }, [load, active]);
  return { usage, loading, refresh: () => void load(true) };
}

// The same chip the ADE mode's bar shows (Workspace.tsx UsageStat): a `stat usage` button with the agent icon, then each window's used percent
// and its thin bar, graded and styled by the same settings (the windows the user left on, the 5-hour one only where the plan has it). A registered
// account is named on it; the CLI login is what a bare chip means.
type Meters = { meters: Settings['usageShown']; claudeSession: boolean };
function AccountChip({ account, runners, colors, style, panel, loading, meters }: { account: UsageAccount; runners: number; colors: boolean; style: UsageStyle; panel: string; loading: boolean; meters: Meters }) {
  const lines = chipWindows(account.windows, { meters: meters.meters[account.agent], sessionOn: account.agent !== 'claude' || meters.claudeSession }), subscription = account.billing === 'subscription';
  const named = account.account !== 'cli';
  const spent = account.credit?.spentUsd ?? 0, cap = account.credit?.capUsd;
  const warn = subscription ? !lines.length || Boolean(account.stopped?.length) || account.stale === true : !account.credit?.allowed;
  return <button type="button" className={`stat usage ${warn ? 'warn' : ''}`} data-usage-style={style} popoverTarget={panel} aria-label={`${account.name} 사용량 상세 보기`} title={`${runners ? `${account.name}, 러너 ${runners}개가 쓰는 중` : account.name}${account.stale ? `, ${account.readMinutesAgo ?? 0}분 전에 읽은 값(지금은 더 높을 수 있어요)` : ''}`} aria-busy={loading}>
    <Icon name={account.agent} size={13} />{named && <small className="usage-account-name">{account.name}</small>}
    {!subscription ? <span className="usage-window"><small>크레딧</small>{account.credit?.allowed ? `${money(spent)}${cap ? ` / ${money(cap)}` : ''}` : '금지'}</span>
      : !lines.length ? <span className="usage-window" title={account.error ?? account.note ?? '사용량을 읽지 못했어요'}>—</span>
      : lines.map(line => <span key={line.window} className={`usage-window ${colors ? 'graded' : ''}`} style={colors ? usageHueStyle(line.usedPercent) : undefined} title={`${line.window}: ${line.usedPercent}% 사용${resetText(line) ? `, ${resetText(line)} 후 초기화` : ''}`}>
        <small>{windowName(line)}</small>{line.usedPercent}%<i style={{ width: `${line.usedPercent}%` }} /></span>)}
  </button>;
}

function UsagePanel({ usage, loading, onRefresh, use }: { usage: OrchUsage | null; loading: boolean; onRefresh(): void; use: Map<string, number> }) {
  return <>
    <header><Icon name="chart" size={14} /><strong>계정별 사용량</strong><button type="button" className="icon-btn" aria-label="새로고침" aria-busy={loading} onClick={onRefresh}><Icon name="refresh" size={13} /></button></header>
    {usage?.accounts.map(account => <section key={`${account.agent}:${account.account}`} className="orch-usage-account">
      <h4><Icon name={account.agent} size={13} /><span>{account.name}</span>{account.plan && <em className="plan">{account.plan}</em>}{account.default && <small>기본</small>}{accountRunners(use, account) > 0 && <small>러너 {accountRunners(use, account)}</small>}</h4>
      {account.windows?.map(line => <div key={line.window} className="usage-row">
        <div><span>{line.window}</span><b className="graded" style={usageHueStyle(line.usedPercent)}>{line.usedPercent}%</b></div>
        <progress className="graded" style={usageHueStyle(line.usedPercent)} value={line.usedPercent} max={100} aria-label={`${line.window} 사용률`} />
        <small>{line.leftPercent}% 남음{line.resetsAt ? `, ${resetText(line)} 후 초기화, ${new Date(line.resetsAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}` : ''}</small>
      </div>)}
      {account.billing !== 'subscription' && <p className="usage-note">{account.credit?.allowed ? `API 키, 쓴 비용 ${money(account.credit.spentUsd ?? 0)}${account.credit.capUsd ? ` / 상한 ${money(account.credit.capUsd)}` : ''}` : 'API 키, 설정에서 크레딧을 허용하지 않았어요.'}</p>}
      {account.stale && <p className="usage-note warn">{account.readMinutesAgo ?? 0}분 전에 읽은 값이에요. 제공자가 지금은 답하지 않아 실제 사용량은 이보다 높을 수 있어요.</p>}
      {account.billing === 'subscription' && !account.windows?.length && <p className="usage-note">{account.error ?? account.note ?? '플랜 한도를 알 수 없어요.'}</p>}
      {account.stopped?.map(rule => <p key={rule} className="usage-note warn">{rule}</p>)}
    </section>)}
    {usage && !usage.accounts.length && <p className="usage-note">등록된 계정이 없어요.</p>}
    {!usage && <p className="usage-note">읽는 중…</p>}
  </>;
}

// Where the usage detail opens: above the chip that was pressed (a chip folded into the "…" menu included), else above the last chip on the bar.
function placeDetail(event: { newState: string; currentTarget: HTMLElement } & Partial<{ source: Element | null }>) {
  if (event.newState !== 'open') return;
  const menu = event.currentTarget, chips = [...menu.parentElement?.querySelectorAll<HTMLElement>('.stat.usage') ?? []].filter(item => item.getClientRects().length);
  const anchor = event.source instanceof HTMLElement && event.source.getClientRects().length ? event.source : chips.at(-1) ?? menu.parentElement;
  if (anchor) placePopover(menu, anchor, { align: 'right', gap: 14 });
}
// Fold order on a narrow bar: a chip of an account nobody is working on goes first (the default one), then those in use, the last chip of the list first.
const chipRank = (id: string, use: Map<string, number>) => use.has(id) ? 2 : 1;

type Props = { orch: Orchestrator; state: OrchState; board: Board | null; active: boolean; colors: boolean; usageStyle: UsageStyle; usageShown: Settings['usageShown']; claudeSession: boolean };
export const OrchStatusBar = memo(function OrchStatusBar({ orch, state, board, active, colors, usageStyle, usageShown, claudeSession }: Props) {
  const meters = { meters: usageShown, claudeSession };
  const { usage, loading, refresh } = useOrchUsage(orch.id, active), panel = `orch-usage-${useId()}`, bar = useRef<HTMLElement>(null);
  const max = orch.config.runners?.maxActive ?? state.settings.runners.maxActive, counts = runnerCounts(board, max), cost = board?.totals.costUsd ?? 0;
  // Only the accounts a runner is working on and each agent's default get a chip; every account is in the detail.
  const accounts = usage?.accounts ?? [], use = accountUse(accounts, board), shown = chipAccounts(accounts, use);
  const idOf = (account: UsageAccount) => `${account.agent}:${account.account}`;
  const rank = Object.fromEntries(shown.map(account => [idOf(account), chipRank(idOf(account), use)]));
  const folded = useStatusFit(bar, shown.map(idOf), true, rank);
  const chip = (account: UsageAccount) => <AccountChip account={account} runners={accountRunners(use, account)} colors={colors} style={usageStyle} panel={panel} loading={loading} meters={meters} />;
  const nodes = Object.fromEntries(shown.map(account => [idOf(account), chip(account)])), labels = Object.fromEntries(shown.map(account => [idOf(account), account.name]));
  return <footer ref={bar} className="statusbar orch-status" data-feedback-region="오케스트레이션 상태바">
    <div className="status-left">
      <span className="stat" title={`지금 열린 러너 / 한 번에 열 수 있는 수(${max}개). 설정에서 바꿉니다`}><Icon name="hub" size={13} />러너 <b>{counts.live}/{max}</b></span>
      {counts.working > 0 && <span className="stat orch-stat-work" title="지금 일하는 러너"><i className="orch-dot" aria-hidden="true" />일하는 중 {counts.working}</span>}
      {counts.waiting > 0 && <span className="stat" title="다음 지시를 기다리는 러너">대기 {counts.waiting}</span>}
      {counts.asking > 0 && <span className="stat warn" title="승인이나 답을 기다리는 러너"><Icon name="alert" size={12} />확인 필요 {counts.asking}</span>}
      <span className="stat" title="이 오케스트레이터의 러너가 지금까지 쓴 비용">비용 <b>{money(cost)}</b></span>
    </div>
    <div className="status-right">
      {shown.map(account => <StatusSlot key={idOf(account)} id={idOf(account)}>{nodes[idOf(account)]}</StatusSlot>)}
      <StatusMore ids={folded} labels={labels} nodes={nodes} />
      {!shown.length && <button type="button" className="stat usage warn" popoverTarget={panel} aria-label="계정별 사용량 보기" aria-busy={loading}><Icon name="chart" size={13} />{usage ? '사용량 정보 없음' : '사용량 읽는 중'}</button>}
      <div id={panel} popover="auto" className="usage-detail orch-usage-detail" role="dialog" aria-label="계정별 사용량" onToggle={placeDetail}><UsagePanel usage={usage} loading={loading} onRefresh={refresh} use={use} /></div>
    </div>
  </footer>;
});
