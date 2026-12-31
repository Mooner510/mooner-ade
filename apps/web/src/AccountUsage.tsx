// 계정별 사용량: a chat that uses several accounts (여러 계정, AccountRotation.tsx: the ones it goes through and the ones it hands work to, whichever tool they belong to) shows
// what is used on each of them in the bottom status bar, one chip per account in the order they are used, as the orchestration mode's bar does (orchestration/StatusBar.tsx).
// A press opens all of them. Any other chat has the one chip of its account (Workspace.tsx UsageStat).
import { memo, useCallback, useEffect, useId, useState } from 'react';
import { accountKey, toolName, type UsedAccount } from './account-rotation';
import { Icon } from './Icon';
import { barWindows, CodexCreditRow, codexCreditsLabel, CreditRow, defaultUsageMeters, headlinePercent, money, placeAbove, refreshUsageMeters, UsageRows, usageHueStyle, usageStatusShort, useUsage, type Usage, type UsageStyle } from './Usage';
import { accountNameParts, readingAge, currentWindows } from './usage-account';
import { openUsageReview } from './usage-review-open';

// `showSession`: whether the Claude plan has a 5-hour window (a setting); Codex tells it itself. `current`: accountKey of the account the chat runs on.
type Shared = { projectId: string; active: boolean; refresh: number; colors: boolean; showSession: boolean };
const toolOf = (account: UsedAccount) => account.agent ?? 'claude';
const windowsOf = (usage: Usage | null, account: UsedAccount, showSession: boolean) => usage ? currentWindows(usage.windows).filter(item => item.key !== 'session' || showSession || toolOf(account) !== 'claude') : [];
// Why there is no number, or that it is an old one.
const noteOf = (usage: Usage | null, account: UsedAccount) => account.signedOut ? '로그아웃된 계정입니다.' : usage?.error ? usage.error : '';

export const AccountUsageChip = memo(function AccountUsageChip({ account, accounts, current, meters, style = 'bar', ...shared }: Shared & { account: UsedAccount; accounts: UsedAccount[]; current: string; meters?: Partial<Record<Usage['provider'], string[]>>; style?: UsageStyle }) {
  const { projectId, active, refresh, colors, showSession } = shared, here = accountKey(account) === current, tool = toolOf(account), { name, mark } = accountNameParts(account);
  const { usage, loading } = useUsage(tool, projectId, active, refresh, account.id), panel = `usage-${useId()}`, [open, setOpen] = useState(false);
  const chosen = meters?.[tool] ?? defaultUsageMeters[tool], windows = barWindows(windowsOf(usage, account, showSession), chosen, true), credit = chosen.includes('credit') ? usage?.credit : null, codex = chosen.includes('credit') ? usage?.codexCredits : null;
  const age = readingAge(usage), note = noteOf(usage, account), empty = !windows.length && !credit && !codex, word = here ? '지금 쓰는 계정' : account.roles?.length ? `역할: ${account.roles.join(', ')}` : '';
  const peak = headlinePercent(windows, true, [credit?.percent, codex?.limit?.percent]) ?? 0, level = empty && usage ? 'warn' : colors ? '' : peak >= 95 ? 'full' : peak >= 80 ? 'warn' : '';
  return <>
    <button className={`stat usage ${level}`} data-usage-style={style} data-current={here || undefined} data-stale={age ? '' : undefined} popoverTarget={panel} aria-label={`${toolName[tool]} ${account.label}${word && `, ${word}`}, 계정별 사용량 보기`} title={[`${toolName[tool]}, ${account.label}${word && ` (${word})`}`, age && `${age} 전에 읽은 값`, note].filter(Boolean).join('\n')} aria-busy={loading}>
      <Icon name={tool} size={13} /><small className="usage-account-name">{name}</small>{mark && <small className="usage-account-mark">{mark}</small>}
      {windows.map(item => <span key={item.key} className={`usage-window ${colors ? 'graded' : ''}`} style={colors ? usageHueStyle(item.percent) : undefined}><small className={item.key === 'fable' ? 'fable' : undefined}>{usageStatusShort[item.key] ?? item.label}</small>{item.percent}%<i style={{ width: `${item.percent}%` }} /></span>)}
      {codex && <span className={`usage-window ${colors && codex.limit ? 'graded' : ''}`} style={colors && codex.limit ? usageHueStyle(codex.limit.percent) : undefined}><small>크레딧</small>{codexCreditsLabel(codex)}{codex.limit && <i style={{ width: `${codex.limit.percent}%` }} />}</span>}
      {credit && <span className={`usage-window ${colors && credit.percent !== null ? 'graded' : ''}`} style={colors && credit.percent !== null ? usageHueStyle(credit.percent) : undefined}><small>크레딧</small>{credit.percent !== null ? `${credit.percent}%` : money(credit.used, credit.currency)}{credit.percent !== null && <i style={{ width: `${credit.percent}%` }} />}</span>}
      {empty && <span className="usage-window">{usage ? '—' : '…'}</span>}
    </button>
    <div id={panel} popover="auto" className="usage-detail account-usage" role="dialog" aria-label="계정별 사용량" onToggle={event => { setOpen((event as unknown as { newState: string }).newState === 'open'); placeAbove(event as unknown as { newState: string; currentTarget: HTMLElement }); }}>
      {open && <AccountUsageList {...shared} accounts={accounts} current={current} onReview={() => { document.getElementById(panel)?.hidePopover(); openUsageReview(); }} />}
    </div>
  </>;
});

