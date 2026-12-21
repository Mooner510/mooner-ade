// Values passed between a workflow's nodes (docs/SCHEDULER.md "값 넘기기"). A prompt, an ADE tool's JSON arguments, a notice, a `set` value, an
// issue node's fields and a condition's text get ${...} replaced:
//   ${nodes.<name>.output|answer|exit|status}   what a named node left (output: what it printed or answered; answer: an AI node's whole answer)
//   ${vars.<name>}  ${state.<name>}             a workflow variable; one kept between runs
//   ${issue.<field>}                            the issue a run is about (id, key, title, body, status, priority, due, db, url, fields.<id>)
//   ${loop.item}  ${loop.index}                 the turn of the innermost loop (an item that is an object reads as JSON: use |json:a.b)
//   ${failure.node|type|error|output|at}        on the failure path: the node that failed and why
//   ${trigger}  ${trigger.note}  ${now}         how the run started; the time now
//   ${input}  ${input.<key>.<key>}              what the one who started the run passed (sched/run `input`, a JSON object); ${input} is all of it as JSON
// each with filters after a bar, left to right: ${nodes.a.output|lastline|head:200} (FILTERS). A shell node gets the same values as environment
// variables instead (nodeEnv), so its script is run as written.
import { jsonAt } from './conditions.js';

// A log keeps a terminal's escapes and marks stderr red (\x1b[31m); what is read as text (the last line, a node's output) drops them.
export const plainText = text => text.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');

export const LIST_LIMIT = 500;
// A list kept in one string: items split by a comma or a line break, each trimmed, no empty ones, no repeats.
export const listOf = text => [...new Set(String(text ?? '').split(/[,\n]/).map(item => item.trim()).filter(Boolean))];
const linesOf = text => String(text ?? '').split(/\r?\n/).map(item => item.trim()).filter(Boolean);
// A value as text: a list of plain values joins with commas, anything else structured is JSON.
export const textOf = value => value === undefined || value === null ? '' : typeof value === 'string' ? value
  : Array.isArray(value) && value.every(item => ['string', 'number', 'boolean'].includes(typeof item)) ? value.join(',')
  : typeof value === 'object' ? JSON.stringify(value) : String(value);
// What a `set` does to a value: `set`, `add` (numbers), `append` and `remove` (items of a list, see listOf; a list keeps its newest LIST_LIMIT).
export const ASSIGN_OPS = ['set', 'add', 'append', 'remove'];
export function applyOp(op, old, value) {
  if (op === 'add') return String((Number(old) || 0) + (Number(value) || 0));
  if (op === 'append') return listOf(`${old ?? ''},${value}`).slice(-LIST_LIMIT).join(',');
  if (op === 'remove') { const gone = new Set(listOf(value)); return listOf(old).filter(item => !gone.has(item)).join(','); }
  return String(value ?? '');
}

