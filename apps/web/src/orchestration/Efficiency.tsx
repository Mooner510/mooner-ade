// What the context work costs and saves (docs/plan/ORCH_CONTEXT_PACK_20261208.md 10.2, local-server/src/orchestration/stats.js): a screen of its own, entered from the sidebar's
// "효율" (OrchestratorList.tsx, NavScreens.tsx), with the
// numbers that tell whether the shared context pays (the start of a new session reads from the cache, messages that broke in, what was continued or started anew, each
// topic's cost), each with a line that says what it means, and, when one of the doc's loss criteria is met, a line that says so. Counts only, never text.
import { memo, useState } from 'react';
import { api } from '../api';
import { Icon } from '../Icon';
import { can } from '../transport';
import { money } from './Board';
import type { Board, Efficiency } from './store';

const percent = (value: number | null | undefined) => value === null || value === undefined ? '—' : `${Math.round(value * 100)}%`;
const seconds = (ms: number | null) => ms === null ? '—' : ms < 60_000 ? `${Math.round(ms / 1000)}초` : `${Math.round(ms / 60_000)}분`;

// One number with its plain name and, under it, one line saying what it means: on the screen, not behind a tooltip.
const Stat = ({ label, value, what }: { label: string; value: string; what: string }) => <li><small>{label}</small><b>{value}</b><span>{what}</span></li>;

// A warning in the user's words: the server's `text` is English for the orchestrator, `data` carries the numbers. A kind the board does not know yet keeps that text.
type Signal = Efficiency['signals'][number] & { data?: { n?: number; over?: number; ratios?: number[]; share?: number; merges?: boolean; title?: string } };
export function signalText(signal: Signal) {
  const data = signal.data ?? {}, n = data.n ?? 0;
  switch (signal.id) {
    case 'start_cache': return `최근 하루 새 러너 ${n}개가 같은 모델과 같은 도구의 세션이 1시간 안에 캐시를 덥혀 두었는데도 첫 요청에서 캐시를 못 읽었어요. 지침 앞부분이 세션마다 달라졌을 수 있어요.`;
    case 'steer': return `최근 하루 우편함을 거치지 않고 일하는 턴에 끼어든 말이 ${n}번이에요(기준 ${data.over ?? 3}번).`;
    case 'cost_ratio': return `최근 주제 ${n}개가 하나의 세션으로 이어 했을 때의 추정 비용보다 ${(data.ratios ?? []).map(ratio => `${ratio}배`).join(', ')} 들었어요(기준 ${data.over}배). 이 프로젝트는 이어 쓰기가 나아요.`;
    case 'merge': return `${data.merges ? '병합' : '러너'} 가운데 ${percent(data.share)}가 ${data.merges ? '충돌하거나 실패했어요' : '같은 시간에 다른 러너와 같은 파일을 고쳤어요'}(기준 ${percent(data.over)}). 동시에 돌리는 수를 줄이고 맡는 영역을 나눠 주세요.`;
    case 'revisions': return `"${data.title}"의 이해가 최근 1시간에 ${n}번 다시 쓰였어요(기준 ${data.over}번). 다시 쓸 때마다 다음 세션이 공유 앞부분을 못 읽어요.`;
    case 'user_edits': return `"${data.title}"의 이해를 사용자가 ${n}번 고치거나 되돌렸어요. 다음 세션이 시작하기 전에 확인해 주세요.`;
    default: return signal.text;
  }
}

