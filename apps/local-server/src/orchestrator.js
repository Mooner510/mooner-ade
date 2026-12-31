// How ADE reads a chat for an orchestrator (docs/ORCHESTRATOR.md): what it is doing, what looks wrong with it (stopped mid-turn, waiting on the user,
// "done" with nothing committed or pushed), what the user asked for, and what waits on the user. Pure over each chat's events and state, plus a few
// `git` reads per chat folder. The orchestration mode (orchestration/) builds its overview, its inbox and its wake-ups on these.
import { execFile } from 'node:child_process';
import { shownStatus } from './mcp-call.js';

// What a chat that finished is asked to do with its work (Settings > 오케스트레이션, or one orchestrator's own setting).
export const DONE_POLICIES = ['report', 'commit', 'push', 'pr'];
export const STALL_MINUTES = 10;
// A chat that waits for a tool's result says nothing for as long as the tool runs (a server login, a build, a test run take minutes), so it is
// given three times the configured time, and never less than five minutes more. The board's flag and the notice use the same time.
const TOOL_STALL_FACTOR = 3;
const TOOL_STALL_GRACE_MINUTES = 5;

export function stallDelay(stallMinutes, toolPending) {
  return (toolPending ? Math.max(stallMinutes * TOOL_STALL_FACTOR, stallMinutes + TOOL_STALL_GRACE_MINUTES) : stallMinutes) * 60_000;
}
// Whether a chat that works has been silent for too long: null when not, else { quietFor, tool } where `tool` is the tool it still waits for
// ({ name, since } of the one running longest) or null. `digest` is digestEvents of its events.
export function stallOf(digest, { now = Date.now(), stallMinutes = STALL_MINUTES } = {}) {
  if (!digest.lastEventAt) return null;
  const quietFor = now - digest.lastEventAt;
  return quietFor >= stallDelay(stallMinutes, digest.toolPending) ? { quietFor, tool: digest.toolPending ? digest.pendingTool : null } : null;
}
// A finish policy trusted no further than type and range: { policy, prBase, note }.
export function finishPolicy(value) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return { policy: DONE_POLICIES.includes(input.policy) ? input.policy : 'push', prBase: typeof input.prBase === 'string' && /^[\w./-]{0,100}$/.test(input.prBase) ? input.prBase : '', note: typeof input.note === 'string' ? input.note.slice(0, 1000) : '' };
}

