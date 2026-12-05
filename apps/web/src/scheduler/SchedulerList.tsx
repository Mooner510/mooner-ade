// The sidebar in the scheduler mode: every Command, what runs of it now and how its last run ended. Picking one opens it beside (SchedulerView).
import { Icon, type IconName } from '../Icon';
import { KIND_ICON, KIND_LABEL, STATUS_LABEL, type SchedState } from './store';

const MARK: Record<string, { icon?: IconName; tone: string }> = { failed: { icon: 'error', tone: 'fail' }, timeout: { icon: 'error', tone: 'fail' }, done: { icon: 'check', tone: 'done' } };

export function SchedulerList({ state, selected, compact, onSelect }: { state: SchedState | null; selected: string; compact: boolean; onSelect(id: string): void }) {
  const commands = state?.commands ?? [];
  return <ul className="sched-list" aria-label="Command">
    <li><button type="button" className="sched-list-row sched-list-all" aria-current={!selected || undefined} title="모든 Command" onClick={() => onSelect('')}>
      <Icon name="layers" size={14} />{!compact && <span>모든 Command</span>}{!compact && <small>{commands.length}</small>}
    </button></li>
    {commands.map(command => {
      const summary = state!.summary[command.id], running = summary?.running ?? 0, last = summary?.last?.status, mark = running ? { tone: 'work' } as { icon?: IconName; tone: string } : last ? MARK[last] : undefined;
      return <li key={command.id}><button type="button" className="sched-list-row" aria-current={command.id === selected || undefined} title={`${command.name}\n${KIND_LABEL[command.kind]}${running ? `, 실행 중 ${running}개` : last ? `, 마지막: ${STATUS_LABEL[last]}` : ''}`} onClick={() => onSelect(command.id)}>
        <Icon name={(command.icon || KIND_ICON[command.kind]) as IconName} size={14} />
        {!compact && <span className="sched-list-name">{command.name}</span>}
        {mark && <span className="sched-list-mark" data-tone={mark.tone}>{mark.icon ? <Icon name={mark.icon} size={11} /> : <i className="sched-dot" data-tone="work" />}{running > 1 && !compact && <small>{running}</small>}</span>}
      </button></li>;
    })}
    {(state?.inline ?? []).length > 0 && <li className="sched-list-group">{!compact && <small>인라인 플러그인</small>}</li>}
    {(state?.inline ?? []).map(item => <li key={item.id}><button type="button" className="sched-list-row" aria-current={`inline:${item.id}` === selected || undefined} title={`${item.name}\n인라인 플러그인`} onClick={() => onSelect(`inline:${item.id}`)}>
      <Icon name="code" size={14} />{!compact && <span className="sched-list-name">{item.name}</span>}
    </button></li>)}
  </ul>;
}
