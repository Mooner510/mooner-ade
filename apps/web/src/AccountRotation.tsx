// 여러 계정 (설정 › AI 툴 › 여러 계정): the Claude and Codex accounts in one list, whichever tool they belong to. 돌려쓰기 goes on with the next one at a limit, 역할
// (AccountRoles.tsx) hands a kind of work to one of them, 아티팩트를 모을 계정 keeps every artifact on one. All of it is off until the user turns it on. The server side:
// account-rotation.js (which account has room), chat-cross.js (the move to the other tool), account-roles.js and artifact-account.js. A chat's account menu (ChatStatus.tsx)
// has them too: its switch is for that chat alone, everything else there is the settings' own.
import { useEffect, useState } from 'react';
import { AccountRoles } from './AccountRoles';
import { api } from './api';
import type { AgentAccount, AgentAccounts } from './ChatStatus';
import type { ChatState } from './chat-model';
import { accountDetail } from './usage-account';
import { accountKey, accountTools, applyRotation, moveRotation, planAccount, rotationItem, rotationRows, toolName, type AccountRotation, type AccountTool, type RotationAccount } from './account-rotation';
import type { Settings } from './Editor';
import { Icon, IconButton } from './Icon';
import { Row } from './settings-rows';
import { Dropdown } from './views';
import './account-rotation.css';

// The user's own limit of one window. Empty: none, the account is used until the provider stops it. Saved when the box is left: "8" on the way to "80" must not hold a chat.
function Percent({ label, value, disabled, onCommit }: { label: string; value?: number; disabled?: boolean; onCommit(value: number | undefined): void }) {
  const [draft, setDraft] = useState(value === undefined ? '' : String(value));
  useEffect(() => setDraft(value === undefined ? '' : String(value)), [value]);
  const take = () => {
    const text = draft.trim(), next = text === '' ? undefined : Number(text);
    if (next !== undefined && !(Number.isInteger(next) && next >= 1 && next <= 100)) { setDraft(value === undefined ? '' : String(value)); return; }
    if (next !== value) onCommit(next);
  };
  return <input type="number" inputMode="numeric" min={1} max={100} step={1} placeholder="없음" aria-label={label} value={draft} disabled={disabled}
    onChange={event => setDraft(event.target.value)} onBlur={take} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />;
}

export type AccountSettings = Pick<Settings, 'accountRotation' | 'artifactAccount' | 'accountRoles'>;
export type SetSetting = <K extends keyof AccountSettings>(key: K, value: Settings[K]) => void;

/** An account and the tool it belongs to, and the ones new chats start with. */
export type ToolAccount = AgentAccount & { agent: AccountTool };
export type AccountDefaults = Partial<Record<AccountTool, string | null>>;
export const toolAccounts = (status: AgentAccounts): ToolAccount[] => accountTools.flatMap(agent => (status.agents[agent]?.accounts ?? []).map(account => ({ ...account, agent })));
export const accountDefaults = (status: AgentAccounts): AccountDefaults => ({ claude: status.agents.claude?.defaultId, codex: status.agents.codex?.defaultId });
/** How a control names an account out loud: one e-mail may be signed in with both tools. */
export const accountSpoken = (accounts: ToolAccount[]) => { const both = new Set(accounts.map(account => account.agent)).size > 1; return (account: ToolAccount) => both ? `${toolName[account.agent]} ${account.label}` : account.label; };

// The accounts in the order they are used, each with its own limits. `compact`: in a chat's account menu, which names their logins right above.
function RotationList({ accounts, rotation, save, compact }: { accounts: ToolAccount[]; rotation: AccountRotation; save(next: AccountRotation): void; compact?: boolean }) {
  const rows = rotationRows(rotation, accounts), spoken = accountSpoken(accounts), change = (account: ToolAccount, patch: Partial<RotationAccount>) => save(applyRotation(rotation, accounts, account, patch));
  return <ol className={`rotation-list${compact ? ' compact' : ''}`} aria-label="돌려쓸 계정과 우선순위">
    {rows.map((row, at) => { const name = spoken(row.account); return <li key={accountKey(row.account)} className="rotation-item" data-off={!row.use || undefined}>
      <span className="rotation-order">
        <IconButton icon="arrowUp" label={`${name} 우선순위 올리기`} size={13} disabled={at === 0} onClick={() => save(moveRotation(rotation, accounts, row.account, -1))} />
        <IconButton icon="arrowDown" label={`${name} 우선순위 내리기`} size={13} disabled={at === rows.length - 1} onClick={() => save(moveRotation(rotation, accounts, row.account, 1))} />
      </span>
      <span className="account-icon"><Icon name={row.account.agent} size={compact ? 13 : 16} /></span>
      <span className="account-text"><strong>{row.account.label}</strong>{!compact && <small>{accountDetail(row.account) || ' '}</small>}</span>
      {compact && row.account.kind === 'token' && !row.account.label.includes('토큰') && <span className="account-badge muted">토큰</span>}
      <span className="rotation-limits">
        <label>5시간<Percent label={`${name} 5시간 한도 %`} value={row.item.session} disabled={!row.use} onCommit={session => change(row.account, { session })} />%</label>
        <label>주간<Percent label={`${name} 주간 한도 %`} value={row.item.weekly} disabled={!row.use} onCommit={weekly => change(row.account, { weekly })} />%</label>
      </span>
      <input type="checkbox" role="switch" className="account-switch" aria-label={`${name} 돌려쓰기에 사용`} checked={row.use} onChange={event => change(row.account, { off: event.target.checked ? undefined : true })} />
    </li>; })}
  </ol>;
}

