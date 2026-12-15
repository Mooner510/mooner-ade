// The conditions of a workflow's branch and "wait until" nodes (docs/SCHEDULER.md "워크플로"): a form, not code. A group joins its items with AND
// or OR (groups nest three deep); an item reads one thing and compares it.
//   node.status   a named node's result: done, failed, ...                   node.exit    a shell node's exit code
//   node.output   what it printed (an AI node: its answer)                    node.answer  an AI node's whole answer
//   node.json     a value at `path` (a.b[0].c) in its output read as JSON     var          a workflow variable (`state.name`: one kept between runs)
//   text          a text with ${...} values (template.js), e.g. ${issue.status} or ${loop.item|json:id}
//   proc.on       whether a shell node left a process running (its "keep running")    port.open   whether host:port accepts a connection
//   file.exists   whether a path exists                                       time         the time of day, HH:MM          weekday  0 (Sun)~6
// Comparisons: eq, ne, contains, regex, gt, gte, lt, lte, in (a comma list), true, false (the yes/no subjects).
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fault } from '../files.js';
import { wallOf } from './cron.js';

export const SUBJECTS = ['node.status', 'node.exit', 'node.output', 'node.answer', 'node.json', 'var', 'text', 'proc.on', 'port.open', 'file.exists', 'time', 'weekday'];
export const OPS = ['eq', 'ne', 'contains', 'regex', 'gt', 'gte', 'lt', 'lte', 'in', 'true', 'false'];
const YES_NO = ['proc.on', 'port.open', 'file.exists'];
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/, VAR_NAME = /^(?:state\.)?[A-Za-z][A-Za-z0-9_]{0,39}$/, JSON_PATH = /^[A-Za-z0-9_$.*\[\]-]{1,200}$/;
const bad = message => fault('INVALID_INPUT', message);
// A regex the user wrote in a condition. It runs on the server's one thread, so one that can run away (a repeat inside a repeat, like (a+)+) or an
// overlong one is refused when the workflow is saved and never run: the same check guards both places.
const REGEX_LONGEST = 200, REPEAT_IN_REPEAT = /\([^)]*[+*}][^)]*\)\s*[+*{]/;
// A script Command's result rules (model.js, result.js) use it too.
export function userRegex(source, flags = '') {
  const text = String(source ?? '');
  if (text.length > REGEX_LONGEST || REPEAT_IN_REPEAT.test(text)) return null;
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- the pattern is the workflow author's own, capped at 200 characters, and refused above when it nests repeats (ReDoS)
  try { return new RegExp(text, flags); } catch { return null; }
}
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};

function cleanItem(value) {
  const input = object(value), subject = input.subject;
  if (!SUBJECTS.includes(subject)) throw bad('조건의 대상을 고르세요.');
  const op = YES_NO.includes(subject) ? (input.op === 'false' ? 'false' : 'true') : input.op;
  if (!OPS.includes(op) || (!YES_NO.includes(subject) && (op === 'true' || op === 'false'))) throw bad('조건의 비교 방법을 고르세요.');
  const item = { subject, op };
  if (subject.startsWith('node.') || subject === 'proc.on') { if (!NAME.test(input.node ?? '')) throw bad('조건이 읽을 노드 이름을 고르세요.'); item.node = input.node; }
  if (subject === 'text') { if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 2000) throw bad('조건이 읽을 값을 입력하세요(예: ${issue.status}).'); item.text = input.text; }
  if (subject === 'node.json') { if (!JSON_PATH.test(input.path ?? '')) throw bad('JSON 경로를 입력하세요(예: data.items[0].id).'); item.path = input.path; }
  if (subject === 'var') { if (!VAR_NAME.test(input.var ?? '')) throw bad('조건이 읽을 변수 이름을 입력하세요(저장 변수는 state.이름).'); item.var = input.var; }
  if (subject === 'port.open') {
    const port = Number(input.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw bad('포트는 1에서 65535 사이입니다.');
    item.port = port; item.host = typeof input.host === 'string' && /^[A-Za-z0-9.:-]{1,253}$/.test(input.host) ? input.host : '127.0.0.1';
  }
  if (subject === 'file.exists') {
    if (typeof input.file !== 'string' || !path.isAbsolute(input.file) || input.file.includes('\0')) throw bad('파일 경로는 절대 경로여야 합니다.');
    item.file = path.normalize(input.file);
  }
  if (op === 'regex' && !userRegex(input.value)) throw bad('정규식이 올바르지 않거나 너무 깁니다(200자까지, 반복 안의 반복은 쓸 수 없습니다).');
  if (subject === 'time' && op !== 'eq' && op !== 'ne' && !['gt', 'gte', 'lt', 'lte'].includes(op)) throw bad('시각은 같음, 다름, 크기 비교만 됩니다.');
  if (subject === 'time' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(input.value ?? ''))) throw bad('시각은 HH:MM으로 입력하세요.');
  if (!YES_NO.includes(subject)) item.value = String(input.value ?? '').slice(0, 2000);
  return item;
}

