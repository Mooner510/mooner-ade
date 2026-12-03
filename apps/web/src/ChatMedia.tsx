import { useContext, useId, useState } from 'react';
import type { ChatMediaSpec } from './chat-media';
import { IconButton } from './Icon';
import { MenuImage, useMediaMenu } from './media-menu';
import { RemoteChatMedia } from './RemoteChatMedia';
import { can, isRemote } from './transport';
import { ChatUiContext } from './UiFrame';
import { Modal } from './views';

export function ChatMedia({ media }: { media: ChatMediaSpec }) {
  const chat = useContext(ChatUiContext);
  const [failed, setFailed] = useState<string | null>(null), [expanded, setExpanded] = useState(false), imageId = useId(), menu = useMediaMenu();
  if (!chat) return null;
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
  const externalLink = remote && <a href={source} rel="noreferrer noopener" onClick={event => {
    event.preventDefault();
    window.dispatchEvent(new CustomEvent('ade:link', { detail: source }));
  }}>원본 열기</a>;
  // A remote device has no network path to /chat-media: a file of the PC's folder comes through `chat/media` (an older PC has no such action), and
  // one kept with an orchestration report through `orch/media`.
  if (isRemote && !remote && can(chat.orchMedia ? 'orch/media' : 'chat/media')) return <RemoteChatMedia media={media} projectId={chat.projectId} chatId={chat.chatId} orch={chat.orchMedia} />;
  if (isRemote || failed !== null) return <figure className="md-media"><figcaption role="status">
    {isRemote ? '미디어 미리보기는 로컬 ADE에서 볼 수 있어요.' : `${label} 미리보기를 불러올 수 없어요.${failed ? ` ${failed}` : ''}`} {externalLink}
  </figcaption></figure>;
  return <figure className="md-media">
    {type === 'image' ? <button type="button" aria-label={`${label} 크게 보기`} onClick={() => setExpanded(true)} onContextMenu={menu.open(source, 'image', media.src)}>
      <img src={source} alt={label} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={fail} />
    </button> : <video src={source} aria-label={label} controls playsInline preload="metadata" onContextMenu={menu.open(source, 'video', media.src)} onError={fail} />}
    {(alt || externalLink) && <figcaption>{alt} {externalLink}</figcaption>}
    {expanded && <Modal className="image-modal" labelledBy={imageId} region="이미지 크게 보기" onClose={() => setExpanded(false)}>
      <span className="image-modal-frame"><MenuImage id={imageId} src={source} alt={label} name={media.src} referrerPolicy="no-referrer" onClick={() => setExpanded(false)} />
        <IconButton icon="x" label="닫기" onClick={() => setExpanded(false)} />
      </span>
    </Modal>}
    {menu.menu}
  </figure>;
}
