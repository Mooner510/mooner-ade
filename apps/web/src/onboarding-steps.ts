// First-run tutorial: a practice copy of the app (two projects, tabs, split panes, Chat panes, a scripted agent CLI) that the user drives with the
// real gestures and keys. It covers only what is particular to ADE; typing a request is not taught. Each step lists flags that must be earned
// before "다음" unlocks. Pure state, no DOM or React, so node tests can load it; Tutorial.tsx draws it with the app's own markup and components.
// Pane layouts use the real tree helpers from api.ts.
import { beside, findLeaf, leafList, mapLeaf, remove, split, type Leaf, type Pane } from './api';

export type Agent = 'claude' | 'codex' | 'cursor';
export type TourTab = { id: string; label: string; pane: Pane | null }; // null: the "새 탭" launcher page
export type TourProject = { id: string; name: string; root: string; tabs: TourTab[]; active: string };
// The scripted agent (`Tour.claude`, whichever CLI was launched first: Claude Code, Codex or Cursor CLI).
// idle → working (after a request) → done; asking = waiting on a yes/no question. `asked` makes the question happen once.
export type Claude = { leaf: string; state: 'idle' | 'working' | 'done' | 'asking'; queue: string[]; asked: boolean; at: number };
export type Tour = {
  projects: TourProject[]; current: string; focus: string; zoom: string; seq: number;
  agents: Record<string, Agent>; labels: Record<string, string>; lines: Record<string, string[]>;
  claude: Claude | null; changes: number; diff: boolean; palette: boolean; settings: boolean; done: string[];
};
export type Action =
  | { type: 'project'; id: string } | { type: 'projectCycle'; step: number } | { type: 'projectJump'; index: number }
  | { type: 'tab'; id: string } | { type: 'cycle'; step: number } | { type: 'jump'; index: number } | { type: 'move'; id: string; to: number } | { type: 'merge'; id: string; into: string }
  | { type: 'closeTab'; id: string } | { type: 'closePane'; id: string }
  // launch target: a "새 탭" page's tab id, a launcher leaf id, or '' for a new tab (▾ menu, command palette)
  // chat: open the agent as a Chat pane (the real ChatPane on a stand-in server) instead of its CLI; toCli turns that chat into the agent's terminal.
  | { type: 'newTab' } | { type: 'launch'; target: string; agent: Agent | ''; chat?: boolean } | { type: 'toCli'; id: string }
  | { type: 'split'; dir: 'row' | 'column' } | { type: 'pick'; id: string } | { type: 'focusBy'; step: number } | { type: 'zoom' } | { type: 'layout'; tab: string; pane: Pane }
  | { type: 'submit'; leaf: string; text: string } | { type: 'queue'; text: string } | { type: 'unqueue'; index: number } | { type: 'workDone' } | { type: 'ask' }
  | { type: 'diff' } | { type: 'palette'; open: boolean } | { type: 'command' } | { type: 'settings'; open: boolean };
export type Task = { flag: string; label: string; hint?: string; target?: string };
// `body`: a few short lines, not a paragraph. **word** is emphasised; {alert} {done} {diff} {chat} {cli} draw the app's own markers (Tutorial.tsx Rich).
// `after`: the line under the tasks once they are done (default: press 다음).
export type Step = { id: string; title: string; body: string[]; tasks: Task[]; target?: string; keys?: [string, string][]; after?: string };

const c = { dim: '\x1b[2m', bold: '\x1b[1m', red: '\x1b[31m', green: '\x1b[32m', cyan: '\x1b[36m', orange: '\x1b[38;5;173m', yellow: '\x1b[33m', off: '\x1b[0m' };
export const shellPrompt = `${c.cyan}~/my-app${c.off} ${c.green}$${c.off} `;
// The terminal expands these markers to its own width (Tutorial.tsx TourTerminal): Claude Code's rules around its input box and the dashed lines of
// its permission dialog, Cursor's coloured composer panel (BG is that colour, chosen by the terminal's theme), and a right-aligned part of a row.
export const RULE = '\0rule', DASH = '\0dash', PANEL = '\0panel', BG = '\0bg', RIGHT = '\0>';
// The live area under the transcript, redrawn in place: `pre` rows above the cursor's prompt row, `post` rows below it. `fill` paints the prompt row
// with BG, `edge` is [text, width] right-aligned on it, `placeholder` shows (dim) while nothing is typed.
export type Dock = { pre: string[]; prompt: string; post: string[]; fill?: boolean; edge?: [string, number]; placeholder?: string };
// Each CLI's own look, copied from the real ones: its start screen, how a request and a reply read, the busy lines, the input and the permission question.
// Claude Code (v2), Codex (openai/codex tui snapshots) and Cursor Agent (v2026 captures) were checked against their real output.
type Look = { banner: string[]; say(text: string): string[]; reply(text: string): string; busy: string[]; top: string[]; prompt: string; fill?: boolean; edge?: [string, number];
  placeholder?: string; foot: string[]; ask: string[]; choice: string; choices: string[]; edited: string[] };
