import { createPortal } from 'react-dom';
import { createContext, memo, useCallback, useContext, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type TouchEvent as ReactTouchEvent } from 'react';
import { api, basename, isRetiredAgent, type Leaf } from './api';
import { SuggestCard } from './orchestration/SuggestCard';
import { DiffView, usageHue, type DiffLayoutChoice, type McpTrust, type Settings } from './Editor';
import { agentSettingsHere } from './AgentDefaults';
import { saveSettingsHere } from './remote-settings';
import { addTrust } from './mcp-trust';
import { listRoom, placeDonePop } from './popover-place';
import { chatDarkVars, themeById } from './themes';
import { placeAbove, UsageRows, usageHueStyle, useUsage } from './Usage';
import { ImageGallery, ImageThumbnail } from './ImageGallery';
import { useMediaMenu } from './media-menu';
import { ToolMediaView } from './ChatMedia';
import { toolMedia } from './tool-media';
import type { ChatMediaSpec } from './chat-media';
import { parseRoleResult, roleBrief, roleMedia, roleResultPreview, type RoleResult } from './role-result';
import { Icon, type IconName, IconButton, SettingGlyph, SplitButton } from './Icon';
import { QuestionCard, QuestionList, usePlayedEntrance } from './QuestionCard';
import { HandoffLineContext, HandoffWaitCard } from './HandoffWaitCard';
import { ImageGenCard } from './ImageGenCard';
import { ChatStatusLine, type OrchStatusParts } from './ChatStatus';
import { hudSaid, lastSaid, type OrchLast } from './chat-last';
import { tokenWeight, useUsageShare } from './use-usage-share';
import { ChatStatsModal } from './ChatStats';
import { McpCard } from './McpCard';
import { BtwCard, UsageCard } from './ChatCards';
import { CacheTimer } from './CacheTimer';
import { cacheSendWarning, cacheSendWarningText } from './claude-cache-warning';
import { authSendWarning, authSendWarningText, warningWords } from './claude-auth-warning';
import { Hint } from './Hint';
import { josa } from './scheduler/josa';
import { edgeHaptic, haptic } from './haptic';
import { PanelResizer, panelWidthStyle, useEdgeResize } from './PanelResizer';
import { handoffLabel, PlanFlowCard, PlanFlowControls, PlanHandoffModal } from './PlanFlow';
import { hintCandidates } from './tips';
import { useTipNotice } from './use-notice';
import { CodeBlock, inline, LiveMarkdown, Markdown } from './Markdown';
import { ChatUiContext } from './UiFrame';
import { useChatUi } from './ChatSurface';
import { useReadMap } from './orchestration/report-read';
import { OPEN_REPORT_EVENT, reportLink, useBoardTick, useOrchOn } from './orchestration/store';
import { beginUiSend, releaseUiSends, syncUiSends, UI_SEND_GRACE_MS } from './ui-sent';
import { Collapse, useHeightMorph } from './Collapse';
import { ShellCard } from './ShellCard';
import { isShellDraft, parseShellInput, shellBang, shownDraft } from './chat-shell';
import { FileIcon } from './FileIcon';
import { caretEdges } from './caret-lines';
import { modeIcons as MODE_ICONS, type BlockedAction, agentsOf, keepAgents, isAgentTool, roleTool, planSections, type AgentStatus, type SubAgent, autoDenial, chatKey, processGroups, toolRuns, isStub, prependPage, type ProcessGroup, type ToolRun, ro, withSettingChange, hasStarted, pickGreeting, comboOf, showCombo, compact, contextEnds, contextGauge, contextPendingText, contextPercent, contextReported, contextWindow, acpSettingName, effortLabel, effortLevel, effortStyle, efforts, emptyView, enqueueSendNow, fromReplay, acpModelGroups, displayCost, displayModel, isChatSlashCommand, isAcpEffort, isAcpMax, isAcpSwitch, lastIndexWhere, maxOffValue, maxOnValue, maxSelected, modelProvider, modelAppearance, modelQuickDefaults, modelQuickRows, modelRows, modelOnMenu, modelValue, parseChatSlashCommand, permissionLabel, permissionModeColor, reduce, shortModel, dollars, duration, briefDuration,toolLabel, toolSummary, toolInputFields, awaitingTools, webSearchResult, lineChanges, relativePath, mcpTool, artifactsOf, turnsOf, turnAllowsMessageActions, turnDoneParts, turnTokenRows, type TurnDone, type Tokens, type Approval, type AssistantItem, type ToolResultValue, type Block, type CatalogModel, type ChatState, type ChatView, type Item, type SettingsChange, type Tone, type UsageSnap, planFile, planVerdict, approvalAgents, isHandoffWait, isRoleWork, roleWorkSide, handoffArgs, isImageMaker, type ChatSide, shownModes, planApprovals, baseCatalog, type PlanHandoff } from './chat-model';
import { ChatArtifacts, useTurnArtifacts } from './ChatArtifacts';
import { dropMarks, hasMarks } from './chat-artifact-marks';
import { dropOptimistic, mergeOptimistic, optimisticKeys, optimisticPatch, optimisticSettled, withOptimistic, type Optimistic } from './chat-optimistic';
import { copyText, toastAttached } from './toast';
import { MAX_CHAT_IMAGES, REMOTE_IMAGE_BYTES, prepareChatImage, chatThumbnail, type ChatImageData, type ChatImageOriginal } from './image-fit';
import { originalOf, rememberOriginal } from './sent-originals';
import { sizeLabel } from './remote-media';
import { UserMessageBubble } from './user-message-bubble';
import { Dropdown, Modal, ModelLabel } from './views';
import { useHiddenAgents } from './installed-agents';
import { clearChatDevDraft, loadChatDevDraft, saveChatDevDraft } from './chat-dev-draft';
import { saveFollowQueue, takeFollowQueue } from './chat-follow-queue';
import type { QuickItem } from './QuickInput';
import { busAgentName, busPreview, noticeLabel, noticeLines, noticePreview, parseAdeNotice, parseBusMessages, type BusMessage, type NoticeTone } from './bus-message';
import { filePaths } from './upload';
import { focusEnd, useChatPasteFocus, useChatPasteRefs, useChatSendTarget } from './chat-send-ui';
import { joinPath, mention as formatMention, pastedTextFile } from './chat-send';
import { isMobile, noKeyboard, useMobile } from './mobile';
import { PaneQuickBar } from './scheduler/QuickRun';
import { FilePlanDialog, FileRewindRow, rewindChanges, TurnChangesCard, turnChangesIn, TurnFilesContext } from './TurnChanges';
import { cached, cachedCall, can, dataSaver, isRemote, readOnly, remoteClient, remoteReadClipboard, onRemoteImage } from './transport';
import { chatImageFile, clipImageFromApp, clipImageFromBrowser } from './clipboard-image';
import { LAZY_HEAD, LazyMore, useLazyOutput, type LazyFetch, type LazyOutput } from './lazy-output';
import { createLazyAhead, whenSeen, type LazyAhead } from './lazy-ahead';
import { setupActivity, useChatWorktree, WorktreeSetupCard, type SetupChoice, type StartWorktreeMerge, type WorktreeMergeRequest } from './ChatWorktree';
import { clearWorktreeQuestion, worktreeOf } from './chat-worktree';
import { askedAnswers, handoffVerifiedLine, handoffWaits, type HandoffWait, isAcpAgent, isTodoTool, todoLine, workLine, compactLabel, idleCompactNote, type IdleCompactInfo } from './chat-model';
import { costPart, costSplit, type CostKind } from './cost-split';
import { CardKey, GuideTextView, useCardBinding, useCardLabels, useKeyName, usePaneKeys, type CardActions, type CardKeyBinding, type CardKeyLabels } from './ChatKeys';
import { ChatFind } from './ChatFind';
import { lastAnswer, lastCode, turnJumpTarget, type ThreadAction } from './chat-keys';
import { slashMenu, loadRecentSlash, recordSlashUse, hangulToKeys } from './chat-slash';
import { composerPlaceholder, HINTS, heldSteerLabel, idleCompactOffer, sendQueueLabel, steerLabel, touchSteerLabel } from './chat-hints';
import { toast } from './toast';
import type { MutableRefObject } from 'react';
import type { ChatAgent } from './api';
import './chat-retired.css';
import { LimitWaitCard } from './ChatLimitWait';
import { WorkCard, WorkStrip } from './ChatWork';
import { withReply } from './chat-reply';
import { ChatQuote, threadSelection } from './ChatQuote';
import { ReplyBar, useReplyEscape } from './ChatReply';
import { ArtifactLink, ExternalLink } from './ExternalLink';

// What the workspace gives a chat pane. `subscribe` delivers this chat's websocket messages (`chat/event`, `chat/state`) and
// `reconnect` after the socket came back, which makes the pane ask the server for what it missed.
export type ChatCtx = {
  call<T = any>(action: string, input?: object): Promise<T>;
  subscribe(id: string, handler: (message: any) => void): () => void;
  recordActivity?(kind: 'chat' | 'terminal', id: string): void;
  settings: Settings; root: string; projectId: string;
  worktreeMerge?: WorktreeMergeRequest | null; dismissWorktreeMerge?(id: string): void;
  startWorktreeMerge?: StartWorktreeMerge; isWorktreeMerging?(id: string): boolean; keepChatAfterMerge?(id: string): void;
  onState(id: string, state: ChatState): void; onTitle(id: string, title: string): void; onClose(id: string): void; onOpenSettings(tab?: ChatAgent | 'accounts'): void;
  pick(title: string, items: QuickItem[]): Promise<string | null>; fail(cause: unknown): void;
  // Branch: opens a copy of chat `id` up to one assistant message as a new tab.
  branchChat(id: string, uuid: string, cwd?: string): Promise<void>;
  // Continue this conversation in a terminal (`claude --resume`); the server refuses unless the chat is idle.
  toTerminal(id: string, fresh: boolean): void;
  // Is this chat already in a tab? (the resume list marks it; picking it switches to that tab)
  isOpen(id: string): boolean;
  resumeChat(id: string, agent: ChatAgent, from?: string): Promise<void>;
  // Continue a conversation made in a CLI as a chat tab.
  importCliChat(sessionId: string, from?: string, agent?: ChatAgent): Promise<void>;
  // Start screen only: replace this pane with an empty chat of another provider (forget = drop the stored empty chat).
  switchAgent(id: string, agent: ChatAgent, forget: boolean): Promise<boolean>;
  // The chat goes on with an account of another tool (여러 계정 돌려쓰기, server chat-cross.js): whoever keeps this pane's leaf notes its tool.
  onAgent?(id: string, agent: ChatAgent): void;
  // A new chat of another provider beside this pane (the notice of a chat whose provider is no longer supported).
  newChat(anchorId: string, agent: ChatAgent): void;
  onSettingsChange(settings: Settings): void;
};
// `embed`: the pane is part of another screen instead of a tab (the orchestration mode, docs/ORCHESTRATOR.md). 'orchestrator': the user talks to the
// orchestrator here, every turn in full; the tab's own tools (split, close, terminal) are not offered. 'reader': a runner's conversation, read in a
// drawer of that screen: the whole of it, and nothing to type into (a runner that ended or let go, or a user who may not send). 'runner': a runner's
// conversation with its composer, in the drawer of that screen (`runnerName` names it in the placeholder). 'issue': the conversation of an issue in the
// scheduler, with its composer (the person goes on talking to the AI that worked on the issue). 'side': a side chat, beside the chat it is about (SideChat.tsx).
// `dockTop`: what the embedding screen puts right above the composer (the orchestration mode's "확인 필요" cards).
type Props = { leaf: Leaf; focused: boolean; zoomed: boolean; visible: boolean; ctx: ChatCtx; onFocus(id: string): void; onZoom(id: string): void; onSplit(id: string, direction: 'row' | 'column'): void; embed?: 'orchestrator' | 'runner' | 'reader' | 'issue' | 'side'; runnerName?: string; dockTop?: ReactNode; orchDock?: OrchDock; side?: SideControl; quote?: string; onQuoted?(): void };
// `side`: the side chats of this pane's chat (of the chat beside it, in a side chat): whether they show, whether one that does not show waits for an answer, showing or hiding them, showing one of them, and asking
// in a new one about the words picked here. `quote`: such words, for the next message of a side chat; `onQuoted` hears that the pane took them.
export type SideControl = { open: boolean; waiting: boolean; toggle(): void; openAt(id: string): void; ask(quote?: string): void };
// Commands that make no sense in a side chat: it only reads, and its list is its own pane's.
const NOT_IN_SIDE = new Set(['resume', 'clear', 'permissions', 'btw', 'chrome']);
// `orchDock` (the orchestrator only, 7차 시안 입력 영역): its chips on the status line, the topic the screen shows (named in the placeholder), and what
// the screen hears: each message sent (the receipt line) and the conversation's last message (the one line that opens the conversation).
export type { OrchLast } from './chat-last';
export type OrchDock = { status: OrchStatusParts; topic?: string; onSent?(text: string): void; onLast?(last: OrchLast | null): void };
type Attachment = ChatImageData & { reduced?: boolean; original?: ChatImageOriginal; sendOriginal?: boolean };
const attachedImage = (image: Attachment) => (image.sendOriginal && image.original?.image) || image;
// The remote-access plugin limits the whole chat/send request, including base64 images and previews.
const REMOTE_CHAT_SEND_CHARS = 24 * 1024 * 1024;

export function AttachmentStrip({ images, onOpen, onRemove, onToggleOriginal, canUploadFile }: {
  images: Pick<Attachment, 'url' | 'reduced' | 'original' | 'sendOriginal'>[];
  onOpen?(url: string): void; onRemove(index: number): void; onToggleOriginal?(index: number): void; canUploadFile?: boolean;
}) {
  const media = useMediaMenu();
  return <ImageGallery separate><div className="chat-attachments">{images.map((image, index) => {
    const { original, sendOriginal } = image;
    const url = (sendOriginal && original?.image?.url) || image.url;
    const alt = `첨부 이미지 ${index + 1}`;
    const label = sendOriginal ? '원본' : image.reduced ? '줄임' : '';
    const choice = original && (original.image
      ? <button type="button" className="image-modal-original" onClick={() => onToggleOriginal?.(index)}>
          {sendOriginal ? '줄인 이미지로 첨부' : `원본으로 첨부 (${sizeLabel(original.bytes)})`}
        </button>
      : <span className="image-modal-original chat-image-limit">
          원본 {sizeLabel(original.bytes)}, 이미지 첨부는 장당 5MB까지
          {canUploadFile && <><br />{isRemote && '8MB 이하는 '}+ 메뉴의 파일로 원본 첨부</>}
        </span>);
    return <span key={index}>
      <ImageThumbnail photo={{ src: url, alt, original: choice }} className="chat-attachment-open" title="크게 보기" aria-label={`${alt}${label ? ` (${label})` : ''} 크게 보기`} onClick={onOpen && (() => onOpen(url))} onContextMenu={media.open(url, 'image')}>
        <img src={url} alt={alt} />
        {label && <small className="chat-reduced" aria-hidden="true">{label}</small>}
      </ImageThumbnail>
      <button type="button" className="chat-attachment-remove" aria-label="첨부 제거" onClick={() => onRemove(index)}><Icon name="x" size={11} /></button>
    </span>;
  })}{media.menu}</div></ImageGallery>;
}
type CommandInfo = { name: string; description: string; hint?: string };

const PROVIDER_LABELS = { claude: 'Claude', codex: 'Codex', grok: 'Grok Build' } as const;
const MODES = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
// An orchestrator runs only in the automatic mode or Bypass (the server enforces it too, chat.js ORCHESTRATOR_MODES).
const ORCHESTRATOR_MODES = ['auto', 'bypassPermissions'];
// Codex's sandbox is its own setting, apart from the approval mode: null follows the mode. Workspace-write has a network switch, shown as its own entry.
const sandboxOptions = [
  { value: 'follow', label: '권한 모드에 따름', icon: 'security', hint: '기본, 편집 허용, 자동은 작업 폴더 쓰기, Bypass는 전체 접근, 계획은 읽기 전용' },
  { value: 'read-only', label: '읽기 전용', icon: 'visibility', color: 'var(--sandbox-read-only)', hint: '파일을 읽기만 합니다' },
  { value: 'workspace-write', label: '작업 폴더 쓰기', icon: 'edit_note', color: 'var(--sandbox-workspace)', hint: '작업 폴더와 추가 폴더에 쓰고 네트워크는 막습니다' },
  { value: 'workspace-write+network', label: '작업 폴더 쓰기 + 네트워크', icon: 'public', color: 'var(--sandbox-network)', hint: '작업 폴더와 추가 폴더에 쓰고 네트워크를 허용합니다' },
  { value: 'danger-full-access', label: '전체 접근', icon: 'warning', color: 'var(--sandbox-full)', hint: '샌드박스 없이 모든 파일과 네트워크에 접근합니다' }
];
const sandboxKey = (sandbox?: string | null, network?: boolean) => !sandbox ? 'follow' : sandbox === 'workspace-write' && network ? 'workspace-write+network' : sandbox;
const sandboxFromKey = (key: string): [string | null, boolean] => key === 'follow' ? [null, false] : key === 'workspace-write+network' ? ['workspace-write', true] : [key, false];
// 폰(Android WebView·모바일 브라우저)은 붙여넣은 그림을 `files`가 아니라 `items`에만 담는 일이 있어 둘 다 본다.
const clipboardFiles = (data: DataTransfer | null) => { const files = [...(data?.files ?? [])]; return files.length ? files : [...(data?.items ?? [])].flatMap(item => item.kind === 'file' ? item.getAsFile() ?? [] : []); };
// Shift+Tab goes round the modes the picker lists, Bypass too, in the picker's order.
const nextMode = (modes: string[], mode: string) => modes[(modes.indexOf(mode) + 1) % modes.length];
// A chat state patch that only moves the running turn's counters (the server publishes one several times a second while a turn streams).
const LIVE_KEYS = new Set(['tokens', 'costUsd', 'costSessions', 'apiCostUsd', 'limit']);
const liveTick = (message: any) => message.type === 'chat/state' && message.delta && Object.keys(message.delta).every(key => LIVE_KEYS.has(key));
// What the CLI offers, asked of the local server once per page load (chat/models: alias -> concrete id, plus the CLI's own model list).
// Until it answers (or when the CLI has no list), the three aliases and Fable stand in.
const MORE_MODELS = '__more__';
// The quick menu: one top model per provider (all Cursor-provider models stay), user-pinned models, the current one if missing, then "more models".
function modelOptions(model: string | null, catalog = baseCatalog(), aliases: Record<string, string> = {}, agent: ChatAgent = 'claude', pins: string[] = []) {
  const all = modelRows(catalog, aliases), quick = modelQuickRows(all, agent, pins.map(pin => modelValue(pin, aliases))), current = modelValue(model, aliases), known = all.find(row => row.value === current);
  return [...quick.map(row => ({ value: row.value, label: row.label, ...modelAppearance(`${row.family} ${row.id} ${row.label}`, agent), ...(row.cvp && { tag: 'CVP' }) })),
    ...(current && !quick.some(row => row.value === current) ? [{ value: current, label: known?.label ?? shortModel(model), ...modelAppearance(`${known?.family ?? ''} ${model}`, agent) }] : []),
    { value: MORE_MODELS, label: '더 많은 모델…', icon: 'apps', divider: true }];
}

type SavedChat = { id: string; sessionId?: string; title: string; model: string | null; updatedAt: number; createdAt: number };
type CliChat = { sessionId: string; title: string; updatedAt: number; createdAt?: number; size?: number; model?: string | null; running: boolean; chatId?: string | null };
type ResumeChoice = { kind: 'chat'; id: string } | { kind: 'cli'; sessionId: string };
// One conversation whose words match (server chat-search.js): `id` for a chat ADE keeps, only `sessionId` for a CLI conversation.
type FoundChat = { id?: string; sessionId: string; title: string; createdAt: number; updatedAt: number; model?: string | null; size?: number; by?: 'user' | 'agent'; snippet: string; running?: boolean };
type ResumeEntry = { key: string; title: string; createdAt: number; open: boolean; snippet?: string; by?: 'user' | 'agent'; detail?: string; code: string; running?: boolean; choice: ResumeChoice };
const when = (time: number) => new Date(time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const sizeOf = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
// "이전 대화 불러오기": one list, newest created first. The order is fixed (opening or using a chat does not move it); a chat open in another tab is marked.
// ADE's saved chats and the project's CLI conversations. A CLI conversation that already became a chat is listed once.
const markWords = (text: string, needle: string) => {
  const words = needle.normalize('NFC').replace(/\s+/g, ' '), at = text.toLowerCase().indexOf(words);
  return at < 0 ? text : <>{text.slice(0, at)}<mark>{text.slice(at, at + words.length)}</mark>{text.slice(at + words.length)}</>;
};
function ResumeModal({ agent, exclude, call, isOpen, onPick, onClose }: { agent: ChatAgent; exclude: string; call: ChatCtx['call']; isOpen(id: string): boolean; onPick(choice: ResumeChoice): void; onClose(): void }) {
  const search = useRef<HTMLInputElement>(null), [query, setQuery] = useState('');
  const [saved, setSaved] = useState<SavedChat[] | null>(null), [cli, setCli] = useState<CliChat[] | null>(null), [failed, setFailed] = useState<string | null>(null);
  useEffect(() => { search.current?.focus(); }, []);
  useEffect(() => {
    let live = true;
    setSaved(null); setCli(null); setFailed(null);
    void call<SavedChat[]>('chat/sessions', { agent, exclude }).then(value => { if (live) setSaved(value); }, error => { if (live) { setSaved([]); setFailed(String(error?.message ?? error)); } });
    const supportsCliHistory = agent === 'claude' || agent === 'codex';
    void (supportsCliHistory ? call<CliChat[]>('chat/cli-sessions', { agent, id: exclude }) : Promise.resolve<CliChat[]>([])).then(value => { if (live) setCli(value); }, error => { if (live) { setCli([]); setFailed(String(error?.message ?? error)); } });
    return () => { live = false; };
  }, [call, agent, exclude]);
  const chats = saved ?? [], known = new Set(chats.flatMap(chat => chat.sessionId ? [chat.sessionId] : [])), loading = saved === null || cli === null;
  const entries: ResumeEntry[] = [
    ...chats.map(chat => ({ key: `chat:${chat.id}`, title: chat.title, createdAt: chat.createdAt ?? chat.updatedAt, open: isOpen(chat.id), detail: chat.model ? shortModel(chat.model) : undefined, code: (chat.sessionId ?? chat.id).slice(0, 8), choice: { kind: 'chat', id: chat.id } as ResumeChoice })),
    ...(cli ?? []).filter(item => item.chatId !== exclude && !known.has(item.sessionId) && !(item.chatId && chats.some(chat => chat.id === item.chatId)))
      .map(item => ({ key: `cli:${item.sessionId}`, title: item.title, createdAt: item.createdAt ?? item.updatedAt, open: !!item.chatId && isOpen(item.chatId), detail: item.model ? shortModel(item.model) : item.size ? sizeOf(item.size) : undefined, code: item.sessionId.slice(0, 8), running: item.running,
        choice: (item.chatId ? { kind: 'chat', id: item.chatId } : { kind: 'cli', sessionId: item.sessionId }) as ResumeChoice }))
  ].sort((a, b) => b.createdAt - a.createdAt);
  const needle = query.trim().toLowerCase();
  // Titles answer at once; the words of the conversations follow (the server reads the files), and a title already listed only gains its line.
  const deep = needle.length >= 2 && can('chat/search'), [found, setFound] = useState<{ query: string; results: FoundChat[]; partial: boolean } | null>(null);
  useEffect(() => {
    if (!deep) { setFound(null); return; }
    let live = true;
    const timer = setTimeout(() => void call<{ results: FoundChat[]; partial: boolean }>('chat/search', { agent, query: needle, exclude }).then(value => { if (live) setFound({ query: needle, ...value }); }, () => { if (live) setFound({ query: needle, results: [], partial: true }); }), 300);
    return () => { live = false; clearTimeout(timer); };
  }, [call, agent, exclude, needle, deep]);
  const searching = deep && found?.query !== needle, hits = new Map((deep && found?.query === needle ? found.results : []).map(item => [item.id ? `chat:${item.id}` : `cli:${item.sessionId}`, item]));
  const rows = entries.filter(item => !needle || item.title.toLowerCase().includes(needle) || hits.has(item.key)).map(item => { const hit = hits.get(item.key); return hit ? { ...item, snippet: hit.snippet, by: hit.by, running: item.running || hit.running } : item; });
  // A CLI conversation older than the 50 the list holds is still found by its words.
  const listed = new Set(entries.map(item => item.key));
  for (const [key, item] of hits) if (!listed.has(key)) rows.push({ key, title: item.title, createdAt: item.createdAt, open: !!item.id && isOpen(item.id), detail: item.model ? shortModel(item.model) : item.size ? sizeOf(item.size) : undefined, code: item.sessionId.slice(0, 8), snippet: item.snippet, by: item.by, running: item.running, choice: item.id ? { kind: 'chat', id: item.id } : { kind: 'cli', sessionId: item.sessionId } });
  rows.sort((a, b) => b.createdAt - a.createdAt);
  return <Modal className="models-modal resume-modal" labelledBy="resume-title" onClose={onClose}>
    <header><h2 id="resume-title">이전 대화 불러오기</h2><button type="button" className="models-close" aria-label="닫기" onClick={onClose}><Icon name="x" size={16} /></button></header>
    <div className="models-controls">
      <label className="models-search"><Icon name="search" size={15} /><input ref={search} type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="제목과 대화 내용 검색" aria-label="제목과 대화 내용 검색" /></label>
    </div>
    <div className="models-list resume-list" role="listbox" aria-label="이전 대화">
      {rows.map(item => <button type="button" role="option" aria-selected={false} key={item.key} className="resume-row" aria-disabled={item.running || undefined} data-blocked={item.running || undefined} onClick={() => { if (!item.running) onPick(item.choice); }}>
        <span className="resume-name" data-tip-overflow="">{item.title}</span>
        {item.snippet && <span className="resume-snippet"><b>{item.by === 'user' ? '나' : '답변'}</b>{markWords(item.snippet, needle)}</span>}
        <span className="resume-info"><span>{when(item.createdAt)}</span>{item.detail && <span>{item.detail}</span>}{item.open && <span className="resume-badge" data-open="">열려 있음</span>}{item.running && <span className="resume-badge">터미널에서 실행 중</span>}<span className="resume-code">{item.code}</span></span>
      </button>)}
      {loading && <p className="models-empty" role="status">대화를 불러오는 중…</p>}
      {!loading && searching && !rows.length && <p className="models-empty" role="status">대화 내용을 찾는 중…</p>}
      {!loading && !searching && !rows.length && <p className="models-empty">{failed ? `목록을 불러오지 못했습니다: ${failed}` : query ? '검색 결과가 없습니다.' : '이 프로젝트에서 불러올 수 있는 이전 대화가 없습니다.'}</p>}
    </div>
    <footer><span>{rows.length}개 대화{searching ? ', 내용을 찾는 중…' : needle && found?.partial ? ', 오래된 대화는 다 찾지 못했습니다' : ''}</span><span>선택하면 새 탭에서 이어집니다.</span></footer>
  </Modal>;
}

// "더 많은 모델": every model the CLI lists (read fresh on open), newest version first, the current one checked.
function ModelsModal({ current, agent, fallback, aliases, settings, onSettingsChange, onPick, onClose, id, projectId }: { projectId: string; current: string; agent: ChatAgent; fallback: CatalogModel[]; aliases: Record<string, string>; settings: Settings; onSettingsChange: ChatCtx['onSettingsChange']; call: ChatCtx['call']; onPick(value: string): void; onClose(): void; id?: string }) {
  const [catalog, setCatalog] = useState<CatalogModel[] | null>(() => cached<{ catalog?: CatalogModel[] }>('chat/model-catalog', { agent, ...(id ? { id } : {}) })?.catalog ?? null);
  const [party, setParty] = useState(modelProvider(current)?.party ?? 'First Party');
  const panelId = useId(), list = useRef<HTMLDivElement>(null), search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  useEffect(() => { search.current?.focus(); }, []);
  // Read fresh each time the window opens; a remote device shows the list it kept meanwhile and redraws only when the answer changed.
  useEffect(() => { void cachedCall('chat/model-catalog', { projectId, agent, ...(agent === 'codex' ? { refresh: true } : {}), ...(id ? { id } : {}) }, { agent, ...(id ? { id } : {}) }).then((result: any) => setCatalog(previous => result?.catalog === undefined ? [] : previous === result.catalog ? previous : result.catalog), () => setCatalog(previous => previous ?? [])); }, [projectId, agent, id]);
  const rows = useMemo(() => modelRows(catalog?.length ? catalog : fallback, aliases), [catalog, fallback, aliases]);
  const defaultQuick = useMemo(() => new Set(modelQuickDefaults(rows, agent).map(row => row.value)), [rows, agent]);
  // A pin saved before rows carried full ids is an alias (`opus`): it is read, and rewritten on the next toggle, as the id it resolves to.
  const pins = settings.chatModelPins[agent] ?? [];
  const pinned = useMemo(() => new Set(pins.map(pin => modelValue(pin, aliases))), [pins, aliases]);
  const togglePin = (value: string, on: boolean) => {
    const list = (settings.chatModelPins[agent] ?? []).map(pin => modelValue(pin, aliases));
    const next = on ? [...list, value] : list.filter(item => item !== value);
    onSettingsChange({ ...settings, chatModelPins: { ...settings.chatModelPins, [agent]: [...new Set(next)] } });
  };
  const groups = isAcpAgent(agent) ? acpModelGroups(rows, party, query) : [{ provider: '', models: rows.filter(row => `${row.label} ${row.id}`.toLowerCase().includes(query.trim().toLowerCase())) }];
  const count = groups.reduce((sum, group) => sum + group.models.length, 0);
  const showingCodexFallback = agent === 'codex' && catalog === null && fallback.length > 0;
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [catalog, party]);
  return <Modal className="models-modal" labelledBy="models-title" onClose={onClose}>
    <header><h2 id="models-title">모델 선택</h2><button type="button" className="models-close" aria-label="닫기" onClick={onClose}><Icon name="x" size={16} /></button></header>
    <div className="models-controls">
    {isAcpAgent(agent) && <div className="ai-tabs models-tabs" role="tablist" aria-label="모델 분류">
      {['First Party', 'Third Party'].map((name, index) => <button type="button" key={name} id={`${panelId}-tab-${index}`} role="tab" aria-selected={party === name} aria-controls={panelId} tabIndex={party === name ? 0 : -1}
        onClick={() => setParty(name)} onKeyDown={event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index; setParty(['First Party', 'Third Party'][next]); document.getElementById(`${panelId}-tab-${next}`)?.focus(); } }}>{name}</button>)}
    </div>}
    <label className="models-search"><Icon name="search" size={15} /><input ref={search} type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="모델 또는 Provider 검색" aria-label="모델 또는 Provider 검색" /></label>
    </div>
    <div ref={list} className="models-list" id={panelId} role={isAcpAgent(agent) ? 'tabpanel' : 'listbox'} aria-label="모델" aria-labelledby={isAcpAgent(agent) ? `${panelId}-tab-${party === 'First Party' ? 0 : 1}` : undefined}>
      {groups.map(group => <div className="models-section" key={group.provider} role={isAcpAgent(agent) ? 'listbox' : undefined} aria-label={group.provider || undefined}>
        {group.provider && <h3 className="models-group"><span>{group.provider}</span><small>{group.models.length}</small></h3>}
        {group.models.map(row => {
          const inQuick = defaultQuick.has(row.value) || pinned.has(row.value);
          return <button type="button" role="option" key={row.value} className="models-row" aria-selected={current === row.value} title={row.id} onClick={() => onPick(row.value)}>
            <span className="models-check" aria-hidden="true">{current === row.value && <Icon name="check" size={14} />}</span>
            <span className="models-name" style={{ color: modelAppearance(`${row.family} ${row.id} ${row.label}`, agent).color }}><ModelLabel text={row.label} />{row.cvp && <small className="cvp-tag" title="Cyber Verification Program 대상 모델 (Mythos가 열린 계정 기준 추정)">CVP</small>}</span>
            {!isAcpAgent(agent) && <span className="models-id">{row.id}{row.oneM ? '[1m]' : ''}</span>}
            <label className="models-pin" title={defaultQuick.has(row.value) ? '기본으로 고정된 모델' : '빠른 메뉴에 표시'} onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}>
              <input type="checkbox" role="switch" aria-label={`${row.label} 빠른 메뉴에 표시`} checked={inQuick} disabled={defaultQuick.has(row.value)} onChange={event => togglePin(row.value, event.target.checked)} />
            </label>
          </button>;
        })}
      </div>)}
      {!count && <p className="models-empty">{query ? '검색 결과가 없습니다.' : catalog === null ? '모델을 불러오는 중…' : '사용할 수 있는 모델이 없습니다.'}</p>}
    </div>
    <footer><span>{count}개 모델</span><span>{catalog?.length || showingCodexFallback ? isAcpAgent(agent) ? '선택하면 이 채팅에 적용됩니다.' : '이 채팅에만 적용됩니다. 새 채팅의 기본 모델은 설정에서 정합니다.' : catalog === null ? '목록 갱신 중…' : '전체 모델 목록을 받지 못해 기본 모델만 표시합니다.'}</span></footer>
  </Modal>;
}
// Handled here instead of being sent: they act on ADE's tab or on the child process. Everything else, custom commands and skills
// included, goes to the provider as typed. /resume opens ADE's saved conversations for this project and provider.
const mergeCommand = (map: Map<string, CommandInfo>, item: CommandInfo) => {
  const prev = map.get(item.name);
  if (!prev) { map.set(item.name, item); return; }
  map.set(item.name, { name: item.name, description: item.description || prev.description, hint: item.hint || prev.hint });
};

const MENU_HIDDEN = new Set(['claude-api']);
const LOCAL: CommandInfo[] = [
  { name: 'resume', description: '이 프로젝트의 이전 Chat 대화를 불러옵니다' },
  { name: 'retry', description: '에이전트 연결이 끊겼을 때 마지막 요청을 같은 세션으로 다시 보냅니다' },
  { name: 'clear', description: '새 대화를 시작합니다 (처음 화면으로 돌아갑니다)' },
  { name: 'model', description: '모델을 바꿉니다', hint: '[모델]' },
  { name: 'effort', description: 'Effort(추론 노력 수준)를 바꿉니다', hint: '[low|medium|high|max]' },
  { name: 'permissions', description: '권한 모드를 바꿉니다', hint: '[default|acceptEdits|plan|auto]' },
  { name: 'autocompact', description: 'Auto Compact 창 크기를 바꿉니다 (응답 중에도 바로 적용)', hint: '[auto|토큰 수]' }, { name: 'idlecompact', description: '캐시가 식기 전에 자동으로 Compact할지 이 채팅만 정합니다 (1시간 캐시)', hint: '[on|off|auto]' }, { name: 'usage', description: '컨텍스트, 비용, 플랜 사용 한도를 카드로 바로 보여 줍니다 (응답 중에도 가능)' }, { name: 'btw', description: '대화에 남기지 않는 곁다리 질문을 합니다 (응답 중에도 가능)', hint: '<질문>' },
  { name: 'rename', description: '이 채팅의 이름을 바꿉니다', hint: '<이름>' }, { name: 'mcp', description: 'MCP 서버를 보고 다시 연결하거나 켜고 끕니다' }, { name: 'tasks', description: '이 채팅의 서브에이전트 작업을 보여 줍니다' },
  { name: 'cost', description: '이 채팅의 비용/토큰을 보여 줍니다' }, { name: 'stats', description: '이 세션의 상세 통계(토큰, 비용, 도구, 컨텍스트 추이)를 봅니다' }, { name: 'status', description: '세션 상태를 보여 줍니다' }, { name: 'help', description: '사용할 수 있는 명령을 보여 줍니다' },
  { name: 'chrome', description: '이 채팅에서 Chrome 연동(브라우저 확장)을 켜고 끕니다', hint: '[on|off]' }, { name: 'config', description: 'ADE 설정을 엽니다' }, { name: 'exit', description: '이 채팅을 닫습니다' }
];
// Shell tools show their command as code (coloured in the shell's language), with the model's one-line description above it on approval cards.
const SHELLS: Record<string, string> = { Bash: 'bash', PowerShell: 'powershell', Monitor: 'shell' };
const TOOL_ICONS: Record<string, string> = { Monitor: 'monitor_heart', CronCreate: 'schedule', CronList: 'schedule', CronDelete: 'schedule', ListAgents: 'groups', NotebookEdit: 'edit_note', TaskStop: 'stop_circle', SendMessage: 'send', Skill: 'bolt', EnterPlanMode: 'assignment', ExitPlanMode: 'assignment', ToolSearch: 'manage_search', EnterWorktree: 'account_tree', ExitWorktree: 'account_tree', AskUserQuestion: 'help', Bash: 'terminal', PowerShell: 'terminal', Read: 'description', Write: 'edit_document', Edit: 'edit', MultiEdit: 'edit', Glob: 'search', Grep: 'search', WebFetch: 'language', WebSearch: 'travel_explore', webSearch: 'travel_explore', Task: 'account_tree', Agent: 'account_tree', TodoWrite: 'checklist', SubagentHandback: 'flag', BashOutput: 'terminal', KillShell: 'stop_circle', LS: 'folder_open', NotebookRead: 'description', Patch: 'edit', imageView: 'image' };
// Cursor names a tool by its title ("Read File", "Web Fetch: https://...", "Grep"), so the common ones are matched by word.
const TITLE_ICONS: [RegExp, string][] = [[/^web ?fetch|^fetch/i, 'language'], [/^web ?search/i, 'travel_explore'], [/^(read|view|open)\b/i, 'description'], [/^(grep|search|find|glob|codebase)/i, 'search'], [/^(list|ls)\b/i, 'folder_open'], [/^(edit|write|create|update|apply|patch)/i, 'edit'], [/^(delete|remove)/i, 'delete'], [/^(todo|plan)/i, 'checklist'], [/^(run|shell|terminal|bash|exec)/i, 'terminal'], [/^image/i, 'image']];
const toolIcon = (name: string) => TOOL_ICONS[name] ?? TITLE_ICONS.find(([re]) => re.test(name))?.[1] ?? (mcpTool(name) ? 'extension' : 'build');
const fileListCache = new Map<string, { files: string[]; at: number }>();
const TURN_PAGE = 30, TURN_REACH = 1200, OLDER_AHEAD_MS = 1000;
// The subagent / background-job drawer floats over the thread. The saved width is the user's choice; a narrow pane only clamps what is drawn.
const DRAWER_DEFAULT = 420, DRAWER_MIN = 280, DRAWER_MAX = 960, DRAWER_FLOOR = 200, DRAWER_GAP = 48;
function clampDrawerWidth(pane: number, wanted: number) {
  const base = Number.isFinite(wanted) ? Math.round(wanted) : DRAWER_DEFAULT;
  const pref = Math.min(DRAWER_MAX, Math.max(DRAWER_FLOOR, base));
  if (!(pane >= DRAWER_FLOOR + DRAWER_GAP)) return pane > 0 ? Math.min(pref, Math.max(DRAWER_FLOOR, pane - 16)) : pref;
  const max = Math.min(DRAWER_MAX, pane - DRAWER_GAP);
  return Math.min(max, Math.max(Math.min(DRAWER_MIN, max), pref));
}

