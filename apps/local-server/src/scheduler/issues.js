// Issue DBs (docs/SCHEDULER.md "이슈 DB"): any number of databases of issues, made by a person or an agent (never by a node). A board and a list are
// only ways to look at one (its views). Workflows read and write the issues with issue nodes, and an issue event may start a workflow.
//
// On disk, under <scheduler>/db/<dbId>/: db.json (its statuses, fields, views, linked workflows) and issues.json. A deleted DB is moved to db-trash/.
//
// Two kinds of DB (`kind`, fixed when it is made):
//   issue       the work of a person: statuses, priority, due date, next step, sources, questions, drafts, the AI's result, and the person's fields
//   collection  a table of records shaped only by its own fields (and a title, a key and a body): no status, no questions, no drafts. A plugin page
//               or a workflow keeps whatever it needs in it.
//
// Who changed what matters here:
//   - A person's status change is a "move" kept on the issue until an AI acknowledges it (ack). Every AI node of a workflow that uses the DB is told
//     of the moves not acknowledged yet, and an AI (an agent's tool or a workflow node) may not change the status of such an issue until it does.
//   - What a workflow changes does not start that same workflow again (no loop), and one issue runs one workflow at a time (executor.js).
//   - Only a person answers an issue's question and gives an AI leave to write to Jira (allowAi).
import { DEVICE } from '../device-role.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fault } from '../files.js';
import { josa } from './josa.js';
import { substitute } from './template.js';
import { workflowDbs } from './model.js';
import { collectArtifacts } from './artifacts.js';

export const PRIORITIES = [
  { id: 'none', name: '없음', rank: 0 }, { id: 'low', name: '낮음', rank: 1 }, { id: 'normal', name: '보통', rank: 2 }, { id: 'high', name: '높음', rank: 3 }, { id: 'urgent', name: '긴급', rank: 4 }
];
export const SOURCE_TYPES = ['mail', 'teams', 'jira', 'confluence', 'calendar', 'link'];
export const FIELD_TYPES = ['text', 'number', 'date', 'select', 'multi', 'link', 'bool', 'json'];
export const DB_KINDS = ['issue', 'collection'];
export const VIEW_KINDS = ['list', 'board'];
export const DUE_FILTERS = ['overdue', 'today', 'week', 'none'];
export const ISSUE_LIMITS = { dbs: 50, issues: 5000, statuses: 20, fields: 30, views: 20, workflows: 10, history: 200, moves: 50, tells: 10, sources: 20, options: 6, artifacts: 60, folders: 5, todo: 5, actions: 6, blanks: 5, title: 500, body: 50_000, next: 500, note: 4000, question: 2000 };
const ID = /^[A-Za-z0-9-]{8,64}$/, KEY_ID = /^[A-Za-z0-9_-]{1,40}$/;
const SORTS = ['updatedAt', 'createdAt', 'due', 'priority', 'title', 'status', 'key'];
// What only an issue DB has: a collection refuses these parts of an issue, and the requests and nodes that work on them.
const ISSUE_ONLY_PARTS = ['status', 'priority', 'due', 'next', 'sources', 'statusConfirmation', 'allowAi'];
const JSON_MAX = 20_000;

// What a new DB starts from. 내 일감: the person's own work in eight steps; its turn (mine) is 해야 하는 일, 조치 필요, 확인 필요.
export const TEMPLATES = {
  blank: {
    name: '빈 DB',
    statuses: [{ id: 'todo', name: '할 일', color: 'blue', mine: true }, { id: 'doing', name: '진행 중', color: 'violet' }, { id: 'done', name: '완료', color: 'gray', done: true }],
    views: [{ id: 'list', name: '목록', kind: 'list', group: 'status' }, { id: 'board', name: '보드', kind: 'board', group: 'status' }]
  },
  mine: {
    name: '내 일감',
    statuses: [
      { id: 'unknown', name: '아직 모름', color: 'gray' }, { id: 'soon', name: '곧 하게 됨', color: 'teal' }, { id: 'todo', name: '해야 하는 일', color: 'blue', mine: true },
      { id: 'doing', name: '진행 중', color: 'violet' }, { id: 'waiting', name: '확인 중', color: 'amber' }, { id: 'fix', name: '조치 필요', color: 'red', mine: true },
      { id: 'check', name: '확인 필요', color: 'orange', mine: true }, { id: 'done', name: '완료', color: 'green', done: true }
    ],
    // An open question shows the issue under 확인 필요; a draft run (sent) moves it to 확인 중.
    askStatus: 'check', sentStatus: 'waiting',
    views: [{ id: 'list', name: '목록', kind: 'list', group: 'status' }, { id: 'board', name: '보드', kind: 'board', group: 'status' }]
  },
  table: { name: '표', kind: 'collection', statuses: [], views: [{ id: 'list', name: '목록', kind: 'list', group: '' }] }
};
export const COLORS = ['gray', 'blue', 'teal', 'green', 'amber', 'orange', 'red', 'violet', 'pink'];

const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const bad = message => fault('INVALID_INPUT', message);
const line = (value, max) => String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
const clip = (value, max) => String(value ?? '').slice(0, max);
const localDay = (at = Date.now()) => new Date(at).toLocaleDateString('sv');
const priorityOf = value => PRIORITIES.find(item => item.id === value || item.name === value);
const byName = (by, names = {}) => by === 'user' ? '나' : by === 'agent' ? 'AI 에이전트' : by?.startsWith('workflow:') ? names[by.slice(9)] ?? '워크플로' : by === 'ade' ? 'ADE' : by?.startsWith('plugin:') ? `나 (${by.slice(7)})` : '플러그인';
const isAi = by => by === 'agent' || String(by).startsWith('workflow:');
// The person: in a window or on a phone (user), or through a plugin's page (plugin:<id>, API v6) that works on what its plugin.json declares.
export const isPerson = by => by === 'user' || String(by).startsWith('plugin:');
const CONFIRMATION_GUIDE = '상태를 판단하기 전 sched_issue_get의 userConfirmations, history, moves를 읽으세요. protected가 true인 사용자 확인 상태는 조사에서 근거를 찾지 못해도 유지하세요. 이를 뒤집을 새 근거가 있을 때만 sched_issue_ask의 statusChange에 목표 상태(to)와 새 근거(evidence)를 넣으세요. 이미 열린 질문은 다시 만들지 말고, 메일이나 초안으로 재확인하지 마세요.';

function chatConfirmation(input) {
  const { reason, chatId, confirmedAt } = object(input);
  if (typeof reason !== 'string' || !reason.trim() || typeof chatId !== 'string' || !ID.test(chatId)) throw bad('statusConfirmation에는 실제 사용자 확인 사유(reason)와 채팅 ID(chatId)가 필요합니다.');
  if (confirmedAt !== undefined && (typeof confirmedAt !== 'string' || !Number.isFinite(Date.parse(confirmedAt)))) throw bad('confirmedAt은 ISO 날짜·시각이어야 합니다.');
  return { source: 'user-confirmed-in-chat', reason: line(reason, ISSUE_LIMITS.note), chatId, ...(confirmedAt !== undefined && { confirmedAt: new Date(confirmedAt).toISOString() }) };
}

function userConfirmations(issue) {
  const active = issue.statusConfirmation;
  const recent = issue.history.filter(item => item.confirmation && item.confirmation.id !== active?.id).slice(-5).reverse()
    .map(item => ({ ...item.confirmation, protected: false }));
  return active ? [{ ...active, protected: true }, ...recent.slice(0, 4)] : recent;
}

