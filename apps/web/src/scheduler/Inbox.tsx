// What waits for the person (docs/SCHEDULER.md "받은 보고서"): the runs whose AI asked something nobody answered, across every Command, and one of them
// read as a report page laid out like a chat: a head that stays, the thread that scrolls (what was done, the draft it made, its answer), and a dock
// that stays at the bottom with the question, the options and a composer to ask for something else. A choice goes on in the run's own chat
// (sched/decide); what that run reports joins the same thread below.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ClipboardEvent, type CSSProperties, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { api } from '../api';
import { ChatSurface } from '../ChatSurface';
import { agentNames, type Settings } from '../Editor';
import { chatKey, comboOf, effortLabel, effortLevel, effortStyle, efforts, modeIcons, permissionLabel, permissionModeColor, shortModel, shownModes } from '../chat-model';
import { errorText } from '../errors';
import { Icon, IconButton, type IconName } from '../Icon';
import { chatThumbnail, MAX_CHAT_IMAGES, prepareChatImage, REMOTE_IMAGE_BYTES } from '../image-fit';
import { Markdown } from '../Markdown';
import { CacheTimer, type ClaudeCache } from '../CacheTimer';
import { cacheSendWarning, cacheSendWarningText } from '../claude-cache-warning';
import { isMobile, useMobile } from '../mobile';
import { AttachmentStrip, EffortSparks } from '../ChatPane';
import { Dropdown } from '../views';
import { isRemote } from '../transport';
import { copyText, toast } from '../toast';
import { askConfirm, schedReport } from './RunControl';
import { Artifacts } from './RunExtras';
import {
  askOf, cameFrom, flattenCommands, openReport, reportId, SchedCacheSettings, isUnseen, KIND_ICON, markSeen, outcomeOf, runLabel, schedActable, schedCall, schedDecidable, schedInboxable, schedRunnable, took, useCoalesced, useRunChanges, movesLists, when,
  type CacheSettings, type ChatSpec, type Command, type InboxItem, type ReportItem, type Run, type RunAction, type SchedAgent, type SchedState
} from './store';

export { openReport, reportId };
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
export const parseReportId = (selected: string) => { const [kind, commandId, runId] = selected.split(':'); return kind === 'report' && commandId && runId ? { commandId, runId } : null; };

// A run's words work as they do in its chat (ChatSurface): pictures, ```ui blocks and file chips need to know whose words they are. The chats seen
// are kept so a file chip's click (answered by SchedulerView) finds its project. `sendTo`: where a form in the text puts its answer (the report's composer).
export type SurfaceSettings = Pick<Settings, 'interactiveUi' | 'chatFileChipLabel'>;
const sources = new Map<string, NonNullable<Run['chat']>>();
export const chipSource = (target: { chatId?: string }) => (target.chatId ? sources.get(target.chatId) : undefined) ?? null;
export function RunSurface({ run, settings, sendTo, children }: { run: Run; settings: SurfaceSettings; sendTo?: string; children: ReactNode }) {
  const chat = run.chat;
  if (chat) sources.set(chat.chatId, chat);
  return <ChatSurface source={chat ? { projectId: chat.projectId, chatId: chat.chatId } : null} settings={settings} sendTo={sendTo}>{children}</ChatSurface>;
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
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  const shown = all ? items : items.slice(0, SHOWN);
  return <section className="sched-inbox" aria-label="결정 기다림">
    <header className="sched-overview-head"><h2>결정 기다림 <small>{items.length}</small></h2></header>
    <ul>{shown.map(item => {
      const files = item.run.artifacts?.length ?? 0;
      return <li key={item.run.id} className="sched-inbox-row">
        <button type="button" className="sched-inbox-open" onClick={() => onOpen(reportId(item.commandId, item.run.id))}>
          <span className="sched-card-icon"><Icon name={(item.icon || KIND_ICON[item.kind]) as IconName} size={15} /></span>
          <span className="sched-inbox-text">
            <b>{askOf(item.run) || '확인할 것이 있습니다'}</b>
            <small>{item.name}, {when(item.run.startedAt)}{item.run.result?.title && item.run.result.ask ? `, ${item.run.result.title}` : ''}{files ? `, 파일 ${files}개` : ''}</small>
          </span>
        </button>
        <Icon name="arrowRight" size={14} />
      </li>;
    })}</ul>
    {items.length > SHOWN && <button type="button" className="sched-link" onClick={() => setAll(!all)}>{all ? '접기' : `${items.length - SHOWN}건 더 보기`}</button>}
  </section>;
}

