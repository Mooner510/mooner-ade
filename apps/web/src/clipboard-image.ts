// The chat's "clipboard image" attach: the copied picture becomes a File that goes through the same path as a picked one.
// On the phone the app around the page reads the clipboard (transport.remoteReadClipboard, a tap is required); a browser asks navigator.clipboard.
import { validClip } from './clipboard-share.ts';

export type ClipImage = { file: File } | { message: string };

const EMPTY = '클립보드에 이미지가 없습니다. 이미지를 복사한 뒤 다시 눌러 주세요.';
const EXTENSION: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
export const CHAT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

// A picker may hand over a file whose type is empty (or the nonstandard image/jpg); the name's extension says what it is.
export function chatImageFile(file: File): File | null {
  if (CHAT_IMAGE_TYPES.includes(file.type)) return file;
  const type = file.type === 'image/jpg' ? 'image/jpeg' : (!file.type || file.type === 'application/octet-stream') ? EXTENSION[file.name.split('.').pop()?.toLowerCase() ?? ''] : undefined;
  return type ? new File([file], file.name, { type, lastModified: file.lastModified }) : null;
}

const stamp = (mime: string) => `clipboard-${Date.now()}.${mime === 'image/png' ? 'png' : mime === 'image/jpeg' ? 'jpg' : mime === 'image/gif' ? 'gif' : 'webp'}`;

// The app's answer to `clip-read`: `{ clip }` (null when empty) or `{ error }`.
export function clipImageFromApp(answer: { error?: string; clip?: unknown }): ClipImage {
  if (answer.error === 'too-big') return { message: '클립보드의 이미지가 너무 큽니다. 8MB 아래로 줄여 다시 시도하세요.' };
  if (answer.error === 'gesture') return { message: '다시 한 번 눌러 주세요.' };
  if (answer.error) return { message: '클립보드를 읽지 못했습니다. 앱을 최신 버전으로 업데이트했는지 확인하세요.' };
  const clip = validClip(answer.clip);
  if (!clip || clip.kind !== 'image') return { message: EMPTY };
  const bin = atob(clip.data), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { file: new File([bytes], stamp(clip.mime), { type: clip.mime }) };
}

export async function clipImageFromBrowser(read: (() => Promise<{ types: readonly string[]; getType(type: string): Promise<Blob> }[]>) | undefined): Promise<ClipImage> {
  if (!read) return { message: '이 브라우저에서는 클립보드의 이미지를 읽을 수 없습니다. 입력창에 붙여넣어 주세요.' };
  let items;
  try { items = await read(); } catch { return { message: '클립보드를 읽지 못했습니다. 읽기 권한을 허용했는지 확인하세요.' }; }
  for (const item of items) {
    const type = CHAT_IMAGE_TYPES.find(candidate => item.types.includes(candidate));
    if (type) { const blob = await item.getType(type); return { file: new File([blob], stamp(type), { type }) }; }
  }
  return { message: EMPTY };
}

// A picture the phone's keyboard inserted into a text field, as the app hands it over ({ mime, data: base64 }). Null for anything else.
export function keyboardImageFile(message: { mime?: unknown; data?: unknown }): File | null {
  const mime = typeof message.mime === 'string' ? message.mime : '';
  if (!CHAT_IMAGE_TYPES.includes(mime) || typeof message.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(message.data)) return null;
  try {
    const bin = atob(message.data), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.length ? new File([bytes], stamp(mime), { type: mime }) : null;
  } catch { return null; }
}
