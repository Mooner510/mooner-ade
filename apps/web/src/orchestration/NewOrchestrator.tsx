// Making an orchestrator (docs/ORCHESTRATOR.md): how it reaches projects. 'auto' (the default) finds and registers projects of its own inside the
// dev folders confirmed here; 'manual' works only in the projects ticked here (none ticked at the start) and asks for more. `first`: the screen shown when there is none yet,
// one page that says in three lines what the mode does, then the same choice; it also confirms the dev folders (settings.orchestration.devFolders),
// which used to be a page of its own that moved on by itself after a countdown. Otherwise a dialog, which says one orchestrator is usually enough.
import { useEffect, useState } from 'react';
import { api, basename, chooseFolder } from '../api';
import { Icon, IconButton, type IconName } from '../Icon';
import { Modal } from '../views';
import { LTR } from './digest';
import { orchCall, type Orchestrator } from './store';

type Props = {
  first?: boolean; projects: { root: string; name: string }[]; onDone(id: string): void; onCancel?(): void; report(cause: unknown): void;
  // The dev folders as saved (null: never confirmed, so ADE proposes the ones it finds), and where a confirmed list goes.
  devFolders?: string[] | null; onDevFolders?(folders: string[]): void;
};
type Folder = { path: string; on: boolean; projects?: number };
const nameOf = (root: string) => root.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || root;
const HOW: { icon: IconName; title: string; text: string }[] = [
  { icon: 'chat', title: '할 일을 말하면', text: '오케스트레이터가 일을 작업으로 나눕니다' },
  { icon: 'hub', title: '러너가 일하고', text: '러너는 프로젝트 폴더에서 작업을 맡는 AI 채팅입니다' },
  { icon: 'plan', title: '보드에서 확인합니다', text: '진행 단계, 질문과 승인, 결과가 한 화면에 모입니다' }
];

const MODES: { id: 'auto' | 'manual'; label: string; detail: string }[] = [
  { id: 'auto', label: '자동', detail: '아래 개발 폴더 안에서 필요한 프로젝트를 스스로 찾아 등록하고 묻지 않고 씁니다' },
  { id: 'manual', label: '수동', detail: '직접 고른 프로젝트에서만 일하고, 더 필요하면 먼저 묻습니다' }
];

function FolderChecks({ rows, onToggle, onRemove, addLabel, onAdd, empty }: { rows: Folder[]; onToggle(path: string, on: boolean): void; onRemove?(path: string): void; addLabel: string; onAdd(): void; empty?: string }) {
  return <ul className="orch-folder-list">
    {rows.map(row => <li key={row.path}>
      <label className="check"><input type="checkbox" checked={row.on} onChange={event => onToggle(row.path, event.target.checked)} />
        <Icon name="folder" size={15} /><b>{nameOf(row.path)}</b><small data-tip-overflow="">{LTR + row.path}</small></label>
      {row.projects !== undefined && row.projects > 0 && <small className="orch-count" title="이 폴더에서 찾은 프로젝트 수">프로젝트 {row.projects}개</small>}
      {onRemove && <IconButton icon="x" label="목록에서 빼기" size={12} onClick={() => onRemove(row.path)} />}
    </li>)}
    {!rows.length && empty && <li className="orch-muted">{empty}</li>}
    <li><button type="button" className="orch-add" onClick={onAdd}><Icon name="folderPlus" size={14} />{addLabel}</button></li>
  </ul>;
}

