// "새 작업 보내기" and its queue (docs/CHAT_MODE_FEATURES.md §3): a task asks for a new chat in a project with one message. It starts at once,
// unless the chats working across ADE are at the cap the user set (설정 › 채팅 › 동시에 일하는 채팅 수) or older tasks still wait: then it is kept on
// disk as "waiting" and starts by itself, oldest first, when a slot frees. A task that cannot start stays as "failed" with the reason and its text,
// so nothing the user typed is lost; the user starts it again or cancels it. Nothing here calls a model: the host opens the chat and sends the text.
//
// Every change runs one at a time (`serial`): two slot-free events at once, or "지금 시작" while the queue is pumping, never start a task twice.
// A task is written as "starting" before its chat is opened; one still "starting" when the file is read again (the app stopped in between) may or
// may not have started, so it becomes "failed" with that reason instead of being sent a second time.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { keepCorrupt } from './keep-corrupt.js';
import { fault } from './files.js';
import { taskFields, taskText } from './task-dispatch.js';

export const TASK_LIMITS = { tasks: 200, capMax: 16, capDefault: 4 };
// The setting (an integer 0–16, 0 = no cap); anything else is the default.
export const taskCap = value => Number.isInteger(value) && value >= 0 && value <= TASK_LIMITS.capMax ? value : TASK_LIMITS.capDefault;
export const TASK_RESTARTED = '앱이 다시 시작되어 이 작업이 시작됐는지 알 수 없습니다. 같은 채팅이 이미 있는지 확인한 뒤 지금 시작하거나 취소하세요.';
export const TASK_MISSING = '프로젝트 폴더가 없습니다.';

const stored = task => task && typeof task === 'object' && typeof task.id === 'string' && ['waiting', 'starting', 'failed'].includes(task.state) && Number.isFinite(task.createdAt) && (() => { try { taskFields(task); return true; } catch { return false; } })();

// host: cap() -> the setting (0 = none); working() -> Promise<number>, the chats working now across ADE; exists(root) -> Promise<boolean>;
// start(task) -> Promise<{ root, projectId, chatId, agent, cwd }>: opens the chat and sends the text, or throws (then nothing was left started).
// onChange(tasks, news): after every save; `news` is { started } when a task became a chat.
export function createTaskQueue({ file, host, now = Date.now, newId = randomUUID, onChange = () => {} }) {
  let tasks = [], pumping = false, poked = false, chain = Promise.resolve();
  const serial = job => { const next = chain.then(job, job); chain = next.catch(() => {}); return next; };
  const list = () => tasks.map(task => ({ ...task }));
  async function save(news) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try { await fs.writeFile(tmp, JSON.stringify({ version: 1, tasks }, null, 2), { flag: 'wx', mode: 0o600 }); await fs.rename(tmp, file); }
    finally { await fs.unlink(tmp).catch(() => {}); }
    onChange(list(), news);
  }
  const loaded = serial(async () => {
    let data = null;
    try { data = JSON.parse(await fs.readFile(file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') { const copy = await keepCorrupt(file, error); console.warn(`대기열을 읽지 못했습니다${copy ? ` (${copy}에 보관)` : ''}: ${error.message}`); } }
    const read = (Array.isArray(data?.tasks) ? data.tasks : []).filter(stored);
    tasks = read.map(task => task.state === 'starting' ? { ...task, state: 'failed', reason: TASK_RESTARTED } : task);
    if (read.some(task => task.state === 'starting')) await save();
  });
  const find = id => { const task = tasks.find(item => item.id === id); if (!task) throw fault('NOT_FOUND', '대기 중인 작업을 찾지 못했습니다.', 404); return task; };
  const full = async () => { const cap = host.cap(); return cap > 0 && await host.working() >= cap; };
  async function start(task) {
    if (!(await host.exists(task.root).catch(() => false))) {
      Object.assign(task, { state: 'failed', reason: TASK_MISSING }); await save();
      return { state: 'failed', id: task.id, reason: task.reason };
    }
    task.state = 'starting'; delete task.reason; await save();
    let started;
    try { started = await host.start({ ...task }); }
    catch (error) {
      Object.assign(task, { state: 'failed', reason: error?.message || '시작하지 못했습니다.' }); await save();
      return { state: 'failed', id: task.id, reason: task.reason };
    }
    tasks = tasks.filter(item => item !== task);
    await save({ started: { ...started, taskId: task.id } });
    return { state: 'started', id: task.id, ...started };
  }
  // Oldest first while there is a slot. Inside the serial chain, so a task is looked at by one pump at a time.
  async function pump() {
    while (pumping) {
      const next = tasks.find(task => task.state === 'waiting');
      if (!next || await full()) return;
      await start(next);
    }
  }
  // A chat changed state, the setting changed, or the periodic look: one pump runs after whatever runs now, however many pokes came meanwhile.
  function poke() {
    if (!pumping || poked || !tasks.some(task => task.state === 'waiting')) return;
    poked = true;
    void serial(async () => { poked = false; await pump(); }).catch(error => console.warn(`대기열을 처리하지 못했습니다: ${error.message}`));
  }
  return {
    loaded,
    list: () => serial(list),
    // Called once the server is up and knows what works (index.js): until then a task only waits.
    begin() { pumping = true; poke(); },
    poke,
    // A new task: it starts now when nothing older waits and there is a slot, else it waits (and the older ones get their look). Returns
    // { state: 'started' | 'waiting' | 'failed', id, … }.
    submit(input) {
      return serial(async () => {
        const task = { id: newId(), ...taskFields(input), createdAt: now(), state: 'waiting' };
        if (tasks.length >= TASK_LIMITS.tasks) throw fault('TASK_LIMIT', `대기 중인 작업은 ${TASK_LIMITS.tasks}개까지입니다.`, 409);
        tasks.push(task);
        if (!pumping || tasks.some(other => other !== task && other.state === 'waiting') || await full()) { await save(); poke(); return { state: 'waiting', id: task.id }; }
        return start(task);
      });
    },
    // "지금 시작": past the cap, once. A failed task can be tried again the same way.
    startNow(id) {
      return serial(async () => {
        const task = find(id);
        if (task.state === 'starting') throw fault('TASK_BUSY', '이미 시작하는 중입니다.', 409);
        return start(task);
      });
    },
    cancel(id) {
      return serial(async () => {
        const task = find(id);
        if (task.state === 'starting') throw fault('TASK_BUSY', '이미 시작하는 중입니다.', 409);
        tasks = tasks.filter(item => item !== task); await save();
        return {};
      });
    },
    // The text, before it starts.
    edit(id, text) {
      return serial(async () => {
        const value = taskText(text), task = find(id);
        if (task.state === 'starting') throw fault('TASK_BUSY', '이미 시작하는 중입니다.', 409);
        task.text = value; await save();
        return { ...task };
      });
    },
    stop() { pumping = false; },
  };
}
