// 역할 (설정 › AI 툴 › 여러 계정, and in a chat's account menu): which account does which kind of work, and with what model. The chat's AI reads this list and hands such work over
// by itself (server account-roles.js, which also says what the setting may hold). None by default.
import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { accountKey, toolName, type AccountRole } from './account-rotation';
import type { ToolAccount } from './AccountRotation';
import { displayModel, effortLabel } from './chat-model';
import { Icon, IconButton } from './Icon';
import { EffortSelect, fitEffort, ModelSelect } from './ModelSelect';
import { accountDetail } from './usage-account';
import { Dropdown } from './views';
import './account-rotation.css';

const MAX_ROLES = 12, NAME = 40, WORK = 300; // account-roles.js validAccountRoles
// The first role is offered filled in: pictures are what a Codex account can make and a Claude one cannot.
const FIRST = { name: '이미지·리소스', work: '이미지, 아이콘, 텍스처 같은 그림 리소스를 만들거나 고치는 일' };
const roleAccount = (role: AccountRole) => accountKey({ id: role.account, agent: role.agent });
// The environment's login is not ADE's to choose.
const eligible = (accounts: ToolAccount[]) => accounts.filter(account => account.kind !== 'env');
/** Why nothing goes to this role, or ''. */
const roleTrouble = (role: AccountRole, account?: ToolAccount) => !account ? '계정이 삭제되어 쓰지 않습니다' : account.signedOut ? '로그아웃된 계정이라 맡기지 못합니다' : account.locked ? '키체인이 잠겨 있습니다' : '';

export function AccountRoles({ accounts, roles, save, compact }: { accounts: ToolAccount[]; roles: AccountRole[]; save(next: AccountRole[]): void; compact?: boolean }) {
  const [draft, setDraft] = useState<AccountRole | null>(null), [asking, setAsking] = useState(''), choices = eligible(accounts), adding = draft && !roles.some(role => role.id === draft.id);
  const begin = () => {
    const picture = choices.find(account => account.agent === 'codex'), account = picture ?? choices[0];
    setAsking(''); setDraft({ id: crypto.randomUUID(), ...(!roles.length && picture ? FIRST : { name: '', work: '' }), agent: account.agent, account: account.id });
  };
  const put = (next: AccountRole) => { save(adding ? [...roles, next] : roles.map(role => role.id === next.id ? next : role)); setDraft(null); };
  const form = draft && <RoleForm key={draft.id} role={draft} accounts={choices} taken={roles.filter(role => role.id !== draft.id).map(role => role.name)} onSave={put} onCancel={() => setDraft(null)} />;
  return <div className={`account-roles${compact ? ' compact' : ''}`}>
    {roles.length > 0 && <ul aria-label="역할">
      {roles.map(role => {
        if (draft?.id === role.id) return <li key={role.id} className="role-item editing">{form}</li>;
        const account = accounts.find(item => accountKey(item) === roleAccount(role)), trouble = roleTrouble(role, account);
        return <li key={role.id} className="role-item" data-off={role.off || undefined}>
          <span className="account-icon"><Icon name={role.agent} size={compact ? 13 : 16} /></span>
          <span className="account-text"><strong>{role.name}</strong>
            <small className={trouble && !role.off ? 'warn' : undefined}>{trouble || [account!.label, role.model ? displayModel(role.model, role.agent) : '기본 모델', role.effort && effortLabel(role.effort)].filter(Boolean).join(', ')}</small>
            {!compact && <small className="role-work-text" title={role.work}>{role.work}</small>}</span>
          <IconButton icon="edit" label={`${role.name} 역할 고치기`} size={13} onClick={() => { setAsking(''); setDraft(role); }} />
          <IconButton icon="trash" label={`${role.name} 역할 지우기`} size={13} onClick={() => setAsking(role.id)} />
          <input type="checkbox" role="switch" className="account-switch" aria-label={`${role.name} 역할 사용`} checked={!role.off} onChange={event => save(roles.map(item => item.id === role.id ? withOff(item, !event.target.checked) : item))} />
          {asking === role.id && <span className="account-confirm" role="alert">이 역할을 지울까요?
            <button type="button" className="set-btn danger" onClick={() => { setAsking(''); save(roles.filter(item => item.id !== role.id)); }}>지우기</button>
            <button type="button" className="set-btn" onClick={() => setAsking('')}>취소</button></span>}
        </li>;
      })}
    </ul>}
    {adding ? <div className="role-item editing">{form}</div>
      : choices.length > 0 && roles.length < MAX_ROLES && <button type="button" className="set-btn role-add" onClick={begin}><Icon name="plus" size={14} />역할 추가</button>}
    {!choices.length && !compact && <p className="account-empty">등록된 계정이 없습니다. Claude Code나 Codex 탭에서 먼저 추가하세요.</p>}
  </div>;
}
const withOff = ({ off: _, ...role }: AccountRole, off: boolean): AccountRole => off ? { ...role, off } : role;

