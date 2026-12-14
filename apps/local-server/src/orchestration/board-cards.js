// What is on the user's orchestration board right now, card by card and why (`board_cards`). An agent asked "why is this finished work still there?"
// could not tell: `overview` lists open tasks and live runners, not what the screen draws from them. Nothing is classified again here: the window's own
// functions are imported and run on what the window itself reads (orch/board, orch/topics, orch/inbox), so the answer and the screen cannot disagree.
// Those two files must import nothing but types: the packaged app ships them beside the server (apps/desktop/package.mjs) and Node strips their types.
export const SCREEN_FILES = ['topics.ts', 'space-racks.ts'];
const screen = () => Promise.all(SCREEN_FILES.map(file => import(`../../../web/src/orchestration/${file}`)));

// The answer stays readable as a tool result (overview-fit.js: one far over 30,000 characters is refused by the CLI): long lists are cut, with their count.
const MAX = 30_000, LIMITS = [40, 15, 5, 2];
const short = id => String(id).slice(0, 8);
const clip = value => { const flat = String(value ?? '').replace(/\s+/g, ' ').trim(); return flat.length > 60 ? `${flat.slice(0, 59)}…` : flat; };
const RANK = ['내 차례(결정)', '내 차례(새 결과)', '새 결과', '진행 중', '대기', '끝남'];

function draw([view, racksOf], { board, records, inbox }, limit, want) {
  const known = view.knownRecords(board, records), unread = board.unread ? new Set(board.unread.tasks) : null;
  const base = view.buildTopics(board, known, { asks: view.askedOf(inbox), unread }), turns = view.turnsOf(base, inbox), topics = view.withTurns(base, turns);
  const cut = (list, max = limit) => list.length > max ? [...list.slice(0, max), { more: list.length - max }] : list;
  const taskTitle = new Map(board.tasks.map(task => [task.id, task.title])), topicTitle = new Map(topics.map(topic => [topic.id, topic.title]));
  const out = {};

  // What waits on the user, the same in both views.
  out.turns = cut(turns.map(turn => ({
    kind: turn.t === 'review' ? '새 결과' : turn.approval ? '승인' : '결정',
    ...(turn.task ? { task: short(turn.task.id), title: clip(turn.task.title) } : { id: short(turn.ask ?? turn.approval), ...(turn.runnerId && { runner: short(turn.runnerId) }) }),
    card: turn.topicId ? clip(topicTitle.get(turn.topicId)) : '오케스트레이터의 질문'
  })));

  if (want !== 'list') {
    const { racks, jobs, waiting, ended, retired } = racksOf.buildRacks(board, topics);
    const cell = (item, place) => ({ id: short(item.task.id), title: clip(item.task.title), status: item.task.status, state: item.state, why: item.why, ...(place && { place }) });
    const rack = item => {
      const why = racksOf.unsettledWhy(item), tasks = [
        ...(item.current ? [cell(item.current, '지금')] : []),
        ...item.after.map(task => ({ id: short(task.id), title: clip(task.title), status: task.status, place: '다음(next_runner)' })),
        ...item.items.map(entry => entry.kind === 'cell' ? cell(entry.cell, '지난') : { job: short(entry.job.id), title: clip(entry.job.note ?? entry.task?.title), place: '다음(예약된 메시지)' })];
      return { column: why ? '러너' : '완료', kind: 'runner', id: short(item.id), title: clip(item.runner.title), state: `${item.runner.state}/${item.runner.status}`,
        why: why ?? '쉬는 중이고 확인할 것·예약·열린 작업이 없음', ...(tasks.length && { tasks: cut(tasks, Math.min(limit, 8)) }) };
    };
    const drawn = racks.map(rack);
    out.space = {
      racks: cut([...drawn.filter(item => item.column === '러너'), ...drawn.filter(item => item.column === '완료')]),
      queue: cut([
        ...jobs.map(job => ({ column: '대기열', kind: 'job', id: short(job.id), title: clip(job.note ?? job.tool), state: job.status, why: job.status === 'failed' ? '실행에 실패한 예약' : job.tool === 'runner_start' ? '러너를 새로 시작할 예약' : '보낼 러너가 없는 메시지' })),
        ...waiting.map(item => ({ column: '대기열', kind: 'task', ...cell(item), why: `맡은 러너가 보드에 없음: ${item.why}` }))]),
      ended: cut(ended.map(item => ({ column: '끝난 작업', kind: 'task', ...cell(item), why: `맡은 러너가 보드에 없음: ${item.why}` }))),
      retired: cut(retired.map(runner => short(runner.id)))
    };
  }

  if (want !== 'space') {
    const line = sub => ({ kind: sub.task ? 'task' : 'runner', id: short(sub.task?.id ?? sub.runners[0].id), title: clip(sub.task ? taskTitle.get(sub.task.id) : sub.title),
      state: view.SUB_LABEL[sub.state], why: sub.why, ...(sub.task && sub.runners.length && { runners: sub.runners.map(runner => short(runner.id)) }) });
    const cards = topics.filter(topic => !view.isTidy(topic)).map(topic => {
      const own = topic.id.startsWith('r:') ? 'runner' : topic.id.startsWith('t:') ? 'task' : 'topic';
      const lines = [...topic.subs.filter(sub => sub.state !== 'done'), ...topic.subs.filter(sub => sub.state === 'done')].map(line);
      return { column: '카드', kind: own, id: short(own === 'topic' ? topic.id : topic.id.slice(2)), title: clip(topic.title), state: RANK[topic.rank], why: view.untidyWhy(topic),
        ...(lines.length && { lines: cut(lines, Math.min(limit, 8)) }) };
    });
    out.list = {
      cards: cut(cards),
      folded: cut(view.finishedTopics(topics).map(topic => ({ column: '끝난 작업(접힘)', id: short(topic.id.replace(/^[tr]:/, '')), title: clip(topic.title) }))),
      ...((board.queue.length || board.stops.length) && { above: { queued: board.queue.length, stops: board.stops.map(stop => stop.label) } })
    };
  }
  return out;
}

// `read` answers what the window reads: { board, records, inbox }.
export async function boardCards(read, want) {
  const modules = await screen();
  let out;
  for (const limit of LIMITS) {
    out = draw(modules, read, limit, want);
    if (JSON.stringify(out).length <= MAX) break;
  }
  return { rev: read.board.rev, ...out };
}

export const boardCardsTool = read => ({
  name: 'board_cards', roles: ['orchestrator', 'runner'],
  description: 'What the user\'s orchestration board shows right now, card by card: where each stands, its id, title, state and the condition that put it there ("why"). Made by the screen\'s own functions, so it matches the screen; use it when the user says something is wrong on the board (finished work still there, a card in the wrong state). `space` is the desktop\'s default view (runner racks, 완료, 대기열, 끝난 작업, 종료된 러너), `list` the card list (the phone and the view switch; 끝난 작업 folded), `turns` what waits on the user (내 차례). view: "space", "list" or both (default). Read-only. Not known here: which view the window is on and what the user folded open or put off (나중에 only reorders).',
  inputSchema: { type: 'object', properties: { view: { type: 'string', enum: ['space', 'list'] } }, additionalProperties: false },
  annotations: { readOnlyHint: true },
  run: async (caller, args) => boardCards(await read(caller.orch), args.view)
});
