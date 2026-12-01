// The orchestrator's view of the open chats (docs/ORCHESTRATOR.md): what each chat is doing, what looks wrong with it (stopped mid-turn, waiting on
// the user, "done" with nothing committed or pushed), what the user asked for in every chat, and what waits on the user. The window's orchestrator
// panel and the built-in orchestrator plugin both read it (route `orchestrator/overview`), so they always agree. Pure over each chat's events and
// state, plus a few `git` reads per chat folder.
import { execFile } from 'node:child_process';

export const ORCHESTRATOR_DEFAULTS = Object.freeze({ auto: false, done: 'push', prBase: '', note: '', hourlyCap: 20, stallMinutes: 10 });
export const DONE_POLICIES = ['report', 'commit', 'push', 'pr'];
// Settings > orchestrator (app settings `orchestrator`), trusted no further than type and range.
export function orchestratorSettings(value) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {}, out = { ...ORCHESTRATOR_DEFAULTS };
  if (typeof input.auto === 'boolean') out.auto = input.auto;
  if (DONE_POLICIES.includes(input.done)) out.done = input.done;
  if (typeof input.prBase === 'string' && /^[\w./-]{0,100}$/.test(input.prBase)) out.prBase = input.prBase;
  if (typeof input.note === 'string') out.note = input.note.slice(0, 1000);
  if (Number.isInteger(input.hourlyCap)) out.hourlyCap = Math.min(120, Math.max(1, input.hourlyCap));
  if (Number.isInteger(input.stallMinutes)) out.stallMinutes = Math.min(120, Math.max(2, input.stallMinutes));
  return out;
}
export const validOrchestratorSettings = value => value === undefined || (value && typeof value === 'object' && !Array.isArray(value) && JSON.stringify(orchestratorSettings(value)) === JSON.stringify({ ...ORCHESTRATOR_DEFAULTS, ...value }));