const diff = ['1 -const port = 3000;', '1 +const port = Number(process.env.PORT ?? 3000);'].map((line, index) => `${c.dim}${line.slice(0, 1)}${c.off} ${index ? c.green : c.red}${line.slice(2)}${c.off}`);
const looks: Record<Agent, Look> = {
  // Claude Code: logo, a spinner above the input between two rules, a dashed-line dialog.
  claude: { banner: [` ${c.orange}▐▛███▜▌${c.off}   ${c.bold}Claude Code${c.off}`, `${c.orange}▝▜█████▛▘${c.off}  ${c.dim}Opus 5.5${c.off}`, `  ${c.orange}▘▘ ▝▝${c.off}    ${c.dim}~/my-app${c.off}`, ''],
    say: text => [`> ${text}`, ''], reply: text => `⏺ ${text}`, busy: [`${c.orange}✻ Pondering…${c.off} ${c.dim}(esc to interrupt)${c.off}`, ''], top: [RULE], prompt: '> ', foot: [RULE, `${c.dim}  ? for shortcuts${c.off}`],
    ask: [DASH, ` ${c.bold}Edit file${c.off}`, ` ${c.dim}src/server.ts${c.off}`, DASH, ...diff.map(line => ` ${line}`), DASH, ` Do you want to make this edit to ${c.bold}server.ts${c.off}?`],
    choice: ` ${c.orange}❯${c.off} 1. Yes`, choices: [`   2. Yes, allow all edits during this session ${c.dim}(shift+tab)${c.off}`, `   3. No, and tell Claude what to do differently ${c.dim}(esc)${c.off}`],
    edited: [`${c.green}⏺${c.off} Update(src/server.ts)`, `  ⎿  Updated src/server.ts with ${c.bold}1 addition${c.off} and ${c.bold}1 removal${c.off}`, ''] },
  // Codex: no box any more, `>_ OpenAI Codex` and the folder, the command list, `›` for the input, `•` for replies, a numbered approval list.
  codex: { banner: ['', `  ${c.cyan}>_${c.off} ${c.bold}OpenAI Codex${c.off}`, `     ${c.dim}~/my-app${c.off}`, '', `${c.dim}  To get started, describe a task or try one of these commands:${c.off}`, '',
      ...[['/init', 'create an AGENTS.md file with instructions for Codex'], ['/status', 'show current session configuration'], ['/permissions', 'choose what Codex is allowed to do'], ['/model', 'choose what model and reasoning effort to use'], ['/review', 'review any changes and find issues']]
        .map(([command, text]) => `  ${command}${c.dim} - ${text}${c.off}`), ''],
    say: text => [`${c.bold}›${c.off} ${text}`, ''], reply: text => `${c.dim}•${c.off} ${text}`, busy: [`${c.dim}•${c.off} Working ${c.dim}(0s • esc to interrupt)${c.off}`, ''], top: [], prompt: `${c.bold}›${c.off} `, placeholder: 'Ask Codex to do anything',
    foot: ['', `${c.dim}  ? for shortcuts${RIGHT}100% context left${c.off}`],
    ask: [`${c.bold}•${c.off} Proposed Change src/server.ts ${c.green}(+1${c.off} ${c.red}-1)${c.off}`, ...diff.map(line => `    ${line}`), '', `  ${c.bold}Would you like to make the following edits?${c.off}`, '', `  ${c.dim}Destination:${c.off} ~/my-app/src/server.ts`, ''],
    choice: `${c.cyan}› 1. Yes, proceed ${c.dim}(y)${c.off}`, choices: [`  2. Yes, and don't ask again for these files ${c.dim}(a)${c.off}`, `  3. No, and tell Codex what to do differently ${c.dim}(esc)${c.off}`, '', `${c.dim}  Press enter to confirm or esc to cancel${c.off}`],
    edited: [`${c.dim}•${c.off} Edited src/server.ts ${c.green}(+1${c.off} ${c.red}-1)${c.off}`, ...diff.map(line => `    ${line}`), ''] },
  // Cursor Agent: borderless. A coloured panel (BG) is both the input (`→` and a placeholder) and the echo of a sent request; the busy lines, the model and mode, then folder and branch.
  cursor: { banner: ['', `  ${c.bold}Cursor Agent${c.off}`, `  ${c.dim}Hit shift+tab to enable Plan Mode for large or complex changes.${c.off}`, '', ''],
    say: text => ['', PANEL, ` ${BG} ${text}\x1b[K${c.off}`, PANEL, ''], reply: text => `  ${text}`, busy: [`  ⠠⠛ Composing  ${c.dim}23 tokens${c.off}`, `    ${c.dim}Tip: Use /auto-run to skip all approvals.${c.off}`, ''], top: [PANEL],
    prompt: ` ${BG} ${c.dim}→ \x1b[22m`, fill: true, edge: [`${c.dim}ctrl+c to stop\x1b[22m`, 14], placeholder: 'Plan, search, build anything',
    foot: [PANEL, '', `  ${c.dim}Composer 2.5 Fast${RIGHT}${c.off}\x1b[35mAsk Every Time${c.off}`, `  ${c.dim}~/my-app · main${c.off}`],
    ask: ['', `  ${c.bold}Edited${c.off} src/server.ts ${c.green}+1${c.off} ${c.red}-1${c.off}`, ...diff.map(line => `    ${line}`), '', '  $ npm test', '', `  ${c.dim}Not in allowlist: npm test${c.off}`, '  Run this command?'],
    choice: `  ${c.bold}→${c.off} Run (once) ${c.dim}(y)${c.off}`, choices: [`    Add Shell(npm) to allowlist? ${c.dim}(tab)${c.off}`, `    Run Everything ${c.dim}(shift+tab)${c.off}`, `    Skip ${c.dim}(esc or n)${c.off}`],
    edited: ['', `  $ npm test ${c.dim}2s${c.off}`, ''] }
};
const banner = Object.fromEntries(Object.entries(looks).map(([agent, look]) => [agent, look.banner])) as Record<Agent, string[]>;
export const agentDock = (tour: Tour, leaf: string): Dock => {
  const agent = tour.agents[leaf]; if (!agent) return { pre: [], prompt: shellPrompt, post: [] };
  const look = looks[agent], state = tour.claude?.leaf === leaf ? tour.claude.state : 'idle';
  if (state === 'asking') return { pre: [], prompt: look.choice, post: look.choices };
  // Cursor's placeholder changes once a request was sent: the banner is all there was before it.
  const placeholder = agent === 'cursor' && (tour.lines[leaf]?.length ?? 0) > look.banner.length ? 'Add a follow-up' : look.placeholder;
  return { pre: [...(state === 'working' ? look.busy : []), ...look.top], prompt: look.prompt, post: look.foot, fill: look.fill, placeholder, edge: state === 'working' ? look.edge : undefined };
};
export const agentLabels: Record<Agent, string> = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor CLI' };
// Only what the tutorial itself created may be closed; the starting tabs and the Claude terminal are needed by later steps.
export const closable = (tour: Tour, id: string) => /^[tl]\d+$/.test(id) && id !== tour.claude?.leaf && !leafList(tour.projects.flatMap(p => p.tabs).find(item => item.id === id)?.pane ?? null).some(leaf => leaf.id === tour.claude?.leaf);

