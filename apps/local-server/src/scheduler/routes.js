// The scheduler's requests (docs/SCHEDULER.md): `sched/*` from the window, a remote device (through the built-in remote plugin), the built-in
// scheduler plugin (an agent's MCP tools) and, read and run only, an installed plugin (plugin API v4). Who asked decides who saved a Command (`by`),
// which matters for Bypass (model.js). `caller` is how a running `ade` step proves itself to the built-in ADE control and agent bus plugins.
import { fault, text } from '../files.js';
import { describeCron, localZone, nextRuns, validZone } from './cron.js';
import { STARTER } from './inline.js';
import { josa } from './josa.js';

const REMOTE = 'mooner-remote', AGENT = 'scheduler';
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
// What a plugin the user installed may do (plugin API v4 workspace requests): read and run, never change a Command.
export const PLUGIN_ACTIONS = new Set(['sched/list', 'sched/run', 'sched/stop', 'sched/runs', 'sched/instances', 'sched/run-log']);

export function createSchedRoutes({ store, executor, engine = null, inline = null, host = {}, now = Date.now }) {
  const byOf = plugin => plugin === AGENT ? 'agent' : plugin && plugin !== REMOTE ? 'plugin' : 'user';
  const triggerOf = plugin => plugin === AGENT ? 'agent' : plugin === REMOTE ? 'remote' : plugin ? 'plugin' : 'button';
  const id = (value, name = 'Command') => text(value, `${name} ID`, 64);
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
      case 'sched/get': { const found = await store.get(id(input.id)); if (!found) throw fault('NOT_FOUND', 'Command를 찾을 수 없습니다.', 404); return found; }
      case 'sched/command/upsert': {
        const saved = await store.upsert(object(input.command), { by: byOf(plugin) });
        host.changed?.({ commandId: saved.id });
        return { command: saved };
      }
      case 'sched/command/delete': {
        const commandId = id(input.id);
        await executor.stop(commandId).catch(() => {});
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
      case 'sched/run': return executor.start(id(input.id), { trigger: triggerOf(plugin), note: typeof input.note === 'string' ? input.note : undefined });
      // An action a run's result offers (result.js): only a person presses it, in the window or on a remote device; never an agent or a plugin.
      case 'sched/act': {
        if (plugin && plugin !== REMOTE) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
        const index = Number(input.index);
        if (!Number.isInteger(index) || index < 0) throw fault('INVALID_INPUT', '조치 번호가 올바르지 않습니다.');
        return executor.act(id(input.id), id(input.runId, '실행'), index, { trigger: triggerOf(plugin) });
      }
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
        return { run, output: await store.readOutput(commandId, runId, executor.liveOutput(runId)) };
      }
      default: throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    }
  };
}
