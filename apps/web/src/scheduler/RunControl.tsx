// The one control that runs a workflow, wherever it is placed (the scheduler screen, a bar, the board, a widget), and a confirm dialog anyone can open.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { errorText, pushError } from '../errors';
import { Icon, IconButton, type IconName } from '../Icon';
import { Modal } from '../views';
import './scheduler.css';
import { schedCall, schedRunnable, workflowIcon, type Summary, type Workflow } from './store';

// ---- a confirm dialog anyone can open (ConfirmHost is mounted once, in main.tsx) ----
type Asking = { key: number; title: string; text: string; ok: string; resolve(yes: boolean): void };
let showAsk: ((asking: Asking | null) => void) | null = null, askKey = 0;
export function askConfirm(title: string, text: string, ok = '확인'): Promise<boolean> {
  if (!showAsk) return Promise.resolve(window.confirm(`${title}\n\n${text}`));
  return new Promise(resolve => showAsk!({ key: ++askKey, title, text, ok, resolve }));
}
export function ConfirmHost() {
  const [asking, setAsking] = useState<Asking | null>(null);
  useEffect(() => { showAsk = next => setAsking(previous => { previous?.resolve(false); return next; }); return () => { showAsk = null; }; }, []);
  if (!asking) return null;
  const done = (yes: boolean) => { asking.resolve(yes); setAsking(null); };
  return createPortal(<Modal key={asking.key} className="sched-confirm" labelledBy="sched-confirm-title" onClose={() => done(false)}>
    <h2 id="sched-confirm-title">{asking.title}</h2>
    {asking.text && <p>{asking.text}</p>}
    <div className="sched-confirm-actions"><button type="button" onClick={() => done(false)}>취소</button><button type="button" className="primary" autoFocus onClick={() => done(true)}>{asking.ok}</button></div>
  </Modal>, document.body);
}

export const schedReport = (cause: unknown) => pushError('scheduler', errorText(cause));
// The current time, ticking each second while something counts down.
export function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

type Props = { workflow: Workflow; summary?: Summary; size?: 'small' | 'normal'; showName?: boolean; onError?(cause: unknown): void };
// Runs a workflow, or stops it while it runs when it may not run twice at once; a cooldown counts down on the button.
export function RunControl({ workflow, summary, size = 'normal', showName = false, onError = schedReport }: Props) {
  const [busy, setBusy] = useState(false);
  const running = summary?.running ?? 0, cooling = Boolean(summary?.cooldownUntil);
  const now = useNow(cooling);
  const left = summary?.cooldownUntil ? Math.max(0, Math.ceil((summary.cooldownUntil - now) / 1000)) : 0;
  const act = (work: () => Promise<unknown>) => { setBusy(true); void work().catch(onError).finally(() => setBusy(false)); };
  const label = <>{showName && <><Icon name={workflowIcon(workflow) as IconName} size={size === 'small' ? 13 : 14} /><span className="sched-run-name">{workflow.name}</span></>}</>;
  if (!schedRunnable) return showName ? <span className={`sched-run ${size}`} data-on={running > 0 || undefined}>{label}</span> : null;
  const held = running > 0 && !workflow.settings.concurrent;
  if (held) return <span className={`sched-run ${size}`} data-on>
    {label}
    <button type="button" className="sched-run-btn stop" disabled={busy} title="실행 중입니다. 눌러서 멈춥니다" onClick={() => act(() => schedCall('sched/stop', { id: workflow.id }))}><Icon name="stop" size={12} />{size === 'normal' && '멈추기'}</button>
  </span>;
  return <span className={`sched-run ${size}`} data-on={running > 0 || undefined}>
    {label}
    <button type="button" className="sched-run-btn" disabled={busy || left > 0} title={left > 0 ? `쿨다운 ${left}초 남음` : '실행'} onClick={() => act(() => schedCall('sched/run', { id: workflow.id }))}>
      {left > 0 ? <><Icon name="clock" size={12} />{left}초</> : <><Icon name="play" size={12} />{size === 'normal' && '실행'}</>}
    </button>
    {running > 0 && <em className="sched-run-count" title={`실행 중 ${running}개`}>{running}</em>}
  </span>;
}
