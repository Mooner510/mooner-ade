import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react';
import { ApiError, call, can, isRemote, remoteClient } from './transport';
import qrcode from 'qrcode-generator';
import { Icon, IconButton, type IconName } from './Icon';
import { copyText } from './toast';
import { Modal } from './views';
import { chooseFolder } from './api';
import { PluginMarket } from './PluginMarket';
import { canManagePlugins, createManagedBridge } from './plugins-remote';
import { PluginNotes, versionAfter, type PluginNote } from './PluginNotes';

// Mirrors snapshot() in apps/desktop/src/plugin-core.js. Turning plugins on, approving one and installing a zip are
// confirmed by the desktop app in native dialogs; these calls only start them. What a plugin shows here is plain text, never markup.
type Tone = 'ok' | 'warn' | 'error' | 'info';
type ViewAction = { id: string; label: string; primary: boolean; danger?: boolean };
// How far one setup step got. `fields`, `info`, `actions` and `qr` name the parts of the view drawn inside the step.
export type SetupStatus = 'done' | 'todo' | 'active' | 'error';
export type ViewStep = { id: string; status: SetupStatus; label?: string; detail?: string; optional?: boolean; fields: string[]; info: string[]; actions: string[]; qr?: boolean };
export type ViewList = { id: string; title: string; empty: string; items: { id: string; label: string; detail: string; tag?: { text: string; tone: Tone }; actions: ViewAction[] }[] };
export type PluginView = {
  status: { tone: Tone; text: string } | null;
  info: { label: string; value: string; mono: boolean; copy: boolean; key?: string }[];
  // `type` is how the input is drawn; the value is always a string ('true' / 'false' for a switch).
  fields: { key: string; label: string; type?: 'text' | 'select' | 'switch' | 'number' | 'password' | 'folder' | 'textarea'; value: string; placeholder: string; hint: string; required?: boolean; options?: { value: string; label: string }[] }[];
  actions: ViewAction[];
  qr?: { label: string; value: string } | null;
  setup?: ViewStep[];
  lists?: ViewList[];
  document?: { title: string; text: string } | null;
  formId?: string;
  // The header panel's own content; without it the panel shows `view` itself.
  panel?: PluginView | null;
  // Several header panels, each with a stable id (the plugin's `view.panels`); the panel shows them as tabs. Without any, `panel` / `view` is the one panel.
  panels?: { id: string; title: string; view: PluginView }[];
};
// plugin.json `setup`: the guide shown even before the plugin runs.
export type ManifestStep = { id: string; label: string; detail: string; optional?: boolean };
export type UpdateMode = 'auto' | 'notify' | 'manual';
export type PluginSelection = { version: string; apiVersion?: number | null; sha256: string };
export type PluginUpdate = {
  // Where updates come from: the plugin's GitHub repository, or MoonerADE Hub (then a GitHub repository may be named beside it for an older app).
  source: { kind: 'github' | 'hub'; github?: string; asset?: string } | null;
  // `needs-login`: a Hub plugin, and this app is not signed in to the Hub.
  status?: 'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'installing' | 'error' | 'needs-login';
  current?: string; latest?: string | null; apiVersion?: number | null; sha256?: string | null; available?: boolean; checkedAt?: number | null; error?: string | null; via?: string | null; viaLabel?: string; review?: string[];
};
export type GithubAccount = {
  ghAvailable?: boolean; accounts?: { login: string; active: boolean; valid: boolean }[]; ghAccount?: string | null;
  available: boolean; login: string | null; via: 'pat' | 'oauth' | null; machine: 'gh' | 'git' | null; machineChecked: boolean; signIn: boolean; error: string | null;
  device: { userCode: string; verifyUrl: string; expiresAt: number } | null;
};
// MoonerADE Hub: the app's sign-in (the account's name, never a token) and the plugin market it serves (snapshot().hub).
export type HubGrants = { terminal: boolean; mcp: boolean; workspace: boolean; feedback: boolean; header: boolean };
export type PluginApiStatus = 'supported' | 'deprecated' | 'removed' | 'unsupported';
export type HubPlugin = {
  id: string; name: string; description: string; version: string; size: number; grants: HubGrants; publishedAt: number | null;
  apiVersion?: number | null; apiStatus?: PluginApiStatus | null; sha256?: string;
  // The notes up to the version the Hub serves, newest first.
  notes?: PluginNote[];
  installed: { version: string; apiVersion?: number | null } | null; updateAvailable: boolean;
  // A plugin that ships with the app owns this id.
  reserved: boolean;
};
export type HubState = {
  available: boolean; host: string | null; signedIn: boolean; account: string | null; error: string | null;
  // Signed in, but the saved sign-in cannot be opened right now (keychain locked or not approved): it comes back by itself.
  locked?: boolean;
  device: { userCode: string | null; verifyUrl: string; expiresAt: number } | null;
  catalog: { status: 'idle' | 'loading' | 'ok' | 'error'; error: string | null; checkedAt: number | null; plugins: HubPlugin[] } | null;
};
export type PluginBadge = { text: string; tone: Tone };
export type PluginTool = { name: string; title: string; description: string; readOnly: boolean; destructive: boolean; params: { name: string; required: boolean }[]; enabled: boolean };
// The plugin's MCP server: whether the user lets agents have it, whether the plugin offers it now, and what tools/list said.
export type PluginTools = { enabled: boolean; autoApprove?: boolean; offered: boolean; status: 'idle' | 'loading' | 'ok' | 'error'; error: string | null; checkedAt: number | null; list: PluginTool[] | null; disabled: string[] };
export type PluginInfo = {
  folder: string; id: string | null; name: string; version: string | null; description: string; hash: string | null;
  // plugin.json `icon`: the SVG text (PluginIcon), null without one.
  icon?: string | null;
  apiVersion?: number | null; apiStatus?: PluginApiStatus | null;
  // `ready`: a screen-only plugin (API v5 without a process), approved and on.
  state: 'invalid' | 'incompatible' | 'new' | 'changed' | 'off' | 'starting' | 'running' | 'ready' | 'error' | 'stopped';
  error: string | null; terminal: boolean; mcp: string | null; mcpChatOnly?: boolean; workspace?: boolean; view: PluginView | null; badge?: PluginBadge | null;
  // A plugin that ships with the app: no approval, no "plugins on" switch, only its own on/off (`builtinEnabled`).
  builtin?: boolean; builtinEnabled?: boolean;
  // A development folder (added once with addDev): runs from `devDir` and starts again by itself after every edit.
  dev?: boolean; devDir?: string;
  // A built-in's downloaded copy: `running` the version started from one, `waiting` a newer one that starts after the next restart, `from` the version inside the app.
  builtinUpdate?: { running: string | null; waiting: string | null; from: string | null };
  header?: boolean;
  // Declared `console` and running: it can be opened as a tab (ConsolePane).
  console?: boolean;
  // The view it adds to the orchestration screen (API v5 `ui.orchestration`), while it is approved and on.
  orchestration?: { name: string } | null;
  page?: { name: string } | null;
  // The panels it adds to the workspace (API v7 `ui.panels`), the same way.
  panels?: { id: string; name: string }[];
  // Its command palette entries while it runs (API v6 `commands`); one picked is sent to it as an action.
  palette?: { id: string; label: string }[];
  commands?: string[]; slash?: string[]; envPrefix?: string | null; env?: string[]; tools?: PluginTools | null;
  setup?: ManifestStep[]; update?: PluginUpdate | null;
  // The plugin's own patch notes (changelog.json in its package), newest first.
  notes?: PluginNote[];
  // On a remote device (remotePluginsBridge): this is the remote-access plugin the device came through, and whether the plugin has settings on the PC.
  self?: boolean; settingsOnPc?: boolean;
};
export type PluginsState = { available: boolean; problem: 'unavailable' | 'unreadable' | null; error: string | null; enabled: boolean; dir: string; plugins: PluginInfo[]; updateMode: UpdateMode; github?: GithubAccount; hub?: HubState; message?: string | null };
export type PluginsBridge = {
  // A device that may only look (or an older remote-access plugin): the PC's plugins as they are, and their updates. Its other controls are shown held.
  readOnly?: boolean;
  // A device with control: everything the PC's window can do (plugins-remote.tsx), a zip by its contents (installFile) instead of a path.
  remote?: boolean; installFile?(file: File): Promise<PluginsState>;
  state(): Promise<PluginsState>; onState(listener: (state: PluginsState) => void): () => void;
  setEnabled(on: boolean): Promise<PluginsState>; setBuiltin(id: string, on: boolean): Promise<PluginsState>; rescan(): Promise<PluginsState>; approve(folder: string): Promise<PluginsState>;
  revoke(id: string, options?: { forget?: boolean }): Promise<PluginsState>; restart(id: string): Promise<PluginsState>; revertBuiltin?(id: string): Promise<PluginsState>;
  action(id: string, action: string, values: Record<string, string>, item?: string): Promise<PluginsState>; openFolder(): Promise<PluginsState>;
  setMcp(id: string, change: { tool?: string; enabled: boolean } | { autoApprove: boolean }): Promise<PluginsState>; refreshTools(id: string): Promise<PluginsState>;
  pickZip(): Promise<PluginsState>; installZip(file: string): Promise<PluginsState>; addDev?(): Promise<PluginsState>; reloadDev?(id: string): Promise<PluginsState>; onOpen?(listener: () => void): () => void; onOpenChat?(listener: (notice: PluginChatNotice) => void): () => void; onNotice?(listener: (notice: PluginChatNotice) => void): () => void;
  checkUpdates?(): Promise<PluginsState>; installUpdate?(id: string, expected?: PluginSelection): Promise<PluginsState>; setUpdateMode?(mode: UpdateMode): Promise<PluginsState>;
  connectGithub?(token: string): Promise<PluginsState>; disconnectGithub?(): Promise<PluginsState>; signInGithub?(): Promise<PluginsState>; cancelSignIn?(): Promise<PluginsState>;
  probeGithub?(): Promise<PluginsState>; openTokenPage?(): Promise<PluginsState>;
  selectGithubAccount?(login: string): Promise<PluginsState>;
  // MoonerADE Hub: sign in with the browser, the market list, installing from it (the install asks in the desktop app's own dialog).
  signInHub?(): Promise<PluginsState>; cancelHubSignIn?(): Promise<PluginsState>; signOutHub?(): Promise<PluginsState>;
  hubCatalog?(options?: { force?: boolean }): Promise<PluginsState>; hubInstall?(id: string, expected?: PluginSelection): Promise<PluginsState>;
  // A console tab (plugin API v2): requests to the plugin, and the events of the commands it runs. Desktop window only.
  console?(id: string, request: ConsoleRequest): Promise<unknown>; consoleEvents?(listener: (event: ConsoleEvent) => void): () => void;
};
export type ConsoleRequest = { op: 'warm' } | { op: 'focus'; id: string; on: boolean } | { op: 'run'; run: string; command: string } | { op: 'signal'; run: string; signal: 'INT' | 'TERM' | 'KILL' } | { op: 'password'; run: string; value?: string; save?: boolean }
  | { op: 'pty'; run: string; cols: number; rows: number } | { op: 'resize'; run: string; cols: number; rows: number } | { op: 'input'; run: string; data: string }
  // A remote device's answer to a confirmation its request set off (`confirm` below).
  | { op: 'confirm'; id: string; ok: boolean };
