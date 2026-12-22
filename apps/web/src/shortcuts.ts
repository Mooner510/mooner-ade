import { createContext, useContext } from 'react';
import { comboOf, showCombo } from './chat-model';

// The user's app-key overrides, provided once at the root so a button anywhere can show its shortcut without the settings being passed down to it.
export const AppKeysContext = createContext<Record<string, string> | undefined>(undefined);
export const useActionKeys = (action?: string) => { const overrides = useContext(AppKeysContext); return action ? showAppKey(overrides, action) : undefined; };

// keys: the default (Windows and Linux); mac: the macOS default when it differs (the platform's own habit: ⌘T, ⌘W, ⌘D, ⌘1…9, ⌘⇧]/[), always `meta+`, never `mod+`,
// because `mod` matches Ctrl too and Ctrl+D/W/T belong to the shell. '' = no default on that platform:
// the command is in the palette and the user can give it a key in Settings › 단축키.
// term: the key reaches the app even when a plain Ctrl combo is typed in a terminal.
type AppKeyDef = { id: string; group: string; label: string; keys: string; mac?: string; term?: boolean };
export const appKeyDefs: AppKeyDef[] = [
  { id: 'newTab', group: '탭', label: '새 탭', keys: 'mod+shift+t', mac: 'meta+t' },
  { id: 'launcher', group: '탭', label: '새 탭에서 실행…', keys: '' },
  { id: 'closeTab', group: '탭', label: '탭 닫기 (분할이면 포커스된 pane만)', keys: 'mod+shift+w', mac: 'meta+w' },
  { id: 'nextTab', group: '탭', label: '다음 탭', keys: '', mac: 'meta+shift+]' },
  { id: 'prevTab', group: '탭', label: '이전 탭', keys: '', mac: 'meta+shift+[' },
  { id: 'nextTab2', group: '탭', label: '다음 탭 (Page Down)', keys: 'ctrl+pagedown', mac: '', term: true },
  { id: 'prevTab2', group: '탭', label: '이전 탭 (Page Up)', keys: 'ctrl+pageup', mac: '', term: true },
  { id: 'sendEof', group: '분할/Pane', label: '터미널에 ^D(EOF) 보내기', keys: '' },
  { id: 'closePane', group: '분할/Pane', label: '포커스된 pane 닫기', keys: '' },
  { id: 'zoom', group: '분할/Pane', label: 'Pane 최대화 전환', keys: 'mod+shift+enter' },
  { id: 'focusNext', group: '분할/Pane', label: '다음 pane으로 이동', keys: 'alt+shift+]' },
  { id: 'focusPrev', group: '분할/Pane', label: '이전 pane으로 이동', keys: 'alt+shift+[' },
  { id: 'gitLog', group: '화면/도구', label: 'Git 로그(커밋 그래프) 전환', keys: 'mod+shift+g' },
  { id: 'palette', group: '화면/도구', label: '명령 팔레트', keys: 'mod+shift+p' },
  { id: 'palette2', group: '화면/도구', label: '명령 팔레트(F1)', keys: 'f1' },
  // Ids are camelCase like the rest: the server's appKeys validation only accepts [a-zA-Z][a-zA-Z0-9]*.
  { id: 'feedback', group: '화면/도구', label: '피드백 요청', keys: '' },
  { id: 'feedbackCapture', group: '화면/도구', label: '피드백 화면 캡쳐', keys: '' },
  // Cursor's "add selection to chat" key. Takes Monaco's Ctrl+Shift+L (select all occurrences; Ctrl+F2 still does it) and, in a terminal, the
  // same ^L as Ctrl+L (left to the shell); nothing else in the app, Windows or macOS uses it.
  { id: 'sendToChat', group: '화면/도구', label: '선택 영역을 채팅으로 보내기', keys: 'mod+shift+l' },
  // No default key: the palette's "채팅 worktree 관리…"; a key can be set in Settings.
  { id: 'chatWorktrees', group: '화면/도구', label: '채팅 worktree 관리', keys: '' },
  { id: 'addProject', group: '프로젝트', label: '프로젝트 열기…', keys: 'mod+alt+o' },
  // No default key: the palette's "새 작업 보내기…"; a key can be set in Settings.
  { id: 'sendTask', group: '프로젝트', label: '새 작업 보내기', keys: '' },
  { id: 'toggleProjects', group: '화면/도구', label: '프로젝트 사이드바 접기/펼치기', keys: 'mod+alt+b', mac: 'meta+b' },
  { id: 'settings', group: '화면/도구', label: '설정 열기', keys: 'mod+,' },
  { id: 'closeProject', group: '프로젝트', label: '프로젝트 닫기', keys: 'mod+alt+w' },
  { id: 'nextProject', group: '프로젝트', label: '다음 프로젝트', keys: 'mod+alt+]' },
  { id: 'prevProject', group: '프로젝트', label: '이전 프로젝트', keys: 'mod+alt+[' },
  // Ctrl+D is the shell's EOF, so no terminal splits with it: ⌘D / ⇧⌘D on a Mac (iTerm2, Warp, Ghostty), Ctrl+Shift+D / E elsewhere (Warp).
  { id: 'splitRight', group: '분할/Pane', label: '좌우 분할', keys: 'ctrl+shift+d', mac: 'meta+d' },
  { id: 'splitDown', group: '분할/Pane', label: '상하 분할', keys: 'ctrl+shift+e', mac: 'meta+shift+d' },
  // The ninth key goes to the last tab/project (like browsers), whatever the count; the id stays `tab9`/`project9` so saved overrides keep working.
  // Projects take ⌘1…9 on a Mac (Conductor, Codex app); the Ctrl+Alt+1…9 of Windows is Windows Terminal's own tab key.
  ...Array.from({ length: 9 }, (_, i): AppKeyDef => ({ id: `tab${i + 1}`, group: '탭', label: i === 8 ? '마지막 탭으로 이동' : `${i + 1}번 탭으로 이동`, keys: `alt+${i + 1}` })),
  ...Array.from({ length: 9 }, (_, i): AppKeyDef => ({ id: `project${i + 1}`, group: '프로젝트', label: i === 8 ? '마지막 프로젝트로 이동' : `${i + 1}번 프로젝트로 이동`, keys: `mod+alt+${i + 1}`, mac: `meta+${i + 1}` })),
  ...workspaceKeyDefs(),
];
// Moving around without the mouse (docs/LOCAL_IDE.md, 단축키). Alt+0 sits next to the Alt+1…9 tab keys, mod+Alt+./, next to the mod+Alt+]/[ project keys
// (they cross projects). The pane number keys have no default (the palette's `#` finds a pane). Ctrl+Tab only acts while an editor group has the focus (Workspace `when`).
// keys: '' = no default: the command is in the palette and the user can give it a key in Settings › 단축키.
function workspaceKeyDefs(): AppKeyDef[] {
  const none = (id: string, group: string, label: string): AppKeyDef => ({ id, group, label, keys: '' });
  return [
    // Plain Space, only while nothing has the focus and the focused pane is a chat (Workspace `when`); from anywhere else it is the palette's command.
    { id: 'focusChat', group: '이동', label: '채팅 입력창으로 돌아가기', keys: 'space' },
    { id: 'focusSidebar', group: '이동', label: '사이드바의 현재 탭으로 이동', keys: 'alt+0' },
    { id: 'nextAttention', group: '이동', label: '다음 확인 필요 탭/pane', keys: 'mod+alt+.' },
    { id: 'prevAttention', group: '이동', label: '이전 확인 필요 탭/pane', keys: 'mod+alt+,' },
    ...Array.from({ length: 9 }, (_, i): AppKeyDef => ({ id: `pane${i + 1}`, group: '이동', label: i === 8 ? '이 탭의 마지막 pane으로 이동' : `이 탭의 ${i + 1}번 pane으로 이동`, keys: '' })),
    { id: 'nextEditorTab', group: '이동', label: '편집기의 다음 파일 탭', keys: 'ctrl+tab' },
    { id: 'prevEditorTab', group: '이동', label: '편집기의 이전 파일 탭', keys: 'ctrl+shift+tab' },
    { id: 'keyGuide', group: '화면/도구', label: '단축키 한눈에 보기', keys: 'mod+/' },
    none('openFile', '화면/도구', '파일 열기…'),
    none('toggleTree', '화면/도구', '파일 트리 열기/닫기'),
    none('errors', '화면/도구', '오류 패널 열기/닫기'),
    none('usage', '화면/도구', '사용 기록 보기'),
    none('changelog', '화면/도구', '변경 내역 보기'),
    none('plugins', '화면/도구', '플러그인 설정 열기'),
    none('theme', '화면/도구', '색 테마 전환'),
    none('tutorial', '화면/도구', '둘러보기 다시 보기'),
    none('branch', '화면/도구', '브랜치 전환…'),
    none('renameTab', '탭', '탭 이름 바꾸기…'),
    none('moveTabUp', '탭', '탭을 위로 이동'),
    none('moveTabDown', '탭', '탭을 아래로 이동'),
    none('mergeTab', '탭', '현재 탭을 다른 탭에 합치기…'),
    ...['claude', 'codex'].flatMap(agent => [none(`new${agent}`, '탭', `새 탭에서 ${agent[0].toUpperCase()}${agent.slice(1)} 실행`), none(`split${agent}`, '분할/Pane', `오른쪽 pane에서 ${agent[0].toUpperCase()}${agent.slice(1)} 실행`)]),
    none('detachPane', '분할/Pane', '포커스된 pane을 새 탭으로 분리'),
    none('movePaneTo', '분할/Pane', '포커스된 pane을 다른 탭으로 옮기기…'),
    none('swapPane', '분할/Pane', '포커스된 pane을 다음 pane과 맞바꾸기'),
    none('preset', '분할/Pane', '현재 탭을 터미널 2 × 3 그리드로'),
    none('equalize', '분할/Pane', 'Pane 크기 균등화'),
  ];
}
// Does this key belong to ADE (true) or the shell (false) while a terminal has focus? An explicit termKeys choice wins; otherwise only
// plain Ctrl+key is left to the shell, unless the key is a default that must work there or the user rebound it themselves.
export function appKeyInTerminal(settings: { appKeys?: Record<string, string>; termKeys?: Record<string, boolean> } | undefined, id: string, event: { metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): boolean {
  const chosen = settings?.termKeys?.[id];
  if (chosen !== undefined) return chosen;
  return event.metaKey || (event.ctrlKey && event.shiftKey) || event.altKey || !!settings?.appKeys?.[id] || !!appKeyDefs.find(def => def.id === id)?.term;
}
// Where a key was typed, for keyBelongsToField: inside a Monaco editor, in a plain text field (chat box, input), or anywhere else.
export type KeyPlace = 'editor' | 'text' | 'other';
export function keyPlace(target: EventTarget | null): KeyPlace {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return 'other';
  if (target.closest('.monaco-editor')) return 'editor';
  const textInput = target instanceof HTMLInputElement && !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(target.type);
  return target instanceof HTMLTextAreaElement || textInput || (target instanceof HTMLElement && target.isContentEditable) ? 'text' : 'other';
}
// Does a plain Ctrl+letter (no Shift, Alt or ⌘) stay with the field instead of running an app key? In the editor it is Monaco's own key
// (Ctrl+D adds the next match to the selection). On macOS every text field uses it for Cocoa editing (Ctrl+D deletes forward, Ctrl+A/E
// line start/end), and the app's mod there is ⌘, so only Ctrl-bound keys are given up. Elsewhere, Windows' chat box included, the app keeps it.
export function keyBelongsToField(event: { code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }, place: KeyPlace, mac: boolean): boolean {
  // The split key on a Mac is ⌘D, which is also Monaco's "add next match": inside the editor it stays Monaco's.
  if (mac && place === 'editor' && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.code === 'KeyD') return true;
  if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !/^Key[A-Z]$/.test(event.code)) return false;
  return place === 'editor' || (place === 'text' && mac);
}
// The same decision for the settings list, which has no event: a combo that is just Ctrl+key is the shell's by default.
export function appKeyInTerminalByDefault(settings: { appKeys?: Record<string, string> } | undefined, id: string): boolean {
  const mac = onMac();
  const combo = normalizeCombo(appKey(settings?.appKeys, id) ?? '').replace('mod+', mac ? 'meta+' : 'ctrl+');
  return !/^ctrl\+[^+]+$/.test(combo) || !!settings?.appKeys?.[id] || !!appKeyDefs.find(def => def.id === id)?.term;
}
const onMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