// { mode: 'and' | 'or', items: [item | group] }: an empty group is true.
export function cleanCondition(value, depth = 0) {
  const input = object(value), items = Array.isArray(input.items) ? input.items : [];
  if (depth > 3) throw bad('조건 묶음은 세 단계까지 넣을 수 있습니다.');
  if (items.length > 20) throw bad('한 묶음에는 조건을 20개까지 넣을 수 있습니다.');
  return { mode: input.mode === 'or' ? 'or' : 'and', items: items.map(item => object(item).items ? cleanCondition(item, depth + 1) : cleanItem(item)) };
}
// The node names a condition reads, to check they exist.
export const conditionNodes = condition => condition.items.flatMap(item => item.items ? conditionNodes(item) : item.node ? [item.node] : []);

// Text read as JSON: the whole text, else the last fenced block (```json ... ```) that parses. An AI step's answer is prose with its data in such a block.
export function parseJsonText(text) {
  const source = String(text ?? '').trim();
  try { return { value: JSON.parse(source) }; } catch { /* not JSON as a whole */ }
  let found = null;
  for (const match of source.matchAll(/```[A-Za-z]*[ \t]*\r?\n([\s\S]*?)```/g)) { try { found = { value: JSON.parse(match[1].trim()) }; } catch { /* not JSON */ } }
  return found;
}
// The value at `at` (a.b[0].c; `[*]` takes every element of an array, giving a list), or undefined. Only a value's own keys are followed:
// `__proto__`, `constructor` and the like answer undefined.
export function jsonAt(text, at) {
  const parsed = parseJsonText(text);
  if (!parsed) return undefined;
  const walk = (value, parts) => {
    if (!parts.length) return value;
    const [part, ...rest] = parts;
    if (part === '*') {
      if (!Array.isArray(value)) return undefined;
      return value.flatMap(item => { const found = walk(item, rest); return found === undefined ? [] : rest.includes('*') && Array.isArray(found) ? found : [found]; });
    }
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined;
    return walk(Reflect.get(value, part), rest);
  };
  return walk(parsed.value, at.replace(/\[(\d+|\*)\]/g, '.$1').split('.').filter(Boolean));
}
const portOpen = (host, port, ms = 800) => new Promise(resolve => {
  const socket = net.connect({ host, port });
  const done = value => { socket.destroy(); resolve(value); };
  socket.setTimeout(ms, () => done(false)); socket.once('connect', () => done(true)); socket.once('error', () => done(false));
});

function compare(actual, op, expected) {
  const text = actual === undefined || actual === null ? '' : typeof actual === 'string' ? actual : JSON.stringify(actual);
  const a = Number(text), b = Number(expected), numbers = text.trim() !== '' && String(expected).trim() !== '' && Number.isFinite(a) && Number.isFinite(b);
  switch (op) {
    case 'eq': return numbers ? a === b : text.trim() === String(expected).trim();
    case 'ne': return numbers ? a !== b : text.trim() !== String(expected).trim();
    case 'contains': return text.includes(String(expected));
    case 'regex': return userRegex(expected)?.test(text) ?? false;
    case 'in': return String(expected).split(',').map(item => item.trim()).includes(text.trim());
    case 'gt': return numbers ? a > b : text > String(expected);
    case 'gte': return numbers ? a >= b : text >= String(expected);
    case 'lt': return numbers ? a < b : text < String(expected);
    case 'lte': return numbers ? a <= b : text <= String(expected);
    default: return false;
  }
}

// `context`: { nodes: { name: { status, exit, output, answer } }, vars, state (kept between runs), now(), zone, procOn(nodeName), text(template) }.
export async function evaluate(condition, context) {
  const results = [];
  for (const item of condition.items) {
    const value = item.items ? await evaluate(item, context) : await evaluateItem(item, context);
    if (condition.mode === 'or' && value) return true;
    if (condition.mode === 'and' && !value) return false;
    results.push(value);
  }
  return condition.mode === 'and' ? true : results.length === 0;
}
async function evaluateItem(item, context) {
  const step = item.node && !YES_NO.includes(item.subject) ? context.nodes?.[item.node] : undefined;
  if (YES_NO.includes(item.subject)) {
    const yes = item.subject === 'proc.on' ? Boolean(context.procOn?.(item.node))
      : item.subject === 'port.open' ? await portOpen(item.host, item.port)
      : await fs.access(item.file).then(() => true, () => false);
    return item.op === 'true' ? yes : !yes;
  }
  const wall = item.subject === 'time' || item.subject === 'weekday' ? wallOf(context.now(), context.zone) : null;
  const actual = item.subject === 'node.status' ? step?.status ?? 'none'
    : item.subject === 'node.exit' ? step?.exit ?? ''
    : item.subject === 'node.output' ? step?.output ?? ''
    : item.subject === 'node.answer' ? step?.answer ?? ''
    : item.subject === 'node.json' ? jsonAt(step?.output, item.path)
    : item.subject === 'text' ? context.text?.(item.text) ?? item.text
    : item.subject === 'var' ? (item.var.startsWith('state.') ? (Object.hasOwn(context.state ?? {}, item.var.slice(6)) ? context.state[item.var.slice(6)] : '') : context.vars[item.var]) ?? ''
    : item.subject === 'time' ? `${String(wall.hour).padStart(2, '0')}:${String(wall.minute).padStart(2, '0')}`
    : String(wall.weekday);
  return compare(actual, item.op, item.value);
}