// `link` is the connection to the server (no run); `until` is when the console locks again (epoch ms).
export type ConsoleLink = { state: 'connecting' | 'ready' | 'down' | 'off'; who?: string; text?: string; until?: number; pty?: boolean };
export type ConsoleEvent = { plugin: string } & (({ op: 'link' } & ConsoleLink) | ({ run: string } & ({ op: 'started' } | { op: 'phase'; phase: 'confirm' | 'connect' } | { op: 'prompt'; saved?: boolean; retry?: 'wrong' | 'saved-wrong' }
  | { op: 'out'; fd: 1 | 2; data: string } | { op: 'replay'; offset: number; append: boolean; data: string } | { op: 'exit'; code: number | null; signal: string | null; timedOut: boolean; durationMs: number | null } | { op: 'error'; message: string }))
  // Remote devices only (MoonerADE adds them for the remote-access plugin): a command run from anywhere, and a confirmation for the device to answer.
  | { op: 'command'; run: string; command: string } | { op: 'confirm'; id: string; message: string; detail: string; confirmLabel: string } | { op: 'confirmed'; id: string });
const pathForFile = () => (window as unknown as { adeDesktop?: { pathForFile?(file: File): string } }).adeDesktop?.pathForFile;
let managedBridge: PluginsBridge | undefined;
export const pluginsBridge = () => (window as unknown as { adeDesktop?: { plugins?: PluginsBridge } }).adeDesktop?.plugins ?? window.adeVerifyPlugins
  ?? (canManagePlugins() ? managedBridge ??= createManagedBridge(REMOTE_PLUGIN) : undefined);
// The remote-access plugin: over its own link it is only looked at, and updated from a phone.
export const REMOTE_PLUGIN = 'mooner-remote';
const errorText = (error: Error) => error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// The plugin state for components outside the settings page (status bar, notification clicks).
// One IPC listener for every subscriber: each open project's workspace uses this, and Electron warns past 10 listeners on one channel.
let pluginsShared: PluginsState | null = null;
let pluginsOff: (() => void) | undefined;
const pluginsSubs = new Set<(state: PluginsState) => void>();
const publishPlugins = (value: PluginsState) => { pluginsShared = value; for (const sub of pluginsSubs) sub(value); };
function attachPlugins() {
  const bridge = pluginsBridge();
  if (!bridge || !pluginsSubs.size) return;
  pluginsOff?.();
  void bridge.state().then(publishPlugins, () => {});
  pluginsOff = bridge.onState(publishPlugins);
}
export function usePluginsState() {
  const [state, setState] = useState<PluginsState | null>(pluginsShared);
  useEffect(() => {
    pluginsSubs.add(setState);
    if (pluginsSubs.size === 1) attachPlugins(); else if (pluginsShared) setState(pluginsShared);
    window.addEventListener('ade:verify-plugins-ready', attachPlugins);
    return () => {
      pluginsSubs.delete(setState); window.removeEventListener('ade:verify-plugins-ready', attachPlugins);
      if (!pluginsSubs.size) { pluginsOff?.(); pluginsOff = undefined; }
    };
  }, []);
  return state;
}
// A plugin's notification was clicked: the app asks for the plugins page.
export function onPluginsOpen(listener: () => void) { return pluginsBridge()?.onOpen?.(listener) ?? (() => {}); }
// A notice that names the chat it is about (`level: 'attention'` = the person must act): its click opens that chat, and a warning one marks the chat when it arrives.
export type PluginChatNotice = { chat: string; projectId?: string; level?: 'attention' };
export function onPluginChatOpen(listener: (notice: PluginChatNotice) => void) { return pluginsBridge()?.onOpenChat?.(listener) ?? (() => {}); }
export function onPluginNotice(listener: (notice: PluginChatNotice) => void) { return pluginsBridge()?.onNotice?.(listener) ?? (() => {}); }

// A plugin's own icon (plugin.json `icon`, one SVG): drawn as a CSS mask filled with the text colour, so it follows the theme and the
// state of the button it sits in like the app's line icons. An image used as a mask runs no script and loads nothing.
// Without one, the generic plugin icon.
// `size` as for Icon (drawn 2px larger, the material glyph's box).
export function PluginIcon({ plugin, size = 16 }: { plugin: Pick<PluginInfo, 'icon'>; size?: number }) {
  const mask = useMemo(() => plugin.icon ? `url("data:image/svg+xml,${encodeURIComponent(plugin.icon)}")` : null, [plugin.icon]);
  if (!mask) return <Icon name="plugin" size={size} />;
  return <span className="plugin-icon" style={{ width: size + 2, height: size + 2, maskImage: mask, WebkitMaskImage: mask }} aria-hidden="true" />;
}
// The icon on a tile, for the plugins list and a plugin's page.
export function PluginMark({ plugin, size = 'md' }: { plugin: Pick<PluginInfo, 'icon'>; size?: 'md' | 'lg' }) {
  return <span className={`plugin-mark ${size}`} aria-hidden="true"><PluginIcon plugin={plugin} size={size === 'lg' ? 22 : 16} /></span>;
}

// What the plugin says about itself right now, one line: a dot while all is well, an icon when it needs a look.
function StatusLine({ status }: { status: { tone: Tone; text: string } }) {
  return <p className="plugin-status" data-tone={status.tone} role="status">
    {status.tone === 'ok' ? <i className="plugin-status-dot" aria-hidden="true" /> : <Icon name={toneIcon[status.tone]} size={15} />}
    <span>{status.text}</span>
  </p>;
}

