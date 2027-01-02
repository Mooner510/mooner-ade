// What a chat goes on with by itself once its turn is over: the times Claude set (ScheduleWakeup, CronCreate) and the background work whose end starts its next turn.
// All of it lives in the CLI process. That process must not be ended while something waits in it, and what an end took with it anyway (a crash, a restart of the PC, a
// changed setting) is made up for here. Checked against 2.1.358: /compact keeps all of it; a CLI started again with --resume has its CronCreate jobs back except a
// one-time job whose time has passed, has no wakeup, and does not tell the model about a background command that was cut off. Pure: chat.js keeps the record in meta
// (`waits`) and does the sending.
// Looked at on a short interval, not with one long timer: a sleeping PC stops timers, and the clock is what counts.
export const WAIT_CHECK_MS = 30_000;
// Long past its time, work that starts out of nowhere would surprise (the same limit as the plan limit's, chat-resume.js).
export const WAIT_LATE_MS = 6 * 3600_000;
// A time the CLI was to keep and said nothing about for this long is over (it was removed some other way), so it does not hold the process for ever.
export const WAIT_OVERDUE_MS = 10 * 60_000;
// Messages about cut-off work in a row with no word from the user in between: work that ends its own process must not go round and round.
export const LOST_MAX = 2;
const CRON_MAX_MS = 30 * 24 * 3600_000; // the CLI drops a repeating job after this, and says so in the result (maxAgeMs)
const MAX = 50, PROMPT = 64_000;

// One entry: kind 'wakeup' (one at a time, the CLI replaces it), 'once' or 'cron' (a repeating job), `set` and `at` in ms, `until` for a repeating one.
const keep = value => value && ['wakeup', 'once', 'cron'].includes(value.kind) && typeof value.prompt === 'string' && Number.isFinite(value.set)
  && (value.kind === 'cron' ? Number.isFinite(value.until) : Number.isFinite(value.at)) && (value.kind === 'wakeup' || typeof value.id === 'string');
const names = value => Array.isArray(value) ? value.filter(name => typeof name === 'string').slice(0, MAX).map(name => name.slice(0, 200)) : [];
// What a saved record may hold; anything else is dropped. `tasks`: the background work that ran, `at`: when something of it was last heard. `lost`: work already known to be cut off.
export function cleanWaits(value) {
  const schedules = Array.isArray(value?.schedules) ? value.schedules.filter(keep).slice(0, MAX).map(({ kind, id, prompt, set, at, until }) => ({ kind, ...(id && { id }), prompt, set, ...(at && { at }), ...(until && { until }) })) : [];
  const tasks = names(value?.tasks), cut = names(value?.lost?.tasks);
  return { schedules, tasks, at: Number.isFinite(value?.at) ? value.at : 0, lost: cut.length && Number.isFinite(value.lost.at) ? { tasks: cut, at: value.lost.at } : null };
}

// The list after one schedule tool's result (`tool_use_result` of the CLI, chat-claude.js) and the input it was called with.
export function scheduleSet(list, result, input = {}, now = Date.now()) {
  const prompt = typeof input?.prompt === 'string' ? input.prompt.slice(0, PROMPT) : '';
  if (typeof result?.scheduledFor === 'number') {
    const rest = list.filter(item => item.kind !== 'wakeup');
    return result.stopped || !(result.scheduledFor > 0) ? rest : [...rest, { kind: 'wakeup', prompt, set: now, at: result.scheduledFor }];
  }
  if (typeof result?.id !== 'string') return list;
  const rest = list.filter(item => item.id !== result.id);
  if (typeof result.humanSchedule !== 'string') return rest; // CronDelete names only the job
  if (result.recurring === true) return [...rest, { kind: 'cron', id: result.id, prompt, set: now, until: now + (result.maxAgeMs > 0 ? result.maxAgeMs : CRON_MAX_MS) }].slice(-MAX);
  return Number.isFinite(result.nextFireAt) ? [...rest, { kind: 'once', id: result.id, prompt, set: now, at: result.nextFireAt }].slice(-MAX) : rest;
}
// The CLI started a turn from a schedule (`command_lifecycle` with a `wakeup_source`): it does not say which, so what is due now is what fired.
export const scheduleFired = (list, source, now = Date.now()) => list.filter(item => item.kind === 'cron' || (item.at > now + 5000 && !(item.kind === 'wakeup' && source === 'loop_wakeup')));

// Whether the CLI process (`since`: when it was started; null: none runs) brings this one up by itself.
const theirs = (item, since) => since !== null && (item.kind === 'wakeup' ? item.set >= since : item.kind === 'cron' || item.at > since);
// What is left to do: { list } without what is over, `due` (one whose time has come and that no process brings up), `late` (those too long past to start on their own).
export function scheduleStep(list, since, now = Date.now()) {
  const late = [], left = [];
  let due = null;
  for (const item of list) {
    if (item.kind === 'cron' ? item.until <= now : theirs(item, since) && item.at + WAIT_OVERDUE_MS <= now) continue;
    if (item.kind === 'cron' || item.at > now || theirs(item, since)) left.push(item);
    else if (item.at + WAIT_LATE_MS <= now) late.push(item);
    else if (due) left.push(item);
    else due = item;
  }
  return { list: left, due, late };
}
// Something comes up within the hour: a PC that falls asleep first would miss it (keep-awake).
export const scheduleSoon = (list, now = Date.now()) => list.some(item => item.at > now - WAIT_OVERDUE_MS && item.at <= now + 3600_000);

// The CLI fills these in itself when it fires: the marker of a /loop without words of its own.
export const schedulePrompt = item => /^<<autonomous-loop/.test(item.prompt.trim()) ? '/loop' : item.prompt.trim() || '예약한 시각이 되었습니다. 하던 작업을 이어서 진행하세요.';
const clock = at => new Date(at).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const lateText = items => `${items.map(item => clock(item.at)).join(', ')}에 예약된 작업은 그때 앱이 실행되고 있지 않아 시작하지 못했습니다. 아직 필요하면 메시지를 보내 이어서 진행하세요.`;
export function lostText(tasks) {
  const shown = tasks.slice(0, 5).map(name => `- ${name.replace(/\s+/g, ' ')}`).join('\n');
  return `기다리던 백그라운드 작업 ${tasks.length}개가 끝나기 전에 프로세스가 종료되어 중단되었습니다.\n${shown}${tasks.length > 5 ? `\n- 그 밖에 ${tasks.length - 5}개` : ''}\n지금까지 나온 결과를 확인하고, 아직 필요하면 다시 실행해 하던 작업을 이어서 진행하세요.`;
}
