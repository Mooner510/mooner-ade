const PASTE = /<\/?.?pasted_content(?:\s[^>]*)?>/gi;
export const cleanChatTitle = text => (typeof text === 'string' ? text.replace(PASTE, ' ').replace(/\s+/g, ' ').trim() : '');
// A chat started by another agent (agent bus, the orchestrator) is named after what it was asked, not the bus header ADE put above it.
const asked = text => { if (typeof text !== 'string' || !text.startsWith('[ADE agent bus')) return text; const body = text.split('\n\n=====\n\n')[0], at = body.indexOf('\n---\n'); return at < 0 ? text : body.slice(at + 5); };

/** `@param` events — user events since the last divider; `@param` titles — newest custom / ai / agent labels in that segment. */
export const resolveChatTitle = (titles, events = []) => {
  for (const source of ['custom', 'ai', 'agent']) {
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
