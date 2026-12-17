import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { findLeaf, isLeaf, leafList, type Leaf, type Pane } from './api';
import { dragStartsOnButton, notePress } from './drag-guard';
import { usageHue, type Settings } from './Editor';
import { Icon, IconButton, SplitButton } from './Icon';
import { ChatPane, type ChatCtx } from './ChatPane';
import { chatDemo, demoChatState, demoModels } from './chat-demo';
import { LauncherMenu } from './LauncherMenu';
import { useShells, shellLabel } from './shells';
import { launchersFor, type AgentMode } from './launchers';
import { CacheTimer, Launchers, Splitter, chatAgent, terminalTheme, xtermOptions } from './Panes';
import { QuickInput, type QuickItem, type QuickRequest } from './QuickInput';
import { GitLog } from './GitLog';
import { demoGit } from './git-demo';
import { SettingsModal } from './Settings';
import { Setup } from './Setup';
import { Logo } from './Splash';
import { playSound } from './sound';
import { AppVersion, type Ask } from './views';
import { matches, showKeys as showDefaultKeys } from './Workspace';
import { appKey, appKeyDefs, appKeyInTerminal, appKeysOf, showAppKey } from './shortcuts';
import { cardTopLimit, windowBarHeight } from './window-chrome';
import { activeTab, agentDock, closable, BG, DASH, PANEL, RIGHT, RULE, initialTour, project, reduce, shellPrompt, stepDone, steps, type Action, type Agent, type Dock, type Tour, type TourProject, type TourTab } from './onboarding-steps';

// First-run tutorial: a full-screen practice copy of the app, drawn with the app's own markup and styles (sidebar, tab bar, panes,
// status bar) and the real launchers, chat pane, command palette, Git graph drawer, settings window and xterm. A coach card points at what to do next.
// Nothing here changes anything on the server (the chat pane runs on tourChatCall); finishing fades it away onto the real screen underneath.

// `setup`: start with the theme and font screen (first run); a replay goes straight to the tour. Every step but the last has "건너뛰기". `onDone` runs as the tour starts to fade.
type Props = { settings: Settings; onSettings(next: Settings): void; setup: boolean; onDone(skipped?: boolean): void };

const agentOf = (command: string): Agent | '' => command === 'claude' ? 'claude' : command === 'codex' ? 'codex' : '';
const summary: [string, string][] = [
  ['새 탭', 'mod+shift+t'], ['탭 번호로 이동', 'alt+1'], ['좌우 분할', 'ctrl+shift+d'], ['상하 분할', 'ctrl+shift+e'],
  ['Pane 최대화', 'mod+shift+enter'], ['Git 커밋 그래프', 'mod+shift+g'], ['명령 팔레트', 'mod+shift+p'], ['프로젝트 번호로 이동', 'mod+alt+1']
];
const features: [Parameters<typeof Icon>[0]['name'], string, string][] = [
  ['bot', '대화로 일을 맡겨요', '요청하면 AI가 코드를 고치고 명령을 실행해요. 그 과정이 읽기 쉬운 카드로 보여요'],
  ['layers', '여러 프로젝트를 한 창에서', '프로젝트마다 탭과 화면 배치가 유지되고, 다른 프로젝트를 봐도 AI는 계속 일해요'],
  ['bell', '놓치지 않는 알림', '작업이 끝나거나 승인이 필요하면 바로 알려 줘요'],
  ['graph', 'Git 커밋 그래프', '브랜치, 머지, 충돌 해결까지 그래프에서 바로 해요'],
  ['terminal', '터미널 명령도 대화 안에서', '입력창에 !를 붙여 쓰면 명령이 실행되고, 결과를 AI에게 함께 보낼 수 있어요']
];
// Coach text: **word** is emphasised and {token}s draw the app's own markers in their real colours, so a line reads at a glance.
function Rich({ text }: { text: string }) {
  return <>{text.split(/(\*\*[^*]+\*\*|\{\w+\})/).map((part, index) => part.startsWith('**') ? <b key={index}>{part.slice(2, -2)}</b>
    : part === '{alert}' ? <span key={index} className="question-alert" role="img" aria-label="⚠ 응답 필요"><Icon name="alert" size={13} /></span>
    : part === '{done}' ? <i key={index} className="attn-dot" role="img" aria-label="● 확인 필요" />
    : part === '{diff}' ? <span key={index} className="diffstat"><ins>+1</ins><del>−1</del></span>
    : part === '{chat}' || part === '{cli}' ? <span key={index} className={`tour-tag ${part.slice(1, -1)}`}><Icon name={part === '{chat}' ? 'chat' : 'terminal'} size={12} />{part === '{chat}' ? 'Chat' : 'CLI'}</span>
    : part)}</>;
}
// The pointer that shows where to click (drawn three times: the cursor and two fading copies that trail it).
const cursor = <svg viewBox="0 0 24 24"><path d="M4 2.5v16.8l4.4-4.2 2.8 6.4 2.8-1.2-2.8-6.3h6.2z" fill="#fff" stroke="#111" strokeWidth="1.3" strokeLinejoin="round" /></svg>;
// A launcher command as a tour action: `ade:chat:<agent>` opens a chat pane, anything else that agent's CLI (or a shell).
const launchOf = (target: string, command: string): Action => { const found = chatAgent(command), chat = found === 'grok' ? undefined : found; return { type: 'launch', target, agent: chat ?? agentOf(command), chat: Boolean(chat) }; };
// The chat pane's server in the tour: an empty conversation that sends nothing (typing a request is not part of the tour). While the Chat
// showcase plays, chat-demo.ts answers the pane instead.
function tourChatCall(action: string): any {
  if (action === 'chat/open') return { events: [], seq: 0, state: demoChatState(), approvals: [] };
  if (action === 'chat/models') return demoModels;
  if (action === 'chat/commands') return [];
  if (action === 'chat/send') throw new Error('둘러보기에서는 메시지를 보내지 않아요. 위쪽 터미널 버튼으로 CLI 전환을 해 보세요.');
  return {};
}
// The palette lists the real command names and keys; the launch rows follow the selected mode, as in the app.
const paletteItems = (mode: AgentMode): (QuickItem & { action?: Action })[] => [
  { id: 'newTab', label: '새 탭', icon: 'plus', keys: 'mod+shift+t', action: { type: 'newTab' } },
  ...launchersFor(mode).map(item => ({ id: `new${item.id}`, label: `새 탭에서 ${item.label} 실행`, icon: item.icon, action: launchOf('', item.command) })),
  { id: 'nextTab', label: '다음 탭', icon: 'arrowRight', keys: 'meta+shift+]', action: { type: 'cycle', step: 1 } },
  { id: 'prevTab', label: '이전 탭', icon: 'arrowLeft', keys: 'meta+shift+[', action: { type: 'cycle', step: -1 } },
  { id: 'splitRight', label: '오른쪽으로 분할', icon: 'splitH', action: { type: 'split', dir: 'row' } },
  { id: 'splitDown', label: '아래로 분할', icon: 'splitV', action: { type: 'split', dir: 'column' } },
  { id: 'zoom', label: 'Pane 최대화 전환', icon: 'maximize', keys: 'mod+shift+enter', action: { type: 'zoom' } },
  { id: 'focusNext', label: '다음 pane으로 이동', icon: 'arrowRight', keys: 'alt+shift+]', action: { type: 'focusBy', step: 1 } },
  { id: 'gitLog', label: 'Git 로그(커밋 그래프) 전환', icon: 'graph', keys: 'mod+shift+g', action: { type: 'diff' } },
  { id: 'settings', label: '설정 열기', icon: 'settings', keys: 'mod+,', action: { type: 'settings', open: true } },
  { id: 'nextProject', label: '다음 프로젝트', icon: 'arrowRight', keys: 'mod+alt+]', action: { type: 'projectCycle', step: 1 } },
  { id: 'prevProject', label: '이전 프로젝트', icon: 'arrowLeft', keys: 'mod+alt+[', action: { type: 'projectCycle', step: -1 } },
  { id: 'tutorial', label: '둘러보기 다시 보기', icon: 'book' }
];
// Where a tab dropped on another lands: edges reorder, the middle merges (as in the real sidebar).
function dropMode(event: DragEvent<Element>, sourceId: string, targetId: string) {
  const box = event.currentTarget.getBoundingClientRect(), ratio = (event.clientY - box.top) / box.height;
  if (sourceId === targetId) return ratio < 0.5 ? 'before' : 'after';
  return ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'merge';
}