type ChatScrollPosition = { top: number; anchor?: Element; offset: number };

function chatScrollPosition(scroll: HTMLElement, thread: HTMLElement): ChatScrollPosition {
  const top = scroll.scrollTop;
  if (top === 0) return { top, offset: 0 };
  const edge = scroll.getBoundingClientRect().top;
  // Measure the turn wrappers first so content-visibility can still skip the older turns' contents.
  const turn = Array.from(thread.children).find(node => node.getBoundingClientRect().bottom > edge);
  const anchor = (turn?.classList.contains('chat-turn')
    ? Array.from(turn.children).find(node => node.getBoundingClientRect().bottom > edge) : null) ?? turn;
  return { top, anchor, offset: anchor ? anchor.getBoundingClientRect().top - edge : 0 };
}

function restoreChatScroll(scroll: HTMLElement, position: ChatScrollPosition) {
  const { anchor, offset, top } = position;
  let target = top;
  if (anchor && scroll.contains(anchor)) {
    const delta = anchor.getBoundingClientRect().top - scroll.getBoundingClientRect().top - offset;
    target = scroll.scrollTop + delta;
  }
  if (Math.abs(scroll.scrollTop - target) > 1) scroll.scrollTop = target;
}
const chatWidths = { narrow: '680px', default: '780px', wide: '1000px', full: '100%' };
// An MCP tool answers with JSON text on one line: shown indented. Anything else is left as it came.
const prettyResult = (value: string) => { try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' ? JSON.stringify(parsed, null, 2) : value; } catch { return value; } };
const clip = (value: string, max = 6000) => value.length > max ? `${value.slice(0, max)}\n… (${value.length - max}자 생략)` : value;

const SetDiffLayoutContext = createContext<(layout: DiffLayoutChoice) => void>(() => {});
function ChatDiff({ from, to, path, settings, named = false }: { from: string; to: string; path: string; settings: Settings; named?: boolean }) {
  const setLayout = useContext(SetDiffLayoutContext), cwd = useContext(CwdContext);
  const { added, removed } = useMemo(() => lineChanges(from, to), [from, to]);
  // 채팅으로 보내기 from an agent's edit: the file it changed, against the chat's folder.
  const send = useMemo(() => path === 'edit' ? undefined : { file: cwd ? { path: joinPath(cwd, path), base: 'abs' as const } : { path, base: 'project' as const } }, [path, cwd]);
  return <DiffView original={from} modified={to} path={path} settings={settings} onLayoutChange={setLayout} compact minHeight={0} send={send}
    header={<span className="chat-diff-title">{named && <span className="chat-diff-path" title={path}>{relativePath(path, cwd)}</span>}
      <span className="chat-diff-count"><span className="add">+{added}</span><span className="del">−{removed}</span></span></span>} />;
}
// A tool's input as labelled fields (relative paths, readable values); the raw JSON is folded under them for copying or checking.
function ToolInput({ input, cwd }: { input: Record<string, unknown>; cwd: string }) {
  const fields = toolInputFields(input, cwd);
  const raw = <CodeBlock code={clip(JSON.stringify(input, null, 2))} lang="json" />;
  if (!fields.length) return Object.keys(input).length ? raw : null;
  return <div className="chat-tool-input">
    <dl>{fields.map(field => <div key={field.key} data-long={field.long || undefined}><dt>{field.label}</dt><dd className={field.mono ? 'mono' : undefined}>{field.long ? clip(field.value, 1200) : field.value}</dd></div>)}</dl>
    <details className="chat-tool-raw"><summary>입력 원본</summary>{raw}</details>
  </div>;
}
// A tool's output: how many lines it has and a copy button next to its label; a long one starts in a 280px box and "전체 보기" grows it
// (smoothly) to its whole length, "접기" brings it back. Copy takes the full text, even past the 6,000 characters shown.
// prose: text the model wrote (a web search's notes), shown as Markdown in the normal font instead of monospaced output.
function ToolResult({ label, text, isError, prose = false, lines: total, partial = false }: { label: string; text: string; isError: boolean; prose?: boolean; lines?: number; partial?: boolean }) {
  const [full, setFull] = useState(false), [tall, setTall] = useState(false), [pre, capture] = useHeightMorph<HTMLDivElement & HTMLPreElement>();
  const body = text.replace(/\n+$/, ''), lines = total ?? (body ? body.split('\n').length : 0);
  useLayoutEffect(() => { const el = pre.current; if (el && !full) setTall(el.scrollHeight > el.clientHeight + 2); }, [text, full]);
  const toggle = () => { capture(); setFull(value => !value); };
  return <div className={`chat-tool-result ${isError ? 'error' : ''}`}>
    <div className="chat-tool-result-head"><small>{label}{lines > 1 && `, ${lines.toLocaleString()}줄`}</small>
      {body && !partial && <button type="button" className="chat-tool-copy" aria-label="결과 복사" onClick={() => copyText(body)}><Icon name="copy" size={13} />복사</button>}</div>
    {prose ? <div ref={pre} className={`chat-tool-prose${full ? ' full' : ''}`}><Markdown text={clip(body)} /></div>
      : <pre ref={pre} className={full ? 'full' : undefined}>{clip(body) || '(출력 없음)'}</pre>}
    {(tall || full) && !partial && <button type="button" className="chat-command-more" onClick={toggle}>{full ? '접기' : '전체 보기'}</button>}
  </div>;
}
// A text tool's output the remote page got without its text (the server's lazy-output.js): the card's first step shows the head, "더 보기" the rest.
function LazyToolResult({ lazy, out }: { lazy: { size: number; lines: number }; out: LazyOutput }) {
  const text = out.data?.content;
  if (text === undefined) return <div className="chat-tool-result"><div className="chat-tool-result-head"><small>결과, {lazy.lines.toLocaleString()}줄</small></div>
    <LazyMore rest={0} state={out.state} onMore={out.more} onRetry={out.retry} /></div>;
  const rest = (out.data?.contentSize ?? lazy.size) - text.length;
  return <><ToolResult label="결과" isError={false} text={text} lines={lazy.lines} partial={rest > 0} />
    <LazyMore rest={rest} state={out.state} onMore={out.more} onRetry={out.retry} /></>;
}
// ToolSearch answers "[tool_reference]" once per tool it loaded; say which ones (from the "select:" list) instead.
const loaded = (block: Extract<Block, { type: 'tool_use' }>, content: string) => {
  if (block.name !== 'ToolSearch' || !/^(\s*\[tool_reference\]\s*)+$/.test(content)) return null;
  const query = String(block.input?.query ?? ''), count = content.split('[tool_reference]').length - 1;
  return query.startsWith('select:') ? query.slice(7).split(',').map(name => name.trim()).filter(Boolean).join(', ') : `도구 ${count}개`;
};
// A web search's links as a list (title, then the site), each opening through the app's "open external link?" dialog; the model's notes
// on the results follow, and the raw text stays folded at the end.
const WEB_LINKS_SHOWN = 6;
function WebResults({ raw }: { raw: string }) {
  const parsed = useMemo(() => webSearchResult(raw), [raw]), [all, setAll] = useState(false), [list, capture] = useHeightMorph<HTMLUListElement>();
  if (!parsed) return null;
  const extra = parsed.links.length - WEB_LINKS_SHOWN, shown = all || extra <= 0 ? parsed.links : parsed.links.slice(0, WEB_LINKS_SHOWN);
  return <div className="chat-tool-result chat-web">
    <div className="chat-tool-result-head"><small>링크 {parsed.links.length}개</small></div>
    <ul ref={list} className="chat-web-links">{shown.map(item => <li key={item.url}>
      <ExternalLink href={item.url} title={item.url}>
        <span className="chat-web-title">{item.title}</span><span className="chat-web-host">{item.host}</span></ExternalLink></li>)}</ul>
    {extra > 0 && <button type="button" className="chat-command-more" onClick={() => { capture(); setAll(value => !value); }}>{all ? '접기' : `링크 ${extra}개 더 보기`}</button>}
    {parsed.notes && <ToolResult label="요약" isError={false} text={parsed.notes} prose />}
    <details className="chat-tool-raw"><summary>결과 원본</summary><pre>{clip(raw)}</pre></details>
  </div>;
}
// ExitPlanMode once decided: the plan formatted as the review card showed it, where it was saved, and the decision in one line instead of
// the CLI's "User has approved your plan…" that repeats the whole plan. A revision request shows the user's words.
function PlanRecord({ input, result }: { input: Record<string, unknown>; result?: ToolResultValue }) {
  const path = typeof input.planFilePath === 'string' ? input.planFilePath : '', verdict = result && planVerdict(result.content, result.isError);
  return <>
    <ToolResult label="계획" isError={false} text={String(input.plan)} prose />
    {path && <p className="chat-tool-note">계획 파일 <code title={path}>{planFile(path)}</code></p>}
    {verdict && (verdict.approved ? <p className="chat-tool-note ok"><Icon name="check" size={13} />승인됨</p>
      : verdict.feedback ? <ToolResult label="수정 요청" isError={false} text={verdict.feedback} prose />
      : <ToolResult label="거부됨" isError text={result!.content} />)}
  </>;
}
const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
// NotebookEdit's cell: its source as code, headed "code 셀 · 추가" (markdown cells colour as Markdown, code cells as Python).
const notebookCell = (input: Record<string, unknown>) => typeof input.new_source !== 'string' || input.edit_mode === 'delete' ? null
  : { code: input.new_source, label: `${input.cell_type === 'markdown' ? 'markdown' : 'code'} 셀, ${input.edit_mode === 'insert' ? '추가' : '바꾸기'}`, syntax: input.cell_type === 'markdown' ? 'markdown' : 'python' };
// Tools whose output is plain text: on a device that saves data their output comes a page at a time (LazyToolResult); any other result comes whole when opened.
const TEXT_RESULT = new Set(['Bash', 'PowerShell', 'BashOutput', 'Read', 'Grep', 'Glob', 'LS', 'WebFetch']);
// What opening the card still has to fetch on such a device: the call's whole input, its result, or nothing (`wanted` false).
function lazyNeeds(block: Extract<Block, { type: 'tool_use' }>, result?: ToolResultValue) {
  // A file write that worked says so with its ✓ and the content/diff above; the CLI's "File created successfully at: C:\… (file state is current…)" adds nothing. Failures still show.
  const quiet = (FILE_TOOLS.has(block.name) || block.name === 'Patch') && !result?.isError;
  const paged = Boolean(result?.lazy) && !result!.isError && TEXT_RESULT.has(block.name) && !quiet;
  return { quiet, paged, wanted: Boolean(block.lazyInput) || Boolean(result?.lazy && !quiet), limit: !result?.lazy || quiet ? 0 : paged ? LAZY_HEAD : undefined, withInput: Boolean(block.lazyInput) };
}
// `ended`: a call that did not fail but asks nothing any more (a handoff_wait that ran out): a grey word instead of the error mark.
const ToolCard = memo(function ToolCard({ block, result: given, settings, running, ended }: { block: Extract<Block, { type: 'tool_use' }>; result?: ToolResultValue; settings: Settings; running: boolean; ended?: string }) {
  const result = useMemo(() => ended && given?.isError ? { ...given, isError: false } : given, [ended, given]);
  const [open, setOpen] = useState(settings.chatToolsOpen), input = block.input ?? {}, cwd = useContext(CwdContext);
  const denial = result?.isError ? autoDenial(result.content) : null, awaiting = useContext(AwaitingContext).has(block.id), deniedCalls = useContext(DeniedContext), refused = result?.isError === true && deniedCalls[block.id] === true;
  // A Monitor or background shell answers at once ("started"); its row keeps spinning until the job itself ends, and a click on the tag opens it.
  const agents = useContext(AgentsContext), job = agents.agents.get(block.id), jobRunning = job?.job && job.status === 'running';
  // On a device that saves data, a finished card on screen is fetched before it is pressed.
  const { ahead } = useContext(LocalCardsContext), head = useRef<HTMLButtonElement>(null), { wanted, limit, withInput } = lazyNeeds(block, result), early = wanted && Boolean(result) && !open;
  useEffect(() => { if (early && ahead && head.current) return whenSeen(head.current, () => ahead.want(block.id, limit, withInput)); }, [early, ahead, block.id, limit, withInput]);
  const state = ended ? 'refused' : result && !jobRunning ? (denial ? 'blocked' : refused ? 'refused' : result.isError ? 'error' : 'done') : awaiting ? 'approval' : running || jobRunning ? 'running' : 'pending';
  return <div className={`chat-tool ${state}`} data-tool={block.name}>
    <button type="button" ref={head} className="chat-tool-head" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span className="icon material-symbols-outlined" style={{ fontSize: 16 }} aria-hidden="true">{toolIcon(block.name)}</span>
      <strong>{toolLabel(block.name)}</strong><span className="chat-tool-summary">{toolSummary(block.name, input, cwd)}</span>
      {job?.job && <span className="chat-tool-job" role="link" tabIndex={-1} onClick={event => { event.stopPropagation(); agents.open(block.id); }}>{jobRunning ? '백그라운드 실행 중' : '백그라운드'}</span>}
      <span className="chat-tool-state" aria-label={ended ?? { running: '실행 중', done: '완료', error: '오류', blocked: '자동 모드가 차단함', refused: '거부됨', pending: '대기', approval: '승인 대기' }[state]}>{ended ? <><Icon name="clock" size={12} />{ended}</> : state === 'approval' ? <><Icon name="alert" size={12} />승인 대기</> : state === 'refused' ? <><Icon name="block" size={12} />거부됨</> : state === 'running' ? <>{jobRunning && <StopTask id={block.id} />}<i className="chat-spin" /></> : state === 'done' ? <Icon name="check" size={13} /> : state === 'blocked' ? <Icon name="block" size={13} /> : state === 'error' ? <Icon name="x" size={13} /> : null}</span>
      <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
    </button>
    <Collapse open={open}><ToolDetail block={block} result={result} settings={settings} refused={refused} /></Collapse>
  </div>;
});
// The opened card. On a device that saves data it first fetches what it did not get (the call's whole input, its result): one request when opened, none before.
function ToolDetail({ block, result, settings, refused }: { block: Extract<Block, { type: 'tool_use' }>; result?: ToolResultValue; settings: Settings; refused: boolean }) {
  const { fetchOutput, ahead } = useContext(LocalCardsContext), { quiet, paged, wanted, limit, withInput } = lazyNeeds(block, result);
  const out = useLazyOutput(block.id, fetchOutput, { limit, withInput, skip: !wanted, ahead });
  if (wanted && !out.data) return <div className="chat-tool-body"><LazyMore rest={0} state={out.state} onMore={out.more} onRetry={out.retry} /></div>;
  const input = (out.data?.input ?? block.input ?? {}) as Record<string, any>;
  const shown = result?.lazy && !paged && !quiet && typeof out.data?.content === 'string' ? { content: out.data.content, isError: result.isError } : result;
  // 그림을 만든 도구는 카드 아래(ImageGenCard)에 그림을 이미 보여 준다. 기록이 커서 나중에 받는 옛 결과만 여기서 보여 준다
  const mediaElsewhere = isImageMaker(block.name) && Boolean(result && !result.isError && !result.lazy && toolMedia(block.name, result.content));
  return <ToolBody block={block} input={input} result={shown} settings={settings} refused={refused} lazyText={paged ? out : null} mediaElsewhere={mediaElsewhere} />;
}
function ToolBody({ block, input, result, settings, refused, lazyText, mediaElsewhere = false }: { block: Extract<Block, { type: 'tool_use' }>; input: Record<string, any>; result?: ToolResultValue; settings: Settings; refused: boolean; lazyText: LazyOutput | null; mediaElsewhere?: boolean }) {
  const cwd = useContext(CwdContext);
  const edit = block.name === 'Edit' ? [{ from: String(input.old_string ?? ''), to: String(input.new_string ?? '') }] : block.name === 'MultiEdit' && Array.isArray(input.edits) ? input.edits.map((item: any) => ({ from: String(item.old_string ?? ''), to: String(item.new_string ?? '') })) : null;
  const write = block.name === 'Write' ? String(input.content ?? '') : null;
  const patches = Array.isArray(input.changes) ? input.changes.map((item: any) => ({ path: item.path, diff: item.diff })) : Array.isArray(input.content) ? input.content.filter((item: any) => item.type === 'diff').map((item: any) => ({ path: item.path, oldText: item.oldText, newText: item.newText })) : [];
  const denial = result?.isError ? autoDenial(result.content) : null;
  const answeredQuestions = block.name === 'AskUserQuestion' && Array.isArray(input.questions) && Boolean(result) && !result!.isError && !result!.lazy && askedAnswers(input.questions, result!.content) !== null;
  const quietSuccess = FILE_TOOLS.has(block.name) || patches.length > 0, plan = block.name === 'ExitPlanMode' && typeof input.plan === 'string';
  const made = result && !result.isError ? toolMedia(block.name, result.content) : null;
  return <div className="chat-tool-body">
      {edit ? edit.map((item: { from: string; to: string }, index: number) => <ChatDiff key={index} from={item.from} to={item.to} path={String(input.file_path ?? 'edit')} settings={settings} />)
        : write !== null ? <CodeBlock code={clip(write)} lang={basename(String(input.file_path ?? ''))} />
        : notebookCell(input) ? <CodeBlock code={clip(notebookCell(input)!.code)} lang={notebookCell(input)!.label} syntax={notebookCell(input)!.syntax} />
        : block.name === 'AskUserQuestion' && Array.isArray(input.questions) ? <QuestionList questions={input.questions} answer={result && !result.isError && !result.lazy ? result.content : undefined} />
        : SHELLS[block.name] ? <CodeBlock code={String(input.command ?? '')} lang={SHELLS[block.name]} />
        : plan ? <PlanRecord input={input} result={result} />
        : patches.length ? null : <ToolInput input={input} cwd={cwd} />}
      {patches.map((patch: any, index: number) => typeof patch.diff === 'string' ? <div className="chat-diff" key={index}><CodeBlock code={`${patch.path}\n${patch.diff}`} lang="diff" /></div> : <ChatDiff key={index} named from={patch.oldText ?? ''} to={patch.newText ?? ''} path={patch.path ?? 'edit'} settings={settings} />)}
      {plan ? null : refused && result ? (result.content.trim() === DENIED_DEFAULT ? null : <ToolResult label="거부하며 보낸 지시" isError={false} text={/the user said:\n([\s\S]*)$/.exec(result.content)?.[1].trim() ?? result.content} prose />)
      : denial && result ? <div className="chat-tool-result blocked"><small>자동 모드가 차단함{denial.reason && `, ${denial.reason}`}</small><p>분류기가 이 작업을 위험하다고 판단해 실행하지 않았습니다. 허용하려면 입력창 위의 승인 카드를 쓰거나 직접 다시 요청하세요.</p><details><summary>원문</summary><pre>{clip(result.content)}</pre></details></div>
      : mediaElsewhere && result && !result.isError ? null
      : made ? <>
        <ToolMediaView media={made.media} />
        {!made.payload && <ToolResult label="결과" isError={false} text={result!.content} />}
      </>
      : result && !result.isError && block.name === 'WebSearch' && webSearchResult(result.content) ? <WebResults raw={result.content} />
      : result && !result.isError && loaded(block, result.content) ? <ToolResult label="불러옴" isError={false} text={loaded(block, result.content)!} />
      : result?.lazy && lazyText && !result.isError ? <LazyToolResult lazy={result.lazy} out={lazyText} />
      : answeredQuestions ? null
      : result && !(quietSuccess && !result.isError) && <ToolResult label={result.isError ? block.name === 'AskUserQuestion' ? '건너뜀' : '오류' : block.name === 'AskUserQuestion' ? '답변' : '결과'} isError={result.isError} text={mcpTool(block.name) ? prettyResult(result.content) : result.content} />}
  </div>;
}

// Streamed text arrives in bursts. It is revealed at the pace it has been arriving (measured over the last 0.6 s), plus the backlog spread over 0.35 s, so it flows at an
// even speed instead of lurching after every burst. The position is a fraction of a character and the step is timed, so a 120 Hz screen reveals at the same speed.
// When the block stops streaming the reveal does not snap to the end: it catches up quickly. Text that was never live is shown whole.
// Reduced-motion users (and the "smooth streaming" setting off) get the text as it comes.
const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
function useReveal(text: string, live: boolean, smooth: boolean) {
  // Not on a phone: the reply was re-rendered (and its Markdown parsed again) every ~15 ms, which a phone's CPU cannot keep up with; its text arrives as it comes.
  const animate = smooth && !calm() && remoteClient !== 'phone';
  const [shown, setShown] = useState(() => live && animate ? 0 : text.length);
  const goal = useRef(text.length), streaming = useRef(live); goal.current = text.length; streaming.current = live;
  // While the block streams the loop keeps running even when caught up, so the arrival rate keeps being measured between bursts.
  const behind = animate && (live || shown < text.length), pos = useRef(0);
  useEffect(() => {
    if (!behind) return;
    pos.current = Math.max(pos.current, shown);
    const arrivals: [number, number][] = [];
    let prev = 0, frame = requestAnimationFrame(function tick(now) {
      frame = requestAnimationFrame(tick);
      const dt = Math.min(0.05, prev ? (now - prev) / 1000 : 1 / 60), target = goal.current; prev = now;
      arrivals.push([now, target]); while (arrivals.length > 2 && now - arrivals[0][0] > 600) arrivals.shift();
      const back = target - pos.current;
      if (back > 0) {
        const rate = now - arrivals[0][0] > 100 ? Math.max(0, (target - arrivals[0][1]) / ((now - arrivals[0][0]) / 1000)) : 0; // characters per second
        pos.current = Math.min(target, pos.current + (streaming.current ? Math.max(20, rate + back / 0.35) : Math.max(40, back / 0.15)) * dt);
      }
      const next = Math.floor(pos.current); setShown(count => count === next ? count : next);
    });
    return () => cancelAnimationFrame(frame);
  }, [behind]);
  return animate ? Math.min(shown, text.length) : text.length;
}
const RevealText = memo(function RevealText({ text, live, markdown, smooth, assistantReply }: { text: string; live: boolean; markdown: boolean; smooth: boolean; assistantReply?: boolean }) {
  const shown = useReveal(text, live, smooth), [streamed] = useState(live), part = shown < text.length ? text.slice(0, shown) : text, flowing = live || shown < text.length;
  if (!markdown) return <>{part}</>;
  // A block that streamed keeps the live renderer for good, so finishing never swaps its DOM.
  return streamed ? <LiveMarkdown text={part} live={flowing} assistantReply={assistantReply} /> : <Markdown text={part} assistantReply={assistantReply} />;
});

function BlockView({ block, result, settings, running, plainThinking, enter, messageId, listed, wait }: { wait?: HandoffWait; block: Block; result?: ToolResultValue; settings: Settings; running: boolean; plainThinking?: boolean; enter?: boolean; messageId?: string; listed?: ReadonlySet<string> }) {
  const live = Boolean(block.partial);
  // A thought a device that saves data knows only by size: opening it fetches it (an opened process already did).
  if (block.type === 'thinking' && isStub(block)) return <LazyThinking messageId={messageId} />;
  // A Codex question stored before such questions became AskUserQuestion records (chat-rpc.js askLater): to read only.
  if (block.type === 'text' && block.questions?.length) return <details className="chat-thinking"><summary>질문</summary>
    <QuestionList questions={block.questions.map(({ title, options }) => ({ question: title, options: options?.map(label => ({ label })) }))} />
  </details>;
  if (block.type === 'text' || (plainThinking && block.type === 'thinking')) return <RevealText text={block.type === 'text' && listed ? dropMarks(block.text, listed) : block.text} live={live && Boolean(enter)} markdown smooth={settings.chatSmoothStream} assistantReply={block.type === 'text'} />;
  if (block.type === 'thinking') return <details className="chat-thinking" open={settings.chatThinkingOpen === 'always' ? true : settings.chatThinkingOpen === 'never' ? false : live}><summary>생각</summary><p><RevealText text={block.text} live={live && Boolean(enter)} markdown={false} smooth={settings.chatSmoothStream} /></p></details>;
  if (block.type === 'tool_use') { const card = <ToolCard block={block} result={result} settings={settings} running={running} ended={wait?.ended} />; return isAgentTool(block.name) ? <AgentCard id={block.id} fallback={card} /> : isRoleWork(block.name) ? <RoleWorkCard input={block.input ?? {}} result={result} running={running} fallback={card} /> : isHandoffWait(block.name) ? <HandoffWaitCard input={block.input ?? {}} wait={wait} fallback={card} /> : isImageMaker(block.name) ? <ImageGenCard name={block.name} result={result} running={running} header={card} /> : card; }
  return null;
}

// ---- subagents: one card per Agent call in the thread, a tracker above the composer, and a drawer with one subagent's whole run ----
// waiting: subagents stopped at an approval prompt, shown as "승인 대기" instead of a spinner.
type AgentsValue = { agents: Map<string, SubAgent>; colors: Map<string, string>; opened: string | null; waiting: ReadonlySet<string>; open(id: string): void; stop(id: string): void };
// The chat's folder, so tool rows and approvals show paths under it as relative paths.
// Exported for the orchestration mode's cards (orchestration/Inbox.tsx): a runner's approval reads its paths against that runner's folder.
export const CwdContext = createContext('');
// What the /usage and /btw cards in the thread need from the pane: where to read the plan limits, how to colour them, and what closing or retrying a question does.
type LocalCards = { projectId: string; chatId: string; account?: string; colors: boolean; showSession: boolean; closeBtw(key: string): void; retryBtw(key: string): void; answerSetup(requestId: string, choice: SetupChoice): void; mcpCall(input: Record<string, unknown>): Promise<any>; stopShell(runId: string): void; skipShell(runId: string, on: boolean): void; fetchOutput: LazyFetch; ahead?: LazyAhead; fill(messageIds: string[]): void; watchShell: ((runId: string, on: boolean) => void) | null; shellNote: { lastId: string; pending: number } };
const LocalCardsContext = createContext<LocalCards>({ projectId: '', chatId: '', colors: true, showSession: true, closeBtw() {}, retryBtw() {}, answerSetup() {}, mcpCall: async () => ({}), stopShell() {}, skipShell() {}, fetchOutput: async () => ({}), fill() {}, watchShell: null, shellNote: { lastId: '', pending: 0 } });
// Tool calls waiting at an approval prompt (awaitingTools): their rows show "승인 대기", not a spinner.
const AwaitingContext = createContext<ReadonlySet<string>>(new Set());
// Tool calls the user refused: shown as "거부됨" (muted), not as a red error; an instruction sent with the refusal (다르게 하기) is shown as such.
const DeniedContext = createContext<Readonly<Record<string, true>>>({});
const DENIED_DEFAULT = '사용자가 거부했습니다.', NO_DENIED: Readonly<Record<string, true>> = {};
const AgentsContext = createContext<AgentsValue>({ agents: new Map(), colors: new Map(), opened: null, waiting: new Set(), open() {}, stop() {} });
const AGENT_HUES = [212, 152, 36, 282, 350, 188, 96, 320];
const agentColor = (index: number) => `hsl(${AGENT_HUES[index % AGENT_HUES.length]} 62% 62%)`;
const AGENT_STATUS: Record<AgentStatus, string> = { starting: '시작 대기', running: '실행 중', done: '완료', error: '오류', stopped: '중단됨', unknown: '상태 미확인' };
// The end time with its "n분 전" tail; the tail moves on every 30 seconds while the tab is visible.
function TurnDoneTime({ done }: { done: TurnDone }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 30_000); return () => clearInterval(timer); }, []);
  return <span className="chat-done-time">{turnDoneParts(done, now).map(part => <span key={part}>{part}</span>)}</span>;
}

function useTick(on: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { if (!on) return; setNow(Date.now()); const timer = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000); const shown = () => { if (!document.hidden) setNow(Date.now()); }; document.addEventListener('visibilitychange', shown); return () => { clearInterval(timer); document.removeEventListener('visibilitychange', shown); }; }, [on]);
  return now;
}
const agentElapsed = (agent: SubAgent, now: number) => agent.status === 'running' ? (agent.startedAt ? Math.max(0, now - agent.startedAt) : agent.durationMs)
  : agent.durationMs ?? (agent.startedAt && agent.endedAt ? agent.endedAt - agent.startedAt : undefined);
const agentMeta = (agent: SubAgent, now: number) => { const ms = agentElapsed(agent, now); return [[agent.model && shortModel(agent.model), agent.effort && effortLabel(agent.effort)].filter(Boolean).join(' '), agent.toolCount ? `도구 ${agent.toolCount}개` : '', ms != null ? briefDuration(ms) : '', agent.tokens ? `${compact(agent.tokens)} 토큰` : ''].filter(Boolean).join(', '); };
// ■ beside a running background job's spinner: ends just that task. A span, since it sits inside the row's own button.
function StopTask({ id }: { id: string }) {
  const { stop } = useContext(AgentsContext);
  return <span className="stop-task" role="button" tabIndex={0} title="이 작업 중단" aria-label="이 작업 중단" onClick={event => { event.stopPropagation(); stop(id); }} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); stop(id); } }} />;
}
function AgentState({ status, waiting, id }: { status: AgentStatus; waiting?: boolean; id?: string }) {
  const stoppable = useContext(AgentsContext).agents.get(id ?? '')?.background === true;
  if (waiting && status === 'running') return <span className="chat-agent-state" data-status="approval"><Icon name="alert" size={12} />승인 대기</span>;
  if (status === 'starting' || status === 'unknown') return <span className="chat-agent-state" data-status={status}>{AGENT_STATUS[status]}</span>;
  return <span className="chat-agent-state" data-status={status} role={id && stoppable && status === 'running' ? undefined : 'img'} aria-label={AGENT_STATUS[status]} title={AGENT_STATUS[status]}>{status === 'running' ? <>{id && stoppable && <StopTask id={id} />}<i className="chat-spin" /></> : <Icon name={status === 'done' ? 'check' : status === 'error' ? 'x' : 'stop'} size={13} />}</span>;
}
const dotStyle = (color?: string) => (color ? { '--agent-color': color } : undefined) as CSSProperties | undefined;

function AgentCard({ id, fallback }: { id: string; fallback: ReactNode }) {
  const { agents, colors, opened, waiting, open } = useContext(AgentsContext), agent = agents.get(id), now = useTick(agent?.status === 'running');
  if (!agent) return <>{fallback}</>;
  return <button type="button" className="chat-agent-card" data-status={agent.status} aria-pressed={opened === id} style={dotStyle(colors.get(id))} onClick={() => open(id)}>
    <span className="chat-agent-line"><i className="chat-agent-dot" /><span className="chat-agent-type">{agent.type}</span><strong>{agent.description || '서브에이전트'}</strong>
      {agent.background && <span className="chat-agent-tag">백그라운드</span>}{!agent.now && <small className="chat-agent-meta">{agentMeta(agent, now)}</small>}<AgentState id={id} status={agent.status} waiting={waiting.has(id)} /><Icon name="chevronRight" size={14} /></span>
    {agent.now && <span className="chat-agent-sub"><span className="chat-agent-now">{agent.now}</span><small>{agentMeta(agent, now)}</small></span>}
  </button>;
}

// What the chat waits for while such a call runs: the kind of work, not the tool's name. Null for any other tool.
const roleWaiting = (block: Extract<Block, { type: 'tool_use' }>) => {
  if (!roleTool(block.name)) return null;
  const { role } = handoffArgs(block.input ?? {});
  return typeof role === 'string' && role.trim() ? `${role.trim()}에 맡긴 일을 기다리는 중…` : '맡긴 일을 기다리는 중…';
};
// Work this chat handed to an account that has a role (여러 계정, server account-roles.js): who does it and how it stands. A press opens the helper beside the chat.
// `open`: null where the chat has no side pane (a reader); the call then shows as any other tool.
const NO_SIDES: ChatSide[] = [];
const RoleWorkContext = createContext<{ sides: ChatSide[]; open: ((id: string) => void) | null }>({ sides: NO_SIDES, open: null });
function RoleWorkCard({ input, result, running, fallback }: { input: Record<string, unknown>; result?: ToolResultValue; running: boolean; fallback: ReactNode }) {
  const { sides, open } = useContext(RoleWorkContext), side = roleWorkSide(input, result, sides), args = handoffArgs(input);
  const status: AgentStatus = running ? 'running' : result?.isError ? 'error' : side?.owed ? 'running' : 'done', now = useTick(status === 'running' && Boolean(side?.owed));
  const content = result && !result.isError ? result.content : '', media = useMemo(() => roleMedia(content), [content]), made = media.length > 0 && <RoleMedia media={media} />;
  // One that was never started, or whose chat was thrown away, has nothing to open: the call and its answer are the record.
  if (!open || (!side && !(running && typeof args.role === 'string'))) return <>{fallback}{made}</>;
  return <><button type="button" className="chat-agent-card role-work" data-status={status} disabled={!side} onClick={() => side && open(side.id)}>
    <span className="chat-agent-line">{side?.agent && <Icon name={side.agent} size={14} />}<span className="chat-agent-type">{side?.helper?.name ?? String(args.role)}</span><strong>{(typeof args.task === 'string' && args.task.replace(/\s+/g, ' ').trim().slice(0, 140)) || side?.title || '맡긴 일'}</strong>
      {side?.owed && <small className="chat-agent-meta">{briefDuration(Math.max(0, now - side.owed))}</small>}<AgentState status={status} waiting={side?.asks} /><Icon name="chevronRight" size={14} /></span>
  </button>{made}</>;
}
// The pictures it made are what the user waits for: they show here, whether or not the agent shows them.
const RoleMedia = ({ media }: { media: ChatMediaSpec[] }) => <div className="role-media"><ToolMediaView media={media.map(spec => ({ kind: 'file' as const, spec }))} /></div>;
// The result of work that ran on by itself comes in as a message to the agent (role-result.ts).
function RoleResultCard({ result }: { result: RoleResult }) {
  const { sides, open } = useContext(RoleWorkContext), side = sides.find(item => item.id === result.helper);
  return <><details className="chat-bus role-result"><summary className="chat-bus-head"><Icon name={side?.agent ?? 'bot'} size={12} /><span>맡긴 일의 결과: {result.role}</span></summary><Markdown text={result.text} />
    {open && side && <button type="button" className="chat-notice-report" onClick={() => open(side.id)}><Icon name="chat" size={12} />맡은 대화 보기</button>}</details>{result.media.length > 0 && <RoleMedia media={result.media} />}</>;
}

// Where a background subagent/job ended in the thread: the messages around it (its report, other agents' updates) are told apart by this line.
function AgentEnd({ id, enter }: { id: string; enter?: boolean }) {
  const { agents, colors, open } = useContext(AgentsContext), agent = agents.get(id);
  if (!agent) return null;
  const meta = agentMeta(agent, 0);
  return <div className="chat-divider agent-end" role="separator" data-status={agent.status} data-enter={enter || undefined} style={dotStyle(colors.get(id))}>
    <button type="button" onClick={() => open(id)}><i className="chat-agent-dot" /><span className="chat-agent-type">{agent.type}</span><strong>{agent.description || '서브에이전트'}</strong>
      <span>{AGENT_STATUS[agent.status]}</span>{meta && <small>{meta}</small>}<AgentState status={agent.status} /></button>
  </div>;
}

