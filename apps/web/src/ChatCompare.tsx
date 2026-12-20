import { useContext, useId, useRef, useState, type ContextType, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type SyntheticEvent } from 'react';
import { ChatMedia } from './ChatMedia';
import type { ChatCompareSide, ChatCompareSpec } from './chat-media';
import { Icon, IconButton } from './Icon';
import { ImageThumbnail } from './ImageGallery';
import { useMediaMenu } from './media-menu';
import { isRemote } from './transport';
import { ChatUiContext } from './UiFrame';
import { Modal } from './views';
import { useCompareMode, type CompareMode } from './chat-compare-mode';

// A ```ade-compare pair (chat-media.ts): the same thing before and after. Three ways to look, because each answers a different question:
//   나란히   both whole, each opens in the enlarged view (the way to read a pair of different sizes)
//   슬라이더 one over the other under a handle you drag: where exactly did it move
//   전환     one place, a tap flips: what blinks is what changed
// The way of looking is one choice for every pair (chat-compare-mode.ts); the zoom icon opens the pair in the mode it is in, large, in a window of its own.
// A remote device has no path to the files (docs/REMOTE_UI.md), so it shows two ChatMedia, which load them through the link.
type Key = 'before' | 'after';
type Mode = CompareMode;
const KEYS: Key[] = ['before', 'after'];
const MODES: [Mode, string][] = [['side', '나란히'], ['slide', '슬라이더'], ['flip', '전환']];
const DEFAULT_LABEL: Record<Key, string> = { before: '이전', after: '이후' };
const STEP = 5;
const clamp = (value: number) => Math.min(100, Math.max(0, value));

export function ChatCompare({ compare }: { compare: ChatCompareSpec }) {
  const chat = useContext(ChatUiContext);
  if (!chat) return null;
  return isRemote ? <RemoteCompare compare={compare} /> : <LocalCompare compare={compare} chat={chat} />;
}

const labelOf = (compare: ChatCompareSpec, key: Key) => compare[key].label ?? DEFAULT_LABEL[key];

const Head = ({ title, id, children }: { title?: string; id?: string; children?: ReactNode }) => (title || children)
  ? <div className="ba-head">{title && <span className="ba-title" id={id}>{title}</span>}{children}</div> : null;

function RemoteCompare({ compare }: { compare: ChatCompareSpec }) {
  return <div className="ba" role="group" aria-label={compare.title || '이전과 이후 비교'}>
    <Head title={compare.title} />
    <div className="ba-sides">{KEYS.map(key => <figure className="ba-side" key={key}>
      <figcaption className="ba-chip" data-side={key}>{labelOf(compare, key)}</figcaption>
      <ChatMedia media={compare[key]} />
    </figure>)}</div>
  </div>;
}

