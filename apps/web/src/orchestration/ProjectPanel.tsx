// The projects an orchestrator works in (docs/ORCHESTRATOR.md, "프로젝트 접근", "프로젝트 메모", "선점표"): a list under the tasks, and for the one
// that is selected what ADE keeps about it: whether runners there get their own git worktree (the user's rule, which wins over the
// orchestrator's choice), the notes runners wrote for the next one (read as Markdown, edited as text), and who holds which files right now.
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { api, basename } from '../api';
import { can } from '../transport';
import { Icon, IconButton } from '../Icon';
import { Markdown } from '../Markdown';
import { ChatSurface, type ChatSource } from '../ChatSurface';
import type { Settings } from '../Editor';
import { chipPaths } from './chip-paths';
import type { Board, BoardClaim, BoardProject } from './store';
import type { ContextMode } from './settings';

type Rule = BoardProject['worktree'];
const RULES: { id: Rule; label: string; tip: string }[] = [{ id: 'auto', label: '자동', tip: '오케스트레이터가 일마다 정합니다' }, { id: 'always', label: '항상 분리', tip: '러너마다 자기 worktree(별도 작업 폴더와 브랜치)에서 일합니다' }, { id: 'never', label: '분리 안 함', tip: '모든 러너가 프로젝트 폴더에서 그대로 일합니다' }];
const NOTES_MAX = 24_000;
const inFolder = (claim: BoardClaim, root: string) => { const folder = claim.folder.replace(/\\/g, '/'), base = root.replace(/\\/g, '/'); return folder === base || folder.startsWith(`${base}/`); };

export const ProjectList = memo(function ProjectList({ board, selected, onSelect }: { board: Board; selected: string; onSelect(root: string): void }) {
  if (!board.projects.length) return null;
  return <section className="orch-projects" aria-label="프로젝트"><h3 title="이 오케스트레이터가 일하는 프로젝트예요. 누르면 메모와 설정을 봅니다">프로젝트</h3>
    <ul>{board.projects.map(project => {
      const held = board.claims.filter(claim => claim.folder === project.root).length;
      return <li key={project.root}><button type="button" className="orch-project" aria-current={project.root === selected || undefined} title={project.root} onClick={() => onSelect(project.root)}>
        <Icon name="folder" size={13} /><span>{basename(project.root)}</span>
        {project.worktree !== 'auto' && <em>{project.worktree === 'always' ? '분리' : '분리 안 함'}</em>}
        {held > 0 && <small aria-label={`고치는 중인 파일 ${held}`} title="러너가 고치는 중이라고 알린 파일과 폴더 수">{held}</small>}
      </button></li>;
    })}</ul>
  </section>;
});

// The project's own say on the context rules, or none: the app-wide setting (설정 > 오케스트레이션) decides then.
type ProjectMode = ContextMode | 'inherit';
const MODES: { id: ProjectMode; label: string; tip: string }[] = [{ id: 'inherit', label: '전체 설정', tip: '설정 > 오케스트레이션의 맥락 묶음을 따릅니다' }, { id: 'off', label: '끔', tip: '예전 방식 그대로: 작업의 맥락 없이 시작하고, 일하는 러너에게 보낸 말은 바로 끼어듭니다' }, { id: 'auto', label: '자동', tip: '우편함, 작업의 맥락, 이어 쓸지 새로 띄울지 조언' }, { id: 'pack', label: '묶음', tip: '자동에 더해 새로 띄울 러너를 이유 없이 이어 보내지 못하게 하고 같은 폴더는 차례로 돌립니다' }];
type Saved = { root: string; notes: string; worktree: Rule; contextMode?: ProjectMode };
// The notes are the runners' words about this project: read in the chat of its latest runner, so a relative path opens and a picture shows (ChatSurface).
const notesSource = (board: Board, root: string): ChatSource | null => {
  const key = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, ''), here = key(root);
  const runner = board.runners.filter(item => key(item.root) === here).sort((a, b) => (b.lastTurnAt ?? b.startedAt) - (a.lastTurnAt ?? a.startedAt))[0];
  return runner ? { projectId: runner.projectId, chatId: runner.chatId } : null;
};

