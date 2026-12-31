import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { api } from './api';
import { placeAbove } from './Usage';
import { accountDetail, accountIcon, accountKindWord } from './usage-account';
import { accountDefaults, RotationMenu, toolAccounts, type AccountDefaults, type RotationSetter, type ToolAccount } from './AccountRotation';
import { accountKey, toolName, type AccountTool } from './account-rotation';
import { Icon } from './Icon';
import { chatStatusLayout, usageHue, type Settings } from './Editor';
import { useMobile } from './mobile';
import { shortAccountName } from './account-name';
import { LimitButton, type LimitSetter } from './LimitButton';
import { costKinds, costPart, costSplit } from './cost-split';
import { compact, dollars, contextGauge, contextPendingText, contextPercent, contextReported, contextWindow, duration, fillFormat, displayCost, displayModel, limitChip, modelAppearance, permissionLabel, permissionModeColor, statusLabelsKo, type ChatState } from './chat-model';

// The chat tab's status line: only items that read the conversation. Branch, changes, usage, clock, CPU, memory and path live in the bottom status bar.
export type ChatStatusContext = { state: ChatState; share?: string | null };
type Def = {
  label: string; hint?: string; icon: string; format: string;
  // A second icon + text group after the main one (tokens: the cache icon with cache writes ↑ and reads ↓). Hidden when `show` says no.
  extra?: { icon: string; format: string; tip: string; show?(context: ChatStatusContext): boolean };
  tip?(context: ChatStatusContext): string;
  // `{token}` values for the template; the item is hidden when this returns null.
  values(context: ChatStatusContext): Record<string, string> | null;
  // 0 (green) to 120 (red) hue, for items that grade like the usage windows.
  hue?(context: ChatStatusContext): number | undefined;
  color?(context: ChatStatusContext): string | undefined;
};

// Tooltip lines that say what each token kind cost (an estimate that adds up to the reported total). Without a total, only the title.
const costTip = (state: ChatState, title: string, money: boolean) => {
  const split = costSplit(state.tokens, state.costUsd, state.model), total = state.costUsd ?? 0, sessions = money ? sessionLines(state) : [];
  const kinds = split ? costKinds.filter(([kind]) => split[kind] > 0).map(([kind, name]) => `${name} ${money ? costPart(split[kind], total, dollars) : `${Math.round(split[kind] / total * 100)}%`}`) : [];
  if (sessions.length) return [title, ...sessions, ...(split ? ['---', '전체 비용의 종류별 추정', ...kinds] : [])].join('\n');
  return split ? [`${title}, 종류별 추정`, ...kinds].join('\n') : title;
};
// After a /clear the total is told apart: what came before, and the conversation since (the one just cleared until a message is sent).
const sessionLines = ({ costSessions: parts, liveCostUsd }: ChatState) => parts ? [`이전 채팅 ${displayCost(parts.previous)}`, `${parts.fresh ? '직전' : '현재'} 채팅 ${displayCost(parts.session, liveCostUsd)}`] : [];
// Title and one detail line; StatBox draws them inline with a divider (누적 토큰 / 캐시 토큰).
const statTipInline = (title: string, detail: string) => `${title}\n${detail}`;
// An orchestrator counts its runners too: the figures are over every model, and the tooltip lists them per model.
const shownTokens = (state: ChatState) => state.group?.tokens ?? state.tokens;
const totalTokens = (state: ChatState) => { const { input, output, cacheRead, cacheCreate } = shownTokens(state); return input + output + cacheRead + cacheCreate; };
const groupModelName = (row: NonNullable<ChatState['group']>['models'][number]) => row.model ? displayModel(row.model, row.agent as ChatState['agent']) : `${row.agent} 기본 모델`;
// Rows with tab-separated cells draw as a table in StatBox (header first, a "합계" first cell marks the total row).
const groupTokenTip = (state: ChatState) => {
  const group = state.group, full = (n: number) => n.toLocaleString('ko-KR');
  if (!group) return `누적 토큰 ${full(totalTokens(state))}\n↑ 입력, ↓ 출력`;
  const sum = (t: { input: number; output: number; cacheRead: number; cacheCreate: number }) => t.input + t.output + t.cacheRead + t.cacheCreate;
  const row = (name: string, t: { input: number; output: number; cacheRead: number; cacheCreate: number }) => [name, compact(t.input), compact(t.output), compact(t.cacheRead), compact(t.cacheCreate), compact(sum(t))].join('\t');
  return [`누적 토큰 ${full(totalTokens(state))}, 하위 러너 ${group.runners}개 포함`,
    ['모델', '입력', '출력', '캐시 읽기', '캐시 쓰기', '합계'].join('\t'),
    ...group.models.map(m => row(groupModelName(m), m.tokens)),
    row('합계', group.tokens)].join('\n');
};
// Cost split: the orchestrator's own chat and its runners (retired ones too), then per model, as a table like the token tip.
const groupCostTip = (group: NonNullable<ChatState['group']>) => {
  const own = group.ownCostUsd ?? 0, runners = group.runnersCostUsd ?? Math.max(0, group.costUsd - own);
  return [`누적 비용 ${displayCost(group.costUsd)}, 하위 러너 ${group.runners}개 포함`,
    ['구분', '비용'].join('\t'), ['오케스트레이터', displayCost(own)].join('\t'), [`러너 ${group.runners}개`, displayCost(runners)].join('\t'),
    ...group.models.filter(row => row.costUsd > 0).map(row => [groupModelName(row), displayCost(row.costUsd)].join('\t')),
    ['합계', displayCost(group.costUsd)].join('\t')].join('\n');
};
const costEstimateTip = (state: ChatState) => {
  const sessions = sessionLines(state);
  return ['누적 비용 추정', ...sessions, ...(sessions.length ? ['---'] : []), `확정 ${displayCost(state.costUsd ?? 0)}, 집계 중 ${displayCost(0, state.liveCostUsd)}`].join('\n');
};

