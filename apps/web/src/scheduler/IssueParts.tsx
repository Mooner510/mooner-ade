// The parts of an issue's detail (IssueDb.tsx, docs/SCHEDULER.md "이슈 상세"), in the order a person reads them: what to do now (the AI's result and its
// buttons), the decisions only they can make (blanks, one answer fills every draft), the files of the issue, and the conversation with the AI that
// worked on it, which they can go on talking to.
import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { ExternalLink } from '../ExternalLink';
import { Icon, IconButton, type IconName } from '../Icon';
import { Markdown } from '../Markdown';
import { isRemote } from '../transport';
import { toast } from '../toast';
import type { ChatAgent } from '../api';
import { ChatReader } from './ChatReader';
import { FileList } from './Artifacts';
import { askConfirm, schedReport } from './RunControl';
import { schedCall, schedEditable, schedRunnable, SOURCE_ICON, STATUS_LABEL, when, type Blank, type HistoryItem, type Issue, type IssueChat, type IssueDb, type ResultAction, type RunStatus, type Source } from './store';

const statusName = (db: IssueDb, id?: string) => db.statuses.find(item => item.id === id)?.name ?? id ?? '';

// ---- what to do now ----
// What the person adds to a button that goes to the AI (an ask, a workflow run): written once here, sent along with the press, then cleared.
export const withExtra = (text: string, extra: string) => extra.trim() ? `${text}\n\n추가 지시: ${extra.trim()}` : text;
export function ExtraBox({ value, onChange, label = '추가 지시' }: { value: string; onChange(value: string): void; label?: string }) {
  if (!schedEditable && !schedRunnable) return null;
  return <label className="issue-extra"><Icon name="edit" size={12} />
    <textarea aria-label={label} rows={Math.min(5, Math.max(1, value.split('\n').length))} placeholder={`${label} (선택)`} title="버튼을 누르면 AI에게 함께 전합니다" value={value} onChange={event => onChange(event.target.value)} />
    {value && <IconButton icon="x" label="지우기" onClick={() => onChange('')} />}
  </label>;
}
export type IssueWorkflow = { id: string; name: string; label?: string };
// The AI's result: its conclusion, what is left for the person, the buttons of the moment (with the issue's own workflows after them) and what it did.
// Without one, the newest AI note stands in. Every button that goes to the AI takes the 추가 지시 written under the buttons.
export function NowCard({ db, issue, chat, workflows, busyWorkflows, onAsk, onDraft, onRun, onChanged }: { db: IssueDb; issue: Issue; chat: IssueChat | null; workflows: IssueWorkflow[]; busyWorkflows: string[]; onAsk(text: string, send: boolean): void; onDraft(id: string): void; onRun(workflowId: string, label: string, note: string): void; onChanged(): void }) {
  const result = issue.result;
  const note = useMemo(() => [...issue.history].reverse().find(item => item.kind === 'note' && item.by !== 'user'), [issue.history]);
  const [more, setMore] = useState(false), [extra, setExtra] = useState(''), [moving, setMoving] = useState(false);
  const act = (action: ResultAction) => {
    if (action.kind === 'open') { window.open(action.url, '_blank', 'noopener'); return; }
    if (action.kind === 'draft') { onDraft(action.draft); return; }
    if (action.kind === 'status') {
      if (moving) return;
      setMoving(true);
      void schedCall('sched/issue/move', { db: db.id, id: issue.id, status: action.to }).then(() => { toast('check', `${statusName(db, action.to)}(으)로 옮겼습니다`); onChanged(); }, schedReport).finally(() => setMoving(false));
      return;
    }
    if (action.kind === 'ask') onAsk(withExtra(action.text, extra), true);
    else onRun(action.workflow, action.label, [action.note ?? '', extra.trim()].filter(Boolean).join('\n\n'));
    setExtra('');
  };
  const actions = result?.actions ?? [];
  const toAi = actions.some(action => action.kind === 'ask' || action.kind === 'run') || (workflows.length > 0 && schedRunnable);
  const buttons = (actions.length > 0 || (workflows.length > 0 && schedRunnable)) && <div className="issue-now-act">
    <div className="issue-now-actions">
      {actions.map((action, index) => {
        const disabled = action.kind === 'status' ? !schedRunnable || moving : action.kind === 'run' ? !schedRunnable || busyWorkflows.includes(action.workflow) : action.kind === 'ask' ? !chat && !schedEditable : false;
        const icon: IconName = action.kind === 'open' ? 'externalLink' : action.kind === 'draft' ? 'send' : action.kind === 'ask' ? 'chat' : action.kind === 'status' ? 'arrowRight' : 'play';
        return <button key={index} type="button" className={`set-btn${index === 0 ? ' primary' : ''}`} disabled={disabled} title={action.label.length > 18 ? action.label : undefined} onClick={() => act(action)}><Icon name={icon} size={12} /><span>{action.label}</span></button>;
      })}
      {schedRunnable && workflows.map(item => <button key={item.id} type="button" className={`set-btn${!actions.length && item === workflows[0] ? ' primary' : ''}`} disabled={busyWorkflows.includes(item.id)} title={(item.label || item.name).length > 18 ? item.label || item.name : undefined} onClick={() => { onRun(item.id, item.label || item.name, extra.trim()); setExtra(''); }}><Icon name="play" size={12} /><span>{item.label || item.name}</span></button>)}
    </div>
    {toAi && <ExtraBox value={extra} onChange={setExtra} />}
  </div>;
  if (!result) {
    if (!note?.text) return issue.next || buttons ? <section className="issue-now" data-empty="true">{issue.next && <p className="issue-now-summary"><Icon name="arrowRight" size={14} />{issue.next}</p>}{buttons}</section> : null;
    const long = note.text.split('\n').length > 6 || note.text.length > 500;
    return <section className="issue-now" aria-label="AI가 남긴 기록">
      {issue.next && <p className="issue-now-summary"><Icon name="arrowRight" size={14} />{issue.next}</p>}
      <div className="issue-now-note" data-clamp={long && !more ? 'true' : undefined}><Markdown text={note.text} assistantReply /></div>
      <div className="issue-now-foot">
        {long && <button type="button" className="sched-link" onClick={() => setMore(now => !now)}>{more ? '접기' : '전부 보기'}</button>}
        <span className="spacer" /><small>{note.who ?? 'AI'} {when(note.at)}</small>
      </div>
      {buttons}
    </section>;
  }
  return <section className="issue-now" aria-label="지금 할 일">
    <p className="issue-now-summary"><Icon name="sparkles" size={14} /><span>{result.summary}</span></p>
    {result.todo.length > 0 && <ol className="issue-now-todo">{result.todo.map((item, index) => <li key={index}>{item}</li>)}</ol>}
    {buttons}
    <div className="issue-now-foot">
      {result.done.length > 0 ? <details className="issue-now-done"><summary><Icon name="chevronRight" size={12} />AI가 한 일 {result.done.length}개</summary><ul>{result.done.map((item, index) => <li key={index}>{item}</li>)}</ul></details> : <span />}
      <span className="spacer" /><small>AI 결과 {when(result.at)}</small>
    </div>
  </section>;
}

