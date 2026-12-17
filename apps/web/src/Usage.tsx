import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { api } from './api';
import { dataSaver } from './transport';
import { usageHue } from './Editor';
import { placePopover } from './popover-place';

// The plan-limit readings of the login a project's agent CLI uses. Shared by the bottom status bar and the chat tab's usage ring.
// `share`: the part of the weekly limit this model window may use (Fable), when the account says.
export type UsageWindow = { key: string; label: string; percent: number; resetsAt: number | null; share?: number };
// Extra-usage credit (Claude): a null limit means no cap is set, so only the amount spent is known.
export type UsageCredit = { used: number; limit: number | null; percent: number | null; currency: string };
export type CodexCredits = { balance: number | null; unlimited: boolean; hasCredits: boolean; limit?: { used: number; limit: number; percent: number; resetsAt: number | null } };
const credits = (value: number) => value.toLocaleString('ko-KR', { maximumFractionDigits: 1 });
export const codexCreditsLabel = (value: CodexCredits) => value.limit ? `${value.limit.percent}%` : value.unlimited ? '무제한' : value.balance !== null ? credits(value.balance) : value.hasCredits ? '잔액 있음' : '0';
export type Usage = { provider: 'claude' | 'codex' | 'cursor' | 'grok'; windows: UsageWindow[]; credit?: UsageCredit | null; codexCredits?: CodexCredits | null; plan: string; tier?: string; source: 'api' | 'log' | 'headers' | 'stream' | null; at: number; readAt?: number; error: string | null; note?: string; account: { dir: string; from: 'process' | 'direnv' | 'server' | 'chat' } };
export const accountSources = { process: '실행 중인 에이전트', direnv: '프로젝트 .envrc', server: '앱 환경', chat: '이 채팅' };
export const defaultAccountDir = { claude: '~/.claude', codex: '~/.codex', cursor: 'Cursor 로그인(기기)', grok: '~/.grok' };
export const usageStatusKeys: Record<Usage['provider'], string[]> = { claude: ['session', 'weekly'], codex: ['session', 'weekly'], cursor: ['auto', 'api', 'total', 'grok'], grok: ['weekly', 'daily', 'monthly', 'period'] };
export const usageStatusShort: Record<string, string> = { session: '5h', weekly: '주', total: '전체', grok: 'Grok', auto: 'Cursor', api: '기타', 'on-demand': '추가', fable: 'FB' };
export { barWindows, defaultUsageMeters, headlinePercent, missingMeters, usageMeterCatalog, usageMetersOf } from './usage-meters';
export type { UsageStyle } from './usage-meters';

/** Cursor 상태바: 모델 풀( Cursor / 기타 ) 우선, Grok는 Cursor·전체와 %가 같으면 생략. */
export function cursorUsageCompact(windows: UsageWindow[]): UsageWindow[] {
  const byKey = Object.fromEntries(windows.map(item => [item.key, item]));
  const auto = byKey.auto, total = byKey.total, grok = byKey.grok;
  const grokDistinct = grok && grok.percent !== auto?.percent && grok.percent !== total?.percent;
  const order = ['auto', 'api', 'total', ...(grokDistinct ? ['grok' as const] : [])];
  const picked = order.map(key => byKey[key]).filter(Boolean) as UsageWindow[];
  return (picked.length ? picked : windows).slice(0, 3);
}
export const money = (amount: number, currency = 'USD') => new Intl.NumberFormat('ko-KR', { style: 'currency', currency, maximumFractionDigits: amount % 1 ? 2 : 0 }).format(amount);
export const untilReset = (at: number) => {
  const minutes = Math.max(0, Math.round((at - Date.now()) / 60000)), days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
  return days ? `${days}일 ${hours}시간` : hours ? `${hours}시간 ${minutes % 60}분` : `${minutes}분`;
};
export const usageHueStyle = (percent: number) => ({ '--usage-hue': usageHue(percent) } as CSSProperties);

// Cursor keeps its last API reading on this device so it can show a value while the server is queried.
const USAGE_CACHE = 'ade:usage-last', USAGE_CACHE_MS = 24 * 60 * 60_000;
// Keyed by project too: a project's .envrc may sign its agent in to another account.
function cachedUsage(key: string): Usage | null {
  try {
    const all = JSON.parse(localStorage.getItem(USAGE_CACHE) || '{}'), item = all[key];
    return item && Date.now() - item.savedAt < USAGE_CACHE_MS ? item.usage : null;
  } catch { return null; }
}
function cacheUsage(key: string, usage: Usage) {
  try {
    const all = JSON.parse(localStorage.getItem(USAGE_CACHE) || '{}');
    all[key] = { usage, savedAt: Date.now() };
    localStorage.setItem(USAGE_CACHE, JSON.stringify(all));
  } catch { /* private mode or full storage: the bar just waits for the reading */ }
}
// Share concurrent reads across meters. Only Cursor reuses a completed response.
const SHARED_MS = dataSaver ? 180_000 : 10_000;
const shared = new Map<string, { at: number; reading: Promise<Usage>; pending: boolean }>();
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