// Filters after a bar in ${...}: a name, or name:argument (plain text up to the next bar; none may hold { } |).
const COUNT = /^[1-9]\d{0,5}$/, KEPT_REF = /^(?:state|vars)\.[A-Za-z][A-Za-z0-9_]*$/, PATH = /^[A-Za-z0-9_$.*\[\]-]{1,200}$/;
const FILTERS = {
  trim: { check: arg => arg === undefined, run: text => text.trim() },
  firstline: { check: arg => arg === undefined, run: text => linesOf(text)[0] ?? '' },
  lastline: { check: arg => arg === undefined, run: text => linesOf(text).at(-1) ?? '' },
  count: { check: arg => arg === undefined, run: text => { const parsed = jsonAt(text, ''); return String(Array.isArray(parsed) ? parsed.length : listOf(text).length); } },
  line: { check: arg => COUNT.test(arg ?? ''), run: (text, arg) => linesOf(text)[Number(arg) - 1] ?? '' },
  head: { check: arg => COUNT.test(arg ?? ''), run: (text, arg) => text.length > Number(arg) ? `${text.slice(0, Number(arg))}…` : text },
  tail: { check: arg => COUNT.test(arg ?? ''), run: (text, arg) => text.length > Number(arg) ? `…${text.slice(-Number(arg))}` : text },
  // The rest of the last line that holds `arg`, after it: `after:WORK_READY=` on a report's tag lines.
  after: { check: arg => typeof arg === 'string' && arg.length > 0 && arg.length <= 200, run: (text, arg) => { const found = linesOf(text).findLast(item => item.includes(arg)); return found ? found.slice(found.lastIndexOf(arg) + arg.length).trim() : ''; } },
  // The value at a JSON path in the text (the whole text, or its last ```json block); `[*]` gives a list of the elements' values.
  json: { check: arg => PATH.test(arg ?? ''), run: (text, arg) => textOf(jsonAt(text, arg)) },
  // The items of a list that the list `state.name` or `vars.name` does not hold yet.
  except: { check: arg => KEPT_REF.test(arg ?? ''), run: (text, arg, context) => { const [scope, name] = arg.split('.'), held = scope === 'state' ? context.state : context.vars, known = new Set(listOf(Object.hasOwn(held ?? {}, name) ? held[name] : '')); return listOf(text).filter(item => !known.has(item)).join(','); } },
  default: { check: arg => typeof arg === 'string' && arg.length <= 200, run: (text, arg) => text.trim() ? text : arg },
  join: { check: arg => arg === undefined || arg.length <= 20, run: (text, arg) => listOf(text).join(arg === undefined ? ', ' : arg.replace(/\\([nts])/g, (_, c) => ({ n: '\n', t: '\t', s: ' ' })[c])) },
  replace: { check: arg => typeof arg === 'string' && arg.indexOf('=>') > 0 && arg.length <= 200, run: (text, arg) => { const at = arg.indexOf('=>'); return text.split(arg.slice(0, at)).join(arg.slice(at + 2)); } },
  upper: { check: arg => arg === undefined, run: text => text.toUpperCase() },
  lower: { check: arg => arg === undefined, run: text => text.toLowerCase() },
  urlencode: { check: arg => arg === undefined, run: text => encodeURIComponent(text) },
  quote: { check: arg => arg === undefined, run: text => `'${text.replace(/'/g, `'\\''`)}'` },
  add: { check: arg => /^[+-]?\d{1,6}[smhdw]$/.test(arg ?? ''), run: (text, arg, context) => { const at = timeOf(text, context); if (at === null) return text; const unit = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 }[arg.at(-1)]; return String(at + Number(arg.slice(0, -1)) * unit); } },
  date: { check: arg => typeof arg === 'string' && arg.length > 0 && arg.length <= 40, run: (text, arg, context) => { const at = timeOf(text, context); return at === null ? text : formatTime(at, arg, context.zone); } }
};
export const FILTER_LIST = 'trim, firstline, lastline, count, line:N, head:N, tail:N, after:글자, json:경로, except:state.이름, default:값, join:구분자, replace:찾을=>바꿀, upper, lower, urlencode, quote, add:-1d, date:YYYY-MM-DD';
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

// The roots a reference may start with; anything else (a shell's ${HOME} in a prompt) is left as written.
export const ROOTS = ['nodes', 'vars', 'state', 'issue', 'loop', 'failure', 'trigger', 'now', 'input'];
const REF = /\$\{\s*((?:nodes|vars|state|issue|loop|failure|trigger|now|input)(?:\.[A-Za-z0-9_]+)*)((?:\s*\|[^|{}]*)*)\s*\}/g;
const NODE_FIELDS = ['output', 'answer', 'exit', 'status'];

// The value a reference names, or undefined when it names nothing known (a node that did not run, a variable never set).
function lookup(path, context) {
  const [root, ...rest] = path.split('.');
  if (root === 'now') return rest.length ? undefined : String(context.now?.() ?? Date.now());
  if (root === 'trigger') { const trigger = context.trigger ?? {}; return !rest.length ? trigger.kind ?? '' : rest.length === 1 && rest[0] === 'note' ? trigger.note ?? '' : undefined; }
  if (root === 'vars') return rest.length === 1 && Object.hasOwn(context.vars ?? {}, rest[0]) ? context.vars[rest[0]] : undefined;
  if (root === 'state') return rest.length === 1 ? Object.hasOwn(context.state ?? {}, rest[0]) ? context.state[rest[0]] : '' : undefined;
  if (root === 'nodes') { const node = rest.length === 2 && Object.hasOwn(context.nodes ?? {}, rest[0]) ? context.nodes[rest[0]] : null; return node && NODE_FIELDS.includes(rest[1]) ? node[rest[1]] ?? '' : undefined; }
  if (root === 'loop') { const loop = context.loop; return !loop || rest.length !== 1 ? undefined : rest[0] === 'item' ? loop.item : rest[0] === 'index' ? String(loop.index) : rest[0] === 'count' ? String(loop.count) : undefined; }
  if (root === 'failure') { const failure = context.failure; return failure && rest.length === 1 && Object.hasOwn(failure, rest[0]) ? failure[rest[0]] : undefined; }
  if (root === 'input') {
    // A key the input does not have reads as empty (the run had an input, it just left this out); no input at all leaves the reference as written.
    let value = context.input;
    if (!value) return undefined;
    for (const key of rest) { value = value && typeof value === 'object' && Object.hasOwn(value, key) ? value[key] : undefined; if (value === undefined) return ''; }
    return value;
  }
  if (root === 'issue') {
    const issue = context.issue;
    if (!issue) return undefined;
    if (!rest.length) return issue;
    if (rest[0] === 'fields') return rest.length === 2 && Object.hasOwn(issue.fields ?? {}, rest[1]) ? issue.fields[rest[1]] : rest.length === 1 ? issue.fields ?? {} : '';
    return rest.length === 1 && Object.hasOwn(issue, rest[0]) ? issue[rest[0]] : rest.length === 1 ? '' : undefined;
  }
  return undefined;
}

// A text that names a filter that does not exist (or gives it a wrong argument) is refused when the workflow is saved.
export function checkTemplate(text, fail) {
  for (const match of String(text ?? '').matchAll(REF)) for (const filter of filtersOf(match[2])) {
    if (badFilter(filter)) throw fail(`필터 "${filter.arg === undefined ? filter.name : `${filter.name}:${filter.arg}`}"을 쓸 수 없습니다(${FILTER_LIST}).`);
  }
}
// The node names a text reads (${nodes.<name>...}), to check they exist.
export const templateNodes = text => [...String(text ?? '').matchAll(REF)].map(match => match[1].split('.')).filter(parts => parts[0] === 'nodes' && parts[1]).map(parts => parts[1]);

// What is not known stays as written (a `default` filter makes it empty first); a filter that cannot run leaves it as written too.
export function substitute(text, context) {
  return String(text ?? '').replace(REF, (whole, path, rawFilters) => {
    const filters = filtersOf(rawFilters), found = lookup(path, context);
    if (found === undefined && !filters.some(item => item.name === 'default')) return whole;
    let value = textOf(found);
    for (const filter of filters) { if (badFilter(filter)) return whole; value = FILTERS[filter.name].run(value, filter.arg, context); }
    return value;
  });
}
// JSON arguments: every string in them, at any depth.
export const substituteDeep = (value, context) => typeof value === 'string' ? substitute(value, context)
  : Array.isArray(value) ? value.map(item => substituteDeep(item, context))
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substituteDeep(item, context)])) : value;

// A shell node's environment: ADE_NODE_<NAME>_OUTPUT / _EXIT / _STATUS / _ANSWER, ADE_VAR_<NAME>, ADE_STATE_<NAME>, ADE_LOOP_ITEM / _INDEX,
// ADE_ISSUE (JSON), ADE_ISSUE_ID / _KEY / _TITLE, ADE_INPUT (JSON), ADE_FAILURE_* and ADE_TRIGGER.
const OUTPUT_ENV = 32 * 1024, STATE_ENV = 8 * 1024;
const envName = name => name.toUpperCase();
export function nodeEnv(context) {
  const env = {};
  for (const [name, node] of Object.entries(context.nodes ?? {})) {
    // As $(...) gives it: without the line breaks at the end.
    env[`ADE_NODE_${envName(name)}_OUTPUT`] = String(node.output ?? '').replace(/[\r\n]+$/, '').slice(-OUTPUT_ENV);
    env[`ADE_NODE_${envName(name)}_ANSWER`] = textOf(node.answer).replace(/[\r\n]+$/, '').slice(-OUTPUT_ENV);
    env[`ADE_NODE_${envName(name)}_EXIT`] = node.exit === undefined || node.exit === null ? '' : String(node.exit);
    env[`ADE_NODE_${envName(name)}_STATUS`] = node.status ?? '';
  }
  for (const [name, value] of Object.entries(context.vars ?? {})) env[`ADE_VAR_${envName(name)}`] = String(value);
  for (const [name, value] of Object.entries(context.state ?? {})) env[`ADE_STATE_${envName(name)}`] = String(value).slice(-STATE_ENV);
  if (context.loop) { env.ADE_LOOP_ITEM = textOf(context.loop.item).slice(-OUTPUT_ENV); env.ADE_LOOP_INDEX = String(context.loop.index); }
  if (context.issue) Object.assign(env, { ADE_ISSUE: JSON.stringify(context.issue).slice(0, OUTPUT_ENV), ADE_ISSUE_ID: context.issue.id ?? '', ADE_ISSUE_KEY: context.issue.key ?? '', ADE_ISSUE_TITLE: context.issue.title ?? '' });
  if (context.failure) for (const [key, value] of Object.entries(context.failure)) env[`ADE_FAILURE_${envName(key)}`] = String(value ?? '').slice(-OUTPUT_ENV);
  if (context.input) env.ADE_INPUT = JSON.stringify(context.input).slice(0, OUTPUT_ENV);
  env.ADE_TRIGGER = context.trigger?.kind ?? '';
  return env;
}
