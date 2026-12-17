// Handing a chat to an orchestrator (docs/ORCHESTRATOR.md "채팅에서 넘기기") is only ever the user's own choice, from the chat's header: ADE never
// proposes it (the automatic card was removed at the user's request). This reads what the card offers: the other chats of the project and the
// orchestrator it goes to by default.
// `activeMs`: an orchestrator whose open task was last touched longer ago than this is resting; a chat is not handed to it by default (see `fits`).
export const SUGGEST = { recent: 4, scanEvents: 4000, candidates: 8, activeMs: 24 * 3_600_000 };

const AGENTS = new Set(['claude', 'codex']); // a Grok Build chat takes no role yet
const free = chat => !chat.role() && AGENTS.has(chat.agent);
const busy = chat => ['working', 'attention'].includes(chat.state().status);
const WRITERS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
// A request the user typed (chat.js recentUserInstructions reads the same): not a message from another agent, a plugin or ADE.
const typed = event => (event.kind === 'user' || (event.kind === 'steer' && event.phase === 'queued')) && typeof event.text === 'string' && Boolean(event.text.trim()) && !event.by && !event.text.startsWith('[ADE');

// The files each of the user's latest requests had the agent edit, newest first; requests that edited nothing are passed over. Read from the
// chat's events in memory (the edit tools' paths, Codex's patches), the newest `scanEvents` only.
export function editedPerRequest(events, want = SUGGEST.recent) {
  const out = [];
  let files = new Set();
  for (let i = events.length - 1, seen = 0; i >= 0 && out.length < want && seen < SUGGEST.scanEvents; i--, seen++) {
    const event = events[i];
    if (event.kind === 'divider') break; // /clear: what came before is another conversation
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
// The folders and files an orchestrator's runners in this project edited lately (their own conversations, read like a chat's own).
const touchedBy = (project, orchId) => {
  const files = new Set();
  for (const chat of project.chats.values()) if (chat.role() === 'runner' && chat.orch() === orchId) for (const set of editedPerRequest(chat.storedEvents?.() ?? [], 8)) for (const file of set) files.add(file);
  return files;
};
const folderOf = file => file.replace(/[\\/][^\\/]*$/, '');
// Whether an existing orchestrator of the project is the right place for this chat; otherwise a new one is proposed. Only an orchestrator that works now
// counts (an open task touched within `activeMs`), and then only when the chat belongs to what it does: the chat edited a file, or a file in a folder,
// that its runners edited; a chat with nothing edited to compare fits one that has a runner at work
// in this project. A resting orchestrator, or one on other work, is not offered: the card would default to the wrong board.
export function fits(owner, project, chat, now = Date.now()) {
  if (!owner || !(owner.activeAt > now - SUGGEST.activeMs)) return false;
  const mine = new Set(); for (const set of editedPerRequest(chat?.storedEvents?.() ?? [])) for (const file of set) mine.add(file);
  if (!mine.size) return [...project.chats.values()].some(item => item.role() === 'runner' && item.orch() === owner.id && busy(item));
  const theirs = touchedBy(project, owner.id), folders = new Set([...theirs].map(folderOf));
  return [...mine].some(file => theirs.has(file) || folders.has(folderOf(file)));
}

// The orchestrators `proposal` reads: [{ id, title, projects: [root], activeAt }] (not archived). `activeAt` is when the newest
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
