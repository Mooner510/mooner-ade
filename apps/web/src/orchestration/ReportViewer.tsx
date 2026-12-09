// The reports of the task shown in full (docs/ORCHESTRATOR.md, "보고서"): what the orchestrator published first, then each runner's own, the
// newest first. One is open at a time unless the user opens more; the blocks of a report are read when it is opened and again when it changes.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { DiffLayoutChoice, Settings } from '../Editor';
import { Icon, IconButton } from '../Icon';
import { ReportBlocks } from './ReportBlocks';
import { isUnread, markAllRead, markRead, reportRows, useReadMap } from './report-read';
import { STATUS_LABEL } from './Board';
import type { Board, OrchTask, Report, ReportHead } from './store';

// A report read once is kept until it changes (its `updatedAt` is part of the key).
const cache = new Map<string, Report>();
export function useReport(orchId: string, head: ReportHead, wanted: boolean) {
  const key = `${orchId}:${head.id}:${head.updatedAt}`, [report, setReport] = useState<Report | null>(() => cache.get(key) ?? null), [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!wanted) return;
    const known = cache.get(key);
    if (known) { setReport(known); return; }
    let live = true;
    api<Report>('orch/report', { id: orchId, report: head.id }).then(next => { cache.set(key, next); if (cache.size > 40) cache.delete(cache.keys().next().value!); if (live) { setReport(next); setFailed(false); } }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [key, wanted]);
  return { report, failed };
}

const ReportCard = memo(function ReportCard({ orchId, head, open, focus, onToggle, author, sendTo, settings, onDiffLayout }: {
  orchId: string; head: ReportHead; open: boolean; focus: boolean; onToggle(id: string): void; author: { projectId: string; chatId: string }; sendTo: string; settings: Settings; onDiffLayout(layout: DiffLayoutChoice): void;
}) {
  const { report, failed } = useReport(orchId, head, open), unread = isUnread(useReadMap(), orchId, head), card = useRef<HTMLElement>(null);
  // Open is read (on this device only); a report that changes afterwards is unread again.
  useEffect(() => { if (open) markRead(orchId, head); }, [open, orchId, head.id, head.updatedAt]);
  useEffect(() => { if (focus && open) card.current?.scrollIntoView({ block: 'nearest' }); }, [focus, open]);
  return <article ref={card} className="orch-report" data-open={open || undefined} data-unread={unread || undefined}>
    <button type="button" className="orch-report-head" aria-expanded={open} onClick={() => onToggle(head.id)}>
      <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} /><strong>{head.title}</strong>{head.verdict && <span className="orch-report-verdict">{head.verdict}</span>}{unread && <i className="orch-unread-dot" role="img" aria-label="읽지 않음" />}
      {head.by.kind === 'runner' && <small>{head.by.title}</small>}
      <time dateTime={new Date(head.updatedAt).toISOString()}>{new Date(head.updatedAt).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })}</time>
    </button>
    {open && (report ? <ReportBlocks orchId={orchId} report={report} author={author} sendTo={sendTo} settings={settings} onDiffLayout={onDiffLayout} />
      : failed ? <p className="orch-report-note" role="status">보고서를 불러올 수 없어요.</p> : <div className="orch-report-blocks" aria-busy="true" />)}
  </article>;
});

export const TaskReports = memo(function TaskReports({ board, task, home, settings, focus, onDiffLayout }: { board: Board; task: OrchTask; focus?: string; home: { projectId: string; chatId: string }; settings: Settings; onDiffLayout(layout: DiffLayoutChoice): void }) {
  const heads = useMemo(() => board.reports.filter(item => item.taskId === task.id).sort((a, b) => Number(b.by.kind === 'orchestrator') - Number(a.by.kind === 'orchestrator') || b.updatedAt - a.updatedAt), [board.reports, task.id]);
  // The first report is open; a report the user closed stays closed, one they opened stays open.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const toggle = (id: string) => setToggled(previous => ({ ...previous, [id]: !(previous[id] ?? id === heads[0]?.id) }));
  // A report picked in the collection opens, whatever else was.
  useEffect(() => { if (focus) setToggled(previous => ({ ...previous, [focus]: true })); }, [focus]);
  if (!heads.length) return null;
  return <section className="orch-reports" aria-label="보고서">{heads.map((head, index) => {
    const by = head.by, runner = by.kind === 'runner' ? board.runners.find(item => item.id === by.id) : undefined;
    return <ReportCard key={head.id} orchId={board.id} head={head} open={toggled[head.id] ?? index === 0} focus={focus === head.id} onToggle={toggle} author={runner ? { projectId: runner.projectId, chatId: runner.chatId } : home} sendTo={home.chatId} settings={settings} onDiffLayout={onDiffLayout} />;
  })}</section>;
});

