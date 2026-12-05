// API v4 workspace = v3 plus the scheduler's read-and-run requests and its change event (docs/PLUGINS.md "스케줄러").
//   sched/list       { commands, summary }: the Commands and, per Command, what runs now, its last run and cooldown
//   sched/run        { id, note? }: runs one (a service is turned on); the run is marked as started by a plugin
//   sched/stop       { id, runId? }: stops its runs (a service is turned off), or one of them
//   sched/runs       { id, limit? }: its recent runs, newest first
//   sched/instances  { id }: what of it runs now (a service's processes)
//   sched/run-log    { id, runId }: one run and what it printed
// The remote plugin's own scheduler surface (editing, schedules, buttons, inline plugins) is in v1's list and stays the remote plugin's.
import * as v3 from '../v3/workspace.js';

export const { limits, clientMessage } = v3;
const SCHED = new Set(['sched/list', 'sched/run', 'sched/stop', 'sched/runs', 'sched/instances', 'sched/run-log']);
const pick = (value, names) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(names.split(' ').filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]])) : value;
const list = (value, names) => Array.isArray(value) ? value.map(item => pick(item, names)) : [];
// What a plugin reads of a Command is what its button shows: never the script, its folder and environment, or a chat's prompt.
const COMMAND = 'id name kind scope description icon color', RUN = 'id commandId kind trigger status startedAt endedAt exitCode error reason lastLine note action restarts';
const SUMMARY = 'running last cooldownUntil';

export function result(action, value) {
  switch (action) {
    case 'sched/list': return { commands: list(value?.commands, COMMAND), summary: Object.fromEntries(Object.entries(value?.summary ?? {}).map(([id, item]) => [id, pick(item, SUMMARY)])) };
    case 'sched/runs': return { runs: list(value?.runs, RUN) };
    case 'sched/instances': return { instances: list(value?.instances, 'id startedAt trigger pid restarts lastLine') };
    case 'sched/run-log': return { run: pick(value?.run, RUN), output: typeof value?.output === 'string' ? value.output : '' };
    case 'sched/run': case 'sched/stop': return pick(value, `${RUN} runs stopped`);
    default: return v3.result(action, value);
  }
}

export function request(action, value) {
  if (typeof action === 'string' && action.startsWith('sched/') && !SCHED.has(action)) return null;
  return v3.request(action, value);
}
// `sched/changed` says which Command changed (or was removed); the notices of finished runs are the remote plugin's (a phone's pushes).
export function event(value) {
  const out = v3.event(value);
  if (out?.type !== 'sched/changed') return out;
  if (!out.commandId) return null;
  return { type: out.type, commandId: out.commandId, ...(out.removed === true && { removed: true }) };
}
