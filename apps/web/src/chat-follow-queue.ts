// Follow-ups (messages queued while the agent answers) only live in the pane's memory. They are saved here so a page reload or an
// app restart does not lose them silently: the next open of the chat gives them back in the composer (never sends them on its own).
const PREFIX = 'ade:chat-follow-queue:', MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type FollowItem = { text: string; images?: unknown[]; draft?: string };
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

export const followQueueKey = (projectId: string, chatId: string) => `${PREFIX}${projectId}:${chatId}`;
const defaultStore = (): Store | null => { try { return localStorage; } catch { return null; } };

// Pictures are not kept (large data URLs); `skipped` counts them so the restore can say so.
export function saveFollowQueue(projectId: string, chatId: string, items: FollowItem[], now = Date.now(), store = defaultStore()) {
  if (!store) return;
  const key = followQueueKey(projectId, chatId);
  try {
    if (!items.length) { store.removeItem(key); return; }
    store.setItem(key, JSON.stringify({ at: now, items: items.map(item => ({ text: item.draft ?? item.text, images: item.images?.length ?? 0 })) }));
    pruneFollowQueues(now, store);
  } catch { /* quota or blocked storage */ }
}

// Reads and removes what was saved for this chat.
export function takeFollowQueue(projectId: string, chatId: string, store = defaultStore()): { texts: string[]; skipped: number } {
  const none = { texts: [] as string[], skipped: 0 };
  if (!store) return none;
  const key = followQueueKey(projectId, chatId);
  try {
    const raw = store.getItem(key);
    if (!raw) return none;
    store.removeItem(key);
    const items = (JSON.parse(raw) as { items?: { text?: unknown; images?: unknown }[] }).items;
    if (!Array.isArray(items)) return none;
    const texts = items.map(item => typeof item?.text === 'string' ? item.text.trim() : '').filter(Boolean);
    const skipped = items.reduce((count, item) => count + (typeof item?.images === 'number' ? item.images : 0), 0);
    return { texts, skipped };
  } catch { return none; }
}

// A chat closed with follow-ups waiting leaves its entry behind; drop the ones nobody reopened for a week.
function pruneFollowQueues(now: number, store: Store) {
  for (let index = store.length - 1; index >= 0; index--) {
    const key = store.key(index);
    if (!key?.startsWith(PREFIX)) continue;
    try { if (!(now - Number(JSON.parse(store.getItem(key) ?? '{}').at) <= MAX_AGE_MS)) store.removeItem(key); } catch { store.removeItem(key); }
  }
}
