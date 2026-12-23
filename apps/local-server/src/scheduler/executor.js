// Runs workflows (docs/SCHEDULER.md) and keeps what each run did. A run is { id, workflowId, trigger, status, startedAt, endedAt?, nodes, issue?, ... }:
//   status   running | done | failed | timeout | stopped | skipped | interrupted
//   trigger  button (the window, a remote device, a placed button) | schedule | agent (an MCP tool) | plugin | event (an issue event, issues.js) | resume; a run about an issue also has `issue`
// The rules of a workflow's runs: a second run while one still runs only when it allows it, none before the cooldown from the last start is over
// (a run that was stopped or skipped starts none), and never two runs of one workflow on the same issue at once. A schedule that meets one is recorded
// as skipped; a person or an agent is told why instead.
// This module is what the nodes that do work do (graph.js runs the flow): AI sessions opened by tag and the AI instructions sent to them, shell
// scripts (once, in a terminal tab, or left running), ADE tool calls; issue nodes come from the issue DB (`extend`).
//   host: what the local server lends this module
//     home(), shell(id) -> { id, path }, env()
//     spawnProc(file, args, { cwd, env, meta }) / attachProc(key) / listProcs()   processes kept by the pty-host (they outlive a server restart)
//     terminal({ root, cwd, file, args, env, title, front }) -> { projectId, id, pid, onData, onExit, close }
//     chatProject(root), openChat(project, chatId, options), chat(projectId, chatId), closeChat(project, chatId), account(agent, id)
//     callTool({ server, tool, args, workflow, node, run, caller }), notify(notice), changed(event)
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fault } from '../files.js';
import { runShell, shellInvocation } from '../chat-shell.js';
import { digestEvents } from '../orchestrator.js';
import { workFolder } from './model.js';
import { artifactMarks, collectArtifacts, snapshotArtifacts, ARTIFACT_LIMITS } from './artifacts.js';
import { parseResult, resultGuide } from './result.js';
import { checkAnswer, nodeLabel, runGraph } from './graph.js';
import { nodeEnv, plainText, substitute, substituteDeep } from './template.js';

export const ENDED = ['done', 'failed', 'timeout', 'stopped', 'skipped', 'interrupted'];
const clip = (value, max) => { const flat = String(value ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
const POLL_MS = 5000;
// A workflow run the app's restart cut off goes on after the restart, unless it started longer ago than this.
export const RESUME_MS = 24 * 3600_000;
// A process a shell node leaves running must still be up this long after: one that dies at once (its port taken, a typo) fails the node.
export const KEEP_SETTLE_MS = 2000;
const stoppedAs = why => why === 'timeout' ? 'timeout' : why === 'shutdown' ? 'interrupted' : 'stopped';
const coolsDown = run => run.status !== 'skipped' && run.status !== 'stopped';
const errText = text => text ? `\x1b[31m${text}\x1b[0m` : text;
const NO_SUBAGENTS = '(ADE 스케줄러) 하위 에이전트(Task, 서브에이전트)와 백그라운드 작업을 쓰지 마세요. 이 턴 안에서 직접 끝내고, 모든 조사가 끝난 뒤에 답을 쓰세요.';
// A terminal run's wrapper (POSIX): $1 the tab title, then the program and its arguments. The end mark carries the exit code.
const TERMINAL_WRAP = 'printf "\\033]0;%s\\007" "$1"; shift; "$@"; code=$?; printf "\\033]633;ade-end;%s\\007" "$code"; printf "\\r\\n\\033[2m끝났습니다(종료 코드 %s). Enter를 누르면 탭을 닫습니다.\\033[0m\\r\\n" "$code"; read _; exit $code';
const END_MARK = /\x1b\]633;ade-end;(\d+)\x07/, END_MARKS = /\x1b\]633;ade-end;\d*\x07?/g;
// The tools an AI node's session loads with the session instead of searching for them first (ToolSearch: one more model round trip, 3.3 s at the
// median). Measured on real scheduler runs: 76 of 140 searches for scheduler tools in ten days were these sessions looking up the issue tools, once
// per run, and some called a tool before loading it and failed once. Only Claude Code reads it (`_meta` "anthropic/alwaysLoad").
export const SESSION_PRELOAD = Object.freeze({ scheduler: Object.freeze(['sched_issue_find', 'sched_issue_get', 'sched_issue_save', 'sched_issue_note', 'sched_issue_result', 'sched_issue_attach', 'sched_issue_ask', 'sched_issue_ack', 'sched_issue_draft']) });
const OWN_CHATS_MAX = 500;
// An error a node throws: its message, and what it printed for ${failure.output}.
const nodeError = (message, extra = {}) => Object.assign(new Error(message), extra);
// What the one who started a run passes to it (sched/run `input`, read as ${input.*}): a JSON object, kept on the run so a resumed run has it too.
export const RUN_INPUT_MAX = 32 * 1024;
export function cleanRunInput(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw fault('INVALID_INPUT', '실행 입력(input)은 JSON 객체여야 합니다.');
  const text = JSON.stringify(value);
  if (text.length > RUN_INPUT_MAX) throw fault('INVALID_INPUT', `실행 입력은 ${RUN_INPUT_MAX / 1024}KB까지입니다.`);
  return Object.keys(value).length ? JSON.parse(text) : null;
}

