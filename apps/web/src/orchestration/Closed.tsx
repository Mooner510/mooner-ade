// Finished work is out of sight the moment it closes: it waits in one folded place ("끝난 작업") and is opened only when the user wants it. Nothing there asks
// for anything; the only things the user does with it are look, say something about it, or remove it for good. The server keeps it for the machine a while
// (so a follow-up can pick it up again) and removes it by itself after the keep time (the one setting, in the orchestrator's settings).
import { useState } from 'react';
import { errorText } from '../errors';
import { orchCall, type Orchestrator } from './store';

// How long finished work is kept before it is removed for good (days); 0 never removes it by itself. The default is what the screen says when nothing was chosen.
export const KEEP_DEFAULT = 3;
export const KEEP_CHOICES: readonly number[] = [1, 3, 7, 0];
export const keepWord = (days: number) => days ? `${days}일` : '지우지 않기';

// The server's side of "remove for good": `orch/task/purge` with the task ids (see the report: this name is the one place to change).
export const purgeTasks = (orchId: string, ids: string[]) => orchCall('orch/task/purge', { id: orchId, tasks: ids });

// "지우기" with one more question before it happens, in place: removing cannot be undone, so it is never one click. `ids`: what goes (one or all of a list).
export function PurgeButton({ orch, ids, label = '지우기', title }: { orch: Orchestrator; ids: string[]; label?: string; title?: string }) {
  const [step, setStep] = useState<'idle' | 'ask' | 'busy'>('idle'), [error, setError] = useState('');
  if (!ids.length) return null;
  const run = () => { setStep('busy'); setError(''); purgeTasks(orch.id, ids).then(() => setStep('idle'), cause => { setError(errorText(cause)); setStep('ask'); }); };
  if (step === 'idle') return <button type="button" className="tp-btn ghost tp-purge-open" title={title ?? '이 기록을 완전히 지워요. 되돌릴 수 없어요'} onClick={event => { event.stopPropagation(); setStep('ask'); }}>{label}</button>;
  return <span className="tp-purge" role="group" aria-label="지우기 확인" onClick={event => event.stopPropagation()}>
    <span className="tp-purge-q">{ids.length > 1 ? `${ids.length}개를 ` : ''}지우면 되돌릴 수 없어요.</span>
    <button type="button" className="tp-btn tp-purge-go" disabled={step === 'busy'} onClick={run}>{step === 'busy' ? '지우는 중' : '지우기'}</button>
    <button type="button" className="tp-btn ghost" disabled={step === 'busy'} onClick={() => { setStep('idle'); setError(''); }}>취소</button>
    {error && <span className="tp-purge-err" role="alert">{error}</span>}
  </span>;
}
