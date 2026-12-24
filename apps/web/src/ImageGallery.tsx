import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import { Icon, IconButton } from './Icon';
import { MenuImage } from './media-menu';
import { Modal } from './views';

// `onView`: the picture is on the big screen now (opened, or stepped to).
type Photo = { src: string; alt: string; name?: string; blob?: Blob; original?: ReactNode; onView?: () => void };
type Thumbnail = HTMLButtonElement;
type Gallery = {
  register(button: Thumbnail, id: string, photo: Photo): () => void;
  open(button: Thumbnail): void;
};
const GalleryContext = createContext<Gallery | null>(null);

export function ImageGallery({ children, separate = false }: { children: ReactNode; separate?: boolean }) {
  const parent = useContext(GalleryContext);
  return parent && !separate ? children : <GalleryScope>{children}</GalleryScope>;
}

function GalleryScope({ children }: { children: ReactNode }) {
  const photos = useRef(new Map<Thumbnail, Photo & { id: string }>());
  const [view, setView] = useState<{ buttons: Thumbnail[]; selected: Thumbnail } | null>(null);
  const gallery = useMemo<Gallery>(() => ({
    register(button, id, photo) {
      const refresh = () => setView(current => current?.buttons.includes(button) ? { ...current } : current);
      photos.current.set(button, { ...photo, id });
      refresh();
      return () => { photos.current.delete(button); refresh(); };
    },
    open(button) {
      // Chat turns can be prepended or moved independently of their mount order.
      const buttons = [...photos.current.keys()].filter(thumb =>
        thumb.checkVisibility?.({ visibilityProperty: true }) ?? Boolean(thumb.getClientRects().length));
      buttons.sort((a, b) => {
        if (a === b) return 0;
        return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
      });
      setView({ buttons, selected: button });
    }
  }), []);

  const buttons = view?.buttons.filter(button => photos.current.has(button)) ?? [];
  const index = view ? buttons.indexOf(view.selected) : -1;
  const photo = index < 0 ? undefined : photos.current.get(buttons[index]);
  const viewed = photo?.id;
  useEffect(() => { photo?.onView?.(); }, [viewed]);
  const labelId = useId();
  const close = () => setView(null);
  const step = (direction: number) => {
    const selected = buttons[index + direction];
    if (selected && view) setView({ ...view, selected });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if ((event.target as Element).closest('[role="menu"]')) return;
    const previous = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    const next = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    if (!previous && !next) return;
    event.preventDefault();
    event.stopPropagation();
    step(previous ? -1 : 1);
  };
  return <GalleryContext.Provider value={gallery}>
    {children}
    {photo && <Modal className={`image-modal${buttons.length > 1 ? ' image-gallery' : ''}`} labelledBy={labelId} region="이미지 크게 보기" onClose={close} onKeyDown={onKeyDown}>
      <span className="image-modal-frame">
        <MenuImage key={photo.id} src={photo.src} alt={photo.alt} name={photo.name} blob={photo.blob} referrerPolicy="no-referrer" onClick={close} onSwipe={buttons.length > 1 ? step : undefined} />
        <span id={labelId} className="image-gallery-label" aria-live="polite">{photo.alt}{buttons.length > 1 && ` (${index + 1}/${buttons.length})`}</span>
        <IconButton icon="x" label="닫기" onClick={close} />
        {photo.original}
      </span>
      {buttons.length > 1 && <>
        <button type="button" className="image-gallery-nav previous" aria-label="이전 사진" aria-keyshortcuts="ArrowLeft ArrowUp" aria-disabled={index === 0} onClick={() => step(-1)}>
          <Icon name="chevronLeft" size={24} />
        </button>
        <button type="button" className="image-gallery-nav next" aria-label="다음 사진" aria-keyshortcuts="ArrowRight ArrowDown" aria-disabled={index === buttons.length - 1} onClick={() => step(1)}>
          <Icon name="chevronRight" size={24} />
        </button>
      </>}
    </Modal>}
  </GalleryContext.Provider>;
}

type ThumbnailProps = ComponentProps<'button'> & { photo: Photo };

// A picture drawn where no ImageGallery wraps it would show the zoom cursor and then do nothing when clicked: it opens by itself instead (alone, no previous/next).
export function ImageThumbnail(props: ThumbnailProps) {
  const gallery = useContext(GalleryContext);
  return gallery || props.onClick ? <GalleryThumbnail {...props} /> : <GalleryScope><GalleryThumbnail {...props} /></GalleryScope>;
}

function GalleryThumbnail({ photo: { src, alt, name, blob, original, onView }, children, onClick, ...props }: ThumbnailProps) {
  const gallery = useContext(GalleryContext);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (gallery && !onClick) return gallery.register(button.current!, id, { src, alt, name, blob, original, onView });
  }, [gallery, id, src, alt, name, blob, original, onView, onClick]);
  return <button {...props} type="button" ref={button} onClick={onClick ?? (event => gallery?.open(event.currentTarget))}>{children}</button>;
}