// ---- the blanks: decisions only the person can make ----
// One answer fills every draft that waits on it (server sched/draft/fill, no AI needed). An answer that needs the drafts rewritten goes to the AI,
// with the 추가 지시 written under the blanks.
export function BlankCard({ db, issue, onAsk, onChanged }: { db: IssueDb; issue: Issue; onAsk(text: string, send: boolean): void; onChanged(): void }) {
  const open = (issue.result?.blanks ?? []).filter(item => !item.answer), answered = (issue.result?.blanks ?? []).filter(item => item.answer);
  const [values, setValues] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false), [extra, setExtra] = useState('');
  useEffect(() => { setValues(Object.fromEntries(open.map(item => [item.id, item.suggest ?? '']))); }, [issue.result?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!open.length && !answered.length) return null;
  const waiting = (id: string) => issue.drafts.filter(draft => !draft.sent && draft.blanks?.includes(id)).length;
  const fill = (answers: Record<string, string>) => {
    const given = Object.fromEntries(Object.entries(answers).filter(([, value]) => value.trim()));
    if (!Object.keys(given).length || busy) return;
    setBusy(true);
    void schedCall<{ drafts: number }>('sched/draft/fill', { db: db.id, issue: issue.id, answers: given })
      .then(answer => { toast('check', answer.drafts ? `초안 ${answer.drafts}개에 채웠습니다` : '답을 남겼습니다'); onChanged(); }, schedReport).finally(() => setBusy(false));
  };
  const allSuggested = open.length > 1 && open.every(item => item.suggest);
  return <section className="issue-blanks" aria-label="정해 주세요">
    {open.length > 0 && <header className="issue-section-head"><Icon name="info" size={13} /><b>정해 주세요</b><small>{open.length}개</small><span className="spacer" />
      {schedEditable && allSuggested && <button type="button" className="set-btn primary" disabled={busy} onClick={() => fill(Object.fromEntries(open.map(item => [item.id, item.suggest!])))}><Icon name="check" size={12} />제안대로 모두 채우기</button>}</header>}
    {open.map(blank => <BlankRow key={blank.id} blank={blank} value={values[blank.id] ?? ''} waiting={waiting(blank.id)} busy={busy} onChange={value => setValues(now => ({ ...now, [blank.id]: value }))}
      onFill={value => fill({ [blank.id]: value })} onAsk={value => { onAsk(withExtra(`"${blank.question}"의 답은 "${value}"입니다. 이 답에 맞게 초안을 고쳐 주세요.`, extra), true); setExtra(''); }} />)}
    {open.length > 0 && schedEditable && <ExtraBox value={extra} onChange={setExtra} label="AI에게 함께 전할 말" />}
    {answered.length > 0 && <ul className="issue-blanks-done">{answered.map(item => <li key={item.id}><Icon name="check" size={11} /><span>{item.question}</span><b>{item.answer!.text}</b></li>)}</ul>}
  </section>;
}
function BlankRow({ blank, value, waiting, busy, onChange, onFill, onAsk }: { blank: Blank; value: string; waiting: number; busy: boolean; onChange(value: string): void; onFill(value: string): void; onAsk(value: string): void }) {
  return <div className="issue-blank">
    <p className="issue-blank-q"><span>{blank.question}</span>{waiting > 0 && <small>초안 {waiting}개가 기다림</small>}</p>
    {blank.why && <small className="issue-blank-why">{blank.suggest ? `제안 "${blank.suggest}": ` : ''}{blank.why}</small>}
    {schedEditable && <div className="issue-blank-answer">
      {blank.options?.map(option => <button key={option} type="button" className="set-btn" aria-pressed={value === option} onClick={() => onChange(option)}>{option}</button>)}
      <span className="issue-blank-input">
        <input type="text" aria-label={blank.question} placeholder="직접 입력" value={value} onChange={event => onChange(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && value.trim()) onFill(value.trim()); }} />
        <button type="button" className="set-btn primary" disabled={!value.trim() || busy} onClick={() => onFill(value.trim())}>채우기</button>
        <IconButton icon="chat" label="AI가 이 답으로 고치기" disabled={!value.trim()} onClick={() => onAsk(value.trim())} />
      </span>
    </div>}
  </div>;
}

