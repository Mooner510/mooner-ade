import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Icon } from './Icon';
import { errorText, pushError } from './errors';
import { api } from './api';
import { call, can, isRemote } from './transport';

const countdownPositionLabels = {
  'top-left': '왼쪽 위', 'middle-left': '왼쪽 중앙', 'bottom-left': '왼쪽 아래',
  'top-center': '중앙 위', 'middle-center': '중앙', 'bottom-center': '중앙 아래',
  'top-right': '오른쪽 위', 'middle-right': '오른쪽 중앙', 'bottom-right': '오른쪽 아래',
};
export type CountdownPosition = keyof typeof countdownPositionLabels;
export const countdownPositionOptions = Object.entries(countdownPositionLabels).map(([value, label]) => ({ value, label }));

// What the PC's updater is doing (apps/desktop/src/updater.js): the same on the PC (its bridge) and on a remote device (the `app/update` event).
export type UpdateStatus =
  | { kind: 'progress'; text: string; fraction: number | null }
  | { kind: 'ready'; version: string; onQuit: boolean }
  | { kind: 'countdown'; restartAt: number; position?: CountdownPosition; version?: string }
  | { kind: 'restarting'; version?: string }
  | { kind: 'error'; version?: string; message: string }
  | null;

// The PC's update settings (main.js readUpdatePreferences): look for new versions, take them without asking, the beta channel, where the countdown is.
export type UpdatePrefs = { beta: boolean; detect: boolean; auto: boolean; countdownPosition: CountdownPosition };

type UpdatesBridge = {
  prefs(): Promise<UpdatePrefs>;
  setPrefs(patch: Partial<UpdatePrefs>): Promise<UpdatePrefs>;
  status(): Promise<UpdateStatus>;
  onStatus(listener: (status: UpdateStatus) => void): () => void;
  apply(): Promise<string>;
  skipCountdown?(): Promise<boolean>;
  preBuildStatus?(branch?: string): Promise<PreBuildStatus | null>;
  setPreFollow?(branch: string | null): Promise<string | null>;
};

// Whether the newest pre-beta build of a branch (apps/desktop/src/updater.js preBuildStatus) can be installed now: `switch` is a lower version
// of another branch than the one running. `running`: the branch this app was built from, when known; `follow`: the branch followed, if any.
export type PreBuildStatus = { state: 'unsupported' | 'none' | 'older' | 'available' | 'switch' | 'error'; version: string | null; current: string; branch?: string; running?: string | null; follow?: string | null; message?: string };

export const updatesBridge = () => (window as unknown as { adeDesktop?: { updates?: UpdatesBridge } }).adeDesktop?.updates;

// The update settings, read and changed the same way on the PC and on a remote device (`app/update-prefs`). null while unknown or not offered.
export function useUpdatePrefs() {
  const bridge = updatesBridge();
  const remote = isRemote && can('app/update-prefs');
  const [prefs, setPrefs] = useState<UpdatePrefs | null>(null), [saving, setSaving] = useState(false);
  useEffect(() => {
    if (bridge) void bridge.prefs().then(setPrefs, () => {});
    else if (remote) void call<UpdatePrefs>('app/update-prefs').then(setPrefs, () => {});
  }, [bridge, remote]);
  const editable = Boolean(bridge) || (remote && can('app/update-prefs/set'));
  const change = useCallback((patch: Partial<UpdatePrefs>) => {
    if (!editable) return;
    setSaving(true);
    setPrefs(previous => previous && { ...previous, ...patch });
    const saved = bridge ? bridge.setPrefs(patch) : call<UpdatePrefs>('app/update-prefs/set', patch);
    void saved.then(setPrefs, error => { pushError('shell', errorText(error)); void (bridge ? bridge.prefs() : call<UpdatePrefs>('app/update-prefs')).then(setPrefs, () => {}); }).finally(() => setSaving(false));
  }, [bridge, editable]);
  return { prefs, editable, saving, change };
}