// ---- Keymaps (설정 › 단축키 › 키맵): the app's own keys, or the habits of VS Code or IntelliJ IDEA ----
// A preset lists only the commands that IDE has a single key for (no chords like VS Code's Ctrl+K Ctrl+\, no IntelliJ Shift Shift); every other command keeps the app's default.
// `keys` is for Windows and Linux, `mac` for macOS, a missing side keeps the app's default. Where a preset takes a key the app gave to another command, that command moves too
// (never to '': an empty override means "the default"), so no two commands ever share a key. mac values are `meta+`/`ctrl+`, never `mod+` (which also matches Ctrl).
export type Keymap = 'ade' | 'vscode' | 'intellij';
export const keymaps: { id: Keymap; label: string; hint: string }[] = [
  { id: 'ade', label: 'ADE 기본', hint: '터미널과 브라우저의 관습을 따릅니다 (맥은 ⌘T, ⌘W, ⌘D, 윈도우는 Ctrl+Shift 계열).' },
  { id: 'vscode', label: 'VS Code', hint: '새 터미널, 탭 닫기, 파일 열기(Ctrl/⌘+P), 사이드바, 편집기 분할 등을 VS Code 기본 키로 바꿉니다.' },
  { id: 'intellij', label: 'IntelliJ IDEA', hint: '액션 찾기(Ctrl/⌘+Shift+A), 설정, 도구창 키, 파일 이동 등을 IntelliJ 기본 키로 바꿉니다.' },
];
type PresetKey = { keys?: string; mac?: string };
const numbered = (prefix: string, count: number, keys?: (n: number) => string, mac?: (n: number) => string): [string, PresetKey][] =>
  Array.from({ length: count }, (_, i): [string, PresetKey] => [`${prefix}${i + 1}`, { ...(keys && { keys: keys(i + 1) }), ...(mac && { mac: mac(i + 1) }) }]);