const clip = (text, max) => { const flat = String(text ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
const answerText = event => (event.blocks ?? []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n').trim();
// What the user typed (not a bus message, a plugin's or ADE's own text, or a slash command).
const typed = event => (event.kind === 'user' || (event.kind === 'steer' && event.phase === 'queued')) && !event.by && typeof event.text === 'string' && event.text.trim() && !event.text.startsWith('[ADE agent bus') && !event.text.trim().startsWith('/');
// The answer asks the user something: its last line is a question, or it ends with a choice form (ui blocks).
const asks = text => { const tail = text.trim().split('\n').filter(line => line.trim() && !line.startsWith('```')).at(-1) ?? ''; return /[?？]\s*\**\s*$/.test(tail) || /"form"/.test(text.slice(-1500)); };

// One pass over a chat's events: the user's requests and how each ended, the chat's last turn whoever started it (the user, the orchestrator, another
// agent), the last answer and result, and the time of the last event.
export function digestEvents(events) {
  const requests = [];
  let turn = null, lastAnswer = null, lastResult = null, lastEventAt = 0, limitStop = null, error = null;
  for (const event of events) {
    if (Number.isFinite(event.at)) lastEventAt = Math.max(lastEventAt, event.at);
    if (event.kind === 'user' && typeof event.text === 'string' && event.text.trim()) { turn = { at: event.at ?? 0, state: 'working' }; limitStop = null; error = null; }
    if (typed(event)) { requests.push({ at: event.at ?? 0, text: event.text.trim(), state: 'working' }); limitStop = null; error = null; continue; }
    if (event.kind === 'message' && event.role !== 'user' && !event.parentToolUseId) { const text = answerText(event); if (text) lastAnswer = { at: event.at ?? 0, text }; }
    else if (event.kind === 'result') {
      lastResult = { at: event.at ?? 0, status: event.status === 'success' ? 'success' : event.status || 'failed' };
      const open = requests.findLast(request => request.state === 'working'), state = lastResult.status === 'success' ? 'done' : 'failed';
      if (open) open.state = state;
      if (turn) turn.state = state;
    } else if (event.kind === 'limit_stop') limitStop = { at: event.at ?? 0, rule: String(event.rule ?? '') };
    else if (event.kind === 'error') error = { at: event.at ?? 0, message: clip(event.message, 200) };
  }
  return { requests, turn, lastAnswer, lastResult, lastEventAt, limitStop, error };
}

// What looks wrong with one chat. `git` is null when its folder is not a git repository (or could not be read).
export function judge({ status, digest, git, approvals = 0 }, { now = Date.now(), stallMinutes = ORCHESTRATOR_DEFAULTS.stallMinutes } = {}) {
  const flags = [], idle = status === 'idle', finished = Boolean(digest.turn) && digest.turn.state !== 'working';
  if (status === 'attention' || approvals > 0) flags.push('approval');
  if (status === 'working' && digest.lastEventAt && now - digest.lastEventAt > stallMinutes * 60_000) flags.push('stalled');
  if (idle && digest.limitStop) flags.push('limit');
  if (idle && (digest.error || digest.lastResult?.status === 'failed') && !digest.limitStop) flags.push('error');
  if (idle && finished && digest.lastAnswer && digest.lastAnswer.at >= digest.turn.at && asks(digest.lastAnswer.text)) flags.push('question');
  if (idle && finished && git?.dirty > 0) flags.push('uncommitted');
  if (idle && finished && git?.unpushed > 0) flags.push('unpushed');
  return flags;
}

const git = (cwd, args) => new Promise(resolve => execFile('git', ['-C', cwd, ...args], { windowsHide: true, timeout: 8000, maxBuffer: 1 << 20 }, (error, stdout) => resolve(error ? null : stdout)));
// Branch, uncommitted files, and commits no remote has (a branch never pushed counts too). No remote at all: nothing counts as unpushed.
export async function gitState(cwd) {
  const status = await git(cwd, ['status', '--porcelain=v2', '--branch', '--untracked-files=normal']);
  if (status === null) return null;
  const lines = status.split('\n'), head = lines.find(line => line.startsWith('# branch.head '))?.slice(14) ?? '';
  const dirty = lines.filter(line => line && !line.startsWith('#')).length;
  const remotes = (await git(cwd, ['remote']))?.trim();
  const unpushed = remotes && head !== '(detached)' ? Number((await git(cwd, ['rev-list', '--count', 'HEAD', '--not', '--remotes']))?.trim()) || 0 : 0;
  return { branch: head, dirty, unpushed, upstream: lines.find(line => line.startsWith('# branch.upstream '))?.slice(18) ?? '' };
}

// Every chat of `projects` (each { id, root, chats: Map }), newest problems first. `skip`: the orchestrator chat itself is not watched.
export async function overview(projects, { now = Date.now(), settings = ORCHESTRATOR_DEFAULTS, gitOf = gitState, tabOf = () => null } = {}) {
  const agents = [], waiting = [], requests = [], folders = new Map();
  for (const project of projects) {
    for (const [id, chat] of project.chats) {
      const state = chat.state(), replay = chat.replay(0), digest = digestEvents(replay.events);
      const role = chat.role?.() ?? '', folder = state.worktreeInfo?.path || state.cwd || chat.cwd;
      if (!folders.has(folder)) folders.set(folder, gitOf(folder).catch(() => null));
      const repo = await folders.get(folder), approvals = replay.approvals ?? [];
      const flags = role === 'orchestrator' ? [] : judge({ status: state.status, digest, git: repo, approvals: approvals.length }, { now, stallMinutes: settings.stallMinutes });
      const tab = tabOf(project, id), last = digest.requests.at(-1);
      agents.push({ id, projectId: project.id, project: project.name, ...(tab && { tabId: tab.id, ...(tab.title && { tabTitle: tab.title }) }), agent: chat.agent, title: state.chatTitle || '', status: state.status, ...(role && { role }),
        permissionMode: state.permissionMode, startedAt: state.startedAt, lastEventAt: digest.lastEventAt, turnAt: digest.turn?.at ?? 0, flags, git: repo,
        lastRequest: last ? { at: last.at, text: clip(last.text, 240), state: last.state } : null, lastAnswer: digest.lastAnswer ? { at: digest.lastAnswer.at, text: clip(digest.lastAnswer.text, 400) } : null,
        ...(digest.limitStop && { limit: digest.limitStop }), ...(digest.error && { error: digest.error }) });
      if (role === 'orchestrator') continue;
      for (const approval of approvals) waiting.push({ chatId: id, projectId: project.id, kind: 'approval', requestId: approval.requestId, tool: String(approval.tool ?? ''), text: clip(approval.question ?? approval.input?.command ?? approval.input?.description ?? approval.input?.file_path ?? JSON.stringify(approval.input ?? {}), 240), at: approval.at ?? 0 });
      if (flags.includes('question')) waiting.push({ chatId: id, projectId: project.id, kind: 'question', text: clip(digest.lastAnswer.text.slice(-600), 300), at: digest.lastAnswer.at });
      for (const request of digest.requests.slice(-10)) requests.push({ chatId: id, projectId: project.id, at: request.at, text: clip(request.text, 240),
        state: request === last && request.state === 'done' && (flags.includes('uncommitted') || flags.includes('unpushed')) ? 'unfinished' : request.state });
    }
  }
  const weight = agent => agent.flags.length ? 0 : agent.status === 'working' ? 1 : 2;
  agents.sort((a, b) => weight(a) - weight(b) || b.lastEventAt - a.lastEventAt);
  requests.sort((a, b) => b.at - a.at);
  return { at: now, settings, agents, waiting: waiting.sort((a, b) => a.at - b.at), requests: requests.slice(0, 60) };
}

// The last `limit` messages of a chat as text: what the user (or another agent, or ADE) sent and the agent's answers, newest last, each cut at 4000 characters.
export function transcriptTail(events, limit = 8) {
  const out = [];
  for (let i = events.length - 1; i >= 0 && out.length < limit; i--) {
    const event = events[i];
    if (event.kind === 'user' && typeof event.text === 'string' && event.text.trim()) out.push({ at: event.at ?? 0, from: event.by ? event.by : event.text.startsWith('[ADE agent bus') ? 'agent' : 'user', text: event.text.trim().slice(0, 4000) });
    else if (event.kind === 'message' && event.role !== 'user' && !event.parentToolUseId) { const text = answerText(event); if (text) out.push({ at: event.at ?? 0, from: 'assistant', text: text.slice(0, 4000) }); }
    else if (event.kind === 'result' && event.status !== 'success') out.push({ at: event.at ?? 0, from: 'ade', text: `The turn ended: ${event.status}${event.text ? `, ${clip(event.text, 300)}` : ''}` });
  }
  return out.reverse();
}

// The text a "finish it" request sends to a chat that said it was done (Settings > orchestrator: what to do, plus the user's own note).
export function finishRequest(settings, flags = []) {
  const { done, prBase, note } = orchestratorSettings(settings);
  const steps = {
    report: 'Report the state of your work in one short message: what is done, what is not committed or pushed, and why.',
    commit: 'Commit your finished work now, following this project\'s rules (CLAUDE.md, AGENTS.md and the like: commit author, message style). Do not push.',
    push: 'Commit your finished work now, following this project\'s rules (CLAUDE.md, AGENTS.md and the like: commit author, message style), and push your own working branch. Never push to master, main or stage directly.',
    pr: `Commit your finished work following this project's rules (CLAUDE.md, AGENTS.md and the like), push your own working branch, and open a pull request${prBase ? ` into ${prBase}` : ''}. Do not merge it.`
  };
  const why = flags.includes('uncommitted') ? 'You said your task is done, but your folder still has uncommitted changes.' : flags.includes('unpushed') ? 'You said your task is done, but your commits are not pushed.' : 'Please wrap up your task.';
  return [why, steps[done], 'If something is not finished or you are unsure, say so instead of committing.', ...(note.trim() ? [note.trim()] : []), 'Reply with what you did (commit hash, branch, PR link).'].join(' ');
}
