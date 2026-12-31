// How the UI reaches the ADE server. In the desktop window (and a browser on the same PC) that is `POST /api/<action>` plus one
// `/ws` socket on this origin. On a phone the same UI runs inside the MoonerADE app, which loads this bundle from the PC through
// the remote-access plugin; there every request goes through the app's end-to-end encrypted link instead (docs/REMOTE_UI.md).
// Everything that talks to the server goes through here, so the rest of the UI does not know which one it is in.

import { keyboardImageFile } from './clipboard-image.ts';

export class ApiError extends Error {
  code: string;
  files?: string[];
  constructor(code: string, message: string, files?: string[]) { super(message); this.code = code; this.files = files; }
}

// What the PC told the phone it may do (the plugin's `hello`): actions and socket messages outside these lists are refused there.
export type RemoteHello = { scope: 'view' | 'control'; api: string[]; messages: string[]; features: string[]; session?: string; host?: { name?: string; platform?: string } };

// The app injects `AdeRemoteNative` into this page only (an Android web message listener: the main frame of the app's own origin, so
// a chat's sandboxed UI frame never gets it) and passes what the PC said in the URL: `#remote=<base64url JSON of the hello>`.
// App → page, besides the replies: {k:'image', mime, data} (a picture the keyboard put into the focused text field) or {k:'image', error}.
// Page → app: {k:'call', id, action, input} · {k:'connect'} · {k:'send', message} · {k:'copy', text} · {k:'clip-read', id} · {k:'haptic', kind?} · {k:'vibrate', event} · {k:'open-device-settings'} · {k:'open-terminal', …} · {k:'open-console', …} · {k:'close'} · {k:'back', handled}
// App → page: {k:'result', id, ok, value | error} · {k:'message', text} · {k:'state', open} · {k:'back'} · {k:'clip', id, clip | error}
// `client` is set by a desktop window's preload (another PC's ADE shown in a window of this PC); the phone app does not set it.
type Native = { client?: string; videoStream?: boolean; postMessage(text: string): void; addEventListener(type: 'message', listener: (event: { data: string }) => void): void };
const native = (globalThis as unknown as { AdeRemoteNative?: Native }).AdeRemoteNative;

function readHello(): RemoteHello | null {
  if (!native || typeof location === 'undefined') return null;
  const encoded = new URLSearchParams(location.hash.slice(1)).get('remote');
  try {
    const value = JSON.parse(decodeURIComponent(escape(atob((encoded ?? '').replace(/-/g, '+').replace(/_/g, '/')))));
    return { scope: value.scope === 'control' ? 'control' : 'view', api: value.api ?? [], messages: value.messages ?? [], features: value.features ?? [], session: typeof value.session === 'string' ? value.session : undefined, host: value.host };
  } catch { return { scope: 'view', api: [], messages: [], features: [] }; }
}
export const hello = readHello();
export const isRemote = Boolean(native && hello);
// What shows this page: the phone app, or a window of another PC's MoonerADE. Fonts and the green frame differ (mobile.css, style.css).
export const remoteClient: 'phone' | 'desktop' | null = isRemote ? (native?.client === 'desktop' ? 'desktop' : 'phone') : null;
export const remoteVideoStream = remoteClient === 'desktop' ? native?.videoStream === true
  : remoteClient === 'phone' && new URLSearchParams(location.hash.slice(1)).get('videoStream') === '1';
