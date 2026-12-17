// Issue review, evidence, decisions, files and conversation. See docs/SCHEDULER.md.
import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { ExternalLink, openLink } from '../ExternalLink';
import { Icon, IconButton, type IconName } from '../Icon';
import { Markdown } from '../Markdown';
import { isRemote } from '../transport';
import { copyText, toast } from '../toast';
import type { ChatAgent } from '../api';
import { ChatReader } from './ChatReader';
import { Mark } from './IssueMeta';
import { Spin } from './IssueLive';
import { FileList } from './Artifacts';
import { askConfirm, schedReport } from './RunControl';
import { schedCall, schedEditable, schedRunnable, SOURCE_LABEL, STATUS_LABEL, when, type Blank, type HistoryItem, type Issue, type IssueChat, type IssueDb, type ResultAction, type RunStatus, type Source } from './store';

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
export function NowCard({ checked, onCheck, db, issue, chat, workflows, busyWorkflows, onAsk, onDraft, onRun, onChanged }: { checked: number[]; onCheck(index: number): void; db: IssueDb; issue: Issue; chat: IssueChat | null; workflows: IssueWorkflow[]; busyWorkflows: string[]; onAsk(text: string, send: boolean): void; onDraft(id: string): void; onRun(workflowId: string, label: string, note: string): void; onChanged(): void }) {
  const result = issue.result;
  const note = useMemo(() => [...issue.history].reverse().find(item => item.kind === 'note' && item.by !== 'user'), [issue.history]);
  const [more, setMore] = useState(false), [extra, setExtra] = useState(''), [moving, setMoving] = useState(false);
  const act = (action: ResultAction) => {
    if (action.kind === 'open') { openLink(action.url); return; }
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
  const actions = (result?.actions ?? []).filter(action => action.kind !== 'draft' || issue.drafts.some(d => d.id === action.draft && !d.sent));
  const toAi = actions.some(action => action.kind === 'ask' || action.kind === 'run') || (workflows.length > 0 && schedRunnable);
  const buttons = (actions.length > 0 || (workflows.length > 0 && schedRunnable)) && <div className="issue-now-act">
    <div className="issue-now-actions">
      {actions.map((action, index) => {
        const disabled = action.kind === 'status' ? !schedRunnable || moving : action.kind === 'run' ? !schedRunnable || busyWorkflows.includes(action.workflow) : action.kind === 'ask' ? !chat && !schedEditable : false;
        const icon: IconName = action.kind === 'open' ? 'externalLink' : action.kind === 'draft' ? 'send' : action.kind === 'ask' ? 'chat' : action.kind === 'status' ? 'arrowRight' : 'play';
        const waiting = action.kind === 'status' ? moving : action.kind === 'run' && busyWorkflows.includes(action.workflow);
        return <button key={index} type="button" className="set-btn" disabled={disabled} aria-busy={waiting || undefined} title={action.label.length > 18 ? action.label : undefined} onClick={() => act(action)}>{waiting ? <Spin /> : <Icon name={icon} size={12} />}<span>{action.label}</span>{action.kind === 'ask' && <small>AI</small>}{action.kind === 'run' && <small>워크플로</small>}</button>;
      })}
      {schedRunnable && workflows.map(item => <button key={item.id} type="button" className="set-btn" disabled={busyWorkflows.includes(item.id)} aria-busy={busyWorkflows.includes(item.id) || undefined} title={(item.label || item.name).length > 18 ? item.label || item.name : undefined} onClick={() => { onRun(item.id, item.label || item.name, extra.trim()); setExtra(''); }}>{busyWorkflows.includes(item.id) ? <Spin /> : <Icon name="play" size={12} />}<span>{item.label || item.name}</span><small>워크플로</small></button>)}
    </div>
    {toAi && <details className="issue-optional" open><summary>추가 지시</summary><ExtraBox value={extra} onChange={setExtra} /></details>}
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
    {result.todo.length > 0 && <ol className="issue-now-todo">{result.todo.map((item, index) => <li key={index}><label><input type="checkbox" disabled={!schedEditable} checked={checked.includes(index)} onChange={() => onCheck(index)} /><span>{item}</span></label></li>)}</ol>}
    {buttons}
    {result.done.length > 0 && <div className="issue-now-foot">
      <details className="issue-now-done"><summary><Icon name="chevronRight" size={12} />AI가 한 일 {result.done.length}개</summary><ul>{result.done.map((item, index) => <li key={index}>{item}</li>)}</ul></details>
    </div>}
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
export function IssueFiles({ db, issue, candidates, preview, onChanged }: { preview: { path: string; select(path: string): void }; db: IssueDb; issue: Issue; candidates: { path: string; name: string; kind: string }[]; onChanged(): void }) {
  const [over, setOver] = useState(false);
  const canDrop = schedEditable && !isRemote && Boolean((window as unknown as { adeDesktop?: { pathForFile?: unknown } }).adeDesktop?.pathForFile);
  const attach = (paths: string[]) => { if (paths.length) void schedCall<{ added: number }>('sched/issue/attach', { db: db.id, id: issue.id, paths }).then(answer => { toast('link', `${answer.added}개를 이었습니다`); onChanged(); }, schedReport); };
  const drop = (event: DragEvent) => { event.preventDefault(); setOver(false); attach([...event.dataTransfer.files].map(pathOfFile).filter(Boolean)); };
  const files = issue.artifacts ?? [];
  if (!files.length && !candidates.length && !canDrop) return null;
  return <section className="issue-files" data-over={over || undefined} aria-label="산출물"
    onDragOver={canDrop ? event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setOver(true); } } : undefined} onDragLeave={() => setOver(false)} onDrop={canDrop ? drop : undefined}>
    <header className="issue-section-head"><Icon name="folder" size={13} /><b>산출물</b>{files.length > 0 && <small>{files.length}개</small>}<span className="spacer" />{canDrop && <small className="issue-files-hint">{files.length ? '파일을 끌어 메일이나 업로드 창에 놓으세요' : '파일이나 폴더를 끌어 놓아 연결'}</small>}</header>
    <FileList source={{ db: db.id, issue: issue.id }} files={files} title="" openOne={false} preview={preview}
      onDetach={schedEditable ? file => void askConfirm('연결 끊기', `${file.name}을 이 이슈에서 뺄까요? 파일은 지우지 않습니다.`, '빼기').then(async yes => { if (yes) await schedCall('sched/issue/detach', { db: db.id, id: issue.id, path: file.path }).then(onChanged); }).catch(schedReport) : undefined} />
    {schedEditable && candidates.length > 0 && <div className="issue-files-offer"><small>글에 나온 경로</small>{candidates.map(item => <button key={item.path} type="button" className="set-btn" title={item.path} onClick={() => attach([item.path])}><Icon name={item.kind === 'dir' ? 'folder' : 'file'} size={12} />{item.name}<Icon name="plus" size={11} /></button>)}
      {candidates.length > 1 && <button type="button" className="sched-link" onClick={() => attach(candidates.map(item => item.path))}>모두 잇기</button>}</div>}
  </section>;
}