// Artifacts need a login of their own CLI folder: a token has none (artifact-account.js).
const artifactHomes = (accounts: ToolAccount[]) => accounts.filter(account => account.kind === 'claude-login');
function ArtifactAccountPicker({ accounts, value, onChange }: { accounts: ToolAccount[]; value: string; onChange(value: string): void }) {
  const homes = artifactHomes(accounts);
  return <Dropdown label="아티팩트를 모을 계정" value={homes.some(account => account.id === value) ? value : ''}
    options={[{ value: '', label: '모으지 않음', hint: '채팅이 쓰는 계정에 만듭니다' }, ...homes.map(account => ({ value: account.id, label: account.label, hint: accountDetail(account) }))]}
    onChange={onChange} />;
}

/** The page 여러 계정 of 설정 › AI 툴: it reads the accounts itself and follows them while it is open. */
export function AccountsSettings({ settings, set }: { settings: Settings; set: SetSetting }) {
  const [status, setStatus] = useState<AgentAccounts | null>(null), [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    const read = () => void api<AgentAccounts>('agent-accounts/status').then(found => { if (alive) { setStatus(found); setError(''); } }, (cause: Error) => { if (alive) setError(cause.message); });
    const names = ['ade-accounts-changed', 'ade-agent-settings-changed'];
    read(); for (const name of names) window.addEventListener(name, read);
    return () => { alive = false; for (const name of names) window.removeEventListener(name, read); };
  }, []);
  if (!status) return error ? <p className="setting-note" role="alert">{error}</p> : null;
  return <AccountRotationSettings accounts={toolAccounts(status)} defaults={accountDefaults(status)} settings={settings} set={set} />;
}

export function AccountRotationSettings({ accounts, defaults, settings, set }: { accounts: ToolAccount[]; defaults: AccountDefaults; settings: Settings; set: SetSetting }) {
  const rotation = settings.accountRotation, rows = rotationRows(rotation, accounts), used = rows.filter(row => row.use && !row.account.signedOut).length;
  const save = (next: AccountRotation) => set('accountRotation', next);
  return <>
    <p className="setting-note">Claude와 Codex에 등록한 계정을 한곳에서 정합니다. 계정은 각 AI 툴의 탭에서 추가합니다. 오케스트레이터와 스케줄러의 채팅에는 적용되지 않습니다.</p>
    <h4 className="setting-group">돌려쓰기</h4>
    <Row title="여러 계정 돌려쓰기" hint="채팅의 계정이 한도에 닿으면 같은 대화를 다음 계정에서 이어서 진행합니다. 다른 AI의 계정으로 넘어가면 모델도 그 AI의 것으로 바뀝니다. 바꿀 때마다 대화 전체를 한 번 다시 읽어 사용량이 듭니다. 채팅마다 입력창 위의 계정 메뉴에서 따로 켜고 끌 수 있습니다.">
      <input type="checkbox" role="switch" aria-label="여러 계정 돌려쓰기" checked={rotation.on} disabled={!rotation.on && rows.length < 2}
        onChange={event => save({ ...rotation, on: event.target.checked, accounts: rotation.accounts.length || !event.target.checked ? rotation.accounts : firstList(accounts, defaults) })} />
    </Row>
    {rows.length < 2 ? <p className="account-empty">구독 계정이 2개 이상 있어야 돌려쓸 수 있습니다. API 키는 한도가 없어 제외합니다.</p>
      : <div className="rotation">
        <p className="setting-note">위에 있는 계정부터 씁니다. 사용률이 정한 %에 닿으면 다음 계정으로 넘어가고, 비워 두면 한도를 끝까지 씁니다.</p>
        <RotationList accounts={accounts} rotation={rotation} save={save} />
        {rotation.on && used < 2 && <p className="setting-note rotation-warn" role="status">쓸 수 있는 계정이 {used}개라 돌려쓰지 않습니다. 2개 이상 켜 주세요.</p>}
        <p className="setting-note">모든 계정이 한도에 닿으면 멈추고, 가장 먼저 풀리는 시각을 채팅에 표시합니다. 그때 자동으로 이어서 하려면 채팅 설정의 ‘한도 초기화 뒤 이어서 하기’를 켜세요.</p>
      </div>}
    <h4 className="setting-group">역할</h4>
    <p className="setting-note">일의 종류마다 맡을 계정을 정합니다. 채팅의 AI가 해당하는 일을 스스로 그 계정에 맡기고, 결과를 받아 대화를 이어 갑니다. 맡긴 일의 사용량은 그 계정에서 나갑니다. 돌려쓰기를 꺼도 적용됩니다.</p>
    <AccountRoles accounts={accounts} roles={settings.accountRoles} save={next => set('accountRoles', next)} />
    {artifactHomes(accounts).length > 0 && <Row title="아티팩트를 모을 계정" hint="채팅이 어느 계정을 쓰든 아티팩트를 이 Claude 계정에 만들고 고칩니다. 다른 계정에 있던 비공개 페이지는 고칠 수 없습니다. 커넥터와 MCP는 채팅이 쓰는 계정을 그대로 따릅니다.">
      <ArtifactAccountPicker accounts={accounts} value={settings.artifactAccount} onChange={value => set('artifactAccount', value)} />
    </Row>}
  </>;
}

