// The orchestration screen's conversation stream (the "HUD", like words on a car's windscreen): above the composer, only the user's last message and the
// orchestrator's answer to it, no tools and no status lines. The user decided how it goes (2026-12-09):
// - while the answer is being written, and until the user has seen the finished answer, it stays; an answer the user has not seen never starts to go;
// - once seen it stays HOLD_MS, then fades over FADE_MS and is gone (the "대화" button on the status line opens the whole conversation);
// - pointing at it or focusing it brings it back to full and starts the hold again when the pointer leaves;
// - a click anywhere outside it once the answer is finished puts it away at once: a short fade (HUD_DISMISS_MS), then only "대화" shows it again.
// "Seen" is decided by the screen (OrchestrationView.tsx HudStream): the window has focus, the orchestration screen is in front, the answer is fully in
// view, and there was at least one pointer or key input after the answer was finished. This file holds the times only, so it is tested on its own and the
// stage plugin (plugin API v5) gets the same phases through its bridge.

export const HUD_HOLD_MS = 5_000, HUD_FADE_MS = 10_000, HUD_DISMISS_MS = 600;
export type HudPhase = 'live' | 'hold' | 'fade' | 'gone';
// One exchange: `key` is the user's message (a new message starts a new exchange), `done` the orchestrator's turn is over, `seenAt` when the finished
// answer was first seen (null until then), `heldAt` when a pointer or focus last left it (restarts the hold), `dismissedAt` when a click outside put it away.
export type HudExchange = { key: string; mine: string; answer: string; done: boolean; seenAt: number | null; heldAt: number | null; dismissedAt?: number | null };
export type HudView = { phase: HudPhase; opacity: number; until: number | null };

// Where an exchange stands at `now`; `held`: a pointer is on it or it has focus. `until`: when the phase changes next (null: it waits for something
// other than time).
export function hudView(item: HudExchange | null, now: number, held = false): HudView {
  if (!item) return { phase: 'gone', opacity: 0, until: null };
  // Put away by a click outside: it goes whatever else holds it (the pointer is elsewhere by then).
  if (item.done && item.dismissedAt != null) {
    const gone = now - item.dismissedAt;
    return gone < HUD_DISMISS_MS ? { phase: 'fade', opacity: Math.max(0, 1 - gone / HUD_DISMISS_MS), until: item.dismissedAt + HUD_DISMISS_MS } : { phase: 'gone', opacity: 0, until: null };
  }
  if (!item.done || item.seenAt === null || held) return { phase: 'live', opacity: 1, until: null };
  const from = Math.max(item.seenAt, item.heldAt ?? 0), age = now - from;
  if (age < HUD_HOLD_MS) return { phase: 'hold', opacity: 1, until: from + HUD_HOLD_MS };
  if (age < HUD_HOLD_MS + HUD_FADE_MS) return { phase: 'fade', opacity: Math.max(0, 1 - (age - HUD_HOLD_MS) / HUD_FADE_MS), until: from + HUD_HOLD_MS + HUD_FADE_MS };
  return { phase: 'gone', opacity: 0, until: null };
}

// The exchange after what the conversation says now: the same message keeps its seen time (the answer may still grow while the turn runs: a turn that
// starts again after being seen is not done, so it shows again in full); another message starts afresh.
export function hudNext(now: HudExchange | null, said: { key: string; mine: string; answer: string } | null, working: boolean): HudExchange | null {
  if (!said) return null;
  const done = !working;
  if (!now || now.key !== said.key) return { key: said.key, mine: said.mine, answer: said.answer, done, seenAt: null, heldAt: null };
  if (now.answer === said.answer && now.done === done && now.mine === said.mine) return now;
  // The answer changed after it was seen (more words came): it has to be seen again.
  const again = now.answer !== said.answer || (now.done && !done);
  return { ...now, mine: said.mine, answer: said.answer, done, seenAt: again ? null : now.seenAt, heldAt: again ? null : now.heldAt, dismissedAt: again ? null : now.dismissedAt ?? null };
}

// The user looked at the finished answer: the first time counts (later looks do not push the hold out; pointing at it does, through `heldAt`).
export const hudSeen = (item: HudExchange, now: number): HudExchange => item.done && item.seenAt === null ? { ...item, seenAt: now } : item;
// A click outside a finished answer: seen, and put away now (a running answer stays; it is not finished yet).
export const hudDismiss = (item: HudExchange, now: number): HudExchange => item.done && item.dismissedAt == null ? { ...item, seenAt: item.seenAt ?? now, dismissedAt: now } : item;
export const hudLeft = (item: HudExchange, now: number): HudExchange => item.seenAt === null ? item : { ...item, heldAt: now };