export function NewOrchestrator({ first, projects, onDone, onCancel, report, devFolders = null, onDevFolders }: Props) {
  const [title, setTitle] = useState(''), [auto, setAuto] = useState(true), [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Folder[]>(() => projects.map(project => ({ path: project.root, on: false })));
  // The dev folders: the saved ones, or (never confirmed) what ADE finds without asking a model.
  const [dev, setDev] = useState<Folder[] | null>(() => devFolders ? devFolders.map(path => ({ path, on: true })) : null);
  // Read once it is needed: in the automatic mode (the default), which is the one that uses the dev folders.
  const wanted = dev === null && auto;
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    api<{ candidates: { path: string; projects: number }[] }>('orch/dev-folders').then(found => { if (live) setDev(previous => previous ?? found.candidates.map(item => ({ ...item, on: true }))); }, cause => { if (live) { setDev([]); report(cause); } });
    return () => { live = false; };
  }, [wanted]);
  const picked = rows.filter(row => row.on).map(row => row.path), devPicked = (dev ?? []).filter(row => row.on).map(row => row.path);
  // Nothing to work in: a manual orchestrator with no project could only ask for one, so it is not made that way.
  const nothing = auto ? !devPicked.length : !picked.length;
  const create = async () => {
    setBusy(true);
    try {
      // The automatic mode saves the dev folders as they stand (the proposal, if left alone); the manual one does not use them.
      if (onDevFolders && dev && auto) onDevFolders(devPicked);
      // An orchestrator starts in the automatic mode (it may only use that or Bypass), whatever Settings name for new chats.
      const made = await orchCall<Orchestrator>('orch/create', { title: title.trim() || undefined, access: auto ? 'auto' : 'manual', projects: auto ? [] : picked, defaults: { permissionMode: 'auto' } });
      onDone(made.id);
    } catch (cause) { report(cause); setBusy(false); }
  };
  const addProject = async () => {
    try { const folder = await chooseFolder('프로젝트 폴더 선택', ''); if (folder) setRows(previous => previous.some(row => row.path === folder) ? previous.map(row => row.path === folder ? { ...row, on: true } : row) : [...previous, { path: folder, on: true }]); }
    catch (cause) { report(cause); }
  };
  const addDev = async () => {
    try { const folder = await chooseFolder('개발 폴더 선택', ''); if (folder) setDev(previous => (previous ?? []).some(row => row.path === folder) ? previous : [...(previous ?? []), { path: folder, on: true }]); }
    catch (cause) { report(cause); }
  };
  const toggle = (set: typeof setRows) => (path: string, on: boolean) => set(previous => previous && previous.map(row => row.path === path ? { ...row, on } : row));
  const body = <form className="orch-new" onSubmit={event => { event.preventDefault(); if (!busy && !nothing) void create(); }}>
    <h2 id="orch-new-title">{first ? '오케스트레이션 시작하기' : '새 오케스트레이터'}</h2>
    {first && <ol className="orch-how">{HOW.map(item => <li key={item.title}><Icon name={item.icon} size={18} /><b>{item.title}</b><small>{item.text}</small></li>)}</ol>}
    {!first && <p className="orch-note"><Icon name="info" size={14} />오케스트레이터는 하나로 충분합니다. 완전히 분리된 일일 때만 더 만드세요.</p>}
    {!first && <input aria-label="이름" placeholder="이름 (선택)" maxLength={80} value={title} onChange={event => setTitle(event.target.value)} autoFocus />}
    <div className="orch-mode" role="radiogroup" aria-label="프로젝트 접근">
      {MODES.map(item => <label key={item.id} className="orch-switch-row"><input type="radio" name="orch-access" checked={auto === (item.id === 'auto')} onChange={() => setAuto(item.id === 'auto')} />
        <span><b>{item.label}</b><small>{item.detail}</small></span></label>)}
    </div>
    {auto ? <>
      <h3 className="orch-new-label">개발 폴더</h3>
      {dev === null ? <p className="orch-muted">찾는 중…</p>
        : <FolderChecks rows={dev} onToggle={toggle(setDev as typeof setRows)} onRemove={path => setDev(previous => previous && previous.filter(row => row.path !== path))} addLabel="폴더 추가" onAdd={() => void addDev()} empty="프로젝트가 모여 있는 폴더를 추가하세요." />}
    </> : <>
      <h3 className="orch-new-label">일할 프로젝트</h3>
      <FolderChecks rows={rows} onToggle={toggle(setRows)} addLabel="프로젝트 추가" onAdd={() => void addProject()} empty="고른 프로젝트가 없어요. 프로젝트 폴더를 추가하세요." />
    </>}
    <div className="orch-actions"><span className="spacer" />
      {onCancel && <button type="button" className="secondary" onClick={onCancel}>취소</button>}
      <button type="submit" className="primary" disabled={busy || nothing} title={nothing ? (auto ? '프로젝트를 찾을 개발 폴더를 하나 이상 고르세요' : '일할 프로젝트를 하나 이상 고르세요') : undefined}>{first ? '시작하기' : '만들기'}</button></div>
  </form>;
  if (first) return <div className="orch-card orch-start">{body}</div>;
  return <Modal className="orch-modal" labelledBy="orch-new-title" onClose={() => onCancel?.()}><IconButton icon="x" label="닫기" className="orch-modal-close" onClick={() => onCancel?.()} />{body}</Modal>;
}
