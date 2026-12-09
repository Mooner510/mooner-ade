// The thread shows a small JPEG preview of each picture the user sent (docs/ARCHITECTURE.md, "이미지 첨부 미리보기"); only that preview is kept in the event log.
// While this page is open the full picture is still in memory, so the enlarged view can use it: this remembers it under the preview's own data URL,
// the one thing that comes back unchanged in the server's event. After a reload only the preview is left, and the enlarged view shows that.
const ORIGINALS = new Map<string, string>();
// A 5MB picture is about 6.7M characters as a data URL: keep a few recent ones, not every picture of a long chat.
export const ORIGINALS_MAX_ITEMS = 24, ORIGINALS_MAX_CHARS = 48_000_000;
let total = 0;

export function rememberOriginal(preview: string, original: string) {
  if (!preview || !original || preview === original) return;
  const old = ORIGINALS.get(preview);
  if (old !== undefined) { total -= old.length; ORIGINALS.delete(preview); }
  ORIGINALS.set(preview, original); total += original.length;
  for (const [key, value] of ORIGINALS) {
    if (ORIGINALS.size <= ORIGINALS_MAX_ITEMS && total <= ORIGINALS_MAX_CHARS) break;
    if (ORIGINALS.size === 1) break; // a single picture is kept even above the cap
    ORIGINALS.delete(key); total -= value.length;
  }
}

/** The full picture behind a preview, or the preview itself when it is not (or no longer) remembered. */
export const originalOf = (preview: string) => ORIGINALS.get(preview) ?? preview;

export const forgetOriginals = () => { ORIGINALS.clear(); total = 0; };