// ---- what is saved, checked ----
function cleanStatus(input, index) {
  const value = object(input);
  if (!KEY_ID.test(value.id ?? '')) throw bad(`상태 ${index + 1}: id는 영문, 숫자, _, - 40자까지입니다.`);
  const name = line(value.name, 30);
  if (!name) throw bad(`상태 ${index + 1}: 이름을 입력하세요.`);
  return { id: value.id, name, color: COLORS.includes(value.color) ? value.color : 'gray', ...(value.mine === true && { mine: true }), ...(value.done === true && { done: true }) };
}
function cleanField(input, index) {
  const value = object(input);
  if (!KEY_ID.test(value.id ?? '')) throw bad(`필드 ${index + 1}: id는 영문, 숫자, _, - 40자까지입니다.`);
  if (['title', 'body', 'status', 'priority', 'due', 'next', 'key', ...SORTS].includes(value.id)) throw bad(`필드 id "${value.id}"는 기본 필드 이름이라 쓸 수 없습니다.`);
  const name = line(value.name, 40);
  if (!name) throw bad(`필드 ${index + 1}: 이름을 입력하세요.`);
  if (!FIELD_TYPES.includes(value.type)) throw bad(`필드 "${name}": 종류는 ${FIELD_TYPES.join(', ')} 중 하나입니다.`);
  const options = ['select', 'multi'].includes(value.type) ? [...new Set((Array.isArray(value.options) ? value.options : []).map(item => line(item, 40)).filter(Boolean))].slice(0, 50) : undefined;
  if (options && !options.length) throw bad(`필드 "${name}": 고를 값을 하나 이상 넣으세요.`);
  return { id: value.id, name, type: value.type, ...(options && { options }) };
}
// A view's filter: every part optional. `fields`: { fieldId: value } (a multi field matches when it holds the value).
export function cleanFilter(input) {
  const value = object(input), list = (items, ok) => (Array.isArray(items) ? items : []).filter(ok).slice(0, 20);
  const fields = Object.fromEntries(Object.entries(object(value.fields)).filter(([key]) => KEY_ID.test(key)).slice(0, 10).map(([key, item]) => [key, line(item, 200)]));
  return {
    ...(list(value.status, item => KEY_ID.test(item)).length && { status: list(value.status, item => KEY_ID.test(item)) }),
    ...(typeof value.mine === 'boolean' && { mine: value.mine }),
    ...(typeof value.open === 'boolean' && { open: value.open }),
    ...(list(value.priority, item => priorityOf(item)).length && { priority: list(value.priority, item => priorityOf(item)).map(item => priorityOf(item).id) }),
    ...(DUE_FILTERS.includes(value.due) && { due: value.due }),
    ...(list(value.source, item => SOURCE_TYPES.includes(item)).length && { source: list(value.source, item => SOURCE_TYPES.includes(item)) }),
    ...(typeof value.failed === 'boolean' && { failed: value.failed }),
    ...(typeof value.asked === 'boolean' && { asked: value.asked }),
    ...(typeof value.moved === 'boolean' && { moved: value.moved }),
    ...(Object.keys(fields).length && { fields })
  };
}
export const cleanSort = input => { const value = object(input); return { field: line(value.field, 40) || 'updatedAt', dir: value.dir === 'asc' ? 'asc' : 'desc' }; };
function cleanView(input, index, newId, kind = 'issue') {
  const value = object(input);
  const name = line(value.name, 30);
  if (!name) throw bad(`보기 ${index + 1}: 이름을 입력하세요.`);
  const view = { id: KEY_ID.test(value.id ?? '') ? value.id : newId().slice(0, 12), name, kind: VIEW_KINDS.includes(value.kind) ? value.kind : 'list', filter: cleanFilter(value.filter), search: line(value.search, 200), sort: cleanSort(value.sort), group: KEY_ID.test(value.group ?? '') || value.group === 'priority' || value.group === 'status' ? value.group : value.kind === 'board' ? 'status' : '' };
  // A collection has no status or priority to group or filter by: such parts of a view are dropped.
  if (kind === 'collection') {
    if (view.group === 'status' || view.group === 'priority') view.group = '';
    const { status: _s, mine: _m, open: _o, priority: _p, due: _d, source: _so, asked: _a, moved: _mv, ...filter } = view.filter;
    view.filter = filter;
    if (['status', 'priority', 'due'].includes(view.sort.field)) view.sort = { field: 'updatedAt', dir: view.sort.dir };
  }
  return view;
}
export function cleanDb(input, { previous = null, newId = randomUUID, now = Date.now(), workflowIds = null } = {}) {
  const value = object(input);
  const name = line(value.name, 40);
  if (!name) throw bad('DB 이름을 입력하세요.');
  // The kind is the one it was made with: a change never turns an issue DB into a collection or back.
  const kind = previous?.kind ?? (previous ? 'issue' : value.kind ?? 'issue');
  if (!DB_KINDS.includes(kind)) throw bad(`DB 종류는 ${DB_KINDS.join(', ')} 중 하나입니다.`);
  const collection = kind === 'collection';
  const statuses = collection ? [] : (Array.isArray(value.statuses) ? value.statuses : []).map(cleanStatus);
  if (!collection && !statuses.length) throw bad('상태가 하나 이상 있어야 합니다.');
  if (statuses.length > ISSUE_LIMITS.statuses) throw bad(`상태는 ${ISSUE_LIMITS.statuses}개까지입니다.`);
  if (new Set(statuses.map(item => item.id)).size !== statuses.length) throw bad('상태 id가 겹칩니다.');
  const fields = (Array.isArray(value.fields) ? value.fields : []).map(cleanField);
  if (fields.length > ISSUE_LIMITS.fields) throw bad(`필드는 ${ISSUE_LIMITS.fields}개까지입니다.`);
  if (new Set(fields.map(item => item.id)).size !== fields.length) throw bad('필드 id가 겹칩니다.');
  const views = (Array.isArray(value.views) ? value.views : []).map((item, index) => cleanView(item, index, newId, kind)).slice(0, ISSUE_LIMITS.views);
  if (!views.length) views.push(cleanView({ id: 'list', name: '목록', kind: 'list', group: collection ? '' : 'status' }, 0, newId, kind));
  const ids = new Set(statuses.map(item => item.id));
  const statusRef = (key, name) => { if (value[key] === undefined || value[key] === null || value[key] === '') return {}; if (!ids.has(value[key])) throw bad(`${name}에 없는 상태 "${line(value[key], 40)}"를 골랐습니다.`); return { [key]: value[key] }; };
  const workflows = (Array.isArray(value.workflows) ? value.workflows : []).map(object).filter(item => ID.test(item.id ?? '')).slice(0, ISSUE_LIMITS.workflows)
    .map(item => { if (workflowIds && !workflowIds.has(item.id)) throw bad('연결할 워크플로를 찾을 수 없습니다.'); return { id: item.id, label: line(item.label, 30) }; });
  // Where the work of an issue lives on disk: a path whose last part may have * and ${key} (그 이슈의 키), e.g. ~/작업/*-${key}. Matching folders are linked.
  const folders = collection ? [] : [...new Set((Array.isArray(value.folders) ? value.folders : typeof value.folders === 'string' ? value.folders.split('\n') : []).map(item => line(item, 500)).filter(Boolean))].slice(0, ISSUE_LIMITS.folders);
  return {
    id: previous?.id ?? (ID.test(value.id ?? '') ? value.id : newId()), kind, name, icon: line(value.icon, 8), description: clip(value.description, 2000),
    statuses, fields, views, workflows, ...(folders.length && { folders }), ...(!collection && { ...statusRef('askStatus', '질문 상태'), ...statusRef('sentStatus', '보낸 뒤 상태') }),
    order: Number.isFinite(value.order) ? value.order : previous?.order ?? now, createdBy: previous?.createdBy ?? (value.createdBy === 'agent' ? 'agent' : 'user'), createdAt: previous?.createdAt ?? now, updatedAt: now
  };
}
function cleanSources(input) {
  if (!Array.isArray(input)) throw bad('출처는 목록이어야 합니다([{ "type": "mail", "label": "...", "url": "https://..." }]).');
  return input.slice(0, ISSUE_LIMITS.sources).map(object).map(item => {
    const url = typeof item.url === 'string' && /^(https?:|mailto:|msteams:|outlook:)/i.test(item.url.trim()) ? item.url.trim().slice(0, 2000) : undefined;
    return { type: SOURCE_TYPES.includes(item.type) ? item.type : 'link', label: line(item.label, 200) || line(url, 200) || '출처', ...(url && { url }), ...(item.ref && { ref: line(item.ref, 300) }) };
  });
}
function cleanDue(value) {
  if (value === null || value === '') return null;
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?$/.test(text) || Number.isNaN(Date.parse(text.replace(' ', 'T')))) throw bad(`기한 "${line(text, 40)}"을 읽을 수 없습니다. YYYY-MM-DD 또는 YYYY-MM-DDTHH:mm로 쓰세요.`);
  return text.replace(' ', 'T');
}
function cleanFieldValue(field, value) {
  if (value === null || value === undefined || value === '') return undefined;
  switch (field.type) {
    case 'number': { const number = Number(value); if (!Number.isFinite(number)) throw bad(`필드 "${field.name}"는 숫자입니다.`); return number; }
    case 'date': return cleanDue(value);
    case 'select': { const text = line(value, 40); if (!field.options.includes(text)) throw bad(`필드 "${field.name}"의 값은 ${field.options.join(', ')} 중 하나입니다.`); return text; }
    case 'multi': {
      const items = (Array.isArray(value) ? value : String(value).split(',')).map(item => line(item, 40)).filter(Boolean);
      const wrong = items.find(item => !field.options.includes(item));
      if (wrong) throw bad(`필드 "${field.name}"에 없는 값 "${wrong}"입니다.`);
      return [...new Set(items)];
    }
    case 'link': { const text = String(value).trim(); if (!/^https?:\/\//i.test(text)) throw bad(`필드 "${field.name}"는 http(s) 링크입니다.`); return text.slice(0, 2000); }
    case 'bool': {
      if (typeof value === 'boolean') return value;
      const text = String(value).trim().toLowerCase();
      if (['true', '1', 'yes', 'y', '예', '참'].includes(text)) return true;
      if (['false', '0', 'no', 'n', '아니오', '거짓'].includes(text)) return false;
      throw bad(`필드 "${field.name}"는 참/거짓(true, false)입니다.`);
    }
    case 'json': {
      // A text is read as JSON when it is JSON (a workflow's ${...} gives text), and kept as a string otherwise.
      let parsed = value;
      if (typeof value === 'string') { try { parsed = JSON.parse(value); } catch { parsed = value; } }
      const text = JSON.stringify(parsed);
      if (text === undefined) throw bad(`필드 "${field.name}"에 JSON으로 쓸 수 없는 값입니다.`);
      if (text.length > JSON_MAX) throw bad(`필드 "${field.name}"는 ${JSON_MAX / 1000}KB까지입니다.`);
      return JSON.parse(text);
    }
    default: return clip(value, 5000);
  }
}

// An AI's result on an issue (sched_issue_result): what the person reads first. `todo`: what is left for them, `done`: what the AI did, `actions`: the
// buttons of the moment, `blanks`: the decisions only the person can make, each a question the drafts wait on ({{빈칸:id}} in a draft's text).
export const ACTION_KINDS = ['open', 'draft', 'ask', 'status', 'run'];
export const BLANK_MARK = /\{\{빈칸:([A-Za-z0-9_-]{1,40})\}\}/g;
export function cleanResult(input) {
  const value = object(input), list = (items, max, size) => (Array.isArray(items) ? items : []).map(item => line(item, size)).filter(Boolean).slice(0, max);
  const summary = line(value.summary, 200);
  if (!summary) throw bad('결론(summary)을 한 문장으로 쓰세요.');
  const actions = (Array.isArray(value.actions) ? value.actions : []).map(object).filter(item => ACTION_KINDS.includes(item.kind)).slice(0, ISSUE_LIMITS.actions).map(item => {
    const label = line(item.label, 40);
    if (!label) throw bad('버튼마다 이름(label)이 필요합니다.');
    switch (item.kind) {
      case 'open': { const url = String(item.url ?? '').trim(); if (!/^(https?:|mailto:|msteams:|outlook:)/i.test(url)) throw bad(`버튼 "${label}": 열 주소(url)는 http(s) 링크입니다.`); return { kind: 'open', label, url: url.slice(0, 2000) }; }
      case 'draft': return { kind: 'draft', label, draft: line(item.draft, 64) };
      case 'ask': { const text = clip(String(item.text ?? '').trim(), 2000); if (!text) throw bad(`버튼 "${label}": AI에게 보낼 말(text)이 필요합니다.`); return { kind: 'ask', label, text }; }
      case 'status': return { kind: 'status', label, to: line(item.to, 40) };
      default: return { kind: 'run', label, workflow: line(item.workflow, 64), ...(item.note && { note: line(item.note, 500) }) };
    }
  });
  const blanks = (Array.isArray(value.blanks) ? value.blanks : []).map(object).slice(0, ISSUE_LIMITS.blanks).map((item, index) => {
    if (!KEY_ID.test(item.id ?? '')) throw bad(`빈칸 ${index + 1}: id는 영문, 숫자, _, - 40자까지입니다(초안에는 {{빈칸:id}}로 씁니다).`);
    const question = line(item.question, 200);
    if (!question) throw bad(`빈칸 "${item.id}": 묻는 말(question)이 필요합니다.`);
    return { id: item.id, question, ...(list(item.options, 4, 60).length && { options: list(item.options, 4, 60) }), ...(line(item.suggest, 200) && { suggest: line(item.suggest, 200) }), ...(line(item.why, 200) && { why: line(item.why, 200) }) };
  });
  return { summary, todo: list(value.todo, ISSUE_LIMITS.todo, 200), done: list(value.done, ISSUE_LIMITS.todo, 200), actions, blanks };
}
// Local paths a text names (~/…, /Users/…, /home/…), for "link this to the issue" suggestions.
// A Korean particle written right after a path (~/a.zip에, ~/작업/폴더로) is tried both with and without it: the one that exists wins.
export const pathsIn = text => [...new Set([...String(text ?? '').matchAll(/(?:^|[\s(`'"“‘:])((?:~|\/Users\/[^/\s]+|\/home\/[^/\s]+)\/[^\s`'"”’<>()\[\]]+)/g)]
  .flatMap(match => { const value = match[1].replace(/[.,;:]+$/, ''), bare = value.replace(/[가-힣]{1,3}$/, ''); return bare !== value && !bare.endsWith('/') ? [value, bare] : [value]; }))].slice(0, 40);

// ---- reading issues: the filter, search and sort a view, an issue node and an agent's find share ----
export function matches(db, issue, { filter = {}, search = '', today = localDay() } = {}) {
  const status = db.statuses.find(item => item.id === issue.status);
  if (filter.status && !filter.status.includes(issue.status)) return false;
  if (filter.mine !== undefined && Boolean(status?.mine) !== filter.mine) return false;
  if (filter.open !== undefined && !status?.done !== filter.open) return false;
  if (filter.priority && !filter.priority.includes(issue.priority)) return false;
  if (filter.due) {
    const day = issue.due?.slice(0, 10);
    if (filter.due === 'none' ? day : !day) return false;
    if (filter.due === 'overdue' && !(day < today && !status?.done)) return false;
    if (filter.due === 'today' && day !== today) return false;
    if (filter.due === 'week' && !(day >= today && day <= localDay(Date.parse(today) + 6 * 86_400_000))) return false;
  }
  if (filter.source && !issue.sources.some(item => filter.source.includes(item.type))) return false;
  if (filter.failed !== undefined && Boolean(issue.failed) !== filter.failed) return false;
  if (filter.asked !== undefined && Boolean(issue.ask) !== filter.asked) return false;
  if (filter.moved !== undefined && issue.moves.some(item => !item.acked) !== filter.moved) return false;
  for (const [key, want] of Object.entries(filter.fields ?? {})) {
    const have = issue.fields[key];
    if (Array.isArray(have) ? !have.includes(want) : String(have ?? '') !== want) return false;
  }
  const words = String(search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) { const hay = `${issue.key ?? ''} ${issue.title} ${issue.body} ${issue.next ?? ''}`.toLowerCase(); if (!words.every(word => hay.includes(word))) return false; }
  return true;
}
export function sortIssues(db, list, sort = { field: 'updatedAt', dir: 'desc' }) {
  const order = new Map(db.statuses.map((item, index) => [item.id, index])), sign = sort.dir === 'asc' ? 1 : -1;
  const valueOf = issue => {
    switch (sort.field) {
      case 'priority': return priorityOf(issue.priority)?.rank ?? 0;
      case 'status': return order.get(issue.status) ?? 99;
      case 'due': return issue.due ?? (sort.dir === 'asc' ? '￿' : '');
      case 'title': return issue.title.toLowerCase();
      case 'key': return issue.key ?? '';
      case 'createdAt': case 'updatedAt': return issue[sort.field];
      default: { const have = issue.fields[sort.field]; return Array.isArray(have) ? have.join(',') : have ?? ''; }
    }
  };
  return [...list].sort((a, b) => { const x = valueOf(a), y = valueOf(b); return x < y ? -sign : x > y ? sign : b.updatedAt - a.updatedAt; });
}

// What every AI that works on an issue is told (promptExtra): how its result reaches the person in a form they can act on at once.
export const RESULT_GUIDE = [
  '[이슈에 결과 남기는 법]',
  '- 본문은 요청한 일과 완료 조건 중심으로 유지합니다. sources에는 확인한 Jira 티켓이나 메일 원문의 정확한 URL(webLink), ref에는 Jira 키나 원본 메일 ID를 남기세요. 주소를 추측하지 마세요.',
  '- 산출물은 폴더만 남기지 말고 검토할 이미지, HTML, 제출 파일도 sched_issue_attach로 연결하세요. Jira 댓글이나 새 티켓은 대상과 내용을 갖춘 sched_issue_draft로 제안하고 actions에 draft를 연결하세요.',
  '- 메일 초안: sched_issue_draft(channel mail, target {"replyTo": "<원본 메일 id>"} 또는 새 메일이면 to·subject)로 남기면 ADE가 Outlook 임시 보관함에 넣고 이슈 카드와 이어 줍니다. Graph로 임시 보관함에 직접 만들지 마세요. 이미 직접 만든 임시 보관함 초안은 target {"messageId": "<그 초안 id>"}로 등록하세요.',
  '- 빈칸을 남기기 전에 스스로 찾으세요(메일·채팅 원문, 일정, Figma, Jira, 작업 폴더). 그래도 사용자만 정할 수 있는 결정만 빈칸으로 둡니다(최대 3개). 초안 본문에는 [확인 필요] 대신 {{빈칸:id}}를 쓰고, 같은 질문은 모든 초안에서 같은 id를 씁니다.',
  '- 마지막에 sched_issue_result를 한 번 부르세요: summary(지금 사용자가 할 일을 한 문장), todo(사용자가 할 일, 최대 3개), done(AI가 한 일), blanks(빈칸마다 question, 고를 수 있으면 options, 제안 suggest와 이유 why), actions(지금 누를 버튼: open은 열 주소, ask는 AI에게 이어서 시킬 말, status는 옮길 상태).',
  '- 같은 대화로 이어 받은 요청("다시 써 줘" 같은 것)으로 초안이나 상황이 바뀌면 sched_issue_result를 다시 불러 결과를 지금 상태로 바꾸세요. 사용자가 정했거나 초안에 이미 넣은 빈칸은 blanks에서 뺍니다.',
  '- blanks의 options에는 고를 값만 넣습니다("직접 입력" 같은 선택지는 넣지 마세요. 입력칸은 화면에 따로 있습니다).',
  '- 만든 파일(zip, HTML, 문서, 이미지)은 답에 `ADE_ARTIFACT: <절대 경로>` 줄로 적고(만든 파일이 없으면 이 줄을 쓰지 않습니다), 예전에 만든 관련 파일이나 작업 폴더는 sched_issue_attach로 이슈에 연결하세요.',
  '- sched_issue_note는 짧은 경위 한두 줄에만 씁니다. 긴 분석을 노트에 늘어놓지 마세요.'
].join('\n');

// ---- the module ----
export function createIssues({ root, store, executor = null, host = {}, now = Date.now, newId = randomUUID, home = os.homedir() }) {
  const base = path.join(root, 'db');
  const cache = new Map(); // dbId -> { db, issues }
  let loaded = null, queue = Promise.resolve();
  const serial = task => { const next = queue.then(task, task); queue = next.catch(() => {}); return next; };
  const save = async (target, value) => {
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const tmp = `${target}.${randomUUID()}.tmp`;
    try { await fs.writeFile(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, target); }
    finally { await fs.unlink(tmp).catch(() => {}); }
  };
  const readJson = async (target, fallback) => { try { return JSON.parse(await fs.readFile(target, 'utf8')); } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return fallback; throw error; } };
  const load = () => loaded ??= (async () => {
    await store.ready?.();
    const names = await fs.readdir(base).catch(() => []);
    for (const name of names) {
      if (!ID.test(name)) continue;
      const saved = await readJson(path.join(base, name, 'db.json'), null);
      if (!saved) continue;
      try { const db = cleanDb(saved, { previous: saved, now: saved.updatedAt }); cache.set(db.id, { db, issues: (await readJson(path.join(base, name, 'issues.json'), [])).filter(item => item && ID.test(item.id ?? '')) }); }
      catch (error) { console.warn(`[scheduler] 이슈 DB ${name}을 읽지 못했습니다: ${error.message}`); }
    }
  })();
  const needDb = async dbId => { await load(); const held = cache.get(dbId); if (!held) throw fault('NOT_FOUND', '이슈 DB를 찾을 수 없습니다.', 404); return held; };
  const needIssue = (held, issueId) => { const issue = held.issues.find(item => item.id === issueId); if (!issue) throw fault('NOT_FOUND', '이슈를 찾을 수 없습니다.', 404); return issue; };
  const saveDb = held => save(path.join(base, held.db.id, 'db.json'), held.db);
  const saveIssues = held => save(path.join(base, held.db.id, 'issues.json'), held.issues);
  const workflowNames = async () => Object.fromEntries((await store.list()).map(item => [item.id, item.name]));

  const statusOf = (db, value) => {
    const text = String(value ?? '').trim();
    const found = db.statuses.find(item => item.id === text) ?? db.statuses.find(item => item.name === text) ?? db.statuses.find(item => item.name.toLowerCase() === text.toLowerCase());
    if (!found) throw bad(`상태 "${line(text, 40)}"${josa(line(text, 40), '은/는')} 이 DB에 없습니다. 상태: ${db.statuses.map(item => `${item.name}(${item.id})`).join(', ')}`);
    return found.id;
  };
  // A part of the work only an issue DB has (a question, a draft, the AI's result, Jira leave): a collection refuses it.
  const issueOnly = (db, what) => { if (db.kind === 'collection') throw fault('DB_KIND', `${what}${josa(what, '은/는')} 이슈 DB에서만 쓸 수 있습니다. "${db.name}"은 표(collection)입니다.`, 409); };
  const historyAdd = (issue, entry) => { issue.history.push({ at: now(), ...entry }); if (issue.history.length > ISSUE_LIMITS.history) issue.history.splice(0, issue.history.length - ISSUE_LIMITS.history); };
  const confirmStatus = (issue, status, by, evidence, from = issue.status) => {
    const confirmation = { ...evidence, id: newId().slice(0, 12), at: now(), status };
    issue.statusConfirmation = confirmation;
    historyAdd(issue, { by, kind: 'status', from, to: status, confirmation });
  };

  // What the window and an agent read of an issue in a list (the whole issue with its body and history comes from sched/issue/get).
  const brief = (db, issue) => {
    // A record keeps an issue's shape (empty status, no sources, no drafts) so every list that reads issues reads it too.
    if (db.kind === 'collection') return { id: issue.id, db: db.id, kind: 'collection', ...(issue.key && { key: issue.key }), title: issue.title, status: '', statusName: '', priority: 'none', sources: [], fields: issue.fields, ...(issue.failed && { failed: issue.failed }), drafts: 0, createdAt: issue.createdAt, updatedAt: issue.updatedAt };
    const status = db.statuses.find(item => item.id === issue.status);
    return {
      id: issue.id, db: db.id, ...(issue.key && { key: issue.key }), title: issue.title, status: issue.status, statusName: status?.name ?? issue.status, priority: issue.priority,
      ...(issue.due && { due: issue.due }), ...(issue.next && { next: issue.next }), sources: issue.sources, fields: issue.fields,
      ...(issue.ask && { ask: { text: issue.ask.text } }), ...(issue.failed && { failed: issue.failed }), ...(issue.moves.some(item => !item.acked) && { moved: true }),
      ...(issue.statusConfirmation && { userConfirmations: [{ ...issue.statusConfirmation, protected: true }] }),
      drafts: issue.drafts?.length ?? 0, ...(issue.allowAi && { allowAi: true }), createdAt: issue.createdAt, updatedAt: issue.updatedAt
    };
  };
  // The brief a list or the home shows: with the runs working on the issue right now, so a row can say the AI is at it.
  const shown = (db, issue) => { const working = executor?.runsOfIssue?.(db.id, issue.id) ?? []; return working.length ? { ...brief(db, issue), working } : brief(db, issue); };
  // An issue as ${issue.*} reads it in a workflow.
  const contextOf = (db, issue) => ({ ...brief(db, issue), body: issue.body, dbName: db.name, url: issue.sources.find(item => item.url)?.url ?? '', ...(issue.ask && { ask: issue.ask }), allowAi: Boolean(issue.allowAi) });

  // Starts what listens for this event (a workflow's triggers.issue), except a workflow that made the change itself.
  async function fire(db, issue, events, by) {
    if (!executor || !events.length) return;
    for (const workflow of await store.list()) {
      if (by === `workflow:${workflow.id}`) continue;
      const hit = events.find(event => (workflow.triggers?.issue ?? []).some(trigger => trigger.db === db.id && trigger.on === event.on && (!trigger.status || trigger.status === event.status)));
      if (hit) await executor.start(workflow.id, { trigger: 'event', note: hit.note, issue: { db: db.id, id: issue.id } }).catch(error => console.warn(`[scheduler] 이슈 이벤트로 ${workflow.name}을 시작하지 못했습니다: ${error.message}`));
    }
  }
  const later = (db, issue, events, by) => setImmediate(() => { void fire(db, issue, events, by); });
  const announce = (dbId, issueId) => host.changed?.({ db: dbId, ...(issueId && { issueId }) });

  // Saves an issue: a new one (no id, or a key nobody has), or a change to one. `by`: user | agent | workflow:<id>. A person's status change is a move.
  async function saveIssue(dbId, input, { by = 'user', match = 'id', creator, manualOnly = false } = {}) {
    const result = await serial(async () => {
      const stored = await needDb(dbId), db = stored.db, value = object(input);
      const collection = db.kind === 'collection';
      if (collection) { const wrong = ISSUE_ONLY_PARTS.find(key => value[key] !== undefined && value[key] !== null && value[key] !== ''); if (wrong) issueOnly(db, `이슈의 ${wrong}`); }
      const held = { db, issues: [...stored.issues] };
      let issue = match === 'new' ? null : typeof value.id === 'string' && value.id ? needIssue(held, value.id) : null;
      if (!issue && match !== 'new' && value.key) issue = held.issues.find(item => item.key === line(value.key, 300)) ?? null;
      const events = [], made = !issue;
      const evidence = value.statusConfirmation === undefined ? null : chatConfirmation(value.statusConfirmation);
      const status = value.status !== undefined && value.status !== null && value.status !== '' ? statusOf(db, value.status) : undefined;
      if (evidence && !status) throw bad('statusConfirmation에는 확인한 상태(status)를 함께 넣으세요.');
      if (evidence && (creator || by.startsWith('workflow:'))) throw fault('FORBIDDEN', '사용자 대화 확인은 직접 확인을 받은 대화에서만 기록하세요.', 403);
      if (made) {
        if (held.issues.length >= ISSUE_LIMITS.issues) throw fault('SCHED_LIMIT', `이슈는 DB 하나에 ${ISSUE_LIMITS.issues}개까지입니다.`, 409);
        if (!collection && !line(value.title, 10)) throw bad('새 이슈에는 제목이 필요합니다.');
        issue = { id: newId(), title: '', body: '', status: collection ? '' : db.statuses[0].id, priority: 'none', sources: [], fields: {}, drafts: [], artifacts: [], history: [], moves: [], allowAi: false, createdAt: now(), createdBy: by, ...(creator && { creator }) };
      }
      const before = issue;
      issue = { ...issue, history: [...issue.history], moves: [...issue.moves] };
      if (status && status !== issue.status && !made && isAi(by)) {
        if (issue.statusConfirmation && !evidence) throw fault('ISSUE_STATUS_CONFIRMED', '사용자가 확인한 상태입니다. 새 근거가 있을 때만 sched_issue_ask의 statusChange에 목표 상태와 근거를 넣어 승인을 받으세요.', 409);
        const open = issue.moves.filter(item => !item.acked);
        if (open.length) throw fault('ISSUE_MOVED', `사용자가 이 이슈를 "${db.statuses.find(item => item.id === open.at(-1).to)?.name ?? open.at(-1).to}"(으)로 옮겼습니다. 상태를 바꾸기 전에 sched_issue_ack로 확인하거나, 이유를 모르겠으면 sched_issue_ask로 물어보세요.`, 409);
      }
      if (value.key !== undefined) issue.key = line(value.key, 300) || undefined;
      if (value.title !== undefined) { const title = line(value.title, ISSUE_LIMITS.title); if (!title && !collection) throw bad('제목은 비울 수 없습니다.'); issue.title = title; }
      if (value.body !== undefined) issue.body = clip(value.body, ISSUE_LIMITS.body);
      if (value.next !== undefined) issue.next = line(value.next, ISSUE_LIMITS.next) || undefined;
      if (value.priority !== undefined) { const found = priorityOf(value.priority || 'none'); if (!found) throw bad(`중요도는 ${PRIORITIES.map(item => item.name).join(', ')} 중 하나입니다.`); issue.priority = found.id; }
      if (value.due !== undefined) issue.due = cleanDue(value.due) ?? undefined;
      if (value.sources !== undefined) issue.sources = cleanSources(value.sources);
      if (value.fields !== undefined) {
        const next = { ...issue.fields };
        for (const [key, item] of Object.entries(object(value.fields))) {
          const field = db.fields.find(entry => entry.id === key || entry.name === key);
          if (!field) throw bad(`필드 "${line(key, 40)}"${josa(line(key, 40), '은/는')} 이 DB에 없습니다.${db.fields.length ? ` 필드: ${db.fields.map(entry => `${entry.name}(${entry.id})`).join(', ')}` : ''}`);
          const cleaned = cleanFieldValue(field, item);
          if (cleaned === undefined) delete next[field.id]; else next[field.id] = cleaned;
        }
        issue.fields = next;
      }
      if (status) {
        if (status !== issue.status) {
          if (!made && isPerson(by)) { issue.moves.push({ id: newId().slice(0, 12), at: now(), from: issue.status, to: status }); if (issue.moves.length > ISSUE_LIMITS.moves) issue.moves.splice(0, issue.moves.length - ISSUE_LIMITS.moves); }
          if (!made && !evidence) historyAdd(issue, { by, kind: 'status', from: issue.status, to: status });
          delete issue.statusConfirmation;
          if (issue.ask?.statusChange) issue.ask = null;
          issue.status = status;
          if (!made) events.push({ on: 'status', status, note: `상태: ${db.statuses.find(item => item.id === status).name}` });
        }
      }
      if (made) { historyAdd(issue, { by, kind: 'created' }); events.push({ on: 'created', note: '이슈 만들어짐' }); held.issues.push(issue); }
      else if (['title', 'body', 'next', 'priority', 'due', 'sources', 'fields', 'key'].some(key => JSON.stringify(before[key]) !== JSON.stringify(issue[key]))) historyAdd(issue, { by, kind: 'edit', fields: ['title', 'body', 'next', 'priority', 'due', 'sources', 'fields', 'key'].filter(key => JSON.stringify(before[key]) !== JSON.stringify(issue[key])) });
      if (evidence && (!issue.statusConfirmation || Object.keys(evidence).some(key => evidence[key] !== issue.statusConfirmation[key]))) {
        if (issue.ask?.statusChange) issue.ask = null;
        if (issue.ask) issue.ask = { ...issue.ask, prevStatus: status };
        confirmStatus(issue, status, by, evidence, made ? status : before.status);
      }
      issue.updatedAt = now(); issue.updatedBy = by;
      if (!made) held.issues[held.issues.indexOf(before)] = issue;
      await saveIssues(held);
      stored.issues = held.issues;
      return { db, issue, events, made };
    });
    announce(dbId, result.issue.id);
    if (!manualOnly) later(result.db, result.issue, result.events, by);
    return { issue: result.issue, made: result.made, db: result.db };
  }

  // A change made through a function (drafts.js, failure marks): `change(issue, db)` edits it in place; returns what it returns.
  async function update(dbId, issueId, change, { announceIt = true } = {}) {
    const out = await serial(async () => {
      const held = await needDb(dbId), issue = needIssue(held, issueId);
      const result = await change(issue, held.db);
      issue.updatedAt = now();
      await saveIssues(held);
      return result;
    });
    if (announceIt) announce(dbId, issueId);
    return out;
  }

  async function removeIssue(dbId, issueId) {
    const gone = await serial(async () => {
      const held = await needDb(dbId), issue = needIssue(held, issueId);
      held.issues = held.issues.filter(item => item.id !== issueId);
      await saveIssues(held);
      await fs.rm(path.join(base, dbId, 'drafts', issueId), { recursive: true, force: true });
      return issue;
    });
    announce(dbId, issueId);
    return gone;
  }

  async function note(dbId, issueId, text, { by }) {
    const body = clip(String(text ?? '').trim(), ISSUE_LIMITS.note);
    if (!body) throw bad('기록할 내용을 입력하세요.');
    return update(dbId, issueId, issue => { historyAdd(issue, { by, kind: 'note', text: body }); return { noted: true }; });
  }

  // A question on an issue, for the person. The 내 일감 template shows the issue under its ask status (확인 필요) until it is answered.
  async function ask(dbId, issueId, input, { by }) {
    const value = object(input), text = clip(String(value.text ?? '').trim(), ISSUE_LIMITS.question);
    if (!text) throw bad('질문을 입력하세요.');
    const options = (Array.isArray(value.options) ? value.options : []).map(item => line(typeof item === 'string' ? item : item?.label, 60)).filter(Boolean).slice(0, ISSUE_LIMITS.options);
    const allowText = value.input !== false;
    if (!options.length && !allowText) throw bad('선택지를 넣거나 직접 입력을 허용하세요.');
    return update(dbId, issueId, (issue, db) => {
      issueOnly(db, '질문');
      if (value.statusChange !== undefined) {
        const { to, evidence } = object(value.statusChange);
        const confirmation = issue.statusConfirmation;
        if (!confirmation) throw bad('사용자가 확인한 상태가 있는 카드에서 상태 변경 승인을 요청할 수 있습니다.');
        const status = statusOf(db, to);
        if (status === issue.status) throw bad('현재 상태와 다른 목표 상태를 고르세요.');
        if (typeof evidence !== 'string' || !evidence.trim()) throw bad('상태를 다시 판단하게 된 새 근거(evidence)를 입력하세요.');
        const reason = line(evidence, 1000);
        if (issue.ask?.statusChange?.to === status && issue.ask.statusChange.evidence === reason) return { asked: issue.ask.id };
        if (issue.history.some(item => item.kind === 'answer' && item.statusChange?.confirmationId === confirmation.id && item.statusChange.to === status && item.statusChange.evidence === reason)) {
          throw fault('CONFLICT', '이미 이 근거로 답변을 받았습니다. 새 근거가 있는 경우에만 다시 물으세요.', 409);
        }
        if (issue.ask) throw fault('CONFLICT', '이 카드에 이미 답변을 기다리는 질문이 있습니다.', 409);
        const question = `${db.statuses.find(item => item.id === status).name}(으)로 바꿀까요? ${text.slice(0, 800)}\n새 근거: ${reason}`;
        const statusChange = { to: status, evidence: reason, confirmationId: confirmation.id };
        const id = newId().slice(0, 12);
        issue.ask = { id, text: question, options: [{ id: 'approve', label: '상태 변경' }, { id: 'keep', label: '현재 상태 유지' }], input: false, at: now(), by, prevStatus: issue.status, statusChange };
        historyAdd(issue, { by, kind: 'ask', text: question, statusChange });
        return { asked: id };
      }
      if (issue.ask?.statusChange) throw fault('CONFLICT', '이 카드의 상태 변경 승인 질문이 답변을 기다리고 있습니다.', 409);
      const prev = issue.ask?.prevStatus ?? issue.status;
      issue.ask = { id: newId().slice(0, 12), text, options: options.map((label, index) => ({ id: `o${index + 1}`, label })), input: allowText, at: now(), by, prevStatus: prev };
      if (!issue.statusConfirmation && db.askStatus && issue.status !== db.askStatus) { historyAdd(issue, { by: 'ade', kind: 'status', from: issue.status, to: db.askStatus, why: 'ask' }); issue.status = db.askStatus; }
      historyAdd(issue, { by, kind: 'ask', text });
      return { asked: issue.ask.id };
    });
  }
  // A person's answer: an option's id or label, or what they wrote. The issue leaves the ask status for where it was, unless someone moved it since.
  async function answer(dbId, issueId, input) {
    const value = object(input);
    let fired = null;
    const out = await update(dbId, issueId, (issue, db) => {
      issueOnly(db, '질문');
      if (!issue.ask) throw fault('NOT_FOUND', '답할 질문이 없습니다.', 404);
      const { statusChange } = issue.ask;
      if ((value.askId !== undefined || statusChange) && value.askId !== issue.ask.id) throw fault('CONFLICT', '질문이 바뀌었습니다. 현재 질문을 다시 확인하세요.', 409);
      const option = typeof value.option === 'string' && value.option ? issue.ask.options.find(item => item.id === value.option || item.label === value.option) : null;
      if (value.option && !option) throw bad('그런 선택지는 없습니다.');
      const text = clip(String(value.text ?? '').trim(), 4000);
      if (!option && !text) throw bad('선택지를 고르거나 답을 입력하세요.');
      if (!option && !issue.ask.input) throw bad('이 질문은 선택지 중에서 골라야 합니다.');
      const said = [option?.label, text].filter(Boolean).join(': ');
      if (statusChange && (statusChange.confirmationId !== issue.statusConfirmation?.id || !db.statuses.some(item => item.id === statusChange.to))) throw fault('CONFLICT', '질문을 받은 뒤 상태 설정이 바뀌었습니다. 현재 상태를 확인하세요.', 409);
      historyAdd(issue, { by: 'user', kind: 'answer', question: issue.ask.text, text: said, ...(statusChange && { statusChange }) });
      const events = [{ on: 'answered', note: `답: ${clip(said, 80)}` }];
      if (statusChange && option?.id === 'approve') {
        confirmStatus(issue, statusChange.to, 'user', { source: 'user-confirmed-in-issue', reason: statusChange.evidence, askId: issue.ask.id });
        issue.status = statusChange.to;
        events.push({ on: 'status', status: issue.status, note: `상태: ${db.statuses.find(item => item.id === issue.status).name}` });
      } else if (!issue.statusConfirmation && db.askStatus && issue.status === db.askStatus && issue.ask.prevStatus && issue.ask.prevStatus !== db.askStatus) {
        historyAdd(issue, { by: 'ade', kind: 'status', from: issue.status, to: issue.ask.prevStatus, why: 'answered' });
        issue.status = issue.ask.prevStatus;
      }
      issue.lastAnswer = { question: issue.ask.text, ...(option && { option: option.label }), ...(text && { text }), at: now() };
      issue.ask = null;
      fired = { db, issue, events };
      return { answered: said };
    });
    if (fired) later(fired.db, fired.issue, fired.events, 'user');
    return out;
  }
  // What the person tells the AI about one issue: kept until a run about this issue ends well (runEnded), and added to that run's instruction (promptExtra).
  async function tell(dbId, issueId, text) {
    const body = clip(String(text ?? '').trim(), ISSUE_LIMITS.note);
    if (!body) throw bad('AI에게 할 말을 입력하세요.');
    return update(dbId, issueId, (issue, db) => {
      issueOnly(db, 'AI에게 지시');
      issue.tells = [...(issue.tells ?? []), { id: newId().slice(0, 12), at: now(), text: body }].slice(-ISSUE_LIMITS.tells);
      historyAdd(issue, { by: 'user', kind: 'tell', text: body });
      return { told: true };
    });
  }
  // An AI saw the person's moves: each one not acknowledged yet gets the note (why it agrees, what it found).
  async function ack(dbId, issueId, text, { by }) {
    return update(dbId, issueId, (issue, db) => {
      issueOnly(db, '이동 확인');
      const open = issue.moves.filter(item => !item.acked);
      if (!open.length) return { acked: 0 };
      const said = clip(String(text ?? '').trim(), 1000);
      for (const move of open) move.acked = { at: now(), by, ...(said && { note: said }) };
      historyAdd(issue, { by, kind: 'ack', text: said });
      return { acked: open.length };
    });
  }

  // ---- what the AI concluded, and the files of the issue ----
  async function setResult(dbId, issueId, input, { by }) {
    const cleaned = cleanResult(input);
    return update(dbId, issueId, (issue, db) => {
      issueOnly(db, 'AI 결과');
      // A blank the person already answered keeps its answer when the AI asks the same thing again.
      const answered = new Map((issue.result?.blanks ?? []).filter(item => item.answer).map(item => [item.id, item.answer]));
      issue.result = { ...cleaned, blanks: cleaned.blanks.map(item => answered.has(item.id) ? { ...item, answer: answered.get(item.id) } : item), at: now(), by };
      historyAdd(issue, { by, kind: 'result', text: cleaned.summary });
      return { saved: true };
    });
  }
  // Paths become the issue's files where they are (never copied): only inside the home folder and never behind a dot folder (artifacts.js).
  const known = (issue, file) => (issue.artifacts ??= []).some(item => item.path === file.path);
  const addFiles = (issue, files, extra) => { let added = 0; for (const file of files) { if (issue.artifacts.length >= ISSUE_LIMITS.artifacts || known(issue, file)) continue; issue.artifacts.push({ ...file, at: now(), ...extra }); added += 1; } return added; };
  async function attach(dbId, issueId, paths, { by }) {
    const wanted = (Array.isArray(paths) ? paths : [paths]).filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()).slice(0, ISSUE_LIMITS.artifacts);
    if (!wanted.length) throw bad('연결할 파일이나 폴더의 경로를 넣으세요.');
    const files = await collectArtifacts(wanted, { home, cwd: home });
    if (!files.length) throw bad('연결할 수 있는 파일이 없습니다. 홈 폴더 안의 있는 경로만 연결합니다(점으로 시작하는 폴더 제외).');
    return update(dbId, issueId, issue => {
      const added = addFiles(issue, files, { by });
      if (added) historyAdd(issue, { by, kind: 'attach', text: files.map(item => item.name).slice(0, 5).join(', ') + (files.length > 5 ? ` 외 ${files.length - 5}개` : '') });
      return { added, skipped: wanted.length - added };
    });
  }
  async function detach(dbId, issueId, filePath, { by }) {
    return update(dbId, issueId, issue => {
      const found = (issue.artifacts ?? []).find(item => item.path === filePath);
      if (!found) throw fault('NOT_FOUND', '연결된 파일이 아닙니다.', 404);
      issue.artifacts = issue.artifacts.filter(item => item !== found);
      // A file a rule or a run linked would come back at once: it is remembered as let go.
      if (found.from) issue.unlinked = [...new Set([...(issue.unlinked ?? []), found.path])].slice(-100);
      historyAdd(issue, { by, kind: 'detach', text: found.name });
      return { removed: found.path };
    });
  }
  // What was made for an issue before, linked when it is opened: the files of every run about it, and the folders of the DB's folder rules.
  const ruleTargets = async (db, issue) => {
    const out = [];
    for (const rule of db.folders ?? []) {
      if (rule.includes('${key}') && !issue.key) continue;
      const filled = rule.replaceAll('${key}', issue.key ?? '').replace(/^~(?=\/|$)/, home), parent = path.dirname(filled), last = path.basename(filled);
      if (parent.includes('*')) continue;
      if (!last.includes('*')) { out.push(filled); continue; }
      const pattern = new RegExp(`^${last.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
      for (const name of await fs.readdir(parent).catch(() => [])) if (pattern.test(name) && !name.startsWith('.')) out.push(path.join(parent, name));
    }
    return out.slice(0, 20);
  };
  async function linkKnown(held, issue) {
    const fromRuns = [], scanned = new Set(issue.scannedRuns ?? []);
    for (const item of issue.history.filter(entry => entry.kind === 'run' && entry.runId && entry.workflowId && !scanned.has(entry.runId)).slice(-30)) {
      const run = await store.run?.(item.workflowId, item.runId).catch(() => null);
      scanned.add(item.runId);
      for (const file of run?.artifacts ?? []) fromRuns.push({ file, from: { workflowId: item.workflowId, runId: item.runId } });
    }
    const ruled = await collectArtifacts(await ruleTargets(held.db, issue), { home, cwd: home }).catch(() => []);
    const gone = new Set(issue.unlinked ?? []);
    const fresh = [...fromRuns.filter(item => !gone.has(item.file.path) && !known(issue, item.file)), ...ruled.filter(file => !gone.has(file.path) && !known(issue, file)).map(file => ({ file, from: { rule: true } }))];
    const newScan = [...scanned].slice(-200);
    if (!fresh.length && newScan.length === (issue.scannedRuns ?? []).length) return;
    await update(held.db.id, issue.id, current => {
      current.scannedRuns = newScan;
      for (const item of fresh) addFiles(current, [item.file], { by: 'ade', from: item.from });
    }, { announceIt: false });
  }
  // Paths the issue's text names that are not linked yet (the window offers them).
  async function candidates(issue) {
    const texts = [issue.body, issue.next, ...issue.history.filter(item => item.kind === 'note' || item.kind === 'result').map(item => item.text), ...(issue.result?.done ?? []), ...(issue.result?.todo ?? [])];
    const found = await collectArtifacts(pathsIn(texts.join('\n')), { home, cwd: home }).catch(() => []);
    return found.filter(file => !known(issue, file)).slice(0, 10).map(({ path: where, name, kind }) => ({ path: where, name, kind }));
  }
  // The AI conversation of the issue: its creator first, then the newest available run whose AI node kept a chat. The window shows it with its composer.
  async function chatOf(issue, liveRuns) {
    const refs = [...(issue.creator ? [issue.creator] : []), ...liveRuns.map(item => ({ workflowId: item.workflowId, runId: item.runId, running: true })), ...issue.history.filter(item => item.kind === 'run' && item.runId && item.workflowId).reverse().slice(0, 10).map(item => ({ workflowId: item.workflowId, runId: item.runId }))];
    for (const ref of refs) {
      const run = await store.run?.(ref.workflowId, ref.runId).catch(() => null), workflow = run && await store.get?.(ref.workflowId).catch(() => null);
      if (!run || !workflow) continue;
      const nodes = Object.entries(run.nodes ?? {}).filter(([id, item]) => item?.chat?.chatId && (!ref.node || ref.node === id));
      if (!nodes.length) continue;
      const [nodeId, item] = nodes.sort((a, b) => (b[1].startedAt ?? 0) - (a[1].startedAt ?? 0))[0];
      const node = workflow.nodes.find(entry => entry.id === nodeId);
      const opener = node?.type === 'ai' && node.target === 'session' ? workflow.nodes.find(entry => entry.type === 'session' && entry.tag === node.tag) : node;
      return { at: { id: workflow.id, runId: run.id, node: nodeId }, chat: item.chat, agent: opener?.agent ?? 'claude', folder: opener?.folder ?? '', workflowName: workflow.name, creator: ref === issue.creator, running: Boolean(ref.running || liveRuns.some(item => item.runId === ref.runId)) };
    }
    return null;
  }

  // ---- DBs ----
  const listDbs = async () => {
    await load();
    return [...cache.values()].map(({ db, issues }) => {
      const mine = new Set(db.statuses.filter(item => item.mine).map(item => item.id));
      return { id: db.id, name: db.name, icon: db.icon, order: db.order, kind: db.kind ?? 'issue', count: issues.length, mine: issues.filter(item => mine.has(item.status)).length, asked: issues.filter(item => item.ask).length, failed: issues.filter(item => item.failed).length };
    }).sort((a, b) => a.order - b.order);
  };
  async function createDb(input, { by = 'user' } = {}) {
    const value = object(input);
    const template = TEMPLATES[value.template] ?? (value.kind === 'collection' ? TEMPLATES.table : value.statuses ? null : TEMPLATES.blank);
    const made = await serial(async () => {
      await load();
      if (cache.size >= ISSUE_LIMITS.dbs) throw fault('SCHED_LIMIT', `이슈 DB는 ${ISSUE_LIMITS.dbs}개까지입니다.`, 409);
      const db = cleanDb({ ...(template ?? {}), ...value, name: value.name || template?.name, statuses: value.statuses ?? template?.statuses, views: value.views ?? template?.views, createdBy: by, id: undefined }, { newId, now: now(), workflowIds: new Set((await store.list()).map(item => item.id)) });
      const held = { db, issues: [] };
      await saveDb(held); await saveIssues(held);
      cache.set(db.id, held);
      return db;
    });
    announce(made.id);
    return made;
  }
  // Changes a DB. A status that issues still use goes only with `moveTo` (where those issues go).
  async function updateDb(dbId, set, { moveTo = null, by = 'user' } = {}) {
    const saved = await serial(async () => {
      const held = await needDb(dbId);
      const db = cleanDb({ ...held.db, ...object(set), id: held.db.id }, { previous: held.db, newId, now: now(), workflowIds: new Set((await store.list()).map(item => item.id)) });
      const kept = new Set(db.statuses.map(item => item.id));
      const stranded = db.kind === 'collection' ? [] : held.issues.filter(item => !kept.has(item.status));
      if (isAi(by) && stranded.some(item => item.statusConfirmation)) throw fault('ISSUE_STATUS_CONFIRMED', '사용자가 확인한 상태를 없애려면 사용자가 직접 변경해야 합니다.', 409);
      if (stranded.length) {
        if (!moveTo || !kept.has(moveTo)) throw fault('ISSUE_STATUS_USED', `지울 상태에 이슈 ${stranded.length}개가 있습니다. 옮길 상태(moveTo)를 고르세요.`, 409);
        for (const issue of stranded) { historyAdd(issue, { by: 'ade', kind: 'status', from: issue.status, to: moveTo, why: 'status-removed' }); issue.status = moveTo; delete issue.statusConfirmation; issue.updatedAt = now(); }
      }
      const cancelled = held.issues.filter(item => item.ask?.statusChange && (!item.statusConfirmation || !kept.has(item.ask.statusChange.to)));
      for (const issue of cancelled) { issue.ask = null; issue.updatedAt = now(); }
      if (stranded.length || cancelled.length) {
        await saveIssues(held);
      }
      held.db = db;
      await saveDb(held);
      return db;
    });
    announce(dbId);
    return saved;
  }
  // A DB goes to db-trash/ (not deleted), and only when no workflow uses it.
  async function removeDb(dbId) {
    const users = (await store.list()).filter(workflow => workflowDbs(workflow).includes(dbId));
    if (users.length) throw fault('ISSUE_DB_USED', `이 DB를 쓰는 워크플로가 있습니다: ${users.map(item => item.name).join(', ')}. 먼저 워크플로에서 빼세요.`, 409);
    const gone = await serial(async () => {
      const held = await needDb(dbId);
      const trash = path.join(root, 'db-trash');
      await fs.mkdir(trash, { recursive: true, mode: 0o700 });
      await fs.rename(path.join(base, dbId), path.join(trash, `${dbId}-${localDay(now())}-${String(now()).slice(-6)}`));
      cache.delete(dbId);
      return held.db;
    });
    announce(dbId);
    return gone;
  }
  async function upsertView(dbId, input) {
    const value = object(input), views = (await needDb(dbId)).db.views, index = views.findIndex(item => item.id === value.id);
    const made = cleanView(index >= 0 ? { ...views[index], ...value } : value, views.length, newId);
    if (index < 0 && views.some(item => item.id === made.id)) made.id = newId().slice(0, 12);
    await updateDb(dbId, { views: index >= 0 ? views.map((item, at) => at === index ? made : item) : [...views, made] });
    return made;
  }

  async function find(dbId, { filter = {}, search = '', sort, limit = 500, view = '' } = {}) {
    const held = await needDb(dbId), db = held.db;
    const named = view ? db.views.find(item => item.id === view || item.name === view) : null;
    if (view && !named) throw fault('NOT_FOUND', '그런 보기는 없습니다.', 404);
    const used = { filter: { ...(named?.filter ?? {}), ...cleanFilter(filter) }, search: search || named?.search || '', sort: sort ? cleanSort(sort) : named?.sort ?? { field: 'updatedAt', dir: 'desc' } };
    const today = localDay(now());
    const hits = held.issues.filter(issue => matches(db, issue, { ...used, today }));
    return { issues: sortIssues(db, hits, used.sort).slice(0, Math.min(Math.max(Number(limit) || 500, 1), ISSUE_LIMITS.issues)).map(issue => shown(db, issue)), total: hits.length };
  }

  // The home: open questions, and the issues on the person's turn in every DB (urgent and due first).
  async function asked() {
    await load();
    return [...cache.values()].flatMap(({ db, issues }) => issues.filter(item => item.ask).map(item => ({ ...shown(db, item), dbName: db.name, ask: { id: item.ask.id, text: item.ask.text, options: item.ask.options, input: item.ask.input, at: item.ask.at } })))
      .sort((a, b) => a.ask.at - b.ask.at).slice(0, 100);
  }
  async function mine() {
    await load();
    const out = [...cache.values()].flatMap(({ db, issues }) => {
      const statuses = new Set(db.statuses.filter(item => item.mine).map(item => item.id));
      return issues.filter(item => statuses.has(item.status) || item.failed && !db.statuses.find(entry => entry.id === item.status)?.done).map(item => ({ ...shown(db, item), dbName: db.name, statusColor: db.statuses.find(entry => entry.id === item.status)?.color }));
    });
    return out.sort((a, b) => (priorityOf(b.priority)?.rank ?? 0) - (priorityOf(a.priority)?.rank ?? 0) || String(a.due ?? '￿').localeCompare(String(b.due ?? '￿')) || b.updatedAt - a.updatedAt).slice(0, 200);
  }
  async function recentConfirmations() {
    await load();
    return [...cache.values()].flatMap(({ db, issues }) => issues.filter(issue => issue.statusConfirmation).map(issue => ({
      db: db.id, dbName: db.name, issue: issue.id, key: issue.key, title: issue.title, ...issue.statusConfirmation, protected: true
    }))).sort((a, b) => b.at - a.at).slice(0, 30);
  }

  // ---- what the executor asks (executor.extend) ----
  const issueOf = async (dbId, issueId) => { await load(); const held = cache.get(dbId); const issue = held?.issues.find(item => item.id === issueId); return issue ? contextOf(held.db, issue) : null; };
  // Added to an AI node's instruction when its workflow uses a DB: the person's moves not acknowledged yet, and whether it may write to Jira.
  async function promptExtra(workflow, context) {
    await load();
    const dbIds = new Set([...workflowDbs(workflow), ...(context.issue?.db ? [context.issue.db] : [])]);
    const lines = [], confirmed = [];
    for (const dbId of dbIds) {
      const held = cache.get(dbId);
      if (!held) continue;
      const nameOf = status => held.db.statuses.find(item => item.id === status)?.name ?? status;
      for (const issue of held.issues) {
        for (const move of issue.moves.filter(item => !item.acked)) lines.push(`- ${held.db.name} / ${issue.title} (db: ${dbId}, id: ${issue.id}): "${nameOf(move.from)}" → "${nameOf(move.to)}", ${new Date(move.at).toLocaleString('ko-KR')}`);
        if (issue.statusConfirmation) confirmed.push({ dbId, issue, dbName: held.db.name, statusName: nameOf(issue.status) });
      }
    }
    const out = [];
    if (confirmed.length) {
      confirmed.sort((a, b) => Number(b.issue.id === context.issue?.id) - Number(a.issue.id === context.issue?.id) || b.issue.statusConfirmation.at - a.issue.statusConfirmation.at);
      out.push('[사용자가 확인한 상태]', CONFIRMATION_GUIDE, ...confirmed.slice(0, 30).map(({ dbId, issue, dbName, statusName }) => {
        const { at, reason, source, chatId, askId } = issue.statusConfirmation;
        return `- ${dbName} / ${issue.title} (db: ${dbId}, id: ${issue.id}): "${statusName}", ${new Date(at).toISOString()}, ${source}, ${chatId ?? askId}, ${clip(reason, 300)}`;
      }));
    }
    if (lines.length) {
      out.push('[사용자가 직접 옮긴 이슈, 아직 확인 안 함]', ...lines.slice(0, 30), lines.length > 30 ? `- 그 밖에 ${lines.length - 30}개` : '',
        '각 이동을 살펴보세요. 타당하면 sched_issue_ack로 확인하고(왜 타당한지 한 줄), 아니면 왜 옮겼는지 메일, 메신저, 일감을 다시 조사하세요. 그래도 모르겠으면 sched_issue_ask로 어째서 옮겼는지, 실수인지 물어보세요. 확인하기 전에는 그 이슈의 상태를 바꿀 수 없습니다.');
    }
    const told = context.issue?.id ? cache.get(context.issue.db)?.issues.find(item => item.id === context.issue.id)?.tells ?? [] : [];
    if (told.length) out.push('[사용자가 이 이슈에 남긴 지시, 아직 처리 안 함]', ...told.map(item => `- ${new Date(item.at).toLocaleString('ko-KR')}: ${item.text}`), '지시를 이번 실행에서 처리하세요. 한 일이나 못 한 이유는 sched_issue_note로 이슈 기록에 남기고, 사용자가 정해야 하면 sched_issue_ask로 물으세요.');
    if (context.issue?.id) {
      out.push(`[이 실행의 이슈] ${context.issue.title} (db: ${context.issue.db}, id: ${context.issue.id})`,
        context.issue.allowAi ? '사용자가 이 이슈에서 Jira 등록과 댓글을 직접 해도 된다고 허락했습니다.' : 'Jira 등록과 댓글, Teams 답장, 메일 발송은 직접 하지 말고 sched_issue_draft로 초안을 남기세요.',
        RESULT_GUIDE);
    }
    return out.filter(Boolean).join('\n');
  }
  // A run about an issue that failed marks it (실행 실패), one that ended well clears its own workflow's mark; both are in the history.
  async function runEnded(workflow, run) {
    if (!run.issue?.db || !run.issue?.id || !cache.get(run.issue.db)?.issues.some(item => item.id === run.issue.id)) return;
    const failed = run.status === 'failed' || run.status === 'timeout';
    if (!failed && run.status !== 'done') return;
    await update(run.issue.db, run.issue.id, issue => {
      if (!failed && run.startedAt) issue.tells = (issue.tells ?? []).filter(item => item.at > run.startedAt);
      if (failed) issue.failed = { workflowId: workflow.id, name: workflow.name, runId: run.id, at: now(), error: clip(run.error ?? '', 300) };
      else if (issue.failed?.workflowId === workflow.id) issue.failed = null;
      historyAdd(issue, { by: `workflow:${workflow.id}`, kind: 'run', workflowId: workflow.id, name: workflow.name, runId: run.id, status: run.status, ...(run.error && { text: clip(run.error, 300) }) });
      // What the run made is the issue's too (예전 실행의 산출물은 이슈를 열 때 linkKnown이 붙인다).
      const gone = new Set(issue.unlinked ?? []);
      addFiles(issue, (run.artifacts ?? []).filter(file => !gone.has(file.path)), { by: `workflow:${workflow.id}`, from: { workflowId: workflow.id, runId: run.id } });
      issue.scannedRuns = [...(issue.scannedRuns ?? []), run.id].slice(-200);
    }).catch(() => {});
  }

  // ---- issue nodes ----
  const nodeBy = run => `workflow:${run.workflowId}`;
  const issueIdOf = (node, context) => { const value = substitute(node.issue ?? '${issue.id}', context).trim(); if (!value || value.includes('${')) throw new Error('어느 이슈인지 모릅니다. 이슈로 시작한 실행이거나 이슈 id를 넣어야 합니다.'); return value; };
  const actions = {
    async 'issue.find'(node, { context, log }) {
      const filter = { ...(node.query.status.length && { status: node.query.status }), ...(node.query.mine !== undefined && { mine: node.query.mine }), ...(node.query.open !== undefined && { open: node.query.open }) };
      const key = substitute(node.query.key ?? '', context).trim();
      let { issues } = await find(node.db, { filter, search: substitute(node.query.text ?? '', context).trim(), sort: node.sort, limit: key ? ISSUE_LIMITS.issues : node.limit });
      if (key) issues = issues.filter(item => item.key === key).slice(0, node.limit);
      await log.write(`이슈 ${issues.length}개를 찾았습니다.\n`);
      return { output: JSON.stringify(issues.map(item => ({ id: item.id, key: item.key, title: item.title, status: item.status, statusName: item.statusName, priority: item.priority, due: item.due, next: item.next, url: item.sources.find(entry => entry.url)?.url, fields: item.fields, userConfirmations: item.userConfirmations }))) };
    },
    async 'issue.save'(node, { context, log, run }) {
      const set = {};
      for (const [key, value] of Object.entries(node.set)) {
        if (key === 'fields') { const fields = Object.fromEntries(Object.entries(value).map(([name, item]) => [name, substitute(item, context)]).filter(([, item]) => item !== '')); if (Object.keys(fields).length) set.fields = fields; continue; }
        const text = substitute(value, context);
        if (text === '') continue;
        if (key === 'sources') { try { set.sources = JSON.parse(text); } catch { throw new Error('출처는 JSON 목록이어야 합니다([{ "type": "mail", "label": "...", "url": "..." }]).'); } continue; }
        set[key] = text;
      }
      const key = substitute(node.key ?? '', context).trim();
      let input;
      if (node.match === 'issue') { if (!context.issue?.id) throw new Error('이 실행에는 이슈가 없습니다. 이슈로 시작했거나 앞에서 이슈를 저장해야 합니다.'); input = { ...set, id: context.issue.id }; }
      else input = { ...set, ...(key && { key }) };
      const origin = Object.entries(run.nodes ?? {}).filter(([, step]) => step.chat?.chatId).sort((a, b) => b[1].startedAt - a[1].startedAt)[0];
      const creator = origin && { workflowId: run.workflowId, runId: run.id, node: origin[0] };
      const { issue, made, db } = await saveIssue(node.db, input, { by: nodeBy(run), creator, match: node.match === 'new' ? 'new' : 'id' });
      await log.write(`${made ? '이슈를 만들었습니다' : '이슈를 고쳤습니다'}: ${issue.title}\n`);
      const ctx = contextOf(db, issue);
      return { output: JSON.stringify(brief(db, issue)), issue: ctx };
    },
    async 'issue.remove'(node, { context, log }) {
      const gone = await removeIssue(node.db, issueIdOf(node, context));
      await log.write(`이슈를 지웠습니다: ${gone.title}\n`);
      return { output: gone.id };
    },
    async 'issue.note'(node, { context, log, run }) {
      await note(node.db, issueIdOf(node, context), substitute(node.text, context), { by: nodeBy(run) });
      await log.write('기록을 남겼습니다.\n');
      return { output: 'ok' };
    },
    async 'issue.ask'(node, { context, log, run }) {
      await ask(node.db, issueIdOf(node, context), { text: substitute(node.text, context), options: node.options, input: node.input }, { by: nodeBy(run) });
      await log.write('이슈에 질문을 달았습니다.\n');
      return { output: 'ok' };
    }
  };

  // ---- requests (routes.js hands sched/db/* and sched/issue/* here) ----
  const idOf = (value, name) => { if (typeof value !== 'string' || !ID.test(value)) throw bad(`${name} ID가 필요합니다.`); return value; };
  // `access`: a plugin of API v6 (routes.js checked its grants): it acts as the person, named plugin:<id>.
  const byOf = (plugin, access = null) => plugin === 'scheduler' ? 'agent' : plugin && plugin !== DEVICE ? access ? `plugin:${plugin}` : 'plugin' : 'user';
  const person = (plugin, access = null) => { if (!isPerson(byOf(plugin, access))) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404); };
  let draftRoute = null;

  async function route(action, input = {}, plugin = null, access = null) {
    const by = byOf(plugin, access);
    if (by === 'plugin') throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404); // a plugin before API v6 does not see issue DBs (routes.js stops it first)
    if (['sched/issue/check', 'sched/issue/allow-ai', 'sched/issue/move'].includes(action) || action.startsWith('sched/draft/')) {
      const dbId = input.db;
      if (typeof dbId === 'string' && ID.test(dbId)) { await load(); const held = cache.get(dbId); if (held) issueOnly(held.db, action.startsWith('sched/draft/') ? '초안' : action === 'sched/issue/move' ? '상태' : action === 'sched/issue/check' ? 'AI 결과' : 'Jira 허락'); }
    }
    if (action.startsWith('sched/draft/')) { if (!draftRoute) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404); return draftRoute(action, input, plugin, access); }
    switch (action) {
      case 'sched/db/templates': return { templates: Object.entries(TEMPLATES).map(([id, item]) => ({ id, name: item.name, kind: item.kind ?? 'issue', statuses: item.statuses })) };
      case 'sched/db/list': return { dbs: await listDbs() };
      case 'sched/db/get': return { db: (await needDb(idOf(input.id, '이슈 DB'))).db };
      case 'sched/db/create': return { db: await createDb(input.db, { by }) };
      case 'sched/db/update': return { db: await updateDb(idOf(input.id, '이슈 DB'), object(input.set), { moveTo: typeof input.moveTo === 'string' ? input.moveTo : null, by }) };
      case 'sched/db/delete': return { removed: (await removeDb(idOf(input.id, '이슈 DB'))).id };
      case 'sched/db/view/upsert': return { view: await upsertView(idOf(input.db, '이슈 DB'), input.view) };
      case 'sched/db/view/delete': {
        const held = await needDb(idOf(input.db, '이슈 DB'));
        if (!held.db.views.some(item => item.id === input.id)) throw fault('NOT_FOUND', '그런 보기는 없습니다.', 404);
        if (held.db.views.length === 1) throw bad('보기는 하나 이상 있어야 합니다.');
        await updateDb(held.db.id, { views: held.db.views.filter(item => item.id !== input.id) });
        return { removed: input.id };
      }
      case 'sched/db/view/reorder': {
        const held = await needDb(idOf(input.db, '이슈 DB')), ids = Array.isArray(input.ids) ? input.ids : [];
        const views = [...held.db.views].sort((a, b) => (ids.indexOf(a.id) + 1 || 999) - (ids.indexOf(b.id) + 1 || 999));
        await updateDb(held.db.id, { views });
        return {};
      }
      case 'sched/issue/find': return find(idOf(input.db, '이슈 DB'), { filter: input.filter, search: typeof input.search === 'string' ? input.search : '', sort: input.sort, limit: input.limit, view: typeof input.view === 'string' ? input.view : '' });
      case 'sched/issue/get': {
        const held = await needDb(idOf(input.db, '이슈 DB'));
        await linkKnown(held, needIssue(held, idOf(input.id, '이슈'))).catch(error => console.warn(`[scheduler] 이슈 산출물을 잇지 못했습니다: ${error.message}`));
        const issue = needIssue(held, input.id), names = await workflowNames(), runs = executor?.runsOfIssue(held.db.id, issue.id) ?? [];
        const { scannedRuns: _scanned, unlinked: _unlinked, ...shown } = issue;
        return {
          issue: { ...shown, db: held.db.id, userConfirmations: userConfirmations(issue), history: issue.history.map(item => ({ ...item, who: byName(item.by, names) })) }, runs,
          workflows: held.db.workflows.filter(item => names[item.id]).map(item => ({ ...item, name: names[item.id] })),
          chat: by === 'user' ? await chatOf(issue, runs).catch(() => null) : null, candidates: by === 'user' ? await candidates(issue) : []
        };
      }
      case 'sched/issue/check': {
        person(plugin, access);
        return update(idOf(input.db, '이슈 DB'), idOf(input.id, '이슈'), current => {
          const result = current.result;
          if (!result || input.at !== result.at) throw fault('CONFLICT', '추천 동작이 바뀌었습니다. 다시 확인하세요.', 409);
          if (!Number.isInteger(input.index) || !result.todo[input.index] || typeof input.checked !== 'boolean') throw bad('처리할 항목을 확인하세요.');
          const checked = new Set(result.checked);
          if (input.checked) checked.add(input.index); else checked.delete(input.index);
          result.checked = [...checked];
          return { checked: result.checked };
        });
      }
      case 'sched/issue/result': {
        if (isPerson(by)) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
        return setResult(idOf(input.db, '이슈 DB'), idOf(input.id, '이슈'), input.result ?? input, { by });
      }
      case 'sched/issue/attach': return attach(idOf(input.db, '이슈 DB'), idOf(input.id, '이슈'), input.paths ?? input.path, { by });
      case 'sched/issue/detach': person(plugin, access); return detach(idOf(input.db, '이슈 DB'), idOf(input.id, '이슈'), typeof input.path === 'string' ? input.path : '', { by });
      case 'sched/issue/save': {
        const value = object(input.issue);
        if (by !== 'user' && value.allowAi !== undefined) throw fault('FORBIDDEN', 'AI의 Jira 허락은 사용자만 바꿀 수 있습니다.', 403);
        const { issue, made } = await saveIssue(idOf(input.db, '이슈 DB'), value, { by, creator: by === 'agent' ? executor?.activeNode?.(value._creator) : undefined });
        return { issue: brief((await needDb(input.db)).db, issue), made };
      }
      case 'sched/issue/move': { person(plugin, access); const { issue } = await saveIssue(idOf(input.db, '이슈 DB'), { id: idOf(input.id, '이슈'), status: input.status }, { by, manualOnly: input.manualOnly === true }); return { issue: brief((await needDb(input.db)).db, issue) }; }
      case 'sched/issue/remove': return { removed: (await removeIssue(idOf(input.db, '이슈 DB'), idOf(input.id, '이슈'))).id };
      case 'sched/issue/note': return note(idOf(input.db, '이슈 DB'), idOf(input.id, '이슈'), input.text, { by });
      case 'sched/issue/tell': person(plugin, access); return tell(idOf(input.db, '이슈 DB'), idOf(input.id, '이슈'), input.text);
      case 'sched/issue/ask': return ask(idOf(input.db, '이슈 DB'), idOf(input.id, '이슈'), input, { by });
      case 'sched/issue/answer': person(plugin, access); return answer(idOf(input.db, '이슈 DB'), idOf(input.id, '이슈'), input);
      case 'sched/issue/ack': {
        if (isPerson(by)) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
        return ack(idOf(input.db, '이슈 DB'), idOf(input.id, '이슈'), input.text, { by });
      }
      case 'sched/issue/allow-ai': {
        person(plugin, access);
        const allow = input.allow === true;
        return update(idOf(input.db, '이슈 DB'), idOf(input.id, '이슈'), issue => {
          if (Boolean(issue.allowAi) === allow) return { allowAi: allow };
          issue.allowAi = allow;
          // Switching it back right after switching it is no change at all: the earlier record goes instead of a second one joining it.
          const last = issue.history.at(-1);
          if (last?.kind === 'allow-ai' && last.by === 'user') issue.history.pop();
          else historyAdd(issue, { by: 'user', kind: 'allow-ai', allow });
          return { allowAi: allow };
        });
      }
      case 'sched/issue/clear-failed': person(plugin, access); return update(idOf(input.db, '이슈 DB'), idOf(input.id, '이슈'), issue => { issue.failed = null; return { cleared: true }; });
      default: throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    }
  }

  return {
    ready: load, dbIds: async () => { await load(); return [...cache.keys()]; }, list: listDbs, asked, mine, recentConfirmations, route, find,
    createDb, updateDb, removeDb, saveIssue, removeIssue, update, note, ask, answer, ack, issueOf, setResult, attach, detach,
    db: async dbId => (await needDb(dbId)).db, issue: async (dbId, issueId) => needIssue(await needDb(dbId), issueId), folder: dbId => path.join(base, dbId),
    historyAdd, brief, contextOf, later, issueOnly,
    // drafts.js adds its requests and its node.
    useDrafts: handler => { draftRoute = handler; },
    extension: { actions, promptExtra, runEnded, issueOf }
  };
}