// A real xterm with a tiny local line editor: typed text is echoed, Enter/Tab hand the line to the tutorial, output arrives as `lines`.
function TourTerminal({ lines, dock, settings, focused, focusKey, onSubmit, onTab }: { lines: string[]; dock: Dock; settings: Settings; focused: boolean; focusKey: number; onSubmit(text: string): void; onTab(text: string): boolean }) {
  const host = useRef<HTMLDivElement>(null), term = useRef<Terminal | null>(null);
  const state = useRef({ typed: '', written: lines.length, dock, lines, cols: 0 }), draw = useRef({ repaint() {}, update(_fresh: string[], _old: Dock) {} });
  const calls = useRef({ onSubmit, onTab }); calls.current = { onSubmit, onTab };
  const focusedRef = useRef(focused); focusedRef.current = focused;
  useEffect(() => {
    const terminal = new Terminal({ ...xtermOptions(settings), allowProposedApi: true, theme: terminalTheme(host.current!) }), fit = new FitAddon(), s = state.current;
    // Markers become full-width rows (see the markers in onboarding-steps.ts); BG is a dark or a light grey by the terminal's own background.
    const vis = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '').length;
    const bg = () => { const hex = String(terminal.options.theme?.background ?? '#000').replace('#', ''), light = hex.length >= 6 && parseInt(hex.slice(0, 2), 16) * .3 + parseInt(hex.slice(2, 4), 16) * .6 + parseInt(hex.slice(4, 6), 16) * .1 > 140; return light ? '\x1b[48;5;254m' : '\x1b[48;5;233m'; };
    const row = (text: string) => { const line = (fill: string) => `\x1b[2m${fill.repeat(terminal.cols)}\x1b[0m`;
      if (text === RULE) return line('─'); if (text === DASH) return line('╌'); if (text === PANEL) return ` ${bg()}\x1b[K\x1b[0m`;
      const [left, right] = text.replaceAll(BG, bg()).split(RIGHT);
      return right === undefined || vis(left) + vis(right) + 4 > terminal.cols ? left : `${left}\x1b[${terminal.cols - vis(right) - 1}G${right}`; };
    // The prompt row: filled with BG, then `edge` right-aligned, then the cursor returns to the start of the row for the prompt and what was typed.
    const promptRow = () => { const { prompt, fill, edge, placeholder } = s.dock;
      return `\r\x1b[0m\x1b[2K${fill ? ` ${bg()}\x1b[K` : ''}${edge ? `\x1b[${terminal.cols - edge[1] - 1}G${edge[0]}` : ''}\r${prompt.replaceAll(BG, bg())}${s.typed}${!s.typed && placeholder ? `\x1b[2m${placeholder}\x1b[22m\x1b[${placeholder.length}D` : ''}`; };
    const drawDock = () => { const { pre, post } = s.dock;
      terminal.write(`${pre.map(row).map(text => `${text}\r\n`).join('')}${post.length ? post.map(row).map(text => `\r\n${text}`).join('') + `\x1b[${post.length}A` : ''}${promptRow()}`); };
    const eraseDock = (old: Dock) => terminal.write(`\x1b[0m\r${old.pre.length ? `\x1b[${old.pre.length}A` : ''}\x1b[J`);
    const paint = (fresh: string[]) => { terminal.write(fresh.length ? fresh.map(row).join('\r\n') + '\r\n' : ''); drawDock(); };
    const redraw = () => terminal.write(promptRow());
    terminal.loadAddon(fit); term.current = terminal;
    terminal.loadAddon(new Unicode11Addon()); terminal.unicode.activeVersion = '11'; // Hangul widths, as in the app's terminals
    draw.current = { repaint: () => { terminal.reset(); paint(s.lines); }, update: (fresh, old) => { eraseDock(old); paint(fresh); } };
    terminal.onData(data => {
      if (data === '\r') { const text = s.typed; s.typed = ''; redraw(); calls.current.onSubmit(text); }
      else if (data === '\t') { if (calls.current.onTab(s.typed)) { s.typed = ''; redraw(); } }
      else if (data === '\x7f' || data === '\b') { s.typed = Array.from(s.typed).slice(0, -1).join(''); redraw(); }
      else if (data === '\x03') { s.typed = ''; terminal.write('^C\r\n'); redraw(); }
      else if (!data.startsWith('\x1b')) { const text = data.replace(/[\x00-\x1f\x7f]/g, ''); if (text) { const first = !s.typed; s.typed += text; if (first && s.dock.placeholder) redraw(); else terminal.write(text); } }
    });
    // Opened only once visible: xterm measures its cells on open, and a terminal opened in a hidden tab would stay blank.
    // The rules are as wide as the pane was when drawn, so a changed width repaints everything (splits and zoom resize the pane).
    const observer = new ResizeObserver(() => {
      if (!host.current?.clientWidth) return;
      if (!terminal.element) { terminal.open(host.current); if (focusedRef.current) terminal.focus(); }
      fit.fit();
      if (s.cols !== terminal.cols) { const first = !s.cols; s.cols = terminal.cols; if (first) paint(s.lines); else draw.current.repaint(); }
    });
    observer.observe(host.current!);
    return () => { observer.disconnect(); terminal.dispose(); term.current = null; };
  }, []);
  // Lines are only ever appended; a changed dock (spinner, question) is redrawn together with them.
  useEffect(() => {
    const s = state.current, fresh = lines.slice(s.written), old = s.dock, changed = JSON.stringify(old) !== JSON.stringify(dock);
    s.lines = lines; s.written = lines.length; s.dock = dock;
    if (s.cols && (fresh.length || changed)) draw.current.update(fresh, old); // erase by the dock that is on screen, not the new one
  }, [lines, dock]);
  // Next frame: the shell switches `data-theme` after child effects run.
  useEffect(() => {
    const frame = requestAnimationFrame(() => { const terminal = term.current; if (!terminal || !host.current) return; terminal.options.theme = terminalTheme(host.current); Object.assign(terminal.options, xtermOptions(settings)); });
    return () => cancelAnimationFrame(frame);
  }, [settings]);
  useEffect(() => { if (focused) term.current?.focus(); }, [focused, focusKey]);
  return <div ref={host} className="xterm-host" />;
}

type Ctx = { tour: Tour; settings: Settings; focusKey: number; dispatch(action: Action): void; note(text: string): void; submit(leaf: string, text: string): void; tab(leaf: string, text: string): boolean; dock(leaf: string): Dock;
  mode: AgentMode; setMode(mode: AgentMode): void; chat: ChatCtx; visible(leaf: string): boolean };
const refuse = ' 둘러보기에 필요해서 지금은 닫을 수 없어요.';
function TourPane({ leaf, ctx }: { leaf: Leaf; ctx: Ctx }) {
  const { tour, settings, dispatch } = ctx, id = leaf.id, focused = tour.focus === id, zoomed = tour.zoom === id;
  const pick = () => { if (!focused) dispatch({ type: 'pick', id }); };
  const close = () => closable(tour, id) ? dispatch({ type: 'closePane', id }) : ctx.note(`이 터미널은${refuse}`);
  if (leaf.kind === 'launcher') return <section className={`terminal-pane launcher-pane ${focused ? 'focused' : ''}`} onMouseDownCapture={pick}>
    <div className="pane-tools" role="toolbar" aria-label="새 창">
      <span className="pane-title"><span className="pane-mark"><Icon name="plus" size={12} /></span><span className="pane-label">새 창</span></span>
      <span className="pane-actions"><IconButton icon="x" label="pane 닫기" onClick={close} /></span></div>
    <Launchers mode={ctx.mode} onModeChange={ctx.setMode} shell={settings.terminalShell} autoFocus={focused} onLaunch={command => dispatch(launchOf(id, command))} />
  </section>;
  if (leaf.kind === 'chat') return <ChatPane leaf={leaf} focused={focused} zoomed={zoomed} visible={ctx.visible(id)} ctx={ctx.chat} onFocus={pick} onZoom={() => dispatch({ type: 'zoom' })} onSplit={(_, dir) => dispatch({ type: 'split', dir })} />;
  const agent = tour.agents[id], claude = tour.claude?.leaf === id ? tour.claude : null;
  const state = claude ? ({ working: 'working', asking: 'attention', done: 'done', idle: 'idle' } as const)[claude.state] : agent ? 'idle' : undefined;
  return <section className={`terminal-pane ${focused ? 'focused' : ''}`} data-agent={agent} data-agent-state={state} onMouseDownCapture={pick}>
    <div className="pane-tools" role="toolbar" aria-label="터미널 pane">
      {claude && agent === 'claude' && settings.cacheTimer && <CacheTimer cache={{ at: claude.at, ttl: 300, tokens: 18_400, model: 'claude-opus-5-5' }} working={claude.state === 'working'} warn={settings.cacheWarn} />}
      <span className="pane-title"><span className="pane-mark"><Icon name={agent || 'terminal'} size={12} /></span><span className="pane-label">{tour.labels[id]}</span>
        {claude?.state === 'asking' && <span className="question-alert" role="img" aria-label="응답 필요" title="질문, 승인 대기"><Icon name="alert" size={15} /></span>}</span>
      <span className="pane-actions">
        <SplitButton keys={{ row: showAppKey(appKeysOf(settings), 'splitRight'), column: showAppKey(appKeysOf(settings), 'splitDown') }} onSplit={dir => dispatch({ type: 'split', dir })} />
        <IconButton icon={zoomed ? 'minimize' : 'maximize'} tip="header" label={zoomed ? '원래 크기로' : '최대화'} keys={showAppKey(appKeysOf(settings), 'zoom')} onClick={() => dispatch({ type: 'zoom' })} />
        <IconButton icon="x" label="터미널 종료" onClick={close} /></span></div>
    <TourTerminal lines={tour.lines[id] ?? []} dock={ctx.dock(id)} settings={settings} focused={focused} focusKey={ctx.focusKey} onSubmit={text => ctx.submit(id, text)} onTab={text => ctx.tab(id, text)} />
    {claude && claude.queue.length > 0 && <div className="claude-follow-up">
      <div className="follow-up-heading" role="status">Follow-up {claude.queue.length}개, 현재 작업 완료 후 순서대로 전송</div>
      <ol>{claude.queue.map((text, index) => <li key={index}><span>{text}</span><IconButton icon="x" label="Follow-up 취소" onClick={() => dispatch({ type: 'unqueue', index })} /></li>)}</ol>
    </div>}
  </section>;
}
function Tree({ pane, ctx, onLayout }: { pane: Pane; ctx: Ctx; onLayout(next: Pane): void }) {
  if (isLeaf(pane)) return <TourPane leaf={pane} ctx={ctx} />;
  return <Splitter equalOnClick direction={pane.direction} sizes={pane.sizes} onSizes={sizes => onLayout({ ...pane, sizes })}>
    {pane.children.map((child, index) => <Tree key={isLeaf(child) ? child.id : index} pane={child} ctx={ctx} onLayout={next => onLayout({ ...pane, children: pane.children.map((old, i) => i === index ? next : old) })} />)}
  </Splitter>;
}

export function Tutorial({ settings, onSettings, setup, onDone }: Props) {
  // The tour names a key by its default (the Windows one, or the Mac one where Windows has none); the user's own choice and this platform's default win.
  const configuredKey = (keys: string) => {
    const def = appKeyDefs.find(def => def.keys === keys || def.mac === keys);
    return def ? appKey(appKeysOf(settings), def.id)! : keys;
  };
  const showKeys = (keys: string) => showDefaultKeys(configuredKey(keys));
  const list = useMemo(() => steps(showKeys), [settings.appKeys, settings.keymap]);
  const [phase, setPhase] = useState<'setup' | 'tour'>(setup ? 'setup' : 'tour'), [mode, setMode] = useState<AgentMode>('chat'), shells = useShells();
  const [tour, setTour] = useState<Tour>(initialTour), [at, setAt] = useState(0), [feedback, setFeedback] = useState(''), [focusKey, setFocusKey] = useState(0);
  const [menu, setMenu] = useState(false), [folded, setFolded] = useState<Set<string>>(new Set()), [leaving, setLeaving] = useState(false), [paletteKey, setPaletteKey] = useState(0);
  const [drag, setDrag] = useState(''), [dropAt, setDropAt] = useState<{ id: string; mode: 'before' | 'after' | 'merge' } | null>(null);
  const step = list[at], done = stepDone(step, tour), last = at === list.length - 1;
  const dispatch = useCallback((action: Action) => { setFeedback(''); setTour(current => reduce(current, action, Date.now())); }, []);
  const note = setFeedback;
  const leave = () => { setLeaving(true); onDone(); };
  const p = project(tour), shown = activeTab(tour), claude = tour.claude;

  // ---- keys: the app's bindings, caught before anything else and never passed to the real projects underneath ----
  const onKey = (event: KeyboardEvent) => {
    if (event.isComposing || leaving || phase === 'setup') return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('dialog')) return; // the real settings window opened from here
    const inTerminal = Boolean(target?.closest('.tour .xterm'));
    const split = matches(configuredKey('ctrl+shift+d'), event) ? 'row' : matches(configuredKey('ctrl+shift+e'), event) ? 'column' : null;
    if (split) {
      event.preventDefault(); event.stopPropagation();
      dispatch({ type: 'split', dir: split });
      return;
    }
    // As in the app: plain Ctrl+key inside a terminal belongs to the shell.
    if (inTerminal && !appKeyDefs.some(def => matches(appKey(settings.appKeys, def.id)!, event) && appKeyInTerminal(settings, def.id, event))) return;
    const panes = leafList(shown.pane).length;
    const focusBy = (step: number) => () => panes > 1 ? dispatch({ type: 'focusBy', step }) : note('분할된 칸이 하나뿐이라 옮겨 갈 곳이 없습니다.');
    const newTab = () => dispatch({ type: 'newTab' });
    const palette = () => { if (!tour.palette) setPaletteKey(key => key + 1); dispatch({ type: 'palette', open: !tour.palette }); };
    const bindings: [string, () => void][] = [
      ['mod+shift+t', newTab],
      ['meta+shift+]', () => dispatch({ type: 'cycle', step: 1 })], ['meta+shift+[', () => dispatch({ type: 'cycle', step: -1 })], ['ctrl+pagedown', () => dispatch({ type: 'cycle', step: 1 })], ['ctrl+pageup', () => dispatch({ type: 'cycle', step: -1 })],
      ...Array.from({ length: 9 }, (_, i): [string, () => void] => [`alt+${i + 1}`, () => dispatch({ type: 'jump', index: i })]),
      ['alt+shift+]', focusBy(1)], ['alt+shift+[', focusBy(-1)],
      ['mod+shift+enter', () => dispatch({ type: 'zoom' })], ['mod+shift+g', () => dispatch({ type: 'diff' })],
      ['mod+shift+p', palette], ['f1', palette], ['mod+,', () => dispatch({ type: 'settings', open: true })],
      ...Array.from({ length: 9 }, (_, i): [string, () => void] => [`mod+alt+${i + 1}`, () => dispatch({ type: 'projectJump', index: i })]),
      ['mod+alt+]', () => dispatch({ type: 'projectCycle', step: 1 })], ['mod+alt+[', () => dispatch({ type: 'projectCycle', step: -1 })],
      ['mod+alt+o', () => note('둘러보기를 마치면 내 프로젝트를 열 수 있어요.')]
    ];
    const hit = bindings.find(([keys]) => matches(configuredKey(keys), event));
    if (!hit) return;
    event.preventDefault(); event.stopPropagation(); hit[1]();
  };
  const keyRef = useRef(onKey); keyRef.current = onKey;
  useEffect(() => {
    const handler = (event: KeyboardEvent) => keyRef.current(event);
    addEventListener('keydown', handler, true);
    return () => removeEventListener('keydown', handler, true);
  }, []);

  // ---- the scripted agent: finishes a typed request after a moment, asks a question once you look away ----
  const away = tour.done.includes('away');
  useEffect(() => {
    if (claude?.state !== 'working') return;
    const timer = setTimeout(() => dispatch({ type: 'workDone' }), 2600); return () => clearTimeout(timer);
  }, [claude?.state, claude?.at]);
  useEffect(() => {
    if (!away || !claude || claude.asked || claude.state === 'working') return;
    const timer = setTimeout(() => dispatch({ type: 'ask' }), 1500); return () => clearTimeout(timer);
  }, [away, claude?.state, claude?.asked, tour.current, p.active]);
  const heard = useRef(claude?.state);
  useEffect(() => {
    const state = claude?.state;
    if (state !== heard.current && settings.notifySound && (state === 'asking' || state === 'done')) playSound(state === 'asking' ? settings.soundAttention : settings.soundDone, settings.soundVolume);
    heard.current = state;
  }, [claude?.state]);

  // ---- coach: a new step starts in the focused terminal; a finished one hands focus to "다음" ----
  const next = useRef<HTMLButtonElement>(null), coach = useRef<HTMLElement>(null);
  // A palette left open by its lesson (opening it is enough) closes on the next step.
  useEffect(() => { setFeedback(''); setMenu(false); dispatch({ type: 'palette', open: false }); if (step.tasks.length && !done) setFocusKey(key => key + 1); else next.current?.focus(); }, [at, phase]);
  useEffect(() => { if (done && step.tasks.length) next.current?.focus(); }, [done]);
  // The settings window is a modal <dialog> in the top layer; lift the card there too, after it, so the tip stays readable on top.
  useEffect(() => { if (tour.settings) coach.current?.showPopover?.(); }, [tour.settings]);
  const target = phase === 'tour' ? step.tasks.find(task => !tour.done.includes(task.flag))?.target ?? step.target : undefined;
  const [rect, setRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  // ponytail: polls the target's box every 200 ms; switch to Resize/MutationObservers if it ever shows up in a profile.
  useEffect(() => {
    const measure = () => {
      const box = target ? document.querySelector(target)?.getBoundingClientRect() : undefined;
      const value = box && box.width && box.height ? { x: Math.round(box.left), y: Math.round(box.top), w: Math.round(box.width), h: Math.round(box.height) } : null;
      setRect(previous => previous?.x === value?.x && previous?.y === value?.y && previous?.w === value?.w && previous?.h === value?.h ? previous : value);
    };
    measure(); const timer = setInterval(measure, 200); return () => clearInterval(timer);
  }, [target]);
  // Beside the target when there is room, otherwise in the bottom-right corner over it. The pointer comes in from the card's side (at most 180px away).
  const pointer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const card = coach.current; if (!card) return;
    if (!rect) { card.style.left = card.style.top = ''; return; }
    const w = card.offsetWidth, h = card.offsetHeight, m = 16, W = innerWidth, H = innerHeight;
    // Never under the window controls' bar at the top (Windows buttons on the right, macOS traffic lights on the left).
    const top = cardTopLimit(m, windowBarHeight());
    const y = (value: number) => Math.max(top, Math.min(H - h - m, value)), x = (value: number) => Math.max(m, Math.min(W - w - m, value));
    // Beside the target the card sits low, clear of the terminal output that fills panes from the top.
    const side = y(Math.max(rect.y, H - h - 48));
    // A pane header button: the bottom-right corner, clear of the pane's content (a chat's centred composer, a terminal's output).
    // A whole pane (the Chat showcase): over the sidebar at the left, next to the conversation rather than on it.
    // A terminal fills from the top, so its card sits low (a question and its choices stay readable); a chat keeps the card high.
    const corner = [x(W - w - m - 8), y(H - h - 42)], spot = target?.includes('.pane-actions') ? corner : rect.w > W * .4 ? [m, target?.includes('.terminal-pane') ? y(H - h - 48) : y(rect.y + 40)]
      : rect.x + rect.w + m + w <= W - m ? [rect.x + rect.w + m, side] : rect.x - m - w >= m ? [rect.x - m - w, side]
      : rect.y + rect.h + m + h <= H - m ? [x(rect.x), rect.y + rect.h + m] : rect.y - m - h >= m ? [x(rect.x), rect.y - m - h] : corner;
    card.style.left = `${spot[0]}px`; card.style.top = `${spot[1]}px`;
    const to = [rect.x + rect.w / 2, rect.y + rect.h / 2], away = [spot[0] + w / 2 - to[0], spot[1] + h / 2 - to[1]], length = Math.hypot(...away) || 1, reach = Math.min(length, 180) / length;
    for (const [name, value] of [['--to-x', to[0]], ['--to-y', to[1]], ['--from-x', to[0] + away[0] * reach], ['--from-y', to[1] + away[1] * reach]] as const) pointer.current?.style.setProperty(name, `${Math.round(value)}px`);
  });

  // ---- terminals ----
  const submit = (leaf: string, text: string) => {
    dispatch({ type: 'submit', leaf, text });
  };
  const tab = (leaf: string, text: string) => {
    if (claude?.leaf !== leaf) return false; // otherwise Tab belongs to the CLI (completion)
    // Working: queue it (empty sends an example). Otherwise Tab works like Enter, so either key moves the lesson on.
    dispatch(claude.state === 'working' ? { type: 'queue', text } : { type: 'submit', leaf, text }); return true;
  };
  const dock = (leaf: string): Dock => tour.agents[leaf] ? agentDock(tour, leaf) : { pre: [], prompt: p.id === 'my-app' ? shellPrompt : shellPrompt.replace('~/my-app', '~/projects/api-server'), post: [] };
  const tourRef = useRef(tour); tourRef.current = tour;
  // Stable while settings stay put: the chat pane refetches its models whenever `call` changes.
  const listeners = useRef(new Map<string, (message: any) => void>()), demo = useRef<ReturnType<typeof chatDemo> | null>(null);
  const chat = useMemo<ChatCtx>(() => ({
    call: async (action, params) => demo.current?.call(action, params) ?? tourChatCall(action),
    subscribe: (id, handler) => { listeners.current.set(id, handler); return () => { if (listeners.current.get(id) === handler) listeners.current.delete(id); }; },
    // Interactive UI on (the showcase draws it) and no one-time hints over the tour; neither is saved as the user's choice.
    settings: { ...settings, interactiveUi: true, tips: false }, root: '~/projects/my-app', projectId: 'tour', onState() {}, onTitle() {},
    onClose: id => closable(tourRef.current, id) ? dispatch({ type: 'closePane', id }) : note(`이 채팅은${refuse}`), onOpenSettings: () => dispatch({ type: 'settings', open: true }),
    pick: async () => null, fail: cause => note(cause instanceof Error ? cause.message : String(cause)), branchChat: async () => {}, resumeChat: async () => {}, isOpen: () => false, importCliChat: async () => {},
    toTerminal: id => dispatch({ type: 'toCli', id }), switchAgent: async () => { note('둘러보기에서는 연 에이전트를 그대로 써요.'); return false; },
    newChat: () => note('둘러보기에서는 새 채팅을 열 수 없어요.'),
    // A practice chat is not the user trying Chat: the app's "try Chat" card stays. Its terminal button does count as seeing that one-time hint (the lesson taught it).
    onSettingsChange: next => onSettings({ ...next, chatTipPending: settings.chatTipPending, interactiveUi: settings.interactiveUi, tips: settings.tips })
  }), [settings, onSettings]);
  // The Chat showcase: while its step is on screen, the chat in the shown tab plays scripted conversations; leaving the step leaves it idle.
  const demoLeaf = phase === 'tour' && !leaving && step.id === 'chat' ? leafList(shown.pane).find(leaf => leaf.kind === 'chat')?.id : undefined, demoCursor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!demoLeaf || !demoCursor.current) return;
    const run = chatDemo(message => listeners.current.get(demoLeaf)?.(message), () => document.querySelector('.tour .app:not([hidden]) .tab-page:not([hidden]) .chat-pane'), demoCursor.current);
    demo.current = run;
    return () => { run.stop(); if (demo.current === run) demo.current = null; };
  }, [demoLeaf]);
  const visible = (leaf: string) => Boolean(findLeaf(shown.pane, leaf));
  const ctx: Ctx = { tour, settings, focusKey, dispatch, note, submit, tab, dock, mode, setMode, chat, visible };

  // ---- sidebar (same markup as the app's) ----
  const leafState = (id: string) => claude?.leaf !== id ? undefined : claude.state === 'asking' ? 'attention' : claude.state === 'done' ? 'done' : claude.state === 'working' ? 'working' : undefined;
  const alertOf = (state?: string) => state === 'attention' ? <span className="question-alert" role="img" aria-label="응답 필요"><Icon name="alert" size={15} /></span> : state === 'done' ? <i className="attn-dot" aria-label="확인 필요" /> : null;
  const closeTab = (item: TourTab) => closable(tour, item.id) ? dispatch({ type: 'closeTab', id: item.id }) : note(`‘${item.label}’ 탭은${refuse}`);
  const folder = (item: TourProject) => {
    const selected = item.id === tour.current, open = !folded.has(item.id), name = item.name;
    const states = item.tabs.flatMap(t => leafList(t.pane).map(leaf => leafState(leaf.id)));
    const choose = () => dispatch({ type: 'project', id: item.id });
    return <section key={item.id} data-project={item.id} className={`folder ${selected ? 'active' : ''}`}>
      <div role="treeitem" aria-expanded={open} aria-selected={selected} tabIndex={0} className="folder-head"
        onClick={choose} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') choose(); }}>
        <button className="folder-chevron" aria-label={open ? `${name} 접기` : `${name} 펼치기`} onClick={event => { event.stopPropagation(); setFolded(previous => { const set = new Set(previous); if (!set.delete(item.id)) set.add(item.id); return set; }); }}><Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} /></button>
        <span className="folder-icon"><Icon name="folder" size={15} /></span>
        <span className="folder-name" data-tip-overflow="">{name}</span>
        {states.includes('attention') ? <span className="question-alert" role="img" aria-label="응답 필요" title="질문, 승인 대기"><Icon name="alert" size={15} /></span> : states.includes('done') && <i className="attn-dot" aria-label="확인 필요" />}
        <span className="folder-actions">
          <button aria-label={`${name}에 새 탭`} title={`새 터미널 탭 (${showKeys('mod+shift+t')})`} onClick={event => { event.stopPropagation(); if (!selected) choose(); dispatch({ type: 'newTab' }); }}><Icon name="plus" size={14} /></button>
          <button aria-label={`${name} 프로젝트 닫기`} onClick={event => { event.stopPropagation(); note('연습용 프로젝트는 닫을 수 없어요. 실제로는 이 버튼으로 닫습니다.'); }}><Icon name="x" size={14} /></button>
        </span>
      </div>
      {open && <ul className="folder-tabs" role="group" data-dragging={drag && selected ? '' : undefined}>
        {item.tabs.map((tabItem, tabIndex) => {
          const on = selected && tabItem.id === item.active, leaves = leafList(tabItem.pane), agent = leaves.map(leaf => tour.agents[leaf.id]).find(Boolean);
          const state = (['attention', 'done', 'working'] as const).find(value => leaves.some(leaf => leafState(leaf.id) === value && (value !== 'done' || !on)));
          const select = () => { if (!selected) choose(); dispatch({ type: 'tab', id: tabItem.id }); };
          const mine = claude && leaves.some(leaf => leaf.id === claude.leaf), cache = mine && tour.agents[claude!.leaf] === 'claude' && settings.cacheTimer && !on && <CacheTimer cache={{ at: claude!.at, ttl: 300, tokens: 18_400, model: 'claude-opus-5-5' }} working={claude!.state === 'working'} warn={settings.cacheWarn} />;
          const close = <button className="ptab-close" aria-label={`${tabItem.label} 탭 닫기`} onClick={event => { event.stopPropagation(); closeTab(tabItem); }}><Icon name="x" size={12} /></button>;
          const mode = selected && dropAt?.id === tabItem.id ? dropAt.mode : null;
          const dnd = {
            draggable: selected,
            onPointerDownCapture: notePress,
            onDragStart: (event: DragEvent) => { if (dragStartsOnButton(event)) { event.preventDefault(); return; } event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', tabItem.id); setDrag(tabItem.id); },
            onDragEnd: () => { setDrag(''); setDropAt(null); },
            onDragOver: (event: DragEvent<HTMLLIElement>) => {
              if (!drag || !selected) return;
              if (drag === tabItem.id) { event.dataTransfer.dropEffect = 'none'; setDropAt(null); return; }
              event.preventDefault(); event.dataTransfer.dropEffect = 'move';
              const value = dropMode(event, drag, tabItem.id);
              setDropAt(previous => previous?.id === tabItem.id && previous.mode === value ? previous : { id: tabItem.id, mode: value });
            },
            onDrop: (event: DragEvent) => {
              event.preventDefault(); event.stopPropagation();
              if (drag && drag !== tabItem.id) {
                const value = dropMode(event, drag, tabItem.id), from = item.tabs.findIndex(t => t.id === drag), shift = from < tabIndex ? tabIndex - 1 : tabIndex;
                if (value === 'merge') { if (closable(tour, drag)) dispatch({ type: 'merge', id: drag, into: tabItem.id }); else note('기본 탭은 합칠 수 없어요. 새로 만든 탭으로 해 보세요.'); }
                else dispatch({ type: 'move', id: drag, to: value === 'after' ? shift + 1 : shift });
              }
              setDrag(''); setDropAt(null);
            }
          };
          const dropHint = mode === 'merge' && <span className="drop-hint" aria-hidden="true">분할로 합치기</span>;
          if (leaves.length < 2) return <li key={tabItem.id} data-tab={tabItem.id} role="none" className={`${drag === tabItem.id ? 'dragging' : ''} ${mode ? `drop-${mode}` : ''}`} {...dnd}>
            <div role="treeitem" aria-selected={on} tabIndex={0} className={`folder-tab ${on ? 'active' : ''}`} data-agent={agent} data-agent-state={state}
              onClick={select} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') select(); }}>
              <span className="folder-tab-mark" aria-hidden="true"><Icon name={agent || 'terminal'} size={13} /></span><span className="folder-tab-label" data-tip-overflow="">{tabItem.label}</span>
              {cache}{alertOf(state)}{close}
            </div>{dropHint}</li>;
          return <li key={tabItem.id} data-tab={tabItem.id} role="none" className={`folder-group ${on ? 'active' : ''} ${drag === tabItem.id ? 'dragging' : ''} ${mode ? `drop-${mode}` : ''}`} {...dnd}>
            <div role="treeitem" aria-selected={on} aria-expanded tabIndex={0} className="group-head" onClick={select} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') select(); }}>
              <span className="folder-tab-mark" aria-hidden="true"><Icon name="layers" size={13} /></span><span className="folder-tab-label" data-tip-overflow="">{tabItem.label}</span><small className="group-count">{leaves.length}</small>{close}
            </div>
            <ul className="group-panes" role="group" aria-label={`분할 ${leaves.length}개`}>
              {leaves.map(leaf => { const focus = () => { select(); dispatch({ type: 'pick', id: leaf.id }); }, paneState = leafState(leaf.id), focusedHere = on && tour.focus === leaf.id;
                return <li key={leaf.id} role="treeitem" aria-selected={focusedHere} tabIndex={0} className={`group-pane ${focusedHere ? 'focused' : ''}`} data-agent={tour.agents[leaf.id]} data-agent-state={paneState}
                  onClick={focus} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') focus(); }}>
                  <span className="folder-tab-mark" aria-hidden="true"><Icon name={leaf.kind === 'launcher' ? 'plus' : tour.agents[leaf.id] || 'terminal'} size={13} /></span><span className="folder-tab-label" data-tip-overflow="">{tour.labels[leaf.id]}</span>
                  {alertOf(paneState === 'done' && on ? undefined : paneState)}
                  <button className="ptab-close" aria-label={`${tour.labels[leaf.id]} 닫기`} onClick={event => { event.stopPropagation(); if (closable(tour, leaf.id)) dispatch({ type: 'closePane', id: leaf.id }); else note(`이 터미널은${refuse}`); }}><Icon name="x" size={12} /></button>
                </li>; })}
            </ul>{dropHint}
          </li>;
        })}
      </ul>}
    </section>;
  };

  // ---- one workspace per project, as in the app ----
  // The Git drawer runs on a sample history; its actions only explain what they would do.
  const gitDemo = useMemo(() => ({ ...demoGit(), note }), []);
  const gitAsk = useMemo<Ask>(() => ({ input: async () => { note('실제 앱에서는 여기서 값을 입력합니다.'); return null; }, confirm: async () => { note('실제 앱에서는 여기서 확인을 묻습니다.'); return false; } }), []);
  const request = useMemo<QuickRequest>(() => {
    const items = paletteItems(mode);
    return { kind: 'pick', title: '명령 팔레트', items: items.map(item => ({ ...item, keys: item.keys && showKeys(item.keys) })),
      resolve: id => { const item = items.find(entry => entry.id === id); if (item?.action) dispatch(item.action); else if (item) note('지금 보고 계신 것이 둘러보기예요.'); if (item) dispatch({ type: 'command' }); } };
  }, [paletteKey]);
  const usage = (provider: 'claude' | 'codex', session: number, week: number) => <button className="stat usage" title={`${provider === 'claude' ? 'Claude' : 'Codex'} 사용량 (예시)\n클릭: 새로고침`}>
    <Icon name={provider} size={13} />
    {([['5h', session], ['주', week]] as const).map(([key, percent]) => <span key={key} className={`usage-window ${settings.usageColors ? 'graded' : ''}`} style={settings.usageColors ? { '--usage-hue': usageHue(percent) } as CSSProperties : undefined}><small>{key}</small>{percent}%<i style={{ width: `${percent}%` }} /></span>)}
  </button>;
  const workspace = (item: TourProject) => {
    const on = item.id === tour.current, changes = item.id === 'my-app' ? tour.changes : 0;
    return <main key={item.id} className={`app ${settings.dimInactivePanes ? 'dim-inactive' : ''}`} hidden={!on}>
      <header className="tabbar">
        <div className="split-button">
          <button className="bar-button new-tab" aria-label="새 터미널 탭" onClick={() => dispatch({ type: 'newTab' })}><Icon name="plus" /><span>새 탭</span></button>
          <button className="bar-button caret" data-tip="새 탭 종류 선택" aria-label="새 탭 종류 선택" aria-haspopup="dialog" aria-expanded={menu} onClick={() => setMenu(value => !value)}><Icon name="chevronDown" size={14} /></button>
          {menu && on && <><button className="context-dismiss" aria-label="메뉴 닫기" tabIndex={-1} onClick={() => setMenu(false)} />
            <LauncherMenu mode={mode} items={launchersFor(mode, shellLabel(shells, settings.terminalShell))} onModeChange={setMode} onClose={() => setMenu(false)} onLaunch={command => { setMenu(false); dispatch(launchOf('', command)); }} /></>}
        </div>
        <span className="drag-space" />
        <button className="palette-button" onClick={() => { setPaletteKey(key => key + 1); dispatch({ type: 'palette', open: true }); }} aria-label="명령 팔레트"><Icon name="search" /><span>{item.name}</span><kbd>{showKeys('mod+shift+p')}</kbd></button>
        <div className="bar-tools" role="group" aria-label="패널과 설정">
          <button className={`bar-button ${tour.diff ? 'on' : ''}`} data-tip={`Git 커밋 그래프 (${showKeys('mod+shift+g')})`} aria-label="Git 커밋 그래프" aria-pressed={tour.diff} onClick={() => dispatch({ type: 'diff' })}>
            <Icon name="graph" />{changes > 0 && <span className="diffstat"><ins>+1</ins><del>−1</del></span>}</button>
          <button className="bar-button" data-tip="피드백 요청" aria-label="피드백 요청" onClick={() => note('실제 앱에서는 여기서 화면을 캡처해 무너에이드 개발자에게 의견을 보낼 수 있어요.')}><Icon name="feedback" /></button>
          <IconButton icon="settings" label="설정" keys={showKeys('mod+,')} className="bar-icon" onClick={() => dispatch({ type: 'settings', open: true })} />
        </div>
      </header>
      <div className="workbench">
        <div className="tab-stack">{item.tabs.map(tabItem => {
          const zoomed = on && tabItem.id === item.active && tour.zoom ? findLeaf(tabItem.pane, tour.zoom) : undefined;
          return <div key={tabItem.id} className="tab-page" hidden={tabItem.id !== item.active}>
            {tabItem.pane ? <Tree pane={zoomed ?? tabItem.pane} ctx={ctx} onLayout={next => { if (!zoomed) dispatch({ type: 'layout', tab: tabItem.id, pane: next }); }} />
              : <Launchers mode={mode} onModeChange={setMode} shell={settings.terminalShell} title="새 탭" autoFocus={on && tabItem.id === item.active} onLaunch={command => dispatch(launchOf(tabItem.id, command))} />}
          </div>;
        })}</div>
        {on && tour.diff && <div className="git-drawer floating" style={{ '--git-h': `${Math.min(settings.gitLogHeight, 360)}px` } as CSSProperties}>
          <GitLog call={async <T,>() => ({}) as T} settings={settings} setSettings={update => onSettings(typeof update === 'function' ? update(settings) : update)} visible ask={gitAsk} fail={() => {}}
            onClose={() => dispatch({ type: 'diff' })} onChanged={() => {}} openDiff={() => note('실제 앱에서는 편집기 영역의 diff 탭으로 열립니다.')} repoKey="tour" demo={gitDemo} />
        </div>}
      </div>
      <footer className="statusbar">
        <div className="status-left">
          <span className="stat" title={item.root}><Icon name="folder" size={13} />{item.root}</span>
          <button title="브랜치 전환" onClick={() => note('실제 앱에서는 여기서 브랜치를 바꿀 수 있습니다.')}><Icon name="branch" size={13} />main</button>
        </div>
        <div className="status-right">
          {usage('claude', 23, 41)}{usage('codex', 8, 17)}
          <span className="stat"><Icon name="clock" size={13} />{new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: settings.clock12h })}</span>
        </div>
      </footer>
      {on && tour.palette && <QuickInput key={paletteKey} request={request} onClose={() => dispatch({ type: 'palette', open: false })} />}
    </main>;
  };

  const skip = () => { setLeaving(true); onDone(true); }; // no confirm: it counts as done, and the book button replays it any time
  // Feature steps are numbered; the welcome and finish cards stand apart in the middle of the screen.
  const hero = !step.tasks.length, lessons = list.filter(item => item.tasks.length), lesson = lessons.indexOf(step), now = step.tasks.find(task => !tour.done.includes(task.flag));
  return <div className={`tour ${leaving ? 'leaving' : ''} ${phase === 'setup' ? 'setting-up' : ''}`}>
    <div className="shell" inert={phase === 'setup'} style={{ '--rail-w': `${settings.sidebarWidth}px` } as CSSProperties}>
      <nav className="projects" aria-label="프로젝트와 탭">
        <div className="projects-head"><strong>프로젝트</strong><span className="spacer" />
          <IconButton icon="folderPlus" label="프로젝트 열기" keys={showKeys('mod+alt+o')} onClick={() => note('둘러보기를 마치면 내 프로젝트를 열 수 있어요.')} />
          <IconButton icon="chevronsLeft" label="사이드바 접기" keys={showKeys('mod+alt+b')} onClick={() => note('사이드바를 접으면 프로젝트 머리글자만 보여요.')} /></div>
        <div className="folders" role="tree">{tour.projects.map(folder)}</div>
        <div className="projects-foot">
          <IconButton icon="sparkles" label="변경 내역" onClick={() => note('업데이트할 때마다 달라진 점을 여기서 볼 수 있어요.')} />
          <span className="spacer" /><AppVersion /><span className="spacer" />
          <IconButton icon="book" label="둘러보기" onClick={() => note('지금 보고 계신 것이 둘러보기예요.')} />
        </div>
      </nav>
      <div className="ws-stack">{tour.projects.map(workspace)}</div>
    </div>
    {phase === 'setup' && !leaving && <><div className="tour-dim" /><Setup settings={settings} onSettings={onSettings} onNext={() => setPhase('tour')} onSkip={skip} /></>}
    {phase === 'tour' && hero && !leaving && <div className="tour-dim" />}
    {phase === 'tour' && rect && !leaving && <div className="tour-ring" style={{ left: rect.x - 4, top: rect.y - 4, width: rect.w + 8, height: rect.h + 8 }} />}
    {phase === 'tour' && rect && !leaving && !done && !hero && <div key={target} ref={pointer} className="tour-pointer" aria-hidden="true"><span className="trail far">{cursor}</span><span className="trail">{cursor}</span>{cursor}<i /></div>}
    {demoLeaf && createPortal(<div ref={demoCursor} className="demo-cursor" aria-hidden="true"><span className="trail far">{cursor}</span><span className="trail">{cursor}</span>{cursor}<i /></div>, document.body)}
    {/* Feature steps share one card that glides to the next target; only its contents re-enter. */}
    {phase === 'tour' && !leaving && <section key={hero ? at : 'steps'} ref={coach} popover={tour.settings ? 'manual' : undefined} className={`tour-coach ${hero ? 'hero' : ''} ${rect && !hero ? '' : 'center'}`} role="dialog" aria-labelledby="tour-title" aria-describedby="tour-body">
      <Fragment key={at}>
      {hero ? <div className="tour-hero-head"><Logo size={36} /><h2 id="tour-title">{step.title}</h2></div>
        : <div className="tour-head"><h2 id="tour-title">{step.title}</h2><small aria-label={`${lessons.length}개 중 ${lesson + 1}번째`}>{lesson + 1} / {lessons.length}</small></div>}
      <ul id="tour-body" className="tour-body">{step.body.map(line => <li key={line}><Rich text={line} /></li>)}</ul>
      {at === 0 && <ul className="tour-features">{features.map(([icon, title, text]) => <li key={title}><span><Icon name={icon} size={16} /></span><div><strong>{title}</strong><small>{text}</small></div></li>)}</ul>}
      {step.keys && <div className="tour-keys">{step.keys.map(([label, keys]) => <span key={label}><kbd>{showKeys(keys)}</kbd>{label}</span>)}</div>}
      {step.tasks.length > 0 && <ul className="tour-tasks" aria-label="해 볼 것">{step.tasks.map((task, index) => { const ok = tour.done.includes(task.flag);
        return <li key={task.flag} className={ok ? 'ok' : task === now ? 'now' : ''} style={{ '--i': index } as CSSProperties}><span className="tour-check">{ok && <Icon name="check" size={11} />}</span><span><strong><Rich text={task.label} /></strong>{task.hint && <small>{task.hint}</small>}</span></li>; })}</ul>}
      {last && <div className="shortcut-list tour-summary">{summary.map(([label, keys], index) => <div key={label} style={{ '--i': index } as CSSProperties}><span>{label}</span><kbd>{showKeys(keys)}</kbd></div>)}</div>}
      </Fragment>
      {!hero && <p className={`tour-feedback ${done ? 'ok' : ''}`} role="status" aria-live="polite">{done ? step.after ?? '다 했어요. ‘다음’을 누르세요.' : feedback}</p>}
      {hero && !last && <p className="tour-skip-note">건너뛰어도 사이드바 아래 책 버튼으로 언제든 다시 볼 수 있어요.</p>}
      <footer>
        {!last && <button type="button" className="tour-skip" onClick={skip}>건너뛰기</button>}
        <span className="spacer" />
        {at > 1 && <button type="button" onClick={() => setAt(at - 1)}>이전</button>}
        <button ref={next} type="button" className="primary" disabled={!done} onClick={() => last ? leave() : setAt(at + 1)}>
          {last ? '시작하기' : at === 0 ? '둘러보기 시작' : '다음'}<Icon name="arrowRight" size={14} /></button>
      </footer>
    </section>}
    {tour.settings && <SettingsModal settings={settings} onChange={onSettings} onClose={() => dispatch({ type: 'settings', open: false })} />}
  </div>;
}

