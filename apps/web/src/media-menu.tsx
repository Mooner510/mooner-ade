import { useEffect, useRef, useState, type ImgHTMLAttributes, type MouseEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { closeAll, PopupMenu, type MenuEntry } from './GitMenu';
import { clampZoom, IMAGE_ZOOM_HOME, isZoomed, wheelFactor, zoomAt, zoomView, type ImageZoom } from './image-zoom';
import { isMobile } from './mobile';
import { copyText, toast, toastCopied, toastFailed } from './toast';
import { openLink } from './ExternalLink';

// Right-click menu of a picture or video in a chat (the inline media, a sent or attached picture, and their enlarged view): copy, save, save as.
// The page may not fetch a remote https file (connect-src 'self'), so such a source can only be opened or have its address copied.
// `blob`: the file itself, where the page cannot fetch `source` (a remote device: connect-src 'none' blocks even a blob: URL).
type Target = { source: string; kind: 'image' | 'video'; name?: string; blob?: Blob; loadBlob?: () => Promise<Blob> };
const showSaveFilePicker = () => (window as unknown as { showSaveFilePicker?(options: object): Promise<{ createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }> }> }).showSaveFilePicker;
const isRemoteUrl = (source: string) => /^https?:/i.test(source);

// A data: URL is read here (connect-src blocks fetch of it); a local file is the app's own origin.
async function blobOf({ source, blob, loadBlob }: Target) {
  if (blob) return blob;
  if (loadBlob) return loadBlob();
  const data = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(source);
  if (!data) return (await fetch(source)).blob();
  const bytes = data[2] ? Uint8Array.from(atob(data[3]), char => char.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(data[3]));
  return new Blob([bytes], { type: data[1] });
}
const fileName = ({ source, kind, name, blob }: Target) => {
  const mime = blob?.type || /^data:([^;,]*)/.exec(source)?.[1] || '', ext = /^(image|video)\/([\w.+-]+)/.exec(mime)?.[2].replace('svg+xml', 'svg').replace('jpeg', 'jpg');
  return (name?.replace(/.*[\\/]/, '') || (ext ? `${kind}.${ext}` : kind));
};
const failed = (text: string) => toast('error', text);

async function copyImage(target: Target) {
  try {
    let blob = await blobOf(target);
    if (blob.type !== 'image/png') { // the clipboard takes PNG everywhere; draw anything else onto a canvas first
      const bitmap = await createImageBitmap(blob), canvas = document.createElement('canvas');
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
      blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(png => png ? resolve(png) : reject(new Error('png')), 'image/png'));
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    toastCopied();
  } catch { toastFailed(); }
}
// A plain download: the browser (the desktop app asks where) saves the file the anchor points at.
async function save(target: Target) {
  try {
    const url = target.loadBlob ? URL.createObjectURL(await target.loadBlob()) : null;
    const link = document.createElement('a');
    link.href = url ?? target.source; link.download = fileName(target); link.click();
    if (url) setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } catch { failed('저장하지 못했습니다'); }
}
async function saveAs(target: Target) {
  try {
    const handle = await showSaveFilePicker()!({ suggestedName: fileName(target) }), file = await handle.createWritable();
    await file.write(await blobOf(target)); await file.close(); // ponytail: the whole file in memory, stream it if videos get huge
    toast('download_done', '저장했습니다');
  } catch (error) { if ((error as Error).name !== 'AbortError') failed('저장하지 못했습니다'); }
}

const items = (target: Target): MenuEntry[] => isRemoteUrl(target.source) ? [
  { label: '원본 열기', icon: 'externalLink', run: () => openLink(target.source) },
  { label: '링크 복사', icon: 'link', run: () => copyText(target.source) }
] : [
  target.kind === 'image' && { label: '이미지 복사', icon: 'copy', run: () => void copyImage(target) },
  { label: '저장', icon: 'download', run: () => void save(target) },
  !!showSaveFilePicker() && { label: '다른 이름으로 저장…', icon: 'save', run: () => void saveAs(target) }
];

// `open(...)` goes on an element's onContextMenu; `menu` is rendered once beside it. The menu is drawn into the body (or the open dialog) because a chat turn
// clips and positions fixed children itself (content-visibility), which would misplace it.
export function useMediaMenu() {
  const [state, setState] = useState<{ x: number; y: number; target: Target; host: Element } | null>(null);
  const close = () => setState(null);
  return {
    open: (source: string, kind: 'image' | 'video', name?: string, blob?: Blob, loadBlob?: () => Promise<Blob>) => (event: MouseEvent) => {
      event.preventDefault(); event.stopPropagation();
      setState({ x: event.clientX, y: event.clientY, target: { source, kind, name, blob, loadBlob }, host: (event.currentTarget as Element).closest('dialog[open]') ?? document.body });
    },
    menu: state && createPortal(<PopupMenu x={state.x} y={state.y} label={state.target.kind === 'image' ? '이미지 메뉴' : '영상 메뉴'} items={closeAll(items(state.target), close)} onClose={close} />, state.host)
  };
}

