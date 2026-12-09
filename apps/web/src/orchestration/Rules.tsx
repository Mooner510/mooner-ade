// The user's standing rules for every orchestrator (docs/ORCHESTRATOR.md, "지속 규칙"), in the settings' "오케스트레이션" section. Only the user edits them
// here. An orchestrator proposes a change on a card (Inbox.tsx); once the user applied it, it stays in "변경 이력" and each change can be taken back there.
// A change is blocked, with its reason shown, while a later change of the same rule is in the way (server orchestration/rules.js).
import { useEffect, useState } from 'react';
import { api } from '../api';
import { can } from '../transport';
import { errorText } from '../errors';
import { Icon, IconButton } from '../Icon';
import { Group } from '../settings-rows';
import { useOrchestration } from './store';

type Rule = { id: string; text: string; at: number };
type Change = { id: string; op: 'add' | 'edit' | 'remove'; rule: string; before: string; after: string; by: 'user' | 'orchestrator'; orch?: string; reason?: string; at: number; state: 'applied' | 'reverted'; blocked?: string };
type View = { rev: number; rules: Rule[]; history: Change[]; limits: { items: number; chars: number; total: number } };

const OPS = { add: '추가', edit: '수정', remove: '삭제' };
const when = (at: number) => new Date(at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const who = (change: Change) => change.by === 'user' ? '사용자' : change.orch || '오케스트레이터';

export function RulesGroup() {
  const { state } = useOrchestration(false), [view, setView] = useState<View | null>(null), [error, setError] = useState(''), [draft, setDraft] = useState(''), [round, setRound] = useState(0);
  const edit = can('orch/rules/set');
  // Read again whenever the orchestration state is (a card applied in another window, a change taken back).
  useEffect(() => { void api<View>('orch/rules').then(setView, cause => setError(errorText(cause))); }, [state]);
  const run = (action: string, input: object, done?: () => void) => api<View>(action, input).then(next => { setView(next); setError(''); done?.(); }, cause => { setError(errorText(cause)); setRound(value => value + 1); });
  if (!view) return null;
  const used = view.rules.reduce((sum, rule) => sum + rule.text.length, 0), full = view.rules.length >= view.limits.items;
  const add = () => { const text = draft.trim(); if (text) void run('orch/rules/set', { op: 'add', text }, () => setDraft('')); };
  return <Group title="지속 규칙">
    <p className="setting-note">모든 오케스트레이터가 시작할 때 읽는 규칙입니다. 오케스트레이터는 바꾸자고 제안만 하고, 반영은 확인 필요 카드를 눌렀을 때만 됩니다. 비밀번호와 토큰은 적지 마세요. ({view.rules.length}/{view.limits.items}개, {used}/{view.limits.total}자)</p>
    {error && <p className="setting-note orch-set-error" role="alert">{error}</p>}
    {view.rules.map(rule => <div key={`${rule.id}:${rule.text}:${round}`} className="orch-rule-row">
      <input type="text" aria-label="규칙" readOnly={!edit} maxLength={view.limits.chars} defaultValue={rule.text}
        onBlur={event => { const text = event.target.value.trim(); if (text && text !== rule.text) void run('orch/rules/set', { op: 'edit', rule: rule.id, text }); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
      {edit && <IconButton icon="trash" label="규칙 지우기" onClick={() => void run('orch/rules/set', { op: 'remove', rule: rule.id })} />}
    </div>)}
    {edit && <div className="orch-rule-row">
      <input type="text" aria-label="새 규칙" placeholder="예: 가벼운 일은 haiku와 high로 맡겨 줘" maxLength={view.limits.chars} value={draft} disabled={full} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') add(); }} />
      <button type="button" className="set-btn" disabled={full || !draft.trim()} onClick={add}><Icon name="plus" size={14} />추가</button>
    </div>}
    {view.history.length > 0 && <details className="setting-advanced"><summary><Icon name="chevronDown" size={14} />변경 이력</summary>
      {view.history.map(change => <div key={change.id} className="setting-row orch-rule-entry" data-state={change.state}>
        <div>
          <strong>{OPS[change.op]}: {change.op === 'remove' ? change.before : change.after}</strong>
          {change.op === 'edit' && <small>이전: {change.before}</small>}
          <small>{who(change)}, {when(change.at)}{change.state === 'reverted' ? ', 되돌림' : ''}</small>
          {change.reason && <small>{change.reason}</small>}
          {change.blocked && change.state === 'applied' && <small className="orch-rule-blocked">{change.blocked}</small>}
        </div>
        {edit && change.state === 'applied' && <div className="setting-control"><button type="button" className="set-btn" disabled={Boolean(change.blocked)} onClick={() => void run('orch/rules/revert', { entry: change.id })}><Icon name="undo" size={14} />되돌리기</button></div>}
      </div>)}
    </details>}
  </Group>;
}
