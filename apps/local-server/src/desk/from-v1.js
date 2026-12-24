// From Orchestrator V1 to this one (V2, docs/DESK.md "V1에서 전환"). V1 (orchestration/) and the desk are never both on: the built-in plugin `orchestrator` is the
// one switch (index.js setOrchOn). Turning it off is what makes the desk work; this module then brings over what V1 had open, so nothing the user asked for is lost:
//   - an unfinished task: on the desk's list. A runner at work goes on with it and its answer comes to the desk; the rest waits until the user says so.
//   - its runner: one of the user's own chats, in a tab. V1's ledger keeps the task and the runner as closed, so turning V1 on again does not do the work twice.
//   - a job V1 had put off: on the list, waiting. Its time does not come along (the desk has no clock; the scheduler does).
//   - the standing rules: every new chat of the desk is told them.
// The orchestrators' own conversations, reports and settings stay where they are and are there again when V1 is turned on.
//   store, runners, queue, rules: V1's own modules
//   host: open(to) -> the chat session in its tab | null, root(path) -> the folder of a project the user can still use | '', working(chat), stopOrchestrators()
import { fault } from '../files.js';

const OPEN = ['active', 'waiting'], SAID = 3, LINE = 400;
const flat = (value, max = LINE) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };
const list = (head, items) => items.length ? `${head}\n${items.map(item => `- ${item}`).join('\n')}` : '';

// The task as the words the desk sends when the user lets it go on. Its own chat knows the work; a new one is told what the user had asked.
export function taskText(task, { known = false, said = [] } = {}) {
  const left = (task.steps ?? []).filter(step => ['todo', 'doing'].includes(step.state) && step.kind !== 'review').map(step => flat(step.text));
  return [known ? `이어서 해 줘: ${flat(task.title)}` : flat(task.title), !known && list('처음에 한 말:', [...said].sort((a, b) => a.at - b.at).slice(-SAID).map(item => flat(item.text)).filter(text => text && text !== flat(task.title))),
    list('남은 단계:', left), task.blockedOn?.what && `기다리던 것: ${flat(task.blockedOn.what)}`].filter(Boolean).join('\n\n');
}

export function createFromV1({ store, runners, queue, rules, host, now = Date.now }) {
  // What is open in V1, orchestrator by orchestrator: { key, orchId, title, root, runner?, task?, job? }.
  async function open() {
    const found = [];
    for (const entry of await store.list()) {
      if (entry.archivedAt) continue;
      const ledger = await store.ledger(entry.id), busy = await runners.busy(entry.id), taken = new Set();
      const runnerOf = task => ledger.runners.findLast(item => task.runnerIds.includes(item.id) && item.state !== 'archived' && item.taskId === task.id) ?? ledger.runners.findLast(item => task.runnerIds.includes(item.id) && item.state !== 'archived');
      for (const task of ledger.tasks.filter(item => OPEN.includes(item.status))) {
        const runner = runnerOf(task), now = Boolean(runner) && busy.has(runner.id) && !taken.has(runner.id) && (runner.taskId ?? task.id) === task.id;
        if (now) taken.add(runner.id);
        const root = runner?.root ?? ledger.runners.findLast(item => task.runnerIds.includes(item.id))?.root ?? '';
        found.push({ key: `task:${task.id}`, orchId: entry.id, title: task.title, root, task, said: ledger.words?.[task.id] ?? [], ...(runner && { runner }), working: now });
      }
      // At work on something that is on no task: its answer would reach nobody.
      for (const runner of ledger.runners.filter(item => busy.has(item.id) && !taken.has(item.id))) found.push({ key: `runner:${runner.id}`, orchId: entry.id, title: runner.title, root: runner.root, runner, working: true });
      for (const job of await queue.waiting(entry.id)) {
        const { args = {} } = job.action, task = args.task_id && ledger.tasks.find(item => item.id.startsWith(args.task_id));
        if (task && OPEN.includes(task.status)) continue; // it is the start of a task that comes along itself
        const runner = args.runner && ledger.runners.find(item => item.id.startsWith(args.runner) && item.state !== 'archived');
        found.push({ key: `job:${job.id}`, orchId: entry.id, title: job.note, root: runner?.root ?? args.project ?? '', job, text: String(args.message ?? args.task ?? job.note), ...(runner && { runner }), working: false });
      }
    }
    return found;
  }
  const newRules = known => rules.view().rules.map(rule => rule.text).filter(text => !known.includes(text));

  return {
    // For the window's question before the switch, and the row that offers what is left after it.
    async survey(known = '') {
      const items = await open(), entries = await store.list();
      let questions = 0;
      for (const entry of entries) if (!entry.archivedAt) questions += (await store.ledger(entry.id)).asks.filter(ask => ask.by === 'orchestrator' && ['open', 'queued'].includes(ask.state)).length;
      return { made: entries.length > 0, items: items.map(item => ({ title: flat(item.title, 120), root: item.root, working: item.working, kind: item.job ? 'job' : 'task' })), rules: newRules(known).length, questions };
    },
    // `desk`: where the work goes (desk.js adopt). One item at a time, each written down on the desk before V1 lets go of it: stopped halfway, the next try
    // goes on from there (`key` keeps an item from coming twice).
    async take(desk, { known = '', keepRules }) {
      await host.stopOrchestrators();
      const items = await open(), added = newRules(known);
      if (added.length) await keepRules(added);
      let moved = 0; const failed = [];
      for (const item of items) try {
        const { runner, task, job } = item;
        const to = runner && { projectId: runner.projectId, root: runner.root, chatId: runner.chatId, agent: runner.agent, title: flat(item.title, 60) };
        // Opened before V1 lets go of it: the role is in the chat's own record. A chat that cannot be opened (its folder is gone) starts over as a new one.
        const chat = to && await host.open(to).catch(() => null), root = chat ? '' : await host.root(item.root);
        const working = item.working && Boolean(chat) && host.working(chat);
        await desk.adopt({ key: item.key, working, text: working ? flat(item.title) : item.text ?? taskText(task ?? { title: item.title }, { known: Boolean(chat), said: item.said }), to: chat ? to : root ? { root, fresh: true } : null });
        if (runner && chat) await runners.release(item.orchId, runner.id);
        if (job) await queue.cancel(item.orchId, job.id);
        if (task) {
          await queue.cancelRecheck(item.orchId, task.id);
          await store.mutate(item.orchId, ledger => {
            const mine = ledger.tasks.find(one => one.id === task.id), at = now();
            if (mine) { Object.assign(mine, { status: 'cancelled', closedAt: at, updatedAt: at, summary: '오케스트레이터 V2로 옮겼습니다.' }); delete mine.blockedOn; delete mine.nextRunner; }
            for (const ask of ledger.asks) if ((ask.taskId === task.id || (runner && ask.by === runner.id)) && ['open', 'queued'].includes(ask.state)) Object.assign(ask, { state: 'dismissed', closedAt: at });
          });
          await store.journal(item.orchId, { kind: 'task', task: task.id, title: task.title, status: 'cancelled', by: 'v2' });
        }
        moved++;
      } catch (error) { failed.push(`${flat(item.title, 60)}: ${error?.message ?? error}`); }
      if (failed.length) console.warn(`오케스트레이터 V1에서 옮기지 못한 작업: ${failed.join(' / ')}`);
      if (failed.length && !moved) throw fault('MOVE_FAILED', `V1의 작업을 옮기지 못했습니다. ${failed[0]}`, 500);
      return { moved, failed: failed.length, rules: added.length };
    }
  };
}