function RoleForm({ role, accounts, taken, onSave, onCancel }: { role: AccountRole; accounts: ToolAccount[]; taken: string[]; onSave(role: AccountRole): void; onCancel(): void }) {
  const [value, setValue] = useState(role), change = (patch: Partial<AccountRole>) => setValue(old => ({ ...old, ...patch })), box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: 'nearest' }); }, []); // it opens at the end of a list that scrolls. Braces: newer browsers return a promise here, which React would call as the clean-up
  const name = value.name.trim(), work = value.work.replace(/\s+/g, ' ').trim(), at = roleAccount(value), known = accounts.some(account => accountKey(account) === at);
  const trouble = taken.includes(name) ? '같은 이름의 역할이 있습니다.' : '', ready = Boolean(name && work && known && !trouble), both = new Set(accounts.map(account => account.agent)).size > 1;
  const submit = () => { if (ready) onSave({ id: value.id, name, work, agent: value.agent, account: value.account, ...(value.model && { model: value.model }), ...(value.effort && { effort: value.effort }), ...(value.off && { off: true }) }); };
  return <div ref={box} className="role-form" role="group" aria-label={role.name ? `${role.name} 역할` : '새 역할'} onKeyDown={event => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && (event.target as Element).tagName === 'INPUT') { event.preventDefault(); submit(); }
  }}>
    <label>이름<input value={value.name} maxLength={NAME} autoFocus placeholder="예: 이미지·리소스" onChange={event => change({ name: event.target.value })} /></label>
    <label>맡길 일<textarea rows={2} value={value.work} maxLength={WORK} placeholder="어떤 일을 맡길지 적으세요. AI가 이 글을 보고 판단합니다." onChange={event => change({ work: event.target.value })} /></label>
    <div className="role-field"><span>맡을 계정</span><Dropdown label="맡을 계정" value={known ? at : ''} placeholder="계정을 고르세요"
      options={accounts.map(account => ({ value: accountKey(account), label: account.label, icon: account.agent, hint: [both && toolName[account.agent], accountDetail(account)].filter(Boolean).join(', ') }))}
      onChange={key => { const next = accounts.find(account => accountKey(account) === key); if (next) change({ agent: next.agent, account: next.id, ...(next.agent !== value.agent && { model: undefined, effort: undefined }) }); }} /></div>
    <div className="role-field role-model"><span>모델</span>
      <ModelSelect key={value.agent} agent={value.agent} call={api} label="역할의 모델" defaultLabel="기본 모델" value={value.model ?? ''} onChange={(model, list) => change({ model: model || undefined, effort: (value.effort && fitEffort(value.agent, list, model, value.effort, undefined, '')) || undefined })} />
      <EffortSelect key={`${value.agent}-effort`} agent={value.agent} call={api} label="역할의 Effort" defaultLabel="기본 Effort" model={value.model ?? ''} value={value.effort ?? ''} onChange={effort => change({ effort: effort || undefined })} /></div>
    <div className="role-actions">{trouble && <small className="warn" role="status">{trouble}</small>}
      <button type="button" className="set-btn" onClick={onCancel}>취소</button><button type="button" className="set-btn primary" disabled={!ready} onClick={submit}>저장</button></div>
  </div>;
}