// A header plugin's panel (opened from its top-bar button, in the right-panel slot): the plugin's view, drawn like its settings.
// Its buttons sit in a bar along the bottom like the other right panels', the main one at the right.
export function PluginPanel({ plugin, wide, toggleWide, onSettings, onClose }: { plugin: PluginInfo; wide: boolean; toggleWide(): void; onSettings(): void; onClose(): void }) {
  const bridge = pluginsBridge(), shown = useLastView(plugin), [tab, setTab] = useState('');
  const panels = shown.view?.panels ?? [], current = panels.find(item => item.id === tab) ?? panels[0] ?? null;
  const view = current?.view ?? shown.view?.panel ?? shown.view;
  const [values, setValue] = useFieldValues(view), [running, setBusy] = useState(''), [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  if (!bridge || !view || !plugin.id) return null;
  // While the plugin starts again its last view stays, its buttons held until it runs.
  const busy = running || (shown.stale ? 'starting' : '');
  const act = (action: string, item?: string) => {
    if (busy) return;
    const submitted = { ...values };
    for (const field of view.fields) if (field.type === 'password') setValue(field.key, '');
    // The previous result stays until this one arrives, so nothing jumps while it runs.
    setBusy(`${plugin.folder}:action-${action}${item ? `-${item}` : ''}`);
    void bridge.action(plugin.id!, action, submitted, item).then(result => setNotice(result.message ? { text: result.message, error: false } : null), error => setNotice({ text: errorText(error), error: true })).finally(() => setBusy(''));
  };
  const actions = [...view.actions.filter(action => !action.primary), ...view.actions.filter(action => action.primary)];
  return <div className="review-panel plugin-panel plugins">
    <header className="panel-head">
      <PluginIcon plugin={plugin} /><strong>{plugin.name}</strong><span className="spacer" />
      <IconButton icon="settings" tip="header" label="플러그인 설정" onClick={onSettings} />
      <IconButton icon={wide ? 'minimize' : 'maximize'} tip="header" label={wide ? '패널 크기 줄이기' : '패널 넓게 보기'} onClick={toggleWide} />
      <IconButton icon="x" tip="none" label={`${plugin.name} 닫기`} onClick={onClose} />
    </header>
    {panels.length > 1 && <div className="plugin-panel-tabs" role="tablist" aria-label={`${plugin.name} 패널`}>
      {panels.map(item => <button key={item.id} type="button" role="tab" id={`plugin-panel-${item.id}`} aria-selected={item.id === current?.id} className={item.id === current?.id ? 'on' : undefined} onClick={() => { setTab(item.id); setNotice(null); }}>{item.title}</button>)}
    </div>}
    <div className="plugin-panel-body" {...(panels.length > 1 && { role: 'tabpanel', 'aria-labelledby': `plugin-panel-${current?.id}` })}>
      {view.status && <StatusLine status={view.status} />}
      {notice && !repeats(view, notice.text) && <Callout tone={notice.error ? 'error' : 'ok'}>{notice.text}</Callout>}
      <SettingsSection view={view} hide={null} values={values} setValue={setValue} busy={busy} where={plugin.folder} act={act} standalone />
      {view.document && <section className="plugin-document"><h3><Icon name="book" size={14} />{view.document.title}</h3><pre>{view.document.text}</pre></section>}
    </div>
    {actions.length > 0 && <footer className="plugin-panel-foot">
      {actions.map(action => <BusyButton key={action.id} className={actionClass(action)} busy={Boolean(busy)} running={busy === `${plugin.folder}:action-${action.id}`} onClick={() => act(action.id)}>{action.label}</BusyButton>)}
    </footer>}
  </div>;
}
const actionClass = (action: ViewAction) => [action.primary && 'primary', action.danger && 'danger'].filter(Boolean).join(' ') || undefined;

// Drawn from the module grid as SVG elements, so nothing a plugin sends is injected as markup.
export function QrCode({ text, label, size = 200 }: { text: string; label: string; size?: number }) {
  const cells = useMemo(() => {
    try {
      const code = qrcode(0, 'M');
      code.addData(text, 'Byte'); code.make();
      const count = code.getModuleCount(), path: string[] = [];
      for (let row = 0; row < count; row++) for (let col = 0; col < count; col++) if (code.isDark(row, col)) path.push(`M${col + 4} ${row + 4}h1v1h-1z`);
      return { count: count + 8, path: path.join('') };
    } catch { return null; } // too long for a QR code
  }, [text]);
  if (!cells) return null;
  return <svg className="plugin-qr" width={size} height={size} viewBox={`0 0 ${cells.count} ${cells.count}`} role="img" aria-label={label || 'QR 코드'} shapeRendering="crispEdges">
    <rect width={cells.count} height={cells.count} fill="#fff" /><path d={cells.path} fill="#000" />
  </svg>;
}

type State = PluginInfo['state'];
const stateLabel: Record<State, string> = {
  invalid: '읽을 수 없음', incompatible: '호환되지 않음', new: '승인 필요', changed: '다시 승인 필요', off: '꺼짐',
  starting: '시작하는 중', running: '실행 중', ready: '켜짐', error: '오류', stopped: '멈춤'
};
const stateTone = (state: State): Tone => state === 'running' || state === 'ready' ? 'ok' : ['invalid', 'incompatible', 'error', 'changed'].includes(state) ? 'error' : state === 'new' ? 'warn' : 'info';
const toneIcon: Record<Tone, IconName> = { ok: 'check', warn: 'alert', error: 'alert', info: 'info' };
// Installed plugins with a newer version waiting, by the plugin's own update or the Hub's list (flagged with a red dot in the settings button,
// the settings 플러그인 section, the tabs and the row).
export const apiStatusLabel = (status: PluginApiStatus | null | undefined) =>
  status === 'deprecated' ? '지원 종료 예정' : status === 'removed' ? '지원 종료' : status === 'unsupported' ? 'API 미지원' : '';

const hasUpdate = (plugin: PluginInfo) => !plugin.builtin && Boolean(plugin.update?.available);
export function pluginUpdateCount(state: PluginsState | null | undefined) {
  if (!state) return 0;
  const ids = new Set(state.plugins.filter(hasUpdate).map(plugin => plugin.id));
  for (const entry of state.hub?.catalog?.plugins ?? []) if (entry.updateAvailable && entry.installed && !entry.reserved) ids.add(entry.id);
  return ids.size;
}
export const usePluginUpdateCount = () => pluginUpdateCount(usePluginsState());
// What the plugin itself is waiting for (approval, a failure, setup): flagged on its tab, never used to reorder the list
// (the list keeps the folder order, so a plugin starting again or a step changing never moves a row).
const needsAction = (plugin: PluginInfo) => ['new', 'changed', 'error', 'invalid', 'incompatible'].includes(plugin.state) || plugin.apiStatus === 'deprecated' || setupLeft(plugin) > 0;
const needsUser = (plugin: PluginInfo) => needsAction(plugin) || Boolean(plugin.update?.available);

// ---- the setup guide ---------------------------------------------------------------------------------------------
// One list from what MoonerADE knows (approved, running) and what the plugin declared (plugin.json `setup`) and reports
// (view.setup). `pending`: the plugin is not running, so how far its own steps got is not known yet.
type GuideStatus = SetupStatus | 'pending';
type AdeStep = 'approve' | 'enable' | 'start' | 'restart' | 'builtin' | 'apply' | 'revert' | 'reload';
// `background`: a restart of a plugin that was running; shown with its spinner but never made the step to do now.
type GuideStep = { id: string; label: string; detail: string; status: GuideStatus; optional: boolean; view?: ViewStep; ade?: AdeStep; background?: boolean };
// `stale`: the view the plugin showed before it started again. While it starts (and until its first view arrives) its own steps
// keep what that view said instead of going back to "실행 후 확인" for a moment.
export function guideSteps(plugin: PluginInfo, stale: PluginView | null = null): GuideStep[] {
  const steps: GuideStep[] = [], state = plugin.state, running = state === 'running', live = running || (state === 'starting' && stale !== null);
  if (plugin.builtin) {
    const on = plugin.builtinEnabled !== false;
    steps.push({ id: 'ade-on', label: '켜기', detail: on ? '켜져 있습니다. 내장 플러그인이라 승인은 필요 없습니다.' : '꺼져 있습니다. 켜면 바로 실행됩니다.', status: on ? 'done' : 'todo', optional: false, ...(!on && { ade: 'builtin' as const }) });
  } else if (plugin.dev) {
    steps.push({ id: 'ade-approve', label: 'MoonerADE에서 승인', optional: false, status: 'done', detail: '개발 폴더로 추가했습니다. 파일을 고치면 확인 없이 바로 다시 실행됩니다.' });
  } else {
    const approved = !['new', 'changed'].includes(state);
    steps.push({
      id: 'ade-approve', label: 'MoonerADE에서 승인', optional: false,
      status: state === 'changed' ? 'error' : approved ? 'done' : 'todo',
      detail: state === 'changed' ? '승인한 뒤 플러그인 파일이 바뀌어 실행을 멈췄습니다. 직접 업데이트한 것이 맞다면 다시 승인하세요.'
        : approved ? '승인했습니다. 플러그인 파일이 바뀌면 다시 승인해야 실행됩니다.'
        : '아래 제공하는 기능(권한)을 확인하고, 믿을 수 있는 곳에서 받았다면 승인하세요. 승인 확인 창이 뜹니다.',
      ...(!approved && { ade: 'approve' as const })
    });
  }
  const run: GuideStep = { id: 'ade-run', label: '실행', optional: false, status: 'todo', detail: '승인하면 바로 실행됩니다.' };
  if (running) Object.assign(run, { status: 'done', detail: '실행 중입니다.' });
  else if (state === 'starting') Object.assign(run, { status: 'active', detail: live ? '다시 시작하는 중입니다…' : '시작하는 중입니다…', background: live });
  else if (state === 'error') Object.assign(run, { status: 'error', detail: plugin.error ?? '플러그인이 멈췄습니다.', ade: 'restart' });
  else if (state === 'off' && !plugin.builtin) Object.assign(run, { detail: '플러그인 사용이 꺼져 있어 실행하지 않습니다. 켜면 승인한 플러그인이 바로 실행됩니다.', ade: 'enable' });
  else if (state === 'stopped') Object.assign(run, { detail: '실행하고 있지 않습니다.', ade: 'start' });
  else if (state === 'off') run.detail = '켜면 실행됩니다.';
  steps.push(run);
  const reported = live ? plugin.view?.setup ?? stale?.setup : undefined, byId = new Map((reported ?? []).map(step => [step.id, step]));
  const declared = plugin.setup ?? [];
  for (const step of declared) {
    const view = byId.get(step.id);
    steps.push({ id: `plugin:${step.id}`, label: view?.label ?? step.label, detail: view?.detail ?? step.detail, status: !live || !reported ? 'pending' : view?.status ?? 'todo', optional: view?.optional ?? step.optional === true, view });
  }
  for (const view of reported ?? []) if (view.label && !declared.some(step => step.id === view.id)) {
    steps.push({ id: `plugin:${view.id}`, label: view.label, detail: view.detail ?? '', status: view.status, optional: view.optional === true, view });
  }
  return steps;
}
const pluginSteps = (steps: GuideStep[]) => steps.filter(step => step.id.startsWith('plugin:'));
// Required steps of the plugin's own that are not done yet (0 while it is not running: nothing is known then).
function setupLeft(plugin: PluginInfo) {
  if (plugin.state !== 'running') return 0;
  return pluginSteps(guideSteps(plugin)).filter(step => !step.optional && step.status !== 'done' && step.status !== 'pending').length;
}
// Every required step is done, or not known yet because the plugin has not reported since it started.
const settled = (steps: GuideStep[]) => steps.every(step => step.optional || step.background || step.status === 'done' || step.status === 'pending' || (step.id === 'ade-run' && step.status === 'active'));
// A plugin whose setup was once finished: kept folded while it starts and nothing new is known (localStorage, per plugin id).
const doneKey = (id: string) => `ade:plugin-setup-done:${id}`;
const rememberedDone = (id: string | null) => { try { return Boolean(id) && localStorage.getItem(doneKey(id!)) === '1'; } catch { return false; } };
const currentStep = (steps: GuideStep[]) => steps.find(step => step.status === 'error')
  ?? steps.find(step => !step.optional && !step.background && !['done', 'pending'].includes(step.status))
  ?? steps.find(step => !step.optional && !step.background && step.status !== 'done');
const stepStateLabel = (step: GuideStep, current: boolean): string => step.status === 'done' ? '완료' : step.status === 'active' ? '진행 중' : step.status === 'error' ? '확인 필요'
  : step.status === 'pending' ? '실행 후 확인' : current ? '지금 할 일' : step.optional ? '선택' : '대기';
// `step` is the button that ran: a plugin's own form shows its result next to its buttons, everything else at the top.
type Notice = { text: string; error: boolean; step?: string };
// `key` is '<where>:<step>': where the result is shown ('global' or a plugin folder) and which button shows progress.
type Run = (key: string, step: () => Promise<PluginsState>) => void;

function Callout({ tone, children, action }: { tone: Tone; children: ReactNode; action?: ReactNode }) {
  return <div className="plugin-callout" data-tone={tone} role={tone === 'error' ? 'alert' : undefined}>
    <Icon name={toneIcon[tone]} size={15} /><div className="plugin-callout-text">{children}</div>{action && <div className="plugin-callout-action">{action}</div>}
  </div>;
}

function BusyButton({ busy, running, className, onClick, icon, children, title }: { busy: boolean; running: boolean; className?: string; onClick(): void; icon?: IconName; children: ReactNode; title?: string }) {
  return <button type="button" className={`plugin-button ${className ?? ''}`} disabled={busy} aria-busy={running || undefined} title={title} onClick={onClick}>
    {running ? <span className="plugin-spinner" aria-hidden="true" /> : icon && <Icon name={icon} />}{children}
  </button>;
}

// The plugin page of a remote device that may only look (one with control has plugins-remote.tsx): the same page as the PC's, fed by `plugins/list`. Installing, approving and switching one on
// or off need control, so here they are held.
type RemotePluginRow = Omit<PluginInfo, 'folder' | 'hash' | 'view' | 'update'> & {
  id: string; enabled: boolean; self: boolean; settings: boolean;
  steps: { id: string; status: SetupStatus; label?: string; optional?: boolean }[] | null;
  update: { available: boolean; latest: string | null; status: PluginUpdate['status'] | null } | null;
};
type RemotePluginUpdate = { id: string; available: boolean; latest: string | null; status: PluginUpdate['status']; error: string | null; expected: { apiVersion?: number | null; sha256?: string | null }; self: boolean };
export const canListRemotePlugins = () => isRemote && can('plugins/list');
// The remote-access plugin itself is updated from a phone only: it restarts, and the PC goes back to the old one unless the new one reaches the Hub.
const phoneOnly = (plugin: Pick<PluginInfo, 'self'>) => plugin.self === true && remoteClient !== 'phone';
function createRemoteBridge(): PluginsBridge {
  const subs = new Set<(state: PluginsState) => void>();
  let listed: { enabled: boolean; plugins: RemotePluginRow[] } | null = null, updates: Record<string, RemotePluginUpdate> = {}, again: ReturnType<typeof setTimeout> | undefined;
  const mayUpdate = can('plugins/update');
  const toInfo = ({ steps, settings, update: known, ...row }: RemotePluginRow): PluginInfo => {
    const asked = updates[row.id];
    return {
      ...row, folder: row.id, hash: null, builtinEnabled: row.enabled, settingsOnPc: settings,
      view: steps && { status: null, info: [], fields: [], actions: [], setup: steps.map(step => ({ ...step, fields: [], info: [], actions: [] })) },
      // Without a source the row only says that there is an update.
      update: known && {
        available: asked?.available ?? known.available, latest: asked?.latest ?? known.latest, status: asked?.status ?? known.status ?? undefined, error: asked?.error,
        apiVersion: asked?.expected.apiVersion, sha256: asked?.expected.sha256, source: asked && mayUpdate && !phoneOnly(row) ? { kind: 'hub' } : null
      }
    };
  };
  const current = (message: string | null = null): PluginsState => ({ available: true, problem: null, error: null, enabled: listed!.enabled, dir: '', updateMode: 'notify', plugins: listed!.plugins.map(toInfo), message });
  const publish = (message?: string | null) => { const state = current(message); for (const sub of subs) sub(state); return state; };
  const list = async () => {
    listed = await call<{ enabled: boolean; plugins: RemotePluginRow[] }>('plugins/list', { detail: true });
    // One coming up is asked about again until it settled: the PC does not send its plugin state to a device.
    clearTimeout(again);
    if (subs.size && listed.plugins.some(row => row.state === 'starting')) again = setTimeout(refresh, 2000);
  };
  const refresh = () => { void list().then(() => publish(), () => {}); };
  // The list is instant; this asks GitHub and the Hub on the PC.
  const check = async () => {
    const value = await call<{ plugins: RemotePluginUpdate[] }>('plugins/update-status');
    updates = Object.fromEntries(value.plugins.map(item => [item.id, item]));
    return value.plugins;
  };
  const atPc = () => Promise.reject(new Error('PC의 MoonerADE에서 할 수 있습니다.'));
  return {
    readOnly: true,
    state: async () => { await list(); return current(); },
    onState: listener => {
      subs.add(listener);
      if (subs.size === 1) {
        window.addEventListener('focus', refresh);
        if (mayUpdate) void check().then(() => { if (listed) publish(); }, () => {});
      }
      return () => { subs.delete(listener); if (!subs.size) { window.removeEventListener('focus', refresh); clearTimeout(again); } };
    },
    ...(mayUpdate && {
      checkUpdates: async () => {
        const [found] = await Promise.all([check(), list()]), fresh = found.filter(item => item.available), failed = found.filter(item => !item.available && item.status === 'error');
        // A check that did not happen is not "nothing new": the PC says why (e.g. its Hub list could not be read).
        return publish(`${fresh.length ? `업데이트 ${fresh.length}개가 있습니다` : failed.length ? '새 업데이트를 찾지 못했습니다' : '모두 최신입니다'}${failed.length ? `, ${failed.length}개는 확인하지 못했습니다${failed[0].error ? ` (${failed[0].error})` : ''}` : ''}.`);
      },
      installUpdate: async (id: string) => {
        const item = updates[id];
        try {
          const { message } = await call<{ message: string | null }>('plugins/update', { id, expected: item?.expected });
          await Promise.all([list(), check().catch(() => {})]);
          return publish(message ?? '업데이트를 마쳤습니다.');
        } catch (error) {
          // The remote-access plugin restarts to update itself, so the link drops: that is the update going ahead, not a failure.
          if (item?.self && (error as ApiError).code === 'REMOTE_DISCONNECTED') return current('원격 접속을 다시 시작합니다. 잠시 뒤 다시 연결됩니다.');
          throw error;
        }
      }
    }),
    setEnabled: atPc, setBuiltin: atPc, rescan: atPc, approve: atPc, revoke: atPc, restart: atPc, action: atPc, openFolder: atPc, setMcp: atPc, refreshTools: atPc, pickZip: atPc, installZip: atPc
  };
}
let remoteBridge: PluginsBridge | undefined;
const remotePluginsBridge = () => canListRemotePlugins() ? remoteBridge ??= createRemoteBridge() : undefined;

function Row({ title, hint, query = '', children }: { title: ReactNode; hint?: ReactNode; query?: string; children?: ReactNode }) {
  const text = `${typeof title === 'string' ? title : ''} ${typeof hint === 'string' ? hint : ''}`;
  if (query.trim() && !text.toLowerCase().includes(query.trim().toLowerCase())) return null;
  return <div className="setting-row"><div><strong>{title}</strong>{hint && <small>{hint}</small>}</div><div className="setting-control">{children}</div></div>;
}

export function PluginSettings({ query = '' }: { query?: string }) {
  const bridge = pluginsBridge() ?? remotePluginsBridge(), readOnly = bridge?.readOnly === true;
  // The last state any part of the app received, so reopening the page does not flash "불러오는 중…".
  const [state, setState] = useState<PluginsState | null>(pluginsShared);
  const [busy, setBusy] = useState(''), [notice, setNotice] = useState<(Notice & { where: string }) | null>(null);
  const [dropOver, setDropOver] = useState(false), [failed, setFailed] = useState('');
  // Which list the tabs show; null until the user picks one (then installed plugins if there are any, else built-in ones).
  const [tab, setTab] = useState<'installed' | 'builtin' | 'market' | null>(null);
  // The plugin whose detail page is open (its folder); null shows the list.
  const [selected, setSelected] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null), zipInput = useRef<HTMLInputElement>(null);
  const matches = (text: string) => !query.trim() || text.toLowerCase().includes(query.trim().toLowerCase());
  useEffect(() => {
    if (!bridge) return;
    let live = true;
    void bridge.state().then(value => { if (live) setState(value); }, (error: Error) => { if (live && bridge.readOnly) setFailed(error.message); });
    const off = bridge.onState(value => setState(value));
    return () => { live = false; off(); };
  }, [bridge]);
  // The "updated" mark on a row is a moment's confirmation, not something to leave standing.
  useEffect(() => {
    if (!notice || notice.error || notice.step !== 'update') return;
    const timer = setTimeout(() => setNotice(current => current === notice ? null : current), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  // Searching shows the matching plugins, not a detail page left open.
  useEffect(() => { if (query.trim()) setSelected(null); }, [query]);
  // Going to a detail page or back starts at the top of the scrolling settings body (not on the first render).
  const shownOnce = useRef(false);
  useEffect(() => {
    if (!shownOnce.current) { shownOnce.current = true; return; }
    let scroller = rootRef.current?.parentElement ?? null;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    scroller?.scrollTo({ top: 0 });
  }, [selected]);
  if (!bridge) {
    const text = isRemote ? '플러그인 설치와 설정은 PC의 무너에이드에서 합니다.' : '플러그인은 데스크톱 앱 또는 start-ui.mjs의 격리 브라우저 테스트 세션에서 쓸 수 있습니다.';
    return matches(text) ? <p className="setting-note setting-hit">{text}</p> : null;
  }
  if (!state) {
    const text = failed || '불러오는 중…';
    return matches(text) ? <p className="setting-note setting-hit">{text}</p> : null;
  }
  if (!state.available) {
    const text = '이 컴퓨터에서는 설정을 안전하게 암호화할 수 없어 플러그인을 쓸 수 없습니다.';
    return matches(text) ? <div className="setting-hit"><Callout tone="error">{text}</Callout></div> : null;
  }

  const run: Run = (key, step) => {
    const where = key.slice(0, key.lastIndexOf(':')), stepName = key.slice(key.lastIndexOf(':') + 1);
    // A result shown where this runs stays until the new one replaces it (clearing it first made the page jump twice).
    setBusy(key); setNotice(current => current?.where === where ? current : null);
    // A plugin that cannot connect may be blocked by a TLS-inspecting network; the app checks and, if the OS certificate setting would fix it, asks once.
    const offerCa = (text: string) => { if (/fetch failed|연결하지 못했습니다/.test(text)) void (window as unknown as { adeDesktop?: { offerSystemCa?(): Promise<boolean> } }).adeDesktop?.offerSystemCa?.().catch(() => {}); };
    void step().then(value => { setState(value); if (value.message) { setNotice({ where, step: stepName, text: value.message, error: false }); offerCa(value.message); } else setNotice(current => current?.where === where ? null : current); },
      (error: Error) => { const text = errorText(error); setNotice({ where, step: stepName, text, error: true }); offerCa(text); }).finally(() => setBusy(''));
  };
  const noticeFor = (where: string) => notice?.where === where ? notice : null;
  const open = selected === null ? null : state.plugins.find(plugin => plugin.folder === selected) ?? null;
  if (open) return <div className="plugins plugin-page" ref={rootRef}>
    <PluginDetail key={open.folder} plugin={open} marketNotes={state.hub?.catalog?.plugins.find(entry => entry.id === open.id)?.notes} enabled={state.enabled} busy={busy} notice={noticeFor(open.folder)} run={run} bridge={bridge} onBack={() => setSelected(null)} />
  </div>;

  const global = noticeFor('global');
  const shown = state.plugins.filter(plugin => matches([plugin.name, plugin.description, ...(plugin.commands ?? []), ...(plugin.slash ?? []), plugin.mcp ?? '', ...(plugin.tools?.list ?? []).map(tool => `${tool.name} ${tool.title}`)].join(' ')));
  const filtering = query.trim() !== '';
  const working = Boolean(busy);
  const canDrop = Boolean(pathForFile() || bridge.installFile);
  // A phone has nothing to drag a file from: it picks one.
  const picksZip = Boolean(bridge.installFile) && remoteClient === 'phone';
  const installFiles = (files: File[]) => files.reduce((chain, file) => chain.then(() => bridge.installFile!(file)), Promise.resolve(state!) as Promise<PluginsState>);
  const installPaths = (paths: string[]) => {
    if (!paths.length) return Promise.resolve(state!);
    return paths.reduce((chain, file) => chain.then(() => bridge.installZip(file)), Promise.resolve(state!) as Promise<PluginsState>);
  };
  const onDragOver = (event: DragEvent) => {
    if (!canDrop || working || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault(); event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    setDropOver(true);
  };
  const onDragLeave = (event: DragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropOver(false);
  };
  const onDrop = (event: DragEvent) => {
    setDropOver(false);
    if (!canDrop || working) return;
    event.preventDefault(); event.stopPropagation();
    const zips = Array.from(event.dataTransfer.files).filter(file => /\.zip$/i.test(file.name));
    if (!zips.length) { setNotice({ where: 'global', text: '플러그인 zip 파일만 놓을 수 있습니다.', error: true }); return; }
    if (bridge.installFile) { setTab('installed'); run('global:zip', () => installFiles(zips)); return; }
    const resolve = pathForFile()!, paths = zips.map(file => resolve(file)).filter(Boolean);
    if (!paths.length) return;
    setTab('installed');
    run('global:zip', () => installPaths(paths));
  };

  const builtins = shown.filter(plugin => plugin.builtin), installed = shown.filter(plugin => !plugin.builtin);
  // The remote-access plugin last: updating it drops the link this device asks over.
  const updatable = installed.filter(plugin => hasUpdate(plugin) && !phoneOnly(plugin)).sort((a, b) => Number(a.self === true) - Number(b.self === true));
  // The market tab is there when this app knows MoonerADE Hub; an update waiting in it is flagged like one needing attention.
  const hub = bridge.hubCatalog && state.hub?.available && state.hub.signedIn ? state.hub : null, marketUpdates = hub?.catalog?.plugins.filter(plugin => plugin.updateAvailable).length ?? 0;
  const shownTab = tab === 'market' && !hub ? 'installed' : tab ?? (installed.length || !builtins.length ? 'installed' : 'builtin');
  const list = (items: PluginInfo[]) => <ul className="plugin-list">{items.map(plugin => {
    const result = noticeFor(plugin.folder);
    const updated = result?.step === 'update' && !result.error;
    return <li key={plugin.folder}>
      <PluginRow plugin={plugin} busy={busy} readOnly={readOnly || plugin.self === true} updated={updated} onOpen={() => setSelected(plugin.folder)} onSwitch={next => switchPlugin(plugin, state.enabled, bridge, run, next)} onUpdate={() => run(`${plugin.folder}:update`, () => bridge.installUpdate!(plugin.id!, plugin.update?.sha256 && plugin.update.latest ? { version: plugin.update.latest, apiVersion: plugin.update.apiVersion, sha256: plugin.update.sha256 } : undefined))} />
      {(result?.step === 'update' || result?.step === 'switch') && result.error && <Callout tone="error">{result.text}</Callout>}
    </li>;
  })}</ul>;

  return <div ref={rootRef} className={`plugins${dropOver ? ' plugin-drop-target' : ''}`} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
    {dropOver && !filtering && <p className="plugin-drop-hint" aria-live="polite">zip을 놓으면 설치 확인 창이 뜹니다</p>}
    {!filtering && state.error && !global?.error && <Callout tone="error">{state.error}</Callout>}
    {!filtering && global && <Callout tone={global.error ? 'error' : 'ok'}>{global.text}</Callout>}

    {!filtering && <div className="plugin-tabbar">
      <div className="plugin-tabs" role="tablist" aria-label="플러그인 종류">
        {([['installed', '설치한 플러그인', installed], ['builtin', '내장 플러그인', builtins]] as const).map(([id, label, items]) =>
          <button key={id} type="button" role="tab" aria-selected={shownTab === id} onClick={() => setTab(id)}>
            {label}<small>{items.length}</small>{shownTab !== id && (items.some(hasUpdate) ? <i className="plugin-new-dot" title="업데이트 있음" /> : items.some(needsUser) && <i className="plugin-tab-alert" title="플러그인 확인 필요" />)}
          </button>)}
        {hub && <button type="button" role="tab" aria-selected={shownTab === 'market'} onClick={() => setTab('market')}>
          마켓{hub.catalog && hub.catalog.plugins.length > 0 && <small>{hub.catalog.plugins.length}</small>}{shownTab !== 'market' && marketUpdates > 0 && <i className="plugin-new-dot" title="플러그인 업데이트 있음" />}
        </button>}
      </div>
      <div className="plugin-toolbar">
        {shownTab === 'installed' && <>
          {bridge.installUpdate && <BusyButton busy={working || !updatable.length} running={busy === 'global:update-all'} icon="download" onClick={() => run('global:update-all', async () => {
            // One at a time: each install may ask for approval, and a failure of one must not stop the rest.
            let latest: PluginsState = state!; const failed: string[] = [];
            for (const plugin of updatable) {
              try { latest = await bridge.installUpdate!(plugin.id!, plugin.update?.sha256 && plugin.update.latest ? { version: plugin.update.latest, apiVersion: plugin.update.apiVersion, sha256: plugin.update.sha256 } : undefined); }
              catch (error) { failed.push(`${plugin.name}: ${errorText(error as Error)}`); }
            }
            if (failed.length) throw new Error(failed.join('\n'));
            return latest;
          })}>모두 업데이트{updatable.length ? ` (${updatable.length})` : ''}</BusyButton>}
          {bridge.checkUpdates && (readOnly || installed.some(plugin => plugin.update?.source)) && <BusyButton busy={working} running={busy === 'global:updates'} icon="update" onClick={() => run('global:updates', () => bridge.checkUpdates!())}>업데이트 확인</BusyButton>}
          {!readOnly && <IconButton icon="refresh" label="폴더 다시 읽기" disabled={working} onClick={() => run('global:rescan', bridge.rescan)} />}
          {bridge.addDev && <IconButton icon="code" label="개발 폴더 추가" disabled={working} onClick={() => run('global:dev', async () => { if (!state!.enabled) { const next = await bridge.setEnabled(true); if (!next.enabled) return next; } return bridge.addDev!(); })} />}
          {picksZip && <>
            <IconButton icon="plus" label="플러그인 zip 설치" disabled={working} onClick={() => zipInput.current?.click()} />
            <input ref={zipInput} type="file" hidden accept=".zip,application/zip" onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) run('global:zip', () => installFiles(files)); }} />
          </>}
          {!readOnly && !bridge.remote && <IconButton icon="folder" label="플러그인 폴더 열기" disabled={working} onClick={() => run('global:folder', bridge.openFolder)} />}
        </>}
        {bridge.setUpdateMode && <UpdatePolicyMenu mode={state.updateMode} busy={working} onChange={mode => run('global:update-mode', () => bridge.setUpdateMode!(mode))} />}
      </div>
    </div>}

    {hub && !filtering && shownTab === 'market' && <PluginMarket hub={hub} busy={busy} run={run} bridge={bridge} notice={noticeFor('market')} />}

    {(filtering ? builtins.length > 0 : shownTab === 'builtin') && <>
      {filtering && <div className="plugin-list-head"><h4 className="setting-group">내장 플러그인</h4></div>}
      {list(builtins)}
      {!filtering && <p className="setting-note plugin-tab-note">MoonerADE에 포함된 플러그인입니다. {readOnly ? '켜고 끄려면 제어 권한이 필요합니다.' : '승인 없이 실행되고, 각자 켜고 끌 수 있습니다.'}</p>}
    </>}

    {(filtering || shownTab === 'installed') && <>
    {filtering && installed.length > 0 && <div className="plugin-list-head"><h4 className="setting-group">설치한 플러그인</h4></div>}
    {/* Off would stop the remote-access plugin too, and with it this link: that is done at the PC. */}
    <Row query={query} title="설치한 플러그인 실행" hint={bridge.remote && state.enabled ? 'MoonerADE와 같은 권한으로 실행됩니다. 끄면 이 연결도 끊기므로 PC에서만 끌 수 있습니다.' : 'MoonerADE와 같은 권한으로 실행됩니다. 믿을 수 있는 것만 설치하세요.'}>
      <input type="checkbox" role="switch" aria-label="설치한 플러그인 실행" checked={state.enabled} disabled={working || readOnly || (bridge.remote && state.enabled)} onChange={event => { const on = event.target.checked; run('global:enable', () => bridge.setEnabled(on)); }} />
    </Row>
    {installed.length === 0
      ? !filtering && <div className="plugin-empty">
          <Icon name="plugin" size={24} />
          <p>{readOnly ? '설치된 플러그인이 없습니다.' : picksZip ? '마켓이나 zip 파일로 설치할 수 있습니다.' : '플러그인 zip을 여기로 끌어다 놓으세요.'}</p>
        </div>
      : list(installed)}
    </>}

    {!filtering && shownTab === 'installed' && <p className="setting-note plugin-tab-note">{readOnly ? '제어 권한이 있어야 설치하고 바꿀 수 있습니다.' : `${picksZip ? '플러그인 zip을 고르면' : '플러그인 zip을 끌어다 놓으면'} 설치 확인 창이 뜹니다. 승인은 파일 내용에 묶여, 파일이 바뀌면 다시 승인해야 실행됩니다.`}</p>}
  </div>;
}

function StatePill({ state, label }: { state: State; label?: string }) {
  return <span className="plugin-pill" data-tone={stateTone(state)}>{state === 'starting' ? <span className="plugin-spinner" aria-hidden="true" /> : <i aria-hidden="true" />}{label || stateLabel[state]}</span>;
}

// The on/off switch of a plugin (list row and detail header): a built-in plugin's own on/off; an installed one is on while approved
// (and plugins run), off revokes the approval.
function pluginOn(plugin: PluginInfo) {
  return plugin.builtin ? plugin.builtinEnabled !== false : ['starting', 'running', 'ready', 'error', 'stopped'].includes(plugin.state);
}
// Approving needs the plugin feature on; when it is off, turn it on first (two native dialogs, either can be cancelled).
function approvePlugin(plugin: PluginInfo, enabled: boolean, bridge: PluginsBridge) {
  return async () => {
    if (!enabled) { const next = await bridge.setEnabled(true); if (!next.enabled) return next; }
    return bridge.approve(plugin.folder);
  };
}
function switchPlugin(plugin: PluginInfo, enabled: boolean, bridge: PluginsBridge, run: Run, next: boolean) {
  const id = plugin.id;
  if (!id) return;
  if (plugin.builtin) run(`${plugin.folder}:switch`, () => bridge.setBuiltin(id, next));
  else if (!next) run(`${plugin.folder}:switch`, () => bridge.revoke(id));
  else run(`${plugin.folder}:switch`, plugin.state === 'off' ? () => bridge.setEnabled(true) : approvePlugin(plugin, enabled, bridge));
}

// One line per plugin in the list: what it is, what it adds and whether it runs. Everything else is on its detail page.
// The switch turns it on or off without opening the page; an off plugin is drawn dimmer.
function PluginRow({ plugin, busy, readOnly, updated, onOpen, onUpdate, onSwitch }: { plugin: PluginInfo; busy: string; readOnly: boolean; updated: boolean; onOpen(): void; onUpdate(): void; onSwitch(next: boolean): void }) {
  const on = pluginOn(plugin), switchable = Boolean(plugin.id) && !['invalid', 'incompatible'].includes(plugin.state);
  const left = plugin.state === 'incompatible' ? 0 : setupLeft(plugin), canUpdate = hasUpdate(plugin) && Boolean(plugin.id) && Boolean(plugin.update!.source) && plugin.update!.status !== 'needs-login';
  const updateStatus = plugin.update?.status;
  const updating = busy === `${plugin.folder}:update` || updateStatus === 'downloading' || updateStatus === 'installing';
  // A div, not a button: the update button inside it must not be a button within a button.
  return <div role="button" tabIndex={0} className="plugin-row setting-hit" data-tone={stateTone(plugin.state)} data-on={on} onClick={onOpen} aria-label={`${plugin.name} 열기`}
    onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onOpen(); } }}>
    <PluginMark plugin={plugin} />
    <span className="plugin-row-text">
      <span className="plugin-row-name"><strong>{plugin.name}</strong>{plugin.version && <span className="plugin-version">v{plugin.version}</span>}
        {plugin.apiVersion != null && <span className="plugin-tag">API v{plugin.apiVersion}</span>}
        {plugin.apiStatus === 'deprecated' && <span className="plugin-tag" data-tone="warn">{apiStatusLabel(plugin.apiStatus)}</span>}
        {plugin.dev && <span className="plugin-tag" data-tone="info">개발 중</span>}
        {left > 0 && <span className="plugin-tag" data-tone="warn">설정 {left}단계 남음</span>}
        {hasUpdate(plugin) && !canUpdate && <span className="plugin-tag" data-tone="info">{phoneOnly(plugin) ? '폰에서 업데이트할 수 있습니다' : `업데이트 v${plugin.update!.latest}`}</span>}
        {hasUpdate(plugin) && !canUpdate && <i className="plugin-new-dot" title="업데이트 있음" aria-label="업데이트 있음" />}</span>
      {plugin.description && <span className="plugin-row-desc">{plugin.description}</span>}
    </span>
    {canUpdate && <span className="plugin-row-update" onClick={event => event.stopPropagation()}>
      <BusyButton className="primary" busy={Boolean(busy) || updating || updateStatus === 'checking'} running={updating} icon="download" onClick={onUpdate}>업데이트 v{plugin.update!.latest}</BusyButton>
    </span>}
    {updated && <span className="plugin-row-updated" role="status"><Icon name="check" size={14} />업데이트 완료</span>}
    <StatePill state={plugin.state} label={plugin.state === 'incompatible' ? apiStatusLabel(plugin.apiStatus) : undefined} />
    {switchable && <input type="checkbox" role="switch" className="plugin-row-switch" aria-label={`${plugin.name} 사용`} checked={on} disabled={Boolean(busy) || readOnly}
      onClick={event => event.stopPropagation()} onChange={event => onSwitch(event.target.checked)} />}
    <Icon name="chevronRight" size={16} />
  </div>;
}

