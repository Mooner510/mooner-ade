// Runs scheduler Commands (docs/SCHEDULER.md) and keeps what each run did. A run is { id, commandId, kind, trigger, status, startedAt, endedAt?, ... }:
//   status   running | done | failed | timeout | stopped | skipped | interrupted
//   trigger  button (the window, a remote device, a placed button) | schedule | agent (an MCP tool) | plugin | workflow
// The rules of a run once (every kind but service): a second run while one still runs only when the Command allows it, and none before the cooldown
// from the last start is over (a run that was stopped or skipped starts none). A schedule that meets either is recorded as skipped; a person or an agent is told why instead.
// A service runs until it is turned off; with `multi` each start is another instance, and each one can be turned off alone.
//   host: what the local server lends this module
//     home()                                   the folder a Command without one runs in
//     shell(id)                                -> { id, path } (shells.js resolveShell)
//     env()                                    the environment scripts get (the terminal's, with what plugins add)
//     spawnProc(file, args, { cwd, env, meta }) -> a ChildProcess look-alike kept by the pty-host (outlives a server restart), or null
//     attachProc(key)                          -> the same for one a previous server left
//     listProcs()                              -> [{ key, meta }] of the pty-host
//     terminal({ root, cwd, file, args, env, title, front }) -> { projectId, id, pid, onData, onExit, close } (a terminal tab of the window; `front`: the user pressed
//     tools({ root })                          -> [{ server, tools: [{ name }] }] the MCP servers a step can reach (a workflow's check node asks it)
//       the button, so the tab comes to the front; a schedule, an agent, a plugin or a workflow adds it behind and never takes the user's focus)
//     chatProject(root)                        -> the project a chat Command runs in (opened without a window when not open)
//     openChat(project, chatId, options), chat(projectId, chatId), closeChat(project, chatId)
//     account(agent, id)                       -> { account, auth }
//     callTool({ server, tool, args, command, run }) -> the MCP tool's result (ade_control, agent_bus, a plugin's)
//     notify({ title, body })                  an OS notification (and a push to a phone)
//     changed(event)                           tells the windows
import { spawn } from 'node:child_process';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fault } from '../files.js';
import { runShell, shellInvocation } from '../chat-shell.js';
import { josa } from './josa.js';
import { digestEvents } from '../orchestrator.js';
import { clean, workFolder } from './model.js';
import { artifactMarks, collectArtifacts, ARTIFACT_LIMITS } from './artifacts.js';
import { asks, decisionPrompt, judgeRun, parseResult, resultGuide, waitsDecision } from './result.js';
import { plainText, runWorkflow, substitute, substituteDeep, workflowRefs } from './workflow.js';
import { jobContext, jobStatus, parseTasks } from './jobs.js';

const ENDED = ['done', 'failed', 'timeout', 'stopped', 'skipped', 'interrupted'];
const TITLES = { done: '끝났습니다', failed: '실패했습니다', timeout: '시간 초과로 멈췄습니다', stopped: '중지했습니다', interrupted: '앱이 다시 시작되어 끊겼습니다' };
const clip = (value, max) => { const flat = String(value ?? '').replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
const POLL_MS = 5000;
// How a run that was ended on purpose is recorded: its time ran out, the app quit under it, or someone turned it off.
const stoppedAs = why => why === 'timeout' ? 'timeout' : why === 'shutdown' ? 'interrupted' : 'stopped';

// The program and arguments that run a script file: its extension names the interpreter. Anything else is run as a program itself.
export function fileInvocation(file, args, { shell, platform = process.platform } = {}) {
  const ext = path.extname(file).toLowerCase(), name = path.basename(shell?.path ?? '').toLowerCase().replace(/\.exe$/, '');
  if (ext === '.ps1') {
    const program = name === 'pwsh' || name === 'powershell' ? shell.path : platform === 'win32' ? 'powershell.exe' : 'pwsh';
    return { file: program, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, ...args], options: {} };
  }
  if (ext === '.bat' || ext === '.cmd') {
    const quoted = [file, ...args].map(item => /[\s&()^%!"]/.test(item) ? `"${item.replaceAll('"', '""')}"` : item).join(' ');
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${quoted}"`], options: { windowsVerbatimArguments: true } };
  }
  if (ext === '.sh' || ext === '.bash' || ext === '.zsh') {
    const program = ext === '.zsh' ? 'zsh' : platform === 'win32' && name === 'bash' ? shell.path : 'bash';
    return { file: program, args: [file, ...args], options: {} };
  }
  return { file, args: [...args], options: {} };
}
// stderr in a log: red, so it reads apart from stdout (the log view draws it; plainText drops it).
const errText = text => text ? `\x1b[31m${text}\x1b[0m` : text;
// The runs a cooldown counts from: not one that was skipped, nor one a person (or a stop of what ran it) stopped.
// A run whose AI asked the person something nobody answered yet (result.js waitsDecision): the red marks and the inbox.
const looks = waitsDecision;
const unseen = runs => runs.filter(looks).length;
// How many Job runs start by themselves at once (a handler Command with `job.auto`), and how often a queue that could not start one looks again.
export const JOB_AUTO = { concurrent: 2, retryMs: 30_000 };
// A workflow run the app's restart cut off goes on after the restart, unless it started longer ago than this.
export const RESUME_MS = 24 * 3600_000;
// Only a workflow that is not a step of another (that one runs its step again) and that the quit or a crash cut off, not a stop.
const resumable = (command, run, status) => command.kind === 'workflow' && status === 'interrupted' && !run?.parent;
// How many recent runs of each Command the inbox looks through.
const INBOX_DEPTH = 50;
const coolsDown = run => run.status !== 'skipped' && run.status !== 'stopped';
// A terminal run's wrapper (POSIX): $1 the tab title, then the program and its arguments. The end mark carries the exit code.
// Added to the prompt of a chat Command that may not hand work off: a turn that ends while a sub-agent still works reports half of the job.
const NO_SUBAGENTS = '(ADE 스케줄러) 하위 에이전트(Task, 서브에이전트)와 백그라운드 작업을 쓰지 마세요. 이 턴 안에서 직접 끝내고, 모든 조사가 끝난 뒤에 답을 쓰세요.';
const TERMINAL_WRAP = 'printf "\\033]0;%s\\007" "$1"; shift; "$@"; code=$?; printf "\\033]633;ade-end;%s\\007" "$code"; printf "\\r\\n\\033[2m끝났습니다(종료 코드 %s). Enter를 누르면 탭을 닫습니다.\\033[0m\\r\\n" "$code"; read _; exit $code';
const END_MARK = /\x1b\]633;ade-end;(\d+)\x07/, END_MARKS = /\x1b\]633;ade-end;\d*\x07?/g;
export const invocationOf = (spec, shell, platform) => spec.source === 'file' ? fileInvocation(spec.file, spec.args ?? [], { shell, platform }) : shellInvocation(shell, spec.script, platform);

