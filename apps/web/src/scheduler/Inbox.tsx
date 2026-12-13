// What waits for the person (docs/SCHEDULER.md "받은 보고서"): the runs whose AI asked something nobody answered, across every Command, and one of them
// read as a report page: what was done, the draft it made, its answer, then a bar at the bottom with the question, the options and a line to ask for
// something else. A choice goes on in the run's own chat (sched/decide); what that run reports joins the same page below.
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { errorText } from '../errors';
import { Icon, IconButton, type IconName } from '../Icon';
import { Markdown } from '../Markdown';
import { CacheTimer, type ClaudeCache } from '../CacheTimer';
import { cacheSendWarning, cacheSendWarningText } from '../claude-cache-warning';
import { copyText } from '../toast';
import { askConfirm, schedReport } from './RunControl';
import { Artifacts } from './RunExtras';
import {
  askOf, flattenCommands, SchedCacheSettings, isUnseen, KIND_ICON, markSeen, outcomeOf, runLabel, schedActable, schedCall, schedDecidable, schedInboxable, took, useCoalesced, useRunChanges, movesLists, when,
  type CacheSettings, type Command, type InboxItem, type Run, type RunAction, type SchedState
} from './store';

export const reportId = (commandId: string, runId: string) => `report:${commandId}:${runId}`;
export const parseReportId = (selected: string) => { const [kind, commandId, runId] = selected.split(':'); return kind === 'report' && commandId && runId ? { commandId, runId } : null; };

// The prompt cache of the chat a run asked in (server executor.chatCache). An answer goes on in that chat, so, like a message typed in the chat window, one sent
// after the cache ran out makes Claude read the whole conversation again at the full price.
const chatCacheOf = (target: { id: string; kind: string }, run: Run) => target.kind === 'chat' && run.chat ? api<{ cache: ClaudeCache | null }>('sched/chat-cache', { id: target.id, runId: run.id }).then(value => value.cache, () => null) : Promise.resolve(null);
// The question before an answer is sent into a cold (or, if set, nearly cold) cache; false = the person cancelled. Never blocks when the cache cannot be read.
export async function confirmColdCache(command: { id: string; kind: string }, run: Run, settings: CacheSettings): Promise<boolean> {
  if (!settings.coldWarn && !settings.sendWarn) return true;
  const cache = await chatCacheOf(command, run), warning = cache ? cacheSendWarning(cache, Date.now(), { cold: settings.coldWarn, enabled: settings.sendWarn, minutes: settings.sendWarnMinutes, working: false }) : undefined;
  if (!warning?.tokens) return true;
  return askConfirm(warning.state === 'cold' ? '캐시가 식은 대화입니다' : '캐시가 곧 만료됩니다', cacheSendWarningText(warning), '그래도 보내기');
}

const TONE: Record<string, string> = { running: 'work', done: 'done', failed: 'fail', timeout: 'fail', stopped: 'rest', skipped: 'rest', interrupted: 'rest' };
// A run's chip: "확인 필요" while it asks, "답함" once answered, else how it ended.
export function RunChip({ run }: { run: Run }) {
  const outcome = outcomeOf(run), answered = outcome === 'attention' && !isUnseen(run);
  return <span className="sched-status" data-tone={outcome === 'attention' && run.status === 'done' ? answered ? 'rest' : 'warn' : TONE[run.status]}>{runLabel(run.status, outcome, answered)}</span>;
}

// ---- the inbox ----
export function useInbox() {
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const load = useCallback(() => { if (schedInboxable) void api<{ items: InboxItem[] }>('sched/inbox').then(value => setItems(value.items), () => setItems([])); }, []);
  useEffect(() => { load(); }, [load]);
  const later = useCoalesced(load);
  useRunChanges(useCallback((_: string, run?: Run) => { if (movesLists(run)) later(); }, [later]));
  return items;
}