export const EfficiencyBlock = memo(function EfficiencyBlock({ board, report }: { board: Board; report(cause: unknown): void }) {
  const found = board.efficiency, [busy, setBusy] = useState(false);
  if (!found) return null;
  const { sessions, choices, mail, closeouts, orchestrator } = found, warn = found.signals.length > 0;
  const download = () => {
    setBusy(true);
    void api<Efficiency>('orch/efficiency', { id: board.id }).then(data => {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      link.download = `ade-efficiency-${board.id.slice(0, 8)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }, report).finally(() => setBusy(false));
  };
  return <div className="orch-eff" data-warn={warn || undefined}>
    <p className="orch-eff-lede">{sessions.firstRequests ? `러너가 읽은 입력의 ${percent(sessions.sessionHit)}를 캐시에서 읽었어요. 캐시에서 읽으면 값이 훨씬 싸요.` : '아직 새로 시작한 러너가 없어요.'}</p>
    <div className="orch-eff-body">
      {warn && <ul className="orch-eff-signals" role="alert">{(found.signals as Signal[]).map(signal => <li key={`${signal.id}:${signal.topic ?? ''}`}><Icon name="alert" size={13} />{signal.data ? signalText(signal) : signal.text}</li>)}</ul>}
      <ul className="orch-eff-stats">
        <Stat label="세션 전체 캐시" value={percent(sessions.sessionHit)} what="러너가 시작부터 지금까지 읽은 입력 중 캐시에서 읽은 몫" />
        <Stat label="첫 요청 캐시" value={percent(sessions.startHit)} what={`새 러너 ${sessions.firstRequests}개의 첫 요청에서 캐시로 읽은 몫, 가장 낮은 것 ${percent(sessions.startHitMin)}. 첫 요청은 원래 낮아요`} />
        <Stat label="첫 요청 쓰기" value={sessions.startWrite === null ? '—' : `${sessions.startWrite}토큰`} what="첫 요청이 캐시에 새로 쓴 평균 양" />
        <Stat label="맥락에서 시작" value={`${sessions.packed}개`} what={`작업의 맥락을 받고 시작한 러너. 지침 ${sessions.startInstructions}, 메시지 ${sessions.startMessage}`} />
        <Stat label="겹쳐 쓰기 피함" value={`${found.gate?.avoided ?? 0}회`} what={`같은 앞부분의 러너를 잠깐 기다리게 해 캐시를 두 번 쓰지 않은 횟수. 기다린 러너 ${found.gate?.waits ?? 0}개, 평균 ${found.gate?.waitMs === null || found.gate?.waitMs === undefined ? '—' : `${(found.gate.waitMs / 1000).toFixed(1)}초`}`} />
        <Stat label="이어 쓰기" value={`${choices.continued}회`} what={`쉬는 러너에게 이어 맡긴 횟수. 그중 새로 띄우라는 조언을 어긴 것 ${choices.againstAdvice}회`} />
        <Stat label="새로 띄움" value={`${choices.fresh}회`} what="조언대로 새 러너를 띄운 횟수" />
        <Stat label="끼어든 말" value={`${mail.steers}회`} what={`일하는 러너에게 도중에 전한 말. 그중 우편함이 3분 기다린 뒤 넣은 수정 ${(mail as typeof mail & { framed?: number }).framed ?? 0}회는 경고에 세지 않음. 고친 지시 ${mail.amended}개 중 읽힌 것 ${mail.read}개, 평균 ${seconds(mail.waitMs)} 기다림`} />
        <Stat label="마무리 기록" value={`${closeouts.total}개`} what={`작업이 끝나며 남긴 기록. 없음 ${closeouts.none}, 자동 ${closeouts.auto}, 세부 기록 ${closeouts.withDetail}`} />
        <Stat label="세션 교체" value={`${orchestrator.swaps}회`} what={`오케스트레이터 대화를 가볍게 새로 시작한 횟수. 새 세션의 첫 요청 캐시 ${percent(orchestrator.startHit)}`} />
      </ul>
      {found.topics.length > 0 && <><table className="orch-eff-topics"><thead><tr><th>작업</th><th>비용</th><th>러너</th><th>첫 요청 캐시</th><th>개요 버전</th><th>정리, 수정, 되돌림</th><th>세부 조회</th></tr></thead>
        <tbody>{found.topics.map(topic => <tr key={topic.id}><th scope="row">{topic.title}</th><td>{money(topic.costUsd)}</td><td>{topic.runners}</td><td>{percent(topic.startHit)}</td><td>v{topic.version}</td><td>{topic.folds}, {topic.edits}, {topic.reverts}</td><td>{topic.lookups}{topic.emptyLookups ? ` (빈손 ${topic.emptyLookups})` : ''}</td></tr>)}</tbody></table>
        <small className="orch-eff-note">정리: 개요 글을 줄인 횟수. 수정: 사람이 고친 횟수. 세부 조회: 오케스트레이터가 세부 기록을 찾아 읽은 횟수</small></>}
      <footer><small>개수만 모으고 글은 저장하지 않아요</small>{can('orch/efficiency') && <button type="button" className="secondary" disabled={busy} onClick={download}>JSON으로 내보내기</button>}</footer>
    </div>
  </div>;
});
