// When ADE proposes to hand chats to an orchestrator (docs/ORCHESTRATOR.md "채팅에서 넘기기"): only where the orchestration mode does better than
// one chat, never because a chat is simply used for long. Two cases: several chats of one project work at the same time (the orchestrator splits
// and coordinates such work), or one chat keeps doing unrelated jobs, read from what it edited: its last few requests that changed files changed
// none in common (work on one subject keeps coming back to its files). A run of follow-ups on one subject, however many, proposes nothing (the
// earlier rule, three requests in fifteen minutes, did, and the user asked for it to stop). The proposal is a card above the chat's composer
// (chat.js suggestOrch), never a message to the agent; one click hands the chat and the others of its project over (routes.js orch/promote).
export const SUGGEST = { together: 3, varied: 4, scanEvents: 4000, candidates: 8 };

const AGENTS = new Set(['claude', 'codex']); // a Cursor chat takes no role yet
const free = chat => !chat.role() && AGENTS.has(chat.agent);
const busy = chat => ['working', 'attention'].includes(chat.state().status);
const WRITERS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
// A request the user typed (chat.js recentUserInstructions reads the same): not a message from another agent, a plugin or ADE.
const typed = event => (event.kind === 'user' || (event.kind === 'steer' && event.phase === 'queued')) && typeof event.text === 'string' && Boolean(event.text.trim()) && !event.by && !event.text.startsWith('[ADE');

// The files each of the user's latest requests had the agent edit, newest first; requests that edited nothing are passed over. Read from the
// chat's events in memory (the edit tools' paths, Codex's patches), the newest `scanEvents` only.
export function editedPerRequest(events, want = SUGGEST.varied) {
  const out = [];
  let files = new Set();
  for (let i = events.length - 1, seen = 0; i >= 0 && out.length < want && seen < SUGGEST.scanEvents; i--, seen++) {
    const event = events[i];
    if (typed(event)) { if (files.size) out.push(files); files = new Set(); continue; }
    if (event.kind !== 'message' || event.role === 'user') continue;
    for (const block of event.blocks ?? []) {
      if (block.type !== 'tool_use') continue;
      if (WRITERS.has(block.name)) { const file = block.input?.file_path ?? block.input?.notebook_path; if (typeof file === 'string' && file) files.add(file); }
      else if (block.name === 'Patch') for (const entry of Array.isArray(block.input?.changes) ? block.input.changes : []) if (typeof entry?.path === 'string') files.add(entry.path);
    }
  }
  return out;
}
// Unrelated jobs in one chat: the last `varied` requests that edited files have no file in common.
export function variedWork(events) {
  const turns = editedPerRequest(events);
  if (turns.length < SUGGEST.varied) return false;
  const all = new Set();
  for (const files of turns) for (const file of files) { if (all.has(file)) return false; all.add(file); }
  return true;
}

// The card for one chat, asked for by the user (the chat's header): every other chat of its project that can be handed over, the working ones first.
export function proposal(project, chatId, orchestrators) {
  const owner = orchestrators.find(item => item.projects.includes(project.root));
  const candidates = [...project.chats.entries()].filter(([id, chat]) => id !== chatId && free(chat))
    .sort(([, a], [, b]) => Number(busy(b)) - Number(busy(a))).slice(0, SUGGEST.candidates)
    .map(([id, chat]) => ({ chatId: id, title: chat.state().chatTitle || '채팅', status: chat.state().status }));
  return { candidates, ...(owner && { orchId: owner.id, orchTitle: owner.title }) };
}

// projects: [{ id, root, internal?, chats: Map<id, chat> }]; orchestrators: [{ id, title, projects: [root] }] (not archived).
// -> Map<chat, { candidates: [{ chatId, title, status }], why: { kind: 'parallel' | 'varied', count }, orchId?, orchTitle? } | null>: what each
// chat of a project should show now. `why` is what the card says the user gets from it here.
export function suggestions(projects, orchestrators) {
  const out = new Map();
  for (const project of projects) {
    if (project.internal) continue;
    const chats = [...project.chats.entries()].filter(([, chat]) => free(chat));
    const working = chats.filter(([, chat]) => busy(chat));
    const many = working.length >= SUGGEST.together;
    const owner = orchestrators.find(item => item.projects.includes(project.root));
    for (const [id, chat] of chats) {
      const why = many && working.some(([other]) => other === id) ? { kind: 'parallel', count: working.length }
        : variedWork(chat.storedEvents?.() ?? []) ? { kind: 'varied', count: SUGGEST.varied } : null;
      if (!why) { out.set(chat, null); continue; }
      const candidates = chats.filter(([other]) => other !== id).map(([other, item]) => ({ chatId: other, title: item.state().chatTitle || '채팅', status: item.state().status }))
        .sort((a, b) => Number(busy(project.chats.get(b.chatId))) - Number(busy(project.chats.get(a.chatId)))).slice(0, SUGGEST.candidates);
      out.set(chat, { candidates, why, ...(owner && { orchId: owner.id, orchTitle: owner.title }) });
    }
  }
  return out;
}