// The enlarged picture of a modal. Wheel or Ctrl+wheel (trackpad pinch) zooms around the pointer, a drag moves it, two fingers pinch.
// A click puts a zoomed picture back to its original size; at the original size it goes to `onClick` (the modals close).
export function MenuImage({ src, alt, name, blob, onClick, onSwipe, ...rest }: ImgHTMLAttributes<HTMLImageElement> & { src: string; name?: string; blob?: Blob; onSwipe?(direction: -1 | 1): void }) {
  const media = useMediaMenu();
  const [zoom, setZoom] = useState<ImageZoom>(IMAGE_ZOOM_HOME);
  const [slideX, setSlideX] = useState(0);
  const frame = useRef<HTMLSpanElement>(null), zoomRef = useRef(zoom), pointers = useRef(new Map<number, { x: number; y: number }>()), moved = useRef(false), start = useRef({ x: 0, y: 0 }), pinch = useRef(0);
  const swipePointer = useRef<number | null>(null);
  zoomRef.current = zoom;
  useEffect(() => setZoom(IMAGE_ZOOM_HOME), [src]);
  // Set from the frame's current box; the frame itself is not transformed, so its center is the zoom's origin.
  const apply = (update: (zoom: ImageZoom, box: DOMRect) => ImageZoom) => {
    const box = frame.current?.getBoundingClientRect();
    // zoomRef is set at once: two fingers send their moves before React renders, and each must continue from the last.
    if (box?.width && box.height) setZoom(zoomRef.current = update(zoomRef.current, box));
  };
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    // Not passive: Ctrl+wheel must not zoom the whole page.
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height) return;
      setZoom(zoomAt(zoomRef.current, wheelFactor(event.deltaY, event.deltaMode, event.ctrlKey), event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2, box.width, box.height, zoomView(box)));
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, []);
  const distance = () => { const [a, b] = [...pointers.current.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const down = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 1) {
      moved.current = false;
      start.current = { x: event.clientX, y: event.clientY };
      if (onSwipe && !isZoomed(zoomRef.current) && (event.pointerType === 'touch' || isMobile())) swipePointer.current = event.pointerId;
    } else {
      swipePointer.current = null;
      setSlideX(0);
      moved.current = true;
      pinch.current = distance();
    }
  };
  const move = (event: PointerEvent) => {
    const last = pointers.current.get(event.pointerId);
    if (!last) return;
    const dx = event.clientX - last.x, dy = event.clientY - last.y;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size >= 2) {
      const next = distance(), before = pinch.current;
      pinch.current = next;
      if (!before || !next) return;
      const [a, b] = [...pointers.current.values()];
      apply((current, box) => zoomAt(current, next / before, (a.x + b.x) / 2 - box.left - box.width / 2, (a.y + b.y) / 2 - box.top - box.height / 2, box.width, box.height, zoomView(box)));
    } else {
      // Under 4px of travel from the press it is still a click.
      const travelX = event.clientX - start.current.x, travelY = event.clientY - start.current.y;
      if (!moved.current && Math.hypot(travelX, travelY) < 4) return;
      moved.current = true;
      if (swipePointer.current === event.pointerId) {
        setSlideX(Math.abs(travelX) > Math.abs(travelY) * 1.3 ? travelX * 0.5 : 0);
        return;
      }
      apply((current, box) => clampZoom({ ...current, x: current.x + dx, y: current.y + dy }, box.width, box.height, zoomView(box)));
    }
  };
  const finish = (event: PointerEvent, commit: boolean) => {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size === 1) pinch.current = 0;
    if (swipePointer.current !== event.pointerId) return;
    swipePointer.current = null;
    setSlideX(0);
    if (!commit || isZoomed(zoomRef.current)) return;
    const dx = event.clientX - start.current.x, dy = event.clientY - start.current.y;
    const threshold = Math.max(24, Math.min(56, event.currentTarget.clientWidth / 3));
    if (Math.abs(dx) >= threshold && Math.abs(dx) > Math.abs(dy) * 1.3) {
      moved.current = true;
      onSwipe?.(dx < 0 ? 1 : -1);
    }
  };
  return <>
    <span ref={frame} className="image-zoom" data-zoomed={isZoomed(zoom) ? '' : undefined} onPointerDown={down} onPointerMove={move}
      onPointerUp={event => finish(event, true)} onPointerCancel={event => finish(event, false)} onLostPointerCapture={event => finish(event, false)}
      onClick={event => {
        // A drag or pinch ends with a click on the picture; that one is not a request to reset or close.
        if (moved.current) { moved.current = false; return; }
        if (isZoomed(zoomRef.current)) setZoom(IMAGE_ZOOM_HOME);
        else onClick?.(event as unknown as MouseEvent<HTMLImageElement>);
      }}>
      <img {...rest} src={src} alt={alt} draggable={false} style={{ transform: `translate(${zoom.x + slideX}px, ${zoom.y}px) scale(${zoom.scale})` }} onContextMenu={media.open(src, 'image', name, blob)} />
    </span>
    {media.menu}
  </>;
}