// The one line of what runs now (ChatWork.tsx): the steps of the work, and while subagents and jobs run (and, once they are all over, until the next message) those too.
// A finished entry nobody has opened for this long fades out of the tracker.
const NO_TRACKED: SubAgent[] = [];
const TRACKER_IDLE_MS = 60_000, TRACKER_FADE_MS = 500;
const agentKindIcon = (agent: SubAgent): IconName => agent.type === 'Monitor' ? 'chart' : agent.job ? 'terminal' : 'bot';
function WorkStatus({ mobile, state, list: all, colors, opened, waiting, onOpen, onHide }: { mobile: boolean; state: ChatState; list: SubAgent[]; colors: Map<string, string>; opened: string | null; waiting: ReadonlySet<string>; onOpen(id: string): void; onHide(): void }) {
  const [fading, setFading] = useState<ReadonlySet<string>>(new Set()), [gone, setGone] = useState<ReadonlySet<string>>(new Set()), [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const idleSince = useRef(new Map<string, number>()), list = all.filter(agent => !gone.has(agent.id));
  const now = useTick(list.length > 0);
  useEffect(() => {
    const at = Date.now();
    for (const agent of all) {
      if (agent.status === 'running' || agent.id === opened) { idleSince.current.delete(agent.id); continue; }
      const since = idleSince.current.get(agent.id) ?? (idleSince.current.set(agent.id, at), at);
      if (at - since < TRACKER_IDLE_MS || fading.has(agent.id) || gone.has(agent.id)) continue;
      if (calm()) { setGone(prev => new Set(prev).add(agent.id)); continue; }
      setFading(prev => new Set(prev).add(agent.id));
      setTimeout(() => setGone(prev => new Set(prev).add(agent.id)), TRACKER_FADE_MS);
    }
  }, [now, all, opened, fading, gone]);
  const todos = state.todos ?? [], line = workLine(todoLine(todos, state.status, state.liveTasks?.length, state.todosActive), list, waiting, seen);
  if (!line) return null;
  const rows = list.length > 0 && <ul>{list.map(agent => <li key={agent.id} data-fading={fading.has(agent.id) || undefined}><button type="button" data-status={agent.status} aria-pressed={opened === agent.id} style={dotStyle(colors.get(agent.id))} onClick={() => onOpen(agent.id)}>
    <i className="chat-agent-dot" /><span className="chat-agent-kind" title={agent.type} role="img" aria-label={agent.type}><Icon name={agentKindIcon(agent)} size={14} /></span><strong>{agent.description || '서브에이전트'}</strong>
    <span className="chat-agent-now">{agent.now}</span><small>{agentMeta(agent, now)}</small><AgentState id={agent.id} status={agent.status} waiting={waiting.has(agent.id)} /></button></li>)}</ul>;
  // A failure takes the line until the list was opened once; after that the step in hand has it again.
  const onOpened = () => setSeen(prev => { const failed = list.filter(agent => agent.status === 'error' && !prev.has(agent.id)); return failed.length ? new Set([...prev, ...failed.map(agent => agent.id)]) : prev; });
  const shared = { line, todos, agents: rows, onOpened, fading: !line.steps && list.length > 0 && list.every(agent => fading.has(agent.id)) };
  return mobile ? <WorkStrip {...shared} covered={opened !== null} /> : <WorkCard {...shared} onHide={!line.steps && !list.some(agent => agent.status === 'running') ? onHide : undefined} />;
}

// One subagent's whole run: its prompt, every step it took (the ordinary cards), and its report. It follows the end while it runs, until you scroll up.
function AgentDrawer({ agent, closing, list, colors, results, settings, width, onResizeStart, onWidth, onPick, onStop, onClose }: { agent: SubAgent; closing?: boolean; list: SubAgent[]; colors: Map<string, string>; results: ChatView['results']; settings: Settings; width: number; onResizeStart(event: ReactPointerEvent<HTMLDivElement>): void; onWidth(next: number): void; onPick(id: string): void; onStop(id: string): void; onClose(): void }) {
  const now = useTick(agent.status === 'running'), body = useRef<HTMLDivElement>(null), follow = useRef(true), at = list.findIndex(item => item.id === agent.id);
  // An opened drawer is looked at: a device that saves data fetches its steps' tools and thoughts.
  const { fill } = useContext(LocalCardsContext);
  const stubKey = agent.items.filter(item => item.kind === 'assistant' && item.blocks.some(isStub)).map(item => (item as AssistantItem).id).join('\n');
  useEffect(() => { if (stubKey) fill(stubKey.split('\n')); }, [stubKey, fill]);
  // The steps are drawn by the same `Turn` as the thread (process boxes, tool bundles, plain answers); only what the "결과" section or the card already says is dropped.
  const { items, count } = useMemo(() => {
    const dropHandback = Boolean(agent.report);
    const visible = (block: Block) => shownBlock(block) && !(dropHandback && block.type === 'tool_use' && block.name === 'SubagentHandback');
    const out: Item[] = [];
    for (const item of agent.items) {
      if (item.kind !== 'assistant') continue;
      const blocks = item.blocks.filter(visible);
      if (blocks.length) out.push(blocks.length === item.blocks.length ? item : { ...item, blocks });
    }
    // The subagent's last words usually are its report; the "결과" section below already shows them, so the same text is not repeated above it.
    const last = out.at(-1);
    if (agent.report && last?.kind === 'assistant') {
      const lastBlock = last.blocks.at(-1);
      if (lastBlock?.type === 'text' && lastBlock.text.trim() === agent.report.trim()) {
        const blocks = last.blocks.slice(0, -1);
        if (blocks.length) out[out.length - 1] = { ...last, blocks }; else out.pop();
      }
    }
    return { items: out, count: out.reduce((sum, item) => sum + (item.kind === 'assistant' ? item.blocks.length : 0), 0) };
  }, [agent.items, agent.report]);
  const running = agent.status === 'running';
  useEffect(() => { follow.current = true; body.current?.focus({ preventScroll: true }); }, [agent.id]);
  useLayoutEffect(() => { const el = body.current; if (el && follow.current) el.scrollTop = el.scrollHeight; }, [agent.id, count, agent.status, agent.report]);
  const meta = agentMeta(agent, now);
  return <aside className="chat-agent-drawer" data-closing={closing || undefined} inert={closing || undefined} style={{ width, ...dotStyle(colors.get(agent.id)) }} aria-label={`서브에이전트 ${agent.description}`} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
    <div className="chat-drawer-resizer" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="패널 너비 조절 (더블클릭: 기본값)" aria-valuemin={DRAWER_FLOOR} aria-valuemax={DRAWER_MAX} aria-valuenow={width}
      data-tip={'끌기: 너비 조절\n더블클릭: 기본 너비 (Enter)'}
      onPointerDown={onResizeStart} onDoubleClick={() => { onWidth(DRAWER_DEFAULT); haptic('alignment'); }}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Enter' && event.key !== 'Home') return;
        event.preventDefault(); event.stopPropagation();
        onWidth(event.key === 'Enter' || event.key === 'Home' ? DRAWER_DEFAULT : width + (event.key === 'ArrowLeft' ? 24 : -24));
      }} />
    <header>
      <i className="chat-agent-dot" data-status={agent.status} />
      <div><strong>{agent.description || '서브에이전트'}</strong><small>{agent.type}{agent.background ? ', 백그라운드' : ''}, {AGENT_STATUS[agent.status]}{meta && `, ${meta}`}</small></div>
      {agent.background && agent.status === 'running' && <IconButton icon="stop" label="이 작업 중단" className="stop-task" size={14} onClick={() => onStop(agent.id)} />}
      <IconButton icon="chevronLeft" label="이전 에이전트" size={14} disabled={at <= 0} onClick={() => onPick(list[at - 1].id)} />
      <small className="chat-agent-pos">{at + 1}/{list.length}</small>
      <IconButton icon="chevronRight" label="다음 에이전트" size={14} disabled={at < 0 || at >= list.length - 1} onClick={() => onPick(list[at + 1].id)} />
      <IconButton icon="x" label="닫기 (Esc)" size={14} onClick={onClose} />
    </header>
    <div className="chat-agent-drawer-body" ref={body} tabIndex={-1} onScroll={event => { const el = event.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16; }}>
      {agent.prompt && <details className="chat-agent-prompt" open={agent.job}><summary>{agent.job ? '명령' : '프롬프트'}</summary><div><Markdown text={agent.prompt} /></div></details>}
      {items.length > 0 && <Turn key={agent.id} items={items} agentIds={NO_AGENTS} settled={!running} working={running} results={results} settings={settings} plainThinking bare />}
      {!count && !agent.report && <p className="chat-agent-empty">{running ? '아직 받은 단계가 없습니다…' : '기록된 단계가 없습니다.'}</p>}
      {agent.status === 'running' && agent.now && <p className="chat-agent-live"><i className="chat-spin" />{agent.now}</p>}
      {agent.report && <section className="chat-agent-report"><h4>결과</h4><Markdown text={agent.report} /></section>}
    </div>
  </aside>;
}

// Several tools in a row as one low box: the newest ones stay in view (it follows the end while the turn runs, until you scroll up), the header names
// what is running now, and a click opens the whole list. The cards inside are the ordinary ones, so each can still be opened for its input and result.
type BundlePart = { key: string; item: AssistantItem; block: Block };
// flat: a finished turn's short run inside its "과정" box. Opening the process already shows its rows, so the run is just its list, no own fold.
function ToolBundle({ parts, results, settings, running, plainThinking, flat }: { parts: BundlePart[]; results: ChatView['results']; settings: Settings; running: boolean; plainThinking?: boolean; flat?: boolean }) {
  const [expanded, setExpanded] = useState(false), [edge, setEdge] = useState({ top: false, bottom: false, above: 0, below: 0, over: false });
  const list = useRef<HTMLDivElement>(null), follow = useRef(true), cwd = useContext(CwdContext), [root, capture] = useHeightMorph<HTMLDivElement>();
  const anchor = useRef<{ head: HTMLElement; top: number } | null>(null);
  const tools = parts.flatMap(part => part.block.type === 'tool_use' ? [part.block] : []);
  const finished = tools.filter(tool => results[tool.id]).length, errored = tools.filter(tool => results[tool.id]?.isError).length;
  // An auto-mode denial is an error result too, but the card shows it as "blocked" (warning colour), so the summary counts it apart from real failures.
  const blocked = tools.filter(tool => { const result = results[tool.id]; return result?.isError && autoDenial(result.content); }).length, failed = errored - blocked;
  const held = useContext(AwaitingContext), waiting = running ? tools.find(tool => held.has(tool.id)) : undefined;
  const active = running ? waiting ?? tools.find(tool => !results[tool.id]) : undefined;
  // Outcome of the whole bundle: all ok = check, some failed = warning, all failed = X.
  const outcome = errored === 0 ? 'ok' : errored === tools.length ? 'failed' : 'partial';
  // Once the turn is over the bundle is one line ("도구 n개 호출 완료"); a click opens the list. While it runs the list stays, so nothing jumps between two tools.
  const folded = !running && !expanded && !flat;
  // Which rows are not fully in view above / below (counted for the "위/아래 n개 더" chips), and whether the list overflows at all: a run that fits
  // has nothing more to show, so "전체 보기" is hidden for it. The rows are watched too, so a card opened inside the list re-measures.
  const measure = () => {
    const el = list.current;
    if (!el) return;
    const top = el.scrollTop, bottom = top + el.clientHeight;
    let above = 0, below = 0;
    for (const row of el.children as HTMLCollectionOf<HTMLElement>) { if (row.offsetTop < top - 2) above++; if (row.offsetTop + row.offsetHeight > bottom + 2) below++; }
    const next = { top: top > 2, bottom: el.scrollHeight - bottom > 2, above, below, over: el.scrollHeight - el.clientHeight > 2 };
    setEdge(current => (Object.keys(next) as (keyof typeof next)[]).every(key => current[key] === next[key]) ? current : next);
  };
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const saved = anchor.current; anchor.current = null;
    if (saved) {
      const scroll = el.closest<HTMLElement>('.chat-scroll, .chat-agent-drawer-body');
      if (scroll) scroll.scrollTop += saved.head.getBoundingClientRect().top - saved.top;
    }
    if (follow.current && !expanded) el.scrollTop = el.scrollHeight;
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    for (const row of el.children) watch.observe(row);
    return () => watch.disconnect();
  }, [parts.length, finished, expanded, folded]);
  // While it runs and everything fits, there is nothing to open: no toggle, no chevron, the head does nothing.
  const inert = !expanded && !folded && !edge.over && !flat;
  return <div ref={root} className={`chat-bundle${expanded || flat ? ' expanded' : ''}${folded ? ' folded' : ''}${flat ? ' flat' : ''}`} data-running={Boolean(active) || undefined} data-awaiting={Boolean(waiting) || undefined} data-outcome={active ? undefined : failed ? 'error' : blocked ? 'blocked' : undefined}>
    {!flat && <button type="button" className="chat-bundle-head" aria-expanded={expanded} data-inert={inert || undefined} onClick={() => { if (inert) return; capture(); setExpanded(value => !value); }}>
      <span className="chat-bundle-icon" data-outcome={waiting || active ? undefined : outcome}>{waiting ? <Icon name="alert" size={13} /> : active ? <i className="chat-spin" /> : <Icon name={outcome === 'ok' ? 'check' : outcome === 'partial' ? 'alert' : 'x'} size={13} />}</span>
      {waiting
        ? <><strong>승인 대기</strong><span className="chat-bundle-now">{toolLabel(waiting.name)}, {toolSummary(waiting.name, waiting.input ?? {}, cwd)}</span><span className="chat-bundle-count">{finished}/{tools.length}</span></>
        : active
        ? <><strong>{toolLabel(active.name)}</strong><span className="chat-bundle-now">{toolSummary(active.name, active.input ?? {}, cwd)}</span><span className="chat-bundle-count">{finished}/{tools.length}</span></>
        : <><strong>도구 {tools.length}개 호출 완료</strong><span className="chat-bundle-now">{[failed && `${failed}개 오류`, blocked && `${blocked}개 차단`].filter(Boolean).join(', ')}</span></>}
      {!inert && <><span className="chat-bundle-toggle">{expanded ? '접기' : folded ? '펼치기' : '전체 보기'}</span>
      <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={14} /></>}
    </button>}
    <Collapse open={!folded}><div className="chat-bundle-scroll">
      <div ref={list} className="chat-bundle-list" data-edge-top={edge.top || undefined} data-edge-bottom={edge.bottom || undefined}
        onClick={event => {
          const head = (event.target as HTMLElement).closest<HTMLElement>('.chat-tool-head[aria-expanded="false"]');
          if (!head || expanded || flat) return;
          // Reading a tool leaves the compact preview; keep its heading in place as the hidden rows above reappear.
          anchor.current = { head, top: head.getBoundingClientRect().top };
          follow.current = false; setExpanded(true);
        }}
        onScroll={event => { const el = event.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 12; measure(); }}>
        {parts.map(part => <div key={part.key} className={`chat-bundle-item${part.item.sub ? ' sub' : ''}`}>
          <BlockView block={part.block} result={part.block.type === 'tool_use' ? results[part.block.id] : undefined} settings={settings} running={running} plainThinking={plainThinking} enter={part.item.fresh} />
        </div>)}
      </div>
      {!flat && !expanded && edge.above > 0 && <button type="button" className="chat-bundle-more" data-side="top" onClick={() => list.current?.scrollBy({ top: -list.current.clientHeight * .75 })}><Icon name="arrowUp" size={11} />위 {edge.above}개 더</button>}
      {!flat && !expanded && edge.below > 0 && <button type="button" className="chat-bundle-more" data-side="bottom" onClick={() => list.current?.scrollBy({ top: list.current.clientHeight * .75 })}><Icon name="arrowDown" size={11} />아래 {edge.below}개 더</button>}
    </div></Collapse>
  </div>;
}

// Up to this many tools, a finished run is listed straight inside its "과정" box; a longer one folds to one "도구 n개 호출 완료" line.
const FLAT_RUN_MAX = 6;
const shownBlock = (block: Block) => block.type === 'tool_use' ? !isTodoTool(block.name) : isStub(block) || ((block.type === 'text' || block.type === 'thinking') && Boolean(block.text.trim()));
function LazyThinking({ messageId }: { messageId?: string }) {
  const { fill } = useContext(LocalCardsContext);
  return <details className="chat-thinking" onToggle={event => { if ((event.currentTarget as HTMLDetailsElement).open && messageId) fill([messageId]); }}><summary>생각</summary><p className="chat-tool-note">불러오는 중…</p></details>;
}
const NO_AGENTS: ReadonlySet<string> = new Set();
// bare: a subagent's run inside its drawer: no copy / branch / rewind icons or artifact links. quiet: a side chat: no branch and no rewind.
type TurnProps = { items: Item[]; agentIds: ReadonlySet<string>; settled: boolean; working: boolean; results: ChatView['results']; settings: Settings; plainThinking?: boolean; bare?: boolean; quiet?: boolean; onBranch?(uuid: string): void; onRewind?(uuid: string): void; onRecover?(): void; recovering?: boolean };
type Artifact = ReturnType<typeof artifactsOf>[number];
type BlockPart = { kind: 'block'; key: string; item: AssistantItem; block: Block; breakAfter?: boolean };
type Part = BlockPart | { kind: 'item'; key: string; item: Item } | { kind: 'artifact'; artifact: Artifact };
const toolIds = (items: Item[]) => items.flatMap(item => item.kind === 'assistant' ? item.blocks.flatMap(block => block.type === 'tool_use' ? [block.id] : []) : []);
// A turn re-renders only when one of its own items, its own tools' results or its phase changes: a delta in the last turn leaves the others alone.
const sameTurn = (a: TurnProps, b: TurnProps) => a.items.length === b.items.length && a.items.every((item, index) => item === b.items[index]) && a.agentIds === b.agentIds && a.settled === b.settled && a.working === b.working
  && a.settings === b.settings && a.plainThinking === b.plainThinking && a.onBranch === b.onBranch && a.onRewind === b.onRewind && a.onRecover === b.onRecover && a.recovering === b.recovering
  && (a.results === b.results || toolIds(a.items).every(id => a.results[id] === b.results[id]));

// One request and everything that answered it, as one flat list of rows with stable keys. The answer is the text after the last tool or thought;
// the rows before it are the process. Which rows are process is only a class, so nothing moves to another parent (and remounts) as the turn goes on:
// the process folds away with a height transition when the turn ends, and can be opened again.
// The info icon after the copy / branch / rewind icons: hover or focus opens this turn's tokens like the status line has them, one group per kind,
// `token` ↑ in ↓ out | `database` ↑ cache written ↓ cache read, the groups divided by a thin rule.
const GlyphIcon = ({ name, size = 14 }: { name: string; size?: number }) => <span className="icon material-symbols-outlined" style={{ fontSize: size }} aria-hidden="true">{name}</span>;
function TurnTokens({ done }: { done: TurnDone }) {
  const rows = turnTokenRows(done), pop = useRef<HTMLSpanElement>(null);
  // The note opens above the icon, starting at its left edge. Shown, it is pushed back inside the thread's box (a phone is narrower than the note is long) and
  // drops below the icon when there is no room above it (the first rows of the thread). It wraps in the CSS when even the whole width is too narrow.
  const place = () => placeDonePop(pop.current);
  return <span className="chat-done-tip" onMouseEnter={place} onFocus={place}>
    <IconButton icon="info" tip="none" label={[...rows.map(row => `${row.label} ${row.up.label} ${row.up.value} ${row.down.label} ${row.down.value}`), ...(done.costUsd ? [`비용 ${dollars(done.costUsd)}달러`] : [])].join(', ')} size={13} />
    <span className="chat-done-pop" role="tooltip" ref={pop}>{rows.map(row => <span key={row.icon} className="chat-done-row">
      <GlyphIcon name={row.icon} size={15} /><b>{row.label}</b>
      <span><GlyphIcon name="arrow_upward" size={13} />{row.up.value}</span><span><GlyphIcon name="arrow_downward" size={13} />{row.down.value}</span>
    </span>)}{done.costUsd != null && <span className="chat-done-row"><GlyphIcon name="payments" size={15} /><b>비용</b><span>{'$' + dollars(done.costUsd)}</span></span>}</span>
  </span>;
}

// A published artifact in the thread. A durable claude.ai page still offers 열기, through the app's external-link dialog.
// A temporary, invalid, or expired address is only a note: nothing navigates.
function ArtifactCard({ artifact }: { artifact: Artifact }) {
  const broken = artifact.problem != null;
  return <ArtifactLink url={artifact.url} label="Artifact 생성됨" title={artifact.title || (broken ? '아티팩트' : artifact.url)} broken={broken}
    detail={artifact.preview || (broken ? undefined : artifact.url.replace('https://', ''))} />;
}

const Turn = memo(function Turn({ items, agentIds, settled, working, results, settings, plainThinking, bare, quiet, onBranch, onRewind, onRecover, recovering }: TurnProps) {
  const lead = items[0]?.kind === 'user' || items[0]?.kind === 'peer_message' || items[0]?.kind === 'divider' ? items[0] : null;
  const body = lead ? items.slice(1) : items;
  const artifacts = bare ? [] : artifactsOf(body.flatMap(item => item.kind === 'assistant' ? item.blocks : []), results);
  const artifactByTool = new Map(artifacts.map(artifact => [artifact.toolUseId, artifact]));
  const parts: Part[] = [];
  const flat: BlockPart[] = [];
  const waits = handoffWaits(body.flatMap(item => item.kind === 'assistant' && !(item.parent && agentIds.has(item.parent)) ? item.blocks : []), results, working && !settled);
  const waitOf = (block: Block) => block.type === 'tool_use' ? waits.get(block.id) : undefined;
  for (const item of body) {
    if (item.kind !== 'assistant') { parts.push({ kind: 'item', key: item.key, item }); continue; }
    const inDrawer = item.parent && agentIds.has(item.parent);
    item.blocks.forEach((block, index) => {
      if (!inDrawer && shownBlock(block) && waitOf(block)?.show !== 'hidden') {
        const part: BlockPart = { kind: 'block', key: `${item.key}|${block.key ?? index}`, item, block };
        parts.push(part);
        flat.push(part);
      }
      const artifact = block.type === 'tool_use' ? artifactByTool.get(block.id) : undefined;
      if (!artifact) return;
      // The card stays in the thread next to its source, outside any folded or bundled tool rows.
      const previous = flat.at(-1);
      if (previous) previous.breakAfter = true;
      parts.push({ kind: 'artifact', artifact });
      artifactByTool.delete(artifact.toolUseId);
    });
  }
  const entries = flat.map(part => ({ block: part.block, sub: part.item.sub, plan: part.item.plan, breakAfter: part.breakAfter }));
  const { plain, groups } = processGroups(entries);
  const cut = plain.lastIndexOf(false) + 1; // the answer is the plain text after the last process; earlier results stay where they were said
  const groupAt = new Map<string, number>();
  groups.forEach((group, at) => { for (let i = group.start; i < group.end; i++) groupAt.set(flat[i].key, at); });
  // A "계획" box (what was done in Plan mode) closes the moment the plan is approved (its ExitPlanMode has a result that is not a refusal) or work follows it, without waiting for the turn to end.
  const planDone = (group: ProcessGroup) => { const last = flat[group.end - 1].block; return group.plan === true && (group.answered || (last.type === 'tool_use' && last.name === 'ExitPlanMode' && results[last.id]?.isError === false)); };
  const closedOf = (group: ProcessGroup) => settled || planDone(group);
  // "Summary" display: a run of 3+ consecutive tools is one bundle row (its first tool's slot); the other members draw nothing of their own.
  const runStart = new Map<string, ToolRun>(), inRun = new Set<string>();
  if (settings.chatToolDisplay === 'summary') for (const run of toolRuns(entries, groups, 3, plainThinking)) {
    // A finished process that is nothing but this one run (no words between its tools) already reads as one unit under its "과정" header,
    // so its tools are listed straight under it instead of under a second "도구 N개 호출 완료" header.
    const own = groups[groupAt.get(flat[run.start].key) ?? -1];
    if (own && closedOf(own) && own.start === run.start && own.end === run.end) continue;
    runStart.set(flat[run.start].key, run); for (let i = run.start; i < run.end; i++) inRun.add(flat[i].key);
  }
  // The files the finished answer named (ADE_ARTIFACT lines) are listed under it; a line that became a file leaves the text.
  const marked = !settled || bare ? '' : [...new Set(body.flatMap(item => item.kind === 'assistant' && !item.sub && item.blocks.some(block => block.type === 'text' && hasMarks(block.text)) ? [item.id] : []))].join('\n');
  const named = useTurnArtifacts(marked);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  // A folded "과정" is drawn empty until it is first opened (and stays drawn after): a long chat parsed the Markdown and mounted the cards of every closed process up front.
  const opened = useRef(new Set<string>()).current;
  const idOf = (group: ProcessGroup) => flat[group.start].key, foldedOf = (group: ProcessGroup) => closedOf(group) && (overrides[idOf(group)] ?? (group.answered || planDone(group)));
  // A device that saves data got an opened process's tools and thoughts as names and sizes only: they are fetched once it is open.
  const { fill } = useContext(LocalCardsContext);
  const stubKey = settled || groups.some(planDone) ? [...new Set(groups.filter(group => closedOf(group) && !foldedOf(group)).flatMap(group => flat.slice(group.start, group.end).filter(part => isStub(part.block)).map(part => part.item.id)))].join('\n') : '';
  useEffect(() => { if (stubKey) fill(stubKey.split('\n')); }, [stubKey, fill]);
  const finalAt = settled ? lastIndexWhere(body, item => item.kind === 'assistant' && !item.sub) : -1, finalItem = finalAt >= 0 ? body[finalAt] as AssistantItem : undefined;
  const answer = flat.slice(cut).map(part => part.block).filter((block): block is Extract<Block, { type: 'text' }> => block.type === 'text').map(block => block.text).join('\n\n')
    || (finalItem?.blocks.filter((block): block is Extract<Block, { type: 'text' }> => block.type === 'text').map(block => block.text).join('\n\n') ?? '');
  // While the turn runs its steps are plain rows in the thread; once it is over each stretch of them is boxed under its own "과정" header, so an opened process is clearly one unit.
  const rows: ReactNode[] = [];
  let answerEnd = -1; // the rows up to the turn's last assistant row: the change card goes right under them, above system lines said after the answer
  for (const part of parts) {
    if (part.kind === 'item') { rows.push(<Message key={part.key} item={part.item} onRecover={onRecover} recovering={recovering} />); continue; }
    if (part.kind === 'artifact') {
      rows.push(<ArtifactCard key={`artifact:${part.artifact.toolUseId}`} artifact={part.artifact} />);
      answerEnd = rows.length;
      continue;
    }
    const group = groups[groupAt.get(part.key) ?? -1] as ProcessGroup | undefined, folded = group ? foldedOf(group) : false, closed = group ? closedOf(group) : false;
    if (group && closed && part.key === flat[group.start].key) rows.push(<button key={`process:${part.key}`} type="button" className="chat-process-head" aria-expanded={!folded} onClick={() => setOverrides(current => ({ ...current, [idOf(group)]: !folded }))}>
      <span className="icon material-symbols-outlined" data-plan={group.plan || undefined} style={{ fontSize: 16 }} aria-hidden="true">{group.plan ? 'assignment' : 'account_tree'}</span>
      <strong>{group.plan ? '계획' : '과정'}</strong>
      <span className="chat-process-summary">{group.tools ? `도구 ${group.tools}개` : '생각'}</span>
      <Icon name={folded ? 'chevronRight' : 'chevronDown'} size={14} />
    </button>);
    if (group && closed && !folded) opened.add(idOf(group));
    const lazy = Boolean(group && closed && folded && !opened.has(idOf(group)));
    const run = runStart.get(part.key);
    if (inRun.has(part.key) && !run) continue;
    if (run) {
      const members = flat.slice(run.start, run.end), lastOfGroup = group && flat[run.end - 1].key === flat[group.end - 1].key;
      rows.push(<div key={`bundle:${part.key}`} className={`chat-row${group ? ' in-process' : ''}${lastOfGroup ? ' process-last' : ''}`} data-enter={part.item.fresh || undefined} data-boxed={closed || undefined} data-folded={folded || undefined} inert={folded || undefined}>
        {!lazy && <div><ToolBundle parts={members} results={results} settings={settings} running={working && !settled} plainThinking={plainThinking} flat={settled && run.tools < FLAT_RUN_MAX} /></div>}
      </div>);
      answerEnd = rows.length;
      continue;
    }
    // The newest wait for a script keeps one row as the agent waits again: it moves down instead of leaving and popping up anew.
    const wait = waitOf(part.block), waitRow = wait?.last ? `handoff:${wait.name}` : undefined;
    rows.push(<div key={waitRow ?? part.key} className={`chat-row${group ? ' in-process' : ''}${group && part.key === flat[group.end - 1].key ? ' process-last' : ''}${part.item.sub ? ' sub' : ''}`} data-tool={(part.block.type === 'tool_use' && !(isAgentTool(part.block.name) && agentIds.has(part.block.id))) || undefined} data-enter={(part.item.fresh && !waitRow) || undefined} data-boxed={closed || undefined} data-folded={folded || undefined} inert={folded || undefined}>
      {!lazy && <div><BlockView block={part.block} result={part.block.type === 'tool_use' ? results[part.block.id] : undefined} settings={settings} running={working && !settled} plainThinking={plainThinking} enter={part.item.fresh} messageId={part.item.id} wait={wait} listed={part.item.sub ? undefined : named?.found} /></div>}
    </div>);
    answerEnd = rows.length;
  }
  const allowActions = !bare && finalItem && turnAllowsMessageActions(items);
  const changes = bare || !settled ? undefined : turnChangesIn(items); // files changed during the turn (TurnChanges.tsx)
  return <div className="chat-turn">
    {lead && <Message item={lead} />}
    {changes ? [...rows.slice(0, answerEnd >= 0 ? answerEnd : rows.length), <TurnChangesCard key="turn-changes" changes={changes} enter={items.some(item => item.fresh)} />, ...rows.slice(answerEnd >= 0 ? answerEnd : rows.length)] : rows}
    {named && <ChatArtifacts value={named} />}
    {allowActions && <div className="chat-msg-actions">{answer.trim() && <IconButton icon="copy" label="응답 복사" size={13} onClick={() => copyText(answer)} />}
      {!quiet && (finalItem.uuid || !onBranch) && <IconButton icon="branch" disabled={!onBranch} label={onBranch ? '여기서 분기 (새 탭에서 이 지점부터 이어가기)' : '이 CLI는 과거 지점 분기를 지원하지 않습니다'} size={13} onClick={() => onBranch?.(finalItem.uuid!)} />}
      {!quiet && (finalItem.uuid || !onRewind) && <IconButton icon="undo" disabled={!onRewind} label={onRewind ? '여기로 되돌리기 (이후 대화 삭제)' : '이 CLI는 과거 지점 복원을 지원하지 않습니다'} size={13} onClick={() => onRewind?.(finalItem.uuid!)} />}
      {(finalItem.done?.tokens || finalItem.done?.costUsd) && <TurnTokens done={finalItem.done} />}
      {finalItem.done && <TurnDoneTime done={finalItem.done} />}</div>}
  </div>;
}, sameTurn);

function ChatErrorAlert({ message, recoverable, recovering, onRecover, enter }: { message: string; recoverable?: boolean; recovering?: boolean; onRecover?(): void; enter?: boolean }) {
  return <div className="chat-msg error" role="alert" data-enter={enter || undefined}><Icon name="alert" size={14} /><span>{message}</span>
    {recoverable && onRecover && <button type="button" className="chat-recover" disabled={recovering} onClick={onRecover}>{recovering ? '복구 중…' : '세션 복구'}</button>}</div>;
}

// What a slash command printed, right under the command. Long output starts clipped.
function CommandOutput({ text, isError, enter }: { text: string; isError: boolean; enter?: boolean }) {
  const [open, setOpen] = useState(false), long = text.length > 1500 || text.split('\n').length > 16, [pre, capture] = useHeightMorph<HTMLPreElement>();
  // A short one-line result ("Compacted", "/mcp 명령을 실행했습니다.") is a system line like the other notes; only real output gets the monospaced card.
  if (!text || (!long && !text.includes('\n') && text.length <= 80)) return <SystemLine text={text || '명령을 실행했습니다.'} error={isError} enter={enter} />;
  return <div className={`chat-msg command-output${isError ? ' error-output' : ''}`} data-enter={enter || undefined}>
    <pre ref={pre} className={long && !open ? 'clipped' : undefined}>{text}</pre>
    {long && <button type="button" className="chat-command-more" onClick={() => { capture(); setOpen(value => !value); }}>{open ? '접기' : '전체 보기'}</button>}
  </div>;
}

// A system message (a changed setting, an interrupted answer, a short command result) as a rule with the text in the middle, like the compact divider.
export function SystemLine({ text, error, enter, tones, rev }: { text: string; error?: boolean; enter?: boolean; tones?: Tone[]; rev?: number }) {
  // Each changed value (a model, an Effort, a permission mode) is drawn in the colour it has in the footer; the rules stay the default colour.
  const nodes: ReactNode[] = []; let cursor = 0;
  for (const tone of tones ?? []) {
    const at = text.indexOf(tone.value, cursor); if (at < 0) continue;
    nodes.push(text.slice(cursor, at), <b key={at} style={{ color: tone.color }}>{(tone.bars != null || tone.icon) && <SettingGlyph icon={tone.icon} bars={tone.bars} size={14} />}{tone.value}</b>);
    cursor = at + tone.value.length;
  }
  nodes.push(text.slice(cursor));
  return <div className={`chat-divider note${error ? ' error' : ''}${text.includes('\n') ? ' multi' : ''}`} role="note" data-enter={enter || undefined}>
    <span key={rev ?? 0} data-rev={rev || undefined}>{nodes}</span>
  </div>;
}

// A waiting steering message. Without a keyboard there is no ↑ or Esc, so a small x at the bubble's lower left withdraws it.
function SteerRow({ cancel, children }: { cancel?(): Promise<void>; children: ReactNode }) {
  const mobile = useMobile(), [busy, setBusy] = useState(false);
  if (!mobile && !noKeyboard()) return children;
  return <div className="chat-steer-row">{cancel && <IconButton icon="x" label="메시지 취소" size={14} className="chat-steer-cancel" disabled={busy} onClick={() => { setBusy(true); void cancel().finally(() => setBusy(false)); }} />}{children}</div>;
}
// Cards for what other agents sent through the agent bus. Used by the thread and by a steering message that still waits for the turn.
function BusCards({ messages }: { messages: BusMessage[] }) {
  // Collapsed by default: the user rarely needs what another agent said; the whole text is one click away. Only the rendering is folded, the record and what the model got are untouched.
  return <>{messages.map((message, index) => <details className="chat-bus" key={index}>
    <summary className="chat-bus-head"><Icon name="bot" size={12} /><span>다른 에이전트의 메시지: {busAgentName(message.agent)}{message.title ? ` “${message.title}”` : ''}</span></summary>
    <Markdown text={message.text} />
  </details>)}</>;
}

// ADE's own notice to a chat of the orchestration mode, folded like a bus message: it is written for the agent.
// What it says is shown line by line (who and what happened, bus-message.ts noticeLines); the text the agent read opens under it.
const NOTICE_ICON: Record<NoticeTone, IconName> = { done: 'check', ask: 'alert', fail: 'error', warn: 'alert', info: 'hub' };
function NoticeCard({ notice }: { notice: { count: number; text: string } }) {
  const lines = noticeLines(notice.text), read = useReadMap(), chatId = useContext(ChatUiContext)?.chatId ?? '';
  useBoardTick();
  // One line button for the first finished task that has a report to look at (the board knows; with none there is no button).
  const done = lines?.find(line => line.tone === 'done' && reportLink(chatId, line.who, read)), link = done ? reportLink(chatId, done.who, read) : null;
  if (!lines) return <details className="chat-bus"><summary className="chat-bus-head"><Icon name="hub" size={12} /><span>{noticePreview(notice)}</span></summary><Markdown text={notice.text} /></details>;
  return <details className="chat-bus chat-notice"><summary className="chat-notice-lines" aria-label={lines.map(noticeLabel).join(', ')}>
    {lines.map((line, index) => <span key={index} className="chat-notice-line" data-tone={line.tone}><Icon name={NOTICE_ICON[line.tone]} size={12} /><span>{noticeLabel(line)}</span></span>)}
    {link && <button type="button" className="chat-notice-report" onClick={event => { event.preventDefault(); event.stopPropagation(); window.dispatchEvent(new CustomEvent(OPEN_REPORT_EVENT, { detail: link })); }}><Icon name="file" size={12} />보고서 보기{link.unread && <i aria-label="읽지 않음" />}</button>}
  </summary><Markdown text={notice.text} /></details>;
}

// Everything in the thread that is not an assistant reply. Assistant blocks are rows of their Turn.
const Message = memo(function Message({ item, onRecover, recovering }: { item: Item; onRecover?(): void; recovering?: boolean }) {
  const enter = item.fresh || undefined;
  if (item.kind === 'peer_message') return <div className="chat-msg user" data-enter={enter}><UserMessageBubble text={item.text} className="bus">
    <details className="chat-bus"><summary className="chat-bus-head"><Icon name="bot" size={12} /><span>다른 에이전트의 메시지: Claude “{item.sender}”</span></summary><Markdown text={item.text} /></details>
  </UserMessageBubble></div>;
  if (item.kind === 'user') {
    const preview = item.text.replace(/\s+/g, ' ').trim() || (item.images > 0 ? `이미지 ${item.images}장` : '');
    const slash = parseChatSlashCommand(item.text);
    const steerNote = item.noRecall && <small className="chat-steer">스티어링, 반영됨, 회수 불가</small>;
    if (slash) return <div className="chat-msg user" data-enter={enter} data-user-key={item.key} data-user-preview={preview.slice(0, 280)}>{steerNote}<UserImages previews={item.previews} count={item.images} /><UserMessageBubble text={item.text} className="command" markdown={false}><span className="chat-command-name">/{slash.name || '…'}</span>{slash.args ? ` ${slash.args}` : ''}</UserMessageBubble></div>;
    const bus = parseBusMessages(item.text);
    if (bus) return <div className="chat-msg user" data-enter={enter} data-user-key={item.key} data-user-preview={busPreview(bus).slice(0, 280)}><UserMessageBubble text={item.text} className="bus"><BusCards messages={bus} /></UserMessageBubble></div>;
    const brief = roleBrief(item.text);
    if (brief) return <div className="chat-msg user" data-enter={enter} data-user-key={item.key} data-user-preview={brief.replace(/\s+/g, ' ').slice(0, 280)}><small className="chat-shell-included">본 대화가 맡긴 일</small><UserMessageBubble text={brief} /></div>;
    const back = parseRoleResult(item.text);
    if (back) return <div className="chat-msg user" data-enter={enter} data-user-key={item.key} data-user-preview={roleResultPreview(back).slice(0, 280)}><UserMessageBubble text={item.text} className="bus"><RoleResultCard result={back} /></UserMessageBubble></div>;
    const notice = parseAdeNotice(item.text);
    if (notice) return <div className="chat-msg user" data-enter={enter} data-user-key={item.key} data-user-preview={noticePreview(notice)}><UserMessageBubble text={item.text} className="bus"><NoticeCard notice={notice} /></UserMessageBubble></div>;
    return <div className="chat-msg user" data-enter={enter} data-user-key={item.key} data-user-preview={preview.slice(0, 280)}>{steerNote}{item.shells ? <small className="chat-shell-included"><Icon name="terminal" size={12} />콘솔 실행 결과 {item.shells}건을 이 메시지와 함께 에이전트에게 보냈어요</small> : null}<UserImages previews={item.previews} count={item.images} />{!(item.images > 0 && item.text === '(이미지)') && <UserMessageBubble text={item.text} />}</div>;
  }
  if (item.kind === 'divider') return <div className="chat-divider" role="separator" data-enter={enter}><span>새 대화</span></div>;
  if (item.kind === 'compact') return <div className="chat-divider compact" role="separator" data-enter={enter}><span>{compactLabel(item.trigger)}{item.preTokens != null && item.postTokens != null ? `, ${compact(item.preTokens)} → ${compact(item.postTokens)} 토큰 (${Math.max(0, Math.round((item.preTokens - item.postTokens) * 100 / Math.max(1, item.preTokens)))}% 감소)` : ' 완료'}</span></div>;
  if (item.kind === 'error') return <ChatErrorAlert message={item.message} recoverable={item.recoverable} recovering={recovering} onRecover={onRecover} enter={enter} />;
  if (item.kind === 'command') return <CommandOutput text={item.text} isError={item.isError} enter={enter} />;
  if (item.kind === 'note') return <SystemLine text={item.text} tones={item.tones} rev={item.rev} enter={enter} />;
  if (item.kind === 'plan_flow') return <PlanFlowCard item={item} enter={enter} />;
  if (item.kind === 'agent_end') return <AgentEnd id={item.toolUseId} enter={enter} />;
  if (item.kind === 'info') return <div className="chat-row info" data-enter={enter || undefined}><div><Markdown text={item.text} /></div></div>;
  if (item.kind === 'mcp') return <McpCardRow enter={enter} />;
  if (item.kind === 'usage') return <UsageCardRow item={item} enter={enter} />;
  if (item.kind === 'btw') return <BtwCardRow item={item} enter={enter} />;
  if (item.kind === 'shell') return <ShellCardRow item={item} enter={enter} />;
  if (item.kind === 'worktree_setup') return <WorktreeSetupRow item={item} enter={enter} />;
  if (item.kind === 'file_rewind') return <FileRewindRow item={item} enter={enter} />;
  return null;
});
function McpCardRow({ enter }: { enter?: true }) {
  const { mcpCall } = useContext(LocalCardsContext);
  return <div data-enter={enter}><McpCard call={mcpCall} /></div>;
}
function UsageCardRow({ item, enter }: { item: Extract<Item, { kind: 'usage' }>; enter?: true }) {
  const { projectId, chatId, account, colors, showSession } = useContext(LocalCardsContext);
  return <div data-enter={enter}><UsageCard snap={item.snap} projectId={projectId} chatId={chatId} account={account} colors={colors} showSession={showSession} /></div>;
}
function ShellCardRow({ item, enter }: { item: Extract<Item, { kind: 'shell' }>; enter?: true }) {
  const { stopShell, skipShell, watchShell, fetchOutput, shellNote } = useContext(LocalCardsContext);
  return <ShellCard item={item} enter={enter} onStop={stopShell} onSkip={skipShell} onWatch={watchShell} onFetch={fetchOutput} note={item.id === shellNote.lastId ? { pending: shellNote.pending } : undefined} />;
}
function WorktreeSetupRow({ item, enter }: { item: Extract<Item, { kind: 'worktree_setup' }>; enter?: true }) {
  const { answerSetup } = useContext(LocalCardsContext);
  return <WorktreeSetupCard item={item} onAnswer={choice => answerSetup(item.requestId, choice)} />;
}
function BtwCardRow({ item, enter }: { item: Extract<Item, { kind: 'btw' }>; enter?: true }) {
  const { closeBtw, retryBtw } = useContext(LocalCardsContext);
  return <div data-enter={enter}><BtwCard item={item} onClose={() => closeBtw(item.key)} onRetry={() => retryBtw(item.key)} /></div>;
}

