// The start gate (docs/plan/ORCH_CONTEXT_PACK_20261208.md 10.6): a prompt cache holds a prefix only from the first response of the session that wrote it. Two
// sessions that start together with the same prefix, while nothing has written it yet, both write it and both pay the write price. So the sessions of one prefix
// start one after the other until the first has put out its first output (a text or a tool call, not the whole answer); the rest then read what it wrote.
//   - the prefix is the key: the agent, the model, the account and the text of the instructions the sessions share. Sessions of another prefix never wait for each other.
//   - warm: a session of that prefix gave output less than a cache lifetime ago, so the next one starts at once.
//   - the wait has a ceiling (the first output is late, or the first session fails or is stopped): then it goes on and starts anyway.
//   enter(key, owner)  -> { role: 'warm' | 'lead' | 'followed' | 'timeout', waitedMs }  (await it before the session's first message)
//   output(owner)      the owner's session gave its first output: the prefix is warm, the ones waiting start
//   abandon(owner)     the owner's start failed before any output: the ones waiting start (they do not wait for a cache that was not written)
import { createHash } from 'node:crypto';

export const GATE = { maxWaitMs: 20_000, ttlMs: 5 * 60_000 };

export const gateKeyOf = (...parts) => createHash('sha1').update(parts.map(part => String(part ?? '')).join('\u0000')).digest('hex').slice(0, 16);

export function createStartGate({ now = Date.now, config = GATE, timer = (ms, fn) => { const id = setTimeout(fn, ms); id.unref?.(); return () => clearTimeout(id); } } = {}) {
  const keys = new Map(), leads = new Map(); // key -> { warmUntil, lead }; owner -> key
  const lift = (key, outcome) => { const state = keys.get(key); if (!state?.lead) return; const { lead } = state; state.lead = null; leads.delete(lead.owner); lead.cancel(); lead.settle(outcome); };
  return {
    async enter(key, owner) {
      const began = now(), deadline = began + config.maxWaitMs;
      let waited = false, outcome = null;
      for (;;) {
        const state = keys.get(key) ?? (keys.set(key, { warmUntil: 0, lead: null }), keys.get(key));
        if (state.warmUntil > now()) return { role: waited ? 'followed' : 'warm', waitedMs: Math.max(0, now() - began) };
        if (!state.lead) {
          // The first of the prefix: it starts now, and the others wait for its first output (or for the ceiling).
          let settle; const done = new Promise(resolve => { settle = resolve; });
          const lead = { owner, done, settle, cancel: timer(config.maxWaitMs, () => lift(key, 'timeout')) };
          state.lead = lead; leads.set(owner, key);
          return { role: waited && outcome === 'timeout' ? 'timeout' : 'lead', waitedMs: Math.max(0, now() - began) };
        }
        if (now() >= deadline) return { role: 'timeout', waitedMs: Math.max(0, now() - began) };
        waited = true;
        outcome = await state.lead.done;
        if (outcome === 'timeout') return { role: 'timeout', waitedMs: Math.max(0, now() - began) };
        // 'output': the loop sees it warm and passes. 'failed': it takes the lead itself.
      }
    },
    output(owner) {
      const key = leads.get(owner);
      if (key === undefined) return false;
      const state = keys.get(key);
      if (state) state.warmUntil = now() + config.ttlMs;
      lift(key, 'output');
      return true;
    },
    abandon(owner) { const key = leads.get(owner); if (key !== undefined) lift(key, 'failed'); },
    // What is known now (tests, the board): how many prefixes are warm and how many have a session still to give its first output.
    view() { let warm = 0, leading = 0; for (const state of keys.values()) { if (state.warmUntil > now()) warm++; if (state.lead) leading++; } return { warm, leading }; }
  };
}
