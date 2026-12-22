import { useSyncExternalStore, type HTMLAttributes } from 'react';
import { Icon } from './Icon';
import { onQueuedTasks, queuedTasks, taskLabel, type QueuedTask } from './task-dispatch';

// 시작 전 대기열 (server task-queue.js) in the sidebar: the tasks of every project, as the server last said.
export const useQueuedTasks = () => useSyncExternalStore(onQueuedTasks, queuedTasks);

// A task that has not become a chat, under its project with the markup of a chat tab row (`data-kind="chat"`): the agent's mark with a clock instead of the chat mark, the alert
// of a tab that needs the user when it failed, and the tab's close button to cancel it. A click opens its menu (start now, edit, cancel). Once it starts,
// the chat's own tab takes its place.
export function TaskRow({ task, tree, onOpen, onCancel }: { task: QueuedTask; tree: HTMLAttributes<HTMLDivElement>; onOpen(): void; onCancel(): void }) {
  const starting = task.state === 'starting', label = taskLabel(task.text);
  return <li role="none">
    <div role="treeitem" aria-selected={false} {...tree} className="folder-tab" data-kind="chat" data-agent={task.agent} data-task-state={task.state}
      onClick={onOpen} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') onOpen(); else if (event.key === 'Delete' && !starting) onCancel(); else return; event.preventDefault(); }}>
      <span className="folder-tab-mark" aria-hidden="true"><Icon name={task.agent} size={13} /><span className="mark-chat"><Icon name="clock" size={9} /></span></span><span className="folder-tab-label" data-tip-overflow="">{label}</span>
      {task.state === 'failed' && <span className="question-alert" role="img" aria-label="시작하지 못함"><Icon name="alert" size={15} /></span>}
      {!starting && <button className="ptab-close" tabIndex={-1} aria-label={`${label} 취소`} onClick={event => { event.stopPropagation(); onCancel(); }}><Icon name="x" size={12} /></button>}
    </div>
  </li>;
}