// ---- the files of the issue ----
// Linked where they are (never copied): what runs about it made, its work folders, files a person drops here. Paths the issue's text names are offered.
const pathOfFile = (file: File) => (window as unknown as { adeDesktop?: { pathForFile?(file: File): string } }).adeDesktop?.pathForFile?.(file) ?? '';
export function IssueFiles({ db, issue, candidates, onChanged }: { db: IssueDb; issue: Issue; candidates: { path: string; name: string; kind: string }[]; onChanged(): void }) {
  const [over, setOver] = useState(false);
  const canDrop = schedEditable && !isRemote && Boolean((window as unknown as { adeDesktop?: { pathForFile?: unknown } }).adeDesktop?.pathForFile);
  const attach = (paths: string[]) => { if (paths.length) void schedCall<{ added: number }>('sched/issue/attach', { db: db.id, id: issue.id, paths }).then(answer => { toast('link', `${answer.added}개를 이었습니다`); onChanged(); }, schedReport); };
  const drop = (event: DragEvent) => { event.preventDefault(); setOver(false); attach([...event.dataTransfer.files].map(pathOfFile).filter(Boolean)); };
  const files = issue.artifacts ?? [];
  if (!files.length && !candidates.length && !canDrop) return null;
  return <section className="issue-files" data-over={over || undefined} aria-label="파일"
    onDragOver={canDrop ? event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setOver(true); } } : undefined} onDragLeave={() => setOver(false)} onDrop={canDrop ? drop : undefined}>
    <header className="issue-section-head"><Icon name="folder" size={13} /><b>파일</b>{files.length > 0 && <small>{files.length}개</small>}<span className="spacer" />{canDrop && <small className="issue-files-hint">파일이나 폴더를 여기에 끌어 놓으면 이어집니다</small>}</header>
    <FileList source={{ db: db.id, issue: issue.id }} files={files} title="" openOne={false}
      onDetach={schedEditable ? file => void askConfirm('연결 끊기', `${file.name}을 이 이슈에서 뺄까요? 파일은 지우지 않습니다.`, '빼기').then(async yes => { if (yes) await schedCall('sched/issue/detach', { db: db.id, id: issue.id, path: file.path }).then(onChanged); }).catch(schedReport) : undefined} />
    {schedEditable && candidates.length > 0 && <div className="issue-files-offer"><small>글에 나온 경로</small>{candidates.map(item => <button key={item.path} type="button" className="set-btn" title={item.path} onClick={() => attach([item.path])}><Icon name={item.kind === 'dir' ? 'folder' : 'file'} size={12} />{item.name}<Icon name="plus" size={11} /></button>)}
      {candidates.length > 1 && <button type="button" className="sched-link" onClick={() => attach(candidates.map(item => item.path))}>모두 잇기</button>}</div>}
    {!files.length && !candidates.length && <p className="sched-empty">이어진 파일이 없습니다.</p>}
  </section>;
}

