// Quiet hours for the scheduler's notices (docs/SCHEDULER.md "방해 금지"): the app setting `schedQuiet` { on, from: 'HH:MM', to: 'HH:MM' }, in the
// PC's time. A notice that comes then is held (the inbox and the run records show it at once, only the OS notice and the phone's push wait); when
// the hours end one notice says how many came. A span that passes midnight (22:00 to 08:00) is one span. Off by default.
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const QUIET_DEFAULT = { on: false, from: '22:00', to: '08:00' };
const HELD_MAX = 200;

export const validQuiet = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && typeof value.on === 'boolean'
  && HHMM.test(value.from ?? '') && HHMM.test(value.to ?? '') && Object.keys(value).every(key => ['on', 'from', 'to'].includes(key));
const minutesOf = text => { const [, h, m] = HHMM.exec(text); return Number(h) * 60 + Number(m); };

// Whether `at` (ms) falls in the hours, and when they end (ms), in the local time of `at`.
export function quietAt(quiet, at) {
  if (!quiet?.on || !validQuiet(quiet)) return { quiet: false, until: 0 };
  const from = minutesOf(quiet.from), to = minutesOf(quiet.to);
  if (from === to) return { quiet: false, until: 0 };
  const day = new Date(at), minute = day.getHours() * 60 + day.getMinutes();
  const inside = from < to ? minute >= from && minute < to : minute >= from || minute < to;
  if (!inside) return { quiet: false, until: 0 };
  const end = new Date(at); end.setHours(Math.floor(to / 60), to % 60, 0, 0);
  if (end.getTime() <= at) end.setDate(end.getDate() + 1);
  return { quiet: true, until: end.getTime() };
}

// `send(notice, { held })`: gives a notice on (held: it is the one that sums up the quiet hours).
export function createQuiet({ send, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let quiet = { ...QUIET_DEFAULT }, held = [], timer = null;
  const flush = () => {
    if (timer) { clearTimer(timer); timer = null; }
    if (!held.length) return;
    const list = held; held = [];
    const asks = list.filter(item => item.status === 'attention').length, failed = list.filter(item => ['failed', 'timeout', 'interrupted'].includes(item.status)).length;
    const parts = [asks && `확인 필요 ${asks}건`, failed && `실패 ${failed}건`, list.length - asks - failed && `그 밖 ${list.length - asks - failed}건`].filter(Boolean);
    send({ title: `방해 금지 동안 알림 ${list.length}건`, body: `${parts.join(', ')}. ${list.slice(0, 3).map(item => item.title).join(', ')}${list.length > 3 ? ' 외' : ''}`, status: asks ? 'attention' : failed ? 'failed' : 'done', workflowId: list.at(-1).workflowId }, { held: list.length });
  };
  const arm = until => {
    if (timer) clearTimer(timer);
    timer = setTimer(flush, Math.max(1000, until - now()));
    timer.unref?.();
  };
  return {
    configure(value) {
      quiet = validQuiet(value) ? { ...value } : { ...QUIET_DEFAULT };
      const state = quietAt(quiet, now());
      if (!state.quiet) flush(); else if (held.length) arm(state.until);
    },
    // A notice now: given on, or held until the hours end. Answers whether it was held.
    notify(notice) {
      const state = quietAt(quiet, now());
      if (!state.quiet) { send(notice, { held: 0 }); return false; }
      held.push(notice);
      if (held.length > HELD_MAX) held.splice(0, held.length - HELD_MAX);
      arm(state.until);
      return true;
    },
    held: () => held.length,
    stop() { if (timer) clearTimer(timer); timer = null; }
  };
}
