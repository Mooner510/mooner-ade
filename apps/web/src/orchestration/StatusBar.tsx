// The orchestration mode's status bar (docs/ORCHESTRATOR.md): what is left to spend on each account (the reading the orchestrator's own `usage`
// tool uses, orch/usage), how many runners are live out of how many are allowed and what they are doing, and what they cost. The ADE mode's bar
// (branch, changes, clock, CPU, path) says nothing about this screen, so it is not shown here.
import { memo, useCallback, useEffect, useId, useState } from 'react';
import { api } from '../api';
import { Icon, IconButton } from '../Icon';
import { placeAbove, untilReset, usageHueStyle, usageStatusShort, type UsageStyle } from '../Usage';
import { money } from './Board';
import { chipWindows, runnerCounts, type OrchUsage, type UsageAccount, type UsageWindowLine } from './status-model';
import type { Board, OrchState, Orchestrator } from './store';

const resetText = (line: UsageWindowLine) => line.resetsAt ? untilReset(Date.parse(line.resetsAt)) : '';
const windowName = (line: UsageWindowLine) => (line.key && usageStatusShort[line.key]) || line.window;

// Read now and then while the screen is in front (the server reuses a reading for a few minutes, so asking often costs little); `refresh` asks afresh.
export function useOrchUsage(orchId: string, active: boolean) {
  const [usage, setUsage] = useState<OrchUsage | null>(null), [loading, setLoading] = useState(false);
  const load = useCallback((fresh = false) => {
    setLoading(true);
    return api<OrchUsage>('orch/usage', { id: orchId, fresh }).then(setUsage, () => {}).finally(() => setLoading(false));
  }, [orchId]);
  useEffect(() => {
    if (!active) return;
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => clearInterval(timer);
  }, [load, active]);
  return { usage, loading, refresh: () => void load(true) };
}

// The same chip the ADE mode's bar shows (Workspace.tsx UsageStat): a `stat usage` button with the agent icon, then each window's used percent
// and its thin bar, graded and styled by the same settings. The account name is added only where one agent has several accounts.
function AccountChip({ account, named, colors, style, panel, loading }: { account: UsageAccount; named: boolean; colors: boolean; style: UsageStyle; panel: string; loading: boolean }) {
  const lines = chipWindows(account.windows), subscription = account.billing === 'subscription';
  const spent = account.credit?.spentUsd ?? 0, cap = account.credit?.capUsd;
  const warn = subscription ? !lines.length || Boolean(account.stopped?.length) : !account.credit?.allowed;
  return <button type="button" className={`stat usage ${warn ? 'warn' : ''}`} data-usage-style={style} popoverTarget={panel} aria-label={`${account.name} 사용량 상세 보기`} aria-busy={loading}>
    <Icon name={account.agent} size={13} />{named && <small className="orch-account-name">{account.name}</small>}
    {!subscription ? <span className="usage-window"><small>크레딧</small>{account.credit?.allowed ? `${money(spent)}${cap ? ` / ${money(cap)}` : ''}` : '금지'}</span>
      : !lines.length ? <span className="usage-window" title={account.error ?? account.note}>—</span>
      : lines.map(line => <span key={line.window} className={`usage-window ${colors ? 'graded' : ''}`} style={colors ? usageHueStyle(line.usedPercent) : undefined} title={`${line.window}: ${line.usedPercent}% 사용${resetText(line) ? `, ${resetText(line)} 후 초기화` : ''}`}>
        <small>{windowName(line)}</small>{line.usedPercent}%<i style={{ width: `${line.usedPercent}%` }} /></span>)}
  </button>;
}