const SHOWN = 5;
export function Inbox({ items, onOpen }: { items: InboxItem[]; onOpen(id: string): void }) {
  const [all, setAll] = useState(false), [busy, setBusy] = useState(''), cacheSettings = useContext(SchedCacheSettings);
  if (!items.length) return null;
  const shown = all ? items : items.slice(0, SHOWN);
  const pick = async (item: InboxItem, option: number) => {
    setBusy(item.run.id);
    try {
      if (!await confirmColdCache({ id: item.commandId, kind: item.kind }, item.run, cacheSettings)) return;
      await schedCall('sched/decide', { id: item.commandId, runId: item.run.id, option }); onOpen(reportId(item.commandId, item.run.id)); } catch (cause) { schedReport(cause); } finally { setBusy(''); }
  };
  return <section className="sched-inbox" aria-label="결정 기다림">
    <header className="sched-overview-head"><h2>결정 기다림 <small>{items.length}</small></h2></header>
    <ul>{shown.map(item => {
      const lead = item.run.result?.options?.[0], files = item.run.artifacts?.length ?? 0;
      return <li key={item.run.id} className="sched-inbox-row">
        <button type="button" className="sched-inbox-open" onClick={() => onOpen(reportId(item.commandId, item.run.id))}>
          <span className="sched-card-icon"><Icon name={(item.icon || KIND_ICON[item.kind]) as IconName} size={15} /></span>
          <span className="sched-inbox-text">
            <b>{askOf(item.run) || '확인할 것이 있습니다'}</b>
            <small>{item.name}, {when(item.run.startedAt)}{item.run.result?.title && item.run.result.ask ? `, ${item.run.result.title}` : ''}{files ? `, 파일 ${files}개` : ''}</small>
          </span>
        </button>
        {lead?.recommended && !lead.dismiss && schedDecidable && <button type="button" className="set-btn primary sched-inbox-quick" disabled={busy === item.run.id} title={lead.reply || lead.label} onClick={() => void pick(item, 0)}>{lead.label}</button>}
        <Icon name="arrowRight" size={14} />
      </li>;
    })}</ul>
    {items.length > SHOWN && <button type="button" className="sched-link" onClick={() => setAll(!all)}>{all ? '접기' : `${items.length - SHOWN}건 더 보기`}</button>}
  </section>;
}

// ---- the bar that answers a run ----
const ACTION_ICON = (action: RunAction): IconName => action.commandId ? 'play' : action.shell ? 'terminal' : 'chat';
export function DecisionBar({ command, run, commands, compact = false }: { command: Command; run: Run; commands: Command[]; compact?: boolean }) {
  const [busy, setBusy] = useState(false), [text, setText] = useState(''), [cache, setCache] = useState<ClaudeCache | null>(null), cacheSettings = useContext(SchedCacheSettings);
  const result = run.result!;
  const options = result.options ?? [], actions = result.actions ?? [];
  const canWrite = command.kind === 'chat' && Boolean(run.chat);
  // The chat's cache timer, read once per run (the run is over, so nothing moves it; the chip counts down by itself).
  useEffect(() => {
    setCache(null);
    if (!schedDecidable || !cacheSettings.timer) return;
    let alive = true;
    void chatCacheOf(command, run).then(value => { if (alive) setCache(value); });
    return () => { alive = false; };
  }, [command.id, command.kind, run.id, run.chat, cacheSettings.timer]);
  const decide = async (input: { option?: number; text?: string; dismiss?: boolean }) => {
    setBusy(true);
    try {
      const closes = input.dismiss || (input.option !== undefined && options[input.option]?.dismiss);
      if (!closes && !await confirmColdCache(command, run, cacheSettings)) return;
      await schedCall('sched/decide', { id: command.id, runId: run.id, ...input }); setText(''); } catch (cause) { schedReport(cause); } finally { setBusy(false); }
  };
  // An action of the first form: a Command runs at a press; a script or a prompt the AI wrote is shown first, since nobody has read it yet.
  const act = async (index: number, action: RunAction) => {
    if (!action.commandId && !await askConfirm(action.label, action.shell ? `이 스크립트를 한 번 실행합니다.\n\n${action.shell}` : `새 AI 채팅에 이 프롬프트를 보냅니다.\n\n${action.prompt}`, '실행')) return;
    setBusy(true);
    try { await schedCall('sched/act', { id: command.id, runId: run.id, index }); } catch (cause) { schedReport(cause); } finally { setBusy(false); }
  };
  const send = () => { const said = text.trim(); if (said && !busy) void decide({ text: said }); };
  if (!schedDecidable) return <div className="sched-decide" data-compact={compact || undefined}><p className="sched-decide-ask"><Icon name="alert" size={15} />{askOf(run)}</p></div>;
  return <div className="sched-decide" data-compact={compact || undefined}>
    <div className="sched-decide-head">
      <p className="sched-decide-ask"><Icon name="alert" size={15} />{askOf(run) || '어떻게 할까요?'}</p>
      {cache && <CacheTimer cache={cache} working={false} warn={cacheSettings.warn} />}
    </div>
    <div className="sched-decide-options">
      {options.map((option, index) => <button key={option.label} type="button" className={`set-btn${index === 0 && option.recommended ? ' primary' : ''}`} disabled={busy} title={option.dismiss ? '아무것도 실행하지 않고 닫습니다' : option.reply || option.label}
        onClick={() => void decide({ option: index })}>{option.label}{index === 0 && option.recommended && <small>추천</small>}</button>)}
      {schedActable && actions.map((action, index) => {
        const target = action.commandId ? commands.find(item => item.id === action.commandId) : null;
        return <button key={`a${index}`} type="button" className="set-btn" disabled={busy || (Boolean(action.commandId) && !target)} title={target ? `${target.name} 실행` : action.shell ? '스크립트 한 번 실행' : 'AI 채팅으로 한 번 실행'} onClick={() => void act(index, action)}>
          <Icon name={ACTION_ICON(action)} size={12} />{action.label}
        </button>;
      })}
      {!options.some(option => option.dismiss) && <button type="button" className="set-btn sched-decide-skip" disabled={busy} title="아무것도 실행하지 않고 닫습니다" onClick={() => void decide({ dismiss: true })}>넘기기</button>}
    </div>
    {canWrite && <div className="chat-composer sched-decide-compose">
      <div className="chat-input-row">
        <textarea rows={1} value={text} disabled={busy} aria-label="다르게 하라고 하기" placeholder="다르게 하라고 하기"
          onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }} />
        <button type="button" className="chat-send" aria-label="보내기" disabled={!text.trim() || busy} onClick={send}><Icon name="arrowUp" size={16} /></button>
      </div>
    </div>}
  </div>;
}

