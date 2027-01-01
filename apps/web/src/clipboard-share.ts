// What a paired phone and this PC may hand each other: text or one image, unchanged. The same limits and the same picture
// checks live in apps/desktop/src/clipboard-share.js and in the remote plugin (remote/lib/clipboard.js). Keep them together.
export const CLIP_TEXT_MAX = 1024 * 1024;
export const CLIP_IMAGE_MAX = 8 * 1024 * 1024;
const PNG = [0x89, 0x50, 0x4e, 0x47];
const JPEG = [0xff, 0xd8, 0xff];

export type Clip = { kind: 'text'; text: string } | { kind: 'image'; mime: 'image/png' | 'image/jpeg'; data: string };
export type ClipRead = Clip | null | { error: 'too-big' | 'read' | 'gesture' };
export type ClipTarget = { id: string; name: string };

const byteLength = (text: string) => new TextEncoder().encode(text).length;

function imageBytes(data: string): Uint8Array | null {
  try {
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    let out = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) out += String.fromCharCode(...bytes.subarray(i, i + chunk));
    if (btoa(out) !== data) return null;
    return bytes;
  } catch { return null; }
}

const starts = (bytes: Uint8Array, magic: number[]) => magic.every((byte, index) => bytes[index] === byte);

// The clip, or null when it is empty, the wrong shape, or too big. `data` is standard base64 of the image bytes.
export function validClip(value: unknown): Clip | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const clip = value as { kind?: unknown; text?: unknown; mime?: unknown; data?: unknown };
  if (clip.kind === 'text') {
    const text = clip.text;
    if (typeof text !== 'string' || text.length === 0 || text.includes('\0')) return null;
    if (byteLength(text) > CLIP_TEXT_MAX) return null;
    return { kind: 'text', text };
  }
  if (clip.kind !== 'image') return null;
  const mime = clip.mime === 'image/png' ? 'image/png' : clip.mime === 'image/jpeg' ? 'image/jpeg' : '';
  if (!mime || typeof clip.data !== 'string' || clip.data.length === 0 || clip.data.length > Math.ceil(CLIP_IMAGE_MAX / 3) * 4 + 4) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clip.data)) return null;
  const bytes = imageBytes(clip.data);
  if (!bytes || bytes.length === 0 || bytes.length > CLIP_IMAGE_MAX) return null;
  if (!starts(bytes, mime === 'image/png' ? PNG : JPEG)) return null;
  return { kind: 'image', mime, data: clip.data };
}

const sizeText = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${bytes < 10 * 1024 ? (bytes / 1024).toFixed(1) : Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

// What the menu shows. The text is shortened for the preview only; the clip that is sent is the original.
export function clipSummary(clip: Clip): { kind: Clip['kind']; text: string; image?: string } {
  if (clip.kind === 'text') {
    const flat = clip.text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
    return { kind: 'text', text: flat.length > 280 ? `${flat.slice(0, 280)}…` : flat };
  }
  const bytes = Math.floor(clip.data.length * 3 / 4) - (clip.data.endsWith('==') ? 2 : clip.data.endsWith('=') ? 1 : 0);
  return { kind: 'image', text: `${clip.mime === 'image/png' ? 'PNG' : 'JPEG'} 이미지 · ${sizeText(bytes)}`, ...(clip.data.length <= 1_500_000 && { image: `data:${clip.mime};base64,${clip.data}` }) };
}

// The one-line preview of a clip: short text in full, longer text cut after 16 characters, a picture by its type and size.
// The same rule lives in apps/desktop/src/clipboard-share.js (briefClip). Keep them together.
export const BRIEF_TEXT_CHARS = 16;
export function briefText(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return '(공백)';
  const chars = Array.from(flat);
  return chars.length < BRIEF_TEXT_CHARS ? flat : `${chars.slice(0, BRIEF_TEXT_CHARS).join('')}…`;
}
export function clipBrief(clip: Clip): string {
  if (clip.kind === 'text') return briefText(clip.text);
  const bytes = Math.floor(clip.data.length * 3 / 4) - (clip.data.endsWith('==') ? 2 : clip.data.endsWith('=') ? 1 : 0);
  return `${clip.mime === 'image/png' ? 'PNG' : 'JPEG'} 이미지 · ${sizeText(bytes)}`;
}

// What the PC has ready for a device (clipboard-sync.js): a preview line only. `sendable` is false for a file or an over-limit clip.
export type ClipStaged = { summary: string; sendable: boolean };
export type ClipSync = { auto: boolean; instant: boolean; active: boolean; staged: ClipStaged | null; sent: number };

// Devices the plugin with `clipboard` says are connected right now (docs/PLUGINS.md: its view's list `phones`). With a badge but no list yet, one target means every connected device.
export function clipTargets(plugin: { host?: string[]; badge?: { text: string } | null; view?: { lists?: { id: string; items: { id: string; label: string; tag?: { text: string } }[] }[] } | null } | null | undefined): ClipTarget[] {
  if (!plugin?.host?.includes('clipboard')) return [];
  const list = plugin.view?.lists?.find(item => item.id === 'phones');
  const live = (list?.items ?? []).filter(item => item.tag?.text === '접속 중');
  if (live.length) return live.map(item => ({ id: item.id, name: item.label || '기기' }));
  if (plugin.badge) return [{ id: '', name: '연결된 기기' }];
  return [];
}
