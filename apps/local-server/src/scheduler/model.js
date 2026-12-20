// What a scheduler workflow is (docs/SCHEDULER.md): the one thing the scheduler keeps and runs. A button, a schedule, an issue event, an agent's tool
// all start a workflow; inside it, nodes do the work. `cleanWorkflow(input, { by, previous })` returns the stored shape or throws INVALID_INPUT with
// a message the editor shows as it is, whoever saves it: the window, a remote device, an agent's MCP tool.
//   event    start (exactly one: every run begins here), failure (at most one: an error anywhere stops every path and goes on from here)
//   action   ai (an instruction to an AI: a session opened by tag, or a new one for this node), shell (a script in a chosen shell; "keep running"
//            leaves it on and goes on), ade (one MCP tool call)          — these are what the UI calls a node that "does" something
//   control  branch, loop (each item / n times / while), wait, ask (stops the run until a person answers), notify, set, join, finish
//   AI       session (opens an AI chat under a tag that later AI nodes send to; may be kept for the next run)
//   issue    issue.find, issue.save, issue.remove, issue.note, issue.ask, issue.draft (on an issue DB that exists; issues.js)
// A node fails the run (or goes to the failure node) when it fails after its retries; there are no failure handles. To act on a result, branch on it.
// Bypass (every tool call allowed without asking) is the user's own choice: an agent may neither save it nor change or delete a workflow that has it.
import path from 'node:path';
import { fault } from '../files.js';
import { josa } from './josa.js';
import { cleanCondition, conditionNodes } from './conditions.js';
import { ASSIGN_OPS, checkTemplate, templateNodes } from './template.js';

export const AGENTS = ['claude', 'codex'];
// Cursor is no longer supported. A saved workflow that names it still loads (it is not dropped), but its AI cannot be opened until the node names another agent (executor.js).
const RETIRED_AGENTS = ['cursor'];
export const MODES = ['plan', 'ask', 'auto', 'bypass'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const SHELLS = ['', 'bash', 'zsh', 'sh', 'pwsh', 'powershell', 'cmd'];
export const EVENTS = ['start', 'failure'];
export const ACTIONS = ['ai', 'shell', 'ade', 'session'];
export const CONTROLS = ['branch', 'loop', 'wait', 'ask', 'notify', 'set', 'join', 'finish'];
export const ISSUE_NODES = ['issue.find', 'issue.save', 'issue.remove', 'issue.note', 'issue.ask', 'issue.draft'];
export const NODE_TYPES = [...EVENTS, ...ACTIONS, ...CONTROLS, ...ISSUE_NODES];
// Nodes that do work: they may be retried and named, and their result is ${nodes.<name>...}.
export const WORKING = ['ai', 'shell', 'ade', 'session', ...ISSUE_NODES];
export const ISSUE_EVENTS = ['created', 'status', 'answered'];
export const DRAFT_CHANNELS = ['mail', 'teams', 'jira-comment', 'jira-issue', 'other'];
// An AI node's whole-turn limit when it does not set one (minutes).
export const AI_TIMEOUT_MIN = 30;
export const LIMITS = { workflows: 300, nodes: 150, edges: 400, vars: 40, branches: 10, options: 6, retries: 20, loop: 1000, script: 100_000, prompt: 50_000, env: 40, name: 60, text: 300, notes: 4000, triggers: 10 };
const ID = /^[A-Za-z0-9-]{8,64}$/, NODE_ID = /^[A-Za-z0-9_-]{1,40}$/, NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/, VAR_NAME = /^(?:state\.)?[A-Za-z][A-Za-z0-9_]{0,39}$/;
export const TAG = /^[A-Za-z0-9가-힣_-]{1,40}$/;
const MODEL = { claude: /^[\w.\[\]-]{1,100}$/, codex: /^[\w.\[\]-]{1,100}$/, cursor: /^[\w.\[\],=:-]{1,200}$/ };
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/, MCP_NAME = /^[A-Za-z0-9_.-]{1,60}$/, TOOL_NAME = /^[A-Za-z0-9_.:-]{1,128}$/;
const ICON = /^[a-z0-9-]{1,40}$/, COLOR = /^#[0-9a-fA-F]{6}$/;

const bad = message => fault('INVALID_INPUT', message);
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const line = (value, max) => String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
const bool = (value, fallback = false) => typeof value === 'boolean' ? value : fallback;
function int(value, { min = 0, max, fallback, name }) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`${name}${josa(name, '은/는')} ${min}에서 ${max} 사이의 수여야 합니다.`);
  return Math.round(n);
}
function body(value, max, name, { required = true } = {}) {
  if (value === undefined || value === null) { if (required) throw bad(`${name}${josa(name, '을/를')} 입력하세요.`); return ''; }
  if (typeof value !== 'string' || value.includes('\0') || value.length > max) throw bad(`${name}${josa(name, '이/가')} 올바르지 않습니다(최대 ${max}자).`);
  if (required && !value.trim()) throw bad(`${name}${josa(name, '을/를')} 입력하세요.`);
  return value;
}
const folder = (value, name, { required = false } = {}) => {
  if (value === undefined || value === null || value === '') { if (required) throw bad(`${name}${josa(name, '을/를')} 지정하세요.`); return ''; }
  if (typeof value !== 'string' || value.length > 4096 || value.includes('\0') || !path.isAbsolute(value)) throw bad(`${name}${josa(name, '은/는')} 절대 경로여야 합니다.`);
  return path.normalize(value);
};
function scopeOf(value) {
  const scope = object(value);
  if (scope.type === 'project') return { type: 'project', root: folder(scope.root, '프로젝트 폴더', { required: true }) };
  return { type: 'global' };
}

