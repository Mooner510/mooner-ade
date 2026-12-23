import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const PASTE = /<\/?.?pasted_content(?:\s[^>]*)?>/gi;
export const cleanChatTitle = text => (typeof text === 'string' ? text.replace(PASTE, ' ').replace(/\s+/g, ' ').trim() : '');
// A chat started by another agent (agent bus, the orchestrator) is named after what it was asked, not the bus header ADE put above it.
const asked = text => { if (typeof text !== 'string' || !text.startsWith('[ADE agent bus')) return text; const body = text.split('\n\n=====\n\n')[0], at = body.indexOf('\n---\n'); return at < 0 ? text : body.slice(at + 5); };

export const NO_TITLES = Object.freeze({ custom: '', ai: '', agent: '', first: '' });
/** What a conversation is named by, one event further: the newest label of each source and its first real prompt. /clear starts over; a session ADE swapped is still the same conversation. */
export const foldTitles = (titles, event) => {
  if (event.kind === 'divider') return event.reason === 'swap' ? titles : NO_TITLES;
  if (event.kind === 'title') {
    const text = cleanChatTitle(event.text), source = event.source === 'custom' || event.source === 'ai' ? event.source : 'agent';
    return text ? { ...titles, [source]: text } : titles;
  }
  if (event.kind !== 'user' || titles.first) return titles;
  const text = cleanChatTitle(asked(event.text));
  // Older logs kept a background job's notice as a user message; it is not something the user asked.
  return text && !text.startsWith('/') && !text.startsWith('<task-notification>') ? { ...titles, first: text.slice(0, 80) } : titles;
};
/** The titles a chat saved in its meta, or null when it has none (a chat from before they were kept there). */
export const savedTitles = value => value && typeof value === 'object' ? Object.fromEntries(Object.keys(NO_TITLES).map(key => [key, cleanChatTitle(value[key])])) : null;
/** The same from the whole log on disk: a chat holds only its newest events, and the name may be older than those. */
export async function titlesFromLog(file) {
  let titles = NO_TITLES;
  try {
    for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
      if (!/"kind":"(?:title|user|divider)"/.test(line)) continue;
      try { titles = foldTitles(titles, JSON.parse(line)); } catch { /* torn line after a crash */ }
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return titles;
}

/** `@param` events — user events since the last divider; `@param` titles — newest custom / ai / agent labels in that segment, and its first real prompt (`first`). */
export const resolveChatTitle = (titles, events = []) => {
  for (const source of ['custom', 'ai', 'agent', 'first']) {
    const value = cleanChatTitle(titles[source]);
    if (value) return value.slice(0, 80);
  }
  for (const event of events) {
    if (event.kind !== 'user') continue;
    const text = cleanChatTitle(asked(event.text));
    if (text && !text.startsWith('/')) return text.slice(0, 80);
    if (text.startsWith('/')) continue;
  }
  const first = events.find(event => event.kind === 'user' && cleanChatTitle(event.text));
  return first ? cleanChatTitle(asked(first.text)).slice(0, 80) : '';
};

export const segmentUserEvents = (events, since = -1) =>
  events.slice(since + 1).filter(event => event.kind === 'user');
