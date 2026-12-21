import { markdownMedia, type ChatMediaSpec } from './chat-media.ts';

// What a media tool made: a picture or a video (Codex's imageGeneration, Grok Build's image_gen / video_gen / image_to_video).
// `inline`: the file's own bytes, as a data URL (Codex sends base64 text; Grok's ACP image part is turned into a data URL by the server).
// `file`: a path or an HTTPS link in the output, shown through the same route as a picture in a reply (ChatMedia).
export type ToolMedia = { kind: 'inline'; type: 'image' | 'video'; src: string } | { kind: 'file'; spec: ChatMediaSpec };
export type ToolMediaResult = { media: ToolMedia[]; payload: boolean };

const VIDEO_TOOL = /video[\s_-]?(gen|generation)|image[\s_-]?to[\s_-]?video|imagine[\s_-]?video/i;
const IMAGE_TOOL = /image[\s_-]?(gen|generation|edit)/i;
const DATA_URL = /^data:((?:image|video)\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]+)$/;
const BASE64 = /^[A-Za-z0-9+/=\s]+$/;
const EXT = 'png|jpe?g|gif|webp|avif|mp4|webm';
const LINK = new RegExp(`https://[^\\s"'<>()\\[\\]\`]+?\\.(?:${EXT})(?=[?#\\s"'<>()\\[\\]\`,]|$)(?:\\?[^\\s"'<>()\\[\\]\`]*)?`, 'gi');
// 출력 전체가 경로 하나일 때. 공백은 절대·상대 경로로 시작할 때만 허용한다(macOS의 "Application Support"). 그러지 않으면 "Saved image to x.png" 같은 문장까지 경로가 된다
const MEDIA_PATH = new RegExp(`^(?:[^\\s"'<>|]+|(?:/|~/|\\.{1,2}/|[a-z]:[\\\\/])[^\\n"'<>|]*)\\.(?:${EXT})$`, 'i');

// Which media a tool name makes, or null for any other tool.
export function toolMediaKind(name: string): 'image' | 'video' | null {
  if (VIDEO_TOOL.test(name)) return 'video';
  return IMAGE_TOOL.test(name) ? 'image' : null;
}

// The MIME type of base64 data from its first bytes (the signatures of the usual picture and video formats); null for anything else.
function sniffBase64(data: string): string | null {
  let bytes: string;
  try { bytes = atob(data.slice(0, 16)); } catch { return null; }
  if (bytes.startsWith('\x89PNG')) return 'image/png';
  if (bytes.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (bytes.startsWith('GIF8')) return 'image/gif';
  if (bytes.startsWith('RIFF') && bytes.startsWith('WEBP', 8)) return 'image/webp';
  if (bytes.startsWith('\x1a\x45\xdf\xa3')) return 'video/webm';
  if (bytes.startsWith('ftyp', 4)) return bytes.startsWith('avif', 8) ? 'image/avif' : 'video/mp4';
  return null;
}

// The media in a media tool's output. Null when the tool is not a media tool or the output holds no picture or video (then it shows as plain text).
// `payload`: the output is the media itself (base64 or one link), so its text need not be shown too.
export function toolMedia(name: string, output: string): ToolMediaResult | null {
  if (!toolMediaKind(name)) return null;
  const text = output.trim();
  if (!text) return null;
  const data = DATA_URL.exec(text);
  if (data) return { media: [{ kind: 'inline', type: data[1].startsWith('video/') ? 'video' : 'image', src: `data:${data[1]};base64,${data[2].replace(/\s/g, '')}` }], payload: true };
  const base64 = text.replace(/\s/g, '');
  if (base64.length >= 64 && BASE64.test(text)) {
    const mime = sniffBase64(base64);
    if (mime) return { media: [{ kind: 'inline', type: mime.startsWith('video/') ? 'video' : 'image', src: `data:${mime};base64,${base64}` }], payload: true };
  }
  const found = [...text.matchAll(LINK)].map(match => match[0]);
  if (!text.includes('\n') && MEDIA_PATH.test(text)) found.push(text);
  const media = found.flatMap(src => { const spec = markdownMedia(src, ''); return spec ? [{ kind: 'file' as const, spec }] : []; });
  return media.length ? { media, payload: found.length === 1 && found[0] === text } : null;
}