const tab = (id: string, label: string, leaf?: Leaf): TourTab => ({ id, label, pane: leaf ?? null });
export const initialTour = (): Tour => ({
  projects: [
    { id: 'my-app', name: 'my-app', root: '~/projects/my-app', active: 'web', tabs: [tab('web', 'web', { id: 'l-web' }), tab('server', 'server', { id: 'l-server' }), tab('build', 'build', { id: 'l-build' })] },
    { id: 'api-server', name: 'api-server', root: '~/projects/api-server', active: 'api', tabs: [tab('api', 'api-server', { id: 'l-api' })] }
  ],
  current: 'my-app', focus: 'l-web', zoom: '', seq: 0, agents: {},
  labels: { 'l-web': 'web', 'l-server': 'server', 'l-build': 'build', 'l-api': 'api-server' },
  lines: {
    'l-web': [`${shellPrompt}npm run dev`, `${c.green}  VITE ready${c.off} in 312 ms`, `  ➜  Local:   ${c.cyan}http://localhost:5173/${c.off}`, ''],
    'l-server': [`${shellPrompt}npm run server`, '  listening on :3000', ''],
    'l-build': [`${shellPrompt}npm run build -- --watch`, `${c.dim}  watching for changes…${c.off}`, ''],
    'l-api': [`${c.cyan}~/projects/api-server${c.off} ${c.green}$${c.off} git status`, 'On branch main', 'nothing to commit, working tree clean', '']
  },
  claude: null, changes: 0, diff: false, palette: false, settings: false, done: []
});

