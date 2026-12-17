// What says "the AI is at it": a turning mark on an issue's row (list, board, home) and, in the issue itself, a card on top that names the workflow, the step it
// is in and how long it has been going, with the way to its run and to stop it. A button the person just pressed gets the same mark at once (`Spin`), so a
// press is never met with silence while the server answers. The runs come from the server (`working` of a brief, `runs` of an issue); the step from the run
// as it is told while it runs (`sched/changed` with `run.nodes`).
import { schedCall, schedRunnable, took, type NodeRun, type SchedState, type Workflow, type WorkingRun } from './store';
import { Icon } from '../Icon';
import { askConfirm, schedReport, useNow } from './RunControl';

export const Spin = () => <i className="sched-spin" aria-hidden="true" />;

// On a row: small, with the names of what is working in its title.
export function WorkingMark({ working }: { working?: WorkingRun[] }) {
  if (!working?.length) return null;
  return <span className="issue-working" title={`${working.map(item => item.name).join(', ')} 실행 중`}><Spin />AI 작업 중</span>;
}

// The step a run is in: the node that runs now, by the name the graph shows.
export function stepOf(workflow: Workflow | undefined, nodes: Record<string, NodeRun> | undefined) {
  if (!nodes) return '';
  const running = Object.entries(nodes).filter(([, node]) => node.status === 'running').map(([id]) => workflow?.nodes.find(node => node.id === id)).filter(Boolean);
  return running.map(node => node!.label || node!.name || node!.type).join(', ');
}

export function AiWorking({ runs, starting, state, nodes, onChanged }: { runs: WorkingRun[]; starting: string[]; state: SchedState; nodes: Record<string, Record<string, NodeRun>>; onChanged(): void }) {
  const now = useNow(true);
  const stop = (run: WorkingRun) => void askConfirm('작업 멈추기', `"${run.name}" 실행을 멈출까요? 하던 일은 거기까지만 남습니다.`, '멈추기')
    .then(yes => yes ? schedCall('sched/stop', { id: run.workflowId, runId: run.runId }).then(onChanged) : undefined).catch(schedReport);
  return <section className="issue-working-card" aria-live="polite" aria-label="AI 작업 중">
    {runs.map(run => {
      const step = stepOf(state.workflows.find(item => item.id === run.workflowId), nodes[run.runId]);
      return <div key={run.runId} className="issue-working-row">
        <Spin />
        <span className="issue-working-text"><b>AI가 작업하고 있어요</b><small>{run.name}, {now - run.startedAt < 2000 ? '방금 시작' : `${took(now - run.startedAt)}째`}{step ? `, 지금 단계: ${step}` : ''}</small></span>
        <button type="button" className="sched-link" onClick={() => dispatchEvent(new CustomEvent('ade:sched-show', { detail: `wf:${run.workflowId}:${run.runId}` }))}>실행 보기</button>
        {schedRunnable && <button type="button" className="set-btn" onClick={() => stop(run)}><Icon name="stop" size={12} />멈추기</button>}
      </div>;
    })}
    {starting.map(name => <div key={name} className="issue-working-row"><Spin /><span className="issue-working-text"><b>시작하는 중…</b><small>{name}</small></span></div>)}
  </section>;
}
