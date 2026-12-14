// Making or changing a schedule of a Command (docs/SCHEDULER.md "스케줄"): a cron expression with its next times and its meaning in Korean as it is
// typed, the time zone, a start and an end, what to do with missed times, and how many times it may run.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { errorText } from '../errors';
import { Icon, IconButton } from '../Icon';
import { Advanced, Group, Row } from '../settings-rows';
import { Dropdown, Modal } from '../views';
import { schedCall, STATUS_LABEL, type Command, type LimitWindow, type RunStatus, type Schedule } from './store';

type Draft = Omit<Schedule, 'id' | 'createdBy' | 'createdAt' | 'updatedAt'> & { id?: string };
const PRESETS = [{ cron: '0 9 * * *', label: '매일 9시' }, { cron: '0 9 * * 1-5', label: '평일 9시' }, { cron: '0 * * * *', label: '매시' }, { cron: '*/15 * * * *', label: '15분마다' }, { cron: '0 9 * * 1', label: '매주 월요일' }, { cron: '0 0 1 * *', label: '매월 1일' }];
const UNITS = [{ value: 'minute', label: '분' }, { value: 'hour', label: '시간' }, { value: 'day', label: '일' }, { value: 'week', label: '주' }, { value: 'month', label: '개월' }];
const CALENDAR = { minute: '이번 분', hour: '이번 시간', day: '오늘', week: '이번 주', month: '이번 달' };
const COUNTED: RunStatus[] = ['done', 'failed', 'timeout', 'stopped', 'skipped', 'interrupted'];
const ZONES: string[] = (() => { try { return (Intl as any).supportedValuesOf?.('timeZone') ?? []; } catch { return []; } })();
// <input type="datetime-local"> speaks local wall time without a zone.
const local = (at: number | null) => { if (at === null) return ''; const date = new Date(at); return new Date(at - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
const fromLocal = (text: string) => text ? new Date(text).getTime() : null;
// "한 번만": one date and time becomes a cron that matches it, and the schedule may run once.
const cronAt = (text: string) => { const at = new Date(text); return Number.isNaN(at.getTime()) ? '' : `${at.getMinutes()} ${at.getHours()} ${at.getDate()} ${at.getMonth() + 1} *`; };
const nextHour = () => local(Math.ceil((Date.now() + 60_000) / 3_600_000) * 3_600_000);

type Preview = { ok: true; text: string; next: number[]; zone: string } | { ok: false; error: string };
export function useCronPreview(cron: string, zone: string) {
  const [preview, setPreview] = useState<Preview | null>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => { void api<Preview>('sched/cron/preview', { cron, zone, count: 5 }).then(value => { if (live) setPreview(value); }, cause => { if (live) setPreview({ ok: false, error: errorText(cause) }); }); }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [cron, zone]);
  return preview;
}

export function blankSchedule(command: Command): Draft {
  return { commandId: command.id, name: '', enabled: true, cron: '', zone: '', start: null, end: null, missed: 'skip', ...(command.kind === 'service' && { action: 'on' as const }), limits: { total: 0, windows: [], count: ['done', 'failed', 'timeout'] } };
}

export function ScheduleEditor({ command, schedule, localZone, onClose }: { command: Command; schedule: Schedule | null; localZone: string; onClose(): void }) {
  const [draft, setDraft] = useState<Draft>(() => schedule ? structuredClone(schedule) : blankSchedule(command));
  const [error, setError] = useState(''), [saving, setSaving] = useState(false), [reset, setReset] = useState(false), [onceAt, setOnceAt] = useState<string | null>(null);
  const set = (change: Partial<Draft>) => setDraft(previous => ({ ...previous, ...change }));
  const limits = draft.limits, setLimits = (change: Partial<Draft['limits']>) => set({ limits: { ...limits, ...change } });
  // A new schedule opens on its first choice, not on the dialog's close button.
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (schedule) return; const timer = setTimeout(() => first.current?.focus(), 60); return () => clearTimeout(timer); }, [schedule]);
  const preview = useCronPreview(draft.cron.trim() ? draft.cron : '0 0 1 1 *', draft.zone), blank = !draft.cron.trim();
  const putWindow = (index: number, change: Partial<LimitWindow>) => setLimits({ windows: limits.windows.map((item, at) => at === index ? { ...item, ...change } : item) });
  const pickPreset = (cron: string) => { setOnceAt(null); set({ cron, ...(onceAt !== null && { limits: { ...limits, total: 0 } }) }); };
  const pickOnce = (text: string) => { setOnceAt(text); set({ cron: cronAt(text), limits: { ...limits, total: 1 } }); };
  const save = async () => {
    setSaving(true); setError('');
    try { await schedCall('sched/schedule/upsert', { schedule: draft, ...(reset && { resetCount: true }) }); onClose(); }
    catch (cause) { setError(errorText(cause)); }
    finally { setSaving(false); }
  };
  return <Modal className="orch-modal orch-config sched-editor" labelledBy="sched-schedule-title" onClose={onClose}>
    <header className="orch-config-head"><h2 id="sched-schedule-title">{schedule ? '스케줄 편집' : '새 스케줄'}</h2><small>{command.name}</small><IconButton icon="x" label="닫기" onClick={onClose} /></header>
    <div className="orch-config-scroll">
      <Group>
        <Row title="켜기"><input type="checkbox" role="switch" aria-label="스케줄 켜기" checked={draft.enabled} onChange={event => set({ enabled: event.target.checked })} /></Row>
        <Row title="이름" hint="비워도 됩니다"><input type="text" aria-label="스케줄 이름" maxLength={60} value={draft.name} onChange={event => set({ name: event.target.value })} /></Row>
        {command.kind === 'service' && <Row title="동작"><Dropdown label="동작" value={draft.action ?? 'on'} options={[{ value: 'on', label: '켜기' }, { value: 'off', label: '끄기', hint: '켜져 있는 것을 모두 끕니다' }]} onChange={action => set({ action: action as 'on' | 'off' })} /></Row>}
      </Group>
      <Group title="언제">
        <div className="sched-presets">{PRESETS.map((item, index) => <button key={item.cron} type="button" ref={index === 0 ? first : undefined} aria-pressed={onceAt === null && draft.cron === item.cron} onClick={() => pickPreset(item.cron)}>{item.label}</button>)}
          <button type="button" aria-pressed={onceAt !== null} onClick={() => pickOnce(onceAt ?? nextHour())}>한 번만</button></div>
        {onceAt !== null && <Row title="실행할 때" hint="이 때 한 번 실행하고 스케줄이 끝납니다."><input type="datetime-local" aria-label="실행할 때" value={onceAt} onChange={event => event.target.value && pickOnce(event.target.value)} /></Row>}
        <div className="sched-preview" aria-live="polite">
          {blank ? <small>언제 실행할지 위에서 고르세요. 원하는 때가 없으면 고급 옵션에서 Cron 식을 직접 쓸 수 있습니다.</small>
            : !preview ? <small>확인하는 중…</small> : preview.ok
            ? <><b>{preview.text}</b><small className="sched-preview-zone">{preview.zone && preview.zone !== localZone ? `${preview.zone} 시간 기준` : '이 컴퓨터 시간 기준'}</small><ol>{preview.next.slice(0, onceAt !== null ? 1 : preview.next.length).map(at => <li key={at}>{new Date(at).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short', hour12: false, ...(draft.zone && { timeZone: draft.zone }) })}</li>)}</ol></>
            : <p className="setting-note orch-set-error">{preview.error}</p>}
        </div>
      </Group>
      <Advanced>
        <Group title="시각 지정">
          <Row title="Cron 식" hint="분 시 일 월 요일"><input type="text" className="sched-cron" aria-label="Cron 식" spellCheck={false} maxLength={200} value={draft.cron} onChange={event => { setOnceAt(null); set({ cron: event.target.value }); }} /></Row>
          <Row title="시간대" hint={`비우면 이 컴퓨터의 시간대(${localZone})`}><input type="text" aria-label="시간대" list="sched-zones" spellCheck={false} value={draft.zone} placeholder={localZone} onChange={event => set({ zone: event.target.value })} /></Row>
          <datalist id="sched-zones">{ZONES.map(zone => <option key={zone} value={zone} />)}</datalist>
          <Row title="시작 일시" hint="비우면 바로"><input type="datetime-local" aria-label="시작 일시" value={local(draft.start)} onChange={event => set({ start: fromLocal(event.target.value) })} /></Row>
          <Row title="종료 일시" hint="비우면 끝없이"><input type="datetime-local" aria-label="종료 일시" value={local(draft.end)} onChange={event => set({ end: fromLocal(event.target.value) })} /></Row>
          <Row title="놓친 실행" hint="앱이 꺼져 있었거나 잠자기 중일 때"><Dropdown label="놓친 실행" value={draft.missed} options={[{ value: 'skip', label: '건너뛰기' }, { value: 'once', label: '한 번만 실행' }, { value: 'all', label: '놓친 만큼 실행', hint: '최대 100회, 하나씩 차례로' }]} onChange={missed => set({ missed: missed as Schedule['missed'] })} /></Row>
        </Group>
      <Group title="횟수 제한">
        <p className="setting-note">이 스케줄이 실행한 것만 셉니다. 제한에 닿으면 다음 구간까지 건너뛰고, 총 횟수에 닿으면 스케줄이 끝납니다.</p>
        <Row title="총 횟수" hint="0이면 제한하지 않습니다"><input type="number" aria-label="총 횟수" min={0} max={1_000_000} value={limits.total} onChange={event => setLimits({ total: Math.max(0, Math.round(Number(event.target.value) || 0)) })} /></Row>
        {limits.windows.map((item, index) => <div key={index} className="sched-window">
          <Dropdown label={`${index + 1}번 제한 구간 방식`} value={item.mode} options={[{ value: 'calendar', label: '달력 기준' }, { value: 'sliding', label: '최근' }]} onChange={mode => putWindow(index, { mode: mode as LimitWindow['mode'], ...(mode === 'sliding' && { size: item.size ?? 1 }) })} />
          {item.mode === 'sliding' && <input type="number" aria-label={`${index + 1}번 제한 기간 길이`} min={1} max={1000} value={item.size ?? 1} onChange={event => putWindow(index, { size: Math.max(1, Math.round(Number(event.target.value) || 1)) })} />}
          {item.mode === 'calendar'
            ? <Dropdown label={`${index + 1}번 제한 단위`} value={item.unit} options={UNITS.map(unit => ({ value: unit.value, label: CALENDAR[unit.value as LimitWindow['unit']] }))} onChange={unit => putWindow(index, { unit: unit as LimitWindow['unit'] })} />
            : <Dropdown label={`${index + 1}번 제한 단위`} value={item.unit} options={UNITS} onChange={unit => putWindow(index, { unit: unit as LimitWindow['unit'] })} />}
          <span>에</span>
          <input type="number" aria-label={`${index + 1}번 제한 횟수`} min={1} max={1_000_000} value={item.count} onChange={event => putWindow(index, { count: Math.max(1, Math.round(Number(event.target.value) || 1)) })} />
          <span>회까지</span>
          <IconButton icon="trash" label="제한 지우기" onClick={() => setLimits({ windows: limits.windows.filter((_, at) => at !== index) })} />
        </div>)}
        <button type="button" className="set-btn" disabled={limits.windows.length >= 10} onClick={() => setLimits({ windows: [...limits.windows, { count: 1, unit: 'day', mode: 'calendar' }] })}><Icon name="plus" size={14} />기간 제한 더하기</button>
        <Row title="차감할 결과" hint="이 결과로 끝난 실행만 횟수에 셉니다.">
          <span className="sched-checks sched-presets">{COUNTED.map(status => { const on = limits.count.includes(status); return <button key={status} type="button" aria-pressed={on} onClick={() => setLimits({ count: on ? limits.count.filter(item => item !== status) : [...limits.count, status] })}>{on && <Icon name="check" size={12} />}{STATUS_LABEL[status]}</button>; })}</span>
        </Row>
        {schedule && <Row title="횟수 다시 세기" hint="지금까지 실행한 횟수를 지웁니다."><input type="checkbox" role="switch" aria-label="횟수 다시 세기" checked={reset} onChange={event => setReset(event.target.checked)} /></Row>}
      </Group>
      </Advanced>
    </div>
    <footer className="sched-editor-foot">
      {error && <p className="setting-note orch-set-error" role="alert">{error}</p>}
      <span className="spacer" />
      <button type="button" onClick={onClose}>취소</button>
      <button type="button" className="primary" disabled={saving || blank || preview?.ok === false} onClick={() => void save()}>저장</button>
    </footer>
  </Modal>;
}

