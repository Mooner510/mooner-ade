// Making an orchestrator (docs/ORCHESTRATOR.md): its name and how it reaches projects. 'auto': it finds and registers projects itself inside the
// dev folders; 'manual': it works only in the projects listed here and asks for more. `first`: the screen shown when there is none yet (the
// choice itself is the page); otherwise a dialog, which says that one orchestrator is usually enough.
import { useState } from 'react';
import { chooseFolder } from '../api';
import { Icon, IconButton, type IconName } from '../Icon';
import { Modal } from '../views';
import { LTR } from './digest';
import { orchCall, type Orchestrator } from './store';

type Props = { first?: boolean; projects: { root: string; name: string }[]; onDone(id: string): void; onCancel?(): void; report(cause: unknown): void };
const ACCESS: { id: 'auto' | 'manual'; icon: IconName; label: string; detail: string }[] = [
  { id: 'auto', icon: 'search', label: '자동', detail: '개발 폴더 안에서 프로젝트를 직접 찾아 씁니다' },
  { id: 'manual', icon: 'shield', label: '수동', detail: '고른 프로젝트 안에서만 일하고, 더 필요하면 요청합니다' }
];

export function NewOrchestrator({ first, projects, onDone, onCancel, report }: Props) {
  const [title, setTitle] = useState(''), [access, setAccess] = useState<'auto' | 'manual'>('manual'), [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string[]>(() => projects.map(project => project.root)), [extra, setExtra] = useState<string[]>([]);
  const all = [...projects, ...extra.filter(root => !projects.some(project => project.root === root)).map(root => ({ root, name: root.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || root }))];
  const create = async () => {
    setBusy(true);
    try {
      // An orchestrator starts in the automatic mode (it may only use that or Bypass), whatever Settings name for new chats.
      const made = await orchCall<Orchestrator>('orch/create', { title: title.trim() || undefined, access, projects: access === 'manual' ? picked : [], defaults: { permissionMode: 'auto' } });
      onDone(made.id);
    } catch (cause) { report(cause); setBusy(false); }
  };
  const add = async () => {
    try { const folder = await chooseFolder('프로젝트 폴더 선택', ''); if (folder) { setExtra(previous => previous.includes(folder) ? previous : [...previous, folder]); setPicked(previous => previous.includes(folder) ? previous : [...previous, folder]); } }
    catch (cause) { report(cause); }
  };
  const body = <form className="orch-new" onSubmit={event => { event.preventDefault(); if (!busy) void create(); }}>
    <h2 id="orch-new-title">{first ? '오케스트레이터 만들기' : '새 오케스트레이터'}</h2>
    {first && <p className="orch-muted">오케스트레이터와 대화하면 일을 작업으로 나눠 러너에게 맡깁니다. 러너가 어느 프로젝트까지 쓸 수 있는지 고르세요.</p>}
    {!first && <p className="orch-note"><Icon name="info" size={14} />오케스트레이터는 하나로 충분합니다. 완전히 분리된 일일 때만 더 만드세요.</p>}
    <input aria-label="이름" placeholder="이름" maxLength={80} value={title} onChange={event => setTitle(event.target.value)} autoFocus={!first} />
    <div className="orch-choice" role="radiogroup" aria-label="프로젝트 접근">
      {ACCESS.map(item => <button key={item.id} type="button" role="radio" aria-checked={access === item.id} onClick={() => setAccess(item.id)}>
        <Icon name={item.icon} size={18} /><b>{item.label}</b><small>{item.detail}</small></button>)}
    </div>
    {access === 'manual' && <ul className="orch-folder-list">
      {all.map(project => <li key={project.root}><label className="check"><input type="checkbox" checked={picked.includes(project.root)} onChange={event => setPicked(previous => event.target.checked ? [...previous, project.root] : previous.filter(root => root !== project.root))} />
        <Icon name="folder" size={15} /><b>{project.name}</b><small data-tip-overflow="">{LTR + project.root}</small></label></li>)}
      <li><button type="button" className="orch-add" onClick={() => void add()}><Icon name="folderPlus" size={14} />프로젝트 추가</button></li>
    </ul>}
    <div className="orch-actions"><span className="spacer" />
      {onCancel && <button type="button" className="secondary" onClick={onCancel}>취소</button>}
      <button type="submit" className="primary" disabled={busy}>만들기</button></div>
  </form>;
  if (first) return <div className="orch-card">{body}</div>;
  return <Modal className="orch-modal" labelledBy="orch-new-title" onClose={() => onCancel?.()}><IconButton icon="x" label="닫기" className="orch-modal-close" onClick={() => onCancel?.()} />{body}</Modal>;
}
