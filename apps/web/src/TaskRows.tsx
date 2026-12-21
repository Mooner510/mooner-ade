import { useSyncExternalStore, type HTMLAttributes } from 'react';
import { Icon } from './Icon';
import { onQueuedTasks, queuedTasks, taskLabel, type QueuedTask } from './task-dispatch';

// 시작 전 대기열 (server task-queue.js) in the sidebar: the tasks of every project, as the server last said.
export const useQueuedTasks = () => useSyncExternalStore(onQueuedTasks, queuedTasks);

// A task that has not become a chat, under its project like a tab: the agent's mark with a clock (waiting) or a warning (failed). A click reads and
// edits its text (a failed one shows why); the buttons start it now or cancel it. Once it starts, the chat's own tab takes its place.
export function TaskRow({ task, tree, onEdit, onStart, onCancel }: { task: QueuedTask; tree: HTMLAttributes<HTMLDivElement>; onEdit(): void; onStart(): void; onCancel(): void }) {
  const failed = task.state === 'failed', starting = task.state === 'starting';
  return <li role="none">
    <div role="treeitem" aria-selected={false} {...tree} className="folder-tab task-row" data-agent={task.agent} data-task-state={task.state}
      onClick={onEdit} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') onEdit(); else if (event.key === 'Delete' && !starting) onCancel(); else return; event.preventDefault(); }}>
      <span className="folder-tab-mark" aria-hidden="true"><Icon name={task.agent} size={13} /><span className="mark-chat"><Icon name={failed ? 'alert' : 'clock'} size={9} /></span></span>
      <span className="folder-tab-label" data-tip-overflow="">{taskLabel(task.text)}</span>
      <small className="task-state">{failed ? '실패' : starting ? '시작 중' : '대기'}</small>
      {!starting && <>
        <button className="ptab-close" tabIndex={-1} aria-label="지금 시작" data-tip="지금 시작" onClick={event => { event.stopPropagation(); onStart(); }}><Icon name="play" size={12} /></button>
        <button className="ptab-close" tabIndex={-1} aria-label="취소" data-tip="취소" onClick={event => { event.stopPropagation(); onCancel(); }}><Icon name="x" size={12} /></button>
      </>}
    </div>
  </li>;
}