const allowedApi = new Set(hello?.api ?? []), allowedMessages = new Set(hello?.messages ?? []);
// The desktop window may do everything; a phone only what its PC allows, so the UI can hide what would only be refused.
export const can = (action: string) => !hello || allowedApi.has(action);
export const canSend = (type: string) => !hello || allowedMessages.has(type);
// A phone paired for viewing: it sees everything live but changes nothing.
export const readOnly = Boolean(hello && hello.scope !== 'control');
// Data saving (docs/REMOTE_UI.md, "데이터 절약"): a remote device always gets only what is on its screen and fetches the rest when it is opened.
// An older PC or plugin (no `session/lazy`) sends everything whole.
export const dataSaver = isRemote && can('session/lazy');
// Whether this device pays for what it downloads: mobile data, or a Wi-Fi marked as metered. Only pictures, videos and code colours go by it. The phone app says it in
// its launch URL and again whenever the network changes (`{k:'network', metered}`); an app too old to say so counts as metered, a window on a PC never is.
let meteredNow = remoteClient === 'phone' && new URLSearchParams(location.hash.slice(1)).get('metered') !== '0';
const meteredWatchers = new Set<() => void>();
export const isMetered = () => meteredNow;
export const onMetered = (watcher: () => void) => { meteredWatchers.add(watcher); return () => { meteredWatchers.delete(watcher); }; };
// The stylesheet hides what such a phone could only be refused (mobile.css, [data-remote]).
if (hello && typeof document !== 'undefined') { document.documentElement.dataset.remote = hello.scope; if (remoteClient) document.documentElement.dataset.remoteClient = remoteClient; }

// The other end of gzipReply (apps/local-server/src/remote-ui.js): a reply that came as {encoding: 'gzip', data: base64} is unpacked; anything else is returned as it is.
export const canGunzip = typeof DecompressionStream === 'function';
export async function gunzipReply<T>(reply: unknown): Promise<T> {
  const packed = reply as { encoding?: string; data?: string } | null;
  if (packed?.encoding !== 'gzip' || typeof packed.data !== 'string') return reply as T;
  const bytes = Uint8Array.from(atob(packed.data), char => char.charCodeAt(0));
  return JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
}

const post = (value: object) => native!.postMessage(JSON.stringify(value));
if (remoteClient === 'phone') post({ k: 'booting' });
let painted = false;
export function phoneScreenReady() {
  if (remoteClient !== 'phone' || painted) return;
  painted = true;
  post({ k: 'ready' });
}
const pending = new Map<string, { resolve(value: any): void; reject(error: Error): void }>();
const clipWaiters = new Map<string, (value: { error?: string; clip?: unknown }) => void>();
// Who takes a picture the keyboard inserted: the chat input that has the focus answers true. Nobody does: the page says so.
const imageSinks = new Set<(file: File) => boolean>();
export const onRemoteImage = (sink: (file: File) => boolean) => { imageSinks.add(sink); return () => { imageSinks.delete(sink); }; };
// Whether the link to the PC is up, for what waits to ask again (a picture whose link dropped).
let linked = true;
const linkWatchers = new Set<() => void>();
export const isLinked = () => linked;
export const onLinked = (watcher: () => void) => { linkWatchers.add(watcher); return () => { linkWatchers.delete(watcher); }; };
// What a request fails with when the link, not the PC, is the reason: the same request may work on the next one. While the link is down, whatever it fails with.
const LINK_LOST = new Set(['REMOTE_DISCONNECTED', 'REMOTE_TIMEOUT', 'DISCONNECTED', 'TIMEOUT', 'REFRESH', 'REST', 'SESSION_EXPIRED', 'BACKLOG', 'GOING_AWAY', 'BUSY', 'NETWORK', 'HUB_REFUSED']);
export const linkLost = (error: unknown) => isRemote && error instanceof ApiError && (!linked || LINK_LOST.has(error.code));
let listeners: { message(text: string): void; state(open: boolean): void } | null = null;
// The system back gesture: closes what is on top (a dialog, the project drawer) and says whether it did; the app leaves when not.
let backHandler: () => boolean = () => false;
export const onRemoteBack = (handler: () => boolean) => { backHandler = handler; };
if (native && hello) native.addEventListener('message', event => {
  let message: any;
  try { message = JSON.parse(event.data); } catch { return; }
  if (message.k === 'result') {
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.ok) waiter.resolve(message.value);
    else waiter.reject(new ApiError(message.error?.code ?? 'REMOTE_ERROR', message.error?.message ?? '원격 요청이 실패했습니다.', message.error?.files));
  } else if (message.k === 'message' && typeof message.text === 'string') listeners?.message(message.text);
  else if (message.k === 'state') {
    // A dropped link fails what was in flight; the app reconnects and the UI asks again.
    if (message.open) {
      remoteSession = typeof message.session === 'string' ? message.session : undefined;
    } else if (!message.suspended) {
      remoteSession = undefined;
      lazySession = undefined;
      for (const [id, waiter] of pending) { pending.delete(id); waiter.reject(new ApiError('REMOTE_DISCONNECTED', 'PC와의 연결이 끊겼습니다.')); }
    }
    listeners?.state(Boolean(message.open));
    if (linked !== Boolean(message.open)) { linked = Boolean(message.open); for (const watcher of [...linkWatchers]) watcher(); }
  } else if (message.k === 'network' && typeof message.metered === 'boolean') {
    if (meteredNow !== message.metered) { meteredNow = message.metered; for (const watcher of [...meteredWatchers]) watcher(); }
  } else if (message.k === 'clip' && typeof message.id === 'string') {
    const waiter = clipWaiters.get(message.id);
    if (!waiter) return;
    clipWaiters.delete(message.id);
    waiter(message);
  } else if (message.k === 'image') {
    const file = message.error ? null : keyboardImageFile(message);
    if (!file) { void import('./toast').then(({ toast }) => toast('error', message.error === 'too-big' ? '이미지가 너무 큽니다. 8MB 아래로 줄여 주세요' : '이미지를 읽지 못했습니다')); return; }
    if (![...imageSinks].some(sink => sink(file))) void import('./toast').then(({ toast }) => toast('error', '이미지는 채팅 입력창에서만 붙일 수 있어요'));
  } else if (message.k === 'back') {
    let handled = false;
    try { handled = backHandler(); } catch { /* the app then leaves */ }
    post({ k: 'back', handled });
  }
});