export const chatStatusDefs: Record<string, Def> = {
  status: { label: '진행 상태', icon: 'bolt', format: '{status}', values: ({ state }) => ({ status: state.pending ? `승인 대기 ${state.pending}` : statusLabelsKo[state.status] }),
    hint: '대기 중, 응답 중, 승인 대기' },
  model: { label: '모델', icon: 'smart_toy', format: '{model}', values: ({ state }) => ({ model: displayModel(state.model, state.agent), id: state.model ?? '' }), hint: '{model} 짧은 이름, {id} 전체 모델 ID', color: ({ state }) => modelAppearance(state.model, state.agent).color,
    tip: ({ state }) => state.model ? `모델 ID\n${state.model}` : '모델' },
  mode: { label: '권한 모드', icon: 'shield', format: '{mode}', values: ({ state }) => ({ mode: permissionLabel(state.permissionMode, state.agent), id: state.permissionMode }),
    color: ({ state }) => permissionModeColor(state.permissionMode),
    tip: () => '권한 모드' },
  context: { label: '컨텍스트 사용률', icon: 'data_usage', format: '{percent}%, {used}/{window}',
    values: ({ state }) => {
      const gauge = contextGauge(state);
      return { percent: String(gauge.percent), used: compact(gauge.used), window: compact(gauge.basis) };
    },
    hue: ({ state }) => usageHue(contextPercent(state)),
    color: ({ state }) => contextGauge(state).autoCompact ? 'var(--term-magenta)' : undefined,
    hint: '마지막 응답까지 쌓인 토큰 ÷ 기준 창(Auto Compact 창, 없으면 최대 컨텍스트). {percent} {used} {window}',
    tip: () => '컨텍스트 사용률\n사용 토큰 / 기준 창' },
  tokens: { label: '토큰', icon: 'token', format: '↑{input} ↓{output}', values: ({ state }) => ({ input: compact(shownTokens(state).input), output: compact(shownTokens(state).output), cache: compact(shownTokens(state).cacheRead), cacheWrite: compact(shownTokens(state).cacheCreate), total: compact(totalTokens(state)) }),
    extra: { icon: 'database', format: '↑{cacheWrite} ↓{cache}', tip: statTipInline('누적 캐시 토큰', '↑ 쓰기, ↓ 읽기'), show: ({ state }) => shownTokens(state).cacheRead + shownTokens(state).cacheCreate > 0 },
    tip: ({ state }) => groupTokenTip(state),
    hint: '이 채팅의 누적 토큰. Claude는 서브 에이전트 사용량도 포함합니다. 캐시 아이콘 뒤는 ↑캐시 쓰기 ↓캐시 읽기. {input} {output} {cache}(캐시 읽기) {cacheWrite}(캐시 쓰기) {total}' },
  cost: { label: '비용', icon: 'payments', format: '{cost}', values: ({ state }) => ({ cost: state.group ? displayCost(state.group.costUsd, state.liveCostUsd) : state.costUsd === null ? '미제공' : displayCost(state.costUsd, state.liveCostUsd) }),
    hint: '이 채팅의 누적 비용(USD). Claude의 집계 중인 토큰은 공개 요금으로 추정하고, 결과가 도착하면 보고 금액을 반영합니다.',
    tip: ({ state }) => state.group ? groupCostTip(state.group) : state.liveCostUsd ? costEstimateTip(state) : costTip(state, '이 채팅에서 든 비용 (USD)', true) },
  // Until a turn has been measured (and always on an API key, or for Codex) the item names what this chat is billed against; the measured share replaces it.
  share: { label: '사용량 기여도', icon: 'speed', format: '{share}', values: ({ state, share }) => ({ share: usageBasis(state, share) }),
    tip: ({ state }) => costTip(state, '사용량 기여도', false),
    hint: 'API 키 채팅은 ‘API Usage’(토큰 과금), 구독 계정 채팅은 측정 전 ‘Plan Usage’로 표시하고, 측정되면 이 채팅이 플랜 한도에서 차지한 %p(추정)로 바뀝니다. Claude/Codex는 5시간과 주간입니다.' },
  turns: { label: '턴 수', icon: 'forum', format: '{turns}턴', values: ({ state }) => ({ turns: String(state.turns) }) },
  duration: { label: '누적 소요 시간', icon: 'timer', format: '{time}', values: ({ state }) => ({ time: duration(state.durationMs) }), tip: () => '누적 응답 시간' },
  session: { label: '세션 ID', icon: 'tag', format: '{short}', values: ({ state }) => state.sessionId ? { short: state.sessionId.slice(0, 8), id: state.sessionId } : null,
    tip: ({ state }) => `세션 ID\n${state.sessionId}` },
};
// What a chat's usage is counted against: an API key's tokens, or a login's plan (its measured share once there is one).
// Until a turn has been measured the item names what the chat is billed against; the measured share of the plan limits replaces it.
export const usageBasis = (state: ChatState, share?: string | null) => state.apiKey ? 'API Usage' : share || 'Plan Usage';
export const chatStatusLabels: Record<string, string> = Object.fromEntries(Object.entries(chatStatusDefs).map(([id, def]) => [id, def.label]));