function Section({ title, hint, action, children }: { title: string; hint?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return <section className="plugin-section">
    {(title || hint || action) && <header><div><h4>{title}</h4>{hint && <p>{hint}</p>}</div>{action}</header>}
    {children}
  </section>;
}

function PluginDetail({ plugin, marketNotes, enabled, busy, notice, run, bridge: given, onBack }: { plugin: PluginInfo; marketNotes?: PluginNote[]; enabled: boolean; busy: string; notice: Notice | null; run: Run; bridge: PluginsBridge; onBack(): void }) {
  // The remote-access plugin over its own link is only looked at.
  const bridge = plugin.self ? { ...given, readOnly: true } : given;
  const id = plugin.id, tone = stateTone(plugin.state);
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { backRef.current?.focus(); }, []);
  const button = (step: string, label: string, action: () => Promise<PluginsState>, options: { primary?: boolean; icon?: IconName; title?: string; className?: string } = {}) =>
    <BusyButton className={[options.primary ? 'primary' : '', options.className ?? ''].join(' ')} busy={Boolean(busy)} running={busy === `${plugin.folder}:${step}`} icon={options.icon} title={options.title}
      onClick={() => run(`${plugin.folder}:${step}`, action)}>{label}</BusyButton>;
  const approve = approvePlugin(plugin, enabled, bridge);
  // The plugin's own notes. When the market serves a newer version its list is the longer one, and the one to read before updating.
  const own = plugin.notes ?? [];
  const notes = marketNotes?.length && (!own.length || versionAfter(marketNotes[0].version, own[0].version)) ? marketNotes : own;

  // The header switch (same as the one on the list row).
  const on = pluginOn(plugin);
  const toggle = (next: boolean) => switchPlugin(plugin, enabled, bridge, run, next);

  // What MoonerADE's own steps do, as buttons inside the guide.
  const adeButton = (step: AdeStep) => {
    if (!id) return null;
    if (bridge.readOnly) return <span className="plugin-muted">{plugin.self ? 'PC의 MoonerADE에서 할 수 있습니다.' : '제어 권한이 필요합니다.'}</span>;
    if (step === 'approve') return button('approve', plugin.state === 'changed' ? (enabled ? '다시 승인' : '켜고 다시 승인') : (enabled ? '승인하고 실행' : '켜고 승인'), approve, { primary: true, icon: 'check' });
    if (step === 'enable') return button('enable', '플러그인 사용 켜기', () => bridge.setEnabled(true), { primary: true, icon: 'check' });
    if (step === 'builtin') return button('builtin', '켜기', () => bridge.setBuiltin(id, true), { primary: true, icon: 'check' });
    if (step === 'apply') return button('apply', '지금 적용', () => bridge.restart(id), { icon: 'refresh' });
    if (step === 'reload') return bridge.reloadDev ? button('reload', '다시 불러오기', () => bridge.reloadDev!(id), { icon: 'refresh' }) : null;
    if (step === 'revert') return bridge.revertBuiltin ? button('revert', '앱 안 버전으로 되돌리기', () => bridge.revertBuiltin!(id), { icon: 'refresh' }) : null;
    return button('restart', step === 'start' ? '시작' : '다시 시작', () => bridge.restart(id), { icon: 'refresh' });
  };

  // While the plugin starts again (switched on, restarted, updated) its last view stays with its buttons held, instead of the
  // settings disappearing and coming back a moment later.
  const shown = useLastView(plugin), stale = shown.stale ? shown.view : null;
  const view = shown.view && id && hasContent(shown.view) ? shown.view : null;
  const held = busy || (stale ? `${plugin.folder}:starting` : '');
  const [values, setValue] = useFieldValues(view);
  const act = (action: string, item?: string) => {
    if (held) return;
    const submitted = { ...values };
    for (const field of view?.fields ?? []) if (field.type === 'password') setValue(field.key, '');
    if (id) run(`${plugin.folder}:action-${action}${item ? `-${item}` : ''}`, () => bridge.action(id, action, submitted, item));
  };
  const blocked = ['invalid', 'incompatible'].includes(plugin.state);
  const steps = blocked ? [] : guideSteps(plugin, stale);
  // Starting again does not undo a finished setup: the guide stays folded while it comes up, and after the app starts until the
  // plugin reports a step that really needs doing.
  const finished = steps.every(step => step.optional || step.background || step.status === 'done');
  const complete = finished || (rememberedDone(id) && settled(steps));
  const reporting = plugin.state === 'running' && Boolean(plugin.view?.setup);
  useEffect(() => {
    if (!id || !reporting) return;
    try { if (finished) localStorage.setItem(doneKey(id), '1'); else localStorage.removeItem(doneKey(id)); } catch { /* not kept */ }
  }, [id, reporting, finished]);
  // A plugin action's result is drawn under the buttons that ran it (ViewParts claims it); anything else, or one whose buttons are not
  // on screen, at the top. One the plugin already shows in its status line or a step is not repeated.
  const [claims, setClaims] = useState(0);
  const result = notice && !(view && repeats(view, notice.text)) ? notice : null;
  const slot = useMemo(() => ({ notice: result, claim: (by: number) => setClaims(count => count + by) }), [result]);
  // Not drawn under its buttons: floats at the bottom. A success goes by itself after a while, an error stays until closed or replaced.
  const [dismissed, setDismissed] = useState<Notice | null>(null);
  const floating = result && result !== dismissed && !(claims > 0 && result.step?.startsWith('action-')) ? result : null;
  useEffect(() => {
    if (!floating || floating.error) return;
    const timer = setTimeout(() => setDismissed(floating), 6000);
    return () => clearTimeout(timer);
  }, [floating]);
  // While setting up, what a step names is drawn inside that step; once everything is done it is all ordinary settings.
  const inSteps = complete ? null : stepParts(steps);

  return <>
    <nav className="plugin-nav">
      <button ref={backRef} type="button" className="plugin-back" onClick={onBack}><Icon name="arrowLeft" size={16} />플러그인</button>
    </nav>
    <header className="plugin-detail-head" data-tone={tone}>
      <PluginMark plugin={plugin} size="lg" />
      <div className="plugin-title">
        <div>
          <strong>{plugin.name}</strong>{plugin.version && <span className="plugin-version">v{plugin.version}</span>}
          <span className="plugin-tag" data-tone={plugin.builtin || plugin.dev ? 'info' : undefined}>{plugin.builtin ? '내장' : plugin.dev ? '개발 중' : '설치함'}</span>
          <StatePill state={plugin.state} label={plugin.state === 'incompatible' ? apiStatusLabel(plugin.apiStatus) : undefined} />
        </div>
        {plugin.description && <p>{plugin.description}</p>}
      </div>
      {id && !blocked && <input type="checkbox" role="switch" className="plugin-master" aria-label={`${plugin.name} 사용`} checked={on} disabled={Boolean(busy) || bridge.readOnly} onChange={event => toggle(event.target.checked)} />}
    </header>
    {plugin.state === 'invalid' && <Callout tone="error">{plugin.error ?? '플러그인을 읽을 수 없습니다.'}<small>plugin.json과 폴더 구성을 고친 뒤 목록의 다시 읽기를 누르세요.</small></Callout>}
    {plugin.state === 'incompatible' && <Callout tone="error">{plugin.error}</Callout>}
    {plugin.apiStatus === 'deprecated' && <Callout tone="warn">플러그인 API v{plugin.apiVersion} 지원이 종료될 예정입니다. 호환되는 새 버전이 있으면 업데이트하세요.</Callout>}
    {plugin.builtin && plugin.builtinUpdate && (plugin.builtinUpdate.waiting || plugin.builtinUpdate.from) && <section className="plugin-builtin-update" aria-label="내장 업데이트">
      {plugin.builtinUpdate.from && <div className="plugin-builtin-update-row"><span>앱에 들어 있는 v{plugin.builtinUpdate.from}보다 새로운 v{plugin.version}으로 실행 중입니다.</span>{adeButton('revert')}</div>}
      {plugin.builtinUpdate.waiting && <div className="plugin-builtin-update-row"><span>새 버전 v{plugin.builtinUpdate.waiting}을 받았습니다. 다음 앱 시작 때 적용됩니다.</span>{adeButton('apply')}</div>}
    </section>}
    {plugin.dev && plugin.devDir && <section className="plugin-builtin-update" aria-label="개발 폴더">
      <div className="plugin-builtin-update-row"><span>개발 폴더 <span className="mono">{plugin.devDir}</span>에서 실행합니다. 끄면 개발 폴더 목록에서 빠집니다.</span>{adeButton('reload')}</div>
    </section>}
    {view?.status && <StatusLine status={view.status} />}

    <ResultSlot.Provider value={slot}>
      {steps.length > 0 && <SetupGuide key={plugin.folder} steps={steps} complete={complete} readOnly={bridge.readOnly === true} adeButton={adeButton}
        content={step => step.view && view ? <ViewParts view={view} parts={step.view} values={values} setValue={setValue} busy={held} where={plugin.folder} act={act} /> : null} />}

      {view && id && <SettingsSection view={view} hide={inSteps} values={values} setValue={setValue} busy={held} where={plugin.folder} act={act} />}
    </ResultSlot.Provider>
    {plugin.settingsOnPc && <Section title="설정">
      <p className="plugin-muted">{plugin.self ? '원격 접속의 설정은 PC의 MoonerADE에서만 바꿉니다. 여기서 바꾸면 이 연결이 끊길 수 있습니다.' : '이 플러그인의 설정을 보고 바꾸려면 제어 권한이 필요합니다.'}</p>
    </Section>}
    {!view && id && !plugin.settingsOnPc && ['off', 'stopped', 'error'].includes(plugin.state) && <Section title="설정">
      <p className="plugin-muted">플러그인이 실행 중일 때 바꿀 수 있는 설정이 여기에 나옵니다.</p>
    </Section>}

    {plugin.state !== 'invalid' && (plugin.terminal || plugin.mcp || plugin.workspace) && <Section title="제공하는 기능">
      <Provides plugin={plugin} busy={busy} run={run} bridge={bridge} />
    </Section>}

    {notes.length > 0 && <Section title="변경 내역" hint={plugin.update?.available ? `지금 v${plugin.version}, 버전을 누르면 그 내용을 볼 수 있어요.` : undefined}>
      <PluginNotes notes={notes} installed={plugin.builtin ? null : plugin.version} />
    </Section>}

    <details className="plugin-about">
      <summary><Icon name="chevronRight" size={14} />자세한 정보</summary>
      <PluginFacts plugin={plugin} />
    </details>
    {/* Last in the page and held to the bottom of the view: wherever the page is scrolled it is seen, and it pushes nothing aside. */}
    {floating && <div className="plugin-float" key={`${floating.step}:${floating.text}`}><Callout tone={floating.error ? 'error' : 'ok'}
      action={<IconButton icon="x" tip="none" label="닫기" onClick={() => setDismissed(floating)} />}>{floating.text}</Callout></div>}
  </>;
}

