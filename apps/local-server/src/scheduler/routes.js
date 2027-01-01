// The scheduler's requests (docs/SCHEDULER.md): `sched/*` from the window, a remote device (through the built-in remote plugin), the built-in
// scheduler plugin (an agent's MCP tools) and, read and run only, an installed plugin (plugin API v4). Who asked decides who saved a workflow (`by`),
// which matters for Bypass (model.js). What only a person may do (answer a question, run a draft, give an AI leave to write to Jira) refuses an
// agent and a plugin as if it did not exist. The issue DB's own requests (`sched/db/*`, `sched/issue/*`, `sched/draft/*`) are issues.js's.
import { DEVICE } from '../device-role.js';
import { fault, text } from '../files.js';
import { describeCron, localZone, nextRuns, validZone } from './cron.js';
import { josa } from './josa.js';
import { briefRun, digestOutput } from './digest.js';
import { previewArtifact, sameFile, entryPath, copyOf } from './artifacts.js';
import { openPath } from '../ide.js';
import { mergePatch } from './model.js';

export const AGENT = 'scheduler';
// The longest one request waits for a run to end; a longer run is waited for again with sched/wait.
export const MAX_WAIT_SEC = 600;
const VIEWS = ['digest', 'tail', 'grep'];
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
// What a plugin the user installed may do (plugin API v4 workspace requests): read and run, never change a workflow.
export const PLUGIN_ACTIONS = new Set(['sched/list', 'sched/run', 'sched/stop', 'sched/runs', 'sched/run-log', 'sched/instances']);
// What a plugin of API v6 may also ask (docs/PLUGINS.md "스케줄러 데이터 (API v6)"), each only on the DBs and workflows its plugin.json declares
// (`scheduler: { dbs, workflows }`, given to this server as `access.grants`). What it does there counts as the person's (its page is their screen):
// it may move, answer, tell and edit drafts; a draft runs only after MoonerADE's own dialog showed it (`access.confirmed`, `reviewed`).
export const PLUGIN_DATA_ACTIONS = new Set(['sched/wait', 'sched/db/list', 'sched/db/get', 'sched/db/create', 'sched/issue/find', 'sched/issue/get', 'sched/issue/save', 'sched/issue/remove',
  'sched/issue/note', 'sched/issue/move', 'sched/issue/answer', 'sched/issue/check', 'sched/issue/tell', 'sched/draft/get', 'sched/draft/save', 'sched/draft/edit', 'sched/draft/revert', 'sched/draft/fill', 'sched/draft/sent', 'sched/draft/exec']);
const WORKFLOW_ACTIONS = new Set(['sched/run', 'sched/stop', 'sched/runs', 'sched/run-log', 'sched/instances', 'sched/wait']);
// A grant names a DB or a workflow by its id or its name.
const granted = (list, item) => Boolean(item) && (list ?? []).some(entry => entry === item.id || entry === item.name);
// How far back the home looks for failed runs nobody looked at.
export const FAILURE_WINDOW_MS = 24 * 3600_000;
// Who asked: 'user' (the window, a remote device), 'agent' (an agent's MCP tool), 'plugin' (an installed plugin).
export const byOf = plugin => plugin === AGENT ? 'agent' : plugin && plugin !== DEVICE ? 'plugin' : 'user';
// Refuses what only a person may do, as if it were not there.
// A workflow as an agent's sched_list shows it: everything but its nodes and edges, with how many there are.
export const listedWorkflow = ({ nodes, edges, ...rest }) => ({ ...rest, nodeCount: Array.isArray(nodes) ? nodes.length : 0, edgeCount: Array.isArray(edges) ? edges.length : 0 });
export const personOnly = plugin => { if (plugin && plugin !== DEVICE) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404); };

