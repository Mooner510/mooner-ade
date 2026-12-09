// Continue a runner that rests, or start a new one (docs/plan/ORCH_CONTEXT_PACK_20261208.md 5.3): a rule over what ADE already knows about a runner (the size of its
// conversation, how long its prompt cache lasts), so the orchestrator chooses with a reason instead of by habit. Pure; runners.js reads it into `overview`
// and, in contextMode "pack", holds a continue it advises against until the orchestrator says why.
//   state: the chat's state ({ status, contextTokens, cache: { at, ttl } }), `at`: now
// The thresholds are the first values of the design (the cost model of its section 8: a conversation past this size costs more to go on with than a new
// session that starts from the layers). They are corrected from the statistics the journal keeps (`choice`), not by hand.
export const CONTINUE = {
  maxTokens: 120_000, // a bigger conversation is not continued
  warmShare: 0.2 // the prompt cache must have at least this share of its lifetime left (a cold one is rewritten at the full price)
};

// { advice: 'continue' | 'fresh' | 'amend', why, warm?: minutes of cache left, contextTokens? } or null when nothing is known to base it on.
export function adviceOf(state, at, { agent = 'claude', parked = false } = {}) {
  if (!state) return parked ? { advice: 'fresh', why: 'its session is closed: continuing resumes the whole conversation with a cold prompt cache, and a new session starts from the topic\'s layers' } : null;
  if (state.status === 'working' || state.status === 'attention') return { advice: 'amend', why: 'it works: a change goes to its mailbox (runner_amend), a separate task to a new runner' };
  const tokens = Number.isFinite(state.contextTokens) ? state.contextTokens : undefined, cache = state.cache;
  const left = agent === 'claude' && Number.isFinite(cache?.at) && Number.isFinite(cache?.ttl) && cache.ttl > 0 ? cache.at + cache.ttl * 1000 - at : undefined;
  const warm = left === undefined ? undefined : Math.max(0, Math.round(left / 60_000)), share = left === undefined ? undefined : left / (cache.ttl * 1000);
  const known = { ...(warm !== undefined && { warm }), ...(tokens !== undefined && { contextTokens: tokens }) };
  if (tokens === undefined && share === undefined) return null;
  if (tokens !== undefined && tokens > CONTINUE.maxTokens) return { advice: 'fresh', why: `its conversation is ${Math.round(tokens / 1000)}k tokens (over ${CONTINUE.maxTokens / 1000}k): a new session from the topic's layers costs less`, ...known };
  if (share !== undefined && share < CONTINUE.warmShare) return { advice: 'fresh', why: `its prompt cache has ${warm} minutes left (under ${Math.round(CONTINUE.warmShare * 100)}% of its lifetime): continuing rewrites the whole conversation at full price`, ...known };
  return { advice: 'continue', why: `${tokens !== undefined ? `${Math.round(tokens / 1000)}k tokens` : 'small'}${warm !== undefined ? `, cache warm for ${warm} more minutes` : ''}: a short follow-up on the same files is cheapest here`, ...known };
}