// The view to draw: the live one, or while the plugin starts again the one it showed last (`stale`).
// Also kept once it runs again until its first view arrives, so the page does not empty for that moment.
function useLastView(plugin: PluginInfo): { view: PluginView | null; stale: boolean } {
  const last = useRef<PluginView | null>(null);
  const coming = plugin.state === 'starting' || plugin.state === 'running';
  if (plugin.state === 'running' && plugin.view) last.current = plugin.view;
  else if (!coming) last.current = null;
  if (plugin.view) return { view: plugin.view, stale: false };
  return coming && last.current ? { view: last.current, stale: true } : { view: null, stale: false };
}
// The plugin's status line or one of its steps already says this.
const repeats = (view: PluginView, text: string) => Boolean(text) && (Boolean(view.status?.text.includes(text)) || (view.setup ?? []).some(step => Boolean(step.detail?.includes(text))));
// Where a plugin action's result goes: the ViewParts holding that action's button draws it and tells PluginDetail so.
const ResultSlot = createContext<{ notice: Notice | null; claim(by: number): void } | null>(null);
const hasContent = (view: PluginView) => Boolean(view.status || view.qr || view.info.length || view.fields.length || view.actions.length || view.setup?.length || view.lists?.length);
type Parts = { fields: Set<string>; info: Set<string>; actions: Set<string>; qr: boolean };
// Everything the plugin's steps draw themselves.
function stepParts(steps: GuideStep[]): Parts {
  const parts: Parts = { fields: new Set(), info: new Set(), actions: new Set(), qr: false };
  for (const step of steps) if (step.view) {
    step.view.fields.forEach(key => parts.fields.add(key)); step.view.info.forEach(key => parts.info.add(key)); step.view.actions.forEach(key => parts.actions.add(key));
    if (step.view.qr) parts.qr = true;
  }
  return parts;
}
// Field values start from what the plugin reports and keep the user's edits until the plugin sends a new value.
// Taken over while rendering (not in an effect), so no frame shows the old values next to the new view.
function useFieldValues(view: PluginView | null): [Record<string, string>, (key: string, value: string) => void] {
  const reported = JSON.stringify([view?.formId, (view?.fields ?? []).map(field => [field.key, field.value])]);
  const fresh = () => Object.fromEntries((view?.fields ?? []).map(field => [field.key, field.value]));
  const [form, setForm] = useState(() => ({ reported, values: fresh() }));
  if (form.reported !== reported) setForm({ reported, values: fresh() });
  const values = form.reported === reported ? form.values : fresh();
  return [values, (key, value) => setForm(current => ({ ...current, values: { ...current.values, [key]: value } }))];
}