// The handles a node's edges may leave from.
export function handlesOf(node) {
  if (node.type === 'finish') return [];
  if (node.type === 'branch') return [...node.branches.map(item => item.id), 'else'];
  if (node.type === 'loop') return ['body', 'done'];
  if (node.type === 'wait') return node.mode === 'condition' ? ['out', 'timeout'] : ['out'];
  if (node.type === 'ask') return [...node.options.map(item => item.id), ...(node.input ? ['text'] : []), ...(node.timeoutSec ? ['timeout'] : [])];
  return ['out'];
}

// The AI a node opens: provider, model, Effort, permission mode, account and folder. Bypass is the user's to pick.
function aiSpec(input, where, { by, scope }) {
  const agent = input.agent;
  if (!AGENTS.includes(agent) && !RETIRED_AGENTS.includes(agent)) throw bad(`${where}: AI 에이전트를 고르세요.`);
  const mode = input.mode ?? 'auto';
  if (!MODES.includes(mode)) throw bad(`${where}: 권한 모드를 고르세요.`);
  if (mode === 'ask' && agent !== 'cursor') throw bad(`${where}: 질문 모드는 Cursor에서만 쓸 수 있습니다.`);
  if (by === 'agent' && mode === 'bypass') throw bad('Bypass 모드는 사용자가 직접 저장해야 합니다.');
  const model = input.model === undefined || input.model === '' ? '' : String(input.model);
  if (model && !MODEL[agent].test(model)) throw bad(`${where}: 모델 이름이 올바르지 않습니다.`);
  const effort = input.effort === undefined || input.effort === '' ? '' : String(input.effort);
  if (effort && (agent === 'cursor' || !EFFORTS.includes(effort))) throw bad(`${where}: ${agent === 'cursor' ? 'Cursor는 Effort를 고를 수 없습니다.' : 'Effort가 올바르지 않습니다.'}`);
  return {
    agent, model, effort, mode,
    account: typeof input.account === 'string' && /^[\w-]{0,64}$/.test(input.account) ? input.account : '',
    // A project workflow's AI works in its project unless it names a folder; a global one must name one.
    folder: folder(input.folder, `${where}: 작업 폴더`, { required: scope.type === 'global' }),
    worktree: bool(input.worktree)
  };
}
const tagOf = (value, where) => {
  const tag = String(value ?? '').trim();
  if (!TAG.test(tag)) throw bad(`${where}: 세션 태그는 글자, 숫자, _, - 로 40자까지입니다.`);
  return tag;
};
const dbOf = (value, where) => {
  if (!ID.test(value ?? '')) throw bad(`${where}: 이슈 DB를 고르세요.`);
  return value;
};
const template = (value, max, name, where, options) => { const text = body(value, max, `${where}: ${name}`, options); checkTemplate(text, message => bad(`${where}: ${message}`)); return text; };