export function createExecutor({ store, host, now = Date.now, newId = randomUUID, platform = process.platform, pollMs = POLL_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  // runId -> { run, command, stop(why), output }: what runs in this server.
  const live = new Map();
  // runId of a chat run -> its listener for the chat's events (onChatEvent).
  const chatWaits = new Map();
  const fullAnswers = new Map();
  const startingJobs = new Set();
  // Workflow nodes waiting for a person (`${runId}\0${nodeId}` -> answer(decision)); `answerConfirm` is what a press of approve or skip calls.
  const confirms = new Map();
  // Tool calls of an `ade` run name it with a caller id only this server knows (sched/caller).
  const callers = new Map();

  const changed = (command, run) => host.changed({ commandId: command.id, run });
  // Who wants to know when a run ends (the schedule engine counts it, a workflow waits for it), and the runs awaited by id.
  const enders = new Set(), waiting = new Map();
  function ended(command, run) {
    for (const listener of enders) { try { listener(command, run); } catch { /* a listener's fault is its own */ } }
    for (const resolve of waiting.get(run.id) ?? []) resolve(run);
    waiting.delete(run.id);
  }
  async function record(command, change) {
    const run = await store.record(command.id, change);
    const held = live.get(run.id); if (held) held.run = run;
    changed(command, run);
    return run;
  }
  function tell(command, run) {
    // A service that ends without being turned off went down by itself, whatever its exit code: that is its failure notice (its on and off have their own).
    const down = run.status !== 'stopped' && run.status !== 'skipped';
    const wanted = command.kind === 'service' ? command.notify.failure && down : run.status === 'done' ? command.notify.success : command.notify.failure && down;
    // What an AI reports for the person to look at has its own notice, not the success one.
    const made = run.artifacts?.length ? `산출물 ${run.artifacts[0].name}${run.artifacts.length > 1 ? ` 외 ${run.artifacts.length - 1}개` : ''}` : '';
    const said = text => clip([text, made].filter(Boolean).join(', '), 200);
    if (asks(run)) {
      if (command.notify.attention !== false) host.notify({ title: `${command.name}: 확인이 필요합니다`, body: said(run.result.ask || run.result.title || run.lastLine || ''), commandId: command.id, runId: run.id, status: 'attention' });
      return;
    }
    if (!wanted) return;
    host.notify({ title: command.kind === 'service' && run.status !== 'interrupted' ? `${command.name}${josa(command.name, '이/가')} 저절로 꺼졌습니다` : `${command.name} ${TITLES[run.status] ?? run.status}`, body: said(run.error || run.lastLine || ''), commandId: command.id, runId: run.id, status: run.status });
  }
  // The files a run made (artifacts.js): the paths it printed after `ADE_ARTIFACT:`, checked; a workflow gathers those of the runs of its steps.
  async function artifactsOf(command, text, nodes) {
    try {
      if (command.kind === 'service') return [];
      if (command.kind === 'workflow') {
        const found = [];
        for (const item of Object.values(nodes ?? {})) for (const file of (item?.runId && item.commandId ? (await store.run(item.commandId, item.runId))?.artifacts : null) ?? []) if (found.length < ARTIFACT_LIMITS.count && !found.some(other => other.path === file.path)) found.push(file);
        return found;
      }
      const marks = artifactMarks(text);
      return marks.length ? await collectArtifacts(marks, { home: host.home(), cwd: workFolder(command, host.home()) }) : [];
    } catch { return []; }
  }
  async function finish(command, runId, status, extra = {}) {
    const held = live.get(runId);
    if (!held || held.ended) return held?.run ?? null;
    held.ended = true;
    await held.output?.close().catch(() => {});
    // What the run printed (an AI chat: its answer): its files (artifacts.js) and the tasks it reported (jobs.js) are read from it.
    const text = command.kind === 'workflow' || command.kind === 'service' ? '' : plainText(await store.readOutput(command.id, runId).catch(() => ''));
    // A script's own result rules may turn its end into a failure, a success or a question (result.js judgeRun).
    if (command.kind === 'shell' && command.result?.rules?.length && (status === 'done' || status === 'failed')) {
      const judged = judgeRun(command.result.rules, text, extra.exitCode ?? null);
      if (judged) { status = judged.status; extra = { ...extra, result: judged.result }; }
    }
    const artifacts = await artifactsOf(command, text, extra.nodes);
    // The tasks are kept before the run reads as ended, so whoever waits for the end finds its cards.
    let reported = false;
    if (status === 'done' && text.includes('tasks')) { const tasks = parseTasks(text); if (tasks.length) reported = await store.jobsRecord(command.id, runId, tasks, now()).then(() => true, () => false); }
    const run = await record(command, { id: runId, status, endedAt: now(), ...(held.output && { lastLine: held.output.lastLine() }), ...(artifacts.length && { artifacts }), ...(resumable(command, held.run, status) && { resumable: true }), ...extra });
    live.delete(runId);
    tell(command, run);
    ended(command, run);
    // A Job run that ends frees a place in the queue; a report may add Jobs that start by themselves.
    if (reported) void queueJobs(command, held.context?.parent?.commandId ?? command.id).catch(() => {});
    if (autoRuns.delete(runId) || autoQueue.length) drainJobs();
    return run;
  }
  const runningOf = commandId => [...live.values()].filter(item => item.command.id === commandId && !item.ended);

  // Whether a run of `command` may start now; a reason (Korean, shown as it is) when not.
  async function blocked(command) {
    if (command.kind === 'service') return !command.service.multi && runningOf(command.id).length ? '이미 켜져 있습니다.' : '';
    if (!command.once.concurrent && runningOf(command.id).length) return '이전 실행이 아직 끝나지 않았습니다.';
    if (command.once.cooldownSec) {
      const last = (await store.runs(command.id, { limit: 20 })).find(coolsDown);
      const until = last ? last.startedAt + command.once.cooldownSec * 1000 : 0;
      if (until > now()) return `쿨다운 중입니다(${Math.ceil((until - now()) / 1000)}초 남음).`;
    }
    return '';
  }

  // ---- shell: once, as a log, or in a terminal tab ----
  async function shellRun(command, held) {
    const spec = command.shell, shell = host.shell(spec.shell), cwd = workFolder(command, host.home()), env = { ...host.env(), ...spec.env, ...held.context?.env };
    if (spec.terminal) return terminalRun(command, held, { spec, shell, cwd, env, timeoutSec: spec.timeoutSec });
    const controller = new AbortController();
    held.stop = why => { held.why = why; controller.abort(); };
    const { file, args, options } = invocationOf(spec, shell, platform);
    const result = await runShell({ command: '', invocation: { file, args, options }, cwd, env, shell, timeoutMs: spec.timeoutSec * 1000, signal: controller.signal, platform, onOutput: (stream, text) => void held.output.write(stream === 'stderr' ? errText(text) : text) });
    const status = result.status === 'done' ? 'done' : result.status === 'timeout' ? 'timeout' : result.status === 'stopped' ? stoppedAs(held.why) : 'failed';
    return finish(command, held.run.id, status, { exitCode: result.exitCode, ...(result.error && { error: clip(result.error, 300) }), ...(result.status === 'limit' && { error: '출력이 너무 많아 멈췄습니다.' }) });
  }
  async function terminalRun(command, held, { spec, shell, cwd, env, timeoutSec }) {
    const direct = invocationOf(spec, shell, platform), wrap = platform !== 'win32';
    // On POSIX the tab outlives the script: a small sh names the tab after the Command, runs the script, marks its end (an OSC the terminal
    // does not draw, read here to end the run) and waits for Enter, so the last output stays readable. Windows runs the script as it is.
    const { file, args } = wrap ? { file: '/bin/sh', args: ['-c', TERMINAL_WRAP, 'ade-sched', command.name, direct.file, ...direct.args] } : direct;
    const tab = await host.terminal({ root: command.scope.type === 'project' ? command.scope.root : '', cwd, file, args, env, title: command.name, front: held.run.trigger === 'button' });
    let timer = null, tail = '', done = null;
    held.stop = why => { held.why = why; tab.close(); };
    const ended = new Promise(resolve => { done = resolve; });
    const end = exitCode => {
      if (timer) clearTimer(timer);
      done(finish(command, held.run.id, held.why ? stoppedAs(held.why) : exitCode === 0 ? 'done' : 'failed', { exitCode: exitCode ?? null }));
    };
    tab.onData(data => {
      if (held.ended) return;
      // The mark may come split over two chunks: the end of the last one is kept to find it.
      const mark = END_MARK.exec(tail + data);
      tail = (tail + data).slice(-32);
      void held.output.write(data.replace(END_MARKS, ''));
      if (mark) end(Number(mark[1]));
    });
    tab.onExit(event => { if (!held.ended) end(event?.exitCode); });
    if (timeoutSec) { timer = setTimer(() => held.stop('timeout'), timeoutSec * 1000); timer.unref?.(); }
    await record(command, { id: held.run.id, pid: tab.pid, terminal: { projectId: tab.projectId, id: tab.id } });
    return ended;
  }

  // ---- service: runs until turned off, restarted when it ends by itself and the Command says so ----
  function watchProc(command, held, proc, attempt) {
    let ended = false;
    held.proc = proc;
    held.stop = why => { held.why = why; held.restarting = false; kill(proc); };
    proc.stdout?.on('data', chunk => void held.output.write(String(chunk)));
    proc.stderr?.on('data', chunk => void held.output.write(errText(String(chunk))));
    proc.on('error', error => { if (!ended) { ended = true; void exited(command, held, { error: error.message }, attempt); } });
    proc.on('close', (code, signal) => { if (!ended) { ended = true; void exited(command, held, { code, signal }, attempt); } });
  }
  function kill(proc) {
    if (proc.key) { proc.kill('SIGTERM'); return; } // the pty-host ends its whole process group
    if (!proc.pid) return;
    if (platform === 'win32') { try { spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {}); } catch { proc.kill(); } return; }
    try { process.kill(-proc.pid, 'SIGTERM'); } catch { try { proc.kill('SIGTERM'); } catch { /* gone */ } }
    const late = setTimer(() => { try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* gone */ } }, 3000); late.unref?.();
  }
  function startProc(command, held) {
    const spec = command.service, shell = host.shell(spec.shell), cwd = workFolder(command, host.home()), env = { ...host.env(), ...spec.env, ...held.context?.env };
    const { file, args, options } = invocationOf(spec, shell, platform);
    const meta = { kind: 'sched', commandId: command.id, runId: held.run.id, startedAt: held.run.startedAt };
    return host.spawnProc?.(file, args, { cwd, env, meta }) ?? spawn(file, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: platform !== 'win32', ...options });
  }
  async function serviceRun(command, held) {
    const spec = command.service;
    if (spec.terminal) {
      const shell = host.shell(spec.shell), cwd = workFolder(command, host.home()), env = { ...host.env(), ...spec.env, ...held.context?.env };
      return terminalRun(command, held, { spec, shell, cwd, env, timeoutSec: spec.timeoutSec });
    }
    const proc = startProc(command, held);
    watchProc(command, held, proc, 0);
    await new Promise(resolve => { proc.once('spawn', resolve); proc.once('error', resolve); });
    if (proc.pid) await record(command, { id: held.run.id, pid: proc.pid, ...(proc.key && { procKey: proc.key }) });
    if (spec.timeoutSec) { const timer = setTimer(() => { if (!held.ended) held.stop('timeout'); }, spec.timeoutSec * 1000); timer.unref?.(); }
    return held.run;
  }
  async function exited(command, held, { code, signal, error }, attempt) {
    if (held.ended) return;
    const restart = command.service?.restart;
    // Ended by itself (not turned off): started again after a pause, as many times as the Command allows.
    if (!held.why && restart?.on && attempt < restart.max) {
      await held.output.write(`\n[ADE] 프로세스가 끝났습니다(${error ?? `exit ${code ?? signal}`}). ${restart.delaySec}초 뒤 다시 시작합니다(${attempt + 1}/${restart.max}).\n`);
      held.restarting = true;
      await record(command, { id: held.run.id, restarts: attempt + 1 });
      const timer = setTimer(() => {
        if (held.ended || !held.restarting) return;
        const proc = startProc(command, held);
        watchProc(command, held, proc, attempt + 1);
        proc.once('spawn', () => void record(command, { id: held.run.id, pid: proc.pid, ...(proc.key && { procKey: proc.key }) }));
      }, restart.delaySec * 1000);
      timer.unref?.();
      held.stop = why => { held.why = why; held.restarting = false; clearTimer(timer); void finish(command, held.run.id, stoppedAs(why)); };
      return;
    }
    const status = held.why ? stoppedAs(held.why) : 'failed';
    await finish(command, held.run.id, status, { exitCode: code ?? null, ...(error && { error: clip(error, 300) }), ...(!held.why && { error: clip(error ?? `프로세스가 스스로 끝났습니다(exit ${code ?? signal}).`, 300) }) });
  }

  // ---- ade: steps that call ADE's own tools or a plugin's MCP tools ----
  async function adeRun(command, held) {
    const caller = `sched-${held.run.id}`;
    callers.set(caller, { command, runId: held.run.id });
    let stopped = false;
    held.stop = why => { held.why = why; stopped = true; };
    const steps = [];
    try {
      for (const [index, step] of command.ade.steps.entries()) {
        if (stopped) break;
        const started = now();
        try {
          const result = await host.callTool({ server: step.server, tool: step.tool, args: held.context ? substituteDeep(step.args, held.context) : step.args, command, run: held.run, caller });
          const text = resultText(result);
          if (result?.isError) throw new Error(text || '도구가 오류를 돌려주었습니다.');
          steps.push({ index, tool: `${step.server}.${step.tool}`, status: 'done', ms: now() - started });
          await held.output.write(`[${index + 1}] ${step.server}.${step.tool}: ${text || '완료'}\n`);
        } catch (error) {
          steps.push({ index, tool: `${step.server}.${step.tool}`, status: 'failed', ms: now() - started, error: clip(error.message, 300) });
          await held.output.write(`[${index + 1}] ${step.server}.${step.tool}: 실패 — ${error.message}\n`);
          if (step.onFail === 'stop') { await record(command, { id: held.run.id, steps }); return finish(command, held.run.id, 'failed', { error: clip(`${index + 1}번째 단계: ${error.message}`, 300) }); }
        }
        await record(command, { id: held.run.id, steps });
        if (step.waitMs && !stopped) await new Promise(resolve => { const timer = setTimer(resolve, step.waitMs); timer.unref?.(); held.stop = why => { held.why = why; stopped = true; clearTimer(timer); resolve(); }; });
      }
      // Steps told to go on past a failure do not fail the run (a "stop" one already ended it above); the run says how many failed.
      const failed = steps.filter(item => item.status === 'failed').length;
      return finish(command, held.run.id, stopped ? stoppedAs(held.why) : 'done', { steps, ...(failed && { note: `${failed}개 단계가 실패했지만 계속했습니다.` }) });
    } finally { callers.delete(caller); }
  }

  // ---- the chat a run leaves open until its idle compact (chat.js idleCompact) was sent ----
  // The compact is a timer of the open chat, sent a little before the 1-hour prompt cache ends, so a chat closed at the end of its run never gets one. This keeps the chat
  // open, without its process (the chat starts one for the compact), and lets it go when: nothing is left to compact (the cache is known and holds no compact due: it was
  // sent, the context is small, or the window passed), a later run took the chat over (it closes it itself), the person wrote in it (it is theirs now), or `COMPACT_WATCH_MS` is over.
  const COMPACT_WATCH_MS = 75 * 60_000, watchEvery = pollMs * 6; // looked at every 30 s; the first look waits that long for the chat to read its cache
  const watching = new Set();
  const writtenBy = chat => (chat.storedEvents?.() ?? []).filter(event => event.kind === 'message' && event.role === 'user' && !event.by && !/^\/compact/.test(String(event.text ?? event.blocks?.find(block => block.type === 'text')?.text ?? ''))).length;
  function watchCompact(project, chatId) {
    const key = `${project.id}\0${chatId}`;
    if (watching.has(key)) return;
    watching.add(key);
    const began = now(), live = host.chat(project.id, chatId), mine = live ? writtenBy(live) : 0;
    const stop = () => watching.delete(key);
    const tick = async () => {
      const chat = host.chat(project.id, chatId);
      if (!chat || chatWaits.has(key)) { stop(); return; }
      if (writtenBy(chat) > mine) { stop(); return; }
      const state = chat.state(), age = now() - began;
      const due = Boolean(state.cache?.compactAt) || (!state.cache && age < watchEvery) || ['working', 'attention'].includes(state.status);
      if (due && age < COMPACT_WATCH_MS) { setTimer(tick, watchEvery).unref?.(); return; }
      stop();
      await host.closeChat(project, chatId).catch(() => {});
    };
    setTimer(tick, watchEvery).unref?.();
  }

  // ---- chat: a fixed prompt in an AI chat, opened without a tab ----
  const permissionOf = ({ agent, mode }) => mode === 'plan' ? { permissionMode: 'plan' } : mode === 'ask' ? { permissionMode: 'ask' }
    : agent === 'cursor' ? { permissionMode: 'default', runEverything: mode === 'bypass' } : { permissionMode: mode === 'bypass' ? 'bypassPermissions' : 'auto' };
  async function chatRun(command, held) {
    const spec = command.chat, root = command.scope.type === 'project' ? command.scope.root : spec.folder, cwd = spec.folder || root;
    const follow = held.follow;
    const project = await host.chatProject(follow?.chat.root ?? root);
    const kept = follow ? follow.chat : spec.session === 'reuse' ? await store.chatOf(command.id) : null;
    const chatId = kept && kept.projectId === project.id ? kept.chatId : newId();
    if (follow && chatId !== follow.chat.chatId) throw fault('NOT_FOUND', '이어 갈 대화를 찾을 수 없습니다.', 404);
    const { account, auth } = await host.account(spec.agent, spec.account || undefined);
    let chat = host.chat(project.id, chatId);
    const fresh = !chat && !kept?.chatId;
    if (chat && ['working', 'attention'].includes(chat.state().status)) throw fault('CHAT_BUSY', '이어 쓰는 채팅이 아직 작업 중입니다.', 409);
    chat ??= await host.openChat(project, chatId, { cwd, agent: spec.agent, defaults: { auth, account } });
    if (spec.session === 'reuse' && !follow) await store.setChat(command.id, { projectId: project.id, chatId, root });
    await record(command, { id: held.run.id, chat: { projectId: project.id, chatId, root } });
    if (fresh && !follow) { try { await chat.rename(command.name); } catch { /* a label only */ } }
    // What the Command names, set after opening: a chat's last picks in the project would otherwise win over the defaults.
    const set = async change => { try { await chat.set(change); } catch (error) { if (error?.code !== 'CHAT_UNSUPPORTED') throw error; } };
    if (!fresh && chat.accountId?.() !== account) await set({ account });
    if (spec.model || spec.effort) await set({ ...(spec.model && { model: spec.model }), ...(spec.effort && { effort: spec.effort }) });
    // Idle compact (chat-idle-compact.js) is forced on for a scheduler chat, whatever the global setting: what it leaves behind is answered hours later from the report, past the
    // prompt cache, and the summary it is compacted to just before the cache ends is what that answer then reads.
    if (spec.agent === 'claude') { try { await chat.setIdleCompact?.(true); } catch { /* a chat that cannot (an old one): left as it is */ } }
    const { runEverything, ...permission } = permissionOf(spec);
    await set(permission);
    if (spec.agent === 'codex') await set({ sandbox: 'danger-full-access' });
    if (spec.agent === 'cursor') { await set({ sandbox: 'disabled' }); await set({ runEverything: runEverything === true }); }
    // The Effort and mode the person picked in the report's composer (sched/decide `effort`, `permissionMode`) win over the Command's for this request. The model is never theirs
    // to change there. One this chat does not offer is left as it was: the request still goes.
    for (const change of [follow?.settings?.effort && { effort: follow.settings.effort }, follow?.settings?.permissionMode && { permissionMode: follow.settings.permissionMode }]) {
      if (!change) continue;
      try { await chat.set(change); } catch (error) { if (!['CHAT_UNSUPPORTED', 'INVALID_INPUT'].includes(error?.code)) throw error; }
    }
    if (fresh && spec.worktree) await set({ worktree: true });

    // The Commands an action of the result may name: the ones of this project and the global ones, not this one.
    const others = [];
    for (const item of await store.all()) {
      if (item.id !== command.id && (item.scope.type === 'global' || item.scope.root === command.scope.root) && await store.allows(command.id, item.id)) others.push(item);
    }
    return new Promise(resolve => {
      let attentionSince = 0, poll = null, total = null, done = false;
      const end = async (status, extra = {}) => {
        if (done) return; done = true;
        chatWaits.delete(`${project.id}\0${chatId}`); if (poll) clearTimer(poll); if (total) clearTimer(total);
        const live = host.chat(project.id, chatId), raw = live ? digestEvents(live.storedEvents()).lastAnswer?.text ?? '' : '';
        // The answer's result block (result.js) says how the work went: a turn that ended well may still report a failure.
        const { text: answer, result } = parseResult(raw, others);
        if (answer) await held.output.write(`${answer}\n`);
        if (result) {
          extra = { ...extra, result };
          if (status === 'done' && result.outcome === 'failed') { status = 'failed'; extra.error = clip(result.title || 'AI 에이전트가 실패로 보고했습니다.', 300); }
        }
        if (live && ['working', 'attention'].includes(live.state().status)) await live.interrupt().catch(() => {});
        // A Claude chat that ended well stays open until its idle compact has been sent (watchCompact); anything else is closed now.
        if (live && spec.agent === 'claude' && status === 'done') watchCompact(project, chatId);
        else if (live) await host.closeChat(project, chatId).catch(() => {});
        // The run keeps a short one-line answer; a workflow step that waits for this run takes the whole text (takeAnswer).
        if (answer && held.context?.parent) { fullAnswers.set(held.run.id, answer); setTimer(() => fullAnswers.delete(held.run.id), 60_000).unref?.(); }
        resolve(finish(command, held.run.id, status, { ...extra, ...(answer && { answer: clip(answer, 4000) }) }));
      };
      held.stop = why => { held.why = why; void end(stoppedAs(why)); };
      chatWaits.set(`${project.id}\0${chatId}`, event => {
        if (event?.kind !== 'result') return;
        void end(event.status === 'success' ? 'done' : event.status === 'interrupted' ? 'stopped' : 'failed', event.status === 'success' ? {} : { error: clip(event.error ?? event.message ?? `턴이 ${event.status}로 끝났습니다.`, 300) });
      });
      // A question or an approval waits for the person: they are told once, and past `waitMin` the turn is stopped.
      const look = () => {
        const state = host.chat(project.id, chatId)?.state();
        if (!state) { void end('failed', { error: '채팅이 닫혔습니다.' }); return; }
        if (state.status === 'attention') {
          if (!attentionSince) { attentionSince = now(); host.notify({ title: `${command.name}: 응답이 필요합니다`, body: '스케줄러가 연 AI 채팅이 승인이나 답을 기다립니다.', commandId: command.id, runId: held.run.id, status: 'attention' }); }
          else if (now() - attentionSince > spec.waitMin * 60_000) { void end('timeout', { error: `응답을 ${spec.waitMin}분 동안 기다려 멈췄습니다.` }); return; }
        } else attentionSince = 0;
        poll = setTimer(look, pollMs); poll.unref?.();
      };
      poll = setTimer(look, pollMs); poll.unref?.();
      if (spec.timeoutMin) { total = setTimer(() => void end('timeout', { error: `제한 시간 ${spec.timeoutMin}분이 지났습니다.` }), spec.timeoutMin * 60_000); total.unref?.(); }
      const prompt = follow ? `${spec.noSubagents ? `${NO_SUBAGENTS}\n` : ''}${decisionPrompt(follow, others)}` : `${held.context ? substitute(spec.prompt, held.context) : spec.prompt}\n${spec.noSubagents ? `${NO_SUBAGENTS}\n` : ''}${resultGuide(others)}`;
      chat.send(prompt, follow?.images ?? [], { by: 'ade', ...(follow?.previews?.length && { previews: follow.previews }) }).catch(error => void end('failed', { error: clip(error.message, 300) }));
    });
  }

  // ---- workflow: a graph of other Commands (workflow.js), each a run of its own ----
  async function workflowRun(command, held) {
    const flow = runWorkflow({
      command, run: held.run, api, store, host, now, setTimer, clearTimer, confirms, depth: held.context?.depth ?? 0, resume: held.resume ?? null,
      write: text => held.output.write(`${text}\n`),
      progress: (nodes, vars) => held.ended ? null : record(command, { id: held.run.id, nodes, vars })
    });
    held.stop = why => { held.why = why; flow.stop(why); };
    const result = await flow.run();
    return finish(command, held.run.id, held.why && result.status === 'stopped' ? stoppedAs(held.why) : result.status, { nodes: result.nodes, vars: result.vars, ...(result.error && { error: clip(result.error, 300) }) });
  }

  const RUNNERS = { shell: shellRun, service: serviceRun, ade: adeRun, chat: chatRun, workflow: workflowRun };

  // Starts a run of `command` (its stored form, or one an action made): `why` is the rule that keeps it from starting now.
  // `follow`: a decision on a run (sched/decide) goes on in that run's chat: { chat: the run's chat, prompt: what is sent instead of the Command's prompt }.
  // `resume`: a workflow run the restart cut off goes on (runWorkflow's `resume`).
  async function begin(command, { trigger, scheduleId, note, context, why = '', from, follow, resume }) {
    const commandId = command.id, base = { id: newId(), commandId, kind: command.kind, trigger, ...(scheduleId && { scheduleId }), ...(note && { note: clip(note, 120) }), ...(from && { from }), startedAt: now(), ...(context?.parent && { parent: context.parent }), ...(context?.job && { job: context.job }) };
    if (why) {
      if (trigger === 'schedule' || trigger === 'workflow') { const run = await record(command, { ...base, status: 'skipped', endedAt: now(), reason: why }); ended(command, run); return run; }
      throw fault('SCHED_BLOCKED', why, 409);
    }
    const run = await store.record(command.id, { ...base, status: 'running' });
    const held = { run, command, output: store.output(command.id, run.id), stop: () => {}, ended: false, context, ...(follow && { follow }), ...(resume && { resume }) };
    live.set(run.id, held);
    changed(command, run);
    if (command.kind === 'service' && command.service.on.notify) host.notify({ title: command.name, body: command.service.on.notifyText || '켜졌습니다.', commandId, runId: run.id, status: 'on' });
    const work = RUNNERS[command.kind](command, held).catch(error => finish(command, run.id, 'failed', { error: clip(error.message, 300) }));
    // A service is "started" once its process is; anything else answers at once and goes on (its end comes as an event).
    if (command.kind === 'service') await Promise.race([work, new Promise(resolve => { const timer = setTimer(resolve, 3000); timer.unref?.(); })]);
    return live.get(run.id)?.run ?? store.run(command.id, run.id);
  }

  // The Command that takes a task of `jobType`: the one named so (case and spaces apart) that the source may run (tree.js: a top-level one, one of its own
  // sub-commands, one at its own level, its parent), or one inside `viewer`, the Command whose screen shows the card (a workflow whose steps reported the task
  // may hold the handler as its own sub-command). Order: the source's own sub-commands, then the viewer's, then one in the source's project, then a global one.
  const slug = name => String(name).trim().toLowerCase().replace(/\s+/g, '-');
  // A Command's Job rules (model.js jobRules) may name the handler of a jobType, or of any (`*`): the source's own first, then the viewer's.
  const handlerFor = async (source, jobType, viewer = source) => {
    const inViewer = new Set(viewer.id === source.id ? [] : (await store.subtree(viewer.id)).filter(id => id !== viewer.id));
    for (const rules of [source.jobs, viewer.jobs]) {
      const id = rules?.handlers?.[jobType] ?? rules?.handlers?.['*'];
      const named = id && id !== source.id ? await store.get(id) : null;
      if (named && named.kind !== 'service' && (inViewer.has(named.id) || await store.allows(source.id, named.id))) return named;
    }
    const named = [];
    for (const item of await store.all()) {
      if (item.id !== source.id && item.kind !== 'service' && slug(item.name) === slug(jobType) && (inViewer.has(item.id) || await store.allows(source.id, item.id))) named.push(item);
    }
    if (!named.length) return null;
    const inside = new Set(await store.subtree(source.id));
    return named.find(item => inside.has(item.id)) ?? named.find(item => inViewer.has(item.id)) ?? named.find(item => item.scope.type === source.scope.type && item.scope.root === source.scope.root) ?? named.find(item => item.scope.type === 'global') ?? null;
  };

  // ---- Jobs that start by themselves: a report's new task whose handler Command has `job.auto` (turned on before the task was first seen) ----
  const autoQueue = [], autoRuns = new Set(), deciding = new Set();
  let autoTimer = null, draining = false, drainAgain = false;
  async function queueJobs(source, viewerId) {
    const { jobs } = await api.jobs(viewerId);
    for (const card of jobs) {
      if (card.sourceId !== source.id || !card.current || !card.handler || card.status !== 'new' || card.blocked.length || card.runs.length) continue;
      const handler = await store.get(card.handler.id);
      if (!handler?.job?.auto || !(card.firstSeen >= (handler.job.autoSince ?? Infinity))) continue;
      if (autoQueue.some(item => item.sourceId === card.sourceId && item.taskId === card.id)) continue;
      autoQueue.push({ viewerId, sourceId: card.sourceId, taskId: card.id, handlerId: handler.id });
    }
    drainJobs();
  }
  // Starts queued Jobs while fewer than JOB_AUTO.concurrent run; one whose handler may not start now (its run-once rules) waits for the next look.
  function drainJobs() {
    if (draining) { drainAgain = true; return; }
    draining = true;
    void (async () => {
      try {
        do {
          drainAgain = false;
          let passed = 0;
          while (autoRuns.size < JOB_AUTO.concurrent && autoQueue.length > passed) {
            const item = autoQueue[passed];
            if (await api.blocked(item.handlerId).catch(() => 'gone')) { passed++; continue; }
            autoQueue.splice(passed, 1);
            try {
              const { run } = await api.startJob(item.viewerId, item.taskId, { trigger: 'job', sourceId: item.sourceId });
              if (live.has(run.id) && !live.get(run.id).ended) autoRuns.add(run.id);
            } catch { /* started by hand meanwhile, blocked, or gone */ }
          }
        } while (drainAgain);
        if (autoQueue.length && !autoTimer) { autoTimer = setTimer(() => { autoTimer = null; drainJobs(); }, JOB_AUTO.retryMs); autoTimer.unref?.(); }
      } finally { draining = false; }
    })();
  }

  const api = {
    // Starts a run. `trigger`: who asked (see the top). A schedule that may not run now gets a skipped run; anyone else gets the reason as an error.
    // `context`: what a workflow passes to its step (workflow.js): env for a shell, values for ${...} in a prompt or arguments, the parent run.
    async start(commandId, { trigger = 'button', scheduleId, note, context } = {}) {
      const command = await store.get(commandId);
      if (!command) throw fault('NOT_FOUND', 'Command를 찾을 수 없습니다.', 404);
      return begin(command, { trigger, scheduleId, note, context, why: await blocked(command) });
    },
    // Runs an action a run's result offers (result.js), once the person pressed it: a Command that exists runs as itself; a script or a prompt the AI
    // wrote runs once as this Command (its record joins this Command's runs, marked as the action), without the Command's run-once rules.
    async act(commandId, runId, index, { trigger = 'button' } = {}) {
      const command = await store.get(commandId), source = command && await store.run(commandId, runId);
      if (!source) throw fault('NOT_FOUND', '실행 기록을 찾을 수 없습니다.', 404);
      const action = source.result?.actions?.[index];
      if (!action) throw fault('NOT_FOUND', '조치를 찾을 수 없습니다.', 404);
      const note = `조치: ${action.label}`;
      let run;
      if (action.commandId) run = await api.start(action.commandId, { trigger, note });
      else {
        const folder = workFolder(command, host.home()), base = { id: command.id, name: action.label, scope: command.scope, notify: { success: false, failure: true } };
        const once = action.shell
          ? clean({ ...base, kind: 'shell', shell: { script: action.shell, cwd: folder } }, { now: now() })
          : clean({ ...base, kind: 'chat', chat: command.kind === 'chat' ? { ...command.chat, prompt: action.prompt, session: 'new', worktree: false } : { agent: 'claude', mode: 'auto', folder, prompt: action.prompt } }, { now: now() });
        run = await begin(once, { trigger, note, from: runId });
      }
      await record(command, { id: runId, acted: { ...source.acted, [index]: { commandId: action.commandId ?? command.id, runId: run.id } } });
      return run;
    },
    // The person's answer to what a run asked (result.js): an option (`option`: its index), or what they wrote (`text`), goes on in the run's own chat
    // as a new run of the same Command (`from`: the run asked). A `dismiss` option, or `dismiss`, closes the question without running anything.
    // A run is answered once; its `decided` takes it out of the inbox.
    // `effort` and `permissionMode`: what the composer picked for what the person wrote (the chat's own picker, without the model).
    // What the person wrote (with `images`: [{ mime, data }], `previews`: their thumbnails for the chat's thread) also goes on from a run that asked
    // nothing, or whose question was closed without a run: the report page keeps the conversation going. Only the last run of a conversation
    // takes it (one that already led to a run does not).
    async decide(commandId, runId, { option, text, dismiss = false, images = [], previews = [], effort, permissionMode } = {}, { trigger = 'button' } = {}) {
      const command = await store.get(commandId), source = command && await store.run(commandId, runId);
      if (!source) throw fault('NOT_FOUND', '실행 기록을 찾을 수 없습니다.', 404);
      const wrote = typeof text === 'string' ? text.trim().slice(0, 4000) : '';
      const goesOn = !Number.isInteger(option) && !dismiss && Boolean(wrote || images.length) && source.status !== 'running' && !source.decided?.runId;
      if ((source.decided && !goesOn) || deciding.has(runId)) throw fault('DECIDED', '이미 답한 실행입니다.', 409);
      if (!asks(source) && !goesOn) throw fault('NOT_FOUND', '이 실행에는 고를 것이 없습니다.', 404);
      const picked = Number.isInteger(option) ? source.result.options?.[option] : null;
      if (Number.isInteger(option) && !picked) throw fault('NOT_FOUND', '선택지를 찾을 수 없습니다.', 404);
      const said = !picked ? wrote || (images.length ? '(첨부한 이미지를 봐 주세요.)' : '') : '';
      if (!picked && !said && !dismiss) throw fault('INVALID_INPUT', '선택지를 고르거나 요청을 쓰세요.');
      deciding.add(runId);
      try {
        const at = now(), choice = picked ? { option, label: picked.label } : said ? { text: clip(wrote, 300), ...(images.length && { images: images.length }) } : { dismissed: true };
        if (dismiss || picked?.dismiss) { await record(command, { id: runId, decided: { at, ...choice } }); return { run: null }; }
        if (command.kind !== 'chat' || !source.chat) throw fault('NO_CHAT', '이 실행에는 이어 갈 AI 대화가 없습니다.', 409);
        const run = await begin(command, { trigger, note: `결정: ${picked ? picked.label : clip(said, 60)}`, from: runId, follow: { chat: source.chat, ...(picked ? { option: picked } : { text: said, images, previews, ...((effort || permissionMode) && { settings: { effort, permissionMode } }) }) } });
        await record(command, { id: runId, decided: { at, runId: run.id, ...choice } });
        return { run };
      } finally { deciding.delete(runId); }
    },
    // The prompt cache of the chat a run asked in, for the answer bar (a cold cache is re-read in full by the answer, like in the chat window). A finished run's chat is
    // closed (chatRun), so it is opened for the reading and closed again unless it was open already. null: nothing to say (not Claude, no chat, or being answered).
    async chatCache(commandId, runId) {
      const command = await store.get(commandId), source = command && await store.run(commandId, runId);
      if (!source) throw fault('NOT_FOUND', '실행 기록을 찾을 수 없습니다.', 404);
      const spec = command.chat;
      if (command.kind !== 'chat' || !source.chat || spec?.agent !== 'claude' || source.decided || deciding.has(runId)) return { cache: null };
      const { projectId, chatId, root } = source.chat;
      let chat = host.chat(projectId, chatId), opened = false, project = null;
      try {
        if (!chat) {
          project = await host.chatProject(root);
          const { account, auth } = await host.account(spec.agent, spec.account || undefined);
          chat = await host.openChat(project, chatId, { cwd: spec.folder || root, agent: spec.agent, defaults: { auth, account } });
          opened = true;
        }
        const state = chat.state();
        return { cache: state.cache ?? null, working: ['working', 'attention'].includes(state.status) };
      } catch { return { cache: null }; } finally { if (opened && project) await host.closeChat(project, chatId).catch(() => {}); }
    },
    // What waits for the person to decide, across every Command, newest first: the runs whose AI asked something nobody answered (sched/inbox).
    async inbox() {
      const items = [];
      for (const command of await store.all()) {
        for (const run of await store.runs(command.id, { limit: INBOX_DEPTH })) if (looks(run)) items.push({ commandId: command.id, name: command.name, ...(command.icon && { icon: command.icon }), kind: command.kind, run });
      }
      return { items: items.sort((a, b) => b.run.startedAt - a.run.startedAt) };
    },
    // The reports, as the 받은 보고 list shows them: one per conversation of an AI chat Command, newest first, waiting or not. A conversation is the run that began it
    // (the one that report page opens) and what a decision led from it; `last` is where it stands now (its status and time are the conversation's).
    async reports({ limit = 60 } = {}) {
      const items = [];
      for (const command of await store.all()) {
        if (command.kind !== 'chat') continue;
        const runs = (await store.runs(command.id, { limit: INBOX_DEPTH })).filter(run => run.status !== 'skipped'), byId = new Map(runs.map(run => [run.id, run]));
        for (const run of runs) {
          if (run.from && byId.get(run.from)?.decided?.runId === run.id) continue; // a later run of a conversation, on the page of the one that began it
          let last = run;
          for (let hops = 0; last.decided?.runId && hops < 40; hops++) { const next = byId.get(last.decided.runId); if (!next) break; last = next; }
          items.push({ commandId: command.id, name: command.name, ...(command.icon && { icon: command.icon }), kind: command.kind, run, last });
        }
      }
      return { items: items.sort((a, b) => b.last.startedAt - a.last.startedAt).slice(0, Math.min(Math.max(Number(limit) || 60, 1), 200)) };
    },
    // Stops one run, or every run of a Command (`runId` omitted): a service's instances are turned off.
    async stop(commandId, runId, { why = 'user' } = {}) {
      const targets = runningOf(commandId).filter(item => !runId || item.run.id === runId);
      if (runId && !targets.length) throw fault('NOT_FOUND', '실행 중이 아닙니다.', 404);
      const command = targets[0]?.command ?? await store.get(commandId);
      for (const held of targets) held.stop(why);
      if (command?.kind === 'service' && targets.length && command.service.off.notify) host.notify({ title: command.name, body: command.service.off.notifyText || '꺼졌습니다.', commandId, status: 'off' });
      return { stopped: targets.length };
    },
    // What runs now, per Command: [{ id, startedAt, pid, trigger, cwd, lastLine }] (cwd: the folder a shell, service or chat runs in).
    instances(commandId) {
      return runningOf(commandId).map(({ run, output, command }) => ({ id: run.id, startedAt: run.startedAt, trigger: run.trigger, ...(command.kind !== 'ade' && command.kind !== 'workflow' && { cwd: workFolder(command, host.home()) }), ...(run.pid && { pid: run.pid }), ...(run.restarts && { restarts: run.restarts }), lastLine: output?.lastLine() ?? '', ...(run.chat && { chat: run.chat }), ...(run.terminal && { terminal: run.terminal }) }));
    },
    // What a window draws for each Command: how many run now, how its last run ended (not an action a result offered: the result stays what it
    // reported) and when the cooldown ends.
    async summary() {
      const out = {};
      for (const command of await store.all()) {
        const recent = await store.runs(command.id, { limit: INBOX_DEPTH }), last = recent.find(item => item.status !== 'skipped' && !item.from), cool = recent.find(coolsDown);
        // `outcome` attention only when the run asked something (an old block without a question reads as done); `ask` is what it asked, `pending` that nobody answered.
        const outcome = last?.result?.outcome === 'attention' && !asks(last) ? 'done' : last?.result?.outcome;
        out[command.id] = { running: runningOf(command.id).length, ...(last && { last: { id: last.id, status: last.status, startedAt: last.startedAt, endedAt: last.endedAt, ...(outcome && { outcome }), ...(last.result?.title && { title: last.result.title }),
          ...(asks(last) && { ask: last.result.ask || last.result.title || '', pending: looks(last) }) } }),
          // Runs whose AI asked the person something nobody answered yet: the red marks of the window (an answer in sched/decide clears them).
          ...(unseen(recent) && { unseen: unseen(recent) }),
          ...(command.once?.cooldownSec && cool && cool.startedAt + command.once.cooldownSec * 1000 > now() && { cooldownUntil: cool.startedAt + command.once.cooldownSec * 1000 }) };
      }
      return out;
    },
    // The person opened a run that asks something (or all of a Command's, without `runId`): when they first read it is kept. Opening is not an answer:
    // the red mark stays until sched/decide.
    async seen(commandId, runId) {
      const command = await store.get(commandId);
      if (!command) throw fault('NOT_FOUND', 'Command를 찾을 수 없습니다.', 404);
      const targets = (await store.runs(commandId, { limit: INBOX_DEPTH })).filter(run => looks(run) && !run.seen && (!runId || run.id === runId));
      for (const run of targets) await record(command, { id: run.id, seen: now() });
      return { seen: targets.length };
    },
    liveOutput: runId => live.get(runId)?.output ?? null,
    onEnd(listener) { enders.add(listener); return () => enders.delete(listener); },
    // The run as it ends (at once when it has already ended).
    async waitEnd(commandId, runId) {
      const run = await store.run(commandId, runId);
      if (!run || run.status !== 'running') return run;
      if (!live.has(runId)) return await store.run(commandId, runId);
      return new Promise(resolve => { const list = waiting.get(runId) ?? []; list.push(resolve); waiting.set(runId, list); });
    },
    isRunning: commandId => runningOf(commandId).length > 0,
    // The Job cards of a Command: the tasks its runs reported (a workflow: those of the Commands its steps run), each with the Command that would take it
    // (the one named like its `jobType`), the runs started for it and where it stands (jobs.js jobStatus).
    // A card marked `hidden` is left out unless `hidden` is true; `hiddenCount` says how many were left out.
    async jobs(commandId, { hidden = false } = {}) {
      const command = await store.get(commandId);
      if (!command) throw fault('NOT_FOUND', 'Command를 찾을 수 없습니다.', 404);
      const sources = [command, ...(await Promise.all(workflowRefs(command).map(id => store.get(id)))).filter(Boolean)], out = [];
      for (const source of sources) {
        const held = await store.jobsOf(source.id), doneIds = new Set();
        const cards = await Promise.all(Object.values(held.items).map(async item => {
          const runs = (await Promise.all(item.runs.map(async ref => { const run = await store.run(ref.commandId, ref.runId); return run && { commandId: ref.commandId, runId: run.id, status: run.status, startedAt: run.startedAt, ...(run.endedAt && { endedAt: run.endedAt }), ...(run.artifacts?.length && { artifacts: run.artifacts.length }) }; }))).filter(Boolean);
          const status = jobStatus(item.task, runs, source.jobs ?? command.jobs, item.mark);
          if (status === 'done') doneIds.add(item.task.id);
          const handler = item.task.jobType || source.jobs?.handlers?.['*'] || command.jobs?.handlers?.['*'] ? await handlerFor(source, item.task.jobType ?? '*', command) : null;
          return { sourceId: source.id, id: item.task.id, task: item.task, status, current: item.seen === held.report?.runId, firstSeen: item.firstSeen, lastSeen: item.lastSeen, runs, ...(item.mark && { mark: item.mark }), ...(handler && { handler: { id: handler.id, name: handler.name } }) };
        }));
        for (const card of cards) out.push({ ...card, blocked: (card.task.blockedBy ?? []).filter(id => !doneIds.has(id)) });
      }
      const shown = hidden ? out : out.filter(card => card.mark !== 'hidden');
      return { jobs: shown.sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeen - a.lastSeen), hiddenCount: out.length - out.filter(card => card.mark !== 'hidden').length };
    },
    // Takes Job cards away (store.js jobsRemove): `taskIds`, or with `stale` every card the latest report of its source no longer lists. A card with a
    // run still going stays. `sourceId` limits it to one source Command (a workflow's screen gathers several). Answers { removed, kept }.
    async removeJobs(commandId, { taskIds = null, stale = false, sourceId = '' } = {}) {
      if (!stale && !taskIds?.length) throw fault('INVALID_INPUT', '지울 Job(taskIds)이나 stale을 주세요.');
      const { jobs } = await api.jobs(commandId, { hidden: true });
      const picked = jobs.filter(card => (!sourceId || card.sourceId === sourceId) && (stale ? !card.current : taskIds.includes(card.id)));
      if (!stale && !picked.length) throw fault('NOT_FOUND', 'Job을 찾을 수 없습니다.', 404);
      const busy = picked.filter(card => card.runs.some(run => run.status === 'running')), free = picked.filter(card => !busy.includes(card));
      const removed = [];
      for (const source of new Set(free.map(card => card.sourceId))) {
        removed.push(...await store.jobsRemove(source, free.filter(card => card.sourceId === source).map(card => card.id)));
        host.changed({ commandId: source });
      }
      return { removed, kept: busy.map(card => card.id) };
    },
    // Marks a card (store.js jobMark): `done` (shows done, never starts by itself), `hidden` (out of the list, not started by itself, also when a
    // later report lists it again) or '' to clear the mark.
    async markJob(commandId, taskId, { mark = '', sourceId = '' } = {}) {
      if (!['done', 'hidden', ''].includes(mark)) throw fault('INVALID_INPUT', 'mark는 done, hidden 또는 빈 값만 됩니다.');
      const { jobs } = await api.jobs(commandId, { hidden: true });
      const matching = jobs.filter(card => card.id === taskId && (!sourceId || card.sourceId === sourceId));
      if (matching.length > 1) throw fault('JOB_AMBIGUOUS', '같은 ID의 Job이 여러 Command에 있습니다. 원본 Command를 지정하세요.', 409);
      if (!matching.length) throw fault('NOT_FOUND', 'Job을 찾을 수 없습니다.', 404);
      await store.jobMark(matching[0].sourceId, taskId, mark || null, now());
      host.changed({ commandId: matching[0].sourceId });
      return { mark };
    },
    // Starts the Command that takes a task, with only that task handed over. A task whose Command already ran it (running, or done) is not started again
    // unless `force`; neither is one that waits for tasks not done yet.
    async startJob(commandId, taskId, { force = false, trigger = 'button', sourceId = '' } = {}) {
      const { jobs } = await api.jobs(commandId, { hidden: true });
      const matching = jobs.filter(item => item.id === taskId && (!sourceId || item.sourceId === sourceId));
      if (matching.length > 1) throw fault('JOB_AMBIGUOUS', '같은 ID의 Job이 여러 Command에 있습니다. 원본 Command를 지정하세요.', 409);
      let card = matching[0];
      if (!card) throw fault('NOT_FOUND', 'Job을 찾을 수 없습니다.', 404);
      const key = `${card.sourceId}\0${card.id}`;
      if (startingJobs.has(key)) throw fault('JOB_STARTED', '이 Job은 이미 실행 중입니다.', 409);
      startingJobs.add(key);
      try {
        const cardSource = card.sourceId;
        card = (await api.jobs(commandId, { hidden: true })).jobs.find(item => item.id === taskId && item.sourceId === cardSource);
        if (!card) throw fault('NOT_FOUND', 'Job을 찾을 수 없습니다.', 404);
        if (card.mark === 'hidden' && !force) throw fault('JOB_HIDDEN', '숨긴 Job입니다. 숨김을 풀거나 force로 착수하세요.', 409);
        if (!card.handler) throw fault('NO_HANDLER', card.task.jobType ? `"${card.task.jobType}"라는 이름의 Command가 없습니다. 그 이름으로 Command를 만들면 이 Job을 맡깁니다.` : '이 Job에는 jobType이 없어 맡길 Command를 정할 수 없습니다.', 409);
        if (!force) {
          const ran = card.runs.find(run => run.commandId === card.handler.id && (run.status === 'running' || run.status === 'done'));
          if (ran) throw fault('JOB_STARTED', ran.status === 'running' ? '이 Job은 이미 실행 중입니다.' : '이 Job은 이미 착수해 끝났습니다.', 409);
          if (card.blocked.length) throw fault('JOB_BLOCKED', `먼저 끝나야 하는 Job이 있습니다: ${card.blocked.join(', ')}`, 409);
        }
        const run = await api.start(card.handler.id, { trigger, note: `Job ${card.id}`, context: jobContext(card.task, card.sourceId) });
        await store.jobAddRun(card.sourceId, card.id, { commandId: card.handler.id, runId: run.id, startedAt: run.startedAt });
        changed(await store.get(card.sourceId), run);
        return { run };
      } finally { startingJobs.delete(key); }
    },
    // A person's answer to a workflow's confirm node: `approve` or `skip`. Throws NOT_FOUND when nothing waits (answered, timed out or the run is over).
    answerConfirm(runId, nodeId, decision) {
      if (!['approve', 'skip'].includes(decision)) throw fault('INVALID_INPUT', '승인 또는 건너뛰기만 고를 수 있습니다.');
      const answer = confirms.get(`${runId}\0${nodeId}`);
      if (!answer) throw fault('NOT_FOUND', '기다리는 확인이 없습니다. 이미 답했거나 시간이 지났을 수 있습니다.', 404);
      answer(decision);
      return { decision };
    },
    // The whole answer of an AI chat run that a workflow step ran, once (the run itself keeps it cut to one line).
    takeAnswer(runId) { const answer = fullAnswers.get(runId); fullAnswers.delete(runId); return answer; },
    blocked: async commandId => { const command = await store.get(commandId); return command ? blocked(command) : 'Command를 찾을 수 없습니다.'; },
    // A tool call naming this caller id comes from a running `ade` run (sched/caller): which Command it is.
    caller: id => callers.get(id) ?? null,
    onChatEvent(projectId, chatId, event) { chatWaits.get(`${projectId}\0${chatId}`)?.(event); },
    running: () => [...live.values()].filter(item => !item.ended).map(item => ({ commandId: item.command.id, runId: item.run.id, kind: item.command.kind, name: item.command.name })),
    // After a start of the server: a service the previous server left in the pty-host is taken back; any other run it left is over.
    async recover() {
      const procs = await Promise.resolve(host.listProcs?.()).catch(() => []) ?? [];
      for (const run of await store.open()) {
        const command = await store.get(run.commandId);
        if (!command) continue;
        const item = command.kind === 'service' ? procs.find(proc => proc.meta?.kind === 'sched' && proc.meta.runId === run.id) : null;
        if (item && host.attachProc) {
          try {
            const proc = await host.attachProc(item.key);
            const held = { run, command, output: store.output(command.id, run.id), stop: () => {}, ended: false };
            live.set(run.id, held);
            watchProc(command, held, proc, run.restarts ?? 0);
            continue;
          } catch { /* it ended in the meantime */ }
        }
        ended(command, await record(command, { id: run.id, status: 'interrupted', endedAt: now(), ...(resumable(command, run, 'interrupted') && { resumable: true }) }));
      }
      // A workflow the restart cut off (here or in the quit before) goes on from the nodes that were running.
      for (const command of await store.all()) {
        if (command.kind !== 'workflow') continue;
        const cut = (await store.runs(command.id, { limit: 5 })).find(run => run.resumable && !run.resumedBy);
        if (!cut) continue;
        const known = new Set(command.workflow.nodes.map(node => node.id));
        const from = Object.entries(cut.nodes ?? {}).filter(([id, node]) => known.has(id) && (node.status === 'running' || node.status === 'stopped')).map(([id]) => id);
        if (!from.length || now() - cut.startedAt > RESUME_MS) { await record(command, { id: cut.id, resumable: false }); continue; }
        try {
          const next = await begin(command, { trigger: 'resume', note: '다시 시작한 뒤 이어서', from: cut.id, resume: { nodes: cut.nodes, vars: cut.vars ?? {}, from } });
          await record(command, { id: cut.id, resumedBy: next.id });
        } catch { /* it stays interrupted */ }
      }
    },
    // The app quits: services are turned off (they never outlive the app); anything else is stopped and recorded as such.
    async shutdown({ stopServices = true } = {}) {
      autoQueue.length = 0;
      if (autoTimer) { clearTimer(autoTimer); autoTimer = null; }
      for (const held of [...live.values()]) {
        if (held.command.kind === 'service' && !stopServices && held.proc?.key) { held.proc.detach?.(); live.delete(held.run.id); continue; }
        held.stop('shutdown');
      }
      const deadline = now() + 3000;
      while (live.size && now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
      for (const held of [...live.values()]) await finish(held.command, held.run.id, 'interrupted').catch(() => {});
    },
    ENDED
  };
  return api;
}

// The text of an MCP tools/call result.
export const resultText = result => Array.isArray(result?.content) ? result.content.filter(item => item?.type === 'text').map(item => item.text).join('\n').trim().slice(0, 2000) : typeof result === 'string' ? result : result ? JSON.stringify(result).slice(0, 2000) : '';
