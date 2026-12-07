// What a task changed (docs/ORCHESTRATOR.md "바뀐 것"): the files of the commits its runners made for it with their lines, each file's diff on a
// click, and whether the work reached the main branch. Merging is a request to the orchestrator in the user's own words (a runner does it by the
// project's rules, a pull request where there is one), never a git command from the window.
import { memo, useEffect, useState } from 'react';
import { api } from '../api';
import { Icon } from '../Icon';
import { can } from '../transport';
import { LTR } from './digest';
import type { OrchTask } from './store';

export type TaskChange = { runner: string; branch: string; files: { path: string; add: number | null; del: number | null }[]; more?: number; add?: number; del?: number; base?: string | null; merged?: boolean; missing?: boolean };
// The orchestrator's conversation takes a request from the screen as if the user typed it (ChatPane `ade:ui-send`).
export const askOrchestrator = (chatId: string, text: string) => window.dispatchEvent(new CustomEvent('ade:ui-send', { detail: { chatId, text } }));
export const mergeRequest = (task: OrchTask, change: TaskChange) => `「${task.title}」 작업의 변경(${change.branch} 브랜치)을 ${change.base}에 합쳐 줘.`;

// The changes of a task, read when it has marks and again when they move (a later report).
export function useTaskChanges(orchId: string, task: OrchTask) {
  const [changes, setChanges] = useState<TaskChange[] | null>(null);
  const marks = (task.changes ?? []).map(item => `${item.runner}:${item.to}`).join(',');
  useEffect(() => {
    if (!marks) { setChanges(null); return; }
    let live = true;
    api<{ changes: TaskChange[] }>('orch/task/changes', { id: orchId, task: task.id }).then(answer => { if (live) setChanges(answer.changes); }, () => { if (live) setChanges([]); });
    return () => { live = false; };
  }, [orchId, task.id, marks]);
  return changes;
}

const lines = (add: number | null | undefined, del: number | null | undefined) => add === null || del === null ? <small className="orch-lines">바이너리</small>
  : <small className="orch-lines"><span data-add="">+{add ?? 0}</span><span data-del="">−{del ?? 0}</span></small>;

// One file's diff, read when it is opened: the hunks with their added and removed lines, without git's header lines.
function FileDiff({ orchId, taskId, runner, path }: { orchId: string; taskId: string; runner: string; path: string }) {
  const [diff, setDiff] = useState<{ text: string; cut: boolean } | null | 'fail'>(null);
  useEffect(() => {
    let live = true;
    api<{ text: string; cut: boolean }>('orch/task/diff', { id: orchId, task: taskId, runner, path }).then(answer => { if (live) setDiff(answer); }, () => { if (live) setDiff('fail'); });
    return () => { live = false; };
  }, [orchId, taskId, runner, path]);
  if (diff === null) return <p className="orch-muted">불러오는 중</p>;
  if (diff === 'fail') return <p className="orch-muted">이 파일의 변경을 읽지 못했어요</p>;
  const shown = diff.text.split('\n').filter(line => !/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|similarity |old mode|new mode)/.test(line));
  return <pre className="orch-diff" dir="ltr">{shown.map((line, index) => <span key={index} data-kind={line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : undefined}>{line || ' '}{'\n'}</span>)}{diff.cut && <span data-kind="hunk">… 길어서 여기까지만 보여요</span>}</pre>;
}

// The changed files with the merge state. `ask`: sends the merge request to the orchestrator (absent where the user may only look).
export const TaskChanges = memo(function TaskChanges({ orchId, task, ask, compact = false }: { orchId: string; task: OrchTask; ask?(text: string): void; compact?: boolean }) {
  const read = useTaskChanges(orchId, task), [open, setOpen] = useState(''), [unfolded, setUnfolded] = useState<string[]>([]), [asked, setAsked] = useState<string[]>([]);
  // Commits that changed no file (a merge of work that was already there, measured on a "main에 합치기" task) are nothing to show.
  const changes = read?.filter(change => change.missing || change.files.length + (change.more ?? 0) > 0);
  if (!task.changes?.length || changes?.length === 0) return null;
  if (!changes) return compact ? null : <section className="orch-detail-part orch-changes" aria-label="바뀐 것"><h3>바뀐 것</h3><p className="orch-muted">불러오는 중</p></section>;
  return <section className="orch-detail-part orch-changes" aria-label="바뀐 것">
    {!compact && <h3 title="이 작업에서 러너가 커밋한 변경">바뀐 것</h3>}
    {changes.map(change => {
      const sent = asked.includes(change.runner), files = change.files.length + (change.more ?? 0), listed = unfolded.includes(change.runner);
      return <div key={change.runner} className="orch-change">
        <p className="orch-change-head">
          {change.missing ? <span>변경을 읽지 못했어요</span> : compact ? <span>{`파일 ${files}개`}</span>
            : <button type="button" className="orch-fold" aria-expanded={listed} title={listed ? '파일 목록 접기' : '파일 목록 펼치기'} onClick={() => setUnfolded(previous => listed ? previous.filter(id => id !== change.runner) : [...previous, change.runner])}><Icon name={listed ? 'chevronDown' : 'chevronRight'} size={12} />{`파일 ${files}개`}</button>}{!change.missing && lines(change.add, change.del)}
          {change.branch && <code title="변경이 있는 브랜치" dir="ltr">{change.branch}</code>}
          {change.merged ? <em className="orch-merged"><Icon name="check" size={12} />{change.base}에 합쳐짐</em>
            : change.base && change.branch !== change.base && ask && can('chat/send') ? <button type="button" className={compact ? 'primary' : undefined} disabled={sent} title="오케스트레이터에게 합쳐 달라고 요청해요" onClick={() => { ask(mergeRequest(task, change)); setAsked(previous => [...previous, change.runner]); }}>{sent ? '합치기를 요청했어요' : `${change.base}에 합치기`}</button>
            : change.base && change.branch !== change.base && <small className="orch-muted">{change.base}에 아직 합치지 않았어요</small>}
        </p>
        {!compact && listed && <ul className="orch-change-files">{change.files.map(file => {
          const key = `${change.runner}:${file.path}`, shown = open === key;
          return <li key={file.path}><button type="button" aria-expanded={shown} onClick={() => setOpen(shown ? '' : key)}><Icon name={shown ? 'chevronDown' : 'chevronRight'} size={12} /><span className="orch-path" dir="ltr">{LTR}{file.path}</span>{lines(file.add, file.del)}</button>
            {shown && <FileDiff orchId={orchId} taskId={task.id} runner={change.runner} path={file.path} />}</li>;
        })}{(change.more ?? 0) > 0 && <li className="orch-muted">외 {change.more}개</li>}</ul>}
      </div>;
    })}
  </section>;
});
