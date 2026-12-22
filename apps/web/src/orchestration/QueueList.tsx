// What an orchestrator may not spend right now and what it put off (docs/ORCHESTRATOR.md, "사용량과 크레딧", "예약"), in the task column: the
// spending rules that hold (the runners they cover take no work), and the jobs that wait for a time or for a plan window to reset. The user
// cancels a job or runs it now; the rules themselves are changed in the settings.
import { memo, useState } from 'react';
import { api, basename } from '../api';
import { can } from '../transport';
import { Icon, IconButton } from '../Icon';
import type { Board, BoardJob } from './store';

export const WINDOW: Record<string, string> = { session: '5시간', weekly: '주간' };
// 예약을 지금 실행하거나 취소한다(스페이스 보기의 대기열도 같은 동작).
export const queueAct = (boardId: string, action: 'run' | 'cancel', job: string) => api(action === 'run' ? 'orch/queue/run' : 'orch/queue/cancel', { id: boardId, job });
const two = (value: number) => String(value).padStart(2, '0');
// 14:30 today, otherwise 12월 3일 14:30.
export function clock(at: number, now = Date.now()) {
  const date = new Date(at), today = new Date(now), time = `${two(date.getHours())}:${two(date.getMinutes())}`;
  return date.toDateString() === today.toDateString() ? time : `${date.getMonth() + 1}월 ${date.getDate()}일 ${time}`;
}

export const SpendStops = memo(function SpendStops({ board }: { board: Board }) {
  if (!board.stops.length) return null;
  return <section className="orch-stops" aria-label="사용 제한" tabIndex={-1}><h3 title="정한 사용 한도에 닿아 이 범위의 러너가 쉬고 있어요. 한도는 오케스트레이터 설정에서 바꿉니다">사용 한도에 닿아 멈춤</h3>
    <ul>{board.stops.map(stop => <li key={stop.id} title={stop.resetsAt ? `${clock(stop.resetsAt)} 초기화` : undefined}>
      <Icon name="alert" size={13} /><span>{stop.label}</span>
      {stop.agent ? <em><Icon name={stop.agent} size={11} />{stop.name}</em> : <em>모든 러너</em>}
      {stop.resetsAt !== undefined && <small>{clock(stop.resetsAt)}에 풀림</small>}
    </li>)}</ul>
  </section>;
});

export const QueueList = memo(function QueueList({ board, report }: { board: Board; report(cause: unknown): void }) {
  const [busy, setBusy] = useState('');
  if (!board.queue.length) return null;
  const act = (action: 'orch/queue/run' | 'orch/queue/cancel', job: BoardJob) => { setBusy(job.id); void queueAct(board.id, action === 'orch/queue/run' ? 'run' : 'cancel', job.id).catch(report).finally(() => setBusy('')); };
  const waiting = board.queue.filter(job => job.status === 'waiting').length;
  return <section className="orch-queue" aria-label="예약"><h3 title="오케스트레이터가 나중에 하기로 미뤄 둔 일이에요. 때가 되면 ADE가 실행합니다">예약된 일{waiting > 0 && <small>{waiting}</small>}</h3>
    <ul>{board.queue.map(job => {
      const runner = job.tool === 'runner_send' ? board.runners.find(item => item.id === job.target) : undefined;
      // A recheck is ADE's own look at a task that waits on a time or on someone else (blocked.js): the task is where it points.
      const recheck = job.tool === 'task_recheck', where = recheck ? board.tasks.find(item => item.id === job.target)?.title ?? '작업' : job.tool === 'runner_start' ? basename(job.target) : runner?.title ?? '러너';
      // Why a job failed is the orchestrator's to read (it was told); the user sees that it did, and the reason on hover.
      return <li key={job.id} className="orch-job" data-status={job.status} aria-busy={busy === job.id || undefined} title={job.status === 'failed' ? job.error : undefined}>
        <Icon name={job.status === 'failed' ? 'error' : 'clock'} size={13} />
        <span className="orch-job-text"><b>{job.note}</b>
          <small>{job.status === 'failed' ? `${clock(job.ranAt ?? job.dueAt)} ${recheck ? '확인 실패' : '실행 실패'}` : job.slot ? '러너 자리가 나면 바로' : `${recheck ? '다시 확인 ' : ''}${job.cond ? `${WINDOW[job.cond.window] ?? job.cond.window} 한도 초기화 후 ` : ''}${clock(job.dueAt)}`}<i>{where}</i></small></span>
        {job.status === 'waiting' && can('orch/queue/run') && <span className="orch-job-actions">
          <IconButton icon="play" label="지금 실행" disabled={busy === job.id} onClick={() => act('orch/queue/run', job)} />
          <IconButton icon="trash" label="예약 취소" disabled={busy === job.id} onClick={() => act('orch/queue/cancel', job)} />
        </span>}
        {job.status === 'failed' && !recheck && can('orch/queue/run') && <span className="orch-job-actions"><IconButton icon="play" label="다시 실행" disabled={busy === job.id} onClick={() => act('orch/queue/run', job)} /></span>}
      </li>;
    })}</ul>
  </section>;
});