export const chatItemView = (id: string, context: ChatStatusContext): { text: string; icon: string; color?: string; tip?: string; extra?: { text: string; icon: string; tip: string } } | null => {
  const def = chatStatusDefs[id]; if (!def) return null;
  const values = def.values(context); if (!values) return null;
  const { state } = context;
  // Grok Build has no plan meter yet: nothing to name under "Plan Usage".
  if (id === 'share' && state.agent === 'grok') return null;
  // Claude key chats show account spend in API Usage, with this chat's cost in its popover.
  if (id === 'cost' && (state.costUsd === null || state.apiKey === true && state.agent === 'claude') || id === 'tokens' && state.capabilities?.tokens === false) return null;
  if (id === 'context') {
    if (state.capabilities?.context === false) return null;
    if (state.contextTokens === null) return { text: '컨텍스트 갱신 대기', icon: def.icon, tip: contextPendingText };
    if (!contextReported(state)) return null;
  }
  const hue = def.hue?.(context);
  const extra = def.extra && (def.extra.show?.(context) ?? true) ? { text: fillFormat(def.extra.format, values), icon: def.extra.icon, tip: def.extra.tip } : undefined;
  return { text: fillFormat(def.format, values), icon: def.icon, extra, tip: def.tip?.(context), color: def.color?.(context) ?? (hue !== undefined ? `hsl(${hue} 65% var(--usage-l, 55%))` : undefined) };
};

// What a tooltip says: a title with one line, several lines, or a table (tab-separated rows, header first).
const tipParts = (tip?: string) => { const chunks = tip?.split('\n') ?? [], rest = chunks.slice(1).filter(line => line.length > 0); return { title: chunks[0] ?? '', rows: rest.filter(line => line.includes('\t')).map(line => line.split('\t')), lines: rest.filter(line => !line.includes('\t')) }; };
const TipTable = ({ rows }: { rows: string[][] }) => <table><thead><tr>{rows[0].map((cell, at) => <th key={at}>{cell}</th>)}</tr></thead><tbody>{rows.slice(1).map((cells, at) => <tr key={at} className={cells[0] === '합계' ? 'total' : undefined}>{cells.map((cell, col) => col === 0 ? <th key={col} scope="row">{cell}</th> : <td key={col}>{cell}</td>)}</tr>)}</tbody></table>;

