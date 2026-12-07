// What ADE keeps for the scheduler, in `<dataRoot>/scheduler/` (docs/SCHEDULER.md):
//   commands.json                 the Commands (model.js)
//   schedules.json                when Commands run by themselves (schedule.js)
//   placements.json               where quick-run controls are placed (placements.js)
//   state.json                    what runs leave behind for the next one: the chat a "same chat" Command continues, and per schedule the last time it
//                                 handled, its recent runs (for its limits), how many counted, and why it ended
//   runs/<commandId>.jsonl        one line per change of a run (it starts, it ends); the last line of a run is what it is now
//   runs/<commandId>/<runId>.log  what the run printed: the first and last half of `outputBytes`, the middle left out
// One process owns the folder: what was read stays in memory, every whole-file write goes to a temporary file first.
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fault, serial } from '../files.js';
import { clean, LIMITS } from './model.js';
import { cleanSchedule, SCHEDULE_LIMITS } from './schedule.js';
import { cleanPlacement, PLACEMENT_LIMITS } from './placements.js';
import { plainText, workflowLoop } from './workflow.js';
import { josa } from './josa.js';

export const RETENTION = { runs: 200, outputBytes: 1024 * 1024 };
const ID = /^[A-Za-z0-9-]{8,64}$/;

// `retention` is read on each write: whoever holds it (the app settings) may change it in place.
export function createSchedulerStore({ root, now = Date.now, newId = randomUUID, retention = { ...RETENTION } }) {
  const write = serial(), cache = { commands: null, schedules: null, placements: null, state: null, runs: new Map() };
  const file = (...parts) => path.join(root, ...parts);
  const read = async (target, fallback) => {
    try { return JSON.parse(await fs.readFile(target, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return fallback; throw error; }
  };
  const save = async (target, value) => {
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const tmp = `${target}.${randomUUID()}.tmp`;
    try { await fs.writeFile(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, target); }
    finally { await fs.unlink(tmp).catch(() => {}); }
  };
  // A broken entry (edited by hand, from a newer version) is dropped rather than stopping the rest.
  const commands = async () => cache.commands ??= (await read(file('commands.json'), [])).flatMap(item => { try { return [clean(item, { previous: item, now: item.updatedAt })]; } catch { return []; } });
  const state = async () => cache.state ??= { chats: {}, schedules: {}, ...await read(file('state.json'), {}) };
  const schedules = async () => {
    if (cache.schedules) return cache.schedules;
    const known = new Map((await commands()).map(item => [item.id, item]));
    return cache.schedules = (await read(file('schedules.json'), [])).flatMap(item => { try { return [cleanSchedule(item, { previous: item, command: known.get(item?.commandId), now: item.updatedAt })]; } catch { return []; } });
  };
  const placements = async () => cache.placements ??= (await read(file('placements.json'), [])).flatMap(item => { try { return [cleanPlacement(item, { previous: item })]; } catch { return []; } });
  const need = async id => {
    const found = (await commands()).find(item => item.id === id);
    if (!found) throw fault('NOT_FOUND', 'Command를 찾을 수 없습니다.', 404);
    return found;
  };
  const runsFile = commandId => file('runs', `${commandId}.jsonl`);
  // A run's lines folded into what it is now, oldest first.
  async function runsOf(commandId) {
    if (cache.runs.has(commandId)) return cache.runs.get(commandId);
    const text = await fs.readFile(runsFile(commandId), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
    const byId = new Map();
    for (const row of text.split('\n')) {
      if (!row) continue;
      try { const item = JSON.parse(row); if (ID.test(item?.id ?? '')) byId.set(item.id, { ...byId.get(item.id), ...item }); } catch { /* a line cut by a crash */ }
    }
    const list = [...byId.values()].sort((a, b) => a.startedAt - b.startedAt);
    cache.runs.set(commandId, list);
    return list;
  }
  // Past the limit the file is written again with what is kept; the outputs of dropped runs go with them.
  async function trim(commandId) {
    const list = await runsOf(commandId);
    if (list.length <= retention.runs) return;
    const dropped = list.slice(0, list.length - retention.runs).filter(item => item.status !== 'running');
    if (!dropped.length) return;
    const gone = new Set(dropped.map(item => item.id)), kept = list.filter(item => !gone.has(item.id));
    cache.runs.set(commandId, kept);
    await fs.mkdir(file('runs'), { recursive: true, mode: 0o700 });
    const tmp = `${runsFile(commandId)}.${randomUUID()}.tmp`;
    try { await fs.writeFile(tmp, kept.map(item => `${JSON.stringify(item)}\n`).join(''), { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, runsFile(commandId)); }
    finally { await fs.unlink(tmp).catch(() => {}); }
    await Promise.all(dropped.map(item => fs.unlink(file('runs', commandId, `${item.id}.log`)).catch(() => {})));
  }

  return {
    root,
    retention,
    list: async () => [...await commands()].sort((a, b) => a.order - b.order || a.createdAt - b.createdAt),
    get: async id => (await commands()).find(item => item.id === id) ?? null,
    // `by`: 'user' (the window, a remote device), 'agent' (an MCP tool), 'plugin'. Returns the stored Command.
    upsert: (input, { by = 'user' } = {}) => write(async () => {
      const list = await commands(), previous = typeof input?.id === 'string' ? list.find(item => item.id === input.id) ?? null : null;
      if (!previous && list.length >= LIMITS.commands) throw fault('SCHED_LIMIT', `Command는 ${LIMITS.commands}개까지 만들 수 있습니다.`, 409);
      const made = clean(input, { by, previous, newId, now: now() });
      if (made.kind === 'workflow') {
        const known = new Set(list.map(item => item.id));
        const missing = made.workflow.nodes.find(node => node.type === 'command' && !known.has(node.commandId));
        if (missing) throw fault('INVALID_INPUT', `단계 "${missing.name}"${josa(missing.name, '이/가')} 실행할 Command가 없습니다.`);
        const loop = workflowLoop(made, list);
        if (loop) throw fault('INVALID_INPUT', `워크플로가 자기 자신을 실행하게 됩니다: ${loop.join(' → ')}`);
      }
      const next = previous ? list.map(item => item.id === made.id ? made : item) : [...list, made];
      await save(file('commands.json'), next); cache.commands = next;
      return made;
    }),
    remove: (id, { by = 'user' } = {}) => write(async () => {
      const found = await need(id);
      if (by === 'agent' && found.chat?.mode === 'bypass') throw fault('FORBIDDEN', 'Bypass 모드인 Command는 사용자만 지울 수 있습니다.', 403);
      const user = (await commands()).find(item => item.kind === 'workflow' && item.id !== id && item.workflow.nodes.some(node => node.type === 'command' && node.commandId === id));
      if (user) throw fault('SCHED_IN_USE', `워크플로 "${user.name}"${josa(user.name, '이/가')} 이 Command를 씁니다. 그 단계를 먼저 빼세요.`, 409);
      const next = (await commands()).filter(item => item.id !== id);
      await save(file('commands.json'), next); cache.commands = next;
      const gone = (await schedules()).filter(item => item.commandId === id);
      if (gone.length) { const kept = (await schedules()).filter(item => item.commandId !== id); await save(file('schedules.json'), kept); cache.schedules = kept; }
      const placed = await placements();
      if (placed.some(item => item.kind === 'command' && item.ref === id)) { const kept = placed.filter(item => !(item.kind === 'command' && item.ref === id)); await save(file('placements.json'), kept); cache.placements = kept; }
      cache.runs.delete(id);
      await fs.rm(runsFile(id), { force: true }); await fs.rm(file('runs', id), { recursive: true, force: true });
      const current = await state();
      if (current.chats[id] || gone.length) { delete current.chats[id]; for (const item of gone) delete current.schedules[item.id]; await save(file('state.json'), current); }
      return found;
    }),
    reorder: ids => write(async () => {
      const list = await commands(), order = new Map((Array.isArray(ids) ? ids : []).map((id, index) => [id, index]));
      const next = list.map(item => order.has(item.id) ? { ...item, order: order.get(item.id) } : item);
      await save(file('commands.json'), next); cache.commands = next;
    }),
    schedules: async commandId => (await schedules()).filter(item => !commandId || item.commandId === commandId),
    schedule: async id => (await schedules()).find(item => item.id === id) ?? null,
    // Saving a schedule again starts it over from now (times before are not "missed"); `resetCount` also forgets how many times it ran.
    upsertSchedule: (input, { by = 'user', resetCount = false } = {}) => write(async () => {
      const list = await schedules(), previous = typeof input?.id === 'string' ? list.find(item => item.id === input.id) ?? null : null;
      if (!previous && list.length >= SCHEDULE_LIMITS.schedules) throw fault('SCHED_LIMIT', `스케줄은 ${SCHEDULE_LIMITS.schedules}개까지 만들 수 있습니다.`, 409);
      const command = (await commands()).find(item => item.id === (previous?.commandId ?? input?.commandId));
      if (by === 'agent' && previous && command?.chat?.mode === 'bypass') throw fault('FORBIDDEN', 'Bypass 모드인 Command의 스케줄은 사용자만 바꿀 수 있습니다.', 403);
      const made = cleanSchedule(input, { by, previous, command, newId, now: now() });
      const next = previous ? list.map(item => item.id === made.id ? made : item) : [...list, made];
      await save(file('schedules.json'), next); cache.schedules = next;
      const current = await state(), kept = current.schedules[made.id] ?? {};
      current.schedules[made.id] = { ...kept, last: now(), ended: null, ...(resetCount && { used: 0, fires: [] }) };
      await save(file('state.json'), current);
      return made;
    }),
    removeSchedule: (id, { by = 'user' } = {}) => write(async () => {
      const list = await schedules(), found = list.find(item => item.id === id);
      if (!found) throw fault('NOT_FOUND', '스케줄을 찾을 수 없습니다.', 404);
      const command = (await commands()).find(item => item.id === found.commandId);
      if (by === 'agent' && command?.chat?.mode === 'bypass') throw fault('FORBIDDEN', 'Bypass 모드인 Command의 스케줄은 사용자만 지울 수 있습니다.', 403);
      const next = list.filter(item => item.id !== id);
      await save(file('schedules.json'), next); cache.schedules = next;
      const current = await state();
      if (current.schedules[id]) { delete current.schedules[id]; await save(file('state.json'), current); }
      return found;
    }),
    placements: async () => [...await placements()].sort((a, b) => a.order - b.order),
    // Places a control, or moves or resizes one already placed (by id). Placing a Command where it already is returns that one.
    upsertPlacement: (input, { exists = async () => true } = {}) => write(async () => {
      const list = await placements(), previous = typeof input?.id === 'string' ? list.find(item => item.id === input.id) ?? null : null;
      if (!previous) {
        const same = list.find(item => item.kind === (input?.kind ?? 'command') && item.ref === input?.ref && item.where === input?.where && item.where !== 'widget');
        if (same) return same;
        if (list.length >= PLACEMENT_LIMITS.placements) throw fault('SCHED_LIMIT', `버튼은 ${PLACEMENT_LIMITS.placements}개까지 놓을 수 있습니다.`, 409);
      }
      const made = cleanPlacement(previous ? input : { ...input, order: Number.isFinite(input?.order) ? input.order : Math.max(-1, ...list.filter(item => item.where === input?.where).map(item => item.order)) + 1 }, { previous, newId });
      if (!previous && !await exists(made)) throw fault('NOT_FOUND', made.kind === 'inline' ? '인라인 플러그인을 찾을 수 없습니다.' : 'Command를 찾을 수 없습니다.', 404);
      const next = previous ? list.map(item => item.id === made.id ? made : item) : [...list, made];
      await save(file('placements.json'), next); cache.placements = next;
      return made;
    }),
    removePlacement: id => write(async () => {
      const list = await placements(), found = list.find(item => item.id === id);
      if (!found) throw fault('NOT_FOUND', '놓인 버튼을 찾을 수 없습니다.', 404);
      const next = list.filter(item => item.id !== id);
      await save(file('placements.json'), next); cache.placements = next;
      return found;
    }),
    // Everything placed of an inline plugin goes with it.
    removePlacementsOf: (kind, ref) => write(async () => {
      const list = await placements(), next = list.filter(item => !(item.kind === kind && item.ref === ref));
      if (next.length !== list.length) { await save(file('placements.json'), next); cache.placements = next; }
    }),
    // The order of the controls in one place: `ids` first to last, the others after them as they were.
    reorderPlacements: (where, ids) => write(async () => {
      const list = await placements(), order = new Map((Array.isArray(ids) ? ids : []).map((id, index) => [id, index]));
      let after = order.size;
      const rest = list.filter(item => item.where === where && !order.has(item.id)).sort((a, b) => a.order - b.order);
      const placed = new Map(rest.map(item => [item.id, after++]));
      const next = list.map(item => item.where !== where ? item : { ...item, order: order.get(item.id) ?? placed.get(item.id) ?? item.order });
      await save(file('placements.json'), next); cache.placements = next;
    }),
    // What the engine remembers of a schedule: { last, used, fires: [{ at, runId, status }], ended: { at, reason } | null, backlog, noted }.
    scheduleState: async id => ({ last: 0, used: 0, fires: [], ended: null, backlog: 0, noted: 0, ...(await state()).schedules[id] }),
    setScheduleState: (id, change) => write(async () => {
      const current = await state();
      if (!(await schedules()).some(item => item.id === id)) return null;
      current.schedules[id] = { ...current.schedules[id], ...change };
      await save(file('state.json'), current);
      return current.schedules[id];
    }),
    // Repeated commands the user said not to be asked about again (the repeat card, docs/SCHEDULER.md "반복 감지"), per project folder.
    suggestDismissed: async root => (await state()).dismissed?.[root] ?? [],
    dismissSuggest: (root, command) => write(async () => {
      const current = await state(), list = current.dismissed?.[root] ?? [];
      if (list.includes(command)) return;
      current.dismissed = { ...current.dismissed, [root]: [...list, command].slice(-200) };
      await save(file('state.json'), current);
    }),
    // The chat a "same chat" Command goes on in.
    chatOf: async id => (await state()).chats[id] ?? null,
    setChat: (id, value) => write(async () => {
      const current = await state();
      if (value) current.chats[id] = value; else delete current.chats[id];
      await save(file('state.json'), current);
    }),

    runs: async (commandId, { limit = retention.runs } = {}) => (await runsOf(commandId)).slice(-limit).reverse(),
    run: async (commandId, runId) => (await runsOf(commandId)).find(item => item.id === runId) ?? null,
    // Every run that has not ended, of every Command (a restart finds the ones a previous server left).
    open: async () => (await Promise.all((await commands()).map(async item => (await runsOf(item.id)).filter(run => run.status === 'running')))).flat(),
    // A new run, or a change to one: the change is appended, the cache keeps the folded run.
    record: (commandId, change) => write(async () => {
      const list = await runsOf(commandId), found = list.find(item => item.id === change.id);
      const next = found ? { ...found, ...change } : change;
      if (found) list[list.indexOf(found)] = next; else list.push(next);
      await fs.mkdir(file('runs'), { recursive: true, mode: 0o700 });
      await fs.appendFile(runsFile(commandId), `${JSON.stringify(found ? { id: change.id, ...change } : next)}\n`, { mode: 0o600 });
      if (!found) await trim(commandId);
      return next;
    }),
    // What a run printed: a writer that keeps the head on disk and the tail in memory until it ends.
    output: (commandId, runId) => createOutput(file('runs', commandId, `${runId}.log`), retention.outputBytes),
    readOutput: async (commandId, runId, live) => {
      const kept = await fs.readFile(file('runs', commandId, `${runId}.log`), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
      return live ? kept + live.tail() : kept;
    }
  };
}

// The first half of `limit` bytes goes to the file as it comes; past it only the last half is kept (in memory) and is written after a note on what was
// left out when the output ends. `tail()` is what a reader adds while it still runs.
export function createOutput(target, limit) {
  const half = Math.floor(limit / 2);
  let written = 0, skipped = 0, tail = [], tailBytes = 0, stream = null, lastLine = '', closed = false;
  const open = () => stream ??= (() => {
    const made = createWriteStream(target, { flags: 'a', mode: 0o600 });
    made.on('error', () => {});
    return made;
  })();
  const ready = fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const note = () => skipped ? `\n… (가운데 ${skipped.toLocaleString('en-US')}바이트는 기록에서 생략했습니다) …\n` : '';
  return {
    async write(text) {
      if (closed || !text) return;
      const lines = plainText(String(text)).split(/\r?\n/).map(item => item.trim()).filter(Boolean);
      if (lines.length) lastLine = lines.at(-1).slice(0, 300);
      await ready;
      let chunk = Buffer.from(String(text));
      if (written < half) {
        // Cut on a character boundary; once a chunk spills over, the head is full so later text cannot land before it.
        let cut = Math.min(half - written, chunk.length);
        if (cut < chunk.length) while (cut > 0 && (chunk[cut] & 0xc0) === 0x80) cut--;
        open().write(chunk.subarray(0, cut)); written = cut < chunk.length ? half : written + cut; chunk = chunk.subarray(cut);
      }
      if (!chunk.length) return;
      tail.push(chunk); tailBytes += chunk.length;
      while (tailBytes - tail[0].length >= half) { const first = tail.shift(); tailBytes -= first.length; skipped += first.length; }
      if (tailBytes > half) {
        let over = tailBytes - half;
        while (over < tail[0].length && (tail[0][over] & 0xc0) === 0x80) over++;
        tail[0] = tail[0].subarray(over); tailBytes -= over; skipped += over;
        if (!tail[0].length) tail.shift();
      }
    },
    lastLine: () => lastLine,
    tail: () => note() + Buffer.concat(tail).toString('utf8'),
    async close() {
      if (closed) return; closed = true;
      await ready;
      if (tailBytes) { const out = open(); out.write(note()); out.write(Buffer.concat(tail)); }
      tail = []; tailBytes = 0;
      if (stream) await new Promise(resolve => stream.end(resolve));
    }
  };
}
