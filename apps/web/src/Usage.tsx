import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { api } from './api';
import { dataSaver } from './transport';
import { usageHue } from './Editor';
import { Icon } from './Icon';
import { placePopover } from './popover-place';

// The plan-limit readings of the login a project's agent CLI uses. Shared by the bottom status bar and the chat tab's usage ring.
// `share`: the part of the weekly limit this model window may use (Fable), when the account says.
export type UsageWindow = { key: string; label: string; percent: number; resetsAt: number | null; share?: number };
// Extra-usage credit (Claude): a null limit means no cap is set, so only the amount spent is known.
export type UsageCredit = { used: number; limit: number | null; percent: number | null; currency: string };
export type CodexCredits = { balance: number | null; unlimited: boolean; hasCredits: boolean; limit?: { used: number; limit: number; percent: number; resetsAt: number | null } };
const credits = (value: number) => value.toLocaleString('ko-KR', { maximumFractionDigits: 1 });
export const codexCreditsLabel = (value: CodexCredits) => value.limit ? `${value.limit.percent}%` : value.unlimited ? '무제한' : value.balance !== null ? credits(value.balance) : value.hasCredits ? '잔액 있음' : '0';
export type Usage = { provider: 'claude' | 'codex' | 'grok'; windows: UsageWindow[]; credit?: UsageCredit | null; codexCredits?: CodexCredits | null; plan: string; tier?: string; source: 'api' | 'log' | 'headers' | 'stream' | null; at: number; readAt?: number; error: string | null; note?: string; account: { dir: string; from: 'process' | 'direnv' | 'server' | 'chat'; label?: string; kind?: string; hint?: string; org?: string } };
export const accountSources = { process: '실행 중인 에이전트', direnv: '프로젝트 .envrc', server: '앱 환경', chat: '이 채팅' };
export const defaultAccountDir = { claude: '~/.claude', codex: '~/.codex', grok: '~/.grok' };
export const usageStatusKeys: Record<Usage['provider'], string[]> = { claude: ['session', 'weekly'], codex: ['session', 'weekly'], grok: ['weekly', 'daily', 'monthly', 'period'] };
export const usageStatusShort: Record<string, string> = { session: '5h', weekly: '주', fable: 'FB' };
export { barWindows, defaultUsageMeters, headlinePercent, missingMeters, stripWindows, usageMeterCatalog, usageMetersOf } from './usage-meters';
export type { UsageStyle } from './usage-meters';

export const money = (amount: number, currency = 'USD') => new Intl.NumberFormat('ko-KR', { style: 'currency', currency, maximumFractionDigits: amount % 1 ? 2 : 0 }).format(amount);
export const untilReset = (at: number) => {
  const minutes = Math.max(0, Math.round((at - Date.now()) / 60000)), days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
  return days ? `${days}일 ${hours}시간` : hours ? `${hours}시간 ${minutes % 60}분` : `${minutes}분`;
};
export const usageHueStyle = (percent: number) => ({ '--usage-hue': usageHue(percent) } as CSSProperties);

const USAGE_POLL_MS = dataSaver ? 180_000 : 10_000;
// Share concurrent reads across meters.
const shared = new Map<string, { reading: Promise<Usage>; pending: boolean }>();
const listeners = new Set<(provider: Usage['provider'], account: string) => void>();
const usagePrefix = (provider: Usage['provider'], account?: string) => `${provider}\0${account ?? 'cli'}\0`;