// ---- the report page ----
// The marks that attach files (server artifacts.js) are for the scheduler, not the reader: the files show above the answer.
const readable = (text: string) => text.replace(/^[^\S\n]*ADE_ARTIFACT:.*(?:\n|$)/gm, '').trim();
// Taller than this, an answer is folded until 전체 보기 (it matches the folded height in scheduler.css).
const FOLD_PX = 340;
// One run of the page: its summary, its files (the first one open), and its answer (folded when long).
function ReportPart({ command, run }: { command: Command; run: Run }) {
  const [output, setOutput] = useState<string | null>(null), [open, setOpen] = useState(false), [error, setError] = useState(''), [long, setLong] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const running = run.status === 'running';
  const load = useCallback(() => api<{ run: Run; output: string }>('sched/run-log', { id: command.id, runId: run.id }).then(value => { setOutput(readable(value.output)); setError(''); }, cause => setError(errorText(cause))), [command.id, run.id]);
  useEffect(() => { void load(); }, [load, run.status]);
  useEffect(() => { if (!running) return; const timer = setInterval(() => void load(), 1500); return () => clearInterval(timer); }, [running, load]);
  useEffect(() => { const element = body.current; if (element) setLong(element.scrollHeight > FOLD_PX + 40); }, [output]);
  return <div className="sched-report-part">
    {run.result?.summary && <p className="sched-report-summary">{run.result.summary}</p>}
    {run.error && run.error !== run.result?.title && <p className="sched-log-note" data-tone="fail">{run.error}</p>}
    <Artifacts command={command} run={run} openFirst />
    {error ? <p className="setting-note orch-set-error">{error}</p>
      : output === null ? <p className="sched-empty">불러오는 중…</p>
      : !output.trim() ? (running ? <p className="sched-empty sched-report-wait"><i className="sched-dot" data-tone="work" />AI 에이전트가 일하는 중…</p> : null)
      : <div className="sched-report-body" data-folded={long && !open || undefined}>
        <div ref={body} className="sched-answer"><Markdown text={output} assistantReply /></div>
        <div className="sched-report-body-foot">
          {long && <button type="button" className="sched-link" onClick={() => setOpen(!open)}>{open ? '접기' : '전체 보기'}</button>}
          <button type="button" className="sched-link" onClick={() => copyText(output)}><Icon name="copy" size={12} />답변 복사</button>
        </div>
      </div>}
  </div>;
}

