// The two screens the sidebar opens besides the whole view and a topic (7차 시안's left list, OrchestratorList.tsx): the project screen ("프로젝트 화면":
// the topics with what they need and cost, what each account has used, the spending limits) and the efficiency screen ("효율", Efficiency.tsx).
// Both open in the place of the board, with the same head as a topic's screen: "전체" back, then the name.
import { memo } from 'react';
import { basename } from '../api';
import { Icon } from '../Icon';
import { money } from './Board';
import { EfficiencyBlock } from './Efficiency';
import { Dot } from './Decisions';
import { useOrchUsage } from './StatusBar';
import { StateWord, TopicChips, TopicMark } from './TopicParts';
import type { Topic } from './topics';
import type { Board, Orchestrator, WindowRule } from './store';
import './nav.css';

const day = (at: number) => new Date(at).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const windowWord = (rule: WindowRule) => rule.window === 'session' ? '5시간' : '주간';
// A topic's state in words, as the sidebar and the cards say it; one with nothing going on reads "모두 끝남" (the 시안), or "대기" when its work only waits.
export const TopicState = ({ topic }: { topic: Topic }) => topic.counts.ask || topic.counts.problem || topic.fresh.length || topic.counts.work
  ? <TopicChips topic={topic} /> : <span className="tp-chips">{topic.counts.wait ? <StateWord state="wait" count={topic.counts.wait} /> : <span className="tp-state" data-state="done"><Dot kind="done" size={14} />모두 끝남</span>}</span>;

const Head = ({ title, sub, onBack, children }: { title: string; sub?: string; onBack(): void; children?: React.ReactNode }) => <header className="nav-head">
  <div className="tp-vhead"><button type="button" className="tp-back" onClick={onBack}><Icon name="chevronLeft" size={14} />전체</button><h2>{title}{sub && <small>{sub}</small>}</h2></div>
  {children}
</header>;

type ProjectProps = { orch: Orchestrator; board: Board | null; topics: Topic[]; active: boolean; onBack(): void; onOpen(id: string): void; onProject(root: string): void };
export const ProjectScreen = memo(function ProjectScreen({ orch, board, topics, active, onBack, onOpen, onProject }: ProjectProps) {
  const { usage } = useOrchUsage(orch.id, active);
  const roots = board?.projects.map(project => project.root) ?? orch.config.projects, limit = orch.config.limit;
  return <div className="orch-dash nav-screen" aria-label="프로젝트">
    <Head title="프로젝트와 사용량" onBack={onBack}>
      <p className="nav-goal"><span>{day(orch.createdAt)}부터</span></p>
    </Head>
    <section className="nav-sec"><h3>프로젝트</h3>
      <ul className="nav-kv">{roots.map(root => <li key={root}><button type="button" className="nav-link" onClick={() => onProject(root)}><Icon name="folder" size={13} />{basename(root)}</button><b className="nav-root">{root}</b></li>)}</ul>
    </section>
    <section className="nav-sec"><h3>대주제</h3>
      {topics.length ? <table className="nav-t"><thead><tr><th scope="col">이름</th><th scope="col" className="r">상태</th><th scope="col" className="r">비용</th></tr></thead>
        <tbody>{topics.map(topic => <tr key={topic.id}><td><button type="button" className="nav-link" onClick={() => onOpen(topic.id)}><TopicMark topic={topic} />{topic.title}</button></td><td className="r"><TopicState topic={topic} /></td><td className="r">{money(topic.cost)}</td></tr>)}</tbody></table>
        : <p className="nav-calm">아직 대주제가 없어요.</p>}
    </section>
    <section className="nav-sec"><h3>계정 사용량</h3><p className="nav-what">러너가 쓰는 계정이 남은 사용량이에요</p>
      {usage?.accounts.length ? <ul className="nav-kv">{usage.accounts.map(account => <li key={`${account.agent}:${account.account}`}>
        <span>{account.name}{account.plan && <small> {account.plan}</small>}</span>
        <b>{account.billing === 'subscription' ? (account.windows?.length ? account.windows.map(line => `${line.window} ${line.usedPercent}%`).join(', ') : '—') : account.credit?.allowed ? `${money(account.credit.spentUsd ?? 0)}${account.credit.capUsd ? ` / ${money(account.credit.capUsd)}` : ''}` : '크레딧 금지'}</b>
      </li>)}</ul> : <p className="nav-calm">{usage ? '쓸 수 있는 계정이 없어요.' : '사용량을 읽는 중이에요.'}</p>}
    </section>
    <section className="nav-sec"><h3>제한</h3>
      {limit && (limit.cost || limit.share || limit.usage) ? <ul className="nav-kv">
        {limit.cost !== undefined && <li><span>비용 제한</span><b>{money(board?.totals.costUsd ?? 0)} / {money(limit.cost)}</b></li>}
        {limit.share && <li><span>사용량 할당 ({windowWord(limit.share)})</span><b>{limit.share.percent}%</b></li>}
        {limit.usage && <li><span>사용량 한도 ({windowWord(limit.usage)})</span><b>{limit.usage.percent}%</b></li>}
      </ul> : <p className="nav-calm">정한 제한이 없어요. 오케스트레이터 설정에서 정할 수 있어요.</p>}
    </section>
  </div>;
});

export const EfficiencyScreen = memo(function EfficiencyScreen({ board, onBack, report }: { board: Board; onBack(): void; report(cause: unknown): void }) {
  return <div className="orch-dash nav-screen" aria-label="효율">
    <Head title="효율" onBack={onBack}><p className="nav-goal"><span>러너들이 대주제의 맥락을 나눠 쓰며 비용을 아끼고 있는지 보여 줘요</span></p></Head>
    {board.efficiency ? <EfficiencyBlock board={board} report={report} /> : <p className="nav-calm">아직 모은 숫자가 없어요.</p>}
  </div>;
});