// ---- where it came from ----
export function SourceChips({ sources }: { sources: Source[] }) {
  const [open, setOpen] = useState(-1);
  if (!sources.length) return null;
  return <div className="issue-sources-box">
    <ul className="issue-sources">{sources.map((source, index) => <li key={index}>
      {source.url ? <ExternalLink href={source.url}><Icon name={SOURCE_ICON[source.type]} size={12} />{source.label}</ExternalLink>
        : <button type="button" aria-expanded={open === index} onClick={() => setOpen(open === index ? -1 : index)}><Icon name={SOURCE_ICON[source.type]} size={12} /><span>{source.label}</span></button>}
    </li>)}</ul>
    {open >= 0 && sources[open] && <p className="issue-source-more">{sources[open].label}{sources[open].ref ? ` (${sources[open].ref})` : ''}<small>원문 링크가 없는 출처입니다.</small></p>}
  </div>;
}

// ---- the conversation with the AI ----
// The issue's AI conversation, continued here with the chat's own composer. Without one yet, what is written goes to the next run about the issue.
export function IssueTalk({ chat, open, onOpen, onClose }: { chat: IssueChat; open: boolean; onOpen(): void; onClose(): void }) {
  if (!open) return <button type="button" className="issue-talk-bar" onClick={onOpen}><Icon name={chat.agent as ChatAgent} size={14} /><span><b>AI와 대화</b><small>{chat.running ? '지금 일하는 중' : `${chat.workflowName}에서 이 이슈를 처리한 대화를 이어서`}</small></span><Icon name="chevronDown" size={14} /></button>;
  return <div className="issue-talk">
    <ChatReader at={chat.at} chat={chat.chat} agent={chat.agent as ChatAgent} folder={chat.folder || undefined} talk title="AI와 대화" note={chat.running ? '지금 일하는 중' : chat.workflowName} onClose={onClose} />
  </div>;
}

