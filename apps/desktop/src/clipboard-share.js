// A clipboard shared between this PC and a paired phone (or another PC's remote window). Text or one image, unchanged:
// nothing is trimmed or saved, and over the limit the whole clip is refused. The same checks live in the remote plugin
// (remote/lib/clipboard.js) and in apps/web/src/clipboard-share.ts. Keep them together.
export const CLIP_TEXT_MAX = 1024 * 1024;
export const CLIP_IMAGE_MAX = 8 * 1024 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

// The clip, or null when it is empty, the wrong shape, or too big. `data` is standard base64 of the image bytes.
export function validClip(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.kind === 'text') {
    const text = value.text;
    if (typeof text !== 'string' || text.length === 0 || text.includes('\0')) return null;
    if (Buffer.byteLength(text) > CLIP_TEXT_MAX) return null;
    return { kind: 'text', text };
  }
  if (value.kind !== 'image') return null;
  const mime = value.mime === 'image/png' ? 'image/png' : value.mime === 'image/jpeg' ? 'image/jpeg' : '';
  if (!mime || typeof value.data !== 'string' || value.data.length === 0 || value.data.length > Math.ceil(CLIP_IMAGE_MAX / 3) * 4 + 4) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value.data)) return null;
  const bytes = Buffer.from(value.data, 'base64');
  if (bytes.length === 0 || bytes.length > CLIP_IMAGE_MAX) return null;
  if (bytes.toString('base64') !== value.data) return null;
  const magic = mime === 'image/png' ? PNG : JPEG;
  if (bytes.length < magic.length || !bytes.subarray(0, magic.length).equals(magic)) return null;
  return { kind: 'image', mime, data: value.data };
}

// Electron 44's main-process clipboard is the web's: `read()` answers with ClipboardItems (MIME types, each read as a Blob), `readText()`
// and `has()` with a Promise, and `readImage`, `readBuffer` and `availableFormats` are gone. Reading is therefore always async.
// What is on `clipboard`, as a Map from MIME type to a function that reads those bytes. Never throws.
export async function clipboardTypes(clipboard) {
  const have = new Map();
  try {
    for (const item of (await clipboard.read?.()) ?? []) {
      for (const type of item.types ?? []) {
        if (!have.has(type)) have.set(type, async () => Buffer.from(await (await item.getType(type)).arrayBuffer()));
      }
    }
  } catch { /* nothing readable */ }
  return have;
}

const IMAGE_TYPES = ['image/png', 'image/jpeg'];

// What is on `clipboard` now: an image when there is one (as it was copied, PNG or JPEG), otherwise the text.
// `{ error: 'too-big' }` when it is there but over the limit, null when it is empty. Never throws.
export async function readSystemClipboard(clipboard) {
  try {
    const have = await clipboardTypes(clipboard);
    for (const mime of IMAGE_TYPES) {
      const load = have.get(mime);
      if (!load) continue;
      const bytes = await load();
      if (bytes.length > CLIP_IMAGE_MAX) return { error: 'too-big' };
      if (!bytes.length) continue;
      const clip = validClip({ kind: 'image', mime, data: bytes.toString('base64') });
      if (clip) return clip;
    }
  } catch { /* the picture could not be read: fall back to the text */ }
  let text = '';
  try { text = (await clipboard.readText?.()) ?? ''; } catch { return { error: 'read' }; }
  if (typeof text !== 'string' || text.length === 0) return null;
  if (text.includes('\0') || Buffer.byteLength(text) > CLIP_TEXT_MAX) return { error: 'too-big' };
  return { kind: 'text', text };
}

// Puts `clip` on `clipboard` as text or as an image (always PNG on the clipboard). False when it is not a clip or the image cannot be drawn.
// `ClipboardItem` is Electron's (the main process has no global one).
export async function writeSystemClipboard(clipboard, nativeImage, clip, ClipboardItem) {
  const clean = validClip(clip);
  if (!clean) return false;
  try {
    if (clean.kind === 'text') { await clipboard.writeText(clean.text); return true; }
    const image = nativeImage.createFromBuffer(Buffer.from(clean.data, 'base64'));
    if (!image || image.isEmpty?.()) return false;
    const png = clean.mime === 'image/png' ? Buffer.from(clean.data, 'base64') : image.toPNG();
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
    return true;
  } catch { return false; }
}

// ---- the one-line preview ------------------------------------------------------------------------------------------
// What the status-bar menu and a device's menu show of a clip: short text in full, longer text cut after 16 characters,
// a picture or file by its type, name and size. The same rule lives in apps/web/src/clipboard-share.ts (clipBrief). Keep them together.
export const BRIEF_TEXT_CHARS = 16;

export const sizeText = bytes => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${bytes < 10 * 1024 ? (bytes / 1024).toFixed(1) : Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function briefText(text) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  if (!flat) return '(공백)';
  const chars = Array.from(flat);
  return chars.length < BRIEF_TEXT_CHARS ? flat : `${chars.slice(0, BRIEF_TEXT_CHARS).join('')}…`;
}

export const imageBytes = data => Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);

export function briefClip(clip) {
  if (clip.kind === 'text') return briefText(clip.text);
  return `${clip.mime === 'image/png' ? 'PNG' : 'JPEG'} 이미지 · ${sizeText(imageBytes(clip.data))}`;
}

// Copied files: `files` is [{ name, size }] (size null for a folder). The first one by name, the rest by count, and the total size.
export function briefFiles(files) {
  const first = files[0];
  if (!first) return '';
  const chars = Array.from(first.name);
  const name = chars.length > 40 ? `${chars.slice(0, 37).join('')}…` : first.name;
  const more = files.length > 1 ? ` 외 ${files.length - 1}개` : '';
  const known = files.filter(file => typeof file.size === 'number');
  if (!known.length) return `${name}${more} · 폴더`;
  return `${name}${more} · ${sizeText(known.reduce((sum, file) => sum + file.size, 0))}`;
}