export function ReportView({ state, commandId, runId, onSelect }: { state: SchedState; commandId: string; runId: string; onSelect(id: string): void }) {
  const flat = flattenCommands(state.commands), command = flat.find(item => item.command.id === commandId)?.command ?? null;
  const [runs, setRuns] = useState<Run[] | null>(null), [error, setError] = useState('');
  const load = useCallback(() => api<{ runs: Run[] }>('sched/runs', { id: commandId, limit: 200 }).then(value => { setRuns(value.runs); setError(''); }, cause => setError(errorText(cause))), [commandId]);
  useEffect(() => { setRuns(null); void load(); }, [load]);
  useRunChanges(useCallback((id: string) => { if (!id || id === commandId) void load(); }, [commandId, load]));
  // The page: the run asked, then each run a decision went on with.
  const chain: Run[] = [];
  for (let at = runs?.find(item => item.id === runId); at && chain.length < 20; at = at.decided?.runId ? runs?.find(item => item.id === at!.decided!.runId) : undefined) chain.push(at);
  const first = chain[0], last = chain.at(-1);
  const seen = useRef('');
  useEffect(() => { for (const run of chain) if (isUnseen(run) && !run.seen && seen.current !== run.id) { seen.current = run.id; markSeen(commandId, run.id); } });
  const back = <IconButton icon="arrowLeft" label="뒤로" onClick={() => onSelect('')} />;
  if (!command) return <div className="sched-report"><header className="sched-report-head">{back}<h2>Command를 찾을 수 없습니다</h2></header></div>;
  if (error) return <div className="sched-report"><header className="sched-report-head">{back}</header><p className="setting-note orch-set-error">{error}</p></div>;
  if (!runs) return <div className="sched-report"><p className="sched-empty">불러오는 중…</p></div>;
  if (!first || !last) return <div className="sched-report"><header className="sched-report-head">{back}<h2>기록이 없습니다</h2></header><p className="sched-empty">보관 기간이 지나 지워졌을 수 있습니다.</p></div>;
  const commands = flat.map(item => item.command);
  // The page is the whole width so the answer bar can span it; the report itself is a centred column inside.
  return <div className="sched-report-page">
    <div className="sched-report">
    <header className="sched-report-head">
      {back}
      <span className="sched-report-title">
        <h2>{first.result?.title || askOf(first) || command.name}</h2>
        <small><RunChip run={last} /><span><button type="button" className="sched-link" onClick={() => onSelect(command.id)}>{command.name}</button>{`, ${when(first.startedAt)}${first.endedAt ? `, ${took(first.endedAt - first.startedAt)}` : ''}`}</span></small>
      </span>
      {last.chat && <button type="button" className="set-btn" onClick={() => dispatchEvent(new CustomEvent('ade:sched-open-chat', { detail: { ...last.chat, agent: command.chat?.agent, cwd: command.chat?.folder || last.chat!.root } }))}><Icon name="chat" size={13} />대화 열기</button>}
    </header>
    {chain.map((run, index) => <section key={run.id} className="sched-report-section">
      {index > 0 && <h3 className="sched-report-step"><Icon name="arrowRight" size={13} />{chain[index - 1].decided?.label ? `"${chain[index - 1].decided!.label}"` : '요청'}에 따라 이어서 한 일 <RunChip run={run} />{run.result?.title && <span>{run.result.title}</span>}</h3>}
      {index > 0 && chain[index - 1].decided?.text && <p className="sched-report-asked">요청: {chain[index - 1].decided!.text}</p>}
      <ReportPart command={command} run={run} />
    </section>)}
    {last.decided && !last.decided.runId && <p className="sched-report-end"><Icon name="check" size={13} />{last.decided.label ? `"${last.decided.label}"` : '넘기기'}를 골라 닫았습니다.</p>}
    </div>
    {last.status === 'running' && <div className="sched-decide"><p className="sched-decide-ask"><i className="sched-dot" data-tone="work" />이어서 하는 중입니다. 끝나면 이 아래에 결과가 붙습니다.</p></div>}
    {isUnseen(last) && <DecisionBar command={command} run={last} commands={commands} />}
  </div>;
}
