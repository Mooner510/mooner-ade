// Adding a long-lived token as an account (설정 › AI 툴, account-token.js on the server), and giving a token account its next one. A token is an account of its own beside
// the sign-in of the same subscription: it needs no sign-in until it ends, and does less. Claude's is made with `claude setup-token` (ADE runs it, the browser approves
// it) and works for a year; Codex's is made on ChatGPT's own page. Either can be pasted.
import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { AgentAccount } from './ChatStatus';
import { dayText, tokenEndFrom } from './usage-account';
import './account-token.css';

export type TokenAdded = AgentAccount & { renewed?: boolean; unchecked?: boolean };
export const CODEX_TOKEN_PAGE = 'https://chatgpt.com/admin/access-tokens';
const words = {
  claude: {
    add: '1년 토큰 추가', about: 'Claude 구독 계정으로 발급하며, 1년 동안 다시 로그인하지 않아도 됩니다.', make: '브라우저에서 발급',
    limits: '채팅에만 쓰입니다. 터미널, claude.ai 커넥터, Remote Control에는 쓸 수 없어 그때는 로그인한 계정이 필요합니다.',
    paste: '이미 발급한 토큰 붙여 넣기', from: 'claude setup-token이 보여 준 값', placeholder: 'sk-ant-oat01-…', day: '발급한 날', dayHint: '발급한 날부터 1년 뒤를 만료일로 표시합니다.',
  },
  codex: {
    add: '액세스 토큰 추가', about: 'ChatGPT Business·Enterprise 워크스페이스에서만 발급할 수 있고, 유효 기간은 발급할 때 정합니다.', make: '발급 화면 열기',
    limits: '채팅에만 쓰입니다. 터미널에서는 로그인한 계정을 씁니다.',
    paste: '발급한 토큰 붙여 넣기', from: 'Access tokens 화면에서 만든 값', placeholder: 'at-…', day: '만료일 (선택)', dayHint: '적어 두면 만료되기 30일 전부터 알려 줍니다.',
  },
};
export const tokenAddWord = (agent: 'claude' | 'codex') => words[agent].add;

/** `replace`: the token account that gets a new token. `onMake`: starts Claude's approval in the browser (the page follows it like a sign-in). */
export function TokenPanel({ agent, replace, busy, onMake, onAdded, onClose }: { agent: 'claude' | 'codex'; replace?: AgentAccount; busy: boolean; onMake(): void; onAdded(added: TokenAdded): void; onClose(): void }) {
  const text = words[agent], today = dayText(Date.now());
  const [token, setToken] = useState(''), [name, setName] = useState(''), [day, setDay] = useState(agent === 'claude' ? today : ''), [saving, setSaving] = useState(false), [error, setError] = useState('');
  // It opens under the list of accounts, often below what the window shows.
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { panel.current?.scrollIntoView({ block: 'nearest' }); }, []); // in braces: newer browsers answer with a promise, which is no clean-up
  const add = () => {
    if (!token.trim() || saving) return;
    const expiresAt = tokenEndFrom(agent, day);
    setSaving(true); setError('');
    void api<TokenAdded>('agent-accounts/add-token', { agent, token, ...(replace ? { id: replace.id } : name.trim() && { label: name.trim() }), ...(expiresAt && { expiresAt }) })
      .then(onAdded, (cause: Error) => { setSaving(false); setError(cause.message); });
  };
  const enter = (event: { key: string }) => { if (event.key === 'Enter') add(); if (event.key === 'Escape') onClose(); };
  return <div ref={panel} className="account-token" role="group" aria-label={replace ? `${replace.label} 토큰 바꾸기` : text.add}>
    <div className="account-token-head">
      <span className="account-text"><strong>{replace ? `${replace.label}의 토큰 바꾸기` : text.add}</strong><small>{text.about}</small><small>{text.limits}</small></span>
      <button type="button" className="set-btn primary" disabled={busy} onClick={() => agent === 'codex' ? void window.open(CODEX_TOKEN_PAGE, '_blank', 'noopener') : onMake()}><span className="icon material-symbols-outlined" aria-hidden="true">open_in_new</span>{text.make}</button>
    </div>
    <div className="account-token-paste">
      <span className="account-text"><strong>{text.paste}</strong><small>{text.from}</small></span>
      <label><span>토큰</span><input type="password" value={token} placeholder={text.placeholder} autoComplete="off" spellCheck={false} onChange={event => setToken(event.target.value)} onKeyDown={enter} /></label>
      {!replace && <label><span>이름 (선택)</span><input value={name} placeholder="비우면 이메일로 정합니다" maxLength={60} onChange={event => setName(event.target.value)} onKeyDown={enter} /></label>}
      <label><span>{text.day}</span><span className="account-token-day"><input type="date" value={day} {...(agent === 'claude' ? { max: today } : { min: today })} onChange={event => setDay(event.target.value)} onKeyDown={enter} /><small>{text.dayHint}</small></span></label>
      {error && <small className="err" role="alert">{error}</small>}
      <div className="account-token-actions">
        <button type="button" className="set-btn" onClick={onClose}>닫기</button>
        <button type="button" className="set-btn primary" disabled={!token.trim() || saving} onClick={add}>{saving ? '확인하는 중' : replace ? '바꾸기' : '추가'}</button>
      </div>
    </div>
  </div>;
}

/** What the page says once a token is in: whose, until when, and what is left to do. */
export function tokenDone(added: TokenAdded): string {
  const until = added.expiresAt ? ` ${dayText(added.expiresAt)}에 만료됩니다.` : '';
  return `${added.renewed ? `${added.label}의 토큰을 새 토큰으로 바꿨습니다.` : `${added.label} 계정을 추가했습니다.`}${until}${added.unchecked ? ' 지금은 토큰이 유효한지 확인하지 못했습니다. 인터넷에 연결한 뒤 계정 정보를 다시 읽어 주세요.' : ''}`;
}
