import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ChatMediaSpec } from './chat-media';
import { Icon, IconButton } from './Icon';
import { ImageThumbnail } from './ImageGallery';
import { useMediaMenu } from './media-menu';
import { RemoteVideo } from './RemoteVideo';
import { isLinked, isMetered, linkLost, onLinked, onMetered, remoteVideoStream } from './transport';
import { autoOriginal, hold, keep, loadFirst, loadOriginal, markOriginal, peek, sizeLabel, Stopped, videoStreamUrl, wantsOriginal, type Loaded, type MediaRef, type OrchMedia } from './remote-media';

// A chat's picture or video on a remote device (docs/REMOTE_UI.md, "미디어 미리보기"). The data and the limits are in remote-media.ts; this is what is shown.
// A nearby picture gets a preview; opened big, its original follows by itself (a large one on "원본 보기", autoOriginal). On a metered network (mobile data) a video and a
// picture that cannot be reduced start as a card. Desktop clients can play video by range.
type View =
  | { s: 'idle' }
  | { s: 'ready'; url: string; blob: Blob; reduced: boolean; original: number }
  | { s: 'stream'; url: string }
  | { s: 'card'; size: number }
  | { s: 'toolarge'; size: number }
  | { s: 'error'; link?: boolean };   // link: the link to the PC was the reason, so it goes on by itself on the next one

const readyOf = (loaded: Loaded, url: string): View => ({ s: 'ready', url, blob: loaded.blob, reduced: loaded.reduced, original: loaded.original });

