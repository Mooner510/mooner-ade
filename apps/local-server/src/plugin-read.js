// The lists a plugin's panels may read (`ade.read`, API v7 `read`, docs/PLUGINS.md "플러그인 패널"): the projects the person knows and the chats open now.
// Only the fields named here go out. A chat's own state holds more (its messages' text, its questions, its account): never pass one on as it is.
import path from 'node:path';

export const READS = ['projects', 'chats'];
const shownProjects = projects => [...projects.values()].filter(project => !project.internal && !project.headless);

export function readProjects(projects, recent) {
  const open = new Map(shownProjects(projects).map(project => [project.id, project]));
  const known = (Array.isArray(recent) ? recent : []).filter(item => typeof item?.id === 'string' && typeof item.root === 'string');
  const row = (id, root, item) => ({ id, name: path.basename(root) || root, root, open: open.has(id), pinned: item?.pinned === true, openedAt: Number.isFinite(item?.openedAt) ? item.openedAt : null });
  return [...known.map(item => row(item.id, item.root, item)), ...[...open.values()].filter(project => !known.some(item => item.id === project.id)).map(project => row(project.id, project.root))];
}
// The person's chats: an orchestrator and its runners have a screen of their own.
export function readChats(projects) {
  return shownProjects(projects).flatMap(project => [...project.chats.entries()].filter(([, chat]) => !chat.role?.()).map(([id, chat]) => {
    const state = chat.state();
    return { id, projectId: project.id, title: String(state.chatTitle ?? ''), agent: chat.agent, status: state.status, cwd: chat.cwd ?? '' };
  }));
}

// Says that a list changed, at most twice a second and only when what a panel would read did. `wanted(kind)`: some plugin on now declared it.
export function createReadWatch({ wanted, read, tell, wait = 500 }) {
  const timers = new Map(), last = new Map();
  return {
    touch(kind) {
      if (timers.has(kind) || !wanted(kind)) return;
      const timer = setTimeout(async () => {
        timers.delete(kind);
        const now = await Promise.resolve(read(kind)).then(JSON.stringify, () => undefined);
        if (now === undefined || now === last.get(kind)) return;
        last.set(kind, now); tell(kind);
      }, wait);
      timer.unref?.();
      timers.set(kind, timer);
    }
  };
}
// A Map that says when an entry came or went.
export class NotedMap extends Map {
  constructor(note) { super(); this.note = note; }
  set(key, value) { const known = this.get(key) === value; super.set(key, value); if (!known) this.note(); return this; }
  delete(key) { const gone = super.delete(key); if (gone) this.note(); return gone; }
}