// The phone's tokens and cache in one button (fitStatus shortens it): whatever is left of it on the line, pressing it lists every token figure.
const tokenPanelTip = (state: ChatState) => {
  if (state.group) return groupTokenTip(state);
  const { input, output, cacheRead, cacheCreate } = state.tokens;
  return ['누적 토큰', '구분\t토큰', `입력\t${compact(input)}`, `출력\t${compact(output)}`, `캐시 쓰기\t${compact(cacheCreate)}`, `캐시 읽기\t${compact(cacheRead)}`, `합계\t${compact(totalTokens(state))}`].join('\n');
};
function TokenButton({ state, align }: { state: ChatState; align: 'left' | 'right' }) {
  const popId = useId(), [open, setOpen] = useState(false), tokens = shownTokens(state), cached = tokens.cacheRead + tokens.cacheCreate > 0, { title, rows } = tipParts(tokenPanelTip(state));
  const icon = (name: string) => <span className="icon material-symbols-outlined" style={{ fontSize: 15 }} aria-hidden="true">{name}</span>;
  return <>
    <button type="button" className="stat chat-stat chat-stat-tokens tok" aria-label="토큰과 캐시" aria-haspopup="dialog" aria-expanded={open} aria-controls={popId} popoverTarget={popId}>
      <span className={cached ? 'tok-own' : 'tok-only'}>{icon('token')}<span className="tok-text">↑{compact(tokens.input)} ↓{compact(tokens.output)}</span></span>
      {cached && <span>{icon('database')}<span className="tok-write">↑{compact(tokens.cacheCreate)}</span><span className="tok-read">↓{compact(tokens.cacheRead)}</span></span>}
    </button>
    <span id={popId} popover="auto" role="dialog" aria-label="토큰과 캐시" className="chat-stat-tip chat-stat-tip-table" onToggle={event => { const toggle = event as unknown as { newState: string; currentTarget: HTMLElement }; setOpen(toggle.newState === 'open'); placeAbove(toggle, align, 8); }}>
      <strong>{title}</strong><TipTable rows={rows} />
    </span>
  </>;
}

// The phone's line keeps every item: while it is too wide it takes one more step, and the CSS of each step (mobile.css, data-fit~=) hides a little more.
// 1 tokens, 2 cache writes, 3 cache reads (only the icon stays), 4 the text of minor items, 5 the limit's, 6 a long account name, 7 the cost's, 8 the account's; 9 a second row.
const FIT_STEPS = 9;
function fitStatus(line: HTMLElement) {
  const style = getComputedStyle(line), room = line.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  if (room <= 0) return; // hidden
  const fits = (steps: number[]) => {
    line.dataset.fit = steps.join(' ');
    const widths = [...line.children].map(side => side.getBoundingClientRect().width).filter(Boolean);
    return widths.reduce((sum, width) => sum + width, 0) + 6 * (widths.length - 1) <= room;
  };
  const upTo = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, at) => from + at);
  let last = 0;
  while (last < FIT_STEPS && !fits(upTo(1, last))) last++;
  if (last <= 3 || last > 5) return; // past 5 the cost and the account give way too: they come before the token figures
  // A long text gave way (a limit's, say): the room it left goes back to the token figures.
  for (let tokens = 0; tokens <= 3; tokens++) if (fits([...upTo(1, tokens), ...upTo(4, last)])) return;
}

// The account list, for telling two accounts with the same name before the @ apart. Asked once and again when the accounts change.
let accountsAsked: Promise<AgentAccounts> | null = null;
if (typeof window !== 'undefined') window.addEventListener?.('ade-accounts-changed', () => { accountsAsked = null; });
function useAccountList(agent: 'claude' | 'codex', wanted: boolean) {
  const [list, setList] = useState<AgentAccount[] | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const load = () => { (accountsAsked ??= api<AgentAccounts>('agent-accounts/status')).then(status => { if (live) setList(status.agents[agent]?.accounts ?? []); }, () => { accountsAsked = null; }); };
    load(); window.addEventListener('ade-accounts-changed', load);
    return () => { live = false; window.removeEventListener('ade-accounts-changed', load); };
  }, [agent, wanted]);
  return list;
}

// One box of the status line. Hover or focus lights it and opens a tooltip in the top layer (the line clips its own overflow) that says what the value means.
function StatBox({ cls, icon, text, tip, color, align }: { cls: string; icon: string; text: string; tip?: string; color?: string; align: 'left' | 'right' }) {
  const pop = useRef<HTMLSpanElement>(null), popId = useId(), mobile = useMobile(), { title, rows, lines } = tipParts(tip);
  const open = () => { const el = pop.current; if (!el || el.matches(':popover-open')) return; el.showPopover(); placeAbove({ newState: 'open', currentTarget: el }, align, 6); };
  const close = () => { try { pop.current?.hidePopover(); } catch { /* already closed */ } };
  return <>
    <span className={`stat chat-stat ${cls}`} tabIndex={tip ? 0 : undefined} aria-describedby={tip ? popId : undefined} style={color ? { color } as CSSProperties : undefined} onMouseEnter={tip ? open : undefined} onMouseLeave={tip ? close : undefined} onFocus={tip ? open : undefined} onBlur={tip ? close : undefined}>
      <span className="icon material-symbols-outlined" style={{ fontSize: 15 }} aria-hidden="true">{icon}</span>
      {mobile ? <span className="stat-text">{text}</span> : text}
    </span>
    {tip && <span ref={pop} id={popId} popover="manual" role="tooltip" className={rows.length ? 'chat-stat-tip chat-stat-tip-table' : lines.length === 1 ? 'chat-stat-tip chat-stat-tip-inline' : 'chat-stat-tip'}>
      {rows.length ? <><strong>{title}</strong><TipTable rows={rows} /></> : lines.length === 1 ? <><strong>{title}</strong><span className="chat-stat-tip-sep" aria-hidden="true" /><span>{lines[0]}</span></> : <><strong>{title}</strong>{lines.map((line, at) => line === '---' ? <hr key={at} /> : <span key={at}>{line}</span>)}</>}
    </span>}
  </>;
}