let sequence = 0;
let remoteSession = remoteClient === 'phone' ? hello?.session : undefined;
let lazySession: string | undefined;
const BEFORE_LAZY = new Set(['session/lazy', 'app/state', 'recent', 'snapshot', 'project/open']);
const GZIPPED = new Set(['chat/open', 'chat/history', 'chat/blocks', 'chat/tool-output', 'chat/sessions', 'files/list', 'files/read', 'git/log', 'chat/turn-file']);
// Every request of a session waits for its `session/lazy`: a chat opened before it would come back whole and its events would not reach this page.
let lazyReady: Promise<unknown> = Promise.resolve();
// Sent off too: the link's session can outlive a reload of this page (the setting was just turned off).
export function startDataSaver() {
  if (!isRemote || !can('session/lazy')) return Promise.resolve();
  if (remoteSession && remoteSession === lazySession) return lazyReady;
  const session = lazySession = remoteSession;
  const setting = call('session/lazy', { on: dataSaver }).catch(cause => {
    if (lazyReady === setting && lazySession === session) lazySession = undefined;
    console.warn('[remote] data saving not set:', cause);
  });
  return lazyReady = setting;
}
export async function call<T = any>(action: string, input: object = {}): Promise<T> {
  if (isRemote) {
    if (!BEFORE_LAZY.has(action)) await lazyReady;
    if (!can(action)) { console.warn('[remote] not allowed on this device:', action); throw new ApiError('REMOTE_FORBIDDEN', '이 기기에서는 할 수 없는 작업입니다.'); }
    const id = `r${++sequence}`;
    // The big replies cross the phone's slow link gzipped (the app and the PC pass `encoding` on; an older PC answers plain, which gunzipReply leaves as it is).
    const wire = canGunzip && GZIPPED.has(action) ? { ...input, encoding: 'gzip' } : input;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: value => gunzipReply<T>(value).then(resolve, reject), reject });
      try { post({ k: 'call', id, action, input: wire }); } catch (cause) { pending.delete(id); reject(cause instanceof Error ? cause : new Error(String(cause))); }
    });
  }
  const response = await fetch(`/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  const value = await response.json();
  if (!response.ok) throw new ApiError(value.error.code, value.error.message, value.error.files);
  return value;
}
// Answers that rarely change (model lists, commands, installed agents, the feedback list) are kept on a remote device and asked again with
// the hash of what it holds: the PC answers `unchanged` until they change (docs/REMOTE_UI.md, "자주 바뀌지 않는 정보"). The same object
// comes back while nothing changed, so a component that sets it as state does not draw again. An older PC answers whole; that is kept too.
type Held = { hash?: string; value: unknown };
const HELD = 'ade-cache:', held = new Map<string, Held | null>();
const heldKey = (action: string, input: object) => HELD + action + JSON.stringify(input);
function heldOf(key: string): Held | null {
  if (!held.has(key)) { let value: Held | null = null; try { value = JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { /* unreadable: ask whole */ } held.set(key, value); }
  return held.get(key) ?? null;
}
function keep(key: string, value: Held) { held.set(key, value); try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* full or private: kept for this page only */ } return value.value; }
/** What this device last got for `action` (undefined when it never asked, or not remote). `key`: the input that tells answers apart. */
export const cached = <T,>(action: string, key: object = {}): T | undefined => isRemote ? heldOf(heldKey(action, key))?.value as T | undefined : undefined;
// `key` defaults to the input; a field that does not change the answer (a chat id that only tells the PC which chat to update) is left out of it.
// On the desktop the same question from several panes at once (a project with many chats opening) goes out once. The chat's model and command
// lists (the server keeps them for minutes anyway) also serve for SHARED_MS after; a list the user just changed (feedback, installed agents) does not.
// The whole input is the key there: a chat id in it can make the server update that chat.
const SHARED_MS = 10_000, KEPT_A_WHILE = new Set(['chat/models', 'chat/model-catalog', 'chat/commands']), shared = new Map<string, { at: number; done: boolean; promise: Promise<unknown> }>();
function sharedCall<T>(action: string, input: object): Promise<T> {
  const key = action + JSON.stringify(input), hit = shared.get(key);
  if (hit && (!hit.done || (KEPT_A_WHILE.has(action) && Date.now() - hit.at < SHARED_MS))) return hit.promise as Promise<T>;
  const entry = { at: Date.now(), done: false, promise: call<T>(action, input) };
  shared.set(key, entry);
  entry.promise.then(() => { entry.done = true; entry.at = Date.now(); }, () => { if (shared.get(key) === entry) shared.delete(key); });
  if (shared.size > 64) shared.delete(shared.keys().next().value!);
  return entry.promise as Promise<T>;
}
export async function cachedCall<T = any>(action: string, input: object = {}, keyInput: object = input): Promise<T> {
  if (!isRemote) return sharedCall<T>(action, input);
  const key = heldKey(action, keyInput), kept = heldOf(key);
  const reply = await call<any>(action, { ...input, cache: kept?.hash ?? '' }); // '' on the first ask: send the hash with the answer
  if (reply && typeof reply === 'object' && !Array.isArray(reply) && typeof reply.cache === 'string') return (reply.unchanged === true && kept ? kept.value : keep(key, { hash: reply.cache, value: reply.value })) as T;
  return (kept && JSON.stringify(kept.value) === JSON.stringify(reply) ? kept.value : keep(key, { value: reply })) as T;
}

// Set before this page's first request (a chat opened ahead of it would come back whole); a new link session gets it again (main.tsx, on open).
void startDataSaver();

// One event stream for the whole app: the `/ws` socket, or the phone link's forwarded broadcasts. It reconnects on its own and
// reports each (re)open so the caller can subscribe its projects again.
export type Events = { send(message: object): boolean; close(): void };
export function openEvents(onMessage: (text: string) => void, onState: (open: boolean) => void): Events {
  if (isRemote) {
    listeners = { message: onMessage, state: onState };
    post({ k: 'connect' });
    return {
      send(message) {
        const type = (message as { type?: string }).type ?? '';
        if (!canSend(type)) return false;
        try { post({ k: 'send', message }); return true; } catch { return false; }
      },
      close() { listeners = null; }
    };
  }
  let stopped = false, retry: ReturnType<typeof setTimeout> | undefined, ws: WebSocket | null = null;
  const connect = () => {
    const socket = ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    socket.onopen = () => onState(true);
    socket.onmessage = event => { if (!stopped) onMessage(event.data); };
    socket.onclose = () => { onState(false); if (!stopped) retry = setTimeout(connect, 1500); };
  };
  connect();
  return {
    send(message) { if (ws?.readyState !== WebSocket.OPEN) return false; ws.send(JSON.stringify(message)); return true; },
    close() { stopped = true; clearTimeout(retry); ws?.close(); }
  };
}

// Render crashes go to the server log. A phone keeps them to itself: the PC's log is not where its bugs are read.
export function reportClientError(body: string) {
  if (isRemote) return;
  void fetch('/api/client/error', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, credentials: 'same-origin' }).catch(() => {});
}

// Small things only the app around the page can do on a phone.
export const remoteCopy = (text: string) => { if (!isRemote) return false; post({ k: 'copy', text }); return true; };
// This device's clipboard, read because the user opened the share menu. Null when it is empty. `{ error }` when it cannot be read
// (`too-big`, `read`, `gesture`). An older app that does not answer leaves `{ error: 'read' }` after a short wait.
export function remoteReadClipboard(): Promise<{ error?: string; clip?: unknown }> {
  if (!isRemote) return Promise.resolve({ clip: null });
  const id = `c${++sequence}`;
  return new Promise(resolve => {
    const timer = setTimeout(() => { if (clipWaiters.has(id)) { clipWaiters.delete(id); resolve({ error: 'read' }); } }, 8000);
    clipWaiters.set(id, value => { clearTimeout(timer); resolve(value); });
    try { post({ k: 'clip-read', id }); } catch { clipWaiters.delete(id); clearTimeout(timer); resolve({ error: 'read' }); }
  });
}
// The PC listed clipboard sharing (the feature and the call). An older PC has neither, so the menu stays hidden.
export const clipboardShare = isRemote && (hello?.features.includes('clipboard') ?? false) && can('clipboard/put');
// The PC can also hand its own clipboard to this device (its auto-detect makes one ready). An older PC does not list these, so the button stays hidden.
export const clipboardPull = clipboardShare && can('clipboard/peek') && can('clipboard/get');
// `kind` says which moment it is (haptic.ts); without one the app plays its plain key tap. An app or a desktop window that does not know a
// field or a `k` ignores it, so none of this needs the PC's `features`. The app decides whether to play (its own settings), never this page.
export type RemoteHapticKind = 'alignment' | 'levelChange' | 'generic';
export const remoteHaptic = (kind?: RemoteHapticKind) => { if (isRemote) post(kind ? { k: 'haptic', kind } : { k: 'haptic' }); };
// An agent finished (`done`) or needs an answer (`ask`) while this page is open: the app vibrates with the pattern the user chose for it.
// Only the event is sent, never a name or a title.
export const remoteVibrate = (event: 'done' | 'ask') => { if (isRemote) post({ k: 'vibrate', event }); };
export const closeRemote = isRemote ? () => post({ k: 'close' }) : null;

// This flag comes from the phone app's launch URL, independent of the PC's hello and access scope.
export const openDeviceSettings = remoteClient === 'phone' && new URLSearchParams(location.hash.slice(1)).get('deviceSettings') === '1'
  ? () => post({ k: 'open-device-settings' }) : null;

// The phone app draws terminals itself, with its own key toolbar and gestures, when its launch URL says so: this page then never draws one there,
// it names the terminal and the app opens it over the page (docs/REMOTE_UI.md, "앱 터미널"). `command` is typed once the shell has printed something.
export type NativeTerminal = { k: 'open-terminal'; projectId: string; root: string; id: string; command?: string } | { k: 'open-console'; plugin: string; name: string };
export const openNativeTerminal = remoteClient === 'phone' && new URLSearchParams(location.hash.slice(1)).get('nativeTerminal') === '1'
  ? (target: NativeTerminal) => post(target) : null;
