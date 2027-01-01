// The clipboard shared with a paired phone (or another PC). The status bar's connection opens this menu: it shows what is
// copied on this device, and sending puts that same clip on the other device. On the PC the menu has two switches: "자동 감지"
// makes what is copied (here or elsewhere) ready for a device to fetch, and "감지 후 즉시 전송" also sends it at once. Ctrl+V in the
// open menu sends what is copied right away. A device's menu can fetch what the PC has ready ("PC에서 가져오기").
import { useEffect, useId, useRef, useState } from 'react';
import { briefText, clipSummary, clipTargets, validClip, type Clip, type ClipRead, type ClipStaged, type ClipSync, type ClipTarget } from './clipboard-share';
import { Icon } from './Icon';
import { usePluginsState, type PluginInfo } from './PluginSettings';
import { toast } from './toast';
import { call, clipboardPull, clipboardShare, hello, isRemote, remoteReadClipboard } from './transport';
import { placeAbove } from './Usage';

type Read = { state: 'loading' } | { state: 'empty' } | { state: 'big' } | { state: 'error'; text: string } | { state: 'ready'; clip: Clip };
type Peek = { state: 'loading' } | { state: 'none' } | { state: 'error' } | { state: 'ready'; staged: ClipStaged };
type SyncPatch = Partial<Pick<ClipSync, 'auto' | 'instant'>>;
type Sync = { state: ClipSync | null; set(patch: SyncPatch): void };
type Pull = { peek(): Promise<Peek>; get(): Promise<void> };

const readError = (value: ClipRead): Read => {
  if (!value) return { state: 'empty' };
  if ('error' in value) return value.error === 'too-big' ? { state: 'big' } : { state: 'error', text: '클립보드를 읽지 못했습니다.' };
  const clip = validClip(value);
  return clip ? { state: 'ready', clip } : { state: 'error', text: '클립보드를 읽지 못했습니다.' };
};

const failure = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback;

