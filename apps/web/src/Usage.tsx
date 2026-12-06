import { useCallback, useEffect, useState, type CSSProperties } from 'react';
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
export type Usage = { provider: 'claude' | 'codex' | 'cursor'; windows: UsageWindow[]; credit?: UsageCredit | null; codexCredits?: CodexCredits | null; plan: string; tier?: string; source: 'api' | 'log' | 'headers' | 'stream' | null; at: number; readAt?: number; error: string | null; note?: string; account: { dir: string; from: 'process' | 'direnv' | 'server' } };
export const accountSources = { process: '실행 중인 에이전트', direnv: '프로젝트 .envrc', server: '앱 환경' };
export const defaultAccountDir = { claude: '~/.claude', codex: '~/.codex', cursor: 'Cursor 로그인(기기)' };
export const usageStatusKeys: Record<Usage['provider'], string[]> = { claude: ['session', 'weekly'], codex: ['session', 'weekly'], cursor: ['auto', 'api', 'total', 'grok'] };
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

// Reads `usage/status` now and then. Hidden projects keep their last reading; showing them again refreshes it, since the agent may have changed accounts.
// The last reading of each login is kept on this device, so the bar shows numbers at once (a phone reads them through its PC, which takes
// a moment) and the next reading replaces them. A reading older than a day is not shown.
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
// Every meter of one agent and project in this window (the status bar, each chat's share) shares a reading: on the desktop for a few seconds, so
// the meters polling side by side ask once; saving data for 3 minutes (the server reuses one that long anyway). A turn's start and end still
// read afresh (use-usage-share.ts).
const SHARED_MS = dataSaver ? 180_000 : 10_000;
const shared = new Map<string, { at: number; reading: Promise<Usage> }>();
// `account`: a chat's own account (agent-accounts.js); without it the project's CLI login, as before. Two chats of one project on different
// accounts read (and share) different numbers.
function readUsage(provider: Usage['provider'], projectId: string, force: boolean, account?: string): Promise<Usage> {
  const input = { provider, force, projectId, ...(account && { account }) };
  const key = `${provider}:${projectId}:${account ?? ''}`, hit = shared.get(key);
  if (!force && hit && Date.now() - hit.at < SHARED_MS) return hit.reading;
  const reading = api<Usage>('usage/status', input);
  shared.set(key, { at: Date.now(), reading });
  reading.catch(() => { if (shared.get(key)?.reading === reading) shared.delete(key); });
  return reading;
}
export function useUsage(provider: Usage['provider'], projectId: string, active: boolean, refresh: number, account?: string) {
  const cacheKey = account && account !== 'cli' ? `${provider}:${projectId}:${account}` : `${provider}:${projectId}`, own = account && account !== 'cli' ? account : undefined;
  const [usage, setUsage] = useState<Usage | null>(() => cachedUsage(cacheKey)), [loading, setLoading] = useState(false);
  const [shownKey, setShownKey] = useState(cacheKey);
  if (shownKey !== cacheKey) { setShownKey(cacheKey); setUsage(cachedUsage(cacheKey)); }
  const load = useCallback((force = false) => {
    setLoading(force);
    return readUsage(provider, projectId, force, own).then(value => { setUsage(value); if (value?.windows?.length) cacheUsage(cacheKey, value); return value; }, () => undefined).finally(() => setLoading(false));
  }, [provider, projectId, own, cacheKey]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    // The server reuses a reading for 3 minutes whatever the interval, so polling often is cheap; what it buys is that an account switch
    // (`direnv allow`, a new .envrc) shows up within seconds instead of after the whole refresh period. That is something the user does in
    // this window, so a window in the background (another one has the focus) reads only once per refresh period.
    let last = 0;
    const tick = () => {
      if (!live || document.hidden || (!document.hasFocus() && Date.now() - last < refresh * 1000)) return;
      last = Date.now(); void load();
    };
    tick(); const timer = setInterval(tick, dataSaver ? SHARED_MS : Math.min(refresh, 15) * 1000);
    return () => { live = false; clearInterval(timer); };
  }, [load, active, refresh]);
  return { usage, loading, load };
}

// One bar per limit window: label, reset time, percent.
export function UsageRows({ windows, colors }: { windows: UsageWindow[]; colors: boolean }) {
  if (!windows.length) return <p className="usage-note">표시할 한도 정보가 없습니다.</p>;
  return <>{windows.map(item => <div key={item.key} className="usage-row">
    <div><span>{item.label}</span><b className={colors ? 'graded' : ''} style={colors ? usageHueStyle(item.percent) : undefined}>{item.percent}%</b></div>
    <progress className={colors ? 'graded' : ''} style={colors ? usageHueStyle(item.percent) : undefined} value={item.percent} max={100} aria-label={`${item.label} 사용률`} />
    {item.resetsAt && <small>{untilReset(item.resetsAt)} 후 초기화, {new Date(item.resetsAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}</small>}
    {item.share !== undefined && <small>주간 한도의 {item.share}%까지 쓸 수 있음</small>}
  </div>)}</>;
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