// ---- the reports, waiting or answered ----
export function useReports() {
  const [items, setItems] = useState<ReportItem[] | null>(null);
  const load = useCallback(() => { if (schedInboxable) void api<{ items: ReportItem[] }>('sched/reports').then(value => setItems(value.items), () => setItems([])); }, []);
  useEffect(() => { load(); }, [load]);
  const later = useCoalesced(load);
  useRunChanges(useCallback((_: string, run?: Run) => { if (movesLists(run)) later(); }, [later]));
  return items;
}

// Every report as a row, newest conversation first: what it is about, which Command, how it stands now, and its files. A press opens the report.
const REPORTS_SHOWN = 30;
export function ReportList({ items, onOpen }: { items: ReportItem[]; onOpen(id: string): void }) {
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  const shown = all ? items : items.slice(0, REPORTS_SHOWN);
  return <section className="sched-inbox sched-reports" aria-label="보고서">
    <header className="sched-overview-head"><h2>보고서 <small>{items.length}</small></h2></header>
    <ul>{shown.map(item => {
      const files = item.last.artifacts?.length ?? item.run.artifacts?.length ?? 0, title = item.last.result?.title || item.run.result?.title || askOf(item.last) || item.run.result?.summary || item.name;
      return <li key={item.run.id} className="sched-inbox-row">
        <button type="button" className="sched-inbox-open" onClick={() => onOpen(reportId(item.commandId, item.run.id))}>
          <span className="sched-card-icon"><Icon name={(item.icon || KIND_ICON[item.kind]) as IconName} size={15} /></span>
          <span className="sched-inbox-text">
            <b>{title}</b>
            <small>{item.name}, {when(item.last.startedAt)}{files ? `, 파일 ${files}개` : ''}{item.last.id !== item.run.id ? ', 이어진 대화' : ''}</small>
          </span>
        </button>
        <RunChip run={item.last} />
        <Icon name="arrowRight" size={14} />
      </li>;
    })}</ul>
    {items.length > REPORTS_SHOWN && <button type="button" className="sched-link" onClick={() => setAll(!all)}>{all ? '접기' : `${items.length - REPORTS_SHOWN}건 더 보기`}</button>}
  </section>;
}

// ---- the bar that answers a run ----
const ACTION_ICON = (action: RunAction): IconName => action.commandId ? 'play' : action.shell ? 'terminal' : 'chat';
// The chat's composer for a run (style.css .chat-composer), the same one the chat window has without its model picker: what the person writes, with pictures,
// goes on in the run's own chat as a new run (sched/decide), with the mode and Effort picked here. A draft is kept while the window lives, so leaving the page
// and coming back loses nothing. `fillId`: a form in the report's text (a ```ui block) puts its answer here, as it would in a chat.
// One request at a time: while one runs (`running`) or is on its way, the composer folds to its one line and waits (no steering, no queue: Tab only moves focus),
// and the stop button takes the send button's place.
type Attachment = { mime: string; data: string; url: string; reduced?: boolean };
const drafts = new Map<string, { text: string; images: Attachment[] }>();
const picks = new Map<string, { mode?: string; effort?: string }>();
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
// The mode a Command starts its chat in (server executor.js permissionOf), named as the chat's own mode picker names it.
const startMode = (spec: ChatSpec) => spec.mode === 'plan' ? 'plan' : spec.mode === 'ask' ? 'ask' : spec.agent === 'cursor' ? 'default' : spec.mode === 'bypass' ? 'bypassPermissions' : 'auto';
// What the chat offers before it is open (chat-rpc.js chatCapabilities): Cursor's three modes, Claude's and Codex's five. Effort has a fixed list for Claude and a short one for Codex
// (the chat keeps one this model does not take as it was); Cursor has none here.
const modesOf = (agent: SchedAgent) => agent === 'cursor' ? ['default', 'ask', 'plan'] : ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
const effortsOf = (agent: SchedAgent) => agent === 'claude' ? efforts : agent === 'codex' ? ['low', 'medium', 'high', 'xhigh'] : [];
// The model is shown, not offered: a request goes on with the model the Command's chat has.
const who = (command: Command) => command.chat && <span className="chat-foot-note sched-decide-who" title="이 실행의 대화로 보냅니다. 모델은 바꿀 수 없습니다">
  <span data-agent={command.chat.agent}><Icon name={command.chat.agent} size={13} />{agentNames[command.chat.agent]}</span>
  <span>{command.chat.model ? shortModel(command.chat.model) : '기본 모델'}</span>
