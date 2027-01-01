// The plugins of the PC on a device connected with control (a phone, another PC's window): the same bridge the PC's own window has, over the remote link.
// `plugins/state` is what the PC's window shows, `plugins/manage` the steps it can start (apps/desktop/src/plugin-remote.js). What a step has to confirm comes back
// as `asks` and is answered here (RemotePluginAsks). The remote-access plugin is the one exception: the PC refuses to change it over its own link.
import { useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { chooseFolder } from './api';
import type { HubState, PluginInfo, PluginSelection, PluginsBridge, PluginsState } from './PluginSettings';
import { can, call, isRemote, type ApiError } from './transport';
import { Modal } from './views';

type Ask = { id: string; title: string; message: string; detail: string; buttons: string[]; cancelId: number; warning: boolean };
type Row = Omit<PluginInfo, 'icon' | 'notes' | 'tools' | 'setup' | 'commands' | 'slash' | 'palette'> & { part: string };
type Reply = { state: Omit<PluginsState, 'plugins' | 'hub'> & { plugins: Row[]; hub?: HubState & { catalogPart?: string } }; parts: Record<string, object>; asks: Ask[] };
type Step = { job?: string; open?: string; message?: string | null };

export const canManagePlugins = () => isRemote && can('plugins/state') && can('plugins/manage');
// A piece of a zip per request, well inside what one request may hold.
const PIECE = 1536 * 1024, MAX_ZIP = 32 * 1024 * 1024;

const subs = new Set<(state: PluginsState) => void>(), askSubs = new Set<() => void>();
let selfId: string | null = null; // the plugin this device came through
let parts = new Map<string, object>(), asks: Ask[] = [], reading: Promise<PluginsState> | null = null, again: Promise<PluginsState> | null = null;
const setAsks = (next: Ask[]) => {
  if (next.length === asks.length && next.every((item, index) => item.id === asks[index].id)) return;
  asks = next; for (const sub of askSubs) sub();
};

async function read(): Promise<PluginsState> {
  const { state, parts: fresh, asks: open } = await call<Reply>('plugins/state', { have: [...parts.keys()] });
  // Only what this answer uses is kept: an icon or a list that is gone is not held for good.
  const known = new Map([...parts, ...Object.entries(fresh)]), used = new Map<string, object>();
  const part = (hash: string) => { const value = known.get(hash) ?? {}; used.set(hash, value); return value; };
  const { catalogPart, ...hub } = state.hub ?? {} as HubState & { catalogPart?: string };
  const next: PluginsState = {
    ...state, plugins: state.plugins.map(({ part: hash, ...row }) => ({ ...row, ...part(hash) }) as PluginInfo),
    ...(state.hub && { hub: { ...hub, catalog: catalogPart ? part(catalogPart) as HubState['catalog'] : null } as HubState })
  };
  parts = used; selfId = next.plugins.find(plugin => plugin.self)?.id ?? null;
  setAsks(open);
  for (const sub of subs) sub(next);
  return next;
}
// One read at a time; what changed while one was under way is read once more after it.
function refresh(): Promise<PluginsState> {
  if (!reading) return reading = read().finally(() => { reading = null; });
  return again ??= reading.catch(() => {}).then(() => { again = null; return refresh(); });
}
// `plugins/changed` from the PC, or the link came back on a new session (main.tsx).
export function remotePluginsChanged() { if (canManagePlugins() && (subs.size || asks.length)) void refresh().catch(() => {}); }

const manage = (op: string, ...args: unknown[]) => call<Step>('plugins/manage', { op, args });
async function step(op: string, ...args: unknown[]): Promise<PluginsState> {
  let reply = await manage(op, ...args);
  while (reply.job) reply = await manage('job', reply.job);
  // A sign-in page: the button beside its code opens it too, for a browser that takes no window without a click.
  if (reply.open) window.open(reply.open, '_blank', 'noopener');
  return { ...await refresh(), message: reply.message ?? null };
}
async function installFile(file: File): Promise<PluginsState> {
  if (file.size > MAX_ZIP) throw new Error('플러그인 zip이 너무 큽니다.');
  const id = crypto.randomUUID();
  for (let at = 0, index = 0; at < file.size || index === 0; at += PIECE, index++) {
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('파일을 읽지 못했습니다.'));
      reader.readAsDataURL(file.slice(at, at + PIECE));
    });
    await manage('upload', id, index, url.slice(url.indexOf(',') + 1));
  }
  return step('installZip', id);
}
// The remote-access plugin updates itself over its own link (a phone only): it restarts, so the link drops, and the PC goes back to the old one unless the
// new one reaches the Hub.
async function updateSelf(id: string, expected?: PluginSelection): Promise<PluginsState> {
  const before = await refresh();
  try {
    const { message } = await call<{ message: string | null }>('plugins/update', { id, expected });
    return { ...await refresh(), message };
  } catch (error) {
    if ((error as ApiError).code === 'REMOTE_DISCONNECTED') return { ...before, message: '원격 접속을 다시 시작합니다. 잠시 뒤 다시 연결됩니다.' };
    throw error;
  }
}

