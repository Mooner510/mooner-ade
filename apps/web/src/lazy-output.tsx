import { useCallback, useEffect, useRef, useState } from 'react';

// Output a remote device did not get with the chat (server lazy-output.js): opening the card fetches its first 1,000 characters,
// "더 보기" the rest. `fetch(ref, limit?)` is `chat/tool-output` of the open chat; no limit asks for all of it.
export const LAZY_HEAD = 1000;
export type LazyFetched = { content?: string; contentSize?: number; stdout?: string; stdoutSize?: number; stderr?: string; stderrSize?: number };
export type LazyFetch = (ref: string, limit?: number) => Promise<LazyFetched>;
export type LazyState = 'loading' | 'ok' | 'error';

export function useLazyOutput(ref: string, fetch: LazyFetch) {
  const fetchRef = useRef(fetch); fetchRef.current = fetch;
  const [data, setData] = useState<LazyFetched | null>(null), [whole, setWhole] = useState(false), [state, setState] = useState<LazyState>('loading');
  const run = useCallback((limit?: number) => {
    setState('loading');
    fetchRef.current(ref, limit).then(value => { setData(value); setWhole(limit === undefined); setState('ok'); }, () => setState('error'));
  }, [ref]);
  useEffect(() => { run(LAZY_HEAD); }, [run]);
  return { data, state, more: () => run(), retry: () => run(whole ? undefined : LAZY_HEAD) };
}

// Under a card's text: the loading line, the retry, or "더 보기" with how much is still out.
export function LazyMore({ rest, state, onMore, onRetry }: { rest: number; state: LazyState; onMore(): void; onRetry(): void }) {
  if (state === 'error') return <button type="button" className="chat-command-more" onClick={onRetry}>불러오지 못했습니다. 다시 시도</button>;
  if (state === 'loading') return <p className="chat-tool-note">불러오는 중…</p>;
  return rest > 0 ? <button type="button" className="chat-command-more" onClick={onMore}>{`더 보기 (${rest.toLocaleString()}자 더)`}</button> : null;
}
