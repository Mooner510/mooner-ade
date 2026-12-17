// What waits on the user (docs/ORCHESTRATOR.md, "확인 필요"): the approvals and tool questions of an orchestrator's runners, and the questions an
// orchestrator or a runner asks with ask_user. The window shows them as short cards in one place, so the user never has to open a runner's chat.
//   An approval stays the chat's own (chat.js): it is only gathered here, and the window answers it with `chat/approve`, as a chat pane does.
//   A question (ask_user) is a line in the ledger. The tool returns at once; the user's answer reaches the chat that asked as the user's own
//   message, so it counts as their word there. A question the user closes is told to that chat as ADE's notice instead.
//   A question that finds the cards full (ASKS.open, ASKS.perChat) is not refused: it waits in a line (state 'queued', in ledger order) and becomes a
//   card by itself when a place frees up (an answer, a close, a retired runner). The asker is told its place; the user sees how many wait.
//   More kinds of line share the list (`kind`): 'rule', an orchestrator's proposal to change the user's standing rules (rules.js; the user applies or refuses it,
//   and applying it is what changes the rules), 'project', an orchestrator's request to use a project that is not its own (access.js; the
//   user allows or refuses, and allowing adds the project), and 'notice' (no longer made: what ADE sees of a runner's files goes to the orchestrator alone, claims.js; one an older ledger holds is not listed).
//   A task that waits for the user (`blocked_on` user_decision or user_action, ledger.js) has one card of its own, made by ADE (blockCard) in the orchestrator's
//   name, so the answer reaches the orchestrator like any other and it goes on from there: a question with free text or choices, or an 'action' card
//   whose only answer is "done". The card goes when the task's wait ends otherwise (withdraw).
//   host: what the local server lends this module
//     chat(projectId, chatId)          -> an open chat session or undefined
//     orchestratorChat(orchId)         -> the orchestrator's own chat session (opened when needed)
//     runnerChat(orchId, runnerId)     -> a runner's chat session (a parked one is continued), or null when it is retired or gone
//     member(projectId, chatId)        -> { role: 'orchestrator' | 'runner', orchId } for a chat of the orchestration mode, else null
//     changed(events?)                 tells the windows; `events` are what a window may notify about
//     openChats()                      -> [{ projectId, root, chat }] the ordinary projects' open chats (chats_list, chat_adopt)
//     adopt(orchId, ask)               the user allowed taking a chat over (routes.js orch/promote)
//     grant(orchId, project)           the user allowed a requested project: it joins the orchestrator's projects (access.js)
//     rules                            the standing rules (rules.js): check(spec, true), change(spec, who), get(id)
//     settled(orchId, ask)             a card of a task's wait (`taskId`) was answered or closed: the task goes on (blocked.js)
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fault } from '../files.js';
import { pick } from './ledger.js';
import { digestEvents } from '../orchestrator.js';
import { defineTool } from './tools.js';
import { noticeHead } from './wake.js';
import { RICH, cardGap, line, optionalLine, links as richLinks, facts as richFacts, evidence as richEvidence } from './rich.js';

// ask_user `task` for a question that is about no work.
export const NO_TASK = 'none';
export const ASKS = { open: 20, perChat: 5, queued: 50, queuedPerChat: 10, kept: 100, options: 6, notices: 12, files: 12 };
const NOW = Number.MAX_SAFE_INTEGER; // chat.replay(since): nothing of the conversation, only what is pending
const BUSY = ['working', 'attention'];
const flat = (value, max) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };
const str = (value, name, max) => { if (typeof value !== 'string' || !value.trim() || value.length > max) throw fault('INVALID_INPUT', `"${name}" must be text of 1 to ${max} characters.`); return value.trim(); };
const TAG = /\s*[(（](?:권장|추천|recommended)[)）]/i;
// chat_adopt's title and reason must be the orchestrator's own words: one that only repeats the chat's title or its last request says nothing about why.
const bare = text => String(text ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
export function adoptEcho({ title, reason }, said) {
  const theirs = said.map(bare).filter(text => text.length >= 12);
  const echoes = text => { const mine = bare(text); return mine.length > 0 && theirs.some(other => mine === other || (mine.length >= 12 && other.includes(mine)) || mine.includes(other)); };
  if (echoes(title)) return '"title" repeats the chat\'s own words. Write what the user would agree to, as a short noun phrase in their language (e.g. "진행 중인 채팅을 러너로 넘겨받기"), not the chat\'s request.';
  if (echoes(reason)) return '"reason" repeats the chat\'s own words. Say in a sentence why you want this chat (e.g. it already works on what the user asked you, so a new runner would do it twice), in the user\'s language.';
  return '';
}
const quote = text => text.split('\n').map(line => `> ${line}`).join('\n');

// What the chat that asked reads. An answer is the user's own message: the question quoted, then what they chose or typed.
const ruleLine = ask => ask.op === 'add' ? `add "${ask.text}"` : ask.op === 'edit' ? `change rule ${ask.rule} to "${ask.text}"` : `remove rule ${ask.rule}`;
export const answerText = ask => ask.kind === 'action' ? `${quote(flat(`The task "${ask.taskTitle}" waited for you to do this: ${ask.question}`, 600))}\n\n${ask.answer?.[0] === 'done' || !ask.answer?.length ? 'Done. I did it: go on with the task.' : `I did not simply do it. Instead: ${ask.answer.join(', ')}`}`
  : `${quote(flat(ask.kind === 'rule' ? `May I change your standing rules (${ruleLine(ask)})? ${ask.question}` : ask.kind === 'project' ? `May I use the project ${ask.project}? ${ask.question}` : ask.kind === 'chat' ? `May I take over the chat "${ask.title}" (${ask.project})? ${ask.question}${ask.summary ? `. ${ask.summary}` : ''}` : ask.question, 600))}\n\n${ask.answer.join(', ')}`;
export const dismissText = (tag, ask) => [noticeHead(tag), `- The user closed your question "${flat(ask.question, 300).replaceAll('"', "'")}" without answering.`,
  'Go on with what does not depend on it. Where a safe default exists, take it and say which one you took; otherwise leave that part undone and report it. Do not ask the same question again.'].join('\n');

export function options(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length < 2 || value.length > ASKS.options) throw fault('INVALID_INPUT', `"options" must list 2 to ${ASKS.options} choices (or be left out for a free answer).`);
  const list = value.map(item => {
    const option = typeof item === 'string' ? { label: item } : item && typeof item === 'object' ? item : {};
    if (option.description !== undefined && (typeof option.description !== 'string' || option.description.length > 200)) throw fault('INVALID_INPUT', 'An option\'s "description" must be text of up to 200 characters.');
    if (option.recommended !== undefined && typeof option.recommended !== 'boolean') throw fault('INVALID_INPUT', 'An option\'s "recommended" must be true or false.');
    return { label: str(option.label, 'label', 80), ...(option.description?.trim() && { description: option.description.trim() }), ...(option.recommended === true && { recommended: true }) };
  });
  if (new Set(list.map(item => item.label)).size !== list.length) throw fault('INVALID_INPUT', 'Two options have the same label.');
  // A recommendation written into the words ("병합 (권장)") instead of the flag is the same recommendation (27 of 55 real cards did that): the card marks it with
  // its own badge, so the flag is set and the words are taken out of the text.
  if (!list.some(item => item.recommended)) {
    const marked = list.filter(item => TAG.test(item.label) || TAG.test(item.description ?? ''));
    if (marked.length === 1) { const [item] = marked, label = item.label.replace(TAG, '').trim(), description = item.description?.replace(TAG, '').trim(); Object.assign(item, { label: label || item.label, recommended: true }); if (description) item.description = description; else delete item.description; }
  }
  return list;
}