</span>;
export function RunComposer({ command, run, fillId, placeholder, autoFocus = false, locked = false, running = false }: { command: Command; run: Run; fillId?: string; placeholder: string; autoFocus?: boolean; locked?: boolean; running?: boolean }) {
  const key = fillId ?? `${command.id}:${run.id}`, kept = drafts.get(key), cacheSettings = useContext(SchedCacheSettings), settings = useContext(ReportSettingsContext);
  const [text, setText] = useState(kept?.text ?? ''), [images, setImages] = useState<Attachment[]>(kept?.images ?? []), [busy, setBusy] = useState(false), [dropping, setDropping] = useState(false);
  const [sentFor, setSentFor] = useState(''), [focused, setFocused] = useState(false), [stopping, setStopping] = useState(false), [, repick] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null), file = useRef<HTMLInputElement>(null);
  const spec = command.chat, agent = spec?.agent ?? 'claude', picked = picks.get(command.id) ?? {};
  const mode = picked.mode ?? (spec ? startMode(spec) : 'auto'), effortOptions = effortsOf(agent), effort = picked.effort ?? (spec?.effort || 'medium');
  const modes = shownModes(modesOf(agent), agent, settings.chatModesOff?.[agent], mode, agent === 'claude' ? settings.claudeSimpleModes : agent === 'codex' ? settings.codexSimpleModes : false);
  const waiting = running || busy || sentFor === run.id, oneLine = waiting || (!focused && !text && !images.length);
  const pick = (next: { mode?: string; effort?: string }) => { picks.set(command.id, { ...picks.get(command.id), ...next }); repick(count => count + 1); };
  useEffect(() => { if (text || images.length) drafts.set(key, { text, images }); else drafts.delete(key); }, [key, text, images]);
  useEffect(() => { if (autoFocus) input.current?.focus({ preventScroll: true }); }, [autoFocus, run.id]);
  useEffect(() => {
    if (!fillId) return;
    const fill = (event: Event) => {
      const detail = (event as CustomEvent<{ chatId?: string; text?: string }>).detail;
      if (detail?.chatId !== fillId || typeof detail.text !== 'string') return;
      setText(detail.text); input.current?.focus();
    };
    addEventListener('ade:ui-prefill', fill); addEventListener('ade:ui-send', fill);
    return () => { removeEventListener('ade:ui-prefill', fill); removeEventListener('ade:ui-send', fill); };
  }, [fillId]);
  const attach = async (files: File[]) => {
    const accepted = files.filter(item => IMAGE_TYPES.includes(item.type));
    if (!accepted.length) { toast('error', '이미지(PNG, JPEG, GIF, WebP)만 붙일 수 있습니다'); return; }
    try {
      const made = await Promise.all(accepted.map(item => prepareChatImage(item, isRemote ? REMOTE_IMAGE_BYTES : undefined)));
      setImages(now => [...now, ...made].slice(0, MAX_CHAT_IMAGES));
    } catch (cause) { schedReport(cause); }
  };
  const send = async () => {
    const said = text.trim();
    if ((!said && !images.length) || waiting || locked) return;
    setBusy(true);
    try {
      if (!await confirmColdCache(command, run, cacheSettings)) return;
      const previews = images.length ? (await Promise.all(images.map(item => chatThumbnail(item.url)))).filter((url): url is string => Boolean(url)) : [];
      await schedCall('sched/decide', { id: command.id, runId: run.id, text: said, ...(picked.mode && { permissionMode: picked.mode }), ...(picked.effort && { effort: picked.effort }), ...(images.length && { images: images.map(({ mime, data }) => ({ mime, data })), ...(previews.length === images.length && { previews }) }) });
      setText(''); setImages([]); setSentFor(run.id);
    } catch (cause) { schedReport(cause); } finally { setBusy(false); }
  };
  const stop = async () => { if (stopping) return; setStopping(true); try { await schedCall('sched/stop', { id: command.id, runId: run.id }); } catch (cause) { schedReport(cause); } finally { setStopping(false); } };
  const paste = (event: ClipboardEvent) => {
    const files = [...event.clipboardData.files].filter(item => item.type.startsWith('image/'));
    if (files.length) { event.preventDefault(); void attach(files); }
  };
  const drop = (event: DragEvent) => { setDropping(false); if (waiting || !event.dataTransfer.files.length) return; event.preventDefault(); void attach([...event.dataTransfer.files]); };
  const keys = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey, combo = comboOf(event.nativeEvent), keyOf = (id: Parameters<typeof chatKey>[1]) => combo === chatKey(settings.chatKeys, id);
    // Esc stops the request that runs, as it does in the chat; with none, it leaves the field.
    if (event.key === 'Escape' && plain) { event.preventDefault(); if (running && schedRunnable) event.stopPropagation(), void stop(); else event.currentTarget.blur(); return; }
    if (waiting) return;
    if (keyOf('effortUp') || keyOf('effortDown')) {
      event.preventDefault();
      const at = effortOptions.indexOf(effort), next = effortOptions[Math.max(0, Math.min(effortOptions.length - 1, at + (keyOf('effortUp') ? 1 : -1)))];
      if (next && next !== effort) pick({ effort: next });
      return;
    }
    if (event.key === 'Tab' && event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      const ring = modes.filter(item => item !== 'bypassPermissions'), next = ring[(ring.indexOf(mode) + 1) % ring.length];
      if (next && next !== mode) pick({ mode: next });
      return;
    }
    // On a phone Enter is a line break; only the send button sends.
    if (event.key === 'Enter' && !isMobile() && !event.shiftKey && !event.altKey && (settings.chatSendKey !== 'mod-enter' || event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); }
  };
  const level = effortLevel(effort) || 'medium';
  return <div className="chat-composer sched-decide-compose" data-compact={oneLine || undefined} data-dropping={dropping || undefined} onFocus={() => setFocused(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false); }}
    onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDropping(true); } }} onDragLeave={() => setDropping(false)} onDrop={drop}>
    {images.length > 0 && <AttachmentStrip images={images} onRemove={index => setImages(now => now.filter((_, at) => at !== index))} />}
    <div className="chat-input-row">
      <div className="chat-input-field">
        <textarea ref={input} rows={1} value={text} readOnly={waiting} aria-label={placeholder} placeholder={waiting ? 'AI 에이전트가 일하는 중… 끝나면 이어서 요청할 수 있습니다' : placeholder} onPaste={paste}
          onChange={event => setText(event.target.value)} onKeyDown={keys} />
      </div>
    </div>
    <div className="chat-foot" data-fit="0">
      <button type="button" className="chat-attach" aria-label="이미지 첨부" title="이미지 첨부" disabled={waiting || images.length >= MAX_CHAT_IMAGES} onClick={() => file.current?.click()}><Icon name="plus" size={16} /></button>
      <input ref={file} type="file" accept={IMAGE_TYPES.join(',')} multiple hidden onChange={event => { const files = [...(event.target.files ?? [])]; event.target.value = ''; if (files.length) void attach(files); }} />
      <span className="fit-mode"><Dropdown labelOnlyTip locked={waiting ? '일하는 중에는 바꿀 수 없습니다' : undefined} label="권한 모드" className="chat-mode" value={mode}
        options={modes.map(item => ({ value: item, label: permissionLabel(item, agent), icon: modeIcons[item] ?? 'tune', color: permissionModeColor(item) }))} onChange={next => pick({ mode: next })} /></span>
      <span className="drag-space" />
      {who(command)}
      {effortOptions.length > 0 && <span className="effort-wrap"><Dropdown labelOnlyTip locked={waiting ? '일하는 중에는 바꿀 수 없습니다' : undefined} label="Effort" className={`chat-effort effort-${level}`} value={effort} placeholder="Effort"
        options={effortOptions.map(item => ({ value: item, label: effortLabel(item), ...effortStyle[effortLevel(item)] }))} onChange={next => pick({ effort: next })} /><EffortSparks level={level} /></span>}
      {running && schedRunnable
        ? <button type="button" className="chat-send stop" title="중단 (Esc)" aria-label="요청 중단" disabled={stopping} onClick={() => void stop()}><Icon name="stop" size={16} /></button>
        : <button type="button" className="chat-send" aria-label="보내기" title="보내기 (Enter)" disabled={(!text.trim() && !images.length) || waiting || locked} onClick={() => void send()}><Icon name="arrowUp" size={16} /></button>}
    </div>
  </div>;
}