// `keys` formats a binding for the platform (showKeys); passed in so this file stays free of DOM code.
// Copy introduces the app's features; `keys` on a step are shortcut chips (raw bindings, formatted by the coach), a task's `hint` says how.
export const steps = (keys: (binding: string) => string): Step[] => [
  { id: 'welcome', title: '무너에이드', body: ['**AI 에이전트**에게 일을 맡기고, 결과를 한 화면에서 확인하는 작업 공간이에요.'], tasks: [] },
  { id: 'projects', title: '프로젝트를 한 화면에', target: '.tour .folders', keys: [['프로젝트 이동', 'mod+alt+1'], ['탭 이동', 'alt+1']],
    body: ['열어 둔 **프로젝트와 탭**이 왼쪽에 모여요.', '다른 프로젝트로 옮겨도 에이전트는 **멈추지 않아요**.'],
    tasks: [{ flag: 'projectVisit', label: 'api-server 프로젝트 열어 보기', hint: '사이드바에서 클릭', target: '.tour [data-project="api-server"] .folder-head' }, { flag: 'projectBack', label: 'my-app 으로 돌아오기', hint: `클릭 또는 ${keys('mod+alt+1')}`, target: '.tour [data-project="my-app"] .folder-head' }] },
  // Once a chat is open it plays scripted conversations by itself (chat-demo.ts): the step is watching what Chat mode looks like at work.
  { id: 'chat', title: 'Chat 모드, ADE만의 강점', target: '.tour .app:not([hidden]) .tab-page:not([hidden]) .chat-pane', keys: [['새 탭', 'mod+shift+t']],
    body: ['{chat} 에이전트의 일을 **읽기 쉬운 대화**로 보여 줘요.', '코드 변경은 **diff**로, 명령과 결과는 **접히는 카드**로 정리돼요.', '**Interactive UI**: 차트, 표, 선택지가 답에 나오고, **눌러서** 바로 답해요.', '승인과 질문도 **버튼 한 번**이면 끝나요.'],
    after: '자동으로 흘러가는 대화를 둘러보고 ‘다음’을 누르세요.',
    tasks: [{ flag: 'newTab', label: '새 탭 열기', hint: `‘새 탭’ 버튼 또는 ${keys('mod+shift+t')}`, target: '.tour .app:not([hidden]) .new-tab' },
      { flag: 'chat', label: 'Chat 모드로 에이전트 열기', hint: '어떤 AI 에이전트든', target: '.tour .app:not([hidden]) .tab-page:not([hidden]) .empty-tab .launchers button:not(:first-child)' }] },
  { id: 'cli', title: 'CLI도 언제든', target: '.tour .app:not([hidden]) .tab-page:not([hidden]) .chat-pane',
    body: ['{chat} 대화 화면과 {cli} 터미널을 **같은 대화**로 오가요.', '익숙한 **CLI 화면**이 필요할 때 바로 전환하세요.'],
    tasks: [{ flag: 'toCli', label: 'CLI로 전환해 보기', hint: 'Chat 위쪽의 터미널 버튼', target: '.tour .app:not([hidden]) .tab-page:not([hidden]) .chat-pane .pane-actions [aria-label^="터미널로 전환"]' }] },
  { id: 'alert', title: '부르면 바로 알 수 있어요', target: '.tour .folder.active .folder-tabs',
    body: ['에이전트가 **승인을 기다리면** 사이드바에 {alert}', '**작업을 마치면** {done}', '소리/OS 알림도 오고, 누르면 **그 자리로 이동**해요.'],
    tasks: [{ flag: 'away', label: '다른 탭으로 가서 기다리기', hint: 'web 탭 클릭', target: '.tour [data-tab="web"]' }, { flag: 'back', label: '{alert} 가 뜬 에이전트 탭으로 돌아가기', target: '.tour .folder-tabs [data-agent-state="attention"]' }, { flag: 'answer', label: '요청 승인하기', hint: 'Enter, 아무거나 입력해도 돼요', target: '.tour .app:not([hidden]) .tab-page:not([hidden]) .terminal-pane[data-agent]' }] },
  { id: 'diff', title: 'Git 그래프로 기록 확인', target: '.tour .app:not([hidden]) .tabbar [aria-label="Git 커밋 그래프"]', keys: [['Git 커밋 그래프', 'mod+shift+g']],
    body: ['아직 커밋하지 않은 줄 수가 **Git 버튼**에 {diff} 로 보여요.', '열면 아래에서 **커밋 그래프**가 올라와요. 우클릭으로 **체크아웃, 머지, 리베이스, 체리픽**을 바로 해요.'],
    tasks: [{ flag: 'diffOpen', label: 'Git 그래프 열기', hint: `상단 Git 버튼 또는 ${keys('mod+shift+g')}` }, { flag: 'diffClose', label: '다시 닫기', hint: '같은 버튼이나 패널의 X' }] },
  { id: 'split', title: '한 탭에 여러 칸', target: '.tour .app:not([hidden]) .tab-page:not([hidden])', keys: [['좌우 분할', 'ctrl+d'], ['상하 분할', 'ctrl+shift+d'], ['한 칸 최대화', 'mod+shift+enter']],
    body: ['칸을 나눠 **서버 로그와 에이전트**를 한 화면에 두세요.', '새 칸에서도 **Chat이나 CLI**를 골라 띄워요.'],
    tasks: [{ flag: 'splitRow', label: '좌우로 나누기', hint: `터미널 안에서 ${keys('ctrl+d')} 또는 칸 위쪽 버튼`, target: '.tour .app:not([hidden]) .tab-page:not([hidden]) .focused .pane-actions [aria-label="분할"]' }, { flag: 'fill', label: '새 칸에 아무거나 띄우기', target: '.tour .app:not([hidden]) .launcher-pane .launchers button' }] },
  { id: 'palette', title: '모든 기능은 명령 팔레트에', target: '.tour .app:not([hidden]) .palette-button', keys: [['명령 팔레트', 'mod+shift+p']],
    body: ['모든 기능을 **이름으로 찾아** 바로 실행해요.', '옆에 적힌 **단축키**도 함께 익혀 보세요.'],
    tasks: [{ flag: 'palette', label: '명령 팔레트 열기', hint: '상단 검색 칸 또는 단축키' }] },
  { id: 'finish', title: '준비가 끝났어요', body: ['이제 **내 프로젝트**를 열고 시작해 보세요.', '처음 쓰는 버튼은 그때 **한 번씩** 짧게 알려 드려요.', '둘러보기는 사이드바 아래 **책 버튼**으로 다시 볼 수 있어요.'], tasks: [] }
];

