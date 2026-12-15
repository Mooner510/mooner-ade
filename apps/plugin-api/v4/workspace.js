// API v4 workspace = v3 plus the scheduler's read-and-run requests and its change event (docs/PLUGINS.md "스케줄러").
// The scheduler saves and runs workflows now; this contract keeps the words it was published with: a "Command" here is a workflow, `commandId` its id.
//   sched/list       { commands, summary }: the workflows and, per workflow, what runs now, its last run and cooldown
//   sched/run        { id, note? }: runs one; the run is marked as started by a plugin
//   sched/stop       { id, runId? }: stops its runs, or one of them
//   sched/runs       { id, limit? }: its recent runs, newest first
//   sched/instances  { id }: the processes its shell nodes left running
//   sched/run-log    { id, runId }: one run and what it printed
// The remote plugin's own scheduler surface (editing, schedules, buttons, issue DBs) is in v1's list and stays the remote plugin's.
import * as v3 from '../v3/workspace.js';

export const { limits, clientMessage } = v3;
const SCHED = new Set(['sched/list', 'sched/run', 'sched/stop', 'sched/runs', 'sched/instances', 'sched/run-log']);
const pick = (value, names) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(names.split(' ').filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]])) : value;
const list = (value, names) => Array.isArray(value) ? value.map(item => pick(item, names)) : [];
// What a plugin reads of a workflow is what its button shows: never its nodes (scripts, folders, environment, prompts).
const COMMAND = 'id name kind scope description icon color', RUN = 'id commandId kind trigger status startedAt endedAt exitCode error reason lastLine note action restarts';
const SUMMARY = 'running last cooldownUntil';
const asCommand = item => item && typeof item === 'object' ? { ...item, kind: 'workflow' } : item;
const asRun = item => item && typeof item === 'object' && item.workflowId && !item.commandId ? { ...item, commandId: item.workflowId, kind: 'workflow' } : item;

export function result(action, value) {
  switch (action) {
    case 'sched/list': return { commands: list((value?.commands ?? value?.workflows ?? []).map(asCommand), COMMAND), summary: Object.fromEntries(Object.entries(value?.summary ?? {}).map(([id, item]) => [id, { ...pick(item, SUMMARY), ...(item?.last && { last: pick(asRun(item.last), RUN) }) }])) };
    case 'sched/runs': return { runs: list((value?.runs ?? []).map(asRun), RUN) };
    case 'sched/instances': return { instances: list(value?.instances, 'id startedAt trigger pid restarts lastLine') };
    case 'sched/run-log': return { run: pick(asRun(value?.run), RUN), output: typeof value?.output === 'string' ? value.output : '' };
    case 'sched/run': case 'sched/stop': return pick(asRun(value), `${RUN} runs stopped`);
    default: return v3.result(action, value);
  }
}

export function request(action, value) {
  if (typeof action === 'string' && action.startsWith('sched/') && !SCHED.has(action)) return null;
  return v3.request(action, value);
}
// `sched/changed` says which workflow changed (or was removed); the notices of finished runs are the remote plugin's (a phone's pushes).
export function event(value) {
  const out = v3.event(value);
  if (out?.type !== 'sched/changed') return out;
  const id = out.commandId ?? value?.workflowId;
  if (!id) return null;
  return { type: out.type, commandId: id, ...(out.removed === true && { removed: true }) };
}
