// The orchestrator's view of the open chats (docs/ORCHESTRATOR.md): what each chat is doing, what looks wrong with it (stopped mid-turn, waiting on
// the user, "done" with nothing committed or pushed), what the user asked for in every chat, and what waits on the user. The window's orchestrator
// panel and the built-in orchestrator plugin both read it (route `orchestrator/overview`), so they always agree. Pure over each chat's events and
// state, plus a few `git` reads per chat folder.
import { execFile } from 'node:child_process';

// `agents`: the user's own rule for which agent, model and effort new chats get ("no codex", "simple work on haiku"), free text the orchestrator
// follows before its own routing guidance (chat-prompt.js); empty means the default policy.
export const ORCHESTRATOR_DEFAULTS = Object.freeze({ auto: false, done: 'push', prBase: '', note: '', agents: '', hourlyCap: 20, stallMinutes: 10 });
export const DONE_POLICIES = ['report', 'commit', 'push', 'pr'];
// What a new orchestrator chat starts on, whatever the project last picked or Settings say for chats: watching and routing is many short turns
// over overviews and transcripts, so a mid model on low effort (Claude Sonnet) answers well and cheaply. The user may switch any one chat; the
// switch stays in that chat and never becomes this default or the project's last pick.
export const ORCHESTRATOR_MODEL = Object.freeze({ claude: Object.freeze({ model: 'sonnet', effort: 'low' }), codex: Object.freeze({ effort: 'low' }), cursor: Object.freeze({}) });
// Settings > orchestrator (app settings `orchestrator`), trusted no further than type and range.
export function orchestratorSettings(value) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {}, out = { ...ORCHESTRATOR_DEFAULTS };
  if (typeof input.auto === 'boolean') out.auto = input.auto;
  if (DONE_POLICIES.includes(input.done)) out.done = input.done;
  if (typeof input.prBase === 'string' && /^[\w./-]{0,100}$/.test(input.prBase)) out.prBase = input.prBase;
  if (typeof input.note === 'string') out.note = input.note.slice(0, 1000);
  if (typeof input.agents === 'string') out.agents = input.agents.slice(0, 500);
  if (Number.isInteger(input.hourlyCap)) out.hourlyCap = Math.min(120, Math.max(1, input.hourlyCap));
  if (Number.isInteger(input.stallMinutes)) out.stallMinutes = Math.min(120, Math.max(2, input.stallMinutes));
  return out;
}
export const validOrchestratorSettings = value => value === undefined || (value && typeof value === 'object' && !Array.isArray(value) && JSON.stringify(orchestratorSettings(value)) === JSON.stringify({ ...ORCHESTRATOR_DEFAULTS, ...value }));

