// The reports of the task shown in full (docs/ORCHESTRATOR.md, "보고서"): what the orchestrator published first, then each runner's own, the
// newest first. One is open at a time unless the user opens more; the blocks of a report are read when it is opened and again when it changes.
import { memo, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { DiffLayoutChoice, Settings } from '../Editor';
import { Icon } from '../Icon';
import { ReportBlocks } from './ReportBlocks';
import type { Board, OrchTask, Report, ReportHead } from './store';

// A report read once is kept until it changes (its `updatedAt` is part of the key).
const cache = new Map<string, Report>();
function useReport(orchId: string, head: ReportHead, wanted: boolean) {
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

const ReportCard = memo(function ReportCard({ orchId, head, open, onToggle, author, sendTo, settings, onDiffLayout }: {
  orchId: string; head: ReportHead; open: boolean; onToggle(id: string): void; author: { projectId: string; chatId: string }; sendTo: string; settings: Settings; onDiffLayout(layout: DiffLayoutChoice): void;
}) {
  const { report, failed } = useReport(orchId, head, open);
  return <article className="orch-report" data-open={open || undefined}>
    <button type="button" className="orch-report-head" aria-expanded={open} onClick={() => onToggle(head.id)}>
      <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} /><strong>{head.title}</strong>
      {head.by.kind === 'runner' && <small>{head.by.title}</small>}
      <time dateTime={new Date(head.updatedAt).toISOString()}>{new Date(head.updatedAt).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })}</time>
    </button>
    {open && (report ? <ReportBlocks orchId={orchId} report={report} author={author} sendTo={sendTo} settings={settings} onDiffLayout={onDiffLayout} />
      : failed ? <p className="orch-report-note" role="status">보고서를 불러올 수 없어요.</p> : <div className="orch-report-blocks" aria-busy="true" />)}
  </article>;
});

export const TaskReports = memo(function TaskReports({ board, task, home, settings, onDiffLayout }: { board: Board; task: OrchTask; home: { projectId: string; chatId: string }; settings: Settings; onDiffLayout(layout: DiffLayoutChoice): void }) {
  const heads = useMemo(() => board.reports.filter(item => item.taskId === task.id).sort((a, b) => Number(b.by.kind === 'orchestrator') - Number(a.by.kind === 'orchestrator') || b.updatedAt - a.updatedAt), [board.reports, task.id]);
  // The first report is open; a report the user closed stays closed, one they opened stays open.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const toggle = (id: string) => setToggled(previous => ({ ...previous, [id]: !(previous[id] ?? id === heads[0]?.id) }));
  if (!heads.length) return null;
  return <section className="orch-reports" aria-label="보고서">{heads.map((head, index) => {
    const by = head.by, runner = by.kind === 'runner' ? board.runners.find(item => item.id === by.id) : undefined;
    return <ReportCard key={head.id} orchId={board.id} head={head} open={toggled[head.id] ?? index === 0} onToggle={toggle} author={runner ? { projectId: runner.projectId, chatId: runner.chatId } : home} sendTo={home.chatId} settings={settings} onDiffLayout={onDiffLayout} />;
  })}</section>;
});
