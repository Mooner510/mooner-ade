// The subagents a runner has running now, as the board's step list shows them under the runner's step: what each was given (its description), its
// kind, the model its Agent call named (none: it runs on the runner's own), and what it is doing now (its last progress line). Read from the chat's
// stored events, newest first, only for the Agent calls the chat still counts as running (state.liveTasks), so a finished one is not listed.

export const SUBAGENTS = { shown: 6, text: 120 };

const clip = (value, max) => { const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''; return text.length > max ? `${text.slice(0, max - 1)}…` : text; };

export function liveSubagents(events, liveTasks) {
  if (!Array.isArray(events) || !Array.isArray(liveTasks) || !liveTasks.length) return [];
  const want = new Set(liveTasks.slice(0, SUBAGENTS.shown)), found = new Map();
  const of = id => { if (!found.has(id)) found.set(id, { id }); return found.get(id); };
  let left = want.size * 3; // a start, its call and one progress line each are enough
  for (let at = events.length - 1; at >= 0 && left > 0; at--) {
    const event = events[at];
    if (event?.kind === 'task' && want.has(event.toolUseId)) {
      const item = of(event.toolUseId);
      if (event.phase === 'start' && item.text === undefined) { item.text = clip(event.description, SUBAGENTS.text); if (event.agentType) item.type = clip(event.agentType, 40); left--; }
      else if (event.phase === 'progress' && item.now === undefined && event.activity) { item.now = clip(event.activity, SUBAGENTS.text); left--; }
    } else if (event?.kind === 'message' && Array.isArray(event.blocks)) {
      for (const block of event.blocks) {
        if (block?.type !== 'tool_use' || !want.has(block.id) || of(block.id).model !== undefined) continue;
        const input = block.input && typeof block.input === 'object' ? block.input : {};
        of(block.id).model = typeof input.model === 'string' ? clip(input.model, 60) : '';
        if (of(block.id).text === undefined && typeof input.description === 'string') of(block.id).text = clip(input.description, SUBAGENTS.text);
        left--;
      }
    }
  }
  return liveTasks.slice(0, SUBAGENTS.shown).map(id => {
    const item = found.get(id) ?? { id };
    return { id, text: item.text || '', ...(item.type && { type: item.type }), ...(item.model && { model: item.model }), ...(item.now && { now: item.now }) };
  });
}
