import { useState, type ImgHTMLAttributes, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { closeAll, PopupMenu, type MenuEntry } from './GitMenu';
import { copyText, toast, toastCopied, toastFailed } from './toast';

// Right-click menu of a picture or video in a chat (the inline media, a sent or attached picture, and their enlarged view): copy, save, save as.
// The page may not fetch a remote https file (connect-src 'self'), so such a source can only be opened or have its address copied.
// `blob`: the file itself, where the page cannot fetch `source` (a remote device: connect-src 'none' blocks even a blob: URL).
type Target = { source: string; kind: 'image' | 'video'; name?: string; blob?: Blob };
const showSaveFilePicker = () => (window as unknown as { showSaveFilePicker?(options: object): Promise<{ createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }> }> }).showSaveFilePicker;
const isRemoteUrl = (source: string) => /^https?:/i.test(source);

// A data: URL is read here (connect-src blocks fetch of it); a local file is the app's own origin.
async function blobOf({ source, blob }: Target) {
  if (blob) return blob;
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
function save(target: Target) {
  const link = document.createElement('a');
  link.href = target.source; link.download = fileName(target); link.click();
}
async function saveAs(target: Target) {
  try {
    const handle = await showSaveFilePicker()!({ suggestedName: fileName(target) }), file = await handle.createWritable();
    await file.write(await blobOf(target)); await file.close(); // ponytail: the whole file in memory, stream it if videos get huge
    toast('download_done', '저장했습니다');
  } catch (error) { if ((error as Error).name !== 'AbortError') failed('저장하지 못했습니다'); }
}

const items = (target: Target): MenuEntry[] => isRemoteUrl(target.source) ? [
  { label: '원본 열기', icon: 'externalLink', run: () => window.dispatchEvent(new CustomEvent('ade:link', { detail: target.source })) },
  { label: '링크 복사', icon: 'link', run: () => copyText(target.source) }
] : [
  target.kind === 'image' && { label: '이미지 복사', icon: 'copy', run: () => void copyImage(target) },
  { label: '저장', icon: 'download', run: () => save(target) },
  !!showSaveFilePicker() && { label: '다른 이름으로 저장…', icon: 'save', run: () => void saveAs(target) }
];

// `open(...)` goes on an element's onContextMenu; `menu` is rendered once beside it. The menu is drawn into the body (or the open dialog) because a chat turn
// clips and positions fixed children itself (content-visibility), which would misplace it.
export function useMediaMenu() {
  const [state, setState] = useState<{ x: number; y: number; target: Target; host: Element } | null>(null);
  const close = () => setState(null);
  return {
    open: (source: string, kind: 'image' | 'video', name?: string, blob?: Blob) => (event: MouseEvent) => {
      event.preventDefault(); event.stopPropagation();
      setState({ x: event.clientX, y: event.clientY, target: { source, kind, name, blob }, host: (event.currentTarget as Element).closest('dialog') ?? document.body });
    },
    menu: state && createPortal(<PopupMenu x={state.x} y={state.y} label={state.target.kind === 'image' ? '이미지 메뉴' : '영상 메뉴'} items={closeAll(items(state.target), close)} onClose={close} />, state.host)
  };
}

// The enlarged picture of a modal.
export function MenuImage({ src, alt, name, blob, ...rest }: ImgHTMLAttributes<HTMLImageElement> & { src: string; name?: string; blob?: Blob }) {
  const media = useMediaMenu();
  return <><img {...rest} src={src} alt={alt} onContextMenu={media.open(src, 'image', name, blob)} />{media.menu}</>;
}
