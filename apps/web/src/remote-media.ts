// A chat's pictures and videos on a remote device (docs/REMOTE_UI.md, "미디어 미리보기"). The page has no network path of its own, so they come through
// `chat/media`, base64, one piece at a time, and are shown from `blob:` URLs. Written for a small phone on a slow link: at most two requests in flight,
// a request that is no longer wanted stops after its piece, every piece goes straight into a Blob (the browser keeps those off the JS heap), and what is
// kept is bounded.
import { call, dataSaver } from './transport.ts';

const MiB = 1024 * 1024;
export const CHUNK = 3 * MiB;
// Large pictures use a preview of at most 1 MiB; the original is available in the gallery.
export const FIT = MiB;
const lowMemory = typeof navigator !== 'undefined' && ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 2;
export const VIDEO_LIMIT = (lowMemory ? 100 : 200) * MiB;       // the PC refuses over 200 MB; a phone with 2 GB or less keeps to 100 MB
const IMAGE_BUDGET = (lowMemory ? 20 : 40) * MiB;               // decoded-from-link pictures kept for the next time the chat scrolls back to them
export const savesData = dataSaver;

// `orch`: a picture or video kept with an orchestration report, read with `orch/media` instead (the report, not a chat's folder, holds it).
// `file`: a file of the project (the media tab, read with `project/media`; `version` counts the changes on disk), not one a chat names.
export type MediaRef = { projectId: string; chatId: string; path: string; orch?: OrchMedia; file?: { version: number } };
export type OrchMedia = { id: string; report: string; asset: string };
export const mediaKey = (ref: MediaRef) => ref.file ? `file
${ref.projectId}
${ref.path}
${ref.file.version}` : ref.orch ? `orch\n${ref.orch.id}\n${ref.orch.report}\n${ref.orch.asset}` : `${ref.projectId}\n${ref.chatId}\n${ref.path}`;
export type Piece = { type: string; size: number; version: string; reduced?: boolean; original?: number; oversize?: boolean; start?: number; end?: number; data?: string };
export type Loaded = { blob: Blob; size: number; reduced: boolean; original: number };
export type Result = { kind: 'ready'; loaded: Loaded } | { kind: 'oversize'; size: number } | { kind: 'toolarge'; size: number } | { kind: 'info'; size: number };

const mediaRequest = (ref: MediaRef): [string, Record<string, string>] => ref.file
  ? ['project/media', { projectId: ref.projectId, path: ref.path }]
  : ref.orch ? ['orch/media', { ...ref.orch }]
  : ['chat/media', { projectId: ref.projectId, id: ref.chatId, path: ref.path }];

export function videoStreamUrl(ref: MediaRef) {
  const [action, input] = mediaRequest(ref);
  return `/remote-video/${action}?${new URLSearchParams({ ...input, ...(ref.file && { v: String(ref.file.version) }) })}`;
}

export const sizeLabel = (bytes: number) => bytes >= MiB ? `${(bytes / MiB).toFixed(bytes >= 10 * MiB ? 0 : 1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`;

export class Stopped extends Error { constructor() { super('stopped'); } }

// Two requests at a time for everything: the chat's own events and a terminal share this link. Newest request first: what was scrolled to last is what is looked at.
let running = 0;
const waiting: Array<() => void> = [];
function slot(signal: AbortSignal): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const release = () => { running--; waiting.pop()?.(); };
    const start = () => { signal.removeEventListener('abort', abort); running++; resolve(release); };
    const abort = () => { const at = waiting.indexOf(start); if (at >= 0) waiting.splice(at, 1); reject(new Stopped()); };
    if (signal.aborted) return reject(new Stopped());
    if (running < 2) start();
    else { waiting.push(start); signal.addEventListener('abort', abort, { once: true }); }
  });
}
async function ask(ref: MediaRef, input: object, signal: AbortSignal): Promise<Piece> {
  const release = await slot(signal);
  try {
    if (signal.aborted) throw new Stopped();
    const [action, params] = mediaRequest(ref);
    return await call<Piece>(action, { ...params, ...input });
  }
  finally { release(); }
}

// One piece of base64 into a Blob without a second copy of the whole file: a loop, not `Array.from`.
export function pieceBlob(data: string, type: string): Blob {
  const fromBase64 = (Uint8Array as typeof Uint8Array & { fromBase64?(data: string): Uint8Array<ArrayBuffer> }).fromBase64;
  if (fromBase64) return new Blob([fromBase64(data)], { type });
  const binary = atob(data), bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at);
  return new Blob([bytes], { type });
}

// What the device already has of a file it started: kept while the page lives, so a scroll away and back, or a retry, goes on from the next piece.
type Partial = { version: string; parts: Blob[]; next: number };
const partials = new Map<string, Partial>();