function UsagePanel({ usage, loading, onRefresh }: { usage: OrchUsage | null; loading: boolean; onRefresh(): void }) {
  return <>
    <header><Icon name="chart" size={14} /><strong>계정별 남은 사용량</strong><button type="button" className="icon-btn" aria-label="새로고침" aria-busy={loading} onClick={onRefresh}><Icon name="refresh" size={13} /></button></header>
    {usage?.accounts.map(account => <section key={`${account.agent}:${account.account}`} className="orch-usage-account">
      <h4><Icon name={account.agent} size={13} /><span>{account.name}</span>{account.plan && <em className="plan">{account.plan}</em>}{account.default && <small>기본</small>}</h4>
      {account.windows?.map(line => <div key={line.window} className="usage-row">
        <div><span>{line.window}</span><b className="graded" style={usageHueStyle(line.usedPercent)}>{line.leftPercent}% 남음</b></div>
        <progress className="graded" style={usageHueStyle(line.usedPercent)} value={line.leftPercent} max={100} aria-label={`${line.window} 남은 비율`} />
        {line.resetsAt && <small>{resetText(line)} 후 초기화, {new Date(line.resetsAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}</small>}
      </div>)}
      {account.billing !== 'subscription' && <p className="usage-note">{account.credit?.allowed ? `API 키, 쓴 비용 ${money(account.credit.spentUsd ?? 0)}${account.credit.capUsd ? ` / 상한 ${money(account.credit.capUsd)}` : ''}` : 'API 키, 설정에서 크레딧을 허용하지 않았어요.'}</p>}
      {account.billing === 'subscription' && !account.windows?.length && <p className="usage-note">{account.error ?? account.note ?? '플랜 한도를 알 수 없어요.'}</p>}
      {account.stopped?.map(rule => <p key={rule} className="usage-note warn">{rule}</p>)}
    </section>)}
    {usage && !usage.accounts.length && <p className="usage-note">등록된 계정이 없어요.</p>}
    {!usage && <p className="usage-note">읽는 중…</p>}
  </>;
}

type Props = { orch: Orchestrator; state: OrchState; board: Board | null; active: boolean; layout: 'board' | 'columns'; onLayout(layout: 'board' | 'columns'): void; colors: boolean; usageStyle: UsageStyle };
export const OrchStatusBar = memo(function OrchStatusBar({ orch, state, board, active, layout, onLayout, colors, usageStyle }: Props) {
  const { usage, loading, refresh } = useOrchUsage(orch.id, active), panel = `orch-usage-${useId()}`;
  const max = orch.config.runners?.maxActive ?? state.settings.runners.maxActive, counts = runnerCounts(board, max), cost = board?.totals.costUsd ?? 0;
  const shown = (usage?.accounts ?? []).filter(account => account.billing === 'subscription' || account.credit?.allowed);
  const sameAgent = (agent: string) => shown.filter(account => account.agent === agent).length > 1;
  return <footer className="statusbar orch-status" data-feedback-region="오케스트레이션 상태바">
    <div className="status-left" />
    <div className="status-right">
      <span className="stat" title={`최대 ${max}개`}><Icon name="hub" size={13} />러너 <b>{counts.live}/{max}</b></span>
      {counts.working > 0 && <span className="stat orch-stat-work" title="작업 중인 러너"><i className="orch-dot" aria-hidden="true" />작업 중 {counts.working}</span>}
      {counts.waiting > 0 && <span className="stat" title="다음 지시를 기다리는 러너">대기 {counts.waiting}</span>}
      {counts.asking > 0 && <span className="stat warn" title="사용자의 확인을 기다리는 러너"><Icon name="alert" size={12} />확인 필요 {counts.asking}</span>}
      <span className="stat" title="러너 누적 비용">누적 <b>{money(cost)}</b></span>
      {shown.map(account => <AccountChip key={`${account.agent}:${account.account}`} account={account} named={sameAgent(account.agent)} colors={colors} style={usageStyle} panel={panel} loading={loading} />)}
      {!shown.length && <button type="button" className="stat usage warn" popoverTarget={panel} aria-label="계정별 남은 사용량 보기" aria-busy={loading}><Icon name="chart" size={13} />{usage ? '사용량 정보 없음' : '사용량 읽는 중'}</button>}
      <div id={panel} popover="auto" className="usage-detail orch-usage-detail" role="dialog" aria-label="계정별 남은 사용량" onToggle={event => placeAbove(event, 'right')}><UsagePanel usage={usage} loading={loading} onRefresh={refresh} /></div>
      <IconButton icon="splitH" label={layout === 'board' ? '채팅을 왼쪽으로' : '채팅을 오른쪽으로'} onClick={() => onLayout(layout === 'board' ? 'columns' : 'board')} />
    </div>
  </footer>;
});
