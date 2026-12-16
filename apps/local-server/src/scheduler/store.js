// What ADE keeps for the scheduler's workflows, in `<dataRoot>/scheduler/` (docs/SCHEDULER.md):
//   workflows.json                 the workflows (model.js)
//   schedules.json                 when workflows run by themselves (schedule.js)
//   placements.json                where quick-run buttons are placed (placements.js)
//   state.json                     what runs leave for the next one: `kept` the `state.<name>` values per workflow, `sessions` the AI chats a session node
//                                  keeps for the next run (per workflow and tag), `schedules` per schedule the last time it handled, its recent runs
//   runs/<workflowId>.jsonl        one line per change of a run (it starts, it ends); the last line of a run is what it is now
//   runs/<workflowId>/<runId>.log  what the run printed (its nodes' headers and short notes); <runId>.<nodeId>.log is one node's own output
//   runs/<workflowId>/<runId>.files/  copies of the files the run made, as they were when it ended
//   runs/<workflowId>/proc-<id>.log  what a process a shell node left running prints
//   db/                            the issue databases (issues.js)
// A folder from before workflows (it holds commands.json) is moved aside whole to `scheduler-v1-backup-<date>` on the first start; nothing is deleted.
// One process owns the folder: what was read stays in memory, every whole-file write goes to a temporary file first.
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fault, serial } from '../files.js';
import { cleanWorkflow, hasBypass, LIMITS } from './model.js';
import { cleanSchedule, SCHEDULE_LIMITS } from './schedule.js';
import { cleanPlacement, PLACEMENT_LIMITS } from './placements.js';
import { plainText } from './template.js';
import { josa } from './josa.js';

export const RETENTION = { runs: 200, outputBytes: 1024 * 1024 };
export const STATE_LIMITS = { keys: 50, valueChars: 32_000 };
const STATE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const ID = /^[A-Za-z0-9-]{8,64}$/, NODE_ID = /^[A-Za-z0-9_-]{1,40}$/;

// The folder of a scheduler from before workflows goes aside whole: `scheduler-v1-backup-YYYYMMDD` (a number after it when that exists).
export async function backupV1(root, at = Date.now()) {
  const old = await fs.stat(path.join(root, 'commands.json')).then(() => true, () => false);
  if (!old) return null;
  const date = new Date(at), stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
  for (let n = 1; n < 100; n++) {
    const target = path.join(path.dirname(root), `scheduler-v1-backup-${stamp}${n > 1 ? `-${n}` : ''}`);
    if (await fs.stat(target).then(() => true, () => false)) continue;
    await fs.rename(root, target);
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    return target;
  }
  return null;
}