// ExitPlanMode: the plan is the thing being decided, so it gets room to read (tall body, larger type) and a full-size dialog
// that carries the same decision buttons. The footer stays outside the scroll area, so the answer is never scrolled away.
type PlanAnswer = { mode?: string; message?: string; allowTool?: boolean; permanent?: boolean; handoff?: boolean };
// `keys`: the key labels when this card answers to the pane's keys; `revise`: bumped by the key that opens 수정 요청….
function PlanActions({ modes, choices = true, handoff, onAnswer, onBack, keys, revise = 0 }: { modes: string[]; choices?: boolean; handoff?: string; onAnswer(allow: boolean, answer?: PlanAnswer): void; onBack?(): void; keys?: CardKeyLabels; revise?: number }) {
  const [revising, setRevising] = useState(false), [note, setNote] = useState(''), feedback = note.trim();
  const revised = useRef(revise); useEffect(() => { if (revise !== revised.current) { revised.current = revise; setRevising(true); } }, [revise]);
  if (revising) return <footer className="plan-revise">
    <label htmlFor="plan-feedback">{choices ? '어떻게 고치면 좋을지 알려 주세요' : '다음 메시지로 어떻게 고칠지 알려 주세요'}</label>
    <textarea id="plan-feedback" autoFocus rows={3} maxLength={4000} value={note} placeholder="예: 2단계는 기존 API를 유지하는 쪽으로 다시 설계해 주세요. 테스트 계획도 추가해 주세요."
      onChange={event => setNote(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing && feedback) { event.preventDefault(); onAnswer(false, { message: feedback }); } else if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); setRevising(false); } }} />
    <div className="plan-actions">
      <button type="button" className="plan-back" onClick={() => setRevising(false)}>취소</button>
      <button type="button" onClick={() => onAnswer(false)} title="의견 없이 계획을 반려합니다">의견 없이 반려</button>
      <button type="button" className="primary" disabled={!feedback} onClick={() => onAnswer(false, { message: feedback })}>{choices ? '의견 보내고 다시 계획' : '의견 보내고 다음 메시지로'}<CardKey label={keys && 'Ctrl/⌘+Enter'} /></button>
    </div>
  </footer>;
  // Like Claude Code: the ways to approve differ only in the permission mode the run continues in. Auto (the CLI decides) is the default
  // choice; "edits allowed" lets file edits through and still asks for commands; Bypass asks nothing. Without auto mode the edit choice becomes the primary one.
  const { auto, edits, bypass } = planApprovals(modes);
  // An ACP agent's plan has no permission mode to pick. A revision is the next user message, not a mode choice.
  if (!choices) return <footer className="plan-actions">
    {onBack && <button type="button" className="plan-back" onClick={onBack}>돌아가기</button>}
    <button type="button" className="secondary plan-back" onClick={() => setRevising(true)} title="계획을 반려하고, 적은 내용을 다음 메시지로 보냅니다.">수정 요청…<CardKey label={keys?.more} /></button>
    {keys && !onBack && !noKeyboard() && <span className="card-key-note">거부하고 중단<kbd>Esc</kbd></span>}
    <button type="button" className="secondary" onClick={() => onAnswer(false)} title="계획을 반려합니다.">거부</button>
    {handoff && <button type="button" className="secondary" onClick={() => onAnswer(true, { handoff: true })} title="계획서와 조사 요약을 새 채팅으로 전달">{handoff}로 전달</button>}
    <button type="button" className="primary" onClick={() => onAnswer(true)} title="계획대로 실행합니다.">승인<CardKey label={keys?.allow} /></button>
  </footer>;
  return <footer className="plan-actions">
    {onBack && <button type="button" className="plan-back" onClick={onBack}>돌아가기</button>}
    <button type="button" className="secondary plan-back" onClick={() => setRevising(true)}>수정 요청…<CardKey label={keys?.more} /></button>
    {keys && !onBack && !noKeyboard() && <span className="card-key-note">거부하고 중단<kbd>Esc</kbd></span>}
    {handoff && <button type="button" className="secondary" onClick={() => onAnswer(true, { handoff: true })} title="계획서와 조사 요약을 새 채팅으로 전달">{handoff}로 전달</button>}
    {bypass && <button type="button" className="secondary" style={{ color: permissionModeColor('bypassPermissions') }} onClick={() => onAnswer(true, { mode: 'bypassPermissions' })} title="확인 없이 모두 실행">Bypass로 승인</button>}
    {edits && <button type="button" className={auto ? 'secondary' : 'primary'} onClick={() => onAnswer(true, { mode: 'acceptEdits' })} title="파일 편집 자동 허용, 명령 실행 확인">편집 허용으로 승인<CardKey label={auto ? keys?.allowMore : keys?.allow} /></button>}
    {auto && <button type="button" className="primary" onClick={() => onAnswer(true, { mode: 'auto' })} title="CLI 자동 승인 판단">자동 모드로 승인<CardKey label={keys?.allow} /></button>}
  </footer>;
}
// The dialog of a long plan lists its `##` sections down the side (the one in view is lit) so it can be jumped through; the card itself is just the plan.
function usePlanSpy(count: number) {
  const body = useRef<HTMLDivElement>(null), [active, setActive] = useState(0);
  const sectionsOf = () => [...(body.current?.querySelectorAll<HTMLElement>(':scope > [data-plan-section]') ?? [])];
  const onScroll = () => {
    const el = body.current; if (!el) return;
    let at = 0; sectionsOf().forEach((node, index) => { if (node.offsetTop <= el.scrollTop + 12) at = index; });
    if (el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 4) at = count - 1;
    setActive(at);
  };
  const go = (index: number) => { const el = body.current, node = sectionsOf()[index]; if (el && node) el.scrollTo({ top: node.offsetTop - 4, behavior: calm() ? 'auto' : 'smooth' }); setActive(index); };
  return { body, active, onScroll, go };
}
// The plan reads top to bottom as written (no folding, no section chips); the title sits in the header and the decision stays under the body.
function PlanCard({ plan, modes, choices, handoff, onAnswer, keys, order, onInterrupt }: { plan: string; modes: string[]; choices?: boolean; handoff?: string; onAnswer(allow: boolean, always: boolean, answers?: undefined, extra?: PlanAnswer): void; keys?: CardKeyBinding; order?: string; onInterrupt?(): void }) {
  const played = usePlayedEntrance();
  const [open, setOpen] = useState(false), lines = plan.split('\n').length;
  const { title, sections } = useMemo(() => planSections(plan), [plan]);
  const body = useMemo(() => sections.map(section => section.title ? `## ${section.title}\n\n${section.body}` : section.body).join('\n\n'), [sections]);
  const titledAt = sections.flatMap((section, index) => section.title ? [index] : []), outline = titledAt.length > 2 && lines > 40;
  const dialog = usePlanSpy(sections.length);
  const toc = useEdgeResize({
    storageKey: 'ade.chat.planToc', min: 160, max: 420, fallback: 220, sign: 1, reserve: 360,
    rowOf: el => el.closest<HTMLElement>('.plan-modal-main'),
    measure: el => el.parentElement?.querySelector<HTMLElement>('.plan-modal-toc')?.getBoundingClientRect().width ?? 220,
  });
  const decide = (allow: boolean, extra?: PlanAnswer) => onAnswer(allow, false, undefined, extra);
  // The pane's keys: the primary approval, the other approval (편집 허용 when auto is the primary), 수정 요청…, and Esc refuses and stops like the approval card.
  const [revise, setRevise] = useState(0), root = useRef<HTMLDivElement>(null), { auto, edits } = planApprovals(modes);
  useCardBinding(keys, { allow: () => decide(true, choices === false ? undefined : { mode: auto ? 'auto' : 'acceptEdits' }), allowMore: choices !== false && auto && edits ? () => decide(true, { mode: 'acceptEdits' }) : undefined,
    more: () => setRevise(value => value + 1), deny: () => { decide(false); onInterrupt?.(); }, focus: () => root.current?.querySelector<HTMLElement>('footer button')?.focus() });
  return <div ref={root} className="chat-approval chat-plan" {...played} data-keys-target={keys && order ? '' : undefined} role="alertdialog" aria-label="계획 검토">
    <header><span className="plan-label"><Icon name="plan" size={15} /><strong>계획 검토</strong>{order && <span className="chat-card-order">{order}</span>}</span><span className="plan-title" data-tip-overflow="">{title ? inline(title) : '이 계획대로 진행할까요?'}</span>
      <span className="plan-head-end"><IconButton icon="copy" label="계획 복사" onClick={() => copyText(plan)} /><IconButton icon="maximize" label="크게 보기" onClick={() => setOpen(true)} /></span></header>
    <div className="chat-plan-body"><Markdown text={body} /></div>
    <PlanActions modes={modes} choices={choices} handoff={handoff} onAnswer={decide} keys={open ? undefined : keys?.labels} revise={revise} />
    {open && <Modal className="plan-modal" labelledBy="plan-title" onClose={() => setOpen(false)}>
      <header><span className="plan-label"><Icon name="plan" size={15} /><strong>계획 검토</strong></span><h2 id="plan-title">{title ? inline(title) : '이 계획대로 진행할까요?'}</h2>
        <span className="plan-head-end"><IconButton icon="copy" label="계획 복사" onClick={() => copyText(plan)} /><IconButton icon="x" label="닫기" onClick={() => setOpen(false)} /></span></header>
      <div className="plan-modal-main" style={panelWidthStyle('--plan-toc-w', toc.width)}>
        {outline && <nav className="plan-modal-toc" aria-label="계획 목차">{titledAt.map(index => <button key={index} type="button" aria-current={dialog.active === index || undefined} onClick={() => dialog.go(index)}>{sections[index].title}</button>)}</nav>}
        {outline && <PanelResizer label="목차 너비 조절 (더블클릭: 기본값)" edge="end" resize={toc} min={160} max={420} />}
        <div className="plan-modal-body" ref={dialog.body} onScroll={dialog.onScroll}>
          {sections.map((section, index) => <section key={index} data-plan-section>{section.title && <h2>{section.title}</h2>}<Markdown text={section.body} /></section>)}
        </div>
      </div>
      <PlanActions modes={modes} choices={choices} handoff={handoff} onAnswer={decide} onBack={() => setOpen(false)} keys={keys?.labels} revise={revise} />
    </Modal>}
  </div>;
}

// explain: the agent reads a reason with a refusal (Claude), so "다르게 하기…" can turn the request down and say what to do instead, like the
// terminal's "No, and tell Claude what to do differently". Codex and Grok Build take only allow/decline.
// A Write preview's header names the file once (relative to the chat folder), whether it is new or replaces one, and its length.
const writeLabel = (file: string, content: string, exists?: boolean) => {
  const lines = content ? content.replace(/\n+$/, '').split('\n').length : 0;
  return [file, exists === true ? '덮어쓰기' : exists === false ? '새 파일' : '', `${lines.toLocaleString()}줄`].filter(Boolean).join(', ');
};
// The client selects review IDs. The server keeps the original actions and validates the selection.
export function BlockedCard({ items, onAllow, onDismiss, codexReviews, retryLocked }: { items: BlockedAction[]; onAllow?(ids: string[], retry: boolean): Promise<unknown>; onDismiss?(ids: string[]): void; codexReviews?: Record<string, string>; retryLocked?: boolean }) {
  const played = usePlayedEntrance();
  const cwd = useContext(CwdContext), [hidden, setHidden] = useState<ReadonlySet<string>>(new Set()), [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set()), [busy, setBusy] = useState(false);
  const shown = items.filter(item => !hidden.has(item.toolUseId));
  if (!shown.length) return null;
  const canPick = (item: BlockedAction) => Boolean(onAllow && (!codexReviews || Object.hasOwn(codexReviews, item.toolUseId)));
  const selectable = shown.filter(canPick), chosen = selectable.filter(item => !skipped.has(item.toolUseId));
  const toggle = (id: string) => setSkipped(current => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; });
  const run = async (retry: boolean) => { if (!onAllow || !chosen.length) return; setBusy(true); try { await onAllow(chosen.map(item => item.toolUseId), retry); } finally { setBusy(false); } };
  const canRule = !codexReviews && chosen.length > 0 && chosen.every(item => item.rules.length) && chosen.some(item => !item.allowed);
  const canAct = Boolean(onAllow && selectable.length);
  return <div className="chat-approval chat-blocked" {...played} role="region" aria-label="자동 모드가 차단한 작업">
    <header><Icon name="block" size={15} /><strong>자동 모드가 작업 {shown.length}개를 차단했습니다</strong><span>분류기가 위험하다고 판단해 실행하지 않았습니다</span></header>
    <div className="chat-approval-body">
      <ul className="chat-blocked-list">{shown.map(item => {
        const summary = toolSummary(item.tool, item.input, cwd);
        const main = <span className="chat-blocked-main"><b>{toolLabel(item.tool)}</b>{summary && <code title={summary}>{summary}</code>}</span>;
        return <li key={item.toolUseId}>
          {canPick(item) ? <label><input type="checkbox" checked={!skipped.has(item.toolUseId)} disabled={busy} onChange={() => toggle(item.toolUseId)} />{main}</label> : main}
          <small>{item.reason ? `사유: ${item.reason}` : '분류기가 사유를 알려 주지 않았습니다'}{onAllow && !codexReviews && (item.allowed ? ', 허용됨, 아직 다시 시도하지 않음' : item.rules.length ? `, 허용 규칙 ${item.rules.join(', ')}` : ', 규칙으로 만들 수 없어 메시지로만 승인합니다')}</small>
          {codexReviews && canPick(item) && <details className="chat-tool-result"><summary>검토한 작업</summary><CodeBlock code={codexReviews[item.toolUseId]} lang="json" /></details>}
        </li>;
      })}</ul>
      {canAct && <p className="chat-blocked-note">{codexReviews ? retryLocked ? '설정 변경 또는 컨텍스트 압축이 끝나면 다시 시도할 수 있습니다.' : '선택한 작업에만 동의를 전달합니다. Codex는 재시도 전에 이 작업을 다시 심사합니다.' : '승인은 이 채팅에서만 적용되고 설정 파일에는 저장되지 않습니다.'}</p>}
    </div>
    <footer>
      <button type="button" className={canAct ? 'secondary approval-explain' : 'secondary'} disabled={busy} onClick={() => { const ids = shown.map(item => item.toolUseId); setHidden(current => new Set([...current, ...ids])); onDismiss?.(ids); }} title="카드 닫기, 차단 유지">{canAct ? '무시' : '닫기'}</button>
      {canAct && !codexReviews && <button type="button" disabled={busy || !canRule} onClick={() => void run(false)} title={canRule ? '이 채팅에서만 허용, 자동 재시도 없음' : '규칙 등록 불가, 승인 후 재시도 필요'}>승인만</button>}
      {canAct && <button type="button" className="primary" disabled={busy || retryLocked || !chosen.length} onClick={() => void run(true)}>승인하고 다시 시도</button>}
    </footer>
  </div>;
}
// `keys`: this is the card the pane's keys answer (the oldest waiting one, ChatKeys.tsx); `order`: "1/3" when several wait.
export function ApprovalCard({ approval, modes, settings, claude, autoMode, handoff, asker, askerColor, onAnswer, onInterrupt, trust, keys, order }: { approval: Approval; modes: string[]; settings: Settings; claude?: boolean; handoff?: string; autoMode?: 'now' | 'nextTurn'; asker?: SubAgent; askerColor?: string; onAnswer(allow: boolean, always: boolean, answers?: Record<string, string[]>, extra?: PlanAnswer): void; onInterrupt(): void; trust?(entry: McpTrust): void; keys?: CardKeyBinding; order?: string }) {
  const played = usePlayedEntrance();
  const [menu, setMenu] = useState<{ right: number; bottom: number } | null>(null), caret = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null), menuOpen = menu !== null;
  useEffect(() => { if (menuOpen) list.current?.querySelector('button')?.focus(); }, [menuOpen]);
  // The card clips what overflows it (and is a size container, which moves `fixed` boxes with it), so the menu goes to the body, placed on screen above the caret.
  const toggleMenu = () => setMenu(open => { const box = caret.current?.getBoundingClientRect(); return open || !box ? null : { right: window.innerWidth - box.right, bottom: window.innerHeight - box.top + 6 }; });
  // The menu next to 허용 (which allows this request only): this chat keeps allowing the tool (Claude; the other agents' own session allow), or an MCP tool / server is trusted for good in the settings.
  const trustAnd = (entry: McpTrust) => { setMenu(null); trust?.(entry); onAnswer(true, false); };
  if (approval.questions?.length) return <QuestionCard questions={approval.questions} title={approval.tool === 'AskUserQuestion' ? '질문' : approval.tool} onAnswer={onAnswer} onInterrupt={onInterrupt} keys={keys} order={order} />;
  // Claude's ExitPlanMode and the ACP create_plan ('계획 승인') read the same; only an ExitPlanMode (Claude, and Codex through chat-rpc.js) picks the mode it continues in.
  if ((approval.tool === 'ExitPlanMode' || approval.tool === '계획 승인') && typeof approval.input?.plan === 'string') return <PlanCard plan={approval.input.plan} modes={modes} choices={approval.tool === 'ExitPlanMode'} handoff={handoff} onAnswer={onAnswer} keys={keys} order={order} onInterrupt={onInterrupt} />;
  const cwd = useContext(CwdContext), input = approval.input ?? {}, canAlways = approval.suggestions.length > 0, hasMenu = claude || canAlways || (!!approval.mcp && !!trust), summary = toolSummary(approval.tool, input, cwd), filePath = String(input.file_path ?? '');
  // An ACP agent names a shell request by the whole command ("`…`"): the header keeps one line of it, and the body shows all of it.
  const longTitle = !SHELLS[approval.tool] && (approval.tool.length > 60 || approval.tool.includes('\n'));
  const written = approval.tool === 'Write' && typeof input.content === 'string' ? input.content : null;
  // The same diff view as the Edit tool card (only what changes, coloured), not the whole old text as removed and the new as added.
  const changed = approval.tool === 'Edit' && typeof input.old_string === 'string' && typeof input.new_string === 'string' ? { from: input.old_string as string, to: input.new_string as string } : null;
  // The pane's keys (never a plain Enter): allow once, allow for the session, open the ▾ menu (MCP trust), Esc refuses and stops; Tab from nowhere lands on 거부.
  const allowSession = claude || canAlways ? () => { setMenu(null); claude ? onAnswer(true, false, undefined, { allowTool: true }) : onAnswer(true, true); } : undefined, root = useRef<HTMLDivElement>(null);
  useCardBinding(keys, { allow: () => onAnswer(true, false), allowMore: allowSession, more: hasMenu ? () => { if (!menuOpen) toggleMenu(); } : undefined, deny: () => { onAnswer(false, false); onInterrupt(); }, focus: () => root.current?.querySelector<HTMLElement>('footer button')?.focus() });
  return <div ref={root} className="chat-approval" {...played} data-keys-target={keys && order ? '' : undefined} role="alertdialog" aria-label={`${approval.tool.slice(0, 80)} 실행 승인`}>
    <header className="chat-approval-head"><Icon name="alert" size={15} /><strong className="chat-approval-tool" title={longTitle ? approval.tool : undefined}>{approval.tool}</strong><span className="chat-approval-note">실행하려면 허용이 필요합니다</span>{order && <span className="chat-card-order">{order}</span>}
      {asker && <span className="chat-approval-agent" style={dotStyle(askerColor)}><i className="chat-agent-dot" /><span className="chat-agent-type">{asker.type}</span><span className="chat-approval-agent-name"><b>{asker.description || '서브에이전트'}</b>의 요청</span></span>}</header>
    <div className="chat-approval-body">{SHELLS[approval.tool] ? <>{typeof input.description === 'string' && input.description && <p className="chat-approval-desc">{input.description}</p>}<CodeBlock code={String(input.command ?? '')} lang={SHELLS[approval.tool]} /></> : longTitle ? <CodeBlock code={approval.tool} lang="shell" /> : written === null && changed === null && <p className="chat-approval-line">{summary}</p>}
      {approval.tool === 'NotebookEdit' && notebookCell(input) && <div className="chat-approval-preview"><CodeBlock code={clip(notebookCell(input)!.code)} lang={notebookCell(input)!.label} syntax={notebookCell(input)!.syntax} /></div>}
      {written !== null && <div className="chat-approval-preview"><CodeBlock code={clip(written)} lang={writeLabel(summary, written, approval.exists)} syntax={filePath} /></div>}
      {changed !== null && <div className="chat-approval-diff"><ChatDiff named from={changed.from} to={changed.to} path={filePath || 'edit'} settings={settings} /></div>}</div>
    <footer>
      <button type="button" onClick={() => { onAnswer(false, false); onInterrupt(); }}>거부<CardKey label={keys?.labels.deny} /></button>
      {autoMode && approval.tool !== 'ExitPlanMode' && approval.tool !== 'AskUserQuestion' && approval.tool !== '계획 승인' &&
        <button type="button" onClick={() => onAnswer(true, false, undefined, { mode: 'auto' })} title={autoMode === 'now' ? '현재 요청을 허용하고 이 채팅을 자동 모드로 전환합니다' : '현재 요청을 허용하고 이 채팅의 다음 응답부터 자동 모드를 적용합니다'}>자동 모드로 변경</button>}
      <div className="approve-split">
        <button type="button" className="primary" onClick={() => onAnswer(true, false)} title={keys ? `이번 한 번 허용 (${keys.labels.allow})` : undefined}>허용<CardKey label={keys?.labels.allow} /></button>
        {hasMenu && <button type="button" ref={caret} className="primary approve-caret" aria-label="허용 방식 선택" title={keys ? `허용 방식 선택 (${keys.labels.more})` : undefined} aria-haspopup="menu" aria-expanded={menuOpen} onClick={toggleMenu}><Icon name="chevronDown" size={14} /></button>}
        {menu && createPortal(<><button type="button" className="context-dismiss" aria-label="메뉴 닫기" tabIndex={-1} onClick={() => setMenu(null)} />
          <div ref={list} className="menu approve-menu" role="menu" style={menu} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setMenu(null); } }}>
            {(claude || canAlways) && <button type="button" role="menuitem" onClick={() => { setMenu(null); claude ? onAnswer(true, false, undefined, { allowTool: true }) : onAnswer(true, true); }}>이 세션에서 허용{keys && <kbd>{keys.labels.allowMore}</kbd>}</button>}
            {approval.mcp && trust && <>
              <button type="button" role="menuitem" onClick={() => trustAnd({ server: approval.mcp!.server, tool: approval.mcp!.tool })}>이 도구 신뢰</button>
              <button type="button" role="menuitem" onClick={() => trustAnd({ server: approval.mcp!.server })}>이 MCP 신뢰</button>
            </>}
          </div></>, document.body)}
      </div>
    </footer>
  </div>;
}

const fileData = (file: File) => new Promise<Attachment>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => { const url = String(reader.result), data = url.slice(url.indexOf(',') + 1); resolve({ mime: file.type, data, url }); };
  reader.onerror = () => reject(reader.error); reader.readAsDataURL(file);
});

// Images of a sent message: thumbnails that open large, or just the count when the thread came from somewhere that kept no pictures.
function UserImages({ previews, count }: { previews?: string[]; count: number }) {
  const media = useMediaMenu();
  if (!previews?.length) return count > 0 ? <small className="chat-images"><Icon name="copy" size={11} />이미지 {count}장</small> : null;
  return <>
    <div className="chat-user-images" style={{ '--cols': previews.length === 4 ? 2 : Math.min(previews.length, 3), '--tile': previews.length === 1 ? '220px' : undefined } as CSSProperties}>{previews.map((url, index) => <ImageThumbnail photo={{ src: originalOf(url), alt: `첨부 이미지 ${index + 1}` }} key={index} title="크게 보기" aria-label={`첨부 이미지 ${index + 1} 크게 보기`} onContextMenu={media.open(originalOf(url), 'image')}><img src={url} alt={`첨부 이미지 ${index + 1}`} /></ImageThumbnail>)}</div>
    {media.menu}
  </>;
}

// How long the input may sit unfocused before the composer folds to one line.
const COMPACT_DELAY = 4000;
// How long after the server's answer an optimistic item or setting may wait for the server's own (events can trail the answer on a remote link).
const PENDING_GRACE_MS = 3000;
let flipSeq = 0;
// The composer's controls that slide between the one-line and full layouts (menus inside popovers or the settings panel stay put).
const FLIP_ITEMS = '.chat-attach, .chat-input-row, .chat-mode, .chat-model, .effort-wrap, .chat-ring, .chat-send, .chat-tune, .chat-switch, .chat-max, .chat-foot-note, .chat-model-config';
type FlipSnapshot = { root: DOMRect; items: Map<Element, DOMRect> };
const flipTargets = (root: HTMLElement) => [...root.querySelectorAll(FLIP_ITEMS)].filter(el => !el.closest('.chat-tune-panel, [popover]') && el.getClientRects().length > 0);
function flipSnapshot(root: HTMLElement | null): FlipSnapshot | null {
  if (!root || root.hidden) return null;
  return { root: root.getBoundingClientRect(), items: new Map(flipTargets(root).map(el => [el, el.getBoundingClientRect()])) };
}
// FLIP between the two composer layouts. The box animates its height; every control starts where it was and glides to its new place. Positions are taken from the box's
// bottom-left corner, because both layouts keep their rows on the bottom edge (justify/align flex-end), so they stay put relative to it while the height moves.
// A control that changed size (label ↔ icon) also fades up; one that only exists in the new layout fades and scales in.
function playFlip(root: HTMLElement, from: FlipSnapshot): Promise<unknown> {
  const flips = (el: Element) => el.getAnimations().filter(animation => animation.id === 'composer-flip');
  for (const el of [root, ...flipTargets(root)]) flips(el).forEach(animation => animation.cancel());
  const to = root.getBoundingClientRect(), duration = 360, easing = 'cubic-bezier(.22, 1, .36, 1)';
  const running: Animation[] = [];
  if (Math.abs(from.root.height - to.height) > .5) running.push(root.animate([{ height: `${from.root.height}px` }, { height: `${to.height}px` }], { id: 'composer-flip', duration, easing }));
  for (const el of flipTargets(root)) {
    const now = el.getBoundingClientRect(), was = from.items.get(el);
    if (!was) { running.push(el.animate([{ opacity: 0, transform: 'scale(.92)' }, { opacity: 1, transform: 'none' }], { id: 'composer-flip', duration: 240, delay: 100, easing, fill: 'backwards' })); continue; }
    const dx = (was.left - from.root.left) - (now.left - to.left), dy = (was.bottom - from.root.bottom) - (now.bottom - to.bottom), resized = Math.abs(was.width - now.width) > 2;
    if (Math.abs(dx) < .5 && Math.abs(dy) < .5 && !resized) continue;
    running.push(el.animate([{ transform: `translate(${dx}px, ${dy}px)`, opacity: resized ? .4 : 1 }, { transform: 'none', opacity: 1 }], { id: 'composer-flip', duration, easing }));
  }
  return Promise.allSettled(running.map(animation => animation.finished));
}