const presets: Record<Exclude<Keymap, 'ade'>, Record<string, PresetKey>> = {
  vscode: Object.fromEntries([
    ['newTab', { keys: 'ctrl+shift+backquote', mac: 'ctrl+shift+backquote' }], // new terminal
    ['closeTab', { keys: 'ctrl+w' }],
    ['toggleProjects', { keys: 'ctrl+b' }],
    ['splitRight', { keys: 'ctrl+backslash', mac: 'meta+backslash' }],
    ['splitDown', { keys: 'ctrl+shift+d' }], // VS Code's own split-down is a chord; Ctrl+Shift+E is its explorer
    ['gitLog', { mac: 'ctrl+shift+g' }], // source control
    ['focusChat', { keys: 'ctrl+alt+i', mac: 'ctrl+meta+i' }], // Open Chat
    ['focusSidebar', { keys: 'ctrl+0', mac: 'meta+0' }],
    ['openFile', { keys: 'ctrl+p', mac: 'meta+p' }], // Quick Open
    ['toggleTree', { keys: 'ctrl+shift+e', mac: 'meta+shift+e' }], // Explorer
    ...numbered('tab', 9, undefined, n => `ctrl+${n}`), // mac only: ⌃1…9 (Alt+1…9 elsewhere is already the app's)
    ...numbered('pane', 8, n => `ctrl+${n}`, n => `meta+${n}`), // editor group N
    ...numbered('project', 9, undefined, n => `meta+alt+${n}`), // ⌘1…8 is the editor group, so projects take ⌘⌥
  ]),
  intellij: Object.fromEntries([
    ['palette', { keys: 'ctrl+shift+a', mac: 'meta+shift+a' }], // Find Action
    ['settings', { keys: 'ctrl+alt+s' }],
    ['closeTab', { keys: 'ctrl+f4' }],
    ['nextTab', { keys: 'alt+arrowright' }], ['prevTab', { keys: 'alt+arrowleft' }],
    ['toggleProjects', { keys: 'alt+1', mac: 'meta+1' }], // Project tool window
    ['gitLog', { keys: 'alt+9', mac: 'meta+9' }], // Git tool window
    ['openFile', { keys: 'ctrl+shift+n', mac: 'meta+shift+o' }], // Go to File
    ...numbered('tab', 9, n => `ctrl+${n}`), // Alt+1…9 are tool windows
    ...numbered('project', 9, undefined, n => `meta+alt+${n}`), // ⌘1…9 are tool windows
  ]),
};
const presetKey = (keymap: Keymap | undefined, id: string, mac: boolean) => keymap && keymap !== 'ade' ? presets[keymap]?.[id]?.[mac ? 'mac' : 'keys'] : undefined;
/** The default combo of a command on this platform and keymap ('' = none): the keymap's own key, else `mac` where the macOS habit differs, else `keys`. */
export const defaultKeys = (def: { id?: string; keys: string; mac?: string }, mac = onMac(), keymap?: Keymap) =>
  (def.id ? presetKey(keymap, def.id, mac) : undefined) ?? (mac && def.mac !== undefined ? def.mac : def.keys);