// The usage item is a button and the switch: it names what this chat is billed against (Plan Usage, or API Usage with the money it has cost) and,
// pressed, lets the chat go on with the CLI plan or the API key. Switching is silent; the composer asks before the first message that would
// change the login of a chat that has had a turn (the two logins do not share a prompt cache). The key itself is registered in Settings > AI 툴.
// Claude's prompt-cache lifetime (Settings > AI 툴 too): Claude Code's own setting, so a terminal has it too. It applies to chats started or relaunched afterwards.
export const cacheTtlOptions: { value: CacheTtl; label: string; hint: string }[] = [
  { value: 'auto', label: '자동', hint: 'API 키는 5분, 구독은 1시간' },
  { value: '5m', label: '5분', hint: '캐시 쓰기 요금이 가장 낮음' },
  { value: '1h', label: '1시간', hint: '쓰기 요금 2배, 오래 쉬어도 캐시 유지' },
];
export type CacheTtl = 'auto' | '5m' | '1h';

/** The 자동 / 5분 / 1시간 choice and what the selected one costs, as the chat's usage panel shows it. */
export function CacheTtlPicker({ value, onChange }: { value: CacheTtl; onChange(value: CacheTtl): void }) {
  return <div className="usage-ttl-section">
    <div className="usage-ttl-head"><strong className="usage-head">캐시 유지 시간</strong><span className="usage-ttl-tag">다음 응답부터 적용</span></div>
    <span className="usage-ttl" role="radiogroup" aria-label="캐시 유지 시간">
      {cacheTtlOptions.map(option => <button key={option.value} type="button" role="radio" aria-checked={value === option.value} className="usage-ttl-option" onClick={() => onChange(option.value)}>{option.label}</button>)}
    </span>
    <span className="usage-ttl-hint">{cacheTtlOptions.find(option => option.value === value)?.hint}</span>
  </div>;
}

// The usage text fades in when what it names changes while it is shown (Plan Usage → a measured share, Plan ↔ API). A fresh mount does not fade:
// moving the item to the other side of the line (a layout change) mounts it again, and the keyframes run on every insertion.
function SwapText({ name, children }: { name: string; children: ReactNode }) {
  const [shown, setShown] = useState({ name, turn: 0 });
  if (shown.name !== name) setShown({ name, turn: shown.turn + 1 });
  // Nothing to show (an account is named and no share is measured yet): no empty box either, or its flex gap widens the space between the divider and the caret.
  if (children === null || children === undefined || children === false || children === '') return null;
  return <span key={shown.turn} className={shown.turn ? 'chat-stat-swap' : undefined}>{children}</span>;
}

// What Settings > AI 툴 holds for one agent (agent-accounts/status): logins and keys, in the order they were added; a login made with the CLI itself is one of them. No secret: a key shows its last four.
export type AccountKind = 'key' | 'token' | 'claude-login' | 'codex-login' | 'grok-login' | 'env';
export type AgentAccount = { id: string; kind: AccountKind; label: string; hint: string; identity?: { email?: string; plan?: string; org?: string }; locked?: boolean; unusable?: string; signedOut?: boolean; inPlace?: boolean; /* a token's end (ms), when it is known */ expiresAt?: number };
// Who the CLI in a terminal is signed in as (`id`, null: none of the list), and why that is not the chosen account while it is not.
export type TerminalAccount = { id: string | null; note?: string; code?: string };
export type AgentAccounts = { storage: 'keychain' | 'file'; locked: boolean; recovered?: string; cacheTtl: CacheTtl; agents: Record<'claude' | 'codex', { defaultId: string | null; accounts: AgentAccount[]; terminal?: TerminalAccount }>; use?: Record<string, Record<string, number>> };
export { accountDetail, accountIcon, accountKindWord };