// ---- a remote device: the PC's update as its events tell it ------------------------------------------------------------------
let remoteStatus: UpdateStatus = null;
const remoteListeners = new Set<() => void>();
const tell = () => { for (const listener of remoteListeners) listener(); };
export function setRemoteUpdate(value: unknown) {
  remoteStatus = value && typeof value === 'object' && typeof (value as { kind?: unknown }).kind === 'string' ? value as UpdateStatus : null;
  tell();
}
// The link came back: the PC that answers now may be the restarted one, with nothing in progress. What it says now replaces what was shown.
export function remoteUpdateReconnected() {
  if (!isRemote || !can('app/update-status')) return;
  const before = remoteStatus;
  if (before?.kind === 'restarting' || before?.kind === 'countdown') { remoteStatus = null; tell(); }
  if (before) void call<{ state?: unknown }>('app/update-status').then(value => setRemoteUpdate(value?.state ?? null), () => {});
}
const useRemoteUpdate = () => useSyncExternalStore(listener => { remoteListeners.add(listener); return () => { remoteListeners.delete(listener); }; }, () => remoteStatus);

// The seconds left until the restart, counted down on this screen (the same number on the floating countdown and the sidebar card).
function useCountdownSeconds(restartAt: number) {
  const readSeconds = () => Math.max(0, Math.ceil((restartAt - Date.now()) / 1000));
  const [seconds, setSeconds] = useState(readSeconds);
  useEffect(() => {
    setSeconds(readSeconds());
    const timer = window.setInterval(() => setSeconds(readSeconds()), 100);
    return () => window.clearInterval(timer);
  }, [restartAt]);
  return seconds;
}

function RestartCountdown({ restartAt, position = 'middle-center', remote = false }: { restartAt: number; position?: CountdownPosition; remote?: boolean }) {
  const card = useRef<HTMLDivElement>(null);
  const [vertical, horizontal] = position.split('-');
  const seconds = useCountdownSeconds(restartAt);
  useEffect(() => {
    const element = card.current!;
    element.showPopover();
    return () => element.hidePopover();
  }, [restartAt]);
  return <div ref={card} popover="manual" className="update-countdown" id="ade-update-countdown" data-vertical={vertical} data-horizontal={horizontal}>
    <div key={seconds} className="update-countdown-number" role="timer" aria-label={`${seconds}초`}>{seconds}</div>
    <span role="status">{remote ? '업데이트를 적용하기 위해 PC의 앱을 다시 시작합니다.' : '업데이트를 적용하기 위해 앱을 다시 시작합니다.'}</span>
  </div>;
}

// The PC's sidebar card while the countdown runs: the seconds left, and "즉시 업데이트" to end the wait now (the floating countdown takes no clicks).
function RestartNow({ restartAt, compact, skip }: { restartAt: number; compact: boolean; skip: (() => Promise<boolean>) | null }) {
  const seconds = useCountdownSeconds(restartAt), [skipping, setSkipping] = useState(false);
  const label = `${seconds}초 뒤 다시 시작`;
  return <div className="sidebar-update countdown" id="ade-update-restart-now" data-tip={compact ? label : undefined}>
    {!compact && <span role="status">{label}</span>}
    {skip && <button type="button" className="sidebar-update-apply" id="ade-update-now" aria-label="즉시 업데이트" data-tip={compact ? `${label}\n즉시 업데이트` : undefined} disabled={skipping} onClick={() => {
      setSkipping(true);
      void skip().catch(error => { setSkipping(false); pushError('shell', errorText(error)); });
    }}><Icon name="update" size={16} />{!compact && '즉시 업데이트'}</button>}
  </div>;
}

// A remote device while the PC restarts into the new version: nothing it shows can be used until the PC is back (then the window or app reloads it).
// The screen covers everything and the link coming back is the only thing that lifts it: a PC that does not come back (the update failed to start, the PC is off)
// would leave the device under it for good, so after a while it can be closed (the link's own screens then say what is wrong).
const UPDATING_CLOSABLE_MS = 90_000;
function UpdatingScreen({ version }: { version?: string }) {
  const [closable, setClosable] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setClosable(true), UPDATING_CLOSABLE_MS); return () => clearTimeout(timer); }, []);
  return <div className="update-restarting" id="ade-update-restarting" role="status" aria-live="polite">
    <span className="update-restarting-spinner" aria-hidden="true" />
    <b>이 기기가 업데이트 중입니다</b>
    <span>{version ? `v${version} 버전으로 다시 시작하고 있습니다. ` : ''}끝나면 자동으로 다시 연결됩니다.</span>
    {closable && <><span>오래 걸리고 있습니다. PC가 켜져 있는지 확인해 주세요.</span><button type="button" onClick={() => setRemoteUpdate(null)}>닫기</button></>}
  </div>;
}

