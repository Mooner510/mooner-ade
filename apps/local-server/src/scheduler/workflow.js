// A workflow Command (docs/SCHEDULER.md "워크플로"): a graph of nodes run by the scheduler itself, no AI in between.
//   start     where a run begins (one)              failure  where it goes when a step fails with nowhere else to go (at most one)
//   finally   what runs at the very end, after success, failure or a stop (at most one)
//   command   runs another Command and waits for it (a service is turned on or off); retried on failure; outputs `ok` and `fail`
//   wait      a fixed delay, until a time of day, or until a condition holds (checked every few seconds, `fail` past its limit)
//   branch    the first branch whose condition holds, else `else`                parallel  every edge out at once (any node may fan out)
//   join      waits for every edge in (`all`) or goes on with the first (`any`)  notify    an OS (and phone) notice
//   set       sets or adds to variables                                          end       ends the run as a success or a failure
//   confirm   waits for a person to approve or skip (a notice goes out; handles `approve` and `skip`; no answer in time: `skip`, or the run fails)
//   check     asks the MCP servers a step needs for their tools before the AI runs (handles `ok` and `fail`)
// An edge that goes back (closes a loop) must say how many times it may be taken; a workflow may run another one but never itself, even through others.
// Steps pass values on: a shell step gets ADE_STEP_<NAME>_OUTPUT / _EXIT / _STATUS, ADE_VAR_<NAME> and ADE_STATE_<NAME>; a chat prompt, an ade step's JSON
// arguments, a notice and a `set` value get ${steps.<name>.output|exit|status|answer}, ${vars.<name>} and ${state.<name>} replaced, each with filters
// after a bar: ${steps.a.output|lastline|head:200} (see FILTERS). A variable named `state.<name>` is kept between runs of the workflow (store.js).
import { fault } from '../files.js';
import { cleanCondition, conditionSteps, evaluate, jsonAt } from './conditions.js';
import { nextRun } from './cron.js';
import { josa } from './josa.js';

// A log keeps a terminal's escapes and marks stderr red (\x1b[31m); what is read as text (the last line, a workflow step's output) drops them.
export const plainText = text => text.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');

export const NODE_TYPES = ['start', 'failure', 'finally', 'command', 'wait', 'branch', 'parallel', 'join', 'notify', 'set', 'end', 'confirm', 'check'];
export const WORKFLOW_LIMITS = { nodes: 100, edges: 300, vars: 40, branches: 10, retries: 20, loop: 1000, depth: 5 };
const NODE_ID = /^[A-Za-z0-9_-]{1,40}$/, NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/, VAR_NAME = /^(?:state\.)?[A-Za-z][A-Za-z0-9_]{0,39}$/, ID = /^[A-Za-z0-9-]{8,64}$/;
export const ASSIGN_OPS = ['set', 'add', 'append', 'remove'];
export const LIST_LIMIT = 500;
const ENTRIES = ['start', 'failure', 'finally'];
const bad = message => fault('INVALID_INPUT', message);
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const line = (value, max) => String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
function int(value, { min = 0, max, fallback, name }) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`${name}${josa(name, '은/는')} ${min}에서 ${max} 사이의 수여야 합니다.`);
  return Math.round(n);
}
// The handles a node's edges may leave from.
export function handlesOf(node) {
  if (node.type === 'end') return [];
  if (node.type === 'command' || node.type === 'check' || (node.type === 'wait' && node.mode === 'condition')) return ['ok', 'fail'];
  if (node.type === 'confirm') return ['approve', 'skip'];
  if (node.type === 'wait') return ['ok'];
  if (node.type === 'branch') return [...node.branches.map(item => item.id), 'else'];
  return ['out'];
}