// Typing loosely is fine: a request or follow-up can be left empty (an example is sent), any answer approves, and a command typed with the Korean
// 2-set layout still on (치며ㅇㄷ) reads as the Latin keys pressed (claude).
const sampleRequest = '포트를 환경 변수로 바꿔 줘', sampleFollowUp = '테스트도 추가해 줘';
export const agentCommand = (command: string): Agent | '' => /^claude( code)?$/.test(command) ? 'claude' : command === 'codex' ? 'codex' : /^cursor(-agent)?$/.test(command) ? 'cursor' : '';
const initials = 'rRseEfaqQtTdwWczxvg', medials = 'k o i O j p u P h hk ho hl y n nj np nl b m ml l'.split(' ');
const finals = ' r R rt s sw sg e f fr fa fq ft fx fv fg a q qt t T d w c z x v g'.split(' ');
const jamo = 'r R rt s sw sg e E f fr fa fq ft fx fv fg a q Q qt t T d w W c z x v g'.split(' ').concat(medials); // ㄱ (U+3131) … ㅣ (U+3163)
export const latin = (text: string) => [...text].map(ch => {
  const code = ch.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) { const n = code - 0xac00; return initials[Math.floor(n / 588)] + medials[Math.floor(n % 588 / 28)] + finals[n % 28].trim(); }
  return code >= 0x3131 && code <= 0x3163 ? jamo[code - 0x3131] : ch;
}).join('');

export const stepDone = (step: Step, tour: Tour) => step.tasks.every(task => tour.done.includes(task.flag));
export const project = (tour: Tour) => tour.projects.find(item => item.id === tour.current) ?? tour.projects[0];
export const activeTab = (tour: Tour) => { const p = project(tour); return p.tabs.find(item => item.id === p.active) ?? p.tabs[0]; };
export const claudeTab = (tour: Tour) => tour.claude ? tour.projects.flatMap(p => p.tabs).find(item => findLeaf(item.pane, tour.claude!.leaf)) : undefined;

