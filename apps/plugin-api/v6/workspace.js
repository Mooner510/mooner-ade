// API v6 workspace = v4's plus the scheduler's data (docs/PLUGINS.md "스케줄러 데이터 (API v6)"): a plugin reads and writes the records of the DBs its
// plugin.json declares (`scheduler: { dbs, workflows }`), runs its declared workflows with an input, and acts on the drafts and questions of those DBs
// as the person would (its page is their screen). The server checks every request against what was declared (scheduler/routes.js checkGrant).
//   sched/run        { id, note?, issue?: { db, id }, input?: object, wait? }: `input` is what the workflow reads as ${input.*} (ADE_INPUT in a shell)
//   sched/wait       { id, runId, wait }: waits for a run to end
//   sched/db/list | sched/db/get { id } | sched/db/create { db }: only declared DBs; a DB is made only under a declared name not yet taken
//   sched/issue/find | get | save | remove | note | move | answer | tell: records of a declared DB
//   sched/draft/get | save | edit | revert | fill | sent | exec: drafts of its records; exec runs only after MoonerADE's own dialog
//   showed the person what it sends (`reviewed: { body, target }`), never on the plugin's word.
import * as v4 from '../v4/workspace.js';

export const { limits, clientMessage } = v4;
const FIELDS = new Map(Object.entries({
  'sched/run': 'id note issue input wait',
  'sched/wait': 'id runId wait',
  'sched/db/list': '',
  'sched/db/get': 'id',
  'sched/db/create': 'db',
  'sched/issue/find': 'db view filter search sort limit',
  'sched/issue/get': 'db id',
  'sched/issue/save': 'db issue',
  'sched/issue/remove': 'db id',
  'sched/issue/note': 'db id text',
  'sched/issue/move': 'db id status',
  'sched/issue/answer': 'db id askId option text',
  'sched/issue/check': 'db id at index checked',
  'sched/issue/tell': 'db id text',
  'sched/draft/get': 'db issue id version',
  'sched/draft/save': 'db issue channel title to subject body target',
  'sched/draft/edit': 'db issue id body fields',
  'sched/draft/revert': 'db issue id version',
  'sched/draft/fill': 'db issue answers',
  'sched/draft/sent': 'db issue id',
  'sched/draft/exec': 'db issue id reviewed'
}).map(([action, names]) => [action, names ? names.split(' ') : []]));
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const pick = (value, names) => Object.fromEntries(names.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));

// The actions of this contract that the server answers with the plugin's grants (local-server pluginApi).
export const SCHED_DATA = Object.freeze([...FIELDS.keys()]);
export function request(action, value) {
  const names = FIELDS.get(action);
  if (!names) return v4.request(action, value);
  return object(value) ? pick(value, names) : null;
}
// What a v4 action answered stays as v4 shaped it; the data answers are the plugin's own DBs, given as they are.
// A run waited for (`wait`) answers { run, ended, output }: the run as v4 shows one, and the digest of what it printed ({ text, lines, problems, warnings }).
const waited = value => value && typeof value === 'object' && value.run && typeof value.ended === 'boolean';
export function result(action, value) {
  if ((action === 'sched/run' || action === 'sched/wait') && waited(value)) return { run: v4.result('sched/run', value.run), ended: value.ended, ...(value.output && typeof value.output === 'object' && { output: value.output }) };
  return FIELDS.has(action) && action !== 'sched/run' ? value : v4.result(action, value);
}
// `sched/changed` also names the DB and the record that changed; the server sends a plugin only what is about what it declared.
export function event(value) {
  if (value?.type !== 'sched/changed') return v4.event(value);
  const out = { type: 'sched/changed' };
  if (typeof value.workflowId === 'string') out.commandId = value.workflowId;
  if (typeof value.db === 'string') out.db = value.db;
  if (typeof value.issueId === 'string') out.issueId = value.issueId;
  if (value.removed === true) out.removed = true;
  return out.commandId || out.db ? out : null;
}