function cleanNode(value, { names, by, scope, previous }) {
  const input = object(value), type = input.type;
  if (!NODE_TYPES.includes(type)) throw bad('노드 종류가 올바르지 않습니다.');
  if (!NODE_ID.test(input.id ?? '')) throw bad('노드 id가 올바르지 않습니다.');
  const node = { id: input.id, type, x: Number.isFinite(input.x) ? Math.round(input.x) : 0, y: Number.isFinite(input.y) ? Math.round(input.y) : 0, label: line(input.label, 60) };
  const memo = body(input.memo ?? '', 1000, '메모', { required: false }).trim();
  if (memo) node.memo = memo;
  const where = `노드 "${node.label || input.name || node.id}"`;
  if (by === 'agent' && previous?.mode === 'bypass') throw fault('FORBIDDEN', 'Bypass 모드인 노드는 사용자만 바꿀 수 있습니다.', 403);
  // A node that does work may be named, so later nodes read what it left: ${nodes.<name>.output}.
  if (WORKING.includes(type) || type === 'ask') {
    if (input.name !== undefined && input.name !== '') {
      if (!NAME.test(input.name)) throw bad(`${where}: 이름은 영문자로 시작하는 영문, 숫자, _ 입니다(값을 넘길 때 씁니다).`);
      if (names.has(input.name)) throw bad(`노드 이름 "${input.name}"${josa(input.name, '이/가')} 두 번 쓰였습니다.`);
      names.add(input.name); node.name = input.name;
    }
  }
  if (WORKING.includes(type)) {
    const retry = object(input.retry);
    node.retry = { count: int(retry.count, { max: LIMITS.retries, fallback: 0, name: '재시도 횟수' }), delaySec: int(retry.delaySec, { max: 86_400, fallback: 5, name: '재시도 간격' }) };
  }
  switch (type) {
    case 'ai': {
      const target = input.target === 'new' ? 'new' : 'session';
      Object.assign(node, target === 'session' ? { target, tag: tagOf(input.tag, where) } : { target, ...aiSpec(input, where, { by, scope }) });
      Object.assign(node, {
        prompt: template(input.prompt, LIMITS.prompt, '지시', where),
        // The whole turn: 0 is no limit. How long a question or an approval of the AI may wait for the person before the turn is stopped.
        timeoutMin: int(input.timeoutMin, { max: 24 * 60, fallback: AI_TIMEOUT_MIN, name: '제한 시간' }),
        waitMin: int(input.waitMin, { min: 1, max: 24 * 60, fallback: 30, name: '응답 대기 시간' }),
        noSubagents: bool(input.noSubagents)
      });
      break;
    }
    case 'session': Object.assign(node, { tag: tagOf(input.tag, where), ...aiSpec(input, where, { by, scope }), keep: bool(input.keep) }); break;
    case 'shell': {
      const env = object(input.env), envNames = Object.keys(env);
      if (envNames.length > LIMITS.env) throw bad(`${where}: 환경 변수는 ${LIMITS.env}개까지 넣을 수 있습니다.`);
      Object.assign(node, {
        shell: SHELLS.includes(input.shell ?? '') ? input.shell ?? '' : (() => { throw bad(`${where}: 셸을 고르세요.`); })(),
        script: body(input.script, LIMITS.script, `${where}: 명령`),
        cwd: folder(input.cwd, `${where}: 작업 폴더`),
        env: Object.fromEntries(envNames.map(key => {
          if (!ENV_NAME.test(key)) throw bad(`${where}: 환경 변수 이름 "${line(key, 40)}"${josa(line(key, 40), '이/가')} 올바르지 않습니다.`);
          if (typeof env[key] !== 'string' || env[key].length > 8192 || env[key].includes('\0')) throw bad(`${where}: 환경 변수 ${key}의 값이 올바르지 않습니다.`);
          return [key, env[key]];
        })),
        // 0: no limit. A node that keeps its process running has no limit: it runs until turned off.
        timeoutSec: int(input.timeoutSec, { max: 7 * 86_400, fallback: 600, name: '제한 시간' }),
        terminal: bool(input.terminal),
        keep: bool(input.keep)
      });
      if (node.keep && node.terminal) throw bad(`${where}: 켜 두기와 터미널에서 실행은 함께 쓸 수 없습니다.`);
      break;
    }
    case 'ade': {
      const server = line(input.server, 60), tool = line(input.tool, 128), args = input.args === undefined ? {} : input.args;
      if (!MCP_NAME.test(server)) throw bad(`${where}: MCP 서버를 고르세요.`);
      if (!TOOL_NAME.test(tool)) throw bad(`${where}: 도구를 고르세요.`);
      if (!args || typeof args !== 'object' || Array.isArray(args) || JSON.stringify(args).length > 50_000) throw bad(`${where}: 인자는 JSON 객체여야 합니다.`);
      checkTemplate(JSON.stringify(args), message => bad(`${where}: ${message}`));
      // Window tools act on a project's window: a project workflow's own, else the one named here, else the window's active project.
      Object.assign(node, { server, tool, args: structuredClone(args), project: scope.type === 'project' ? '' : folder(input.project, `${where}: 대상 프로젝트`) });
      break;
    }
    case 'branch': {
      const branches = Array.isArray(input.branches) ? input.branches : [];
      if (!branches.length) throw bad(`${where}: 갈래를 하나 이상 넣으세요.`);
      if (branches.length > LIMITS.branches) throw bad(`${where}: 갈래는 ${LIMITS.branches}개까지 넣을 수 있습니다.`);
      const ids = new Set();
      node.branches = branches.map((item, index) => {
        const branch = object(item), id = NODE_ID.test(branch.id ?? '') && branch.id !== 'else' ? branch.id : `b${index + 1}`;
        if (ids.has(id)) throw bad(`${where}: 갈래 id가 겹칩니다.`);
        ids.add(id);
        return { id, label: line(branch.label, 40) || `갈래 ${index + 1}`, condition: cleanCondition(branch.condition) };
      });
      break;
    }
    case 'loop': {
      const mode = ['each', 'count', 'while'].includes(input.mode) ? input.mode : 'each';
      node.mode = mode;
      if (mode === 'each') node.list = template(input.list, 2000, '목록', where);
      if (mode === 'count') node.count = template(String(input.count ?? ''), 200, '횟수', where);
      if (mode === 'while') node.condition = cleanCondition(input.condition);
      node.max = int(input.max, { min: 1, max: LIMITS.loop, fallback: 100, name: '최대 반복 횟수' });
      break;
    }
    case 'wait': {
      const mode = ['delay', 'until', 'condition'].includes(input.mode) ? input.mode : 'delay';
      node.mode = mode;
      if (mode === 'delay') node.delaySec = int(input.delaySec, { min: 1, max: 7 * 86_400, fallback: 60, name: '대기 시간' });
      if (mode === 'until') { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.at ?? '')) throw bad(`${where}: 기다릴 시각을 HH:MM으로 입력하세요.`); node.at = input.at; }
      if (mode === 'condition') Object.assign(node, {
        condition: cleanCondition(input.condition),
        intervalSec: int(input.intervalSec, { min: 1, max: 3600, fallback: 10, name: '확인 간격' }),
        timeoutSec: int(input.timeoutSec, { min: 0, max: 7 * 86_400, fallback: 600, name: '대기 제한 시간' })
      });
      break;
    }
    case 'ask': {
      const options = (Array.isArray(input.options) ? input.options : []).slice(0, LIMITS.options), ids = new Set(['text', 'timeout']);
      node.text = template(input.text, 2000, '질문', where);
      node.options = options.map((item, index) => {
        const option = object(item), id = NODE_ID.test(option.id ?? '') && !ids.has(option.id) ? option.id : `o${index + 1}`;
        if (ids.has(id)) throw bad(`${where}: 선택지 id가 겹칩니다.`);
        ids.add(id);
        const label = line(option.label, 40);
        if (!label) throw bad(`${where}: 선택지 ${index + 1}의 글자를 입력하세요.`);
        return { id, label };
      });
      node.input = bool(input.input);
      if (!node.options.length && !node.input) throw bad(`${where}: 선택지를 넣거나 직접 입력을 켜세요.`);
      // 0: waits until answered (a stop of the run ends it).
      node.timeoutSec = int(input.timeoutSec, { max: 30 * 86_400, fallback: 0, name: '기다리는 시간' });
      node.phone = bool(input.phone, true);
      break;
    }
    case 'notify':
      Object.assign(node, { title: template(input.title ?? '', 120, '제목', where, { required: false }), text: template(input.text, 1000, '내용', where), phone: bool(input.phone) });
      break;
    case 'set': {
      const list = Array.isArray(input.assign) ? input.assign : [];
      if (!list.length) throw bad(`${where}: 바꿀 변수를 넣으세요.`);
      node.assign = list.slice(0, 20).map(item => {
        const entry = object(item);
        if (!VAR_NAME.test(entry.var ?? '')) throw bad(`${where}: 변수 이름은 영문자로 시작하는 영문, 숫자, _ 입니다(실행 사이에 남기려면 state.이름).`);
        return { var: entry.var, op: ASSIGN_OPS.includes(entry.op) ? entry.op : 'set', value: template(String(entry.value ?? ''), 2000, '값', where, { required: false }) };
      });
      break;
    }
    case 'join': node.mode = input.mode === 'any' ? 'any' : 'all'; break;
    case 'finish': Object.assign(node, { status: input.status === 'failure' ? 'failure' : 'success', message: template(input.message ?? '', 300, '메시지', where, { required: false }) }); break;
    case 'issue.find': {
      const query = object(input.query), sort = object(input.sort);
      Object.assign(node, {
        db: dbOf(input.db, where),
        query: {
          status: (Array.isArray(query.status) ? query.status : []).filter(item => NODE_ID.test(item)).slice(0, 20),
          ...(typeof query.mine === 'boolean' && { mine: query.mine }),
          ...(typeof query.open === 'boolean' && { open: query.open }),
          text: template(query.text ?? '', 300, '찾을 글', where, { required: false }),
          key: template(query.key ?? '', 300, '바깥 키', where, { required: false })
        },
        sort: { field: line(sort.field, 40) || 'updatedAt', dir: sort.dir === 'asc' ? 'asc' : 'desc' },
        limit: int(input.limit, { min: 1, max: 200, fallback: 50, name: '개수' })
      });
      break;
    }
    case 'issue.save': {
      const set = object(input.set), fields = object(set.fields);
      if (Object.keys(fields).length > 40) throw bad(`${where}: 필드는 40개까지 넣을 수 있습니다.`);
      const text = (key, max, name) => set[key] === undefined ? undefined : template(String(set[key]), max, name, where, { required: false });
      const made = { title: text('title', 500, '제목'), body: text('body', 50_000, '본문'), status: text('status', 200, '상태'), priority: text('priority', 40, '중요도'), due: text('due', 200, '기한'), next: text('next', 500, '다음 행동'), sources: text('sources', 20_000, '출처') };
      Object.assign(node, {
        db: dbOf(input.db, where),
        // Which issue: the run's own (${issue.id}), one with this outside key (made when none has it), or always a new one.
        match: ['issue', 'key', 'new'].includes(input.match) ? input.match : 'key',
        key: template(input.key ?? '', 300, '바깥 키', where, { required: false }),
        set: { ...Object.fromEntries(Object.entries(made).filter(([, value]) => value !== undefined)), fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => { if (!NODE_ID.test(key)) throw bad(`${where}: 필드 id "${line(key, 40)}"가 올바르지 않습니다.`); return [key, template(String(value ?? ''), 5000, `필드 ${key}`, where, { required: false })]; })) }
      });
      if (node.match === 'key' && !node.key.trim()) throw bad(`${where}: 바깥 키로 찾으려면 키를 입력하세요(예: \${loop.item|json:key}).`);
      break;
    }
    case 'issue.remove': Object.assign(node, { db: dbOf(input.db, where), issue: template(input.issue ?? '${issue.id}', 300, '이슈', where) }); break;
    case 'issue.note': Object.assign(node, { db: dbOf(input.db, where), issue: template(input.issue ?? '${issue.id}', 300, '이슈', where), text: template(input.text, 4000, '기록', where) }); break;
    case 'issue.ask': {
      const options = (Array.isArray(input.options) ? input.options : []).map(item => line(item, 60)).filter(Boolean).slice(0, LIMITS.options);
      Object.assign(node, { db: dbOf(input.db, where), issue: template(input.issue ?? '${issue.id}', 300, '이슈', where), text: template(input.text, 2000, '질문', where), options, input: bool(input.input, true) });
      break;
    }
    case 'issue.draft': {
      if (!DRAFT_CHANNELS.includes(input.channel)) throw bad(`${where}: 초안 종류를 고르세요.`);
      Object.assign(node, {
        db: dbOf(input.db, where), issue: template(input.issue ?? '${issue.id}', 300, '이슈', where), channel: input.channel,
        title: template(input.title ?? '', 200, '제목', where, { required: false }), to: template(input.to ?? '', 1000, '받는 곳', where, { required: false }),
        subject: template(input.subject ?? '', 500, '메일 제목', where, { required: false }), body: template(input.body, 100_000, '초안', where),
        target: template(input.target ?? '', 4000, '대상', where, { required: false })
      });
      break;
    }
    default: break;
  }
  return node;
}