export function createExecutor({ store, host, now = Date.now, newId = randomUUID, platform = process.platform, pollMs = POLL_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  // runId -> { run, workflow, graph, output, ended, why, sessions: Map(tag -> session), artifacts }: what runs in this server.
  const live = new Map();
  // `${projectId}\0${chatId}` -> the listener of an AI instruction waiting for its turn to end (onChatEvent).
  const chatWaits = new Map();
  // The chats this server opened for AI nodes (`${projectId}\0${chatId}`): they get the scheduler's issue tools with the session (SESSION_PRELOAD).
  const ownChats = new Set(), activeNodes = new Map();
  // Questions of ask nodes waiting for a person (`${runId}\0${nodeId}` -> answer).
  const asks = new Map();
  // Tool calls of an `ade` node name it with a caller id only this server knows (sched/caller).
  const callers = new Map();
  // Processes shell nodes left running: procId -> { id, workflowId, runId, nodeId, name, pid, startedAt, output, proc }.
  const procs = new Map();
  // What the issue DB adds (issues.js): its nodes' actions, what an AI instruction is told about the issues it works on, and a run's end.
  const extensions = { actions: {}, promptExtra: async () => '', runEnded: async () => {}, issueOf: async () => null };

  const changed = (workflow, run) => host.changed({ workflowId: workflow.id, ...(run && { run }) });
  const enders = new Set(), waiting = new Map();
  function ended(workflow, run) {
    for (const listener of enders) { try { listener(workflow, run); } catch { /* a listener's fault is its own */ } }
    for (const resolve of waiting.get(run.id) ?? []) resolve(run);
    waiting.delete(run.id);
  }
  async function record(workflow, change) {
    const run = await store.record(workflow.id, change);
    const held = live.get(run.id); if (held) held.run = run;
    changed(workflow, run);
    return run;
  }
  const runningOf = workflowId => [...live.values()].filter(item => item.workflow.id === workflowId && !item.ended);

  // Whether a run may start now; a reason (Korean, shown as it is) when not.
  async function blocked(workflow, { issue = null, trigger = '' } = {}) {
    const running = runningOf(workflow.id);
    if (issue && running.some(item => item.run.issue?.id === issue.id)) return '이 이슈로 이미 실행 중입니다.';
    // An issue event does not start the same workflow on the same issue again soon after (a status that goes back and forth would run it every time).
    const quiet = workflow.settings.issueCooldownMin ?? 30;
    if (issue && trigger === 'event' && quiet) {
      const last = (await store.runs(workflow.id, { limit: 50 })).find(run => run.issue?.id === issue.id && run.status !== 'skipped');
      if (last && last.startedAt + quiet * 60_000 > now()) return `이 이슈로 ${Math.max(1, Math.round((now() - last.startedAt) / 60_000))}분 전에 실행해 건너뜁니다(같은 이슈 다시 실행 간격 ${quiet}분).`;
    }
    if (!workflow.settings.concurrent && running.length) return '이전 실행이 아직 끝나지 않았습니다.';
    if (workflow.settings.cooldownSec) {
      const last = (await store.runs(workflow.id, { limit: 20 })).find(coolsDown);
      const until = last ? last.startedAt + workflow.settings.cooldownSec * 1000 : 0;
      if (until > now()) return `쿨다운 중입니다(${Math.ceil((until - now()) / 1000)}초 남음).`;
    }
    return '';
  }

  // ---- AI sessions: a chat opened without a tab, sent instructions one at a time ----
  // The compact is a timer of the open chat, sent a little before the 1-hour prompt cache ends, so a chat closed at the end of its run never gets one. This keeps
  // the chat open, without its process, and lets it go when nothing is left to compact, a later run took it over, the person wrote in it, or 75 minutes passed.
  const COMPACT_WATCH_MS = 75 * 60_000, watchEvery = pollMs * 6;
  const watching = new Set();
  const writtenBy = chat => (chat.storedEvents?.() ?? []).filter(event => event.kind === 'message' && event.role === 'user' && !event.by && !/^\/compact/.test(String(event.text ?? event.blocks?.find(block => block.type === 'text')?.text ?? ''))).length;
  function watchCompact(project, chatId) {
    const key = `${project.id}\0${chatId}`;
    if (watching.has(key)) return;
    watching.add(key);
    const began = now(), opened = host.chat(project.id, chatId), mine = opened ? writtenBy(opened) : 0;
    const stop = () => watching.delete(key);
    const tick = async () => {
      const chat = host.chat(project.id, chatId);
      if (!chat || chatWaits.has(key)) { stop(); return; }
      if (host.reading?.(project.id, chatId) || writtenBy(chat) > mine) { stop(); return; }
      const state = chat.state(), age = now() - began;
      const due = Boolean(state.cache?.compactAt) || (!state.cache && age < watchEvery) || ['working', 'attention'].includes(state.status);
      if (due && (age < COMPACT_WATCH_MS || ['working', 'attention'].includes(state.status))) { setTimer(tick, watchEvery).unref?.(); return; }
      stop();
      await host.closeChat(project, chatId).catch(() => {});
    };
    setTimer(tick, watchEvery).unref?.();
  }
  const permissionOf = ({ mode }) => mode === 'plan' ? { permissionMode: 'plan' } : mode === 'ask' ? { permissionMode: 'ask' } : { permissionMode: mode === 'bypass' ? 'bypassPermissions' : 'auto' };
  // Opens (or, for a kept tag, reopens) a chat with what the node names: provider, model, Effort, mode, account, folder.
  async function openSession(workflow, spec, { tag, keep = false, title }) {
    if (spec.agent === 'cursor') throw nodeError('Cursor는 더 이상 지원하지 않습니다. 이 단계의 AI 에이전트를 바꾸세요.');
    const root = workflow.scope.type === 'project' ? workflow.scope.root : spec.folder, cwd = spec.folder || root;
    const kept = keep && tag ? (await store.sessionsOf(workflow.id))[tag] : null;
    const project = await host.chatProject(kept?.root ?? root);
    const reuse = kept && kept.projectId === project.id && kept.agent === spec.agent;
    const chatId = reuse ? kept.chatId : newId();
    const { account, auth } = await host.account(spec.agent, spec.account || undefined);
    let chat = host.chat(project.id, chatId);
    if (chat && ['working', 'attention'].includes(chat.state().status)) throw nodeError('이어 쓰는 AI 대화가 아직 작업 중입니다.');
    const fresh = !chat && !reuse;
    ownChats.add(`${project.id}\0${chatId}`);
    if (ownChats.size > OWN_CHATS_MAX) ownChats.delete(ownChats.values().next().value);
    chat ??= await host.openChat(project, chatId, { cwd, agent: spec.agent, defaults: { auth, account } });
    if (fresh) { try { await chat.rename(title); } catch { /* a label only */ } }
    const set = async change => { try { await chat.set(change); } catch (error) { if (error?.code !== 'CHAT_UNSUPPORTED') throw error; } };
    if (!fresh && chat.accountId?.() !== account) await set({ account });
    if (spec.model || spec.effort) await set({ ...(spec.model && { model: spec.model }), ...(spec.effort && { effort: spec.effort }) });
    // Idle compact is forced on for a scheduler chat: what it leaves behind is read hours later, past the prompt cache.
    if (spec.agent === 'claude') { try { await (chat.forceSchedulerCompact ? chat.forceSchedulerCompact() : chat.setIdleCompact?.(true)); } catch { /* an old chat: left as it is */ } }
    await set(permissionOf(spec));
    if (spec.agent === 'codex') await set({ sandbox: 'danger-full-access' });
    if (fresh && spec.worktree) await set({ worktree: true });
    const session = { tag, project, chatId, root: kept?.root ?? root, agent: spec.agent, keep, queue: Promise.resolve(), ok: true };
    if (keep && tag) await store.setSession(workflow.id, tag, { projectId: project.id, chatId, root: session.root, agent: spec.agent, at: now() });
    return session;
  }
  // A session's chat is let go at the end of its run (or of its node): a Claude chat whose last turn ended well waits for its idle compact first.
  async function closeSession(session) {
    const chat = host.chat(session.project.id, session.chatId);
    if (!chat) return;
    if (session.agent === 'claude' && session.ok) watchCompact(session.project, session.chatId);
    else await host.closeChat(session.project, session.chatId).catch(() => {});
  }
  // One instruction to a session, after any earlier one to it ended: resolves to { answer, result } or throws (with what it answered).
  function send(session, prompt, { workflow, run, node, onStop }) {
    const turn = session.queue.then(() => new Promise((resolve, reject) => {
      const key = `${session.project.id}\0${session.chatId}`;
      let attentionSince = 0, poll = null, total = null, done = false, release = () => {};
      const end = async (status, error) => {
        if (done) return; done = true;
        activeNodes.delete(key); chatWaits.delete(key); if (poll) clearTimer(poll); if (total) clearTimer(total); release();
        const chat = host.chat(session.project.id, session.chatId), raw = chat ? digestEvents(chat.storedEvents()).lastAnswer?.text ?? '' : '';
        const { text: answer, result } = parseResult(raw);
        if (chat && ['working', 'attention'].includes(chat.state().status)) await chat.interrupt().catch(() => {});
        session.ok = status === 'done';
        if (status !== 'done') { reject(nodeError(error, { output: answer, stopped: status === 'stopped' })); return; }
        if (result?.outcome === 'failed') { session.ok = false; reject(nodeError(result.title || result.summary || 'AI 에이전트가 실패로 보고했습니다.', { output: answer, result })); return; }
        resolve({ answer, result });
      };
      release = onStop(why => void end(why === 'timeout' ? 'timeout' : 'stopped', why === 'timeout' ? '시간이 다 되어 멈췄습니다.' : '멈췄습니다.'));
      activeNodes.set(key, { workflowId: workflow.id, runId: run.id, node: node.id });
      chatWaits.set(key, event => {
        if (event?.kind !== 'result') return;
        void end(event.status === 'success' ? 'done' : event.status === 'interrupted' ? 'stopped' : 'failed', clip(event.error ?? event.message ?? `턴이 ${event.status}로 끝났습니다.`, 300));
      });
      // A question or an approval of the AI waits for the person: they are told once, and past `waitMin` the turn is stopped.
      const look = () => {
        const state = host.chat(session.project.id, session.chatId)?.state();
        if (!state) { void end('failed', 'AI 대화가 닫혔습니다.'); return; }
        if (state.status === 'attention') {
          if (!attentionSince) { attentionSince = now(); host.notify({ title: `${workflow.name}: AI가 응답을 기다립니다`, body: '워크플로가 연 AI 대화가 승인이나 답을 기다립니다.', workflowId: workflow.id, runId: run.id, status: 'attention' }); }
          else if (now() - attentionSince > node.waitMin * 60_000) { void end('timeout', `응답을 ${node.waitMin}분 동안 기다려 멈췄습니다.`); return; }
        } else attentionSince = 0;
        poll = setTimer(look, pollMs); poll.unref?.();
      };
      poll = setTimer(look, pollMs); poll.unref?.();
      if (node.timeoutMin) { total = setTimer(() => void end('timeout', `제한 시간 ${node.timeoutMin}분이 지났습니다.`), node.timeoutMin * 60_000); total.unref?.(); }
      const chat = host.chat(session.project.id, session.chatId);
      if (!chat) { void end('failed', 'AI 대화가 닫혔습니다.'); return; }
      chat.send(prompt, [], { by: 'ade' }).catch(error => void end('failed', clip(error.message, 300)));
    }));
    session.queue = turn.catch(() => {});
    return turn;
  }

  // Files a node named on an `ADE_ARTIFACT: <path>` line join the run's artifacts (inside the home or its work folder only).
  async function gather(held, text, cwd) {
    const marks = artifactMarks(text);
    if (!marks.length) return;
    const files = await collectArtifacts(marks, { home: host.home(), cwd }).catch(() => []);
    for (const item of files) if (held.artifacts.length < ARTIFACT_LIMITS.count && !held.artifacts.some(other => other.path === item.path)) held.artifacts.push(item);
  }

  // ---- the nodes that do work ----
  const actions = {
    async session(node, { log, mark, run }) {
      const held = live.get(run.id), workflow = held.workflow;
      if (held.sessions.has(node.tag)) throw nodeError(`세션 "${node.tag}"은(는) 이 실행에서 이미 열렸습니다.`);
      const session = await openSession(workflow, node, { tag: node.tag, keep: node.keep, title: `${workflow.name} ${node.tag}` });
      held.sessions.set(node.tag, session);
      mark({ chat: { projectId: session.project.id, chatId: session.chatId, root: session.root } });
      await log.write(`세션 "${node.tag}"을(를) 열었습니다.\n`);
      return { output: session.chatId };
    },
    async ai(node, { context, log, mark, onStop, run }) {
      const held = live.get(run.id), workflow = held.workflow;
      let session = node.target === 'session' ? held.sessions.get(node.tag) : null, own = false;
      if (node.target === 'session' && !session) {
        // Not opened in this run: a session node of this tag that keeps its chat leaves it for the next run.
        const opener = workflow.nodes.find(item => item.type === 'session' && item.tag === node.tag);
        if (!opener?.keep || !(await store.sessionsOf(workflow.id))[node.tag]) throw nodeError(`세션 "${node.tag}"이(가) 아직 열리지 않았습니다. 세션 열기 노드를 먼저 지나게 이으세요.`);
        session = await openSession(workflow, opener, { tag: node.tag, keep: true, title: `${workflow.name} ${node.tag}` });
        held.sessions.set(node.tag, session);
      }
      if (!session) { session = await openSession(workflow, node, { title: `${workflow.name} ${nodeLabel(node)}` }); own = true; }
      mark({ chat: { projectId: session.project.id, chatId: session.chatId, root: session.root } });
      const extra = await extensions.promptExtra(workflow, context, node).catch(() => '');
      const prompt = [substitute(node.prompt, context), extra, node.noSubagents ? NO_SUBAGENTS : '', resultGuide()].filter(Boolean).join('\n');
      try {
        const { answer, result } = await send(session, prompt, { workflow, run, node, onStop });
        await log.write(`${answer}\n`);
        if (result) mark({ result });
        await gather(held, answer, workFolder(workflow, node.target === 'new' ? node : null, host.home()));
        return { output: answer, answer };
      } catch (error) {
        if (error.output) await log.write(`${error.output}\n`);
        if (error.result) mark({ result: error.result });
        throw error;
      } finally { if (own) await closeSession(session); }
    },
    async shell(node, { context, log, mark, onStop, run }) {
      const held = live.get(run.id), workflow = held.workflow;
      const shell = host.shell(node.shell), cwd = workFolder(workflow, node, host.home()), env = { ...host.env(), ...node.env, ...nodeEnv(context) };
      const invocation = shellInvocation(shell, node.script, platform);
      if (node.keep) return keepRunning(workflow, held, node, { invocation, cwd, env, log, mark });
      if (node.terminal) return terminalRun(workflow, held, node, { invocation, cwd, env, log, mark, onStop });
      const controller = new AbortController();
      const release = onStop(() => controller.abort());
      let text = '';
      const result = await runShell({ command: '', invocation, cwd, env, shell, timeoutMs: node.timeoutSec * 1000, signal: controller.signal, platform, onOutput: (stream, chunk) => { text = (text + chunk).slice(-256 * 1024); void log.write(stream === 'stderr' ? errText(chunk) : chunk); } }).finally(release);
      const output = plainText(text);
      await gather(held, output, cwd);
      if (result.status === 'done') return { output, exit: result.exitCode };
      if (result.status === 'timeout') throw nodeError(`제한 시간 ${node.timeoutSec}초가 지났습니다.`, { output, exit: result.exitCode });
      if (result.status === 'stopped') throw nodeError('멈췄습니다.', { output, stopped: true });
      if (result.status === 'limit') throw nodeError('출력이 너무 많아 멈췄습니다.', { output });
      throw nodeError(result.error ? clip(result.error, 300) : `종료 코드 ${result.exitCode}로 끝났습니다.`, { output, exit: result.exitCode });
    },
    async ade(node, { context, log, run }) {
      const held = live.get(run.id), workflow = held.workflow, caller = `sched-${run.id}`;
      callers.set(caller, { workflow, runId: run.id });
      const result = await host.callTool({ server: node.server, tool: node.tool, args: substituteDeep(node.args, context), workflow, node, run, caller });
      const text = resultText(result);
      await log.write(`${text}\n`);
      if (result?.isError) throw nodeError(text || '도구가 오류를 돌려주었습니다.', { output: text });
      return { output: text };
    }
  };

  // A shell node in a terminal tab: on POSIX the tab outlives the script (it waits for Enter); its end mark carries the exit code.
  async function terminalRun(workflow, held, node, { invocation, cwd, env, log, mark, onStop }) {
    const title = `${workflow.name} ${nodeLabel(node)}`;
    const { file, args } = platform !== 'win32' ? { file: '/bin/sh', args: ['-c', TERMINAL_WRAP, 'ade-sched', title, invocation.file, ...invocation.args] } : invocation;
    const tab = await host.terminal({ root: workflow.scope.type === 'project' ? workflow.scope.root : '', cwd, file, args, env, title, front: held.run.trigger === 'button' });
    mark({ pid: tab.pid, terminal: { projectId: tab.projectId, id: tab.id } });
    let tail = '', text = '', timer = null, why = '';
    return new Promise((resolve, reject) => {
      let settled = false, release = () => {};
      const end = exitCode => {
        if (settled) return; settled = true;
        if (timer) clearTimer(timer); release();
        const output = plainText(text);
        if (why) reject(nodeError(why === 'timeout' ? `제한 시간 ${node.timeoutSec}초가 지났습니다.` : '멈췄습니다.', { output, stopped: why !== 'timeout' }));
        else if (exitCode === 0) resolve({ output, exit: 0 });
        else reject(nodeError(`종료 코드 ${exitCode ?? '없음'}로 끝났습니다.`, { output, exit: exitCode ?? null }));
      };
      release = onStop(reason => { why = reason || 'stopped'; tab.close(); end(null); });
      tab.onData(data => {
        if (settled) return;
        const found = END_MARK.exec(tail + data);
        tail = (tail + data).slice(-32);
        const cleaned = data.replace(END_MARKS, '');
        text = (text + cleaned).slice(-256 * 1024);
        void log.write(cleaned);
        if (found) end(Number(found[1]));
      });
      tab.onExit(event => end(event?.exitCode));
      if (node.timeoutSec) { timer = setTimer(() => { why = 'timeout'; tab.close(); end(null); }, node.timeoutSec * 1000); timer.unref?.(); }
    });
  }

  // ---- processes a shell node leaves running ("keep running") ----
  function kill(proc) {
    if (!proc) return;
    if (proc.key) { proc.kill('SIGTERM'); return; } // the pty-host ends its whole process group
    if (!proc.pid) return;
    if (platform === 'win32') { try { spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {}); } catch { proc.kill(); } return; }
    try { process.kill(-proc.pid, 'SIGTERM'); } catch { try { proc.kill('SIGTERM'); } catch { /* gone */ } }
    const late = setTimer(() => { try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* gone */ } }, 3000); late.unref?.();
  }
  function watchProc(workflow, item, proc) {
    item.proc = proc;
    proc.stdout?.on('data', chunk => void item.output.write(String(chunk)));
    proc.stderr?.on('data', chunk => void item.output.write(errText(String(chunk))));
    const gone = info => {
      if (item.gone) return; item.gone = true;
      procs.delete(item.id);
      void item.output.close();
      host.changed({ workflowId: workflow.id, procs: true });
      // One that ends by itself (not turned off) is news: whoever left it running thinks it is up.
      if (!item.stopping && !item.settling && workflow.settings?.notifyFailure !== false) host.notify({ title: `${workflow.name}: ${item.name} 프로세스가 저절로 꺼졌습니다`, body: clip(info, 200), workflowId: workflow.id, status: 'failed' });
    };
    proc.on('error', error => gone(error.message));
    proc.on('close', (code, signal) => gone(`종료 코드 ${code ?? signal}`));
  }
  async function keepRunning(workflow, held, node, { invocation, cwd, env, log, mark }) {
    const already = [...procs.values()].find(item => item.workflowId === workflow.id && item.nodeId === node.id && !item.gone);
    if (already && !workflow.settings.concurrent) { await log.write(`이미 켜져 있어 그대로 둡니다(pid ${already.pid}).\n`); mark({ proc: already.id }); return { output: String(already.pid ?? '') }; }
    const id = newId(), name = nodeLabel(node), startedAt = now();
    const meta = { kind: 'sched-proc', workflowId: workflow.id, procId: id, nodeId: node.id, runId: held.run.id, name, startedAt, cwd };
    const proc = host.spawnProc?.(invocation.file, invocation.args, { cwd, env, meta }) ?? spawn(invocation.file, invocation.args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: platform !== 'win32', ...invocation.options });
    const item = { id, workflowId: workflow.id, runId: held.run.id, nodeId: node.id, name, cwd, startedAt, output: store.procOutput(workflow.id, id), stopping: false, settling: true, gone: false, pid: null };
    procs.set(id, item);
    watchProc(workflow, item, proc);
    await new Promise(resolve => { proc.once('spawn', resolve); proc.once('error', resolve); });
    item.pid = proc.pid ?? null;
    mark({ proc: id, pid: item.pid });
    host.changed({ workflowId: workflow.id, procs: true });
    await new Promise(resolve => { const timer = setTimer(resolve, KEEP_SETTLE_MS); timer.unref?.(); });
    item.settling = false;
    if (item.gone) throw nodeError(`켠 뒤 ${KEEP_SETTLE_MS / 1000}초 안에 꺼졌습니다.`, { output: plainText(await store.readProcOutput(workflow.id, id).catch(() => '')) });
    await log.write(`켜 두었습니다(pid ${item.pid}).\n`);
    return { output: String(item.pid ?? '') };
  }

  // ---- a run ----
  async function finish(workflow, runId, result) {
    const held = live.get(runId);
    if (!held || held.ended) return held?.run ?? null;
    held.ended = true;
    for (const session of held.sessions.values()) await closeSession(session).catch(() => {});
    callers.delete(`sched-${runId}`);
    await held.output.close().catch(() => {});
    // The files are copied now, so a run that writes the same path later does not change what this run made.
    const artifacts = held.artifacts.length ? await snapshotArtifacts(held.artifacts, store.snapshotDir(workflow.id, runId)).catch(() => held.artifacts) : [];
    const status = held.why && result.status === 'stopped' ? stoppedAs(held.why) : result.status;
    const run = await record(workflow, {
      id: runId, status, endedAt: now(), lastLine: held.output.lastLine(), nodes: result.nodes ?? held.run.nodes ?? {}, vars: result.vars ?? held.run.vars ?? {},
      ...(result.error && { error: clip(result.error, 300) }), ...(result.failure && { failure: result.failure }), ...(result.message && { message: clip(result.message, 300) }),
      ...(artifacts.length && { artifacts }), ...(status === 'interrupted' && !held.run.resumedFrom && { resumable: true })
    });
    live.delete(runId);
    if ((status === 'failed' || status === 'timeout') && workflow.settings.notifyFailure) host.notify({ title: `${workflow.name} ${status === 'timeout' ? '시간 초과로 멈췄습니다' : '실패했습니다'}`, body: clip(run.error || run.lastLine || '', 200), workflowId: workflow.id, runId, status });
    await extensions.runEnded(workflow, run).catch(() => {});
    ended(workflow, run);
    return run;
  }

  // Starts a run: `why` is the rule that keeps it from starting now. `issue`: the issue it is about (an issue event, its button); `resume`: a run a
  // restart cut off goes on (graph.js `resume`).
  async function begin(workflow, { trigger, scheduleId, note, issue = null, input = null, why = '', from, resume }) {
    const base = { id: newId(), workflowId: workflow.id, trigger, ...(scheduleId && { scheduleId }), ...(note && { note: clip(note, 120) }), ...(input && { input }), ...(from && { resumedFrom: from }), ...(issue && { issue: { db: issue.db, id: issue.id, title: clip(issue.title, 120) } }), startedAt: now() };
    if (why) {
      if (trigger === 'schedule' || trigger === 'event' || trigger === 'resume') { const run = await record(workflow, { ...base, status: 'skipped', endedAt: now(), reason: why }); ended(workflow, run); return run; }
      throw fault('SCHED_BLOCKED', why, 409);
    }
    const run = await store.record(workflow.id, { ...base, status: 'running', nodes: {} });
    const held = { run, workflow, output: store.output(workflow.id, run.id), ended: false, why: '', sessions: new Map(), artifacts: [], stop: () => {} };
    live.set(run.id, held);
    changed(workflow, run);
    const graph = runGraph({
      workflow, run, actions: { ...actions, ...extensions.actions }, store, host, now, setTimer, clearTimer, asks, resume: resume ?? null,
      trigger: { kind: trigger, note: note ?? '' }, issue, input,
      procOn: name => { const node = workflow.nodes.find(item => item.name === name); return Boolean(node) && [...procs.values()].some(item => item.workflowId === workflow.id && item.nodeId === node.id && !item.gone); },
      write: text => held.output.write(`${text}\n`),
      // A node's output goes to its own log and to the run's (the whole run reads in order, its digest sees every node).
      nodeLog: nodeId => { const own = store.output(workflow.id, run.id, nodeId); return { write: chunk => Promise.all([own.write(chunk), held.output.write(chunk)]), close: () => own.close() }; },
      progress: (nodes, values) => held.ended ? null : record(workflow, { id: run.id, nodes, vars: values })
    });
    held.stop = why => { held.why = why; graph.stop(why); };
    void graph.run().then(result => finish(workflow, run.id, result), error => finish(workflow, run.id, { status: 'failed', error: error?.message ?? String(error) }));
    return run;
  }

  // The values of the named nodes that ended before a restart, read back from their own logs (an AI node's output is its answer).
  async function valuesOf(workflow, run) {
    const values = {};
    for (const node of workflow.nodes) {
      const was = run.nodes?.[node.id];
      if (!node.name || was?.status !== 'done') continue;
      const output = plainText(await store.readOutput(workflow.id, run.id, null, node.id).catch(() => ''));
      values[node.name] = { status: 'done', exit: was.exit ?? null, output: output.slice(-256 * 1024), answer: output.slice(-256 * 1024) };
    }
    return values;
  }

  const api = {
    // Starts a run. `trigger`: who asked (see the top). `issue`: { db, id } of the issue it is about. A schedule or an issue event that may not run
    // now gets a skipped run; anyone else gets the reason as an error.
    async start(workflowId, { trigger = 'button', scheduleId, note, issue: ref = null, input: given = undefined } = {}) {
      const input = cleanRunInput(given);
      const workflow = await store.get(workflowId);
      if (!workflow) throw fault('NOT_FOUND', '워크플로를 찾을 수 없습니다.', 404);
      const issue = ref ? await extensions.issueOf(ref.db, ref.id) : null;
      if (ref && !issue) throw fault('NOT_FOUND', '이슈를 찾을 수 없습니다.', 404);
      return begin(workflow, { trigger, scheduleId, note, issue, input, why: await blocked(workflow, { issue, trigger }) });
    },
    // Stops one run, or every run of a workflow (`runId` omitted).
    async stop(workflowId, runId, { why = 'user' } = {}) {
      const targets = runningOf(workflowId).filter(item => !runId || item.run.id === runId);
      if (runId && !targets.length) throw fault('NOT_FOUND', '실행 중이 아닙니다.', 404);
      for (const held of targets) held.stop(why);
      return { stopped: targets.length };
    },
    // A person's answer to an ask node: an option's id, or what they wrote. NOT_FOUND when nothing waits there.
    async answerAsk(workflowId, runId, nodeId, input = {}) {
      const held = live.get(runId);
      const node = held?.workflow.id === workflowId ? held.workflow.nodes.find(item => item.id === nodeId && item.type === 'ask') : null;
      const answer = asks.get(`${runId}\0${nodeId}`);
      if (!node || !answer) throw fault('NOT_FOUND', '기다리는 질문이 없습니다. 이미 답했거나 시간이 지났을 수 있습니다.', 404);
      answer(checkAnswer(node, input));
      return { answered: true };
    },
    // Every question of an ask node that waits for a person now, oldest first (the home's 답 기다림).
    async waiting() {
      const out = [];
      for (const held of live.values()) {
        if (held.ended) continue;
        for (const [nodeId, item] of Object.entries(held.run.nodes ?? {})) {
          if (!item?.waiting || !asks.has(`${held.run.id}\0${nodeId}`)) continue;
          const node = held.workflow.nodes.find(entry => entry.id === nodeId);
          out.push({ workflowId: held.workflow.id, name: held.workflow.name, runId: held.run.id, nodeId, label: node ? nodeLabel(node) : '', ...item.waiting, ...(held.run.issue && { issue: held.run.issue }) });
        }
      }
      return out.sort((a, b) => a.at - b.at);
    },
    // Processes shell nodes left running, of one workflow or all of them.
    procs: workflowId => [...procs.values()].filter(item => !item.gone && (!workflowId || item.workflowId === workflowId)).map(({ id, workflowId: owner, runId, nodeId, name, pid, startedAt, cwd, output }) => ({ id, workflowId: owner, runId, nodeId, name, pid, startedAt, cwd, lastLine: output.lastLine() })),
    async stopProc(workflowId, procId) {
      const item = procs.get(procId);
      if (!item || item.workflowId !== workflowId || item.gone) throw fault('NOT_FOUND', '켜져 있는 프로세스가 아닙니다.', 404);
      item.stopping = true; kill(item.proc);
      return { stopped: true };
    },
    procOutput: procId => procs.get(procId)?.output ?? null,
    // What a window draws for each workflow: how many run now, how its last run ended, when the cooldown ends, questions waiting, processes left on.
    async summary() {
      const out = {};
      for (const workflow of await store.list()) {
        const recent = await store.runs(workflow.id, { limit: 30 }), last = recent.find(item => item.status !== 'skipped'), cool = recent.find(coolsDown);
        const running = runningOf(workflow.id);
        const asking = running.reduce((sum, held) => sum + Object.entries(held.run.nodes ?? {}).filter(([nodeId, item]) => item?.waiting && asks.has(`${held.run.id}\0${nodeId}`)).length, 0);
        const on = [...procs.values()].filter(item => item.workflowId === workflow.id && !item.gone).length;
        out[workflow.id] = {
          running: running.length,
          ...(last && { last: { id: last.id, status: last.status, startedAt: last.startedAt, endedAt: last.endedAt, ...(last.error && { error: last.error }) } }),
          ...(asking && { asking }), ...(on && { procs: on }),
          ...(workflow.settings.cooldownSec && cool && cool.startedAt + workflow.settings.cooldownSec * 1000 > now() && { cooldownUntil: cool.startedAt + workflow.settings.cooldownSec * 1000 })
        };
      }
      return out;
    },
    liveOutput: runId => live.get(runId)?.output ?? null,
    onEnd(listener) { enders.add(listener); return () => enders.delete(listener); },
    async waitEnd(workflowId, runId) {
      const run = await store.run(workflowId, runId);
      if (!run || run.status !== 'running') return run;
      if (!live.has(runId)) return await store.run(workflowId, runId);
      return new Promise(resolve => { const list = waiting.get(runId) ?? []; list.push(resolve); waiting.set(runId, list); });
    },
    // A run doing something now; one that only waits for the person's answer is not.
    working: () => [...live.values()].some(held => !held.ended && !Object.entries(held.run.nodes ?? {}).some(([nodeId, item]) => item?.waiting && asks.has(`${held.run.id}\0${nodeId}`))),
    isRunning: workflowId => runningOf(workflowId).length > 0,
    blocked: async (workflowId, options) => { const workflow = await store.get(workflowId); return workflow ? blocked(workflow, options) : '워크플로를 찾을 수 없습니다.'; },
    // The issue DB plugs its nodes and hooks in (issues.js).
    extend(more) { Object.assign(extensions, { ...more, actions: { ...extensions.actions, ...more.actions } }); },
    // The runs going now about an issue (its detail shows them).
    runsOfIssue: (db, id) => [...live.values()].filter(held => !held.ended && held.run.issue?.db === db && held.run.issue?.id === id).map(held => ({ workflowId: held.workflow.id, runId: held.run.id, name: held.workflow.name, startedAt: held.run.startedAt })),
    activeNode: ref => ref && activeNodes.get(ref.projectId + '\0' + ref.chatId),
    watchCompact,
    caller: id => callers.get(id) ?? null,
    onChatEvent(projectId, chatId, event) { chatWaits.get(`${projectId}\0${chatId}`)?.(event); },
    // What a chat this server opened loads with its session (chat-launch-files.js preload); null for every other chat.
    preload: (projectId, chatId) => ownChats.has(`${projectId}\0${chatId}`) ? SESSION_PRELOAD : null,
    running: () => [...live.values()].filter(item => !item.ended).map(item => ({ workflowId: item.workflow.id, runId: item.run.id, name: item.workflow.name })),
    // After a start of the server: processes a previous server left in the pty-host are taken back; runs it left are over, and a run the restart cut
    // off goes on from the nodes that were running.
    async recover() {
      const kept = await Promise.resolve(host.listProcs?.()).catch(() => []) ?? [];
      for (const item of kept) {
        const meta = item.meta;
        if (meta?.kind !== 'sched-proc' || !host.attachProc) continue;
        const workflow = await store.get(meta.workflowId);
        if (!workflow) continue;
        try {
          const proc = await host.attachProc(item.key);
          const held = { id: meta.procId, workflowId: workflow.id, runId: meta.runId, nodeId: meta.nodeId, name: meta.name, cwd: meta.cwd, startedAt: meta.startedAt, pid: proc.pid ?? null, output: store.procOutput(workflow.id, meta.procId), stopping: false, settling: false, gone: false };
          procs.set(held.id, held);
          watchProc(workflow, held, proc);
        } catch { /* it ended in the meantime */ }
      }
      for (const run of await store.open()) {
        const workflow = await store.get(run.workflowId);
        if (!workflow) continue;
        ended(workflow, await record(workflow, { id: run.id, status: 'interrupted', endedAt: now(), ...(!run.resumedFrom && { resumable: true }) }));
      }
      for (const workflow of await store.list()) {
        const cut = (await store.runs(workflow.id, { limit: 5 })).find(run => run.resumable && !run.resumedBy);
        if (!cut) continue;
        const known = new Set(workflow.nodes.map(node => node.id));
        const from = Object.entries(cut.nodes ?? {}).filter(([id, node]) => known.has(id) && (node.status === 'running' || node.status === 'stopped')).map(([id]) => id);
        if (!from.length || now() - cut.startedAt > RESUME_MS) { await record(workflow, { id: cut.id, resumable: false }); continue; }
        try {
          const issue = cut.issue ? await extensions.issueOf(cut.issue.db, cut.issue.id) : null;
          const next = await begin(workflow, { trigger: 'resume', note: '다시 시작한 뒤 이어서', from: cut.id, issue, input: cut.input ?? null, resume: { nodes: cut.nodes, vars: cut.vars ?? {}, from, values: await valuesOf(workflow, cut) } });
          await record(workflow, { id: cut.id, resumedBy: next.id, resumable: false });
        } catch { /* it stays interrupted */ }
      }
    },
    // The app quits: runs are stopped and recorded as cut off; processes left running end with the app (`stopProcs`), else stay in the pty-host.
    async shutdown({ stopProcs = true } = {}) {
      for (const item of [...procs.values()]) {
        if (!stopProcs && item.proc?.key) { item.proc.detach?.(); procs.delete(item.id); continue; }
        item.stopping = true; kill(item.proc);
      }
      for (const held of [...live.values()]) held.stop('shutdown');
      const deadline = now() + 3000;
      while (live.size && now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
      for (const held of [...live.values()]) await finish(held.workflow, held.run.id, { status: 'interrupted' }).catch(() => {});
    },
    ENDED
  };
  return api;
}

// The text of an MCP tools/call result.
export const resultText = result => Array.isArray(result?.content) ? result.content.filter(item => item?.type === 'text').map(item => item.text).join('\n').trim().slice(0, 20_000) : typeof result === 'string' ? result : result ? JSON.stringify(result).slice(0, 20_000) : '';
