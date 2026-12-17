// The home's "최근 실패": each card says what went wrong in plain words, what to do about it, and carries the buttons (look at the run, run it again,
// open the DB or workflow, mark it as seen). A failure the workflow's next good run has mended says so. "확인함" is the same mark opening the run makes
// (`sched/run/seen`), which takes the card off the home.
import { useState, type ReactNode } from 'react';
import { Icon } from '../Icon';
import { toast } from '../toast';
import { schedCall, schedEditable, schedRunnable, when, type HomeFailure, type RunStatus, type SchedState } from './store';
import { schedReport } from './RunControl';

type Cause = { title: string; hint?: string; dbId?: string };
// What the failure's error text and node say. The patterns are the server's own messages (issues.js, executor).
function causeOf(item: HomeFailure, state: SchedState): Cause {
  const { run } = item, failure = run.failure, error = failure?.error ?? run.error ?? run.lastLine ?? '';
  const workflow = state.workflows.find(entry => entry.id === item.workflowId);
  const node = workflow?.nodes.find(entry => entry.id === failure?.nodeId) as ({ db?: string } & Record<string, unknown>) | undefined;
  const dbId = typeof node?.db === 'string' ? node.db : item.issue?.db;
  const field = /^필드 "(.+?)"(?:은|는) 이 DB에 없습니다/.exec(error);
  if (field) return { title: `이슈 DB에 없는 필드 "${field[1]}"를 저장하려 했습니다`, hint: 'DB 설정에서 그 필드를 만들거나, 워크플로의 저장 단계에서 빼세요.', dbId };
  const status = /^상태 "(.+?)"(?:은|는) 이 DB에 없습니다/.exec(error);
  if (status) return { title: `이슈 DB에 없는 상태 "${status[1]}"로 옮기려 했습니다`, hint: 'DB 설정에서 상태를 만들거나, 워크플로가 쓰는 상태 이름을 고치세요.', dbId };
  if (run.status === 'timeout') return { title: `제한 시간(${workflow ? Math.round(workflow.settings.timeoutSec / 60) : '?'}분)을 넘겨 멈췄습니다`, hint: '워크플로 설정에서 제한 시간을 늘리거나 단계를 나누세요.' };
  if (/rate.?limit|usage limit|한도|429/i.test(error)) return { title: 'AI 사용 한도에 걸렸습니다', hint: '한도가 풀린 뒤 다시 실행하세요.' };
  return { title: failure?.node ? `"${failure.node}" 단계에서 멈췄습니다` : '실행이 실패했습니다' };
}

export function HomeFailuresSection({ failures, state, onSelect, chip }: { failures: HomeFailure[]; state: SchedState; onSelect(id: string): void; chip(status: RunStatus): ReactNode }) {
  const [busy, setBusy] = useState('');
  const act = (key: string, job: () => Promise<unknown>) => { setBusy(key); void job().catch(schedReport).finally(() => setBusy(now => now === key ? '' : now)); };
  const seen = (item: HomeFailure) => schedCall('sched/run/seen', { id: item.workflowId, runId: item.run.id });
  const again = (item: HomeFailure) => schedCall('sched/run', { id: item.workflowId, ...(item.issue && { issue: { db: item.issue.db, id: item.issue.id } }) }).then(() => { toast('play_arrow', `"${item.name}"을 다시 실행합니다`); return seen(item); });
  return <section className="sched-section" aria-label="최근 실패">
    <header className="sched-overview-head"><h2>최근 실패</h2><em className="sched-count" data-tone="fail">{failures.length}</em>
      {schedEditable && failures.length > 1 && <button type="button" className="sched-home-reset sched-head-action" disabled={busy === 'all'} onClick={() => act('all', () => Promise.all(failures.map(seen)))}>모두 확인함</button>}
    </header>
    <ul className="sched-failures">{failures.map(item => {
      const cause = causeOf(item, state), key = item.run.id, raw = item.run.failure ? item.run.failure.error : item.run.error ?? item.run.lastLine ?? '';
      return <li key={key} className="sched-failure" data-recovered={item.recovered || undefined}>
        <div className="sched-failure-top">{chip(item.run.status)}<b>{item.name}</b>{item.issue?.title && <span className="sched-failure-issue">{item.issue.title}</span>}<small>{when(item.startedAt)}</small></div>
        <p className="sched-failure-cause">{cause.title}</p>
        {cause.hint && <p className="sched-failure-hint">{cause.hint}</p>}
        {raw && raw !== cause.title && <p className="sched-failure-raw" title={raw}>{raw}</p>}
        {item.recovered && <p className="sched-failure-ok"><Icon name="check" size={12} />그 뒤 같은 워크플로가 정상으로 끝났습니다. 이미 고쳐졌을 수 있습니다.</p>}
        <div className="sched-failure-actions">
          <button type="button" className="set-btn" onClick={() => onSelect(`wf:${item.workflowId}:${item.run.id}`)}>실행 보기</button>
          {schedRunnable && !item.recovered && <button type="button" className="set-btn primary" disabled={busy === key} onClick={() => act(key, () => again(item))}>다시 실행</button>}
          {cause.dbId && state.dbs.some(entry => entry.id === cause.dbId) && <button type="button" className="set-btn" onClick={() => onSelect(`db:${cause.dbId}`)}>이슈 DB 열기</button>}
          <button type="button" className="set-btn" onClick={() => onSelect(`wf:${item.workflowId}`)}>워크플로 열기</button>
          {schedEditable && <button type="button" className="set-btn" disabled={busy === key} onClick={() => act(key, () => seen(item))}>확인함</button>}
        </div>
      </li>;
    })}</ul>
  </section>;
}