export function createManagedBridge(): PluginsBridge {
  const atPc = () => Promise.reject(new Error('PC의 MoonerADE에서 할 수 있습니다.'));
  return {
    remote: true,
    state: refresh,
    onState: listener => { subs.add(listener); return () => { subs.delete(listener); }; },
    setEnabled: on => step('setEnabled', on), setBuiltin: (id, on) => step('setBuiltin', id, on), rescan: () => step('rescan'), approve: folder => step('approve', folder),
    revoke: (id, options) => step('revoke', id, options), restart: id => step('restart', id), revertBuiltin: id => step('revertBuiltin', id),
    action: (id, action, values, item) => step('action', id, action, values, item), setMcp: (id, change) => step('setMcp', id, change), refreshTools: id => step('refreshTools', id),
    // A folder window would open on the PC, where nobody looks at it.
    openFolder: atPc, pickZip: atPc, installZip: atPc, installFile,
    addDev: async () => { const folder = await chooseFolder('개발 중인 플러그인 폴더 선택', ''); return folder ? step('addDev', folder) : refresh(); },
    reloadDev: id => step('reloadDev', id),
    checkUpdates: () => step('checkUpdates'), setUpdateMode: mode => step('setUpdateMode', mode),
    installUpdate: (id, expected) => id === selfId ? updateSelf(id, expected) : step('installUpdate', id, expected),
    signInHub: () => step('signInHub'), cancelHubSignIn: () => step('cancelHubSignIn'), signOutHub: () => step('signOutHub'),
    hubCatalog: options => step('hubCatalog', options), hubInstall: (id, expected) => step('hubInstall', id, expected)
  };
}

// What a step (or the plugin it started) asks before it goes on: the PC's own dialog, drawn on the device that asked.
export function RemotePluginAsks() {
  const ask = useSyncExternalStore(listener => { askSubs.add(listener); return () => { askSubs.delete(listener); }; }, () => asks[0]);
  if (!ask) return null;
  const answer = (index: number) => { setAsks(asks.filter(item => item !== ask)); void manage('answer', ask.id, index).catch(() => {}); };
  const others = ask.buttons.map((label, index) => ({ label, index })).filter(item => item.index !== ask.cancelId).reverse();
  return createPortal(<Modal key={ask.id} className="sched-confirm plugin-ask" labelledBy="plugin-ask-title" onClose={() => answer(ask.cancelId)}>
    <small className="plugin-ask-from">{ask.title}</small>
    <h2 id="plugin-ask-title">{ask.message}</h2>
    {ask.detail && <p>{ask.detail}</p>}
    <div className="sched-confirm-actions">
      <button type="button" autoFocus onClick={() => answer(ask.cancelId)}>{ask.buttons[ask.cancelId] ?? '취소'}</button>
      {others.map(({ label, index }) => <button key={index} type="button" className={index === 0 ? 'primary' : undefined} onClick={() => answer(index)}>{label}</button>)}
    </div>
  </Modal>, document.body);
}
