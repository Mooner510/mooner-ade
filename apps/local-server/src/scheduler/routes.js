// The scheduler's requests (docs/SCHEDULER.md): `sched/*` from the window, a remote device (through the built-in remote plugin), the built-in
// scheduler plugin (an agent's MCP tools) and, read and run only, an installed plugin (plugin API v4). Who asked decides who saved a Command (`by`),
// which matters for Bypass (model.js). `caller` is how a running `ade` step proves itself to the built-in ADE control and agent bus plugins.
import { fault, text } from '../files.js';
import { MAX_CHAT_IMAGES, MAX_IMAGE_BASE64, MAX_PREVIEW_CHARS } from '../image-limit.js';
// The chat's permission modes (chat-rpc.js chatCapabilities), for the mode a report's composer picked.
const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'ask'];
import { describeCron, localZone, nextRuns, validZone } from './cron.js';
import { STARTER } from './inline.js';
import { josa } from './josa.js';
import { briefRun, digestOutput } from './digest.js';
import { previewArtifact } from './artifacts.js';
import { mergePatch } from './model.js';

const REMOTE = 'mooner-remote', AGENT = 'scheduler';
// The longest one request waits for a run to end; a longer run is waited for again with sched/wait.
export const MAX_WAIT_SEC = 600;
const VIEWS = ['digest', 'tail', 'grep'];
// Two commands are the same one when only their spacing differs.
const sameCommand = command => String(command).trim().replace(/\s+/g, ' ');
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
// What a plugin the user installed may do (plugin API v4 workspace requests): read and run, never change a Command.
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const PLUGIN_ACTIONS = new Set(['sched/list', 'sched/run', 'sched/stop', 'sched/runs', 'sched/instances', 'sched/run-log']);

