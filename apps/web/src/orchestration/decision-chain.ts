// What the user decided in a piece of work, as one line of decisions (the 진행판, chosen by the user as "조합": ADE draws the frame from the ledger, the
// orchestrator only marks what an answer settled and the pictures of what was chosen). Seen: after twenty answered cards the user had nowhere to see their own
// decisions and asked twice for a page that strings them together ("진행중도 결과도 내 결정도 없다").
//   - A card the user answered is theirs word for word (the ledger's ask: question, answer, when).
//   - decision_log { settles, picked } (ledger.js decide) puts on that card what the answer fixed and the report blocks of what was chosen: a decision.
//   - An answer that settled nothing (it sent the work back for another round) is no decision: it is folded under the decision it led to.
//   - Answers after the last decision are not judged yet: shown as the user's words, plainly.
import type { Board, BoardAsk } from './store';

export type Said = { key: string; at: number; question: string; said: string[] };
export type ChainNode = Said & {
  // What the answer fixed, in the orchestrator's one line; absent for an answer nobody settled yet.
  decided?: string;
  // The report blocks that show what was chosen (only the chosen ones).
  picked?: { report: string; blocks: number[] };
  // The answers before it that settled nothing, oldest first.
  before: Said[];
};

const isQuestion = (ask: BoardAsk) => (ask.kind ?? 'question') === 'question';
const words = (ask: BoardAsk) => (ask.answer ?? []).map(line => line.trim()).filter(Boolean);

// The decisions of the tasks named, oldest first.
export function chainOf(asks: readonly BoardAsk[] | undefined, taskIds: ReadonlySet<string>): ChainNode[] {
  const mine = (asks ?? []).filter(ask => isQuestion(ask) && ask.state === 'answered' && words(ask).length > 0 && taskIds.has(ask.taskId ?? ask.about ?? ''))
    .sort((a, b) => (a.closedAt ?? a.at) - (b.closedAt ?? b.at));
  const out: ChainNode[] = [];
  let before: Said[] = [];
  for (const ask of mine) {
    const said: Said = { key: ask.id, at: ask.closedAt ?? ask.at, question: ask.question, said: words(ask) };
    if (!ask.settled) { before.push(said); continue; }
    out.push({ ...said, decided: ask.settled.text, ...(ask.settled.picked && { picked: ask.settled.picked }), before });
    before = [];
  }
  for (const said of before) out.push({ ...said, before: [] });
  return out;
}

export const decidedCount = (chain: readonly ChainNode[]) => chain.filter(node => node.decided).length;
export const taskIdsOf = (topic: { subs: { task?: { id: string } }[] }) => new Set(topic.subs.flatMap(sub => sub.task ? [sub.task.id] : []));
export const askTitle = (board: Pick<Board, 'asks'>, id: string | undefined) => id ? board.asks?.find(ask => ask.id === id)?.question : undefined;