// The question and its options as a card, with the composer under it. Only the report page answers a run: nothing else in the scheduler takes an answer.
export function DecisionBar({ command, run, commands, fillId, autoFocus }: { command: Command; run: Run; commands: Command[]; fillId?: string; autoFocus?: boolean }) {
  const [busy, setBusy] = useState(false), [cache, setCache] = useState<ClaudeCache | null>(null), cacheSettings = useContext(SchedCacheSettings);
  const result = run.result!;
  const options = result.options ?? [], actions = result.actions ?? [];
  const canWrite = schedDecidable && command.kind === 'chat' && Boolean(run.chat);
  // The chat's cache timer, read once per run (the run is over, so nothing moves it; the chip counts down by itself).
  useEffect(() => {
    setCache(null);
    if (!schedDecidable || !cacheSettings.timer) return;
    let alive = true;
    void chatCacheOf(command, run).then(value => { if (alive) setCache(value); });
    return () => { alive = false; };
  }, [command.id, command.kind, run.id, run.chat, cacheSettings.timer]);
  const decide = async (input: { option?: number; dismiss?: boolean }) => {
    setBusy(true);
    try {
      const closes = input.dismiss || (input.option !== undefined && options[input.option]?.dismiss);
      if (!closes && !await confirmColdCache(command, run, cacheSettings)) return;
      await schedCall('sched/decide', { id: command.id, runId: run.id, ...input }); } catch (cause) { schedReport(cause); } finally { setBusy(false); }
  };
  // An action of the first form: a Command runs at a press; a script or a prompt the AI wrote is shown first, since nobody has read it yet.
  const act = async (index: number, action: RunAction) => {
    if (!action.commandId && !await askConfirm(action.label, action.shell ? `이 스크립트를 한 번 실행합니다.\n\n${action.shell}` : `새 AI 채팅에 이 프롬프트를 보냅니다.\n\n${action.prompt}`, '실행')) return;
    setBusy(true);
    try { await schedCall('sched/act', { id: command.id, runId: run.id, index }); } catch (cause) { schedReport(cause); } finally { setBusy(false); }
  };
  return <div className="sched-decide">
    <div className="sched-decide-card">
      <div className="sched-decide-head">
        <p className="sched-decide-ask"><Icon name="alert" size={15} /><span>{askOf(run) || '어떻게 할까요?'}</span></p>
        {cache && <CacheTimer cache={cache} working={false} warn={cacheSettings.warn} />}
      </div>
      {schedDecidable && <div className="sched-decide-options">
        {options.map((option, index) => <button key={option.label} type="button" className={`set-btn${index === 0 && option.recommended ? ' primary' : ''}`} disabled={busy} title={option.dismiss ? '아무것도 실행하지 않고 닫습니다' : option.reply || option.label}
          onClick={() => void decide({ option: index })}>{option.label}{index === 0 && option.recommended && <small>추천</small>}</button>)}
        {schedActable && actions.map((action, index) => {
          const target = action.commandId ? commands.find(item => item.id === action.commandId) : null;
          return <button key={`a${index}`} type="button" className="set-btn" disabled={busy || (Boolean(action.commandId) && !target)} title={target ? `${target.name} 실행` : action.shell ? '스크립트 한 번 실행' : 'AI 채팅으로 한 번 실행'} onClick={() => void act(index, action)}>
            <Icon name={ACTION_ICON(action)} size={12} />{action.label}
          </button>;
        })}
        {!options.some(option => option.dismiss) && <button type="button" className="set-btn sched-decide-skip" disabled={busy} title="아무것도 실행하지 않고 닫습니다" onClick={() => void decide({ dismiss: true })}>넘기기</button>}
      </div>}
    </div>
    {canWrite && <RunComposer command={command} run={run} fillId={fillId} placeholder="다르게 하라고 하기" autoFocus={autoFocus} locked={busy} />}
  </div>;
}

