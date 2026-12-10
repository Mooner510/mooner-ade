// Finished work is out of sight the moment it closes: it waits in one folded place ("끝난 작업") and is opened only when the user wants it. Nothing there asks
// for anything; the only things the user does with it are look, say something about it, or remove it for good. The server keeps it for the machine a while
// (so a follow-up can pick it up again) and removes it by itself after the keep time (the one setting, in the orchestrator's settings).
import { useState } from 'react';
import { errorText } from '../errors';
import { can } from '../transport';
import { orchCall, type Orchestrator } from './store';

// How long finished work is kept before it is removed for good (days, 1~30 as the server takes it: settings `tasks.keepDays`, or an orchestrator's own `config.tasks`).
export const KEEP_CHOICES: readonly number[] = [1, 3, 7, 30];
export const keepWord = (days: number) => `${days}일`;

// The server's side of "remove for good" (routes.js `orch/task/remove`): closed tasks only (an open one answers 409), and a task's reports go with it.
export const REMOVE = 'orch/task/remove';
export const purgeTasks = (orchId: string, ids: string[]) => orchCall(REMOVE, { id: orchId, tasks: ids });

// "지우기" with one more question before it happens, in place: removing cannot be undone, so it is never one click. `ids`: what goes (one or all of a list).
// `start`: already asking (a card's "…" menu chose 지우기); `onCancel`: what 취소 goes back to then.
export function PurgeButton({ orch, ids, label = '지우기', start, onCancel }: { orch: Orchestrator; ids: string[]; label?: string; start?: boolean; onCancel?(): void }) {
  const [step, setStep] = useState<'idle' | 'ask' | 'busy'>(start ? 'ask' : 'idle'), [error, setError] = useState('');
  // A remote device may not call it (the plugin API's request list is frozen): no button rather than one that fails.
  if (!ids.length || !can(REMOVE)) return null;
  const run = () => { setStep('busy'); setError(''); purgeTasks(orch.id, ids).then(() => setStep('idle'), cause => { setError(errorText(cause)); setStep('ask'); }); };
  if (step === 'idle') return <button type="button" className="tp-btn ghost tp-purge-open" onClick={event => { event.stopPropagation(); setStep('ask'); }}>{label}</button>;
  return <span className="tp-purge" role="group" aria-label="지우기 확인" onClick={event => event.stopPropagation()}>
    <span className="tp-purge-q">{ids.length > 1 ? `${ids.length}개를 ` : ''}지우면 보고서도 함께 없어지고 되돌릴 수 없어요. 개요 글과 결정 기록은 남아요.</span>
    <button type="button" className="tp-btn tp-purge-go" disabled={step === 'busy'} onClick={run}>{step === 'busy' ? '지우는 중' : '지우기'}</button>
    <button type="button" className="tp-btn ghost" disabled={step === 'busy'} onClick={() => { setStep('idle'); setError(''); onCancel?.(); }}>취소</button>
    {error && <span className="tp-purge-err" role="alert">{error}</span>}
  </span>;
}