// The stored shape of a workflow, or INVALID_INPUT naming what is wrong. `dbs`: the issue DB ids that exist (an issue node or trigger must name one).
export function cleanWorkflow(input, { by = 'user', previous = null, newId, now = Date.now(), dbs = null } = {}) {
  const value = object(input);
  if (by === 'agent' && previous && hasBypass(previous)) throw fault('FORBIDDEN', 'Bypass 모드인 노드가 있는 워크플로는 사용자만 바꿀 수 있습니다.', 403);
  const name = line(value.name, LIMITS.name);
  if (!name) throw bad('이름을 입력하세요.');
  const scope = scopeOf(value.scope);
  const list = Array.isArray(value.nodes) ? value.nodes : [], links = Array.isArray(value.edges) ? value.edges : [];
  if (list.length > LIMITS.nodes) throw bad(`노드는 ${LIMITS.nodes}개까지 넣을 수 있습니다.`);
  if (links.length > LIMITS.edges) throw bad(`연결은 ${LIMITS.edges}개까지 넣을 수 있습니다.`);
  const names = new Set(), byId = new Map();
  const nodes = list.map(item => cleanNode(item, { names, by, scope, previous: previous?.nodes?.find(node => node.id === item?.id) ?? null }));
  for (const node of nodes) { if (byId.has(node.id)) throw bad(`노드 id "${node.id}"가 겹칩니다.`); byId.set(node.id, node); }
  if (nodes.filter(node => node.type === 'start').length !== 1) throw bad('시작 노드가 하나 있어야 합니다.');
  if (nodes.filter(node => node.type === 'failure').length > 1) throw bad('실패 노드는 하나만 둘 수 있습니다.');
  // Two session nodes may not open the same tag; an AI node must send to a tag some session node opens.
  const tags = new Set();
  for (const node of nodes.filter(item => item.type === 'session')) { if (tags.has(node.tag)) throw bad(`세션 태그 "${node.tag}"${josa(node.tag, '을/를')} 여는 노드가 둘입니다.`); tags.add(node.tag); }
  for (const node of nodes.filter(item => item.type === 'ai' && item.target === 'session')) if (!tags.has(node.tag)) throw bad(`AI 노드가 보낼 세션 "${node.tag}"${josa(node.tag, '을/를')} 여는 세션 노드가 없습니다.`);
  const seen = new Set();
  const edges = links.map((item, index) => {
    const edge = object(item), from = byId.get(edge.from), to = byId.get(edge.to);
    if (!from || !to) throw bad('연결이 없는 노드를 가리킵니다.');
    const handles = handlesOf(from), handle = typeof edge.handle === 'string' && edge.handle ? edge.handle : handles[0];
    if (!handles.includes(handle)) throw bad(`노드 "${from.label || from.name || from.id}"에서는 그 연결을 낼 수 없습니다.`);
    if (EVENTS.includes(to.type)) throw bad('시작 노드와 실패 노드로 들어가는 연결은 둘 수 없습니다.');
    const key = `${from.id}\0${handle}\0${to.id}`;
    if (seen.has(key)) throw bad('같은 연결이 두 번 있습니다.');
    seen.add(key);
    return { id: NODE_ID.test(edge.id ?? '') ? edge.id : `e${index + 1}`, from: from.id, handle, to: to.id, ...(edge.max !== undefined && edge.max !== null && edge.max !== '' && { max: int(edge.max, { min: 1, max: LIMITS.loop, name: '반복 횟수' }) }) };
  });
  if (new Set(edges.map(edge => edge.id)).size !== edges.length) throw bad('연결 id가 겹칩니다.');
  // Every cycle must pass a loop node (it counts its turns) or an edge that says how many times it may be taken.
  const free = new Map(nodes.map(node => [node.id, []]));
  for (const edge of edges) if (!edge.max && byId.get(edge.to).type !== 'loop') free.get(edge.from).push(edge.to);
  const state = new Map();
  const visit = id => {
    state.set(id, 1);
    for (const next of free.get(id)) {
      if (state.get(next) === 1) throw bad(`되돌아가는 연결은 반복 노드로 잇거나 최대 반복 횟수를 정하세요("${byId.get(next).label || byId.get(next).name || next}" 근처).`);
      if (!state.has(next)) visit(next);
    }
    state.set(id, 2);
  };
  for (const node of nodes) if (!state.has(node.id)) visit(node.id);
  // What a condition or a text reads must be a named node of this workflow.
  for (const node of nodes) {
    const read = [...[node.condition, ...(node.branches ?? []).map(item => item.condition)].filter(Boolean).flatMap(conditionNodes), ...templateNodes(JSON.stringify(node))];
    for (const ref of read) if (!names.has(ref)) throw bad(`노드 "${node.label || node.name || node.id}"${josa(node.label || node.name || node.id, '이/가')} 없는 노드 "${ref}"${josa(ref, '을/를')} 읽습니다.`);
  }
  const settings = object(value.settings);
  const triggers = (Array.isArray(object(value.triggers).issue) ? value.triggers.issue : []).slice(0, LIMITS.triggers).map(item => {
    const trigger = object(item);
    if (!ISSUE_EVENTS.includes(trigger.on)) throw bad('이슈 이벤트를 고르세요(만들어짐, 상태 바뀜, 답함).');
    return { db: dbOf(trigger.db, '이슈 이벤트'), on: trigger.on, ...(trigger.on === 'status' && NODE_ID.test(trigger.status ?? '') && { status: trigger.status }) };
  });
  if (dbs) for (const db of [...triggers.map(item => item.db), ...nodes.filter(node => node.db).map(node => node.db)]) if (!dbs.has(db)) throw bad('없는 이슈 DB를 가리킵니다. 이슈 DB를 먼저 만드세요.');
  const vars = (Array.isArray(value.vars) ? value.vars : []).slice(0, LIMITS.vars).map(item => {
    const entry = object(item);
    if (!NAME.test(entry.name ?? '')) throw bad('변수 이름은 영문자로 시작하는 영문, 숫자, _ 입니다.');
    return { name: entry.name, value: String(entry.value ?? '').slice(0, 2000) };
  });
  return {
    id: previous?.id ?? (ID.test(value.id ?? '') ? value.id : newId()),
    name, scope,
    ...(ICON.test(value.icon ?? '') && { icon: value.icon }),
    ...(COLOR.test(value.color ?? '') && { color: value.color }),
    description: line(value.description, LIMITS.text),
    // For the AI agents that read or change it later: why it was made, what was asked and when.
    notes: body(value.notes ?? '', LIMITS.notes, 'AI 참고 사항', { required: false }).trim(),
    settings: {
      concurrent: bool(settings.concurrent),
      cooldownSec: int(settings.cooldownSec, { max: 30 * 86_400, fallback: 0, name: '쿨다운' }),
      issueCooldownMin: int(settings.issueCooldownMin, { max: 7 * 1440, fallback: 30, name: '같은 이슈 다시 실행 간격' }),
      timeoutSec: int(settings.timeoutSec, { max: 7 * 86_400, fallback: 0, name: '전체 제한 시간' }),
      notifyFailure: bool(settings.notifyFailure, true)
    },
    triggers: { issue: triggers },
    nodes, edges, vars,
    createdBy: previous?.createdBy ?? (by === 'agent' ? 'agent' : 'user'),
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    order: Number.isFinite(value.order) ? value.order : previous?.order ?? now
  };
}