export function createSchedRoutes({ store, executor, engine = null, inline = null, site = null, host = {}, now = Date.now }) {
  const byOf = plugin => plugin === AGENT ? 'agent' : plugin && plugin !== REMOTE ? 'plugin' : 'user';
  const triggerOf = plugin => plugin === AGENT ? 'agent' : plugin === REMOTE ? 'remote' : plugin ? 'plugin' : 'button';
  const id = (value, name = 'Command') => text(value, `${name} ID`, 64);
  const viewOf = input => ({ view: input.view ?? 'digest', lines: input.lines, grep: typeof input.grep === 'string' ? input.grep.slice(0, 200) : '', context: input.context, chars: input.chars });
  // Waits up to `wait` seconds for a run to end. Ended: how, and a digest of what it printed. Still running: that, its last line, and to wait again.
  async function awaitRun(commandId, runId, input) {
    const seconds = Math.min(Math.max(Number(input.wait) || 0, 0), MAX_WAIT_SEC);
    let timer;
    const ended = await Promise.race([executor.waitEnd(commandId, runId), new Promise(resolve => { timer = setTimeout(resolve, seconds * 1000, null); timer.unref?.(); })]);
    clearTimeout(timer);
    const run = ended ?? await store.run(commandId, runId);
    if (!run) throw fault('NOT_FOUND', '실행 기록을 찾을 수 없습니다.', 404);
    const live = executor.liveOutput(runId);
    if (run.status === 'running') return { run: briefRun({ ...run, lastLine: live?.lastLine() ?? run.lastLine }), ended: false };
    if (input.view === 'none') return { run: briefRun(run), ended: true };
    const view = input.view === undefined || input.view === 'full' ? { ...viewOf(input), view: 'digest' } : viewOf(input);
    return { run: briefRun(run), ended: true, output: digestOutput(await store.readOutput(commandId, runId, live), { ...view, status: run.status }) };
  }
  return async function route(action, input = {}, plugin = null) {
    if (plugin && plugin !== REMOTE && plugin !== AGENT && !PLUGIN_ACTIONS.has(action)) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    switch (action) {
      // An installed plugin (API v4) gets the Commands and what runs, not the schedules, the buttons or the inline plugins.
      case 'sched/list': {
        if (plugin && plugin !== REMOTE && plugin !== AGENT) return { commands: await store.list(), summary: await executor.summary() };
        return { commands: await store.list(), summary: await executor.summary(), schedules: await store.schedules(), scheduleStatus: await engine?.status() ?? {}, placements: await store.placements(), inline: await inline?.list() ?? [], zone: localZone() };
      }
      case 'sched/schedules': return { schedules: await store.schedules(input.commandId === undefined ? undefined : id(input.commandId)), status: await engine?.status() ?? {} };
      case 'sched/schedule/upsert': {
        const saved = await store.upsertSchedule(object(input.schedule), { by: byOf(plugin), resetCount: input.resetCount === true });
        void engine?.reload();
        host.changed?.({ commandId: saved.commandId, scheduleId: saved.id });
        return { schedule: saved, status: (await engine?.status(saved.commandId))?.[saved.id] ?? null };
      }
      case 'sched/schedule/delete': {
        const gone = await store.removeSchedule(id(input.id, '스케줄'), { by: byOf(plugin) });
        void engine?.reload();
        host.changed?.({ commandId: gone.commandId, scheduleId: gone.id, removed: true });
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
      // The values a workflow keeps between runs (its `state.<name>` variables), and forgetting one or all of them.
      case 'sched/state': { const commandId = id(input.id); if (!await store.get(commandId)) throw fault('NOT_FOUND', 'Command를 찾을 수 없습니다.', 404); return { state: await store.stateOf(commandId) }; }
      case 'sched/state/clear': {
        const commandId = id(input.id), key = input.key === undefined || input.key === null || input.key === '' ? undefined : String(input.key);
        const cleared = await store.stateClear(commandId, key);
        host.changed?.({ commandId });
        return { cleared };
      }
      // A person's answer to a workflow's confirm node (workflow.js): `decision` is `approve` or `skip`.
      case 'sched/confirm': {
        const commandId = id(input.id), runId = id(input.runId, '실행');
        if (!await store.run(commandId, runId)) throw fault('NOT_FOUND', '실행 기록을 찾을 수 없습니다.', 404);
        return executor.answerConfirm(runId, String(input.node ?? ''), String(input.decision ?? ''));
      }
      // One kept file of a run (artifacts.js) as the window draws it; `entry`: a file inside a zip.
      case 'sched/artifact': {
        const run = await store.run(id(input.id), id(input.runId, '실행')), file = run?.artifacts?.[Number(input.index)];
        if (!file) throw fault('NOT_FOUND', '산출물을 찾을 수 없습니다.', 404);
        return await previewArtifact(file, { entry: typeof input.entry === 'string' && input.entry ? input.entry : undefined });
      }
      // A kept page opened on a real server of its own (site.js), for a page that draws itself with scripts: `serve` starts it and answers its address, `keep` is the
      // window's heartbeat while it shows the page, `stop` ends it. Only on this computer: another device cannot reach a loopback address.
      case 'sched/artifact/serve': {
        if (plugin || !site) throw fault('NOT_SUPPORTED', '이 화면은 ADE가 실행 중인 컴퓨터에서만 열 수 있습니다.', 400);
        const run = await store.run(id(input.id), id(input.runId, '실행')), file = run?.artifacts?.[Number(input.index)];
        if (!file) throw fault('NOT_FOUND', '산출물을 찾을 수 없습니다.', 404);
        try { return await site.open(file, { entry: typeof input.entry === 'string' && input.entry ? input.entry : undefined }); } catch (error) { throw fault('SITE_FAILED', error.message, 400); }
      }
      case 'sched/artifact/keep': return { alive: Boolean(site?.keep(text(input.token, '화면', 64))) };
      case 'sched/artifact/stop': return { stopped: Boolean(await site?.close(text(input.token, '화면', 64))) };
      // The Job cards of a Command (the tasks its runs reported), starting one (executor.startJob), marking one done or hidden, and taking cards away.
      case 'sched/jobs': return await executor.jobs(id(input.id), { hidden: input.hidden === true });
      case 'sched/job/mark': return await executor.markJob(id(input.id), text(input.taskId, 'Job ID', 80), { mark: typeof input.mark === 'string' ? input.mark : '', ...(input.sourceId && { sourceId: id(input.sourceId) }) });
      case 'sched/job/remove': {
        const taskIds = Array.isArray(input.taskIds) ? input.taskIds.slice(0, 300).map(value => text(value, 'Job ID', 80)) : null;
        return await executor.removeJobs(id(input.id), { taskIds, stale: input.stale === true, ...(input.sourceId && { sourceId: id(input.sourceId) }) });
      }
      case 'sched/job/start': return await executor.startJob(id(input.id), text(input.taskId, 'Job ID', 80), { force: input.force === true, trigger: byOf(plugin) === 'agent' ? 'agent' : 'button', ...(input.sourceId && { sourceId: id(input.sourceId) }) });
      // The chat a "same chat" Command continues, and starting over from a new one.
      case 'sched/session': { const commandId = id(input.id); if (!await store.get(commandId)) throw fault('NOT_FOUND', 'Command를 찾을 수 없습니다.', 404); return { chat: await store.chatOf(commandId) }; }
      case 'sched/session/reset': {
        const commandId = id(input.id);
        if (!await store.get(commandId)) throw fault('NOT_FOUND', 'Command를 찾을 수 없습니다.', 404);
        if (executor.isRunning(commandId)) throw fault('CHAT_BUSY', '실행 중에는 세션을 초기화할 수 없습니다.', 409);
        const had = Boolean(await store.chatOf(commandId));
        await store.setChat(commandId, null); // the next run opens a new chat; the old one stays in its project's history
        host.changed?.({ commandId });
        return { reset: had };
      }
      case 'sched/get': { const found = await store.get(id(input.id)); if (!found) throw fault('NOT_FOUND', 'Command를 찾을 수 없습니다.', 404); return found; }
      case 'sched/command/upsert': {
        const saved = await store.upsert(object(input.command), { by: byOf(plugin) });
        host.changed?.({ commandId: saved.id });
        return { command: saved };
      }
      // Only what changes (model.js mergePatch), for an agent that would otherwise send a whole workflow again.
      case 'sched/command/patch': {
        const current = await store.get(id(input.id));
        if (!current) throw fault('NOT_FOUND', 'Command를 찾을 수 없습니다.', 404);
        if (!input.set || typeof input.set !== 'object' || Array.isArray(input.set)) throw fault('INVALID_INPUT', '바꿀 내용(set)이 필요합니다.');
        const { children: _children, ...stored } = current;
        const saved = await store.upsert({ ...mergePatch(stored, input.set), id: current.id }, { by: byOf(plugin) });
        host.changed?.({ commandId: saved.id });
        return { command: saved };
      }
      case 'sched/command/delete': {
        const commandId = id(input.id);
        const ids = await store.subtree(commandId);
        for (const item of ids) await executor.stop(item).catch(() => {});
        const gone = await store.remove(commandId, { by: byOf(plugin) });
        void engine?.reload();
        host.changed?.({ commandId, removed: true });
        return { removed: gone.id };
      }
      case 'sched/reorder': { await store.reorder(Array.isArray(input.ids) ? input.ids.filter(item => typeof item === 'string') : []); host.changed?.({}); return {}; }
      // Quick-run controls: where each Command (or inline plugin) is placed. placements.js
      case 'sched/placements': return { placements: await store.placements() };
      case 'sched/placement/upsert': {
        const exists = async item => item.kind === 'inline' ? Boolean(await inline?.get(item.ref)) : Boolean(await store.get(item.ref));
        const saved = await store.upsertPlacement(object(input.placement), { exists });
        host.changed?.({ placements: true });
        return { placement: saved };
      }
      case 'sched/placement/delete': { const gone = await store.removePlacement(id(input.id, '버튼')); host.changed?.({ placements: true }); return { removed: gone.id }; }
      case 'sched/placement/reorder': {
        const where = typeof input.where === 'string' ? input.where : '';
        await store.reorderPlacements(where, Array.isArray(input.ids) ? input.ids.filter(item => typeof item === 'string') : []);
        host.changed?.({ placements: true });
        return {};
      }
      // Inline plugins (inline.js): their pages, kept as files the user may also edit elsewhere.
      case 'sched/inline/list': return { inline: await inline?.list() ?? [] };
      case 'sched/inline/starter': return { html: STARTER };
      case 'sched/inline/get': {
        const found = await inline?.get(id(input.id, '인라인 플러그인'));
        if (!found) throw fault('NOT_FOUND', '인라인 플러그인을 찾을 수 없습니다.', 404);
        return found;
      }
      case 'sched/inline/upsert': {
        if (!inline) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
        const saved = await inline.upsert(object(input.plugin));
        host.changed?.({ inline: saved.id });
        return { plugin: saved };
      }
      case 'sched/inline/delete': {
        if (!inline) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
        const gone = await inline.remove(id(input.id, '인라인 플러그인'));
        await store.removePlacementsOf('inline', gone.id);
        host.changed?.({ inline: gone.id, removed: true, placements: true });
        return { removed: gone.id };
      }
      // What an `ade` step can call in that project's window (the editor's lists), with each tool's arguments.
      case 'sched/tools': return { servers: await host.tools?.({ root: typeof input.root === 'string' ? input.root : '' }) ?? [] };
      // `wait` (seconds): answer when the run ends (or the wait is over) with how it ended and a digest of its output instead of at its start.
      case 'sched/run': {
        const commandId = id(input.id);
        const run = await executor.start(commandId, { trigger: triggerOf(plugin), note: typeof input.note === 'string' ? input.note : undefined });
        return input.wait === undefined || run.kind === 'service' ? run : awaitRun(commandId, run.id, input);
      }
      case 'sched/wait': return awaitRun(id(input.id), id(input.runId, '실행'), input);
      // An action a run's result offers (result.js): only a person presses it, in the window or on a remote device; never an agent or a plugin.
      case 'sched/act': {
        if (plugin && plugin !== REMOTE) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
        const index = Number(input.index);
        if (!Number.isInteger(index) || index < 0) throw fault('INVALID_INPUT', '조치 번호가 올바르지 않습니다.');
        return executor.act(id(input.id), id(input.runId, '실행'), index, { trigger: triggerOf(plugin) });
      }
      // The person's answer to what a run asked (result.js options): like an action, only a person gives it.
      case 'sched/decide': {
        if (plugin && plugin !== REMOTE) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
        const option = input.option === undefined || input.option === null ? undefined : Number(input.option);
        if (option !== undefined && (!Number.isInteger(option) || option < 0)) throw fault('INVALID_INPUT', '선택지 번호가 올바르지 않습니다.');
        if (input.text !== undefined && (typeof input.text !== 'string' || input.text.length > 4000)) throw fault('INVALID_INPUT', '요청은 4000자까지 쓸 수 있습니다.');
        // Pictures the person attached in the report's composer: the same limits as a chat message (index.js chat/send).
        const images = Array.isArray(input.images) ? input.images : [];
        if (images.length > MAX_CHAT_IMAGES || images.some(image => !image || !IMAGE_MIMES.includes(image.mime) || typeof image.data !== 'string' || image.data.length > MAX_IMAGE_BASE64 || !/^[A-Za-z0-9+/=]+$/.test(image.data))) throw fault('INVALID_INPUT', `이미지는 ${MAX_CHAT_IMAGES}장까지 붙일 수 있습니다.`);
        const previews = (Array.isArray(input.previews) ? input.previews : []).slice(0, images.length).filter(url => typeof url === 'string' && url.length <= MAX_PREVIEW_CHARS && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(url));
        // What the composer's pickers chose for this request (the model is not among them).
        if (input.effort !== undefined && (typeof input.effort !== 'string' || !/^[\w.-]{1,40}$/.test(input.effort))) throw fault('INVALID_INPUT', 'Effort 값이 올바르지 않습니다.');
        if (input.permissionMode !== undefined && !PERMISSION_MODES.includes(input.permissionMode)) throw fault('INVALID_INPUT', '권한 모드가 올바르지 않습니다.');
        return executor.decide(id(input.id), id(input.runId, '실행'), { option, text: input.text, dismiss: input.dismiss === true, effort: input.effort, permissionMode: input.permissionMode, images: images.map(({ mime, data }) => ({ mime, data })), previews }, { trigger: triggerOf(plugin) });
      }
      // The prompt cache of the chat a run asked in (the answer bar's timer and its cold-cache question).
      case 'sched/chat-cache': return executor.chatCache(id(input.id), id(input.runId, '실행'));
      // What waits for the person to decide, across every Command.
      case 'sched/inbox': return executor.inbox();
      // Every report, waiting or answered, one per conversation (the 받은 보고 list).
      case 'sched/reports': return executor.reports({ limit: input.limit });
      case 'sched/seen': {
        if (plugin && plugin !== REMOTE) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
        return executor.seen(id(input.id), input.runId === undefined ? undefined : id(input.runId, '실행'));
      }
      case 'sched/stop': return executor.stop(id(input.id), input.runId === undefined ? undefined : id(input.runId, '실행'));
      case 'sched/instances': return { instances: executor.instances(id(input.id)) };
      case 'sched/runs': return { runs: await store.runs(id(input.id), { limit: Math.min(Math.max(Number(input.limit) || 50, 1), 200) }) };
      case 'sched/run-log': {
        const commandId = id(input.id), runId = id(input.runId, '실행');
        const run = await store.run(commandId, runId);
        if (!run) throw fault('NOT_FOUND', '실행 기록을 찾을 수 없습니다.', 404);
        const output = await store.readOutput(commandId, runId, executor.liveOutput(runId));
        // `view` (digest, tail, grep): only part of the output, for an agent. Without it, the whole of it as the window reads it.
        if (input.view === undefined || input.view === 'full') return { run, output };
        if (!VIEWS.includes(input.view)) throw fault('INVALID_INPUT', `view는 ${VIEWS.join(', ')}, full 중 하나입니다.`);
        return { run: briefRun(run), output: digestOutput(output, { ...viewOf(input), status: run.status }) };
      }
      // The repeat card (docs/SCHEDULER.md "반복 감지"): of the commands a chat ran again and again, the ones worth asking about, that is, not saved
      // as a Command of that project already and not dismissed. The window only; the card itself saves with sched/command/upsert.
      case 'sched/suggest/check': {
        if (plugin && plugin !== REMOTE) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
        const root = text(input.root, '폴더', 4096), asked = (Array.isArray(input.commands) ? input.commands : []).filter(item => typeof item === 'string' && item.trim()).slice(0, 20).map(sameCommand);
        const dismissed = new Set(await store.suggestDismissed(root));
        const saved = (await store.all()).filter(command => command.scope?.type === 'project' && command.scope.root === root && (command.kind === 'shell' || command.kind === 'service'))
          .flatMap(command => { const script = String((command.kind === 'service' ? command.service : command.shell)?.script ?? ''); return [sameCommand(script), ...script.split(/\n|&&|;/).map(sameCommand)]; });
        return { commands: asked.filter(item => !dismissed.has(item) && !saved.includes(item)) };
      }
      case 'sched/suggest/dismiss': {
        if (plugin && plugin !== REMOTE) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
        await store.dismissSuggest(text(input.root, '폴더', 4096), sameCommand(text(input.command, '명령', 2000)));
        return {};
      }
      default: throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    }
  };
}
