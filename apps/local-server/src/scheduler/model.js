// What a scheduler Command is (docs/SCHEDULER.md), checked the same way whoever saves it: the window, a remote device, an agent's MCP tool, a plugin.
// `clean(input, { by, previous })` returns the stored shape or throws INVALID_INPUT with a message the editor shows as it is.
//   kinds:
//     shell    a script run once (inline text or a script file), its output kept as the run's log, or typed into a terminal tab
//     service  a script that keeps running until it is turned off (an ssh port forward), any number of instances when `multi`
//     ade      steps that call ADE's own tools (ade_control, agent_bus) or a plugin's MCP tools, without an AI
//     chat     an AI chat that gets a fixed prompt: provider, model, effort, mode, account, folder, session, noSubagents
//     workflow a graph of other Commands, waits, branches and joins (workflow.js)
//   once:   for every kind but service: whether a run may start while another still runs, and the cooldown from a run's start
//   notify: OS (and phone) notice when a run ends well or badly, and when an AI chat run's result asks the person something
//   job:    { auto, autoSince } for every kind but service: a Job card that names this Command (its jobType) starts it by itself
// Bypass (every tool call allowed without asking) is the user's own choice: an agent may neither save it nor change a Command that has it.
import path from 'node:path';
import { fault } from '../files.js';
import { cleanWorkflow } from './workflow.js';
import { josa } from './josa.js';