export function createSchedRoutes({ store, executor, engine = null, site = null, issues = null, host = {}, now = Date.now }) {
  const triggerOf = plugin => plugin === AGENT ? 'agent' : plugin === DEVICE ? 'remote' : plugin ? 'plugin' : 'button';
  const id = (value, name = '워크플로') => text(value, `${name} ID`, 64);
  const viewOf = input => ({ view: input.view ?? 'digest', lines: input.lines, grep: typeof input.grep === 'string' ? input.grep.slice(0, 200) : '', context: input.context, chars: input.chars });
  // A kept file: of a run ({ id, runId, index }), of an issue ({ db, issue, index }; the issue's own copy of the list is the one the window drew), or one a
  // chat's answer named ({ projectId, chat, messages, paths, index }: asked for by its path, as the list is read from the chat's record each time).
  const artifactOf = async input => {
    let file = null;
    if (typeof input.chat === 'string') file = (await host.chatArtifacts?.(input))?.artifacts.find(item => item.path === input.paths?.[Number(input.index)]) ?? null;
    else if (typeof input.db === 'string' && issues) file = (await issues.issue(id(input.db, '이슈 DB'), id(input.issue, '이슈'))).artifacts?.[Number(input.index)] ?? null;
    else file = (await store.run(id(input.id), id(input.runId, '실행')))?.artifacts?.[Number(input.index)] ?? null;
    if (!file) throw fault('NOT_FOUND', '산출물을 찾을 수 없습니다.', 404);
    return file;
  };
  // The run's own copy of one of its files (artifacts.js copyOf). Only for a file of a run, whose ids are shaped like the store's, never for a file of an issue
  // (its list is the issue's own and names no run). Null when there is none. The copy is shown only when the original is no longer what the run made.
  const RUN_ID = /^[A-Za-z0-9-]{8,64}$/;
  const runCopy = async (input, file) => typeof input.db === 'string' || typeof input.chat === 'string' || !RUN_ID.test(String(input.id)) || !RUN_ID.test(String(input.runId)) ? null : copyOf(file, store.snapshotDir(input.id, input.runId));
  const need = async workflowId => { const found = await store.get(workflowId); if (!found) throw fault('NOT_FOUND', '워크플로를 찾을 수 없습니다.', 404); return found; };
  const dbs = async () => issues ? new Set((await issues.dbIds())) : null;
  // Waits up to `wait` seconds for a run to end. Ended: how, and a digest of what it printed. Still running: that, its last line, and to wait again.
  async function awaitRun(workflowId, runId, input) {
    const seconds = Math.min(Math.max(Number(input.wait) || 0, 0), MAX_WAIT_SEC);
    let timer;
    const ended = await Promise.race([executor.waitEnd(workflowId, runId), new Promise(resolve => { timer = setTimeout(resolve, seconds * 1000, null); timer.unref?.(); })]);
    clearTimeout(timer);
    const run = ended ?? await store.run(workflowId, runId);
    if (!run) throw fault('NOT_FOUND', '실행 기록을 찾을 수 없습니다.', 404);
    const live = executor.liveOutput(runId);
    if (run.status === 'running') return { run: briefRun({ ...run, lastLine: live?.lastLine() ?? run.lastLine }), ended: false };
    if (input.view === 'none') return { run: briefRun(run), ended: true };
    const view = input.view === undefined || input.view === 'full' ? { ...viewOf(input), view: 'digest' } : viewOf(input);
    return { run: briefRun(run), ended: true, output: digestOutput(await store.readOutput(workflowId, runId, live), { ...view, status: run.status }) };
  }
  // Failed runs of the last day that nobody marked as seen, newest first (the home's 최근 실패).
  async function failures() {
    const out = [], since = now() - FAILURE_WINDOW_MS;
    for (const workflow of await store.list()) {
      const runs = await store.runs(workflow.id, { limit: 30 });
      // A run that failed and was followed by a good one of the same workflow is most likely mended already; the home says so.
      const lastGood = Math.max(0, ...runs.filter(run => run.status === 'done').map(run => run.startedAt));
      for (const run of runs) {
        if (run.startedAt < since) break;
        if ((run.status === 'failed' || run.status === 'timeout') && !run.seen) out.push({ workflowId: workflow.id, name: workflow.name, run: briefRun(run), startedAt: run.startedAt, ...(lastGood > run.startedAt && { recovered: true }), ...(run.issue && { issue: run.issue }) });
      }
    }
    return out.sort((a, b) => b.startedAt - a.startedAt).slice(0, 50);
  }

  // A v6 plugin's request: refused unless it names a DB or a workflow its plugin.json declares. A plugin may name them as it declared them (by
  // name), so a name is turned into the id here. Returns the request to answer.
  async function checkGrant(action, input, grants) {
    const findWorkflow = async ref => await store.get(ref).catch(() => null) ?? (await store.list()).find(item => item.name === ref) ?? null;
    const findDb = async ref => await issues?.db(ref).catch(() => null) ?? (await issues?.list() ?? []).find(item => item.name === ref) ?? null;
    const out = { ...input };
    if (WORKFLOW_ACTIONS.has(action)) {
      const workflow = await findWorkflow(String(input.id ?? ''));
      if (!granted(grants.workflows, workflow)) throw fault('FORBIDDEN', '플러그인이 plugin.json에 선언하지 않은 워크플로입니다.', 403);
      out.id = workflow.id;
    }
    if (action === 'sched/run' && object(input.issue).db !== undefined) {
      const db = await findDb(String(input.issue.db));
      if (!granted(grants.dbs, db)) throw fault('FORBIDDEN', '플러그인이 plugin.json에 선언하지 않은 DB입니다.', 403);
      out.issue = { ...input.issue, db: db.id };
    }
    if (action === 'sched/db/create') {
      const name = String(object(input.db).name ?? '');
      if (!(grants.dbs ?? []).includes(name)) throw fault('FORBIDDEN', '플러그인은 plugin.json에 선언한 이름의 DB만 만들 수 있습니다.', 403);
      if ((await issues.list()).some(item => item.name === name)) throw fault('CONFLICT', `"${name}" DB가 이미 있습니다.`, 409);
    }
    if (/^sched\/(issue|draft)\//.test(action) || action === 'sched/db/get') {
      const key = action === 'sched/db/get' ? 'id' : 'db';
      const db = typeof input[key] === 'string' ? await findDb(input[key]) : null;
      if (!granted(grants.dbs, db)) throw fault('FORBIDDEN', '플러그인이 plugin.json에 선언하지 않은 DB입니다.', 403);
      out[key] = db.id;
    }
    return out;
  }

  // `access` (a plugin of API v6 only): { grants: { dbs, workflows }, confirmed } from the server, never from the plugin's own input.
  return async function route(action, input = {}, plugin = null, access = null) {
    const own = plugin && plugin !== DEVICE && plugin !== AGENT;
    if (own && !PLUGIN_ACTIONS.has(action) && !(access && PLUGIN_DATA_ACTIONS.has(action))) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    if (own && access) {
      input = await checkGrant(action, input, access.grants ?? {});
      if (action === 'sched/list') return { workflows: (await store.list()).filter(item => granted(access.grants?.workflows, item)), summary: await executor.summary() };
      if (action === 'sched/db/list') return { dbs: (await issues.list()).filter(item => granted(access.grants?.dbs, item)) };
    }
    if (issues && /^sched\/(db|issue|draft)\//.test(action)) return issues.route(action, input, plugin, access);
    switch (action) {
      // The first page: questions that wait for an answer, the issues it is the person's turn on, failed runs nobody looked at.
      case 'sched/home': return { waiting: await executor.waiting(), asked: await issues?.asked() ?? [], mine: await issues?.mine() ?? [], failures: await failures(), userConfirmations: await issues?.recentConfirmations() ?? [] };
      // Every workflow with what runs now and how each last ended; for the window also the schedules, buttons and issue DBs.
      case 'sched/list': {
        if (plugin && plugin !== DEVICE && plugin !== AGENT) return { workflows: await store.list(), summary: await executor.summary() };
        // An agent gets each workflow without its nodes and edges (sched_workflow_get has them): they were 95% of the answer (26 KB for two
        // workflows on a real PC), read again on every look, while what the list is asked for is which workflows there are and how they run.
        const workflows = plugin === AGENT ? (await store.list()).map(listedWorkflow) : await store.list();
        // The shell a node with shell "" runs in here: an agent wrote bash for a computer whose terminal is PowerShell (feedback #71).
        const shell = plugin === AGENT ? host.shell?.() : null;
        return { workflows, summary: await executor.summary(), schedules: await store.schedules(), scheduleStatus: await engine?.status() ?? {}, placements: await store.placements(), dbs: await issues?.list() ?? [], procs: executor.procs(), zone: localZone(), ...(shell && { shell: { id: shell.id, label: shell.label }, platform: process.platform }) };
      }
      case 'sched/workflow/get': return await need(id(input.id));
      case 'sched/workflow/upsert': {
        const saved = await store.upsert(object(input.workflow), { by: byOf(plugin), dbs: await dbs() });
        host.changed?.({ workflowId: saved.id });
        return { workflow: saved };
      }
      // Only what changes (model.js mergePatch), for an agent that would otherwise send a whole workflow again.
      case 'sched/workflow/patch': {
        const current = await need(id(input.id));
        if (!input.set || typeof input.set !== 'object' || Array.isArray(input.set)) throw fault('INVALID_INPUT', '바꿀 내용(set)이 필요합니다.');
        const saved = await store.upsert({ ...mergePatch(current, input.set), id: current.id }, { by: byOf(plugin), dbs: await dbs() });
        host.changed?.({ workflowId: saved.id });
        return { workflow: saved };
      }
      case 'sched/workflow/delete': {
        const workflowId = id(input.id);
        await executor.stop(workflowId).catch(() => {});
        for (const item of executor.procs(workflowId)) await executor.stopProc(workflowId, item.id).catch(() => {});
        const gone = await store.remove(workflowId, { by: byOf(plugin) });
        void engine?.reload();
        host.changed?.({ workflowId, removed: true });
        return { removed: gone.id };
      }
      case 'sched/workflow/reorder': { await store.reorder(Array.isArray(input.ids) ? input.ids.filter(item => typeof item === 'string') : []); host.changed?.({}); return {}; }

      // `wait` (seconds): answer when the run ends (or the wait is over) with how it ended and a digest of its output instead of at its start.
      // `issue`: { db, id } of the issue the run is about (its button on the issue detail). `input`: a JSON object the run reads as ${input.*}.
      case 'sched/run': {
        const workflowId = id(input.id), ref = object(input.issue);
        const run = await executor.start(workflowId, { trigger: triggerOf(plugin), note: typeof input.note === 'string' ? input.note : undefined, ...(ref.id && { issue: { db: id(ref.db, '이슈 DB'), id: id(ref.id, '이슈') } }), ...(input.input !== undefined && { input: input.input }) });
        return input.wait === undefined ? run : awaitRun(workflowId, run.id, input);
      }
      case 'sched/wait': return awaitRun(id(input.id), id(input.runId, '실행'), input);
      case 'sched/stop': return executor.stop(id(input.id), input.runId === undefined ? undefined : id(input.runId, '실행'));
      case 'sched/runs': return { runs: await store.runs(id(input.id), { limit: Math.min(Math.max(Number(input.limit) || 50, 1), 200) }) };
      // One run and what it printed (`node`: one node's own output). `view` (digest, tail, grep): only part of it, for an agent.
      case 'sched/run-log': {
        const workflowId = id(input.id), runId = id(input.runId, '실행'), nodeId = typeof input.node === 'string' && input.node ? input.node : undefined;
        const run = await store.run(workflowId, runId);
        if (!run) throw fault('NOT_FOUND', '실행 기록을 찾을 수 없습니다.', 404);
        // `view: 'run'`: the run as it is (every node's state), without what it printed (a window's run detail reads each node's own output).
        if (input.view === 'run') return { run };
        const output = await store.readOutput(workflowId, runId, nodeId ? null : executor.liveOutput(runId), nodeId);
        if (input.view === undefined || input.view === 'full') return { run, output };
        if (!VIEWS.includes(input.view)) throw fault('INVALID_INPUT', `view는 ${VIEWS.join(', ')}, full 중 하나입니다.`);
        return { run: briefRun(run), output: digestOutput(output, { ...viewOf(input), status: run.status }) };
      }
      // The window reads an AI node's conversation inside the scheduler (SchedulerView's ChatReader), never as a tab: a tab closed ends the AI that is working in it.
      // `view` opens the chat's project without a window so a chat pane can ask for the chat; `rest` is done reading (a chat that was already open, or one at work, stays).
      case 'sched/chat/view': case 'sched/chat/rest': {
        personOnly(plugin);
        const workflow = await need(id(input.id)), run = await store.run(workflow.id, id(input.runId, '실행')), chat = run?.nodes?.[text(input.node, '노드', 128)]?.chat;
        if (!chat?.projectId || !chat.chatId) throw fault('NOT_FOUND', '이 실행에는 읽을 대화가 없습니다.', 404);
        if (action === 'sched/chat/view') return host.chatView(chat);
        return host.chatRest(chat, { running: executor.isRunning(workflow.id) });
      }
      // A failed run the person looked at leaves the home's 최근 실패.
      case 'sched/run/seen': {
        personOnly(plugin);
        const workflow = await need(id(input.id)), runId = id(input.runId, '실행');
        if (!await store.run(workflow.id, runId)) throw fault('NOT_FOUND', '실행 기록을 찾을 수 없습니다.', 404);
        const run = await store.record(workflow.id, { id: runId, seen: now() });
        host.changed?.({ workflowId: workflow.id, run });
        return { seen: true };
      }
      // A person's answer to an ask node (graph.js): an option's id, or what they wrote.
      case 'sched/ask/answer': {
        personOnly(plugin);
        return executor.answerAsk(id(input.id), id(input.runId, '실행'), text(input.node, '노드', 40), { option: typeof input.option === 'string' ? input.option : undefined, text: typeof input.text === 'string' ? input.text : undefined });
      }

      // The values a workflow keeps between runs (its `state.<name>` variables), and forgetting one or all of them.
      case 'sched/state': { const workflow = await need(id(input.id)); return { state: await store.stateOf(workflow.id) }; }
      case 'sched/state/clear': {
        const workflowId = id(input.id), key = input.key === undefined || input.key === null || input.key === '' ? undefined : String(input.key);
        const cleared = await store.stateClear(workflowId, key);
        host.changed?.({ workflowId });
        return { cleared };
      }
      // The AI chats session nodes keep for the next run, and starting one (or all) over: the next run opens a new chat.
      case 'sched/sessions': { const workflow = await need(id(input.id)); return { sessions: await store.sessionsOf(workflow.id) }; }
      case 'sched/session/reset': {
        const workflow = await need(id(input.id));
        if (executor.isRunning(workflow.id)) throw fault('CHAT_BUSY', '실행 중에는 세션을 초기화할 수 없습니다.', 409);
        const held = await store.sessionsOf(workflow.id), tags = typeof input.tag === 'string' && input.tag ? [input.tag] : Object.keys(held);
        for (const tag of tags) await store.setSession(workflow.id, tag, null); // the old chat stays in its project's history
        host.changed?.({ workflowId: workflow.id });
        return { reset: tags.filter(tag => held[tag]).length };
      }
      // Processes shell nodes left running ("keep running"): the list, turning one off, what it printed.
      case 'sched/procs': return { procs: executor.procs(input.id === undefined ? undefined : id(input.id)) };
      // Plugin API v4's name for them (a "Command"'s instances), kept as it was published.
      case 'sched/instances': return { instances: executor.procs(id(input.id)).map(item => ({ id: item.id, startedAt: item.startedAt, trigger: 'workflow', pid: item.pid, restarts: 0, lastLine: item.lastLine })) };
      case 'sched/proc/stop': return executor.stopProc(id(input.id), id(input.procId, '프로세스'));
      case 'sched/proc-log': {
        const workflowId = id(input.id), procId = id(input.procId, '프로세스');
        return { output: await store.readProcOutput(workflowId, procId, executor.procOutput(procId)) };
      }

      case 'sched/schedules': return { schedules: await store.schedules(input.id === undefined ? undefined : id(input.id)), status: await engine?.status() ?? {} };
      case 'sched/schedule/upsert': {
        const saved = await store.upsertSchedule(object(input.schedule), { by: byOf(plugin), resetCount: input.resetCount === true });
        void engine?.reload();
        host.changed?.({ workflowId: saved.workflowId, scheduleId: saved.id });
        return { schedule: saved, status: (await engine?.status(saved.workflowId))?.[saved.id] ?? null };
      }
      case 'sched/schedule/delete': {
        const gone = await store.removeSchedule(id(input.id, '스케줄'), { by: byOf(plugin) });
        void engine?.reload();
        host.changed?.({ workflowId: gone.workflowId, scheduleId: gone.id, removed: true });
        return { removed: gone.id };
      }
      // What the editor shows under a cron field: the next times and the expression in Korean, or why it cannot be read.
      case 'sched/cron/preview': {
        const zone = typeof input.zone === 'string' ? input.zone.trim() : '';
        if (!validZone(zone)) return { ok: false, error: `시간대 "${zone.slice(0, 60)}"${josa(zone.slice(0, 60), '을/를')} 알 수 없습니다.` };
        try {
          const after = Number.isFinite(input.after) ? input.after : now();
          return { ok: true, text: describeCron(input.cron), next: nextRuns(input.cron, after, zone, Math.min(Math.max(Number(input.count) || 5, 1), 20)), zone: zone || localZone() };
        } catch (error) { return { ok: false, error: error.message }; }
      }

      // Quick-run buttons: where each workflow is placed (placements.js).
      case 'sched/placements': return { placements: await store.placements() };
      case 'sched/placement/upsert': {
        const saved = await store.upsertPlacement(object(input.placement));
        host.changed?.({ placements: true });
        return { placement: saved };
      }
      case 'sched/placement/delete': { const gone = await store.removePlacement(id(input.id, '버튼')); host.changed?.({ placements: true }); return { removed: gone.id }; }
      case 'sched/placement/reorder': {
        await store.reorderPlacements(typeof input.where === 'string' ? input.where : '', Array.isArray(input.ids) ? input.ids.filter(item => typeof item === 'string') : []);
        host.changed?.({ placements: true });
        return {};
      }

      // What an `ade` node can call in that project's window (the editor's lists), with each tool's arguments.
      case 'sched/tools': return { servers: await host.tools?.({ root: typeof input.root === 'string' ? input.root : '' }) ?? [] };
      // The files a chat's answers named: the window's (and the user's own remote device's) only.
      case 'sched/artifact/chat': personOnly(plugin); return await host.chatArtifacts?.(input) ?? { artifacts: [], found: [] };
      // One kept file of a run (artifacts.js) as the window draws it; `entry`: a file inside a zip.
      case 'sched/artifact': {
        if (typeof input.chat === 'string') personOnly(plugin);
        const file = await artifactOf(input), entry = typeof input.entry === 'string' && input.entry ? input.entry : undefined;
        // A file a run made is shown as it was when the run ended (its copy, and it says so) once the original was written over or is gone; while the
        // original is still it, the original is shown (a page keeps the files beside it).
        const kept = await runCopy(input, file);
        return kept && kept.live !== 'same' ? { ...await previewArtifact(kept.artifact, { entry }), snapshot: kept.live } : await previewArtifact(file, { entry });
      }
      // A kept file (or a file inside a kept folder) shown in the Finder, or opened with its program: only on this computer.
      case 'sched/artifact/reveal': {
        if (plugin) throw fault('NOT_SUPPORTED', '이 컴퓨터에서만 열 수 있습니다.', 400);
        const file = await artifactOf(input);
        // The file itself while it is still what the run made; else the run's copy.
        const kept = await runCopy(input, file);
        if (kept && kept.live !== 'same') return openPath({ ide: input.how === 'open' ? 'default' : 'files', root: kept.artifact.base, target: kept.artifact.path });
        if (!await sameFile(file)) throw fault('NOT_FOUND', '파일이 바뀌었거나 없어졌습니다.', 404);
        const target = typeof input.entry === 'string' && input.entry && file.kind === 'dir' ? await entryPath(file, input.entry) : file.path;
        if (!target) throw fault('NOT_FOUND', '파일을 찾을 수 없습니다.', 404);
        return openPath({ ide: input.how === 'open' ? 'default' : 'files', root: file.base, target });
      }
      // A kept page opened on a real server of its own (site.js): only on this computer.
      case 'sched/artifact/serve': {
        if (plugin || !site) throw fault('NOT_SUPPORTED', '이 화면은 ADE가 실행 중인 컴퓨터에서만 열 수 있습니다.', 400);
        const file = await artifactOf(input), kept = await runCopy(input, file);
        try { return await site.open(kept && kept.live !== 'same' ? kept.artifact : file, { entry: typeof input.entry === 'string' && input.entry ? input.entry : undefined }); } catch (error) { throw fault('SITE_FAILED', error.message, 400); }
      }
      case 'sched/artifact/keep': return { alive: Boolean(site?.keep(text(input.token, '화면', 64))) };
      case 'sched/artifact/stop': return { stopped: Boolean(await site?.close(text(input.token, '화면', 64))) };
      default: throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    }
  };
}