// Goals count however and whenever they were reached (click, key, menu or palette, even before their step), so nobody has to redo
// something they already tried. The task labels name the keys as a hint.
export function reduce(tour: Tour, action: Action, now = 0): Tour {
  // No condition = earned. A condition that evaluates to undefined (no agent yet) is not earned: a `when = true` default turned it into true.
  const earn = (next: Tour, flag: string, ...when: unknown[]) => (!when.length || when[0]) && !next.done.includes(flag) ? { ...next, done: [...next.done, flag] } : next;
  const p = project(tour), at = p.tabs.findIndex(item => item.id === p.active), current = p.tabs[at];
  const setProject = (next: Tour, change: Partial<TourProject>, id = next.current) => ({ ...next, projects: next.projects.map(item => item.id === id ? { ...item, ...change } : item) });
  const setTabs = (next: Tour, tabs: TourTab[]) => setProject(next, { tabs });
  // Moving between tabs: focus goes to the tab's first pane, and the Claude alert flow notices leaving and coming back.
  const show = (next: Tour): Tour => {
    const shown = activeTab(next), mine = claudeTab(next);
    let result: Tour = { ...next, focus: leafList(shown.pane)[0]?.id ?? '', zoom: '' };
    if (mine && shown.id === mine.id && result.claude?.state === 'done') result = { ...result, claude: { ...result.claude, state: 'idle' } };
    const sameProject = next.current === tour.current, index = project(next).tabs.findIndex(item => item.id === shown.id), count = p.tabs.length;
    result = earn(result, 'projectVisit', next.current === 'api-server' && tour.current !== 'api-server');
    result = earn(result, 'projectBack', next.current === 'my-app' && tour.current !== 'my-app');
    result = earn(result, 'tabServer', shown.id === 'server');
    result = earn(result, 'jump', sameProject && index === 0 && at !== 0);
    result = earn(result, 'cycle', sameProject && count > 1 && (Math.abs(index - at) === 1 || Math.abs(index - at) === count - 1));
    result = earn(result, 'away', mine && shown.id !== mine.id);
    return earn(result, 'back', mine && shown.id === mine.id && tour.claude?.state === 'asking');
  };
  const goTab = (index: number) => show(setProject(tour, { active: p.tabs[index].id }));
  const goProject = (id: string) => show({ ...tour, current: id });
  switch (action.type) {
    case 'project': return tour.projects.some(item => item.id === action.id) ? goProject(action.id) : tour;
    case 'projectJump': { const target = tour.projects[action.index === 8 ? tour.projects.length - 1 : action.index]; return target ? reduce(tour, { type: 'project', id: target.id }, now) : tour; }
    case 'projectCycle': { const index = tour.projects.findIndex(item => item.id === tour.current); return reduce(tour, { type: 'project', id: tour.projects[(index + action.step + tour.projects.length) % tour.projects.length].id }, now); }
    case 'tab': { const index = p.tabs.findIndex(item => item.id === action.id); return index < 0 ? tour : goTab(index); }
    case 'jump': { const index = action.index === 8 ? p.tabs.length - 1 : action.index; return index < p.tabs.length ? goTab(index) : tour; }
    case 'cycle': return p.tabs.length > 1 ? goTab((at + action.step + p.tabs.length) % p.tabs.length) : tour;
    case 'move': {
      const from = p.tabs.findIndex(item => item.id === action.id), to = Math.max(0, Math.min(p.tabs.length - 1, action.to));
      if (from < 0 || from === to) return tour;
      const tabs = [...p.tabs], [moved] = tabs.splice(from, 1); tabs.splice(to, 0, moved);
      return earn(setTabs(tour, tabs), 'reorder');
    }
    // Dropping a tab on the middle of another puts both side by side in the target, as the sidebar does.
    case 'merge': {
      const source = p.tabs.find(item => item.id === action.id), target = p.tabs.find(item => item.id === action.into);
      if (!source?.pane || !target?.pane || source === target || !closable(tour, source.id)) return tour;
      const tabs = p.tabs.filter(item => item !== source).map(item => item === target ? { ...item, pane: beside(target.pane!, source.pane!) } : item);
      return earn(show(setProject(tour, { tabs, active: target.id })), 'reorder');
    }
    case 'closeTab': {
      if (!closable(tour, action.id)) return tour;
      const index = p.tabs.findIndex(item => item.id === action.id), tabs = p.tabs.filter(item => item.id !== action.id);
      return show(setProject(tour, { tabs, active: p.active === action.id ? tabs[Math.min(index, tabs.length - 1)].id : p.active }));
    }
    case 'closePane': {
      if (!closable(tour, action.id)) return tour;
      const owner = p.tabs.find(item => findLeaf(item.pane, action.id)); if (!owner) return tour;
      const pane = remove(owner.pane!, action.id);
      if (!pane) return reduce(tour, { type: 'closeTab', id: owner.id }, now);
      return { ...setTabs(tour, p.tabs.map(item => item === owner ? { ...item, pane } : item)), focus: tour.focus === action.id ? leafList(pane)[0].id : tour.focus, zoom: '' };
    }
    case 'newTab': { const id = `t${tour.seq + 1}`; return earn({ ...setProject(tour, { tabs: [...p.tabs, tab(id, '새 탭')], active: id }), seq: tour.seq + 1, focus: '', zoom: '' }, 'newTab'); }
    case 'launch': {
      if (!action.target) { const opened = reduce(tour, { type: 'newTab' }, now); return reduce(opened, { type: 'launch', target: activeTab(opened).id, agent: action.agent, chat: action.chat }, now); }
      const id = `l${tour.seq + 1}`, label = action.agent ? agentLabels[action.agent] : 'my-app', chat = Boolean(action.chat && action.agent);
      const page = p.tabs.find(item => item.id === action.target && !item.pane);
      const owner = page ?? p.tabs.find(item => findLeaf(item.pane, action.target)?.kind === 'launcher');
      if (!owner) return tour;
      const leaf: Leaf = { id, kind: chat ? 'chat' : 'terminal', ...(action.agent && { agent: action.agent }) };
      const pane = page ? leaf : mapLeaf(owner.pane!, action.target, () => leaf);
      let next: Tour = { ...setTabs(tour, p.tabs.map(item => item.id === owner.id ? { ...item, pane, label: page ? label : item.label } : item)), seq: tour.seq + 1, focus: id,
        labels: { ...tour.labels, [id]: label }, lines: { ...tour.lines, [id]: action.agent && !chat ? banner[action.agent] : [] } };
      if (action.agent) next = { ...next, agents: { ...next.agents, [id]: action.agent } };
      // The scripted agent (questions, follow-ups) is the first agent CLI; a chat becomes one only once switched to CLI.
      if (action.agent && !chat && !tour.claude) next = { ...next, claude: { leaf: id, state: 'idle', queue: [], asked: false, at: now } };
      return earn(earn(earn(next, 'claude', action.agent && !chat), 'chat', chat), 'fill', !page);
    }
    // As the chat header's terminal button does: the same pane continues as the agent's CLI.
    case 'toCli': {
      const owner = p.tabs.find(item => findLeaf(item.pane, action.id)?.kind === 'chat'), agent = tour.agents[action.id];
      if (!owner || !agent) return tour;
      const next: Tour = { ...setTabs(tour, p.tabs.map(item => item === owner ? { ...item, pane: mapLeaf(item.pane!, action.id, leaf => ({ ...leaf, kind: 'terminal' })) } : item)), focus: action.id, zoom: '',
        lines: { ...tour.lines, [action.id]: banner[agent] }, claude: tour.claude ?? { leaf: action.id, state: 'idle', queue: [], asked: false, at: now } };
      return earn(next, 'toCli');
    }
    case 'split': {
      if (!current.pane || !findLeaf(current.pane, tour.focus)) return tour;
      const id = `l${tour.seq + 1}`;
      return earn({ ...setTabs(tour, p.tabs.map(item => item.id === current.id ? { ...item, pane: split(item.pane!, tour.focus, { id, kind: 'launcher' }, action.dir) } : item)), seq: tour.seq + 1, focus: id, zoom: '', labels: { ...tour.labels, [id]: '새 창' } },
        action.dir === 'row' ? 'splitRow' : 'splitColumn');
    }
    case 'pick': return findLeaf(current.pane, action.id) ? earn({ ...tour, focus: action.id }, 'focus', action.id !== tour.focus) : tour;
    case 'focusBy': {
      const ids = leafList(current.pane).map(leaf => leaf.id);
      return ids.length > 1 ? earn({ ...tour, focus: ids[(Math.max(0, ids.indexOf(tour.focus)) + action.step + ids.length) % ids.length], zoom: '' }, 'focus') : tour;
    }
    case 'zoom': return tour.focus ? earn({ ...tour, zoom: tour.zoom ? '' : tour.focus }, 'zoom', !tour.zoom) : tour;
    case 'layout': return { ...setTabs(tour, p.tabs.map(item => item.id === action.tab ? { ...item, pane: action.pane } : item)) };
    case 'submit': {
      const text = action.text.trim(), agent = tour.agents[action.leaf], say = (...lines: string[]) => ({ ...tour.lines, [action.leaf]: [...(tour.lines[action.leaf] ?? []), ...lines] });
      if (!agent) {
        // Typing the CLI name turns this shell into that agent's terminal, as the real app detects it.
        const command = latin(text).toLowerCase(), agent = agentCommand(command);
        if (agent) {
          const next: Tour = { ...tour, agents: { ...tour.agents, [action.leaf]: agent }, labels: { ...tour.labels, [action.leaf]: agentLabels[agent] }, lines: say(`${shellPrompt}${command}`, ...banner[agent]),
            claude: !tour.claude ? { leaf: action.leaf, state: 'idle', queue: [], asked: false, at: now } : tour.claude };
          return earn(next, 'claude');
        }
        return { ...tour, lines: say(`${shellPrompt}${action.text}`, ...(text ? [`${c.dim}(둘러보기에서는 명령이 실행되지 않아요)${c.off}`] : [])) };
      }
      const claude = tour.claude;
      if (!claude || claude.leaf !== action.leaf) return { ...tour, lines: say(...looks[agent].say(text), `${c.dim}  (둘러보기 화면이에요)${c.off}`) };
      if (claude.state === 'asking') {
        return earn({ ...tour, changes: 1, claude: { ...claude, state: 'done' }, lines: say(...looks[agent].edited, looks[agent].reply('포트를 환경 변수에서 읽도록 바꿨습니다.'), '') }, 'answer');
      }
      if (claude.state === 'working') return reduce(tour, { type: 'queue', text }, now);
      const request = text || sampleRequest;
      return earn({ ...tour, claude: { ...claude, state: 'working', at: now }, lines: say(...looks[agent].say(request)) }, 'ask');
    }
    case 'queue': return tour.claude?.state === 'working' ? earn({ ...tour, claude: { ...tour.claude, queue: [...tour.claude.queue, action.text.trim() || sampleFollowUp] } }, 'queue') : tour;
    case 'unqueue': return tour.claude ? { ...tour, claude: { ...tour.claude, queue: tour.claude.queue.filter((_, index) => index !== action.index) } } : tour;
    case 'workDone': {
      const claude = tour.claude; if (claude?.state !== 'working') return tour;
      const lines = [...tour.lines[claude.leaf], looks[tour.agents[claude.leaf] ?? 'claude'].reply('요청을 처리했습니다.'), ''];
      if (claude.queue.length) return { ...tour, claude: { ...claude, queue: claude.queue.slice(1), at: now }, lines: { ...tour.lines, [claude.leaf]: [...lines, ...looks[tour.agents[claude.leaf] ?? 'claude'].say(claude.queue[0])] } };
      const watching = activeTab(tour).id === claudeTab(tour)?.id;
      return { ...tour, claude: { ...claude, state: watching ? 'idle' : 'done', at: now }, lines: { ...tour.lines, [claude.leaf]: lines } };
    }
    case 'ask': {
      // Only while the user looks elsewhere: the point is to find the ⚠ in the sidebar.
      const claude = tour.claude; if (!claude || claude.asked || claude.state === 'working' || activeTab(tour).id === claudeTab(tour)?.id) return tour;
      return { ...tour, claude: { ...claude, state: 'asking', asked: true }, lines: { ...tour.lines, [claude.leaf]: [...tour.lines[claude.leaf], ...looks[tour.agents[claude.leaf] ?? 'claude'].ask] } };
    }
    case 'diff': return earn(earn({ ...tour, diff: !tour.diff }, 'diffOpen', !tour.diff), 'diffClose', tour.diff);
    case 'palette': return earn({ ...tour, palette: action.open }, 'palette', action.open);
    case 'command': return earn(tour, 'command');
    case 'settings': return earn(earn({ ...tour, settings: action.open }, 'settingsOpen', action.open), 'settingsClose', !action.open && tour.settings);
  }
}