function ClipboardMenu({ id, who, targets, read, send, onSettings, sync, pull }: { id: string; who: string; targets: ClipTarget[]; read(): Promise<ClipRead>; send(clip: Clip, deviceId: string): Promise<void>; onSettings?: () => void; sync?: Sync; pull?: Pull }) {
  const menu = useRef<HTMLDivElement>(null);
  const [item, setItem] = useState<Read>({ state: 'loading' });
  const [peek, setPeek] = useState<Peek>({ state: 'loading' });
  const [sending, setSending] = useState('');
  const [pulling, setPulling] = useState(false);
  const [note, setNote] = useState('');
  const load = () => {
    setItem({ state: 'loading' }); setNote('');
    void read().then(readError, () => ({ state: 'error', text: '클립보드를 읽지 못했습니다.' } as Read)).then(setItem);
    if (pull) { setPeek({ state: 'loading' }); void pull.peek().then(setPeek, () => setPeek({ state: 'error' })); }
  };
  // With auto-detect on, a new copy refreshes the open menu by itself.
  const stagedKey = sync?.state?.auto ? sync.state.staged?.summary ?? '' : null;
  useEffect(() => { if (stagedKey !== null && menu.current?.matches(':popover-open')) load(); }, [stagedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const staged = sync?.state?.auto ? sync.state.staged : null;
  const fileOnly = staged && !staged.sendable ? staged : null;
  const preview = item.state === 'ready' ? clipSummary(item.clip) : null;
  const give = (target: ClipTarget) => {
    if (item.state !== 'ready' || sending) return;
    setSending(target.id); setNote('');
    void send(item.clip, target.id).then(() => { setNote(`${target.name}에 보냈습니다.`); toast('content_paste', `${target.name}에 클립보드를 보냈습니다`); }, error => setNote(failure(error, '보내지 못했습니다.'))).finally(() => setSending(''));
  };
  // Ctrl+V in the open menu: what is copied now goes to every connected device, without pressing a button.
  const pasteNow = () => {
    if (sending) return;
    setNote('');
    if (targets.length === 0) { setNote('연결된 기기가 없습니다.'); return; }
    setSending('all');
    void read().then(readError, () => ({ state: 'error', text: '클립보드를 읽지 못했습니다.' } as Read)).then(async value => {
      if (value.state !== 'ready') throw new Error(value.state === 'empty' ? (fileOnly ? '파일은 기기로 보낼 수 없습니다.' : '클립보드가 비어 있습니다.') : value.state === 'big' ? '클립보드가 너무 큽니다.' : value.state === 'error' ? value.text : '');
      setItem(value);
      await send(value.clip, '');
      const name = targets.length > 1 ? `기기 ${targets.length}대` : targets[0].name;
      setNote(`${name}에 보냈습니다.`); toast('content_paste', `${name}에 클립보드를 보냈습니다`);
    }).catch(error => setNote(failure(error, '보내지 못했습니다.'))).finally(() => setSending(''));
  };
  const pullNow = () => {
    if (!pull || pulling || peek.state !== 'ready' || !peek.staged.sendable) return;
    setPulling(true); setNote('');
    void pull.get().then(() => setNote('PC의 클립보드를 가져왔습니다.'), error => setNote(failure(error, '가져오지 못했습니다.'))).finally(() => setPulling(false));
  };
  const toggle = sync?.state ?? null;
  return <div id={id} ref={menu} popover="auto" tabIndex={-1} className="clip-menu" role="dialog" aria-label="클립보드 공유"
    onToggle={event => { placeAbove(event, 'right', 6); if (event.newState === 'open') { load(); if (sync) menu.current?.focus(); } }}
    onKeyDown={event => { if (sync && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'v') { event.preventDefault(); pasteNow(); } }}>
    <header><Icon name="paste" size={15} /><strong>클립보드</strong><span>{who}</span></header>
    <p className="clip-lead">{sync ? '복사한 내용을 기기로 보냅니다. 이 창에서 Ctrl+V를 누르면 바로 보냅니다.' : '지금 복사된 내용을 그대로 보냅니다.'}</p>
    {toggle && <>
      <label className="clip-toggle"><span><strong>자동 감지</strong><small>복사하면 기기로 보낼 준비를 합니다. 기기에서 가져올 수 있습니다.</small></span>
        <input type="checkbox" role="switch" aria-label="자동 감지" checked={toggle.auto} onChange={event => sync!.set({ auto: event.target.checked })} /></label>
      {toggle.auto && <label className="clip-toggle sub"><span><strong>감지 후 즉시 전송</strong><small>준비만 하지 않고 바로 기기로 보냅니다.</small></span>
        <input type="checkbox" role="switch" aria-label="감지 후 즉시 전송" checked={toggle.instant} onChange={event => sync!.set({ instant: event.target.checked })} /></label>}
    </>}
    <div className="clip-preview" aria-live="polite">
      {fileOnly && <><p>{fileOnly.summary}</p><p className="clip-note">파일은 기기로 보낼 수 없습니다.</p></>}
      {!fileOnly && item.state === 'loading' && <p>읽는 중…</p>}
      {!fileOnly && item.state === 'empty' && <p>클립보드가 비어 있습니다.</p>}
      {!fileOnly && item.state === 'big' && <p>클립보드가 너무 큽니다. 텍스트는 1MB, 이미지는 8MB까지 보낼 수 있습니다.</p>}
      {!fileOnly && item.state === 'error' && <p>{item.text}</p>}
      {!fileOnly && item.state === 'ready' && item.clip.kind === 'text' && <p className="clip-text">{briefText(item.clip.text)}</p>}
      {!fileOnly && preview?.kind === 'image' && <>{preview.image && <img src={preview.image} alt="클립보드 이미지" />}<p>{preview.text}</p></>}
    </div>
    {item.state === 'ready' && !fileOnly && targets.length === 0 && <p className="clip-note">연결된 기기가 없습니다.</p>}
    {item.state === 'ready' && !fileOnly && targets.map(target => <button key={target.id || 'all'} type="button" className="clip-send" disabled={Boolean(sending)} aria-busy={sending === target.id || undefined} onClick={() => give(target)}>{sending === target.id ? '보내는 중…' : `${target.name}에 보내기`}</button>)}
    {pull && <div className="clip-section">
      <strong>PC에서 복사한 내용</strong>
      <div className="clip-preview" aria-live="polite">
        {peek.state === 'loading' && <p>확인하는 중…</p>}
        {peek.state === 'none' && <p>가져올 내용이 없습니다. PC의 클립보드 메뉴에서 “자동 감지”를 켜고 복사해 주세요.</p>}
        {peek.state === 'error' && <p>PC의 클립보드를 확인하지 못했습니다.</p>}
        {peek.state === 'ready' && <><p className="clip-text">{peek.staged.summary}</p>{!peek.staged.sendable && <p className="clip-note">이 내용은 가져올 수 없습니다.</p>}</>}
      </div>
      <button type="button" className="clip-send" disabled={pulling || peek.state !== 'ready' || !peek.staged.sendable} aria-busy={pulling || undefined} onClick={pullNow}>{pulling ? '가져오는 중…' : 'PC에서 가져오기'}</button>
    </div>}
    {note && <p className="clip-note" role="status">{note}</p>}
    <footer>
      {item.state !== 'loading' && <button type="button" onClick={load}>다시 읽기</button>}
      {onSettings && <button type="button" onClick={onSettings}>원격 접속 설정</button>}
    </footer>
  </div>;
}

type DesktopClip = {
  readClipboard?(): Promise<{ clip?: unknown }>; sendClipboard?(clip: Clip, deviceId?: string): Promise<unknown>; onClipboard?(listener: (info: { from?: string; kind?: string }) => void): () => void;
  clipboardSync?(): Promise<unknown>; setClipboardSync?(patch: SyncPatch): Promise<unknown>; onClipboardSync?(listener: (state: unknown) => void): () => void;
};
const desktopClip = () => (window as unknown as { adeDesktop?: DesktopClip }).adeDesktop;

function readHost(): Promise<ClipRead> {
  const desktop = desktopClip();
  if (!desktop?.readClipboard) return Promise.resolve({ error: 'read' });
  return desktop.readClipboard().then(answer => {
    const clip = answer?.clip as ClipRead;
    if (clip && typeof clip === 'object' && 'error' in clip) return clip.error === 'too-big' ? { error: 'too-big' as const } : { error: 'read' as const };
    return (clip ?? null) as ClipRead;
  }, () => ({ error: 'read' as const }));
}

function sendHost(clip: Clip, deviceId: string) {
  const desktop = desktopClip();
  if (!desktop?.sendClipboard) return Promise.reject(new Error('원격 접속이 연결되어 있지 않습니다.'));
  return desktop.sendClipboard(clip, deviceId).then(() => undefined);
}

// What the main process tells about auto-detect. Only the fields this page knows are kept.
function validSync(value: unknown): ClipSync | null {
  if (!value || typeof value !== 'object') return null;
  const state = value as { auto?: unknown; instant?: unknown; active?: unknown; staged?: { summary?: unknown; sendable?: unknown } | null; sent?: unknown };
  const staged = state.staged && typeof state.staged.summary === 'string' ? { summary: state.staged.summary, sendable: state.staged.sendable === true } : null;
  return { auto: state.auto === true, instant: state.auto === true && state.instant === true, active: state.active === true, staged, sent: typeof state.sent === 'number' ? state.sent : 0 };
}

// The switches and what is ready, from the main process. A copy sent at once (auto-detect with the second switch) is announced
// by a toast that never names the contents.
function useClipSync(): Sync | undefined {
  const [state, setState] = useState<ClipSync | null>(null);
  const sent = useRef<number | null>(null);
  useEffect(() => {
    const desktop = desktopClip();
    if (!desktop?.clipboardSync) return;
    let live = true;
    const apply = (value: unknown) => {
      const next = validSync(value);
      if (!live || !next) return;
      if (sent.current !== null && next.sent > sent.current) toast('content_paste', '복사한 내용을 기기로 보냈습니다');
      sent.current = next.sent;
      setState(next);
    };
    void desktop.clipboardSync().then(apply, () => {});
    const off = desktop.onClipboardSync?.(apply);
    return () => { live = false; off?.(); };
  }, []);
  const desktop = desktopClip();
  if (!desktop?.clipboardSync || !desktop.setClipboardSync) return undefined;
  return { state, set: patch => { void desktop.setClipboardSync!(patch).then(value => { const next = validSync(value); if (next) setState(next); }, () => toast('error', '설정을 바꾸지 못했습니다')); } };
}

function readRemote(): Promise<ClipRead> {
  return remoteReadClipboard().then(answer => {
    if (answer.error === 'too-big') return { error: 'too-big' };
    if (answer.error) return { error: answer.error === 'gesture' ? 'gesture' : 'read' };
    return (answer.clip ?? null) as ClipRead;
  });
}

function sendRemote(clip: Clip) {
  return call('clipboard/put', { clip }).then(() => undefined);
}

// What the PC has ready for this device. The device's own app writes the clip into its clipboard when the PC sends it.
const remotePull: Pull = {
  peek: () => call<{ summary?: unknown; sendable?: unknown; off?: unknown }>('clipboard/peek').then(answer => typeof answer?.summary === 'string' && answer.summary ? { state: 'ready' as const, staged: { summary: answer.summary, sendable: answer.sendable === true } } : { state: 'none' as const }),
  get: () => call('clipboard/get').then(() => undefined)
};

// The remote page (a phone, or this PC showing another PC): the connection in the status bar, as an icon.
export function RemoteClipButton({ connection }: { connection: string }) {
  const id = useId();
  if (!clipboardShare || connection !== '연결됨') return null;
  const host = hello?.host?.name?.trim() || 'PC';
  return <>
    <button type="button" className="clip-link" popoverTarget={id} aria-haspopup="dialog" title="클립보드" aria-label={`${host}에 연결됨, 클립보드 보내기`}><Icon name="paste" size={13} /></button>
    <ClipboardMenu id={id} who={`${host}에 연결됨`} targets={[{ id: 'host', name: host }]} read={readRemote} send={clip => sendRemote(clip)} pull={clipboardPull ? remotePull : undefined} />
  </>;
}

// The plugin that moves the clipboard to and from the devices (API v8 `host`).
const holdsClipboard = (plugin: PluginInfo) => plugin.host?.includes('clipboard') === true;
// Plugin badges, with that one opening the clipboard menu instead of the plugins page.
export function PluginBadges({ onOpen }: { onOpen(): void }) {
  const state = usePluginsState();
  const badges = (state?.plugins ?? []).filter((plugin): plugin is PluginInfo & { badge: NonNullable<PluginInfo['badge']> } => plugin.state === 'running' && Boolean(plugin.badge)
    // Its menu sends the PC's own clipboard; a device has its own button for that (RemoteClipButton).
    && !(isRemote && (plugin.self || holdsClipboard(plugin))));
  return <>{badges.map(plugin => holdsClipboard(plugin)
    ? <RemoteBadge key={plugin.folder} plugin={plugin} onOpen={onOpen} />
    : <button key={plugin.folder} type="button" className={`plugin-badge ${plugin.badge.tone}`} title={`플러그인: ${plugin.name}`} onClick={onOpen}><Icon name="plugin" size={13} />{plugin.badge.text}</button>)}</>;
}

function RemoteBadge({ plugin, onOpen }: { plugin: PluginInfo; onOpen(): void }) {
  const id = useId();
  const targets = clipTargets(plugin);
  const sync = useClipSync();
  return <>
    <button type="button" className={`plugin-badge ${plugin.badge!.tone}`} popoverTarget={id} aria-haspopup="dialog" title="클립보드 보내기" aria-label={`${plugin.badge!.text}, 클립보드 보내기`}><Icon name="paste" size={13} />{plugin.badge!.text}</button>
    <ClipboardMenu id={id} who={plugin.badge!.text} targets={targets} read={readHost} send={sendHost} onSettings={onOpen} sync={sync} />
  </>;
}

// A device put its clipboard on this PC. The toast names the device, never the contents.
export function useClipboardInbox() {
  useEffect(() => {
    const desktop = desktopClip();
    if (!desktop?.onClipboard) return;
    return desktop.onClipboard(info => {
      const who = info.from?.trim() || '기기';
      toast('content_paste', `${who}에서 클립보드를 받았습니다`);
    });
  }, []);
}

// The welcome screen has no project status bar, so the same control sits on its own bar when a device is connected.
export function WelcomeClipBar({ connection, onOpen }: { connection: string; onOpen(): void }) {
  const state = usePluginsState();
  const remote = clipboardShare && connection === '연결됨';
  const badge = !isRemote && (state?.plugins ?? []).some(plugin => holdsClipboard(plugin) && plugin.state === 'running' && plugin.badge);
  if (!remote && !badge) return null;
  return <footer className="statusbar welcome-clip">{remote ? <RemoteClipButton connection={connection} /> : <PluginBadges onOpen={onOpen} />}</footer>;
}
