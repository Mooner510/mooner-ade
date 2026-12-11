// What the user asked an orchestrator and got as words only (docs/ORCHESTRATOR.md, "보고서"): the user reads the board, not the conversation, so an answer that
// made no task, report or question would be seen nowhere. ADE puts it on the board as an ordinary finished task with one text report (the same "결과" as any other):
// the line is the user's question, opened it is the question and the whole answer.
//   Only an answer of ANSWER.min characters or more: a one-line "done" is not worth a line on the board.
//   Only a turn the user started (their own typed message, not a notice or a bus message) that ended well, in which the orchestrator called no tool that
//   makes something of its own on the board (a task, a runner's work, a report, a question, a queued job).
//   host: what the local server lends this module
//     chat(projectId, chatId)       -> the open chat, or undefined
//     member(projectId, chatId)     -> { role, orchId } for a chat of the orchestration mode, else null
//     createTask(orchId, args, options)   (ledger.js upsert)
//     reports                       reports.js: `auto`
import { digestEvents } from '../orchestrator.js';
import { isArtifactWrite } from './artifacts.js';

export const ANSWER = { min: 120, title: 80, question: 600, summary: 200 };
// What puts something of the orchestrator's making on the board already: a turn that called one of these needs no line of its own.
const MAKES = /^mcp__orchestrator__(task_upsert|runner_start|runner_send|runner_amend|report_publish|ask_user|rule_propose|chat_adopt|project_request|queue_add|queue_merge)$/;
const flat = (value, max) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };
const quote = text => text.trim().split('\n').map(line => `> ${line}`).join('\n');

// The user's message that started the last turn and the tools the orchestrator called since, or null when that turn is not one of the user's.
export function lastTurn(events) {
  let at = -1;
  events.forEach((event, index) => { if (event.kind === 'user' && typeof event.text === 'string' && event.text.trim()) at = index; });
  if (at < 0) return null;
  const user = events[at];
  if (user.by || user.text.startsWith('[ADE') || user.text.trim().startsWith('/')) return null;
  const tools = new Set();
  let page = false;
  for (const event of events.slice(at + 1)) if (event.kind === 'message' && event.role === 'assistant' && !event.parentToolUseId) for (const block of event.blocks ?? []) if (block?.type === 'tool_use') { tools.add(block.name); if (isArtifactWrite(block.name, block.input)) page = true; }
  // A page it published or opened goes on a task by itself (artifacts.js): that is its line on the board.
  return { user, tools, page };
}

export function createAutopost({ host }) {
  const posted = new Set(); // user message ids (chat + seq) already put on the board
  return {
    // Every chat event passes here; only the orchestrator's own turn ending is looked at.
    onChatEvent(projectId, chatId, event) {
      if (event?.kind !== 'result' || event.status !== 'success') return;
      const member = host.member(projectId, chatId);
      if (member?.role !== 'orchestrator') return;
      void (async () => {
        const events = host.chat(projectId, chatId)?.storedEvents?.() ?? [], turn = lastTurn(events);
        if (!turn || turn.page || [...turn.tools].some(name => MAKES.test(name))) return;
        const answer = digestEvents(events).lastAnswer;
        if (!answer || answer.at < (turn.user.at ?? 0) || answer.text.trim().length < ANSWER.min) return;
        const id = `${chatId}\0${turn.user.seq ?? turn.user.at}`;
        if (posted.has(id)) return;
        posted.add(id);
        const asked = turn.user.text.trim(), title = flat(asked, ANSWER.title);
        const { task } = await host.createTask(member.orchId, { title, status: 'done', summary: flat(answer.text.split('\n').find(line => line.trim()) ?? '', ANSWER.summary) }, { quiet: true });
        await host.reports.auto(member.orchId, { taskId: task, title, by: { kind: 'orchestrator' }, text: `${quote(flat(asked, ANSWER.question))}\n\n${answer.text.trim()}` });
      })().catch(() => {});
    }
  };
}