export function RemoteChatMedia({ media, projectId, chatId, orch, file }: { media: ChatMediaSpec; projectId: string; chatId: string; orch?: OrchMedia; file?: { version: number } }) {
  const { type, alt } = media, label = alt || (type === 'image' ? '이미지' : '영상');
  const ref = useMemo<MediaRef>(() => ({ projectId, chatId, path: media.src, ...(orch && { orch }), ...(file && { file }) }), [projectId, chatId, media.src, orch?.id, orch?.report, orch?.asset, file?.version]);
  const [view, setView] = useState<View>(() => { const held = peek(ref); return held ? readyOf(held.loaded, held.url) : { s: 'idle' }; });
  const [progress, setProgress] = useState<{ received: number; total: number } | null>(null), [near, setNear] = useState(false);
  const figure = useRef<HTMLElement>(null), running = useRef<AbortController | null>(null), menu = useMediaMenu();
  const streamFailed = useRef(false);

  const metered = useSyncExternalStore(onMetered, isMetered);
  // Near the screen: only then does anything go over the link. Far enough ahead that a scroll meets loaded pictures; less so on a metered network.
  useEffect(() => {
    const element = figure.current;
    if (!element || typeof IntersectionObserver !== 'function') { setNear(true); return; }
    // The margin widens the root only. The chat scrolls in a box of its own, so that box is the root: with the window as root a picture would wait until it is on the screen.
    const observer = new IntersectionObserver(entries => setNear(entries[entries.length - 1].isIntersecting), { root: element.closest('.chat-scroll, .chat-agent-drawer-body'), rootMargin: metered ? '300px 0px' : '1200px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [metered]);
  // Off the metered network, what waited for a tap comes by itself.
  useEffect(() => { if (!metered) setView(held => held.s === 'card' ? { s: 'idle' } : held); }, [metered]);

  const finish = useCallback((loaded: Loaded) => { setView(readyOf(loaded, keep(ref, type, loaded))); }, [ref, type]);
  // `original`: the whole file (the user asked, or asked before). `manual`: a tap, which also loads a video that a metered network holds back.
  const start = useCallback(async ({ original = false, manual = false }: { original?: boolean; manual?: boolean } = {}) => {
    running.current?.abort();
    if (type === 'video' && remoteVideoStream && !streamFailed.current && (manual || !isMetered())) {
      setView({ s: 'stream', url: videoStreamUrl(ref) });
      return;
    }
    const controller = running.current = new AbortController();
    const report = (received: number, total: number) => { if (running.current === controller) setProgress({ received, total }); };
    setProgress({ received: 0, total: 0 });
    try {
      if (original || (type === 'image' && wantsOriginal(ref))) { finish(await loadOriginal(ref, controller.signal, report)); markOriginal(ref); return; }
      const first = await loadFirst(ref, type, controller.signal, report, type === 'video' && isMetered() && !manual && !streamFailed.current);
      if (first.kind === 'ready') finish(first.loaded);
      else if (first.kind === 'toolarge') setView({ s: 'toolarge', size: first.size });
      else setView({ s: 'card', size: first.size });
    } catch (error) {
      if (!(error instanceof Stopped) && running.current === controller) setView(held => held.s === 'ready' ? held : { s: 'error', link: linkLost(error) });
    } finally { if (running.current === controller) { running.current = null; setProgress(null); } }
  }, [finish, ref, type]);

  // Load when near and nothing is there yet; leaving the screen stops a download (what arrived is kept for the next time).
  useEffect(() => {
    if (near && view.s === 'idle' && !running.current) {
      const held = peek(ref); // a preview that came after the reader scrolled past it
      if (held) setView(readyOf(held.loaded, held.url)); else void start();
    }
    if (!near && running.current && view.s !== 'ready') { running.current.abort(); running.current = null; setProgress(null); }
  }, [near, view.s, start, ref]);
  useEffect(() => () => running.current?.abort(), []);
  const linked = useSyncExternalStore(onLinked, isLinked);
  const failedByLink = view.s === 'error' && view.link === true;
  useEffect(() => { if (linked && near && failedByLink) setView({ s: 'idle' }); }, [linked]); // eslint-disable-line react-hooks/exhaustive-deps
  const url = view.s === 'ready' ? view.url : null;
  useEffect(() => { if (!url) return; hold(ref, true); return () => hold(ref, false); }, [ref, url]);

  const percent = progress && progress.total ? Math.min(100, Math.floor(100 * progress.received / progress.total)) : null;
  const busy = progress !== null;
  const card = (icon: 'image' | 'video' | 'play', text: string, onClick?: () => void, extra?: string) => <button type="button" className="md-media-card" disabled={!onClick || busy && view.s !== 'idle'} onClick={onClick} aria-label={extra ? `${text}, ${extra}` : text}>
    <Icon name={icon} size={18} /><span>{text}</span>{extra && <small>{extra}</small>}
  </button>;
  const bar = busy && <span className="md-media-progress" role="progressbar" aria-label={`${label} 받는 중`} aria-valuenow={percent ?? undefined} aria-valuemin={0} aria-valuemax={100}><i style={percent === null ? undefined : { width: `${percent}%` }} /></span>;
  const cancel = busy && view.s !== 'idle' && <IconButton icon="x" label="받기 취소" onClick={() => { running.current?.abort(); running.current = null; setProgress(null); }} />;

  let body;
  if (view.s === 'ready' && type === 'image') {
    const original = view.reduced && <button type="button" className="image-modal-original" disabled={busy} onClick={() => void start({ original: true })}>
      {busy && !linked ? '다시 연결하는 중' : busy ? `원본 받는 중${percent === null ? '' : ` ${percent}%`}` : `원본 보기 ${sizeLabel(view.original)}`}
    </button>;
    const onView = view.reduced && !busy && view.original <= autoOriginal() ? () => void start({ original: true }) : undefined;
    const noted = view.reduced && view.original > 1024 * 1024;
    body = <>
      <ImageThumbnail photo={{ src: view.url, alt: label, name: media.src, blob: view.blob, original, onView }} aria-label={`${label} 크게 보기`} onContextMenu={menu.open(view.url, 'image', media.src, view.blob)}>
        <img src={view.url} alt={label} decoding="async" referrerPolicy="no-referrer" onError={() => setView({ s: 'error' })} />
      </ImageThumbnail>
      {(noted || alt) && <figcaption>{alt}{noted && <small> 줄임, 원본 {sizeLabel(view.original)}</small>}</figcaption>}
    </>;
  } else if (view.s === 'ready' || view.s === 'stream') {
    const streaming = view.s === 'stream';
    body = <RemoteVideo key={view.url} src={view.url} aria-label={label}
      onContextMenu={menu.open(view.url, 'video', media.src, streaming ? undefined : view.blob,
        streaming ? async () => (await loadOriginal(ref, new AbortController().signal, () => {})).blob : undefined)}
      onError={() => {
        if (streaming) { streamFailed.current = true; setView({ s: 'idle' }); }
        else setView({ s: 'error' });
      }} />;
  } else if (view.s === 'card') {
    body = card(type === 'video' ? 'play' : 'image', label, busy ? undefined : () => void start(type === 'video' ? { manual: true } : { original: true }), sizeLabel(view.size));
  } else if (view.s === 'toolarge') {
    body = <figcaption role="status">{label}이 커서({sizeLabel(view.size)}) 이 기기에서는 볼 수 없어요. PC에서 확인하세요.</figcaption>;
  } else if (view.s === 'error') {
    body = card(type === 'video' ? 'video' : 'image', `${label} 불러오지 못했어요`, busy ? undefined : () => void start(), '다시 시도');
  } else body = card(type === 'video' ? 'video' : 'image', label, undefined, !busy ? undefined : !linked ? '다시 연결하는 중' : percent === null ? '받는 중' : `${percent}%`);
  return <figure className="md-media" ref={figure}>
    {body}
    {view.s !== 'ready' && bar}{view.s !== 'ready' && cancel}
    {menu.menu}
  </figure>;
}