export const KINDS = ['shell', 'service', 'ade', 'chat', 'workflow'];
export const ONCE_KINDS = ['shell', 'ade', 'chat', 'workflow'];
export const AGENTS = ['claude', 'codex', 'cursor'];
export const MODES = ['plan', 'ask', 'auto', 'bypass'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// An AI chat Command's whole-turn limit when it does not set one (minutes).
export const CHAT_TIMEOUT_MIN = 30;
export const BUILTIN_SERVERS = ['ade_control', 'agent_bus'];
export const LIMITS = { commands: 200, steps: 30, env: 40, args: 40, script: 100_000, prompt: 50_000, name: 60, text: 300, notes: 4000, depth: 8 };
const ID = /^[A-Za-z0-9-]{8,64}$/;
const MODEL = { claude: /^[\w.\[\]-]{1,100}$/, codex: /^[\w.\[\]-]{1,100}$/, cursor: /^[\w.\[\],=:-]{1,200}$/ };
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const MCP_NAME = /^[a-z][a-z0-9_]{1,39}$/, TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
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

// A script: typed into the Command (`inline`), or a file run with the interpreter its extension names (`file`).
function script(value, kind) {
  const input = object(value), source = input.source === 'file' ? 'file' : 'inline';
  const env = object(input.env), envNames = Object.keys(env);
  if (envNames.length > LIMITS.env) throw bad(`환경 변수는 ${LIMITS.env}개까지 넣을 수 있습니다.`);
  const cleanEnv = Object.fromEntries(envNames.map(name => {
    if (!ENV_NAME.test(name)) throw bad(`환경 변수 이름 "${line(name, 40)}"${josa(line(name, 40), '이/가')} 올바르지 않습니다.`);
    if (typeof env[name] !== 'string' || env[name].length > 8192 || env[name].includes('\0')) throw bad(`환경 변수 ${name}의 값이 올바르지 않습니다.`);
    return [name, env[name]];
  }));
  const args = Array.isArray(input.args) ? input.args : [];
  if (args.length > LIMITS.args || args.some(item => typeof item !== 'string' || item.length > 4096 || item.includes('\0'))) throw bad('스크립트 인자가 올바르지 않습니다.');
  return {
    source,
    ...(source === 'inline' ? { script: body(input.script, LIMITS.script, '스크립트') } : { file: folder(input.file, '스크립트 파일', { required: true }), args: [...args] }),
    shell: typeof input.shell === 'string' && input.shell.length <= 4096 && !input.shell.includes('\0') ? input.shell : '',
    cwd: folder(input.cwd, '작업 폴더'),
    env: cleanEnv,
    // 0: no limit. A run once stops at 10 minutes unless told otherwise; a service runs until it is turned off.
    timeoutSec: int(input.timeoutSec, { min: 0, max: 7 * 86_400, fallback: kind === 'service' ? 0 : 600, name: '제한 시간' }),
    terminal: bool(input.terminal)
  };
}

function step(value, index) {
  const input = object(value), server = line(input.server, 40), tool = line(input.tool, 128);
  if (!MCP_NAME.test(server)) throw bad(`${index + 1}번째 단계의 MCP 서버가 올바르지 않습니다.`);
  if (!TOOL_NAME.test(tool)) throw bad(`${index + 1}번째 단계의 도구 이름이 올바르지 않습니다.`);
  const args = input.args === undefined ? {} : input.args;
  if (!args || typeof args !== 'object' || Array.isArray(args) || JSON.stringify(args).length > 50_000) throw bad(`${index + 1}번째 단계의 인자는 JSON 객체여야 합니다.`);
  return { server, tool, args: structuredClone(args), waitMs: int(input.waitMs, { min: 0, max: 3_600_000, fallback: 0, name: '단계 뒤 대기' }), onFail: input.onFail === 'continue' ? 'continue' : 'stop' };
}

function chat(value, scope, { by, previous }) {
  const input = object(value), agent = input.agent;
  if (!AGENTS.includes(agent)) throw bad('AI 에이전트를 고르세요.');
  const mode = input.mode ?? 'auto';
  if (!MODES.includes(mode)) throw bad('모드를 고르세요.');
  if (mode === 'ask' && agent !== 'cursor') throw bad('질문 모드는 Cursor에서만 쓸 수 있습니다.');
  // Bypass runs every tool call without asking: only a person picks it (agent-made Commands cannot), and an agent cannot reword one that has it.
  if (by === 'agent' && previous?.chat?.mode === 'bypass') throw fault('FORBIDDEN', 'Bypass 모드인 Command는 사용자만 바꿀 수 있습니다.', 403);
  if (by === 'agent' && mode === 'bypass') throw bad('Bypass 모드는 사용자가 직접 저장해야 합니다.');
  const model = input.model === undefined || input.model === '' ? '' : String(input.model);
  if (model && !MODEL[agent].test(model)) throw bad('모델 이름이 올바르지 않습니다.');
  const effort = input.effort === undefined || input.effort === '' ? '' : String(input.effort);
  if (effort && (agent === 'cursor' || !EFFORTS.includes(effort))) throw bad(agent === 'cursor' ? 'Cursor는 Effort를 고를 수 없습니다.' : 'Effort가 올바르지 않습니다.');
  return {
    agent, model, effort, mode,
    account: typeof input.account === 'string' && /^[\w-]{0,64}$/.test(input.account) ? input.account : '',
    // A project Command runs in its project unless it names a folder; a global one must name one.
    folder: folder(input.folder, '채팅 폴더', { required: scope.type === 'global' }),
    worktree: bool(input.worktree),
    prompt: body(input.prompt, LIMITS.prompt, '프롬프트'),
    session: input.session === 'reuse' ? 'reuse' : 'new',
    // Told in the prompt not to hand work to sub-agents or background tasks, which a turn that ends first would leave unfinished.
    noSubagents: bool(input.noSubagents),
    // How long a question or an approval card may wait for the person before the turn is stopped and the run fails.
    waitMin: int(input.waitMin, { min: 1, max: 24 * 60, fallback: 30, name: '응답 대기 시간' }),
    // The whole turn: 0 is no limit. A Command that does not say gets 30 minutes, so a stuck turn ends instead of staying "running".
    timeoutMin: int(input.timeoutMin, { min: 0, max: 24 * 60, fallback: CHAT_TIMEOUT_MIN, name: '제한 시간' })
  };
}

function notice(value) {
  const input = object(value);
  return { confirm: bool(input.confirm), confirmText: line(input.confirmText, LIMITS.text), notify: bool(input.notify), notifyText: line(input.notifyText, LIMITS.text) };
}

export function clean(input, { by = 'user', previous = null, newId, now = Date.now(), depth = 0 } = {}) {
  if (depth >= LIMITS.depth) throw bad(`Command는 맨 위부터 ${LIMITS.depth}단계까지 둘 수 있습니다.`);
  const value = object(input), kind = value.kind;
  if (!KINDS.includes(kind)) throw bad('Command 종류를 고르세요.');
  if (previous && previous.kind !== kind) throw bad('Command 종류는 바꿀 수 없습니다. 새로 만드세요.');
  const name = line(value.name, LIMITS.name);
  if (!name) throw bad('이름을 입력하세요.');
  const scope = scopeOf(value.scope);
  const command = {
    id: previous?.id ?? (ID.test(value.id ?? '') ? value.id : newId()),
    name, kind, scope,
    ...(ICON.test(value.icon ?? '') && { icon: value.icon }),
    ...(COLOR.test(value.color ?? '') && { color: value.color }),
    description: line(value.description, LIMITS.text),
    // For the AI agents that read or change it later: why it was made, what was asked and when (several lines; the window shows them in the editor).
    notes: body(value.notes ?? '', LIMITS.notes, 'AI 참고 사항', { required: false }).trim(),
    // `attention`: an AI chat run's result asks the person to look (result.js); it has its own notice so a Command may stay quiet otherwise.
    notify: { success: bool(object(value.notify).success), failure: bool(object(value.notify).failure, true), attention: bool(object(value.notify).attention, true) },
    createdBy: previous?.createdBy ?? (by === 'agent' ? 'agent' : 'user'),
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    order: Number.isFinite(value.order) ? value.order : previous?.order ?? now
  };
  if (ONCE_KINDS.includes(kind)) {
    const once = object(value.once);
    command.once = { concurrent: bool(once.concurrent), cooldownSec: int(once.cooldownSec, { min: 0, max: 30 * 86_400, fallback: 0, name: '쿨다운' }) };
    // A Job card naming this Command (jobs.js) starts it by itself once a report lists the task (executor.js queueJobs). Only tasks first reported
    // after it was turned on: `autoSince` is when, kept while it stays on.
    const job = object(value.job);
    if (bool(job.auto)) command.job = { auto: true, autoSince: previous?.job?.auto && Number.isFinite(previous.job.autoSince) ? previous.job.autoSince : now };
  }
  if (kind === 'shell') command.shell = script(value.shell, 'shell');
  if (kind === 'service') {
    const service = object(value.service), restart = object(service.restart);
    command.service = {
      ...script(service, 'service'),
      multi: bool(service.multi),
      restart: { on: bool(restart.on), delaySec: int(restart.delaySec, { min: 1, max: 3600, fallback: 5, name: '재시작 간격' }), max: int(restart.max, { min: 1, max: 1000, fallback: 5, name: '재시작 횟수' }) },
      on: notice(service.on), off: notice(service.off)
    };
  }
  if (kind === 'ade') {
    const ade = object(value.ade), steps = Array.isArray(ade.steps) ? ade.steps : [];
    if (!steps.length) throw bad('단계를 하나 이상 넣으세요.');
    if (steps.length > LIMITS.steps) throw bad(`단계는 ${LIMITS.steps}개까지 넣을 수 있습니다.`);
    // Window tools act on a project's window: a project Command's own, else the one named here, else the window's active project.
    command.ade = { project: scope.type === 'project' ? '' : folder(ade.project, '대상 프로젝트'), steps: steps.map(step) };
  }
  if (kind === 'chat') command.chat = chat(value.chat, scope, { by, previous });
  if (kind === 'workflow') command.workflow = cleanWorkflow(value.workflow, { previous: previous?.workflow });
  // Sub-commands live inside this one (tree.js). Omitting `children` keeps the ones already stored; sending a list replaces them.
  const listed = Array.isArray(value.children) ? value.children : value.children === undefined && previous?.children?.length ? previous.children : [];
  if (value.children !== undefined && !Array.isArray(value.children)) throw bad('하위 Command가 올바르지 않습니다.');
  if (listed.length) {
    command.children = listed.map(child => {
      const prior = previous?.children?.find(item => item?.id && item.id === child?.id) ?? null;
      const kept = Number.isFinite(child?.updatedAt) ? child.updatedAt : now;
      // Preserving stored sub-commands (the field was omitted) must not re-apply the caller's limits, so an agent
      // editing the parent does not trip the Bypass guard of a sub-command it did not send.
      return clean(child, { by: value.children === undefined ? 'user' : by, previous: prior, newId, now: prior ? prior.updatedAt : kept, depth: depth + 1 });
    });
  }
  return command;
}

// The folder a Command runs in: its own setting, else its project's root, else the home folder.
export const workFolder = (command, home) => command.shell?.cwd || command.service?.cwd || command.chat?.folder || (command.scope.type === 'project' ? command.scope.root : home);