// ---- the record ----
const HISTORY_ICON: Record<string, IconName> = { status: 'arrowRight', note: 'edit', ask: 'info', answer: 'check', run: 'play', draft: 'send', 'draft-edit': 'edit', 'draft-sent': 'check', created: 'plus', ack: 'check', 'allow-ai': 'shield', edit: 'edit', tell: 'send', result: 'sparkles', attach: 'link', detach: 'x', fill: 'check' };
const HISTORY_LABEL: Record<string, string> = { created: '만듦', edit: '고침', ask: '질문함', ack: '옮긴 것을 확인함', note: '기록', tell: 'AI에게 지시함', draft: '초안 씀', 'draft-edit': '초안 고침', 'draft-exec': '초안 실행', 'draft-exec-failed': '초안 실행 실패', 'draft-remove': '초안 지움', 'draft-revert': '초안 되돌림', 'draft-sent': '보냈음', result: 'AI 결과', attach: '파일 이음', detach: '파일 뺌', fill: '빈칸 채움' };
const FIELD_NAME: Record<string, string> = { title: '제목', body: '본문', next: '다음 행동', priority: '중요도', due: '기한', sources: '출처', fields: '필드', key: '키' };
function historyText(db: IssueDb, item: HistoryItem & { fields?: string[] }) {
  if (item.kind === 'status') return `${statusName(db, item.from)}에서 ${statusName(db, item.to)}(으)로${item.why === 'answered' ? ' (답한 뒤)' : ''}`;
  if (item.kind === 'answer') return `"${item.question ?? ''}"에 답함: ${item.text ?? ''}`;
  if (item.kind === 'allow-ai') return item.text ?? `AI가 Jira에 직접 등록하고 댓글 다는 것을 ${item.allow ? '허락함' : '막음'}`;
  if (item.kind === 'run') return `실행${item.status ? `: ${STATUS_LABEL[item.status as RunStatus] ?? item.status}` : ''}${item.text ? `, ${item.text}` : ''}`;
  if (item.kind === 'edit') return `${item.fields?.length ? item.fields.map(key => FIELD_NAME[key] ?? key).join(', ') : ''} 고침`.trim();
  if (item.kind === 'result' || item.kind === 'attach' || item.kind === 'detach' || item.kind === 'fill') return `${HISTORY_LABEL[item.kind]}: ${item.text ?? ''}`;
  return item.text ?? HISTORY_LABEL[item.kind] ?? item.kind;
}
// Newest first. A run of edits by the same writer in a row is one line ("고침 ×4"); a note is Markdown, folded to a few lines.
export function HistoryList({ db, issue }: { db: IssueDb; issue: Issue }) {
  const rows = useMemo(() => {
    const out: { item: HistoryItem & { fields?: string[] }; count: number }[] = [];
    for (const item of [...issue.history].reverse() as (HistoryItem & { fields?: string[] })[]) {
      const last = out.at(-1);
      if (last && item.kind === 'edit' && last.item.kind === 'edit' && last.item.by === item.by) { last.count += 1; last.item = { ...last.item, fields: [...new Set([...(last.item.fields ?? []), ...(item.fields ?? [])])] }; continue; }
      out.push({ item, count: 1 });
    }
    return out;
  }, [issue.history]);
  return <details className="issue-history">
    <summary><Icon name="chevronRight" size={13} />기록 <small>{issue.history.length}</small></summary>
    <ol>{rows.map(({ item, count }, index) => <li key={index} data-kind={item.kind}>
      <Icon name={HISTORY_ICON[item.kind] ?? 'info'} size={11} /><span className="issue-history-who">{item.who ?? item.by}</span>
      {item.kind === 'note' && item.text ? <NoteText text={item.text} /> : <span className="issue-history-text">{historyText(db, item)}{count > 1 ? ` ×${count}` : ''}</span>}
      {item.runId && item.workflowId && <button type="button" className="sched-link" onClick={() => dispatchEvent(new CustomEvent('ade:sched-show', { detail: `wf:${item.workflowId}:${item.runId}` }))}>실행</button>}
      <small>{when(item.at)}</small>
    </li>)}</ol>
  </details>;
}
function NoteText({ text }: { text: string }) {
  const [open, setOpen] = useState(false), long = text.split('\n').length > 3 || text.length > 240;
  return <div className="issue-history-note" data-clamp={long && !open ? 'true' : undefined}>
    <Markdown text={text} assistantReply />
    {long && <button type="button" className="sched-link" onClick={() => setOpen(now => !now)}>{open ? '접기' : '펼치기'}</button>}
  </div>;
}