function LocalCompare({ compare, chat, big = false, labelId, onClose }: { compare: ChatCompareSpec; chat: NonNullable<ContextType<typeof ChatUiContext>>; big?: boolean; labelId?: string; onClose?(): void }) {
  const zoomLabel = useId();
  const [mode, setMode] = useCompareMode(), [zoomed, setZoomed] = useState(false), [pos, setPos] = useState(50), [shown, setShown] = useState<Key>('after');
  const [ratio, setRatio] = useState<Partial<Record<Key, number>>>({}), [failed, setFailed] = useState<Partial<Record<Key, string>>>({});
  const stage = useRef<HTMLDivElement>(null), menu = useMediaMenu();
  const urlOf = (side: ChatCompareSide) => side.remote ? side.src
    : chat.mediaUrl?.(side.src) ?? `/chat-media?${new URLSearchParams({ projectId: chat.projectId, chatId: chat.chatId, path: side.src })}`;
  const altOf = (key: Key) => `${labelOf(compare, key)}${compare[key].alt ? `: ${compare[key].alt}` : ''}`;
  // The tag only says "error"; ask the route again (one byte) so the server's own reason (outside the folder, unsupported type, missing) is shown.
  const fail = (key: Key) => {
    setFailed(current => ({ ...current, [key]: '' }));
    if (compare[key].remote) return;
    fetch(urlOf(compare[key]), { headers: { Range: 'bytes=0-0' } })
      .then(async response => response.ok ? '파일이 손상됐거나 열 수 없는 형식이에요.' : (await response.json()).error?.message)
      .catch(() => '').then(reason => setFailed(current => ({ ...current, [key]: typeof reason === 'string' ? reason : '' })));
  };
  const loaded = (key: Key) => (event: SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    if (naturalWidth && naturalHeight) setRatio(current => ({ ...current, [key]: naturalWidth / naturalHeight }));
  };
  const broken = KEYS.some(key => failed[key] !== undefined), active: Mode = broken ? 'side' : mode;

  const place = (event: PointerEvent<HTMLElement>) => {
    const rect = stage.current!.getBoundingClientRect();
    if (rect.width) setPos(clamp(100 * (event.clientX - rect.left) / rect.width));
  };
  const onKey = (event: KeyboardEvent) => {
    const to = event.key === 'ArrowLeft' ? pos - STEP : event.key === 'ArrowRight' ? pos + STEP : event.key === 'Home' ? 0 : event.key === 'End' ? 100 : null;
    if (to === null) return;
    event.preventDefault(); setPos(clamp(to));
  };

  const image = (key: Key) => <img className="ba-img" data-side={key} src={urlOf(compare[key])} alt={altOf(key)} draggable={false}
    decoding="async" referrerPolicy="no-referrer" onLoad={loaded(key)} onError={() => fail(key)} />;
  const overlay = active !== 'side';

  return <div className="ba" data-big={big || undefined} role="group" aria-label={compare.title || '이전과 이후 비교'}>
    <Head title={compare.title} id={labelId}>
      {!broken && <div className="ba-modes" role="group" aria-label="보기 방식">
        {MODES.map(([value, label]) => <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)}>{label}</button>)}
      </div>}
      {big ? <IconButton icon="x" label="닫기" onClick={onClose} />
        : !broken && <button type="button" className="ba-zoom" aria-label="크게 보기" title="크게 보기" onClick={() => setZoomed(true)}><Icon name="maximize" size={14} /></button>}
    </Head>
    {overlay ? <div className="ba-stage" ref={stage} data-mode={active} data-shown={shown} style={{ '--ratio': ratio.after ?? ratio.before ?? 1.6, '--pos': `${pos}%` } as CSSProperties}
      onPointerDown={active === 'slide' ? event => { if (event.button) return; event.currentTarget.setPointerCapture(event.pointerId); place(event); } : undefined}
      onPointerMove={active === 'slide' ? event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) place(event); } : undefined}
      onClick={active === 'flip' ? () => setShown(current => current === 'after' ? 'before' : 'after') : undefined}>
      {image('before')}{image('after')}
      {active === 'slide' ? <>
        {KEYS.map(key => <span className="ba-chip" data-side={key} data-pin key={key}>{labelOf(compare, key)}</span>)}
        <div className="ba-handle" role="slider" tabIndex={0} aria-label="이전과 이후 경계" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pos)}
          aria-valuetext={`이전 ${Math.round(pos)}%, 이후 ${Math.round(100 - pos)}%`} onKeyDown={onKey}><i /></div>
      </> : <div className="ba-flip" role="group" aria-label="보여 줄 쪽" onClick={event => event.stopPropagation()}>
        {KEYS.map(key => <button key={key} type="button" className="ba-chip" data-side={key} aria-pressed={shown === key} onClick={() => setShown(key)}>{labelOf(compare, key)}</button>)}
      </div>}
    </div> : <div className="ba-sides">
      {KEYS.map(key => <figure className="ba-side" key={key}>
        <figcaption className="ba-chip" data-side={key}>{labelOf(compare, key)}</figcaption>
        {failed[key] !== undefined ? <p className="ba-failed" role="status">이미지를 불러올 수 없어요.{failed[key] ? ` ${failed[key]}` : ''}</p>
          : big ? image(key)
          : <ImageThumbnail photo={{ src: urlOf(compare[key]), alt: altOf(key), name: compare[key].src }} aria-label={`${labelOf(compare, key)} 크게 보기`}
            onContextMenu={menu.open(urlOf(compare[key]), 'image', compare[key].src)}>{image(key)}</ImageThumbnail>}
      </figure>)}
    </div>}
    {menu.menu}
    {zoomed && <Modal className="compare-modal" region="이전과 이후 크게 보기" labelledBy={compare.title ? zoomLabel : ''} onClose={() => setZoomed(false)}><LocalCompare compare={compare} chat={chat} big labelId={zoomLabel} onClose={() => setZoomed(false)} /></Modal>}
  </div>;
}