// Text streaming has no work for a hidden pane's UI. Keep folding it into the model, but publish state, approvals,
// turn boundaries, tool events and interactive blocks so background actions and notifications still work.
function onlyTranscriptText(message: any) {
  if (message.type !== 'chat/event') return false;
  const event = message.event;
  if (event?.kind === 'delta') return ['start', 'text', 'thinking', 'thinkingTokens'].includes(event.phase);
  return event?.kind === 'message' && Array.isArray(event.blocks) && event.blocks.every((block: Block) =>
    block?.type === 'thinking' || (block?.type === 'text' && !block.questions?.length &&
      !/^\s*(```+|~~~+)\s*(ade-ui|ade-media|ade-compare|ui)\b/m.test(block.text)));
}

export function ChatPane({ leaf, focused, zoomed, visible, ctx, onFocus, onZoom, onSplit, embed, runnerName, dockTop, orchDock, side, quote, onQuoted }: Props) {
  // The chat went on with another tool (server chat-cross.js) and the leaf does not say so yet. `leaf`: what it said then; once it says something else, it is right again.
  const [crossed, setCrossed] = useState<{ leaf?: string; agent: ChatAgent } | null>(null), [attachTurn, setAttachTurn] = useState(0), crossing = useRef(false), leafAgent = useRef(leaf.agent); leafAgent.current = leaf.agent;
  useEffect(() => setCrossed(null), [leaf.id, leaf.agent]);
  const id = leaf.id, cwd = leaf.cwd || ctx.root, agent = (crossed && crossed.leaf === leaf.agent ? crossed.agent : leaf.agent ?? 'claude') as ChatAgent /* a retired chat (Cursor) is read only: its agent is only ever sent back to the server as stored */, retired = isRetiredAgent(leaf.agent), agentLabel = agent === 'claude' ? 'Claude Code' : agent === 'codex' ? 'Codex' : agent === 'grok' ? 'Grok Build' : 'Cursor (지원 종료)';
  type AgentModels = { models: Record<string, string>; catalog: CatalogModel[] };
  // A remote device starts from the lists it kept (transport.ts cachedCall); kept per chat, as the chat's account decides what the list holds.
  const modelsKey = { projectId: ctx.projectId, agent, id }; // a chat's own account decides the list (Mythos only where the account has it), so the kept answer is per chat
  const [agentModels, setAgentModels] = useState<AgentModels>(() => ({ models: {}, catalog: [], ...cached<AgentModels>('chat/models', modelsKey) }));
  const [modelProbeStatus, setModelProbeStatus] = useState<'pending' | 'ready' | 'failed'>('pending');
  const [view, setView] = useState<ChatView>(emptyView), viewRef = useRef(view);
  const visibleRef = useRef(visible); visibleRef.current = visible;
  // Sidebar and header: rename → AI/agent title → first non-slash prompt since the last /clear.
  const title = (view.state.chatTitle ?? '').slice(0, 60);
  // An empty title before the replay is not a cleared chat: the sidebar may already hold the one the PC sent with the chat's state (Workspace.tsx onChatState).
  useEffect(() => { if (title || view.ready) ctxRef.current.onTitle(id, title); }, [id, title, view.ready]);
  const imageInput = useRef<HTMLInputElement>(null), fileInput = useRef<HTMLInputElement>(null);
  const [reply, setReply] = useState(''); // what the next message replies to (chat-reply.ts)
  const [text, setText] = useState(''), [stash, setStash] = useState(''), [stashImages, setStashImages] = useState<Attachment[]>([]), [recall, setRecall] = useState<{ at: number; draft: string } | null>(null), [images, setImages] = useState<Attachment[]>([]), [shrinking, setShrinking] = useState(0), [queue, setQueue] = useState<{ text: string; images: Attachment[]; draft?: string; now?: boolean }[]>([]);
  useEffect(() => {
    const saved = loadChatDevDraft(ctx.projectId, id);
    if (saved) setText(current => current || saved);
  }, [ctx.projectId, id]);
  useEffect(() => {
    const timer = setTimeout(() => saveChatDevDraft(ctx.projectId, id, text), 200);
    return () => clearTimeout(timer);
  }, [ctx.projectId, id, text]);
  const [queueSending, setQueueSending] = useState(false);
  const [attachingPaste, setAttachingPaste] = useState(false);
  const pasteUploads = useRef({ pending: 0, tail: Promise.resolve() });
  // 무시한 차단 항목: 질문 카드가 뜨는 동안 BlockedCard가 언마운트되므로 카드 안이 아니라 여기에 기억해, 질문에 답한 뒤 다시 나타나지 않게 한다.
  const [dismissedBlocked, setDismissedBlocked] = useState<ReadonlySet<string>>(new Set());
  // Pictures of a steering message: the server keeps them only while the turn has not taken the message in, so the composer remembers them by uuid to restore them on withdraw (↑).
  const pendingSteers = useRef(new Map<string, { text: string; images: Attachment[] }>()), queuedSteers = useRef(new Map<string, { text: string; images: Attachment[] }>());
  const [commands, setCommands] = useState<CommandInfo[]>([]), [menuAt, setMenuAt] = useState(0), [openError, setOpenError] = useState(''), [user, setUser] = useState(''), [away, setAway] = useState(false);
  const greeting = useMemo(() => pickGreeting(user), [user, id]);
  const [foot, setFoot] = useState<HTMLDivElement | null>(null), fitSig = useRef(''), flipping = useRef(0), tunePanel = `chat-tune-${useId()}`, scroller = useRef<HTMLDivElement>(null), thread = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null), stick = useRef(true), jump = useRef(false), ctxRef = useRef(ctx); ctxRef.current = ctx;
  // Files dragged over the pane. enter/leave also fire for every child on the way, so they are counted; a drop or drag that ends anywhere resets it.
  const [dropping, setDropping] = useState(false), dragDepth = useRef(0);
  const isFileDrag = (event: { dataTransfer: DataTransfer }) => event.dataTransfer.types.includes('Files');
  useEffect(() => {
    const stop = () => { dragDepth.current = 0; setDropping(false); };
    window.addEventListener('drop', stop, true); window.addEventListener('dragend', stop, true);
    return () => { window.removeEventListener('drop', stop, true); window.removeEventListener('dragend', stop, true); };
  }, []);
  const [pin, setPin] = useState<{ key: string; text: string } | null>(null);
  const syncPin = useCallback(() => {
    const root = scroller.current; if (!root?.clientHeight) return;
    const edge = root.getBoundingClientRect().top + 4;
    let hit: HTMLElement | null = null;
    // From the newest up: the first one above the edge is the pin. Walking down from the top measured every older request, which also forced turns that are
    // out of view (content-visibility) to lay out on every scroll.
    const nodes = root.querySelectorAll<HTMLElement>('[data-user-key]');
    for (let at = nodes.length - 1; at >= 0; at--) if (nodes[at].getBoundingClientRect().bottom <= edge) { hit = nodes[at]; break; }
    const key = hit?.dataset.userKey ?? '', text = hit?.dataset.userPreview ?? '';
    setPin(current => current?.key === key && current.text === text ? current : key && text ? { key, text } : null);
  }, []);
  // Following the bottom: content growth glides the view down a fraction of the gap per frame instead of snapping a line at a time. Only the user's own
  // scrolling (wheel, touch, keys, scrollbar) lets go, so a fold collapsing or a block growing never unpins it; reaching the bottom pins it again.
  const follow = useRef(0), pinFrame = useRef(0), readingTool = useRef(false);
  const viewport = useRef({ width: 0, height: 0 });
  const readingPosition = useRef<ChatScrollPosition | null>(null), restoredTop = useRef<number | null>(null);
  const windowBlurred = useRef(false);
  const following = useCallback(() => stick.current && (ctxRef.current.settings.chatAutoScroll || jump.current), []);
  const followBottom = useCallback(() => {
    if (!following() || follow.current) return;
    // Eases toward the bottom in time (not per frame, so a 120 Hz screen is as fast as a 60 Hz one) and keeps the fractional position, so a new line glides in.
    let lastAt = 0, at = -1;
    const step = (now = performance.now()) => {
      follow.current = 0;
      const element = scroller.current; if (!element || !stick.current) return;
      if (!element.clientHeight) return;
      const gap = element.scrollHeight - element.clientHeight - element.scrollTop;
      if (gap <= 1) { jump.current = false; return; }
      const dt = Math.min(48, lastAt ? now - lastAt : 16.7); lastAt = now;
      // A whole history at once (opening, switching back) is not animated.
      if (calm() || gap > element.clientHeight * 1.5) element.scrollTop += gap;
      else {
        if (Math.abs(element.scrollTop - at) > 1.5) at = element.scrollTop; // moved by someone else (layout, the reader): carry on from there
        at += gap * (1 - Math.exp(-dt / 140)); element.scrollTop = at;
      }
      follow.current = requestAnimationFrame(step);
    };
    follow.current = requestAnimationFrame(step);
  }, [following]);
  // A release that moves nothing (a short thread, a click on the blank area, Up at the very top of a fitting thread) emits no scroll event that could pin it
  // again, so following would stay off for good. Shortly after, still sitting at the bottom means the reader never left it.
  const releaseCheck = useRef(0);
  const release = () => {
    stick.current = false; cancelAnimationFrame(follow.current); follow.current = 0;
    clearTimeout(releaseCheck.current);
    releaseCheck.current = window.setTimeout(() => {
      const element = scroller.current;
      if (element && !stick.current && !readingTool.current && element.scrollHeight - element.scrollTop - element.clientHeight < 4) { stick.current = true; setAway(false); followBottom(); }
    }, 150);
  };
  // Server messages arrive per token. They are queued and applied together once per frame (a timer stands in when frames are paused in a hidden
  // window), so a burst costs one render instead of one per message.
  const inbox = useRef<any[]>([]), drainAt = useRef<{ frame: number; timer: ReturnType<typeof setTimeout> | null }>({ frame: 0, timer: null });
  const drain = useCallback((reveal = false) => {
    const at = drainAt.current; cancelAnimationFrame(at.frame); if (at.timer) clearTimeout(at.timer); at.frame = 0; at.timer = null;
    let next = viewRef.current;
    const batch = inbox.current;
    if (!batch.length && !reveal) return;
    inbox.current = [];
    let publish = reveal || visibleRef.current;
    for (const message of batch) {
      if (message.type === 'chat/event') {
        next = reduce(next, message.event);
        publish ||= !onlyTranscriptText(message);
      } else {
        const state: ChatState = message.delta ? { ...next.state, ...message.delta } : message.state;
        // Working-state heartbeats carry live usage. The workspace already receives every one for its sidebar.
        // A transition, question, title or cwd still needs to reach the pane while it is hidden.
        publish ||= state.status !== 'working' || next.state.status !== state.status || next.state.pending !== state.pending ||
          next.state.chatTitle !== state.chatTitle || next.state.cwd !== state.cwd;
        next = { ...next, state };
      }
    }
    viewRef.current = next;
    if (publish) setView(next);
  }, []);
  // A hidden pane does not fold streamed text and live token counts in as they come (each one copied its transcript every 100 ms): they wait in the
  // inbox until something else arrives (a message, a status change, the end of the turn) or the pane is shown.
  const enqueue = (message: any) => {
    inbox.current.push(message);
    const at = drainAt.current;
    if (visibleRef.current && !at.frame) at.frame = requestAnimationFrame(() => drain());
    if (!visibleRef.current && (message.type === 'chat/event' ? message.event?.kind === 'delta' : liveTick(message))) return;
    if (!at.timer) at.timer = setTimeout(drain, 100);
  };
  const chatShown = useRef(false);
  useLayoutEffect(() => {
    if (!visible) return;
    drain(true);
    if (!chatShown.current) { chatShown.current = true; return; }
    // Display:none cancels entrances. Strip their flags when returning so the accumulated transcript appears at once.
    const current = viewRef.current;
    if (!current.items.some(item => item.fresh)) return;
    const next = { ...current, items: current.items.map(item => item.fresh ? { ...item, fresh: false } : item) };
    viewRef.current = next; setView(next);
  }, [visible, drain]);
  useEffect(() => () => { const at = drainAt.current; cancelAnimationFrame(at.frame); if (at.timer) clearTimeout(at.timer); cancelAnimationFrame(follow.current); cancelAnimationFrame(pinFrame.current); }, []);
  const apply = (next: (view: ChatView) => ChatView) => { drain(); const value = next(viewRef.current); viewRef.current = value; setView(value); };
  const [optimistic, setOptimistic] = useState<Optimistic>({}), latest = useRef<Record<string, number>>({}), seq = useRef(0);
  const share = useUsageShare({ id, agent: agent === 'grok' ? 'claude' : agent, account: view.state.account?.id, enabled: agent !== 'grok' && visible && !view.state.apiKey, ready: view.ready, call: ctx.call, projectId: ctx.projectId, refresh: ctx.settings.usageRefresh, status: view.state.status, model: view.state.model, meter: agent === 'claude' ? view.state.costUsd ?? 0 : tokenWeight(view.state.tokens) });
  const setDiffLayout = useCallback((diffLayout: DiffLayoutChoice) => {
    const { settings, onSettingsChange } = ctxRef.current;
    if (settings.diffLayout !== diffLayout) onSettingsChange({ ...settings, diffLayout });
  }, []);
  // What the user just did shows before the PC answers (on a phone that round trip is long): settings picked (`optimistic`), and a message on its way counts as
  // the turn running, until the server's own state and message take over.
  const lastItem = view.items[view.items.length - 1], sending = lastItem?.kind === 'user' && Boolean(lastItem.pending);
  const shownState = withOptimistic(view.state, optimistic), state = sending && shownState.status === 'idle' ? { ...shownState, status: 'working' as const } : shownState, caps = state.capabilities, offered = caps?.permissionModes ?? (isAcpAgent(agent) ? ['default', 'ask', 'plan'] : MODES), modes = embed === 'orchestrator' ? offered.filter(mode => ORCHESTRATOR_MODES.includes(mode)) : shownModes(offered, agent, ctx.settings.chatModesOff?.[agent], state.permissionMode, agent === 'claude' ? ctx.settings.claudeSimpleModes : agent === 'codex' ? ctx.settings.codexSimpleModes : false),
    acpOptions = isAcpAgent(agent) ? (caps?.configOptions ?? []).filter(option => option.id !== 'model' && option.id !== 'mode' && option.category !== 'model' && option.category !== 'mode') : [],
    maxOption = acpOptions.find(option => isAcpMax(option) && option.options.length >= 2), contextOption = acpOptions.find(option => option.id === 'context'), maxContext = !maxOption && contextOption ? contextEnds(contextOption) : null,
    setOption = (configId: string, value: string) => void setChat({ id, configOption: { configId, value } }).catch(ctx.fail),
    aliases = agentModels.models, catalog = caps?.catalog.length ? caps.catalog : agentModels.catalog.length ? agentModels.catalog : agent === 'claude' ? baseCatalog(agentModels.models) : [],
    selectedModel = state.model || aliases[''] || null,
    modelPins = ctx.settings.chatModelPins[agent] ?? [],
    optionsForModel = (model: string | null) => modelOptions(model, catalog, aliases, agent, modelPins), modelChoices = optionsForModel(selectedModel),
    resolvedModelValue = modelOnMenu([selectedModel, aliases['']], modelChoices.map(option => option.value), aliases),
    busy = state.status === 'working' || state.status === 'attention',
    // Grok Build folds a line into the running turn (interject), but only text: with a picture attached Enter stops the turn and sends it at once. Tab still waits.
    // While /compact runs Codex takes nothing into the turn, so Enter is a steer there too (as in Claude Code): the server holds it and sends it when the compaction ends.
    foldIn = view.compacting && agent === 'codex' || caps?.steer !== false && (!isAcpAgent(agent) || !images.length);
  const codexReady = view.ready && state.agent === 'codex';
  const codexEffortPending = agent === 'codex' && (!codexReady || (!caps?.catalog.length && modelProbeStatus !== 'ready'));
  const effortOptions = agent === 'codex' ? codexEffortPending ? [] : caps?.catalog.length ? caps.efforts
    // chat/models has applied these options on the server by the time it answers. The state broadcast can arrive on the next frame.
    : agentModels.catalog.find(item => item.id === selectedModel)?.efforts ?? []
    : caps?.efforts?.length ? caps.efforts : agent === 'claude' ? efforts : caps?.efforts ?? [];

  // Set while a provider switch is under way (close, re-render, the new agent's open); the buttons stay locked so quick clicks cannot interleave sessions.
  const [providerSwap, setProviderSwap] = useState(false);

  // Attach to the server's session: subscribe first, then ask for the stored events; whatever arrived in between is applied after the replay (seq makes that safe).
  const [wanted, setWanted] = useState(!isRemote || visible);
  useEffect(() => { if (visible) setWanted(true); }, [visible]);
  // Saving data: the chat's events reach this device only while the pane is shown (`chat/unwatch` when it is hidden, `chat/open` from where it
  // stood when it shows again); its status keeps coming. `history`: where the turns fetched so far begin, and whether older ones are left.
  const attachRef = useRef<{ reopen(): void; watching: boolean } | null>(null);
  const [history, setHistory] = useState<{ before: number | null; more: boolean }>({ before: null, more: false });
  const olderAhead = useRef<{ before: number; page: Promise<any> } | null>(null);
  useEffect(() => {
    const attached = attachRef.current;
    if (!dataSaver || !attached) return;
    if (!visible && attached.watching) { attached.watching = false; void ctxRef.current.call('chat/unwatch', { id }).catch(() => {}); }
    else if (visible && !attached.watching) attached.reopen();
  }, [visible, id]);
  // It is the same chat, on another tool's process: what is on screen stays until the new one has told its state.
  const cross = (next: ChatAgent) => { crossing.current = true; setCrossed({ leaf: leafAgent.current, agent: next }); ctxRef.current.onAgent?.(id, next); };
  useEffect(() => {
    viewRef.current = emptyView();
    if (!crossing.current) setView(viewRef.current);
    crossing.current = false;
    inbox.current = [];
    // On a phone a chat nobody has looked at yet is not replayed (megabytes over the slow link per hidden tab); only its status reaches the sidebar.
    if (!wanted) return ctx.subscribe(id, message => { if (message.type === 'chat/state') ctxRef.current.onState(id, message.state); else if (message.type === 'chat/agent') cross(message.agent); });
    let alive = true, opened = false; const early: any[] = [];
    const handle = (message: any) => {
      if (message.type === 'chat/event') {
        enqueue(message);
        if (message.event?.kind === 'divider' && message.event.reason === 'clear') { setQueue([]); releaseUiSends(id); }
        const steer = message.event;
        if (steer?.kind === 'steer' && steer.phase === 'queued') {
          const draft = pendingSteers.current.get(steer.clientMessageId);
          if (draft) { queuedSteers.current.set(steer.uuid, draft); pendingSteers.current.delete(steer.clientMessageId); }
        }
        if (steer?.kind === 'steer' && steer.phase === 'applied') queuedSteers.current.delete(steer.uuid);
        if (steer?.kind === 'steer' && steer.phase === 'cancelled') {
          const draft = queuedSteers.current.get(steer.uuid);
          queuedSteers.current.delete(steer.uuid);
          if (!steer.resent && draft) restoreDraft(draft.text, draft.images);
          else if (!steer.resent && typeof steer.text === 'string') setText(current => current || steer.text);
        }
      }
      else if (message.type === 'chat/state') { enqueue(message); ctxRef.current.onState(id, message.state); }
    };
    // One open at a time: a reconnect while the first one is still on its way (a page load sees both) opens once more after it, from where it got.
    let opening = false, again = false;
    const attached: { reopen(): void; watching: boolean } = attachRef.current = { reopen: () => { opened = false; void open(); }, watching: false };
    const open = (): Promise<void> | void => {
      if (opening) { again = true; return; }
      opening = true;
      const fresh = !viewRef.current.ready;
      // Saving data, a fresh pane gets the newest turns only (`outline`); the older ones come with `chat/history` as the reader scrolls up.
      return ctxRef.current.call('chat/open', { id, agent, ...(leaf.cwd ? { path: leaf.cwd } : {}), ...((agent !== 'claude' || ctxRef.current.settings.chatDefaultPermission === 'bypassPermissions') && { defaults: { permissionMode: ctxRef.current.settings.chatDefaultPermission } }), since: fresh ? 0 : viewRef.current.seq, ...(agent === 'codex' && fresh && { modelPreview: true }), ...(isRemote && { slim: true }), ...(dataSaver && fresh && { outline: true }) }).then(replay => {
      if (!alive) return; setProviderSwap(false); setOpenError(''); if (typeof replay.user === 'string') setUser(replay.user);
      attached.watching = true;
      if (dataSaver && !visibleRef.current) { attached.watching = false; void ctxRef.current.call('chat/unwatch', { id }).catch(() => {}); }
      if (fresh) olderAhead.current = null;
      if (fresh) setHistory({ before: typeof replay.before === 'number' ? replay.before : null, more: replay.more === true });
      if (!viewRef.current.ready) apply(() => fromReplay(replay));
      else apply(view => {
        let next = view; for (const event of replay.events ?? []) next = reduce(next, event);
        return { ...next, state: replay.state, approvals: (replay.approvals ?? []).map((item: any) => ({ requestId: item.requestId, tool: item.tool, input: item.input, toolUseId: item.toolUseId, questions: item.questions, suggestions: item.suggestions ?? [], ...(typeof item.exists === 'boolean' && { exists: item.exists }) })) };
      });
      ctxRef.current.onState(id, replay.state); opened = true; for (const message of early.splice(0)) handle(message);
      if (typeof replay.agent === 'string' && replay.agent !== agent) cross(replay.agent);
    }, cause => { if (alive) { setProviderSwap(false); setOpenError(cause instanceof Error ? cause.message : String(cause)); } })
      .finally(() => { opening = false; if (again && alive) { again = false; void open(); } });
    };
    // Saving data, a hidden pane does not catch up on a reconnect: it does when it is shown again.
    const stop = ctx.subscribe(id, message => {
      if (message.type === 'chat/agent') { cross(message.agent); setAttachTurn(turn => turn + 1); return; }
      if (message.type !== 'reconnect') { if (opened) handle(message); else early.push(message); return; }
      if (dataSaver && !visibleRef.current && viewRef.current.ready) { attached.watching = false; return; }
      opened = false; void open();
    });
    void open();
    return () => { alive = false; stop(); if (attachRef.current === attached) attachRef.current = null; };
  }, [id, agent, leaf.cwd, wanted, attachTurn]);

  // One ask per command list, after the replay: a stored chat already knows its CLI's commands, and asking before that (with no names) made the server
  // start a `claude -p` probe and then raced the second, named answer. Keyed by content: `state.slashCommands` is a fresh array on every state message.
  const slashKey = state.slashCommands.join('\n');
  useEffect(() => {
    if (!view.ready || retired) return;
    let alive = true, full = false;
    const input = { projectId: ctxRef.current.projectId, agent, ...(leaf.cwd ? { path: leaf.cwd } : {}) };
    // A remote device holding this list gets `unchanged` back (transport.ts cachedCall).
    void cachedCall<CommandInfo[]>('chat/commands', { ...input, ...(slashKey ? { names: slashKey.split('\n') } : {}) }).then(list => { full = true; if (alive) setCommands(list); }, () => {});
    // Without names the server waits for the CLI's own list (seconds): the first `/` shows the skills from the command files meanwhile.
    if (!slashKey && agent === 'claude') void cachedCall<CommandInfo[]>('chat/commands', { ...input, quick: true }).then(list => { if (alive && !full) setCommands(list); }, () => {});
    return () => { alive = false; };
  }, [agent, leaf.cwd, slashKey, view.ready]);

  // The pane handing focus to the input is not the user choosing it: the composer stays folded until they click, type or tab into it.
  const autoFocus = useRef(false);
  // A runner's field starts disabled while the drawer loads, and so does a side chat's. Leave focus alone if the user has already moved to another input.
  const focusReady = (embed !== 'runner' && embed !== 'side') || view.ready;
  useEffect(() => {
    if (!focused || !visible || !focusReady) return;
    if (embed === 'runner' && (noKeyboard() || document.activeElement?.matches('input, textarea, [contenteditable=true]'))) return;
    autoFocus.current = true; box.current?.focus({ preventScroll: true }); autoFocus.current = false;
  }, [focused, visible, focusReady, embed]);
  // Grok's process takes several seconds to start. Warm it as soon as the pane is on screen, not only once it has focus.
  useEffect(() => { if (isAcpAgent(agent) && view.ready && visible) void ctxRef.current.call('chat/warm', { id }).catch(() => {}); }, [agent, id, view.ready, visible]);
  const [recovering, setRecovering] = useState(false);
  // Cursor changes are applied through its ACP session while it answers too, so nothing is locked: the choice shows at once (`optimistic`) and is taken
  // back if the server refuses it.
  const locked = '';
  // Stable, so the turns' memo is not broken each time `busy` flips.
  const busyRef = useRef(busy), recoveringRef = useRef(false); busyRef.current = busy;
  const recoverSession = useCallback(() => {
    if (recoveringRef.current || busyRef.current) return;
    recoveringRef.current = true; setRecovering(true);
    void ctxRef.current.call('chat/retry', { id }).catch(ctxRef.current.fail).finally(() => { recoveringRef.current = false; setRecovering(false); });
  }, [id]);
  // Prompt caches are per model: switching mid-conversation re-reads the whole context uncached on the next turn.
  // Asked only when there is something to re-read (user/assistant messages or a compact summary since the last /clear; notes and command output are not context). Resolves false when the user cancels
  // or picks "compact first": then /compact runs on the current model and the effect below switches once it finished.
  const compactThenSwitch = useRef<{ model: string; compacts: number; started: boolean } | null>(null);
  const compactCount = useMemo(() => view.items.filter(item => item.kind === 'compact').length, [view.items]);
  async function setChat(input: any, confirmed = false, instant = false) {
    if (!confirmed && input.model && input.model !== resolvedModelValue && input.model !== selectedModel && shown.some(item => item.kind === 'user' || item.kind === 'assistant' || item.kind === 'compact')) {
      const canCompact = available.some(item => item.name === 'compact');
      const choice = await ctx.pick('모델을 바꾸면 프롬프트 캐시가 만료돼요\n다음 메시지에서 대화 전체를 다시 읽어 사용량이 늘 수 있어요.',
        [{ id: 'yes', label: '모델 변경', icon: 'bot' }, ...(canCompact ? [{ id: 'compact', label: '압축하고 전환', icon: 'compress' as const, detail: '요약본만 다시 읽음' }] : []), { id: 'clear', label: '새 대화로 전환', icon: 'chat', detail: '이전 대화 비움' }, { id: 'no', label: '취소' }]);
      if (choice === 'clear') {
        if (busy || queue.length || queueSending) { note('응답이 끝난 뒤 다시 시도하세요.'); return false; }
        if (!await resetChat()) return false;
        await setChat(input, true);
        note(`대화를 비우고 모델을 ${displayModel(input.model, agent)}(으)로 바꿨습니다.`);
        return false;
      }
      if (choice === 'compact') {
        if (busy || queue.length || queueSending) { note('응답이 끝난 뒤 다시 시도하세요.'); return false; }
        compactThenSwitch.current = { model: input.model, compacts: compactCount, started: false };
        await transmit('/compact', []);
        return false;
      }
      if (choice !== 'yes') return false;
    }
    // Every agent: the choice shows at once and is taken back if the server refuses it. A value the server stores in another form (an alias) never matches
    // its state, so it is let go a moment after the answer.
    const patch = optimisticPatch(input), token = ++seq.current;
    const keys = optimisticKeys(patch);
    for (const key of keys) latest.current[key] = token;
    if (keys.length) setOptimistic(current => mergeOptimistic(current, patch));
    const release = () => {
      const done = keys.filter(key => latest.current[key] === token);
      for (const key of done) delete latest.current[key];
      if (done.length) setOptimistic(current => dropOptimistic(current, done));
    };
    const sent = ctx.call('chat/set', input).then(value => { window.setTimeout(release, PENDING_GRACE_MS); return value; }, error => { release(); throw error; });
    // `instant`: the pickers go on (their 변경 line) without waiting for the answer; a refusal is reported and the old value comes back.
    if (!instant) return sent;
    void sent.catch(ctx.fail);
    return true;
  }
  // Drop the optimistic label only once the server state shows the same value, so a late reply cannot flash the previous model.
  useEffect(() => {
    setOptimistic(current => {
      const keys = optimisticKeys(current).filter(key => latest.current[key] !== undefined && optimisticSettled(view.state, current, key));
      if (!keys.length) return current;
      for (const key of keys) delete latest.current[key];
      return dropOptimistic(current, keys);
    });
  }, [view.state]);
  // Handing this chat to an orchestrator, opened from its header (orchestration/SuggestCard.tsx, a card at the end of the conversation). ADE never proposes it by itself.
  // Not while the PC's Orchestrator V1 plugin is off (docs/ORCHESTRATOR.md "V1 동결").
  const [promoting, setPromoting] = useState(false), orchOn = useOrchOn();
  const handable = orchOn && !embed && ctx.projectId !== 'tour' && (agent === 'claude' || agent === 'codex') && can('orch/promote');
  const [statsOpen, setStatsOpen] = useState(false), [modelsOpen, setModelsOpen] = useState(false), [resuming, setResuming] = useState(false), [resumeOpen, setResumeOpen] = useState(false);
  // Opening any chat counts as having tried Chat: the "try Chat" card in CLI terminals stops.
  useEffect(() => { if (ctxRef.current.settings.chatTipPending) ctxRef.current.onSettingsChange({ ...ctxRef.current.settings, chatTipPending: false }); }, []);
  // One-time pointers at the header buttons: the CLI switch whenever the chat is idle, the stats once a request was answered here.
  // Before those, the composer's keys, each right after the user did by mouse what the key does (`picked`, set once the change went through):
  // gone again when a message is sent, and never shown once the key itself was used.
  // 자동 계획 / 계획서 전달 (PlanFlow.tsx): only where a plan has an approval to decide, never in an orchestrator's chat.
  const planFlowOn = state.permissionMode === 'plan' && caps?.planFlow !== false && !embed;
  // What the pointers wait for: a message sent in Plan mode, a model picked in Plan mode, a mode picked. Each is gone again when the next message is sent.
  const [handoffOpen, setHandoffOpen] = useState(false), [planSent, setPlanSent] = useState(false), [planModelPicked, setPlanModelPicked] = useState(false), [modePicked, setModePicked] = useState(false);
  const [answered, setAnswered] = useState(false), [picked, setPicked] = useState('');
  useEffect(() => { if (busy) setAnswered(true); }, [busy]);
  // One pointer at a time in the whole app, after the cards (notices.ts). None while a card waits: the composer it points into is hidden then.
  const hint = useTipNotice(`hint:${leaf.id}`, focused && visible && view.ready && !view.approvals.length ? hintCandidates(ctx.settings, [
    ['keymodel', picked === 'keymodel'], ['keyeffort', picked === 'keyeffort'], ['modeedit', modePicked && !embed], ['keymode', picked === 'keymode'], ['keystash', picked === 'keystash'], ['keyturn', picked === 'keyturn'],
    ['planauto', planFlowOn && planSent], ['planhandoff', planFlowOn && (planSent || planModelPicked)],
    // An embedded chat hides its header (orchestration.css), so the two pointers at it have nothing to point at there.
    ['tocli', !embed && view.state.status === 'idle'], ['stats', !embed && answered && (agent === 'claude' || agent === 'codex') && view.state.sessionId && view.state.status === 'idle'],
  ], noKeyboard()) : []);
  const pickedBy = (name: string) => (done: unknown) => { if (done !== false && hasStarted(viewRef.current.items)) setPicked(name); }; // an empty chat gets no tip about the key either, as it gets no 변경 line
  const hintSeen = (name: string) => { if (!ctx.settings.hintsSeen.includes(name)) ctx.onSettingsChange({ ...ctx.settings, hintsSeen: [...ctx.settings.hintsSeen, name] }); };
  const canLoadModels = !retired && (agent !== 'codex' || (view.ready && view.state.agent === agent));
  // Asked again each time the model picker opens; the same object comes back while the lists did not change (no new render).
  const loadModels = useCallback(() => cachedCall<AgentModels>('chat/models', { projectId: ctx.projectId, agent, id }, { projectId: ctx.projectId, agent, id }), [agent, id, ctx.projectId]);
  const applyModels = (result: AgentModels) => { setAgentModels(result); setModelProbeStatus('ready'); };
  const refreshModels = () => { if (canLoadModels) void loadModels().then(applyModels, () => {}); };
  useEffect(() => {
    // The answer also sets the chat's model list and (Codex) its Effort levels on the server, so the pane still asks once; a remote device
    // holding the lists gets `unchanged` back.
    if (!canLoadModels) { setModelProbeStatus('pending'); return; }
    let alive = true;
    // The model list is a file read; the alias answers can take a CLI start. Show the list first so the picker is not stuck on the stand-ins meanwhile.
    // Saving data, the kept lists stand in instead, and the picker asks when it opens.
    if (agent === 'claude' && !dataSaver) void ctx.call('chat/model-catalog', { agent, ...(id ? { id } : {}) }).then((result: any) => { if (alive && result?.catalog?.length) setAgentModels(previous => previous.catalog.length ? previous : { ...previous, catalog: result.catalog }); }, () => {});
    void loadModels().then(result => { if (alive) applyModels(result); }, error => {
      if (alive) { setModelProbeStatus('failed'); ctx.fail(error); }
    });
    return () => { alive = false; };
  }, [loadModels, canLoadModels]);
  // Any size change of the thread (new text, a fold, a card opening) or of the viewport (dock growing) re-follows the bottom; nothing else needs to.
  // The bottom row never wraps. When its content would overflow it steps through fit levels (CSS keyed on data-fit): 1 = permission mode, sandbox and Effort lose their labels,
  // 2 = the extra switches move into the settings button, 3 = notes fold away and the model name may shorten, 4 = "+" moves from the left to the right, next to the settings button (permission mode stays on the left). It measures the real overflow, so there is no fixed pixel threshold.
  const fit = useCallback(() => {
    // Not while the composer slides between layouts: moving controls count as overflow. It measures again when the slide ends.
    const el = foot; if (!el || flipping.current) return;
    const sig = `${el.textContent}|${el.clientWidth}|${el.childElementCount}`;
    if (sig === fitSig.current) return;
    // The smallest level that fits, searched from the level that fit last time (it is usually still the one): one forced layout when it holds and the level below does not, instead of
    // up to five from level 0 on every frame of a pane that is being resized.
    const over = () => el.scrollWidth > el.clientWidth + 1;
    let level = Math.min(4, Number(el.dataset.fit) || 0);
    if (over()) { while (level < 4) { el.dataset.fit = String(++level); if (!over()) break; } }
    else while (level > 0) { el.dataset.fit = String(level - 1); if (over()) { el.dataset.fit = String(level); break; } level--; }
    fitSig.current = sig;
  }, [foot]);
  // The composer rests as one line (+ · mode · input … model · Effort · context · send, icons only except the model) and opens to the full two rows while you write.
  // One line: a few seconds after the input loses focus (not while the pointer is on it or a menu in it is open), or right after sending (focus stays).
  // Full: focusing or clicking the input, or any text or image in it. Changes slide every control from where it was (see playFlip).
  const composer = useRef<HTMLDivElement>(null), [oneLine, setCompactState] = useState(true), compactNow = useRef(true), flipFrom = useRef<FlipSnapshot | null>(null), compactTimer = useRef(0), mountedAt = useRef(performance.now()), draft = useRef({ text, images: images.length, reply }); draft.current = { text, images: images.length, reply };
  const setCompact = useCallback((next: boolean) => {
    window.clearTimeout(compactTimer.current);
    if (compactNow.current === next) return;
    // No slide while the pane is still settling (first focus, restored draft).
    flipFrom.current = performance.now() - mountedAt.current > 400 ? flipSnapshot(composer.current) : null;
    compactNow.current = next; setCompactState(next);
  }, []);
  const compactLater = useCallback(() => {
    window.clearTimeout(compactTimer.current);
    compactTimer.current = window.setTimeout(function tick() {
      const root = composer.current;
      if (!root || document.activeElement === box.current || draft.current.text || draft.current.images || draft.current.reply) return;
      if (root.matches(':hover') || root.querySelector('details[open]')) { compactTimer.current = window.setTimeout(tick, 1500); return; }
      setCompact(true);
    }, COMPACT_DELAY);
  }, [setCompact]);
  useEffect(() => { if (text || images.length || reply) setCompact(false); }, [text, images.length, reply, setCompact]);
  useEffect(() => () => window.clearTimeout(compactTimer.current), []);
  useLayoutEffect(() => {
    const from = flipFrom.current; flipFrom.current = null;
    if (!from || !composer.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // A newer slide (typed, then sent at once) takes over; only the last one to end re-fits.
    const token = flipping.current = ++flipSeq;
    void playFlip(composer.current, from).then(() => { if (flipping.current !== token) return; flipping.current = 0; fitSig.current = ''; fit(); });
  }, [oneLine]);
  useEffect(() => {
    const el = foot; if (!el) return;
    const observer = new ResizeObserver(() => { fitSig.current = ''; fit(); });
    // Its words or controls changed (a label, a new switch): measured then, not after every render of the pane (that read forced a layout per streamed token).
    const edits = new MutationObserver(fit);
    observer.observe(el); edits.observe(el, { childList: true, subtree: true, characterData: true }); void document.fonts?.ready.then(() => { fitSig.current = ''; fit(); });
    return () => { observer.disconnect(); edits.disconnect(); };
  }, [fit]);
  useLayoutEffect(() => {
    const element = thread.current, scroll = scroller.current;
    if (!visible || !element || !scroll) return;
    const restore = () => {
      const { clientWidth: width, clientHeight: height } = scroll;
      if (!height) return;
      viewport.current = { width, height };
      if (following()) { followBottom(); return; }
      if (readingPosition.current) {
        restoreChatScroll(scroll, readingPosition.current);
        restoredTop.current = scroll.scrollTop;
      } else readingPosition.current = chatScrollPosition(scroll, element);
    };
    // Reparenting a split pane can reset scrollTop. Use the position from before the resize, even when the text wraps differently.
    const observer = new ResizeObserver(() => {
      if (viewport.current.width !== scroll.clientWidth || viewport.current.height !== scroll.clientHeight) restore();
      else followBottom();
    });
    observer.observe(element); observer.observe(scroll);
    let focusFrame = 0, blurTimer = 0;
    const blur = () => {
      windowBlurred.current = true;
      cancelAnimationFrame(focusFrame);
      // A window blur also fires when focus moves to a UI card's iframe.
      clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => { windowBlurred.current = !document.hasFocus(); });
    };
    const focus = () => {
      clearTimeout(blurTimer);
      if (!windowBlurred.current) return;
      cancelAnimationFrame(focusFrame);
      focusFrame = requestAnimationFrame(() => {
        if (!windowBlurred.current) return;
        windowBlurred.current = false;
        restore();
      });
    };
    restore();
    window.addEventListener('blur', blur);
    window.addEventListener('focus', focus);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(focusFrame);
      clearTimeout(blurTimer);
      windowBlurred.current = false;
      window.removeEventListener('blur', blur);
      window.removeEventListener('focus', focus);
    };
  }, [visible, following, followBottom]);
  // The agent's guess at the next message stands in the empty composer while the chat rests; Tab (or the button) takes it, typing puts it away.
  const guess = ctx.settings.promptSuggestions !== false && !busy && !reply && !text && !images.length && !stash && !stashImages.length && !queue.length && !embed && !readOnly && view.items.length > 0 ? state.suggestion ?? '' : '';
  const takeGuess = () => { setText(guess); focusEnd(box); };
  useEffect(() => {
    const el = box.current; if (!el) return;
    if (!text.trim() && !stash && !guess) { el.style.height = ''; el.style.overflowY = ''; return; }
    el.style.transition = 'none';
    // Measure without a scrollbar: with one (classic scrollbars take ~10px) the line is narrower, a long unbreakable run wraps to a line that is not there once the bar is gone, and the box grows an empty line. The bar comes back only when the box is capped.
    el.style.overflowY = 'hidden';
    el.style.height = 'auto';
    const need = el.scrollHeight, max = ctx.settings.chatComposerMax;
    el.style.height = `${Math.min(max, need)}px`;
    el.style.overflowY = need > max ? '' : 'hidden';
    requestAnimationFrame(() => { el.style.transition = ''; });
  }, [text, stash, guess, ctx.settings.chatComposerMax]);
  const onScroll = () => {
    const element = scroller.current;
    if (!visible || !element?.clientHeight || !thread.current || windowBlurred.current) return;
    // Scroll events can arrive before ResizeObserver. A temporary clamp or reset is not a new reading position.
    if (viewport.current.width !== element.clientWidth || viewport.current.height !== element.clientHeight) return;
    const top = element.scrollTop, gap = element.scrollHeight - top - element.clientHeight;
    const restored = top === restoredTop.current;
    restoredTop.current = null;
    // Opening a tool can emit a bottom scroll before its animation grows; that must not resume following while it is being read.
    if (!restored) {
      if (gap < 4 && !readingTool.current) stick.current = true;
      readingPosition.current = following() ? null : chatScrollPosition(element, thread.current);
      if (hiddenRef.current > 0 && !stick.current && top < TURN_REACH) showEarlier();
      else if (!stick.current && top < TURN_REACH) loadOlder();
    }
    setAway(!stick.current && gap > 240);
    if (!pinFrame.current) pinFrame.current = requestAnimationFrame(() => { pinFrame.current = 0; syncPin(); });
  };
  // Touch: only a finger drawn down (the thread moves toward older messages) lets go. A finger drawn up, or one that only rests, does not: at the bottom there is
  // nothing left to scroll, so no scroll event would ever pin it again. Lifting the finger at the bottom pins it again for the same reason.
  const touchFrom = useRef<number | null>(null);
  const onTouchMove = (event: ReactTouchEvent) => {
    readingTool.current = false;
    const from = touchFrom.current, y = event.touches[0]?.clientY;
    if (from == null || y == null) { release(); return; }
    if (y - from > 8) release();
  };
  const settleAtBottom = () => {
    touchFrom.current = null;
    const element = scroller.current; if (!element) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 4 && !readingTool.current) { stick.current = true; setAway(false); followBottom(); }
  };
  const jumpToUser = (key: string) => {
    const node = scroller.current?.querySelector<HTMLElement>(`[data-user-key="${CSS.escape(key)}"]`);
    if (!node) return;
    release();
    node.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'start' });
    syncPin();
  };
  const branch = useCallback((uuid: string) => void ctxRef.current.branchChat(id, uuid, leaf.cwd).catch(ctxRef.current.fail), [id, leaf.cwd]);
  // Rewind asks in a dialog that can also put the files back (TurnChanges.tsx FilePlanDialog).
  const [rewindAsk, setRewindAsk] = useState('');
  const rewind = useCallback((uuid: string) => setRewindAsk(uuid), []);
  const turnFiles = useMemo(() => ({ chatId: id, projectId: ctx.projectId, busy, call: (action: string, input?: object) => ctxRef.current.call(action, input), fail: (cause: unknown) => ctxRef.current.fail(cause) }), [id, ctx.projectId, busy]);
  const jumpToEnd = () => { const element = scroller.current; if (!element) return; readingTool.current = false; stick.current = true; setAway(false); element.scrollTo({ top: element.scrollHeight, behavior: calm() ? 'auto' : 'smooth' }); };

  const note = (message: string) => apply(view => ({ ...view, items: [...view.items, { kind: 'note', key: `n${Date.now()}${Math.random()}`, text: message, local: true, fresh: true }] }));
  // A switched setting: the line just above is edited when it is also a switch, so repeating /model or /effort does not pile up lines.
  const changed = (change: SettingsChange) => apply(view => ({ ...view, items: withSettingChange(view.items, change, `n${Date.now()}${Math.random()}`) }));
  // A reply that reads like a chat message (markdown), for the report commands.
  const info = (message: string) => apply(view => ({ ...view, items: [...view.items, { kind: 'info', key: `i${Date.now()}${Math.random()}`, text: message, local: true, fresh: true }] }));
  useEffect(() => {
    const pending = compactThenSwitch.current; if (!pending) return;
    if (compactCount > pending.compacts) {
      compactThenSwitch.current = null;
      void setChat({ id, model: pending.model }, true).then(() => note(`압축을 마치고 모델을 ${displayModel(pending.model, agent)}(으)로 바꿨습니다.`), ctx.fail);
    } else if (busy) pending.started = true;
    else if (pending.started) { compactThenSwitch.current = null; note('압축이 완료되지 않아 모델을 바꾸지 않았습니다.'); }
  }, [compactCount, busy]);
  // The x beside a waiting steering message (phone): that one comes back to the input box, as ↑ does for the newest on a keyboard.
  const cancelSteer = (uuid: string) => ctx.call<{ cancelled?: boolean }>('chat/cancel-steer', { id, uuid }).then(done => { if (!done?.cancelled) ctx.fail(new Error('이미 전달되어 취소할 수 없습니다.')); }, ctx.fail);
  function restoreDraft(message: string, attachments: Attachment[]) {
    if (message) setText(current => !current ? message : current === message ? current : `${message}\n\n${current}`);
    if (attachments.length) setImages(current => current.length ? current : attachments);
  }
  // A drawn item the server never replaced (it answered without one) goes after a while; one it did replace is already gone.
  const dropPending = (pendingId: string) => apply(view => reduce(view, { kind: 'pending-drop', id: pendingId }));
  const settlePending = (pendingId: string) => { window.setTimeout(() => dropPending(pendingId), PENDING_GRACE_MS); };
  const transmit = async (message: string, attachments: Attachment[], steer = false, clientMessageId?: string) => {
    const pictures = attachments.map(attachedImage);
    readingTool.current = false; stick.current = true; jump.current = true;
    // The message shows at once; the server's `user` (or steer `queued`) event takes its place.
    const pendingId = clientMessageId ?? crypto.randomUUID();
    apply(view => reduce(view, { kind: 'pending', action: steer ? 'steer' : 'user', id: pendingId, text: message, images: pictures.length, previews: pictures.map(item => item.url) }));
    try {
      const thumbs = await Promise.all(pictures.map(item => chatThumbnail(item.url)));
      thumbs.forEach((url, index) => { if (url) rememberOriginal(url, pictures[index].url); });
      const input = { id, text: message, steer, clientMessageId, interactiveUi: ctx.settings.interactiveUi, worktreeGuide: ctx.settings.worktreeGuide, artifact: ctx.settings.artifactAlways, images: pictures.map(({ mime, data }) => ({ mime, data })), previews: thumbs.every(url => url !== null) ? thumbs : [] };
      if (isRemote && attachments.some(image => image.sendOriginal) && JSON.stringify({ ...input, projectId: ctx.projectId }).length > REMOTE_CHAT_SEND_CHARS) {
        throw new Error('한 번에 보내기에는 원본 이미지가 너무 큽니다. 이미지 수를 줄이거나 일부를 줄인 이미지로 바꿔 주세요.');
      }
      const sent = await ctx.call<{ steered?: boolean; held?: boolean }>('chat/send', input);
      if (clientMessageId && !sent?.steered) pendingSteers.current.delete(clientMessageId);
      if (sent?.held) dropPending(pendingId); // held for a limit: the steering message below takes its place
      else settlePending(pendingId);
      return true;
    }
    catch (cause) { dropPending(pendingId); ctx.fail(cause); return false; }
  };
  // A message typed while Claude answers waits here and goes out when the turn ends.
  // The waiting message being edited stays put: nothing is sent while it is open (a cleared queue ends the edit).
  const [editingQueue, setEditingQueue] = useState<{ item: (typeof queue)[number]; text: string } | null>(null);
  // Follow-ups only live in this pane, so a reload or an app restart would drop them silently: they are saved on every change and come back
  // in the composer (not sent on their own) the next time the chat opens. The restore effect must stay above the save effect (mount order).
  const restoredQueue = useRef<{ count: number; skipped: number } | null>(null);
  useEffect(() => {
    const { texts, skipped } = takeFollowQueue(ctx.projectId, id);
    if (!texts.length) return;
    restoreDraft(texts.join('\n\n'), []);
    setHeldRestore(true);
    restoredQueue.current = { count: texts.length, skipped };
  }, [ctx.projectId, id]);
  // What came back stays saved, with the edits made to it, until the box is sent or cleared: a second reload used to lose it (feedback #37).
  const [heldRestore, setHeldRestore] = useState(false), held = heldRestore ? text : '';
  useEffect(() => { if (heldRestore && !text.trim()) setHeldRestore(false); }, [heldRestore, text]);
  useEffect(() => saveFollowQueue(ctx.projectId, id, held.trim() ? [{ text: held }, ...queue] : queue), [ctx.projectId, id, queue, held]);
  useEffect(() => {
    const restored = restoredQueue.current;
    if (!restored || !view.ready) return;
    restoredQueue.current = null;
    note(`보내지 못한 Follow-up ${restored.count}개를 입력창으로 되돌렸습니다.${restored.skipped ? ' 이미지는 제외했습니다.' : ''}`);
  }, [view.ready]);
  const editOpen = Boolean(editingQueue && queue.includes(editingQueue.item));
  const saveQueueEdit = () => {
    if (!editingQueue) return;
    const { item, text: next } = editingQueue, edited = next.trim();
    if (!edited) return;
    setQueue(items => items.map(entry => entry === item ? { ...entry, text: edited, ...(entry.draft !== undefined && { draft: edited }) } : entry));
    setEditingQueue(null);
  };
  useEffect(() => {
    if (state.status !== 'idle' || !queue.length || !view.ready || queueSending || editOpen) return;
    const [next, ...rest] = queue; setQueueSending(true); setQueue(rest);
    void transmit(next.text, next.images).then(sent => { if (!sent) restoreDraft(next.draft ?? next.text, next.images); }).finally(() => setQueueSending(false));
  }, [state.status, queue, view.ready, queueSending, editOpen]);
  // Interactive UIs in a reply (ade-ui blocks) reach this chat through window events carrying the chat id. `ade.send` goes out like a typed message
  // (queued as a follow-up only while this agent is in a turn, so it never steers a running turn; a subagent running on its own does not count).
  // `ade.prefill` only fills the composer. The ref keeps the listener on fresh state.
  // `sent`: a screen that hides its card once its words are sent (orchestration cards) is told whether this chat took them.
  const fromUi = useRef<(kind: 'send' | 'prefill', message: string, replace?: boolean, form?: string, sent?: (ok: boolean) => void) => void | Promise<void>>(() => {});
  fromUi.current = async (kind, message, replace, form, sent) => {
    // replace: a form writes the whole next message, so it overwrites the box instead of appending under what was already typed.
    if (kind === 'prefill') { setText(current => replace || !current.trim() ? message : `${current}\n${message}`); box.current?.focus(); sent?.(true); return; }
    if (!view.ready) { sent?.(false); return; }
    if (!await confirmSend(message)) { sent?.(false); return; }
    const queued = busy || queue.length > 0 || queueSending;
    // A form's answer goes out once while it is on its way (ui-sent.ts): a second click or submit of the same choice is dropped here too.
    if (form && !beginUiSend(id, form, message, queued)) { sent?.(false); return; }
    if (queued) setQueue(items => [...items, { text: message, images: [] }]);
    else void transmit(message, []);
    sent?.(true);
  };
  // The state of the answers sent from forms follows the chat: queued -> working -> done, or freed when the user cancels the queued message.
  useEffect(() => {
    const follow = () => syncUiSends(id, { busy, queued: queue.map(item => item.text), sending: queueSending });
    follow();
    const timer = window.setTimeout(follow, UI_SEND_GRACE_MS + 200);
    return () => window.clearTimeout(timer);
  }, [id, busy, queue, queueSending]);
  useEffect(() => {
    const on = (kind: 'send' | 'prefill') => (event: Event) => { const detail = (event as CustomEvent<{ chatId: string; text: string; replace?: boolean; form?: string; claimed?: boolean; sent?(ok: boolean): void }>).detail, { chatId, text: message, replace, form } = detail; if (chatId === id && !detail.claimed && embed !== 'reader' && (visibleRef.current || embed === 'orchestrator')) { detail.claimed = true; fromUi.current(kind, message, replace, form, detail.sent); } };
    const send = on('send'), prefill = on('prefill');
    window.addEventListener('ade:ui-send', send); window.addEventListener('ade:ui-prefill', prefill);
    return () => { window.removeEventListener('ade:ui-send', send); window.removeEventListener('ade:ui-prefill', prefill); };
  }, [id, embed]);
  const uiBlocks = useChatUi({ projectId: ctx.projectId, chatId: id }, ctx.settings);

  const available = useMemo(() => {
    const names = new Map<string, CommandInfo>();
    for (const item of LOCAL.filter(entry => !(embed === 'side' && NOT_IN_SIDE.has(entry.name)))) mergeCommand(names, item.name === 'permissions' ? { ...item, hint: `[${modes.join('|')}]` } : item.name === 'effort' ? { ...item, hint: `[${effortOptions.join('|')}]` } : item);
    for (const item of commands) mergeCommand(names, item);
    for (const item of state.commandInfo ?? []) mergeCommand(names, item);
    for (const name of state.slashCommands) {
      const known = commands.find(item => item.name === name)
        ?? commands.find(item => item.name.endsWith(`:${name}`) || (name.includes(':') && item.name === name.split(':').pop()));
      mergeCommand(names, known ?? { name, description: '' });
    }
    if (!effortOptions.length) names.delete('effort');
    if (agent !== 'claude') {
      names.delete('chrome');
      names.delete('idlecompact');
    }
    if (agent !== 'claude' && agent !== 'codex') names.delete('autocompact');
    return [...names.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [agent, embed, commands, state.slashCommands, state.commandInfo, effortOptions, modes]);
  // A complete command name at the start of the composer (`/btw …`, only a name this chat knows) is drawn in the provider's colour, by a mirror behind the textarea.
  const namesKey = available.map(item => item.name).join('\n');
  const knownNames = useMemo(() => new Set(namesKey ? namesKey.split('\n') : []), [namesKey]); // keyed by content: `available` is a new array on every state message
  const commandHead = (() => { const head = /^\/[\w:-]+(?=\s|$)/.exec(text)?.[0] ?? ''; return head && available.some(item => item.name === head.slice(1)) ? head : ''; })(), inputMirror = useRef<HTMLDivElement>(null);
  const slashQuery = /^\/([^\s/]*)$/.exec(text), [slashOff, setSlashOff] = useState(false);
  // Escape dismisses the slash menu without deleting the draft; typing away from `/…` opens it again.
  useEffect(() => { if (!slashQuery) setSlashOff(false); }, [slashQuery === null]);
  // `/` alone: ADE's handy commands first, then this user's recent ones, then the rest; a typed name is the plain prefix match (chat-slash.ts). MENU_HIDDEN: loaded and runnable,
  // but not offered as a completion unless typed out in full (it shadowed `/clear`).
  const [recentSlash, setRecentSlash] = useState(loadRecentSlash);
  // A name typed with the Korean layout still on (`/칟`) is matched as the keys it came from (`/cle`); Tab or Enter then completes the real name (설정 › 채팅 › 입력).
  const slash = slashOff ? null : slashQuery, slashNeedle = slash ? (ctx.settings.chatKoreanSlash !== false ? hangulToKeys(slash[1]) : slash[1]) : '', matches = slash ? slashMenu(available, slashNeedle, { agent, recent: recentSlash, hidden: MENU_HIDDEN }) : [];
  const commandDraft = useMemo(() => {
    if (matches.length > 0) return null;
    const match = /^\/([\w:.-]+)(?:\s.*)?$/.exec(text);
    if (!match) return null;
    const info = available.find(item => item.name === match[1]);
    return info?.hint ? info : null;
  }, [text, available, matches.length]);
  // @-mention: the `@word` right before the caret picks a project file and becomes `@path`.
  const [files, setFiles] = useState<string[] | null>(null), [caret, setCaret] = useState(0), [mentionOff, setMentionOff] = useState(-1);
  const mention = slash ? null : /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret)), mentionAt = mention ? caret - mention[1].length - 1 : -1;
  const mentionOpen = mention !== null && mentionAt !== mentionOff;
  // Escape only dismisses that one @: once the caret leaves it (sent, deleted), the same position must open the menu again.
  useEffect(() => { if (!mention) setMentionOff(-1); }, [mention === null]);
  useEffect(() => {
    if (!mentionOpen) return;
    let alive = true;
    // The list of a big repository is megabytes (a phone's slow link, a `git ls-files` on the PC): the last one is shown at once and only asked again when it is older than a few seconds.
    const key = `${ctx.projectId}|${leaf.cwd ?? ''}`, held = fileListCache.get(key);
    if (held) setFiles(held.files);
    if (held && Date.now() - held.at < 15_000) return;
    void ctxRef.current.call<{ files: string[] }>('files/list', leaf.cwd ? { path: leaf.cwd } : {}).then(result => { fileListCache.set(key, { files: result.files, at: Date.now() }); if (alive) setFiles(result.files); }, () => {});
    return () => { alive = false; };
  }, [mentionOpen, leaf.cwd]);
  // The filter walks every path of the repository: typing stays first, the list follows.
  const deferredQuery = useDeferredValue(mention?.[1] ?? '');
  const mentions = useMemo(() => {
    if (!mentionOpen || !files) return [];
    const query = deferredQuery.toLowerCase(), base = (file: string) => file.replace(/\/$/, '').split('/').pop()!.toLowerCase();
    const hits = query ? files.filter(file => file.toLowerCase().includes(query)) : files.filter(file => !file.slice(0, -1).includes('/'));
    return hits.map(file => ({ file, rank: base(file).startsWith(query) ? 0 : base(file).includes(query) ? 1 : 2 })).sort((a, b) => a.rank - b.rank || a.file.length - b.file.length).slice(0, 16).map(item => item.file);
  }, [mentionOpen, files, deferredQuery]);
  const pickMention = (file: string) => {
    const before = text.slice(0, mentionAt) + `@${file}` + (file.endsWith('/') ? '' : ' '), next = before + text.slice(caret);
    setText(next); setCaret(before.length);
    requestAnimationFrame(() => { box.current?.focus(); const at = shownDraft(before).length; box.current?.setSelectionRange(at, at); });
  };
  useEffect(() => setMenuAt(0), [slash?.[1], mention?.[1]]);
  // In another PC's window (or the phone) an @path names a file on that PC. A file of this device is sent there first: the `@word`
  // gives way to the file picker, and the copy's path comes back as the mention (attach → mentionFiles).
  const localPick = mentionOpen && isRemote && can('files/upload');
  // The command / mention list opens above the composer inside the pane (which clips): it may not grow past the pane's top, so a short pane scrolls it.
  const listOpen = matches.length > 0 || mentions.length > 0 || localPick;
  useLayoutEffect(() => {
    const box = composer.current, pane = box?.closest<HTMLElement>('.chat-pane');
    if (!listOpen || !box || !pane) return;
    const fit = () => box.style.setProperty('--list-room', `${listRoom({ paneTop: pane.getBoundingClientRect().top, composerTop: box.getBoundingClientRect().top })}px`);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(pane); observer.observe(box);
    return () => { observer.disconnect(); box.style.removeProperty('--list-room'); };
  }, [listOpen]);
  const pickLocal = () => {
    const next = text.slice(0, mentionAt) + text.slice(caret);
    setText(next); setCaret(mentionAt);
    fileInput.current?.click();
  };

  // /clear ends the child: a background subagent still running in it is asked about first, and the server is told it was agreed to.
  // false when cancelled at the background-task question.
  async function resetChat() {
    const force = Boolean(state.liveTasks?.length), leaving = !busy && !view.approvals.length ? clearWorktreeQuestion(worktreeOf(state)) : null;
    if (leaving && await ctx.pick(leaving, [{ id: 'yes', label: '새 대화 시작', icon: 'chat' }, { id: 'no', label: '취소' }]) !== 'yes') return false;
    if (force && await ctx.pick('백그라운드 작업이 실행 중입니다. 새 대화를 시작하면 작업이 종료됩니다.', [{ id: 'yes', label: '새 대화 시작', icon: 'chat' }, { id: 'no', label: '취소' }]) !== 'yes') return false;
    // The divider shows at once while nothing runs (the server refuses /clear during a turn anyway); the server's own divider takes its place.
    const pendingId = !busy && !view.approvals.length ? crypto.randomUUID() : '';
    if (pendingId) apply(view => reduce(view, { kind: 'pending', action: 'clear', id: pendingId }));
    try { await ctx.call('chat/reset', { id, ...(force && { force }) }); }
    catch (error) { if (pendingId) dropPending(pendingId); throw error; }
    if (pendingId) settlePending(pendingId);
    setReply('');
    return true;
  }
  // /btw runs beside whatever the chat is doing: a separate server-side run, so it never waits for or disturbs a turn. The card lives only in this pane.
  const patchLocal = (key: string, patch: Partial<Extract<Item, { kind: 'btw' }>>) => apply(view => ({ ...view, items: view.items.map(item => item.key === key && item.kind === 'btw' ? { ...item, ...patch, fresh: false } : item) }));
  const closedBtw = useRef(new Set<string>());
  function askBtw(key: string, question: string) {
    closedBtw.current.delete(key); patchLocal(key, { status: 'pending', error: undefined });
    void ctx.call<{ answer: string; costUsd: number | null; tokens?: Tokens }>('chat/btw', { id, question, btwId: key }).then(
      result => { if (!closedBtw.current.has(key)) patchLocal(key, { status: 'done', answer: result.answer, costUsd: result.costUsd, tokens: result.tokens }); },
      cause => { if (!closedBtw.current.has(key)) patchLocal(key, { status: 'error', error: cause instanceof Error ? cause.message : String(cause) }); });
  }
  const closeBtw = (key: string) => {
    const item = viewRef.current.items.find(entry => entry.key === key);
    if (item?.kind === 'btw' && item.status === 'pending') { closedBtw.current.add(key); void ctx.call('chat/btw-cancel', { id, btwId: key }).catch(() => {}); }
    apply(view => ({ ...view, items: view.items.filter(entry => entry.key !== key) }));
  };
  const retryBtw = (key: string) => { const item = viewRef.current.items.find(entry => entry.key === key); if (item?.kind === 'btw') askBtw(key, item.question); };
  // The cards sit in memoised rows, so they reach these through a ref that always holds this render's functions.
  const btwApi = useRef({ closeBtw, retryBtw }); btwApi.current = { closeBtw, retryBtw };
  // The "will be sent with your next message" note is drawn once, under the newest `!` card (several waiting cards share it), not under every card.
  // Primitives first: `view.items` is new on every streamed delta, and a new `shellNote` object re-rendered every card that reads LocalCardsContext.
  const [shellLastId, shellPending] = useMemo(() => { const shells = view.items.filter((item): item is Extract<Item, { kind: 'shell' }> => item.kind === 'shell' && !item.setup); return [shells[shells.length - 1]?.id ?? '', shells.filter(item => !item.sent && !item.skipped && item.status !== 'running' && item.status !== 'error').length] as const; }, [view.items]);
  const shellNote = useMemo(() => ({ lastId: shellLastId, pending: shellPending }), [shellLastId, shellPending]);
  // A phone sees a running `!` command's output only while its card is open: the answer is what it printed so far, the rest comes as events. Stable, so a card's effect runs once per open.
  const applyRef = useRef(apply); applyRef.current = apply;
  const watchShell = useMemo(() => can('chat/shell-watch') ? (runId: string, on: boolean) => {
    void ctxRef.current.call('chat/shell-watch', { id, runId, on }).then(value => { if (on) applyRef.current(view => reduce(view, { kind: 'shell', phase: 'snapshot', id: runId, stdout: value?.stdout, stderr: value?.stderr })); }).catch(() => {});
  } : null, [id]);
  // An opened process (or thought, or subagent drawer) of a device that saves data: its messages' tools and thinking, once per message.
  const filling = useRef(new Set<string>());
  const fill = useCallback((messageIds: string[]) => {
    const wanted = [...new Set(messageIds)].filter(message => !filling.current.has(message));
    for (let at = 0; at < wanted.length; at += 200) {
      const part = wanted.slice(at, at + 200); part.forEach(message => filling.current.add(message));
      void ctxRef.current.call('chat/blocks', { id, messages: part }).then(value => applyRef.current(view => reduce(view, { kind: 'fill', events: value?.events ?? [] })))
        .catch(() => part.forEach(message => filling.current.delete(message)));
    }
  }, [id]);
  const ahead = useMemo(() => dataSaver ? createLazyAhead((ref, limit, withInput, max) => ctxRef.current.call('chat/tool-output', { id, ref, max, ...(limit !== undefined && { limit }), ...(withInput && { input: true }) })) : undefined, [id]);
  const localCards = useMemo<LocalCards>(() => ({ projectId: ctx.projectId, chatId: id, account: view.state.account?.id, colors: ctx.settings.usageColors, showSession: ctx.settings.claudeSession, closeBtw: key => btwApi.current.closeBtw(key), retryBtw: key => btwApi.current.retryBtw(key), shellNote,
    // The worktree setup question goes back like any approval (chat/approve), so a remote window can answer it too.
    answerSetup: (requestId, choice) => { void ctxRef.current.call('chat/approve', { id, requestId, allow: choice !== 'skip', always: choice === 'remember' }).catch(ctxRef.current.fail); }, mcpCall: input => ctxRef.current.call('chat/mcp', { id, ...input }), stopShell: runId => { void ctxRef.current.call('chat/shell-stop', { id, runId }).catch(() => {}); }, skipShell: (runId, on) => { void ctxRef.current.call('chat/shell-skip', { id, runId, on }).catch(() => {}); },
    fetchOutput: (ref, limit, withInput) => ctxRef.current.call('chat/tool-output', { id, ref, ...(limit !== undefined && { limit }), ...(withInput && { input: true }) }),
    ahead, fill, watchShell }), [ctx.projectId, id, view.state.account?.id, ctx.settings.usageColors, ctx.settings.claudeSession, shellNote, watchShell, fill, ahead]);
  // The model, Effort and mode pickers (menus, models window, shortcuts) and the /model, /effort, /permissions commands all end here, so each leaves the same 변경 line in the chat.
  async function chooseModel(value: string) {
    if (await setChat({ id, model: value }, false, true) === false) return false;
    if (planFlowOn) setPlanModelPicked(true);
    const row = modelRows(catalog, aliases).find(item => item.value === value), label = row?.label ?? displayModel(value, agent);
    changed({ model: { value: label, color: modelAppearance(row ? `${row.family} ${row.id} ${row.label}` : value, agent).color ?? 'currentColor' } });
    return true;
  }
  async function chooseEffort(value: string) {
    if (await setChat({ id, effort: value || null }, false, true) === false) return false;
    if (value) { const style = effortStyle[effortLevel(value)] ?? effortStyle.medium; changed({ effort: { value: effortLabel(value), color: style.color, icon: style.icon, bars: style.bars } }); }
    return true;
  }
  async function chooseMode(value: string) {
    if (await setChat({ id, permissionMode: value }, false, true) === false) return false;
    if (hasStarted(viewRef.current.items)) setModePicked(true);
    changed({ mode: { value: `${permissionLabel(value, agent)} 모드`, color: permissionModeColor(value), icon: MODE_ICONS[value] ?? 'tune' } });
    return true;
  }
  async function runLocal(name: string, argument: string): Promise<boolean> {
    if (locked && ['model', 'effort', 'permissions'].includes(name)) { note(`지금은 설정을 바꿀 수 없습니다. ${locked}`); return true; }
    if (embed === 'side' && NOT_IN_SIDE.has(name)) { note(name === 'clear' ? '새로 물으려면 위의 +로 새 사이드 채팅을 여세요.' : '사이드 채팅에서는 쓸 수 없는 명령입니다.'); return true; }
    switch (name) {
      case 'resume': await resume(); return true;
      case 'stats':
        if (!state.sessionId) note('아직 시작하지 않은 대화입니다. 메시지를 한 번 보낸 뒤 열어 보세요.');
        else setStatsOpen(true);
        return true;
      case 'retry': await ctx.call('chat/retry', { id }); note('마지막 요청을 같은 세션으로 다시 보냈습니다.'); return true;
      case 'clear': await resetChat(); return true;
      case 'exit': ctx.onClose(id); return true;
      case 'config': ctx.onOpenSettings(); return true;
      case 'model': {
        if (isAcpAgent(agent) && !argument) { setModelsOpen(true); return true; }
        const value = argument || await ctx.pick('모델 선택', modelRows(catalog, aliases).map(row => ({ id: row.value, label: row.label, icon: agent })));
        if (value) await chooseModel(value);
        return true;
      }
      case 'effort': {
        if (!effortOptions.length) { note('이 CLI는 별도의 Effort 선택지를 제공하지 않습니다. 지원되는 모델 변형을 모델 메뉴에서 선택하세요.'); return true; }
        const value = argument || await ctx.pick('Effort 선택', effortOptions.map(item => ({ id: item, label: `${item}, ${effortLabel(item)}`, icon: 'chart' })));
        if (value) { if (!effortOptions.includes(value)) note(`알 수 없는 Effort: ${value} (${effortOptions.join(', ')})`); else await chooseEffort(value); }
        return true;
      }
      case 'permissions': {
        const value = argument || await ctx.pick('권한 모드', modes.map(mode => ({ id: mode, label: permissionLabel(mode, agent), icon: 'shield' })));
        if (value) { if (!modes.includes(value)) note(`알 수 없는 권한 모드: ${value}`); else await chooseMode(value); }
        return true;
      }
      case 'autocompact': {
        if (agent !== 'claude' && agent !== 'codex') { note('이 채팅에서는 Auto Compact 창을 바꿀 수 없습니다.'); return true; }
        if (!argument) {
          const gauge = contextGauge(state), window = agent === 'codex' ? state.autoCompact?.window : gauge.autoCompact ? gauge.basis : null;
          note(window ? `Auto Compact 창: ${compact(window)} 토큰. 변경: /autocompact auto 또는 350k` : 'CLI 기본값을 따르고 있습니다. 창을 지정하려면 /autocompact 350k를 입력하세요.');
          return true;
        }
        const result = await ctx.call<{ autoCompact: { window: number; auto: boolean } | null }>('chat/autocompact', { id, value: argument });
        if (result?.autoCompact) changed({ compact: { value: `${compact(result.autoCompact.window)} 토큰${result.autoCompact.auto ? ' (auto)' : ''}`, color: 'var(--term-magenta)', icon: 'compress' } });
        else note(/^auto$/i.test(argument.trim()) ? 'CLI 기본값을 따르도록 저장했습니다.' : '저장했습니다. 최대 컨텍스트와 같아 별도 창은 쓰지 않습니다.');
        return true;
      }
      case 'chrome': {
        if (agent !== 'claude') { note('Chrome 연동은 Claude 채팅에서만 쓸 수 있습니다.'); return true; }
        const arg = argument.trim().toLowerCase();
        const setOn = async (on: boolean) => {
          await ctx.call('chat/chrome', { id, chrome: on });
          note(on ? 'Chrome 연동을 켰습니다. 다음 응답부터 쓸 수 있습니다. (확장 프로그램이 같은 계정으로 로그인되어 있어야 합니다)' : 'Chrome 연동을 껐습니다. 다음 응답부터 적용됩니다.');
        };
        if (arg === 'on' || arg === 'off') { await setOn(arg === 'on'); return true; }
        if (argument) { note('on 또는 off로 입력하세요. 인자 없이 /chrome 만 입력하면 메뉴가 열립니다.'); return true; }
        // The CLI's own /chrome (install the extension, reconnect, permissions) is a terminal screen; this is its chat counterpart.
        const on = state.chrome === true;
        const choice = await ctx.pick(`Chrome 연동: ${on ? '켜짐' : '꺼짐'}\n브라우저 확장(Claude in Chrome)이 Chrome 또는 Edge에 설치되어 있고, 이 채팅과 같은 계정으로 로그인되어 있어야 합니다.`, [
          { id: on ? 'off' : 'on', label: on ? '끄기' : '켜기', icon: (on ? 'x' : 'check') as 'x' | 'check', detail: '다음 응답부터 적용됩니다' },
          ...(on ? [{ id: 'reconnect', label: '다시 연결', icon: 'refresh' as const, detail: '확장과의 연결이 끊겼을 때' }, { id: 'status', label: '연결 상태 보기', icon: 'eye' as const, detail: 'MCP 카드에서 claude-in-chrome 서버를 확인합니다' }] : []),
          { id: 'install', label: '확장 프로그램 설치 페이지', icon: 'externalLink' as const, detail: 'claude.ai/chrome' }
        ]);
        if (choice === 'on' || choice === 'off') await setOn(choice === 'on');
        else if (choice === 'reconnect') {
          if (state.restartPending) note('아직 켜는 중입니다. 다음 응답부터 연결됩니다.');
          else await ctx.call('chat/mcp', { id, action: 'reconnect', server: 'claude-in-chrome' }).then(() => note('Chrome 확장에 다시 연결을 요청했습니다.'), (reason: Error) => note(`다시 연결하지 못했습니다. ${reason.message}`));
        }
        else if (choice === 'status') await runLocal('mcp', '');
        else if (choice === 'install') window.open('https://claude.ai/chrome', '_blank', 'noopener');
        return true;
      }
      case 'idlecompact': {
        if (agent !== 'claude') { note('캐시 만료 전 압축은 Claude 채팅에서만 쓸 수 있습니다.'); return true; }
        const value = ({ on: true, off: false, auto: null } as Record<string, boolean | null>)[argument.trim().toLowerCase()];
        if (argument && value === undefined) { note('on, off 또는 auto(설정의 값)로 입력하세요.'); return true; }
        const result = argument ? await ctx.call<IdleCompactInfo>('chat/idlecompact', { id, value }) : state.idleCompact;
        note(idleCompactNote(result));
        return true;
      }
      case 'rename': {
        if (!argument) { note(title ? `현재 채팅 이름: ${title}` : '아직 채팅 이름이 없습니다. /rename 새 이름 으로 정할 수 있습니다.'); return true; }
        const result = await ctx.call<{ title: string }>('chat/rename', { id, title: argument });
        changed({ title: { value: result?.title || argument, color: 'var(--accent)', icon: 'edit' } });
        return true;
      }
      case 'mcp': {
        // One card is enough: asking again brings the one already in the thread into view (its refresh button looks again).
        if (agent === 'claude' || agent === 'codex') {
          if (viewRef.current.items.some(item => item.kind === 'mcp')) { release(); scroller.current?.querySelector('.mcp-card')?.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'center' }); syncPin(); return true; }
          apply(view => ({ ...view, items: [...view.items, { kind: 'mcp', key: `m${Date.now()}${Math.random()}`, local: true, fresh: true }] })); return true;
        }
        const fromTools = new Map<string, number>();
        for (const tool of state.tools) { const match = /^mcp__(.+?)__/.exec(tool); if (match) fromTools.set(match[1], (fromTools.get(match[1]) ?? 0) + 1); }
        const attached = state.mcpServers ?? [];
        const names = [...new Set([...fromTools.keys(), ...attached.map(server => server.name)])];
        if (!names.length) note(state.tools.length ? '이 채팅에 연결된 MCP 서버가 없습니다.' : '첫 응답 후 연결된 MCP 서버가 표시됩니다.');
        else {
          const byName = new Map(attached.map(server => [server.name, server]));
          const rows = names.map(name => {
            const server = byName.get(name), count = fromTools.get(name);
            const extra = [count != null ? `${count}개` : '연결됨', server?.disabledTools.length ? `끔: ${server.disabledTools.join(', ')}` : '', server?.autoApprove ? '자동 승인' : ''].filter(Boolean).join(' · ');
            return `| ${name} | ${extra} |`;
          });
          info(`### MCP 서버\n\n| 서버 | 도구 |\n|---|---|\n${rows.join('\n')}`);
        }
        return true;
      }
      case 'tasks': {
        const labels: Record<string, string> = { running: '실행 중', done: '완료', error: '오류', stopped: '중단' };
        if (!agentList.length) note('이 채팅에서 실행한 서브에이전트가 없습니다.');
        else info(`### 서브에이전트\n\n| 상태 | 작업 |\n|---|---|\n${agentList.map(item => `| ${labels[item.status] ?? item.status} | ${(item.description || item.type).replace(/\|/g, '/')} |`).join('\n')}`);
        return true;
      }
      case 'cost': case 'status': {
        const tokens = state.tokens, n = (value: number) => value.toLocaleString('ko-KR'), cost = state.costUsd === null ? '미제공' : displayCost(state.costUsd, state.liveCostUsd), model = modelChoices.find(option => option.value === modelValue(selectedModel, aliases))?.label ?? displayModel(state.model, agent);
        const split = state.liveCostUsd ? null : costSplit(tokens, state.costUsd, state.model), tokenRow = (count: number, kind: CostKind) => split && split[kind] > 0 ? `${n(count)}, 비용 ${costPart(split[kind], state.costUsd ?? 0, dollars)}` : n(count);
        const gauge = contextGauge(state);
        const contextRow: [string, string] | null = name === 'status' && contextReported(state)
          ? ['컨텍스트', `${compact(gauge.used)} / ${compact(gauge.basis)} (${gauge.percent}%)`]
          : name === 'status' && state.capabilities?.context !== false
            ? ['컨텍스트', state.contextTokens === null ? contextPendingText : '첫 응답 후 CLI가 보고하면 표시됩니다']
            : null;
        const rows: [string, string][] = name === 'cost'
          ? [['모델', model], ['비용', `${cost}, ${state.turns}턴`],
            ...(caps?.tokens === false ? [['토큰', 'CLI가 토큰 사용량을 제공하지 않습니다'] as [string, string]] : [['입력 토큰', tokenRow(tokens.input, 'input')], ['출력 토큰', tokenRow(tokens.output, 'output')], ['캐시 읽기', tokenRow(tokens.cacheRead, 'cacheRead')], ['캐시 쓰기', tokenRow(tokens.cacheCreate, 'cacheCreate')]] as [string, string][])]
          : [['모델', model], ['Effort', effortLabel(state.effort ?? 'medium')], ['권한 모드', permissionLabel(state.permissionMode, agent)],
            ['비용', `${cost}, ${state.turns}턴`], ...(contextRow ? [contextRow] : []), ['세션', state.sessionId ? `\`${state.sessionId}\`` : '아직 없음']];
        info(`### ${name === 'cost' ? '비용' : '상태'}\n\n| 항목 | 값 |\n|---|---|\n${rows.map(([label, value]) => `| ${label} | ${value} |`).join('\n')}`);
        return true;
      }
      case 'usage': {
        // Drawn from the chat's own state at once (no request, so it also works mid-turn); the plan limits fill in inside the card.
        const gauge = contextGauge(state), shownContext = state.capabilities?.context !== false && contextReported(state);
        const snap: UsageSnap = {
          at: Date.now(), agent, apiKey: state.apiKey === true, model: modelChoices.find(option => option.value === modelValue(selectedModel, aliases))?.label ?? displayModel(state.model, agent),
          context: shownContext ? { used: gauge.used, basis: gauge.basis, max: gauge.max, percent: gauge.percent, autoCompact: gauge.autoCompact } : null,
          costUsd: state.costUsd, liveCostUsd: state.liveCostUsd, turns: state.turns, tokens: caps?.tokens === false ? null : state.tokens, share
        };
        apply(view => ({ ...view, items: [...view.items, { kind: 'usage', key: `u${Date.now()}${Math.random()}`, snap, local: true, fresh: true }] }));
        return true;
      }
      case 'btw': {
        if (!argument) { note('사용법: /btw <질문> — 지금 대화를 아는 가벼운 모델이 짧게 답하고, 대화 기록과 진행 중인 작업에는 영향을 주지 않습니다.'); return true; }
        const key = `b${Date.now()}${Math.random()}`;
        apply(view => ({ ...view, items: [...view.items, { kind: 'btw', key, question: argument, status: 'pending', local: true, fresh: true }] }));
        askBtw(key, argument);
        return true;
      }
      case 'help': note(`이 창에서 바로 처리: ${LOCAL.map(item => `/${item.name}`).join(' ')}\n${agentLabel}가 지원하는 명령만 사용할 수 있습니다. 화면형 선택이 필요한 명령은 터미널 탭에서 쓰세요.`); return true;
      default: return false;
    }
  }
  // The questions before a message goes out (cold prompt cache, switched login): typed sends and a form's "바로 보내기" both ask. false = cancelled.
  async function confirmSend(message: string): Promise<boolean> {
    // Cold (or nearly) prompt cache on a filled, not-cleared context: confirm before the whole context is re-read; cancel keeps the draft.
    const cache = view.state.cache, warning = agent === 'claude' && !busy && !queue.length && !queueSending && !message.startsWith('/') && shown.length && cache ? cacheSendWarning(cache, Date.now(), { cold: ctx.settings.cacheColdWarn, enabled: ctx.settings.cacheSendWarn, minutes: ctx.settings.cacheSendWarnMinutes, working: false }) : undefined;
    if (warning?.tokens) {
      // Right when a cold cache costs something, the question also offers what avoids it next time (only while that is off for this chat).
      const offer = idleCompactOffer({ agent, tips: ctx.settings.tips && !isRemote && embed !== 'issue', idleCompactOn: view.state.idleCompact?.on });
      const choice = await ctx.pick(cacheSendWarningText(warning), [{ id: 'no', label: '취소' }, { id: 'yes', label: '그래도 보내기', icon: 'send' }, ...(offer ? [{ id: 'idle', label: '보내고, 다음부터 자동 압축', icon: 'compress' as const, detail: '/idlecompact on: 캐시가 식기 전에 이 채팅을 압축해 둡니다' }] : [])]);
      if (choice === 'idle') void ctx.call<IdleCompactInfo>('chat/idlecompact', { id, value: true }).then(result => note(idleCompactNote(result)), ctx.fail);
      else if (choice !== 'yes') return false;
    }
    // The login was switched (silently) after the chat's last turn: the first message on the other one asks, like a model change does.
    const authWarning = message.startsWith('/') ? undefined : authSendWarning(view.state, { working: busy || queue.length > 0 || queueSending });
    if (authWarning) {
      const choice = await ctx.pick(authSendWarningText(authWarning), [{ id: 'yes', label: `${warningWords(authWarning, 'to')} 보내기`, icon: 'send' }, { id: 'back', label: `${warningWords(authWarning, 'from')} 되돌려 보내기`, icon: 'undo' }, { id: 'no', label: '취소' }]);
      if (choice === 'back') { try { await setChat(authWarning.fromAccount ? { id, account: authWarning.fromAccount.id } : { id, auth: authWarning.from }); } catch (cause) { ctx.fail(cause); return false; } } else if (choice !== 'yes') return false;
    }
    return true;
  }
  // Enter while Claude or Codex works steers the running turn (sent now, folded into it); Tab is the follow-up (held until the turn ends). `/…` lines never steer.
  // Grok Build cannot fold a picture into the running turn, so Enter then stops that turn and sends the line as the next one. Tab still waits.
  async function submit(mode: 'steer' | 'queue' = 'steer') {
    if (pasteUploads.current.pending || ctxRef.current.isWorktreeMerging?.(id)) return;
    const typed = text.trim();
    if ((!typed && !images.length) || !view.ready) return;
    // `!command` runs a shell command (runs beside a working turn too); `!…` sends a message that starts with `!`.
    const shellInput = parseShellInput(typed);
    let runCommand = shellInput?.kind === 'run' ? shellInput.command : '';
    if (shellInput?.kind === 'empty') { note('사용법: !명령 — 이 폴더에서 셸 명령을 직접 실행합니다. 예: !git status (!로 시작하는 메시지는 \\!로 시작해 보내세요)'); setText(''); return; }
    if (shellInput?.kind === 'ambiguous') {
      const choice = await ctx.pick(`“${shellInput.command.length > 60 ? `${shellInput.command.slice(0, 60)}…` : shellInput.command}”을(를) 셸 명령으로 실행할까요, 메시지로 보낼까요?`, [{ id: 'run', label: '셸 명령으로 실행', icon: 'terminal' }, { id: 'send', label: '메시지로 보내기', icon: 'send' }, { id: 'no', label: '취소' }]);
      if (choice === 'run') runCommand = shellInput.command; else if (choice !== 'send') return;
    }
    if (runCommand) {
      try { await ctx.call('chat/shell', { id, command: runCommand }); ctx.recordActivity?.('chat', id); setText(''); setRecall(null); setCompact(true); clearChatDevDraft(ctx.projectId, id); } catch (cause) { note(cause instanceof Error ? cause.message : String(cause)); }
      return;
    }
    const message = shellInput?.kind === 'escaped' ? shellInput.text.trim() : typed;
    if (!message && !images.length) return;
    const command = /^\/([\w:-]+)(?:\s+(.*))?$/s.exec(message);
    if (command) setRecentSlash(recordSlashUse(command[1]));
    if (command && LOCAL.some(item => item.name === command[1])) { setText(''); setCompact(true); clearChatDevDraft(ctx.projectId, id); try { await runLocal(command[1], (command[2] ?? '').trim()); } catch (cause) { ctx.fail(cause); } return; }
    if (!await confirmSend(message)) return;
    ctx.recordActivity?.('chat', id); orchDock?.onSent?.(message);
    // A command stays a command: what is replied to waits for the next message.
    const quote = command || shellInput ? '' : reply; if (quote) setReply('');
    const attachments = images; setText(''); setRecall(null); setImages([]); setCompact(true); setPicked(''); setModePicked(false); setPlanModelPicked(false); if (planFlowOn) setPlanSent(true); clearChatDevDraft(ctx.projectId, id);
    // Match the server's file threshold so a pasted log keeps its outer whitespace too.
    const words = message && !shellInput && !command && new Blob([text]).size > 64 * 1024 ? text : message || '(이미지)', body = quote ? withReply(quote, words) : words, kept = quote ? withReply(quote, text) : text;
    const giveBack = () => { restoreDraft(text, attachments); if (quote) setReply(now => now || quote); };
    if (busy && mode === 'steer' && foldIn && !message.startsWith('/')) {
      const clientMessageId = crypto.randomUUID();
      pendingSteers.current.set(clientMessageId, { text: kept, images: attachments });
      if (!await transmit(body, attachments, true, clientMessageId) && pendingSteers.current.delete(clientMessageId)) giveBack();
    }
    else if (busy && mode === 'steer' && isAcpAgent(agent) && !message.startsWith('/')) { setQueue(items => enqueueSendNow(items, { text: body, images: attachments, draft: kept, now: true })); interrupt(false); }
    else if (busy || queue.length || queueSending) setQueue(items => [...items, { text: body, images: attachments, draft: kept }]);
    else if (!await transmit(body, attachments)) giveBack();
  }
  // Files that are not images go into the message as `@path` (the agent reads them itself): the dropped file's own path, or the copy
  // the server keeps when this window cannot name one (a browser, or another PC's window: filePaths).
  async function mentionFiles(files: File[], pasted?: string) {
    try {
      const paths = await filePaths(files, ctx.call);
      if (!paths.length) return;
      setText(current => `${current}${current && !/\s$/.test(current) ? ' ' : ''}${paths.map(path => formatMention(path)).join(' ')} `);
      toastAttached(paths.length);
      if (pasted === undefined) box.current?.focus();
    } catch (cause) {
      if (pasted !== undefined) {
        setText(current => current ? `${current}\n\n${pasted}` : pasted);
        const detail = cause instanceof Error ? ` ${cause.message}` : '';
        ctx.fail(new Error(`텍스트 파일을 첨부하지 못해 원문을 입력창에 넣었습니다.${detail}`, { cause }));
      } else ctx.fail(cause);
    }
  }
  function attachPastedText(source: string) {
    if (isShellDraft(text)) return false;
    const file = pastedTextFile(source);
    if (!file) return false;
    const uploads = pasteUploads.current;
    uploads.pending++;
    setAttachingPaste(true);
    uploads.tail = uploads.tail.then(() => mentionFiles([file], source)).finally(() => {
      if (--uploads.pending === 0) setAttachingPaste(false);
    });
    return true;
  }
  // The copied picture: the phone's app reads its clipboard (a tap is needed), a browser asks for permission. It then goes the way a picked file does.
  async function attachClipboardImage() {
    try {
      const found = isRemote ? clipImageFromApp(await remoteReadClipboard()) : await clipImageFromBrowser(navigator.clipboard?.read?.bind(navigator.clipboard));
      if ('message' in found) { ctx.fail(new Error(found.message)); return; }
      await attach([found.file]);
    } catch (cause) { ctx.fail(cause); }
  }
  async function attach(picked: File[]) {
    // A picker can name a photo without a type: the extension decides, so it is not taken for a plain file.
    const files = picked.map(file => chatImageFile(file) ?? file);
    const isImage = (file: File) => ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type);
    const others = files.filter(file => !isImage(file));
    if (others.length) void mentionFiles(others);
    if (caps?.images === false && others.length < files.length) return ctx.fail(new Error('선택한 모델은 이미지 입력을 지원하지 않습니다.'));
    const accepted = files.filter(isImage);
    if (!accepted.length) return;
    const pending = accepted.slice(0, MAX_CHAT_IMAGES - images.length);
    if (!pending.length) return;
    const limit = isRemote ? REMOTE_IMAGE_BYTES : undefined;
    const large = pending.filter(file => file.size > (limit ?? 4_500_000)).length; if (large) setShrinking(count => count + large);
    try {
      const prepared = await Promise.all(pending.map(file => prepareChatImage(file, limit, { keepOriginal: true })));
      setImages(items => [...items, ...prepared].slice(0, MAX_CHAT_IMAGES));
      toastAttached(prepared.length);
    } catch (cause) { ctx.fail(cause); } finally { if (large) setShrinking(count => Math.max(0, count - large)); }
  }
  // A picture the phone's keyboard put into the input (its clipboard strip): the chat whose input has the focus attaches it.
  const attachRemote = useRef(attach); attachRemote.current = attach;
  useEffect(() => isRemote ? onRemoteImage(file => { if (!box.current || document.activeElement !== box.current) return false; void attachRemote.current([file]); return true; }) : undefined, []);
  const answer = (approval: Approval, allow: boolean, always: boolean, answers?: Record<string, string[]>, extra?: PlanAnswer) => void (extra?.handoff ? ctx.call('chat/plan-handoff', { id, requestId: approval.requestId }) : ctx.call('chat/approve', { id, requestId: approval.requestId, allow, always, answers, ...extra })).catch(ctx.fail);
  const interrupt = (sendSteers = false) => { releaseUiSends(id); void ctx.call('chat/interrupt', { id, sendSteers }).catch(ctx.fail); };
  const allowBlocked = (toolUseIds: string[], retry: boolean) => ctx.call('chat/allow-blocked', { id, toolUseIds, retry }).catch(ctx.fail);
  const stopTask = (toolUseId: string) => void ctx.call('chat/stop-task', { id, toolUseId }).catch(ctx.fail);
  function resume() {
    if (resuming) return;
    if (busy) { ctx.fail(new Error('응답이 끝난 뒤 이전 대화를 불러올 수 있습니다.')); return; }
    setResumeOpen(true);
  }
  async function pickResume(choice: { kind: 'chat'; id: string } | { kind: 'cli'; sessionId: string }) {
    setResumeOpen(false); setResuming(true);
    try { await (choice.kind === 'chat' ? ctx.resumeChat(choice.id, agent, id) : ctx.importCliChat(choice.sessionId, id, agent)); }
    catch (cause) { ctx.fail(cause); }
    finally { setResuming(false); }
  }

  const complete = (name: string) => { setText(`/${name} `); box.current?.focus(); };

  const handoffLine = useCallback((name: unknown) => handoffVerifiedLine(viewRef.current, name), []);
  const agentState = view.approvals.length || (state.handoff && state.status === 'working') ? 'attention' : state.status === 'working' ? 'working' : 'idle';
  // After /clear the earlier history stays in `items` but is hidden: the pane shows the start screen again.
  const awaiting = useMemo(() => awaitingTools(view.items, view.approvals, view.results), [view.items, view.approvals, view.results]);
  const askingAgents = useMemo(() => approvalAgents(view.items, view.approvals), [view.items, view.approvals]);
  const waitingAgents = useMemo(() => new Set(askingAgents.values()), [askingAgents]);
  const shown = useMemo(() => { const from = lastIndexWhere(view.items, item => item.kind === 'divider'); return from < 0 ? view.items : view.items.slice(from + 1); }, [view.items]);
  // The orchestrator's dock also hands the screen its last exchange and whether the turn runs, for the stream above the composer (orchestration/hud.ts).
  const tellLast = orchDock?.onLast, orchLast = useMemo(() => { if (!tellLast) return null; const said = lastSaid(view.items, view.results), hud = hudSaid(view.items); return said || hud ? { ...(said ?? { from: 'me' as const, text: '' }), hud, working: busy } : null; }, [tellLast, view.items, view.results, busy]);
  const orchLastKey = orchLast && JSON.stringify(orchLast);
  useEffect(() => { tellLast?.(orchLast); }, [tellLast, orchLastKey]);
  const { turns, workingTurn } = useMemo(() => turnsOf(shown, busy), [shown, busy]), lastTurn = turns.at(-1);
  // The pin is measured on scroll, but a new conversation (/clear) replaces the thread without one: the previous conversation's last request (often a
  // message from the agent bus) stayed pinned above the new, empty chat. It is measured again whenever the thread starts somewhere else.
  const threadStart = shown[0]?.key ?? '';
  useLayoutEffect(() => { if (!threadStart) setPin(null); else syncPin(); }, [threadStart, syncPin]);
  // Only the newest turns are in the DOM; the rest load as the reader scrolls up (a long chat was thousands of elements per pane, laid out and kept in memory for every open tab).
  const [turnLimit, setTurnLimit] = useState(TURN_PAGE);
  const hiddenTurns = Math.max(0, turns.length - turnLimit), renderedTurns = hiddenTurns ? turns.slice(hiddenTurns) : turns;
  // The view stays on what the reader was looking at: the browser's scroll anchoring does not apply at scrollTop 0 (Home, a dragged scrollbar), and a page added above would leave the reader at its top.
  const pageAnchor = useRef<{ height: number; top: number } | null>(null);
  const showEarlier = useCallback(() => {
    const element = scroller.current; if (pageAnchor.current || !element) return;
    pageAnchor.current = { height: element.scrollHeight, top: element.scrollTop }; setTurnLimit(limit => limit + TURN_PAGE);
  }, []);
  useLayoutEffect(() => {
    const anchor = pageAnchor.current, element = scroller.current; if (!anchor || !element) return;
    pageAnchor.current = null;
    const want = anchor.top + element.scrollHeight - anchor.height;
    if (Math.abs(element.scrollTop - want) > 1) element.scrollTop = want;
  }, [turnLimit]);
  // Saving data, the turns before the first one fetched come from the PC as the reader reaches the top (a page of whole turns at a time).
  const historyRef = useRef(history); historyRef.current = history;
  const loadingOlder = useRef(false);
  // One page is always here before the reader gets to it (olderAhead); reaching the top then only shows it.
  const pageBefore = useCallback((before: number): Promise<any> => {
    const held = olderAhead.current;
    if (held?.before === before) return held.page;
    const page = ctxRef.current.call('chat/history', { id, before });
    olderAhead.current = { before, page };
    page.catch(() => { if (olderAhead.current?.page === page) olderAhead.current = null; });
    return page;
  }, [id]);
  useEffect(() => {
    const { before, more } = history;
    if (!dataSaver || !visible || !view.ready || !more || before === null) return;
    const timer = setTimeout(() => { void pageBefore(before).catch(() => {}); }, OLDER_AHEAD_MS);
    return () => clearTimeout(timer);
  }, [history, visible, view.ready, pageBefore]);
  const loadOlder = useCallback(() => {
    const { before, more } = historyRef.current, element = scroller.current;
    if (!more || before === null || loadingOlder.current || !element) return;
    loadingOlder.current = true;
    void pageBefore(before).then(page => {
      const added = (page.events ?? []).filter((event: any) => event.kind === 'user' || event.kind === 'peer_message' || event.kind === 'divider').length;
      pageAnchor.current = { height: element.scrollHeight, top: element.scrollTop };
      applyRef.current(view => prependPage(view, page));
      setHistory({ before: typeof page.before === 'number' ? page.before : null, more: page.more === true });
      setTurnLimit(limit => limit + Math.max(1, added));
    }).catch(() => {}).finally(() => { loadingOlder.current = false; });
  }, [pageBefore]);
  // Scrolling within reach of the top (onScroll) loads the next page; following the bottom (opening the chat) must not.
  const hiddenRef = useRef(0); hiddenRef.current = hiddenTurns;
  // Subagents (Claude's Agent calls). Their steps leave the thread for their own card, tracker row and drawer.
  const agentsSeen = useRef<SubAgent[]>([]);
  // Subagents: Claude's Agent calls, and the ACP Task calls (only drawn once the protocol reports them).
  const agentList = useMemo(() => agentsSeen.current = keepAgents(agentsSeen.current, !retired ? agentsOf(shown, view.results, view.tasks, busy, state.liveTasks, state.effort, view.activeTaskCalls) : []), [retired, shown, view.results, view.tasks, busy, state.liveTasks, state.effort, view.activeTaskCalls]);
  const agentKey = agentList.map(item => item.id).join(' ');
  const agentIds = useMemo(() => new Set(agentKey ? agentKey.split(' ') : []), [agentKey]);
  const agentColors = useMemo(() => new Map(agentKey ? agentKey.split(' ').map((key, index) => [key, agentColor(index)] as const) : []), [agentKey]);
  const runningAgents = agentList.filter(item => item.status === 'running').length, runningJobs = agentList.filter(item => item.job && item.status === 'running').length;
  // "에이전트 2개 · 백그라운드 작업 1개 실행 중…": subagents and jobs counted apart.
  const runningLabel = `${[runningAgents - runningJobs && `에이전트 ${runningAgents - runningJobs}개`, runningJobs && `백그라운드 작업 ${runningJobs}개`].filter(Boolean).join(', ')} 실행 중…`;
  const [agentOpen, setAgentOpen] = useState<string | null>(null), [trackerHidden, setTrackerHidden] = useState('');
  const openedAgent = agentList.find(item => item.id === agentOpen) ?? null;
  // A closed drawer stays mounted for its exit slide (showing the agent it last showed) while it slides off the thread.
  const [leaving, setLeaving] = useState<SubAgent | null>(null), shownAgentRef = useRef<SubAgent | null>(null);
  useEffect(() => {
    if (openedAgent) { shownAgentRef.current = openedAgent; setLeaving(null); return; }
    const last = shownAgentRef.current; shownAgentRef.current = null;
    if (!last || calm()) return;
    setLeaving(last); const timer = setTimeout(() => setLeaving(null), 300); return () => clearTimeout(timer);
  }, [openedAgent]);
  const drawerAgent = openedAgent ?? leaving;
  const agentsValue = useMemo<AgentsValue>(() => ({ agents: new Map(agentList.map(item => [item.id, item])), colors: agentColors, opened: openedAgent?.id ?? null, waiting: waitingAgents, open: (key: string) => setAgentOpen(current => current === key ? null : key), stop: stopTask }), [agentList, agentColors, openedAgent?.id, waitingAgents]);
  // The tracker lists this request's subagents plus any still running from before; dismissed, it stays away until the next request (or a new one starts).
  const lastTurnKey = lastTurn?.[0]?.key ?? '';
  const tracked = useMemo(() => { const own = new Set(toolIds(lastTurn ?? [])); return agentList.filter(item => item.status === 'running' || own.has(item.id)); }, [agentList, lastTurn]);
  const showTracker = tracked.length > 0 && (runningAgents > 0 || trackerHidden !== lastTurnKey);
  const mobile = useMobile();
  const workStatus = <WorkStatus mobile={mobile} state={state} list={showTracker ? tracked : NO_TRACKED} colors={agentColors} opened={openedAgent?.id ?? null} waiting={waitingAgents} onOpen={key => setAgentOpen(current => current === key ? null : key)} onHide={() => setTrackerHidden(lastTurnKey)} />;
  // Pane width is read only while the drawer is open, so a split growing in does not re-render the thread. The width lives on the drawer, not on the pane root.
  const [paneWidth, setPaneWidth] = useState(0), paneRef = useRef<HTMLElement>(null), drawerOpen = useRef(false); drawerOpen.current = Boolean(drawerAgent);
  const drawerDrag = useRef(false), drawerLive = useRef(ctx.settings.agentDrawerWidth || DRAWER_DEFAULT), [drawerPick, setDrawerPick] = useState<number | null>(null);
  useEffect(() => { setDrawerPick(null); }, [ctx.settings.agentDrawerWidth]);
  if (!drawerDrag.current) drawerLive.current = drawerPick ?? ctx.settings.agentDrawerWidth ?? DRAWER_DEFAULT;
  const drawerWidth = clampDrawerWidth(paneWidth, drawerLive.current);
  // 채팅으로 보내기 / ADE에서 복사한 것을 참조로 붙여넣기 (chat-send-ui.tsx). Paths are written against the chat's own working folder.
  const sendCwd = state.cwd || cwd;
  useChatSendTarget(id, sendCwd, setText, box, paneRef);
  const pasteRefs = useChatPasteRefs({ enabled: ctx.settings.chatPasteRefs !== false, box, cwd: sendCwd, root: ctx.root, acceptText: attachPastedText });
  useChatPasteFocus(focused && visible, box, paneRef);
  useEffect(() => {
    const el = paneRef.current; if (!el || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(([entry]) => { if (!drawerOpen.current) return; const width = Math.round(entry.borderBoxSize[0].inlineSize); setPaneWidth(previous => previous === width ? previous : width); });
    observer.observe(el); return () => observer.disconnect();
  }, []);
  // A drawer opening now needs the real width: it was not tracked while the drawer was closed.
  useLayoutEffect(() => { if (drawerAgent && paneRef.current) setPaneWidth(Math.round(paneRef.current.getBoundingClientRect().width)); }, [Boolean(drawerAgent)]);
  const commitDrawerWidth = (value: number) => {
    const pane = paneRef.current?.getBoundingClientRect().width ?? paneWidth;
    const shown = clampDrawerWidth(pane, value);
    // A wider request the pane cannot show (arrow key at the edge) keeps the saved width. Dragging to that edge passes the size it actually landed on.
    if (value !== DRAWER_DEFAULT && shown !== Math.round(value) && shown === clampDrawerWidth(pane, drawerLive.current)) return;
    const stored = value === DRAWER_DEFAULT ? DRAWER_DEFAULT : Math.min(DRAWER_MAX, Math.max(DRAWER_FLOOR, shown));
    drawerLive.current = stored; drawerDrag.current = false; setDrawerPick(stored);
    const current = ctxRef.current.settings;
    if (current.agentDrawerWidth !== stored) ctxRef.current.onSettingsChange({ ...current, agentDrawerWidth: stored });
  };
  // Drag writes the drawer's own width. A streaming re-render reads drawerLive, so the thread's layout is never restyled and the width does not jump back.
  const startDrawerResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault(); event.stopPropagation();
    const handle = event.currentTarget, pane = handle.closest<HTMLElement>('.chat-pane'), aside = handle.parentElement as HTMLElement;
    const startX = event.clientX, paneW = pane?.getBoundingClientRect().width ?? paneWidth, startW = clampDrawerWidth(paneW, drawerLive.current);
    let shown = startW, moved = false;
    drawerDrag.current = true; handle.setPointerCapture(event.pointerId); handle.classList.add('dragging'); document.body.classList.add('resizing');
    const edge = edgeHaptic();
    const move = (e: PointerEvent) => {
      const raw = Math.round(startW - (e.clientX - startX)), next = clampDrawerWidth(pane?.getBoundingClientRect().width ?? paneW, raw);
      edge(next !== raw); if (next !== shown) moved = true; shown = next; drawerLive.current = next; aside.style.width = `${next}px`; pane?.style.setProperty('--drawer-w', `${next}px`);
    };
    const up = () => {
      handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up);
      handle.classList.remove('dragging'); document.body.classList.remove('resizing'); drawerDrag.current = false;
      if (moved) commitDrawerWidth(shown); else drawerLive.current = drawerPick ?? ctxRef.current.settings.agentDrawerWidth ?? DRAWER_DEFAULT;
    };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
  };
  // ---- Keys of the pane outside the message box: the waiting card (oldest first) and moving through the conversation (ChatKeys.tsx, chat-keys.ts) ----
  const keyName = useKeyName(ctx.settings.chatKeys), cardLabels = useCardLabels(ctx.settings.chatKeys), cardActions = useRef<MutableRefObject<CardActions> | null>(null);
  const cardBinding = useMemo<CardKeyBinding>(() => ({ labels: cardLabels, register: (actions, on) => { if (on) cardActions.current = actions; else if (cardActions.current === actions) cardActions.current = null; } }), [cardLabels]);
  const [find, setFind] = useState(0), lastJump = useRef<{ key: string; at: number } | null>(null);
  // Previous/next request from where the reader is (or from the last jump while the smooth scroll is still on its way); older pages load when the top is reached.
  const jumpTurn = (dir: -1 | 1, retried = false) => {
    const root = scroller.current; if (!root) return;
    const nodes = [...root.querySelectorAll<HTMLElement>('[data-user-key]')], edge = root.getBoundingClientRect().top, last = lastJump.current;
    const from = last && Date.now() - last.at < 700 ? nodes.findIndex(node => node.dataset.userKey === last.key) : -1;
    const at = turnJumpTarget(nodes.map(node => (node.closest('.chat-turn') ?? node).getBoundingClientRect().top - edge), dir, from >= 0 ? from : null);
    hintSeen('keyturn');
    if (at === null) {
      if (dir < 0 && hiddenRef.current > 0 && !retried) { showEarlier(); requestAnimationFrame(() => requestAnimationFrame(() => jumpTurn(dir, true))); }
      else if (dir > 0) { lastJump.current = null; jumpToEnd(); }
      return;
    }
    lastJump.current = { key: nodes[at].dataset.userKey ?? '', at: Date.now() };
    release(); nodes[at].scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'start' }); syncPin();
  };
  // A side chat starts as a copy of this conversation, so there must be one, on an agent that can copy it. After a /clear the ones it had still open.
  const openSide = embed ? undefined : side?.openAt, chatSides = view.state.sides ?? NO_SIDES;
  const roleWork = useMemo(() => ({ sides: chatSides, open: openSide ?? null }), [chatSides, openSide]), helper = view.state.helper;
  const sideOn = Boolean(side) && can('chat/side') && (embed === 'side' || (!embed && !retired && (agent === 'claude' || agent === 'codex') && Boolean(view.state.sessionId || view.state.sides?.length)));
  useEffect(() => { if (!quote) return; setReply(quote); onQuoted?.(); focusEnd(box); }, [quote]);
  const runThread = (action: ThreadAction) => {
    const root = scroller.current;
    if (action === 'turnPrev' || action === 'turnNext') jumpTurn(action === 'turnPrev' ? -1 : 1);
    else if (action === 'bottom') { lastJump.current = null; jumpToEnd(); }
    else if (action === 'top') { if (!root) return; release(); setTurnLimit(limit => Math.max(limit, turns.length)); requestAnimationFrame(() => root.scrollTo({ top: 0, behavior: calm() ? 'auto' : 'smooth' })); }
    else if (action === 'pageUp' || action === 'pageDown') { if (!root) return; if (action === 'pageUp') release(); root.scrollBy({ top: (action === 'pageUp' ? -1 : 1) * root.clientHeight * 0.85, behavior: calm() ? 'auto' : 'smooth' }); }
    else if (action === 'find') setFind(value => value + 1);
    else if (action === 'sideChat') { const picked = embed ? null : threadSelection(thread.current); if (picked && sideOn) { side!.ask(picked.text); getSelection()?.removeAllRanges(); } else if (sideOn) side!.toggle(); }
    else { const copied = action === 'copyAnswer' ? lastAnswer(turns, agentIds) : lastCode(turns); if (copied) copyText(copied); else toast('block', action === 'copyAnswer' ? '복사할 답변이 없습니다' : '복사할 코드 블록이 없습니다'); }
  };
  const composerKey = usePaneKeys({ pane: paneRef, active: focused && visible, cardId: view.approvals[0]?.requestId ?? '', overrides: ctx.settings.chatKeys, card: cardActions, onThread: runThread });
  // A card answered while focus was nowhere (the composer had stepped aside for it): the message box takes focus back, still folded, so typing just goes on.
  const hadCard = useRef(false), hasCard = view.approvals.length > 0;
  useEffect(() => {
    const had = hadCard.current; hadCard.current = hasCard;
    if (had && !hasCard && focused && visible && (!document.activeElement || document.activeElement === document.body)) { autoFocus.current = true; box.current?.focus({ preventScroll: true }); autoFocus.current = false; }
  }, [hasCard]);
  // What the running turn is doing right now, for the status row under it ('' = thinking).
  const activityLabel = useMemo(() => {
    if (!busy || !lastTurn) return '';
    if (view.approvals.length) return view.approvals.every(item => item.questions?.length) ? '답변을 기다리는 중' : view.approvals.some(item => item.tool === 'ExitPlanMode' || item.tool === '계획 승인') ? '계획 검토를 기다리는 중' : '승인을 기다리는 중';
    for (let at = lastTurn.length - 1; at >= 0; at--) {
      const item = lastTurn[at];
      if (item.kind === 'assistant') {
        if (item.sub) continue;
        const block = item.blocks[lastIndexWhere(item.blocks, shownBlock)];
        if (!block) continue;
        if (block.type === 'tool_use' && isAgentTool(block.name) && runningAgents) return runningLabel;
        if (block.type === 'tool_use') return view.results[block.id] ? (runningAgents ? runningLabel : '') : roleWaiting(block) ? roleWaiting(block)! : isHandoffWait(block.name) ? '실행을 기다리는 중…' : `${toolLabel(block.name)} ${block.partial ? '준비 중' : '실행 중'}…`;
        if (block.type === 'text' && !block.partial && runningAgents) return runningLabel;
        if (block.type === 'thinking') return '';
        return block.partial ? '응답을 작성하는 중…' : '';
      }
      if (item.kind === 'user') { const slash = parseChatSlashCommand(item.text); return slash?.name ? `/${slash.name} 실행 중…` : ''; }
    }
    return '';
  }, [busy, lastTurn, view.approvals.length, view.results, runningAgents, runningLabel]);
  const hiddenAgents = useHiddenAgents(ctx.settings.agentsOff);
  // The switcher lists the current provider plus every visible one; with nobody to switch to, it is not shown at all.
  const providers = (['claude', 'codex', 'grok'] as const).filter(item => item === agent || !hiddenAgents.includes(item));
  const empty = view.ready && !shown.length && !busy;
  const startScreen = empty || providerSwap;
  const mergingWorktree = Boolean(ctx.isWorktreeMerging?.(id));
  // The chat's git worktree: badges in the header and under the composer, the start-screen choice and its dialogs (ChatWorktree.tsx).
  const worktree = useChatWorktree({
    id, state: view.state, call: ctx.call, busy: busy || mergingWorktree, fresh: empty, title, fail: ctx.fail,
    prefill: request => setText(draft => draft.trim() ? `${draft}\n\n${request}` : request), visible, ready: view.ready,
    mergeRequest: ctx.worktreeMerge, dismissMergeRequest: ctx.dismissWorktreeMerge, startMerge: ctx.startWorktreeMerge
  });
  const turnError = lastTurn?.some(item => item.kind === 'error');
  const otherAcpOptions = isAcpAgent(agent) ? acpOptions.filter(option => !isAcpEffort(option)) : [];
  // Models can come with many options: from two on (besides model and Effort) they all live behind one settings button.
  const forcePanel = otherAcpOptions.length >= 2;
  const modeDd = <Dropdown labelOnlyTip locked={locked} label="권한 모드" className={`chat-mode${hint === 'keymode' || hint === 'modeedit' || hint === 'planauto' || hint === 'planhandoff' ? ' hint-anchor' : ''}`} value={state.permissionMode} options={modes.map(mode => ({ value: mode, label: permissionLabel(mode, agent), icon: MODE_ICONS[mode] ?? 'tune', color: permissionModeColor(mode) }))} onChange={mode => { void chooseMode(mode).then(pickedBy('keymode'), ctx.fail); if (agent === 'codex' && mode === 'auto' && busy) note('자동 승인은 진행 중인 응답이 끝난 뒤 다음 응답부터 적용됩니다. (Bypass는 바로 적용됩니다)'); }} />;
  const sandboxReadOnly = state.permissionMode === 'plan' || state.role === 'orchestrator';
  const sandboxDd = agent === 'codex' && !helper && embed !== 'side' && caps?.sandboxes?.length ? sandboxReadOnly ? <span className="chat-foot-note">샌드박스: 읽기 전용</span>
    : <Dropdown locked={locked} label="샌드박스" className="chat-mode chat-sandbox" value={sandboxKey(state.sandbox, state.network)} options={sandboxOptions} onChange={key => { const [sandbox, network] = sandboxFromKey(key); void setChat({ id, sandbox, network }).catch(ctx.fail); }} /> : null;
  const planFlowCtl = planFlowOn ? <PlanFlowControls auto={state.autoPlan === true} target={state.planHandoff} locked={locked || undefined} onAuto={() => { void ctx.call('chat/plan-flow', { id, autoPlan: !state.autoPlan }).catch(ctx.fail); }} onTarget={() => setHandoffOpen(true)} /> : null;
  const bypassBtn = isAcpAgent(agent) && caps?.runEverything ? <button type="button" className="chat-switch run-everything" aria-pressed={state.runEverything === true} aria-label="Run Everything" disabled={Boolean(locked)} title={locked || '명령 실행 확인 생략'} onClick={() => { void setChat({ id, runEverything: !state.runEverything }).catch(ctx.fail); }}>Bypass</button> : null;
  const noteItems = <>{!empty && state.addDirs.length > 0 && <span className="chat-foot-note" title={state.addDirs.join('\n')}>폴더 +{state.addDirs.length}</span>}</>;
  const effortLocked = codexEffortPending ? openError || (modelProbeStatus === 'failed' ? 'Effort 목록을 불러오지 못했습니다' : '이 모델의 Effort 확인 중') : locked;
  const effortCtl = (effortOptions.length > 0 || codexEffortPending) && <span className="effort-wrap"><Dropdown labelOnlyTip locked={effortLocked} label="Effort" className={`chat-effort effort-${effortLevel(state.effort) || 'medium'}${hint === 'keyeffort' ? ' hint-anchor' : ''}`} value={state.effort ?? (effortOptions.includes('medium') ? 'medium' : '')} placeholder={state.effort ? effortLabel(state.effort) : 'Effort'} placeholderIcon={agent === 'codex' ? 'monitoring' : undefined} options={effortOptions.map(item => ({ value: item, label: effortLabel(item), ...effortStyle[effortLevel(item)] }))} onChange={effort => void chooseEffort(effort).then(pickedBy('keyeffort'), ctx.fail)} /><EffortSparks level={effortLevel(state.effort) || 'medium'} /></span>;
  const optionItems = <>{acpOptions.filter(isAcpSwitch).map(option => <button type="button" key={option.id} className={`chat-switch${option.id === 'fast' ? ' fast' : ''}`} aria-pressed={option.currentValue === 'true'} disabled={Boolean(locked)} title={locked || undefined} onClick={() => setOption(option.id, option.currentValue === 'true' ? 'false' : 'true')}>{option.id === 'fast' ? 'Fast' : option.name}</button>)}{maxOption && <button type="button" className="chat-max" aria-pressed={maxSelected(maxOption)} disabled={Boolean(locked)} title={locked || '최대 컨텍스트'} onClick={() => setOption(maxOption.id, maxSelected(maxOption) ? maxOffValue(maxOption) : maxOnValue(maxOption))}>MAX</button>}{!maxOption && maxContext && <button type="button" className="chat-max" aria-pressed={contextOption?.currentValue === maxContext.on} disabled={Boolean(locked)} title={locked || '이 모델의 최대 컨텍스트'} onClick={() => setOption(contextOption!.id, contextOption?.currentValue === maxContext.on ? maxContext.off : maxContext.on)}>MAX</button>}{acpOptions.filter(option => !isAcpSwitch(option) && !isAcpEffort(option) && !(maxOption && option.id === maxOption.id)).map(option => { const name = acpSettingName(option); return <span key={option.id}><Dropdown locked={locked} label={name} className="chat-model-config" value={option.currentValue} placeholder={name} options={option.options.map(item => ({ value: item.value, label: `${name}: ${item.name}`, hint: item.description }))} onChange={value => setOption(option.id, value)} /></span>; })}</>;
  const hasMore = forcePanel || Boolean(bypassBtn || sandboxDd) || planFlowOn || (!empty && state.addDirs.length > 0) || acpOptions.some(option => isAcpSwitch(option) || (!isAcpEffort(option) && !(maxOption && option.id === maxOption.id))) || Boolean(maxOption || maxContext);
  const panelItems = <>{planFlowCtl}{bypassBtn}{sandboxDd}{optionItems}{noteItems}</>;
  const tuneButton = <span className={`tune-wrap${forcePanel || sandboxDd ? ' forced' : ''}${hasMore ? ' more' : ''}`}>
    <button type="button" className="chat-tune" popoverTarget={tunePanel} aria-label="채팅 옵션" title="채팅 옵션">
      <span className="tune-ico"><SettingGlyph icon="tune" size={15} /></span>
      {isAcpAgent(agent) && state.runEverything && <span className="tune-ico" style={{ color: 'var(--sandbox-full)' }}><SettingGlyph icon="lock_open" size={15} /></span>}
      {acpOptions.filter(isAcpSwitch).filter(option => option.currentValue === 'true').map(option => <span className="tune-ico" key={option.id}><SettingGlyph icon={option.id === 'fast' ? 'bolt' : 'toggle_on'} size={15} /></span>)}
      {((maxOption && maxSelected(maxOption)) || (!maxOption && maxContext && contextOption?.currentValue === maxContext.on)) && <span className="tune-ico" style={{ color: '#f2566e' }}><SettingGlyph icon="local_fire_department" size={15} /></span>}</button>
    <div id={tunePanel} popover="auto" className="chat-tune-panel" role="dialog" aria-label="채팅 옵션" onToggle={event => placeAbove(event, 'right')}>{panelItems}</div>
  </span>;
  const chatTheme = themeById(ctx.settings.theme);
  const chatDark = ctx.settings.chatDarker && chatTheme.scheme === 'dark' && chatTheme.id !== 'dark' ? chatDarkVars(chatTheme.vars) : undefined;
  useReplyEscape(!!reply && visible && !retired && !view.approvals.length, { pane: paneRef, box, cancel: () => setReply('') });
  return <ChatUiContext.Provider value={uiBlocks}><SetDiffLayoutContext.Provider value={setDiffLayout}><CwdContext.Provider value={state.cwd ?? ''}><AwaitingContext.Provider value={awaiting}><DeniedContext.Provider value={view.denied ?? NO_DENIED}><AgentsContext.Provider value={agentsValue}><LocalCardsContext.Provider value={localCards}><section ref={paneRef} className={`terminal-pane chat-pane ${focused ? 'focused' : ''}`} data-chat-dark={chatDark ? '' : undefined} data-drawer={drawerAgent ? 'over' : undefined} data-feedback-region="채팅 pane" data-kind="chat" data-embed={embed} data-empty={startScreen || undefined} data-swap={providerSwap || undefined} data-agent={agent} data-agent-state={agentState} style={{ '--chat-font': `${ctx.settings.chatFontSize}px`, '--chat-width': chatWidths[ctx.settings.chatWidth], '--drawer-w': drawerAgent ? `${drawerWidth}px` : undefined, ...chatDark } as CSSProperties} onMouseDownCapture={() => onFocus(id)} onFocus={() => onFocus(id)}
    onDragEnter={event => { if (isFileDrag(event)) { event.preventDefault(); dragDepth.current++; setDropping(true); } }}
    onDragOver={event => { if (isFileDrag(event)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDropping(true); } }}
    onDragLeave={event => { if (isFileDrag(event) && --dragDepth.current <= 0) { dragDepth.current = 0; setDropping(false); } }}
    onDrop={event => { dragDepth.current = 0; setDropping(false); if (!event.dataTransfer.files.length) return; event.preventDefault(); void attach([...event.dataTransfer.files]); }}>
    <ImageGallery><div className="chat-drop" data-on={dropping || undefined} aria-hidden="true"><div className="chat-drop-card"><span className="chat-drop-icon"><Icon name="plus" size={26} /></span><b>여기에 놓아 첨부</b><span>이미지는 그림으로, 그 밖의 파일은 경로(@)로 입력창에 붙여넣습니다</span></div></div>
    <div className="pane-tools" role="toolbar" aria-label="채팅 pane">
      {agent === 'claude' && ctx.settings.cacheTimer && view.state.cache && <CacheTimer cache={view.state.cache} working={view.state.status === 'working'} warn={ctx.settings.cacheWarn} />}
      <span className="pane-title" data-copy={view.state.sessionId ? '' : undefined} title={view.state.sessionId ? '세션 ID 복사' : undefined} onClick={() => view.state.sessionId && copyText(view.state.sessionId)}><span className="pane-mark"><Icon name={agent} size={12} /></span><span className="pane-label">{title || `${agentLabel}, ${basename(cwd.replace(/\\/g, '/'))}`}</span>{worktree.head}
        {view.approvals.length > 0 && <span className="question-alert" role="img" aria-label="승인 필요" title="도구 실행 승인 대기"><Icon name="alert" size={12} /></span>}
        {orchOn && !embed && view.state.role === 'runner' && view.state.adopted && <span className="pane-orch" role="img" aria-label="오케스트레이터 러너" title="오케스트레이터 러너"><Icon name="hub" size={11} /></span>}</span>
      <span className="pane-actions">
        {!embed && !isMobile() && <PaneQuickBar where="pane" />}
        {/* Buttons that cannot work right now are hidden, not dimmed. */}
        {sideOn && !embed && <IconButton icon="sideChat" tip="header" className={side!.waiting ? 'side-toggle waiting' : 'side-toggle'} label={side!.waiting ? '사이드 채팅이 답을 기다립니다' : `사이드 채팅${view.state.sides?.length ? ` ${view.state.sides.length}개` : ''} (본 대화에 남기지 않고 묻기)`} keys={keyName('sideChat')} pressed={side!.open} count={view.state.sides?.length} onClick={side!.toggle} />}
        {noKeyboard() && <IconButton icon="search" tip="header" label="대화에서 찾기" onClick={() => runThread('find')} />}
        {view.state.sessionId && <IconButton icon="chart" tip="header" label="세션 통계 (/stats)" className={hint === 'stats' ? 'hint-anchor' : ''} onClick={() => { hintSeen('stats'); setStatsOpen(true); }} />}
        {view.state.status === 'idle' && <IconButton icon="terminal" tip="header" label={view.state.sessionId ? '터미널로 전환 (같은 세션 이어가기)' : '터미널로 전환 (새 터미널 열기)'} className={hint === 'tocli' ? 'hint-anchor' : ''} onClick={() => { hintSeen('tocli'); ctx.toTerminal(id, !view.state.sessionId); }} />}
        {(view.state.status === 'idle' || ((agent === 'claude' || agent === 'codex') && view.state.sessionId)) && <i className="pane-sep" aria-hidden="true" />}
        {handable && !view.state.role && <IconButton icon="hub" tip="header" label="오케스트레이터로 넘기기" onClick={() => setPromoting(true)} />}
        {handable && view.state.role === 'runner' && view.state.adopted && <IconButton icon="hub" tip="header" className="active" label="오케스트레이터에서 떼기" onClick={() => void api('orch/detach', { projectId: ctx.projectId, chatId: id }).catch(ctx.fail)} />}
        <IconButton icon="plus" tip="header" label="새 대화 (/clear)" onClick={() => void resetChat().catch(ctx.fail)} />
        <SplitButton onSplit={direction => onSplit(id, direction)} />
        <IconButton icon={zoomed ? 'minimize' : 'maximize'} tip="header" label={zoomed ? '원래 크기로' : '최대화'} action="zoom" onClick={() => onZoom(id)} />
        <IconButton icon="x" label="채팅 닫기" onClick={() => ctx.onClose(id)} /></span></div>
    {/* 둘러보기(projectId 'tour')는 연습 화면이라 실제 CLI 업데이트 안내·실행 버튼을 띄우지 않는다. */}
    {mobile && workStatus}
    <div className="chat-scroll" ref={scroller} onScroll={onScroll} onWheel={event => { windowBlurred.current = false; readingTool.current = false; if (event.deltaY < 0) release(); }} onTouchStart={event => { touchFrom.current = event.touches[0]?.clientY ?? null; }} onTouchMove={event => { windowBlurred.current = false; onTouchMove(event); }} onTouchEnd={settleAtBottom} onTouchCancel={settleAtBottom}
      onClick={event => { if ((event.target as HTMLElement).closest('.chat-tool-head[aria-expanded="false"], .chat-bundle-head[aria-expanded="false"]')) { readingTool.current = true; release(); } }}
      onKeyDown={event => { if (['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) { windowBlurred.current = false; readingTool.current = false; } if (['PageUp', 'ArrowUp', 'Home'].includes(event.key)) release(); }} onPointerDown={event => { if (event.pointerType === 'mouse' && event.target === event.currentTarget) { windowBlurred.current = false; readingTool.current = false; release(); } }}>
      {find > 0 && <div className="chat-find-wrap"><ChatFind thread={thread} scroller={scroller} version={`${view.items.length}:${view.items.at(-1)?.key}:${turnLimit}:${view.state.status}`} hidden={hiddenTurns} focusKey={find} onLoadAll={() => setTurnLimit(turns.length)} onReveal={release} onClose={() => { setFind(0); box.current?.focus({ preventScroll: true }); }} /></div>}
      {pin && <div className="chat-pin-wrap"><button type="button" className="chat-pin" aria-label="요청한 내용으로 이동" title={keyName('turnPrev') ? `요청한 내용으로 이동 (${keyName('turnPrev')})` : '요청한 내용으로 이동'} onClick={() => { jumpToUser(pin.key); setPicked('keyturn'); }}><Icon name="arrowUp" size={14} /><span>{pin.text}</span></button></div>}
      <ChatQuote thread={thread} scroller={scroller} enabled={visible && !retired && !readOnly && embed !== 'reader'} onReply={quote => { setReply(quote); focusEnd(box); }} onAside={sideOn && !embed ? side!.ask : undefined} />
      <div className="chat-thread" ref={thread}>
        {openError && <div className="chat-msg error" role="alert"><Icon name="alert" size={14} /><span>{openError}</span></div>}
        {hiddenTurns > 0 && <button type="button" className="chat-earlier" onClick={showEarlier}>이전 대화 {hiddenTurns}개 더 보기</button>}
        {hiddenTurns === 0 && history.more && <button type="button" className="chat-earlier" onClick={loadOlder}>이전 대화 더 보기</button>}
        <HandoffLineContext.Provider value={handoffLine}><RoleWorkContext.Provider value={roleWork}><TurnFilesContext.Provider value={turnFiles}>{renderedTurns.map(items => <Turn key={items[0].key} items={items} agentIds={agentIds} settled={items !== workingTurn} working={items === workingTurn} results={view.results} settings={ctx.settings} plainThinking={agent === 'claude' || agent === 'codex'} quiet={embed === 'side'} onBranch={embed || caps?.branch === false ? undefined : branch} onRewind={caps?.rewind === false ? undefined : rewind} onRecover={state.recoverable ? recoverSession : undefined} recovering={recovering} />)}</TurnFilesContext.Provider></RoleWorkContext.Provider></HandoffLineContext.Provider>
        {rewindAsk && <FilePlanDialog mode={{ kind: 'rewind', uuid: rewindAsk, changes: rewindChanges(view.items, rewindAsk) }} ctx={turnFiles} onClose={() => setRewindAsk('')} />}
        {!empty && <ChatStatusRow active={busy} visible={visible} turnStartedAt={state.turnStartedAt} effort={state.effort} tokens={view.thinkingTokens} label={view.compacting ? '컨텍스트를 압축하는 중… 대화가 길수록 오래 걸립니다' : activityLabel || (state.configuring ? '설정을 적용하는 중' : busy ? setupActivity(view.items) : '')} />}
        {view.steers.map(item => { const bus = parseBusMessages(item.text), notice = bus ? null : parseAdeNotice(item.text), back = bus || notice ? null : parseRoleResult(item.text); return back ? <div className="chat-msg user" key={item.uuid}><UserMessageBubble text={item.text} className="bus"><RoleResultCard result={back} /></UserMessageBubble></div> : notice ? <div className="chat-msg user" key={item.uuid}><UserMessageBubble text={item.text} className="bus"><NoticeCard notice={notice} /></UserMessageBubble></div> : bus ? <div className="chat-msg user" key={item.uuid}><UserMessageBubble text={item.text} className="bus"><BusCards messages={bus} /></UserMessageBubble></div> : <div className="chat-msg user" key={item.uuid}><UserImages previews={item.previews} count={item.images} /><SteerRow cancel={!item.pending && (caps?.cancelSteer !== false || item.held) ? () => cancelSteer(item.uuid) : undefined}><UserMessageBubble text={item.text} className="steer" markdown={false}><small className="chat-steer">{noKeyboard() || isMobile() ? touchSteerLabel(item.held, embed === 'orchestrator') : item.held ? heldSteerLabel(item.held) : agent === 'codex' ? '스티어링, 반영 대기 중, 회수 불가' : steerLabel(caps?.cancelSteer !== false, embed === 'orchestrator')}</small><span className="chat-bubble-plain">{item.text}</span></UserMessageBubble></SteerRow></div>; })}
        {handable && !view.state.role && promoting && <SuggestCard projectId={ctx.projectId} chatId={id} onClose={() => setPromoting(false)} report={ctx.fail} />}
        {state.error && state.status === 'idle' && !turnError && <ChatErrorAlert message={state.error} recoverable={state.recoverable} recovering={recovering} onRecover={state.recoverable ? recoverSession : undefined} />}
      </div>
    </div>
    {handoffOpen && <PlanHandoffModal current={state.planHandoff} source={agent} call={ctx.call} onClose={() => setHandoffOpen(false)}
      onSave={target => { setHandoffOpen(false); void ctx.call('chat/plan-flow', { id, planHandoff: target }).then(() => hintSeen('planhandoff'), ctx.fail); }} />}
    {hint && HINTS[hint] && <Hint wide={HINTS[hint].wide} title={HINTS[hint].title} text={<GuideTextView text={HINTS[hint].text} keyName={keyName} />} onDone={() => hintSeen(hint)} />}
    {statsOpen && <ChatStatsModal id={id} title={title || agentLabel} agent={agent} call={ctx.call} costUsd={state.costUsd} onClose={() => setStatsOpen(false)} />}
    {resumeOpen && <ResumeModal agent={agent} exclude={id} call={ctx.call} isOpen={ctx.isOpen} onClose={() => setResumeOpen(false)} onPick={choice => void pickResume(choice)} />}
    {modelsOpen && <ModelsModal projectId={ctx.projectId} current={modelValue(selectedModel, aliases)} call={ctx.call} agent={agent} id={id} fallback={catalog} aliases={aliases} settings={ctx.settings} onSettingsChange={ctx.onSettingsChange} onClose={() => setModelsOpen(false)} onPick={value => { setModelsOpen(false); void chooseModel(value).catch(ctx.fail); }} />}
    <div className="chat-start-slot chat-greeting" inert={!startScreen} aria-hidden={!startScreen}>
      {runnerName !== undefined ? <div><p className="orch-drawer-empty">아직 메시지가 없습니다.</p></div> :
      <div><div className="chat-empty"><h2><span className="chat-empty-mark"><Icon name={agent} size={32} /></span><span className="chat-empty-text">{(embed === 'side' ? '본 대화를 알고 있어요. 무엇이든 물어보세요.' : greeting).split(/(?<=[.?!])\s+/).map(line => <span key={line}>{line}</span>)}</span></h2>{embed === 'side' && <p className="chat-empty-hint">여기서 묻고 답한 내용은 본 대화에 들어가지 않습니다.<br />파일은 읽기만 하고 고치지 않습니다.</p>}{embed === 'orchestrator' && <p className="chat-empty-hint">하고 싶은 일을 적어 주세요. 작업으로 나눠 러너에게 맡기고, 진행은 보드에 보여 드립니다.<br />예: "결제 모듈의 실패 테스트를 고쳐 줘"</p>}</div></div>}
    </div>
    <div className="chat-dock">
      {away && <button type="button" className="chat-jump" aria-label="맨 아래로 이동" title={`맨 아래로 (${keyName('threadBottom')})`} onClick={() => { jumpToEnd(); setPicked('keyturn'); }}><Icon name="arrowDown" size={16} /></button>}
      {dockTop}
      {!mobile && workStatus}
      {view.approvals.map((approval, index) => <ApprovalCard key={approval.requestId} handoff={state.planHandoff ? handoffLabel(state.planHandoff) : undefined} keys={index === 0 && focused ? cardBinding : undefined} order={view.approvals.length > 1 ? `${index + 1}/${view.approvals.length}` : undefined} approval={approval} modes={modes} settings={ctx.settings} claude={agent === 'claude'} autoMode={modes.includes('auto') && state.permissionMode !== 'auto' ? agent === 'claude' ? 'now' : agent === 'codex' ? 'nextTurn' : undefined : undefined} trust={entry => agent === 'claude' && agentSettingsHere() ? void ctx.call('agent-settings/trust', { ...entry, on: true }).catch(ctx.fail) : ctx.onSettingsChange({ ...ctx.settings, mcpTrust: { ...ctx.settings.mcpTrust, [agent]: addTrust(ctx.settings.mcpTrust[agent] ?? [], entry) } })} asker={agentsValue.agents.get(askingAgents.get(approval.requestId) ?? '')} askerColor={agentColors.get(askingAgents.get(approval.requestId) ?? '')} onAnswer={(allow, always, answers, extra) => answer(approval, allow, always, answers, extra)} onInterrupt={() => interrupt()} />)}
      {view.approvals.length === 0 && view.blocked && <BlockedCard items={Object.values(view.blocked).filter(item => !dismissedBlocked.has(item.toolUseId))} onAllow={allowBlocked} codexReviews={agent === 'codex' ? state.codexReviews ?? {} : undefined} retryLocked={agent === 'codex' && (state.configuring || view.compacting)} onDismiss={ids => setDismissedBlocked(current => new Set([...current, ...ids]))} />}
      {queue.length > 0 && <div className="chat-queue"><div role="status">{embed === 'runner' ? `전송 대기 ${queue.length}건, 창을 닫으면 대기가 취소됩니다` : sendQueueLabel(queue, embed === 'orchestrator')}</div>
        <ol>{queue.map((item, index) => editOpen && editingQueue!.item === item
          ? <li key={index} className="editing"><textarea autoFocus rows={2} aria-label="대기 메시지 수정" value={editingQueue!.text} onChange={event => setEditingQueue({ item, text: event.target.value })}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); saveQueueEdit(); }
              else if (event.key === 'Escape') { event.preventDefault(); setEditingQueue(null); }
            }} />
            <IconButton icon="check" label="수정 저장 (Enter)" size={12} disabled={!editingQueue!.text.trim()} onClick={saveQueueEdit} />
            <IconButton icon="x" label="수정 취소 (Esc)" size={12} onClick={() => setEditingQueue(null)} /></li>
          : <li key={index}><span>{item.text}</span><UserImages previews={item.images.map(image => attachedImage(image).url)} count={item.images.length} />
            <IconButton icon="edit" label="메시지 수정" size={12} onClick={() => setEditingQueue({ item, text: item.text })} />
            <IconButton icon="x" label="메시지 취소" size={12} onClick={() => { setQueue(items => items.filter((_, i) => i !== index)); if (editingQueue?.item === item) setEditingQueue(null); }} /></li>)}</ol></div>}
      {/* On the start screen only the usage item stays (API Usage / Plan Usage), where the meter sits once the chat has turns; after a /clear, the cost stays too. */}
      <div className="chat-status-slot"><div><ChatStatusLine settings={ctx.settings} context={{ state, share }} only={empty ? (state.costSessions ? ['share', 'cost'] : ['share']) : undefined} onSettings={() => ctx.onOpenSettings(agent)} onAccountsSettings={() => ctx.onOpenSettings('accounts')} onAccount={(account, tool) => void (tool === agent ? setChat({ id, account }) : ctx.call('chat/account', { id, agent: tool, account })).catch(ctx.fail)} onRotate={can('chat/rotation') ? value => ctx.call('chat/rotation', { id, value }).catch(error => { ctx.fail(error); throw error; }) : undefined} onSettingsChange={!isRemote || saveSettingsHere ? patch => ctx.onSettingsChange({ ...ctx.settings, ...patch }) : undefined} onLimit={limit => ctx.call('chat/limit', { id, limit })} orch={orchDock?.status} /></div></div>
      {state.limitWait && !busy && !retired && can('chat/limit-resume') && <LimitWaitCard key={state.limitWait.resetsAt} wait={state.limitWait} onToggle={on => ctx.call('chat/limit-resume', { id, on }).catch(error => { ctx.fail(error); throw error; })} onResume={() => ctx.call('chat/limit-resume', { id, now: true }).catch(ctx.fail)} />}
      {/* While a card waits for an answer (plan, permission, question) the card is the input: the composer steps aside and comes back as it was. */}
      {retired && <div className="chat-retired" role="status"><span><b>Cursor는 지원이 끝났어요</b>이 대화는 기록만 볼 수 있어요. 이어서 하려면 Grok Build 등 다른 AI 에이전트로 새 채팅을 시작하세요.</span><button type="button" onClick={() => ctx.newChat(id, 'grok')}><Icon name="grok" size={14} />Grok Build로 새 채팅</button></div>}
      <div ref={composer} className={`chat-composer${hint === 'keystash' || hint === 'keyturn' ? ' hint-anchor' : ''}`} hidden={retired || view.approvals.length > 0} data-compact={oneLine || undefined} data-shell={isShellDraft(text) || undefined} data-feedback-region="채팅 입력창" onPointerDownCapture={() => ctx.keepChatAfterMerge?.(id)}>
        {matches.length > 0 && <ul className="chat-commands" role="listbox" aria-label="슬래시 명령">{matches.map((item, index) => <li key={item.name} role="option" aria-selected={index === menuAt} data-group-start={index === 0 || matches[index - 1].group !== item.group ? item.group : undefined}>
          <button type="button" tabIndex={-1} onMouseDown={event => { event.preventDefault(); complete(item.name); }}>
            <span className="chat-command-head"><b>/{item.name}</b>{item.hint && <code className="chat-command-hint">{item.hint}</code>}</span>
            {item.description && <span className="chat-command-desc">{item.description}</span>}
          </button></li>)}</ul>}
        {(mentions.length > 0 || localPick) && <ul className="chat-commands" role="listbox" aria-label="파일 언급">{mentions.map((file, index) => <li key={file} role="option" aria-selected={index === menuAt}>
          <button type="button" tabIndex={-1} onMouseDown={event => { event.preventDefault(); pickMention(file); }}>
            <FileIcon name={file.replace(/\/$/, '').split('/').pop()!} folder={file.endsWith('/')} size={16} />
            <span className="chat-command-head"><b>{file.replace(/\/$/, '').split('/').pop()}{file.endsWith('/') ? '/' : ''}</b></span>
            <span className="chat-command-desc">{file.replace(/[^/]*\/?$/, '')}</span>
          </button></li>)}
          {localPick && <li role="option" aria-selected={false}><button type="button" tabIndex={-1} onMouseDown={event => { event.preventDefault(); pickLocal(); }}>
            <Icon name="file" size={16} />
            <span className="chat-command-head"><b>내 기기에서 파일 선택</b></span>
          </button></li>}</ul>}
        {reply && <ReplyBar quote={reply} label={embed === 'side' ? '인용' : undefined} onCancel={() => { setReply(''); box.current?.focus({ preventScroll: true }); }} />}
        {isShellDraft(text) && <p className="chat-command-args chat-shell-mode" role="status"><code>!</code><span>{noKeyboard() ? '셸 모드: 보내면 터미널 명령어로 실행' : `셸 모드: ${ctx.settings.chatSendKey === 'mod-enter' ? 'Cmd/Ctrl+Enter' : 'Enter'}로 터미널 명령어 실행`}</span></p>}
        {pasteRefs.notice}
        {commandDraft && <p className="chat-command-args stacked" role="status"><code>{commandDraft.hint}</code>{commandDraft.description ? <span>{commandDraft.description}</span> : null}</p>}
        {attachingPaste && <div className="chat-attachments"><span className="chat-shrinking" role="status"><i className="chat-spin" aria-hidden="true" />텍스트 파일 첨부 중…</span></div>}
        {shrinking > 0 && <div className="chat-attachments"><span className="chat-shrinking" role="status"><i className="chat-spin" aria-hidden="true" />{isRemote ? '이미지를 줄이는 중…' : '이미지를 5MB 아래로 줄이는 중…'}</span></div>}
        {images.length > 0 && <AttachmentStrip images={images} canUploadFile={!isRemote || can('files/upload')} onToggleOriginal={index => setImages(items => items.map((item, i) => i === index && item.original?.image ? { ...item, sendOriginal: !item.sendOriginal } : item))} onRemove={index => setImages(items => items.filter((_, i) => i !== index))} />}
        <div className="chat-input-row">
        <div className={`chat-input-field${commandHead ? ' has-command' : ''}`}>
        {commandHead && <div className="chat-input-mirror" aria-hidden ref={inputMirror}><span className="chat-input-command">{commandHead}</span>{`${text.slice(commandHead.length)} `}</div>}
        <textarea ref={box} rows={1} value={shownDraft(text)} onScroll={event => { if (inputMirror.current) inputMirror.current.scrollTop = event.currentTarget.scrollTop; }} placeholder={reply ? embed === 'side' ? '이 부분에 대해 묻기' : '답장 쓰기' : guess || (embed === 'side' && !busy && !stash && !stashImages.length ? helper ? '맡긴 일에 대해 말하기' : '본 대화에 대해 묻기' : '') || composerPlaceholder({ runnerName, oneLine, busy, stash: Boolean(stash || stashImages.length), foldIn, agent, modSend: ctx.settings.chatSendKey === 'mod-enter', tips: ctx.settings.tips && !isRemote && embed !== 'issue', turns: turns.length, noKeyboard: noKeyboard(), orchestrator: embed === 'orchestrator', topic: orchDock?.topic }, keyName)} aria-label="메시지 입력" disabled={!view.ready && !openError}
          onFocus={() => { if (!autoFocus.current) setCompact(false); }} onBlur={compactLater} onPointerDown={() => setCompact(false)}
          onChange={event => { ctx.keepChatAfterMerge?.(id); const next = shellBang(text) + event.target.value; if (!stash && text.trim().length >= 20 && !event.target.value.trim()) setPicked('keystash'); setText(next); setCaret(event.target.selectionStart + shellBang(next).length); }} onSelect={event => setCaret(event.currentTarget.selectionStart + shellBang(text).length)}
          onPaste={event => { const files = clipboardFiles(event.clipboardData); if (files.some(file => file.type.startsWith('image/'))) { event.preventDefault(); void attach(files); } pasteRefs.onPaste(event); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (pasteRefs.onKeyDown(event)) return;
            if (composerKey(event)) return; // previous/next request, top/bottom, find, copy (chat-keys.ts threadKeyInComposer decides when the text's own editing comes first)
            const modSend = ctx.settings.chatSendKey === 'mod-enter';
            const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
            const combo = comboOf(event.nativeEvent), keyOf = (id: Parameters<typeof chatKey>[1]) => combo === chatKey(ctx.settings.chatKeys, id);
            // Shell mode with nothing after the `!`: one more `!` or one Backspace takes the `!` back and leaves shell mode.
            if (shellBang(text) && !shownDraft(text) && (event.key === 'Backspace' || (event.key === '!' && !event.ctrlKey && !event.metaKey && !event.altKey))) { event.preventDefault(); setText(''); return; }
            if (keyOf('effortUp') || keyOf('effortDown')) { event.preventDefault(); if (!effortOptions.length) return; hintSeen('keyeffort'); const step = keyOf('effortUp') ? 1 : -1, at = effortOptions.indexOf(state.effort ?? 'medium'); const effort = effortOptions[Math.max(0, Math.min(effortOptions.length - 1, at + step))]; if (effort !== state.effort) void chooseEffort(effort).catch(ctx.fail); return; }
            if (keyOf('modelNext') || keyOf('modelPrev')) { event.preventDefault(); hintSeen('keymodel'); const values = optionsForModel(selectedModel).map(option => option.value).filter(value => value !== MORE_MODELS), current = modelValue(selectedModel, aliases), next = values[(values.indexOf(current) + (keyOf('modelNext') ? 1 : values.length - 1)) % values.length]; if (next) void chooseModel(next).catch(ctx.fail); return; }
            if (keyOf('stash')) { event.preventDefault(); hintSeen('keystash'); if (text.trim() || images.length) { setStash(text); setStashImages(images); setText(''); setImages([]); setRecall(null); } else if (stash || stashImages.length) { setText(stash); setImages(stashImages); setStash(''); setStashImages([]); } return; }
            // Close composer menus and keep the field focused when Esc interrupts a turn.
            if (event.key === 'Escape' && plain) {
              event.preventDefault();
              if (slashQuery) setSlashOff(true);
              if (mentionAt >= 0) setMentionOff(mentionAt);
              event.currentTarget.closest('.chat-composer')?.querySelectorAll('details[open]').forEach(node => { (node as HTMLDetailsElement).open = false; });
              if (reply) return; // that Esc closed a menu; the reply is taken back by the next one (useReplyEscape), and only then the turn is stopped
              if (busy) {
                event.stopPropagation();
                interrupt(view.steers.length > 0 && caps?.cancelSteer !== false);
              } else event.currentTarget.blur();
              return;
            }
            if (event.key === 'Tab' && event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey && embed !== 'side') { event.preventDefault(); hintSeen('keymode'); const next = nextMode(modes, state.permissionMode); if (next && next !== state.permissionMode) void chooseMode(next).catch(ctx.fail); return; }
            if (matches.length) {
              if (plain && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { event.preventDefault(); setMenuAt(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length); return; }
              // Enter on a command typed out in full that takes no argument (/usage, /cost…) runs it at once instead of only completing it.
              const exact = event.key === 'Enter' && !isMobile() && !event.shiftKey && !event.altKey && (!modSend || event.metaKey || event.ctrlKey) && matches[menuAt].name === slash?.[1] && !matches[menuAt].hint; // typed in Hangul it only completes, never runs the Hangul text
              if (!exact && plain && (event.key === 'Tab' || event.key === 'Enter')) { event.preventDefault(); complete(matches[menuAt].name); return; }
            }
            if (mentions.length) {
              if (plain && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { event.preventDefault(); setMenuAt(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + mentions.length) % mentions.length); return; }
              if (plain && (event.key === 'Tab' || event.key === 'Enter')) { event.preventDefault(); pickMention(mentions[Math.min(menuAt, mentions.length - 1)]); return; }
            }
            if (event.key === 'Tab' && plain && busy && ctx.settings.followUpQueue && (text.trim() || images.length)) { event.preventDefault(); void submit('queue'); return; }
            if (event.key === 'ArrowUp' && event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey && !event.repeat && !text && !images.length && !shrinking) {
              const last = queue.at(-1);
              if (last && !last.now) {
                event.preventDefault();
                setQueue(items => items.filter(item => item !== last));
                setRecall(null);
                setText(last.draft ?? (isShellDraft(last.text) ? `\\${last.text}` : last.text));
                setImages(last.images);
                return;
              }
            }
            // A line led by a command this chat knows (`commandHead`; `/file/name` is a path, not a command) is one line: typed line breaks and Tab's focus move are blocked (pasted newlines still go in).
            if (event.key === 'Tab' && plain && guess) { event.preventDefault(); takeGuess(); return; }
            if (event.key === 'Tab' && plain && commandHead) { event.preventDefault(); return; }
            // On a phone Enter is a line break; only the send button sends.
            if (event.key === 'Enter' && !isMobile() && !event.shiftKey && !event.altKey && (!modSend || event.metaKey || event.ctrlKey)) { event.preventDefault(); void submit(); }
            else if (event.key === 'Enter' && commandHead) event.preventDefault();
            // ↑ with nothing typed takes the last steering message back; otherwise ↑/↓ walk the sent messages (the draft is kept aside and ↓ past the newest brings it back).
            else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && plain) {
              const field = event.currentTarget, up = event.key === 'ArrowUp';
              if (up && !text && view.steers.length && (caps?.cancelSteer !== false || view.steers.some(item => item.held))) { event.preventDefault(); void ctx.call('chat/cancel-steer', { id }).catch(ctx.fail); return; }
              // Picture-only messages (no text) are skipped, and the same message sent twice in a row counts once.
              const sent = shown.flatMap(item => item.kind === 'user' && item.text.trim() ? [item.text] : []).filter((line, index, all) => line !== all[index - 1]);
              if (field.selectionStart !== field.selectionEnd || !(up || recall)) return;
              // The caret must be on the first (↑) / last (↓) visual line: a long paragraph that only wraps still moves the caret first.
              const edge = caretEdges(field);
              if (!(up ? edge.first : edge.last)) return;
              const at = up ? (recall ? recall.at - 1 : sent.length - 1) : recall ? recall.at + 1 : -1;
              if (!sent.length || at < 0 || (!up && !recall)) return;
              event.preventDefault();
              const draft = recall?.draft ?? text, next = at >= sent.length ? draft : sent[at];
              setRecall(at >= sent.length ? null : { at, draft }); setText(next);
              requestAnimationFrame(() => { const end = shownDraft(next).length; field.setSelectionRange(end, end); });
            }
          }} />
        </div>
        {guess && <button type="button" className="chat-suggest-take" title="제안 채우기" aria-label={`제안 채우기: ${guess}`} onMouseDown={event => event.preventDefault()} onClick={takeGuess}>{noKeyboard() ? '채우기' : 'Tab'}</button>}
        </div>
      <div className="chat-foot" ref={setFoot} data-fit="0">
        <button type="button" className="chat-attach" title="이미지/파일 첨부" aria-label="첨부" onClick={() => void ctx.pick('무엇을 첨부할까요?', ([{ id: 'image', label: '이미지', icon: 'image', detail: 'PNG, JPEG, GIF, WebP. 5MB를 넘으면 조금 줄여 보냅니다' }, ...(isRemote || typeof navigator.clipboard?.read === 'function' ? [{ id: 'clipboard', label: '클립보드 이미지', icon: 'paste', detail: '복사해 둔 이미지를 바로 붙입니다' }] : []), { id: 'file', label: '파일', icon: 'file', detail: '경로(@)를 넣어 에이전트가 직접 읽게 합니다' }] as QuickItem[])).then(choice => { if (choice === 'image') imageInput.current?.click(); else if (choice === 'file') fileInput.current?.click(); else if (choice === 'clipboard') void attachClipboardImage(); })}><Icon name="plus" size={16} /></button>
        <input ref={imageInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={event => { void attach([...(event.target.files ?? [])]); event.target.value = ''; }} />
        <input ref={fileInput} type="file" multiple hidden onChange={event => { void attach([...(event.target.files ?? [])]); event.target.value = ''; }} />
        {helper ? <span className="chat-foot-note" title="본 대화가 맡긴 일을 하는 채팅입니다. 결과는 본 대화로 돌아가고, 여기서 따로 나눈 말은 전해지지 않습니다.">역할: {helper.name}</span> : embed === 'side' ? <span className="chat-foot-note" title="사이드 채팅은 파일을 고치거나 명령으로 무언가를 바꾸지 않습니다">읽기 전용</span> : <span className="fit-mode">{modeDd}</span>}{planFlowCtl && !forcePanel && <span className="fit-inline">{planFlowCtl}</span>}{bypassBtn && !forcePanel && <span className="fit-inline">{bypassBtn}</span>}<span className="fit-note">{noteItems}</span>
        <span className="drag-space" />{!embed && !isMobile() && <PaneQuickBar where="composer" />}
        {isAcpAgent(agent) ? <button type="button" className="chat-model acp-model" disabled={Boolean(locked)} title={locked || '모델'} aria-haspopup="dialog" aria-label="모델 선택" onClick={() => { refreshModels(); setModelsOpen(true); }}><span className="dd-label" style={{ color: modelAppearance(selectedModel, agent).color }}>{displayModel(selectedModel, agent)}</span><Icon name="chevronDown" size={14} /></button> : <Dropdown labelOnlyTip label="모델" className={`chat-model${hint === 'keymodel' ? ' hint-anchor' : ''}`} value={resolvedModelValue} placeholder="기본 모델" options={modelChoices} onOpen={refreshModels} onChange={model => { if (model === MORE_MODELS) setModelsOpen(true); else void chooseModel(model).then(pickedBy('keymodel'), ctx.fail); }} />}
        {effortCtl}{!forcePanel && <span className="fit-inline">{optionItems}</span>}{tuneButton}
        <ContextRing state={state} ctx={ctx} active={visible} agent={agent} chatId={id} />
        {busy && !text.trim() && !images.length ? <button type="button" className="chat-send stop" title="중단 (Esc)" aria-label="응답 중단" onClick={() => interrupt()}><Icon name="stop" size={16} /></button>
          : <button type="button" className={busy ? 'chat-send stop sending' : 'chat-send'} title={mergingWorktree ? 'worktree를 합치는 중입니다' : busy ? '보내기 (Enter), 중단은 Esc' : '보내기 (Enter)'} aria-label="보내기" disabled={attachingPaste || mergingWorktree || !view.ready || (!text.trim() && !images.length)} onClick={() => void submit()}><Icon name="arrowUp" size={16} /></button>}
      </div>
      </div>
      {/* An orchestrator has one conversation and no folder of its own: nothing to load, no worktree to start in. */}
      {!embed && <div className="chat-start-slot" inert={!startScreen} aria-hidden={!startScreen}><div>
        <button type="button" className="chat-resume" disabled={!view.ready || resuming || busy} onClick={() => void resume()}><Icon name="refresh" size={16} />{resuming ? '불러오는 중…' : '이전 대화 불러오기'}</button>{worktree.start}</div></div>}
    </div>
    <div className="chat-bottom-space" aria-hidden="true" />
    {providers.length > 1 && <div className="chat-start-slot chat-provider-slot" inert={!startScreen} aria-hidden={!startScreen}><div>
      <div className="chat-providers" role="group" aria-label="Provider 전환">{providers.map(item => <button type="button" key={item} className="chat-provider" aria-pressed={item === agent} disabled={!view.ready || busy || providerSwap} onClick={() => { if (item === agent || providerSwap) return; setProviderSwap(true); void ctx.switchAgent(id, item, !view.items.length).then(done => { if (!done) setProviderSwap(false); }); }}><Icon name={item} size={14} />{PROVIDER_LABELS[item]}</button>)}</div>
    </div></div>}
    {worktree.dialogs}
    {drawerAgent && <AgentDrawer agent={drawerAgent} closing={!openedAgent} list={agentList} colors={agentColors} results={view.results} settings={ctx.settings} width={drawerWidth} onResizeStart={startDrawerResize} onWidth={commitDrawerWidth} onPick={setAgentOpen} onStop={stopTask} onClose={() => setAgentOpen(null)} />}
  </ImageGallery></section></LocalCardsContext.Provider></AgentsContext.Provider></DeniedContext.Provider></AwaitingContext.Provider></CwdContext.Provider></SetDiffLayoutContext.Provider></ChatUiContext.Provider>;
}

