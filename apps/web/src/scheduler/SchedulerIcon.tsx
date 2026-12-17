import { Icon, type IconName } from '../Icon';

// DB icon ids share the existing eight-character field. Legacy emoji stay untouched until a new icon is picked.
const dbIcons = [
  { id: 'database', label: '데이터베이스', path: 'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0 M4 6v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0' },
  { id: 'inbox', label: '받은 편지함', path: 'M3 13l3-9h12l3 9v7H3zM3 13h5l2 3h4l2-3h5' },
  { id: 'tasks', label: '할 일', path: 'M3 6l2 2 4-5M12 6h9M3 16l2 2 4-5M12 16h9' },
  { id: 'tag', label: '태그', path: 'M3 3h9l9 9-9 9-9-9zM8 8h.1' },
  { id: 'folder', label: '폴더', path: 'M3 5h7l2 3h9v11H3z' },
  { id: 'box', label: '제품', path: 'M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5' },
  { id: 'flag', label: '목표', path: 'M5 21V4c6-5 8 4 15 0v10c-7 4-9-5-15 0' },
  { id: 'star', label: '별', path: 'M12 2l3 6.5 7 1-5 5 1 7-6-3.5-6 3.5 1-7-5-5 7-1z' }
];
const dbIcon = (value: string) => dbIcons.find(item => item.id === value) ?? dbIcons[0];

export function SchedulerIcon({ kind, value = '', size = 16 }: { kind: 'db' | 'workflow' | 'home'; value?: string; size?: number }) {
  if (kind === 'workflow' && value && value !== 'graph') return <Icon name={value as IconName} size={size} />;
  return <svg className="sched-symbol" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'workflow' ? <path d="M3 3h7v7H3zM14 14h7v7h-7zM6.5 10v5a2.5 2.5 0 0 0 2.5 2.5h5" />
      : kind === 'home' ? <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>
      : <path d={dbIcon(value).path} />}
  </svg>;
}

export function DbIconPicker({ value, onChange }: { value: string; onChange(value: string): void }) {
  const selected = dbIcon(value);
  return <div className="wf-field"><span>아이콘</span>
    <div className="sched-icon-picker" role="group" aria-label="DB 아이콘">
      {dbIcons.map(item => <button key={item.id} type="button" title={item.label} aria-label={item.label} aria-pressed={item === selected} onClick={() => onChange(item.id)}>
        <SchedulerIcon kind="db" value={item.id} />
      </button>)}
    </div>
  </div>;
}
