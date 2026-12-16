// Which of the user's words go to which work (docs/ORCHESTRATOR.md). A runner is quoted what the user typed as the user's own words, and a quote carries
// permission (chat-prompt.js busPrompt rule 1), so it holds only what is about that runner's work. ADE decides it from its own records, never from an agent's text:
// - a turn of the orchestrator's chat in which it acts on a task (starts or messages a runner on it, changes or notes it) gives that task the user's words of the turn;
// - a message that names its work (「…」 결과(작업 id), or the answer to a card about a task) belongs to that work; it goes to another task acted on in the turn only
//   when that one is new in it, of the same 대주제, or on the same runner;
// - a card's answer comes with what the user had typed when the question was asked; words that went to no work because the orchestrator asked back go on
//   with the reply.
// Kept on the ledger (`ledger.words`, by task id, or by runner id for a runner on no task), so they outlive the chat's memory of its events.
import { answerText } from './inbox.js';

export const WORDS = { kept: 12, quoted: 6, back: 3 };
const NAMED = /「[^」]*」\s*결과\(작업 ([0-9a-f]{8})\)/;
const same = (a, b) => a.at === b.at && a.text === b.text;
const plain = ({ at, text, cut }) => ({ at, text, ...(cut && { cut }) });
const newest = list => list.reduce((out, item) => (out.some(found => same(found, item)) ? out : [...out, item]), []).sort((a, b) => b.at - a.at);
const placed = (ledger, message) => Object.values(ledger.words ?? {}).some(list => list.some(item => same(item, message)));

// What a message names: the task, and the card it answers.
function named(ledger, text) {
  const short = NAMED.exec(text)?.[1], task = short && ledger.tasks.find(item => item.id.startsWith(short));
  if (task) return { of: task.id };
  const ask = (ledger.asks ?? []).find(item => item.by === 'orchestrator' && item.state === 'answered' && answerText(item).trim() === text);
  return ask ? { of: ask.taskId ?? ask.about, ask } : {};
}

// The words turn `index` carries (turns newest first), each with `of` (the task it names) and `turn` (when that turn began).
function carried(ledger, turns, index) {
  const turn = turns[index];
  if (!turn?.said.length) return [];
  const out = [], add = (message, of) => out.push({ ...message, turn: turn.at, ...(of && { of }) });
  let opened;
  for (const message of turn.said) {
    const { of, ask } = named(ledger, message.text);
    add(message, of); opened ??= of;
    // The first turn that began before the question was asked is the one that asked it.
    if (ask) for (const before of turns.find(item => item.at <= ask.at && item !== turn)?.said ?? []) add(before, of);
  }
  let back = 0;
  for (const before of turns.slice(index + 1)) {
    if (!before.said.length) continue; // a turn ADE opened (a runner's report) does not end the exchange
    if (back++ >= WORDS.back || !before.asked || before.said.some(message => placed(ledger, message))) break;
    for (const message of before.said) add(message, named(ledger, message.text).of ?? opened);
  }
  return out;
}

// Whether a message that names a task may go to `key` (a task id, or a runner id) as well.
function related(ledger, message, key) {
  if (!message.of || message.of === key) return true;
  const task = ledger.tasks.find(item => item.id === key), other = ledger.tasks.find(item => item.id === message.of);
  if (!task) return Boolean(other?.runnerIds.includes(key));
  return task.createdAt >= message.turn || Boolean(other && ((task.topicId && task.topicId === other.topicId) || task.runnerIds.some(id => other.runnerIds.includes(id))));
}

// `chat(orchId)`: the orchestrator's chat.
export function createWords({ store, chat }) {
  const turnsOf = async orchId => (await chat(orchId).catch(() => null))?.userTurns?.() ?? [];
  return {
    // What the turn running now carries. Taken when the orchestrator acts, also for a job that runs later (queue.js keeps it with the job).
    async now(orchId) {
      const turns = await turnsOf(orchId);
      return carried(await store.ledger(orchId), turns, 0);
    },
    // The words `said` (from `now`) go to these tasks (runner ids for runners on no task).
    async bind(orchId, keys, said) {
      const ids = [...new Set(keys)].filter(Boolean);
      if (!said?.length || !ids.length) return;
      await store.mutate(orchId, ledger => {
        ledger.words ??= {};
        for (const id of new Set([...ids, ...said.map(message => message.of).filter(Boolean)])) {
          const add = said.filter(message => related(ledger, message, id)).map(plain);
          if (add.length) ledger.words[id] = newest([...add, ...(ledger.words[id] ?? [])]).slice(0, WORDS.kept).reverse();
        }
      });
    },
    // The user's words about these tasks, newest first. `live`: with what the running turn would give them (a message the orchestrator sends by itself).
    async of(orchId, keys, { live = false } = {}) {
      const ledger = await store.ledger(orchId), turns = await turnsOf(orchId), ids = new Set(keys.filter(Boolean));
      const found = [...ids].flatMap(id => ledger.words?.[id] ?? []);
      // A message that names one of these works counts also when the orchestrator did nothing on the task in its turn.
      turns.forEach((_, index) => found.push(...carried(ledger, turns, index).filter(message => ids.has(message.of))));
      if (live) found.push(...carried(ledger, turns, 0).filter(message => [...ids].some(id => related(ledger, message, id))));
      return newest(found.map(plain)).slice(0, WORDS.quoted);
    }
  };
}