export function subscribeUsageChanges(listener: (provider: Usage['provider'], account: string) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function refreshUsageMeters(provider: Usage['provider'], account: string) {
  const prefix = usagePrefix(provider, account);
  for (const key of shared.keys()) if (key.startsWith(prefix)) shared.delete(key);
  for (const listener of listeners) listener(provider, account);
}

// `account`: a chat's own account (agent-accounts.js); without it the login of the folder the project's terminals use. Two chats of one project on different
// accounts read (and share) different numbers. `chatId`: that chat's folder, so the headers of a login kept there land on the meter that is showing it.
function readUsage(provider: Usage['provider'], projectId: string, force: boolean, account?: string, chatId?: string): Promise<Usage> {
  const input = { provider, force, projectId, ...(account && { account }), ...(chatId && { chatId }) };
  const key = usagePrefix(provider, account) + projectId + (chatId ? `\0${chatId}` : ''), hit = shared.get(key);
  if (!force && hit?.pending) return hit.reading;
  const reading = api<Usage>('usage/status', input);
  const entry = { reading, pending: true };
  shared.set(key, entry);
  const remove = () => { if (shared.get(key) === entry) shared.delete(key); };
  void reading.then(remove, remove);
  return reading;
}
export function useUsage(provider: Usage['provider'], projectId: string, active: boolean, refresh: number, account?: string, chatId?: string) {
  const own = account && account !== 'cli' ? account : undefined;
  const cacheKey = `${provider}:${projectId}${own ? `:${own}` : ''}${chatId ? `:${chatId}` : ''}`;
  const [result, setResult] = useState<{ key: string; usage: Usage | null }>(() => ({ key: cacheKey, usage: null }));
  const [loading, setLoading] = useState(false);
  const latest = useRef(0);
  if (result.key !== cacheKey) setResult({ key: cacheKey, usage: null });
  const load = useCallback((force = false) => {
    const request = ++latest.current;
    setLoading(force);
    return readUsage(provider, projectId, force, own, chatId).then(value => {
      if (request === latest.current) {
        setResult({ key: cacheKey, usage: value });
      }
      return value;
    }, () => undefined).finally(() => { if (request === latest.current) setLoading(false); });
  }, [provider, projectId, own, chatId, cacheKey]);
  useEffect(() => {
    if (!active) return;
    return subscribeUsageChanges((changed, account) => {
      if (changed === provider && account === (own ?? 'cli') && !document.hidden) void load();
    });
  }, [active, provider, own, load]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    // Poll for account changes and for providers or sessions that have no active stream.
    let last = 0;
    const tick = () => {
      if (!live || document.hidden || (!document.hasFocus() && Date.now() - last < refresh * 1000)) return;
      last = Date.now(); void load();
    };
    tick(); const timer = setInterval(tick, dataSaver ? USAGE_POLL_MS : Math.min(refresh, 15) * 1000);
    const show = () => { if (!document.hidden) { last = 0; tick(); } };
    document.addEventListener('visibilitychange', show);
    return () => { live = false; clearInterval(timer); document.removeEventListener('visibilitychange', show); };
  }, [load, active, provider, refresh]);
  return { usage: result.usage, loading, load };
}

// Length of each limit window, to place "now" on its bar. A window without a known length (odd Codex windows) has no marker.
const HOUR = 3600_000, WINDOW_MS: Record<string, number> = { session: 5 * HOUR, weekly: 7 * 24 * HOUR, fable: 7 * 24 * HOUR, daily: 24 * HOUR };
const windowLength = (item: UsageWindow) => {
  if (item.key !== 'monthly' || !item.resetsAt) return WINDOW_MS[item.key];
  const end = new Date(item.resetsAt), start = new Date(end);
  start.setMonth(start.getMonth() - 1);
  return end.getTime() - start.getTime();
};
/** Share (0-100) of the window that has passed, or null when it cannot be told. */
export function elapsedPercent(item: UsageWindow, now = Date.now()) {
  const length = windowLength(item);
  if (!length || !item.resetsAt || item.resetsAt <= now) return null;
  return Math.min(100, Math.max(0, (1 - (item.resetsAt - now) / length) * 100));
}

/** Usage against the time line (the share of the window that has passed). From 98% used: three skulls, whatever the time.
 *  Otherwise 여유 under 33% used or under the line. On or over the line, by how much of what the line left is used too (usage - elapsed, of 100 - elapsed):
 *  under 66% used, 주의 below 40% of it and 경고 from there; from 66% used, 주의 below 33%, 경고 below 66%, then 위험. */
export function paceLevel(percent: number, elapsed: number | null) {
  if (percent >= 98) return { id: 'skull', label: '한도 소진 임박' } as const;
  if (elapsed === null) return null;
  const over = percent - elapsed, left = 100 - elapsed;
  if (percent < 33 || over < 0) return { id: 'ok', label: '여유' } as const;
  if (over * 100 < left * (percent < 66 ? 40 : 33)) return { id: 'warn', label: '주의' } as const;
  if (percent < 66 || over * 100 < left * 66) return { id: 'alert', label: '경고' } as const;
  return { id: 'danger', label: '위험' } as const;
}