// "시작하기": every step from installing to the plugin's own setup, the one to do now open. Once done it folds into one
// line that can be opened again.
function SetupGuide({ steps, complete, readOnly, adeButton, content }: { steps: GuideStep[]; complete: boolean; readOnly: boolean; adeButton(step: AdeStep): ReactNode; content(step: GuideStep): ReactNode }) {
  const current = currentStep(steps);
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  // The step to do now opens by itself as the plugin moves on (decided while rendering, so the old step never shows open for a frame).
  const at = `${current?.id}:${current?.status}`, [seen, setSeen] = useState(at);
  if (seen !== at) { setSeen(at); setOpen(null); }
  const own = pluginSteps(steps);
  if (complete && own.length === 0) return null;
  const required = steps.filter(step => !step.optional), done = required.filter(step => step.status === 'done').length;
  // The step to do now came undone while later ones are still done (an account link that ended): say it is needed again.
  const again = Boolean(current && current.status === 'todo' && steps.slice(steps.indexOf(current) + 1).some(step => !step.optional && step.status === 'done'));
  if (complete && !shown) return <div className="plugin-guide-done">
    <span className="plugin-step-mark" data-status="done"><Icon name="check" size={14} /></span>
    <span><strong>설정을 마쳤습니다</strong><small>{own.length}개 단계 완료{!readOnly && ', 아래에서 설정을 바꿀 수 있습니다'}</small></span>
    <button type="button" className="plugin-link" onClick={() => setShown(true)}>단계 보기</button>
  </div>;
  return <section className="plugin-guide" aria-label="시작하기">
    <header>
      <div>
        <h4>{complete ? '설정 단계' : '시작하기'}</h4>
        <p>{complete ? '모든 단계를 마쳤습니다.' : current ? <>지금 할 일: <b>{current.label}</b></> : '플러그인이 실행되면 남은 단계를 확인합니다.'}</p>
      </div>
      <div className="plugin-guide-progress">
        <span>{done}/{required.length}</span>
        <span className="plugin-progress" role="progressbar" aria-valuemin={0} aria-valuemax={required.length} aria-valuenow={done} aria-label="설정 진행"><i style={{ width: `${required.length ? (done / required.length) * 100 : 100}%` }} /></span>
        {complete && <button type="button" className="plugin-link" onClick={() => setShown(false)}>접기</button>}
      </div>
    </header>
    <ol className="plugin-steps">
      {steps.map((step, index) => {
        const isCurrent = step === current, expanded = open === null ? isCurrent : open === step.id;
        const body = expanded ? content(step) : null, action = expanded && step.ade ? adeButton(step.ade) : null;
        return <li key={step.id} className="plugin-step" data-status={step.status} data-current={isCurrent || undefined}>
          <button type="button" className="plugin-step-head" aria-expanded={expanded} onClick={() => setOpen(expanded ? '' : step.id)}>
            <span className="plugin-step-mark" data-status={step.status}>{step.status === 'done' ? <Icon name="check" size={14} /> : step.status === 'error' ? '!' : step.status === 'active' ? <span className="plugin-spinner" aria-hidden="true" /> : index + 1}</span>
            <span className="plugin-step-label">{step.label}{step.optional && <span className="plugin-tag">선택</span>}</span>
            <span className="plugin-step-state">{isCurrent && again ? '다시 필요' : stepStateLabel(step, isCurrent)}</span>
            <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={16} />
          </button>
          {expanded && (step.detail || body || action) && <div className="plugin-step-body">
            {step.detail && <p className="plugin-step-detail">{step.detail}</p>}
            {step.status === 'pending' && <p className="plugin-muted">플러그인이 실행되면 이 단계를 여기서 진행합니다.</p>}
            {body}
            {action && <div className="plugin-actions">{action}</div>}
          </div>}
        </li>;
      })}
    </ol>
  </section>;
}