// ---- where it came from ----
// Keep evidence separate from the request without rewriting the saved Markdown.
export function issueDescription(body: string) {
  const request: string[] = [], evidence: string[] = [];
  for (const line of body.split('\n')) {
    const match = /^\s*(?:[-*] +)?(?:\*\*)?(근거|출처|원문|조사 시각|막힘)\s*[:：]\s*(?:\*\*)?(.+)/.exec(line);
    if (match) evidence.push(match[1] === '조사 시각' ? line : match[1] === '막힘' ? '조사 당시 막힌 점 · ' + match[2] : match[2]);
    else request.push(line);
  }
  return { request: request.join('\n').trim(), evidence: evidence.join('\n\n') };
}

export function SourceChips({ issue, db, onSave }: { issue: Issue; db: IssueDb; onSave(sources: Source[]): void }) {
  const [editing, setEditing] = useState(-1), [url, setUrl] = useState(''), [busy, setBusy] = useState(false);
  const { evidence } = issueDescription(issue.body);
  const sources = [...issue.sources];
  for (const match of issue.body.matchAll(/https?:\/\/[^\s<>"')\]]+/gi)) {
    const link = match[0].replace(/[.,]+$/, '');
    if (!sources.some(item => item.url === link)) sources.push({ type: /\/browse\/[A-Z]+-\d+/i.test(link) ? 'jira' : /\/\/outlook\./i.test(link) ? 'mail' : 'link', url: link, label: '본문 링크' });
  }
  const replies = issue.drafts.filter(d => d.channel === 'mail' && d.target?.replyTo);
  const findMail = (index: number, draft: string) => {
    setBusy(true);
    void schedCall<{ url: string; label: string }>('sched/draft/source', { db: db.id, issue: issue.id, id: draft })
      .then(answer => onSave(issue.sources.map((item, i) => i === index ? { ...item, url: answer.url } : item)), schedReport)
      .finally(() => setBusy(false));
  };
  return <section className="issue-sources-box">
    <header className="issue-section-head"><Icon name="link" size={15} /><b>이슈를 찾은 근거</b><span className="spacer" />
      {schedEditable && <button type="button" className="sched-link" onClick={() => { setEditing(issue.sources.length); setUrl(''); }}>+ 원문 링크</button>}
    </header>
    {evidence && <div className="issue-evidence"><Markdown text={evidence} assistantReply /></div>}
    {!sources.length && !evidence && <small>연결된 원문이 없습니다.</small>}
    <ul className="issue-sources">{sources.map((source, index) => {
      const reply = source.type === 'mail' && (replies.find(d => d.target?.replyTo === source.ref) ?? (!source.ref && replies.length === 1 && issue.sources.filter(s => s.type === 'mail').length === 1 ? replies[0] : undefined));
      const label = <><Mark name={source.type} /><span>{source.label || SOURCE_LABEL[source.type]}<small>{source.url || (source.ref ? source.ref + ' · 원문 링크 없음' : '원문 링크 없음')}</small></span></>;
      return <li key={index} className="issue-source" data-source={source.type}>
        {source.url ? <><ExternalLink href={source.url} title={source.url}>{label}</ExternalLink><IconButton icon="copy" label="원문 주소 복사" onClick={() => copyText(source.url!)} /></>
          : <><div>{label}</div>{reply && schedEditable && <button type="button" className="sched-link" disabled={busy} onClick={() => findMail(index, reply.id)}>Outlook에서 찾기</button>}</>}
        {schedEditable && index < issue.sources.length && <IconButton icon="edit" label="원문 링크 편집" onClick={() => { setEditing(index); setUrl(source.url ?? ''); }} />}
      </li>;
    })}</ul>
    {editing >= 0 && <form className="issue-link-edit" onSubmit={event => {
      event.preventDefault();
      const link = url.trim();
      if (!/^https?:\/\//i.test(link)) return;
      const next = [...issue.sources];
      next[editing] = { ...(next[editing] ?? { type: /\/browse\//i.test(link) ? 'jira' : /\/\/outlook\./i.test(link) ? 'mail' : 'link', label: new URL(link).hostname }), url: link };
      onSave(next); setEditing(-1);
    }}><input type="url" autoFocus required pattern="https?://.+" aria-label="원문 주소" placeholder="https://" value={url} onChange={event => setUrl(event.target.value)} />
      <button type="button" className="sched-link" onClick={() => setEditing(-1)}>취소</button><button type="submit" className="set-btn">저장</button></form>}
  </section>;
}
// ---- the conversation with the AI ----
// The issue's AI conversation, continued here with the chat's own composer. Without one yet, what is written goes to the next run about the issue.
export function IssueTalk({ chat, open, onOpen, onClose }: { chat: IssueChat; open: boolean; onOpen(say?: { text: string; send: boolean }): void; onClose(): void }) {
  const [draft, setDraft] = useState('');
  const title = chat.creator ? '이슈를 만든 AI와 대화' : '이슈를 처리한 AI와 대화';
  if (!open) {
    // The chat's own composer look (the same classes): writing here and sending opens the conversation with the words in it.
    const go = (send: boolean) => { const text = draft.trim(); setDraft(''); onOpen(text ? { text, send } : undefined); };
    return <div className="issue-talk-dock" style={{ '--agent': `var(--brand-${chat.agent})` } as React.CSSProperties}>
      <button type="button" className="issue-talk-open" onClick={() => go(false)}><Icon name={chat.agent as ChatAgent} size={13} /><b>{title}</b><small>{chat.running ? '지금 일하는 중' : `${chat.workflowName}${chat.agent === 'claude' ? ' · Idle Compact 켜짐' : ''}`}</small><span className="spacer" /><Icon name="chevronDown" size={14} /></button>
      <div className="chat-composer"><div className="chat-input-row"><div className="chat-input-field">
        <textarea rows={1} aria-label="AI에게 지시" value={draft} placeholder="작업을 설명하거나 질문하세요" onChange={event => setDraft(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && draft.trim()) { event.preventDefault(); go(true); } }} />
      </div>
      <button type="button" className="chat-send" title="보내기 (Enter)" aria-label="보내기" disabled={!draft.trim()} onClick={() => go(true)}><Icon name="arrowUp" size={16} /></button></div></div>
    </div>;
  }
  return <div className="issue-talk">
    <ChatReader at={chat.at} chat={chat.chat} agent={chat.agent as ChatAgent} folder={chat.folder || undefined} talk title={title} note={chat.running ? '지금 일하는 중' : chat.workflowName} onClose={onClose} />
  </div>;
}

// ---- the record ----
const HISTORY_ICON: Record<string, IconName> = { status: 'arrowRight', note: 'edit', ask: 'info', answer: 'check', run: 'play', draft: 'send', 'draft-edit': 'edit', 'draft-sent': 'check', created: 'plus', ack: 'check', 'allow-ai': 'shield', edit: 'edit', tell: 'send', result: 'sparkles', attach: 'link', detach: 'x', fill: 'check' };
const HISTORY_LABEL: Record<string, string> = { created: '만듦', edit: '고침', ask: '질문함', ack: '옮긴 것을 확인함', note: '기록', tell: 'AI에게 지시함', draft: '초안 씀', 'draft-edit': '초안 고침', 'draft-exec': '초안 실행', 'draft-exec-failed': '초안 실행 실패', 'draft-remove': '초안 지움', 'draft-revert': '초안 되돌림', 'draft-sent': '보냈음', result: 'AI 결과', attach: '파일 이음', detach: '파일 뺌', fill: '빈칸 채움' };
const FIELD_NAME: Record<string, string> = { title: '제목', body: '본문', next: '다음 행동', priority: '중요도', due: '기한', sources: '출처', fields: '필드', key: '키' };
function historyText(db: IssueDb, item: HistoryItem & { fields?: string[] }) {
  if (item.kind === 'status' && item.confirmation) {
    const source = item.confirmation.source === 'user-confirmed-in-chat' ? '사용자 대화 확인' : '카드에서 사용자 승인';
    const transition = item.from === item.to ? statusName(db, item.to) : `${statusName(db, item.from)} → ${statusName(db, item.to)}`;
    return `${transition} · ${source} · ${item.confirmation.reason}`;
  }
  if (item.kind === 'status') return `${statusName(db, item.from)} → ${statusName(db, item.to)}${item.why === 'answered' ? ' (답한 뒤)' : ''}`;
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
  const [all, setAll] = useState(false);
  if (!rows.length) return null;
  return <details className="issue-history">
    <summary><Icon name="chevronRight" size={13} />활동 <small>{issue.history.length}</small></summary>
    <ol>{(all ? rows : rows.slice(0, 5)).map(({ item, count }, index) => <li key={`${item.at}-${index}`} data-kind={item.kind}>
      <Icon name={HISTORY_ICON[item.kind] ?? 'info'} size={11} /><span className="issue-history-who">{item.who ?? (item.by === 'user' ? '나' : item.by)}</span>
      {item.kind === 'note' && item.text ? <NoteText text={item.text} /> : <span className="issue-history-text">{historyText(db, item)}{count > 1 ? ` ×${count}` : ''}</span>}
      {item.runId && item.workflowId && <button type="button" className="sched-link" onClick={() => dispatchEvent(new CustomEvent('ade:sched-show', { detail: `wf:${item.workflowId}:${item.runId}` }))}>실행</button>}
      <small>{when(item.at)}</small>
    </li>)}</ol>
    {rows.length > 5 && <button type="button" className="sched-link" onClick={() => setAll(!all)}>{all ? '최근 활동만 보기' : `이전 활동 ${rows.length - 5}개 보기`}</button>}
  </details>;
}
function NoteText({ text }: { text: string }) {
  const [open, setOpen] = useState(false), long = text.split('\n').length > 3 || text.length > 240;
  return <div className="issue-history-note" data-clamp={long && !open ? 'true' : undefined}>
    <Markdown text={text} assistantReply />
    {long && <button type="button" className="sched-link" onClick={() => setOpen(now => !now)}>{open ? '접기' : '펼치기'}</button>}
  </div>;
}
