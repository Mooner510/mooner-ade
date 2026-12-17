import { WorkingMark } from './IssueLive';
import { dueText, SOURCE_LABEL, type IssueBrief, type SourceType } from './store';

const paths = {
  mail: 'M2 5h20v14H2zM2 6l10 8L22 6',
  teams: 'M3 4h14v11H9l-5 4v-4H3zM20 9h2v10h-3v3l-4-3h-4',
  jira: 'M12 2l10 10-10 10L2 12zM12 8l4 4-4 4-4-4z',
  confluence: 'M12 6C9 4 6 4 2 5v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1v14',
  calendar: 'M3 5h18v16H3zM7 3v4m10-4v4M3 10h18M8 15l3 3 5-5',
  link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  due: 'M3 5h18v16H3zM7 3v4m10-4v4M3 10h18M8 15h.5m3.5 0h.5m3.5 0h.5',
  late: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M12 7v6m0 3v.2',
  failed: 'M8 2h8l6 6v8l-6 6H8l-6-6V8zM9 9l6 6m0-6-6 6',
  draft: 'M4 20l1-5L17 3l4 4L9 19zM14 6l4 4M13 20h8',
  moved: 'M9 4l4 4-4 4M3 8h10M15 12l-4 4 4 4m-4-4h10',
  done: 'M3 12l6 6L21 6'
};
export function Mark({ name }: { name: keyof typeof paths }) {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function Due({ due, done, detail = false }: { due: string; done: boolean; detail?: boolean }) {
  const { gap, text, rel, full } = dueText(due);
  const tone = done ? 'done' : gap < 0 ? 'late' : gap === 0 ? 'today' : gap <= 3 ? 'soon' : 'later';
  const label = done || gap > 3 ? text : gap === 0 ? '오늘 마감' : rel;
  const title = `마감일 ${due.slice(0, 4)}년 ${full} · ${done ? '완료' : rel}`;
  return <time className="issue-due" dateTime={due} data-due={tone} title={title} aria-label={title}>
    <Mark name={done ? 'done' : tone === 'late' ? 'late' : 'due'} />{detail && !done && gap !== 0 && gap <= 3 ? `${text} · ${rel}` : label}
  </time>;
}

function Sources({ sources }: { sources: IssueBrief['sources'] }) {
  const types = [...new Set(sources.map(source => source.type))];
  const sourceName = (type: SourceType) => SOURCE_LABEL[type];
  return <>{types.slice(0, 2).map(type => {
    const title = [sourceName(type), ...sources.filter(source => source.type === type).map(source => source.label).filter(Boolean)].join(' · ');
    return <span key={type} className="issue-source" data-source={type} title={title} aria-label={title} role="img">
      <Mark name={type} /><span>{sourceName(type)}</span>
    </span>;
  })}
    {types.length > 2 && <span className="issue-source-count" title={types.slice(2).map(sourceName).join(', ')}>+{types.length - 2}</span>}
  </>;
}

export function IssueMeta({ issue, done = false, compact = false }: { issue: IssueBrief; done?: boolean; compact?: boolean }) {
  return <span className="issue-row-side">
    <WorkingMark working={issue.working} />
    {issue.failed && <span className="issue-failed" title={issue.failed.error}><Mark name="failed" />실행 실패</span>}
    {!compact && issue.moved && <span className="issue-moved" role="img" aria-label="직접 옮김" title="직접 옮겼습니다. AI가 다음에 확인합니다."><Mark name="moved" /></span>}
    {!compact && issue.drafts > 0 && <span className="issue-drafts" title={`보내기 전 초안 ${issue.drafts}개`}><Mark name="draft" />초안 {issue.drafts}</span>}
    {!compact && <Sources sources={issue.sources} />}
    {issue.due && <Due due={issue.due} done={done} />}
  </span>;
}