// The parts of the view a step names (`parts`), or everything else (`hide`). Enter in an input runs the one primary button.
// `noActions`: the buttons are drawn elsewhere (the header panel's bottom bar); Enter still runs the primary one.
function ViewParts({ view, parts, hide, values, setValue, busy, where, act, noActions = false }: { view: PluginView; parts?: ViewStep; hide?: Parts | null; values: Record<string, string>; setValue(key: string, value: string): void; busy: string; where: string; act(action: string, item?: string): void; noActions?: boolean }) {
  const [copied, setCopied] = useState('');
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  // In a step: what it names, in its order. Otherwise: everything the steps do not show.
  const pick = <T,>(items: T[], key: (item: T) => string | undefined, from: 'fields' | 'info' | 'actions') => parts
    ? parts[from].map(name => items.find(item => key(item) === name)).filter((item): item is T => item !== undefined)
    : items.filter(item => { const name = key(item); return !hide || !name || !hide[from].has(name); });
  const fields = pick(view.fields, field => field.key, 'fields'), info = pick(view.info, item => item.key, 'info'), actions = pick(view.actions, item => item.id, 'actions');
  const qr = view.qr && (parts ? parts.qr === true : !hide?.qr) ? view.qr : null;
  const primary = actions.filter(action => action.primary), buttons = noActions ? [] : actions;
  const slot = useContext(ResultSlot), mine = slot?.notice && buttons.some(action => slot.notice!.step === `action-${action.id}`) ? slot.notice : null;
  // Before paint, so the copy at the top never shows.
  useLayoutEffect(() => { if (!mine || !slot) return; slot.claim(1); return () => slot.claim(-1); }, [mine, slot]);
  if (!fields.length && !info.length && !buttons.length && !qr) return null;
  return <div className="plugin-parts">
    {qr && <div className="plugin-qr-row"><QrCode text={qr.value} label={qr.label} size={168} />{qr.label && <p>{qr.label}</p>}</div>}
    {info.length > 0 && <dl className="plugin-info">{info.map(item => <div key={item.label}>
      <dt>{item.label}</dt>
      <dd><span className={item.mono ? 'mono' : undefined}>{item.value || '—'}</span>
        {item.copy && item.value && <IconButton icon={copied === item.label ? 'check' : 'copy'} label={copied === item.label ? '복사했습니다' : `${item.label} 복사`} onClick={() => { copyText(item.value); setCopied(item.label); }} />}
      </dd>
    </div>)}</dl>}
    {(fields.length > 0 || buttons.length > 0) && <form className="plugin-form" onSubmit={event => { event.preventDefault(); if (primary.length === 1 && !busy) act(primary[0].id); }}>
      {fields.map(field => {
        const value = values[field.key] ?? '', set = (next: string) => setValue(field.key, next);
        const label = <span>{field.label}{field.required && <em className="plugin-required">필수</em>}</span>;
        const text = <span className="plugin-field-text">{label}{field.hint && <small>{field.hint}</small>}</span>; // title with its hint under it
        if (field.type === 'switch') return <label key={field.key} className="plugin-field plugin-field-switch">
          <input type="checkbox" role="switch" aria-label={field.label} checked={value === 'true'} onChange={event => set(String(event.target.checked))} />
          {text}
        </label>;
        // A folder path or a long text needs the width: its title goes above it.
        return <label key={field.key} className={`plugin-field${field.type === 'folder' || field.type === 'textarea' ? ' wide' : ''}`}>
          {text}
          {field.type === 'folder' ? <span className="plugin-folder"><input value={value} placeholder={field.placeholder} spellCheck={false} onChange={event => set(event.target.value)} /><button type="button" className="plugin-button" onClick={() => { void chooseFolder(field.label, value).then(path => { if (path) set(path); }).catch(() => {}); }}>폴더 선택</button></span>
            : field.type === 'textarea' ? <textarea rows={5} value={value} placeholder={field.placeholder} onChange={event => set(event.target.value)} />
            : field.type === 'select' && field.options
            ? <select value={value} onChange={event => set(event.target.value)}>{field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
            : <input type={field.type === 'number' ? 'number' : field.type === 'password' ? 'password' : 'text'} autoComplete={field.type === 'password' ? 'new-password' : undefined} inputMode={field.type === 'number' ? 'numeric' : undefined} value={value} placeholder={field.placeholder} spellCheck={false} aria-required={field.required || undefined} onChange={event => set(event.target.value)} />}
        </label>;
      })}
      {buttons.length > 0 && <div className="plugin-actions">
        {buttons.map(action => <BusyButton key={action.id} className={actionClass(action)} busy={Boolean(busy)} running={busy === `${where}:action-${action.id}`} onClick={() => act(action.id)}>{action.label}</BusyButton>)}
      </div>}
      {mine && <p className="plugin-result" data-tone={mine.error ? 'error' : 'ok'} role={mine.error ? 'alert' : 'status'}><Icon name={mine.error ? 'alert' : 'check'} size={14} /><span>{mine.text}</span></p>}
    </form>}
  </div>;
}

// What can be changed while the plugin runs: what the setup steps do not show, and the plugin's lists.
function SettingsSection({ view, hide, values, setValue, busy, where, act, standalone = false }: { view: PluginView; hide: Parts | null; values: Record<string, string>; setValue(key: string, value: string): void; busy: string; where: string; act(action: string, item?: string): void; standalone?: boolean }) {
  const parts = <ViewParts view={view} hide={hide} values={values} setValue={setValue} busy={busy} where={where} act={act} noActions={standalone} />;
  const lists = view.lists ?? [];
  const rest = Boolean(hide ? view.fields.some(field => !hide.fields.has(field.key)) || view.actions.some(action => !hide.actions.has(action.id)) || view.info.some(item => !item.key || !hide.info.has(item.key)) || (view.qr && !hide.qr)
    : view.fields.length || (!standalone && view.actions.length) || view.info.length || view.qr);
  if (!rest && !lists.length) return null;
  return <Section title={standalone ? '' : '설정'} hint={standalone ? undefined : hide ? '설정 단계 밖에서 바꿀 수 있는 것입니다.' : '바꿀 수 있는 설정입니다. 바꾼 뒤 저장 버튼을 누르세요.'}>
    {rest && <div className="plugin-body">{parts}</div>}
    {lists.map(list => <div key={list.id} className="plugin-list-group">
      <h5>{list.title}{list.items.length > 0 && <span className="plugin-count">{list.items.length}</span>}</h5>
      {list.items.length === 0 ? <p className="plugin-muted plugin-list-empty">{list.empty || '없습니다.'}</p>
        : <ul className="plugin-items">{list.items.map(item => <li key={item.id}>
          <div className="plugin-item-text">
            <span><strong>{item.label}</strong>{item.tag && <span className="plugin-tag" data-tone={item.tag.tone}>{item.tag.text}</span>}</span>
            {item.detail && <small>{item.detail}</small>}
          </div>
          {item.actions.length > 0 && <div className="plugin-item-actions">{item.actions.map(action =>
            <BusyButton key={action.id} className={actionClass(action)} busy={Boolean(busy)} running={busy === `${where}:action-${action.id}-${item.id}`} onClick={() => act(action.id, item.id)}>{action.label}</BusyButton>)}</div>}
        </li>)}</ul>}
    </div>)}
  </Section>;
}

const MODES: { mode: UpdateMode; label: string; hint: string }[] = [
  { mode: 'auto', label: '자동', hint: '새 버전을 확인 창 없이 설치합니다. 새 권한이 필요하면 묻습니다.' },
  { mode: 'notify', label: '알림 후 설치', hint: '새 버전이 나오면 알리고, 설치는 확인 창에서 합니다.' },
  { mode: 'manual', label: '수동', hint: '직접 확인할 때만 새 버전을 찾습니다.' }
];
function UpdatePolicyMenu({ mode, busy, onChange }: { mode: UpdateMode; busy: boolean; onChange(mode: UpdateMode): void }) {
  const id = useId(), anchor = `--plugin-policy-${id.replace(/:/g, '')}`;
  const popover = useRef<HTMLDivElement>(null);
  return <>
    <button type="button" className="icon-btn" aria-label="플러그인 업데이트 방식" data-tip="플러그인 업데이트 방식"
      popoverTarget={id} style={{ anchorName: anchor } as CSSProperties} disabled={busy}><Icon name="more" /></button>
    <div ref={popover} id={id} popover="auto" className="split-menu plugin-update-policy" style={{ positionAnchor: anchor } as CSSProperties}>
      <fieldset>
        <legend>모든 플러그인 업데이트 방식</legend>
        {MODES.map(option => <label key={option.mode}>
          <input type="radio" name={id} value={option.mode} checked={mode === option.mode} disabled={busy}
            onChange={() => { popover.current?.hidePopover(); onChange(option.mode); }} />
          <span><strong>{option.label}</strong><small>{option.hint}</small></span>
        </label>)}
      </fieldset>
    </div>
  </>;
}

// MoonerADE Hub sign-in, on the 정보 page. The plugin market (플러그인 › 마켓) appears only after signing in here.
export function HubSignIn({ hub, bridge }: { hub: HubState | null | undefined; bridge: PluginsBridge | undefined }) {
  const [busy, setBusy] = useState(''), [error, setError] = useState<string | null>(null);
  if (!bridge?.signInHub || !bridge.signOutHub || !bridge.cancelHubSignIn || !hub?.available) return null;
  const run = (key: string, step: () => Promise<PluginsState>) => { setBusy(key); setError(null); void step().then(undefined, (failed: Error) => setError(errorText(failed))).finally(() => setBusy('')); };
  return <>
    <Row title="Hub 계정 로그인" hint={hub.signedIn ? (hub.locked ? `${hub.account ?? '계정'}으로 로그인되어 있지만 저장된 로그인 정보를 열 수 없습니다. 키체인 접근을 허용하면 다시 쓸 수 있습니다.` : `${hub.account ?? '계정'}으로 로그인되어 있습니다. 플러그인 › 마켓에서 Hub의 플러그인을 설치합니다.`) : 'MoonerADE의 추가 기능을 이용하기 위해서는 로그인이 필요합니다. 계정 생성은 개발자에게 별도 문의가 필요합니다.'}>
      {hub.signedIn
        ? <BusyButton busy={Boolean(busy)} running={busy === 'hub:signout'} onClick={() => run('hub:signout', () => bridge.signOutHub!())}>로그아웃</BusyButton>
        : hub.device
          ? <BusyButton busy={Boolean(busy)} running={busy === 'hub:cancel'} onClick={() => run('hub:cancel', () => bridge.cancelHubSignIn!())}>취소</BusyButton>
          : <BusyButton className="primary" busy={Boolean(busy)} running={busy === 'hub:signin'} icon="person" onClick={() => run('hub:signin', () => bridge.signInHub!())}>Hub 로그인</BusyButton>}
    </Row>
    {!hub.signedIn && hub.device && <Callout tone="info">{hub.device.userCode
      ? <>브라우저에서 MoonerADE Hub에 로그인하고 코드 <b className="mono">{hub.device.userCode}</b>를 입력해 승인하세요. <button type="button" className="plugin-link" onClick={() => copyText(hub.device!.userCode!)}>코드 복사</button></>
      : '브라우저에서 MoonerADE Hub에 로그인하고 승인하세요.'}{bridge.remote && hub.device.userCode && <> <button type="button" className="plugin-link" onClick={() => window.open(hub.device!.verifyUrl, '_blank', 'noopener')}>로그인 페이지 열기</button></>}</Callout>}
    {(error || (hub.error && !hub.locked)) && <Callout tone="error">{error ?? hub.error}</Callout>}
  </>;
}


// Each thing the plugin adds, spelled out: its commands, its MCP tools (each can be turned off) and what it may do.
function Provides({ plugin, busy, run, bridge }: { plugin: PluginInfo; busy: string; run: Run; bridge: PluginsBridge }) {
  const blocks: ReactNode[] = [];
  if (plugin.terminal) {
    const env = plugin.env ?? [];
    blocks.push(<div key="terminal" className="plugin-cap">
      <span className="plugin-cap-icon"><Icon name="terminal" size={16} /></span>
      <div className="plugin-cap-text">
        <strong>터미널 명령</strong>
        {(plugin.commands?.length ?? 0) > 0 && <div className="plugin-chips">{plugin.commands!.map(command => <code key={command}>{command}</code>)}</div>}
        {(env.length > 0 || plugin.envPrefix) && <p className="plugin-muted">환경 변수 {env.length ? env.map(name => <code key={name}>{name}</code>) : <code>{plugin.envPrefix}*</code>}</p>}
      </div>
    </div>);
  }
  if (plugin.slash?.length) blocks.push(<div key="slash" className="plugin-cap">
    <span className="plugin-cap-icon"><Icon name="chat" size={16} /></span>
    <div className="plugin-cap-text">
      <strong>채팅 명령</strong>
      <div className="plugin-chips">{plugin.slash.map(name => <code key={name}>/{name}</code>)}</div>
    </div>
  </div>);
  if (plugin.mcp) blocks.push(<McpTools key="mcp" plugin={plugin} busy={busy} run={run} bridge={bridge} />);
  if (plugin.workspace) blocks.push(<div key="workspace" className="plugin-cap">
    <span className="plugin-cap-icon"><Icon name="layers" size={16} /></span>
    <div className="plugin-cap-text">
      <strong>프로젝트/터미널 사용</strong>
      <p>{plugin.id === 'ade-control' ? '에이전트의 요청대로 탭과 분할, 메뉴와 설정을 바꿉니다.' : plugin.builtin ? '열린 채팅을 읽고 메시지를 보냅니다.' : '이 PC의 프로젝트와 터미널을 열고 조작합니다.'}</p>
    </div>
  </div>);
  return <div className="plugin-caps">{blocks}</div>;
}

function McpTools({ plugin, busy, run, bridge }: { plugin: PluginInfo; busy: string; run: Run; bridge: PluginsBridge }) {
  const id = plugin.id!, tools = plugin.tools;
  const serverOn = tools?.enabled !== false;
  const list = tools?.list ?? null;
  const working = Boolean(busy) || bridge.readOnly === true;
  const set = (change: { tool?: string; enabled: boolean } | { autoApprove: boolean }, step: string) => run(`${plugin.folder}:${step}`, () => bridge.setMcp(id, change));
  const onCount = list ? list.filter(tool => tool.enabled).length : 0;
  const running = plugin.state === 'running';

  let body: ReactNode;
  if (list && list.length > 0) body = <ul className={`plugin-tools${serverOn ? '' : ' off'}`}>{list.map(tool => <li key={tool.name} className="plugin-tool">
    <div className="plugin-tool-text">
      <div className="plugin-tool-name">
        <code>{tool.name}</code>
        {tool.title && <span>{tool.title}</span>}
        {tool.readOnly && <span className="plugin-tag" data-tone="ok">읽기 전용</span>}
        {tool.destructive && <span className="plugin-tag" data-tone="warn">변경 작업</span>}
      </div>
      {tool.description && <ToolDescription text={tool.description} />}
      {tool.params.length > 0 && <p className="plugin-tool-params">인자 {tool.params.map(param => <code key={param.name} title={param.required ? '필수' : undefined}>{param.name}{param.required ? '' : '?'}</code>)}</p>}
    </div>
    <input type="checkbox" role="switch" aria-label={`${tool.name} 도구 사용`} checked={tool.enabled} disabled={working || !serverOn}
      onChange={event => set({ tool: tool.name, enabled: event.target.checked }, `tool-${tool.name}`)} />
  </li>)}</ul>;
  else if (list) body = <p className="plugin-muted">MCP 서버가 도구를 하나도 알려 주지 않았습니다.</p>;
  else if (tools?.status === 'loading') body = <p className="plugin-muted plugin-loading"><span className="plugin-spinner" aria-hidden="true" />도구 목록을 불러오는 중…</p>;
  else if (tools?.status === 'error') body = null;
  else if (!running) body = <p className="plugin-muted">실행하면 도구 목록이 나옵니다.</p>;
  else if (!tools?.offered) body = <p className="plugin-muted">설정을 마치면 도구 목록이 나옵니다.</p>;
  else body = <p className="plugin-muted">도구 목록을 아직 불러오지 않았습니다.</p>;

  return <div className="plugin-cap plugin-cap-mcp">
    <span className="plugin-cap-icon"><Icon name="bot" size={16} /></span>
    <div className="plugin-cap-text">
      <div className="plugin-cap-head">
        <div>
          <strong>에이전트 도구 (MCP)</strong>
          <p>{plugin.mcpChatOnly ? '채팅' : '터미널과 채팅'}의 AI 에이전트에 <code>{plugin.mcp}</code> 서버를 줍니다. 새로 시작하는 에이전트부터 적용됩니다.</p>
        </div>
        <div className="plugin-cap-controls">
          {running && tools?.offered && !bridge.readOnly && <IconButton icon="refresh" label="도구 목록 다시 불러오기" disabled={working || tools.status === 'loading'} onClick={() => run(`${plugin.folder}:tools`, () => bridge.refreshTools(id))} />}
          <input type="checkbox" role="switch" aria-label="MCP 서버 사용" checked={serverOn} disabled={working} onChange={event => set({ enabled: event.target.checked }, 'mcp')} />
        </div>
      </div>
      {serverOn && list && onCount < list.length && <p className="plugin-muted">도구 {list.length}개 중 {onCount}개 사용</p>}
      {/* Built-in plugins decide this themselves; for one the person installed, only they turn it on. */}
      {serverOn && !plugin.builtin && <label className="plugin-tool-ask"><input type="checkbox" checked={tools?.autoApprove === true} disabled={working} onChange={event => set({ autoApprove: event.target.checked }, 'auto')} />에이전트가 이 도구를 쓸 때 묻지 않기</label>}
      {tools?.status === 'error' && <Callout tone="error">{tools.error ?? '도구 목록을 불러오지 못했습니다.'}</Callout>}
      {body}
    </div>
  </div>;
}

// Long descriptions start folded to two lines.
function ToolDescription({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 140 || text.includes('\n');
  return <p className={`plugin-tool-desc${long && !open ? ' folded' : ''}`}>
    {text}
    {long && <button type="button" className="plugin-link" onClick={() => setOpen(value => !value)}>{open ? '접기' : '더 보기'}</button>}
  </p>;
}

function PluginFacts({ plugin }: { plugin: PluginInfo }) {
  const [copied, setCopied] = useState('');
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const rows: { label: string; value: string; copy?: boolean }[] = [
    { label: 'id', value: plugin.id ?? '—' },
    { label: '버전', value: plugin.version ?? '—' },
    ...(plugin.apiVersion != null ? [{ label: '플러그인 API', value: `v${plugin.apiVersion}` }] : []),
    // A remote device is not told where the PC keeps it.
    ...(plugin.builtin || plugin.self === undefined ? [{ label: '폴더', value: plugin.builtin ? 'MoonerADE에 포함됨' : plugin.devDir ?? plugin.folder }] : []),
    ...(plugin.hash ? [{ label: 'SHA-256', value: plugin.hash, copy: true }] : [])
  ];
  return <dl className="plugin-info">{rows.map(row => <div key={row.label}>
    <dt>{row.label}</dt>
    <dd><span className="mono">{row.value}</span>
      {row.copy && <IconButton icon={copied === row.label ? 'check' : 'copy'} label={copied === row.label ? '복사했습니다' : `${row.label} 복사`} onClick={() => { copyText(row.value); setCopied(row.label); }} />}
    </dd>
  </div>)}</dl>;
}