// Every account with its windows, their resets and its plan: what a chip opens, and what the phone's usage sheet shows (Workspace.tsx MobileStatus). Read again as it opens.
export function AccountUsageList({ accounts, current, onReview, ...shared }: Shared & { accounts: UsedAccount[]; current: string; onReview(): void }) {
  const [turn, setTurn] = useState(1), [busy, setBusy] = useState(0);
  const onBusy = useCallback((by: number) => setBusy(value => value + by), []);
  return <>
    <header><Icon name="chart" size={14} /><div className="usage-title"><strong>계정별 사용량</strong></div>
      <button className="icon-btn" aria-label="새로고침" aria-busy={busy > 0} onClick={() => setTurn(value => value + 1)}><Icon name="refresh" size={13} /></button></header>
    {accounts.map(account => <AccountUsageBlock key={accountKey(account)} {...shared} account={account} here={accountKey(account) === current} turn={turn} onBusy={onBusy} />)}
    <button type="button" className="usage-more" onClick={onReview}>기록 보기</button>
  </>;
}

function AccountUsageBlock({ account, here, turn, onBusy, projectId, refresh, colors, showSession }: Shared & { account: UsedAccount; here: boolean; turn: number; onBusy(by: number): void }) {
  const tool = toolOf(account), { usage, load } = useUsage(tool, projectId, true, refresh, account.id), windows = windowsOf(usage, account, showSession), age = readingAge(usage), note = noteOf(usage, account);
  // The chip on the bar takes the new reading too.
  useEffect(() => { onBusy(1); void load(true).then(() => refreshUsageMeters(tool, account.id)).finally(() => onBusy(-1)); }, [turn, load, onBusy, tool, account.id]);
  return <section className="account-usage-block" data-current={here || undefined}>
    <h5><Icon name={tool} size={13} /><span>{account.label}</span>{usage?.plan && <em className="plan">{usage.plan}</em>}{here ? <small>지금 쓰는 계정</small> : account.roles && <small>역할: {account.roles.join(', ')}</small>}</h5>
    {windows.length > 0 && <UsageRows windows={windows} colors={colors} />}
    {usage?.credit && <CreditRow credit={usage.credit} colors={colors} />}
    {usage?.codexCredits && <CodexCreditRow value={usage.codexCredits} colors={colors} />}
    {!usage ? <p className="usage-note">불러오는 중…</p> : <>
      {age && <p className="usage-note warn">{age} 전에 읽은 값</p>}
      {note ? <p className="usage-note warn">{note}</p> : !windows.length && !usage.credit && !usage.codexCredits && <p className="usage-note">표시할 한도 정보가 없습니다.</p>}
    </>}
  </section>;
}
