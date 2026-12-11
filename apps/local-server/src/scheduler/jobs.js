// Jobs (docs/SCHEDULER.md "Job"): the to-dos an AI run reports. A run whose answer (or output) holds a JSON block
//   { "tasks": [{ "id", "status", "title", "action", "due", "priority", "jobType", "sources": [...], "blockedBy": [ids] }] }
// leaves those tasks with its Command; each is a Job card the person can start with one press. Starting runs the Command named like the task's `jobType`
// with only that task handed over, and a task id is never started twice (a run of it that is running or done blocks another, unless forced).
import { jsonAt } from './conditions.js';

export const JOB_LIMITS = { tasks: 100, kept: 300, sources: 10, blockedBy: 20 };
const TASK_ID = /^[A-Za-z0-9._:-]{1,80}$/, TYPE = /^[A-Za-z0-9_-]{1,40}$/;
const line = (value, max) => (typeof value === 'string' || typeof value === 'number') ? String(value).replace(/\s+/g, ' ').trim().slice(0, max) : '';

// The tasks a text reports, cleaned (an entry without a usable id is dropped; a repeated id keeps the first).
export function parseTasks(text) {
  const list = jsonAt(text, 'tasks');
  if (!Array.isArray(list)) return [];
  const seen = new Set(), tasks = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = line(item.id, 80);
    if (!TASK_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    const sources = (Array.isArray(item.sources) ? item.sources : []).slice(0, JOB_LIMITS.sources).flatMap(source => {
      if (typeof source === 'string') { const text = line(source, 300); return text ? [/^https?:\/\//i.test(text) ? { label: text, url: text } : { label: text }] : []; }
      const label = line(source?.label ?? source?.title ?? source?.name, 120), url = line(source?.url ?? source?.link, 500);
      return label || url ? [{ label: label || url, ...(/^https?:\/\//i.test(url) && { url }) }] : [];
    });
    const blockedBy = (Array.isArray(item.blockedBy) ? item.blockedBy : []).map(value => line(value, 80)).filter(value => TASK_ID.test(value)).slice(0, JOB_LIMITS.blockedBy);
    const jobType = line(item.jobType, 40);
    tasks.push({ id, status: line(item.status, 40), title: line(item.title, 200), action: line(item.action, 500), due: line(item.due, 40), priority: line(item.priority, 20), ...(TYPE.test(jobType) && { jobType }), ...(sources.length && { sources }), ...(blockedBy.length && { blockedBy }) });
    if (tasks.length >= JOB_LIMITS.tasks) break;
  }
  return tasks;
}

const DONE = /완료|끝|done|complete|finish|closed|resolved/i, DOING = /진행|착수|doing|progress|working|started/i;
// What a card shows: new, progress, done or failed. A run of ours decides first; what the report says about its own task decides when no run did.
// `rules`: the reporting Command's own words for done and in progress (model.js jobRules), besides the usual ones.
const says = (status, pattern, words = []) => pattern.test(status) || words.some(word => status.toLowerCase().includes(word.toLowerCase()));
export function jobStatus(task, runs, rules = null) {
  if (runs.some(run => run.status === 'running')) return 'progress';
  const last = runs.at(-1), status = task.status ?? '';
  if (last?.status === 'done') return 'done';
  if (says(status, DONE, rules?.done)) return 'done';
  if (last && ['failed', 'timeout', 'interrupted'].includes(last.status)) return 'failed';
  if (says(status, DOING, rules?.doing)) return 'progress';
  return 'new';
}

// The variables the started Command gets: the one task, whole (`${vars.task}`, readable with `|json:title`), and its fields apart.
export function jobContext(task, source) {
  const vars = { task: JSON.stringify(task), task_id: task.id, task_title: task.title, task_action: task.action, task_due: task.due, task_priority: task.priority, task_type: task.jobType ?? '', task_status: task.status };
  return { env: { ...Object.fromEntries(Object.entries(vars).map(([name, value]) => [`ADE_VAR_${name.toUpperCase()}`, value])), ADE_JOB_ID: task.id }, steps: {}, vars, state: {}, depth: 0, job: { commandId: source, taskId: task.id } };
}
