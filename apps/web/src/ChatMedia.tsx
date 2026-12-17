import { useContext, useEffect, useState } from 'react';
import type { ChatMediaSpec } from './chat-media';
import { ImageThumbnail } from './ImageGallery';
import { useMediaMenu } from './media-menu';
import { RemoteChatMedia } from './RemoteChatMedia';
import { RemoteVideo } from './RemoteVideo';
import { can, isRemote } from './transport';
import { ChatUiContext } from './UiFrame';
import { ExternalLink } from './ExternalLink';
import type { ToolMedia } from './tool-media';

let warned = false;
export function ChatMedia({ media }: { media: ChatMediaSpec }) {
  const chat = useContext(ChatUiContext);
  const [failed, setFailed] = useState<string | null>(null), menu = useMediaMenu();
  // Without the chat the picture's path cannot be read: the screen drawing this text forgot its ChatSurface. Said once while developing, not to the user.
  if (!chat) { if (import.meta.env?.DEV && !warned) { warned = true; console.warn('ChatMedia outside a ChatSurface: the picture is not shown', media.src); } return null; }
  const { type, alt, remote } = media;
  const source = remote ? media.src : chat.mediaUrl?.(media.src) ?? `/chat-media?${new URLSearchParams({ projectId: chat.projectId, chatId: chat.chatId, path: media.src })}`;
  const label = alt || (type === 'image' ? '이미지' : '영상');
  // The tag only says "error"; ask the route again (one byte) so the server's own reason (outside the folder, unsupported type, missing) is shown.
  const fail = () => {
    setFailed('');
    if (remote) return;
    fetch(source, { headers: { Range: 'bytes=0-0' } })
      .then(async response => response.ok ? '파일이 손상됐거나 열 수 없는 형식이에요.' : (await response.json()).error?.message)
      .catch(() => '').then(reason => setFailed(typeof reason === 'string' ? reason : ''));
  };
  const externalLink = remote && <ExternalLink href={source}>원본 열기</ExternalLink>;
  // A remote device has no network path to /chat-media: a file of the PC's folder comes through `chat/media` (an older PC has no such action), and
  // one kept with an orchestration report through `orch/media`.
  if (isRemote && !remote && can(chat.orchMedia ? 'orch/media' : 'chat/media')) return <RemoteChatMedia media={media} projectId={chat.projectId} chatId={chat.chatId} orch={chat.orchMedia} />;
  if (isRemote || failed !== null) return <figure className="md-media"><figcaption role="status">
    {isRemote ? '미디어 미리보기는 로컬 ADE에서 볼 수 있어요.' : `${label} 미리보기를 불러올 수 없어요.${failed ? ` ${failed}` : ''}`} {externalLink}
  </figcaption></figure>;
  return <figure className="md-media">
    {type === 'image' ? <ImageThumbnail photo={{ src: source, alt: label, name: media.src }} aria-label={`${label} 크게 보기`} onContextMenu={menu.open(source, 'image', media.src)}>
      <img src={source} alt={label} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={fail} />
    </ImageThumbnail> : <video src={source} aria-label={label} controls playsInline preload="metadata" onContextMenu={menu.open(source, 'video', media.src)} onError={fail} />}
    {(alt || externalLink) && <figcaption>{alt} {externalLink}</figcaption>}
    {menu.menu}
  </figure>;
}


// What a media tool made (tool-media.ts), shown as the picture or video itself in the opened tool card. Data in the output is shown in place; a file or link goes through ChatMedia.
export function ToolMediaView({ media }: { media: ToolMedia[] }) {
  return <div className="chat-tool-media">{media.map((item, index) => item.kind === 'file'
    ? <ChatMedia key={index} media={item.spec} />
    : <InlineMedia key={index} src={item.src} type={item.type} label={item.type === 'image' ? '생성한 이미지' : '생성한 영상'} />)}</div>;
}

// A video's data URL as a blob: URL. The app's CSP allows media from blob: (media-src), not from data:, and Chrome refuses a data: video ("URL safety check").
// A picture stays a data URL: img-src allows data:.
function blobUrl(dataUrl: string): string {
  try {
    const [head, body = ''] = dataUrl.split(',');
    const mime = /^data:([^;]+)/.exec(head)?.[1] ?? 'application/octet-stream';
    return URL.createObjectURL(new Blob([Uint8Array.from(atob(body), char => char.charCodeAt(0))], { type: mime }));
  } catch { return ''; }
}

function InlineMedia({ src, type, label }: { src: string; type: 'image' | 'video'; label: string }) {
  const menu = useMediaMenu(), [failed, setFailed] = useState(false), [blob, setBlob] = useState('');
  useEffect(() => {
    if (type !== 'video') return;
    const next = blobUrl(src); setBlob(next); if (!next) setFailed(true);
    return () => { if (next) URL.revokeObjectURL(next); };
  }, [src, type]);
  if (failed) return <figure className="md-media"><figcaption role="status">{label}을 표시할 수 없어요.</figcaption></figure>;
  const url = type === 'video' ? blob : src;
  if (!url) return null;
  return <figure className="md-media">
    {type === 'image' ? <ImageThumbnail photo={{ src: url, alt: label }} aria-label={`${label} 크게 보기`} onContextMenu={menu.open(url, 'image')}>
      <img src={url} alt={label} decoding="async" onError={() => setFailed(true)} />
    </ImageThumbnail> : isRemote
      ? <RemoteVideo src={url} aria-label={label} onContextMenu={menu.open(url, 'video')} onError={() => setFailed(true)} />
      : <video src={url} aria-label={label} controls playsInline preload="metadata" onContextMenu={menu.open(url, 'video')} onError={() => setFailed(true)} />}
    {menu.menu}
  </figure>;
}
