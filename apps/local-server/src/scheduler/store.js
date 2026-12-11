// What ADE keeps for the scheduler, in `<dataRoot>/scheduler/` (docs/SCHEDULER.md):
//   commands.json                 the Commands (model.js)
//   schedules.json                when Commands run by themselves (schedule.js)
//   placements.json               where quick-run controls are placed (placements.js)
//   state.json                    what runs leave behind for the next one: the chat a "same chat" Command continues, and per schedule the last time it
//                                 handled, its recent runs (for its limits), how many counted, and why it ended; `kept`: per workflow the values its
//                                 `state.<name>` variables hold between runs; `jobs`: per Command the tasks its runs reported (jobs.js)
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
import { callError, canCall, commandRefs, flatten } from './tree.js';
import { josa } from './josa.js';
import { JOB_LIMITS } from './jobs.js';

export const RETENTION = { runs: 200, outputBytes: 1024 * 1024 };
// What a workflow may keep between runs (its `state.<name>` variables): names, and how much.
export const STATE_LIMITS = { keys: 50, valueChars: 32_000 };
const STATE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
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
  const placed = async () => flatten(await commands());
  const every = async () => (await placed()).map(item => item.command);
  const sortTree = list => [...list].sort((a, b) => a.order - b.order || a.createdAt - b.createdAt).map(item => item.children?.length ? { ...item, children: sortTree(item.children) } : item);
  const state = async () => cache.state ??= { chats: {}, schedules: {}, kept: {}, jobs: {}, ...await read(file('state.json'), {}) };
  const schedules = async () => {
    if (cache.schedules) return cache.schedules;
    const known = new Map((await every()).map(item => [item.id, item]));
    return cache.schedules = (await read(file('schedules.json'), [])).flatMap(item => { try { return [cleanSchedule(item, { previous: item, command: known.get(item?.commandId), now: item.updatedAt })]; } catch { return []; } });
  };
  const placements = async () => cache.placements ??= (await read(file('placements.json'), [])).flatMap(item => { try { return [cleanPlacement(item, { previous: item })]; } catch { return []; } });
  const need = async id => {
    const found = (await every()).find(item => item.id === id);
    if (!found) throw fault('NOT_FOUND', 'Command를 찾을 수 없습니다.', 404);
    return found;
  };
  // `made` replaces an existing Command in place, or is appended under `parentId` (null: the top list).
  const place = (list, made, previousId, parentId) => {
    if (previousId) return list.map(item => item.id === previousId ? made : item.children?.length ? { ...item, children: place(item.children, made, previousId, parentId) } : item);
    if (!parentId) return [...list, made];
    return list.map(item => item.id === parentId ? { ...item, children: [...(item.children ?? []), made] } : item.children?.length ? { ...item, children: place(item.children, made, previousId, parentId) } : item);
  };
  const drop = (list, id) => list.filter(item => item.id !== id).map(item => item.children?.length ? { ...item, children: drop(item.children, id) } : item);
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
    // The top list, each Command carrying its sub-commands. `all` is every Command in the tree.
    list: async () => sortTree(await commands()),
    all: every,
    get: async id => (await every()).find(item => item.id === id) ?? null,
    // The Command and every Command stored inside it, outermost first. Missing: NOT_FOUND.
    subtree: async id => {
      const node = (await placed()).find(item => item.command.id === id);
      if (!node) throw fault('NOT_FOUND', 'Command를 찾을 수 없습니다.', 404);
      return flatten([node.command]).map(item => item.command.id);
    },
    // Whether `callerId` may run `targetId` (tree.js). A person running one from a button is not this check.
    allows: async (callerId, targetId) => canCall(await placed(), callerId, targetId),
    // `by`: 'user' (the window, a remote device), 'agent' (an MCP tool), 'plugin'. Returns the stored Command.
    // `parentId` on a new Command stores it inside that Command. On a stored Command it moves it (with everything inside it)
    // under that Command, '' to the top list; leaving it out keeps the Command where it is.
    upsert: (input, { by = 'user' } = {}) => write(async () => {
      const list = await commands(), flat = flatten(list);
      const previousNode = typeof input?.id === 'string' ? flat.find(item => item.command.id === input.id) ?? null : null;
      const previous = previousNode?.command ?? null;
      if (!previous && flat.length >= LIMITS.commands) throw fault('SCHED_LIMIT', `Command는 ${LIMITS.commands}개까지 만들 수 있습니다.`, 409);
      const asked = typeof input?.parentId === 'string' ? input.parentId : '';
      const kept = previousNode?.parent?.id ?? '';
      const parentId = previousNode && typeof input?.parentId !== 'string' ? kept : asked;
      const moving = Boolean(previousNode) && parentId !== kept;
      if (moving && flatten([previous]).some(item => item.command.id === parentId)) throw fault('INVALID_INPUT', 'Command를 자기 자신이나 자기 하위 Command 안으로 옮길 수 없습니다.');
      const parent = parentId ? flat.find(item => item.command.id === parentId) ?? null : null;
      if (parentId && !parent) throw fault('NOT_FOUND', '상위 Command를 찾을 수 없습니다.', 404);
      if (parent && parent.depth + 1 >= LIMITS.depth) throw fault('INVALID_INPUT', `Command는 맨 위부터 ${LIMITS.depth}단계까지 둘 수 있습니다.`);
      const made = clean(input, { by, previous, newId, now: now(), depth: parent ? parent.depth + 1 : 0 });
      if (!previous && flat.some(item => item.command.id === made.id)) throw fault('INVALID_INPUT', '같은 id의 Command가 이미 있습니다.');
      const next = moving ? place(drop(list, previous.id), made, '', parentId) : place(list, made, previous?.id ?? '', parentId);
      const again = flatten(next);
      if (new Set(again.map(item => item.command.id)).size !== again.length) throw fault('INVALID_INPUT', 'Command id가 겹칩니다.');
      if (again.length > LIMITS.commands) throw fault('SCHED_LIMIT', `Command는 ${LIMITS.commands}개까지 만들 수 있습니다.`, 409);
      for (const item of again) {
        const denied = callError(again, item.command);
        if (denied) throw denied;
        if (item.command.kind === 'workflow') {
          const loop = workflowLoop(item.command, again.map(entry => entry.command));
          if (loop) throw fault('INVALID_INPUT', `워크플로가 자기 자신을 실행하게 됩니다: ${loop.join(' → ')}`);
        }
      }
      await save(file('commands.json'), next); cache.commands = next;
      return made;
    }),
    remove: (id, { by = 'user' } = {}) => write(async () => {
      const found = await need(id);
      const subtree = new Set(flatten([found]).map(item => item.command.id));
      if (by === 'agent' && flatten([found]).some(item => item.command.chat?.mode === 'bypass')) throw fault('FORBIDDEN', 'Bypass 모드인 Command는 사용자만 지울 수 있습니다.', 403);
      const user = (await placed()).find(item => !subtree.has(item.command.id) && item.command.kind === 'workflow' && commandRefs(item.command).some(ref => subtree.has(ref)));
      if (user) throw fault('SCHED_IN_USE', `워크플로 "${user.command.name}"${josa(user.command.name, '이/가')} 이 Command를 씁니다. 그 단계를 먼저 빼세요.`, 409);
      const next = drop(await commands(), id);
      await save(file('commands.json'), next); cache.commands = next;
      const gone = (await schedules()).filter(item => subtree.has(item.commandId));
      if (gone.length) { const kept = (await schedules()).filter(item => !subtree.has(item.commandId)); await save(file('schedules.json'), kept); cache.schedules = kept; }
      const buttons = await placements();
      if (buttons.some(item => item.kind === 'command' && subtree.has(item.ref))) { const kept = buttons.filter(item => !(item.kind === 'command' && subtree.has(item.ref))); await save(file('placements.json'), kept); cache.placements = kept; }
      for (const commandId of subtree) {
        cache.runs.delete(commandId);
        await fs.rm(runsFile(commandId), { force: true }); await fs.rm(file('runs', commandId), { recursive: true, force: true });
      }
      const current = await state();
      if ([...subtree].some(commandId => current.chats[commandId] || current.kept?.[commandId] || current.jobs?.[commandId]) || gone.length) {
        for (const commandId of subtree) { delete current.chats[commandId]; delete current.kept?.[commandId]; delete current.jobs?.[commandId]; }
        for (const item of gone) delete current.schedules[item.id];
        await save(file('state.json'), current);
      }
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
      const command = (await every()).find(item => item.id === (previous?.commandId ?? input?.commandId));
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
      const command = (await every()).find(item => item.id === found.commandId);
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
    // The values a workflow keeps between runs: { name: text }. `stateApply` changes one inside the store's one writer, so two runs never lose each other's
    // change: `change(old)` gives the new text (an empty one drops the name) and the call answers what is kept now.
    stateOf: async commandId => ({ ...(await state()).kept?.[commandId] }),
    stateApply: (commandId, key, change) => write(async () => {
      if (!STATE_KEY.test(key ?? '')) throw fault('INVALID_INPUT', '저장 변수 이름은 영문자로 시작하는 영문, 숫자, _ 입니다.');
      const current = await state(), kept = { ...current.kept?.[commandId] }, next = String(change(Object.hasOwn(kept, key) ? kept[key] : '') ?? '');
      if (next.length > STATE_LIMITS.valueChars) throw fault('SCHED_LIMIT', `저장 변수 "${key}"의 값은 ${STATE_LIMITS.valueChars}자까지 넣을 수 있습니다.`, 409);
      if (next) { if (!Object.hasOwn(kept, key) && Object.keys(kept).length >= STATE_LIMITS.keys) throw fault('SCHED_LIMIT', `저장 변수는 Command마다 ${STATE_LIMITS.keys}개까지 만들 수 있습니다.`, 409); kept[key] = next; }
      else delete kept[key];
      current.kept = { ...current.kept, [commandId]: kept };
      if (!Object.keys(kept).length) delete current.kept[commandId];
      await save(file('state.json'), current);
      return next;
    }),
    // Forgets one kept value (`key`) or all of a workflow's; answers how many went.
    stateClear: (commandId, key) => write(async () => {
      await need(commandId);
      const current = await state(), kept = current.kept?.[commandId] ?? {}, gone = key === undefined ? Object.keys(kept).length : Object.hasOwn(kept, key) ? 1 : 0;
      if (!gone) return 0;
      if (key === undefined) delete current.kept[commandId]; else { delete kept[key]; if (!Object.keys(kept).length) delete current.kept[commandId]; }
      await save(file('state.json'), current);
      return gone;
    }),
    // The tasks the runs of a Command reported (jobs.js): { report: { runId, at } | null, items: { [taskId]: { task, firstSeen, lastSeen, seen, runs: [{ commandId, runId, startedAt }], mark?, markedAt? } } }.
    jobsOf: async commandId => structuredClone((await state()).jobs?.[commandId] ?? { report: null, items: {} }),
    jobsRecord: (commandId, runId, tasks, at) => write(async () => {
      const current = await state(), held = current.jobs?.[commandId] ?? { report: null, items: {} };
      held.items = Object.assign(Object.create(null), held.items);
      for (const task of tasks) { const old = held.items[task.id]; held.items[task.id] = { task, firstSeen: old?.firstSeen ?? at, lastSeen: at, seen: runId, runs: old?.runs ?? [], ...(old?.mark && { mark: old.mark, markedAt: old.markedAt }) }; }
      held.report = { runId, at };
      // Past the limit the ones the latest report no longer lists go, oldest first.
      const extra = Object.keys(held.items).length - JOB_LIMITS.kept;
      if (extra > 0) for (const [id] of Object.entries(held.items).filter(([, item]) => item.seen !== runId).sort((a, b) => a[1].lastSeen - b[1].lastSeen).slice(0, extra)) delete held.items[id];
      current.jobs = { ...current.jobs, [commandId]: held };
      await save(file('state.json'), current);
    }),
    // Takes cards away: the ids given, or (ids null) every card the latest report no longer lists. A later report that lists one again brings it back.
    // Answers the ids removed.
    jobsRemove: (commandId, ids) => write(async () => {
      const current = await state(), held = current.jobs?.[commandId];
      if (!held) return [];
      const gone = Object.entries(held.items).filter(([id, item]) => ids ? ids.includes(id) : item.seen !== held.report?.runId).map(([id]) => id);
      if (!gone.length) return [];
      for (const id of gone) delete held.items[id];
      await save(file('state.json'), current);
      return gone;
    }),
    // What the person (or an agent) decided about a card, kept across reports: `done` shows it done, `hidden` keeps it out of the list; null clears it.
    jobMark: (commandId, taskId, mark, at) => write(async () => {
      const current = await state(), items = current.jobs?.[commandId]?.items;
      if (!items || !Object.hasOwn(items, taskId)) return false;
      if (mark) Object.assign(items[taskId], { mark, markedAt: at }); else { delete items[taskId].mark; delete items[taskId].markedAt; }
      await save(file('state.json'), current);
      return true;
    }),
    jobAddRun: (commandId, taskId, ref) => write(async () => {
      const current = await state(), items = current.jobs?.[commandId]?.items;
      if (!items || !Object.hasOwn(items, taskId)) return;
      const item = items[taskId];
      item.runs = [...item.runs, ref].slice(-20);
      await save(file('state.json'), current);
    }),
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
