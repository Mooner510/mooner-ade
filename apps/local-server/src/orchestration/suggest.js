// When ADE proposes to hand chats to an orchestrator (docs/ORCHESTRATOR.md "채팅에서 넘기기"): the user keeps piling requests into one chat while it
// works, or several chats of one project work at the same time. The proposal is a card at the end of the chat's conversation (chat.js suggestOrch),
// never a message to the agent; `reason` says which of the two it was ('piled' | 'together', `working` = chats of the project at work); one click hands the chat and the others of its project over (routes.js orch/promote).
export const SUGGEST = { requests: 3, windowMs: 15 * 60_000, together: 3, candidates: 8 };

const AGENTS = new Set(['claude', 'codex']); // a Cursor chat takes no role yet
const free = chat => !chat.role() && AGENTS.has(chat.agent);
const busy = chat => ['working', 'attention'].includes(chat.state().status);
const asks = (chat, now) => chat.recentUserInstructions(SUGGEST.requests + 2).filter(item => now - (item.at ?? 0) < SUGGEST.windowMs).length;

// The card for one chat, asked for by the user (the chat's header): every other chat of its project that can be handed over, the working ones first.
export function proposal(project, chatId, orchestrators) {
  const owner = orchestrators.find(item => item.projects.includes(project.root));
  const candidates = [...project.chats.entries()].filter(([id, chat]) => id !== chatId && free(chat))
    .sort(([, a], [, b]) => Number(busy(b)) - Number(busy(a))).slice(0, SUGGEST.candidates)
    .map(([id, chat]) => ({ chatId: id, title: chat.state().chatTitle || '채팅', status: chat.state().status }));
  return { candidates, ...(owner && { orchId: owner.id, orchTitle: owner.title }) };
}

// projects: [{ id, root, internal?, chats: Map<id, chat> }]; orchestrators: [{ id, title, projects: [root] }] (not archived).
// -> Map<chat, { reason, working, candidates: [{ chatId, title, status }], orchId?, orchTitle? } | null>: what each chat of a project should show now.
export function suggestions(projects, orchestrators, now = Date.now()) {
  const out = new Map();
  for (const project of projects) {
    if (project.internal) continue;
    const chats = [...project.chats.entries()].filter(([, chat]) => free(chat));
    const working = chats.filter(([, chat]) => busy(chat));
    const piled = working.filter(([, chat]) => asks(chat, now) >= SUGGEST.requests);
    const many = working.length >= SUGGEST.together;
    const owner = orchestrators.find(item => item.projects.includes(project.root));
    for (const [id, chat] of chats) {
      const shown = many ? working.some(([other]) => other === id) : piled.some(([other]) => other === id);
      if (!shown) { out.set(chat, null); continue; }
      const candidates = chats.filter(([other]) => other !== id).map(([other, item]) => ({ chatId: other, title: item.state().chatTitle || '채팅', status: item.state().status }))
        .sort((a, b) => Number(busy(project.chats.get(b.chatId))) - Number(busy(project.chats.get(a.chatId)))).slice(0, SUGGEST.candidates);
      out.set(chat, { reason: many ? 'together' : 'piled', working: working.length, candidates, ...(owner && { orchId: owner.id, orchTitle: owner.title }) });
    }
  }
  return out;
}
