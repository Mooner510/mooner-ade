// Chat images are sent inline, so anything over the Claude API's 5MB per-image cap is reduced here before it is attached.
// JPEG and WebP drop quality first (same pixels). A PNG without transparency (a screenshot) becomes a JPEG at its own size: that keeps text
// readable where scaling the PNG down would not. A PNG with transparency has no quality knob and scales down just enough (a JPEG would turn
// the transparency into a background). A GIF over the cap becomes one JPEG of its first frame: a canvas cannot keep the animation.

export const MAX_CHAT_IMAGES = 6;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_BASE64 = 4 * Math.ceil(MAX_IMAGE_BYTES / 3);

export const base64Bytes = (data: string) => Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
export const imageWithinLimit = (byteLength: number, base64Length: number) => byteLength <= MAX_IMAGE_BYTES && base64Length <= MAX_IMAGE_BASE64;

export type FitSpec = { width: number; height: number; mime: string; quality: number };
export type FitEncoded = { mime: string; bytes: Uint8Array };

// `opaque`: the picture has no transparent pixel, so a PNG may leave as a JPEG.
export const fitOutputMime = (mime: string, opaque = false) => mime === 'image/png' ? (opaque ? 'image/jpeg' : 'image/png') : mime === 'image/webp' ? 'image/webp' : 'image/jpeg';

// `encode` draws one attempt. Return null when that size cannot be drawn; the next attempt is smaller.
export async function fitImageBytes(
  input: { mime: string; byteLength: number; width: number; height: number; opaque?: boolean },
  encode: (spec: FitSpec) => Promise<FitEncoded | null>,
  limit = MAX_IMAGE_BYTES,
): Promise<{ mime: string; bytes: Uint8Array }> {
  const mime = fitOutputMime(input.mime, input.opaque), lossy = mime !== 'image/png';
  // Quality first while the bitmap is drawable. A long edge past this is scaled before the first encode, so a phone photo does not allocate the full bitmap.
  const MAX_DRAW_EDGE = 4096;
  let scale = !lossy && input.byteLength > limit ? Math.min(1, Math.sqrt((limit * 0.92) / input.byteLength)) : 1;
  const longEdge = Math.max(input.width, input.height, 1);
  if (longEdge > MAX_DRAW_EDGE) scale = Math.min(scale, MAX_DRAW_EDGE / longEdge);
  let quality = lossy ? 0.92 : 1;
  for (let attempt = 0; attempt < 8; attempt++) {
    const width = Math.max(1, Math.round(input.width * scale)), height = Math.max(1, Math.round(input.height * scale));
    const encoded = await encode({ width, height, mime, quality });
    if (encoded && encoded.bytes.length > 0 && encoded.bytes.length <= limit) return { mime: encoded.mime || mime, bytes: encoded.bytes };
    if (!encoded) { scale *= 0.7; continue; }
    if (lossy && quality > 0.8 && scale >= 0.999) { quality = Math.round((quality - 0.06) * 100) / 100; continue; }
    const ratio = Math.sqrt(limit / encoded.bytes.length) * 0.96;
    scale *= Math.min(0.9, Math.max(0.45, ratio));
    if (lossy) quality = 0.86;
  }
  throw new Error('이미지를 5MB 아래로 줄이지 못했습니다. 더 작은 이미지나 화면 일부만 캡쳐해 다시 시도하세요.');
}

const readAsDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error ?? new Error('이미지를 읽지 못했습니다.'));
  reader.readAsDataURL(file);
});

const loadImage = (url: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error('이미지를 열지 못했습니다. 손상되었거나 지원하지 않는 형식일 수 있어요. PNG, JPEG, WebP, GIF 파일로 다시 시도하세요.'));
  image.src = url;
});

const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