// How long the user's word to the orchestrator about a task counts as work in progress when the orchestrator never answers (its turn never ends or never comes).
export const FOLLOW_MS = 20 * 60_000;

export function createInbox({ store, host, now = Date.now, newId = randomUUID }) {
  // When the orchestrator's last turn ended (this process): what the user said to it before that was taken up by that turn. Unknown after a start: the start counts.
  const began = now(), turnEnded = new Map();
  const open = ledger => ledger.asks.filter(ask => ask.state === 'open' && ask.kind !== 'notice');
  // The line: questions that wait for a place among the cards (an older ledger has none).
  const lined = ledger => ledger.asks.filter(ask => ask.state === 'queued');
  // What someone waits for an answer to (a notice is only read).
  const asked = ledger => open(ledger).filter(ask => ask.kind !== 'notice');
  // The approvals of the runners that hold a session, oldest first.
  function approvals(ledger) {
    const list = [];
    for (const runner of ledger.runners) {
      if (runner.state !== 'live') continue;
      const chat = host.chat(runner.projectId, runner.chatId);
      if (!chat) continue;
      const replay = chat.replay(NOW), state = replay.state ?? {};
      for (const approval of replay.approvals ?? []) list.push({ runner: { id: runner.id, title: runner.title, agent: runner.agent, projectId: runner.projectId, chatId: runner.chatId, root: runner.root, ...(runner.taskId && { taskId: runner.taskId }), ...(runner.topicId && { topicId: runner.topicId }), cwd: state.worktreeInfo?.path || state.cwd || runner.cwd },
        permissionMode: state.permissionMode ?? '', modes: state.capabilities?.permissionModes ?? [], approval });
    }
    return list;
  }
  const asker = (ledger, ask) => { const runner = ask.by === 'orchestrator' ? null : ledger.runners.find(item => item.id === ask.by); return ask.by === 'orchestrator' ? { kind: 'orchestrator' } : { kind: 'runner', id: ask.by, title: runner?.title ?? '', agent: runner?.agent ?? 'claude', root: runner?.root ?? '' }; };
  // Where a card belongs on the board: the task it is about (a task's wait names it, a runner's question is about the runner's task) and that task's topic, so the
  // screen puts the card inside the topic's card. An orchestrator's own question about nothing in particular has neither.
  const placeOf = (ledger, ask) => {
    const runner = ask.by === 'orchestrator' ? null : ledger.runners.find(item => item.id === ask.by), taskId = ask.taskId ?? ask.about ?? runner?.taskId, task = taskId ? ledger.tasks.find(item => item.id === taskId) : null;
    const topicId = task?.topicId ?? runner?.topicId ?? (task ? ledger.runners.find(item => item.taskId === task.id && item.topicId)?.topicId : undefined);
    return { ...(task && { taskId: task.id }), ...(topicId && { topicId }) };
  };
  const shown = (ledger, ask) => ({ id: ask.id, kind: ask.kind ?? 'question', from: asker(ledger, ask), question: ask.question, ...(ask.taskTitle && { task: ask.taskTitle }), ...placeOf(ledger, ask), ...(ask.project && { project: ask.project }), ...(ask.kind === 'chat' && { chat: { title: ask.title, agent: ask.agent, status: ask.status, ...(ask.lastRequest && { lastRequest: ask.lastRequest }) } }), ...(ask.kind === 'rule' && { rule: { op: ask.op, id: ask.rule ?? '', text: ask.text ?? '', before: host.rules?.get(ask.rule)?.text ?? '' } }), ...(ask.notice && { notice: ask.notice }), ...(ask.detail && { detail: ask.detail }), ...(ask.summary && { summary: ask.summary }), ...(ask.links?.length && { links: ask.links }), ...(ask.facts?.length && { facts: ask.facts }), ...(ask.evidence && { evidence: ask.evidence }), ...(ask.steps?.length && { steps: ask.steps }), ...(ask.then?.length && { then: ask.then }), ...(ask.note && { note: ask.note }), options: ask.options ?? [], multiple: ask.multiple === true, at: ask.at });
  // Whether another question of `by` may be a card now.
  const room = (ledger, by) => { const waiting = asked(ledger); return waiting.length < ASKS.open && waiting.filter(item => item.by === by).length < ASKS.perChat; };
  // Places that freed up go to the questions in line, oldest first; one whose chat is at its own limit lets the next pass it. Returns the new cards.
  function promote(ledger) {
    const cards = [];
    for (const ask of lined(ledger)) {
      if (asked(ledger).length >= ASKS.open) break;
      if (!room(ledger, ask.by)) continue;
      Object.assign(ask, { state: 'open', queuedAt: ask.at, at: now() });
      cards.push({ ...ask });
    }
    return cards;
  }
  // What the user and the windows learn of a question that became a card (the same notification as for one that came straight in).
  async function promoted(orchId, entry, cards) {
    if (!cards.length) return;
    const ledger = await store.ledger(orchId);
    for (const ask of cards) await store.journal(orchId, { kind: 'ask_promoted', ask: ask.id, by: ask.by, question: flat(ask.question, 300) });
    host.changed(cards.map(ask => { const runner = ask.by === 'orchestrator' ? '' : ledger.runners.find(item => item.id === ask.by)?.title ?? ''; return { kind: 'needs', orchId, title: entry?.title ?? '', reason: 'question', ...(runner && { runner }), detail: flat(ask.question, 160) }; }));
  }
  const patch = (orchId, askId, change) => store.mutate(orchId, ledger => { const ask = ledger.asks.find(item => item.id === askId); if (ask) Object.assign(ask, change); return ask ?? null; });

  // An answer or a closed question goes to the chat that asked. A chat in a turn that takes no message keeps it until that turn ends (onChatEvent).
  async function deliver(orchId, ask) {
    if (ask.kind === 'notice') { await patch(orchId, ask.id, { delivered: true }); return true; } // nobody asked: closing it is all there is
    const chat = ask.by === 'orchestrator' ? await host.orchestratorChat(orchId) : await host.runnerChat(orchId, ask.by);
    if (!chat) { await patch(orchId, ask.id, { delivered: true }); return true; } // the runner is retired: nobody waits for it
    const state = chat.state(), busy = BUSY.includes(state.status);
    if (busy && state.capabilities?.steer === false) return false;
    if (ask.state === 'answered') await chat.send(answerText(ask), [], busy ? { steer: true } : {});
    else await chat.send(dismissText(chat.busTag(), ask), [], { by: 'ade', ...(busy && { steer: true }) });
    await patch(orchId, ask.id, { delivered: true });
    return true;
  }
  async function settle(orchId, askId, change) {
    let cards = [];
    const ask = await store.mutate(orchId, ledger => {
      const found = ledger.asks.find(item => item.id === askId);
      if (!found) throw fault('NOT_FOUND', '질문을 찾을 수 없습니다.', 404);
      if (found.state === 'queued') throw fault('NOT_FOUND', '아직 대기 중인 질문입니다. 카드가 되면 답할 수 있습니다.', 404);
      if (found.state !== 'open') throw fault('NOT_FOUND', '이미 처리된 질문입니다.', 404);
      Object.assign(found, change, { closedAt: now(), delivered: false });
      // What is settled is kept for a while (the board shows what was decided); the oldest go first. A question in line is not settled yet.
      const closed = ledger.asks.filter(item => item.state !== 'open' && item.state !== 'queued');
      if (closed.length > ASKS.kept) { const drop = new Set(closed.slice(0, closed.length - ASKS.kept).map(item => item.id)); ledger.asks = ledger.asks.filter(item => !drop.has(item.id) || item.id === askId); }
      cards = promote(ledger);
      return { ...found };
    });
    await store.journal(orchId, { kind: 'ask_closed', ask: ask.id, by: ask.by, state: ask.state, question: flat(ask.question, 300), ...(ask.answer && { answer: ask.answer.map(item => flat(item, 300)) }) });
    await promoted(orchId, await store.get(orchId), cards);
    host.changed();
    // The card is gone for the user whatever happens next: a delivery that fails now is tried again when the chat's turn ends.
    await deliver(orchId, ask).catch(() => false);
    if (ask.taskId) await Promise.resolve(host.settled?.(orchId, ask)).catch(() => {});
    // An answer to the orchestrator's own question about a task is work for the orchestrator, the task's or not: the task is in progress until that turn ends.
    if (ask.by === 'orchestrator' && ask.kind !== 'notice') { const task = ask.taskId ?? ask.about; if (task) await api.follow(orchId, task).catch(() => {}); }
    return {};
  }

  const api = {
    // The user said something to the orchestrator about a task (an answer to its question, a word about its result): the task is in progress until the
    // orchestrator's turn that takes it up ends. Only what the ledger knows is marked; a task that is gone is not an error.
    async follow(orchId, taskId) {
      const marked = await store.mutate(orchId, ledger => { const task = ledger.tasks.find(item => item.id === taskId); if (!task) return false; task.followUp = now(); return true; });
      if (marked) host.changed();
      return { marked };
    },
    // The ids of the tasks the orchestrator still has to take up what the user said about: it is working now, or has not ended a turn since.
    async following(orchId, tasks) {
      const marked = tasks.filter(task => task.followUp && now() - task.followUp < FOLLOW_MS);
      if (!marked.length) return new Set();
      // Only a word said after the orchestrator's last finished turn counts, working or not: a later turn about something else did not come for it (that turn took it up already).
      const ended = turnEnded.get(orchId) ?? began;
      return new Set(marked.filter(task => ended < task.followUp).map(task => task.id));
    },
    // When the orchestrator last ended a turn (this process; the start counts after a restart): an open task that has been quiet since before then was left
    // as it is by the orchestrator itself (blocked.js watch).
    turnEndedAt: orchId => turnEnded.get(orchId) ?? began,
    // How many cards wait: the number on the list and on the mode switch.
    async count(orchId) { const ledger = await store.ledger(orchId); return open(ledger).length + approvals(ledger).length; },
    async list(orchId) {
      const ledger = await store.ledger(orchId);
      return { id: orchId, rev: ledger.rev, approvals: approvals(ledger), asks: open(ledger).map(ask => shown(ledger, ask)), queued: lined(ledger).length };
    },
    // The questions that are open, as an orchestrator's overview names them: its own, and by runner.
    async waiting(orchId) {
      // The line counts as waiting too: its asker is as much without an answer as one with a card (the orchestrator must not decide for the user). Open ones are read last, so they show first.
      const ledger = await store.ledger(orchId), asks = [...lined(ledger), ...asked(ledger)];
      return { own: asks.filter(ask => ask.by === 'orchestrator').map(ask => ({ ask: ask.id, question: flat(ask.question, 200) })), byRunner: new Map(asks.filter(ask => ask.by !== 'orchestrator').map(ask => [ask.by, flat(ask.question, 200)])) };
    },
    // ask_user. `caller`: the chat as the server knows it (index.js reads the role from the chat's own record).
    async ask(caller, args) {
      const entry = await store.get(caller.orch);
      if (!entry || entry.archivedAt) throw fault('NOT_FOUND', 'This orchestrator no longer exists.', 404);
      const question = line(args.question, 'question', RICH.title, '"summary" (one line), "detail" and "links"'), choices = options(args.options), summary = optionalLine(args.summary, 'summary', RICH.summary, '"detail"'), more = { links: richLinks(args.links), facts: richFacts(args.facts), evidence: richEvidence(args.evidence) };
      // The work a decision is about: named, else the task of a report or a task it links to. The card then sits in that work's card, not apart from it.
      const ledgerNow = await store.ledger(caller.orch), reportTask = id => (ledgerNow.reports ?? []).find(item => item.id === id || (id.length >= 4 && item.id.startsWith(id)))?.taskId;
      // `task: "none"` is the orchestrator's own word that the question is about no work (a card of the board's own, not a task's).
      const none = args.task === NO_TASK, named = args.task !== undefined && !none ? pick(ledgerNow.tasks, args.task, 'task').id : undefined;
      const about = named ?? (none ? undefined : more.links.map(item => item.task ? pick(ledgerNow.tasks, item.task, 'task').id : item.report ? reportTask(item.report) : undefined).find(Boolean) ?? (more.evidence ? reportTask(more.evidence.report) : undefined));
      // An orchestrator that left the work out was left to guess where the card goes: ADE saw 3 in 4 such questions (a pull request to merge, a result to check)
      // float apart from the card of the work they are about. With tasks on the board it must say which one, or say there is none.
      if (caller.role === 'orchestrator' && !about && !none && ledgerNow.tasks.length) throw fault('INVALID_INPUT', `Say which work this question is about: task = the id of its task from overview (also a finished one: a pull request to merge or a result to check belongs to the task that made it), or task "${NO_TASK}" when it is about no work at all. The card is shown inside that work's card.`);
      if (args.detail !== undefined && (typeof args.detail !== 'string' || args.detail.length > RICH.detail)) throw fault('INVALID_INPUT', `"detail" is the explanation shown on the card and may be up to ${RICH.detail} characters; yours has ${typeof args.detail === 'string' ? args.detail.length : 'none'}. Put the longer text in a report and link it ("links") or show its blocks ("evidence").`);
      // What the user reads is the card: a decision that sends them to a report, or comes with no grounds, is refused with what to add (rich.js cardGap).
      const gap = cardGap({ decision: choices.length > 0, summary, detail: args.detail?.trim(), facts: more.facts, evidence: more.evidence, prose: [summary, args.detail, ...choices.map(item => item.description)].join(' '), reports: about ? ledgerNow.tasks.find(item => item.id === about)?.reportIds?.length ?? 0 : 0, pictures: about && choices.length ? await host.pictures?.(caller.orch, about) : undefined });
      if (gap) throw fault('INVALID_INPUT', gap);
      if (args.multiple !== undefined && typeof args.multiple !== 'boolean') throw fault('INVALID_INPUT', '"multiple" must be true or false.');
      const by = caller.role === 'orchestrator' ? 'orchestrator' : caller.chatId;
      let fresh = false;
      const { ask, place } = await store.mutate(caller.orch, ledger => {
        if (by !== 'orchestrator' && !ledger.runners.some(item => item.id === by && item.projectId === caller.projectId)) throw fault('FORBIDDEN', 'This chat is not a runner of this orchestrator.', 403);
        const line = lined(ledger), same = [...asked(ledger), ...line].find(item => item.by === by && item.question === question);
        if (same) return { ask: same, place: same.state === 'queued' ? line.indexOf(same) + 1 : 0 }; // asked twice: one card
        const made = { id: newId(), kind: 'question', by, question, ...(about && { about }), ...(summary && { summary }), ...(args.detail?.trim() && { detail: args.detail.trim() }), ...(more.links.length && { links: more.links }), ...(more.facts.length && { facts: more.facts }), ...(more.evidence && { evidence: more.evidence }), ...(choices.length && { options: choices }), ...(args.multiple === true && choices.length && { multiple: true }), state: 'open', at: now() };
        // The cards are full: the question waits in line instead of being refused. Only a full line refuses.
        if (!room(ledger, by)) {
          if (line.length >= ASKS.queued) throw fault('ASK_LIMIT', `${ASKS.open} questions wait for the user and ${ASKS.queued} more wait in line. Wait for the user's answers before asking more.`, 409);
          if (line.filter(item => item.by === by).length >= ASKS.queuedPerChat) throw fault('ASK_LIMIT', `${ASKS.queuedPerChat} more of your questions already wait in line for the user. Wait for those answers first.`, 409);
          made.state = 'queued';
        }
        ledger.asks.push(made); fresh = true;
        return { ask: made, place: made.state === 'queued' ? line.length + 1 : 0 };
      });
      if (fresh && place) await store.journal(caller.orch, { kind: 'ask', ask: ask.id, by, queued: place, question: flat(question, 300) });
      else if (fresh) {
        await store.journal(caller.orch, { kind: 'ask', ask: ask.id, by, question: flat(question, 300) });
        const runner = by === 'orchestrator' ? '' : (await store.ledger(caller.orch)).runners.find(item => item.id === by)?.title ?? '';
        host.changed([{ kind: 'needs', orchId: caller.orch, title: entry.title, reason: 'question', ...(runner && { runner }), detail: flat(question, 160) }]);
      }
      if (place) {
        host.changed(); // the number of questions in line is on the board
        return { ask: ask.id, queued: place, note: `Accepted, number ${place} in line: the user's cards are full, so your question waits and becomes a card by itself when a place frees up. Their answer arrives later as a message from the user, like any other: do not wait for it, poll, or ask again. Go on with what does not depend on the answer, or end your turn.` };
      }
      return { ask: ask.id, note: 'The user sees the question as a card. Their answer arrives later as a message from the user: do not wait for it, poll, or ask again. Go on with what does not depend on the answer, or end your turn.' };
    },
    // project_request (access.js): the orchestrator asks for a project. One card per project.
    async request(orchId, { project, reason }) {
      const entry = await store.get(orchId);
      if (!entry || entry.archivedAt) throw fault('NOT_FOUND', 'This orchestrator no longer exists.', 404);
      let fresh = false;
      const ask = await store.mutate(orchId, ledger => {
        const waiting = asked(ledger), same = waiting.find(item => item.kind === 'project' && item.project === project);
        if (same) return same;
        if (waiting.length >= ASKS.open) throw fault('ASK_LIMIT', 'Too many questions already wait for the user. Wait for those answers first.', 409);
        const made = { id: newId(), kind: 'project', by: 'orchestrator', project, question: flat(reason, 400), state: 'open', at: now() };
        ledger.asks.push(made); fresh = true;
        return made;
      });
      if (fresh) {
        await store.journal(orchId, { kind: 'ask', ask: ask.id, by: 'orchestrator', question: `project ${project}: ${flat(reason, 300)}` });
        host.changed([{ kind: 'needs', orchId, title: entry.title, reason: 'project', detail: path.basename(project) }]);
      }
      return { ask: ask.id };
    },
    // The card of a task that waits for the user (ledger.js blocked_on, blocked.js): one per task, made in the orchestrator's name. The same wait said again
    // leaves the card as it is; another one replaces what it says.
    async blockCard(orchId, { taskId, taskTitle, kind, who, what, options: choices = [], extra = {} }) {
      const entry = await store.get(orchId);
      if (!entry || entry.archivedAt) return null;
      const cardKind = kind === 'user_action' && !choices.length ? 'action' : 'question', question = flat(who ? `${what} (${who})` : what, 600), title = flat(taskTitle, 120);
      let fresh = false;
      const ask = await store.mutate(orchId, ledger => {
        const waiting = asked(ledger), same = waiting.find(item => item.taskId === taskId);
        if (same) {
          if (same.kind === cardKind && same.question === question && JSON.stringify(same.extra ?? {}) === JSON.stringify(extra)) return same;
          for (const key of ['summary', 'links', 'facts', 'evidence', 'steps', 'then', 'note', 'detail']) delete same[key];
          Object.assign(same, { kind: cardKind, question, taskTitle: title, options: choices, ...extra, extra, at: now() }); fresh = true;
          return same;
        }
        if (waiting.length >= ASKS.open) throw fault('ASK_LIMIT', 'Too many questions already wait for the user.', 409);
        const made = { id: newId(), kind: cardKind, by: 'orchestrator', taskId, taskTitle: title, question, ...(choices.length && { options: choices }), ...extra, extra, state: 'open', at: now() };
        ledger.asks.push(made); fresh = true;
        return made;
      });
      if (fresh) {
        await store.journal(orchId, { kind: 'ask', ask: ask.id, by: 'orchestrator', task: taskId, question: flat(question, 300) });
        host.changed([{ kind: 'needs', orchId, title: entry.title, reason: cardKind === 'action' ? 'action' : 'question', detail: flat(question, 160) }]);
      } else host.changed();
      return { ask: ask.id };
    },
    // The wait of a task ended some other way (the orchestrator cleared it, the task closed, a runner went on with it): nobody needs its card, and nobody is told.
    async withdraw(orchId, taskId) {
      const gone = await store.mutate(orchId, ledger => { const mine = ledger.asks.filter(ask => ask.taskId === taskId && ask.state === 'open'); for (const ask of mine) Object.assign(ask, { state: 'dismissed', closedAt: now(), delivered: true }); return mine.length; });
      if (gone) host.changed();
      return gone;
    },
    // chats_list: the user's ordinary chats open in ADE, which the orchestrator may offer to take over (never one that has a role, a Grok Build or Cursor one, or ADE's own).
    chats(orchId, { project } = {}) {
      const list = host.openChats().filter(item => !item.chat.role() && ['claude', 'codex'].includes(item.chat.agent) && (!project || item.root === project));
      const rows = list.map(({ projectId, root, chat }) => {
        const state = chat.state(), digest = digestEvents(chat.storedEvents?.() ?? []);
        return { chat: chat.id, project: root, title: flat(state.chatTitle || digest.requests.at(-1)?.text || 'chat', 80), agent: chat.agent, status: BUSY.includes(state.status) ? 'working' : 'idle', lastRequest: flat(digest.requests.at(-1)?.text ?? '', 160), projectId };
      }).sort((a, b) => Number(b.status === 'working') - Number(a.status === 'working')).slice(0, 30).map(({ projectId, ...row }) => row);
      return { chats: rows, note: rows.length ? 'These are the user\'s own chats. Never take one without asking: chat_adopt puts a card before the user, and only their click makes it your runner.' : 'No chat of the user is open that you could take over.' };
    },
    // chat_adopt: a card for the user. Their answer arrives later as their message.
    async adoptAsk(orchId, args) {
      const entry = await store.get(orchId);
      if (!entry || entry.archivedAt) throw fault('NOT_FOUND', 'This orchestrator no longer exists.', 404);
      const wanted = str(args.chat, 'chat', 128);
      // The card's title is what the user would agree to and its line is why, both in the orchestrator's own words: a card made of the chat's first message
      // and a canned question said neither (a feature request read as "watch this chat" gave "<the request> 채팅을 가져와 지켜봐도 될까요?").
      const title = line(args.title, 'title', RICH.title, 'reason'), reason = line(args.reason, 'reason', RICH.summary + 60, 'reason');
      const found = host.openChats().filter(item => item.chat.id === wanted || (wanted.length >= 4 && item.chat.id.startsWith(wanted)));
      if (found.length !== 1) throw fault(found.length ? 'AMBIGUOUS' : 'NOT_FOUND', found.length ? 'More than one chat matches. Use the full id from chats_list.' : 'No such open chat. chats_list shows the ones you may ask for.', found.length ? 409 : 404);
      const { projectId, root, chat } = found[0];
      if (chat.role() || !['claude', 'codex'].includes(chat.agent)) throw fault('INVALID_INPUT', 'This chat cannot be taken over (it already belongs to an orchestrator, or it is a Grok Build chat).', 409);
      const state = chat.state(), digest = digestEvents(chat.storedEvents?.() ?? []), chatTitle = flat(state.chatTitle || digest.requests.at(-1)?.text || 'chat', 80);
      const lastRequest = flat(digest.requests.at(-1)?.text ?? '', 160);
      const echo = adoptEcho({ title, reason }, [chatTitle, lastRequest]);
      if (echo) throw fault('INVALID_INPUT', echo);
      let fresh = false;
      const ask = await store.mutate(orchId, ledger => {
        const waiting = asked(ledger), same = waiting.find(item => item.kind === 'chat' && item.chatId === chat.id);
        if (same) return same;
        if (waiting.length >= ASKS.open) throw fault('ASK_LIMIT', 'Too many questions already wait for the user. Wait for those answers first.', 409);
        const made = { id: newId(), kind: 'chat', by: 'orchestrator', chatId: chat.id, projectId, project: root, title: chatTitle, agent: chat.agent, status: BUSY.includes(state.status) ? 'working' : 'idle',
          ...(lastRequest && lastRequest !== chatTitle && { lastRequest }), question: title, summary: reason, state: 'open', at: now() };
        ledger.asks.push(made); fresh = true;
        return made;
      });
      if (fresh) {
        await store.journal(orchId, { kind: 'ask', ask: ask.id, by: 'orchestrator', question: `take over chat ${chatTitle}: ${title}. ${flat(reason, 300)}` });
        host.changed([{ kind: 'needs', orchId, title: entry.title, reason: 'question', detail: title }]);
      }
      return { ask: ask.id, note: 'The user sees the request as a card. Their answer arrives later as a message from the user: do not wait, poll or ask again, and do not touch that chat before they allowed it.' };
    },
    // rule_propose: a card for the user, who alone changes the standing rules. Their answer arrives later as their message.
    async ruleAsk(orchId, args) {
      const entry = await store.get(orchId);
      if (!entry || entry.archivedAt) throw fault('NOT_FOUND', 'This orchestrator no longer exists.', 404);
      const spec = host.rules.check({ op: args.op, rule: args.rule, text: args.text }, true), reason = str(args.reason, 'reason', 400);
      let fresh = false;
      const ask = await store.mutate(orchId, ledger => {
        const waiting = asked(ledger), same = waiting.find(item => item.kind === 'rule' && item.op === spec.op && (item.rule ?? '') === (spec.rule ?? '') && (item.text ?? '') === (spec.text ?? ''));
        if (same) return same;
        if (waiting.length >= ASKS.open) throw fault('ASK_LIMIT', 'Too many questions already wait for the user. Wait for those answers first.', 409);
        const made = { id: newId(), kind: 'rule', by: 'orchestrator', op: spec.op, ...(spec.rule && { rule: spec.rule }), ...(spec.text && { text: spec.text }), question: flat(reason, 400), state: 'open', at: now() };
        ledger.asks.push(made); fresh = true;
        return made;
      });
      if (fresh) {
        await store.journal(orchId, { kind: 'ask', ask: ask.id, by: 'orchestrator', question: `rule ${spec.op}: ${flat(spec.text || spec.before, 200)} (${flat(reason, 200)})` });
        host.changed([{ kind: 'needs', orchId, title: entry.title, reason: 'rule', detail: flat(spec.text || spec.before, 80) }]);
      }
      return { ask: ask.id, note: 'The user sees the proposal as a card. Nothing changes until they apply it, and the answer arrives later as a message from the user: do not wait, poll or propose it again. Go on under the rules as they stand.' };
    },
    async answer(orchId, askId, values) {
      const ledger = await store.ledger(orchId), ask = ledger.asks.find(item => item.id === askId);
      if (ask?.kind === 'notice') throw fault('INVALID_INPUT', '이 알림에는 답변할 수 없습니다.');
      if (ask?.kind === 'project' && ask.state === 'open') {
        const choice = Array.isArray(values) && values.length === 1 ? values[0] : '';
        if (choice !== 'allow' && choice !== 'deny') throw fault('INVALID_INPUT', '허용할지 고르세요.');
        if (choice === 'allow') await host.grant(orchId, ask.project);
        return settle(orchId, askId, { state: 'answered', answer: [choice === 'allow' ? `Yes, use it. (ADE added ${ask.project} to your projects.)` : 'No, do not use that project.'] });
      }
      // The user's click is the only way a chat of theirs becomes a runner (chat_adopt only asks). Allowing hands it over like the user's own promote.
      if (ask?.kind === 'chat' && ask.state === 'open') {
        const choice = Array.isArray(values) && values.length === 1 ? values[0] : '';
        if (choice !== 'allow' && choice !== 'deny') throw fault('INVALID_INPUT', '가져올지 고르세요.');
        if (choice === 'allow') await host.adopt(orchId, ask);
        return settle(orchId, askId, { state: 'answered', answer: [choice === 'allow' ? 'Yes, take it over. (ADE made it your runner: a notice with what the user asked in it follows.)' : 'No, leave that chat to the user.'] });
      }
      // Only the user's click changes the standing rules (rule_propose only asks). Applying checks the rules as they are now: another change may have come first.
      if (ask?.kind === 'rule' && ask.state === 'open') {
        const choice = Array.isArray(values) && values.length === 1 ? values[0] : '';
        if (choice !== 'allow' && choice !== 'deny') throw fault('INVALID_INPUT', '반영할지 고르세요.');
        if (choice === 'deny') return settle(orchId, askId, { state: 'answered', answer: ['No, the user did not accept that rule change. Do not propose it again unless they ask.'] });
        const done = await host.rules.change({ op: ask.op, rule: ask.rule, text: ask.text }, { by: 'orchestrator', orch: (await store.get(orchId))?.title, reason: ask.question });
        return settle(orchId, askId, { state: 'answered', entry: done.entry, answer: [`Yes. ADE applied it: the standing rules are now rev ${done.rev} (rules_read lists them). They hold for every orchestrator from now on; the user can take the change back.`] });
      }
      // A task waited for the user to do something: their click is the whole answer.
      if (ask?.kind === 'action' && ask.state === 'open') {
        // "done", or the user's own words instead (they cannot do it, did it another way, or want something else first).
        if (!Array.isArray(values) || values.length !== 1 || typeof values[0] !== 'string' || !values[0].trim() || values[0].length > 4000 || values[0].includes('\0')) throw fault('INVALID_INPUT', '했는지 확인하거나 하고 싶은 말을 쓰세요.');
        return settle(orchId, askId, { state: 'answered', answer: [values[0] === 'done' ? 'done' : values[0].trim()] });
      }
      const max = ask?.multiple ? ASKS.options + 1 : 1;
      if (!Array.isArray(values) || !values.length || values.length > max || values.some(value => typeof value !== 'string' || !value.trim() || value.length > 4000 || value.includes('\0'))) throw fault('INVALID_INPUT', '질문에 답변하세요.');
      return settle(orchId, askId, { state: 'answered', answer: values.map(value => value.trim()) });
    },
    dismiss: (orchId, askId) => settle(orchId, askId, { state: 'dismissed' }),
    // A runner is retired: nobody is left to read an answer, so its questions leave the list.
    async dropRunner(orchId, runnerId) {
      const dropped = await store.mutate(orchId, ledger => { const mine = ledger.asks.filter(ask => ask.by === runnerId && (ask.state === 'open' || ask.state === 'queued')); for (const ask of mine) Object.assign(ask, { state: 'dismissed', closedAt: now(), delivered: true }); return { count: mine.length, cards: mine.length ? promote(ledger) : [] }; });
      await promoted(orchId, await store.get(orchId), dropped.cards);
      if (dropped.count) host.changed();
    },

    // ---- what the server tells this module ----
    // Every chat event passes here: an approval that opens or closes changes what waits; a turn that ends takes what was kept for it and may be worth a notification.
    onChatEvent(projectId, chatId, event) {
      if (event?.kind !== 'approval' && event?.kind !== 'result') return;
      const member = host.member(projectId, chatId);
      if (!member) return;
      void (async () => {
        const entry = await store.get(member.orchId);
        if (!entry || entry.archivedAt) return;
        const ledger = await store.ledger(member.orchId), runner = member.role === 'runner' ? ledger.runners.find(item => item.id === chatId && item.projectId === projectId) : null;
        if (member.role === 'runner' && !runner) return;
        const about = { orchId: member.orchId, title: entry.title, ...(runner && { runner: runner.title }) };
        if (event.kind === 'approval') {
          // The orchestrator's own approvals are answered in its conversation; they still count as waiting (its status says so) and are worth a notification.
          host.changed(event.phase === 'request' ? [{ kind: 'needs', ...about, reason: event.questions?.length ? 'question' : 'approval', detail: event.questions?.length ? flat(event.questions[0]?.prompt, 160) : flat(event.tool, 80) }] : []);
          return;
        }
        // A turn that ended well took up what was said before it; one that failed did not (what was answered is delivered again when the chat is back).
        if (!runner && ['success', 'interrupted'].includes(event.status)) { turnEnded.set(member.orchId, now()); host.changed(); }
        const by = runner ? runner.id : 'orchestrator';
        for (const ask of ledger.asks) if (ask.by === by && ask.state !== 'open' && ask.delivered === false) await deliver(member.orchId, ask).catch(() => false);
        if (!['success', 'interrupted'].includes(event.status)) host.changed([{ kind: 'failed', ...about, reason: 'error', detail: flat(event.text || event.status, 160) }]);
        // The orchestrator came to rest with nothing running and nothing waiting: what the user asked for is done. With tasks on the board, a task that
        // closes is the news instead (ledger.js).
        else if (!runner && event.status === 'success' && !ledger.tasks.length && !open(ledger).length && !ledger.runners.some(item => item.state === 'live' && BUSY.includes(host.chat(item.projectId, item.chatId)?.state().status))) {
          const last = digestEvents(host.chat(projectId, chatId)?.storedEvents() ?? []).lastAnswer;
          host.changed([{ kind: 'done', ...about, reason: 'done', ...(last && { detail: flat(last.text.split('\n').find(line => line.trim()) ?? '', 160) }) }]);
        }
      })().catch(() => {});
    },
    // After a start of the server: what was answered while the chat could not take it is delivered now.
    async recover() {
      for (const entry of await store.list()) {
        if (entry.archivedAt) continue;
        for (const ask of (await store.ledger(entry.id)).asks) if (ask.state !== 'open' && ask.delivered === false) await deliver(entry.id, ask).catch(() => false);
      }
    }
  };

  defineTool({ name: 'chats_list', roles: ['orchestrator'], description: 'List the user\'s ordinary chats that are open in ADE (not runners): id, project, title, agent, status (working or idle) and their last request. Use it when the user asks you to take over or watch a chat they already have, or before starting work that an open chat may already be doing; then offer the right one with chat_adopt.',
    inputSchema: { type: 'object', properties: { project: { type: 'string', description: 'Only chats of this project folder.' } }, additionalProperties: false }, annotations: { readOnlyHint: true }, run: (caller, args) => api.chats(caller.orch, args) });
  defineTool({ name: 'chat_adopt', roles: ['orchestrator'], description: 'Ask the user to hand one of their open chats (chats_list) to you. Use it only when the user points at a chat they already have ("그 채팅 가져가서 봐 줘"), or when an open chat already does the very work the user asked you for, so a new runner would do it twice. A request to build a feature is never a reason by itself, even when the feature is about chats: that is a runner\'s task. They see a card with your title, the chat, your reason and what each button does, and click to allow or refuse; nothing is taken without that click. It returns at once; the answer arrives later as the user\'s message. Once they allow it, the chat is your runner (it keeps going in its tab, its task is on the board): watch it with overview and runner_read, and when it is done go on with runner_send or runner_start.',
    inputSchema: { type: 'object', properties: { chat: { type: 'string', description: 'A chat id from chats_list.' }, title: { type: 'string', description: `What the user agrees to, a noun phrase of up to ${RICH.title} characters in the user\'s language ("진행 중인 채팅을 러너로 넘겨받기"). Never the chat\'s own title or request.` }, reason: { type: 'string', description: 'Why you want this chat, one sentence in the user\'s language, in your own words (what it already does and what taking it saves).' } }, required: ['chat', 'title', 'reason'], additionalProperties: false }, run: (caller, args) => api.adoptAsk(caller.orch, args) });
  defineTool({ name: 'rule_propose', roles: ['orchestrator'], description: 'Propose a change to the user\'s standing rules (rules_read): short rules that hold for every orchestrator and project, such as how to pick a runner\'s model and effort, how to report, or what never to do. Use it when the user tells you a rule that should outlast this conversation, or asks for one to change or go; never for a one-off instruction, and never put a secret, a token or a password in a rule. You cannot write the rules: the user sees a card with your proposal and applies or refuses it, and can take it back later. It returns at once; the answer arrives later as the user\'s message. op: add (text), edit (rule id and the new text) or remove (rule id). Rules are plain statements of one or two sentences, up to 300 characters each. reason: why, in a sentence (what the user said).',
    inputSchema: { type: 'object', properties: { op: { type: 'string', enum: ['add', 'edit', 'remove'] }, rule: { type: 'string', description: 'A rule id from rules_read (edit, remove).' }, text: { type: 'string', description: 'The rule as it should read (add, edit).' }, reason: { type: 'string' } }, required: ['op', 'reason'], additionalProperties: false }, run: (caller, args) => api.ruleAsk(caller.orch, args) });
  const optionSchema = { type: 'object', properties: { label: { type: 'string' }, description: { type: 'string', description: 'One line of what choosing it means (shown under the label).' }, recommended: { type: 'boolean' } }, required: ['label'], additionalProperties: false };
  const linkSchema = { type: 'object', properties: { label: { type: 'string' }, url: { type: 'string', description: 'An https address.' }, report: { type: 'string', description: 'A report id (report_block and report_publish return one).' }, task: { type: 'string', description: 'A task id.' } }, required: ['label'], additionalProperties: false };
  defineTool({ name: 'ask_user', roles: ['orchestrator', 'runner'],
    description: `Ask the user one question. It appears as a card where the user looks (not in this chat). The card is a title that fits one line, and what you add is shown under it, all of it, so the user can decide without looking anything up: question: the TITLE, a noun phrase of up to ${RICH.title} characters saying what is to be decided ("시작 메시지 순서 바꾸기"), never a sentence with the reasons in it (a longer one is refused); summary: one line (up to ${RICH.summary} characters) saying what hangs on it; facts: up to ${RICH.facts} numbers that decide it ({ label, value, sub? }: label and value up to 24 characters, sub up to 40); links: up to ${RICH.links} chips that open a report, a task or an https page ({ label, report | task | url }): never write a "see the report" or an address in the text, link it; evidence: { report, blocks } draws 1 to ${RICH.evidence} blocks of a report (pictures, a diff, numbers: put them there first with report_block) inside the card; detail: the rest of the explanation in Markdown (up to ${RICH.detail} characters), shown right under the summary as one explanation, never folded: anything longer belongs in a report that you link or show with evidence. The card is all the user reads: they decide from it without opening a report, so put in it what the decision needs and only that (what changed, what was checked and what was not, what each choice costs, the pictures or numbers that decide). A question with choices and none of summary, detail, facts or evidence is refused, and so is a text that sends the user to a report without evidence, or one about pictures of the task's reports that shows none: a link never stands in for the content. options: 2 to ${ASKS.options} choices, each a short label with a one-line description of what it means and recommended: true on your recommendation (the user can always type their own answer). task (an orchestrator must give it): the task the decision is about (an id from overview, a finished one too: the merge of a pull request or the check of a result belongs to the task that made it), so the card is shown inside that work's card and not apart from it; "none" only when it concerns no work at all. One decision per question: ask two things with two calls, never "① … ② …". Use it only for what the user alone can decide or what the request leaves in real doubt; settle the rest yourself. It returns at once and the answer arrives later as the user's message. multiple: more than one option may be chosen.`,
    inputSchema: { type: 'object', properties: { question: { type: 'string', description: `The title, a noun phrase of up to ${RICH.title} characters.` }, task: { type: 'string', description: 'The task this decision is about (an id from overview, a finished one too): the card then sits inside that work. An orchestrator always gives it; "none" only for a question about no work at all.' }, summary: { type: 'string' }, options: { type: 'array', items: optionSchema }, multiple: { type: 'boolean' }, detail: { type: 'string', description: `The rest of the explanation, Markdown, up to ${RICH.detail} characters, always shown under the summary. Longer text goes in a report (links, evidence).` }, facts: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'string' }, sub: { type: 'string' }, tone: { type: 'string', enum: ['ok', 'warn', 'err', 'info'] } }, required: ['label', 'value'], additionalProperties: false } }, links: { type: 'array', items: linkSchema }, evidence: { type: 'object', properties: { report: { type: 'string' }, blocks: { type: 'array', items: { type: 'integer', minimum: 1 } } }, required: ['report', 'blocks'], additionalProperties: false } }, required: ['question'], additionalProperties: false },
    run: (caller, args) => api.ask(caller, args) });
  return api;
}