// Rising particles for the two highest Effort levels, kept inside the dropdown and under its label text. xhigh: a few small, faint, slow sparks, no glow or background. max: more, brighter and faster, with a few glowing flares. Every spark gets its own position, size, speed, drift and phase (rolled once per level), so nothing repeats in step.
export function EffortSparks({ level }: { level: string }) {
  const sparks = useMemo(() => {
    const max = level === 'max' || level === 'ultra', count = max ? 20 : level === 'xhigh' ? 7 : 0, palette = max ? ['#f2566e', '#ff7a59', '#ffb347', '#ffe08a'] : ['#f0a04b', '#f7c27a', '#ffd9a0'], rand = (low: number, high: number) => low + Math.random() * (high - low);
    return Array.from({ length: count }, () => { const flare = max && Math.random() < .18, duration = rand(max ? .9 : 2.2, max ? 1.6 : 3); return { x: rand(2, 98), size: flare ? rand(4, 5) : rand(2, max ? 3.4 : 2.8), duration, delay: -rand(0, duration * 2), dx: rand(max ? -8 : -4, max ? 8 : 4), dy: -rand(max ? 14 : 10, max ? 24 : 20), peak: max ? 1 : rand(.7, .95), glow: flare, color: palette[Math.floor(Math.random() * palette.length)] }; });
  }, [level]);
  if (!sparks.length) return null;
  return <span className="effort-sparks" aria-hidden="true">{sparks.map((spark, index) => <i key={index} style={{ left: `${spark.x}%`, width: spark.size, height: spark.size, background: spark.color, boxShadow: spark.glow ? `0 0 5px ${spark.color}` : undefined, '--dx': `${spark.dx}px`, '--dy': `${spark.dy}px`, '--peak': spark.peak, animationDuration: `${spark.duration}s`, animationDelay: `${spark.delay}s` } as CSSProperties} />)}</span>;
}

