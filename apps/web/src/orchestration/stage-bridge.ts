// What the orchestration screen sends a plugin's stage (plugin API v5 `ui.orchestration`, docs/PLUGINS.md "오케스트레이션 화면"), made here as plain data so
// it is tested on its own. The stage draws; ADE decides. Its words and states are the canvas's (space-racks.ts buildRacks): who works on what, what waits on the
// user, what is new, so the stage, the canvas and the list never disagree. The stage gets no ids it could use against the server, only what it draws and the ids
// it sends back to ask ADE to focus or open something (a runner's, a task's).
import { modelFamily } from '../chat-model';
import type { HudExchange, HudView } from './hud';
import { buildRacks, type RackModel } from './space-racks';
import type { UnitState } from './space-layout';
import type { Board, Orchestrator } from './store';
import type { Topic, Turn } from './topics';

export const STAGE_BRIDGE = 1;
export type StageState = UnitState | 'idle';
export type StageRunner = {
  id: string; name: string; agent: string; family: string | null; model: string | null; state: StageState; parked: boolean;
  // The piece of work it holds now (its task), how far its steps are, what it does this moment, what it asks the user.
  task: { id: string; title: string } | null; steps: { done: number; total: number } | null; line: string; ask: string; cost: number; topic: string | null;
};
export type StageAsk = { key: string; text: string; topic: string | null };
export type StageBoard = {
  orchestrator: { id: string; name: string; agent: string; family: string | null; model: string | null; status: string };
  runners: StageRunner[];
  // What waits on the user that no runner holds (a question of the orchestrator's, a project request, a chat to adopt, a rule).
  asks: StageAsk[];
  counts: { running: number; need: number; queued: number; max: number };
  cost: number;
};
export type StageStream = { key: string; mine: string; answer: string; done: boolean; phase: HudView['phase']; opacity: number; where: string } | null;
export type StageEvent = { kind: 'assign' | 'result' | 'leave'; runner: string; task?: string; title?: string };

const short = (text: string | undefined, max: number) => { const line = (text ?? '').replace(/\s+/g, ' ').trim(); return line.length > max ? `${line.slice(0, max - 1)}…` : line; };

function runnerState(rack: RackModel): StageState {
  if (rack.mark) return rack.mark;
  return rack.current?.state ?? 'idle';
}

export function stageBoard(orch: Pick<Orchestrator, 'id' | 'title' | 'agent' | 'model' | 'status'>, board: Board, topics: readonly Topic[], turns: readonly Turn[], max: number): StageBoard {
  const flow = buildRacks(board, topics);
  const askText = (id?: string) => (id && board.asks?.find(ask => ask.id === id)?.question) || '';
  const runners = flow.racks.map(rack => {
    const { runner } = rack, task = rack.current?.task;
    const ask = turns.find(turn => turn.t === 'ask' && turn.runnerId === runner.id);
    const steps = task?.steps.length ? { done: task.steps.filter(step => step.state === 'done' || step.state === 'skipped').length, total: task.steps.length } : null;
    return {
      id: runner.id, name: short(runner.title, 40), agent: runner.agent, family: modelFamily(runner.model) ?? null, model: runner.model, state: runnerState(rack), parked: runner.state === 'parked',
      task: task ? { id: task.id, title: short(task.title, 60) } : null, steps, line: short(rack.line ?? runner.liveLine ?? runner.lastLine, 120),
      ask: short(ask ? askText(ask.ask) || (ask.approval ? '실행 허용을 기다려요' : '') : runner.asked, 120), cost: runner.costUsd, topic: rack.current?.topic?.id ?? null
    } satisfies StageRunner;
  });
  const asks = turns.filter(turn => turn.t === 'ask' && !turn.runnerId && !turn.later).map(turn => ({ key: turn.key, text: short(askText(turn.ask), 120), topic: turn.topicId }));
  return {
    orchestrator: { id: orch.id, name: short(orch.title, 40), agent: orch.agent, family: modelFamily(orch.model) ?? null, model: orch.model ?? null, status: orch.status ?? 'idle' },
    runners, asks,
    counts: { running: runners.filter(item => item.state === 'run').length, need: runners.filter(item => item.state === 'need').length + asks.length, queued: board.queue.filter(job => job.status === 'waiting').length, max },
    cost: board.totals.costUsd
  };
}

export function stageStream(item: HudExchange | null, view: HudView, where: string): StageStream {
  if (!item || view.phase === 'gone' || (!item.mine && !item.answer)) return null;
  return { key: item.key, mine: short(item.mine, 300), answer: item.answer.slice(0, 4000), done: item.done, phase: view.phase, opacity: Math.round(view.opacity * 100) / 100, where };
}

// What happened between two boards, for the stage to show as motion: a runner took a piece of work, handed a result back, or left (it ended and is gone).
// None for the first board seen (what was there already is not news).
export function stageEvents(before: StageBoard | null, after: StageBoard): StageEvent[] {
  if (!before) return [];
  const was = new Map(before.runners.map(runner => [runner.id, runner])), events: StageEvent[] = [];
  for (const runner of after.runners) {
    const old = was.get(runner.id);
    if (runner.task && runner.task.id !== old?.task?.id) events.push({ kind: 'assign', runner: runner.id, task: runner.task.id, title: runner.task.title });
    else if (old && old.state !== 'fresh' && old.state !== 'done' && (runner.state === 'fresh' || runner.state === 'done') && runner.task) events.push({ kind: 'result', runner: runner.id, task: runner.task.id, title: runner.task.title });
  }
  const now = new Set(after.runners.map(runner => runner.id));
  for (const runner of before.runners) if (!now.has(runner.id)) events.push({ kind: 'leave', runner: runner.id });
  return events;
}

// A message from the stage, checked before anything happens: only these shapes, ids that name something on the board.
export type StageMessage = { type: 'boot' } | { type: 'activity' } | { type: 'ready'; bridge: number } | { type: 'focus' | 'open'; kind: 'runner' | 'task' | 'orchestrator' | 'conversation'; id?: string };
const KINDS = new Set(['runner', 'task', 'orchestrator', 'conversation']);
export function parseStageMessage(data: unknown): StageMessage | null {
  if (!data || typeof data !== 'object') return null;
  const value = data as Record<string, unknown>;
  if (value.ade !== 1 || value.stage !== 1 || typeof value.type !== 'string') return null;
  if (value.type === 'boot') return { type: 'boot' };
  if (value.type === 'activity') return { type: 'activity' };
  if (value.type === 'ready') return typeof value.bridge === 'number' ? { type: 'ready', bridge: value.bridge } : null;
  if ((value.type === 'focus' || value.type === 'open') && typeof value.kind === 'string' && KINDS.has(value.kind)) {
    if (value.id !== undefined && (typeof value.id !== 'string' || value.id.length > 120)) return null;
    return { type: value.type, kind: value.kind as 'runner', ...(typeof value.id === 'string' && { id: value.id }) };
  }
  return null;
}