function cleanNode(value, names, previous = null) {
  const input = object(value), type = input.type;
  if (!NODE_TYPES.includes(type)) throw bad('노드 종류가 올바르지 않습니다.');
  if (!NODE_ID.test(input.id ?? '')) throw bad('노드 id가 올바르지 않습니다.');
  const node = { id: input.id, type, x: Number.isFinite(input.x) ? Math.round(input.x) : 0, y: Number.isFinite(input.y) ? Math.round(input.y) : 0, label: line(input.label, 60) };
  const where = `노드 "${node.label || node.id}"`;
  if (type === 'command') {
    if (!NAME.test(input.name ?? '')) throw bad(`${where}: 단계 이름은 영문자로 시작하는 영문, 숫자, _ 입니다(값을 넘길 때 씁니다).`);
    if (names.has(input.name)) throw bad(`단계 이름 "${input.name}"${josa(input.name, '이/가')} 두 번 쓰였습니다.`);
    names.add(input.name);
    if (!ID.test(input.commandId ?? '')) throw bad(`${where}: 실행할 Command를 고르세요.`);
    const retry = object(input.retry);
    Object.assign(node, {
      name: input.name, commandId: input.commandId, action: input.action === 'off' ? 'off' : 'on',
      retry: { count: int(retry.count, { max: WORKFLOW_LIMITS.retries, fallback: 0, name: '재시도 횟수' }), delaySec: int(retry.delaySec, { max: 86_400, fallback: 5, name: '재시도 간격' }) }
    });
  }
  if (type === 'wait') {
    const mode = ['delay', 'until', 'condition'].includes(input.mode) ? input.mode : 'delay';
    Object.assign(node, { mode });
    if (mode === 'delay') node.delaySec = int(input.delaySec, { min: 1, max: 7 * 86_400, fallback: 60, name: '대기 시간' });
    if (mode === 'until') { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.at ?? '')) throw bad(`${where}: 기다릴 시각을 HH:MM으로 입력하세요.`); node.at = input.at; }
    if (mode === 'condition') Object.assign(node, {
      condition: cleanCondition(input.condition),
      intervalSec: int(input.intervalSec, { min: 1, max: 3600, fallback: 10, name: '확인 간격' }),
      timeoutSec: int(input.timeoutSec, { min: 0, max: 7 * 86_400, fallback: 600, name: '대기 제한 시간' })
    });
  }
  if (type === 'branch') {
    const branches = Array.isArray(input.branches) ? input.branches : [];
    if (!branches.length) throw bad(`${where}: 갈래를 하나 이상 넣으세요.`);
    if (branches.length > WORKFLOW_LIMITS.branches) throw bad(`갈래는 ${WORKFLOW_LIMITS.branches}개까지 넣을 수 있습니다.`);
    const ids = new Set();
    node.branches = branches.map((item, index) => {
      const branch = object(item), id = NODE_ID.test(branch.id ?? '') && branch.id !== 'else' ? branch.id : `b${index + 1}`;
      if (ids.has(id)) throw bad(`${where}: 갈래 id가 겹칩니다.`);
      ids.add(id);
      return { id, label: line(branch.label, 40) || `갈래 ${index + 1}`, condition: cleanCondition(branch.condition) };
    });
  }
  if (type === 'join') node.mode = input.mode === 'any' ? 'any' : 'all';
  if (type === 'notify') { Object.assign(node, { text: line(input.text, 300) || '워크플로 알림', phone: input.phone === true }); if (previous?.type !== type || previous.text !== node.text) checkTemplate(node.text, where); }
  if (type === 'set') {
    const list = Array.isArray(input.assign) ? input.assign : [];
    if (!list.length) throw bad(`${where}: 바꿀 변수를 넣으세요.`);
    node.assign = list.slice(0, 20).map(item => {
      const entry = object(item);
      if (!VAR_NAME.test(entry.var ?? '')) throw bad(`${where}: 변수 이름은 영문자로 시작하는 영문, 숫자, _ 입니다(실행 사이에 남기려면 state.이름).`);
      const assigned = { var: entry.var, op: ASSIGN_OPS.includes(entry.op) ? entry.op : 'set', value: String(entry.value ?? '').slice(0, 2000) };
      if (previous?.type !== type || !previous.assign?.some(item => item.var === assigned.var && item.value === assigned.value)) checkTemplate(assigned.value, where);
      return assigned;
    });
  }
  if (type === 'confirm') {
    Object.assign(node, { text: line(input.text, 300) || '확인이 필요합니다', phone: input.phone !== false, timeoutSec: int(input.timeoutSec, { max: 7 * 86_400, fallback: 3600, name: '기다리는 시간' }), onTimeout: input.onTimeout === 'fail' ? 'fail' : 'skip' });
    if (previous?.type !== type || previous.text !== node.text) checkTemplate(node.text, where);
  }
  if (type === 'check') {
    if (!/^[A-Za-z0-9_.-]{1,60}$/.test(input.server ?? '')) throw bad(`${where}: 점검할 MCP 서버 이름을 입력하세요.`);
    const tools = (Array.isArray(input.tools) ? input.tools : []).map(item => String(item).trim()).filter(Boolean).slice(0, 40);
    if (tools.some(item => !/^[A-Za-z0-9_.:-]{1,100}$/.test(item))) throw bad(`${where}: 도구 이름이 올바르지 않습니다.`);
    Object.assign(node, { server: input.server, tools });
  }
  if (type === 'end') node.status = input.status === 'failure' ? 'failure' : 'success';
  return node;
}