// The status row under the running turn. It stays mounted for the whole turn (and collapses smoothly when it ends) and only its words change, so the
// thread does not jump each time a tool starts or the first token arrives. The deeper thinking label requires a positive token estimate.
function ChatStatusRow({ active, visible, turnStartedAt, effort, tokens, label }: { active: boolean; visible: boolean; turnStartedAt?: number | null; effort: string | null; tokens: number; label: string }) {
  // `seconds` is the whole turn (what the small counter shows); `thinking` is how long the current bare "thinking" stretch has lasted. It restarts every time the
  // words change, so a long tool run does not make the model look as if it had been thinking hard all along. The restart happens while rendering, not in an effect,
  // so the first frame after a tool ends cannot flash the old, deep value.
  const [now, setNow] = useState(() => Date.now()), [turnAt, setTurnAt] = useState(now), [phase, setPhase] = useState({ label, at: now });
  if (phase.label !== label) setPhase({ label, at: Date.now() });
  useEffect(() => {
    if (!active) return;
    const start = Date.now(); setTurnAt(start); setNow(start); setPhase(current => ({ ...current, at: start }));
  }, [active, turnStartedAt]);
  useEffect(() => {
    if (!active || !visible) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [active, visible]);
  const seconds = Math.max(0, Math.floor((now - (turnStartedAt ?? turnAt)) / 1000)), thinking = Math.max(0, Math.floor((now - phase.at) / 1000));
  const longWait = active && !label && thinking >= 3;
  const deep = longWait && thinking >= 9 && tokens > 0;
  let status = label || (longWait ? '조금 더 생각하는 중…' : '생각하는 중…');
  if (deep) {
    const level = effort ? effortLabel(effort) : '';
    status = `${level ? `${level}${josa(level, '으로/로')} ` : ''}더 깊게 생각하는 중…`;
  }
  // Sample the 3–30s ramp every 3s so the .6s colour transition can rest between steps.
  const red = Math.min(100, Math.floor((thinking - 3) / 3) * 100 / 9);
  return <div className="chat-status-row" data-active={active || undefined} aria-hidden={!active}>
    <div><div className={`chat-working${longWait ? ' long-wait' : ''}`} role="status" style={longWait ? { color: `color-mix(in srgb, var(--error) ${red}%, var(--muted))` } : !label && effort && effortStyle[effortLevel(effort)] ? { color: effortStyle[effortLevel(effort)].color } : undefined}>
      <i className="chat-spin" /><span className="chat-working-label">{status}</span>
      <small>{duration(seconds * 1000)}{tokens > 0 && `, 약 ${compact(tokens)} 토큰`}</small></div></div>
  </div>;
}

// The ring beside the model: how full the context window is (green to red like the status line's usage items). Clicking opens the popover with the context
// reading and the plan's usage limits, the same readings as the status bar's Claude usage.
function ContextRing({ state, ctx, active, agent, chatId }: { state: ChatState; ctx: ChatCtx; active: boolean; agent: ChatAgent; chatId: string }) {
  const { settings } = ctx, gauge = contextGauge(state), percent = gauge.percent, radius = 10.25, length = 2 * Math.PI * radius, panel = `chat-usage-${useId()}`;
  const usageProvider = agent;
  const { usage, loading, load } = useUsage(usageProvider, ctx.projectId, active, settings.usageRefresh, state.account?.id, chatId);
  const windows = usage ? (isAcpAgent(agent) ? usage.windows : (settings.claudeSession ? usage.windows : usage.windows.filter(item => item.key !== 'session'))) : [];
  const supported = state.capabilities?.context !== false;
  const emptyCodexChat = state.agent === 'codex' && !state.sessionId && !state.turns && state.status === 'idle' && state.contextTokens === 0;
  const shown = supported && (emptyCodexChat || contextReported(state));
  const waiting = supported && !shown;
  const compacting = gauge.autoCompact;
  const ink = compacting ? 'var(--term-magenta)' : `hsl(${usageHue(percent)} 62% var(--usage-l, 52%))`;
  const basisLabel = compacting ? `Auto Compact 창 ${compact(gauge.basis)}` : `컨텍스트 ${percent}%`;
  const ringTitle = !supported ? '컨텍스트 사용량 미제공'
    : waiting ? '컨텍스트 집계 대기'
    : `${compacting ? `Auto Compact ${percent}%, 창 ${compact(gauge.basis)}` : `컨텍스트 ${percent}%`}`;
  return <>
    <button type="button" className={`chat-ring${compacting ? ' auto-compact' : ''}${waiting ? ' pending' : ''}`} popoverTarget={panel} aria-label={waiting ? '컨텍스트 대기, 상세 보기' : `${basisLabel}, 상세 보기`} title={ringTitle} onClick={() => void load(true)}>
      <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
        <circle cx="14" cy="14" r={radius} className="track" />
        {shown && compacting && gauge.used > 0 && <circle cx="14" cy="14" r={radius} className="max-hint" strokeDasharray={`${Math.max(1.5, length * Math.min(100, Math.round(gauge.used * 100 / gauge.max)) / 100)} ${length}`} transform="rotate(-90 14 14)" />}
        {shown && percent > 0 && <circle cx="14" cy="14" r={radius} className="fill" style={{ stroke: ink }} strokeDasharray={`${Math.max(1.5, length * Math.min(100, percent) / 100)} ${length}`} transform="rotate(-90 14 14)" />}
        {shown && <text x="14" y="14" textAnchor="middle" dominantBaseline="central" fill={ink}>{percent}</text>}</svg></button>
    <div id={panel} popover="auto" className="usage-detail chat-usage" role="dialog" aria-label="컨텍스트와 사용 한도" onToggle={event => placeAbove(event, 'right')}>
      <header><strong>컨텍스트</strong>{compacting && <span className="auto-compact-badge">Auto Compact</span>}</header>
      <div className="usage-row">
        <div><span>{emptyCodexChat ? '아직 컨텍스트를 사용하지 않았습니다' : state.contextTokens === null ? contextPendingText : waiting ? '아직 보고된 사용량이 없습니다' : `${compact(gauge.used)} / ${compact(gauge.basis)} 토큰`}</span><b className={settings.usageColors ? 'graded' : ''} style={settings.usageColors ? usageHueStyle(percent) : undefined}>{waiting ? '—' : `${percent}%`}</b></div>
        {shown && <progress className={settings.usageColors ? 'graded' : ''} style={settings.usageColors ? usageHueStyle(percent) : undefined} value={Math.min(100, percent)} max={100} aria-label={compacting ? 'Auto Compact 창 사용률' : '컨텍스트 사용률'} />}
      </div>
      {compacting && <p className="usage-note auto-compact-detail">
        {percent > 100 ? '창을 넘었습니다. ' : ''}창 {compact(gauge.basis)}, 최대 {compact(gauge.max)}. 가득 차기 전에 자동으로 요약합니다.
      </p>}
      <header className="chat-usage-title"><strong>사용 한도</strong>{usage?.plan && <span className="plan">{usage.plan}</span>}
        <button type="button" className="icon-btn" aria-label="사용 한도 새로고침" aria-busy={loading} onClick={() => void load(true)}><Icon name="refresh" size={13} /></button></header>
      {usage ? <UsageRows windows={windows} colors={settings.usageColors} /> : <p className="usage-note">{loading ? '불러오는 중…' : '표시할 한도 정보가 없습니다.'}</p>}
      {usage?.error && <p className="usage-note warn">{usage.error}</p>}
    </div>
  </>;
}
