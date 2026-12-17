import { Icon } from './Icon';
import { copyText } from './toast';

type CachePart = { label: string; tokens: number };
type WriteExample = { title: string; at: number; provider: string; written: number; input: number };
type Finding = {
  id: string; tone: 'info' | 'good' | 'improve'; title: string; text: string; metric?: string;
  context?: string; parts?: CachePart[]; examples?: WriteExample[];
};
export type UsageReport = { suggestions: Finding[] };
const num = (n: number) => n.toLocaleString('ko-KR');
const share = (n: number, total: number) => `${(100 * n / total).toFixed(1)}%`;
const exampleWhen = (e: WriteExample) => new Date(e.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const exampleAmount = (e: WriteExample) => `${num(e.written)}토큰 · 입력의 ${share(e.written, e.input)}`;

function copyFinding(item: Finding) {
  return [
    [item.title, item.metric, item.context].filter(Boolean).join(' · '), item.text,
    ...(item.parts || []).map(part => `${part.label} ${num(part.tokens)}토큰`),
    ...(item.examples || []).map(e => `${e.title} · ${exampleWhen(e)} · ${exampleAmount(e)}`)
  ].join('\n');
}

export function StatTile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return <div className="stats-tile" title={hint || value}>
    <small>{label}</small>
    <b>{value}</b>
  </div>;
}

function CacheMix({ parts }: { parts: CachePart[] }) {
  const total = parts.reduce((sum, part) => sum + part.tokens, 0);
  if (!total) return null;
  return <div className="assessment-mix">
    <div className="assessment-track" aria-hidden="true">{parts.map(part =>
      <i key={part.label} style={{ width: `${100 * part.tokens / total}%` }} />)}</div>
    <dl>{parts.map(part => <div key={part.label} title={`${num(part.tokens)}토큰`}>
      <dt>{part.label}</dt><dd>{share(part.tokens, total)}</dd>
    </div>)}</dl>
  </div>;
}

export function UsageAssessment({ report, copy }: { report?: UsageReport; copy?: boolean }) {
  const findings = report?.suggestions ?? [];
  return <section className="stats-assessment">
    <div className="stats-section-head"><h3>사용 평가</h3>
      {copy && findings.length > 0 && <button type="button" className="stats-text-button" aria-label="사용 평가 복사" onClick={() => copyText(findings.map(copyFinding).join('\n\n'))}><Icon name="copy" size={14} />복사</button>}
    </div>
    {findings.length ? <div className="assessment-cards">{findings.map(item =>
      <article key={item.id} className="assessment-card" data-tone={item.tone}>
        <h4><Icon size={16} name={item.id === 'cache' ? 'layers' : item.id === 'quota' ? 'clock' : item.id === 'cache-write' ? 'edit' : 'compress'} />{item.title}</h4>
        {item.metric && <strong className="assessment-metric">{item.metric}</strong>}
        {item.context && <b className="assessment-context">{item.context}</b>}
        <p>{item.text}</p>
        {item.parts && <CacheMix parts={item.parts} />}
        {!!item.examples?.length && <details className="assessment-examples">
          <summary>쓰기량이 큰 턴 {item.examples.length}개 보기</summary>
          <ul>{item.examples.map((e, index) => <li key={index}>
            <b>{e.title}</b><span>{exampleWhen(e)} · {e.provider === 'claude' ? 'Claude Code' : e.provider === 'codex' ? 'Codex' : e.provider === 'grok' ? 'Grok Build' : e.provider}</span>
            <strong>{exampleAmount(e)}</strong>
          </li>)}</ul>
        </details>}
      </article>)}</div> : <p className="stats-empty">이 범위에는 캐시 사용이나 한도를 평가할 측정값이 없어요.</p>}
  </section>;
}
