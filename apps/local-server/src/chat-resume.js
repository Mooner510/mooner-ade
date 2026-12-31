// "초기화되면 이어서 하기": a turn the provider's plan limit cut off goes on by itself once that limit starts over. Not the user's own rule (제한,
// chat-limit.js): there ADE stops the chat, here the provider refused it. Pure: chat.js keeps the record in meta (`limitWait`) and does the sending.
export const RESUME_CHECK_MS = 30_000;
// The provider's reset time is its own clock's; a turn sent right on it can still be refused.
export const RESUME_MARGIN_MS = 60_000;
// ADE was closed (or the PC slept) long past the reset: work that starts out of nowhere hours later would surprise. The card then offers a button instead.
export const RESUME_LATE_MS = 6 * 3600_000;
// Turns ADE may start in a row with no word from the user in between.
export const RESUME_MAX = 2;
export const RESUME_TEXT = '사용 한도가 초기화되었습니다. 한도 때문에 끊긴 작업을 이어서 진행하세요.';

// The refusal a `limit` event reports ({ limit, resetsAt in ms }), or null: a warning, or a limit the account's extra usage carries on over, stops nothing.
export function limitRefusal(event, now = Date.now()) {
  if (event?.kind !== 'limit' || event.status !== 'rejected' || event.overage) return null;
  const resetsAt = Number(event.resetsAt) * 1000;
  return Number.isFinite(resetsAt) && resetsAt > now ? { limit: typeof event.limit === 'string' ? event.limit : null, resetsAt } : null;
}
// What a saved record may hold; anything else is dropped (`moving`, on the way to another account, too: a restart ends that). `all`: every account of the rotation is used up.
export function cleanLimitWait(value) {
  if (!value || typeof value !== 'object' || !Number.isFinite(value.resetsAt) || value.limit === 'token') return null; // 'token': only on its way to another account
  return { limit: typeof value.limit === 'string' ? value.limit : null, resetsAt: value.resetsAt, on: value.on === true, ...(value.all === true && { all: true }) };
}
// 'wait' (not yet, or the user did not ask for it), 'go', or 'late' (too long past the reset to start on its own).
export function resumeStep(wait, now = Date.now()) {
  if (!wait?.on || now < wait.resetsAt + RESUME_MARGIN_MS) return 'wait';
  return now > wait.resetsAt + RESUME_LATE_MS ? 'late' : 'go';
}
// Codex names the time in its words, on this PC's clock and cut to the minute: "… try again at 10:41 PM." today, "… try again at Dec 31st, 2026 3:05 PM." later on.
function saidReset(message, now) {
  const found = /try again at (?:([a-z]{3}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}):(\d{2}) ([ap])m\b/i.exec(String(message ?? ''));
  if (!found) return null;
  const [, month, day, year, hour, minute, half] = found, at = new Date(now);
  if (month) {
    const index = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(month.toLowerCase());
    if (index < 0 || index % 3) return null;
    at.setFullYear(Number(year), index / 3, Number(day));
  }
  at.setHours(Number(hour) % 12 + (half.toLowerCase() === 'p' ? 12 : 0), Number(minute) + 1, 0, 0);
  return at.getTime() > now ? at.getTime() / 1000 : null;
}
// Codex says a turn hit the limit without saying which window; the full one of its last reading is it (the later reset when both are full). With no such reading
// (the first turn of a session, or a limit that is not one of the two windows) the time in the refusal's own words counts.
export function codexLimitEvent(rateLimits, { message, now = Date.now() } = {}) {
  const full = [rateLimits?.primary, rateLimits?.secondary].filter(item => Number(item?.usedPercent) >= 99.5 && Number(item?.resetsAt) > 0);
  if (!full.length) {
    const resetsAt = saidReset(message, now);
    return resetsAt && { kind: 'limit', status: 'rejected', limit: null, utilization: 1, threshold: null, resetsAt, overage: false };
  }
  const window = full.reduce((a, b) => b.resetsAt > a.resetsAt ? b : a), minutes = Number(window.windowDurationMins);
  return { kind: 'limit', status: 'rejected', limit: minutes === 300 ? 'five_hour' : minutes === 10080 ? 'seven_day' : null, utilization: 1, threshold: null, resetsAt: Number(window.resetsAt), overage: false };
}