// The stored shape of `command.workflow`, or INVALID_INPUT naming what is wrong.
export function cleanWorkflow(value, { previous = null } = {}) {
  const input = object(value), list = Array.isArray(input.nodes) ? input.nodes : [], links = Array.isArray(input.edges) ? input.edges : [];
  if (list.length > WORKFLOW_LIMITS.nodes) throw bad(`노드는 ${WORKFLOW_LIMITS.nodes}개까지 넣을 수 있습니다.`);
  if (links.length > WORKFLOW_LIMITS.edges) throw bad(`연결은 ${WORKFLOW_LIMITS.edges}개까지 넣을 수 있습니다.`);
  const names = new Set(), nodes = list.map(item => cleanNode(item, names, previous?.nodes?.find(node => node.id === item?.id))), byId = new Map();
  for (const node of nodes) { if (byId.has(node.id)) throw bad(`노드 id "${node.id}"가 겹칩니다.`); byId.set(node.id, node); }
  for (const type of ENTRIES) {
    const count = nodes.filter(node => node.type === type).length;
    if (type === 'start' && count !== 1) throw bad('시작 노드가 하나 있어야 합니다.');
    if (count > 1) throw bad(`${type === 'failure' ? '실패 처리' : '마무리'} 노드는 하나만 둘 수 있습니다.`);
  }
  const seen = new Set();
  const edges = links.map((item, index) => {
    const edge = object(item), from = byId.get(edge.from), to = byId.get(edge.to);
    if (!from || !to) throw bad('연결이 없는 노드를 가리킵니다.');
    const handle = typeof edge.handle === 'string' && edge.handle ? edge.handle : handlesOf(from)[0];
    if (!handlesOf(from).includes(handle)) throw bad(`노드 "${from.label || from.id}"에서는 그 연결을 낼 수 없습니다.`);
    if (ENTRIES.includes(to.type)) throw bad('시작, 실패 처리, 마무리 노드로 들어가는 연결은 둘 수 없습니다.');
    const key = `${from.id}\0${handle}\0${to.id}`;
    if (seen.has(key)) throw bad('같은 연결이 두 번 있습니다.');
    seen.add(key);
    return { id: NODE_ID.test(edge.id ?? '') ? edge.id : `e${index + 1}`, from: from.id, handle, to: to.id, ...(edge.max !== undefined && edge.max !== null && edge.max !== '' && { max: int(edge.max, { min: 1, max: WORKFLOW_LIMITS.loop, name: '반복 횟수' }) }) };
  });
  // Every loop needs an edge that says how many times it may be taken: without those edges the graph has no cycle.
  const free = new Map(nodes.map(node => [node.id, []]));
  for (const edge of edges) if (!edge.max) free.get(edge.from).push(edge.to);
  const state = new Map();
  const visit = id => {
    state.set(id, 1);
    for (const next of free.get(id)) {
      if (state.get(next) === 1) throw bad(`되돌아가는 연결에는 최대 반복 횟수를 정하세요("${byId.get(next).label || next}" 근처).`);
      if (!state.has(next)) visit(next);
    }
    state.set(id, 2);
  };
  for (const node of nodes) if (!state.has(node.id)) visit(node.id);
  // A condition may only read steps that exist.
  for (const node of nodes) for (const condition of [node.condition, ...(node.branches ?? []).map(item => item.condition)].filter(Boolean))
    for (const step of conditionSteps(condition)) if (!names.has(step)) throw bad(`조건이 없는 단계 "${step}"${josa(step, '을/를')} 읽습니다.`);
  const vars = (Array.isArray(input.vars) ? input.vars : []).slice(0, WORKFLOW_LIMITS.vars).map(item => {
    const entry = object(item);
    if (!NAME.test(entry.name ?? '')) throw bad('변수 이름은 영문자로 시작하는 영문, 숫자, _ 입니다.');
    return { name: entry.name, value: String(entry.value ?? '').slice(0, 2000) };
  });
  return { nodes, edges, vars, timeoutSec: int(input.timeoutSec, { max: 7 * 86_400, fallback: 0, name: '전체 제한 시간' }) };
}

// The Commands a workflow runs, and whether saving `command` would make one run itself (through any number of others).
export const workflowRefs = command => command.kind === 'workflow' ? [...new Set(command.workflow.nodes.filter(node => node.type === 'command').map(node => node.commandId))] : [];
export function workflowLoop(command, commands) {
  const byId = new Map(commands.map(item => [item.id, item])); byId.set(command.id, command);
  const walk = (id, trail) => {
    if (trail.includes(id)) return [...trail, id];
    const item = byId.get(id);
    for (const next of item ? workflowRefs(item) : []) { const found = walk(next, [...trail, id]); if (found) return found; }
    return null;
  };
  const loop = walk(command.id, []);
  return loop ? loop.map(id => byId.get(id)?.name ?? id) : null;
}

// ---- values passed between steps ----
const OUTPUT_ENV = 32 * 1024, STATE_ENV = 8 * 1024;
const envName = name => name.toUpperCase();
export function stepEnv(context) {
  const env = {};
  for (const [name, step] of Object.entries(context.steps)) {
    env[`ADE_STEP_${envName(name)}_OUTPUT`] = String(step.output ?? '').slice(-OUTPUT_ENV);
    env[`ADE_STEP_${envName(name)}_EXIT`] = step.exit === undefined || step.exit === null ? '' : String(step.exit);
    env[`ADE_STEP_${envName(name)}_STATUS`] = step.status ?? '';
  }
  for (const [name, value] of Object.entries(context.vars)) env[`ADE_VAR_${envName(name)}`] = String(value);
  for (const [name, value] of Object.entries(context.state ?? {})) env[`ADE_STATE_${envName(name)}`] = String(value).slice(-STATE_ENV);
  return env;
}

// A list kept in one string: items split by a comma or a line break, each trimmed, no empty ones, no repeats.
export const listOf = text => [...new Set(String(text ?? '').split(/[,\n]/).map(item => item.trim()).filter(Boolean))];
const linesOf = text => String(text ?? '').split(/\r?\n/).map(item => item.trim()).filter(Boolean);
const jsonText = value => value === undefined ? '' : typeof value === 'string' ? value
  : Array.isArray(value) && value.every(item => ['string', 'number', 'boolean'].includes(typeof item)) ? value.join(',')
  : value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value);