// `account`: a chat's own account (agent-accounts.js); without it the project's CLI login, as before. Two chats of one project on different
// accounts read (and share) different numbers. `chatId`: that chat's folder, so a CLI login's headers land on the meter that is showing it.
function readUsage(provider: Usage['provider'], projectId: string, force: boolean, account?: string, chatId?: string): Promise<Usage> {
  const input = { provider, force, projectId, ...(account && { account }), ...(chatId && { chatId }) };
  const key = usagePrefix(provider, account) + projectId + (chatId ? `\0${chatId}` : ''), hit = shared.get(key);
  if (!force && hit && (hit.pending || (provider === 'cursor' && Date.now() - hit.at < SHARED_MS))) return hit.reading;
  const reading = api<Usage>('usage/status', input);
  const entry = { at: Date.now(), reading, pending: true };
  shared.set(key, entry);
  const remove = () => { if (shared.get(key) === entry) shared.delete(key); };
  void reading.then(() => { entry.pending = false; if (provider !== 'cursor') remove(); }, remove);
  return reading;
}
export function useUsage(provider: Usage['provider'], projectId: string, active: boolean, refresh: number, account?: string, chatId?: string) {
  const own = account && account !== 'cli' ? account : undefined;
  const cacheKey = `${provider}:${projectId}${own ? `:${own}` : ''}${chatId ? `:${chatId}` : ''}`;
  const [result, setResult] = useState(() => ({ key: cacheKey, usage: provider === 'cursor' ? cachedUsage(cacheKey) : null }));
  const [loading, setLoading] = useState(false);
  const latest = useRef(0);
  if (result.key !== cacheKey) setResult({ key: cacheKey, usage: provider === 'cursor' ? cachedUsage(cacheKey) : null });
  const load = useCallback((force = false) => {
    const request = ++latest.current;
    setLoading(force);
    return readUsage(provider, projectId, force, own, chatId).then(value => {
      if (request === latest.current) {
        setResult({ key: cacheKey, usage: value });
        if (provider === 'cursor' && value?.windows?.length) cacheUsage(cacheKey, value);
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
    tick(); const timer = setInterval(tick, dataSaver ? SHARED_MS : Math.min(refresh, 15) * 1000);
    const show = () => { if (!document.hidden) { last = 0; tick(); } };
    if (provider !== 'cursor') document.addEventListener('visibilitychange', show);
    return () => { live = false; clearInterval(timer); document.removeEventListener('visibilitychange', show); };
  }, [load, active, provider, refresh]);
  return { usage: result.usage, loading, load };
}

// Length of each limit window, to place "now" on its bar. A window without a known length (Cursor pools, odd Codex windows) has no marker.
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

/** Usage against the time line, in percentage points (ahead = usage - elapsed): 여유 (usage up to 10%, or 4 under the line or more),
 *  주의 (from 4 under to 8 over), 경고 (8 to 15 over), 위험 (more than 15 over). */
export function paceLevel(percent: number, elapsed: number) {
  const ahead = percent - elapsed;
  if (percent <= 10 || ahead <= -4) return { id: 'ok', label: '여유' } as const;
  if (ahead <= 8) return { id: 'warn', label: '주의' } as const;
  if (ahead <= 15) return { id: 'alert', label: '경고' } as const;
  return { id: 'danger', label: '위험' } as const;
}

// One bar per limit window: label, pace badge, reset time, percent. The white line on the bar is how much of the window's time has passed;
// the badge says how far usage is ahead of it (see paceLevel).
export function UsageRows({ windows, colors }: { windows: UsageWindow[]; colors: boolean }) {
  if (!windows.length) return <p className="usage-note">표시할 한도 정보가 없습니다.</p>;
  return <>{windows.map(item => {
    const elapsed = elapsedPercent(item), pace = elapsed === null ? null : paceLevel(item.percent, elapsed);
    return <div key={item.key} className="usage-row">
      <div><span className="usage-row-name">{item.label}{elapsed !== null && pace && <em className={`usage-pace-badge ${pace.id}`} title={`기간 ${Math.round(elapsed)}% 경과, 사용량 ${item.percent}%`}>{pace.label}</em>}</span><b className={colors ? 'graded' : ''} style={colors ? usageHueStyle(item.percent) : undefined}>{item.percent}%</b></div>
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