const clip = (text, max) => { const flat = String(text ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
// The end of a text, for answers: their conclusion and their question come last.
const clipEnd = (text, max) => { const flat = String(text ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `…${flat.slice(1 - max)}` : flat; };
const answerText = event => (event.blocks ?? []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n').trim();
// An answer as the panel shows it in a line or two: file and colour chips as their plain text, no markdown marks.
const plain = text => text.replace(/\[\[(?:file|c):([^\]]+?)(?::\d+(?::\d+)?)?\]\]/g, '$1').replace(/```[\w-]*\n?/g, '').replace(/`([^`\n]+)`/g, '$1').replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/^#{1,6}\s+/gm, '');
// What the user typed (not a bus message, a plugin's or ADE's own text, or a slash command).
const typed = event => (event.kind === 'user' || (event.kind === 'steer' && event.phase === 'queued')) && !event.by && typeof event.text === 'string' && event.text.trim() && !event.text.startsWith('[ADE agent bus') && !event.text.trim().startsWith('/');
// The answer asks the user something: its last line is a question, or it ends with a choice form (ui blocks).
const asks = text => { const tail = text.trim().split('\n').filter(line => line.trim() && !line.startsWith('```')).at(-1) ?? ''; return /[?？]\s*\**\s*$/.test(tail) || /"form"/.test(text.slice(-1500)); };

// The task a turn was given, whoever sent it: a bus message (the orchestrator's or another agent's) is its text below the header.
const taskText = text => { const body = text.startsWith('[ADE agent bus') ? text.indexOf('\n---\n') : -1; return body < 0 ? text : text.slice(body + 5); };
// A bus message the orchestrator chat sent (open_agent or agent_bus send_message): ADE's own line above the "---" says so. Below it is the sending
// agent's text, so the same words there count for nothing.
const ORCHESTRATOR_LINE = 'ADE verified: the sender is the orchestrator the user appointed';
const fromOrchestrator = text => text.startsWith('[ADE agent bus') && text.split('\n---\n')[0].split('\n').some(line => line.startsWith(ORCHESTRATOR_LINE));

// One pass over a chat's events: the user's requests and how each ended, the chat's last turn whoever started it (the user, the orchestrator, another
// agent), the last answer and result, the time of the last event, the files its turns changed (paths from the repository top, chat-snapshots.js,
// with when they last changed) and the last few tasks it was given by anyone (what it has been working on, for the orchestrator's routing).
export function digestEvents(events) {
  const requests = [], touched = new Map(), tasks = [];
  let turn = null, lastAnswer = null, lastResult = null, lastEventAt = 0, limitStop = null, error = null;
  for (const event of events) {
    if (Number.isFinite(event.at)) lastEventAt = Math.max(lastEventAt, event.at);
    if (event.kind === 'user' && typeof event.text === 'string' && event.text.trim()) {
      turn = { at: event.at ?? 0, state: 'working', ...(fromOrchestrator(event.text) && { by: 'orchestrator' }) }; limitStop = null; error = null;
      if (!event.text.trim().startsWith('/') && !event.text.startsWith('[ADE orchestrator]')) { tasks.push(event.text.trim()); if (tasks.length > 3) tasks.shift(); }
    }
    if (typed(event)) { requests.push({ at: event.at ?? 0, text: event.text.trim(), state: 'working' }); limitStop = null; error = null; continue; }
    if (event.kind === 'message' && event.role !== 'user' && !event.parentToolUseId) { const text = answerText(event); if (text) lastAnswer = { at: event.at ?? 0, text }; }
    else if (event.kind === 'result') {
      lastResult = { at: event.at ?? 0, status: event.status === 'success' ? 'success' : event.status || 'failed' };
      // A turn ends every request still open in it (a steer adds one to the running turn). Stopped by the user is not a failure.
      const state = lastResult.status === 'success' ? 'done' : lastResult.status === 'interrupted' ? 'stopped' : 'failed';
      for (const request of requests) if (request.state === 'working') request.state = state;
      if (turn) turn.state = state;
    } else if (event.kind === 'limit_stop') limitStop = { at: event.at ?? 0, rule: String(event.rule ?? '') };
    else if (event.kind === 'error') error = { at: event.at ?? 0, message: clip(event.message, 200) };
    else if (event.kind === 'turn_changes') for (const file of event.files ?? []) if (typeof file?.path === 'string') { touched.delete(file.path); touched.set(file.path, event.at ?? 0); }
  }
  return { requests, turn, lastAnswer, lastResult, lastEventAt, limitStop, error, touched, tasks: tasks.map(taskText) };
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
// The path of one `git status --porcelain=v2` entry, from the repository top (renames: the new path).
const statusPath = line => line.startsWith('1 ') ? line.split(' ').slice(8).join(' ') : line.startsWith('2 ') ? line.split(' ').slice(9).join(' ').split('\t')[0]
  : line.startsWith('u ') ? line.split(' ').slice(10).join(' ') : line.slice(2);
// Branch, uncommitted files, and commits no remote has (a branch never pushed counts too). No remote at all: nothing counts as unpushed.
// Whether a folder's repository has a remote rarely changes: asked once a minute per folder, not on every overview.
const remotesSeen = new Map(), REMOTES_KEEP = 60_000;
async function hasRemotes(cwd) {
  const seen = remotesSeen.get(cwd);
  if (seen && Date.now() - seen.at < REMOTES_KEEP) return seen.has;
  const has = Boolean((await git(cwd, ['remote']))?.trim());
  remotesSeen.set(cwd, { at: Date.now(), has });
  if (remotesSeen.size > 256) remotesSeen.delete(remotesSeen.keys().next().value);
  return has;
}
export async function gitState(cwd) {
  const status = await git(cwd, ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--untracked-files=normal']);
  if (status === null) return null;
  const lines = status.split('\n'), head = lines.find(line => line.startsWith('# branch.head '))?.slice(14) ?? '';
  const entries = lines.filter(line => line && !line.startsWith('#')), dirty = entries.length, files = entries.slice(0, 5000).map(statusPath);
  const unpushed = head !== '(detached)' && await hasRemotes(cwd) ? Number((await git(cwd, ['rev-list', '--count', 'HEAD', '--not', '--remotes']))?.trim()) || 0 : 0;
  return { branch: head, dirty, unpushed, files, upstream: lines.find(line => line.startsWith('# branch.upstream '))?.slice(18) ?? '' };
}
// The panel and the orchestrator plugin both ask for the overview every few seconds: one read per folder serves both for STATE_KEEP.
const states = new Map(), STATE_KEEP = 3_000;
export function sharedGitState(cwd) {
  const kept = states.get(cwd);
  if (kept && Date.now() - kept.at < STATE_KEEP) return kept.promise;
  const promise = gitState(cwd);
  states.set(cwd, { at: Date.now(), promise });
  if (states.size > 256) states.delete(states.keys().next().value);
  return promise;
}

// A chat's git state as the orchestrator judges it. In its own worktree everything uncommitted or unpushed there is its own. In a folder it shares
// (with other chats, or the user), only the uncommitted files its own turns changed are its own, and commits there cannot be told apart, so they
// are shown (`folderDirty`, `unpushed`) but never flag it: one chat is never asked to commit another's work.
export function chatGit(repo, digest, own) {
  if (!repo) return null;
  const { files, ...rest } = repo;
  if (own) return { ...rest, own: true };
  const mine = (files ?? []).filter(file => digest.touched?.has(file)).length;
  return { ...rest, dirty: mine, folderDirty: repo.dirty, own: false };
}
// Where a chat has worked: the folders its turns changed files in (two levels deep, most files first) and its latest files, newest first.
export function workAreas(touched) {
  const paths = [...(touched?.keys?.() ?? [])], counts = new Map();
  if (!paths.length) return null;
  for (const file of paths) { const area = file.split('/').slice(0, -1).slice(0, 2).join('/') || '.'; counts.set(area, (counts.get(area) ?? 0) + 1); }
  return { areas: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([area, files]) => ({ area, files })), files: paths.slice(-5).reverse(), total: paths.length };
}
// How full a chat's context is: a chat deep into another topic is a poor fit for new work.
function contextUse(state) {
  const tokens = Number(state.contextTokens) || 0, window = Number(state.contextWindow) || 0;
  return tokens ? { tokens, ...(window && { window, percent: Math.round(tokens / window * 100) }) } : null;
}

// The digest of a chat is kept until its events move on (the panel asks every few seconds; most chats did nothing since).
const digests = new WeakMap();
function digestOf(chat) {
  const head = chat.replay(Number.MAX_SAFE_INTEGER), cached = digests.get(chat);
  if (cached && cached.seq === head.seq) return { digest: cached.digest, approvals: head.approvals ?? [] };
  const digest = digestEvents(chat.replay(0).events);
  digests.set(chat, { seq: head.seq, digest });
  return { digest, approvals: head.approvals ?? [] };
}

// Every chat of `projects` (each { id, root, chats: Map }), newest problems first. `skip`: the orchestrator chat itself is not watched.
export async function overview(projects, { now = Date.now(), settings = ORCHESTRATOR_DEFAULTS, gitOf = sharedGitState, tabOf = () => null } = {}) {
  const agents = [], waiting = [], requests = [], folders = new Map();
  for (const project of projects) for (const [, chat] of project.chats) {
    const state = chat.state(), folder = state.worktreeInfo?.path || state.cwd || chat.cwd;
    if (!folders.has(folder)) folders.set(folder, gitOf(folder).catch(() => null));
  }
  for (const project of projects) {
    for (const [id, chat] of project.chats) {
      const state = chat.state(), { digest, approvals } = digestOf(chat);
      const role = chat.role?.() ?? '', folder = state.worktreeInfo?.path || state.cwd || chat.cwd;
      const repo = chatGit(await folders.get(folder), digest, Boolean(state.worktreeInfo?.path));
      const judged = repo && !repo.own ? { ...repo, unpushed: 0 } : repo;
      const flags = role === 'orchestrator' ? [] : judge({ status: state.status, digest, git: judged, approvals: approvals.length }, { now, stallMinutes: settings.stallMinutes });
      const tab = tabOf(project, id), last = digest.requests.at(-1);
      agents.push({ id, projectId: project.id, project: project.name, ...(tab && { tabId: tab.id, ...(tab.title && { tabTitle: tab.title }) }), agent: chat.agent, title: state.chatTitle || '', status: state.status, ...(role && { role }),
        permissionMode: state.permissionMode, ...(state.model && { model: state.model }), ...(state.effort && { effort: state.effort }), ...(contextUse(state) && { context: contextUse(state) }),
        ...(workAreas(digest.touched) && { worked: workAreas(digest.touched) }), ...(digest.tasks?.length && { recentTasks: digest.tasks.map(task => clip(task, 160)) }),
        startedAt: state.startedAt, lastEventAt: digest.lastEventAt, turnAt: digest.turn?.at ?? 0, ...(digest.turn && { turnState: digest.turn.state }), ...(digest.turn?.by && { turnBy: digest.turn.by }), flags, git: repo,
        lastRequest: last ? { at: last.at, text: clip(last.text, 240), state: last.state } : null, lastAnswer: digest.lastAnswer ? { at: digest.lastAnswer.at, text: clipEnd(plain(digest.lastAnswer.text), 400) } : null,
        ...(digest.limitStop && { limit: digest.limitStop }), ...(digest.error && { error: digest.error }) });
      if (role === 'orchestrator') continue;
      for (const approval of approvals) waiting.push({ chatId: id, projectId: project.id, kind: 'approval', requestId: approval.requestId, tool: String(approval.tool ?? ''), text: clip(approval.question ?? approval.input?.command ?? approval.input?.description ?? approval.input?.file_path ?? JSON.stringify(approval.input ?? {}), 1000), at: approval.at ?? 0 });
      if (flags.includes('question')) waiting.push({ chatId: id, projectId: project.id, kind: 'question', text: clipEnd(plain(digest.lastAnswer.text), 400), at: digest.lastAnswer.at });
      for (const request of digest.requests.slice(-10)) requests.push({ chatId: id, projectId: project.id, at: request.at, text: clip(request.text, 240),
        state: request === last && request.state === 'done' && (flags.includes('uncommitted') || flags.includes('unpushed')) ? 'unfinished' : request.state });
    }
  }
  const weight = agent => agent.flags.length ? 0 : agent.status === 'working' ? 1 : 2;
  agents.sort((a, b) => weight(a) - weight(b) || b.lastEventAt - a.lastEventAt);
  requests.sort((a, b) => b.at - a.at);
  // Approvals first (a tool call is blocked on them), then questions; oldest first in each.
  return { at: now, settings, agents, waiting: waiting.sort((a, b) => (a.kind === 'approval' ? 0 : 1) - (b.kind === 'approval' ? 0 : 1) || a.at - b.at), requests: requests.slice(0, 60) };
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
  return [why, steps[done], 'If something is not finished or you are unsure, say so instead of committing.', ...(note.trim() ? [note.trim()] : []), 'Reply with what you did (commit hash, branch, PR link), in the language the user writes to you in.'].join(' ');
}