// What a `set` does to a value (a variable's or a kept one's): `set`, `add` (numbers), `append` and `remove` (items of a list, see listOf; a list keeps its newest LIST_LIMIT).
export function applyOp(op, old, value) {
  if (op === 'add') return String((Number(old) || 0) + (Number(value) || 0));
  if (op === 'append') return listOf(`${old ?? ''},${value}`).slice(-LIST_LIMIT).join(',');
  if (op === 'remove') { const gone = new Set(listOf(value)); return listOf(old).filter(item => !gone.has(item)).join(','); }
  return String(value ?? '');
}

// Filters after a bar in ${...}, applied left to right: a name, or name:argument (the argument is plain text up to the next bar; none may hold { } |).
const COUNT = /^[1-9]\d{0,5}$/, KEPT_REF = /^(?:state|vars)\.[A-Za-z][A-Za-z0-9_]*$/, PATH = /^[A-Za-z0-9_$.*\[\]-]{1,200}$/;
const FILTERS = {
  trim: { check: arg => arg === undefined, run: text => text.trim() },
  firstline: { check: arg => arg === undefined, run: text => linesOf(text)[0] ?? '' },
  lastline: { check: arg => arg === undefined, run: text => linesOf(text).at(-1) ?? '' },
  count: { check: arg => arg === undefined, run: text => String(listOf(text).length) },
  line: { check: arg => COUNT.test(arg ?? ''), run: (text, arg) => linesOf(text)[Number(arg) - 1] ?? '' },
  head: { check: arg => COUNT.test(arg ?? ''), run: (text, arg) => text.length > Number(arg) ? `${text.slice(0, Number(arg))}…` : text },
  tail: { check: arg => COUNT.test(arg ?? ''), run: (text, arg) => text.length > Number(arg) ? `…${text.slice(-Number(arg))}` : text },
  // The rest of the last line that holds `arg`, after it: `after:WORK_READY=` on a report's tag lines.
  after: { check: arg => typeof arg === 'string' && arg.length > 0 && arg.length <= 200, run: (text, arg) => { const found = linesOf(text).findLast(item => item.includes(arg)); return found ? found.slice(found.lastIndexOf(arg) + arg.length).trim() : ''; } },
  // The value at a JSON path in the text (the whole text, or its last ```json block); `[*]` gives a list of the elements' values.
  json: { check: arg => PATH.test(arg ?? ''), run: (text, arg) => jsonText(jsonAt(text, arg)) },
  // The items of a list that the list `state.name` or `vars.name` does not hold yet.
  except: { check: arg => KEPT_REF.test(arg ?? ''), run: (text, arg, context) => { const [scope, name] = arg.split('.'), known = new Set(listOf(scope === 'state' ? (Object.hasOwn(context.state ?? {}, name) ? context.state[name] : '') : context.vars[name])); return listOf(text).filter(item => !known.has(item)).join(','); } },
  // An empty value (or a variable never set) becomes `arg`: ${vars.branch|default:master}.
  default: { check: arg => typeof arg === 'string' && arg.length <= 200, run: (text, arg) => text.trim() ? text : arg },
  // The items of a list (lines or commas) joined by `arg` (default ", "; \n, \t and \s stand for a new line, a tab and a space).
  join: { check: arg => arg === undefined || arg.length <= 20, run: (text, arg) => listOf(text).join(arg === undefined ? ', ' : arg.replace(/\\([nts])/g, (_, c) => ({ n: '\n', t: '\t', s: ' ' })[c])) },
  // Every `find` becomes `to`, as plain text: replace:/=>- . An empty `to` takes `find` away.
  replace: { check: arg => typeof arg === 'string' && arg.indexOf('=>') > 0 && arg.length <= 200, run: (text, arg) => { const at = arg.indexOf('=>'); return text.split(arg.slice(0, at)).join(arg.slice(at + 2)); } },
  upper: { check: arg => arg === undefined, run: text => text.toUpperCase() },
  lower: { check: arg => arg === undefined, run: text => text.toLowerCase() },
  // For a URL's query, and for a shell: one argument in single quotes, whatever it holds.
  urlencode: { check: arg => arg === undefined, run: text => encodeURIComponent(text) },
  quote: { check: arg => arg === undefined, run: text => `'${text.replace(/'/g, `'\\''`)}'` },
  // A time moved by N seconds, minutes, hours, days or weeks (a time is ms since the epoch or a date text; empty is now): ${now|add:-1d|date:YYYY-MM-DD}.
  add: { check: arg => /^[+-]?\d{1,6}[smhdw]$/.test(arg ?? ''), run: (text, arg, context) => { const at = timeOf(text, context); if (at === null) return text; const unit = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 }[arg.at(-1)]; return String(at + Number(arg.slice(0, -1)) * unit); } },
  // A time written as `arg` in the schedule's zone: YYYY, MM, DD, HH, mm, ss, or iso.
  date: { check: arg => typeof arg === 'string' && arg.length > 0 && arg.length <= 40, run: (text, arg, context) => { const at = timeOf(text, context); return at === null ? text : formatTime(at, arg, context.zone); } }
};
const timeOf = (text, context) => { const value = String(text).trim(); if (!value || value === 'now') return context.now?.() ?? Date.now(); if (/^\d{10,14}$/.test(value)) return Number(value); const parsed = Date.parse(value); return Number.isNaN(parsed) ? null : parsed; };
function formatTime(at, pattern, zone) {
  if (pattern === 'iso') return new Date(at).toISOString();
  let parts;
  try { parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone || undefined, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(at)).map(part => [part.type, part.value])); }
  catch { return new Date(at).toISOString(); }
  return pattern.replace(/YYYY|MM|DD|HH|mm|ss/g, token => ({ YYYY: parts.year, MM: parts.month, DD: parts.day, HH: parts.hour, mm: parts.minute, ss: parts.second })[token]);
}
const filtersOf = raw => raw.split('|').slice(1).map(item => { const text = item.trim(), at = text.indexOf(':'); return at < 0 ? { name: text } : { name: text.slice(0, at), arg: text.slice(at + 1) }; });
const badFilter = ({ name, arg }) => !Object.hasOwn(FILTERS, name) || !FILTERS[name].check(arg);
const REF = /\$\{\s*(steps\.([A-Za-z][A-Za-z0-9_]*)\.(output|exit|status|answer)|vars\.([A-Za-z][A-Za-z0-9_]*)|state\.([A-Za-z][A-Za-z0-9_]*)|(now))((?:\s*\|[^|{}]*)*)\s*\}/g;
const FILTER_LIST = 'trim, firstline, lastline, count, line:N, head:N, tail:N, after:글자, json:경로, except:state.이름, default:값, join:구분자, replace:찾을=>바꿀, upper, lower, urlencode, quote, add:-1d, date:YYYY-MM-DD';
// A text that names a filter that does not exist (or gives it a wrong argument) is refused when the workflow is saved.
function checkTemplate(text, where) {
  for (const match of String(text).matchAll(REF)) for (const filter of filtersOf(match[7])) {
    if (badFilter(filter)) throw bad(`${where}: 필터 "${filter.arg === undefined ? filter.name : `${filter.name}:${filter.arg}`}"을 쓸 수 없습니다(${FILTER_LIST}).`);
  }
}
// A name that is not known (a step that did not run) stays as written; a kept value never set is empty; a filter that cannot run leaves it as written too.
export function substitute(text, context) {
  return String(text).replace(REF, (whole, _all, step, field, name, saved, isNow, rawFilters) => {
    let value;
    const filters = filtersOf(rawFilters);
    if (isNow) value = String(context.now?.() ?? Date.now());
    else if (name) { if (!(name in context.vars)) { if (!filters.some(item => item.name === 'default')) return whole; value = ''; } else value = String(context.vars[name]); }
    else if (saved) value = Object.hasOwn(context.state ?? {}, saved) ? String(context.state[saved]) : '';
    else { const found = context.steps[step]; if (!found) return whole; value = String(found[field] ?? ''); }
    for (const filter of filters) { if (badFilter(filter)) return whole; value = FILTERS[filter.name].run(value, filter.arg, context); }
    return value;
  });
}
// JSON arguments: every string in them, at any depth.
export const substituteDeep = (value, context) => typeof value === 'string' ? substitute(value, context)
  : Array.isArray(value) ? value.map(item => substituteDeep(item, context))
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substituteDeep(item, context)])) : value;

// ---- running one ----
// A service a step turns on must still be up this long after: one that dies at once (its port taken, a typo) fails the step.
export const SERVICE_SETTLE_MS = 2000;
// `api`: the executor (start, stop, waitEnd, isRunning); `store` reads a step's output; `write(line)` adds to the run's log; `progress(nodes, vars)`
// keeps the run's record of its nodes. Resolves to { status, error?, nodes, vars }.
// `confirms`: the executor's table of nodes that wait for a person (`${run}\0${node}` -> answer(decision)), which `sched/confirm` answers.
// `resume`: a run the app's restart cut off goes on from the nodes that were running then ({ nodes, vars, from: [node ids] } of that run):
// what ended before stays as it was, and the steps it ran are read again from their runs for ${steps.x...}.
export function runWorkflow({ command, run, api, store, host, write, progress, now, setTimer, clearTimer, zone = '', depth = 0, pollMs = 1000, confirms = new Map(), resume = null }) {
  const flow = command.workflow, byId = new Map(flow.nodes.map(node => [node.id, node]));
  const out = (id, handle) => flow.edges.filter(edge => edge.from === id && edge.handle === handle);
  const incoming = id => flow.edges.filter(edge => edge.to === id);
  const context = { steps: {}, vars: Object.fromEntries(flow.vars.map(item => [item.name, item.value])), state: {}, depth: depth + 1, now, zone };
  const nodes = {}, taken = new Map();
  let stopWhy = '', timedOut = false, current = null, saving = null;
  const mark = (id, change) => {
    nodes[id] = { ...nodes[id], ...change };
    if (!saving) { saving = setTimer(() => { saving = null; void progress({ ...nodes }, { ...context.vars }); }, 250); saving.unref?.(); }
  };
  // A kept value is changed in the store (it holds the one writer, so two runs never lose each other's change); what it answers is the value now.
  const keep = async (key, change) => store.stateApply ? store.stateApply(command.id, key, change) : (change(Object.hasOwn(context.state, key) ? context.state[key] : '') || '');
  const shown = value => { const text = String(value ?? ''); return text.length > 200 ? `${text.slice(0, 200)}…` : text; };
  // What the log and messages call a node: its own label, a step's name, else its kind (never the inner id).
  const label = node => node.label || (node.type === 'command' ? node.name : TYPE_WORD[node.type]);
  const sleep = (phase, ms) => new Promise(resolve => {
    if (phase.halted) { resolve(false); return; }
    const timer = setTimer(() => { phase.cancels.delete(cancel); resolve(true); }, ms); timer.unref?.();
    const cancel = () => { clearTimer(timer); resolve(false); };
    phase.cancels.add(cancel);
  });
  const halt = (phase, result) => {
    if (phase.halted) return;
    phase.halted = true; phase.result ??= result;
    for (const cancel of [...phase.cancels]) cancel();
    phase.cancels.clear();
  };

  // One step of another Command: its run, awaited (a stop of this workflow stops it), its output read for the next steps.
  async function runStep(phase, node) {
    const target = await store.get(node.commandId);
    if (!target) return { status: 'failed', error: 'Command를 찾을 수 없습니다.' };
    if (store.allows && !await store.allows(command.id, target.id)) return { status: 'failed', error: '이 Command는 여기서 호출할 수 없습니다.' };
    if (target.kind === 'service' && node.action === 'off') {
      const result = await api.stop(target.id, undefined, { why: 'workflow' });
      return { status: 'done', output: `${result.stopped}개를 껐습니다.` };
    }
    const child = await api.start(target.id, { trigger: 'workflow', note: command.name, context: { env: stepEnv(context), steps: context.steps, vars: context.vars, state: context.state, depth: context.depth, parent: { commandId: command.id, runId: run.id } } });
    mark(node.id, { runId: child.id, commandId: target.id });
    if (target.kind === 'service') {
      if (child.status !== 'running') return { status: child.status, runId: child.id, error: child.error || child.reason };
      if (!await sleep(phase, SERVICE_SETTLE_MS)) return { status: 'stopped', runId: child.id };
      if (api.isRunning(target.id)) return { status: 'done', runId: child.id };
      const ended = await store.run(target.id, child.id).catch(() => null);
      return { status: 'failed', runId: child.id, error: `켠 뒤 ${SERVICE_SETTLE_MS / 1000}초 안에 꺼졌습니다${ended?.error || ended?.reason ? `: ${ended.error || ended.reason}` : '.'}` };
    }
    if (child.status !== 'running') return { status: child.status, runId: child.id, error: child.reason || child.error };
    const cancel = () => void api.stop(target.id, child.id, { why: 'workflow' }).catch(() => {});
    phase.cancels.add(cancel);
    const ended = await api.waitEnd(target.id, child.id);
    phase.cancels.delete(cancel);
    const output = plainText(await store.readOutput(target.id, child.id).catch(() => ''));
    return { status: ended?.status ?? 'failed', exit: ended?.exitCode ?? null, output: output.slice(-256 * 1024), answer: (api.takeAnswer?.(child.id) ?? ended?.answer ?? '').slice(-256 * 1024), runId: child.id, error: ended?.error || ended?.reason };
  }

  // A node; returns the handle to leave by, or null to end this path here.
  async function act(phase, node) {
    switch (node.type) {
      case 'start': case 'failure': case 'finally': case 'parallel': return 'out';
      case 'notify': host.notify({ title: command.name, body: substitute(node.text, context), commandId: command.id, runId: run.id, status: 'workflow', phone: node.phone }); return 'out';
      case 'set':
        for (const item of node.assign) {
          const value = substitute(item.value, context);
          if (item.var.startsWith('state.')) { const key = item.var.slice(6); context.state[key] = await keep(key, old => applyOp(item.op, old, value)); }
          else context.vars[item.var] = applyOp(item.op, context.vars[item.var] ?? '', value);
        }
        await write(`  변수: ${node.assign.map(item => `${item.var}=${shown(item.var.startsWith('state.') ? context.state[item.var.slice(6)] : context.vars[item.var])}`).join(', ')}`);
        return 'out';
      case 'end': halt(phase, node.status === 'failure' ? 'failed' : 'done'); if (node.status === 'failure') phase.error ??= `"${label(node)}"에서 실패로 끝냈습니다.`; return null;
      case 'branch': {
        const look = { ...context, now, zone, isRunning: api.isRunning };
        for (const branch of node.branches) if (await evaluate(branch.condition, look)) { await write(`  갈래: ${branch.label}`); return branch.id; }
        await write('  갈래: 그 외'); return 'else';
      }
      case 'wait': {
        if (node.mode === 'delay') return await sleep(phase, node.delaySec * 1000) ? 'ok' : null;
        if (node.mode === 'until') {
          const [hour, minute] = node.at.split(':').map(Number), at = nextRun(`${minute} ${hour} * * *`, now(), zone);
          await write(`  ${new Date(at).toLocaleString('ko-KR')}까지 기다립니다.`);
          return await sleep(phase, Math.max(0, at - now())) ? 'ok' : null;
        }
        const limit = node.timeoutSec ? now() + node.timeoutSec * 1000 : Infinity, look = { ...context, now, zone, isRunning: api.isRunning };
        for (;;) {
          if (await evaluate(node.condition, look)) return 'ok';
          if (now() + node.intervalSec * 1000 > limit) { await write('  조건을 기다리다 제한 시간이 지났습니다.'); return 'fail'; }
          if (!await sleep(phase, node.intervalSec * 1000)) return null;
        }
      }
      case 'command': {
        let result = null;
        for (let attempt = 0; attempt <= node.retry.count; attempt++) {
          if (phase.halted) return null;
          if (attempt) { await write(`  ${node.retry.delaySec}초 뒤 다시 시도합니다(${attempt}/${node.retry.count}).`); if (!await sleep(phase, node.retry.delaySec * 1000)) return null; }
          mark(node.id, { attempts: attempt + 1 });
          result = await runStep(phase, node);
          if (result.status === 'done') break;
        }
        context.steps[node.name] = { status: result.status, exit: result.exit ?? null, output: result.output ?? '', answer: result.answer ?? '' };
        if (result.status === 'done') return 'ok';
        mark(node.id, { error: result.error || `${result.status}` });
        if (phase.halted) return null;
        if (out(node.id, 'fail').length) return 'fail';
        phase.error ??= `"${label(node)}" 단계가 ${STATUS_WORD[result.status] ?? result.status}${result.error ? `: ${result.error}` : ''}`;
        halt(phase, 'failed');
        return null;
      }
      case 'join': return 'out';
      case 'confirm': {
        if (phase.halted) return null;
        const text = substitute(node.text, context), key = `${run.id}\0${node.id}`, until = node.timeoutSec ? now() + node.timeoutSec * 1000 : 0;
        confirms.get(key)?.('skip'); // a loop that comes back while the first still waits
        const decision = await new Promise(resolve => {
          let timer = null;
          const answer = value => { if (timer) clearTimer(timer); phase.cancels.delete(cancel); if (confirms.get(key) === answer) confirms.delete(key); resolve(value); };
          const cancel = () => answer('stopped');
          phase.cancels.add(cancel); confirms.set(key, answer);
          if (until) { timer = setTimer(() => answer('timeout'), node.timeoutSec * 1000); timer.unref?.(); }
          mark(node.id, { waiting: { text, until, onTimeout: node.onTimeout } });
          host.notify({ title: `${command.name}: 확인이 필요합니다`, body: text, commandId: command.id, runId: run.id, status: 'attention', phone: node.phone });
        });
        mark(node.id, { waiting: null, decision });
        if (decision === 'stopped') return null;
        await write(`  ${decision === 'approve' ? '승인했습니다.' : decision === 'timeout' ? '시간 안에 답이 없었습니다.' : '건너뛰었습니다.'}`);
        if (decision === 'approve') return 'approve';
        if (decision === 'timeout' && node.onTimeout === 'fail') { phase.error ??= `"${label(node)}"에서 답을 기다리다 시간이 지났습니다.`; halt(phase, 'failed'); return null; }
        return 'skip';
      }
      case 'check': {
        let servers = null;
        try { servers = await host.tools?.({ root: command.scope.type === 'project' ? command.scope.root : '' }); } catch { /* answered below */ }
        const found = Array.isArray(servers) ? servers.find(item => item.server === node.server) : null;
        const have = new Set((found?.tools ?? []).map(item => item.name)), missing = !Array.isArray(servers) ? ['(도구 목록을 읽지 못함)'] : !found ? ['(서버가 없거나 응답하지 않음)'] : node.tools.filter(item => !have.has(item));
        if (!missing.length) { await write(`  ${node.server}: 도구 ${have.size}개, 필요한 도구가 모두 있습니다.`); return 'ok'; }
        await write(`  ${node.server}: ${missing.join(', ')}`);
        if (out(node.id, 'fail').length) return 'fail';
        phase.error ??= `MCP 서버 ${node.server}의 도구를 쓸 수 없습니다: ${missing.join(', ')}`; halt(phase, 'failed');
        return null;
      }
      default: return null;
    }
  }

  // A phase runs from its entry nodes until no path is left; joins that wait for paths that will never come go on with what came.
  function runPhase(...entries) {
    return new Promise(resolve => {
      const phase = { pending: 0, halted: false, cancels: new Set(), joins: new Map(), result: null, error: null };
      current = phase;
      // When no path is left: a join still waiting for paths that will never come goes on with what came.
      const done = () => {
        if (--phase.pending > 0) return;
        const waiting = !phase.halted && [...phase.joins.entries()].find(([, join]) => join.arrived.size && !join.fired);
        if (waiting) { const [id] = waiting; phase.joins.delete(id); phase.pending++; void pass(byId.get(id), 'out').catch(() => {}).finally(done); return; }
        resolve(phase);
      };
      const go = (id, via) => {
        phase.pending++;
        void visit(id, via).catch(error => { phase.error ??= error.message; halt(phase, 'failed'); }).finally(done);
      };
      const leave = async (node, handle) => {
        for (const edge of out(node.id, handle)) {
          if (edge.max) { const count = taken.get(edge.id) ?? 0; if (count >= edge.max) { await write(`  "${label(node)}"에서 되돌아가는 연결을 ${edge.max}번 써서 더 가지 않습니다.`); continue; } taken.set(edge.id, count + 1); }
          go(edge.to, edge.id);
        }
      };
      async function visit(id, via) {
        if (phase.halted) return;
        const node = byId.get(id);
        if (node.type === 'join') {
          const join = phase.joins.get(id) ?? { arrived: new Set(), fired: false }, total = incoming(id).length;
          phase.joins.set(id, join);
          join.arrived.add(via);
          if (node.mode === 'any') {
            const first = !join.fired; join.fired = true;
            if (join.arrived.size >= total) phase.joins.delete(id);
            if (!first) return;
          } else if (join.arrived.size < total) return;
          else phase.joins.delete(id);
        }
        await pass(node);
      }
      // Runs a node and follows the edges out of the handle it chose (`handle` given: a join released without running anything).
      async function pass(node, handle) {
        const started = now();
        mark(node.id, { status: 'running', startedAt: started, count: (nodes[node.id]?.count ?? 0) + 1 });
        await write(`[${new Date(started).toLocaleTimeString('ko-KR')}] ${TYPE_WORD[node.type]}${label(node) === TYPE_WORD[node.type] ? '' : ` ${label(node)}`}`);
        delete context.steps[node.name ?? '\0'];
        const next = handle ?? await act(phase, node), step = node.type === 'command' ? context.steps[node.name]?.status : undefined;
        mark(node.id, { status: step ? (step === 'done' ? 'done' : step === 'stopped' || step === 'interrupted' ? 'stopped' : 'failed') : next === null && phase.halted && node.type !== 'end' ? 'stopped' : 'done', endedAt: now() });
        if (next !== null && !phase.halted) await leave(node, next);
      }
      for (const entry of entries) go(entry.id, null);
    });
  }

  return {
    stop(why) { stopWhy = why; if (current) halt(current, 'stopped'); },
    async run() {
      const entry = type => flow.nodes.find(node => node.type === type);
      let timer = null;
      context.state = { ...await store.stateOf?.(command.id) };
      if (flow.timeoutSec) { timer = setTimer(() => { timedOut = true; if (current) halt(current, 'timeout'); }, flow.timeoutSec * 1000); timer.unref?.(); }
      if (context.depth > WORKFLOW_LIMITS.depth) return { status: 'failed', error: `워크플로 안의 워크플로는 ${WORKFLOW_LIMITS.depth}단계까지 실행합니다.`, nodes, vars: context.vars };
      if (resume) {
        Object.assign(nodes, resume.nodes);
        Object.assign(context.vars, resume.vars);
        for (const node of flow.nodes) {
          const was = resume.nodes[node.id];
          if (node.type !== 'command' || !was?.runId || was.status === 'running' || was.status === 'stopped') continue;
          const ran = await store.run(was.commandId, was.runId).catch(() => null);
          if (!ran) continue;
          const output = plainText(await store.readOutput(was.commandId, was.runId).catch(() => ''));
          context.steps[node.name] = { status: ran.status, exit: ran.exitCode ?? null, output: output.slice(-256 * 1024), answer: String(ran.answer ?? '').slice(-256 * 1024) };
        }
        await write(`앱이 다시 시작되어 ${resume.from.map(id => `"${label(byId.get(id))}"`).join(', ')}부터 이어서 합니다.`);
      }
      const main = await runPhase(...(resume ? resume.from.map(id => byId.get(id)) : [entry('start')]));
      let status = stopWhy ? 'stopped' : timedOut ? 'timeout' : main.result ?? 'done', error = main.error ?? (timedOut ? `전체 제한 시간 ${flow.timeoutSec}초가 지났습니다.` : null);
      if ((status === 'failed' || status === 'timeout') && entry('failure') && !stopWhy) { await write('실패 처리 경로를 실행합니다.'); await runPhase(entry('failure')); }
      if (timer) clearTimer(timer);
      // The finally path runs after a stop too (it is what cleans up), but not when the app quits.
      if (entry('finally') && stopWhy !== 'shutdown') { await write('마무리 경로를 실행합니다.'); const saved = stopWhy; stopWhy = ''; await runPhase(entry('finally')); stopWhy ||= saved; }
      if (saving) { clearTimer(saving); saving = null; }
      return { status, ...(error && { error }), nodes, vars: context.vars };
    }
  };
}
const STATUS_WORD = { failed: '실패했습니다', timeout: '시간을 넘겼습니다', stopped: '멈췄습니다', skipped: '건너뛰었습니다', interrupted: '끊겼습니다' };
const TYPE_WORD = { start: '시작', failure: '실패 처리', finally: '마무리', command: '단계', wait: '대기', branch: '분기', parallel: '병렬', join: '합류', notify: '알림', set: '값 설정', end: '완료', confirm: '확인', check: '도구 점검' };