// Mounted once at the root on a remote device: the PC's countdown, the restart screen, and a failed update said once.
export function RemoteUpdateLayer() {
  const status = useRemoteUpdate();
  const told = useRef('');
  useEffect(() => {
    if (status?.kind !== 'error' || told.current === status.message) return;
    told.current = status.message;
    pushError('shell', status.message);
  }, [status]);
  if (!isRemote) return null;
  if (status?.kind === 'countdown') return <RestartCountdown restartAt={status.restartAt} position={status.position} remote />;
  if (status?.kind === 'restarting') return <UpdatingScreen version={status.version} />;
  return null;
}

export function AppUpdate({ compact }: { compact: boolean }) {
  const updates = updatesBridge();
  const remote = useRemoteUpdate();
  const [local, setLocal] = useState<UpdateStatus>(null), [applying, setApplying] = useState(false);
  useEffect(() => {
    if (!updates) return;
    let received = false;
    const unsubscribe = updates.onStatus(value => { received = true; setLocal(value); });
    void updates.status().then(value => { if (!received) setLocal(value); }, () => {});
    return () => { received = true; unsubscribe(); };
  }, [updates]);
  // An update already put into the files while this app keeps running the old version (the server read its version at start): the one thing a restart does.
  const [restart, setRestart] = useState<string | null>(null);
  useEffect(() => {
    if (!updates) return;
    const check = () => { void api<{ restart: string | null }>('app/version').then(value => setRestart(value.restart), () => {}); };
    check();
    const timer = window.setInterval(check, 5 * 60_000);
    addEventListener('focus', check);
    return () => { window.clearInterval(timer); removeEventListener('focus', check); };
  }, [updates]);
  const status = updates ? local : isRemote ? remote : null;
  if (!updates && !isRemote) return null;
  if (!status && restart) {
    const label = `v${restart} 설치됨`, hint = '재시작해야 적용됩니다';
    return <div className="sidebar-update restart" id="ade-update-restart" role="status" data-tip={compact ? `${label}\n${hint}` : undefined}>
      {compact ? <Icon name="update" size={16} /> : <span title={hint}>{label}, {hint}</span>}
    </div>;
  }
  if (!status || status.kind === 'error' || status.kind === 'restarting') return null;
  // A remote device draws the countdown at the root (RemoteUpdateLayer), over whatever screen it shows.
  if (status.kind === 'countdown') return updates ? <>
    <RestartCountdown restartAt={status.restartAt} position={status.position} />
    <RestartNow restartAt={status.restartAt} compact={compact} skip={updates.skipCountdown ? () => updates.skipCountdown!() : null} />
  </> : null;
  if (status.kind === 'ready') {
    const label = `v${status.version} 업데이트 준비 완료${status.onQuit ? ', 종료 시 적용' : ''}`;
    const apply = updates ? () => updates.apply() : can('app/update') ? () => call('app/update', { force: true }) : null;
    return <div className="sidebar-update ready" id="ade-update-ready">
      {!compact && <span role="status">{label}</span>}
      {apply && <button type="button" className="sidebar-update-apply" aria-label="업데이트 지금 적용" data-tip={compact ? `${label}\n지금 적용` : undefined} disabled={applying} onClick={() => {
        setApplying(true);
        void apply().catch(error => pushError('shell', errorText(error))).finally(() => setApplying(false));
      }}><Icon name="update" size={16} />{!compact && '지금 적용'}</button>}
    </div>;
  }
  const { fraction } = status;
  const value = fraction !== null && Number.isFinite(fraction) ? Math.round(Math.max(0, Math.min(1, fraction)) * 100) : null;
  return <div className="sidebar-update" id="ade-update-progress" data-tip={compact ? status.text : undefined}>
    <div className="sidebar-update-label">
      {compact ? <Icon name="download" size={16} /> : <span title={status.text}>{status.text}</span>}
      {value !== null && <span className="sidebar-update-percent" aria-hidden="true">{value}%</span>}
    </div>
    <div className="sidebar-update-track" role="progressbar" aria-label={status.text} aria-valuenow={value ?? undefined}>
      <div style={value === null ? undefined : { width: `${value}%` }} />
    </div>
  </div>;
}
