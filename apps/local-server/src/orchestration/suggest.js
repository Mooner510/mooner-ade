// When ADE proposes to hand chats to an orchestrator (docs/ORCHESTRATOR.md "채팅에서 넘기기"): only where the orchestration mode does better than
// one chat, never because a chat is simply used for long. Two cases: several chats of one project work at the same time (the orchestrator splits
// and coordinates such work), or one chat keeps doing unrelated jobs, read from what it edited: its last few requests that changed files changed
// none in common (work on one subject keeps coming back to its files). A run of follow-ups on one subject, however many, proposes nothing (the
// earlier rule, three requests in fifteen minutes, did, and the user asked for it to stop). The proposal is a card at the end of the chat's
// conversation (chat.js suggestOrch), never a message to the agent; `reason` says which case it was ('together' | 'varied', `working` = chats of
// the project at work); one click hands the chat and the others of its project over (routes.js orch/promote).
// `activeMs`: an orchestrator whose open task was last touched longer ago than this is resting; a chat is not handed to it (see `fits`).
export const SUGGEST = { together: 3, varied: 4, scanEvents: 4000, candidates: 8, activeMs: 24 * 3_600_000 };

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
    if (event.kind === 'divider') break; // /clear: what came before is another conversation, it proposes nothing now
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

// The folders and files an orchestrator's runners in this project edited lately (their own conversations, read like a chat's own).
const touchedBy = (project, orchId) => {
  const files = new Set();
  for (const chat of project.chats.values()) if (chat.role() === 'runner' && chat.orch() === orchId) for (const set of editedPerRequest(chat.storedEvents?.() ?? [], 8)) for (const file of set) files.add(file);
  return files;
};
const folderOf = file => file.replace(/[\\/][^\\/]*$/, '');
// Whether an existing orchestrator of the project is the right place for this chat; otherwise a new one is proposed. Only an orchestrator that works now
// counts (an open task touched within `activeMs`), and then only when the chat belongs to what it does: the chat edited a file, or a file in a folder,
// that its runners edited; a chat with nothing edited to compare (several at work at once, or asked for by the user) fits one that has a runner at work
// in this project. A resting orchestrator, or one on other work, is not offered: the user would get a card for the wrong board.
export function fits(owner, project, chat, now = Date.now()) {
  if (!owner || !(owner.activeAt > now - SUGGEST.activeMs)) return false;
  const mine = new Set(); for (const set of editedPerRequest(chat?.storedEvents?.() ?? [])) for (const file of set) mine.add(file);
  if (!mine.size) return [...project.chats.values()].some(item => item.role() === 'runner' && item.orch() === owner.id && busy(item));
  const theirs = touchedBy(project, owner.id), folders = new Set([...theirs].map(folderOf));
  return [...mine].some(file => theirs.has(file) || folders.has(folderOf(file)));
}

// The orchestrators of the form `suggestions` and `proposal` read: [{ id, title, projects: [root], activeAt }] (not archived). `activeAt` is when the newest
// open task of its board was touched (0: none open).
export async function describeOrchestrators(store) {
  return Promise.all((await store.list()).filter(entry => !entry.archivedAt).map(async entry => {
    const ledger = await store.ledger(entry.id).catch(() => null);
    const activeAt = (ledger?.tasks ?? []).filter(task => task.status === 'active' || task.status === 'waiting').reduce((newest, task) => Math.max(newest, Number(task.updatedAt) || 0), 0);
    return { id: entry.id, title: entry.title, projects: (await store.config(entry.id)).projects, activeAt };
  }));
}

// The orchestrators the card lets the user pick from (the user's click is the consent, so one that lacks this project is offered too): the ones that have
// the project first, then the most recently active.
export const pickable = (orchestrators, root) => [...orchestrators].sort((a, b) => Number(b.projects.includes(root)) - Number(a.projects.includes(root)) || (b.activeAt || 0) - (a.activeAt || 0))
  .map(item => ({ id: item.id, title: item.title, here: item.projects.includes(root) })).slice(0, 12);

// The card for one chat, asked for by the user (the chat's header): every other chat of its project that can be handed over, the working ones first.
export function proposal(project, chatId, orchestrators, now = Date.now()) {
  const found = orchestrators.find(item => item.projects.includes(project.root)), owner = fits(found, project, project.chats.get(chatId), now) ? found : null;
  const candidates = [...project.chats.entries()].filter(([id, chat]) => id !== chatId && free(chat))
    .sort(([, a], [, b]) => Number(busy(b)) - Number(busy(a))).slice(0, SUGGEST.candidates)
    .map(([id, chat]) => ({ chatId: id, title: chat.state().chatTitle || '채팅', status: chat.state().status }));
  return { candidates, orchestrators: pickable(orchestrators, project.root), ...(owner && { orchId: owner.id, orchTitle: owner.title }) };
}

// projects: [{ id, root, internal?, chats: Map<id, chat> }]; orchestrators: [{ id, title, projects: [root] }] (not archived).
// -> Map<chat, { reason, working, candidates: [{ chatId, title, status }], orchId?, orchTitle? } | null>: what each chat of a project should show now.
export function suggestions(projects, orchestrators, now = Date.now()) {
  const out = new Map();
  for (const project of projects) {
    if (project.internal) continue;
    const chats = [...project.chats.entries()].filter(([, chat]) => free(chat));
    const working = chats.filter(([, chat]) => busy(chat));
    const many = working.length >= SUGGEST.together;
    const found = orchestrators.find(item => item.projects.includes(project.root));
    for (const [id, chat] of chats) {
      const reason = many && working.some(([other]) => other === id) ? 'together' : variedWork(chat.storedEvents?.() ?? []) ? 'varied' : null;
      if (!reason) { out.set(chat, null); continue; }
      const candidates = chats.filter(([other]) => other !== id).map(([other, item]) => ({ chatId: other, title: item.state().chatTitle || '채팅', status: item.state().status }))
        .sort((a, b) => Number(busy(project.chats.get(b.chatId))) - Number(busy(project.chats.get(a.chatId)))).slice(0, SUGGEST.candidates);
      const owner = fits(found, project, chat, now) ? found : null;
      out.set(chat, { reason, working: working.length, candidates, orchestrators: pickable(orchestrators, project.root), ...(owner && { orchId: owner.id, orchTitle: owner.title }) });
    }
  }
  return out;
}
