// 새 작업 보내기 (docs/CHAT_MODE_FEATURES.md §3): the palette's walk from a project to a sent request, and the chats it starts that wait for their
// project's workspace to add them as tabs. No imports but types, so Node tests load it as is.

export type DispatchProject = { root: string; id?: string; name: string; open: boolean };
const baseName = (root: string) => root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || root;
// Open projects first, in the sidebar's order, then the recent ones as the project picker card lists them (pinned first), each once.
export function dispatchProjects(open: readonly { root: string; id?: string; name?: string }[], recent: readonly { root: string; id?: string; pinned?: boolean }[]): DispatchProject[] {
  const seen = new Set<string>(), list: DispatchProject[] = [];
  const add = (item: { root: string; id?: string; name?: string }, isOpen: boolean) => {
    if (!item.root || seen.has(item.root) || (item.id && list.some(other => other.id === item.id))) return;
    seen.add(item.root); list.push({ root: item.root, ...(item.id && { id: item.id }), name: item.name || baseName(item.root), open: isOpen });
  };
  open.forEach(item => add(item, true));
  [...recent.filter(item => item.pinned), ...recent.filter(item => !item.pinned)].forEach(item => add(item, false));
  return list;
}

// The agents offered, the one sent to last first (Enter takes it), else as given.
export function agentOrder<T extends string>(visible: readonly T[], last?: string | null): T[] {
  const first = visible.find(agent => agent === last);
  return first ? [first, ...visible.filter(agent => agent !== first)] : [...visible];
}
// What a new chat of that agent would start on in the project (the server's task/picks): the model and Effort, or the agent's own default.
export type AgentPick = { model: string | null; effort: string | null };
export const pickDetail = (pick: AgentPick | undefined, model: (value: string) => string, effort: (value: string) => string) =>
  pick?.model ? [model(pick.model), pick.effort && effort(pick.effort)].filter(Boolean).join(' ') : '기본 모델';

// What the server says about tasks (`task/changed`): the queue as it is now (`tasks`), a task that became a chat (`started`), or a chat whose send
// failed after it had started (`error`). `stale`: the queue changed, and a remote device asks for it.
export type StartedTask = { taskId?: string; root: string; projectId: string; chatId: string; agent: 'claude' | 'codex' | 'grok'; cwd: string };
export type QueuedTask = { id: string; root: string; agent: StartedTask['agent']; model?: string; effort?: string; text: string; createdAt: number; state: 'waiting' | 'starting' | 'failed'; reason?: string };
export type TaskNews = { tasks?: QueuedTask[]; stale?: boolean; started?: StartedTask; error?: StartedTask & { message: string } };

// 시작 전 대기열 (server task-queue.js): the tasks that have not become chats, for the sidebar rows under their projects.
let queued: QueuedTask[] = [];
const queueListeners = new Set<() => void>();
export const queuedTasks = () => queued;
export function setQueuedTasks(list: QueuedTask[]) { queued = list; queueListeners.forEach(listener => listener()); }
export function onQueuedTasks(listener: () => void) { queueListeners.add(listener); return () => { queueListeners.delete(listener); }; }
// A row's name: the request's first line, cut like a tab title.
export const taskLabel = (text: string) => { const line = text.trim().split('\n')[0].trim(); return line.length > 60 ? `${line.slice(0, 59)}…` : line; };
// The roots that have tasks but are not in the sidebar (their project was never opened in this window): opened in the background once.
export const orphanRoots = (list: readonly QueuedTask[], open: readonly string[], tried: ReadonlySet<string>) =>
  [...new Set(list.map(task => task.root))].filter(root => !open.includes(root) && !tried.has(root));
const newsListeners = new Set<(news: TaskNews) => void>();
export const tellTaskNews = (news: TaskNews) => newsListeners.forEach(listener => listener(news));
export function onTaskNews(listener: (news: TaskNews) => void) { newsListeners.add(listener); return () => { newsListeners.delete(listener); }; }

// A started chat waits here for its project's workspace (which may be mounting right now) to add it as a tab, without moving to it.
export type BackgroundChat = { id: string; agent: StartedTask['agent']; cwd: string };
const waitingChats = new Map<string, BackgroundChat[]>(), chatListeners = new Set<() => void>();
export function queueBackgroundChat(root: string, chat: BackgroundChat) {
  const list = waitingChats.get(root) ?? [];
  if (!list.some(item => item.id === chat.id)) waitingChats.set(root, [...list, chat]);
  chatListeners.forEach(listener => listener());
}
export function takeBackgroundChats(root: string): BackgroundChat[] {
  const list = waitingChats.get(root) ?? [];
  waitingChats.delete(root);
  return list;
}
export function onBackgroundChat(listener: () => void) { chatListeners.add(listener); return () => { chatListeners.delete(listener); }; }

const LAST_AGENT = 'ade-dispatch-agent';
export function readDispatchAgent(): string | null { try { return localStorage.getItem(LAST_AGENT); } catch { return null; } }
export function noteDispatchAgent(agent: string) { try { localStorage.setItem(LAST_AGENT, agent); } catch { /* storage off: the order just stays */ } }
