// The scheduler's requests (docs/SCHEDULER.md): `sched/*` from the window, a remote device (through the built-in remote plugin), the built-in
// scheduler plugin (an agent's MCP tools) and, read and run only, an installed plugin (plugin API v4). Who asked decides who saved a Command (`by`),
// which matters for Bypass (model.js). `caller` is how a running `ade` step proves itself to the built-in ADE control and agent bus plugins.
import { fault, text } from '../files.js';

const REMOTE = 'mooner-remote', AGENT = 'scheduler';
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
// What a plugin the user installed may do (plugin API v4 workspace requests): read and run, never change a Command.
export const PLUGIN_ACTIONS = new Set(['sched/list', 'sched/run', 'sched/stop', 'sched/runs', 'sched/instances']);

export function createSchedRoutes({ store, executor, host = {} }) {
  const byOf = plugin => plugin === AGENT ? 'agent' : plugin && plugin !== REMOTE ? 'plugin' : 'user';
  const triggerOf = plugin => plugin === AGENT ? 'agent' : plugin === REMOTE ? 'remote' : plugin ? 'plugin' : 'button';
  const id = (value, name = 'Command') => text(value, `${name} ID`, 64);
  return async function route(action, input = {}, plugin = null) {
    if (plugin && plugin !== REMOTE && plugin !== AGENT && !PLUGIN_ACTIONS.has(action)) throw fault('NOT_FOUND', '지원하지 않는 작업입니다.', 404);
    switch (action) {
      case 'sched/list': return { commands: await store.list(), summary: await executor.summary() };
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
        host.changed?.({ commandId, removed: true });
        return { removed: gone.id };
      }
      case 'sched/reorder': { await store.reorder(Array.isArray(input.ids) ? input.ids.filter(item => typeof item === 'string') : []); host.changed?.({}); return {}; }
      case 'sched/run': return executor.start(id(input.id), { trigger: triggerOf(plugin), note: typeof input.note === 'string' ? input.note : undefined });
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