export const appKey = (overrides: Record<string, string> | undefined, id: string, mac = onMac()) => {
  const def = appKeyDefs.find(item => item.id === id);
  return overrides?.[id] || (def ? defaultKeys(def, mac) : undefined);
};
const merged = new WeakMap<object, Partial<Record<Keymap, Record<string, string>>>>();
/** The user's key choices on top of the chosen keymap: what every `appKey`/`showAppKey` caller should be given instead of `settings.appKeys`. Same object while nothing changes. */
export function appKeysOf(settings: { appKeys?: Record<string, string>; keymap?: Keymap }): Record<string, string> | undefined {
  const keymap = settings.keymap ?? 'ade';
  if (keymap === 'ade') return settings.appKeys;
  const own = settings.appKeys ?? NO_KEYS, cache = merged.get(own) ?? {};
  if (!cache[keymap]) {
    const mac = onMac();
    cache[keymap] = { ...Object.fromEntries(Object.keys(presets[keymap]).flatMap(id => { const key = presetKey(keymap, id, mac); return key === undefined ? [] : [[id, key]]; })), ...own };
    merged.set(own, cache);
  }
  return cache[keymap];
}
const NO_KEYS: Record<string, string> = {};
/** Every id a keymap preset binds, with its keys on both platforms (for tests and the key guide). */
export const keymapPreset = (keymap: Exclude<Keymap, 'ade'>) => presets[keymap];
/** "새 탭 종류 선택 (⌘⇧N)" or just the label when the command has no key. */
export const withKey = (label: string, keys: string | undefined) => keys ? `${label} (${keys})` : label;
const keyNames: Record<string, string> = { backquote: '`', backslash: '\\', comma: ',', period: '.', slash: '/', semicolon: ';', quote: "'", equal: '=', minus: '-', bracketleft: '[', bracketright: ']' };
export function normalizeCombo(combo: string): string {
  const parts = combo.toLowerCase().split('+'), key = parts.pop()!;
  return [...['meta', 'ctrl', 'mod', 'alt', 'shift'].filter(mod => parts.includes(mod)), keyNames[key] ?? key].join('+');
}
export function matches(keys: string, event: { code: string; key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): boolean {
  const actual = normalizeCombo(comboOf(event)), expected = normalizeCombo(keys);
  if (!actual || !expected) return false; // an unbound key ('') must not match a lone Ctrl/Shift/Alt/Meta press, whose combo is '' too
  return expected.includes('mod+') ? ['ctrl', 'meta'].some(mod => normalizeCombo(expected.replace('mod+', `${mod}+`)) === actual) : actual === expected;
}
export function combosOverlap(a: string, b: string): boolean {
  const expand = (value: string) => ['ctrl', 'meta'].map(mod => normalizeCombo(value.replace('mod+', `${mod}+`)));
  return expand(a).some(value => expand(b).includes(value));
}
export function tabCloseBypassKey(commands: readonly { id: string; keys?: string }[]): string | undefined {
  const keys = commands.find(command => command.id === 'closeTab')?.keys;
  if (!keys) return;
  // Keep the normal shortcut intact even when it already uses Shift.
  const modifiers = normalizeCombo(keys).split('+').slice(0, -1);
  const extra = ['shift', 'alt'].find(modifier => !modifiers.includes(modifier));
  if (!extra) return;
  const bypass = normalizeCombo(`${extra}+${keys}`);
  if (!commands.some(command => command.keys && combosOverlap(command.keys, bypass))) return bypass;
}
export function showAppKey(overrides: Record<string, string> | undefined, id: string, mac = onMac()): string {
  const combo = appKey(overrides, id, mac);
  if (!combo) return ''; // a command with no key (no default on this platform, none chosen)
  return showCombo(normalizeCombo(combo).replace('mod+', mac ? 'meta+' : 'ctrl+'));
}
