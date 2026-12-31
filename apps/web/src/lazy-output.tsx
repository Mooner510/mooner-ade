import { useCallback, useEffect, useRef, useState } from 'react';
import { aheadKey, type LazyAhead } from './lazy-ahead';

// What a remote device that saves data did not get with the chat (server lazy-output.js), fetched when its card is opened: `chat/tool-output`
// of the open chat. A text tool's output comes as its first 1,000 characters and "더 보기" asks for the rest (no limit); `withInput` also asks
// for the call's whole input (the device got only its summary); `limit: 0` asks for no text at all.
export const LAZY_HEAD = 1000;
export type LazyFetched = { content?: string; contentSize?: number; stdout?: string; stdoutSize?: number; stderr?: string; stderrSize?: number; input?: Record<string, unknown> };
export type LazyFetch = (ref: string, limit?: number, withInput?: boolean) => Promise<LazyFetched>;
export type LazyState = 'loading' | 'ok' | 'error';
export type LazyOutput = ReturnType<typeof useLazyOutput>;

// `skip`: nothing to fetch (the card has it all); `data` then stays null. `ahead`: what came before the card was opened (lazy-ahead.ts) is there at once.
export function useLazyOutput(ref: string, fetch: LazyFetch, { limit = LAZY_HEAD as number | undefined, withInput = false, skip = false, ahead = undefined as LazyAhead | undefined } = {}) {
  const fetchRef = useRef(fetch); fetchRef.current = fetch;
  const key = aheadKey(ref, limit, withInput), held = skip ? undefined : ahead?.peek(key);
  const [data, setData] = useState<LazyFetched | null>(held ?? null), [whole, setWhole] = useState(false), [state, setState] = useState<LazyState>(skip || held ? 'ok' : 'loading');
  const run = useCallback((wanted: number | undefined, input: boolean, coming?: Promise<LazyFetched | null>) => {
    setState('loading');
    (coming ?? Promise.resolve(null)).then(value => value ?? fetchRef.current(ref, wanted, input)).then(value => { setData(prev => ({ ...prev, ...value })); setWhole(wanted === undefined); setState('ok'); }, () => setState('error'));
  }, [ref]);
  useEffect(() => {
    if (skip) return;
    const ready = ahead?.peek(key);
    if (ready) { setData(prev => ({ ...prev, ...ready })); setWhole(limit === undefined); setState('ok'); }
    else run(limit, withInput, ahead?.pending(key));
  }, [run, skip, limit, withInput, ahead, key]);
  return { data, state, more: () => run(undefined, false), retry: () => run(whole ? undefined : limit, withInput && !data?.input) };
}

// Under a card's text: the loading line, the retry, or "더 보기" with how much is still out.
export function LazyMore({ rest, state, onMore, onRetry }: { rest: number; state: LazyState; onMore(): void; onRetry(): void }) {
  if (state === 'error') return <button type="button" className="chat-command-more" onClick={onRetry}>불러오지 못했습니다. 다시 시도</button>;
  if (state === 'loading') return <p className="chat-tool-note">불러오는 중…</p>;
  return rest > 0 ? <button type="button" className="chat-command-more" onClick={onMore}>{`더 보기 (${rest.toLocaleString()}자 더)`}</button> : null;
}