const clip = (text, max) => { const flat = String(text ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
// The end of a text, for answers: their conclusion and their question come last.
const clipEnd = (text, max) => { const flat = String(text ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `…${flat.slice(1 - max)}` : flat; };
// A plan presented for approval is an answer too (its card holds the text): a run in Plan mode ends with it.
const answerText = event => (event.blocks ?? []).map(block => block?.type === 'text' ? block.text : block?.type === 'tool_use' && block.name === 'ExitPlanMode' ? block.input?.plan : null).filter(text => typeof text === 'string').join('\n').trim();
// An answer as the panel shows it in a line or two: file and colour chips as their plain text, no markdown marks.
const plain = text => text.replace(/\[\[(?:file|c):([^\]]+?)(?::\d+(?::\d+)?)?\]\]/g, '$1').replace(/```[\w-]*\n?/g, '').replace(/`([^`\n]+)`/g, '$1').replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/^#{1,6}\s+/gm, '');
// What the user typed (not a bus message, a plugin's or ADE's own text, or a slash command).
const typed = event => (event.kind === 'user' || (event.kind === 'steer' && event.phase === 'queued')) && !event.by && typeof event.text === 'string' && event.text.trim() && !event.text.startsWith('[ADE agent bus') && !event.text.trim().startsWith('/');
// The answer asks the user something: its last line is a question, or it ends with a choice form (ui blocks).
const asks = text => { const tail = text.trim().split('\n').filter(line => line.trim() && !line.startsWith('```')).at(-1) ?? ''; return /[?？]\s*\**\s*$/.test(tail) || /"form"/.test(text.slice(-1500)); };

// The answer's last line tells the user to do or check something ("확인해 주세요."). A closing offer ("더 필요하면 말씀해 주세요") asks for nothing.
export const awaitsUser = text => {
  const tail = text.trim().split('\n').filter(line => line.trim() && !line.startsWith('```')).at(-1) ?? '';
  return /(?:주세요|주십시오|부탁(?:해요|합니다|드립니다|드려요)|\bplease (?:check|confirm|verify|run|try|review)\b[^.!?]*)[.!]?[\s*)]*$/i.test(tail) && !/(?:필요|원하|궁금)[^.]{0,20}면|언제든/.test(tail);
};

// Match explicit CLI login failures; a generic exit or an invalid API key has its own meaning.
const loginFailure = value => /^(?:not logged in\b|please run \/login\b|login required\b)|\boauth token has expired\b/i.test(String(value ?? '').trim());

// One pass over a chat's events: the user's requests and how each ended, the chat's last turn whoever started it (the user, the orchestrator, another
// agent), the last answer and result, the time of the last event, and the files its turns changed (paths from the repository top, chat-snapshots.js).
export function digestEvents(events) {
  const requests = [], touched = new Set(), pendingTools = new Map(); // tool use id -> { name, since }
  let turn = null, lastAnswer = null, lastResult = null, lastEventAt = 0, limitStop = null, error = null, loginRequired = false, loginAccount = '';
  for (const event of events) {
    if (Number.isFinite(event.at)) lastEventAt = Math.max(lastEventAt, event.at);
    if (event.kind === 'user' && typeof event.text === 'string' && event.text.trim()) { turn = { at: event.at ?? 0, state: 'working' }; limitStop = null; error = null; loginRequired = false; loginAccount = ''; }
    if (event.kind === 'user' || event.kind === 'result') pendingTools.clear();
    if (event.kind === 'message' && event.role === 'assistant') {
      for (const block of event.blocks ?? []) if (block?.type === 'tool_use' && block.id) pendingTools.set(block.id, { name: clip(block.name, 60) || 'tool', since: Number.isFinite(event.at) ? event.at : lastEventAt });
    } else if (event.kind === 'tool_result' || (event.kind === 'task' && (event.phase === 'end' || event.background === true))) {
      pendingTools.delete(event.toolUseId);
    } else if (event.kind === 'task' && event.phase === 'start' && event.toolUseId) {
      if (!pendingTools.has(event.toolUseId)) pendingTools.set(event.toolUseId, { name: clip(event.agentType || event.description, 60) || 'task', since: Number.isFinite(event.at) ? event.at : lastEventAt });
    }
    if (typed(event)) { requests.push({ at: event.at ?? 0, text: event.text.trim(), state: 'working' }); limitStop = null; error = null; continue; }
    if (event.kind === 'message' && event.role !== 'user' && !event.parentToolUseId) { const text = answerText(event); if (text) lastAnswer = { at: event.at ?? 0, text }; }
    else if (event.kind === 'result') {
      lastResult = { at: event.at ?? 0, status: event.status === 'success' ? 'success' : event.status || 'failed' };
      loginRequired = lastResult.status === 'failed' && (loginRequired || event.authFailed === true || loginFailure(event.text) || Boolean(turn && lastAnswer && lastAnswer.at >= turn.at && loginFailure(lastAnswer.text)));
      // The account that turn ran on (result events carry it): a runner switched to another account since is no longer waiting for this one's login.
      if (loginRequired && typeof event.account === 'string') loginAccount = event.account;
      // A turn ends every request still open in it (a steer adds one to the running turn). Stopped by the user is not a failure.
      const state = lastResult.status === 'success' ? 'done' : lastResult.status === 'interrupted' ? 'stopped' : 'failed';
      for (const request of requests) if (request.state === 'working') request.state = state;
      if (turn) turn.state = state;
    } else if (event.kind === 'limit_stop') limitStop = { at: event.at ?? 0, rule: String(event.rule ?? '') };
    else if (event.kind === 'error') {
      error = { at: event.at ?? 0, message: clip(event.message, 200) };
      loginRequired ||= loginFailure(event.message);
    }
    else if (event.kind === 'turn_changes') for (const file of event.files ?? []) if (typeof file?.path === 'string') touched.add(file.path);
  }
  const pendingTool = [...pendingTools.values()].reduce((first, tool) => !first || tool.since < first.since ? tool : first, null);
  return { toolPending: pendingTools.size > 0, pendingTool, requests, turn, lastAnswer, lastResult, lastEventAt, limitStop, error, touched, ...(loginRequired && { loginRequired, ...(loginAccount && { loginAccount }) }) };
}

// What looks wrong with one chat. `git` is null when its folder is not a git repository (or could not be read).
export function judge({ status, digest, git, approvals = 0 }, { now = Date.now(), stallMinutes = STALL_MINUTES } = {}) {
  const flags = [], idle = status === 'idle', finished = Boolean(digest.turn) && digest.turn.state !== 'working';
  if (status === 'attention' || approvals > 0) flags.push('approval');
  if (status === 'working' && stallOf(digest, { now, stallMinutes })) flags.push('stalled');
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
export async function hasRemotes(cwd) {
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
// The digest of a chat is kept until its events move on (the panel asks every few seconds; most chats did nothing since).
const digests = new WeakMap();
function digestOf(chat) {
  const head = chat.replay(Number.MAX_SAFE_INTEGER), cached = digests.get(chat);
  if (cached && cached.seq === head.seq) return { digest: cached.digest, approvals: head.approvals ?? [] };
  const digest = digestEvents(chat.replay(0).events);
  digests.set(chat, { seq: head.seq, digest });
  return { digest, approvals: head.approvals ?? [] };
}

// Every chat of `projects` (each { id, root, chats: Map }), newest problems first. An orchestrator chat itself is listed but not judged.
export async function overview(projects, { now = Date.now(), stallMinutes = STALL_MINUTES, gitOf = sharedGitState, tabOf = () => null } = {}) {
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
      const flags = role === 'orchestrator' ? [] : judge({ status: shownStatus(state), digest, git: judged, approvals: approvals.length }, { now, stallMinutes });
      const tab = tabOf(project, id), last = digest.requests.at(-1);
      agents.push({ id, projectId: project.id, project: project.name, ...(tab && { tabId: tab.id, ...(tab.title && { tabTitle: tab.title }) }), agent: chat.agent, title: state.chatTitle || '', status: shownStatus(state), ...(role && { role }),
        permissionMode: state.permissionMode, startedAt: state.startedAt, lastEventAt: digest.lastEventAt, turnAt: digest.turn?.at ?? 0, flags, git: repo,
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
  return { at: now, agents, waiting: waiting.sort((a, b) => (a.kind === 'approval' ? 0 : 1) - (b.kind === 'approval' ? 0 : 1) || a.at - b.at), requests: requests.slice(0, 60) };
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

// What a chat is told to do with finished work: the "finish" line a runner's task carries, and the request sent to a chat that said it was done
// but left work uncommitted or unpushed. `policy`: { policy, prBase, note } (finishPolicy).
export function finishRequest(policy, flags = []) {
  const { policy: done, prBase, note } = finishPolicy(policy);
  const steps = {
    report: 'Report the state of your work in one short message: what is done, what is not committed or pushed, and why.',
    commit: 'Commit your finished work now, following this project\'s rules (CLAUDE.md, AGENTS.md and the like: commit author, message style). Do not push.',
    push: 'Commit your finished work now, following this project\'s rules (CLAUDE.md, AGENTS.md and the like: commit author, message style), and push your own working branch. Never push to master, main or stage directly.',
    pr: `Commit your finished work following this project's rules (CLAUDE.md, AGENTS.md and the like), push your own working branch, and open a pull request${prBase ? ` into ${prBase}` : ''}. Do not merge it.`
  };
  const why = flags.includes('uncommitted') ? 'You said your task is done, but your folder still has uncommitted changes.' : flags.includes('unpushed') ? 'You said your task is done, but your commits are not pushed.' : 'Please wrap up your task.';
  return [why, steps[done], 'If something is not finished or you are unsure, say so instead of committing.', ...(note.trim() ? [note.trim()] : []), 'Reply with what you did (commit hash, branch, PR link), in the language the user writes to you in.'].join(' ');
}

// The same policy as the one line ADE writes into the header of a runner's task ("ADE verified: finish: ..."): what the runner may do with finished work.
// `remote: false`: the repository has no remote, so pushing (and a pull request) is impossible: the runner commits only, instead of trying and
// reporting a failed push after every task (measured on a fresh `git init` project with the default "push").
// `login: 'rejected'`: ADE asked the remote just now and it turned the saved GitHub login away (git-auth.js): a push would fail, so the runner commits,
// leaves the push, and asks the user to sign in again instead of finding that out at the end (a rejected login ends in "could not read Username").
export const LOGIN_ASK = 'run `gh auth login -h github.com`';
export function finishLine(policy, { remote = true, login = 'ok', token = false } = {}) {
  const { policy: done, prBase, note } = finishPolicy(policy);
  if (!remote && (done === 'push' || done === 'pr')) return finishLine({ policy: 'commit', note }).replace('; do not push', '; this repository has no remote, so there is nothing to push');
  // The header of a message keeps 400 characters of this line (bus.mjs): the sentences stay short.
  if (login === 'rejected' && (done === 'push' || done === 'pr')) return finishLine({ policy: 'commit', note }).replace('; do not push', `; GitHub rejects the saved login (ADE checked just now), so do not push or open a pull request: finish with task_done blocked_on user_action asking the user to ${LOGIN_ASK}`);
  const line = {
    report: 'do not commit; report what is done and what is left uncommitted',
    commit: 'commit your finished work on your own working branch; do not push',
    push: 'commit your finished work and push your own working branch (never master, main or stage directly)',
    pr: `commit your finished work, push your own working branch and open a pull request${prBase ? ` into ${prBase}` : ''}; do not merge it`
  }[done];
  // A push that ends in "could not read Username" or a 401 is the saved login being turned away: a runner that does not know that retries or stalls.
  const advice = done === 'push' || done === 'pr' ? ` (a push failing with "could not read Username" or a 401 means the saved GitHub login is rejected: stop, finish with task_done blocked_on user_action asking the user to ${LOGIN_ASK})` : '';
  // The user's GH_TOKEN is in ADE's environment, so a runner started after that has it: gh and git use it on their own, and nobody needs to look at its value.
  const tokenNote = token && (done === 'push' || done === 'pr') ? '; GH_TOKEN in your environment is used by gh and git as is: never read, print or copy it' : '';
  return note.trim() ? `${line}${advice}${tokenNote}. The user's standing note: ${note.trim().replace(/\s+/g, ' ')}` : `${line}${advice}${tokenNote}`;
}
