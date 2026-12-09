export const MEDIA_LANG = 'ade-media';
export const COMPARE_LANG = 'ade-compare';

export type ChatMediaSpec = { type: 'image' | 'video'; src: string; alt?: string; remote: boolean };

export function parseChatMedia(code: string): ChatMediaSpec | null {
  let value;
  try { value = JSON.parse(code); } catch { return null; }
  return chatMediaSpec(value);
}

// A Markdown image carries no type: the extension tells a video from a picture.
export function markdownMedia(src: string, alt: string): ChatMediaSpec | null {
  return chatMediaSpec({ type: /\.(mp4|webm)(?:[?#].*)?$/i.test(src) ? 'video' : 'image', src, alt });
}

function chatMediaSpec(value: any): ChatMediaSpec | null {
  if (!value || (value.type !== 'image' && value.type !== 'video') || typeof value.src !== 'string') return null;
  const src = value.src.trim();
  if (!src || src.length > 8192 || /[\u0000-\u001f\u007f]/.test(src)) return null;
  const alt = typeof value.alt === 'string' ? value.alt.trim().slice(0, 300) : undefined;
  if (/^https:\/\//i.test(src)) {
    try {
      const url = new URL(src);
      if (url.username || url.password) return null;
      return { type: value.type, src: url.href, alt, remote: true };
    } catch { return null; }
  }
  if (/^[\\/]{2}|[\\/]$/.test(src) || (/^[\w+.-]+:/.test(src) && !/^[a-z]:[\\/]/i.test(src))) return null;
  return { type: value.type, src, alt, remote: false };
}

// A before/after pair (```ade-compare): two pictures of the same thing, shown side by side, under a slider or one over the other.
// Each side is a path or HTTPS URL string, or { src, alt?, label? }; `label` replaces the "이전" / "이후" chip. Pictures only, no videos.
export type ChatCompareSide = ChatMediaSpec & { label?: string };
export type ChatCompareSpec = { title?: string; before: ChatCompareSide; after: ChatCompareSide };

export function parseChatCompare(code: string): ChatCompareSpec | null {
  let value;
  try { value = JSON.parse(code); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const before = compareSide(value.before), after = compareSide(value.after);
  if (!before || !after) return null;
  const title = typeof value.title === 'string' ? value.title.trim().slice(0, 120) : '';
  return { ...(title && { title }), before, after };
}

function compareSide(value: any): ChatCompareSide | null {
  const spec = chatMediaSpec(typeof value === 'string' ? { type: 'image', src: value } : value && { ...value, type: 'image' });
  if (!spec) return null;
  const label = typeof value?.label === 'string' ? value.label.trim().slice(0, 40) : '';
  return label ? { ...spec, label } : spec;
}
