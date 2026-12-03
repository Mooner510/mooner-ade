// The first time the orchestration mode is used: where the user keeps projects. ADE proposes the folders it found (no model is asked), the user
// keeps, drops or adds some, and an orchestrator that finds projects on its own looks only inside what is confirmed here (docs/ORCHESTRATOR.md).
// Left alone for 15 seconds, the proposal is taken as it is; touching anything stops the countdown.
import { useEffect, useRef, useState } from 'react';
import { api, basename, chooseFolder } from '../api';
import { Icon, IconButton } from '../Icon';
import { LTR } from './digest';

type Candidate = { path: string; projects: number };
const WAIT_SECONDS = 15;

export function DevFolders({ active, onConfirm, report }: { active: boolean; onConfirm(folders: string[]): void; report(cause: unknown): void }) {
  const [rows, setRows] = useState<(Candidate & { on: boolean })[] | null>(null), [left, setLeft] = useState(WAIT_SECONDS), [touched, setTouched] = useState(false);
  const confirm = useRef(onConfirm); confirm.current = onConfirm;
  const rowsRef = useRef(rows); rowsRef.current = rows;
  useEffect(() => {
    let live = true;
    api<{ candidates: Candidate[] }>('orch/dev-folders').then(found => { if (live) setRows(found.candidates.map(item => ({ ...item, on: true }))); }, cause => { if (live) { setRows([]); report(cause); } });
    return () => { live = false; };
  }, [report]);
  const done = () => confirm.current((rowsRef.current ?? []).filter(row => row.on).map(row => row.path));
  // The countdown runs only while this screen is in front, has something to propose and nobody touched it.
  const counting = active && !touched && Boolean(rows?.length);
  useEffect(() => {
    if (!counting) return;
    if (left <= 0) { done(); return; }
    const timer = setTimeout(() => setLeft(value => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [counting, left]);
  const touch = () => setTouched(true);
  const add = async () => {
    touch();
    try {
      const picked = await chooseFolder('개발 폴더 선택', '');
      if (picked) setRows(previous => (previous ?? []).some(row => row.path === picked) ? previous : [...(previous ?? []), { path: picked, projects: 0, on: true }]);
    } catch (cause) { report(cause); }
  };
  return <div className="orch-card orch-folders" onPointerDown={touch} onKeyDown={touch}>
    <h2>개발 폴더</h2>
    <p className="orch-muted">오케스트레이터는 요청을 작업으로 나눠 다른 AI 채팅(러너)에게 맡기고, 진행을 보드로 보여 줍니다.</p>
    <p className="orch-muted">프로젝트가 모여 있는 폴더를 고르세요. 프로젝트 접근이 '자동'인 오케스트레이터는 체크한 폴더 안의 프로젝트에서만 러너를 시작합니다. 설정의 오케스트레이션에서 나중에 바꿀 수 있습니다.</p>
    {rows === null ? <p className="orch-muted">찾는 중…</p> : <ul className="orch-folder-list">
      {rows.map(row => <li key={row.path}>
        <label className="check"><input type="checkbox" checked={row.on} onChange={event => setRows(previous => previous!.map(item => item.path === row.path ? { ...item, on: event.target.checked } : item))} />
          <Icon name="folder" size={15} /><b>{basename(row.path.replace(/\\/g, '/'))}</b><small data-tip-overflow="">{LTR + row.path}</small></label>
        {row.projects > 0 && <small className="orch-count" data-tip="이 폴더에서 찾은 프로젝트 수">프로젝트 {row.projects}개</small>}
        <IconButton icon="x" label="목록에서 빼기" size={12} onClick={() => setRows(previous => previous!.filter(item => item.path !== row.path))} />
      </li>)}
      {!rows.length && <li className="orch-muted">찾은 폴더가 없습니다. '폴더 추가'로 프로젝트가 있는 폴더를 고르세요. 비워 두면 자동 접근은 쓸 수 없습니다.</li>}
    </ul>}
    <div className="orch-actions">
      <button type="button" className="secondary" onClick={() => void add()}><Icon name="folderPlus" size={14} />폴더 추가</button>
      <span className="spacer" />
      <button type="button" className="primary" disabled={rows === null} data-tip={counting ? `가만히 두면 ${left}초 뒤 이대로 확인됩니다` : undefined} onClick={done}>{counting ? `확인 (${left})` : '확인'}</button>
    </div>
  </div>;
}