// One bar per limit window: label, pace badge, reset time, percent. The white line on the bar is how much of the window's time has passed;
// the badge says how usage stands against it (see paceLevel).
export function UsageRows({ windows, colors }: { windows: UsageWindow[]; colors: boolean }) {
  if (!windows.length) return <p className="usage-note">표시할 한도 정보가 없습니다.</p>;
  return <>{windows.map(item => {
    const elapsed = elapsedPercent(item), pace = paceLevel(item.percent, elapsed), skull = pace?.id === 'skull';
    return <div key={item.key} className="usage-row">
      <div><span className="usage-row-name">{item.label}{pace && <em className={`usage-pace-badge ${pace.id}`} role={skull ? 'img' : undefined} aria-label={skull ? pace.label : undefined} title={`${elapsed === null ? '' : `기간 ${Math.round(elapsed)}% 경과, `}사용량 ${item.percent}%`}>{skull ? [0, 1, 2].map(index => <Icon key={index} name="skull" size={11} />) : pace.label}</em>}</span><b className={colors ? 'graded' : ''} style={colors ? usageHueStyle(item.percent) : undefined}>{item.percent}%</b></div>
      <span className="usage-bar">
        <progress className={colors ? 'graded' : ''} style={colors ? usageHueStyle(item.percent) : undefined} value={item.percent} max={100} aria-label={`${item.label} 사용률`} />
        {elapsed !== null && <i className="usage-pace" style={{ left: `${elapsed}%` }} aria-hidden="true" />}
      </span>
      {item.resetsAt && <small>{untilReset(item.resetsAt)} 후 초기화, {new Date(item.resetsAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}</small>}
      {item.share !== undefined && <small>주간 한도의 {item.share}%까지 쓸 수 있음</small>}
    </div>;
  })}</>;
}

export function CreditRow({ credit, colors }: { credit: UsageCredit; colors: boolean }) {
  const { used, limit, percent, currency } = credit;
  if (limit === null || percent === null) return <div className="usage-row"><div><span>추가 사용 크레딧</span><b>{money(used, currency)}</b></div><small>월 한도 없음, 이번 달 사용액</small></div>;
  return <div className="usage-row">
    <div><span>추가 사용 크레딧</span><b className={colors ? 'graded' : ''} style={colors ? usageHueStyle(percent) : undefined}>{percent}%</b></div>
    <progress className={colors ? 'graded' : ''} style={colors ? usageHueStyle(percent) : undefined} value={percent} max={100} aria-label="추가 사용 크레딧 사용률" />
    <small>{money(used, currency)} / {money(limit, currency)}, 월 한도</small>
  </div>;
}

// Light-dismiss popover in the top layer, so no overflow clipping cuts it off; opened by the element before it, placed above it.
// When there is not enough room above, it opens below instead, and it never grows past the room it has (it scrolls inside).
export function placeAbove(event: { newState: string; currentTarget: HTMLElement }, align: 'left' | 'right' = 'left', gap = 14) {
  if (event.newState !== 'open') return;
  const menu = event.currentTarget;
  placePopover(menu, menu.previousElementSibling as HTMLElement, { align, gap });
}

// Codex credits like Claude's extra usage: a bar with used / limit when a spend limit exists, else the balance.
export function CodexCreditRow({ value, colors }: { value: CodexCredits; colors: boolean }) {
  const { limit } = value;
  if (!limit) return <div className="usage-row"><div><span>남은 크레딧</span><b>{codexCreditsLabel(value)}</b></div></div>;
  return <div className="usage-row">
    <div><span>크레딧</span><b className={colors ? 'graded' : ''} style={colors ? usageHueStyle(limit.percent) : undefined}>{limit.percent}%</b></div>
    <progress className={colors ? 'graded' : ''} style={colors ? usageHueStyle(limit.percent) : undefined} value={limit.percent} max={100} aria-label="크레딧 사용률" />
    <small>{credits(limit.used)} / {credits(limit.limit)} 크레딧, 남은 {credits(Math.max(0, limit.limit - limit.used))}{limit.resetsAt ? `, ${untilReset(limit.resetsAt)} 후 초기화` : ''}</small>
  </div>;
}