// 여러 계정 in a chat's account menu. The switch is this chat's alone: a choice that says what the setting says is no choice of its own, the chat follows the setting again.
// `accounts`: null until the menu has read them. `set`: absent where the settings cannot be saved (a device that may not), and only the switch is left.
export type RotationSetter = (value: boolean | null) => Promise<unknown>;
// `current`: accountKey of the account the chat runs on. `agent`: its tool, whose accounts the list starts with when it is made here.
export function RotationMenu({ rotation, current, accounts, defaults = {}, agent = 'claude', settings, set, onRotate }: { rotation: NonNullable<ChatState['rotation']>; current?: string; accounts: ToolAccount[] | null; defaults?: AccountDefaults; agent?: AccountTool; settings: AccountSettings; set?: SetSetting; onRotate: RotationSetter }) {
  const [asked, setAsked] = useState<boolean | null>(null), on = asked ?? rotation.on, saved = settings.accountRotation;
  useEffect(() => setAsked(null), [rotation.on, rotation.chat]); // the server's word is in
  const used = rotation.accounts.length, edit = accounts && set ? accounts : null, plans = edit?.filter(planAccount).length ?? 0;
  const choose = (next: boolean) => {
    if (next && edit && !saved.accounts.length) set!('accountRotation', { ...saved, accounts: firstList(edit, defaults, agent) });
    setAsked(next); onRotate(next === saved.on ? null : next).catch(() => setAsked(null));
  };
  const word = on ? used < 2 ? `쓸 수 있는 계정이 ${used}개라 돌려쓰지 않습니다. ${edit ? '아래' : '설정'}에서 2개 이상 켜 주세요.`
    : current && !rotation.accounts.some(account => accountKey(account) === current) ? '지금 계정은 돌려쓸 계정이 아니어서 한도에 닿아도 바꾸지 않습니다.'
    : `한도에 닿으면 다음 계정에서 이어서 진행합니다.${rotation.chat === null ? '' : ' 이 채팅만 켰습니다.'}`
    : edit && plans < 2 ? '구독 계정이 2개 이상 있어야 합니다.' : used < 2 && !edit ? '설정에서 쓸 계정을 2개 이상 켜야 합니다.' : rotation.chat === null ? '이 채팅에서만 켤 수 있습니다.' : '이 채팅만 껐습니다.';
  return <div className="usage-rotation">
    <label className="usage-rotate">
      <span>여러 계정 돌려쓰기<small>{word}</small></span>
      <input type="checkbox" role="switch" className="account-switch" checked={on} disabled={!on && (edit ? plans : used) < 2} onChange={event => choose(event.target.checked)} />
    </label>
    {on && edit && plans > 0 && <div className="usage-rotation-list">
      <RotationList compact accounts={edit} rotation={saved} save={next => set!('accountRotation', next)} />
      <small>위에 있는 계정부터 정한 %까지 쓰고, 비워 두면 한도를 끝까지 씁니다. 순서와 한도는 모든 채팅에 적용됩니다.</small>
    </div>}
    {edit && edit.length > 0 && <div className="usage-roles">
      <span>역할<small>해당하는 일은 이 계정에 맡깁니다. 모든 채팅에 적용됩니다.</small></span>
      <AccountRoles compact accounts={edit} roles={settings.accountRoles} save={next => set!('accountRoles', next)} />
    </div>}
    {edit && artifactHomes(edit).length > 0 && <div className="usage-artifacts">
      <span>아티팩트를 모을 계정<small>모든 채팅에 적용됩니다.</small></span>
      <ArtifactAccountPicker accounts={edit} value={settings.artifactAccount} onChange={value => set!('artifactAccount', value)} />
    </div>}
  </div>;
}

// What the list starts as when it is turned on for the first time: every plan account, those of `first` before the other tool's, and of each tool the default one first.
const firstList = (accounts: ToolAccount[], defaults: AccountDefaults, first: AccountTool = 'claude'): RotationAccount[] => {
  const place = (account: ToolAccount) => (account.agent === first ? 0 : 2) + (account.id === defaults[account.agent] ? 0 : 1);
  return accounts.filter(planAccount).sort((one, other) => place(one) - place(other)).map(rotationItem);
};
