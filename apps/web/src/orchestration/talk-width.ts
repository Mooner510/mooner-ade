// The width of the open conversation column beside the orchestrator's board. Dragged by the bar on its left edge; the choice is kept in this browser.
export const TALK_KEY = 'ade.orch.talkWidth', TALK_DEFAULT = 440, TALK_MIN = 320, TALK_MAX = 900, TALK_STEP = 24, BOARD_MIN = 360;

/** Keeps the column between its limits and leaves the board at least BOARD_MIN wide (body = the whole row; 0 = unknown). */
export function clampTalkWidth(wanted: number, body: number): number {
  const base = Number.isFinite(wanted) ? Math.round(wanted) : TALK_DEFAULT;
  const max = body > 0 ? Math.max(TALK_MIN, Math.min(TALK_MAX, body - BOARD_MIN)) : TALK_MAX;
  return Math.min(max, Math.max(TALK_MIN, base));
}

export function readTalkWidth(): number | null {
  try {
    const value = Number(localStorage.getItem(TALK_KEY));
    return Number.isFinite(value) && value >= TALK_MIN ? Math.min(TALK_MAX, Math.round(value)) : null;
  } catch { return null; }
}