export const ProjectDetail = memo(function ProjectDetail({ board, project, settings, onClose, report }: { board: Board; project: BoardProject; settings: Settings; onClose(): void; report(cause: unknown): void }) {
  const [saved, setSaved] = useState<Saved | null>(null), [draft, setDraft] = useState<string | null>(null), [busy, setBusy] = useState(false), turn = useRef(0);
  // Read again when a runner or the orchestrator changed the notes (their length is on the board), unless the user is editing them.
  useEffect(() => {
    const mine = ++turn.current;
    void api<Saved>('orch/project', { id: board.id, project: project.root }).then(next => { if (turn.current === mine) setSaved(next); }, cause => { if (turn.current === mine) report(cause); });
  }, [board.id, project.root, project.notes, project.worktree, report]);
  useEffect(() => { setDraft(null); }, [project.root]);
  const setRule = useCallback((worktree: Rule) => {
    setSaved(previous => previous && { ...previous, worktree });
    void api('orch/project/prefs', { id: board.id, project: project.root, worktree }).catch(report);
  }, [board.id, project.root, report]);
  const setMode = useCallback((contextMode: ProjectMode) => {
    setSaved(previous => previous && { ...previous, contextMode });
    void api('orch/project/prefs', { id: board.id, project: project.root, contextMode }).catch(report);
  }, [board.id, project.root, report]);
  const save = () => {
    if (draft === null) return;
    setBusy(true);
    void api<{ notes: string }>('orch/project/notes', { id: board.id, project: project.root, notes: draft }).then(next => { setSaved(previous => previous && { ...previous, notes: next.notes }); setDraft(null); }, report).finally(() => setBusy(false));
  };
  const claims = board.claims.filter(claim => inFolder(claim, project.root) || claim.folder === project.root), rule = saved?.worktree ?? project.worktree;
  const where = (claim: BoardClaim) => `${claim.path || '.'}${claim.kind === 'dir' && claim.path ? '/' : ''}`;

  return <section className="orch-detail" aria-label="프로젝트 상세">
    <header className="orch-pane-head"><Icon name="folder" size={14} /><strong>{basename(project.root)}</strong><small className="orch-path" title={project.root}>{project.root}</small><IconButton icon="x" label="닫기" onClick={onClose} /></header>
    <div className="orch-detail-scroll">
      <div className="orch-field"><span><b id="orch-worktree-label">러너 작업 공간</b><small>{RULES.find(item => item.id === rule)?.tip}</small></span>
        <span className="orch-seg" role="radiogroup" aria-labelledby="orch-worktree-label">{RULES.map(item => <button key={item.id} type="button" role="radio" aria-checked={rule === item.id} title={item.tip} disabled={!can('orch/project/prefs')} onClick={() => { if (rule !== item.id) setRule(item.id); }}>{item.label}</button>)}</span>
      </div>
      <div className="orch-field"><span><b id="orch-context-label">맥락 묶음</b><small>{MODES.find(item => item.id === (saved?.contextMode ?? 'inherit'))?.tip}</small></span>
        <span className="orch-seg" role="radiogroup" aria-labelledby="orch-context-label">{MODES.map(item => <button key={item.id} type="button" role="radio" aria-checked={(saved?.contextMode ?? 'inherit') === item.id} title={item.tip} disabled={!saved || !can('orch/project/prefs')} onClick={() => { if ((saved?.contextMode ?? 'inherit') !== item.id) setMode(item.id); }}>{item.label}</button>)}</span>
      </div>
      <section className="orch-notes" aria-label="프로젝트 메모">
        <header><h3 title="러너가 알아낸 실행법과 구조예요. 다음 러너에게 힌트로 전해집니다">프로젝트 메모</h3>
          {draft === null ? can('orch/project/notes') && <IconButton icon="edit" label="편집" disabled={!saved} onClick={() => setDraft(saved?.notes ?? '')} />
            : <span className="orch-actions"><button type="button" className="secondary" disabled={busy} onClick={() => setDraft(null)}>취소</button><button type="button" className="primary" disabled={busy || draft.length > NOTES_MAX} onClick={save}>저장</button></span>}
        </header>
        {draft !== null ? <textarea className="orch-notes-edit" aria-label="프로젝트 메모" value={draft} maxLength={NOTES_MAX} autoFocus spellCheck={false} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if ((event.metaKey || event.ctrlKey) && event.key === 's') { event.preventDefault(); save(); } }} />
          : saved?.notes.trim() ? <div className="orch-notes-text"><ChatSurface source={notesSource(board, project.root)} settings={settings}><Markdown text={chipPaths(saved.notes)} assistantReply /></ChatSurface></div> : <p className="orch-muted">{saved ? '아직 메모가 없어요. 러너가 일하며 알아낸 것을 여기에 남깁니다.' : ''}</p>}
      </section>
      {claims.length > 0 && <section className="orch-claims" aria-label="선점"><header><h3 title="러너가 고치기 전에 알린 파일과 폴더예요. 다른 러너는 이곳을 피합니다. 일이 멈췄는데 남아 있으면 풀어 주세요">고치는 중인 파일</h3><small>{claims.length}</small></header>
        <ul>{claims.map(claim => <li key={claim.id} data-mine={claim.mine || undefined}>
          <Icon name={claim.kind === 'dir' ? 'folder' : 'file'} size={13} /><code title={`${claim.folder}/${claim.path}`}>{where(claim)}</code>
          <span>{claim.runner || '러너'}{claim.orchestrator ? ` (${claim.orchestrator})` : ''}</span>
          {claim.note && <small>{claim.note}</small>}
          {can('orch/claim/release') && <IconButton icon="x" label="풀기" onClick={() => void api('orch/claim/release', { id: board.id, claim: claim.id }).catch(report)} />}
        </li>)}</ul>
      </section>}
    </div>
  </section>;
});