// ---- the report page ----
// The marks that attach files (server artifacts.js) are for the scheduler, not the reader: the files show above the answer.
const readable = (text: string) => text.replace(/^[^\S\n]*ADE_ARTIFACT:.*(?:\n|$)/gm, '').trim();
// One run of the thread: its summary, its files (the first one open), and its answer, drawn as a chat draws a reply.
function ReportPart({ command, run }: { command: Command; run: Run }) {
  const [output, setOutput] = useState<string | null>(null), [error, setError] = useState('');
  const running = run.status === 'running';
  const load = useCallback(() => api<{ run: Run; output: string }>('sched/run-log', { id: command.id, runId: run.id }).then(value => { setOutput(readable(value.output)); setError(''); }, cause => setError(errorText(cause))), [command.id, run.id]);
  useEffect(() => { void load(); }, [load, run.status]);
  useEffect(() => { if (!running) return; const timer = setInterval(() => void load(), 1500); return () => clearInterval(timer); }, [running, load]);
  // An answer that opens with its own summary says it once: the summary box is for what the answer does not start with.
  const flat = (value: string) => value.replace(/[\s*_`#>-]+/g, ''), summary = run.result?.summary ?? '';
  const repeated = Boolean(summary && output && flat(output).startsWith(flat(summary)));
  return <div className="sched-report-part">
    {summary && !repeated && <p className="sched-report-summary">{summary}</p>}
    {run.error && run.error !== run.result?.title && <p className="sched-log-note" data-tone="fail">{run.error}</p>}
    <Artifacts command={command} run={run} openFirst />
    {error ? <p className="setting-note orch-set-error">{error}</p>
      : output === null ? <p className="sched-empty">불러오는 중…</p>
      : !output.trim() ? null
      : <>
        <div className="sched-report-answer"><Markdown text={output} assistantReply /></div>
        {!running && <div className="chat-msg-actions"><IconButton icon="copy" label="응답 복사" size={13} onClick={() => copyText(output)} /></div>}
      </>}
  </div>;
}

// The chat's own text size and column width (ChatPane's chatWidths), so a report reads like the chat it came from.
const CHAT_WIDTHS: Record<Settings['chatWidth'], string> = { narrow: '680px', default: '780px', wide: '1000px', full: '100%' };
// The composer's pickers read the chat's own settings (which modes it lists, its keys), so a request is written the way the chat window writes one.
export type ReportSettings = SurfaceSettings & Pick<Settings, 'chatFontSize' | 'chatWidth'> & Partial<Pick<Settings, 'chatModesOff' | 'claudeSimpleModes' | 'codexSimpleModes' | 'chatKeys' | 'chatSendKey'>>;
export const ReportSettingsContext = createContext<ReportSettings>({ interactiveUi: true, chatFileChipLabel: 'path', chatFontSize: 13, chatWidth: 'default' });

export function ReportView({ state, commandId, runId, onSelect, settings }: { state: SchedState; commandId: string; runId: string; onSelect(id: string): void; settings: ReportSettings }) {
  const flat = flattenCommands(state.commands), command = flat.find(item => item.command.id === commandId)?.command ?? null;
  const [runs, setRuns] = useState<Run[] | null>(null), [error, setError] = useState('');
  const load = useCallback(() => api<{ runs: Run[] }>('sched/runs', { id: commandId, limit: 200 }).then(value => { setRuns(value.runs); setError(''); }, cause => setError(errorText(cause))), [commandId]);
  useEffect(() => { setRuns(null); void load(); }, [load]);
  useRunChanges(useCallback((id: string) => { if (!id || id === commandId) void load(); }, [commandId, load]));
  // The page is one conversation: back from the run opened to the run that began it (each run a decision went on with names where it came
  // `from`), then forward through every run a decision led to. Opening a later question still shows what came before it.
  let root = runs?.find(item => item.id === runId);
  for (let hops = 0; root?.from && hops < 20; hops++) { const before = runs?.find(item => item.id === root!.from); if (!before || before.decided?.runId !== root.id) break; root = before; }
  const chain: Run[] = [];
  for (let at = root; at && chain.length < 40; at = at.decided?.runId ? runs?.find(item => item.id === at!.decided!.runId) : undefined) chain.push(at);
  const first = chain[0], last = chain.at(-1);
  const leave = useCallback(() => onSelect(cameFrom.get(reportId(commandId, runId)) ?? ''), [onSelect, commandId, runId]);
  const seen = useRef('');
  useEffect(() => { for (const run of chain) if (isUnseen(run) && !run.seen && seen.current !== run.id) { seen.current = run.id; markSeen(commandId, run.id); } });
  // A conversation opens at its last run (what the dock asks about), and stays there while the answers above it load and grow, until the person
  // scrolls; when an answer starts the next run, the thread moves to it.
  const thread = useRef<HTMLDivElement>(null), shown = useRef(0), held = useRef(false);
  useEffect(() => {
    const box = thread.current, inner = box?.firstElementChild;
    if (!box || !inner) return;
    const toLast = (behavior: ScrollBehavior) => box.querySelector('.sched-report-section:last-of-type')?.scrollIntoView({ block: 'start', behavior });
    if (chain.length > 1 && chain.length !== shown.current) { held.current = true; toLast(shown.current ? 'smooth' : 'auto'); }
    shown.current = chain.length;
    const release = () => { held.current = false; };
    const watch = new ResizeObserver(() => { if (held.current) toLast('auto'); });
    watch.observe(inner);
    box.addEventListener('wheel', release, { passive: true }); box.addEventListener('touchmove', release, { passive: true }); box.addEventListener('keydown', release);
    return () => { watch.disconnect(); box.removeEventListener('wheel', release); box.removeEventListener('touchmove', release); box.removeEventListener('keydown', release); };
  }, [chain.length]);
  // Esc goes back, as it closes a panel elsewhere: not while a dialog or a picture is open, and not from another mode (this screen stays mounted).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !thread.current?.offsetParent || document.querySelector('.quick-backdrop, dialog[open], .image-viewer, .lightbox')) return;
      event.preventDefault(); leave();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [leave]);
  const mobile = useMobile(), [stopping, setStopping] = useState(false);
  const back = <IconButton icon="arrowLeft" label="뒤로" onClick={leave} />;
  const page = (title: string, body?: ReactNode) => <div className="sched-report"><header className="sched-report-head">{back}{title && <span className="sched-report-title"><h2>{title}</h2></span>}</header>{body && <div className="sched-report-scroll"><div className="sched-report-thread">{body}</div></div>}</div>;
  if (!command) return page('Command를 찾을 수 없습니다');
  if (error) return page('', <p className="setting-note orch-set-error">{error}</p>);
  if (!runs) return page('', <p className="sched-empty">불러오는 중…</p>);
  if (!first || !last) return page('기록이 없습니다', <p className="sched-empty">보관 기간이 지나 지워졌을 수 있습니다.</p>);
  const commands = flat.map(item => item.command);
  const fillId = `sched-report:${commandId}:${first.id}`;
  const running = last.status === 'running', asking = isUnseen(last);
  // The conversation can go on from its last run even when nothing is asked (server executor.js decide).
  const canGoOn = schedDecidable && !running && !asking && command.kind === 'chat' && Boolean(last.chat) && !last.decided?.runId;
  const lead = last.result?.title ? last : first;
  const stop = async () => { setStopping(true); try { await schedCall('sched/stop', { id: command.id, runId: last.id }); } catch (cause) { schedReport(cause); } finally { setStopping(false); } };
  return <div className="sched-report" style={{ '--chat-font': `${settings.chatFontSize}px`, '--chat-width': CHAT_WIDTHS[settings.chatWidth] } as CSSProperties}>
    <header className="sched-report-head">
      {back}
      <span className="sched-report-title">
        <h2>{lead.result?.title || askOf(lead) || command.name}</h2>
        <small><RunChip run={last} /><span><button type="button" className="sched-link" onClick={() => onSelect(command.id)}>{command.name}</button>{`, ${when(lead.startedAt)}${lead.endedAt ? `, ${took(lead.endedAt - lead.startedAt)}` : ''}`}</span></small>
      </span>
      {last.chat && <button type="button" className="set-btn sched-report-open" aria-label="대화 열기" onClick={() => dispatchEvent(new CustomEvent('ade:sched-open-chat', { detail: { ...last.chat, agent: command.chat?.agent, cwd: command.chat?.folder || last.chat!.root } }))}><Icon name="chat" size={13} /><span className="sched-report-open-label">대화 열기</span></button>}
    </header>
    <div className="sched-report-scroll" ref={thread}>
      <div className="sched-report-thread">
        {chain.map((run, index) => {
          const asked = index > 0 ? chain[index - 1].decided : undefined;
          return <section key={run.id} className="sched-report-section">
            {/* What the person answered, as their message in the chat; then what the run it started reports. */}
            {index > 0 && <div className="chat-msg user"><div className="chat-bubble">{asked?.text || asked?.label || (asked?.images ? '' : '요청')}</div>{asked?.images ? <small className="chat-images"><Icon name="image" size={11} />이미지 {asked.images}장</small> : null}</div>}
            {index > 0 && run.status !== 'running' && <p className="sched-report-step"><RunChip run={run} />{run.result?.title && <span>{run.result.title}</span>}</p>}
            <RunSurface run={run} settings={settings} sendTo={fillId}><ReportPart command={command} run={run} /></RunSurface>
          </section>;
        })}
        {last.decided && !last.decided.runId && <p className="sched-report-end"><Icon name="check" size={13} />{last.decided.label ? `"${last.decided.label}"` : '넘기기'}를 골라 닫았습니다.</p>}
      </div>
    </div>
    {(asking || running || canGoOn) && <div className="sched-report-dock">
      {asking ? <DecisionBar command={command} run={last} commands={commands} fillId={fillId} autoFocus={!mobile} />
        // A request that runs keeps the composer, folded to its one line, until it ends (nothing can be added to it meanwhile).
        : command.kind === 'chat' && schedDecidable && (running || canGoOn) ? <RunComposer command={command} run={last} fillId={fillId} placeholder="이어서 요청하기" autoFocus={!mobile} running={running} />
        : running ? <div className="sched-report-working">
          <i className="sched-dot" data-tone="work" /><span>AI 에이전트가 일하는 중…</span>
          {schedRunnable && <button type="button" className="set-btn" disabled={stopping} onClick={() => void stop()}><Icon name="stop" size={12} />중단</button>}
        </div>
        : null}
    </div>}
  </div>;
}