export const hasBypass = workflow => (workflow?.nodes ?? []).some(node => node.mode === 'bypass');
// The issue DBs a workflow reads or writes (its issue nodes and its issue events).
export const workflowDbs = workflow => [...new Set([...(workflow.triggers?.issue ?? []).map(item => item.db), ...workflow.nodes.filter(node => node.db).map(node => node.db)])];
// The folder a node runs in: its own, else its workflow's project, else the home folder.
export const workFolder = (workflow, node, home) => node?.cwd || node?.folder || (workflow.scope.type === 'project' ? workflow.scope.root : home);

// A change to only some of a workflow (sched/workflow/patch), merged into what is stored, which is then checked whole as on a save: an object merges
// key by key, null takes a field away, any other value (an array too) replaces. A list whose items have an id (nodes, edges, branches) merges item
// by item when the change's items have ids too: a known id is merged, a new one is added at the end, { id, remove: true } goes.
const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const byIds = items => Array.isArray(items) && items.length > 0 && items.every(item => plain(item) && typeof item.id === 'string' && item.id);
export function mergePatch(base, change, depth = 0) {
  if (depth > 12) throw fault('INVALID_INPUT', '바꿀 내용이 너무 깊습니다.');
  if (Array.isArray(change) && Array.isArray(base) && byIds(change) && base.every(item => plain(item) && typeof item.id === 'string')) {
    const out = base.map(item => ({ ...item }));
    for (const item of change) {
      const at = out.findIndex(entry => entry.id === item.id);
      if (item.remove === true) { if (at >= 0) out.splice(at, 1); continue; }
      if (at >= 0) out[at] = mergePatch(out[at], item, depth + 1); else out.push(item);
    }
    return out;
  }
  if (!plain(change) || !plain(base)) return change;
  const out = { ...base };
  for (const [key, value] of Object.entries(change)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (value === null) delete out[key];
    else out[key] = plain(value) && plain(out[key]) ? mergePatch(out[key], value, depth + 1) : Array.isArray(value) ? mergePatch(out[key], value, depth + 1) : value;
  }
  return out;
}
