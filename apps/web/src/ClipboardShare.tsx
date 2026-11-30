// The clipboard shared with a paired phone (or another PC). The status bar's connection opens this menu: it shows what is
// copied on this device, and sending puts that same clip on the other device. Nothing is sent until the button is pressed.
import { useEffect, useId, useState } from 'react';
import { clipSummary, clipTargets, validClip, type Clip, type ClipRead, type ClipTarget } from './clipboard-share';
import { Icon } from './Icon';
import { usePluginsState, type PluginInfo } from './PluginSettings';
import { toast } from './toast';
import { call, clipboardShare, hello, remoteReadClipboard } from './transport';
import { placeAbove } from './Usage';

type Read = { state: 'loading' } | { state: 'empty' } | { state: 'big' } | { state: 'error'; text: string } | { state: 'ready'; clip: Clip };

const readError = (value: ClipRead): Read => {
  if (!value) return { state: 'empty' };
  if ('error' in value) return value.error === 'too-big' ? { state: 'big' } : { state: 'error', text: '클립보드를 읽지 못했습니다.' };
  const clip = validClip(value);
  return clip ? { state: 'ready', clip } : { state: 'error', text: '클립보드를 읽지 못했습니다.' };
};

function ClipboardMenu({ id, who, targets, read, send, onSettings }: { id: string; who: string; targets: ClipTarget[]; read(): Promise<ClipRead>; send(clip: Clip, deviceId: string): Promise<void>; onSettings?: () => void }) {
  const [item, setItem] = useState<Read>({ state: 'loading' });
  const [sending, setSending] = useState('');
  const [note, setNote] = useState('');
  const load = () => {
    setItem({ state: 'loading' }); setNote('');
    void read().then(readError, () => ({ state: 'error', text: '클립보드를 읽지 못했습니다.' } as Read)).then(setItem);
  };
  const preview = item.state === 'ready' ? clipSummary(item.clip) : null;
  const give = (target: ClipTarget) => {
    if (item.state !== 'ready' || sending) return;
    setSending(target.id); setNote('');
    void send(item.clip, target.id).then(() => { setNote(`${target.name}에 보냈습니다.`); toast('content_paste', `${target.name}에 클립보드를 보냈습니다`); }, error => setNote(error instanceof Error && error.message ? error.message : '보내지 못했습니다.')).finally(() => setSending(''));
  };
  return <div id={id} popover="auto" className="clip-menu" role="dialog" aria-label="클립보드 공유" onToggle={event => { placeAbove(event, 'right', 6); if (event.newState === 'open') load(); }}>
    <header><Icon name="paste" size={15} /><strong>클립보드</strong><span>{who}</span></header>
    <p className="clip-lead">지금 복사된 내용을 그대로 보냅니다.</p>
    <div className="clip-preview" aria-live="polite">
      {item.state === 'loading' && <p>읽는 중…</p>}
      {item.state === 'empty' && <p>클립보드가 비어 있습니다.</p>}
      {item.state === 'big' && <p>클립보드가 너무 큽니다. 텍스트는 1MB, 이미지는 8MB까지 보낼 수 있습니다.</p>}
      {item.state === 'error' && <p>{item.text}</p>}
      {preview?.kind === 'text' && <p className="clip-text">{preview.text}</p>}
      {preview?.kind === 'image' && <>{preview.image && <img src={preview.image} alt="클립보드 이미지" />}<p>{preview.text}</p></>}
    </div>
    {item.state === 'ready' && targets.length === 0 && <p className="clip-note">연결된 기기가 없습니다.</p>}
    {item.state === 'ready' && targets.map(target => <button key={target.id || 'all'} type="button" className="clip-send" disabled={Boolean(sending)} aria-busy={sending === target.id || undefined} onClick={() => give(target)}>{sending === target.id ? '보내는 중…' : `${target.name}에 보내기`}</button>)}
    {note && <p className="clip-note" role="status">{note}</p>}
    <footer>
      {item.state !== 'loading' && <button type="button" onClick={load}>다시 읽기</button>}
      {onSettings && <button type="button" onClick={onSettings}>원격 접속 설정</button>}
    </footer>
  </div>;
}

type DesktopClip = { readClipboard?(): Promise<{ clip?: unknown }>; sendClipboard?(clip: Clip, deviceId?: string): Promise<unknown>; onClipboard?(listener: (info: { from?: string; kind?: string }) => void): () => void };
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

// The remote page (a phone, or this PC showing another PC): the connection in the status bar.
export function RemoteClipButton({ connection }: { connection: string }) {
  const id = useId();
  if (!clipboardShare || connection !== '연결됨') return null;
  const host = hello?.host?.name?.trim() || 'PC';
  return <>
    <button type="button" className="clip-link" popoverTarget={id} aria-haspopup="dialog" aria-label={`${host}에 연결됨, 클립보드 보내기`}><Icon name="paste" size={13} /><span>{host}</span></button>
    <ClipboardMenu id={id} who={`${host}에 연결됨`} targets={[{ id: 'host', name: host }]} read={readRemote} send={clip => sendRemote(clip)} />
  </>;
}

// Plugin badges, with the remote-access one opening the clipboard menu instead of the plugins page.
export function PluginBadges({ onOpen }: { onOpen(): void }) {
  const state = usePluginsState();
  const badges = (state?.plugins ?? []).filter((plugin): plugin is PluginInfo & { badge: NonNullable<PluginInfo['badge']> } => plugin.state === 'running' && Boolean(plugin.badge));
  return <>{badges.map(plugin => plugin.id === 'mooner-remote'
    ? <RemoteBadge key={plugin.folder} plugin={plugin} onOpen={onOpen} />
    : <button key={plugin.folder} type="button" className={`plugin-badge ${plugin.badge.tone}`} title={`플러그인: ${plugin.name}`} onClick={onOpen}><Icon name="plugin" size={13} />{plugin.badge.text}</button>)}</>;
}

function RemoteBadge({ plugin, onOpen }: { plugin: PluginInfo; onOpen(): void }) {
  const id = useId();
  const targets = clipTargets(plugin);
  return <>
    <button type="button" className={`plugin-badge ${plugin.badge!.tone}`} popoverTarget={id} aria-haspopup="dialog" title="클립보드 보내기" aria-label={`${plugin.badge!.text}, 클립보드 보내기`}><Icon name="paste" size={13} />{plugin.badge!.text}</button>
    <ClipboardMenu id={id} who={plugin.badge!.text} targets={targets} read={readHost} send={sendHost} onSettings={onOpen} />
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
  const badge = !clipboardShare && (state?.plugins ?? []).some(plugin => plugin.id === 'mooner-remote' && plugin.state === 'running' && plugin.badge);
  if (!remote && !badge) return null;
  return <footer className="statusbar welcome-clip">{remote ? <RemoteClipButton connection={connection} /> : <PluginBadges onOpen={onOpen} />}</footer>;
}