// The usage item is a button and the switch: it names the account this chat runs on and what it is billed against (Plan Usage, or API Usage with the
// money it has cost) and, pressed, lists the accounts of Settings > AI 툴 to go on with. Only this chat changes; the next message resumes the same
// conversation on the account picked. Switching is silent; the composer asks before the first message on another account than the last turn ran on.
// A chat that goes through several accounts lists those of the other tool as well: the conversation is handed over to it (server chat-cross.js).
// Claude's prompt-cache lifetime (Settings > AI 툴 too): Claude Code's own setting, so a terminal has it too. It applies to chats started or relaunched afterwards.
type AccountPick = (account: string, agent: AccountTool) => void;
function UsageButton({ state, share, align, settings, onSettings, onAccountsSettings, onAccount, onRotate, onSettingsChange }: { state: ChatState; share?: string | null; align: 'left' | 'right'; settings: Settings; onSettings?(): void; onAccountsSettings?(): void; onAccount: AccountPick; onRotate?: RotationSetter; onSettingsChange?(patch: Partial<Settings>): void }) {
  const pop = useRef<HTMLSpanElement>(null), popId = useId(), [open, setOpen] = useState(false), [every, setEvery] = useState<ToolAccount[] | null>(null), [defaults, setDefaults] = useState<AccountDefaults>({}), [ttl, setTtl] = useState<CacheTtl>('auto');
  const key = state.apiKey === true, agent: AccountTool = state.agent === 'codex' ? state.agent : 'claude', locked = state.status !== 'idle', spent = state.apiCostUsd ?? 0;
  const live = state.liveCostUsd ?? 0;
  const rotate = state.rotation, current = state.account ?? null, split = costSplit(state.tokens, state.costUsd, state.model);
  const mobile = useMobile(), known = useAccountList(agent, mobile && Boolean(current?.label.includes('@')));
  const here = current && accountKey({ id: current.id, agent }), choose = (account: ToolAccount) => { if (!locked && accountKey(account) !== here) { onAccount(account.id, account.agent); pop.current?.hidePopover(); } };
  // The list is read as the menu opens, and again when something in the settings changes while it is open.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const read = () => void api<AgentAccounts>('agent-accounts/status').then(status => { if (alive) { setEvery(toolAccounts(status)); setDefaults(accountDefaults(status)); setTtl(status.cacheTtl ?? 'auto'); } }, () => { if (alive) setEvery(null); });
    read(); window.addEventListener('ade-accounts-changed', read);
    return () => { alive = false; window.removeEventListener('ade-accounts-changed', read); };
  }, [open]);
  // Its own tool's accounts, and of the other tool the ones it goes through.
  const own: ToolAccount[] = every?.filter(account => account.agent === agent) ?? (current && current.kind !== 'missing' ? [{ ...current, agent } as ToolAccount] : []);
  const over: ToolAccount[] = rotate?.on && onRotate ? rotate.accounts.filter(account => (account.agent ?? 'claude') !== agent).map(account => every?.find(one => accountKey(one) === accountKey(account)) ?? { ...account, agent: account.agent ?? 'claude' } as ToolAccount) : [];
  const chooseTtl = (value: CacheTtl) => { const before = ttl; setTtl(value); void api('agent-accounts/cache-ttl', { cacheTtl: value }).catch(() => setTtl(before)); };
  const openSettings = () => { pop.current?.hidePopover(); onSettings?.(); };
  const option = (account: ToolAccount) => { const chosen = accountKey(account) === here; return <button key={accountKey(account)} type="button" role="radio" aria-checked={chosen} className={`usage-option ${account.kind === 'key' ? 'api' : 'plan'}`} disabled={(locked && !chosen) || account.locked || account.signedOut} onClick={() => choose(account)}>
    <span className="icon material-symbols-outlined usage-option-icon" aria-hidden="true">{accountIcon[account.kind as AccountKind] ?? 'person'}</span>
    <span>{account.label}<small>{account.locked ? '키체인 잠김' : accountDetail(account)}</small></span>
    {chosen && <span className="icon material-symbols-outlined usage-check" aria-hidden="true">check</span>}
  </button>; };
  const group = (tool: AccountTool) => over.length > 0 && <span className="usage-group"><Icon name={tool} size={12} />{toolName[tool]}</span>;
  const icon = current ? accountIcon[current.kind] ?? 'person' : key ? 'key' : 'speed';
  return <>
    <button type="button" className={`stat chat-stat chat-stat-share usage-basis ${key ? 'api' : 'plan'}${current?.kind === 'missing' || current?.signedOut ? ' missing' : ''}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={popId} popoverTarget={popId} title={current ? `${current.label}${current.hint ? ` (${current.hint})` : ''}` : undefined}>
      <span className="icon material-symbols-outlined" style={{ fontSize: 15 }} aria-hidden="true">{icon}</span>
      {current && <span className="usage-account">{mobile ? shortAccountName(current, known) : current.label}</span>}
      {/* A key account's name already says it bills the API: only the money follows it. */}
      {/* With an account named, the words "Plan Usage" say nothing more: the chip shows the measured share once there is one, else only the account. */}
      <SwapText name={key ? 'API Usage' : share || (current ? '' : 'Plan Usage')}>{key ? <>{!current && 'API Usage '}<b className="usage-money">{displayCost(spent, live)}</b></> : share || (current ? null : 'Plan Usage')}</SwapText>
      <span className="icon material-symbols-outlined usage-caret" style={{ fontSize: 14 }} aria-hidden="true">expand_less</span>
    </button>
    <span ref={pop} id={popId} popover="auto" role="dialog" aria-label="이 채팅의 계정" className={`chat-stat-tip usage-panel${rotate && onRotate ? ' usage-panel-rotate' : ''}`} onToggle={event => { if (event.target !== event.currentTarget) return; const toggle = event as unknown as { newState: string; currentTarget: HTMLElement }; setOpen(toggle.newState === 'open'); placeAbove(toggle, align, 8); }}>
      <span className="usage-head-row">
        <strong className="usage-head">이 채팅의 계정</strong>
        {onSettings && <button type="button" className="usage-panel-action usage-settings" aria-label="계정 관리" title="계정 관리" onClick={openSettings}><span className="icon material-symbols-outlined" style={{ fontSize: 16 }} aria-hidden="true">settings</span></button>}
      </span>
      <span role="radiogroup" aria-label="계정" className="usage-accounts">
        {current?.kind === 'missing' && <button type="button" role="radio" aria-checked className="usage-option missing" disabled>
          <span>{current.label}<small>다른 계정을 고르세요</small></span>
        </button>}
        {group(agent)}{own.map(option)}
        {over.length > 0 && <>{group(agent === 'claude' ? 'codex' : 'claude')}{over.map(option)}<small className="usage-note">고르면 이 대화를 넘겨받아 그 AI의 모델로 이어 갑니다.</small></>}
        {onSettings && <button type="button" className="usage-option usage-add" onClick={openSettings}>
          <span className="icon material-symbols-outlined usage-option-icon" aria-hidden="true">add</span><span>계정 추가</span>
        </button>}
      </span>
      {rotate && onRotate && <RotationMenu rotation={rotate} current={here ?? undefined} agent={agent} accounts={every} defaults={defaults} settings={settings} set={onSettingsChange && ((key, value) => onSettingsChange({ [key]: value }))} onRotate={onRotate} />}
      {rotate && onRotate && onAccountsSettings && <button type="button" className="usage-option usage-add" onClick={() => { pop.current?.hidePopover(); onAccountsSettings(); }}>
        <span className="icon material-symbols-outlined usage-option-icon" aria-hidden="true">settings</span><span>여러 계정 설정 열기</span></button>}
      {agent === 'claude' ? <CacheTtlPicker value={ttl} onChange={chooseTtl} /> : <span className="usage-note">다음 메시지부터 이 채팅만 고른 계정으로 이어집니다.</span>}
      {key && agent === 'claude' && state.costUsd !== null && (live > 0 || dollars(state.costUsd) !== dollars(spent)) && <span className="usage-note">이 채팅의 누적 비용 {displayCost(state.costUsd, live)}</span>}
      {locked && <span className="usage-note">계정은 응답이 끝난 뒤 바꿀 수 있습니다.</span>}
      {split && <span className="usage-split"><strong>비용 구성, 추정</strong>{costKinds.filter(([kind]) => split[kind] > 0).map(([kind, name]) => <span key={kind}>{name}<b>{costPart(split[kind], state.costUsd ?? 0, dollars)}</b></span>)}</span>}
    </span>
  </>;
}

function ChatItem({ id, view, align, state, share, settings, onSettings, onAccountsSettings, onAccount, onRotate, onSettingsChange }: { id: string; view: NonNullable<ReturnType<typeof chatItemView>>; align: 'left' | 'right'; state: ChatState; share?: string | null; settings: Settings; onSettings?(): void; onAccountsSettings?(): void; onAccount?: AccountPick; onRotate?: RotationSetter; onSettingsChange?(patch: Partial<Settings>): void }) {
  const apiUsage = id === 'share' && state.apiKey, mobile = useMobile();
  if (mobile && id === 'tokens') return <TokenButton state={state} align={align} />;
  // The line may show only this item's icon on a phone: its tooltip then says the value too.
  const [head, ...more] = (view.tip ?? chatStatusLabels[id]).split('\n'), tip = mobile && !view.tip?.includes(view.text) ? [head, view.text, ...more].join('\n') : view.tip;
  return <>
    {id === 'share' && onAccount ? <UsageButton state={state} share={share} align={align} settings={settings} onSettings={onSettings} onAccountsSettings={onAccountsSettings} onAccount={onAccount} onRotate={onRotate} onSettingsChange={onSettingsChange} />
      : <StatBox cls={`chat-stat-${id}`} icon={apiUsage ? 'key' : view.icon} text={apiUsage ? `${view.text} ${displayCost(state.apiCostUsd ?? 0, state.liveCostUsd)}` : view.text} tip={tip} color={view.color} align={align} />}
    {view.extra && <StatBox cls={`chat-stat-${id}-extra`} icon={view.extra.icon} text={view.extra.text} tip={view.extra.tip} color={view.color} align={align} />}
  </>;
}

// The orchestrator's chat shows the same status line as any chat (the user's own chat status settings decide what is on it); the orchestration screen adds
// its own: `lead` first (the "대화" button) and `cost`, drawn in place of the cost item (same place, same icon) and opening the orchestration's cost window.
// `keep`: the chat's own items that stay on the line (the rest, tokens and cache among them, are in the cost chip's window), so the line stays short.
export type OrchStatusParts = { lead?: ReactNode; cost?(state: ChatState): ReactNode; keep?: string[] };

// `only`: show just these items (the start screen keeps only the usage item, in its usual place). `orch`: the orchestration screen's two extra chips (above).
// `onSettingsChange`: where this device may save the app's settings, for what the account menu manages (AccountRotation.tsx). `onAccountsSettings`: its page in the settings.
export function ChatStatusLine({ settings, context, only, onSettings, onAccountsSettings, onAccount, onRotate, onSettingsChange, onLimit, orch }: { settings: Settings; context: ChatStatusContext; only?: string[]; onSettings?(): void; onAccountsSettings?(): void; onAccount?: AccountPick; onRotate?: RotationSetter; onSettingsChange?(patch: Partial<Settings>): void; onLimit?: LimitSetter; orch?: OrchStatusParts }) {
  // The usage item cannot be switched off: a chat always shows which login pays for it.
  const layout = chatStatusLayout(settings), shown = new Set([...settings.chatStatusItems, 'share'].filter(id => (!only || only.includes(id)) && (!orch?.keep || orch.keep.includes(id)))), separator = settings.chatStatusSeparator;
  // Each item's view is computed once (it was computed again inside the item).
  const nodes = (ids: string[], align: 'left' | 'right') => ids.filter(id => shown.has(id)).flatMap(id => { const view = chatItemView(id, context); if (view && id === 'cost' && orch?.cost) return [{ id, node: orch.cost(context.state) }]; return view ? [{ id, node: <ChatItem id={id} view={view} align={align} state={context.state} share={context.share} settings={settings} onSettings={onSettings} onAccountsSettings={onAccountsSettings} onAccount={onAccount} onRotate={onRotate} onSettingsChange={onSettingsChange} /> }] : []; });
  const render = (list: { id: string; node: ReactNode }[]) => list.map((item, index) => <Fragment key={item.id}>{index > 0 && separator && <span className="chat-sep" aria-hidden="true">{separator}</span>}{item.node}</Fragment>);
  // This chat's own limit: always reachable here (a quiet icon until one is set), and shown whenever one is set, whatever the status line settings say.
  const mobile = useMobile(), line = useRef<HTMLElement>(null), fitted = useRef('');
  useLayoutEffect(() => {
    const el = line.current; if (!el) return;
    if (!mobile) { delete el.dataset.fit; fitted.current = ''; return; }
    // Only what is drawn on the line and its width matter: a render that changed neither measures nothing.
    const key = [...el.querySelectorAll('.stat, .chat-sep')].map(item => `${item.className}${item.textContent}`).join('|') + el.clientWidth;
    if (key !== fitted.current) { fitted.current = key; fitStatus(el); }
  });
  useEffect(() => {
    const el = line.current; if (!el || !mobile) return;
    const watch = new ResizeObserver(() => fitStatus(el)); watch.observe(el);
    let live = true; void document.fonts?.ready.then(() => { if (live) fitStatus(el); });
    return () => { live = false; watch.disconnect(); };
  }, [mobile]);
  return <footer ref={line} className="statusbar chat-statusbar" aria-label="채팅 상태 표시줄">
    <div className="status-left">{orch?.lead}{render(nodes(layout.left, 'left'))}{!only && onLimit && <LimitButton state={context.state} setLimit={onLimit} align="left" costShown={shown.has('cost') && chatItemView('cost', context) !== null} />}</div>
    <div className="status-right">{render(nodes(layout.right, 'right'))}</div>
  </footer>;
}