const TIME = (at: number) => { const date = new Date(at), today = new Date(); return date.toDateString() === today.toDateString() ? date.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' }) : date.toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' }); };
// Every report of the orchestrator in one list, the newest first: what has been reported, by which task, and what is still unread (kept on this device).
export const ReportCenter = memo(function ReportCenter({ board, onOpen, onClose }: { board: Board; onOpen(taskId: string, reportId: string): void; onClose(): void }) {
  const read = useReadMap(), [unreadOnly, setUnreadOnly] = useState(false);
  const all = useMemo(() => reportRows(board, read, false), [board, read]), rows = unreadOnly ? all.filter(row => row.unread) : all, unread = all.filter(row => row.unread).length;
  const missing = board.tasks.filter(task => task.status === 'done' && !board.reports.some(item => item.taskId === task.id));
  return <section className="orch-detail orch-rcenter" aria-label="보고서 모음">
    <header className="orch-pane-head"><strong>보고서</strong><small title="이 기기에서 읽은 기준이에요">{all.length}개{unread > 0 ? `, 읽지 않음 ${unread}` : ''}</small>
      <button type="button" className="orch-rc-all secondary" disabled={!unread} onClick={() => markAllRead(board.id, all.filter(row => row.unread).map(row => row.head))}>모두 읽음</button>
      <IconButton icon="x" className="orch-detail-close" label="닫기" onClick={onClose} /></header>
    <div className="orch-rc-filter" role="tablist" aria-label="보고서 거르기">
      <button type="button" role="tab" aria-selected={!unreadOnly} onClick={() => setUnreadOnly(false)}>전체<small>{all.length}</small></button>
      <button type="button" role="tab" aria-selected={unreadOnly} onClick={() => setUnreadOnly(true)}>읽지 않음<small>{unread}</small></button>
    </div>
    <div className="orch-detail-scroll">
      {rows.length === 0 && <p className="orch-report-note" role="status">{unreadOnly ? '읽지 않은 보고서가 없어요' : '아직 보고서가 없어요'}</p>}
      {rows.length > 0 && <ul className="orch-rc-list">{rows.map(({ head, task, unread: isNew }) => <li key={head.id}>
        <button type="button" className="orch-rc-row" data-unread={isNew || undefined} onClick={() => onOpen(head.taskId, head.id)}>
          <i className="orch-unread-dot" aria-hidden="true" data-off={!isNew || undefined} />
          <span className="orch-rc-main"><strong>{head.title}</strong>{head.verdict && <span className="orch-report-verdict">{head.verdict}</span>}<small>{task?.title ?? '삭제된 작업'}{head.by.kind === 'runner' && <span className="orch-rc-by">{head.by.title}</span>}</small></span>
          {task && <em data-status={task.status}>{STATUS_LABEL[task.status]}</em>}
          <time dateTime={new Date(head.updatedAt).toISOString()}>{TIME(head.updatedAt)}</time>
        </button></li>)}</ul>}
      {!unreadOnly && missing.length > 0 && <div className="orch-rc-missing"><h3 title="끝났지만 보고서를 남기지 않은 작업">보고서 없는 완료 작업</h3>
        <ul>{missing.map(task => <li key={task.id}><button type="button" className="orch-rc-row" onClick={() => onOpen(task.id, '')}><Icon name="check" size={12} /><span className="orch-rc-main"><strong>{task.title}</strong></span><em data-status="done">{STATUS_LABEL.done}</em></button></li>)}</ul></div>}
    </div>
  </section>;
});
