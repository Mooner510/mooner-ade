// The two orchestrators in the settings (docs/DESK.md "V1에서 전환"): V2 is the desk, V1 the orchestration mode. Only one is on. The switch is the PC's built-in plugin
// `orchestrator` (V1): on is V1, off is V2. Going to V2 brings over what V1 had open (`desk/v1/take`); going back leaves the desk's list waiting.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api } from '../api';
import { errorText } from '../errors';
import { refreshOrchestration, useOrchOn } from '../orchestration/store';
import { pluginsBridge } from '../PluginSettings';
import { askConfirm } from '../scheduler/RunControl';
import { Group, Row } from '../settings-rows';
import { deskHere, ORCH_VERSION, refreshDesk, useDeskState } from './store';
import { switchText, type V1Left } from './thread';
import './desk.css';

type Left = V1Left & { on: boolean; made: boolean };
const RULES_MAX = 4000;

// The plugin's switch reaches the server a moment later: nothing is brought over before the server says V1 is off.
async function turn(version: 1 | 2) {
  const bridge = pluginsBridge();
  if (!bridge) throw new Error('PC의 MoonerADE에서 전환할 수 있습니다.');
  await bridge.setBuiltin('orchestrator', version === 1);
  for (let tries = 0; tries < 80; tries++) {
    if (((await api<{ off?: boolean }>('desk/state')).off === true) === (version === 1)) return;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('전환이 끝나지 않았습니다. 잠시 뒤 다시 시도하세요.');
}

function RulesRow({ value, report }: { value: string; report(cause: unknown): void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => { setDraft(value); }, [value]);
  return <Row title="새 채팅에 알릴 규칙" hint="오케스트레이터가 여는 채팅마다 AI에게 알립니다. 비밀번호와 토큰은 적지 마세요.">
    <textarea className="desk-rules" aria-label="새 채팅에 알릴 규칙" rows={4} maxLength={RULES_MAX} placeholder="예: 커밋 메시지는 한국어로 쓴다" value={draft} onChange={event => setDraft(event.target.value)}
      onBlur={() => { if (draft !== value) void api('desk/rules', { text: draft }).then(() => refreshDesk(), report); }} /></Row>;
}

// `v1`: V1's own settings, shown while it is the one in use.
export function OrchestratorSettings({ v1 }: { v1: ReactNode }) {
  const v1On = useOrchOn(), desk = useDeskState(), [left, setLeft] = useState<Left | null>(null), [busy, setBusy] = useState(''), [error, setError] = useState('');
  const report = useCallback((cause: unknown) => setError(errorText(cause)), []);
  const look = useCallback(() => api<Left>('desk/v1').then(value => { setLeft(value); return value; }), []);
  useEffect(() => { if (deskHere) { void look().catch(report); void refreshDesk(); } }, [look, report, v1On]);
  // `ask`: the question before it; nothing shows as under way until it is answered.
  const run = async (name: string, job: () => Promise<void>, ask?: () => Promise<boolean>) => { setError(''); try { if (ask && !await ask()) return; } catch (cause) { report(cause); return; } setBusy(name); try { await job(); } catch (cause) { report(cause); } finally { setBusy(''); void refreshOrchestration(); void refreshDesk(); void look().catch(() => {}); } };
  const take = async () => { const { moved, failed } = await api<{ moved: number; failed: number }>('desk/v1/take'); if (failed) throw new Error(`작업 ${moved}개를 옮겼고, ${failed}개는 옮기지 못했습니다. 아래에서 다시 가져올 수 있습니다.`); };
  const show = (version: 1 | 2) => dispatchEvent(new CustomEvent(ORCH_VERSION, { detail: version }));
  const toV2 = () => run('v2', async () => { await turn(2); await take(); show(2); }, async () => askConfirm('오케스트레이터 V2로 전환할까요?', switchText(await look()), 'V2로 전환'));
  const waiting = desk.state?.requests.filter(item => item.state === 'waiting' || item.state === 'choose').length ?? 0;
  const toV1 = () => run('v1', async () => { await turn(1); show(1); }, () => askConfirm('오케스트레이터 V1로 돌아갈까요?', [waiting > 0 && `기다리는 요청 ${waiting}개는 V2로 다시 전환할 때까지 멈춥니다.`, '일하는 채팅은 탭에서 그대로 계속합니다. V1에는 새 기능이 더해지지 않습니다.'].filter(Boolean).join('\n\n'), 'V1로 전환'));
  if (!deskHere) return <>{v1On && v1}</>;
  const locked = busy !== '' || !pluginsBridge();
  const use = (version: 1 | 2, on: boolean, go: () => void) => on ? <span className="desk-in-use">사용 중</span>
    : <button type="button" className={version === 2 ? 'primary' : undefined} disabled={locked} title={pluginsBridge() ? undefined : 'PC의 MoonerADE에서 전환할 수 있습니다'} onClick={go}>{busy === `v${version}` ? '전환하는 중' : `V${version}로 전환`}</button>;
  return <>
    {error && <p className="setting-note desk-failed" role="alert">{error}</p>}
    <Group title="버전">
      <p className="setting-note">둘 중 하나만 쓸 수 있습니다.</p>
      <Row title="오케스트레이터 V2" hint="한 곳에서 말하면 맞는 채팅이 일하고, 결과와 질문이 그곳에 모입니다.">{use(2, !v1On, toV2)}</Row>
      {(v1On || left?.made) && <Row title="오케스트레이터 V1" hint="오케스트레이터가 계획을 세워 러너에게 맡기는 오케스트레이션 모드입니다. 새 기능은 더해지지 않습니다.">{use(1, v1On, toV1)}</Row>}
    </Group>
    {v1On ? v1 : <Group title="작업">
      {left && left.items.length + left.rules > 0 && <Row title="V1에 남은 작업" hint={[left.items.length && `작업 ${left.items.length}개`, left.rules && `지속 규칙 ${left.rules}개`].filter(Boolean).join(', ')}>
        <button type="button" disabled={busy !== ''} onClick={() => void run('take', async () => { await take(); if (left.items.length) show(2); })}>{busy === 'take' ? '가져오는 중' : '가져오기'}</button></Row>}
      {desk.state && <RulesRow value={desk.state.rules} report={report} />}
    </Group>}
  </>;
}