/** The whole original, piece by piece (two in flight). `onProgress(received, total)`. Throws Stopped when `signal` aborts (what was received stays for the next call). */
export async function loadOriginal(ref: MediaRef, signal: AbortSignal, onProgress: (received: number, total: number) => void, known?: Piece): Promise<Loaded> {
  const key = mediaKey(ref);
  let head = known;
  if (!head) {
    const request = partials.has(key) ? { info: true } : { start: 0, length: CHUNK };
    head = await ask(ref, request, signal);
  }
  if (signal.aborted) throw new Stopped();
  const { size, version, type } = head;
  let held = partials.get(key);
  if (!held || held.version !== version) partials.set(key, held = { version, parts: [], next: 0 });
  const state = held;
  if (state.next === 0 && !head.reduced && head.start === 0 && typeof head.data === 'string') {
    const first = pieceBlob(head.data, type);
    if (first.size === Math.min(size, CHUNK)) { state.parts.push(first); state.next = first.size; }
  }
  const starts: number[] = [];
  for (let start = state.next; start < size; start += CHUNK) starts.push(start);
  const done = new Map<number, Blob>();
  let at = 0, failure: unknown = null;
  onProgress(state.next, size);
  const worker = async () => {
    while (!failure) {
      if (signal.aborted) throw new Stopped();
      const index = at++;
      if (index >= starts.length) return;
      const start = starts[index];
      let piece: Piece;
      try { piece = await ask(ref, { start, length: CHUNK }, signal); } catch (error) { failure = error; throw error; }
      if (piece.version !== version || typeof piece.data !== 'string') { failure = new Error('changed'); throw failure; }
      const blob = pieceBlob(piece.data, type);
      if (blob.size !== Math.min(CHUNK, size - start)) { failure = new Error('changed'); throw failure; }
      done.set(start, blob);
      // Pieces are kept in order: only what follows the last kept piece joins `parts` (a later one waits for the gap to fill).
      while (done.has(state.next)) { const blob = done.get(state.next)!; done.delete(state.next); state.parts.push(blob); state.next += blob.size; onProgress(state.next, size); }
    }
  };
  const results = await Promise.allSettled([worker(), worker()]);
  const failed = results.find(result => result.status === 'rejected');
  if (failure instanceof Error && failure.message === 'changed' && partials.get(key) === state) partials.delete(key);
  if (failed) throw failure ?? failed.reason;
  if (signal.aborted) throw new Stopped();
  if (partials.get(key) === state) partials.delete(key);
  return { blob: new Blob(state.parts, { type }), size, reduced: false, original: size };
}

/**
 * The first request of a picture or a video. An image asks for a preview, and data saving controls whether to fall back to the original. Answers:
 * `ready` (the file, or a smaller one: `reduced`), `oversize` (too big to send small: a card), `toolarge` (over the video limit), `info` (a big file whose pieces are asked next).
 */
export async function loadFirst(ref: MediaRef, kind: 'image' | 'video', signal: AbortSignal, onProgress: (received: number, total: number) => void, sizeOnly = false): Promise<Result> {
  const input = sizeOnly || partials.has(mediaKey(ref)) ? { info: true }
    : kind === 'image' ? { fit: FIT } : { start: 0, length: CHUNK };
  const head = await ask(ref, input, signal);
  if (signal.aborted) throw new Stopped();
  if (kind === 'video' && head.size > VIDEO_LIMIT) return { kind: 'toolarge', size: head.size };
  if (head.oversize) return savesData ? { kind: 'oversize', size: head.size }
    : { kind: 'ready', loaded: await loadOriginal(ref, signal, onProgress, head) };
  if (sizeOnly) return { kind: 'info', size: head.size };
  if (typeof head.data === 'string' && head.end === head.size) return { kind: 'ready', loaded: { blob: pieceBlob(head.data, head.type), size: head.size, reduced: head.reduced === true, original: head.original ?? head.size } };
  return { kind: 'ready', loaded: await loadOriginal(ref, signal, onProgress, head) };
}

// ---- what is kept ----
type Entry = { loaded: Loaded; url: string; users: number };
const entries = new Map<string, Entry>();   // oldest first; the video, if any, is the last one only
let kept = 0;
const originals = new Set<string>();         // pictures the user asked to see whole: they come whole again after a scroll away and back

export const wantsOriginal = (ref: MediaRef) => originals.has(mediaKey(ref));
export const markOriginal = (ref: MediaRef) => { originals.add(mediaKey(ref)); };
export const peek = (ref: MediaRef) => entries.get(mediaKey(ref)) ?? null;

function drop(key: string) {
  const entry = entries.get(key);
  if (!entry) return;
  URL.revokeObjectURL(entry.url); entries.delete(key); kept -= entry.loaded.blob.size;
}
function trim(keep: string) {
  for (const [key, entry] of entries) {
    if (kept <= IMAGE_BUDGET) break;
    if (key !== keep && entry.users === 0) drop(key);
  }
}
/** Keeps a loaded file; returns the object URL. A video replaces the previous unused one (they are large); pictures are trimmed to the budget, oldest unused first. */
export function keep(ref: MediaRef, kind: 'image' | 'video', loaded: Loaded): string {
  const key = mediaKey(ref);
  drop(key);
  if (kind === 'video') for (const [other, entry] of entries) if (entry.loaded.blob.type.startsWith('video/') && entry.users === 0) drop(other);
  const url = URL.createObjectURL(loaded.blob);
  entries.set(key, { loaded, url, users: 0 }); kept += loaded.blob.size;
  trim(key);
  return url;
}
export function hold(ref: MediaRef, on: boolean) {
  const entry = entries.get(mediaKey(ref));
  if (entry) { entry.users += on ? 1 : -1; if (!on) trim(''); }
}