// `retention` is read on each write: whoever holds it (the app settings) may change it in place.
export function createSchedulerStore({ root, now = Date.now, newId = randomUUID, retention = { ...RETENTION }, onBackup = () => {} }) {
  const write = serial(), cache = { workflows: null, schedules: null, placements: null, state: null, runs: new Map() };
  const file = (...parts) => path.join(root, ...parts);
  let migrated = null;
  const ready = () => migrated ??= backupV1(root, now()).then(target => { if (target) onBackup(target); }, () => {});
  const read = async (target, fallback) => {
    await ready();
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
  const workflows = async () => cache.workflows ??= (await read(file('workflows.json'), [])).flatMap(item => { try { return [cleanWorkflow(item, { previous: item, now: item.updatedAt })]; } catch { return []; } });
  const state = async () => cache.state ??= { kept: {}, sessions: {}, schedules: {}, ...await read(file('state.json'), {}) };
  const schedules = async () => {
    if (cache.schedules) return cache.schedules;
    const known = new Map((await workflows()).map(item => [item.id, item]));
    return cache.schedules = (await read(file('schedules.json'), [])).flatMap(item => { try { return [cleanSchedule(item, { previous: item, workflow: known.get(item?.workflowId), now: item.updatedAt })]; } catch { return []; } });
  };
  const placements = async () => cache.placements ??= (await read(file('placements.json'), [])).flatMap(item => { try { return [cleanPlacement(item, { previous: item })]; } catch { return []; } });
  const need = async id => {
    const found = (await workflows()).find(item => item.id === id);
    if (!found) throw fault('NOT_FOUND', '워크플로를 찾을 수 없습니다.', 404);
    return found;
  };
  const runsFile = workflowId => file('runs', `${workflowId}.jsonl`);
  async function runsOf(workflowId) {
    if (cache.runs.has(workflowId)) return cache.runs.get(workflowId);
    await ready();
    const text = await fs.readFile(runsFile(workflowId), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
    const byId = new Map();
    for (const row of text.split('\n')) {
      if (!row) continue;
      try { const item = JSON.parse(row); if (ID.test(item?.id ?? '')) byId.set(item.id, { ...byId.get(item.id), ...item }); } catch { /* a line cut by a crash */ }
    }
    const list = [...byId.values()].sort((a, b) => a.startedAt - b.startedAt);
    cache.runs.set(workflowId, list);
    return list;
  }
  // Past the limit the file is written again with what is kept; the outputs of dropped runs go with them.
  async function trim(workflowId) {
    const list = await runsOf(workflowId);
    if (list.length <= retention.runs) return;
    const dropped = list.slice(0, list.length - retention.runs).filter(item => item.status !== 'running');
    if (!dropped.length) return;
    const gone = new Set(dropped.map(item => item.id)), kept = list.filter(item => !gone.has(item.id));
    cache.runs.set(workflowId, kept);
    await fs.mkdir(file('runs'), { recursive: true, mode: 0o700 });
    const tmp = `${runsFile(workflowId)}.${randomUUID()}.tmp`;
    try { await fs.writeFile(tmp, kept.map(item => `${JSON.stringify(item)}\n`).join(''), { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, runsFile(workflowId)); }
    finally { await fs.unlink(tmp).catch(() => {}); }
    const names = await fs.readdir(file('runs', workflowId)).catch(() => []);
    await Promise.all(names.filter(name => gone.has(name.split('.')[0])).map(name => fs.rm(file('runs', workflowId, name), { recursive: true, force: true }).catch(() => {})));
  }

  return {
    root,
    retention,
    ready,
    list: async () => [...await workflows()].sort((a, b) => a.order - b.order || a.createdAt - b.createdAt),
    get: async id => (await workflows()).find(item => item.id === id) ?? null,
    // `by`: 'user' (the window, a remote device), 'agent' (an MCP tool). `dbs`: the issue DB ids that exist. Returns the stored workflow.
    upsert: (input, { by = 'user', dbs = null } = {}) => write(async () => {
      const list = await workflows(), previous = typeof input?.id === 'string' ? list.find(item => item.id === input.id) ?? null : null;
      if (!previous && list.length >= LIMITS.workflows) throw fault('SCHED_LIMIT', `워크플로는 ${LIMITS.workflows}개까지 만들 수 있습니다.`, 409);
      const made = cleanWorkflow(input, { by, previous, newId, now: now(), dbs });
      if (!previous && list.some(item => item.id === made.id)) throw fault('INVALID_INPUT', '같은 id의 워크플로가 이미 있습니다.');
      const next = previous ? list.map(item => item.id === made.id ? made : item) : [...list, made];
      await save(file('workflows.json'), next); cache.workflows = next;
      return made;
    }),
    // A workflow, its schedules, buttons, kept values and sessions, runs and outputs go together.
    remove: (id, { by = 'user' } = {}) => write(async () => {
      const found = await need(id);
      if (by === 'agent' && hasBypass(found)) throw fault('FORBIDDEN', 'Bypass 모드인 노드가 있는 워크플로는 사용자만 지울 수 있습니다.', 403);
      const next = (await workflows()).filter(item => item.id !== id);
      await save(file('workflows.json'), next); cache.workflows = next;
      const gone = (await schedules()).filter(item => item.workflowId === id);
      if (gone.length) { const kept = (await schedules()).filter(item => item.workflowId !== id); await save(file('schedules.json'), kept); cache.schedules = kept; }
      const buttons = await placements();
      if (buttons.some(item => item.ref === id)) { const kept = buttons.filter(item => item.ref !== id); await save(file('placements.json'), kept); cache.placements = kept; }
      cache.runs.delete(id);
      await fs.rm(runsFile(id), { force: true }); await fs.rm(file('runs', id), { recursive: true, force: true });
      const current = await state();
      delete current.kept[id]; delete current.sessions[id];
      for (const item of gone) delete current.schedules[item.id];
      await save(file('state.json'), current);
      return found;
    }),
    reorder: ids => write(async () => {
      const order = new Map((Array.isArray(ids) ? ids : []).map((id, index) => [id, index]));
      const next = (await workflows()).map(item => order.has(item.id) ? { ...item, order: order.get(item.id) } : item);
      await save(file('workflows.json'), next); cache.workflows = next;
    }),

    schedules: async workflowId => (await schedules()).filter(item => !workflowId || item.workflowId === workflowId),
    schedule: async id => (await schedules()).find(item => item.id === id) ?? null,
    // Saving a schedule again starts it over from now (times before are not "missed"); `resetCount` also forgets how many times it ran.
    upsertSchedule: (input, { by = 'user', resetCount = false } = {}) => write(async () => {
      const list = await schedules(), previous = typeof input?.id === 'string' ? list.find(item => item.id === input.id) ?? null : null;
      if (!previous && list.length >= SCHEDULE_LIMITS.schedules) throw fault('SCHED_LIMIT', `스케줄은 ${SCHEDULE_LIMITS.schedules}개까지 만들 수 있습니다.`, 409);
      const workflow = (await workflows()).find(item => item.id === (previous?.workflowId ?? input?.workflowId));
      const made = cleanSchedule(input, { by, previous, workflow, newId, now: now() });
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
      const workflow = (await workflows()).find(item => item.id === found.workflowId);
      if (by === 'agent' && hasBypass(workflow)) throw fault('FORBIDDEN', 'Bypass 모드인 노드가 있는 워크플로의 스케줄은 사용자만 지울 수 있습니다.', 403);
      const next = list.filter(item => item.id !== id);
      await save(file('schedules.json'), next); cache.schedules = next;
      const current = await state();
      if (current.schedules[id]) { delete current.schedules[id]; await save(file('state.json'), current); }
      return found;
    }),
    scheduleState: async id => ({ last: 0, used: 0, fires: [], ended: null, backlog: 0, noted: 0, ...(await state()).schedules[id] }),
    setScheduleState: (id, change) => write(async () => {
      const current = await state();
      if (!(await schedules()).some(item => item.id === id)) return null;
      current.schedules[id] = { ...current.schedules[id], ...change };
      await save(file('state.json'), current);
      return current.schedules[id];
    }),

    placements: async () => [...await placements()].sort((a, b) => a.order - b.order),
    // Places a button, or moves or resizes one already placed (by id). Placing a workflow where it already is returns that one.
    upsertPlacement: input => write(async () => {
      const list = await placements(), previous = typeof input?.id === 'string' ? list.find(item => item.id === input.id) ?? null : null;
      if (!previous) {
        const same = list.find(item => item.ref === input?.ref && item.where === input?.where && item.where !== 'widget');
        if (same) return same;
        if (list.length >= PLACEMENT_LIMITS.placements) throw fault('SCHED_LIMIT', `버튼은 ${PLACEMENT_LIMITS.placements}개까지 놓을 수 있습니다.`, 409);
      }
      const made = cleanPlacement(previous ? input : { ...input, order: Number.isFinite(input?.order) ? input.order : Math.max(-1, ...list.filter(item => item.where === input?.where).map(item => item.order)) + 1 }, { previous, newId });
      if (!previous && !(await workflows()).some(item => item.id === made.ref)) throw fault('NOT_FOUND', '워크플로를 찾을 수 없습니다.', 404);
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
    reorderPlacements: (where, ids) => write(async () => {
      const list = await placements(), order = new Map((Array.isArray(ids) ? ids : []).map((id, index) => [id, index]));
      let after = order.size;
      const rest = list.filter(item => item.where === where && !order.has(item.id)).sort((a, b) => a.order - b.order);
      const placed = new Map(rest.map(item => [item.id, after++]));
      const next = list.map(item => item.where !== where ? item : { ...item, order: order.get(item.id) ?? placed.get(item.id) ?? item.order });
      await save(file('placements.json'), next); cache.placements = next;
    }),

    // The values a workflow keeps between runs: { name: text }. `stateApply` changes one inside the store's one writer, so two runs never lose each
    // other's change: `change(old)` gives the new text (an empty one drops the name) and the call answers what is kept now.
    stateOf: async workflowId => ({ ...(await state()).kept[workflowId] }),
    stateApply: (workflowId, key, change) => write(async () => {
      if (!STATE_KEY.test(key ?? '')) throw fault('INVALID_INPUT', '저장 변수 이름은 영문자로 시작하는 영문, 숫자, _ 입니다.');
      const current = await state(), kept = { ...current.kept[workflowId] }, next = String(change(Object.hasOwn(kept, key) ? kept[key] : '') ?? '');
      if (next.length > STATE_LIMITS.valueChars) throw fault('SCHED_LIMIT', `저장 변수 "${key}"의 값은 ${STATE_LIMITS.valueChars}자까지 넣을 수 있습니다.`, 409);
      if (next) { if (!Object.hasOwn(kept, key) && Object.keys(kept).length >= STATE_LIMITS.keys) throw fault('SCHED_LIMIT', `저장 변수는 워크플로마다 ${STATE_LIMITS.keys}개까지 만들 수 있습니다.`, 409); kept[key] = next; }
      else delete kept[key];
      current.kept[workflowId] = kept;
      if (!Object.keys(kept).length) delete current.kept[workflowId];
      await save(file('state.json'), current);
      return next;
    }),
    stateClear: (workflowId, key) => write(async () => {
      await need(workflowId);
      const current = await state(), kept = current.kept[workflowId] ?? {}, gone = key === undefined ? Object.keys(kept).length : Object.hasOwn(kept, key) ? 1 : 0;
      if (!gone) return 0;
      if (key === undefined) delete current.kept[workflowId]; else { delete kept[key]; if (!Object.keys(kept).length) delete current.kept[workflowId]; }
      await save(file('state.json'), current);
      return gone;
    }),
    // The AI chats session nodes keep for the next run: { [tag]: { projectId, chatId, root, agent, at } }.
    sessionsOf: async workflowId => ({ ...(await state()).sessions[workflowId] }),
    setSession: (workflowId, tag, value) => write(async () => {
      const current = await state(), held = { ...current.sessions[workflowId] };
      if (value) held[tag] = value; else delete held[tag];
      current.sessions[workflowId] = held;
      if (!Object.keys(held).length) delete current.sessions[workflowId];
      await save(file('state.json'), current);
    }),

    runs: async (workflowId, { limit = retention.runs } = {}) => (await runsOf(workflowId)).slice(-limit).reverse(),
    run: async (workflowId, runId) => (await runsOf(workflowId)).find(item => item.id === runId) ?? null,
    // Every run that has not ended, of every workflow (a restart finds the ones a previous server left).
    open: async () => (await Promise.all((await workflows()).map(async item => (await runsOf(item.id)).filter(run => run.status === 'running')))).flat(),
    record: (workflowId, change) => write(async () => {
      const list = await runsOf(workflowId), found = list.find(item => item.id === change.id);
      const next = found ? { ...found, ...change } : change;
      if (found) list[list.indexOf(found)] = next; else list.push(next);
      await fs.mkdir(file('runs'), { recursive: true, mode: 0o700 });
      await fs.appendFile(runsFile(workflowId), `${JSON.stringify(found ? { id: change.id, ...change } : next)}\n`, { mode: 0o600 });
      if (!found) await trim(workflowId);
      return next;
    }),
    // What a run printed (`nodeId`: one node's own output; `proc-<id>`: a kept process), as a writer that keeps the head on disk and the tail in memory.
    output: (workflowId, runId, nodeId) => createOutput(file('runs', workflowId, `${runId}${nodeId ? `.${nodeId}` : ''}.log`), retention.outputBytes),
    readOutput: async (workflowId, runId, live, nodeId) => {
      if (nodeId && !NODE_ID.test(nodeId)) throw fault('INVALID_INPUT', '노드 id가 올바르지 않습니다.');
      const kept = await fs.readFile(file('runs', workflowId, `${runId}${nodeId ? `.${nodeId}` : ''}.log`), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
      return live ? kept + live.tail() : kept;
    },
    // Where the files a run made are copied to when it ends (artifacts.js snapshotArtifacts); they go with the run.
    snapshotDir: (workflowId, runId) => file('runs', workflowId, `${runId}.files`),
    procOutput: (workflowId, procId) => createOutput(file('runs', workflowId, `proc-${procId}.log`), retention.outputBytes),
    readProcOutput: async (workflowId, procId, live) => {
      const kept = await fs.readFile(file('runs', workflowId, `proc-${procId}.log`), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
      return live ? kept + live.tail() : kept;
    },
    // A workflow's name as messages write it, with its particle.
    nameOf: async (workflowId, particle) => { const found = (await workflows()).find(item => item.id === workflowId); return found ? `${found.name}${particle ? josa(found.name, particle) : ''}` : ''; }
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
  let text = '';
  return {
    async write(chunkText) {
      if (closed || !chunkText) return;
      const lines = plainText(String(chunkText)).split(/\r?\n/).map(item => item.trim()).filter(Boolean);
      if (lines.length) lastLine = lines.at(-1).slice(0, 300);
      text = (text + chunkText).slice(-256 * 1024);
      await ready;
      let chunk = Buffer.from(String(chunkText));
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
    // The last 256 KB written, as text (a node's output for the next nodes).
    text: () => plainText(text),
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