// Whether any pixel of the picture is not fully opaque. It is looked at small (a hole of one pixel still lowers the average there); where it
// cannot be looked at, the answer is "yes", which keeps a PNG a PNG.
function hasTransparency(image: HTMLImageElement) {
  try {
    const scale = Math.min(1, 512 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const draw = canvas.getContext('2d', { willReadFrequently: true });
    if (!draw) return true;
    draw.drawImage(image, 0, 0, canvas.width, canvas.height);
    const { data } = draw.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
    return false;
  } catch { return true; }
}

const encodeCanvas = async (image: CanvasImageSource, spec: FitSpec): Promise<FitEncoded | null> => {
  const canvas = document.createElement('canvas');
  canvas.width = spec.width; canvas.height = spec.height;
  const draw = canvas.getContext('2d');
  if (!draw) return null;
  if (spec.mime === 'image/jpeg') { draw.fillStyle = '#fff'; draw.fillRect(0, 0, spec.width, spec.height); }
  draw.imageSmoothingEnabled = true; draw.imageSmoothingQuality = 'high';
  draw.drawImage(image, 0, 0, spec.width, spec.height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(result => resolve(result), spec.mime, spec.quality));
  const encoded = blob ?? (spec.mime === 'image/webp'
    ? await new Promise<Blob | null>(resolve => canvas.toBlob(result => resolve(result), 'image/jpeg', spec.quality))
    : null);
  if (!encoded) return null;
  return { mime: encoded.type || spec.mime, bytes: new Uint8Array(await encoded.arrayBuffer()) };
};

// `limit` below the API's cap shrinks more (a phone sends over a slow link: ChatPane passes REMOTE_IMAGE_BYTES there).
export const REMOTE_IMAGE_BYTES = 1_200_000;
export type ChatImageData = { mime: string; data: string; url: string };
export type ChatImageOriginal = { bytes: number; image?: ChatImageData };
export async function prepareChatImage(file: File, limit = MAX_IMAGE_BYTES, { keepOriginal = false } = {}): Promise<ChatImageData & { reduced: boolean; original?: ChatImageOriginal }> {
  limit = Math.min(limit, MAX_IMAGE_BYTES);
  const url = await readAsDataUrl(file), data = url.slice(url.indexOf(',') + 1);
  const byteLength = Math.max(file.size, base64Bytes(data));
  const source = { mime: file.type, data, url };
  if (byteLength <= limit && data.length <= 4 * Math.ceil(limit / 3)) return { ...source, reduced: false };
  const image = await loadImage(url);
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('이미지를 열지 못했습니다. 손상되었거나 지원하지 않는 형식일 수 있어요. PNG, JPEG, WebP, GIF 파일로 다시 시도하세요.');
  const opaque = file.type === 'image/png' && !hasTransparency(image);
  const fitted = await fitImageBytes({ mime: file.type, byteLength, width: image.naturalWidth, height: image.naturalHeight, opaque }, spec => encodeCanvas(image, spec), limit);
  const out = bytesToBase64(fitted.bytes);
  const original = keepOriginal ? { bytes: byteLength, image: imageWithinLimit(byteLength, data.length) ? source : undefined } : undefined;
  return { mime: fitted.mime, data: out, url: `data:${fitted.mime};base64,${out}`, reduced: true, original };
}

// The thread shows these instead of the full images (which only go to the agent): small JPEGs that fit the event log. Failure just means no preview.
export const chatThumbnail = (url: string) => new Promise<string | null>(resolve => {
  const image = new Image();
  image.onload = () => {
    const scale = Math.min(1, 640 / Math.max(image.naturalWidth, image.naturalHeight)), canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const draw = canvas.getContext('2d'); if (!draw) return resolve(null);
    draw.fillStyle = '#fff'; draw.fillRect(0, 0, canvas.width, canvas.height); draw.drawImage(image, 0, 0, canvas.width, canvas.height);
    const out = canvas.toDataURL('image/jpeg', 0.6); resolve(out.length <= 150_000 ? out : null);
  };
  image.onerror = () => resolve(null); image.src = url;
});
